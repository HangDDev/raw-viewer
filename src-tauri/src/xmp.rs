//! Loss-less reading and editing of XMP sidecars.
//!
//! Only the byte range of the value we touch is rewritten; every other byte of
//! the file (Adobe's `crs:` develop settings, `dc:subject` keywords, unknown
//! namespaces, Lightroom's alignment padding and the `xpacket` wrapper) stays
//! identical. When the sidecar exists but cannot be parsed we refuse to write
//! instead of risking the user's metadata.

use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::sync::atomic::{AtomicU64, Ordering};

/// XMP basic schema (`xmp:` and the legacy `xap:` prefix).
pub const XMP_NS: &str = "http://ns.adobe.com/xap/1.0/";
/// RDF syntax namespace that holds `rdf:Description`.
pub const RDF_NS: &str = "http://www.w3.org/1999/02/22-rdf-syntax-ns#";

/// Canonical Adobe colour labels, in the order of the UI chips.
const LABELS: [&str; 4] = ["Red", "Yellow", "Green", "Blue"];

/// `xmp:Rating` is clamped into `0..=5` (`0` = unrated).
const MAX_RATING: i32 = 5;

/// Upper bound for XMP sidecar reads so a corrupted huge file cannot OOM scan.
const MAX_XMP_BYTES: u64 = 4 * 1024 * 1024;

static TMP_SEQUENCE: AtomicU64 = AtomicU64::new(0);

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct RatingLabel {
    pub rating: i32,
    pub label: Option<String>,
}

/// Maps a label onto the canonical Adobe spelling, ignoring case.
pub fn canonical_label(label: &str) -> Option<&'static str> {
    LABELS
        .iter()
        .copied()
        .find(|candidate| candidate.eq_ignore_ascii_case(label))
}

/// Sidecar paths used in the wild: Lightroom writes `stem.xmp`, some tools
/// append the full file name (`stem.ext.xmp`).
pub fn sidecar_candidates(photo: &Path) -> Vec<PathBuf> {
    let mut candidates = Vec::with_capacity(2);

    if let Some(stem) = photo.file_stem() {
        candidates.push(photo.with_file_name(format!("{}.xmp", stem.to_string_lossy())));
    }
    if let Some(name) = photo.file_name() {
        candidates.push(photo.with_file_name(format!("{}.xmp", name.to_string_lossy())));
    }

    candidates
}

/// The sidecar that actually exists, if any.
pub fn find_sidecar(photo: &Path) -> Option<PathBuf> {
    sidecar_candidates(photo)
        .into_iter()
        .find(|candidate| candidate.is_file())
}

/// Reads a sidecar up to `MAX_XMP_BYTES` bytes.
fn read_sidecar_bytes(sidecar: &Path) -> Result<Vec<u8>, std::io::Error> {
    use std::io::Read;

    let file = std::fs::File::open(sidecar)?;
    let metadata = file.metadata()?;
    if metadata.len() > MAX_XMP_BYTES {
        return Err(std::io::Error::new(
            std::io::ErrorKind::InvalidData,
            "XMP 檔案過大，已略過",
        ));
    }

    let mut bytes = Vec::with_capacity(usize::try_from(metadata.len()).unwrap_or(0));
    file.take(MAX_XMP_BYTES + 1).read_to_end(&mut bytes)?;
    if bytes.len() as u64 > MAX_XMP_BYTES {
        return Err(std::io::Error::new(
            std::io::ErrorKind::InvalidData,
            "XMP 檔案過大，已略過",
        ));
    }
    Ok(bytes)
}

/// Reads the rating and label of a photo, defaulting to "unrated" when there is
/// no sidecar or it cannot be parsed.
pub fn read_rating_label(photo: &Path) -> RatingLabel {
    let Some(sidecar) = find_sidecar(photo) else {
        return RatingLabel::default();
    };

    let Ok(bytes) = read_sidecar_bytes(&sidecar) else {
        return RatingLabel::default();
    };
    let Ok(text) = String::from_utf8(bytes) else {
        return RatingLabel::default();
    };

    match roxmltree::Document::parse(&text) {
        Ok(document) => from_document(&document),
        // A broken file still shows what we can salvage; writing stays refused.
        Err(_) => from_text_lenient(&text),
    }
}

fn is_description(node: &roxmltree::Node<'_, '_>) -> bool {
    node.is_element()
        && node.tag_name().name() == "Description"
        && node.tag_name().namespace() == Some(RDF_NS)
}

/// Looks a field up as an attribute first (Lightroom style) and as a child
/// element second (darktable style). Namespace based, so any prefix works.
fn field_value(document: &roxmltree::Document<'_>, name: &str) -> Option<String> {
    for node in document.descendants().filter(is_description) {
        let attribute = node
            .attributes()
            .find(|attribute| attribute.namespace() == Some(XMP_NS) && attribute.name() == name);
        if let Some(attribute) = attribute {
            return Some(attribute.value().trim().to_string());
        }

        let element = node.children().find(|child| {
            child.is_element()
                && child.tag_name().namespace() == Some(XMP_NS)
                && child.tag_name().name() == name
        });
        if let Some(element) = element {
            return Some(element.text().unwrap_or_default().trim().to_string());
        }
    }

    None
}

fn normalize_read_label(raw: String) -> Option<String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return None;
    }
    Some(
        canonical_label(trimmed)
            .map(str::to_string)
            .unwrap_or_else(|| trimmed.to_string()),
    )
}

fn from_document(document: &roxmltree::Document<'_>) -> RatingLabel {
    let rating = field_value(document, "Rating")
        .and_then(|raw| raw.parse::<i32>().ok())
        .map(|value| value.clamp(0, MAX_RATING))
        .unwrap_or(0);

    RatingLabel {
        rating,
        label: field_value(document, "Label").and_then(normalize_read_label),
    }
}

/// Best effort read of a file that is not well-formed XML.
fn from_text_lenient(text: &str) -> RatingLabel {
    let rating = find_attribute_value(text, "Rating")
        .or_else(|| find_element_value(text, "Rating"))
        .and_then(|raw| raw.trim().parse::<i32>().ok())
        .map(|value| value.clamp(0, MAX_RATING))
        .unwrap_or(0);

    RatingLabel {
        rating,
        label: find_attribute_value(text, "Label")
            .or_else(|| find_element_value(text, "Label"))
            .and_then(normalize_read_label),
    }
}

fn find_attribute_value(text: &str, name: &str) -> Option<String> {
    let needle = format!(":{name}");
    let mut search_from = 0usize;

    while let Some(offset) = text.get(search_from..)?.find(&needle) {
        let after = search_from + offset + needle.len();
        let rest = text.get(after..)?.trim_start();
        if let Some(rest) = rest.strip_prefix('=') {
            let rest = rest.trim_start();
            if let Some(quote) = rest
                .chars()
                .next()
                .filter(|quote| *quote == '"' || *quote == '\'')
            {
                let value_start = quote.len_utf8();
                if let Some(end) = rest.get(value_start..)?.find(quote) {
                    return Some(rest[value_start..value_start + end].to_string());
                }
            }
        }
        search_from = after;
    }

    None
}

fn find_element_value(text: &str, name: &str) -> Option<String> {
    let open = format!(":{name}>");
    let start = text.find(&open)? + open.len();
    let end = text.get(start..)?.find("</")?;
    Some(text[start..start + end].trim().to_string())
}

#[derive(Clone, Copy)]
enum Field {
    Rating,
    Label,
}

impl Field {
    fn name(self) -> &'static str {
        match self {
            Field::Rating => "Rating",
            Field::Label => "Label",
        }
    }
}

/// Rewrites only the value bytes of `field`; every other byte is preserved.
/// Returns `None` when the file already holds the requested value.
fn patch(text: &str, field: Field, value: Option<&str>) -> Result<Option<String>, String> {
    let document = roxmltree::Document::parse(text)
        .map_err(|error| format!("XMP 無法解析，已保留原檔：{error}"))?;
    let name = field.name();

    // 1. Existing attribute (the form Lightroom writes).
    for node in document.descendants().filter(is_description) {
        let attribute = node
            .attributes()
            .find(|attribute| attribute.namespace() == Some(XMP_NS) && attribute.name() == name);
        let Some(attribute) = attribute else { continue };

        if let Some(expected) = value
            && attribute.value() == expected
        {
            return Ok(None);
        }

        let mut patched = text.to_string();
        match value {
            Some(value) => patched.replace_range(attribute.range_value(), value),
            None => {
                let range = with_leading_whitespace(text, attribute.range());
                patched.replace_range(range, "");
            }
        }
        return Ok(Some(patched));
    }

    // 2. Existing element (the form darktable and friends write).
    for node in document.descendants().filter(is_description) {
        let element = node.children().find(|child| {
            child.is_element()
                && child.tag_name().namespace() == Some(XMP_NS)
                && child.tag_name().name() == name
        });
        let Some(element) = element else { continue };

        if let Some(expected) = value
            && element.text().map(str::trim) == Some(expected)
        {
            return Ok(None);
        }

        let mut patched = text.to_string();
        match value {
            Some(value) => match element.first_child().filter(|child| child.is_text()) {
                Some(text_node) => patched.replace_range(text_node.range(), value),
                None => {
                    let qname = element_qname(text, element)
                        .ok_or_else(|| "無法定位 XMP 元素名稱，已保留原檔".to_string())?;
                    patched.replace_range(element.range(), &format!("<{qname}>{value}</{qname}>"));
                }
            },
            None => {
                let range = with_leading_whitespace(text, element.range());
                patched.replace_range(range, "");
            }
        }
        return Ok(Some(patched));
    }

    // 3. Field missing: add it to the first rdf:Description.
    let Some(value) = value else {
        return Ok(None); // nothing to clear
    };
    let Some(description) = document.descendants().find(is_description) else {
        return Err("此 XMP 沒有 rdf:Description，已保留原檔".to_string());
    };
    let insert_at = start_tag_insert_position(text, description.range().start)
        .ok_or_else(|| "無法定位 XMP 標籤結尾，已保留原檔".to_string())?;

    // Reuse a non-empty prefix already bound to the XMP namespace; XML
    // attributes cannot use a default (empty) namespace prefix.
    let (declaration, prefix) = match description
        .lookup_prefix(XMP_NS)
        .filter(|prefix| !prefix.is_empty())
    {
        Some(prefix) => (String::new(), prefix.to_string()),
        None => {
            let prefix = if description.lookup_namespace_uri(Some("xmp")).is_none() {
                "xmp"
            } else {
                "xmp_rv"
            };
            (format!(" xmlns:{prefix}=\"{XMP_NS}\""), prefix.to_string())
        }
    };

    let mut patched = text.to_string();
    patched.insert_str(
        insert_at,
        &format!("{declaration} {prefix}:{name}=\"{value}\""),
    );
    Ok(Some(patched))
}

/// Extends `range` backwards over the whitespace separating it from the
/// previous attribute, so clearing a field does not leave a stray gap.
fn with_leading_whitespace(text: &str, range: std::ops::Range<usize>) -> std::ops::Range<usize> {
    let bytes = text.as_bytes();
    let mut start = range.start;

    while start > 0 && matches!(bytes[start - 1], b' ' | b'\t' | b'\r' | b'\n') {
        start -= 1;
    }

    start..range.end
}

/// Byte offset where attributes can be inserted into the start tag beginning at
/// `tag_start` (before `>`, or before the `/` of `/>`).
fn start_tag_insert_position(text: &str, tag_start: usize) -> Option<usize> {
    let bytes = text.as_bytes();
    let mut index = tag_start;
    let mut quote: Option<u8> = None;

    while index < bytes.len() {
        let byte = bytes[index];
        match quote {
            Some(active) => {
                if byte == active {
                    quote = None;
                }
            }
            None => match byte {
                b'"' | b'\'' => quote = Some(byte),
                b'>' => {
                    return Some(if index > 0 && bytes[index - 1] == b'/' {
                        index - 1
                    } else {
                        index
                    });
                }
                _ => {}
            },
        }
        index += 1;
    }

    None
}

/// Source text of an element's qualified name (for example `xap:Rating`).
fn element_qname<'a>(text: &'a str, element: roxmltree::Node<'a, 'a>) -> Option<&'a str> {
    let source = text.get(element.range())?;
    let name = source.strip_prefix('<')?;
    let end = name.find(|character: char| {
        character.is_ascii_whitespace() || character == '/' || character == '>'
    })?;
    Some(&name[..end])
}

/// Skeleton used when the photo has no sidecar yet.
fn template() -> String {
    format!(
        "<?xpacket begin=\"\u{feff}\" id=\"W5M0MpCehiHzreSzNTczkc9d\"?>\n\
<x:xmpmeta xmlns:x=\"adobe:ns:meta/\">\n\
 <rdf:RDF xmlns:rdf=\"{RDF_NS}\">\n\
  <rdf:Description rdf:about=\"\" xmlns:xmp=\"{XMP_NS}\"/>\n\
 </rdf:RDF>\n\
</x:xmpmeta>\n\
<?xpacket end=\"w\"?>"
    )
}

fn default_sidecar(photo: &Path) -> PathBuf {
    sidecar_candidates(photo)
        .into_iter()
        .next()
        .unwrap_or_else(|| photo.with_extension("xmp"))
}

fn file_stamp(path: &Path) -> Option<(u64, std::time::SystemTime)> {
    let meta = std::fs::metadata(path).ok()?;
    Some((meta.len(), meta.modified().ok()?))
}

fn write_field(photo: &Path, field: Field, value: Option<&str>) -> Result<RatingLabel, String> {
    if !photo.is_file() {
        return Err(format!("找不到照片：{}", photo.display()));
    }

    // Retry once if an external editor (e.g. Lightroom) modified the sidecar
    // between our read and atomic rename so external edits are not clobbered.
    for attempt in 0..2 {
        let sidecar = find_sidecar(photo).unwrap_or_else(|| default_sidecar(photo));
        let before = file_stamp(&sidecar);
        let text = match read_sidecar_bytes(&sidecar) {
            Ok(bytes) => String::from_utf8(bytes)
                .map_err(|_| "XMP 不是有效的 UTF-8，已保留原檔".to_string())?,
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => template(),
            Err(error) => return Err(format!("無法讀取 XMP：{error}")),
        };

        let Some(patched) = patch(&text, field, value)? else {
            return Ok(read_rating_label(photo));
        };

        if file_stamp(&sidecar) != before {
            if attempt == 0 {
                continue;
            }
            return Err("XMP 剛被其他程式修改，請重試".to_string());
        }

        write_atomic(&sidecar, patched.as_bytes())?;
        return Ok(read_rating_label(photo));
    }

    Ok(read_rating_label(photo))
}

/// Writes `xmp:Rating` (clamped to 0 - 5) without touching the RAW file.
pub fn write_rating(photo: &Path, rating: i32) -> Result<RatingLabel, String> {
    let clamped = rating.clamp(0, MAX_RATING);
    write_field(photo, Field::Rating, Some(&clamped.to_string()))
}

/// Writes `xmp:Label` with a canonical colour name, or removes the field.
pub fn write_label(photo: &Path, label: Option<&str>) -> Result<RatingLabel, String> {
    let canonical = match label {
        Some(raw) => match canonical_label(raw) {
            Some(canonical) => Some(canonical),
            None => return Err(format!("不支援的顏色標籤：{raw}")),
        },
        None => None,
    };

    write_field(photo, Field::Label, canonical)
}

fn write_atomic(path: &Path, bytes: &[u8]) -> Result<(), String> {
    let parent = path
        .parent()
        .ok_or_else(|| "XMP 路徑沒有父目錄".to_string())?;
    std::fs::create_dir_all(parent).map_err(|error| format!("無法建立目錄：{error}"))?;

    let seq = TMP_SEQUENCE.fetch_add(1, Ordering::Relaxed);
    let temporary = path.with_extension(format!("xmp.{}.{seq}.tmp", std::process::id()));
    std::fs::write(&temporary, bytes).map_err(|error| format!("無法寫入暫存 XMP：{error}"))?;

    std::fs::rename(&temporary, path).map_err(|error| {
        let _ = std::fs::remove_file(&temporary);
        format!("無法覆寫 XMP：{error}")
    })
}

/// Serialises sidecar writes so a rating update and a label update on the same
/// photo cannot read-modify-write over each other.
#[derive(Default)]
pub struct XmpStore {
    write_lock: Mutex<()>,
}

impl XmpStore {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn set_rating(&self, photo: &Path, rating: i32) -> Result<RatingLabel, String> {
        let _guard = self
            .write_lock
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        write_rating(photo, rating)
    }

    pub fn set_label(&self, photo: &Path, label: Option<&str>) -> Result<RatingLabel, String> {
        let _guard = self
            .write_lock
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        write_label(photo, label)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Lightroom style sidecar: attributes plus `crs:`/`dc:` payload we must never touch.
    const LR_STYLE: &str = r#"<?xpacket begin="" id="W5M0MpCehiHzreSzNTczkc9d"?>
<x:xmpmeta xmlns:x="adobe:ns:meta/">
 <rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">
  <rdf:Description rdf:about=""
    xmlns:xmp="http://ns.adobe.com/xap/1.0/"
    xmlns:crs="http://ns.adobe.com/camera-raw-settings/1.0/"
    xmlns:dc="http://purl.org/dc/elements/1.1/"
    xmp:Rating="2"
    xmp:Label="Yellow"
    crs:Exposure2012="+0.35"
    dc:format="image/x-adobe-dng">
   <dc:subject>
    <rdf:Bag>
     <rdf:li>portrait</rdf:li>
    </rdf:Bag>
   </dc:subject>
  </rdf:Description>
 </rdf:RDF>
</x:xmpmeta>
<?xpacket end="w"?>"#;

    const ELEMENT_STYLE: &str = r#"<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#"><rdf:Description rdf:about="" xmlns:xmp="http://ns.adobe.com/xap/1.0/"><xmp:Rating>3</xmp:Rating><xmp:Label>Red</xmp:Label></rdf:Description></rdf:RDF></x:xmpmeta>"#;

    #[test]
    fn rating_patch_preserves_every_other_byte() {
        let patched = patch(LR_STYLE, Field::Rating, Some("5"))
            .expect("patch should succeed")
            .expect("value should change");

        assert_eq!(
            patched,
            LR_STYLE.replace("xmp:Rating=\"2\"", "xmp:Rating=\"5\"")
        );
    }

    #[test]
    fn label_patch_preserves_every_other_byte() {
        let patched = patch(LR_STYLE, Field::Label, Some("Blue"))
            .expect("patch should succeed")
            .expect("value should change");

        assert_eq!(
            patched,
            LR_STYLE.replace("xmp:Label=\"Yellow\"", "xmp:Label=\"Blue\"")
        );
    }

    #[test]
    fn clearing_a_field_keeps_the_rest_verbatim() {
        let patched = patch(LR_STYLE, Field::Label, None)
            .expect("patch should succeed")
            .expect("value should change");

        assert_eq!(patched, LR_STYLE.replace("\n    xmp:Label=\"Yellow\"", ""));
        let document = roxmltree::Document::parse(&patched).expect("still well formed");
        assert_eq!(from_document(&document).label, None);
    }

    #[test]
    fn unchanged_value_is_a_no_op() {
        assert!(
            patch(LR_STYLE, Field::Rating, Some("2"))
                .expect("patch should succeed")
                .is_none()
        );
    }

    #[test]
    fn patches_element_form() {
        let patched = patch(ELEMENT_STYLE, Field::Rating, Some("4"))
            .expect("patch should succeed")
            .expect("value should change");

        assert_eq!(
            patched,
            ELEMENT_STYLE.replace("<xmp:Rating>3<", "<xmp:Rating>4<")
        );
    }

    #[test]
    fn converts_empty_element_into_a_value() {
        let source = r#"<rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#"><rdf:Description rdf:about="" xmlns:xmp="http://ns.adobe.com/xap/1.0/"><xmp:Rating/></rdf:Description></rdf:RDF>"#;
        let patched = patch(source, Field::Rating, Some("5"))
            .expect("patch should succeed")
            .expect("value should change");

        assert!(patched.contains("<xmp:Rating>5</xmp:Rating>"));
        assert_eq!(
            from_document(&roxmltree::Document::parse(&patched).unwrap()).rating,
            5
        );
    }

    #[test]
    fn honours_a_legacy_xap_prefix() {
        let source = r#"<rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#"><rdf:Description rdf:about="" xmlns:xap="http://ns.adobe.com/xap/1.0/" xap:Rating="1"/></rdf:RDF>"#;
        let patched = patch(source, Field::Rating, Some("5"))
            .expect("patch should succeed")
            .expect("value should change");

        assert_eq!(
            patched,
            source.replace("xap:Rating=\"1\"", "xap:Rating=\"5\"")
        );
    }

    #[test]
    fn inserts_a_missing_field_as_an_attribute() {
        let source = LR_STYLE.replace("    xmp:Rating=\"2\"\n", "");
        let patched = patch(&source, Field::Rating, Some("4"))
            .expect("patch should succeed")
            .expect("value should change");

        assert_eq!(patched.replace(" xmp:Rating=\"4\"", ""), source);
        assert_eq!(
            from_document(&roxmltree::Document::parse(&patched).unwrap()).rating,
            4
        );
    }

    #[test]
    fn declares_the_namespace_when_missing() {
        let source = r#"<rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#"><rdf:Description rdf:about=""/></rdf:RDF>"#;
        let patched = patch(source, Field::Rating, Some("3"))
            .expect("patch should succeed")
            .expect("value should change");

        assert!(patched.contains("xmlns:xmp=\"http://ns.adobe.com/xap/1.0/\""));
        assert_eq!(
            from_document(&roxmltree::Document::parse(&patched).unwrap()).rating,
            3
        );
    }

    #[test]
    fn refuses_to_patch_malformed_xml() {
        assert!(patch("<rdf:RDF><rdf:Description>", Field::Rating, Some("1")).is_err());
    }

    #[test]
    fn lenient_read_salvages_a_broken_file() {
        let broken = r#"<rdf:RDF><rdf:Description xmlns:xmp="http://ns.adobe.com/xap/1.0/" xmp:Rating="4" xmp:Label="Green">"#;
        let read = from_text_lenient(broken);

        assert_eq!(read.rating, 4);
        assert_eq!(read.label.as_deref(), Some("Green"));
    }

    fn temp_photo(name: &str) -> (PathBuf, PathBuf) {
        let stamp = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|elapsed| elapsed.as_nanos())
            .unwrap_or(0);
        let dir =
            std::env::temp_dir().join(format!("raw-viewer-xmp-{}-{stamp}", std::process::id()));
        std::fs::create_dir_all(&dir).expect("temp dir should be created");

        let photo = dir.join(name);
        std::fs::write(&photo, b"raw").expect("sample photo should be written");
        (dir, photo)
    }

    #[test]
    fn creates_a_sidecar_and_keeps_the_rating_when_adding_a_label() {
        let (dir, photo) = temp_photo("DSC1.NEF");

        let meta = write_rating(&photo, 4).expect("rating should be written");
        assert_eq!(meta.rating, 4);
        assert!(dir.join("DSC1.xmp").is_file(), "Lightroom naming: stem.xmp");

        let meta = write_label(&photo, Some("green")).expect("label should be written");
        assert_eq!(meta.rating, 4, "writing a label must keep the rating");
        assert_eq!(
            meta.label.as_deref(),
            Some("Green"),
            "canonical Adobe spelling"
        );

        let meta = write_label(&photo, None).expect("label should be cleared");
        assert_eq!(meta.label, None);
        assert_eq!(meta.rating, 4);

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn reads_sidecar_named_after_the_full_file_name() {
        let (dir, photo) = temp_photo("DSC2.NEF");
        std::fs::write(dir.join("DSC2.NEF.xmp"), LR_STYLE).expect("sidecar should be written");

        let meta = read_rating_label(&photo);
        assert_eq!(meta.rating, 2);
        assert_eq!(meta.label.as_deref(), Some("Yellow"));

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn invalid_sidecar_is_never_overwritten() {
        let (dir, photo) = temp_photo("DSC3.NEF");
        let sidecar = dir.join("DSC3.xmp");
        let broken = "<rdf:RDF><rdf:Description>";
        std::fs::write(&sidecar, broken).expect("sidecar should be written");

        assert!(write_rating(&photo, 5).is_err());
        assert_eq!(std::fs::read_to_string(&sidecar).unwrap(), broken);

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn clamps_out_of_range_ratings() {
        let (dir, photo) = temp_photo("DSC4.NEF");

        assert_eq!(write_rating(&photo, 99).expect("rating").rating, 5);
        assert_eq!(write_rating(&photo, -3).expect("rating").rating, 0);

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn rejects_unknown_colour_labels() {
        let (dir, photo) = temp_photo("DSC5.NEF");

        assert!(write_label(&photo, Some("Chartreuse")).is_err());
        assert!(!dir.join("DSC5.xmp").exists(), "nothing should be written");

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn patches_when_xmp_is_bound_as_default_namespace() {
        let source = r#"<rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#"><rdf:Description rdf:about="" xmlns="http://ns.adobe.com/xap/1.0/"/></rdf:RDF>"#;
        let patched = patch(source, Field::Rating, Some("4"))
            .expect("patch should succeed")
            .expect("value should change");

        assert!(!patched.contains(" :Rating="), "must never emit empty prefix");
        let parsed = roxmltree::Document::parse(&patched).expect("must remain well-formed XML");
        assert_eq!(from_document(&parsed).rating, 4);
    }

    #[test]
    fn clears_empty_label_attributes_and_elements() {
        let empty_attr = r#"<rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#"><rdf:Description rdf:about="" xmlns:xmp="http://ns.adobe.com/xap/1.0/" xmp:Label=""/></rdf:RDF>"#;
        let patched_attr = patch(empty_attr, Field::Label, None)
            .expect("patch should succeed")
            .expect("empty attribute should be removed");
        assert!(!patched_attr.contains("xmp:Label"));

        let empty_elem = r#"<rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#"><rdf:Description rdf:about="" xmlns:xmp="http://ns.adobe.com/xap/1.0/"><xmp:Label/></rdf:Description></rdf:RDF>"#;
        let patched_elem = patch(empty_elem, Field::Label, None)
            .expect("patch should succeed")
            .expect("empty element should be removed");
        assert!(!patched_elem.contains("xmp:Label"));
    }

    #[test]
    fn normalizes_known_label_casing_on_read() {
        let lower = r#"<rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#"><rdf:Description rdf:about="" xmlns:xmp="http://ns.adobe.com/xap/1.0/" xmp:Label="red"/></rdf:RDF>"#;
        let doc = roxmltree::Document::parse(lower).unwrap();
        assert_eq!(from_document(&doc).label.as_deref(), Some("Red"));

        let custom = r#"<rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#"><rdf:Description rdf:about="" xmlns:xmp="http://ns.adobe.com/xap/1.0/" xmp:Label="Purple"/></rdf:RDF>"#;
        let doc = roxmltree::Document::parse(custom).unwrap();
        assert_eq!(from_document(&doc).label.as_deref(), Some("Purple"));
    }
}

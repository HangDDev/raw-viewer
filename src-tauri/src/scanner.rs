//! Folder scanning for supported camera RAW and JPEG files.
//!
//! The first milestone only scans the selected folder (no recursion); the
//! structure is kept ready for a `recursive` flag later on.
//!
//! Hidden files are skipped on purpose: cards copied from macOS carry an
//! AppleDouble sidecar for every photo (`._DSC5963.NEF`) and a `.DS_Store`.
//! Those sidecars borrow the photo's extension but only hold a few KB of
//! metadata, so extracting a preview from them always fails.

use std::path::Path;

use serde::Serialize;

/// Extensions are matched case-insensitively.
pub const SUPPORTED_EXTENSIONS: &[&str] =
    &["arw", "cr2", "cr3", "nef", "raf", "dng", "jpg", "jpeg"];

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PhotoEntry {
    /// Absolute path of the image file.
    pub path: String,
    /// File name including extension.
    pub name: String,
    /// Lower-case extension without the dot.
    pub ext: String,
    /// File size in bytes.
    pub size: u64,
    /// `xmp:Rating` from the sidecar, `0` = unrated.
    pub rating: i32,
    /// `xmp:Label` from the sidecar, when present.
    pub label: Option<String>,
}

/// Builds the list entry of a single photo, including its XMP rating/label.
pub fn photo_entry(path: &Path) -> Option<PhotoEntry> {
    if !path.is_file() || !is_scannable(path) {
        return None;
    }

    let name = path.file_name()?.to_string_lossy().into_owned();
    let extension = path.extension()?.to_str()?.to_ascii_lowercase();
    let size = std::fs::metadata(path)
        .map(|metadata| metadata.len())
        .unwrap_or(0);
    let meta = crate::xmp::read_rating_label(path);

    Some(PhotoEntry {
        path: path.to_string_lossy().into_owned(),
        name,
        ext: extension,
        size,
        rating: meta.rating,
        label: meta.label,
    })
}

pub fn is_supported(path: &Path) -> bool {
    path.extension()
        .and_then(|ext| ext.to_str())
        .map(|ext| SUPPORTED_EXTENSIONS.contains(&ext.to_ascii_lowercase().as_str()))
        .unwrap_or(false)
}

/// Files whose name starts with a dot are metadata, never photos: `.DS_Store`
/// and the `._*` AppleDouble sidecars macOS writes to FAT/exFAT cards.
fn is_dot_file(path: &Path) -> bool {
    path.file_name()
        .and_then(|name| name.to_str())
        .is_some_and(|name| name.starts_with('.'))
}

/// True when the file is a real photo candidate: a supported extension and not
/// a hidden/metadata file.
pub fn is_scannable(path: &Path) -> bool {
    is_supported(path) && !is_dot_file(path)
}

/// Lists supported image files of a folder, sorted by file name.
pub fn scan_folder(folder: &str) -> Result<Vec<PhotoEntry>, String> {
    let directory = Path::new(folder);
    if !directory.is_dir() {
        return Err(format!("not a valid folder: {folder}"));
    }

    let read_dir =
        std::fs::read_dir(directory).map_err(|error| format!("failed to read folder: {error}"))?;

    let mut entries = Vec::new();
    for item in read_dir.flatten() {
        if let Some(entry) = photo_entry(&item.path()) {
            entries.push(entry);
        }
    }

    entries.sort_by(|left, right| {
        let left_key = left.name.to_lowercase();
        let right_key = right.name.to_lowercase();
        left_key
            .cmp(&right_key)
            .then_with(|| left.name.cmp(&right.name))
    });

    Ok(entries)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::{SystemTime, UNIX_EPOCH};

    #[test]
    fn matches_supported_extensions_case_insensitively() {
        assert!(is_supported(Path::new(r"C:\shoots\DSC_0001.NEF")));
        assert!(is_supported(Path::new(r"C:\shoots\IMG_0001.cr3")));
        assert!(is_supported(Path::new("/shoots/photo.JPG")));
        assert!(!is_supported(Path::new(r"C:\shoots\notes.txt")));
        assert!(!is_supported(Path::new(r"C:\shoots\clip.mp4")));
    }

    #[test]
    fn ignores_hidden_metadata_files() {
        // AppleDouble sidecar copied from macOS: same extension, but 4 KB of metadata.
        assert!(!is_scannable(Path::new(r"C:\shoots\._DSC5963.NEF")));
        assert!(!is_scannable(Path::new("/Volumes/CARD/._DSC5963.NEF")));
        assert!(!is_scannable(Path::new("/Volumes/CARD/._IMG_0001.JPG")));
        assert!(!is_scannable(Path::new(r"C:\shoots\.DS_Store")));

        // The real photos next to them are still scannable.
        assert!(is_scannable(Path::new(r"C:\shoots\DSC5963.NEF")));
        assert!(is_scannable(Path::new("/Volumes/CARD/IMG_0001.JPG")));
    }

    #[test]
    fn scan_folder_skips_appledouble_files() {
        let stamp = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|elapsed| elapsed.as_nanos())
            .unwrap_or(0);
        let folder =
            std::env::temp_dir().join(format!("raw-viewer-scan-{}-{stamp}", std::process::id()));
        std::fs::create_dir_all(&folder).expect("temp folder should be created");

        for name in [
            "DSC5963.NEF",
            "._DSC5963.NEF",
            "IMG_0001.JPG",
            "._IMG_0001.JPG",
            ".DS_Store",
            "notes.txt",
        ] {
            std::fs::write(folder.join(name), []).expect("sample file should be written");
        }

        let folder_path = folder.to_str().expect("temp path should be valid UTF-8");
        let entries = scan_folder(folder_path).expect("folder should scan");
        let names: Vec<&str> = entries.iter().map(|entry| entry.name.as_str()).collect();

        assert_eq!(names, vec!["DSC5963.NEF", "IMG_0001.JPG"]);
        assert!(!names.iter().any(|name| name.starts_with("._")));

        let _ = std::fs::remove_dir_all(&folder);
    }

    #[test]
    fn scan_folder_reads_sidecar_ratings() {
        let stamp = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|elapsed| elapsed.as_nanos())
            .unwrap_or(0);
        let folder =
            std::env::temp_dir().join(format!("raw-viewer-rating-{}-{stamp}", std::process::id()));
        std::fs::create_dir_all(&folder).expect("temp folder should be created");

        std::fs::write(folder.join("DSC1.NEF"), b"raw").expect("photo should be written");
        std::fs::write(
            folder.join("DSC1.xmp"),
            r#"<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#"><rdf:Description rdf:about="" xmlns:xmp="http://ns.adobe.com/xap/1.0/" xmp:Rating="4" xmp:Label="Green"/></rdf:RDF></x:xmpmeta>"#,
        )
        .expect("sidecar should be written");

        let folder_path = folder.to_str().expect("temp path should be valid UTF-8");
        let entries = scan_folder(folder_path).expect("folder should scan");

        assert_eq!(entries.len(), 1, "the .xmp must not be listed as a photo");
        assert_eq!(entries[0].rating, 4);
        assert_eq!(entries[0].label.as_deref(), Some("Green"));

        let _ = std::fs::remove_dir_all(&folder);
    }
}

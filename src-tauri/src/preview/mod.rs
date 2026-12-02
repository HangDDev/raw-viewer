//! Embedded preview extraction.
//!
//! Every supported format stores at least one JPEG rendering of the frame, which
//! is exactly what FastRawViewer-style browsing needs: no demosaicing, no colour
//! pipeline, just a byte range handed to the WebView's decoder.

pub mod cr3;
pub mod cr3_index;
pub mod jpeg;
pub mod metadata;
pub mod raf;
pub mod resize;
pub mod tiff;

use std::path::Path;

pub use tiff::Candidate;

/// Resolution tier requested by the caller.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Tier {
    /// Lightweight preview for the fit view (<= 1600 px long edge, ~200 KB).
    Fast,
    /// Full resolution embedded preview (used for 100% inspection).
    Full,
}

/// Long edge of a generated fast preview.
pub const THUMB_LONG_EDGE: u32 = 1600;
/// Candidates inside this band are handed out as-is for the fast tier, so most
/// RAW files never need a decode/encode round trip at all.
const FAST_MIN_LONG_EDGE: u32 = 1200;
const FAST_MAX_LONG_EDGE: u32 = 2400;

/// Smallest preview area we accept from the generic fallback scan (VGA-ish),
/// which filters out thumbnails and accidentally matched EXIF data.
const FALLBACK_MIN_AREA: u64 = 640 * 480;
/// Upper bound for the fallback scan so a huge file cannot stall the UI.
const FALLBACK_SCAN_LIMIT: usize = 64 * 1024 * 1024;

/// JPEG preview bytes plus the metadata that came for free with the same mapping.
pub struct PreviewPayload {
    pub jpeg: Vec<u8>,
    /// EXIF orientation, 1 - 8.
    pub orientation: u32,
    /// Full (sensor) dimensions when known.
    pub full_size: Option<(u32, u32)>,
    /// True when the payload was produced by decoding and re-encoding.
    pub generated: bool,
    /// Exposure, aperture, ISO and focal length for the inspector.
    pub shooting: metadata::Shooting,
}

/// Reads an embedded JPEG preview of a RAW file, or the file itself for JPEGs.
///
/// The file is opened and mapped exactly once: the preview bytes and the EXIF
/// metadata are both derived from that single mapping. `tier` selects between
/// the lightweight preview used by the fit view and the full resolution one.
pub fn extract_embedded_preview(path: &Path, tier: Tier) -> Result<PreviewPayload, String> {
    let file =
        std::fs::File::open(path).map_err(|error| format!("failed to open file: {error}"))?;
    // Safety: the file is only read, never modified while mapped.
    let mapping = unsafe {
        memmap2::Mmap::map(&file).map_err(|error| format!("failed to map file: {error}"))?
    };
    let data: &[u8] = &mapping;

    if data.len() < 4 {
        return Err("file is too small to contain an image".to_string());
    }

    let candidates = collect_candidates(path, data);
    let largest = candidates.first();

    // The RAW container carries the authoritative orientation and sensor size;
    // CR3 and RAF are not readable by the EXIF crate, so their preview JPEG is
    // used as the fallback.
    let exif = metadata::Metadata::from_container(data)
        .or_else(|| {
            largest.and_then(|candidate| metadata::Metadata::from_container(candidate.bytes))
        })
        .unwrap_or_default();

    let full_size = exif
        .dimensions
        .or_else(|| largest.map(|candidate| (candidate.width, candidate.height)))
        .filter(|(width, height)| *width > 0 && *height > 0);

    let selected = match tier {
        Tier::Full => largest,
        Tier::Fast => pick_fast(&candidates),
    };

    let Some(selected) = selected else {
        return Err(format!("no embedded preview found in {}", path.display()));
    };

    let needs_downscale = tier == Tier::Fast && selected.long_edge() > FAST_MAX_LONG_EDGE;

    let (jpeg, generated) = if needs_downscale {
        let (bytes, _, _) = resize::downscale(selected.bytes, THUMB_LONG_EDGE)?;
        (bytes, true)
    } else {
        (selected.bytes.to_vec(), false)
    };

    Ok(PreviewPayload {
        jpeg,
        orientation: exif.orientation,
        full_size,
        generated,
        shooting: exif.shooting,
    })
}

/// Collects every embedded JPEG for the container type of `path`, largest first.
fn collect_candidates<'a>(path: &Path, data: &'a [u8]) -> Vec<Candidate<'a>> {
    let extension = path
        .extension()
        .and_then(|ext| ext.to_str())
        .map(|ext| ext.to_ascii_lowercase())
        .unwrap_or_default();

    let mut found = match extension.as_str() {
        "jpg" | "jpeg" => jpeg_candidates(data),
        "raf" => raf::candidates(data),
        "cr3" => cr3::candidates(data),
        "arw" | "cr2" | "nef" | "dng" => tiff::candidates(data),
        _ => {
            let mut unknown = tiff::candidates(data);
            if unknown.is_empty() {
                unknown = cr3::candidates(data);
            }
            if unknown.is_empty() {
                unknown = raf::candidates(data);
            }
            unknown
        }
    };

    if found.is_empty() {
        found = fallback_candidates(data);
    }

    found.sort_by(|left, right| {
        right
            .long_edge()
            .cmp(&left.long_edge())
            .then_with(|| right.bytes.len().cmp(&left.bytes.len()))
    });
    found
}

/// For plain JPEG files the file itself is the only candidate.
fn jpeg_candidates(data: &[u8]) -> Vec<Candidate<'_>> {
    let stream = if data.len() > 2 && data[0] == 0xFF && data[1] == 0xD8 {
        Some(data)
    } else {
        jpeg::find_stream(data, 16)
    };

    match stream.and_then(|bytes| jpeg::dimensions(bytes).map(|dimensions| (bytes, dimensions))) {
        Some((bytes, (width, height))) => vec![Candidate {
            bytes,
            width,
            height,
        }],
        None => Vec::new(),
    }
}

/// Diagnostic helper used by `examples/probe.rs`: lists the embedded previews
/// (width, height, bytes) that a container really provides.
pub fn describe_previews(path: &Path) -> Result<Vec<(u32, u32, usize)>, String> {
    let data = std::fs::read(path).map_err(|error| format!("failed to read file: {error}"))?;
    Ok(collect_candidates(path, &data)
        .iter()
        .map(|candidate| (candidate.width, candidate.height, candidate.bytes.len()))
        .collect())
}

/// Chooses the cheapest suitable preview for the fit view.
fn pick_fast<'c, 'a>(candidates: &'c [Candidate<'a>]) -> Option<&'c Candidate<'a>> {
    let mut best: Option<&Candidate> = None;

    for candidate in candidates {
        let long_edge = candidate.long_edge();
        if !(FAST_MIN_LONG_EDGE..=FAST_MAX_LONG_EDGE).contains(&long_edge) {
            continue;
        }

        let distance = long_edge.abs_diff(THUMB_LONG_EDGE);
        let is_closer = best
            .map(|current| distance < current.long_edge().abs_diff(THUMB_LONG_EDGE))
            .unwrap_or(true);
        if is_closer {
            best = Some(candidate);
        }
    }

    // Nothing inside the band: use the largest candidate, it gets downscaled.
    best.or_else(|| candidates.first())
}

/// Last resort: collects JPEG streams found by scanning the raw file.
fn fallback_candidates(data: &[u8]) -> Vec<Candidate<'_>> {
    let limit = data.len().min(FALLBACK_SCAN_LIMIT);
    let mut found: Vec<Candidate<'_>> = Vec::new();
    let mut index = 0usize;

    while index + 2 < limit {
        if data[index] == 0xFF
            && data[index + 1] == 0xD8
            && data[index + 2] == 0xFF
            && let Some(stream) = jpeg::find_stream(&data[index..limit], limit - index)
            && let Some((width, height)) = jpeg::dimensions(stream)
        {
            let area = u64::from(width) * u64::from(height);
            let is_new = !found
                .iter()
                .any(|existing| existing.bytes.as_ptr() == stream.as_ptr());
            if area >= FALLBACK_MIN_AREA && is_new {
                found.push(Candidate {
                    bytes: stream,
                    width,
                    height,
                });
            }
            index += 2;
            continue;
        }
        index += 1;
    }

    found
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn pick_fast_prefers_a_medium_preview() {
        let small = jpeg::sample_jpeg(160, 120);
        let medium = jpeg::sample_jpeg(1616, 1080);
        let full = jpeg::sample_jpeg(6000, 4000);

        let candidates = vec![
            Candidate {
                bytes: &full,
                width: 6000,
                height: 4000,
            },
            Candidate {
                bytes: &medium,
                width: 1616,
                height: 1080,
            },
            Candidate {
                bytes: &small,
                width: 160,
                height: 120,
            },
        ];

        let picked = pick_fast(&candidates).expect("a candidate should be picked");
        assert_eq!(picked.long_edge(), 1616, "the 1616px preview is preferred");
    }

    #[test]
    fn pick_fast_falls_back_to_the_largest_preview() {
        let small = jpeg::sample_jpeg(160, 120);
        let full = jpeg::sample_jpeg(6000, 4000);

        let candidates = vec![
            Candidate {
                bytes: &full,
                width: 6000,
                height: 4000,
            },
            Candidate {
                bytes: &small,
                width: 160,
                height: 120,
            },
        ];

        let picked = pick_fast(&candidates).expect("a candidate should be picked");
        assert_eq!(
            picked.long_edge(),
            6000,
            "no medium preview: use the largest"
        );
    }

    #[test]
    fn jpeg_files_are_their_own_candidate() {
        let jpeg = jpeg::sample_jpeg(800, 600);
        let found = jpeg_candidates(&jpeg);

        assert_eq!(found.len(), 1);
        assert_eq!((found[0].width, found[0].height), (800, 600));
    }
}

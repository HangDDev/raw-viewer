//! CR3 (Canon ISO base media file format) preview extraction.
//!
//! A CR3 file is an ISO-BMFF container: `ftyp` / `moov` / `mdat`. Canon stores
//! proprietary boxes inside a `uuid` box, the small `THMB` (160x120) and the
//! medium `PRVW` (~1620x1080) previews live there, and the **full resolution
//! JPEG** is a separate media track inside `mdat` (see `cr3_index`).
//!
//! `PRVW` stays the fast tier because it decodes instantly; the media track JPEG
//! becomes the full tier so 100% inspection is true 1:1.

use super::jpeg;
use super::tiff::Candidate;
use super::cr3_index;

const MAX_DEPTH: u32 = 6;
/// The proprietary header in front of the embedded JPEG is always tiny.
const MAX_HEADER_SEARCH: usize = 256;
/// Upper bound on fallback box scans so crafted files cannot cause O(N^2) work.
const MAX_FALLBACK_BOX_CHECKS: usize = 64;
const MAX_FALLBACK_FOUND: usize = 16;

const CONTAINERS: [&[u8; 4]; 8] = [
    b"moov", b"trak", b"mdia", b"minf", b"stbl", b"dinf", b"edts", b"mvex",
];

/// Lists the embedded previews (largest first) found in the box tree.
pub fn candidates(data: &[u8]) -> Vec<Candidate<'_>> {
    let mut found: Vec<(&[u8], u64)> = Vec::new();
    walk(data, 0, data.len(), 0, &mut found);

    if found.is_empty() {
        scan_for_preview_boxes(data, &mut found);
    }

    // `PRVW` is only ~1620x1080. The full resolution JPEG sits on its own media
    // track; adopt it only when it really is larger and starts with SOI.
    if let Some(full) = cr3_index::full_resolution_preview(data) {
        let area = jpeg::dimensions(full)
            .map(|(width, height)| u64::from(width) * u64::from(height))
            .unwrap_or(0);
        let largest = found
            .iter()
            .map(|(_, candidate_area)| *candidate_area)
            .max()
            .unwrap_or(0);
        let already_seen = found
            .iter()
            .any(|(bytes, _)| bytes.as_ptr() == full.as_ptr());

        if area > largest && !already_seen {
            found.push((full, area));
        }
    }

    found.sort_by_key(|(_, area)| std::cmp::Reverse(*area));

    found
        .into_iter()
        .map(|(bytes, _)| {
            let (width, height) = jpeg::dimensions(bytes).unwrap_or((0, 0));
            Candidate {
                bytes,
                width,
                height,
            }
        })
        .collect()
}

fn u32_be(data: &[u8], at: usize) -> Option<u32> {
    let bytes = data.get(at..at.checked_add(4)?)?;
    Some(u32::from_be_bytes([bytes[0], bytes[1], bytes[2], bytes[3]]))
}

fn u64_be(data: &[u8], at: usize) -> Option<u64> {
    let bytes = data.get(at..at.checked_add(8)?)?;
    let mut raw = [0u8; 8];
    raw.copy_from_slice(bytes);
    Some(u64::from_be_bytes(raw))
}

fn is_container(typ: &[u8; 4]) -> bool {
    CONTAINERS.iter().any(|candidate| candidate == &typ)
}

fn walk<'a>(
    data: &'a [u8],
    start: usize,
    end: usize,
    depth: u32,
    found: &mut Vec<(&'a [u8], u64)>,
) {
    if depth > MAX_DEPTH {
        return;
    }

    let mut pos = start;
    while pos + 8 <= end {
        let Some(size_field) = u32_be(data, pos) else {
            return;
        };
        let mut typ = [0u8; 4];
        typ.copy_from_slice(&data[pos + 4..pos + 8]);

        let (header_len, box_size) = if size_field == 1 {
            match u64_be(data, pos + 8) {
                Some(large) if pos + 16 <= end => (16usize, large),
                _ => return,
            }
        } else if size_field == 0 {
            (8usize, (end - pos) as u64)
        } else {
            (8usize, u64::from(size_field))
        };

        if box_size < header_len as u64 {
            return;
        }

        let box_end = match usize::try_from(box_size)
            .ok()
            .and_then(|size| pos.checked_add(size))
        {
            Some(box_end) => box_end.min(end),
            None => end,
        };
        if box_end <= pos {
            return;
        }

        let payload_start = pos + header_len;
        if payload_start > box_end {
            return;
        }

        if typ == *b"uuid" {
            // 16 byte Canon UUID, followed by proprietary child boxes.
            if payload_start + 16 <= box_end {
                walk(data, payload_start + 16, box_end, depth + 1, found);
            }
        } else if is_container(&typ) {
            walk(data, payload_start, box_end, depth + 1, found);
        } else if typ == *b"PRVW" || typ == *b"THMB" {
            consider(data, payload_start, box_end, found);
        }

        pos = box_end;
    }
}

fn consider<'a>(
    data: &'a [u8],
    payload_start: usize,
    payload_end: usize,
    found: &mut Vec<(&'a [u8], u64)>,
) {
    if payload_start >= payload_end {
        return;
    }

    let window = &data[payload_start..payload_end];
    // Locate SOI within the small proprietary header first and validate SOF in
    // O(1) before scanning backwards for EOI.
    let search_limit = MAX_HEADER_SEARCH.min(window.len());
    let mut soi = None;
    let mut index = 0usize;
    while index + 2 < search_limit {
        if window[index] == 0xFF && window[index + 1] == 0xD8 && window[index + 2] == 0xFF {
            soi = Some(index);
            break;
        }
        index += 1;
    }
    let Some(soi) = soi else {
        return;
    };
    let Some((width, height)) = jpeg::dimensions(&window[soi..]) else {
        return;
    };
    let Some(stream) = jpeg::find_stream(&window[soi..], 4) else {
        return;
    };
    let area = u64::from(width) * u64::from(height);

    if found
        .iter()
        .any(|(existing, _)| existing.as_ptr() == stream.as_ptr())
    {
        return;
    }
    found.push((stream, area));
}

/// Fallback for files whose box tree could not be walked: locate the box type
/// markers directly and use the size field stored in front of them.
fn scan_for_preview_boxes<'a>(data: &'a [u8], found: &mut Vec<(&'a [u8], u64)>) {
    if data.len() < 12 {
        return;
    }

    let mut checks = 0usize;
    for (index, window) in data.windows(4).enumerate() {
        if checks >= MAX_FALLBACK_BOX_CHECKS || found.len() >= MAX_FALLBACK_FOUND {
            break;
        }
        let typ = [window[0], window[1], window[2], window[3]];
        if typ != *b"PRVW" && typ != *b"THMB" {
            continue;
        }
        if index < 4 {
            continue;
        }

        let size = u32_be(data, index - 4)
            .map(|size| size as usize)
            .unwrap_or(0);
        if size < 8 {
            continue;
        }

        let payload_start = index + 4;
        let payload_end = (index - 4)
            .checked_add(size)
            .map(|end| end.min(data.len()))
            .unwrap_or(data.len());
        if payload_start >= payload_end {
            continue;
        }

        checks += 1;
        consider(data, payload_start, payload_end, found);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn box_bytes(typ: &[u8; 4], payload: &[u8]) -> Vec<u8> {
        let size = (payload.len() + 8) as u32;
        let mut bytes = Vec::with_capacity(size as usize);
        bytes.extend_from_slice(&size.to_be_bytes());
        bytes.extend_from_slice(typ);
        bytes.extend_from_slice(payload);
        bytes
    }

    fn sample_cr3(width: u16, height: u16) -> Vec<u8> {
        let preview = jpeg::sample_jpeg(width, height);
        // PRVW payload: 8 byte proprietary header in front of the JPEG stream.
        let mut preview_payload = vec![0u8; 8];
        preview_payload.extend_from_slice(&preview);
        preview_payload.extend_from_slice(&[0u8; 4]);

        let prvw = box_bytes(b"PRVW", &preview_payload);
        let mut uuid_payload = [
            0x85, 0xC0, 0xB6, 0x87, 0x82, 0x0F, 0x5E, 0x45, 0x8E, 0x2F, 0x00, 0x11, 0x22, 0x33,
            0x44, 0x55,
        ]
        .to_vec();
        uuid_payload.extend_from_slice(&prvw);

        let uuid = box_bytes(b"uuid", &uuid_payload);
        let moov = box_bytes(b"moov", &uuid);
        let ftyp = box_bytes(b"ftyp", b"crx \x00\x00\x00\x01crx isom");

        let mut file = ftyp;
        file.extend_from_slice(&moov);
        file.extend_from_slice(&box_bytes(b"mdat", &[0xAB; 64]));
        file
    }

    #[test]
    fn lists_preview_from_cr3_box_tree() {
        let data = sample_cr3(1620, 1080);
        let found = candidates(&data);
        assert_eq!(found.len(), 1);
        assert_eq!((found[0].width, found[0].height), (1620, 1080));
    }

    #[test]
    fn prefers_larger_preview_box() {
        let thumbnail = box_bytes(b"THMB", &jpeg::sample_jpeg(160, 120));
        let mut payload = vec![0u8; 8];
        payload.extend_from_slice(&jpeg::sample_jpeg(1620, 1080));
        let preview = box_bytes(b"PRVW", &payload);

        let mut canon_payload = [0u8; 16].to_vec();
        canon_payload.extend_from_slice(&thumbnail);
        canon_payload.extend_from_slice(&preview);

        let moov = box_bytes(b"moov", &box_bytes(b"uuid", &canon_payload));
        let found = candidates(&moov);

        assert_eq!(found.len(), 2);
        assert_eq!((found[0].width, found[0].height), (1620, 1080));
        assert_eq!((found[1].width, found[1].height), (160, 120));
    }

    #[test]
    fn rejects_unknown_containers() {
        assert!(candidates(b"II\x2a\x00\x08\x00\x00\x00\x00\x00\x00\x00").is_empty());
    }
}

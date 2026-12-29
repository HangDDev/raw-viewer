//! Small JPEG helpers used by the preview extractors.
//!
//! Only the marker structure is inspected here: the actual pixel decoding is
//! done by the WebView, which is far faster than anything we could do in Rust
//! for a preview.

fn is_sof(marker: u8) -> bool {
    matches!(marker, 0xC0..=0xC3 | 0xC5..=0xC7 | 0xC9..=0xCB | 0xCD..=0xCF)
}

const MAX_HEADER_SEGMENTS: usize = 256;

/// Reads the image dimensions from the first `SOFn` frame header.
pub fn dimensions(data: &[u8]) -> Option<(u32, u32)> {
    if data.len() < 4 || data[0] != 0xFF || data[1] != 0xD8 {
        return None;
    }

    let mut index = 2usize;
    let mut segments = 0usize;
    while index + 4 <= data.len() && segments < MAX_HEADER_SEGMENTS {
        if data[index] != 0xFF {
            // In a valid JPEG header before SOS, every segment begins with 0xFF.
            return None;
        }
        segments += 1;

        let mut marker = data[index + 1];
        while marker == 0xFF {
            index += 1;
            if index + 2 > data.len() {
                return None;
            }
            marker = data[index + 1];
        }

        // Standalone markers without a payload.
        if marker == 0xD8 || marker == 0x01 || (0xD0..=0xD7).contains(&marker) {
            index += 2;
            continue;
        }
        // End of image or start of scan before a frame header.
        if marker == 0xD9 || marker == 0xDA {
            return None;
        }

        if index + 4 > data.len() {
            return None;
        }
        let segment_len = u16::from_be_bytes([data[index + 2], data[index + 3]]) as usize;
        if segment_len < 2 {
            return None;
        }

        if is_sof(marker) {
            if index + 9 > data.len() {
                return None;
            }
            let height = u16::from_be_bytes([data[index + 5], data[index + 6]]) as u32;
            let width = u16::from_be_bytes([data[index + 7], data[index + 8]]) as u32;
            if width == 0 || height == 0 {
                return None;
            }
            return Some((width, height));
        }

        index = index.checked_add(2)?.checked_add(segment_len)?;
    }

    None
}

/// Resets any EXIF Orientation tag (0x0112) inside APP1 segments of an
/// in-memory JPEG copy to `1` (normal), without re-encoding.
///
/// The frontend applies EXIF orientation uniformly via CSS transforms on the
/// viewer stage (covering both RAW containers whose embedded JPEGs omit the
/// tag and downscaled previews whose EXIF was stripped). Neutralising the tag
/// inside the delivered JPEG bytes prevents modern WebViews (`image-orientation:
/// from-image` and `createImageBitmap`) from rotating the same photo a second
/// time or misaligning analysis overlays.
pub fn neutralize_exif_orientation(jpeg: &mut [u8]) {
    if jpeg.len() < 4 || jpeg[0] != 0xFF || jpeg[1] != 0xD8 {
        return;
    }

    let mut index = 2usize;
    let mut segments = 0usize;
    while index + 4 <= jpeg.len() && segments < MAX_HEADER_SEGMENTS {
        if jpeg[index] != 0xFF {
            return;
        }
        segments += 1;

        let mut marker = jpeg[index + 1];
        while marker == 0xFF {
            index += 1;
            if index + 2 > jpeg.len() {
                return;
            }
            marker = jpeg[index + 1];
        }

        if marker == 0xD8 || marker == 0x01 || (0xD0..=0xD7).contains(&marker) {
            index += 2;
            continue;
        }
        if marker == 0xD9 || marker == 0xDA {
            return;
        }

        if index + 4 > jpeg.len() {
            return;
        }
        let segment_len = u16::from_be_bytes([jpeg[index + 2], jpeg[index + 3]]) as usize;
        if segment_len < 2 {
            return;
        }
        let Some(next) = index.checked_add(2).and_then(|pos| pos.checked_add(segment_len)) else {
            return;
        };
        if next > jpeg.len() {
            return;
        }

        // APP1 (`0xE1`) with `Exif\0\0` header.
        if marker == 0xE1 && segment_len >= 16 && &jpeg[index + 4..index + 10] == b"Exif\0\0" {
            neutralize_tiff_ifd0_orientation(&mut jpeg[index + 10..next]);
        }

        index = next;
    }
}

fn neutralize_tiff_ifd0_orientation(tiff: &mut [u8]) {
    if tiff.len() < 14 {
        return;
    }
    let little_endian = match &tiff[0..2] {
        b"II" => true,
        b"MM" => false,
        _ => return,
    };

    let read_u16 = |buf: &[u8], at: usize| -> Option<u16> {
        let bytes = buf.get(at..at.checked_add(2)?)?;
        Some(if little_endian {
            u16::from_le_bytes([bytes[0], bytes[1]])
        } else {
            u16::from_be_bytes([bytes[0], bytes[1]])
        })
    };
    let read_u32 = |buf: &[u8], at: usize| -> Option<u32> {
        let bytes = buf.get(at..at.checked_add(4)?)?;
        Some(if little_endian {
            u32::from_le_bytes([bytes[0], bytes[1], bytes[2], bytes[3]])
        } else {
            u32::from_be_bytes([bytes[0], bytes[1], bytes[2], bytes[3]])
        })
    };

    if read_u16(tiff, 2) != Some(42) {
        return;
    }
    let Some(ifd0) = read_u32(tiff, 4).map(|offset| offset as usize) else {
        return;
    };
    let Some(count) = read_u16(tiff, ifd0).map(usize::from) else {
        return;
    };
    let count = count.min(256);

    for entry_index in 0..count {
        let Some(entry_at) = ifd0
            .checked_add(2)
            .and_then(|start| start.checked_add(entry_index * 12))
        else {
            return;
        };
        if entry_at + 12 > tiff.len() {
            return;
        }
        let tag = read_u16(tiff, entry_at);
        let typ = read_u16(tiff, entry_at + 2);
        let entry_count = read_u32(tiff, entry_at + 4);
        // Orientation tag (0x0112), SHORT (3), count 1: inline 2-byte value at +8..+10.
        if tag == Some(0x0112) && typ == Some(3) && entry_count == Some(1) {
            let one = if little_endian {
                1u16.to_le_bytes()
            } else {
                1u16.to_be_bytes()
            };
            tiff[entry_at + 8] = one[0];
            tiff[entry_at + 9] = one[1];
            return;
        }
    }
}

/// Locates a complete JPEG stream inside `window`.
///
/// `search_len` limits how many leading bytes are scanned for the `SOI` marker,
/// which lets container formats skip a small proprietary header. The stream is
/// trimmed at the last `EOI` marker so trailing padding is dropped.
pub fn find_stream(window: &[u8], search_len: usize) -> Option<&[u8]> {
    if window.len() < 4 {
        return None;
    }

    let search_limit = search_len.max(4).min(window.len());
    let mut start = None;
    let mut index = 0usize;
    while index + 2 < search_limit {
        if window[index] == 0xFF && window[index + 1] == 0xD8 && window[index + 2] == 0xFF {
            start = Some(index);
            break;
        }
        index += 1;
    }
    let start = start?;

    let mut end = None;
    let mut cursor = window.len();
    while cursor > start + 3 {
        cursor -= 1;
        if window[cursor] == 0xD9 && window[cursor - 1] == 0xFF {
            end = Some(cursor + 1);
            break;
        }
    }
    let end = end?;

    if end <= start {
        return None;
    }
    Some(&window[start..end])
}

#[cfg(test)]
pub(crate) fn sample_jpeg(width: u16, height: u16) -> Vec<u8> {
    let mut bytes = vec![0xFF, 0xD8];
    bytes.extend_from_slice(&[0xFF, 0xC0, 0x00, 0x11, 0x08]);
    bytes.extend_from_slice(&height.to_be_bytes());
    bytes.extend_from_slice(&width.to_be_bytes());
    bytes.extend_from_slice(&[0x03, 0x01, 0x11, 0x00, 0x02, 0x11, 0x01, 0x03, 0x11, 0x01]);
    bytes.extend_from_slice(&[0xFF, 0xD9]);
    bytes
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_dimensions_from_frame_header() {
        let jpeg = sample_jpeg(200, 100);
        assert_eq!(dimensions(&jpeg), Some((200, 100)));
    }

    #[test]
    fn rejects_non_jpeg_input() {
        assert_eq!(dimensions(b"\x89PNG\r\n\x1a\n"), None);
    }

    #[test]
    fn finds_stream_behind_a_header() {
        let jpeg = sample_jpeg(64, 48);
        let mut window = vec![0u8; 12];
        window.extend_from_slice(&jpeg);
        window.extend_from_slice(&[0u8; 5]);

        let stream = find_stream(&window, 32).expect("stream should be found");
        assert_eq!(stream, jpeg.as_slice());
    }

    #[test]
    fn dimensions_rejects_corrupt_non_marker_bytes() {
        let corrupt = [0xFF, 0xD8, 0x00, 0x11, 0xFF, 0xC0, 0x00, 0x11, 0x08, 0x00, 0x64, 0x00, 0xC8];
        assert_eq!(dimensions(&corrupt), None);
    }

    #[test]
    fn neutralizes_exif_orientation_in_place() {
        // Build a minimal JPEG with an APP1 EXIF Orientation = 6 (90 deg CW).
        let mut tiff = Vec::new();
        tiff.extend_from_slice(b"II");
        tiff.extend_from_slice(&42u16.to_le_bytes());
        tiff.extend_from_slice(&8u32.to_le_bytes());
        tiff.extend_from_slice(&1u16.to_le_bytes());
        tiff.extend_from_slice(&0x0112u16.to_le_bytes());
        tiff.extend_from_slice(&3u16.to_le_bytes());
        tiff.extend_from_slice(&1u32.to_le_bytes());
        tiff.extend_from_slice(&6u16.to_le_bytes());
        tiff.extend_from_slice(&0u16.to_le_bytes());
        tiff.extend_from_slice(&0u32.to_le_bytes());

        let mut app1 = b"Exif\0\0".to_vec();
        app1.extend_from_slice(&tiff);
        let seg_len = (app1.len() + 2) as u16;

        let mut jpeg = vec![0xFF, 0xD8, 0xFF, 0xE1];
        jpeg.extend_from_slice(&seg_len.to_be_bytes());
        jpeg.extend_from_slice(&app1);
        jpeg.extend_from_slice(&sample_jpeg(400, 300)[2..]);

        assert_eq!(
            crate::preview::metadata::Metadata::from_container(&jpeg)
                .unwrap()
                .orientation,
            6
        );

        neutralize_exif_orientation(&mut jpeg);

        assert_eq!(
            crate::preview::metadata::Metadata::from_container(&jpeg)
                .unwrap()
                .orientation,
            1
        );
        assert_eq!(dimensions(&jpeg), Some((400, 300)));
    }
}

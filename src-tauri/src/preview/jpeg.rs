//! Small JPEG helpers used by the preview extractors.
//!
//! Only the marker structure is inspected here: the actual pixel decoding is
//! done by the WebView, which is far faster than anything we could do in Rust
//! for a preview.

fn is_sof(marker: u8) -> bool {
    matches!(marker, 0xC0..=0xC3 | 0xC5..=0xC7 | 0xC9..=0xCB | 0xCD..=0xCF)
}

/// Reads the image dimensions from the first `SOFn` frame header.
pub fn dimensions(data: &[u8]) -> Option<(u32, u32)> {
    if data.len() < 4 || data[0] != 0xFF || data[1] != 0xD8 {
        return None;
    }

    let mut index = 2usize;
    while index + 4 <= data.len() {
        if data[index] != 0xFF {
            index += 1;
            continue;
        }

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

        index += 2 + segment_len;
    }

    None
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
}

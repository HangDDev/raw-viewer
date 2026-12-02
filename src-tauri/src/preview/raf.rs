//! Fujifilm RAF preview extraction.
//!
//! RAF is not TIFF based; the header stores the byte range of the embedded
//! (full size) JPEG preview directly at a fixed offset, which makes extraction
//! essentially free.

use super::jpeg;
use super::tiff::Candidate;

const RAF_MAGIC: &[u8] = b"FUJIFILMCCD-RAW ";
const JPEG_OFFSET_POS: usize = 84;
const JPEG_LENGTH_POS: usize = 88;
const HEADER_LEN: usize = JPEG_LENGTH_POS + 4;

/// Lists the embedded previews of a RAF file (there is at most one).
pub fn candidates(data: &[u8]) -> Vec<Candidate<'_>> {
    single_candidate(data).into_iter().collect()
}

fn single_candidate(data: &[u8]) -> Option<Candidate<'_>> {
    if data.len() < HEADER_LEN || !data.starts_with(RAF_MAGIC) {
        return None;
    }

    let offset_bytes: [u8; 4] = data[JPEG_OFFSET_POS..JPEG_OFFSET_POS + 4].try_into().ok()?;
    let length_bytes: [u8; 4] = data[JPEG_LENGTH_POS..JPEG_LENGTH_POS + 4].try_into().ok()?;
    let offset = u32::from_be_bytes(offset_bytes) as usize;
    let length = u32::from_be_bytes(length_bytes) as usize;

    if length < 4 {
        return None;
    }
    let end = offset.checked_add(length)?.min(data.len());
    if offset >= end {
        return None;
    }

    let slice = &data[offset..end];
    if slice[0] != 0xFF || slice[1] != 0xD8 {
        return None;
    }

    let bytes = jpeg::find_stream(slice, 4).unwrap_or(slice);
    let (width, height) = jpeg::dimensions(bytes).unwrap_or((0, 0));

    Some(Candidate {
        bytes,
        width,
        height,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn extracts_preview_from_raf_header() {
        let preview = jpeg::sample_jpeg(7728, 5152);
        let mut data = vec![0u8; HEADER_LEN];
        data[..RAF_MAGIC.len()].copy_from_slice(RAF_MAGIC);
        data[JPEG_OFFSET_POS..JPEG_OFFSET_POS + 4]
            .copy_from_slice(&(HEADER_LEN as u32).to_be_bytes());
        data[JPEG_LENGTH_POS..JPEG_LENGTH_POS + 4]
            .copy_from_slice(&(preview.len() as u32).to_be_bytes());
        data.extend_from_slice(&preview);

        let found = candidates(&data);
        assert_eq!(found.len(), 1);
        assert_eq!((found[0].width, found[0].height), (7728, 5152));
    }

    #[test]
    fn rejects_other_containers() {
        assert!(candidates(b"II\x2a\x00\x08\x00\x00\x00\x00\x00\x00\x00").is_empty());
    }
}

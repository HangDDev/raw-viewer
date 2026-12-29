//! TIFF / BigTIFF container walk used to find the largest embedded JPEG preview.
//!
//! ARW (Sony), CR2 (Canon), NEF (Nikon) and DNG (Adobe) all store at least one
//! JPEG preview next to the sensor data. Walking the IFD chain and copying that
//! byte range out is a few milliseconds of pointer chasing, whereas decoding
//! the raw mosaic takes orders of magnitude longer.

use std::collections::HashSet;

use super::jpeg;

const TAG_COMPRESSION: u16 = 0x0103;
const TAG_STRIP_OFFSETS: u16 = 0x0111;
const TAG_STRIP_BYTE_COUNTS: u16 = 0x0117;
const TAG_SUB_IFDS: u16 = 0x014A;
const TAG_JPEG_OFFSET: u16 = 0x0201;
const TAG_JPEG_LENGTH: u16 = 0x0202;

const MAX_IFD_CHAIN: usize = 8;
const MAX_SUB_IFD_DEPTH: u32 = 3;
const MAX_SUB_IFDS_PER_ENTRY: u64 = 8;
const MAX_IFD_ENTRIES: usize = 512;
const MAX_SUB_IFDS_PER_IFD: usize = 16;
const MAX_TOTAL_IFDS: usize = 64;

/// One embedded JPEG found inside the container.
pub struct Candidate<'a> {
    pub bytes: &'a [u8],
    pub width: u32,
    pub height: u32,
}

impl Candidate<'_> {
    /// Long edge in pixels (0 when the dimensions could not be parsed).
    pub fn long_edge(&self) -> u32 {
        self.width.max(self.height)
    }
}

#[derive(Clone, Copy)]
struct RawCandidate {
    offset: usize,
    length: usize,
    width: u32,
    height: u32,
    area: u64,
}

fn type_size(typ: u16) -> Option<usize> {
    Some(match typ {
        // BYTE, ASCII, SBYTE, UNDEFINED
        1 | 2 | 6 | 7 => 1,
        // SHORT, SSHORT
        3 | 8 => 2,
        // LONG, SLONG, IFD, FLOAT
        4 | 9 | 11 | 13 => 4,
        // RATIONAL, SRATIONAL, DOUBLE
        5 | 10 | 12 => 8,
        // LONG8, SLONG8, IFD8 (BigTIFF)
        16..=18 => 8,
        _ => return None,
    })
}

struct Entry {
    tag: u16,
    typ: u16,
    count: u64,
    /// Raw bytes of the value/offset field (4 bytes classic, 8 bytes BigTIFF).
    value: [u8; 8],
    value_pos: usize,
}

struct Reader<'a> {
    data: &'a [u8],
    little_endian: bool,
    big_tiff: bool,
}

impl<'a> Reader<'a> {
    fn new(data: &'a [u8]) -> Option<Self> {
        if data.len() < 16 {
            return None;
        }
        let little_endian = match &data[0..2] {
            b"II" => true,
            b"MM" => false,
            _ => return None,
        };

        let mut reader = Reader {
            data,
            little_endian,
            big_tiff: false,
        };

        match reader.u16(2)? {
            42 => Some(reader),
            43 => {
                reader.big_tiff = true;
                Some(reader)
            }
            _ => None,
        }
    }

    fn u16(&self, at: usize) -> Option<u16> {
        let bytes = self.data.get(at..at.checked_add(2)?)?;
        let raw = [bytes[0], bytes[1]];
        Some(if self.little_endian {
            u16::from_le_bytes(raw)
        } else {
            u16::from_be_bytes(raw)
        })
    }

    fn u32(&self, at: usize) -> Option<u32> {
        let bytes = self.data.get(at..at.checked_add(4)?)?;
        let raw = [bytes[0], bytes[1], bytes[2], bytes[3]];
        Some(if self.little_endian {
            u32::from_le_bytes(raw)
        } else {
            u32::from_be_bytes(raw)
        })
    }

    fn u64(&self, at: usize) -> Option<u64> {
        let bytes = self.data.get(at..at.checked_add(8)?)?;
        let mut raw = [0u8; 8];
        raw.copy_from_slice(bytes);
        Some(if self.little_endian {
            u64::from_le_bytes(raw)
        } else {
            u64::from_be_bytes(raw)
        })
    }

    fn entry(&self, at: usize) -> Option<Entry> {
        let tag = self.u16(at)?;
        let typ = self.u16(at.checked_add(2)?)?;

        let (count, value_pos) = if self.big_tiff {
            (self.u64(at.checked_add(4)?)?, at.checked_add(12)?)
        } else {
            (u64::from(self.u32(at.checked_add(4)?)?), at.checked_add(8)?)
        };

        let field_width = if self.big_tiff { 8 } else { 4 };
        let field = self
            .data
            .get(value_pos..value_pos.checked_add(field_width)?)?;
        let mut value = [0u8; 8];
        value[..field_width].copy_from_slice(field);

        Some(Entry {
            tag,
            typ,
            count,
            value,
            value_pos,
        })
    }

    /// Absolute position of an entry payload (inline values point into the entry itself).
    fn entry_data_offset(&self, entry: &Entry) -> Option<usize> {
        let unit = type_size(entry.typ)?;
        let total = (entry.count as usize).checked_mul(unit)?;
        let inline_capacity = if self.big_tiff { 8 } else { 4 };
        if total <= inline_capacity {
            return Some(entry.value_pos);
        }

        let offset = if self.big_tiff {
            if self.little_endian {
                u64::from_le_bytes(entry.value)
            } else {
                u64::from_be_bytes(entry.value)
            }
        } else {
            let raw = [
                entry.value[0],
                entry.value[1],
                entry.value[2],
                entry.value[3],
            ];
            if self.little_endian {
                u64::from(u32::from_le_bytes(raw))
            } else {
                u64::from(u32::from_be_bytes(raw))
            }
        };

        if offset >= self.data.len() as u64 {
            return None;
        }
        Some(offset as usize)
    }

    fn entry_uint(&self, entry: &Entry, index: usize) -> Option<u64> {
        let unit = type_size(entry.typ)?;
        let base = self.entry_data_offset(entry)?;
        let at = base.checked_add(index.checked_mul(unit)?)?;
        match unit {
            1 => self.data.get(at).map(|byte| u64::from(*byte)),
            2 => self.u16(at).map(u64::from),
            4 => self.u32(at).map(u64::from),
            8 => self.u64(at),
            _ => None,
        }
    }
}

struct Scan<'r, 'a> {
    reader: &'r Reader<'a>,
    visited: HashSet<usize>,
    found: Vec<RawCandidate>,
}

impl<'r, 'a> Scan<'r, 'a> {
    fn walk_chain(&mut self, first_ifd: usize, depth: u32) {
        if depth > MAX_SUB_IFD_DEPTH {
            return;
        }

        let mut ifd = first_ifd;
        for _ in 0..MAX_IFD_CHAIN {
            if ifd == 0
                || ifd >= self.reader.data.len()
                || self.visited.len() >= MAX_TOTAL_IFDS
                || !self.visited.insert(ifd)
            {
                break;
            }
            match self.read_ifd(ifd, depth) {
                Some(next) => ifd = next,
                None => break,
            }
        }
    }

    fn read_ifd(&mut self, ifd: usize, depth: u32) -> Option<usize> {
        let reader = self.reader;

        let (count, entries_start, next_pos, entry_size) = if reader.big_tiff {
            let count = usize::try_from(reader.u64(ifd)?).ok()?;
            let entries_start = ifd.checked_add(8)?;
            let next_pos = entries_start.checked_add(count.checked_mul(20)?)?;
            (count, entries_start, next_pos, 20usize)
        } else {
            let count = usize::from(reader.u16(ifd)?);
            let entries_start = ifd.checked_add(2)?;
            let next_pos = entries_start.checked_add(count.checked_mul(12)?)?;
            (count, entries_start, next_pos, 12usize)
        };

        if count > MAX_IFD_ENTRIES {
            return None;
        }

        let next_ifd = if reader.big_tiff {
            usize::try_from(reader.u64(next_pos)?).ok()?
        } else {
            reader.u32(next_pos)? as usize
        };

        let mut jpeg_offset: Option<u64> = None;
        let mut jpeg_length: Option<u64> = None;
        let mut compression: Option<u64> = None;
        let mut strip_offset: Option<u64> = None;
        let mut strip_length: Option<u64> = None;
        let mut sub_ifds: Vec<u64> = Vec::new();

        for index in 0..count {
            let entry_at = entries_start.checked_add(index.checked_mul(entry_size)?)?;
            let Some(entry) = reader.entry(entry_at) else {
                continue;
            };

            match entry.tag {
                TAG_JPEG_OFFSET => jpeg_offset = reader.entry_uint(&entry, 0),
                TAG_JPEG_LENGTH => jpeg_length = reader.entry_uint(&entry, 0),
                TAG_COMPRESSION => compression = reader.entry_uint(&entry, 0),
                TAG_STRIP_OFFSETS if entry.count == 1 => {
                    strip_offset = reader.entry_uint(&entry, 0)
                }
                TAG_STRIP_BYTE_COUNTS if entry.count == 1 => {
                    strip_length = reader.entry_uint(&entry, 0)
                }
                TAG_SUB_IFDS => {
                    for sub_index in 0..entry.count.min(MAX_SUB_IFDS_PER_ENTRY) {
                        if sub_ifds.len() >= MAX_SUB_IFDS_PER_IFD {
                            break;
                        }
                        if let Some(offset) = reader.entry_uint(&entry, sub_index as usize)
                            && !sub_ifds.contains(&offset)
                        {
                            sub_ifds.push(offset);
                        }
                    }
                }
                _ => {}
            }
        }

        // Some DNG/NEF writers keep the preview as a single JPEG-compressed strip.
        if jpeg_offset.is_none()
            && matches!(compression, Some(6) | Some(7))
            && let (Some(offset), Some(length)) = (strip_offset, strip_length)
        {
            jpeg_offset = Some(offset);
            jpeg_length = Some(length);
        }

        if let (Some(offset), Some(length)) = (jpeg_offset, jpeg_length) {
            self.consider(offset, length);
        }

        for sub_ifd in sub_ifds {
            self.walk_chain(sub_ifd as usize, depth + 1);
        }

        Some(next_ifd)
    }

    fn consider(&mut self, offset: u64, length: u64) {
        if length < 4 {
            return;
        }

        let Ok(offset) = usize::try_from(offset) else {
            return;
        };
        let end = match offset.checked_add(length as usize) {
            Some(end) => end.min(self.reader.data.len()),
            None => return,
        };
        if offset >= end {
            return;
        }

        let slice = &self.reader.data[offset..end];
        if slice.len() < 4 || slice[0] != 0xFF || slice[1] != 0xD8 {
            return;
        }

        let (width, height) = jpeg::dimensions(slice).unwrap_or((0, 0));

        let candidate = RawCandidate {
            offset,
            length: end - offset,
            width,
            height,
            area: u64::from(width) * u64::from(height),
        };

        if !self
            .found
            .iter()
            .any(|existing| existing.offset == candidate.offset)
        {
            self.found.push(candidate);
        }
    }
}

/// Lists every valid embedded JPEG, largest first.
pub fn candidates(data: &[u8]) -> Vec<Candidate<'_>> {
    let Some(reader) = Reader::new(data) else {
        return Vec::new();
    };

    let first_ifd = if reader.big_tiff {
        reader
            .u64(8)
            .and_then(|offset| usize::try_from(offset).ok())
            .unwrap_or(0)
    } else {
        reader.u32(4).unwrap_or(0) as usize
    };
    if first_ifd == 0 {
        return Vec::new();
    }

    let mut scan = Scan {
        reader: &reader,
        visited: HashSet::new(),
        found: Vec::new(),
    };
    scan.walk_chain(first_ifd, 0);

    let mut found = scan.found;
    found.sort_by(|left, right| {
        right
            .area
            .cmp(&left.area)
            .then_with(|| right.length.cmp(&left.length))
    });

    found
        .into_iter()
        .filter_map(|candidate| {
            let end = candidate.offset.checked_add(candidate.length)?;
            let bytes = data.get(candidate.offset..end)?;
            Some(Candidate {
                bytes,
                width: candidate.width,
                height: candidate.height,
            })
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Builds a classic little-endian TIFF whose IFD0 points at an appended JPEG.
    fn sample_tiff(width: u16, height: u16) -> (Vec<u8>, usize) {
        let preview = jpeg::sample_jpeg(width, height);
        let ifd_offset = 8usize;
        let ifd_size = 2 + 2 * 12 + 4;
        let preview_offset = ifd_offset + ifd_size;

        let mut bytes = Vec::new();
        bytes.extend_from_slice(b"II");
        bytes.extend_from_slice(&42u16.to_le_bytes());
        bytes.extend_from_slice(&(ifd_offset as u32).to_le_bytes());

        bytes.extend_from_slice(&2u16.to_le_bytes());
        // JPEGInterchangeFormat
        bytes.extend_from_slice(&TAG_JPEG_OFFSET.to_le_bytes());
        bytes.extend_from_slice(&4u16.to_le_bytes());
        bytes.extend_from_slice(&1u32.to_le_bytes());
        bytes.extend_from_slice(&(preview_offset as u32).to_le_bytes());
        // JPEGInterchangeFormatLength
        bytes.extend_from_slice(&TAG_JPEG_LENGTH.to_le_bytes());
        bytes.extend_from_slice(&4u16.to_le_bytes());
        bytes.extend_from_slice(&1u32.to_le_bytes());
        bytes.extend_from_slice(&(preview.len() as u32).to_le_bytes());
        // next IFD
        bytes.extend_from_slice(&0u32.to_le_bytes());

        assert_eq!(bytes.len(), preview_offset);
        let preview_len = preview.len();
        bytes.extend_from_slice(&preview);
        (bytes, preview_len)
    }

    #[test]
    fn lists_candidates_largest_first() {
        let (data, preview_len) = sample_tiff(1600, 1067);
        let found = candidates(&data);

        assert_eq!(found.len(), 1);
        assert_eq!(found[0].bytes.len(), preview_len);
        assert_eq!((found[0].width, found[0].height), (1600, 1067));
        assert_eq!(found[0].long_edge(), 1600);
    }

    #[test]
    fn rejects_non_tiff_input() {
        assert!(candidates(b"not a tiff file at all").is_empty());
    }

    #[test]
    fn rejects_self_looping_and_oversized_ifd_counts() {
        // Classic TIFF whose IFD0 points next_ifd back to itself (offset 8).
        let mut looping = Vec::new();
        looping.extend_from_slice(b"II");
        looping.extend_from_slice(&42u16.to_le_bytes());
        looping.extend_from_slice(&8u32.to_le_bytes());
        looping.extend_from_slice(&0u16.to_le_bytes());
        looping.extend_from_slice(&8u32.to_le_bytes());
        assert!(candidates(&looping).is_empty());

        // Classic TIFF with absurd entry count > MAX_IFD_ENTRIES.
        let mut huge = vec![0u8; 8 + 2 + (MAX_IFD_ENTRIES + 5) * 12 + 4];
        huge[0..2].copy_from_slice(b"II");
        huge[2..4].copy_from_slice(&42u16.to_le_bytes());
        huge[4..8].copy_from_slice(&8u32.to_le_bytes());
        huge[8..10].copy_from_slice(&((MAX_IFD_ENTRIES + 5) as u16).to_le_bytes());
        assert!(candidates(&huge).is_empty());
    }
}

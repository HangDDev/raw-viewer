//! CR3 full resolution preview lookup.
//!
//! The `~1620x1080` `PRVW` box is perfect for the fast tier, but it is not the
//! whole story: Canon also stores a full resolution JPEG in `mdat` as its own
//! media track. That track is described by the Canon `CCTP`/`CCDT` boxes:
//!
//! ```text
//! CCTP : version/flags(4) | unknown1 u32 | lines u32 | N x CCDT box
//! CCDT : image_type u64 | dual_pixel u32 | trak_index u32   (trak_index is 1-based)
//! ```
//!
//! `image_type == 2` (`PreviewBig`) points at the trak that owns the JPEG; its
//! `stbl` sample table (`stsz` + `stco`/`co64` + `stsc`) gives the byte range
//! inside `mdat`. `CTBO` does **not** index that JPEG - it lists
//! `1=XMP, 2=PRVW, 3=mdat` - so it is only used here to validate the `mdat`
//! bounds and to feed the `probe` diagnostics.
//!
//! Every failure returns `None`; the caller then keeps the `PRVW` preview.
//!
//! All integers inside a CR3 are big endian.

#[cfg(test)]
use super::jpeg;

const MAX_DEPTH: u32 = 6;
const MAX_BOXES: usize = 512;

/// `image_type` of the full resolution JPEG preview track.
const PREVIEW_BIG: u64 = 2;
/// CTBO record index that points at the whole `mdat` payload.
const CTBO_MDAT: u32 = 3;
/// `moov/uuid/<CCTP>` lives in this Canon UUID (tests only).
#[cfg(test)]
const CANON_UUID: [u8; 16] = [
    0x85, 0xC0, 0xB6, 0x87, 0x82, 0x0F, 0x11, 0xE0, 0x81, 0x11, 0xF4, 0xCE, 0x46, 0x2B, 0x6A, 0x48,
];

const CONTAINERS: [&[u8; 4]; 7] = [
    b"moov", b"trak", b"mdia", b"minf", b"stbl", b"dinf", b"edts",
];

/// One box found while scanning the container tree.
struct BoxRef<'a> {
    /// Slash separated path with a per-type ordinal, e.g. `moov#0/trak#1/stbl#0`.
    path: String,
    typ: [u8; 4],
    payload: &'a [u8],
    /// Absolute file offsets of the payload (needed for the `mdat` bounds).
    start: usize,
    end: usize,
}

fn be32(data: &[u8], at: usize) -> Option<u32> {
    let bytes = data.get(at..at.checked_add(4)?)?;
    Some(u32::from_be_bytes([bytes[0], bytes[1], bytes[2], bytes[3]]))
}

fn be64(data: &[u8], at: usize) -> Option<u64> {
    let bytes = data.get(at..at.checked_add(8)?)?;
    let mut raw = [0u8; 8];
    raw.copy_from_slice(bytes);
    Some(u64::from_be_bytes(raw))
}

fn fourcc(typ: &[u8; 4]) -> String {
    typ.iter()
        .map(|byte| if byte.is_ascii_graphic() { *byte as char } else { '.' })
        .collect()
}

fn is_container(typ: &[u8; 4]) -> bool {
    CONTAINERS.iter().any(|candidate| candidate == &typ)
}

/// Recursively collects the box tree down to the containers we care about.
fn scan(data: &[u8]) -> Vec<BoxRef<'_>> {
    let mut out = Vec::new();
    scan_range(data, 0, data.len(), 0, "", &mut out);
    out
}

fn scan_range<'a>(
    data: &'a [u8],
    start: usize,
    end: usize,
    depth: u32,
    prefix: &str,
    out: &mut Vec<BoxRef<'a>>,
) {
    if depth > MAX_DEPTH || out.len() >= MAX_BOXES {
        return;
    }

    let mut pos = start;
    let mut seen: Vec<([u8; 4], u32)> = Vec::new();

    while pos + 8 <= end && out.len() < MAX_BOXES {
        let Some(size_field) = be32(data, pos) else {
            return;
        };
        let mut typ = [0u8; 4];
        typ.copy_from_slice(&data[pos + 4..pos + 8]);

        let (header_len, box_size) = if size_field == 1 {
            match be64(data, pos + 8) {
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

        let ordinal = seen
            .iter()
            .find(|(existing, _)| existing == &typ)
            .map(|(_, count)| *count)
            .unwrap_or(0);
        match seen.iter_mut().find(|(existing, _)| existing == &typ) {
            Some(entry) => entry.1 += 1,
            None => seen.push((typ, 1)),
        }

        let path = if prefix.is_empty() {
            format!("{}#{ordinal}", fourcc(&typ))
        } else {
            format!("{prefix}/{}#{ordinal}", fourcc(&typ))
        };
        let payload = &data[payload_start..box_end];
        out.push(BoxRef {
            path: path.clone(),
            typ,
            payload,
            start: payload_start,
            end: box_end,
        });

        if typ == *b"uuid" {
            // The 16 UUID bytes come before the proprietary child boxes.
            let child_start = payload_start + 16;
            if box_end > child_start {
                scan_range(data, child_start, box_end, depth + 1, &path, out);
            }
        } else if is_container(&typ) {
            scan_range(data, payload_start, box_end, depth + 1, &path, out);
        }

        pos = box_end;
    }
}

/// `(index, offset, size)` of every `CTBO` record (20 bytes each).
pub fn ctbo_entries(payload: &[u8]) -> Vec<(u32, usize, usize)> {
    let mut entries = Vec::new();
    let Some(count) = be32(payload, 0) else {
        return entries;
    };

    for record in 0..count as usize {
        let at = 4 + record * 20;
        let (Some(index), Some(offset), Some(size)) =
            (be32(payload, at), be64(payload, at + 4), be64(payload, at + 12))
        else {
            break;
        };

        if let (Ok(offset), Ok(size)) = (usize::try_from(offset), usize::try_from(size)) {
            entries.push((index, offset, size));
        }
    }

    entries
}

/// `trak` ordinal (0 based) of the `PreviewBig` track, from the `CCDT` records.
fn preview_trak_index(cctp: &[u8]) -> Option<usize> {
    // version/flags(4) + unknown1(4) + lines(4), then the CCDT child boxes.
    let mut pos = 12;

    while pos + 8 <= cctp.len() {
        let size = be32(cctp, pos)? as usize;
        let typ = cctp.get(pos + 4..pos + 8)?;
        if size < 8 || pos.checked_add(size)? > cctp.len() {
            return None;
        }

        if typ == b"CCDT" {
            let body = &cctp[pos + 8..pos + size];
            if body.len() >= 16 {
                let image_type = be64(body, 0)?;
                let trak_index = be32(body, 12)?;
                if image_type == PREVIEW_BIG && trak_index >= 1 {
                    return Some((trak_index - 1) as usize);
                }
            }
        }

        pos += size;
    }

    None
}

/// Byte range of the first sample of a track (`stsz` + `stco`/`co64`).
fn sample0(stsz: &[u8], chunk: &[u8], wide_offsets: bool) -> Option<(usize, usize)> {
    let sample_size = be32(stsz, 4)?;
    let sample_count = be32(stsz, 8)?;
    if sample_count == 0 {
        return None;
    }

    let size = if sample_size > 0 {
        sample_size
    } else {
        be32(stsz, 12)?
    };

    let chunk_count = be32(chunk, 4)?;
    if chunk_count == 0 {
        return None;
    }

    let offset = if wide_offsets {
        be64(chunk, 8)?
    } else {
        u64::from(be32(chunk, 8)?)
    };

    Some((usize::try_from(offset).ok()?, size as usize))
}

/// Returns the full resolution JPEG preview stored in `mdat`, when available.
///
/// `None` means "keep the PRVW preview": no `CCTP`, no `PreviewBig` track, a
/// HEIF/PQ sample instead of a JPEG, or a sample outside the `mdat` bounds.
pub fn full_resolution_preview(data: &[u8]) -> Option<&[u8]> {
    let boxes = scan(data);

    let trak_index = boxes
        .iter()
        .find(|item| item.typ == *b"CCTP")
        .and_then(|item| preview_trak_index(item.payload))?;

    let stbl = format!("moov#0/trak#{trak_index}/mdia#0/minf#0/stbl#0");
    let stsz = boxes
        .iter()
        .find(|item| item.path == format!("{stbl}/stsz#0"))?;
    let chunk = boxes.iter().find(|item| {
        item.path == format!("{stbl}/stco#0") || item.path == format!("{stbl}/co64#0")
    })?;

    let (offset, size) = sample0(stsz.payload, chunk.payload, chunk.typ == *b"co64")?;
    let end = offset.checked_add(size)?;
    if size == 0 || end > data.len() {
        return None;
    }

    // The sample has to live inside `mdat`; `CTBO` index 3 is the fallback when
    // the box tree did not expose the mdat payload.
    if let Some((mdat_start, mdat_end)) = mdat_range(&boxes).or_else(|| ctbo_mdat_range(&boxes))
        && (offset < mdat_start || end > mdat_end)
    {
        return None;
    }

    let bytes = &data[offset..end];
    if bytes.len() < 4 || bytes[0] != 0xFF || bytes[1] != 0xD8 {
        // Some bodies store HDR PQ / HEIF in this track.
        return None;
    }

    Some(bytes)
}

fn mdat_range(boxes: &[BoxRef<'_>]) -> Option<(usize, usize)> {
    boxes
        .iter()
        .find(|item| item.typ == *b"mdat")
        .map(|item| (item.start, item.end))
}

fn ctbo_mdat_range(boxes: &[BoxRef<'_>]) -> Option<(usize, usize)> {
    let ctbo = boxes.iter().find(|item| item.typ == *b"CTBO")?;
    let (_, offset, size) = ctbo_entries(ctbo.payload)
        .into_iter()
        .find(|(index, _, _)| *index == CTBO_MDAT)?;

    Some((offset, offset.checked_add(size)?))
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

    fn ccdt(image_type: u64, trak_index: u32) -> Vec<u8> {
        let mut payload = image_type.to_be_bytes().to_vec();
        payload.extend_from_slice(&0u32.to_be_bytes());
        payload.extend_from_slice(&trak_index.to_be_bytes());
        box_bytes(b"CCDT", &payload)
    }

    fn cctp(records: &[Vec<u8>]) -> Vec<u8> {
        let mut payload = vec![0u8; 4]; // version + flags
        payload.extend_from_slice(&0u32.to_be_bytes()); // unknown1
        payload.extend_from_slice(&(records.len() as u32).to_be_bytes()); // lines
        for record in records {
            payload.extend_from_slice(record);
        }
        box_bytes(b"CCTP", &payload)
    }

    fn stbl(mdat_offset: u32, size: u32) -> Vec<u8> {
        let mut stsz = vec![0u8; 4];
        stsz.extend_from_slice(&size.to_be_bytes()); // sample_size
        stsz.extend_from_slice(&1u32.to_be_bytes()); // sample_count

        let mut stco = vec![0u8; 4];
        stco.extend_from_slice(&1u32.to_be_bytes()); // entry_count
        stco.extend_from_slice(&mdat_offset.to_be_bytes());

        let mut payload = box_bytes(b"stsz", &stsz);
        payload.extend_from_slice(&box_bytes(b"stco", &stco));
        box_bytes(b"stbl", &payload)
    }

    fn trak(mdat_offset: u32, size: u32) -> Vec<u8> {
        let minf = box_bytes(b"minf", &stbl(mdat_offset, size));
        let mdia = box_bytes(b"mdia", &minf);
        box_bytes(b"trak", &mdia)
    }

    /// `ftyp + moov(uuid(CCTP) + trak) + mdat(jpeg)` with real offsets.
    fn sample_cr3(jpeg: &[u8], image_type: u64) -> Vec<u8> {
        build(jpeg, image_type, None)
    }

    fn build(jpeg: &[u8], image_type: u64, forced_offset: Option<u32>) -> Vec<u8> {
        let ftyp = box_bytes(b"ftyp", b"crx \x00\x00\x00\x01crx isom");

        let mut uuid_payload = CANON_UUID.to_vec();
        uuid_payload.extend_from_slice(&cctp(&[ccdt(image_type, 1)]));
        let uuid = box_bytes(b"uuid", &uuid_payload);

        // The sample offset depends on the final moov size, which does not
        // depend on the offset value itself - one probe is enough.
        let moov_without_trak = box_bytes(b"moov", &uuid);
        let trak_probe = trak(0, jpeg.len() as u32);
        let natural = ftyp.len() + moov_without_trak.len() + trak_probe.len() + 8;
        let offset = forced_offset.unwrap_or(natural as u32);

        let mut moov_payload = uuid;
        moov_payload.extend_from_slice(&trak(offset, jpeg.len() as u32));

        let mut file = ftyp;
        file.extend_from_slice(&box_bytes(b"moov", &moov_payload));
        file.extend_from_slice(&box_bytes(b"mdat", jpeg));
        file
    }

    #[test]
    fn finds_the_full_resolution_track_sample() {
        let jpeg = jpeg::sample_jpeg(6000, 4000);
        let data = sample_cr3(&jpeg, PREVIEW_BIG);

        let found = full_resolution_preview(&data).expect("full preview");
        assert_eq!(found, jpeg.as_slice());
        assert_eq!(jpeg::dimensions(found), Some((6000, 4000)));
    }

    #[test]
    fn ignores_other_track_types() {
        let jpeg = jpeg::sample_jpeg(6000, 4000);
        // image_type 1 is the small CRX track, not a JPEG preview.
        assert!(full_resolution_preview(&sample_cr3(&jpeg, 1)).is_none());
    }

    #[test]
    fn rejects_non_jpeg_samples() {
        let not_jpeg = vec![0x00u8; 64];
        assert!(
            full_resolution_preview(&sample_cr3(&not_jpeg, PREVIEW_BIG)).is_none(),
            "HEIF / HDR PQ must fall back to PRVW"
        );
    }

    #[test]
    fn rejects_samples_outside_the_mdat() {
        let jpeg = jpeg::sample_jpeg(6000, 4000);
        let data = build(&jpeg, PREVIEW_BIG, Some(4_000_000));
        assert!(full_resolution_preview(&data).is_none());
    }

    #[test]
    fn missing_cctp_returns_none() {
        let jpeg = jpeg::sample_jpeg(6000, 4000);
        let mut file = box_bytes(b"ftyp", b"crx \x00\x00\x00\x01crx isom");
        file.extend_from_slice(&box_bytes(b"moov", &box_bytes(b"uuid", &CANON_UUID)));
        file.extend_from_slice(&box_bytes(b"mdat", &jpeg));
        assert!(full_resolution_preview(&file).is_none());
    }

    #[test]
    fn parses_ctbo_records() {
        let mut payload = 3u32.to_be_bytes().to_vec();
        for (index, offset, size) in [(1u32, 100u64, 10u64), (2, 200, 20), (3, 300, 30)] {
            payload.extend_from_slice(&index.to_be_bytes());
            payload.extend_from_slice(&offset.to_be_bytes());
            payload.extend_from_slice(&size.to_be_bytes());
        }

        let entries = ctbo_entries(&payload);
        assert_eq!(entries, vec![(1, 100, 10), (2, 200, 20), (3, 300, 30)]);
        assert_eq!(
            entries.iter().find(|(index, _, _)| *index == CTBO_MDAT).map(|(_, o, s)| (*o, *s)),
            Some((300, 30))
        );
    }

    #[test]
    fn tolerates_truncated_ctbo() {
        let mut payload = 5u32.to_be_bytes().to_vec();
        payload.extend_from_slice(&1u32.to_be_bytes());
        // Only 5 bytes of the first record: parsing must stop, not panic.
        payload.extend_from_slice(&[0u8; 5]);
        assert!(ctbo_entries(&payload).is_empty());
    }
}


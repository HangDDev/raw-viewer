//! Binary batching format for thumbnails.
//!
//! Sending 20 previews as one IPC response avoids the per-host connection limit
//! of the WebView entirely and removes ~20 round trips from every navigation.
//!
//! Layout: `[u32 LE json_len][json utf8][jpeg payloads...]`
//! The JSON entries carry `offset`/`length` into the payload area.

use serde::Serialize;

use crate::thumb_cache::ThumbEntry;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct ThumbMeta<'a> {
    path: &'a str,
    width: u32,
    height: u32,
    orientation: u32,
    full_width: u32,
    full_height: u32,
    offset: u32,
    length: u32,
    generated: bool,
}

pub struct FrameItem<'a> {
    pub path: &'a str,
    pub entry: &'a ThumbEntry,
}

/// Packs the thumbnails into a single binary frame.
pub fn encode(items: &[FrameItem<'_>]) -> Vec<u8> {
    let mut metas = Vec::with_capacity(items.len());
    let mut included: Vec<&FrameItem<'_>> = Vec::with_capacity(items.len());
    let mut payload_len = 0u32;

    for item in items {
        let Ok(length) = u32::try_from(item.entry.jpeg.len()) else {
            continue;
        };
        let Some(next_len) = payload_len.checked_add(length) else {
            break;
        };
        let (full_width, full_height) = item.entry.full_size.unwrap_or((0, 0));

        metas.push(ThumbMeta {
            path: item.path,
            width: item.entry.width,
            height: item.entry.height,
            orientation: item.entry.orientation,
            full_width,
            full_height,
            offset: payload_len,
            length,
            generated: item.entry.generated,
        });
        included.push(item);
        payload_len = next_len;
    }

    let json = serde_json::to_vec(&metas).unwrap_or_default();
    let json_len = u32::try_from(json.len()).unwrap_or(0);
    let mut out = Vec::with_capacity(4 + json.len() + payload_len as usize);
    out.extend_from_slice(&json_len.to_le_bytes());
    out.extend_from_slice(&json);

    for item in included {
        out.extend_from_slice(&item.entry.jpeg);
    }

    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::Arc;

    fn entry(width: u32, height: u32, payload: &[u8]) -> ThumbEntry {
        ThumbEntry {
            jpeg: Arc::new(payload.to_vec()),
            width,
            height,
            orientation: 6,
            full_size: Some((6000, 4000)),
            generated: true,
            shooting: Default::default(),
        }
    }

    #[test]
    fn frame_round_trips() {
        let first = entry(1600, 1067, b"\xFF\xD8first-image\xFF\xD9");
        let second = entry(160, 120, b"\xFF\xD8second\xFF\xD9");

        let frame = encode(&[
            FrameItem {
                path: "a.arw",
                entry: &first,
            },
            FrameItem {
                path: "b.arw",
                entry: &second,
            },
        ]);

        let json_len = u32::from_le_bytes(frame[0..4].try_into().unwrap()) as usize;
        let payload = &frame[4 + json_len..];
        let metas: serde_json::Value = serde_json::from_slice(&frame[4..4 + json_len]).unwrap();
        let metas = metas.as_array().unwrap();

        assert_eq!(metas.len(), 2);
        assert_eq!(metas[0]["path"], "a.arw");
        assert_eq!(metas[0]["width"], 1600);
        assert_eq!(metas[0]["fullWidth"], 6000);
        assert_eq!(metas[0]["generated"], true);

        let offset = metas[0]["offset"].as_u64().unwrap() as usize;
        let length = metas[0]["length"].as_u64().unwrap() as usize;
        assert_eq!(&payload[offset..offset + length], first.jpeg.as_slice());

        let offset = metas[1]["offset"].as_u64().unwrap() as usize;
        let length = metas[1]["length"].as_u64().unwrap() as usize;
        assert_eq!(&payload[offset..offset + length], second.jpeg.as_slice());
    }

    #[test]
    fn empty_frame_has_only_the_header() {
        let frame = encode(&[]);
        let json_len = u32::from_le_bytes(frame[0..4].try_into().unwrap()) as usize;

        assert_eq!(frame.len(), 4 + json_len);
        let metas: serde_json::Value = serde_json::from_slice(&frame[4..]).unwrap();
        assert_eq!(metas.as_array().map(Vec::len), Some(0));
    }
}

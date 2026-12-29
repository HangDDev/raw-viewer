//! On-demand sensor analysis (true RAW histogram + exposure headroom).
//!
//! Browsing never touches this module: it decodes the raw mosaic with `rawler`
//! only when the user explicitly asks for it (`R`), so the embedded preview
//! pipeline keeps its millisecond latency.
//!
//! The histogram is WB-neutral (black level subtracted, divided by the white
//! level span) so the clipping ratios and the EV headroom describe the sensor
//! itself instead of a white balanced rendering.

use std::num::NonZeroUsize;
use std::path::Path;
use std::sync::{Arc, Mutex, MutexGuard};

use lru::LruCache;
use serde::Serialize;

/// Linear bins per channel: accurate enough for the EV remap, small enough to
/// travel over IPC (3 x 1024 x 4 bytes).
pub const LINEAR_BINS: usize = 1024;
const CACHE_ENTRIES: usize = 4;
/// Above this pixel count the sampler strides 4x4 instead of 2x2.
const LARGE_SENSOR_PIXELS: u64 = 60_000_000;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RawSensorAnalysis {
    /// False for JPEG/PNG and for containers `rawler` cannot decode.
    pub is_raw: bool,
    /// False when the sensor is not a single plane Bayer layout.
    pub supported: bool,
    pub width: u32,
    pub height: u32,
    pub sampled_pixels: u64,
    /// Sampling stride (2 or 4).
    pub step: u32,
    pub black_levels: [f32; 4],
    pub white_levels: [f32; 4],
    /// As encoded in the file (RGBE order).
    pub wb_coeffs: [f32; 4],
    /// `LINEAR_BINS` bins per channel: 0 = black, last bin = white or above.
    pub linear_red: Vec<u32>,
    pub linear_green: Vec<u32>,
    pub linear_blue: Vec<u32>,
    /// Channel samples that reached the white level (subset of the last bin).
    pub overflow: [u32; 3],
    pub decode_ms: u64,
}

impl RawSensorAnalysis {
    /// Neutral result for files that carry no decodable sensor data.
    pub fn unsupported(is_raw: bool) -> Self {
        Self {
            is_raw,
            supported: false,
            width: 0,
            height: 0,
            sampled_pixels: 0,
            step: 0,
            black_levels: [0.0; 4],
            white_levels: [0.0; 4],
            wb_coeffs: [0.0; 4],
            linear_red: vec![0; LINEAR_BINS],
            linear_green: vec![0; LINEAR_BINS],
            linear_blue: vec![0; LINEAR_BINS],
            overflow: [0; 3],
            decode_ms: 0,
        }
    }
}

/// Small LRU of finished analyses plus the single decode lock.
pub struct RawAnalysisCache {
    entries: Mutex<LruCache<String, Arc<RawSensorAnalysis>>>,
    /// A 45 MP decode needs ~90 MB transiently; keep exactly one in flight.
    decode: Mutex<()>,
}

impl RawAnalysisCache {
    pub fn new() -> Self {
        let capacity = NonZeroUsize::new(CACHE_ENTRIES).expect("cache capacity must be non-zero");
        Self {
            entries: Mutex::new(LruCache::new(capacity)),
            decode: Mutex::new(()),
        }
    }

    fn lock(&self) -> MutexGuard<'_, LruCache<String, Arc<RawSensorAnalysis>>> {
        self.entries
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    /// Cache key: path + size + mtime, so an edited file invalidates itself.
    pub fn key(path: &Path) -> Option<String> {
        let metadata = std::fs::metadata(path).ok()?;
        let modified = metadata
            .modified()
            .ok()
            .and_then(|time| time.duration_since(std::time::UNIX_EPOCH).ok())
            .map(|elapsed| elapsed.as_nanos())
            .unwrap_or(0);

        Some(format!("{}|{}|{}", path.display(), metadata.len(), modified))
    }

    pub fn get(&self, key: &str) -> Option<Arc<RawSensorAnalysis>> {
        self.lock().get(key).cloned()
    }

    pub fn insert(&self, key: String, value: Arc<RawSensorAnalysis>) {
        self.lock().put(key, value);
    }

    /// Serialises the expensive decodes.
    pub fn decode_guard(&self) -> MutexGuard<'_, ()> {
        self.decode
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
    }
}

impl Default for RawAnalysisCache {
    fn default() -> Self {
        Self::new()
    }
}

/// Extensions `rawler` decodes and that are not plain JPEGs.
pub fn is_raw_extension(path: &Path) -> bool {
    let extension = path
        .extension()
        .and_then(|value| value.to_str())
        .map(|value| value.to_ascii_lowercase())
        .unwrap_or_default();

    matches!(
        extension.as_str(),
        "arw"
            | "cr2"
            | "cr3"
            | "nef"
            | "dng"
            | "raf"
            | "rw2"
            | "orf"
            | "pef"
            | "srw"
            | "tif"
            | "tiff"
    )
}

/// Decodes `path` and samples its Bayer plane (blocking).
pub fn analyse(path: &Path) -> Result<RawSensorAnalysis, String> {
    if !is_raw_extension(path) {
        return Ok(RawSensorAnalysis::unsupported(false));
    }

    let started = std::time::Instant::now();

    let image = match rawler::decode_file(path) {
        Ok(image) => image,
        // Unsupported container: the UI simply keeps the embedded JPEG view.
        Err(_) => return Ok(RawSensorAnalysis::unsupported(false)),
    };

    if image.cpp != 1
        || image.width == 0
        || image.height == 0
        || image.camera.cfa.width != 2
        || image.camera.cfa.height != 2
    {
        // Foveon, linear DNG or non-Bayer CFA (e.g. Fujifilm X-Trans 6x6):
        // no 2x2 Bayer plane to sample cleanly.
        return Ok(RawSensorAnalysis::unsupported(true));
    }

    let rawler::RawImageData::Integer(ref pixels) = image.data else {
        // Floating-point DNGs cannot be sampled as u16 without panicking.
        return Ok(RawSensorAnalysis::unsupported(true));
    };

    let (width, height) = (image.width, image.height);
    // A 2x2 stride samples one 2x2 quad per 4x4 block (~11 M samples at 45 MP);
    // very large sensors drop to one quad per 8x8 block.
    let stride = if (width as u64 * height as u64) > LARGE_SENSOR_PIXELS {
        4
    } else {
        2
    };
    let block = stride * 2;

    let black = image.blacklevel.as_bayer_array();
    let white = image.whitelevel.as_bayer_array();
    let wb = image.wb_coeffs;

    let mut bins: [Vec<u32>; 3] = [
        vec![0; LINEAR_BINS],
        vec![0; LINEAR_BINS],
        vec![0; LINEAR_BINS],
    ];
    let mut overflow = [0u32; 3];

    let sampled = accumulate(
        pixels,
        width,
        height,
        block,
        &image.camera.cfa,
        black,
        white,
        &mut bins,
        &mut overflow,
    );

    let [linear_red, linear_green, linear_blue] = bins;

    Ok(RawSensorAnalysis {
        is_raw: true,
        supported: sampled > 0,
        width: width as u32,
        height: height as u32,
        sampled_pixels: sampled,
        step: stride as u32,
        black_levels: black,
        white_levels: white,
        wb_coeffs: wb,
        linear_red,
        linear_green,
        linear_blue,
        overflow,
        decode_ms: started.elapsed().as_millis() as u64,
    })
}

/// One pass over the Bayer plane, filling the three linear histograms.
///
/// Every `block` x `block` region contributes its top-left 2x2 quad, because a
/// plain stride would only ever hit one CFA colour (e.g. all red). `black` and
/// `white` follow the 2x2 quadrant order of the CFA pattern, so a per-quadrant
/// black level offset is honoured.
#[allow(clippy::too_many_arguments)]
fn accumulate(
    data: &[u16],
    width: usize,
    height: usize,
    block: usize,
    cfa: &rawler::cfa::CFA,
    black: [f32; 4],
    white: [f32; 4],
    bins: &mut [Vec<u32>; 3],
    overflow: &mut [u32; 3],
) -> u64 {
    let mut sampled = 0u64;

    for block_y in (0..height).step_by(block) {
        for block_x in (0..width).step_by(block) {
            for dy in 0..2 {
                let y = block_y + dy;
                if y >= height {
                    break;
                }

                for dx in 0..2 {
                    let x = block_x + dx;
                    if x >= width {
                        continue;
                    }

                    let Some(value) = data.get(y * width + x) else {
                        continue;
                    };
                    let Some(channel) = channel_of(cfa.color_at(y, x)) else {
                        continue;
                    };

                    let quadrant = (y % 2) * 2 + (x % 2);
                    let black_level = black[quadrant];
                    let span = (white[quadrant] - black_level).max(1.0);
                    let normalised = (f32::from(*value) - black_level) / span;

                    let bin = if normalised <= 0.0 {
                        0
                    } else if normalised >= 1.0 {
                        overflow[channel] += 1;
                        LINEAR_BINS - 1
                    } else {
                        ((normalised * LINEAR_BINS as f32) as usize).min(LINEAR_BINS - 1)
                    };

                    bins[channel][bin] += 1;
                    sampled += 1;
                }
            }
        }
    }

    sampled
}

/// `rawler`'s `CFAColor`: 0 = red, 1 = green, 2 = blue.
fn channel_of(color: usize) -> Option<usize> {
    match color {
        0..=2 => Some(color),
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use rawler::cfa::CFA;

    fn empty_bins() -> [Vec<u32>; 3] {
        [
            vec![0; LINEAR_BINS],
            vec![0; LINEAR_BINS],
            vec![0; LINEAR_BINS],
        ]
    }

    /// 4x4 RGGB plane: R=1000, G=2000, B=3000.
    fn rggb_plane() -> Vec<u16> {
        let mut data = vec![0u16; 16];
        for y in 0..4 {
            for x in 0..4 {
                data[y * 4 + x] = match (y % 2) * 2 + (x % 2) {
                    0 => 1000,
                    1 | 2 => 2000,
                    _ => 3000,
                };
            }
        }
        data
    }

    #[test]
    fn samples_the_bayer_quadrants() {
        let mut bins = empty_bins();
        let mut overflow = [0u32; 3];

        let sampled = accumulate(
            &rggb_plane(),
            4,
            4,
            4,
            &CFA::new("RGGB"),
            [0.0; 4],
            [4000.0; 4],
            &mut bins,
            &mut overflow,
        );

        assert_eq!(sampled, 4, "one 2x2 quad inside a 4x4 block");
        assert_eq!(bins[0].iter().sum::<u32>(), 1, "one red sample");
        assert_eq!(bins[1].iter().sum::<u32>(), 2, "two green samples");
        assert_eq!(bins[2].iter().sum::<u32>(), 1, "one blue sample");
        assert_eq!(overflow, [0, 0, 0]);
        assert_eq!(bins[0][256], 1, "1000/4000 lands at 0.25");
        assert_eq!(bins[2][768], 1, "3000/4000 lands at 0.75");
    }

    #[test]
    fn counts_values_at_or_above_white_as_overflow() {
        let mut bins = empty_bins();
        let mut overflow = [0u32; 3];

        accumulate(
            &[4000u16; 4],
            2,
            2,
            2,
            &CFA::new("RGGB"),
            [0.0; 4],
            [4000.0; 4],
            &mut bins,
            &mut overflow,
        );

        assert_eq!(overflow, [1, 2, 1]);
        assert_eq!(
            bins[0][LINEAR_BINS - 1],
            1,
            "clipped samples pile up in the last bin"
        );
    }

    #[test]
    fn honours_a_per_quadrant_black_level() {
        let mut bins = empty_bins();
        let mut overflow = [0u32; 3];

        accumulate(
            &[1000u16; 4],
            2,
            2,
            2,
            &CFA::new("RGGB"),
            [1000.0, 500.0, 500.0, 0.0],
            [2000.0, 2500.0, 2500.0, 2000.0],
            &mut bins,
            &mut overflow,
        );

        assert_eq!(bins[0][0], 1, "red sits exactly at its black level");
        assert_eq!(bins[1][256], 2, "green samples land at 0.25");
        assert_eq!(bins[2][512], 1, "blue lands at 0.5");
    }

    #[test]
    fn ignores_non_bayer_cfa_colours() {
        assert_eq!(channel_of(0), Some(0));
        assert_eq!(channel_of(1), Some(1));
        assert_eq!(channel_of(2), Some(2));
        assert_eq!(channel_of(3), None, "CMY / white samples are skipped");
    }

    #[test]
    fn recognises_raw_extensions() {
        assert!(is_raw_extension(Path::new("a.CR3")));
        assert!(is_raw_extension(Path::new("b.NEF")));
        assert!(is_raw_extension(Path::new("c.raf")));
        assert!(!is_raw_extension(Path::new("d.jpg")));
        assert!(!is_raw_extension(Path::new("e")));
    }

    #[test]
    fn unsupported_results_still_carry_bins() {
        let result = RawSensorAnalysis::unsupported(false);
        assert_eq!(result.linear_red.len(), LINEAR_BINS);
        assert!(!result.is_raw);
        assert!(!result.supported);
    }
}

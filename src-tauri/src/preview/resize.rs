//! Fast JPEG downscaling for containers that only embed a full size preview.
//!
//! Decoding is the expensive part (~60-300 ms for 24-61 MP), the resize itself
//! is only a few milliseconds thanks to `fast_image_resize`'s SIMD kernels.
//! The result is ~200 KB, which the WebView decodes in a few milliseconds.
//!
//! Only ever called for files whose container has no ready made medium preview
//! (mostly RAF and plain JPEG); the result is cached on disk by the caller.

use std::io::Cursor;

use fast_image_resize::images::Image;
use fast_image_resize::{FilterType, PixelType, ResizeAlg, ResizeOptions, Resizer};
use image::codecs::jpeg::JpegEncoder;
use image::{ExtendedColorType, ImageReader};

/// Quality of generated previews: visually transparent at fit size, ~200 KB.
const JPEG_QUALITY: u8 = 78;

/// Decodes `jpeg_bytes`, scales it so the long edge is at most `max_long_edge`
/// and re-encodes it. Returns the new bytes and their dimensions.
pub fn downscale(jpeg_bytes: &[u8], max_long_edge: u32) -> Result<(Vec<u8>, u32, u32), String> {
    let reader = ImageReader::new(Cursor::new(jpeg_bytes))
        .with_guessed_format()
        .map_err(|error| format!("failed to read jpeg: {error}"))?;
    let decoded = reader
        .decode()
        .map_err(|error| format!("failed to decode jpeg: {error}"))?;

    let (width, height) = (decoded.width(), decoded.height());
    if width == 0 || height == 0 {
        return Err("decoded jpeg has no pixels".to_string());
    }

    let scale = (max_long_edge as f64 / f64::from(width.max(height))).min(1.0);
    let target_width = ((f64::from(width) * scale).round() as u32).max(1);
    let target_height = ((f64::from(height) * scale).round() as u32).max(1);

    // JPEG decodes to RGB8, so this is a move, not a conversion.
    let source_pixels = decoded.into_rgb8().into_raw();
    let source = Image::from_vec_u8(width, height, source_pixels, PixelType::U8x3)
        .map_err(|error| format!("failed to wrap source image: {error}"))?;

    let mut target = Image::new(target_width, target_height, PixelType::U8x3);
    let mut resizer = Resizer::new();
    let options = ResizeOptions::new().resize_alg(ResizeAlg::Convolution(FilterType::Box));
    resizer
        .resize(&source, &mut target, &options)
        .map_err(|error| format!("failed to resize image: {error}"))?;

    let mut out = Vec::with_capacity((target_width as usize * target_height as usize) / 6);
    let mut encoder = JpegEncoder::new_with_quality(&mut out, JPEG_QUALITY);
    encoder
        .encode(
            target.buffer(),
            target_width,
            target_height,
            ExtendedColorType::Rgb8,
        )
        .map_err(|error| format!("failed to encode jpeg: {error}"))?;

    Ok((out, target_width, target_height))
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Tiny real JPEG produced by our own encoder.
    fn sample_jpeg(width: u32, height: u32) -> Vec<u8> {
        let pixels = vec![128u8; (width * height * 3) as usize];
        let mut out = Vec::new();
        let mut encoder = JpegEncoder::new_with_quality(&mut out, 90);
        encoder
            .encode(&pixels, width, height, ExtendedColorType::Rgb8)
            .expect("sample should encode");
        out
    }

    #[test]
    fn downscales_to_the_requested_long_edge() {
        let source = sample_jpeg(6000, 4000);
        let (thumb, width, height) = downscale(&source, 1600).expect("downscale should succeed");

        assert!(
            thumb.len() < source.len(),
            "the preview must be much smaller"
        );
        assert_eq!((width, height), (1600, 1067));
        assert_eq!(
            image::guess_format(&thumb).unwrap(),
            image::ImageFormat::Jpeg
        );
    }

    #[test]
    fn keeps_small_images_untouched_in_size() {
        let source = sample_jpeg(800, 600);
        let (_, width, height) = downscale(&source, 1600).expect("downscale should succeed");
        assert_eq!((width, height), (800, 600));
    }

    #[test]
    fn rejects_garbage_input() {
        assert!(downscale(b"not a jpeg", 1600).is_err());
    }
}

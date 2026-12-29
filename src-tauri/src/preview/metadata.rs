//! EXIF metadata parsed from bytes that are already in memory.
//!
//! Both the RAW container (TIFF based) and the extracted preview JPEG are fed
//! through the same reader, so the metadata never costs a second `File::open`.

/// Numeric ids of the dimension tags, needed because the TIFF namespace and the
/// EXIF namespace expose the same number under different `Tag` variants.
const PIXEL_X_DIMENSION: u16 = 0xA002;
const PIXEL_Y_DIMENSION: u16 = 0xA003;

/// Shooting parameter tag ids, used by the namespace agnostic fallback lookup.
const EXPOSURE_TIME: u16 = 0x829A;
const F_NUMBER: u16 = 0x829D;
const PHOTO_SENSITIVITY: u16 = 0x8827;
const FOCAL_LENGTH: u16 = 0x920A;

/// Camera settings shown in the inspector sidebar.
#[derive(Debug, Clone, Copy, Default, PartialEq)]
pub struct Shooting {
    /// `(numerator, denominator)` of `ExposureTime`, e.g. `(1, 250)`.
    pub exposure: Option<(u32, u32)>,
    pub f_number: Option<f32>,
    pub iso: Option<u32>,
    pub focal_length: Option<f32>,
}

impl Shooting {
    /// Formats `ExposureTime` the way a camera displays it.
    ///
    /// Cameras write the value as an arbitrary rational (`1/250`, but also
    /// `10/2500` or `10/40000`), so the decision is made on the resulting
    /// seconds instead of on `numerator == 1`:
    ///
    /// * `>= 1s`    -> `2`, `1.3`
    /// * `0.3s..1s` -> `0.3`, `0.5`, `0.8`
    /// * `< 0.3s`   -> `1/250`, `1/4000` (reciprocal, rounded)
    pub fn exposure_label(&self) -> Option<String> {
        let (numerator, denominator) = self.exposure?;
        if numerator == 0 || denominator == 0 {
            return None;
        }

        let seconds = f64::from(numerator) / f64::from(denominator);

        if seconds >= 1.0 {
            // Whole seconds stay bare ("2"); anything else keeps one decimal.
            let rounded = seconds.round();
            if (seconds - rounded).abs() < 1e-9 {
                return Some(format!("{}", rounded as u64));
            }
            return Some(format!("{seconds:.1}"));
        }

        if seconds >= 0.3 {
            // Camera convention for the slow end: 0.3s, 0.4s, 0.5s, 0.8s.
            return Some(format!("{seconds:.1}"));
        }

        // Anything faster is shown as a fraction, which also fixes non unit
        // numerators like 10/2500 and 10/40000 (they used to become "0.0").
        let divisor = (f64::from(denominator) / f64::from(numerator)).round();
        Some(format!("1/{}", divisor as u64))
    }
}

#[derive(Debug, Clone, Copy)]
pub struct Metadata {
    /// EXIF orientation, 1 - 8.
    pub orientation: u32,
    /// Full (sensor) dimensions when the EXIF block provides them.
    pub dimensions: Option<(u32, u32)>,
    /// Exposure, aperture, ISO and focal length.
    pub shooting: Shooting,
}

impl Default for Metadata {
    fn default() -> Self {
        Self {
            orientation: 1,
            dimensions: None,
            shooting: Shooting::default(),
        }
    }
}

impl Metadata {
    /// Reads the EXIF block of a TIFF based RAW container or a JPEG stream.
    ///
    /// Returns `None` for containers the EXIF crate cannot parse (CR3, RAF), in
    /// which case the caller retries with the embedded preview JPEG.
    pub fn from_container(data: &[u8]) -> Option<Self> {
        let mut cursor = std::io::Cursor::new(data);
        let exif = exif::Reader::new().read_from_container(&mut cursor).ok()?;
        Some(Self::from_exif(&exif))
    }

    fn from_exif(exif: &exif::Exif) -> Self {
        let orientation = exif
            .get_field(exif::Tag::Orientation, exif::In::PRIMARY)
            .and_then(|field| field.value.get_uint(0))
            .filter(|value| (1..=8).contains(value))
            .unwrap_or(1);

        let width = dimension(exif, exif::Tag::PixelXDimension, PIXEL_X_DIMENSION);
        let height = dimension(exif, exif::Tag::PixelYDimension, PIXEL_Y_DIMENSION);

        let dimensions = match (width, height) {
            (Some(width), Some(height)) if width > 0 && height > 0 => Some((width, height)),
            _ => None,
        };

        let shooting = Shooting {
            exposure: rational(exif, exif::Tag::ExposureTime, EXPOSURE_TIME)
                .filter(|(numerator, denominator)| *numerator > 0 && *denominator > 0),
            f_number: ratio(exif, exif::Tag::FNumber, F_NUMBER),
            iso: uint(exif, exif::Tag::PhotographicSensitivity, PHOTO_SENSITIVITY)
                .filter(|value| *value > 0),
            focal_length: ratio(exif, exif::Tag::FocalLength, FOCAL_LENGTH),
        };

        Self {
            orientation,
            dimensions,
            shooting,
        }
    }
}

/// `PixelXDimension` / `PixelYDimension` live in the EXIF sub IFD, but some
/// writers put the same tag numbers into IFD0 where they are exposed under the
/// TIFF namespace - so look the tag up semantically first and by number second.
fn dimension(exif: &exif::Exif, tag: exif::Tag, number: u16) -> Option<u32> {
    uint(exif, tag, number)
}

/// Reads an unsigned tag value, namespace agnostic.
fn uint(exif: &exif::Exif, tag: exif::Tag, number: u16) -> Option<u32> {
    if let Some(value) = exif
        .get_field(tag, exif::In::PRIMARY)
        .and_then(|field| field.value.get_uint(0))
    {
        return Some(value);
    }

    exif.fields()
        .find(|field| field.tag.number() == number)
        .and_then(|field| field.value.get_uint(0))
}

/// Reads a `RATIONAL` tag as `(numerator, denominator)`.
fn rational(exif: &exif::Exif, tag: exif::Tag, number: u16) -> Option<(u32, u32)> {
    fn first_ratio(field: &exif::Field) -> Option<(u32, u32)> {
        match &field.value {
            exif::Value::Rational(values) => values.first().map(|value| (value.num, value.denom)),
            _ => None,
        }
    }

    if let Some(field) = exif.get_field(tag, exif::In::PRIMARY)
        && let Some(value) = first_ratio(field)
    {
        return Some(value);
    }

    exif.fields()
        .find(|field| field.tag.number() == number)
        .and_then(first_ratio)
}

/// `RATIONAL` tag as a positive finite float (aperture, focal length).
fn ratio(exif: &exif::Exif, tag: exif::Tag, number: u16) -> Option<f32> {
    rational(exif, tag, number)
        .filter(|(numerator, denominator)| *numerator > 0 && *denominator > 0)
        .map(|(numerator, denominator)| numerator as f32 / denominator as f32)
        .filter(|value| value.is_finite() && *value > 0.0)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn entry(tag: u16, typ: u16, count: u32, value: [u8; 4]) -> [u8; 12] {
        let mut bytes = [0u8; 12];
        bytes[0..2].copy_from_slice(&tag.to_le_bytes());
        bytes[2..4].copy_from_slice(&typ.to_le_bytes());
        bytes[4..8].copy_from_slice(&count.to_le_bytes());
        bytes[8..12].copy_from_slice(&value);
        bytes
    }

    /// Classic little-endian TIFF with orientation, dimensions and the four
    /// shooting tags (the `RATIONAL` values live in an out-of-line block).
    fn sample_tiff() -> Vec<u8> {
        const ENTRY_COUNT: usize = 7;
        const IFD_OFFSET: usize = 8;
        let extra_offset = IFD_OFFSET + 2 + ENTRY_COUNT * 12 + 4;

        let mut bytes = Vec::new();
        bytes.extend_from_slice(b"II");
        bytes.extend_from_slice(&42u16.to_le_bytes());
        bytes.extend_from_slice(&(IFD_OFFSET as u32).to_le_bytes());
        bytes.extend_from_slice(&(ENTRY_COUNT as u16).to_le_bytes());

        bytes.extend_from_slice(&entry(0x0112, 3, 1, [6, 0, 0, 0])); // Orientation = 6
        bytes.extend_from_slice(&entry(
            EXPOSURE_TIME,
            5,
            1,
            (extra_offset as u32).to_le_bytes(),
        ));
        bytes.extend_from_slice(&entry(
            F_NUMBER,
            5,
            1,
            ((extra_offset + 8) as u32).to_le_bytes(),
        ));
        bytes.extend_from_slice(&entry(PHOTO_SENSITIVITY, 3, 1, [0x20, 0x03, 0, 0])); // ISO 800
        bytes.extend_from_slice(&entry(
            FOCAL_LENGTH,
            5,
            1,
            ((extra_offset + 16) as u32).to_le_bytes(),
        ));
        bytes.extend_from_slice(&entry(PIXEL_X_DIMENSION, 4, 1, 6000u32.to_le_bytes()));
        bytes.extend_from_slice(&entry(PIXEL_Y_DIMENSION, 4, 1, 4000u32.to_le_bytes()));

        bytes.extend_from_slice(&0u32.to_le_bytes()); // no next IFD
        assert_eq!(bytes.len(), extra_offset);

        bytes.extend_from_slice(&1u32.to_le_bytes()); // ExposureTime 1/250
        bytes.extend_from_slice(&250u32.to_le_bytes());
        bytes.extend_from_slice(&28u32.to_le_bytes()); // FNumber 28/10
        bytes.extend_from_slice(&10u32.to_le_bytes());
        bytes.extend_from_slice(&35u32.to_le_bytes()); // FocalLength 35/1
        bytes.extend_from_slice(&1u32.to_le_bytes());

        bytes
    }

    fn minimal_tiff() -> Vec<u8> {
        let mut bytes = Vec::new();
        bytes.extend_from_slice(b"II");
        bytes.extend_from_slice(&42u16.to_le_bytes());
        bytes.extend_from_slice(&8u32.to_le_bytes());
        bytes.extend_from_slice(&1u16.to_le_bytes());
        bytes.extend_from_slice(&entry(0x0112, 3, 1, [6, 0, 0, 0]));
        bytes.extend_from_slice(&0u32.to_le_bytes());
        bytes
    }

    #[test]
    fn reads_orientation_dimensions_and_shooting_parameters() {
        let metadata = Metadata::from_container(&sample_tiff()).expect("metadata should parse");

        assert_eq!(metadata.orientation, 6);
        assert_eq!(metadata.dimensions, Some((6000, 4000)));

        assert_eq!(metadata.shooting.exposure, Some((1, 250)));
        assert_eq!(metadata.shooting.exposure_label().as_deref(), Some("1/250"));
        assert!((metadata.shooting.f_number.expect("aperture") - 2.8).abs() < 1e-6);
        assert_eq!(metadata.shooting.iso, Some(800));
        assert!((metadata.shooting.focal_length.expect("focal length") - 35.0).abs() < 1e-6);
    }

    #[test]
    fn a_container_without_shooting_tags_reports_none() {
        let metadata = Metadata::from_container(&minimal_tiff()).expect("metadata should parse");

        assert_eq!(metadata.orientation, 6);
        assert_eq!(metadata.shooting, Shooting::default());
        assert_eq!(metadata.shooting.exposure_label(), None);
    }

    #[test]
    fn exposure_labels_cover_whole_and_fractional_seconds() {
        let mut shooting = Shooting {
            exposure: Some((2, 1)),
            ..Shooting::default()
        };
        assert_eq!(shooting.exposure_label().as_deref(), Some("2"));

        shooting.exposure = Some((13, 10));
        assert_eq!(shooting.exposure_label().as_deref(), Some("1.3"));

        shooting.exposure = Some((1, 8000));
        assert_eq!(shooting.exposure_label().as_deref(), Some("1/8000"));

        shooting.exposure = Some((0, 0));
        assert_eq!(shooting.exposure_label(), None);
    }

    #[test]
    fn exposure_labels_normalise_non_unit_rationals() {
        // Cameras store 1/250 as 10/2500 and 1/4000 as 10/40000; deciding on
        // `numerator == 1` used to round every one of those to "0.0".
        let cases: [(u32, u32, Option<&str>); 11] = [
            (1, 250, Some("1/250")),
            (10, 2500, Some("1/250")),
            (10, 40000, Some("1/4000")),
            (1, 8000, Some("1/8000")),
            (4, 10, Some("0.4")),
            (1, 2, Some("0.5")),
            (8, 10, Some("0.8")),
            (2, 1, Some("2")),
            (13, 10, Some("1.3")),
            (1, 1, Some("1")),
            (0, 1, None),
        ];

        for (numerator, denominator, expected) in cases {
            let shooting = Shooting {
                exposure: Some((numerator, denominator)),
                ..Shooting::default()
            };
            assert_eq!(
                shooting.exposure_label().as_deref(),
                expected,
                "{numerator}/{denominator} must format the way the camera shows it"
            );
        }
    }

    #[test]
    fn rejects_unparsable_input() {
        assert!(Metadata::from_container(b"FUJIFILMCCD-RAW whatever").is_none());
    }

    #[test]
    fn zero_denominator_rationals_return_none_instead_of_infinity() {
        let extra_offset = 8 + 2 + 2 * 12 + 4;
        let mut bytes = Vec::new();
        bytes.extend_from_slice(b"II");
        bytes.extend_from_slice(&42u16.to_le_bytes());
        bytes.extend_from_slice(&8u32.to_le_bytes());
        bytes.extend_from_slice(&2u16.to_le_bytes());
        bytes.extend_from_slice(&entry(F_NUMBER, 5, 1, (extra_offset as u32).to_le_bytes()));
        bytes.extend_from_slice(&entry(
            FOCAL_LENGTH,
            5,
            1,
            ((extra_offset + 8) as u32).to_le_bytes(),
        ));
        bytes.extend_from_slice(&0u32.to_le_bytes());
        bytes.extend_from_slice(&28u32.to_le_bytes());
        bytes.extend_from_slice(&0u32.to_le_bytes()); // denominator 0
        bytes.extend_from_slice(&50u32.to_le_bytes());
        bytes.extend_from_slice(&0u32.to_le_bytes()); // denominator 0

        let metadata = Metadata::from_container(&bytes).expect("valid tiff");
        assert_eq!(metadata.shooting.f_number, None);
        assert_eq!(metadata.shooting.focal_length, None);
    }
}

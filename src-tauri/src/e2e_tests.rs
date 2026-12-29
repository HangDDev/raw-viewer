//! End-to-end integration tests driving the real backend state, image encoders,
//! EXIF parser, disk cache, XMP sidecars, staging/reject workflows, and
//! authorization boundary on real generated JPEG and TIFF-RAW files.

use std::path::PathBuf;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use image::codecs::jpeg::JpegEncoder;
use image::ExtendedColorType;

use crate::cache::AppState;
use crate::editors;
use crate::preview::metadata::Metadata;
use crate::scanner;
use crate::thumbs::{self, FrameItem};

fn temp_dir(label: &str) -> PathBuf {
    let stamp = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|elapsed| elapsed.as_nanos())
        .unwrap_or(0);
    let dir = std::env::temp_dir().join(format!(
        "raw-viewer-e2e-{label}-{}-{stamp}",
        std::process::id()
    ));
    std::fs::create_dir_all(&dir).expect("temp dir");
    dir
}

fn tiff_entry(tag: u16, typ: u16, count: u32, value: [u8; 4]) -> [u8; 12] {
    let mut bytes = [0u8; 12];
    bytes[0..2].copy_from_slice(&tag.to_le_bytes());
    bytes[2..4].copy_from_slice(&typ.to_le_bytes());
    bytes[4..8].copy_from_slice(&count.to_le_bytes());
    bytes[8..12].copy_from_slice(&value);
    bytes
}

/// Builds a real encoded JPEG with an APP1 EXIF segment carrying orientation,
/// sensor dimensions, and telephoto shooting parameters (e.g. 800mm).
fn real_portrait_jpeg(width: u32, height: u32, orientation: u16, focal_mm: u32) -> Vec<u8> {
    let pixels = vec![110u8; (width * height * 3) as usize];
    let mut bare = Vec::new();
    JpegEncoder::new_with_quality(&mut bare, 75)
        .encode(&pixels, width, height, ExtendedColorType::Rgb8)
        .expect("encode real jpeg");
    assert_eq!(&bare[0..2], &[0xFF, 0xD8]);

    // Build TIFF APP1 EXIF block.
    const ENTRY_COUNT: usize = 7;
    const IFD_OFFSET: usize = 8;
    let extra_offset = IFD_OFFSET + 2 + ENTRY_COUNT * 12 + 4;

    let mut tiff = Vec::new();
    tiff.extend_from_slice(b"II");
    tiff.extend_from_slice(&42u16.to_le_bytes());
    tiff.extend_from_slice(&(IFD_OFFSET as u32).to_le_bytes());
    tiff.extend_from_slice(&(ENTRY_COUNT as u16).to_le_bytes());

    tiff.extend_from_slice(&tiff_entry(
        0x0112,
        3,
        1,
        [orientation as u8, (orientation >> 8) as u8, 0, 0],
    ));
    tiff.extend_from_slice(&tiff_entry(0x829A, 5, 1, (extra_offset as u32).to_le_bytes()));
    tiff.extend_from_slice(&tiff_entry(
        0x829D,
        5,
        1,
        ((extra_offset + 8) as u32).to_le_bytes(),
    ));
    tiff.extend_from_slice(&tiff_entry(0x8827, 3, 1, [0x20, 0x03, 0, 0])); // ISO 800
    tiff.extend_from_slice(&tiff_entry(
        0x920A,
        5,
        1,
        ((extra_offset + 16) as u32).to_le_bytes(),
    ));
    tiff.extend_from_slice(&tiff_entry(0xA002, 4, 1, width.to_le_bytes()));
    tiff.extend_from_slice(&tiff_entry(0xA003, 4, 1, height.to_le_bytes()));
    tiff.extend_from_slice(&0u32.to_le_bytes());

    // Rationals: 1/250s, f/5.6, focal_mm/1
    tiff.extend_from_slice(&1u32.to_le_bytes());
    tiff.extend_from_slice(&250u32.to_le_bytes());
    tiff.extend_from_slice(&56u32.to_le_bytes());
    tiff.extend_from_slice(&10u32.to_le_bytes());
    tiff.extend_from_slice(&focal_mm.to_le_bytes());
    tiff.extend_from_slice(&1u32.to_le_bytes());

    let mut app1 = b"Exif\0\0".to_vec();
    app1.extend_from_slice(&tiff);
    let seg_len = (app1.len() + 2) as u16;

    let mut out = Vec::with_capacity(bare.len() + app1.len() + 4);
    out.extend_from_slice(&[0xFF, 0xD8, 0xFF, 0xE1]);
    out.extend_from_slice(&seg_len.to_be_bytes());
    out.extend_from_slice(&app1);
    out.extend_from_slice(&bare[2..]);
    out
}

/// Builds a TIFF-based RAW container (`.NEF`) carrying Orientation=6 in IFD0
/// and embedding an actual decodable JPEG preview.
fn real_tiff_raw(embedded_jpeg: &[u8], orientation: u16) -> Vec<u8> {
    let ifd_offset = 8usize;
    let entry_count = 3usize;
    let preview_offset = ifd_offset + 2 + entry_count * 12 + 4;

    let mut bytes = Vec::new();
    bytes.extend_from_slice(b"II");
    bytes.extend_from_slice(&42u16.to_le_bytes());
    bytes.extend_from_slice(&(ifd_offset as u32).to_le_bytes());
    bytes.extend_from_slice(&(entry_count as u16).to_le_bytes());

    bytes.extend_from_slice(&tiff_entry(
        0x0112,
        3,
        1,
        [orientation as u8, (orientation >> 8) as u8, 0, 0],
    ));
    bytes.extend_from_slice(&tiff_entry(0x0201, 4, 1, (preview_offset as u32).to_le_bytes()));
    bytes.extend_from_slice(&tiff_entry(
        0x0202,
        4,
        1,
        (embedded_jpeg.len() as u32).to_le_bytes(),
    ));
    bytes.extend_from_slice(&0u32.to_le_bytes());
    assert_eq!(bytes.len(), preview_offset);
    bytes.extend_from_slice(embedded_jpeg);
    bytes
}

#[test]
fn full_pipeline_portrait_jpeg_and_raw_preview_orientation_cache_xmp_and_culling() {
    let shoot = temp_dir("shoot");
    let cache_dir = temp_dir("cache");
    let config_dir = temp_dir("config");
    let outside = temp_dir("outside");

    let portrait_jpg_bytes = real_portrait_jpeg(3000, 2000, 6, 800);
    let embedded_bytes = real_portrait_jpeg(1600, 1067, 6, 800);
    let nef_bytes = real_tiff_raw(&embedded_bytes, 6);

    let portrait_jpg = shoot.join("IMG_0001.JPG");
    let pair_nef = shoot.join("DSC_0002.NEF");
    let pair_jpg = shoot.join("DSC_0002.JPG");
    let outside_jpg = outside.join("SECRET.JPG");
    let fake_exe = shoot.join("notepad.exe");

    std::fs::write(&portrait_jpg, &portrait_jpg_bytes).unwrap();
    std::fs::write(&pair_nef, &nef_bytes).unwrap();
    std::fs::write(&pair_jpg, &embedded_bytes).unwrap();
    std::fs::write(&outside_jpg, &embedded_bytes).unwrap();
    std::fs::write(&fake_exe, b"MZ").unwrap();

    let state = AppState::new();
    state.thumbs.set_dir(cache_dir.clone());
    state.scope.set_config_dir(config_dir.clone());

    // 1. Authorization scope enforcement.
    assert!(state.scope.authorize_photo(&portrait_jpg).is_err());
    let (authorized_dir, changed) = state.scope.set_active_folder(&shoot).expect("authorize");
    assert!(!changed);
    assert!(state.scope.authorize_folder(&shoot).is_ok());
    assert!(state.scope.authorize_photo(&outside_jpg).is_err());
    assert!(state.scope.authorize_photo(&fake_exe).is_err());

    // 2. Folder scan lists only supported images.
    let scanned = scanner::scan_folder(&authorized_dir.to_string_lossy()).expect("scan");
    assert_eq!(scanned.len(), 3);

    // 3. Fast tier (downscales 3000x2000 -> 1600x1067, caches RVTH3 on disk).
    let auth_jpg = state.scope.authorize_photo(&portrait_jpg).unwrap();
    let thumb = state.thumbs.load(&auth_jpg).expect("fast thumb");
    assert_eq!(thumb.orientation, 6);
    assert_eq!(thumb.width, 1600);
    assert_eq!(thumb.height, 1067);
    assert!(thumb.generated);
    assert_eq!(thumb.full_size, Some((3000, 2000)));
    assert_eq!(thumb.shooting.exposure_label().as_deref(), Some("1/250"));
    assert!((thumb.shooting.focal_length.unwrap() - 800.0).abs() < 0.01);

    // Drop RAM cache and reload from RVTH3 disk cache: 800mm must survive intact.
    state.thumbs.clear_memory();
    let disk_thumb = state.thumbs.load(&auth_jpg).expect("disk hit");
    assert!((disk_thumb.shooting.focal_length.unwrap() - 800.0).abs() < 0.01);
    assert_eq!(disk_thumb.orientation, 6);

    // Binary IPC frame encodes cleanly.
    let frame = thumbs::encode(&[FrameItem {
        path: &portrait_jpg.to_string_lossy(),
        entry: disk_thumb.as_ref(),
    }]);
    let json_len = u32::from_le_bytes(frame[0..4].try_into().unwrap()) as usize;
    assert!(4 + json_len < frame.len());

    // 4. Full tier (preview://): EXIF orientation inside delivered JPEG must be
    // neutralized to 1 so WebView2 never double-rotates, while JPEG remains decodable!
    let full = state.cache.load(&auth_jpg).expect("full preview");
    assert_eq!(
        Metadata::from_container(&full.jpeg).unwrap().orientation,
        1,
        "delivered Full JPEG must have neutralized EXIF orientation"
    );
    let decoded_full = image::load_from_memory(&full.jpeg).expect("still valid JPEG");
    assert_eq!((decoded_full.width(), decoded_full.height()), (3000, 2000));

    // Same for embedded TIFF-RAW preview (1600x1067, not downscaled).
    let auth_nef = state.scope.authorize_photo(&pair_nef).unwrap();
    let nef_thumb = state.thumbs.load(&auth_nef).expect("nef fast");
    assert_eq!(nef_thumb.orientation, 6);
    assert!(!nef_thumb.generated);
    assert_eq!(
        Metadata::from_container(&nef_thumb.jpeg).unwrap().orientation,
        1,
        "unresized Fast JPEG must also have neutralized EXIF orientation"
    );

    // 5. Lossless XMP rating + label + RAW+JPEG sibling reject & undo.
    let meta = state.xmp.set_rating(&auth_nef, 5).expect("rate");
    assert_eq!(meta.rating, 5);
    let meta = state.xmp.set_label(&auth_nef, Some("Red")).expect("label");
    assert_eq!(meta.label.as_deref(), Some("Red"));

    let outcome = state.rejects.reject(&auth_nef).expect("reject raw");
    state.invalidate_path(&auth_nef);
    assert_eq!(outcome.depth, 1);
    assert!(state.thumbs.get(&auth_nef).is_none(), "RAM cache invalidated");
    assert!(pair_jpg.is_file());
    assert!(
        shoot.join("DSC_0002.xmp").is_file(),
        "JPEG sibling keeps its shared sidecar"
    );

    let restored = state.rejects.undo().expect("undo").expect("restored path");
    assert_eq!(restored, auth_nef);

    // 6. Switching to another folder reports `changed = true` and isolates undo.
    let (_, switched) = state.scope.set_active_folder(&outside).expect("switch");
    assert!(switched);
    state.rejects.clear();
    assert_eq!(state.rejects.depth(), 0);

    // 7. Editor staging + restore + authorization boundary.
    state.scope.set_active_folder(&shoot).expect("switch back");
    let custom_editor = outside.join("custom-editor.exe");
    std::fs::write(&custom_editor, b"bin").unwrap();
    assert!(state.scope.authorize_editor(&custom_editor).is_err());
    state
        .scope
        .register_custom_editor(&custom_editor)
        .expect("trust custom");
    assert!(state.scope.authorize_editor(&custom_editor).is_ok());

    let staged = editors::stage_selected(std::slice::from_ref(&auth_jpg)).expect("stage");
    assert_eq!(staged.len(), 1);
    assert_eq!(editors::count_selected(&shoot), 1);
    let restored_count = editors::restore_selected(&shoot).expect("restore");
    assert_eq!(restored_count, 1);
    assert!(portrait_jpg.is_file());

    let _ = std::fs::remove_dir_all(&shoot);
    let _ = std::fs::remove_dir_all(&cache_dir);
    let _ = std::fs::remove_dir_all(&config_dir);
    let _ = std::fs::remove_dir_all(&outside);
}

#[test]
fn malformed_and_dos_inputs_fail_fast_without_panicking() {
    let dir = temp_dir("malformed");

    // 1. 1.2 MB crafted file full of repeated FF D8 FF (old code hung in O(N^2)).
    let soi_storm = dir.join("storm.arw");
    let mut payload = Vec::with_capacity(1_200_000);
    for _ in 0..400_000 {
        payload.extend_from_slice(&[0xFF, 0xD8, 0xFF]);
    }
    std::fs::write(&soi_storm, &payload).unwrap();

    let started = Instant::now();
    assert!(
        crate::preview::extract_embedded_preview(&soi_storm, crate::preview::Tier::Fast).is_err()
    );
    assert!(
        started.elapsed() < Duration::from_secs(2),
        "SOI storm must fail fast in O(N), took {:?}",
        started.elapsed()
    );

    // 2. Oversized 5 MB XMP sidecar must not be read into memory on scan.
    let big_xmp_photo = dir.join("BIG.JPG");
    std::fs::write(&big_xmp_photo, &real_portrait_jpeg(100, 100, 1, 50)).unwrap();
    std::fs::write(dir.join("BIG.xmp"), vec![b' '; 5 * 1024 * 1024]).unwrap();
    let entries = scanner::scan_folder(&dir.to_string_lossy()).expect("scan survives huge xmp");
    assert_eq!(entries.len(), 2);
    assert!(crate::xmp::write_rating(&big_xmp_photo, 3).is_err());

    let _ = std::fs::remove_dir_all(&dir);
}

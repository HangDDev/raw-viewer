//! Two level cache for the lightweight fit-view previews.
//!
//! Level 1 is an in-memory LRU (100 entries, ~20 MB of JPEG bytes), level 2 is a
//! disk cache that survives restarts, so a folder only ever pays the
//! decode+resize cost once. A single render lock keeps the transient memory of
//! a 61 MP decode (~180 MB) bounded regardless of how many threads ask for
//! thumbnails at the same time.

use std::collections::HashSet;
use std::num::NonZeroUsize;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Condvar, Mutex, MutexGuard};
use std::time::{Duration, SystemTime};

use lru::LruCache;

use crate::cache::CacheStats;
use crate::preview::metadata::Shooting;
use crate::preview::{self, Tier, jpeg};

/// Upper bound for the in-memory cache (the [-5, +15] window fits easily).
pub const THUMB_CACHE_CAPACITY: usize = 100;
/// Byte budget of the in-memory cache (~200 KB per preview).
pub const THUMB_CACHE_BYTES: usize = 32 * 1024 * 1024;
/// Byte budget of the on-disk cache.
pub const DISK_CACHE_BYTES: u64 = 512 * 1024 * 1024;

/// Format version 3: `focal_length` widened to `u32` (hundredths of mm) so
/// super-telephoto lenses (> 655.35 mm) are never truncated.
const DISK_MAGIC: &[u8; 5] = b"RVTH3";
const HEADER_LEN: usize = 5 + 5 * 4 + 1 + 4 + 4 + 2 + 4 + 4;
/// Trigger a background disk prune after this many disk writes.
const PRUNE_EVERY_WRITES: u64 = 128;
/// Touch cached file mtime on hit only when older than this to keep LRU fresh
/// without thrashing disk metadata.
const LRU_TOUCH_AGE: Duration = Duration::from_secs(60);

static TMP_SEQUENCE: AtomicU64 = AtomicU64::new(0);

pub struct ThumbEntry {
    pub jpeg: Arc<Vec<u8>>,
    pub width: u32,
    pub height: u32,
    pub orientation: u32,
    pub full_size: Option<(u32, u32)>,
    /// True when the preview was produced by decoding and re-encoding.
    pub generated: bool,
    /// Exposure, aperture, ISO and focal length.
    pub shooting: Shooting,
}

impl ThumbEntry {
    fn build(payload: preview::PreviewPayload) -> Self {
        let (width, height) = jpeg::dimensions(&payload.jpeg).unwrap_or((0, 0));

        Self {
            jpeg: Arc::new(payload.jpeg),
            width,
            height,
            orientation: payload.orientation,
            full_size: payload.full_size,
            generated: payload.generated,
            shooting: payload.shooting,
        }
    }

    fn byte_len(&self) -> usize {
        self.jpeg.len()
    }
}

struct Inner {
    entries: LruCache<PathBuf, Arc<ThumbEntry>>,
    bytes: usize,
    loading: HashSet<PathBuf>,
    dir: Option<PathBuf>,
}

pub struct ThumbCache {
    inner: Mutex<Inner>,
    ready: Condvar,
    /// Serialises the expensive decode+resize pipeline.
    render: Mutex<()>,
    writes_since_prune: AtomicU64,
}

impl ThumbCache {
    pub fn new() -> Self {
        let capacity = NonZeroUsize::new(THUMB_CACHE_CAPACITY).expect("capacity must be non-zero");
        Self {
            inner: Mutex::new(Inner {
                entries: LruCache::new(capacity),
                bytes: 0,
                loading: HashSet::new(),
                dir: None,
            }),
            ready: Condvar::new(),
            render: Mutex::new(()),
            writes_since_prune: AtomicU64::new(0),
        }
    }

    /// Enables the disk cache (called from `setup` with the app cache dir).
    pub fn set_dir(&self, dir: PathBuf) {
        if std::fs::create_dir_all(&dir).is_ok() {
            self.lock().dir = Some(dir);
        }
    }

    fn lock(&self) -> MutexGuard<'_, Inner> {
        self.inner
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    /// Memory hit only, never touches the disk.
    pub fn get(&self, path: &Path) -> Option<Arc<ThumbEntry>> {
        let mut inner = self.lock();
        inner.entries.get(path).cloned()
    }

    /// Drops an in-memory entry when the file moved or was replaced on disk.
    pub fn invalidate(&self, path: &Path) {
        let mut inner = self.lock();
        if let Some(evicted) = inner.entries.pop(path) {
            inner.bytes = inner.bytes.saturating_sub(evicted.byte_len());
        }
    }

    /// Clears all in-memory entries (e.g. when restoring a batch into a folder).
    pub fn clear_memory(&self) {
        let mut inner = self.lock();
        inner.entries.clear();
        inner.bytes = 0;
    }

    pub fn stats(&self) -> CacheStats {
        let inner = self.lock();
        CacheStats {
            count: inner.entries.len(),
            bytes: inner.bytes,
            capacity: inner.entries.cap().get(),
        }
    }

    /// RAM hit, disk hit, or (re)generation - whichever is cheapest.
    pub fn load(&self, path: &Path) -> Result<Arc<ThumbEntry>, String> {
        if let Some(hit) = self.get(path) {
            return Ok(hit);
        }

        let mut inner = self.lock();
        loop {
            if let Some(hit) = inner.entries.get(path) {
                return Ok(Arc::clone(hit));
            }
            if !inner.loading.contains(path) {
                break;
            }
            inner = self
                .ready
                .wait(inner)
                .unwrap_or_else(|poisoned| poisoned.into_inner());
        }
        inner.loading.insert(path.to_path_buf());
        drop(inner);

        let mut guard = LoadingGuard {
            cache: self,
            path: path.to_path_buf(),
            entry: None,
        };

        let result = self.load_uncached(path).map(Arc::new);
        if let Ok(entry) = &result {
            guard.entry = Some(Arc::clone(entry));
        }
        drop(guard);

        result
    }

    fn load_uncached(&self, path: &Path) -> Result<ThumbEntry, String> {
        if let Some(entry) = self.read_disk(path) {
            return Ok(entry);
        }

        // One decode+resize at a time: a 61 MP source needs ~180 MB transient.
        let _render = self
            .render
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());

        // Another thread may have produced the same preview while we waited.
        if let Some(entry) = self.read_disk(path) {
            return Ok(entry);
        }

        let payload = preview::extract_embedded_preview(path, Tier::Fast)?;
        let entry = ThumbEntry::build(payload);
        self.write_disk(path, &entry);
        Ok(entry)
    }

    /// Cache file for `path`, keyed by a stable 128-bit hash of path + size +
    /// mtime so edits invalidate and Rust toolchain upgrades never bust the cache.
    fn disk_slot(&self, path: &Path) -> Option<PathBuf> {
        let dir = self.lock().dir.clone()?;
        let metadata = std::fs::metadata(path).ok()?;
        let modified_nanos = metadata
            .modified()
            .ok()?
            .duration_since(std::time::UNIX_EPOCH)
            .ok()?
            .as_nanos();

        let digest = stable_slot_hash(path, metadata.len(), modified_nanos);
        Some(dir.join(format!("{digest:032x}.rvth")))
    }

    fn read_disk(&self, path: &Path) -> Option<ThumbEntry> {
        let slot = self.disk_slot(path)?;
        let data = std::fs::read(&slot).ok()?;
        let entry = decode_entry(&data)?;
        touch_for_lru(&slot);
        Some(entry)
    }

    fn write_disk(&self, path: &Path, entry: &ThumbEntry) {
        let Some(slot) = self.disk_slot(path) else {
            return;
        };

        let buffer = encode_entry(entry);
        let seq = TMP_SEQUENCE.fetch_add(1, Ordering::Relaxed);
        let temporary = slot.with_extension(format!("rvth.{}.{seq}.tmp", std::process::id()));
        if std::fs::write(&temporary, &buffer).is_ok() {
            if std::fs::rename(&temporary, &slot).is_err() {
                let _ = std::fs::remove_file(&temporary);
            } else if self
                .writes_since_prune
                .fetch_add(1, Ordering::Relaxed)
                .wrapping_add(1)
                % PRUNE_EVERY_WRITES
                == 0
            {
                if let Some(dir) = self.lock().dir.clone() {
                    std::thread::spawn(move || prune_directory(&dir, DISK_CACHE_BYTES));
                }
            }
        } else {
            let _ = std::fs::remove_file(&temporary);
        }
    }

    /// Drops the least recently used cache files until `budget` is respected.
    pub fn prune_disk(&self, budget: u64) {
        let Some(dir) = self.lock().dir.clone() else {
            return;
        };
        prune_directory(&dir, budget);
    }

    #[cfg(test)]
    fn insert_for_test(&self, path: PathBuf, entry: Arc<ThumbEntry>) {
        insert_entry(&mut self.lock(), path, entry);
    }
}

/// Clears the single-flight marker and publishes the generated preview.
struct LoadingGuard<'a> {
    cache: &'a ThumbCache,
    path: PathBuf,
    entry: Option<Arc<ThumbEntry>>,
}

impl Drop for LoadingGuard<'_> {
    fn drop(&mut self) {
        let mut inner = self.cache.lock();
        inner.loading.remove(&self.path);

        if let Some(entry) = self.entry.take() {
            insert_entry(&mut inner, self.path.clone(), entry);
        }
        drop(inner);
        self.cache.ready.notify_all();
    }
}

fn insert_entry(inner: &mut Inner, path: PathBuf, entry: Arc<ThumbEntry>) {
    let byte_len = entry.byte_len();

    if let Some((_, evicted)) = inner.entries.push(path, entry) {
        inner.bytes = inner.bytes.saturating_sub(evicted.byte_len());
    }
    inner.bytes += byte_len;

    while inner.bytes > THUMB_CACHE_BYTES {
        match inner.entries.pop_lru() {
            Some((_, evicted)) => inner.bytes = inner.bytes.saturating_sub(evicted.byte_len()),
            None => break,
        }
    }
}

/// Deterministic 128-bit FNV-1a digest over path + length + modified timestamp.
fn stable_slot_hash(path: &Path, byte_len: u64, modified_nanos: u128) -> u128 {
    const OFFSET_BASIS: u128 = 0x6c62_272e_07bb_0142_62b8_2175_6295_c58d;
    const PRIME: u128 = 0x0000_0000_0100_0000_0000_0000_0000_013b;

    let mut hash = OFFSET_BASIS;
    let mut feed = |bytes: &[u8]| {
        for &byte in bytes {
            hash ^= u128::from(byte);
            hash = hash.wrapping_mul(PRIME);
        }
    };

    feed(path.as_os_str().as_encoded_bytes());
    feed(&[0xFF]);
    feed(&byte_len.to_le_bytes());
    feed(&modified_nanos.to_le_bytes());
    hash
}

fn touch_for_lru(path: &Path) {
    let Ok(metadata) = std::fs::metadata(path) else {
        return;
    };
    let now = SystemTime::now();
    let stale = metadata
        .modified()
        .ok()
        .and_then(|modified| now.duration_since(modified).ok())
        .is_none_or(|age| age >= LRU_TOUCH_AGE);
    if !stale {
        return;
    }

    if let Ok(file) = std::fs::OpenOptions::new().write(true).open(path) {
        let _ = file.set_modified(now);
    }
}

fn prune_directory(dir: &Path, budget: u64) {
    let Ok(read_dir) = std::fs::read_dir(dir) else {
        return;
    };

    let mut files: Vec<(SystemTime, u64, PathBuf)> = Vec::new();
    let mut total = 0u64;

    for item in read_dir.flatten() {
        let Ok(metadata) = item.metadata() else {
            continue;
        };
        if !metadata.is_file() {
            continue;
        }
        total += metadata.len();
        files.push((
            metadata.modified().unwrap_or(std::time::UNIX_EPOCH),
            metadata.len(),
            item.path(),
        ));
    }

    if total <= budget {
        return;
    }

    files.sort_by_key(|(modified, _, _)| *modified);
    for (_, len, path) in files {
        if total <= budget {
            break;
        }
        if std::fs::remove_file(&path).is_ok() {
            total = total.saturating_sub(len);
        }
    }
}

fn encode_entry(entry: &ThumbEntry) -> Vec<u8> {
    let (full_width, full_height) = entry.full_size.unwrap_or((0, 0));
    let (exposure_numerator, exposure_denominator) = entry.shooting.exposure.unwrap_or((0, 0));
    let f_number = entry
        .shooting
        .f_number
        .filter(|value| value.is_finite() && *value > 0.0)
        .map(|value| (value * 100.0).round().clamp(0.0, f32::from(u16::MAX)) as u16)
        .unwrap_or(0);
    let iso = entry.shooting.iso.unwrap_or(0);
    let focal_length = entry
        .shooting
        .focal_length
        .filter(|value| value.is_finite() && *value > 0.0)
        .map(|value| (value * 100.0).round().clamp(0.0, u32::MAX as f32) as u32)
        .unwrap_or(0);

    let mut out = Vec::with_capacity(HEADER_LEN + entry.jpeg.len());
    out.extend_from_slice(DISK_MAGIC);
    out.extend_from_slice(&entry.orientation.to_le_bytes());
    out.extend_from_slice(&full_width.to_le_bytes());
    out.extend_from_slice(&full_height.to_le_bytes());
    out.extend_from_slice(&entry.width.to_le_bytes());
    out.extend_from_slice(&entry.height.to_le_bytes());
    out.push(u8::from(entry.generated));
    out.extend_from_slice(&exposure_numerator.to_le_bytes());
    out.extend_from_slice(&exposure_denominator.to_le_bytes());
    out.extend_from_slice(&f_number.to_le_bytes());
    out.extend_from_slice(&iso.to_le_bytes());
    out.extend_from_slice(&focal_length.to_le_bytes());
    out.extend_from_slice(&entry.jpeg);
    out
}

fn decode_entry(data: &[u8]) -> Option<ThumbEntry> {
    if data.len() <= HEADER_LEN || &data[0..5] != DISK_MAGIC {
        return None;
    }

    let read_u32 =
        |at: usize| u32::from_le_bytes([data[at], data[at + 1], data[at + 2], data[at + 3]]);
    let read_u16 = |at: usize| u16::from_le_bytes([data[at], data[at + 1]]);

    let orientation = read_u32(5);
    let full_width = read_u32(9);
    let full_height = read_u32(13);
    let width = read_u32(17);
    let height = read_u32(21);
    let generated = data[25] != 0;
    let exposure_numerator = read_u32(26);
    let exposure_denominator = read_u32(30);
    let f_number = read_u16(34);
    let iso = read_u32(36);
    let focal_length = read_u32(40);

    let jpeg_bytes = &data[HEADER_LEN..];
    if jpeg_bytes.len() < 4 || jpeg_bytes[0] != 0xFF || jpeg_bytes[1] != 0xD8 {
        return None;
    }

    Some(ThumbEntry {
        jpeg: Arc::new(jpeg_bytes.to_vec()),
        width,
        height,
        orientation,
        full_size: if full_width > 0 && full_height > 0 {
            Some((full_width, full_height))
        } else {
            None
        },
        generated,
        shooting: Shooting {
            exposure: if exposure_numerator > 0 && exposure_denominator > 0 {
                Some((exposure_numerator, exposure_denominator))
            } else {
                None
            },
            f_number: if f_number > 0 {
                Some(f32::from(f_number) / 100.0)
            } else {
                None
            },
            iso: if iso > 0 { Some(iso) } else { None },
            focal_length: if focal_length > 0 {
                Some(focal_length as f32 / 100.0)
            } else {
                None
            },
        },
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn entry() -> Arc<ThumbEntry> {
        Arc::new(ThumbEntry {
            jpeg: Arc::new(jpeg::sample_jpeg(1600, 1067)),
            width: 1600,
            height: 1067,
            orientation: 6,
            full_size: Some((6000, 4000)),
            generated: true,
            shooting: Shooting {
                exposure: Some((1, 250)),
                f_number: Some(2.8),
                iso: Some(800),
                focal_length: Some(35.0),
            },
        })
    }

    #[test]
    fn disk_entry_round_trips() {
        let original = entry();
        let decoded = decode_entry(&encode_entry(&original)).expect("entry should decode");

        assert_eq!(decoded.width, 1600);
        assert_eq!(decoded.height, 1067);
        assert_eq!(decoded.orientation, 6);
        assert_eq!(decoded.full_size, Some((6000, 4000)));
        assert!(decoded.generated);
        assert_eq!(decoded.jpeg.as_slice(), original.jpeg.as_slice());

        assert_eq!(decoded.shooting.exposure, Some((1, 250)));
        assert!((decoded.shooting.f_number.expect("aperture") - 2.8).abs() < 0.01);
        assert_eq!(decoded.shooting.iso, Some(800));
        assert!((decoded.shooting.focal_length.expect("focal length") - 35.0).abs() < 0.01);
    }

    #[test]
    fn rejects_corrupted_disk_entries() {
        assert!(decode_entry(b"garbage").is_none());

        let mut encoded = encode_entry(&entry());
        encoded[HEADER_LEN] = 0x00; // break the JPEG SOI marker
        assert!(decode_entry(&encoded).is_none());
    }

    #[test]
    fn remembers_entries_in_memory() {
        let cache = ThumbCache::new();
        cache.insert_for_test(PathBuf::from("a.arw"), entry());
        cache.insert_for_test(PathBuf::from("b.arw"), entry());

        assert_eq!(cache.stats().count, 2);
        assert!(cache.get(Path::new("a.arw")).is_some());
    }

    #[test]
    fn preserves_super_telephoto_focal_lengths_over_655mm() {
        let telephoto = ThumbEntry {
            jpeg: Arc::new(jpeg::sample_jpeg(1600, 1067)),
            width: 1600,
            height: 1067,
            orientation: 1,
            full_size: Some((6000, 4000)),
            generated: false,
            shooting: Shooting {
                exposure: Some((1, 2000)),
                f_number: Some(5.6),
                iso: Some(1600),
                focal_length: Some(800.0),
            },
        };

        let decoded = decode_entry(&encode_entry(&telephoto)).expect("entry should decode");
        assert!((decoded.shooting.focal_length.expect("focal") - 800.0).abs() < 0.01);
    }

    #[test]
    fn stable_slot_hash_is_deterministic_and_distinguishes_inputs() {
        let a1 = stable_slot_hash(Path::new(r"C:\shoots\a.arw"), 1024, 1_000_000);
        let a2 = stable_slot_hash(Path::new(r"C:\shoots\a.arw"), 1024, 1_000_000);
        let b = stable_slot_hash(Path::new(r"C:\shoots\b.arw"), 1024, 1_000_000);
        let modified = stable_slot_hash(Path::new(r"C:\shoots\a.arw"), 1024, 1_000_001);

        assert_eq!(a1, a2);
        assert_ne!(a1, b);
        assert_ne!(a1, modified);
    }
}

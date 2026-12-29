//! In-memory LRU cache of extracted previews plus their metadata.
//!
//! A preview is ~0.5 - 3 MB for RAW files but can exceed 8 MB for full size
//! JPEGs, therefore the cache is bounded by both an entry count and a byte
//! budget. Extraction is single flight: concurrent requests for the same path
//! share one disk read instead of racing each other.

use std::collections::HashSet;
use std::num::NonZeroUsize;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Condvar, Mutex, MutexGuard};

use lru::LruCache;
use serde::Serialize;

use crate::preview::{self, Tier};
use crate::raw_analysis::RawAnalysisCache;
use crate::reject::RejectStack;
use crate::scheduler::PrefetchScheduler;
use crate::scope::ScopeGuard;
use crate::thumb_cache::ThumbCache;
use crate::xmp::XmpStore;

/// Number of previews kept in memory: the [-2, +5] window plus slack.
pub const CACHE_CAPACITY: usize = 30;
/// Hard ceiling for cached JPEG bytes, protects against folders of huge JPEGs.
pub const MAX_CACHE_BYTES: usize = 192 * 1024 * 1024;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ImageInfo {
    /// Full (sensor) width, falls back to the preview width.
    pub width: u32,
    /// Full (sensor) height, falls back to the preview height.
    pub height: u32,
    /// EXIF orientation, 1 - 8.
    pub orientation: u32,
    pub preview_width: u32,
    pub preview_height: u32,
    /// Exposure time as `1/250`, `2` or `1.3` (seconds).
    pub exposure_time: Option<String>,
    pub f_number: Option<f32>,
    pub iso: Option<u32>,
    pub focal_length: Option<f32>,
}

pub struct CachedPreview {
    pub jpeg: Arc<Vec<u8>>,
}

impl CachedPreview {
    fn build(payload: preview::PreviewPayload) -> Self {
        Self {
            jpeg: Arc::new(payload.jpeg),
        }
    }

    pub fn byte_len(&self) -> usize {
        self.jpeg.len()
    }
}

#[derive(Debug, Clone, Copy, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CacheStats {
    pub count: usize,
    pub bytes: usize,
    pub capacity: usize,
}

struct Inner {
    entries: LruCache<PathBuf, Arc<CachedPreview>>,
    bytes: usize,
    max_bytes: usize,
    /// Paths being extracted right now (single flight).
    loading: HashSet<PathBuf>,
}

/// Application-wide state managed by Tauri.
pub struct AppState {
    pub cache: PreviewCache,
    pub thumbs: ThumbCache,
    pub scheduler: PrefetchScheduler,
    /// Serialised XMP sidecar writes.
    pub xmp: XmpStore,
    /// Undo stack of rejected photos.
    pub rejects: RejectStack,
    /// On-demand sensor analysis (only touched when the user asks for it).
    pub raw: RawAnalysisCache,
    /// Path and external editor authorization boundary.
    pub scope: ScopeGuard,
}

impl AppState {
    pub fn new() -> Self {
        Self {
            cache: PreviewCache::new(CACHE_CAPACITY),
            thumbs: ThumbCache::new(),
            scheduler: PrefetchScheduler::new(),
            xmp: XmpStore::new(),
            rejects: RejectStack::new(),
            raw: RawAnalysisCache::new(),
            scope: ScopeGuard::new(),
        }
    }

    /// Drops in-memory previews for a path after it moved or changed on disk.
    pub fn invalidate_path(&self, path: &Path) {
        self.cache.invalidate(path);
        self.thumbs.invalidate(path);
    }

    /// Drops all in-memory previews (e.g. after restoring a staged batch).
    pub fn invalidate_all_memory(&self) {
        self.cache.clear();
        self.thumbs.clear_memory();
    }
}

impl Default for AppState {
    fn default() -> Self {
        Self::new()
    }
}

pub struct PreviewCache {
    inner: Mutex<Inner>,
    ready: Condvar,
}

impl PreviewCache {
    pub fn new(capacity: usize) -> Self {
        Self::with_budget(capacity, MAX_CACHE_BYTES)
    }

    pub fn with_budget(capacity: usize, max_bytes: usize) -> Self {
        let capacity = NonZeroUsize::new(capacity.max(1)).expect("cache capacity must be non-zero");
        Self {
            inner: Mutex::new(Inner {
                entries: LruCache::new(capacity),
                bytes: 0,
                max_bytes,
                loading: HashSet::new(),
            }),
            ready: Condvar::new(),
        }
    }

    fn lock(&self) -> MutexGuard<'_, Inner> {
        self.inner
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    /// Returns a cached preview without touching the file system.
    #[cfg(test)]
    pub fn get(&self, path: &Path) -> Option<Arc<CachedPreview>> {
        let mut inner = self.lock();
        inner.entries.get(path).cloned()
    }

    /// Cache hit returns instantly; a miss extracts the preview exactly once,
    /// even when the protocol handler, the prefetch worker and
    /// `get_image_info` all ask for the same file.
    pub fn load(&self, path: &Path) -> Result<Arc<CachedPreview>, String> {
        let mut inner = self.lock();
        loop {
            if let Some(hit) = inner.entries.get(path) {
                return Ok(Arc::clone(hit));
            }
            if !inner.loading.contains(path) {
                break;
            }
            // Another thread is already extracting this file: wait for its result.
            inner = self
                .ready
                .wait(inner)
                .unwrap_or_else(|poisoned| poisoned.into_inner());
        }
        inner.loading.insert(path.to_path_buf());
        drop(inner);

        // The guard clears the in-flight marker (and publishes the result) even
        // if extraction panics, so a single bad file can never wedge a path.
        let mut guard = LoadingGuard {
            cache: self,
            path: path.to_path_buf(),
            entry: None,
        };

        let result = preview::extract_embedded_preview(path, Tier::Full)
            .map(|payload| Arc::new(CachedPreview::build(payload)));
        if let Ok(entry) = &result {
            guard.entry = Some(Arc::clone(entry));
        }
        drop(guard);

        result
    }

    pub fn stats(&self) -> CacheStats {
        let inner = self.lock();
        CacheStats {
            count: inner.entries.len(),
            bytes: inner.bytes,
            capacity: inner.entries.cap().get(),
        }
    }

    /// Removes a cached preview when the underlying file moved or changed.
    pub fn invalidate(&self, path: &Path) {
        let mut inner = self.lock();
        if let Some(evicted) = inner.entries.pop(path) {
            inner.bytes = inner.bytes.saturating_sub(evicted.byte_len());
        }
    }

    /// Clears all in-memory full previews.
    pub fn clear(&self) {
        let mut inner = self.lock();
        inner.entries.clear();
        inner.bytes = 0;
    }

    #[cfg(test)]
    fn insert_for_test(&self, path: PathBuf, entry: Arc<CachedPreview>) {
        insert_entry(&mut self.lock(), path, entry);
    }
}

/// Clears the single-flight marker and publishes the extracted preview.
struct LoadingGuard<'a> {
    cache: &'a PreviewCache,
    path: PathBuf,
    entry: Option<Arc<CachedPreview>>,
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

fn insert_entry(inner: &mut Inner, path: PathBuf, entry: Arc<CachedPreview>) {
    let byte_len = entry.byte_len();

    if let Some((_, evicted)) = inner.entries.push(path, entry) {
        inner.bytes = inner.bytes.saturating_sub(evicted.byte_len());
    }
    inner.bytes += byte_len;

    // Keep the memory footprint bounded even when previews are huge JPEGs.
    while inner.bytes > inner.max_bytes {
        match inner.entries.pop_lru() {
            Some((_, evicted)) => inner.bytes = inner.bytes.saturating_sub(evicted.byte_len()),
            None => break,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn entry(bytes: usize) -> Arc<CachedPreview> {
        Arc::new(CachedPreview {
            jpeg: Arc::new(vec![0u8; bytes]),
        })
    }

    #[test]
    fn evicts_when_byte_budget_is_exceeded() {
        let cache = PreviewCache::with_budget(10, 100);
        cache.insert_for_test(PathBuf::from("a.jpg"), entry(60));
        cache.insert_for_test(PathBuf::from("b.jpg"), entry(60));

        let stats = cache.stats();
        assert_eq!(stats.count, 1, "the older preview must be evicted");
        assert_eq!(stats.bytes, 60);
        assert!(cache.get(Path::new("b.jpg")).is_some());
        assert!(cache.get(Path::new("a.jpg")).is_none());
    }

    #[test]
    fn evicts_least_recently_used_entry() {
        let cache = PreviewCache::with_budget(2, MAX_CACHE_BYTES);
        cache.insert_for_test(PathBuf::from("a.jpg"), entry(10));
        cache.insert_for_test(PathBuf::from("b.jpg"), entry(10));
        let _ = cache.get(Path::new("a.jpg")); // "a" becomes most recently used
        cache.insert_for_test(PathBuf::from("c.jpg"), entry(10));

        assert_eq!(cache.stats().count, 2);
        assert!(cache.get(Path::new("a.jpg")).is_some());
        assert!(cache.get(Path::new("b.jpg")).is_none());
        assert!(cache.get(Path::new("c.jpg")).is_some());
    }
}

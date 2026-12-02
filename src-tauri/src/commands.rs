//! Tauri commands exposed to the frontend.

use std::path::PathBuf;
use std::sync::Arc;

use serde::Serialize;
use tauri::{AppHandle, Manager, State};

use crate::cache::{AppState, CacheStats, ImageInfo};
use crate::editors::{self, PhotoEditor};
use crate::raw_analysis::{self, RawAnalysisCache, RawSensorAnalysis};
use crate::scanner::{self, PhotoEntry};
use crate::thumb_cache::ThumbEntry;
use crate::thumbs::{self, FrameItem};

/// XMP rating and colour label of one photo.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PhotoMeta {
    pub rating: i32,
    pub label: Option<String>,
}

/// Result of moving a photo into the isolation folder.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RejectResult {
    pub rejected_path: String,
    pub name: String,
}

/// Cache occupancy of both tiers (diagnostics).
#[derive(Debug, Clone, Copy, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CacheReport {
    pub full: CacheStats,
    pub thumbs: CacheStats,
}

/// Lists the supported image files of a folder, sorted by file name.
#[tauri::command]
pub async fn scan_folder(path: String) -> Result<Vec<PhotoEntry>, String> {
    scanner::scan_folder(&path)
}

/// Returns the sensor dimensions, orientation and fast preview size of an image.
///
/// Pulls the lightweight preview, so the answer is a cache hit once the
/// thumbnail has been fetched - and a cold call may decode+resize, hence the
/// blocking thread.
#[tauri::command]
pub async fn get_image_info(app: AppHandle, path: String) -> Result<ImageInfo, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<AppState>();
        let thumb = state.thumbs.load(std::path::Path::new(&path))?;
        let (width, height) = thumb.full_size.unwrap_or((thumb.width, thumb.height));

        Ok(ImageInfo {
            width,
            height,
            orientation: thumb.orientation,
            preview_width: thumb.width,
            preview_height: thumb.height,
            exposure_time: thumb.shooting.exposure_label(),
            f_number: thumb.shooting.f_number,
            iso: thumb.shooting.iso,
            focal_length: thumb.shooting.focal_length,
        })
    })
    .await
    .map_err(|error| format!("metadata task failed: {error}"))?
}

/// Returns a batch of fast previews as one binary frame.
///
/// Runs on a blocking thread: a cold call may decode and resize a 61 MP JPEG.
#[tauri::command]
pub async fn fetch_thumbs(
    app: AppHandle,
    paths: Vec<String>,
) -> Result<tauri::ipc::Response, String> {
    let buffer = tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<AppState>();
        let mut loaded: Vec<(String, Arc<ThumbEntry>)> = Vec::with_capacity(paths.len());

        for path in paths {
            if let Ok(entry) = state.thumbs.load(std::path::Path::new(&path)) {
                loaded.push((path, entry));
            }
        }

        let items: Vec<FrameItem<'_>> = loaded
            .iter()
            .map(|(path, entry)| FrameItem {
                path: path.as_str(),
                entry: entry.as_ref(),
            })
            .collect();

        thumbs::encode(&items)
    })
    .await
    .map_err(|error| format!("thumbnail task failed: {error}"))?;

    Ok(tauri::ipc::Response::new(buffer))
}

/// Registers the sliding window (`[-5, +15]`, nearest first) with the scheduler.
#[tauri::command]
pub async fn prefetch(paths: Vec<String>, state: State<'_, AppState>) -> Result<(), String> {
    let paths = paths.into_iter().map(PathBuf::from).collect();
    state.scheduler.submit(paths);
    Ok(())
}

/// Queues a whole folder for background warm-up (lowest priority).
#[tauri::command]
pub async fn warm_folder(paths: Vec<String>, state: State<'_, AppState>) -> Result<(), String> {
    let paths = paths.into_iter().map(PathBuf::from).collect();
    state.scheduler.warm(paths);
    Ok(())
}

/// Cache occupancy (diagnostics).
#[tauri::command]
pub async fn cache_stats(state: State<'_, AppState>) -> Result<CacheReport, String> {
    Ok(CacheReport {
        full: state.cache.stats(),
        thumbs: state.thumbs.stats(),
    })
}

/// Writes `xmp:Rating` into the sidecar (never the RAW file).
#[tauri::command]
pub async fn set_rating(app: AppHandle, path: String, rating: i32) -> Result<PhotoMeta, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<AppState>();
        let meta = state.xmp.set_rating(std::path::Path::new(&path), rating)?;
        Ok(PhotoMeta {
            rating: meta.rating,
            label: meta.label,
        })
    })
    .await
    .map_err(|error| format!("rating task failed: {error}"))?
}

/// Writes or clears `xmp:Label` in the sidecar.
#[tauri::command]
pub async fn set_label(
    app: AppHandle,
    path: String,
    label: Option<String>,
) -> Result<PhotoMeta, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<AppState>();
        let meta = state
            .xmp
            .set_label(std::path::Path::new(&path), label.as_deref())?;
        Ok(PhotoMeta {
            rating: meta.rating,
            label: meta.label,
        })
    })
    .await
    .map_err(|error| format!("label task failed: {error}"))?
}

/// Moves the photo (and its sidecar) into `_Rejected`.
#[tauri::command]
pub async fn reject_photo(app: AppHandle, path: String) -> Result<RejectResult, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<AppState>();
        let outcome = state.rejects.reject(std::path::Path::new(&path))?;

        let name = outcome
            .rejected
            .file_name()
            .map(|name| name.to_string_lossy().into_owned())
            .unwrap_or_default();

        Ok(RejectResult {
            rejected_path: outcome.rejected.to_string_lossy().into_owned(),
            name,
        })
    })
    .await
    .map_err(|error| format!("reject task failed: {error}"))?
}

/// Restores the most recently rejected photo and returns its list entry.
#[tauri::command]
pub async fn undo_reject(app: AppHandle) -> Result<Option<PhotoEntry>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<AppState>();
        Ok(state
            .rejects
            .undo()?
            .and_then(|path| scanner::photo_entry(&path)))
    })
    .await
    .map_err(|error| format!("undo task failed: {error}"))?
}

/// How many reject operations can still be undone.
#[tauri::command]
pub async fn reject_depth(state: State<'_, AppState>) -> Result<usize, String> {
    Ok(state.rejects.depth())
}

/// Decodes the raw mosaic and returns the linear sensor histograms.
///
/// Only runs when the user opens the sensor panel, so normal browsing never
/// pays for a 0.4 - 1.5 s decode. Results are cached per path and a single
/// decode runs at a time (~90 MB transient for 45 MP).
#[tauri::command]
pub async fn analyze_raw_sensor(
    app: AppHandle,
    path: String,
) -> Result<RawSensorAnalysis, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<AppState>();
        let file = PathBuf::from(&path);
        let key = RawAnalysisCache::key(&file).unwrap_or_else(|| path.clone());

        if let Some(cached) = state.raw.get(&key) {
            return Ok((*cached).clone());
        }

        let _guard = state.raw.decode_guard();
        // A second request may have filled the cache while we waited.
        if let Some(cached) = state.raw.get(&key) {
            return Ok((*cached).clone());
        }

        let analysis = raw_analysis::analyse(&file)?;
        state.raw.insert(key, Arc::new(analysis.clone()));
        Ok(analysis)
    })
    .await
    .map_err(|error| format!("raw analysis task failed: {error}"))?
}

/// Lists the photo editors installed on this machine.
///
/// Windows reads the `App Paths` registry keys plus the usual install folders;
/// every other platform reports an empty list and the UI offers the system
/// default program instead.
#[tauri::command]
pub async fn detect_photo_editors() -> Result<Vec<PhotoEditor>, String> {
    tauri::async_runtime::spawn_blocking(editors::detect)
        .await
        .map_err(|error| format!("editor detection task failed: {error}"))
}

/// Hands photos to a photo editor, or to the system default program.
///
/// Returns how many files were handed over. The editor is spawned and never
/// awaited, so a slow editor cannot stall the viewer. Lightroom Classic imports
/// a *folder*, so its batch is first staged into `<folder>/_Selected`.
#[tauri::command]
pub async fn open_in_editor(
    app: AppHandle,
    paths: Vec<String>,
    editor_path: Option<String>,
    stage: Option<bool>,
) -> Result<usize, String> {
    tauri::async_runtime::spawn_blocking(move || {
        use tauri_plugin_opener::OpenerExt;

        let files: Vec<PathBuf> = editors::normalize_paths(&paths)
            .into_iter()
            .filter(|path| path.is_file())
            .collect();

        if files.is_empty() {
            return Err("沒有可送出的照片".to_string());
        }

        if let Some(editor) = editor_path {
            let editor = PathBuf::from(editor);
            if !editor.is_file() {
                return Err(format!("找不到修圖程式：{}", editor.display()));
            }

            if stage.unwrap_or(false) || editors::is_lightroom(&editor) {
                // Lightroom only offers the folder it is handed, so stage this
                // batch (photos plus sidecars) and open the first staged photo.
                let staged = editors::stage_selected(&files)?;
                let Some(first) = staged.first() else {
                    return Err("沒有可送出的照片".to_string());
                };
                editors::launch(&editor, std::slice::from_ref(first))?;
                return Ok(staged.len());
            }

            return editors::launch(&editor, &files);
        }

        // System default: the file association decides. Files are opened one by
        // one so a single failure cannot abort the whole batch.
        let mut opened = 0usize;
        let mut first_error: Option<String> = None;

        for file in &files {
            match app
                .opener()
                .open_path(file.to_string_lossy().into_owned(), None::<&str>)
            {
                Ok(()) => opened += 1,
                Err(error) => {
                    if first_error.is_none() {
                        first_error = Some(error.to_string());
                    }
                }
            }
        }

        if opened == 0 {
            return Err(first_error.unwrap_or_else(|| "無法開啟檔案".to_string()));
        }

        Ok(opened)
    })
    .await
    .map_err(|error| format!("editor task failed: {error}"))?
}

/// How many photos are waiting in `<folder>/_Selected`.
#[tauri::command]
pub async fn selected_count(folder: String) -> Result<usize, String> {
    tauri::async_runtime::spawn_blocking(move || {
        Ok::<usize, String>(editors::count_selected(std::path::Path::new(&folder)))
    })
    .await
    .map_err(|error| format!("selected count task failed: {error}"))?
}

/// Moves the staged photos back into the folder they came from.
#[tauri::command]
pub async fn restore_selected(folder: String) -> Result<usize, String> {
    tauri::async_runtime::spawn_blocking(move || {
        editors::restore_selected(std::path::Path::new(&folder))
    })
    .await
    .map_err(|error| format!("restore task failed: {error}"))?
}

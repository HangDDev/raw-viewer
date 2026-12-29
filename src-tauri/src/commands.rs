//! Tauri commands exposed to the frontend.

use std::path::{Path, PathBuf};
use std::sync::Arc;

use serde::Serialize;
use tauri::{AppHandle, Manager, State};
use tauri_plugin_dialog::DialogExt;

use crate::cache::{AppState, CacheStats, ImageInfo};
use crate::editors::{self, PhotoEditor};
use crate::raw_analysis::{self, RawAnalysisCache, RawSensorAnalysis};
use crate::scanner::{self, PhotoEntry};
use crate::thumb_cache::ThumbEntry;
use crate::thumbs::{self, FrameItem};

/// Maximum number of thumbnails allowed in one `fetch_thumbs` IPC batch.
const MAX_THUMB_BATCH: usize = 128;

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
    pub depth: usize,
}

/// Cache occupancy of both tiers (diagnostics).
#[derive(Debug, Clone, Copy, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CacheReport {
    pub full: CacheStats,
    pub thumbs: CacheStats,
}

/// Opens a native folder picker and authorizes the chosen folder in backend
/// state before returning its path to the WebView.
#[tauri::command]
pub async fn pick_folder(app: AppHandle) -> Result<Option<String>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let picked = app
            .dialog()
            .file()
            .set_title("選擇照片資料夾")
            .blocking_pick_folder();
        let Some(file_path) = picked else {
            return Ok(None);
        };
        let path = file_path
            .into_path()
            .map_err(|error| format!("無法解析資料夾路徑：{error}"))?;
        let state = app.state::<AppState>();
        let (canonical, changed) = state.scope.set_active_folder(&path)?;
        if changed {
            state.rejects.clear();
            state.invalidate_all_memory();
        }
        Ok(Some(canonical.to_string_lossy().into_owned()))
    })
    .await
    .map_err(|error| format!("folder dialog task failed: {error}"))?
}

/// Opens a native file picker for a custom photo editor and persists the
/// selected executable in the backend's trusted editor allowlist.
#[tauri::command]
pub async fn pick_custom_editor(app: AppHandle) -> Result<Option<String>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let builder = app.dialog().file().set_title("選擇修圖程式");
        #[cfg(windows)]
        let builder = builder.add_filter("可執行檔", &["exe"]);

        let Some(file_path) = builder.blocking_pick_file() else {
            return Ok(None);
        };
        let path = file_path
            .into_path()
            .map_err(|error| format!("無法解析程式路徑：{error}"))?;
        let state = app.state::<AppState>();
        let canonical = state.scope.register_custom_editor(&path)?;
        Ok(Some(canonical.to_string_lossy().into_owned()))
    })
    .await
    .map_err(|error| format!("editor dialog task failed: {error}"))?
}

/// Lists the supported image files of the currently authorized folder.
#[tauri::command]
pub async fn scan_folder(app: AppHandle, path: String) -> Result<Vec<PhotoEntry>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<AppState>();
        let folder = state.scope.authorize_folder(Path::new(&path))?;
        scanner::scan_folder(&folder.to_string_lossy())
    })
    .await
    .map_err(|error| format!("scan task failed: {error}"))?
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
        let file = state.scope.authorize_photo(Path::new(&path))?;
        let thumb = state.thumbs.load(&file)?;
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
        let bounded = paths.into_iter().take(MAX_THUMB_BATCH);
        let mut loaded: Vec<(String, Arc<ThumbEntry>)> = Vec::new();

        for path in bounded {
            let Ok(file) = state.scope.authorize_photo(Path::new(&path)) else {
                continue;
            };
            if let Ok(entry) = state.thumbs.load(&file) {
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
    let paths: Vec<PathBuf> = paths
        .into_iter()
        .take(MAX_THUMB_BATCH)
        .filter_map(|path| state.scope.authorize_photo(Path::new(&path)).ok())
        .collect();
    state.scheduler.submit(paths);
    Ok(())
}

/// Queues a whole folder for background warm-up (lowest priority).
#[tauri::command]
pub async fn warm_folder(paths: Vec<String>, state: State<'_, AppState>) -> Result<(), String> {
    let paths: Vec<PathBuf> = paths
        .into_iter()
        .filter_map(|path| state.scope.authorize_photo(Path::new(&path)).ok())
        .collect();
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
        let file = state.scope.authorize_photo(Path::new(&path))?;
        let meta = state.xmp.set_rating(&file, rating)?;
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
        let file = state.scope.authorize_photo(Path::new(&path))?;
        let meta = state.xmp.set_label(&file, label.as_deref())?;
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
        let file = state.scope.authorize_photo(Path::new(&path))?;
        let outcome = state.rejects.reject(&file)?;
        state.invalidate_path(&file);

        let name = outcome
            .rejected
            .file_name()
            .map(|name| name.to_string_lossy().into_owned())
            .unwrap_or_default();

        Ok(RejectResult {
            rejected_path: outcome.rejected.to_string_lossy().into_owned(),
            name,
            depth: outcome.depth,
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
        let restored = state.rejects.undo()?;
        if let Some(ref path) = restored {
            state.invalidate_path(path);
        }
        Ok(restored.and_then(|path| scanner::photo_entry(&path)))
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
        let file = state.scope.authorize_photo(Path::new(&path))?;
        let key = RawAnalysisCache::key(&file)
            .unwrap_or_else(|| file.to_string_lossy().into_owned());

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

/// Lists the photo editors installed on this machine and registers them as
/// approved launch targets in backend state.
#[tauri::command]
pub async fn detect_photo_editors(app: AppHandle) -> Result<Vec<PhotoEditor>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let found = editors::detect();
        let state = app.state::<AppState>();
        state.scope.register_detected_editors(&found);
        found
    })
    .await
    .map_err(|error| format!("editor detection task failed: {error}"))
}

/// Hands authorized photos to an approved photo editor, or to the system
/// default program.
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

        let state = app.state::<AppState>();
        let mut files: Vec<PathBuf> = Vec::new();
        for candidate in editors::normalize_paths(&paths) {
            let authorized = state.scope.authorize_photo(&candidate)?;
            if !files.contains(&authorized) {
                files.push(authorized);
            }
        }

        if files.is_empty() {
            return Err("沒有可送出的照片".to_string());
        }

        if let Some(editor) = editor_path {
            let editor = state.scope.authorize_editor(Path::new(&editor))?;

            if stage.unwrap_or(false) || editors::is_lightroom(&editor) {
                // Lightroom only offers the folder it is handed, so stage this
                // batch (photos plus sidecars) and open the first staged photo.
                let staged = editors::stage_selected(&files)?;
                for moved in &files {
                    state.invalidate_path(moved);
                }
                let Some(first) = staged.first() else {
                    return Err("沒有可送出的照片".to_string());
                };
                editors::launch(&editor, std::slice::from_ref(first))?;
                return Ok(staged.len());
            }

            return editors::launch(&editor, &files);
        }

        // System default: the file association decides. Every path above was
        // already verified as an authorized, supported image file.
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
pub async fn selected_count(app: AppHandle, folder: String) -> Result<usize, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<AppState>();
        let authorized = state.scope.authorize_folder(Path::new(&folder))?;
        Ok::<usize, String>(editors::count_selected(&authorized))
    })
    .await
    .map_err(|error| format!("selected count task failed: {error}"))?
}

/// Moves the staged photos back into the folder they came from.
#[tauri::command]
pub async fn restore_selected(app: AppHandle, folder: String) -> Result<usize, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<AppState>();
        let authorized = state.scope.authorize_folder(Path::new(&folder))?;
        let count = editors::restore_selected(&authorized)?;
        if count > 0 {
            state.invalidate_all_memory();
        }
        Ok(count)
    })
    .await
    .map_err(|error| format!("restore task failed: {error}"))?
}

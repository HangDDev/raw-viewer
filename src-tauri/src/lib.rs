//! Raw Viewer - a FastRawViewer style image browser.
//!
//! Preview JPEGs are extracted from the RAW container in Rust and streamed to
//! the WebView through the custom `preview://` protocol, which keeps the hot
//! navigation path completely free of IPC serialization.

mod cache;
mod commands;
mod editors;
#[cfg(test)]
mod e2e_tests;
pub mod preview;
pub mod raw_analysis;
mod reject;
mod scanner;
mod scheduler;
mod scope;
mod thumb_cache;
mod thumbs;
pub mod xmp;

use std::collections::VecDeque;
use std::sync::{Arc, Condvar, Mutex};

use tauri::Manager;
use tauri::http::{Response, StatusCode};

use crate::cache::AppState;

/// Scheme used by the frontend: on Windows it resolves to
/// `http://preview.localhost/image?path=<url encoded path>`.
const PREVIEW_SCHEME: &str = "preview";

/// Fixed thread pool serving `preview://` requests so burst navigation can
/// never spawn unbounded OS threads.
const PREVIEW_WORKERS: usize = 4;
const MAX_QUEUED_PREVIEWS: usize = 64;

struct PreviewJob {
    uri: String,
    origin: Option<String>,
    app: tauri::AppHandle,
    responder: tauri::UriSchemeResponder,
}

#[derive(Default)]
struct PreviewPool {
    queue: Mutex<VecDeque<PreviewJob>>,
    ready: Condvar,
}

impl PreviewPool {
    fn spawn() -> Arc<Self> {
        let pool = Arc::new(Self::default());
        for index in 0..PREVIEW_WORKERS {
            let worker_pool = Arc::clone(&pool);
            let _ = std::thread::Builder::new()
                .name(format!("preview-worker-{index}"))
                .spawn(move || worker_pool.run_worker());
        }
        pool
    }

    fn run_worker(&self) {
        loop {
            let job = {
                let mut queue = self
                    .queue
                    .lock()
                    .unwrap_or_else(|poisoned| poisoned.into_inner());
                loop {
                    if let Some(job) = queue.pop_front() {
                        break job;
                    }
                    queue = self
                        .ready
                        .wait(queue)
                        .unwrap_or_else(|poisoned| poisoned.into_inner());
                }
            };
            let response = preview_response(&job.uri, job.origin.as_deref(), &job.app);
            job.responder.respond(response);
        }
    }

    fn submit(&self, job: PreviewJob) {
        let mut queue = self
            .queue
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        if queue.len() >= MAX_QUEUED_PREVIEWS {
            drop(queue);
            job.responder.respond(text_response(
                StatusCode::SERVICE_UNAVAILABLE,
                "preview queue busy",
                job.origin.as_deref(),
            ));
            return;
        }
        queue.push_back(job);
        drop(queue);
        self.ready.notify_one();
    }
}

/// Allowlists only Tauri's own WebView origins (and the Vite dev origin in
/// debug builds) instead of emitting a wildcard `Access-Control-Allow-Origin`.
fn allowed_cors_origin(origin: Option<&str>) -> Option<&'static str> {
    match origin? {
        "http://tauri.localhost" => Some("http://tauri.localhost"),
        "https://tauri.localhost" => Some("https://tauri.localhost"),
        "tauri://localhost" => Some("tauri://localhost"),
        #[cfg(debug_assertions)]
        "http://localhost:1420" => Some("http://localhost:1420"),
        #[cfg(debug_assertions)]
        "http://127.0.0.1:1420" => Some("http://127.0.0.1:1420"),
        _ => None,
    }
}

fn with_cors(
    builder: tauri::http::response::Builder,
    origin: Option<&str>,
) -> tauri::http::response::Builder {
    match allowed_cors_origin(origin) {
        Some(allowed) => builder
            .header("Access-Control-Allow-Origin", allowed)
            .header("Vary", "Origin"),
        None => builder,
    }
}

fn text_response(status: StatusCode, message: &str, origin: Option<&str>) -> Response<Vec<u8>> {
    with_cors(
        Response::builder()
            .status(status)
            .header("Content-Type", "text/plain; charset=utf-8")
            .header("Cache-Control", "no-store"),
        origin,
    )
    .body(message.as_bytes().to_vec())
    .unwrap_or_default()
}

fn preview_response(uri: &str, origin: Option<&str>, app: &tauri::AppHandle) -> Response<Vec<u8>> {
    let Some(path) = path_from_uri(uri) else {
        return text_response(
            StatusCode::BAD_REQUEST,
            "missing non-empty path",
            origin,
        );
    };

    let state = app.state::<AppState>();
    let Ok(authorized) = state.scope.authorize_photo(std::path::Path::new(&path)) else {
        return text_response(StatusCode::FORBIDDEN, "access denied", origin);
    };

    match state.cache.load(&authorized) {
        Ok(cached) => with_cors(
            Response::builder()
                .status(StatusCode::OK)
                .header("Content-Type", "image/jpeg")
                // Rust already holds the LRU in memory; `no-store` prevents
                // WebView2 from serving stale pixels after a file moves/changes.
                .header("Cache-Control", "no-store"),
            origin,
        )
        .body(cached.jpeg.as_ref().clone())
        .unwrap_or_else(|_| {
            text_response(
                StatusCode::INTERNAL_SERVER_ERROR,
                "failed to build response",
                origin,
            )
        }),
        Err(_) => text_response(StatusCode::NOT_FOUND, "preview unavailable", origin),
    }
}

/// Decodes `%XX` escapes produced by `encodeURIComponent` on the frontend.
fn percent_decode(input: &str) -> Option<String> {
    let bytes = input.as_bytes();
    let mut decoded = Vec::with_capacity(bytes.len());
    let mut index = 0;

    while index < bytes.len() {
        if bytes[index] == b'%' && index + 2 < bytes.len() {
            let high = (bytes[index + 1] as char).to_digit(16)? as u8;
            let low = (bytes[index + 2] as char).to_digit(16)? as u8;
            decoded.push((high << 4) | low);
            index += 3;
        } else {
            decoded.push(bytes[index]);
            index += 1;
        }
    }

    String::from_utf8(decoded).ok()
}

fn is_windows_drive(path: &str) -> bool {
    let bytes = path.as_bytes();
    bytes.len() >= 2 && bytes[0].is_ascii_alphabetic() && bytes[1] == b':'
}

/// Extracts the file path from the request URI.
///
/// Two forms are supported:
/// * `?path=<encoded>` - the explicit query parameter form.
/// * `/<encoded>` - what `convertFileSrc(path, "preview")` produces, i.e. the
///   path is percent encoded inside the URL path segment so Windows drive
///   letters and backslashes never reach the router as raw characters.
fn path_from_uri(uri: &str) -> Option<String> {
    let url = tauri::Url::parse(uri).ok()?;

    if let Some((_, value)) = url.query_pairs().find(|(key, _)| key == "path") {
        let value = value.into_owned();
        return (!value.is_empty()).then_some(value);
    }

    let decoded = percent_decode(url.path())?;
    let path = match decoded.strip_prefix('/') {
        // "/C:\shoots\..." -> "C:\shoots\..."
        Some(rest) if is_windows_drive(rest) => rest.to_string(),
        // "/%2Fhome%2Fme%2F..." -> "//home/..." -> "/home/..."
        Some(rest) if rest.starts_with('/') => rest.to_string(),
        // "/home/me/..." came in with a single slash and no encoding.
        Some(_) if decoded.len() > 1 => decoded,
        // "/" or "" carries no path at all.
        _ => return None,
    };

    (!path.is_empty()).then_some(path)
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let preview_pool = PreviewPool::spawn();

    tauri::Builder::default()
        .plugin(tauri_plugin_process::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
        .manage(AppState::new())
        .setup(|app| {
            let state = app.state::<AppState>();

            // Disk cache for generated previews: survives restarts and is pruned
            // to a fixed budget in the background.
            if let Ok(cache_dir) = app.path().app_cache_dir() {
                state
                    .thumbs
                    .set_dir(cache_dir.join("raw-viewer").join("thumbs"));
            }

            // Persist user-approved custom editor paths outside WebView storage.
            if let Ok(config_dir) = app.path().app_config_dir() {
                state.scope.set_config_dir(config_dir.join("raw-viewer"));
            }

            let prune_app = app.handle().clone();
            std::thread::spawn(move || {
                let state = prune_app.state::<AppState>();
                state.thumbs.prune_disk(thumb_cache::DISK_CACHE_BYTES);
            });

            // Fixed size extraction pool; rapid navigation can never spawn more.
            scheduler::PrefetchScheduler::spawn_workers(app.handle());
            Ok(())
        })
        .register_asynchronous_uri_scheme_protocol(PREVIEW_SCHEME, move |context, request, responder| {
            let uri = request.uri().to_string();
            let origin = request
                .headers()
                .get("origin")
                .and_then(|value| value.to_str().ok())
                .map(str::to_string);
            let app = context.app_handle().clone();
            preview_pool.submit(PreviewJob {
                uri,
                origin,
                app,
                responder,
            });
        })
        .invoke_handler(tauri::generate_handler![
            commands::pick_folder,
            commands::pick_custom_editor,
            commands::scan_folder,
            commands::get_image_info,
            commands::fetch_thumbs,
            commands::prefetch,
            commands::warm_folder,
            commands::cache_stats,
            commands::set_rating,
            commands::set_label,
            commands::reject_photo,
            commands::undo_reject,
            commands::reject_depth,
            commands::analyze_raw_sensor,
            commands::detect_photo_editors,
            commands::open_in_editor,
            commands::selected_count,
            commands::restore_selected
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_path_query_parameter() {
        let uri = "http://preview.localhost/image?path=C%3A%5Cshoots%5CDSC_0001.ARW";
        assert_eq!(
            path_from_uri(uri),
            Some(r"C:\shoots\DSC_0001.ARW".to_string())
        );
    }

    #[test]
    fn parses_convert_file_src_style_path() {
        let uri = "http://preview.localhost/C%3A%5Cshoots%5CDSC_0001.ARW";
        assert_eq!(
            path_from_uri(uri),
            Some(r"C:\shoots\DSC_0001.ARW".to_string())
        );
    }

    #[test]
    fn keeps_posix_absolute_paths_intact() {
        let encoded = "preview://localhost/%2Fhome%2Fme%2Fphoto.jpg";
        assert_eq!(
            path_from_uri(encoded),
            Some("/home/me/photo.jpg".to_string())
        );

        let plain = "preview://localhost/home/me/photo.jpg";
        assert_eq!(path_from_uri(plain), Some("/home/me/photo.jpg".to_string()));
    }

    #[test]
    fn rejects_requests_without_path() {
        assert_eq!(path_from_uri("http://preview.localhost/image?path="), None);
        assert_eq!(path_from_uri("http://preview.localhost/"), None);
        assert_eq!(path_from_uri("not a valid url"), None);
    }

    #[test]
    fn cors_allowlist_permits_only_tauri_origins() {
        assert_eq!(
            allowed_cors_origin(Some("http://tauri.localhost")),
            Some("http://tauri.localhost")
        );
        assert_eq!(
            allowed_cors_origin(Some("tauri://localhost")),
            Some("tauri://localhost")
        );
        assert_eq!(allowed_cors_origin(Some("https://evil.example")), None);
        assert_eq!(allowed_cors_origin(None), None);
    }
}

//! Raw Viewer - a FastRawViewer style image browser.
//!
//! Preview JPEGs are extracted from the RAW container in Rust and streamed to
//! the WebView through the custom `preview://` protocol, which keeps the hot
//! navigation path completely free of IPC serialization.

mod cache;
mod commands;
mod editors;
pub mod preview;
pub mod raw_analysis;
mod reject;
mod scanner;
mod scheduler;
mod thumb_cache;
mod thumbs;
pub mod xmp;

use tauri::Manager;
use tauri::http::{Response, StatusCode};

use crate::cache::AppState;

/// Scheme used by the frontend: on Windows it resolves to
/// `http://preview.localhost/image?path=<url encoded path>`.
const PREVIEW_SCHEME: &str = "preview";

fn text_response(status: StatusCode, message: &str) -> Response<Vec<u8>> {
    Response::builder()
        .status(status)
        .header("Content-Type", "text/plain; charset=utf-8")
        .header("Access-Control-Allow-Origin", "*")
        .body(message.as_bytes().to_vec())
        .unwrap_or_default()
}

fn preview_response(uri: &str, app: &tauri::AppHandle) -> Response<Vec<u8>> {
    let Some(path) = path_from_uri(uri) else {
        return text_response(
            StatusCode::BAD_REQUEST,
            "missing non-empty `path` query parameter",
        );
    };

    let state = app.state::<AppState>();
    match state.cache.load(std::path::Path::new(&path)) {
        Ok(cached) => Response::builder()
            .status(StatusCode::OK)
            .header("Content-Type", "image/jpeg")
            .header("Cache-Control", "max-age=86400, immutable")
            .header("Access-Control-Allow-Origin", "*")
            .body(cached.jpeg.as_ref().clone())
            .unwrap_or_else(|_| {
                text_response(
                    StatusCode::INTERNAL_SERVER_ERROR,
                    "failed to build response",
                )
            }),
        Err(error) => text_response(StatusCode::NOT_FOUND, &error),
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

            let prune_app = app.handle().clone();
            std::thread::spawn(move || {
                let state = prune_app.state::<AppState>();
                state.thumbs.prune_disk(thumb_cache::DISK_CACHE_BYTES);
            });

            // Fixed size extraction pool; rapid navigation can never spawn more.
            scheduler::PrefetchScheduler::spawn_workers(app.handle());
            Ok(())
        })
        .register_asynchronous_uri_scheme_protocol(PREVIEW_SCHEME, |context, request, responder| {
            let uri = request.uri().to_string();
            let app = context.app_handle().clone();
            std::thread::spawn(move || {
                responder.respond(preview_response(&uri, &app));
            });
        })
        .invoke_handler(tauri::generate_handler![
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
}

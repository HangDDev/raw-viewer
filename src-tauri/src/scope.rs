//! Authorization boundary between the WebView frontend and the OS filesystem.
//!
//! Every file operation exposed to the WebView is constrained to the folder
//! explicitly picked by the user through a Rust-owned native dialog, and every
//! external editor launch is constrained to either a system-detected editor or
//! an executable explicitly picked through the native file dialog.

use std::collections::HashSet;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, MutexGuard};

use crate::editors::{self, PhotoEditor};
use crate::scanner;

const TRUSTED_EDITORS_FILE: &str = "trusted-editors.json";

#[derive(Default)]
struct Inner {
    /// Canonical path of the folder currently opened by the user.
    active_folder: Option<PathBuf>,
    /// Canonical paths of detected or user-picked executables allowed to run.
    trusted_editors: HashSet<PathBuf>,
    /// Subset explicitly chosen by the user (persisted across restarts).
    custom_editors: HashSet<PathBuf>,
    /// Directory where `trusted-editors.json` is persisted.
    config_dir: Option<PathBuf>,
    /// True once `editors::detect()` has been merged into `trusted_editors`.
    detected_loaded: bool,
}

#[derive(Default)]
pub struct ScopeGuard {
    inner: Mutex<Inner>,
}

impl ScopeGuard {
    pub fn new() -> Self {
        Self::default()
    }

    fn lock(&self) -> MutexGuard<'_, Inner> {
        self.inner
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    /// Configures persistence for user-picked custom editors and loads any
    /// previously approved executables from disk.
    pub fn set_config_dir(&self, dir: PathBuf) {
        let _ = std::fs::create_dir_all(&dir);
        let file = dir.join(TRUSTED_EDITORS_FILE);
        let loaded = load_persisted_editors(&file);

        let mut inner = self.lock();
        inner.config_dir = Some(dir);
        for path in loaded {
            inner.trusted_editors.insert(path.clone());
            inner.custom_editors.insert(path);
        }
    }

    /// Registers the folder selected by the native dialog as the active root.
    ///
    /// Returns `(canonical_path, changed)` where `changed` is true when the
    /// user switched to a different folder than previously active.
    pub fn set_active_folder(&self, folder: &Path) -> Result<(PathBuf, bool), String> {
        let canonical = canonicalize_existing(folder)
            .map_err(|error| format!("無法存取資料夾：{}（{error}）", folder.display()))?;
        if !canonical.is_dir() {
            return Err(format!("不是有效的資料夾：{}", folder.display()));
        }

        let mut inner = self.lock();
        let changed = inner
            .active_folder
            .as_ref()
            .is_some_and(|previous| !paths_equal(previous, &canonical));
        inner.active_folder = Some(canonical.clone());
        Ok((canonical, changed))
    }

    /// Verifies `folder` resolves to the currently authorized folder.
    pub fn authorize_folder(&self, folder: &Path) -> Result<PathBuf, String> {
        let active = self
            .lock()
            .active_folder
            .clone()
            .ok_or_else(|| "尚未開啟任何授權資料夾".to_string())?;
        let canonical = canonicalize_existing(folder)
            .map_err(|error| format!("無法存取資料夾：{error}"))?;
        if !paths_equal(&canonical, &active) {
            return Err("拒絕存取未授權的資料夾".to_string());
        }
        Ok(canonical)
    }

    /// Verifies `path` is a supported, non-hidden image file residing directly
    /// inside the currently authorized folder (following symlinks so escapes
    /// via `..` or junctions are blocked).
    pub fn authorize_photo(&self, path: &Path) -> Result<PathBuf, String> {
        let active = self
            .lock()
            .active_folder
            .clone()
            .ok_or_else(|| "尚未開啟任何授權資料夾".to_string())?;
        let canonical = canonicalize_existing(path)
            .map_err(|error| format!("找不到照片：{error}"))?;

        if !canonical.is_file() {
            return Err("目標不是有效的檔案".to_string());
        }
        if !scanner::is_scannable(&canonical) {
            return Err("不支援的檔案類型".to_string());
        }

        let Some(parent) = canonical.parent() else {
            return Err("拒絕存取未授權的路徑".to_string());
        };
        if !paths_equal(parent, &active) {
            return Err("拒絕存取授權資料夾以外的檔案".to_string());
        }

        Ok(canonical)
    }

    /// Adds system-detected photo editors to the in-memory allowlist.
    pub fn register_detected_editors(&self, found: &[PhotoEditor]) {
        let mut inner = self.lock();
        for editor in found {
            if let Ok(canonical) = canonicalize_existing(Path::new(&editor.path))
                && canonical.is_file()
            {
                inner.trusted_editors.insert(canonical);
            }
        }
        inner.detected_loaded = true;
    }

    /// Approves an executable explicitly chosen via the native file picker and
    /// persists it for future sessions.
    pub fn register_custom_editor(&self, path: &Path) -> Result<PathBuf, String> {
        let canonical = canonicalize_existing(path)
            .map_err(|error| format!("找不到修圖程式：{error}"))?;
        if !canonical.is_file() {
            return Err("選擇的路徑不是可執行檔".to_string());
        }

        let to_persist: Option<(PathBuf, Vec<String>)> = {
            let mut inner = self.lock();
            inner.trusted_editors.insert(canonical.clone());
            inner.custom_editors.insert(canonical.clone());
            inner.config_dir.as_ref().map(|dir| {
                let mut list: Vec<String> = inner
                    .custom_editors
                    .iter()
                    .map(|item| item.to_string_lossy().into_owned())
                    .collect();
                list.sort();
                (dir.join(TRUSTED_EDITORS_FILE), list)
            })
        };

        if let Some((file, list)) = to_persist {
            let _ = save_persisted_editors(&file, &list);
        }

        Ok(canonical)
    }

    /// Verifies `editor` is an approved executable (detected or user-picked).
    pub fn authorize_editor(&self, editor: &Path) -> Result<PathBuf, String> {
        let canonical = canonicalize_existing(editor)
            .map_err(|_| format!("找不到修圖程式：{}", editor.display()))?;
        if !canonical.is_file() {
            return Err(format!("找不到修圖程式：{}", editor.display()));
        }

        let needs_detect = {
            let inner = self.lock();
            if inner
                .trusted_editors
                .iter()
                .any(|allowed| paths_equal(allowed, &canonical))
            {
                return Ok(canonical);
            }
            !inner.detected_loaded
        };

        if needs_detect {
            let found = editors::detect();
            self.register_detected_editors(&found);
            let inner = self.lock();
            if inner
                .trusted_editors
                .iter()
                .any(|allowed| paths_equal(allowed, &canonical))
            {
                return Ok(canonical);
            }
        }

        Err("此修圖程式尚未經使用者授權，請透過「選擇其他程式」重新選擇".to_string())
    }
}

/// Canonicalizes `path` and strips the Windows `\\?\` verbatim prefix when
/// safe so external GUI apps (Lightroom, Photoshop, ShellExecute) and the UI
/// always receive normal drive/UNC paths while still resolving symlinks and `..`.
pub fn canonicalize_existing(path: &Path) -> std::io::Result<PathBuf> {
    let canonical = std::fs::canonicalize(path)?;
    Ok(strip_verbatim_prefix(canonical))
}

#[cfg(windows)]
fn strip_verbatim_prefix(path: PathBuf) -> PathBuf {
    let Some(text) = path.to_str() else {
        return path;
    };
    if let Some(unc) = text.strip_prefix(r"\\?\UNC\") {
        return PathBuf::from(format!(r"\\{unc}"));
    }
    if let Some(drive) = text.strip_prefix(r"\\?\") {
        let bytes = drive.as_bytes();
        if bytes.len() >= 2 && bytes[0].is_ascii_alphabetic() && bytes[1] == b':' {
            return PathBuf::from(drive);
        }
    }
    path
}

#[cfg(not(windows))]
fn strip_verbatim_prefix(path: PathBuf) -> PathBuf {
    path
}

fn paths_equal(left: &Path, right: &Path) -> bool {
    #[cfg(windows)]
    {
        left.to_string_lossy()
            .eq_ignore_ascii_case(&right.to_string_lossy())
    }
    #[cfg(not(windows))]
    {
        left == right
    }
}

fn load_persisted_editors(file: &Path) -> Vec<PathBuf> {
    let Ok(text) = std::fs::read_to_string(file) else {
        return Vec::new();
    };
    let Ok(list) = serde_json::from_str::<Vec<String>>(&text) else {
        return Vec::new();
    };
    list.into_iter()
        .filter_map(|raw| canonicalize_existing(Path::new(&raw)).ok())
        .filter(|path| path.is_file())
        .collect()
}

fn save_persisted_editors(file: &Path, list: &[String]) -> std::io::Result<()> {
    let payload = serde_json::to_vec_pretty(list)
        .map_err(|error| std::io::Error::new(std::io::ErrorKind::InvalidData, error))?;
    let temp = file.with_extension(format!("json.{}.tmp", std::process::id()));
    std::fs::write(&temp, payload)?;
    if let Err(error) = std::fs::rename(&temp, file) {
        let _ = std::fs::remove_file(&temp);
        return Err(error);
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_dir(label: &str) -> PathBuf {
        let stamp = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|elapsed| elapsed.as_nanos())
            .unwrap_or(0);
        let dir = std::env::temp_dir().join(format!(
            "raw-viewer-scope-{label}-{}-{stamp}",
            std::process::id()
        ));
        std::fs::create_dir_all(&dir).expect("temp dir");
        dir
    }

    #[test]
    fn rejects_access_before_folder_is_authorized() {
        let dir = temp_dir("uninit");
        let photo = dir.join("DSC1.NEF");
        std::fs::write(&photo, b"raw").unwrap();

        let scope = ScopeGuard::new();
        assert!(scope.authorize_folder(&dir).is_err());
        assert!(scope.authorize_photo(&photo).is_err());

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn allows_supported_photos_inside_authorized_folder_only() {
        let root = temp_dir("auth");
        let outside = temp_dir("outside");
        let nested = root.join("sub");
        std::fs::create_dir_all(&nested).unwrap();

        let photo = root.join("IMG_0001.CR3");
        let exe = root.join("evil.exe");
        let hidden = root.join("._IMG_0001.CR3");
        let nested_photo = nested.join("IMG_0002.CR3");
        let outside_photo = outside.join("IMG_0003.CR3");
        for file in [&photo, &exe, &hidden, &nested_photo, &outside_photo] {
            std::fs::write(file, b"data").unwrap();
        }

        let scope = ScopeGuard::new();
        scope.set_active_folder(&root).expect("authorize root");

        assert!(scope.authorize_folder(&root).is_ok());
        assert!(scope.authorize_folder(&outside).is_err());
        assert!(scope.authorize_photo(&photo).is_ok());
        assert!(scope.authorize_photo(&exe).is_err(), "non-image must be blocked");
        assert!(scope.authorize_photo(&hidden).is_err(), "dot-file must be blocked");
        assert!(scope.authorize_photo(&nested_photo).is_err(), "nested folder must be blocked");
        assert!(scope.authorize_photo(&outside_photo).is_err(), "outside folder must be blocked");

        // Path traversal attempt: `<root>/../<outside>/IMG_0003.CR3`
        let traversal = root
            .join("..")
            .join(outside.file_name().unwrap())
            .join("IMG_0003.CR3");
        assert!(scope.authorize_photo(&traversal).is_err());

        let _ = std::fs::remove_dir_all(&root);
        let _ = std::fs::remove_dir_all(&outside);
    }

    #[test]
    fn authorizes_only_registered_editors_and_persists_custom_choices() {
        let dir = temp_dir("editors");
        let config = dir.join("config");
        let editor = dir.join("my-editor.exe");
        let untrusted = dir.join("untrusted.exe");
        std::fs::write(&editor, b"bin").unwrap();
        std::fs::write(&untrusted, b"bin").unwrap();

        let scope = ScopeGuard::new();
        scope.set_config_dir(config.clone());

        assert!(scope.authorize_editor(&untrusted).is_err());
        scope
            .register_custom_editor(&editor)
            .expect("register custom editor");
        assert!(scope.authorize_editor(&editor).is_ok());
        assert!(scope.authorize_editor(&untrusted).is_err());

        // Reloading into a fresh guard restores the approved custom editor.
        let reloaded = ScopeGuard::new();
        reloaded.set_config_dir(config);
        assert!(reloaded.authorize_editor(&editor).is_ok());
        assert!(reloaded.authorize_editor(&untrusted).is_err());

        let _ = std::fs::remove_dir_all(&dir);
    }
}

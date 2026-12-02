//! Moving rejected photos into a `_Rejected` folder, with an in-memory undo stack.
//!
//! Moves stay inside the browsed folder, so `fs::rename` is atomic and instant
//! (no cross-volume copy). The XMP sidecar travels with the photo.

use std::ffi::OsStr;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, MutexGuard};
use std::time::Duration;

use crate::xmp;

/// Isolation folder created inside the browsed folder.
pub const REJECT_FOLDER: &str = "_Rejected";

/// How many reject operations can be undone.
const MAX_UNDO: usize = 50;

/// Windows refuses to rename a file that still has a memory-mapped view open
/// (preview extraction keeps one for a few milliseconds), so retry briefly
/// instead of failing on the first attempt.
const MOVE_ATTEMPTS: usize = 5;
const MOVE_RETRY_DELAY: Duration = Duration::from_millis(40);

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RejectOutcome {
    pub original: PathBuf,
    pub rejected: PathBuf,
}

struct MoveRecord {
    original: PathBuf,
    rejected: PathBuf,
    /// `(original, rejected)` paths of the XMP sidecar and other companions.
    companions: Vec<(PathBuf, PathBuf)>,
}

#[derive(Default)]
pub struct RejectStack {
    entries: Mutex<Vec<MoveRecord>>,
}

impl RejectStack {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn depth(&self) -> usize {
        self.lock().len()
    }

    fn lock(&self) -> MutexGuard<'_, Vec<MoveRecord>> {
        self.entries
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    /// Moves the photo and its sidecar into `_Rejected`.
    pub fn reject(&self, photo: &Path) -> Result<RejectOutcome, String> {
        if !photo.is_file() {
            return Err(format!("找不到照片：{}", photo.display()));
        }

        let folder = photo
            .parent()
            .ok_or_else(|| "照片路徑沒有父目錄".to_string())?;
        if is_reject_folder(folder) {
            return Err("目前已在隔離目錄中，不支援再次隔離".to_string());
        }

        let target_dir = folder.join(REJECT_FOLDER);
        std::fs::create_dir_all(&target_dir)
            .map_err(|error| format!("無法建立隔離目錄：{error}"))?;

        let name = photo
            .file_name()
            .ok_or_else(|| "照片沒有檔名".to_string())?;
        let rejected = unique_path(&target_dir, name);

        // Move the photo first: if this fails, nothing has changed.
        move_with_retry(photo, &rejected)?;

        let mut companions: Vec<(PathBuf, PathBuf)> = Vec::new();
        for sidecar in xmp::sidecar_candidates(photo) {
            if !sidecar.is_file() {
                continue;
            }
            let Some(sidecar_name) = sidecar.file_name() else {
                continue;
            };

            let destination = unique_path(&target_dir, sidecar_name);
            if let Err(error) = move_with_retry(&sidecar, &destination) {
                // Roll back so a half-moved pair never exists.
                let _ = move_with_retry(&rejected, photo);
                for (from, to) in companions.iter().rev() {
                    let _ = move_with_retry(to, from);
                }
                return Err(error);
            }
            companions.push((sidecar, destination));
        }

        {
            let mut entries = self.lock();
            entries.push(MoveRecord {
                original: photo.to_path_buf(),
                rejected: rejected.clone(),
                companions,
            });
            while entries.len() > MAX_UNDO {
                entries.remove(0);
            }
        }

        Ok(RejectOutcome {
            original: photo.to_path_buf(),
            rejected,
        })
    }

    /// Restores the most recently rejected photo; returns its new path.
    pub fn undo(&self) -> Result<Option<PathBuf>, String> {
        let record = {
            let mut entries = self.lock();
            entries.pop()
        };
        let Some(record) = record else {
            return Ok(None);
        };

        if !record.rejected.is_file() {
            return Err(format!("隔離區找不到檔案：{}", record.rejected.display()));
        }

        let folder = record
            .original
            .parent()
            .ok_or_else(|| "原路徑沒有父目錄".to_string())?;
        let name = record
            .original
            .file_name()
            .ok_or_else(|| "原路徑沒有檔名".to_string())?;

        // The original name may have been taken by a new file in the meantime.
        let destination = if record.original.exists() {
            unique_path(folder, name)
        } else {
            record.original.clone()
        };

        move_with_retry(&record.rejected, &destination)?;

        for (original, rejected) in &record.companions {
            if !rejected.is_file() {
                continue;
            }
            let Some(sidecar_name) = original.file_name() else {
                continue;
            };

            let target = if original.exists() {
                unique_path(folder, sidecar_name)
            } else {
                original.clone()
            };
            let _ = move_with_retry(rejected, &target);
        }

        Ok(Some(destination))
    }
}

fn is_reject_folder(folder: &Path) -> bool {
    folder
        .file_name()
        .and_then(|name| name.to_str())
        .is_some_and(|name| name.eq_ignore_ascii_case(REJECT_FOLDER))
}

fn move_with_retry(from: &Path, to: &Path) -> Result<(), String> {
    let mut last_error = None;

    for attempt in 0..MOVE_ATTEMPTS {
        match std::fs::rename(from, to) {
            Ok(()) => return Ok(()),
            Err(error) => {
                last_error = Some(error);
                if attempt + 1 < MOVE_ATTEMPTS {
                    std::thread::sleep(MOVE_RETRY_DELAY);
                }
            }
        }
    }

    Err(format!(
        "無法移動 {}：{}",
        from.display(),
        last_error
            .map(|error| error.to_string())
            .unwrap_or_else(|| "未知錯誤".to_string())
    ))
}

/// `DSC1.NEF` -> `DSC1 (1).NEF` when the name is already taken.
fn unique_path(dir: &Path, name: &OsStr) -> PathBuf {
    let candidate = dir.join(name);
    if !candidate.exists() {
        return candidate;
    }

    let path = Path::new(name);
    let stem = path
        .file_stem()
        .map(|stem| stem.to_string_lossy().into_owned())
        .unwrap_or_default();
    let extension = path
        .extension()
        .map(|extension| extension.to_string_lossy().into_owned());

    for index in 1..=999 {
        let file_name = match &extension {
            Some(extension) => format!("{stem} ({index}).{extension}"),
            None => format!("{stem} ({index})"),
        };
        let candidate = dir.join(file_name);
        if !candidate.exists() {
            return candidate;
        }
    }

    dir.join(name)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_folder() -> PathBuf {
        let stamp = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|elapsed| elapsed.as_nanos())
            .unwrap_or(0);
        let folder =
            std::env::temp_dir().join(format!("raw-viewer-reject-{}-{stamp}", std::process::id()));
        std::fs::create_dir_all(&folder).expect("temp folder should be created");
        folder
    }

    #[test]
    fn rejects_photo_with_its_sidecar_and_can_undo() {
        let folder = temp_folder();
        let photo = folder.join("DSC1.NEF");
        std::fs::write(&photo, b"raw").expect("photo should be written");
        std::fs::write(folder.join("DSC1.xmp"), b"<xmp/>").expect("sidecar should be written");

        let stack = RejectStack::new();
        let outcome = stack.reject(&photo).expect("reject should succeed");

        assert!(!photo.exists());
        assert_eq!(
            outcome.rejected,
            folder.join(REJECT_FOLDER).join("DSC1.NEF")
        );
        assert!(outcome.rejected.is_file());
        assert!(
            folder.join(REJECT_FOLDER).join("DSC1.xmp").is_file(),
            "the sidecar must travel with the photo"
        );
        assert_eq!(stack.depth(), 1);

        let restored = stack
            .undo()
            .expect("undo should succeed")
            .expect("something to undo");
        assert_eq!(restored, photo);
        assert!(photo.is_file());
        assert!(
            folder.join("DSC1.xmp").is_file(),
            "the sidecar must come back too"
        );
        assert_eq!(stack.depth(), 0);

        let _ = std::fs::remove_dir_all(&folder);
    }

    #[test]
    fn undo_on_empty_stack_returns_none() {
        let stack = RejectStack::new();
        assert_eq!(stack.undo().expect("undo should not fail"), None);
    }

    #[test]
    fn refuses_to_nest_reject_folders() {
        let folder = temp_folder();
        let rejected_dir = folder.join(REJECT_FOLDER);
        std::fs::create_dir_all(&rejected_dir).expect("folder should be created");
        let photo = rejected_dir.join("DSC1.NEF");
        std::fs::write(&photo, b"raw").expect("photo should be written");

        let stack = RejectStack::new();
        let error = stack
            .reject(&photo)
            .expect_err("nested rejects must be refused");

        assert!(error.contains("隔離目錄"));
        assert!(photo.is_file(), "the photo must not be touched");

        let _ = std::fs::remove_dir_all(&folder);
    }

    #[test]
    fn name_collisions_get_a_counter() {
        let folder = temp_folder();
        let rejected_dir = folder.join(REJECT_FOLDER);
        std::fs::create_dir_all(&rejected_dir).expect("folder should be created");
        std::fs::write(rejected_dir.join("DSC1.NEF"), b"older").expect("existing file");

        let photo = folder.join("DSC1.NEF");
        std::fs::write(&photo, b"raw").expect("photo should be written");

        let stack = RejectStack::new();
        let outcome = stack.reject(&photo).expect("reject should succeed");

        assert_eq!(outcome.rejected.file_name().unwrap(), "DSC1 (1).NEF");
        assert_eq!(
            std::fs::read(rejected_dir.join("DSC1.NEF")).unwrap(),
            b"older"
        );

        let _ = std::fs::remove_dir_all(&folder);
    }

    #[test]
    fn undo_keeps_a_photo_that_took_the_original_name() {
        let folder = temp_folder();
        let photo = folder.join("DSC1.NEF");
        std::fs::write(&photo, b"raw").expect("photo should be written");

        let stack = RejectStack::new();
        stack.reject(&photo).expect("reject should succeed");

        // A new file appears at the original path in the meantime.
        std::fs::write(&photo, b"new").expect("new photo");

        let restored = stack
            .undo()
            .expect("undo should succeed")
            .expect("something to undo");
        assert_eq!(restored.file_name().unwrap(), "DSC1 (1).NEF");
        assert_eq!(std::fs::read(&photo).unwrap(), b"new");
        assert!(restored.is_file());

        let _ = std::fs::remove_dir_all(&folder);
    }

    #[test]
    fn undo_reports_when_the_rejected_file_disappeared() {
        let folder = temp_folder();
        let photo = folder.join("DSC1.NEF");
        std::fs::write(&photo, b"raw").expect("photo should be written");

        let stack = RejectStack::new();
        let outcome = stack.reject(&photo).expect("reject should succeed");
        std::fs::remove_file(&outcome.rejected).expect("rejected file should be removable");

        assert!(stack.undo().is_err());

        let _ = std::fs::remove_dir_all(&folder);
    }
}

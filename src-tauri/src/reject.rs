//! Moving rejected photos into a `_Rejected` folder, with an in-memory undo stack.
//!
//! Moves stay inside the browsed folder, so `fs::rename` is atomic and instant
//! (no cross-volume copy). The XMP sidecar travels with the photo.

use std::ffi::OsStr;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, MutexGuard};
use std::time::Duration;

use crate::scanner;
use crate::xmp;

/// Isolation folder created inside the browsed folder.
pub const REJECT_FOLDER: &str = "_Rejected";

/// How many reject operations can be undone.
pub const MAX_UNDO: usize = 50;

/// Brief retries absorb transient file locks on Windows (e.g. antivirus or
/// indexers touching a file right after it was read).
const MOVE_ATTEMPTS: usize = 5;
const MOVE_RETRY_DELAY: Duration = Duration::from_millis(40);

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RejectOutcome {
    pub original: PathBuf,
    pub rejected: PathBuf,
    pub depth: usize,
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum SidecarStyle {
    /// `stem.xmp` (Lightroom style, potentially shared by RAW+JPEG pairs).
    Stem,
    /// `stem.ext.xmp` (bound strictly to one file extension).
    FullName,
}

struct CompanionMove {
    original: PathBuf,
    rejected: PathBuf,
    style: SidecarStyle,
    /// True when the sidecar was copied (leaving the original for a RAW+JPEG
    /// sibling) rather than moved.
    copied: bool,
}

struct MoveRecord {
    original: PathBuf,
    rejected: PathBuf,
    /// Sidecars that accompanied this photo into `_Rejected`.
    companions: Vec<CompanionMove>,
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

    /// Clears the in-memory undo stack (e.g. when switching to another folder).
    pub fn clear(&self) {
        self.lock().clear();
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

        // Detect existing sidecars before moving so the photo and its sidecars
        // pick a matching, collision-free slot together.
        let existing_sidecars = detect_sidecars(photo);
        let styles: Vec<SidecarStyle> = existing_sidecars.iter().map(|(_, style)| *style).collect();
        let (rejected, sidecar_targets) = unique_paired_paths(&target_dir, name, &styles)?;

        // Check whether a RAW+JPEG sibling sharing the same stem stays behind.
        let has_sibling = has_sibling_photo(photo, &[]);

        // Move the photo first: if this fails, nothing has changed.
        move_with_retry(photo, &rejected)?;

        let mut companions: Vec<CompanionMove> = Vec::new();
        for ((sidecar, style), destination) in existing_sidecars.into_iter().zip(sidecar_targets) {
            let share_with_sibling = style == SidecarStyle::Stem && has_sibling;
            let result = if share_with_sibling {
                std::fs::copy(&sidecar, &destination)
                    .map(|_| ())
                    .map_err(|error| format!("無法複製 {}：{error}", sidecar.display()))
            } else {
                move_with_retry(&sidecar, &destination)
            };

            if let Err(error) = result {
                // Roll back so a half-moved pair never exists.
                let _ = move_with_retry(&rejected, photo);
                for moved in companions.iter().rev() {
                    if moved.copied {
                        let _ = std::fs::remove_file(&moved.rejected);
                    } else {
                        let _ = move_with_retry(&moved.rejected, &moved.original);
                    }
                }
                return Err(error);
            }
            companions.push(CompanionMove {
                original: sidecar,
                rejected: destination,
                style,
                copied: share_with_sibling,
            });
        }

        let depth = {
            let mut entries = self.lock();
            entries.push(MoveRecord {
                original: photo.to_path_buf(),
                rejected: rejected.clone(),
                companions,
            });
            while entries.len() > MAX_UNDO {
                entries.remove(0);
            }
            entries.len()
        };

        Ok(RejectOutcome {
            original: photo.to_path_buf(),
            rejected,
            depth,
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

        // Reserve a collision-free slot for the photo AND any moved sidecars so
        // a restored sidecar never attaches itself to a different file.
        let restorable: Vec<&CompanionMove> = record
            .companions
            .iter()
            .filter(|companion| companion.rejected.is_file())
            .collect();
        let moved_styles: Vec<SidecarStyle> = restorable
            .iter()
            .filter(|companion| !companion.copied || !companion.original.exists())
            .map(|companion| companion.style)
            .collect();

        let (destination, sidecar_targets) = unique_paired_paths(folder, name, &moved_styles)?;
        move_with_retry(&record.rejected, &destination)?;

        let mut target_iter = sidecar_targets.into_iter();
        for companion in restorable {
            if companion.copied && companion.original.exists() {
                // The shared sidecar never left the sibling photo; drop the copy.
                let _ = std::fs::remove_file(&companion.rejected);
                continue;
            }
            if let Some(target) = target_iter.next() {
                let _ = move_with_retry(&companion.rejected, &target);
            }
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

/// True when another supported photo in the same folder shares `photo`'s file
/// stem (e.g. RAW+JPEG pairs `DSC1.NEF` + `DSC1.JPG`) and is not in `excluding`.
pub(crate) fn has_sibling_photo(photo: &Path, excluding: &[PathBuf]) -> bool {
    let Some(folder) = photo.parent() else {
        return false;
    };
    let Some(stem) = photo.file_stem().and_then(|value| value.to_str()) else {
        return false;
    };
    let Ok(entries) = std::fs::read_dir(folder) else {
        return false;
    };

    for entry in entries.flatten() {
        let candidate = entry.path();
        if candidate == photo || excluding.iter().any(|item| item == &candidate) {
            continue;
        }
        if !candidate.is_file() || !scanner::is_scannable(&candidate) {
            continue;
        }
        if candidate
            .file_stem()
            .and_then(|value| value.to_str())
            .is_some_and(|other| other.eq_ignore_ascii_case(stem))
        {
            return true;
        }
    }

    false
}

fn detect_sidecars(photo: &Path) -> Vec<(PathBuf, SidecarStyle)> {
    let candidates = xmp::sidecar_candidates(photo);
    let mut found = Vec::new();
    for (index, candidate) in candidates.into_iter().enumerate() {
        if !candidate.is_file() {
            continue;
        }
        let style = if index == 0 {
            SidecarStyle::Stem
        } else {
            SidecarStyle::FullName
        };
        if !found.iter().any(|(existing, _)| existing == &candidate) {
            found.push((candidate, style));
        }
    }
    found
}

fn paired_sidecar(photo: &Path, style: SidecarStyle) -> PathBuf {
    match style {
        SidecarStyle::Stem => {
            let stem = photo
                .file_stem()
                .map(|value| value.to_string_lossy().into_owned())
                .unwrap_or_default();
            photo.with_file_name(format!("{stem}.xmp"))
        }
        SidecarStyle::FullName => {
            let name = photo
                .file_name()
                .map(|value| value.to_string_lossy().into_owned())
                .unwrap_or_default();
            photo.with_file_name(format!("{name}.xmp"))
        }
    }
}

pub(crate) fn move_with_retry(from: &Path, to: &Path) -> Result<(), String> {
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

/// Finds a collision-free photo path AND matching paired sidecar paths in `dir`.
///
/// Never silently overwrites an existing file: returns `Err` if all 10,000
/// suffix slots are occupied.
fn unique_paired_paths(
    dir: &Path,
    name: &OsStr,
    sidecar_styles: &[SidecarStyle],
) -> Result<(PathBuf, Vec<PathBuf>), String> {
    let path = Path::new(name);
    let stem = path
        .file_stem()
        .map(|stem| stem.to_string_lossy().into_owned())
        .unwrap_or_default();
    let extension = path
        .extension()
        .map(|extension| extension.to_string_lossy().into_owned());

    for index in 0..=9_999u32 {
        let candidate = if index == 0 {
            dir.join(name)
        } else {
            let file_name = match &extension {
                Some(extension) => format!("{stem} ({index}).{extension}"),
                None => format!("{stem} ({index})"),
            };
            dir.join(file_name)
        };

        if candidate.exists() {
            continue;
        }

        let sidecars: Vec<PathBuf> = sidecar_styles
            .iter()
            .map(|style| paired_sidecar(&candidate, *style))
            .collect();
        if sidecars.iter().any(|sidecar| sidecar.exists()) {
            continue;
        }

        return Ok((candidate, sidecars));
    }

    Err(format!(
        "目標目錄同名檔案過多，無法安全移動 {}",
        Path::new(name).display()
    ))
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

    #[test]
    fn collision_keeps_sidecar_paired_with_renamed_photo() {
        let folder = temp_folder();
        let rejected_dir = folder.join(REJECT_FOLDER);
        std::fs::create_dir_all(&rejected_dir).unwrap();
        // Earlier rejected photo had no XMP sidecar.
        std::fs::write(rejected_dir.join("DSC1.NEF"), b"older").unwrap();

        let photo = folder.join("DSC1.NEF");
        let sidecar = folder.join("DSC1.xmp");
        std::fs::write(&photo, b"newer").unwrap();
        std::fs::write(&sidecar, b"<xmp>newer</xmp>").unwrap();

        let stack = RejectStack::new();
        let outcome = stack.reject(&photo).expect("reject should succeed");

        assert_eq!(outcome.rejected.file_name().unwrap(), "DSC1 (1).NEF");
        assert!(
            rejected_dir.join("DSC1 (1).xmp").is_file(),
            "sidecar must share the renamed stem"
        );
        assert!(
            !rejected_dir.join("DSC1.xmp").exists(),
            "must never attach sidecar to the unrelated older photo"
        );

        // New photo appears at original name without a sidecar before undo.
        std::fs::write(&photo, b"brand-new").unwrap();
        let restored = stack.undo().unwrap().unwrap();
        assert_eq!(restored.file_name().unwrap(), "DSC1 (1).NEF");
        assert!(folder.join("DSC1 (1).xmp").is_file());
        assert!(!folder.join("DSC1.xmp").exists());

        let _ = std::fs::remove_dir_all(&folder);
    }

    #[test]
    fn rejecting_raw_keeps_shared_sidecar_for_jpeg_sibling() {
        let folder = temp_folder();
        let raw = folder.join("DSC1.NEF");
        let jpg = folder.join("DSC1.JPG");
        let sidecar = folder.join("DSC1.xmp");
        std::fs::write(&raw, b"raw").unwrap();
        std::fs::write(&jpg, b"jpg").unwrap();
        std::fs::write(&sidecar, b"<xmp>shared</xmp>").unwrap();

        let stack = RejectStack::new();
        stack.reject(&raw).expect("reject should succeed");

        assert!(!raw.exists());
        assert!(jpg.is_file());
        assert!(sidecar.is_file(), "sibling JPEG must keep its shared sidecar");
        assert!(folder.join(REJECT_FOLDER).join("DSC1.xmp").is_file());

        // Undo restores the RAW without overwriting the live sibling sidecar.
        std::fs::write(&sidecar, b"<xmp>updated-for-jpg</xmp>").unwrap();
        stack.undo().expect("undo should succeed");
        assert!(raw.is_file());
        assert_eq!(std::fs::read(&sidecar).unwrap(), b"<xmp>updated-for-jpg</xmp>");
        assert!(!folder.join(REJECT_FOLDER).join("DSC1.xmp").exists());

        let _ = std::fs::remove_dir_all(&folder);
    }
}

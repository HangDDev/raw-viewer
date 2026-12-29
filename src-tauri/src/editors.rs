//! Detection and launching of installed photo editors.
//!
//! Culling ends where editing starts, so "send to editor" has to work without
//! asking the user where their software lives. On Windows the `App Paths`
//! registry keys are authoritative (every installer writes them); a short
//! directory scan covers the editions that skip the registry. Anywhere else the
//! detector simply reports nothing and the UI falls back to the system default
//! program.

use std::path::{Path, PathBuf};

use serde::Serialize;

/// One installed editor, ready to be launched.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PhotoEditor {
    /// Stable identifier used by the frontend to remember the choice.
    pub id: String,
    /// Name shown in the menu.
    pub name: String,
    /// Absolute path of the executable.
    pub path: String,
}

/// How one editor is found. `roots` are relative to each base directory and
/// `prefix` matches the versioned folder inside them.
#[cfg(windows)]
struct Spec {
    id: &'static str,
    name: &'static str,
    /// `App Paths` key, e.g. `Lightroom.exe`.
    exe: &'static str,
    roots: &'static [&'static str],
    prefix: &'static str,
    file: &'static str,
}

/// Order matters: the first entry becomes the default for a new install.
#[cfg(windows)]
const SPECS: &[Spec] = &[
    Spec {
        id: "lightroom-classic",
        name: "Lightroom Classic",
        exe: "Lightroom.exe",
        roots: &["Adobe"],
        prefix: "Adobe Lightroom Classic",
        file: "Lightroom.exe",
    },
    Spec {
        id: "photoshop",
        name: "Photoshop",
        exe: "Photoshop.exe",
        roots: &["Adobe"],
        prefix: "Adobe Photoshop",
        file: "Photoshop.exe",
    },
    Spec {
        id: "capture-one",
        name: "Capture One",
        exe: "CaptureOne.exe",
        roots: &["Capture One", "Phase One"],
        prefix: "Capture One",
        file: "CaptureOne.exe",
    },
    Spec {
        id: "dxo-photolab",
        name: "DxO PhotoLab",
        exe: "DxO.PhotoLab.exe",
        roots: &["DxO"],
        prefix: "DxO PhotoLab",
        file: "DxO.PhotoLab.exe",
    },
];

/// `"C:\App\Editor.exe" "%1"` -> `C:\App\Editor.exe`.
///
/// Registry values come quoted or bare, sometimes with placeholders and
/// arguments appended; only the executable itself is interesting.
pub fn parse_command_value(raw: &str) -> Option<PathBuf> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return None;
    }

    let candidate = if let Some(rest) = trimmed.strip_prefix('"') {
        rest.split('"').next().unwrap_or_default()
    } else {
        // Unquoted: cut after the first `.exe`, otherwise take the first token.
        match find_executable_end(trimmed) {
            Some(end) => &trimmed[..end],
            None => trimmed.split_whitespace().next().unwrap_or_default(),
        }
    };

    let expanded = expand_environment(candidate.trim());
    if expanded.is_empty() {
        None
    } else {
        Some(PathBuf::from(expanded))
    }
}

fn find_executable_end(value: &str) -> Option<usize> {
    let lower = value.to_ascii_lowercase();
    lower.find(".exe").map(|index| index + 4)
}

/// Expands `%ProgramFiles%` style variables without touching the filesystem.
fn expand_environment(value: &str) -> String {
    let mut output = String::with_capacity(value.len());
    let mut rest = value;

    while let Some(start) = rest.find('%') {
        output.push_str(&rest[..start]);
        let after = &rest[start + 1..];
        let Some(end) = after.find('%') else {
            output.push('%');
            output.push_str(after);
            return output;
        };

        let name = &after[..end];
        match std::env::var(name) {
            Ok(expanded) if !expanded.is_empty() => output.push_str(&expanded),
            _ => {
                output.push('%');
                output.push_str(name);
                output.push('%');
            }
        }

        rest = &after[end + 1..];
    }

    output.push_str(rest);
    output
}

/// Directories matching `prefix`, newest version first.
///
/// `Adobe Photoshop 2024` therefore beats `Adobe Photoshop CC 2019`.
pub fn rank_version_dirs<'a, I>(names: I, prefix: &str) -> Vec<String>
where
    I: IntoIterator<Item = &'a str>,
{
    let needle = prefix.to_ascii_lowercase();
    let mut matches: Vec<(Vec<u64>, String)> = names
        .into_iter()
        .filter(|name| name.to_ascii_lowercase().starts_with(&needle))
        .map(|name| (version_key(name), name.to_string()))
        .collect();

    matches.sort_by(|left, right| {
        right
            .0
            .cmp(&left.0)
            .then_with(|| left.1.to_ascii_lowercase().cmp(&right.1.to_ascii_lowercase()))
    });

    matches.into_iter().map(|(_, name)| name).collect()
}

fn version_key(name: &str) -> Vec<u64> {
    let mut numbers = Vec::new();
    let mut current = String::new();

    for character in name.chars() {
        if character.is_ascii_digit() {
            current.push(character);
        } else if !current.is_empty() {
            numbers.extend(current.parse::<u64>().ok());
            current.clear();
        }
    }
    if !current.is_empty() {
        numbers.extend(current.parse::<u64>().ok());
    }

    numbers
}

/// Keeps the first occurrence of every executable path (priority order wins).
pub fn dedupe_editors(candidates: Vec<PhotoEditor>) -> Vec<PhotoEditor> {
    let mut seen: Vec<String> = Vec::new();
    let mut unique = Vec::new();

    for editor in candidates {
        let key = editor.path.to_ascii_lowercase();
        if seen.contains(&key) {
            continue;
        }
        seen.push(key);
        unique.push(editor);
    }

    unique
}

/// Drops empty entries and duplicates while keeping the caller's order.
pub fn normalize_paths(paths: &[String]) -> Vec<PathBuf> {
    let mut unique: Vec<PathBuf> = Vec::with_capacity(paths.len());

    for path in paths {
        let trimmed = path.trim();
        if trimmed.is_empty() {
            continue;
        }

        let candidate = PathBuf::from(trimmed);
        if unique.contains(&candidate) {
            continue;
        }
        unique.push(candidate);
    }

    unique
}

/// Launches `editor` with every path as an argument.
///
/// Returns how many photos were handed over; the process itself is never
/// awaited, so a slow editor cannot stall the viewer.
pub fn launch(editor: &Path, paths: &[PathBuf]) -> Result<usize, String> {
    let mut command = std::process::Command::new(editor);
    command.args(paths);

    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        // A GUI editor must not flash a console window.
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        command.creation_flags(CREATE_NO_WINDOW);
    }

    command
        .spawn()
        .map_err(|error| format!("無法啟動 {}：{error}", editor.display()))?;

    Ok(paths.len())
}

#[cfg(windows)]
pub fn detect() -> Vec<PhotoEditor> {
    let mut found = Vec::new();

    for spec in SPECS {
        let path = registry_lookup(spec.exe).or_else(|| scan_directories(spec));
        let Some(path) = path else {
            continue;
        };
        if !path.is_file() {
            continue;
        }

        found.push(PhotoEditor {
            id: spec.id.to_string(),
            name: spec.name.to_string(),
            path: path.to_string_lossy().into_owned(),
        });
    }

    dedupe_editors(found)
}

/// Other platforms report nothing: the UI falls back to the default program.
#[cfg(not(windows))]
pub fn detect() -> Vec<PhotoEditor> {
    Vec::new()
}

#[cfg(windows)]
fn registry_lookup(exe: &str) -> Option<PathBuf> {
    use winreg::enums::{
        HKEY_CURRENT_USER, HKEY_LOCAL_MACHINE, KEY_READ, KEY_WOW64_32KEY, KEY_WOW64_64KEY,
    };
    use winreg::RegKey;

    let app_paths = format!("SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\App Paths\\{exe}");
    let command = format!("SOFTWARE\\Classes\\Applications\\{exe}\\shell\\open\\command");
    let machine = RegKey::predef(HKEY_LOCAL_MACHINE);
    let user = RegKey::predef(HKEY_CURRENT_USER);

    // Both registry views: 32-bit installers write into WOW6432Node.
    for flags in [KEY_READ | KEY_WOW64_64KEY, KEY_READ | KEY_WOW64_32KEY] {
        for sub in [&app_paths, &command] {
            if let Some(path) = read_executable(&machine, sub, flags) {
                return Some(path);
            }
        }
    }

    for sub in [&app_paths, &command] {
        if let Some(path) = read_executable(&user, sub, KEY_READ) {
            return Some(path);
        }
    }

    None
}

#[cfg(windows)]
fn read_executable(root: &winreg::RegKey, sub: &str, flags: u32) -> Option<PathBuf> {
    let key = root.open_subkey_with_flags(sub, flags).ok()?;
    let raw: String = key.get_value("").ok()?;
    let path = parse_command_value(&raw)?;
    path.is_file().then_some(path)
}

#[cfg(windows)]
fn scan_directories(spec: &Spec) -> Option<PathBuf> {
    for base in base_directories() {
        for root in spec.roots {
            let directory = base.join(root);
            let Ok(entries) = std::fs::read_dir(&directory) else {
                continue;
            };

            let names: Vec<String> = entries
                .flatten()
                .filter(|entry| entry.file_type().map(|kind| kind.is_dir()).unwrap_or(false))
                .filter_map(|entry| entry.file_name().to_str().map(str::to_string))
                .collect();

            for folder in rank_version_dirs(names.iter().map(String::as_str), spec.prefix) {
                let candidate = directory.join(folder).join(spec.file);
                if candidate.is_file() {
                    return Some(candidate);
                }
            }
        }
    }

    None
}

#[cfg(windows)]
fn base_directories() -> Vec<PathBuf> {
    let mut bases = Vec::new();

    for variable in ["ProgramFiles", "ProgramFiles(x86)", "LOCALAPPDATA"] {
        let Ok(value) = std::env::var(variable) else {
            continue;
        };
        if value.is_empty() {
            continue;
        }

        let mut path = PathBuf::from(value);
        if variable == "LOCALAPPDATA" {
            path.push("Programs");
        }
        bases.push(path);
    }

    bases
}

/// Staging folder for Lightroom Classic sends, symmetric to `_Rejected`.
pub const SELECTED_FOLDER: &str = "_Selected";

/// True when this executable is Lightroom Classic.
///
/// Lightroom imports a *folder* instead of taking a file list, so its batch has
/// to be staged into a dedicated folder first.
pub fn is_lightroom(editor: &Path) -> bool {
    editor
        .file_stem()
        .and_then(|stem| stem.to_str())
        .map(|stem| stem.eq_ignore_ascii_case("lightroom"))
        .unwrap_or(false)
}

/// True when `folder` is already a `_Selected` staging directory.
pub fn is_selected_folder(folder: &Path) -> bool {
    folder
        .file_name()
        .and_then(|name| name.to_str())
        .is_some_and(|name| name.eq_ignore_ascii_case(SELECTED_FOLDER))
}

/// `directory/name`, or `directory/name (2).ext` when that name is taken.
///
/// Never silently overwrites an existing file.
pub fn unique_destination(directory: &Path, name: &str) -> Result<PathBuf, String> {
    unique_paired_destination(directory, name, false).map(|(photo, _)| photo)
}

/// Reserves a collision-free slot for `name` and (when `with_sidecar` is true)
/// its matching `stem.xmp` sidecar.
fn unique_paired_destination(
    directory: &Path,
    name: &str,
    with_sidecar: bool,
) -> Result<(PathBuf, Option<PathBuf>), String> {
    let path = Path::new(name);
    let stem = path
        .file_stem()
        .and_then(|value| value.to_str())
        .unwrap_or(name);
    let extension = path.extension().and_then(|value| value.to_str());

    for index in 1..10_000u32 {
        let candidate = if index == 1 {
            directory.join(name)
        } else {
            let renamed = match extension {
                Some(extension) => format!("{stem} ({index}).{extension}"),
                None => format!("{stem} ({index})"),
            };
            directory.join(renamed)
        };

        if candidate.exists() {
            continue;
        }

        if with_sidecar {
            let sidecar = sidecar_name(&candidate);
            if sidecar.exists() {
                continue;
            }
            return Ok((candidate, Some(sidecar)));
        }

        return Ok((candidate, None));
    }

    Err(format!("目標目錄同名檔案過多，無法安全移動 {name}"))
}

enum StagedAction {
    Moved { from: PathBuf, to: PathBuf },
    Copied { to: PathBuf },
}

fn rollback_staged(actions: &[StagedAction]) {
    for action in actions.iter().rev() {
        match action {
            StagedAction::Moved { from, to } => {
                let _ = crate::reject::move_with_retry(to, from);
            }
            StagedAction::Copied { to } => {
                let _ = std::fs::remove_file(to);
            }
        }
    }
}

/// Moves the photos and their sidecars into `<folder>/_Selected`.
///
/// The returned paths are the ones inside `_Selected`; Lightroom receives the
/// first of them, so its import dialog only offers this batch. Uses retry on
/// transient Windows locks, prevents nested `_Selected`, keeps sidecars paired
/// without overwriting, and rolls back the entire batch on any mid-batch error.
pub fn stage_selected(paths: &[PathBuf]) -> Result<Vec<PathBuf>, String> {
    let mut staged = Vec::with_capacity(paths.len());
    let mut actions: Vec<StagedAction> = Vec::with_capacity(paths.len() * 2);

    for photo in paths {
        let Some(parent) = photo.parent() else {
            continue;
        };
        if is_selected_folder(parent) {
            rollback_staged(&actions);
            return Err("目前已在 _Selected 目錄中，不支援再次暫存".to_string());
        }

        let directory = parent.join(SELECTED_FOLDER);
        if let Err(error) = std::fs::create_dir_all(&directory) {
            rollback_staged(&actions);
            return Err(format!("無法建立 {}：{error}", directory.display()));
        }

        let Some(name) = photo.file_name().and_then(|value| value.to_str()) else {
            continue;
        };
        if name.is_empty() {
            continue;
        }

        let sidecar = crate::xmp::find_sidecar(photo);
        let (destination, sidecar_target) =
            match unique_paired_destination(&directory, name, sidecar.is_some()) {
                Ok(pair) => pair,
                Err(error) => {
                    rollback_staged(&actions);
                    return Err(error);
                }
            };

        if let Err(error) = crate::reject::move_with_retry(photo, &destination) {
            rollback_staged(&actions);
            return Err(error);
        }
        actions.push(StagedAction::Moved {
            from: photo.clone(),
            to: destination.clone(),
        });

        // The sidecar must follow the (possibly renamed) photo. When an
        // unstaged RAW+JPEG sibling stays in `parent`, copy the shared stem
        // sidecar instead of stealing it from the sibling.
        if let (Some(sidecar), Some(target)) = (sidecar, sidecar_target) {
            let is_stem_sidecar = crate::xmp::sidecar_candidates(photo)
                .first()
                .is_some_and(|candidate| candidate == &sidecar);
            let shared_with_unstaged_sibling =
                is_stem_sidecar && crate::reject::has_sibling_photo(photo, paths);

            let sidecar_result = if shared_with_unstaged_sibling {
                std::fs::copy(&sidecar, &target)
                    .map(|_| StagedAction::Copied { to: target })
                    .map_err(|error| format!("無法複製 {}：{error}", sidecar.display()))
            } else {
                crate::reject::move_with_retry(&sidecar, &target).map(|()| StagedAction::Moved {
                    from: sidecar,
                    to: target,
                })
            };

            match sidecar_result {
                Ok(action) => actions.push(action),
                Err(error) => {
                    rollback_staged(&actions);
                    return Err(error);
                }
            }
        }

        staged.push(destination);
    }

    Ok(staged)
}

/// `…/_Selected/IMG_1 (2).CR3` -> `…/_Selected/IMG_1 (2).xmp`.
fn sidecar_name(photo: &Path) -> PathBuf {
    let stem = photo
        .file_stem()
        .and_then(|value| value.to_str())
        .unwrap_or_default();
    photo.with_file_name(format!("{stem}.xmp"))
}

/// Moves everything from `<folder>/_Selected` back into the folder.
pub fn restore_selected(folder: &Path) -> Result<usize, String> {
    let directory = folder.join(SELECTED_FOLDER);
    if !directory.is_dir() {
        return Ok(0);
    }

    let entries = std::fs::read_dir(&directory)
        .map_err(|error| format!("無法讀取 {}：{error}", directory.display()))?;

    // Photos first, so a renamed photo can still take its sidecar along.
    let mut paths: Vec<PathBuf> = entries
        .flatten()
        .map(|entry| entry.path())
        .filter(|path| path.is_file())
        .collect();
    paths.sort_by_key(|path| is_sidecar(path));

    let mut restored = 0usize;
    let mut handled: Vec<PathBuf> = Vec::new();

    for path in paths {
        if handled.contains(&path) {
            continue;
        }

        let Some(name) = path.file_name().and_then(|value| value.to_str()) else {
            continue;
        };

        if is_sidecar(&path) {
            let Ok(destination) = unique_destination(folder, name) else {
                continue;
            };
            let _ = crate::reject::move_with_retry(&path, &destination);
            continue;
        }

        let sidecar = sidecar_name(&path);
        let has_sidecar = sidecar.is_file() && !handled.contains(&sidecar);
        let Ok((destination, sidecar_target)) =
            unique_paired_destination(folder, name, has_sidecar)
        else {
            continue;
        };

        if crate::reject::move_with_retry(&path, &destination).is_err() {
            continue;
        }
        restored += 1;

        if has_sidecar && let Some(target) = sidecar_target {
            if crate::reject::move_with_retry(&sidecar, &target).is_ok() {
                handled.push(sidecar);
            }
        }
    }

    // The folder is only removed when nothing is left behind.
    let _ = std::fs::remove_dir(&directory);

    Ok(restored)
}

fn is_sidecar(path: &Path) -> bool {
    path.extension()
        .and_then(|value| value.to_str())
        .map(|value| value.eq_ignore_ascii_case("xmp"))
        .unwrap_or(false)
}

/// Number of photos waiting in `<folder>/_Selected` (sidecars excluded).
pub fn count_selected(folder: &Path) -> usize {
    let directory = folder.join(SELECTED_FOLDER);
    let Ok(entries) = std::fs::read_dir(&directory) else {
        return 0;
    };

    entries
        .flatten()
        .filter(|entry| entry.path().is_file())
        .filter(|entry| !is_sidecar(&entry.path()))
        .count()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn editor(id: &str, name: &str, path: &str) -> PhotoEditor {
        PhotoEditor {
            id: id.to_string(),
            name: name.to_string(),
            path: path.to_string(),
        }
    }

    #[test]
    fn parses_quoted_command_values() {
        assert_eq!(
            parse_command_value(r#""C:\Program Files\Adobe\Photoshop.exe" "%1""#),
            Some(PathBuf::from(r"C:\Program Files\Adobe\Photoshop.exe"))
        );
        assert_eq!(
            parse_command_value(r#""D:\Apps\Lightroom.exe""#),
            Some(PathBuf::from(r"D:\Apps\Lightroom.exe"))
        );
    }

    #[test]
    fn parses_bare_and_argument_carrying_values() {
        assert_eq!(
            parse_command_value(r"C:\App\Editor.exe -silent"),
            Some(PathBuf::from(r"C:\App\Editor.exe"))
        );
        // Unquoted path with spaces: cut right after `.exe`.
        assert_eq!(
            parse_command_value(r"C:\Program Files\My Editor\editor.exe --flag"),
            Some(PathBuf::from(r"C:\Program Files\My Editor\editor.exe"))
        );
    }

    #[test]
    fn rejects_empty_command_values() {
        assert_eq!(parse_command_value(""), None);
        assert_eq!(parse_command_value("   "), None);
    }

    #[test]
    fn expands_environment_variables_without_touching_the_disk() {
        // Whatever the platform defines, a variable reference must not panic and
        // must keep the trailing path when the variable is unknown.
        let parsed = parse_command_value(r"%RAW_VIEWER_MISSING_VAR%\Editor.exe").expect("path");
        assert!(parsed.to_string_lossy().ends_with("Editor.exe"));
    }

    #[test]
    fn ranks_versioned_folders_newest_first() {
        let names = [
            "Adobe Photoshop CC 2019",
            "Adobe Photoshop 2024",
            "Adobe Photoshop 2025",
            "Adobe Lightroom Classic",
        ];

        assert_eq!(
            rank_version_dirs(names, "Adobe Photoshop"),
            vec![
                "Adobe Photoshop 2025".to_string(),
                "Adobe Photoshop 2024".to_string(),
                "Adobe Photoshop CC 2019".to_string(),
            ]
        );
    }

    #[test]
    fn ranking_ignores_other_products() {
        let names = ["Adobe Lightroom Classic", "Adobe Photoshop 2025"];
        assert_eq!(
            rank_version_dirs(names, "Adobe Lightroom Classic"),
            vec!["Adobe Lightroom Classic".to_string()]
        );
    }

    #[test]
    fn dedupes_editors_by_path_case_insensitively() {
        let candidates = vec![
            editor("lightroom-classic", "Lightroom Classic", r"C:\Adobe\Lightroom.exe"),
            editor("photoshop", "Photoshop", r"c:\adobe\lightroom.exe"),
            editor("photoshop", "Photoshop", r"C:\Adobe\Photoshop.exe"),
        ];

        let unique = dedupe_editors(candidates);
        assert_eq!(unique.len(), 2);
        assert_eq!(unique[0].id, "lightroom-classic");
        assert_eq!(unique[1].name, "Photoshop");
    }

    #[test]
    fn normalises_sent_paths() {
        let paths = vec![
            "  C:\\shoots\\a.cr3 ".to_string(),
            String::new(),
            "C:\\shoots\\a.cr3".to_string(),
            "C:\\shoots\\b.nef".to_string(),
        ];

        assert_eq!(
            normalize_paths(&paths),
            vec![
                PathBuf::from(r"C:\shoots\a.cr3"),
                PathBuf::from(r"C:\shoots\b.nef"),
            ]
        );
        assert!(normalize_paths(&[]).is_empty());
    }

    #[test]
    fn a_missing_executable_reports_an_error() {
        let missing = PathBuf::from(r"C:\__raw-viewer-missing__\nope.exe");
        let outcome = launch(&missing, &[PathBuf::from(r"C:\shoots\a.cr3")]);
        assert!(outcome.is_err(), "launching a non-existent editor must fail");
    }

    #[cfg(windows)]
    #[test]
    fn detection_only_returns_existing_executables() {
        for found in detect() {
            assert!(!found.id.is_empty());
            assert!(!found.name.is_empty());
            assert!(Path::new(&found.path).is_file(), "{} must exist", found.path);
        }
    }

    fn temp_dir(label: &str) -> PathBuf {
        let unique = format!(
            "raw-viewer-{label}-{}-{:?}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map(|elapsed| elapsed.as_nanos())
                .unwrap_or(0)
        );
        let directory = std::env::temp_dir().join(unique);
        std::fs::create_dir_all(&directory).expect("temp directory");
        directory
    }

    #[test]
    fn unique_destination_adds_a_counter() {
        let directory = temp_dir("unique");
        std::fs::write(directory.join("a.cr3"), b"x").expect("write");

        assert_eq!(
            unique_destination(&directory, "b.cr3").unwrap(),
            directory.join("b.cr3")
        );
        assert_eq!(
            unique_destination(&directory, "a.cr3").unwrap(),
            directory.join("a (2).cr3")
        );

        std::fs::write(directory.join("a (2).cr3"), b"x").expect("write");
        assert_eq!(
            unique_destination(&directory, "a.cr3").unwrap(),
            directory.join("a (3).cr3")
        );

        let _ = std::fs::remove_dir_all(&directory);
    }

    #[test]
    fn staging_moves_the_photo_and_its_sidecar() {
        let folder = temp_dir("stage");
        let photo = folder.join("IMG_0001.CR3");
        let sidecar = folder.join("IMG_0001.xmp");
        std::fs::write(&photo, b"raw").expect("write");
        std::fs::write(&sidecar, b"<xmp/>").expect("write");
        std::fs::write(folder.join("IMG_0002.CR3"), b"raw").expect("write");

        let staged = stage_selected(std::slice::from_ref(&photo)).expect("stage");
        assert_eq!(staged.len(), 1);
        assert_eq!(staged[0], folder.join(SELECTED_FOLDER).join("IMG_0001.CR3"));
        assert!(staged[0].is_file());
        assert!(!photo.exists());
        assert!(!sidecar.exists(), "the sidecar travels along");
        assert!(folder.join(SELECTED_FOLDER).join("IMG_0001.xmp").is_file());
        assert!(folder.join("IMG_0002.CR3").is_file(), "other photos stay put");
        assert_eq!(count_selected(&folder), 1);

        let restored = restore_selected(&folder).expect("restore");
        assert_eq!(restored, 1, "one photo, its sidecar travels along");
        assert!(photo.is_file());
        assert!(sidecar.is_file());
        assert_eq!(count_selected(&folder), 0);
        assert!(!folder.join(SELECTED_FOLDER).exists(), "empty folder is removed");

        let _ = std::fs::remove_dir_all(&folder);
    }

    #[test]
    fn staging_never_overwrites_an_existing_name() {
        let folder = temp_dir("stage-clash");
        let selected = folder.join(SELECTED_FOLDER);
        std::fs::create_dir_all(&selected).expect("dir");
        std::fs::write(selected.join("IMG_0001.CR3"), b"older").expect("write");

        let photo = folder.join("IMG_0001.CR3");
        std::fs::write(&photo, b"new").expect("write");

        let staged = stage_selected(std::slice::from_ref(&photo)).expect("stage");
        assert_eq!(staged[0].file_name().expect("name"), "IMG_0001 (2).CR3");
        assert_eq!(
            std::fs::read(selected.join("IMG_0001.CR3")).expect("read"),
            b"older"
        );

        let _ = std::fs::remove_dir_all(&folder);
    }

    #[test]
    fn lightroom_is_recognised_by_its_executable_name() {
        assert!(is_lightroom(Path::new(
            r"C:\Program Files\Adobe\Adobe Lightroom Classic\Lightroom.exe"
        )));
        assert!(is_lightroom(Path::new("/Applications/Lightroom/Lightroom")));
        assert!(!is_lightroom(Path::new(
            r"C:\Program Files\Adobe\Adobe Photoshop 2025\Photoshop.exe"
        )));
    }

    #[test]
    fn restore_is_a_no_op_without_a_staging_folder() {
        let folder = temp_dir("restore-empty");
        assert_eq!(restore_selected(&folder).expect("restore"), 0);
        assert_eq!(count_selected(&folder), 0);
        let _ = std::fs::remove_dir_all(&folder);
    }

    #[test]
    fn refuses_to_nest_selected_folders() {
        let folder = temp_dir("stage-nested");
        let selected = folder.join(SELECTED_FOLDER);
        std::fs::create_dir_all(&selected).unwrap();
        let photo = selected.join("IMG_0001.CR3");
        std::fs::write(&photo, b"raw").unwrap();

        let error = stage_selected(std::slice::from_ref(&photo)).expect_err("must refuse nesting");
        assert!(error.contains("_Selected"));
        assert!(photo.is_file());
        assert!(!selected.join(SELECTED_FOLDER).exists());

        let _ = std::fs::remove_dir_all(&folder);
    }

    #[test]
    fn staging_rolls_back_previous_moves_when_a_later_file_fails() {
        let folder = temp_dir("stage-rollback");
        let first = folder.join("IMG_0001.CR3");
        let first_xmp = folder.join("IMG_0001.xmp");
        let missing = folder.join("IMG_0002.CR3");
        std::fs::write(&first, b"raw1").unwrap();
        std::fs::write(&first_xmp, b"<xmp>1</xmp>").unwrap();

        let result = stage_selected(&[first.clone(), missing]);
        assert!(result.is_err());
        assert!(first.is_file(), "first photo must be rolled back");
        assert!(first_xmp.is_file(), "first sidecar must be rolled back");
        assert_eq!(count_selected(&folder), 0);

        let _ = std::fs::remove_dir_all(&folder);
    }

    #[test]
    fn restore_never_overwrites_an_existing_sidecar() {
        let folder = temp_dir("restore-xmp-clash");
        let selected = folder.join(SELECTED_FOLDER);
        std::fs::create_dir_all(&selected).unwrap();
        std::fs::write(selected.join("IMG_0001.CR3"), b"staged").unwrap();
        std::fs::write(selected.join("IMG_0001.xmp"), b"<xmp>staged</xmp>").unwrap();
        // Unrelated sidecar already occupying the original stem in `folder`.
        std::fs::write(folder.join("IMG_0001.xmp"), b"<xmp>existing</xmp>").unwrap();

        let restored = restore_selected(&folder).expect("restore");
        assert_eq!(restored, 1);
        assert_eq!(
            std::fs::read(folder.join("IMG_0001.xmp")).unwrap(),
            b"<xmp>existing</xmp>"
        );
        assert!(folder.join("IMG_0001 (2).CR3").is_file());
        assert_eq!(
            std::fs::read(folder.join("IMG_0001 (2).xmp")).unwrap(),
            b"<xmp>staged</xmp>"
        );

        let _ = std::fs::remove_dir_all(&folder);
    }
}



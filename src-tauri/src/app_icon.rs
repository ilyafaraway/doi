//! doi fork: a custom app icon. The chosen PNG or JPEG is copied into the
//! app data folder as `app-icon.<ext>` and set as the Dock icon; it is set
//! again on every launch. Reset removes the file and brings back the icon
//! built into the app. The app bundle itself is never changed, so its
//! signature stays valid; while doi is closed, Finder shows the built-in icon.

use std::path::{Path, PathBuf};

use tauri::{AppHandle, Manager};

use crate::fs::expand_home;

const MAX_ICON_BYTES: u64 = 10 * 1024 * 1024;
const ALLOWED_EXT: [&str; 3] = ["png", "jpg", "jpeg"];
const STEM: &str = "app-icon";

fn data_dir(app: &AppHandle) -> Result<PathBuf, String> {
    let dir = app.path().app_data_dir().map_err(|e| e.to_string())?;
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    Ok(dir)
}

fn saved_icon(dir: &Path) -> Option<PathBuf> {
    ALLOWED_EXT
        .iter()
        .map(|ext| dir.join(format!("{STEM}.{ext}")))
        .find(|path| path.is_file())
}

fn remove_saved(dir: &Path) -> Result<(), String> {
    for ext in ALLOWED_EXT {
        let path = dir.join(format!("{STEM}.{ext}"));
        match std::fs::remove_file(&path) {
            Ok(()) => {}
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
            Err(error) => return Err(error.to_string()),
        }
    }
    Ok(())
}

#[cfg(target_os = "macos")]
fn set_dock_icon(app: &AppHandle, path: Option<PathBuf>) {
    let _ = app.run_on_main_thread(move || {
        use objc2::{AllocAnyThread, MainThreadMarker};
        use objc2_app_kit::{NSApplication, NSImage};
        use objc2_foundation::NSString;
        let Some(mtm) = MainThreadMarker::new() else {
            return;
        };
        let ns_app = NSApplication::sharedApplication(mtm);
        let image = path.and_then(|path| {
            let file = NSString::from_str(&path.to_string_lossy());
            NSImage::initWithContentsOfFile(NSImage::alloc(), &file)
        });
        // None restores the icon from the app bundle.
        unsafe { ns_app.setApplicationIconImage(image.as_deref()) };
    });
}

#[cfg(not(target_os = "macos"))]
fn set_dock_icon(_app: &AppHandle, _path: Option<PathBuf>) {}

/// Puts the saved icon back on launch.
pub fn apply_saved(app: &AppHandle) {
    if let Ok(dir) = data_dir(app) {
        if let Some(path) = saved_icon(&dir) {
            set_dock_icon(app, Some(path));
        }
    }
}

/// The custom icon's file, if one is set.
#[tauri::command]
pub fn app_icon_get(app: AppHandle) -> Result<Option<String>, String> {
    let dir = data_dir(&app)?;
    Ok(saved_icon(&dir).map(|path| path.to_string_lossy().into_owned()))
}

#[tauri::command]
pub async fn app_icon_set(app: AppHandle, source_path: String) -> Result<String, String> {
    let source = expand_home(&source_path);
    let meta = std::fs::metadata(&source).map_err(|e| format!("{}: {e}", source.display()))?;
    if !meta.is_file() {
        return Err("Not a file".into());
    }
    if meta.len() > MAX_ICON_BYTES {
        return Err("The image is too large (maximum 10 MB).".into());
    }
    let ext = source
        .extension()
        .and_then(|ext| ext.to_str())
        .map(|ext| ext.to_ascii_lowercase())
        .filter(|ext| ALLOWED_EXT.contains(&ext.as_str()))
        .ok_or("Choose a PNG or JPEG image.")?;
    let dir = data_dir(&app)?;
    let temp = dir.join(format!(".{STEM}-upload"));
    std::fs::copy(&source, &temp).map_err(|e| format!("{}: {e}", temp.display()))?;
    remove_saved(&dir)?;
    let dest = dir.join(format!("{STEM}.{ext}"));
    std::fs::rename(&temp, &dest).map_err(|e| format!("{}: {e}", dest.display()))?;
    set_dock_icon(&app, Some(dest.clone()));
    Ok(dest.to_string_lossy().into_owned())
}

#[tauri::command]
pub fn app_icon_reset(app: AppHandle) -> Result<(), String> {
    let dir = data_dir(&app)?;
    remove_saved(&dir)?;
    set_dock_icon(&app, None);
    Ok(())
}

//! doi fork: load the interface from a folder on disk instead of the copy
//! built into the app, so an interface-only change ships with a quick
//! `vite build` and View → Reload instead of a full app build.
//!
//! The folder is `~/Library/Application Support/<identifier>/ui-override`.
//! It is used only when it holds an `index.html`; any file it lacks falls
//! back to the built-in copy. `scripts/doi-ui-update.sh` fills it, and the
//! full-build scripts empty it so a new app never runs an older interface.
//! Setting `DOI_NO_UI_OVERRIDE=1` ignores the folder.

use std::borrow::Cow;
use std::path::{Component, Path, PathBuf};

use tauri::utils::assets::{AssetKey, AssetsIter, CspHash};
use tauri::{Assets, Runtime};

pub const DIR_NAME: &str = "ui-override";

/// The override folder for this app's identifier, when it is usable.
pub fn override_dir(identifier: &str) -> Option<PathBuf> {
    if cfg!(debug_assertions) || std::env::var_os("DOI_NO_UI_OVERRIDE").is_some() {
        return None;
    }
    let home = std::env::var_os("HOME")?;
    let dir = PathBuf::from(home)
        .join("Library/Application Support")
        .join(identifier)
        .join(DIR_NAME);
    dir.join("index.html").is_file().then_some(dir)
}

/// The built-in assets, with files from the override folder taking priority.
pub struct OverrideAssets<R: Runtime> {
    dir: PathBuf,
    inner: Box<dyn Assets<R>>,
}

impl<R: Runtime> OverrideAssets<R> {
    pub fn new(dir: PathBuf, inner: Box<dyn Assets<R>>) -> Self {
        Self { dir, inner }
    }

    fn file_for(&self, key: &AssetKey) -> Option<PathBuf> {
        let relative = Path::new(key.as_ref().trim_start_matches('/'));
        // Only plain names inside the folder; never `..` or absolute paths.
        if relative
            .components()
            .any(|part| !matches!(part, Component::Normal(_)))
        {
            return None;
        }
        Some(self.dir.join(relative))
    }
}

impl<R: Runtime> Assets<R> for OverrideAssets<R> {
    fn setup(&self, app: &tauri::App<R>) {
        self.inner.setup(app);
    }

    fn get(&self, key: &AssetKey) -> Option<Cow<'_, [u8]>> {
        if let Some(path) = self.file_for(key) {
            if let Ok(bytes) = std::fs::read(&path) {
                return Some(Cow::Owned(bytes));
            }
        }
        self.inner.get(key)
    }

    fn iter(&self) -> Box<AssetsIter<'_>> {
        self.inner.iter()
    }

    fn csp_hashes(&self, html_path: &AssetKey) -> Box<dyn Iterator<Item = CspHash<'_>> + '_> {
        self.inner.csp_hashes(html_path)
    }
}

/// Stands in for the built-in assets for the moment they are swapped out.
pub struct NoAssets;

impl<R: Runtime> Assets<R> for NoAssets {
    fn get(&self, _key: &AssetKey) -> Option<Cow<'_, [u8]>> {
        None
    }

    fn iter(&self) -> Box<AssetsIter<'_>> {
        Box::new(std::iter::empty())
    }

    fn csp_hashes(&self, _html_path: &AssetKey) -> Box<dyn Iterator<Item = CspHash<'_>> + '_> {
        Box::new(std::iter::empty())
    }
}

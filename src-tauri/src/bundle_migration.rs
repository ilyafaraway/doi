//! doi fork: the bundle identifier moved from `com.monocode.desktop` to
//! `com.doi.desktop`. macOS keys app data, cache and web storage folders by
//! that identifier, so on the first launch under the new one copy the old
//! folders across. The old folders stay put as a backup.

use std::path::{Path, PathBuf};

const OLD_ID: &str = "com.monocode.desktop";
const NEW_ID: &str = "com.doi.desktop";

/// Runs before any window or data store opens, so nothing has written to the
/// new folders yet. Each folder copies only if the new one does not exist.
pub fn migrate() {
    let Some(home) = std::env::var_os("HOME").map(PathBuf::from) else {
        return;
    };
    let library = home.join("Library");
    for parent in ["Application Support", "WebKit", "Caches"] {
        let dir = library.join(parent);
        copy_if_missing(&dir.join(OLD_ID), &dir.join(NEW_ID));
    }
}

fn copy_if_missing(from: &Path, to: &Path) {
    if !from.is_dir() || to.exists() {
        return;
    }
    // ditto keeps permissions (Linear token is 0600) and extended attributes.
    // Copy into a temp name first so a half-finished copy is never mistaken
    // for a finished one on the next launch.
    let staging = to.with_file_name(format!("{NEW_ID}.migrating"));
    let _ = std::fs::remove_dir_all(&staging);
    let copied = std::process::Command::new("/usr/bin/ditto")
        .arg(from)
        .arg(&staging)
        .status()
        .is_ok_and(|status| status.success());
    if copied {
        let _ = std::fs::rename(&staging, to);
    } else {
        eprintln!("doi: could not copy {} to {}", from.display(), to.display());
        let _ = std::fs::remove_dir_all(&staging);
    }
}

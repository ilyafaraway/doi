//! doi fork: Inbox integration secrets (Linear, GitLab, Jira, Azure DevOps)
//! live in the OS keychain, the same way `provider_router.rs` keeps router API
//! keys. Non-secret settings (URLs, emails) stay in the JSON files in the app
//! data dir.
//!
//! Older builds stored the secrets as plain files (`linear-token`) or as a
//! `token` field inside `*-config.json`. The first read moves such a secret
//! into the keychain, reads it back to verify, and only then removes it from
//! the file. If the keychain write fails the file is kept and still used, so a
//! token is never lost.
//!
//! Secrets are never logged and never appear in error messages.

use std::collections::HashMap;
use std::path::Path;
use std::sync::{LazyLock, Mutex};

use serde_json::Value;
use tauri::AppHandle;

#[cfg(not(test))]
const SERVICE: &str = "com.doi.desktop.integrations";

pub(crate) const LINEAR: &str = "linear";
pub(crate) const GITLAB: &str = "gitlab";
pub(crate) const JIRA: &str = "jira";
pub(crate) const AZURE_DEVOPS: &str = "azure-devops";

/// Inbox polls often; reading the keychain once per launch avoids repeated
/// securityd round-trips and access prompts after an app update.
static CACHE: LazyLock<Mutex<HashMap<String, Option<String>>>> =
    LazyLock::new(|| Mutex::new(HashMap::new()));

#[cfg(test)]
static TEST_STORE: LazyLock<Mutex<HashMap<String, String>>> =
    LazyLock::new(|| Mutex::new(HashMap::new()));

#[cfg(test)]
thread_local! {
    static TEST_FAIL_WRITES: std::cell::Cell<bool> = const { std::cell::Cell::new(false) };
}

fn label(name: &str) -> &'static str {
    match name {
        LINEAR => "Linear",
        GITLAB => "GitLab",
        JIRA => "Jira",
        AZURE_DEVOPS => "Azure DevOps",
        _ if name.starts_with("mcp:") => "MCP connection",
        _ => "integration",
    }
}

fn cache() -> std::sync::MutexGuard<'static, HashMap<String, Option<String>>> {
    CACHE.lock().unwrap_or_else(|error| error.into_inner())
}

/// Reads a secret. `Ok(None)` when nothing is stored.
pub(crate) fn read(name: &str) -> Result<Option<String>, String> {
    if let Some(cached) = cache().get(name) {
        return Ok(cached.clone());
    }
    let value = backend_read(name)
        .map_err(|_| {
            format!(
                "Could not read the {} token from the system keychain",
                label(name)
            )
        })?
        .map(|value| value.trim().to_string())
        .filter(|value| !value.is_empty());
    cache().insert(name.to_string(), value.clone());
    Ok(value)
}

/// Stores a secret and reads it back; fails unless the keychain returns the
/// same value.
pub(crate) fn write(name: &str, value: &str) -> Result<(), String> {
    let failed = || {
        format!(
            "Could not save the {} token in the system keychain",
            label(name)
        )
    };
    cache().remove(name);
    backend_write(name, value).map_err(|_| failed())?;
    match backend_read(name) {
        Ok(Some(stored)) if stored == value => {
            cache().insert(name.to_string(), Some(value.to_string()));
            Ok(())
        }
        _ => Err(failed()),
    }
}

/// Removes a secret. Missing entries are fine.
pub(crate) fn delete(name: &str) -> Result<(), String> {
    cache().remove(name);
    backend_delete(name).map_err(|_| {
        format!(
            "Could not remove the {} token from the system keychain",
            label(name)
        )
    })?;
    cache().insert(name.to_string(), None);
    Ok(())
}

/// Linear-style legacy file that holds only the token. Returns the token to
/// use: the keychain one normally, or the file one if moving it failed.
pub(crate) fn read_with_legacy_file(name: &str, path: &Path) -> Result<Option<String>, String> {
    let raw = match std::fs::read_to_string(path) {
        Ok(raw) => raw,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return read(name),
        Err(_) => {
            return Err(format!("Could not read the old {} token file", label(name)));
        }
    };
    let token = raw.trim();
    if token.is_empty() {
        let _ = std::fs::remove_file(path);
        return read(name);
    }
    match write(name, token) {
        Ok(()) => {
            if std::fs::remove_file(path).is_err() {
                eprintln!(
                    "doi: {} token moved to the keychain, old file could not be removed",
                    label(name)
                );
            }
        }
        Err(_) => eprintln!(
            "doi: keychain unavailable, keeping the old {} token file",
            label(name)
        ),
    }
    Ok(Some(token.to_string()))
}

/// Settings JSON that may still carry a legacy `token` field. Moves it to the
/// keychain and rewrites the file without it. Returns the legacy token when
/// one was found (whether or not moving it worked), otherwise `None`.
pub(crate) fn take_legacy_json_token(name: &str, path: &Path, raw: &str) -> Option<String> {
    let mut value: Value = serde_json::from_str(raw).ok()?;
    let object = value.as_object_mut()?;
    let token = object
        .get("token")
        .and_then(Value::as_str)
        .map(|token| token.trim().to_string())?;
    if token.is_empty() {
        object.remove("token");
        if let Ok(text) = serde_json::to_string(&value) {
            let _ = write_private_file(path, &text);
        }
        return None;
    }
    if write(name, &token).is_err() {
        eprintln!(
            "doi: keychain unavailable, keeping the {} token in its settings file",
            label(name)
        );
        return Some(token);
    }
    object.remove("token");
    let stripped = serde_json::to_string(&value)
        .ok()
        .and_then(|text| write_private_file(path, &text).ok());
    if stripped.is_none() {
        eprintln!(
            "doi: {} token moved to the keychain, settings file could not be rewritten",
            label(name)
        );
    }
    Some(token)
}

/// Runs the one-time move for every integration at startup, so old plaintext
/// tokens leave the disk even if Inbox is never opened.
pub(crate) fn migrate_on_startup(app: &AppHandle) {
    let app = app.clone();
    std::thread::spawn(move || {
        crate::linear::migrate_legacy_secret(&app);
        crate::gitlab::migrate_legacy_secret(&app);
        crate::jira::migrate_legacy_secret(&app);
        crate::azure_devops::migrate_legacy_secret(&app);
    });
}

pub(crate) fn write_private_file(path: &Path, value: &str) -> std::io::Result<()> {
    #[cfg(unix)]
    {
        use std::io::Write;
        use std::os::unix::fs::OpenOptionsExt;
        let mut file = std::fs::OpenOptions::new()
            .create(true)
            .write(true)
            .truncate(true)
            .mode(0o600)
            .open(path)?;
        file.write_all(value.as_bytes())
    }
    #[cfg(not(unix))]
    {
        std::fs::write(path, value)
    }
}

#[cfg(not(test))]
fn backend_read(name: &str) -> Result<Option<String>, ()> {
    let entry = keyring::Entry::new(SERVICE, name).map_err(|_| ())?;
    match entry.get_password() {
        Ok(value) => Ok(Some(value)),
        Err(keyring::Error::NoEntry) => Ok(None),
        Err(_) => Err(()),
    }
}

#[cfg(not(test))]
fn backend_write(name: &str, value: &str) -> Result<(), ()> {
    keyring::Entry::new(SERVICE, name)
        .and_then(|entry| entry.set_password(value))
        .map_err(|_| ())
}

#[cfg(not(test))]
fn backend_delete(name: &str) -> Result<(), ()> {
    let entry = keyring::Entry::new(SERVICE, name).map_err(|_| ())?;
    match entry.delete_credential() {
        Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
        Err(_) => Err(()),
    }
}

#[cfg(test)]
fn backend_read(name: &str) -> Result<Option<String>, ()> {
    Ok(TEST_STORE
        .lock()
        .unwrap_or_else(|error| error.into_inner())
        .get(name)
        .cloned())
}

#[cfg(test)]
fn backend_write(name: &str, value: &str) -> Result<(), ()> {
    if TEST_FAIL_WRITES.with(|fail| fail.get()) {
        return Err(());
    }
    TEST_STORE
        .lock()
        .unwrap_or_else(|error| error.into_inner())
        .insert(name.to_string(), value.to_string());
    Ok(())
}

#[cfg(test)]
fn backend_delete(name: &str) -> Result<(), ()> {
    TEST_STORE
        .lock()
        .unwrap_or_else(|error| error.into_inner())
        .remove(name);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_dir(tag: &str) -> std::path::PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "doi-integration-secrets-{tag}-{}",
            std::process::id()
        ));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn write_read_delete_round_trip() {
        let name = "test-round-trip";
        assert_eq!(read(name).unwrap(), None);
        write(name, "secret-1").unwrap();
        assert_eq!(read(name).unwrap().as_deref(), Some("secret-1"));
        delete(name).unwrap();
        assert_eq!(read(name).unwrap(), None);
    }

    #[test]
    fn legacy_token_file_moves_to_keychain() {
        let name = "test-legacy-file";
        let dir = temp_dir("file");
        let path = dir.join("linear-token");
        std::fs::write(&path, " lin_api_abc \n").unwrap();
        assert_eq!(
            read_with_legacy_file(name, &path).unwrap().as_deref(),
            Some("lin_api_abc")
        );
        assert!(!path.exists());
        assert_eq!(read(name).unwrap().as_deref(), Some("lin_api_abc"));
        // Later reads come from the keychain.
        assert_eq!(
            read_with_legacy_file(name, &path).unwrap().as_deref(),
            Some("lin_api_abc")
        );
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn legacy_token_file_is_kept_when_keychain_fails() {
        let name = "test-legacy-file-fail";
        let dir = temp_dir("file-fail");
        let path = dir.join("linear-token");
        std::fs::write(&path, "lin_api_keep").unwrap();
        TEST_FAIL_WRITES.with(|fail| fail.set(true));
        let token = read_with_legacy_file(name, &path).unwrap();
        TEST_FAIL_WRITES.with(|fail| fail.set(false));
        assert_eq!(token.as_deref(), Some("lin_api_keep"));
        assert_eq!(std::fs::read_to_string(&path).unwrap(), "lin_api_keep");
        assert_eq!(read(name).unwrap(), None);
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn legacy_json_token_is_stripped_after_move() {
        let name = "test-legacy-json";
        let dir = temp_dir("json");
        let path = dir.join("gitlab-config.json");
        let raw = r#"{"url":"https://gitlab.example.com","token":"glpat-1"}"#;
        std::fs::write(&path, raw).unwrap();
        assert_eq!(
            take_legacy_json_token(name, &path, raw).as_deref(),
            Some("glpat-1")
        );
        let rewritten = std::fs::read_to_string(&path).unwrap();
        assert!(!rewritten.contains("glpat-1"));
        assert!(rewritten.contains("gitlab.example.com"));
        assert_eq!(read(name).unwrap().as_deref(), Some("glpat-1"));
        assert_eq!(take_legacy_json_token(name, &path, &rewritten), None);
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn legacy_json_token_is_kept_when_keychain_fails() {
        let name = "test-legacy-json-fail";
        let dir = temp_dir("json-fail");
        let path = dir.join("jira-config.json");
        let raw = r#"{"site":"https://acme.atlassian.net","email":"a@b.c","token":"keep"}"#;
        std::fs::write(&path, raw).unwrap();
        TEST_FAIL_WRITES.with(|fail| fail.set(true));
        let token = take_legacy_json_token(name, &path, raw);
        TEST_FAIL_WRITES.with(|fail| fail.set(false));
        assert_eq!(token.as_deref(), Some("keep"));
        assert_eq!(std::fs::read_to_string(&path).unwrap(), raw);
        assert_eq!(read(name).unwrap(), None);
        let _ = std::fs::remove_dir_all(dir);
    }
}

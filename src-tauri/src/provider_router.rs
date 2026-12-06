//! API-router profiles for Claude Code and Codex.
//!
//! The base URL is stored in the account directory. The API key is stored in
//! the OS keychain. Subscription logins have no `router.json` and are unchanged.
//!
//! MCP stays per profile because the CLI reads it from the same directory:
//! Claude user/local servers live in `CLAUDE_CONFIG_DIR` (`.claude.json`),
//! Codex user servers live in `CODEX_HOME/config.toml`. Project `.mcp.json` and
//! `.codex/config.toml` are shared by every account in that repo. Router
//! environment variables do not replace those files.

use std::path::Path;
use std::process::Command;

use tauri::AppHandle;

const SERVICE: &str = "com.doi.provider-router";
// doi fork: keys saved before the rename live under the old service name. They
// are read as a fallback and copied to SERVICE, never deleted by migration.
const LEGACY_SERVICE: &str = "com.monocode.provider-router";
const FILE: &str = "router.json";
const MISSING_SECRET: &str = "This router account has no API key in the system keychain. Open Settings → Accounts and save the key again.";

/// Keyed by (service, account) so tests can tell the old service from the new.
#[cfg(test)]
static TEST_SECRETS: std::sync::LazyLock<
    std::sync::Mutex<std::collections::HashMap<(String, String), String>>,
> = std::sync::LazyLock::new(|| std::sync::Mutex::new(std::collections::HashMap::new()));

#[tauri::command(async)]
pub fn provider_account_router_save(
    app: AppHandle,
    provider: String,
    account_id: String,
    base_url: String,
    secret: String,
) -> Result<(), String> {
    let dir = crate::harness::provider_account_path(&app, &provider, &account_id)?;
    std::fs::create_dir_all(&dir).map_err(|error| {
        format!(
            "Could not create the {provider} account directory {}: {error}",
            dir.display()
        )
    })?;
    save_router(&dir, &provider, &account_id, &base_url, &secret)
}

/// Removing an account in Settings removes its key under both names, as it
/// did before the rename; otherwise the old copy would outlive the account.
pub(crate) fn delete_secret(provider: &str, account_id: &str) {
    let account = secret_account(provider, account_id);
    for service in [SERVICE, LEGACY_SERVICE] {
        keychain_delete(service, &account);
    }
}

/// Apply a router profile when `router.json` is present. Returns false for a
/// subscription login, which the caller configures itself.
pub(crate) fn apply_if_present(
    command: &mut Command,
    provider: &str,
    account_id: &str,
    dir: &Path,
) -> Result<bool, String> {
    let Some(base_url) = read_base_url(dir)? else {
        return Ok(false);
    };
    let secret = load_secret(provider, account_id)?;
    match provider {
        "claude" => {
            command
                .env("CLAUDE_CONFIG_DIR", dir)
                .env("CLAUDE_SECURESTORAGE_CONFIG_DIR", dir)
                .env("ANTHROPIC_BASE_URL", &base_url)
                .env("ANTHROPIC_AUTH_TOKEN", &secret)
                .env("ANTHROPIC_API_KEY", &secret)
                .env_remove("CLAUDE_CODE_OAUTH_TOKEN");
        }
        "codex" => {
            write_codex_config(dir, &base_url)?;
            command
                .env("CODEX_HOME", dir)
                .env("OPENAI_API_KEY", &secret)
                .env_remove("CODEX_API_KEY")
                .env_remove("CODEX_ACCESS_TOKEN");
        }
        _ => {
            return Err("Router accounts are only available for Claude Code and Codex".into());
        }
    }
    Ok(true)
}

fn save_router(
    dir: &Path,
    provider: &str,
    account_id: &str,
    base_url: &str,
    secret: &str,
) -> Result<(), String> {
    let base_url = normalize_base_url(base_url)?;
    store_secret(provider, account_id, secret)?;
    let body = serde_json::to_string(&serde_json::json!({ "baseUrl": base_url }))
        .map_err(|error| error.to_string())?;
    let path = dir.join(FILE);
    std::fs::write(&path, body)
        .map_err(|error| format!("Could not save the router profile: {error}"))?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o600));
    }
    if provider == "codex" {
        write_codex_config(dir, &base_url)?;
    }
    Ok(())
}

fn normalize_base_url(raw: &str) -> Result<String, String> {
    let url = raw.trim().trim_end_matches('/');
    if url.len() > 200
        || url
            .chars()
            .any(|c| c.is_whitespace() || c == '"' || c == '\\' || c == '\'')
    {
        return Err("Base URL is empty or not an http(s) address".into());
    }
    let Some(rest) = url
        .strip_prefix("https://")
        .or_else(|| url.strip_prefix("http://"))
    else {
        return Err("Base URL must start with https:// or http://".into());
    };
    if rest.is_empty() || rest.contains('@') || rest.starts_with('/') {
        return Err("Put the API key in the key field, not in the URL".into());
    }
    Ok(url.to_owned())
}

fn read_base_url(dir: &Path) -> Result<Option<String>, String> {
    let path = dir.join(FILE);
    let raw = match std::fs::read_to_string(&path) {
        Ok(raw) => raw,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(error) => return Err(format!("Could not read the router profile: {error}")),
    };
    let value: serde_json::Value =
        serde_json::from_str(&raw).map_err(|_| "Router profile file is invalid".to_string())?;
    let url = value
        .get("baseUrl")
        .and_then(serde_json::Value::as_str)
        .unwrap_or("");
    normalize_base_url(url).map(Some)
}

fn secret_account(provider: &str, id: &str) -> String {
    format!("{provider}:{id}")
}

fn store_secret(provider: &str, id: &str, secret: &str) -> Result<(), String> {
    let secret = secret.trim();
    if secret.is_empty() {
        let _ = load_secret(provider, id)?;
        return Ok(());
    }
    if secret.len() > 2000 || secret.contains('\n') || secret.contains('\r') {
        return Err("API key is empty or too long".into());
    }
    keychain_set(SERVICE, &secret_account(provider, id), secret)
        .map_err(|error| format!("Could not save the API key in the system keychain: {error}"))
}

fn load_secret(provider: &str, id: &str) -> Result<String, String> {
    let account = secret_account(provider, id);
    if let Some(value) = keychain_get(SERVICE, &account)? {
        return Ok(value);
    }
    // doi fork: a key saved before the rename. Copy it under the new name so
    // the next read finds it there; the old entry stays as a backup. A failed
    // copy is harmless because this fallback runs again next time.
    if let Some(value) = keychain_get(LEGACY_SERVICE, &account)? {
        if let Err(error) = keychain_set(SERVICE, &account, &value) {
            eprintln!("doi: could not copy a router key to the new keychain name: {error}");
        }
        return Ok(value);
    }
    Err(MISSING_SECRET.into())
}

/// A blank stored value counts as missing, as it always has.
#[cfg(not(test))]
fn keychain_get(service: &str, account: &str) -> Result<Option<String>, String> {
    let entry = keyring::Entry::new(service, account)
        .map_err(|error| format!("Could not open the system keychain: {error}"))?;
    match entry.get_password() {
        Ok(value) if !value.trim().is_empty() => Ok(Some(value)),
        Ok(_) | Err(keyring::Error::NoEntry) => Ok(None),
        Err(error) => Err(format!(
            "Could not read the API key from the system keychain: {error}"
        )),
    }
}

#[cfg(not(test))]
fn keychain_set(service: &str, account: &str, secret: &str) -> Result<(), String> {
    keyring::Entry::new(service, account)
        .and_then(|entry| entry.set_password(secret))
        .map_err(|error| error.to_string())
}

#[cfg(not(test))]
fn keychain_delete(service: &str, account: &str) {
    if let Ok(entry) = keyring::Entry::new(service, account) {
        let _ = entry.delete_credential();
    }
}

#[cfg(test)]
fn keychain_get(service: &str, account: &str) -> Result<Option<String>, String> {
    Ok(TEST_SECRETS
        .lock()
        .unwrap_or_else(|error| error.into_inner())
        .get(&(service.to_owned(), account.to_owned()))
        .filter(|value| !value.trim().is_empty())
        .cloned())
}

#[cfg(test)]
fn keychain_set(service: &str, account: &str, secret: &str) -> Result<(), String> {
    TEST_SECRETS
        .lock()
        .unwrap_or_else(|error| error.into_inner())
        .insert((service.to_owned(), account.to_owned()), secret.to_owned());
    Ok(())
}

#[cfg(test)]
fn keychain_delete(service: &str, account: &str) {
    TEST_SECRETS
        .lock()
        .unwrap_or_else(|error| error.into_inner())
        .remove(&(service.to_owned(), account.to_owned()));
}

fn merge_codex_router(existing: &str, base_url: &str) -> String {
    let mut kept = String::new();
    let mut skipping = false;
    for line in existing.split_inclusive('\n') {
        let trimmed = line.trim();
        if trimmed.starts_with('[') {
            // doi fork: also replace the block older builds wrote, so a
            // rewrite never leaves the old and new names side by side.
            skipping = trimmed == "[model_providers.doi_router]"
                || trimmed == "[model_providers.monocode_router]";
            if skipping {
                continue;
            }
        }
        if skipping {
            continue;
        }
        let head = trimmed.trim_start();
        if !line.starts_with(char::is_whitespace)
            && !head.starts_with('#')
            && head.starts_with("model_provider")
            && head.contains('=')
        {
            continue;
        }
        kept.push_str(line);
    }
    let block = format!(
        "model_provider = \"doi_router\"\n\n[model_providers.doi_router]\nname = \"Router\"\nbase_url = \"{base_url}\"\nenv_key = \"OPENAI_API_KEY\"\nwire_api = \"responses\"\n\n"
    );
    if kept.trim().is_empty() {
        block
    } else {
        format!("{block}{kept}")
    }
}

fn write_codex_config(dir: &Path, base_url: &str) -> Result<(), String> {
    let path = dir.join("config.toml");
    let existing = std::fs::read_to_string(&path).unwrap_or_default();
    let next = merge_codex_router(&existing, base_url);
    std::fs::write(&path, next)
        .map_err(|error| format!("Could not write the Codex router config: {error}"))?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o600));
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::HashMap;

    struct TempDir(std::path::PathBuf);
    impl TempDir {
        fn new() -> Self {
            let path =
                std::env::temp_dir().join(format!("doi-router-{}", uuid::Uuid::new_v4()));
            std::fs::create_dir_all(&path).unwrap();
            Self(path)
        }
        fn path(&self) -> &Path {
            &self.0
        }
    }
    impl Drop for TempDir {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    #[test]
    fn router_env_uses_the_keychain_value_and_keeps_mcp_config() {
        let dir = TempDir::new();
        std::fs::write(
            dir.path().join("config.toml"),
            "[mcp_servers.linear]\ncommand = \"linear\"\n",
        )
        .unwrap();
        save_router(
            dir.path(),
            "codex",
            "account-work",
            "https://router.example/v1/",
            "super-secret-value",
        )
        .unwrap();
        let stored = std::fs::read_to_string(dir.path().join("router.json")).unwrap();
        assert!(!stored.contains("super-secret-value"));
        let config = std::fs::read_to_string(dir.path().join("config.toml")).unwrap();
        assert!(config.contains("[mcp_servers.linear]"));
        assert!(config.contains("command = \"linear\""));
        assert!(config.contains("base_url = \"https://router.example/v1\""));
        assert!(!config.contains("super-secret-value"));

        let mut command = Command::new("codex");
        command
            .env("OPENAI_API_KEY", "parent")
            .env("CODEX_API_KEY", "parent");
        assert!(apply_if_present(&mut command, "codex", "account-work", dir.path()).unwrap());
        let env: HashMap<_, _> = command.get_envs().collect();
        assert_eq!(
            env[std::ffi::OsStr::new("OPENAI_API_KEY")],
            Some(std::ffi::OsStr::new("super-secret-value"))
        );
        assert_eq!(env[std::ffi::OsStr::new("CODEX_API_KEY")], None);
        assert_eq!(
            env[std::ffi::OsStr::new("CODEX_HOME")],
            Some(dir.path().as_os_str())
        );
    }

    #[test]
    fn claude_router_sets_the_base_url_and_strips_oauth() {
        let dir = TempDir::new();
        save_router(
            dir.path(),
            "claude",
            "account-router",
            "http://127.0.0.1:4000",
            "router-token",
        )
        .unwrap();
        let mut command = Command::new("claude");
        command
            .env("ANTHROPIC_API_KEY", "parent")
            .env("CLAUDE_CODE_OAUTH_TOKEN", "parent");
        assert!(apply_if_present(&mut command, "claude", "account-router", dir.path()).unwrap());
        let env: HashMap<_, _> = command.get_envs().collect();
        assert_eq!(
            env[std::ffi::OsStr::new("ANTHROPIC_BASE_URL")],
            Some(std::ffi::OsStr::new("http://127.0.0.1:4000"))
        );
        assert_eq!(
            env[std::ffi::OsStr::new("ANTHROPIC_AUTH_TOKEN")],
            Some(std::ffi::OsStr::new("router-token"))
        );
        assert_eq!(env[std::ffi::OsStr::new("CLAUDE_CODE_OAUTH_TOKEN")], None);
        assert_eq!(
            env[std::ffi::OsStr::new("CLAUDE_CONFIG_DIR")],
            Some(dir.path().as_os_str())
        );
    }

    #[test]
    fn a_subscription_profile_is_not_a_router() {
        let dir = TempDir::new();
        let mut command = Command::new("claude");
        assert!(!apply_if_present(&mut command, "claude", "account-login", dir.path()).unwrap());
    }

    fn stored(service: &str, account: &str) -> Option<String> {
        TEST_SECRETS
            .lock()
            .unwrap()
            .get(&(service.to_owned(), account.to_owned()))
            .cloned()
    }

    #[test]
    fn a_key_under_the_new_service_is_used_directly() {
        keychain_set(SERVICE, "claude:account-new-only", "new-key").unwrap();
        keychain_set(LEGACY_SERVICE, "claude:account-new-only", "stale-key").unwrap();
        assert_eq!(load_secret("claude", "account-new-only").unwrap(), "new-key");
        assert_eq!(
            stored(LEGACY_SERVICE, "claude:account-new-only").as_deref(),
            Some("stale-key")
        );
    }

    #[test]
    fn a_key_saved_before_the_rename_is_read_and_copied_to_the_new_service() {
        let account = "codex:account-legacy";
        keychain_set(LEGACY_SERVICE, account, "legacy-key").unwrap();
        assert_eq!(stored(SERVICE, account), None);

        assert_eq!(load_secret("codex", "account-legacy").unwrap(), "legacy-key");

        assert_eq!(stored(SERVICE, account).as_deref(), Some("legacy-key"));
        assert_eq!(stored(LEGACY_SERVICE, account).as_deref(), Some("legacy-key"));
        // A router session launched from an old profile gets the old key.
        let dir = TempDir::new();
        std::fs::write(
            dir.path().join(FILE),
            r#"{"baseUrl":"https://router.example"}"#,
        )
        .unwrap();
        let mut command = Command::new("codex");
        assert!(apply_if_present(&mut command, "codex", "account-legacy", dir.path()).unwrap());
        let env: HashMap<_, _> = command.get_envs().collect();
        assert_eq!(
            env[std::ffi::OsStr::new("OPENAI_API_KEY")],
            Some(std::ffi::OsStr::new("legacy-key"))
        );
        // Saving with an empty key field keeps the existing (legacy) key.
        save_router(dir.path(), "codex", "account-legacy", "https://router.example", "").unwrap();
    }

    #[test]
    fn a_missing_key_is_still_reported_and_removal_clears_both_names() {
        assert!(load_secret("claude", "account-none")
            .unwrap_err()
            .contains("no API key"));
        keychain_set(SERVICE, "claude:account-gone", "a").unwrap();
        keychain_set(LEGACY_SERVICE, "claude:account-gone", "b").unwrap();
        delete_secret("claude", "account-gone");
        assert_eq!(stored(SERVICE, "claude:account-gone"), None);
        assert_eq!(stored(LEGACY_SERVICE, "claude:account-gone"), None);
    }

    #[test]
    fn rewriting_an_old_codex_config_replaces_the_monocode_router_block() {
        let old = "model_provider = \"monocode_router\"\n\n[model_providers.monocode_router]\nname = \"Router\"\nbase_url = \"https://old.example\"\nenv_key = \"OPENAI_API_KEY\"\nwire_api = \"responses\"\n\n[mcp_servers.linear]\ncommand = \"linear\"\n";
        let next = merge_codex_router(old, "https://new.example");
        assert!(!next.contains("monocode_router"));
        assert!(!next.contains("old.example"));
        assert_eq!(next.matches("model_provider =").count(), 1);
        assert!(next.starts_with("model_provider = \"doi_router\"\n"));
        assert_eq!(next.matches("[model_providers.doi_router]").count(), 1);
        assert!(next.contains("base_url = \"https://new.example\""));
        assert!(next.contains("[mcp_servers.linear]\ncommand = \"linear\"\n"));
        // Rewriting again stays stable: one block, one active provider.
        let again = merge_codex_router(&next, "https://new.example");
        assert_eq!(again, next);
    }

    #[test]
    fn rejects_a_key_hidden_in_the_url() {
        let dir = TempDir::new();
        let error = save_router(
            dir.path(),
            "claude",
            "account-router",
            "https://user:secret@router.example",
            "token",
        )
        .unwrap_err();
        assert!(error.contains("key field"));
    }
}

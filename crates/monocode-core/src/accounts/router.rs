//! Router profiles: a base URL in the account directory and the API key in
//! the OS keychain. User MCP config in that directory is left untouched.
//!
//! Claude reads user and local MCP servers from `CLAUDE_CONFIG_DIR`
//! (`.claude.json`). Codex reads them from `CODEX_HOME/config.toml`. Project
//! files (`.mcp.json`, `.codex/config.toml` in the repo) are shared. Setting
//! the router URL does not replace those files, so a connector such as Linear
//! saved inside a profile stays with that profile.

use super::Kind;
use std::path::Path;
use std::process::Command;

#[cfg(not(test))]
const SERVICE: &str = "com.monocode.provider-router";
const FILE: &str = "router.json";

#[cfg(test)]
static TEST_SECRETS: std::sync::LazyLock<
    std::sync::Mutex<std::collections::HashMap<String, String>>,
> = std::sync::LazyLock::new(|| std::sync::Mutex::new(std::collections::HashMap::new()));

pub(super) fn normalize_base_url(raw: &str) -> Result<String, String> {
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

pub(super) fn read_base_url(dir: &Path) -> Result<Option<String>, String> {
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

/// When `router.json` is present, point the CLI at that URL and key.
/// Returns false for a normal subscription profile.
pub(super) fn apply_if_present(
    command: &mut Command,
    kind: Kind,
    id: &str,
    dir: &Path,
) -> Result<bool, String> {
    let Some(base_url) = read_base_url(dir)? else {
        return Ok(false);
    };
    let secret = load_secret(kind.id(), id)?;
    match kind {
        Kind::Claude => {
            command
                .env("CLAUDE_CONFIG_DIR", dir)
                .env("CLAUDE_SECURESTORAGE_CONFIG_DIR", dir)
                .env("ANTHROPIC_BASE_URL", &base_url)
                .env("ANTHROPIC_AUTH_TOKEN", &secret)
                .env("ANTHROPIC_API_KEY", &secret)
                .env_remove("CLAUDE_CODE_OAUTH_TOKEN");
        }
        Kind::Codex => {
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

pub(super) fn delete_secret(kind: Kind, id: &str) {
    #[cfg(test)]
    {
        let _ = TEST_SECRETS
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .remove(&secret_account(kind.id(), id));
    }
    #[cfg(not(test))]
    {
        if let Ok(entry) = keyring::Entry::new(SERVICE, &secret_account(kind.id(), id)) {
            let _ = entry.delete_credential();
        }
    }
}

#[cfg(test)]
pub(super) fn save_for_test(
    dir: &Path,
    kind: Kind,
    id: &str,
    base_url: &str,
    secret: &str,
) -> Result<(), String> {
    let base_url = normalize_base_url(base_url)?;
    if secret.trim().is_empty()
        || secret.len() > 2000
        || secret.chars().any(|c| c == '\n' || c == '\r')
    {
        return Err("API key is empty".into());
    }
    std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    let body = format!(
        "{{\"baseUrl\":{}}}\n",
        serde_json::to_string(&base_url).unwrap_or_default()
    );
    std::fs::write(dir.join(FILE), body).map_err(|e| e.to_string())?;
    TEST_SECRETS
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .insert(secret_account(kind.id(), id), secret.trim().to_owned());
    if kind == Kind::Codex {
        write_codex_config(dir, &base_url)?;
    }
    Ok(())
}

fn secret_account(provider: &str, id: &str) -> String {
    format!("{provider}:{id}")
}

fn load_secret(provider: &str, id: &str) -> Result<String, String> {
    #[cfg(test)]
    {
        return TEST_SECRETS
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .get(&secret_account(provider, id))
            .cloned()
            .filter(|value| !value.is_empty())
            .ok_or_else(|| {
                "This router account has no API key in the system keychain. Open Settings → Accounts and save the key again.".into()
            });
    }
    #[cfg(not(test))]
    {
        let entry = keyring::Entry::new(SERVICE, &secret_account(provider, id))
            .map_err(|e| format!("Could not open the system keychain: {e}"))?;
        match entry.get_password() {
            Ok(value) if !value.trim().is_empty() => Ok(value),
            Ok(_) | Err(keyring::Error::NoEntry) => Err(
                "This router account has no API key in the system keychain. Open Settings → Accounts and save the key again."
                    .into(),
            ),
            Err(error) => Err(format!(
                "Could not read the API key from the system keychain: {error}"
            )),
        }
    }
}

pub(super) fn merge_codex_router(existing: &str, base_url: &str) -> String {
    let mut kept = String::new();
    let mut skipping = false;
    for line in existing.split_inclusive('\n') {
        let trimmed = line.trim();
        if trimmed.starts_with('[') {
            skipping = trimmed == "[model_providers.monocode_router]";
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
        "model_provider = \"monocode_router\"\n\n[model_providers.monocode_router]\nname = \"Router\"\nbase_url = \"{base_url}\"\nenv_key = \"OPENAI_API_KEY\"\nwire_api = \"responses\"\n\n"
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
        .map_err(|e| format!("Could not write the Codex router config: {e}"))?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o600));
    }
    Ok(())
}

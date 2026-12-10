//! doi fork: per-project MCP access.
//!
//! doi keeps its own list of MCP connections (the "vault"). Names and labels
//! live in `mcp-vault.json` in the app data folder; each server's full config,
//! which often carries tokens, lives in the system keychain.
//!
//! Every connection belongs to one profile (a job: "fanta", "sk", "im").
//! The UI works out the project's profile and passes it with the spawn; only
//! that profile's connections are loaded. Claude Code then runs with `--strict-mcp-config` and only those
//! servers; Codex gets every server from its own config switched off and only
//! the granted ones added. Other harnesses are not isolated.

use std::path::{Path, PathBuf};
use std::process::Command;

use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};
use tauri::{AppHandle, Manager};

const FILE: &str = "mcp-vault.json";

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct VaultEntry {
    pub id: String,
    pub name: String,
    pub transport: String,
    /// The profile this connection belongs to. Without one it is never used.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub profile_id: Option<String>,
    /// Where it was imported from, for display only.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub source: Option<String>,
}

#[derive(Default, Serialize, Deserialize)]
struct VaultFile {
    #[serde(default)]
    entries: Vec<VaultEntry>,
}

/// What the UI allows for one spawn.
#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct McpAccess {
    /// The project's profile. None: no connections at all.
    #[serde(default)]
    pub profile_id: Option<String>,
    /// Profile connections this project opted out of.
    #[serde(default)]
    pub excluded_ids: Vec<String>,
    /// Let Claude Code load the claude.ai connectors of its account.
    #[serde(default)]
    pub claude_ai: bool,
    /// doi fork: the Yab space this session's browser is locked to; adds a
    /// `yab` server that runs `doi yab-mcp <space>` (see `yab_mcp.rs`).
    #[serde(default)]
    pub yab_space: Option<String>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct VaultCandidate {
    provider: String,
    /// Account profile id for servers stored in a doi account folder.
    #[serde(skip_serializing_if = "Option::is_none")]
    account_id: Option<String>,
    scope: String,
    path: String,
    name: String,
    transport: String,
    /// Already in the vault under this name.
    imported: bool,
}

// ---------------------------------------------------------------- storage

fn vault_path(app: &AppHandle) -> Result<PathBuf, String> {
    let dir = app.path().app_data_dir().map_err(|e| e.to_string())?;
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    Ok(dir.join(FILE))
}

fn read_vault_at(path: &Path) -> Result<VaultFile, String> {
    match std::fs::read_to_string(path) {
        Ok(raw) => serde_json::from_str(&raw)
            .map_err(|e| format!("The MCP connection list is damaged ({e})")),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(VaultFile::default()),
        Err(e) => Err(e.to_string()),
    }
}

fn write_vault_at(path: &Path, vault: &VaultFile) -> Result<(), String> {
    let body = serde_json::to_string_pretty(vault).map_err(|e| e.to_string())?;
    crate::integration_secrets::write_private_file(path, &body).map_err(|e| e.to_string())
}

fn secret_name(id: &str) -> String {
    format!("mcp:{id}")
}

fn valid_name(name: &str) -> bool {
    !name.is_empty()
        && name.len() <= 64
        && name
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
}

fn transport_of(config: &Value) -> String {
    config
        .get("type")
        .and_then(Value::as_str)
        .map(str::to_owned)
        .unwrap_or_else(|| {
            if config.get("url").is_some() {
                "http".into()
            } else {
                "stdio".into()
            }
        })
}

fn store_entry(
    app: &AppHandle,
    name: String,
    config: Value,
    profile_id: String,
    source: Option<String>,
) -> Result<VaultEntry, String> {
    if !valid_name(&name) {
        return Err("Connection name must use letters, numbers, hyphens, or underscores".into());
    }
    let path = vault_path(app)?;
    let mut vault = read_vault_at(&path)?;
    if profile_id.is_empty() {
        return Err("Pick a profile for the connection".into());
    }
    if vault
        .entries
        .iter()
        .any(|entry| entry.name == name && entry.profile_id.as_deref() == Some(&profile_id))
    {
        return Err(format!(
            "This profile already has a connection named “{name}”. Pick another name."
        ));
    }
    let entry = VaultEntry {
        id: uuid::Uuid::new_v4().to_string(),
        name,
        transport: transport_of(&config),
        profile_id: Some(profile_id),
        source,
    };
    let body = serde_json::to_string(&config).map_err(|e| e.to_string())?;
    crate::integration_secrets::write(&secret_name(&entry.id), &body)?;
    vault.entries.push(entry.clone());
    if let Err(error) = write_vault_at(&path, &vault) {
        let _ = crate::integration_secrets::delete(&secret_name(&entry.id));
        return Err(error);
    }
    Ok(entry)
}

#[tauri::command(async)]
pub fn mcp_vault_list(app: AppHandle) -> Result<Vec<VaultEntry>, String> {
    Ok(read_vault_at(&vault_path(&app)?)?.entries)
}

/// Add a server from pasted JSON: either `{"command": …}` / `{"url": …}`
/// with a name, or a whole `{"mcpServers": {"name": {…}}}` block.
#[tauri::command(async)]
pub fn mcp_vault_add(
    app: AppHandle,
    name: String,
    config: String,
    profile_id: String,
) -> Result<VaultEntry, String> {
    let (name, server) = crate::mcp::server_from_json("claude", &name, &config)?;
    store_entry(&app, name, server, profile_id, Some("Added in doi".into()))
}

#[tauri::command(async)]
pub fn mcp_vault_set_profile(
    app: AppHandle,
    id: String,
    profile_id: String,
) -> Result<(), String> {
    let path = vault_path(&app)?;
    let mut vault = read_vault_at(&path)?;
    let entry = vault
        .entries
        .iter_mut()
        .find(|entry| entry.id == id)
        .ok_or("Connection not found")?;
    entry.profile_id = Some(profile_id).filter(|id| !id.is_empty());
    write_vault_at(&path, &vault)
}

#[tauri::command(async)]
pub fn mcp_vault_remove(app: AppHandle, id: String) -> Result<(), String> {
    let path = vault_path(&app)?;
    let mut vault = read_vault_at(&path)?;
    vault.entries.retain(|entry| entry.id != id);
    write_vault_at(&path, &vault)?;
    crate::integration_secrets::delete(&secret_name(&id))
}

// ---------------------------------------------------------------- import

fn account_dirs(app: &AppHandle, provider: &str) -> Vec<(String, PathBuf)> {
    let Ok(root) = app.path().app_data_dir() else {
        return Vec::new();
    };
    let Ok(read) = std::fs::read_dir(root.join("provider-accounts").join(provider)) else {
        return Vec::new();
    };
    let mut dirs: Vec<(String, PathBuf)> = read
        .flatten()
        .filter(|entry| entry.path().is_dir())
        .map(|entry| (entry.file_name().to_string_lossy().into_owned(), entry.path()))
        .collect();
    dirs.sort();
    dirs
}

fn json_servers(path: &Path, pointer: &[&str]) -> Vec<(String, Value)> {
    let Some(mut value) = crate::mcp::read_json(path) else {
        return Vec::new();
    };
    for key in pointer {
        match value.get(*key) {
            Some(next) => value = next.clone(),
            None => return Vec::new(),
        }
    }
    value
        .as_object()
        .map(|servers| {
            servers
                .iter()
                .filter(|(_, config)| config.is_object())
                .map(|(name, config)| (name.clone(), config.clone()))
                .collect()
        })
        .unwrap_or_default()
}

fn toml_servers(path: &Path) -> Vec<(String, Value)> {
    let Some(raw) = std::fs::read_to_string(path).ok() else {
        return Vec::new();
    };
    let Ok(config) = toml::from_str::<toml::Value>(&raw) else {
        return Vec::new();
    };
    let Some(servers) = config.get("mcp_servers").and_then(toml::Value::as_table) else {
        return Vec::new();
    };
    servers
        .iter()
        .filter_map(|(name, entry)| Some((name.clone(), codex_to_standard(entry)?)))
        .collect()
}

/// Codex `[mcp_servers.x]` → the `mcpServers` JSON shape Claude Code uses.
fn codex_to_standard(entry: &toml::Value) -> Option<Value> {
    let table = entry.as_table()?;
    let json: Value = serde_json::to_value(table).ok()?;
    let mut out = Map::new();
    if let Some(command) = json.get("command") {
        out.insert("command".into(), command.clone());
        if let Some(args) = json.get("args") {
            out.insert("args".into(), args.clone());
        }
        if let Some(env) = json.get("env") {
            out.insert("env".into(), env.clone());
        }
        if let Some(cwd) = json.get("cwd") {
            out.insert("cwd".into(), cwd.clone());
        }
    } else if let Some(url) = json.get("url") {
        out.insert("type".into(), Value::String("http".into()));
        out.insert("url".into(), url.clone());
        if let Some(headers) = json.get("http_headers") {
            out.insert("headers".into(), headers.clone());
        }
    } else {
        return None;
    }
    Some(Value::Object(out))
}

fn home_dir() -> Option<PathBuf> {
    crate::dirs_home().map(PathBuf::from)
}

/// Every server doi can import, with its full config. Only used inside this
/// module: the UI gets the list without configs.
fn collect_candidates(app: &AppHandle, cwd: &str) -> Vec<(VaultCandidate, Value)> {
    let mut out = Vec::new();
    let Some(home) = home_dir() else {
        return out;
    };
    let mut push = |provider: &str,
                    account_id: Option<String>,
                    scope: &str,
                    path: &Path,
                    servers: Vec<(String, Value)>| {
        for (name, config) in servers {
            out.push((
                VaultCandidate {
                    provider: provider.into(),
                    account_id: account_id.clone(),
                    scope: scope.into(),
                    path: path.to_string_lossy().into_owned(),
                    transport: transport_of(&config),
                    name,
                    imported: false,
                },
                config,
            ));
        }
    };
    let project = crate::fs::expand_home(cwd);
    let project_key = project.to_string_lossy().into_owned();

    let claude = home.join(".claude.json");
    push("claude", None, "user", &claude, json_servers(&claude, &["mcpServers"]));
    push(
        "claude",
        None,
        "local",
        &claude,
        json_servers(&claude, &["projects", &project_key, "mcpServers"]),
    );
    for (id, dir) in account_dirs(app, "claude") {
        let file = dir.join(".claude.json");
        push("claude", Some(id.clone()), "user", &file, json_servers(&file, &["mcpServers"]));
        push(
            "claude",
            Some(id),
            "local",
            &file,
            json_servers(&file, &["projects", &project_key, "mcpServers"]),
        );
    }
    let codex_home = std::env::var_os("CODEX_HOME")
        .map(PathBuf::from)
        .unwrap_or_else(|| home.join(".codex"));
    let codex = codex_home.join("config.toml");
    push("codex", None, "user", &codex, toml_servers(&codex));
    for (id, dir) in account_dirs(app, "codex") {
        let file = dir.join("config.toml");
        push("codex", Some(id), "user", &file, toml_servers(&file));
    }
    let cursor = home.join(".cursor/mcp.json");
    push("cursor", None, "user", &cursor, json_servers(&cursor, &["mcpServers"]));
    if project.is_dir() {
        for directory in project.ancestors() {
            if directory == home {
                break;
            }
            let file = directory.join(".mcp.json");
            push("claude", None, "project", &file, json_servers(&file, &["mcpServers"]));
            let file = directory.join(".cursor/mcp.json");
            push("cursor", None, "project", &file, json_servers(&file, &["mcpServers"]));
            if directory.join(".git").exists() {
                break;
            }
        }
    }
    out
}

#[tauri::command(async)]
pub fn mcp_vault_candidates(app: AppHandle, cwd: String) -> Result<Vec<VaultCandidate>, String> {
    let names: Vec<String> = read_vault_at(&vault_path(&app)?)?
        .entries
        .into_iter()
        .map(|entry| entry.name)
        .collect();
    Ok(collect_candidates(&app, &cwd)
        .into_iter()
        .map(|(mut candidate, _)| {
            candidate.imported = names.contains(&candidate.name);
            candidate
        })
        .collect())
}

#[tauri::command(async)]
#[allow(clippy::too_many_arguments)]
pub fn mcp_vault_import(
    app: AppHandle,
    cwd: String,
    provider: String,
    account_id: Option<String>,
    scope: String,
    path: String,
    name: String,
    as_name: Option<String>,
    profile_id: String,
) -> Result<VaultEntry, String> {
    let (candidate, config) = collect_candidates(&app, &cwd)
        .into_iter()
        .find(|(candidate, _)| {
            candidate.provider == provider
                && candidate.account_id == account_id
                && candidate.scope == scope
                && candidate.path == path
                && candidate.name == name
        })
        .ok_or("That server is no longer in its config file. Refresh and try again.")?;
    let source = format!(
        "{} · {}{}",
        match candidate.provider.as_str() {
            "claude" => "Claude Code",
            "codex" => "Codex",
            "cursor" => "Cursor",
            other => other,
        },
        candidate.scope,
        candidate
            .account_id
            .as_deref()
            .map(|id| format!(" · account {id}"))
            .unwrap_or_default()
    );
    let name = as_name
        .map(|name| name.trim().to_owned())
        .filter(|name| !name.is_empty())
        .unwrap_or(candidate.name);
    store_entry(&app, name, config, profile_id, Some(source))
}

// ---------------------------------------------------------------- spawn

/// The profile's connections minus the project's opt-outs, with configs.
fn granted_servers(
    entries: &[VaultEntry],
    access: &McpAccess,
    read_config: impl Fn(&str) -> Result<Option<String>, String>,
) -> Result<Vec<(String, Value)>, String> {
    let mut out = Vec::new();
    let Some(profile) = access.profile_id.as_deref() else {
        return Ok(out);
    };
    for entry in entries {
        if entry.profile_id.as_deref() != Some(profile) || access.excluded_ids.contains(&entry.id)
        {
            continue;
        }
        if out.iter().any(|(name, _): &(String, Value)| name == &entry.name) {
            continue;
        }
        let raw = read_config(&entry.id)?.ok_or_else(|| {
            format!(
                "The MCP connection “{}” has no config in the keychain. Remove it in Settings → Profiles and add it again.",
                entry.name
            )
        })?;
        let config: Value = serde_json::from_str(&raw).map_err(|e| {
            format!("The MCP connection “{}” is damaged: {e}", entry.name)
        })?;
        out.push((entry.name.clone(), config));
    }
    Ok(out)
}

fn claude_args(servers: &[(String, Value)]) -> Vec<String> {
    let map: Map<String, Value> = servers.iter().cloned().collect();
    vec![
        "--strict-mcp-config".into(),
        "--mcp-config".into(),
        serde_json::json!({ "mcpServers": map }).to_string(),
    ]
}

fn toml_literal(value: &Value) -> Option<String> {
    let converted = match value {
        Value::String(text) => toml::Value::String(text.clone()),
        Value::Bool(flag) => toml::Value::Boolean(*flag),
        Value::Number(number) => match number.as_i64() {
            Some(int) => toml::Value::Integer(int),
            None => toml::Value::Float(number.as_f64()?),
        },
        Value::Array(items) => toml::Value::Array(
            items
                .iter()
                .map(|item| item.as_str().map(|s| toml::Value::String(s.to_owned())))
                .collect::<Option<Vec<_>>>()?,
        ),
        _ => return None,
    };
    Some(converted.to_string())
}

fn safe_key(key: &str) -> bool {
    !key.is_empty()
        && key
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
}

/// `-c` overrides: switch every server Codex would load off, then add the
/// granted ones. Servers Codex cannot run (SSE) are skipped.
fn codex_args(configured: &[String], servers: &[(String, Value)]) -> Vec<String> {
    let mut args = Vec::new();
    let mut set = |key: String, value: String| {
        args.push("-c".to_string());
        args.push(format!("{key}={value}"));
    };
    for name in configured.iter().filter(|name| safe_key(name)) {
        set(format!("mcp_servers.{name}.enabled"), "false".into());
    }
    for (name, config) in servers {
        if !safe_key(name) {
            continue;
        }
        let base = format!("mcp_servers.{name}");
        let mut fields: Vec<(String, String)> = Vec::new();
        if let Some(command) = config.get("command").and_then(Value::as_str) {
            fields.push(("command".into(), toml_literal(&Value::String(command.into())).unwrap()));
            if let Some(args) = config.get("args").and_then(toml_literal_array) {
                fields.push(("args".into(), args));
            }
            if let Some(cwd) = config.get("cwd").and_then(toml_literal) {
                fields.push(("cwd".into(), cwd));
            }
            if let Some(env) = config.get("env").and_then(Value::as_object) {
                for (key, value) in env {
                    if let (true, Some(value)) = (safe_key(key), toml_literal(value)) {
                        fields.push((format!("env.{key}"), value));
                    }
                }
            }
        } else if let Some(url) = config.get("url").and_then(Value::as_str) {
            if config.get("type").and_then(Value::as_str) == Some("sse") {
                continue;
            }
            fields.push(("url".into(), toml_literal(&Value::String(url.into())).unwrap()));
            if let Some(headers) = config.get("headers").and_then(Value::as_object) {
                for (key, value) in headers {
                    if let (true, Some(value)) = (safe_key(key), toml_literal(value)) {
                        fields.push((format!("http_headers.{key}"), value));
                    }
                }
            }
        } else {
            continue;
        }
        for (key, value) in fields {
            set(format!("{base}.{key}"), value);
        }
        set(format!("{base}.enabled"), "true".into());
    }
    args
}

fn toml_literal_array(value: &Value) -> Option<String> {
    value.as_array()?;
    toml_literal(value)
}

/// Server names in a Codex config file.
fn codex_names(path: &Path) -> Vec<String> {
    let Some(raw) = std::fs::read_to_string(path).ok() else {
        return Vec::new();
    };
    let Ok(config) = toml::from_str::<toml::Value>(&raw) else {
        return Vec::new();
    };
    config
        .get("mcp_servers")
        .and_then(toml::Value::as_table)
        .map(|servers| servers.keys().cloned().collect())
        .unwrap_or_default()
}

fn codex_trusted(home_config: &Path, project: &Path) -> bool {
    let Some(raw) = std::fs::read_to_string(home_config).ok() else {
        return false;
    };
    let Ok(config) = toml::from_str::<toml::Value>(&raw) else {
        return false;
    };
    config
        .get("projects")
        .and_then(|projects| projects.get(project.to_string_lossy().as_ref()))
        .and_then(|entry| entry.get("trust_level"))
        .and_then(toml::Value::as_str)
        == Some("trusted")
}

/// Names Codex would load for `workdir`: its home config, plus project
/// `.codex/config.toml` files in trusted folders. Names that Codex would not
/// load are left alone: a bare `enabled = false` for them would be an invalid
/// server and stop Codex from starting.
fn codex_configured(home: &Path, workdir: &Path) -> Vec<String> {
    let home_config = home.join("config.toml");
    let mut names = codex_names(&home_config);
    let user_home = home_dir();
    for directory in workdir.ancestors() {
        if user_home.as_deref() == Some(directory) {
            break;
        }
        let file = directory.join(".codex/config.toml");
        if file.is_file() && codex_trusted(&home_config, directory) {
            for name in codex_names(&file) {
                if !names.contains(&name) {
                    names.push(name);
                }
            }
        }
        if directory.join(".git").exists() {
            break;
        }
    }
    names
}

/// Restrict a Claude Code or Codex session to its granted MCP servers.
/// Helper runs that are already isolated and non-session commands (login,
/// `mcp list`) are left alone.
pub(crate) fn apply(
    app: &AppHandle,
    cmd: &mut Command,
    binary_provider: Option<&str>,
    args: &[String],
    access: &McpAccess,
    codex_home: Option<PathBuf>,
    workdir: &Path,
) -> Result<(), String> {
    let is_claude_session = binary_provider == Some("claude")
        && args.iter().any(|arg| arg == "stream-json")
        && !args.iter().any(|arg| arg == "--strict-mcp-config");
    let is_codex_session =
        binary_provider == Some("codex") && args.first().is_some_and(|arg| arg == "app-server");
    if !is_claude_session && !is_codex_session {
        return Ok(());
    }
    let entries = read_vault_at(&vault_path(app)?)?.entries;
    let mut servers = granted_servers(&entries, access, |id| {
        crate::integration_secrets::read(&secret_name(id))
    })?;
    if let Some(space) = access.yab_space.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        let exe = std::env::current_exe().map_err(|e| e.to_string())?;
        servers.retain(|(name, _)| name != "yab");
        servers.push(crate::yab_mcp::server_config(&exe, space));
    }
    if is_claude_session {
        cmd.args(claude_args(&servers));
        if !access.claude_ai {
            cmd.env("ENABLE_CLAUDEAI_MCP_SERVERS", "false");
        }
    } else {
        let home = codex_home
            .or_else(|| std::env::var_os("CODEX_HOME").map(PathBuf::from))
            .or_else(|| home_dir().map(|home| home.join(".codex")));
        let configured = home
            .map(|home| codex_configured(&home, workdir))
            .unwrap_or_default();
        cmd.args(codex_args(&configured, &servers));
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn entry(id: &str, name: &str, profile: Option<&str>) -> VaultEntry {
        VaultEntry {
            id: id.into(),
            name: name.into(),
            transport: "stdio".into(),
            profile_id: profile.map(str::to_owned),
            source: None,
        }
    }

    #[test]
    fn only_the_profiles_connections_minus_opt_outs() {
        let entries = vec![
            entry("a", "gitlab", Some("fanta")),
            entry("b", "slack", Some("sk")),
            entry("c", "notes", None),
            entry("d", "jira", Some("fanta")),
            entry("e", "github", Some("sk")),
        ];
        let read = |_: &str| Ok(Some(r#"{"command":"x"}"#.to_string()));
        let access = McpAccess {
            profile_id: Some("fanta".into()),
            excluded_ids: vec!["d".into()],
            claude_ai: false,
            yab_space: None,
        };
        let servers = granted_servers(&entries, &access, read).unwrap();
        let names: Vec<_> = servers.iter().map(|(name, _)| name.as_str()).collect();
        assert_eq!(names, ["gitlab"]);
        let none = McpAccess {
            profile_id: None,
            excluded_ids: vec![],
            claude_ai: true,
            yab_space: None,
        };
        assert!(granted_servers(&entries, &none, read).unwrap().is_empty());
    }

    #[test]
    fn missing_keychain_config_fails_closed() {
        let entries = vec![entry("a", "gitlab", Some("im"))];
        let access = McpAccess {
            profile_id: Some("im".into()),
            excluded_ids: vec![],
            claude_ai: false,
            yab_space: None,
        };
        assert!(granted_servers(&entries, &access, |_| Ok(None)).is_err());
    }

    #[test]
    fn claude_gets_strict_config_with_only_granted_servers() {
        let args = claude_args(&[("gl".into(), serde_json::json!({"command": "glab-mcp"}))]);
        assert_eq!(args[0], "--strict-mcp-config");
        assert_eq!(args[1], "--mcp-config");
        let parsed: Value = serde_json::from_str(&args[2]).unwrap();
        assert_eq!(parsed["mcpServers"]["gl"]["command"], "glab-mcp");
        let empty = claude_args(&[]);
        assert_eq!(empty[2], r#"{"mcpServers":{}}"#);
    }

    #[test]
    fn codex_disables_configured_servers_and_adds_granted_ones() {
        let args = codex_args(
            &["posthog".into(), "linear".into()],
            &[
                (
                    "gitlab".into(),
                    serde_json::json!({"command": "npx", "args": ["-y", "gl"], "env": {"TOKEN": "t\"x"}}),
                ),
                (
                    "remote".into(),
                    serde_json::json!({"type": "http", "url": "https://x.test/mcp", "headers": {"Authorization": "Bearer k"}}),
                ),
                ("old".into(), serde_json::json!({"type": "sse", "url": "https://x.test/sse"})),
            ],
        );
        let pairs: Vec<&str> = args.iter().skip(1).step_by(2).map(String::as_str).collect();
        assert!(args.iter().step_by(2).all(|flag| flag == "-c"));
        assert_eq!(pairs[0], "mcp_servers.posthog.enabled=false");
        assert_eq!(pairs[1], "mcp_servers.linear.enabled=false");
        assert!(pairs.contains(&"mcp_servers.gitlab.command=\"npx\""));
        assert!(pairs.contains(&"mcp_servers.gitlab.args=[\"-y\", \"gl\"]"));
        let token = pairs
            .iter()
            .find_map(|pair| pair.strip_prefix("mcp_servers.gitlab.env.TOKEN="))
            .unwrap();
        let parsed: toml::Value = toml::from_str(&format!("v = {token}")).unwrap();
        assert_eq!(parsed["v"].as_str(), Some("t\"x"));
        assert!(pairs.contains(&"mcp_servers.gitlab.enabled=true"));
        assert!(pairs.contains(&"mcp_servers.remote.url=\"https://x.test/mcp\""));
        assert!(pairs.contains(&"mcp_servers.remote.http_headers.Authorization=\"Bearer k\""));
        assert!(!pairs.iter().any(|pair| pair.contains("mcp_servers.old")));
    }

    #[test]
    fn codex_entries_convert_to_the_standard_shape() {
        let stdio: toml::Value =
            toml::from_str("command = 'npx'\nargs = ['a']\n[env]\nK = 'v'\n").unwrap();
        assert_eq!(
            codex_to_standard(&stdio).unwrap(),
            serde_json::json!({"command": "npx", "args": ["a"], "env": {"K": "v"}})
        );
        let http: toml::Value =
            toml::from_str("url = 'https://a.test'\n[http_headers]\nX = 'y'\n").unwrap();
        assert_eq!(
            codex_to_standard(&http).unwrap(),
            serde_json::json!({"type": "http", "url": "https://a.test", "headers": {"X": "y"}})
        );
    }

    #[test]
    fn codex_project_servers_count_only_in_trusted_folders() {
        let root = std::env::temp_dir().join(format!("doi-mcp-access-{}", uuid::Uuid::new_v4()));
        let home = root.join("codex-home");
        let project = root.join("repo");
        std::fs::create_dir_all(&home).unwrap();
        std::fs::create_dir_all(project.join(".codex")).unwrap();
        std::fs::create_dir_all(project.join(".git")).unwrap();
        std::fs::write(
            project.join(".codex/config.toml"),
            "[mcp_servers.proj]\ncommand = 'x'\n",
        )
        .unwrap();
        std::fs::write(home.join("config.toml"), "[mcp_servers.user]\ncommand = 'y'\n").unwrap();
        assert_eq!(codex_configured(&home, &project), ["user"]);
        std::fs::write(
            home.join("config.toml"),
            format!(
                "[mcp_servers.user]\ncommand = 'y'\n[projects.\"{}\"]\ntrust_level = \"trusted\"\n",
                project.display()
            ),
        )
        .unwrap();
        assert_eq!(codex_configured(&home, &project), ["user", "proj"]);
        let _ = std::fs::remove_dir_all(root);
    }
}

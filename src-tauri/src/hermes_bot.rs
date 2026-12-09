//! doi fork: Mono layout — find a Hermes bot's canonical "Bot Chat".
//!
//! Hermes Bot Mode keeps each bot's forever-chat as a session titled exactly
//! "Bot Chat" in the bot's profile database. Hermes' ACP `session/list` only
//! lists sessions an editor created, so doi reads the id from the database
//! (read-only) and opens it with `session/load`.

use std::path::PathBuf;

use rusqlite::{Connection, OpenFlags};

fn valid_profile(profile: &str) -> bool {
    !profile.is_empty()
        && profile
            .bytes()
            .all(|byte| byte.is_ascii_lowercase() || byte.is_ascii_digit() || byte == b'-' || byte == b'_')
}

fn hermes_root() -> Option<PathBuf> {
    std::env::var_os("HERMES_HOME")
        .map(PathBuf::from)
        .or_else(|| std::env::var_os("HOME").map(|home| PathBuf::from(home).join(".hermes")))
}

fn profile_db(profile: &str) -> Option<PathBuf> {
    if profile.is_empty()
        || !profile
            .bytes()
            .all(|byte| byte.is_ascii_lowercase() || byte.is_ascii_digit() || byte == b'-' || byte == b'_')
    {
        return None;
    }
    let home = std::env::var_os("HERMES_HOME")
        .map(PathBuf::from)
        .or_else(|| std::env::var_os("HOME").map(|home| PathBuf::from(home).join(".hermes")))?;
    let db = home.join("profiles").join(profile).join("state.db");
    db.is_file().then_some(db)
}

/// The id of the bot's newest "Bot Chat", if it has one.
#[tauri::command]
pub fn hermes_bot_chat_id(profile: String) -> Result<Option<String>, String> {
    let Some(db) = profile_db(&profile) else {
        return Ok(None);
    };
    let conn = Connection::open_with_flags(
        &db,
        OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX,
    )
    .map_err(|e| e.to_string())?;
    conn.busy_timeout(std::time::Duration::from_millis(2000))
        .map_err(|e| e.to_string())?;
    let id: Option<String> = conn
        .query_row(
            "SELECT id FROM sessions WHERE title = 'Bot Chat' \
             ORDER BY COALESCE(last_activity_at, started_at) DESC LIMIT 1",
            [],
            |row| row.get(0),
        )
        .ok();
    Ok(id)
}

// doi fork: Mono layout — doi app access for a bot's commands.
//
// doi hands `hermes -p <bot> acp` the app endpoint and token as environment
// variables, but Hermes runs the bot's terminal commands in its shared gateway
// process, which never sees them, so `doi app sessions.start` failed with
// "No doi app connection". doi therefore also leaves the same grant in the
// bot's profile folder (owner-only file), and the CLI reads it when the
// variables are missing. The token still only works while doi has an active
// turn for that chat, exactly like the variables.

const GRANT_FILE: &str = "doi-app.json";

/// `-p <profile> acp` → the profile, for a Hermes binary.
pub fn acp_profile(program: &std::ffi::OsStr, args: &[&std::ffi::OsStr]) -> Option<String> {
    let name = std::path::Path::new(program).file_name()?.to_str()?;
    if !name.starts_with("hermes") {
        return None;
    }
    match args {
        [flag, profile, acp, ..] if *flag == "-p" && *acp == "acp" => {
            let profile = profile.to_str()?;
            valid_profile(profile).then(|| profile.to_string())
        }
        _ => None,
    }
}

/// Write (or with `None`, remove) the bot's grant file.
pub fn write_grant(profile: &str, grant: Option<(&str, &str)>) {
    if !valid_profile(profile) {
        return;
    }
    let Some(dir) = hermes_root().map(|root| root.join("profiles").join(profile)) else {
        return;
    };
    if !dir.is_dir() {
        return;
    }
    let path = dir.join(GRANT_FILE);
    let Some((endpoint, token)) = grant else {
        let _ = std::fs::remove_file(&path);
        return;
    };
    let body = serde_json::json!({ "endpoint": endpoint, "token": token }).to_string();
    let tmp = dir.join(format!(".{GRANT_FILE}.{}", std::process::id()));
    let written = {
        use std::io::Write;
        let mut options = std::fs::OpenOptions::new();
        options.write(true).create(true).truncate(true);
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt;
            options.mode(0o600);
        }
        options
            .open(&tmp)
            .and_then(|mut file| file.write_all(body.as_bytes()))
            .and_then(|_| std::fs::rename(&tmp, &path))
    };
    if written.is_err() {
        let _ = std::fs::remove_file(&tmp);
    }
}

/// The grant doi left for the bot this command runs under, if any.
/// Called by the `doi app` CLI inside a Hermes terminal.
pub fn read_grant() -> Option<(String, String)> {
    let mut candidates = Vec::new();
    if let Some(home) = std::env::var_os("HERMES_HOME") {
        candidates.push(PathBuf::from(home).join(GRANT_FILE));
    }
    let profile = std::env::var("HERMES_SESSION_PROFILE").unwrap_or_default();
    if valid_profile(&profile) {
        let roots = [
            std::env::var_os("HERMES_REAL_HOME"),
            std::env::var_os("HOME"),
        ];
        for root in roots.into_iter().flatten() {
            candidates.push(
                PathBuf::from(root)
                    .join(".hermes/profiles")
                    .join(&profile)
                    .join(GRANT_FILE),
            );
        }
    }
    candidates.into_iter().find_map(|path| {
        let raw = std::fs::read_to_string(path).ok()?;
        let value: serde_json::Value = serde_json::from_str(&raw).ok()?;
        Some((
            value.get("endpoint")?.as_str()?.to_string(),
            value.get("token")?.as_str()?.to_string(),
        ))
    })
}

#[cfg(test)]
mod tests {
    use super::acp_profile;
    use std::ffi::OsStr;

    #[test]
    fn finds_the_bot_profile_of_a_hermes_acp_spawn() {
        let args = [OsStr::new("-p"), OsStr::new("ilai"), OsStr::new("acp")];
        assert_eq!(
            acp_profile(OsStr::new("/Users/x/.local/bin/hermes"), &args),
            Some("ilai".into())
        );
        assert_eq!(acp_profile(OsStr::new("/usr/bin/codex"), &args), None);
        assert_eq!(
            acp_profile(OsStr::new("hermes"), &[OsStr::new("acp")]),
            None
        );
        let bad = [OsStr::new("-p"), OsStr::new("../x"), OsStr::new("acp")];
        assert_eq!(acp_profile(OsStr::new("hermes"), &bad), None);
    }
}

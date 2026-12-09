//! doi fork: Mono layout — find a Hermes bot's canonical "Bot Chat".
//!
//! Hermes Bot Mode keeps each bot's forever-chat as a session titled exactly
//! "Bot Chat" in the bot's profile database. Hermes' ACP `session/list` only
//! lists sessions an editor created, so doi reads the id from the database
//! (read-only) and opens it with `session/load`.

use std::path::PathBuf;

use rusqlite::{Connection, OpenFlags};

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

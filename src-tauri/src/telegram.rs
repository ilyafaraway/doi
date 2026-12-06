//! doi fork: Telegram bridge. Each bot forwards messages into one Mono's
//! chat and sends the Mono's replies back out. A bot's token never passes
//! through this app's UI or an agent's chat: it lives in the OS keychain
//! (service `com.doi.desktop.telegram`), under an account name — a "slug" —
//! that the owner picks and types into the Keychain himself, in Terminal.
//!
//! No webhook, no public server: each bot is polled with Telegram's own
//! `getUpdates` long-poll, one background thread per connected Mono.

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, MutexGuard};
use std::thread;
use std::time::Duration;

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tauri::{AppHandle, Emitter, Manager, State};

const SERVICE: &str = "com.doi.desktop.telegram";
const MESSAGE_EVENT: &str = "doi-telegram-message";

#[derive(Clone, Serialize, Deserialize, Default)]
struct BotConfig {
    mono_id: String,
    slug: String,
    enabled: bool,
    #[serde(default)]
    chat_id: Option<i64>,
    #[serde(default)]
    offset: i64,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BotStatus {
    mono_id: String,
    slug: String,
    enabled: bool,
    connected: bool,
    last_error: String,
}

struct RunningBot {
    shutdown: Arc<AtomicBool>,
}

struct Inner {
    bots: Vec<BotConfig>,
    running: HashMap<String, RunningBot>,
    errors: HashMap<String, String>,
    app: AppHandle,
}

#[derive(Clone)]
pub struct Telegram {
    inner: Arc<Mutex<Inner>>,
    path: PathBuf,
}

fn lock(inner: &Mutex<Inner>) -> MutexGuard<'_, Inner> {
    inner.lock().unwrap_or_else(|error| error.into_inner())
}

pub fn init(app: &AppHandle) -> Result<(), String> {
    let path = app
        .path()
        .app_data_dir()
        .map_err(|error| error.to_string())?
        .join("telegram.json");
    let bots = read_config(&path);
    let bridge = Telegram {
        inner: Arc::new(Mutex::new(Inner {
            bots,
            running: HashMap::new(),
            errors: HashMap::new(),
            app: app.clone(),
        })),
        path,
    };
    app.manage(bridge.clone());
    let enabled: Vec<String> = lock(&bridge.inner)
        .bots
        .iter()
        .filter(|bot| bot.enabled)
        .map(|bot| bot.mono_id.clone())
        .collect();
    for mono_id in enabled {
        start_bot(&bridge, mono_id);
    }
    Ok(())
}

fn read_config(path: &Path) -> Vec<BotConfig> {
    std::fs::read(path)
        .ok()
        .and_then(|bytes| serde_json::from_slice(&bytes).ok())
        .unwrap_or_default()
}

fn write_config(path: &Path, bots: &[BotConfig]) -> Result<(), String> {
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent).map_err(|error| error.to_string())?;
    }
    let value = serde_json::to_vec_pretty(bots).map_err(|error| error.to_string())?;
    std::fs::write(path, value).map_err(|error| error.to_string())
}

fn token_for(slug: &str) -> Result<Option<String>, String> {
    let entry = keyring::Entry::new(SERVICE, slug).map_err(|error| error.to_string())?;
    match entry.get_password() {
        Ok(value) => Ok(Some(value)),
        Err(keyring::Error::NoEntry) => Ok(None),
        Err(error) => Err(error.to_string()),
    }
}

fn keychain_instructions(slug: &str) -> String {
    format!(
        "В Keychain нет токена для «{slug}». Выполните в Терминале на этом Маке (сам токен нигде не покажется):\n\nread -s -p \"Токен бота (вставь и Enter): \" TG_TOKEN; echo\nsecurity add-generic-password -a {slug} -s {SERVICE} -w \"$TG_TOKEN\" -U\nunset TG_TOKEN"
    )
}

fn status_of(bridge: &Telegram) -> Vec<BotStatus> {
    let inner = lock(&bridge.inner);
    inner
        .bots
        .iter()
        .map(|bot| BotStatus {
            mono_id: bot.mono_id.clone(),
            slug: bot.slug.clone(),
            enabled: bot.enabled,
            connected: bot.chat_id.is_some(),
            last_error: inner.errors.get(&bot.mono_id).cloned().unwrap_or_default(),
        })
        .collect()
}

fn start_bot(bridge: &Telegram, mono_id: String) {
    let shutdown = Arc::new(AtomicBool::new(false));
    let flag = shutdown.clone();
    let bridge_clone = bridge.clone();
    let id = mono_id.clone();
    thread::spawn(move || poll_loop(bridge_clone, id, flag));
    lock(&bridge.inner)
        .running
        .insert(mono_id, RunningBot { shutdown });
}

fn stop_bot(bridge: &Telegram, mono_id: &str) {
    if let Some(running) = lock(&bridge.inner).running.remove(mono_id) {
        running.shutdown.store(true, Ordering::SeqCst);
    }
}

fn agent() -> ureq::Agent {
    ureq::AgentBuilder::new()
        .timeout(Duration::from_secs(35))
        .build()
}

fn api_call(token: &str, method: &str, body: &Value) -> Result<Value, String> {
    let url = format!("https://api.telegram.org/bot{token}/{method}");
    let payload = serde_json::to_string(body).map_err(|error| error.to_string())?;
    let response = agent()
        .post(&url)
        .set("Content-Type", "application/json")
        .send_string(&payload)
        .map_err(|error| error.to_string())?;
    let text = response.into_string().map_err(|error| error.to_string())?;
    let value: Value = serde_json::from_str(&text).map_err(|error| error.to_string())?;
    if value["ok"].as_bool() != Some(true) {
        return Err(value["description"]
            .as_str()
            .unwrap_or("Telegram API error")
            .to_string());
    }
    Ok(value)
}

fn get_updates(token: &str, offset: i64) -> Result<Vec<Value>, String> {
    let body = json!({ "offset": offset, "timeout": 25, "allowed_updates": ["message"] });
    let value = api_call(token, "getUpdates", &body)?;
    Ok(value["result"].as_array().cloned().unwrap_or_default())
}

/// Telegram caps a message at 4096 UTF-16 code units; chunk well under that.
fn chunk_text(text: &str, max_chars: usize) -> Vec<String> {
    let chars: Vec<char> = text.chars().collect();
    if chars.len() <= max_chars {
        return vec![text.to_string()];
    }
    chars
        .chunks(max_chars)
        .map(|chunk| chunk.iter().collect())
        .collect()
}

fn send_message(token: &str, chat_id: i64, text: &str) -> Result<(), String> {
    for chunk in chunk_text(text, 3500) {
        api_call(token, "sendMessage", &json!({ "chat_id": chat_id, "text": chunk }))?;
    }
    Ok(())
}

fn poll_loop(bridge: Telegram, mono_id: String, shutdown: Arc<AtomicBool>) {
    loop {
        if shutdown.load(Ordering::SeqCst) {
            return;
        }
        let slug = {
            let inner = lock(&bridge.inner);
            match inner.bots.iter().find(|bot| bot.mono_id == mono_id) {
                Some(bot) if bot.enabled => bot.slug.clone(),
                _ => return,
            }
        };
        let token = match token_for(&slug) {
            Ok(Some(token)) => token,
            Ok(None) => {
                lock(&bridge.inner)
                    .errors
                    .insert(mono_id.clone(), keychain_instructions(&slug));
                thread::sleep(Duration::from_secs(30));
                continue;
            }
            Err(error) => {
                lock(&bridge.inner).errors.insert(mono_id.clone(), error);
                thread::sleep(Duration::from_secs(30));
                continue;
            }
        };
        let offset = lock(&bridge.inner)
            .bots
            .iter()
            .find(|bot| bot.mono_id == mono_id)
            .map(|bot| bot.offset)
            .unwrap_or(0);
        match get_updates(&token, offset) {
            Ok(updates) => {
                lock(&bridge.inner).errors.remove(&mono_id);
                for update in &updates {
                    handle_update(&bridge, &mono_id, update);
                }
            }
            Err(error) => {
                lock(&bridge.inner).errors.insert(mono_id.clone(), error);
                thread::sleep(Duration::from_secs(5));
            }
        }
    }
}

fn handle_update(bridge: &Telegram, mono_id: &str, update: &Value) {
    let update_id = update["update_id"].as_i64().unwrap_or(0);
    let message = &update["message"];
    let text = message["text"].as_str().unwrap_or("").to_string();
    let chat_id = message["chat"]["id"].as_i64();
    // First sender after pairing becomes the only one this bot will ever
    // listen to; anyone else's messages are dropped silently so the bot
    // can't be hijacked by someone else finding or being sent its username.
    let mut from_owner = false;
    {
        let mut inner = lock(&bridge.inner);
        if let Some(bot) = inner.bots.iter_mut().find(|bot| bot.mono_id == mono_id) {
            bot.offset = update_id + 1;
            match (bot.chat_id, chat_id) {
                (None, Some(incoming)) => {
                    bot.chat_id = Some(incoming);
                    from_owner = true;
                }
                (Some(paired), Some(incoming)) => from_owner = paired == incoming,
                _ => {}
            }
        }
        let bots = inner.bots.clone();
        let _ = write_config(&bridge.path, &bots);
    }
    if !from_owner || text.trim().is_empty() {
        return;
    }
    let app = lock(&bridge.inner).app.clone();
    let _ = app.emit(MESSAGE_EVENT, json!({ "monoId": mono_id, "text": text }));
}

#[tauri::command]
pub fn telegram_list(bridge: State<'_, Telegram>) -> Result<Vec<BotStatus>, String> {
    Ok(status_of(&bridge))
}

#[tauri::command]
pub fn telegram_reset(
    bridge: State<'_, Telegram>,
    mono_id: String,
) -> Result<Vec<BotStatus>, String> {
    let mut inner = lock(&bridge.inner);
    if let Some(bot) = inner.bots.iter_mut().find(|bot| bot.mono_id == mono_id) {
        bot.chat_id = None;
    }
    let bots = inner.bots.clone();
    write_config(&bridge.path, &bots)?;
    Ok(status_of(&bridge))
}

#[tauri::command]
pub fn telegram_set(
    bridge: State<'_, Telegram>,
    mono_id: String,
    slug: String,
    enabled: bool,
) -> Result<Vec<BotStatus>, String> {
    let slug = slug.trim().to_string();
    if enabled && slug.is_empty() {
        return Err("Укажите метку бота (slug)".into());
    }
    if enabled && token_for(&slug)?.is_none() {
        return Err(keychain_instructions(&slug));
    }
    stop_bot(&bridge, &mono_id);
    {
        let mut inner = lock(&bridge.inner);
        inner.errors.remove(&mono_id);
        match inner.bots.iter_mut().find(|bot| bot.mono_id == mono_id) {
            Some(existing) => {
                existing.slug = slug;
                existing.enabled = enabled;
            }
            None => inner.bots.push(BotConfig {
                mono_id: mono_id.clone(),
                slug,
                enabled,
                chat_id: None,
                offset: 0,
            }),
        }
        let bots = inner.bots.clone();
        write_config(&bridge.path, &bots)?;
    }
    if enabled {
        start_bot(&bridge, mono_id);
    }
    Ok(status_of(&bridge))
}

#[tauri::command]
pub fn telegram_remove(
    bridge: State<'_, Telegram>,
    mono_id: String,
) -> Result<Vec<BotStatus>, String> {
    stop_bot(&bridge, &mono_id);
    {
        let mut inner = lock(&bridge.inner);
        inner.bots.retain(|bot| bot.mono_id != mono_id);
        inner.errors.remove(&mono_id);
        let bots = inner.bots.clone();
        write_config(&bridge.path, &bots)?;
    }
    Ok(status_of(&bridge))
}

#[tauri::command]
pub fn telegram_send(
    bridge: State<'_, Telegram>,
    mono_id: String,
    text: String,
) -> Result<(), String> {
    let (slug, chat_id) = {
        let inner = lock(&bridge.inner);
        let bot = inner
            .bots
            .iter()
            .find(|bot| bot.mono_id == mono_id && bot.enabled)
            .ok_or("Этот моно не подключён к Telegram")?;
        (bot.slug.clone(), bot.chat_id)
    };
    let chat_id = chat_id
        .ok_or("Бот ещё не получил ни одного сообщения — напишите ему в Telegram первым")?;
    let token = token_for(&slug)?.ok_or_else(|| keychain_instructions(&slug))?;
    send_message(&token, chat_id, &text)
}

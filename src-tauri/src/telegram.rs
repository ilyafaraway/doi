//! doi fork: Telegram bridge. Each bot forwards messages into one Mono's
//! chat and sends the Mono's replies back out. A bot's token never passes
//! through this app's UI or an agent's chat: it lives in the OS keychain
//! (service `com.doi.desktop.telegram`), under an account name — a "slug" —
//! that the owner picks and types into the Keychain himself, in Terminal.
//!
//! No webhook, no public server: each bot is polled with Telegram's own
//! `getUpdates` long-poll, one background thread per connected Mono.
//!
//! Photos are taken only from an already paired private chat. Telegram puts the
//! token in the file URL, so no request error here may carry its URL.

use std::collections::HashMap;
use std::io::Read;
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
const API: &str = "https://api.telegram.org";
/// Stays under the providers' inline image limit once base64-encoded.
const MAX_PHOTO_BYTES: u64 = 3_500_000;
/// Telegram offers several sizes; this picks its 1280px one over the original.
const MAX_PHOTO_SIDE: u64 = 1600;
const PHOTO_TIMEOUT: Duration = Duration::from_secs(20);
const PHOTO_FAILED: &str = "Не получилось получить фото из Telegram. Пришлите его ещё раз.";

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

fn agent(timeout: Duration) -> ureq::Agent {
    ureq::AgentBuilder::new()
        .timeout(timeout)
        .redirects(0)
        .build()
}

/// `ureq` prints the request URL in its errors, and ours contain the token.
fn request_error(error: ureq::Error) -> String {
    match error {
        ureq::Error::Status(code, _) => format!("Telegram: HTTP {code}"),
        ureq::Error::Transport(transport) => {
            format!("Telegram: ошибка сети ({})", transport.kind())
        }
    }
}

fn api_call(token: &str, method: &str, body: &Value) -> Result<Value, String> {
    let url = format!("{API}/bot{token}/{method}");
    let payload = serde_json::to_string(body).map_err(|error| error.to_string())?;
    let response = agent(Duration::from_secs(35))
        .post(&url)
        .set("Content-Type", "application/json")
        .send_string(&payload)
        .map_err(request_error)?;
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
                    handle_update(&bridge, &mono_id, &token, update);
                }
            }
            Err(error) => {
                lock(&bridge.inner).errors.insert(mono_id.clone(), error);
                thread::sleep(Duration::from_secs(5));
            }
        }
    }
}

struct Incoming {
    chat_id: i64,
    text: String,
    /// `Some` for a photo message; the inner value is the file to fetch, absent
    /// when every offered size is over the limit.
    photo: Option<Option<String>>,
}

/// Decides whether a message may reach the Mono, before anything is downloaded.
fn admit(bot: &mut BotConfig, message: &Value) -> Option<Incoming> {
    let chat_id = message["chat"]["id"].as_i64()?;
    let sizes = message["photo"].as_array();
    // First sender after pairing becomes the only one this bot will ever
    // listen to; anyone else's messages are dropped silently so the bot
    // can't be hijacked by someone else finding or being sent its username.
    // A photo never pairs a bot.
    match bot.chat_id {
        Some(paired) if paired != chat_id => return None,
        Some(_) => {}
        None if sizes.is_some() => return None,
        None => bot.chat_id = Some(chat_id),
    }
    let Some(sizes) = sizes else {
        let text = message["text"].as_str().unwrap_or("").to_string();
        return (!text.trim().is_empty()).then_some(Incoming {
            chat_id,
            text,
            photo: None,
        });
    };
    if message["chat"]["type"].as_str() != Some("private") {
        return None;
    }
    Some(Incoming {
        chat_id,
        text: message["caption"].as_str().unwrap_or("").to_string(),
        photo: Some(pick_photo(sizes)),
    })
}

fn pick_photo(sizes: &[Value]) -> Option<String> {
    let side = |size: &Value| size["width"].as_u64().max(size["height"].as_u64());
    let area = |size: &&Value| {
        size["width"].as_u64().unwrap_or(0) * size["height"].as_u64().unwrap_or(0)
    };
    let fits = || {
        sizes
            .iter()
            .filter(|size| size["file_size"].as_u64().unwrap_or(0) <= MAX_PHOTO_BYTES)
    };
    fits()
        .filter(|size| side(size).unwrap_or(0) <= MAX_PHOTO_SIDE)
        .max_by_key(area)
        .or_else(|| fits().min_by_key(area))
        .and_then(|size| size["file_id"].as_str())
        .map(str::to_string)
}

/// `file_path` comes from the server and goes into a URL: plain segments only.
fn safe_file_path(path: &str) -> bool {
    path.split('/').all(|segment| {
        !segment.is_empty()
            && segment != "."
            && segment != ".."
            && segment
                .bytes()
                .all(|byte| byte.is_ascii_alphanumeric() || b"._-".contains(&byte))
    })
}

fn download_jpeg(url: &str) -> Result<Vec<u8>, String> {
    let response = agent(PHOTO_TIMEOUT)
        .get(url)
        .call()
        .map_err(request_error)?;
    // With redirects off, a 3xx arrives here as an ordinary response.
    if response.status() != 200 {
        return Err(format!("Telegram: HTTP {}", response.status()));
    }
    read_jpeg(response.into_reader())
}

/// Counts the bytes actually received, whatever the sizes announced.
/// Telegram re-encodes every photo as JPEG, so nothing else is accepted.
fn read_jpeg(reader: impl Read) -> Result<Vec<u8>, String> {
    let mut bytes = Vec::new();
    reader
        .take(MAX_PHOTO_BYTES + 1)
        .read_to_end(&mut bytes)
        .map_err(|_| "Telegram: фото не докачалось".to_string())?;
    if bytes.len() as u64 > MAX_PHOTO_BYTES {
        return Err("Telegram: фото слишком большое".into());
    }
    if !bytes.starts_with(&[0xff, 0xd8, 0xff]) {
        return Err("Telegram: это не JPEG".into());
    }
    Ok(bytes)
}

/// The attachment handed to the chat. Its name and path are ours, never
/// Telegram's.
fn store_photo(bytes: &[u8]) -> Result<Value, String> {
    let data = base64::Engine::encode(&base64::engine::general_purpose::STANDARD, bytes);
    let name = "telegram-photo.jpg";
    let path = crate::fs::write_attachment_sync(name, &data)?;
    Ok(json!({
        "name": name,
        "mimeType": "image/jpeg",
        "size": bytes.len(),
        "path": path,
        "data": data,
    }))
}

fn fetch_photo(token: &str, file_id: &str) -> Result<Value, String> {
    let value = api_call(token, "getFile", &json!({ "file_id": file_id }))?;
    let file_path = value["result"]["file_path"]
        .as_str()
        .filter(|path| safe_file_path(path))
        .ok_or("Telegram: неверный путь файла")?;
    store_photo(&download_jpeg(&format!("{API}/file/bot{token}/{file_path}"))?)
}

fn handle_update(bridge: &Telegram, mono_id: &str, token: &str, update: &Value) {
    let update_id = update["update_id"].as_i64().unwrap_or(0);
    let incoming = {
        let mut inner = lock(&bridge.inner);
        let incoming = inner
            .bots
            .iter_mut()
            .find(|bot| bot.mono_id == mono_id)
            .and_then(|bot| {
                bot.offset = update_id + 1;
                admit(bot, &update["message"])
            });
        let bots = inner.bots.clone();
        let _ = write_config(&bridge.path, &bots);
        incoming
    };
    let Some(incoming) = incoming else {
        return;
    };
    let mut photo = None;
    if let Some(file_id) = &incoming.photo {
        photo = file_id
            .as_deref()
            .and_then(|file_id| fetch_photo(token, file_id).ok());
        // The download takes time: the bot may have been switched off or
        // unpaired meanwhile.
        let still_paired = lock(&bridge.inner).bots.iter().any(|bot| {
            bot.mono_id == mono_id && bot.enabled && bot.chat_id == Some(incoming.chat_id)
        });
        if !still_paired {
            return;
        }
        if photo.is_none() {
            let _ = send_message(token, incoming.chat_id, PHOTO_FAILED);
            // The caption still goes through as an ordinary message.
            if incoming.text.trim().is_empty() {
                return;
            }
        }
    }
    let app = lock(&bridge.inner).app.clone();
    let _ = app.emit(
        MESSAGE_EVENT,
        json!({ "monoId": mono_id, "text": incoming.text, "photo": photo }),
    );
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

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;
    use std::net::TcpListener;

    fn bot(chat_id: Option<i64>) -> BotConfig {
        BotConfig {
            chat_id,
            ..BotConfig::default()
        }
    }

    fn photo_message(chat_id: i64, kind: &str) -> Value {
        json!({
            "chat": { "id": chat_id, "type": kind },
            "photo": [
                { "file_id": "small", "width": 320, "height": 240, "file_size": 9_000 },
                { "file_id": "medium", "width": 1280, "height": 960, "file_size": 150_000 },
                { "file_id": "original", "width": 2560, "height": 1920, "file_size": 600_000 },
            ],
        })
    }

    #[test]
    fn photos_come_only_from_the_paired_private_chat() {
        assert!(admit(&mut bot(Some(1)), &photo_message(2, "private")).is_none());
        assert!(admit(&mut bot(Some(1)), &photo_message(1, "group")).is_none());
        let mut unpaired = bot(None);
        assert!(admit(&mut unpaired, &photo_message(2, "private")).is_none());
        assert_eq!(unpaired.chat_id, None);
    }

    #[test]
    fn a_photo_without_a_caption_is_admitted_at_a_reasonable_size() {
        let incoming = admit(&mut bot(Some(1)), &photo_message(1, "private")).unwrap();
        assert_eq!(incoming.text, "");
        assert_eq!(incoming.photo, Some(Some("medium".into())));

        let mut captioned = photo_message(1, "private");
        captioned["caption"] = json!("что тут?");
        let incoming = admit(&mut bot(Some(1)), &captioned).unwrap();
        assert_eq!(incoming.text, "что тут?");
    }

    #[test]
    fn text_still_pairs_and_passes_through() {
        let mut unpaired = bot(None);
        let message = json!({ "chat": { "id": 7, "type": "private" }, "text": "привет" });
        let incoming = admit(&mut unpaired, &message).unwrap();
        assert_eq!(unpaired.chat_id, Some(7));
        assert_eq!(incoming.text, "привет");
        assert!(incoming.photo.is_none());
    }

    #[test]
    fn downloads_are_limited_in_size_type_and_path() {
        let mut jpeg = vec![0xff, 0xd8, 0xff];
        jpeg.resize(MAX_PHOTO_BYTES as usize, 0);
        assert!(read_jpeg(jpeg.as_slice()).is_ok());
        jpeg.push(0);
        assert!(read_jpeg(jpeg.as_slice()).is_err());
        assert!(read_jpeg(&b"<html>"[..]).is_err());

        assert!(safe_file_path("photos/file_0.jpg"));
        for path in ["", "/etc/passwd", "photos/../x", "a//b", "a?b", "%2e%2e/x"] {
            assert!(!safe_file_path(path), "{path}");
        }
    }

    #[test]
    fn redirects_and_network_errors_never_reveal_the_url() {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let address = listener.local_addr().unwrap();
        let server = thread::spawn(move || {
            let (mut stream, _) = listener.accept().unwrap();
            let _ = stream.read(&mut [0; 1024]);
            stream
                .write_all(b"HTTP/1.1 302 Found\r\nLocation: http://example.invalid/\r\nContent-Length: 0\r\n\r\n")
                .unwrap();
        });
        let url = format!("http://{address}/file/botSECRET/photos/a.jpg");
        assert_eq!(download_jpeg(&url).unwrap_err(), "Telegram: HTTP 302");
        server.join().unwrap();
        // The server is gone now, so this is a transport failure.
        assert!(!download_jpeg(&url).unwrap_err().contains("SECRET"));
    }
}

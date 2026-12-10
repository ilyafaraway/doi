//! doi fork: Telegram bridge. Each bot forwards messages into one Mono's
//! chat and sends the Mono's replies back out. A bot's token never passes
//! through this app's UI or an agent's chat: it lives in the OS keychain
//! (service `com.doi.desktop.telegram`), under an account name — a "slug" —
//! that the owner picks and types into the Keychain himself, in Terminal.
//!
//! No webhook, no public server: each bot is polled with Telegram's own
//! `getUpdates` long-poll, one background thread per connected Mono.
//!
//! Photos and documents are taken only from an already paired private chat.
//! Telegram puts the token in the file URL, so no request error here may carry
//! its URL. A received file is only stored for the Mono to read, never opened
//! or run here.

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
/// Telegram does not let a bot download anything over 20 MB.
const MAX_DOCUMENT_BYTES: u64 = crate::fs::MAX_ATTACHMENT_EMBED_BYTES;
const DOCUMENT_TIMEOUT: Duration = Duration::from_secs(60);
const DOCUMENT_FAILED: &str = "Не получилось получить файл из Telegram. Пришлите его ещё раз.";
const DOCUMENT_TOO_BIG: &str = "Файл слишком большой: принимаю до 20 МБ.";
/// Any other document: kept as an opaque file, never opened, unpacked or run.
const OPAQUE_MIME: &str = "application/octet-stream";
/// Said for media doi cannot take in (voice, video, stickers and the like), so
/// it is never dropped silently. Its caption still reaches the Mono.
const MEDIA_UNSUPPORTED: &str =
    "Такое пока не принимаю: голосовые, видео, кружки, стикеры и аудио до моно не доходят. Можно текст, фото или файл.";
/// Message kinds that carry no text or file doi takes.
const OTHER_MEDIA: [&str; 11] = [
    "voice", "audio", "video", "video_note", "sticker", "animation", "location", "venue",
    "contact", "poll", "dice",
];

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

/// How a call to Telegram went wrong. A request that surely never took
/// effect may be tried again by its caller; one whose outcome is unknown may
/// not, or the chat could get the same message twice.
#[derive(Debug, PartialEq)]
enum CallError {
    Rejected(String),
    Unknown(String),
}

impl CallError {
    fn reason(&self) -> &str {
        match self {
            CallError::Rejected(reason) | CallError::Unknown(reason) => reason,
        }
    }
}

/// What Telegram said, made safe to show: never the token, no control
/// characters, one short line.
fn clean_reason(text: &str, token: &str) -> String {
    let text = if token.is_empty() {
        text.to_string()
    } else {
        text.replace(token, "…")
    };
    let line: String = text
        .chars()
        .map(|ch| if ch.is_control() { ' ' } else { ch })
        .take(300)
        .collect();
    line.trim().to_string()
}

fn description(body: &str, token: &str) -> Option<String> {
    let value: Value = serde_json::from_str(body).ok()?;
    let text = value["description"].as_str()?;
    let mut reason = clean_reason(text, token);
    if let Some(wait) = value["parameters"]["retry_after"].as_u64() {
        reason.push_str(&format!(" (retry after {wait}s)"));
    }
    Some(reason)
}

fn call_at(
    base: &str,
    token: &str,
    method: &str,
    body: &Value,
    timeout: Duration,
) -> Result<Value, CallError> {
    let payload =
        serde_json::to_string(body).map_err(|error| CallError::Rejected(error.to_string()))?;
    call_raw(
        base,
        token,
        method,
        "application/json",
        payload.as_bytes(),
        timeout,
    )
}

/// One request with a ready body: JSON, or a multipart upload.
fn call_raw(
    base: &str,
    token: &str,
    method: &str,
    content_type: &str,
    body: &[u8],
    timeout: Duration,
) -> Result<Value, CallError> {
    let url = format!("{base}/bot{token}/{method}");
    let response = agent(timeout)
        .post(&url)
        .set("Content-Type", content_type)
        .send_bytes(body);
    let response = match response {
        Ok(response) => response,
        Err(ureq::Error::Status(code, response)) => {
            let body = response.into_string().unwrap_or_default();
            let reason = match description(&body, token) {
                Some(said) => format!("Telegram: HTTP {code}: {said}"),
                None => format!("Telegram: HTTP {code}"),
            };
            // A 4xx is Telegram refusing the request; a 5xx may come from a
            // proxy in front of it after the message went through.
            return Err(if code < 500 {
                CallError::Rejected(reason)
            } else {
                CallError::Unknown(reason)
            });
        }
        Err(ureq::Error::Transport(transport)) => {
            use ureq::ErrorKind::*;
            let kind = transport.kind();
            let reason = format!("Telegram: ошибка сети ({kind})");
            // These fail before a byte of the request reaches Telegram.
            return Err(match kind {
                InvalidUrl
                | UnknownScheme
                | Dns
                | InsecureRequestHttpsOnly
                | ConnectionFailed
                | InvalidProxyUrl
                | ProxyConnect
                | ProxyUnauthorized => CallError::Rejected(reason),
                _ => CallError::Unknown(reason),
            });
        }
    };
    let text = response
        .into_string()
        .map_err(|_| CallError::Unknown("Telegram: ответ не дочитан".into()))?;
    let value: Value = serde_json::from_str(&text)
        .map_err(|_| CallError::Unknown("Telegram: непонятный ответ".into()))?;
    if value["ok"].as_bool() != Some(true) {
        return Err(CallError::Rejected(
            description(&text, token).unwrap_or_else(|| "Telegram API error".into()),
        ));
    }
    Ok(value)
}

fn api_call(token: &str, method: &str, body: &Value) -> Result<Value, String> {
    call_at(API, token, method, body, Duration::from_secs(35))
        .map_err(|error| error.reason().to_string())
}

fn get_updates(token: &str, offset: i64) -> Result<Vec<Value>, String> {
    let body = json!({ "offset": offset, "timeout": 25, "allowed_updates": ["message"] });
    let value = api_call(token, "getUpdates", &body)?;
    Ok(value["result"].as_array().cloned().unwrap_or_default())
}

/// Telegram caps a message at 4096 UTF-16 code units. The app already splits
/// replies on paragraph and line boundaries; this only guards the limit.
const MAX_MESSAGE_UNITS: usize = 4096;
const SEND_TIMEOUT: Duration = Duration::from_secs(30);
static SEND_LOCK: Mutex<()> = Mutex::new(());

/// One message of a reply: plain text and Telegram's own formatting ranges,
/// so nothing in the text can break a parse mode.
#[derive(Clone, Debug, Deserialize)]
pub struct OutgoingPart {
    text: String,
    #[serde(default)]
    entities: Vec<Value>,
}

#[derive(Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SendOutcome {
    /// `sent`, `skipped` (no bot for this Mono), `rejected` (a part was
    /// surely not delivered) or `unknown` (a part may or may not have been).
    status: &'static str,
    sent: usize,
    total: usize,
    reason: String,
}

impl SendOutcome {
    fn new(status: &'static str, sent: usize, total: usize, reason: String) -> Self {
        SendOutcome {
            status,
            sent,
            total,
            reason,
        }
    }
}

fn utf16_len(text: &str) -> usize {
    text.encode_utf16().count()
}

/// Sends the parts in order and stops at the first one that did not surely
/// arrive. A formatting refusal is resent once without formatting: Telegram
/// said no, so that cannot double the message. Nothing else is retried.
fn send_parts(base: &str, token: &str, chat_id: i64, parts: &[OutgoingPart]) -> SendOutcome {
    let parts: Vec<&OutgoingPart> = parts
        .iter()
        .filter(|part| !part.text.trim().is_empty())
        .collect();
    let total = parts.len();
    for (index, part) in parts.iter().enumerate() {
        if utf16_len(&part.text) > MAX_MESSAGE_UNITS {
            return SendOutcome::new(
                "rejected",
                index,
                total,
                "Telegram: слишком длинная часть".into(),
            );
        }
        let mut body = json!({ "chat_id": chat_id, "text": part.text });
        if !part.entities.is_empty() {
            body["entities"] = Value::Array(part.entities.clone());
        }
        let mut result = call_at(base, token, "sendMessage", &body, SEND_TIMEOUT);
        if let Err(CallError::Rejected(reason)) = &result {
            if !part.entities.is_empty() && reason.contains("entit") {
                let plain = json!({ "chat_id": chat_id, "text": part.text });
                result = call_at(base, token, "sendMessage", &plain, SEND_TIMEOUT);
            }
        }
        match result {
            Ok(_) => {}
            Err(CallError::Rejected(reason)) => {
                return SendOutcome::new("rejected", index, total, reason)
            }
            Err(CallError::Unknown(reason)) => {
                return SendOutcome::new("unknown", index, total, reason)
            }
        }
    }
    SendOutcome::new("sent", total, total, String::new())
}

/// A short notice of our own, such as a refused file.
fn send_plain(token: &str, chat_id: i64, text: &str) -> Result<(), String> {
    let part = OutgoingPart {
        text: text.to_string(),
        entities: Vec::new(),
    };
    let outcome = send_parts(API, token, chat_id, &[part]);
    if outcome.status == "sent" {
        Ok(())
    } else {
        Err(outcome.reason)
    }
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
    /// `Some` for a photo or document message: the file to fetch, or what to
    /// tell the sender when it is refused without downloading.
    file: Option<Result<Wanted, &'static str>>,
}

/// What the first bytes of an accepted file must look like.
#[derive(Clone, Copy, Debug, PartialEq)]
enum Content {
    Jpeg,
    Png,
    Gif,
    Webp,
    Pdf,
    /// docx, xlsx, pptx
    Zip,
    /// doc, xls, ppt
    Ole,
    Rtf,
    Text,
    /// Anything at all, kept as an opaque file.
    Any,
}

impl Content {
    fn matches(self, bytes: &[u8]) -> bool {
        match self {
            Content::Jpeg => bytes.starts_with(&[0xff, 0xd8, 0xff]),
            Content::Png => bytes.starts_with(b"\x89PNG\r\n\x1a\n"),
            Content::Gif => bytes.starts_with(b"GIF87a") || bytes.starts_with(b"GIF89a"),
            Content::Webp => bytes.starts_with(b"RIFF") && bytes.get(8..12) == Some(b"WEBP"),
            // The header may follow a little junk.
            Content::Pdf => bytes[..bytes.len().min(1024)]
                .windows(5)
                .any(|window| window == b"%PDF-"),
            Content::Zip => bytes.starts_with(b"PK\x03\x04"),
            Content::Ole => bytes.starts_with(&[0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]),
            Content::Rtf => bytes.starts_with(b"{\\rtf"),
            // A zero byte means a binary, unless the file says it is UTF-16.
            Content::Any => !bytes.is_empty(),
            Content::Text => {
                !bytes.is_empty()
                    && (bytes.starts_with(&[0xff, 0xfe])
                        || bytes.starts_with(&[0xfe, 0xff])
                        || !bytes.contains(&0))
            }
        }
    }

    /// Images the models take inline.
    fn is_image(self) -> bool {
        matches!(
            self,
            Content::Jpeg | Content::Png | Content::Gif | Content::Webp
        )
    }
}

#[derive(Debug)]
struct Wanted {
    file_id: String,
    /// Already safe to show and to build a file name from.
    name: String,
    mime: &'static str,
    content: Content,
    limit: u64,
    /// A compressed photo rather than a file the sender attached.
    photo: bool,
}

/// The accepted extensions, with the MIME types the composer gives them
/// (`MIME_BY_EXT` in `attachments.ts`). Archives, programs, audio and video are
/// left out.
fn document_type(extension: &str) -> Option<(&'static str, Content)> {
    use Content::*;
    Some(match extension {
        "pdf" => ("application/pdf", Pdf),
        "doc" => ("application/msword", Ole),
        "docx" => (
            "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
            Zip,
        ),
        "xls" => ("application/vnd.ms-excel", Ole),
        "xlsx" => (
            "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
            Zip,
        ),
        "ppt" => ("application/vnd.ms-powerpoint", Ole),
        "pptx" => (
            "application/vnd.openxmlformats-officedocument.presentationml.presentation",
            Zip,
        ),
        "rtf" => ("application/rtf", Rtf),
        // Kept as a file: never unpacked or run here.
        "zip" => ("application/zip", Zip),
        "png" => ("image/png", Png),
        "jpg" | "jpeg" => ("image/jpeg", Jpeg),
        "gif" => ("image/gif", Gif),
        "webp" => ("image/webp", Webp),
        "svg" => ("image/svg+xml", Text),
        "md" | "markdown" => ("text/markdown", Text),
        "csv" => ("text/csv", Text),
        "tsv" => ("text/tab-separated-values", Text),
        "html" | "htm" => ("text/html", Text),
        "xml" => ("application/xml", Text),
        "json" => ("application/json", Text),
        "yaml" | "yml" => ("text/yaml", Text),
        "toml" => ("application/toml", Text),
        "js" | "mjs" | "cjs" => ("text/javascript", Text),
        "css" => ("text/css", Text),
        "py" => ("text/x-python", Text),
        "sql" => ("application/sql", Text),
        "graphql" => ("application/graphql", Text),
        "txt" | "log" | "ts" | "tsx" | "jsx" | "rs" | "go" | "java" | "kt" | "swift" | "c"
        | "h" | "cc" | "cpp" | "hpp" | "cs" | "rb" | "php" | "sh" | "zsh" | "bash" => {
            ("text/plain", Text)
        }
        _ => return None,
    })
}

/// The type Telegram reports for a `.zip`: a ZIP type, or a generic one some
/// clients send, since the bytes are checked for the ZIP signature anyway.
/// Other formats keep going by their extension alone, as before.
fn telegram_mime_fits(extension: &str, mime: Option<&str>) -> bool {
    if extension != "zip" {
        return true;
    }
    match mime.map(|mime| mime.trim().to_ascii_lowercase()) {
        None => true,
        Some(mime) => matches!(
            mime.as_str(),
            "" | "application/zip"
                | "application/x-zip"
                | "application/x-zip-compressed"
                | "multipart/x-zip"
                | "application/octet-stream"
        ),
    }
}

/// The sender's file name, cut down to a harmless leaf: no folders, control or
/// text-direction characters, and short enough that the extension survives.
fn document_name(raw: &str) -> Option<(String, String)> {
    let leaf = raw.rsplit(['/', '\\']).next()?;
    let clean: String = leaf
        .chars()
        .filter(|ch| {
            !ch.is_control()
                && !matches!(ch, '\u{200b}'..='\u{200f}' | '\u{2028}'..='\u{202e}' | '\u{2066}'..='\u{2069}')
        })
        .collect();
    let (stem, extension) = clean.trim().rsplit_once('.')?;
    let extension = extension.to_ascii_lowercase();
    let stem: String = stem
        .trim_start_matches(['.', ' '])
        .chars()
        .take(60)
        .collect();
    let stem = if stem.is_empty() { "document" } else { &stem };
    Some((format!("{stem}.{extension}"), extension))
}

fn wanted_document(document: &Value) -> Result<Wanted, &'static str> {
    let (name, extension) = incoming_name(document["file_name"].as_str().unwrap_or(""));
    let size = document["file_size"].as_u64().unwrap_or(0);
    if size > MAX_DOCUMENT_BYTES {
        return Err(DOCUMENT_TOO_BIG);
    }
    // A known type whose Telegram type fits is checked by its signature, and
    // a small enough picture reaches the model inline. Everything else is an
    // opaque file the Mono reads from disk.
    let typed = document_type(&extension)
        .filter(|_| telegram_mime_fits(&extension, document["mime_type"].as_str()))
        .filter(|(_, content)| !content.is_image() || size <= MAX_PHOTO_BYTES);
    let (mime, content, limit) = match typed {
        Some((mime, content)) if content.is_image() => (mime, content, MAX_PHOTO_BYTES),
        Some((mime, content)) => (mime, content, MAX_DOCUMENT_BYTES),
        None => (OPAQUE_MIME, Content::Any, MAX_DOCUMENT_BYTES),
    };
    Ok(Wanted {
        file_id: document["file_id"]
            .as_str()
            .ok_or(DOCUMENT_FAILED)?
            .to_string(),
        name,
        mime,
        content,
        limit,
        photo: false,
    })
}

/// The sender's name for an incoming document, made harmless: with an
/// extension as `document_name` gives it, or else the whole cleaned leaf
/// (`README`, `Makefile`), or `document` when nothing is left.
fn incoming_name(raw: &str) -> (String, String) {
    if let Some((name, extension)) = document_name(raw) {
        if !extension.is_empty()
            && extension.len() <= 16
            && extension.bytes().all(|byte| byte.is_ascii_alphanumeric())
        {
            return (name, extension);
        }
    }
    let leaf = raw.rsplit(['/', '\\']).next().unwrap_or("");
    let clean: String = leaf
        .chars()
        .filter(|ch| {
            !ch.is_control()
                && !matches!(ch, '\u{200b}'..='\u{200f}' | '\u{2028}'..='\u{202e}' | '\u{2066}'..='\u{2069}')
        })
        .collect();
    let name: String = clean
        .trim()
        .trim_start_matches(['.', ' '])
        .trim_end_matches(['.', ' '])
        .chars()
        .take(80)
        .collect();
    let name = name.trim().to_string();
    (if name.is_empty() { "document".into() } else { name }, String::new())
}

/// Telegram re-encodes every photo as JPEG, so nothing else is accepted.
fn wanted_photo(sizes: &[Value]) -> Result<Wanted, &'static str> {
    Ok(Wanted {
        file_id: pick_photo(sizes).ok_or(PHOTO_FAILED)?,
        name: "telegram-photo.jpg".into(),
        mime: "image/jpeg",
        content: Content::Jpeg,
        limit: MAX_PHOTO_BYTES,
        photo: true,
    })
}

/// Decides whether a message may reach the Mono, before anything is downloaded.
fn admit(bot: &mut BotConfig, message: &Value) -> Option<Incoming> {
    let chat_id = message["chat"]["id"].as_i64()?;
    let sizes = message["photo"].as_array();
    let document = message.get("document").filter(|value| value.is_object());
    // An animation also carries a `document`: it is refused as other media.
    let other_media = OTHER_MEDIA
        .iter()
        .any(|kind| message.get(*kind).is_some_and(|value| !value.is_null()));
    let document = document.filter(|_| !other_media);
    let has_file = sizes.is_some() || document.is_some() || other_media;
    // First sender after pairing becomes the only one this bot will ever
    // listen to; anyone else's messages are dropped silently so the bot
    // can't be hijacked by someone else finding or being sent its username.
    // A file never pairs a bot.
    match bot.chat_id {
        Some(paired) if paired != chat_id => return None,
        Some(_) => {}
        None if has_file => return None,
        None => bot.chat_id = Some(chat_id),
    }
    if !has_file {
        let text = message["text"].as_str().unwrap_or("").to_string();
        return (!text.trim().is_empty()).then_some(Incoming {
            chat_id,
            text,
            file: None,
        });
    }
    if message["chat"]["type"].as_str() != Some("private") {
        return None;
    }
    let file = match (sizes, document) {
        (Some(sizes), _) => wanted_photo(sizes),
        (None, Some(document)) => wanted_document(document),
        (None, None) => Err(MEDIA_UNSUPPORTED),
    };
    Some(Incoming {
        chat_id,
        text: message["caption"].as_str().unwrap_or("").to_string(),
        file: Some(file),
    })
}

fn pick_photo(sizes: &[Value]) -> Option<String> {
    let side = |size: &Value| size["width"].as_u64().max(size["height"].as_u64());
    let area =
        |size: &&Value| size["width"].as_u64().unwrap_or(0) * size["height"].as_u64().unwrap_or(0);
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

fn download(url: &str, limit: u64, timeout: Duration) -> Result<Vec<u8>, String> {
    let response = agent(timeout).get(url).call().map_err(request_error)?;
    // With redirects off, a 3xx arrives here as an ordinary response.
    if response.status() != 200 {
        return Err(format!("Telegram: HTTP {}", response.status()));
    }
    read_limited(response.into_reader(), limit)
}

/// Counts the bytes actually received, whatever the sizes announced.
fn read_limited(reader: impl Read, limit: u64) -> Result<Vec<u8>, String> {
    let mut bytes = Vec::new();
    reader
        .take(limit + 1)
        .read_to_end(&mut bytes)
        .map_err(|_| "Telegram: файл не докачался".to_string())?;
    if bytes.len() as u64 > limit {
        return Err("Telegram: файл слишком большой".into());
    }
    Ok(bytes)
}

/// The attachment handed to the chat. Its path is ours, never Telegram's. Only
/// an image carries its bytes along; the Mono reads anything else from disk.
fn store_file(wanted: &Wanted, bytes: &[u8]) -> Result<Value, String> {
    let data = base64::Engine::encode(&base64::engine::general_purpose::STANDARD, bytes);
    let path = crate::fs::write_attachment_sync(&wanted.name, &data)?;
    Ok(json!({
        "name": wanted.name,
        "mimeType": wanted.mime,
        "size": bytes.len(),
        "path": path,
        "data": wanted.content.is_image().then_some(data),
    }))
}

fn download_wanted(token: &str, wanted: &Wanted) -> Result<Vec<u8>, String> {
    let value = api_call(token, "getFile", &json!({ "file_id": wanted.file_id }))?;
    let file_path = value["result"]["file_path"]
        .as_str()
        .filter(|path| safe_file_path(path))
        .ok_or("Telegram: неверный путь файла")?;
    let timeout = if wanted.limit > MAX_PHOTO_BYTES {
        DOCUMENT_TIMEOUT
    } else {
        PHOTO_TIMEOUT
    };
    download(
        &format!("{API}/file/bot{token}/{file_path}"),
        wanted.limit,
        timeout,
    )
}

/// The error is what to tell the sender.
fn fetch_file(token: &str, wanted: &Wanted) -> Result<Value, &'static str> {
    let failed = if wanted.photo {
        PHOTO_FAILED
    } else {
        DOCUMENT_FAILED
    };
    let bytes = download_wanted(token, wanted).map_err(|_| failed)?;
    if !wanted.content.matches(&bytes) {
        if wanted.photo || bytes.is_empty() {
            return Err(failed);
        }
        // Not what its extension says: still the sender's file, kept opaque
        // and never inline.
        let opaque = Wanted {
            file_id: String::new(),
            name: wanted.name.clone(),
            mime: OPAQUE_MIME,
            content: Content::Any,
            limit: wanted.limit,
            photo: false,
        };
        return store_file(&opaque, &bytes).map_err(|_| failed);
    }
    store_file(wanted, &bytes).map_err(|_| failed)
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
    let mut attachment = None;
    if let Some(wanted) = &incoming.file {
        let fetched = match wanted {
            Ok(wanted) => fetch_file(token, wanted),
            Err(refusal) => Err(*refusal),
        };
        // The download takes time: the bot may have been switched off or
        // unpaired meanwhile.
        let still_paired = lock(&bridge.inner).bots.iter().any(|bot| {
            bot.mono_id == mono_id && bot.enabled && bot.chat_id == Some(incoming.chat_id)
        });
        if !still_paired {
            return;
        }
        match fetched {
            Ok(file) => attachment = Some(file),
            Err(notice) => {
                if let Err(error) = send_plain(token, incoming.chat_id, notice) {
                    eprintln!("[doi] telegram notice not sent: {error}");
                    lock(&bridge.inner).errors.insert(
                        mono_id.to_string(),
                        format!("Уведомление в Telegram не ушло: {error}"),
                    );
                }
                // The caption still goes through as an ordinary message.
                if incoming.text.trim().is_empty() {
                    return;
                }
            }
        }
    }
    let app = lock(&bridge.inner).app.clone();
    let _ = app.emit(
        MESSAGE_EVENT,
        json!({ "monoId": mono_id, "text": incoming.text, "file": attachment }),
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

/// Sends a Mono's reply to its paired chat. A Mono with no enabled, paired
/// bot is `skipped`, not an error: most Monos have none.
#[tauri::command]
pub async fn telegram_send(
    bridge: State<'_, Telegram>,
    mono_id: String,
    parts: Vec<OutgoingPart>,
) -> Result<SendOutcome, String> {
    let (token, chat_id) = match paired_bot(&bridge, &mono_id, parts.len()) {
        Ok(bot) => bot,
        Err(outcome) => return Ok(outcome),
    };
    // Off the UI thread, and one reply at a time so two never interleave.
    tauri::async_runtime::spawn_blocking(move || {
        let _turn = SEND_LOCK.lock().unwrap_or_else(|error| error.into_inner());
        send_parts(API, &token, chat_id, &parts)
    })
    .await
    .map_err(|_| "Telegram: отправка прервалась".to_string())
}

/// doi fork: a Mono hands the user a local file in its paired Telegram chat.
/// Telegram lets a bot upload up to 50 MB, a photo up to 10 MB.
const MAX_UPLOAD_BYTES: u64 = 50_000_000;
const MAX_PHOTO_UPLOAD_BYTES: u64 = 10_000_000;
/// A caption is capped at 1024 UTF-16 code units.
const MAX_CAPTION_UNITS: usize = 1024;
const UPLOAD_TIMEOUT: Duration = Duration::from_secs(180);

/// Places that hold sign-ins and keys, relative to the home folder. A Mono
/// never sends a file from there, even if asked to.
const PRIVATE_PLACES: [&str; 9] = [
    ".ssh",
    ".gnupg",
    ".aws",
    ".netrc",
    ".config/gh",
    ".docker/config.json",
    "Library/Keychains",
    "Library/Cookies",
    "Library/Application Support/com.doi.desktop/provider-accounts",
];

/// A file ready to upload: where it is, what Telegram calls it, and whether
/// it goes out as a photo.
#[derive(Debug)]
struct OutgoingFile {
    path: PathBuf,
    name: String,
    mime: &'static str,
    photo: bool,
}

/// Checks the caller's path before a byte is read: absolute, an existing
/// regular file once links are followed, outside the private places, and
/// small enough for Telegram.
fn outgoing_file(raw: &str, home: Option<&Path>) -> Result<OutgoingFile, String> {
    let raw = raw.trim();
    if raw.is_empty() || raw.contains('\0') {
        return Err("path is empty".into());
    }
    let given = Path::new(raw);
    if !given.is_absolute() {
        return Err("path must be absolute".into());
    }
    let path = given
        .canonicalize()
        .map_err(|_| "no such file, or it cannot be read".to_string())?;
    let meta = std::fs::metadata(&path).map_err(|_| "the file cannot be read".to_string())?;
    if !meta.is_file() {
        return Err("only a regular file can be sent, not a folder or device".into());
    }
    if let Some(home) = home.and_then(|home| home.canonicalize().ok()) {
        if PRIVATE_PLACES
            .iter()
            .any(|place| path.starts_with(home.join(place)))
        {
            return Err("files from this folder hold sign-ins or keys and are never sent".into());
        }
    }
    if meta.len() == 0 {
        return Err("the file is empty".into());
    }
    if meta.len() > MAX_UPLOAD_BYTES {
        return Err("the file is over Telegram's 50 MB limit for bots".into());
    }
    let leaf = path
        .file_name()
        .map(|name| name.to_string_lossy().to_string())
        .unwrap_or_default();
    let (name, extension) = document_name(&leaf).unwrap_or_else(|| {
        let stem: String = leaf
            .chars()
            .filter(|ch| !ch.is_control())
            .take(60)
            .collect();
        let stem = stem.trim_start_matches(['.', ' ']).to_string();
        (if stem.is_empty() { "file".into() } else { stem }, String::new())
    });
    // The name goes into a header: no quotes or backslashes.
    let name = name.replace(['"', '\\'], "_");
    let image = matches!(extension.as_str(), "jpg" | "jpeg" | "png" | "webp");
    let mime = document_type(&extension)
        .map(|(mime, _)| mime)
        .unwrap_or("application/octet-stream");
    Ok(OutgoingFile {
        path,
        name,
        mime,
        photo: image && meta.len() <= MAX_PHOTO_UPLOAD_BYTES,
    })
}

fn caption_of(caption: Option<String>) -> Result<String, String> {
    let caption: String = caption
        .unwrap_or_default()
        .chars()
        .map(|ch| if ch.is_control() && ch != '\n' { ' ' } else { ch })
        .collect();
    let caption = caption.trim().to_string();
    if utf16_len(&caption) > MAX_CAPTION_UNITS {
        return Err(format!(
            "caption is too long for Telegram (at most {MAX_CAPTION_UNITS} characters)"
        ));
    }
    Ok(caption)
}

fn multipart(
    boundary: &str,
    chat_id: i64,
    caption: &str,
    field: &str,
    file: &OutgoingFile,
    bytes: &[u8],
) -> Vec<u8> {
    let mut body = Vec::with_capacity(bytes.len() + 512);
    let text = |body: &mut Vec<u8>, name: &str, value: &str| {
        body.extend_from_slice(
            format!(
                "--{boundary}\r\nContent-Disposition: form-data; name=\"{name}\"\r\n\r\n{value}\r\n"
            )
            .as_bytes(),
        );
    };
    text(&mut body, "chat_id", &chat_id.to_string());
    if !caption.is_empty() {
        text(&mut body, "caption", caption);
    }
    body.extend_from_slice(
        format!(
            "--{boundary}\r\nContent-Disposition: form-data; name=\"{field}\"; filename=\"{}\"\r\nContent-Type: {}\r\n\r\n",
            file.name, file.mime
        )
        .as_bytes(),
    );
    body.extend_from_slice(bytes);
    body.extend_from_slice(format!("\r\n--{boundary}--\r\n").as_bytes());
    body
}

/// Uploads the file once. A photo Telegram refuses (odd dimensions, say) is
/// sent again as a document: a refusal means nothing arrived. An unknown
/// outcome is never retried.
fn upload_file(
    base: &str,
    token: &str,
    chat_id: i64,
    file: &OutgoingFile,
    caption: &str,
) -> SendOutcome {
    let handle = match std::fs::File::open(&file.path) {
        Ok(handle) => handle,
        Err(_) => return SendOutcome::new("rejected", 0, 1, "the file cannot be read".into()),
    };
    // The size is checked again while reading, in case the file grew.
    let bytes = match read_limited(handle, MAX_UPLOAD_BYTES) {
        Ok(bytes) => bytes,
        Err(_) => {
            return SendOutcome::new(
                "rejected",
                0,
                1,
                "the file could not be read whole, or is over 50 MB".into(),
            )
        }
    };
    let boundary = format!("doi-{}", uuid::Uuid::new_v4().simple());
    let content_type = format!("multipart/form-data; boundary={boundary}");
    let send = |method: &str, field: &str| {
        let body = multipart(&boundary, chat_id, caption, field, file, &bytes);
        call_raw(base, token, method, &content_type, &body, UPLOAD_TIMEOUT)
    };
    let mut result = if file.photo && bytes.len() as u64 <= MAX_PHOTO_UPLOAD_BYTES {
        send("sendPhoto", "photo")
    } else {
        send("sendDocument", "document")
    };
    if file.photo && matches!(result, Err(CallError::Rejected(_))) {
        result = send("sendDocument", "document");
    }
    match result {
        Ok(_) => SendOutcome::new("sent", 1, 1, String::new()),
        Err(CallError::Rejected(reason)) => SendOutcome::new("rejected", 0, 1, reason),
        Err(CallError::Unknown(reason)) => SendOutcome::new("unknown", 0, 1, reason),
    }
}

/// The paired bot of this Mono and its token, or the outcome to report.
fn paired_bot(bridge: &Telegram, mono_id: &str, total: usize) -> Result<(String, i64), SendOutcome> {
    let bot = {
        let inner = lock(&bridge.inner);
        inner
            .bots
            .iter()
            .find(|bot| bot.mono_id == mono_id && bot.enabled)
            .and_then(|bot| Some((bot.slug.clone(), bot.chat_id?)))
    };
    let Some((slug, chat_id)) = bot else {
        return Err(SendOutcome::new("skipped", 0, total, String::new()));
    };
    match token_for(&slug) {
        Ok(Some(token)) => Ok((token, chat_id)),
        Ok(None) => Err(SendOutcome::new(
            "rejected",
            0,
            total,
            format!("в Keychain нет токена для «{slug}»"),
        )),
        Err(error) => Err(SendOutcome::new(
            "rejected",
            0,
            total,
            format!("Keychain: {}", clean_reason(&error, "")),
        )),
    }
}

/// Sends one local file to the Mono's paired private chat. The recipient is
/// never the caller's to choose. Bad paths are refused before anything is
/// read; `skipped` means this Mono has no paired bot.
#[tauri::command]
pub async fn telegram_send_file(
    bridge: State<'_, Telegram>,
    mono_id: String,
    path: String,
    caption: Option<String>,
) -> Result<SendOutcome, String> {
    let caption = match caption_of(caption) {
        Ok(caption) => caption,
        Err(reason) => return Ok(SendOutcome::new("rejected", 0, 1, reason)),
    };
    let home = std::env::var_os("HOME").map(PathBuf::from);
    let file = match outgoing_file(&path, home.as_deref()) {
        Ok(file) => file,
        Err(reason) => return Ok(SendOutcome::new("rejected", 0, 1, reason)),
    };
    let (token, chat_id) = match paired_bot(&bridge, &mono_id, 1) {
        Ok(bot) => bot,
        Err(outcome) => return Ok(outcome),
    };
    tauri::async_runtime::spawn_blocking(move || {
        let _turn = SEND_LOCK.lock().unwrap_or_else(|error| error.into_inner());
        upload_file(API, &token, chat_id, &file, &caption)
    })
    .await
    .map_err(|_| "Telegram: отправка прервалась".to_string())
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
        assert_eq!(incoming.file.unwrap().unwrap().file_id, "medium");

        let mut captioned = photo_message(1, "private");
        captioned["caption"] = json!("что тут?");
        let incoming = admit(&mut bot(Some(1)), &captioned).unwrap();
        assert_eq!(incoming.text, "что тут?");
    }

    #[test]
    fn the_two_photos_of_the_live_report_both_reach_the_mono() {
        // Regression: 2026-12-10 05:41, one photo without a caption and one
        // with «лови»; a build reading only `text` dropped both silently.
        let bare = admit(&mut bot(Some(1)), &photo_message(1, "private")).unwrap();
        assert_eq!(bare.text, "");
        assert!(bare.file.unwrap().is_ok());
        let mut captioned = photo_message(1, "private");
        captioned["caption"] = json!("лови");
        let incoming = admit(&mut bot(Some(1)), &captioned).unwrap();
        assert_eq!(incoming.text, "лови");
        assert!(incoming.file.unwrap().is_ok());
    }

    #[test]
    fn other_media_is_refused_aloud_and_keeps_its_caption() {
        for kind in ["voice", "video", "video_note", "sticker", "audio"] {
            let mut message = json!({ "chat": { "id": 1, "type": "private" } });
            message[kind] = json!({ "file_id": "x" });
            message["caption"] = json!("лови");
            let incoming = admit(&mut bot(Some(1)), &message).expect(kind);
            assert_eq!(incoming.text, "лови", "{kind}");
            assert_eq!(incoming.file.unwrap().unwrap_err(), MEDIA_UNSUPPORTED, "{kind}");
        }
        // A GIF arrives as an animation with a document: refused, not stored.
        let gif = json!({
            "chat": { "id": 1, "type": "private" },
            "animation": { "file_id": "a" },
            "document": { "file_id": "a", "file_name": "a.mp4", "file_size": 10 },
        });
        assert_eq!(
            admit(&mut bot(Some(1)), &gif).unwrap().file.unwrap().unwrap_err(),
            MEDIA_UNSUPPORTED
        );
        // Still only from the paired private chat, and never pairing a bot.
        let voice = json!({ "chat": { "id": 2, "type": "private" }, "voice": {} });
        assert!(admit(&mut bot(Some(1)), &voice).is_none());
        let mut unpaired = bot(None);
        assert!(admit(&mut unpaired, &voice).is_none());
        assert_eq!(unpaired.chat_id, None);
    }

    #[test]
    fn text_still_pairs_and_passes_through() {
        let mut unpaired = bot(None);
        let message = json!({ "chat": { "id": 7, "type": "private" }, "text": "привет" });
        let incoming = admit(&mut unpaired, &message).unwrap();
        assert_eq!(unpaired.chat_id, Some(7));
        assert_eq!(incoming.text, "привет");
        assert!(incoming.file.is_none());
    }

    fn document_message(chat_id: i64, kind: &str, name: &str, size: u64) -> Value {
        json!({
            "chat": { "id": chat_id, "type": kind },
            "document": { "file_id": "doc", "file_name": name, "file_size": size },
        })
    }

    fn document(name: &str, size: u64) -> Result<Wanted, &'static str> {
        admit(
            &mut bot(Some(1)),
            &document_message(1, "private", name, size),
        )
        .unwrap()
        .file
        .unwrap()
    }

    #[test]
    fn documents_come_only_from_the_paired_private_chat() {
        let from = |chat, kind| document_message(chat, kind, "a.pdf", 10);
        assert!(admit(&mut bot(Some(1)), &from(2, "private")).is_none());
        assert!(admit(&mut bot(Some(1)), &from(1, "group")).is_none());
        let mut unpaired = bot(None);
        assert!(admit(&mut unpaired, &from(2, "private")).is_none());
        assert_eq!(unpaired.chat_id, None);

        let mut captioned = from(1, "private");
        captioned["caption"] = json!("перескажи");
        let incoming = admit(&mut bot(Some(1)), &captioned).unwrap();
        assert_eq!(incoming.text, "перескажи");
        assert_eq!(incoming.file.unwrap().unwrap().file_id, "doc");
    }

    #[test]
    fn documents_are_limited_by_type_and_size_before_downloading() {
        let docx = document("Договор.DOCX", 10).unwrap();
        assert_eq!(docx.name, "Договор.docx");
        assert_eq!(docx.content, Content::Zip);

        // Anything else is an opaque file now, not a refusal.
        for (raw, name) in [
            ("setup.exe", "setup.exe"),
            ("run.command", "run.command"),
            ("voice.ogg", "voice.ogg"),
            ("README", "README"),
            ("", "document"),
        ] {
            let wanted = document(raw, 10).unwrap();
            assert_eq!(wanted.name, name, "{raw}");
            assert_eq!(wanted.mime, OPAQUE_MIME, "{raw}");
            assert_eq!(wanted.content, Content::Any, "{raw}");
        }
        assert!(document("a.pdf", MAX_DOCUMENT_BYTES).is_ok());
        assert_eq!(
            document("a.pdf", MAX_DOCUMENT_BYTES + 1).unwrap_err(),
            DOCUMENT_TOO_BIG
        );
        // A picture too big to go inline still arrives, as a plain file.
        let big = document("a.png", MAX_PHOTO_BYTES + 1).unwrap();
        assert_eq!((big.mime, big.content), (OPAQUE_MIME, Content::Any));
        assert_eq!(big.limit, MAX_DOCUMENT_BYTES);
        let small = document("a.png", 10).unwrap();
        assert_eq!((small.mime, small.content), ("image/png", Content::Png));
    }

    fn zip_message(name: &str, mime: Option<&str>, size: u64) -> Value {
        let mut message = document_message(1, "private", name, size);
        if let Some(mime) = mime {
            message["document"]["mime_type"] = json!(mime);
        }
        message
    }

    #[test]
    fn a_zip_from_the_paired_chat_is_taken_as_a_plain_file() {
        for mime in [
            None,
            Some("application/zip"),
            Some("application/x-zip-compressed"),
            Some("application/octet-stream"),
        ] {
            let mut message = zip_message("Проект v2.ZIP", mime, 10);
            message["caption"] = json!("лови архив");
            let incoming = admit(&mut bot(Some(1)), &message).expect("admitted");
            assert_eq!(incoming.text, "лови архив");
            let wanted = incoming.file.unwrap().unwrap();
            assert_eq!(wanted.name, "Проект v2.zip", "{mime:?}");
            assert_eq!(wanted.mime, "application/zip");
            assert_eq!(wanted.content, Content::Zip);
            assert_eq!(wanted.limit, MAX_DOCUMENT_BYTES);
            assert!(!wanted.photo);
        }
        // Without a caption too.
        let bare = admit(&mut bot(Some(1)), &zip_message("a.zip", None, 10)).unwrap();
        assert_eq!(bare.text, "");
        assert!(bare.file.unwrap().is_ok());
    }

    #[test]
    fn a_zip_keeps_the_document_limits() {
        let refused = |message: &Value| {
            admit(&mut bot(Some(1)), message).unwrap().file.unwrap().unwrap_err()
        };
        // A `.zip` Telegram calls something else is still taken, but only as
        // an opaque file, without the ZIP type.
        for mime in ["application/vnd.android.package-archive", "application/x-msdownload", "text/html"] {
            let wanted = admit(&mut bot(Some(1)), &zip_message("a.zip", Some(mime), 10))
                .unwrap()
                .file
                .unwrap()
                .unwrap();
            assert_eq!((wanted.mime, wanted.content), (OPAQUE_MIME, Content::Any), "{mime}");
        }
        assert_eq!(
            refused(&zip_message("a.zip", None, MAX_DOCUMENT_BYTES + 1)),
            DOCUMENT_TOO_BIG
        );
        // Only the paired private chat, and a file never pairs a bot.
        let from = |chat, kind| {
            let mut message = zip_message("a.zip", Some("application/zip"), 10);
            message["chat"] = json!({ "id": chat, "type": kind });
            message
        };
        assert!(admit(&mut bot(Some(1)), &from(2, "private")).is_none());
        assert!(admit(&mut bot(Some(1)), &from(1, "group")).is_none());
        let mut unpaired = bot(None);
        assert!(admit(&mut unpaired, &from(1, "private")).is_none());
        assert_eq!(unpaired.chat_id, None);
        // The name is cut to a harmless leaf.
        let wanted = admit(&mut bot(Some(1)), &zip_message("../../evil.zip", None, 10))
            .unwrap()
            .file
            .unwrap()
            .unwrap();
        assert_eq!(wanted.name, "evil.zip");
        // Other formats still go by extension alone, whatever the type says.
        let mut pdf = document_message(1, "private", "a.pdf", 10);
        pdf["document"]["mime_type"] = json!("application/octet-stream");
        assert!(admit(&mut bot(Some(1)), &pdf).unwrap().file.unwrap().is_ok());
    }

    #[test]
    fn a_stored_zip_is_only_the_bytes_received_never_unpacked_or_runnable() {
        use std::os::unix::fs::PermissionsExt;
        let wanted = admit(&mut bot(Some(1)), &zip_message("a.zip", None, 10))
            .unwrap()
            .file
            .unwrap()
            .unwrap();
        // An empty archive still carries a local header in real files; the
        // signature check needs one.
        let bytes = b"PK\x03\x04\x14\x00rest-of-archive";
        assert!(wanted.content.matches(bytes));
        assert!(!wanted.content.matches(b"MZ\x90\x00 not a zip"));
        assert!(!wanted.content.matches(b"<html>"));
        let stored = store_file(&wanted, bytes).unwrap();
        let path = std::path::PathBuf::from(stored["path"].as_str().unwrap());
        assert_eq!(std::fs::read(&path).unwrap(), bytes);
        assert!(path.extension().is_some_and(|ext| ext == "zip"));
        assert_eq!(stored["mimeType"], "application/zip");
        assert!(stored["data"].is_null());
        let mode = std::fs::metadata(&path).unwrap().permissions().mode();
        assert_eq!(mode & 0o777, 0o600);
        // Nothing was unpacked beside it.
        let stem = path.file_stem().unwrap().to_string_lossy().to_string();
        assert!(!path.with_file_name(&stem).exists());
        std::fs::remove_file(path).unwrap();
    }

    #[test]
    fn any_document_arrives_as_an_opaque_file_with_its_caption() {
        let mut message = json!({
            "chat": { "id": 1, "type": "private" },
            "document": {
                "file_id": "doc",
                "file_name": "model.blend",
                "mime_type": "application/x-made-up",
                "file_size": 10,
            },
            "caption": "посмотри",
        });
        let incoming = admit(&mut bot(Some(1)), &message).unwrap();
        assert_eq!(incoming.text, "посмотри");
        let wanted = incoming.file.unwrap().unwrap();
        assert_eq!(wanted.name, "model.blend");
        assert_eq!((wanted.mime, wanted.content), (OPAQUE_MIME, Content::Any));
        assert_eq!(wanted.limit, MAX_DOCUMENT_BYTES);

        // No MIME at all, and no extension.
        message["document"] = json!({ "file_id": "doc", "file_name": "Makefile", "file_size": 10 });
        message["caption"] = Value::Null;
        let incoming = admit(&mut bot(Some(1)), &message).unwrap();
        assert_eq!(incoming.text, "");
        let wanted = incoming.file.unwrap().unwrap();
        assert_eq!(wanted.name, "Makefile");
        assert_eq!(wanted.mime, OPAQUE_MIME);

        // Same chat, size and name rules as every document.
        message["document"]["file_size"] = json!(MAX_DOCUMENT_BYTES + 1);
        assert_eq!(
            admit(&mut bot(Some(1)), &message).unwrap().file.unwrap().unwrap_err(),
            DOCUMENT_TOO_BIG
        );
        message["document"]["file_size"] = json!(10);
        message["chat"] = json!({ "id": 1, "type": "group" });
        assert!(admit(&mut bot(Some(1)), &message).is_none());
        message["chat"] = json!({ "id": 2, "type": "private" });
        assert!(admit(&mut bot(Some(1)), &message).is_none());
        let mut unpaired = bot(None);
        assert!(admit(&mut unpaired, &message).is_none());
        assert_eq!(unpaired.chat_id, None);

        // Kruzhki, voice and GIFs stay refused.
        for kind in ["video_note", "voice", "sticker"] {
            let mut special = json!({ "chat": { "id": 1, "type": "private" } });
            special[kind] = json!({ "file_id": "x" });
            assert_eq!(
                admit(&mut bot(Some(1)), &special).unwrap().file.unwrap().unwrap_err(),
                MEDIA_UNSUPPORTED
            );
        }
    }

    #[test]
    fn names_without_an_extension_stay_harmless() {
        assert_eq!(incoming_name("../../.ssh/id_rsa").0, "id_rsa");
        assert_eq!(incoming_name("C:\\x\\Dockerfile"), ("Dockerfile".into(), String::new()));
        assert_eq!(incoming_name("  .hidden  ").0, "document.hidden");
        assert_eq!(incoming_name("\u{202e}evil\n").0, "evil");
        assert_eq!(incoming_name("...").0, "document");
        assert_eq!(incoming_name(&"я".repeat(300)).0, "я".repeat(80));
        // A weird "extension" is part of the name, not a type.
        let (name, extension) = incoming_name(&format!("a.{}", "b".repeat(40)));
        assert!(extension.is_empty());
        assert!(name.starts_with("a.b"));
        assert_eq!(incoming_name("archive.tar.gz"), ("archive.tar.gz".into(), "gz".into()));
    }

    #[test]
    fn an_opaque_file_is_stored_as_received_never_inline_or_runnable() {
        use std::os::unix::fs::PermissionsExt;
        let wanted = document("tool", 10).unwrap();
        let bytes = b"\x7fELF\x02\x01\x01\x00binary";
        assert!(wanted.content.matches(bytes));
        assert!(!wanted.content.matches(b""));
        let stored = store_file(&wanted, bytes).unwrap();
        let path = std::path::PathBuf::from(stored["path"].as_str().unwrap());
        assert_eq!(std::fs::read(&path).unwrap(), bytes);
        assert_eq!(stored["mimeType"], OPAQUE_MIME);
        assert_eq!(stored["name"], "tool");
        assert!(stored["data"].is_null());
        let mode = std::fs::metadata(&path).unwrap().permissions().mode();
        assert_eq!(mode & 0o777, 0o600);
        std::fs::remove_file(path).unwrap();
    }

    #[test]
    fn a_senders_file_name_cannot_leave_the_attachment_folder() {
        let name = |raw| document_name(raw).unwrap().0;
        assert_eq!(name("../../.ssh/key.txt"), "key.txt");
        assert_eq!(name("C:\\temp\\a.pdf"), "a.pdf");
        assert_eq!(name("a\u{202e}fdp.\n txt"), "afdp. txt");
        assert_eq!(name(".pdf"), "document.pdf");
        assert_eq!(
            name(&format!("{}.pdf", "я".repeat(300))),
            format!("{}.pdf", "я".repeat(60))
        );
    }

    #[test]
    fn a_stored_document_keeps_its_bytes_and_extension_and_cannot_run() {
        use std::os::unix::fs::PermissionsExt;
        let wanted = document(&format!("{}.pdf", "a".repeat(300)), 10).unwrap();
        let stored = store_file(&wanted, b"%PDF-1.7").unwrap();
        let path = stored["path"].as_str().unwrap();
        assert!(path.ends_with(".pdf"));
        assert_eq!(std::fs::read(path).unwrap(), b"%PDF-1.7");
        let mode = std::fs::metadata(path).unwrap().permissions().mode();
        assert_eq!(mode & 0o777, 0o600);
        assert!(stored["data"].is_null());
        std::fs::remove_file(path).unwrap();
    }

    #[test]
    fn downloads_are_limited_in_size_content_and_path() {
        assert!(read_limited(&[0; 4][..], 4).is_ok());
        assert!(read_limited(&[0; 5][..], 4).is_err());

        assert!(Content::Jpeg.matches(&[0xff, 0xd8, 0xff]));
        assert!(Content::Pdf.matches(b"%PDF-1.7"));
        assert!(Content::Zip.matches(b"PK\x03\x04rest"));
        assert!(Content::Rtf.matches(b"{\\rtf1"));
        assert!(Content::Text.matches("привет".as_bytes()));
        assert!(!Content::Text.matches(b"MZ\0\0"));
        for content in [Content::Jpeg, Content::Pdf, Content::Zip, Content::Ole] {
            assert!(!content.matches(b"<html>"), "{content:?}");
        }

        assert!(safe_file_path("documents/file_0.pdf"));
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
        let get = || download(&url, 10, PHOTO_TIMEOUT).unwrap_err();
        assert_eq!(get(), "Telegram: HTTP 302");
        server.join().unwrap();
        // The server is gone now, so this is a transport failure.
        assert!(!get().contains("SECRET"));
    }

    /// A local stand-in for Telegram: answers each request with the next
    /// canned response (`None` hangs up without answering) and records what
    /// it was sent.
    fn fake_telegram(
        responses: Vec<Option<&'static str>>,
    ) -> (String, thread::JoinHandle<Vec<String>>) {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let base = format!("http://{}", listener.local_addr().unwrap());
        let server = thread::spawn(move || {
            let mut requests = Vec::new();
            for response in responses {
                let (mut stream, _) = listener.accept().unwrap();
                stream
                    .set_read_timeout(Some(Duration::from_secs(5)))
                    .unwrap();
                let mut request = Vec::new();
                let mut buffer = [0; 4096];
                // Read the head, then the body its Content-Length promises.
                loop {
                    let read = stream.read(&mut buffer).unwrap_or(0);
                    if read == 0 {
                        break;
                    }
                    request.extend_from_slice(&buffer[..read]);
                    let text = String::from_utf8_lossy(&request).to_string();
                    if let Some(head_end) = text.find("\r\n\r\n") {
                        let length = text[..head_end]
                            .lines()
                            .find_map(|line| {
                                line.to_ascii_lowercase()
                                    .strip_prefix("content-length:")
                                    .map(|value| value.trim().parse::<usize>().unwrap_or(0))
                            })
                            .unwrap_or(0);
                        if request.len() >= head_end + 4 + length {
                            break;
                        }
                    }
                }
                requests.push(String::from_utf8_lossy(&request).to_string());
                if let Some(body) = response {
                    let status = if body.contains("\"ok\":true") {
                        "200 OK"
                    } else if body.contains("Too Many") {
                        "429 Too Many Requests"
                    } else if body.contains("Internal") {
                        "502 Bad Gateway"
                    } else {
                        "400 Bad Request"
                    };
                    let reply = format!(
                        "HTTP/1.1 {status}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                        body.len()
                    );
                    stream.write_all(reply.as_bytes()).unwrap();
                }
            }
            requests
        });
        (base, server)
    }

    fn part(text: &str, entities: Value) -> OutgoingPart {
        serde_json::from_value(json!({ "text": text, "entities": entities })).unwrap()
    }

    const OK: Option<&str> = Some(r#"{"ok":true,"result":{"message_id":1}}"#);

    #[test]
    fn a_reply_goes_out_part_by_part_with_its_formatting() {
        let (base, server) = fake_telegram(vec![OK, OK]);
        let bold = json!([{ "type": "bold", "offset": 0, "length": 3 }]);
        let outcome = send_parts(
            &base,
            "SECRET",
            7,
            &[
                part("Hi there", bold),
                part("   ", json!([])),
                part("Second", json!([])),
            ],
        );
        assert_eq!(outcome, SendOutcome::new("sent", 2, 2, String::new()));
        let requests = server.join().unwrap();
        assert_eq!(requests.len(), 2);
        assert!(requests[0].contains("/botSECRET/sendMessage"));
        assert!(requests[0].contains(r#""entities":["#));
        assert!(requests[0].contains(r#""type":"bold""#));
        assert!(requests[1].contains(r#""text":"Second""#));
        assert!(!requests[1].contains("entities"));
    }

    #[test]
    fn a_refusal_stops_the_reply_and_says_why_without_the_token() {
        let (base, server) = fake_telegram(vec![
            OK,
            Some(
                r#"{"ok":false,"error_code":400,"description":"Bad Request: chat not found SECRET"}"#,
            ),
        ]);
        let outcome = send_parts(
            &base,
            "SECRET",
            7,
            &[
                part("one", json!([])),
                part("two", json!([])),
                part("three", json!([])),
            ],
        );
        assert_eq!(outcome.status, "rejected");
        assert_eq!((outcome.sent, outcome.total), (1, 3));
        assert!(outcome
            .reason
            .contains("HTTP 400: Bad Request: chat not found"));
        assert!(!outcome.reason.contains("SECRET"));
        assert_eq!(server.join().unwrap().len(), 2);
    }

    #[test]
    fn rate_limits_are_refusals_with_the_wait() {
        let (base, server) = fake_telegram(vec![Some(
            r#"{"ok":false,"error_code":429,"description":"Too Many Requests: retry after 5","parameters":{"retry_after":5}}"#,
        )]);
        let outcome = send_parts(&base, "T", 7, &[part("one", json!([]))]);
        assert_eq!(outcome.status, "rejected");
        assert!(outcome.reason.contains("HTTP 429"));
        assert!(outcome.reason.contains("retry after 5s"));
        server.join().unwrap();
    }

    #[test]
    fn bad_formatting_is_resent_once_as_plain_text() {
        let (base, server) = fake_telegram(vec![
            Some(
                r#"{"ok":false,"error_code":400,"description":"Bad Request: can't parse entities: bad offset"}"#,
            ),
            OK,
        ]);
        let bold = json!([{ "type": "bold", "offset": 0, "length": 99 }]);
        let outcome = send_parts(&base, "T", 7, &[part("Hi", bold)]);
        assert_eq!(outcome.status, "sent");
        let requests = server.join().unwrap();
        assert_eq!(requests.len(), 2);
        assert!(requests[0].contains("entities"));
        assert!(!requests[1].contains("entities"));
    }

    #[test]
    fn an_unanswered_send_is_unknown_and_never_repeated() {
        // The server reads the message and hangs up: it may have gone out.
        let (base, server) = fake_telegram(vec![None]);
        let outcome = send_parts(
            &base,
            "SECRET",
            7,
            &[part("one", json!([])), part("two", json!([]))],
        );
        assert_eq!(outcome.status, "unknown");
        assert_eq!((outcome.sent, outcome.total), (0, 2));
        assert!(!outcome.reason.contains("SECRET"));
        assert_eq!(server.join().unwrap().len(), 1);

        let (base, server) = fake_telegram(vec![Some(
            r#"{"ok":false,"description":"Internal Server Error"}"#,
        )]);
        let outcome = send_parts(&base, "T", 7, &[part("one", json!([]))]);
        assert_eq!(outcome.status, "unknown");
        assert!(outcome.reason.contains("HTTP 502"));
        server.join().unwrap();
    }

    #[test]
    fn an_unreachable_server_is_a_refusal() {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let base = format!("http://{}", listener.local_addr().unwrap());
        drop(listener);
        let outcome = send_parts(&base, "SECRET", 7, &[part("one", json!([]))]);
        assert_eq!(outcome.status, "rejected");
        assert!(!outcome.reason.contains("SECRET"));
    }

    #[test]
    fn an_oversized_part_is_refused_before_sending() {
        // 2100 emoji are 4200 UTF-16 units, though only 2100 chars.
        let text = "😀".repeat(2100);
        let outcome = send_parts("http://127.0.0.1:9", "T", 7, &[part(&text, json!([]))]);
        assert_eq!(outcome.status, "rejected");
        assert_eq!(outcome.sent, 0);
    }

    fn scratch(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("doi-tg-{}", uuid::Uuid::new_v4().simple()));
        std::fs::create_dir_all(&dir).unwrap();
        dir.join(name)
    }

    #[test]
    fn an_outgoing_file_is_checked_before_reading() {
        let report = scratch("Отчёт \"Q4\".pdf");
        std::fs::write(&report, b"%PDF-1.7 hello").unwrap();
        let file = outgoing_file(report.to_str().unwrap(), None).unwrap();
        assert_eq!(file.name, "Отчёт _Q4_.pdf");
        assert_eq!(file.mime, "application/pdf");
        assert!(!file.photo);

        let photo = scratch("shot.PNG");
        std::fs::write(&photo, b"\x89PNG\r\n\x1a\nxx").unwrap();
        assert!(outgoing_file(photo.to_str().unwrap(), None).unwrap().photo);

        let folder = report.parent().unwrap();
        let empty = scratch("empty.txt");
        std::fs::write(&empty, b"").unwrap();
        for (path, why) in [
            ("", "empty"),
            ("relative/file.pdf", "absolute"),
            ("/no/such/file.pdf", "no such file"),
            (folder.to_str().unwrap(), "regular file"),
            (empty.to_str().unwrap(), "empty"),
        ] {
            let error = outgoing_file(path, None).unwrap_err();
            assert!(error.contains(why), "{path}: {error}");
        }

        // A link into a private place is followed and refused.
        let home = folder.join("home");
        std::fs::create_dir_all(home.join(".ssh")).unwrap();
        std::fs::write(home.join(".ssh/id_ed25519"), b"KEY").unwrap();
        let link = folder.join("innocent.txt");
        std::os::unix::fs::symlink(home.join(".ssh/id_ed25519"), &link).unwrap();
        for path in [home.join(".ssh/id_ed25519"), link] {
            let error = outgoing_file(path.to_str().unwrap(), Some(&home)).unwrap_err();
            assert!(error.contains("never sent"), "{error}");
        }
        std::fs::remove_dir_all(folder).unwrap();
    }

    #[test]
    fn captions_are_plain_and_limited() {
        assert_eq!(caption_of(None).unwrap(), "");
        assert_eq!(caption_of(Some(" лови\u{7}\nвот ".into())).unwrap(), "лови \nвот");
        assert!(caption_of(Some("я".repeat(1024))).is_ok());
        assert!(caption_of(Some("😀".repeat(513))).is_err());
    }

    #[test]
    fn a_file_is_uploaded_once_to_the_paired_chat_as_multipart() {
        let path = scratch("notes.txt");
        std::fs::write(&path, b"hello from the mono").unwrap();
        let file = outgoing_file(path.to_str().unwrap(), None).unwrap();
        let (base, server) = fake_telegram(vec![Some(r#"{"ok":true,"result":{}}"#)]);
        let outcome = upload_file(&base, "SECRET", 42, &file, "лови");
        assert_eq!(outcome, SendOutcome::new("sent", 1, 1, String::new()));
        let requests = server.join().unwrap();
        assert_eq!(requests.len(), 1);
        let request = &requests[0];
        assert!(request.starts_with("POST /botSECRET/sendDocument "));
        assert!(request.contains("multipart/form-data; boundary=doi-"));
        assert!(request.contains("name=\"chat_id\"\r\n\r\n42\r\n"));
        assert!(request.contains("name=\"caption\"\r\n\r\nлови\r\n"));
        assert!(request.contains("name=\"document\"; filename=\"notes.txt\""));
        assert!(request.contains("hello from the mono"));
        std::fs::remove_dir_all(path.parent().unwrap()).unwrap();
    }

    #[test]
    fn a_refused_photo_goes_again_as_a_document_but_an_unknown_one_never() {
        let path = scratch("wide.jpg");
        std::fs::write(&path, b"\xff\xd8\xffjpeg").unwrap();
        let file = outgoing_file(path.to_str().unwrap(), None).unwrap();
        assert!(file.photo);

        let (base, server) = fake_telegram(vec![
            Some(r#"{"ok":false,"description":"Bad Request: PHOTO_INVALID_DIMENSIONS"}"#),
            Some(r#"{"ok":true,"result":{}}"#),
        ]);
        assert_eq!(upload_file(&base, "SECRET", 1, &file, "").status, "sent");
        let requests = server.join().unwrap();
        assert!(requests[0].starts_with("POST /botSECRET/sendPhoto "));
        assert!(requests[1].starts_with("POST /botSECRET/sendDocument "));
        assert!(!requests[0].contains("name=\"caption\""));

        // Hung up without an answer: maybe sent, so not repeated.
        let (base, server) = fake_telegram(vec![None]);
        let outcome = upload_file(&base, "SECRET", 1, &file, "");
        assert_eq!(outcome.status, "unknown");
        assert!(!outcome.reason.contains("SECRET"));
        assert_eq!(server.join().unwrap().len(), 1);
        std::fs::remove_dir_all(path.parent().unwrap()).unwrap();
    }

    #[test]
    fn telegrams_refusal_reaches_the_caller_without_the_token() {
        let path = scratch("a.txt");
        std::fs::write(&path, b"x").unwrap();
        let file = outgoing_file(path.to_str().unwrap(), None).unwrap();
        let (base, server) = fake_telegram(vec![Some(
            r#"{"ok":false,"description":"Forbidden: bot was blocked by the user SECRET"}"#,
        )]);
        let outcome = upload_file(&base, "SECRET", 1, &file, "");
        assert_eq!(outcome.status, "rejected");
        assert!(outcome.reason.contains("bot was blocked by the user"), "{}", outcome.reason);
        assert!(!outcome.reason.contains("SECRET"));
        server.join().unwrap();
        std::fs::remove_dir_all(path.parent().unwrap()).unwrap();
    }
}

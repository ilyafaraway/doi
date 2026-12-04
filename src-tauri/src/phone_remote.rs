//! Private page for a phone or another laptop.
//! The server binds to loopback and Tailscale (or an address you type).
//! It never listens on every interface, and it never calls an author server.

use std::collections::HashMap;
use std::io::{Read, Write};
use std::net::{IpAddr, Ipv4Addr, SocketAddr, TcpListener, TcpStream};
use std::path::{Path, PathBuf};
use std::sync::mpsc::{self, SyncSender};
use std::sync::{Arc, Mutex, MutexGuard};
use std::thread::{self, JoinHandle};
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use tauri::{AppHandle, Emitter, Manager, State};

const PORT: u16 = 8774;
const PAGE: &str = include_str!("phone_remote_page.html");

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Config {
    enabled: bool,
    token: String,
    #[serde(default = "awake_by_default")]
    keep_awake: bool,
    #[serde(default)]
    bind: String,
    #[serde(default)]
    project_path: String,
    #[serde(default)]
    session_id: String,
}

fn awake_by_default() -> bool {
    true
}

impl Default for Config {
    fn default() -> Self {
        Self {
            enabled: false,
            token: String::new(),
            keep_awake: true,
            bind: String::new(),
            project_path: String::new(),
            session_id: String::new(),
        }
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Status {
    enabled: bool,
    running: bool,
    port: u16,
    urls: Vec<String>,
    password: String,
    keep_awake: bool,
    awake: bool,
    bind: String,
    last_error: String,
    tailscale: bool,
    needs_tailscale: bool,
}

struct Running {
    shutdown: Arc<std::sync::atomic::AtomicBool>,
    threads: Vec<JoinHandle<()>>,
    ips: Vec<IpAddr>,
}

struct Inner {
    config: Config,
    snapshot: Value,
    pending: HashMap<String, SyncSender<Value>>,
    last_error: String,
    fails: u32,
    locked_until: Option<Instant>,
    awake: Option<std::process::Child>,
    server: Option<Running>,
    app: Option<AppHandle>,
    failed_ips: Vec<IpAddr>,
    failed_at: Option<Instant>,
}

#[derive(Clone)]
pub struct PhoneRemote {
    inner: Arc<Mutex<Inner>>,
    path: PathBuf,
    sync: Arc<Mutex<()>>,
}

fn lock(inner: &Mutex<Inner>) -> MutexGuard<'_, Inner> {
    inner.lock().unwrap_or_else(|error| error.into_inner())
}

pub fn init(app: &AppHandle) -> Result<(), String> {
    let path = app
        .path()
        .app_data_dir()
        .map_err(|error| error.to_string())?
        .join("phone-remote.json");
    let config = read_config(&path);
    let bridge = PhoneRemote {
        inner: Arc::new(Mutex::new(Inner {
            config,
            snapshot: Value::Null,
            pending: HashMap::new(),
            last_error: String::new(),
            fails: 0,
            locked_until: None,
            awake: None,
            server: None,
            app: Some(app.clone()),
            failed_ips: Vec::new(),
            failed_at: None,
        })),
        path,
        sync: Arc::new(Mutex::new(())),
    };
    app.manage(bridge.clone());
    sync_server(&bridge);
    let watched = bridge.clone();
    thread::spawn(move || loop {
        thread::sleep(Duration::from_secs(5));
        sync_server(&watched);
    });
    Ok(())
}

fn read_config(path: &Path) -> Config {
    let bytes = match std::fs::read(path) {
        Ok(bytes) => bytes,
        Err(_) => return Config::default(),
    };
    serde_json::from_slice(&bytes).unwrap_or_default()
}

fn write_config(path: &Path, config: &Config) -> Result<(), String> {
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent).map_err(|error| error.to_string())?;
    }
    let value = serde_json::to_vec_pretty(config).map_err(|error| error.to_string())?;
    write_secret(path, &value)
}

fn write_secret(path: &Path, bytes: &[u8]) -> Result<(), String> {
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        let mut file = std::fs::OpenOptions::new()
            .create(true)
            .write(true)
            .truncate(true)
            .mode(0o600)
            .open(path)
            .map_err(|error| error.to_string())?;
        file.write_all(bytes).map_err(|error| error.to_string())?;
        Ok(())
    }
    #[cfg(not(unix))]
    {
        std::fs::write(path, bytes).map_err(|error| error.to_string())
    }
}

fn new_token() -> String {
    format!(
        "{}{}",
        uuid::Uuid::new_v4().simple(),
        uuid::Uuid::new_v4().simple()
    )
}

pub(crate) fn is_tailscale(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(address) => {
            let [first, second, _, _] = address.octets();
            first == 100 && (64..128).contains(&second)
        }
        IpAddr::V6(address) => {
            let octets = address.octets();
            octets[0] == 0xfd
                && octets[1] == 0x7a
                && octets[2] == 0x11
                && octets[3] == 0x5c
                && octets[4] == 0xa1
                && octets[5] == 0xe0
        }
    }
}

fn bind_allowed(ip: IpAddr) -> bool {
    if ip.is_unspecified() {
        return false;
    }
    if ip.is_loopback() || is_tailscale(ip) {
        return true;
    }
    match ip {
        IpAddr::V4(address) => address.is_private(),
        IpAddr::V6(address) => address.is_unique_local(),
    }
}

/// Loopback, plus Tailscale when the field is empty.
/// A typed address must be Tailscale, loopback, or a private home-network IP.
pub(crate) fn listen_ips(detected: &[IpAddr], manual: &str) -> Result<Vec<IpAddr>, String> {
    let mut ips = vec![IpAddr::V4(Ipv4Addr::LOCALHOST)];
    let manual = manual.trim();
    if manual.is_empty() {
        for ip in detected {
            if is_tailscale(*ip) && !ips.contains(ip) {
                ips.push(*ip);
            }
        }
        return Ok(ips);
    }
    let ip: IpAddr = manual
        .parse()
        .map_err(|_| "Enter an IP address, for example 100.x.x.x".to_string())?;
    if !bind_allowed(ip) {
        return Err(
            "That address is public. Leave the field empty to use Tailscale, or type a private home-network address."
                .into(),
        );
    }
    if !ips.contains(&ip) {
        ips.push(ip);
    }
    Ok(ips)
}

fn detected_ips() -> Vec<IpAddr> {
    if_addrs::get_if_addrs()
        .unwrap_or_default()
        .into_iter()
        .map(|interface| interface.ip())
        .filter(|ip| !ip.is_unspecified())
        .collect()
}

fn urls_for(ips: &[IpAddr]) -> Vec<String> {
    ips.iter()
        .map(|ip| match ip {
            IpAddr::V4(address) => format!("http://{address}:{PORT}"),
            IpAddr::V6(address) => format!("http://[{address}]:{PORT}"),
        })
        .collect()
}

fn status_of(inner: &Inner) -> Status {
    let ips = inner
        .server
        .as_ref()
        .map(|server| server.ips.clone())
        .unwrap_or_default();
    let tailscale = ips.iter().any(|ip| is_tailscale(*ip));
    Status {
        enabled: inner.config.enabled,
        running: inner.server.is_some(),
        port: PORT,
        urls: if inner.server.is_some() {
            urls_for(&ips)
        } else {
            Vec::new()
        },
        password: inner.config.token.clone(),
        keep_awake: inner.config.keep_awake,
        awake: inner.awake.is_some(),
        bind: inner.config.bind.clone(),
        last_error: inner.last_error.clone(),
        tailscale,
        needs_tailscale: inner.config.enabled && inner.config.bind.trim().is_empty() && !tailscale,
    }
}

#[tauri::command]
pub fn phone_remote_status(bridge: State<'_, PhoneRemote>) -> Result<Status, String> {
    Ok(status_of(&lock(&bridge.inner)))
}

#[tauri::command]
pub fn phone_remote_configure(
    bridge: State<'_, PhoneRemote>,
    enabled: bool,
    keep_awake: bool,
    bind: String,
    regenerate: bool,
) -> Result<Status, String> {
    if !bind.trim().is_empty() {
        listen_ips(&[], &bind)?;
    }
    {
        let mut inner = lock(&bridge.inner);
        let mut config = inner.config.clone();
        config.enabled = enabled;
        config.keep_awake = keep_awake;
        config.bind = bind.trim().to_string();
        if regenerate || (config.enabled && config.token.is_empty()) {
            config.token = new_token();
        }
        write_config(&bridge.path, &config)?;
        inner.config = config;
        inner.last_error.clear();
        inner.failed_ips.clear();
        inner.failed_at = None;
    }
    sync_server(&bridge);
    Ok(status_of(&lock(&bridge.inner)))
}

#[tauri::command]
pub fn phone_remote_reply(
    bridge: State<'_, PhoneRemote>,
    id: String,
    response: Value,
) -> Result<(), String> {
    let mut inner = lock(&bridge.inner);
    if let Some(snapshot) = response.get("snapshot").filter(|value| value.is_object()) {
        let project = snapshot["projectPath"].as_str().unwrap_or("").trim();
        let session = snapshot["sessionId"].as_str().unwrap_or("").trim();
        if project.len() <= 1024
            && session.len() <= 80
            && !project.contains('\0')
            && !session.contains('\0')
            && (project != inner.config.project_path || session != inner.config.session_id)
        {
            inner.config.project_path = project.to_string();
            inner.config.session_id = session.to_string();
            let config = inner.config.clone();
            let _ = write_config(&bridge.path, &config);
        }
        inner.snapshot = snapshot.clone();
    }
    if let Some(sender) = inner.pending.remove(&id) {
        let _ = sender.send(response);
    }
    Ok(())
}

fn sync_server(bridge: &PhoneRemote) {
    let _gate = bridge
        .sync
        .lock()
        .unwrap_or_else(|error| error.into_inner());
    let (enabled, keep_awake, bind, token_ready) = {
        let inner = lock(&bridge.inner);
        (
            inner.config.enabled,
            inner.config.keep_awake,
            inner.config.bind.clone(),
            !inner.config.token.is_empty(),
        )
    };
    if !enabled || !token_ready {
        stop_server(bridge);
        set_awake(bridge, false);
        return;
    }
    let desired = match listen_ips(&detected_ips(), &bind) {
        Ok(ips) => ips,
        Err(error) => {
            lock(&bridge.inner).last_error = error;
            stop_server(bridge);
            set_awake(bridge, keep_awake);
            return;
        }
    };
    let current = lock(&bridge.inner)
        .server
        .as_ref()
        .map(|server| server.ips.clone())
        .unwrap_or_default();
    if current != desired {
        let recently_failed = {
            let inner = lock(&bridge.inner);
            inner.failed_ips == desired
                && inner
                    .failed_at
                    .is_some_and(|at| at.elapsed() < Duration::from_secs(5))
        };
        if !recently_failed {
            match start_server(bridge, &desired) {
                Ok(()) => {
                    let mut inner = lock(&bridge.inner);
                    inner.last_error.clear();
                    inner.failed_ips.clear();
                    inner.failed_at = None;
                }
                Err(error) => {
                    let mut inner = lock(&bridge.inner);
                    inner.last_error = error;
                    inner.failed_ips = desired;
                    inner.failed_at = Some(Instant::now());
                }
            }
        }
    }
    set_awake(bridge, keep_awake);
}

fn stop_server(bridge: &PhoneRemote) {
    let running = lock(&bridge.inner).server.take();
    if let Some(running) = running {
        running
            .shutdown
            .store(true, std::sync::atomic::Ordering::SeqCst);
        for thread in running.threads {
            let _ = thread.join();
        }
    }
}

fn start_server(bridge: &PhoneRemote, ips: &[IpAddr]) -> Result<(), String> {
    stop_server(bridge);
    let mut listeners = Vec::new();
    for ip in ips {
        let address = SocketAddr::new(*ip, PORT);
        match TcpListener::bind(address) {
            Ok(listener) => listeners.push((listener, *ip)),
            Err(error) => {
                return Err(format!("Cannot open {address}: {error}"));
            }
        }
    }
    let shutdown = Arc::new(std::sync::atomic::AtomicBool::new(false));
    let mut threads: Vec<JoinHandle<()>> = Vec::new();
    let bound = ips.to_vec();
    for (listener, _) in listeners {
        if let Err(error) = listener.set_nonblocking(true) {
            shutdown.store(true, std::sync::atomic::Ordering::SeqCst);
            for thread in threads {
                let _ = thread.join();
            }
            return Err(error.to_string());
        }
        let bridge = bridge.clone();
        let flag = shutdown.clone();
        threads.push(thread::spawn(move || accept_loop(listener, bridge, flag)));
    }
    lock(&bridge.inner).server = Some(Running {
        shutdown,
        threads,
        ips: bound,
    });
    Ok(())
}

fn accept_loop(
    listener: TcpListener,
    bridge: PhoneRemote,
    shutdown: Arc<std::sync::atomic::AtomicBool>,
) {
    use std::sync::atomic::Ordering::SeqCst;
    loop {
        if shutdown.load(SeqCst) {
            break;
        }
        match listener.accept() {
            Ok((stream, _)) => {
                let _ = stream.set_nonblocking(false);
                let bridge = bridge.clone();
                thread::spawn(move || handle_client(stream, &bridge));
            }
            Err(error) if error.kind() == std::io::ErrorKind::WouldBlock => {
                thread::sleep(Duration::from_millis(150));
            }
            Err(_) => break,
        }
    }
}

fn set_awake(bridge: &PhoneRemote, keep: bool) {
    let mut inner = lock(&bridge.inner);
    if !keep {
        if let Some(mut child) = inner.awake.take() {
            let _ = child.kill();
            let _ = child.wait();
        }
        return;
    }
    if inner.awake.is_some() {
        return;
    }
    match spawn_awake() {
        Ok(Some(child)) => inner.awake = Some(child),
        Ok(None) => {}
        Err(error) => inner.last_error = error,
    }
}

fn spawn_awake() -> Result<Option<std::process::Child>, String> {
    #[cfg(target_os = "macos")]
    {
        use std::process::{Command, Stdio};
        let child = Command::new("caffeinate")
            .args(["-i", "-m", "-s", "-w", &std::process::id().to_string()])
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
            .map_err(|error| format!("Could not keep the Mac awake: {error}"))?;
        Ok(Some(child))
    }
    #[cfg(not(target_os = "macos"))]
    {
        Ok(None)
    }
}

struct Request {
    method: String,
    path: String,
    headers: HashMap<String, String>,
    body: String,
}

fn read_request(stream: &mut TcpStream) -> Result<Request, String> {
    stream
        .set_read_timeout(Some(Duration::from_secs(8)))
        .map_err(|error| error.to_string())?;
    let mut buf = Vec::new();
    let mut tmp = [0_u8; 1024];
    let header_end = loop {
        if buf.len() > 8_192 {
            return Err("Request is too large".into());
        }
        let read = stream.read(&mut tmp).map_err(|error| error.to_string())?;
        if read == 0 {
            return Err("Connection closed".into());
        }
        buf.extend_from_slice(&tmp[..read]);
        if let Some(position) = find_subsequence(&buf, b"\r\n\r\n") {
            break position;
        }
    };
    let header_text = String::from_utf8_lossy(&buf[..header_end]).into_owned();
    let mut lines = header_text.split("\r\n");
    let request_line = lines.next().unwrap_or("");
    let mut parts = request_line.split_whitespace();
    let method = parts.next().unwrap_or("").to_string();
    let path = parts
        .next()
        .unwrap_or("/")
        .split('?')
        .next()
        .unwrap_or("/")
        .to_string();
    let mut headers = HashMap::new();
    for line in lines {
        if let Some((name, value)) = line.split_once(':') {
            headers.insert(name.trim().to_ascii_lowercase(), value.trim().to_string());
        }
    }
    let length = headers
        .get("content-length")
        .and_then(|value| value.parse::<usize>().ok())
        .unwrap_or(0);
    if length > 64_000 {
        return Err("Request is too large".into());
    }
    if headers.contains_key("transfer-encoding") {
        return Err("Chunked requests are not supported".into());
    }
    while buf.len() < header_end + 4 + length {
        let read = stream.read(&mut tmp).map_err(|error| error.to_string())?;
        if read == 0 {
            break;
        }
        buf.extend_from_slice(&tmp[..read]);
        if buf.len() > header_end + 4 + length + 8_192 {
            return Err("Request is too large".into());
        }
    }
    let start = header_end + 4;
    let end = (start + length).min(buf.len());
    let body = String::from_utf8_lossy(&buf[start..end]).into_owned();
    Ok(Request {
        method,
        path,
        headers,
        body,
    })
}

fn find_subsequence(haystack: &[u8], needle: &[u8]) -> Option<usize> {
    haystack
        .windows(needle.len())
        .position(|window| window == needle)
}

fn header<'a>(request: &'a Request, name: &str) -> &'a str {
    request.headers.get(name).map(String::as_str).unwrap_or("")
}

fn cookie<'a>(request: &'a Request, name: &str) -> &'a str {
    for part in header(request, "cookie").split(';') {
        let part = part.trim();
        if let Some(value) = part.strip_prefix(&format!("{name}=")) {
            return value.trim();
        }
    }
    ""
}

fn same_secret(left: &str, right: &str) -> bool {
    if left.is_empty() || right.is_empty() {
        return false;
    }
    let left = Sha256::digest(left.as_bytes());
    let right = Sha256::digest(right.as_bytes());
    let mut diff = 0_u8;
    for (a, b) in left.iter().zip(right.iter()) {
        diff |= a ^ b;
    }
    diff == 0
}

fn percent_decode(input: &str) -> String {
    let bytes = input.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut index = 0;
    while index < bytes.len() {
        match bytes[index] {
            b'+' => {
                out.push(b' ');
                index += 1;
            }
            b'%' if index + 2 < bytes.len() => {
                let hex = &input[index + 1..index + 3];
                if let Ok(byte) = u8::from_str_radix(hex, 16) {
                    out.push(byte);
                    index += 3;
                } else {
                    out.push(bytes[index]);
                    index += 1;
                }
            }
            byte => {
                out.push(byte);
                index += 1;
            }
        }
    }
    String::from_utf8_lossy(&out).into_owned()
}

fn form_password(body: &str) -> String {
    for pair in body.split('&') {
        if let Some(value) = pair.strip_prefix("password=") {
            return percent_decode(value);
        }
    }
    String::new()
}

fn write_response(
    stream: &mut TcpStream,
    status: u16,
    reason: &str,
    content_type: &str,
    body: &str,
    extra: &str,
) {
    let bytes = body.as_bytes();
    let header = format!(
        "HTTP/1.1 {status} {reason}\r\nContent-Type: {content_type}; charset=utf-8\r\nContent-Length: {}\r\nConnection: close\r\nCache-Control: no-store\r\nX-Content-Type-Options: nosniff\r\nReferrer-Policy: no-referrer\r\n{extra}\r\n",
        bytes.len()
    );
    let _ = stream.write_all(header.as_bytes());
    let _ = stream.write_all(bytes);
}

fn login_page(failed: bool) -> String {
    let message = if failed {
        "<p class=\"error\">Неверный пароль.</p>"
    } else {
        ""
    };
    format!(
        r#"<!DOCTYPE html>
<html lang="ru"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>MonoCode</title>
<style>
body {{ margin: 0; font: 16px/1.4 -apple-system, sans-serif; background: #141414; color: #f3f3f3; }}
main {{ max-width: 24rem; margin: 0 auto; padding: 2rem 1rem; }}
input, button {{ font: inherit; width: 100%; box-sizing: border-box; margin-top: 0.6rem; border-radius: 12px; padding: 0.8rem; }}
input {{ border: 1px solid #333; background: #1c1c1c; color: inherit; }}
button {{ border: 0; background: #2f6fed; color: white; }}
.error {{ color: #ffb4b4; }}
</style></head><body><main>
<h1>MonoCode</h1>
<p>Введите пароль с компьютера.</p>
{message}
<form method="post" action="/login">
<input type="password" name="password" autocomplete="current-password" autofocus>
<button type="submit">Войти</button>
</form>
</main></body></html>"#
    )
}

fn json_response(value: &Value) -> String {
    serde_json::to_string(value).unwrap_or_else(|_| "{\"ok\":false}".into())
}

fn known_action(action: &str) -> bool {
    matches!(
        action,
        "state" | "send" | "use" | "new" | "stop" | "approve" | "answer"
    )
}

fn checked_action(action: &str, body: &Value) -> Result<(), String> {
    if !known_action(action) {
        return Err("Неизвестная команда".into());
    }
    if action == "send" {
        let text = body["text"].as_str().unwrap_or("");
        if text.chars().count() > 100_000 {
            return Err("Слишком длинное сообщение".into());
        }
    }
    if action == "use" {
        let path = body["path"].as_str().unwrap_or("");
        if path.len() > 1024 || path.contains('\0') {
            return Err("Некорректная папка".into());
        }
    }
    if action == "approve" {
        match body["decision"].as_str() {
            Some("allow" | "deny") => {}
            _ => return Err("Неизвестное решение".into()),
        }
    }
    let option = body["optionId"].as_str().unwrap_or("");
    if option.len() > 200 {
        return Err("Некорректный ответ".into());
    }
    Ok(())
}

fn ask_desktop(bridge: &PhoneRemote, action: &str, body: &Value) -> Result<Value, String> {
    checked_action(action, body)?;
    let id = uuid::Uuid::new_v4().to_string();
    let (sender, receiver) = mpsc::sync_channel(1);
    let (app, payload) = {
        let mut inner = lock(&bridge.inner);
        if inner.pending.len() >= 8 {
            return Err("Слишком много запросов. Подождите.".into());
        }
        let app = inner.app.clone().ok_or("Окно MonoCode недоступно")?;
        let payload = json!({
            "id": id,
            "action": action,
            "text": body.get("text").and_then(Value::as_str).unwrap_or(""),
            "path": body.get("path").and_then(Value::as_str).unwrap_or(""),
            "decision": body.get("decision").and_then(Value::as_str).unwrap_or(""),
            "optionId": body.get("optionId").and_then(Value::as_str).unwrap_or(""),
            "skip": body.get("skip").and_then(Value::as_bool).unwrap_or(false),
            "projectPath": inner.config.project_path,
            "sessionId": inner.config.session_id,
        });
        inner.pending.insert(id.clone(), sender);
        (app, payload)
    };
    let label = target_label(&app).inspect_err(|_| {
        lock(&bridge.inner).pending.remove(&id);
    })?;
    if app
        .emit_to(&label, "monocode-phone-remote-request", &payload)
        .is_err()
    {
        lock(&bridge.inner).pending.remove(&id);
        return Err("Окно MonoCode недоступно".into());
    }
    let response = receiver.recv_timeout(Duration::from_secs(25));
    lock(&bridge.inner).pending.remove(&id);
    response.map_err(|_| "Компьютер не ответил. Проверьте, что MonoCode открыт.".to_string())
}

fn target_label(app: &AppHandle) -> Result<String, String> {
    let windows = crate::window::workspace_windows(app);
    let window = windows
        .iter()
        .find(|window| window.is_focused().unwrap_or(false))
        .or_else(|| windows.first())
        .ok_or("Окно MonoCode закрыто. Откройте программу на компьютере.")?;
    Ok(window.label().to_string())
}

fn cached_or_error(bridge: &PhoneRemote, error: String) -> Value {
    let snapshot = lock(&bridge.inner).snapshot.clone();
    json!({
        "ok": false,
        "error": error,
        "stale": true,
        "snapshot": if snapshot.is_object() { snapshot } else { json!({}) },
    })
}

fn handle_client(mut stream: TcpStream, bridge: &PhoneRemote) {
    let request = match read_request(&mut stream) {
        Ok(request) => request,
        Err(_) => {
            write_response(
                &mut stream,
                400,
                "Bad Request",
                "text/plain",
                "Bad request",
                "",
            );
            return;
        }
    };
    let token = lock(&bridge.inner).config.token.clone();
    let authed = same_secret(cookie(&request, "mc"), &token);
    if request.method == "POST" && request.path == "/login" {
        let mut inner = lock(&bridge.inner);
        if inner
            .locked_until
            .is_some_and(|until| until > Instant::now())
        {
            drop(inner);
            write_response(
                &mut stream,
                429,
                "Too Many Requests",
                "text/html",
                &login_page(true),
                "",
            );
            return;
        }
        let password = form_password(&request.body);
        if same_secret(&password, &inner.config.token) {
            inner.fails = 0;
            inner.locked_until = None;
            let cookie = format!(
                "Set-Cookie: mc={}; HttpOnly; SameSite=Strict; Path=/; Max-Age=31536000\r\n",
                inner.config.token
            );
            drop(inner);
            write_response(
                &mut stream,
                303,
                "See Other",
                "text/plain",
                "",
                &format!("Location: /\r\n{cookie}"),
            );
            return;
        }
        inner.fails = inner.fails.saturating_add(1);
        if inner.fails >= 8 {
            inner.locked_until = Some(Instant::now() + Duration::from_secs(60));
            inner.fails = 0;
        }
        drop(inner);
        write_response(
            &mut stream,
            401,
            "Unauthorized",
            "text/html",
            &login_page(true),
            "",
        );
        return;
    }
    if request.path == "/" && request.method == "GET" {
        if authed {
            write_response(&mut stream, 200, "OK", "text/html", PAGE, "");
        } else {
            write_response(&mut stream, 200, "OK", "text/html", &login_page(false), "");
        }
        return;
    }
    if request.path == "/api/state" || request.path == "/api/command" {
        if !authed {
            write_response(
                &mut stream,
                401,
                "Unauthorized",
                "application/json",
                &json_response(&json!({"ok": false, "error": "Нужен пароль"})),
                "",
            );
            return;
        }
        let body = if request.path == "/api/state" {
            json!({"action": "state"})
        } else if let Ok(value) = serde_json::from_str::<Value>(&request.body) {
            value
        } else {
            write_response(
                &mut stream,
                400,
                "Bad Request",
                "application/json",
                &json_response(&json!({"ok": false, "error": "Некорректный запрос"})),
                "",
            );
            return;
        };
        let action = if request.path == "/api/state" {
            "state".to_string()
        } else {
            body["action"].as_str().unwrap_or("").to_string()
        };
        let result = match ask_desktop(bridge, &action, &body) {
            Ok(value) => value,
            Err(error) => cached_or_error(bridge, error),
        };
        write_response(
            &mut stream,
            200,
            "OK",
            "application/json",
            &json_response(&result),
            "",
        );
        return;
    }
    write_response(&mut stream, 404, "Not Found", "text/plain", "Not found", "");
}

#[cfg(test)]
mod tests {
    use super::*;

    fn bridge(token: &str) -> PhoneRemote {
        PhoneRemote {
            inner: Arc::new(Mutex::new(Inner {
                config: Config {
                    enabled: true,
                    token: token.to_string(),
                    ..Config::default()
                },
                snapshot: Value::Null,
                pending: HashMap::new(),
                last_error: String::new(),
                fails: 0,
                locked_until: None,
                awake: None,
                server: None,
                app: None,
                failed_ips: Vec::new(),
                failed_at: None,
            })),
            path: std::env::temp_dir().join(format!("phone-remote-test-{}", uuid::Uuid::new_v4())),
            sync: Arc::new(Mutex::new(())),
        }
    }

    fn exchange(bridge: &PhoneRemote, raw: &str) -> String {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        let bridge = bridge.clone();
        let server = thread::spawn(move || {
            let (stream, _) = listener.accept().unwrap();
            handle_client(stream, &bridge);
        });
        let mut client = TcpStream::connect(("127.0.0.1", port)).unwrap();
        client.write_all(raw.as_bytes()).unwrap();
        let _ = client.shutdown(std::net::Shutdown::Write);
        let mut body = String::new();
        client.read_to_string(&mut body).unwrap();
        server.join().unwrap();
        body
    }

    #[test]
    fn listen_targets_skip_public_and_lan_until_asked() {
        let detected = [
            "8.8.8.8".parse().unwrap(),
            "192.168.1.20".parse().unwrap(),
            "100.64.0.5".parse().unwrap(),
            "0.0.0.0".parse().unwrap(),
        ];
        let ips = listen_ips(&detected, "").unwrap();
        assert_eq!(
            ips,
            vec![
                IpAddr::V4(Ipv4Addr::LOCALHOST),
                "100.64.0.5".parse().unwrap(),
            ]
        );
        assert!(listen_ips(&[], "8.8.8.8").is_err());
        assert!(listen_ips(&[], "0.0.0.0").is_err());
        let home = listen_ips(&[], "192.168.1.20").unwrap();
        assert!(home.contains(&"192.168.1.20".parse().unwrap()));
        let tailscale = "fd7a:115c:a1e0::1".parse().unwrap();
        assert!(is_tailscale(tailscale));
        assert!(!is_tailscale("2001:db8::1".parse().unwrap()));
    }

    #[test]
    fn password_gates_the_page_and_is_not_echoed() {
        let token = "0123456789abcdef0123456789abcdef";
        let remote = bridge(token);
        let open = exchange(&remote, "GET / HTTP/1.1\r\nHost: localhost\r\n\r\n");
        assert!(open.contains("200"));
        assert!(open.contains("Введите пароль"));
        assert!(!open.contains(token));

        let bad_body = "password=wrong-password-xyz";
        let bad = exchange(
            &remote,
            &format!(
                "POST /login HTTP/1.1\r\nHost: localhost\r\nContent-Type: application/x-www-form-urlencoded\r\nContent-Length: {}\r\n\r\n{bad_body}",
                bad_body.len()
            ),
        );
        assert!(bad.contains("401"));
        assert!(!bad.contains("wrong-password-xyz"));
        assert!(!bad.contains("Set-Cookie"));

        let good = exchange(
            &remote,
            &format!(
                "POST /login HTTP/1.1\r\nHost: localhost\r\nContent-Type: application/x-www-form-urlencoded\r\nContent-Length: {}\r\n\r\npassword={token}",
                9 + token.len()
            ),
        );
        assert!(good.contains("303"));
        assert!(good.contains(&format!("Set-Cookie: mc={token}")));

        let denied = exchange(
            &remote,
            "GET /api/state HTTP/1.1\r\nHost: localhost\r\n\r\n",
        );
        assert!(denied.contains("401"));
        assert!(denied.contains("Нужен пароль"));

        let allowed = exchange(
            &remote,
            &format!("GET /api/state HTTP/1.1\r\nHost: localhost\r\nCookie: mc={token}\r\n\r\n"),
        );
        assert!(allowed.contains("200"));
        assert!(!allowed.contains(token));
        assert!(allowed.contains("недоступно") || allowed.contains("закрыто"));
    }

    #[test]
    fn secret_file_is_owner_only() {
        let path = std::env::temp_dir().join(format!("phone-remote-{}", uuid::Uuid::new_v4()));
        write_secret(&path, b"{\"token\":\"hidden\"}").unwrap();
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mode = std::fs::metadata(&path).unwrap().permissions().mode();
            assert_eq!(mode & 0o777, 0o600);
        }
        let _ = std::fs::remove_file(path);
    }
}

//! doi fork: shows `.html` files from the explorer as pages and `.pdf` files
//! as documents. Files are served from disk through the `monofile` scheme, so
//! a page's relative styles, scripts and images resolve like on a web server.
//! Only folders the app opened a preview for are served.

use std::path::{Component, Path, PathBuf};
use std::sync::Mutex;

use tauri::{AppHandle, Manager, State};

/// Scheme that serves project files to the preview frames.
pub const SCHEME: &str = "monofile";

/// Folders whose files a preview may load. Grows as previews open; it only
/// ever holds folders the user already opened in the app.
#[derive(Default)]
pub struct PreviewRoots(Mutex<Vec<PathBuf>>);

/// A page runs in a sandbox with an opaque origin: it cannot reach the app or
/// read files with `fetch`, only load its own styles, scripts, images and
/// fonts from the folder, plus public resources from the web like a browser.
const PAGE_CSP: &str = "sandbox allow-scripts allow-modals; default-src 'none'; \
    script-src 'unsafe-inline' 'unsafe-eval' monofile: http://monofile.localhost https:; \
    style-src 'unsafe-inline' monofile: http://monofile.localhost https:; \
    img-src data: blob: monofile: http://monofile.localhost https:; \
    font-src data: monofile: http://monofile.localhost https:; \
    media-src data: blob: monofile: http://monofile.localhost https:; \
    worker-src blob:; connect-src https: wss:; frame-src https:; \
    form-action 'none'; base-uri 'self' monofile: http://monofile.localhost";

/// Sends web links to the default browser instead of the preview frame.
const PAGE_BOOTSTRAP: &str = r#"<script>(function(){document.addEventListener("click",function(e){var a=e.target&&e.target.closest?e.target.closest("a[href]"):null,u;if(!a||parent===window)return;try{u=new URL(a.getAttribute("href"),document.baseURI);}catch(x){return;}if(!/^https?:$/.test(u.protocol))return;e.preventDefault();if(e.isTrusted)parent.postMessage({type:"monocode:open-link",url:u.href},"*");},true);})();</script>"#;

/// Lets the next preview load files from `root` and everything below it.
#[tauri::command(async)]
pub fn file_preview_allow(roots: State<'_, PreviewRoots>, root: String) -> Result<(), String> {
    let root = std::fs::canonicalize(&root).map_err(|e| e.to_string())?;
    if !root.is_dir() {
        return Err("Not a folder".into());
    }
    if root.parent().is_none() {
        return Err("Refusing to preview from the filesystem root".into());
    }
    // A page opened from `~` would otherwise reach every file in the home folder.
    let home = std::env::var_os("HOME")
        .or_else(|| std::env::var_os("USERPROFILE"))
        .and_then(|home| std::fs::canonicalize(home).ok());
    if home.as_deref() == Some(root.as_path()) {
        return Err("Refusing to preview from the home folder".into());
    }
    let mut list = roots.0.lock().map_err(|e| e.to_string())?;
    if !list.iter().any(|known| known == &root) {
        list.push(root);
    }
    Ok(())
}

/// Serves `<scheme>://localhost/<absolute path>`.
pub fn serve<R: tauri::Runtime>(
    app: &AppHandle<R>,
    request: &tauri::http::Request<Vec<u8>>,
) -> tauri::http::Response<Vec<u8>> {
    let not_found = || {
        tauri::http::Response::builder()
            .status(404)
            .body(Vec::new())
            .unwrap_or_default()
    };
    if request.method() != tauri::http::Method::GET {
        return not_found();
    }
    let Some(path) = request_path(request.uri().path()) else {
        return not_found();
    };
    let Ok(path) = std::fs::canonicalize(&path) else {
        return not_found();
    };
    let allowed = app
        .try_state::<PreviewRoots>()
        .and_then(|roots| roots.0.lock().ok().map(|list| list.clone()))
        .is_some_and(|list| list.iter().any(|root| path.starts_with(root)));
    if !allowed || !path.is_file() {
        return not_found();
    }
    let Ok(bytes) = std::fs::read(&path) else {
        return not_found();
    };
    let mime = mime_for(&path);
    let mut response = tauri::http::Response::builder()
        .status(200)
        .header("Content-Type", mime)
        .header("Cache-Control", "no-store")
        .header("X-Content-Type-Options", "nosniff")
        // Module scripts and fonts are loaded in CORS mode from the page's
        // opaque origin.
        .header("Access-Control-Allow-Origin", "*");
    let body = if mime.starts_with("text/html") {
        response = response.header("Content-Security-Policy", PAGE_CSP);
        with_bootstrap(&String::from_utf8_lossy(&bytes)).into_bytes()
    } else if mime == "application/pdf" {
        // The built-in PDF viewer does not run in a sandbox.
        bytes
    } else {
        response = response.header("Content-Security-Policy", PAGE_CSP);
        bytes
    };
    response.body(body).unwrap_or_else(|_| not_found())
}

/// The file path a request names, or None for anything that is not a plain
/// absolute path (`..`, odd encodings).
fn request_path(raw: &str) -> Option<PathBuf> {
    let decoded = percent_decode(raw)?;
    #[cfg(windows)]
    let decoded = decoded.trim_start_matches('/').to_string();
    let path = PathBuf::from(decoded);
    if !path.is_absolute()
        || path
            .components()
            .any(|part| matches!(part, Component::ParentDir | Component::CurDir))
    {
        return None;
    }
    Some(path)
}

fn percent_decode(value: &str) -> Option<String> {
    let bytes = value.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut index = 0;
    while index < bytes.len() {
        if bytes[index] == b'%' {
            let high = (*bytes.get(index + 1)? as char).to_digit(16)?;
            let low = (*bytes.get(index + 2)? as char).to_digit(16)?;
            out.push((high * 16 + low) as u8);
            index += 3;
        } else {
            out.push(bytes[index]);
            index += 1;
        }
    }
    let text = String::from_utf8(out).ok()?;
    (!text.contains('\0')).then_some(text)
}

fn mime_for(path: &Path) -> &'static str {
    let extension = path
        .extension()
        .and_then(|value| value.to_str())
        .map(str::to_ascii_lowercase)
        .unwrap_or_default();
    match extension.as_str() {
        "html" | "htm" | "xhtml" => "text/html; charset=utf-8",
        "css" => "text/css; charset=utf-8",
        "js" | "mjs" | "cjs" => "text/javascript; charset=utf-8",
        "json" | "map" => "application/json",
        "txt" | "md" | "csv" => "text/plain; charset=utf-8",
        "svg" => "image/svg+xml",
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "gif" => "image/gif",
        "webp" => "image/webp",
        "avif" => "image/avif",
        "bmp" => "image/bmp",
        "ico" => "image/x-icon",
        "woff" => "font/woff",
        "woff2" => "font/woff2",
        "ttf" => "font/ttf",
        "otf" => "font/otf",
        "mp4" | "m4v" => "video/mp4",
        "webm" => "video/webm",
        "mov" => "video/quicktime",
        "mp3" => "audio/mpeg",
        "wav" => "audio/wav",
        "ogg" => "audio/ogg",
        "wasm" => "application/wasm",
        "pdf" => "application/pdf",
        _ => "application/octet-stream",
    }
}

/// Inserts the bootstrap at the start of `<head>`, else after `<html>` or the
/// doctype, never before the doctype (that would switch to quirks mode).
fn with_bootstrap(body: &str) -> String {
    let lower = body.to_ascii_lowercase();
    let at = tag_end(&lower, "<head")
        .or_else(|| tag_end(&lower, "<html"))
        .or_else(|| {
            let start = lower.len() - lower.trim_start().len();
            lower[start..]
                .starts_with("<!doctype")
                .then(|| lower[start..].find('>').map(|end| start + end + 1))
                .flatten()
        })
        .unwrap_or(0);
    let mut page = String::with_capacity(body.len() + PAGE_BOOTSTRAP.len());
    page.push_str(&body[..at]);
    page.push_str(PAGE_BOOTSTRAP);
    page.push_str(&body[at..]);
    page
}

fn tag_end(lower: &str, name: &str) -> Option<usize> {
    let mut from = 0;
    while let Some(found) = lower[from..].find(name) {
        let start = from + found;
        let next = start + name.len();
        match lower.as_bytes().get(next) {
            Some(b'>' | b'/') | Some(b' ' | b'\t' | b'\n' | b'\r' | b'\x0c') => {
                return lower[next..].find('>').map(|end| next + end + 1);
            }
            _ => from = next,
        }
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;

    #[cfg(unix)]
    #[test]
    fn request_paths_decode_and_reject_traversal() {
        assert_eq!(
            request_path("/Users/me/my%20site/index.html"),
            Some(PathBuf::from("/Users/me/my site/index.html"))
        );
        assert_eq!(
            request_path("/Users/me/%D1%81%D0%B0%D0%B9%D1%82.html"),
            Some(PathBuf::from("/Users/me/сайт.html"))
        );
        assert_eq!(request_path("/Users/me/../secret"), None);
        assert_eq!(request_path("/Users/me/%2e%2e/secret"), None);
        assert_eq!(request_path("/Users/me/%zz"), None);
        assert_eq!(request_path("relative/path"), None);
    }

    #[test]
    fn pages_get_the_link_bootstrap_after_the_doctype() {
        let page = with_bootstrap("<!doctype html><html><head><title>x</title></head></html>");
        assert!(page.starts_with("<!doctype html><html><head><script>"));
        let page = with_bootstrap("<p>fragment</p>");
        assert!(page.starts_with("<script>"));
    }

    #[test]
    fn mime_types_follow_the_extension() {
        assert_eq!(mime_for(Path::new("/a/b.PDF")), "application/pdf");
        assert_eq!(mime_for(Path::new("/a/b.htm")), "text/html; charset=utf-8");
        assert_eq!(mime_for(Path::new("/a/b")), "application/octet-stream");
    }
}

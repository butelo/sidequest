use serde::Serialize;
use std::borrow::Cow;
use std::collections::HashMap;
use std::fs;
use std::io::{BufRead, BufReader, Read, Write};
use std::path::{Component, Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};
use tauri::ipc::{Channel, Response};
use tauri::{AppHandle, Manager, State, UriSchemeContext};

const MAX_TEXT_BYTES: u64 = 8 * 1024 * 1024;
const MAX_BINARY_BYTES: u64 = 64 * 1024 * 1024;
const MAX_SEARCH_RESULTS: usize = 200;
const MAX_SEARCH_VISITS: usize = 100_000;
const MAX_CURSOR_PROMPT_BYTES: usize = 600_000;
const MAX_CURSOR_STDERR_BYTES: usize = 64 * 1024;
const CURSOR_CLI_HELP: &str =
    "Install the Cursor Agent CLI and sign in once with `cursor-agent login`.";

/// Folders the user has explicitly opened this session. Every file command
/// resolves the real path first and refuses anything outside one of these
/// roots, so a crafted link in a document cannot reach the rest of the disk.
struct AllowedRoots(Mutex<Vec<PathBuf>>);

/// Short-lived roots used by the sandboxed HTML renderer. Each HTML view gets
/// a session id; the custom protocol only serves files under that session's
/// workspace root. Root-relative asset URLs fall back to the active session.
struct HtmlSessions {
    roots: Mutex<HashMap<String, PathBuf>>,
    active: Mutex<Option<String>>,
    counter: AtomicU64,
}

impl HtmlSessions {
    fn new() -> Self {
        Self {
            roots: Mutex::new(HashMap::new()),
            active: Mutex::new(None),
            counter: AtomicU64::new(1),
        }
    }
}

const HTML_RENDER_CSP: &str = "default-src 'self' data: blob:; script-src 'self' 'unsafe-inline' 'unsafe-eval' blob:; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob: https:; font-src 'self' data: blob: https:; media-src 'self' data: blob: https:; connect-src 'self'; worker-src 'self' blob:; frame-src 'self' data: blob:; object-src 'none'; base-uri 'self'; form-action 'none'";

const HTML_BRIDGE: &str = r##"
(() => {
  const TOKEN = "__TOKEN__";
  const post = window.parent.postMessage.bind(window.parent);
  try { delete window.__TAURI_INTERNALS__; } catch (error) {}
  try { delete window.__TAURI__; } catch (error) {}
  try { delete window.ipc; } catch (error) {}
  try { window.__TAURI_INTERNALS__ = undefined; } catch (error) {}
  const send = (payload) => {
    try { post({ ...payload, token: TOKEN }, "*"); } catch (error) {}
  };
  const readSelection = () => {
    const selection = document.getSelection();
    if (!selection || selection.isCollapsed || !selection.rangeCount) {
      return { text: "", rect: null };
    }
    const range = selection.getRangeAt(0);
    const rects = range.getClientRects();
    const rect = rects[rects.length - 1] || range.getBoundingClientRect();
    if (!rect) return { text: "", rect: null };
    let caret = null;
    try {
      const caretRange = document.createRange();
      caretRange.setStart(selection.focusNode, selection.focusOffset);
      caretRange.collapse(true);
      const caretRect = caretRange.getBoundingClientRect();
      if (caretRect) {
        caret = {
          left: caretRect.left,
          top: caretRect.top,
          right: caretRect.left,
          bottom: caretRect.bottom
        };
      }
    } catch (error) {}
    return {
      text: selection.toString(),
      rect: {
        left: rect.left,
        top: rect.top,
        right: rect.right,
        bottom: rect.bottom
      },
      caret
    };
  };
  let timer = 0;
  const normalizeWithMap = (value) => {
    let text = "";
    const map = [];
    let pendingSpace = false;
    for (let index = 0; index < value.length; index += 1) {
      const char = value[index];
      if (/\s/.test(char)) {
        pendingSpace = true;
        continue;
      }
      if (pendingSpace && text) {
        text += " ";
        map.push(index);
      }
      pendingSpace = false;
      const lower = char.toLowerCase();
      text += lower;
      for (let offset = 0; offset < lower.length; offset += 1) map.push(index);
    }
    return { text, map };
  };
  const findPinPoint = (quote) => {
    const candidates = [];
    const lines = String(quote || "").split(/\r?\n/);
    for (const line of lines.slice(0, 6)) {
      const clean = line.trim();
      if (clean.length >= 6 && !candidates.includes(clean)) candidates.push(clean);
    }
    candidates.push(String(quote || ""));
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    const nodes = [];
    let text = "";
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const parent = node.parentElement;
      if (parent && parent.closest("script,style,textarea,svg,[data-sidequest-pin]")) continue;
      const value = node.nodeValue || "";
      if (!value) continue;
      nodes.push({ node, start: text.length, end: text.length + value.length });
      text += value;
    }
    const source = normalizeWithMap(text);
    for (const candidate of candidates) {
      const needle = normalizeWithMap(candidate).text.trim();
      if (needle.length < 4) continue;
      const index = source.text.indexOf(needle);
      if (index === -1) continue;
      const raw = source.map[index];
      for (const entry of nodes) {
        if (raw >= entry.start && raw < entry.end) {
          return { node: entry.node, offset: raw - entry.start };
        }
      }
    }
    return null;
  };
  let pinsMarked = false;
  let pendingPinFocus = null;
  const focusPin = (id) => {
    for (const pin of document.querySelectorAll("[data-sidequest-pin]")) {
      if (pin.getAttribute("data-sidequest-pin") !== String(id)) continue;
      try {
        pin.scrollIntoView({ block: "center", behavior: "smooth" });
      } catch (error) {}
      pin.style.boxShadow = "0 0 0 4px rgba(154, 52, 18, 0.32)";
      setTimeout(() => {
        pin.style.boxShadow = "";
      }, 1600);
      return true;
    }
    if (pinsMarked) {
      send({ type: "sidequest:pin-missing", id: String(id || "") });
    } else {
      pendingPinFocus = String(id || "");
    }
    return false;
  };
  const markPins = (pins) => {
    if (!document.body) {
      document.addEventListener("DOMContentLoaded", () => markPins(pins), { once: true });
      return;
    }
    pinsMarked = true;
    for (const old of document.querySelectorAll("[data-sidequest-pin]")) old.remove();


    for (const pin of Array.isArray(pins) ? pins : []) {
      const point = findPinPoint(pin.quote);
      if (!point) continue;
      const button = document.createElement("button");
      button.type = "button";
      button.setAttribute("data-sidequest-pin", String(pin.id || ""));
      button.textContent = String(pin.ordinal || 1);
      button.title = String(pin.title || "Open the conversation");
      button.setAttribute(
        "style",
        "display:inline-flex;align-items:center;justify-content:center;min-width:17px;height:17px;padding:0 4px;margin:0 3px;border:1px solid #9a3412;border-radius:999px;background:#9a3412;color:#fffdfa;font:650 10px/1 -apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif;vertical-align:super;cursor:pointer;user-select:none;-webkit-user-select:none;"
      );
      try {
        const link = point.node.parentElement && point.node.parentElement.closest
          ? point.node.parentElement.closest("a[href]")
          : null;
        if (link && link.parentNode) {
          link.insertAdjacentElement("afterend", button);
        } else {
          const range = document.createRange();
          range.setStart(point.node, point.offset);
          range.collapse(true);
          range.insertNode(button);
        }
      } catch (error) {}
    }
    if (pendingPinFocus !== null) {
      const id = pendingPinFocus;
      pendingPinFocus = null;
      focusPin(id);
    }
  };
  const readDocumentText = () => {
    if (!document.body) return "";
    const pins = [...document.querySelectorAll("[data-sidequest-pin]")];
    const previous = pins.map((pin) => pin.style.display);
    for (const pin of pins) pin.style.display = "none";
    const text = document.body.innerText || "";
    pins.forEach((pin, index) => {
      pin.style.display = previous[index];
    });
    return text;
  };
  const scheduleSelection = () => {
    clearTimeout(timer);
    timer = setTimeout(() => {
      const selection = readSelection();
      send({ type: "sidequest:selection", ...selection });
    }, 70);
  };
  document.addEventListener("selectionchange", scheduleSelection);
  document.addEventListener("mouseup", scheduleSelection, true);
  document.addEventListener("keyup", scheduleSelection, true);
  document.addEventListener("scroll", () => {
    if (document.getSelection()?.toString().trim()) scheduleSelection();
  }, true);
  document.addEventListener("contextmenu", (event) => {
    event.preventDefault();
    const selection = readSelection();
    send({
      type: "sidequest:contextmenu",
      x: event.clientX,
      y: event.clientY,
      text: selection.text,
      rect: selection.rect
    });
  }, true);
  document.addEventListener("click", (event) => {
    const pin = event.target && event.target.closest ? event.target.closest("[data-sidequest-pin]") : null;
    if (pin) {
      event.preventDefault();
      event.stopPropagation();
      send({ type: "sidequest:pin", id: pin.getAttribute("data-sidequest-pin") });
      return;
    }
    const anchor = event.target && event.target.closest ? event.target.closest("a[href]") : null;
    if (!anchor) return;
    const href = anchor.getAttribute("href");
    if (!href || href.startsWith("#")) return;
    if (/^javascript:/i.test(href)) { event.preventDefault(); return; }
    event.preventDefault();
    send({ type: "sidequest:link", href });
  }, true);
  window.addEventListener("message", (event) => {
    if (event.source !== window.parent) return;
    const data = event.data;
    if (!data || data.token !== TOKEN) return;
    if (data.type === "sidequest:request-document-text") {
      send({
        type: "sidequest:document-text",
        text: readDocumentText()
      });
      return;
    }
    if (data.type === "sidequest:pins") {
      markPins(data.pins);
      return;
    }
    if (data.type === "sidequest:focus-pin") {
      focusPin(data.id);
    }
  });
  window.addEventListener("keydown", (event) => {
    if (event.key === "Escape") send({ type: "sidequest:escape" });
    if ((event.metaKey || event.ctrlKey) && event.shiftKey && event.key.toLowerCase() === "a") {
      event.preventDefault();
      const selection = readSelection();
      send({ type: "sidequest:ask", text: selection.text, rect: selection.rect });
      return;
    }
    if (
      (event.metaKey || event.ctrlKey) &&
      !event.shiftKey &&
      ["o", "b", "j", ","].includes(event.key.toLowerCase())
    ) {
      event.preventDefault();
      send({ type: "sidequest:shortcut", key: event.key.toLowerCase() });
    }
  }, true);
  send({ type: "sidequest:ready" });
})();
"##;

fn html_bridge(session: &str) -> String {
    HTML_BRIDGE.replace("__TOKEN__", session)
}

fn inject_html_bridge(html: &str, bridge: &str) -> String {
    let tag = format!("<script>{bridge}</script>");
    let lower = html.to_ascii_lowercase();
    if let Some(head) = lower.find("<head") {
        if let Some(close) = lower[head..].find('>') {
            let mut insert_at = head + close + 1;
            // If the immediate head contains a charset declaration, put the
            // bridge after it so the parser locks the right encoding first.
            let window_end = (insert_at + 600).min(lower.len());
            if let Some(meta_offset) = lower[insert_at..window_end].find("<meta") {
                let meta_start = insert_at + meta_offset;
                if let Some(meta_close) = lower[meta_start..].find('>') {
                    let meta_end = meta_start + meta_close + 1;
                    if lower[meta_start..meta_end].contains("charset") {
                        insert_at = meta_end;
                    }
                }
            }
            let mut output = String::with_capacity(html.len() + tag.len());
            output.push_str(&html[..insert_at]);
            output.push_str(&tag);
            output.push_str(&html[insert_at..]);
            return output;
        }
    }
    if let Some(html_tag) = lower.find("<html") {
        if let Some(close) = lower[html_tag..].find('>') {
            let insert_at = html_tag + close + 1;
            let mut output = String::with_capacity(html.len() + tag.len() + 13);
            output.push_str(&html[..insert_at]);
            output.push_str("<head>");
            output.push_str(&tag);
            output.push_str("</head>");
            output.push_str(&html[insert_at..]);
            return output;
        }
    }
    format!("{tag}{html}")
}

fn resolve_html_path(
    uri_path: &str,
    roots: &HashMap<String, PathBuf>,
    active: Option<&str>,
) -> Option<(String, PathBuf)> {
    let decoded = percent_encoding::percent_decode_str(uri_path)
        .decode_utf8_lossy()
        .into_owned();
    let cleaned = decoded.trim_start_matches('/');
    if cleaned.is_empty() {
        return None;
    }
    let mut segments = cleaned.split('/');
    let first = segments.next()?;
    let (session, root, relative) = if let Some(root) = roots.get(first) {
        (
            first.to_string(),
            root.clone(),
            segments.collect::<Vec<_>>().join("/"),
        )
    } else {
        let session = active?.to_string();
        let root = roots.get(&session)?.clone();
        (session, root, cleaned.to_string())
    };
    if relative.is_empty() {
        return None;
    }
    let mut safe = PathBuf::new();
    for component in Path::new(&relative).components() {
        match component {
            Component::Normal(part) => safe.push(part),
            Component::CurDir => {}
            _ => return None,
        }
    }
    let candidate = root.join(safe);
    let canonical = candidate.canonicalize().ok()?;
    if !canonical.starts_with(&root) {
        return None;
    }
    let file = if canonical.is_dir() {
        let index = canonical.join("index.html");
        if index.is_file() {
            index
        } else {
            return None;
        }
    } else if canonical.is_file() {
        canonical
    } else {
        return None;
    };
    Some((session, file))
}

fn html_not_found() -> tauri::http::Response<Cow<'static, [u8]>> {
    tauri::http::Response::builder()
        .status(tauri::http::StatusCode::NOT_FOUND)
        .header(
            tauri::http::header::CONTENT_TYPE,
            "text/plain; charset=utf-8",
        )
        .header(tauri::http::header::CACHE_CONTROL, "no-store")
        .body(Cow::Borrowed(b"Not found".as_slice()))
        .unwrap()
}

fn serve_html_request<R: tauri::Runtime>(
    ctx: UriSchemeContext<'_, R>,
    request: tauri::http::Request<Vec<u8>>,
) -> tauri::http::Response<Cow<'static, [u8]>> {
    let sessions = ctx.app_handle().state::<HtmlSessions>();
    let roots = sessions.roots.lock().unwrap().clone();
    let active = sessions.active.lock().unwrap().clone();
    let Some((session, path)) = resolve_html_path(request.uri().path(), &roots, active.as_deref())
    else {
        return html_not_found();
    };
    let Ok(bytes) = fs::read(&path) else {
        return html_not_found();
    };

    let extension = path
        .extension()
        .and_then(|value| value.to_str())
        .unwrap_or_default()
        .to_ascii_lowercase();
    let is_html = matches!(extension.as_str(), "html" | "htm" | "xhtml");
    let mut body = bytes;
    if is_html {
        let html = String::from_utf8_lossy(&body);
        body = inject_html_bridge(&html, &html_bridge(&session)).into_bytes();
    }

    let mime = mime_guess::from_path(&path).first_or_octet_stream();
    let mut content_type = mime.to_string();
    if content_type.starts_with("text/")
        || content_type == "application/javascript"
        || content_type == "application/json"
        || content_type == "application/wasm"
    {
        content_type.push_str("; charset=utf-8");
    }

    let mut builder = tauri::http::Response::builder()
        .status(tauri::http::StatusCode::OK)
        .header(tauri::http::header::CONTENT_TYPE, content_type)
        .header(tauri::http::header::CACHE_CONTROL, "no-store")
        .header("x-content-type-options", "nosniff");
    if is_html {
        builder = builder.header("content-security-policy", HTML_RENDER_CSP);
    }
    builder.body(Cow::Owned(body)).unwrap()
}

#[derive(Serialize)]
struct HtmlSessionInfo {
    session: String,
    base_url: String,
}

#[tauri::command]
fn open_html_session(
    root: String,
    roots: State<AllowedRoots>,
    sessions: State<HtmlSessions>,
) -> Result<HtmlSessionInfo, String> {
    let root = authorized(&root, &roots)?;
    if !root.is_dir() {
        return Err("The HTML view needs a folder workspace.".to_string());
    }
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_nanos() as u64)
        .unwrap_or_default();
    let session = format!(
        "{nanos:x}{:x}",
        sessions.counter.fetch_add(1, Ordering::Relaxed)
    );
    {
        let mut stored = sessions.roots.lock().unwrap();
        stored.clear();
        stored.insert(session.clone(), root);
    }
    *sessions.active.lock().unwrap() = Some(session.clone());
    let origin = if cfg!(any(windows, target_os = "android")) {
        "http://sidequest-web.localhost"
    } else {
        "sidequest-web://localhost"
    };
    Ok(HtmlSessionInfo {
        base_url: format!("{origin}/{session}/"),
        session,
    })
}

#[derive(Serialize)]
struct Entry {
    name: String,
    path: String,
    is_dir: bool,
    size: u64,
    modified: Option<u64>,
    hidden: bool,
}

fn authorize_root(path: &str, roots: &AllowedRoots) -> Result<PathBuf, String> {
    let canonical = PathBuf::from(path)
        .canonicalize()
        .map_err(|error| format!("Cannot open {path}: {error}"))?;
    if !canonical.is_dir() {
        return Err(format!("{path} is not a folder."));
    }
    roots.0.lock().unwrap().push(canonical.clone());
    Ok(canonical)
}

fn authorized(path: &str, roots: &AllowedRoots) -> Result<PathBuf, String> {
    let canonical = PathBuf::from(path)
        .canonicalize()
        .map_err(|error| format!("Cannot read {path}: {error}"))?;
    let roots = roots.0.lock().unwrap();
    if roots.iter().any(|root| canonical.starts_with(root)) {
        Ok(canonical)
    } else {
        Err("That path is outside the folder you opened.".to_string())
    }
}

fn modified_millis(path: &Path) -> Option<u64> {
    fs::metadata(path)
        .ok()?
        .modified()
        .ok()?
        .duration_since(UNIX_EPOCH)
        .ok()
        .map(|duration| duration.as_millis() as u64)
}

fn entry_for(path: &Path, is_dir: bool) -> Entry {
    let name = path
        .file_name()
        .map(|name| name.to_string_lossy().into_owned())
        .unwrap_or_default();
    Entry {
        hidden: name.starts_with('.'),
        name,
        path: path.to_string_lossy().into_owned(),
        is_dir,
        size: if is_dir {
            0
        } else {
            fs::metadata(path).map(|meta| meta.len()).unwrap_or(0)
        },
        modified: modified_millis(path),
    }
}

#[derive(Serialize)]
struct StartupLocation {
    folder: String,
    file: Option<String>,
}

/// Supports `sidequest /path/to/folder` and `sidequest /path/to/file`.
/// The frontend asks for this once at boot; the folder is opened through the
/// same authorization path as the native folder picker.
#[tauri::command]
fn startup_location() -> Option<StartupLocation> {
    let mut folder: Option<PathBuf> = None;
    let mut file: Option<PathBuf> = None;
    for argument in std::env::args().skip(1) {
        if argument.starts_with('-') {
            continue;
        }
        let path = PathBuf::from(argument);
        if path.is_dir() && folder.is_none() {
            folder = Some(path);
        } else if path.is_file() && file.is_none() {
            file = Some(path);
        }
    }
    if folder.is_none() {
        folder = file
            .as_ref()
            .and_then(|path| path.parent())
            .map(|path| path.to_path_buf());
    }
    let folder = folder?;
    Some(StartupLocation {
        folder: folder.to_string_lossy().into_owned(),
        file: file.map(|path| path.to_string_lossy().into_owned()),
    })
}

#[tauri::command]
fn authorize_workspace(path: String, roots: State<AllowedRoots>) -> Result<String, String> {
    authorize_root(&path, &roots).map(|path| path.to_string_lossy().into_owned())
}

fn read_directory(directory: &Path, show_hidden: bool) -> Result<Vec<Entry>, String> {
    let reader = fs::read_dir(directory)
        .map_err(|error| format!("Cannot list {}: {error}", directory.display()))?;

    let mut entries = Vec::new();
    for item in reader {
        let Ok(item) = item else { continue };
        let name = item.file_name().to_string_lossy().into_owned();
        if !show_hidden && name.starts_with('.') {
            continue;
        }
        let Ok(file_type) = item.file_type() else {
            continue;
        };
        let is_dir = file_type.is_dir();
        entries.push(entry_for(&item.path(), is_dir));
    }

    entries.sort_by(|left, right| {
        right
            .is_dir
            .cmp(&left.is_dir)
            .then_with(|| left.name.to_lowercase().cmp(&right.name.to_lowercase()))
    });
    Ok(entries)
}

#[tauri::command]
fn list_directory(
    path: String,
    show_hidden: bool,
    roots: State<AllowedRoots>,
) -> Result<Vec<Entry>, String> {
    let directory = authorized(&path, &roots)?;
    read_directory(&directory, show_hidden)
}

fn decode_text(bytes: &[u8]) -> Result<String, String> {
    if bytes.is_empty() {
        return Ok(String::new());
    }
    if bytes.len() >= 2 {
        if bytes[0] == 0xFF && bytes[1] == 0xFE {
            let units: Vec<u16> = bytes[2..]
                .chunks_exact(2)
                .map(|pair| u16::from_le_bytes([pair[0], pair[1]]))
                .collect();
            return Ok(String::from_utf16_lossy(&units));
        }
        if bytes[0] == 0xFE && bytes[1] == 0xFF {
            let units: Vec<u16> = bytes[2..]
                .chunks_exact(2)
                .map(|pair| u16::from_be_bytes([pair[0], pair[1]]))
                .collect();
            return Ok(String::from_utf16_lossy(&units));
        }
    }

    // A NUL byte early on is the practical signature of a binary file. Don't
    // hand megabytes of mojibake to the viewer.
    let probe = &bytes[..bytes.len().min(8192)];
    if probe.contains(&0) {
        return Err("This looks like a binary file, not text.".to_string());
    }

    let without_bom = bytes.strip_prefix(&[0xEF, 0xBB, 0xBF]).unwrap_or(bytes);
    Ok(String::from_utf8_lossy(without_bom).into_owned())
}

#[tauri::command]
fn read_text_file(path: String, roots: State<AllowedRoots>) -> Result<String, String> {
    let file = authorized(&path, &roots)?;
    let metadata = fs::metadata(&file).map_err(|error| error.to_string())?;
    if metadata.len() > MAX_TEXT_BYTES {
        return Err("This text file is larger than 8 MB. Open it in another editor.".to_string());
    }
    let bytes = fs::read(&file).map_err(|error| format!("Cannot read file: {error}"))?;
    decode_text(&bytes)
}

#[tauri::command]
fn read_binary_file(path: String, roots: State<AllowedRoots>) -> Result<Response, String> {
    let file = authorized(&path, &roots)?;
    let metadata = fs::metadata(&file).map_err(|error| error.to_string())?;
    if metadata.len() > MAX_BINARY_BYTES {
        return Err("This file is larger than 64 MB. Open it in another app.".to_string());
    }
    let bytes = fs::read(&file).map_err(|error| format!("Cannot read file: {error}"))?;
    Ok(Response::new(bytes))
}

fn search_tree(root: &Path, needle: &str, show_hidden: bool) -> Vec<Entry> {
    let mut results = Vec::new();
    let mut visits = 0usize;
    let mut stack = vec![(root.to_path_buf(), 0usize)];

    while let Some((directory, depth)) = stack.pop() {
        if results.len() >= MAX_SEARCH_RESULTS || visits >= MAX_SEARCH_VISITS || depth > 16 {
            break;
        }
        let Ok(reader) = fs::read_dir(&directory) else {
            continue;
        };
        for item in reader {
            visits += 1;
            if visits >= MAX_SEARCH_VISITS {
                break;
            }
            let Ok(item) = item else { continue };
            let name = item.file_name().to_string_lossy().into_owned();
            let is_dir = item.file_type().map(|kind| kind.is_dir()).unwrap_or(false);
            if !show_hidden && name.starts_with('.') {
                continue;
            }
            if is_dir && is_heavy_directory(&name) {
                continue;
            }
            if name.to_lowercase().contains(&needle) {
                results.push(entry_for(&item.path(), is_dir));
                if results.len() >= MAX_SEARCH_RESULTS {
                    break;
                }
            }
            if is_dir {
                stack.push((item.path(), depth + 1));
            }
        }
    }

    results.sort_by(|left, right| {
        let left_starts = left.name.to_lowercase().starts_with(needle);
        let right_starts = right.name.to_lowercase().starts_with(needle);
        right_starts
            .cmp(&left_starts)
            .then_with(|| left.path.len().cmp(&right.path.len()))
            .then_with(|| left.path.cmp(&right.path))
    });
    results
}

#[tauri::command]
fn search_files(
    root: String,
    query: String,
    show_hidden: bool,
    roots: State<AllowedRoots>,
) -> Result<Vec<Entry>, String> {
    let root = authorized(&root, &roots)?;
    let needle = query.trim().to_lowercase();
    if needle.is_empty() {
        return Ok(Vec::new());
    }
    Ok(search_tree(&root, &needle, show_hidden))
}

fn is_heavy_directory(name: &str) -> bool {
    matches!(
        name,
        ".git"
            | "node_modules"
            | "target"
            | "dist"
            | "build"
            | "__pycache__"
            | ".venv"
            | "venv"
            | ".cache"
            | ".next"
            | "Pods"
    )
}

fn conversations_path(app: &AppHandle) -> Result<PathBuf, String> {
    let directory = app
        .path()
        .app_data_dir()
        .map_err(|error| format!("Cannot find the app data folder: {error}"))?;
    fs::create_dir_all(&directory)
        .map_err(|error| format!("Cannot create the app data folder: {error}"))?;
    Ok(directory.join("conversations.json"))
}

fn read_stored_conversations(file: &Path, workspace: &str) -> Result<Option<String>, String> {
    if !file.exists() {
        return Ok(None);
    }
    let raw = fs::read_to_string(file).map_err(|error| error.to_string())?;
    let stored: serde_json::Value = serde_json::from_str(&raw).unwrap_or(serde_json::json!({}));
    Ok(stored
        .get(workspace)
        .and_then(|value| value.as_str())
        .map(|value| value.to_string()))
}

fn write_stored_conversations(file: &Path, workspace: &str, contents: &str) -> Result<(), String> {
    if contents.len() > 16 * 1024 * 1024 {
        return Err("The conversation history is too large to save.".to_string());
    }
    let mut stored: serde_json::Map<String, serde_json::Value> = fs::read_to_string(file)
        .ok()
        .and_then(|raw| serde_json::from_str(&raw).ok())
        .unwrap_or_default();
    stored.insert(
        workspace.to_string(),
        serde_json::Value::String(contents.to_string()),
    );
    let pretty = serde_json::to_string_pretty(&stored).map_err(|error| error.to_string())?;
    fs::write(file, pretty).map_err(|error| format!("Cannot save conversations: {error}"))
}

#[tauri::command]
fn load_conversations(app: AppHandle, workspace: String) -> Result<Option<String>, String> {
    let file = conversations_path(&app)?;
    read_stored_conversations(&file, &workspace)
}

#[tauri::command]
fn save_conversations(app: AppHandle, workspace: String, contents: String) -> Result<(), String> {
    let file = conversations_path(&app)?;
    write_stored_conversations(&file, &workspace, &contents)
}

// ---------------------------------------------------------------------------
// Cursor Agent CLI provider
//
// The Cursor provider does not speak HTTP: it runs the user's installed
// `cursor-agent` binary, which is already signed in to their Cursor account,
// and forwards the CLI's `stream-json` events to the webview. The CLI runs in
// read-only Ask mode inside a private scratch folder, so it can use a Cursor
// subscription without ever touching the folder the reader opened.
// ---------------------------------------------------------------------------

/// Child processes started by the Cursor provider, keyed by a run id the
/// frontend generates. Keeping them here lets the UI stop a run.
struct CursorRuns(Mutex<HashMap<String, Arc<Mutex<Child>>>>);

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct CursorModelInfo {
    id: String,
    label: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct CursorCliStatus {
    path: String,
    version: String,
    logged_in: bool,
    account: Option<String>,
    models: Vec<CursorModelInfo>,
}

fn cursor_binary_names() -> &'static [&'static str] {
    if cfg!(windows) {
        &["cursor-agent.exe", "cursor.exe"]
    } else {
        &["cursor-agent", "cursor"]
    }
}

fn home_dir() -> Option<PathBuf> {
    #[cfg(windows)]
    let value = std::env::var_os("USERPROFILE").or_else(|| std::env::var_os("HOME"));
    #[cfg(not(windows))]
    let value = std::env::var_os("HOME");
    value.map(PathBuf::from)
}

fn expand_home(value: &str) -> PathBuf {
    let trimmed = value.trim();
    if trimmed == "~" {
        return home_dir().unwrap_or_else(|| PathBuf::from(trimmed));
    }
    if let Some(rest) = trimmed
        .strip_prefix("~/")
        .or_else(|| trimmed.strip_prefix("~\\"))
    {
        if let Some(home) = home_dir() {
            return home.join(rest);
        }
    }
    PathBuf::from(trimmed)
}

fn is_executable_file(path: &Path) -> bool {
    let Ok(metadata) = fs::metadata(path) else {
        return false;
    };
    if !metadata.is_file() {
        return false;
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        metadata.permissions().mode() & 0o111 != 0
    }
    #[cfg(not(unix))]
    {
        true
    }
}

fn cursor_search_dirs() -> Vec<PathBuf> {
    let mut dirs: Vec<PathBuf> = std::env::var_os("PATH")
        .map(|value| std::env::split_paths(&value).collect())
        .unwrap_or_default();
    if let Some(home) = home_dir() {
        // The Cursor installer puts the CLI in ~/.local/bin. A GUI app on
        // macOS does not inherit the shell PATH, so look there explicitly.
        dirs.push(home.join(".local/bin"));
        dirs.push(home.join(".cursor/bin"));
        dirs.push(home.join(".local/share/cursor-agent/current"));
    }
    #[cfg(not(windows))]
    {
        dirs.push(PathBuf::from("/usr/local/bin"));
        dirs.push(PathBuf::from("/opt/homebrew/bin"));
        dirs.push(PathBuf::from("/usr/bin"));
    }
    dirs
}

fn find_cursor_binary(explicit: Option<&str>) -> Result<PathBuf, String> {
    if let Some(raw) = explicit.map(str::trim).filter(|value| !value.is_empty()) {
        let direct = expand_home(raw);
        if is_executable_file(&direct) {
            return Ok(direct);
        }
        if !raw.contains('/') && !raw.contains('\\') {
            for directory in cursor_search_dirs() {
                let candidate = directory.join(raw);
                if is_executable_file(&candidate) {
                    return Ok(candidate);
                }
            }
        }
        return Err(format!(
            "The Cursor Agent CLI path “{raw}” is not an executable file. Point the setting at the `cursor-agent` binary, or clear it to auto-detect."
        ));
    }
    for directory in cursor_search_dirs() {
        for name in cursor_binary_names() {
            let candidate = directory.join(name);
            if is_executable_file(&candidate) {
                return Ok(candidate);
            }
        }
    }
    Err(format!(
        "The Cursor Agent CLI was not found. {CURSOR_CLI_HELP}"
    ))
}

fn first_non_empty_line(text: &str) -> String {
    text.lines()
        .map(str::trim)
        .find(|line| !line.is_empty())
        .unwrap_or_default()
        .to_string()
}

fn parse_cursor_account(output: &str) -> Option<String> {
    for line in output.lines() {
        let Some(index) = line.find("Logged in as") else {
            continue;
        };
        let account = line[index + "Logged in as".len()..]
            .trim()
            .trim_start_matches(':')
            .trim();
        if !account.is_empty() {
            return Some(account.to_string());
        }
    }
    None
}

/// Parse the text output of `cursor-agent models`:
///   `gpt-5.3-codex - Codex 5.3  (current, default)`
fn parse_cursor_models(output: &str) -> Vec<CursorModelInfo> {
    let mut models: Vec<CursorModelInfo> = Vec::new();
    for line in output.lines() {
        let trimmed = line.trim();
        let Some((raw_id, raw_label)) = trimmed.split_once(" - ") else {
            continue;
        };
        let id = raw_id.trim();
        let mut id_chars = id.chars();
        let valid_id = id_chars
            .next()
            .map(|first| first.is_ascii_alphanumeric())
            .unwrap_or(false)
            && id
                .chars()
                .all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | '-'));
        if !valid_id {
            continue;
        }
        let mut label = raw_label.trim();
        for suffix in [" (current, default)", " (current)", " (default)"] {
            if let Some(stripped) = label.strip_suffix(suffix) {
                label = stripped.trim();
            }
        }
        if label.is_empty() || models.iter().any(|model| model.id == id) {
            continue;
        }
        models.push(CursorModelInfo {
            id: id.to_string(),
            label: label.to_string(),
        });
    }
    models
}

fn run_cursor_command(
    binary: &Path,
    args: &[&str],
    timeout: Duration,
) -> Result<(bool, String, String), String> {
    let mut child = Command::new(binary)
        .args(args)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|error| {
            format!(
                "Could not run the Cursor Agent CLI at {}: {error}",
                binary.display()
            )
        })?;
    let stdout = child.stdout.take();
    let stderr = child.stderr.take();
    let stdout_reader = thread::spawn(move || {
        let mut buffer = String::new();
        if let Some(mut stdout) = stdout {
            let _ = stdout.read_to_string(&mut buffer);
        }
        buffer
    });
    let stderr_reader = thread::spawn(move || {
        let mut buffer = String::new();
        if let Some(mut stderr) = stderr {
            let _ = stderr.read_to_string(&mut buffer);
        }
        buffer
    });

    let started = Instant::now();
    let success = loop {
        match child.try_wait() {
            Ok(Some(status)) => break status.success(),
            Ok(None) => {
                if started.elapsed() > timeout {
                    let _ = child.kill();
                    let _ = child.wait();
                    let _ = stdout_reader.join();
                    let _ = stderr_reader.join();
                    return Err(format!(
                        "The Cursor Agent CLI did not respond within {} seconds.",
                        timeout.as_secs()
                    ));
                }
                thread::sleep(Duration::from_millis(40));
            }
            Err(error) => {
                let _ = child.kill();
                let _ = child.wait();
                return Err(format!("Could not wait for the Cursor Agent CLI: {error}"));
            }
        }
    };
    let stdout = stdout_reader.join().unwrap_or_default();
    let stderr = stderr_reader.join().unwrap_or_default();
    Ok((success, stdout, stderr))
}

fn cursor_cli_status(cli_path: Option<&str>) -> Result<CursorCliStatus, String> {
    let binary = find_cursor_binary(cli_path)?;
    let (version_ok, version_out, version_err) =
        run_cursor_command(&binary, &["--version"], Duration::from_secs(15))?;
    if !version_ok {
        let mut detail = first_non_empty_line(&version_err);
        if detail.is_empty() {
            detail = first_non_empty_line(&version_out);
        }
        return Err(format!(
            "The Cursor Agent CLI at {} could not run: {detail}",
            binary.display()
        ));
    }
    let version = first_non_empty_line(&version_out);
    let (status_ok, status_out, _) =
        run_cursor_command(&binary, &["status"], Duration::from_secs(20))?;
    let account = if status_ok {
        parse_cursor_account(&status_out)
    } else {
        None
    };
    let (models_ok, models_out, _) =
        run_cursor_command(&binary, &["models"], Duration::from_secs(30))?;
    let models = if models_ok {
        parse_cursor_models(&models_out)
    } else {
        Vec::new()
    };
    Ok(CursorCliStatus {
        path: binary.to_string_lossy().into_owned(),
        version: if version.is_empty() {
            "unknown".to_string()
        } else {
            version
        },
        logged_in: account.is_some(),
        account,
        models,
    })
}

fn read_cursor_stderr(stderr: std::process::ChildStderr) -> String {
    let mut collected = String::new();
    let mut reader = BufReader::new(stderr);
    let mut line = String::new();
    loop {
        line.clear();
        match reader.read_line(&mut line) {
            Ok(0) | Err(_) => break,
            Ok(_) => {
                if collected.len() >= MAX_CURSOR_STDERR_BYTES {
                    continue;
                }
                let remaining = MAX_CURSOR_STDERR_BYTES - collected.len();
                if line.len() <= remaining {
                    collected.push_str(&line);
                } else {
                    collected.extend(line.chars().take(remaining));
                }
            }
        }
    }
    collected
}

fn cursor_assistant_text(event: &serde_json::Value) -> String {
    let mut text = String::new();
    let blocks = event
        .get("message")
        .and_then(|message| message.get("content"))
        .and_then(|content| content.as_array());
    if let Some(blocks) = blocks {
        for block in blocks {
            if block.get("type").and_then(|kind| kind.as_str()) == Some("text") {
                if let Some(part) = block.get("text").and_then(|value| value.as_str()) {
                    text.push_str(part);
                }
            }
        }
    }
    text
}

/// Cursor sends incremental assistant text (`timestamp_ms` present) as it
/// streams, then repeats the whole message without a timestamp when the turn
/// completes. Forward deltas verbatim and only the unseen tail of a completed
/// message, so the answer is never duplicated.
fn cursor_text_delta(emitted: &mut String, text: &str, is_delta: bool) -> Option<String> {
    if text.is_empty() {
        return None;
    }
    if is_delta {
        emitted.push_str(text);
        return Some(text.to_string());
    }
    if text == emitted {
        return None;
    }
    if let Some(rest) = text.strip_prefix(emitted.as_str()) {
        if rest.is_empty() {
            return None;
        }
        emitted.push_str(rest);
        return Some(rest.to_string());
    }
    if emitted.ends_with(text) {
        return None;
    }
    let mut delta = String::new();
    if !emitted.is_empty() {
        // A completed message that does not continue the previous one is a
        // new assistant turn (usually after a tool call). Keep it readable.
        delta.push_str("\n\n");
    }
    delta.push_str(text);
    emitted.push_str(&delta);
    Some(delta)
}

fn truncate_chars(text: &str, limit: usize) -> String {
    let trimmed = text.trim();
    if trimmed.chars().count() <= limit {
        return trimmed.to_string();
    }
    let mut result: String = trimmed.chars().take(limit).collect();
    result.push('…');
    result
}

#[tauri::command]
async fn cursor_agent_status(cli_path: Option<String>) -> Result<CursorCliStatus, String> {
    tauri::async_runtime::spawn_blocking(move || cursor_cli_status(cli_path.as_deref()))
        .await
        .map_err(|error| format!("Could not check the Cursor Agent CLI: {error}"))?
}

#[tauri::command]
fn cursor_agent_start(
    app: AppHandle,
    runs: State<CursorRuns>,
    run_id: String,
    prompt: String,
    model: String,
    cli_path: Option<String>,
    on_event: Channel<serde_json::Value>,
) -> Result<(), String> {
    if prompt.trim().is_empty() {
        return Err("There is nothing to send to the Cursor agent.".to_string());
    }
    if prompt.len() > MAX_CURSOR_PROMPT_BYTES {
        return Err(
            "This conversation is too large for the Cursor agent. Start a new topic.".to_string(),
        );
    }
    let binary = find_cursor_binary(cli_path.as_deref())?;
    let workspace = app
        .path()
        .app_data_dir()
        .map(|directory| directory.join("cursor-workspace"))
        .unwrap_or_else(|_| std::env::temp_dir().join("sidequest-cursor-workspace"));
    fs::create_dir_all(&workspace)
        .map_err(|error| format!("Cannot create the Cursor scratch folder: {error}"))?;
    let model = model.trim();
    let model = if model.is_empty() { "auto" } else { model };

    let mut command = Command::new(&binary);
    command
        .arg("--print")
        .arg("--stream-partial-output")
        .arg("--output-format")
        .arg("stream-json")
        .arg("--mode")
        .arg("ask")
        .arg("--model")
        .arg(model)
        .arg("--trust")
        .arg("--workspace")
        .arg(&workspace)
        .current_dir(&workspace)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .env("NO_OPEN_BROWSER", "1");
    let mut child = command.spawn().map_err(|error| {
        format!(
            "Could not start the Cursor Agent CLI ({}): {error}",
            binary.display()
        )
    })?;
    let stdout = child
        .stdout
        .take()
        .ok_or_else(|| "The Cursor Agent CLI did not open its output.".to_string())?;
    let stderr = child
        .stderr
        .take()
        .ok_or_else(|| "The Cursor Agent CLI did not open its error output.".to_string())?;
    let stdin = child.stdin.take();
    let child = Arc::new(Mutex::new(child));
    runs.0
        .lock()
        .map_err(|_| "The Cursor run registry is unavailable.".to_string())?
        .insert(run_id.clone(), Arc::clone(&child));

    // Send the prompt over stdin: it keeps long transcripts away from the
    // platform's command-line length limits.
    let prompt_bytes = prompt.into_bytes();
    thread::spawn(move || {
        if let Some(mut stdin) = stdin {
            let _ = stdin.write_all(&prompt_bytes);
            let _ = stdin.flush();
        }
    });

    let app_handle = app.clone();
    thread::spawn(move || {
        let stderr_reader = thread::spawn(move || read_cursor_stderr(stderr));
        let reader = BufReader::new(stdout);
        let mut emitted = String::new();
        let mut result_text: Option<String> = None;
        let mut usage: Option<serde_json::Value> = None;
        let mut cli_error: Option<String> = None;

        for line in reader.lines() {
            let Ok(line) = line else { break };
            let trimmed = line.trim();
            if trimmed.is_empty() {
                continue;
            }
            let Ok(event) = serde_json::from_str::<serde_json::Value>(trimmed) else {
                continue;
            };
            match event.get("type").and_then(|value| value.as_str()) {
                Some("assistant") => {
                    let text = cursor_assistant_text(&event);
                    let is_delta = event.get("timestamp_ms").is_some();
                    if let Some(delta) = cursor_text_delta(&mut emitted, &text, is_delta) {
                        let _ = on_event.send(serde_json::json!({ "type": "delta", "text": delta }));
                    }
                }
                Some("result") => {
                    result_text = event
                        .get("result")
                        .and_then(|value| value.as_str())
                        .map(str::to_string)
                        .filter(|text| !text.trim().is_empty());
                    usage = event.get("usage").cloned();
                    if event
                        .get("is_error")
                        .and_then(|value| value.as_bool())
                        .unwrap_or(false)
                    {
                        cli_error = result_text
                            .clone()
                            .or_else(|| Some("The Cursor agent reported an error.".to_string()));
                    }
                }
                Some("error") => {
                    let message = event
                        .get("message")
                        .and_then(|value| value.as_str())
                        .map(str::to_string)
                        .or_else(|| event.get("error").map(|value| value.to_string()))
                        .unwrap_or_else(|| "The Cursor agent reported an error.".to_string());
                    cli_error = Some(message);
                }
                _ => {}
            }
        }

        let stderr = stderr_reader.join().unwrap_or_default();
        let status = child
            .lock()
            .map_err(|_| "The Cursor run was interrupted.".to_string())
            .and_then(|mut child| child.wait().map_err(|error| error.to_string()));
        if let Some(runs) = app_handle.try_state::<CursorRuns>() {
            if let Ok(mut map) = runs.0.lock() {
                map.remove(&run_id);
            }
        }

        match status {
            Ok(status) if status.success() && cli_error.is_none() => {
                if emitted.trim().is_empty() {
                    if let Some(text) = result_text.filter(|text| !text.trim().is_empty()) {
                        let _ = on_event.send(serde_json::json!({ "type": "delta", "text": text }));
                        emitted.push_str(&text);
                    }
                }
                let _ = on_event.send(serde_json::json!({ "type": "done", "usage": usage }));
            }
            Ok(status) => {
                let fallback = format!(
                    "The Cursor Agent CLI exited with code {}.",
                    status.code().unwrap_or(-1)
                );
                let message = cli_error
                    .or_else(|| {
                        let stderr = stderr.trim();
                        if stderr.is_empty() {
                            None
                        } else {
                            Some(stderr.to_string())
                        }
                    })
                    .unwrap_or(fallback);
                let _ = on_event.send(
                    serde_json::json!({ "type": "error", "message": truncate_chars(&message, 4000) }),
                );
            }
            Err(error) => {
                let _ = on_event.send(serde_json::json!({ "type": "error", "message": error }));
            }
        }
    });

    Ok(())
}

#[tauri::command]
fn cursor_agent_cancel(run_id: String, runs: State<CursorRuns>) {
    let child = runs
        .0
        .lock()
        .ok()
        .and_then(|mut map| map.remove(&run_id));
    if let Some(child) = child {
        if let Ok(mut child) = child.lock() {
            let _ = child.kill();
        }
    }
}

fn kill_cursor_runs(runs: &CursorRuns) {
    let children: Vec<Arc<Mutex<Child>>> = runs
        .0
        .lock()
        .map(|mut map| map.drain().map(|(_, child)| child).collect())
        .unwrap_or_default();
    for child in children {
        if let Ok(mut child) = child.lock() {
            let _ = child.kill();
        }
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let app = tauri::Builder::default()
        .manage(AllowedRoots(Mutex::new(Vec::new())))
        .manage(HtmlSessions::new())
        .manage(CursorRuns(Mutex::new(HashMap::new())))
        .register_uri_scheme_protocol("sidequest-web", |ctx, request| {
            serve_html_request(ctx, request)
        })
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_http::init())
        .plugin(tauri_plugin_opener::init())
        .invoke_handler(tauri::generate_handler![
            startup_location,
            open_html_session,
            authorize_workspace,
            list_directory,
            read_text_file,
            read_binary_file,
            search_files,
            load_conversations,
            save_conversations,
            cursor_agent_status,
            cursor_agent_start,
            cursor_agent_cancel
        ])
        .build(tauri::generate_context!())
        .expect("error while building tauri application");

    app.run(|app_handle, event| {
        if let tauri::RunEvent::Exit = event {
            kill_cursor_runs(&app_handle.state::<CursorRuns>());
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::{SystemTime, UNIX_EPOCH};

    fn scratch_dir(label: &str) -> PathBuf {
        let stamp = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let dir = std::env::temp_dir().join(format!("sidequest-{label}-{stamp}"));
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn decode_text_handles_utf8_bom_and_utf16() {
        assert_eq!(decode_text(b"hello").unwrap(), "hello");
        assert_eq!(decode_text(b"\xEF\xBB\xBFhello").unwrap(), "hello");
        let utf16le = [0xFF, 0xFE, b'h', 0, b'i', 0];
        assert_eq!(decode_text(&utf16le).unwrap(), "hi");
        let utf16be = [0xFE, 0xFF, 0, b'h', 0, b'i'];
        assert_eq!(decode_text(&utf16be).unwrap(), "hi");
    }

    #[test]
    fn decode_text_rejects_binary() {
        assert!(decode_text(&[0x89, b'P', b'N', b'G', 0, 0]).is_err());
    }

    #[test]
    fn workspace_authorization_blocks_paths_outside_the_root() {
        let root = scratch_dir("root");
        let outside = scratch_dir("outside");
        let inside_file = root.join("note.md");
        fs::write(&inside_file, "hello").unwrap();
        let outside_file = outside.join("secret.txt");
        fs::write(&outside_file, "secret").unwrap();

        let roots = AllowedRoots(Mutex::new(Vec::new()));
        authorize_root(root.to_str().unwrap(), &roots).unwrap();

        assert!(authorized(inside_file.to_str().unwrap(), &roots).is_ok());
        assert!(authorized(outside_file.to_str().unwrap(), &roots).is_err());

        fs::remove_dir_all(&root).ok();
        fs::remove_dir_all(&outside).ok();
    }

    #[test]
    fn authorize_root_rejects_files() {
        let dir = scratch_dir("file-root");
        let file = dir.join("not-a-folder.txt");
        fs::write(&file, "x").unwrap();
        let roots = AllowedRoots(Mutex::new(Vec::new()));
        assert!(authorize_root(file.to_str().unwrap(), &roots).is_err());
        fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn read_directory_sorts_folders_first_and_respects_hidden_files() {
        let dir = scratch_dir("list");
        fs::create_dir(dir.join("zeta")).unwrap();
        fs::create_dir(dir.join("Alpha")).unwrap();
        fs::write(dir.join("b.md"), "b").unwrap();
        fs::write(dir.join("a.md"), "a").unwrap();
        fs::write(dir.join(".hidden.md"), "hidden").unwrap();

        let visible = read_directory(&dir, false).unwrap();
        let names: Vec<&str> = visible.iter().map(|entry| entry.name.as_str()).collect();
        assert_eq!(names, vec!["Alpha", "zeta", "a.md", "b.md"]);
        assert!(visible.iter().take(2).all(|entry| entry.is_dir));
        assert!(visible.iter().all(|entry| !entry.hidden));

        let all = read_directory(&dir, true).unwrap();
        assert!(all.iter().any(|entry| entry.name == ".hidden.md"));
        fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn search_tree_matches_names_and_skips_heavy_folders() {
        let dir = scratch_dir("search");
        fs::create_dir_all(dir.join("notes")).unwrap();
        fs::create_dir_all(dir.join("node_modules")).unwrap();
        fs::write(dir.join("notes/observatory.md"), "x").unwrap();
        fs::write(dir.join("notes/unrelated.txt"), "x").unwrap();
        fs::write(dir.join("node_modules/observatory.js"), "x").unwrap();
        fs::write(dir.join(".observatory-hidden"), "x").unwrap();

        let results = search_tree(&dir, "observatory", false);
        assert_eq!(results.len(), 1);
        assert_eq!(results[0].name, "observatory.md");

        let hidden = search_tree(&dir, "observatory", true);
        assert_eq!(hidden.len(), 2);
        fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn html_bridge_is_injected_after_head() {
        let output = inject_html_bridge(
            "<html><head><meta charset=\"utf-8\"><title>x</title></head><body></body></html>",
            "BRIDGE",
        );
        assert!(output.contains("<meta charset=\"utf-8\"><script>BRIDGE</script><title>"));
        assert!(output.ends_with("</html>"));
    }

    #[test]
    fn html_bridge_places_and_opens_conversation_pins() {
        assert!(HTML_BRIDGE.contains("sidequest:pins"));
        assert!(HTML_BRIDGE.contains("sidequest:pin"));
        assert!(HTML_BRIDGE.contains("sidequest:focus-pin"));
        assert!(HTML_BRIDGE.contains("data-sidequest-pin"));
    }

    #[test]
    fn html_paths_are_confined_to_the_session_root() {
        let root = scratch_dir("html-root");
        fs::create_dir_all(root.join("assets")).unwrap();
        fs::write(root.join("index.html"), "<html></html>").unwrap();
        fs::write(root.join("assets/app.js"), "console.log(1)").unwrap();
        let root = root.canonicalize().unwrap();
        let mut roots = HashMap::new();
        roots.insert("abc123".to_string(), root.clone());

        let (session, path) = resolve_html_path("/abc123/index.html", &roots, None).unwrap();
        assert_eq!(session, "abc123");
        assert_eq!(path, root.join("index.html"));

        let (_, asset) = resolve_html_path("/abc123/assets/app.js", &roots, None).unwrap();
        assert_eq!(asset, root.join("assets/app.js"));

        let (_, root_relative) =
            resolve_html_path("/assets/app.js", &roots, Some("abc123")).unwrap();
        assert_eq!(root_relative, root.join("assets/app.js"));

        assert!(resolve_html_path("/abc123/../../secret", &roots, None).is_none());
        assert!(resolve_html_path("/missing/index.html", &roots, Some("abc123")).is_none());
        fs::remove_dir_all(&root).ok();
    }

    #[test]
    fn conversation_store_round_trips_per_workspace() {
        let dir = scratch_dir("conversations");
        let file = dir.join("conversations.json");
        write_stored_conversations(&file, "/one", "{\"topics\":[\"a\"]}").unwrap();
        write_stored_conversations(&file, "/two", "{\"topics\":[\"b\"]}").unwrap();
        assert_eq!(
            read_stored_conversations(&file, "/one").unwrap().as_deref(),
            Some("{\"topics\":[\"a\"]}")
        );
        assert_eq!(
            read_stored_conversations(&file, "/two").unwrap().as_deref(),
            Some("{\"topics\":[\"b\"]}")
        );
        assert_eq!(read_stored_conversations(&file, "/three").unwrap(), None);
        fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn cursor_models_parse_ids_labels_and_flags() {
        let output = "Available models\n\nauto - Auto (default)\nsonnet-4.6 - Claude 4.6 Sonnet  (current)\ngpt-5.3-codex - Codex 5.3  (current, default)\n\nTip: use --model to change models\n";
        let models = parse_cursor_models(output);
        assert_eq!(models.len(), 3);
        assert_eq!(models[0].id, "auto");
        assert_eq!(models[0].label, "Auto");
        assert_eq!(models[1].id, "sonnet-4.6");
        assert_eq!(models[1].label, "Claude 4.6 Sonnet");
        assert_eq!(models[2].label, "Codex 5.3");
    }

    #[test]
    fn cursor_models_ignore_noise_and_duplicates() {
        let noise = "Tip: not a model - nope\n\nbad id - nope\n- leading dash\nfoo/bar - slash\n";
        assert!(parse_cursor_models(noise).is_empty());
        assert_eq!(parse_cursor_models("a - One\na - Two\n").len(), 1);
    }

    #[test]
    fn cursor_account_is_read_from_status_output() {
        assert_eq!(
            parse_cursor_account("✓ Logged in as reader@example.com\n").as_deref(),
            Some("reader@example.com")
        );
        assert_eq!(parse_cursor_account("Not logged in\n"), None);
    }

    #[test]
    fn cursor_stream_deltas_are_not_duplicated_by_the_final_message() {
        let mut emitted = String::new();
        assert_eq!(
            cursor_text_delta(&mut emitted, "Hello", true).as_deref(),
            Some("Hello")
        );
        assert_eq!(
            cursor_text_delta(&mut emitted, " there", true).as_deref(),
            Some(" there")
        );
        assert_eq!(cursor_text_delta(&mut emitted, "Hello there", false), None);
        assert_eq!(emitted, "Hello there");
        assert_eq!(
            cursor_text_delta(&mut emitted, "Hello there, friend.", false).as_deref(),
            Some(", friend.")
        );
        assert_eq!(emitted, "Hello there, friend.");
    }

    #[test]
    fn cursor_complete_messages_without_deltas_are_kept_apart() {
        let mut emitted = String::new();
        assert_eq!(
            cursor_text_delta(&mut emitted, "Full answer", false).as_deref(),
            Some("Full answer")
        );
        assert_eq!(
            cursor_text_delta(&mut emitted, "Second turn", false).as_deref(),
            Some("\n\nSecond turn")
        );
        assert_eq!(emitted, "Full answer\n\nSecond turn");
    }

    #[cfg(unix)]
    #[test]
    fn explicit_cursor_cli_path_must_be_executable() {
        use std::os::unix::fs::PermissionsExt;
        let dir = scratch_dir("cursor-cli");
        let file = dir.join("cursor-agent");
        fs::write(&file, "#!/bin/sh\necho 1.0.0\n").unwrap();
        fs::set_permissions(&file, fs::Permissions::from_mode(0o755)).unwrap();
        assert_eq!(
            find_cursor_binary(Some(file.to_str().unwrap())).unwrap(),
            file
        );
        assert!(find_cursor_binary(Some(dir.join("missing").to_str().unwrap())).is_err());
        fs::remove_dir_all(&dir).ok();
    }
}

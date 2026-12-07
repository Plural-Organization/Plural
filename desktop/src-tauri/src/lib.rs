// The Plural desktop app: one window over the sessions this computer hosts, in Rust on Tauri. The
// page is the same React app the browser gets (app/); it reaches this computer only through
// `window.plural`, which bridge.js defines on top of the commands below.

pub mod analytics;
pub mod daemon;
pub mod git;
pub mod paths;
pub mod rooms;
pub mod services;
pub mod tray;
pub mod voice;

use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use once_cell::sync::Lazy;
use regex::Regex;
use serde_json::{json, Value};
use tauri::ipc::{InvokeBody, Request};
use tauri::menu::{CheckMenuItem, Menu, MenuItem, PredefinedMenuItem, Submenu};
use tauri::webview::{PageLoadEvent, PermissionKind, PermissionResponse};
use tauri::{AppHandle, Emitter, Manager, RunEvent, WebviewUrl, WebviewWindow, WebviewWindowBuilder, Wry};
use tauri_plugin_autostart::ManagerExt as _;
use tauri_plugin_clipboard_manager::ClipboardExt;
use tauri_plugin_dialog::DialogExt;
use tauri_plugin_global_shortcut::{GlobalShortcutExt, ShortcutState};
use tauri_plugin_opener::OpenerExt;

use crate::analytics::{model_family, provider_key, Analytics, FROM_PAGE};
use crate::daemon::{forward_starting, send_starting, send_trusted, socket_path, Reply};
use crate::rooms::StartedHere;
use crate::services::Login;
use crate::tray::{PluralTray, TrayAction, TrayPayload};
use crate::voice::Voice;

const MAIN: &str = "main";
const INSTALL: &str = "curl -fsSL https://raw.githubusercontent.com/Plural-Organization/Plural/main/install.sh | sh";
const IMAGE_BYTES: usize = 25_000_000;

struct Shell {
    started: StartedHere,
    analytics: Arc<Analytics>,
    login: Arc<Login>,
    voice: Voice,
    tray: Mutex<Option<PluralTray<Wry>>>,
    /// Menu actions sent before the page could hear them, delivered once it has loaded.
    pending: Mutex<Vec<Value>>,
    loaded: AtomicBool,
    /// The app's own page, where a window that was taken elsewhere goes back to.
    home: Mutex<Option<tauri::Url>>,
    quitting: AtomicBool,
    quick: Option<String>,
}

fn shell(app: &AppHandle) -> tauri::State<'_, Shell> {
    app.state::<Shell>()
}

// ---------------------------------------------------------------------------------------------
// The window.

fn dark() -> bool {
    // The window's own theme is known only once it exists; until then, what macOS says.
    std::process::Command::new("defaults")
        .args(["read", "-g", "AppleInterfaceStyle"])
        .output()
        .map(|out| String::from_utf8_lossy(&out.stdout).trim() == "Dark")
        .unwrap_or(false)
}

fn own(url: &tauri::Url) -> bool {
    match url.scheme() {
        "tauri" => url.host_str() == Some("localhost"),
        "http" | "https" => url.host_str() == Some("tauri.localhost") || (cfg!(debug_assertions) && url.host_str() == Some("localhost")),
        _ => false,
    }
}

fn create_window(app: &AppHandle, quiet: bool) -> tauri::Result<WebviewWindow> {
    let size = std::env::var("PLURAL_GUI_SIZE").ok();
    let dimension = |index: usize, fallback: f64| size.as_deref().and_then(|s| s.split('x').nth(index)).and_then(|n| n.parse().ok()).unwrap_or(fallback);
    let background = if dark() { tauri::window::Color(0, 0, 0, 255) } else { tauri::window::Color(0xfc, 0xfc, 0xfc, 255) };
    let builder = WebviewWindowBuilder::new(app, MAIN, WebviewUrl::App("index.html".into()))
        .title("Plural")
        .inner_size(dimension(0, 1280.0), dimension(1, 820.0))
        .min_inner_size(720.0, 480.0)
        // Shown at once over the theme's colour, so there is no white flash; started at login it stays hidden.
        // (Shown only once the page loaded, WebKit may never finish loading it in an app that is not active.)
        .visible(!quiet)
        .background_color(background)
        .initialization_script(include_str!("bridge.js"))
        .user_agent(&format!("plural/{} (desktop)", app.package_info().version))
        // WebKit asks here for every frame, so web pages pass: the preview frame shows them. Links in the
        // app's own page go to the browser from bridge.js; anything else (file:, data:) is refused.
        .on_navigation(|url| own(url) || matches!(url.scheme(), "http" | "https") || url.as_str() == "about:blank")
        // The microphone is for the composer's voice input; nothing gets the camera.
        .on_permission_request(|_, kind| match kind {
            PermissionKind::Camera => PermissionResponse::Deny,
            _ => PermissionResponse::Default,
        })
        .on_page_load(move |window, payload| {
            let app = window.app_handle();
            let shell = shell(app);
            // A reload the page starts itself: menu actions wait until it is back.
            // Only the window's own page reports here (frames do not). One that left the app without a click
            // (a form, a script, a refresh to a web page) goes to the browser, and the window back to the app.
            if !own(payload.url()) {
                if payload.event() == PageLoadEvent::Started {
                    if matches!(payload.url().scheme(), "http" | "https") {
                        let _ = app.opener().open_url(payload.url().as_str(), None::<&str>);
                    }
                    if let Some(home) = shell.home.lock().unwrap().clone() {
                        let _ = window.navigate(home);
                    }
                }
                return;
            }
            if payload.event() == PageLoadEvent::Started {
                shell.loaded.store(false, Ordering::SeqCst);
                return;
            }
            shell.home.lock().unwrap().get_or_insert_with(|| payload.url().clone());
            shell.loaded.store(true, Ordering::SeqCst);
            for event in std::mem::take(&mut *shell.pending.lock().unwrap()) {
                let _ = window.emit("plural:menu", event);
            }
        });
    #[cfg(target_os = "macos")]
    let builder = builder.title_bar_style(tauri::TitleBarStyle::Overlay).hidden_title(true).traffic_light_position(tauri::LogicalPosition::new(13.0, 13.0));
    let window = builder.build()?;
    shell(app).loaded.store(false, Ordering::SeqCst);
    Ok(window)
}

/// Brings the window to the front, making it again when it was closed.
fn show_main(app: &AppHandle) -> Option<WebviewWindow> {
    let window = match app.get_webview_window(MAIN) {
        Some(window) => window,
        None => create_window(app, false).ok()?,
    };
    let _ = window.unminimize();
    let _ = window.show();
    let _ = window.set_focus();
    Some(window)
}

/// Tells the page about a menu action once it is there to hear it.
fn to_page(app: &AppHandle, action: &str, detail: Option<Value>) {
    let event = json!({ "action": action, "detail": detail });
    let Some(window) = show_main(app) else { return };
    let shell = shell(app);
    if shell.loaded.load(Ordering::SeqCst) {
        let _ = window.emit("plural:menu", event);
    } else {
        shell.pending.lock().unwrap().push(event);
    }
}

/// A menu action for the page as it is, without bringing the window up.
fn to_open_page(app: &AppHandle, action: &str) {
    if let Some(window) = app.get_webview_window(MAIN) {
        let _ = window.emit("plural:menu", json!({ "action": action }));
    }
}

fn menu(app: &AppHandle, quick: Option<&str>) -> tauri::Result<Menu<Wry>> {
    let name = "Plural";
    let app_menu = Submenu::with_items(
        app,
        name,
        true,
        &[
            &PredefinedMenuItem::about(app, Some(&format!("About {name}")), None)?,
            &PredefinedMenuItem::separator(app)?,
            &PredefinedMenuItem::services(app, None)?,
            &PredefinedMenuItem::separator(app)?,
            &PredefinedMenuItem::hide(app, None)?,
            &PredefinedMenuItem::hide_others(app, None)?,
            &PredefinedMenuItem::show_all(app, None)?,
            &PredefinedMenuItem::separator(app)?,
            &MenuItem::with_id(app, "app:quit", format!("Quit {name}"), true, Some("CmdOrCtrl+Q"))?,
        ],
    )?;
    let at_login = app.autolaunch().is_enabled().unwrap_or(false);
    let file = Submenu::with_items(
        app,
        "File",
        true,
        &[
            &MenuItem::with_id(app, "menu:new-session", "New Session…", true, Some("CmdOrCtrl+N"))?,
            &MenuItem::with_id(app, "menu:join-session", "Join a Session…", true, Some("CmdOrCtrl+J"))?,
            &PredefinedMenuItem::separator(app)?,
            &MenuItem::with_id(app, "menu:mission", "Mission Control", true, Some("CmdOrCtrl+Shift+M"))?,
            // The shortcut is global (registered below); here it is only shown.
            &MenuItem::with_id(app, "menu:quick-prompt", format!("Quick Prompt…{}", quick.map(|q| format!("  {q}")).unwrap_or_default()), true, None::<&str>)?,
            &PredefinedMenuItem::separator(app)?,
            &PredefinedMenuItem::close_window(app, None)?,
        ],
    )?;
    // Only the installed app: a development build would register its own binary to open at login.
    if !cfg!(debug_assertions) {
        file.insert(&CheckMenuItem::with_id(app, "menu:open-at-login", "Open at Login", true, at_login, None::<&str>)?, 5)?;
    }
    let edit = Submenu::with_items(
        app,
        "Edit",
        true,
        &[
            &PredefinedMenuItem::undo(app, None)?,
            &PredefinedMenuItem::redo(app, None)?,
            &PredefinedMenuItem::separator(app)?,
            &PredefinedMenuItem::cut(app, None)?,
            &PredefinedMenuItem::copy(app, None)?,
            &PredefinedMenuItem::paste(app, None)?,
            &PredefinedMenuItem::select_all(app, None)?,
        ],
    )?;
    let view = Submenu::with_items(
        app,
        "View",
        true,
        &[&MenuItem::with_id(app, "view:reload", "Reload", true, Some("CmdOrCtrl+R"))?, &PredefinedMenuItem::fullscreen(app, None)?],
    )?;
    let window = Submenu::with_items(
        app,
        "Window",
        true,
        &[
            &PredefinedMenuItem::minimize(app, None)?,
            &PredefinedMenuItem::maximize(app, None)?,
            &PredefinedMenuItem::separator(app)?,
            &PredefinedMenuItem::close_window(app, None)?,
        ],
    )?;
    Menu::with_items(app, &[&app_menu, &file, &edit, &view, &window])
}

fn on_menu(app: &AppHandle, id: &str) {
    match id {
        "app:quit" => quit(app),
        "menu:new-session" => to_open_page(app, "new-session"),
        "menu:join-session" => to_open_page(app, "join-session"),
        "menu:mission" => to_open_page(app, "mission"),
        "menu:quick-prompt" => to_page(app, "quick-prompt", None),
        "menu:open-at-login" => {
            let launcher = app.autolaunch();
            let on = launcher.is_enabled().unwrap_or(false);
            let _ = if on { launcher.disable() } else { launcher.enable() };
        }
        "view:reload" => {
            if let Some(window) = app.get_webview_window(MAIN) {
                shell(app).loaded.store(false, Ordering::SeqCst);
                let _ = window.eval("location.reload()");
            }
        }
        _ => on_tray(app, id),
    }
}

fn on_tray(app: &AppHandle, id: &str) {
    let action = shell(app).tray.lock().unwrap().as_ref().and_then(|tray| tray.action(id));
    match action {
        Some(TrayAction::Show) => {
            show_main(app);
        }
        Some(TrayAction::Quit) => quit(app),
        Some(TrayAction::Item(item)) => match item["action"].as_str() {
            Some("mission") => to_page(app, "mission", None),
            Some("quick") => to_page(app, "quick-prompt", None),
            Some("open") => to_page(app, "tray", Some(item)),
            // Answering goes through the page, which knows the session; it comes back if it was closed.
            _ => match app.get_webview_window(MAIN) {
                Some(window) if shell(app).loaded.load(Ordering::SeqCst) => {
                    let _ = window.emit("plural:menu", json!({ "action": "tray", "detail": item }));
                }
                _ => to_page(app, "tray", Some(item)),
            },
        },
        None => {}
    }
}

// ---------------------------------------------------------------------------------------------
// Commands behind `window.plural`. Only the app's own page in the main window may call them: the
// capability file gives remote pages (the preview) no access at all, and each command checks the
// window it came from.

type Answer<T> = Result<T, String>;

fn main_page(webview: &tauri::Webview) -> Answer<()> {
    let url = webview.url().map_err(|error| error.to_string())?;
    if webview.label() == MAIN && own(&url) {
        Ok(())
    } else {
        Err("Only the app's own page may ask.".into())
    }
}

#[tauri::command]
async fn daemon(app: AppHandle, webview: tauri::Webview, request: Value) -> Answer<Reply> {
    if main_page(&webview).is_err() {
        return Ok(Reply::refused("not_allowed", "Only the app's own page may ask the engine."));
    }
    let reply = forward_starting(&request).await;
    if let Some(begun) = shell(&app).started.observe(&request, &reply) {
        shell(&app).analytics.track("session_started", &json!({ "share": if begun.local { "local" } else { "relay" }, "resumed": begun.resumed }));
    }
    Ok(reply)
}

#[tauri::command]
fn whoami() -> Value {
    let name = std::env::var("USER").unwrap_or_default();
    json!({ "name": name, "platform": if cfg!(target_os = "macos") { "darwin" } else if cfg!(windows) { "win32" } else { "linux" } })
}

/// The person chooses in the app's own dialog, and the app tells the daemon which folder it was: the
/// page only ever holds the id it gets back, never a path it could name itself (ADR 0022).
#[tauri::command]
async fn pick_folder(app: AppHandle, webview: tauri::Webview) -> Answer<Option<Value>> {
    main_page(&webview)?;
    let (sender, receiver) = tokio::sync::oneshot::channel();
    let mut dialog = app.dialog().file().set_title("Open a project folder").set_can_create_directories(true);
    if let Some(window) = app.get_webview_window(MAIN) {
        dialog = dialog.set_parent(&window);
    }
    dialog.pick_folder(move |picked| {
        let _ = sender.send(picked);
    });
    let Some(picked) = receiver.await.ok().flatten() else { return Ok(None) };
    let path = picked.into_path().map_err(|error| error.to_string())?;
    let reply = send_starting(&json!({ "method": "POST", "path": "/v1/folders", "body": { "path": path } })).await;
    let folder = reply.field("folder").and_then(Value::as_str);
    let Some(folder) = folder.filter(|_| reply.status == 200) else {
        let message =
            reply.field("error").and_then(|error| error.get("message")).and_then(Value::as_str).unwrap_or("Plural's engine did not take that folder.");
        return Err(message.to_string());
    };
    let fallback = path.file_name().map(|name| name.to_string_lossy().to_string()).unwrap_or_default();
    // The path the daemon names (symlinks resolved) is the one the lists of sessions and rooms use too.
    Ok(Some(json!({
        "folder": folder,
        "name": reply.field("name").and_then(Value::as_str).map(str::to_string).unwrap_or(fallback),
        "path": reply.field("path").and_then(Value::as_str).map(str::to_string).unwrap_or_else(|| path.to_string_lossy().to_string()),
    })))
}

/// The official MCP registry, read here so the page needs no cross-origin access.
#[tauri::command]
async fn mcp_registry(query: String, cursor: Option<String>) -> Answer<Value> {
    let mut params = vec![("limit", "30".to_string()), ("version", "latest".to_string())];
    if !query.trim().is_empty() {
        params.push(("search", query.trim().to_string()));
    }
    if let Some(cursor) = cursor.filter(|cursor| !cursor.is_empty()) {
        params.push(("cursor", cursor));
    }
    let client = reqwest::Client::builder().timeout(Duration::from_secs(15)).build().map_err(|error| error.to_string())?;
    let response = client.get("https://registry.modelcontextprotocol.io/v0.1/servers").query(&params).send().await.map_err(|error| error.to_string())?;
    if !response.status().is_success() {
        return Err(format!("the MCP registry answered {}", response.status().as_u16()));
    }
    response.json().await.map_err(|error| error.to_string())
}

/// Git for the Changes panel: only in the folder of a session this app started. The daemon says where a room works.
async fn session_folder(app: &AppHandle, room: &str) -> Answer<PathBuf> {
    if !shell(app).started.has(room) {
        return Err("this app does not host that session".into());
    }
    let reply = send_starting(&json!({ "method": "GET", "path": "/v1/rooms" })).await;
    let rooms = reply.field("rooms").and_then(Value::as_array).cloned().unwrap_or_default();
    rooms
        .iter()
        .find(|item| item.get("room").and_then(Value::as_str) == Some(room))
        .and_then(|item| item.get("project")?.get("path")?.as_str())
        .map(PathBuf::from)
        .ok_or_else(|| "the engine does not know where that session works".to_string())
}

#[tauri::command]
async fn git_status(app: AppHandle, room: String) -> Answer<git::GitStatus> {
    git::status(&session_folder(&app, &room).await?).await
}

#[tauri::command]
async fn git_diff(app: AppHandle, room: String, path: String) -> Answer<String> {
    git::diff(&session_folder(&app, &room).await?, &path).await
}

#[tauri::command]
async fn git_discard_file(app: AppHandle, room: String, path: String) -> Answer<()> {
    git::discard_file(&session_folder(&app, &room).await?, &path).await
}

#[tauri::command]
async fn git_discard_hunk(app: AppHandle, room: String, path: String, hunk: String) -> Answer<()> {
    git::discard_hunk(&session_folder(&app, &room).await?, &path, &hunk).await
}

#[tauri::command]
async fn git_stage(app: AppHandle, room: String, paths: Vec<String>) -> Answer<()> {
    git::stage(&session_folder(&app, &room).await?, &paths).await
}

#[tauri::command]
async fn git_unstage(app: AppHandle, room: String, paths: Vec<String>) -> Answer<()> {
    git::unstage(&session_folder(&app, &room).await?, &paths).await
}

#[tauri::command]
async fn git_commit(app: AppHandle, room: String, message: String, all: bool) -> Answer<String> {
    git::commit(&session_folder(&app, &room).await?, &message, all).await
}

#[tauri::command]
fn copy(app: AppHandle, text: String) -> Answer<()> {
    app.clipboard().write_text(text).map_err(|error| error.to_string())
}

/// Read only when the join window opens, to offer a link the person just copied.
#[tauri::command]
fn paste(app: AppHandle) -> String {
    app.clipboard().read_text().unwrap_or_default().chars().take(4096).collect()
}

/// Shows a folder in Finder without opening anything in it (an app bundle, a script).
#[tauri::command]
fn reveal(app: AppHandle, folder: Value) -> String {
    let Some(folder) = folder.as_str().filter(|folder| !folder.is_empty() && Path::new(folder).is_absolute()) else { return "not a folder".into() };
    if !std::fs::metadata(folder).map(|info| info.is_dir()).unwrap_or(false) {
        return "not a folder".into();
    }
    match app.opener().reveal_item_in_dir(folder) {
        Ok(()) => String::new(),
        Err(error) => error.to_string(),
    }
}

static OPEN_URL: Lazy<Regex> = Lazy::new(|| Regex::new(r"^https://(t\.me|plrl\.host|github\.com|skills\.sh|docs\.plrl\.host)/").unwrap());

#[tauri::command]
fn open_url(app: AppHandle, url: String) {
    if OPEN_URL.is_match(&url) {
        let _ = app.opener().open_url(url, None::<&str>);
    }
}

/// A link the page opens in a new window (`target=_blank`, `window.open`): to the browser, as the
/// Electron app's window-open handler did. Only web links.
#[tauri::command]
fn open_link(app: AppHandle, webview: tauri::Webview, url: String) -> Answer<()> {
    main_page(&webview)?;
    let parsed = tauri::Url::parse(&url).map_err(|error| error.to_string())?;
    if matches!(parsed.scheme(), "http" | "https") {
        app.opener().open_url(parsed.as_str(), None::<&str>).map_err(|error| error.to_string())?;
    }
    Ok(())
}

#[tauri::command]
async fn engine(app: AppHandle) -> Value {
    let found = services::engine().await;
    // A check that failed says nothing about the account.
    if found.engine.installed && found.engine.problem.is_none() {
        shell(&app).analytics.set_account(found.account.linked, found.account.email.as_deref());
    }
    json!(found)
}

#[tauri::command]
async fn teams() -> Value {
    json!(services::teams().await)
}

#[tauri::command]
async fn team_use(id: String) -> Value {
    services::use_team(&id).await
}

#[tauri::command]
async fn team_create(app: AppHandle, name: String, member: String) -> Value {
    let made = services::team_create(&name, &member).await;
    if made["ok"] == true {
        shell(&app).analytics.track("team_created", &Value::Null);
    }
    made
}

#[tauri::command]
async fn team_join(app: AppHandle, code: String, member: String, relay: Option<String>) -> Value {
    let joined = services::team_join(&code, &member, relay.as_deref().filter(|relay| !relay.is_empty())).await;
    if joined["ok"] == true {
        shell(&app).analytics.track("team_joined", &Value::Null);
    }
    joined
}

#[tauri::command]
async fn team_invite() -> Value {
    services::team_invite().await
}

#[tauri::command]
async fn team_members() -> Value {
    services::team_members().await
}

#[tauri::command]
async fn team_leave() -> Value {
    services::team_leave().await
}

/// The installer runs where the person sees it, in their own terminal, never hidden in the app.
#[tauri::command]
fn install_engine() -> Value {
    if cfg!(target_os = "macos") {
        let _ = std::process::Command::new("osascript")
            .args(["-e", &format!("tell application \"Terminal\" to do script \"{INSTALL}\""), "-e", "tell application \"Terminal\" to activate"])
            .spawn();
        return json!({ "opened": true, "command": INSTALL });
    }
    json!({ "opened": false, "command": INSTALL })
}

// Async, so it runs on the runtime that starts and reads the sign-in process.
#[tauri::command]
async fn login(app: AppHandle) {
    let handle = app.clone();
    shell(&app).login.start(move |event| {
        if let Some(url) = event.get("url").and_then(Value::as_str) {
            let _ = handle.opener().open_url(url, None::<&str>);
        }
        if let Some(window) = handle.get_webview_window(MAIN) {
            let _ = window.emit("plural:login-event", event);
        }
    });
}

#[tauri::command]
fn login_cancel(app: AppHandle) {
    shell(&app).login.cancel();
}

#[tauri::command]
async fn logout(app: AppHandle) {
    services::logout().await;
    shell(&app).analytics.set_account(false, None);
}

#[tauri::command]
fn voice(app: AppHandle) -> Value {
    shell(&app).voice.status()
}

fn header(request: &Request<'_>, name: &str) -> String {
    let raw = request.headers().get(name).and_then(|value| value.to_str().ok()).unwrap_or("");
    daemon::decode_component(raw).unwrap_or_default()
}

fn raw_body(request: &Request<'_>) -> Vec<u8> {
    match request.body() {
        InvokeBody::Raw(bytes) => bytes.clone(),
        InvokeBody::Json(_) => Vec::new(),
    }
}

#[tauri::command]
async fn transcribe(app: AppHandle, request: Request<'_>) -> Answer<Value> {
    let audio = raw_body(&request);
    let lang = header(&request, "x-plural-lang");
    let heard = shell(&app).voice.transcribe(&audio, &lang).await;
    if heard["ok"] == true {
        shell(&app).analytics.track("voice_used", &json!({ "engine": heard["engine"] }));
    }
    Ok(heard)
}

/// A picture from the chat, as the page has it: checked to be a picture by its bytes, kept to the
/// host's size limit, and named after its file without any folder in the name.
pub fn chat_image(name: &str, data: &[u8]) -> Option<String> {
    if data.is_empty() || data.len() > IMAGE_BYTES {
        return None;
    }
    let starts = |bytes: &[u8], at: usize| data.get(at..at + bytes.len()) == Some(bytes);
    let ext = if starts(&[0x89, 0x50, 0x4e, 0x47], 0) {
        "png"
    } else if starts(&[0xff, 0xd8, 0xff], 0) {
        "jpg"
    } else if starts(&[0x47, 0x49, 0x46, 0x38], 0) {
        "gif"
    } else if starts(&[0x52, 0x49, 0x46, 0x46], 0) && starts(&[0x57, 0x45, 0x42, 0x50], 8) {
        "webp"
    } else {
        return None;
    };
    let base = Path::new(name).file_name().map(|file| file.to_string_lossy().to_string()).unwrap_or_default();
    let cleaned: String = base.chars().map(|c| if c.is_alphanumeric() || matches!(c, ' ' | '.' | '_' | '-') { c } else { '_' }).collect();
    let cleaned = cleaned.trim_start_matches('.');
    let stem = match cleaned.rfind('.') {
        Some(at) => &cleaned[..at],
        None => cleaned,
    };
    let stem: String = stem.chars().take(120).collect();
    Some(format!("{}.{ext}", if stem.is_empty() { "image" } else { &stem }))
}

#[tauri::command]
async fn image_save(app: AppHandle, request: Request<'_>) -> Answer<Option<String>> {
    let data = raw_body(&request);
    let Some(name) = chat_image(&header(&request, "x-plural-name"), &data) else { return Ok(None) };
    let downloads = app.path().download_dir().unwrap_or_default();
    let (sender, receiver) = tokio::sync::oneshot::channel();
    let mut dialog = app.dialog().file().set_directory(&downloads).set_file_name(&name);
    if let Some(window) = app.get_webview_window(MAIN) {
        dialog = dialog.set_parent(&window);
    }
    dialog.save_file(move |picked| {
        let _ = sender.send(picked);
    });
    let Some(picked) = receiver.await.ok().flatten() else { return Ok(None) };
    let path = picked.into_path().map_err(|error| error.to_string())?;
    std::fs::write(&path, &data).map_err(|error| error.to_string())?;
    Ok(Some(path.to_string_lossy().to_string()))
}

#[tauri::command]
async fn image_open(app: AppHandle, request: Request<'_>) -> Answer<String> {
    use std::os::unix::fs::{DirBuilderExt, OpenOptionsExt};
    let data = raw_body(&request);
    let Some(name) = chat_image(&header(&request, "x-plural-name"), &data) else { return Ok("not a picture".into()) };
    let stamp = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_millis()).unwrap_or(0);
    let folder = std::env::temp_dir().join("plural-images").join(stamp.to_string());
    std::fs::DirBuilder::new().recursive(true).mode(0o700).create(&folder).map_err(|error| error.to_string())?;
    let path = folder.join(name);
    let mut file = std::fs::OpenOptions::new().write(true).create(true).truncate(true).mode(0o600).open(&path).map_err(|error| error.to_string())?;
    std::io::Write::write_all(&mut file, &data).map_err(|error| error.to_string())?;
    // The default viewer for a picture: Preview on a Mac.
    Ok(match app.opener().open_path(path.to_string_lossy(), None::<&str>) {
        Ok(()) => String::new(),
        Err(error) => error.to_string(),
    })
}

#[tauri::command]
fn set_tray(app: AppHandle, payload: Value) {
    let valid = payload.get("items").is_some_and(Value::is_array) && payload.get("strings").is_some_and(Value::is_object);
    if !valid {
        return;
    }
    if let Ok(parsed) = serde_json::from_value::<TrayPayload>(payload) {
        if let Some(tray) = shell(&app).tray.lock().unwrap().as_ref() {
            tray.update(&app, Some(parsed));
        }
    }
}

#[tauri::command]
fn analytics_status(app: AppHandle) -> Value {
    shell(&app).analytics.status()
}

#[tauri::command]
fn analytics_consent(app: AppHandle, on: Value) -> Value {
    shell(&app).analytics.set_consent(on == Value::Bool(true))
}

#[tauri::command]
fn analytics_heard(app: AppHandle, answer: Value) {
    shell(&app).analytics.set_heard_from(&answer);
}

#[tauri::command]
fn analytics_first_run(app: AppHandle) {
    shell(&app).analytics.first_run();
}

/// An agent was set up: what is counted is a key for the provider and a family for the model, worked
/// out here from what the page says, never the words themselves.
#[tauri::command]
fn agent_configured(app: AppHandle, provider: Value, model: Value) {
    let provider = match &provider {
        Value::String(text) => text.clone(),
        other => other.to_string(),
    };
    shell(&app).analytics.track("agent_configured", &json!({ "provider": provider_key(&provider), "model_family": model_family(model.as_str()) }));
}

#[tauri::command]
fn track(app: AppHandle, name: Value, properties: Value) {
    if let Some(name) = name.as_str().filter(|name| FROM_PAGE.contains(name)) {
        shell(&app).analytics.track(name, &properties);
    }
}

// ---------------------------------------------------------------------------------------------
// Start and quit.

/// Opened from the Dock, the app gets launchd's short PATH; the installer puts plural-host in these.
fn widen_path() {
    let home = dirs::home_dir().unwrap_or_default();
    let current = std::env::var("PATH").unwrap_or_default();
    let mut parts: Vec<String> = current.split(':').filter(|part| !part.is_empty()).map(str::to_string).collect();
    for extra in [home.join(".local/bin").to_string_lossy().to_string(), "/opt/homebrew/bin".into(), "/usr/local/bin".into()] {
        if !current.contains(&extra) {
            parts.push(extra);
        }
    }
    std::env::set_var("PATH", parts.join(":"));
}

/// Which engine the app uses: what the person set, else a development checkout's, else the one the
/// app carries, else plural-host from PATH. Answers whether it is the one the app carries.
fn choose_engine(resources: Option<PathBuf>) -> bool {
    if std::env::var_os("PLURAL_HOST_CMD").is_some() {
        return false;
    }
    let repo = std::env::var_os("PLURAL_REPO").map(PathBuf::from).unwrap_or_else(|| Path::new(env!("CARGO_MANIFEST_DIR")).join("../.."));
    let checkout = repo.join(".venv/bin/plural-host");
    if cfg!(debug_assertions) && checkout.exists() {
        std::env::set_var("PLURAL_HOST_CMD", checkout);
        return false;
    }
    if let Some(bundled) = resources.map(|dir| dir.join("plural-host/plural-host")).filter(|path| path.exists()) {
        std::env::set_var("PLURAL_HOST_CMD", bundled);
        return true;
    }
    false
}

/// The daemon outlives the app, so after an update the one running may be the old engine: it is
/// ended, after a yes when rooms run on it, and the engine this app carries starts on the next call.
async fn replace_old_engine(app: AppHandle) {
    let version = app.package_info().version.to_string();
    let asker = app.clone();
    daemon::replace_stale_daemon(&version, move |rooms| async move {
        let detail = match rooms {
            None => "The engine that was running is older than this app. Restarting it ends the sessions open on it.".to_string(),
            Some(count) => format!(
                "The engine that was running is older than this app. Restarting it ends the {count} session{} open on it; you can continue them afterwards.",
                if count == 1 { "" } else { "s" }
            ),
        };
        let (sender, receiver) = tokio::sync::oneshot::channel();
        asker
            .dialog()
            .message(detail)
            .title("Plural was updated")
            .buttons(tauri_plugin_dialog::MessageDialogButtons::OkCancelCustom("Restart".into(), "Not now".into()))
            .show(move |yes| {
                let _ = sender.send(yes);
            });
        receiver.await.unwrap_or(false)
    })
    .await;
}

/// Ends the rooms this app started (a few seconds at most: a part that hangs must not keep the app
/// from quitting), sends the last analytics, and exits.
fn quit(app: &AppHandle) {
    if shell(app).quitting.swap(true, Ordering::SeqCst) {
        return;
    }
    let work = wind_down(app);
    let handle = app.clone();
    tauri::async_runtime::spawn(async move {
        work.await;
        handle.exit(0);
    });
}

/// Ending the rooms this app started and sending what analytics holds, five seconds at most. Run once:
/// the rooms are taken from the list, so a second run has nothing to end.
fn wind_down(app: &AppHandle) -> impl std::future::Future<Output = ()> {
    let shell = shell(app);
    let stops = shell.started.take_stops();
    let analytics = Arc::clone(&shell.analytics);
    async move {
        let socket = socket_path();
        let work = async {
            let mut ending = tokio::task::JoinSet::new();
            for stop in stops {
                let socket = socket.clone();
                ending.spawn(async move { send_trusted(&stop, &socket, Some(Duration::from_secs(5))).await });
            }
            tokio::join!(async { while ending.join_next().await.is_some() {} }, analytics.flush());
        };
        let _ = tokio::time::timeout(Duration::from_secs(5), work).await;
    }
}

pub fn run() {
    widen_path();
    let quick = match std::env::var("PLURAL_QUICK_SHORTCUT") {
        Ok(value) if value == "off" => None,
        Ok(value) if !value.is_empty() => Some(value),
        _ => Some("Alt+Space".to_string()),
    };
    // Started at login, the app only brings the engine up for the web page and waits in the menu bar.
    let hidden = std::env::args().any(|arg| arg == "--hidden");
    let shortcut = quick.clone();

    let app = tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_clipboard_manager::init())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_autostart::init(tauri_plugin_autostart::MacosLauncher::LaunchAgent, Some(vec!["--hidden"])))
        .plugin(
            tauri_plugin_global_shortcut::Builder::new()
                .with_handler(|app, _shortcut, event| {
                    if event.state() == ShortcutState::Pressed {
                        to_page(app, "quick-prompt", None);
                    }
                })
                .build(),
        )
        .invoke_handler(tauri::generate_handler![
            daemon,
            whoami,
            pick_folder,
            mcp_registry,
            git_status,
            git_diff,
            git_discard_file,
            git_discard_hunk,
            git_stage,
            git_unstage,
            git_commit,
            copy,
            paste,
            reveal,
            open_url,
            open_link,
            engine,
            teams,
            team_use,
            team_create,
            team_join,
            team_invite,
            team_members,
            team_leave,
            install_engine,
            login,
            login_cancel,
            logout,
            voice,
            transcribe,
            image_save,
            image_open,
            set_tray,
            analytics_status,
            analytics_consent,
            analytics_heard,
            analytics_first_run,
            agent_configured,
            track,
        ])
        .setup(move |app| {
            let handle = app.handle().clone();
            let resources = app.path().resource_dir().ok();
            let bundled = choose_engine(resources.clone());
            let helper = resources.map(|dir| dir.join("plural-speech")).filter(|path| path.exists()).or_else(|| {
                // While developing, the helper build-speech.mjs made in this checkout.
                cfg!(debug_assertions).then(|| Path::new(env!("CARGO_MANIFEST_DIR")).join("../bin/plural-speech"))
            });
            let packaged = !cfg!(debug_assertions);
            // The folder the Electron app kept its choices in (userData, by its name), so the person's answer
            // to the notice and this install's id carry over.
            let data = dirs::data_dir().map(|dir| dir.join("Plural")).unwrap_or_else(paths::data_dir);
            let analytics = Analytics::new(data.join("analytics.json"), &app.package_info().version.to_string(), analytics::allowed(packaged));
            app.manage(Shell {
                started: StartedHere::default(),
                analytics,
                login: Arc::new(Login::default()),
                voice: Voice::new(helper),
                tray: Mutex::new(None),
                pending: Mutex::new(Vec::new()),
                loaded: AtomicBool::new(false),
                home: Mutex::new(None),
                quitting: AtomicBool::new(false),
                quick: shortcut.clone(),
            });
            app.set_menu(menu(&handle, shortcut.as_deref())?)?;
            app.on_menu_event(|app, event| on_menu(app, event.id().as_ref()));
            // The window first, at once: the check of the running engine goes on behind it.
            create_window(&handle, hidden)?;
            *shell(&handle).tray.lock().unwrap() = Some(PluralTray::new(&handle, shell(&handle).quick.clone())?);
            if let Some(quick) = &shortcut {
                if handle.global_shortcut().register(quick.as_str()).is_err() {
                    eprintln!("could not register {quick} for the quick prompt");
                }
            }
            // Stopped from a terminal, the app still ends the rooms it started.
            let signalled = handle.clone();
            tauri::async_runtime::spawn(async move {
                use tokio::signal::unix::{signal, SignalKind};
                let (Ok(mut interrupt), Ok(mut terminate)) = (signal(SignalKind::interrupt()), signal(SignalKind::terminate())) else { return };
                tokio::select! {
                    _ = interrupt.recv() => {}
                    _ = terminate.recv() => {}
                }
                quit(&signalled);
            });
            let engine_check = bundled.then(|| replace_old_engine(handle.clone()));
            tauri::async_runtime::spawn(async move {
                if let Some(check) = engine_check {
                    check.await;
                }
                // Started at login the window stays hidden and its page may not load until it is shown,
                // so the app brings the engine up itself: what it is for then is the engine.
                if hidden {
                    send_starting(&json!({ "method": "GET", "path": "/v1/status" })).await;
                }
            });
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("the app could not start");

    app.run(|app, event| match event {
        RunEvent::WindowEvent { label, event: tauri::WindowEvent::Destroyed, .. } if label == MAIN => {
            // The page that watched approvals is gone; the tray must not offer stale ones.
            let shell = shell(app);
            shell.loaded.store(false, Ordering::SeqCst);
            let tray = shell.tray.lock().unwrap();
            if let Some(tray) = tray.as_ref() {
                tray.update(app, None);
            }
        }
        RunEvent::ExitRequested { code, api, .. } => {
            // The last window closing leaves the app in the menu bar; a quit goes through `quit`.
            if !shell(app).quitting.load(Ordering::SeqCst) {
                api.prevent_exit();
                if code.is_some() || !cfg!(target_os = "macos") {
                    quit(app);
                }
            }
        }
        // Quit from the Dock, at logout or shutdown, the app ends without asking first: what `quit` does
        // happens here, before it is gone.
        RunEvent::Exit => {
            if !shell(app).quitting.swap(true, Ordering::SeqCst) {
                tauri::async_runtime::block_on(wind_down(app));
            }
        }
        #[cfg(target_os = "macos")]
        RunEvent::Reopen { has_visible_windows, .. } if !has_visible_windows => {
            show_main(app);
        }
        _ => {}
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn pictures_are_checked_and_named() {
        let png = [0x89, 0x50, 0x4e, 0x47, 0, 0, 0, 0];
        assert_eq!(chat_image("../../etc/shot.png", &png).as_deref(), Some("shot.png"));
        assert_eq!(chat_image("ev il$.jpeg", &png).as_deref(), Some("ev il_.png"));
        assert_eq!(chat_image("", &png).as_deref(), Some("image.png"));
        assert_eq!(chat_image(".hidden", &png).as_deref(), Some("hidden.png"));
        assert_eq!(chat_image("x.png", b"not a picture"), None);
        assert_eq!(chat_image("x.png", &[]), None);
    }

    #[test]
    fn only_listed_links_open() {
        assert!(OPEN_URL.is_match("https://github.com/x"));
        assert!(!OPEN_URL.is_match("https://evil.com/github.com/"));
        assert!(!OPEN_URL.is_match("http://github.com/x"));
    }
}

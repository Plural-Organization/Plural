// What the app does for its page with the engine's daemon (ADR 0022): check that a call is one the page
// may make, send it over the daemon's socket and hand the answer back; start the daemon when nobody
// answers; end a daemon left over from an older version of the app. A call never fails with an error:
// one that cannot be made is a reply with status 0 and an error body, which the page turns into an error.

use std::os::unix::fs::{DirBuilderExt, FileTypeExt, MetadataExt, PermissionsExt};
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::Mutex;
use std::time::{Duration, Instant};

use bytes::Bytes;
use http_body_util::{BodyExt, Full, Limited};
use once_cell::sync::Lazy;
use regex::Regex;
use serde::Serialize;
use serde_json::{json, Value};
use tokio::net::UnixStream;
use tokio::sync::Mutex as AsyncMutex;

use crate::paths::{data_dir, host_command};

pub const DEFAULT_PORT: u16 = 47831;
pub const MAX_REQUEST_BYTES: usize = 64 * 1024;
pub const MAX_REPLY_BYTES: usize = 8 * 1024 * 1024;

#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct Reply {
    /// The daemon's status; 0 when the call was not made.
    pub status: u16,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub body: Option<Value>,
}

impl Reply {
    pub fn refused(code: &str, message: &str) -> Reply {
        Reply { status: 0, body: Some(json!({ "error": { "code": code, "message": message } })) }
    }

    pub fn error_code(&self) -> Option<&str> {
        self.body.as_ref()?.get("error")?.get("code")?.as_str()
    }

    pub fn field(&self, name: &str) -> Option<&Value> {
        self.body.as_ref()?.get(name)
    }
}

// ---------------------------------------------------------------------------------------------
// The routes a page may use. A route is listed here or it is refused: a new daemon route does not
// open itself to the page. Left out on purpose: `POST /v1/folders` names a folder by its path, which
// only the app may do (after its own dialog), and the daemon's own folder dialog.

pub struct Route {
    pub method: &'static str,
    pattern: Regex,
    pub timeout: Duration,
    /// Takes `?cursor=`, as a collection of the hub does.
    pub paged: bool,
}

const ID: &str = "([A-Za-z0-9_.~%-]+)";
const SECONDS: u64 = 1;
const MINUTES: u64 = 60;

fn route(method: &'static str, path: &str, timeout_s: u64, paged: bool) -> Route {
    let pattern = format!("^{}$", path.replacen("{id}", ID, 1).replacen("{id2}", ID, 1));
    Route { method, pattern: Regex::new(&pattern).expect("route pattern"), timeout: Duration::from_secs(timeout_s), paged }
}

static ROUTES: Lazy<Vec<Route>> = Lazy::new(|| {
    let r = |method, path, timeout_s| route(method, path, timeout_s, false);
    let paged = |path| route("GET", path, 30 * SECONDS, true);
    vec![
        r("GET", "/v1/status", 5 * SECONDS),
        r("GET", "/v1/account", 30 * SECONDS),
        r("GET", "/v1/settings", 30 * SECONDS),
        r("GET", "/v1/teams", 60 * SECONDS),
        // The hub, as this computer's account (the daemon's own list is in `daemon/hub.py`).
        paged("/v1/hub/orgs"),
        r("POST", "/v1/hub/orgs", 30 * SECONDS),
        r("PATCH", "/v1/hub/orgs/{id}", 30 * SECONDS),
        paged("/v1/hub/orgs/{id}/members"),
        r("PATCH", "/v1/hub/orgs/{id}/members/{id2}", 30 * SECONDS),
        r("DELETE", "/v1/hub/orgs/{id}/members/{id2}", 30 * SECONDS),
        paged("/v1/hub/orgs/{id}/channels"),
        r("POST", "/v1/hub/orgs/{id}/channels", 30 * SECONDS),
        r("PATCH", "/v1/hub/orgs/{id}/channels/{id2}", 30 * SECONDS),
        r("DELETE", "/v1/hub/orgs/{id}/channels/{id2}", 30 * SECONDS),
        paged("/v1/hub/orgs/{id}/invites"),
        r("POST", "/v1/hub/orgs/{id}/invites", 30 * SECONDS),
        r("DELETE", "/v1/hub/orgs/{id}/invites/{id2}", 30 * SECONDS),
        r("POST", "/v1/hub/invites/{id}/accept", 30 * SECONDS),
        paged("/v1/hub/channels/{id}/rooms"),
        r("PATCH", "/v1/hub/channels/{id}/rooms/{id2}", 30 * SECONDS),
        r("DELETE", "/v1/hub/channels/{id}/rooms/{id2}", 30 * SECONDS),
        r("POST", "/v1/hub/channels/{id}/rooms/{id2}/pass", 30 * SECONDS),
        r("GET", "/v1/rooms", 30 * SECONDS),
        r("POST", "/v1/rooms", 3 * MINUTES),
        // It waits for the old host's agent to be idle (the daemon allows it fifteen minutes).
        r("POST", "/v1/rooms/takeover", 16 * MINUTES),
        r("DELETE", "/v1/rooms/{id}", 30 * SECONDS),
        r("PUT", "/v1/rooms/{id}/agent", 3 * MINUTES),
        r("GET", "/v1/sessions", 30 * SECONDS),
        r("DELETE", "/v1/sessions/{id}", 30 * SECONDS),
        r("POST", "/v1/sessions/{id}/resume", 3 * MINUTES),
        r("GET", "/v1/agent", 60 * SECONDS),
        r("PUT", "/v1/agent", 30 * SECONDS),
        r("PUT", "/v1/agent/key", 30 * SECONDS),
        r("DELETE", "/v1/agent/key/{id}", 30 * SECONDS),
        r("POST", "/v1/agent/test", 3 * MINUTES),
        r("POST", "/v1/agent/install", 15 * MINUTES),
        r("POST", "/v1/agent/sign-in", 30 * SECONDS),
        r("GET", "/v1/bridges", 30 * SECONDS),
        r("PUT", "/v1/bridges/{id}", 30 * SECONDS),
        r("DELETE", "/v1/bridges/{id}", 30 * SECONDS),
        r("POST", "/v1/bridges/{id}/test", 60 * SECONDS),
        r("POST", "/v1/bridges/{id}/pairing", 30 * SECONDS),
        r("DELETE", "/v1/bridges/{id}/owners/{id2}", 30 * SECONDS),
    ]
});

static CURSOR: Lazy<Regex> = Lazy::new(|| Regex::new(r"^\?cursor=[A-Za-z0-9_.~%-]{1,1024}$").unwrap());
static TRUSTED_PATH: Lazy<Regex> = Lazy::new(|| Regex::new(r"^/v1/[A-Za-z0-9_./%-]*$").unwrap());
static IDEMPOTENCY: Lazy<Regex> = Lazy::new(|| Regex::new(r"^[A-Za-z0-9_-]{8,128}$").unwrap());

/// `decodeURIComponent`: every `%` starts two hex digits, and what they make is UTF-8; else None.
pub fn decode_component(text: &str) -> Option<String> {
    let bytes = text.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut index = 0;
    while index < bytes.len() {
        if bytes[index] == b'%' {
            let hex = text.get(index + 1..index + 3)?;
            out.push(u8::from_str_radix(hex, 16).ok()?);
            index += 3;
        } else {
            out.push(bytes[index]);
            index += 1;
        }
    }
    String::from_utf8(out).ok()
}

/// The route a request names, or None when the page may not ask for it.
pub fn route_of(method: &str, path: &str) -> Option<&'static Route> {
    // No fragment, and no query but the page cursor of a collection that takes one.
    if path.contains('#') || path.contains('\\') {
        return None;
    }
    let (bare, query) = match path.find('?') {
        Some(at) => (&path[..at], Some(&path[at..])),
        None => (path, None),
    };
    if let Some(query) = query {
        if !CURSOR.is_match(query) {
            return None;
        }
    }
    for candidate in ROUTES.iter() {
        if candidate.method != method || (query.is_some() && !candidate.paged) {
            continue;
        }
        let Some(found) = candidate.pattern.captures(bare) else { continue };
        // A segment that decodes to a slash, a dot or a control character is a way round the list.
        for segment in found.iter().skip(1) {
            let decoded = decode_component(segment.map(|m| m.as_str()).unwrap_or(""))?;
            if decoded.is_empty() || decoded == "." || decoded == ".." || decoded.chars().any(|c| c == '/' || c == '\\' || (c as u32) < 0x20) {
                return None;
            }
        }
        return Some(candidate);
    }
    None
}

// ---------------------------------------------------------------------------------------------
// Sending.

pub fn socket_path() -> PathBuf {
    std::env::var_os("PLURAL_DAEMON_SOCKET").map(PathBuf::from).unwrap_or_else(|| data_dir().join("daemon.sock"))
}

fn my_uid() -> u32 {
    // SAFETY: getuid cannot fail and touches no memory.
    unsafe { libc::getuid() }
}

/// Whether the socket is the user's own and closed to others. The daemon makes it so; a program that
/// put something else at that path would receive what the page sends.
pub fn socket_problem(path: &Path, uid: Option<u32>) -> Option<String> {
    let Ok(info) = std::fs::symlink_metadata(path) else {
        return Some("Plural's engine is not running on this computer.".into());
    };
    let shown = path.display();
    if !info.file_type().is_socket() {
        return Some(format!("{shown} is not a socket."));
    }
    if let Some(uid) = uid {
        if info.uid() != uid {
            return Some(format!("{shown} belongs to another user."));
        }
    }
    if info.mode() & 0o077 != 0 {
        return Some(format!("{shown} is open to other users."));
    }
    None
}

pub struct Parsed {
    pub method: String,
    pub path: String,
    payload: Option<String>,
    idempotency_key: Option<String>,
}

pub fn parse(asked: &Value) -> Result<Parsed, Reply> {
    let bad = || Reply::refused("bad_request", "That is not a request.");
    let object = asked.as_object().ok_or_else(bad)?;
    let method = object.get("method").and_then(Value::as_str).ok_or_else(bad)?;
    let path = object.get("path").and_then(Value::as_str).ok_or_else(bad)?;
    let payload = match object.get("body") {
        None => None,
        Some(body) => {
            let text = serde_json::to_string(body).map_err(|_| Reply::refused("bad_request", "That body is not JSON."))?;
            if text.len() > MAX_REQUEST_BYTES {
                return Err(Reply::refused("too_large", "That request is too large."));
            }
            Some(text)
        }
    };
    // The one header a request may ask for, and only in the shape the hub accepts.
    let idempotency_key = match object.get("idempotencyKey") {
        None => None,
        Some(Value::String(key)) if IDEMPOTENCY.is_match(key) => Some(key.clone()),
        Some(_) => return Err(bad()),
    };
    Ok(Parsed { method: method.to_string(), path: path.to_string(), payload, idempotency_key })
}

/// A call from the page: only the routes it may use.
pub async fn forward(asked: &Value, socket: &Path) -> Reply {
    let parsed = match parse(asked) {
        Ok(parsed) => parsed,
        Err(reply) => return reply,
    };
    let Some(route) = route_of(&parsed.method, &parsed.path) else {
        return Reply::refused("not_allowed", "The app may not ask the engine for that.");
    };
    send(&parsed, socket, route.timeout).await
}

/// A call of the app itself, which is not limited to the routes a page may use (it registers the
/// folder the person chose, for one). It still must name a daemon route and carries no header.
pub async fn send_trusted(asked: &Value, socket: &Path, timeout: Option<Duration>) -> Reply {
    let parsed = match parse(asked) {
        Ok(parsed) => parsed,
        Err(reply) => return reply,
    };
    if !TRUSTED_PATH.is_match(&parsed.path) {
        return Reply::refused("bad_request", "That is not an engine route.");
    }
    send(&parsed, socket, timeout.unwrap_or(Duration::from_secs(3 * 60))).await
}

async fn send(parsed: &Parsed, socket: &Path, timeout: Duration) -> Reply {
    if let Some(problem) = socket_problem(socket, Some(my_uid())) {
        return Reply::refused("unreachable", &problem);
    }
    match tokio::time::timeout(timeout, exchange(parsed, socket)).await {
        Err(_) => Reply::refused("timeout", "The engine did not answer in time."),
        Ok(reply) => reply,
    }
}

async fn exchange(parsed: &Parsed, socket: &Path) -> Reply {
    let Ok(stream) = UnixStream::connect(socket).await else {
        return Reply::refused("unreachable", "Plural's engine cannot be reached.");
    };
    let io = hyper_util::rt::TokioIo::new(stream);
    let Ok((mut sender, connection)) = hyper::client::conn::http1::handshake::<_, Full<Bytes>>(io).await else {
        return Reply::refused("unreachable", "Plural's engine cannot be reached.");
    };
    tokio::spawn(async move {
        let _ = connection.await;
    });
    let Ok(method) = hyper::Method::from_bytes(parsed.method.as_bytes()) else {
        return Reply::refused("bad_request", "That is not a request.");
    };
    // The host name means nothing on a socket; the daemon's checks for the web do not apply here.
    let mut request = hyper::Request::builder().method(method).uri(&parsed.path).header("host", "localhost");
    if let Some(payload) = &parsed.payload {
        request = request.header("content-type", "application/json").header("content-length", payload.len());
    }
    if let Some(key) = &parsed.idempotency_key {
        request = request.header("idempotency-key", key);
    }
    let body = Full::new(Bytes::from(parsed.payload.clone().unwrap_or_default()));
    let Ok(request) = request.body(body) else {
        return Reply::refused("bad_request", "That is not a request.");
    };
    let response = match sender.send_request(request).await {
        Ok(response) => response,
        Err(_) => return Reply::refused("unreachable", "Plural's engine cannot be reached."),
    };
    let status = response.status().as_u16();
    let collected = match Limited::new(response.into_body(), MAX_REPLY_BYTES).collect().await {
        Ok(collected) => collected.to_bytes(),
        Err(error) => {
            if error.downcast_ref::<http_body_util::LengthLimitError>().is_some() {
                return Reply::refused("too_large", "The engine's answer is too large.");
            }
            return Reply::refused("unreachable", "The engine stopped answering.");
        }
    };
    if collected.is_empty() || status == 204 {
        return Reply { status, body: None };
    }
    Reply { status, body: serde_json::from_slice(&collected).ok() }
}

// ---------------------------------------------------------------------------------------------
// Starting the daemon when nobody answers.

/// Whether the daemon answers on its socket.
pub async fn daemon_answers(socket: &Path) -> bool {
    if socket_problem(socket, Some(my_uid())).is_some() {
        return false;
    }
    let reply = send_trusted(&json!({ "method": "GET", "path": "/v1/status" }), socket, Some(Duration::from_secs(3))).await;
    reply.status == 200 && reply.field("daemon").and_then(Value::as_bool) == Some(true)
}

/// The version of a Plural daemon on a loopback port, else None.
async fn daemon_on_port(port: u16) -> Option<String> {
    let client = reqwest::Client::builder().timeout(Duration::from_millis(1500)).no_proxy().build().ok()?;
    let answer = client.get(format!("http://127.0.0.1:{port}/v1/status")).send().await.ok()?;
    if !answer.status().is_success() {
        return None;
    }
    let body: Value = answer.json().await.ok()?;
    if body.get("daemon").and_then(Value::as_bool) != Some(true) {
        return None;
    }
    Some(body.get("version").and_then(Value::as_str).unwrap_or("").to_string())
}

async fn port_taken(port: u16) -> bool {
    tokio::net::TcpStream::connect(("127.0.0.1", port)).await.is_ok()
}

fn free_port() -> Option<u16> {
    std::net::TcpListener::bind("127.0.0.1:0").ok()?.local_addr().ok().map(|address| address.port())
}

/// The daemon will not make its socket in a folder others can read (it holds the account's keys).
/// A folder of this user's that is open to others is closed, as the daemon itself asks.
pub fn close_data_dir(dir: &Path) -> Option<String> {
    let info = std::fs::metadata(dir).ok()?;
    if info.mode() & 0o077 == 0 {
        return None;
    }
    if info.uid() != my_uid() {
        return Some(format!("{} belongs to another user.", dir.display()));
    }
    match std::fs::set_permissions(dir, std::fs::Permissions::from_mode(0o700)) {
        Ok(()) => None,
        Err(error) => Some(format!("{} is open to other users and could not be closed: {error}", dir.display())),
    }
}

/// What the daemon said in the log since `from`, about why it has no socket for apps.
fn socket_refusal(log: &Path, from: u64) -> Option<String> {
    let text = std::fs::read(log).ok()?;
    let since = String::from_utf8_lossy(text.get(from as usize..)?).to_string();
    static REFUSED: Lazy<Regex> = Lazy::new(|| Regex::new(r"daemon\.no_local_socket\s+error='([^']*)'").unwrap());
    REFUSED.captures(&since).map(|found| found[1].to_string())
}

fn last_line(log: &Path, from: u64) -> String {
    let Ok(text) = std::fs::read(log) else { return String::new() };
    let since = String::from_utf8_lossy(text.get(from as usize..).unwrap_or(&[])).to_string();
    since.trim().lines().last().unwrap_or("").to_string()
}

/// A daemon this app started that has not answered on its socket yet.
struct Spawned {
    child: std::process::Child,
    log: PathBuf,
    /// Where the log stood when it started: what it says after that is its own.
    from: u64,
    /// It said it will not make its socket: it goes before another starts.
    refused: bool,
}

/// The daemon this app started and has not seen answer, so a retry waits on it, or ends it when it
/// refused its socket, rather than starting another next to it. A daemon the app did not start is never stopped.
static SPAWNED: Lazy<Mutex<Option<Spawned>>> = Lazy::new(|| Mutex::new(None));

/// None when the daemon answers, else what is wrong, in a sentence for the person.
pub async fn ensure_daemon(socket: &Path, wait: Duration) -> Option<String> {
    if daemon_answers(socket).await {
        // One this app started that came up after it was last waited on: reaped once it exits.
        if let Some(mut earlier) = SPAWNED.lock().unwrap().take() {
            std::thread::spawn(move || {
                let _ = earlier.child.wait();
            });
        }
        return None;
    }
    let dir = data_dir();
    // Made closed to others: the daemon will not make its socket in a folder others can read.
    if let Err(error) = std::fs::DirBuilder::new().recursive(true).mode(0o700).create(&dir) {
        return Some(format!("Plural's engine could not be started: {error}"));
    }
    if let Some(problem) = close_data_dir(&dir) {
        return Some(format!("Plural's engine cannot start: {problem}"));
    }
    let mut earlier = SPAWNED.lock().unwrap().take();
    let starting = earlier.as_mut().is_some_and(|earlier| !earlier.refused && matches!(earlier.child.try_wait(), Ok(None)));
    let mut spawned = match earlier {
        // Still starting (a frozen engine can take a while the first time): wait on it again.
        Some(earlier) if starting => earlier,
        earlier => {
            // One that refused its socket (the folder was open, say) goes; a new one starts in the closed folder.
            if let Some(mut earlier) = earlier {
                // SIGTERM, so it can clean up; it never made its socket, so nothing depends on it.
                // SAFETY: a plain signal to a process this app spawned and has not reaped.
                unsafe { libc::kill(earlier.child.id() as i32, libc::SIGTERM) };
                let _ = earlier.child.wait();
            }
            match spawn_daemon(socket, &dir).await {
                Ok(spawned) => spawned,
                Err(problem) => return Some(problem),
            }
        }
    };
    let until = Instant::now() + wait;
    while Instant::now() < until {
        if daemon_answers(socket).await {
            // Reaped once it exits; the app does not wait on it.
            std::thread::spawn(move || {
                let _ = spawned.child.wait();
            });
            return None;
        }
        if let Some(reason) = socket_refusal(&spawned.log, spawned.from) {
            spawned.refused = true;
            *SPAWNED.lock().unwrap() = Some(spawned);
            return Some(format!("Plural's engine started, but the app cannot reach it: {reason}"));
        }
        if let Ok(Some(status)) = spawned.child.try_wait() {
            let said = last_line(&spawned.log, spawned.from);
            let code = status.code().unwrap_or(1);
            return Some(if said.is_empty() {
                format!("Plural's engine stopped right after it started (exit {code}).")
            } else {
                format!("Plural's engine did not start: {said}")
            });
        }
        tokio::time::sleep(Duration::from_millis(100)).await;
    }
    let said = last_line(&spawned.log, spawned.from);
    *SPAWNED.lock().unwrap() = Some(spawned);
    Some(if said.is_empty() {
        "Plural's engine did not start in time.".to_string()
    } else {
        format!("Plural's engine did not start in time. It last said: {said}")
    })
}

/// Starts the daemon, detached, from the engine the app uses, its output in the data folder's log.
async fn spawn_daemon(socket: &Path, dir: &Path) -> Result<Spawned, String> {
    // An older daemon holds the usual port and has no socket: this one takes another, so the web
    // client keeps the one it knows.
    let port = if port_taken(DEFAULT_PORT).await { free_port().unwrap_or(0) } else { DEFAULT_PORT };
    let log = dir.join("daemon.log");
    let from = std::fs::metadata(&log).map(|info| info.len()).unwrap_or(0);
    let failed = |error: std::io::Error| format!("Plural's engine could not be started: {error}");
    let output = std::fs::OpenOptions::new().create(true).append(true).mode_0600().open(&log).map_err(failed)?;
    let command = host_command();
    let mut child = std::process::Command::new(&command[0]);
    child
        .args(&command[1..])
        .args(["daemon", "--port", &port.to_string(), "--socket"])
        .arg(socket)
        .stdin(Stdio::null())
        .stdout(output.try_clone().map(Stdio::from).unwrap_or(Stdio::null()))
        .stderr(Stdio::from(output));
    // Detached: the daemon outlives the app (ADR 0022).
    {
        use std::os::unix::process::CommandExt;
        child.process_group(0);
    }
    let child = child.spawn().map_err(failed)?;
    Ok(Spawned { child, log, from, refused: false })
}

trait Mode0600 {
    fn mode_0600(&mut self) -> &mut Self;
}

impl Mode0600 for std::fs::OpenOptions {
    fn mode_0600(&mut self) -> &mut Self {
        use std::os::unix::fs::OpenOptionsExt;
        self.mode(0o600)
    }
}

/// Calls that arrive together while the daemon is down start it once for all of them: who waited
/// behind an attempt gets its outcome rather than making another.
static STARTING: Lazy<AsyncMutex<()>> = Lazy::new(|| AsyncMutex::new(()));
static ATTEMPT: Lazy<Mutex<(u64, Option<String>)>> = Lazy::new(|| Mutex::new((0, None)));

async fn ensure_once(socket: &Path) -> Option<String> {
    let seen = ATTEMPT.lock().unwrap().0;
    let _turn = STARTING.lock().await;
    let (attempt, outcome) = ATTEMPT.lock().unwrap().clone();
    if attempt != seen {
        return outcome;
    }
    let outcome = ensure_daemon(socket, Duration::from_secs(15)).await;
    *ATTEMPT.lock().unwrap() = (attempt + 1, outcome.clone());
    outcome
}

async fn starting_around<F, Fut>(call: F, socket: &Path) -> Reply
where
    F: Fn() -> Fut,
    Fut: std::future::Future<Output = Reply>,
{
    let first = call().await;
    if first.status != 0 || first.error_code() != Some("unreachable") {
        return first;
    }
    if let Some(problem) = ensure_once(socket).await {
        return Reply::refused("unreachable", &problem);
    }
    call().await
}

/// `forward`, with the daemon started when nobody answers.
pub async fn forward_starting(asked: &Value) -> Reply {
    let socket = socket_path();
    starting_around(|| forward(asked, &socket), &socket).await
}

/// The same for the app's own calls, which are not limited to what a page may ask.
pub async fn send_starting(asked: &Value) -> Reply {
    let socket = socket_path();
    starting_around(|| send_trusted(asked, &socket, None), &socket).await
}

// ---------------------------------------------------------------------------------------------
// A daemon left from before an update.

/// Whether `version` is `minimum` or newer, by its first three numbers.
pub fn host_at_least(version: &str, minimum: &str) -> bool {
    let numbers = |text: &str| text.split('.').take(3).map(leading_int).collect::<Vec<_>>();
    let have = numbers(version);
    for (index, wanted) in numbers(minimum).into_iter().enumerate() {
        let (Some(Some(found)), Some(wanted)) = (have.get(index), wanted) else { return false };
        if *found != wanted {
            return *found > wanted;
        }
    }
    true
}

/// `Number.parseInt`: the digits at the start, else None.
fn leading_int(text: &str) -> Option<i64> {
    let digits: String = text.trim_start().chars().take_while(char::is_ascii_digit).collect();
    digits.parse().ok()
}

pub struct Running {
    pub version: String,
    /// Rooms on it, when the socket can tell.
    on_socket: bool,
}

async fn running_version(socket: &Path, port: u16) -> Option<Running> {
    let found = send_trusted(&json!({ "method": "GET", "path": "/v1/status" }), socket, Some(Duration::from_secs(3))).await;
    if found.status == 200 && found.field("daemon").and_then(Value::as_bool) == Some(true) {
        let version = found.field("version").and_then(Value::as_str).unwrap_or("").to_string();
        return Some(Running { version, on_socket: true });
    }
    daemon_on_port(port).await.map(|version| Running { version, on_socket: false })
}

async fn room_count(socket: &Path) -> Option<usize> {
    let rooms = send_trusted(&json!({ "method": "GET", "path": "/v1/rooms" }), socket, Some(Duration::from_secs(3))).await;
    if rooms.status != 200 {
        return None;
    }
    rooms.field("rooms").and_then(Value::as_array).map(Vec::len)
}

#[derive(Debug, PartialEq)]
pub enum Replaced {
    None,
    Current,
    Declined,
    Replaced,
}

/// The daemon outlives the app, so after an update the one running may still be the old engine.
/// When it is older than `expected` it is ended (after a yes, when rooms run on it); the next call
/// starts the engine the app carries. A daemon at the same version or newer is never touched.
pub async fn replace_stale_daemon<C, Fut>(expected: &str, confirm: C) -> Replaced
where
    C: FnOnce(Option<usize>) -> Fut,
    Fut: std::future::Future<Output = bool>,
{
    let socket = socket_path();
    let Some(running) = running_version(&socket, DEFAULT_PORT).await else { return Replaced::None };
    if host_at_least(&running.version, expected) {
        return Replaced::Current;
    }
    let rooms = if running.on_socket { room_count(&socket).await } else { None };
    if rooms != Some(0) && !confirm(rooms).await {
        return Replaced::Declined;
    }
    stop_daemons().await;
    let until = Instant::now() + Duration::from_secs(15);
    while Instant::now() < until {
        if running_version(&socket, DEFAULT_PORT).await.is_none() {
            break;
        }
        tokio::time::sleep(Duration::from_millis(100)).await;
    }
    Replaced::Replaced
}

/// `plural-host stop --daemon` of the engine the app carries: the daemon and what it started.
async fn stop_daemons() {
    let command = host_command();
    let Ok(mut child) = tokio::process::Command::new(&command[0])
        .args(&command[1..])
        .args(["stop", "--daemon"])
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .kill_on_drop(true)
        .spawn()
    else {
        return;
    };
    let _ = tokio::time::timeout(Duration::from_secs(20), child.wait()).await;
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn routes_take_what_the_page_may_ask() {
        assert!(route_of("GET", "/v1/status").is_some());
        assert!(route_of("GET", "/v1/hub/orgs?cursor=abc").is_some());
        assert!(route_of("DELETE", "/v1/rooms/r_01ABC").is_some());
        assert!(route_of("PATCH", "/v1/hub/orgs/o1/members/m2").is_some());
        assert_eq!(route_of("POST", "/v1/rooms").unwrap().timeout, Duration::from_secs(180));
    }

    #[test]
    fn routes_refuse_the_rest() {
        assert!(route_of("POST", "/v1/folders").is_none());
        assert!(route_of("GET", "/v1/rooms?cursor=abc").is_none());
        assert!(route_of("GET", "/v1/hub/orgs?x=1").is_none());
        assert!(route_of("DELETE", "/v1/rooms/%2e%2e").is_none());
        assert!(route_of("DELETE", "/v1/rooms/a%2Fb").is_none());
        assert!(route_of("DELETE", "/v1/rooms/%zz").is_none());
        assert!(route_of("DELETE", "/v1/rooms/%0a").is_none());
        assert!(route_of("GET", "/v1/status#x").is_none());
        assert!(route_of("PUT", "/v1/status").is_none());
    }

    #[test]
    fn parse_checks_the_shape() {
        assert!(parse(&json!({ "method": "GET" })).is_err());
        assert!(parse(&json!({ "method": "GET", "path": "/v1/status", "idempotencyKey": "short" })).is_err());
        assert!(parse(&json!({ "method": "GET", "path": "/v1/status", "idempotencyKey": "abcdefgh12" })).is_ok());
        let big = "x".repeat(MAX_REQUEST_BYTES + 1);
        assert_eq!(parse(&json!({ "method": "PUT", "path": "/v1/agent", "body": big })).err().unwrap().error_code(), Some("too_large"));
    }

    #[test]
    fn versions_compare_by_number() {
        assert!(host_at_least("0.4.2", "0.4.2"));
        assert!(host_at_least("0.10.0", "0.4.2"));
        assert!(!host_at_least("0.4.1", "0.4.2"));
        assert!(!host_at_least("", "0.4.2"));
        assert!(host_at_least("1.0.0-beta", "1.0.0"));
    }

    #[test]
    fn a_missing_socket_is_reported() {
        let dir = tempfile::tempdir().unwrap();
        let problem = socket_problem(&dir.path().join("nope.sock"), None).unwrap();
        assert!(problem.contains("not running"));
        let file = dir.path().join("file");
        std::fs::write(&file, "").unwrap();
        assert!(socket_problem(&file, None).unwrap().contains("not a socket"));
    }

    #[test]
    fn an_open_data_dir_is_closed() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::set_permissions(dir.path(), std::fs::Permissions::from_mode(0o755)).unwrap();
        assert_eq!(close_data_dir(dir.path()), None);
        assert_eq!(std::fs::metadata(dir.path()).unwrap().mode() & 0o777, 0o700);
    }

    #[test]
    fn the_logged_reason_is_found() {
        let dir = tempfile::tempdir().unwrap();
        let log = dir.path().join("daemon.log");
        std::fs::write(
            &log,
            "old line\n2026-12-07 10:34:04 [warning  ] daemon.no_local_socket         error='/x is open to other users: run chmod 700 on it'\n",
        )
        .unwrap();
        assert_eq!(socket_refusal(&log, 0).as_deref(), Some("/x is open to other users: run chmod 700 on it"));
        assert_eq!(socket_refusal(&log, std::fs::metadata(&log).unwrap().len()), None);
    }

    #[tokio::test]
    async fn a_call_goes_over_the_socket() {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};
        let dir = tempfile::tempdir().unwrap();
        std::fs::set_permissions(dir.path(), std::fs::Permissions::from_mode(0o700)).unwrap();
        let socket = dir.path().join("d.sock");
        let listener = tokio::net::UnixListener::bind(&socket).unwrap();
        std::fs::set_permissions(&socket, std::fs::Permissions::from_mode(0o600)).unwrap();
        tokio::spawn(async move {
            let (mut stream, _) = listener.accept().await.unwrap();
            let mut buffer = [0u8; 4096];
            let read = stream.read(&mut buffer).await.unwrap();
            let request = String::from_utf8_lossy(&buffer[..read]).to_string();
            assert!(request.starts_with("GET /v1/status HTTP/1.1"));
            let body = r#"{"daemon":true,"version":"0.4.2"}"#;
            stream
                .write_all(format!("HTTP/1.1 200 OK\r\ncontent-type: application/json\r\ncontent-length: {}\r\n\r\n{body}", body.len()).as_bytes())
                .await
                .unwrap();
        });
        let reply = forward(&json!({ "method": "GET", "path": "/v1/status" }), &socket).await;
        assert_eq!(reply.status, 200);
        assert_eq!(reply.field("version").and_then(Value::as_str), Some("0.4.2"));
    }
}

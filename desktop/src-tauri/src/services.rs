// What the app asks Plural's engine (`plural-host`) for, outside a session: is it installed, which
// account this computer is linked to, the teams it is in. Every command starts a Python process that
// takes about half a second of a core, so equal asks share one process, a fresh answer is reused for
// a moment, and at most two run together.

use std::process::Stdio;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use once_cell::sync::Lazy;
use regex::Regex;
use serde::Serialize;
use serde_json::{json, Value};
use tokio::io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader};
use tokio::sync::{Mutex as AsyncMutex, Semaphore};

use crate::paths::host_command;

#[derive(Debug, Clone, Default)]
pub struct RunResult {
    pub code: Option<i32>,
    pub out: String,
    pub err: String,
}

/// Engine commands running together: more than this only make each other slower.
static SLOTS: Lazy<Semaphore> = Lazy::new(|| Semaphore::new(2));
/// Bumped by anything that may change what the cached answers say.
static GENERATION: AtomicU64 = AtomicU64::new(0);

pub fn forget_answers() {
    GENERATION.fetch_add(1, Ordering::SeqCst);
}

/// One plural-host command to the end, with text for its stdin if given.
pub async fn run(args: &[&str], input: Option<&str>, timeout: Duration) -> RunResult {
    // Anything but a plain read may change what the cached answers say.
    let reads = (args.first() == Some(&"whoami") && args.len() <= 2) || (args.first() == Some(&"team") && args.get(1) == Some(&"list"));
    if !reads {
        forget_answers();
    }
    let _slot = SLOTS.acquire().await.expect("slots stay open");
    spawn_run(args, input, timeout).await
}

async fn spawn_run(args: &[&str], input: Option<&str>, timeout: Duration) -> RunResult {
    let command = host_command();
    let spawned = tokio::process::Command::new(&command[0])
        .args(&command[1..])
        .args(args)
        .env("NO_COLOR", "1")
        .env("COLUMNS", "200")
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true)
        .spawn();
    let mut child = match spawned {
        Ok(child) => child,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return RunResult { code: Some(-1), out: String::new(), err: "not-installed".into() },
        Err(error) => return RunResult { code: Some(-1), out: String::new(), err: error.to_string() },
    };
    if let Some(mut stdin) = child.stdin.take() {
        if let Some(text) = input {
            let _ = stdin.write_all(text.as_bytes()).await;
        }
        drop(stdin);
    }
    let mut stdout = child.stdout.take().expect("piped");
    let mut stderr = child.stderr.take().expect("piped");
    let work = async {
        let mut out = Vec::new();
        let mut err = Vec::new();
        let (_, _, status) = tokio::join!(stdout.read_to_end(&mut out), stderr.read_to_end(&mut err), child.wait());
        RunResult { code: status.ok().and_then(|status| status.code()), out: String::from_utf8_lossy(&out).into(), err: String::from_utf8_lossy(&err).into() }
    };
    match tokio::time::timeout(timeout, work).await {
        Ok(result) => result,
        // Dropping the work kills the child (kill_on_drop).
        Err(_) => RunResult { code: None, out: String::new(), err: "plural-host did not finish in time".into() },
    }
}

static ANSI: Lazy<Regex> = Lazy::new(|| Regex::new(r"\x1b\[[0-9;]*m").unwrap());

fn last_line(result: &RunResult) -> String {
    let text = if result.err.trim().is_empty() { result.out.trim() } else { result.err.trim() };
    let line = text.lines().rfind(|line| !line.is_empty()).unwrap_or("");
    ANSI.replace_all(line, "").to_string()
}

fn last_json_line(out: &str) -> Option<Value> {
    let line = out.lines().rev().find(|line| line.trim().starts_with('{'))?;
    serde_json::from_str(line).ok()
}

/// One computation at a time; a result younger than `ttl` and from the current generation is handed out again.
pub struct Cached<T: Clone> {
    ttl: Duration,
    value: Mutex<Option<(Instant, u64, T)>>,
    turn: AsyncMutex<()>,
}

impl<T: Clone> Cached<T> {
    pub const fn new(ttl: Duration) -> Self {
        Cached { ttl, value: Mutex::new(None), turn: AsyncMutex::const_new(()) }
    }

    fn fresh(&self) -> Option<T> {
        let value = self.value.lock().unwrap();
        let (at, generation, result) = value.as_ref()?;
        (at.elapsed() < self.ttl && *generation == GENERATION.load(Ordering::SeqCst)).then(|| result.clone())
    }

    pub async fn get<F, Fut>(&self, work: F) -> T
    where
        F: FnOnce() -> Fut,
        Fut: std::future::Future<Output = T>,
    {
        if let Some(result) = self.fresh() {
            return result;
        }
        // Who waited here while another call worked gets its answer.
        let _turn = self.turn.lock().await;
        if let Some(result) = self.fresh() {
            return result;
        }
        let generation = GENERATION.load(Ordering::SeqCst);
        let result = work().await;
        *self.value.lock().unwrap() = Some((Instant::now(), generation, result.clone()));
        result
    }
}

// ---------------------------------------------------------------------------------------------

#[derive(Debug, Clone, Serialize)]
pub struct Engine {
    pub installed: bool,
    pub command: String,
    pub problem: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Account {
    pub linked: bool,
    pub email: Option<String>,
    pub expires_at: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct EngineState {
    pub engine: Engine,
    pub account: Account,
}

static ENGINE: Cached<EngineState> = Cached::new(Duration::from_secs(3));

pub async fn engine() -> EngineState {
    ENGINE.get(engine_now).await
}

async fn engine_now() -> EngineState {
    let result = run(&["whoami", "--json"], None, Duration::from_secs(30)).await;
    let command = host_command().join(" ");
    let nobody = Account { linked: false, email: None, expires_at: None };
    if result.err == "not-installed" {
        return EngineState { engine: Engine { installed: false, command, problem: None }, account: nobody };
    }
    match last_json_line(&result.out) {
        Some(parsed) => EngineState {
            engine: Engine { installed: true, command, problem: None },
            account: Account {
                linked: parsed.get("linked").and_then(Value::as_bool) == Some(true),
                email: parsed.get("email").and_then(Value::as_str).map(str::to_string),
                expires_at: parsed.get("certificate_expires_at").and_then(Value::as_str).map(str::to_string),
            },
        },
        None => {
            let said = last_line(&result);
            let problem = if said.is_empty() { "plural-host answered with something unexpected".to_string() } else { said };
            EngineState { engine: Engine { installed: true, command, problem: Some(problem) }, account: nobody }
        }
    }
}

/// Sign-in as `plural login` does it: a code the person confirms in the browser.
#[derive(Default)]
pub struct Login {
    child: Mutex<Option<u32>>,
}

impl Login {
    pub fn start(self: &Arc<Self>, on_event: impl Fn(Value) + Send + Sync + 'static) {
        self.cancel();
        let command = host_command();
        let spawned = tokio::process::Command::new(&command[0])
            .args(&command[1..])
            .args(["login", "--json", "--no-daemon"])
            .env("PYTHONUNBUFFERED", "1")
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn();
        let mut child = match spawned {
            Ok(child) => child,
            Err(error) => return on_event(json!({ "error": error.to_string() })),
        };
        let pid = child.id();
        *self.child.lock().unwrap() = pid;
        let this = Arc::clone(self);
        tokio::spawn(async move {
            let stdout = child.stdout.take().expect("piped");
            let mut stderr = child.stderr.take().expect("piped");
            let errors = tokio::spawn(async move {
                let mut text = String::new();
                let _ = stderr.read_to_string(&mut text).await;
                text
            });
            let mut lines = BufReader::new(stdout).lines();
            let mut finished = false;
            while let Ok(Some(line)) = lines.next_line().await {
                let line = line.trim();
                if !line.starts_with('{') {
                    continue;
                }
                let Ok(event) = serde_json::from_str::<Value>(line) else { continue };
                if event.get("email").is_some() || event.get("error").is_some() {
                    finished = true;
                }
                on_event(event);
            }
            let code = child.wait().await.ok().and_then(|status| status.code());
            let errors = errors.await.unwrap_or_default();
            {
                let mut current = this.child.lock().unwrap();
                if *current == pid {
                    *current = None;
                }
            }
            if let Some(code) = code {
                if !finished && code != 0 && code != 130 {
                    let said = errors.trim().lines().last().map(str::to_string).filter(|line| !line.is_empty());
                    on_event(json!({ "error": said.unwrap_or_else(|| format!("sign-in stopped (exit {code})")) }));
                }
            }
        });
    }

    pub fn cancel(&self) {
        if let Some(pid) = self.child.lock().unwrap().take() {
            // SAFETY: a plain signal to the sign-in process this app spawned.
            unsafe { libc::kill(pid as i32, libc::SIGINT) };
        }
    }
}

pub async fn logout() {
    run(&["logout"], None, Duration::from_secs(30)).await;
}

// ---------------------------------------------------------------------------------------------
// Teams.

#[derive(Debug, Clone, Serialize)]
pub struct TeamInfo {
    pub id: String,
    pub name: String,
    #[serde(rename = "as")]
    pub as_name: String,
    pub role: String,
    pub relay: String,
    pub current: bool,
}

static TEAMS: Cached<Vec<TeamInfo>> = Cached::new(Duration::from_secs(3));

/// The teams this computer is in, and which one new sessions show to.
pub async fn teams() -> Vec<TeamInfo> {
    TEAMS.get(teams_now).await
}

async fn teams_now() -> Vec<TeamInfo> {
    let result = run(&["team", "list", "--json"], None, Duration::from_secs(30)).await;
    let line = result.out.trim().lines().last().unwrap_or("[]").to_string();
    let Ok(Value::Array(items)) = serde_json::from_str::<Value>(&line) else { return Vec::new() };
    let text = |item: &Value, key: &str| item.get(key).and_then(Value::as_str).unwrap_or("").to_string();
    items
        .iter()
        .map(|item| TeamInfo {
            id: text(item, "id"),
            name: text(item, "name"),
            as_name: text(item, "as"),
            role: text(item, "role"),
            relay: text(item, "relay"),
            current: item.get("current").map(truthy).unwrap_or(false),
        })
        .collect()
}

fn truthy(value: &Value) -> bool {
    match value {
        Value::Bool(on) => *on,
        Value::Null => false,
        Value::Number(number) => number.as_f64().map(|n| n != 0.0).unwrap_or(false),
        Value::String(text) => !text.is_empty(),
        _ => true,
    }
}

/// Makes a team the current one: sessions started from now on show to it.
pub async fn use_team(id: &str) -> Value {
    let result = run(&["team", "use", id], None, Duration::from_secs(30)).await;
    let ok = result.code == Some(0);
    let text = if ok || result.err.is_empty() { &result.out } else { &result.err };
    json!({ "ok": ok, "message": text.trim().lines().last().unwrap_or("") })
}

/// Why a team command failed, sorted so the app can say what to do next.
pub fn team_failure(result: &RunResult) -> Value {
    let said = last_line(result);
    let message = if said.is_empty() { "plural-host stopped without saying why".to_string() } else { said };
    let text = message.to_lowercase();
    let test = |pattern: &str| Regex::new(pattern).unwrap().is_match(&text);
    let problem = if result.err == "not-installed" {
        "other"
    } else if test("signed in|sign in|account proof") {
        "signin"
    } else if test("invite code is wrong|not a team id") {
        "bad-code"
    } else if test("already in the team|belongs to someone else") {
        "name-taken"
    } else if test("owner cannot leave|only the team owner") {
        "owner"
    } else if test("is full|too many|cannot take more teams") {
        "full"
    } else if test("tunnel .* is closed|its tunnel is closed") {
        "tunnel-closed"
    } else if test("did not answer|cannot reach") {
        "unreachable"
    } else if test("not in a team") {
        "no-team"
    } else if test("not a member of this team") {
        "not-member"
    } else if test("certificate has expired") {
        "expired"
    } else if test("a name is 1 to 32") {
        "bad-name"
    } else {
        "other"
    };
    json!({ "ok": false, "problem": problem, "message": message })
}

static MEMBER_NAME: Lazy<Regex> = Lazy::new(|| Regex::new(r"^[A-Za-z0-9][A-Za-z0-9_.-]{0,31}$").unwrap());
static RELAY: Lazy<Regex> = Lazy::new(|| Regex::new(r"^wss?://[^\s/]+/?$").unwrap());
static CODE: Lazy<Regex> = Lazy::new(|| Regex::new(r"^[A-Za-z0-9-]{4,64}$").unwrap());

fn refuse(problem: &str, message: &str) -> Value {
    json!({ "ok": false, "problem": problem, "message": message })
}

/// Makes a team with this computer as its owner, and its first invite code.
pub async fn team_create(name: &str, member: &str) -> Value {
    let team = name.trim();
    let length = team.chars().count();
    if !(1..=60).contains(&length) {
        return refuse("other", "A team name is 1 to 60 characters");
    }
    if !MEMBER_NAME.is_match(member) {
        return refuse("bad-name", "That name cannot be used");
    }
    let result = run(&["team", "create", team, "--as", member, "--json"], None, Duration::from_secs(60)).await;
    if result.code != Some(0) {
        return team_failure(&result);
    }
    match last_json_line(&result.out) {
        Some(parsed) => json!({ "ok": true, "team": parsed.get("team"), "code": parsed.get("code"), "relay": parsed.get("relay") }),
        None => {
            let said = last_line(&result);
            refuse("other", if said.is_empty() { "plural-host answered with something unexpected" } else { &said })
        }
    }
}

/// Joins the team an invite code is for; it becomes the current team.
pub async fn team_join(code: &str, member: &str, relay: Option<&str>) -> Value {
    if !CODE.is_match(code) {
        return refuse("bad-code", "That is not an invite code");
    }
    if !MEMBER_NAME.is_match(member) {
        return refuse("bad-name", "That name cannot be used");
    }
    if let Some(relay) = relay {
        if !RELAY.is_match(relay) {
            return refuse("other", "That relay address is not wss://host or ws://host:port");
        }
    }
    let mut args = vec!["team", "join", code, "--as", member];
    if let Some(relay) = relay {
        args.extend(["--relay", relay]);
    }
    let result = run(&args, None, Duration::from_secs(60)).await;
    if result.code == Some(0) {
        json!({ "ok": true, "message": last_line(&result) })
    } else {
        team_failure(&result)
    }
}

/// A reusable invite code for the current team, and the line a teammate runs in a terminal.
pub async fn team_invite() -> Value {
    let result = run(&["team", "invite"], None, Duration::from_secs(30)).await;
    if result.code != Some(0) {
        return team_failure(&result);
    }
    static INVITE: Lazy<Regex> = Lazy::new(|| Regex::new(r"Invite code (\S+?),").unwrap());
    static RUNS: Lazy<Regex> = Lazy::new(|| Regex::new(r"Teammates run: (.+)").unwrap());
    let Some(code) = INVITE.captures(&result.out).map(|found| found[1].to_string()) else {
        let said = last_line(&result);
        return refuse("other", if said.is_empty() { "plural-host sent no invite code" } else { &said });
    };
    let command = RUNS.captures(&result.out).map(|found| found[1].trim().to_string()).unwrap_or_else(|| format!("plural team join {code}"));
    json!({ "ok": true, "code": code, "command": command, "permanent": result.out.contains("does not expire") })
}

/// Who is in the current team, as the relay lists them.
pub async fn team_members() -> Value {
    let result = run(&["team", "members"], None, Duration::from_secs(30)).await;
    if result.code != Some(0) {
        return team_failure(&result);
    }
    json!(parse_members(&result.out))
}

pub fn parse_members(out: &str) -> Value {
    static MEMBER: Lazy<Regex> = Lazy::new(|| Regex::new(r"^\s+(\S+)(\s+owner)?\s*$").unwrap());
    let lines: Vec<&str> = out.lines().filter(|line| !line.trim().is_empty()).collect();
    let team = lines.first().map(|line| line.trim()).unwrap_or("");
    let members: Vec<Value> = lines
        .iter()
        .skip(1)
        .filter_map(|line| MEMBER.captures(line))
        .map(|found| json!({ "name": &found[1], "role": if found.get(2).is_some() { "owner" } else { "member" } }))
        .collect();
    json!({ "ok": true, "team": team, "members": members })
}

/// Leaves the current team. `local` is true when the relay had already dropped this computer.
pub async fn team_leave() -> Value {
    let result = run(&["team", "leave"], None, Duration::from_secs(30)).await;
    if result.code != Some(0) {
        return team_failure(&result);
    }
    let message = last_line(&result);
    json!({ "ok": true, "local": message.contains("this computer only"), "message": message })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn failures_are_sorted() {
        let failed = |err: &str| team_failure(&RunResult { code: Some(1), out: String::new(), err: err.to_string() });
        assert_eq!(failed("Error: the invite code is wrong")["problem"], "bad-code");
        assert_eq!(failed("you are not signed in")["problem"], "signin");
        assert_eq!(failed("the relay did not answer")["problem"], "unreachable");
        assert_eq!(failed("\x1b[31mboom\x1b[0m")["message"], "boom");
        assert_eq!(failed("")["message"], "plural-host stopped without saying why");
    }

    #[test]
    fn members_are_read() {
        let parsed = parse_members("Acme\n  alice  owner\n  bob\n");
        assert_eq!(parsed["team"], "Acme");
        assert_eq!(parsed["members"], json!([{ "name": "alice", "role": "owner" }, { "name": "bob", "role": "member" }]));
    }

    #[tokio::test]
    async fn equal_asks_share_one_answer() {
        static CALLS: AtomicU64 = AtomicU64::new(0);
        static CACHE: Cached<u64> = Cached::new(Duration::from_secs(60));
        let work = || async {
            tokio::time::sleep(Duration::from_millis(20)).await;
            CALLS.fetch_add(1, Ordering::SeqCst)
        };
        let (a, b) = tokio::join!(CACHE.get(work), CACHE.get(work));
        assert_eq!((a, b), (0, 0));
        assert_eq!(CALLS.load(Ordering::SeqCst), 1);
        forget_answers();
        assert_eq!(CACHE.get(work).await, 1);
    }
}

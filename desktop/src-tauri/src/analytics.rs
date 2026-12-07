// Product analytics for the desktop app, sent from the app so the page loads no remote script and
// cannot send anything itself. Nothing leaves before the person answers the first-run notice; "Turn
// off" there or in Settings stops it at once and forgets who this computer was. Which events exist and
// what they may carry follows app/src/lib/analytics-schema.ts, which stays the source of truth.

use std::path::PathBuf;
use std::sync::Mutex;
use std::time::Duration;

use once_cell::sync::Lazy;
use regex::Regex;
use serde::{Deserialize, Serialize};
use serde_json::{json, Map, Value};
use sha2::{Digest, Sha256};

// A PostHog project key is public by design: it can only send events. The web client uses the same one.
const KEY: &str = "phc_nVCUUk3yBXYqwPnZDFCYxu69hrnnoqqyw42UMxXmdFXC";
const HOST: &str = "https://eu.i.posthog.com";
const BATCH: Duration = Duration::from_secs(2);
const HELD_MAX: usize = 100;

pub const HEARD_FROM: &[&str] = &["x", "product_hunt", "hacker_news", "telegram", "github", "friend", "other"];
const ONBOARDING_STEPS: &[&str] = &["welcome", "engine", "account", "ai", "done"];
const ROLE: &[&str] = &["host", "participant", "viewer"];

#[derive(Clone, Copy)]
enum Check {
    OneOf(&'static [&'static str]),
    Count,
    YesNo,
    Key,
    Version,
}

static KEY_TEXT: Lazy<Regex> = Lazy::new(|| Regex::new(r"^[a-z][a-zA-Z0-9_]{0,39}$").unwrap());
static VERSION: Lazy<Regex> = Lazy::new(|| Regex::new(r"^\d+\.\d+\.\d+(-[0-9A-Za-z.]{1,20})?$").unwrap());

impl Check {
    fn passes(self, value: &Value) -> bool {
        match self {
            Check::OneOf(values) => value.as_str().is_some_and(|text| values.contains(&text)),
            Check::Count => value.as_f64().is_some_and(|n| n.fract() == 0.0 && (0.0..=10_000.0).contains(&n)),
            Check::YesNo => value.is_boolean(),
            Check::Key => value.as_str().is_some_and(|text| KEY_TEXT.is_match(text)),
            Check::Version => value.as_str().is_some_and(|text| VERSION.is_match(text)),
        }
    }
}

/// Each event, its properties, and whether a property may be left out (a trailing "?").
fn schema(name: &str) -> Option<Vec<(&'static str, Check)>> {
    use Check::*;
    Some(match name {
        "app_first_run" => vec![
            ("version", Version),
            ("platform", OneOf(&["desktop", "browser"])),
            ("os?", OneOf(&["darwin", "win32", "linux"])),
            ("arch?", OneOf(&["arm64", "x64", "ia32"])),
            ("heard_from?", OneOf(HEARD_FROM)),
        ],
        "app_opened" => vec![("version", Version), ("entry", OneOf(&["desktop", "direct", "room_link", "team_invite", "device_link"]))],
        "onboarding_step_completed" => vec![("step", OneOf(ONBOARDING_STEPS))],
        "agent_configured" => vec![("provider", Key), ("model_family", Key)],
        "session_started" => vec![("share", OneOf(&["local", "relay", "tunnel"])), ("resumed", YesNo)],
        "prompt_sent" => vec![("role", OneOf(ROLE)), ("people", Count)],
        "agent_replied" | "sign_in_started" | "team_created" | "team_joined" | "mission_control_opened" | "quick_prompt_used" => vec![],
        "invite_created" => vec![("role", OneOf(ROLE))],
        "guest_joined" => vec![("people", Count)],
        "computer_linked" => vec![("approved", YesNo)],
        "room_joined" => vec![("role", OneOf(ROLE)), ("via", OneOf(&["link", "team"]))],
        "voice_used" => vec![("engine", OneOf(&["apple", "whisper"]))],
        "settings_changed" => vec![("setting", Key)],
        _ => return None,
    })
}

/// The events the page may ask for; the rest only the app sends, from what it saw itself.
pub const FROM_PAGE: &[&str] = &[
    "onboarding_step_completed",
    "prompt_sent",
    "agent_replied",
    "invite_created",
    "guest_joined",
    "room_joined",
    "mission_control_opened",
    "quick_prompt_used",
    "settings_changed",
];

/// The properties of an event as they may be sent, or None when anything is off.
pub fn validate(name: &str, properties: &Value) -> Option<Map<String, Value>> {
    let fields = schema(name)?;
    let given = match properties {
        Value::Null => Map::new(),
        Value::Object(map) => map.clone(),
        _ => return None,
    };
    let mut out = Map::new();
    for (field, check) in &fields {
        let optional = field.ends_with('?');
        let bare = field.trim_end_matches('?');
        match given.get(bare) {
            None | Some(Value::Null) => {
                if !optional {
                    return None;
                }
            }
            Some(value) => {
                if !check.passes(value) {
                    return None;
                }
                out.insert(bare.to_string(), value.clone());
            }
        }
    }
    if given.keys().any(|key| !fields.iter().any(|(field, _)| field.trim_end_matches('?') == key)) {
        return None;
    }
    Some(out)
}

/// A model's family in a word ("claude", "gpt"), never its full name, which may be a local file.
pub fn model_family(model: Option<&str>) -> String {
    let name = model.unwrap_or("").to_lowercase();
    if name.is_empty() {
        return "default".into();
    }
    static FAMILIES: Lazy<Vec<(Regex, &str)>> = Lazy::new(|| {
        [
            ("claude|opus|sonnet|haiku", "claude"),
            (r"gpt|^o\d|codex", "gpt"),
            ("gemini|gemma", "gemini"),
            ("llama", "llama"),
            ("qwen", "qwen"),
            ("deepseek", "deepseek"),
            ("mistral|mixtral|codestral|devstral", "mistral"),
            ("grok", "grok"),
            ("kimi|moonshot", "kimi"),
            ("glm|zai", "glm"),
            ("minimax", "minimax"),
        ]
        .into_iter()
        .map(|(pattern, family)| (Regex::new(pattern).unwrap(), family))
        .collect()
    });
    FAMILIES.iter().find(|(pattern, _)| pattern.is_match(&name)).map(|(_, family)| family.to_string()).unwrap_or_else(|| "other".into())
}

/// A provider preset's id as the engine names it, or "other".
pub fn provider_key(provider: &str) -> String {
    static PRESET: Lazy<Regex> = Lazy::new(|| Regex::new(r"^[a-z][a-z0-9_]{0,39}$").unwrap());
    if PRESET.is_match(provider) {
        provider.to_string()
    } else {
        "other".into()
    }
}

/// The id an account is known by: the engine has no account id, so a hash of the address.
pub fn account_id(email: &str) -> String {
    hex::encode(Sha256::digest(email.trim().to_lowercase().as_bytes()))
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "lowercase")]
pub enum Consent {
    Unknown,
    Granted,
    Denied,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Saved {
    install_id: String,
    consent: Consent,
    identified: Option<String>,
    first_run_sent: bool,
    heard_from: Option<String>,
}

fn fresh_id() -> String {
    uuid::Uuid::new_v4().to_string()
}

struct State {
    saved: Saved,
    held: Vec<(String, Map<String, Value>, String)>,
    queue: Vec<Value>,
    timer: bool,
    /// Unknown until the engine first says; then the account or None.
    account: Option<Option<(String, String)>>,
    first_run_ready: bool,
}

pub struct Analytics {
    file: PathBuf,
    version: String,
    allowed: bool,
    os: String,
    arch: String,
    host: String,
    state: Mutex<State>,
}

pub fn now() -> String {
    chrono::Utc::now().to_rfc3339_opts(chrono::SecondsFormat::Millis, true)
}

impl Analytics {
    pub fn new(file: PathBuf, version: &str, allowed: bool) -> std::sync::Arc<Self> {
        let saved = load(&file);
        let os = match std::env::consts::OS {
            "macos" => "darwin",
            "windows" => "win32",
            other => other,
        }
        .to_string();
        let arch = match std::env::consts::ARCH {
            "aarch64" => "arm64",
            "x86_64" => "x64",
            "x86" => "ia32",
            other => other,
        }
        .to_string();
        let host = std::env::var("PLURAL_ANALYTICS_HOST").ok().filter(|host| !host.is_empty()).unwrap_or_else(|| HOST.into()).trim_end_matches('/').to_string();
        let analytics = std::sync::Arc::new(Analytics {
            file,
            version: version.to_string(),
            allowed,
            os,
            arch,
            host,
            state: Mutex::new(State { saved, held: Vec::new(), queue: Vec::new(), timer: false, account: None, first_run_ready: false }),
        });
        analytics.track("app_opened", &json!({ "version": version, "entry": "desktop" }));
        analytics
    }

    pub fn status(&self) -> Value {
        let state = self.state.lock().unwrap();
        json!({ "consent": state.saved.consent, "active": self.allowed, "heardFrom": state.saved.heard_from })
    }

    pub fn set_consent(self: &std::sync::Arc<Self>, on: bool) -> Value {
        {
            let mut state = self.state.lock().unwrap();
            if on {
                state.saved.consent = Consent::Granted;
                self.save(&state.saved);
                let held = std::mem::take(&mut state.held);
                for (name, properties, at) in held {
                    self.enqueue(&mut state, &name, properties, at);
                }
                if state.first_run_ready {
                    self.send_first_run(&mut state);
                }
            } else {
                // Stops at once: what waits is dropped, and the next "on" starts as a new, unlinked install.
                state.saved.consent = Consent::Denied;
                state.saved.install_id = fresh_id();
                state.saved.identified = None;
                self.save(&state.saved);
                state.held.clear();
                state.queue.clear();
            }
        }
        self.schedule();
        self.status()
    }

    pub fn set_heard_from(&self, answer: &Value) {
        let mut state = self.state.lock().unwrap();
        state.saved.heard_from = answer.as_str().filter(|text| HEARD_FROM.contains(text)).map(str::to_string);
        self.save(&state.saved);
    }

    pub fn first_run(self: &std::sync::Arc<Self>) {
        {
            let mut state = self.state.lock().unwrap();
            if state.saved.first_run_sent {
                return;
            }
            state.first_run_ready = true;
            if state.saved.consent == Consent::Granted {
                self.send_first_run(&mut state);
            }
        }
        self.schedule();
    }

    fn send_first_run(&self, state: &mut State) {
        if state.saved.first_run_sent {
            return;
        }
        let mut properties = json!({ "version": self.version, "platform": "desktop", "os": self.os, "arch": self.arch });
        if let Some(heard) = &state.saved.heard_from {
            properties["heard_from"] = json!(heard);
        }
        if let Some(checked) = validate("app_first_run", &properties) {
            self.enqueue(state, "app_first_run", checked, now());
        }
        state.saved.first_run_sent = true;
        self.save(&state.saved);
    }

    /// Whom this computer is signed in as, each time the engine says.
    pub fn set_account(self: &std::sync::Arc<Self>, linked: bool, email: Option<&str>) {
        {
            let mut state = self.state.lock().unwrap();
            let next = match (linked, email) {
                (true, Some(email)) if !email.is_empty() => Some((account_id(email), email.trim().to_string())),
                _ => None,
            };
            let before = state.account.replace(next.clone());
            // Signed out (or into another account): the next events start a new, unlinked install.
            if let Some(identified) = state.saved.identified.clone() {
                if next.as_ref().map(|(id, _)| id) != Some(&identified) {
                    state.saved.install_id = fresh_id();
                    state.saved.identified = None;
                    self.save(&state.saved);
                }
            }
            let changed = match (&before, &next) {
                (None, Some(_)) => true,
                (Some(before), Some((id, _))) => before.as_ref().map(|(old, _)| old) != Some(id),
                _ => false,
            };
            if changed {
                self.identify(&mut state);
            }
        }
        self.schedule();
    }

    /// An event, checked against the schema; one that does not fit is dropped without a word.
    pub fn track(self: &std::sync::Arc<Self>, name: &str, properties: &Value) -> bool {
        let Some(checked) = validate(name, properties) else { return false };
        {
            let mut state = self.state.lock().unwrap();
            if state.saved.consent == Consent::Unknown {
                if state.held.len() < HELD_MAX {
                    state.held.push((name.to_string(), checked, now()));
                }
                return true;
            }
            self.enqueue(&mut state, name, checked, now());
        }
        self.schedule();
        true
    }

    fn sending(&self, state: &State) -> bool {
        self.allowed && state.saved.consent == Consent::Granted
    }

    fn identify(&self, state: &mut State) {
        let Some(Some((id, email))) = state.account.clone() else { return };
        if !self.sending(state) || state.saved.identified.as_deref() == Some(&id) {
            return;
        }
        // Links what this install sent before sign-in to the account, and keeps the email on the person, never on an event.
        let mut properties = self.common();
        properties.insert("$anon_distinct_id".into(), json!(state.saved.install_id));
        properties.insert("$set".into(), json!({ "email": email }));
        state.queue.push(json!({ "event": "$identify", "distinct_id": id, "properties": properties, "timestamp": now() }));
        state.saved.identified = Some(id);
        self.save(&state.saved);
    }

    fn enqueue(&self, state: &mut State, name: &str, properties: Map<String, Value>, at: String) {
        if !self.sending(state) {
            return;
        }
        self.identify(state);
        let mut all = properties;
        all.extend(self.common());
        let distinct = state.saved.identified.clone().unwrap_or_else(|| state.saved.install_id.clone());
        state.queue.push(json!({ "event": name, "distinct_id": distinct, "properties": all, "timestamp": at }));
    }

    fn common(&self) -> Map<String, Value> {
        let Value::Object(map) = json!({ "platform": "desktop", "$lib": "plural-desktop", "$lib_version": self.version, "$os": self.os }) else {
            unreachable!()
        };
        map
    }

    fn schedule(self: &std::sync::Arc<Self>) {
        let mut state = self.state.lock().unwrap();
        if state.timer || state.queue.is_empty() {
            return;
        }
        state.timer = true;
        let this = std::sync::Arc::clone(self);
        tauri::async_runtime::spawn(async move {
            tokio::time::sleep(BATCH).await;
            this.flush().await;
        });
    }

    /// Sends what waits now; quitting calls it so the last events are not lost.
    pub async fn flush(&self) {
        let batch = {
            let mut state = self.state.lock().unwrap();
            state.timer = false;
            if !self.sending(&state) || state.queue.is_empty() {
                return;
            }
            std::mem::take(&mut state.queue)
        };
        let Ok(client) = reqwest::Client::builder().timeout(Duration::from_secs(10)).build() else { return };
        // Analytics never gets in the way: a batch that could not go is dropped.
        let _ = client.post(format!("{}/batch/", self.host)).json(&json!({ "api_key": KEY, "batch": batch })).send().await;
    }

    fn save(&self, saved: &Saved) {
        if let Some(dir) = self.file.parent() {
            let _ = std::fs::create_dir_all(dir);
        }
        let temporary = self.file.with_extension("json.tmp");
        if let Ok(text) = serde_json::to_string_pretty(saved) {
            if std::fs::write(&temporary, text).is_ok() {
                let _ = std::fs::rename(&temporary, &self.file);
            }
        }
    }
}

fn load(file: &PathBuf) -> Saved {
    let fresh = Saved { install_id: fresh_id(), consent: Consent::Unknown, identified: None, first_run_sent: false, heard_from: None };
    let Ok(text) = std::fs::read_to_string(file) else { return fresh };
    let Ok(data) = serde_json::from_str::<Value>(&text) else { return fresh };
    Saved {
        install_id: data.get("installId").and_then(Value::as_str).filter(|id| !id.is_empty()).map(str::to_string).unwrap_or(fresh.install_id),
        consent: match data.get("consent").and_then(Value::as_str) {
            Some("granted") => Consent::Granted,
            Some("denied") => Consent::Denied,
            _ => Consent::Unknown,
        },
        identified: data.get("identified").and_then(Value::as_str).map(str::to_string),
        first_run_sent: data.get("firstRunSent").and_then(Value::as_bool) == Some(true),
        heard_from: data.get("heardFrom").and_then(Value::as_str).filter(|text| HEARD_FROM.contains(text)).map(str::to_string),
    }
}

/// Whether this build may send at all: never with PLURAL_NO_ANALYTICS=1, and in development only with PLURAL_ANALYTICS_DEV=1.
pub fn allowed(packaged: bool) -> bool {
    if std::env::var("PLURAL_NO_ANALYTICS").as_deref() == Ok("1") {
        return false;
    }
    packaged || std::env::var("PLURAL_ANALYTICS_DEV").as_deref() == Ok("1")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn events_are_checked() {
        assert!(validate("prompt_sent", &json!({ "role": "host", "people": 2 })).is_some());
        assert!(validate("prompt_sent", &json!({ "role": "host", "people": 2.5 })).is_none());
        assert!(validate("prompt_sent", &json!({ "role": "host" })).is_none());
        assert!(validate("prompt_sent", &json!({ "role": "host", "people": 1, "text": "hi" })).is_none());
        assert!(validate("agent_replied", &Value::Null).is_some());
        assert!(validate("nope", &json!({})).is_none());
        let first = validate("app_first_run", &json!({ "version": "0.4.2", "platform": "desktop", "os": null })).unwrap();
        assert!(!first.contains_key("os"));
        assert!(validate("settings_changed", &json!({ "setting": "Theme" })).is_none());
    }

    #[test]
    fn models_and_providers_are_coarse() {
        assert_eq!(model_family(Some("claude-opus-5-5")), "claude");
        assert_eq!(model_family(Some("o3-mini")), "gpt");
        assert_eq!(model_family(Some("/models/my.gguf")), "other");
        assert_eq!(model_family(None), "default");
        assert_eq!(provider_key("anthropic"), "anthropic");
        assert_eq!(provider_key("Some Thing"), "other");
    }

    #[test]
    fn the_account_id_is_a_hash() {
        assert_eq!(account_id(" A@B.c "), account_id("a@b.c"));
        assert_eq!(account_id("a@b.c").len(), 64);
    }
}

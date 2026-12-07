// Speech to text for the composer's mic. Two ways, in order: macOS's own recognizer through a small
// helper (native/speech.swift), else a Whisper endpoint (OpenAI or Groq) when this computer saved a
// key for one. The key stays in the app; the page only gets the text.

use std::path::PathBuf;
use std::time::Duration;

use serde_json::{json, Value};

use crate::paths::data_dir;

const MAX_AUDIO: usize = 20 * 1024 * 1024;

#[derive(Clone, Copy)]
enum Provider {
    OpenAi,
    Groq,
}

impl Provider {
    fn url(self) -> &'static str {
        match self {
            Provider::OpenAi => "https://api.openai.com/v1/audio/transcriptions",
            Provider::Groq => "https://api.groq.com/openai/v1/audio/transcriptions",
        }
    }
    fn model(self) -> &'static str {
        match self {
            Provider::OpenAi => "whisper-1",
            Provider::Groq => "whisper-large-v3-turbo",
        }
    }
    fn key_name(self) -> &'static str {
        match self {
            Provider::OpenAi => "openai",
            Provider::Groq => "groq",
        }
    }
    fn env(self) -> &'static str {
        match self {
            Provider::OpenAi => "OPENAI_API_KEY",
            Provider::Groq => "GROQ_API_KEY",
        }
    }
    fn label(self) -> &'static str {
        match self {
            Provider::OpenAi => "OpenAI",
            Provider::Groq => "Groq",
        }
    }
}

fn locale(lang: &str) -> Option<&'static str> {
    match lang {
        "en" => Some("en-US"),
        "ru" => Some("ru-RU"),
        "kk" => Some("kk-KZ"),
        "zh" => Some("zh-CN"),
        _ => None,
    }
}

/// The keys `plural agent key` saved, read fresh each time so a key added in Settings counts at once.
fn saved_key(provider: Provider) -> Option<String> {
    let dir = match std::env::var("PLURAL_DATA_DIR") {
        Ok(dir) if dir.starts_with('~') => PathBuf::from(dir.replacen('~', &dirs::home_dir().unwrap_or_default().to_string_lossy(), 1)),
        Ok(dir) => PathBuf::from(dir),
        Err(_) => data_dir(),
    };
    if let Ok(text) = std::fs::read_to_string(dir.join("credentials.json")) {
        if let Ok(data) = serde_json::from_str::<Value>(&text) {
            if let Some(key) = data.get("keys").and_then(|keys| keys.get(provider.key_name())).and_then(Value::as_str) {
                if !key.trim().is_empty() {
                    return Some(key.trim().to_string());
                }
            }
        }
    }
    std::env::var(provider.env()).ok().map(|key| key.trim().to_string()).filter(|key| !key.is_empty())
}

pub struct Voice {
    /// The speech helper, when this Mac has it and it is not turned off.
    helper: Option<PathBuf>,
}

impl Voice {
    pub fn new(helper: Option<PathBuf>) -> Self {
        // PLURAL_SPEECH=off turns the helper off.
        let helper = helper.filter(|path| path.exists() && std::env::var("PLURAL_SPEECH").as_deref() != Ok("off"));
        Voice { helper: if cfg!(target_os = "macos") { helper } else { None } }
    }

    pub fn status(&self) -> Value {
        // macOS speech first: free and on this Mac. A Whisper key covers what it cannot.
        if self.helper.is_some() {
            json!({ "ready": true, "via": "macos" })
        } else if saved_key(Provider::OpenAi).is_some() {
            json!({ "ready": true, "via": "openai" })
        } else if saved_key(Provider::Groq).is_some() {
            json!({ "ready": true, "via": "groq" })
        } else {
            json!({ "ready": false, "via": null })
        }
    }

    pub async fn transcribe(&self, audio: &[u8], lang: &str) -> Value {
        if audio.is_empty() || audio.len() > MAX_AUDIO {
            return failure("failed", "The recording is empty or too long.");
        }
        let language = if locale(lang).is_some() { lang } else { "en" };
        let any_key = || [Provider::OpenAi, Provider::Groq].into_iter().find_map(|provider| saved_key(provider).map(|key| (provider, key)));
        if let Some(helper) = &self.helper {
            let result = on_device(helper, audio, locale(language).unwrap_or("en-US")).await;
            // A language macOS cannot hear (Kazakh on most Macs) goes to Whisper when there is a key.
            if result["ok"] == true || result["problem"] != "language" {
                return result;
            }
            if let Some((provider, key)) = any_key() {
                return whisper(provider, &key, audio, language).await;
            }
            // macOS has no Kazakh recogniser; most people writing in Kazakh here also speak Russian.
            if language == "kk" {
                return on_device(helper, audio, "ru-RU").await;
            }
            return result;
        }
        match any_key() {
            Some((provider, key)) => whisper(provider, &key, audio, language).await,
            None => failure("setup", "No speech service is set up."),
        }
    }
}

fn failure(problem: &str, message: &str) -> Value {
    json!({ "ok": false, "problem": problem, "message": message })
}

async fn whisper(provider: Provider, key: &str, audio: &[u8], language: &str) -> Value {
    let Ok(file) = reqwest::multipart::Part::bytes(audio.to_vec()).file_name("speech.wav").mime_str("audio/wav") else {
        return failure("failed", "The recording could not be sent.");
    };
    let form = reqwest::multipart::Form::new()
        .part("file", file)
        .text("model", provider.model())
        .text("language", language.to_string())
        .text("response_format", "json");
    let client = match reqwest::Client::builder().timeout(Duration::from_secs(60)).build() {
        Ok(client) => client,
        Err(error) => return failure("failed", &error.to_string()),
    };
    let response = match client.post(provider.url()).bearer_auth(key).multipart(form).send().await {
        Ok(response) => response,
        Err(error) => return failure("failed", &error.to_string()),
    };
    let status = response.status().as_u16();
    if status == 401 || status == 403 {
        return failure("setup", &format!("The {} key was not accepted.", provider.label()));
    }
    if !response.status().is_success() {
        return failure("failed", &format!("{} answered {status}.", provider.label()));
    }
    let body: Value = response.json().await.unwrap_or(Value::Null);
    let text = body.get("text").and_then(Value::as_str).unwrap_or("").trim();
    json!({ "ok": true, "text": text, "engine": "whisper" })
}

async fn on_device(helper: &PathBuf, audio: &[u8], locale: &str) -> Value {
    let Ok(dir) = tempfile_dir() else { return failure("failed", "macOS speech could not read the recording.") };
    let file = dir.join("speech.wav");
    let result = async {
        tokio::fs::write(&file, audio).await.ok()?;
        let run = tokio::process::Command::new(helper).arg(&file).arg(locale).kill_on_drop(true).output();
        let output = tokio::time::timeout(Duration::from_secs(90), run).await.ok()?.ok()?;
        Some(String::from_utf8_lossy(&output.stdout).to_string())
    }
    .await;
    let _ = tokio::fs::remove_dir_all(&dir).await;
    let out = result.unwrap_or_default();
    let last = out.trim().lines().last().unwrap_or("");
    let Ok(parsed) = serde_json::from_str::<Value>(last) else {
        return failure("failed", "macOS speech stopped without an answer.");
    };
    if let Some(text) = parsed.get("text").and_then(Value::as_str) {
        return json!({ "ok": true, "text": text.trim(), "engine": "apple" });
    }
    match parsed.get("error").and_then(Value::as_str) {
        Some("permission") => failure("permission", "Speech recognition is off for Plural in System Settings."),
        Some("language") => failure("language", &format!("macOS speech does not support {locale} on this Mac.")),
        _ => failure("failed", parsed.get("message").and_then(Value::as_str).unwrap_or("macOS speech could not read the recording.")),
    }
}

/// A fresh folder only this user can read, for one recording.
fn tempfile_dir() -> std::io::Result<PathBuf> {
    use std::os::unix::fs::DirBuilderExt;
    let dir = std::env::temp_dir().join(format!("plural-speech-{}", uuid::Uuid::new_v4()));
    std::fs::DirBuilder::new().mode(0o700).create(&dir)?;
    Ok(dir)
}

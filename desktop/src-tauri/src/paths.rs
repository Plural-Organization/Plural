use std::path::PathBuf;

/// Where the engine keeps its data: PLURAL_DATA_DIR, else ~/.plural.
pub fn data_dir() -> PathBuf {
    match std::env::var_os("PLURAL_DATA_DIR") {
        Some(dir) => PathBuf::from(dir),
        None => dirs::home_dir().unwrap_or_default().join(".plural"),
    }
}

/// The engine's command: PLURAL_HOST_CMD (words split on spaces), else `plural-host` from PATH.
pub fn host_command() -> Vec<String> {
    let configured = std::env::var("PLURAL_HOST_CMD").unwrap_or_default();
    let words: Vec<String> = configured.split_whitespace().map(str::to_string).collect();
    if words.is_empty() {
        vec!["plural-host".to_string()]
    } else {
        words
    }
}

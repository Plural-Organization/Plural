// The rooms this app started on the daemon, and what becomes of them when it quits (ADR 0022).
//
// The daemon outlives the app, so a room the app started would go on running after the window is
// gone. The app ends the rooms it started; rooms started anywhere else (the web, a terminal) are
// not its to end.

use std::collections::BTreeSet;
use std::sync::Mutex;

use once_cell::sync::Lazy;
use regex::Regex;
use serde_json::{json, Value};

use crate::daemon::{decode_component, Reply};

static START: Lazy<Regex> = Lazy::new(|| Regex::new(r"^/v1/rooms$").unwrap());
static TAKE_OVER: Lazy<Regex> = Lazy::new(|| Regex::new(r"^/v1/rooms/takeover$").unwrap());
static RESUME: Lazy<Regex> = Lazy::new(|| Regex::new(r"^/v1/sessions/[^/]+/resume$").unwrap());
static STOP: Lazy<Regex> = Lazy::new(|| Regex::new(r"^/v1/rooms/([^/]+)$").unwrap());
static DELETE: Lazy<Regex> = Lazy::new(|| Regex::new(r"^/v1/sessions/([^/]+)$").unwrap());

/// What `encodeURIComponent` leaves as it is.
const COMPONENT: &percent_encoding::AsciiSet =
    &percent_encoding::NON_ALPHANUMERIC.remove(b'-').remove(b'_').remove(b'.').remove(b'!').remove(b'~').remove(b'*').remove(b'\'').remove(b'(').remove(b')');

#[derive(Debug, PartialEq)]
pub struct Begun {
    /// Continued from a saved session, not new.
    pub resumed: bool,
    /// Stays on this computer, with no relay.
    pub local: bool,
}

#[derive(Default)]
pub struct StartedHere {
    rooms: Mutex<BTreeSet<String>>,
}

impl StartedHere {
    pub fn has(&self, room: &str) -> bool {
        self.rooms.lock().unwrap().contains(room)
    }

    /// Notes what a call did. Answers what began, when a room did, so the app can count it.
    /// A resume the daemon answered with 200 found the room running already: it is not this app's.
    pub fn observe(&self, asked: &Value, reply: &Reply) -> Option<Begun> {
        let method = asked.get("method")?.as_str()?;
        let path = asked.get("path")?.as_str()?;
        let room = reply.field("room").and_then(Value::as_str);
        if method == "POST" && reply.status == 201 {
            if let Some(room) = room {
                let resumed = RESUME.is_match(path);
                if START.is_match(path) || TAKE_OVER.is_match(path) || resumed {
                    self.rooms.lock().unwrap().insert(room.to_string());
                    let local = START.is_match(path) && asked.get("body").and_then(|body| body.get("local")).and_then(Value::as_bool) == Some(true);
                    return Some(Begun { resumed, local });
                }
            }
        }
        if method == "DELETE" && reply.status == 204 {
            let gone = STOP.captures(path).or_else(|| DELETE.captures(path)).map(|found| found[1].to_string());
            if let Some(gone) = gone {
                let id = decode_component(&gone).unwrap_or(gone);
                self.rooms.lock().unwrap().remove(&id);
            }
        }
        None
    }

    /// The requests that end every room this app started; the list is emptied.
    pub fn take_stops(&self) -> Vec<Value> {
        let rooms = std::mem::take(&mut *self.rooms.lock().unwrap());
        rooms
            .into_iter()
            .map(|room| json!({ "method": "DELETE", "path": format!("/v1/rooms/{}", percent_encoding::utf8_percent_encode(&room, COMPONENT)) }))
            .collect()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn reply(status: u16, body: Value) -> Reply {
        Reply { status, body: Some(body) }
    }

    #[test]
    fn started_rooms_are_noted_and_forgotten() {
        let here = StartedHere::default();
        let begun = here.observe(&json!({ "method": "POST", "path": "/v1/rooms", "body": { "local": true } }), &reply(201, json!({ "room": "r1" })));
        assert_eq!(begun, Some(Begun { resumed: false, local: true }));
        assert!(here.has("r1"));
        let resumed = here.observe(&json!({ "method": "POST", "path": "/v1/sessions/s1/resume" }), &reply(201, json!({ "room": "r2" })));
        assert_eq!(resumed, Some(Begun { resumed: true, local: false }));
        // Already running: not this app's.
        assert_eq!(here.observe(&json!({ "method": "POST", "path": "/v1/sessions/s3/resume" }), &reply(200, json!({ "room": "r3" }))), None);
        assert!(!here.has("r3"));
        here.observe(&json!({ "method": "DELETE", "path": "/v1/rooms/r1" }), &Reply { status: 204, body: None });
        assert!(!here.has("r1"));
        let stops = here.take_stops();
        assert_eq!(stops, vec![json!({ "method": "DELETE", "path": "/v1/rooms/r2" })]);
        assert!(!here.has("r2"));
    }
}

// The menu bar icon: how many things wait for the person, each answerable from its menu. The page works
// out what waits (app/src/state/mission.ts) and sends it here already in the person's language.

use std::collections::HashMap;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Mutex;

use serde::Deserialize;
use serde_json::{json, Value};
use tauri::image::Image;
use tauri::menu::{Menu, MenuItem, PredefinedMenuItem, Submenu};
use tauri::tray::{TrayIcon, TrayIconBuilder};
use tauri::{AppHandle, Runtime};

/// The pixel logo, read from the page's own source so both stay the same.
const LOGO_SOURCE: &str = include_str!("../../../app/src/lib/logo-grid.ts");

pub fn logo_rows() -> Vec<&'static str> {
    LOGO_SOURCE.split('"').filter(|part| !part.is_empty() && part.chars().all(|c| c == '.' || c == '#')).collect()
}

/// The logo as black with coverage for alpha, `size` pixels square: a template image for the menu bar.
pub fn logo_rgba(size: u32) -> Vec<u8> {
    let rows = logo_rows();
    let columns = rows.iter().map(|row| row.len()).max().unwrap_or(1) as f64;
    let count = rows.len() as f64;
    let size_f = f64::from(size);
    let fit = size_f / columns.max(count);
    let offset_x = (size_f - columns * fit) / 2.0;
    let offset_y = (size_f - count * fit) / 2.0;
    let samples = 4;
    let mut bitmap = vec![0u8; (size * size * 4) as usize];
    for y in 0..size {
        for x in 0..size {
            let mut hits = 0;
            for sy in 0..samples {
                for sx in 0..samples {
                    let gx = ((f64::from(x) + (f64::from(sx) + 0.5) / f64::from(samples) - offset_x) / fit).floor();
                    let gy = ((f64::from(y) + (f64::from(sy) + 0.5) / f64::from(samples) - offset_y) / fit).floor();
                    if gx >= 0.0 && gy >= 0.0 && rows.get(gy as usize).and_then(|row| row.as_bytes().get(gx as usize)) == Some(&b'#') {
                        hits += 1;
                    }
                }
            }
            bitmap[((y * size + x) * 4 + 3) as usize] = ((f64::from(hits) / f64::from(samples * samples)) * 255.0).round() as u8;
        }
    }
    bitmap
}

#[derive(Debug, Clone, Deserialize)]
pub struct TrayItem {
    pub room: String,
    pub id: String,
    pub kind: String,
    pub label: String,
    #[serde(default)]
    pub folder: bool,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Strings {
    pub allow: String,
    pub allow_read: String,
    pub reject: String,
    pub open: String,
    pub open_plural: String,
    pub mission: String,
    pub quick: String,
    pub nothing: String,
    pub waiting: String,
    pub quit: String,
}

#[derive(Debug, Clone, Deserialize)]
pub struct TrayPayload {
    pub items: Vec<TrayItem>,
    pub strings: Option<Strings>,
}

/// What a click in the tray menu asks for, as the page knows it.
pub enum TrayAction {
    Item(Value),
    Show,
    Quit,
}

pub struct PluralTray<R: Runtime> {
    icon: TrayIcon<R>,
    payload: Mutex<Option<TrayPayload>>,
    /// What each item of the menu shown now does, by its menu id: a click acts on the request the
    /// person saw, even when a newer payload came since.
    actions: Mutex<HashMap<String, Value>>,
    serial: AtomicU64,
    quick: Option<String>,
}

impl<R: Runtime> PluralTray<R> {
    pub fn new(app: &AppHandle<R>, quick: Option<String>) -> tauri::Result<Self> {
        let size = 36;
        let icon = TrayIconBuilder::with_id("plural")
            .icon_templated(Image::new_owned(logo_rgba(size), size, size))
            .tooltip("Plural")
            .show_menu_on_left_click(true)
            .build(app)?;
        let tray = PluralTray { icon, payload: Mutex::new(None), actions: Mutex::new(HashMap::new()), serial: AtomicU64::new(0), quick };
        tray.render(app)?;
        Ok(tray)
    }

    pub fn update(&self, app: &AppHandle<R>, payload: Option<TrayPayload>) {
        *self.payload.lock().unwrap() = payload;
        let _ = self.render(app);
    }

    /// The action a menu id stands for.
    pub fn action(&self, id: &str) -> Option<TrayAction> {
        match id {
            "tray:show" => return Some(TrayAction::Show),
            "tray:quit" => return Some(TrayAction::Quit),
            "tray:mission" => return Some(TrayAction::Item(json!({ "action": "mission" }))),
            "tray:quick" => return Some(TrayAction::Item(json!({ "action": "quick" }))),
            _ => {}
        }
        self.actions.lock().unwrap().get(id).cloned().map(TrayAction::Item)
    }

    fn render(&self, app: &AppHandle<R>) -> tauri::Result<()> {
        let payload = self.payload.lock().unwrap().clone();
        let serial = self.serial.fetch_add(1, Ordering::SeqCst);
        let mut actions = HashMap::new();
        let items = payload.as_ref().map(|p| p.items.clone()).unwrap_or_default();
        let strings = payload.as_ref().and_then(|p| p.strings.clone());
        self.icon.set_title(if items.is_empty() { None } else { Some(items.len().to_string()) })?;
        let tooltip = match (&strings, items.is_empty()) {
            (Some(s), false) => format!("Plural · {}", s.waiting),
            _ => "Plural".to_string(),
        };
        self.icon.set_tooltip(Some(tooltip))?;
        let menu = Menu::new(app)?;
        if let (Some(s), false) = (&strings, items.is_empty()) {
            menu.append(&MenuItem::new(app, &s.waiting, false, None::<&str>)?)?;
            for (index, item) in items.iter().take(12).enumerate() {
                let cut = item.label.chars().count() > 72;
                let label = if cut { format!("{}…", item.label.chars().take(71).collect::<String>()) } else { item.label.clone() };
                let mut entry = |action: &str, text: &str| {
                    let id = format!("tray:item:{serial}:{index}:{action}");
                    actions.insert(id.clone(), json!({ "action": action, "room": item.room, "id": item.id }));
                    MenuItem::with_id(app, id, text, true, None::<&str>)
                };
                if item.kind == "approval" && cut {
                    // Nobody approves what they cannot read: the session shows the whole request.
                    let open = entry("open", &s.open)?;
                    let reject = entry("reject", &s.reject)?;
                    menu.append(&Submenu::with_items(app, &label, true, &[&open, &reject])?)?;
                } else if item.kind == "approval" {
                    let allow = if item.folder { entry("allow-read", &s.allow_read)? } else { entry("allow", &s.allow)? };
                    let reject = entry("reject", &s.reject)?;
                    let line = PredefinedMenuItem::separator(app)?;
                    let open = entry("open", &s.open)?;
                    menu.append(&Submenu::with_items(app, &label, true, &[&allow, &reject, &line, &open])?)?;
                } else {
                    menu.append(&entry("open", &label)?)?;
                }
            }
            menu.append(&PredefinedMenuItem::separator(app)?)?;
        } else if let Some(s) = &strings {
            menu.append(&MenuItem::new(app, &s.nothing, false, None::<&str>)?)?;
            menu.append(&PredefinedMenuItem::separator(app)?)?;
        }
        let text = |pick: fn(&Strings) -> &String, fallback: &str| strings.as_ref().map(|s| pick(s).clone()).unwrap_or_else(|| fallback.to_string());
        menu.append(&MenuItem::with_id(app, "tray:show", text(|s| &s.open_plural, "Open Plural"), true, None::<&str>)?)?;
        menu.append(&MenuItem::with_id(app, "tray:mission", text(|s| &s.mission, "Mission control"), true, Some("CmdOrCtrl+Shift+M"))?)?;
        menu.append(&MenuItem::with_id(app, "tray:quick", text(|s| &s.quick, "Quick prompt"), true, self.quick.as_deref())?)?;
        menu.append(&PredefinedMenuItem::separator(app)?)?;
        menu.append(&MenuItem::with_id(app, "tray:quit", text(|s| &s.quit, "Quit Plural"), true, None::<&str>)?)?;
        *self.actions.lock().unwrap() = actions;
        self.icon.set_menu(Some(menu))?;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_logo_is_read_from_the_page() {
        let rows = logo_rows();
        assert_eq!(rows.len(), 47);
        assert!(rows.iter().all(|row| row.len() == 46));
        let bitmap = logo_rgba(18);
        assert_eq!(bitmap.len(), 18 * 18 * 4);
        assert!(bitmap.iter().skip(3).step_by(4).any(|alpha| *alpha > 0));
    }
}

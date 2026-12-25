//! jester-driver: Jester's hands on the computer.
//!
//! The Electron app spawns this and talks to it in JSON lines (see
//! protocol.rs). Input — moving, clicking, keys, text, media keys — runs on
//! the main thread as it arrives. Accessibility queries run on a second
//! thread: an app that has stopped responding can stall them for the length
//! of their timeout, and the cursor must never wait on that.
//!
//! Flags:
//!   --dry-run  describe every input event instead of posting it (tests, CI)
//!   --relay    act as Chrome's native-messaging host instead (relay.rs)
//!   --watch-keys  watch for the user's own Esc presses instead, one JSON line
//!              each (Esc twice stops a task): a listen-only keyboard tap,
//!              in a process of its own so input never waits on it

// What only macOS reads and sets, so far.
#[cfg(target_os = "macos")]
mod amounts;
#[cfg(target_os = "macos")]
mod landmarks;
mod protocol;
mod relay;

#[cfg(target_os = "macos")]
mod mac;
#[cfg(target_os = "macos")]
use mac as platform;

#[cfg(windows)]
mod win;
#[cfg(windows)]
use win as platform;

use protocol::{fail, ok, Command, KeyAction};
use serde_json::{json, Map, Value};
use std::io::{BufRead, Write};
use std::sync::mpsc;
use std::sync::{Arc, Mutex};

pub type Result<T> = std::result::Result<T, String>;

/// Every input event goes through here, so a dry run can list them instead.
pub struct Poster {
    pub dry_run: bool,
    pub log: Vec<Value>,
}

impl Poster {
    pub fn record(&mut self, event: Value) {
        if self.dry_run {
            self.log.push(event);
        }
    }
}

fn write_line(out: &Arc<Mutex<std::io::Stdout>>, value: &Value) {
    let mut out = out.lock().unwrap();
    let _ = writeln!(out, "{value}");
    let _ = out.flush();
}

fn object(value: Value) -> Map<String, Value> {
    match value {
        Value::Object(map) => map,
        _ => Map::new(),
    }
}

fn run_input(input: &mut platform::Input, poster: &mut Poster, command: Command) -> Result<Map<String, Value>> {
    poster.log.clear();
    let result = match command {
        Command::Hello => Ok(object(json!({
            "version": env!("CARGO_PKG_VERSION"),
            "platform": std::env::consts::OS,
            "dryRun": poster.dry_run,
            "permissions": platform::permissions(false),
            "features": platform::FEATURES,
        }))),
        Command::Trust { prompt } => Ok(object(json!({ "permissions": platform::permissions(prompt) }))),
        Command::SecureInput => Ok(object(json!({ "secureInput": platform::secure_input() }))),
        Command::ListenAccess { prompt } => Ok(object(json!({ "granted": platform::listen_access(prompt) }))),
        Command::Configure { key_tap, key_source, key_delay_ms } => input
            .configure(key_tap.as_deref(), key_source.as_deref(), key_delay_ms)
            .map(|style| object(json!({ "style": style }))),
        Command::Cursor => input.cursor().map(|(x, y)| object(json!({ "x": x, "y": y }))),
        Command::Move { x, y } => input.move_to(poster, x, y).map(|_| Map::new()),
        Command::Click { x, y, button, count, modifiers } => {
            let mut mods = Vec::new();
            for name in &modifiers {
                mods.push(protocol::modifier(name).ok_or_else(|| format!("unknown modifier \"{name}\""))?);
            }
            let at = match (x, y) {
                (Some(x), Some(y)) => (x, y),
                _ => input.cursor()?,
            };
            input.move_to(poster, at.0, at.1)?;
            // Held as fingers would hold them, and let go whatever happens: a ⌘ left down would ride on every key after.
            let mut clicked = Ok(());
            for (i, modifier) in mods.iter().enumerate() {
                clicked = input.modifier(poster, *modifier, true, &mods[..=i]);
                if clicked.is_err() {
                    break;
                }
            }
            if clicked.is_ok() {
                input.set_click_modifiers(&mods);
                clicked = (1..=count.clamp(1, 3)).try_for_each(|n| {
                    input.button(poster, button, true, at, n)?;
                    input.button(poster, button, false, at, n)
                });
                input.set_click_modifiers(&[]);
            }
            for (i, modifier) in mods.iter().enumerate().rev() {
                let _ = input.modifier(poster, *modifier, false, &mods[..i]);
            }
            clicked.map(|_| Map::new())
        }
        Command::Button { x, y, button, down, count } => {
            let at = match (x, y) {
                (Some(x), Some(y)) => (x, y),
                _ => input.cursor()?,
            };
            input.button(poster, button, down, at, count.clamp(1, 3)).map(|_| Map::new())
        }
        Command::Scroll { x, y, dx, dy, unit } => {
            let at = match (x, y) {
                (Some(x), Some(y)) => {
                    input.move_to(poster, x, y)?;
                    (x, y)
                }
                _ => input.cursor()?,
            };
            input.scroll(poster, dx, dy, unit, at).map(|_| Map::new())
        }
        Command::Key { key, modifiers, action } => {
            let mut mods = Vec::new();
            for name in &modifiers {
                mods.push(protocol::modifier(name).ok_or_else(|| format!("unknown modifier \"{name}\""))?);
            }
            let key = protocol::canonical_key(&key);
            // Modifiers go down first and come up last, as fingers would:
            // some shortcuts (⌘-Tab, Alt-Tab) watch the modifier keys
            // themselves, not just the flags on the key event.
            if action != KeyAction::Up {
                for (i, modifier) in mods.iter().enumerate() {
                    input.modifier(poster, *modifier, true, &mods[..=i])?;
                }
                input.key(poster, &key, true, &mods)?;
            }
            if action != KeyAction::Down {
                input.key(poster, &key, false, &mods)?;
                for (i, modifier) in mods.iter().enumerate().rev() {
                    input.modifier(poster, *modifier, false, &mods[..i])?;
                }
            }
            Ok(Map::new())
        }
        Command::Text { text } => input.text(poster, &text).map(|_| Map::new()),
        Command::Media { key } => input.media(poster, key).map(|_| Map::new()),
        Command::QuitApp { pid } => app_op(poster, "quitApp", pid, platform::quit_app),
        Command::HideApp { pid } => app_op(poster, "hideApp", pid, platform::hide_app),
        Command::ActivateApp { pid } => app_op(poster, "activateApp", pid, platform::activate_app),
        Command::ElementAt { .. }
        | Command::Frontmost
        | Command::Wake { .. }
        | Command::Apps
        | Command::Snapshot { .. }
        | Command::Act { .. }
        | Command::SelectMany { .. }
        | Command::Focused
        | Command::Menu { .. }
        | Command::Shortcut { .. }
        | Command::MenuBar { .. }
        | Command::Glance { .. }
        | Command::ClickBehind { .. }
        | Command::KeyBehind { .. }
        | Command::TextBehind { .. }
        | Command::Window { .. }
        | Command::PlaceWindow { .. }
        | Command::WindowAt { .. }
        | Command::DesktopAt { .. }
        | Command::MoveWindow { .. }
        | Command::MinimizeWindows { .. }
        | Command::Windows { .. }
        | Command::Quit => unreachable!(),
    };
    result.map(|mut body| {
        if poster.dry_run && !poster.log.is_empty() {
            body.insert("events".into(), Value::Array(std::mem::take(&mut poster.log)));
        }
        body
    })
}

/// Something done to a whole app, which a dry run describes instead.
fn app_op(poster: &mut Poster, name: &str, pid: i32, op: fn(i32) -> Result<()>) -> Result<Map<String, Value>> {
    poster.record(json!({ "event": name, "pid": pid }));
    if !poster.dry_run {
        op(pid)?;
    }
    Ok(Map::new())
}

/// Accessibility work, on the query thread. `act` (except reading a value),
/// pressing a menu command and placing a window are input, so a dry run
/// describes them instead.
fn run_query(command: Command, dry_run: bool) -> Result<Map<String, Value>> {
    match command {
        Command::ElementAt { x, y, wait, debug } => platform::element_at(x, y, wait, debug).map(object),
        Command::Frontmost => platform::frontmost().map(object),
        Command::Wake { pid } => platform::wake(pid).map(object),
        Command::Apps => platform::apps().map(|apps| object(json!({ "apps": apps }))),
        #[cfg(target_os = "macos")]
        Command::Snapshot { pid, exclude, limit, debug, panel, peek, desktop, landmarks, budget } => {
            let landmarks = landmarks.then(|| std::time::Duration::from_millis(budget.unwrap_or(landmarks::LANDMARKS_MS).clamp(1, 3000)));
            platform::snapshot(pid, exclude, limit.clamp(1, if peek { 3000 } else { 1000 }), debug, panel, peek, desktop, landmarks).map(object)
        }
        #[cfg(not(target_os = "macos"))]
        Command::Snapshot { landmarks: true, .. } => Err("landmarks aren't read on Windows yet".into()),
        #[cfg(not(target_os = "macos"))]
        Command::Snapshot { pid, exclude, limit, debug, panel, peek, desktop, .. } => {
            platform::snapshot(pid, exclude, limit.clamp(1, if peek { 3000 } else { 1000 }), debug, panel, peek, desktop).map(object)
        }
        // Read only, so a dry run reads them too.
        #[cfg(target_os = "macos")]
        Command::Windows { pid, exclude } => platform::windows(pid, &exclude).map(object),
        #[cfg(not(target_os = "macos"))]
        Command::Windows { .. } => Err("every app's windows can't be listed on Windows yet".into()),
        Command::SelectMany { snapshot, elements } => {
            let elements = protocol::selection_ids(&elements)?;
            if dry_run {
                return Ok(object(json!({ "events": [{ "event": "selectMany", "snapshot": snapshot, "elements": elements }] })));
            }
            platform::select_many(snapshot, &elements).map(object)
        }
        Command::Act { snapshot, element, action, value, after } if dry_run && action != "read" => {
            let mut event = json!({ "event": "act", "snapshot": snapshot, "element": element, "action": action, "value": value });
            if let Some(after) = after {
                event["after"] = json!(after);
            }
            Ok(object(json!({ "events": [event] })))
        }
        Command::Act { snapshot, element, action, value, after } => platform::act(snapshot, element, &action, value.as_deref(), after.as_deref()).map(object),
        Command::Focused => platform::focused().map(object),
        Command::Menu { path, .. } if path.is_empty() || path.len() > 6 || path.iter().any(|part| part.trim().is_empty()) => {
            Err("a menu path has 1 to 6 titles, like [\"File\", \"New Note\"]".into())
        }
        Command::Menu { pid, path, press: true, exact } if dry_run => Ok(object(json!({ "events": [{ "event": "menu", "pid": pid, "path": path, "exact": exact }] }))),
        Command::Menu { pid, path, press, exact } => platform::menu(pid, &path, press, exact).map(object),
        Command::Shortcut { pid, key, modifiers, press: true } if dry_run => Ok(object(json!({ "events": [{ "event": "shortcut", "pid": pid, "key": key, "modifiers": modifiers }] }))),
        Command::Shortcut { pid, key, modifiers, press } => {
            let mut mods = Vec::new();
            for name in &modifiers {
                mods.push(protocol::modifier(name).ok_or_else(|| format!("unknown modifier \"{name}\""))?);
            }
            platform::shortcut(pid, &key, &mods, press).map(object)
        }
        Command::MenuBar { press: Some(name), exact, .. } if dry_run => Ok(object(json!({ "events": [{ "event": "menuBar", "press": name, "exact": exact }] }))),
        Command::MenuBar { press, exact, exclude } => platform::menu_bar(press.as_deref(), exact, exclude).map(object),
        Command::Glance { x, y, exclude, window } => platform::glance(x, y, exclude, window).map(object),
        Command::ClickBehind { pid, x, y, button, count, window } if dry_run => Ok(object(json!({
            "events": [{ "event": "clickBehind", "pid": pid, "x": x, "y": y, "button": format!("{button:?}").to_lowercase(), "count": count, "window": window }],
            "via": "behind",
        }))),
        Command::ClickBehind { pid, x, y, button, count, window } => platform::click_behind(pid, (x, y), button, count, window).map(object),
        Command::KeyBehind { pid, key, modifiers, times, window, sure } => {
            let mut mods = Vec::new();
            for name in &modifiers {
                mods.push(protocol::modifier(name).ok_or_else(|| format!("unknown modifier \"{name}\""))?);
            }
            if dry_run {
                return Ok(object(json!({ "events": [{ "event": "keyBehind", "pid": pid, "key": protocol::canonical_key(&key), "modifiers": modifiers, "times": times }], "via": "behind" })));
            }
            platform::key_behind(pid, &key, &mods, times, window, sure).map(object)
        }
        Command::TextBehind { pid, text, .. } if dry_run => Ok(object(json!({ "events": [{ "event": "textBehind", "pid": pid, "text": text }], "via": "behind" }))),
        Command::TextBehind { pid, text, window } => platform::text_behind(pid, &text, window).map(object),
        Command::Window { pid, title } => platform::window(pid, title.as_deref()).map(object),
        Command::PlaceWindow { w, h, .. } if !(w >= 1.0 && h >= 1.0) => Err("a window needs a width and height of at least 1".into()),
        Command::PlaceWindow { pid, x, y, w, h, maximize, fullscreen, title, raise } if dry_run => Ok(object(json!({
            "events": [{ "event": "placeWindow", "pid": pid, "frame": { "x": x, "y": y, "w": w, "h": h }, "maximize": maximize, "fullscreen": fullscreen, "title": title, "raise": raise }]
        }))),
        Command::PlaceWindow { pid, x, y, w, h, maximize, fullscreen, title, raise } => platform::place_window(pid, (x, y, w, h), maximize, fullscreen, title.as_deref(), raise).map(object),
        // A stand-in in a dry run: nothing real is brought to the front or moved.
        Command::WindowAt { x, y } if dry_run => Ok(object(json!({
            "events": [{ "event": "windowAt", "x": x, "y": y }],
            "title": "dry run", "frame": { "x": x - 100.0, "y": y - 40.0, "w": 800.0, "h": 600.0 },
        }))),
        Command::WindowAt { x, y } => platform::window_at(x, y).map(object),
        // ---- desktopAt: begin (read only, so a dry run reads it too) ----
        #[cfg(target_os = "macos")]
        Command::DesktopAt { x, y } => platform::desktop_at(x, y).map(object),
        #[cfg(not(target_os = "macos"))]
        Command::DesktopAt { .. } => Err("the desktop's icons can't be moved on Windows yet".into()),
        // ---- desktopAt: end ----
        Command::MoveWindow { x, y } if dry_run => Ok(object(json!({ "events": [{ "event": "moveWindow", "x": x, "y": y }] }))),
        Command::MoveWindow { x, y } => platform::move_window_to(x, y).map(|_| Map::new()),
        // ---- minimizeWindows: begin ----
        Command::MinimizeWindows { pid: None, all: false, .. } => Err("say whose windows: an app's pid, or all".into()),
        Command::MinimizeWindows { pid, all, exclude } if dry_run => Ok(object(json!({
            "events": [{ "event": "minimizeWindows", "pid": pid, "all": all, "exclude": exclude }],
            "minimized": 0, "skipped": [],
        }))),
        Command::MinimizeWindows { pid, all, exclude } => platform::minimize_windows(pid, all, &exclude).map(object),
        // ---- minimizeWindows: end ----
        _ => unreachable!(),
    }
}

fn main() {
    // Chrome starts a native-messaging host with the caller's origin as its
    // first argument, and a host manifest can't add flags of its own: that
    // origin is how the relay knows it is one.
    let args: Vec<String> = std::env::args().skip(1).collect();
    if args.iter().any(|arg| arg == "--relay" || arg.starts_with("chrome-extension://")) {
        let origin = args.iter().find(|arg| arg.starts_with("chrome-extension://")).cloned();
        std::process::exit(relay::run(origin));
    }
    if args.iter().any(|arg| arg == "--watch-keys") {
        std::process::exit(platform::watch_keys());
    }
    // The main screen's visible frame, read on this process's own main thread (mac.rs print_visible_frame).
    #[cfg(target_os = "macos")]
    if args.iter().any(|arg| arg == "--visible-frame") {
        std::process::exit(platform::print_visible_frame());
    }
    let dry_run = args.iter().any(|arg| arg == "--dry-run");
    let out = Arc::new(Mutex::new(std::io::stdout()));

    let (queries, query_rx) = mpsc::channel::<(Value, Command)>();
    let query_out = out.clone();
    let query_thread = std::thread::spawn(move || {
        platform::init_query_thread();
        for (id, command) in query_rx {
            let reply = match run_query(command, dry_run) {
                Ok(body) => ok(&id, body),
                Err(error) => fail(&id, error),
            };
            write_line(&query_out, &reply);
        }
    });

    let mut input = platform::Input::new();
    let mut poster = Poster { dry_run, log: Vec::new() };
    for line in std::io::stdin().lock().lines() {
        let Ok(line) = line else { break };
        if line.trim().is_empty() {
            continue;
        }
        let request: Value = match serde_json::from_str(&line) {
            Ok(value) => value,
            Err(err) => {
                write_line(&out, &fail(&Value::Null, format!("bad JSON: {err}")));
                continue;
            }
        };
        let id = request.get("id").cloned().unwrap_or(Value::Null);
        let command: Command = match serde_json::from_value(request) {
            Ok(command) => command,
            Err(err) => {
                write_line(&out, &fail(&id, format!("bad request: {err}")));
                continue;
            }
        };
        if matches!(command, Command::Quit) {
            input.release_buttons(&mut poster);
            drop(queries);
            let _ = query_thread.join();
            write_line(&out, &ok(&id, Map::new()));
            return;
        }
        if command.is_query() {
            let _ = queries.send((id, command));
            continue;
        }
        let reply = match run_input(&mut input, &mut poster, command) {
            Ok(body) => ok(&id, body),
            Err(error) => fail(&id, error),
        };
        write_line(&out, &reply);
    }
    // stdin closed: the app is gone. Nothing else would let go of a drag.
    input.release_buttons(&mut poster);
    // Let queries in flight answer first.
    drop(queries);
    let _ = query_thread.join();
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_button_left_down_is_let_go() {
        let mut input = platform::Input::new();
        let mut poster = Poster { dry_run: true, log: Vec::new() };
        input.button(&mut poster, protocol::Button::Left, true, (4.0, 5.0), 1).unwrap();
        poster.log.clear();
        input.release_buttons(&mut poster);
        assert_eq!(poster.log.len(), 1);
        assert_eq!(poster.log[0]["event"], "up");
        poster.log.clear();
        input.release_buttons(&mut poster);
        assert!(poster.log.is_empty(), "nothing is down any more");
    }

    #[test]
    fn a_click_with_keys_holds_them_through_it_and_lets_them_go() {
        let mut input = platform::Input::new();
        let mut poster = Poster { dry_run: true, log: Vec::new() };
        let body = run_input(&mut input, &mut poster, Command::Click { x: Some(10.0), y: Some(20.0), button: protocol::Button::Left, count: 1, modifiers: vec!["cmd".into()] }).unwrap();
        let events: Vec<String> = body["events"].as_array().unwrap().iter().map(|event| format!("{}:{}", event["event"].as_str().unwrap(), event["key"].as_str().or(event["button"].as_str()).unwrap_or(""))).collect();
        assert_eq!(events, ["move:", "keydown:meta", "down:left", "up:left", "keyup:meta"]);
        let refused = run_input(&mut input, &mut poster, Command::Click { x: Some(1.0), y: Some(1.0), button: protocol::Button::Left, count: 1, modifiers: vec!["hyper".into()] });
        assert!(refused.unwrap_err().contains("unknown modifier"));
    }

    #[test]
    fn hello_says_what_this_driver_can_do() {
        let body = run_input(&mut platform::Input::new(), &mut Poster { dry_run: true, log: Vec::new() }, Command::Hello).unwrap();
        let features: Vec<&str> = body["features"].as_array().unwrap().iter().filter_map(Value::as_str).collect();
        assert_eq!(features, if cfg!(target_os = "macos") { vec!["landmarks", "windows", "setNumber"] } else { vec![] });
    }

    // ---- minimizeWindows: begin ----
    #[test]
    fn minimizing_in_a_dry_run_only_says_so() {
        let body = run_query(Command::MinimizeWindows { pid: None, all: true, exclude: vec![7] }, true).unwrap();
        assert_eq!(body["events"][0]["event"], "minimizeWindows");
        assert_eq!(body["events"][0]["exclude"], json!([7]));
        assert_eq!(body["minimized"], 0);
        assert!(run_query(Command::MinimizeWindows { pid: None, all: false, exclude: vec![] }, true).is_err());
    }
    // ---- minimizeWindows: end ----

    #[test]
    fn selecting_many_in_a_dry_run_only_says_so() {
        let body = run_query(Command::SelectMany { snapshot: 3, elements: vec![4, 2, 4] }, true).unwrap();
        assert_eq!(body["events"][0]["event"], "selectMany");
        assert_eq!(body["events"][0]["elements"], json!([4, 2]));
        assert!(run_query(Command::SelectMany { snapshot: 3, elements: vec![] }, true).is_err());
    }
}

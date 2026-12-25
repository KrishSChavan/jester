//! The wire format: one JSON object per line on stdin, one per line on stdout.
//!
//! Request:  {"id": 7, "cmd": "click", "x": 640, "y": 400}
//! Response: {"id": 7, "ok": true, ...} or {"id": 7, "ok": false, "error": "..."}
//!
//! Coordinates are the OS's own global ones: points from the top-left of the
//! primary display on macOS (what Electron's `screen` reports there), physical
//! pixels on Windows (driver.js converts from Electron's DIPs).

use serde::Deserialize;
use serde_json::Value;

/// Stamped on every event Jester posts (macOS: the event's source user-data field; Windows: its extra info), so a
/// tap that watches for the user's own input (`--watch-keys`) never takes his for theirs. "JEST" in ASCII.
pub const OWN_EVENT_STAMP: i64 = 0x4A45_5354;

#[derive(Debug, Deserialize)]
#[serde(tag = "cmd", rename_all = "camelCase")]
pub enum Command {
    Hello,
    /// Ask the OS for the permissions input needs; `prompt` shows its dialog.
    Trust {
        #[serde(default)]
        prompt: bool,
    },
    /// Whether macOS Secure Input is on: some app takes keystrokes in secret (a password being typed). No picture of
    /// the screen is taken while it is. Always false on Windows, which has nothing like it.
    SecureInput,
    /// Whether the OS lets Jester see key presses (macOS Input Monitoring), for Esc twice to stop a task;
    /// `prompt` puts up macOS's own question. Windows needs no permission for it.
    ListenAccess {
        #[serde(default)]
        prompt: bool,
    },
    /// How keyboard events are posted (macOS): tap "hid"|"session",
    /// source "hid"|"combined"|"private"|"none", delay between events.
    Configure {
        key_tap: Option<String>,
        key_source: Option<String>,
        key_delay_ms: Option<u64>,
    },
    Cursor,
    Move {
        x: f64,
        y: f64,
    },
    Click {
        x: Option<f64>,
        y: Option<f64>,
        #[serde(default)]
        button: Button,
        #[serde(default = "one")]
        count: u32,
        /// Keys held through the click ("cmd", "shift"): ⌘-click adds an item to what's selected.
        #[serde(default)]
        modifiers: Vec<String>,
    },
    /// Press or release without the other half, for drags, and for the second
    /// click of a pair whose first has already landed (`count` 2).
    Button {
        x: Option<f64>,
        y: Option<f64>,
        #[serde(default)]
        button: Button,
        down: bool,
        #[serde(default = "one")]
        count: u32,
    },
    /// Positive `dy` scrolls up (content moves down), as a wheel turned away from you.
    Scroll {
        x: Option<f64>,
        y: Option<f64>,
        #[serde(default)]
        dx: f64,
        #[serde(default)]
        dy: f64,
        #[serde(default)]
        unit: ScrollUnit,
    },
    Key {
        key: String,
        #[serde(default)]
        modifiers: Vec<String>,
        #[serde(default)]
        action: KeyAction,
    },
    Text {
        text: String,
    },
    Media {
        key: MediaKey,
    },
    /// What the accessibility tree has at a point, and the nearest ancestor that
    /// can be pressed. `wait: false` never waits for a Chromium app's tree to be
    /// built (the cursor's aim-assist can't afford to); the default waits.
    ElementAt {
        x: f64,
        y: f64,
        #[serde(default = "yes")]
        wait: bool,
        /// Include how the answer was found (`trace`), for diagnosing aim-assist.
        #[serde(default)]
        debug: bool,
    },
    /// The app and window in front.
    Frontmost,
    /// Have an app build its accessibility tree ahead of the first query
    /// (Chromium and Electron apps take about two seconds).
    Wake {
        pid: i32,
    },
    /// The running apps the Dock (or the taskbar) shows.
    Apps,
    /// The front window's controls (or `pid`'s), numbered for `act`: what the
    /// assistant sees. At most `limit` are listed.
    Snapshot {
        pid: Option<i32>,
        /// Look past this app's windows (Jester's own: its Settings in front isn't the screen meant).
        exclude: Option<i32>,
        #[serde(default = "snapshot_limit")]
        limit: usize,
        /// Include every element looked at (`visited`: depth, role, children), for diagnosing.
        #[serde(default)]
        debug: bool,
        /// Read what the menu-bar icon last pressed (`MenuBar`) opened, instead of a window.
        #[serde(default)]
        panel: bool,
        /// Only look: the read isn't numbered for `act` (`snapshot` is null), so the last numbered read stays the
        /// one acted on. For a picture's secret fields, read again with a higher `limit` (up to 3000).
        #[serde(default)]
        peek: bool,
        /// Read the desktop's icons (Finder's) instead of a window: what's on the desktop, wherever windows lie
        /// over it. Read so by itself too when no ordinary window is on screen, or Finder is active with none.
        #[serde(default)]
        desktop: bool,
        /// Say what else is there besides the controls, in a list of its own (`landmarks`): regions, headings and their
        /// levels, pictures by their descriptions, tables, progress, what a link leads to, and each control's state.
        /// `elements` is the same with and without. macOS only (`landmarks` in hello's features).
        #[serde(default)]
        landmarks: bool,
        /// How long the landmarks may take, in ms (landmarks.rs LANDMARKS_MS); past it the reply says `partial`.
        // Read on macOS alone: Windows refuses the landmarks themselves, as it does every app's windows below.
        #[cfg_attr(windows, allow(dead_code))]
        #[serde(default)]
        budget: Option<u64>,
    },
    /// Every ordinary window of every running app, or of `pid`, but `exclude`'s: whose it is, its title, which screen
    /// it's on, and whether it's in front, showing, covered, minimized, full screen, on another Space or hidden.
    /// macOS only (`windows` in hello's features).
    #[cfg_attr(windows, allow(dead_code))]
    Windows {
        #[serde(default)]
        pid: Option<i32>,
        #[serde(default)]
        exclude: Vec<i32>,
    },
    /// Several elements of snapshot `snapshot` selected together, as ⌘-clicking each would: the desktop's
    /// icons, a folder's files. All must be in one container; the selection is set through accessibility
    /// and read back. Nothing is opened, moved or deleted.
    SelectMany {
        snapshot: u64,
        elements: Vec<usize>,
    },
    /// Do something to `element` of snapshot `snapshot`: press, focus, read,
    /// setValue and appendValue (with `value`), showMenu, scrollTo,
    /// increment, decrement; scrollPage and scrollEnd (`value`: up, down,
    /// left or right), which without an `element` scroll the window's main
    /// area. Password fields are never focused, read or filled. (`element`,
    /// not `id`: `id` is the request's.)
    ///
    /// After agent-desktop (github.com/vercel-labs/agent-desktop): an
    /// element that has left the screen is refused (GONE) rather than acted
    /// on where it used to be; `press` tries each accessibility way of
    /// clicking in turn, and says which worked (`via`); and `point` answers
    /// where a real click would land on the element — its frame read live,
    /// scrolled into view, still, and hit-tested — or what covers it.
    ///
    /// After Atticus (github.com/SaarthurR/atticus-mac): `insertAfter` puts
    /// `value` into a field right after the words `after`, which must be in
    /// it exactly once, and reads the field back; `caretAfter` only puts the
    /// caret there, for a field that takes typed keys alone (a web page's).
    Act {
        snapshot: u64,
        element: Option<usize>,
        action: String,
        /// Text, or for a slider or a stepper's setValue a number or a percent of its range: 7, "7" or "10%".
        #[serde(default, deserialize_with = "text_or_number")]
        value: Option<String>,
        after: Option<String>,
    },
    /// An app's menu-bar command by its titles, ["File", "New Note"], matched
    /// forgivingly ("new note" finds "New Note") unless `exact`. `press:
    /// false` only finds it: its real titles, and whether it can be chosen
    /// now; a level it can't read without opening comes back as asked, with
    /// `partial`. Pressing what was judged takes `exact`, so the command
    /// chosen is the one the titles name, word for word.
    Menu {
        pid: i32,
        path: Vec<String>,
        #[serde(default)]
        press: bool,
        #[serde(default)]
        exact: bool,
    },
    /// The menu command a keyboard shortcut stands for in an app (⌘S is
    /// File › Save), by the key and modifiers its item shows: found, it is
    /// what the shortcut would do, by name. `press` chooses it through
    /// accessibility, which reaches an app that isn't in front; `web` says the
    /// app's keyboard focus is in a web page, which may take the keys itself.
    Shortcut {
        pid: i32,
        key: String,
        #[serde(default)]
        modifiers: Vec<String>,
        #[serde(default)]
        press: bool,
    },
    /// The icons at the right of the menu bar (Wi-Fi, Battery, Control Center,
    /// apps' own), by name. `press` opens one, matched forgivingly unless
    /// `exact`; what it opened is then what `Snapshot` reads with `panel`.
    MenuBar {
        press: Option<String>,
        #[serde(default)]
        exact: bool,
        /// Leave out this app's icon (Jester's own).
        exclude: Option<i32>,
    },
    /// What the screen looks like round a point, small and grey (64 × 40, a
    /// byte a pixel, as hex): taken before a click and after, the two say
    /// whether anything there changed when nothing readable did. Windows of
    /// `exclude` (Jester's own, which lie over everything) are left out.
    /// `allowed: false` without Screen Recording; nothing is kept or sent on.
    Glance {
        x: f64,
        y: f64,
        exclude: Option<i32>,
        /// Look at this window alone (its number), whatever lies over it.
        window: Option<u32>,
    },
    /// A click in a window of an app that isn't in front, sent to the app
    /// itself: nothing comes forward and the pointer stays where it is. macOS only, and only where the window
    /// server's private way in is there; an error means nothing was sent.
    ClickBehind {
        pid: i32,
        x: f64,
        y: f64,
        #[serde(default)]
        button: Button,
        #[serde(default = "one")]
        count: u32,
        /// The window, by the window server's number, when it's known.
        window: Option<u32>,
    },
    /// A key to an app that isn't in front: to its own keyboard focus, in
    /// its front-most window, which must be `window` when that's given.
    /// Never a ⌘ shortcut, nor into a password field; with the focus
    /// unknown, only a key that puts nothing in, unless `sure`.
    KeyBehind {
        pid: i32,
        key: String,
        #[serde(default)]
        modifiers: Vec<String>,
        #[serde(default = "one")]
        times: u32,
        window: Option<u32>,
        /// The caller put the focus where it wants it a moment ago.
        #[serde(default)]
        sure: bool,
    },
    /// Text to an app that isn't in front: into its own keyboard focus,
    /// which the caller has just put where it wants it.
    TextBehind {
        pid: i32,
        text: String,
        window: Option<u32>,
    },
    /// An app's window: where it is, and whether it's minimized or full screen.
    /// `title`: words from its title, for one of an app's several windows
    /// (title_fits); else the one the user sees.
    Window {
        pid: i32,
        #[serde(default)]
        title: Option<String>,
    },
    /// Move and size an app's window, bringing it out of the Dock (or the
    /// taskbar) and out of full screen first. `maximize` then maximizes it
    /// (Windows; on macOS the frame given already fills the screen);
    /// `fullscreen` makes it full screen (macOS) or maximized (Windows).
    PlaceWindow {
        pid: i32,
        x: f64,
        y: f64,
        w: f64,
        h: f64,
        #[serde(default)]
        maximize: bool,
        #[serde(default)]
        fullscreen: bool,
        /// Words from the title of the window meant, as for Window.
        #[serde(default)]
        title: Option<String>,
        /// Brought in front of the windows over it too (macOS). Without it, a
        /// window that's behind another of its app's is moved there, behind.
        #[serde(default)]
        raise: bool,
    },
    /// What has the keyboard focus.
    Focused,
    /// Ask an app to quit, as its own Quit command would: unsaved work gets
    /// its usual prompt.
    QuitApp {
        pid: i32,
    },
    /// The window under a point: where it is, brought to the front, and from
    /// now on the one `MoveWindow` moves.
    WindowAt {
        x: f64,
        y: f64,
    },
    // ---- desktopAt (the arranger's hit test): begin ----
    /// Whether a point is the desktop itself, as a mouse there would reach it: Finder's desktop (no window, no
    /// Dock, no widget, no menu over it), and the desktop icon there if any (`icon`, by its name). Read only.
    // Read on macOS alone: Windows answers that its desktop's icons can't be moved yet.
    #[cfg_attr(windows, allow(dead_code))]
    DesktopAt {
        x: f64,
        y: f64,
    },
    // ---- desktopAt: end ----
    /// The window `WindowAt` found, to here. Quick enough to follow a hand.
    MoveWindow {
        x: f64,
        y: f64,
    },
    /// Hide an app (macOS) or minimize its windows (Windows).
    HideApp {
        pid: i32,
    },
    // ---- minimizeWindows: begin (the voice's "minimize all my windows"; see minimize_verdict below) ----
    /// Put windows in the Dock (macOS) or on the taskbar (Windows), as their
    /// minimize buttons would: those of the app `pid`, or with `all` those of
    /// every app in the Dock but the ones in `exclude`. Sheets, panels and
    /// windows already minimized are passed over; a window that stays says why.
    MinimizeWindows {
        pid: Option<i32>,
        #[serde(default)]
        all: bool,
        #[serde(default)]
        exclude: Vec<i32>,
    },
    // ---- minimizeWindows: end ----
    /// Bring a running app's window to the front. On macOS `open -a` is asked
    /// first, and this when that hasn't brought it (mac.rs activate_app).
    ActivateApp {
        pid: i32,
    },
    Quit,
}

impl Command {
    /// Accessibility queries can block on an app that has stopped responding,
    /// so they run on their own thread and never hold up the cursor.
    pub fn is_query(&self) -> bool {
        matches!(
            self,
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
        )
    }
}

// ---- minimizeWindows: begin ----
/// What becomes of one window when windows are put in the Dock.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum MinimizeVerdict {
    /// Minimized, as its button would.
    Minimize,
    /// Passed over without a word: already in the Dock, or no window of its
    /// own (a sheet goes with its window; a panel, a dialog, a palette).
    Pass,
    /// Left on screen, for this reason, in plain words.
    Stays(&'static str),
}

/// One window's fate: `standard` is a document window (macOS
/// AXStandardWindow; Windows: an Alt-Tab window), `minimizable` has a minimize
/// button that works.
pub fn minimize_verdict(standard: bool, minimized: bool, fullscreen: bool, minimizable: bool) -> MinimizeVerdict {
    if minimized || !standard {
        MinimizeVerdict::Pass
    } else if fullscreen {
        MinimizeVerdict::Stays("it’s full screen")
    } else if !minimizable {
        MinimizeVerdict::Stays("it has no minimize button")
    } else {
        MinimizeVerdict::Minimize
    }
}

/// Whose windows MinimizeWindows works on, from the apps running as (pid,
/// in the Dock, hidden): `pid`'s alone, or with `all` every app in the Dock
/// that isn't hidden or in `exclude`. Neither: an error.
pub fn minimize_targets(running: &[(i32, bool, bool)], pid: Option<i32>, all: bool, exclude: &[i32]) -> Result<Vec<i32>, String> {
    match (pid, all) {
        (Some(pid), false) => Ok(vec![pid]),
        (_, true) => Ok(running
            .iter()
            .filter(|(pid, regular, hidden)| *regular && !*hidden && !exclude.contains(pid))
            .map(|(pid, _, _)| *pid)
            .collect()),
        (None, false) => Err("say whose windows: an app's pid, or all".into()),
    }
}

#[cfg(test)]
mod minimize_tests {
    use super::*;

    #[test]
    fn only_document_windows_on_screen_are_minimized() {
        assert_eq!(minimize_verdict(true, false, false, true), MinimizeVerdict::Minimize);
        assert_eq!(minimize_verdict(true, true, false, true), MinimizeVerdict::Pass, "already in the Dock");
        assert_eq!(minimize_verdict(false, false, false, true), MinimizeVerdict::Pass, "a panel or a dialog");
        assert_eq!(minimize_verdict(true, false, true, true), MinimizeVerdict::Stays("it’s full screen"));
        assert_eq!(minimize_verdict(true, false, false, false), MinimizeVerdict::Stays("it has no minimize button"));
    }

    #[test]
    fn all_is_every_app_in_the_dock_on_screen_but_those_left_out() {
        let running = [(1, true, false), (2, true, true), (3, false, false), (4, true, false), (5, true, false)];
        assert_eq!(minimize_targets(&running, None, true, &[5]).unwrap(), vec![1, 4]);
        assert_eq!(minimize_targets(&running, Some(2), false, &[]).unwrap(), vec![2], "one app's, hidden or not");
        assert_eq!(minimize_targets(&running, Some(9), true, &[]).unwrap(), vec![1, 4, 5], "all wins over a pid");
        assert!(minimize_targets(&running, None, false, &[]).is_err());
    }

    #[test]
    fn the_command_reads_from_the_wire() {
        let command: Command = serde_json::from_str(r#"{"cmd":"minimizeWindows","all":true,"exclude":[7,8]}"#).unwrap();
        assert!(command.is_query());
        assert!(matches!(command, Command::MinimizeWindows { pid: None, all: true, ref exclude } if exclude == &vec![7, 8]));
        let one: Command = serde_json::from_str(r#"{"cmd":"minimizeWindows","pid":42}"#).unwrap();
        assert!(matches!(one, Command::MinimizeWindows { pid: Some(42), all: false, .. }));
    }
}
// ---- minimizeWindows: end ----

/// A title as titles are compared: case, ellipses, dashes and spacing don't
/// count ("Save As…" is "save as", and macOS's "Wi‑Fi" is "wi-fi").
pub fn normalized(text: &str) -> String {
    let text: String = text
        .to_lowercase()
        .replace('…', " ")
        .replace("...", " ")
        .chars()
        .map(|c| if matches!(c, '\u{2010}'..='\u{2015}' | '\u{2212}') { '-' } else { c })
        .collect();
    text.split_whitespace().collect::<Vec<_>>().join(" ").trim_end_matches(':').trim_end().to_string()
}

fn words(text: &str) -> Vec<&str> {
    text.split(|c: char| !c.is_alphanumeric()).filter(|word| !word.is_empty()).collect()
}

/// How well a title fits the words asked for: 4 the same, 3 it starts with
/// them, 2 it holds them as whole words, 1 somewhere inside, 0 not at all.
pub fn rank(title: &str, wanted: &str) -> u8 {
    let (title, wanted) = (normalized(title), normalized(wanted));
    if title.is_empty() || wanted.is_empty() {
        return 0;
    }
    if title == wanted {
        return 4;
    }
    if title.starts_with(&wanted) {
        return 3;
    }
    let (have, want) = (words(&title), words(&wanted));
    if !want.is_empty() && have.windows(want.len()).any(|run| run == want.as_slice()) {
        return 2;
    }
    u8::from(title.contains(&wanted))
}

/// The best of `titles` for `wanted` — never a mere fragment of a word — and
/// the first of equals, as a menu lists them.
pub fn best_match(titles: &[String], wanted: &str) -> Option<usize> {
    let mut best: Option<(u8, usize)> = None;
    for (i, title) in titles.iter().enumerate() {
        let score = rank(title, wanted);
        if score >= 2 && best.is_none_or(|(top, _)| score > top) {
            best = Some((score, i));
        }
    }
    best.map(|(_, i)| i)
}

/// The title meant: the best match, or with `exact` only the same title.
pub fn title_match(titles: &[String], wanted: &str, exact: bool) -> Option<usize> {
    if exact {
        titles.iter().position(|title| rank(title, wanted) == 4)
    } else {
        best_match(titles, wanted)
    }
}

/// Text as typed text is compared: case and spacing don't count.
pub fn squashed(text: &str) -> String {
    text.split_whitespace().collect::<Vec<_>>().join(" ").to_lowercase()
}

/// The last `chars` characters of some text.
pub fn tail(text: &str, chars: usize) -> String {
    let count = text.chars().count();
    text.chars().skip(count.saturating_sub(chars)).collect()
}

/// A field's text, read back: its start and end, how long it is, and (asked
/// about some) whether it holds those words anywhere — a check that
/// can't miss words typed past the start, however long the field.
pub fn read_reply(full: &str, expected: Option<&str>) -> Value {
    let mut reply = serde_json::json!({ "value": full.chars().take(2000).collect::<String>(), "tail": tail(full, 2000), "length": full.chars().count() });
    if let Some(expected) = expected {
        reply["contains"] = Value::Bool(squashed(full).contains(&squashed(expected)));
    }
    reply
}

/// What there is instead, for a message: the first dozen titles.
pub fn listing(titles: &[String]) -> String {
    let shown: Vec<&str> = titles.iter().map(|title| title.trim()).filter(|title| !title.is_empty()).collect();
    let mut text = shown.iter().take(12).copied().collect::<Vec<_>>().join(", ");
    if shown.len() > 12 {
        text.push_str(&format!(" and {} more", shown.len() - 12));
    }
    if text.is_empty() {
        "nothing".into()
    } else {
        text
    }
}

/// A menu path in words: File › New Note.
pub fn menu_words(path: &[String]) -> String {
    path.join(" › ")
}

/// A scroll direction; the value moves up (true) or down along its bar.
pub fn scroll_direction(value: Option<&str>) -> Result<(bool, bool), String> {
    match value {
        Some("up") => Ok((false, false)),
        Some("down") => Ok((false, true)),
        Some("left") => Ok((true, false)),
        Some("right") => Ok((true, true)),
        _ => Err("scroll up, down, left or right".into()),
    }
}

/// The character a menu item shows for a key, as accessibility gives it
/// (AXMenuItemCmdChar): a letter, a digit or a mark. None for the keys menus
/// show as a glyph (Return, the arrows, Delete), which are never matched.
// macOS only: Windows has no menu bar to ask what a shortcut stands for.
#[cfg_attr(windows, allow(dead_code))]
pub fn shortcut_char(key: &str) -> Option<String> {
    let key = canonical_key(key);
    let named = match key.as_str() {
        "comma" => ",",
        "period" => ".",
        "slash" => "/",
        "minus" => "-",
        "equal" => "=",
        "semicolon" => ";",
        "quote" => "'",
        "grave" => "`",
        "leftbracket" => "[",
        "rightbracket" => "]",
        "backslash" => "\\",
        other if other.chars().count() == 1 && other.chars().all(|c| c.is_ascii_alphanumeric()) => other,
        _ => return None,
    };
    Some(named.to_uppercase())
}

/// Whether a menu item's shortcut is this one. Its modifiers are bits
/// (AXMenuItemCmdModifiers): 1 Shift, 2 Option, 4 Control, and 8 for "no
/// Command", which every other item is taken to have.
#[cfg_attr(windows, allow(dead_code))]
pub fn shortcut_matches(item_char: &str, item_modifiers: i64, wanted_char: &str, wanted: &[Modifier]) -> bool {
    let has = |modifier: Modifier| wanted.contains(&modifier);
    !item_char.is_empty()
        && item_char.to_uppercase() == wanted_char.to_uppercase()
        && (item_modifiers & 8 == 0) == has(Modifier::Meta)
        && (item_modifiers & 1 != 0) == has(Modifier::Shift)
        && (item_modifiers & 2 != 0) == has(Modifier::Alt)
        && (item_modifiers & 4 != 0) == has(Modifier::Control)
        && !has(Modifier::Fn)
}

/// Where text goes to follow `anchor` in a field's value: the place just
/// past it, counted in UTF-16 units as accessibility counts a caret. The
/// words must be there exactly once — as written, or failing that whatever
/// their capitals: twice, and which was meant is anyone's guess.
#[cfg_attr(windows, allow(dead_code))]
pub fn place_after(value: &str, anchor: &str) -> Result<usize, String> {
    if anchor.is_empty() {
        return Err("give the words the text goes after".into());
    }
    let ends = |text: &str, wanted: &str| -> Vec<usize> { text.match_indices(wanted).map(|(at, found)| at + found.len()).collect() };
    let mut found = ends(value, anchor);
    if found.is_empty() {
        // Lowercased, a few letters change length: only when the value keeps its own is a place in one a place in the other.
        let (low_value, low_anchor) = (value.to_lowercase(), anchor.to_lowercase());
        if low_value.len() == value.len() {
            found = ends(&low_value, &low_anchor).into_iter().filter(|&end| value.is_char_boundary(end)).collect();
        }
    }
    match found.as_slice() {
        [] => Err(format!("the field doesn't hold “{anchor}”: read it again")),
        [end] => Ok(value[..*end].encode_utf16().count()),
        many => Err(format!("the field holds “{anchor}” {} times: give more of the words before the place", many.len())),
    }
}

/// A field's value with `text` put in at a UTF-16 place.
#[cfg_attr(windows, allow(dead_code))]
pub fn inserted(value: &str, at: usize, text: &str) -> String {
    let units: Vec<u16> = value.encode_utf16().collect();
    let at = at.min(units.len());
    format!("{}{}{}", String::from_utf16_lossy(&units[..at]), text, String::from_utf16_lossy(&units[at..]))
}

/// The key a character has on a US keyboard, by the driver's name for it,
/// and whether Shift is held: how text is typed key by key. None for a
/// character with no key of its own there (é, 😀, a line break's are sent as
/// Return by the caller).
#[cfg_attr(windows, allow(dead_code))]
pub fn us_key(c: char) -> Option<(&'static str, bool)> {
    const LETTERS: [&str; 26] = ["a", "b", "c", "d", "e", "f", "g", "h", "i", "j", "k", "l", "m", "n", "o", "p", "q", "r", "s", "t", "u", "v", "w", "x", "y", "z"];
    const DIGITS: [&str; 10] = ["0", "1", "2", "3", "4", "5", "6", "7", "8", "9"];
    Some(match c {
        'a'..='z' => (LETTERS[(c as u8 - b'a') as usize], false),
        'A'..='Z' => (LETTERS[(c as u8 - b'A') as usize], true),
        '0'..='9' => (DIGITS[(c as u8 - b'0') as usize], false),
        ' ' => ("space", false),
        '\n' => ("enter", false),
        '-' => ("minus", false),
        '=' => ("equal", false),
        '[' => ("leftbracket", false),
        ']' => ("rightbracket", false),
        '\\' => ("backslash", false),
        ';' => ("semicolon", false),
        '\'' => ("quote", false),
        ',' => ("comma", false),
        '.' => ("period", false),
        '/' => ("slash", false),
        '`' => ("grave", false),
        '!' => ("1", true),
        '@' => ("2", true),
        '#' => ("3", true),
        '$' => ("4", true),
        '%' => ("5", true),
        '^' => ("6", true),
        '&' => ("7", true),
        '*' => ("8", true),
        '(' => ("9", true),
        ')' => ("0", true),
        '_' => ("minus", true),
        '+' => ("equal", true),
        '{' => ("leftbracket", true),
        '}' => ("rightbracket", true),
        '|' => ("backslash", true),
        ':' => ("semicolon", true),
        '"' => ("quote", true),
        '<' => ("comma", true),
        '>' => ("period", true),
        '?' => ("slash", true),
        '~' => ("grave", true),
        _ => return None,
    })
}

/// Bytes as hex, two characters each.
#[cfg_attr(windows, allow(dead_code))]
pub fn hex(bytes: &[u8]) -> String {
    const DIGITS: &[u8; 16] = b"0123456789abcdef";
    let mut text = String::with_capacity(bytes.len() * 2);
    for byte in bytes {
        text.push(DIGITS[(byte >> 4) as usize] as char);
        text.push(DIGITS[(byte & 15) as usize] as char);
    }
    text
}

/// A fingerprint's size: the screen 64 points by 40 round a point, a grey byte a point.
#[cfg_attr(windows, allow(dead_code))]
pub const GLANCE: (usize, usize) = (64, 40);

/// What `act` says of an element that has left the screen since it was
/// read: its row deleted, its sheet closed. Where it was drawn something else
/// may be now, so it is never clicked there.
pub const GONE: &str = "it's gone from the screen since it was read; read it again";

/// A frame: (x, y, w, h).
pub type Frame = (f64, f64, f64, f64);

/// What a hit test at a point found: the element meant (or something inside
/// it), something else on top of it (described), or no clear answer.
#[derive(Debug, Clone, PartialEq)]
pub enum Hit {
    Reaches,
    Covered(String),
    Unknown,
}

/// Where a click on a frame may land, tried in turn: its middle, then the
/// middles of its four quarters, so a control half under a toolbar or a
/// banner can still be reached (agent-desktop's five-point sweep).
pub fn candidate_points((x, y, w, h): Frame) -> [(f64, f64); 5] {
    let at = |fx: f64, fy: f64| (x + w * fx, y + h * fy);
    [at(0.5, 0.5), at(0.25, 0.25), at(0.75, 0.25), at(0.25, 0.75), at(0.75, 0.75)]
}

/// The first point whose hit test reaches the element. With none, what
/// covers it — unless some answer was unclear, when the middle is given
/// unchecked: a test that can't tell never stops a click (the step's effect
/// is read back afterwards); only something plainly on top does.
pub fn click_point(frame: Frame, mut hit: impl FnMut(f64, f64) -> Hit) -> Value {
    let points = candidate_points(frame);
    let mut covered = None;
    let mut unclear = false;
    for (x, y) in points {
        match hit(x, y) {
            Hit::Reaches => return serde_json::json!({ "x": x, "y": y, "checked": true }),
            Hit::Covered(what) => {
                covered.get_or_insert(what);
            }
            Hit::Unknown => unclear = true,
        }
    }
    match covered {
        Some(what) if !unclear => serde_json::json!({ "covered": what }),
        _ => serde_json::json!({ "x": points[0].0, "y": points[0].1, "checked": false }),
    }
}

/// Whether two reads of a frame are the same, to half a point.
pub fn same_frame(a: Frame, b: Frame) -> bool {
    [(a.0, b.0), (a.1, b.1), (a.2, b.2), (a.3, b.3)].iter().all(|(a, b)| (a - b).abs() <= 0.5)
}

/// Between reads of a moving frame, and how many reads at most.
pub const SETTLE_GAP_MS: u64 = 17;
pub const SETTLE_READS: usize = 12;

/// An element's frame once it has stopped moving (a sheet sliding in, a
/// list still laying out): three reads alike in a row, or the last read
/// once SETTLE_READS have been made. None when it has no frame at all.
pub fn settled_frame(mut read: impl FnMut() -> Option<Frame>, mut pause: impl FnMut()) -> Option<Frame> {
    let mut last: Option<Frame> = None;
    let mut alike = 0;
    for n in 0..SETTLE_READS {
        if n > 0 {
            pause();
        }
        let now = read();
        alike = match (last, now) {
            (Some(before), Some(now)) if same_frame(before, now) => alike + 1,
            (_, Some(_)) => 1,
            (_, None) => 0,
        };
        last = now;
        if alike >= 3 {
            break;
        }
    }
    last
}

/// Whether a point is inside a frame.
/// Whether a window's title holds every word asked for, in any case, and
/// wherever: "jester" fits "jester-extension". How one of an app's several
/// windows (VS Code has one per folder) is told from the others. Quotes and
/// other marks round a word don't count; no words at all fit nothing.
pub fn title_fits(title: &str, words: &str) -> bool {
    let title = title.to_lowercase();
    let mut words = words.split_whitespace().map(|word| word.trim_matches(|c: char| !c.is_alphanumeric()).to_lowercase()).filter(|word| !word.is_empty()).peekable();
    words.peek().is_some() && words.all(|word| title.contains(&word))
}

pub fn holds(frame: Frame, (x, y): (f64, f64)) -> bool {
    x >= frame.0 && y >= frame.1 && x <= frame.0 + frame.2 && y <= frame.1 + frame.3
}

/// Which child may be pressed for an element that can't be pressed itself
/// (a web list item wrapping its link): the only one of the first few that
/// can be, and only if it is the same thing under another role —
/// unnamed, or named as the element is. A row holding a Play and a Delete
/// button is never pressed through either: the user's OK, where one was
/// needed, was for the element's name, not a button inside it.
// Windows has no such step: UI Automation's patterns already sit on the item.
#[cfg_attr(windows, allow(dead_code))]
pub fn stand_in(label: Option<&str>, children: &[(bool, Option<String>)]) -> Option<usize> {
    let pressable: Vec<usize> = children.iter().enumerate().filter(|(_, (can, _))| *can).map(|(i, _)| i).collect();
    let [only] = pressable.as_slice() else { return None };
    let same = match (&children[*only].1, label) {
        (None, _) => true,
        (Some(name), Some(label)) => normalized(name) == normalized(label),
        (Some(name), None) => normalized(name).is_empty(),
    };
    same.then_some(*only)
}

/// Text as UTF-16 units, cut into pieces of at most `most` for the events that carry typed text (macOS takes 20
/// units an event), and never between the two halves of one character: an emoji, like any character outside the
/// basic plane, is two units, and a half sent in an event of its own is no character at all. Until 2026-12-11 the
/// cut fell wherever the twentieth unit did: text with an emoji there didn't land, and typed again was cut the same.
#[cfg_attr(windows, allow(dead_code))]
pub fn utf16_chunks(units: &[u16], most: usize) -> Vec<&[u16]> {
    let most = most.max(2);
    let mut chunks = Vec::new();
    let mut start = 0;
    while start < units.len() {
        let mut end = (start + most).min(units.len());
        // It would end on a first half whose other half is still to come: that character goes with the next piece.
        if end < units.len() && (0xD800..=0xDBFF).contains(&units[end - 1]) {
            end -= 1;
        }
        chunks.push(&units[start..end]);
        start = end;
    }
    chunks
}

/// The most elements one SelectMany takes.
pub const SELECT_MOST: usize = 200;

/// The elements a SelectMany names: 1 to SELECT_MOST, each once, in the order given.
pub fn selection_ids(ids: &[usize]) -> Result<Vec<usize>, String> {
    let mut seen = Vec::new();
    for &id in ids {
        if !seen.contains(&id) {
            seen.push(id);
        }
    }
    if seen.is_empty() || seen.len() > SELECT_MOST {
        return Err(format!("select takes 1 to {SELECT_MOST} items"));
    }
    Ok(seen)
}

/// Whether elements are all in one container (each by its parent's identity, None when it has none): only
/// then can they be selected together, as a ⌘-click adds to one list's selection and no other's.
#[cfg_attr(windows, allow(dead_code))]
pub fn one_parent(parents: &[Option<u64>]) -> Result<u64, String> {
    let first = parents.first().copied().flatten().ok_or("the first of them isn't in anything that selects")?;
    if parents.iter().all(|parent| *parent == Some(first)) {
        Ok(first)
    } else {
        Err("they aren't all in one place (one list, one folder or the desktop), so they can't be selected together: select them a place at a time".into())
    }
}

/// Where a frame's middle is on a screen, in thirds, across then down: "right top", "middle", "left bottom".
/// Words the model can match "on the right side" with, where a desktop's icons have no order to go by.
#[cfg_attr(windows, allow(dead_code))]
pub fn place_in((x, y, w, h): Frame, (sx, sy, sw, sh): Frame) -> &'static str {
    let third = |at: f64, start: f64, size: f64| {
        if size <= 0.0 {
            return 1;
        }
        let part = (at - start) / size;
        if part < 1.0 / 3.0 {
            0
        } else if part < 2.0 / 3.0 {
            1
        } else {
            2
        }
    };
    const PLACES: [[&str; 3]; 3] = [["left top", "left middle", "left bottom"], ["middle top", "middle", "middle bottom"], ["right top", "right middle", "right bottom"]];
    PLACES[third(x + w / 2.0, sx, sw)][third(y + h / 2.0, sy, sh)]
}

// ---- desktop's visible frame (the arranger): begin ----
/// The least a menu bar is taken to take, when none is listed (hidden until the pointer reaches the top).
const MENU_BAR_LEAST: f64 = 24.0;

/// The part of a screen icons can be put in, as NSScreen's visibleFrame is, in top-left points: the screen less the
/// menu bar (`menu_bottom`, where the menu bar ends, when one is listed) and less the Dock (`dock`, its frame), on
/// whichever edge it is on. A Dock wider than tall is at the bottom; taller than wide, on the side nearer its middle.
/// Measured on the user's Mac, 2026-12-17: screen 1512 × 982, menu bar to 33, Dock list 30,921 1452 × 51; NSScreen
/// said 34 to 924 (its own Dock edge, a little under the list's).
#[cfg_attr(windows, allow(dead_code))]
pub fn visible_frame((sx, sy, sw, sh): Frame, menu_bottom: Option<f64>, dock: Option<Frame>) -> Frame {
    let (mut left, mut top, mut right, mut bottom) = (sx, sy, sx + sw, sy + sh);
    top = top.max(menu_bottom.unwrap_or(sy + MENU_BAR_LEAST)).min(bottom);
    if let Some((dx, dy, dw, dh)) = dock.filter(|&(dx, dy, dw, dh)| dw > 0.0 && dh > 0.0 && dx < right && dx + dw > left && dy < bottom && dy + dh > top) {
        if dw >= dh {
            bottom = bottom.min(dy).max(top);
        } else if dx + dw / 2.0 < sx + sw / 2.0 {
            left = left.max(dx + dw).min(right);
        } else {
            right = right.min(dx).max(left);
        }
    }
    (left, top, right - left, bottom - top)
}
/// NSScreen's visibleFrame for the main screen, from AppKit's bottom-left origin (y up, from the main screen's
/// bottom) to the driver's top-left points (y down, from its top): `frame` is that screen's whole frame, which
/// starts at (0, 0) in both. None for a frame that makes no sense. Measured on the user's Mac, 2026-12-17: frame
/// (0, 0, 1512, 982), visibleFrame (0, 59, 1512, 889) is (0, 34, 1512, 889): under the menu bar, over the Dock.
#[cfg_attr(windows, allow(dead_code))]
pub fn appkit_visible((_, fy, fw, fh): Frame, (vx, vy, vw, vh): Frame) -> Option<Frame> {
    if !(fw > 0.0 && fh > 0.0 && vw > 0.0 && vh > 0.0) {
        return None;
    }
    let top = fy + fh - (vy + vh);
    Some((vx, top, vw, vh))
}
// ---- desktop's visible frame: end ----

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn appkit_s_visible_frame_is_turned_top_left() {
        // The user's Mac: menu bar 34 high, the Dock 59 from the bottom.
        assert_eq!(appkit_visible((0.0, 0.0, 1512.0, 982.0), (0.0, 59.0, 1512.0, 889.0)), Some((0.0, 34.0, 1512.0, 889.0)));
        // The Dock on the left: the visible part starts past it.
        assert_eq!(appkit_visible((0.0, 0.0, 1512.0, 982.0), (60.0, 0.0, 1452.0, 948.0)), Some((60.0, 34.0, 1452.0, 948.0)));
        assert_eq!(appkit_visible((0.0, 0.0, 0.0, 0.0), (0.0, 0.0, 10.0, 10.0)), None);
    }

    #[test]
    fn the_visible_frame_leaves_out_the_menu_bar_and_the_dock() {
        let screen = (0.0, 0.0, 1512.0, 982.0);
        assert_eq!(visible_frame(screen, Some(33.0), Some((30.0, 921.0, 1452.0, 51.0))), (0.0, 33.0, 1512.0, 888.0));
        // A Dock on the left, and on the right.
        assert_eq!(visible_frame(screen, Some(33.0), Some((0.0, 200.0, 60.0, 500.0))), (60.0, 33.0, 1452.0, 949.0));
        assert_eq!(visible_frame(screen, Some(33.0), Some((1452.0, 200.0, 60.0, 500.0))), (0.0, 33.0, 1452.0, 949.0));
        // Hidden (its list off the screen) or none: the whole height under the menu bar.
        assert_eq!(visible_frame(screen, Some(33.0), Some((30.0, 982.0, 1452.0, 51.0))), (0.0, 33.0, 1512.0, 949.0));
        assert_eq!(visible_frame(screen, None, None), (0.0, 24.0, 1512.0, 958.0));
        // A second screen to the left, with its own origin.
        assert_eq!(visible_frame((-1920.0, -67.0, 1920.0, 1080.0), Some(-42.0), None), (-1920.0, -42.0, 1920.0, 1055.0));
    }

    #[test]
    fn a_place_on_screen_is_its_third_across_then_down() {
        let screen = (0.0, 0.0, 1512.0, 982.0);
        // The user's desktop, 2026-12-17: icons at x 1414 and 1150 are both on the right; 14 is the left.
        assert_eq!(place_in((1414.0, 42.0, 64.0, 64.0), screen), "right top");
        assert_eq!(place_in((1414.0, 714.0, 64.0, 64.0), screen), "right bottom");
        assert_eq!(place_in((1150.0, 474.0, 64.0, 64.0), screen), "right middle");
        assert_eq!(place_in((14.0, 47.0, 168.0, 168.0), screen), "left top");
        assert_eq!(place_in((700.0, 450.0, 64.0, 64.0), screen), "middle");
        // A second screen to the left has its own thirds.
        assert_eq!(place_in((-200.0, 900.0, 64.0, 64.0), (-1920.0, -67.0, 1920.0, 1080.0)), "right bottom");
        assert_eq!(place_in((10.0, 10.0, 0.0, 0.0), (0.0, 0.0, 0.0, 0.0)), "middle", "no screen size: no side");
    }

    #[test]
    fn items_are_selected_together_only_from_one_place() {
        assert_eq!(one_parent(&[Some(7), Some(7), Some(7)]), Ok(7));
        assert!(one_parent(&[Some(7), Some(8)]).unwrap_err().contains("one place"));
        assert!(one_parent(&[Some(7), None]).is_err());
        assert!(one_parent(&[None]).is_err());
        assert!(one_parent(&[]).is_err());
        assert_eq!(selection_ids(&[3, 1, 3, 2]), Ok(vec![3, 1, 2]), "each once, in order");
        assert!(selection_ids(&[]).is_err());
        assert!(selection_ids(&(0..201).collect::<Vec<_>>()).is_err());
        assert_eq!(selection_ids(&(0..200).collect::<Vec<_>>()).map(|ids| ids.len()), Ok(200));
    }

    #[test]
    fn typed_text_is_never_cut_through_a_character() {
        // Nineteen letters, then an emoji: its first half is the twentieth unit, where a piece used to end.
        let text = format!("{}\u{1F600} and what comes after it", "a".repeat(19));
        let units: Vec<u16> = text.encode_utf16().collect();
        let chunks = utf16_chunks(&units, 20);
        assert_eq!(chunks[0].len(), 19, "the emoji goes whole into the next piece");
        for chunk in &chunks {
            assert!(chunk.len() <= 20 && !chunk.is_empty());
            assert!(String::from_utf16(chunk).is_ok(), "every piece is whole characters");
        }
        assert_eq!(chunks.concat(), units, "and nothing is lost or moved");
        // Text with no such character is cut as it always was.
        let plain: Vec<u16> = "x".repeat(45).encode_utf16().collect();
        assert_eq!(utf16_chunks(&plain, 20).iter().map(|chunk| chunk.len()).collect::<Vec<_>>(), vec![20, 20, 5]);
        // Emoji end to end: each is two units, so twenty fit a piece exactly, and none is split.
        let faces: Vec<u16> = "\u{1F600}".repeat(15).encode_utf16().collect();
        assert!(utf16_chunks(&faces, 20).iter().all(|chunk| String::from_utf16(chunk).is_ok()));
        assert!(utf16_chunks(&[], 20).is_empty());
    }

    #[test]
    fn a_window_is_told_by_words_from_its_title() {
        assert!(title_fits("jester-extension", "jester"));
        assert!(title_fits("jester-extension", "“Jester-Extension”"));
        assert!(title_fits("20261118120000_migration-071.sql — we-rewards-clone", "we-rewards clone"));
        assert!(!title_fits("jester.json — roku projector", "jester code"), "every word, not some");
        assert!(!title_fits("jester-extension", ""));
        assert!(!title_fits("jester-extension", " “” "));
    }

    #[test]
    fn a_click_lands_where_the_element_is_not_covered() {
        let frame = (100.0, 200.0, 80.0, 40.0);
        assert_eq!(candidate_points(frame)[0], (140.0, 220.0), "its middle first");
        assert_eq!(candidate_points(frame)[4], (160.0, 230.0));
        // A banner over its middle: the next point that reaches it.
        let mut asked = Vec::new();
        let point = click_point(frame, |x, y| {
            asked.push((x, y));
            if asked.len() == 1 { Hit::Covered("banner".into()) } else { Hit::Reaches }
        });
        assert_eq!(point, serde_json::json!({ "x": 120.0, "y": 210.0, "checked": true }));
        // Covered everywhere: not clicked, and what covers it is said.
        assert_eq!(click_point(frame, |_, _| Hit::Covered("the sheet “Save”".into())), serde_json::json!({ "covered": "the sheet “Save”" }));
        // An answer that can't tell never stops a click: the middle, unchecked.
        let mut n = 0;
        let unclear = click_point(frame, |_, _| {
            n += 1;
            if n == 2 { Hit::Unknown } else { Hit::Covered("dialog".into()) }
        });
        assert_eq!(unclear, serde_json::json!({ "x": 140.0, "y": 220.0, "checked": false }));
    }

    #[test]
    fn a_moving_frame_is_read_until_it_stops() {
        let reads = [(0.0, 0.0, 10.0, 10.0), (0.0, 40.0, 10.0, 10.0), (0.0, 80.0, 10.0, 10.0), (0.0, 80.2, 10.0, 10.0), (0.0, 80.0, 10.0, 10.0), (0.0, 999.0, 1.0, 1.0)];
        let mut at = 0;
        let mut pauses = 0;
        let frame = settled_frame(
            || {
                at += 1;
                Some(reads[at - 1])
            },
            || pauses += 1,
        );
        assert_eq!(frame, Some((0.0, 80.0, 10.0, 10.0)));
        assert_eq!((at, pauses), (5, 4), "three alike in a row ends it");
        assert_eq!(settled_frame(|| None, || ()), None);
        let mut moving = 0.0;
        let last = settled_frame(
            || {
                moving += 5.0;
                Some((moving, 0.0, 10.0, 10.0))
            },
            || (),
        );
        assert_eq!(last, Some((5.0 * SETTLE_READS as f64, 0.0, 10.0, 10.0)), "never still: the last read");
    }

    #[test]
    fn only_a_child_that_is_the_same_thing_stands_in() {
        let unnamed = |can: bool| (can, None::<String>);
        let named = |can: bool, name: &str| (can, Some(name.to_string()));
        assert_eq!(stand_in(Some("Downloads"), &[unnamed(false), unnamed(true)]), Some(1), "Finder's row and the cell that opens it");
        assert_eq!(stand_in(Some("Downloads"), &[named(true, "downloads")]), Some(0));
        assert_eq!(stand_in(Some("Meeting notes"), &[named(true, "Delete")]), None, "a button inside is not the row");
        assert_eq!(stand_in(None, &[named(true, "Delete")]), None);
        assert_eq!(stand_in(Some("Song"), &[named(true, "Play"), unnamed(true)]), None, "two to choose from: neither");
        assert_eq!(stand_in(Some("Song"), &[unnamed(false)]), None);
    }

    #[test]
    fn titles_match_forgivingly_but_never_on_a_fragment() {
        assert_eq!(normalized("Save As…"), "save as");
        assert_eq!(normalized("Wi\u{2011}Fi"), "wi-fi");
        assert_eq!(rank("New Note", "new note"), 4);
        assert_eq!(rank("New Note", "new"), 3);
        assert_eq!(rank("Move to Trash", "trash"), 2);
        assert_eq!(rank("Notes", "ote"), 1);
        assert_eq!(rank("Notes", "folder"), 0);
        let titles: Vec<String> = ["Notes", "File", "Edit", "New Note", "New Folder"].map(String::from).to_vec();
        assert_eq!(best_match(&titles, "new note"), Some(3));
        assert_eq!(best_match(&titles, "new"), Some(3), "the first of equals");
        assert_eq!(best_match(&titles, "ote"), None, "a fragment is no match");
        assert_eq!(listing(&titles), "Notes, File, Edit, New Note, New Folder");
        let many: Vec<String> = (1..=14).map(|n| format!("Item {n}")).collect();
        assert!(listing(&many).ends_with("and 2 more"));
    }

    #[test]
    fn an_exact_press_takes_only_the_same_title() {
        let titles: Vec<String> = ["Move to Trash", "Empty Trash", "Trash"].map(String::from).to_vec();
        assert_eq!(title_match(&titles, "trash", false), Some(2), "the exact one ranks first");
        assert_eq!(title_match(&titles, "empty", false), Some(1));
        assert_eq!(title_match(&titles, "empty", true), None, "a prefix is not the title judged");
        assert_eq!(title_match(&titles, "Empty Trash", true), Some(1));
    }

    #[test]
    fn a_read_back_finds_words_typed_past_the_start() {
        let long = format!("{}LGTM", "x ".repeat(3000));
        let reply = read_reply(&long, Some("lgtm"));
        assert_eq!(reply["contains"], true);
        assert_eq!(reply["value"].as_str().unwrap().chars().count(), 2000);
        assert!(reply["tail"].as_str().unwrap().ends_with("LGTM"));
        assert_eq!(read_reply("hello", None).get("contains"), None);
    }

    #[test]
    fn a_shortcut_is_its_menu_item_by_key_and_modifiers() {
        assert_eq!(shortcut_char("s").as_deref(), Some("S"));
        assert_eq!(shortcut_char(",").as_deref(), Some(","));
        assert_eq!(shortcut_char("comma").as_deref(), Some(","));
        assert_eq!(shortcut_char("enter"), None, "menus show Return as a glyph");
        assert_eq!(shortcut_char("left"), None);
        assert!(shortcut_matches("S", 0, "s", &[Modifier::Meta]), "⌘S");
        assert!(!shortcut_matches("S", 1, "s", &[Modifier::Meta]), "⇧⌘S is Save As, not Save");
        assert!(shortcut_matches("S", 1, "S", &[Modifier::Meta, Modifier::Shift]));
        assert!(shortcut_matches("v", 3, "V", &[Modifier::Shift, Modifier::Meta, Modifier::Alt]));
        assert!(!shortcut_matches("S", 8, "S", &[Modifier::Meta]), "an item without Command");
        assert!(!shortcut_matches("S", 0, "S", &[]), "a bare key is no menu shortcut");
        assert!(!shortcut_matches("", 0, "", &[Modifier::Meta]));
    }

    #[test]
    fn text_goes_after_words_that_are_there_once() {
        assert_eq!(place_after("milk, eggs", "milk"), Ok(4));
        assert_eq!(place_after("Milk, eggs", "milk"), Ok(4), "whatever its capitals, when that's the only one");
        assert_eq!(place_after("naïve 😀 café, then", "café"), Ok(13), "counted as a caret is: 😀 is two");
        assert!(place_after("milk, more milk", "milk").unwrap_err().contains("2 times"));
        assert!(place_after("eggs", "milk").unwrap_err().contains("doesn't hold"));
        assert!(place_after("eggs", "").is_err());
        assert_eq!(inserted("milk, eggs", 4, " (oat)"), "milk (oat), eggs");
        assert_eq!(inserted("😀 café", 7, "!"), "😀 café!");
        assert_eq!(inserted("ab", 99, "c"), "abc");
        assert_eq!(hex(&[0, 15, 16, 255]), "000f10ff");
    }

    #[test]
    fn a_character_is_its_key_on_a_us_keyboard_or_none() {
        assert_eq!(us_key('a'), Some(("a", false)));
        assert_eq!(us_key('Q'), Some(("q", true)));
        assert_eq!(us_key('7'), Some(("7", false)));
        assert_eq!(us_key('&'), Some(("7", true)));
        assert_eq!(us_key('?'), Some(("slash", true)));
        assert_eq!(us_key('\\'), Some(("backslash", false)));
        assert_eq!(us_key('\''), Some(("quote", false)));
        assert_eq!(us_key('\n'), Some(("enter", false)));
        assert_eq!(us_key('é'), None);
        assert_eq!(us_key('😀'), None);
        assert_eq!(us_key('\t'), None, "a tab moves to the next field");
        // Every one of them is a key the keyboard tables know by that name.
        for c in (32u8..127).map(char::from) {
            let (name, _) = us_key(c).unwrap_or_else(|| panic!("{c:?} has a key"));
            assert_eq!(canonical_key(name), name, "{c:?}");
        }
    }

    #[test]
    fn what_a_slider_is_set_to_may_be_a_number() {
        let value = |json: &str| match serde_json::from_str::<Command>(json) {
            Ok(Command::Act { value, .. }) => Ok(value),
            Ok(_) => panic!("not an act"),
            Err(err) => Err(err.to_string()),
        };
        let act = |rest: &str| format!(r#"{{"cmd":"act","snapshot":1,"element":2,"action":"setValue"{rest}}}"#);
        assert_eq!(value(&act(r#","value":"10%""#)), Ok(Some("10%".into())));
        assert_eq!(value(&act(r#","value":7"#)), Ok(Some("7".into())));
        assert_eq!(value(&act(r#","value":0.25"#)), Ok(Some("0.25".into())));
        assert_eq!(value(&act("")), Ok(None));
        assert_eq!(value(&act(r#","value":null"#)), Ok(None));
        assert!(value(&act(r#","value":[1]"#)).is_err());
    }

    #[test]
    fn landmarks_and_windows_read_from_the_wire() {
        let plain: Command = serde_json::from_str(r#"{"cmd":"snapshot"}"#).unwrap();
        assert!(matches!(plain, Command::Snapshot { landmarks: false, budget: None, limit: 300, .. }), "never unasked");
        let with: Command = serde_json::from_str(r#"{"cmd":"snapshot","landmarks":true,"budget":250}"#).unwrap();
        assert!(matches!(with, Command::Snapshot { landmarks: true, budget: Some(250), .. }));
        let windows: Command = serde_json::from_str(r#"{"cmd":"windows","exclude":[7]}"#).unwrap();
        assert!(windows.is_query());
        assert!(matches!(windows, Command::Windows { pid: None, ref exclude } if exclude == &vec![7]));
    }

    #[test]
    fn directions_name_an_axis_and_a_way_along_it() {
        assert_eq!(scroll_direction(Some("down")), Ok((false, true)));
        assert_eq!(scroll_direction(Some("left")), Ok((true, false)));
        assert!(scroll_direction(Some("sideways")).is_err());
    }
}

/// A value given as text or as a bare number, as text.
fn text_or_number<'de, D: serde::Deserializer<'de>>(from: D) -> Result<Option<String>, D::Error> {
    match Option::<Value>::deserialize(from)? {
        None | Some(Value::Null) => Ok(None),
        Some(Value::String(text)) => Ok(Some(text)),
        Some(Value::Number(number)) => Ok(Some(number.to_string())),
        Some(_) => Err(serde::de::Error::custom("value is text or a number")),
    }
}

fn one() -> u32 {
    1
}

fn snapshot_limit() -> usize {
    300
}

fn yes() -> bool {
    true
}

#[derive(Debug, Clone, Copy, Default, Deserialize, PartialEq, Eq, Hash)]
#[serde(rename_all = "lowercase")]
pub enum Button {
    #[default]
    Left,
    Right,
    Middle,
}

#[derive(Debug, Clone, Copy, Default, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum ScrollUnit {
    #[default]
    Pixel,
    Line,
}

#[derive(Debug, Clone, Copy, Default, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum KeyAction {
    #[default]
    Tap,
    Down,
    Up,
}

#[derive(Debug, Clone, Copy, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum MediaKey {
    Play,
    Next,
    Previous,
    VolumeUp,
    VolumeDown,
    Mute,
    BrightnessUp,
    BrightnessDown,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Modifier {
    /// ⌘ on macOS, the Windows key on Windows.
    Meta,
    Control,
    Alt,
    Shift,
    Fn,
}

pub fn modifier(name: &str) -> Option<Modifier> {
    match name.to_ascii_lowercase().as_str() {
        "cmd" | "command" | "meta" | "super" | "win" | "windows" => Some(Modifier::Meta),
        "ctrl" | "control" => Some(Modifier::Control),
        "alt" | "option" | "opt" => Some(Modifier::Alt),
        "shift" => Some(Modifier::Shift),
        "fn" | "function" => Some(Modifier::Fn),
        _ => None,
    }
}

/// One spelling per key, so each platform's table has a single entry for it.
pub fn canonical_key(name: &str) -> String {
    let lower = name.to_ascii_lowercase();
    match lower.as_str() {
        "return" => "enter",
        "esc" => "escape",
        "del" | "forwarddelete" => "delete",
        "back" => "backspace",
        "pgup" => "pageup",
        "pgdn" => "pagedown",
        "arrowleft" => "left",
        "arrowright" => "right",
        "arrowup" => "up",
        "arrowdown" => "down",
        "-" => "minus",
        "=" => "equal",
        "," => "comma",
        "." => "period",
        "/" => "slash",
        "\\" => "backslash",
        ";" => "semicolon",
        "'" => "quote",
        "`" => "grave",
        "[" => "leftbracket",
        "]" => "rightbracket",
        " " => "space",
        other => other,
    }
    .to_string()
}

pub fn ok(id: &Value, mut body: serde_json::Map<String, Value>) -> Value {
    body.insert("id".into(), id.clone());
    body.insert("ok".into(), Value::Bool(true));
    Value::Object(body)
}

pub fn fail(id: &Value, error: impl Into<String>) -> Value {
    serde_json::json!({ "id": id, "ok": false, "error": error.into() })
}

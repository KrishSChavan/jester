//! What a snapshot's `landmarks` say of a window beyond its numbered controls:
//! what kind of thing each is and which part of the window it's in; and how a
//! list of windows says where each one is. The rules alone, with nothing read
//! here, so they can be tested without a window (mac.rs does the reading).

use crate::protocol::{holds, Frame};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::time::{Duration, Instant};

/// How long landmarks may take a snapshot, when the caller doesn't say. Past it the controls are read on as they always
/// were, and the reply says `partial`.
pub const LANDMARKS_MS: u64 = 400;
/// The most listed: a page of a thousand pictures is not a page anyone wants all of.
const LANDMARKS_MOST: usize = 1200;
/// Smaller than this, a picture with no name says nothing worth a line.
const PICTURE: (f64, f64) = (120.0, 80.0);

/// The kind of a listed control, from the role a snapshot gives it.
pub fn control_kind(role: &str) -> &'static str {
    match role {
        "link" => "link",
        "password" | "searchfield" | "textfield" | "textarea" | "combobox" => "field",
        "switch" | "checkbox" | "radio" => "toggle",
        "popup" | "menuitem" => "menu",
        "tab" => "tab",
        "slider" | "stepper" => "slider",
        "row" => "row",
        "file" | "folder" => "file",
        "heading" => "heading",
        "text" => "text",
        _ => "button",
    }
}

/// What isn't one of a snapshot's numbered elements and still tells someone what they're looking at. The second word is
/// the role it's given, in the plain words the numbered ones use.
pub fn other_kind(role: &str) -> Option<(&'static str, &'static str)> {
    Some(match role {
        "AXImage" => ("image", "image"),
        "AXProgressIndicator" | "AXBusyIndicator" => ("progress", "progress"),
        "AXLevelIndicator" | "AXRelevanceIndicator" => ("progress", "level"),
        "AXTable" => ("table", "table"),
        "AXOutline" | "AXBrowser" => ("table", "outline"),
        "AXList" => ("list", "list"),
        "AXCell" => ("cell", "cell"),
        "AXWebArea" => ("page", "page"),
        "AXDateField" | "AXTimeField" | "AXDateTimeArea" => ("field", "datefield"),
        "AXColorWell" => ("button", "colorwell"),
        _ => return None,
    })
}

/// The name of a button that has none: a window's own three are told only by their subrole.
pub fn window_button(subrole: Option<&str>) -> Option<&'static str> {
    Some(match subrole? {
        "AXCloseButton" => "Close window",
        "AXMinimizeButton" => "Minimize window",
        "AXZoomButton" => "Zoom window",
        "AXFullScreenButton" => "Full screen",
        _ => return None,
    })
}

/// Containers a side of the window is told by, when nothing says what they are.
const COLUMNS: &[&str] = &["AXScrollArea", "AXOutline", "AXTable", "AXList", "AXGroup", "AXSplitGroup"];

/// The region an element starts, or goes on in: what its role or subrole says (a sheet, a toolbar, a page's own
/// landmarks), else a tall narrow column at the window's edge. What's in a dialog or an open menu stays in it: a
/// sheet's own toolbar is still the sheet's.
pub fn region_of(role: &str, subrole: Option<&str>, name: Option<&str>, frame: Option<Frame>, window: Option<Frame>, now: Option<&'static str>) -> Option<&'static str> {
    if matches!(now, Some("dialog" | "menu")) {
        return now;
    }
    match role {
        "AXSheet" | "AXPopover" => return Some("dialog"),
        "AXMenu" => return Some("menu"),
        "AXMenuBar" => return Some("menu bar"),
        "AXToolbar" => return Some("toolbar"),
        _ => {}
    }
    match subrole {
        // A page's alert is a dialog's business though it isn't one: "Wrong password" is the first thing to read.
        Some("AXDialog" | "AXSystemDialog" | "AXApplicationDialog" | "AXApplicationAlertDialog" | "AXApplicationAlert") => return Some("dialog"),
        Some("AXLandmarkBanner") => return Some("banner"),
        Some("AXLandmarkMain") => return Some("main"),
        Some("AXLandmarkContentInfo") => return Some("footer"),
        Some("AXLandmarkComplementary") => return Some("sidebar"),
        // A site's links are across its top or down its side.
        Some("AXLandmarkNavigation") => return Some(if frame.is_some_and(|(_, _, w, h)| w > h) { "toolbar" } else { "sidebar" }),
        _ => {}
    }
    let (Some((x, _, w, h)), Some((wx, _, ww, wh))) = (frame, window) else { return now };
    if ww <= 0.0 || wh <= 0.0 || !COLUMNS.contains(&role) {
        return now;
    }
    if now.is_none() {
        let named = name.is_some_and(|name| name.to_lowercase().contains("sidebar"));
        let edge = (x - wx).abs() <= 12.0 || (wx + ww - (x + w)).abs() <= 12.0;
        if named || (edge && w >= 40.0 && w <= ww * 0.35 && h >= wh * 0.6) {
            return Some("sidebar");
        }
    }
    // The window's main list (messages, files, results), not each short list a page is laid out with.
    if matches!(now, None | Some("main")) && matches!(role, "AXOutline" | "AXTable" | "AXList") && h >= wh * 0.4 && w >= ww * 0.2 {
        return Some("list");
    }
    now
}

/// The region of something no container says anything of: the strip along the window's top, the one along its bottom,
/// else its middle.
pub fn region_by_place(frame: Option<Frame>, window: Option<Frame>) -> &'static str {
    let (Some((_, y, _, h)), Some((_, wy, _, wh))) = (frame, window) else { return "main" };
    if wh < 200.0 || h > 56.0 {
        return "main";
    }
    let middle = y + h / 2.0;
    if middle <= wy + 56.0 {
        "toolbar"
    } else if middle >= wy + wh - 28.0 {
        "footer"
    } else {
        "main"
    }
}

/// Whether a part of a path reads as a key and not as words: long and a fifth figures (an id, a reset link's UUID); one
/// long run with figures or capitals in it and no dash, as an encoded token is; sixteen characters or more that keep
/// going from small to capital to figure (a nanoid is 21), which "JavaScriptCore" doesn't; or a query folded into it.
fn token(part: &str) -> bool {
    let long = part.chars().count();
    let figures = part.chars().filter(char::is_ascii_digit).count();
    let mixed = figures > 0 || (part.chars().any(|c| c.is_ascii_uppercase()) && part.chars().any(|c| c.is_ascii_lowercase()));
    let sort = |c: char| if c.is_ascii_digit() { 0 } else if c.is_ascii_uppercase() { 1 } else { 2 };
    let (mut pairs, mut turns) = (0, 0);
    for (one, next) in part.chars().zip(part.chars().skip(1)).filter(|(one, next)| one.is_ascii_alphanumeric() && next.is_ascii_alphanumeric()) {
        pairs += 1;
        // A capital and then a small letter is how any word begins.
        turns += usize::from(sort(one) != sort(next) && (sort(one), sort(next)) != (1, 2));
    }
    let lower = part.to_ascii_lowercase();
    let folded = ["=", "%3d", "%3f"].iter().any(|sign| lower.contains(sign));
    folded || long > 80 || (long >= 20 && figures * 5 >= long) || (mixed && part.split('-').any(|run| run.chars().count() >= 24)) || (long >= 16 && turns * 7 >= pairs * 2)
}

/// What a sign-in's or an invitation's link says before its key, whose shape may be anything ("/invite/abcdefgh").
const BEFORE_A_KEY: &[&str] = &["reset", "verify", "verification", "invite", "invitation", "magic", "token", "confirm", "confirmation", "activate", "activation", "unsubscribe"];

/// Whether what follows a part of a path is a key by what the part says: "reset", "password-reset", not a long title with
/// the word in it.
fn before_a_key(part: &str) -> bool {
    let lower = part.to_ascii_lowercase();
    let words: Vec<&str> = lower.split(['-', '_', '.']).collect();
    words.len() <= 3 && words.iter().any(|word| BEFORE_A_KEY.contains(word))
}

/// Where a link goes, as far as it's safe to say: the site and the path. Never what follows (a query or a fragment can
/// be a sign-in's secret), nor a name and password before the site, nor a long run of letters and figures in the path
/// (a reset link's token is one). A mail or phone link says only which it is; other schemes say nothing.
pub fn web_address(url: &str) -> Option<String> {
    let (scheme, rest) = url.split_once(':')?;
    match scheme.to_ascii_lowercase().as_str() {
        "http" | "https" => {}
        "mailto" => return Some("an email address".into()),
        "tel" | "facetime" | "sms" => return Some("a phone number".into()),
        _ => return None,
    }
    let rest = rest.strip_prefix("//")?;
    let rest = rest.split(['?', '#']).next().unwrap_or("");
    let (site, path) = rest.split_once('/').map(|(site, path)| (site, Some(path))).unwrap_or((rest, None));
    let site = site.rsplit('@').next().unwrap_or("").trim_start_matches("www.").to_lowercase();
    if site.is_empty() {
        return None;
    }
    let mut said = site;
    let mut secret = false;
    for part in path.unwrap_or("").split('/').filter(|part| !part.is_empty()) {
        said.push('/');
        // A matrix parameter (";jsessionid=…") is a query by another name.
        let part = part.split(';').next().unwrap_or("");
        said.push_str(if secret || token(part) { "…" } else { part });
        secret |= before_a_key(part);
    }
    Some(said.chars().take(120).collect())
}

/// One element as it's noted: what was read of it, in plain values.
#[derive(Default)]
pub struct Noted<'a> {
    pub role: &'a str,
    pub subrole: Option<&'a str>,
    /// Its role as the numbered elements say it, when it's a kind they list.
    pub named: Option<&'static str>,
    /// Its number among them, when it is one.
    pub id: Option<usize>,
    /// The numbered control it's written inside.
    pub inside: Option<usize>,
    pub label: Option<String>,
    pub words: Option<String>,
    pub number: Option<f64>,
    pub placeholder: Option<String>,
    pub enabled: Option<bool>,
    pub focused: Option<bool>,
    pub selected: Option<bool>,
    pub frame: Option<Frame>,
    pub region: Option<&'static str>,
    pub section: Option<String>,
    pub children: usize,
    pub main_button: bool,
    pub more: Option<&'a More>,
}

/// What only a snapshot with landmarks asks an element for.
#[derive(Debug, Default, Clone, PartialEq)]
pub struct More {
    pub expanded: Option<bool>,
    pub popup: bool,
    pub busy: bool,
    pub invalid: bool,
    pub url: Option<String>,
    pub min: Option<f64>,
    pub max: Option<f64>,
    /// The words beside a control that the app says are its name.
    pub titled: Option<String>,
    pub rows: Option<usize>,
    pub columns: Option<usize>,
}

/// The landmarks of one window, noted as it's walked.
pub struct Marks {
    window: Option<Frame>,
    until: Instant,
    list: Vec<Value>,
    /// The landmark that numbered element is.
    of: HashMap<usize, usize>,
    /// The words written inside each, and the landmark each is itself inside.
    texts: HashMap<usize, Vec<String>>,
    up: Vec<Option<usize>>,
    page: bool,
    partial: bool,
}

fn clip(text: &str, chars: usize) -> String {
    text.chars().take(chars).collect()
}

impl Marks {
    pub fn new(window: Option<Frame>, budget: Duration) -> Self {
        Marks { window, until: Instant::now() + budget, list: Vec::new(), of: HashMap::new(), texts: HashMap::new(), up: Vec::new(), page: false, partial: false }
    }

    /// Whether there's time, and room, for more. Once there isn't there never is again: the rest is `partial`.
    pub fn open(&mut self) -> bool {
        if !self.partial && (self.list.len() >= LANDMARKS_MOST || Instant::now() >= self.until) {
            self.partial = true;
        }
        !self.partial
    }

    pub fn note(&mut self, node: Noted) {
        let holder = node.inside.and_then(|inside| self.of.get(&inside).copied());
        // Words and pictures inside a control belong to it: the "$5" in a button named Buy.
        if let Some(holder) = holder {
            let said = match (node.named, node.role) {
                (Some("text"), _) => node.label.clone().or(node.words.clone()),
                (None, "AXImage") => node.label.clone(),
                _ => None,
            };
            if let Some(said) = said {
                self.texts.entry(holder).or_default().push(said);
            }
            if node.named == Some("text") || node.role == "AXImage" {
                return;
            }
        }
        let Some((kind, role)) = node.named.map(|named| (control_kind(named), named)).or_else(|| other_kind(node.role)) else { return };
        let empty = More::default();
        let more = node.more.unwrap_or(&empty);
        let secret = role == "password";
        // A window's own buttons by what they do (macOS says of one only that it "also has an action to zoom the
        // window"); a heading by its words, which a Mac app gives as its value where a page gives its level.
        let label = window_button(node.subrole).map(String::from).or(node.label.clone()).or_else(|| more.titled.clone()).or_else(|| node.words.clone().filter(|_| kind == "heading"));
        match kind {
            "text" if label.is_none() && node.words.is_none() => return,
            // One page is the page: the rest are its adverts and embeds.
            "page" if self.page || node.children == 0 => return,
            "page" => self.page = true,
            "image" if label.is_none() && !node.frame.is_some_and(|(_, _, w, h)| w >= PICTURE.0 && h >= PICTURE.1) => return,
            "list" if label.is_none() => return,
            // A table a page is laid out with has a row or two and no name.
            "table" if label.is_none() && more.rows.unwrap_or(0) < 3 => return,
            // A cell holding other things is said by them.
            "cell" if node.children > 0 || (label.is_none() && node.words.is_none()) => return,
            _ => {}
        }
        let mut mark = json!({ "kind": kind, "role": role, "region": node.region.unwrap_or_else(|| region_by_place(node.frame, self.window)) });
        if let Some(id) = node.id {
            mark["id"] = json!(id);
        }
        let label = if kind == "text" { label.or(node.words.clone()) } else { label };
        if let Some(label) = label {
            mark["label"] = json!(clip(&label, if kind == "text" { 240 } else { 120 }));
        }
        match kind {
            // A password's value is never read, whatever the app hands over.
            _ if secret => {}
            "field" | "menu" | "cell" => {
                if let Some(words) = &node.words {
                    mark["value"] = json!(clip(words, 200));
                }
            }
            "toggle" => {
                if let Some(number) = node.number {
                    mark["checked"] = json!(number != 0.0);
                }
            }
            "slider" | "progress" => {
                if let Some(number) = node.number {
                    mark["value"] = json!(number);
                }
                // A page's number field with no limits gives both as 0: "goes from 0 to 0" would be no field at all.
                let ends = !more.min.zip(more.max).is_some_and(|(min, max)| max <= min);
                for (key, end) in [("min", more.min), ("max", more.max)] {
                    if let Some(end) = end.filter(|_| ends) {
                        mark[key] = json!(end);
                    }
                }
            }
            "heading" => {
                if let Some(level) = node.number.filter(|level| (1.0..=6.0).contains(level)) {
                    mark["level"] = json!(level as u8);
                }
            }
            "table" => {
                for (key, count) in [("rows", more.rows), ("columns", more.columns)] {
                    if let Some(count) = count {
                        mark[key] = json!(count);
                    }
                }
            }
            _ => {}
        }
        if node.role == "AXDisclosureTriangle" && more.expanded.is_none() {
            if let Some(open) = node.number {
                mark["expanded"] = json!(open != 0.0);
            }
        }
        // Chromium says "not expanded" of everything on a page (measured 2026-12-24): only worth saying of what opens.
        if let Some(expanded) = more.expanded.filter(|open| *open || more.popup || matches!(role, "popup" | "combobox" | "disclosure")) {
            mark["expanded"] = json!(expanded);
        }
        if let Some(placeholder) = &node.placeholder {
            mark["placeholder"] = json!(clip(placeholder, 80));
        }
        if let Some(address) = more.url.as_deref().filter(|_| matches!(kind, "link" | "page")).and_then(web_address) {
            mark["url"] = json!(address);
        }
        for (key, on) in [
            ("popup", more.popup),
            ("busy", more.busy),
            ("invalid", more.invalid),
            ("main", node.main_button),
            ("disabled", node.enabled == Some(false)),
            ("focused", node.focused == Some(true)),
            ("selected", node.selected == Some(true)),
        ] {
            if on {
                mark[key] = json!(true);
            }
        }
        if let (true, Some(section)) = (node.id.is_none(), &node.section) {
            mark["in"] = json!(clip(section, 60));
        }
        if let Some((x, y, w, h)) = node.frame {
            mark["frame"] = json!({ "x": x.round(), "y": y.round(), "w": w.round(), "h": h.round() });
        }
        if let Some(id) = node.id {
            self.of.insert(id, self.list.len());
        }
        self.up.push(holder);
        self.list.push(mark);
    }

    /// The finished list, and whether time ran out before the end of the window. `elements` are only looked at: a
    /// control named by what's written in it has its name there.
    pub fn finish(mut self, elements: &[Value]) -> (Vec<Value>, bool) {
        for (i, mark) in self.list.iter_mut().enumerate() {
            if let Some(label) = mark["id"].as_u64().and_then(|id| elements.get(id as usize)).and_then(|element| element.get("label")) {
                if mark["kind"] != "text" && !(mark["region"] == "toolbar" && mark["label"] == "Zoom window") {
                    mark["label"] = label.clone();
                }
            }
            let name = mark["label"].as_str().unwrap_or("").to_lowercase();
            let texts = self.texts.get(&i).map(Vec::as_slice).unwrap_or_default();
            // Pieces of one figure are all kept, and in order, or none are: a code drawn a figure at a time is only known
            // for one, and taken out (landmarks.js), whole. "4 8 1 2 0" for 481220 would go by.
            let bare = |text: &str| text.chars().filter(|c| !c.is_whitespace()).collect::<String>().to_lowercase();
            let piece = |text: &str| { let text = text.trim(); text.len() <= 4 && text.chars().all(|c| c.is_ascii_alphanumeric()) && (text.len() == 1 || text.chars().any(|c| c.is_ascii_digit())) };
            let pieces: Vec<&String> = texts.iter().filter(|text| piece(text)).collect();
            let named = bare(&name).contains(&pieces.iter().map(|text| bare(text)).collect::<String>());
            let mut said: Vec<&str> = Vec::new();
            for text in texts {
                let again = if piece(text) { named } else { name.contains(&text.to_lowercase()) || said.contains(&text.as_str()) };
                if !again {
                    said.push(text);
                }
            }
            if !said.is_empty() {
                mark["text"] = json!(clip(&said.join(" · "), 160));
            }
        }
        // A heading that is only a link's wrapping is named by the link.
        for i in (0..self.list.len()).rev() {
            let (Some(holder), Some(label)) = (self.up[i], self.list[i].get("label").cloned()) else { continue };
            if self.list[holder]["kind"] == "heading" && self.list[holder].get("label").is_none() {
                self.list[holder]["label"] = label;
            }
        }
        (self.list, self.partial)
    }
}

// ---------------------------------------------------------------------------
// Windows: where each one is
// ---------------------------------------------------------------------------

/// What's known of one window, for saying where it is.
#[derive(Debug, Clone, Copy, Default)]
pub struct Standing {
    pub hidden: bool,
    pub minimized: bool,
    pub drawn: bool,
    pub front: bool,
    pub fullscreen: bool,
    /// How much of it can be seen, 0 to 1.
    pub shown: f64,
}

/// Less of a window showing than this, and it's behind others.
const COVERED: f64 = 0.5;

/// A window's state in one word: what someone would have to do to get to it follows from it. A window that's full
/// screen is `front` in front and `elsewhere` on a Space not showing, its own `fullscreen` saying the rest.
pub fn standing(window: Standing) -> &'static str {
    if window.hidden {
        "hidden"
    } else if window.minimized {
        "minimized"
    } else if !window.drawn {
        "elsewhere"
    } else if window.front {
        "front"
    } else if window.fullscreen {
        "fullscreen"
    } else if window.shown < COVERED {
        "covered"
    } else {
        "visible"
    }
}

/// How much of a frame shows, 0 to 1: a grid of points across it, those on a screen and under none of the frames above.
pub fn shown_part((x, y, w, h): Frame, above: &[Frame], screens: &[Frame]) -> f64 {
    const ACROSS: usize = 20;
    const DOWN: usize = 14;
    let mut seen = 0usize;
    for i in 0..ACROSS {
        for j in 0..DOWN {
            let point = (x + w * (i as f64 + 0.5) / ACROSS as f64, y + h * (j as f64 + 0.5) / DOWN as f64);
            if screens.iter().any(|&screen| holds(screen, point)) && !above.iter().any(|&frame| holds(frame, point)) {
                seen += 1;
            }
        }
    }
    seen as f64 / (ACROSS * DOWN) as f64
}

/// The screen most of a frame is on.
pub fn screen_of((x, y, w, h): Frame, screens: &[Frame]) -> Option<usize> {
    let shared = |&(sx, sy, sw, sh): &Frame| ((x + w).min(sx + sw) - x.max(sx)).max(0.0) * ((y + h).min(sy + sh) - y.max(sy)).max(0.0);
    let (at, area) = screens.iter().map(shared).enumerate().max_by(|a, b| a.1.total_cmp(&b.1).then(b.0.cmp(&a.0)))?;
    (area > 0.0).then_some(at)
}

#[cfg(test)]
mod tests {
    use super::*;

    const WINDOW: Option<Frame> = Some((100.0, 50.0, 1000.0, 800.0));

    #[test]
    fn a_region_is_what_the_app_says_then_where_it_is() {
        let of = |role: &str, subrole: Option<&str>, frame: Frame, now| region_of(role, subrole, None, Some(frame), WINDOW, now);
        let wide = (100.0, 50.0, 1000.0, 60.0);
        assert_eq!(of("AXToolbar", None, wide, None), Some("toolbar"));
        assert_eq!(of("AXSheet", None, wide, Some("main")), Some("dialog"));
        assert_eq!(of("AXToolbar", None, wide, Some("dialog")), Some("dialog"), "a sheet's toolbar is the sheet's");
        assert_eq!(of("AXGroup", Some("AXLandmarkNavigation"), wide, None), Some("toolbar"), "links across the top");
        assert_eq!(of("AXGroup", Some("AXLandmarkNavigation"), (100.0, 50.0, 200.0, 700.0), None), Some("sidebar"));
        assert_eq!(of("AXGroup", Some("AXApplicationAlert"), wide, Some("main")), Some("dialog"));
        assert_eq!(of("AXGroup", Some("AXLandmarkContentInfo"), wide, None), Some("footer"));
        // Told by its place: a tall column at the window's edge, and not one in its middle, or a short one.
        assert_eq!(of("AXScrollArea", None, (100.0, 100.0, 220.0, 740.0), None), Some("sidebar"));
        assert_eq!(of("AXScrollArea", None, (500.0, 100.0, 220.0, 740.0), None), None);
        assert_eq!(of("AXScrollArea", None, (100.0, 100.0, 220.0, 100.0), None), None);
        assert_eq!(of("AXTable", None, (330.0, 100.0, 600.0, 740.0), None), Some("list"));
        assert_eq!(of("AXList", None, (330.0, 100.0, 600.0, 90.0), Some("main")), Some("main"), "a page's short list is no region");
        assert_eq!(region_by_place(Some((110.0, 60.0, 14.0, 16.0)), WINDOW), "toolbar");
        assert_eq!(region_by_place(Some((110.0, 832.0, 200.0, 14.0)), WINDOW), "footer");
        assert_eq!(region_by_place(Some((110.0, 400.0, 200.0, 14.0)), WINDOW), "main");
        assert_eq!(region_by_place(None, WINDOW), "main");
    }

    #[test]
    fn a_link_says_its_site_and_path_and_never_a_secret() {
        assert_eq!(web_address("https://www.Example.com/shop/lamp?token=abc#frag").as_deref(), Some("example.com/shop/lamp"));
        assert_eq!(web_address("https://me:pass@example.com/a").as_deref(), Some("example.com/a"));
        assert_eq!(web_address("https://example.com").as_deref(), Some("example.com"));
        assert_eq!(web_address("https://example.com/reset/9f8e7d6c5b4a39281706f5e4d3c2b1a0").as_deref(), Some("example.com/reset/…"));
        assert_eq!(web_address("https://example.com/r/3f2504e0-4f89-41d3-9a0c-0305e82c3301/go").as_deref(), Some("example.com/r/…/go"));
        assert_eq!(web_address("https://example.com/v/eyJhbGciOiJIUzIdNiIsInRscCI").as_deref(), Some("example.com/v/…"));
        assert_eq!(web_address("https://news.example.com/2026/12/24/a-long-title-with-many-words-in-it").as_deref(), Some("news.example.com/2026/12/24/a-long-title-with-many-words-in-it"));
        // A nanoid, and letters alone, are too short for the rules above and no word either.
        assert_eq!(web_address("https://x.example/r/V1StGXR8_Z5jdHi6B-myT").as_deref(), Some("x.example/r/…"));
        assert_eq!(web_address("https://x.example/i/kXfQmZrTLpWvBnYsHdAcGe").as_deref(), Some("x.example/i/…"));
        assert_eq!(web_address("https://x.example/go/https%3A%2F%2Fy.example%2F%3Ftoken%3Dabc123secret").as_deref(), Some("x.example/go/…"));
        // And whatever follows a word that comes before one.
        assert_eq!(web_address("https://x.example/invite/abcdefgh").as_deref(), Some("x.example/invite/…"));
        assert_eq!(web_address("https://x.example/password-reset/me/abcd").as_deref(), Some("x.example/password-reset/…/…"));
        for plain in ["x.example/JavaScriptCoreFramework", "x.example/iPhone-15-Pro-Max-256GB-Black", "x.example/how-to-reset-your-password-on-a-mac/comments", "x.example/List_of_Some_Things", "x.example/confirm"] {
            assert_eq!(web_address(&format!("https://{plain}")).as_deref(), Some(plain));
        }
        assert_eq!(web_address("https://example.com/a;jsessionid=12345").as_deref(), Some("example.com/a"));
        assert_eq!(web_address("mailto:someone@example.com").as_deref(), Some("an email address"));
        assert_eq!(web_address("javascript:void(0)"), None);
        assert_eq!(web_address("file:///Users/someone/secret.txt"), None);
        assert_eq!(web_address("nonsense"), None);
    }

    #[test]
    fn a_password_is_a_field_and_nothing_more() {
        let mut marks = Marks::new(WINDOW, Duration::from_secs(5));
        marks.note(Noted { role: "AXTextField", subrole: Some("AXSecureTextField"), named: Some("password"), id: Some(0), label: Some("Password".into()), words: Some("hunter2".into()), ..Noted::default() });
        let (list, _) = marks.finish(&[json!({ "id": 0, "role": "password", "label": "Password" })]);
        assert_eq!(list[0]["kind"], "field");
        assert!(!serde_json::to_string(&list).unwrap().contains("hunter2"));
    }

    #[test]
    fn a_field_with_no_limits_says_none() {
        let ends = |min, max| {
            let mut marks = Marks::new(WINDOW, Duration::from_secs(5));
            marks.note(Noted { role: "AXIncrementor", named: Some("stepper"), id: Some(0), label: Some("Amount".into()), more: Some(&More { min, max, ..More::default() }), ..Noted::default() });
            let list = marks.finish(&[json!({ "id": 0, "role": "stepper", "label": "Amount" })]).0;
            (list[0]["min"].as_f64(), list[0]["max"].as_f64())
        };
        assert_eq!(ends(Some(0.0), Some(0.0)), (None, None));
        assert_eq!(ends(Some(1.0), Some(0.0)), (None, None), "a least and no most");
        assert_eq!(ends(Some(1.0), Some(99.0)), (Some(1.0), Some(99.0)));
        assert_eq!(ends(Some(0.0), None), (Some(0.0), None));
    }

    #[test]
    fn a_code_drawn_in_pieces_is_told_whole_so_that_it_can_be_taken_out() {
        let said = |name: &str, texts: &[&str]| {
            let mut marks = Marks::new(WINDOW, Duration::from_secs(5));
            marks.note(Noted { role: "AXButton", named: Some("button"), id: Some(0), label: Some(name.into()), ..Noted::default() });
            for (i, text) in texts.iter().enumerate() {
                marks.note(Noted { role: "AXStaticText", named: Some("text"), id: Some(i + 1), inside: Some(0), label: Some((*text).into()), ..Noted::default() });
            }
            marks.finish(&[json!({ "id": 0, "role": "button", "label": name })]).0[0]["text"].as_str().map(String::from)
        };
        assert_eq!(said("Copy code", &["4", "8", "1", "2", "2", "0"]).as_deref(), Some("4 · 8 · 1 · 2 · 2 · 0"));
        assert_eq!(said("Copy code 4", &["481", "481"]).as_deref(), Some("481 · 481"));
        assert_eq!(said("Buy", &["Buy", "$5", "$5"]).as_deref(), Some("$5"));
        assert_eq!(said("4 comments", &["4", "comments"]), None, "its name says it");
    }

    #[test]
    fn a_window_s_state_is_what_keeps_it_from_being_used() {
        let drawn = Standing { drawn: true, shown: 1.0, ..Standing::default() };
        assert_eq!(standing(drawn), "visible");
        assert_eq!(standing(Standing { front: true, fullscreen: true, ..drawn }), "front");
        assert_eq!(standing(Standing { fullscreen: true, ..drawn }), "fullscreen");
        assert_eq!(standing(Standing { shown: 0.2, ..drawn }), "covered");
        assert_eq!(standing(Standing { fullscreen: true, ..Standing::default() }), "elsewhere");
        assert_eq!(standing(Standing { minimized: true, ..Standing::default() }), "minimized");
        assert_eq!(standing(Standing { hidden: true, minimized: true, ..Standing::default() }), "hidden");
    }

    #[test]
    fn how_much_shows_and_on_which_screen() {
        let laptop = (0.0, 0.0, 1512.0, 982.0);
        let monitor = (-1920.0, -67.0, 1920.0, 1080.0);
        let frame = (100.0, 100.0, 400.0, 400.0);
        assert_eq!(shown_part(frame, &[], &[laptop]), 1.0);
        assert_eq!(shown_part(frame, &[(100.0, 100.0, 200.0, 400.0)], &[laptop]), 0.5);
        assert_eq!(shown_part(frame, &[laptop], &[laptop]), 0.0);
        assert_eq!(shown_part((1500.0, 0.0, 400.0, 400.0), &[], &[laptop]) < 0.1, true, "off the edge doesn't show");
        assert_eq!(screen_of(frame, &[laptop, monitor]), Some(0));
        assert_eq!(screen_of((-300.0, 0.0, 400.0, 400.0), &[laptop, monitor]), Some(1));
        assert_eq!(screen_of((5000.0, 0.0, 10.0, 10.0), &[laptop, monitor]), None);
    }
}

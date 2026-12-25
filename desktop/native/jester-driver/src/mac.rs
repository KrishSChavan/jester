//! macOS: Core Graphics events for input, the Accessibility API for what is on
//! screen, AppKit for media keys.
//!
//! Posting events needs the app to be allowed under System Settings › Privacy
//! & Security › Accessibility; so does reading other apps' elements. Without
//! it, CGEventPost drops events silently, so `permissions()` is checked first.

use crate::landmarks::{region_of, Marks, More, Noted};
use crate::protocol::{Button, MediaKey, Modifier, ScrollUnit, OWN_EVENT_STAMP};
use crate::{Poster, Result};
use objc2::rc::Retained;
use objc2_app_kit::{NSApplicationActivationPolicy, NSEvent, NSEventModifierFlags, NSEventType, NSRunningApplication};
use objc2_application_services::{
    AXCopyMultipleAttributeOptions, AXError, AXIsProcessTrusted, AXIsProcessTrustedWithOptions, AXUIElement, AXValue, AXValueType,
};
use objc2_core_foundation::{CFArray, CFBoolean, CFDictionary, CFNumber, CFRange, CFRetained, CFString, CFType, CGPoint, CGRect, CGSize, Type};
use objc2_core_graphics::{
    CGEvent, CGEventField, CGEventFlags, CGEventSource, CGEventSourceStateID, CGEventTapLocation, CGEventType, CGMouseButton,
    CGPreflightListenEventAccess, CGPreflightPostEventAccess, CGPreflightScreenCaptureAccess, CGRequestListenEventAccess, CGScrollEventUnit,
    CGWindowListCopyWindowInfo, CGWindowListOption,
};
use objc2_foundation::NSPoint;
use serde_json::{json, Map, Value};
use std::cell::RefCell;
use std::collections::HashSet;
use std::ptr::NonNull;
use std::sync::Mutex;
use std::time::{Duration, Instant};

/// How long an accessibility call may wait on an app before giving up.
const AX_TIMEOUT_S: f32 = 0.5;
/// CGEventKeyboardSetUnicodeString takes at most this many UTF-16 units per event.
const UNICODE_CHUNK: usize = 20;

pub fn permissions(prompt: bool) -> Value {
    let accessibility = if prompt {
        let key = unsafe { objc2_application_services::kAXTrustedCheckOptionPrompt };
        let options = CFDictionary::<CFString, CFBoolean>::from_slices(&[key], &[CFBoolean::new(true)]);
        unsafe { AXIsProcessTrustedWithOptions(Some(options.as_opaque())) }
    } else {
        unsafe { AXIsProcessTrusted() }
    };
    json!({
        "accessibility": accessibility,
        "postEvents": CGPreflightPostEventAccess(),
        "screenCapture": CGPreflightScreenCaptureAccess(),
        "listenEvents": CGPreflightListenEventAccess(),
    })
}

pub fn init_query_thread() {}

/// What this driver does that one of the same version a month older didn't, for a caller to check before it asks: an
/// option an older driver doesn't know is passed over in silence, not refused.
pub const FEATURES: &[&str] = &["landmarks", "windows", "setNumber"];

pub struct Input {
    source: Option<CFRetained<CGEventSource>>,
    held: HashSet<Button>,
    /// How keyboard events are made and posted. Mouse events at the HID tap
    /// are proven; for shortcuts, which tap and source keep the modifier
    /// flags intact is what `configure` lets a test find out.
    key_source: Option<CFRetained<CGEventSource>>,
    key_source_name: &'static str,
    key_tap: CGEventTapLocation,
    key_delay: Duration,
    /// Keys held through the click being made (set_click_modifiers): its events carry their flags.
    click_mods: Vec<Modifier>,
}

fn key_source(name: &str) -> Option<(Option<CFRetained<CGEventSource>>, &'static str)> {
    let (state, name) = match name {
        "none" => return Some((None, "none")),
        "hid" => (CGEventSourceStateID::HIDSystemState, "hid"),
        "combined" => (CGEventSourceStateID::CombinedSessionState, "combined"),
        "private" => (CGEventSourceStateID::Private, "private"),
        _ => return None,
    };
    Some((CGEventSource::new(state), name))
}

fn mouse_type(button: Button, down: bool) -> CGEventType {
    match (button, down) {
        (Button::Left, true) => CGEventType::LeftMouseDown,
        (Button::Left, false) => CGEventType::LeftMouseUp,
        (Button::Right, true) => CGEventType::RightMouseDown,
        (Button::Right, false) => CGEventType::RightMouseUp,
        (Button::Middle, true) => CGEventType::OtherMouseDown,
        (Button::Middle, false) => CGEventType::OtherMouseUp,
    }
}

fn cg_button(button: Button) -> CGMouseButton {
    match button {
        Button::Left => CGMouseButton::Left,
        Button::Right => CGMouseButton::Right,
        Button::Middle => CGMouseButton::Center,
    }
}

/// Marks an event as Jester's own, so a listen-only tap (watch_keys, and anything else watching for the user's own
/// input) can tell it from theirs: the source user-data field carries OWN_EVENT_STAMP.
fn stamp(event: &CGEvent) {
    CGEvent::set_integer_value_field(Some(event), CGEventField::EventSourceUserData, OWN_EVENT_STAMP);
}

/// Every event Jester posts goes out stamped as his.
fn post_ours(tap: CGEventTapLocation, event: &CGEvent) {
    stamp(event);
    CGEvent::post(tap, Some(event));
}

fn post(event: Option<CFRetained<CGEvent>>) -> Result<()> {
    let event = event.ok_or("could not create the event")?;
    post_ours(CGEventTapLocation::HIDEventTap, &event);
    Ok(())
}

fn modifier_flag(modifier: Modifier) -> CGEventFlags {
    match modifier {
        Modifier::Meta => CGEventFlags::MaskCommand,
        Modifier::Control => CGEventFlags::MaskControl,
        Modifier::Alt => CGEventFlags::MaskAlternate,
        Modifier::Shift => CGEventFlags::MaskShift,
        Modifier::Fn => CGEventFlags::MaskSecondaryFn,
    }
}

fn modifier_keycode(modifier: Modifier) -> u16 {
    match modifier {
        Modifier::Meta => 0x37,
        Modifier::Shift => 0x38,
        Modifier::Alt => 0x3A,
        Modifier::Control => 0x3B,
        Modifier::Fn => 0x3F,
    }
}

/// Which physical key a modifier came from (NX_DEVICE*KEYMASK, IOKit's
/// IOLLEvent.h). Ours are always the left-hand keys.
fn device_bit(modifier: Modifier) -> u64 {
    match modifier {
        Modifier::Control => 0x01,
        Modifier::Shift => 0x02,
        Modifier::Meta => 0x08,
        Modifier::Alt => 0x20,
        Modifier::Fn => 0,
    }
}

/// Every bit that says a modifier is down: the five masks, the number-pad
/// marker the arrows carry, and the left/right device bits.
const MODIFIER_BITS: u64 = 0x0002_0000 | 0x0004_0000 | 0x0008_0000 | 0x0010_0000 | 0x0080_0000 | 0x0020_0000 | 0x207F;

/// Virtual key codes (kVK_*). Letters and punctuation are ANSI positions, so
/// on another layout "z" is the key where Z sits on a US keyboard.
fn keycode(key: &str) -> Option<u16> {
    let code = match key {
        "a" => 0x00, "s" => 0x01, "d" => 0x02, "f" => 0x03, "h" => 0x04, "g" => 0x05, "z" => 0x06, "x" => 0x07,
        "c" => 0x08, "v" => 0x09, "b" => 0x0B, "q" => 0x0C, "w" => 0x0D, "e" => 0x0E, "r" => 0x0F, "y" => 0x10,
        "t" => 0x11, "1" => 0x12, "2" => 0x13, "3" => 0x14, "4" => 0x15, "6" => 0x16, "5" => 0x17, "equal" => 0x18,
        "9" => 0x19, "7" => 0x1A, "minus" => 0x1B, "8" => 0x1C, "0" => 0x1D, "rightbracket" => 0x1E, "o" => 0x1F,
        "u" => 0x20, "leftbracket" => 0x21, "i" => 0x22, "p" => 0x23, "enter" => 0x24, "l" => 0x25, "j" => 0x26,
        "quote" => 0x27, "k" => 0x28, "semicolon" => 0x29, "backslash" => 0x2A, "comma" => 0x2B, "slash" => 0x2C,
        "n" => 0x2D, "m" => 0x2E, "period" => 0x2F, "tab" => 0x30, "space" => 0x31, "grave" => 0x32,
        "backspace" => 0x33, "escape" => 0x35,
        "f17" => 0x40, "f18" => 0x4F, "f19" => 0x50, "f20" => 0x5A,
        "f5" => 0x60, "f6" => 0x61, "f7" => 0x62, "f3" => 0x63, "f8" => 0x64, "f9" => 0x65, "f11" => 0x67,
        "f13" => 0x69, "f16" => 0x6A, "f14" => 0x6B, "f10" => 0x6D, "f12" => 0x6F, "f15" => 0x71,
        "home" => 0x73, "pageup" => 0x74, "delete" => 0x75, "f4" => 0x76, "end" => 0x77, "f2" => 0x78,
        "pagedown" => 0x79, "f1" => 0x7A, "left" => 0x7B, "right" => 0x7C, "down" => 0x7D, "up" => 0x7E,
        _ => return None,
    };
    Some(code)
}

/// A real keyboard sets these on the navigation keys; some apps look for them.
fn implied_flags(key: &str) -> CGEventFlags {
    match key {
        "left" | "right" | "up" | "down" => CGEventFlags::MaskNumericPad | CGEventFlags::MaskSecondaryFn,
        "home" | "end" | "pageup" | "pagedown" | "delete" => CGEventFlags::MaskSecondaryFn,
        key if key.len() > 1 && key.starts_with('f') && key[1..].parse::<u8>().is_ok() => CGEventFlags::MaskSecondaryFn,
        _ => CGEventFlags(0),
    }
}

fn button_name(button: Button) -> &'static str {
    match button {
        Button::Left => "left",
        Button::Right => "right",
        Button::Middle => "middle",
    }
}

impl Input {
    pub fn new() -> Self {
        Input {
            source: CGEventSource::new(CGEventSourceStateID::HIDSystemState),
            held: HashSet::new(),
            // What robotjs has long used for shortcuts: no source, session tap.
            key_source: None,
            key_source_name: "none",
            key_tap: CGEventTapLocation::SessionEventTap,
            key_delay: Duration::from_millis(4),
            click_mods: Vec::new(),
        }
    }

    /// The keys held through the clicks that follow, until set back to none: a ⌘-click's down and up carry ⌘ in
    /// their flags, which is what an app reads, whatever the key events before them said.
    pub fn set_click_modifiers(&mut self, mods: &[Modifier]) {
        self.click_mods = mods.to_vec();
    }

    fn source(&self) -> Option<&CGEventSource> {
        self.source.as_deref()
    }

    /// Changes how keyboard events are posted: `tap` "hid"|"session",
    /// `source` "hid"|"combined"|"private"|"none", `delay_ms` between events.
    pub fn configure(&mut self, tap: Option<&str>, source: Option<&str>, delay_ms: Option<u64>) -> Result<Value> {
        if let Some(tap) = tap {
            self.key_tap = match tap {
                "hid" => CGEventTapLocation::HIDEventTap,
                "session" => CGEventTapLocation::SessionEventTap,
                other => return Err(format!("unknown tap \"{other}\"")),
            };
        }
        if let Some(name) = source {
            let (source, name) = key_source(name).ok_or_else(|| format!("unknown source \"{name}\""))?;
            self.key_source = source;
            self.key_source_name = name;
        }
        if let Some(ms) = delay_ms {
            self.key_delay = Duration::from_millis(ms.min(100));
        }
        let tap = if self.key_tap == CGEventTapLocation::HIDEventTap { "hid" } else { "session" };
        Ok(json!({ "keyTap": tap, "keySource": self.key_source_name, "keyDelayMs": self.key_delay.as_millis() as u64 }))
    }

    /// Posts a keyboard event the configured way. Its modifier bits are
    /// exactly `held` — never whatever macOS believes is down, or a release
    /// could carry ⌘ and leave it stuck — plus the left-key device bits a
    /// real keyboard sends; any other bits macOS set are kept.
    fn post_key(&self, keycode: u16, down: bool, held: &[Modifier], extra: CGEventFlags) -> Result<()> {
        let event = CGEvent::new_keyboard_event(self.key_source.as_deref(), keycode, down).ok_or("could not create the key")?;
        let base = CGEvent::flags(Some(&event)).0 & !MODIFIER_BITS;
        let ours = held.iter().fold(extra.0, |flags, modifier| flags | modifier_flag(*modifier).0 | device_bit(*modifier));
        CGEvent::set_flags(Some(&event), CGEventFlags(base | ours));
        post_ours(self.key_tap, &event);
        // Real keys arrive milliseconds apart; back-to-back synthetic ones can
        // outrun the window server's idea of which modifiers are down.
        std::thread::sleep(self.key_delay);
        Ok(())
    }

    pub fn cursor(&self) -> Result<(f64, f64)> {
        let event = CGEvent::new(None).ok_or("could not read the cursor")?;
        let point = CGEvent::location(Some(&event));
        Ok((point.x, point.y))
    }

    pub fn move_to(&mut self, poster: &mut Poster, x: f64, y: f64) -> Result<()> {
        // With a button down, macOS expects a drag, not a move.
        let (kind, button, name) = if self.held.contains(&Button::Left) {
            (CGEventType::LeftMouseDragged, CGMouseButton::Left, "drag")
        } else if self.held.contains(&Button::Right) {
            (CGEventType::RightMouseDragged, CGMouseButton::Right, "drag")
        } else if self.held.contains(&Button::Middle) {
            (CGEventType::OtherMouseDragged, CGMouseButton::Center, "drag")
        } else {
            (CGEventType::MouseMoved, CGMouseButton::Left, "move")
        };
        poster.record(json!({ "event": name, "x": x, "y": y }));
        if poster.dry_run {
            return Ok(());
        }
        post(CGEvent::new_mouse_event(self.source(), kind, CGPoint { x, y }, button))
    }

    /// Lets go of every button still down.
    pub fn release_buttons(&mut self, poster: &mut Poster) {
        let at = self.cursor().unwrap_or((0.0, 0.0));
        for button in self.held.iter().copied().collect::<Vec<_>>() {
            let _ = self.button(poster, button, false, at, 1);
        }
    }

    pub fn button(&mut self, poster: &mut Poster, button: Button, down: bool, at: (f64, f64), count: u32) -> Result<()> {
        poster.record(json!({ "event": if down { "down" } else { "up" }, "button": button_name(button), "x": at.0, "y": at.1, "count": count }));
        if down {
            self.held.insert(button);
        } else {
            self.held.remove(&button);
        }
        if poster.dry_run {
            return Ok(());
        }
        let event = CGEvent::new_mouse_event(self.source(), mouse_type(button, down), CGPoint { x: at.0, y: at.1 }, cg_button(button))
            .ok_or("could not create the click")?;
        // The click count is what makes the second click of a pair a double-click.
        CGEvent::set_integer_value_field(Some(&event), CGEventField::MouseEventClickState, count as i64);
        if !self.click_mods.is_empty() {
            let base = CGEvent::flags(Some(&event)).0 & !MODIFIER_BITS;
            let held = self.click_mods.iter().fold(0, |flags, modifier| flags | modifier_flag(*modifier).0 | device_bit(*modifier));
            CGEvent::set_flags(Some(&event), CGEventFlags(base | held));
        }
        post_ours(CGEventTapLocation::HIDEventTap, &event);
        Ok(())
    }

    /// Scrolls whatever is under `at`. A scroll event otherwise takes the
    /// cursor position from when it was made, which can be from before the
    /// move that preceded it has landed.
    pub fn scroll(&mut self, poster: &mut Poster, dx: f64, dy: f64, unit: ScrollUnit, at: (f64, f64)) -> Result<()> {
        poster.record(json!({ "event": "scroll", "dx": dx, "dy": dy, "unit": if unit == ScrollUnit::Line { "line" } else { "pixel" }, "x": at.0, "y": at.1 }));
        if poster.dry_run {
            return Ok(());
        }
        let units = if unit == ScrollUnit::Line { CGScrollEventUnit::Line } else { CGScrollEventUnit::Pixel };
        let event = CGEvent::new_scroll_wheel_event2(self.source(), units, 2, dy.round() as i32, dx.round() as i32, 0).ok_or("could not create the scroll")?;
        CGEvent::set_location(Some(&event), CGPoint { x: at.0, y: at.1 });
        post_ours(CGEventTapLocation::HIDEventTap, &event);
        Ok(())
    }

    pub fn modifier(&mut self, poster: &mut Poster, modifier: Modifier, down: bool, held: &[Modifier]) -> Result<()> {
        poster.record(json!({ "event": if down { "keydown" } else { "keyup" }, "key": format!("{modifier:?}").to_lowercase() }));
        if poster.dry_run {
            return Ok(());
        }
        self.post_key(modifier_keycode(modifier), down, held, CGEventFlags(0))
    }

    pub fn key(&mut self, poster: &mut Poster, key: &str, down: bool, mods: &[Modifier]) -> Result<()> {
        let code = keycode(key).ok_or_else(|| format!("unknown key \"{key}\""))?;
        poster.record(json!({ "event": if down { "keydown" } else { "keyup" }, "key": key }));
        if poster.dry_run {
            return Ok(());
        }
        self.post_key(code, down, mods, implied_flags(key))
    }

    /// Any text, in any script: each event carries the characters themselves
    /// rather than key codes, so the keyboard layout doesn't matter. Line
    /// breaks and tabs are real key presses, which is what editors expect.
    pub fn text(&mut self, poster: &mut Poster, text: &str) -> Result<()> {
        for (i, line) in text.split('\n').enumerate() {
            if i > 0 {
                self.key(poster, "enter", true, &[])?;
                self.key(poster, "enter", false, &[])?;
            }
            for (j, part) in line.split('\t').enumerate() {
                if j > 0 {
                    self.key(poster, "tab", true, &[])?;
                    self.key(poster, "tab", false, &[])?;
                }
                let units: Vec<u16> = part.encode_utf16().collect();
                for chunk in crate::protocol::utf16_chunks(&units, UNICODE_CHUNK) {
                    poster.record(json!({ "event": "text", "text": String::from_utf16_lossy(chunk) }));
                    if poster.dry_run {
                        continue;
                    }
                    for down in [true, false] {
                        let event = CGEvent::new_keyboard_event(self.source(), 0, down).ok_or("could not create the text")?;
                        unsafe { CGEvent::keyboard_set_unicode_string(Some(&event), chunk.len() as _, chunk.as_ptr()) };
                        post_ours(CGEventTapLocation::HIDEventTap, &event);
                    }
                }
            }
        }
        Ok(())
    }

    /// The keys above the number row, posted as the keyboard posts them: as
    /// system-defined events, which the OS routes to whatever is playing.
    pub fn media(&mut self, poster: &mut Poster, key: MediaKey) -> Result<()> {
        // NX_KEYTYPE_* from IOKit's ev_keymap.h.
        let code: isize = match key {
            MediaKey::VolumeUp => 0,
            MediaKey::VolumeDown => 1,
            MediaKey::BrightnessUp => 2,
            MediaKey::BrightnessDown => 3,
            MediaKey::Mute => 7,
            MediaKey::Play => 16,
            MediaKey::Next => 17,
            MediaKey::Previous => 18,
        };
        poster.record(json!({ "event": "media", "key": format!("{key:?}") }));
        if poster.dry_run {
            return Ok(());
        }
        for down in [true, false] {
            let state: isize = if down { 0xA } else { 0xB };
            let event = NSEvent::otherEventWithType_location_modifierFlags_timestamp_windowNumber_context_subtype_data1_data2(
                NSEventType::SystemDefined,
                NSPoint::new(0.0, 0.0),
                NSEventModifierFlags((state << 8) as usize),
                0.0,
                0,
                None,
                8,
                (code << 16) | (state << 8),
                -1,
            )
            .ok_or("could not create the media key")?;
            let cg = event.CGEvent().ok_or("could not convert the media key")?;
            post_ours(CGEventTapLocation::HIDEventTap, &cg);
        }
        Ok(())
    }
}

// ---------------------------------------------------------------------------
// Accessibility
// ---------------------------------------------------------------------------

fn attribute(element: &AXUIElement, name: &str) -> Option<CFRetained<CFType>> {
    let key = CFString::from_str(name);
    let mut value: *const CFType = std::ptr::null();
    let error = unsafe { element.copy_attribute_value(&key, NonNull::from(&mut value)) };
    if error != AXError::Success || value.is_null() {
        return None;
    }
    Some(unsafe { CFRetained::from_raw(NonNull::new_unchecked(value as *mut CFType)) })
}

fn string_attribute(element: &AXUIElement, name: &str) -> Option<String> {
    let value = attribute(element, name)?.downcast::<CFString>().ok()?;
    let text = value.to_string();
    (!text.is_empty()).then_some(text)
}

fn bool_attribute(element: &AXUIElement, name: &str) -> Option<bool> {
    attribute(element, name)?.downcast::<CFBoolean>().ok().map(|value| value.as_bool())
}

/// An element's frame as (x, y, w, h), in screen points.
fn frame_rect(element: &AXUIElement) -> Option<(f64, f64, f64, f64)> {
    let position = attribute(element, "AXPosition")?.downcast::<AXValue>().ok()?;
    let size = attribute(element, "AXSize")?.downcast::<AXValue>().ok()?;
    let mut point = CGPoint { x: 0.0, y: 0.0 };
    let mut extent = CGSize { width: 0.0, height: 0.0 };
    let ok = unsafe {
        position.value(AXValueType::CGPoint, NonNull::from(&mut point).cast())
            && size.value(AXValueType::CGSize, NonNull::from(&mut extent).cast())
    };
    ok.then_some((point.x, point.y, extent.width, extent.height))
}

fn frame(element: &AXUIElement) -> Option<Value> {
    let position = attribute(element, "AXPosition")?.downcast::<AXValue>().ok()?;
    let size = attribute(element, "AXSize")?.downcast::<AXValue>().ok()?;
    let mut point = CGPoint { x: 0.0, y: 0.0 };
    let mut extent = CGSize { width: 0.0, height: 0.0 };
    let ok = unsafe {
        position.value(AXValueType::CGPoint, NonNull::from(&mut point).cast())
            && size.value(AXValueType::CGSize, NonNull::from(&mut extent).cast())
    };
    ok.then(|| json!({ "x": point.x, "y": point.y, "w": extent.width, "h": extent.height }))
}

fn actions(element: &AXUIElement) -> Vec<String> {
    let mut names: *const CFArray = std::ptr::null();
    let error = unsafe { element.copy_action_names(NonNull::from(&mut names)) };
    if error != AXError::Success || names.is_null() {
        return Vec::new();
    }
    let names: CFRetained<CFArray<CFString>> = unsafe { CFRetained::from_raw(NonNull::new_unchecked(names as *mut CFArray<CFString>)) };
    names.iter().map(|name| name.to_string()).collect()
}

/// The title of the window an element is in.
fn window_title(element: &AXUIElement) -> Option<String> {
    let window = attribute(element, "AXWindow")?.downcast::<AXUIElement>().ok()?;
    string_attribute(&window, "AXTitle")
}

fn pid(element: &AXUIElement) -> Option<i32> {
    let mut pid: i32 = 0;
    let error = unsafe { element.pid(NonNull::from(&mut pid)) };
    (error == AXError::Success).then_some(pid)
}

fn is_secure(element: &AXUIElement) -> bool {
    string_attribute(element, "AXSubrole").as_deref() == Some("AXSecureTextField")
}

fn describe(element: &AXUIElement) -> Value {
    let secure = is_secure(element);
    // A password field's value is never read, let alone sent anywhere.
    let value = if secure {
        None
    } else {
        string_attribute(element, "AXValue").map(|text| text.chars().take(200).collect::<String>())
    };
    json!({
        "role": string_attribute(element, "AXRole"),
        "subrole": string_attribute(element, "AXSubrole"),
        "roleDescription": string_attribute(element, "AXRoleDescription"),
        "title": string_attribute(element, "AXTitle"),
        "description": string_attribute(element, "AXDescription"),
        "value": value,
        "enabled": bool_attribute(element, "AXEnabled"),
        "secure": secure,
        "frame": frame(element),
        "actions": actions(element),
    })
}

/// Roles a click means something to, even when the element doesn't list AXPress.
const PRESSABLE_ROLES: &[&str] = &[
    "AXButton", "AXLink", "AXMenuItem", "AXMenuBarItem", "AXCheckBox", "AXRadioButton", "AXPopUpButton",
    "AXMenuButton", "AXTab", "AXDisclosureTriangle", "AXCell", "AXRow",
];

fn pressable(element: &AXUIElement) -> bool {
    actions(element).iter().any(|action| action == "AXPress")
        || string_attribute(element, "AXRole").is_some_and(|role| PRESSABLE_ROLES.contains(&role.as_str()))
}

fn app_info(pid: i32) -> Value {
    let app = NSRunningApplication::runningApplicationWithProcessIdentifier(pid);
    json!({
        "pid": pid,
        "name": app.as_ref().and_then(|app| app.localizedName()).map(|name| name.to_string()),
        "bundleId": app.as_ref().and_then(|app| app.bundleIdentifier()).map(|id| id.to_string()),
    })
}

/// Browsers built on Chromium, which wake their tree for AXEnhancedUserInterface.
const CHROMIUM_BROWSERS: &[&str] = &[
    "com.google.Chrome", "com.google.Chrome.beta", "com.google.Chrome.dev", "com.google.Chrome.canary", "org.chromium.Chromium",
    "com.microsoft.edgemac", "com.brave.Browser", "com.vivaldi.Vivaldi", "com.operasoftware.Opera", "company.thebrowser.Browser",
];
/// Apps already asked to build their tree.
static WOKEN: Mutex<Vec<(i32, Instant)>> = Mutex::new(Vec::new());
/// A Chromium app builds its tree about two seconds after being asked
/// (measured: 20 looks, 100 ms apart, for a small Electron page). A query
/// that finds it still building looks again this often, until this long has
/// passed since the app was asked. The app calls `wake` as each app comes to
/// the front, so normally nothing waits.
const WAKE_POLL: Duration = Duration::from_millis(100);
const WAKE_TIME: Duration = Duration::from_secs(3);

/// Ask an app to build its tree now, before anything is pointed at.
pub fn wake(pid: i32) -> Result<Value> {
    if !unsafe { AXIsProcessTrusted() } {
        return Err("Accessibility permission has not been granted".into());
    }
    let (_, first) = wake_tree(pid);
    Ok(json!({ "woken": first }))
}

/// What Chromium's web content looks like while its tree is still being
/// built: the scroll area that hosts the page, or its empty web area. A real
/// scroll area under the pointer costs one wait, on that app's first query.
fn asleep(element: &AXUIElement) -> bool {
    matches!(string_attribute(element, "AXRole").as_deref(), Some("AXScrollArea" | "AXWebArea"))
}

/// Chromium-based apps build their accessibility tree only when something
/// asks for it; until then a whole web page is one "scroll area". Electron
/// apps answer to AXManualAccessibility; Chromium itself (Chrome and its kin,
/// CEF apps like Spotify) to AXEnhancedUserInterface — which is kept to them,
/// as it makes some other apps animate their windows differently. Returns
/// when the app was first asked, and whether that is now.
fn wake_tree(pid: i32) -> (Instant, bool) {
    {
        let mut woken = WOKEN.lock().unwrap();
        if let Some(&(_, asked)) = woken.iter().find(|(woken_pid, _)| *woken_pid == pid) {
            return (asked, false);
        }
        woken.push((pid, Instant::now()));
    }
    let app = unsafe { AXUIElement::new_application(pid) };
    let yes: &CFType = CFBoolean::new(true);
    unsafe { app.set_attribute_value(&CFString::from_static_str("AXManualAccessibility"), yes) };
    if app_info(pid)["bundleId"].as_str().is_some_and(|id| CHROMIUM_BROWSERS.contains(&id)) || chromium_based(pid) {
        unsafe { app.set_attribute_value(&CFString::from_static_str("AXEnhancedUserInterface"), yes) };
    }
    (Instant::now(), true)
}

/// Chromium-based apps — Electron's, Chrome and its kin, CEF apps like
/// Spotify — known by the framework they carry: they build their
/// accessibility tree only when asked, and a moment later.
fn chromium_based(pid: i32) -> bool {
    let Some(path) = NSRunningApplication::runningApplicationWithProcessIdentifier(pid).and_then(|app| app.bundleURL()).and_then(|url| url.path()) else {
        return false;
    };
    std::fs::read_dir(format!("{path}/Contents/Frameworks"))
        .map(|entries| {
            entries.flatten().any(|entry| {
                let name = entry.file_name().to_string_lossy().to_string();
                name.ends_with("Framework.framework") && ["Electron", "Chrom", "Edge", "Brave", "Opera", "Vivaldi"].iter().any(|kind| name.contains(kind))
            })
        })
        .unwrap_or(false)
}

fn hit(system: &AXUIElement, x: f64, y: f64) -> Result<CFRetained<AXUIElement>> {
    let mut found: *const AXUIElement = std::ptr::null();
    let error = unsafe { system.copy_element_at_position(x as f32, y as f32, NonNull::from(&mut found)) };
    if error != AXError::Success || found.is_null() {
        return Err(format!("nothing readable at {x},{y} (AXError {})", error.0));
    }
    Ok(unsafe { CFRetained::from_raw(NonNull::new_unchecked(found as *mut AXUIElement)) })
}

pub fn element_at(x: f64, y: f64, wait: bool, debug: bool) -> Result<Value> {
    if !unsafe { AXIsProcessTrusted() } {
        return Err("Accessibility permission has not been granted".into());
    }
    let mut trace = debug.then(Vec::new);
    let mut element = match element_under(x, y, &mut trace) {
        Ok(element) => element,
        Err(error) if debug => return Err(format!("{error}; trace: {}", Value::Array(trace.unwrap_or_default()))),
        Err(error) => return Err(error),
    };
    let mut polls = None;
    if let Some(pid) = pid(&element) {
        // Woken just now, or by `wake` a moment ago: either way, give the
        // tree until WAKE_TIME after the ask to appear.
        let (asked, _) = wake_tree(pid);
        let mut count = 0;
        while wait && asleep(&element) && asked.elapsed() < WAKE_TIME {
            std::thread::sleep(WAKE_POLL);
            element = element_under(x, y, &mut None)?;
            count += 1;
        }
        polls = (count > 0).then_some(count);
    }

    // The leaf under the pointer is often a label inside the button; climb to
    // the thing a click would press.
    let mut actionable = None;
    let mut current = Some(element.clone());
    for _ in 0..10 {
        let Some(node) = current else { break };
        if pressable(&node) {
            actionable = Some(describe(&node));
            break;
        }
        current = attribute(&node, "AXParent").and_then(|parent| parent.downcast::<AXUIElement>().ok());
    }
    Ok(json!({
        "element": describe(&element),
        "actionable": actionable,
        "app": pid(&element).map(app_info),
        "window": window_title(&element),
        // Set on an app's first query: how many 100 ms looks its tree took to appear.
        "wakePolls": polls,
        "trace": trace,
    }))
}

/// Smaller than this, a window is a tooltip, a popover or a badge (Messages
/// shows a 66 × 22 one after sending), not what anyone is working in.
const MIN_WINDOW: (f64, f64) = (120.0, 80.0);

fn substantial(window: &WindowInfo) -> bool {
    window.bounds.is_some_and(|(_, _, w, h)| w >= MIN_WINDOW.0 && h >= MIN_WINDOW.1)
}

/// One on-screen window, as the window server lists it.
struct WindowInfo {
    /// The window server's number for it.
    id: u32,
    pid: i32,
    layer: i64,
    bounds: Option<(f64, f64, f64, f64)>,
    owner: Option<String>,
    title: Option<String>,
    /// How solid it is, 0 to 1: a window at 0 is there and seen by nobody.
    alpha: f64,
}

/// Every on-screen window, front to back. No permission needed for owners and
/// bounds; titles need Screen Recording and are None without it.
fn on_screen_windows() -> Result<Vec<WindowInfo>> {
    server_windows(CGWindowListOption::OptionOnScreenOnly | CGWindowListOption::ExcludeDesktopElements)
}

/// The border round the screen while Jester works (native/jester-glow), as the window server names its owner. It comes
/// up as he begins, over every display, and is never what a press opened nor what's in front of anything.
const JESTER_GLOW: &str = "jester-glow";

/// The window server's list of windows, those `which` asks for, without Jester's border.
fn server_windows(which: CGWindowListOption) -> Result<Vec<WindowInfo>> {
    let list = CGWindowListCopyWindowInfo(which, 0)
        .ok_or("the window server returned no windows")?;
    let list: CFRetained<CFArray<CFDictionary<CFString, CFType>>> = unsafe { CFRetained::cast_unchecked(list) };
    let number = |dict: &CFDictionary<CFString, CFType>, key: &CFString| dict.get(key)?.downcast::<CFNumber>().ok()?.as_f64();
    let text = |dict: &CFDictionary<CFString, CFType>, key: &CFString| dict.get(key)?.downcast::<CFString>().ok().map(|s| s.to_string());
    let (layer_key, pid_key, owner_key, name_key, bounds_key, number_key, alpha_key) = unsafe {
        use objc2_core_graphics::{kCGWindowAlpha, kCGWindowBounds, kCGWindowLayer, kCGWindowName, kCGWindowNumber, kCGWindowOwnerName, kCGWindowOwnerPID};
        (kCGWindowLayer, kCGWindowOwnerPID, kCGWindowOwnerName, kCGWindowName, kCGWindowBounds, kCGWindowNumber, kCGWindowAlpha)
    };
    let mut windows = Vec::new();
    for window in list.iter() {
        let Some(pid) = number(&window, pid_key) else { continue };
        let owner = text(&window, owner_key);
        if owner.as_deref() == Some(JESTER_GLOW) {
            continue;
        }
        let bounds = window.get(bounds_key).and_then(|value| value.downcast::<CFDictionary>().ok()).and_then(|bounds| {
            let bounds: CFRetained<CFDictionary<CFString, CFType>> = unsafe { CFRetained::cast_unchecked(bounds) };
            let field = |name: &'static str| number(&bounds, &CFString::from_static_str(name));
            Some((field("X")?, field("Y")?, field("Width")?, field("Height")?))
        });
        windows.push(WindowInfo {
            id: number(&window, number_key).unwrap_or(0.0) as u32,
            pid: pid as i32,
            layer: number(&window, layer_key).unwrap_or(0.0) as i64,
            bounds,
            owner,
            title: text(&window, name_key),
            alpha: number(&window, alpha_key).unwrap_or(1.0),
        });
    }
    Ok(windows)
}

/// An ordinary window: on layer 0 (menus, the Dock and overlays sit above
/// it), and big enough to work in.
fn ordinary(window: &WindowInfo) -> bool {
    window.layer == 0 && substantial(window)
}

/// The app macOS has active, the one the keyboard goes to, read live through
/// accessibility. Not AppKit's record of it (NSWorkspace,
/// NSRunningApplication), which changes only when the main run loop turns,
/// and it never turns here: measured 2026-12-07, NSWorkspace still said
/// Chrome after Code had come forward. None without Accessibility.
fn active_pid() -> Option<i32> {
    let system = unsafe { AXUIElement::new_system_wide() };
    let app = attribute(&system, "AXFocusedApplication")?.downcast::<AXUIElement>().ok()?;
    pid(&app)
}

/// The window in front: the active app's front-most ordinary one. Not just
/// the first ordinary window listed: the list runs front to back across every
/// screen, and an app in full screen on one keeps windows over everyone's
/// (Chrome's toolbar strips, one of them 1512 × 81). With Chrome full screen
/// on the laptop, Code brought forward on the monitor was listed third, so
/// "move my VS Code window to the laptop" failed as "didn't come to the
/// front" when it had (2026-12-07). The first listed stands in when the
/// active app is unknown, skipped or has no ordinary window on screen.
/// `skip`: an app never counted (Jester's own windows).
fn front_of(windows: &[WindowInfo], active: Option<i32>, skip: Option<i32>) -> Option<&WindowInfo> {
    let counted = |window: &&WindowInfo| ordinary(window) && Some(window.pid) != skip;
    active.and_then(|active| windows.iter().filter(counted).find(|window| window.pid == active)).or_else(|| windows.iter().find(counted))
}

/// A window's app, named by the window server when the app has no name of its own.
fn app_of(window: &WindowInfo) -> Value {
    let mut app = app_info(window.pid);
    if app["name"].is_null() {
        app["name"] = json!(window.owner);
    }
    app
}

/// The window in front and its app (front_of). `top`: the app of the first
/// ordinary window listed, when that's another one: what's over everything,
/// as macOS's own dialogs are. `active`: the app macOS has active, when the
/// window given isn't its own. That app has no ordinary window on screen
/// (its last one closed, the desktop clicked, a menu-bar app's panel), so the
/// first window listed stands in for it; but the keyboard is still the
/// active app's, and a caller about to send keys has to know (host.js
/// frontApp: until 2026-12-11 it took the stand-in for the app in front).
pub fn frontmost() -> Result<Value> {
    let windows = on_screen_windows()?;
    let active = active_pid();
    let window = front_of(&windows, active, None).ok_or("no ordinary window is on screen")?;
    let bounds = window.bounds.map(|(x, y, w, h)| json!({ "x": x, "y": y, "w": w, "h": h }));
    let mut reply = json!({ "app": app_of(window), "window": { "title": window.title, "bounds": bounds } });
    if let Some(top) = windows.iter().find(|top| ordinary(top)).filter(|top| top.pid != window.pid) {
        reply["top"] = app_of(top);
    }
    if let Some(active) = active.filter(|&active| active != window.pid) {
        reply["active"] = app_info(active);
    }
    Ok(reply)
}

// ---------------------------------------------------------------------------
// Snapshots: the front window's controls, read for the assistant and acted on
// by number
// ---------------------------------------------------------------------------

/// Read in one call per element (AXUIElementCopyMultipleAttributeValues).
const SNAPSHOT_ATTRIBUTES: [&str; 13] = [
    "AXRole", "AXSubrole", "AXTitle", "AXDescription", "AXValue", "AXPlaceholderValue", "AXHelp", "AXEnabled", "AXFocused",
    "AXSelected", "AXPosition", "AXSize", "AXChildren",
];
/// What a snapshot with landmarks asks for besides, in the same round trip. Never asked for without them: a plain
/// snapshot is read as often as twice a step, and stays as quick as it was.
const LANDMARK_ATTRIBUTES: [&str; 8] = ["AXExpanded", "AXHasPopup", "AXElementBusy", "AXInvalid", "AXURL", "AXMinValue", "AXMaxValue", "AXTitleUIElement"];
/// How many elements a snapshot looks at, at most: a mail app's message list
/// alone can hold thousands.
const SNAPSHOT_VISITS: usize = 3000;

/// The last snapshot: its number, its elements by their numbers in it, and its window.
type Listed = (u64, Vec<CFRetained<AXUIElement>>, Option<CFRetained<AXUIElement>>);

thread_local! {
    static LISTED: std::cell::RefCell<Listed> = const { std::cell::RefCell::new((0, Vec::new(), None)) };
}

/// A role in the words both platforms share; None for what a snapshot leaves out.
fn role_name(role: &str, subrole: Option<&str>) -> Option<&'static str> {
    Some(match (role, subrole) {
        ("AXTextField", Some("AXSecureTextField")) => "password",
        ("AXTextField", Some("AXSearchField")) => "searchfield",
        ("AXTextField", _) => "textfield",
        ("AXTextArea", _) => "textarea",
        ("AXComboBox", _) => "combobox",
        ("AXButton", _) => "button",
        ("AXLink", _) => "link",
        ("AXCheckBox", Some("AXSwitch")) => "switch",
        ("AXCheckBox", _) => "checkbox",
        ("AXRadioButton", Some("AXTabButton")) | ("AXTab", _) => "tab",
        ("AXRadioButton", _) => "radio",
        ("AXPopUpButton" | "AXMenuButton", _) => "popup",
        ("AXMenuItem" | "AXMenuBarItem", _) => "menuitem",
        ("AXDisclosureTriangle", _) => "disclosure",
        ("AXSlider", _) => "slider",
        ("AXIncrementor", _) => "stepper",
        ("AXRow", _) => "row",
        ("AXHeading", _) => "heading",
        ("AXStaticText", _) => "text",
        _ => return None,
    })
}

/// Controls named by what's written inside them: that text isn't listed again.
const NAMED_BY_CONTENT: &[&str] = &["button", "link", "checkbox", "switch", "radio", "tab", "popup", "menuitem", "disclosure", "heading"];
const TEXT_INPUTS: &[&str] = &["textfield", "searchfield", "textarea", "combobox"];
/// Containers whose name tells the controls inside apart: a result's "Play" from the player's.
const CONTAINERS: &[&str] = &["AXGroup", "AXRow", "AXCell", "AXList", "AXTable", "AXOutline", "AXTabGroup", "AXToolbar", "AXSheet", "AXScrollArea"];

/// One element's attributes, from a single round trip to its app. `E` is a handle to an element: AXUIElement's, or in
/// the tests a number.
struct Read<E> {
    role: Option<String>,
    subrole: Option<String>,
    title: Option<String>,
    description: Option<String>,
    value: Option<CFRetained<CFType>>,
    placeholder: Option<String>,
    help: Option<String>,
    enabled: Option<bool>,
    focused: Option<bool>,
    selected: Option<bool>,
    frame: Option<(f64, f64, f64, f64)>,
    children: Vec<E>,
    /// With landmarks only.
    more: Option<Box<More>>,
}

/// `more`: the landmarks' attributes are among `names`, after the snapshot's own.
fn read_all(element: &AXUIElement, names: &CFArray<CFString>, more: bool) -> Option<Read<CFRetained<AXUIElement>>> {
    let mut values: *const CFArray = std::ptr::null();
    let error = unsafe {
        element.copy_multiple_attribute_values(names.as_opaque(), AXCopyMultipleAttributeOptions::empty(), NonNull::from(&mut values))
    };
    if error != AXError::Success || values.is_null() {
        return None;
    }
    let values: CFRetained<CFArray<CFType>> = unsafe { CFRetained::from_raw(NonNull::new_unchecked(values as *mut CFArray<CFType>)) };
    // An attribute the element doesn't have comes back as an AXValue holding the error.
    let at = |i: usize| values.get(i).filter(|value| value.downcast_ref::<AXValue>().is_none_or(|v| unsafe { v.r#type() } != AXValueType::AXError));
    let text = |i: usize| at(i).and_then(|value| text_value(&value));
    let flag = |i: usize| at(i).and_then(|value| value.downcast::<CFBoolean>().ok()).map(|value| value.as_bool());
    let point = at(10).and_then(|value| value.downcast::<AXValue>().ok()).and_then(|value| {
        let mut point = CGPoint { x: 0.0, y: 0.0 };
        unsafe { value.value(AXValueType::CGPoint, NonNull::from(&mut point).cast()) }.then_some(point)
    });
    let size = at(11).and_then(|value| value.downcast::<AXValue>().ok()).and_then(|value| {
        let mut size = CGSize { width: 0.0, height: 0.0 };
        unsafe { value.value(AXValueType::CGSize, NonNull::from(&mut size).cast()) }.then_some(size)
    });
    let children = at(12)
        .and_then(|value| value.downcast::<CFArray>().ok())
        .map(|array| {
            let array: CFRetained<CFArray<AXUIElement>> = unsafe { CFRetained::cast_unchecked(array) };
            (0..array.len()).filter_map(|i| array.get(i)).collect()
        })
        .unwrap_or_default();
    let first = SNAPSHOT_ATTRIBUTES.len();
    let number = |i: usize| at(i).and_then(|value| number_value(&value));
    // The words the app says are a control's name (AXTitleUIElement), for one with none of its own: another call or two.
    let nameless = text(2).is_none() && text(3).is_none();
    let more = more.then(|| {
        Box::new(More {
            expanded: flag(first),
            popup: flag(first + 1) == Some(true),
            busy: flag(first + 2) == Some(true),
            // "true", or what's wrong ("spelling", "grammar"), which is no mistake in a form.
            invalid: text(first + 3).as_deref() == Some("true"),
            url: at(first + 4).and_then(|value| value.downcast::<objc2_core_foundation::CFURL>().ok()).map(|url| url.string().to_string()),
            min: number(first + 5),
            max: number(first + 6),
            titled: at(first + 7).filter(|_| nameless).and_then(|value| value.downcast::<AXUIElement>().ok()).and_then(|words| string_attribute(&words, "AXValue").or_else(|| string_attribute(&words, "AXTitle"))),
            ..More::default()
        })
    });
    Some(Read {
        role: text(0),
        subrole: text(1),
        title: text(2),
        description: text(3),
        value: at(4),
        placeholder: text(5),
        help: text(6),
        enabled: flag(7),
        focused: flag(8),
        selected: flag(9),
        frame: point.zip(size).map(|(point, size)| (point.x, point.y, size.width, size.height)),
        children,
        more,
    })
}

/// How many of something an element lists (its rows), counted without fetching them.
fn count_of(element: &AXUIElement, name: &str) -> Option<usize> {
    let mut count: isize = 0;
    let error = unsafe { element.attribute_value_count(&CFString::from_str(name), NonNull::from(&mut count)) };
    (error == AXError::Success).then_some(count.max(0) as usize)
}

/// Reads elements for walk(): plainly, or (`more`) with what landmarks are made of.
struct Reader {
    plain: CFRetained<CFArray<CFString>>,
    more: CFRetained<CFArray<CFString>>,
}

impl Reader {
    fn new() -> Self {
        let plain = SNAPSHOT_ATTRIBUTES.map(CFString::from_static_str);
        let more: Vec<_> = SNAPSHOT_ATTRIBUTES.iter().chain(&LANDMARK_ATTRIBUTES).map(|name| CFString::from_static_str(name)).collect();
        Reader { plain: CFArray::from_retained_objects(&plain), more: CFArray::from_retained_objects(&more) }
    }

    /// An app that won't answer for the landmarks' attributes is asked again as it always was: what a snapshot lists
    /// is never less for having asked for more.
    fn read(&self, element: &AXUIElement, more: bool) -> Option<Read<CFRetained<AXUIElement>>> {
        let Some(mut node) = more.then(|| read_all(element, &self.more, true)).flatten() else { return read_all(element, &self.plain, false) };
        if matches!(node.role.as_deref(), Some("AXTable" | "AXOutline" | "AXBrowser")) {
            if let Some(more) = node.more.as_mut() {
                more.rows = count_of(element, "AXRows");
                more.columns = count_of(element, "AXColumns");
            }
        }
        Some(node)
    }
}

fn text_value(value: &CFType) -> Option<String> {
    let text = value.downcast_ref::<CFString>()?.to_string();
    let text = text.split_whitespace().collect::<Vec<_>>().join(" ");
    (!text.is_empty()).then_some(text)
}

fn number_value(value: &CFType) -> Option<f64> {
    value.downcast_ref::<CFNumber>().and_then(|number| number.as_f64()).or_else(|| value.downcast_ref::<CFBoolean>().map(|flag| if flag.as_bool() { 1.0 } else { 0.0 }))
}

fn clip(text: &str, chars: usize) -> String {
    text.chars().take(chars).collect()
}

/// One listed element, as the assistant reads it.
fn entry<E>(id: usize, role: &str, label: Option<String>, node: &Read<E>, depth: usize) -> Value {
    let mut entry = json!({ "id": id, "role": role, "depth": depth });
    if let Some(label) = label {
        entry["label"] = json!(clip(&label, 120));
    }
    // A password field's contents are never read.
    if role != "password" {
        if let Some(value) = node.value.as_deref() {
            if TEXT_INPUTS.contains(&role) {
                if let Some(text) = text_value(value) {
                    entry["value"] = json!(clip(&text, 200));
                }
            } else if ["checkbox", "switch", "radio"].contains(&role) {
                if let Some(number) = number_value(value) {
                    entry["checked"] = json!(number != 0.0);
                }
            } else if ["slider", "stepper"].contains(&role) {
                if let Some(number) = number_value(value) {
                    entry["value"] = json!(number);
                }
            }
        }
    }
    if let Some(placeholder) = &node.placeholder {
        entry["placeholder"] = json!(clip(placeholder, 80));
    }
    if node.enabled == Some(false) {
        entry["disabled"] = json!(true);
    }
    if node.focused == Some(true) {
        entry["focused"] = json!(true);
    }
    if node.selected == Some(true) {
        entry["selected"] = json!(true);
    }
    if let Some((x, y, w, h)) = node.frame {
        entry["frame"] = json!({ "x": x.round(), "y": y.round(), "w": w.round(), "h": h.round() });
    }
    entry
}

/// Notes the section a short-labelled control is in, unless its label says it already.
fn section(entry: &mut Value, context: &Option<String>) {
    let Some(context) = context else { return };
    let label = entry.get("label").and_then(Value::as_str).unwrap_or("").to_lowercase();
    if label.split_whitespace().count() <= 3 && !label.contains(&context.to_lowercase()) {
        entry["in"] = json!(clip(context, 60));
    }
}

struct Walked<E> {
    elements: Vec<Value>,
    handles: Vec<E>,
    truncated: bool,
    /// A Chromium page whose tree isn't built yet: an empty web area.
    unbuilt: bool,
    /// A web area with something in it: a Chromium window's page, built.
    web_content: bool,
    visits: usize,
    /// With `debug`: (depth, role, children) for every element looked at.
    visited: Option<Vec<Value>>,
    /// With landmarks asked for: them, and whether time ran out (`partial`).
    landmarks: Option<(Vec<Value>, bool)>,
}

/// Where the walk is: the listed control it's inside, the named section it's in and, for landmarks, the region and
/// whether that's a password field, of which nothing within is noted.
#[derive(Clone, Default)]
struct Spot {
    inside: Option<usize>,
    context: Option<String>,
    region: Option<&'static str>,
    secret: bool,
}

/// What landmarks are read with.
struct MarksWanted {
    budget: Duration,
    /// The button Return presses (AXDefaultButton), by its identity.
    main_button: Option<u64>,
}

/// Whether an accessibility frame and a window-server frame are the same
/// window, allowing for a window just shown, which the server lists at 90%.
fn same_window(frame: Option<(f64, f64, f64, f64)>, bounds: (f64, f64, f64, f64)) -> bool {
    let Some((x, y, w, h)) = frame else { return false };
    let (bx, by, bw, bh) = bounds;
    let (cx, cy) = (x + w / 2.0, y + h / 2.0);
    cx >= bx && cx <= bx + bw && cy >= by && cy <= by + bh && (w - bw).abs() <= bw * 0.15 && (h - bh).abs() <= bh * 0.15
}

/// The app's window the user sees: its front-most one on screen. An app in
/// the background has no focused window, and its first one may be hidden.
/// The error says what was compared, for a window that can't be found.
fn visible_window(app: &AXUIElement, pid: i32) -> Result<CFRetained<AXUIElement>> {
    let windows: Vec<CFRetained<AXUIElement>> = attribute(app, "AXWindows")
        .and_then(|value| value.downcast::<CFArray>().ok())
        .map(|array| {
            let array: CFRetained<CFArray<AXUIElement>> = unsafe { CFRetained::cast_unchecked(array) };
            (0..array.len()).filter_map(|i| array.get(i)).collect()
        })
        .unwrap_or_default();
    // Its windows on screen, front to back, tooltips and popovers left out.
    let shown: Vec<(f64, f64, f64, f64)> = on_screen_windows()?
        .into_iter()
        .filter(|window| window.pid == pid && window.layer == 0 && substantial(window))
        .filter_map(|window| window.bounds)
        .collect();
    let focused = ["AXFocusedWindow", "AXMainWindow"].iter().find_map(|name| attribute(app, name)?.downcast::<AXUIElement>().ok());
    let frames: Vec<_> = windows
        .iter()
        .map(|window| (string_attribute(window, "AXRole"), string_attribute(window, "AXSubrole"), string_attribute(window, "AXTitle"), frame_rect(window)))
        .collect();
    let showing = |window: &CFRetained<AXUIElement>| shown.iter().any(|&bounds| same_window(frame_rect(window), bounds));
    // The focused window if it's on screen; else the front-most one that is;
    // else (nothing matches what's drawn, say mid-animation) the focused one
    // anyway, or whatever the app lists first.
    let found = focused
        .clone()
        .filter(|window| shown.is_empty() || showing(window))
        .or_else(|| shown.iter().find_map(|&bounds| windows.iter().find(|window| same_window(frame_rect(window), bounds)).cloned()))
        .or(focused)
        .or_else(|| windows.first().cloned());
    found.ok_or_else(|| format!("the app has no window to read (on screen: {shown:?}; its windows: {frames:?})"))
}

/// An element's identity (CFHash, as CFEqual compares them), to visit each once.
fn identity(element: &AXUIElement) -> u64 {
    use std::hash::{Hash, Hasher};
    let mut hasher = std::collections::hash_map::DefaultHasher::new();
    let cf: &CFType = element;
    cf.hash(&mut hasher);
    hasher.finish()
}

/// The window's elements in reading order, depth first. With `wanted`, its landmarks beside them: a list of their own,
/// so `elements` is the same, to the letter, with and without (the approval guards count in it and measure distance by
/// it), whatever was read for them and whenever their time ran out. A tree of any handle, with `key` its identity and
/// `read` what's read of it (`more`: with the landmarks' attributes).
fn walk<E: Clone>(root: &E, bounds: Option<(f64, f64, f64, f64)>, key: impl Fn(&E) -> u64, read: impl Fn(&E, bool) -> Option<Read<E>>, limit: usize, debug: bool, wanted: Option<&MarksWanted>) -> Walked<E> {
    let mut walked = Walked {
        elements: Vec::new(),
        handles: Vec::new(),
        truncated: false,
        unbuilt: false,
        web_content: false,
        visits: 0,
        visited: debug.then(Vec::new),
        landmarks: None,
    };
    let mut marks = wanted.map(|wanted| Marks::new(bounds, wanted.budget));
    let mut stack = vec![(root.clone(), 0usize, Spot::default())];
    // Some apps' trees list an element under two parents; each is read once.
    let mut seen = HashSet::new();
    while let Some((element, depth, spot)) = stack.pop() {
        let Spot { inside, context, region, secret } = spot;
        if walked.visits >= SNAPSHOT_VISITS || walked.elements.len() >= limit {
            walked.truncated = true;
            break;
        }
        let itself = key(&element);
        if !seen.insert(itself) {
            continue;
        }
        walked.visits += 1;
        let marking = marks.as_mut().is_some_and(Marks::open);
        let Some(mut node) = read(&element, marking) else { continue };
        // Scrolled out of view, or on a hidden tab: neither it nor what's in it.
        if let (Some((x, y, w, h)), Some((bx, by, bw, bh))) = (node.frame, bounds) {
            if w > 0.0 && h > 0.0 && (x + w < bx || y + h < by || x > bx + bw || y > by + bh) {
                continue;
            }
        }
        let role = node.role.as_deref().unwrap_or("");
        if let Some(visited) = walked.visited.as_mut() {
            visited.push(json!([depth, role, node.children.len()]));
        }
        if role == "AXWebArea" {
            if node.children.is_empty() {
                walked.unbuilt = true;
            } else {
                walked.web_content = true;
            }
        }
        let mut owner = inside;
        let label = node.title.clone().or_else(|| node.description.clone());
        // A named container names the section for everything inside it.
        let inner = if CONTAINERS.contains(&role) && label.is_some() { label.clone() } else { context.clone() };
        let name = role_name(role, node.subrole.as_deref());
        let listed_before = walked.elements.len();
        if let Some(name) = name {
            if name == "text" {
                let text = label.clone().or_else(|| node.value.as_deref().and_then(text_value));
                match (text, inside) {
                    // Text inside a control is its name, if it has none of its own.
                    (Some(text), Some(index)) => {
                        if walked.elements[index].get("label").is_none() {
                            walked.elements[index]["label"] = json!(clip(&text, 120));
                        }
                    }
                    (Some(text), None) => {
                        walked.elements.push(entry(walked.elements.len(), name, Some(text), &node, depth));
                        walked.handles.push(element.clone());
                    }
                    (None, _) => {}
                }
            } else {
                if NAMED_BY_CONTENT.contains(&name) {
                    owner = Some(walked.elements.len());
                }
                let mut listed = entry(walked.elements.len(), name, label.clone().or_else(|| node.help.clone()), &node, depth);
                // A row is a section itself; anything else may sit in one.
                if role != "AXRow" {
                    section(&mut listed, &context);
                }
                walked.elements.push(listed);
                walked.handles.push(element.clone());
            }
        }
        let mut region_inside = region;
        let mut secret_inside = secret;
        if let Some(marks) = marks.as_mut().filter(|_| marking) {
            // The root's own subrole counts (a dialog is a window of its own), but no place: it is the window.
            let place = if depth == 0 { None } else { node.frame };
            region_inside = region_of(role, node.subrole.as_deref(), label.as_deref(), place, bounds, region);
            secret_inside = secret || name == Some("password");
            if !secret {
                let value = node.value.as_deref();
                marks.note(Noted {
                    role,
                    subrole: node.subrole.as_deref(),
                    named: name,
                    id: (walked.elements.len() > listed_before).then_some(listed_before),
                    inside,
                    label: label.or_else(|| node.help.clone()),
                    // Read, as it always was, with the rest: a password's goes no further than here.
                    words: value.filter(|_| name != Some("password")).and_then(text_value),
                    number: value.filter(|_| name != Some("password")).and_then(number_value),
                    placeholder: node.placeholder.clone(),
                    enabled: node.enabled,
                    focused: node.focused,
                    selected: node.selected,
                    frame: node.frame,
                    region: region_inside,
                    section: context.clone(),
                    children: node.children.len(),
                    main_button: wanted.and_then(|wanted| wanted.main_button) == Some(itself),
                    more: node.more.as_deref(),
                });
            }
        }
        // Reversed, so the stack hands them back in order.
        for child in std::mem::take(&mut node.children).into_iter().rev() {
            stack.push((child, depth + 1, Spot { inside: owner, context: inner.clone(), region: region_inside, secret: secret_inside }));
        }
    }
    walked.landmarks = marks.map(|marks| marks.finish(&walked.elements));
    walked
}

/// A window walked (walk), as accessibility has it.
fn walk_window(window: &CFRetained<AXUIElement>, reader: &Reader, limit: usize, debug: bool, landmarks: Option<Duration>) -> Walked<CFRetained<AXUIElement>> {
    let wanted = landmarks.map(|budget| MarksWanted {
        budget,
        main_button: attribute(window, "AXDefaultButton").and_then(|button| button.downcast::<AXUIElement>().ok()).map(|button| identity(&button)),
    });
    walk(window, frame_rect(window), |element| identity(element), |element, more| reader.read(element, more), limit, debug, wanted.as_ref())
}

/// The reply with the landmarks put in, when they were asked for: `landmarks`, and `partial` when time ran out before
/// the end of the window. Asked for or not, nothing else in it changes.
fn with_landmarks(mut reply: Value, landmarks: Option<(Vec<Value>, bool)>) -> Value {
    if let Some((list, partial)) = landmarks {
        reply["landmarks"] = Value::Array(list);
        if partial {
            reply["partial"] = json!(true);
        }
    }
    reply
}

/// The controls in the front window (or `pid`'s), numbered for `act`. With
/// `panel`, what the menu-bar icon last pressed opened is read instead.
/// With `desktop`, the desktop's icons are read instead (desktop_snapshot); and they're what's read, unasked, when
/// the desktop is what's in front: no ordinary window is on screen (every app hidden or minimized), or Finder is
/// active with no window of its own showing (the desktop was clicked). Until 2026-12-17 both failed ("no ordinary
/// window is on screen", "the app has no window to read"), or read some other app's window in its place.
/// With `landmarks` (how long they may take), what else is there comes beside the controls: landmarks.rs.
#[allow(clippy::too_many_arguments)]
pub fn snapshot(pid: Option<i32>, exclude: Option<i32>, limit: usize, debug: bool, panel: bool, peek: bool, desktop: bool, landmarks: Option<Duration>) -> Result<Value> {
    if !unsafe { AXIsProcessTrusted() } {
        return Err("Accessibility permission has not been granted".into());
    }
    if panel {
        return panel_snapshot(limit, debug, peek, landmarks);
    }
    if desktop {
        return desktop_snapshot(limit, peek, landmarks.is_some());
    }
    let started = Instant::now();
    let pid = match pid {
        Some(pid) => pid,
        None => {
            let windows = on_screen_windows()?;
            let active = active_pid();
            let bare_finder = active.filter(|&active| Some(active) != exclude && is_finder(active)).is_some_and(|finder| !windows.iter().any(|window| window.pid == finder && ordinary(window)));
            match front_of(&windows, active, exclude) {
                Some(_) if bare_finder => return desktop_snapshot(limit, peek, landmarks.is_some()),
                Some(window) => window.pid,
                None => return desktop_snapshot(limit, peek, landmarks.is_some()).map_err(|_| "no ordinary window is on screen".to_string()),
            }
        }
    };
    // Set on the system-wide element, this bounds every app's replies.
    unsafe { AXUIElement::new_system_wide().set_messaging_timeout(AX_TIMEOUT_S) };
    let (asked, _) = wake_tree(pid);
    let app = unsafe { AXUIElement::new_application(pid) };
    let window = match visible_window(&app, pid) {
        Ok(window) => window,
        // Finder with no window of its own to read: what it shows is the desktop.
        Err(err) if is_finder(pid) => return desktop_snapshot(limit, peek, landmarks.is_some()).map_err(|_| err),
        Err(err) => return Err(err),
    };
    let reader = Reader::new();
    let chromium = chromium_based(pid);
    let mut walked = walk_window(&window, &reader, limit, debug, landmarks);
    // A Chromium app builds its tree a moment after first being asked: until
    // then its page is missing from the window, or an empty web area.
    while (walked.unbuilt || (chromium && !walked.web_content)) && asked.elapsed() < WAKE_TIME {
        std::thread::sleep(WAKE_POLL);
        walked = walk_window(&window, &reader, limit, debug, landmarks);
    }
    // Still not built: what's drawn of the page isn't in the read (a picture can't black out its fields).
    let unbuilt = walked.unbuilt || (chromium && !walked.web_content);
    let number = (!peek).then(|| list(walked.handles, window.clone()));
    let reply = json!({
        "snapshot": number,
        "app": app_info(pid),
        "window": { "title": string_attribute(&window, "AXTitle"), "frame": frame(&window), "id": window_number(&window) },
        "elements": walked.elements,
        "truncated": walked.truncated,
        "unbuilt": unbuilt,
        "visits": walked.visits,
        "visited": walked.visited,
        "ms": started.elapsed().as_millis() as u64,
    });
    Ok(with_landmarks(reply, walked.landmarks))
}

// ---------------------------------------------------------------------------
// The desktop: Finder's icons, read as a window's controls are
// ---------------------------------------------------------------------------

/// Finder's bundle id: the desktop's icons are its.
const FINDER: &str = "com.apple.finder";

fn is_finder(pid: i32) -> bool {
    NSRunningApplication::runningApplicationWithProcessIdentifier(pid).and_then(|app| app.bundleIdentifier()).is_some_and(|id| id.to_string() == FINDER)
}

/// Finder's process, the one last found looked at first: it seldom changes, and finding it looks at every process.
fn finder_pid() -> Option<i32> {
    use std::sync::atomic::{AtomicI32, Ordering};
    static LAST: AtomicI32 = AtomicI32::new(0);
    let last = LAST.load(Ordering::Relaxed);
    if last > 0 && is_finder(last) {
        return Some(last);
    }
    let found = all_pids().ok()?.into_iter().find(|&pid| is_finder(pid))?;
    LAST.store(found, Ordering::Relaxed);
    Some(found)
}

/// The main screen's frame, in points.
fn main_screen() -> (f64, f64, f64, f64) {
    let bounds = objc2_core_graphics::CGDisplayBounds(objc2_core_graphics::CGMainDisplayID());
    (bounds.origin.x, bounds.origin.y, bounds.size.width, bounds.size.height)
}

/// Finder's desktop, one a screen: its scroll area (described "desktop", which isn't one of Finder's AXWindows) and
/// the group of icons in it (AXIsDesktop; its AXSelectedChildren is what's selected there). Probed on the user's
/// Mac (macOS 26), 2026-12-17.
fn desktop_groups(app: &AXUIElement) -> Vec<(CFRetained<AXUIElement>, CFRetained<AXUIElement>)> {
    let role = |element: &AXUIElement| string_attribute(element, "AXRole").unwrap_or_default();
    children(app)
        .into_iter()
        .filter(|kid| role(kid) == "AXScrollArea")
        .filter_map(|area| {
            let group = children(&area).into_iter().find(|kid| role(kid) == "AXGroup")?;
            let flagged = attribute(&group, "AXIsDesktop").and_then(|value| number_value(&value)).is_some_and(|flag| flag != 0.0);
            let described = string_attribute(&area, "AXDescription").is_some_and(|words| words.eq_ignore_ascii_case("desktop"));
            (flagged || described).then_some((area, group))
        })
        .collect()
}

/// One desktop icon as a snapshot lists it: a "file" or a "folder" by its name (the file's own, its extension
/// with it, when Finder shows the name without), where it is, and where that is on its screen (`place`), for "the
/// documents on the right side". Things with no name (macOS 26's desktop widgets) aren't listed.
fn desktop_item(icon: &AXUIElement, id: usize, screen: (f64, f64, f64, f64)) -> Option<Value> {
    let (label, folder) = icon_name(icon)?;
    let mut item = json!({ "id": id, "role": if folder { "folder" } else { "file" }, "label": label, "depth": 1 });
    if let Some(frame) = frame_rect(icon) {
        let (x, y, w, h) = frame;
        item["frame"] = json!({ "x": x.round(), "y": y.round(), "w": w.round(), "h": h.round() });
        item["place"] = json!(crate::protocol::place_in(frame, screen));
    }
    if bool_attribute(icon, "AXSelected") == Some(true) {
        item["selected"] = json!(true);
    }
    Some(item)
}

/// A desktop icon's name as a snapshot lists it (the file's own, its extension with it, when Finder shows the name
/// without), and whether it's a folder. None for what has no name (macOS 26's desktop widgets).
fn icon_name(icon: &AXUIElement) -> Option<(String, bool)> {
    let shown = string_attribute(icon, "AXTitle").or_else(|| string_attribute(icon, "AXFilename"))?;
    let url = attribute(icon, "AXURL").and_then(|value| value.downcast::<objc2_core_foundation::CFURL>().ok());
    let folder = url.as_ref().is_some_and(|url| url.has_directory_path());
    let file_name = url.as_ref().and_then(|url| url.last_path_component()).map(|name| name.to_string()).filter(|name| name.starts_with(&shown));
    Some((clip(&file_name.unwrap_or(shown), 120), folder))
}

// ---- desktopAt and the desktop's visible frame (the arranger): begin ----
/// The Dock's process, the one last found looked at first (as finder_pid).
fn dock_pid() -> Option<i32> {
    use std::sync::atomic::{AtomicI32, Ordering};
    static LAST: AtomicI32 = AtomicI32::new(0);
    let is_dock = |pid: i32| NSRunningApplication::runningApplicationWithProcessIdentifier(pid).and_then(|app| app.bundleIdentifier()).is_some_and(|id| id.to_string() == "com.apple.dock");
    let last = LAST.load(Ordering::Relaxed);
    if last > 0 && is_dock(last) {
        return Some(last);
    }
    let found = all_pids().ok()?.into_iter().find(|&pid| is_dock(pid))?;
    LAST.store(found, Ordering::Relaxed);
    Some(found)
}

/// `--visible-frame`: the main screen (the one the menu bar starts on, NSScreen.screens' first, CGMainDisplayID's)
/// as AppKit has it, its whole frame and its visibleFrame (less the menu bar and the Dock), bottom-left origin, a
/// line of JSON: {"frame":[x,y,w,h],"visible":[x,y,w,h]}. NSScreen is the main thread's, and the driver's main
/// thread reads stdin, so it's asked of a moment's process of its own (visible_screen). Read only.
pub fn print_visible_frame() -> i32 {
    use objc2::MainThreadMarker;
    use objc2_app_kit::NSScreen;
    let Some(mtm) = MainThreadMarker::new() else { return 1 };
    let Some(first) = NSScreen::screens(mtm).firstObject() else { return 1 };
    let (frame, visible) = (first.frame(), first.visibleFrame());
    let rect = |r: CGRect| json!([r.origin.x, r.origin.y, r.size.width, r.size.height]);
    watch_line(&json!({ "frame": rect(frame), "visible": rect(visible) }));
    0
}

/// NSScreen's visibleFrame for the main screen, in the driver's top-left points (protocol.rs appkit_visible), from
/// `--visible-frame`, kept a moment (an arrangement reads the desktop after every drop). None when it can't be had.
fn appkit_visible_screen() -> Option<(f64, f64, f64, f64)> {
    type Kept = Option<(Instant, (f64, f64, f64, f64))>;
    static KEPT: Mutex<Kept> = Mutex::new(None);
    if let Some((at, frame)) = *KEPT.lock().ok()? {
        if at.elapsed() < Duration::from_secs(3) {
            return Some(frame);
        }
    }
    let out = std::process::Command::new(std::env::current_exe().ok()?).arg("--visible-frame").stdin(std::process::Stdio::null()).stderr(std::process::Stdio::null()).output().ok()?;
    if !out.status.success() {
        return None;
    }
    let reply: Value = serde_json::from_slice(&out.stdout).ok()?;
    let four = |key: &str| -> Option<(f64, f64, f64, f64)> {
        let parts: Vec<f64> = reply[key].as_array()?.iter().filter_map(Value::as_f64).collect();
        (parts.len() == 4).then(|| (parts[0], parts[1], parts[2], parts[3]))
    };
    let frame = crate::protocol::appkit_visible(four("frame")?, four("visible")?)?;
    *KEPT.lock().ok()? = Some((Instant::now(), frame));
    Some(frame)
}

/// The main screen less the menu bar and the Dock: NSScreen's visibleFrame (appkit_visible_screen); failing that,
/// worked out live (protocol.rs visible_frame): the menu bar from the window server's list (its layer, 24, at the
/// screen's top), the Dock from its own accessibility (its list of icons).
fn visible_screen(screen: (f64, f64, f64, f64)) -> (f64, f64, f64, f64) {
    if let Some(frame) = appkit_visible_screen() {
        return frame;
    }
    let (sx, sy, sw, _) = screen;
    let menu_bottom = on_screen_windows()
        .ok()
        .and_then(|windows| windows.iter().filter(|window| window.layer == 24).filter_map(|window| window.bounds).filter(|&(x, y, w, _)| (y - sy).abs() < 1.0 && x < sx + sw && x + w > sx && w >= sw * 0.5).map(|(_, y, _, h)| y + h).reduce(f64::max));
    let dock = dock_pid().and_then(|pid| {
        let app = with_timeout(unsafe { AXUIElement::new_application(pid) });
        children(&app).into_iter().find(|kid| string_attribute(kid, "AXRole").as_deref() == Some("AXList")).and_then(|list| frame_rect(&list))
    });
    crate::protocol::visible_frame(screen, menu_bottom, dock)
}

/// The desktop's group of icons (AXIsDesktop, or the one in the scroll area described "desktop"; desktop_groups).
fn is_desktop_group(element: &AXUIElement) -> bool {
    string_attribute(element, "AXRole").as_deref() == Some("AXGroup")
        && (attribute(element, "AXIsDesktop").and_then(|value| number_value(&value)).is_some_and(|flag| flag != 0.0)
            || parent(element).is_some_and(|area| string_attribute(&area, "AXRole").as_deref() == Some("AXScrollArea") && string_attribute(&area, "AXDescription").is_some_and(|words| words.eq_ignore_ascii_case("desktop"))))
}

/// Whether a point is the desktop itself, as a mouse there would reach it, and the desktop icon there if any: macOS's
/// own hit test (the window a click would go to: click-through overlays aren't it, the Dock, a menu, a widget or any
/// window is). For the arranger, which drops an icon only where the desktop is, and on no other icon: dropped on a
/// folder a file goes into it, on an app it opens, in a Finder window it moves there. Read only.
pub fn desktop_at(x: f64, y: f64) -> Result<Value> {
    if !unsafe { AXIsProcessTrusted() } {
        return Err("Accessibility permission has not been granted".into());
    }
    let element = match element_under(x, y, &mut None) {
        Ok(element) => element,
        Err(_) => return Ok(json!({ "desktop": false, "over": null, "icon": null })),
    };
    let owner = pid(&element);
    if !owner.is_some_and(is_finder) || !on_desktop(&element) {
        let app = owner.map(app_info).and_then(|app| app["name"].as_str().map(str::to_string));
        let window = window_title(&element).filter(|title| !title.is_empty());
        return Ok(json!({ "desktop": false, "over": app, "window": window, "icon": null }));
    }
    // The icon under it: the element, or what it's in, that sits in the desktop's group.
    let mut at = Some(element.clone());
    let mut icon = None;
    for _ in 0..6 {
        let Some(here) = at else { break };
        let Some(up) = parent(&here) else { break };
        if is_desktop_group(&up) {
            icon = icon_name(&here).map(|(name, _)| name);
            break;
        }
        at = Some(up);
    }
    Ok(json!({ "desktop": true, "icon": icon }))
}
// ---- desktopAt: end ----

/// Whether a Finder element is its desktop, or in it (an icon, the icons' group): walked up to the desktop's scroll
/// area, or to anything that isn't, a window or the app.
fn on_desktop(element: &AXUIElement) -> bool {
    let mut at = Some(unsafe { CFRetained::retain(NonNull::from(element)) });
    for _ in 0..8 {
        let Some(here) = at else { return false };
        match string_attribute(&here, "AXRole").as_deref() {
            Some("AXScrollArea") if string_attribute(&here, "AXDescription").is_some_and(|words| words.eq_ignore_ascii_case("desktop")) => return true,
            Some("AXWindow" | "AXApplication" | "AXSheet" | "AXDrawer") | None => return false,
            _ => {}
        }
        if attribute(&here, "AXIsDesktop").and_then(|value| number_value(&value)).is_some_and(|flag| flag != 0.0) {
            return true;
        }
        at = parent(&here);
    }
    false
}

/// The desktop's icons, numbered for `act` and `selectMany` as a window's controls are: Finder's, wherever windows
/// lie over them. Its "window" is the main screen, titled "Desktop".
fn desktop_snapshot(limit: usize, peek: bool, landmarks: bool) -> Result<Value> {
    let started = Instant::now();
    let pid = finder_pid().ok_or("Finder isn't running, so the desktop can't be read")?;
    unsafe { AXUIElement::new_system_wide().set_messaging_timeout(AX_TIMEOUT_S) };
    let app = with_timeout(unsafe { AXUIElement::new_application(pid) });
    let groups = desktop_groups(&app);
    let root = groups.first().map(|(area, _)| area.clone()).ok_or("the desktop's icons can't be read (Finder may be set not to show them)")?;
    let screen = main_screen();
    let (mut elements, mut handles, mut truncated, mut visits) = (Vec::new(), Vec::new(), false, 0usize);
    'screens: for (area, group) in &groups {
        let bounds = frame_rect(area).unwrap_or(screen);
        for icon in children(group) {
            if elements.len() >= limit {
                truncated = true;
                break 'screens;
            }
            visits += 1;
            if let Some(item) = desktop_item(&icon, elements.len(), bounds) {
                elements.push(item);
                handles.push(icon);
            }
        }
    }
    let number = (!peek).then(|| list(handles, root));
    let (x, y, w, h) = screen;
    // Where icons can go on the main screen: less the menu bar and the Dock (the arranger's).
    let (vx, vy, vw, vh) = visible_screen(screen);
    // An icon is all its landmark is: its kind besides, and that it's in the middle of things.
    let marks = landmarks.then(|| {
        let mark = |item: &Value| {
            let mut mark = item.clone();
            mark["kind"] = json!("file");
            mark["region"] = json!("main");
            if let Some(mark) = mark.as_object_mut() {
                mark.remove("depth");
            }
            mark
        };
        (elements.iter().map(mark).collect::<Vec<_>>(), false)
    });
    let reply = json!({
        "snapshot": number,
        "desktop": true,
        "app": app_info(pid),
        "window": { "title": "Desktop", "frame": { "x": x, "y": y, "w": w, "h": h }, "id": null },
        "visible": { "x": vx, "y": vy, "w": vw, "h": vh },
        "elements": elements,
        "truncated": truncated,
        "unbuilt": false,
        "visits": visits,
        "ms": started.elapsed().as_millis() as u64,
    });
    Ok(with_landmarks(reply, marks))
}

/// A read numbered for `act`: its elements are the ones acted on from now.
fn list(handles: Vec<CFRetained<AXUIElement>>, root: CFRetained<AXUIElement>) -> u64 {
    LISTED.with(|listed| {
        let mut listed = listed.borrow_mut();
        listed.0 += 1;
        listed.1 = handles;
        listed.2 = Some(root);
        listed.0
    })
}

fn perform(element: &AXUIElement, name: &str) -> AXError {
    unsafe { element.perform_action(&CFString::from_str(name)) }
}

fn set_attribute(element: &AXUIElement, name: &str, to: &CFType) -> AXError {
    unsafe { element.set_attribute_value(&CFString::from_str(name), to) }
}

fn settable(element: &AXUIElement, name: &str) -> bool {
    let mut flag: u8 = 0;
    let error = unsafe { element.is_attribute_settable(&CFString::from_str(name), NonNull::from(&mut flag)) };
    error == AXError::Success && flag != 0
}

fn parent(element: &AXUIElement) -> Option<CFRetained<AXUIElement>> {
    attribute(element, "AXParent")?.downcast::<AXUIElement>().ok()
}

/// At most this many of an element's children are looked at.
const CHILDREN: usize = 400;

fn children(element: &AXUIElement) -> Vec<CFRetained<AXUIElement>> {
    attribute(element, "AXChildren")
        .and_then(|value| value.downcast::<CFArray>().ok())
        .map(|array| {
            let array: CFRetained<CFArray<AXUIElement>> = unsafe { CFRetained::cast_unchecked(array) };
            (0..array.len().min(CHILDREN)).filter_map(|i| array.get(i)).collect()
        })
        .unwrap_or_default()
}

/// Whether an element is part of a web page. A page doesn't notice a value
/// set through accessibility (its scripts never hear of it), so text for one
/// is typed instead.
fn in_web_page(element: &AXUIElement) -> bool {
    let mut current = Some(element.retain());
    for _ in 0..40 {
        let Some(node) = current else { return false };
        if string_attribute(&node, "AXRole").as_deref() == Some("AXWebArea") {
            return true;
        }
        current = parent(&node);
    }
    false
}

/// An element's whole value, as text (a password field's is never read).
fn full_value(element: &AXUIElement) -> Option<String> {
    let value = attribute(element, "AXValue")?;
    value.downcast_ref::<CFString>().map(|text| text.to_string()).or_else(|| number_value(&value).map(|number| number.to_string()))
}

/// Waits up to a second for a field's value to be as wanted: an app that
/// answered late (kAXErrorCannotComplete) still applies what it was sent.
fn value_settles(element: &AXUIElement, want: impl Fn(&str) -> bool) -> (String, bool) {
    let mut now = String::new();
    for look in 0..10 {
        if look > 0 {
            std::thread::sleep(Duration::from_millis(100));
        }
        now = full_value(element).unwrap_or_default();
        if want(&now) {
            return (now, true);
        }
    }
    (now, false)
}

/// What a value write came to: landed, not as asked, or (no answer in time,
/// and not seen since) unknown — which is never "failed": typing it again
/// could put it in twice.
fn written(element: &AXUIElement, error: AXError, want: impl Fn(&str) -> bool) -> Result<Value> {
    match error {
        AXError::Success => {
            let now = full_value(element).unwrap_or_default();
            let landed = want(&now);
            Ok(json!({ "value": clip(&now, 2000), "landed": landed }))
        }
        AXError::CannotComplete => match value_settles(element, want) {
            (now, true) => Ok(json!({ "value": clip(&now, 2000), "landed": true })),
            _ => Ok(json!({ "busy": true, "landed": null })),
        },
        error => Err(format!("couldn't set its value (AXError {})", error.0)),
    }
}

/// Controls that hold a number and go up and down.
const NUMBER_ROLES: &[&str] = &["AXSlider", "AXIncrementor"];

fn number_attribute(element: &AXUIElement, name: &str) -> Option<f64> {
    let value = attribute(element, name)?;
    // A stepper may say its number as words.
    number_value(&value).or_else(|| text_value(&value)?.parse().ok())
}

/// A slider or a stepper set to a number or a percent of its range ("7", "10%"), and read back: {value, landed}.
/// Until 2026-12-24 nothing could set one ("turn the brightness to 10%" always failed): the value was written as words,
/// which no slider takes, and no action used its steps. Told its number where it takes one; else, and where that left
/// it off, stepped towards it (amounts.rs), a bounded number of times. `nearest` says it's as near as its own steps
/// go, which counts as landed; a slider that stopped short says where it is. A page's number field is written as words
/// (amounts.rs write_number). Where one was changed and won't say what it's at now, `value` and `landed` are null.
fn set_number(element: &AXUIElement, text: &str) -> Result<Value> {
    use crate::amounts::{amount, bring, said, target, whole_part, write_number, Control, Unsaid, Words};
    /// `words`: a page's number field, which a number told to it would empty.
    struct Real<'a> {
        element: &'a AXUIElement,
        since: Instant,
        words: bool,
    }
    impl Control for Real<'_> {
        fn read(&self) -> Option<f64> {
            number_attribute(self.element, "AXValue")
        }
        fn tell(&self, number: f64) -> bool {
            !self.words && settable(self.element, "AXValue") && matches!(set_attribute(self.element, "AXValue", &CFNumber::new_f64(number)), AXError::Success | AXError::CannotComplete)
        }
        fn step(&self, up: bool) -> bool {
            matches!(perform(self.element, if up { "AXIncrement" } else { "AXDecrement" }), AXError::Success)
        }
        fn rest(&self, time: Duration) {
            std::thread::sleep(time);
        }
        fn clock(&self) -> Duration {
            self.since.elapsed()
        }
    }
    impl Words for Real<'_> {
        fn words(&self) -> Option<String> {
            full_value(self.element)
        }
        fn write(&self, words: &str) -> bool {
            settable(self.element, "AXValue") && matches!(set_attribute(self.element, "AXValue", &CFString::from_str(words)), AXError::Success | AXError::CannotComplete)
        }
        fn rest(&self, time: Duration) {
            std::thread::sleep(time);
        }
    }
    let wanted = amount(text).ok_or("this takes a number, or a percent like 10%")?;
    if bool_attribute(element, "AXEnabled") == Some(false) {
        return Err("it's greyed out, so it can't be changed now".into());
    }
    let slider = string_attribute(element, "AXRole").as_deref() == Some("AXSlider");
    let (low, high) = (number_attribute(element, "AXMinValue"), number_attribute(element, "AXMaxValue"));
    let mut goal = target(wanted, low, high)?;
    let real = Real { element, since: Instant::now(), words: !slider && in_web_page(element) };
    let mut wrote = None;
    // Its steps would still change a field the page keeps from being written in, which nobody at the keys can.
    if real.words && !settable(element, "AXValue") {
        return Err("it's read-only, so it can't be changed".into());
    }
    if real.words {
        goal = whole_part(wanted, goal, low, high);
        wrote = write_number(&real, goal)?;
    }
    let came = match wrote.map_or_else(|| bring(&real, goal, low, high, slider), Ok) {
        Ok(came) => came,
        Err(Unsaid::Unread) => return Err("it doesn't say what it's set to, so whether it changed can't be told".into()),
        Err(Unsaid::PutBack(before)) => return Err(format!("it stopped saying what it's at when it was told {}, so it was put back to {}", said(goal), said(before))),
        Err(Unsaid::Lost) => return Ok(json!({ "value": null, "landed": null, "asked": goal })),
    };
    let (now, via, steps) = (came.value, came.via, came.steps);
    if !came.landed && via.is_none() {
        return Err(format!("it wouldn't be set: it's still at {}", said(now)));
    }
    // A page's field with no limits gives both as 0.
    let ends = low.zip(high).filter(|(low, high)| high > low);
    let percent = ends.map(|(low, high)| ((now - low) / (high - low) * 100.0).round());
    Ok(json!({ "value": now, "landed": came.landed, "asked": goal, "min": ends.map(|ends| ends.0), "max": ends.map(|ends| ends.1), "percent": percent, "via": via, "steps": steps }))
}

/// A field's whole value replaced, and read back; a slider's number set.
fn write_value(element: &AXUIElement, text: &str) -> Result<Value> {
    if string_attribute(element, "AXRole").is_some_and(|role| NUMBER_ROLES.contains(&role.as_str())) {
        return set_number(element, text);
    }
    if in_web_page(element) {
        return Err("web pages don't take text set this way; type it instead".into());
    }
    let error = set_attribute(element, "AXValue", &CFString::from_str(text));
    written(element, error, |now| now == text)
}

/// Text added at the end of a field without rewriting it: the caret put after
/// its last character and the text inserted there, which keeps the field's
/// styles, lists and attachments (a whole-value write would flatten them all
/// into plain text). Read back by how the field ends.
fn insert_at_end(element: &AXUIElement, text: &str) -> Result<Value> {
    if in_web_page(element) {
        return Err("web pages don't take text set this way; type it instead".into());
    }
    if !settable(element, "AXSelectedTextRange") || !settable(element, "AXSelectedText") {
        return Err("this field can't take added text this way; type it instead".into());
    }
    // Unread isn't empty: the caret would go to its start. It's typed instead.
    let old = full_value(element).ok_or("couldn't read the field; type it instead")?;
    // AX ranges count UTF-16 units, as Cocoa's strings do.
    let mut end = CFRange { location: old.encode_utf16().count() as isize, length: 0 };
    let caret = unsafe { AXValue::new(AXValueType::CFRange, NonNull::from(&mut end).cast()) }.ok_or("couldn't describe the caret")?;
    match set_attribute(element, "AXSelectedTextRange", &caret) {
        AXError::Success => {}
        error => return Err(format!("couldn't put the caret at the end (AXError {})", error.0)),
    }
    let error = set_attribute(element, "AXSelectedText", &CFString::from_str(text));
    let want = crate::protocol::squashed(&format!("{old}{text}"));
    written(element, error, |now| crate::protocol::squashed(now).ends_with(&crate::protocol::squashed(text)) && crate::protocol::squashed(now).len() >= want.len())
}

/// The caret put just past `anchor` in a field (the words there exactly
/// once), and read back: the field's value as it was, and the place.
fn caret_after(element: &AXUIElement, anchor: &str) -> Result<(String, usize)> {
    if !settable(element, "AXSelectedTextRange") {
        return Err("this field's caret can't be placed; click where the text goes and type it".into());
    }
    let old = full_value(element).ok_or("couldn't read the field")?;
    let at = crate::protocol::place_after(&old, anchor)?;
    let mut place = CFRange { location: at as isize, length: 0 };
    let caret = unsafe { AXValue::new(AXValueType::CFRange, NonNull::from(&mut place).cast()) }.ok_or("couldn't describe the caret")?;
    match set_attribute(element, "AXSelectedTextRange", &caret) {
        AXError::Success => {}
        error => return Err(format!("couldn't put the caret after “{anchor}” (AXError {})", error.0)),
    }
    // A field that took the write and kept its caret where it was would have the text go in the wrong place.
    if selection_settles(element, place) {
        Ok((old, at))
    } else {
        Err(format!("the caret didn't go after “{anchor}”; click where the text goes and type it"))
    }
}

/// Whether a field's selection comes to be `wanted`, looked at for a third
/// of a second: a web page takes a selection set through accessibility a
/// frame or two late (Chromium, 2026-11-22: read at once, it was the old one).
fn selection_settles(element: &AXUIElement, wanted: CFRange) -> bool {
    for look in 0..8 {
        if look > 0 {
            std::thread::sleep(Duration::from_millis(45));
        }
        let now = attribute(element, "AXSelectedTextRange").and_then(|value| value.downcast::<AXValue>().ok()).and_then(|value| {
            let mut range = CFRange { location: 0, length: 0 };
            unsafe { value.value(AXValueType::CFRange, NonNull::from(&mut range).cast()) }.then_some(range)
        });
        if now.is_some_and(|range| range.location == wanted.location && range.length == wanted.length) {
            return true;
        }
    }
    false
}

/// Text put into a field right after words already in it (after Atticus's
/// type-after): the caret placed past them and the text inserted there, the
/// rest of the field untouched, and the whole read back. A field that only
/// takes typed keys (a web page's) is refused, for the caller to type into
/// once `caretAfter` has placed the caret.
fn insert_after(element: &AXUIElement, anchor: &str, text: &str) -> Result<Value> {
    if in_web_page(element) {
        return Err("web pages don't take text set this way; type it instead".into());
    }
    if !settable(element, "AXSelectedText") {
        return Err("this field can't take added text this way; type it instead".into());
    }
    let (old, at) = caret_after(element, anchor)?;
    let error = set_attribute(element, "AXSelectedText", &CFString::from_str(text));
    let want = crate::protocol::squashed(&crate::protocol::inserted(&old, at, text));
    written(element, error, |now| crate::protocol::squashed(now) == want)
}

/// A field's text selected, all of it or (`end`) the caret put after its
/// last character, and read back: for typing over it, or onto its end, with
/// keys alone, where no ⌘A can be pressed (an app behind others).
fn select_text(element: &AXUIElement, what: &str) -> Result<Value> {
    if !settable(element, "AXSelectedTextRange") {
        return Err("this field's selection can't be set".into());
    }
    let length = full_value(element).ok_or("couldn't read the field")?.encode_utf16().count() as isize;
    let mut wanted = match what {
        "all" => CFRange { location: 0, length },
        "end" => CFRange { location: length, length: 0 },
        _ => return Err("select all, or end".into()),
    };
    let range = unsafe { AXValue::new(AXValueType::CFRange, NonNull::from(&mut wanted).cast()) }.ok_or("couldn't describe the selection")?;
    match set_attribute(element, "AXSelectedTextRange", &range) {
        AXError::Success => {}
        error => return Err(format!("couldn't set the selection (AXError {})", error.0)),
    }
    if selection_settles(element, wanted) {
        Ok(json!({ "selected": what, "length": length }))
    } else {
        Err("the selection didn't take".into())
    }
}

/// How long a scroll's effect may take to show, a look at a time.
const SCROLL_LOOKS_MS: [u64; 3] = [25, 75, 75];
/// A scroll area is looked for this far through the window, at most.
const SCROLL_SEARCH: usize = 1500;
/// Of a page, how much one step moves (a little of the last page stays in view).
const PAGE_OVERLAP: f64 = 0.9;

/// The scroll area an element is in (or is), else the window's largest.
fn scroll_area(element: &AXUIElement, window: &AXUIElement) -> Option<CFRetained<AXUIElement>> {
    let mut current = Some(element.retain());
    for _ in 0..30 {
        let Some(node) = current else { break };
        if string_attribute(&node, "AXRole").as_deref() == Some("AXScrollArea") {
            return Some(node);
        }
        current = parent(&node);
    }
    let started = Instant::now();
    let mut queue = std::collections::VecDeque::from([window.retain()]);
    let (mut best, mut best_area, mut visits) = (None, 0.0, 0);
    while let Some(node) = queue.pop_front() {
        visits += 1;
        if visits > SCROLL_SEARCH || started.elapsed() > Duration::from_millis(300) {
            break;
        }
        if string_attribute(&node, "AXRole").as_deref() == Some("AXScrollArea") {
            let area = frame_rect(&node).map(|(_, _, w, h)| w * h).unwrap_or(0.0);
            if area > best_area {
                best_area = area;
                best = Some(node.clone());
            }
        }
        queue.extend(children(&node));
    }
    best
}

fn scroll_bar(area: &AXUIElement, horizontal: bool) -> Option<CFRetained<AXUIElement>> {
    attribute(area, if horizontal { "AXHorizontalScrollBar" } else { "AXVerticalScrollBar" })?.downcast::<AXUIElement>().ok()
}

/// Where a scroll bar is, from 0 (the top, or left) to 1.
fn bar_value(bar: &AXUIElement) -> Option<f64> {
    let value = attribute(bar, "AXValue")?;
    number_value(&value)
}

/// Whether the bar moved from `before` within a moment, by at least `least`.
fn bar_moved(bar: &AXUIElement, before: f64, least: f64) -> bool {
    SCROLL_LOOKS_MS.iter().any(|&ms| {
        std::thread::sleep(Duration::from_millis(ms));
        bar_value(bar).is_some_and(|now| (now - before).abs() >= least)
    })
}
/// A bar move worth noticing, when nothing says how far a page goes.
const BAR_MOVE: f64 = 0.001;

/// How far one page moves the scroll bar, whose value spans the whole scroll
/// range: the visible part over what's out of view, from the scroll area's
/// frame and its content's. None when the content can't be measured.
fn page_step(area: &AXUIElement, horizontal: bool) -> Option<f64> {
    let (_, _, area_w, area_h) = frame_rect(area)?;
    let content = attribute(area, "AXContents")
        .and_then(|value| value.downcast::<CFArray>().ok())
        .and_then(|array| {
            let array: CFRetained<CFArray<AXUIElement>> = unsafe { CFRetained::cast_unchecked(array) };
            array.get(0)
        })
        .or_else(|| children(area).into_iter().find(|kid| string_attribute(kid, "AXRole").as_deref() != Some("AXScrollBar")))?;
    let (_, _, content_w, content_h) = frame_rect(&content)?;
    let (visible, whole) = if horizontal { (area_w, content_w) } else { (area_h, content_h) };
    (whole > visible + 1.0).then(|| (visible * PAGE_OVERLAP / (whole - visible)).clamp(0.0005, 1.0))
}

/// Whether a bar's value is at the end a scroll goes toward.
fn at_end(value: Option<f64>, forward: bool) -> bool {
    value.is_some_and(|value| if forward { value >= 0.999 } else { value <= 0.001 })
}

/// One page, through the scroll area's own actions — no pointer, no keys, and
/// the app needn't be in front. `moved`: true or false when its scroll bar
/// says, null when it can't (no bar, or a list so long a page barely moves
/// it). False without `atEnd` means it couldn't scroll this way: the caller
/// turns the wheel instead.
fn scroll_page(area: &AXUIElement, horizontal: bool, forward: bool) -> Value {
    let bar = scroll_bar(area, horizontal);
    let before = bar.as_deref().and_then(bar_value);
    if at_end(before, forward) {
        return json!({ "moved": false, "position": before, "atEnd": true });
    }
    let name = match (horizontal, forward) {
        (false, false) => "AXScrollUpByPage",
        (false, true) => "AXScrollDownByPage",
        (true, false) => "AXScrollLeftByPage",
        (true, true) => "AXScrollRightByPage",
    };
    let pages = actions(area).iter().any(|action| action == name);
    if pages && perform(area, name) == AXError::Success {
        return match (&bar, before) {
            (Some(bar), Some(before)) if bar_moved(bar, before, BAR_MOVE) => json!({ "moved": true, "position": bar_value(bar) }),
            _ => json!({ "moved": null }),
        };
    }
    // Else the scroll bar itself, one page along (WebKit's views have no page action).
    if let (Some(bar), Some(before), Some(step)) = (&bar, before, page_step(area, horizontal)) {
        if settable(bar, "AXValue") {
            let to = (before + if forward { step } else { -step }).clamp(0.0, 1.0);
            if set_attribute(bar, "AXValue", &CFNumber::new_f64(to)) == AXError::Success && bar_moved(bar, before, (step / 2.0).min(BAR_MOVE)) {
                return json!({ "moved": true, "position": bar_value(bar) });
            }
        }
    }
    json!({ "moved": false, "position": before, "atEnd": false })
}

/// All the way to one end: the bar set there, else page by page. Paged with
/// no bar to say, it's `unconfirmed`.
fn scroll_end(area: &AXUIElement, horizontal: bool, forward: bool) -> Value {
    if let Some(bar) = scroll_bar(area, horizontal) {
        if let Some(before) = bar_value(&bar) {
            if at_end(Some(before), forward) {
                return json!({ "moved": false, "position": before, "atEnd": true });
            }
            let end = if forward { 1.0 } else { 0.0 };
            if settable(&bar, "AXValue") && set_attribute(&bar, "AXValue", &CFNumber::new_f64(end)) == AXError::Success && bar_moved(&bar, before, BAR_MOVE) {
                return json!({ "moved": true, "position": bar_value(&bar) });
            }
        }
    }
    let (mut moved, mut unseen) = (false, false);
    let mut last = json!({ "moved": false });
    for _ in 0..30 {
        last = scroll_page(area, horizontal, forward);
        match last["moved"].as_bool() {
            Some(true) => moved = true,
            // Paging past the end is harmless; with no bar to say, keep going.
            None => unseen = true,
            Some(false) => break,
        }
    }
    if moved || unseen {
        last["moved"] = if moved { json!(true) } else { Value::Null };
        if unseen && !moved {
            last["unconfirmed"] = json!(true);
        }
    }
    last
}

// ---------------------------------------------------------------------------
// Clicking, after agent-desktop (github.com/vercel-labs/agent-desktop): the
// element checked before anything is done to it, each accessibility way of
// clicking it tried in turn, and where a real click would land on it
// ---------------------------------------------------------------------------

/// Whether an element is still on screen. Asked anything, a removed one
/// answers kAXErrorInvalidUIElement, and never as a look-alike that took its
/// place (agent-desktop's probe M1-3). A busy app's silence isn't gone.
fn alive(element: &AXUIElement) -> bool {
    let key = CFString::from_static_str("AXRole");
    let mut value: *const CFType = std::ptr::null();
    let error = unsafe { element.copy_attribute_value(&key, NonNull::from(&mut value)) };
    if !value.is_null() {
        drop(unsafe { CFRetained::from_raw(NonNull::new_unchecked(value as *mut CFType)) });
    }
    error != AXError::InvalidUIElement
}

/// Roles whose press means "select me". A table that isn't the key view
/// takes the press, answers success and selects nothing, so for these the
/// selection is read back before the press counts.
const SELECTED_BY_PRESS: &[&str] = &["AXRow", "AXCell"];
/// A selection shows a moment after the press or the write that made it.
const SELECTION_SETTLE: Duration = Duration::from_millis(300);
const SELECTION_POLL: Duration = Duration::from_millis(25);
/// Where a container keeps its selection: a table's or an outline's rows, a
/// list's or a browser column's children, a grid's cells. Most list several
/// and take a write to one, so each write is read back.
const SELECTION_ATTRIBUTES: [&str; 3] = ["AXSelectedRows", "AXSelectedChildren", "AXSelectedCells"];
/// How far above an element the container that selects it may be.
const SELECTION_CLIMB: usize = 6;
/// How many of an element's children may stand in for it.
const STAND_IN_CHILDREN: usize = 4;

/// Waits out SELECTION_SETTLE for `look` to come true.
fn settles(look: impl Fn() -> bool) -> bool {
    let until = Instant::now() + SELECTION_SETTLE;
    loop {
        if look() {
            return true;
        }
        if Instant::now() >= until {
            return false;
        }
        std::thread::sleep(SELECTION_POLL);
    }
}

fn same(a: &AXUIElement, b: &AXUIElement) -> bool {
    let (a, b): (&CFType, &CFType) = (a, b);
    a == b
}

/// Whether an element is selected after a press: None when it doesn't say.
fn selected_after_press(element: &AXUIElement) -> Option<bool> {
    bool_attribute(element, "AXSelected")?;
    Some(settles(|| bool_attribute(element, "AXSelected") == Some(true)))
}

/// A row or a cell selected by its own AXSelected, read back.
fn select_directly(member: &AXUIElement) -> bool {
    settable(member, "AXSelected")
        && matches!(set_attribute(member, "AXSelected", CFBoolean::new(true)), AXError::Success | AXError::CannotComplete)
        && settles(|| bool_attribute(member, "AXSelected") == Some(true))
}

/// A member selected through its container's selection, read back.
fn select_in(container: &AXUIElement, member: &AXUIElement) -> bool {
    for name in SELECTION_ATTRIBUTES {
        if !settable(container, name) {
            continue;
        }
        let only = CFArray::from_retained_objects(&[member.retain()]);
        if !matches!(set_attribute(container, name, &only), AXError::Success | AXError::CannotComplete) {
            continue;
        }
        let holds = || {
            attribute(container, name)
                .and_then(|value| value.downcast::<CFArray>().ok())
                .is_some_and(|array| {
                    let array: CFRetained<CFArray<AXUIElement>> = unsafe { CFRetained::cast_unchecked(array) };
                    (0..array.len()).filter_map(|i| array.get(i)).any(|selected| same(&selected, member))
                })
        };
        if settles(holds) {
            return true;
        }
    }
    false
}

/// Several of the last read's elements selected together (the desktop's icons, a folder's files): the container
/// they share is told they're its selection, and it's read back. Nothing is opened, moved or deleted. An error when
/// they aren't in one container, or it won't take them so: the caller may click the first and ⌘-click the rest.
pub fn select_many(snapshot: u64, ids: &[usize]) -> Result<Value> {
    let members = LISTED.with(|listed| {
        let listed = listed.borrow();
        if listed.0 != snapshot {
            return Err("the screen has been read again since; use the newest numbers".to_string());
        }
        ids.iter().map(|&id| listed.1.get(id).cloned().ok_or_else(|| format!("there is no element {id}"))).collect::<Result<Vec<_>>>()
    })?;
    if members.iter().any(|member| !alive(member)) {
        return Err(crate::protocol::GONE.into());
    }
    if members.iter().any(|member| is_secure(member)) {
        return Err("a password field can't be selected".into());
    }
    let parents: Vec<_> = members.iter().map(|member| parent(member)).collect();
    crate::protocol::one_parent(&parents.iter().map(|parent| parent.as_deref().map(identity)).collect::<Vec<_>>())?;
    let container = parents[0].clone().ok_or("they aren't in anything that selects")?;
    let wanted = CFArray::from_retained_objects(&members);
    // (wanted members selected, everything selected): a container may add to its selection rather than replace it.
    let held = |name: &str| {
        attribute(&container, name).and_then(|value| value.downcast::<CFArray>().ok()).map_or((0, 0), |array| {
            let array: CFRetained<CFArray<AXUIElement>> = unsafe { CFRetained::cast_unchecked(array) };
            (members.iter().filter(|member| (0..array.len()).filter_map(|i| array.get(i)).any(|selected| same(&selected, member))).count(), array.len())
        })
    };
    for name in SELECTION_ATTRIBUTES {
        if !settable(&container, name) || !matches!(set_attribute(&container, name, &wanted), AXError::Success | AXError::CannotComplete) {
            continue;
        }
        if settles(|| held(name).0 == members.len()) {
            // `total`: how many are selected in all, these and any others still selected with them (the arranger drags
            // one only when it's the one selected: a selection of several is dragged as one).
            return Ok(json!({ "selected": members.len(), "total": held(name).1, "via": name }));
        }
        let (got, _) = held(name);
        if got > 0 {
            return Err(format!("only {got} of the {} could be selected", members.len()));
        }
    }
    Err("they can't be selected together through accessibility here".into())
}

/// Roles that only label what they're in: a click on one is a click on its row.
const LABEL_ROLES: &[&str] = &["AXStaticText", "AXImage", "AXGroup", "AXHeading"];

/// What a click on a row, a cell, or a label in one does: selects the row.
/// A row or a cell is found in the container that owns its selection; a
/// label stands for the row around it. Only rows and cells (and a list's
/// own items) are ever selected, each write is read back, and a control
/// (a button in a row) is never stood in for by its row: its click is its own.
fn select_for_click(element: &AXUIElement) -> bool {
    let is_member = |node: &AXUIElement| string_attribute(node, "AXRole").is_some_and(|role| SELECTED_BY_PRESS.contains(&role.as_str()));
    let is_label = string_attribute(element, "AXRole").is_some_and(|role| LABEL_ROLES.contains(&role.as_str()));
    if !is_member(element) && !is_label {
        return false;
    }
    if is_member(element) && select_directly(element) {
        return true;
    }
    let mut member = element.retain();
    for _ in 0..SELECTION_CLIMB {
        let Some(container) = parent(&member) else { return false };
        let list = string_attribute(&container, "AXRole").as_deref() == Some("AXList");
        if (is_member(&member) || list) && select_in(&container, &member) {
            return true;
        }
        if is_member(element) {
            // Its container is further up, but it stays what's selected.
            if select_in(&container, element) {
                return true;
            }
        } else if is_member(&container) && select_directly(&container) {
            return true;
        }
        member = container;
    }
    false
}

/// A click by accessibility, each way in turn (after agent-desktop's click
/// chain): AXPress (read back on a row or cell, which may take it and select
/// nothing); selecting it in its list (a row, a cell, or a label in one);
/// pressing a child that is the same thing under another role; AXConfirm.
/// The first that reaches the app ends it — a busy app included, as the
/// press may have opened a dialog, and doing it again would do it twice.
/// None working, an error, and the caller may click where it's drawn.
///
/// agent-desktop also tries AXOpen here. It isn't a click but a double click
/// (Finder opens a file with it where a click only selects it), so here it's
/// `open`'s alone.
fn press(element: &AXUIElement) -> Result<Value> {
    let role = string_attribute(element, "AXRole").unwrap_or_default();
    let done = |via: &str| json!({ "element": describe(element), "via": via });
    let busy = |via: &str| json!({ "element": null, "busy": true, "via": via });
    match perform(element, "AXPress") {
        AXError::Success if !SELECTED_BY_PRESS.contains(&role.as_str()) || selected_after_press(element) != Some(false) => return Ok(done("AXPress")),
        // Taken, and nothing selected: on to the other ways.
        AXError::Success => {}
        AXError::CannotComplete => return Ok(busy("AXPress")),
        // Gone the moment it was pressed: the press closed what it was in.
        AXError::InvalidUIElement => return Ok(json!({ "element": null, "via": "AXPress" })),
        _ => {}
    }
    if select_for_click(element) {
        return Ok(json!({ "element": describe(element), "via": "select", "selected": true }));
    }
    let label = string_attribute(element, "AXTitle").or_else(|| string_attribute(element, "AXDescription"));
    let kids: Vec<_> = children(element).into_iter().take(STAND_IN_CHILDREN).collect();
    let described: Vec<(bool, Option<String>)> = kids
        .iter()
        .map(|kid| (actions(kid).iter().any(|name| name == "AXPress"), string_attribute(kid, "AXTitle").or_else(|| string_attribute(kid, "AXDescription"))))
        .collect();
    if let Some(i) = crate::protocol::stand_in(label.as_deref(), &described) {
        match perform(&kids[i], "AXPress") {
            AXError::Success => return Ok(done("child")),
            AXError::CannotComplete => return Ok(busy("child")),
            _ => {}
        }
    }
    if actions(element).iter().any(|name| name == "AXConfirm") {
        match perform(element, "AXConfirm") {
            AXError::Success => return Ok(done("AXConfirm")),
            AXError::CannotComplete => return Ok(busy("AXConfirm")),
            _ => {}
        }
    }
    Err("none of the accessibility ways of clicking it worked".into())
}

/// Whether `element` is `ancestor` or inside it.
fn inside(element: &AXUIElement, ancestor: &AXUIElement) -> bool {
    let mut current = Some(element.retain());
    for _ in 0..40 {
        let Some(node) = current else { return false };
        if same(&node, ancestor) {
            return true;
        }
        current = parent(&node);
    }
    false
}

/// Something on top of an element, in words: "the sheet “Save”", "the window “Notes” of Slack".
fn covering(found: &AXUIElement, target: &AXUIElement) -> String {
    let kind = string_attribute(found, "AXRoleDescription").unwrap_or_else(|| "something".into());
    let mut words = match string_attribute(found, "AXTitle").or_else(|| string_attribute(found, "AXDescription")) {
        Some(name) => format!("the {kind} “{}”", clip(&name, 40)),
        None => format!("the {kind}"),
    };
    if let Some(app) = pid(found).filter(|&found| Some(found) != pid(target)).and_then(|found| app_info(found)["name"].as_str().map(String::from)) {
        words.push_str(&format!(" of {app}"));
    }
    words
}

/// What a click at a point would land on, as the window server answers it.
/// The element or anything in it reaches it. Something it is inside (a web
/// page answering for its contents), Jester's overlay, or an answer that
/// fails can't tell. Anything else covers it only when it plainly would
/// take the click: it's in another window, or it's a control itself — a
/// label drawn over a checkbox is clicked through as a hand would.
fn hit_test(target: &AXUIElement, x: f64, y: f64, own: bool) -> crate::protocol::Hit {
    use crate::protocol::Hit;
    // Asked of the app itself (`own`), the answer is what the app has there, whatever other app's window lies over it.
    let asked = match (own, pid(target)) {
        (true, Some(pid)) => unsafe { AXUIElement::new_application(pid) },
        _ => unsafe { AXUIElement::new_system_wide() },
    };
    let asked = with_timeout(asked);
    let Ok(found) = hit(&asked, x, y) else { return Hit::Unknown };
    if inside(&found, target) {
        return Hit::Reaches;
    }
    if inside(target, &found) || window_title(&found).as_deref() == Some(JESTER_OVERLAY) {
        return Hit::Unknown;
    }
    let window_of = |element: &AXUIElement| attribute(element, "AXWindow").and_then(|window| window.downcast::<AXUIElement>().ok());
    let elsewhere = match (window_of(&found), window_of(target)) {
        (Some(a), Some(b)) => !same(&a, &b),
        _ => pid(&found) != pid(target),
    };
    if elsewhere || pressable(&found) {
        Hit::Covered(covering(&found, target))
    } else {
        Hit::Unknown
    }
}

/// Where a real click would land on an element: its frame read now (not
/// as the snapshot had it) once it stops moving, scrolled into its window
/// if it's out of it, and hit-tested at up to five points.
fn click_point(element: &AXUIElement, window: &AXUIElement, own: bool) -> Result<Value> {
    let gap = Duration::from_millis(crate::protocol::SETTLE_GAP_MS);
    let settle = || crate::protocol::settled_frame(|| frame_rect(element), || std::thread::sleep(gap));
    let mut frame = settle().ok_or("it has no place on screen to click")?;
    if let Some(bounds) = frame_rect(window) {
        let middle = (frame.0 + frame.2 / 2.0, frame.1 + frame.3 / 2.0);
        if !crate::protocol::holds(bounds, middle) && perform(element, "AXScrollToVisible") == AXError::Success {
            frame = settle().ok_or("it has no place on screen to click")?;
        }
    }
    if !(frame.2 > 0.0 && frame.3 > 0.0) {
        return Err("it has no size on screen to click".into());
    }
    Ok(crate::protocol::click_point(frame, |x, y| hit_test(element, x, y, own)))
}

/// Does something to an element of the last snapshot (or, for scrolling, its window).
pub fn act(snapshot: u64, id: Option<usize>, action: &str, value: Option<&str>, after: Option<&str>) -> Result<Value> {
    let (element, window) = LISTED.with(|listed| {
        let listed = listed.borrow();
        if listed.0 != snapshot {
            return Err("the screen has been read again since; use the newest numbers".to_string());
        }
        let window = listed.2.clone().ok_or("nothing has been read yet")?;
        match id {
            Some(id) => Ok((listed.1.get(id).cloned().ok_or_else(|| format!("there is no element {id}"))?, window)),
            None if matches!(action, "scrollPage" | "scrollEnd") => Ok((window.clone(), window)),
            None => Err(format!("{action} needs an element")),
        }
    })?;
    if !alive(&element) {
        return Err(crate::protocol::GONE.into());
    }
    if is_secure(&element) && matches!(action, "focus" | "setValue" | "appendValue" | "insertAfter" | "caretAfter" | "select" | "read") {
        return Err("Jester never types into password fields".into());
    }
    let done = |name: &str| match perform(&element, name) {
        AXError::Success => Ok(json!({ "element": describe(&element) })),
        // The app stopped answering because the action opened something
        // modal (a sheet, a dialog, a context menu, which runs until it
        // closes): it was done, and doing it again (say, by clicking) would
        // do it twice. Asking about the element now would only wait out the
        // timeout.
        AXError::CannotComplete if matches!(name, "AXPress" | "AXShowMenu" | "AXOpen") => Ok(json!({ "element": null, "busy": true })),
        error => Err(format!("{name} didn't work on it (AXError {})", error.0)),
    };
    match action {
        "press" => press(&element),
        // A double click's meaning (Finder opens a file with it), where the element has it.
        "open" => done("AXOpen"),
        "point" => click_point(&element, &window, false),
        // Where a click sent to the app itself would land: only the app's own things can be over it.
        "pointBehind" => click_point(&element, &window, true),
        "select" => select_text(&element, value.unwrap_or("")),
        "showMenu" => done("AXShowMenu"),
        "increment" => done("AXIncrement"),
        "decrement" => done("AXDecrement"),
        "scrollTo" => done("AXScrollToVisible"),
        "focus" => match set_attribute(&element, "AXFocused", CFBoolean::new(true)) {
            AXError::Success => Ok(json!({ "element": describe(&element) })),
            error => Err(format!("couldn't focus it (AXError {})", error.0)),
        },
        "read" => Ok(crate::protocol::read_reply(&full_value(&element).unwrap_or_default(), value)),
        "setValue" => write_value(&element, value.unwrap_or("")),
        "appendValue" => insert_at_end(&element, value.unwrap_or("")),
        "insertAfter" => insert_after(&element, after.unwrap_or(""), value.unwrap_or("")),
        "caretAfter" => caret_after(&element, after.unwrap_or("")).map(|(_, at)| json!({ "caret": at })),
        "scrollPage" | "scrollEnd" => {
            let (horizontal, forward) = crate::protocol::scroll_direction(value)?;
            let area = scroll_area(&element, &window).ok_or("nothing here scrolls")?;
            Ok(if action == "scrollPage" { scroll_page(&area, horizontal, forward) } else { scroll_end(&area, horizontal, forward) })
        }
        other => Err(format!("unknown action \"{other}\"")),
    }
}

// ---------------------------------------------------------------------------
// Menus and windows
// ---------------------------------------------------------------------------

fn title(element: &AXUIElement) -> String {
    string_attribute(element, "AXTitle").unwrap_or_default()
}

/// The items a menu-bar title, or a menu item with a submenu, opens onto;
/// None for a command, which holds no menu (an empty list is a menu that
/// fills itself only as it opens).
fn menu_items(element: &AXUIElement) -> Option<Vec<CFRetained<AXUIElement>>> {
    let kids = children(element);
    if string_attribute(element, "AXRole").as_deref() == Some("AXMenuBar") {
        return Some(kids);
    }
    kids.into_iter().find(|kid| string_attribute(kid, "AXRole").as_deref() == Some("AXMenu")).map(|menu| children(&menu))
}

/// Menu titles of commands that put text where the focus is.
fn inserts_text(title: &str) -> bool {
    let title = title.to_lowercase();
    ["paste", "autofill", "emoji", "dictation", "insert"].iter().any(|word| title.contains(word))
}

/// What has an app's keyboard focus, if it answers.
fn app_focus(app: &AXUIElement) -> Option<CFRetained<AXUIElement>> {
    attribute(app, "AXFocusedUIElement")?.downcast::<AXUIElement>().ok()
}

/// Before a menu command is chosen for an app: never while a password field
/// has its focus (Paste, AutoFill and the like would put text into it).
/// Returns whether one *may* have it — a web page's password field, its tree
/// not read yet, shows only as secure input — when nothing that puts text
/// in is chosen.
fn text_guard(app: &AXUIElement) -> Result<bool> {
    let focus = app_focus(app);
    if focus.as_deref().is_some_and(is_secure) {
        return Err("a password field has the focus, so no menu command was chosen (one could put text into it)".into());
    }
    let plain_text_focus = focus.as_deref().is_some_and(|focus| matches!(string_attribute(focus, "AXRole").as_deref(), Some("AXTextField" | "AXTextArea" | "AXComboBox")));
    Ok(unsafe { IsSecureEventInputEnabled() } != 0 && !plain_text_focus)
}

/// Read in one call per menu element, looking for a shortcut's item.
const SHORTCUT_ATTRIBUTES: [&str; 6] = ["AXRole", "AXTitle", "AXEnabled", "AXMenuItemCmdChar", "AXMenuItemCmdModifiers", "AXChildren"];
/// How much of an app's menus is looked through for one, and for how long.
const SHORTCUT_VISITS: usize = 2500;
const SHORTCUT_TIME: Duration = Duration::from_millis(700);

/// Some attributes of an element, from a single round trip to its app: each
/// as it came, None where the element hasn't got it.
fn read_values(element: &AXUIElement, names: &CFArray<CFString>) -> Option<Vec<Option<CFRetained<CFType>>>> {
    let mut values: *const CFArray = std::ptr::null();
    let error = unsafe {
        element.copy_multiple_attribute_values(names.as_opaque(), AXCopyMultipleAttributeOptions::empty(), NonNull::from(&mut values))
    };
    if error != AXError::Success || values.is_null() {
        return None;
    }
    let values: CFRetained<CFArray<CFType>> = unsafe { CFRetained::from_raw(NonNull::new_unchecked(values as *mut CFArray<CFType>)) };
    // An attribute the element doesn't have comes back as an AXValue holding the error.
    Some((0..values.len()).map(|i| values.get(i).filter(|value| value.downcast_ref::<AXValue>().is_none_or(|v| unsafe { v.r#type() } != AXValueType::AXError))).collect())
}

/// The menu command a keyboard shortcut stands for (after Atticus's
/// menuShortcut): the app's menus are read closed for the item that shows
/// this key and these modifiers. What a shortcut does is then known by name
/// before it's pressed (⇧⌘D in Mail is Message › Send), and `press` chooses
/// the item itself, which reaches an app that isn't in front where keys
/// would go to whatever is. Only keys a menu shows as a character are
/// looked for; `found: false` leaves the keys to be pressed.
pub fn shortcut(pid: i32, key: &str, modifiers: &[Modifier], press: bool) -> Result<Value> {
    if !unsafe { AXIsProcessTrusted() } {
        return Err("Accessibility permission has not been granted".into());
    }
    let missing = || Ok(json!({ "found": false }));
    let Some(wanted) = crate::protocol::shortcut_char(key) else { return missing() };
    if !modifiers.contains(&Modifier::Meta) {
        return missing();
    }
    unsafe { AXUIElement::new_system_wide().set_messaging_timeout(AX_TIMEOUT_S) };
    let app = unsafe { AXUIElement::new_application(pid) };
    let Some(bar) = attribute(&app, "AXMenuBar").and_then(|value| value.downcast::<AXUIElement>().ok()) else { return missing() };
    let names = CFArray::from_retained_objects(&SHORTCUT_ATTRIBUTES.map(CFString::from_static_str));
    let started = Instant::now();
    // (element, the titles above it). The Apple menu is the system's, not the app's.
    let mut queue: std::collections::VecDeque<(CFRetained<AXUIElement>, Vec<String>)> =
        children(&bar).into_iter().filter(|item| title(item) != "Apple").map(|item| (item, Vec::new())).collect();
    let mut visits = 0;
    let mut found: Option<(CFRetained<AXUIElement>, Vec<String>, bool)> = None;
    while let Some((element, above)) = queue.pop_front() {
        visits += 1;
        if visits > SHORTCUT_VISITS || started.elapsed() > SHORTCUT_TIME {
            break;
        }
        let Some(values) = read_values(&element, &names) else { continue };
        let text = |i: usize| values.get(i).and_then(|value| value.as_deref()).and_then(|value| value.downcast_ref::<CFString>()).map(|text| text.to_string());
        let role = text(0).unwrap_or_default();
        // A menu is its item's list, with no title of its own.
        let path = if role == "AXMenu" {
            above
        } else {
            let mut path = above;
            path.push(text(1).unwrap_or_default());
            path
        };
        let item_char = text(3).unwrap_or_default();
        let item_modifiers = values.get(4).and_then(|value| value.as_deref()).and_then(number_value).unwrap_or(0.0) as i64;
        if role == "AXMenuItem" && crate::protocol::shortcut_matches(&item_char, item_modifiers, &wanted, modifiers) {
            let enabled = values.get(2).and_then(|value| value.as_deref()).and_then(|value| value.downcast_ref::<CFBoolean>()).is_none_or(|flag| flag.as_bool());
            // One greyed out may have a twin that isn't (Undo and Redo share a key in some apps): the first enabled one wins.
            if enabled || found.is_none() {
                found = Some((element.clone(), path.clone(), enabled));
            }
            if enabled {
                break;
            }
            continue;
        }
        if path.len() >= 6 {
            continue;
        }
        if let Some(kids) = values.get(5).and_then(|value| value.clone()).and_then(|value| value.downcast::<CFArray>().ok()) {
            let kids: CFRetained<CFArray<AXUIElement>> = unsafe { CFRetained::cast_unchecked(kids) };
            for kid in (0..kids.len().min(CHILDREN)).filter_map(|i| kids.get(i)) {
                queue.push_back((kid, path.clone()));
            }
        }
    }
    let Some((item, path, enabled)) = found else { return missing() };
    // Behind others a Chromium app won't say what has its focus: taken as its page, which keeps its keys.
    let web = match app_focus(&app) {
        Some(focus) => in_web_page(&focus),
        None => chromium_based(pid),
    };
    if !press {
        return Ok(json!({ "found": true, "path": path, "enabled": enabled, "web": web, "pressed": false }));
    }
    if !enabled {
        return Err(format!("“{}” is greyed out right now", crate::protocol::menu_words(&path)));
    }
    if text_guard(&app)? && path.last().is_some_and(|title| inserts_text(title)) {
        return Err("a password field may have the focus, so nothing that puts text in was chosen".into());
    }
    match perform(&item, "AXPress") {
        AXError::Success => Ok(json!({ "found": true, "path": path, "enabled": true, "web": web, "pressed": true })),
        // It opened something modal: it was chosen.
        AXError::CannotComplete => Ok(json!({ "found": true, "path": path, "enabled": true, "web": web, "pressed": true, "busy": true })),
        error => Err(format!("“{}” didn't work (AXError {})", crate::protocol::menu_words(&path), error.0)),
    }
}

/// Finds an app's menu-bar command by its titles and, with `press`, chooses
/// it. Menus are read, not opened (macOS lists them closed). One that fills
/// itself only as it opens (Open Recent) can't be read so: looked up, its
/// level comes back as asked (`partial`); pressed, it's opened to be read,
/// and closed again if what was asked for isn't there. Nothing is chosen
/// while a password field has the app's focus: Paste, AutoFill and the like
/// would put text into it.
pub fn menu(pid: i32, path: &[String], press: bool, exact: bool) -> Result<Value> {
    if !unsafe { AXIsProcessTrusted() } {
        return Err("Accessibility permission has not been granted".into());
    }
    unsafe { AXUIElement::new_system_wide().set_messaging_timeout(AX_TIMEOUT_S) };
    let app = unsafe { AXUIElement::new_application(pid) };
    let guarded = press && text_guard(&app)?;
    let bar = attribute(&app, "AXMenuBar").and_then(|value| value.downcast::<AXUIElement>().ok()).ok_or("this app has no menu bar to read")?;
    let mut current = bar;
    let mut found: Vec<String> = Vec::new();
    let mut opened: Option<CFRetained<AXUIElement>> = None;
    let close = |opened: &Option<CFRetained<AXUIElement>>| {
        if let Some(menu) = opened.as_deref().and_then(|item| children(item).into_iter().find(|kid| string_attribute(kid, "AXRole").as_deref() == Some("AXMenu"))) {
            perform(&menu, "AXCancel");
        }
    };
    for (depth, part) in path.iter().enumerate() {
        // A command holds nothing: a path that goes on past it names no command.
        let Some(mut items) = menu_items(&current) else {
            close(&opened);
            return Err(format!("“{}” is a command, with nothing under it", crate::protocol::menu_words(&found)));
        };
        if items.is_empty() && depth > 0 {
            if !press {
                let mut whole = found.clone();
                whole.extend(path[depth..].iter().cloned());
                return Ok(json!({ "path": whole, "enabled": true, "pressed": false, "partial": true }));
            }
            // It holds a menu, which fills itself as it opens: opened to be read (closed again below if needed).
            if perform(&current, "AXPress") == AXError::Success {
                opened.get_or_insert_with(|| current.clone());
                std::thread::sleep(Duration::from_millis(250));
                items = menu_items(&current).unwrap_or_default();
            }
        }
        // The Apple menu is the system's, not the app's.
        if depth == 0 {
            items.retain(|item| title(item) != "Apple");
        }
        let titles: Vec<String> = items.iter().map(|item| title(item)).collect();
        let Some(i) = crate::protocol::title_match(&titles, part, exact) else {
            close(&opened);
            let place = if found.is_empty() { "the menu bar".to_string() } else { format!("“{}”", crate::protocol::menu_words(&found)) };
            return Err(format!("no “{part}” in {place}; there is: {}", crate::protocol::listing(&titles)));
        };
        found.push(titles[i].clone());
        current = items[i].clone();
    }
    let enabled = bool_attribute(&current, "AXEnabled").unwrap_or(true);
    if press {
        if !enabled {
            close(&opened);
            return Err(format!("“{}” is greyed out right now", crate::protocol::menu_words(&found)));
        }
        if guarded && found.last().is_some_and(|title| inserts_text(title)) {
            close(&opened);
            return Err("a password field may have the focus, so nothing that puts text in was chosen".into());
        }
        // The title asked for opens a menu: it names no command.
        if menu_items(&current).is_some_and(|items| !items.is_empty()) {
            close(&opened);
            return Err(format!("“{}” opens a menu: name an item in it", crate::protocol::menu_words(&found)));
        }
        match perform(&current, "AXPress") {
            AXError::Success => {}
            // It opened something modal: it was chosen.
            AXError::CannotComplete => return Ok(json!({ "path": found, "enabled": true, "pressed": true, "busy": true })),
            error => {
                close(&opened);
                return Err(format!("“{}” didn't work (AXError {})", crate::protocol::menu_words(&found), error.0));
            }
        }
    }
    let mut reply = json!({ "path": found, "enabled": enabled, "pressed": press });
    // ---- menu items' marks (the arranger reads Finder's View › Sort By): begin ----
    // Only looked up, a title that opens a menu lists what's in it and which are ticked (AXMenuItemMarkChar): how a
    // choice such as Sort By stands, read without opening anything.
    if !press {
        if let Some(items) = menu_items(&current).filter(|items| !items.is_empty()) {
            let listed: Vec<Value> = items
                .iter()
                .map(|item| json!({ "title": title(item), "marked": string_attribute(item, "AXMenuItemMarkChar").is_some_and(|mark| !mark.trim().is_empty()), "enabled": bool_attribute(item, "AXEnabled").unwrap_or(true) }))
                .filter(|item| item["title"].as_str().is_some_and(|title| !title.is_empty()))
                .collect();
            reply["items"] = json!(listed);
        }
    }
    // ---- menu items' marks: end ----
    Ok(reply)
}

fn ax_point(x: f64, y: f64) -> Option<CFRetained<AXValue>> {
    let mut point = CGPoint { x, y };
    unsafe { AXValue::new(AXValueType::CGPoint, NonNull::from(&mut point).cast()) }
}

fn ax_size(w: f64, h: f64) -> Option<CFRetained<AXValue>> {
    let mut size = CGSize { width: w, height: h };
    unsafe { AXValue::new(AXValueType::CGSize, NonNull::from(&mut size).cast()) }
}

/// The app's window as `window` reports it.
fn window_state(window: &AXUIElement) -> Value {
    json!({
        "title": string_attribute(window, "AXTitle"),
        "frame": frame(window),
        "minimized": bool_attribute(window, "AXMinimized").unwrap_or(false),
        "fullscreen": bool_attribute(window, "AXFullScreen").unwrap_or(false),
    })
}

/// An app's window, as the user sees it (or would, out of the Dock), or the
/// one `title` names (chosen_window).
pub fn window(pid: i32, title: Option<&str>) -> Result<Value> {
    if !unsafe { AXIsProcessTrusted() } {
        return Err("Accessibility permission has not been granted".into());
    }
    unsafe { AXUIElement::new_system_wide().set_messaging_timeout(AX_TIMEOUT_S) };
    let app = unsafe { AXUIElement::new_application(pid) };
    let window = chosen_window(&app, pid, title)?;
    Ok(window_state(&window))
}

/// The app's window meant. With `title`, the one with those words in its
/// title (title_fits): VS Code has a window per folder, and the one running
/// Jester's code isn't always the one in front. The app's main and focused
/// windows are tried first, then the rest as it lists them. Without, the one
/// the user sees (visible_window).
fn chosen_window(app: &AXUIElement, pid: i32, title: Option<&str>) -> Result<CFRetained<AXUIElement>> {
    let Some(words) = title.filter(|words| !words.trim().is_empty()) else { return visible_window(app, pid) };
    let mut windows: Vec<CFRetained<AXUIElement>> = ["AXMainWindow", "AXFocusedWindow"].iter().filter_map(|name| attribute(app, name)?.downcast::<AXUIElement>().ok()).collect();
    if let Some(listed) = attribute(app, "AXWindows").and_then(|value| value.downcast::<CFArray>().ok()) {
        let listed: CFRetained<CFArray<AXUIElement>> = unsafe { CFRetained::cast_unchecked(listed) };
        windows.extend((0..listed.len()).filter_map(|i| listed.get(i)));
    }
    if let Some(found) = windows.iter().find(|window| string_attribute(window, "AXTitle").is_some_and(|text| crate::protocol::title_fits(&text, words))) {
        return Ok(found.clone());
    }
    let mut titles: Vec<String> = windows.iter().filter_map(|window| string_attribute(window, "AXTitle")).collect();
    titles.sort();
    titles.dedup();
    Err(format!("none of its windows has “{}” in its title (its windows: {})", words.trim(), if titles.is_empty() { "none with a title".into() } else { titles.join("; ") }))
}

/// Waits up to `tries` tenths of a second for a window's full-screen state.
fn await_fullscreen(window: &AXUIElement, want: bool, tries: u32) -> bool {
    for _ in 0..tries {
        if bool_attribute(window, "AXFullScreen").unwrap_or(false) == want {
            return true;
        }
        std::thread::sleep(Duration::from_millis(100));
    }
    false
}

/// Moves and sizes an app's window: the app unhidden, the window out of the
/// Dock and out of full screen first (a full-screen window can't move), then
/// size, place and size again (moved onto a smaller display, a window is
/// first cut to fit it). Reports where it landed and whether it's full
/// screen, which the caller checks rather than assumes.
///
/// With AXEnhancedUserInterface on (wake_tree sets it for Chromium apps),
/// macOS animates frame changes made through accessibility and a size set
/// mid-animation is lost: it's off while the window moves, then back on, as
/// Rectangle and yabai do.
pub fn place_window(pid: i32, frame: (f64, f64, f64, f64), _maximize: bool, fullscreen: bool, title: Option<&str>, raise: bool) -> Result<Value> {
    if !unsafe { AXIsProcessTrusted() } {
        return Err("Accessibility permission has not been granted".into());
    }
    unsafe { AXUIElement::new_system_wide().set_messaging_timeout(AX_TIMEOUT_S) };
    if let Some(running) = NSRunningApplication::runningApplicationWithProcessIdentifier(pid) {
        if running.isHidden() {
            running.unhide();
            std::thread::sleep(Duration::from_millis(300));
        }
    }
    let app = unsafe { AXUIElement::new_application(pid) };
    let enhanced = bool_attribute(&app, "AXEnhancedUserInterface") == Some(true);
    if enhanced {
        set_attribute(&app, "AXEnhancedUserInterface", CFBoolean::new(false));
    }
    let placed = move_window(&app, pid, frame, fullscreen, title, raise);
    if enhanced {
        set_attribute(&app, "AXEnhancedUserInterface", CFBoolean::new(true));
        // Chromium rebuilds its tree when the flag comes back: the next read waits for it.
        if let Some(entry) = WOKEN.lock().unwrap().iter_mut().find(|(woken, _)| *woken == pid) {
            entry.1 = Instant::now();
        }
    }
    placed
}

thread_local! {
    /// The window being carried by hand.
    static CARRIED: RefCell<Option<CFRetained<AXUIElement>>> = const { RefCell::new(None) };
}

/// The window under a point, climbing from whatever's there.
fn window_under(x: f64, y: f64) -> Result<CFRetained<AXUIElement>> {
    let element = element_under(x, y, &mut None)?;
    if string_attribute(&element, "AXRole").as_deref() == Some("AXWindow") {
        return Ok(element);
    }
    attribute(&element, "AXWindow").and_then(|window| window.downcast::<AXUIElement>().ok()).ok_or_else(|| "there's no window here".to_string())
}

pub fn window_at(x: f64, y: f64) -> Result<Value> {
    if !unsafe { AXIsProcessTrusted() } {
        return Err("Accessibility permission has not been granted".into());
    }
    unsafe { AXUIElement::new_system_wide().set_messaging_timeout(AX_TIMEOUT_S) };
    let window = window_under(x, y)?;
    if bool_attribute(&window, "AXFullScreen") == Some(true) {
        return Err("this window is full screen".into());
    }
    if !settable(&window, "AXPosition") {
        return Err("this window can't be moved".into());
    }
    perform(&window, "AXRaise");
    let reply = json!({ "title": string_attribute(&window, "AXTitle"), "app": pid(&window).map(app_info), "frame": frame(&window) });
    CARRIED.with(|carried| *carried.borrow_mut() = Some(window));
    Ok(reply)
}

pub fn move_window_to(x: f64, y: f64) -> Result<()> {
    let Some(point) = ax_point(x, y) else { return Err("couldn't describe the point".into()) };
    CARRIED.with(|carried| match carried.borrow().as_ref() {
        None => Err("no window is being carried".to_string()),
        Some(window) => match set_attribute(window, "AXPosition", &point) {
            AXError::Success => Ok(()),
            error => Err(format!("couldn't move the window (AXError {})", error.0)),
        },
    })
}

fn move_window(app: &AXUIElement, pid: i32, (x, y, w, h): (f64, f64, f64, f64), fullscreen: bool, title: Option<&str>, raise: bool) -> Result<Value> {
    let window = chosen_window(app, pid, title)?;
    if bool_attribute(&window, "AXMinimized") == Some(true) {
        set_attribute(&window, "AXMinimized", CFBoolean::new(false));
        std::thread::sleep(Duration::from_millis(400));
    }
    if bool_attribute(&window, "AXFullScreen") == Some(true) {
        let (cx, cy) = frame_rect(&window).map(|(fx, fy, fw, fh)| (fx + fw / 2.0, fy + fh / 2.0)).unwrap_or((f64::NAN, f64::NAN));
        if fullscreen && cx >= x && cx <= x + w && cy >= y && cy <= y + h {
            return Ok(window_state(&window));
        }
        set_attribute(&window, "AXFullScreen", CFBoolean::new(false));
        await_fullscreen(&window, false, 20);
        // The way out of full screen is an animation; a move during it is lost.
        std::thread::sleep(Duration::from_millis(700));
    }
    let (Some(point), Some(size)) = (ax_point(x, y), ax_size(w, h)) else { return Err("couldn't describe the frame".into()) };
    if !settable(&window, "AXPosition") {
        return Err("this window can't be moved".into());
    }
    set_attribute(&window, "AXSize", &size);
    let moved = set_attribute(&window, "AXPosition", &point);
    set_attribute(&window, "AXSize", &size);
    if moved != AXError::Success {
        return Err(format!("couldn't move the window (AXError {})", moved.0));
    }
    if fullscreen {
        // Asked during another full-screen animation, macOS drops it: once more if so.
        for _ in 0..2 {
            set_attribute(&window, "AXFullScreen", CFBoolean::new(true));
            if await_fullscreen(&window, true, 15) {
                break;
            }
        }
        std::thread::sleep(Duration::from_millis(700));
        return Ok(window_state(&window));
    }
    if raise {
        set_attribute(&window, "AXMain", CFBoolean::new(true));
        perform(&window, "AXRaise");
    }
    std::thread::sleep(Duration::from_millis(100));
    let (shown, raised) = shown_after_move(&window);
    let mut state = window_state(&window);
    state["shown"] = json!(shown);
    state["raised"] = json!(raised);
    Ok(state)
}

/// Whether a window is drawn on a screen now, by the window server's number
/// for it. None when that can't be told.
fn on_screen(window: &AXUIElement) -> Option<bool> {
    let id = window_number(window)?;
    Some(on_screen_windows().ok()?.iter().any(|drawn| drawn.id == id))
}

/// A window just moved, made sure of. Moved onto a screen that's showing
/// another app in full screen, it goes onto that screen's desktop, out of
/// sight, within a few hundredths of a second (2026-12-07, Chrome full screen
/// on the laptop: "Code: full size on the laptop screen", and no Code to be
/// seen). Made its app's main window and raised, it brings that desktop onto
/// the screen (measured: in view within the second). Gives whether it's in
/// view (None: can't be told) and whether it had to be raised.
fn shown_after_move(window: &AXUIElement) -> (Option<bool>, bool) {
    let mut shown = on_screen(window);
    if shown == Some(true) {
        std::thread::sleep(Duration::from_millis(150));
        shown = on_screen(window);
    }
    if shown != Some(false) {
        return (shown, false);
    }
    set_attribute(window, "AXMain", CFBoolean::new(true));
    perform(window, "AXRaise");
    for _ in 0..15 {
        std::thread::sleep(Duration::from_millis(100));
        if on_screen(window) == Some(true) {
            return (Some(true), true);
        }
    }
    (on_screen(window), true)
}

#[link(name = "Carbon", kind = "framework")]
extern "C" {
    /// On while any app takes keystrokes in secret: a password field has the
    /// focus (Chrome and WebKit turn it on for theirs), or a terminal's Secure
    /// Keyboard Entry.
    fn IsSecureEventInputEnabled() -> u8;
}

/// Whether some app takes keystrokes in secret right now (Secure Input): no picture of the screen is taken then.
pub fn secure_input() -> bool {
    (unsafe { IsSecureEventInputEnabled() }) != 0
}

/// Whether macOS lets Jester see key presses (Input Monitoring), for Esc twice to stop a task. `prompt` puts up
/// macOS's own question (once: after that it's a switch in System Settings) and lists Jester there.
pub fn listen_access(prompt: bool) -> bool {
    if CGPreflightListenEventAccess() {
        return true;
    }
    prompt && CGRequestListenEventAccess()
}

/// The watching tap, for turning it back on when macOS turns it off (a slow callback, or the user's own input).
static KEY_TAP: std::sync::atomic::AtomicPtr<objc2_core_foundation::CFMachPort> = std::sync::atomic::AtomicPtr::new(std::ptr::null_mut());

/// kVK_Escape.
const ESCAPE: i64 = 0x35;

/// Whether a key-down is the user's own plain Esc: not one Jester posted (OWN_EVENT_STAMP), not a key held down
/// repeating, and not with ⌘, ⌃ or ⌥ (⌘⌥Esc is Force Quit's).
fn users_escape(code: i64, repeat: i64, stamp: i64, flags: u64) -> bool {
    let chord = CGEventFlags::MaskCommand.0 | CGEventFlags::MaskControl.0 | CGEventFlags::MaskAlternate.0;
    code == ESCAPE && repeat == 0 && stamp != OWN_EVENT_STAMP && flags & chord == 0
}

unsafe extern "C-unwind" fn on_key(_proxy: objc2_core_graphics::CGEventTapProxy, kind: CGEventType, event: NonNull<CGEvent>, _info: *mut std::ffi::c_void) -> *mut CGEvent {
    if kind == CGEventType::TapDisabledByTimeout || kind == CGEventType::TapDisabledByUserInput {
        let tap = KEY_TAP.load(std::sync::atomic::Ordering::Acquire);
        if !tap.is_null() {
            CGEvent::tap_enable(unsafe { &*tap }, true);
        }
        return event.as_ptr();
    }
    if kind == CGEventType::KeyDown {
        let seen = unsafe { event.as_ref() };
        let field = |name| CGEvent::integer_value_field(Some(seen), name);
        if users_escape(field(CGEventField::KeyboardEventKeycode), field(CGEventField::KeyboardEventAutorepeat), field(CGEventField::EventSourceUserData), CGEvent::flags(Some(seen)).0) {
            watch_line(&json!({ "event": "escape" }));
        }
    }
    event.as_ptr()
}

fn watch_line(value: &Value) {
    use std::io::Write;
    let mut out = std::io::stdout().lock();
    let _ = writeln!(out, "{value}");
    let _ = out.flush();
}

/// `--watch-keys`: the user's own Esc presses, a line each ({"event":"escape"}), from a listen-only tap on key-downs
/// that changes nothing and holds nothing up. Only Esc is ever said: no other key leaves this process. Without Input
/// Monitoring the tap can't be made: {"event":"unavailable"} is said and the process ends. It ends too when stdin
/// closes (Jester is gone). Secure Input keeps every key from it, Esc included, as macOS intends.
pub fn watch_keys() -> i32 {
    use objc2_core_foundation::{kCFRunLoopCommonModes, CFMachPort, CFRunLoop};
    use objc2_core_graphics::{CGEventTapOptions, CGEventTapPlacement};
    if !CGPreflightListenEventAccess() {
        watch_line(&json!({ "event": "unavailable", "why": "Input Monitoring is not allowed" }));
        return 2;
    }
    let mask = 1u64 << CGEventType::KeyDown.0;
    let tap = unsafe {
        CGEvent::tap_create(CGEventTapLocation::SessionEventTap, CGEventTapPlacement::HeadInsertEventTap, CGEventTapOptions::ListenOnly, mask, Some(on_key), std::ptr::null_mut())
    };
    let Some(tap) = tap else {
        watch_line(&json!({ "event": "unavailable", "why": "the keyboard tap couldn't be made" }));
        return 2;
    };
    let Some(source) = CFMachPort::new_run_loop_source(None, Some(&tap), 0) else {
        watch_line(&json!({ "event": "unavailable", "why": "the keyboard tap couldn't be listened to" }));
        return 2;
    };
    let Some(run_loop) = CFRunLoop::current() else { return 2 };
    run_loop.add_source(Some(&source), unsafe { kCFRunLoopCommonModes });
    KEY_TAP.store(CFRetained::as_ptr(&tap).as_ptr(), std::sync::atomic::Ordering::Release);
    CGEvent::tap_enable(&tap, true);
    // Jester gone: nothing to tell.
    std::thread::spawn(|| {
        use std::io::Read;
        let mut sink = [0u8; 256];
        while matches!(std::io::stdin().read(&mut sink), Ok(n) if n > 0) {}
        std::process::exit(0);
    });
    watch_line(&json!({ "event": "ready" }));
    CFRunLoop::run();
    0
}

/// What has the keyboard focus, and whether it's a password field.
/// `secureInput`: some app takes keystrokes in secret right now — what a web
/// page's password field still says when its tree isn't built, so the field
/// itself reads as nothing in particular.
pub fn focused() -> Result<Value> {
    let secure_input = unsafe { IsSecureEventInputEnabled() } != 0;
    let system = unsafe { AXUIElement::new_system_wide() };
    let mut value: *const CFType = std::ptr::null();
    let error = unsafe { system.copy_attribute_value(&CFString::from_static_str("AXFocusedUIElement"), NonNull::from(&mut value)) };
    if error == AXError::Success && !value.is_null() {
        let value = unsafe { CFRetained::from_raw(NonNull::new_unchecked(value as *mut CFType)) };
        if let Ok(element) = value.downcast::<AXUIElement>() {
            let owner = pid(&element);
            let mut reply = json!({ "element": describe(&element), "app": owner.map(app_info), "secureInput": secure_input });
            // Finder's keys go to its desktop's icons only while the desktop itself has the focus: with a Finder
            // window key, ⌘⌫ or Enter act on that window's selection, whatever the desktop shows selected.
            if owner.is_some_and(is_finder) {
                reply["desktop"] = json!(on_desktop(&element));
            }
            return Ok(reply);
        }
    }
    // Unread (a busy app, a timeout): with secure input on, a password field may have it, and callers type nothing.
    if secure_input {
        return Ok(json!({ "element": null, "app": null, "secureInput": true }));
    }
    if error == AXError::NoValue {
        return Err("nothing has the keyboard focus".into());
    }
    Err(format!("couldn't read what has the keyboard focus (AXError {})", error.0))
}

// ---------------------------------------------------------------------------
// The menu bar's icons (Wi-Fi, Battery, Control Center, apps' own) and what
// they open, after Atticus: macOS lists each app's as its "extras" menu bar
// ---------------------------------------------------------------------------

/// One icon at the right of the menu bar.
struct Extra {
    name: String,
    pid: i32,
    app: Option<String>,
    x: f64,
    element: CFRetained<AXUIElement>,
}

/// What the icon last pressed opened: its window as the window server lists
/// it, whose it is, and the icon.
struct Panel {
    name: String,
    pid: i32,
    window: u32,
    item: CFRetained<AXUIElement>,
}

thread_local! {
    /// The icons as last listed, and when: pressing one right after it was found doesn't look for them all again.
    static EXTRAS: RefCell<Option<(Instant, Vec<Extra>)>> = const { RefCell::new(None) };
    static PANEL: RefCell<Option<Panel>> = const { RefCell::new(None) };
}

/// Asking every app for its icons takes a couple of seconds (some thirty
/// milliseconds an app): a list this fresh is used again.
const EXTRAS_FRESH: Duration = Duration::from_secs(20);
/// An app that doesn't answer about its icons is passed over after this long.
const EXTRAS_TIMEOUT_S: f32 = 0.15;
/// How long what an icon opens may take to show, a look at a time.
const PANEL_LOOKS: u32 = 12;
const PANEL_LOOK: Duration = Duration::from_millis(80);

/// Every icon at the right of the menu bar, left to right, each named by
/// what it says of itself (“Wi‑Fi, connected, 3 bars”) or, saying nothing, by
/// its app. One with no width is hidden.
fn extras(exclude: Option<i32>) -> Vec<Extra> {
    let mut pids = vec![0i32; 8192];
    let size = (pids.len() * std::mem::size_of::<i32>()) as std::ffi::c_int;
    let count = unsafe { proc_listallpids(pids.as_mut_ptr().cast(), size) };
    pids.truncate(count.max(0) as usize);
    let mut found = Vec::new();
    for pid in pids {
        if Some(pid) == exclude {
            continue;
        }
        let Some(running) = NSRunningApplication::runningApplicationWithProcessIdentifier(pid) else { continue };
        if running.isTerminated() {
            continue;
        }
        let app = unsafe { AXUIElement::new_application(pid) };
        unsafe { app.set_messaging_timeout(EXTRAS_TIMEOUT_S) };
        let Some(bar) = attribute(&app, "AXExtrasMenuBar").and_then(|value| value.downcast::<AXUIElement>().ok()) else { continue };
        let app_name = running.localizedName().map(|name| name.to_string());
        for item in children(&bar) {
            let Some((x, _, w, h)) = frame_rect(&item) else { continue };
            if !(w > 0.0 && h > 0.0) {
                continue;
            }
            let said = string_attribute(&item, "AXTitle").or_else(|| string_attribute(&item, "AXDescription"));
            let Some(name) = said.or_else(|| app_name.clone()) else { continue };
            found.push(Extra { name: clip(&name, 80), pid, app: app_name.clone(), x, element: with_timeout(item) });
        }
    }
    found.sort_by(|a, b| a.x.total_cmp(&b.x));
    // Two with one name are told apart by their place: "Claude", "Claude 2".
    for i in 0..found.len() {
        let twins = found[..i].iter().filter(|other| other.name == found[i].name || other.name.strip_suffix(|c: char| c.is_ascii_digit()).is_some_and(|rest| rest.trim_end() == found[i].name)).count();
        if twins > 0 {
            found[i].name = format!("{} {}", found[i].name, twins + 1);
        }
    }
    found
}

/// The on-screen windows that weren't there `before`: what a press opened.
fn opened_since(before: &HashSet<u32>, exclude: Option<i32>) -> Vec<WindowInfo> {
    on_screen_windows().unwrap_or_default().into_iter().filter(|window| !before.contains(&window.id) && Some(window.pid) != exclude && window.bounds.is_some_and(|(_, _, w, h)| w >= 40.0 && h >= 30.0)).collect()
}

/// The menu bar's icons by name and, with `press`, one of them opened:
/// matched forgivingly unless `exact`, pressed through accessibility (no
/// pointer), and what it opened waited for and kept as the panel `snapshot`
/// reads. `opened: false` when nothing showed.
pub fn menu_bar(press: Option<&str>, exact: bool, exclude: Option<i32>) -> Result<Value> {
    if !unsafe { AXIsProcessTrusted() } {
        return Err("Accessibility permission has not been granted".into());
    }
    let fresh = EXTRAS.with(|kept| kept.borrow().as_ref().is_some_and(|(at, _)| at.elapsed() < EXTRAS_FRESH));
    if !fresh || press.is_none() {
        let listed = extras(exclude);
        EXTRAS.with(|kept| *kept.borrow_mut() = Some((Instant::now(), listed)));
    }
    EXTRAS.with(|kept| {
        let kept = kept.borrow();
        let items = &kept.as_ref().expect("listed just now").1;
        let listing: Vec<Value> = items.iter().map(|item| json!({ "name": item.name, "app": item.app, "pid": item.pid })).collect();
        let Some(wanted) = press else { return Ok(json!({ "items": listing })) };
        let names: Vec<String> = items.iter().map(|item| item.name.clone()).collect();
        let Some(i) = crate::protocol::title_match(&names, wanted, exact) else {
            return Err(format!("no “{wanted}” among the menu bar's icons; there is: {}", crate::protocol::listing(&names)));
        };
        let item = &items[i];
        if !alive(&item.element) {
            return Err("the menu bar changed since it was read; look for the icon again".into());
        }
        let before: HashSet<u32> = on_screen_windows()?.into_iter().map(|window| window.id).collect();
        let busy = match perform(&item.element, "AXPress") {
            AXError::Success => false,
            // A menu that opened keeps its app busy until it closes: it was pressed.
            AXError::CannotComplete => true,
            error => return Err(format!("“{}” didn't open (AXError {})", item.name, error.0)),
        };
        // What it opened: its own app's new window first, else anyone's (the system shows some apps' for them).
        let mut shown = None;
        for _ in 0..PANEL_LOOKS {
            std::thread::sleep(PANEL_LOOK);
            let new = opened_since(&before, exclude);
            shown = new.iter().find(|window| window.pid == item.pid).or_else(|| new.iter().find(|window| window.layer != 0)).map(|window| (window.pid, window.id));
            if shown.is_some() {
                break;
            }
        }
        PANEL.with(|panel| {
            *panel.borrow_mut() = shown.map(|(pid, window)| Panel { name: item.name.clone(), pid, window, item: item.element.clone() });
        });
        Ok(json!({ "pressed": item.name, "app": item.app, "pid": item.pid, "opened": shown.is_some(), "busy": busy }))
    })
}

/// The accessibility element a panel is: its app's window drawn where the
/// window server has it; else the icon's own menu; else whatever answers at
/// its middle, climbed to the top of what it's in.
fn panel_root(panel: &Panel, bounds: (f64, f64, f64, f64)) -> Option<CFRetained<AXUIElement>> {
    let app = with_timeout(unsafe { AXUIElement::new_application(panel.pid) });
    let windows: Vec<CFRetained<AXUIElement>> = attribute(&app, "AXWindows")
        .and_then(|value| value.downcast::<CFArray>().ok())
        .map(|array| {
            let array: CFRetained<CFArray<AXUIElement>> = unsafe { CFRetained::cast_unchecked(array) };
            (0..array.len()).filter_map(|i| array.get(i)).collect()
        })
        .unwrap_or_default();
    if let Some(window) = windows.iter().find(|window| same_window(frame_rect(window), bounds)) {
        return Some(window.clone());
    }
    if let Some(menu) = children(&panel.item).into_iter().find(|kid| string_attribute(kid, "AXRole").as_deref() == Some("AXMenu")) {
        return Some(menu);
    }
    let (x, y) = (bounds.0 + bounds.2 / 2.0, bounds.1 + bounds.3 / 2.0);
    let mut current = hit(&app, x, y).ok()?;
    for _ in 0..40 {
        let Some(above) = parent(&current) else { break };
        if string_attribute(&above, "AXRole").as_deref() == Some("AXApplication") {
            break;
        }
        current = above;
    }
    (string_attribute(&current, "AXRole").as_deref() != Some("AXApplication")).then_some(current)
}

/// The controls in what the menu-bar icon last pressed opened, numbered for
/// `act` as a window's are. An error once it has closed.
fn panel_snapshot(limit: usize, debug: bool, peek: bool, landmarks: Option<Duration>) -> Result<Value> {
    let started = Instant::now();
    PANEL.with(|kept| {
        let kept = kept.borrow();
        let panel = kept.as_ref().ok_or("no menu-bar icon has been opened")?;
        let bounds = on_screen_windows()?.into_iter().find(|window| window.id == panel.window).and_then(|window| window.bounds).ok_or("what the menu-bar icon opened has closed")?;
        unsafe { AXUIElement::new_system_wide().set_messaging_timeout(AX_TIMEOUT_S) };
        let root = panel_root(panel, bounds).ok_or("what the menu-bar icon opened can't be read")?;
        let walked = walk_window(&root, &Reader::new(), limit, debug, landmarks);
        let number = (!peek).then(|| list(walked.handles, root.clone()));
        let (x, y, w, h) = bounds;
        let reply = json!({
            "snapshot": number,
            "panel": true,
            "app": app_info(panel.pid),
            "window": { "title": panel.name, "frame": { "x": x, "y": y, "w": w, "h": h } },
            "elements": walked.elements,
            "truncated": walked.truncated,
            "visits": walked.visits,
            "visited": walked.visited,
            "ms": started.elapsed().as_millis() as u64,
        });
        Ok(with_landmarks(reply, walked.landmarks))
    })
}

// ---------------------------------------------------------------------------
// A glance at the screen round a point (after Atticus's fingerprint): a click
// on a canvas, a map or a video changes pixels and nothing that can be read
// ---------------------------------------------------------------------------

/// The screen round a point, 64 points by 40, as grey bytes in hex: every
/// window drawn there but `exclude`'s (Jester's own lie over everything), or
/// with `window` (its number) that window alone.
/// Compared with one from before a click, it says whether the click showed.
/// Nothing is kept, written or sent on; without Screen Recording nothing is
/// looked at (and nothing asked for).
pub fn glance(x: f64, y: f64, exclude: Option<i32>, window: Option<u32>) -> Result<Value> {
    if !CGPreflightScreenCaptureAccess() {
        return Ok(json!({ "allowed": false }));
    }
    let (wide, high) = crate::protocol::GLANCE;
    // Front to back, as the window server lists them: the order they're drawn in.
    // One window alone (`window`) is seen as it is whatever lies over it: how a click in a window behind others is checked.
    let mut ids: Vec<*const std::ffi::c_void> = match window.filter(|&id| id != 0) {
        Some(id) => vec![id as usize as *const std::ffi::c_void],
        None => on_screen_windows()?.into_iter().filter(|window| Some(window.pid) != exclude && window.id != 0).map(|window| window.id as usize as *const std::ffi::c_void).collect(),
    };
    if ids.is_empty() {
        return Ok(json!({ "allowed": true, "gray": null }));
    }
    // Window numbers are the array's values themselves, not objects: no callbacks.
    let windows = unsafe { CFArray::new(None, ids.as_mut_ptr(), ids.len() as isize, std::ptr::null()) }.ok_or("couldn't list the windows to look at")?;
    let area = CGRect { origin: CGPoint { x: x - wide as f64 / 2.0, y: y - high as f64 / 2.0 }, size: CGSize { width: wide as f64, height: high as f64 } };
    #[allow(deprecated)]
    let image = unsafe { objc2_core_graphics::CGWindowListCreateImageFromArray(area, &windows, objc2_core_graphics::CGWindowImageOption::NominalResolution) };
    let Some(image) = image else { return Ok(json!({ "allowed": true, "gray": null })) };
    let mut pixels = vec![0u8; wide * high];
    let space = objc2_core_graphics::CGColorSpace::new_device_gray().ok_or("couldn't make a grey picture")?;
    let context = unsafe { objc2_core_graphics::CGBitmapContextCreate(pixels.as_mut_ptr().cast(), wide, high, 8, wide, Some(&space), 0) }.ok_or("couldn't make a grey picture")?;
    objc2_core_graphics::CGContext::draw_image(Some(&context), CGRect { origin: CGPoint { x: 0.0, y: 0.0 }, size: CGSize { width: wide as f64, height: high as f64 } }, Some(&image));
    drop(context);
    Ok(json!({ "allowed": true, "gray": crate::protocol::hex(&pixels), "width": wide, "height": high }))
}

// ---------------------------------------------------------------------------
// Input for an app that isn't in front (after Atticus 2 and trycua/cua-driver,
// both MIT): each event goes to the app's own process with its window written
// into it, so the pointer, the app in front, the order of the windows and the
// user's typing stay as they are. The window server's own way in is SkyLight,
// a private framework: every call into it is looked up when first wanted, and
// with any of them missing nothing here is tried — the caller brings the app
// forward and clicks as a hand would.
// ---------------------------------------------------------------------------

extern "C" {
    fn dlopen(path: *const std::ffi::c_char, mode: std::ffi::c_int) -> *mut std::ffi::c_void;
    fn dlsym(handle: *mut std::ffi::c_void, symbol: *const std::ffi::c_char) -> *mut std::ffi::c_void;
    /// Public Core Graphics: an event to one process.
    fn CGEventPostToPid(pid: i32, event: *const std::ffi::c_void);
}

type Raw = *const std::ffi::c_void;
/// The calls background input is made with.
struct Behind {
    /// SLEventPostToPid: an event to a process, as the window server hands one over.
    post: unsafe extern "C" fn(i32, Raw),
    /// CGEventSetWindowLocation: where in its window an event is.
    stamp: unsafe extern "C" fn(Raw, CGPoint),
    /// SLPSPostEventRecordTo and GetProcessForPID: telling an app one of its windows has the keyboard, without raising it.
    record: unsafe extern "C" fn(Raw, Raw) -> i32,
    process: unsafe extern "C" fn(i32, *mut std::ffi::c_void) -> i32,
}
// Addresses of functions in frameworks that stay loaded.
unsafe impl Sync for Behind {}
unsafe impl Send for Behind {}

fn behind() -> Option<&'static Behind> {
    static CALLS: std::sync::OnceLock<Option<Behind>> = std::sync::OnceLock::new();
    CALLS
        .get_or_init(|| unsafe {
            let sky = dlopen(c"/System/Library/PrivateFrameworks/SkyLight.framework/SkyLight".as_ptr(), 1);
            let services = dlopen(c"/System/Library/Frameworks/ApplicationServices.framework/Frameworks/HIServices.framework/HIServices".as_ptr(), 1);
            if sky.is_null() || services.is_null() {
                return None;
            }
            let find = |from: *mut std::ffi::c_void, name: &std::ffi::CStr| {
                let found = dlsym(from, name.as_ptr());
                (!found.is_null()).then_some(found)
            };
            Some(Behind {
                post: std::mem::transmute::<*mut std::ffi::c_void, unsafe extern "C" fn(i32, Raw)>(find(sky, c"SLEventPostToPid")?),
                stamp: std::mem::transmute::<*mut std::ffi::c_void, unsafe extern "C" fn(Raw, CGPoint)>(find(sky, c"CGEventSetWindowLocation")?),
                record: std::mem::transmute::<*mut std::ffi::c_void, unsafe extern "C" fn(Raw, Raw) -> i32>(find(sky, c"SLPSPostEventRecordTo")?),
                process: std::mem::transmute::<*mut std::ffi::c_void, unsafe extern "C" fn(i32, *mut std::ffi::c_void) -> i32>(find(services, c"GetProcessForPID")?),
            })
        })
        .as_ref()
}

fn raw(event: &CGEvent) -> Raw {
    event as *const CGEvent as Raw
}

/// The app's window a click at a point would reach: its front-most ordinary one drawn there.
fn window_behind(pid: i32, x: f64, y: f64) -> Option<u32> {
    on_screen_windows().ok()?.into_iter().find(|window| window.pid == pid && window.layer == 0 && window.id != 0 && window.bounds.is_some_and(|bounds| crate::protocol::holds(bounds, (x, y)))).map(|window| window.id)
}

/// Tells an app that one of its windows has the keyboard (`on`) or has lost
/// it, without raising the window, bringing the app forward or taking the
/// keyboard from the user's own window: an app hands a click to a window's
/// content only while it counts that window as key (yabai's focus without
/// raise, by way of cua-driver and Atticus).
fn key_without_raise(calls: &Behind, pid: i32, window: u32, on: bool) {
    let mut process = [0u32; 2];
    if unsafe { (calls.process)(pid, process.as_mut_ptr().cast()) } != 0 {
        return;
    }
    let mut record = [0u8; 0xF8];
    record[0x04] = 0xF8;
    record[0x08] = 0x0D;
    record[0x8A] = if on { 1 } else { 2 };
    record[0x3C..0x40].copy_from_slice(&window.to_le_bytes());
    if !on {
        // What the click queued lands while the window is still key.
        std::thread::sleep(Duration::from_millis(50));
    }
    unsafe { (calls.record)(process.as_ptr().cast(), record.as_ptr().cast()) };
    if on {
        // The app settles which window is key before the events arrive.
        std::thread::sleep(Duration::from_millis(50));
    }
}

/// The app's front-most ordinary window, by its number.
fn top_window(pid: i32) -> Option<u32> {
    on_screen_windows().ok()?.into_iter().find(|window| window.pid == pid && window.layer == 0).map(|window| window.id)
}

/// The window server's number for an accessibility window (a private call Rectangle, yabai and AltTab use: accessibility has no attribute for it).
fn window_number(window: &AXUIElement) -> Option<u32> {
    static CALL: std::sync::OnceLock<Option<usize>> = std::sync::OnceLock::new();
    let call = (*CALL.get_or_init(|| {
        let found = unsafe { dlsym(-2isize as *mut std::ffi::c_void, c"_AXUIElementGetWindow".as_ptr()) };
        (!found.is_null()).then_some(found as usize)
    }))?;
    let call: unsafe extern "C" fn(Raw, *mut u32) -> i32 = unsafe { std::mem::transmute(call) };
    let mut id = 0u32;
    (unsafe { call(window as *const AXUIElement as Raw, &mut id) } == 0 && id != 0).then_some(id)
}

/// One mouse event for a window of an app behind others. The fields are the
/// window server's own (0 the gesture's phase, 1 the click count, 3 the
/// button, 7 the subtype, 58 one number for the whole gesture; 40 the process
/// and 51, 91, 92 the window it's for).
#[allow(clippy::too_many_arguments)]
fn post_behind(calls: &Behind, source: Option<&CGEventSource>, kind: CGEventType, button: Button, at: (f64, f64), pid: i32, window: u32, phase: i64, count: i64, subtype: i64, gesture: i64, wait_ms: u64) -> Result<()> {
    let point = CGPoint { x: at.0, y: at.1 };
    let event = CGEvent::new_mouse_event(source, kind, point, cg_button(button)).ok_or("could not create the click")?;
    CGEvent::set_flags(Some(&event), CGEventFlags(0));
    CGEvent::set_location(Some(&event), point);
    unsafe { (calls.stamp)(raw(&event), point) };
    let number = if button == Button::Right { 1 } else { 0 };
    for (field, value) in [(0, phase), (1, count), (3, number), (7, subtype), (58, gesture), (40, pid as i64), (51, window as i64), (91, window as i64), (92, window as i64)] {
        CGEvent::set_integer_value_field(Some(&event), CGEventField(field), value);
    }
    stamp(&event);
    unsafe { (calls.post)(pid, raw(&event)) };
    std::thread::sleep(Duration::from_millis(wait_ms));
    Ok(())
}

/// A click, a double click or a right click in a window of an app that isn't
/// in front, without bringing it forward or moving the pointer. The window
/// is the app's front-most one at the point (or `window`, its number, when
/// the caller knows it). An error means nothing was sent, and the caller may
/// click in front. (A drag sent this way never reaches the view it starts
/// in — tried 2026-11-22 — so drags are the pointer's.)
pub fn click_behind(pid: i32, at: (f64, f64), button: Button, count: u32, window: Option<u32>) -> Result<Value> {
    let calls = behind().ok_or("this macOS has no way to click in a window that isn't in front")?;
    if !CGPreflightPostEventAccess() {
        return Err("Accessibility permission has not been granted".into());
    }
    let window = window.filter(|&id| id != 0).or_else(|| window_behind(pid, at.0, at.1)).ok_or("the app has no window at that point to click in")?;
    let source = CGEventSource::new(CGEventSourceStateID::HIDSystemState);
    let source = source.as_deref();
    let gesture = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|since| since.subsec_nanos() as i64).unwrap_or(1);
    let right = button == Button::Right;
    let (down, up) = if right { (CGEventType::RightMouseDown, CGEventType::RightMouseUp) } else { (CGEventType::LeftMouseDown, CGEventType::LeftMouseUp) };
    // A click in a key window brings it in front of its app's other windows: the one that was in front goes back.
    let top_before = top_window(pid);
    key_without_raise(calls, pid, window, true);
    let sent = (|| -> Result<()> {
        // A move first, for the window to find what's under the point; and for a web page, a click off its edge,
        // which is what lets Chromium take input from the background as a person's (cua-driver's finding).
        post_behind(calls, source, CGEventType::MouseMoved, Button::Left, at, pid, window, 2, 0, 3, gesture, 15)?;
        if !right {
            post_behind(calls, source, CGEventType::LeftMouseDown, Button::Left, (-1.0, -1.0), pid, window, 1, 1, 3, gesture, 1)?;
            post_behind(calls, source, CGEventType::LeftMouseUp, Button::Left, (-1.0, -1.0), pid, window, 2, 1, 3, gesture, 100)?;
        }
        for n in 1..=count.clamp(1, 2) as i64 {
            post_behind(calls, source, down, button, at, pid, window, 3, n, 3, gesture, if right { 28 } else { 1 })?;
            post_behind(calls, source, up, button, at, pid, window, 3, n, 3, gesture, if count >= 2 && n == 1 { 80 } else { 0 })?;
        }
        Ok(())
    })();
    key_without_raise(calls, pid, window, false);
    if let (Some(before), Some(after)) = (top_before, top_window(pid)) {
        if before != after {
            std::thread::sleep(Duration::from_millis(50));
            let app = with_timeout(unsafe { AXUIElement::new_application(pid) });
            if let Some(was) = children(&app).into_iter().find(|kid| window_number(kid) == Some(before)) {
                perform(&was, "AXRaise");
            }
        }
    }
    sent?;
    Ok(json!({ "window": window, "via": "behind" }))
}

#[link(name = "Carbon", kind = "framework")]
extern "C" {
    fn TISCopyCurrentKeyboardLayoutInputSource() -> *const CFType;
    fn TISGetInputSourceProperty(source: *const CFType, key: *const CFString) -> *const CFType;
    static kTISPropertyInputSourceID: *const CFString;
}

/// Whether keys are where a US keyboard has them (the US and ABC layouts):
/// only then is a character known by its key.
fn us_layout() -> bool {
    let source = unsafe { TISCopyCurrentKeyboardLayoutInputSource() };
    let Some(source) = NonNull::new(source as *mut CFType) else { return false };
    let source = unsafe { CFRetained::from_raw(source) };
    let id = unsafe { TISGetInputSourceProperty(&*source, kTISPropertyInputSourceID) };
    // Owned by the source: borrowed, never released here.
    let Some(id) = (unsafe { (id as *const CFString).as_ref() }) else { return false };
    matches!(id.to_string().as_str(), "com.apple.keylayout.US" | "com.apple.keylayout.ABC")
}

/// Keys with nothing to put into a field: sent even when the app won't say what has its focus.
const HARMLESS_BEHIND: &[&str] = &["tab", "escape", "up", "down", "left", "right", "pageup", "pagedown", "home", "end", "enter"];

/// Before keys go to an app that isn't in front. They land in the app's own
/// keyboard focus, in its front-most window: so that window must be the one
/// meant (`window`, its number), and the focus must not be a password
/// field. An app in the background often won't say what has its focus
/// (Chromium never does): then only keys that put nothing in go, unless the
/// caller put the focus there itself a moment ago (`sure`).
fn keys_may_go_behind(pid: i32, window: Option<u32>, sure: bool, harmless: bool) -> Result<()> {
    if !CGPreflightPostEventAccess() {
        return Err("Accessibility permission has not been granted".into());
    }
    let front = top_window(pid).ok_or("the app has no window on screen for keys to go to")?;
    if window.is_some_and(|window| window != 0 && window != front) {
        return Err("another of the app's windows is in front of that one, and keys would go to it".into());
    }
    let app = with_timeout(unsafe { AXUIElement::new_application(pid) });
    match app_focus(&app) {
        Some(focus) if is_secure(&focus) => Err("a password field has the focus there".into()),
        Some(_) => Ok(()),
        None if sure || harmless => Ok(()),
        None => Err("the app won't say what has its keyboard focus while it's behind".into()),
    }
}

/// A key, with its modifiers, to an app that isn't in front: it goes to that
/// app's own keyboard focus and nowhere else (tried on an AppKit text view
/// and on a Chromium page, 2026-11-22: Return submits, Tab moves on, letters
/// type, Delete deletes). A shortcut's command is not run by this — an app's
/// menus don't hear keys from the background — so ⌘ is refused: that's
/// `shortcut`'s to choose, or the keys' with the app in front.
pub fn key_behind(pid: i32, key: &str, modifiers: &[Modifier], times: u32, window: Option<u32>, sure: bool) -> Result<Value> {
    let key = crate::protocol::canonical_key(key);
    let code = keycode(&key).ok_or_else(|| format!("unknown key \"{key}\""))?;
    if modifiers.iter().any(|modifier| matches!(modifier, Modifier::Meta | Modifier::Control | Modifier::Fn)) {
        return Err("a shortcut's keys don't reach an app that isn't in front".into());
    }
    keys_may_go_behind(pid, window, sure, modifiers.is_empty() && HARMLESS_BEHIND.contains(&key.as_str()))?;
    let source = CGEventSource::new(CGEventSourceStateID::Private);
    let flags = modifiers.iter().fold(implied_flags(&key).0, |flags, modifier| flags | modifier_flag(*modifier).0);
    for _ in 0..times.clamp(1, 50) {
        for down in [true, false] {
            let event = CGEvent::new_keyboard_event(source.as_deref(), code, down).ok_or("could not create the key")?;
            CGEvent::set_flags(Some(&event), CGEventFlags(flags));
            stamp(&event);
            unsafe { CGEventPostToPid(pid, raw(&event)) };
            std::thread::sleep(Duration::from_millis(4));
        }
    }
    Ok(json!({ "via": "behind" }))
}

/// Text to an app that isn't in front: into that app's own keyboard focus,
/// which the caller has just put where it wants it (so it's never a field
/// nobody chose). An app of the Mac's own takes the characters themselves,
/// in any script. A Chromium page behind others takes no text that way (it
/// sees one key and inserts nothing): it's typed key by key, which is only
/// right where the keyboard is a US one and every character has a key
/// there. Anything else is an error, nothing sent, and the caller types it
/// with the app in front. A line break is Return; a tab is never sent.
pub fn text_behind(pid: i32, text: &str, window: Option<u32>) -> Result<Value> {
    if text.contains('\t') {
        return Err("typed text can't hold a tab".into());
    }
    keys_may_go_behind(pid, window, true, false)?;
    let source = CGEventSource::new(CGEventSourceStateID::Private);
    let send = |code: u16, flags: u64, unicode: Option<&[u16]>| -> Result<()> {
        for down in [true, false] {
            let event = CGEvent::new_keyboard_event(source.as_deref(), code, down).ok_or("could not create the text")?;
            CGEvent::set_flags(Some(&event), CGEventFlags(flags));
            if let Some(units) = unicode {
                unsafe { CGEvent::keyboard_set_unicode_string(Some(&event), units.len() as _, units.as_ptr()) };
            }
            stamp(&event);
            unsafe { CGEventPostToPid(pid, raw(&event)) };
            std::thread::sleep(Duration::from_millis(4));
        }
        Ok(())
    };
    if chromium_based(pid) {
        if !us_layout() {
            return Err("text for a web page behind others is typed key by key, which needs a US keyboard layout".into());
        }
        let mut strokes = Vec::new();
        for c in text.chars() {
            let (name, shift) = crate::protocol::us_key(c).ok_or_else(|| format!("“{c}” has no key of its own to type it behind with"))?;
            strokes.push((keycode(name).ok_or("unknown key")?, shift));
        }
        for (code, shift) in strokes {
            send(code, if shift { CGEventFlags::MaskShift.0 } else { 0 }, None)?;
        }
        return Ok(json!({ "via": "behind", "keys": true }));
    }
    for (i, line) in text.split('\n').enumerate() {
        if i > 0 {
            send(0x24, 0, None)?;
        }
        let units: Vec<u16> = line.encode_utf16().collect();
        for chunk in crate::protocol::utf16_chunks(&units, UNICODE_CHUNK) {
            send(0, 0, Some(chunk))?;
        }
    }
    Ok(json!({ "via": "behind" }))
}

// ---------------------------------------------------------------------------
// Apps
// ---------------------------------------------------------------------------

extern "C" {
    /// libproc: every process id into `buffer`; returns how many.
    fn proc_listallpids(buffer: *mut std::ffi::c_void, buffer_size: std::ffi::c_int) -> std::ffi::c_int;
}

/// Every process's id.
fn all_pids() -> Result<Vec<i32>> {
    let mut pids = vec![0i32; 8192];
    let size = (pids.len() * std::mem::size_of::<i32>()) as std::ffi::c_int;
    let count = unsafe { proc_listallpids(pids.as_mut_ptr().cast(), size) };
    if count <= 0 {
        return Err("could not list processes".into());
    }
    pids.truncate(count as usize);
    Ok(pids)
}

fn running(pid: i32) -> Result<Retained<NSRunningApplication>> {
    NSRunningApplication::runningApplicationWithProcessIdentifier(pid).ok_or_else(|| format!("no app is running as process {pid}"))
}

/// The apps in the Dock, looked up one process at a time: AppKit's own list
/// only updates while a main run loop turns, and this process doesn't run one.
pub fn apps() -> Result<Value> {
    let mut apps = Vec::new();
    for pid in all_pids()? {
        let Some(app) = NSRunningApplication::runningApplicationWithProcessIdentifier(pid) else { continue };
        if app.activationPolicy() != NSApplicationActivationPolicy::Regular || app.isTerminated() {
            continue;
        }
        apps.push(json!({
            "pid": pid,
            "name": app.localizedName().map(|name| name.to_string()),
            "bundleId": app.bundleIdentifier().map(|id| id.to_string()),
            "path": app.bundleURL().and_then(|url| url.path()).map(|path| path.to_string()),
            "active": app.isActive(),
            "hidden": app.isHidden(),
        }));
    }
    Ok(Value::Array(apps))
}

pub fn quit_app(pid: i32) -> Result<()> {
    if running(pid)?.terminate() {
        Ok(())
    } else {
        Err("the app didn't take the request to quit".into())
    }
}

pub fn hide_app(pid: i32) -> Result<()> {
    if running(pid)?.hide() {
        Ok(())
    } else {
        Err("the app can't be hidden".into())
    }
}

// ---- minimizeWindows: begin (the voice's "minimize all my windows": to the Dock, not hidden) ----

/// An app's windows as it lists them (AXWindows), or why they couldn't be read.
fn listed_windows(app: &AXUIElement) -> std::result::Result<Vec<CFRetained<AXUIElement>>, AXError> {
    let mut value: *const CFType = std::ptr::null();
    let error = unsafe { app.copy_attribute_value(&CFString::from_str("AXWindows"), NonNull::from(&mut value)) };
    if error != AXError::Success || value.is_null() {
        return Err(error);
    }
    let value = unsafe { CFRetained::from_raw(NonNull::new_unchecked(value as *mut CFType)) };
    let Ok(listed) = value.downcast::<CFArray>() else { return Ok(Vec::new()) };
    let listed: CFRetained<CFArray<AXUIElement>> = unsafe { CFRetained::cast_unchecked(listed) };
    Ok((0..listed.len()).filter_map(|i| listed.get(i)).collect())
}

// ---- windows (where every window is): begin ----

/// How long an app may take to say what windows it has, for `windows`: one that isn't answering is told by the window
/// server's list alone.
const WINDOWS_TIMEOUT_S: f32 = 0.2;
/// How long asking all of them may take, once it's known which is in front. The rest are told by the window server's list, and the reply says so.
const WINDOWS_BUDGET: Duration = Duration::from_millis(900);

/// The window server's own notes of which Spaces a window is on (private calls yabai and AltTab use): how one on
/// another Space is told from one an app has made and not shown, which no public list does.
struct Spaces {
    connection: i32,
    of_windows: unsafe extern "C" fn(i32, i32, Raw) -> *const CFArray,
    kind: Option<unsafe extern "C" fn(i32, u64) -> i32>,
}

/// A Space's kind when it's one full-screen window's own.
const SPACE_FULLSCREEN: i32 = 4;

fn spaces() -> Option<Spaces> {
    unsafe {
        let sky = dlopen(c"/System/Library/PrivateFrameworks/SkyLight.framework/SkyLight".as_ptr(), 1);
        if sky.is_null() {
            return None;
        }
        let find = |name: &std::ffi::CStr| {
            let found = dlsym(sky, name.as_ptr());
            (!found.is_null()).then_some(found)
        };
        let connection = std::mem::transmute::<*mut std::ffi::c_void, unsafe extern "C" fn() -> i32>(find(c"SLSMainConnectionID")?);
        Some(Spaces {
            connection: connection(),
            of_windows: std::mem::transmute::<*mut std::ffi::c_void, unsafe extern "C" fn(i32, i32, Raw) -> *const CFArray>(find(c"SLSCopySpacesForWindows")?),
            kind: find(c"SLSSpaceGetType").map(|found| std::mem::transmute::<*mut std::ffi::c_void, unsafe extern "C" fn(i32, u64) -> i32>(found)),
        })
    }
}

impl Spaces {
    /// The Spaces any of these windows is on.
    fn of(&self, windows: &[u32]) -> Vec<u64> {
        let ids: Vec<_> = windows.iter().map(|&id| CFNumber::new_i32(id as i32)).collect();
        let ids = CFArray::from_retained_objects(&ids);
        // 7: every kind of Space, showing or not.
        let found = unsafe { (self.of_windows)(self.connection, 7, (&*ids as *const CFArray<CFNumber>).cast()) };
        let Some(found) = NonNull::new(found as *mut CFArray<CFNumber>) else { return Vec::new() };
        let found: CFRetained<CFArray<CFNumber>> = unsafe { CFRetained::from_raw(found) };
        found.iter().filter_map(|space| space.as_i64()).map(|space| space as u64).collect()
    }

    fn fullscreen(&self, space: u64) -> bool {
        self.kind.is_some_and(|kind| unsafe { kind(self.connection, space) } == SPACE_FULLSCREEN)
    }
}

/// The screens, the main one first: each one's frame, and whether it's the laptop's own.
fn displays() -> Vec<((f64, f64, f64, f64), bool)> {
    use objc2_core_graphics::{CGDisplayBounds, CGDisplayIsBuiltin, CGGetActiveDisplayList};
    let mut ids = [0u32; 16];
    let mut count = 0u32;
    unsafe { CGGetActiveDisplayList(ids.len() as u32, ids.as_mut_ptr(), &mut count) };
    ids[..(count as usize).min(ids.len())]
        .iter()
        .map(|&id| {
            let bounds = CGDisplayBounds(id);
            ((bounds.origin.x, bounds.origin.y, bounds.size.width, bounds.size.height), CGDisplayIsBuiltin(id))
        })
        .collect()
}

/// One window as `windows` tells it.
struct Told {
    pid: i32,
    id: Option<u32>,
    title: Option<String>,
    frame: Option<(f64, f64, f64, f64)>,
    minimized: bool,
    fullscreen: bool,
    hidden: bool,
}

/// The Mac's own shell: the Dock, which draws Mission Control and Launchpad, and Stage Manager's strip.
const SHELL: &[&str] = &["com.apple.dock", "com.apple.WindowManager"];
/// The layer the Dock's own strip is on (kCGDockWindowLevel).
const DOCK_LAYER: i64 = 20;

/// The window server's list without the shell's windows, and whether one of them lies over everything: Mission Control
/// is a window of the Dock's, as big as the screen and on the layer of ordinary ones. Until 2026-12-24 it was listed as
/// a window someone could work in, and every other as covered by it. (Its window for the Dock's own strip is as big,
/// and always there, on the Dock's layer.)
fn without_shell(windows: Vec<WindowInfo>, screens: &[(f64, f64, f64, f64)], shell: impl Fn(i32) -> bool) -> (Vec<WindowInfo>, bool) {
    let mut known: std::collections::HashMap<i32, bool> = std::collections::HashMap::new();
    let (theirs, rest): (Vec<_>, Vec<_>) = windows.into_iter().partition(|window| *known.entry(window.pid).or_insert_with(|| shell(window.pid)));
    let over = theirs.iter().any(|window| (0..DOCK_LAYER).contains(&window.layer) && window.alpha > 0.05 && window.bounds.is_some_and(|(_, _, w, h)| screens.iter().any(|screen| w >= screen.2 && h >= screen.3)));
    (rest, over)
}

/// Every ordinary window of every running app, and where each is (landmarks.rs standing): in front, showing, covered,
/// in the Dock, full screen, on another Space, or its app hidden. Those on screen come first, front to back.
///
/// What an app says of itself (AXWindows) gives the titles, with Accessibility alone, and which are minimized or full
/// screen; the window server's list says what's drawn and in what order. An app doesn't list its windows on other
/// Spaces, so those are taken from the window server, which also lists windows an app has made and never shown: only
/// one that is on a Space that isn't showing counts. Its title needs Screen Recording and is null without.
///
/// An app that isn't answering can't say what it has in the Dock, and one there was no time to ask wasn't asked: their
/// pids are in `unanswered` and `unasked` (their names in `names`), as "no window" would be a guess, and `partial` is
/// true. `overview`: Mission Control lies over it all, so what shows, and where, is how it draws them.
/// `only`: one app's. `exclude`: apps left out (Jester's own); what their windows cover is still covered.
pub fn windows(only: Option<i32>, exclude: &[i32]) -> Result<Value> {
    use crate::landmarks::{screen_of, shown_part, standing, Standing};
    if !unsafe { AXIsProcessTrusted() } {
        return Err("Accessibility permission has not been granted".into());
    }
    /// How long anything asked of the Mac as a whole may wait, which is one setting for the whole driver: put back after.
    struct Hurry;
    impl Hurry {
        fn set(seconds: f32) {
            unsafe { AXUIElement::new_system_wide().set_messaging_timeout(seconds) };
        }
    }
    impl Drop for Hurry {
        fn drop(&mut self) {
            Hurry::set(AX_TIMEOUT_S);
        }
    }
    let started = Instant::now();
    // Which app is active is asked of the Mac, and an app stuck while opening holds that answer up. Until 2026-12-24 that
    // was waited on for a second and a half, out of the time there is to ask the apps: so none was asked, and the stuck
    // one, the one thing worth saying, was among those there had been no time for.
    let _hurry = Hurry;
    Hurry::set(WINDOWS_TIMEOUT_S);
    let screens = displays();
    let frames: Vec<_> = screens.iter().map(|(frame, _)| *frame).collect();
    let shell = |pid: i32| NSRunningApplication::runningApplicationWithProcessIdentifier(pid).and_then(|app| app.bundleIdentifier()).is_some_and(|id| SHELL.contains(&id.to_string().as_str()));
    let (drawn, overview) = without_shell(on_screen_windows()?, &frames, shell);
    let (all, _) = without_shell(server_windows(CGWindowListOption::ExcludeDesktopElements).unwrap_or_default(), &frames, shell);
    let active = active_pid();
    let seen = |window: &WindowInfo| ordinary(window) && window.alpha > 0.05;
    let wanted = |pid: i32| only.is_none_or(|only| only == pid) && !exclude.contains(&pid);
    // The apps in the Dock, and any other with a window of its own on screen (a menu-bar app's settings).
    let mut apps: Vec<(i32, Option<String>)> = Vec::new();
    for pid in all_pids()?.into_iter().filter(|&pid| wanted(pid)) {
        let Some(app) = NSRunningApplication::runningApplicationWithProcessIdentifier(pid) else { continue };
        let regular = app.activationPolicy() == NSApplicationActivationPolicy::Regular;
        if !app.isTerminated() && (regular || only.is_some() || all.iter().any(|window| window.pid == pid && seen(window))) {
            apps.push((pid, app.localizedName().map(|name| name.to_string())));
        }
    }
    // The app in front is asked first, then those with windows showing: what runs out of time is the least missed.
    apps.sort_by_key(|(pid, _)| if Some(*pid) == active { 0 } else { 1 + drawn.iter().position(|window| window.pid == *pid && seen(window)).unwrap_or(usize::MAX - 1) });
    let names = CFArray::from_retained_objects(&["AXTitle", "AXSubrole", "AXMinimized", "AXFullScreen"].map(CFString::from_static_str));
    let spaces = spaces();
    let showing = spaces.as_ref().map(|spaces| spaces.of(&drawn.iter().filter(|window| window.layer == 0 && window.id != 0).map(|window| window.id).collect::<Vec<_>>())).unwrap_or_default();
    let mut told: Vec<Told> = Vec::new();
    let (mut unanswered, mut unasked): (Vec<i32>, Vec<i32>) = Default::default();
    let asking = Instant::now();
    for (pid, _) in &apps {
        let pid = *pid;
        let app = unsafe { AXUIElement::new_application(pid) };
        unsafe { app.set_messaging_timeout(WINDOWS_TIMEOUT_S) };
        let late = asking.elapsed() > WINDOWS_BUDGET;
        let listed = if late { Err(AXError::CannotComplete) } else { listed_windows(&app) };
        let silent = matches!(listed, Err(AXError::CannotComplete));
        if silent {
            if late { &mut unasked } else { &mut unanswered }.push(pid);
        }
        let hidden = !silent && bool_attribute(&app, "AXHidden") == Some(true);
        let answered = listed.is_ok();
        let from = told.len();
        for window in listed.unwrap_or_default() {
            unsafe { window.set_messaging_timeout(WINDOWS_TIMEOUT_S) };
            let Some(values) = read_values(&window, &names) else {
                // Closed since it was listed, or its app has stopped answering: then the rest of them would each be waited for.
                if matches!(listed_windows(&app), Err(AXError::CannotComplete)) {
                    unanswered.push(pid);
                    break;
                }
                continue;
            };
            let text = |i: usize| values[i].as_deref().and_then(text_value);
            let flag = |i: usize| values[i].as_deref().and_then(number_value).is_some_and(|flag| flag != 0.0);
            let id = window_number(&window);
            let minimized = flag(2);
            let subrole = text(1);
            let is_drawn = id.is_some_and(|id| drawn.iter().any(|window| window.id == id && window.layer == 0));
            let frame = frame_rect(&window);
            // A window someone works in: a document's or a dialog's, or one its app describes no better, seen and big
            // enough. Palettes, tooltips and panels that float over everything aren't.
            let own = matches!(subrole.as_deref(), Some("AXStandardWindow" | "AXDialog")) || minimized || (is_drawn && !matches!(subrole.as_deref(), Some("AXFloatingWindow" | "AXSystemFloatingWindow")));
            if !own || frame.is_some_and(|(_, _, w, h)| w < MIN_WINDOW.0 || h < MIN_WINDOW.1) {
                continue;
            }
            told.push(Told { pid, id, title: text(0), frame, minimized, fullscreen: flag(3), hidden });
        }
        let known: Vec<u32> = told[from..].iter().filter_map(|window| window.id).collect();
        // Drawn, and not among those the app listed: the window server's word for an app that didn't answer. One that
        // did has its own reasons (Chrome in full screen draws its toolbar as windows of their own).
        let shown = known.iter().any(|id| drawn.iter().any(|window| window.id == *id));
        for window in drawn.iter().filter(|window| window.pid == pid && seen(window) && !known.contains(&window.id)) {
            if !(answered && shown) {
                told.push(Told { pid, id: Some(window.id), title: window.title.clone(), frame: window.bounds, minimized: false, fullscreen: false, hidden: false });
            }
        }
        let Some(spaces) = &spaces else { continue };
        for window in all.iter().filter(|window| window.pid == pid && seen(window) && !known.contains(&window.id) && !drawn.iter().any(|drawn| drawn.id == window.id)) {
            let on = spaces.of(&[window.id]);
            if on.is_empty() || on.iter().any(|space| showing.contains(space)) {
                continue;
            }
            told.push(Told { pid, id: Some(window.id), title: window.title.clone(), frame: window.bounds, minimized: false, fullscreen: on.iter().any(|&space| spaces.fullscreen(space)), hidden });
        }
    }
    let place = |window: &Told| window.id.and_then(|id| drawn.iter().position(|drawn| drawn.id == id && drawn.layer == 0));
    told.sort_by_key(|window| place(window).unwrap_or(usize::MAX));
    let named = |at: usize| if screens[at].1 { "laptop" } else { "monitor" };
    let rect = |(x, y, w, h): (f64, f64, f64, f64)| json!({ "x": x.round(), "y": y.round(), "w": w.round(), "h": h.round() });
    // As front_of: macOS won't always say which app is active (nothing has the keyboard), and then it's the first drawn's,
    // of all there are and not only those asked for.
    let owner = active.or_else(|| drawn.iter().find(|window| seen(window)).map(|window| window.pid));
    let front = told.iter().position(|window| place(window).is_some() && owner == Some(window.pid));
    let list: Vec<Value> = told
        .iter()
        .enumerate()
        .map(|(i, window)| {
            let at = place(window);
            let above: Vec<_> = at.map(|at| drawn[..at].iter().filter(|window| window.layer == 0 && window.alpha > 0.05).filter_map(|window| window.bounds).collect()).unwrap_or_default();
            let shown = if at.is_some() { window.frame.map_or(1.0, |frame| shown_part(frame, &above, &frames)) } else { 0.0 };
            let state = standing(Standing { hidden: window.hidden, minimized: window.minimized, drawn: at.is_some(), front: front == Some(i), fullscreen: window.fullscreen, shown });
            let mut entry = json!({
                "pid": window.pid,
                "app": apps.iter().find(|(pid, _)| *pid == window.pid).and_then(|(_, name)| name.clone()).or_else(|| drawn.iter().find(|drawn| drawn.pid == window.pid).and_then(|drawn| drawn.owner.clone())),
                "title": window.title,
                "id": window.id,
                "screen": window.frame.and_then(|frame| screen_of(frame, &frames)).map(|at| json!({ "index": at, "name": named(at) })),
                "frame": window.frame.map(rect),
                "state": state,
            });
            if window.fullscreen {
                entry["fullscreen"] = json!(true);
            }
            if at.is_some() {
                entry["shown"] = json!((shown * 100.0).round());
            }
            entry
        })
        .collect();
    let screens: Vec<Value> = screens.iter().enumerate().map(|(i, (frame, _))| json!({ "index": i, "name": named(i), "main": i == 0, "frame": rect(*frame) })).collect();
    let partial = !unanswered.is_empty() || !unasked.is_empty();
    let names: Map<String, Value> = apps.iter().filter(|(pid, _)| unanswered.contains(pid) || unasked.contains(pid)).map(|(pid, name)| (pid.to_string(), json!(name))).collect();
    let mut reply = json!({ "windows": list, "screens": screens, "active": active, "partial": partial, "unanswered": unanswered, "unasked": unasked, "names": names, "ms": started.elapsed().as_millis() as u64 });
    if overview {
        reply["overview"] = json!(true);
    }
    Ok(reply)
}
// ---- windows: end ----

/// Whether a window's minimize button works: its yellow button there and enabled, or, with no button to read (a
/// window drawing its own title bar), AXMinimized settable.
fn minimizable(window: &AXUIElement) -> bool {
    match attribute(window, "AXMinimizeButton").and_then(|button| button.downcast::<AXUIElement>().ok()) {
        Some(button) => bool_attribute(&button, "AXEnabled") != Some(false),
        None => settable(window, "AXMinimized"),
    }
}

/// How long one minimizeWindows works before answering with what it's done (`unfinished`: there's more): well
/// inside the voice's wait for an answer, so an app slow with many windows is asked again rather than given up on,
/// and never leaves a stale request on this thread holding up the next app's.
const MINIMIZE_BUDGET: std::time::Duration = std::time::Duration::from_millis(1500);

/// Every standard window of `pid` (or, with `all`, of every app in the Dock on screen but `exclude`) put in the
/// Dock, as its minimize button would: {minimized, skipped: [{app, pid, title, why}], apps: [{pid, app, minimized}],
/// unfinished}. Out of time (MINIMIZE_BUDGET), it stops between windows and says `unfinished`; asked again, the
/// windows already in the Dock are passed over.
/// Sheets, panels, dialogs and windows already in the Dock are passed over without a word (protocol.rs
/// minimize_verdict). Never hides an app, and never touches Finder's desktop, which isn't one of its AXWindows.
pub fn minimize_windows(pid: Option<i32>, all: bool, exclude: &[i32]) -> Result<Value> {
    use crate::protocol::{minimize_targets, minimize_verdict, MinimizeVerdict};
    if !unsafe { AXIsProcessTrusted() } {
        return Err("Accessibility permission has not been granted".into());
    }
    unsafe { AXUIElement::new_system_wide().set_messaging_timeout(AX_TIMEOUT_S) };
    let running_now: Vec<(i32, bool, bool)> = if all {
        all_pids()?
            .into_iter()
            .filter_map(|pid| {
                let app = NSRunningApplication::runningApplicationWithProcessIdentifier(pid)?;
                (!app.isTerminated()).then(|| (pid, app.activationPolicy() == NSApplicationActivationPolicy::Regular, app.isHidden()))
            })
            .collect()
    } else {
        Vec::new()
    };
    let targets = minimize_targets(&running_now, pid, all, exclude)?;
    let (mut minimized, mut skipped, mut apps) = (0usize, Vec::new(), Vec::new());
    let started = std::time::Instant::now();
    let mut unfinished = false;
    'apps: for pid in targets {
        if started.elapsed() > MINIMIZE_BUDGET {
            unfinished = true;
            break;
        }
        let name = if all { NSRunningApplication::runningApplicationWithProcessIdentifier(pid).and_then(|app| app.localizedName()) } else { running(pid)?.localizedName() }
            .map(|name| name.to_string());
        let app = with_timeout(unsafe { AXUIElement::new_application(pid) });
        let windows = match listed_windows(&app) {
            Ok(windows) => windows,
            Err(AXError::CannotComplete) => {
                skipped.push(json!({ "app": name, "pid": pid, "title": null, "why": "it isn’t answering" }));
                continue;
            }
            // No windows (AXNoValue), or none it lists.
            Err(_) => Vec::new(),
        };
        let mut done = 0usize;
        for window in windows {
            if started.elapsed() > MINIMIZE_BUDGET {
                unfinished = true;
                minimized += done;
                apps.push(json!({ "pid": pid, "app": name, "minimized": done }));
                break 'apps;
            }
            let standard = string_attribute(&window, "AXSubrole").as_deref() == Some("AXStandardWindow");
            let in_dock = bool_attribute(&window, "AXMinimized") == Some(true);
            let fullscreen = standard && !in_dock && bool_attribute(&window, "AXFullScreen") == Some(true);
            let verdict = minimize_verdict(standard, in_dock, fullscreen, !standard || in_dock || fullscreen || minimizable(&window));
            let why = match verdict {
                MinimizeVerdict::Pass => continue,
                MinimizeVerdict::Stays(why) => Some(why),
                MinimizeVerdict::Minimize => match set_attribute(&window, "AXMinimized", CFBoolean::new(true)) {
                    AXError::Success => None,
                    // Answered late, which still applies what it was sent (as with written values).
                    _ if settles(|| bool_attribute(&window, "AXMinimized") == Some(true)) => None,
                    _ => Some("it wouldn’t go"),
                },
            };
            match why {
                None => done += 1,
                Some(why) => skipped.push(json!({ "app": name, "pid": pid, "title": string_attribute(&window, "AXTitle"), "why": why })),
            }
        }
        minimized += done;
        apps.push(json!({ "pid": pid, "app": name, "minimized": done }));
    }
    Ok(json!({ "minimized": minimized, "skipped": skipped, "apps": apps, "unfinished": unfinished }))
}
// ---- minimizeWindows: end ----

/// SkyLight's call that puts a process in front, as clicking its Dock icon does:
/// (process serial number, a window of its or 0, how).
fn set_front_call() -> Option<unsafe extern "C" fn(Raw, u32, u32) -> i32> {
    static CALL: std::sync::OnceLock<Option<usize>> = std::sync::OnceLock::new();
    let call = (*CALL.get_or_init(|| {
        let sky = unsafe { dlopen(c"/System/Library/PrivateFrameworks/SkyLight.framework/SkyLight".as_ptr(), 1) };
        if sky.is_null() {
            return None;
        }
        let found = unsafe { dlsym(sky, c"_SLPSSetFrontProcessWithOptions".as_ptr()) };
        (!found.is_null()).then_some(found as usize)
    }))?;
    Some(unsafe { std::mem::transmute::<usize, unsafe extern "C" fn(Raw, u32, u32) -> i32>(call) })
}

/// The ways set_front_call brings a process forward (yabai's names): with one
/// window, as a user's click would, or with none.
const FRONT_USER_GENERATED: u32 = 0x200;
const FRONT_NO_WINDOWS: u32 = 0x400;

/// Tells an app one of its windows is key, as a click on it would (yabai's
/// make-key-window: the window server's records 1 and 2).
fn make_key(calls: &Behind, process: &[u32; 2], window: u32) {
    for kind in [0x01u8, 0x02] {
        let mut record = [0u8; 0xF8];
        record[0x04] = 0xF8;
        record[0x08] = kind;
        record[0x3A] = 0x10;
        record[0x3C..0x40].copy_from_slice(&window.to_le_bytes());
        record[0x20..0x30].fill(0xFF);
        unsafe { (calls.record)(process.as_ptr().cast(), record.as_ptr().cast()) };
    }
}

/// The first of an app's windows that's in the Dock, an ordinary one before a panel or a dialog.
fn docked_window(app: &AXUIElement) -> Option<CFRetained<AXUIElement>> {
    let docked: Vec<_> = listed_windows(app).ok()?.into_iter().filter(|window| bool_attribute(window, "AXMinimized") == Some(true)).collect();
    docked.iter().find(|window| string_attribute(window, "AXSubrole").as_deref() == Some("AXStandardWindow")).or(docked.first()).cloned()
}

/// A running app brought to the front, its main window with it. `open -a` is
/// asked first (voice-runner.js): it starts an app, and gives one with no
/// window a new one. But since macOS 14 an app can't simply hand the front to
/// another, and on 2026-12-15 "open Spotify" was told "Spotify didn't come to
/// the front" seven times in a row (Spotify running on the monitor, Chrome
/// full screen on the laptop); an `open -a` from a background job brought it
/// forward at once, so what got in the way isn't known. This is the window
/// server's own way, which yabai, AltTab and Rectangle use: the process put
/// in front with its window, that window made key, and raised.
pub fn activate_app(pid: i32) -> Result<()> {
    let calls = behind().ok_or("the window server's calls aren't there")?;
    let front = set_front_call().ok_or("the window server's call for the front isn't there")?;
    let mut process = [0u32; 2];
    if unsafe { (calls.process)(pid, process.as_mut_ptr().cast()) } != 0 {
        return Err(format!("no app is running as process {pid}"));
    }
    // The window it counts as its main one, brought back first if it's in the Dock; else its front-most on screen.
    let app = with_timeout(unsafe { AXUIElement::new_application(pid) });
    // A hidden app comes forward with nothing to see: it's shown first.
    if bool_attribute(&app, "AXHidden") == Some(true) {
        set_attribute(&app, "AXHidden", CFBoolean::new(false));
    }
    let main = ["AXMainWindow", "AXFocusedWindow"]
        .iter()
        .find_map(|name| attribute(&app, name).and_then(|window| window.downcast::<AXUIElement>().ok()))
        // With every window in the Dock there may be no main one, and it came forward with nothing on screen, which
        // counts as not coming at all (2026-12-24): one is taken out, the first that's a window of its own kind.
        .or_else(|| if top_window(pid).is_none() { docked_window(&app) } else { None });
    if let Some(main) = &main {
        if bool_attribute(main, "AXMinimized") == Some(true) {
            set_attribute(main, "AXMinimized", CFBoolean::new(false));
        }
    }
    let window = main.as_deref().and_then(window_number).or_else(|| top_window(pid)).unwrap_or(0);
    let error = unsafe { front(process.as_ptr().cast(), window, if window != 0 { FRONT_USER_GENERATED } else { FRONT_NO_WINDOWS }) };
    if error != 0 {
        return Err(format!("the window server wouldn't bring it forward (error {error})"));
    }
    if window != 0 {
        make_key(calls, &process, window);
        if let Some(main) = &main {
            perform(main, "AXRaise");
        }
    }
    Ok(())
}

/// Whether an element's frame holds the point: an answer that doesn't is about
/// something else (an app's menu bar, given for a point it doesn't own).
fn frame_contains(element: &AXUIElement, x: f64, y: f64) -> bool {
    frame_rect(element).is_some_and(|(fx, fy, fw, fh)| x >= fx - 2.0 && y >= fy - 2.0 && x <= fx + fw + 2.0 && y <= fy + fh + 2.0)
}

fn with_timeout(element: CFRetained<AXUIElement>) -> CFRetained<AXUIElement> {
    unsafe { element.set_messaging_timeout(AX_TIMEOUT_S) };
    element
}

/// Jester's overlay page's title (src/overlay/overlay.html): its windows lie
/// over every display and are never what is meant.
const JESTER_OVERLAY: &str = "Jester overlay";

/// An answer worth keeping: its frame holds the point, and it isn't Jester's overlay.
fn real_target(element: &AXUIElement, x: f64, y: f64) -> bool {
    frame_contains(element, x, y) && window_title(element).as_deref() != Some(JESTER_OVERLAY)
}

/// One line of `trace`: what an answer was, and why it was or wasn't kept.
fn trace_entry(source: Value, answer: &std::result::Result<CFRetained<AXUIElement>, String>, kept: bool) -> Value {
    match answer {
        Ok(element) => json!({ "asked": source, "role": string_attribute(element, "AXRole"), "window": window_title(element), "frame": frame(element), "kept": kept }),
        Err(error) => json!({ "asked": source, "error": error }),
    }
}

/// What is under a point, as macOS answers it, checked: an answer whose
/// frame doesn't hold the point (another app's menu bar) or that is Jester's
/// own overlay is no answer. Jester hides its overlay while it asks, as an
/// Electron window over everything makes macOS's answer fail outright; other
/// apps' click-through overlays don't. `trace` records what came back.
fn element_under(x: f64, y: f64, trace: &mut Option<Vec<Value>>) -> Result<CFRetained<AXUIElement>> {
    let system = with_timeout(unsafe { AXUIElement::new_system_wide() });
    let answer = hit(&system, x, y);
    let kept = answer.as_ref().is_ok_and(|element| real_target(element, x, y));
    if let Some(trace) = trace {
        trace.push(trace_entry(json!("system"), &answer, kept));
    }
    match answer {
        Ok(element) if kept => Ok(element),
        Ok(_) => Err(format!("nothing to aim at under {x},{y}")),
        Err(error) => Err(error),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_the_users_own_plain_esc_counts() {
        assert!(users_escape(ESCAPE, 0, 0, 0));
        assert!(users_escape(ESCAPE, 0, 0, CGEventFlags::MaskShift.0), "shift is no chord");
        assert!(!users_escape(ESCAPE, 0, OWN_EVENT_STAMP, 0), "one Jester posted isn't theirs");
        assert!(!users_escape(ESCAPE, 1, 0, 0), "a held key repeating isn't a second press");
        assert!(!users_escape(ESCAPE, 0, 0, CGEventFlags::MaskCommand.0 | CGEventFlags::MaskAlternate.0), "⌘⌥Esc is Force Quit's");
        assert!(!users_escape(0x24, 0, 0, 0), "Return isn't Esc");
    }

    #[test]
    fn every_event_jester_posts_carries_his_stamp() {
        let event = CGEvent::new_keyboard_event(None, ESCAPE as u16, true).unwrap();
        stamp(&event);
        assert_eq!(CGEvent::integer_value_field(Some(&event), CGEventField::EventSourceUserData), OWN_EVENT_STAMP);
    }

    #[test]
    fn mission_control_is_no_window_and_covers_none() {
        const SCREEN: (f64, f64, f64, f64) = (0.0, 0.0, 1512.0, 982.0);
        let window = |id: u32, pid: i32, layer: i64, bounds| WindowInfo { id, pid, layer, bounds: Some(bounds), owner: None, title: None, alpha: 1.0 };
        let ids = |windows: &[WindowInfo]| windows.iter().map(|window| window.id).collect::<Vec<_>>();
        let dock = |pid: i32| pid == 7;
        // Closed: the Dock's strip is a window as big as the screen, and says nothing.
        let (rest, over) = without_shell(vec![window(1, 7, DOCK_LAYER, SCREEN), window(2, 3, 0, SCREEN)], &[SCREEN], dock);
        assert_eq!((ids(&rest), over), (vec![2], false));
        let (rest, over) = without_shell(vec![window(1, 7, DOCK_LAYER, SCREEN), window(4, 7, 0, SCREEN), window(2, 3, 0, (90.0, 90.0, 677.0, 391.0))], &[SCREEN], dock);
        assert_eq!((ids(&rest), over), (vec![2], true));
        // Someone else's window over everything is only a window.
        assert!(!without_shell(vec![window(2, 3, 0, SCREEN)], &[SCREEN], dock).1);
    }

    // ---- landmarks: begin ----
    fn words(text: &str) -> Option<CFRetained<CFType>> {
        let text: CFRetained<CFString> = CFString::from_str(text);
        Some(unsafe { CFRetained::cast_unchecked(text) })
    }

    fn figure(number: f64) -> Option<CFRetained<CFType>> {
        Some(unsafe { CFRetained::cast_unchecked(CFNumber::new_f64(number)) })
    }

    fn node(role: &str, title: Option<&str>, children: &[usize]) -> Read<usize> {
        Read {
            role: Some(role.into()),
            subrole: None,
            title: title.map(String::from),
            description: None,
            value: None,
            placeholder: None,
            help: None,
            enabled: Some(true),
            focused: None,
            selected: None,
            frame: Some((100.0, 200.0, 80.0, 20.0)),
            children: children.to_vec(),
            more: None,
        }
    }

    /// A shop's window: a toolbar, a sidebar, a page with a priced button, a picture, a password, a table, a sheet.
    fn shop(at: usize) -> Option<Read<usize>> {
        let read = |mut node: Read<usize>, change: &dyn Fn(&mut Read<usize>)| {
            change(&mut node);
            node
        };
        Some(match at {
            0 => read(node("AXWindow", Some("Shop"), &[1, 4, 7, 24]), &|n| n.frame = Some((0.0, 0.0, 1000.0, 800.0))),
            1 => read(node("AXToolbar", None, &[2, 3]), &|n| n.frame = Some((0.0, 0.0, 1000.0, 50.0))),
            2 => read(node("AXButton", None, &[]), &|n| n.subrole = Some("AXCloseButton".into())),
            3 => read(node("AXPopUpButton", Some("Size"), &[]), &|n| n.value = words("Medium")),
            4 => read(node("AXScrollArea", None, &[5]), &|n| n.frame = Some((0.0, 50.0, 200.0, 750.0))),
            5 => node("AXRow", Some("Lamps"), &[6]),
            6 => read(node("AXStaticText", None, &[]), &|n| n.value = words("Lamps")),
            7 => read(node("AXWebArea", Some("Desk lamp"), &[8, 10, 12, 13, 14, 15, 17, 20, 23]), &|n| {
                n.frame = Some((200.0, 50.0, 800.0, 750.0));
                n.more = Some(Box::new(More { url: Some("https://shop.example/lamp?session=secret".into()), ..More::default() }));
            }),
            8 => read(node("AXHeading", None, &[9]), &|n| n.value = figure(2.0)),
            9 => read(node("AXStaticText", None, &[]), &|n| n.value = words("Desk lamp")),
            10 => node("AXButton", Some("Buy"), &[11]),
            11 => read(node("AXStaticText", None, &[]), &|n| n.value = words("$5")),
            12 => read(node("AXImage", None, &[]), &|n| n.description = Some("A brass lamp".into())),
            13 => read(node("AXTextField", Some("Password"), &[22]), &|n| {
                n.subrole = Some("AXSecureTextField".into());
                n.value = words("hunter2");
            }),
            14 => read(node("AXSlider", Some("Brightness"), &[]), &|n| {
                n.value = figure(40.0);
                n.more = Some(Box::new(More { min: Some(0.0), max: Some(100.0), ..More::default() }));
            }),
            15 => read(node("AXTable", Some("Orders"), &[16]), &|n| n.more = Some(Box::new(More { rows: Some(12), columns: Some(3), ..More::default() }))),
            16 => read(node("AXCell", None, &[]), &|n| n.value = words("Paid")),
            17 => node("AXHeading", None, &[18]),
            18 => read(node("AXLink", None, &[19]), &|n| n.more = Some(Box::new(More { url: Some("https://shop.example/help?u=1".into()), ..More::default() }))),
            19 => read(node("AXStaticText", None, &[]), &|n| n.value = words("Help")),
            20 => read(node("AXProgressIndicator", Some("Loading"), &[]), &|n| n.value = figure(0.5)),
            // No app is known to put a password's text in its tree; the landmarks wouldn't pass it on if one did.
            22 => read(node("AXStaticText", None, &[]), &|n| n.value = words("hunter2")),
            23 => node("AXImage", None, &[]),
            24 => read(node("AXSheet", Some("Save changes?"), &[25, 26]), &|n| n.frame = Some((300.0, 100.0, 400.0, 200.0))),
            25 => node("AXButton", Some("Save"), &[]),
            26 => read(node("AXCheckBox", Some("Remember"), &[]), &|n| n.value = figure(1.0)),
            _ => return None,
        })
    }

    fn walked(limit: usize, budget: Option<Duration>) -> Walked<usize> {
        // What the landmarks alone are read with is there only when it was asked for, as an app's own would be.
        let read = |at: &usize, more: bool| shop(*at).map(|mut node| { node.more = node.more.filter(|_| more); node });
        let wanted = budget.map(|budget| MarksWanted { budget, main_button: Some(25) });
        walk(&0, Some((0.0, 0.0, 1000.0, 800.0)), |at| *at as u64, read, limit, false, wanted.as_ref())
    }

    #[test]
    fn landmarks_never_change_the_elements() {
        // To the letter: ids, order, fields, where a limit cuts them, and what each number is acted on as. The
        // approval guards count elements and measure distance in this list.
        for limit in [1, 4, 300] {
            let plain = walked(limit, None);
            assert!(plain.landmarks.is_none());
            for budget in [Duration::ZERO, Duration::from_secs(30)] {
                let with = walked(limit, Some(budget));
                assert_eq!(serde_json::to_string(&with.elements).unwrap(), serde_json::to_string(&plain.elements).unwrap());
                assert_eq!((with.handles, with.truncated, with.visits), (plain.handles.clone(), plain.truncated, plain.visits));
                let (list, partial) = with.landmarks.unwrap();
                assert_eq!(partial, budget.is_zero(), "out of time is said");
                assert_eq!(list.is_empty(), budget.is_zero());
            }
        }
    }

    #[test]
    fn the_elements_are_the_ones_a_snapshot_always_listed() {
        let plain = walked(300, None);
        let lines: Vec<String> = plain.elements.iter().map(|e| format!("{} {} {}", e["id"], e["role"].as_str().unwrap(), e["label"].as_str().unwrap_or("-"))).collect();
        assert_eq!(lines, [
            "0 button -", "1 popup Size", "2 row Lamps", "3 text Lamps", "4 heading Desk lamp", "5 button Buy", "6 password Password", "7 text hunter2",
            "8 slider Brightness", "9 heading -", "10 link Help", "11 button Save", "12 checkbox Remember",
        ]);
        assert_eq!(plain.elements[5], json!({ "id": 5, "role": "button", "label": "Buy", "depth": 2, "frame": { "x": 100.0, "y": 200.0, "w": 80.0, "h": 20.0 } }));
        assert_eq!(plain.elements[11]["in"], "Save changes?");
    }

    #[test]
    fn landmarks_say_what_the_elements_leave_out() {
        let (list, _) = walked(300, Some(Duration::from_secs(30))).landmarks.unwrap();
        let of = |kind: &str| list.iter().filter(|mark| mark["kind"] == kind).collect::<Vec<_>>();
        let named = |label: &str| list.iter().find(|mark| mark["label"] == label).unwrap_or_else(|| panic!("{label}"));
        assert_eq!(named("Close window")["region"], "toolbar");
        assert_eq!((&named("Size")["kind"], &named("Size")["value"]), (&json!("menu"), &json!("Medium")));
        assert_eq!(named("Lamps")["region"], "sidebar");
        assert_eq!((&named("Buy")["text"], &named("Buy")["id"]), (&json!("$5"), &json!(5)));
        assert_eq!(named("Desk lamp")["kind"], "page");
        assert_eq!(named("Desk lamp")["url"], "shop.example/lamp");
        assert_eq!(of("heading")[0]["level"], 2);
        assert_eq!(of("heading")[0]["label"], "Desk lamp");
        assert_eq!(of("heading")[1]["label"], "Help", "named by the link it wraps");
        assert_eq!(of("link")[0]["url"], "shop.example/help");
        assert_eq!(of("image").len(), 1, "a small picture with no name says nothing");
        assert_eq!(of("image")[0].get("id"), None);
        assert_eq!((&named("Brightness")["min"], &named("Brightness")["max"], &named("Brightness")["value"]), (&json!(0.0), &json!(100.0), &json!(40.0)));
        assert_eq!((&named("Orders")["rows"], &named("Orders")["columns"]), (&json!(12), &json!(3)));
        assert_eq!(of("cell")[0]["value"], "Paid");
        assert_eq!(named("Loading")["value"], 0.5);
        assert_eq!((&named("Save")["region"], &named("Save")["main"]), (&json!("dialog"), &json!(true)));
        assert_eq!((&named("Remember")["kind"], &named("Remember")["checked"]), (&json!("toggle"), &json!(true)));
        let said = serde_json::to_string(&list).unwrap();
        assert!(!said.contains("hunter2"), "nothing of a password field, nor of what's inside it");
        assert!(!said.contains("secret"), "nor what a link carries after its path");
    }
    // ---- landmarks: end ----

    fn window(pid: i32, layer: i64, bounds: (f64, f64, f64, f64)) -> WindowInfo {
        WindowInfo { id: 0, pid, layer, bounds: Some(bounds), owner: None, title: None, alpha: 1.0 }
    }

    #[test]
    fn the_active_apps_window_is_in_front_whatever_another_screen_lists_first() {
        // As this Mac listed them on 2026-12-07: Chrome full screen on the laptop keeps its toolbar strips over
        // every app's windows, so Code, just brought forward on the monitor, came third.
        const CHROME: i32 = 805;
        const CODE: i32 = 795;
        const JESTER: i32 = 16628;
        let listed = [
            window(JESTER, 1000, (0.0, 34.0, 1512.0, 982.0)),
            window(CHROME, 0, (0.0, 33.0, 1512.0, 41.0)),
            window(CHROME, 0, (0.0, 74.0, 1512.0, 81.0)),
            window(CODE, 0, (-1920.0, -67.0, 1920.0, 1049.0)),
            window(CHROME, 0, (0.0, 155.0, 1512.0, 827.0)),
        ];
        let front = |active, skip| front_of(&listed, active, skip).map(|window| (window.pid, window.bounds));
        assert_eq!(front(Some(CODE), None), Some((CODE, Some((-1920.0, -67.0, 1920.0, 1049.0)))));
        assert_eq!(front(Some(CHROME), None), Some((CHROME, Some((0.0, 74.0, 1512.0, 81.0)))));
        // Not known (no Accessibility), or active with no ordinary window on screen (Jester's overlay is above
        // layer 0): the first listed, as before.
        assert_eq!(front(None, None).map(|(pid, _)| pid), Some(CHROME));
        assert_eq!(front(Some(JESTER), None).map(|(pid, _)| pid), Some(CHROME));
        // Skipped (a snapshot leaves Jester's own out): never counted, active or not.
        assert_eq!(front(Some(CODE), Some(CODE)).map(|(pid, _)| pid), Some(CHROME));
        // A 1512 × 41 strip isn't a window anyone works in.
        assert!(front_of(&listed[..2], Some(CHROME), None).is_none());
    }
}

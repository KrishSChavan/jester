/**
 * The desktop assistant's eyes and hands: jester-driver's snapshot of the
 * front window, and the accessibility actions, keys and clicks that act on it.
 * The loop (loop.js) has already checked each action and, where it must, had
 * the user approve it; this only does it — to the app it read, or not at all.
 *
 * Accessibility first, as Atticus does: a control's own press, a field's value
 * set outright, a scroll area's own scrolling and a menu command reach the app
 * wherever it is, without the pointer or the keyboard. Keys, typed text and
 * clicks at a point are the fallback.
 *
 * Keystrokes go to whichever app is in front when they're sent, and that can
 * change while a step waits for the user's OK (a click elsewhere, a window
 * coming forward). So before any key or any click at a point, the app the
 * screen was read from is brought back to the front and checked; typing also
 * checks that the keyboard focus is in that app. Failing either, nothing is
 * typed or clicked. What has the focus is checked closed: when it can't be
 * read, nothing is typed.
 *
 * Asked to (`verify`), a step's screen is read again afterwards and compared,
 * so the model learns what its step changed — or that it changed nothing —
 * and that read is the next step's screen.
 *
 * After Atticus 2 (github.com/SaarthurR/atticus-mac, 2026-11-22): a click
 * that changed nothing readable is checked by eye too (a glance at the screen
 * round it, before and after: a canvas, a map or a video changes pixels and
 * no control); a spot in a picture of the window can be clicked where no
 * control is listed; a shortcut is known by the menu command it stands for;
 * text can go in after words already in a field; and the icons at the right
 * of the menu bar open, what they open being read as a window is. A task
 * whose app has gone behind another stays on it: read by its process, and
 * done to where it is. Accessibility's own ways reach it there; what they
 * can't do (a click where it's drawn, keys, text for a web page) is sent to
 * the app itself (the driver's clickBehind, keyBehind and textBehind:
 * macOS's private way in, as Atticus uses), so nothing comes forward and
 * the pointer stays put. Whatever can't be done that way, or showed nothing
 * when it was, is done as it always was: the app brought to the front.
 */

import { parseShortcut } from '../os-actions.js';
import { MEDIA_KEYS, browserApp, menuPath } from './actions.js';
import { runArrangement } from './arranger.js';
import { macNow, maskPieces, namedElements, scrubbedLandmarks, withoutCode } from './landmarks.js';
import { pictureRefusal } from './marks.js';
import { createReadAhead } from './read-ahead.js';
import { elementById, findElements, findTarget, lookFor, plain, screenChanges, screenShape } from './screen.js';

const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
/** After a step, the app gets this long to redraw before the screen is read again. */
const SETTLE_MS = 350;
/** A press that opened something modal: the app answers again after a moment. */
const BUSY_MS = 700;
const SCROLL_PIXELS = 400;
/** Before reading the screen again when a read fails. */
const OBSERVE_RETRY_MS = 400;
/** How long an app brought forward may take to be in front: 20 looks, 100 ms apart. */
const FRONT_TRIES = 20;
/** The processes macOS shows its own dialogs from: permission prompts, alerts, passwords, "wants to control". */
const SYSTEM_DIALOGS = /^(?:UserNotificationCenter|SecurityAgent|CoreServicesUIAgent|universalAccessAuthWarn|coreauthd|loginwindow)$/;
/**
 * The app in front, from a `frontmost` reply: the active one (`app`), unless macOS's own dialog is over everything
 * (`top`, which the driver adds when the first window listed is another app's): then that dialog, as before the
 * driver went by the active app.
 *
 * `active`: the app macOS has active, which the driver adds when the window it gives isn't that app's. The active
 * app has no window of its own on screen then (its last one closed, the desktop clicked, a menu-bar app), and the
 * window on top stands in for it in `app`; but the keyboard is still the active app's, so that is the one in front.
 * Until 2026-12-11 the stand-in was: the app a step was for looked to be in front, so it was never brought forward,
 * and its keys were refused on every try ("isn't in front any more") or, with nothing focused, sent to the other
 * app and called done.
 */
const frontApp = (reply) => (SYSTEM_DIALOGS.test(String(reply?.top?.name || '')) ? reply.top : Number.isInteger(reply?.active?.pid) ? reply.active : reply?.app);
/**
 * The driver's words for an app with no window of its own left on screen (mac.rs visible_window, win.rs): it has
 * quit, or closed its last one. Any other failure to read it is an app that is there and isn't answering.
 */
const NO_WINDOW = /on screen: \[\]|has no windows\b/;
export const NOT_ANSWERING = 'The app being worked on isn’t answering, so its window couldn’t be read.';
export const MACOS_ASKING = 'macOS is asking you something in a dialog of its own, and I can’t work past it: answer it, then say “keep going”.';
/** Between the presses of a key pressed several times. */
const KEY_GAP_MS = 60;
/** Typed text is looked for in its field this often, this many times: a web page's value catches up a frame or two late. */
const READ_BACK_MS = 100;
const READ_BACK_LOOKS = 6;
/** How far scroll_to looks, a page at a time. */
const SCROLL_TO_PAGES = 15;
/** A drag is this many moves, a frame apart, so the app sees it as one. */
const DRAG_STEPS = 12;
/** What the snapshot shows of a field's value: one longer than this holds text the model never saw. */
const SHOWN_VALUE = 200;
/** Text areas whose line breaks are read back at each look of the screen. */
const LINED_FIELDS = 2;
const NO_PASSWORDS = 'Jester never types into password fields.';
const FOCUS_UNKNOWN = 'Jester couldn’t tell what has the keyboard focus, so nothing was typed.';
/** Keys that can't put anything into a field. */
const HARMLESS_KEYS = new Set(['tab', 'escape', 'up', 'down', 'left', 'right', 'pageup', 'pagedown', 'home', 'end']);
/** Fields of one line, whose text a typed answer replaces. */
const LINE_INPUTS = new Set(['textfield', 'searchfield', 'combobox']);
/** Accessibility roles that are text fields themselves, whatever secure input says. */
const AX_TEXT_ROLES = new Set(['AXTextField', 'AXTextArea', 'AXComboBox', 'AXSearchField']);
/** Steps whose effect shows on screen, and is worth checking. */
const VISIBLE = new Set(['click', 'type', 'press', 'scroll', 'menu', 'menu_bar', 'drag', 'enter_code', 'select']);
/** What the driver says when the items asked to be selected together aren't in one container: no ⌘-click can do that either. */
const NOT_ONE_PLACE = /aren't all in one place|password field/;
/** Roles a click only selects (selectTogether's fallback): a list's rows, the desktop's or a folder's files. */
const CLICK_SELECTS = new Set(['row', 'file', 'folder']);
/** A right click on a desktop file (click): what it opens isn't read with the desktop. */
const DESKTOP_NO_MENU = 'A desktop file’s own menu can’t be read here, so it wasn’t opened. Nothing was done. Select files with select, open one with a double click.';
/** Keys or a menu command for the desktop's icons, with the keyboard somewhere else (desktopKeys). */
const DESKTOP_NOT_KEY = 'The keyboard isn’t on the desktop (a Finder window or another app has it), so keys or menu commands would act on that, not on the desktop’s files. Nothing was pressed. Finish and tell the user what is selected on the desktop.';
/** Steps whose effect may not show in a snapshot at all (formatting, a toggle, the clipboard). */
const UNSEEN = new Set(['menu', 'press']);
/**
 * How the screen is watched after a step (watch), rather than slept on for a set time and read once: after OpenAI's
 * Skydive (2026-12-14), whose model "keeps watching while it acts" and is timed by how soon it sees what changed.
 * soonest: the first look; still: the least time between two looks that must agree for it to be settled; nothing:
 * how long with nothing changed before that's the answer (no later than the old fixed wait and its one read came
 * to); settle: the most it's watched in all, however much keeps moving.
 *
 * step: a click, a key, typing. app: an app opened (was 400 ms, then whatever the next read found; one already in
 * front changes nothing, and is known so as soon as it was). page: a link opened (was 1.2 s, YouTube's time to draw
 * a page, whatever the page: a slower one was read half drawn, or as "the page didn't open"; a quicker one waited
 * anyway). A look that can't be had (an app just started, with no window yet) never ends a watch early.
 */
export const WATCH = Object.freeze({
  step: Object.freeze({ soonest: 90, still: 140, nothing: SETTLE_MS + 70, settle: 2500 }),
  app: Object.freeze({ soonest: 150, still: 200, nothing: 450, settle: 4000 }),
  page: Object.freeze({ soonest: 250, still: 300, nothing: 3000, settle: 6000 })
});
/**
 * How different two glances at the screen must be to count: their greys, 0 to 255, apart by this much on average
 * (Atticus's threshold for a click). A caret's blink in a 64 × 40 patch is about that; a button's new look is far more.
 */
const GLANCE_CHANGE = 1.5;
/** The pointer on a control, before it's pressed: how it looks hovered over is in the "before", so isn't the change. */
const HOVER_MS = 60;
/**
 * A click's ripple, played this long before the click lands: most clicks are accessibility presses, done with
 * Jester's overlays hidden (quietly), and a ring drawn just before one would play out unseen (380 ms, overlay.css).
 */
export const RIPPLE_LEAD_MS = 220;
/** Screen Recording refused: not looked for again for this long. */
const GLANCE_RETRY_MS = 60_000;
const PIXELS_CHANGED = 'The screen changed where it was clicked, though no control reads differently.';
const PIXELS_ELSEWHERE = 'Something in the window changed to look at, though no control reads differently: look for whether it’s what was wanted.';
/** A window that won't come to rest (a video just begun) is waited on by eye this much longer, then read as ever: two reads alike do. */
const RESTLESS_MS = 500;
/** Controls whose value is an amount: set to a number, never typed at. */
const AMOUNTS = new Set(['slider', 'stepper']);
/** This much of the window changing at once, away from the control pressed, is something happening; less is a caret or a dot. */
const SEEN_SHARE = 0.004;
/** Round a pressed control, whose own highlight and shadow are its own. */
const OWN_FLASH_PT = 24;
/** How far the pointer may be from where a task left it before that's the user's hand (a pointer's rounding, a nudge). */
const POINTER_SLACK_PX = 3;
/** A task stopped because the user took the pointer back (handsOff): what's said. */
export const TOOK_OVER = 'You moved the mouse, so I stopped and left it to you.';
/** Controls a place in a picture stands for when it's inside one: pressed as themselves, by name. */
const PRESSED_ROLES = new Set(['button', 'link', 'checkbox', 'switch', 'radio', 'tab', 'popup', 'menuitem', 'disclosure']);
/** The most a named thing under a spot may measure for its name to be the spot's (points). */
const SPOT_NAMED = { w: 480, h: 160 };
/** How long after a step put the keyboard focus in a field a key is taken to be for that field. */
const FIELD_FOCUS_MS = 10_000;
const NOTHING_BEHIND = 'It was clicked where it is, behind the window in front, and nothing changed: asked for again, it’s brought to the front and clicked there.';
/** The driver's refusal to set text into a field that only takes typed keys (mac.rs insert_after). */
const TYPE_INSTEAD = /type it instead/;
/** The driver's refusal when a read came between choosing an element and acting on it. */
const STALE = /read again since/;
/** The driver's refusal when the control has left the screen since it was read (protocol.rs GONE). */
const GONE = /gone from the screen/;
const SCROLL_ENDS = { up: 'the top', down: 'the bottom', left: 'the far left', right: 'the far right' };
/** Accessibility's roles as a snapshot names them (the driver's role_name), for a control read again where it is. */
const AX_ROLES = { AXTextArea: 'textarea', AXComboBox: 'combobox', AXButton: 'button', AXLink: 'link', AXTab: 'tab', AXPopUpButton: 'popup', AXMenuButton: 'popup', AXMenuItem: 'menuitem', AXMenuBarItem: 'menuitem', AXDisclosureTriangle: 'disclosure', AXSlider: 'slider', AXIncrementor: 'stepper', AXRow: 'row', AXHeading: 'heading', AXStaticText: 'text' };
/** How far (points) a control read again may sit from where the snapshot had it and still be that one's place. */
const SAME_PLACE_PT = 3;
/** A read younger than this is acted on as it is: nothing is read again for a step chosen that soon after it. */
const RECHECK_AFTER_MS = 250;
/** How many of its latest reads the host keeps the time of. */
const READS_KEPT = 16;
/** Looks for a control a plan named and that isn't drawn yet (seek): Freefall's 0.25 s, less a look's own time. */
const SEEK_GAP_MS = 200;

const middle = (frame) => (frame && frame.w > 0 && frame.h > 0 ? { x: frame.x + frame.w / 2, y: frame.y + frame.h / 2 } : null);
/** An element the driver describes (`elementAt`), by the role a snapshot would give it: '' for one it leaves out. */
function roleOf(item) {
  const role = String(item?.role || '');
  const sub = String(item?.subrole || '');
  if (role === 'AXTextField') return sub === 'AXSecureTextField' ? 'password' : sub === 'AXSearchField' ? 'searchfield' : 'textfield';
  if (role === 'AXCheckBox') return sub === 'AXSwitch' ? 'switch' : 'checkbox';
  if (role === 'AXRadioButton') return sub === 'AXTabButton' ? 'tab' : 'radio';
  return AX_ROLES[role] || '';
}
/** A control's name as it's compared across reads: case, spacing and figures aside (a counter's "3 unread" is still itself). */
const nameKey = (text) => plain(text).replace(/\d+/g, '#');
/** How many characters of a name a snapshot keeps (the driver's clip, mac.rs/win.rs `entry`). */
const LABEL_CHARS = 120;
/**
 * Whether a control read now has the name the snapshot gave it. A name the driver cut short (a YouTube link's
 * "Title by Channel 1,600,000 views…") is the start of the whole one read now, wherever the cut fell: one cut at a
 * space read as another name every time, and a long link was never pressed.
 */
function sameName(was, now) {
  const before = nameKey(was);
  const after = nameKey(now);
  return after === before || ([...String(was ?? '')].length >= LABEL_CHARS && after.startsWith(before));
}
const tidy = (value, max = 240) => String(value ?? '').replace(/\s+/g, ' ').trim().slice(0, max);
const quoted = (value) => `“${tidy(value, 60)}”`;
/** Whether an app is the one read: its process, or (a Windows Store app) the one its frame holds. */
const sameApp = (pid, app) => pid === app?.pid || (app?.hostedPid !== undefined && pid === app.hostedPid);
/**
 * Whether the window in front (the driver's `frontmost`) is the one a snapshot read: by title when both have one,
 * else by where it is. On a Mac the window server's title needs Screen Recording, which is optional, and is null
 * without it, while the snapshot's (accessibility's) never is: the place is what's left to tell them by. Neither
 * known: the same app's, which is all that can be said.
 */
function sameWindow(front, read) {
  const title = plain(front?.title);
  const own = plain(read?.title);
  if (title && own) return title === own;
  const at = front?.bounds;
  const was = read?.frame;
  if (!at || !was) return true;
  return ['x', 'y', 'w', 'h'].every((side) => Math.abs(at[side] - was[side]) <= SAME_PLACE_PT);
}

/**
 * Whether two glances at the screen (the driver's `glance`: grey bytes as hex) differ enough to say something
 * there changed. Not alike in size, or either missing, is no verdict: false.
 */
export function glanceChanged(before, after, least = GLANCE_CHANGE) {
  if (typeof before !== 'string' || typeof after !== 'string' || !before || before.length !== after.length) return false;
  let apart = 0;
  for (let at = 0; at < before.length; at += 2) apart += Math.abs(parseInt(before.slice(at, at + 2), 16) - parseInt(after.slice(at, at + 2), 16));
  return apart / (before.length / 2) >= least;
}

/**
 * @param {object} deps
 * @param {{call: Function}} deps.driver
 * @param {(name:string) => Promise<{ok:boolean, text:string}>} deps.openApp  opens it and waits for it in front
 * @param {(app:{pid:number, name?:string, bundleId?:string}) => Promise<unknown>} deps.activate  brings a running app forward
 * @param {(url:string) => Promise<unknown>} deps.openUrl
 * @param {(action:string, options:object) => Promise<{ok:boolean, detail:string}>} deps.dispatch
 * @param {(request:{app?:string|null, pid?:number, name?:string, where:string, screen:string}) => Promise<{ok:boolean, text:string}>} [deps.place]
 *   moves a window (voice-runner.js's), checking where it lands
 * @param {(ms:number) => Promise<void>} [deps.wait]
 * @param {(task:Function) => Promise} [deps.quietly]  runs accessibility work with Jester's
 *   overlays hidden: macOS answers nothing useful while one is on screen (README)
 * @param {Function & {allowed?: () => boolean}} [deps.picture]  (snapshot, {goal}) => a picture of
 *   its window with the controls numbered (window-shot.js); `allowed`, whether one can be taken now
 * @param {number} [deps.exclude]  Jester's own process: its windows are never the screen meant
 * @param {number} [deps.pid]  read this app's window instead of the front one (tests)
 * @param {string} [deps.platform]
 * @param {() => number} [deps.now]
 * @param {() => boolean} [deps.behind]  whether an app that isn't in front may be clicked and typed into where it
 *   is (Settings › Assistant, "Work behind your windows"); off, it's brought to the front first, as before
 * @param {() => string[]} [deps.features]  what the running driver can do beyond the first of them (its hello)
 * @param {object|null} [deps.eyes]  the screen watched while a task runs (eyes.js); without it each step's screen is read again and again, as before
 * @param {(frame:object|undefined) => number|null} [deps.displayOf]  Electron's id for the display a window is on
 * @param {{ripple:(point:{x:number, y:number}) => void, mark:(frame:{x:number, y:number, w:number, h:number}, options:{label?:string, step?:number, tone?:string, ms?:number}) => (string|null), unmark:(id:string) => void, clear:() => void}} [deps.marks]
 *   what the user sees of where he acts, drawn on the overlay in the driver's own coordinates (overlay.js marks): a
 *   ripple where each click lands, an outline held on the control a question of his is about, and show mode's points
 */
/**
 * A snapshot with every recent verification code's figures taken out of its words (messages/codes.js scrub): a code
 * typed into a field, or shown in a notification or in Messages, never reaches a model as text.
 */
export function scrubbedSnapshot(snapshot, scrub) {
  if (!snapshot || typeof scrub !== 'function') return snapshot;
  // A box for a code may be a number field, whose value is a number and not words.
  const clean = (value) => withoutCode(value, scrub);
  const elements = (snapshot.elements || []).map((element) => ({ ...element, label: clean(element.label), value: clean(element.value), placeholder: clean(element.placeholder), in: clean(element.in), ...(element.description !== undefined ? { description: clean(element.description) } : {}) }));
  // A code a figure to a box, or drawn in halves: none holds the code alone, and it's found by reading them together.
  maskPieces(elements, scrub);
  const landmarks = Array.isArray(snapshot.landmarks) ? scrubbedLandmarks(snapshot.landmarks, elements, scrub) : null;
  // The landmarks have pictures and cells the elements don't: half of a code beside one of those is found only there.
  const marked = new Map((landmarks || []).filter((mark) => mark.id !== undefined).map((mark) => [mark.id, mark]));
  for (const element of elements) for (const key of ['label', 'value']) if (element[key] !== undefined && typeof marked.get(element.id)?.[key] === 'string') element[key] = marked.get(element.id)[key];
  return { ...snapshot, ...(snapshot.window ? { window: { ...snapshot.window, title: clean(snapshot.window.title) } } : {}), elements, ...(landmarks ? { landmarks } : {}) };
}

/**
 * A field a step chose, found again on a later read of the same window, whose numbers are its own: the one of its
 * kind and name where it was; else the one with its name; else, for a field with no name that has moved (the page
 * made room for a line above it), the one in its place among the fields of its kind, there being as many as before
 * and it the same size. Null when it can't be told which it is: nothing is typed into a guess.
 */
export function sameField(before, element, after) {
  if (!element) return null;
  const ofKind = (snapshot) => (snapshot?.elements || []).filter((other) => other.role === element.role);
  const near = (a, b, keys) => !!a && !!b && keys.every((key) => Math.abs(a[key] - b[key]) <= 2);
  const now = ofKind(after);
  const there = now.filter((other) => near(other.frame, element.frame, ['x', 'y', 'w', 'h']) && plain(other.label) === plain(element.label));
  if (there.length === 1) return there[0];
  if (element.label) return findTarget(after, element);
  const was = ofKind(before);
  const at = was.indexOf(element);
  const moved = at >= 0 && was.length === now.length ? now[at] : null;
  return moved && !moved.label && near(moved.frame, element.frame, ['w', 'h']) ? moved : null;
}

/**
 * The boxes a code goes in, one figure each: the field given and the empty text fields in line with it, left to
 * right, when there are as many as the code has figures. Otherwise null: it's typed into the one field.
 */
export function codeBoxes(snapshot, element, length) {
  const box = element?.frame;
  if (!box || !(length > 1)) return null;
  const fields = (snapshot?.elements || []).filter((other) => LINE_INPUTS.has(other.role) && other.frame && Math.abs(other.frame.y - box.y) < Math.max(8, box.h / 2) && Math.abs(other.frame.h - box.h) <= Math.max(6, box.h * 0.3) && Math.abs(other.frame.w - box.w) <= Math.max(8, box.w * 0.3) && other.frame.w <= 90);
  if (fields.length < length || !fields.includes(element)) return null;
  const row = fields.sort((a, b) => a.frame.x - b.frame.x);
  const from = row.indexOf(element);
  const boxes = row.slice(from, from + length);
  return boxes.length === length ? boxes : null;
}

/** The site a browser window is on, from its address bar (Safari's, Chrome's, Arc's…): '' for an app that isn't one. */
export function pageHost(snapshot) {
  const looksLikeSite = (value) => /^(?:https?:\/\/)?[a-z0-9-]+(?:\.[a-z0-9-]+)*\.[a-z]{2,}(?::\d+)?(?:[/?#]|$)/i.test(value);
  const bar = (snapshot?.elements || []).find((element) => LINE_INPUTS.has(element.role) && /address|smart search|search or enter|url|location|website/i.test(`${element.label || ''} ${element.placeholder || ''}`) && typeof element.value === 'string' && looksLikeSite(element.value.trim()));
  if (!bar) return '';
  const value = bar.value.trim();
  try {
    return new URL(/^https?:\/\//i.test(value) ? value : `https://${value}`).hostname.replace(/^www\./, '');
  } catch {
    return '';
  }
}

export function createDesktopHost({ driver, openApp, appState = null, activate, openUrl, dispatch, place = null, picture = null, codes = null, marks = null, wait = pause, quietly = (task) => task(), exclude, pid, platform = process.platform, now = Date.now, behind = () => true, features = () => [], eyes = null, displayOf = () => null }) {
  /** Whether the driver that's running can do this (its hello): one built before it is never asked. */
  const can = (what) => {
    try {
      return (features() || []).includes(what);
    } catch {
      return false;
    }
  };
  /** A task is at work, so the screen may be watched (eyes.js): never before one, nor after. */
  let working = false;
  /** Watches where the task is: its window when it's worked on behind the user's, else the display it's on. */
  function keepWatch(snapshot) {
    if (!eyes || !working) return;
    const window = stay && Number.isFinite(snapshot?.window?.id) ? snapshot.window.id : null;
    const display = window ? null : drawn(() => displayOf(snapshot?.window?.frame));
    if (window || display) Promise.resolve(eyes.start(window ? { window } : { display })).catch(() => undefined);
  }
  const primary = platform === 'darwin' ? 'cmd' : 'ctrl';
  /** Something drawn on the overlay (marks): never a reason for a step to fail. */
  const drawn = (draw) => {
    try {
      return draw() ?? null;
    } catch {
      return null;
    }
  };
  /** Show mode's points on screen, in order: each one's mark, its frame and its number. */
  let points = [];
  /** An accessibility action on an element of the snapshot (none: its window). */
  const act = (snapshot, element, action, value, after) =>
    quietly(() =>
      driver.call('act', { snapshot: snapshot.snapshot, ...(element ? { element: element.id } : {}), action, ...(value !== undefined ? { value } : {}), ...(after !== undefined ? { after } : {}) })
    );
  const frontPid = async () => frontApp(await driver.call('frontmost').catch(() => null))?.pid;
  /** Until when the screen isn't glanced at: Screen Recording was refused. */
  let glanceOffUntil = 0;
  /** The last picture taken: the read it's of, and what of the screen it shows (window-shot.js viewOf). */
  let shot = null;
  /** A menu-bar icon's panel is open, as far as is known: it's what's read until it has closed. */
  let panel = false;
  /**
   * The model asked to look at the desktop (its `desktop` action): its files and folders are what's read, wherever
   * windows lie over them, until a step goes elsewhere (an app opened, a file opened, a site, a window moved).
   */
  let desktop = false;
  /**
   * Keys or a menu command went to the desktop since it was looked at: from then on it's the screen only while it
   * keeps Finder's keyboard focus (stillDesktop). Its file opened in its app, a dialog, a Finder window: those are read.
   */
  let desktopKeyed = false;
  /** The app a task is working on behind another (its process): read by that, not by what's in front. */
  let stay = null;
  /** How the controls of the latest read looked, and the read. */
  let looked = { snapshot: null, looks: null };
  /** Apps (their processes) that, in this task, took a click where they were and showed nothing, or couldn't be sent one: brought forward from then on. */
  const frontOnly = new Set();
  /** The app whose keyboard focus the last step put in a field it chose, and when: a key that follows goes there. */
  let fieldFocus = null;
  /**
   * Where this task last left the real pointer (a click or a drag in front), or null while it hasn't moved it. From
   * then on the pointer anywhere else is the user's doing, and the task is theirs (handsOff).
   */
  let placed = null;
  /** When each of the latest reads was taken, by its snapshot number. */
  const readAt = new Map();

  /**
   * The screen round a point, small and grey, for telling whether a click showed (the driver's `glance`). Null when
   * it can't be had: no Screen Recording (not asked for, and not tried again for a minute), or nothing to look at.
   */
  async function glance(at, window = undefined) {
    if (!at || now() < glanceOffUntil) return null;
    // One window alone is seen as it is whatever lies over it: how a click behind other windows is checked.
    const reply = await driver.call('glance', { x: at.x, y: at.y, ...(window ? { window } : exclude ? { exclude } : {}) }).catch(() => null);
    if (reply?.allowed === false) glanceOffUntil = now() + GLANCE_RETRY_MS;
    return typeof reply?.gray === 'string' && reply.gray ? reply.gray : null;
  }

  /**
   * A click with the real pointer. Watched (`looked`: a checked step), the pointer goes there first and the screen
   * is glanced at once it has: a control's hover look is then in the "before", and only what the press does is
   * the change.
   */
  async function pointerClick(at, extra = {}, looked = null) {
    if (looked) {
      await driver.call('move', at);
      placed = { x: at.x, y: at.y };
      await wait(HOVER_MS);
      const hovered = await glance(at);
      if (hovered) Object.assign(looked, { spot: at, before: hovered });
    }
    await driver.call('click', { ...at, ...extra });
    placed = { x: at.x, y: at.y };
  }

  /**
   * The user has taken the pointer back: this task moved it, and it's no longer where the task left it. After OpenAI's
   * Skydive (2026-12-14): "Skydive will always prioritize user inputs over agent inputs, so you can take control at
   * any time by moving your mouse." A task that never moved the pointer (it pressed through accessibility, or worked
   * behind the user's windows) never asks: the user is free to go on with their own work meanwhile. The pointer that
   * can't be read is no reason to stop.
   */
  async function handsOff() {
    if (!placed) return false;
    const at = await driver.call('cursor').catch(() => null);
    if (!Number.isFinite(at?.x) || !Number.isFinite(at?.y)) return false;
    return Math.hypot(at.x - placed.x, at.y - placed.y) > POINTER_SLACK_PX;
  }

  /**
   * Where the app the screen was read from is: in front (`front`); or behind another and to be worked where it
   * is (`behind`): on a Mac, with working behind on, and nothing done to it there in this task having come to
   * nothing. Neither, and it's brought to the front (inFront).
   */
  async function placeOf(snapshot) {
    // What a menu-bar icon opened is over everything, and its app (Control Center) is never "in front". The desktop
    // is where it shows, whatever app is active: a click finds out by its hit test whether a window covers an icon.
    if (snapshot.panel || snapshot.desktop) return { front: true };
    const want = snapshot.app?.pid;
    const app = frontApp(await driver.call('frontmost').catch(() => null));
    const front = app?.pid;
    if (want && front === want) return { front: true };
    // macOS's own dialog is what's in front: it's the user's to answer, and nothing is worked on behind it (execute says so).
    if (SYSTEM_DIALOGS.test(String(app?.name || ''))) return { front: false, known: false, behind: false };
    // `known`: something else is in front for sure (the driver said what), which accessibility's own ways need no leave for.
    const known = !!want && front !== undefined;
    return { front: false, known, behind: known && platform === 'darwin' && !frontOnly.has(want) && behind() === true };
  }

  /** Whether the app the screen was read from is in front, bringing it back if it isn't. `place`: where it was just found to be (placeOf). */
  async function inFront(snapshot, place = null) {
    // Never Finder brought forward for the desktop: that opens a Finder window over it.
    if (snapshot.panel || snapshot.desktop || place?.front) return true;
    const want = snapshot.app?.pid;
    if (!want) return false;
    if (!place && (await frontPid()) === want) return true;
    await activate(snapshot.app);
    for (let tries = FRONT_TRIES; tries > 0; tries--) {
      await wait(100);
      if ((await frontPid()) === want) return true;
    }
    return false;
  }
  /**
   * macOS's own dialog, when one is over everything: a permission being asked for, a password, an alert. The app a
   * task works on can't be had in front while it's up, and what it asks is the user's to answer, never Jester's.
   * (2026-11-14: a picture of the window brought up "…is requesting to bypass the system private window picker",
   * and for a minute every step after it failed as "Calculator isn't in front any more".)
   * @returns {Promise<string>} its owner's name, or ''
   */
  async function systemDialog() {
    if (platform !== 'darwin') return '';
    const name = String(frontApp(await driver.call('frontmost').catch(() => null))?.name || '');
    return SYSTEM_DIALOGS.test(name) ? name : '';
  }

  // `front: false`: it failed for want of the app in front, which is when macOS's own dialog may be why (execute).
  const notInFront = (snapshot) => ({ ok: false, front: false, detail: `${snapshot.app?.name || 'The app'} isn’t in front any more, so nothing was typed or clicked.` });
  /** The screen it was chosen from is gone, or the control is: the loop reads it again. */
  const changed = (err) => STALE.test(err?.message) || GONE.test(err?.message);

  /**
   * Where a real click lands on a control, as the driver finds it after
   * agent-desktop: the frame read now rather than as the snapshot had it,
   * scrolled into view, still, and hit-tested at up to five points. `covered`
   * names what's on top of it; `stale`, that it's gone. A driver that can't
   * say gives the middle of the frame the screen was read with. Asked with
   * the app in front: behind another app's window, everything is covered.
   */
  async function aim(snapshot, element, how = 'point') {
    let reply = null;
    try {
      reply = await act(snapshot, element, how);
    } catch (err) {
      if (changed(err)) return { stale: true };
    }
    if (typeof reply?.covered === 'string') return { covered: reply.covered };
    if (Number.isFinite(reply?.x) && Number.isFinite(reply?.y)) return { at: { x: reply.x, y: reply.y } };
    const at = middle(element?.frame);
    return at ? { at } : {};
  }
  /** Why a click didn't happen, from what `aim` found. */
  const missed = (aimed, done) =>
    aimed.covered
      ? { ok: false, detail: `It’s covered by ${aimed.covered}, so it wasn’t ${done}.` }
      : aimed.stale
        ? { ok: false, detail: `The screen changed before it could be ${done}; nothing was done.` }
        : { ok: false, detail: 'It has no place on screen to click.' };

  /**
   * A click sent to an app that isn't in front, at a place in one of its windows: the app stays where it is and
   * the pointer doesn't move. Watched (`looked`), the window alone is glanced at first, since what lies over it
   * is all a glance at the screen would show. Null when it couldn't be sent (no way to on this macOS, no window
   * there): nothing was done, the app is brought forward from now on, and the caller clicks as it always did.
   */
  async function spotBehind(snapshot, at, extra, looked, done) {
    const window = snapshot.window?.id || undefined;
    if (looked) {
      const seen = window ? await glance(at, window) : null;
      // No look at the window alone: no verdict from pixels at all (the look at the screen was of what's over it).
      Object.assign(looked, { spot: at, before: seen, window });
    }
    try {
      await driver.call('clickBehind', { pid: snapshot.app.pid, ...at, ...extra, ...(window ? { window } : {}) });
    } catch {
      frontOnly.add(snapshot.app.pid);
      return null;
    }
    fieldFocus = null;
    return { ok: true, behind: true, detail: `${done} where it is, behind the window in front` };
  }

  /** A control clicked where it's drawn in a window behind others: aimed within its own app, where only the app's own things can be over it. */
  async function clickBehind(snapshot, element, extra, looked, done = 'clicked') {
    const aimed = await aim(snapshot, element, 'pointBehind');
    if (!aimed.at) return missed(aimed, 'clicked');
    return spotBehind(snapshot, aimed.at, extra, looked, done);
  }

  /**
   * The accessibility ways of clicking first (the driver tries each in turn):
   * they reach the element wherever its app is. All refused, a click where
   * it's drawn — if nothing is on top of it. Two answers are never clicked
   * again: none at all (the press may have opened a dialog that holds the
   * app, and a click would do it twice, Atticus's lesson) and a read in
   * between or the control gone (the screen it was chosen from is gone, and
   * something else may be where it was: the loop reads it again).
   */
  async function press(snapshot, element, looked = null) {
    let reply;
    try {
      reply = await act(snapshot, element, 'press');
    } catch (err) {
      if (err?.code === 'timeout') return { ok: true, busy: true, detail: 'pressed; the app is busy, perhaps with a dialog' };
      if (changed(err)) return { ok: false, detail: 'The screen changed before it could be pressed; nothing was done.' };
      if (!middle(element.frame)) throw err;
      const place = await placeOf(snapshot);
      const sent = place.behind ? await clickBehind(snapshot, element, {}, looked) : null;
      if (sent) return sent;
      if (!(await inFront(snapshot, place))) return notInFront(snapshot);
      const aimed = await aim(snapshot, element);
      if (!aimed.at) return missed(aimed, 'clicked');
      await pointerClick(aimed.at, {}, looked);
      return { ok: true, detail: 'clicked where it is drawn' };
    }
    return { ok: true, detail: reply?.via === 'select' ? 'selected it' : '', ...(reply?.busy ? { busy: true } : {}) };
  }

  /** A click with the real pointer, for what accessibility has no action for: a double or right click. */
  async function pointer(snapshot, element, { button, count }, looked = null) {
    if (!middle(element.frame)) return { ok: false, detail: 'It has no place on screen to click.' };
    const extra = { ...(button === 'left' ? {} : { button }), ...(count > 1 ? { count } : {}) };
    const done = count > 1 ? 'double-clicked' : 'right-clicked';
    const place = await placeOf(snapshot);
    const sent = place.behind ? await clickBehind(snapshot, element, extra, looked, done) : null;
    if (sent) return sent;
    if (!(await inFront(snapshot, place))) return notInFront(snapshot);
    const aimed = await aim(snapshot, element);
    if (!aimed.at) return missed(aimed, 'clicked');
    await pointerClick(aimed.at, extra, looked);
    return { ok: true, detail: `${done} where it is drawn` };
  }

  /**
   * A click on a spot in a picture of the window, where no control is listed (locate() found the place on screen
   * and what could be read of it): the real pointer, there. There's no element to check it against, so it's the
   * one click that's never an accessibility press, and what it did is told by the screen alone.
   */
  async function clickSpot(snapshot, action, looked = null) {
    if (!action.at) return { ok: false, detail: 'x and y are a place in a picture of this screen: take a screenshot first.' };
    const button = action.button || 'left';
    const extra = { ...(button === 'left' ? {} : { button }), ...(action.count > 1 ? { count: action.count } : {}) };
    const place = await placeOf(snapshot);
    const sent = place.behind ? await spotBehind(snapshot, action.at, extra, looked, 'clicked that spot') : null;
    if (sent) return sent;
    if (!(await inFront(snapshot, place))) return notInFront(snapshot);
    await pointerClick(action.at, extra, looked);
    return { ok: true, detail: 'clicked that spot' };
  }

  /**
   * A click, and (a checked step) what the screen looked like where it went just before: `glanced`, for execute
   * to compare with after when nothing readable changed.
   */
  async function clicked(snapshot, element, action, verify) {
    const spot = action.at || middle(element?.frame);
    // Where it lands, a moment before it does (the user, 2026-12-17: "a brief ripple on every click target of a task").
    // Played before it, in the same moment as the glance (which never sees Jester's own windows): the press that
    // follows hides the overlays while it runs, and the ring would play out unseen.
    const lead = spot && marks ? (drawn(() => marks.ripple(spot)), wait(RIPPLE_LEAD_MS)) : null;
    const before = verify && spot ? await glance(spot) : null;
    if (lead) await lead;
    // Only a watched click is worth the pointer's detour (pointerClick); one whose "before" couldn't be had isn't.
    const looked = before ? { spot, before } : null;
    const result = await (element ? click(snapshot, element, action, looked) : clickSpot(snapshot, action, looked));
    return looked && result.ok ? { ...result, glanced: looked } : result;
  }

  async function click(snapshot, element, action, looked = null) {
    // A desktop icon clicked once is selected, as a click there does: through accessibility, so a window over it
    // is no matter, and nothing comes forward.
    if (snapshot.desktop && (action.count || 1) === 1 && (action.button || 'left') === 'left') return selectTogether(snapshot, [element]);
    // A desktop file's own menu isn't read with the desktop's icons: it would open where the next steps can't see it.
    if (snapshot.desktop && (action.button || 'left') !== 'left') return { ok: false, detail: DESKTOP_NO_MENU };
    if (action.count === 2 && (action.button || 'left') === 'left') {
      // A double click's meaning, where the element has it (Finder opens a file
      // with AXOpen): no pointer. Busy is done, as a press is.
      try {
        const opened = await act(snapshot, element, 'open');
        return { ok: true, detail: 'opened it', ...(opened?.busy ? { busy: true } : {}) };
      } catch (err) {
        if (err?.code === 'timeout') return { ok: true, busy: true, detail: 'opened; the app is busy' };
        if (changed(err)) return { ok: false, detail: 'The screen changed before it could be clicked; nothing was done.' };
      }
    }
    if (action.count === 2) return pointer(snapshot, element, { button: action.button || 'left', count: 2 }, looked);
    if (action.button === 'right') {
      // The control's own menu, where it has one. A menu that opened keeps the
      // app busy until it closes: that's shown, not a reason to right-click again.
      try {
        const shown = await act(snapshot, element, 'showMenu');
        return { ok: true, detail: '', ...(shown?.busy ? { busy: true } : {}) };
      } catch (err) {
        if (err?.code === 'timeout') return { ok: true, busy: true, detail: 'its menu is open' };
        if (changed(err)) return { ok: false, detail: 'The screen changed before it could be clicked; nothing was done.' };
      }
      return pointer(snapshot, element, { button: 'right', count: 1 }, looked);
    }
    return press(snapshot, element, looked);
  }

  /**
   * Several items selected at once (the model's `select`), as a hand would with ⌘ held: the desktop's icons, a
   * folder's files, a list's rows. The driver sets the selection of the container they share, and reads it back
   * (selectMany). Where that can't be done, the first is clicked and the rest ⌘-clicked (Ctrl on Windows), each
   * where it's drawn, never over something covering it. Nothing is opened, moved or deleted.
   */
  async function selectTogether(snapshot, items) {
    const count = items.length;
    const what = count === 1 ? 'it' : `the ${count}`;
    try {
      await driver.call('selectMany', { snapshot: snapshot.snapshot, elements: items.map((item) => item.id) });
      return { ok: true, detail: count === 1 ? 'selected it' : `selected all ${count}` };
    } catch (err) {
      if (changed(err)) return { ok: false, detail: `The screen changed before ${what} could be selected; nothing was done.` };
      if (NOT_ONE_PLACE.test(String(err?.message || ''))) return { ok: false, detail: tidy(err.message) };
    }
    // Clicked instead only where a click is choosing, never pressing: a list's rows and the desktop's or a folder's
    // files, and not on a web page (a click there opens a mail, ⌘ opens a link in a new tab). A button, a menu item
    // or a link would be pressed by it, with none of the asking a click on it has (classify).
    const unclickable = items.find((item) => !CLICK_SELECTS.has(item.role));
    if (unclickable || browserApp(snapshot.app?.name)) {
      const which = unclickable ? `${quoted(unclickable.label || unclickable.role || 'that')} is a ${unclickable.role || 'control'}, which a click would press` : 'on a web page a click would open it';
      return { ok: false, detail: `${count === 1 ? 'It' : 'They'} can’t be selected through accessibility here, and ${which}. Nothing was done.` };
    }
    if (!(await inFront(snapshot))) return notInFront(snapshot);
    for (const [index, item] of items.entries()) {
      const aimed = await aim(snapshot, item);
      if (!aimed.at) {
        const why = missed(aimed, 'selected').detail;
        return { ok: false, detail: index ? `${index} of the ${count} were selected; then: ${why}` : why };
      }
      await pointerClick(aimed.at, index ? { modifiers: [primary] } : {});
    }
    return { ok: true, detail: count === 1 ? 'selected it by clicking' : `selected all ${count}, clicking the first and ${primary}-clicking the rest` };
  }

  async function select(snapshot, ids) {
    const items = ids.map((id) => elementById(snapshot, id));
    const missing = ids.filter((_, index) => !items[index]);
    if (missing.length) return { ok: false, detail: `There is no element ${missing.join(', ')} on this screen.` };
    if (items.some((item) => item.role === 'password')) return { ok: false, detail: NO_PASSWORDS };
    return selectTogether(snapshot, items);
  }

  async function focus(snapshot, element) {
    try {
      await act(snapshot, element, 'focus');
    } catch (err) {
      if (!middle(element.frame) || changed(err)) throw err;
      const aimed = await aim(snapshot, element);
      if (!aimed.at) throw new Error(missed(aimed, 'clicked').detail);
      await driver.call('click', aimed.at);
      placed = { x: aimed.at.x, y: aimed.at.y };
    }
    await wait(120);
  }

  /**
   * A field given its app's keyboard focus while the app is behind another: asked of it through accessibility,
   * else by a click sent to it where it is. False when neither took, and nothing was done to it.
   */
  async function focusBehind(snapshot, element) {
    try {
      await act(snapshot, element, 'focus');
    } catch (err) {
      if (!middle(element.frame) || changed(err)) throw err;
      const clicked = await clickBehind(snapshot, element, {}, null);
      if (!clicked?.ok) return false;
    }
    await wait(120);
    return true;
  }

  /**
   * What has the keyboard focus: whether it's a password field, and whose.
   * Unreadable is `unknown`, which nothing is typed into. On macOS, secure
   * input on (a password field anywhere takes keys in secret) with the focus
   * on something that isn't plainly a text field counts as a password field:
   * a web page's that isn't read yet looks like that.
   */
  async function focusedNow() {
    for (let tries = 0; tries < 2; tries++) {
      try {
        const focused = await quietly(() => driver.call('focused'));
        const role = focused?.element?.role;
        const secure = focused?.element?.secure === true || (focused?.secureInput === true && !AX_TEXT_ROLES.has(role));
        return { secure, pid: focused?.app?.pid, ...(typeof focused?.desktop === 'boolean' ? { desktop: focused.desktop } : {}) };
      } catch (err) {
        // Nothing focused at all: there's nowhere for keys to go wrong.
        if (/nothing has the keyboard focus/.test(err?.message)) return { secure: false };
        if (err?.code !== 'timeout') break;
      }
    }
    return { secure: false, unknown: true };
  }

  /** Whether the keyboard focus may take keys for this app: refused, why. */
  async function keysMayGo(snapshot) {
    const focused = await focusedNow();
    if (focused.unknown) return { ok: false, detail: FOCUS_UNKNOWN };
    if (focused.secure) return { ok: false, detail: NO_PASSWORDS };
    if (focused.pid !== undefined && !sameApp(focused.pid, snapshot.app)) return notInFront(snapshot);
    return desktopKeys(snapshot, focused) || { ok: true };
  }

  /**
   * On the desktop, keys and menu commands reach its icons only while the desktop itself has Finder's focus: with a
   * Finder window key, ⌘⌫, Enter or File › Move to Trash act on that window's selection, whatever is highlighted on
   * the desktop. Selecting there (selectMany) doesn't move the focus. Null when they may go; a focus that can't be
   * placed is no.
   */
  function desktopKeys(snapshot, focused) {
    if (!snapshot?.desktop) return null;
    if (focused.pid !== undefined && sameApp(focused.pid, snapshot.app) && focused.desktop === true) return null;
    return { ok: false, detail: DESKTOP_NOT_KEY };
  }

  /**
   * A field's text, read back: whether it holds `text` (in full, however long
   * the field), how long it is, and how it starts and ends. Null when it can't
   * be read, which is no verdict either way.
   */
  async function readField(snapshot, element, text) {
    const reply = await act(snapshot, element, 'read', text).catch(() => null);
    if (!reply || (typeof reply.contains !== 'boolean' && typeof reply.value !== 'string')) return null;
    const contains = typeof reply.contains === 'boolean' ? reply.contains : `${reply.value || ''}${reply.tail || ''}`.toLowerCase().includes(tidy(text, 60).toLowerCase());
    return { contains, length: reply.length ?? String(reply.value ?? '').length, value: reply.value ?? '', tail: reply.tail ?? '' };
  }

  /**
   * A slider or a stepper set to a number, or a percent of its range: by the driver, which sets it or steps it there and
   * reads back where it ended. Never with keys: until 2026-12-24 "10%" was typed at the brightness slider, and nothing moved.
   */
  async function setAmount(snapshot, element, text) {
    if (!can('setNumber')) return { ok: false, detail: 'This control can’t be set to a number here: use its buttons, or the arrow keys once it has the focus.' };
    let set;
    try {
      set = await act(snapshot, element, 'setValue', String(text).trim());
    } catch (err) {
      return { ok: false, detail: `It wasn’t set: ${tidy(err?.message || err)}` };
    }
    if (!Number.isFinite(set?.value)) return { ok: false, detail: 'It didn’t say where it is now: look at it again.' };
    const at = `${Math.round(set.value * 100) / 100}${Number.isFinite(set.percent) && !(set.min === 0 && set.max === 100) ? ` (${Math.round(set.percent)}%)` : ''}`;
    return set.landed ? { ok: true, landed: true, detail: `it’s at ${at} now` } : { ok: false, detail: `It only got to ${at}.` };
  }

  /**
   * Text into a field: replacing a one-line field's text, added to the end of
   * a longer one's, or at the cursor (no field named, or one that isn't a
   * text field). A native field's value is set outright; a web page's, which
   * wouldn't notice that, is typed. Everything about the app and its focus is
   * checked before anything is written, and what was written is read back
   * before any Enter: a search or a message with the wrong words in it isn't
   * sent. A field holding more than the screen showed isn't replaced: that
   * would wipe text the model never saw. Text read back says so (`landed`);
   * with nothing to read, the answer is a plain ok.
   */
  async function type(snapshot, element, action) {
    if (element?.role === 'password') return { ok: false, detail: NO_PASSWORDS };
    if (AMOUNTS.has(element?.role)) return setAmount(snapshot, element, action.text);
    // A tab typed is a Tab pressed: what follows it would go into the next field, which may be a password's.
    if (action.text.includes('\t')) return { ok: false, detail: 'Typed text can’t hold a tab (it moves to the next field): type each field on its own.' };
    if (action.after !== undefined) return typeAfter(snapshot, element, action);
    const shown = typeof element?.value === 'string' ? element.value : '';
    const lines = element?.role === 'textarea' || /[\r\n]/.test(shown);
    let mode = action.mode || (!element ? 'insert' : LINE_INPUTS.has(element.role) && !lines ? 'replace' : element.role === 'textarea' ? 'append' : 'insert');
    if (element && mode === 'replace' && lines) {
      // Its formatting, its lists and attachments, and whatever the screen didn't show of it would all go.
      if (element.role === 'textarea') {
        // An empty one has nothing to lose: adding to it is replacing it.
        if (shown || (await readField(snapshot, element, ''))?.length !== 0) {
          return { ok: false, detail: `A text area isn’t replaced whole (its formatting would go): to add, use mode append; to change all of it, press ${primary}+a and type with the field’s id in the same reply.` };
        }
        mode = 'append';
      } else {
        const before = await readField(snapshot, element, '');
        if (before && before.length > SHOWN_VALUE) return { ok: false, detail: `That field holds more lines than the screen showed (${before.length} characters), so it wasn’t replaced.` };
      }
    }
    /**
     * Whether it's typed where the app is, behind another: only into a field named by its id, whose focus is put
     * there first. Text where the cursor is, in an app that won't say where that is, waits for the app in front.
     */
    let there = false;
    /** The app in front, the focus in the field (when there is one), and nothing secret about it: before any key. */
    const here = async (place = null) => {
      if (!(await inFront(snapshot, place))) return notInFront(snapshot);
      if (element) await focus(snapshot, element);
      return keysMayGo(snapshot);
    };
    const target = { pid: snapshot.app?.pid, ...(snapshot.window?.id ? { window: snapshot.window.id } : {}) };
    // With Enter to come, the app and its focus are checked before the text goes in, not after.
    if (action.enter || !element || mode === 'insert') {
      const place = await placeOf(snapshot);
      there = place.behind && !!element && mode !== 'insert' && (await focusBehind(snapshot, element));
      if (!there) {
        const keys = await here(place);
        if (!keys.ok) return keys;
      }
    }
    let typed = false;
    let landed = false;
    if (element && mode !== 'insert') {
      let late = false;
      const set = await act(snapshot, element, mode === 'append' ? 'appendValue' : 'setValue', action.text).catch((err) => ((late = err?.code === 'timeout'), null));
      // No answer in time: the driver may still set it, and added again it would go in twice.
      if (late && mode === 'append') return { ok: false, detail: 'The app was busy: the text may have been added. Check the field before trying again.' };
      typed = set?.landed === true;
      landed = typed;
      // Set, but not as asked, or no answer: typing it again could add it twice (replacing is safe to redo; adding isn't).
      if (mode === 'append' && (set?.landed === false || set?.busy)) {
        return { ok: false, detail: set.busy ? 'The app was busy: the text may have been added. Check the field before trying again.' : `Added the text, but the field reads ${quoted(set.value)}: check it before trying again.` };
      }
    }
    if (!typed) {
      if (!action.enter && element && mode !== 'insert') {
        const place = await placeOf(snapshot);
        there = place.behind && (await focusBehind(snapshot, element));
        if (!there) {
          const keys = await here(place);
          if (!keys.ok) return keys;
        }
      }
      const before = element && mode === 'append' ? await readField(snapshot, element, '') : null;
      if (there) {
        // No ⌘A reaches an app behind others: all of the field is selected (or the caret put at its end) through
        // accessibility, read back, and the text sent to the app itself. Either refused, nothing has been typed,
        // and it's typed the usual way with the app in front.
        const sent =
          (await act(snapshot, element, 'select', mode === 'append' ? 'end' : 'all').then(() => true, () => false)) &&
          (await driver.call('textBehind', { ...target, text: action.text }).then(() => true, () => false));
        if (!sent) {
          there = false;
          const keys = await here();
          if (!keys.ok) return keys;
        }
      }
      if (!there) {
        if (element && mode === 'replace') await driver.call('key', { key: 'a', modifiers: [primary] });
        if (element && mode === 'append') await driver.call('key', platform === 'darwin' ? { key: 'down', modifiers: ['cmd'] } : { key: 'end', modifiers: ['ctrl'] });
        await driver.call('text', { text: action.text });
      }
      if (element) {
        // A web page's value catches up a frame or two late: looked for a few times before it's judged.
        let now = null;
        for (let look = 0; look < READ_BACK_LOOKS; look++) {
          if (look) await wait(READ_BACK_MS);
          now = await readField(snapshot, element, action.text);
          if (!now || (now.contains && (!before || now.length > before.length))) break;
        }
        if (now && !(now.contains && (!before || now.length > before.length))) {
          return { ok: false, detail: `The text didn’t land: the field reads ${quoted(now.value)}${action.enter ? ', so Enter wasn’t pressed' : ''}.` };
        }
        landed = !!now;
      }
    }
    if (action.enter) {
      // Sent to the app itself, into the field its focus was just put in. Refused there (another of its windows
      // has come in front of this one), it's pressed with the app in front, the focus where it was left.
      const pressed = there && (await driver.call('keyBehind', { ...target, key: 'enter', sure: true }).then(() => true, () => false));
      if (!pressed) {
        if (there) {
          there = false;
          const keys = await here();
          if (!keys.ok) return keys;
        }
        await driver.call('key', { key: 'enter', modifiers: [] });
      }
    }
    if (element) fieldFocus = { pid: snapshot.app?.pid, at: now() };
    return { ok: true, ...(landed ? { landed: true } : {}), ...(there ? { behind: true } : {}) };
  }

  /**
   * Text put in right after words already in a field (after Atticus's type-after), the rest of the field left as
   * it is: a correction in the middle of a note, a word added to a sentence. A field of the Mac's own takes it
   * through accessibility, wherever its app is, and is read back whole. One that only takes typed keys (a web
   * page's) has its caret put after the words, read back, and the text typed there with its app in front. The
   * words must be in the field exactly once: twice, and which was meant is anyone's guess, so nothing is typed.
   */
  async function typeAfter(snapshot, element, action) {
    if (!element) return { ok: false, detail: 'after needs the id of the field its words are in.' };
    const busy = { ok: false, detail: 'The app was busy: the text may have gone in. Check the field before trying again.' };
    const target = { pid: snapshot.app?.pid, ...(snapshot.window?.id ? { window: snapshot.window.id } : {}) };
    /** Typed where the app is, behind another (its focus put in the field through accessibility), not with it in front. */
    let there = false;
    const front = async (place = null) => {
      if (!(await inFront(snapshot, place))) return notInFront(snapshot);
      await focus(snapshot, element);
      return keysMayGo(snapshot);
    };
    /** Before any key: the field has its app's focus, where the app is if that can be, else with the app in front. */
    const ready = async () => {
      const place = await placeOf(snapshot);
      there = place.behind && (await focusBehind(snapshot, element));
      return there ? { ok: true } : front(place);
    };
    const caret = () =>
      act(snapshot, element, 'caretAfter', undefined, action.after).then(
        () => null,
        (err) => ({ ok: false, detail: changed(err) ? 'The screen changed before it could be typed; nothing was done.' : tidy(err?.message || err) })
      );
    // With Enter to come, the app and its focus are checked before the text goes in, not after.
    if (action.enter) {
      const keys = await ready();
      if (!keys.ok) return keys;
    }
    let set = null;
    try {
      set = await act(snapshot, element, 'insertAfter', action.text, action.after);
    } catch (err) {
      if (err?.code === 'timeout') return busy;
      if (changed(err)) return { ok: false, detail: 'The screen changed before it could be typed; nothing was done.' };
      if (!TYPE_INSTEAD.test(err?.message)) return { ok: false, detail: tidy(err?.message || err) };
    }
    let landed = true;
    if (set) {
      if (set.busy) return busy;
      if (set.landed !== true) return { ok: false, detail: `Put the text in, but the field reads ${quoted(set.value)}: check it before trying again.` };
    } else {
      if (!action.enter) {
        const keys = await ready();
        if (!keys.ok) return keys;
      }
      const before = await readField(snapshot, element, '');
      const lost = await caret();
      if (lost) return lost;
      if (there && !(await driver.call('textBehind', { ...target, text: action.text }).then(() => true, () => false))) {
        // It can't be typed there (nothing was sent): with the app in front, the caret put after the words again.
        there = false;
        const keys = await front();
        if (!keys.ok) return keys;
        const again = await caret();
        if (again) return again;
      }
      if (!there) await driver.call('text', { text: action.text });
      let read = null;
      for (let look = 0; look < READ_BACK_LOOKS; look++) {
        if (look) await wait(READ_BACK_MS);
        read = await readField(snapshot, element, `${action.after}${action.text}`);
        if (!read || (read.contains && (!before || read.length > before.length))) break;
      }
      if (read && !(read.contains && (!before || read.length > before.length))) {
        return { ok: false, detail: `The text didn’t land after ${quoted(action.after)}: the field reads ${quoted(read.value)}${action.enter ? ', so Enter wasn’t pressed' : ''}.` };
      }
      landed = !!read;
    }
    if (action.enter) {
      const pressed = there && (await driver.call('keyBehind', { ...target, key: 'enter', sure: true }).then(() => true, () => false));
      if (!pressed) {
        if (there) {
          there = false;
          const keys = await front();
          if (!keys.ok) return keys;
        }
        await driver.call('key', { key: 'enter', modifiers: [] });
      }
    }
    fieldFocus = { pid: snapshot.app?.pid, at: now() };
    return { ok: true, ...(landed ? { landed: true } : {}), ...(there ? { behind: true } : {}) };
  }

  /** The wheel, over the element or the window's middle: what scrolls when a scroll area won't by itself. */
  async function wheel(snapshot, element, direction, pages = 1) {
    if (!(await inFront(snapshot))) return notInFront(snapshot);
    const at = middle(element?.frame) || middle(snapshot.window?.frame);
    const pixels = pages * SCROLL_PIXELS * (direction === 'up' || direction === 'left' ? 1 : -1);
    const horizontal = direction === 'left' || direction === 'right';
    await driver.call('scroll', { ...(at || {}), ...(horizontal ? { dx: pixels } : { dy: pixels }), unit: 'pixel' });
    return { ok: true };
  }

  /**
   * The scroll area's own scrolling first (no pointer, and the app needn't be
   * in front), which says whether anything moved; else the wheel.
   */
  async function scroll(snapshot, element, action) {
    const end = action.to === 'end';
    let stale = false;
    const reply = await act(snapshot, element, end ? 'scrollEnd' : 'scrollPage', action.direction).catch((err) => ((stale = changed(err)), null));
    // Read again in between: the wheel would go where the window was.
    if (stale) return { ok: false, detail: 'The screen changed before it could be scrolled; nothing was done.' };
    if (reply?.moved === true) return { ok: true, moved: true, detail: Number.isFinite(reply.position) ? `now ${Math.round(reply.position * 100)}% of the way` : '' };
    // Scrolled, though its scroll bar can't say how far.
    if (reply && reply.moved === null) return { ok: true, detail: end && reply.unconfirmed ? 'scrolled, but couldn’t confirm it reached the end' : '' };
    if (reply?.atEnd) return { ok: false, detail: `Already at ${SCROLL_ENDS[action.direction]}: there’s no more to scroll.` };
    return wheel(snapshot, element, action.direction, end ? 20 : 1);
  }

  /**
   * Pages through the window until something matching the words is on screen:
   * the scroll area's own scrolling, else the wheel; back the other way once,
   * at an end or where nothing moves.
   */
  async function scrollTo(snapshot, text, signal) {
    let current = snapshot;
    let direction = 'down';
    let turned = false;
    for (let page = 0; page <= SCROLL_TO_PAGES; page++) {
      const found = findElements(current, text, 5);
      if (found.length) return { ok: true, detail: page ? `found after scrolling ${page} page${page > 1 ? 's' : ''}` : 'it’s on screen', found, snapshot: current };
      if (signal?.aborted) break;
      let stale = false;
      const reply = await act(current, null, 'scrollPage', direction).catch((err) => ((stale = STALE.test(err?.message)), null));
      if (stale) break;
      if (reply?.atEnd) {
        if (turned) break;
        turned = true;
        direction = direction === 'down' ? 'up' : 'down';
        continue;
      }
      if (reply?.moved !== true && reply?.moved !== null) {
        const wheeled = await wheel(current, null, direction);
        if (!wheeled.ok) return wheeled;
      }
      await wait(SETTLE_MS);
      const seen = await observe();
      if (!seen.ok) break;
      // Nothing moved, whatever turned it: this way's end.
      if (!screenChanges(current, seen.snapshot).changed) {
        current = seen.snapshot;
        if (turned) break;
        turned = true;
        direction = direction === 'down' ? 'up' : 'down';
        continue;
      }
      current = seen.snapshot;
    }
    return { ok: false, detail: `Couldn’t find ${quoted(text)} by scrolling.`, ...(current === snapshot ? {} : { snapshot: current }) };
  }

  /**
   * A menu-bar command of the app that was read, by the titles prepare()
   * found, word for word: the command chosen is the one judged. Never while a
   * password field has the focus (Paste would put text into it).
   */
  async function menu(snapshot, action) {
    const focused = await focusedNow();
    if (focused.secure) return { ok: false, detail: NO_PASSWORDS };
    if (focused.unknown) return { ok: false, detail: 'Jester couldn’t tell what has the keyboard focus, so no menu command was chosen.' };
    const elsewhere = desktopKeys(snapshot, focused);
    if (elsewhere) return elsewhere;
    try {
      const chosen = await quietly(() => driver.call('menu', { pid: snapshot.app?.pid, path: action.resolved || menuPath(action.path), press: true, exact: true }));
      return { ok: true, detail: '', ...(chosen?.busy ? { busy: true } : {}) };
    } catch (err) {
      return { ok: false, detail: tidy(err?.message || err) };
    }
  }

  /**
   * An icon at the right of the menu bar, opened by name (Wi-Fi, Battery, Control Center, an app's own), from
   * whatever app is in front: pressed through accessibility, no pointer. What it opens is then the screen
   * (observe), until it has closed. A wrong name comes back with the names there are.
   */
  async function menuBar(action) {
    let reply;
    try {
      reply = await quietly(() => driver.call('menuBar', { press: action.name, ...(exclude ? { exclude } : {}) }));
    } catch (err) {
      if (err?.code === 'timeout') return { ok: false, detail: 'The menu bar took too long to answer.' };
      return { ok: false, detail: tidy(err?.message || err) };
    }
    panel = reply?.opened === true;
    stay = null;
    const name = quoted(reply?.pressed || action.name);
    return panel ? { ok: true, detail: `opened ${name}`, ...(reply.busy ? { busy: true } : {}) } : { ok: true, detail: `pressed ${name}, but nothing opened that can be read` };
  }

  /**
   * A key or a shortcut. One that stands for a menu command (prepare found it: `runs`) is chosen as that command
   * when its app isn't in front: keys would go to whatever is, and bringing the app forward for them takes the
   * screen from what the user is doing. A web page keeps its keys (it may handle them itself), as does an app in
   * front, where keys are what a person would press.
   */
  async function pressKeys(snapshot, action, signal) {
    const plan = parseShortcut(action.keys);
    const runs = Array.isArray(action.runs) && action.runs.length ? action.runs : null;
    const said = runs ? runs.join(' › ') : '';
    const place = await placeOf(snapshot);
    // The field the step before put the focus in is where a key now goes: said, so a key that types isn't refused for not knowing.
    const sure = fieldFocus?.pid === snapshot.app?.pid && now() - fieldFocus.at < FIELD_FOCUS_MS;
    fieldFocus = null;
    if (!place.front && place.known && runs && !action.web) {
      let chosen = 0;
      let busy = false;
      for (let time = 0; time < (action.times || 1) && !signal?.aborted; time++) {
        if (time) await wait(KEY_GAP_MS);
        const reply = await quietly(() => driver.call('shortcut', { pid: snapshot.app.pid, key: plan.key, modifiers: plan.modifiers, press: true })).catch((err) => ({ failed: err }));
        // No answer: it opened something modal, as a menu command that does (menu()). Never pressed again as keys.
        if (reply.failed?.code === 'timeout') return { ok: true, busy: true, behind: true, detail: `chose ${said}; the app is busy` };
        if (reply.failed || reply.pressed !== true) break;
        chosen += 1;
        busy ||= reply.busy === true;
      }
      // Chosen at least once: the rest aren't made up for with keys, which would bring the app forward mid-way.
      if (chosen) return { ok: true, behind: true, detail: `chose ${said}`, ...(busy ? { busy: true } : {}) };
    }
    // A key that's no shortcut goes to the app itself, into its own keyboard focus. The driver refuses what it
    // can't be sure of (a password field, a focus it can't read for a key that types, another window in front
    // of this one): then, as before, the app comes to the front and the focus is checked from here.
    if (place.behind && !plan.modifiers.some((modifier) => modifier !== 'shift' && modifier !== 'alt')) {
      const window = snapshot.window?.id;
      const sent = await driver.call('keyBehind', { pid: snapshot.app.pid, key: plan.key, modifiers: plan.modifiers, times: action.times || 1, ...(window ? { window } : {}), ...(sure ? { sure: true } : {}) }).then(() => true, () => false);
      if (sent) return { ok: true, behind: true };
    }
    if (!(await inFront(snapshot, place))) return notInFront(snapshot);
    // The desktop read whatever app is active: even an arrow key is checked to go to Finder, not to that app.
    if (!HARMLESS_KEYS.has(plan.key) || snapshot.desktop) {
      const keys = await keysMayGo(snapshot);
      if (!keys.ok) return keys;
    }
    for (let time = 0; time < (action.times || 1); time++) {
      if (time) await wait(KEY_GAP_MS);
      if (signal?.aborted) break;
      await driver.call('key', { key: plan.key, modifiers: plan.modifiers });
    }
    return said ? { ok: true, detail: `that’s ${said}` } : { ok: true };
  }

  /** Pressed on one control, moved in steps onto another, let go — always let go. */
  async function drag(snapshot, action) {
    const pickup = elementById(snapshot, action.from);
    const drop = elementById(snapshot, action.to);
    if (!middle(pickup?.frame) || !middle(drop?.frame)) return { ok: false, detail: 'Both ends must be controls on this screen.' };
    if (!(await inFront(snapshot))) return notInFront(snapshot);
    const fromAim = await aim(snapshot, pickup);
    if (!fromAim.at) return missed(fromAim, 'picked up');
    const toAim = await aim(snapshot, drop);
    if (!toAim.at) return missed(toAim, 'dropped there');
    const [from, to] = [fromAim.at, toAim.at];
    await driver.call('move', from);
    await driver.call('button', { ...from, down: true });
    try {
      for (let step = 1; step <= DRAG_STEPS; step++) {
        await wait(16);
        await driver.call('move', { x: from.x + ((to.x - from.x) * step) / DRAG_STEPS, y: from.y + ((to.y - from.y) * step) / DRAG_STEPS });
      }
    } finally {
      await driver.call('button', { ...to, down: false });
      placed = { x: to.x, y: to.y };
    }
    return { ok: true };
  }

  /**
   * The snapshot with its text areas' line breaks back: the driver squashes a
   * value's whitespace, so a finished list reads as one line. One with no
   * space in it has no break to lose. A copy, for the snapshot may be shared.
   */
  async function withLineBreaks(snapshot) {
    const flattened = (snapshot?.elements || []).filter((element) => element.role === 'textarea' && /\s/.test(typeof element.value === 'string' ? element.value : ''));
    const first = [...flattened.filter((element) => element.focused), ...flattened.filter((element) => !element.focused)].slice(0, LINED_FIELDS);
    const lined = new Map();
    for (const element of first) {
      const reply = await driver.call('act', { snapshot: snapshot.snapshot, element: element.id, action: 'read' }).catch(() => null);
      if (typeof reply?.value === 'string' && /[\r\n\u2028\u2029]/.test(reply.value)) lined.set(element.id, reply.value.slice(0, SHOWN_VALUE));
    }
    if (!lined.size) return snapshot;
    return { ...snapshot, elements: snapshot.elements.map((element) => (lined.has(element.id) ? { ...element, value: lined.get(element.id) } : element)) };
  }

  /**
   * A control the app gives no name, by the one the words beside it give it (its landmark's): the name the model reads
   * is the one a step is judged, asked about and written down by. Without it, a nameless button shown as “Send” was a
   * button with no name to the guards, and no yes was asked for (2026-12-24, caught before it shipped).
   *
   * It's marked as borrowed: `own` is what the app calls it, for what must not go by a borrowed name (two reads of one
   * screen, one of them cut short, screen.js; what lets Enter go unasked, actions.js). A field with a hint in it goes by
   * that, and has the name in `beside`, which can only make a step more careful.
   */
  function byName(snapshot) {
    if (!snapshot?.landmarks?.length) return snapshot;
    const names = namedElements(snapshot);
    return {
      ...snapshot,
      elements: snapshot.elements.map((element, at) => {
        if (names[at] === element) return element;
        return element.placeholder ? { ...element, beside: names[at].label } : { ...names[at], own: '' };
      })
    };
  }

  /** One read of a window (or of what a menu-bar icon opened), its text areas' line breaks back. */
  // A code that came by text lately is taken out of every read, so no model is told it (messages/codes.js).
  /** `quiet: false`: with Jester's overlays up, which only watch()'s looks between are taken so (see look). */
  const read = (target, { quiet = true } = {}) => (quiet ? quietly : (task) => task())(async () => {
    const seen = await withLineBreaks(await driver.call('snapshot', { limit: 300, ...(can('landmarks') ? { landmarks: true } : {}), ...target }));
    keepWatch(seen);
    // When it was read, for a step chosen from it (readsNow).
    if (Number.isFinite(seen?.snapshot)) {
      readAt.delete(seen.snapshot);
      readAt.set(seen.snapshot, now());
      if (readAt.size > READS_KEPT) readAt.delete(readAt.keys().next().value);
    }
    return byName(codes?.hiding ? scrubbedSnapshot(seen, (text) => codes.scrub(text)) : seen);
  });

  /**
   * One of watch()'s looks: the screen as observe() would read it. Taken with Jester's overlays up where a read that
   * fails changes nothing (not a menu-bar icon's panel, nor an app worked on behind another, whose reads decide what
   * the screen is), so the pill doesn't blink out for each look; a read that fails so is taken again as every read
   * was until 2026-12-15, with them hidden. (They were hidden for macOS's hit test, which a read doesn't use, and for
   * reads that failed with them up before macOS 26 and haven't since: README.) Null when none could be had.
   */
  async function look() {
    if (await stillDesktop()) {
      try {
        return await read({ desktop: true }, { quiet: false });
      } catch {
        // Taken again as observe() takes it.
      }
    }
    if (!panel && !stay && !desktop) {
      try {
        return await read(pid ? { pid } : exclude ? { exclude } : {}, { quiet: false });
      } catch {
        // Taken again as observe() takes it.
      }
    }
    const seen = await observe();
    return seen.ok ? seen.snapshot : null;
  }

  /**
   * The screen as a step left it, watched rather than slept on: looked at soon, then again until two looks in a row
   * have the same shape (screenShape: the window, its controls and the focus, not a clock or a progress bar), or
   * until `how.nothing` has gone by with nothing changed from `before`, which says nothing did; never past
   * `how.settle`. Looks are never closer together than the last one took, so a big window (a browser's 300 controls)
   * isn't read back to back. `first` runs after the first wait, before the first look.
   *
   * Time is counted both by the clock and by the waits and reads themselves: a host whose waits take no time (tests)
   * still comes to its limits.
   * @returns {Promise<{snapshot:object|null, looks:number}>}  the last look, null when none could be had
   */
  async function watch(before, how, { signal, first = null, since = now() } = {}) {
    const from = now();
    let counted = 0;
    const spent = () => Math.max(now() - from, counted);
    await wait(how.soonest);
    counted += how.soonest;
    if (first) await first();
    // Seen, not read over and over: the eyes say when it has come to rest, and it's read once then. Where they can't
    // see (null), or it hasn't settled, it's looked at as ever, which has the last word on what the controls say.
    const rest = eyes?.watching ? await eyes.settled({ quietMs: how.still, nothing: how.nothing, within: Math.min(how.settle, how.nothing + RESTLESS_MS), since, signal }).catch(() => null) : null;
    if (rest?.settled && !signal?.aborted) {
      const seen = await look();
      // Something showed and the controls don't say so yet: an app's own list of them can come a moment behind its picture.
      if (seen && (!rest.changed || screenChanges(before, seen).changed)) return { snapshot: seen, looks: 1 };
    }
    let last = null;
    let shape = '';
    let moved = false;
    let looks = 0;
    while (!signal?.aborted) {
      const at = now();
      const seen = await look();
      const took = Math.max(0, now() - at);
      counted += took;
      looks += 1;
      if (seen) {
        const shaped = screenShape(seen);
        if (moved && shaped === shape) return { snapshot: seen, looks };
        moved ||= screenChanges(before, seen).changed;
        last = seen;
        shape = shaped;
      }
      // Nothing changed is said only of a screen that was read: one that couldn't be may still be coming.
      if (spent() >= how.settle || (!moved && seen && spent() >= how.nothing)) break;
      // The last look comes when its answer is due, not a gap after it.
      const due = !moved && seen ? how.nothing : how.settle;
      const gap = Math.max(1, Math.min(Math.max(how.still, took), due - spent()));
      await wait(gap);
      counted += gap;
    }
    return { snapshot: last, looks };
  }

  /** Whether the eyes saw something in this window change since then, away from the control the step pressed. */
  function sawElsewhere(since, snapshot, action) {
    const box = snapshot?.window?.frame;
    const seen = box && eyes?.watching ? eyes.changedSince(since, { rect: box }) : null;
    const enough = SEEN_SHARE * (box?.w || 0) * (box?.h || 0);
    const large = (seen?.rects || []).filter((rect) => rect.w * rect.h >= enough);
    if (!large.length) return false;
    const own = action.id === undefined ? null : elementById(snapshot, action.id)?.frame;
    if (!own) return true;
    const near = { x: own.x - OWN_FLASH_PT, y: own.y - OWN_FLASH_PT, w: own.w + 2 * OWN_FLASH_PT, h: own.h + 2 * OWN_FLASH_PT };
    return large.some((rect) => rect.x < near.x || rect.y < near.y || rect.x + rect.w > near.x + near.w || rect.y + rect.h > near.y + near.h);
  }

  /**
   * The screen looked at until `wanted(snapshot)` says what it's waiting for is there (a control a plan named, not
   * drawn yet), for at most `within` ms: watched as a step's screen is (look, never back to back), not slept on.
   * @returns {Promise<{snapshot:object|null, found:any, looks:number}>}  the last look, and what wanted made of it
   */
  async function seek(wanted, { within, signal } = {}) {
    const from = now();
    let counted = 0;
    const spent = () => Math.max(now() - from, counted);
    let last = null;
    let looks = 0;
    let lookedAt = 0;
    let skipped = 0;
    while (!signal?.aborted && spent() < within) {
      const gap = Math.min(SEEK_GAP_MS, Math.max(1, within - spent()));
      await wait(gap);
      counted += gap;
      const at = now();
      // Nothing has moved since the last look: it would read the same. (Every third is taken all the same.)
      const moved = lookedAt && eyes?.watching ? eyes.changedSince(lookedAt) : null;
      if (moved && moved.sure && !moved.changed && skipped < 2) {
        skipped += 1;
        continue;
      }
      skipped = 0;
      lookedAt = at;
      const seen = await look();
      counted += Math.max(0, now() - at);
      looks += 1;
      if (!seen) continue;
      last = seen;
      const found = wanted(seen);
      if (found) return { snapshot: seen, found, looks };
    }
    return { snapshot: last, found: null, looks };
  }

  /**
   * The screen: what a menu-bar icon opened while it's open; else the app a task is working on behind another,
   * while it's still behind; else the window in front.
   */
  /**
   * Whether the desktop is still what's read. It is from its look until keys or a menu command were sent to it; then
   * only while the keyboard is still on it, for what they did (cmd+o, File › Open) shows somewhere else.
   */
  async function stillDesktop() {
    if (!desktop) return false;
    if (!desktopKeyed) return true;
    const focused = await focusedNow();
    if (focused.desktop === true) return true;
    desktop = false;
    desktopKeyed = false;
    return false;
  }

  async function observe() {
    if (await stillDesktop()) {
      const seen = await read({ desktop: true }).catch(() => null);
      if (seen) return { ok: true, snapshot: seen };
      // It can't be read (Finder set not to show it): back to the windows.
      desktop = false;
    }
    if (panel) {
      const seen = await read({ panel: true }).catch(() => null);
      if (seen) return { ok: true, snapshot: seen };
      // Closed (chosen from, clicked away from, Escape): back to the windows.
      panel = false;
    }
    if (stay && !pid) {
      const front = await frontPid();
      if (front !== undefined && front !== stay) {
        // Twice, as a window in front is: an app can be busy for a moment.
        let unread = null;
        for (let tries = 0; tries < 2; tries++) {
          if (unread) await wait(OBSERVE_RETRY_MS);
          try {
            return { ok: true, snapshot: await read({ pid: stay }) };
          } catch (err) {
            unread = err;
          }
        }
        // There, and not answering: said, and the task stays on it. What's in front is another app, and until
        // 2026-12-11 one read of this one that failed handed the task that app: the next step was done to it.
        if (!NO_WINDOW.test(String(unread?.message || ''))) return { ok: false, detail: NOT_ANSWERING };
      }
      // In front again, or gone (it has quit, or closed its window): it's read as any window in front is.
      stay = null;
    }
    const target = pid ? { pid } : exclude ? { exclude } : {};
    let failed = null;
    // Twice: a window can be mid-change (a sheet closing, a popup going away).
    for (let tries = 0; tries < 2; tries++) {
      if (failed) await wait(OBSERVE_RETRY_MS);
      try {
        return { ok: true, snapshot: await read(target) };
      } catch (err) {
        failed = err;
      }
    }
    return { ok: false, detail: failed.message };
  }

  /**
   * A picture of the window for the model's next step, from a fresh read: the
   * numbers drawn on it are that read's, so it's the next step's screen too,
   * whether or not the picture could be taken (the read before it is stale now).
   */
  async function screenshot(goal) {
    if (!picture) return { ok: false, detail: 'Pictures of the screen aren’t available here: work from the screen text.' };
    // A code that came by text may be on screen (in the field, a notification, Messages): no picture goes to a model.
    if (codes?.hiding) return { ok: false, detail: 'No pictures while a verification code that came by text may be on screen: work from the screen text.' };
    let seen = await observe();
    if (!seen.ok) return { ok: false, detail: 'The window couldn’t be read again to take its picture.' };
    // A picture is of the screen as it's drawn. An app being worked on behind another would be pictured as
    // whatever covers it, with this app's numbers drawn over that (until 2026-12-11 it was): it's brought forward
    // for its picture, and read again where it now is. (`known`: another app is in front for sure.)
    const place = await placeOf(seen.snapshot);
    if (!place.front && place.known) {
      if (!(await inFront(seen.snapshot, place))) {
        return { ok: false, front: false, detail: `${seen.snapshot.app?.name || 'The app'} is behind another window and couldn’t be brought forward for its picture: work from the screen text.`, snapshot: seen.snapshot };
      }
      await wait(SETTLE_MS);
      seen = await observe();
      if (!seen.ok) return { ok: false, detail: 'The window couldn’t be read again to take its picture.' };
    }
    const refused = pictureRefusal(seen.snapshot);
    if (refused) return { ok: false, detail: refused, snapshot: seen.snapshot };
    // It moves Jester's own windows aside itself, and waits for them to go.
    const taken = await picture(seen.snapshot, { goal }).catch((err) => ({ ok: false, detail: tidy(err?.message || err, 160) }));
    if (!taken?.ok) return { ok: false, detail: taken?.detail || 'No picture was taken.', snapshot: seen.snapshot };
    const count = taken.marked?.length ?? 0;
    // What it shows is kept with the read it's of: a place in it is a place on that screen, and no other.
    shot = taken.view ? { snapshot: seen.snapshot.snapshot, view: taken.view } : null;
    return {
      ok: true,
      // Black boxes are password and card fields hidden on purpose (window-shot.js): not empty, and never to be typed into.
      detail: `a picture of the window comes with the next step, ${count} control${count === 1 ? '' : 's'} numbered${taken.masked ? `; ${taken.masked} password or card field${taken.masked === 1 ? ' is' : 's are'} blacked out on purpose (not empty; the user fills those)` : ''}`,
      image: taken.image,
      ...(taken.view ? { size: { width: taken.view.width, height: taken.view.height } } : {}),
      marked: taken.marked || [],
      snapshot: seen.snapshot
    };
  }

  /**
   * A verification code that came by text, typed where a sign-in asks for it (messages/codes.js): asked for by where
   * it goes (the app, and a browser's page by its window's title) and the user's words for the task, which the code
   * must fit; typed into the field, or a figure into each box; and never said in what comes back, nor kept.
   */
  async function enterCode(snapshot, element, { goal = '', signal, ask = {} } = {}) {
    if (!codes?.claim) return { ok: false, detail: 'Codes that come by text can’t be used here (Messages isn’t turned on for Jester): ask the user to type it.' };
    if (!element) return { ok: false, detail: 'Give the id of the field the code goes in (the first box, when there’s one for each figure).' };
    if (element.role === 'password') return { ok: false, detail: NO_PASSWORDS };
    if (!LINE_INPUTS.has(element.role) && element.role !== 'textarea') return { ok: false, detail: 'That isn’t a field to type into: give the code field’s id.' };
    // Where it goes: the app, and for a browser the site its address bar shows (a code for one site never goes to another).
    const place = { app: snapshot?.app?.name || '', host: pageHost(snapshot), title: snapshot?.window?.title || '' };
    const got = await codes.claim({ place, said: goal, confirm: ask.confirm || (async () => false), pick: ask.pick || (async () => null), signal });
    if (signal?.aborted) return { ok: false, detail: 'Stopped.' };
    if (!got?.ok) return { ok: false, detail: got?.why || 'No verification code came by text for this.' };
    // Waiting for it took a while: still the same app, and the same site, or it isn't typed at all.
    const now = await observe();
    if (!now.ok || (now.snapshot?.app?.name || '') !== place.app || pageHost(now.snapshot) !== place.host) {
      return { ok: false, detail: 'The window changed while the code was on its way, so it wasn’t typed. Look at the screen again; if it still asks for the code, try enter_code again.' };
    }
    // That read is the screen now, and the driver acts on its newest read alone: the field is found again in it.
    // Until 2026-12-11 the code was typed with the read from before, which the driver refuses every time ("the
    // screen has been read again since"): the code was used up, and never once typed.
    const screen = now.snapshot;
    const field = sameField(snapshot, element, screen);
    if (!field || field.role === 'password') {
      return { ok: false, detail: 'The field for the code moved or went while the code was on its way, so it wasn’t typed. Ask the user to type it themselves.' };
    }
    const boxes = codeBoxes(screen, field, got.code.length);
    let typed = { ok: false };
    if (boxes) {
      for (let i = 0; i < boxes.length; i++) {
        typed = await type(screen, boxes[i], { action: 'type', id: boxes[i].id, text: got.code[i], mode: 'replace' }).catch(() => ({ ok: false }));
        if (!typed.ok) break;
      }
    } else typed = await type(screen, field, { action: 'type', id: field.id, text: got.code, mode: 'replace' }).catch(() => ({ ok: false }));
    // What typing said is never passed on: its words could hold the figures, read back.
    if (!typed.ok) return { ok: false, detail: 'The code couldn’t be typed into that field. Ask the user to type it themselves.' };
    return { ok: true, detail: `Typed the ${got.service ? `${got.service} ` : ''}verification code that came by text${boxes ? `, a figure in each of the ${boxes.length} boxes` : ''}. You never see it. If the page doesn’t go on by itself, press its Continue, Next, Verify or Submit button; then check the sign-in worked.` };
  }

  /**
   * What a control reads as now, when that isn't what it read as in the snapshot the step was chosen from: its name
   * as it is now, or '' (the same, or no telling). After Freefall's stale_target (2026-12-17): a row of a scrolled list
   * can be another song by the time the model answers, and "Follow" is "Following" once it's done; until then the
   * press went ahead whatever the control had become. Read where the snapshot had it, and taken for that control
   * only when it's of the same kind in the same place: a control inside it, or another app's window over it, says
   * nothing either way. Never its value, which typing changes; figures aside, as a counter's are. On a Mac only:
   * Windows names its kinds in the user's language. Only a read of this host's that's had time to go out of date:
   * one taken a moment ago is as good as another, and one it didn't take has no age to go by.
   */
  async function readsNow(snapshot, element) {
    if (platform !== 'darwin' || snapshot.panel || snapshot.desktop) return '';
    const taken = readAt.get(snapshot.snapshot);
    if (taken === undefined || now() - taken < RECHECK_AFTER_MS) return '';
    const was = nameKey(element.label);
    const at = middle(element.frame);
    if (!was || !at) return '';
    const box = snapshot.window?.frame;
    // One out of sight is scrolled to before it's pressed: what's in its place now is something else.
    if (box && !(at.x >= box.x && at.x <= box.x + box.w && at.y >= box.y && at.y <= box.y + box.h)) return '';
    // With Jester's overlays up, so the pill doesn't blink out for every press: one over the spot is another app's, and says nothing.
    const reply = await driver.call('elementAt', { x: at.x, y: at.y, wait: false }).catch(() => null);
    if (reply?.app?.pid === undefined || !sameApp(reply.app.pid, snapshot.app)) return '';
    for (const item of [reply.actionable, reply.element]) {
      if (!item || roleOf(item) !== element.role) continue;
      const frame = item.frame;
      const same = frame && Math.abs(frame.x - element.frame.x) <= SAME_PLACE_PT && Math.abs(frame.y - element.frame.y) <= SAME_PLACE_PT && Math.abs(frame.h - element.frame.h) <= SAME_PLACE_PT;
      const raw = item.title || item.description || (element.role === 'text' ? item.value : '') || '';
      // A code that came by text is taken out of this as out of every read: it's compared as the snapshot has it, and never told.
      const name = codes?.hiding && raw ? codes.scrub(raw) : raw;
      if (!same || !name) return '';
      return sameName(element.label, name) ? '' : tidy(name, 60);
    }
    return '';
  }

  async function perform(action, snapshot, signal, goal, verify = false, ask = {}) {
    const element = action.id === undefined ? null : elementById(snapshot, action.id);
    if (action.id !== undefined && !element) return { ok: false, detail: `There is no element ${action.id} on this screen.` };
    // A control clicked or typed into is checked first: one that reads otherwise now isn't the one the model chose.
    if (element && (action.action === 'click' || action.action === 'type')) {
      const reads = await readsNow(snapshot, element);
      if (reads) return { ok: false, stale: true, detail: `It reads ${quoted(reads)} now, not ${quoted(element.label)}, so nothing was done: look at the screen again.` };
    }
    switch (action.action) {
      case 'enter_code':
        return enterCode(snapshot, element, { goal, signal, ask });
      case 'click': {
        const result = await clicked(snapshot, element, action, verify);
        // A file on the desktop opened: its app is what's in front now, and the next read is of it.
        if (snapshot.desktop && action.count === 2 && result.ok) desktop = false;
        return result;
      }
      case 'select':
        return select(snapshot, action.ids);
      case 'arrange':
        // The desktop's icons dragged into a row, a column or a grid, by rule (arranger.js): the mouse is Jester's
        // meanwhile, and the user's the moment they move it.
        if (platform !== 'darwin') return { ok: false, detail: 'Desktop icons can be moved on a Mac only, for now.' };
        return runArrangement({
          snapshot,
          action,
          driver,
          read: () => read({ desktop: true }),
          focused: focusedNow,
          handsOff,
          pointerAt: (at) => {
            placed = { x: at.x, y: at.y };
          },
          quietly,
          wait,
          signal
        });
      case 'desktop': {
        // Read now, so the next step's numbers are the desktop's. The user's windows stay as they are.
        let seen;
        try {
          seen = await read({ desktop: true });
        } catch (err) {
          return { ok: false, detail: `The desktop couldn’t be read: ${tidy(err?.message || err, 160)}.` };
        }
        desktop = true;
        desktopKeyed = false;
        stay = null;
        const files = (seen.elements || []).length;
        return { ok: true, detail: files ? `${files} item${files === 1 ? '' : 's'} on the desktop` : 'nothing is on the desktop', snapshot: seen };
      }
      case 'type':
        return type(snapshot, element, action);
      case 'press': {
        const result = await pressKeys(snapshot, action, signal);
        if (snapshot.desktop && result.ok) desktopKeyed = true;
        return result;
      }
      case 'menu_bar':
        desktop = false;
        return menuBar(action);
      case 'scroll':
        return scroll(snapshot, element, action);
      case 'scroll_to':
        return scrollTo(snapshot, action.text, signal);
      case 'menu': {
        const result = await menu(snapshot, action);
        if (snapshot.desktop && result.ok) desktopKeyed = true;
        return result;
      }
      case 'drag':
        return drag(snapshot, action);
      case 'place': {
        desktop = false;
        if (!place) return { ok: false, detail: 'Jester can’t move windows here.' };
        const outcome = await place({ app: action.app || null, ...(action.app ? {} : { pid: snapshot.app?.pid, name: snapshot.app?.name }), ...(action.window ? { window: action.window } : {}), where: action.where, screen: action.screen || 'current' });
        return { ok: outcome.ok, detail: outcome.text, ...(outcome.note ? { note: outcome.note } : {}), ...(outcome.tiles ? { tiles: outcome.tiles } : {}) };
      }
      case 'open_app': {
        stay = null;
        desktop = false;
        const opened = await openApp(action.name);
        // Watched until its window has come and stopped changing: the next step's screen.
        const watched = opened.ok ? await watch(snapshot, WATCH.app, { signal }) : null;
        return { ok: opened.ok, detail: opened.text, ...(opened.ok ? {} : { front: false }), ...(opened.missing ? { missing: true } : {}), ...(watched?.snapshot ? { snapshot: watched.snapshot } : {}) };
      }
      case 'open_url': {
        stay = null;
        desktop = false;
        await openUrl(action.url);
        // Watched until the page has come and stopped changing, however long it takes, up to WATCH.page's limit.
        const watched = await watch(snapshot, WATCH.page, { signal });
        return { ok: true, ...(watched.snapshot ? { snapshot: watched.snapshot } : {}) };
      }
      case 'media': {
        const outcome = await dispatch(MEDIA_KEYS[action.key], { source: 'voice', quiet: true });
        return { ok: outcome.ok, detail: outcome.ok ? '' : outcome.detail };
      }
      case 'find': {
        const { lines: found, total, closest } = lookFor(snapshot, action.query);
        // How many there are when that's more than are listed ("40 found" was the most it lists, not a count), and
        // that these are only the nearest when nothing had every word.
        const detail = !found.length
          ? 'nothing on screen matches'
          : closest
            ? `nothing has all of those words; the ${found.length === 1 ? 'nearest' : `${found.length} nearest`}, by the words they share. Names said aloud are often misheard: one that fits the rest of what was asked is very likely what was meant`
            : total > found.length
              ? `${found.length} of ${total} found, the first down the screen: another word would narrow it`
              : `${found.length} found`;
        // Its numbers are this read's: it's the next step's screen too.
        return { ok: true, detail, found, snapshot };
      }
      case 'wait':
        await wait(action.ms);
        return { ok: true };
      case 'screenshot':
        return screenshot(goal);
      default:
        return { ok: false, detail: `Jester can’t ${action.action}.` };
    }
  }

  // The first read of a task, got ready while the way to it is gone through (read-ahead.js): the newest read there
  // is, of the app and window still in front.
  const ahead = createReadAhead({
    observe,
    now,
    newest: () => [...readAt.keys()].at(-1),
    inFront: async (snapshot) => {
      const reply = await driver.call('frontmost').catch(() => null);
      const app = frontApp(reply);
      if (!app || !sameApp(app.pid, snapshot.app) || !sameApp(reply?.app?.pid, snapshot.app)) return false;
      return sameWindow(reply?.window, snapshot.window);
    }
  });

  return {
    observe,

    /** An app by the name it's asked for by: {name, running, missing?}, or null when that can't be told. */
    appState: async (name) => (appState ? appState(name).catch(() => null) : null),

    /** Gets the task's first read of the screen ready ahead of it (read-ahead.js); `force`, however lately one was. */
    readAhead: (options) => ahead.start(options),
    /** That read, when it's the screen now; else why not (`miss`), or null when there was none. Used once. */
    ahead: () => ahead.take(),
    seek,

    /**
     * A task begins: nothing of the last one's app is held on to. What a menu-bar icon opened, if still open, is still
     * the screen. What the last one drew is taken down: a show's points, kept up a while after it, go once anything begins.
     */
    begin() {
      working = true;
      stay = null;
      desktop = false;
      shot = null;
      fieldFocus = null;
      placed = null;
      frontOnly.clear();
      points = [];
      drawn(() => marks?.clear());
    },

    /**
     * A part of the task was done elsewhere (in Chrome, by its own agent), and the pointer was the user's meanwhile:
     * where it is now is no sign that they took the task over, and what was read before is of a screen gone by.
     */
    apart() {
      placed = null;
      shot = null;
      fieldFocus = null;
    },

    /** The task is over: nothing is watched after it. */
    rest() {
      working = false;
      eyes?.stop();
    },

    /**
     * The Mac round the window being read, in a few lines (landmarks.js macNow): which apps have windows open, where,
     * and whether they're minimized or behind; '' when the driver can't say.
     */
    async around(snapshot) {
      if (!can('windows')) return '';
      const reply = await driver.call('windows', exclude ? { exclude: [exclude] } : {}).catch(() => null);
      if (!reply?.windows) return '';
      const clean = (title) => (codes?.hiding && typeof title === 'string' ? codes.scrub(title) : title);
      const app = snapshot?.app;
      return macNow({ windows: { ...reply, windows: reply.windows.map((window) => ({ ...window, title: clean(window.title) })) }, front: app?.name ? { pid: app.pid, name: app.name } : null });
    },

    /** How the controls on this read look (eyes.js looks): their colour, contrast and size; null when it can't be seen. Read once a screen. */
    async looks(snapshot) {
      if (!eyes?.watching || !Number.isFinite(snapshot?.snapshot) || snapshot.panel || snapshot.desktop) return null;
      if (looked.snapshot === snapshot.snapshot) return looked.looks;
      const boxes = (snapshot.elements || []).filter((element) => element.label && element.role !== 'password' && element.frame?.w > 0 && element.frame?.h > 0).slice(0, 120).map((element) => ({ id: element.id, rect: element.frame }));
      const looks = await eyes.looks(boxes).catch(() => null);
      looked = { snapshot: snapshot.snapshot, looks };
      return looks;
    },

    /**
     * An outline held on the control a question of his is about (the user, 2026-12-17: "an outline held on the
     * target while one of his questions waits"), with the question beside it: which Send it means is there to see.
     * A step with no control of its own (a key, a menu command) has none. Returns what takes it down again.
     * @returns {() => void}
     */
    hold(action, snapshot, label = '') {
      const id = action?.id ?? action?.from;
      const element = id === undefined ? null : elementById(snapshot, id);
      const spot = action?.at;
      const frame = element?.frame && middle(element.frame) ? element.frame : spot ? { x: spot.x - 18, y: spot.y - 18, w: 36, h: 36 } : null;
      if (!frame || !marks) return () => undefined;
      const mark = drawn(() => marks.mark(frame, { label: tidy(label, 140), tone: 'ask' }));
      return () => {
        if (mark) drawn(() => marks.unmark(mark));
      };
    },

    /**
     * Show mode (loop.js runGuide): one control outlined, numbered, with what to do with it beside it. Nothing is
     * clicked, typed or moved: the overlay is all that changes. Those pointed at before it stay, dimmed, in order.
     * @returns {{ok:true, name:string}|{ok:false, detail:string}}
     */
    point(snapshot, id, say = '') {
      const element = elementById(snapshot, id);
      if (!element) return { ok: false, detail: `There is no element ${id} on this screen.` };
      if (!middle(element.frame)) return { ok: false, detail: 'It has no place on screen to point at: point at another, or say where it is when you finish.' };
      if (!marks) return { ok: false, detail: 'Nothing can be drawn on the screen here.' };
      for (const before of points) drawn(() => marks.mark(before.frame, { step: before.step, tone: 'done', id: before.mark }));
      const step = points.length + 1;
      const mark = drawn(() => marks.mark(element.frame, { label: tidy(say, 160), step, tone: 'show' }));
      if (!mark) return { ok: false, detail: 'It couldn’t be drawn on the screen.' };
      points.push({ mark, frame: element.frame, step });
      return { ok: true, name: tidy(element.label || element.value || '', 60) };
    },

    /**
     * Show mode (loop.js runGuide): the app the "how do I…?" is in, brought to the front so it can be pointed at.
     * Running, it's brought forward without a word; not open (or not known to be), they're asked first, and nothing
     * opens on a no (the user, 2026-12-17: "ask to open it if not already open and if open bring it forward
     * automatically"). Watched until its window has come and settled: the next look's screen.
     * @param {(label:string) => Promise<boolean>} ask  the task's yes/no question
     * @returns {Promise<{ok:boolean, detail:string, asked?:true, declined?:true, missing?:true, snapshot?:object}>}
     */
    async bring(snapshot, name, { ask, signal } = {}) {
      const state = appState ? await appState(name).catch(() => null) : null;
      const called = tidy(state?.name || name, 60);
      if (state?.missing) return { ok: false, missing: true, detail: `No app called “${called}” is installed.` };
      let asked = false;
      if (!state?.running) {
        asked = true;
        if (!(await ask(`${called} isn’t open. Want me to open it`))) return { ok: false, asked, declined: true, detail: `The user didn’t want ${called} opened.` };
      }
      if (signal?.aborted) return { ok: false, detail: 'Stopped.' };
      stay = null;
      const opened = await openApp(called);
      const watched = opened.ok ? await watch(snapshot, WATCH.app, { signal }) : null;
      return { ok: opened.ok, detail: opened.ok ? `${called} is in front now.` : opened.text, ...(asked ? { asked } : {}), ...(watched?.snapshot ? { snapshot: watched.snapshot } : {}) };
    },

    /** Every point of a show kept up a while longer, then taken down (`ms`), or at once (0). */
    unmark(ms = 0) {
      if (!marks) return;
      if (ms > 0) for (const one of points) drawn(() => marks.mark(one.frame, { step: one.step, tone: 'done', id: one.mark, ms }));
      else drawn(() => marks.clear());
      points = [];
    },

    /**
     * A click on a place in a picture of the window (x and y in its pixels), settled before it's judged: where that
     * is on screen, and what's there. Inside a listed control that presses, it becomes a click on that control, by
     * its id: judged by its name and pressed its own way. Else the place is kept (`at`) with whatever name
     * accessibility gives for what's under it (`under`), and it's clicked as a spot. The picture must be of this
     * very screen: after anything has been done, a place in it is a place in a screen gone by.
     * @returns {Promise<{ok:true, action:object}|{ok:false, detail:string}>}
     */
    async locate(action, snapshot) {
      if (!shot || shot.snapshot !== snapshot?.snapshot) return { ok: false, detail: 'x and y are a place in a picture of this screen, and there isn’t one: take a screenshot and click in the reply that follows it, or use an id.' };
      const { view } = shot;
      if (action.x > view.width || action.y > view.height) return { ok: false, detail: `That’s outside the picture, which is ${view.width} × ${view.height}.` };
      const at = { x: Math.round(view.x + (action.x / view.width) * view.w), y: Math.round(view.y + (action.y / view.height) * view.h) };
      const holds = (frame) => frame && frame.w > 0 && frame.h > 0 && at.x >= frame.x && at.y >= frame.y && at.x <= frame.x + frame.w && at.y <= frame.y + frame.h;
      const inside = (snapshot.elements || []).filter((element) => holds(element.frame));
      if (inside.some((element) => element.role === 'password')) return { ok: false, detail: NO_PASSWORDS };
      const control = inside.filter((element) => PRESSED_ROLES.has(element.role)).sort((a, b) => a.frame.w * a.frame.h - b.frame.w * b.frame.h)[0];
      const { x, y, what, ...rest } = action;
      if (control) return { ok: true, action: { ...rest, id: control.id } };
      const under = await quietly(() => driver.call('elementAt', { x: at.x, y: at.y, wait: false })).catch(() => null);
      if (under?.element?.secure || under?.actionable?.secure) return { ok: false, detail: NO_PASSWORDS };
      if (under?.app?.pid !== undefined && !sameApp(under.app.pid, snapshot.app)) return { ok: false, detail: `That spot is in ${under.app.name || 'another app'}’s window, not ${snapshot.app?.name || 'this one'}.` };
      // A name counts when it's the thing's own: a whole canvas or page called "Editor" names nothing at this spot.
      const named = [under?.actionable, under?.element].find((item) => item?.frame && item.frame.w <= SPOT_NAMED.w && item.frame.h <= SPOT_NAMED.h) || {};
      const name = tidy(named.title || named.description || (named.role === 'AXStaticText' ? named.value : '') || '', 80);
      return { ok: true, action: { ...rest, x, y, what, at, ...(name ? { under: name } : {}) } };
    },

    /** Whether a picture of the window can be taken now: a way to take one, and the OS and settings allowing it. */
    canPicture: () => !!picture && (picture.allowed ? picture.allowed() : true),

    /**
     * What a step needs settled before it is judged: a menu command's real
     * titles (whose last is what the user may be asked about), and whether it
     * can be chosen now. A level that can't be read without opening it comes
     * back as the model asked for it, which the press then takes word for
     * word. Mutates `action`: `resolved`.
     */
    async prepare(action, snapshot) {
      // A shortcut is the menu command it stands for, where the app's menus show one for it: known by name before
      // it's judged (⇧⌘D in Mail is Message › Send) and said in the result. Not found is no failure: the keys are pressed.
      if (action.action === 'press' && platform === 'darwin' && snapshot?.app?.pid && !snapshot.panel) {
        const plan = parseShortcut(action.keys);
        if (plan?.modifiers.includes('cmd')) {
          const found = await quietly(() => driver.call('shortcut', { pid: snapshot.app.pid, key: plan.key, modifiers: plan.modifiers })).catch(() => null);
          if (found?.found === true && Array.isArray(found.path) && found.path.length && found.path.every((title) => typeof title === 'string')) {
            action.runs = found.path.map((title) => tidy(title, 60));
            if (found.web === true) action.web = true;
          }
        }
        return { ok: true };
      }
      if (action.action !== 'menu') return { ok: true };
      if (!snapshot?.app?.pid) return { ok: false, detail: 'No app was read to look in its menus.' };
      try {
        const found = await quietly(() => driver.call('menu', { pid: snapshot.app.pid, path: menuPath(action.path), press: false }));
        action.resolved = found.path;
        if (found.enabled === false) return { ok: false, detail: `“${found.path.join(' › ')}” is greyed out right now.` };
        return { ok: true };
      } catch (err) {
        return { ok: false, detail: tidy(err?.message || err) };
      }
    },

    /**
     * What a field of the snapshot holds now, however long it is, and whether
     * that takes in `text`. Null when it can't be read, or is a password
     * field's, which is never read.
     * @returns {Promise<{length:number, value:string, tail:string, contains:boolean}|null>}
     */
    async peek(snapshot, id, text = '') {
      const element = elementById(snapshot, id);
      return element && element.role !== 'password' ? readField(snapshot, element, text) : null;
    },

    /**
     * Does it. With `verify`, a step whose effect shows on screen is checked:
     * the screen is read again, and the result says what changed (`changes`,
     * `changed`) and carries that read (`snapshot`) for the next step. A menu
     * command or a key whose effect the read can't show (bold text, a copy)
     * isn't "nothing changed" but unseen: `changed` is left unsaid. `patient`:
     * a slow app gets one more look before that's said. Cancelled (`signal`),
     * it stops where it is and reads nothing more. `goal` ranks which
     * controls a picture numbers when they can't all be.
     */
    async execute(action, snapshot, { verify = false, signal, patient = false, goal = '', ask = {} } = {}) {
      // The user moved the pointer this task had been moving: it's theirs now, and nothing more is done.
      if (await handsOff()) return { ok: false, takeover: true, detail: TOOK_OVER };
      // Whose turn the screen was before the step: a task's app behind another is checked where it is, not brought forward to be read.
      const frontBefore = verify && VISIBLE.has(action.action) && !snapshot?.panel && !snapshot?.desktop && snapshot?.app?.pid ? await frontPid() : undefined;
      const began = now();
      // What it changes is its own doing, and isn't taken for a film however often it's done.
      eyes?.acted?.(began);
      const { front, glanced, behind: behind_, ...result } = await perform(action, snapshot, signal, goal, verify, ask);
      const behind = behind_ === true;
      // The app wouldn't come to the front, and macOS's own dialog is what's there: that's why, and it ends the
      // task (`asking`), since trying again can't help until the user has answered it.
      if (!result.ok && front === false && !signal?.aborted && (await systemDialog())) return { ok: false, asking: true, detail: MACOS_ASKING };
      if (!result.ok || !VISIBLE.has(action.action)) return result;
      // A step before the last of a group isn't checked: the next is chosen from the same read, and a read between
      // would leave its numbers stale. It gets the moment it always had.
      if (!verify || signal?.aborted) {
        await wait(result.busy ? BUSY_MS : SETTLE_MS);
        return result;
      }
      // The last is watched (WATCH): a busy app is first given the moment it needs to answer at all, and a slow
      // one (`patient`) a while longer before nothing changing is the answer.
      const soonest = result.busy ? BUSY_MS : WATCH.step.soonest;
      const how = { ...WATCH.step, soonest, nothing: (result.busy ? BUSY_MS : SETTLE_MS) + (patient ? BUSY_MS : 0) + 70 };
      const watched = await watch(snapshot, how, {
        signal,
        since: began,
        // Done to an app that was behind another, and still is (the step brought nothing forward): it's the one read,
        // now and for the steps after. Anything else in front since is the step's own doing, and is read as it is.
        first: async () => {
          if (frontBefore !== undefined && snapshot?.app?.pid) {
            const wasBehind = !sameApp(frontBefore, snapshot.app);
            stay = wasBehind && (behind || (await frontPid()) === frontBefore) ? snapshot.app.pid : null;
          }
        }
      });
      if (!watched.snapshot || signal?.aborted) return result;
      const seen = { ok: true, snapshot: watched.snapshot };
      const { changed, summary } = screenChanges(snapshot, seen.snapshot);
      // Nothing readable changed. A click may still have shown: on a canvas, a map, a video, what changes is pixels.
      if (!changed && glanced?.before && !signal?.aborted && glanceChanged(glanced.before, await glance(glanced.spot, glanced.window))) {
        return { ...result, changed: true, seenOnly: true, changes: PIXELS_CHANGED, snapshot: seen.snapshot };
      }
      // A click sent to an app behind others that showed nothing, read or seen: some apps take none that way. Said,
      // and from here on in this task its clicks are a hand's, with the app in front.
      // Or somewhere else in the window (a canvas, a picture swapped, a player's bar), which the eyes saw: away from
      // the control itself, whose own flash as it's pressed says only that it was pressed.
      if (!changed && !signal?.aborted && sawElsewhere(began, snapshot, action)) {
        // It may be the step's doing or a page's own moving picture: worth a look, and no proof. With only what always
        // moves moving (a film), a click behind has shown nothing all the same: the next is a hand's. Without this every
        // click in an app that takes none behind was lost beside a film (2026-12-24, its review).
        if (behind && action.action === 'click' && snapshot?.app?.pid && eyes.changedSince(began, { rect: snapshot.window.frame })?.changed === false) frontOnly.add(snapshot.app.pid);
        return { ...result, unseen: true, changes: PIXELS_ELSEWHERE, snapshot: seen.snapshot };
      }
      if (!changed && behind && action.action === 'click' && snapshot?.app?.pid) {
        frontOnly.add(snapshot.app.pid);
        return { ...result, changed: false, changes: NOTHING_BEHIND, snapshot: seen.snapshot };
      }
      if (!changed && UNSEEN.has(action.action)) return { ...result, unseen: true, changes: 'No visible change (its effect may not show here).', snapshot: seen.snapshot };
      return { ...result, changed, changes: summary, snapshot: seen.snapshot };
    }
  };
}

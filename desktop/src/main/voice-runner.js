/**
 * A spoken command, carried out. voice-commands.js says what was meant; this
 * does it — dispatch.js for the actions gestures share, jester-driver for
 * keys, text, clicks and apps, and the OS's own tools for the rest (`open`,
 * `osascript`, `shortcuts`). A sentence of several steps runs them in order,
 * waiting for an app to come to the front before anything is typed into it,
 * and stops at the first that fails. The outcome is one line for the pill.
 * Words the conversation took to mean a command that worked stand for that
 * command from then on (learned.js aliasable), with no model to ask; so do a
 * command's own words that only Chrome or the assistant could do.
 */

import { execFile } from 'node:child_process';
import { dirname, resolve as resolvePath, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { goalWords, hasWord } from './agent/screen.js';
import { appCatalog, findApp, installedApps } from './apps.js';
import { aliasable, asksToBeTold, gist } from './learned.js';
import { describePlan, scrollPixels as plainScrollPixels } from './os-actions.js';
import { routeOf, siteWithNoApp } from './route.js';
import { secretIn } from './vault-memory.js';
import { didFrom } from './agent/loop.js';
import { disputed } from './agent/executor.js';
import { didLines } from '../../../jester-extension/src/common/done-so-far.js';
import { asksFirst, browserOnly, clearedThen, isBrowser, matchApp, parseSequence, repeatWords } from './voice-commands.js';
import { decideOwn, keptFor, libraryOwner, libraryRows, ownedPhrase, ownQuestion, rankOwn, readAnswer, SEARCH_CHOICE, searchRows, searchWords } from './own-things.js';
import { timedWords } from './script-words.js';
import { arrangedLine, isTile, mostlyBehind, overlaps, PLACES, sameFrame, sharePlace, SNUG, tightLine, tileFrames } from './tiles.js';
import { messageIntent } from './messages/intents.js';
import { sourcesOf } from './research-sources.js';

const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
/** Windows' volume keys move it 2% a press. */
const WIN_VOLUME_STEP = 2;
/** The running apps, read when listening starts, are still good this long. */
const CATALOG_MS = 10000;
/** How often, and how many times, to look for an app coming to the front (~5 s). */
const FRONT_POLL_MS = 150;
const FRONT_TRIES = 33;
/** An app that wasn't running has to start before its window shows: three times as long (15 s). */
const COLD_TRIES = 100;
/**
 * The looks after which a Mac app that's running but not in front is brought by the driver (cameToFront): about half
 * a second in, `open -a` having had its chance (it brings a running app in about 0.2 s when it does), and once more.
 */
const NUDGE_AT = Object.freeze([3, 12]);

/** What the driver's `frontmost` said, for a log line: the app, and any other that's active or over it. */
function frontLine(front) {
  if (!front?.app) return 'nothing readable';
  return [front.app.name || 'an app', front.active?.name ? `${front.active.name} active` : '', front.top?.name ? `${front.top.name} over it` : ''].filter(Boolean).join(', ');
}
/** Once in front, an app just started needs a moment before it takes keys. */
const SETTLE_MS = 400;
/** A search's results take about this long to appear, before the assistant looks. */
const SEARCH_LOAD_MS = 1500;
/**
 * "Keep going", "try again": the task that just failed, again, for this long after it did. Without it the words went
 * to the talking model, which on 2026-11-13 made a new command of them ("open Calendar and list assignments…")
 * and, the time after, the assignments themselves ("the History essay due Thursday…"), which nothing had read.
 * As the extension reads them (service-worker.js CONTINUE).
 */
const FAILED_TO = '(?:happen(?:ed)?|work(?:ed|ing)?|do (?:it|that|anything)|go through|gone through|take|send|sent|open(?:ed)?|play(?:ed)?|move[d]?|change[d]?)(?: (?:this time|at all|yet|either))?';
/** "It didn't work", "it's still not working", "you didn't do it", "nothing happened". */
const COMPLAINT = `(?:(?:(?:it|that|this|you)(?:['’]s)?\\s+)?(?:still\\s+|just\\s+)?(?:(?:did|does|has|is|was)(?:n['’]?t|\\s+not)|not)\\s+${FAILED_TO}|(?:(?:it|that|you)\\s+)?didn['’]?t(?=\\s*[,.;])|nothing (?:happened|changed))`;
const LEFT_OFF = '(?: (?:from )?where you (?:left off|were|stopped)| (?:with )?(?:it|that|the task|that task|what you were doing))?';
export const AGAIN = new RegExp(
  `^\\W*(?:(?:no|nope|hey|jester|ok|okay|please|yes|yeah|yep|well)[\\s,.!]+)*(?:${COMPLAINT}[\\s,.;—-]+)?(?:(?:so|and|please|(?:can|could|will|would) you)[\\s,]+)*` +
  `(?:(?:keep (?:going|at it|trying)|continue|go on|resume|carry on)${LEFT_OFF}|pick (?:it |that )?(?:back )?up(?: again)? (?:from )?where you (?:left off|were|stopped)|try (?:it |that )?(?:again|now|(?:it )?(?:once|one) more(?: time)?)|retry|do (?:it|that) again)(?: (?:now|then))?` +
  `(?:[\\s,.;—-]+(?:because |since |cause )?${COMPLAINT})?(?:[\\s,]+please)?\\W*$`, 'i');
/** Those that only a task could be meant by, some while after it stopped: "go on" and "continue" are said of a story too. */
const KEEP_AT_IT = /\b(?:keep (?:going|at it|trying)|try|retry|where you)\b/i;
/** Among AGAIN's, words that say it didn't work: about the last thing done, and a task he called done is gone on with too (disputed). */
const DIDNT = /\b(?:did|does|has|is|was)(?:n['’]?t|\s+not)\b|\bnot\s+work|\bnothing (?:happened|changed)\b/i;
const AGAIN_MS = 5 * 60 * 1000;
/**
 * A task that can be picked up where it stopped (agent/executor.js resume) is kept this long, in memory only: long
 * enough to have been away from the desk while it waited for a yes.
 */
const RESUME_MS = 30 * 60 * 1000;
/**
 * "Again", "more", "a little more" said this soon after a quick thing (QUICK): that thing once more, with no model.
 * Later, or with a task failed since, "keep going" is the task again (AGAIN), as it always was. From Freefall, 2026-12-17.
 */
const REPEAT_MS = 15000;
/** The quick things "again" repeats: the scroll, the volume and brightness keys, the next tab, the next song. */
const QUICK_ACTIONS = new Set(['SCROLL_UP', 'SCROLL_DOWN', 'VOLUME_UP', 'VOLUME_DOWN', 'BRIGHTNESS_UP', 'BRIGHTNESS_DOWN', 'TAB_NEXT', 'TAB_PREV', 'MEDIA_NEXT', 'MEDIA_PREV']);
/** The settings a step of which is quick: up or down a notch, or by so much. */
const QUICK_SETTINGS = new Set(['brightness', 'volume']);
/** The assistant's media keys (agent/actions.js), as the actions they are. */
const MEDIA_ACTIONS = { volume_up: 'VOLUME_UP', volume_down: 'VOLUME_DOWN', next: 'MEDIA_NEXT', previous: 'MEDIA_PREV' };
/** A page is this much of the front window, so a little of what was read stays in sight. */
const PAGE_SHARE = 0.85;
/** The least a scroll moves, halved or not: one line. */
const LEAST_SCROLL = 40;
/**
 * "Cancel that", "forget that": a stop only while a task runs. With none, they take back what was just done (the
 * reminder just set, the thing just remembered), which is the conversation's and his model's to do, not a hush.
 */
const TAKES_BACK = /^\W*(?:(?:no|wait|just|oh|ok|okay)\W+)*(?:cancel (?:it|that|this|everything)|forget that)(?:\W+(?:now|then|already|please))*\W*$/i;
/** Chrome 0.2.2 reports this as done. Nothing was: it isn't said as done, nor learned as a way of doing it. */
const CAME_TO_NOTHING = /^No open tab matches\b/i;
/** Spotify's results are looked for this often, this many times (~6 s), and a press confirmed as long again. */
const PLAY_POLL_MS = 300;
const PLAY_LOOKS = 20;
/** Controls read off Spotify when looking through the user's own things: a long library is a few hundred. */
const OWN_LIMIT = 800;
/** A command overtaken by the next while it worked: nothing more is done or said for it. */
const STALE = Object.freeze({ ok: false, text: '', stale: true });
const INPUT = new Set(['type', 'press', 'click', 'place']);
/** This checkout: an Electron run from it (or Jester.app built in it) is Jester itself, never put away with the rest. */
const CHECKOUT = resolvePath(dirname(fileURLToPath(import.meta.url)), '../../..');
/** Jester's own bundle id (Jester.app) and Finder's, whose desktop is what "clear my screen" leaves in front. */
const JESTER_BUNDLE = 'com.jester.desktop';
const FINDER_BUNDLE = 'com.apple.finder';
/** A moment for Finder to come forward before its windows are looked at. */
const FINDER_MS = 300;
const CLEARED = 'Cleared your screen: every window’s hidden';
/** Words about putting windows away, in what the conversation made of the user's (ownLead). */
const WINDOW_WORDS = /\b(?:minimi[sz]\w*|hid(?:e|es|ing)|clear(?:s|ed|ing)?|put(?:ting)? away|windows?)\b/i;
/**
 * Putting every window away, as a thing to do: "clear the screen", "after minimizing every open window", "hide all
 * open windows". Not a window only named ("open a new Finder window"), one said to be away already ("now that the
 * windows are minimized"), or one window of one app ("minimize the Spotify window").
 */
const CLEARING =
  /\b(?:minimi[sz](?:e|es|ed|ing)|hid(?:e|es|ing)|clear(?:s|ed|ing)?|put(?:ting)? away)\s+(?:off\s+)?(?:(?:all|every|each|the|my|of|open|opened|running|other|your|whole|these|those)\s+)*(?:windows?|apps?|applications?|programs?|everything|screen|desktop)\b/i;
/** How long the user's own words for the windows are theirs to do once: later calls of the same turn are the conversation's. */
const LEAD_MS = 5 * 60_000;
/** Times one app's windows are asked for again when the driver answered with only some done (minimizeOf). */
const MINIMIZE_ROUNDS = 4;
/** Words any sentence about clearing the screen may have, which say nothing of what was asked after it. */
const ABOUT_THE_SCREEN = new Set(['desktop', 'screen', 'visible', 'shows', 'showing', 'open', 'opened', 'apps', 'everything', 'every', 'all']);
const NO_PASSWORDS = 'I never type into password fields.';
/** Accessibility roles that are text fields themselves, whatever secure input says. */
const AX_TEXT_ROLES = new Set(['AXTextField', 'AXTextArea', 'AXComboBox', 'AXSearchField']);
/** Windows programs whose file names don't say the app's (squashed spoken name → squashed program name). */
const WIN_PROGRAMS = {
  powerpoint: 'powerpnt',
  word: 'winword',
  microsoftword: 'winword',
  visualstudiocode: 'code',
  vscode: 'code',
  fileexplorer: 'explorer',
  edge: 'msedge',
  microsoftedge: 'msedge',
  teams: 'msteams',
  microsoftteams: 'msteams',
  settings: 'systemsettings',
  calculator: 'calculatorapp',
  paint: 'mspaint',
  commandprompt: 'cmd',
  terminal: 'windowsterminal'
};
/** How far a placed window may be from the size asked before it's said to be as close as it allows. */
const SIZE_SLACK = 24;

/** Where a placed window ends up, in words. */
const PLACED = { left: 'left half', right: 'right half', top: 'top half', bottom: 'bottom half', 'top-left': 'top left corner', 'top-right': 'top right corner', 'bottom-left': 'bottom left corner', 'bottom-right': 'bottom right corner', full: 'full size', center: 'centered' };
/** The most windows arranged in one go. */
const ARRANGE_MOST = 8;
const SCREEN_NAMES = { laptop: 'laptop screen', monitor: 'monitor', other: 'other screen' };
const JESTER_SAID = { calibrate: 'Calibrating', settings: 'Opening Settings', sleep: 'Going to sleep', controls: 'Opening Controls' };

/**
 * Where a window goes in a display's usable area (Electron's workArea,
 * {x, y, width, height}): a half or a corner, all of it, or its own size in the middle.
 * @param {{w:number, h:number}|null} size  the window's, for the middle
 */
export function frameFor(where, area, size = null) {
  const { x, y, width: w, height: h } = area;
  if (isTile(where)) return tileFrames(area, [{ where }])[0];
  if (where === 'center') {
    const cw = Math.round(Math.min(size?.w || w * 0.7, w));
    const ch = Math.round(Math.min(size?.h || h * 0.7, h));
    return { x: Math.round(x + (w - cw) / 2), y: Math.round(y + (h - ch) / 2), w: cw, h: ch };
  }
  return { x, y, w, h };
}

const centre = (frame) => ({ x: frame.x + frame.w / 2, y: frame.y + frame.h / 2 });
const holds = (bounds, point) => point.x >= bounds.x && point.x < bounds.x + bounds.width && point.y >= bounds.y && point.y < bounds.y + bounds.height;

/** The display a window is on: the one its middle is in. */
export function displayAt(displays, frame) {
  return frame ? displays.find((display) => holds(display.bounds, centre(frame))) || null : null;
}

/** The display meant: the laptop's own, an external one (the current if it is one), the other one, or the current. */
export function pickDisplay(displays, which, current) {
  if (which === 'laptop') return displays.find((display) => display.internal) || null;
  if (which === 'monitor') return (current && !current.internal ? current : null) || displays.find((display) => !display.internal) || null;
  if (which === 'other') return displays.find((display) => display.id !== current?.id) || null;
  return current;
}

const squashed = (text) => String(text ?? '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');

/** Whether Spotify's screen is the search for `query`: its search box holds those words (an earlier search's page may still show). */
export function searchShown(screen, query) {
  const want = squashed(query);
  return !!want && (screen?.elements || []).some((element) => ['searchfield', 'textfield', 'combobox'].includes(element.role) && squashed(element.value) === want);
}

/**
 * Spotify's search results for `query`: the Play button of what was asked
 * for, by name, else the top result's. Its own play/pause control is just
 * "Play". Nothing until the page is this search's.
 */
export function topResultPlay(screen, query) {
  if (!searchShown(screen, query)) return null;
  const elements = screen?.elements || [];
  const plays = elements.filter((element) => element.role === 'button' && !element.disabled && /^play\s+\S/i.test(element.label || ''));
  const wanted = goalWords(query);
  const words = (element) => `${element.label} ${element.in || ''}`.toLowerCase();
  const named = wanted.length ? plays.find((element) => wanted.every((word) => hasWord(words(element), word))) : null;
  if (named) return named;
  const top = elements.find((element) => /^top result$/i.test(element.label || ''));
  return top ? plays.find((element) => element.id > top.id) || null : null;
}

/** Whether Spotify shows it playing: a Pause control, which (if something played before) names what was asked for. */
export function playingNow(screen, query, wasPlaying) {
  const pauses = (screen?.elements || []).filter((element) => element.role === 'button' && /^pause\b/i.test(element.label || ''));
  if (!pauses.length) return false;
  if (!wasPlaying) return true;
  const wanted = goalWords(query);
  return wanted.length > 0 && pauses.some((element) => wanted.every((word) => hasWord(`${element.label} ${element.in || ''}`.toLowerCase(), word)));
}

const sameName = (a, b) => String(a ?? '').replace(/\s+/g, ' ').trim().toLowerCase() === String(b ?? '').replace(/\s+/g, ' ').trim().toLowerCase();

/**
 * A playlist's (or album's) own page, opened from the library: its Play button, named for it ("Play Relax / upbeat"),
 * or Pause when it's what's playing. The page is told by its controls' place ("Relax / upbeat - playlist by krish");
 * `anyPage` takes the button without that, once the page has had time to be named.
 */
export function pageButton(screen, name, anyPage = false) {
  const elements = screen?.elements || [];
  const start = `${name} - `.toLowerCase().slice(0, 50);
  const shown = anyPage || elements.some((element) => String(element.in || '').toLowerCase().startsWith(start));
  if (!shown) return null;
  return elements.find((element) => element.role === 'button' && !element.disabled && (sameName(element.label, `Play ${name}`) || sameName(element.label, `Pause ${name}`))) || null;
}

/** Whether Spotify is playing it: its page's Pause, or a Pause with the player's shuffle naming it as what plays. */
export function ownPlaying(screen, name) {
  const buttons = (screen?.elements || []).filter((element) => element.role === 'button');
  if (buttons.some((element) => sameName(element.label, `Pause ${name}`))) return true;
  return buttons.some((element) => /^pause$/i.test(String(element.label || '').trim())) && buttons.some((element) => sameName(String(element.label || '').replace(/^(?:enable|disable)(?: smart)? shuffle for\s+/i, ''), name) && /shuffle for/i.test(element.label || ''));
}

/** Where each new thing is made: that app, then its New shortcut. Email is a mailto: link everywhere. */
const NEW_IN = {
  darwin: { note: 'Notes', message: 'Messages', reminder: 'Reminders', event: 'Calendar' },
  win32: { note: 'Notepad' }
};
const NEW_LABELS = { note: 'New note', email: 'New email', message: 'New message', reminder: 'New reminder', event: 'New event', document: 'New document' };

const SEARCHES = {
  web: { name: 'Google', url: (query) => `https://www.google.com/search?q=${encodeURIComponent(query)}` },
  youtube: { name: 'YouTube', url: (query) => `https://www.youtube.com/results?search_query=${encodeURIComponent(query)}` },
  spotify: { name: 'Spotify', url: (query) => `spotify:search:${encodeURIComponent(query)}` }
};

/** Runs a program; resolves with what it printed, rejects with its complaint. */
export function runFile(file, args, { timeout = 8000 } = {}) {
  return new Promise((resolve, reject) => {
    execFile(file, args, { timeout }, (error, stdout, stderr) => (error ? reject(new Error(String(stderr || error.message).trim())) : resolve(String(stdout))));
  });
}

/**
 * What to type for dictated text. A few words are usually for a search box,
 * where the recognizer's closing full stop doesn't belong.
 */
export function dictation(text) {
  const trimmed = String(text).trim();
  return trimmed.split(/\s+/).length <= 4 && /^[^.!?]*\.$/.test(trimmed) ? trimmed.slice(0, -1) : trimmed;
}

/**
 * @param {object} deps
 * @param {{call: Function}} deps.driver
 * @param {(action:string, options:object) => Promise<{ok:boolean, label:string, detail:string}>} deps.dispatch
 * @param {() => boolean} deps.canPost  false until macOS allows Accessibility
 * @param {() => string} [deps.whyNoInput]  what he says then, with where it's allowed (main.js inputRefusal)
 * @param {(op:string) => void} deps.onJester  calibrate, settings, sleep
 * @param {(file:string, args:string[]) => Promise<string>} [deps.run]  runs open, osascript, shortcuts
 * @param {(platform:string) => object[]} [deps.installed]
 * @param {string} [deps.platform]
 * @param {(...parts:any[]) => void} [deps.log]  dev.log: a part holding a password or card number is left out
 * @param {(ms:number) => Promise<void>} [deps.wait]
 * @param {object} [deps.assistant]  takes what the matcher can't do (phase 6), when a model is set up:
 *   ready(), run(goal, {note, pick}) → {ok, text, trace?}|null, replay(entry, goal) → {ok, text}|{ok:false, step, detail},
 *   running, cancel()
 * @param {ReturnType<import('./learned.js').createLearned>} [deps.learned]  what's been taught, learned, and taken to mean
 * @param {() => {id:number, bounds:object, workArea:object, internal:boolean, primary?:boolean}[]} [deps.displays]
 *   Electron's displays, in DIPs
 * @param {(frame:object) => object} [deps.toOsFrame]  a DIP frame in the driver's coordinates
 * @param {(frame:object) => object} [deps.toDipFrame]  the driver's frame in DIPs
 * @param {(task:Function) => Promise} [deps.quietly]  accessibility reads with Jester's overlays hidden
 * @param {{claims:(text:string) => Promise<boolean>, run:(text:string) => Promise<{ok:boolean, text:string}|null>}} [deps.browser]
 *   the linked Chrome extension (chrome-link.js): whether a command is the browser's, and doing it there; `linked`,
 *   when given: whether the extension is there at all, for a command that says outright it's the browser's
 * @param {{match:(text:string) => {steps:object[]}|null, mentions:(text:string) => boolean,
 *   resolve:(text:string) => Promise<{steps:object[]}|null>, runAll:(steps:object[]) => Promise<{ok:boolean, text:string}>,
 *   asksFirst:(steps:object[]) => boolean}} [deps.scripts]
 *   the user's own scripts (scripts.js): their words run them before anything else is tried, with no model; words no
 *   phrase fits but that name their things ("dim the lights to 20 and make them warm", a taught phrase's) are the
 *   talking model's to resolve before they'd go to the laptop
 * @param {ReturnType<import('./system-settings.js').createSystemSettings>} [deps.machine]  the computer's own settings
 *   (brightness, volume, dark mode, lock…), done directly; and before the screen's worked by hand, the screen saver
 *   put away and a locked screen said (clear)
 */
export function createVoiceRunner({
  driver,
  dispatch,
  canPost,
  whyNoInput = null,
  onJester,
  run = runFile,
  installed = installedApps,
  platform = process.platform,
  log: write = () => undefined,
  wait = pause,
  assistant = null,
  learned = null,
  displays = () => [],
  toOsFrame = (frame) => frame,
  toDipFrame = (frame) => frame,
  quietly = (task) => task(),
  browser = null,
  scripts = null,
  messages = null,
  machine = null,
  scrollPixels = () => plainScrollPixels(),
  now = () => Date.now(),
  selfPid = process.pid
}) {
  const mac = platform === 'darwin';
  const primary = mac ? 'cmd' : 'ctrl';
  /** What he says when asked to click, type or read the screen without Accessibility: what's missing, and where it's allowed. */
  const noInput = () => whyNoInput?.() || 'Allow Accessibility in my Settings first.';
  /** Words holding a password or card number (vault-memory.js secretIn) aren't kept anywhere, dev.log included. */
  const log = (...parts) => write(...parts.map((part) => (typeof part === 'string' && secretIn(part) ? `(words holding ${secretIn(part)}, left out)` : part)));
  /** `front`: the names of an app this step brought forward, for the next step to wait on. */
  const ok = (text, front) => ({ ok: true, text, ...(front ? { front } : {}) });
  const bad = (text) => ({ ok: false, text });
  let catalog = null;
  /** The last task the assistant or Chrome didn't get done: {text, said, where, at, resume}, for "keep going". */
  let failed = null;
  /** The last one that ended done, the same way, for "try again, it didn't work". */
  let didIt = null;
  let letGo = null;
  /**
   * Where each of the assistant's tasks stopped, by its outcome. Beside it, never in it: it holds what was sent and
   * to whom, and an outcome goes to the talking model, the log and the server.
   */
  const stoppedAt = new WeakMap();
  /** The last quick thing done (QUICK_ACTIONS, a scroll, the volume or brightness a notch), as a step: {step, at}, for "again". */
  let quick = null;
  /** The way the last scroll went, for "another page". */
  let lastWay = '';
  /** The user's words whose windows were last put away for a reworded command (ownLead): {said, at}, once a turn. */
  let led = null;
  let generation = 0;
  /** Notes how a task for the assistant or Chrome ended, and gives the outcome back. `where`: where it was told to be done. */
  const ended = (outcome, text, said, where = '', { hands = '', outside = false } = {}) => {
    // Another app's task, or Hermes's: the user's "keep going" is never about it.
    if (outcome && !outside) {
      const resume = stoppedAt.get(outcome);
      const task = { text, said: said || '', ...(where ? { where } : {}), at: now(), ...(resume ? { resume } : {}), ...(hands ? { hands } : {}) };
      // What was sent, and to whom, goes from memory once it can't be gone on with, asked for or not.
      clearTimeout(letGo);
      letGo = resume ? setTimeout(() => { failed = didIt = null; }, RESUME_MS + 1000) : null;
      letGo?.unref?.();
      failed = outcome.ok ? null : task;
      didIt = outcome.ok ? task : null;
    }
    return outcome;
  };
  const noteQuick = (step) => {
    quick = { step, at: now() };
    if (step.kind === 'scroll' && step.way) lastWay = step.way;
  };
  /** An ACTIONS id that's quick, done: kept for "again". `plan`: dispatch's, whose dy is the user's own scroll size. */
  const noteAction = (action, plan = null) => {
    if (!QUICK_ACTIONS.has(action)) return;
    if (action === 'SCROLL_UP' || action === 'SCROLL_DOWN') noteQuick({ kind: 'scroll', way: action === 'SCROLL_UP' ? 'up' : 'down', pixels: Math.abs(Number(plan?.dy)) || scrollPixels(), amount: '' });
    else noteQuick({ kind: 'action', action });
  };
  /**
   * Whether "again" means the quick thing: done a moment ago, with nothing said since (runSentence lets it go at
   * the next sentence) and no task at work. "Keep going" with a task to go on with is that task's (runSentence).
   */
  const quickFresh = () => !!quick && now() - quick.at < REPEAT_MS && !assistant?.running;
  /** A task that didn't get done, recent enough for "keep going" to go on with. */
  const failedFresh = () => !!failed && now() - failed.at < (failed.resume ? RESUME_MS : AGAIN_MS);
  /** The task "keep going" or "try again, it didn't work" means, or null: the one that failed, or one he said was done and wasn't. */
  const againOf = (text) => {
    if (!AGAIN.test(text)) return null;
    // Something else has been done since: "it didn't work" is about that, and the task is still meant only for a
    // while. Longer after, only words that go with a task are: "go on" may be about anything by then.
    const late = !!failed && now() - failed.at >= AGAIN_MS;
    if (failedFresh() && !(failed.passed && (late || DIDNT.test(text))) && !(late && !KEEP_AT_IT.test(text))) return failed;
    if (!DIDNT.test(text) || !didIt || now() - didIt.at >= AGAIN_MS) return null;
    return { ...didIt, resume: disputed(didIt.resume) };
  };
  /** The quick thing again; `scale` 0.5 for "a little more": half the scroll, or half the "by". */
  function repeated(scale) {
    const { step } = quick;
    const amount = scale < 1 ? 'a little more' : 'again';
    if (step.kind === 'scroll') {
      if (step.pixels) return { ...step, pixels: Math.max(LEAST_SCROLL, Math.round(step.pixels * scale)), amount };
      return { ...step, ...(step.pages ? { pages: step.pages * scale } : { size: (step.size || 1) * scale }), amount };
    }
    if (step.kind === 'setting' && step.by && scale < 1) return { ...step, by: Math.max(1, Math.round(step.by * scale)) };
    return step;
  }
  /** A step the assistant ended a task on, if it's a quick one: its page scroll or media key. */
  function noteTaskStep(action) {
    if (action?.action === 'scroll' && action.to !== 'end' && ['up', 'down', 'left', 'right'].includes(action.direction)) {
      const upDown = action.direction === 'up' || action.direction === 'down';
      noteQuick({ kind: 'scroll', way: action.direction, ...(upDown ? { pages: 1 } : { size: 1 }), amount: '' });
    } else if (action?.action === 'media' && MEDIA_ACTIONS[action.key]) noteQuick({ kind: 'action', action: MEDIA_ACTIONS[action.key] });
  }
  /**
   * A page, measured and aimed: most of the front window's height, and the wheel over that window. A page key went
   * to the window in front, wherever the pointer was; the wheel goes to what's under the pointer, so with the
   * pointer off it (another window, the other screen) it's sent to the window's middle. With no window to read,
   * the screen's height, at the pointer.
   * @returns {Promise<{tall:number, at:{x:number,y:number}|null}>}
   */
  async function pageAim() {
    const reply = await driver.call('frontmost').catch(() => null);
    const bounds = reply?.window?.bounds;
    const tall = Number(bounds?.h);
    if (tall > 100) {
      const { x, y, w } = { x: Number(bounds.x), y: Number(bounds.y), w: Number(bounds.w) };
      if (![x, y, w].every(Number.isFinite) || w <= 0) return { tall, at: null };
      const pointer = await driver.call('cursor').catch(() => null);
      const over = Number.isFinite(pointer?.x) && Number.isFinite(pointer?.y) && pointer.x >= x && pointer.x < x + w && pointer.y >= y && pointer.y < y + tall;
      return { tall, at: over ? null : { x: Math.round(x + w / 2), y: Math.round(y + tall / 2) } };
    }
    const all = displays();
    const shown = all.find((display) => display.primary) || all[0];
    return { tall: shown?.workArea?.height || shown?.bounds?.height || 800, at: null };
  }
  /** The app in front, by name; '' when the driver can't say. */
  async function frontName() {
    const reply = await driver.call('frontmost').catch(() => null);
    return String(reply?.active?.name || reply?.app?.name || '');
  }

  const needsInput = (command) =>
    INPUT.has(command.kind) ||
    // The window in front is a key (⌘M); minimized, not hidden, needs Accessibility on a Mac; Windows' Win+D is a key.
    (command.kind === 'minimize' && (command.all ? !mac || command.how !== 'hide' : command.app ? mac && command.how !== 'hide' : true)) ||
    (command.kind === 'new' && command.item !== 'email') ||
    (!mac && ['volume', 'open'].includes(command.kind)) ||
    (!mac && command.kind === 'setting' && ['volume', 'mute'].includes(command.setting));
  const key = (name, ...modifiers) => driver.call('key', { key: name, modifiers });
  /** Opens a link with whatever handles it: the browser, Spotify, the mail app. */
  const openUrl = (url) => (mac ? run('open', [url]) : run('rundll32.exe', ['url.dll,FileProtocolHandler', url]));

  async function shortcutNames() {
    const listed = await run('shortcuts', ['list']).catch(() => '');
    return listed.split('\n').map((line) => line.trim()).filter(Boolean);
  }

  /**
   * Whether an app going by one of `names` reaches the front. On Windows an
   * app goes by its program file's name, which may not say the app's
   * (PowerPoint is POWERPNT): a few are known, and a window whose title has
   * the name in whole words ("Document1 - Word") counts too — never a name
   * merely inside another ("word" in 1Password).
   *
   * On a Mac an app is known by its file's name until it runs, and then by the name it runs under as well, which
   * needn't be the same: iTerm.app runs as "iTerm2". So the names it goes by are read again while it's waited for.
   * Until 2026-12-11 they weren't, and "open iTerm", with iTerm closed, opened it, watched it come forward, and
   * said "iTerm didn't come to the front". `cold`: it wasn't running, and is given longer to start.
   *
   * On a Mac `open -a` asks for the front, and on 2026-12-15 Spotify, running, never got it: seven times "Spotify
   * didn't come to the front", each after 5.4 s, and the task went to Spotify's website instead. So a running app
   * that isn't in front a moment later is brought by the driver (mac.rs activate_app, the window server's own call),
   * and what was in front when it still isn't is logged. `pid`: the process it runs as, when it was running already.
   */
  /** The process of the app that last didn't come forward, for whyBehind. */
  let stuckAs = null;
  async function cameToFront(names, { cold = false, pid = null } = {}) {
    // What waits here goes on to work the app: it shows from now (the border round the screen: glow.js), not from the
    // first press in it, which an app that's slow to open puts off for seconds.
    driver.begins?.();
    const wanted = new Set(names.map((name) => squashed(name)).filter(Boolean));
    const programs = new Set([...wanted, ...[...wanted].map((word) => WIN_PROGRAMS[word]).filter(Boolean)]);
    const spoken = names.map((name) => String(name).toLowerCase().trim()).filter(Boolean);
    const fits = (front) =>
      programs.has(squashed(front?.app?.name)) ||
      (!mac && spoken.some((name) => name.length >= 3 && name.split(/\s+/).every((word) => hasWord(String(front?.window?.title || '').toLowerCase(), word))));
    let runningAs = pid;
    /** Every name the app goes by now that it runs (apps.js appCatalog: its file's, and the one it runs under), and its process. */
    const learn = async () => {
      for (const entry of await readCatalog()) {
        if (!entry.running || !entry.names.some((name) => wanted.has(squashed(name)))) continue;
        for (const name of entry.names) programs.add(squashed(name));
        runningAs ??= entry.pid ?? null;
      }
    };
    const most = cold ? COLD_TRIES : FRONT_TRIES;
    let front = null;
    for (let tried = 0; tried < most; tried++) {
      front = await driver.call('frontmost').catch(() => null);
      if (fits(front)) return true;
      if (mac && tried % 3 === 0) {
        await learn().catch(() => undefined);
        if (fits(front)) return true;
      }
      if (mac && runningAs && NUDGE_AT.includes(tried)) {
        const nudged = await driver.call('activateApp', { pid: runningAs }).then(
          () => '',
          (err) => ` (${err?.message || 'it failed'})`
        );
        log(`open: ${names[0]} not in front yet, so the driver brought it${nudged}`);
      }
      await wait(FRONT_POLL_MS);
    }
    if (mac) log(`open: ${names[0]} didn’t come to the front; in front: ${frontLine(front)}`);
    stuckAs = runningAs;
    return false;
  }

  /**
   * Why an app that didn't come forward (cameToFront) is still behind, as the end of a sentence, or '': what its
   * windows are (the driver's `windows`), so a planner can take its window out of the Dock or the app in the way out of
   * full screen, and not open it five times over (2026-12-15).
   */
  async function whyBehind() {
    if (!mac || !stuckAs) return '';
    const reply = await driver.call('windows').catch(() => null);
    if (!Array.isArray(reply?.windows)) return '';
    const its = reply.windows.filter((window) => window.pid === stuckAs);
    const all = (state) => its.length > 0 && its.every((window) => window.state === state);
    const why = [];
    if (reply.unanswered?.includes(stuckAs)) why.push('it isn’t answering');
    // Left out for want of time isn't none, and one that has quit meanwhile isn't running.
    else if (!its.length) {
      const running = reply.partial ? null : await driver.call('apps').then((said) => said?.apps, () => null);
      if (Array.isArray(running)) why.push(running.some((app) => app.pid === stuckAs) ? 'it’s running with no window open' : 'it quit');
    }
    else if (all('minimized')) why.push(its.length > 1 ? 'its windows are minimized' : 'its window is minimized');
    else if (all('hidden')) why.push('it’s hidden');
    else if (all('elsewhere')) why.push(its.some((window) => window.fullscreen) ? 'its window is in full screen on another desktop' : 'its window is on another desktop');
    const over = reply.windows.find((window) => window.state === 'front' && window.fullscreen && window.pid !== stuckAs);
    if (over?.app) why.push(`${over.app} is in full screen in front`);
    if (why.length) log('open: still behind:', why.join('; '));
    return why.length ? `: ${why.join(', and ')}` : '';
  }

  /**
   * Whether the keyboard focus may take dictated words: refused, why. A
   * password field never; and what can't be read is no yes (a timeout is
   * asked again once). macOS's secure input on, with the focus on something
   * that isn't plainly a text field, counts as a password field: a web page's
   * that isn't read yet looks like that.
   */
  async function focusMayTake() {
    for (let tries = 0; tries < 2; tries++) {
      try {
        const focused = await quietly(() => driver.call('focused'));
        const secure = focused?.element?.secure === true || (focused?.secureInput === true && !AX_TEXT_ROLES.has(focused?.element?.role));
        return secure ? bad(NO_PASSWORDS) : null;
      } catch (err) {
        if (/nothing has the keyboard focus/.test(err?.message)) return null;
        if (err?.code !== 'timeout') break;
      }
    }
    return bad('I couldn’t tell what has the keyboard focus, so nothing was typed.');
  }

  /**
   * Spotify, showing its search for `query`: the result's Play pressed through
   * accessibility, and its playing confirmed. Null when the result can't be
   * found or pressed (nothing was pressed: the assistant may try). Pressed but
   * not seen playing is said plainly, never pressed again — a second press
   * would pause it.
   */
  async function playOnSpotify(query) {
    if (!(await cameToFront(['Spotify']))) return null;
    const pid = (await driver.call('frontmost').catch(() => null))?.app?.pid;
    if (!pid) return null;
    const read = () => quietly(() => driver.call('snapshot', { pid, limit: 300 })).catch(() => null);
    let screen = null;
    let button = null;
    for (let look = 0; look < PLAY_LOOKS && !button; look++) {
      if (look) await wait(PLAY_POLL_MS);
      screen = await read();
      button = screen && topResultPlay(screen, query);
    }
    if (!button) return null;
    const wasPlaying = playingNow(screen, '', false);
    try {
      await quietly(() => driver.call('act', { snapshot: screen.snapshot, element: button.id, action: 'press' }));
    } catch (err) {
      log('spotify play:', err.message);
      return null;
    }
    const name = button.label.replace(/^play\s+/i, '');
    for (let look = 0; look < PLAY_LOOKS / 2; look++) {
      await wait(PLAY_POLL_MS);
      if (playingNow(await read(), query, wasPlaying)) return ok(`Playing ${name} on Spotify`);
    }
    return ok(`Pressed Play on “${name}” in Spotify, but couldn’t see it start`);
  }

  /**
   * "Play my …" on Spotify (own-things.js): theirs, from their own library, never the search's best guess. Their
   * kept answer for it settles which; else the one that fits well and clearly, played with no question. Else, with
   * their own lists by that name from Spotify's search added, a short question: the closest of theirs, or a search.
   * Their answer is kept (`chose`), unless it was to search. Null when their library couldn't be read at all, with
   * nothing pressed: the assistant may look.
   * @param {{phrase:string, named:string, words:string[], kind:string}} own  ownedPhrase's
   * @param {object[]} apps
   * @param {string[]} ways  ways.js lines, as the task came with them
   */
  async function playOwnOnSpotify(own, apps, ways, gone = () => false) {
    const opened = await perform({ kind: 'open', app: 'Spotify', heard: 'spotify' }, apps);
    if (!opened.ok) return opened;
    if (!(await cameToFront(opened.front || ['Spotify'], opened))) return bad(`Spotify didn’t come to the front${await whyBehind()}, so I stopped.`);
    if (gone()) return STALE;
    const pid = (await driver.call('frontmost').catch(() => null))?.app?.pid;
    if (!pid) return null;
    const read = () => quietly(() => driver.call('snapshot', { pid, limit: OWN_LIMIT })).catch(() => null);
    let rows = [];
    for (let look = 0; look < PLAY_LOOKS && !rows.length && !gone(); look++) {
      if (look) await wait(PLAY_POLL_MS);
      rows = libraryRows(await read());
    }
    if (gone()) return STALE;
    if (!rows.length) {
      log('spotify, theirs: no library to read');
      return null;
    }
    const owner = libraryOwner(rows);
    const kept = keptFor(ways, own);
    const items = rows.map((row) => ({ ...row, from: 'library' }));
    let decided = decideOwn(rankOwn(items, own, { kept, owner }));
    // A long library shows only some of itself: their own lists with those words, as Spotify's search finds them.
    // Not for a name with no playlist or album said, which may be a song's ("play my way").
    if (!decided.play && own.kind && own.words.length && owner) {
      for (const row of await ownFromSearch(own, owner, read, gone)) if (!items.some((item) => item.name === row.name && item.by === row.by)) items.push(row);
      if (gone()) return STALE;
      decided = decideOwn(rankOwn(items, own, { kept, owner }));
    }
    log('spotify, theirs:', rows.length, 'in the library,', kept ? 'a kept answer,' : '', decided.play ? 'one fits' : own.kind ? `asking (${decided.closest.length} close)` : 'none, so a song by that name');
    if (decided.play) return playOwn(decided.play, pid, read, gone);
    // "Play My Way", "play my girl": a song's own name, with no playlist or album said and no list of theirs by that
    // whole name, is searched and played as any song is, by all its words, not asked about.
    if (!own.kind) return searchSpotify(own.heard || `my ${own.named}`, gone);
    const { question, options } = ownQuestion(own, decided);
    if (!assistant?.inquire) return bad(`${question}?`);
    const answer = readAnswer(await assistant.inquire({ question, options }), options);
    // Asked of a command since overtaken: whatever was answered is for nothing now.
    if (gone()) return STALE;
    if (answer.none) return ok('Left it: nothing played');
    if (answer.choice === SEARCH_CHOICE) return searchSpotify(searchWords(own), gone);
    // One of those offered, or one of theirs named in their own words ("the gym one"); else what they named is searched.
    const theirs = answer.words ? ownedPhrase(`my ${answer.words}`) : null;
    const picked = decided.closest.find((item) => item.name === answer.choice) || (theirs && decideOwn(rankOwn(items, { ...theirs, kind: theirs.kind || own.kind }, { owner })).play);
    if (!picked) return answer.words ? searchSpotify(answer.words, gone) : ok('Left it: nothing played');
    const played = await playOwn(picked, pid, read, gone);
    if (played.stale) return played;
    return { ...played, chose: [{ about: own.phrase, choice: !owner || picked.by === owner || picked.madeFor ? `${picked.name} (yours)` : picked.name }] };
  }

  /** Their own lists that Spotify's search finds for what they said: by them, with a Play button of their own. */
  async function ownFromSearch(own, owner, read, gone) {
    const query = searchWords(own);
    await openUrl(SEARCHES.spotify.url(query));
    for (let look = 0; look < PLAY_LOOKS && !gone(); look++) {
      await wait(PLAY_POLL_MS);
      const screen = await read();
      if (!searchShown(screen, query)) continue;
      const found = searchRows(screen);
      if (found.length) return found.filter((row) => row.by === owner).map((row) => ({ ...row, from: 'search' }));
    }
    return [];
  }

  /**
   * A search, when they chose it (or a song's name): its top result played, as for any song (playOnSpotify), else
   * left to pick, for what was searched (`pickGoal`): not "my …", which would have it looked for among theirs again.
   */
  async function searchSpotify(query, gone = () => false) {
    await openUrl(SEARCHES.spotify.url(query));
    if (gone()) return STALE;
    return (await playOnSpotify(query)) || { ...ok(`Searching Spotify for “${query}”: pick one to play`), pick: true, pickGoal: `Play ${query} on Spotify` };
  }

  /**
   * One of their own, played: a library row opens its page, whose own Play button is pressed (measured 2026-12-15:
   * "Relax / upbeat Playlist • krish" opens a page with "Play Relax / upbeat"); a search's row has its Play button.
   * Read afresh first, since a question may have come between, and Spotify brought back to the front, where alone
   * it can be read.
   */
  async function playOwn(item, pid, read, gone = () => false) {
    if (mac) await driver.call('activateApp', { pid }).catch(() => undefined);
    const same = (row) => row.name === item.name && row.by === item.by;
    const press = (screen, id) => quietly(() => driver.call('act', { snapshot: screen.snapshot, element: id, action: 'press' }));
    let screen = null;
    let row = null;
    for (let look = 0; look < PLAY_LOOKS && !row; look++) {
      if (look) await wait(PLAY_POLL_MS);
      screen = await read();
      row = (item.from === 'search' ? searchRows(screen) : libraryRows(screen)).find(same) || null;
    }
    if (gone()) return STALE;
    if (!row) return bad(`I couldn’t find ${item.name} in Spotify just then, so nothing was played.`);
    let play = row;
    try {
      if (item.from !== 'search') {
        await press(screen, row.id);
        play = null;
        for (let look = 0; look < PLAY_LOOKS && !play; look++) {
          await wait(PLAY_POLL_MS);
          screen = await read();
          play = pageButton(screen, item.name, look >= 3);
        }
        if (!play) return bad(`I opened ${item.name} in Spotify, but couldn’t find its Play button.`);
        if (/^pause\b/i.test(play.label)) return ok(`${item.name} is playing on Spotify`);
      }
      // Overtaken (a "pause" said while it looked): nothing is started after it.
      if (gone()) return STALE;
      await press(screen, play.id);
    } catch (err) {
      log('spotify, theirs:', err.message);
      return bad(`Spotify didn’t take the press, so ${item.name} wasn’t played.`);
    }
    for (let look = 0; look < PLAY_LOOKS / 2; look++) {
      await wait(PLAY_POLL_MS);
      if (ownPlaying(await read(), item.name)) return ok(`Playing ${item.name} on Spotify`);
    }
    return ok(`Pressed Play on “${item.name}” in Spotify, but couldn’t see it start`);
  }

  /**
   * Which app a placement is for. One named is brought forward (opened if it
   * isn't running): moving a window is work the user sees, and what's said
   * next ("…and type hello") is for it.
   */
  async function placeTarget({ app = null, pid = null, name = null, heard = null }, apps) {
    if (pid) return { pid, name };
    let names = null;
    if (app) {
      const matched = findApp(apps, app) || findApp(apps, matchApp(app, apps.flatMap((entry) => entry.names)));
      const opened = await perform({ kind: 'open', app: matched?.names[0] || app, heard: heard || String(app).toLowerCase() }, apps);
      if (!opened.ok || !(await cameToFront(opened.front, opened))) return { problem: `${matched?.names[0] || app} didn’t ${matched?.running ? 'come forward' : 'open'}, so nothing was moved.` };
      if (!matched?.running) await wait(SETTLE_MS);
      names = opened.front;
    }
    const front = (await driver.call('frontmost').catch(() => null))?.app;
    return front?.pid ? { pid: front.pid, name: front.name, names } : { problem: 'There’s no window to move.' };
  }

  /**
   * A window moved: onto the screen meant, into the place meant, and checked
   * — where it landed, never where it was asked to go (a window in its own
   * full-screen space, or one that refuses, stays put), and that it can be
   * seen there. `window`: words from the title of the one meant, of an app
   * with several (VS Code has a window per folder).
   */
  async function placeWindow(request, apps) {
    const { outcome, hidden = [] } = await placeOne(request, apps);
    // Told as done only when it's there to be seen.
    return hidden.length ? bad(`${outcome.text}, but ${behindLine(hidden)}.`) : outcome;
  }

  /**
   * The windows put in halves and corners, each where it was left: {pid, which, where, display, name, asked, frame, minW,
   * minH}, the last one put there last. The next one is fitted beside them, and they beside it (tiles.js), for as long as
   * they're still there to be seen.
   */
  let tiled = [];
  let tiles = 0;
  /**
   * Where the windows are, as a task is told of it (agent/window-checks.js): `own`, the one just put somewhere, in a half
   * or a corner or not, and where it was before (`was`); and `together`, those it was fitted beside.
   */
  const tilesNow = (own, was, together = []) => [...(tiled.includes(own) ? [] : [own]), ...tiled].map((tile) => ({ id: tile.id, pid: tile.pid, name: tile.name, display: tile.display, frame: { ...tile.frame }, own: tile === own, ...(tile === own ? { was } : together.includes(tile) ? { beside: true } : {}) }));

  /**
   * Those on this display the next window goes beside: not one in its place, nor one moved, put away, hidden or gone
   * since. Found by where it is, never by its title, which changes with the file or the tab it's showing. `before`: the
   * next one is still to move. Then ones out of sight count too, as it may be what hides them, or they may be on the
   * desktop it's about to leave full screen for. Once it's there, one that something else hides (Chrome, made full size
   * since) has nothing to do with it, unless it's one of the same arrangement (`among`), which is brought forward after.
   */
  async function besides(display, where, itself, { before = false, among = null } = {}) {
    const near = tiled.filter((tile) => tile.display === display.id && !sharePlace(tile.where, where) && !(tile.pid === itself.pid && sameFrame(tile.frame, itself.frame)));
    if (!near.length) return near;
    const there = [];
    const list = await openNow();
    for (const tile of near) {
      const its = list.filter((one) => one.pid === tile.pid);
      if (its.length) {
        const same = its.find((one) => isTheOne(one, tile));
        if (!same || same.fullscreen || ['hidden', 'minimized', 'fullscreen', ...(before ? [] : ['elsewhere'])].includes(same.state)) continue;
        if (!before && !among?.has(tile) && hiddenBy(list, tile, (one) => one.pid === itself.pid)) continue;
        // Moved by the title it has now, when there's another of the app's it could be taken for.
        if (same.title && (tile.which.title || its.length > 1)) tile.which = { title: same.title };
        there.push(tile);
        continue;
      }
      // Not listed (Windows has no such list; an app busy just then): the one meant is asked for as it was placed.
      const seen = await quietly(() => driver.call('window', { pid: tile.pid, ...tile.which })).catch(() => null);
      if (seen?.frame && !seen.minimized && !seen.fullscreen && sameFrame(toDipFrame(seen.frame), tile.frame)) there.push(tile);
    }
    return there;
  }

  /** Every window there is, front to back, with where each is: none where they can't be listed (Windows). */
  const openNow = async () => {
    const reply = await driver.call('windows').catch(() => null);
    return Array.isArray(reply?.windows) ? reply.windows : [];
  };
  const isTheOne = (one, tile) => one.pid === tile.pid && !!one.frame && sameFrame(toDipFrame(one.frame), tile.frame);

  /** Whether other windows lie over most of a tile, but for those `but` leaves out, and Jester's own. */
  function hiddenBy(list, tile, but) {
    const at = list.findIndex((one) => isTheOne(one, tile));
    const over = list.slice(0, Math.max(at, 0)).filter((one) => one.frame && ['front', 'visible', 'covered', 'fullscreen'].includes(one.state) && !isJester({ pid: one.pid, name: one.app }) && !but(one));
    return over.length > 0 && mostlyBehind(tile.frame, over.map((one) => toDipFrame(one.frame)));
  }

  /**
   * The ones put together, all to be seen: an app that comes forward brings all its windows, and a big one of those lay
   * over the window meant, or the one beside it. Each that's hidden is brought in front, then its app with it.
   * @returns {Promise<object[]>}  those something still hides
   */
  async function inSight(together) {
    for (let round = 0; ; round++) {
      const list = await openNow();
      const behind = together.filter((tile) => hiddenBy(list, tile, (one) => together.some((other) => isTheOne(one, other))));
      if (!behind.length || round === 2) return behind;
      for (const tile of behind) {
        if (round) await driver.call('activateApp', { pid: tile.pid }).catch(() => undefined);
        await quietly(() => driver.call('placeWindow', { pid: tile.pid, ...toOsFrame(tile.frame), maximize: false, fullscreen: false, raise: true, ...tile.which })).catch((err) => log('windows: one behind wouldn’t come forward:', err.message));
      }
    }
  }

  /** Where a tile came to rest, and so how small it will go: bigger than it was asked to be is as small as it goes. */
  function rested(tile, landed) {
    tile.frame = landed;
    if (landed.w > tile.asked.w + SNUG) tile.minW = landed.w;
    if (landed.h > tile.asked.h + SNUG) tile.minH = landed.h;
  }

  /**
   * The halves and corners of a display made to meet, none over another: a window that wouldn't go as small as its
   * place takes what it needs, and those beside it what's left. A neighbour that won't move is left out of it.
   */
  async function fitted(display, tiles) {
    let left = tiles;
    // Making room can find another that goes no smaller; twice round settles every halves and corners there is.
    for (let round = 0; round < 3; round++) {
      const frames = tileFrames(display.workArea, left);
      const off = left.filter((tile, i) => !sameFrame(tile.asked, frames[i]) && !sameFrame(tile.frame, frames[i]));
      // There already, being as small as it goes: that's its place now.
      left.forEach((tile, i) => { if (!off.includes(tile)) tile.asked = frames[i]; });
      if (!off.length) break;
      for (const [i, tile] of [...left].entries()) {
        if (!off.includes(tile)) continue;
        tile.asked = frames[i];
        const placed = await quietly(() => driver.call('placeWindow', { pid: tile.pid, ...toOsFrame(frames[i]), maximize: false, fullscreen: false, ...tile.which })).catch((err) => (log('windows: a neighbour wouldn’t move:', err.message), null));
        const landed = placed?.frame && toDipFrame(placed.frame);
        if (landed) rested(tile, landed);
        else left = left.filter((one) => one !== tile);
      }
    }
    return left;
  }

  const behindLine = (names) => `${names.join(' and ')} ${names.length > 1 ? 'are' : 'is'} still behind another window`;

  /**
   * placeWindow, with the tile it became, for several arranged together (arrange): {outcome, tile?, area?, hidden?}.
   * hidden: the names of any of those put together that something still lies over
   */
  async function placeOne(request, apps) {
    const target = await placeTarget(request, apps);
    if (target.problem) return { outcome: bad(target.problem) };
    const title = String(request.window || '').trim();
    const which = title ? { title } : {};
    const label = `${target.name || 'The window'}${title ? ` (“${title}”)` : ''}`;
    let shown;
    try {
      shown = await quietly(() => driver.call('window', { pid: target.pid, ...which }));
    } catch (err) {
      return { outcome: bad(`Couldn’t find ${label}’s window: ${err.message}`) };
    }
    const all = displays();
    if (!all.length) return { outcome: bad('There’s no screen to put it on.') };
    const frame = toDipFrame(shown.frame);
    const current = displayAt(all, frame) || all.find((display) => display.primary) || all[0];
    // One of several put side by side goes where the first of them did, whichever screen it was on itself.
    const shared = request.display ?? (request.beside && (request.screen || 'current') === 'current' ? tiled.at(-1)?.display : null);
    const display = all.find(({ id }) => id === shared) || pickDisplay(all, request.screen || 'current', current);
    if (!display) return { outcome: bad(request.screen === 'laptop' ? 'There’s no laptop screen here.' : 'There’s no other screen connected.') };
    const where = request.where || 'center';
    // A minimized window's size may be its icon's: the middle gets a sensible size instead.
    let beside = isTile(where) ? await besides(display, where, { pid: target.pid, frame }, { before: true }) : [];
    const want = isTile(where) ? tileFrames(display.workArea, [...beside, { where }]).at(-1) : frameFor(where, display.workArea, shown.minimized ? null : frame);
    let placed;
    try {
      placed = await quietly(() => driver.call('placeWindow', { pid: target.pid, ...toOsFrame(want), maximize: where === 'full', fullscreen: where === 'fullscreen', ...(title ? { raise: true } : {}), ...which }));
    } catch (err) {
      return { outcome: bad(`Couldn’t move ${label}: ${err.message}`) };
    }
    const named = SCREEN_NAMES[request.screen];
    const said = `${label}: ${where === 'fullscreen' ? (mac ? 'full screen' : 'maximized') : PLACED[where]}${named ? ` on the ${named}` : ''}`;
    // The next step waits for this app in front.
    const done = (text, more = {}) => ({ outcome: { ...ok(text, target.names || undefined), ...more } });
    if (placed.events) return done(`${said} (dry run)`);
    const landed = toDipFrame(placed.frame);
    if (!landed || !holds(display.bounds, centre(landed))) return { outcome: bad(`${label} didn’t move there: it may be full screen in a space of its own.`) };
    if (where === 'fullscreen' && !(mac ? placed.fullscreen : placed.maximized)) return { outcome: bad(`${label} moved, but couldn’t go full screen.`) };
    // Moved onto a screen that's showing another app in full screen, a window goes onto that screen's desktop, out
    // of sight; the driver raises it, which brings that desktop into view (2026-12-07). Still out of sight, it isn't
    // called done.
    if (placed.shown === false) return { outcome: bad(`${label} went to the ${named || 'screen'}, but it’s out of sight there: that screen is showing another app in full screen. Move that app off it, or take it out of full screen, first.`) };
    // Brought into view that way, the desktop it's on may have put another app in front: its own is brought forward.
    if (placed.raised && mac) await perform({ kind: 'open', app: target.names?.[0] || target.name, heard: String(target.name || '').toLowerCase() }, apps).catch(() => undefined);
    // Moved, it's no longer where it was put before; nor is anything in the place it has taken.
    tiled = tiled.filter((tile) => !(tile.pid === target.pid && sameFrame(tile.frame, frame)) && (tile.display !== display.id || !(isTile(where) && sharePlace(tile.where, where))));
    if (isTile(where)) {
      const tile = { id: (tiles += 1), pid: target.pid, which, where, display: display.id, name: target.name || 'The window', asked: want };
      rested(tile, landed);
      // Looked at again, now it's come down from full screen or across from another desktop: who's really beside it.
      if (beside.length) beside = (await besides(display, where, { pid: target.pid, frame }, { among: request.among })).filter((one) => beside.includes(one));
      const together = await fitted(display, [...beside, tile]);
      tiled = [...tiled.filter((one) => one !== tile && !together.includes(one)), ...together];
      tile.over = together.some((one) => one !== tile && overlaps(one.frame, tile.frame));
      const ideal = frameFor(where, display.workArea);
      // As small as it will go is said so, not called a half; so is a place its neighbours leave less of.
      const big = tile.minW > ideal.w + SNUG || tile.minH > ideal.h + SNUG || Math.abs(tile.frame.w - tile.asked.w) > SIZE_SLACK || Math.abs(tile.frame.h - tile.asked.h) > SIZE_SLACK;
      const less = !sameFrame(tile.asked, ideal);
      // Several arranged at once are looked at when the last of them is there (arrange).
      const hidden = request.among ? [] : (await inSight(together)).map(({ name }) => name);
      const note = tightLine(together.map((one) => ({ ...one, area: display.workArea, over: together.some((other) => other !== one && overlaps(other.frame, one.frame)) })));
      return { ...done(`${said}${big ? ', as near as its size allows' : less ? ', edge to edge with what’s beside it' : ''}`, { ...(note ? { note } : {}), tiles: tilesNow(tile, frame, together) }), tile, area: display.workArea, hidden };
    }
    // A window with a fixed or least size keeps it: said so, not called its place.
    const sized = where === 'fullscreen' || (where === 'full' && !mac && placed.maximized) || (Math.abs(landed.w - want.w) <= SIZE_SLACK && Math.abs(landed.h - want.h) <= SIZE_SLACK);
    return done(sized ? said : `${said}, as near as its size allows`, { tiles: tilesNow({ id: (tiles += 1), pid: target.pid, name: target.name || 'The window', display: display.id, frame: landed }, frame) });
  }

  /**
   * Several windows put where they're meant, together: the halves or the corners of a screen, meeting with none over
   * another (tiles.js). Told by his model's own tool (mcp/tools.js arrange_windows), so nothing is planned and no
   * screen is read: where each one landed is what says it's done.
   * @param {{windows?:{app:string, window?:string, where:string, screen?:string}[]}} request  with none, what's open is told
   * @returns {Promise<{ok:boolean, text:string, open?:boolean}>}  open: `text` is what's open, titles and all
   */
  async function arrange({ windows = [] } = {}) {
    if (!canPost()) return bad(noInput());
    const shut = machine ? await machine.clear().catch(() => '') : '';
    if (shut) return bad(shut);
    const asked = (Array.isArray(windows) ? windows : []).slice(0, ARRANGE_MOST).map((one) => ({ app: String(one?.app ?? '').trim(), window: String(one?.window ?? '').trim(), where: String(one?.where ?? ''), screen: one?.screen || 'current' }));
    if (!asked.length) return openWindows();
    const wrong = asked.find((one) => !one.app || !PLACES.includes(one.where));
    if (wrong) return bad(wrong.app ? `“${wrong.where.slice(0, 40)}” isn’t a place for a window: ${PLACES.join(', ')}.` : 'Which app’s window wasn’t said.');
    const clash = asked.findIndex((one, i) => isTile(one.where) && asked.slice(0, i).some((other) => isTile(other.where) && other.screen === one.screen && sharePlace(other.where, one.where)));
    if (clash > 0) return bad('Two of those would be in the same part of the screen, so nothing was moved.');
    const twice = asked.find((one, i) => !one.window && asked.some((other, at) => at !== i && other.app.toLowerCase() === one.app.toLowerCase()));
    if (twice) return bad(`${twice.app} is there twice, with nothing to tell its windows apart: give words from each one’s title in “window”.`);
    const apps = await readCatalog();
    const done = [];
    const missed = [];
    /** The display each screen meant came to, for the rest that go beside it: on two screens, side by side is on one of them. */
    const shared = new Map();
    /** The ones in halves and corners so far. */
    const among = new Set();
    for (const one of asked) {
      const { outcome, tile, area } = await placeOne({ among, ...(isTile(one.where) && shared.has(one.screen) ? { display: shared.get(one.screen) } : {}), app: one.app, heard: one.app.toLowerCase(), where: one.where, screen: one.screen, ...(one.window ? { window: one.window } : {}) }, apps);
      if (tile) among.add(tile);
      if (tile && !shared.has(one.screen)) shared.set(one.screen, tile.display);
      if (outcome.ok) done.push({ name: one.app, where: one.where, tile, area });
      else missed.push(outcome.text);
    }
    // Where each is now: a later one may have moved the line an earlier one meets.
    const placed = done.map(({ name, where, tile, area }) => ({ name, where, ...(tile ? { frame: tile.frame, asked: tile.asked, minW: tile.minW, minH: tile.minH, area, display: tile.display } : {}) }));
    for (const one of placed) one.over = !!one.frame && placed.some((other) => other !== one && other.frame && other.display === one.display && overlaps(other.frame, one.frame));
    log('windows:', placed.map(({ where, frame }) => (frame ? `${where} ${Math.round(frame.x)},${Math.round(frame.y)} ${Math.round(frame.w)}×${Math.round(frame.h)}${placed.some((one) => one.over) ? ' (over)' : ''}` : where)).join(' · ') || 'none moved', missed.length ? `· ${missed.length} not moved` : '');
    const hidden = [];
    for (const display of new Set(shared.values())) hidden.push(...(await inSight([...among].filter((tile) => tile.display === display))).map(({ name }) => name));
    if (hidden.length) missed.push(`${behindLine(hidden)}.`);
    const line = placed.length ? arrangedLine(placed) : '';
    return missed.length ? bad([line, ...missed].filter(Boolean).join(' ')) : ok(line);
  }

  /** What's open, for his model to say which goes where ("put my windows in the four corners"). */
  async function openWindows() {
    const reply = await driver.call('windows').catch(() => null);
    if (!Array.isArray(reply?.windows)) return bad('I can’t tell which windows are open here: say which apps go where.');
    const open = reply.windows.filter((one) => !['minimized', 'hidden'].includes(one.state) && one.app && !isJester({ pid: one.pid, name: one.app }));
    return { ...ok(open.length ? open.slice(0, 20).map((one) => `${one.app}${one.title ? `: “${String(one.title).slice(0, 80)}”` : ''}`).join('\n') : 'No windows are open that I can see.'), open: true };
  }

  async function perform(command, apps, { ways = [], gone = () => false } = {}) {
    switch (command.kind) {
      case 'action': {
        const outcome = await dispatch(command.action, { source: 'voice', quiet: true });
        if (outcome.ok) noteAction(command.action, outcome.plan);
        return outcome.ok ? ok(outcome.label) : bad(`${outcome.label}: ${outcome.detail}`);
      }
      case 'setting': {
        if (!machine) return bad('I can’t change that setting here.');
        const changed = await machine.change({ setting: command.setting, to: command.to, ...(command.by ? { by: command.by } : {}), ...(command.screen ? { screen: command.screen } : {}) });
        if (changed?.ok && QUICK_SETTINGS.has(command.setting) && (command.to === 'up' || command.to === 'down')) noteQuick({ kind: 'setting', setting: command.setting, to: command.to, ...(command.by ? { by: command.by } : {}), ...(command.screen ? { screen: command.screen } : {}) });
        return changed;
      }
      case 'scroll': {
        // The wheel where the pointer is, as a gesture's scroll: how far as said. A page is most of the front window,
        // and goes to that window, as the page key did (pageAim); a page again ("again" after one) the same.
        if (!canPost()) return bad(noInput());
        const way = command.way || lastWay || 'down';
        const paged = !!command.pages || !!command.paged;
        const page = paged ? await pageAim() : null;
        const pixels = Math.max(LEAST_SCROLL, Math.round(command.pixels || (command.pages ? page.tall * PAGE_SHARE * command.pages : scrollPixels() * (command.size || 1))));
        const toward = way === 'up' || way === 'left' ? pixels : -pixels;
        await driver.call('scroll', { ...(page?.at || {}), ...(way === 'left' || way === 'right' ? { dx: toward } : { dy: toward }), unit: 'pixel' });
        noteQuick({ kind: 'scroll', way, pixels, amount: '', ...(paged ? { paged: true } : {}) });
        return ok(`Scroll ${way}${command.amount ? ` ${command.amount}` : ''}`);
      }
      case 'volume':
        // The computer's own settings do it at once (system-settings.js volumeBy).
        if (mac) {
          const now = await machine?.volumeAtOnce?.(command.level);
          if (now) return now.ok ? ok(now.text) : bad(now.text);
        }
        if (mac) await run('osascript', ['-e', `set volume output volume ${command.level} without output muted`]);
        else {
          // No key sets a level: all the way down, then up to it.
          for (let i = 0; i < 100 / WIN_VOLUME_STEP; i++) await driver.call('media', { key: 'volumeDown' });
          for (let i = 0; i < Math.round(command.level / WIN_VOLUME_STEP); i++) await driver.call('media', { key: 'volumeUp' });
        }
        return ok(`Volume ${command.level}%`);
      case 'open': {
        const app = findApp(apps, command.app);
        const name = app?.names[0] || command.app;
        if (mac) {
          await run('open', ['-a', app?.path || command.app]);
          // `cold`: it has to start, which takes longer than coming forward; `pid`: running, it can be brought (cameToFront).
          return { ...ok(app?.running ? `Switched to ${name}` : `Opening ${name}`, app?.names || [command.app]), ...(app?.running ? (app.pid ? { pid: app.pid } : {}) : { cold: true }) };
        }
        if (app?.running) {
          await driver.call('activateApp', { pid: app.pid });
          return ok(`Switched to ${name}`, app.names);
        }
        // The Start menu finds an app by name as it is typed.
        await key('escape', 'ctrl');
        await wait(500);
        await driver.call('text', { text: command.heard });
        await wait(800);
        await key('enter');
        return ok(`Opening ${command.heard}`, [command.heard]);
      }
      case 'new': {
        const label = NEW_LABELS[command.item];
        if (command.item === 'email') {
          await openUrl('mailto:');
          return ok(label);
        }
        if (command.item === 'document') {
          await key('n', primary);
          return ok(`${label} (${describePlan({ kind: 'key', key: 'n', modifiers: [primary] }, platform)})`);
        }
        const home = NEW_IN[platform]?.[command.item];
        if (!home) return bad(`I can’t make a ${command.item} here yet.`);
        const opened = await perform({ kind: 'open', app: home, heard: home.toLowerCase() }, apps);
        if (!(await cameToFront(opened.front, opened))) return bad(`${home} didn’t come to the front${await whyBehind()}, so I stopped.`);
        await wait(SETTLE_MS);
        await key('n', primary);
        await wait(SETTLE_MS);
        return ok(label);
      }
      case 'quit': {
        const app = findApp(apps, command.app);
        if (!app?.running) return bad(`${app?.names[0] || command.app} isn’t open.`);
        await driver.call('quitApp', { pid: app.pid });
        return ok(`Quitting ${app.names[0]}`);
      }
      case 'minimize': {
        // The user's verb: "minimize" to the Dock, "hide" (or "clear my screen") hidden.
        if (command.all) return command.how === 'hide' ? clearScreen() : minimizeAll();
        if (command.app) {
          const app = findApp(apps, command.app);
          if (!app?.running) return bad(`${app?.names[0] || command.heard} isn’t open.`);
          if (isJester({ ...app, name: app.names[0] })) return bad('I can’t put myself away: say “go to sleep” to pause me.');
          if (command.how !== 'hide') return minimizeApp(app);
          await driver.call('hideApp', { pid: app.pid });
          return ok(`${mac ? 'Hid' : 'Minimized'} ${app.names[0]}`);
        }
        const plan = mac ? { kind: 'key', key: 'm', modifiers: ['cmd'] } : { kind: 'key', key: 'down', modifiers: ['win'] };
        await key(plan.key, ...plan.modifiers);
        return ok(`Minimize (${describePlan(plan, platform)})`);
      }
      case 'type': {
        // Whatever has the focus gets the words: never a password field.
        const refused = await focusMayTake();
        if (refused) return refused;
        const text = dictation(command.text);
        await driver.call('text', { text });
        return ok(`Typed “${text}”`);
      }
      case 'press': {
        await key(command.key, ...command.modifiers);
        const keys = describePlan({ kind: 'key', key: command.key, modifiers: command.modifiers }, platform);
        return ok(command.label ? `${command.label} (${keys})` : `Pressed ${keys}`);
      }
      case 'click':
        await driver.call('click', { button: command.button, count: command.count });
        return ok(command.count === 2 ? 'Double-click' : command.button === 'right' ? 'Right-click' : 'Click');
      case 'play': {
        // Spotify where it's there to search, else YouTube in the browser.
        const spotify = findApp(apps, 'Spotify');
        const service = command.service || (spotify && (mac || spotify.running) ? 'spotify' : 'youtube');
        // "My …": theirs, from their library; null when it couldn't be read, for the assistant to look (`own`).
        if (command.mine && service === 'spotify') return (await playOwnOnSpotify(command.mine, apps, ways, gone)) || { ...ok('Opened Spotify'), own: true };
        await openUrl(SEARCHES[service].url(command.query));
        // Spotify's top result, pressed and checked, with no model.
        const played = service === 'spotify' ? await playOnSpotify(command.query) : null;
        if (played) return played;
        // Else picking one is left to the assistant, or to the user.
        return { ...ok(`Searching ${SEARCHES[service].name} for “${command.query}”: pick one to play`), pick: true };
      }
      case 'place':
        return placeWindow(command, apps);
      case 'forget': {
        const gone = learned ? await learned.forget(command.phrase) : null;
        return gone ? ok(`Forgot “${command.phrase}”`) : bad(`I hadn’t learned “${command.phrase}”.`);
      }
      case 'search':
        await openUrl(SEARCHES[command.site].url(command.query));
        return ok(`Searching ${SEARCHES[command.site].name} for “${command.query}”`);
      case 'shortcut': {
        // The same forgiving match as app names: shortcuts are named by people.
        const name = matchApp(command.name, await shortcutNames());
        if (!name) return bad(`No shortcut called “${command.name}”.`);
        // A shortcut can run for minutes; it is started, not waited for.
        run('shortcuts', ['run', name]).catch((err) => log('shortcut failed:', name, err.message));
        return ok(`Running “${name}”`);
      }
      case 'jester':
        onJester(command.op);
        return ok(JESTER_SAID[command.op]);
      default:
        return bad(`“${command.text}” isn’t a command I know yet.`);
    }
  }

  /** Jester itself: its own process, Jester.app, or the Electron this checkout runs as. Its overlays stay up. */
  const isJester = (app) =>
    app.pid === selfPid ||
    app.bundleId === JESTER_BUNDLE ||
    /^jester$/i.test(String(app.name || '')) ||
    (typeof app.path === 'string' && app.path.startsWith(CHECKOUT + sep));

  // ---- Minimized, not hidden ("minimize all my windows", "minimize Spotify"): begin ----
  const DOCK = mac ? 'the Dock' : 'the taskbar';
  const windowsWord = (count) => `${count} window${count === 1 ? '' : 's'}`;
  /**
   * One app's windows to the Dock (driver minimizeWindows): {minimized, skipped: [{why}]}, or {error}. The driver
   * answers within its time with what it did (`unfinished`: more to do), so an app with many windows is asked again
   * while it's still getting through them, and a slow one never leaves a request behind to hold up the next app's.
   */
  async function minimizeOf(pid) {
    let minimized = 0;
    for (let round = 0; round < MINIMIZE_ROUNDS; round++) {
      const done = await driver.call('minimizeWindows', { pid }).catch((err) => ({ minimized: 0, skipped: [], error: err.message }));
      minimized += done.minimized || 0;
      // The last round's skipped: each round looks at every window again.
      if (done.error || !done.unfinished) return { ...done, minimized };
      if (!done.minimized) break;
    }
    return { minimized, skipped: [{ why: 'it was slow to answer' }] };
  }

  /** "Minimize Spotify": its windows in the Dock, as their yellow buttons would; never hidden. */
  async function minimizeApp(app) {
    const name = app.names[0];
    const done = await minimizeOf(app.pid);
    if (done.error) return bad(`${name}’s windows wouldn’t minimize: ${done.error}`);
    const why = done.skipped?.[0]?.why;
    if (!done.minimized) return why ? bad(`${name}’s window wouldn’t minimize: ${why}.`) : ok(`${name} has no window open to minimize`);
    return ok(`Minimized ${name}${done.minimized > 1 ? ` (${windowsWord(done.minimized)})` : ''}${why ? `; one stayed: ${why}` : ''}`);
  }

  /**
   * Every window in the Dock, for the desktop ("minimize all my windows", "minimize the screen"): every app's but
   * Jester's (its process, Jester.app, this checkout's Electron), each as its minimize button would, app by app so
   * one that's stopped answering holds up only itself. An app whose window wouldn't go (full screen, no button) is
   * hidden instead, so the desktop is clear, and said; never Finder, whose hiding takes the desktop's icons with it.
   * Then Finder in front, and its own windows minimized after it's come, as clearScreen does. Never kept for "again".
   */
  async function minimizeAll() {
    const running = await driver.call('apps').then((reply) => reply.apps || []);
    const finder = mac ? running.find((app) => app.bundleId === FINDER_BUNDLE || app.name === 'Finder') : null;
    let minimized = 0;
    const hid = [];
    const stayed = [];
    const tried = [];
    const account = async (app, done, { hide = true } = {}) => {
      const name = app.name || 'an app';
      minimized += done.minimized || 0;
      const why = done.error ? 'it isn’t answering' : done.skipped?.[0]?.why;
      if (done.error) log('couldn’t minimize', name, done.error);
      if (!why) return;
      const hidden = hide && mac && (await driver.call('hideApp', { pid: app.pid }).then(() => true, (err) => (log('couldn’t hide', name, err.message), false)));
      (hidden ? hid : stayed).push(`${name} (${why})`);
    };
    for (const app of running) {
      if (isJester(app) || app === finder || app.hidden) continue;
      tried.push(app);
      await account(app, await minimizeOf(app.pid));
    }
    if (mac) {
      await finderForward(finder);
      // Finder's windows after it's in front: bringing it forward would bring one back out of the Dock. Hidden
      // before, it's shown now ("hide Finder" then "minimize all my windows"), so asked afresh.
      const shown = finder?.pid && (!finder.hidden || (await driver.call('apps').then((reply) => (reply.apps || []).some((app) => app.pid === finder.pid && !app.hidden), () => true)));
      if (shown) {
        await wait(FINDER_MS);
        tried.push(finder);
        await account(finder, await minimizeOf(finder.pid), { hide: false });
      }
    }
    const said = minimized ? [`Minimized ${windowsWord(minimized)} to ${DOCK}`] : [];
    if (hid.length) said.push(`${hid.join(', ')} wouldn’t minimize, so I hid ${hid.length === 1 ? 'it' : 'them'}`);
    if (stayed.length) said.push(`${stayed.join(', ')} stayed on screen`);
    if (!minimized && !hid.length && stayed.length) return bad(`None of your windows would minimize: ${stayed.join(', ')}.`);
    if (!minimized && !hid.length) return ok(tried.length ? 'There were no windows open to minimize' : 'Nothing’s open to minimize');
    return ok(said.join('; '));
  }
  // ---- Minimized, not hidden: end ----

  /** Finder in front, so the desktop is the front app's, with nothing over it (clearScreen, minimizeAll). */
  async function finderForward(finder) {
    // Activated, not `open`ed: a reopen gives Finder a new window when it has none.
    const came = finder?.pid ? await driver.call('activateApp', { pid: finder.pid }).then(() => true, (err) => (log('Finder didn’t come forward:', err.message), false)) : false;
    if (!came) await run('osascript', ['-e', `tell application id "${FINDER_BUNDLE}" to activate`]).catch((err) => log('Finder didn’t come forward:', err.message));
  }

  /**
   * Every window put away, for the desktop ("hide everything", "clear my screen"). On a Mac every app but
   * Jester is hidden, and Finder brought forward, so the desktop and its icons are what's in front; Finder's own
   * windows go to the Dock (⌥⌘M). On Windows, Win+D. Never kept for "again".
   */
  async function clearScreen() {
    if (!mac) {
      await key('d', 'win');
      return ok(CLEARED);
    }
    const running = await driver.call('apps').then((reply) => reply.apps || []);
    const finder = running.find((app) => app.bundleId === FINDER_BUNDLE || app.name === 'Finder');
    const stayed = [];
    for (const app of running) {
      if (isJester(app) || app === finder || app.hidden) continue;
      await driver.call('hideApp', { pid: app.pid }).catch((err) => (log('couldn’t hide', app.name, err.message), stayed.push(app.name || 'an app')));
    }
    await finderForward(finder);
    // Finder's own windows, if it has any on screen: minimized, as hiding Finder would hide the desktop's icons too.
    if (canPost()) {
      await wait(FINDER_MS);
      const front = await driver.call('frontmost').catch(() => null);
      const finderFront = front?.app && (front.app.bundleId === FINDER_BUNDLE || (finder?.pid && front.app.pid === finder.pid));
      if (finderFront && front.window) await key('m', 'cmd', 'alt').catch((err) => log('Finder’s windows stayed:', err.message));
    }
    if (stayed.length && stayed.length === running.filter((app) => !isJester(app) && app !== finder && !app.hidden).length) return bad('None of your windows would hide.');
    return ok(stayed.length ? `${CLEARED}, but ${stayed.join(', ')} wouldn’t hide` : CLEARED);
  }

  async function readCatalog() {
    const running = await driver.call('apps').then((reply) => reply.apps || []).catch(() => []);
    return appCatalog(installed(platform), running);
  }

  /** Each step in turn; the next waits for an app the last one brought forward. `pick`: a search left to choose from. */
  /**
   * Halves and corners said in one breath, no screen named: they go on one, the first one's. On two screens until
   * 2026-12-24, "Spotify on the left and Notes on the right" put each on the screen it was already on.
   */
  function onOneScreen(steps) {
    const fits = (step) => step.kind === 'place' && !!step.app && isTile(step.where) && (step.screen || 'current') === 'current';
    return steps.map((step, i) => (i > 0 && steps.slice(0, i + 1).every(fits) && steps.slice(0, i).every((other) => !sharePlace(other.where, step.where)) ? { ...step, beside: true } : step));
  }

  async function performSteps(said, apps, { ways = [], gone = () => false } = {}) {
    const steps = onOneScreen(said);
    const done = [];
    let pick = false;
    let pickGoal = '';
    let own = false;
    const chose = [];
    for (const [i, step] of steps.entries()) {
      let outcome;
      try {
        outcome = await perform(step, apps, { ways, gone });
      } catch (err) {
        log('voice command failed:', err.message);
        outcome = bad(`Didn’t go through: ${err.message}`);
      }
      if (outcome.stale) return outcome;
      if (Array.isArray(outcome.chose)) chose.push(...outcome.chose);
      if (!outcome.ok) return { ...bad([...done, outcome.text].join(' · ')), ...(chose.length ? { chose } : {}) };
      done.push(outcome.text);
      pick ||= !!outcome.pick;
      if (outcome.pickGoal) pickGoal = outcome.pickGoal;
      own ||= !!outcome.own;
      // Their own thing, for the assistant to find: what's said after it is the assistant's too, done in order.
      if (outcome.own) break;
      if (outcome.front && i < steps.length - 1) {
        if (!(await cameToFront(outcome.front, outcome))) return bad([...done, `${outcome.front[0]} didn’t come to the front${await whyBehind()}, so I stopped`].join(' · '));
        await wait(SETTLE_MS);
      }
    }
    return { ...ok(done.join(' · ')), ...(pick ? { pick } : {}), ...(pickGoal ? { pickGoal } : {}), ...(own ? { own } : {}), ...(chose.length ? { chose } : {}) };
  }

  const assistantReady = async () => !!assistant && (await assistant.ready().catch(() => false));

  /**
   * The assistant, on what the matcher couldn't do; a task it got done is
   * learned, to be done without it next time. `pick`: a search is waiting for
   * its result to be pressed, which is all that's left to do. `said`: in
   * conversation, the user's own words, which are the task, `text` being only
   * how the conversation took them. What was done is kept under `text`, which
   * is what comes again, but only if the user asked nothing, and what it typed
   * is in both: their words, and the command's (learned.js learnable). `resume`: where an earlier go of it stopped.
   */
  async function assisted(text, note = '', done = [], { pick = false, said = '', ways = [], resume = null } = {}) {
    const goal = said || text;
    const reworded = gist(goal) !== gist(text);
    // `ways`: how the user likes things done, as they've said (ways.js): the assistant goes by them without asking.
    const result = await assistant.run(goal, { ...(note ? { note } : {}), ...(pick ? { pick } : {}), ...(reworded ? { meant: text } : {}), ...(ways.length ? { ways } : {}), ...(resume ? { resume } : {}) });
    if (!result) return null;
    const { trace, resume: left, ...outcome } = result;
    if (left) stoppedAt.set(outcome, left);
    // A task that ended on a scroll or a media key: "again" does that once more, as for one said.
    if (outcome.ok && Array.isArray(trace) && trace.length) noteTaskStep(trace.at(-1)?.action);
    // Not done: what the learned way did before it stopped is done too, and goes first (done-so-far.js).
    if (!outcome.ok && done.length) {
      const all = didLines([...didFrom(done, platform), ...(outcome.did || [])]);
      if (all.length) outcome.did = all;
    }
    if (outcome.ok && trace && learned) {
      // A learned way that stopped part way: its first steps were done that way, and the assistant went on from there.
      const kept = await learned.remember(text, [...done, ...trace], { said: goal }).catch((err) => ({ saved: false, why: err.message }));
      log('learned:', JSON.stringify(text), kept.saved ? (kept.known ? 'updated' : 'new') : `not kept (${kept.why})`);
      // Reworded, it's done with no AI next time only if the user's words will stand for the command (run).
      if (kept.saved && !kept.known && (!reworded || aliasable(goal, text))) outcome.text = `${outcome.text} · Next time, no AI needed.`;
    }
    return outcome;
  }

  /**
   * What's left of a sentence of several things when only its music isn't playing yet: that, so "keep going" doesn't
   * make the new note that went before it a second time. '' for a sentence that was only the music.
   */
  const playing = (steps) => {
    const play = steps.length > 1 ? steps.findLast((step) => step.kind === 'play') : null;
    return play ? `Play ${play.mine ? 'my ' : ''}${play.query}${play.service ? ` on ${{ spotify: 'Spotify', youtube: 'YouTube' }[play.service] || play.service}` : ''}` : '';
  };

  /**
   * What the assistant came to, as runSentence gives it: called off is no outcome, as it always was, but one called
   * off after doing something says what it did beside it (`did`, done-so-far.js), for his brain's card of the task.
   */
  function stoppedOr(steps, came, wrap = (outcome) => outcome, { goingOn = false } = {}) {
    // Called off: "keep going" goes on with it from there, with what it had sent by then still known. With nothing done
    // by then it's this one all the same, begun again, and never the task before it; unless it was that task.
    if (came?.cancelled) wrap(came);
    else if (!came && !goingOn) wrap({ ok: false, text: '', cancelled: true });
    if (came?.cancelled) return { steps, outcome: null, ...(didLines(came.did).length ? { did: didLines(came.did) } : {}) };
    return { steps, outcome: wrap(came) };
  }

  /**
   * Why words handed on after the windows are put away (clearedThen) couldn't be done, or '' when they could: the
   * same checks runSentence makes of them, before anything is hidden. Texts, scripts and research need neither.
   */
  async function cantGoOn(words, apps) {
    if ((messages?.ready?.() && messageIntent(words)) || scripts?.match(words) || assistant?.canResearch?.(words)) return '';
    const steps = parseSequence(words, { apps: apps.flatMap((app) => app.names), platform });
    const unknown = steps.find((step) => step.kind === 'unknown');
    if (!unknown) return steps.some(needsInput) && !canPost() ? noInput() : '';
    if (assistant && !canPost()) return noInput();
    if (await assistantReady()) return '';
    // A way learned for them goes without a model.
    if (learned && assistant?.replay && (await learned.find(words).catch(() => null))) return '';
    const what = unknown.text.replace(/[.!?]+$/, '');
    return assistant ? `“${what}” needs a model for actions: choose one in my Settings › Models. Nothing was done.` : `I don’t know how to “${what}” yet, so I did nothing.`;
  }

  /** @returns {Promise<{steps:object[], outcome:{ok:boolean, text:string}|null}>} null: nothing to say */
  async function runSentence(text, depth = 0, { said = '', again: goOn = '', already = '', runGeneration = generation, ...context } = {}) {
    const superseded = () => runGeneration !== generation;
    const cancelled = () => ({ steps: [], outcome: null });
    // Said over a task at work, "again" and "more" aren't the scroll from before it: the task was said since.
    const quickBefore = depth === 0 && !context.outside && quickFresh() ? quick : null;
    // A new command ends a task still running (the assistant hears "stop" and its answers first).
    const working = depth === 0 && !!assistant?.running;
    if (working) await assistant.cancel(null, { butMine: true });
    if (superseded()) return cancelled();
    // "Keep going": what just failed, again, as it was asked. In Chrome the words go along, so a task it paused a
    // moment ago picks up where it stopped; one it's let go of is begun again from what was meant. Before a scroll
    // since: a task paused for them ("sign in first") is often looked over before it's gone on with.
    const again = depth === 0 && !context.outside ? againOf(text) : null;
    if (again) {
      quick = null;
      log('voice: again:', JSON.stringify(again.said || again.text));
      return runSentence(again.text, depth + 1, { ...context, ...(again.where ? { where: again.where } : {}), talking: true, said: again.said, again: text, ...(again.resume ? { resume: again.resume } : {}), ...(again.hands ? { hands: again.hands } : {}), runGeneration });
    }
    // "Again", "a little more" a moment after a scroll or the volume: that, with no model.
    const more = quickBefore && quick === quickBefore ? repeatWords(text) : null;
    if (more) {
      const step = repeated(more.scale);
      log('voice: again (quick):', JSON.stringify(step));
      return { steps: [step], outcome: await performSteps([step], []) };
    }
    // Anything else said is what "again" would now mean: the quick thing before it is let go of. One done in this
    // sentence ("scroll down a bit"), or by the task it hands on, is kept anew as it's done.
    // So is the task done before it: "it didn't work" is about the last thing.
    if (depth === 0 && !context.outside) {
      quick = didIt = null;
      if (failed) failed.passed = true;
    }
    // Texts (messages/intents.js): sent, read and answered through Messages itself, never by working its window by
    // hand, when Messages is turned on for him. Only what plainly is about texts; the log says which kind, never what.
    const texting = messages?.ready?.() ? messageIntent(text) : null;
    if (texting) {
      log('voice: texts:', texting.op);
      driver.rests?.();
      const done = await messages.run(texting, { said }).catch((err) => ({ ok: false, text: err.message, said: 'Messages didn’t answer just then.' }));
      if (superseded()) return cancelled();
      if (done && !done.off) {
        const outcome = done.ok === false ? bad(done.said || done.text) : ok(done.said ?? done.text);
        return { steps: [{ kind: 'messages', op: texting.op }], outcome: { ...outcome, ...(done.untrusted ? { untrusted: true } : {}) } };
      }
    }
    // Live information is read before app discovery, browser focus, local
    // search shortcuts or learned UI replay. Research is always fresh.
    let researched = false;
    const researchGoal = said && assistant?.canResearch?.(said) ? said : assistant?.canResearch?.(text) ? text : '';
    if (researchGoal) {
      // Windows put away first ("minimize everything and find…") were worked; reading the web isn't.
      driver.rests?.();
      const result = await assistant.research(researchGoal, { context: context.context || '' });
      if (superseded()) return cancelled();
      const steps = [{ kind: 'research', text: researchGoal }];
      if (!result) return { steps, outcome: null };
      if (result.handled) return { steps, outcome: ended(result, text, said, '', { outside: context.outside }) };
      researched = result.approvedInteraction === true;
      if (!researched) return { steps, outcome: bad('Background reading could not finish. Browser interaction needs your approval.') };
      // The routing model may have resolved "that" or a clarification reply.
      // Only this approved goal may now reach controls.
      if (result.goal) text = said = result.goal;
    }
    // Search requests must be clarified and scored even if their words were
    // previously taught as a shortcut to computer interaction.
    const taught = !researched && depth === 0 && learned ? await learned.phrase(text).catch(() => null) : null;
    if (superseded()) return cancelled();
    if (taught) {
      log('voice: taught', JSON.stringify(text), '→', JSON.stringify(taught.say));
      return runSentence(taught.say, depth + 1, { ...context, runGeneration });
    }
    // The user's own scripts, by their words: "lights off" is theirs, whatever the matcher would make of it.
    const scripted = !researched ? scripts?.match(text) : null;
    if (scripted) {
      log('voice: scripts', JSON.stringify(text), '→', JSON.stringify(scripted.steps));
      return { steps: [{ kind: 'scripts', steps: scripted.steps }], outcome: await scripts.runAll(scripted.steps) };
    }
    const apps = catalog && Date.now() - catalog.at < CATALOG_MS ? await catalog.apps : await readCatalog();
    if (superseded()) return cancelled();
    catalog = null;
    const steps = ownVerbs(said, text, parseSequence(text, { ...context, apps: apps.flatMap((app) => app.names), platform }), apps);
    log('voice:', JSON.stringify(text), '→', JSON.stringify(steps));
    if (steps.some((step) => step.kind === 'cancel')) {
      // "Never mind": the task that stopped is let go of too. Not one stopped by these very words, which may be to have
      // a look at it first: "keep going" goes on with that.
      if (!context.outside && !working) failed = didIt = null;
      return { steps, outcome: null };
    }
    // "Minimize all my windows and highlight the documents on my desktop": the windows put away now, and the rest
    // handed on as its own sentence, to whoever it belongs to (2026-12-17: the whole was one minimize, "isn't open").
    // Reworded by the conversation, the user's own words decide minimize or hide (ownLead).
    const theirLead = depth === 0 ? ownLead(said, text, apps) : null;
    if (theirLead) log('voice: their own words for the windows:', JSON.stringify(theirLead.lead), theirLead.rest ? `then ${JSON.stringify(theirLead.rest)}` : '');
    const split = theirLead || (depth === 0 ? clearedThen(steps) : null);
    if (split) {
      const { lead, rest: words } = split;
      if (lead.some(needsInput) && !canPost()) return { steps, outcome: bad(noInput()) };
      if (!words) {
        const cleared = await performSteps(lead, apps);
        return cleared.stale || superseded() ? cancelled() : { steps: lead, outcome: cleared };
      }
      // The rest checked first: every window hidden, and then nothing able to do what they were hidden for, leaves
      // the user only the hiding (no Accessibility, no model for actions).
      const stuck = await cantGoOn(words, apps);
      if (superseded()) return cancelled();
      if (stuck) return { steps, outcome: bad(stuck) };
      const cleared = await performSteps(lead, apps);
      if (cleared.stale || superseded()) return cancelled();
      if (!cleared.ok) return { steps, outcome: bad(`${cleared.text.replace(/[.!?]+$/, '')}, so I didn’t go on to “${words.replace(/[.!?]+$/, '')}”.`) };
      log('voice: then, on its own:', JSON.stringify(words));
      const rest = await runSentence(words, depth + 1, { ...context, said: said || text, already: cleared.text, runGeneration });
      const outcome = rest.outcome && { ...rest.outcome, text: [cleared.text, rest.outcome.text].filter(Boolean).join(' · ') };
      return { ...rest, steps: [...lead, ...rest.steps], outcome };
    }
    // A browser's page keys (reload, back, forward, new tab, find) only with a browser in front, or one just opened:
    // in Mail ⌘R is Reply, in Xcode Run, in VS Code ⌘[ outdents. Elsewhere the words are the assistant's, to do that
    // app's way. A front app that can't be read keeps the keys, as before.
    let pageKeysElsewhere = false;
    if (steps.some(browserOnly)) {
      let front = null;
      for (const [i, step] of steps.entries()) {
        if (!browserOnly(step)) continue;
        const opened = steps.slice(0, i).reverse().find((earlier) => earlier.kind === 'open');
        const app = opened ? opened.app : (front ??= await frontName());
        if (!app || isBrowser(app)) continue;
        log('voice: a browser’s page keys, with', app, 'in front: the assistant’s');
        steps[i] = { kind: 'unknown', text };
        pageKeysElsewhere = true;
      }
      if (superseded()) return cancelled();
    }
    if (steps[0]?.kind === 'teach') {
      const [{ phrase, then }] = steps;
      if (!learned || depth > 0) return { steps, outcome: bad('I can’t learn a command here.') };
      const done = await runSentence(then, depth + 1, { runGeneration });
      if (superseded()) return cancelled();
      if (!done.outcome?.ok) return { steps, outcome: done.outcome && bad(`${done.outcome.text.replace(/[.!?]+$/, '')}. So “${phrase}” wasn’t saved.`) };
      const saved = await learned.teach(phrase, then).then(
        () => true,
        (err) => (log('couldn’t save', JSON.stringify(phrase), err.message), false)
      );
      return { steps, outcome: ok(`${done.outcome.text} · ${saved ? `Say “${phrase}” any time to do that.` : `“${phrase}” couldn’t be saved.`}`) };
    }
    // What the matcher can't do goes, whole, to the command the words stood for before if
    // they did, else to the linked Chrome extension if it's the browser's, then to a way
    // learned before, then to the assistant. Without one, half a sentence is not done:
    // "open Spotify and do a little dance" does nothing.
    const unknown = steps.find((step) => step.kind === 'unknown');
    // The user's own words (not a command the conversation gave), which it took to mean a command that worked.
    const alias = !researched && unknown && !said && learned ? await learned.aliasFor(text).catch(() => null) : null;
    if (superseded()) return cancelled();
    if (alias) {
      log('voice: stands for', JSON.stringify(text), '→', JSON.stringify(alias.does));
      // The apps just read do for the command too; it's done as the conversation's, with these as the user's words.
      catalog = { at: Date.now(), apps };
      const { outcome, did } = await runSentence(alias.does, depth + 1, { ...context, talking: true, said: text, runGeneration });
      if (superseded()) return cancelled();
      // One that didn't work is no shortcut: the next time, the conversation works the words out afresh.
      if (outcome) (outcome.ok ? learned.used(alias.key, 'alias') : learned.unalias(text)).catch(() => undefined);
      return { steps, outcome, ...(did ? { did } : {}) };
    }
    // Not when the conversation, which knows the scripts and can run them itself, chose the computer or the browser:
    // a guess here made "In Hulu, click the Krish profile, then open Modern Family" the projector's "open Hulu" again,
    // and nothing was clicked (2026-12-08). A sentence that is one of a script's own phrases still runs it (match).
    if (unknown && !researched && !context.where && scripts?.mentions(text)) {
      const resolved = await scripts.resolve(text).catch((err) => (log('voice: scripts couldn’t resolve:', err.message), null));
      if (superseded()) return cancelled();
      if (resolved) {
        log('voice: scripts (resolved)', JSON.stringify(text), '→', JSON.stringify(resolved.steps));
        // At a time ("turn off the lights in 10 minutes", handed over as a command): not now. Kept for later, it's
        // the conversation's "run" with a task (conversation.js); here it's said so rather than done early.
        if (timedWords(text)) return { steps: [{ kind: 'scripts', steps: resolved.steps }], outcome: bad('I haven’t done that yet: ask me again with the time, like “turn off the lights at 11”, and I’ll set it for then.') };
        return { steps: [{ kind: 'scripts', steps: resolved.steps }], outcome: await scripts.runAll(resolved.steps) };
      }
    }
    // Where it belongs, by what it is: said outright by whoever handed it on (`where`: the conversation, choosing
    // between the computer and the browser), else read from the command and the user's own words for it (route.js).
    // Chrome being in front is where the user is looking; it settles where a task goes only when the task doesn't.
    const told = context.where === 'computer' || context.where === 'browser' ? context.where : '';
    /** How the user likes things done, as lines ("Hulu profile: Krish"): they go with a task to whoever does it. */
    const how = Array.isArray(context.ways) ? context.ways.filter((line) => typeof line === 'string' && line.trim()).slice(0, 12) : [];
    /** Whose task it is, and that these hands had it (ended). */
    const mine = { hands: 'computer', outside: context.outside };
    let route = told ? { where: told, why: 'told' } : routeOf(text, { said, steps, apps: apps.flatMap((app) => app.names) });
    // Told the computer, but what it names is a site with no app of that name here: the linked Chrome's, when it's
    // there. 2026-12-15: "open up a new window in ChatGPT and ask it…" came as an app's, with no ChatGPT app on the
    // Mac; its assistant opened chatgpt.com in Chrome by hand and stopped on replies it couldn't read (route.js).
    if (unknown && told === 'computer' && browser?.linked && context.hands !== 'computer') {
      const web = siteWithNoApp(text, { said, steps, apps: apps.flatMap((app) => app.names) });
      if (web && (await browser.linked())) route = { where: 'browser', why: `told the computer, but there’s no ${web.named} app` };
      if (superseded()) return cancelled();
    }
    if (unknown && route.where) log('voice: belongs to the', route.where, `(${route.why})`);
    const chromes = async () => {
      // Gone on with: by the hands that had it, which know what they sent.
      if (!browser || context.hands === 'computer' || route.where === 'computer' || (pageKeysElsewhere && told !== 'browser')) return false;
      if (route.where === 'browser' && browser.linked && (await browser.linked())) return true;
      return (await browser.claims(text)) || (!!said && (await browser.claims(said)));
    };
    // Something to play on YouTube is the linked Chrome's to find and start, though every word of it is a command
    // known here: the extension reads the page itself, where the laptop's assistant sees a browser window's first
    // few hundred controls. "Play the latest MrBeast video on YouTube" took 24 steps that way and played nothing
    // (2026-11-15); Chrome's did the like in 12 s.
    const tube = steps.length === 1 && steps[0].kind === 'play' && steps[0].service === 'youtube';
    if ((unknown || tube) && (await chromes())) {
      if (superseded()) return cancelled();
      // The user's own words, and what the conversation took them to mean: Chrome hasn't heard what came before ("try now").
      const meant = goOn ? text : said && gist(said) !== gist(text) ? text : '';
      const words = goOn || said || text;
      log('voice: Chrome’s to do:', JSON.stringify(words), meant ? `(meaning ${JSON.stringify(meant)})` : '');
      const reply = await browser.run(words, meant, { skipResearch: researched, ...(how.length ? { ways: how } : {}) });
      // Stopped from Chrome's side is stopped, as a Stop here is.
      const done = reply?.cancelled ? null : reply;
      // Noted as this one stopped, for "keep going": until 2026-12-24 that took up the task before it (its review).
      if (!done && !context.resume) ended({ ok: false, text: '', cancelled: true }, text, said, told, { outside: context.outside });
      const did = !!done?.ok && !CAME_TO_NOTHING.test(done.text || '');
      log('voice: Chrome', done ? `${did ? 'did it' : 'didn’t'}: ${JSON.stringify(done.text)}` : 'stopped');
      const sources = did ? sourcesOf(done.sources) : [];
      // What the user chose when Chrome asked them something on the way (which profile): kept by whoever asked for this.
      const chose = Array.isArray(done?.chose) && done.chose.length ? { chose: done.chose } : {};
      return { steps, outcome: ended(done && (did ? {
        ...ok(done.text || 'Done.'),
        ...chose,
        ...(sources.length ? { sources, ...(typeof done.answer === 'string' && done.answer.trim() ? { answer: done.answer } : {}) } : {})
      } : { ...bad(done.text || 'That didn’t work in Chrome.'), ...chose, ...(didLines(done.did).length ? { did: didLines(done.did) } : {}) }), text, said, told, { outside: context.outside }) };
    }
    if (unknown) {
      // The laptop's assistant reads the screen and works it by hand, and so does a way learned from it: neither can
      // without Accessibility, and saying so now beats a task that starts and then can't see.
      if (assistant && !canPost()) return { steps, outcome: bad(noInput()) };
      // Nothing behind a locked screen or the screen saver can be clicked (2026-12-05: ten model calls at System
      // Settings, which never came forward behind the screen saver). Only once something will work it: the screen
      // saver's put away then, never for a task nobody can do; a lock is said.
      const screenFree = async () => (machine ? await machine.clear().catch(() => '') : '');
      // A question's answer is the assistant's to find: a way learned for the command it came as would do it and tell nothing.
      const known = !researched && !context.resume && learned && assistant?.replay && !asksToBeTold(said || text) ? await learned.find(text).catch(() => null) : null;
      if (superseded()) return cancelled();
      // Done already, before these words were handed on: not to be done again (the windows put away, above).
      let note = already ? `Already done, before this: ${already}. Do only the rest.` : '';
      let done = [];
      if (known) {
        const shut = await screenFree();
        if (shut) return { steps, outcome: bad(shut) };
        if (superseded()) return cancelled();
        const replayed = await assistant.replay(known, text);
        if (superseded()) return cancelled();
        if (replayed.ok) {
          learned.used(known.key).catch(() => undefined);
          return { steps, outcome: ended(ok(replayed.text), text, said, told, mine) };
        }
        if (replayed.cancelled) return { steps, outcome: null };
        // They moved the mouse it was moving: left to them, and no model takes it up instead.
        if (replayed.takeover) return { steps, outcome: bad(replayed.detail) };
        log('learned way failed at step', replayed.step + 1);
        note = `${note ? `${note} ` : ''}The way this was done before stopped at step ${replayed.step + 1}: ${replayed.detail}.`;
        done = known.steps.slice(0, replayed.step);
      }
      if (await assistantReady()) {
        // Its first read of the screen begins now, while the rest of the way to the task is gone through (host.js
        // readAhead): the task takes it if it's still the screen then.
        readScreenAhead({ force: true });
        const shut = await screenFree();
        if (shut) return { steps, outcome: bad(shut) };
        if (superseded()) return cancelled();
        return stoppedOr(steps, await assisted(text, note, done, { said, ways: how, resume: context.resume }), (came) => ended(came, text, said, told, mine), { goingOn: !!context.resume });
      }
      // The assistant could, given a model: say where to add one.
      const partly = done.length ? `The saved way did ${done.length} step${done.length > 1 ? 's' : ''}, then stopped` : 'Nothing was done';
      if (assistant) return { steps, outcome: bad(`“${unknown.text.replace(/[.!?]+$/, '')}” needs a model for actions: choose one in my Settings › Models. ${partly}.`) };
      const unknownLine = steps.length > 1 ? `I don’t know how to “${unknown.text}” yet, so I did nothing.` : `“${unknown.text}” isn’t a command I know yet.`;
      return { steps, outcome: bad(unknownLine) };
    }
    if (superseded()) return cancelled();
    if (steps.some(needsInput) && !canPost()) return { steps, outcome: bad(noInput()) };
    // Keys and clicks behind a locked screen go nowhere, or into its password box: said, not sent.
    const shut = machine && steps.some(needsInput) ? await machine.clear().catch(() => '') : '';
    if (shut) return { steps, outcome: bad(shut) };
    // "Open Spotify and play …": Spotify, though it wasn't running when the apps were read.
    for (const [i, step] of steps.entries()) {
      if (step.kind === 'play' && !step.service && steps.slice(0, i).some((earlier) => earlier.kind === 'open' && /spotify/i.test(earlier.app || ''))) step.service = 'spotify';
    }
    const { pick, pickGoal, own, stale, ...outcome } = await performSteps(steps, apps, { ways: how, gone: superseded });
    if (stale || superseded()) return cancelled();
    // Their own thing, but Spotify's library couldn't be read: the assistant looks for it, with no search opened first.
    if (outcome.ok && own) {
      if (assistant && !canPost()) return { steps, outcome: bad(`I couldn’t read your Spotify library. ${noInput()}`) };
      if (await assistantReady()) return stoppedOr(steps, await assisted(text, '', [], { said, ways: how, resume: context.resume }), (came) => ended(came, playing(steps) || text, playing(steps) ? '' : said, told, mine), { goingOn: !!context.resume });
      return { steps, outcome: bad('I couldn’t read your library in Spotify, so nothing was played.') };
    }
    // A search found the music, but its result wasn't pressed: picking one is the assistant's.
    if (outcome.ok && pick) {
      // The search is up; pressing its result is by hand.
      if (assistant && !canPost()) return { steps, outcome: ok(`${outcome.text}. ${noInput()}`) };
      if (await assistantReady()) {
        await wait(SEARCH_LOAD_MS);
        // What was searched, when it was their choice to search: not "my …", or it'd be looked for among theirs again.
        return stoppedOr(steps, await assisted(pickGoal || text, '', [], { pick: true, said: pickGoal ? '' : said, ways: how, resume: context.resume }), (came) => ended(came, playing(steps) || text, playing(steps) ? '' : said, told, mine), { goingOn: !!context.resume });
      }
      if (assistant) return { steps, outcome: ok(`${outcome.text}. To have me press Play, choose a model for actions in my Settings › Models.`) };
    }
    return { steps, outcome };
  }

  /**
   * The screen read for the assistant's next task, before it asks (agent/read-ahead.js): kept a second, and used only
   * if nothing has changed. Never over a task at work, whose numbers for the screen a new read would make stale, nor
   * without Accessibility, with which nothing can be read.
   */
  function readScreenAhead(options = {}) {
    if (!assistant?.readAhead || assistant.running || !canPost()) return;
    try {
      assistant.readAhead(options);
    } catch (err) {
      log('couldn’t read the screen ahead:', err.message);
    }
  }

  /** The apps, as read a moment ago if they were, and left for the command that follows. */
  function freshApps() {
    if (!catalog || Date.now() - catalog.at >= CATALOG_MS) catalog = { at: Date.now(), apps: readCatalog() };
    return catalog.apps;
  }

  /**
   * The user's own words for putting windows away, when the conversation reworded them. On 2026-12-17 "clear my
   * screen and then highlight…" came as "Clear the screen by minimizing or hiding open windows so the desktop is
   * visible, then select…": one sentence the matcher couldn't cut, which the task model made up a way to do. Their
   * verb decides minimize or hide; what's after is the conversation's when it can be cut from its words (it may say
   * what "them" meant), else theirs while its words still carry it. Words of theirs the conversation's don't carry
   * were handed on some other way (a second use_computer of its own), so only the windows are done here, never the
   * rest twice. Null unless their words begin by putting every window away and the conversation's ask for that
   * too (CLEARING: not a window merely named), and only once a turn: a later call that asks again (to check, to try
   * once more) is the conversation's own, as it put it, with their verb kept (ownVerbs).
   * @returns {{lead:object[], rest:string}|null}  rest '' when only the windows are this command's
   */
  function ownLead(said, text, apps) {
    if (!said || gist(said) === gist(text) || !CLEARING.test(text)) return null;
    if (led && led.said === gist(said) && now() - led.at < LEAD_MS) return null;
    const names = apps.flatMap((app) => app.names);
    const steps = parseSequence(said, { apps: names, platform, talking: true });
    const every = (lead) => lead.length && lead.every((step) => step.kind === 'minimize' && step.all);
    let split = null;
    if (every(steps)) split = { lead: steps, rest: '' };
    else {
      const theirs = clearedThen(steps);
      if (!theirs || !every(theirs.lead)) return null;
      const carried = goalWords(theirs.rest).filter((word) => !ABOUT_THE_SCREEN.has(word) && !WINDOW_WORDS.test(word)).some((word) => hasWord(text.toLowerCase(), word));
      split = { lead: theirs.lead, rest: restOfTheirs(text, names) || (carried ? theirs.rest : '') };
    }
    led = { said: gist(said), at: now() };
    return split;
  }

  /**
   * The conversation's steps with the user's own verb for windows: "minimize all my windows and open Notes" put as
   * "Hide all open windows, then open Notes" minimizes them, and "hide Spotify" put as "minimize Spotify" hides it.
   * Only how, never what: every window for every window, an app's for an app's, the brain's choice of app kept.
   */
  function ownVerbs(said, text, steps, apps) {
    if (!said || gist(said) === gist(text) || !steps.some((step) => step.kind === 'minimize' && (step.all || step.app))) return steps;
    const theirs = parseSequence(said, { apps: apps.flatMap((app) => app.names), platform, talking: true }).filter((step) => step.kind === 'minimize');
    if (!theirs.length) return steps;
    return steps.map((step) => {
      if (step.kind !== 'minimize' || (!step.all && !step.app)) return step;
      const same = step.all ? theirs.find((their) => their.all) : theirs.find((their) => their.app === step.app) || theirs.find((their) => !their.all);
      if (!same?.how || same.how === step.how) return step;
      log('voice: their own verb for the windows:', same.how);
      return { ...step, how: same.how };
    });
  }

  /** What the conversation's words ask after the windows: cut as the matcher cuts, or after the part about them. */
  function restOfTheirs(text, names) {
    const split = clearedThen(parseSequence(text, { apps: names, platform, talking: true }));
    if (split) return split.rest;
    // All of what's after the clearing, windows named in it or not ("…, then open a new Finder window and select…").
    for (const join of text.matchAll(/,?\s+(?:and\s+then|then|and)\s+/gi)) {
      const after = text.slice(join.index + join[0].length).trim();
      if (CLEARING.test(text.slice(0, join.index))) return after;
    }
    return '';
  }

  /** The words after windows put away (clearedThen), which runSentence does as a sentence of their own; else null. */
  async function restAfterClearing(text) {
    const names = (await freshApps()).flatMap((app) => app.names);
    return clearedThen(parseSequence(text, { apps: names, platform, talking: true }))?.rest ?? null;
  }

  /**
   * Whether a sentence should ask before it's done, having been overheard. What goes to the assistant doesn't: it
   * asks for itself, at the step that needs it. Windows put away and then words of their own: those words are judged
   * as said alone, since they're done as their own sentence ("minimize everything and text mom hi" sends a text).
   */
  async function riskyWords(text) {
    // A text sent or a reply is something said for them: with other people's words in play, it's asked first.
    if (['send', 'reply'].includes(messageIntent(text)?.op)) return true;
    // Search routing supplies its own approval before any interaction.
    if (assistant?.canResearch?.(text)) return false;
    const taught = learned ? await learned.phrase(text).catch(() => null) : null;
    const names = (await freshApps()).flatMap((app) => app.names);
    const unknown = (steps) => steps.some((step) => step.kind === 'unknown');
    let steps = parseSequence(taught?.say ?? text, { apps: names, platform, talking: !taught });
    const split = taught ? null : clearedThen(steps);
    if (split) return riskyWords(split.rest);
    // Words that stand for a command risk what it does.
    const alias = !taught && unknown(steps) && learned ? await learned.aliasFor(text).catch(() => null) : null;
    if (alias) steps = parseSequence(alias.does, { apps: names, platform, talking: true });
    if (unknown(steps)) return false;
    return steps.some((step) => asksFirst(step, { platform, listed: (app) => !!matchApp(app, names) }));
  }

  return {
    /**
     * Read the apps while the user talks, so the command needn't wait for them. `screen`: what's said looks like work
     * on the screen, so its first read is got ready too (readScreenAhead), at most once every few seconds.
     */
    prepare({ screen = false } = {}) {
      catalog = { at: Date.now(), apps: readCatalog() };
      if (screen) readScreenAhead();
    },
    /**
     * @param {string} text
     * @param {{talking?:boolean, said?:string, where?:'computer'|'browser'}} [context]  talking: said in conversation (parseCommand);
     *   said: the user's own words, when `text` is the conversation's command for them. When that command
     *   works, the words stand for it from then on, if they can (learned.js aliasable).
     *   where: where the conversation chose to have it done, when it chose: the computer's own apps, or the
     *   browser. Without it the command's own words say (route.js), and only then what's in front.
     *   ways: how the user likes things done (ways.js lines): the assistant and Chrome go by them without asking.
     *   An outcome's `chose` is what they answered when asked on the way: [{about, choice}], for ways to keep.
     *   An outcome not done may have `did`: what it got done before it stopped, in plain words (done-so-far.js).
     * @returns {Promise<{steps:object[], outcome:{ok:boolean, text:string, did?:string[]}|null, did?:string[]}>} null: nothing
     *   to say; `did` beside a null one: the task was called off after doing that much
     */
    async run(text, context = {}) {
      const mine = ++generation;
      const done = await runSentence(text, 0, { ...context, runGeneration: mine });
      // Called off by the next command: what it had got done by then still goes back (done-so-far.js), as for a cancel.
      if (mine !== generation) return { steps: [], outcome: null, ...(done?.did?.length ? { did: done.did } : {}) };
      const { said } = context;
      // Teaching and forgetting are done once: words for them stand for nothing.
      const once = done.steps.some((step) => step.kind === 'teach' || step.kind === 'forget');
      if (learned && said && done.outcome?.ok && !once && !done.steps.some((step) => step.kind === 'research')) {
        // The user's words, reworded into a command that worked. Or the command's own words, when only Chrome or the
        // assistant could do it and no way was learned for them: else the next time they'd wait on the talking model.
        const same = gist(said) === gist(text);
        const unknown = done.steps.some((step) => step.kind === 'unknown');
        if (!same || (unknown && !(await learned.find(said).catch(() => null)))) {
          const kept = await learned.alias(said, text, { same }).catch((err) => ({ saved: false, why: err.message }));
          // Words refused for holding a secret aren't written down here either: the command's half may be the secret itself.
          const what = kept.why?.startsWith('it holds') ? [] : [JSON.stringify(said), '→', JSON.stringify(text)];
          log('learned:', ...what, kept.saved ? (kept.known ? 'again' : 'new') : `not kept (${kept.why})`);
        }
      }
      return done;
    },
    /** Whether a sentence is one Jester can do with no model. Does nothing, and stops nothing running. */
    async knows(text) {
      if (assistant?.canResearch?.(text)) return true;
      // "Again", "more" a moment after a scroll or the volume: that once more.
      if (quickFresh() && repeatWords(text)) return true;
      // "Keep going", with a task just failed to go on with: its own, not the talking model's to make something of.
      if (againOf(text)) return true;
      // "Cancel that", "forget that" with no task at work: what was just done, taken back, by the conversation.
      if (TAKES_BACK.test(text) && !assistant?.running) return false;
      if (learned && (await learned.phrase(text).catch(() => null))) return true;
      if (scripts?.match(text)) return true;
      const apps = (await freshApps()).flatMap((app) => app.names);
      if (!parseSequence(text, { apps, platform, talking: true }).some((step) => step.kind === 'unknown')) return true;
      if (!learned) return false;
      // A way learned for these words, or the command they stand for.
      return !!((await learned.find(text).catch(() => null)) || (await learned.aliasFor(text).catch(() => null)));
    },
    /** Whether a sentence should ask before it's done, having been overheard (riskyWords). */
    async risky(text) {
      return riskyWords(text);
    },
    /**
     * The steps of the user's scripts a sentence runs, when one of them has "Ask first" on: said aloud, it's asked
     * before it's done, whoever said it (scripts.js). A taught phrase asks for what it stands for.
     * @returns {Promise<object[]|null>} the steps, or null when nothing needs asking
     */
    async scriptsAsk(text) {
      if (!scripts) return null;
      const taught = learned ? await learned.phrase(text).catch(() => null) : null;
      // Windows put away and then words of their own, which no script has whole: those words are a sentence of their
      // own (runSentence), and run a script as said alone.
      const words = taught?.say ?? (scripts.match(text) ? text : ((await restAfterClearing(text)) ?? text));
      // Words no phrase fits are worked out as running them will (resolve remembers it, so it's asked once): what
      // only the model could tell was "unlock the front door" asks first all the same.
      const found = scripts.match(words) || (scripts.mentions(words) ? await scripts.resolve(words).catch(() => null) : null);
      return found && scripts.asksFirst(found.steps) ? found.steps : null;
    },
    /**
     * A quick action done some other way (a gesture's, through dispatch.js): kept, so "again" said a moment later does
     * it once more. `plan`: dispatch's, for the scroll's size.
     */
    quickDone(action, plan = null) {
      noteAction(action, plan);
    },
    /** Moves a window, as the assistant's place asks: {app?, pid?, name?, where, screen}. */
    async place(request) {
      return placeWindow(request, await readCatalog());
    },
    /** Several windows put side by side or in the corners (arrange). */
    arrange,
    /** Opens an app (or brings it forward) and waits for it in front: the assistant's open_app. */
    /**
     * Whether an app is open, for show mode (agent/host.js bring): one that's running is brought forward without a
     * word, one that isn't is asked about first (the user, 2026-12-17). `missing`: no app by that name is installed.
     * @returns {Promise<{name:string, running:boolean, missing?:true}>}
     */
    async appState(name) {
      const apps = await readCatalog();
      const match = matchApp(name, apps.flatMap((app) => app.names));
      if (!match) return { name: String(name), running: false, ...(mac ? { missing: true } : {}) };
      return { name: match, running: !!findApp(apps, match)?.running };
    },

    async openApp(name) {
      const apps = await readCatalog();
      const match = matchApp(name, apps.flatMap((app) => app.names));
      // `missing`: there's no such app, which no second look at the screen can change (agent/executor.js).
      if (!match && mac) return { ...bad(`No app called “${name}” is installed.`), missing: true };
      try {
        const opened = await perform({ kind: 'open', app: match || name, heard: String(name).toLowerCase() }, apps);
        if (!(await cameToFront(opened.front, opened))) return bad(`${opened.front[0]} didn’t come to the front${await whyBehind()}.`);
        await wait(SETTLE_MS);
        return ok(opened.text);
      } catch (err) {
        return bad(`Couldn’t open ${name}: ${err.message}`);
      }
    }
  };
}

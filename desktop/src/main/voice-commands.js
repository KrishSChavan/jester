/**
 * What a spoken sentence asks the computer to do, without a model: the
 * everyday commands — volume, media, apps, windows, tabs, desktops, typing,
 * keys, clicks — matched locally, as the extension matches its quick commands.
 * Anything else is `unknown`, for the assistant (phase 6).
 *
 * Pure: the transcript and the installed apps come in, a command comes out
 * (parseSequence: one per step, for "open Notes and write hello"):
 *   { kind: 'action', action }          an ACTIONS id, done by dispatch.js
 *   { kind: 'volume', level }           0–100
 *   { kind: 'setting', setting, to, by? }   the computer's own (system-settings.js): brightness, volume, mute,
 *                                       dark mode, Night Shift, screen, screen saver, lock, battery
 *   { kind: 'open' | 'quit', app, heard }
 *   { kind: 'minimize', app, heard, how }   how 'minimize': the app's windows to the Dock ("minimize Spotify"); 'hide':
 *                                       the app hidden ("hide Spotify"); app null: the window in front ("minimize this")
 *   { kind: 'minimize', all: true, how }   every window put away, for the desktop: to the Dock ("minimize all my
 *                                       windows"), or hidden ("hide everything", "clear my screen")
 *   { kind: 'new', item }               note, email, message, reminder, event, document
 *   { kind: 'type', text }
 *   { kind: 'press', key, modifiers, label? }   label: what the keys do ("Undo")
 *   { kind: 'click', button, count }
 *   { kind: 'scroll', way, size?, pages?, amount }   how far said: "a bit", "three times", "half a page" (parseScroll)
 *   { kind: 'play', query, service, mine? }    service: spotify | youtube | null (the default); mine: "my …", the
 *                                       user's own, to be found among their things, not searched (own-things.js)
 *   { kind: 'search', query, site }     site: web | youtube | spotify
 *   { kind: 'shortcut', name }          a Shortcuts shortcut (macOS)
 *   { kind: 'place', app, heard, where, screen }   a window moved: where left | right | a corner (top-left…) | top | bottom | full |
 *                                       center | fullscreen, screen current | laptop | monitor | other;
 *                                       app null: the window in front
 *   { kind: 'teach', phrase, then }     "when I say <phrase>, <then>": the user's own command
 *   { kind: 'forget', phrase }          a taught phrase (or a learned task) forgotten
 *   { kind: 'jester', op }              Jester's own: calibrate, settings, sleep, controls, checkup
 *   { kind: 'cancel' } · { kind: 'unknown', text }
 */

import { ownedPhrase } from './own-things.js';
import { timedWords } from './timed-words.js';

const UNITS = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve', 'thirteen', 'fourteen', 'fifteen', 'sixteen', 'seventeen', 'eighteen', 'nineteen'];
const TENS = { twenty: 20, thirty: 30, forty: 40, fifty: 50, sixty: 60, seventy: 70, eighty: 80, ninety: 90 };

/** "thirty five", "35", "a hundred", "100%" → a number, or null. */
export function numberFrom(text) {
  const words = String(text).toLowerCase().replace(/%/g, ' ').replace(/-/g, ' ').trim().split(/\s+/).filter((word) => word && word !== 'percent' && word !== 'and');
  if (words.length === 1 && /^\d+$/.test(words[0])) return Number(words[0]);
  if (!words.length) return null;
  let total = 0;
  for (const word of words) {
    if (UNITS.includes(word)) total += UNITS.indexOf(word);
    else if (TENS[word]) total += TENS[word];
    else if (word === 'hundred') total = (total || 1) * 100;
    else if (word === 'a' || word === 'an') continue;
    else return null;
  }
  return total;
}

/** Jaro–Winkler similarity, 0–1: forgiving of the letters speech gets wrong. */
export function jaroWinkler(a, b) {
  if (a === b) return 1;
  if (!a || !b) return 0;
  const window = Math.max(0, Math.floor(Math.max(a.length, b.length) / 2) - 1);
  const matchedA = new Array(a.length).fill(false);
  const matchedB = new Array(b.length).fill(false);
  let matches = 0;
  for (let i = 0; i < a.length; i++) {
    for (let j = Math.max(0, i - window); j < Math.min(b.length, i + window + 1); j++) {
      if (matchedB[j] || a[i] !== b[j]) continue;
      matchedA[i] = matchedB[j] = true;
      matches += 1;
      break;
    }
  }
  if (!matches) return 0;
  let k = 0;
  let transpositions = 0;
  for (let i = 0; i < a.length; i++) {
    if (!matchedA[i]) continue;
    while (!matchedB[k]) k += 1;
    if (a[i] !== b[k]) transpositions += 1;
    k += 1;
  }
  const jaro = (matches / a.length + matches / b.length + (matches - transpositions / 2) / matches) / 3;
  let prefix = 0;
  while (prefix < 4 && a[prefix] === b[prefix]) prefix += 1;
  return jaro + prefix * 0.1 * (1 - jaro);
}

const plainName = (text) => String(text).toLowerCase().replace(/^the\s+/, '').replace(/\s+app$/, '').trim();
const squash = (text) => plainName(text).replace(/[^a-z0-9]/g, '');
/** How alike a heard name must be to an app's: "spot of fire" still finds Spotify. */
const APP_MATCH = 0.82;

/** What may follow an app's name and still be only its name, squashed: "Notes please", "Spotify for me now". */
const POLITE_TAIL = /^(?:please|now|forme|up|again|thanks|thankyou|quickly|realquick|app|application|window)*$/;

/** How well a heard name fits an app's: the whole name, its start, its last words, or near enough. */
function nameScore(heard, name) {
  const wanted = squash(heard);
  const candidate = squash(name);
  if (!wanted || !candidate) return 0;
  if (candidate === wanted) return 2;
  // "Spotify and play Gunna" is two steps, not a long way of saying Spotify.
  if (/\b(?:and|then)\b/.test(plainName(heard))) return 0;
  if (wanted.length >= 3 && candidate.startsWith(wanted)) return 1.5;
  // The app's name and a word of politeness is the app. Its name and more to do isn't: "TextEdit, make a new
  // document" opened TextEdit and dropped the rest, saying it was done (2026-11-14), where the whole is the
  // assistant's.
  if (wanted.startsWith(candidate)) return POLITE_TAIL.test(wanted.slice(candidate.length)) ? 1.5 : 0;
  // "chrome" for Google Chrome, "settings" for System Settings, "word" for Microsoft Word.
  if (` ${plainName(name).replace(/[^a-z0-9]+/g, ' ')}`.endsWith(` ${plainName(heard).replace(/[^a-z0-9]+/g, ' ')}`)) return 1.3;
  return jaroWinkler(wanted, candidate);
}

/** The app a heard name means, or null. `apps`: names, e.g. "Visual Studio Code". */
export function matchApp(heard, apps = []) {
  let best = null;
  for (const name of apps) {
    const score = nameScore(heard, name);
    if (score >= APP_MATCH && (!best || score > best.score || (score === best.score && name.length < best.name.length))) best = { name, score };
  }
  return best?.name || null;
}

const MODIFIER_WORDS = { command: 'cmd', cmd: 'cmd', control: 'ctrl', ctrl: 'ctrl', option: 'alt', alt: 'alt', shift: 'shift', function: 'fn', fn: 'fn', windows: 'win', win: 'win', super: 'win' };
const KEY_WORDS = {
  enter: 'enter', return: 'enter', escape: 'escape', esc: 'escape', tab: 'tab', space: 'space', spacebar: 'space',
  backspace: 'backspace', delete: 'backspace', home: 'home', end: 'end', up: 'up', down: 'down', left: 'left', right: 'right',
  comma: 'comma', period: 'period', dot: 'period', slash: 'slash', backslash: 'backslash', semicolon: 'semicolon',
  quote: 'quote', apostrophe: 'quote', minus: 'minus', dash: 'minus', hyphen: 'minus', equals: 'equal', equal: 'equal',
  grave: 'grave', backtick: 'grave'
};
const TWO_WORD_KEYS = { 'page up': 'pageup', 'page down': 'pagedown', 'forward delete': 'delete', 'left bracket': 'leftbracket', 'right bracket': 'rightbracket' };

/** "command shift four", "control c", "page down", "f five" → { key, modifiers }, or null. */
export function spokenKeys(text) {
  let words = String(text).toLowerCase().replace(/[.,!?]/g, ' ').replace(/[+-]/g, ' ').trim().split(/\s+/).filter(Boolean);
  words = words.filter((word) => !['the', 'key', 'keys', 'arrow', 'and', 'plus'].includes(word));
  const modifiers = [];
  while (words.length && MODIFIER_WORDS[words[0]]) {
    const modifier = MODIFIER_WORDS[words.shift()];
    if (!modifiers.includes(modifier)) modifiers.push(modifier);
  }
  const rest = words.join(' ');
  if (!rest) return null;
  let key = TWO_WORD_KEYS[rest] || KEY_WORDS[rest] || null;
  if (!key && /^[a-z0-9]$/.test(rest)) key = rest;
  if (!key && /^letter [a-z]$/.test(rest)) key = rest.at(-1);
  if (!key && UNITS.slice(0, 10).includes(rest)) key = String(UNITS.indexOf(rest));
  const fn = rest.match(/^f ?(\w+)$/);
  if (!key && fn) {
    const n = numberFrom(fn[1]);
    if (n >= 1 && n <= 20) key = `f${n}`;
  }
  return key ? { key, modifiers } : null;
}

const action = (id) => ({ kind: 'action', action: id });
const press = (label, key, ...modifiers) => ({ kind: 'press', key, modifiers, label });
/** ⌘ on a Mac, Ctrl elsewhere: the key the editing shortcuts share. */
const primary = (platform) => (platform === 'darwin' ? 'cmd' : 'ctrl');
const TO = '(?:(?:go|switch|move) to )?(?:the )?';

/**
 * "Check everything", "run a checkup", "is everything working": his checkup of every piece (doctor.js), the user's
 * words, 2026-12-17. Whole sentences only (after normalize): "check everything in my inbox" isn't this.
 */
export const CHECKUP = /^(?:(?:go ahead and|now) )?(?:check (?:on )?everything(?: (?:out|over|for me|is working|works|is ok(?:ay)?))?|(?:run|do|give (?:me|yourself)) (?:a |an |the |your |my )?(?:full |quick |system |self )?(?:check ?up|health ?check|self ?check|diagnostics?|system check)(?: on (?:yourself|everything))?|(?:is|are) everything (?:working|ok(?:ay)?|alright|all right|fine|good|set up right)(?: (?:with you|on your end|right now))?|(?:is|are) (?:all|everything) of you working|check yourself(?: out)?)$/;

/** Fixed commands, matched against the whole normalised sentence; `make(platform, match)`. */
const PHRASES = [
  // "Stop, stop", "cancel that", "abort": the whole sentence only, so "stop the music" is the music's.
  [/^(?:(?:no|wait|just|oh|ok|okay) )*(?:stop(?: (?:it|that|now|everything))?|cancel(?: (?:it|that|this|everything))?|abort|halt|never ?mind(?: that)?|nothing|forget (?:it|that))(?: (?:stop|cancel(?: (?:it|that))?|abort|halt))*(?: (?:now|then|already))?$/, () => ({ kind: 'cancel' })],
  [/^(?:open |show )?(?:the )?jester(?:'s)? settings$/, () => ({ kind: 'jester', op: 'settings' })],
  // His Controls window: the user's scripts (scripts.js). "Open control center" is the Mac's, not this.
  [/^(?:open|show|bring up|pull up)(?: me)? (?:my |the |jester(?:['’]s)? )?controls(?: window)?$/, () => ({ kind: 'jester', op: 'controls' })],
  // His checkup (doctor.js): the whole sentence only, so "check everything in my inbox" stays his model's.
  [CHECKUP, () => ({ kind: 'jester', op: 'checkup' })],
  // Jester's own sleep, before "go to" takes it for an app. The computer's isn't this.
  [/^(?:go (?:back )?to sleep|sleep(?: now)?|go to bed|take a nap|put (?:jester|yourself) to sleep|pause (?:jester|yourself))$/, () => ({ kind: 'jester', op: 'sleep' })],
  // Volume
  [/^(?:turn |set )?(?:the )?volume up$|^turn (?:it |the volume |the sound )?up(?: the (?:volume|sound))?$|^louder$/, () => action('VOLUME_UP')],
  [/^(?:turn |set )?(?:the )?volume down$|^turn (?:it |the volume |the sound )?down(?: the (?:volume|sound))?$|^(?:quieter|softer)$/, () => action('VOLUME_DOWN')],
  [/^(?:max(?:imum)?|full) volume$/, () => ({ kind: 'volume', level: 100 })],
  // Said which way on a Mac, where it can be: the mute key only flips it, so "unmute" muted what wasn't.
  [/^(un)?mute(?: (?:the |my |this )?(?:sound|volume|audio|computer|mac|macbook|laptop|speakers?))?$/, (platform, found) => (platform === 'darwin' ? { kind: 'setting', setting: 'mute', to: found[1] ? 'off' : 'on' } : action('MUTE_TOGGLE'))],
  // Media
  [/^(?:play|pause|resume|stop)(?: (?:the )?(?:music|song|video|playback|track))$|^(?:play|pause|resume)$|^play (?:some |my )music$/, () => action('PLAY_PAUSE')],
  [/^(?:next|skip)(?: (?:the |this )?(?:song|track))?$|^skip (?:this|the) (?:song|track)$/, () => action('MEDIA_NEXT')],
  [/^(?:previous|last)(?: (?:song|track))?$|^go back (?:a|one) (?:song|track)$/, () => action('MEDIA_PREV')],
  // Tabs and windows, before "open"/"close" take the rest
  [/^(?:open )?(?:a )?new tab$/, () => action('TAB_NEW')],
  [/^close (?:this |the )?tab$/, () => action('TAB_CLOSE')],
  [/^reopen (?:the )?(?:last |closed )*tab$/, () => action('TAB_REOPEN')],
  [new RegExp(`^${TO}next tab$`), () => action('TAB_NEXT')],
  [new RegExp(`^${TO}previous tab$`), () => action('TAB_PREV')],
  [/^(?:open )?(?:a )?new window$/, (platform) => press('New window', 'n', primary(platform))],
  [/^close (?:this |the )?window$/, (platform) => (platform === 'darwin' ? press('Close window', 'w', 'cmd') : press('Close window', 'f4', 'alt'))],
  [/^(?:go |enter |make it |toggle )?full ?screen$/, () => action('FULLSCREEN_TOGGLE')],
  [/^(?:exit|leave|get out of) full ?screen$/, () => action('EXIT_FULLSCREEN')],
  // Editing, in any app
  [/^undo(?: that)?$/, (platform) => press('Undo', 'z', primary(platform))],
  [/^redo(?: that)?$/, (platform) => (platform === 'darwin' ? press('Redo', 'z', 'cmd', 'shift') : press('Redo', 'y', 'ctrl'))],
  [/^copy(?: (?:that|this|it))?$/, (platform) => press('Copy', 'c', primary(platform))],
  [/^paste(?: (?:that|this|it))?$/, (platform) => press('Paste', 'v', primary(platform))],
  [/^cut(?: (?:that|this|it))?$/, (platform) => press('Cut', 'x', primary(platform))],
  [/^select (?:all|everything)$/, (platform) => press('Select all', 'a', primary(platform))],
  [/^save(?: (?:this|it|the file))?$/, (platform) => press('Save', 's', primary(platform))],
  [/^find(?: (?:on |in )?(?:this |the )?page)?$/, (platform) => press('Find', 'f', primary(platform))],
  [/^(enter|return|escape|backspace|delete)$/, (_platform, found) => ({ kind: 'press', ...spokenKeys(found[1]) })],
  // Pages
  [/^(?:go )?back$/, () => action('HISTORY_BACK')],
  [/^(?:go )?forward$/, () => action('HISTORY_FORWARD')],
  [/^(?:reload|refresh)(?: (?:the |this )?page)?$/, () => action('RELOAD')],
  [/^scroll up(?: (?:more|some more|further))?$/, () => action('SCROLL_UP')],
  [/^scroll down(?: (?:more|some more|further))?$/, () => action('SCROLL_DOWN')],
  [/^(?:go |scroll |jump )?(?:to )?(?:the )?top(?: of the page)?$/, () => action('PAGE_TOP')],
  [/^(?:go |scroll |jump )?(?:to )?(?:the )?bottom(?: of the page)?$/, () => action('PAGE_BOTTOM')],
  // The desktop: the system's own Show Desktop, which saying it again undoes. "Clear my screen" hides apps (ALL_WINDOWS).
  [/^(?:show|go to) (?:me )?(?:the |my )?desktop$/, () => action('SHOW_DESKTOP')],
  [/^mission control$|^show (?:me )?(?:all )?(?:the |my )?windows$|^task view$/, () => action('SHOW_ALL_WINDOWS')],
  [new RegExp(`^${TO}next desktop$|^desktop (?:to the )?right$`), () => action('DESKTOP_RIGHT')],
  [new RegExp(`^${TO}previous desktop$|^desktop (?:to the )?left$`), () => action('DESKTOP_LEFT')],
  [/^(?:take |grab )?(?:a )?screen ?shot$/, () => action('SCREENSHOT')],
  [/^lock(?: (?:the |my )?(?:screen|computer|mac|laptop|pc))?$/, (platform) => (platform === 'darwin' ? { kind: 'setting', setting: 'lock', to: 'on' } : action('LOCK_SCREEN'))],
  [new RegExp(`^${TO}next (?:app|window)$|^switch (?:apps?|windows?)$`), () => action('APP_NEXT')],
  [new RegExp(`^${TO}(?:previous|last) (?:app|window)$`), () => action('APP_PREV')],
  // The pointer
  [/^(?:left )?click(?: (?:here|that|it|this))?$/, () => ({ kind: 'click', button: 'left', count: 1 })],
  [/^double click(?: (?:here|that|it|this))?$/, () => ({ kind: 'click', button: 'left', count: 2 })],
  [/^right click(?: (?:here|that|it|this))?$/, () => ({ kind: 'click', button: 'right', count: 1 })],
  [/^calibrate(?: (?:my |the )?(?:eyes|pointer|cursor))?$/, () => ({ kind: 'jester', op: 'calibrate' })]
];

/** A plain "scroll down" is three of these: "a bit" is one, "a lot" eight (as Freefall measures them). */
const SCROLL_NOTCHES = 3;
const MOST_SCROLLS = 20;
const MOST_PAGES = 10;
const SCROLL_BIT = /^(?:a (?:little |tiny |wee )?bit|a little|(?:just )?a (?:tad|touch|smidge)|slightly|just a (?:little|bit))$/;
const SCROLL_LOT = /^(?:a lot|lots|a bunch|a ton|loads|way more)$/;
const TIMES_WORDS = { once: 1, twice: 2, thrice: 3 };
/** "A page", "two pages", "one full screen": how many. */
const PAGES = /^(a|an|one|\w+(?: \w+)?|\d{1,2}) (?:full |whole |entire )?(?:pages?|screens?(?:ful)?)$/;
const HALF_PAGE = /^half (?:a |of a |the )?(?:page|screen)$/;

/** How far a scroll goes, said after (or before) its way: `{size}` in plain scrolls, or `{pages}`. Only the wheel's "scroll" takes a size. */
function scrollAmount(rest, verb) {
  const said = rest.replace(/^by /, '');
  if (HALF_PAGE.test(said)) return { pages: 0.5, amount: 'half a page' };
  const paged = said.match(PAGES);
  if (paged) {
    const count = ['a', 'an', 'one'].includes(paged[1]) ? 1 : numberFrom(paged[1]);
    if (!(count >= 1 && count <= MOST_PAGES)) return null;
    return { pages: count, amount: count === 1 ? 'a page' : `${count} pages` };
  }
  if (verb !== 'scroll') return null;
  if (SCROLL_BIT.test(said)) return { size: 1 / SCROLL_NOTCHES, amount: 'a bit' };
  if (SCROLL_LOT.test(said)) return { size: 8 / SCROLL_NOTCHES, amount: 'a lot' };
  // "Three times", "twice", "5": that many plain scrolls. "Five notches": that many of a third of one.
  const notches = said.match(/^(\w+(?: \w+)?) (?:notches|steps|clicks|ticks)$/);
  if (notches) {
    const count = numberFrom(notches[1]);
    return count >= 1 && count <= MOST_SCROLLS * SCROLL_NOTCHES ? { size: count / SCROLL_NOTCHES, amount: `${count} notches` } : null;
  }
  const times = said.match(/^(\w+(?: \w+)?) times?$|^(once|twice|thrice|\d{1,2})$/);
  if (!times) return null;
  const count = TIMES_WORDS[times[2]] ?? numberFrom(times[1] || times[2]);
  if (!(count >= 1 && count <= MOST_SCROLLS)) return null;
  return { size: count, amount: count === 1 ? '' : `${count} times` };
}

/**
 * Scrolling said with how far, done with no model: "scroll down a bit", "scroll up a lot", "scroll down three times",
 * "page down", "scroll down half a page", "go up two pages", "a page down", "another page".
 * `{kind:'scroll', way, size?, pages?, amount}`: size in plain scrolls (osPlan's SCROLL_*), pages of the front window
 * (voice-runner.js measures it); `way` '' for "another page", which goes the way the last scroll went. A plain "scroll
 * down" is SCROLL_DOWN, as it always was. Before 2026-12-17 every one of these went to the model, with a screen read.
 */
export function parseScroll(text) {
  const another = text.match(/^(?:scroll )?(?:another|one more)(?: full| whole)? (?:page|screen)(?: (up|down))?$/);
  if (another) return { kind: 'scroll', way: another[1] || '', pages: 1, amount: 'another page' };
  const key = text.match(/^page (up|down)$/);
  if (key) return { kind: 'scroll', way: key[1], pages: 1, amount: 'a page' };
  const after = text.match(/^(?:(scroll|go|move) )?(up|down) (.+)$/);
  const before = text.match(/^(?:(scroll|go|move) )?(.+?) (up|down)$/);
  const found = after ? { verb: after[1], way: after[2], rest: after[3] } : before ? { verb: before[1], way: before[3], rest: before[2] } : null;
  if (!found) return null;
  const how = scrollAmount(found.rest, found.verb);
  return how ? { kind: 'scroll', way: found.way, ...how } : null;
}

/**
 * "Again", "keep going", "more", "a little more": the last quick thing (a scroll, the volume, the next tab) once more,
 * at half its size for "a little more". Whether there is one, recent enough, is voice-runner.js's to say. Not
 * "continue": that goes on with a task (voice-runner.js's AGAIN), never a scroll.
 * @returns {{scale:number}|null}
 */
export function repeatWords(transcript) {
  const text = normalize(transcript);
  if (/^(?:again|(?:do (?:it|that) )?(?:once|one more time)(?: more)?|once more|one more|go again|do (?:it|that) again|keep (?:going|scrolling|it going)|keep scrolling (?:up|down)|(?:scroll )?(?:some )?more|more more)$/.test(text)) return { scale: 1 };
  if (/^(?:just )?(?:a )?(?:little|tiny|wee|bit|tad|touch)(?: bit)? more$|^a bit more$|^(?:just )?a (?:little|tiny) bit more$/.test(text)) return { scale: 0.5 };
  return null;
}

/** What a browser's page keys do — ⌘R, ⌘[, ⌘T, ⌘F — elsewhere is something else: Run in Xcode, Reply in Mail. */
const BROWSER_ONLY_ACTIONS = new Set(['RELOAD', 'HISTORY_BACK', 'HISTORY_FORWARD', 'TAB_NEW', 'TAB_REOPEN']);
/** Whether a step is a browser's page key, to be pressed only with a browser in front. */
export const browserOnly = (step) => (step?.kind === 'action' && BROWSER_ONLY_ACTIONS.has(step.action)) || (step?.kind === 'press' && step.label === 'Find');

const BROWSER_NAMES = /^(?:(?:google )?chrome|chromium|(?:microsoft )?edge|msedge|(?:mozilla )?firefox|safari|arc|brave(?: browser)?|opera(?: gx)?|vivaldi|orion|zen(?: browser)?|dia|comet|duckduckgo|sigmaos|thorium|librewolf|waterfox|floorp|tor browser|yandex|whale)(?:\s.*)?$/;
/** Whether an app (as the driver or the app list names it) is a web browser: "Google Chrome Canary", "msedge.exe", "Arc". */
export function isBrowser(app) {
  const name = String(app ?? '').trim().toLowerCase().replace(/\.(?:exe|app)$/, '').trim();
  return !!name && BROWSER_NAMES.test(name);
}

/**
 * The computer's own settings, said any of the ways people say them (system-settings.js does them): "set the display
 * brightness on this Mac to 10 percent", "turn the brightness down to 10%", "dim the screen", "the screen is too
 * bright", "turn on dark mode", "switch to light mode", "night shift off", "turn off the screen", "start the screen
 * saver", "lock my Mac", "how much battery do I have". 2026-12-05: the first of those, from his brain on the server,
 * was a task for the screen, and failed behind the screen saver.
 *
 * Every word has to be one these settings use, or padding ("on this Mac", "please"): "dim the bedside lights" and
 * "turn the projector volume down" name something else (the user's own scripts), so they're not taken here.
 * @param {string} text  normalized (normalize)
 * @returns {{kind:'setting', setting:string, to:number|string, by?:number}|null}
 */
export function parseSetting(text) {
  // For later ("dark mode on at 9", "lock my Mac in 5"): not done now. His model says what it can do instead.
  if (timedWords(text)) return null;
  const words = String(text).replace(/%/g, ' percent ').replace(/['’]s\b/g, '').replace(/['’]/g, '').split(/\s+/).filter(Boolean);
  if (!words.length) return null;
  const said = ` ${words.join(' ')} `;
  const has = (pattern) => pattern.test(said);
  const any = (set) => words.some((word) => set.has(word));
  const asked = SETTING_QUESTIONS.has(words[0]);
  /** The computer or its screen said in so many words: "on my Mac", "the screen". */
  const device = any(DEVICE_WORDS);
  let setting = '';
  if (has(/ (?:dark|light) (?:mode|theme|appearance) /)) setting = 'dark_mode';
  else if (has(/ night ?shift /)) setting = 'night_shift';
  else if (has(/ screen ?savers? /)) setting = 'screen_saver';
  else if (has(/ battery /)) setting = 'battery';
  else if (any(BRIGHTNESS_WORDS)) setting = 'brightness';
  else if (has(/ volume /) || any(LOUDNESS_WORDS)) setting = 'volume';
  else if (words[0] === 'lock') setting = 'lock';
  else if (has(/ (?:screen|display|monitor)s? /) && has(/ (?:off|on|sleep|asleep|wake) /)) setting = 'screen';
  else return null;
  // Its own words and padding only: "dim the light" is the lights', never the screen's.
  const own = SETTING_OWN[setting];
  if (!words.every((word) => SETTING_WORDS.has(word) || own.has(word) || /^\d+$/.test(word) || NUMBER_WORDS.has(word))) return null;
  const made = (to, more = {}) => ({ kind: 'setting', setting, to, ...more });
  const off = any(SETTING_OFFS);
  // Said of it, not asked of him: "dark mode is on", "my screen is off" (2026-12-05 review).
  const stated = !asked && any(STATING) && !words.includes('too');
  if (setting === 'battery') return made('');
  // "Lock it" or "lock up" may be a door: the computer or its screen named, and nothing else.
  if (setting === 'lock') return device && words.slice(1).every((word) => LOCK_WORDS.has(word)) ? made('on') : null;
  // "What's on my monitor?" asks what's showing: the screen is turned on or woken only when it's said so.
  if (setting === 'screen') return asked || stated ? null : off || has(/ (?:sleep|asleep) /) ? made('off') : has(/ wake /) || has(/ (?:turn|switch)(?: \w+){0,3} on /) ? made('on') : null;
  if (setting === 'dark_mode' || setting === 'night_shift' || setting === 'screen_saver') {
    // "What is Night Shift?" is a question for his model; "is dark mode on?" is one of the setting.
    if (asked) return words[0] === 'is' || has(/ (?:on|off) $/) ? made('') : null;
    if (stated) return null;
    if (words.includes('toggle')) return made('toggle');
    // "Light mode" is dark mode off, and "turn off light mode" is it on.
    const light = setting === 'dark_mode' && has(/ light (?:mode|theme|appearance) /);
    return made(off !== light ? 'off' : 'on');
  }
  // Brightness and volume. With no screen or computer named, only what always meant this computer ("brighter",
  // "brightness up"; a volume level is the volume command below): "turn down the brightness" or "dim it" may be the
  // user's lights, and "turn the volume down to 20" their projector. Those are their scripts' or his model's.
  if (!device) {
    if (setting === 'brightness' && /^(?:(?:turn (?:the )?)?brightness (up|down)|brighter|dimmer|darker)$/.test(words.join(' '))) return made(/ up$|^brighter$/.test(words.join(' ')) ? 'up' : 'down');
    return null;
  }
  const number = numberIn(words);
  let way = any(SETTING_UPS) ? 'up' : any(SETTING_DOWNS) ? 'down' : '';
  // "Too bright" wants it down; "too dark" or "too dim", up.
  if (words.includes('too')) way = has(/ too (?:bright|loud) /) ? 'down' : has(/ too (?:dark|dim|quiet|soft) /) ? 'up' : way;
  if (number) {
    if (number.value < 0 || number.value > 100) return null;
    const before = words[number.at - 1];
    // "Down to 10" is a level; "up 5", "down by 20" are how far (2026-12-05 review: "volume up 2" set it to 2).
    if (before === 'by' || (way && !['to', 'at'].includes(before))) return way ? made(way, { by: number.value }) : null;
    return made(number.value, screenOf(words));
  }
  if (any(SETTING_HIGHEST) || has(/ all the way up /)) return made(100, screenOf(words));
  if (any(SETTING_LOWEST) || has(/ all the way down /)) return made(0, screenOf(words));
  if (asked) return made('', screenOf(words));
  return way ? made(way, screenOf(words)) : null;
}

/** "The monitor": the screen plugged in, not the laptop's own. */
const screenOf = (words) => (words.includes('monitor') || words.includes('external') ? { screen: 'monitor' } : {});

/** The first number said, from where it starts: "twenty five" is one. */
function numberIn(words) {
  for (let i = 0; i < words.length; i++) {
    if (!/^\d+$/.test(words[i]) && !NUMBER_WORDS.has(words[i])) continue;
    let end = i + 1;
    while (end < words.length && (NUMBER_WORDS.has(words[end]) || words[end] === 'and')) end++;
    const value = numberFrom(words.slice(i, end).join(' '));
    if (value !== null) return { value, at: i };
  }
  return null;
}

const NUMBER_WORDS = new Set([...UNITS, ...Object.keys(TENS), 'hundred']);
const BRIGHTNESS_WORDS = new Set(['brightness', 'bright', 'brighter', 'brightest', 'brighten', 'dim', 'dimmer', 'dimmest', 'darken', 'darker']);
const LOUDNESS_WORDS = new Set(['louder', 'quieter', 'softer']);
const SETTING_UPS = new Set(['up', 'raise', 'increase', 'higher', 'brighter', 'brighten', 'louder', 'boost', 'more']);
const SETTING_DOWNS = new Set(['down', 'lower', 'decrease', 'reduce', 'dim', 'dimmer', 'darker', 'darken', 'quieter', 'softer', 'less', 'drop']);
const SETTING_HIGHEST = new Set(['max', 'maximum', 'full', 'highest', 'brightest', 'loudest']);
const SETTING_LOWEST = new Set(['min', 'minimum', 'lowest', 'dimmest', 'quietest']);
const SETTING_OFFS = new Set(['off', 'disable', 'deactivate', 'stop', 'end', 'exit', 'quit', 'close']);
const SETTING_QUESTIONS = new Set(['what', 'whats', 'how', 'hows', 'is', 'check', 'tell']);
const STATING = new Set(['is', 'are', 'was', 'were']);
const DEVICE_WORDS = new Set(['screen', 'screens', 'display', 'displays', 'monitor', 'computer', 'mac', 'macbook', 'laptop', 'imac', 'pc', 'external']);
const LOCK_WORDS = new Set(['the', 'my', 'this', 'your', 'screen', 'display', 'computer', 'mac', 'macbook', 'laptop', 'imac', 'pc', 'now', 'right']);
const SCREEN_NAMES = ['screen', 'screens', 'display', 'displays', 'monitor'];
/** The words each setting goes by, allowed only for it. */
const SETTING_OWN = Object.fromEntries(Object.entries({
  brightness: [...BRIGHTNESS_WORDS, ...SCREEN_NAMES, 'external'],
  volume: ['volume', 'sound', 'audio', ...LOUDNESS_WORDS],
  dark_mode: ['dark', 'light', 'mode', 'theme', 'appearance', 'into'],
  night_shift: ['night', 'shift', 'nightshift', ...SCREEN_NAMES],
  screen_saver: ['screen', 'saver', 'savers', 'screensaver'],
  battery: ['battery', 'i', 'we', 'much', 'left', 'do', 'have', 'got', 'percentage', 'life', 'status', 'remaining', 'charge', 'charged', 'charging', 'there', 'am', 'on'],
  lock: ['lock', 'up', ...SCREEN_NAMES],
  screen: [...SCREEN_NAMES, 'sleep', 'asleep', 'wake', 'up']
}).map(([setting, list]) => [setting, new Set(list)]));
/** Padding every setting may be said with: its ways, the computer's names, verbs and the like. */
const SETTING_WORDS = new Set([
  ...SETTING_UPS, ...SETTING_DOWNS, ...SETTING_HIGHEST, ...SETTING_LOWEST, ...SETTING_OFFS, ...SETTING_QUESTIONS,
  'computer', 'mac', 'macbook', 'laptop', 'imac', 'pc', 'pro', 'air', 'system',
  'on', 'off', 'toggle', 'start', 'enable', 'activate', 'go',
  'set', 'turn', 'put', 'change', 'make', 'bring', 'adjust', 'switch', 'get', 'keep', 'use',
  'the', 'my', 'this', 'your', 'its', 'it', 'of', 'for', 'in', 'a', 'an', 'to', 'at', 'by', 'be', 'is', 'are', 'and', 'too', 'so',
  'please', 'now', 'right', 'just', 'me', 'some', 'bit', 'little', 'lot', 'tad', 'way', 'all', 'again', 'level', 'percent', 'per', 'cent',
  'can', 'you', 'could', 'would', 'will', 'currently', 'current'
]);

/** What a level can be called besides a number. */
const LEVEL_WORDS = { max: 100, maximum: 100, full: 100, half: 50, off: 0 };

/** "A new note", "new email", "take a note": something new, in the app it belongs to. */
const NEW_ITEM = /^(?:(?:open|create|make|start|write|compose) )?(?:me )?(?:a |an )?new (note|e ?mail|mail|message|text(?: message)?|reminder|(?:calendar )?event|document|doc|file)$|^(?:take|make|create) a (note)$/;
const ITEM_NAMES = { note: 'note', email: 'email', 'e mail': 'email', mail: 'email', message: 'message', text: 'message', 'text message': 'message', reminder: 'reminder', event: 'event', 'calendar event': 'event', document: 'document', doc: 'document', file: 'document' };
const SERVICES = { spotify: 'spotify', youtube: 'youtube', google: 'web', web: 'web', 'the web': 'web', 'the internet': 'web', online: 'web' };

/** What to look for, without the words around it: "a Gunna song" → "gunna". */
function searchTerms(text) {
  return text
    .replace(/^(?:(?:me|some|a|an|the|something|songs?|music|tracks?) (?:by |from )?)+/, '')
    .replace(/ (?:songs?|music|tracks?)$/, '')
    .trim();
}

/** Dictation takes the rest of a sentence, whatever is in it. */
const DICTATION = /^\W*(?:please\s+)?(type|write|say)\b[\s,:]*(.+)$/i;
/** "Write down milk" writes milk: "down" (or "out") is how writing is said, not what's written. "Type down" types it. */
const WRITTEN = (verb, words) => (verb.toLowerCase() === 'write' ? words.replace(/^(?:down|out)\s+(?=\S)/i, '') : words).trim();

/** "When I say focus mode, open Notes and put it on the left": the phrase, then what it does. */
const TEACH = /^\W*(?:(?:ok|okay|hey)\s+)?(?:jester\W+)?when(?:ever)? i say\s+["“']?(.+?)["”']?\s*,\s*(?:(?:then|please|you should)\s+)?(.+?)[.!]*$/i;
/** The same without a comma: where the phrase ends is found by what follows being a command. */
const TEACH_LOOSE = /^\W*(?:(?:ok|okay|hey)\s+)?(?:jester\W+)?when(?:ever)? i say\s+(.+?)[.!]*$/i;
const FORGET = /^(?:forget|delete|remove|unlearn) (?:the |my )?(?:shortcut|command|phrase) (?:called |named |for )?(.+)$|^forget how to (.+)$/;
/** The longest phrase a teach without a comma may have. */
const PHRASE_WORDS = 4;

/** Ways to say where a window goes, or which screen, each made one word. Order matters: "full screen" before "screen". */
const PLACE_WORDS = [
  [/\bfull ?screen\b/g, ' fullscreen '],
  [/\bmaximi[sz]e[ds]?\b|\bfull size\b|\bfill (?:the )?screen\b/g, ' full '],
  [/\b(?:the )?(?:other|another|second|next) (?:screen|monitor|display)\b/g, ' other '],
  [/\b(?:(?:big|bigger|large|larger|external) (?:screen|monitor|display)|external (?:monitor|display)|monitor)\b/g, ' monitor '],
  [/\b(?:laptop|macbook|built ?in)(?: (?:screen|display))?\b|\b(?:small|smaller|little) (?:screen|display)\b/g, ' laptop '],
  [/\b(?:middle|centre)\b/g, ' center '],
  // A corner, said either way round ("the top left corner", "the left bottom"), and a half that isn't a side.
  [/\b(?:top|upper) left\b|\bleft (?:top|upper)\b/g, ' top-left '],
  [/\b(?:top|upper) right\b|\bright (?:top|upper)\b/g, ' top-right '],
  [/\b(?:bottom|lower) left\b|\bleft (?:bottom|lower)\b/g, ' bottom-left '],
  [/\b(?:bottom|lower) right\b|\bright (?:bottom|lower)\b/g, ' bottom-right '],
  [/\b(?:top|upper) half\b/g, ' top-half '],
  [/\b(?:bottom|lower) half\b/g, ' bottom-half ']
];
const WHERE = new Set(['left', 'right', 'full', 'fullscreen', 'center', 'top-left', 'top-right', 'bottom-left', 'bottom-right', 'top-half', 'bottom-half']);
const SCREENS = new Set(['laptop', 'monitor', 'other']);
/** Everything else a placement may say. */
const PLACE_FILLER = new Set(['put', 'move', 'snap', 'throw', 'send', 'place', 'make', 'set', 'open', 'launch', 'drag', 'to', 'on', 'onto', 'in', 'into', 'at', 'over', 'the', 'my', 'of', 'and', 'a', 'side', 'half', 'corner', 'quarter', 'screen', 'window', 'app', 'its']);
const THE_FRONT = new Set(['it', 'this', 'that']);
const PLACE_VERB = /^(?:put|move|snap|throw|send|place|make|maximi[sz]e|center|centre)\b/;
/** A placement's verb and the word straight after it, where an app not running is named on Windows. */
const WIN_PLACE = /^(?:put|move|snap|place|maximi[sz]e|open|launch)\s+(\S+)/;
/** What comes before a thing, not an app: "move the meeting to the right". */
const ARTICLES = new Set(['a', 'an', 'the', 'this', 'that', 'these', 'those', 'my', 'your', 'our', 'his', 'her', 'their', 'its', 'it', 'all', 'some', 'every']);
/** Words of a browser's own commands, never an app to place ("open a new tab on the left"). */
const NOT_APPS = new Set(['new', 'tab', 'tabs', 'window', 'windows', 'page', 'click']);
const nameWords = (name) => plainName(name).replace(/[^a-z0-9]+/g, ' ').trim();

/**
 * The app a heard name is, strictly: its whole name, or its last words
 * ("chrome" for Google Chrome) — never a guess from a few letters or a near
 * spelling, which suits opening an app but not finding one in a sentence.
 */
export function matchAppStrictly(heard, apps = []) {
  const wanted = nameWords(heard);
  if (!wanted) return null;
  const fits = apps.filter((name) => nameWords(name) === wanted || ` ${nameWords(name)}`.endsWith(` ${wanted}`));
  return fits.sort((a, b) => a.length - b.length)[0] || null;
}

/** An app named in full in a sentence, longest name first: it, and the sentence without it. */
function appNamedIn(text, apps) {
  for (const name of [...apps].sort((a, b) => b.length - a.length)) {
    const words = nameWords(name);
    if (words.length < 3 || !` ${text} `.includes(` ${words} `)) continue;
    return { app: name, heard: words, rest: ` ${text} `.replace(` ${words} `, ' ').trim() };
  }
  return null;
}

/**
 * "Put Chrome on the left", "Safari on my monitor", "maximize Notes", "move
 * this to the other screen": everything but the app, one place and one screen
 * must be filler, so "what's on my monitor" stays someone else's. An app
 * named in full is the app, place words in its name and all, so "open
 * Activity Monitor" is an app opened, not one moved to a monitor.
 */
function parsePlace(text, apps, platform, listed = false) {
  const named = appNamedIn(text, apps);
  let said = ` ${named ? named.rest : text} `;
  for (const [pattern, word] of PLACE_WORDS) said = said.replace(pattern, word);
  const words = said.trim().split(/\s+/).filter(Boolean);
  const where = words.filter((word) => WHERE.has(word));
  const screen = words.filter((word) => SCREENS.has(word));
  if (where.length > 1 || screen.length > 1 || !(where.length || screen.length)) return null;
  // "In the corner", with no telling which: not the middle, nor a whole half.
  if (words.some((word) => word === 'corner' || word === 'quarter') && !/-(?:left|right)$/.test(where[0] || '')) return null;
  const rest = words.filter((word) => !WHERE.has(word) && !SCREENS.has(word) && !PLACE_FILLER.has(word));
  const place = { kind: 'place', where: where[0]?.replace(/-half$/, '') || 'center', screen: screen[0] || 'current' };
  if (named) return rest.length ? null : { ...place, app: named.app, heard: named.heard };
  // Nothing named: the window in front, if the sentence plainly moves one ("snap it left", not "left").
  if (rest.every((word) => THE_FRONT.has(word))) return rest.length || PLACE_VERB.test(text) ? { ...place, app: null, heard: null } : null;
  const heard = rest.join(' ');
  const app = matchAppStrictly(heard, apps);
  if (app) return { ...place, app, heard };
  // Windows knows only the apps running: one that isn't, placed in so many words, is opened from the Start menu.
  // "In so many words": a move verb and straight away a name ("put Notepad on the left"), not "move the meeting…".
  const object = text.match(WIN_PLACE)?.[1];
  const plainly = listed || (object && !ARTICLES.has(object));
  if (platform === 'win32' && plainly && rest.length <= 3 && !rest.some((word) => NOT_APPS.has(word))) return { ...place, app: heard, heard };
  return null;
}

/** "When I say …": the phrase and what it does; without a comma, cut where the rest is a command. */
function parseTeach(original, context) {
  const taught = original.match(TEACH);
  if (taught) return { kind: 'teach', phrase: taught[1].trim(), then: taught[2].trim() };
  const loose = original.match(TEACH_LOOSE);
  if (!loose) return null;
  const words = loose[1].split(/\s+/);
  for (let cut = 1; cut <= Math.min(PHRASE_WORDS, words.length - 1); cut++) {
    const then = words.slice(cut).join(' ');
    if (parseSequence(then, context).every(known)) return { kind: 'teach', phrase: words.slice(0, cut).join(' '), then };
  }
  return { kind: 'unknown', text: original };
}

/** Polite padding and the recognizer's punctuation, gone: "Please, mute." → "mute". */
export function normalize(text) {
  return String(text)
    .toLowerCase()
    .replace(/[“”"]/g, '')
    .replace(/[.!?]+$/g, '')
    .replace(/,/g, ' ')
    .replace(/-/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^(?:hey |ok |okay )?jester (?!settings$)/, '')
    .replace(/^(?:please |can you |could you |would you )+/, '')
    .replace(/ please$/, '')
    .trim();
}

/**
 * @param {string} transcript  what the recognizer heard
 * @param {object} [context]
 * @param {string[]} [context.apps]  installed app names (macOS)
 * @param {string} [context.platform]
 * @param {boolean} [context.listed]  one of several moves listed with commas: plainly a placement
 * @param {boolean} [context.talking]  said in conversation, where "write me a poem" and "say something funny" aren't dictation; "type" still is
 */
export function parseCommand(transcript, { apps = [], platform = 'darwin', listed = false, talking = false } = {}) {
  const original = String(transcript || '').trim();
  const text = normalize(original);
  if (!text) return { kind: 'unknown', text: original };

  // A command being taught holds others ("…, type hello"): it comes first.
  const taught = parseTeach(original, { apps, platform });
  if (taught) return taught;
  const forget = text.match(FORGET);
  if (forget) return { kind: 'forget', phrase: forget[1] || forget[2] };

  // Typed text keeps its own case and punctuation, from the original. "Write
  // a new note" is a new note, not those words; "type" is always typing.
  const fresh = text.match(NEW_ITEM);
  const dictated = original.match(DICTATION);
  if (dictated && (dictated[1].toLowerCase() === 'type' || (!fresh && !talking))) return { kind: 'type', text: WRITTEN(dictated[1], dictated[2]) };
  if (fresh) return { kind: 'new', item: ITEM_NAMES[fresh[1] || fresh[2]] };

  const scrolled = parseScroll(text);
  if (scrolled) return scrolled;
  for (const [pattern, make] of PHRASES) {
    const found = text.match(pattern);
    if (found) return make(platform, found);
  }
  const setting = parseSetting(text);
  // A volume level is the volume command it always was, which Windows does too.
  if (setting?.setting === 'volume' && typeof setting.to === 'number') return { kind: 'volume', level: setting.to };
  if (setting) return setting;

  const play = text.match(/^play (.+?)(?: (?:on|in|from) (spotify|youtube))?$/);
  // "Play my relax playlist": theirs, from their library, never the search's "My relax Playlist" by a stranger
  // (2026-12-15). The query stays every word, for YouTube and a song called "My Way"; on Spotify `mine` is looked for.
  const own = play ? ownedPhrase(play[1]) : null;
  if (own && searchTerms(play[1])) return { kind: 'play', query: searchTerms(play[1]), service: SERVICES[play[2]] || null, mine: own };
  if (play && searchTerms(play[1])) return { kind: 'play', query: searchTerms(play[1]), service: SERVICES[play[2]] || null };

  const searchOn = text.match(/^search (youtube|google|spotify|the web|the internet|online) for (.+)$/);
  if (searchOn) return { kind: 'search', query: searchOn[2], site: SERVICES[searchOn[1]] };
  const searchFor = text.match(/^(?:search|google|look up)(?: for| up)? (.+?)(?: (?:on|in) (youtube|google|spotify|the web|the internet))?$/);
  if (searchFor) return { kind: 'search', query: searchFor[1], site: SERVICES[searchFor[2]] || 'web' };

  const volume = text.match(/^(?:(?:set|turn|change|put) )?(?:the )?volume (?:to |at )?(.+)$/);
  if (volume) {
    const level = LEVEL_WORDS[volume[1]] ?? numberFrom(volume[1]);
    if (level !== null && level >= 0 && level <= 100) return { kind: 'volume', level };
  }

  const keys = text.match(/^(?:press|hit|push) (.+)$/);
  if (keys) {
    const parsed = spokenKeys(keys[1]);
    return parsed ? { kind: 'press', ...parsed } : { kind: 'unknown', text: original };
  }

  const shortcut = text.match(/^run (?:the |my )?shortcut (?:called |named )?(.+)$/);
  if (shortcut && platform === 'darwin') return { kind: 'shortcut', name: shortcut[1] };

  // The user's own verb decides: "minimize" puts windows in the Dock, "hide" (and "clear my screen") hides apps.
  const everything = text.match(ALL_WINDOWS);
  if (everything) return { kind: 'minimize', all: true, how: /^minimi/.test(everything[1] || '') ? 'minimize' : 'hide' };
  const minimize = text.match(/^(minimi[sz]e)(?: (?:this |the )?window| it| this| that)?(?: (.+))?$/) || text.match(/^(hide) (.+)$/);
  if (minimize) {
    const how = minimize[1] === 'hide' ? 'hide' : 'minimize';
    const heard = minimize[2];
    if (!heard) return { kind: 'minimize', app: null, heard: null, how };
    // Only an app's name: "minimize all of my windows and highlight…" took every word after it as one (2026-12-17),
    // and said that "isn't open". Words that name no app are something else, cut where the rest is (parseSequence).
    // A near spelling only for a bare name: "the screen" is near Screenshot, "my apps" near Maps.
    const named = heard.replace(/ (?:window|windows|app|application)$/, '');
    // "Hide" takes a near spelling of one word only: "hide hidden files" isn't Hidden Bar, "hide it" isn't iTerm.
    const near = !NOT_A_NAME.test(named) && (how !== 'hide' || !named.includes(' '));
    const app = matchAppStrictly(named, apps) || (near ? matchApp(named, apps) : null);
    return app ? { kind: 'minimize', app, heard, how } : { kind: 'unknown', text: original };
  }

  // Before "open": "open Chrome on my monitor" opens it there.
  const place = parsePlace(text, apps, platform, listed);
  if (place) return place;

  const verbs = [
    [/^(?:open|launch|start|run) (.+)$/, 'open'],
    [/^(?:switch to|go to|bring up|show me|show) (.+)$/, 'open'],
    [/^(?:quit|close|exit) (.+)$/, 'quit']
  ];
  for (const [pattern, kind] of verbs) {
    const found = text.match(pattern);
    if (!found) continue;
    const heard = found[1];
    const app = matchApp(heard, apps);
    // On Windows there is no list to check against; the Start menu finds it.
    if (app || (platform === 'win32' && kind === 'open')) return { kind, app: app || heard, heard };
  }
  return { kind: 'unknown', text: original };
}

/**
 * Every window put away, for the desktop: "minimize all (of) my windows", "hide all open windows", "minimize the
 * apps", "minimize everything on my screen", "clear my screen". Its verb (the first group) says how: "minimize" puts
 * every window but Jester's in the Dock, "hide", "put away" and "clear" hide every app; either way Finder comes
 * forward (voice-runner.js). Not "show desktop": that's the system's own, which saying it again undoes.
 */
const ALL_WINDOWS = new RegExp(
  '^(?:(minimi[sz]e|hide|put away) (?:' +
    // "Every window" and "all my windows", but "the window" is only the one in front.
    '(?:every|each)(?: (?:open|opened|running))? (?:window|app|application|program)' +
    '|(?:(?:all|every|each)(?: of)?(?: (?:my|the|these|those|your))?|my|the|these|those|your)' +
    '(?: (?:open|opened|running))? (?:windows|apps|applications|programs)' +
    '|everything|all|all of (?:it|them)|it all|(?:my|the) (?:whole )?screen)' +
    '(?: (?:that (?:are|is|i have) )?open)?(?: (?:on|from|off) (?:my|the) (?:screen|desktop|mac|computer|laptop))?' +
    '|clear (?:off )?(?:my |the )?(?:whole )?(?:screen|desktop))$'
);
/** Words that are no app's name, whatever app they're near: "the screen" isn't Screenshot. */
const NOT_A_NAME = /^(?:the|my|all|every|each|these|those|this|that|it|them|your|our|some|any|other)\b|\b(?:windows?|apps?|applications?|programs?|screens?|desktop|everything|stuff|things?|rest|files?|folders?|icons?|items?|documents?)$/;

/**
 * Leading steps that put windows away, then words to hand on as their own sentence: "minimize all my windows and
 * highlight the documents on my desktop" (voice-runner.js). The leading steps and the rest's words, or null.
 */
export function clearedThen(steps) {
  const tail = steps.at(-1);
  if (steps.length < 2 || tail?.kind !== 'unknown' || !steps.slice(0, -1).every((step) => step.kind === 'minimize')) return null;
  return { lead: steps.slice(0, -1), rest: tail.text };
}

/** Where a sentence may be cut into steps: "…, then …", "… and then …", "… and …". */
const JOINS = /,?\s+(?:and\s+then|then|and)\s+/gi;

/** Two apps side by side, said as one thing. */
const SIDE_BY_SIDE = /^\W*(?:(?:hey|ok|okay)\s+)?(?:jester\W+)?(?:(?:please|can you|could you|would you)\s+)*(?:put|place|snap|tile|arrange|set|have|open)\s+(.+?)\s+(?:and|next to|beside)\s+(.+?)\s+(?:(?:up|both)\s+)?side by side(?:\s+on (?:the|my) screen)?(?:\s+please)?\W*$/i;
const SPLIT_SCREEN = /^\W*(?:(?:hey|ok|okay)\s+)?(?:jester\W+)?(?:(?:please|can you|could you|would you)\s+)*split (?:the |my )?screen (?:between|with)\s+(.+?)\s+and\s+(.+?)(?:\s+please)?\W*$/i;

const known = (step) => step.kind !== 'unknown' && step.kind !== 'cancel';

/**
 * A sentence as the steps it asks for, in order: "open Notes and write hello"
 * is two. A cut is made only where every piece is a command, and never inside
 * dictation, which takes the rest ("type salt and pepper"). Failing that, the
 * sentence is one command; failing that too, the steps as far as they were
 * understood, with the rest `unknown`, so it can be named.
 */
export function parseSequence(transcript, context = {}) {
  const original = String(transcript || '').trim();
  // "Chrome left, Terminal right": moves listed with commas, every one of them a move.
  if (/[,;]/.test(original)) {
    const moves = original.split(/\s*[,;]\s*|\s+(?:and\s+then|then|and)\s+/i).filter((part) => part.trim());
    const placed = moves.map((part) => parseCommand(part, { ...context, listed: true }));
    if (placed.length > 1 && placed.every((step) => step.kind === 'place')) return placed;
  }
  // "Spotify and Notes side by side", "split the screen between Spotify and Notes": the first on the left.
  const beside = original.match(SIDE_BY_SIDE) || original.match(SPLIT_SCREEN);
  if (beside) {
    const placed = [`put ${beside[1]} on the left`, `put ${beside[2]} on the right`].map((part) => parseCommand(part, context));
    if (placed.every((step) => step.kind === 'place' && step.app)) return placed;
  }
  let partial = null;
  for (const join of original.matchAll(JOINS)) {
    const first = parseCommand(original.slice(0, join.index), context);
    // Dictation and a command being taught take the rest of the sentence.
    if (['unknown', 'type', 'cancel', 'teach'].includes(first.kind)) continue;
    const rest = parseSequence(original.slice(join.index + join[0].length), context);
    if (rest.every(known)) return [first, ...rest];
    partial ||= [first, ...rest];
  }
  const whole = parseCommand(original, context);
  return whole.kind === 'unknown' && partial ? partial : [whole];
}

/** What goes ahead without asking when overheard: the worst of these is a nuisance. Anything not listed asks. */
const UNASKED_KINDS = new Set(['action', 'volume', 'setting', 'open', 'new', 'minimize', 'place', 'play', 'search', 'jester', 'cancel', 'scroll']);
const UNASKED_KEYS = new Set(['Copy', 'Select all', 'Find', 'Page up', 'Page down', 'New window', 'Undo', 'Redo']);
/** The same ⌘W as closing a window, which asks. */
const ASKED_ACTIONS = new Set(['TAB_CLOSE']);

/**
 * Whether a step should ask first when it comes off the always-on mic, where
 * anything saying the name can set it off. Typing, keys, quitting and clicks do.
 * @param {object} step  from parseSequence
 * @param {object} [context]
 * @param {string} [context.platform]
 * @param {(app:string) => boolean} [context.listed]  Windows: an unlisted name goes to the Start menu, and Enter
 */
export function asksFirst(step, { platform = 'darwin', listed = () => true } = {}) {
  if (step.kind === 'press') return !UNASKED_KEYS.has(step.label);
  if (step.kind === 'action') return ASKED_ACTIONS.has(step.action);
  if (step.kind === 'open' && platform === 'win32') return !listed(step.app);
  return !UNASKED_KINDS.has(step.kind);
}

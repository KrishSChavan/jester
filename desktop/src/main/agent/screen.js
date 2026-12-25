/**
 * What the assistant sees of the screen: jester-driver's snapshot of the
 * front window, as numbered lines —
 *
 *   App: Spotify — "Spotify Premium"
 *   [12] button "Play Gunna"
 *   [14] searchfield "What do you want to play?" value: "gunna"
 *   [15] checkbox "Shuffle" (checked)
 *
 * — within a character budget. When not everything fits, the elements that
 * share words with the goal (and the focused one, and controls before plain
 * text) are kept, shown in their order on screen.
 *
 * Pure: snapshots in, text out.
 */

export const SCREEN_LIMITS = Object.freeze({ chars: 3200, found: 40 });

/** A page says a number in 32 bits: 19.99 comes as 19.989999771118164, which is no price anybody wrote. */
export const numberSaid = (number) => (Number.isInteger(number) || Math.fround(number) !== number ? number : Number(number.toPrecision(7)));
const quote = (text) => `"${String(text).replace(/\s+/g, ' ').replace(/"/g, "'")}"`;
/** Line breaks as the model reads them, which squashing whitespace would lose: "Milk ⏎ Eggs". */
export const markBreaks = (text) => String(text).replace(/\r\n?|\n|\u2028|\u2029/g, ' ⏎ ');
const STOP_WORDS = new Set(['the', 'and', 'for', 'with', 'from', 'into', 'that', 'this', 'then', 'open', 'please', 'app']);

/** The words worth matching against labels. */
export function goalWords(goal) {
  return [...new Set(String(goal).toLowerCase().match(/[\p{L}\p{N}]{3,}/gu) || [])].filter((word) => !STOP_WORDS.has(word));
}

/**
 * What a control is looked for by: what it's called, holds and sits in, and what kind of thing it is, as its own line
 * says it (`link "Next"`). Until 2026-12-10 the kind wasn't in it, so `find "Next link"`, which is how a model that
 * has been reading such lines asks, matched nothing.
 */
const searchable = (element) => [element.role, element.label, typeof element.value === 'string' ? element.value : '', element.placeholder, element.in].filter(Boolean).join(' ').toLowerCase();
/** Whole words only: "play" is in "Play Gunna", not in "Playlist". */
export const hasWord = (text, word) => new RegExp(`(?:^|[^\\p{L}\\p{N}])${word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?:$|[^\\p{L}\\p{N}])`, 'u').test(text);

/** Where on its screen a desktop icon is, in the driver's words (protocol.rs place_in): its third across, then down. */
const PLACES_ON_SCREEN = /^(?:(?:left|right) (?:top|middle|bottom)|middle(?: top| bottom)?)$/;

/** One element's line. */
export function elementLine(element) {
  return `[${element.id}] ${describeElement(element)}`;
}

/** An element without its number: what a change says, as numbers change every read. */
function describeElement(element) {
  const parts = [element.role];
  if (element.label) parts.push(quote(element.label));
  if (typeof element.value === 'number') parts.push(`value: ${numberSaid(element.value)}`);
  else if (element.value) parts.push(`value: ${quote(markBreaks(element.value))}`);
  if (element.placeholder && element.placeholder !== element.label) parts.push(`placeholder: ${quote(element.placeholder)}`);
  // A short label ("Play") says where it is: the top result's, not the player's.
  if (element.in) parts.push(`— in ${quote(element.in)}`);
  // A desktop icon says where on the screen it is ("right top"), which is how people tell them apart: only the
  // driver's desktop reads give one.
  if (PLACES_ON_SCREEN.test(String(element.place ?? ''))) parts.push(`— at ${element.place}`);
  const flags = [];
  // A switch is on or off, as people say it: "(unchecked)" beside "Do Not Disturb" was read as on (path-check, 2026-12-24).
  if (element.checked !== undefined) flags.push(element.role === 'switch' ? (element.checked ? 'on' : 'off') : element.checked ? 'checked' : 'unchecked');
  if (element.selected) flags.push('selected');
  if (element.focused) flags.push('focused');
  if (element.disabled) flags.push('disabled');
  if (flags.length) parts.push(`(${flags.join(', ')})`);
  return parts.join(' ');
}

function score(element, words) {
  const text = searchable(element);
  let points = words.reduce((sum, word) => sum + (hasWord(text, word) ? 3 : 0), 0);
  if (element.role !== 'text') points += 1;
  if (element.focused) points += 2;
  return points;
}

/**
 * The screen as the model reads it.
 * @param {object} snapshot  jester-driver's `snapshot` reply
 * @param {object} [options]
 * @param {string} [options.goal]  ranks elements when they don't all fit
 * @param {number} [options.chars]
 */
export function screenText(snapshot, { goal = '', chars = SCREEN_LIMITS.chars } = {}) {
  const title = snapshot?.window?.title;
  const header = `App: ${snapshot?.app?.name || 'unknown'}${title ? ` — ${quote(title)}` : ''}`;
  const elements = snapshot?.elements || [];
  const lines = elements.map(elementLine);
  const room = chars - header.length - 120;
  let shown = elements.map((_, i) => i);
  if (lines.reduce((sum, line) => sum + line.length + 1, 0) > room) {
    const words = goalWords(goal);
    const ranked = shown.slice().sort((a, b) => score(elements[b], words) - score(elements[a], words) || a - b);
    const kept = [];
    let used = 0;
    for (const i of ranked) {
      if (used + lines[i].length + 1 > room) continue;
      kept.push(i);
      used += lines[i].length + 1;
    }
    shown = kept.sort((a, b) => a - b);
  }
  const hidden = elements.length - shown.length;
  const notes = [];
  if (hidden > 0) notes.push(`(${hidden} more on screen not shown: use find to look for one)`);
  if (snapshot?.truncated) notes.push('(the window holds more than was read)');
  if (!elements.length) notes.push(snapshot?.desktop ? '(there are no files or folders on the desktop)' : '(no controls could be read in this window)');
  return [header, ...shown.map((i) => lines[i]), ...notes].join('\n');
}

/** The lines for elements matching every word of `query`: whether something is on screen (scroll_to). */
export function findElements(snapshot, query, max = SCREEN_LIMITS.found) {
  const words = goalWords(query);
  if (!words.length) return [];
  return (snapshot?.elements || [])
    .filter((element) => words.every((word) => hasWord(searchable(element), word)))
    .slice(0, max)
    .map(elementLine);
}

/** The most that are offered as nearly what was looked for. */
const CLOSEST = 8;

/**
 * What the `find` action gives back: the controls with every word of `query`, down the screen, and how many there
 * are in all when that's more than are listed. With none, the ones with the most of its words, most first: what's
 * asked for is often half-remembered or misheard ("Hermes AI Agent by Gnosis Reach Search", for a result that says
 * Nous Research), and "nothing on screen matches" left a model nothing to act on but to look again, which it did
 * until it was stopped for getting nowhere (the user's log, 2026-12-10).
 * @returns {{lines:string[], total:number, closest:boolean}}  closest: none had every word, and these have the most
 */
export function lookFor(snapshot, query, max = SCREEN_LIMITS.found) {
  const words = goalWords(query);
  const elements = snapshot?.elements || [];
  // Nothing in it is a word ("$", "5%", "+1"): looked for as it's written. Until 2026-12-24 `find "$"` looked for nothing
  // at all and said nothing matched, on a page of prices.
  if (!words.length) {
    const sign = plain(query);
    const having = sign ? elements.filter((element) => searchable(element).includes(sign)) : [];
    return { lines: having.slice(0, max).map(elementLine), total: having.length, closest: false };
  }
  const counted = elements.map((element) => ({ element, has: words.filter((word) => hasWord(searchable(element), word)).length }));
  const whole = counted.filter(({ has }) => has === words.length);
  if (whole.length) return { lines: whole.slice(0, max).map(({ element }) => elementLine(element)), total: whole.length, closest: false };
  // A word of what it is ("link", "button") is no likeness on its own: every link has it.
  const kinds = new Set(elements.flatMap((element) => String(element.role || '').toLowerCase().split(/\s+/)));
  const near = counted
    .filter(({ element, has }) => has > 0 && words.some((word) => !kinds.has(word) && hasWord(searchable(element), word)))
    .sort((a, b) => b.has - a.has)
    .slice(0, CLOSEST);
  return { lines: near.map(({ element }) => elementLine(element)), total: near.length, closest: near.length > 0 };
}

/** An element by its number in the snapshot. */
export function elementById(snapshot, id) {
  return (snapshot?.elements || []).find((element) => element.id === id) || null;
}

export const plain = (text) => String(text ?? '').replace(/\s+/g, ' ').trim().toLowerCase();
/** A control's name as its app gives it: without one lent it by the words beside it, which a read cut short may miss (host.js byName). */
export const ownName = (element) => (element?.own === undefined ? element?.label : element.own);
/** The screen with only the names its apps give. */
const bare = (snapshot) => ({ ...snapshot, elements: (snapshot?.elements || []).map((element) => (element.own === undefined ? element : { ...element, label: element.own })) });
/** Which element this is, across reads: its kind, name and section, digits aside (a clock's "10:41" is still the clock). */
const identity = (element) => [element.role, plain(element.label).replace(/\d+/g, '#'), plain(element.in)].join('|');
/** A time of day, or a time gone by ("10:41", "0:41 / 3:20", "1:02:33.5"): it changes by itself, and is no change a step made. */
const TIMES = /\d{1,2}(?::\d{2})+(?:[.,]\d+)?/g;
/**
 * What an element says of itself now: its value and switches, and its name, whose figures are part of what it says
 * ("Cart (2)", a calculator's "80", "110%", "3 unread"). Until 2026-12-11 the name was left out, and `identity`
 * sets figures aside, so a change that was only figures read as "Nothing on screen changed": Add to cart was pressed
 * again for a badge that had gone from 1 to 2, and three digits pressed in Calculator ended the task as getting
 * nowhere. A clock's figures are still set aside.
 */
const state = (element) => JSON.stringify([typeof element.value === 'string' ? element.value.replace(TIMES, '#') : element.value ?? null, element.checked ?? null, !!element.selected, !!element.disabled, plain(element.label).replace(TIMES, '#')]);

/**
 * A screen's shape: its app and window, which controls it has, and which one has the focus; not what they hold. Two
 * looks of the same shape mean what a step set going has stopped moving (host.js watch), while a song's clock, a
 * progress bar or a field's caret goes on: those are values, and would never let a watch end.
 */
export function screenShape(snapshot) {
  const { elements } = bare(snapshot);
  const focused = elements.find((element) => element.focused);
  const controls = elements.map(identity).sort();
  return JSON.stringify([snapshot?.app?.pid ?? null, plain(snapshot?.window?.title).replace(/\d+/g, '#'), focused ? identity(focused) : '', controls]);
}

/** How far a control goes within its window before it has moved: less is a hover, a focus ring, a rounding. */
const MOVED_PX = 12;
/** One thing alone has to go this far: a badge or a spinner settling into place is no list sorted. */
const ALONE_PX = 40;
/** What moves by itself: a bar filling, a player's knob. */
const DRIFTS = new Set(['progress', 'slider', 'scrollbar']);
/** The controls that are the same on both reads but in another place in the window. */
function movedAbout(before, after) {
  const at = (snapshot, element) => {
    const { frame } = element;
    const from = snapshot?.window?.frame;
    return frame && from && Number.isFinite(frame.x) && Number.isFinite(from.x) ? { x: frame.x - from.x, y: frame.y - from.y } : null;
  };
  const left = new Map();
  // Each by its whole name, figures and all: "Email 2" and "Email 3" having swapped is a move.
  const name = (element) => [element.role, plain(element.label), plain(element.in)].join('|');
  for (const element of before?.elements || []) left.set(name(element), [...(left.get(name(element)) || []), element]);
  const moved = [];
  let most = 0;
  for (const element of after?.elements || []) {
    const was = left.get(name(element))?.shift();
    const [one, other] = [was && at(before, was), at(after, element)];
    if (!one || !other || DRIFTS.has(element.role)) continue;
    const far = Math.max(Math.abs(one.x - other.x), Math.abs(one.y - other.y));
    if (far <= MOVED_PX) continue;
    moved.push(element);
    most = Math.max(most, far);
  }
  return moved.length > 1 || most > ALONE_PX ? moved : [];
}

/**
 * What an action changed on screen, in a line or two for the model: another
 * window, controls that appeared or changed (by name, not number: numbers
 * change every read), how many went, where the focus moved. `changed` is
 * false when nothing did — a click that took no effect.
 * @param {object} before  the snapshot the action was chosen from
 * @param {object} after   one read just after it
 */
export function screenChanges(before, after, { max = 6, chars = 600 } = {}) {
  // Read in a hurry, names lent by the words beside a control are missing from one read and not the other: that's no
  // change. Until its review (2026-12-24) a click that did nothing was "2 gone", and done.
  if (before?.partial || after?.partial) [before, after] = [bare(before), bare(after)];
  const parts = [];
  const elsewhere = before?.app?.pid !== after?.app?.pid || plain(before?.window?.title) !== plain(after?.window?.title);
  if (elsewhere) parts.push(`Now in ${after?.app?.name || 'another app'}${after?.window?.title ? ` — ${quote(after.window.title)}` : ''}.`);
  const unmatched = new Map();
  for (const element of before?.elements || []) unmatched.set(identity(element), [...(unmatched.get(identity(element)) || []), element]);
  const added = [];
  const altered = [];
  for (const element of after?.elements || []) {
    const was = unmatched.get(identity(element))?.shift();
    if (!was) added.push(element);
    else if (state(was) !== state(element)) altered.push(element);
  }
  const gone = [...unmatched.values()].reduce((sum, left) => sum + left.length, 0);
  const focusBefore = (before?.elements || []).find((element) => element.focused);
  const focusAfter = (after?.elements || []).find((element) => element.focused);
  const refocused = !!focusAfter && (!focusBefore || identity(focusBefore) !== identity(focusAfter));
  const list = (elements) => `${elements.slice(0, max).map(describeElement).join('; ')}${elements.length > max ? ` and ${elements.length - max} more` : ''}`;
  if (!elsewhere) {
    if (added.length) parts.push(`New: ${list(added)}.`);
    if (altered.length) parts.push(`Changed: ${list(altered)}.`);
    if (gone) parts.push(`${gone} gone.`);
    if (refocused) parts.push(`Focus is on ${describeElement(focusAfter)}.`);
  }
  // The same things in other places: a list sorted, a page scrolled, a row dragged. Until 2026-12-24 none of those was
  // a change, and a sort that worked was "nothing changed". Places are within the window, so a window moved isn't one.
  const still = !elsewhere && !added.length && !altered.length && !gone && !refocused;
  const shifted = still ? movedAbout(before, after) : [];
  if (shifted.length) parts.push(`Moved: ${list(shifted)}.`);
  const changed = !still || shifted.length > 0;
  return { changed, summary: changed ? parts.join(' ').slice(0, chars) : 'Nothing on screen changed.' };
}

/**
 * The element a remembered step meant, on a fresh read: the one of its kind
 * with its name (its section telling two apart). None, or two that can't be
 * told apart, is null — a step is never done to a guess.
 * @param {{role:string, label:string, in?:string}} target
 */
export function findTarget(snapshot, target) {
  if (!target?.label) return null;
  const same = (snapshot?.elements || []).filter((element) => element.role === target.role && plain(element.label) === plain(target.label));
  if (same.length === 1) return same[0];
  const inside = same.filter((element) => plain(element.in) === plain(target.in));
  return inside.length === 1 ? inside[0] : null;
}

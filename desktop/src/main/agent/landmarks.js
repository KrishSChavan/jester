/**
 * The whole of what's on screen, sorted: jester-driver's landmarks (a snapshot's `landmarks`, asked for beside its
 * numbered controls) as a map the model can plan by, part of the window by part —
 *
 *   App: Google Chrome — "Desk lamp"
 *   Page: shop.example/lamp
 *   # Dialog (in front of the rest)
 *   [31] button "Save" (main button)
 *   # Main part
 *   heading 1 "Desk lamp"
 *   [12] button "Buy" — says "$5"
 *   image "A brass lamp"
 *   (34 more links here not shown: use find)
 *
 * — and what the rest of the Mac is doing (macNow), and whether a thing a plan names is there now (landmarkFacts).
 * Until 2026-12-24 a model was shown 3,200 characters of the front window's controls with nothing said of which part
 * of the window they were in, and none of its pictures, tables or progress (screen.js, still what the free models get).
 *
 * A control's number is the one the read gave it, so whatever takes a number (actions.js, host.js) takes these.
 *
 * Pure: snapshots in, text out.
 */

import { findNamed } from './find-named.js';
import { elementLine, goalWords, hasWord, numberSaid, plain, screenText } from './screen.js';

export const MAP_LIMITS = Object.freeze({ chars: 9000, mac: 1200, title: 60 });

/** What each role is for, the way the driver sorts them (landmarks.rs control_kind): for a control the landmarks
 * never came to (their time ran out), and for asking after a kind. */
const KINDS = {
  button: 'button',
  link: 'link',
  password: 'field',
  searchfield: 'field',
  textfield: 'field',
  textarea: 'field',
  combobox: 'field',
  switch: 'toggle',
  checkbox: 'toggle',
  radio: 'toggle',
  popup: 'menu',
  menuitem: 'menu',
  disclosure: 'button',
  tab: 'tab',
  slider: 'slider',
  stepper: 'slider',
  row: 'row',
  file: 'file',
  folder: 'file',
  heading: 'heading',
  text: 'text'
};
export const kindOf = (role) => KINDS[role] || 'button';

/** The kinds something can be done to. */
const INTERACTIVE = new Set(['button', 'link', 'field', 'toggle', 'menu', 'tab', 'slider', 'row', 'file']);

/** A window's parts, in the order they're told: what's on top of the rest first, then what people work in. */
const REGIONS = [
  ['dialog', 'Dialog (in front of the rest)'],
  ['menu', 'Open menu (in front of the rest)'],
  ['toolbar', 'Toolbar'],
  ['banner', 'Banner'],
  ['main', 'Main part'],
  ['list', 'List'],
  ['sidebar', 'Sidebar'],
  ['footer', 'Footer'],
  ['menu bar', 'Menu bar']
];
const KNOWN_REGIONS = new Set(REGIONS.map(([region]) => region));
const ON_TOP = new Set(['dialog', 'menu']);
const PLURALS = { button: 'buttons', link: 'links', field: 'fields', toggle: 'switches', menu: 'menus', tab: 'tabs', slider: 'sliders', row: 'rows', file: 'files', heading: 'headings', text: 'texts', image: 'pictures', table: 'tables', cell: 'cells', progress: 'progress bars', list: 'lists' };

const squash = (text) => String(text ?? '').replace(/\s+/g, ' ').trim();
const clipped = (text, most) => (text.length > most ? `${text.slice(0, most - 1).trimEnd()}…` : text);
const quote = (text, most = 160) => `"${clipped(squash(text), most).replace(/"/g, "'")}"`;
/** Whether some words have one of the goal's in them. */
const answers = (text, words) => words.some((word) => hasWord(plain(text), word));
const figure = (number) => String(Math.round(number * 1000) / 1000);

/** A price or another short figure ("$5", "3 left", "12:40"): worth its line beside the control it belongs to. */
const FIGURE = /\p{Sc}|\d/u;
const isFigure = (text) => text.length <= 24 && FIGURE.test(text);
/** How far off, down the read, a control still counts as beside some words. */
const BESIDE = 2;
/** Past this many of one kind in one part of a window, another says less than the first of something else. */
const PLENTY = 40;
/** A row's own words shown on its line, at most: how many, and how long each. */
const ROW_TEXTS = 6;
const ROW_CHARS = 80;
/** What the goal names may take this much more than the room there is; and this much of the room is always kept for what
 * it doesn't: a dialog in the way has none of the goal's words. */
const MATCHES_OVER = 0.25;
const OTHERS_KEPT = 0.25;

// ---- how a thing looks (from the live picture, when there is one) ----

/** Words no lighter than this against what's behind them are dimmed. */
const DIM = 2.2;

function redness(colour) {
  const found = /^#?([0-9a-f]{6})$/i.exec(String(colour ?? ''));
  if (!found) return null;
  const [r, g, b] = [0, 2, 4].map((at) => parseInt(found[1].slice(at, at + 2), 16) / 255);
  const most = Math.max(r, g, b);
  const spread = most - Math.min(r, g, b);
  const strong = most > 0.35 && spread / (most || 1) > 0.5;
  return { strong, red: strong && r === most && g < r * 0.55 && b < r * 0.55 };
}

/**
 * What a thing's look says of it: drawn in red, dimmed, or a button filled with a colour, as a window's main one is.
 * @param {{colour?:string, contrast?:number, textHeight?:number}} [look]  colour: "#rrggbb", its strongest
 */
function emphasis(kind, look) {
  if (!look) return [];
  const colour = redness(look.colour);
  const said = [];
  if (colour?.red) said.push('red');
  if (Number.isFinite(look.contrast) && look.contrast > 0 && look.contrast < DIM) said.push('dimmed');
  if (kind === 'button' && colour?.strong && !colour.red) said.push('filled with colour');
  return said;
}

// ---- a line for each ----

/** What a landmark says of a numbered control besides its own line. */
function besides(element, mark, look) {
  const said = [];
  const flags = [];
  if (!element.label && mark.label) said.push(`— named ${quote(mark.label, 80)}`);
  // A pop-up's choice, which the numbered list has no room for.
  if (element.value === undefined && mark.value !== undefined && mark.value !== '' && element.role !== 'password') said.push(`value: ${quote(typeof mark.value === 'number' ? numberSaid(mark.value) : mark.value)}`);
  if (mark.text) said.push(`— says ${quote(mark.text)}`);
  if (mark.url) said.push(`→ ${clipped(squash(mark.url), 80)}`);
  if (mark.kind === 'heading' && mark.level) flags.push(`level ${mark.level}`);
  if (mark.kind === 'slider' && Number.isFinite(mark.min) && Number.isFinite(mark.max)) flags.push(`goes from ${figure(mark.min)} to ${figure(mark.max)}`);
  if (mark.expanded !== undefined) flags.push(mark.expanded ? 'open' : 'closed');
  else if (mark.popup && kindOf(element.role) !== 'menu') flags.push('opens a menu');
  if (mark.main) flags.push('main button');
  if (mark.busy) flags.push('busy');
  if (mark.invalid) flags.push('marked wrong');
  flags.push(...emphasis(mark.kind, look));
  return [...said, ...(flags.length ? [`(${flags.join(', ')})`] : [])].join(' ');
}

/** A thing with no number: something to read, or a control the numbered list has no name for. */
function plainLine(mark) {
  const parts = [mark.kind === 'heading' && mark.level ? `heading ${mark.level}` : mark.kind === 'text' ? 'text' : mark.role && mark.kind !== 'image' ? mark.role : mark.kind];
  if (mark.label) parts.push(quote(mark.label, mark.kind === 'text' ? 240 : 120));
  else if (mark.kind === 'image') parts.push('with no description');
  if (mark.kind === 'progress' && Number.isFinite(mark.value)) {
    const whole = Number.isFinite(mark.max) && mark.max > (mark.min ?? 0);
    parts.push(whole ? `${Math.round(((mark.value - (mark.min ?? 0)) / (mark.max - (mark.min ?? 0))) * 100)}%` : figure(mark.value));
  } else if (mark.value !== undefined && mark.value !== '') parts.push(`value: ${quote(typeof mark.value === 'number' ? numberSaid(mark.value) : mark.value)}`);
  if (mark.kind === 'table' && mark.rows) parts.push(`(${mark.rows} rows${mark.columns ? ` × ${mark.columns} columns` : ''})`);
  if (mark.busy) parts.push('(busy)');
  return parts.join(' ');
}

/** Where on the window a control is, for one no landmark was read of. */
function placeOf(frame, window) {
  if (!frame || !window || window.h < 200 || frame.h > 56) return 'main';
  const middle = frame.y + frame.h / 2;
  if (middle <= window.y + 56) return 'toolbar';
  return middle >= window.y + window.h - 28 ? 'footer' : 'main';
}

/** Everything read, down the window: each landmark with the numbered element it is, and the elements none was read of. */
function itemsOf(snapshot, looks) {
  const elements = snapshot.elements || [];
  const byId = new Map(elements.map((element) => [element.id, element]));
  const lookOf = new Map((looks || []).map((look) => [look.id, look]));
  // The title of the window, or of the page in it, names the "section" of everything on a page: said once, up top.
  const titles = new Set([snapshot.window?.title, ...snapshot.landmarks.filter((mark) => mark.kind === 'page').map((mark) => mark.label)].filter(Boolean).map(plain));
  const read = new Set();
  const items = [];
  for (const mark of snapshot.landmarks) {
    if (!mark || mark.kind === 'page') continue;
    const element = mark.id === undefined ? null : byId.get(mark.id);
    // Its number isn't in this read (a list cut short on its way here): it can't be used, so it isn't offered.
    if (mark.id !== undefined && !element) continue;
    if (element) read.add(element.id);
    items.push({ element, mark });
  }
  for (const element of elements) if (!read.has(element.id)) items.push({ element, mark: { kind: kindOf(element.role), role: element.role, region: placeOf(element.frame, snapshot.window?.frame) } });
  return items.map(({ element, mark }, at) => {
    const shown = element?.in && titles.has(plain(element.in)) ? { ...element, in: undefined } : element;
    const more = element ? besides(element, mark, lookOf.get(element.id)) : '';
    return {
      at,
      element,
      mark,
      kind: mark.kind,
      region: KNOWN_REGIONS.has(mark.region) ? mark.region : 'main',
      line: element ? `${elementLine(shown)}${more ? ` ${more}` : ''}` : plainLine(mark),
      // A cell's name is its column's as often as not, and what's in it the value.
      words: squash(element?.label || (mark.kind === 'cell' ? [mark.label, mark.value].filter(Boolean).join(': ') : mark.label) || (typeof mark.value === 'string' ? mark.value : ''))
    };
  });
}

/**
 * A row with no name of its own is said by what's in it, on its own line, each part with its number: a table of
 * messages is a line a message, not a line a word. A cell that holds its words itself, with no text of its own in it, has
 * no number and is said there too. A part that has one of the goal's words is said in full.
 */
function foldRows(items, words) {
  const folded = [];
  for (let i = 0; i < items.length; i++) {
    const row = items[i];
    folded.push(row);
    if (row.kind !== 'row' || row.words || !Number.isFinite(row.element?.depth)) continue;
    let end = i + 1;
    while (end < items.length && (!items[end].element || items[end].element.depth > row.element.depth)) end += 1;
    // What follows the last of them with no number may be the next thing on the page, not this row's; a cell is a row's.
    while (end > i + 1 && !items[end - 1].element && items[end - 1].kind !== 'cell') end -= 1;
    const inside = items.slice(i + 1, end);
    const texts = inside.filter((item) => item.words && (item.element ? item.kind === 'text' : item.kind === 'cell'));
    if (!texts.length || texts.length > ROW_TEXTS) continue;
    row.line += `: ${texts.map((item) => `${item.element ? `[${item.element.id}] ` : ''}${quote(item.words, answers(item.words, words) ? 240 : ROW_CHARS)}`).join(' · ')}`;
    row.words = texts.map((item) => item.words).join(' ');
    folded.push(...inside.filter((item) => !texts.includes(item)));
    i = end - 1;
  }
  return folded.map((item, at) => ({ ...item, at }));
}

/**
 * How much each line is worth its room: what was asked about, then what's on top, what can be used, what's beside it.
 * `matched`: how much of the goal it answers, a word few lines have counting for more than one that's on every line of a
 * shop's results; 0 with none of it.
 */
function weigh(items, words) {
  const seen = new Map();
  // By what it says, never by what kind it is ("the Buy button" isn't every button) or the section it's in.
  const said = items.map((item) => plain([item.words, item.mark.label, item.mark.text, item.mark.url, item.element?.value ?? item.mark.value, item.element?.placeholder].filter(Boolean).join(' ')));
  const having = said.map((text) => words.filter((word) => hasWord(text, word)));
  const counts = new Map();
  for (const word of having.flat()) counts.set(word, (counts.get(word) || 0) + 1);
  return items.map((item, i) => {
    const matched = having[i].reduce((sum, word) => sum + Math.log(1 + items.length / counts.get(word)), 0);
    const usable = INTERACTIVE.has(item.kind) && !!item.element;
    let worth = { dialog: 6, menu: 6, main: 2, list: 2, toolbar: 1, banner: 1, 'menu bar': 0, sidebar: 0, footer: -1 }[item.region];
    if (item.element?.in && words.some((word) => hasWord(plain(item.element.in), word))) worth += 2;
    if (usable) worth += item.element.label || item.words ? 5 : 1;
    if (item.kind === 'heading') worth += 5;
    if (item.kind === 'progress' || item.kind === 'table') worth += 4;
    if (item.kind === 'image') worth += item.mark.label ? 2 : 0;
    if (item.element?.focused || item.mark.main || item.mark.invalid) worth += 5;
    if (item.kind === 'text' || item.kind === 'cell') {
      const near = items.slice(Math.max(0, i - BESIDE), i + BESIDE + 1).some((other) => other !== item && INTERACTIVE.has(other.kind) && other.element);
      if (near) worth += isFigure(item.words) ? 5 : item.words.length <= 60 ? 3 : 1;
      else worth += 1;
    }
    const count = (seen.get(`${item.region}|${item.kind}`) || 0) + 1;
    seen.set(`${item.region}|${item.kind}`, count);
    if (count > PLENTY) worth -= 4;
    return { ...item, matched, worth };
  });
}

const listed = (parts) => (parts.length < 2 ? parts.join('') : `${parts.slice(0, -1).join(', ')} and ${parts.at(-1)}`);

/** What a part of the window left out: the kinds there are most of, by how many, and how many of all of them have the goal's words. */
function leftOut(items) {
  const counts = new Map();
  for (const { kind } of items) counts.set(kind, (counts.get(kind) || 0) + 1);
  const parts = [...counts].sort((a, b) => b[1] - a[1]).slice(0, 3).map(([kind, count], i) => `${count}${i ? '' : ' more'} ${count === 1 ? (kind === 'image' ? 'picture' : kind === 'toggle' ? 'switch' : kind) : PLURALS[kind] || `${kind}s`}`);
  const matching = items.filter((item) => item.matched).length;
  return `(${listed(parts)} here not shown${matching ? `, ${matching} of them with words you were asked about` : ''}: use find)`;
}

/**
 * The screen as a map, part by part, for a model with room for one. What the goal names comes first, the rarest of its
 * words before those on every line, and may go past `chars` for it, to half as much again and never more (a page of 300
 * lamps came to five times its room for "find a brass lamp"); beyond that, dialogs, controls and headings before running
 * text, and each part says what it left out.
 * A snapshot with no landmarks (an older driver, Windows) is told as it always was (screen.js screenText).
 * @param {object} snapshot  jester-driver's `snapshot` reply, read with `landmarks: true`
 * @param {object} [options]
 * @param {string} [options.goal]
 * @param {number} [options.chars]
 * @param {{id:number, colour?:string, contrast?:number, textHeight?:number}[]} [options.looks]  how elements look, by number
 */
export function landmarkText(snapshot, { goal = '', chars = MAP_LIMITS.chars, looks = null } = {}) {
  if (!Array.isArray(snapshot?.landmarks)) return screenText(snapshot, { goal, chars });
  const title = snapshot.window?.title;
  const page = snapshot.landmarks.find((mark) => mark?.kind === 'page');
  const head = [`App: ${snapshot.app?.name || 'unknown'}${title ? ` — ${quote(title)}` : ''}`];
  if (page?.url || page?.busy) head.push(`Page: ${[page.url ? clipped(squash(page.url), 120) : '', page.busy ? '(still loading)' : ''].filter(Boolean).join(' ')}`);
  const words = goalWords(goal);
  const items = weigh(foldRows(itemsOf(snapshot, looks), words), words);
  const regions = REGIONS.filter(([region]) => items.some((item) => item.region === region));
  const notes = [];
  if (snapshot.truncated) notes.push('(the window holds more than was read)');
  if (snapshot.partial) notes.push('(read in a hurry: pictures and headings further down may be missing)');
  if (!items.length) notes.push(snapshot.desktop ? '(there are no files or folders on the desktop)' : '(no controls could be read in this window)');
  // A heading and a note for each part, and the notes, come out of the same room.
  const room = Math.max(0, chars - head.join('\n').length - notes.join('\n').length - regions.reduce((sum, [, name]) => sum + name.length + (words.length ? 120 : 70), 0));
  const kept = new Set();
  let used = 0;
  const keep = (list, most) => {
    for (const item of list) {
      const size = item.line.length + 1;
      if (kept.has(item) || used + size > most) continue;
      kept.add(item);
      used += size;
    }
  };
  const order = items.slice().sort((a, b) => b.matched - a.matched || b.worth - a.worth || a.at - b.at);
  keep(order.filter((item) => item.matched), room * (1 + MATCHES_OVER));
  keep(order.filter((item) => !item.matched), Math.max(room, used + room * OTHERS_KEPT));
  const lines = [...head];
  for (const [region, name] of regions) {
    const here = items.filter((item) => item.region === region);
    const shown = here.filter((item) => kept.has(item));
    const hidden = here.filter((item) => !kept.has(item));
    lines.push(`# ${name}`, ...shown.map((item) => item.line));
    if (hidden.length) lines.push(leftOut(hidden));
  }
  return [...lines, ...notes].join('\n');
}

/** Little enough to be a part of a code: a figure to a box, or half of one. */
const PIECE = /^(?:[A-Za-z0-9]|(?=[A-Za-z]*\d)[A-Za-z0-9]{2,6}|[A-Z]{2,4})$/;
/** What may stand between two of them: nothing but room, a dash of any kind, or a dot in the middle of the line. */
const BETWEEN = /^[\s\-\u2010-\u2015\u2212·•]*$/;
/** Words that are only that, or a full stop: passed over. */
const NOTHING = /^[\s\-\u2010-\u2015\u2212·•.]*$/;
/** The most pieces one code is in, and the fewest and most figures all of them come to. */
const CODE_PIECES = 10;
const CODE_CHARS = [3, 12];
/** What a thing says of itself: in the order it's read, and in the order figures alone are looked for. */
const SAYS = ['label', 'value', 'text', 'description'];
const HOLDS = ['value', 'text', 'label', 'description'];
/** A code as a number has lost the noughts it starts with: this many figures are tried. */
const NUMBER_FIGURES = 8;
const GONE = '[verification code]';

/** Words, or a number field's number, with a code in them taken out. */
export function withoutCode(value, scrub) {
  if (typeof value === 'string') {
    const clean = scrub(value);
    if (clean !== value) return clean;
    // "481–220", with a long dash or a dot between its halves.
    const plainer = value.replace(/[\u2010-\u2015\u2212·•]/g, '-');
    const again = plainer === value ? value : scrub(plainer);
    return again === plainer ? value : again;
  }
  if (!Number.isInteger(value) || value < 0) return value;
  // A page says a number in 32 bits: eight figures come a few off.
  const off = value > 2 ** 24 && value < 10 ** NUMBER_FIGURES ? 4 : 0;
  for (let near = value - off; near <= value + off; near++) {
    for (let figures = 1; figures <= NUMBER_FIGURES; figures++) {
      const written = String(near).padStart(figures, '0');
      if (scrub(written) !== written) return GONE;
    }
  }
  return value;
}

/**
 * A code drawn in pieces taken out of the things it's drawn on, whatever they are (text, pictures, buttons, a box to a
 * figure): no piece is the code alone, so those side by side are read together, and only the ones that make it up go.
 * The figures of the row it's in are nobody's secret. Until 2026-12-24 two halves as two texts ("481" and "220"), or in
 * one with a long dash between, reached the model.
 * @param {object[]} items  changed in place: copies of a snapshot's elements, or of its landmarks
 * @param {(text:string) => string} scrub
 */
export function maskPieces(items, scrub) {
  const said = (item, key) => (typeof item[key] === 'string' ? item[key] : Number.isInteger(item[key]) && key === 'value' ? String(item[key]) : '');
  const onlyPieces = (text) => /[A-Za-z0-9]/.test(text) && text.split(/[^A-Za-z0-9]+/).every((word) => !word || PIECE.test(word)) && BETWEEN.test(text.replace(/[A-Za-z0-9]+/g, ''));
  const isCode = (pieces) => {
    const joined = pieces.map(({ word }) => word).join('');
    return joined.length >= CODE_CHARS[0] && joined.length <= CODE_CHARS[1] && scrub(joined) !== joined;
  };
  /** The pieces with nothing but room between them, a run at a time. */
  const runsOf = (keysOf) => {
    const runs = [[]];
    const cut = () => runs.at(-1).length && runs.push([]);
    for (const item of items) {
      for (const key of keysOf(item)) {
        const text = said(item, key);
        if (NOTHING.test(text)) continue;
        let end = 0;
        for (const { 0: word, index: from } of text.matchAll(/[A-Za-z0-9]+/g)) {
          if (!BETWEEN.test(text.slice(end, from))) cut();
          end = from + word.length;
          if (PIECE.test(word)) runs.at(-1).push({ item, key, word, from, to: end });
          else cut();
        }
        if (!BETWEEN.test(text.slice(end))) cut();
      }
    }
    return runs;
  };
  const mask = (pieces) => {
    // Those in the same words go together, with what's between them.
    const spans = [];
    for (const { item, key, from, to } of pieces) {
      const last = spans.at(-1);
      if (last?.item === item && last.key === key) last.to = to;
      else spans.push({ item, key, from, to });
    }
    for (const { item, key, from, to } of spans.reverse()) {
      const was = said(item, key);
      const now = `${was.slice(0, from)}${spans.length === 1 ? GONE : '•'}${was.slice(to)}`;
      // The same words said twice of one thing (a button's name, and what's drawn on it) go from both.
      for (const other of SAYS) if (other === key || said(item, other) === was) item[other] = now;
    }
  };
  // Read twice: each by the figures it holds alone (a box named "Digit 1"), then by every word of it ("Your code 481").
  const alone = (item) => HOLDS.find((key) => onlyPieces(said(item, key)));
  for (const keysOf of [(item) => (alone(item) ? [alone(item)] : SAYS), () => SAYS]) {
    const found = [];
    for (const run of runsOf(keysOf)) {
      for (let start = 0; start < run.length - 1; start++) {
        for (let end = start + 2; end <= Math.min(run.length, start + CODE_PIECES); end++) {
          if (!isCode(run.slice(start, end))) continue;
          found.push(run.slice(start, end));
          start = end - 1;
          break;
        }
      }
    }
    // From the last back, so that where each begins is still so.
    for (const pieces of found.reverse()) mask(pieces);
  }
}

/**
 * The landmarks with the same things taken out of them as were taken out of the elements (host.js scrubbedSnapshot:
 * a code that came by text is never told to a model). A numbered one's name and value are its element's, cleaned
 * already, a figure to a box and all; every other word is cleaned here, those a code is spread over as well.
 * @param {object[]} landmarks
 * @param {object[]} elements  cleaned
 * @param {(text:string) => string} scrub
 */
export function scrubbedLandmarks(landmarks, elements, scrub) {
  const byId = new Map((elements || []).map((element) => [element.id, element]));
  const clean = (value) => withoutCode(value, scrub);
  const cleaned = (landmarks || []).map((mark) => {
    const next = { ...mark };
    for (const key of ['label', 'value', 'text', 'placeholder', 'in', 'url']) if (key in next) next[key] = clean(next[key]);
    const element = mark.id === undefined ? null : byId.get(mark.id);
    if (element) for (const key of ['label', 'value']) if (key in next && element[key] !== undefined) next[key] = element[key];
    return next;
  });
  maskPieces(cleaned, scrub);
  return cleaned;
}

// ---- the rest of the Mac ----

const STATES = { front: 'in front', visible: 'showing', covered: 'behind other windows', minimized: 'minimized', fullscreen: 'full screen', elsewhere: 'on another desktop', hidden: 'hidden' };
const NEAREST = ['front', 'visible', 'fullscreen', 'covered', 'elsewhere', 'minimized', 'hidden'];
/** An app's windows told, at most; the rest are counted. */
const APP_WINDOWS = 4;

/**
 * What the Mac has open, in a few lines: the app in front with its menus, then every other app's windows, the ones
 * nearest to hand first, each with its screen (when there's more than one) and how to think of getting to it.
 * @param {object} now
 * @param {object[]|{windows:object[], screens?:object[], unanswered?:number[], unasked?:number[], names?:object, overview?:boolean}} now.windows
 *   jester-driver's `windows` reply, or its list; of the reply, the apps (pids, and their names) that weren't heard from
 * @param {{pid?:number, name?:string}|null} [now.front]  the app in front, when it's known better than the list has it
 * @param {string[]} [now.menus]  the front app's menu titles
 * @param {{pid:number, name:string}[]} [now.apps]  the running apps (`apps`), for those with no window at all
 * @param {number} [chars]
 */
export function macNow({ windows = [], front = null, menus = [], apps = [] } = {}, chars = MAP_LIMITS.mac) {
  const reply = Array.isArray(windows) ? { windows } : windows || {};
  const list = (reply.windows || []).filter((window) => window?.app || window?.pid);
  const { unanswered = [], unasked = [], names = {} } = reply;
  const nameOf = (pid) => clipped(squash(names[pid] || (apps || []).find((app) => app?.pid === pid)?.name), 40);
  const screens = new Set(list.map((window) => window.screen?.index).filter(Number.isFinite));
  const several = (reply.screens?.length || 0) > 1 || screens.size > 1;
  const groups = new Map();
  for (const window of list) groups.set(window.pid ?? window.app, [...(groups.get(window.pid ?? window.app) || []), window]);
  const rank = (window) => (NEAREST.indexOf(window.state) + NEAREST.length + 1) % (NEAREST.length + 1);
  const first = front?.pid ?? list.find((window) => (front?.name ? plain(window.app) === plain(front.name) : window.state === 'front'))?.pid ?? null;
  const ordered = [...groups].map(([key, own]) => [key, own.slice().sort((a, b) => rank(a) - rank(b))]).sort(([a, x], [b, y]) => (b === first) - (a === first) || rank(x[0]) - rank(y[0]));
  const where = (window) => {
    const said = [STATES[window.state] || 'open'];
    if (window.fullscreen && window.state !== 'fullscreen') said.push('full screen');
    if (several && window.screen?.name) said.push(`on the ${window.screen.name}`);
    return said.join(', ');
  };
  const windowed = (own) => {
    const told = own.slice(0, APP_WINDOWS).map((window) => `${window.title ? quote(window.title, MAP_LIMITS.title) : 'a window'} (${where(window)})`);
    return `${told.join('; ')}${own.length > told.length ? `; and ${own.length - told.length} more` : ''}`;
  };
  const lines = ['Mac now:'];
  if (reply.overview) lines.push('Mission Control is open over all of it: which window shows, and where, isn’t so until it’s closed (escape).');
  let left = 0;
  let used = lines.join('\n').length;
  const add = (line, always = false) => {
    if (!always && used + line.length + 1 > chars - 40) return false;
    lines.push(line);
    used += line.length + 1;
    return true;
  };
  const name = front?.name || groups.get(first)?.[0]?.app;
  if (name) {
    const own = groups.get(first);
    add(`In front: ${clipped(squash(name), 40)}${unanswered.includes(first) ? ', which isn’t answering' : ''}${own ? ` — ${windowed(own)}` : unanswered.includes(first) || unasked.includes(first) ? ', its windows not known' : ', with no window open'}`, true);
    const titles = (menus || []).map(squash).filter(Boolean);
    if (titles.length) add(`Its menus: ${clipped(titles.join(', '), 240)}`);
  }
  for (const [key, own] of ordered) {
    if (name && key === first) continue;
    if (!add(`${clipped(squash(own[0].app || 'An app'), 40)}${unanswered.includes(key) ? ' (not answering)' : ''}: ${windowed(own)}`)) left += 1;
  }
  // Never "no window open" of an app that wasn't heard from: one that isn't answering may have ten.
  const quiet = [...unanswered, ...unasked].filter((pid) => !groups.has(pid) && pid !== first);
  const named = (pids) => pids.filter((pid) => quiet.includes(pid)).map(nameOf).filter(Boolean).join(', ');
  if (named(unanswered) && !add(`Not answering, so its windows aren’t known: ${named(unanswered)}`)) left += 1;
  if (named(unasked) && !add(`Not asked in time, so its windows aren’t known: ${named(unasked)}`)) left += 1;
  const bare = (apps || []).filter((app) => app?.name && !groups.has(app.pid) && app.pid !== first && !quiet.includes(app.pid)).map((app) => squash(app.name));
  if (bare.length && !add(`Running with no window open: ${bare.join(', ')}`)) left += bare.length;
  if (left) lines.push(`(and ${left} more app${left === 1 ? '' : 's'})`);
  return lines.length > 1 ? lines.join('\n') : 'Mac now: nothing is open.';
}

// ---- whether a thing is there ----

/** What a planner calls a kind, for the kinds here. "button" is a pop-up too, as find-named.js has it. */
const ASKED = { button: ['button', 'menu'], popup: ['menu'], dropdown: ['menu', 'field'], checkbox: ['toggle'], switch: ['toggle'], radio: ['toggle'], box: ['field'], textbox: ['field'], input: ['field'], folder: ['file'] };

/**
 * The numbered elements, each by the name the map shows it with (landmarkText): one the app names only by the words beside
 * it, or a window's own button, has its name in its landmark alone, and a plan made from the map calls it by that. For
 * findNamed, which goes by labels: findNamed({ ...snapshot, elements: namedElements(snapshot) }, …). A copy where a name
 * was put in, the snapshot's own element otherwise; the numbers are the same.
 * @param {object} snapshot
 * @returns {object[]}
 */
export function namedElements(snapshot) {
  const names = new Map((Array.isArray(snapshot?.landmarks) ? snapshot.landmarks : []).filter((mark) => mark?.id !== undefined && mark.label).map((mark) => [mark.id, mark.label]));
  return (snapshot?.elements || []).map((element) => (!element.label && names.has(element.id) ? { ...element, label: names.get(element.id) } : element));
}

/**
 * Facts about the screen as it was read, for scoring a path before anything is done (paths.js).
 * @param {object} snapshot
 * @returns {{
 *   has:(name:string, kind?:string) => boolean,
 *   look:(name:string, kind?:string) => 'here'|'greyed'|'several'|'near'|'none',
 *   find:(name:string, kind?:string) => object|null,
 *   says:(words:string) => boolean,
 *   dialog:boolean, busy:boolean, complete:boolean
 * }}
 *   has: one control is that one, and can be used now; look: which way it isn't ("several" fit alike, "near" only has
 *   the words in a longer name); says: whether those words are anywhere on screen, pictures and running text too;
 *   complete: all of the window was read, so "none" is a fact and not a gap
 */
export function landmarkFacts(snapshot) {
  const elements = namedElements(snapshot);
  const own = new Map((snapshot?.elements || []).map((element) => [element.id, element]));
  const marks = Array.isArray(snapshot?.landmarks) ? snapshot.landmarks : [];
  const within = (kind) => {
    const asked = plain(kind);
    if (!asked) return elements;
    const kinds = ASKED[asked] || [asked];
    return elements.filter((element) => kinds.includes(kindOf(element.role)) || element.role === asked);
  };
  // By the name the map gives it, else by what's in the field ("Enter your zip"), which a name put in would hide.
  const found = (list, name) => {
    const now = findNamed({ ...snapshot, elements: list }, String(name ?? ''));
    return now.none ? findNamed({ ...snapshot, elements: list.map((element) => (element.placeholder ? { ...element, label: own.get(element.id)?.label } : element)) }, String(name ?? '')) : now;
  };
  const look = (name, kind) => {
    const list = within(kind);
    const now = found(list, name);
    if (now.element) return 'here';
    if (now.ambiguous) return 'several';
    // A greyed-out one is passed over by findNamed, as it can't be pressed; that it's there is worth knowing.
    if (list.some((element) => element.disabled) && found(list.map((element) => ({ ...element, disabled: false })), name).element) return 'greyed';
    return now.partial ? 'near' : 'none';
  };
  const everything = [snapshot?.window?.title, ...elements.flatMap((element) => [element.label, typeof element.value === 'string' ? element.value : '']), ...marks.flatMap((mark) => [mark.label, mark.text, typeof mark.value === 'string' ? mark.value : ''])].filter(Boolean).map(plain);
  return {
    has: (name, kind) => look(name, kind) === 'here',
    look,
    find: (name, kind) => own.get(found(within(kind), name).element?.id) || null,
    says: (words) => !!plain(words) && everything.some((text) => hasWord(text, plain(words))),
    dialog: marks.some((mark) => ON_TOP.has(mark.region)),
    busy: marks.some((mark) => mark.busy),
    complete: !!snapshot && !snapshot.truncated && !snapshot.unbuilt
  };
}

/**
 * A control a plan names ("the Search field", "the second Save button"), found on screen with no model: by its kind
 * and its name, counted down the screen when an ordinal says which. After Freefall's match_ax (live/resolve.py), with
 * one rule of Jester's own: only when the match is unambiguous. Two that fit alike, with nothing to tell them apart,
 * is no match, and the step goes to the model's eyes as it always did (executor.js): a step is never done to a guess.
 * Nor is a control whose name only holds the words ("Reply All" for "Reply", "Play Next" for "Play", "News" for
 * "New"): settled is the name exactly, or what its kind says of it, never a longer name that has it in.
 *
 * Pure: a snapshot and words in, an element (or why not) out.
 */

import { plain } from './screen.js';

/** How long a named control is waited for, when it isn't on screen yet (Freefall's 1.5 s): host.js seek. */
export const FIND_WAIT_MS = 1500;

/** The least a match scores: every word of the name there. Exact, the name and nothing more, scores 1; a longer name
 * with it in scores between, and is never one to press without the model (settled). */
const ENOUGH = 0.7;
/** How far ahead of the next the best must be to be the one meant. */
const MARGIN = 0.15;
/** Rows within this many points of each other are one line, when counting down the screen. */
const SAME_LINE_PT = 8;

/** A kind of control, in the words people and planners use for it. */
const FIELDS = ['textfield', 'searchfield', 'textarea', 'combobox'];
const ROLE_WORDS = new Map([
  ['button', ['button', 'popup']],
  ['field', FIELDS],
  ['box', FIELDS],
  ['textbox', FIELDS],
  ['input', FIELDS],
  ['bar', ['searchfield', 'textfield', 'combobox']],
  ['link', ['link']],
  ['tab', ['tab']],
  ['menu', ['popup', 'menuitem']],
  ['checkbox', ['checkbox', 'switch']],
  ['switch', ['switch', 'checkbox']],
  ['toggle', ['switch', 'checkbox']],
  ['radio', ['radio']],
  ['dropdown', ['popup', 'combobox']],
  ['popup', ['popup', 'combobox']],
  ['slider', ['slider']],
  ['row', ['row']]
]);
/** What a control's own kind says of it, as a name would: a search field is a "search" field whatever its label. */
const ROLE_SAYS = { searchfield: ['search'], textarea: ['text'], textfield: ['text'], menuitem: ['menu', 'item'] };
const STOP = new Set(['the', 'a', 'an', 'on', 'in', 'of', 'to', 'at', 'for', 'please', 'that', 'this', 'it', 'one', 'item', 'element', 'named', 'called', 'labeled', 'labelled', 'with', 'click', 'tap', 'press', 'hit', 'select', 'choose', 'open']);
const ORDINALS = new Map([
  ['first', 1], ['1st', 1], ['second', 2], ['2nd', 2], ['third', 3], ['3rd', 3], ['fourth', 4], ['4th', 4], ['fifth', 5], ['5th', 5],
  ['sixth', 6], ['6th', 6], ['seventh', 7], ['7th', 7], ['eighth', 8], ['8th', 8], ['ninth', 9], ['9th', 9], ['tenth', 10], ['10th', 10], ['last', -1]
]);
/** Never a control to press: words on a page, a heading. */
const NOT_CONTROLS = new Set(['text', 'heading']);

/** Words ending in s that aren't one more of something: "News" is never "New", "Status" never "Statu". */
const NOT_PLURAL = /(?:ss|us|is|news)$/;
/** One word as it's compared: "Messages" is "message", "Settings" is "setting"; "Address" stays. Near, not exact:
 * "Comments" and "Comment" are two buttons in many an app, so only the words as written make a name exactly. */
const stem = (word) => (word.length > 3 && word.endsWith('s') && !NOT_PLURAL.test(word) ? word.slice(0, -1) : word);
const rawWordsOf = (text) => plain(text).match(/[\p{L}\p{N}]+/gu) || [];
const wordsOf = (text) => rawWordsOf(text).map(stem);

/**
 * What a target says: the words of its name (`name` as compared, `words` as written), the kinds it may be, and which
 * of several (1 the first, -1 the last). `ordinal: false` reads an ordinal word as part of the name ("First name field").
 */
export function namedTarget(text, { ordinal = true } = {}) {
  const written = rawWordsOf(String(text ?? '').replace(/[“”"']/g, ' '));
  const words = written.map(stem);
  let nth = null;
  let roles = null;
  const name = [];
  const said = [];
  for (const [i, word] of words.entries()) {
    // "Check box" is one kind.
    if (word === 'check' && words[i + 1] === 'box') continue;
    if (ordinal && nth === null && ORDINALS.has(word)) {
      nth = ORDINALS.get(word);
      continue;
    }
    const kind = ROLE_WORDS.get(word === 'box' && words[i - 1] === 'check' ? 'checkbox' : word);
    // A kind's word is the kind only at the end ("Search field", "the Save button"): "Button Shapes" is a name.
    if (kind && words.slice(i + 1).every((later) => ROLE_WORDS.has(later) || STOP.has(later))) {
      roles = new Set([...(roles || []), ...kind]);
      continue;
    }
    if (!STOP.has(word)) {
      name.push(word);
      said.push(written[i]);
    }
  }
  return { name, words: said, roles, nth };
}

/**
 * How well an element's name answers the words: `score` 1 exactly, ENOUGH or more when it has them all, less when not;
 * `settled` when it's the one named, not one near it: the name as written, or what its kind says of it.
 */
function scored(element, { name, words, roles }) {
  const no = { score: 0, settled: false };
  if (element.disabled || NOT_CONTROLS.has(element.role)) return no;
  if (element.frame && (element.frame.w <= 0 || element.frame.h <= 0)) return no;
  if (roles && !roles.has(element.role)) return no;
  // Only its kind said ("the second field"): any of that kind is it.
  if (!name.length) return roles ? { score: ENOUGH, settled: true } : no;
  const label = element.label || element.placeholder || '';
  const own = wordsOf(label);
  const kind = ROLE_SAYS[element.role] || [];
  const has = name.filter((word) => own.includes(word));
  const byKind = name.filter((word) => !own.includes(word) && kind.includes(word));
  if (has.length + byKind.length < name.length) return { score: (0.5 * (has.length + byKind.length)) / name.length, settled: false };
  const written = rawWordsOf(label).join(' ');
  if (written === words.join(' ')) return { score: 1, settled: true };
  // Every word its kind's ("Search field" for Spotify's "What do you want to play?"), or the rest its name exactly
  // ("Message text box" for a text area named "Message"): enough, and no more.
  const rest = words.filter((_, i) => own.includes(name[i]));
  if (name.every((word) => kind.includes(word)) || (byKind.length && rest.join(' ') === written)) return { score: ENOUGH, settled: true };
  // Every word there, and more besides ("Save As…" for "Save"), or only as a plural ("Comments"): near, not it.
  return { score: ENOUGH + 0.15 * (name.length / Math.max(own.length, name.length)), settled: false };
}

/** Down the screen, then across: by frame where every one has one, else in the order they were read. */
function readingOrder(list) {
  if (!list.every(({ element }) => element.frame)) return list.slice().sort((a, b) => a.index - b.index);
  const line = ({ element }) => Math.round(element.frame.y / SAME_LINE_PT);
  return list.slice().sort((a, b) => line(a) - line(b) || a.element.frame.x - b.element.frame.x || a.index - b.index);
}

function pick(elements, target, nth) {
  const all = elements.map((element, index) => ({ element, index, ...scored(element, target) })).filter(({ score }) => score >= ENOUGH);
  const settled = all.filter((one) => one.settled);
  // Only names near it ("Reply All" for "Reply"): not the one named, and not waited out, as it may never be drawn.
  if (!settled.length) return all.length ? { partial: all.length } : { none: true };
  const best = Math.max(...settled.map(({ score }) => score));
  const close = settled.filter(({ score }) => score >= best - MARGIN - 1e-9);
  if (nth === null) return close.length === 1 ? { element: close[0].element, score: best } : { ambiguous: close.length };
  // Which of several: of the kind most of the close ones are ("the second result" is a row, not the heading over
  // them). A tie between two kinds can't be counted.
  const counts = new Map();
  for (const { element } of close) counts.set(element.role, (counts.get(element.role) || 0) + 1);
  const [[role, most], second] = [...counts.entries()].sort((a, b) => b[1] - a[1]);
  if (second && second[1] === most) return { ambiguous: close.length };
  const row = readingOrder(close.filter(({ element }) => element.role === role));
  const at = nth === -1 ? row.length - 1 : nth - 1;
  return at < row.length ? { element: row[at].element, score: best } : { none: true, fewer: row.length };
}

/**
 * The one control a target names on this screen.
 * @param {object} snapshot  jester-driver's snapshot
 * @param {string} text  what the plan calls it: "Search field", "the second Save button"
 * @param {{nth?:number}} [options]  nth: which of several, counted down the screen (1 the first, -1 the last)
 * @returns {{element:object, score:number}|{ambiguous:number}|{partial:number}|{none:true, fewer?:number}}
 *   partial: only controls whose names hold the words and more (or as a plural), how many
 */
export function findNamed(snapshot, text, { nth = null } = {}) {
  const elements = snapshot?.elements || [];
  const said = namedTarget(text);
  const which = Number.isInteger(nth) && nth !== 0 ? nth : said.nth;
  // An ordinal's word may be the name's own ("First name field"): read as a name first, it fits one control alone,
  // and exactly. A label that only has the word in ("Last Christmas" for "last row") is counted, never taken.
  if (said.nth !== null && !(Number.isInteger(nth) && nth !== 0)) {
    const whole = pick(elements, namedTarget(text, { ordinal: false }), null);
    if (whole.element && whole.score === 1) return whole;
  }
  if (!said.name.length && !said.roles) return { none: true };
  return pick(elements, said, which);
}

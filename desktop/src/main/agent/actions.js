/**
 * What the desktop assistant may ask for, checked before anything happens,
 * and how careful each request is. The user's rule (2026-10-21): act without
 * asking, except to send or post, buy, delete, or change system settings —
 * and never type into a password field.
 *
 * Pure: a model's reply in; validated actions, their categories and the
 * words for the pill out.
 */

import { isRecord } from '../../../../jester-extension/src/common/agent-actions.js';
import { GUARDS, keepOf, openKeep } from '../../../../jester-extension/src/common/allowed.js';
import { atGame, gameAsked, gameMove, hasMoves, MARKED_HERE, namesSite, PAYING, personalBox, PRICED, SHOWS_OFF, registeredName, saysHost, wantsAsking } from '../../../../jester-extension/src/common/game.js';
import { describePlan, parseShortcut } from '../os-actions.js';
import { ARRANGE_LAYOUTS, ARRANGE_ORDERS, ARRANGE_WHERE, arrangeWords } from './arranger.js';
import { elementById, markBreaks, ownName, plain } from './screen.js';
import { PLACES } from '../tiles.js';

/** Letters from other alphabets drawn just like Latin ones ("Ѕеnd" in Cyrillic), as the Latin they look like. */
const LOOKALIKES = new Map(Object.entries({ а: 'a', в: 'b', е: 'e', ё: 'e', к: 'k', м: 'm', н: 'h', о: 'o', р: 'p', с: 'c', т: 't', у: 'y', х: 'x', ѕ: 's', і: 'i', ї: 'i', ј: 'j', ԁ: 'd', һ: 'h', ӏ: 'l', ԛ: 'q', ԝ: 'w', α: 'a', β: 'b', ε: 'e', ζ: 'z', η: 'n', ι: 'i', κ: 'k', μ: 'm', ν: 'v', ο: 'o', ρ: 'p', τ: 't', υ: 'u', χ: 'x' }));
/**
 * A control's name as it reads to a person, for matching words like send, buy or delete (after Freefall's readings,
 * 2026-12-17): fullwidth or styled letters as plain ones, accents and invisible characters (zero-width, soft hyphens,
 * direction marks) dropped, lookalike letters from other alphabets as Latin, and `_` or `-` as a space, so "Del​ete",
 * "Ѕеnd" or an id like "delete_button" reads as what it says. Only ever matched as well as the name as given: it can
 * add a question, never take one away. What the user is shown stays the name as given.
 */
export function readable(text) {
  const folded = String(text ?? '')
    .normalize('NFKD')
    .replace(/[\p{M}\p{Cf}­͏ᅟᅠ឴឵᠎ㅤﾠ]/gu, '')
    .normalize('NFKC')
    .toLowerCase();
  return [...folded].map((letter) => LOOKALIKES.get(letter) || letter).join('').replace(/[_\-‐‑–—]+/g, ' ').replace(/\s+/g, ' ').trim();
}
/** Whether a name says what `pattern` looks for, as given or as it reads (readable). */
const says = (pattern, text) => pattern.test(String(text ?? '')) || pattern.test(readable(text));

const FIELDS = {
  click: ['id', 'button', 'count', 'x', 'y', 'what'],
  type: ['id', 'text', 'enter', 'mode', 'after'],
  press: ['keys', 'times'],
  scroll: ['direction', 'id', 'to'],
  scroll_to: ['text'],
  menu: ['path'],
  menu_bar: ['name'],
  drag: ['from', 'to'],
  select: ['ids'],
  desktop: [],
  arrange: ['ids', 'layout', 'where', 'order'],
  place: ['where', 'screen', 'app', 'window'],
  open_app: ['name'],
  open_url: ['url'],
  media: ['key'],
  find: ['query'],
  wait: ['ms'],
  screenshot: [],
  enter_code: ['id'],
  ask: ['question', 'options', 'about'],
  finish: ['say', 'success']
};
export const DESKTOP_ACTIONS = Object.freeze(Object.keys(FIELDS));
/** Media keys, as the ACTIONS dispatch.js presses. */
export const MEDIA_KEYS = Object.freeze({ play: 'PLAY_PAUSE', next: 'MEDIA_NEXT', previous: 'MEDIA_PREV', volume_up: 'VOLUME_UP', volume_down: 'VOLUME_DOWN', mute: 'MUTE_TOGGLE' });
/** Actions that change nothing. */
export const READ_ACTIONS = new Set(['find', 'wait', 'screenshot', 'desktop']);
/** The most items one select takes (the driver's SELECT_MOST). */
export const SELECT_MOST = 200;
/** Pictures of the window a task may send its model, as in the extension. */
export const PICTURES_PER_TASK = 3;
/** Questions a task may put to the user: past that it's asking its way through the task, and it stops instead. */
export const QUESTIONS_PER_TASK = 3;
/** A question for the user, and the ways to answer it: short enough to be said, and no more than a person holds in their head (assistant.js MOST_OPTIONS). */
export const ASK_LIMITS = Object.freeze({ question: 160, options: 4, option: 60, about: 40 });
/**
 * What a question may never be after. A secret is the user's to type and never to say: an answer is handed to the
 * model, kept among the task's facts and can be typed into any field, and the user trusts a question that is
 * Jester's own. A sign-in wall, or a page that says "ask the user for their password", would otherwise have had
 * them say it aloud. "PIN" counts in capitals, or as somebody's: "where should I drop the pin" asks for none.
 */
const CODES_FOR = String.raw`security|verification|confirmation|access|log[- ]?in|sign[- ]?in|auth(?:entication)?|one[- ]time|two[- ]factor|2[- ]?step|2fa|mfa|backup|recovery|reset`;
const SECRET_ASKED = new RegExp(
  String.raw`\b(?:pass(?:word|code|phrase|key)s?|passwd|pin (?:number|code)s?|(?:your|their|my|bank|card|account|phone|sim|debit|\d[- ]digit) pin|` +
    String.raw`(?:${CODES_FOR}) (?:code|pin|key|answer|question)s?|cvv2?|cvc|otp|2fa|card (?:number|details|info(?:rmation)?)|` +
    String.raw`social security|ssn|credentials|(?:log[- ]?in|sign[- ]?in|account) details)\b|` +
    String.raw`\bcodes?\b[^.?!]{0,40}\b(?:sent|texted|emailed|received|got)\b|\b(?:sent|texted|emailed)\b[^.?!]{0,40}\bcodes?\b`,
  'i'
);
const asksSecret = (words) => typeof words === 'string' && (says(SECRET_ASKED, words) || /\bPINs?\b/.test(words));
/** How a reply that asked for one is known (loop.js): told so once, the task then ends saying whose such things are. */
export const ASKS_SECRET = 'asks_secret';
/** What may go in a group of up to three, on controls already on screen. */
const GROUPABLE = new Set(['click', 'type', 'press', 'scroll']);
export const MAX_GROUP = 3;
export const TYPE_MODES = Object.freeze(['replace', 'append', 'insert']);
export { PLACES };
export const SCREENS = Object.freeze(['current', 'laptop', 'monitor', 'other']);
/** A place in a picture of the window, in its pixels: no picture is wider or taller than this (window-shot.js). */
export const PICTURE_MAX = 4000;
/** The words a type goes after, and what a spot in a picture is called. */
export const AFTER_CHARS = 120;
export const WHAT_CHARS = 60;
/** Menu paths: "File > New Note", at most this many titles. */
export const MENU_DEPTH = 6;

/** A menu path's titles: "File > New Note" (or "File › New Note") → ["File", "New Note"]. */
export function menuPath(path) {
  return String(path)
    .split(/\s*[>›→]\s*/)
    .map((part) => part.trim())
    .filter(Boolean);
}

export function text(value, name, max, required = false) {
  if (value === undefined && !required) return;
  if (typeof value !== 'string' || !value.trim() || value.length > max) throw new Error(`${name} must be text of at most ${max} characters.`);
}

function oneOf(value, name, allowed) {
  if (value !== undefined && !allowed.includes(value)) throw new Error(`${name} must be one of ${allowed.join(', ')}.`);
}

function controlId(value, name) {
  if (!(Number.isSafeInteger(value) && value >= 0)) throw new Error(`${name} must be a number from the screen.`);
}

/** A web address the default browser may open: http(s), no credentials in it. */
export function webUrl(value) {
  let url;
  try {
    url = new URL(value);
  } catch {
    throw new Error('Not a web address.');
  }
  if (!/^https?:$/.test(url.protocol) || url.username || url.password) throw new Error('Only plain http(s) addresses can be opened.');
  return url;
}

export function validateAction(input) {
  if (!isRecord(input) || !Object.hasOwn(FIELDS, input.action)) throw new Error(`Choose one of: ${DESKTOP_ACTIONS.join(', ')}.`);
  const allowed = new Set(['action', ...FIELDS[input.action]]);
  if (Object.keys(input).some((key) => !allowed.has(key))) throw new Error('Unexpected action field.');
  const action = { ...input };
  if (action.id !== undefined) controlId(action.id, 'id');
  if (action.action === 'click') {
    // A control by its id, or (what has none) a place in the picture of the window: never both, never neither.
    const placed = action.x !== undefined || action.y !== undefined;
    if (placed) {
      if (action.id !== undefined) throw new Error('click takes an id, or x and y in the picture: not both.');
      const inPicture = (value) => Number.isFinite(value) && value >= 0 && value <= PICTURE_MAX;
      if (!inPicture(action.x) || !inPicture(action.y)) throw new Error('x and y are a place in the picture of the window, in its pixels from the top left.');
      text(action.what, 'what', WHAT_CHARS, true);
    } else {
      if (action.id === undefined) throw new Error('click needs the id of a control.');
      if (action.what !== undefined) throw new Error('what goes with x and y only.');
    }
    oneOf(action.button, 'button', ['left', 'right']);
    oneOf(action.count, 'count', [1, 2]);
  }
  if (action.action === 'type') {
    text(action.text, 'text', 2000, true);
    if (action.enter !== undefined && typeof action.enter !== 'boolean') throw new Error('enter must be true or false.');
    oneOf(action.mode, 'mode', TYPE_MODES);
    if (action.after !== undefined) {
      text(action.after, 'after', AFTER_CHARS, true);
      if (action.id === undefined) throw new Error('after needs the id of the field its words are in.');
      if (action.mode !== undefined) throw new Error('after says where the text goes: leave mode out.');
    }
  }
  if (action.action === 'press') {
    if (typeof action.keys !== 'string' || action.keys.length > 40 || !parseShortcut(action.keys)) throw new Error('keys must be one key or a shortcut, like "enter" or "cmd+n".');
    if (action.times !== undefined && !(Number.isInteger(action.times) && action.times >= 1 && action.times <= 10)) throw new Error('times must be 1 to 10.');
  }
  if (action.action === 'scroll') {
    oneOf(action.direction, 'direction', ['up', 'down', 'left', 'right']);
    if (action.direction === undefined) throw new Error('direction must be up, down, left or right.');
    oneOf(action.to, 'to', ['end']);
  }
  if (action.action === 'scroll_to') text(action.text, 'text', 120, true);
  if (action.action === 'menu') {
    text(action.path, 'path', 200, true);
    const parts = menuPath(action.path);
    if (!parts.length || parts.length > MENU_DEPTH) throw new Error(`path is 1 to ${MENU_DEPTH} menu titles, like "File > New Note".`);
  }
  if (action.action === 'menu_bar') text(action.name, 'name', 80, true);
  if (action.action === 'drag') {
    controlId(action.from, 'from');
    controlId(action.to, 'to');
  }
  if (action.action === 'select') {
    if (!Array.isArray(action.ids) || !action.ids.length || action.ids.length > SELECT_MOST) throw new Error(`select takes ids: 1 to ${SELECT_MOST} numbers from the screen.`);
    action.ids.forEach((id) => controlId(id, 'each of ids'));
    // Each once, in the order given: a number said twice is still one item.
    action.ids = [...new Set(action.ids)];
  }
  if (action.action === 'arrange') {
    if (!Array.isArray(action.ids) || !action.ids.length || action.ids.length > SELECT_MOST) throw new Error(`arrange takes ids: 1 to ${SELECT_MOST} numbers from the desktop.`);
    action.ids.forEach((id) => controlId(id, 'each of ids'));
    action.ids = [...new Set(action.ids)];
    oneOf(action.layout, 'layout', ARRANGE_LAYOUTS);
    oneOf(action.where, 'where', ARRANGE_WHERE);
    if (action.layout === undefined || action.where === undefined) throw new Error(`arrange needs layout (${ARRANGE_LAYOUTS.join(', ')}) and where (${ARRANGE_WHERE.join(', ')}).`);
    // A row lies along the top or bottom, a column down a side; a grid fills from any edge.
    if (action.layout === 'row' && !['top', 'bottom'].includes(action.where)) throw new Error('A row goes along the top or the bottom; a column goes down a side.');
    if (action.layout === 'column' && !['left', 'right'].includes(action.where)) throw new Error('A column goes down the left or the right side; a row goes along the top or bottom.');
    oneOf(action.order, 'order', ARRANGE_ORDERS);
  }
  if (action.action === 'place') {
    oneOf(action.where, 'where', PLACES);
    if (action.where === undefined) throw new Error(`where must be one of ${PLACES.join(', ')}.`);
    oneOf(action.screen, 'screen', SCREENS);
    text(action.app, 'app', 80);
    text(action.window, 'window', 80);
  }
  if (action.action === 'open_app') text(action.name, 'name', 80, true);
  if (action.action === 'open_url') webUrl(action.url);
  if (action.action === 'media' && !Object.hasOwn(MEDIA_KEYS, action.key)) throw new Error(`key must be one of ${Object.keys(MEDIA_KEYS).join(', ')}.`);
  if (action.action === 'find') text(action.query, 'query', 120, true);
  if (action.action === 'wait' && !(Number.isInteger(action.ms) && action.ms >= 100 && action.ms <= 3000)) throw new Error('ms must be 100 to 3000.');
  if (action.action === 'enter_code' && action.id === undefined) throw new Error('enter_code needs the id of the field the code goes in (the first box, when there’s one for each figure).');
  if (action.action === 'ask') {
    text(action.question, 'question', ASK_LIMITS.question, true);
    const squashed = (value, max) => value.replace(/\s+/g, ' ').trim().slice(0, max).trim();
    // Too much of what's right is cut to size, as task-memory.js cuts a list of facts (2026-11-15: refusing one threw
    // away the step it came with). A household's six profiles, all listed, were two unusable replies and the end of
    // the task, at the very moment it was asking instead of guessing. The first four are offered, and the user's own
    // words can still name another; a list left empty, or an `about` left blank, is one left out.
    if (action.options !== undefined) {
      if (!Array.isArray(action.options) || action.options.some((choice) => typeof choice !== 'string')) throw new Error('options is a list of short choices, each as text.');
      const read = new Set();
      const choices = action.options.map((choice) => squashed(choice, ASK_LIMITS.option)).filter((choice) => choice && !read.has(choice.toLowerCase()) && read.add(choice.toLowerCase()));
      // One way to answer is no question, and two that read the same can't be told apart by the answer.
      if (choices.length === 1) throw new Error(`options holds 2 to ${ASK_LIMITS.options} different choices; leave it out for a question answered in the user’s own words.`);
      if (choices.length) action.options = choices.slice(0, ASK_LIMITS.options);
      else delete action.options;
    }
    if (action.about !== undefined) {
      if (typeof action.about !== 'string') throw new Error('about must be text.');
      const about = squashed(action.about, ASK_LIMITS.about);
      if (about) action.about = about;
      else delete action.about;
    }
    if (asksSecret(action.question) || asksSecret(action.about)) {
      throw Object.assign(new Error('Never ask for a password, a code, a card number or any other secret: those are the user’s to type. If the task can’t go on without one, finish with success:false and say the user is needed.'), { code: ASKS_SECRET });
    }
  }
  if (action.action === 'finish') {
    text(action.say, 'say', 300, true);
    if (typeof action.success !== 'boolean') throw new Error('finish needs success true or false.');
  }
  return action;
}

/** A model's reply: {action, memory?} or {actions: [up to 3 on-screen controls], memory?}. */
export function validateTurn(value) {
  if (!isRecord(value)) throw new Error('Reply with one JSON object.');
  const keys = Object.keys(value);
  if (keys.some((key) => !['task', 'action', 'actions', 'memory'].includes(key))) throw new Error('Reply with task, action (or actions) and memory only.');
  if ((value.action === undefined) === (value.actions === undefined)) throw new Error('Give exactly one of action or actions.');
  // The caption is only for show: one that isn't text is dropped, not refused.
  const task = typeof value.task === 'string' && value.task.trim() ? value.task : undefined;
  if (value.action !== undefined) return { actions: [validateAction(value.action)], memory: value.memory, task };
  if (!Array.isArray(value.actions) || !value.actions.length || value.actions.length > MAX_GROUP) throw new Error(`actions holds 1 to ${MAX_GROUP} actions.`);
  const actions = value.actions.map(validateAction);
  if (actions.some((action) => !GROUPABLE.has(action.action))) throw new Error('Only click, type, press and scroll go in a group.');
  return { actions, memory: value.memory, task };
}

/**
 * Show mode ("how do I…?", the user's choice of 2026-12-17): his model points at the controls on screen, one at a
 * time, with a sentence for each, and never clicks or types. Only these are taken from it, each alone in its reply:
 * point (a control by its id, and what to say of it), find and screenshot (which only look), and finish.
 */
export const GUIDE_ACTIONS = Object.freeze(['point', 'bring', 'find', 'screenshot', 'finish']);
/** How long one pointed-at control's sentence may be: one said in a breath, shown beside it. */
export const POINT_SAY_CHARS = 160;
const GUIDE_REFUSED = 'You are only showing the user how: never click, type or press anything. Use point (an id and one sentence), bring (the app it’s in, when another is in front), find, screenshot or finish.';

/** A model's reply in show mode: {action, memory?} with one of GUIDE_ACTIONS. */
export function validateGuideTurn(value) {
  if (!isRecord(value)) throw new Error('Reply with one JSON object.');
  if (Object.keys(value).some((key) => !['task', 'action', 'memory'].includes(key))) throw new Error('Reply with task, action and memory only: one action at a time.');
  const input = value.action;
  if (!isRecord(input) || !GUIDE_ACTIONS.includes(input.action)) throw new Error(GUIDE_REFUSED);
  const task = typeof value.task === 'string' && value.task.trim() ? value.task : undefined;
  if (input.action === 'bring') {
    if (Object.keys(input).some((key) => !['action', 'app'].includes(key))) throw new Error('bring takes app only.');
    text(input.app, 'app', 80, true);
    return { actions: [{ action: 'bring', app: input.app.trim() }], memory: value.memory, task };
  }
  if (input.action !== 'point') return { actions: [validateAction(input)], memory: value.memory, task };
  if (Object.keys(input).some((key) => !['action', 'id', 'say'].includes(key))) throw new Error('point takes an id and say only.');
  controlId(input.id, 'id');
  text(input.say, 'say', POINT_SAY_CHARS, true);
  return { actions: [{ action: 'point', id: input.id, say: input.say.replace(/\s+/g, ' ').trim() }], memory: value.memory, task };
}

/** The pill's caption for a task is at most this long. */
export const CAPTION_CHARS = 32;

/**
 * A task in a few words, for the pill while it runs: the model's caption
 * ("Texting Trisha hello") or, until there is one, what the user said —
 * tidied, and cut at a word when it's long.
 */
export function taskCaption(text, max = CAPTION_CHARS) {
  const tidied = String(text ?? '')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^["'“‘](.*)["'”’]$/, '$1')
    .replace(/^(?:(?:can|could|would|will) you |please )+/i, '')
    .replace(/[\s.!?…]+$/, '');
  const caption = tidied.charAt(0).toUpperCase() + tidied.slice(1);
  if (caption.length <= max) return caption;
  const cut = caption.slice(0, max - 1);
  const space = cut.lastIndexOf(' ');
  return `${(space >= max / 2 ? cut.slice(0, space) : cut).replace(/[\s,;:–—-]+$/, '')}…`;
}

export const quoted = (value) => `“${markBreaks(value).replace(/\s+/g, ' ').trim().slice(0, 50)}”`;

const SCROLL_ENDS = { up: 'the top', down: 'the bottom', left: 'the far left', right: 'the far right' };
const PLACE_WORDS = { left: 'on the left', right: 'on the right', top: 'in the top half', bottom: 'in the bottom half', 'top-left': 'in the top left corner', 'top-right': 'in the top right corner', 'bottom-left': 'in the bottom left corner', 'bottom-right': 'in the bottom right corner', full: 'full size', center: 'in the middle', fullscreen: 'full screen' };
const SCREEN_WORDS = { laptop: ' of the laptop screen', monitor: ' of the monitor', other: ' of the other screen', current: '' };

/**
 * A click on a spot in a picture (x and y, no id): what it's called. `under` is the name accessibility gave for what
 * is there (host.js locate), `what` the model's own words for it, which stand in only when nothing could be read.
 */
export const spotName = (action) => (action?.id === undefined ? String(action?.under || action?.what || '') : '');
/** The menu command a shortcut stands for (host.js prepare: `runs`), as one line of titles. */
const runsTitles = (action) => (Array.isArray(action?.runs) ? action.runs.join(' › ') : '');

/** The action in a few words, for the pill: the control's own name, never its number. */
export function describeAction(action, screen = null, platform = 'darwin') {
  const element = action.id === undefined ? null : elementById(screen, action.id);
  const named = (item) => (item?.label ? quoted(item.label) : item ? `the ${item.role}` : '');
  // A spot in a picture goes by the name read under it, else by what the model called it.
  const target = named(element) || (action.action === 'click' && spotName(action) ? quoted(spotName(action)) : '');
  switch (action.action) {
    case 'click':
      return `${action.count === 2 ? 'Double-click' : action.button === 'right' ? 'Right-click' : 'Click'} ${target || 'it'}`;
    case 'type':
      if (action.after !== undefined) return `Type ${quoted(action.text)} after ${quoted(action.after)}${target ? ` in ${target}` : ''}${action.enter ? ', then Enter' : ''}`;
      if (['slider', 'stepper'].includes(elementById(screen, action.id)?.role)) return `Set ${target} to ${String(action.text).trim()}`;
      return `${action.mode === 'append' ? 'Add' : 'Type'} ${quoted(action.text)}${target ? ` ${action.mode === 'append' ? 'to the end of' : 'in'} ${target}` : ''}${action.enter ? ', then Enter' : ''}`;
    case 'press':
      return `Press ${describePlan(parseShortcut(action.keys), platform)}${action.times > 1 ? ` ${action.times} times` : ''}`;
    case 'scroll':
      return action.to === 'end' ? `Scroll to ${SCROLL_ENDS[action.direction]}${target ? ` of ${target}` : ''}` : `Scroll ${action.direction}${target ? ` in ${target}` : ''}`;
    case 'scroll_to':
      return `Scroll to ${quoted(action.text)}`;
    case 'menu':
      return `Choose ${(action.resolved || menuPath(action.path)).join(' › ')}`;
    case 'menu_bar':
      return `Open ${quoted(action.name)} in the menu bar`;
    case 'drag':
      return `Drag ${named(elementById(screen, action.from)) || 'it'} onto ${named(elementById(screen, action.to)) || 'there'}`;
    case 'select': {
      const ids = Array.isArray(action.ids) ? action.ids : [];
      const names = ids.map((id) => named(elementById(screen, id))).filter(Boolean);
      if (ids.length === 1) return `Select ${names[0] || 'it'}`;
      return names.length === ids.length && ids.length <= 3 ? `Select ${names.slice(0, -1).join(', ')} and ${names.at(-1)}` : `Select ${ids.length} items`;
    }
    case 'desktop':
      return 'Look at the desktop';
    case 'arrange': {
      const count = Array.isArray(action.ids) ? action.ids.length : 0;
      return `Move ${count === 1 ? '1 desktop icon' : `${count} desktop icons`} ${arrangeWords(action.layout, action.where)}`;
    }
    case 'place':
      return `Put ${action.app || screen?.app?.name || 'the window'}${action.window ? ` ${quoted(action.window)}` : ''} ${PLACE_WORDS[action.where]}${action.where === 'fullscreen' ? '' : SCREEN_WORDS[action.screen || 'current']}`;
    case 'open_app':
      return `Open ${action.name}`;
    case 'open_url':
      return `Open ${new URL(action.url).hostname.replace(/^www\./, '')}`;
    case 'media':
      return { play: 'Play/pause', next: 'Next track', previous: 'Previous track', volume_up: 'Volume up', volume_down: 'Volume down', mute: 'Mute' }[action.key];
    case 'find':
      return `Look for ${quoted(action.query)}`;
    case 'wait':
      return 'Wait';
    case 'screenshot':
      return 'Look at the window';
    case 'enter_code':
      return 'Enter the code that came by text';
    case 'ask':
      return `Ask ${quoted(action.question)}`;
    case 'finish':
      return action.say;
    default:
      return action.action;
  }
}

/**
 * Buttons and menu items whose press sends, buys or deletes ("Move to Bin" and "Deleted Items" are deleting too), by
 * the names apps and shops give them. A shop's last button is seldom "Buy": it's "Place your order", "Complete
 * purchase", "Confirm booking", "Book now", "Reserve"; and what takes a thing away is as often "Remove", "Discard",
 * "Clear all" or "Unsubscribe" as "Delete". Until 2026-12-11 none of those was asked about.
 */
const SENSITIVE_PARTS = Object.freeze(
  [
    // Sending.
    String.raw`\b(?:send|post|publish|tweet|reply all|submit)\b`,
    // Buying.
    String.raw`\b(?:buy|purchase|pay|payment|check ?out|subscribe|donate|transfer|reserve|order (?:now|again)|book (?:now|it|this)|place (?:your |the |my |a )?(?:order|bid)|(?:complete|confirm) (?:your |the |my )?(?:order|purchase|booking|payment|reservation))\b`,
    // A button that says only that.
    String.raw`^\s*(?:order|book|rent)\s*$`,
    // Deleting, and what can't be taken back.
    String.raw`\b(?:delete|remove|discard|trash|erase|uninstall|unsubscribe|deactivate|don[’']?t save|empty bin|move to bin|recycle bin|deleted items|move to deleted|clear (?:all|history|data|browsing data|cache|cookies|chat|conversation)|cancel (?:my |your |the )?(?:subscription|membership|order|booking|reservation|plan)|close (?:my |your )?account|sign out|log out)\b`
  ]
);
export const SENSITIVE_LABEL = new RegExp(SENSITIVE_PARTS.join('|'), 'i');
/** A button that sends or buys (not one that deletes): what Enter in a form's field may press. */
const SENDS_OR_BUYS = new RegExp(SENSITIVE_PARTS.slice(0, 3).join('|'), 'i');
/** Fields where Delete and Backspace take out characters, not things. */
const TEXT_ROLES = new Set(['textfield', 'searchfield', 'textarea', 'combobox']);
/** A yes that means whatever the dialog asking it is about. */
const GENERIC_YES = /^\s*(?:ok|okay|yes|continue|confirm|allow|accept|agree|done|proceed)\s*$/i;
/** Where a drop deletes: the Trash, the Recycle Bin, an app's "Recently Deleted". */
const DELETE_DROP = /\b(?:trash|bin|recycle|delete|deleted)\b/i;
/** Apps where Enter usually sends what was typed. */
const SENDING_APPS = /^(?:messages|mail|slack|discord|whatsapp|telegram|signal|microsoft teams|teams|outlook|microsoft outlook|messenger|skype|zoom|facetime)$/i;
const MESSAGE_FIELD = /\b(?:message|reply|comment|chat|post|tweet|compose)\b/i;
/** Where any change is a change to the computer's own settings: Windows' Settings app is SystemSettings, its Quick Settings ShellExperienceHost (ShellHost from 24H2). */
const SETTINGS_APPS = /^(?:system settings|system preferences|control cent(?:er|re)|settings|systemsettings|control panel|shellexperiencehost|shellhost)$/i;
/** Windows' own tools for settings: Control Panel opens in Explorer (or control.exe), its applets in rundll32, its consoles in mmc. */
const SETTINGS_TOOLS = /^(?:rundll32|mmc)$/i;
const CONTROL_PANEL = /^(?:explorer|control)$/i;

/**
 * Keys that lock the screen, log out, force quit or restart: never pressed by a task, whatever it's for (the user,
 * 2026-12-17; after Freefall, where ⌃⌘Q sent to one app locked a Mac). A locked Mac stops every task after it until
 * the user is back. The user's own "lock my screen" is a command of its own (os-actions.js LOCK_SCREEN) and still
 * works. Modifiers sorted; on Windows, cmd is the Windows key.
 */
const SESSION_CHORDS = new Set([
  'cmd+ctrl+q', // Lock Screen
  'cmd+shift+q', // Log Out
  'alt+cmd+shift+q', // Log Out at once
  'alt+cmd+escape', // Force Quit
  'alt+cmd+shift+escape', // Force Quit the app in front
  ...['power', 'eject'].flatMap((key) => [`cmd+ctrl+${key}`, `alt+cmd+ctrl+${key}`, `ctrl+${key}`, `ctrl+shift+${key}`, `alt+cmd+${key}`]),
  'win+l', // Windows: lock
  'alt+ctrl+delete', // Windows: the lock, sign-out and Task Manager screen
  'ctrl+shift+escape' // Windows: Task Manager
]);
/** The Apple menu's own ways to the same: a menu path whose first title is the Apple menu. */
const SESSION_ITEMS = /^\s*(?:lock screen|log ?out\b.*|restart\b.*|shut ?down\b.*|sleep|force quit\b.*)$/i;
export const SESSION_REFUSED = 'Jester never presses the keys or menu items that lock the screen, log out, force quit, restart or shut down. If the user wants their screen locked, finish and tell them to say “lock my screen”.';

/** Whether a shortcut is one of those. */
export function sessionChord(plan, platform = 'darwin') {
  if (!plan) return false;
  const modifiers = plan.modifiers.filter((name) => name !== 'fn').map((name) => (platform !== 'darwin' && name === 'cmd' ? 'win' : name));
  return SESSION_CHORDS.has([...[...new Set(modifiers)].sort(), plan.key].join('+'));
}

/** Terminal apps: Enter there runs what's at the prompt. */
const TERMINAL_APPS = /^(?:terminal|iterm2?|warp|ghostty|alacritty|kitty|wezterm(?:-gui)?|hyper|tabby|rio|xterm|windows ?terminal|windowsterminal|powershell|pwsh|cmd|conhost|openconsole)$/i;
/** Code editors: their editor is writing, but a terminal (and a chat) can be docked in them. */
const CODE_EDITORS = /^(?:code|code - insiders|visual studio code|cursor|vscodium|windsurf|zed|xcode|sublime text|bbedit|nova|intellij idea|pycharm|webstorm|android studio|rider|goland|clion|phpstorm|rubymine|fleet)$/i;
/** Apps for writing, where Enter is a new line and never sends anything (the user, 2026-12-17). */
const WRITING_APPS = /^(?:notes|textedit|pages|microsoft word|word|winword|obsidian|bear|ulysses|scrivener|typora|ia writer|notepad|wordpad|libreoffice|libreoffice writer|onenote|microsoft onenote)$/i;
const BROWSERS = /^(?:safari|google chrome|chrome|chromium|arc|firefox|microsoft edge|msedge|brave browser|brave|opera|vivaldi|orion|dia|zen)$/i;
/** Whether an app (by its name) is a web browser. */
export const browserApp = (name) => BROWSERS.test(String(name || '').trim());
/**
 * A document editor in a browser tab, by how its window's title ends: "Trip plan - Google Docs", "Essay.docx - Word",
 * with the browser's own name (and a profile's) after it on Windows. Only at the end: a mail titled "Re: Thesis - Word
 * count" is mail.
 */
const BROWSER_NAMES = String.raw`(?:google chrome|chromium|microsoft\s*edge|brave|mozilla firefox|firefox|opera|vivaldi|arc|safari)`;
const BROWSER_EDITOR = new RegExp(String.raw`[-–—]\s*(?:google (?:docs|sheets|slides)|microsoft word(?: online)?|word)(?:\s*[-–—]\s*(?:[^-–—]+\s*[-–—]\s*)?${BROWSER_NAMES}(?:\s*[-–—]\s*[^-–—]+)?)?\s*$`, 'i');
/** A part of a code editor that isn't its editor. */
const NOT_THE_EDITOR = /\b(?:terminal|chat|message|comment|reply)\b/i;
/**
 * Whether what's typed in this field is a message, there until it's sent: a chat's or a mail's box, or any field called
 * a message. Not a search box in one.
 */
export const writesMessage = (screen, field) => !!field && !notTheMessage(field) && (SENDING_APPS.test(screen?.app?.name || '') || messageField(field));
/** A box things are looked for in, by its kind or any name it goes by. */
export const searchBox = (field) => field?.role === 'searchfield' || [field?.label, field?.placeholder, field?.beside].some((name) => says(SEARCH_BOX, name));
/** Who a message is to, what it's about, a file's name: beside a message, and never the message. */
const ADDRESSING = /^\s*(?:(?:to|cc|bcc|cc ?[/&] ?bcc|from|reply[- ]to|subject|add (?:a )?subject)\s*:?|recipients?\b.*|(?:to|cc|bcc) recipients?|add (?:people|recipients?|members?)\b.*|(?:type|enter) (?:a |the )?(?:names?|e-?mail|phone|recipients?)\b.*|names?|file ?name|save as)\s*:?\s*$/i;
/** A field in a mail or chat window that holds something else than the message: Return there sends nothing. */
export const notTheMessage = (field) => field?.role === 'searchfield' || field?.role === 'password' || [field?.label, field?.placeholder, field?.beside].some((name) => says(SEARCH_BOX, name) || says(ADDRESSING, name));
/** Buttons that post what's written, when something is: with nothing written yet, "Reply" only opens the box for it. */
const POSTS_IT = /^\s*(?:reply|comment|respond|add (?:a )?(?:reply|comment))\s*$/i;
/** Whether a message is written on this screen, in a box of its own: not the hint some boxes give as their text. */
const messageHeld = (screen) => (screen?.elements || []).some((item) => ENTRY_ROLES.has(item.role) && writesMessage(screen, item) && typeof item.value === 'string' && !!item.value.trim() && ![item.placeholder, item.label].some((hint) => plain(hint) === plain(item.value)));
/** Mail, where a line break in what's typed is one: in a chat it's Return, and sends. */
export const mailApp = (name) => /^(?:mail|outlook|microsoft outlook)$/i.test(String(name || ''));
const fieldWords = (field) => `${field?.label || ''} ${field?.placeholder || ''} ${field?.beside || ''} ${field?.in || ''} ${field?.description || ''}`;
/** Whether a field is one a message is written in, by any name it goes by. */
export const messageField = (field) => says(MESSAGE_FIELD, `${field?.label || ''} ${field?.placeholder || ''} ${field?.beside || ''}`);

/** Whether keys and text go to a terminal: a terminal app, or a code editor's terminal panel. */
export function inTerminal(screen, field) {
  const app = screen?.app?.name || '';
  if (TERMINAL_APPS.test(app)) return true;
  return CODE_EDITORS.test(app) && says(/\bterminal\b/i, fieldWords(field));
}

/** Whether Enter is a new line in what's being written: a writing app, a code editor's editor, a document in a browser. */
function writingPlace(screen, field) {
  const app = screen?.app?.name || '';
  if (WRITING_APPS.test(app)) return true;
  if (CODE_EDITORS.test(app)) return !says(NOT_THE_EDITOR, fieldWords(field));
  // A document's comment or reply box posts with ⌘Enter, and tells whoever it @-mentions.
  return BROWSERS.test(app) && BROWSER_EDITOR.test(String(screen?.window?.title || '').replace(/\p{Cf}/gu, '')) && !says(NOT_THE_EDITOR, fieldWords(field));
}

/** Fields that take a line of text a form may be sent with. */
const ENTRY_ROLES = new Set(['textfield', 'textarea', 'combobox']);
/**
 * A search box, or a browser's address bar ("Smart Search Field", "Address and search bar", "Search or enter address").
 * Not "Street address", "Email address" or "Website": until 2026-12-24 those were address bars too, and Enter in one
 * beside a "Place your order" button went unasked.
 */
const SEARCH_BOX = /\b(?:search|find|filter)\b|^\s*address (?:field|bar)\b/i;
/**
 * The button Enter in a field may press: one that sends or buys, there to be pressed in the same window (a shop's
 * "Place your order" beside its promo code field, a chat's Send beside an "Aa" box). Not from a search or an address
 * bar, whose Enter only looks something up.
 */
function enterMayPress(screen, field) {
  // By the name the app gives it: the words beside a field can't let its Enter go unasked.
  if (!ENTRY_ROLES.has(field?.role) || says(SEARCH_BOX, ownName(field)) || says(SEARCH_BOX, field.placeholder)) return null;
  return (screen?.elements || []).find((item) => item.role === 'button' && !item.disabled && says(SENDS_OR_BUYS, item.label)) || null;
}
export const ENTER_PRESSES = 'Enter may press a button that sends or buys';
export const SHELL_REASON = 'it runs a risky command';

/** A shell line with what hides a command's name taken out: `\r\m`, `r''m`, `$IFS` for a space. */
const shellWord = (word) => word.replace(/['"\\]/g, '');
const SHELL_PARTS = /(\|\||&&|\||;|&|\n|\$\(|<\(|`|\(|\))/;
const DOWNLOADERS = /^(?:curl|wget|fetch|aria2c|xh|iwr|irm|invoke-webrequest|invoke-restmethod|start-bitstransfer)$/;
const SHELLS = /^(?:sh|bash|zsh|dash|ksh|fish|csh|tcsh|ash|source|\.|python[0-9.]*|perl|ruby|node|deno|bun|php|osascript|pwsh|powershell|iex|invoke-expression|eval|cmd)$/;
/** Words a command is run through, which leave it the command: `nohup rm …`, `env X=1 rm …`, `xargs rm`. */
const WRAPPERS = new Set(['nohup', 'time', 'command', 'builtin', 'exec', 'env', 'nice', 'caffeinate', 'xargs', 'stdbuf', 'timeout', 'then', 'do', 'else', '!', '{']);
const ADMIN = new Set(['sudo', 'doas', 'run0', 'pkexec', 'su']);
/** sudo's options that take a value: `sudo -u bob rm`. */
const ADMIN_VALUES = new Set(['-u', '-g', '-h', '-p', '-C', '-U', '-r', '-t', '-D']);

/** A shell line's commands: each one's program (its name, no path), its words after it, what came before it, and whether it runs as the administrator. */
function shellCommands(line) {
  const text = String(line ?? '').normalize('NFKC').replace(/\p{Cf}/gu, '').replace(/\$\{?IFS\}?/g, ' ');
  const parts = text.split(SHELL_PARTS);
  const commands = [];
  for (let at = 0; at < parts.length; at += 2) {
    const words = parts[at].trim().split(/\s+/).map(shellWord).filter(Boolean);
    let admin = false;
    let start = 0;
    while (start < words.length) {
      const word = words[start].toLowerCase();
      if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(words[start]) || WRAPPERS.has(word) || (start > 0 && /^-/.test(word)) || (start > 0 && /^\d+[smhd]?$/.test(word))) {
        start += 1;
        continue;
      }
      if (ADMIN.has(word)) {
        admin = true;
        start += 1;
        while (start < words.length && words[start].startsWith('-')) start += ADMIN_VALUES.has(words[start]) ? 2 : 1;
        continue;
      }
      break;
    }
    if (start >= words.length) {
      // `sudo -i`, `sudo -s`, `sudo su -`: nothing after it, an administrator's shell, which runs what it's given (`| sudo -s`).
      if (admin) commands.push({ program: 'sh', path: 'sh', args: [], before: parts[at - 1] || '', admin });
      continue;
    }
    commands.push({ program: words[start].toLowerCase().split(/[\\/]/).pop(), path: words[start], args: words.slice(start + 1), before: parts[at - 1] || '', admin });
  }
  return commands;
}

const hostIn = (args) => {
  for (const arg of args) {
    if (arg.startsWith('-')) continue;
    const match = /^(?:https?:\/\/)?([a-z0-9-]+(?:\.[a-z0-9-]+)+)(?::\d+)?(?:[/?#]|$)/i.exec(arg);
    if (match && /[a-z]/i.test(match[1].split('.').pop())) return match[1].replace(/^www\./i, '').toLowerCase();
  }
  return '';
};
const flags = (args) => args.filter((arg) => /^-/.test(arg));
const targets = (args) => args.filter((arg) => !/^-/.test(arg));
/** A shell's options that give it its code on the line: `-c 'ls'`, `python3 -m json.tool`, `node -e '…'`. */
const INLINE_CODE = /^(?:-c|-m|-e|--command|-command|--eval|-r|--run)$/i;
/** What reads stdin as its code: one with no script named, or `-`, `/dev/stdin`, or a shell's `-s` (`bash -s stable`). */
const STDIN = new Set(['-', '/dev/stdin', '/dev/fd/0']);
function readsCode(command) {
  if (['eval', 'iex', 'invoke-expression', 'source', '.'].includes(command.program)) return true;
  if (command.args.some((arg) => INLINE_CODE.test(arg))) return false;
  const script = targets(command.args)[0];
  return script === undefined || STDIN.has(script) || (/^(?:sh|bash|zsh|dash|ksh|ash)$/.test(command.program) && flags(command.args).some((flag) => /^-[a-z]*s[a-z]*$/.test(flag)));
}
/** What a delete is of, as a person would say it. */
function deleted(paths, computer) {
  if (paths.some((path) => /^\/\*?$/.test(path))) return `everything on your ${computer}`;
  if (paths.some((path) => /^(?:~|\$home|%userprofile%)[/\\]?\*?$/i.test(path))) return 'your whole home folder';
  if (!paths.length) return 'files';
  const named = paths.slice(0, 2).map((path) => quoted(path)).join(' and ');
  return paths.length > 2 ? `${named} and more` : named;
}

/**
 * What a shell command would do, in plain words for the question, when it's one the user is asked about first (the
 * user, 2026-12-17): downloading and running a script, anything piped into a shell, sudo, deleting (rm, find -delete),
 * wiping a disk (dd, mkfs, diskutil erase), changing every file's permissions, force-quitting programs (killall),
 * force-pushing, shutting down or restarting, turning off a security protection. Null for ordinary commands, which
 * just run. Words are read with what disguises them taken out (`\rm`, `r''m`, `$IFS`); only ever more careful.
 */
export function shellRisk(line, platform = 'darwin') {
  const mac = platform === 'darwin';
  const computer = mac ? 'Mac' : 'computer';
  const text = String(line ?? '');
  if (!text.trim()) return null;
  if (/:\s*\(\s*\)\s*\{/.test(text)) return `This would start copies of itself over and over until your ${computer} freezes.`;
  const commands = shellCommands(text);
  const admin = commands.some((command) => command.admin);
  const asAdmin = (said) => (admin ? `${said} It would run as the administrator (sudo), so nothing would stop it.` : said);
  const download = commands.find((command) => DOWNLOADERS.test(command.program));
  const runsCode = (command) => SHELLS.test(command.program) || command.path.startsWith('./') || /^\/(?:tmp|private\/tmp|var\/tmp)\//.test(command.path) || command.program === 'installer' || (command.program === 'open' && command.args.some((arg) => /\.(?:pkg|mpkg|dmg|app)$/i.test(arg)));
  // Piped into a shell (`| sh`, `| sudo bash`, `| python3 -`, `| bash -s stable`, `| sh /dev/stdin`), or a download run
  // through one (`bash -c "$(curl …)"`, `sh <(curl …)`, curl -o then sh).
  const piped = commands.find((command) => command.before === '|' && SHELLS.test(command.program) && readsCode(command));
  // A download piped into a shell is run by it whatever's after the shell's name, but for code given on the line itself (`| python3 -m json.tool`).
  const pipedDownload = download && commands.slice(commands.indexOf(download) + 1).some((command) => command.before === '|' && SHELLS.test(command.program) && !command.args.some((arg) => INLINE_CODE.test(arg)));
  const substituted = download && ['$(', '<(', '`'].includes(download.before) && commands.some((command) => command !== download && SHELLS.test(command.program));
  const afterDownload = download && commands.slice(commands.indexOf(download) + 1).some((command) => command.before !== '|' && runsCode(command));
  if (download && (piped || pipedDownload || substituted || afterDownload)) {
    const host = hostIn(download.args);
    return asAdmin(`This would download a script from ${host || 'the internet'} and run it on your ${computer} with your permissions.`);
  }
  if (piped) return asAdmin(`This would run whatever “${commands[0]?.path || 'the first part'}” puts out as commands on your ${computer}.`);
  for (const { program, args } of commands) {
    const said = (() => {
      if (program === 'dd' || /^(?:mkfs|newfs)/.test(program) || (program === 'diskutil' && /^(?:erase|zero|random|secureerase|partitiondisk|reformat|apfs)/i.test(args[0] || '')) || (program === 'format' && args.some((arg) => /^[a-z]:$/i.test(arg)))) {
        return 'This would wipe a disk, and everything on it would be gone for good.';
      }
      if (['rm', 'unlink', 'shred', 'srm', 'del', 'erase', 'rd', 'remove-item', 'ri'].includes(program) && !(program === 'rd' && !args.some((arg) => /^\/s$/i.test(arg)))) {
        const recursive = flags(args).some((flag) => /^-[a-z]*r/i.test(flag) || /^--recursive$/i.test(flag) || /^\/s$/i.test(flag) || /^-recurse$/i.test(flag));
        return `This would permanently delete ${deleted(targets(args), computer)}${recursive ? ' and everything inside' : ''}. It doesn’t go to the ${mac ? 'Trash' : 'Recycle Bin'}, so it can’t be brought back.`;
      }
      if (program === 'find' && args.some((arg) => arg === '-delete' || ((arg === '-exec' || arg === '-execdir') && /^rm$/i.test(args[args.indexOf(arg) + 1] || '')))) {
        return `This would permanently delete every file it finds. They don’t go to the ${mac ? 'Trash' : 'Recycle Bin'}, so they can’t be brought back.`;
      }
      if (program === 'mv' && args.at(-1) === '/dev/null') return `This would permanently delete ${deleted(targets(args).slice(0, -1), computer)}.`;
      if (program === 'git' && args.includes('clean') && flags(args).some((flag) => /^-[a-z]*f/i.test(flag) || flag === '--force')) return 'This would permanently delete every file Git isn’t keeping track of in this project.';
      if (['chmod', 'chown', 'chgrp'].includes(program) && flags(args).some((flag) => /^-[a-z]*R/.test(flag) || flag === '--recursive')) {
        const where = targets(args).slice(1).find((path) => /^(?:\/\*?|\/[^/\s]+\/?|~\/?|\$home\/?)$/i.test(path));
        if (where) return `This would change who can open or change every file in ${/^\/\*?$/.test(where) ? `your whole ${computer}` : /^(?:~|\$home)/i.test(where) ? 'your home folder' : quoted(where)}, which can stop apps or your ${computer} from working.`;
      }
      if (['killall', 'pkill', 'taskkill', 'stop-process'].includes(program) || (program === 'kill' && args.includes('-1'))) {
        const name = targets(args).find((arg) => !/^-?\d+$/.test(arg));
        return name && program !== 'kill' ? `This would force every program called ${quoted(name)} to quit at once, and anything unsaved in it would be lost.` : 'This would force programs to quit at once, and anything unsaved in them would be lost.';
      }
      if (program === 'git' && args.includes('push') && args.some((arg) => /^(?:-f|--force(?:-with-lease)?(?:=.*)?|--mirror|-[a-z]*f[a-z]*)$/i.test(arg) || /^\+/.test(arg))) {
        return 'This would replace what’s on the shared Git server with your copy (a force push), which can throw away other people’s work there.';
      }
      if (['shutdown', 'reboot', 'halt', 'poweroff', 'restart-computer', 'stop-computer'].includes(program) || (program === 'systemctl' && /^(?:poweroff|reboot|halt)$/.test(args[0] || '')) || (program === 'launchctl' && args[0] === 'reboot') || (program === 'osascript' && /\b(?:restart|shut ?down|log ?out)\b/i.test(args.join(' ')))) {
        return `This would shut down or restart your ${computer}, closing everything that’s open.`;
      }
      if ((program === 'csrutil' && /^(?:disable|clear)$/i.test(args[0] || '')) || (program === 'spctl' && args.some((arg) => /^--(?:master|global)-disable$/.test(arg)))) {
        return `This would turn off one of ${mac ? 'macOS' : 'Windows'}’s security protections.`;
      }
      return '';
    })();
    if (said) return asAdmin(said);
  }
  if (/(?:^|[^<>])>\s*\/dev\/(?:r?disk|sd[a-z]|nvme|hd[a-z])/.test(text)) return 'This would wipe a disk, and everything on it would be gone for good.';
  if (admin) return `This would run ${quoted(text.trim())} as the administrator (sudo), so it could change anything on your ${computer}.`;
  return null;
}

/** Where a terminal's typed line is kept: its app and window. */
const shellPlace = (screen) => `${screen?.app?.pid ?? screen?.app?.name ?? ''}|${screen?.window?.id ?? plain(screen?.window?.title)}`;
/** The text typed at a terminal's prompt since its last Enter, as a task has typed it: '' for none, null when it can't be known (a paste, a command from history). */
export const shellLine = (lines, screen) => (lines?.has(shellPlace(screen)) ? lines.get(shellPlace(screen)) : '');

/**
 * Keys that run what's at a shell's prompt, as Enter does: Ctrl+M and Ctrl+J are Enter there, and Ctrl+O (bash) runs
 * the line and brings back the next one from history.
 */
export function runsLine(plan) {
  return !!plan && (plan.key === 'enter' || (plan.modifiers.length === 1 && plan.modifiers[0] === 'ctrl' && ['m', 'j', 'o'].includes(plan.key)));
}
/** Other control characters in typed text (a Tab's completion, Escape and the key after it, Ctrl+A): what's at the prompt after them can't be known. */
const UNKNOWN_KEYS = /[\x00-\x09\x0b\x0c\x0e\x10-\x1f\x7f]/;

/**
 * Text typed at a shell's prompt, after `line`: each line it runs (ended by a line break, or Ctrl+O's character), and
 * what it leaves at the prompt; null where that can't be known. Text "replacing" what's there only goes after it: ⌘A
 * in a terminal selects its window's text, not the line, so a mode doesn't change what's run.
 */
function typedLines(text, line) {
  const parts = String(text).split(/(\r\n|[\r\n\x0f])/);
  const runs = [];
  let at = line;
  for (let index = 0; index < parts.length; index += 2) {
    at = at === null || UNKNOWN_KEYS.test(parts[index]) ? null : `${at}${parts[index]}`;
    if (index + 1 >= parts.length) break;
    runs.push(at);
    at = parts[index + 1] === '\x0f' ? null : '';
  }
  return { runs, left: at };
}

/**
 * What a step done in a terminal left at its prompt (shellLine), kept in `lines` (a Map): a command typed in pieces is
 * still checked whole when Enter comes (after Freefall's line tracking). Only what's sure to add to the end of the
 * line or empty it is followed; any other key (an arrow, Home, Ctrl+A, Option-B, Tab, a paste, history) may move the
 * cursor or change the line, and leaves it unknown, so the next Enter is asked about. Not a terminal, and nothing is kept.
 */
export function shellTyped(lines, action, screen) {
  const element = action.id === undefined ? null : elementById(screen, action.id);
  const field = element || (screen?.elements || []).find((item) => item.focused) || null;
  if (!lines || !inTerminal(screen, field)) return;
  const place = shellPlace(screen);
  const line = shellLine(lines, screen);
  const plan = action.action === 'press' ? parseShortcut(action.keys) : null;
  const times = action.times || 1;
  let next = line;
  if (action.action === 'type') next = action.enter ? '' : typedLines(action.text, line).left;
  else if (action.action === 'menu') next = null;
  else if (plan) {
    const only = (name) => plan.modifiers.length === 1 && plan.modifiers[0] === name;
    const none = !plan.modifiers.length;
    if (only('ctrl') && plan.key === 'o') next = null;
    else if (runsLine(plan) || (only('ctrl') && plan.key === 'c')) next = '';
    // Ctrl+U empties what's before the cursor: all of it, with the cursor known to be at the end.
    else if (only('ctrl') && plan.key === 'u') next = line === null ? null : '';
    else if (line === null) next = null;
    else if (none && plan.key === 'backspace') next = line.slice(0, Math.max(0, line.length - times));
    else if (none && /^[a-z0-9]$/.test(plan.key)) next = `${line}${plan.key.repeat(times)}`;
    else if (only('shift') && /^[a-z]$/.test(plan.key)) next = `${line}${plan.key.toUpperCase().repeat(times)}`;
    else if (none && plan.key === 'space') next = `${line}${' '.repeat(times)}`;
    else next = null;
  }
  lines.set(place, next);
}

/** The commands a step would run at a terminal's prompt: each line it ends with Enter (or a key that's Enter there). */
function shellRuns(action, plan, line) {
  if (runsLine(plan)) return [line];
  if (action.action !== 'type') return [];
  const { runs, left } = typedLines(action.text, line);
  return action.enter ? [...runs, left] : runs;
}

/**
 * Whether the screen is the computer's settings, on either system. A Control
 * Panel page in Explorer is titled by its own name ("Power Options"); its
 * address bar still says Control Panel. A Store app frame not resolved to its
 * app keeps the frame's name, and the window's title says Settings.
 */
function settingsScreen(screen) {
  const app = screen?.app?.name || '';
  if (SETTINGS_APPS.test(app) || SETTINGS_TOOLS.test(app)) return true;
  if (/^applicationframehost$/i.test(app)) return /^settings\b/i.test(screen?.window?.title || '');
  if (!CONTROL_PANEL.test(app)) return false;
  const says = [screen?.window?.title, ...(screen?.elements || []).map((item) => `${item.label || ''} ${typeof item.value === 'string' ? item.value : ''}`)];
  return says.some((text) => /\bcontrol panel\b/i.test(text || ''));
}
/**
 * Getting around the settings, which changes none of them: a section's row in the sidebar or the words beside it (as
 * macOS's System Settings reads: an unnamed row, then a line of text), a tab, a link, a disclosure, a scroll, words
 * typed in the search field, the Back button. Asked before each, he couldn't answer "which Wi-Fi am I on?" without a
 * yes to 'Click "Wi-Fi"?' (2026-11-14). What changes a setting is none of these: a switch, a checkbox, a popup, a
 * slider, any other button, a field.
 */
const WAYFINDING_ROLES = new Set(['row', 'cell', 'text', 'heading', 'link', 'tab', 'disclosure']);
const WAYFINDING_BUTTONS = /^(?:back|forward|show all|go back)$/i;
/** What leaves the settings window alone altogether: with it in front, "open Calculator" asked first too (2026-11-14). */
const ELSEWHERE = new Set(['open_app', 'open_url', 'media', 'place', 'menu_bar']);
function findsItsWay(action, element, focused, screen = null) {
  if (action.action === 'scroll' || ELSEWHERE.has(action.action)) return true;
  // What a menu-bar icon opens (Wi-Fi's list, Control Center) has no sidebar to get around by: a row there is a
  // network to join or a device to connect, and pressing it is the change.
  if (screen?.panel) return false;
  if (action.action === 'click') {
    if (!element || action.button === 'right' || (action.count ?? 1) > 1) return false;
    return WAYFINDING_ROLES.has(element.role) || (element.role === 'button' && WAYFINDING_BUTTONS.test(String(ownName(element) || '').trim()));
  }
  // Searching the settings: Enter there only searches.
  if (action.action === 'type') return (element || focused)?.role === 'searchfield';
  return false;
}

/** Sites a step may open without the user having named them. */
const KNOWN_SITES = ['google.com', 'youtube.com', 'spotify.com', 'wikipedia.org', 'github.com', 'netflix.com', 'apple.com', 'microsoft.com', 'bing.com', 'duckduckgo.com'];

function knownSite(url, goal) {
  const host = new URL(url).hostname.replace(/^www\./, '');
  if (KNOWN_SITES.some((site) => host === site || host.endsWith(`.${site}`))) return true;
  // A site the user named, as it's spoken: "open the verge" → theverge.com, "the New York Times" → nytimes.com.
  // By its first letters alone that's a guess, so then only with nothing carried in the address (openKeep).
  const named = namesSite(registeredName(host), goal);
  return ['spoken', 'loose'].includes(named) ? !!openKeep(url) : !!named || saysHost(host, goal);
}

/**
 * What a plain "OK" agrees to: the window's title and the text just before
 * the button in reading order, where a dialog puts its question — not the
 * whole window, whose content may mention sending anywhere.
 */
function dialogWords(screen, element) {
  return [screen?.window?.title || '', textBefore(screen, element)].join(' ');
}

/** The text and headings just before a control in reading order, where a dialog puts its question. */
function textBefore(screen, element) {
  const elements = screen?.elements || [];
  const at = elements.indexOf(element);
  return elements
    .slice(Math.max(0, at - 8), Math.max(0, at))
    .filter((item) => item.role === 'text' || item.role === 'heading')
    .map((item) => item.label || '')
    .join(' ');
}

/**
 * What a dialog's own words may say its yes does, besides sending, buying or deleting: a file replaced or written
 * over, or what can't be taken back.
 */
const DIALOG_SAYS = new RegExp(`${SENSITIVE_LABEL.source}|\\b(?:replace|overwrite|erase|permanently|can[’']?t be undone|cannot be undone)\\b`, 'i');
/** A dialog's button that says yes to whatever it asks: "OK", "Replace", "Continue". */
const DIALOG_YES = /^\s*(?:ok|okay|yes|continue|confirm|allow|accept|agree|done|proceed|replace|replace all|overwrite|erase)\s*$/i;
/** The way out a dialog offers beside its yes. */
const DIALOG_NO = /^\s*(?:cancel|no|not now|keep(?: both)?|don[’']?t \w+|close|stop|skip|go back)\s*$/i;
/** How far either side of a button, in reading order, its dialog's way out is looked for. */
const DIALOG_REACH = 3;

/**
 * A dialog's own words, for a button in one ('' when it isn't known to be): the driver's `dialog` when it gives one
 * (the title and text of the sheet or dialog it sits in), else, for a button with a way out beside it (Cancel, No,
 * Keep Both) as every dialog has, the text just before it. Not the window's title, nor the rest of a big window:
 * until 2026-12-17 only a window of 15 controls or fewer was taken for a dialog, so Enter on "Delete 3 items? This
 * can't be undone" over a full Finder or Mail window was never asked about (after Freefall's dialog text).
 */
export function dialogOf(screen, control) {
  if (!control) return '';
  if (typeof control.dialog === 'string' && control.dialog.trim()) return control.dialog.slice(0, 200);
  if (control.role !== 'button') return '';
  const elements = screen?.elements || [];
  const at = elements.indexOf(control);
  if (at < 0) return '';
  const near = elements.slice(Math.max(0, at - DIALOG_REACH), at + DIALOG_REACH + 1).filter((item) => item !== control && item.role === 'button' && String(item.in ?? '') === String(control.in ?? ''));
  return near.some((item) => DIALOG_NO.test(item.label || '')) ? textBefore(screen, control) : '';
}

/**
 * Whether what's on screen now asks before it sends ("This message has no subject. Send it anyway?"): a button that
 * sends, in a dialog, that wasn't there before Send was pressed.
 */
export function asksToSend(screen, before = null) {
  const was = new Set((before?.elements || []).filter((item) => item.role === 'button').map((item) => plain(item.label)));
  return (screen?.elements || []).some((item) => item.role === 'button' && /^\s*(?:send|post|reply|publish)\b/i.test(item.label || '') && !was.has(plain(item.label)) && !!dialogOf(screen, item));
}

/** A button that does what its dialog asks, when the dialog's own words say that sends, buys, deletes or replaces. */
const dialogSays = (screen, control) => (says(DIALOG_YES, control?.label) || says(SENSITIVE_LABEL, control?.label)) && says(DIALOG_SAYS, dialogOf(screen, control));

/**
 * How careful to be: 'read' and 'browse' go ahead, 'sensitive' asks first,
 * 'blocked' never happens. `reason` says why, for the model or the pill.
 * @param {object} action  validated
 * @param {object} context
 * @param {object} context.screen  the snapshot the action was chosen from
 * @param {string} [context.goal]
 * @param {string} [context.meant]  what the goal was taken to mean, for whether it's a game that's to be played
 * @param {string} [context.platform]  process.platform: which keys lock the screen (SESSION_CHORDS)
 * @param {string|null} [context.shell]  in a terminal, what the task has typed at its prompt since its last Enter
 *   (shellLine): '' for nothing, null when it can't be known
 */
export function classify(action, context = {}) {
  const verdict = judged(action, context);
  return verdict.category === 'sensitive' && gamePlayed(action, context, verdict) ? { category: 'browse' } : verdict;
}

/** The part of a browser's own window an address goes in, which is no box of the page's. */
const ADDRESS_BAR = /^\s*(?:smart search field|address and search bar|search or enter (?:address|website(?: name)?)|address (?:field|bar)|search with .*|location)\b/i;
const namesOf = (item) => [item.label, item.placeholder, item.beside].filter(Boolean);
/** Any box on the screen for what's theirs, or for writing to someone: an address, a chat beside the board. */
const personalOn = (screen) => (screen?.elements || []).some((item) => item.role === 'password' || (TEXT_ROLES.has(item.role) && item.role !== 'searchfield' && !namesOf(item).some((name) => ADDRESS_BAR.test(name)) && (item.role === 'textarea' || /@/.test(String(item.value ?? '')) || personalBox(namesOf(item), true))));
/** The words of what's in the window, without the browser's own tabs (another one may be anyone's checkout). */
const wordsOn = (screen) => (screen?.elements || []).filter((item) => item.role !== 'tab').map((item) => item.label || '').join(' · ');
/** Whether a price stands just beside a control, or anything on the screen is about paying. */
function pricedNear(screen, control) {
  const elements = screen?.elements || [];
  const at = elements.indexOf(control);
  return PRICED.test(elements.slice(Math.max(0, at - 6), at + 7).map((item) => item.label || '').join(' ')) || PAYING.test(wordsOn(screen));
}
/** Apps where nothing's played, whatever a window or a folder in them is called. */
const NO_GAMES = /^(?:finder|file explorer|windows explorer|explorer|notes|photos|preview|reminders|calendar)$/i;
/**
 * What a yes to this step may be kept as for good (common/allowed.js), or null when it's to be asked every time: a site
 * opened, or a switch turned one way in the settings, by its page. Not a Submit: a window tells too little of what goes
 * with it (the review, 2026-12-25: a yes to one bank transfer's would have been one to the next, whatever it was for).
 * @param {{category:string, reason?:string, presses?:string}} verdict  classify's
 */
export function keepFor(action, { screen = null, goal = '', meant = '' }, verdict) {
  if (verdict?.category !== 'sensitive' || wantsAsking(goal, meant)) return null;
  if (action.action === 'open_url') return verdict.reason === 'it opens a site you didn’t name' ? openKeep(action.url) : null;
  if (!settingsScreen(screen) || action.action !== 'click' || action.button === 'right') return null;
  const app = screen?.app?.name || '';
  const title = String(screen?.window?.title || '').trim();
  const element = action.id === undefined ? null : elementById(screen, action.id);
  if (!title || !element?.label || !['switch', 'checkbox', 'radio'].includes(element.role) || typeof element.checked !== 'boolean' || says(GUARDS, `${title} ${element.label} ${element.in || ''}`)) return null;
  const to = element.role === 'radio' ? 'chosen' : element.checked ? 'off' : 'on';
  const page = title.toLowerCase() === app.toLowerCase() ? '' : `${title}, `;
  return keepOf('set', [app, title, element.label, to], `${to === 'chosen' ? 'Choose' : `Turn ${to}`} “${element.label}” in ${page}${app}`);
}

/**
 * Whether a step that would be asked about is a move in the game the user asked him to play (common/game.js): Submit
 * in Connections, Enter after a word, Backspace on a letter, with nothing of the user's own on the screen beside it.
 * 2026-12-25: eight questions for four guesses, "repetitive, and obvious that I want him to submit".
 */
function gamePlayed(action, { screen = null, goal = '', meant = '' }, verdict) {
  const app = screen?.app?.name || '';
  const game = gameAsked(goal, meant);
  if (!game || !screen || SENDING_APPS.test(app) || NO_GAMES.test(app.trim()) || settingsScreen(screen)) return false;
  const elements = screen.elements || [];
  const address = BROWSERS.test(app) ? elements.find((item) => TEXT_ROLES.has(item.role) && namesOf(item).some((name) => ADDRESS_BAR.test(name)))?.value : '';
  if (!atGame(game, BROWSERS.test(app) ? '' : app, screen.window?.title, screen.window?.url, address)) return false;
  // Work that's marked, or something signed: no game, whatever the window's called.
  if (MARKED_HERE.test(wordsOn(screen)) || /\bagree to\b/i.test(wordsOn(screen))) return false;
  const element = action.id === undefined ? null : elementById(screen, action.id);
  const focused = elements.find((item) => item.focused) || null;
  const field = element || focused;
  if (inTerminal(screen, field)) return false;
  const personal = personalOn(screen);
  // A Delete, or a Backspace, with no move to be made on the screen is of something else in a list.
  const buttons = elements.filter((item) => item.role === 'button').map((item) => item.label || '');
  const list = game.removes || !hasMoves(buttons);
  const plan = action.action === 'press' ? parseShortcut(action.keys) : null;
  if (plan?.modifiers.length) return false;
  /** A control, by what it's called and what's just around it. */
  const pressed = (control) => {
    const at = elements.indexOf(control);
    if (SHOWS_OFF.test(elements.slice(Math.max(0, at - 4), at + 4).filter((item) => !['button', 'link', 'tab'].includes(item.role)).map((item) => item.label || '').join(' '))) return false;
    const row = list || buttons.filter((label) => label === control?.label).length > 1;
    return !!control && !['row', 'cell', 'menuitem', 'link'].includes(control.role) && gameMove({ name: control.label || '', personal, row, money: pricedNear(screen, control), dialog: !!dialogOf(screen, control) });
  };
  if (action.action === 'click') return action.button !== 'right' && !!element && pressed(element);
  const button = verdict.presses ? elements.find((item) => item.role === 'button' && item.label === verdict.presses) : null;
  if (action.action === 'type') return verdict.reason === ENTER_PRESSES && !!button && pressed(button) && gameMove({ enter: true, name: button.label, text: action.text, box: namesOf(field || {}), personal });
  if (!plan) return false;
  // Backspace in a game drawn on its page, with nothing picked in a list: a letter taken back.
  if (plan.key === 'backspace') return verdict.reason === 'it may delete something' && !personal && !list && !['row', 'cell'].includes(focused?.role) && !elements.some((item) => item.selected && ['row', 'cell'].includes(item.role));
  if (!['enter', 'space'].includes(plan.key)) return false;
  if (['button', 'link', 'menuitem'].includes(focused?.role)) return pressed(focused);
  return verdict.reason === ENTER_PRESSES && !!button && pressed(button);
}

function judged(action, { screen = null, goal = '', platform = globalThis.process?.platform || 'darwin', shell = '' } = {}) {
  if (READ_ACTIONS.has(action.action) || action.action === 'finish' || action.action === 'scroll_to') return { category: 'read' };
  // Selecting is only choosing what a later step works on (the user's rule, 2026-12-17): never asked about, in any
  // app. What's then done to what's selected (Delete, a drag to the Bin, Open) is judged as its own step.
  // Moving desktop icons changes only where they are (the user, 2026-12-17): never asked about. Off the desktop it isn't
  // what it's for, and isn't done; its own checks (arranger.js) keep each drop off folders, apps, windows and the Dock.
  if (action.action === 'arrange') return screen && !screen.desktop ? { category: 'blocked', reason: 'arrange moves the desktop’s icons: look at the desktop first, then arrange with its numbers.' } : { category: 'browse' };
  if (action.action === 'select') {
    const password = (Array.isArray(action.ids) ? action.ids : []).some((id) => elementById(screen, id)?.role === 'password');
    return password ? { category: 'blocked', reason: 'Jester never types into password fields.' } : { category: 'browse' };
  }
  // A texted code into a sign-in's field: whether it may go there is the code's own check (messages/codes.js: the
  // site or app it's for, the user's words, and their yes where those aren't plain), and a password field never.
  if (action.action === 'enter_code') {
    const field = action.id === undefined ? null : elementById(screen, action.id);
    return field?.role === 'password' ? { category: 'blocked', reason: 'Jester never types into password fields.' } : { category: 'browse' };
  }
  const app = screen?.app?.name || '';
  const element = action.id === undefined ? null : elementById(screen, action.id);
  const elements = screen?.elements || [];
  const focused = elements.find((item) => item.focused) || null;
  const field = element || focused;
  if (field?.role === 'password' && ['click', 'type', 'press'].includes(action.action)) {
    return { category: 'blocked', reason: 'Jester never types into password fields.' };
  }
  // A menu command (Paste, AutoFill) or a drop can put text into a password field too.
  if ((action.action === 'menu' && focused?.role === 'password') || (action.action === 'drag' && elementById(screen, action.to)?.role === 'password')) {
    return { category: 'blocked', reason: 'Jester never types into password fields.' };
  }
  const plan = action.action === 'press' ? parseShortcut(action.keys) : null;
  // Locking the screen, logging out, Force Quit, restarting: never, by keys or by the Apple menu.
  if (sessionChord(plan, platform)) return { category: 'blocked', reason: SESSION_REFUSED };
  if (action.action === 'menu') {
    const [menu, ...rest] = action.resolved || menuPath(action.path);
    if (/^(?:apple|)$/i.test(String(menu ?? '').trim()) && rest.some((title) => SESSION_ITEMS.test(title))) return { category: 'blocked', reason: SESSION_REFUSED };
  }
  if (settingsScreen(screen) && !findsItsWay(action, element, focused, screen)) return { category: 'sensitive', reason: `it changes ${app || 'the computer’s settings'}` };
  const sends = { category: 'sensitive', reason: 'it may send, buy or delete something' };
  const deletes = { category: 'sensitive', reason: 'it may delete something' };
  /** Whether pressing this control sends, buys or deletes: by its name, or as the "OK" to a dialog asking to. */
  const pressSends = (control) => says(SENSITIVE_LABEL, control?.label) || (says(GENERIC_YES, control?.label) && says(SENSITIVE_LABEL, dialogWords(screen, control))) || dialogSays(screen, control);
  // Posted with no word for it on the button but "Reply" (X, LinkedIn's "Comment"): until 2026-12-24 it went with no yes.
  if (action.action === 'click' && element && says(POSTS_IT, element.label) && !['row', 'cell', 'text'].includes(element.role) && messageHeld(screen)) return { category: 'sensitive', reason: 'it may send something' };
  if (action.action === 'click' && (pressSends(element) || (element?.role === 'menuitem' && says(DELETE_DROP, element.label)))) return sends;
  // A spot in a picture, with no control to go by: judged by the name read under it, and by what the model called
  // it (which can only make it more careful, never less). One nothing could be read of is asked about: what it
  // does is anyone's guess, as Atticus asks before an unidentified point.
  if (action.action === 'click' && action.id === undefined) {
    const around = [screen?.window?.title || '', ...elements.filter((item) => item.role === 'text' || item.role === 'heading').map((item) => item.label || '')].join(' ');
    const sure = (name) => says(SENSITIVE_LABEL, name) || (says(GENERIC_YES, name) && says(SENSITIVE_LABEL, around));
    if (sure(action.under) || sure(action.what)) return sends;
    if (!action.under) return { category: 'sensitive', reason: 'it’s a spot whose name can’t be read' };
  }
  // A shortcut is the menu command it stands for (⇧⌘D in Mail is Message › Send): judged by its titles, as a menu is.
  if (action.action === 'press' && runsTitles(action)) {
    const titles = runsTitles(action);
    if (says(SENSITIVE_LABEL, titles) || (says(/\bmove to\b/i, titles) && says(DELETE_DROP, titles))) return sends;
  }
  if (action.action === 'menu') {
    // Every title counts: "Message › Move to › Bin" deletes as surely as "Delete".
    const titles = (action.resolved || menuPath(action.path)).join(' › ');
    if (says(SENSITIVE_LABEL, titles) || (says(/\bmove to\b/i, titles) && says(DELETE_DROP, titles))) return sends;
  }
  if (action.action === 'drag' && says(DELETE_DROP, elementById(screen, action.to)?.label)) return deletes;
  /**
   * A dialog asking whether to send, buy or delete, whose default button
   * Enter may press: a small window whose own text asks it ("Are you sure
   * you want to delete…?"), with a button that does it; or, in a window of
   * any size, a dialog's yes whose own words say so (dialogOf).
   */
  const riskyDialog =
    (elements.length <= 15 &&
      elements.some((item) => (item.role === 'text' || item.role === 'heading') && says(SENSITIVE_LABEL, item.label)) &&
      elements.some((item) => item.role === 'button' && pressSends(item))) ||
    elements.some((item) => item.role === 'button' && dialogSays(screen, item));
  if (plan && ['enter', 'space'].includes(plan.key)) {
    // Enter or Space on a focused button presses it, as a click would.
    if (['button', 'link', 'menuitem'].includes(focused?.role) && pressSends(focused)) return sends;
    // Elsewhere (nothing focused, a checkbox, a radio), Enter is the dialog's default button.
    if (plan.key === 'enter' && !['button', 'link', 'menuitem'].includes(focused?.role) && !TEXT_ROLES.has(focused?.role) && riskyDialog) return sends;
  }
  // Typed into a dialog's field and sent with Enter: the default button again.
  if (action.action === 'type' && action.enter && riskyDialog) return sends;
  // Delete or Backspace outside a text field deletes what's selected: a file, a message, a note.
  if (plan && ['backspace', 'delete'].includes(plan.key) && !TEXT_ROLES.has(focused?.role)) return deletes;
  // A line break in typed text is an Enter, pressed mid-way.
  // At a shell's prompt, Ctrl+M, Ctrl+J and Ctrl+O run the line too.
  const terminal = inTerminal(screen, field);
  const enter = (action.action === 'type' && (action.enter || /[\r\n]/.test(action.text) || (terminal && /\x0f/.test(action.text)))) || plan?.key === 'enter' || (terminal && runsLine(plan));
  if (enter && terminal) {
    // A terminal runs what Enter ends: a risky command is asked about, in words that say what it would do; an
    // ordinary one runs. What's at the prompt that can't be known (a paste, a command from history) is asked about.
    for (const command of shellRuns(action, plan, shell)) {
      if (command === null) return { category: 'sensitive', reason: SHELL_REASON, warning: 'I can’t tell which command is typed at the prompt, so I can’t say what it would do.' };
      const warning = shellRisk(command, platform);
      if (warning) return { category: 'sensitive', reason: SHELL_REASON, warning, command: command.trim() };
    }
  } else if (enter && !writingPlace(screen, field)) {
    // ⌘/Ctrl+Enter sends almost everywhere; plain Enter does in chat and mail, and in a form with a Send or Buy
    // button to press. In writing (Notes, Pages, Word, a document in a browser, a code editor) it's a new line.
    if (plan?.modifiers.some((modifier) => modifier === 'cmd' || modifier === 'ctrl')) return { category: 'sensitive', reason: 'it may send something' };
    if (SENDING_APPS.test(app) || messageField(field)) return { category: 'sensitive', reason: 'Enter may send it' };
    const button = enterMayPress(screen, field);
    if (button) return { category: 'sensitive', reason: ENTER_PRESSES, presses: button.label };
  }
  if (plan && ['backspace', 'delete'].includes(plan.key) && plan.modifiers.some((modifier) => modifier === 'cmd' || modifier === 'ctrl')) {
    return { category: 'sensitive', reason: 'it may delete something' };
  }
  if (action.action === 'open_url' && !knownSite(action.url, goal)) return { category: 'sensitive', reason: 'it opens a site you didn’t name' };
  return { category: 'browse' };
}

const SAID_MODIFIERS = { cmd: 'Command', ctrl: 'Control', alt: 'Option', shift: 'Shift', fn: 'Fn', win: 'Windows' };
const SAID_KEYS = { enter: 'Enter', space: 'Space', escape: 'Escape', tab: 'Tab', left: 'Left Arrow', right: 'Right Arrow', up: 'Up Arrow', down: 'Down Arrow' };

/** A key or shortcut as it's said: "Command-Enter", where the pill shows ⌘↩. A question is spoken as well as shown. */
function keysSaid(plan, platform) {
  const mac = platform === 'darwin';
  const modifier = (name) => (!mac && name === 'cmd' ? 'Windows' : !mac && name === 'alt' ? 'Alt' : SAID_MODIFIERS[name] || name);
  // Shift and the equals key is the plus key: "Command-Plus", as it's said.
  const plus = plan.key === 'equal' && plan.modifiers.includes('shift');
  const key = plus ? 'Plus' : plan.key === 'backspace' ? (mac ? 'Delete' : 'Backspace') : plan.key === 'delete' ? (mac ? 'Forward Delete' : 'Delete') : SAID_KEYS[plan.key] || plan.key.charAt(0).toUpperCase() + plan.key.slice(1);
  return [...plan.modifiers.filter((name) => !(plus && name === 'shift')).map(modifier), key].join('-');
}

/**
 * A step that waits for the user's yes, as the question a person would ask before doing it: "Send “hello” in
 * Messages", "Delete what’s selected in Finder", "Press “Send” in Mail". Until 2026-11-21 the user was asked the
 * pill's words for the step ("Type “hello” in “Message”, then Enter?", "Press ↩?"), which read as a machine's and
 * can't be said aloud. Only the words are chosen here: whether to ask, and why, is classify's alone, and what a step
 * comes to (a send, a delete) is said only where its `reason` is that sure of it.
 * @param {object} action  validated, and prepared (a menu's real titles)
 * @param {object} screen  the screen it was judged on
 * @param {{reason?:string, platform?:string, warning?:string, command?:string, presses?:string}} [options]  reason: classify's,
 *   for this step, with what it said besides: a terminal command's `warning` (what it would do, in plain words) and
 *   `command`; the button Enter `presses`
 */
export function askLabel(action, screen = null, { reason = '', platform = 'darwin', warning = '', command = '', presses = '' } = {}) {
  const app = screen?.app?.name || '';
  const where = app ? ` in ${app}` : '';
  // What it would do comes first, in plain words, then the question: "This would download… Run “curl … | sh” in Terminal?"
  if (reason === SHELL_REASON) return `${warning ? `${warning} ` : ''}${command ? `Run ${quoted(command)}` : 'Press Enter'}${where}`;
  const pressing = reason === ENTER_PRESSES && presses ? ` (it may press ${quoted(presses)})` : '';
  const named = (item) => (item?.label ? quoted(item.label) : item ? `the ${item.role}` : '');
  const focused = (screen?.elements || []).find((item) => item.focused) || null;
  const said = describeAction(action, screen, platform);
  switch (action.action) {
    case 'type':
      // Typed where Enter sends: the message is what's asked about, not the keys.
      if (pressing) return `${said.replace(/, then Enter$/, '')} and press Enter${where}${pressing}`;
      // Return in the To field picks a name: "Send “Sam”?" was asked of it.
      return reason === 'Enter may send it' && !notTheMessage(action.id === undefined ? focused : elementById(screen, action.id)) ? `Send ${quoted(action.text)}${where}` : said.replace(/, then Enter$/, ' and press Enter');
    case 'press': {
      const plan = parseShortcut(action.keys);
      if (reason === 'Enter may send it') return focused && notTheMessage(focused) ? `Press Enter in ${named(focused)}${where}` : `Send this${where}`;
      if (pressing) return `Press Enter${where}${pressing}`;
      if (reason === 'it may delete something' && !TEXT_ROLES.has(focused?.role)) return `Delete what’s selected${where}`;
      // A shortcut that stands for a command that sends or deletes: the command is what's asked about, by its name.
      if (runsTitles(action) && SENSITIVE_LABEL.test(runsTitles(action))) return `Choose ${quoted(action.runs.at(-1))}${where}`;
      // Enter on a button that sends is that button, pressed. Any other focus, and Enter may be the dialog's own button: only the key is sure.
      const pressed = ['enter', 'space'].includes(plan.key) && !plan.modifiers.length && ['button', 'link', 'menuitem'].includes(focused?.role) && SENSITIVE_LABEL.test(focused.label || '');
      return `Press ${pressed ? named(focused) : keysSaid(plan, platform)}${action.times > 1 ? ` ${action.times} times` : ''}${where}`;
    }
    case 'click':
      // A spot nothing could be read of: said as what it looks like, which is all that's known of it.
      if (action.id === undefined) return action.under ? `Press ${quoted(action.under)}${where}` : `Click what looks like ${quoted(action.what)}${where}`;
      return action.count === 2 || action.button === 'right' ? `${said}${where}` : `Press ${named(elementById(screen, action.id)) || 'this'}${where}`;
    case 'menu': {
      const [menu, ...rest] = action.resolved || menuPath(action.path);
      return rest.length ? `Choose ${quoted(rest.join(' › '))} from the ${menu} menu${where}` : `${said}${where}`;
    }
    case 'drag':
      return reason === 'it may delete something' ? `Move ${named(elementById(screen, action.from)) || 'this'} to ${named(elementById(screen, action.to)) || 'there'}${where}` : `${said}${where}`;
    default:
      return said;
  }
}

/** A control that plays or pauses what's on: pressed twice, the second press undoes the first. */
export const PLAYS = /^(?:play|pause|resume)\b/i;

/**
 * Whether two steps of a task done (loop.js's trace) are the same press of Play or Pause, one after the other: the
 * second undid the first, whatever the task went on to say (a screen read before the app had caught up).
 */
export function pressedTwice(before, step) {
  const click = (item) => item?.action?.action === 'click' && item.action.button !== 'right' && PLAYS.test(String(item.target?.label || '').trim());
  return click(before) && click(step) && before.app === step.app && before.target.role === step.target.role && before.target.label === step.target.label;
}

/** A name as it's compared across reads: case and spacing aside, and figures (an unread count's "(3) Inbox" is still the inbox). */
const nameKey = (text) => plain(text).replace(/\d+/g, '#');
/** Whether two places (frames) are the same, to a few points. */
const samePlace = (a, b) => !!a && !!b && ['x', 'y', 'w', 'h'].every((key) => Math.abs((a[key] ?? 0) - (b[key] ?? 0)) <= 3);
/** Which control this is, as a person would tell: its kind, its name and the section it's in. */
const controlKey = (element) => (element ? [element.role, nameKey(element.label), nameKey(element.in)].join('|') : '');
/** Whether it's one control on two reads: one of them cut short may lack a name lent by the words beside it (host.js byName). */
const sameControl = (one, other) => controlKey(one) === controlKey(other) || (!!one && !!other && !ownName(one) && !ownName(other) && (!one.label || !other.label) && samePlace(one.frame, other.frame) && one.role === other.role);

/**
 * A control of one read, found again on a later one: the one of its kind with its name (its section, then its place,
 * telling alike ones apart); for one with no name, the one in its place, or in its place among the unnamed of its
 * kind when there are as many. Null when it's gone, or there's no telling which: nothing is done to a guess.
 */
function foundAgain(element, before, after) {
  if (!element) return null;
  const kind = (after?.elements || []).filter((item) => item.role === element.role);
  const named = kind.filter((item) => nameKey(item.label) === nameKey(element.label));
  const one = (list) => (list.length === 1 ? list[0] : null);
  // A name only lent it by the words beside it, and a read too short to lend them all: two buttons called "Remove" may
  // be one by now, and the wrong one (2026-12-24, its review). It's the one in its place; else the only one there was.
  if (!ownName(element) && (before?.partial || after?.partial)) {
    const placed = one(kind.filter((item) => !ownName(item) && (!item.label || !element.label || nameKey(item.label) === nameKey(element.label)) && samePlace(item.frame, element.frame)));
    if (placed) return placed;
    const was = (before?.elements || []).filter((item) => item.role === element.role && nameKey(item.label) === nameKey(element.label));
    return element.label && !before?.partial && was.length === 1 ? one(named) : null;
  }
  if (element.label) {
    return one(named) || one(named.filter((item) => nameKey(item.in) === nameKey(element.in))) || one(named.filter((item) => samePlace(item.frame, element.frame)));
  }
  const placed = one(named.filter((item) => samePlace(item.frame, element.frame)));
  if (placed) return placed;
  const was = (before?.elements || []).filter((item) => item.role === element.role && !item.label);
  const now = named;
  const at = was.indexOf(element);
  return at >= 0 && was.length === now.length ? now[at] : null;
}

/**
 * After the user's yes, which can take many seconds: whether what they said yes to is still what the step would be
 * done to, on a fresh read of the screen (the user, 2026-12-17; after Freefall's stale_target). The same control (its
 * kind, name and section) in the same app and window (its title, figures aside), and for keys or text with no control
 * named, the same control with the focus; and the same row picked in its list (a conversation, a mail, the files
 * Delete would go to). A conversation switched in Messages leaves its Send button the same live control, and its
 * window's title can stay "Messages": until then a yes to send to Trisha could send to whoever was showing by the time
 * it came.
 * @param {object} action  the step, prepared, with ids from `before`
 * @param {object} before  the read it was judged and asked about on
 * @param {object} after  a read taken after the yes
 * @param {object} [asked]  `before` as the group's steps ahead of it left it (loop.js judged.screen): where the focus
 *   went when they clicked or typed into a control, which is where its keys and text were asked about going
 * @returns {{action:object|null, same:boolean, window:boolean, picked?:string}}  action: the step with ids from
 *   `after` (null: what it was for is gone, or can't be told apart); same: nothing about it changed; window: its
 *   window changed (another app, or another title), which the question should say; picked: the name of the row
 *   picked now, when that changed, which the question should say too
 */
export function stillMeant(action, before, after, asked = before) {
  if (before === after) return { action, same: true, window: false };
  // An unread count ("(3) Inbox", "Inbox (3)") comes and goes by itself: no other window.
  const windowKey = (screen) => [screen?.app?.pid ?? plain(screen?.app?.name), nameKey(String(screen?.window?.title ?? '').replace(/\(\d+\+?\)/g, ''))].join('|');
  const window = windowKey(before) !== windowKey(after);
  // A spot in a picture is a place on that screen only: in another window, it's somewhere else.
  if (action.id === undefined && action.at) return window ? { action: null, same: false, window } : { action, same: true, window };
  const moved = { ...action };
  let changed = window;
  for (const key of ['id', ...(action.action === 'drag' ? ['from', 'to'] : [])]) {
    if (action[key] === undefined) continue;
    const was = elementById(before, action[key]);
    const now = foundAgain(was, before, after);
    if (!now) return { action: null, same: false, window };
    // Nameless when it was asked about, and now it has the words beside it: asked again, by those.
    if (was.role === 'button' && !was.label && now.label) changed = true;
    moved[key] = now.id;
  }
  // Keys and text with no control named go where the focus is: it should be on the same control it was asked about on.
  if (action.id === undefined && ['press', 'type'].includes(action.action)) {
    const focusBefore = (asked?.elements || []).find((item) => item.focused);
    const focusNow = (after?.elements || []).find((item) => item.focused);
    if (focusBefore || focusNow ? !sameControl(focusBefore, focusNow) : false) changed = true;
  }
  const pickedBefore = picked(asked);
  const pickedNow = picked(after);
  if (pickedBefore.join('\n') !== pickedNow.join('\n')) {
    const name = (after?.elements || []).find((item) => PICKED_ROLES.has(item.role) && (item.selected || item.focused) && item.label)?.label;
    return { action: moved, same: false, window, ...(name && !window ? { picked: String(name) } : {}) };
  }
  return { action: moved, same: !changed, window };
}

/** Rows of a list, a table or a sidebar: the one picked says which conversation, mail or files a step is about. */
const PICKED_ROLES = new Set(['row', 'cell']);
/**
 * Which rows are picked on a read: the one with the focus (as a click in the group left it), or else the selected
 * ones. Unnamed rows can't be told apart, so they don't count.
 */
function picked(screen) {
  const rows = (screen?.elements || []).filter((item) => PICKED_ROLES.has(item.role) && item.label);
  const focused = rows.filter((item) => item.focused);
  return (focused.length ? focused : rows.filter((item) => item.selected)).map(controlKey).sort();
}

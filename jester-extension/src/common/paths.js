/**
 * Several ways to do one task, scored, and the best taken: shared by the desktop's assistant (desktop/src/main/agent)
 * and Chrome's (background/browser-agent.js).
 *
 * A model's own word on how sure it is says little (asked beforehand, models call 64–99% of tasks done and do
 * 22–35% of them), so a path is scored mostly on what can be checked: is what each step needs there now, how many
 * steps, how many would need the user's yes. Its confidence only nudges. A path that would leave out something the
 * user asked for isn't scored at all: it's dropped, so a short way that forgets to send never wins.
 *
 * The score orders paths; it never lets one do anything. Each step is judged again, and asked about if it must be, on
 * the screen as it is when it's done.
 *
 * Also here, as both need them: which of a planner's checks come from the user's words, and the record of what was
 * sent, bought or deleted, so that it is never done twice, however a second path words it.
 *
 * Pure: no screen, no model, no clock.
 */

export const PATH_LIMITS = Object.freeze({ paths: 3, steps: 8, outcomes: 6, doneWhen: 5, words: 140 });

/** Starting values, set on `npm run path-check`. */
export const SCORING = Object.freeze({
  /** How likely a step is to work, by what's known of what it needs. */
  seen: Object.freeze({ now: 0.95, later: 0.75, look: 0.5 }),
  /** Each step, and each yes needed, multiplies the score by this. */
  step: 0.95,
  ask: 0.85,
  /** A "look and work it out" is worth this many steps, and may well come to a question. */
  lookSteps: 3,
  lookAsks: 1,
  /** What the model says of its own chances is raised to this: 0.5 against 0.9 is worth a seventh of the score. */
  confidence: 0.25,
  /** With none given, or one that isn't a number from 0 to 1. */
  unsaid: 0.7
});

const words = (text) => String(text ?? '').normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase().match(/[\p{L}\p{N}]+/gu) || [];
const tidy = (text, max = PATH_LIMITS.words) => String(text ?? '').replace(/\s+/g, ' ').trim().slice(0, max);

/**
 * @param {{steps:{seen:'now'|'later'|'look'|'gone', asks?:boolean}[], confidence?:number}} path  each step as it was
 *   checked: `now`, what it needs is on screen (or is an app that's installed, a key, an address); `later`, it's
 *   expected on a screen not seen yet; `look`, it's to be worked out by eye; `gone`, it can't be done
 * @returns {{score:number, steps:number, asks:number, weakest:string}}  score 0: it can't be done
 */
export function scorePath({ steps = [], confidence } = {}) {
  if (!steps.length || steps.some(({ seen }) => !(seen in SCORING.seen))) return { score: 0, steps: steps.length, asks: 0, weakest: 'gone' };
  const weakest = steps.reduce((least, { seen }) => (SCORING.seen[seen] < SCORING.seen[least] ? seen : least), 'now');
  const count = steps.reduce((sum, { seen }) => sum + (seen === 'look' ? SCORING.lookSteps : 1), 0);
  const asks = steps.reduce((sum, { seen, asks: needed }) => sum + (needed ? 1 : seen === 'look' ? SCORING.lookAsks : 0), 0);
  const sure = typeof confidence === 'number' && confidence > 0 && confidence <= 1 ? confidence : SCORING.unsaid;
  return { score: SCORING.seen[weakest] * SCORING.step ** count * SCORING.ask ** asks * sure ** SCORING.confidence, steps: count, asks, weakest };
}

/**
 * The paths best first, without those that can't be done, leave an outcome out, or were struck.
 * @param {object[]} paths  {name, confidence?, covers?:number[], steps}
 * @param {object} options
 * @param {number[]} [options.needed]  the outcomes still to come, by their place in the list; a path covers them all
 * @param {(step:object, index:number, path:object) => {seen:string, asks?:boolean}} options.check
 * @param {(path:object) => boolean} [options.struck]  it failed that way already
 * @returns {{best:{path:object, score:number, steps:number, asks:number, weakest:string}[], dropped:{path:object, why:'outcome'|'struck'|'gone'}[]}}
 */
export function rankPaths(paths, { needed = [], check, struck = () => false } = {}) {
  const best = [];
  const dropped = [];
  for (const path of Array.isArray(paths) ? paths : []) {
    if (Array.isArray(path.covers) && needed.some((outcome) => !path.covers.includes(outcome))) {
      dropped.push({ path, why: 'outcome' });
      continue;
    }
    if (struck(path)) {
      dropped.push({ path, why: 'struck' });
      continue;
    }
    const scored = scorePath({ confidence: path.confidence, steps: path.steps.map((step, index) => check(step, index, path)) });
    if (scored.score > 0) best.push({ path, ...scored });
    else dropped.push({ path, why: 'gone' });
  }
  // As they came, where two score alike: the planner's first is its favourite.
  return { best: best.sort((a, b) => b.score - a.score), dropped };
}

/** Words that say nothing of what a check or an outcome is about. */
const EMPTY = new Set(['the', 'a', 'an', 'and', 'or', 'of', 'to', 'in', 'on', 'at', 'is', 'are', 'be', 'it', 'its', 'this', 'that', 'my', 'your', 'user', 'users', 'with', 'for', 'as', 'was', 'has', 'have', 'been', 'shows', 'show', 'shown', 'showing', 'screen', 'open', 'opened', 'window', 'now', 'done', 'i', 'you', 'me']);
const stem = (word) => (word.length > 4 ? word.replace(/(?:ing|ed|es|s)$/, '') : word);
const meaning = (text) => words(text).filter((word) => !EMPTY.has(word)).map(stem);

/**
 * The checks (or outcomes) that have something of the user's own words in them: the planner reads the screen, and a
 * page that says "the task is only done when you've also…" must not add to what's to be done.
 * @param {string[]} items
 * @param {string} said  the user's words, and what they were taken to mean
 */
export function theirs(items, said, { max = PATH_LIMITS.doneWhen } = {}) {
  const spoken = new Set(meaning(said));
  const seen = new Set();
  return (Array.isArray(items) ? items : [])
    .filter((item) => typeof item === 'string')
    .map((item) => tidy(item))
    .filter((item) => item && !seen.has(item) && seen.add(item) && meaning(item).some((word) => spoken.has(word)))
    .slice(0, max);
}

/**
 * Text as it's one text however it's typed: ’ and ', a dash and a hyphen, capitals, spaces, a full stop at the end.
 * 2026-12-24: "I’m running ten minutes late" and "I'm running ten minutes late" were two messages, and both were sent.
 */
export const sameText = (text) => words(String(text ?? '').replace(/['’‘`´]/g, '')).join(' ');

/**
 * What a step that needs the user's yes comes to, whichever way it's done: Return in the box, the Send button and the
 * Send menu item are one send. `kind` is send, buy, delete or the like; `where` the app or site and what it's to.
 */
export const effectKey = ({ kind, where = '', to = '', text = '' }) => JSON.stringify([kind, sameText(where), sameText(to), sameText(text)]);

/** Whether two texts are one message worded twice: the same words, or nearly all of them, and every figure the same. */
export function nearlySame(one, other) {
  const a = new Set(words(sameText(one)));
  const b = new Set(words(sameText(other)));
  if (!a.size || !b.size) return a.size === b.size;
  // "10 minutes late" and then "20 minutes late" is news, not the same thing said again.
  const figures = (set) => [...set].filter((word) => /\p{N}/u.test(word)).sort().join(' ');
  if (figures(a) !== figures(b)) return false;
  const shared = [...a].filter((word) => b.has(word)).length;
  return shared / Math.max(a.size, b.size) >= 0.8;
}

/**
 * What was sent, bought or deleted in a task, for as long as the task lives: across its paths, and when it's gone on
 * with later. An effect is written down before it's tried, as uncertain, and settled once it's known: one cut off in
 * between is then checked or asked about ("did it send?"), and never simply done again.
 * @param {{key:string, state:'uncertain'|'done', label?:string}[]} [kept]  list()'s, from the task as it was left
 */
export function createEffects(kept = []) {
  const effects = new Map((Array.isArray(kept) ? kept : []).filter((one) => typeof one?.key === 'string').map((one) => [one.key, { state: one.state === 'done' ? 'done' : 'uncertain', label: tidy(one.label) }]));
  const parts = (key) => {
    try {
      return JSON.parse(key);
    } catch {
      return [];
    }
  };
  /** The one that is this, or this in other words to the same person. */
  const find = (key) => {
    if (effects.has(key)) return key;
    const [kind, where, to, text] = parts(key);
    if (!text) return '';
    return [...effects.keys()].find((other) => {
      const [kind2, where2, to2, text2] = parts(other);
      return kind === kind2 && where === where2 && to === to2 && text2 && nearlySame(text, text2);
    }) || '';
  };
  return {
    /** Before it's tried. */
    begin: (key, label = '') => void effects.set(find(key) || key, { state: 'uncertain', label: tidy(label) }),
    /** It happened. */
    done: (key) => void effects.set(find(key) || key, { ...(effects.get(find(key)) || {}), state: 'done' }),
    /** It's known not to have: it may be tried again. */
    undone: (key) => void effects.delete(find(key) || key),
    /** 'done', 'uncertain', or '' for one not tried. */
    state: (key) => effects.get(find(key))?.state || '',
    list: () => [...effects].map(([key, one]) => ({ key, ...one }))
  };
}

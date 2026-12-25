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

/** Figures said in words, as a spoken command has them: "ten percent" is 10. */
const SPELT = new Map(['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve', 'thirteen', 'fourteen', 'fifteen', 'sixteen', 'seventeen', 'eighteen', 'nineteen'].map((word, n) => [word, String(n)]).concat([['twenty', '20'], ['thirty', '30'], ['forty', '40'], ['fifty', '50'], ['half', '50'], ['sixty', '60'], ['seventy', '70'], ['eighty', '80'], ['ninety', '90'], ['hundred', '100'], ['full', '100'], ['max', '100']]));
/**
 * What only the user can ask for, by the words it goes by: a check or an outcome that `speaks` of one of these is
 * theirs only when they spoke of it too, in any of its words ("text Alice" is "a message sent to Alice").
 */
const DEEDS = [
  { speaks: 'send sent sending reply email message forward share shared sharing post submit invite', by: 'text mail tell let ask say dm write answer' },
  { speaks: 'buy bought pay paid payment purchase checkout transfer donate subscribe subscription', by: 'order book tip rent get' },
  { speaks: 'delete deleted remove removed trash erase uninstall wipe', by: 'empty clear rid reset' },
  { speaks: 'install installed download downloaded', by: 'get update' },
  { speaks: 'sign login password passcode verify verification approve approved allow allowed accept grant authorize authorise permission', by: 'log account access let' }
].map(({ speaks, by }) => ({ speaks: new Set(speaks.split(' ').map(stem)), by: new Set(`${speaks} ${by}`.split(' ').map(stem)) }));
/** An address, a site or an email, as it's written. */
const ADDRESS = /[\w.+-]+@[\w-]+(?:\.[\w-]+)+|\b(?:[a-z0-9-]+\.)+[a-z]{2,}\b/gi;

/**
 * The checks (or outcomes) that come of the user's own words: the planner reads the screen, and a page that says "the
 * task is only done when you've also…" must not add to what's to be done. One word of theirs isn't enough: an item with
 * an address, a long figure or a deed (sending, paying, deleting…) they didn't speak of is the page's, whatever else it
 * says. A short figure may be what was to be worked out: "15 percent of 80" is done when the screen shows 12.
 * @param {string[]} items
 * @param {string} said  the user's words, and what they were taken to mean
 */
export function theirs(items, said, { max = PATH_LIMITS.doneWhen } = {}) {
  const heard = words(said);
  const all = new Set(heard.map(stem));
  const spoken = new Set(meaning(said));
  const figures = new Set(heard.flatMap((word) => [...(word.match(/\d+/g) || []), ...(SPELT.has(word) ? [SPELT.get(word)] : [])]));
  const lower = String(said ?? '').toLowerCase();
  const own = (item) => {
    const says = meaning(item);
    const shared = says.filter((word) => spoken.has(word)).length;
    if (!shared || shared / says.length < 1 / 3) return false;
    for (const [address] of item.toLowerCase().matchAll(ADDRESS)) if (!lower.includes(address)) return false;
    if ((item.match(/\d+/g) || []).some((figure) => figure.length > 3 && !figures.has(figure))) return false;
    return DEEDS.every(({ speaks, by }) => !says.some((word) => speaks.has(word)) || [...by].some((word) => all.has(word)));
  };
  const seen = new Set();
  return (Array.isArray(items) ? items : [])
    .filter((item) => typeof item === 'string')
    .map((item) => tidy(item))
    .filter((item) => item && !seen.has(item) && seen.add(item) && own(item))
    .slice(0, max);
}

/**
 * Which of the outcomes asked for each of a newer list's is: the first list is the user's, and a later plan that words
 * it another way, or lists only what's left, doesn't change what was asked for.
 * @param {string[]} fresh  the newer list
 * @param {string[]} asked  the first
 * @param {(place:number) => boolean} [open]  whether one asked for (1, 2…) is still to do
 * @returns {number[]}  for each of `fresh`, the place of the one it is, or 0
 */
export function placesOf(fresh, asked, open = () => true) {
  const list = (Array.isArray(fresh) ? fresh : []).map((one) => new Set(meaning(one)));
  const first = asked.map((one) => new Set(meaning(one)));
  const places = list.map(() => 0);
  const alike = list.flatMap((one, i) => first.map((other, j) => {
    const shared = [...one].filter((word) => other.has(word)).length;
    return { i, j, by: sameText(fresh[i]) === sameText(asked[j]) ? 2 : shared / Math.max(1, Math.min(one.size, other.size)) };
  })).sort((a, b) => b.by - a.by);
  const taken = new Set();
  for (const { i, j, by } of alike) {
    if (by < 0.5 || places[i] || taken.has(j)) continue;
    // Two of its words in two ("open Mail", "open Notes") share one: the same only when nothing nearer is.
    places[i] = j + 1;
    taken.add(j);
  }
  // Worded wholly another way, and as many as are left: in their order.
  const left = places.flatMap((place, i) => (place ? [] : [i]));
  const over = first.map((_, j) => j + 1).filter((place) => !taken.has(place - 1) && open(place));
  if (left.length && left.length === over.length) left.forEach((i, at) => { places[i] = over[at]; });
  return places;
}

/**
 * Text as it's one text however it's typed: ’ and ', a dash and a hyphen, capitals, spaces, a full stop at the end.
 * 2026-12-24: "I’m running ten minutes late" and "I'm running ten minutes late" were two messages, and both were sent.
 * One with no letter or figure in it is itself: a 👍 and then a ❤️ are two messages, and both came to nothing here.
 */
export const sameText = (text) => words(String(text ?? '').replace(/['’‘`´]/g, '')).join(' ') || String(text ?? '').replace(/\s+/g, ' ').trim();

/**
 * What a step that needs the user's yes comes to, whichever way it's done: Return in the box, the Send button and the
 * Send menu item are one send. `kind` is send, buy, delete or the like; `where` the app or site and what it's to.
 */
export const effectKey = ({ kind, where = '', to = '', text = '' }) => JSON.stringify([kind, sameText(where), sameText(to), sameText(text)]);

/** A text as long as this may have been cut (the driver reads 200 letters of a field), its last word in two. */
const LONG = 150;
const CUT = 16;
/** Whether two texts are one message worded twice: the same words, or nearly all of them, and every figure the same. */
export function nearlySame(one, other) {
  const a = new Set(words(sameText(one)));
  const b = new Set(words(sameText(other)));
  if (!a.size || !b.size) return sameText(one) === sameText(other);
  // A long one is read off the screen cut short, and typed whole: known by how it starts.
  const [short, long] = [sameText(one), sameText(other)].sort((x, y) => x.length - y.length);
  if (short.length >= LONG && long.startsWith(short.slice(0, -CUT))) return true;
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
 *
 * Only the very same thing is known as done. One nearly the same ("I will be there", "I will not be there"; the words
 * a second path gave it) may be it or may be another: that's the user's to say (alike).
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
  return {
    /** Before it's tried. Gives back how it stood until then, for `undone`. */
    begin: (key, label = '') => {
      const before = effects.get(key) || null;
      effects.set(key, { state: 'uncertain', label: tidy(label) });
      return before;
    },
    /** It happened. */
    done: (key) => void effects.set(key, { ...(effects.get(key) || {}), state: 'done' }),
    /** This go at it is known not to have: it's as it was before, which may still be a send nobody saw through. */
    undone: (key, before = null) => void (before ? effects.set(key, before) : effects.delete(key)),
    /** 'done', 'uncertain', or '' for one not tried. */
    state: (key) => effects.get(key)?.state || '',
    /**
     * Whether something nearly the same was: the same kind of thing, in the same place, to the same one as far as is
     * known. A message is one wherever it goes from: written in Mail and sent, it may have gone by Gmail in Chrome
     * already, where who it's to is put another way.
     */
    alike: (key) => {
      const [kind, where, to, text] = parts(key);
      if (!text || effects.has(key)) return false;
      return [...effects.keys()].some((other) => {
        const [kind2, where2, to2, text2] = parts(other);
        if (kind !== kind2 || !text2 || !nearlySame(text, text2)) return false;
        return where === where2 ? to === to2 || !to || !to2 : kind === 'send';
      });
    },
    /**
     * Whom nearly the same words went to from there, when it's by another name than this one's. "Sam" and
     * "sam@work.com" may be one person, or two: the user can tell, when they're told.
     */
    alsoTo: (key) => {
      const [kind, where, to, text] = parts(key);
      if (kind !== 'send' || !to || !text || effects.has(key)) return false;
      return [...effects.keys()].map(parts).some(([kind2, where2, to2, text2]) => kind2 === 'send' && where2 === where && to2 && to2 !== to && text2 && nearlySame(text, text2));
    },
    /** Another record of the same task's, taken in (what its part in Chrome sent): of one that's in both, the surer. */
    join: (more) => {
      for (const one of Array.isArray(more) ? more : []) {
        if (typeof one?.key !== 'string' || effects.get(one.key)?.state === 'done') continue;
        effects.set(one.key, { state: one.state === 'done' ? 'done' : 'uncertain', label: tidy(one.label) });
      }
    },
    list: () => [...effects].map(([key, one]) => ({ key, ...one }))
  };
}

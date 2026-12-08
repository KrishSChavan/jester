/**
 * Where things belong, as he's learned it: the user, 2026-12-08, choosing that each connection's reasons are
 * "Written, learns, you edit": written in connections.js, learned here, and theirs to see, change or take back in
 * Settings › Connections.
 *
 * A lesson is a request of theirs, the connection it went to that was wrong, and the one that was right. He learns one
 * (conversation.js learnFrom) when
 *
 *   they put him right     a task went to one connection, and within a few minutes their words set him straight
 *                          ("no, on the projector", "not in Chrome", "use the app instead") and he did it through
 *                          another, which worked
 *   one failed             in the same turn, one connection failed at it and another then did it
 *
 * and uses it two ways: what bears on a new request is put before their words (line), and before a call to the
 * connection a lesson says was wrong, he's stopped once and told (conversation.js lessonAgainst), never overruled:
 * their words now may say otherwise ("open Hulu in Chrome"). Lessons they put him right with, or that came twice, are
 * also on the cards he reads every turn (lines).
 *
 * Kept on disk, beside his other things on whichever Jester is thinking (his server, when he's on one).
 */

import nodeFs from 'node:fs';
import path from 'node:path';

const MOST = 100;
const MOST_WORDS = 90;
/** How alike two requests must be to be the same lesson (shared words over all words). */
export const ALIKE = 0.5;
const STOP = new Set(['a', 'an', 'the', 'my', 'your', 'me', 'i', 'you', 'it', 'its', 'to', 'of', 'for', 'and', 'or', 'in', 'on', 'at', 'with', 'up', 'please', 'can', 'could', 'would', 'will', 'just', 'some', 'that', 'this', 'jester', 'hey', 'ok', 'okay', 'now', 'go', 'do', 'is', 'be', 'so', 'then', 'there', 'him', 'her', 'them']);

/** A request's words that say what it is: "Jester, open up Hulu please" → hulu, open. */
export function wordsOf(said) {
  return new Set(String(said ?? '').toLowerCase().replace(/[’']/g, '').split(/[^a-z0-9]+/).filter((word) => word.length > 1 && !STOP.has(word)));
}

/** How alike two requests are, 0 to 1: shared words over all of them; 1 when every word of a short lesson is in it. */
export function alike(said, other) {
  const a = wordsOf(said);
  const b = wordsOf(other);
  if (!a.size || !b.size) return 0;
  let shared = 0;
  for (const word of a) if (b.has(word)) shared += 1;
  // Every word of the lesson's request is in this one ("open hulu" in "open hulu on my mac"): it bears on it.
  if (shared === b.size && b.size >= 2) return Math.max(shared / (a.size + b.size - shared), 0.75);
  return shared / (a.size + b.size - shared);
}

/** Their words as a lesson keeps them: without his name, short. */
const keepWords = (said) => {
  const words = String(said ?? '').replace(/^\s*(?:hey\s+)?jester[,!.]?\s*/i, '').replace(/\s+/g, ' ').trim();
  return words.length > MOST_WORDS ? `${words.slice(0, MOST_WORDS - 1).trimEnd()}…` : words;
};

/**
 * @typedef {{id:string, said:string, wrong:string, right:string, why:'corrected'|'failed', times:number, at:number}} Lesson
 */

/**
 * @param {{file:string, fs?:typeof nodeFs, now?:() => number, log?:Function, names?:(id:string) => string}} options
 *   names: a card's name inside a sentence, for what his model is told ("their scripts")
 */
export function createLessons({ file, fs = nodeFs, now = Date.now, log = () => undefined, names = (id) => id }) {
  /** @type {Lesson[]} */
  let lessons = [];
  let serial = 0;
  try {
    const kept = JSON.parse(fs.readFileSync(file, 'utf8'));
    lessons = (Array.isArray(kept?.lessons) ? kept.lessons : []).filter((one) => one && typeof one.said === 'string' && one.wrong && one.right);
  } catch (err) {
    if (err.code !== 'ENOENT') log('lessons: couldn’t be read:', err.message);
  }

  function save() {
    try {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      const next = `${file}.next`;
      fs.writeFileSync(next, JSON.stringify({ lessons }), { mode: 0o600 });
      fs.renameSync(next, file);
    } catch (err) {
      log('lessons: couldn’t be saved:', err.message);
    }
  }

  /** Lessons strong enough for the cards he reads every turn: ones they put him right with, or that came twice. */
  const sure = (one) => one.why === 'corrected' || one.times >= 2;

  return {
    get count() {
      return lessons.length;
    },
    /** Every lesson, newest first: for Settings › Connections. */
    list() {
      return [...lessons].sort((a, b) => b.at - a.at).map((one) => ({ ...one }));
    },
    /**
     * Keep one. The same lesson again counts twice; one that says the opposite of an older one replaces it (they've
     * changed their mind, or he had it wrong).
     * @param {{said:string, wrong:string, right:string, why?:'corrected'|'failed'}} lesson
     * @returns {Lesson|null}
     */
    learn({ said, wrong, right, why = 'corrected' }) {
      const words = keepWords(said);
      if (!words || !wordsOf(words).size || !wrong || !right || wrong === right) return null;
      const opposite = lessons.filter((one) => one.wrong === right && one.right === wrong && alike(words, one.said) >= ALIKE);
      if (opposite.length) lessons = lessons.filter((one) => !opposite.includes(one));
      const same = lessons.find((one) => one.wrong === wrong && one.right === right && alike(words, one.said) >= ALIKE);
      if (same) {
        same.times += 1;
        same.at = now();
        if (why === 'corrected') same.why = 'corrected';
        save();
        log(`lessons: ${wrong} → ${right} again (${same.times} times)`);
        return { ...same };
      }
      const one = { id: `${now().toString(36)}${(serial++).toString(36)}`, said: words, wrong: String(wrong), right: String(right), why: why === 'failed' ? 'failed' : 'corrected', times: 1, at: now() };
      lessons.push(one);
      if (lessons.length > MOST) lessons = lessons.sort((a, b) => b.at - a.at).slice(0, MOST);
      save();
      log(`lessons: learned ${wrong} → ${right} (${one.why})`);
      return { ...one };
    },
    /** One taken back (Settings › Connections). */
    forget(id) {
      const before = lessons.length;
      lessons = lessons.filter((one) => one.id !== id);
      if (lessons.length === before) return false;
      save();
      return true;
    },
    /**
     * The lessons that bear on what they've just said, likeliest first.
     * @returns {Lesson[]}
     */
    recall(said, most = 2) {
      return lessons
        .map((one) => ({ one, score: alike(said, one.said) }))
        .filter(({ score }) => score >= ALIKE)
        .sort((a, b) => b.score - a.score || b.one.at - a.one.at)
        .slice(0, most)
        .map(({ one }) => ({ ...one }));
    },
    /**
     * What his cards say he's learned (connections.js directory): for each card, requests it turned out to be for,
     * and ones it turned out not to be.
     * @returns {Record<string, {goodFor:string[], badFor:string[]}>}
     */
    lines() {
      const out = {};
      for (const one of [...lessons].filter(sure).sort((a, b) => b.at - a.at)) {
        (out[one.right] ||= { goodFor: [], badFor: [] }).goodFor.push(one.said);
        (out[one.wrong] ||= { goodFor: [], badFor: [] }).badFor.push(one.said);
      }
      return out;
    },
    /** What bears on this request, for the brackets before their words, or ''. */
    line(recalled) {
      if (!recalled?.length) return '';
      const told = recalled.map((one) => `“${one.said}” belongs with ${names(one.right)}, not ${names(one.wrong)} (${one.why === 'corrected' ? 'they put you right' : `${names(one.wrong)} couldn’t do it`}, ${new Date(one.at).toLocaleDateString('en-US', { month: 'short', day: 'numeric' })})`);
      return `Where things like this belong, as you’ve learned it (go by it unless their words now say otherwise): ${told.join('; ')}.`;
    }
  };
}

/**
 * Their words, putting him right about where a thing was done: "no, on the projector", "not in Chrome", "I meant the
 * app", "use Messages instead". Only ever read together with his doing it somewhere else next, so a bare "no" to a
 * question of his teaches nothing.
 */
export const CORRECTION = /^\s*(?:no\b|nope\b|nah\b|wrong\b|actually\b|i\s+(?:meant|mean|said)\b|not\s+(?:that|there|in|on|with|through|chrome|the\s+browser)\b|(?:do|put|play|open|use|send)\s+it\s+(?:in|on|with|through)\b)|\binstead\b|\bnot\s+(?:in|on|with|through)\s+(?:chrome|the\s+browser|safari|the\s+app|my\s+mac|the\s+computer|the\s+projector|the\s+tv|messages)\b/i;

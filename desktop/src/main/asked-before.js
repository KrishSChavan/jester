/**
 * What the user asked him in another conversation not long ago, when what they say now is the short way of saying it.
 *
 * 2026-12-25, 2:54 AM: "open up the New York Times connections and solve them". At 8:09 that evening, in a new
 * conversation: "open the connections and play it". He'd no way to know what the connections were, guessed, and played
 * their Relax playlist. Their own words from the last few days are kept (chat-archive.js); one that names the same
 * thing more fully goes before their words now, and the prompt he's always had says to ask when it still isn't clear.
 *
 * Only a request to do something, only when the words it turns on are nearly all in the older one, and only when the
 * older one says more. Only ever the user's own words: nothing read from a page or a message comes back this way.
 */

import { DOING, wordsOf } from './lessons.js';

/** How far back. */
export const ASKED_WITHIN_MS = 3 * 24 * 60 * 60 * 1000;
const MOST = 2;
const MOST_CHARS = 160;
/** What they say now is short of saying what it is with this few words that name anything; with more, it says it. */
const FEW = 4;
const SHARED = 0.5;
/** A request to do something, rather than a question or talk. */
const REQUEST = /^\W*(?:(?:hey|ok|okay|jester|please|now|and|so|then|just|go\s+ahead\s+and|let['’]?s|i\s+(?:want|need)\s+(?:you\s+)?to|(?:can|could|would|will)\s+you)\b[\s,.!-]*)*(?:open|play|start|solve|do|finish|continue|resume|run|launch|load|show|pull|bring|put|go|get|keep|try|work|watch|read|find)\b/i;
/** Words that name nothing: said of any request. */
const EMPTY = new Set(['them', 'they', 'thing', 'things', 'again', 'today', 'tonight', 'tomorrow', 'yesterday', 'morning', 'please', 'thanks', 'back', 'out', 'off', 'down', 'over', 'all', 'one', 'ones', 'new', 'more', 'solve', 'watch', 'read', 'resume', 'work', 'here', 'about', 'into', 'from', 'through', 'let', 'lets', 'us', 'we', 'have', 'got', 'like', 'want', 'was', 'were', 'did', 'does', 'what', 'which', 'when', 'where', 'how', 'if', 'but', 'not', 'no', 'yes', 'really', 'um', 'uh']);

const naming = (text) => [...wordsOf(text)].filter((word) => !DOING.has(word) && !EMPTY.has(word));
/** "connection" and "connections" are the same thing asked for. */
const stem = (word) => (word.length > 4 ? word.replace(/(?:es|s)$/, '') : word);

/**
 * @param {string} said  their words now
 * @param {{text:string, at:number}[]} lines  their own lines in other conversations
 * @param {{now?:number, within?:number}} [options]
 * @returns {{text:string, at:number}[]}  at most two, the newest first
 */
export function askedBefore(said, lines, { now = Date.now(), within = ASKED_WITHIN_MS } = {}) {
  if (!REQUEST.test(String(said ?? ''))) return [];
  const mine = new Set(naming(said).map(stem));
  if (!mine.size || mine.size > FEW) return [];
  const found = [];
  const seen = new Set();
  for (const line of [...(lines || [])].sort((a, b) => b.at - a.at)) {
    const text = String(line?.text ?? '').replace(/\s+/g, ' ').trim();
    if (!text || text.length > MOST_CHARS || !(now - line.at < within) || line.at > now) continue;
    const theirs = new Set(naming(text).map(stem));
    const shared = [...mine].filter((word) => theirs.has(word)).length;
    if (shared / mine.size < SHARED || !shared || ![...theirs].some((word) => !mine.has(word)) || !REQUEST.test(text)) continue;
    const key = [...theirs].sort().join(' ');
    if (seen.has(key)) continue;
    seen.add(key);
    found.push({ text, at: line.at });
    if (found.length >= MOST) break;
  }
  return found;
}

const ago = (ms) => {
  const minutes = Math.round(ms / 60000);
  if (minutes < 90) return `${Math.max(1, minutes)} minute${minutes > 1 ? 's' : ''} ago`;
  const hours = Math.round(minutes / 60);
  return hours < 36 ? `${hours} hours ago` : `${Math.round(hours / 24)} days ago`;
};

/** For the brackets before their words, or ''. */
export function askedBeforeLine(found, now = Date.now()) {
  if (!found?.length) return '';
  return `Asked you in another conversation, in words like these: ${found.map((one) => `“${one.text}” (${ago(now - one.at)})`).join('; ')}. If what they say now doesn’t say what it is by itself, that’s most likely what they mean: do that one, or ask if it still isn’t clear. If it’s plainly about something else, leave this be`;
}

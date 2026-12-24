/**
 * "My …": the user's own. A command that says "my" names something of theirs (their playlist, their album, their
 * file), to be found among their own things (an app's library, their profile, their account), never by a search
 * that brings back anyone's with those words.
 *
 * 2026-12-15, the user: "I said play my relax playlist from spotify and it searched up my+relax+playlist in the
 * spotify app instead of looking through my playlists… the keyword my should make it look at things in my profile
 * not just in spotify but other things going forward too. If there is no playlist that matches with a good
 * confidence score then he should let me know concisely and ask what closest playlist to play out of my profile or
 * to search for one." Spotify's search had started "My relax Playlist" by a stranger (Jayden); theirs is
 * "Relax / upbeat", by krish, in their library, and their answer saying so was kept but never read on that path.
 *
 * Pure: words and screens in; what's meant, what's theirs and how well each fits, out (voice-runner.js does it).
 */

/** What a library holds, by the words for it; "mix" is left a word of the name ("128 BPM Mix"). */
const KINDS = {
  playlist: 'playlist', playlists: 'playlist',
  album: 'album', albums: 'album', record: 'album',
  podcast: 'podcast', podcasts: 'podcast', show: 'podcast', shows: 'podcast',
  audiobook: 'audiobook', audiobooks: 'audiobook', book: 'audiobook'
};
/** Liked songs: one list of theirs, whatever it's called. */
const LIKED = /^(?:liked|saved|favou?rite|loved|hearted)(?: (?:songs?|tracks?|music|ones))?$|^likes$|^favou?rites$/;
/** "My" with these is no thing of theirs to find: "play my music" goes on with what was playing (voice-commands.js). */
const NOT_THINGS = new Set(['music', 'song', 'songs', 'stuff', 'tunes', 'track', 'tracks', 'sound', 'audio', 'screen', 'mac', 'computer', 'laptop', 'monitor', 'volume', 'phone', 'self']);
/** Words that say nothing of which one: "my relax and chill playlist" is the relax-chill one. */
const FILLER = new Set(['my', 'the', 'a', 'an', 'and', 'of', 'for', 'to', 'with', 'called', 'named', 'that', 'this', 'some', 'list', 'songs', 'song', 'music', 'tracks', 'own']);
/** Numbers as said are numbers as named: "my daily mix five" is Daily Mix 5. */
const NUMBERS = { one: '1', two: '2', three: '3', four: '4', five: '5', six: '6', seven: '7', eight: '8', nine: '9', ten: '10', eleven: '11', twelve: '12' };
/** Where a "my …" stops in a longer goal: "open my resume in Pages" is "my resume". */
const STOPS = /\s+(?:on|in|from|at|to|into|onto|with|using|via|and then|then|please|for me|now|again)\b.*$/;

const words = (text) => (String(text ?? '').toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '').replace(/[’']/g, '').match(/[\p{L}\p{N}]+/gu) || []).map((word) => NUMBERS[word] || word);
const tidy = (text) => String(text ?? '').replace(/\s+/g, ' ').trim();

/**
 * What a "my …" names: its words, and the kind of thing, when it says. Null when it isn't "my" something to find.
 * @param {string} heard  the words after the verb: "my relax playlist", "my relax and chill playlist", "my liked songs"
 * @returns {{phrase:string, named:string, heard:string, words:string[], kind:string}|null}  phrase: as said ("my relax
 *   playlist"), for the answer to be kept under; named: without "my", for a search; heard: all of it, as heard (a
 *   song called "My Heart Will Go On" is searched by its whole name); kind: playlist, album, podcast, audiobook,
 *   liked, or '' (any)
 */
export function ownedPhrase(heard) {
  const phrase = tidy(String(heard ?? '').toLowerCase().replace(/[.!?]+$/, ''));
  const owned = phrase.match(/^my\s+(.+)$/);
  if (!owned) return null;
  // "The gym one", as an answer: "one" says which, not a number.
  const rest = owned[1].replace(STOPS, '').replace(/^the\s+(.+?)\s+ones?$/, '$1').trim();
  const all = words(rest);
  if (!all.length || all.every((word) => NOT_THINGS.has(word) || FILLER.has(word))) return null;
  if (LIKED.test(all.join(' '))) return { phrase: `my ${rest}`, named: rest, heard: phrase, words: [], kind: 'liked' };
  const kinds = all.filter((word) => KINDS[word]);
  const kind = kinds.length ? KINDS[kinds[kinds.length - 1]] : '';
  const named = all.filter((word) => !KINDS[word] && !FILLER.has(word));
  return { phrase: `my ${rest}`, named: rest, heard: phrase, words: [...new Set(named)], kind };
}

/** "My" with an app's own name is that app ("open my notes" is Notes; "check my mail", Mail), or a place of theirs it opens. */
const APPS_OF_THEIRS = /^(?:notes|calendar|calender|mail|e ?mail|inbox|messages|texts|photos|reminders|contacts|settings|maps|files|finder|desktop|downloads|documents|docs|drive|gmail|schedule|day|brief|timer|timers|alarm|alarms|list|lists|location|wifi|wi fi|bluetooth|battery|controls)$/;

/**
 * The first "my …" of a longer goal that names a thing of a kind a library keeps, for whoever plans it: "play my
 * relax playlist on Spotify" → "relax playlist", "put on my liked songs" → "liked songs". '' for anything else: a
 * person ("text my mom that…"), an app ("open my notes"), a place ("my downloads"), or a song's own name ("play my
 * way"), none of which is to be looked for in a library.
 * @param {string} goal
 */
export function ownedIn(goal) {
  // "My relax and chill playlist" is all one name: read whole when it ends in what it is, with nothing else said between.
  // Cut at its "and" it was "my relax", no thing of theirs, and was searched for (path-check, 2026-12-24).
  const whole = String(goal ?? '').match(/\bmy\s+((?:[^\s.,;!?]+\s+){0,6}?(?:playlists?|albums?|podcasts?|audiobooks?))\b/i);
  const found = whole && !/\b(?:my|the|a|an|then|play|open|start|put|find|text|call|send)\b/i.test(whole[1]) ? whole : String(goal ?? '').match(/\bmy\s+([^.,;!?]+?)(?=\s+(?:that|saying|so|because|and|for|by)\b|[.,;!?]|$)/i);
  if (!found) return '';
  const own = ownedPhrase(`my ${found[1]}`);
  return own && own.kind && !APPS_OF_THEIRS.test(words(own.named).join(' ')) ? tidy(own.named) : '';
}

const TYPES = { playlist: 'playlist', album: 'album', podcast: 'podcast', show: 'podcast', audiobook: 'audiobook', artist: 'artist', episode: 'podcast' };
/** A library row as Spotify names it: "Relax / upbeat Playlist • krish", "Liked Songs Pinned Playlist • krish", "128 BPM Mix Playlist • Made for krish". */
const ROW = /^(.+?)\s+(?:Pinned\s+)?(Playlist|Album|Podcast|Show|Audiobook|Artist|Episode)\s+•\s+(?:(Made for)\s+)?(.+)$/i;

/**
 * What the library down the side of Spotify shows: each thing in it, by name, with what it is and whose. Its rows
 * are buttons named for all of that (measured 2026-12-15, Spotify 1.3.10, with the library folded to its pictures
 * and laid out in full: the same names).
 * @param {{elements?:object[]}} screen  a driver snapshot
 * @returns {{id:number, name:string, type:string, by:string, madeFor:boolean}[]}
 */
export function libraryRows(screen) {
  const seen = new Set();
  const rows = [];
  for (const element of screen?.elements || []) {
    if (element.role !== 'button' || element.disabled) continue;
    const found = tidy(element.label).match(ROW);
    if (!found) continue;
    const [, name, type, madeFor, by] = found;
    const key = `${name}\u0000${by}`;
    if (seen.has(key)) continue;
    seen.add(key);
    rows.push({ id: element.id, name: name.trim(), type: TYPES[type.toLowerCase()] || type.toLowerCase(), by: by.trim(), madeFor: !!madeFor });
  }
  return rows;
}

/**
 * What Spotify's search shows that someone has made: a row named for it, then its Play button, what it is and whose
 * ("party playlist": Play party playlist · Playlist · krish). Theirs among them are found by whose.
 * @returns {{id:number, play:number, name:string, type:string, by:string}[]}  id: its Play button's
 */
export function searchRows(screen) {
  const elements = screen?.elements || [];
  const rows = [];
  for (let i = 0; i < elements.length; i++) {
    const row = elements[i];
    if (row.role !== 'row' || !tidy(row.label)) continue;
    const name = tidy(row.label);
    let play = null;
    let type = '';
    let by = '';
    for (let j = i + 1; j < elements.length && j < i + 16; j++) {
      const element = elements[j];
      if (element.role === 'row' || (typeof element.depth === 'number' && typeof row.depth === 'number' && element.depth <= row.depth)) break;
      const label = tidy(element.label);
      if (element.role === 'button' && !element.disabled && label.toLowerCase() === `play ${name}`.toLowerCase()) play = element.id;
      else if (element.role === 'text' && TYPES[label.toLowerCase()] && !type) type = TYPES[label.toLowerCase()];
      else if (element.role === 'link' && label && label !== name && tidy(element.in) === name && !by) by = label;
    }
    if (play !== null && type && by) rows.push({ id: play, play, name, type, by });
  }
  return rows;
}

/**
 * Whose the library is: the name most of its own lists are by (not Spotify's own, not the mixes made for them).
 * '' when it can't be told.
 */
export function libraryOwner(rows) {
  const counts = new Map();
  for (const row of rows) {
    if (row.madeFor || !row.by || /^spotify$/i.test(row.by) || /\bsongs?$/i.test(row.by)) continue;
    counts.set(row.by, (counts.get(row.by) || 0) + 1);
  }
  const [best] = [...counts.entries()].sort((a, b) => b[1] - a[1]);
  if (!best) return '';
  const made = rows.find((row) => row.madeFor && row.by);
  return made && counts.has(made.by) ? made.by : best[0];
}

/**
 * The user's earlier answer for this "my …", from the lines the task came with ("my relax playlist: Relax / upbeat
 * (yours)"): by the same telling words, however it was put. '' when there's none.
 * @param {string[]} lines  ways.js lines
 * @param {{words:string[], kind:string}} own  ownedPhrase's
 */
export function keptFor(lines, own) {
  if (!own) return '';
  const want = [...own.words].sort().join(' ');
  for (const line of Array.isArray(lines) ? lines : []) {
    const at = String(line).indexOf(':');
    if (at <= 0) continue;
    const about = ownedPhrase(String(line).slice(0, at).replace(/^(?:which|what)\s+/i, 'my ').replace(/^(?!my\s)/i, 'my '));
    if (!about) continue;
    if (own.kind && about.kind && about.kind !== own.kind) continue;
    if ([...about.words].sort().join(' ') !== want) continue;
    const choice = tidy(String(line).slice(at + 1)).replace(/\s*\((?:yours|theirs|mine|the user['’]s)\)\s*$/i, '').trim();
    if (choice) return choice;
  }
  return '';
}

/** How alike two words are, 0 to 1: one edit in five letters still counts ("relax", "relaks"). */
function alike(a, b) {
  if (a === b) return 1;
  const rows = Array.from({ length: a.length + 1 }, (_, i) => [i]);
  for (let j = 1; j <= b.length; j++) rows[0][j] = j;
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) rows[i][j] = Math.min(rows[i - 1][j] + 1, rows[i][j - 1] + 1, rows[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
  }
  return 1 - rows[a.length][b.length] / Math.max(a.length, b.length);
}

/** How well a said word is in a name's words: itself 1; its start or a longer form ("relax", "relaxing") 0.9; near 0.7. */
function wordFit(word, names) {
  let best = 0;
  for (const name of names) {
    if (name === word) return 1;
    if (Math.min(name.length, word.length) >= 4 && (name.startsWith(word) || word.startsWith(name))) best = Math.max(best, 0.9);
    else if (word.length >= 4 && alike(word, name) >= 0.8) best = Math.max(best, 0.7);
  }
  return best;
}

/** At least this is a fit good enough to play without asking. */
export const SURE = 0.75;
/** A sure fit is the one meant when the next is this far behind it. */
export const CLEAR = 0.15;
/** Below this, it's no fit worth offering. */
export const CLOSE = 0.3;

/** The same name, however punctuated; one of only emoji or signs ("🔥") is the same only as itself. */
const same = (a, b) => {
  const [x, y] = [words(a).join(' '), words(b).join(' ')];
  return x || y ? x === y : tidy(a).toLowerCase() === tidy(b).toLowerCase();
};

/**
 * Each of the user's things, scored for how well it is the one meant, best first: their kept answer for it is it;
 * else how many of the said words its name has (most of the score), and how few others (the rest). Another's list
 * they keep in their library counts for less than their own; one of another kind than said, not at all.
 * @param {{name:string, type?:string, by?:string, madeFor?:boolean}[]} items
 * @param {{words:string[], kind:string}} own
 * @param {{kept?:string, owner?:string}} [more]
 * @returns {{item:object, score:number}[]}
 */
export function rankOwn(items, own, { kept = '', owner = '' } = {}) {
  const ranked = [];
  const seen = new Set();
  for (const item of items) {
    // One list, though the library and a search both show it.
    const key = `${item.name}\u0000${item.by || ''}`;
    if (seen.has(key)) continue;
    seen.add(key);
    // Spotify's own lists in their library (a daylist, their Top Songs) are made for them: theirs too.
    const theirs = !owner || item.madeFor || !item.by || item.by === owner || /^spotify$/i.test(item.by);
    let score;
    if (kept && same(item.name, kept)) score = 1;
    else if (own.kind === 'liked') score = /^liked songs$/i.test(item.name) ? 1 : 0;
    else if (own.kind && item.type && own.kind !== item.type) score = 0;
    else if (!own.words.length) score = 0.5;
    else {
      const names = words(item.name);
      const fits = own.words.map((word) => wordFit(word, names));
      const cover = fits.reduce((sum, fit) => sum + fit, 0) / own.words.length;
      const meaningful = names.filter((word) => !FILLER.has(word) && !KINDS[word]);
      const telling = meaningful.length ? meaningful.filter((name) => own.words.some((word) => wordFit(word, [name]) > 0)).length / meaningful.length : 0;
      score = cover > 0 ? 0.85 * cover + 0.15 * telling : 0;
      // No playlist or album said: "play my girl" may be the song "My Girl", so a word or two in common is no fit.
      // Only a name said whole is (theirs called "Daylist", for "play my daylist").
      if (!own.kind && !(cover >= 0.9 && telling === 1)) score = Math.min(score, CLOSE - 0.01);
    }
    ranked.push({ item, score: Math.round(score * (theirs ? 1 : 0.8) * 1000) / 1000 });
  }
  return ranked.sort((a, b) => b.score - a.score);
}

/**
 * What to do with the ranking: play the one, when it's sure and clear of the rest; else ask, with the likeliest of
 * theirs (the sure ones, or the closest) to choose from. `closest` is empty when nothing of theirs comes near.
 * @param {{item:object, score:number}[]} ranked  rankOwn's
 * @returns {{play:object}|{ask:true, sure:boolean, closest:object[]}}
 */
export function decideOwn(ranked) {
  const [top, next] = ranked;
  if (top && top.score >= SURE && (!next || next.score < SURE || top.score === 1 && next.score < 1 || top.score - next.score >= CLEAR)) return { play: top.item };
  const sure = ranked.filter((entry) => entry.score >= SURE);
  if (sure.length > 1) return { ask: true, sure: true, closest: sure.slice(0, 3).map((entry) => entry.item) };
  return { ask: true, sure: false, closest: ranked.filter((entry) => entry.score >= CLOSE).slice(0, 2).map((entry) => entry.item) };
}

/** Its name and kind, as said: "the relax playlist", "a relax and chill playlist", "your liked songs". */
function spoken(own) {
  if (own.kind === 'liked') return 'your liked songs';
  const named = words(own.named).filter((word) => !KINDS[word] && word !== 'my').join(' ');
  const kind = own.kind || 'one';
  return named ? `“${named}” ${kind}` : kind;
}

/** What Spotify's search is asked for, when it comes to that: what they said, less "my". */
export const searchWords = (own) => tidy(own.named);

/** The choice that searches instead: never kept as their answer for it. */
export const SEARCH_CHOICE = 'Search Spotify';

const YES = /^(?:yes|yeah|yep|yup|ya|sure|ok|okay|alright|all right|please|do it|go ahead|sounds good|that one|yes please|sure thing|play it|yeah play it|go for it)$/;
const NO = /^(?:no|nope|nah|not now|neither|none|none of them|no thanks|no thank you|never ?mind|cancel|stop|skip|forget it|don ?t|leave it|nothing)$/;

/**
 * An answer to the question, as what to do: a yes is its first choice (the likeliest, first); a no, or none, nothing;
 * else the words said, for whoever asked to make what they can of. 2026-12-15 review: a bare "yes" or "nope" came
 * back as its own words, searched for and played.
 * @param {string|null} answer  as chosen() gave it: an option's own words, or the user's
 * @param {string[]} options
 * @returns {{choice:string}|{none:true}|{words:string}}
 */
export function readAnswer(answer, options) {
  const said = words(answer).join(' ').replace(/^(?:um|uh|oh|well)\s+/, '');
  if (!said) return { none: true };
  const offered = options.find((option) => option === answer);
  if (offered) return offered === 'No' ? { none: true } : { choice: offered };
  if (NO.test(said)) return { none: true };
  if (YES.test(said)) return options.length && options[0] !== 'No' ? { choice: options[0] } : { none: true };
  return { words: String(answer).trim() };
}

/**
 * The question, short: what isn't there, and what is.
 * @returns {{question:string, options:string[]}}
 */
export function ownQuestion(own, decided) {
  const names = decided.closest.map((item) => item.name);
  if (decided.sure) return { question: `Which of yours: ${list(names)}`, options: [...names, SEARCH_CHOICE] };
  if (!names.length) return { question: `I don’t see a ${spoken(own)} in your library. Search Spotify for it`, options: [SEARCH_CHOICE, 'No'] };
  return { question: `No ${spoken(own)} in your library. Play ${list(names)}, or search Spotify`, options: [...names, SEARCH_CHOICE] };
}

const list = (names) => (names.length <= 1 ? names.join('') : `${names.slice(0, -1).join(', ')} or ${names[names.length - 1]}`);

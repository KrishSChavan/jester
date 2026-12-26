/**
 * Pictures and videos he found, as one card: a row of small pictures to look at, a video to play, on the Mac's window,
 * its small viewer (viewer.js), his website and the iPhone app (home/gallery.js draws it in all of them). The user,
 * 2026-12-25: "so that jester … can pull images and find me videos (youtube or others) and show them to me in his
 * MacOS or iOS apps"; a few to choose from, played inside Jester on a tap or by "play the second one".
 *
 * A card holds addresses and other people's titles, never a picture itself: it's kept with the chat, and sent whole
 * to every page the chat is on. The player's address isn't kept either: the page makes it from which video it is.
 */
import { randomBytes } from 'node:crypto';
import { pictureAddress, sourceAddress } from './research-sources.js';
import { secretIn } from './vault-memory.js';

export const GALLERY_MOST = 12;
const PICTURE_MOST = 2048;
/** What each site's videos are known by: the page makes its player's address from these alone. */
const VIDEO_IDS = Object.freeze({ youtube: /^[\w-]{11}$/, vimeo: /^\d{5,12}$/, dailymotion: /^[a-z\d]{5,12}$/i, tiktok: /^\d{15,22}$/ });
const plain = (value, most) => (typeof value === 'string' ? value.replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2060-\u2069\ufeff]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, most) : '');

/** What's here when it's words, and nothing when it's anything else: a list of one reads as its one, and isn't it. */
const string = (value) => (typeof value === 'string' ? value : '');

/** A whole picture's address: as pictureAddress (https, no private host), but as long as sites really make them. */
function wholePicture(value) {
  if (typeof value !== 'string' || !value || value.length > PICTURE_MOST) return '';
  const cut = value.indexOf('?');
  // The same rules, asked of the address without its (often very long) query, which changes none of them.
  const base = cut < 0 ? value : value.slice(0, cut);
  if (/[\u0000-\u001f\u007f\s]/.test(value) || !pictureAddress(base)) return pictureAddress(value) || '';
  return value;
}

/**
 * A gallery as it's kept and shown: every piece checked by its own shape, and nothing else let through. `n` is the
 * number it's asked for by, kept when one before it is dropped, so "the second one" is the one they saw.
 * @returns {{kind:'gallery', id:string, of:'pictures'|'videos', query:string, items:object[]}|null}
 */
export function galleryCardOf(card) {
  if (card?.kind !== 'gallery' || !['pictures', 'videos'].includes(card.of) || !/^g-[a-z\d]{6,24}$/.test(string(card.id))) return null;
  const items = [];
  const numbers = new Set();
  for (const [i, item] of (Array.isArray(card.items) ? card.items : []).slice(0, GALLERY_MOST).entries()) {
    const n = Number.isInteger(item?.n) && item.n >= 1 && item.n <= GALLERY_MOST ? item.n : i + 1;
    const url = sourceAddress(item?.url)?.href || '';
    const thumb = pictureAddress(item?.thumb) || '';
    if (!url || numbers.has(n) || (card.of === 'pictures' && !thumb)) continue;
    const title = plain(item.title, 160);
    const site = plain(item.site, 60) || new URL(url).hostname.replace(/^www\./, '');
    const one = { n, url, title: title && !secretIn(title) ? title : site, site, ...(thumb ? { thumb } : {}) };
    if (card.of === 'pictures') {
      const image = wholePicture(item.image);
      if (image) one.image = image;
    } else {
      // Another site's: no player here, so it opens where it is.
      if (Object.hasOwn(VIDEO_IDS, string(item.from)) && VIDEO_IDS[item.from].test(string(item.video))) Object.assign(one, { from: item.from, video: item.video });
      const channel = plain(item.channel, 80);
      const length = /^(?:\d{1,2}:)?\d{1,2}:\d{2}$/.test(string(item.length)) ? item.length : '';
      Object.assign(one, { ...(channel && !secretIn(channel) ? { channel } : {}), ...(length ? { length } : {}), ...(item.live === true ? { live: true } : {}) });
    }
    numbers.add(n);
    items.push(one);
  }
  return items.length ? { kind: 'gallery', id: card.id, of: card.of, query: plain(card.query, 120), items } : null;
}

/** A new one has this many: a few to choose from, whole on the screen at once in his window at its smallest. */
export const GALLERY_NEW = 6;

/** A new gallery of what a search found (web-search.js pictures, videos), or null when none of it can be shown. */
export function makeGallery(of, query, found) {
  const site = (url) => {
    try {
      return new URL(url).hostname.replace(/^www\./, '');
    } catch {
      return '';
    }
  };
  const items = (Array.isArray(found) ? found : []).slice(0, GALLERY_NEW).map((one, i) => ({ ...one, n: i + 1, site: one?.from === 'youtube' ? 'YouTube' : site(one?.url) }));
  return galleryCardOf({ kind: 'gallery', id: `g-${randomBytes(6).toString('hex')}`, of, query, items });
}

const ORDER = ['first', 'second', 'third', 'fourth', 'fifth', 'sixth', 'seventh', 'eighth', 'ninth', 'tenth', 'eleventh', 'twelfth'];
const COUNT = ['one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve'];
const TH = `${ORDER.join('|')}|last|\\d{1,2}(?:st|nd|rd|th)`;
const NUM = `${COUNT.join('|')}|\\d{1,2}`;
const THING = '(?:one|video|clip|picture|pic|photo|image|result|option)';
const VIDEO = '(?:video|clip|youtube video)';
const PICTURE = '(?:picture|pic|photo|image)s?';
function numberOf(word, count) {
  const said = word.toLowerCase();
  if (said === 'last') return count;
  const at = Math.max(ORDER.indexOf(said), COUNT.indexOf(said));
  return at >= 0 ? at + 1 : parseInt(said, 10);
}

/** Which of them a sentence names by its number alone: its own words for a picture or video, never "one" or "result". */
const NAMED = /\b(?:video|clip|picture|pic|photo|image)\b/;
/** A picture or video by any word of its own, or what they're shown in. */
const ITS_NOUN = /\b(?:videos?|clips?|pictures?|pics?|photos?|images?|viewer|player|gallery)\b/;
/** Said of something with a word of its own ("close the video"), rather than "it" or "that". */
export const namesGallery = (text) => ITS_NOUN.test(String(text ?? '').toLowerCase());

/**
 * What's asked of the pictures or videos in front of the user, by plain rules, so it's done at once and with no
 * model: null when it isn't about them. Whole sentences only: "play the second one", never "play the second Matrix".
 * @param {string} text
 * @param {{of:'pictures'|'videos', count:number, open:boolean, large?:boolean, latest?:boolean}} seen  the gallery last
 *   shown. open: it's up now, large or as the small viewer's row; large: one of it is, so there's something to pause;
 *   latest: nothing's been said since that wasn't about it, so "it" and "the second one" can only mean these;
 *   loose: taken for these all the same, by which one it is; aside: put beside an answer nobody asked pictures for, so
 *   "the second one" is as likely the second thing he said; music: they've asked something of their music since, so
 *   "skip" and "pause" are its
 * @returns {{op:'open'|'close'|'pause'|'play'|'next'|'back'|'bigger', n?:number}|null}
 */
export function viewerAsked(text, { of, count, open, large = open, latest = true, loose = false, aside = false, music = false }) {
  const said = String(text ?? '').toLowerCase().replace(/[’]/g, '\'').replace(/[.!?,]+/g, ' ').replace(/\s+/g, ' ').trim()
    .replace(/^(?:(?:hey|ok|okay|now|and|then|so|um|uh|yeah|yes|no|actually|jester|please|can you|could you|would you|can i|could i|can we|will you|let's|just|go ahead and) )+/, '').replace(/(?: (?:please|now|for me|jester|instead|then|again|thanks|thank you))+$/, '').trim()
    // As speech is written down: "number to", "video #2".
    .replace(new RegExp(`\\b(number|${THING}) (to|too|won)$`), (_, noun, word) => `${noun} ${word === 'won' ? 'one' : 'two'}`).replace(/(?:^|(?<= ))(?:#|no )(?=\d{1,2}$)/, 'number ');
  if (!said || said.length > 70) return null;
  const video = of === 'videos';
  const verb = '(?:play(?: me)?|show(?: me)?|open|watch|start|put on|pull up|bring up|see|let me see|let me watch|i want to see|i want to watch|enlarge|zoom in on|go to|try)';
  const which = new RegExp(`^(${verb} )?(?:the |that )?(?:(${TH}) ${THING}|(?:number|${THING}|${THING} number) (${NUM})|(${TH}))$`).exec(said);
  // Said with no verb ("number two"), it's an answer to what he's just shown; and with nothing up and other things
  // talked of since, "the first one" may be an email of the three he's just read out.
  const named = ITS_NOUN.test(said);
  // "The second picture", with videos up: some other pictures.
  if (which && (video ? /\b(?:picture|pic|photo|image)\b/ : /\b(?:video|clip)\b/).test(said)) return null;
  const these = latest || loose;
  if (which && (which[1] || (these && !which[4])) && (large || these || NAMED.test(said)) && (!aside || large || NAMED.test(said))) return { op: 'open', n: numberOf(which[2] || which[3] || which[4], count) };
  // "Play 2", but not "play 22", which is a song.
  const bare = video && these && new RegExp(`^(?:play|watch) (${NUM})$`).exec(said);
  if (bare && bare[1] !== 'one' && numberOf(bare[1], count) <= count) return { op: 'open', n: numberOf(bare[1], count) };
  if (video && new RegExp(`^(?:play|watch|start) (?:it|that|this|(?:that|this) (?:one|${VIDEO})|(?:the )?${VIDEO})$`).test(said)) return large && (named || !music) ? { op: 'play' } : latest || (open && named) ? { op: 'open', n: 1 } : null;
  if (!open) return null;
  const it = `(?:it|that|this|them|those|these|(?:(?:the|that|this|those|these) )?(?:${VIDEO}s?|${PICTURE}|(?:video )?(?:viewer|player)|gallery))`;
  if (new RegExp(`^(?:close|dismiss|get rid of|take down|put away) ${it}$`).test(said) || new RegExp(`^(?:take|put) ${it} (?:down|away)$`).test(said)) return { op: 'close' };
  // "It" to be turned off, hidden or cleared may be a lamp or a window, once other things have been talked of. (And
  // "turn it down" is always how loud.)
  if ((named || latest) && (new RegExp(`^(?:hide|turn off|exit|clear) ${it}$`).test(said) || new RegExp(`^turn ${it} off$`).test(said))) return { op: 'close' };
  if (video && (named || latest || (large && !music)) && new RegExp(`^(?:stop|end) (?:playing )?${it}$`).test(said)) return { op: 'close' };
  // Only the row's up: nothing's playing, so what's left is about whatever else is.
  if (!large) return null;
  if (/^(?:make (?:it|that|this) (?:bigger|larger)|bigger|full ?screen|make (?:it|that|this) full ?screen|expand (?:it|that|this))$/.test(said)) return { op: 'bigger' };
  // They've asked for music since: "skip" and "pause" are the music's, and only "pause the video" is this one's.
  if (music && !named) return null;
  if (video && said === 'stop playing') return { op: 'close' };
  if (new RegExp(`^(?:next|next (?:one|${VIDEO}|${PICTURE})|(?:play|watch) next|(?:go to|play|show(?: me)?) the next(?: ${THING})?|skip(?: (?:it|this|that|this one|that one))?)$`).test(said)) return { op: 'next' };
  if (new RegExp(`^(?:previous|back|go back|previous (?:one|${VIDEO}|${PICTURE})|(?:go to|play|show(?: me)?) the previous(?: ${THING})?|the one before)$`).test(said)) return { op: 'back' };
  if (video && new RegExp(`^(?:pause|hold)(?: ${it})?$`).test(said)) return { op: 'pause' };
  if (video && new RegExp(`^(?:resume|unpause|continue|play|keep playing|continue playing|start again)(?: ${it})?$`).test(said)) return { op: 'play' };
  return null;
}

/** Places of the user's own, or to work in: pictures and videos there aren't the internet's. */
const PLACES = '(?:photos|finder|preview|chrome|safari|firefox|browser|spotify|notes?|mail|gmail|e?mails?|messages|canvas|hulu|netflix|disney(?: ?plus)?|peacock|desktop|downloads?|documents?|folders?|screen|page|website|tabs?|tv|television|roku|projector|phone|iphone|ipad|mac|macbook|computer|laptop|drive|google drive|dropbox|icloud|apps?|library|albums?|camera roll|instagram|facebook|snapchat|whatsapp)';
const SEEN_COMMAND = /^\s*(?:(?:search (?:the web|the internet|online|youtube|google) for|find|show|search for|look up|look for|get|pull up|bring up|play|put on)\s+(?:me\s+)?)((?:[\p{L}\d'’-]+\s+){0,4}?)(videos?|clips?|pictures?|photos?|images?|pics?)\s+(of|about|on|for|showing|explaining)\s+(.+?)[\s.?!]*$/isu;
const THEIRS = /\b(?:my|our|mine|ours|his|her|their)\b/i;
const IN_A_PLACE = new RegExp(`\\b(?:in|on|from|inside|using|with|to)\\s+(?:(?:the|this|that|google|apple)\\s+)?${PLACES}\\b|\\b(?:this|that)\\s+${PLACES}\\b`, 'i');
/** A second thing to do with them: that's a task, and a search would only do the first half of it. */
const AND_THEN = /(?:,|\band\b|\bthen\b)\s*(?:then\s+)?(?:send|text|e?mail|save|download|put|open|post|share|delete|move|upload|copy|print|add|make|set|play|close|tell|write|pick|choose|attach)\b/i;
/**
 * "find videos of …", "show me pictures of …", as a model without tools hands it on: what to search the internet for,
 * or null when it isn't one, or is about the user's own, somewhere of theirs, or one step of something longer.
 * @returns {{of:'pictures'|'videos', query:string}|null}
 */
export function seenCommand(text) {
  const asked = SEEN_COMMAND.exec(String(text ?? ''));
  if (!asked) return null;
  const [whole, before, noun, link, query] = asked;
  if (THEIRS.test(`${before} ${query}`) || AND_THEN.test(whole) || IN_A_PLACE.test(`${link} ${query}`)) return null;
  // How they're to be is part of the search ("cute", "slow motion"); how many isn't.
  const kind = before.replace(/\b(?:some|a|an|the|few|couple|of|good|me|any|more|youtube|videos?)\b/gi, ' ').replace(/\s+/g, ' ').trim();
  return { of: /^(?:video|clip)/i.test(noun) ? 'videos' : 'pictures', query: `${kind ? `${kind} ` : ''}${query}`.trim() };
}

/** How long after they were shown "play the second one" still means these. */
export const GALLERY_LIVES_MS = 15 * 60_000;
/** How long a row nobody's opened one of is left alone by pictures that come unasked: it stays up until its × is pressed. */
const GALLERY_KEPT_MS = 5 * 60_000;

/**
 * The gallery last shown and whether one of it is up, and what's asked of it: done where the user's looking.
 * @param {object} deps
 * @param {(asked:{op:string, card:object, n?:number}) => Promise<{ok:boolean, text?:string}>} deps.send  to the screen
 *   being used (main.js galleryTo); ok only when that screen said it did it
 */
export function createGalleries({ send, now = Date.now, log = () => undefined }) {
  /** card; at: when it was last anything to them; open, large, latest, aside, music: see viewerAsked. */
  let last = null;
  /** Pictures put beside an answer while the videos they'd asked for were still theirs to choose from, or the other way. */
  let beside = null;
  const swap = () => ([last, beside] = [beside, last]);
  const recent = () => (last && (last.open || now() - last.at < GALLERY_LIVES_MS) ? last : null);

  /**
   * Done, or why not, in words he can say. `gone`: the screen it was up on gave no word, or said nothing's up; `grid`:
   * only its row is. Either way "pause" and "next" weren't about it, and are for whatever else they'd mean.
   */
  async function act({ op, n, of }) {
    // The other of the two, by what it's called: that's the one meant from here on. (`of` '': his model, not saying which.)
    const other = beside && now() - beside.at < GALLERY_LIVES_MS;
    if (op === 'open' && of === '' && recent() && other) return { ok: false, text: 'They have both videos and pictures of yours to choose from: say which of the two it is (`of`).' };
    if (op === 'open' && of && recent()?.card.of !== of && other && beside.card.of === of) swap();
    const shown = recent();
    if (!shown) return { ok: false, gone: true, text: 'There are no pictures or videos up to do that with.' };
    const { card } = shown;
    const what = card.of === 'videos' ? 'video' : 'picture';
    if (op === 'open' && !card.items.some((item) => item.n === n)) return { ok: false, text: `There are only ${card.items.length} of them.` };
    const done = await Promise.resolve().then(() => send({ op, card, ...(n ? { n } : {}) })).catch((err) => {
      log('gallery: couldn’t be asked of the screen:', err?.message || err);
      return null;
    });
    if (done?.grid) {
      shown.large = false;
      return { ok: false, grid: true, text: `None of the ${card.of} is open yet.` };
    }
    // No word from the screen it was up on (his window reloaded, the phone put away): it isn't up any more, or "pause"
    // and "next" would be taken for it from then on.
    const gone = !done?.ok && !done?.text;
    if (gone) shown.open = shown.large = false;
    if (!done?.ok) return { ok: false, ...(gone ? { gone } : {}), text: done?.text || (op === 'open' ? `I couldn’t get the ${what} up on a screen here.` : `There’s no ${what} open on this screen now.`) };
    if (op === 'close') shown.open = shown.large = false;
    else if (op === 'open' || op === 'play') {
      shown.open = shown.large = true;
      // One up at a time.
      if (beside) beside.open = beside.large = false;
    }
    Object.assign(shown, { at: now(), music: false });
    return { ok: true, text: done.text || '' };
  }

  return {
    /**
     * Just found: what "the second one" means from now on. `aside`: put beside an answer, unasked. Then what they had
     * asked for stays what's meant, and these are only meant by name ("the second picture").
     */
    found(card, { aside = false } = {}) {
      const one = { card, at: now(), open: false, large: false, latest: true, aside };
      if (aside && recent() && last.card.of !== card.of) beside = one;
      else if (!(aside && last?.large)) [last, beside] = [one, null];
    },
    /** One of it's open, or its row came up lately: nothing goes over it that they didn't ask for. */
    get busy() {
      return !!last && (last.large || (last.open && now() - last.at < GALLERY_KEPT_MS));
    },
    /**
     * A screen's own word: one's been opened by a tap, or its × pressed. Only of the last found, or an older one opened
     * again. `large` false: it's only its row that's up (the small viewer's).
     */
    told({ id, open, large = true, card = null }) {
      const up = open === true;
      if (up && beside?.card.id === id) swap();
      if (last?.card.id === id) Object.assign(last, { open: up, large: up && large, at: now(), music: false });
      else if (up && card) [last, beside] = [{ card, at: now(), open: true, large, latest: true }, null];
    },
    /** Something's been said that isn't about them: "it" and "the first one" may be anything's now. `music`: it was about theirs. */
    turned({ music = false } = {}) {
      for (const one of [last, beside]) if (one) one.latest = false;
      if (last && music) last.music = true;
    },
    get current() {
      return recent()?.card || null;
    },
    get open() {
      return !!recent()?.open;
    },
    /**
     * @param {{loose?:boolean}} [options]  loose: taken for them though other things have been said since, for a model
     *   that has no way to say which it was
     * @returns {{op:string, n?:number, of?:string}|null}  of: when it's the other of two that are theirs to choose from
     */
    asked(text, { loose = false } = {}) {
      const shown = recent();
      const by = (one) => viewerAsked(text, { of: one.card.of, count: one.card.items.at(-1).n, open: one.open, large: one.large, latest: one.latest, aside: !!one.aside, music: !!one.music, loose });
      const seen = shown ? by(shown) : null;
      if (seen || !shown || !beside || now() - beside.at >= GALLERY_LIVES_MS) return seen;
      const other = by(beside);
      return other?.op === 'open' ? { ...other, of: beside.card.of } : null;
    },
    act
  };
}

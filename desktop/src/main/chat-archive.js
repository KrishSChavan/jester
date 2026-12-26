/**
 * Chats: every conversation that's over, word for word, kept for the window's
 * Chats panel, where one can be read again or carried on (conversation-log.js
 * restore). Kept until deleted (the user, 2026-12-06: "have the cloud instance
 * store the chats", choosing forever over the week they'd been kept), unless
 * Settings › Memory says for how long. recollections.js keeps what the model is
 * told of them, a sentence each, which becomes each chat's title here once the
 * model has written it. A line holding what looks like a password, a card
 * number or a key is kept as only that it did.
 *
 * A chat is known by the id its lines carry (conversation-log.js `chat`): one
 * carried on and over again replaces what was kept of it.
 *
 * The same chats are kept on his server and on each Mac linked to it, so they can
 * be read on the Mac with the server out of reach (chat-sync.js): each chat has a
 * version (when it ended, how many lines, when it was titled), and a chat deleted
 * is remembered as gone, so a copy elsewhere is deleted too rather than brought back.
 */

import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { secretIn } from './vault-memory.js';
import { didLines } from '../../../jester-extension/src/common/done-so-far.js';
import { pictureAddress, sourceAddress, sourcesOf } from './research-sources.js';
import { galleryCardOf } from './gallery.js';

/** Kept until deleted, unless Settings › Memory says otherwise (keptMsOf). */
export const CHATS_KEPT_MS = Infinity;
/** How long chats may be kept, in days, as Settings › Memory offers it: 0 is until they're deleted. */
export const KEEP_DAYS = Object.freeze([0, 365, 30, 7]);
export const keptMsOf = (days) => (KEEP_DAYS.includes(Number(days)) && Number(days) > 0 ? Number(days) * 24 * 60 * 60 * 1000 : Infinity);
/** At most this many chats, and lines in each: years of talking are fewer (about 25 chats a week, 2 KB each). */
const MOST = 100_000;
/** Chats deleted, remembered as gone (their ids), at most. */
const MOST_GONE = 50_000;
const MOST_LINES = 600;
const MOST_CHARS = 4000;
const TITLE_CHARS = 300;
/** Before a chat has its sentence, its title is how it opened. */
const OPENING_CHARS = 120;

const said = (entry) => String(entry?.text ?? '').trim();
const yours = (entry) => entry?.who === 'you';
/**
 * A secret given across two lines: a line that names one and stops, then the user's next short line. The user's
 * line hands it over ("my PIN is", "wifi password:"); his asks for it ("What's the wifi password?"). A question of
 * the user's ("how do I reset my password?") gives nothing, nor does a secret's name in passing ("my car keys").
 */
const ANSWER_WORDS = 4;
const SECRETS = [
  [String.raw`(?:pass(?:word|code|phrase)|passwd|pwd?)s?`, 'a password'],
  [String.raw`pins?(?:\s+(?:number|code))?`, 'a PIN'],
  [String.raw`(?:security|access|door|gate|alarm|lock|promo|verification|login)?\s*codes?`, 'a code'],
  [String.raw`(?:api|secret|license|licence|product)?\s*keys?`, 'a key']
];
const HANDS_OVER = SECRETS.map(([name, kind]) => [new RegExp(String.raw`\b${name}\s*(?:is|are|was|:|=)\s*$`, 'i'), kind]);
const ASKS_FOR = SECRETS.map(([name, kind]) => [new RegExp(String.raw`\b${name}\W*$`, 'i'), kind]);
const QUESTION = /\?\s*$|^\W*(?:what|who|whose|when|where|why|how|which|do|does|did|can|could|would|will|should|is|are)\b/i;

/** A line as it's kept: one that looks like a secret, only that it was there; one kept so already, as it is. */
function keptLine(entry, fallbackAt, { follows = '' } = {}) {
  const text = said(entry).slice(0, MOST_CHARS);
  const ms = Date.parse(entry?.at);
  const at = new Date(Number.isFinite(ms) ? ms : fallbackAt).toISOString();
  const who = entry?.who === 'jester' ? 'jester' : 'you';
  if (entry?.hidden) return { who, text, at, hidden: true };
  const short = text.split(/\s+/).filter(Boolean).length <= ANSWER_WORDS;
  const secret = secretIn(text) || (who === 'you' && short ? follows : '');
  const sources = secret ? [] : sourcesOf(entry?.sources);
  const cards = secret ? [] : keptCards(entry?.cards);
  // Kept too: that it held someone else's words (a calendar's titles), so a chat picked up again is as careful.
  return { who, text: secret ? `Left out: this held ${secret}.` : text, at, ...(secret ? { hidden: true } : {}), ...(!secret && keptCard(entry?.card) ? { card: keptCard(entry.card) } : {}), ...(cards.length ? { cards } : {}), ...(sources.length ? { sources } : {}), ...(entry?.untrusted ? { untrusted: true } : {}), ...(who === 'jester' && entry?.unasked ? { unasked: true } : {}), ...(entry?.google ? { google: true } : {}), ...(who === 'jester' && entry?.cut ? { cut: true } : {}), ...(entry?.forgot ? { forgot: true } : {}) };
}

/**
 * A card as a chat that's over keeps it: a question that was waiting is no longer (nobody can answer it from Chats),
 * so it's kept as gone, unless it was answered.
 */
function keptCard(card) {
  const kept = cardOf(card);
  return kept?.kind === 'ok' && kept.status === 'open' ? { ...kept, status: 'gone' } : kept;
}
const keptCards = (cards) => cardsOf(cards).map(keptCard).filter(Boolean);

/** The most cards a line has besides its own `card` (the phone's row: the user, 2026-12-07). */
export const MOST_CARDS = 6;

/** Plain words from a card: no control characters, nor the invisible ones that turn text round, cut short. */
const plainText = (value, most) => (typeof value === 'string' ? value.replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2060-\u2069\ufeff]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, most) : '');
/** A number a card shows, whole; undefined for anything that isn't one. */
const whole = (value) => (typeof value === 'number' && Number.isFinite(value) ? Math.round(value) : undefined);
const defined = (object) => Object.fromEntries(Object.entries(object).filter(([, value]) => value !== undefined && value !== ''));

/** The tools he did in a turn (conversation.js toolCard): a row each, how it went in a few words. */
function toolCardOf(card) {
  const items = (Array.isArray(card.items) ? card.items : []).slice(0, MOST_CARDS).map((item) => {
    const tool = typeof item?.tool === 'string' && /^[a-z][a-z_]{0,39}$/.test(item.tool) ? item.tool : '';
    const label = plainText(item?.label, 80);
    if (!tool || !label || secretIn(label)) return null;
    const text = plainText(item?.text, 140);
    const go = ['controls', 'tasks'].includes(item?.go) ? item.go : '';
    // What a task that stopped part way got done (done-so-far.js): kept with it, so a chat carried on still says
    // chatgpt.com was opened (2026-12-15), not only that it stopped.
    const did = item?.ok === false ? didLines(item?.did).filter((line) => !secretIn(line)) : [];
    return { tool, label, ok: item?.ok !== false, ...(text && !secretIn(text) ? { text } : {}), ...(did.length ? { did } : {}), ...(go ? { go } : {}) };
  }).filter(Boolean);
  return items.length ? { kind: 'tool', items } : null;
}

/** The weather for a day he was asked about (weather.js weatherCard): numbers, whole, and a few words. */
function weatherCardOf(card) {
  const place = plainText(card.place, 80);
  const day = typeof card.day === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(card.day) ? card.day : '';
  if (!day) return null;
  const nowOf = (now) => (now && typeof now === 'object' ? defined({ temp: whole(now.temp), feels: whole(now.feels), code: whole(now.code), wind: whole(now.wind), humidity: whole(now.humidity) }) : null);
  const now = nowOf(card.now);
  const hours = (Array.isArray(card.hours) ? card.hours : []).slice(0, 8).map((hour) => {
    const t = plainText(hour?.t, 10);
    return t && whole(hour?.temp) !== undefined ? defined({ t, temp: whole(hour.temp), chance: whole(hour.chance), code: whole(hour.code) }) : null;
  }).filter(Boolean);
  return defined({ kind: 'weather', place, day, label: plainText(card.label, 20), ...(now && Object.keys(now).length ? { now } : {}),
    high: whole(card.high), low: whole(card.low), chance: whole(card.chance), wind: whole(card.wind), code: whole(card.code),
    summary: plainText(card.summary, 140), units: card.units === 'C' ? 'C' : 'F', ...(hours.length ? { hours } : {}) });
}

/** A question waiting on the user's OK or choice (main.js showAsking): its id, its words, and the ways to answer. */
function okCardOf(card) {
  const id = typeof card.id === 'string' && /^[A-Za-z0-9_.:-]{1,80}$/.test(card.id) ? card.id : '';
  const question = plainText(card.question, 300);
  if (!id || !question) return null;
  const options = (Array.isArray(card.options) ? card.options : []).map((option) => plainText(option, 80)).filter(Boolean).slice(0, 4);
  const status = ['open', 'answered', 'gone'].includes(card.status) ? card.status : 'gone';
  const answer = status === 'answered' ? plainText(card.answer, 200) : '';
  return { kind: 'ok', id, question, options, status, ...(answer && !secretIn(answer) ? { answer } : {}) };
}

/** A calendar event he mentioned: when, and where, and its page if it has one (https only). */
function eventCardOf(card) {
  const title = plainText(card.title, 200);
  const start = typeof card.start === 'number' && Number.isFinite(card.start) ? card.start : NaN;
  if (!title || !Number.isFinite(start)) return null;
  const end = typeof card.end === 'number' && Number.isFinite(card.end) && card.end >= start ? card.end : undefined;
  const address = sourceAddress(card.url);
  const where = plainText(card.where, 200);
  return { kind: 'event', title, start, ...(end !== undefined ? { end } : {}), ...(card.allDay === true ? { allDay: true } : {}),
    ...(where ? { where } : {}), ...(address && address.protocol === 'https:' ? { url: address.href } : {}) };
}

/**
 * What's playing on the Mac (now-playing.js, the phone's music card): which app, the song, who it's by and its album,
 * the album's picture (https only), whether it's playing, how far in and how long (seconds), the volume, when it was
 * read (`at`), and which of the user's computers it's on (`mac`, a device id), for the card's buttons to go back to.
 */
function mediaCardOf(card) {
  const app = card.app === 'spotify' || card.app === 'music' ? card.app : '';
  const title = plainText(card.title, 200);
  const state = ['playing', 'paused', 'stopped'].includes(card.state) ? card.state : '';
  if (!app || !title || !state || secretIn(title)) return null;
  const seconds = (value) => (typeof value === 'number' && Number.isFinite(value) && value >= 0 && value < 1e6 ? Math.round(value * 10) / 10 : undefined);
  const duration = seconds(card.duration);
  const position = seconds(card.position);
  const volume = typeof card.volume === 'number' && Number.isFinite(card.volume) ? Math.max(0, Math.min(100, Math.round(card.volume))) : undefined;
  const art = pictureAddress(card.art);
  const mac = typeof card.mac === 'string' && ID.test(card.mac) ? card.mac : '';
  const at = typeof card.at === 'number' && Number.isFinite(card.at) && card.at > 0 ? Math.round(card.at) : undefined;
  return defined({ kind: 'media', app, title, artist: plainText(card.artist, 200), album: plainText(card.album, 200), ...(art ? { art } : {}), state,
    position: position !== undefined && duration ? Math.min(position, duration) : position, duration: duration || undefined, volume, at, mac });
}

/** A line's other cards (`cards`), as they're kept: each as cardOf keeps it, at most MOST_CARDS. */
export function cardsOf(cards) {
  return (Array.isArray(cards) ? cards : []).slice(0, MOST_CARDS * 2).map(cardOf).filter(Boolean).slice(0, MOST_CARDS);
}

/** A line's card as it's kept: what it's of and where to find it, each a short string, and nothing else. */
export function cardOf(card) {
  if (!card || typeof card !== 'object') return null;
  if (card.kind === 'tool') return toolCardOf(card);
  if (card.kind === 'weather') return weatherCardOf(card);
  if (card.kind === 'ok') return okCardOf(card);
  if (card.kind === 'event') return eventCardOf(card);
  if (card.kind === 'media') return mediaCardOf(card);
  if (card.kind === 'gallery') return galleryCardOf(card);
  if (!['task', 'note', 'remembered', 'brief', 'mail', 'messages', 'offers'].includes(card.kind)) return null;
  // Work he offered (offers.js): only which ones, by id. What they are, and how each went, is main's to say.
  const ids = (value) => (Array.isArray(value) ? value.filter((id) => typeof id === 'string' && id && id.length <= 80).slice(0, 3) : []);
  if (card.kind === 'offers') return ids(card.ids).length ? { kind: 'offers', ids: ids(card.ids) } : null;
  const short = (value, most) => (typeof value === 'string' && value ? value.slice(0, most) : undefined);
  const kept = { kind: card.kind, id: short(card.id, card.kind === 'brief' ? 160 : 40), type: short(card.type, 12), text: short(card.text, 200), title: short(card.title, 120), rel: short(card.rel, 300), snippet: short(card.snippet, 160) };
  // Briefing snapshots keep their detailed coverage notes as well as facts;
  // legacy cards and mail retain the compact representation they had before.
  const snapshot = card.kind === 'brief' && typeof card.id === 'string' && !!card.id;
  // Texts that came in (messages/index.js): who, and with "read the whole message" what, for his window only.
  const lines = (card.kind === 'brief' || card.kind === 'mail' || card.kind === 'messages') && Array.isArray(card.lines) ? card.lines.filter((line) => typeof line === 'string' && line).slice(0, snapshot ? 24 : 8).map((line) => line.slice(0, snapshot ? 2000 : 160)) : [];
  const items = card.kind === 'brief' ? briefingItemsOf(card.items) : [];
  const status = card.kind === 'brief' && ['ready', 'offered', 'reading', 'read', 'later', 'dismissed', 'replaced'].includes(card.status) ? card.status : '';
  return { ...Object.fromEntries(Object.entries(kept).filter(([, value]) => value !== undefined)), ...(lines.length ? { lines } : {}),
    ...(items.length ? { items } : {}), ...(card.kind === 'brief' && typeof card.offer === 'boolean' ? { offer: card.offer } : {}), ...(status ? { status } : {}),
    ...(card.kind === 'mail' && ids(card.offerIds).length ? { offerIds: ids(card.offerIds) } : {}) };
}

/** Briefing links are displayed from stored metadata; clicks still resolve the
 * authoritative item in main by its briefing and item IDs. A subscription feed
 * is never a destination, even when its private token lives in the path. */
export function briefingItemsOf(value) {
  if (!Array.isArray(value)) return [];
  const seen = new Set();
  const text = (value, max) => typeof value === 'string' ? value.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '').trim().slice(0, max) : '';
  const items = [];
  for (const item of value.slice(0, 100)) {
    if (!item || !['event', 'task', 'mail', 'page', 'activity'].includes(item.kind)) continue;
    const id = text(item.id, 160), title = text(item.title, 200), detail = text(item.detail, 3000);
    if (!id || !title || seen.has(id) || secretIn(String(item.title || '')) || secretIn(String(item.detail || ''))) continue;
    seen.add(id);
    const address = sourceAddress(item.url);
    const url = address && !/\.ics(?:$|[?#])|\/calendar\/ical\/|\/private[-/]/i.test(address.href) ? address.href : '';
    const source = text(item.source, 160);
    const taskId = text(item.taskId, 160);
    const mailId = text(item.mailId, 128);
    items.push({ kind: item.kind, id, title, ...(detail ? { detail } : {}),
      ...(Number.isFinite(item.start) ? { start: item.start } : {}), ...(Number.isFinite(item.end) ? { end: item.end } : {}),
      ...(url ? { url } : {}), ...(source && !secretIn(source) ? { source } : {}),
      ...(item.kind === 'task' && taskId ? { taskId } : {}), ...(item.kind === 'mail' && /^[a-f0-9]+$/i.test(mailId) ? { mailId } : {}) });
    if (items.length >= 40) break;
  }
  return items;
}

/** The secret a line leaves the user's next line to give: '' for none. */
function leavesToGive(entry) {
  const text = String(entry?.text ?? '').trim();
  if (entry?.hidden) return '';
  if (entry?.who === 'jester') return ASKS_FOR.find(([pattern]) => pattern.test(text))?.[1] || '';
  if (QUESTION.test(text)) return '';
  return HANDS_OVER.find(([pattern]) => pattern.test(text))?.[1] || '';
}

function opening(lines) {
  const first = lines.find((line) => yours(line) && !line.hidden) || lines.find((line) => !line.hidden);
  const text = first ? first.text.replace(/\s+/g, ' ') : 'A chat';
  return text.length > OPENING_CHARS ? `${text.slice(0, OPENING_CHARS - 1).trimEnd()}…` : text;
}

/** A chat's version: later ended, more lines, or titled later is newer. */
export const versionOf = (chat) => `${Number(chat?.endedAt) || 0}.${Array.isArray(chat?.lines) ? chat.lines.length : 0}.${Number(chat?.titledAt) || 0}`;
const parts = (version) => String(version || '0.0.0').split('.').map((part) => Number(part) || 0);
/** Whether version `a` is newer than `b`. */
export function newerVersion(a, b) {
  const [x, y] = [parts(a), parts(b)];
  for (let i = 0; i < 3; i += 1) if (x[i] !== y[i]) return x[i] > y[i];
  return false;
}

const ID = /^[A-Za-z0-9_.:-]{1,80}$/;
/**
 * A whole chat from elsewhere (another computer's copy, chat-sync.js), as it may be kept: its own shape and nothing
 * more, each line as keptLine would leave it. Null when it isn't one.
 */
export function checkedChat(chat) {
  if (!chat || typeof chat !== 'object' || !ID.test(String(chat.id ?? '')) || !Array.isArray(chat.lines) || !chat.lines.length) return null;
  const endedAt = Number(chat.endedAt);
  if (!Number.isFinite(endedAt)) return null;
  const lines = chat.lines.slice(-MOST_LINES).map((line) => {
    const text = typeof line?.text === 'string' ? line.text.slice(0, MOST_CHARS) : '';
    const at = Number.isFinite(Date.parse(line?.at)) ? new Date(Date.parse(line.at)).toISOString() : new Date(endedAt).toISOString();
    const who = line?.who === 'jester' ? 'jester' : 'you';
    if (line?.hidden) return { who, text, at, hidden: true };
    // What looks like a secret is left out here too, whatever the other copy did.
    const secret = secretIn(text);
    if (secret) return { who, text: `Left out: this held ${secret}.`, at, hidden: true };
    const sources = sourcesOf(line?.sources);
    const cards = keptCards(line?.cards);
    return { who, text, at, ...(keptCard(line?.card) ? { card: keptCard(line.card) } : {}), ...(cards.length ? { cards } : {}), ...(sources.length ? { sources } : {}), ...(line?.untrusted ? { untrusted: true } : {}), ...(who === 'jester' && line?.unasked === true ? { unasked: true } : {}), ...(line?.google === true ? { google: true } : {}), ...(who === 'jester' && line?.cut === true ? { cut: true } : {}), ...(line?.forgot === true ? { forgot: true } : {}) };
  });
  const title = typeof chat.title === 'string' ? chat.title.replace(/\s+/g, ' ').trim().slice(0, TITLE_CHARS) : '';
  const device = typeof chat.device === 'string' ? chat.device.slice(0, 80) : '';
  const startedAt = Number(chat.startedAt);
  return {
    id: String(chat.id),
    startedAt: Number.isFinite(startedAt) ? startedAt : Date.parse(lines[0].at),
    endedAt,
    title: title && !secretIn(title) ? title : '',
    ...(Number.isFinite(Number(chat.titledAt)) && Number(chat.titledAt) > 0 ? { titledAt: Number(chat.titledAt) } : {}),
    lines,
    ...(device ? { device } : {})
  };
}

/**
 * @param {object} options
 * @param {string} options.file
 * @param {() => number} [options.now]
 * @param {() => string} [options.newId]  for a chat whose lines carry none (a log from before chats were kept)
 * @param {() => number} [options.keptMs]  how long a chat's kept after it ends (Settings › Memory): Infinity, until deleted
 * @param {(changed:{kept:string[], gone:string[]}) => void} [options.onChanged]  chats kept or changed, and gone: for
 *   copies kept elsewhere (chat-sync.js)
 * @param {(...parts:any[]) => void} [options.log]
 */
export function createChatArchive({ file, now = Date.now, newId = randomUUID, keptMs = () => CHATS_KEPT_MS, onChanged = () => undefined, log = () => undefined }) {
  /** Oldest first: {id, startedAt, endedAt, title, titledAt?, lines:{who, text, at, hidden?}[], device?} */
  let chats = [];
  /** Chats deleted (or past how long they're kept): id → when. A copy elsewhere is deleted, never brought back. */
  let gone = new Map();

  function write() {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    // Written beside it and swapped in: a crash never leaves half a file.
    const next = `${file}.tmp`;
    fs.writeFileSync(next, `${JSON.stringify({ chats, gone: [...gone] }, null, 2)}\n`, { mode: 0o600 });
    fs.renameSync(next, file);
  }
  const saved = (what) => {
    try {
      write();
      return true;
    } catch (err) {
      log(`couldn’t ${what}:`, err.message);
      return false;
    }
  };
  const changed = (kept = [], away = []) => {
    if (!kept.length && !away.length) return;
    try {
      onChanged({ kept, gone: away });
    } catch (err) {
      log('chats: telling of a change failed:', err.message);
    }
  };

  try {
    const stored = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (Array.isArray(stored?.chats)) chats = stored.chats.filter((chat) => chat?.id && Array.isArray(chat.lines)).map((chat) => ({
      ...chat,
      lines: chat.lines.map(({ sources, ...line }) => {
        const kept = line.hidden ? [] : sourcesOf(sources);
        return { ...line, ...(kept.length ? { sources: kept } : {}) };
      })
    }));
    if (Array.isArray(stored?.gone)) gone = new Map(stored.gone.filter((pair) => Array.isArray(pair) && typeof pair[0] === 'string').map(([id, at]) => [id, Number(at) || 0]));
  } catch {
    /* none yet, or not ours: start with nothing */
  }

  /** Remembered as gone, the oldest forgotten past the most kept. */
  function bury(ids) {
    const at = now();
    for (const id of ids) {
      gone.delete(id);
      gone.set(id, at);
    }
    while (gone.size > MOST_GONE) gone.delete(gone.keys().next().value);
  }

  /** What's past how long chats are kept goes, remembered as gone. @returns {string[]} the ids that went */
  function fresh() {
    const kept = keptMs();
    const limit = Number.isFinite(kept) ? now() - kept : -Infinity;
    const old = chats.filter((chat) => chat.endedAt < limit).map((chat) => chat.id);
    const over = chats.length - old.length > MOST ? chats.filter((chat) => chat.endedAt >= limit).slice(0, chats.length - old.length - MOST).map((chat) => chat.id) : [];
    const away = [...old, ...over];
    if (!away.length) return [];
    const leaving = new Set(away);
    chats = chats.filter((chat) => !leaving.has(chat.id));
    bury(away);
    return away;
  }
  /** Past how long they're kept: gone now, written, and told. @returns {boolean} whether anything went */
  function expire() {
    const away = fresh();
    if (!away.length) return false;
    saved('drop old chats');
    changed([], away);
    return true;
  }

  expire();

  const lastOf = (chat) => Date.parse(chat.lines.at(-1)?.at) || chat.endedAt;
  const summary = ({ id, startedAt, endedAt, title, lines, device }) => ({
    id,
    // The devices it was on, where there's more than one (sessions.js).
    ...(device ? { device } : {}),
    startedAt,
    endedAt,
    // When the last thing was said: what the list goes by.
    lastAt: Date.parse(lines.at(-1)?.at) || endedAt,
    title: title || opening(lines),
    lines: lines.length
  });
  const newest = () => [...chats].sort((a, b) => lastOf(b) - lastOf(a));
  const copy = (chat) => JSON.parse(JSON.stringify(chat));

  return {
    /**
     * A conversation that's over, kept; one carried on replaces what was kept of it, title and all until the model
     * sums it up again. Nothing the user said, nothing kept.
     * @param {{who:string, text:string, at:string, chat?:string}[]} entries
     * @returns {string} the chat's id, or '' when nothing was kept
     */
    /**
     * What he read in their Google account, gone from the chats kept (Google's rules for AI tools, the user's choice
     * 2026-12-08): lines older than `olderThan`, or all of them when they've signed out. The line stays, as that it
     * was there; its words, cards and links go.
     * @returns {number} lines let go
     */
    forgetGoogle({ olderThan = 0 } = {}) {
      const limit = now() - olderThan;
      let gone = 0;
      const touched = new Set();
      for (const chat of chats) {
        for (const line of chat.lines) {
          if (line?.google !== true || (olderThan && Date.parse(line.at) > limit)) continue;
          line.text = 'Something from your Google account was here. It isn’t kept any more.';
          delete line.card;
          delete line.cards;
          delete line.sources;
          delete line.google;
          line.hidden = true;
          gone += 1;
          touched.add(chat.id);
        }
      }
      if (gone) {
        saved('let go of Google lines');
        changed([...touched], []);
        log(`chats: ${gone} line${gone === 1 ? '' : 's'} from their Google account let go`);
      }
      return gone;
    },
    keep(entries, { device = '' } = {}) {
      const list = (Array.isArray(entries) ? entries : []).filter(said);
      if (!list.some(yours)) return '';
      const id = String(list.find((entry) => entry.chat)?.chat || newId());
      const at = now();
      // A secret given across two lines: its name, then (after his "Go on", perhaps) the user's next short line.
      // The user's own line settles it either way; one of his that asks for nothing leaves it as it was.
      let follows = '';
      const lines = list.slice(-MOST_LINES).map((entry) => {
        const line = keptLine(entry, at, { follows });
        if (line.who === 'you') follows = leavesToGive(entry);
        else follows = leavesToGive(entry) || follows;
        return line;
      });
      const old = chats.find((chat) => chat.id === id);
      const away = fresh();
      chats = chats.filter((chat) => chat.id !== id);
      // A chat kept again after it was deleted (picked up from a window that still showed it) is wanted after all.
      gone.delete(id);
      const on = String(device || old?.device || '').slice(0, 80);
      chats.push({ id, startedAt: Date.parse(lines[0].at), endedAt: at, title: old?.title || '', lines, ...(on ? { device: on } : {}) });
      saved('keep a chat');
      changed([id], away);
      return id;
    },
    /** Its sentence, from recollections.js, once the model has written it. */
    titled(id, title) {
      const chat = chats.find((item) => item.id === id);
      const text = String(title ?? '').replace(/\s+/g, ' ').trim().slice(0, TITLE_CHARS);
      if (!chat || !text || chat.title === text) return;
      chat.title = text;
      chat.titledAt = Math.max(now(), (chat.titledAt || 0) + 1);
      saved('title a chat');
      changed([id]);
    },
    /** Newest first by when the last thing was said in each, as the Chats screen dates them; without their lines. */
    list() {
      expire();
      return newest().map(summary);
    },
    /**
     * A page of them for the Chats screen, newest first: up to `limit`, said in before `before` (the last one's lastAt,
     * for the next page). `more`: there are older ones.
     */
    page({ limit = 100, before = Infinity, except = [] } = {}) {
      expire();
      const skip = new Set(except);
      const older = newest().filter((chat) => !skip.has(chat.id) && lastOf(chat) < before);
      const most = Math.max(1, Math.min(500, Number(limit) || 100));
      return { chats: older.slice(0, most).map(summary), more: older.length > most };
    },
    /** Whether a chat's still kept: not deleted, forgotten, or past how long they're kept. */
    has(id) {
      const chat = chats.find((item) => item.id === id);
      const kept = keptMs();
      return !!chat && (!Number.isFinite(kept) || chat.endedAt >= now() - kept);
    },
    /** What's past how long they're kept goes now, rather than when next read. @returns {boolean} whether anything went */
    sweep: () => expire(),
    /** One chat, lines and all, or null once it's gone. */
    get(id) {
      expire();
      const chat = chats.find((item) => item.id === id);
      return chat ? { ...summary(chat), lines: chat.lines.map(({ sources, ...line }) => {
        const kept = line.hidden ? [] : sourcesOf(sources);
        return { ...line, ...(kept.length ? { sources: kept } : {}) };
      }) } : null;
    },
    /**
     * What the user said or typed since `since`, in their own words, in every chat but `except`: what a short request now
     * may be the short way of saying (asked-before.js).
     * @returns {{text:string, at:number}[]}
     */
    theirWords({ since = 0, except = '' } = {}) {
      expire();
      return chats
        .filter((chat) => chat.id !== except && chat.endedAt >= since)
        .flatMap((chat) => chat.lines.filter((line) => yours(line) && !line.hidden).map((line) => ({ text: said(line), at: Date.parse(line.at) })))
        .filter((line) => line.at >= since);
    },
    /** @returns {boolean} whether there was one */
    remove(id) {
      const before = chats.length;
      chats = chats.filter((chat) => chat.id !== id);
      if (chats.length === before) return false;
      bury([id]);
      saved('delete a chat');
      changed([], [id]);
      return true;
    },
    clear() {
      const away = chats.map((chat) => chat.id);
      chats = [];
      bury(away);
      saved('clear the chats');
      changed([], away);
    },

    // What's kept, for the copy on another computer (chat-sync.js).

    /** Every chat's version, and what's been deleted. */
    digest() {
      expire();
      return { have: Object.fromEntries(chats.map((chat) => [chat.id, versionOf(chat)])), gone: [...gone.keys()] };
    },
    /** Whole chats, as kept, for another computer's copy. */
    full(ids) {
      const wanted = new Set(ids);
      return chats.filter((chat) => wanted.has(chat.id)).map(copy);
    },
    /** Whether a chat was deleted here. */
    wasDeleted: (id) => gone.has(id),
    /**
     * Whole chats from another computer's copy: each kept where it's newer than what's here, never one deleted here.
     * @returns {string[]} the ids kept
     */
    merge(incoming) {
      const kept = [];
      for (const raw of Array.isArray(incoming) ? incoming : []) {
        const chat = checkedChat(raw);
        if (!chat || gone.has(chat.id)) continue;
        const here = chats.find((item) => item.id === chat.id);
        if (here && !newerVersion(versionOf(chat), versionOf(here))) continue;
        chats = chats.filter((item) => item.id !== chat.id);
        chats.push(chat);
        kept.push(chat.id);
      }
      if (!kept.length) return kept;
      chats.sort((a, b) => a.endedAt - b.endedAt);
      const away = fresh();
      saved('keep chats from elsewhere');
      changed(kept.filter((id) => !away.includes(id)), away);
      return kept;
    },
    /** Chats deleted elsewhere: deleted here too, and remembered as gone. @returns {string[]} the ids that were here */
    forgetIds(ids) {
      const leaving = new Set((Array.isArray(ids) ? ids : []).filter((id) => typeof id === 'string' && ID.test(id)));
      if (!leaving.size) return [];
      const here = chats.filter((chat) => leaving.has(chat.id)).map((chat) => chat.id);
      const newly = [...leaving].filter((id) => !gone.has(id));
      chats = chats.filter((chat) => !leaving.has(chat.id));
      if (!here.length && !newly.length) return [];
      bury(newly);
      saved('delete chats deleted elsewhere');
      changed([], here);
      return here;
    }
  };
}

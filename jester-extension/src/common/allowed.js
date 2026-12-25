/**
 * What the user has allowed before, so that they aren't asked it again (the user, 2026-12-25: "keep track of things
 * that were allowed in the past and won't need to be allowed again").
 *
 * Kept with the settings (`allowedBefore`), so there's one list for the Mac, the server and the phone, which Settings
 * shows and can take from. Each is one narrow thing: a site opened, one box typed in, one search, one switch turned one way, one app opened. Never kept, whatever was said: a message, a post, a
 * purchase, a deletion, a sign-out, a command in a terminal, a setting that keeps the computer safe. A yes to one of
 * those is to what it said that time, and the next one says something else. Nor any Submit: a yes to that stands while
 * its task does, on its page (agent-play.js coveredBy). Those who judge a step (agent-play.js, agent/actions.js,
 * agent/phone-loop.js) give a `keep` only for what may be; with none, a yes is for once.
 */
import { namesSite, registeredName } from './game.js';

export const ALLOWED_MOST = 200;
const KINDS = new Set(['open', 'press', 'type', 'go', 'set', 'app', 'tool']);
/** What of it may be as long as this in all: it goes over the link to the server as one setting (settings-sync.js). */
const MOST_JSON = 48 * 1024;
const tidy = (text, most) => String(text ?? '').replace(/[\s\u0000-\u001f]+/g, ' ').trim().slice(0, most);

/** One thing that may be kept: its kind, what makes it that very thing, and how it's shown. */
export function keepOf(kind, parts, text) {
  const all = parts.map((part) => tidy(part, 160).toLowerCase());
  if (!KINDS.has(kind) || all.some((part) => !part)) return null;
  return { key: JSON.stringify([kind, ...all]), text: tidy(text, 140) };
}
/** One that came over a link or out of storage, checked; null when it isn't one. */
export function checkedKeep(keep) {
  if (!keep || typeof keep.key !== 'string' || keep.key.length > 700 || typeof keep.text !== 'string' || !keep.text.trim()) return null;
  try {
    const [kind, ...parts] = JSON.parse(keep.key);
    return KINDS.has(kind) && parts.length && parts.every((part) => typeof part === 'string' && part) ? { key: keep.key, text: tidy(keep.text, 140) } : null;
  } catch {
    return null;
  }
}

/** A site opened: only at an address that carries nothing with it, as one a page made up might. */
export function openKeep(address) {
  try {
    const url = new URL(address);
    if (!/^https?:$/.test(url.protocol) || url.username || url.password || url.search || url.hash || url.pathname.length > 120 || /[@=]|%40/.test(url.pathname)) return null;
    const host = url.hostname.replace(/^www\./, '');
    return keepOf('open', [host], `Open ${host}`);
  } catch {
    return null;
  }
}
export const appKeep = (app) => keepOf('app', [app], `Open ${tidy(app, 60)}`);

/** Settings that keep a computer or a phone, or what's theirs, safe: asked about every time. */
export const GUARDS = /\b(?:pass ?words?|passcode|log ?in|touch id|face id|firewall|filevault|encrypt\w*|privacy|security|protection|lockdown|stolen|find my|sharing|remote|admin\w*|users?|accounts?|apple id|icloud|backups?|updates?|screen recording|accessibility|full disk|microphone|camera|contacts|photos|location|tracking|allow|erase|reset|delete|remove|vpn|proxy|lock|sleep|time machine|developer|notifications?)\b/i;

/**
 * Another app's tool, kept only when what it does is small whatever it's given: a light, the volume, what's playing, by
 * a name every word of which is known; or something looked up. One name says too little of the rest ("set_visibility",
 * "find_and_replace"): the review, 2026-12-25.
 */
const DOES = /^(?:turn|set|toggle|play|pause|resume|stop|next|previous|skip|mute|unmute|dim|brighten|start|adjust|change)$/;
const TO = /^(?:lights?|lamps?|bulbs?|brightness|colou?rs?|volume|sound|audio|media|music|songs?|tracks?|playlists?|playback|player|speakers?|tv|television|fans?|timers?|blinds?|curtains?|shades?|position|on|off|up|down|all|hass|home|assistant|the|a|to)$/;
const LOOKS = /^(?:search|find|list|get|check|view|read|fetch|lookup|count|describe|preview|calculate|convert|translate)$/;
const WEIGHTY = /^(?:and|or|then|replace|send|sent|reply|respond|forward|post|publish|messages?|emails?|mail|sms|share|sharing|buy|purchase|orders?|pay|payments?|checkout|book|bid|transfer|deletes?|remove|trash|clear|reset|close|cancel|archive|merge|push|deploy|apply|execute|run|sql|eval|update|write|edit|move|create|add|insert|upload|download|passwords?|secrets?|tokens?|keys?|credentials?|accounts?|url|urls|browser|page|script|command)$/;
const DOORS = /\b(?:doors?|(?:un)?lock(?:s|ed|ing)?|garage|gates?|entry|entrance|alarm|security|oven|stove|heater|heating|furnace|siren|valve|pump)\b|https?:/i;
/** What a home does by itself at one word: a script or a scene may be named for anything, and do anything. */
const RUNS = /\b(?:scripts?|automations?|scenes?|routines?|buttons?|shortcuts?|notify|text|call|order|pizza)\b/i;
/** What's turned a little more or less, which makes it no other thing. */
const AMOUNT = /^(?:brightness|volume|level|colou?r|position|percent(?:age)?|step|amount)/i;
/** What a tool is used on: all the words it's given, but how much. */
function usedOn(args) {
  const found = [];
  const walk = (value, name) => {
    if (AMOUNT.test(name)) return;
    if (value && typeof value === 'object') for (const [key, one] of Object.entries(value).sort(([a], [b]) => (a < b ? -1 : 1))) walk(one, Array.isArray(value) ? name : key);
    else if (typeof value === 'string' && value.trim()) found.push(value.trim());
    else if (typeof value === 'number' && /id$/i.test(name)) found.push(String(value));
  };
  walk(args, '');
  return found.join(', ');
}
export function toolKeep({ id, name, tool, destructive = false }, args = {}) {
  const split = (text) => String(text ?? '').replace(/([a-z\d])([A-Z])/g, '$1 $2').toLowerCase().split(/[^a-z\d]+/).filter(Boolean);
  const own = new Set([...split(id), ...split(name)]);
  const words = split(tool);
  const said = words.filter((word) => !own.has(word) || DOES.test(word) || LOOKS.test(word));
  const small = said.some((word) => DOES.test(word)) && said.every((word) => DOES.test(word) || TO.test(word));
  if (destructive || DOORS.test(words.join(' ')) || !(small || (LOOKS.test(said[0] || '') && !words.some((word) => WEIGHTY.test(word))))) return null;
  let given = '';
  try { given = JSON.stringify(args) || ''; } catch { return null; }
  const plain = given.replace(/[_.-]/g, ' ');
  if (given.length > 400 || DOORS.test(plain)) return null;
  if (!small) return keepOf('tool', [id, tool], `Use ${name} to ${words.join(' ')}`);
  // A yes to the kitchen's light is to that one: "turn on" is also how a text is sent, or a pizza ordered, by a script.
  const on = usedOn(args);
  if (on.length > 100 || RUNS.test(plain) || split(on).some((word) => WEIGHTY.test(word))) return null;
  return keepOf('tool', [id, tool, ...(on ? [on] : [])], `Use ${name} to ${words.join(' ')}${on ? `: ${on}` : ''}`);
}

/**
 * The list as it's stored, checked: what's allowed, and (`gone`) what was and has been taken back, so that a Mac that
 * was away when it was doesn't bring it in again (mergeAllowed). In one order whatever it came in, the newest first.
 */
export function storedAllowed(stored) {
  const latest = new Map();
  for (const one of Array.isArray(stored) ? stored : []) {
    const checked = checkedKeep(one);
    if (!checked) continue;
    const next = { ...checked, at: Number.isFinite(one.at) ? one.at : 0, ...(one.gone === true ? { gone: true } : {}) };
    const was = latest.get(next.key);
    // Taken back and allowed in the same instant: taken back.
    if (!was || next.at > was.at || (next.at === was.at && next.gone && !was.gone)) latest.set(next.key, next);
  }
  let here = 0;
  let gone = 0;
  let size = 0;
  return [...latest.values()].sort((a, b) => b.at - a.at || (a.key < b.key ? -1 : 1))
    .filter((one) => (one.gone ? ++gone <= ALLOWED_MOST / 2 : ++here <= ALLOWED_MOST) && (size += JSON.stringify(one).length + 1) <= MOST_JSON);
}
/** Two lists of the same things, kept in two places: the newest word on each. */
export const mergeAllowed = (one, other) => storedAllowed([...(Array.isArray(one) ? one : []), ...(Array.isArray(other) ? other : [])]);
/** What's allowed now: the newest first. */
export const allowedList = (stored) => storedAllowed(stored).filter((one) => !one.gone);
export const isAllowed = (stored, keep) => !!checkedKeep(keep) && allowedList(stored).some(({ key }) => key === keep.key);
/** The list with this in it; the same list when it's there already. */
export function withAllowed(stored, keep, at = Date.now()) {
  const list = storedAllowed(stored);
  const checked = checkedKeep(keep);
  const was = checked && list.find(({ key }) => key === checked.key);
  return !checked || (was && !was.gone) ? list : storedAllowed([{ ...checked, at: Math.max(at, (was?.at || 0) + 1) }, ...list]);
}
/** The list with these taken back, by their keys. */
export function withoutKeys(stored, keys, at = Date.now()) {
  const goes = new Set(keys);
  return storedAllowed(storedAllowed(stored).map((one) => (goes.has(one.key) && !one.gone ? { ...one, at: Math.max(at, one.at + 1), gone: true } : one)));
}
const SMALL = new Set(['the', 'a', 'an', 'my', 'me', 'to', 'on', 'in', 'of', 'for', 'and', 'you', 'open', 'opening', 'press', 'pressing', 'type', 'typing', 'turn', 'turning', 'allowed', 'allow', 'ask', 'asking', 'again', 'before', 'permission', 'site', 'website', 'page', 'app', 'button', 'com']);
const wordsIn = (text) => (tidy(text, 300).toLowerCase().replace(/https?:\/\//g, '').replace(/\bwww\./g, '').match(/[\p{L}\p{N}][\p{L}\p{N}.-]*/gu) || []).map((word) => word.replace(/[.-]+$/, '')).filter(Boolean);
/** The list without what these words are about ("the New York Times", "opening nytimes.com"), and what went. */
export function withoutAllowed(stored, words, at = Date.now()) {
  const wanted = wordsIn(words).filter((word) => !SMALL.has(word));
  const gone = !wanted.length ? [] : allowedList(stored).filter((one) => {
    const [kind, ...parts] = JSON.parse(one.key);
    if (kind === 'open' && (!['', 'loose'].includes(namesSite(registeredName(parts[0]), words)) || registeredName(parts[0]) === wanted.join(''))) return true;
    // Whole words of it: "x.com" isn't in "netflix.com".
    const has = new Set([...wordsIn(one.text), ...parts.map((part) => registeredName(part.split('/')[0]))]);
    return wanted.every((word) => has.has(word));
  });
  return { list: withoutKeys(stored, gone.map(({ key }) => key), at), gone };
}

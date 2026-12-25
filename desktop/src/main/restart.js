/**
 * Starting again when he's asked to: his server, his app on a Mac, or both (the user, 2026-12-24: "in the jester MacOS
 * and iOS app give me a button to be able to restart his server. Also give him the ability to restart himself (app and
 * server)").
 *
 * Asked for in four ways, and all of them come here: Settings › General (his website, so the iPhone app and the Mac's
 * window alike), the Mac's menu bar, the words themselves ("restart yourself", read here with no model, as a model
 * that's stuck is a reason to ask), and his own tool (mcp/tools.js restart_jester).
 *
 *   server   on his server, it quits and its service starts it again (setup.sh: Restart=always). A small update that's
 *            waiting is taken first (self-update.js lookQuick), so "restart" is also how he's brought up to date.
 *   mac      the app on a Mac, as its menu's Restart Jester does. From his server, that Mac is asked to (its hands' op
 *            'restart'); one from before 2026-12-24 can't be, and says so.
 *   iphone   his iPhone app starts its page again. iOS lets no app start itself again, and the page is all of him there.
 *   all      "restart yourself": his server and his app on the Mac.
 *
 * Something that would be lost by it (a task under way, a question waiting, an email being written) stops it once, and
 * is said, with "Still want me to restart?"; a yes to that, or "restart anyway", and it goes. But with a question of his
 * waiting he never asks that one on top of it: two of them open, and a "yes" (or a tap on Send, or a 👍) is as likely the
 * other's, which may send an email or buy something (2026-12-25, both reviews). Then only "restart anyway" does it, and
 * the question that's waiting is asked again. Being in a conversation never stops it: that's how it's asked for. Until
 * he's really going, "no, stop" calls it off.
 *
 * Asked aloud or typed, he says so first, and goes once that's been said; back, he says he's back, to the device it
 * was asked on. What to say is kept in `file` across the restart. A button needs none of that: it shows how it went.
 *
 * No Electron here: main.js hands in what quits, what's busy and who's there.
 */

import fs from 'node:fs';
import path from 'node:path';
import { timedWords } from './timed-words.js';

/** What can be started again. 'here': the app on the device it was asked on. */
export const RESTARTS = Object.freeze(['all', 'server', 'mac', 'iphone', 'here']);

/** How long a "restart anyway" still means what he'd just said was in the way. */
const ANYWAY_MS = 2 * 60_000;
/** His answer is let finish before he goes. Working it out, no longer than this: stuck is what a restart is for. */
const THINK_MOST_MS = 15_000;
/** Told to all the same ("yes", "restart anyway"), what he's at is what they've said may go: no longer than this. */
const THINK_ANYWAY_MS = 3000;
/** Saying it is let take longer: "what's on this week, and then restart yourself". */
const SPEAK_MOST_MS = 90_000;
/** Nor is he gone while they're saying something ("no, stop"), for this long: a television's never finished. */
const HEAR_MOST_MS = 6000;
/** Looks in a row with nothing being said, before he goes; and after they've said something, whose words take a moment to come. */
const CALM_LOOKS = 2;
const CALM_AFTER_WORDS = 6;
/** A button's reply is let reach its page before the line drops. */
const REPLY_MS = 400;
/** Back, he says so to who asked if they're there again within this; later it's no news. */
export const BACK_MS = 2 * 60_000;
/** An app that hasn't come back in this long isn't going to by itself. */
export const MAC_BACK_MS = 90_000;
/** Asked to start again, it's gone within this. */
const GOING_MS = 10_000;
/** Said he would, and something was in the way: this long after, he asks rather than goes. And this long, he waits to. */
const PUT_OFF_MS = 2 * 60_000;
const PUT_OFF_MOST_MS = 30 * 60_000;
const POLL_MS = 500;
/** What he asks when something's in the way: a yes to it is "restart anyway". */
const STILL = 'Still want me to restart?';
/** What he says instead with a question of his waiting: no second question over the first (above). */
const SAY_ANYWAY = 'Say “restart anyway” to restart all the same.';
const UPDATING = 'I’m part way through updating myself, and I’ll start again on my own once it’s in.';

const TAIL = '(?: (?:please|now|right now|for me|real quick|quickly|again|then|instead|jester|okay|ok|thanks|thank you))*';
const LEAD = '(?:(?:hey|ok|okay|yo|jester|please|just|now|alright|all right|and|so|yes|yeah|go ahead and|can you|could you|would you|will you|i need you to|i want you to|id like you to|you need to|you should|try to|lets|let us|do a) )*';
const VERB = '(?:restart|re start|reboot|re boot|relaunch)';
const MAC = '(?:mac|macbook|macbook pro|macbook air|imac|laptop|computer|desktop|pc)';
const PHONE = '(?:iphone|phone|ios|cell|cell phone)';
// Only words that name him. "The server", "this app", "the app on my Mac" and "restart both" are as often another
// server, the app in front, or the two timers he's just told them of (2026-12-25 review): those are his model's to
// place, which has the conversation, and restart_jester.
const YOURS = '(?:your|jesters|jester|the jester)';
const SELF = '(?:yourself|your self|jester|you)';
const PLACES = Object.freeze({
  server: `${YOURS} (?:own |cloud |whole )?(?:server|cloud)|yourself on (?:your|the) server`,
  mac: `${YOURS} ${MAC} app|${YOURS} app on (?:my|the|this) ${MAC}|${SELF} on (?:my|the|this) ${MAC}`,
  iphone: `${YOURS} ${PHONE} app|${YOURS} app on (?:my|the|this) ${PHONE}|${SELF} on (?:my|the|this) ${PHONE}`,
  here: `${YOURS} app`,
  all: `${SELF}|${SELF} (?:completely|fully|entirely|everywhere)|all of (?:yourself|you)`
});
const ONE = Object.entries(PLACES).map(([what, words]) => [what, new RegExp(`^(?:${words})$`)]);
const ASKED = new RegExp(`^${LEAD}${VERB} (.+?)( anyway| anyways)?${TAIL}$`);
const OFF_AND_ON = new RegExp(`^${LEAD}(?:turn|switch|shut) (?:yourself|${YOURS} (?:server|app)) (?:off|down) and (?:then )?(?:back )?on(?: again)?${TAIL}$`);
const ANYWAY = new RegExp(`^${LEAD}${VERB}(?: (?:it|yourself|the server|your server|the app|your app))? any ?ways?${TAIL}$`);
/** A yes to his "Still want me to restart?", however short: at least one of these words, and nothing but such words. */
const GO_ONE = /\b(?:yes|yeah|yep|yup|sure|ok|okay|alright|all right|absolutely|definitely|of course|please|sounds good|fine|i do|i still do|want you to|do it|do that|go|restart|reboot)\b/;
const GO = new RegExp(`^(?:(?:yes|yeah|yep|yup|sure|ok|okay|alright|all right|absolutely|definitely|of course|please|sounds good|thats fine|fine|i do|i still do|i (?:still )?want you to|im sure|i am sure|still|just|and|hey|jester|then) ?)*(?:(?:do it|do that|go for it|go ahead|go|please do|${VERB}(?: (?:it|yourself|them|both))?)(?:(?: and| please)* ${VERB}(?: (?:it|yourself))?)?)?(?: ?(?:any ?ways?|still|now|right now|please|then|jester|thanks|thank you))*$`);
const YES_LED = /^(?:(?:hey|jester) )*(?:yes|yeah|yep|yup|sure|ok|okay|alright|go ahead|do it)\b/;
/** And a no to it. ("Stop" and "cancel" alone are to what he said he's in the middle of: HALT.) */
const NO = /^(?:(?:no|nope|nah|well|oh|ok|okay|wait|actually|sorry|yeah|jester) )*(?:no|nope|nah|never ?mind|not now|not yet|dont|do not|leave it|forget it|cancel|stop|hold on|wait)(?: (?:restart|do it|do that|that|it|bother|yet|now))*(?: (?:its|thats|im|it is|that is))?(?: (?:ok|okay|fine|good|alright|all right|thanks|thank you|please|for now|then|jester|later))*$/;
/** Called off, once he's said he will. */
const CALLED_OFF = /^(?:(?:no|nope|nah|oh|wait|ok|okay|hey|jester|please|actually|sorry|hold on|hang on|never ?mind|yeah|just|and|uh|um|well|stop|cancel) )*(?:no|nope|nah|stop|cancel|abort|wait|hold on|hang on|never ?mind|dont|do not|not now|not yet|leave it|forget(?: it| about)?|scratch that|take that back|call it off)(?: (?:it|that|this|them|do|doing|restart|restarting|the restart|your restart|yourself|your server|your app|bother|now|please|yet|anymore|any more|jester|then|thanks|thank you|after all|for now))*$/;
/** "No, restart your server", with his app on its way: put right, not called off. */
const PUT_RIGHT = /^(?:(?:no|nope|nah|oh|wait|actually|sorry|i meant|i said|i mean|jester) )+/;
/** To stop, and nothing else said: whatever's at work. */
const HALT = /^(?:(?:no|oh|ok|okay|hey|jester|please|just|now|wait|so) )*(?:stop(?: (?:it|that|now|everything))?|cancel|abort|halt)(?: (?:stop|cancel|abort|halt|now|please|jester|then|already|right now))*$/;
/** A restart mentioned, and told not to: "I don't want you to restart", "never restart yourself while I'm working". */
const NOT_TO = /\b(?:(?:don['’]?t|do not|never|no need to)(?! (?:mind|know|care|think|worry)\b)(?: \w+){0,3}|(?:stop|cancel)(?: (?:the|that|your|this))?) (?:re-?start|re-?boot)(?!ed)/i;
/** A "don't" or a "never" that tells him nothing of the kind: "why don't you restart", "don't forget to", "you never restart when I ask". */
const NOT_A_NOT = /\b(?:why (?:don['’]?t|do not) (?:you|we|i)|how come you (?:don['’]?t|do not|never)|don['’]?t you (?:want|think|need|have)|(?:don['’]?t|do not|never) forget|(?:if|when|since|because|unless) you (?:don['’]?t|do not|never)|you never)\b/gi;
/** A restart mentioned at all, his line or theirs. */
const OF_RESTARTING = /\b(?:re ?(?:start|boot)(?:s|ed|ing)?|relaunch(?:es|ed|ing)?)\b/;
/** To restart something he's just spoken of ("yes, restart it"), which may be another thing altogether. */
const RESTART_IT = /\b(?:re ?(?:start|boot)|relaunch) (?:it|that|this|them|those|the)\b/;

/** Leave asked to send or buy something: what's in it ("about “Restarting the lab server”") isn't what's asked. */
const TO_SEND = /^(?:send|text|email|reply|message|post|tell|submit|buy|order|book|pay)\b/;
/** Whether a question of his is itself about restarting something. */
const asksOfRestarting = (label) => OF_RESTARTING.test(plain(label)) && !TO_SEND.test(plain(label));

const plain = (text) => String(text ?? '').toLowerCase().replace(/[‘’']/g, '').replace(/[^a-z0-9]+/g, ' ').trim();

const CLAUSES = /[,;:.!?]+|\b(?:and|then|but|so)\b/i;

/**
 * Told not to restart. Not when it's something else they're keeping out of it, in the same breath as asking: "restart
 * your server, but don't restart my Mac".
 */
function toldNot(text) {
  const said = String(text ?? '').replace(NOT_A_NOT, ' ');
  if (!NOT_TO.test(said)) return false;
  const clauses = said.split(CLAUSES).map((clause) => clause.trim()).filter(Boolean);
  /** What a clause has restarted: "my mac", or '' for him, or for nothing said. */
  const ofWhat = (clause) => (/\bre ?(?:start|boot)(?:ing)?\b ?(.*)$/.exec(plain(clause))?.[1] || '').replace(/^(?:it|you|yourself|that|this|anything|everything|again|now|yet|please|at all|just)\b.*$/, '').replace(/ (?:now|yet|please|too|either|though|again)$/, '').trim();
  const nots = clauses.filter((clause) => NOT_TO.test(clause)).map(ofWhat);
  const asks = clauses.filter((clause) => !NOT_TO.test(clause) && /\bre ?(?:start|boot)\b/.test(plain(clause))).map(ofWhat);
  return !asks.length || !nots.length || nots.some((what) => !what || asks.includes(what));
}

const placeOf = (words) => ONE.find(([, one]) => one.test(words))?.[0] || '';

/**
 * Asked, in so many words, to start himself again: what, and whether anyway; null when these words ask for anything
 * else. Only the whole of what's said counts, and only words that name him. "Restart my Mac" is the computer and
 * "restart the timer" the timer: neither is him, nor is "how do I restart your server?", nor "restart yourself at 3".
 * @param {string} text
 * @returns {{what:'all'|'server'|'mac'|'iphone'|'here', anyway:boolean}|null}
 */
export function restartAsked(text) {
  const said = plain(text);
  if (!said || said.length > 120) return null;
  if (OFF_AND_ON.test(said)) return { what: /\bserver\b/.test(said) ? 'server' : /\bapp\b/.test(said) ? 'here' : 'all', anyway: false };
  const match = ASKED.exec(said);
  if (!match) return null;
  const named = match[1].replace(/^both /, '');
  const anyway = !!match[2];
  const whole = placeOf(named);
  if (whole) return { what: whole, anyway };
  // Two of them: "your app and your server", "yourself and the server", "your server and the Mac app".
  const parts = named.split(' and ');
  if (parts.length !== 2 || !parts.some(placeOf)) return null;
  // Beside one that's his, the other may leave out whose it is.
  const each = parts.map((part) => placeOf(part) || placeOf(`your ${part.replace(/^the /, '')}`));
  if (each.some((what) => !what)) return null;
  const set = new Set(each.map((what) => (what === 'here' ? 'mac' : what)));
  if (set.has('all') || (set.has('server') && set.has('mac'))) return { what: 'all', anyway };
  return set.size === 1 ? { what: each[0], anyway } : null;
}

/** "Restart anyway", "just restart it anyway": an answer to him having said what's in the way, in the minutes after. */
export const anywayAsked = (text) => ANYWAY.test(plain(text));

/** A plain yes or no to "Still want me to restart?": 'yes', 'no' or ''. */
export function stillAnswer(text) {
  const said = plain(text);
  if (!said || said.length > 60 || HALT.test(said)) return '';
  if (NO.test(said)) return 'no';
  return GO_ONE.test(said) && GO.test(said) ? 'yes' : '';
}

/**
 * What's asked for in words that put right what he's just said he'd do: "no, restart your server" ({what, anyway}).
 * `short`: "no, your server" is as much, with one of his on its way. Null for a plain no.
 */
export function putRight(text, { short = false } = {}) {
  const said = plain(text);
  if (!PUT_RIGHT.test(said) || toldNot(text)) return null;
  const rest = said.replace(PUT_RIGHT, '').replace(/^(?:just|only|to) /, '');
  const place = short ? placeOf(rest.replace(/ (?:instead|please|only|not .*)$/, '')) : '';
  return restartAsked(rest) || (place && !/^(?:yourself|your self|jester|you)$/.test(rest) ? { what: place, anyway: false } : null);
}

/**
 * Whether these words, said with a question of his waiting, are of him restarting rather than its answer: no yes in
 * them is leave for anything (conversation.js agrees). Not when the question's about a restart itself, nor "restart it",
 * which may be what it's about.
 * @param {string} text
 * @param {string} [label]  the question
 */
export const ofRestarting = (text, label = '') => OF_RESTARTING.test(plain(text)) && !RESTART_IT.test(plain(text)) && !asksOfRestarting(label);

/** Words that call off a restart he's just said he'll do. `named`: only ones that speak of it. */
export function callsRestartOff(text, { named = false } = {}) {
  const said = plain(text);
  if (!said || said.length > 120 || putRight(text, { short: true })) return false;
  return toldNot(text) || (CALLED_OFF.test(said) && (!named || OF_RESTARTING.test(said)));
}

/** "Stop", "cancel": to what's at work as much as to the restart ("never mind" is to the restart alone). */
export const haltAsked = (text) => HALT.test(plain(text)) || (CALLED_OFF.test(plain(text)) && /\b(?:stop|cancel|abort)\b/.test(plain(text)) && !OF_RESTARTING.test(plain(text)));

/** "Sure.", "On it.": nothing to say beside "Restarting." */
const ONLY_YES = /^(?:sure(?: thing)?|okay|ok|on it|will do|got it|of course|right away|absolutely|no problem|you got it|one (?:sec|second|moment)|just a (?:sec|second|moment)|hang tight|doing (?:it|that) now)$/;
/** What his model said beside a restart that isn't about it: an answer asked for in the same breath, which is still to be given. */
export function besidesRestarting(text) {
  const pieces = String(text ?? '').match(/[^.!?]+(?:[.!?]+["”’)\]]*\s*|$)/g) || [];
  return pieces.filter((piece) => {
    const said = plain(piece);
    return said && !OF_RESTARTING.test(said) && !ONLY_YES.test(said) && !/\b(?:be (?:right )?back|see you|talk soon)\b/.test(said);
  }).join('').trim();
}

/** Said with no name, so maybe to someone else in the room: only what couldn't be is taken ("yourself", "your server"). */
const TO_HIM = /\b(?:yourself|your (?:own |cloud |whole )?server)\b/;
const TO_THEM = /\b(?:you should|you need to|lets|let us)\b/;
/** A question that wants words, for a message or a search: "What should I tell Sam?" "Restart your server." */
const WANTS_WORDS = /\b(?:what|which|how|who)\b[^?]*\b(?:say|tell|text|write|message|email|reply|type|title|call|name|search|put)\b[^?]*\?\W*$/i;

/** Words that ask for a restart at all, however put. */
export const restartWords = (text) => OF_RESTARTING.test(plain(text)) || /\b(?:refresh|reload|reset|any ?ways?|(?:turn|switch|shut) .{0,40}\bon\b|start .{0,30}\b(?:again|over|fresh)|(?:close|quit) .{0,40}\b(?:open|reopen|back)|fresh start|power cycle|bounce)\b/.test(plain(text));

const OPENS_WITH_TIME = /^(?:(?:hey|ok|okay|jester|please)\s+)*(?:at|in|on|by|around|tonight|tomorrow|this|later|every)\b/i;
/** A time that belongs to the restart: "restart yourself at 9", "in an hour, restart". Not "you've been slow this morning". */
function atATime(text) {
  const clauses = String(text ?? '').split(CLAUSES).map((clause) => clause.trim()).filter(Boolean);
  const timeAlone = (clause) => !!clause && clause.split(/\s+/).length <= 5 && OPENS_WITH_TIME.test(clause) && (timedWords(clause) || /\blater\b/i.test(clause));
  return clauses.some((clause, i) => restartWords(clause) && (timedWords(clause) || /\b(?:later|tonight|overnight|every (?:day|night|morning|week|hour))\b/i.test(clause) || timeAlone(clauses[i - 1]) || timeAlone(clauses[i + 1])));
}

/**
 * Whether the user's own words want a restart: what his tool goes by, as a page's or a note's words could ask for one
 * too. Theirs this turn; or an answer to his line about one ("Want me to restart?", "My server, or the app?").
 * @param {string} said
 * @param {{last?:string, before?:string}} [context]  last: his line before it; before: theirs before that
 * @returns {'yes'|'timed'|'no'|''}  'timed': for a time, which it can't be kept for; 'no': they said not to
 */
export function restartWanted(said, { last = '', before = '' } = {}) {
  const words = plain(said);
  if (toldNot(said)) return 'no';
  if (restartWords(said)) return atATime(said) ? 'timed' : 'yes';
  const about = OF_RESTARTING.test(plain(last)) || (restartWords(before) && /\?/.test(String(last)));
  if (!about) return '';
  if (NO.test(words)) return 'no';
  if (stillAnswer(said) === 'yes' || (GO_ONE.test(words) && words.split(' ').length <= 8)) return 'yes';
  return words.split(' ').length <= 8 && /\b(?:server|cloud|apps?|mac|macbook|laptop|computer|i?phone|both|all|everything|yourself|you|first|second|either)\b/.test(words) ? 'yes' : '';
}

/**
 * @param {object} deps
 * @param {boolean} deps.server   whether this is his server (or a Mac)
 * @param {() => boolean} [deps.linked]   on a Mac: whether his brain is on a server
 * @param {() => string} [deps.busy]   what a restart would lose, said to the user ("I’m in the middle of a task."); '' for nothing
 * @param {() => boolean} [deps.asking]   a question of his is waiting for an answer, in whatever chat or on whichever Mac
 * @param {() => boolean} [deps.answering]   an answer of his is being worked out or said right now: a button's restart would cut it
 *   off (asked for in words, he finishes it first)
 * @param {() => boolean} [deps.quiet]   he's saying and answering nothing: the moment to go, once he's said he will
 * @param {() => boolean} [deps.saying]   he's saying something, rather than still working it out
 * @param {() => boolean} [deps.hearing]   somebody's saying something to him: maybe "no, stop"
 * @param {() => {id:string, name:string, line:any, restarts:boolean}[]} [deps.macs]   on his server: the Macs linked, the one being
 *   used first. `line`: which connection it's on; `restarts`: its app is new enough to be asked
 * @param {(id:string) => Promise<{ok:boolean, text?:string, updating?:boolean}>} [deps.restartMac]   on his server: that Mac's app,
 *   asked to start again. `updating`: it's part way through an update, and starts again by itself after
 * @param {(device:string) => 'mac'|'iphone'|'browser'|''} [deps.kindOf]   what a device is, for "restart your app"
 * @param {() => boolean} [deps.phoneOpen]   his iPhone app is open somewhere
 * @param {(device:string) => boolean} [deps.reloadPhone]   its page started again, on that device or wherever it's open
 * @param {() => Promise<(() => Promise<any>)|null>} [deps.look]   on his server: a small update that's waiting, looked for: what takes it, or null
 * @param {() => boolean} [deps.updating]   an update's going in right now: he starts again by himself once it's in
 * @param {(more:{fresh:boolean}) => void} [deps.leaving]   his server's about to go: said to what's linked to it. `fresh`: all of
 *   him was asked for, so his pages start again too once he's back
 * @param {() => void} deps.go   this Jester starts again
 * @param {string} [deps.file]   where what to say when he's back is kept
 * @param {() => {commit?:string}} [deps.stamp]
 * @param {(device:string, more:{written:boolean}) => boolean} [deps.there]   that device is back, and can be told there
 * @param {(device:string) => void} [deps.regain]   that device is talked through again, as it was when he was asked through it
 * @param {(device:string, at?:number) => void} [deps.took]   they're talking to him through that device (or were, `at` then): kept over its line dropping, and his own restart
 * @param {(text:string, more:{written:boolean}) => Promise<any>|null} [deps.say]   said to them now; null when now isn't the moment
 */
export function createRestarts({
  server, linked = () => false, busy = () => '', asking = () => false, answering = () => false, quiet = () => true, saying = () => false, hearing = () => false, macs = () => [], restartMac = async () => ({ ok: false }), kindOf = () => '', phoneOpen = () => false, reloadPhone = () => false,
  look = async () => null, updating = () => false, leaving = () => undefined, go, file = '', stamp = () => ({}), there = () => true, regain = () => undefined, took = () => undefined, say = () => null,
  now = Date.now, wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms)), log = () => undefined
}) {
  /**
   * Asked for and not done yet: {plan, what, anyway, spoken, typed, device, mac, heard, thought, cancelled, committed}.
   * `committed`: past calling off. `heard`, `thought`: how long he's waited on them, and on his own answer.
   */
  const jobs = new Set();
  const live = () => [...jobs].filter((job) => !job.cancelled);
  /** One at a time: a restart of his app on the Mac is over before his server's begins. */
  let queue = Promise.resolve();
  /** Said he would, then something was in the way: done once it isn't, unless it's called off. */
  let put = null;
  /**
   * What he'd just said was in the way of: a "restart anyway" is about this. `line`: how he asked, if he did; while
   * that's his last line, a plain yes or no answers it.
   */
  let held = null;
  /** A Mac's app asked to start again, by what was said: told when it's back (`hush`: only if it isn't). */
  let awaited = null;
  /** The Mac whose app was last asked to start again, and went: {id, line, at}. */
  let goneMac = null;

  const list = () => {
    try {
      return macs() || [];
    } catch {
      return [];
    }
  };

  /** What a restart now would lose, or ''. */
  function losing() {
    try {
      return String(busy() || '');
    } catch (err) {
      log('restart: couldn’t tell what’s under way:', err.message);
      return '';
    }
  }

  /** What's asked, as what there is here to start again: {server, mac, phone, words} or {why}. */
  function planFor(what, { device = '', mac = '' } = {}) {
    if (!server) {
      if (what === 'iphone') return { why: 'I can only do that from my server, and this Mac runs me by itself.' };
      if (what === 'server') return { why: linked() ? 'I can’t reach my server from this Mac right now, so I can’t restart it.' : 'I don’t have a server: I run on this Mac. Say “restart yourself” to restart me here.' };
      return { app: true, words: 'Restarting. I’ll be back in a few seconds.' };
    }
    const kind = kindOf(device);
    const wanted = what === 'here' ? (kind === 'iphone' ? 'iphone' : 'mac') : what;
    if (wanted === 'iphone') return phoneOpen() ? { phone: true, words: 'Restarting the app on your iPhone.' } : { why: 'My iPhone app isn’t open, so there’s nothing to restart there. Opening it starts it fresh.' };
    const near = list();
    // The one asked from first: "restart your app", said to a Mac, is that Mac's.
    const one = near.find((each) => each.id === (mac || device)) || (mac ? null : near[0]) || null;
    const older = (each) => `The app on ${each.name} is an older version that can’t restart itself from here: choose Restart Jester from its menu bar.`;
    if (wanted === 'mac') {
      if (!one) return { why: 'Your Mac isn’t connected to me right now, so I can’t restart the app there.' };
      if (!one.restarts) return { why: older(one) };
      return { mac: one, words: `Restarting the app on ${one.name}.` };
    }
    if (wanted === 'server') return { server: true, words: 'Restarting my server. I’ll be back in about 20 seconds.' };
    if (!one) return { server: true, words: 'Restarting my server. I’ll be back in about 20 seconds. Your Mac isn’t connected, so the app there stays as it is.' };
    if (!one.restarts) return { server: true, words: `Restarting my server. I’ll be back in about 20 seconds. ${older(one)}` };
    return { server: true, mac: one, words: 'Restarting. I’ll be back in about 20 seconds.' };
  }

  /** Whether what's going already does all that's asked now. */
  const covers = (plan, asked) => (!asked.server || plan.server) && (!asked.app || plan.app) && (!asked.phone || plan.phone) && (!asked.mac || plan.mac?.id === asked.mac.id);

  function remember(note) {
    if (!file) return;
    try {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, `${JSON.stringify(note)}\n`);
    } catch (err) {
      log('restart: what to say when back couldn’t be kept:', err.message);
    }
  }

  /** What was kept for coming back to, taken: null for none, or one too old to be news. */
  function recall() {
    if (!file) return null;
    let note = null;
    try {
      note = JSON.parse(fs.readFileSync(file, 'utf8'));
    } catch {
      return null;
    }
    try {
      fs.rmSync(file, { force: true });
    } catch {
      /* read once all the same: too old next time */
    }
    return note && Number.isFinite(note.at) && now() - note.at < BACK_MS && now() >= note.at ? note : null;
  }

  /**
   * His answer said, and nothing being said to him: it may be "no, stop". The words come a moment after he's asked, so
   * it's quiet a few looks running that counts, and more of them once something's been said, for its words to be read.
   */
  async function settled(job) {
    const step = POLL_MS / 2;
    const until = now() + SPEAK_MOST_MS;
    let spoke = false;
    for (let calm = 0; calm < (spoke ? CALM_AFTER_WORDS : CALM_LOOKS) && !job.cancelled && now() < until; await wait(step)) {
      const done = quiet();
      if (!done && !saying() && (job.thought += step) > (job.anyway ? THINK_ANYWAY_MS : THINK_MOST_MS)) return;
      const theirs = done && hearing() && job.heard < HEAR_MOST_MS;
      if (theirs) {
        job.heard += step;
        spoke = true;
      }
      calm = done && !theirs ? calm + 1 : 0;
    }
  }

  const CALLED_OFF_REPLY = { ok: false, text: 'It was called off.' };

  /** Something begun since he said he would (asked for in the same breath, or by someone else): it isn't lost for this. */
  function putOff(job) {
    const begun = job.anyway ? '' : losing();
    if (!begun) return null;
    log(`restart: put off: ${begun}`);
    held = { what: job.what, at: now(), mac: job.mac, line: '' };
    if (job.spoken) void later(job).catch((err) => log('restart: put off, and then it couldn’t be done:', err.message));
    return { ok: false, text: begun };
  }

  /**
   * His answer said, or the button's reply sent: then it's done.
   * @returns {Promise<{ok:boolean, text?:string}>} how it went, for the button that's waiting to hear (outcome)
   */
  async function carryOut(job) {
    await wait(REPLY_MS);
    if (job.spoken) await settled(job);
    if (job.cancelled) return CALLED_OFF_REPLY;
    // Read only now: "restart your Mac app", and then "restart yourself", is the one restart (ask).
    const { plan } = job;
    if (plan.phone && !plan.server) {
      job.committed = true;
      if (!reloadPhone(job.device)) log('restart: no iPhone app was there to start again');
      return { ok: true };
    }
    const first = putOff(job);
    if (first) return first;
    let take = null;
    if (plan.server) {
      take = await Promise.resolve().then(look).catch((err) => (log('restart: a new version couldn’t be looked for:', err.message), null));
      // That may have taken seconds: whatever's been begun or said meanwhile counts as much. Nothing's been changed
      // yet, so called off here, he's just as he was.
      if (job.spoken) await settled(job);
      if (job.cancelled) return CALLED_OFF_REPLY;
      const since = putOff(job);
      if (since) return since;
    }
    // An update begun since he said he would: gone now, he'd leave new files with old packages, and might not start.
    if ((plan.server || plan.app) && updating()) {
      log('restart: an update has begun: he starts again by himself once it’s in');
      if (job.spoken) void tell(UPDATING, job).catch(() => undefined);
      return { ok: false, text: UPDATING };
    }
    job.committed = true;
    const from = stamp()?.commit || '';
    if (typeof take === 'function') {
      const took = await Promise.resolve().then(take).catch((err) => (log('restart: the update waiting couldn’t be taken:', err.message), false));
      if (took) log('restart: a waiting update was taken first');
    }
    let mac = null;
    if (plan.mac) {
      // Asked a moment ago and not back yet, it's starting again already.
      const there = list().find(({ id }) => id === plan.mac.id);
      const going = goneMac?.id === plan.mac.id && (there ? there.line === goneMac.line && now() - goneMac.at < GOING_MS : now() - goneMac.at < MAC_BACK_MS);
      const asked = going
        ? { ok: true }
        : await Promise.resolve().then(() => restartMac(plan.mac.id)).catch((err) => ({ ok: false, text: err.message }));
      if (asked?.ok) goneMac = { id: plan.mac.id, line: plan.mac.line, at: going ? goneMac.at : now() };
      log(`restart: ${plan.mac.name}’s app ${asked?.ok ? 'is starting again' : `wasn’t started again (${asked?.text || 'it didn’t say why'})`}`);
      mac = { id: plan.mac.id, name: plan.mac.name, ok: asked?.ok === true, updating: asked?.updating === true };
      if (!plan.server) {
        if (mac.ok) {
          if (job.spoken) awaited = { ...plan.mac, at: now(), gone: false, typed: job.typed, device: job.device };
          return { ok: true };
        }
        const text = mac.updating ? `The app on ${mac.name} is part way through updating itself. It starts again on its own once that’s in.` : `The app on ${mac.name} didn’t restart. Choose Restart Jester from its menu bar.`;
        if (job.spoken) void tell(text, job).catch(() => undefined);
        return { ok: false, text };
      }
    }
    if (job.spoken) remember({ at: now(), device: job.device, typed: job.typed, from, ...(mac ? { mac } : {}) });
    if (plan.server) leaving({ fresh: job.what === 'all' || !!plan.phone });
    log(`restart: ${server ? 'his server' : 'this Mac’s app'} is starting again`);
    go();
    return { ok: true };
  }

  /**
   * He said he would, and something had begun meanwhile ("open Spotify and restart yourself"): done as soon as nothing
   * would be lost by it. Free to talk and still kept from it, or once it's been a while, he says so and asks: said he'd
   * be back in 20 seconds, he doesn't just go ten minutes later, nor never and not a word.
   */
  async function later(job) {
    put = job;
    const since = now();
    try {
      while (now() - since < PUT_OFF_MOST_MS) {
        await wait(POLL_MS);
        // Called off, or asked for afresh.
        if (job.cancelled || put !== job) return;
        if (live().length) continue;
        const lost = losing();
        const soon = now() - since < PUT_OFF_MS;
        if (soon && !lost) {
          if (!quiet() || hearing()) continue;
          log('restart: nothing’s in the way any more');
          return void start(job);
        }
        // Not over a question of his that's waiting: a yes would be to either.
        if (asking()) continue;
        const line = lost ? `I didn’t restart. ${lost} ${STILL}` : `I didn’t restart: something was in the way until now. ${STILL}`;
        const said = there(job.device, { written: job.typed }) ? say(line, { written: job.typed }) : null;
        if (!said) continue;
        held = { what: job.what, at: now(), mac: job.mac, line };
        return void (await said);
      }
      log('restart: never got round to it: something was always in the way');
    } finally {
      if (put === job) put = null;
    }
  }

  function callOff() {
    const off = [...new Set([...jobs, ...(put ? [put] : [])])].filter((job) => !job.cancelled && !job.committed);
    for (const job of off) job.cancelled = true;
    const was = !!held;
    held = null;
    put = null;
    if (off.length) log('restart: called off');
    return off.length > 0 || was;
  }

  let lastOutcome = Promise.resolve({ ok: true });
  function start(job) {
    jobs.add(job);
    // One put off is over once this does all it would have.
    if (put && (put === job || covers(job.plan, put.plan))) put = null;
    const done = queue.then(() => carryOut(job)).catch((err) => (log('restart: it didn’t happen:', err.message), { ok: false, text: 'That didn’t work. Try it again.' })).finally(() => jobs.delete(job));
    lastOutcome = done;
    queue = done;
  }

  /** Said once they can be told: not over them, and not at all once it's no news. `regained`: through the device it was asked on. */
  async function tell(text, { typed = false, device = '', regained = false } = {}) {
    const until = now() + BACK_MS;
    while (now() < until) {
      if (regained && !typed) regain(device);
      const said = there(device, { written: typed }) ? say(text, { written: typed }) : null;
      if (said) return void (await said);
      await wait(POLL_MS);
    }
    log(`restart: “${text}” wasn’t said: nobody was there to hear it`);
  }

  return {
    /**
     * Asked to start again. `by`: 'voice' or 'typed' (he says so, and says he's back), or 'button' (it shows its own).
     * Done a moment after this answers, once what it says has been said.
     * `instead`: in place of what he'd said he would ("no, restart your server"): that's called off first.
     * @returns {{ok:boolean, text:string, busy?:boolean, ends?:boolean, asks?:boolean}}  `busy`: something would be lost; ask again
     *   with `anyway`. `asks`: it ends with a question, for a yes or a no. `ends`: what he's doing goes with it
     */
    ask({ what = 'all', anyway = false, by = 'voice', device = '', mac = '', instead = false } = {}) {
      const wanted = RESTARTS.includes(what) ? what : 'all';
      if (instead) {
        // Told to all the same for the one, it's all the same for the other.
        anyway ||= live().some((job) => !job.committed && job.anyway);
        callOff();
      }
      // The device he's asked through aloud is the one they're using: another's line coming back doesn't take his voice.
      if (by === 'voice' && device) took(device);
      const plan = planFor(wanted, { device, mac });
      if (plan.why) return { ok: false, text: plan.why };
      const spoken = by !== 'button';
      const typed = by === 'typed';
      const ends = spoken && !plan.phone ? { ends: true } : {};
      // Asked aloud for what a button had begun: he says he's back, too.
      const tellToo = (job) => spoken && !job.spoken && Object.assign(job, { spoken, typed, device });
      const same = live().find((job) => covers(job.plan, plan));
      if (same) {
        tellToo(same);
        return { ok: true, text: same.plan.words, ...ends };
      }
      const going = live().find((job) => job.plan.server);
      if (going?.committed) return { ok: false, text: 'I’m already restarting my server. Ask me again once I’m back.' };
      if (going) {
        // More of him, while his server's still to go: all in the one restart.
        if (plan.mac) going.plan.mac = plan.mac;
        if (plan.phone) going.plan.phone = true;
        if (wanted === 'all') going.what = 'all';
        going.anyway &&= anyway;
        tellToo(going);
        log(`restart: and ${wanted}, with it`);
        return { ok: true, text: plan.words, ...ends };
      }
      // Half way through new files is no moment to stop, whoever asks.
      if ((plan.server || plan.app) && updating()) return { ok: false, text: UPDATING };
      // The iPhone's page starting again loses nothing: what's under way is his server's and the Mac's.
      const lost = plan.phone || anyway ? '' : losing() || (!spoken && (plan.server || plan.app) && answering() ? 'I’m still working on an answer.' : '');
      if (lost) {
        const asks = spoken && !asking();
        const text = spoken ? `${lost} ${asks ? STILL : SAY_ANYWAY}` : lost;
        held = { what: wanted, at: now(), mac, line: asks ? text : '' };
        log(`restart: held: ${lost}`);
        return { ok: false, busy: true, text, ...(asks ? { asks: true } : {}) };
      }
      held = null;
      log(`restart: asked for (${wanted}, ${by}${anyway ? ', anyway' : ''})`);
      // "Restart your Mac app", and before it's gone, "restart yourself": the one restart, of all of it.
      const wider = live().find((job) => !job.committed && covers(plan, job.plan));
      if (wider) {
        Object.assign(wider, { plan, what: wanted, anyway: wider.anyway || anyway });
        tellToo(wider);
        return { ok: true, text: plan.words, ...ends };
      }
      start({ plan, what: wanted, anyway, spoken, typed, device, mac, heard: 0, thought: 0, cancelled: false, committed: false });
      return { ok: true, text: plan.words, ...ends };
    },
    /** How the one last asked for goes, for a button that waits to hear: {ok} once it's done, or why it wasn't. */
    outcome: () => lastOutcome,
    /**
     * These words, as an ask to start again ({what, anyway}), or an answer to his "Still want me to restart?" (`reply`
     * 'yes', with what and anyway; or 'no'). Null for anything else.
     * @param {string} text
     * @param {{last?:string, unnamed?:boolean, asking?:boolean, asked?:string, label?:string}} [context]   last: his line just before, ''
     *   if the last wasn't his; unnamed: said without his name, so perhaps not to him; asking: a question of his is waiting in this
     *   chat, so a plain yes or no (or a tap on its card, which comes as one) is that one's; label: that question; asked: the same,
     *   when it wants words
     */
    read(text, { last = '', unnamed = false, asking: waiting = false, asked = '', label = asked } = {}) {
      // A question about restarting something else, or for words to send: this is the answer to it.
      if (asked && OF_RESTARTING.test(plain(asked))) return null;
      const fresh = !!held && now() - held.at < ANYWAY_MS;
      /** "Still want me to restart?" was the last thing said. */
      const still = fresh && !waiting && !!held.line && plain(last).endsWith(plain(held.line));
      const coming = live().some((job) => !job.committed);
      const right = putRight(text, { short: coming });
      const words = right || restartAsked(text);
      if (words) {
        const said = plain(text);
        // To "Still want me to restart?", asking for it again is a yes.
        if (still && !(right && /^(?:no|nope|nah)\b/.test(said))) return { ...words, anyway: true, ...(held.mac && words.what === held.what ? { mac: held.mac } : {}) };
        // Nor, with a question of his waiting, is "yes, restart yourself" any less than "restart anyway".
        if (fresh && waiting && !right && YES_LED.test(said)) return { ...words, anyway: true };
        if (unnamed && ((!TO_HIM.test(said) && !(right && coming)) || TO_THEM.test(said))) return null;
        return words.what !== 'all' && WANTS_WORDS.test(asked ? `${asked}?` : last) ? null : { ...words, ...(right && coming ? { instead: true } : {}) };
      }
      const again = fresh ? { what: held.what, anyway: true, ...(held.mac ? { mac: held.mac } : {}) } : null;
      if (again && anywayAsked(text)) return again;
      if (waiting) {
        // A yes or a no that speaks of restarting is about that, and never the waiting question's answer. ("Don't
        // restart the server" may be the words an open one's after; and "restart it" may be what this one's about.)
        const said = plain(text);
        if (!OF_RESTARTING.test(said) || asksOfRestarting(label) || (!fresh && (asked || RESTART_IT.test(said)))) return null;
        if (callsRestartOff(text, { named: true })) return { reply: 'no' };
        return stillAnswer(text) === 'yes' ? again || { what: 'all', anyway: false } : null;
      }
      if (!still) return null;
      const reply = stillAnswer(text);
      return reply === 'yes' ? { ...again, reply } : reply ? { reply } : null;
    },
    /**
     * Whether these words call off a restart that's on its way. `asking`: a question of his is waiting, so "no" and
     * "cancel" are that one's.
     */
    callsOff(text, { asking: waiting = false } = {}) {
      if (live().some((job) => !job.committed)) return callsRestartOff(text, { named: waiting });
      // Put off till something's done, "stop" and "never mind" are as likely that something's.
      return !!put && !put.cancelled && callsRestartOff(text, { named: true });
    },
    /** Called off, or his "Still want me to restart?" answered no. @returns {boolean} whether there was one to call off */
    cancel: () => callOff(),
    /** Started: if he was asked to, he says he's back, once whoever asked is there again. */
    async back() {
      const note = recall();
      if (!note) return false;
      const commit = stamp()?.commit || '';
      const typed = note.typed === true;
      const device = String(note.device || '');
      const mac = note.mac && typeof note.mac === 'object' ? { id: String(note.mac.id || ''), name: String(note.mac.name || 'your Mac'), ok: note.mac.ok === true, updating: note.mac.updating === true } : null;
      log('restart: back');
      // Whichever comes back first, he's talked to where he was asked: unless they've taken up another since he went.
      if (device && !typed) took(device, note.at);
      // His app on the Mac was asked for with it: how that went is known here, and only if it didn't is it news.
      if (mac?.ok && !list().some((each) => each.id === mac.id)) awaited = { id: mac.id, name: mac.name, at: now(), gone: true, typed, device, hush: true };
      const besides = !mac || mac.ok ? '' : mac.updating ? ` The app on ${mac.name} is part way through updating itself, and starts again on its own once that’s in.` : ` The app on ${mac.name} didn’t restart, though. Choose Restart Jester from its menu bar.`;
      await tell(`${note.from && commit && commit !== note.from ? 'I’m back, and on the newest version.' : 'I’m back.'}${besides}`, { typed, device, regained: true });
      return true;
    },
    /** The Macs linked changed: one that was asked to start again has gone, or is back. */
    macsChanged() {
      if (!awaited) return;
      const here = list().find((each) => each.id === awaited.id);
      if (!here) return void (awaited.gone = true);
      // On the line it had: it hasn't gone yet. (Its new line may come before the old one's noticed to be gone.)
      if (!awaited.gone && here.line === awaited.line) return;
      const { name, typed, device, hush } = awaited;
      awaited = null;
      log(`restart: ${name} is back`);
      if (!hush) void tell(`The app on ${name} is back.`, { typed, device, regained: true }).catch(() => undefined);
    },
    /** Now and then: an app that's been gone too long is told of, once. */
    tick() {
      if (!awaited || now() - awaited.at < MAC_BACK_MS) return;
      const { name, typed, gone } = awaited;
      awaited = null;
      log(`restart: ${name} ${gone ? 'hasn’t come back' : 'never went'}`);
      // Asked from the Mac that's gone, it's told wherever they are now.
      void tell(gone ? `The app on ${name} hasn’t come back. Open Jester there.` : `The app on ${name} didn’t restart. Choose Restart Jester from its menu bar.`, { typed }).catch(() => undefined);
    },
    get going() {
      return live().length > 0;
    }
  };
}

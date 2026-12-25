/**
 * The browser agent's hands (browser-agent.js asks, this does): each tool as Chrome's own input and pictures, the way
 * Claude in Chrome works them. A ref is scrolled into view and pressed at a point where a press reaches it; a
 * coordinate is a pixel of the latest screenshot, mapped back to the page; a press is a real mouse's move, pause,
 * down and up. The agent's cursor glides there first, and the page's edge glows while a task runs.
 *
 * Jester's own rules stay with every step: the user is asked before anything sensitive (agent-permissions.js), a
 * password or payment field is never typed into, a page that asks who's there (a profile picker) is the user's to
 * answer (chooser.js), and a destination nobody named is sensitive. Nothing here runs script in the page.
 */
import { requiresConfirmation, webPage } from '../common/agent-permissions.js';
import { chooserStep, chooserPick } from '../common/chooser.js';
import { effectKey, nearlySame, sameText } from '../common/paths.js';
import { coveredBy, covers, isMove, keepFor } from './agent-play.js';
import { closedSite, saysMore, wentThrough } from './agent-ways.js';
import { parseCombo } from './real-input.js';

/** The longest edge and the most pixels a screenshot is sent at: about 1,500 tokens a picture. */
export const SHOT = Object.freeze({ edge: 1568, pixels: 1150000, quality: 75 });
const MESSAGE_MS = 8000;
const LOAD_MS = 4000;
/** How much of a page a step lands on is said with the step. */
const ARRIVED_CHARS = 6000;
/** Tools that do something to the page, whose result says what came of it. */
const DOES = new Set(['click', 'hover', 'drag', 'type', 'key', 'scroll', 'scroll_to', 'set_value', 'wait']);

/** A JPEG's width and height, from its frame header: no decoding. */
export function jpegSize(base64) {
  const head = atob(String(base64).slice(0, 87380));
  for (let at = 2; at + 9 < head.length;) {
    if (head.charCodeAt(at) !== 0xff) { at++; continue; }
    const marker = head.charCodeAt(at + 1);
    if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) { at += 2; continue; }
    const length = (head.charCodeAt(at + 2) << 8) | head.charCodeAt(at + 3);
    if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) {
      return { height: (head.charCodeAt(at + 5) << 8) | head.charCodeAt(at + 6), width: (head.charCodeAt(at + 7) << 8) | head.charCodeAt(at + 8) };
    }
    at += 2 + length;
  }
  return null;
}

/** How big a capture of a view this size should be: fitted to SHOT, never enlarged. Scale is of device pixels. */
export function shotScale(width, height, dpr = 1) {
  const deviceWidth = width * dpr;
  const deviceHeight = height * dpr;
  return Math.min(1, SHOT.edge / Math.max(deviceWidth, deviceHeight), Math.sqrt(SHOT.pixels / (deviceWidth * deviceHeight)));
}

/** A point in a screenshot's pixels as a point on the page, or why it can't be. */
export function pagePoint(point, frame) {
  const [x, y] = point;
  if (!frame) return { x, y };
  if (x > frame.imageWidth + 2 || y > frame.imageHeight + 2) {
    return { error: `(${Math.round(x)}, ${Math.round(y)}) is outside the latest screenshot (${frame.imageWidth}×${frame.imageHeight}). Take a new screenshot if the page changed.` };
  }
  return { x: Math.min(frame.viewWidth - 1, x * frame.viewWidth / frame.imageWidth), y: Math.min(frame.viewHeight - 1, y * frame.viewHeight / frame.imageHeight) };
}

const hostOf = (address) => { try { return new URL(address).hostname.replace(/^www\./, ''); } catch { return ''; } };

const SENDS = /\b(?:send|post|publish|reply|tweet|share|submit|forward|invite|comment)\b/i;
const BUYS = /\b(?:buy|purchase|order|pay|payment|check ?out|subscribe|book|booking|reserve|reservation|bid|rent|donate|transfer|withdraw|deposit|confirm)\b/i;
const DELETES = /\b(?:delete|remove|trash|discard|erase|deactivate|unsubscribe|cancel (?:my |the |this |your )?(?:order|subscription|booking|reservation|membership|plan|trip))\b/i;
/** The press that settles a purchase, on whatever page it is: "Buy now" on a product isn't "Place your order". */
const SETTLES = /\b(?:place|pay|complete|confirm|submit)\b/i;
/** Buttons that leave what a page asks about, rather than go on with it. */
const LEAVES = /^(?:no|cancel|close|dismiss|keep|go back|back|not now|never ?mind|x|×|don[’']?t)(?![\p{L}])/iu;
const leaves = (name) => LEAVES.test(name) && !DELETES.test(name);

/**
 * What a step that needs a yes comes to: a send, a purchase or something deleted, and about what (page-refs.js
 * draftOf). null for one that is none of those (a sign-in, a box typed into).
 */
export function effectOf(about, url, { enter = false, text = '' } = {}) {
  if (about?.category !== 'sensitive') return null;
  // A click into a box sends nothing, whatever the box is called. Until 2026-12-24 one called "Send a message" was down
  // as something sent each time it was gone into, and the second message typed there was refused.
  if (about.field && !enter) return null;
  const draft = about.draft || {};
  const name = enter && about.field && draft.submit ? draft.submit : `${about.name || about.label || ''}`;
  // Return in a box with no button of its own sends what's in it, whatever the box is called ("Order notes").
  const kind = enter && about.field && !draft.submit ? 'send' : DELETES.test(name) ? 'delete' : BUYS.test(name) ? 'buy' : SENDS.test(name) || (enter && about.field) ? 'send' : '';
  if (!kind) return null;
  const where = hostOf(url);
  const words = text || draft.text || '';
  // With nothing written, what's picked says which one it is: a game's second guess, a quiz's next answer.
  const picks = kind === 'send' && !words && !draft.to ? (about.near?.picks || []).join(', ') : '';
  // No words to go with it ("Reply", which opens the box, or an editor that can't be read): only the same button on the
  // same page is the same thing.
  if (kind === 'send') return { kind, where, to: draft.to || (words ? '' : draft.path || ''), text: words || name, words: !!words, sure: !!(draft.to && words), ...(picks ? { picks } : {}) };
  if (kind === 'buy') return { kind, where, to: SETTLES.test(name) ? '' : draft.path || '', text: name, words: false, sure: false };
  return { kind, where, to: draft.row ? '' : draft.path || '', text: draft.row || name, words: false, sure: false };
}
/** The record's key for it: one the user says is another of the same is a thing of its own. */
const keyOf = (effect) => effectKey({ ...effect, to: `${effect.to}${effect.picks ? ` with ${effect.picks}` : ''}${effect.another ? ` another ${effect.another}` : ''}` });

/** What the page can be asked without reading it (page-refs.js stand), in words for the check of whether it went (agent-ways.js wentRequest). */
export function factsOf(effect, now) {
  const names = (list) => list.map(({ name }) => quoted(name)).join(', ');
  const fresh = (now.asks || []).filter(({ link, name }) => !link && name).slice(0, 12);
  return [
    now.same ? 'It’s the same page as before the press.' : 'A new page has loaded since the press.',
    !effect.words ? '' : now.held ? 'The message is still in a box to write in.' : now.box === 'clear' ? 'The box the message was in is empty again.' : now.box === 'gone' ? 'The box the message was in is gone.' : '',
    !effect.words ? '' : now.more ? 'The message’s words stand on the page where they didn’t before.' : now.shown ? 'The message’s words are on the page.' : 'The message’s words are nowhere on the page.',
    effect.kind !== 'delete' ? '' : now.row === 'gone' ? 'Its row is gone from the list, and the rest of the list is there.' : now.row === 'there' ? 'Its row is still in the list.' : 'Whether its row is gone can’t be told.',
    now.same && now.control ? `The button pressed is ${{ there: 'still there', gone: 'gone', renamed: 'called something else now' }[now.control]}.` : '',
    now.code ? 'A box for a code has come up.' : '',
    !effect.words && !now.code && now.writes?.length ? `A box to write in has come up${now.writes.some(Boolean) ? `: ${now.writes.filter(Boolean).map((name) => quoted(name)).join(', ')}` : ''}.` : '',
    now.unread ? `What was pressed is in ${now.unread === 'frame' ? 'a frame' : 'a drawing'} that can’t be read, so what it shows there isn’t known.` : '',
    now.cut ? 'The page is longer than could be read.' : '',
    now.dialog ? `A dialog came up: ${quoted(now.dialog.text, 300)}` : '',
    fresh.length ? `Buttons that weren’t there before: ${names(fresh)}.` : ''
  ].filter(Boolean);
}

/**
 * Whether all that a press did was open a box to write in ("Post", "Reply", "Send a message"), by the page's structure:
 * nothing was sent, and there's nothing for the model to look at. (2026-12-24: left to the look, it was "asking", and
 * the post itself then passed for the rest of the same press, neither recorded nor looked at in its own words.)
 */
const onlyOpened = (effect, now) => effect.kind === 'send' && !effect.words && !!now?.ok && !!now.opener;

/**
 * What a press that would send, buy or delete came to. Only a look at the page by the model (`verdict`, agent-ways.js
 * readWent) can say that it's done. What can be told from the page's structure alone can say that something is asked
 * first, and can stand against a "done"; it never makes one. (2026-12-24, three reviews running: a message quoted by
 * "Is this right?", an order "placed by 2pm", a row with "Delete this file? Yes No" in its place were each down as done,
 * by lists of words that the next page always worded another way.)
 * No verdict, and nothing else to go by, is uncertain: that's what has it looked for before "done", and the user asked
 * before it's tried again.
 * @param {object} effect  effectOf's
 * @param {object|null} now  page-refs.js stand()'s, or null when the page couldn't say
 * @param {{verdict?:{state:string, button?:string}|null, pressed?:string, told?:boolean}} [look]  `pressed`: the
 *   button's name; `told`: the page has something new on it besides the message
 * @returns {{came:'done'|'undone'|'asking'|'uncertain', buttons?:string[], dialog?:string, sure?:boolean, opened?:boolean}}
 *   `sure`: the check too says that the page is asking, so that leaving it leaves the thing not done
 */
export function cameOf(effect, now, { verdict = null, pressed = '', told = false } = {}) {
  if (!now?.ok) return { came: 'uncertain' };
  if (onlyOpened(effect, now)) return { came: 'undone', opened: true };
  const said = verdict?.state || '';
  // One beside a box is for writing the next, not for what was written.
  const asks = (now.asks || []).filter((one) => !one.box);
  const on = asks.filter((one) => !leaves(one.name));
  const inDialog = now.dialog ? on.filter((one) => one.dialog) : [];
  // A no beside a yes, whatever the yes is called; the same button over again (a list drawn anew has a Delete for each of
  // the others); a code to be typed in.
  const choice = on.length > 0 && asks.some((one) => leaves(one.name) && /^(?:no|cancel)\b/i.test(one.name));
  const again = !!pressed && on.some((one) => !one.row && (effect.kind !== 'delete' || one.dialog) && sameText(one.name) === sameText(pressed));
  const code = !!now.code && effect.kind !== 'delete';
  if (said === 'done') return { came: choice || again || code || (effect.words && now.held) || (effect.kind === 'delete' && now.row === 'there') || (now.unread && !told) ? 'uncertain' : 'done' };
  if (said === 'asking' || inDialog.length || choice || code || (again && now.same)) {
    const ways = (now.asks || []).filter((one) => !leaves(one.name));
    const named = ways.filter((one) => verdict?.button && sameText(one.name) === sameText(verdict.button));
    const buttons = named.length ? named : inDialog.length ? inDialog : ways.filter((one) => !one.link);
    return { came: 'asking', buttons: buttons.map(({ ref }) => ref), dialog: now.dialog?.ref || '', sure: said === 'asking' };
  }
  // It didn't go, by the page, and what it was to be done with is as it was: it may simply be done again. A message that
  // has left its box, or stands in the chat, may still go by itself ("Waiting for network"), so that isn't known.
  const opened = effect.kind === 'send' && !effect.words && !!now.opened;
  const still = opened || (effect.words ? now.held && !now.more : effect.kind === 'delete' && now.row ? now.row === 'there' : now.same ? now.control === 'there' : again);
  return said === 'not_done' && still ? { came: 'undone', ...(opened ? { opened } : {}) } : { came: 'uncertain' };
}

/** The same thing done, or tried, earlier in the task, however it was worded: to whom counts only when both say. */
export function earlierEffect(list, effect) {
  return list.find((one) => {
    let parts = [];
    try { parts = JSON.parse(one.key); } catch { return false; }
    const [kind, where, to, text] = parts;
    return kind === effect.kind && where === sameText(effect.where) && (!to || !effect.to || to === sameText(effect.to)) && nearlySame(text, effect.text);
  }) || null;
}

/** Keys that take the ones after them somewhere else. */
const MOVES = /^(?:Tab|ArrowUp|ArrowDown|ArrowLeft|ArrowRight|PageUp|PageDown|Home|End)$/;
const quoted = (text, max = 60) => `“${String(text ?? '').replace(/\s+/g, ' ').trim().slice(0, max)}”`;
const sleep = (ms, signal) => new Promise((resolve) => {
  const timer = setTimeout(resolve, ms);
  signal?.addEventListener?.('abort', () => { clearTimeout(timer); resolve(); }, { once: true });
});

/**
 * @param {object} deps
 * @param {object} deps.realInput  real-input.js
 * @param {object} [deps.chrome]  the extension's chrome API
 * @param {string[]} deps.pageScripts  agent-page.js, page-refs.js, content.js, in order
 * @param {() => Promise<string>} deps.boundary  the permission boundary in Settings
 * @param {(run, label:string) => Promise<boolean|null>} deps.approve  the user's yes to one step; null when nobody answered
 * @param {(run, question:string, options:string[]) => Promise<string|null>} deps.question  the user's answer
 * @param {(run, action:object) => Promise<object>} deps.execute  the worker's own browser, navigation and player steps
 * @param {(run) => Promise<object>} deps.observe  agent-page.js's reading of the page, for the chooser guard
 * @param {(tab) => Promise<string>} deps.pageAccess  why a page can't be acted on, or ''
 * @param {(base64:string, rects:object[], scale:number) => Promise<string>} [deps.cover]  greys sensitive fields out
 * @param {(run, addresses:string[]) => void} [deps.seen]  sites the page links to: following them needs no extra say-so
 * @param {(run, address:string) => boolean} [deps.known]  whether the task may open an address without asking
 * @param {boolean} [deps.mac]
 * @param {(run, host:string) => Promise<{ok:boolean, code?:string, service?:string, why?:string}>} [deps.codeFor]  a
 *   verification code that came by text to the user's Mac, for the site the task is signing in at, from Jester Desktop
 *   over the local link (desktop-link.js `code`): matched and asked about there, and never shown to the model here
 * @param {number} [deps.lateMs]  how long a page is given to say what came of a send, a purchase or a deletion, past its
 *   settling: many show "sent", or the message, only once their server has answered
 */
/** After a texted code is typed (enter_code), no screenshot goes to the model for this long. */
const CODE_PICTURE_MS = 2 * 60_000;

export function createAgentHands({ realInput, chrome = globalThis.chrome, pageScripts, boundary, approve, question, execute,
  observe, pageAccess, cover = null, seen = () => undefined, known = () => true, mac = false, codeFor = null, lateMs = 800 }) {
  /** tabId → the latest screenshot's size and the view it was of: what a model's coordinates are in. */
  const frames = new Map();

  function timeout(promise, ms, what) {
    let timer;
    return Promise.race([promise, new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error(`${what} didn’t answer in time.`)), ms);
    })]).finally(() => clearTimeout(timer));
  }

  /** A page tool (page-refs.js) in the tab's top frame, loading it first where it isn't yet. */
  async function page(tabId, op, payload = {}) {
    const send = () => timeout(chrome.tabs.sendMessage(tabId, { type: 'jester/refs', op, ...payload }, { frameId: 0 }), MESSAGE_MS, 'The page');
    try {
      let answer = await send();
      if (answer?.code === 'no_refs') {
        await chrome.scripting.executeScript({ target: { tabId, frameIds: [0] }, files: pageScripts.filter((file) => !/content\.js$/.test(file)) });
        answer = await send();
      }
      return answer || { ok: false, detail: 'The page gave no answer.' };
    } catch (error) {
      if (/didn’t answer in time/.test(error.message)) return { ok: false, detail: 'The page didn’t answer in time: it may be busy or frozen.' };
      try {
        await chrome.scripting.executeScript({ target: { tabId, frameIds: [0] }, files: pageScripts });
        return (await send()) || { ok: false, detail: 'The page gave no answer.' };
      } catch (again) {
        return { ok: false, detail: `I can’t reach this page: ${String(again?.message || again).slice(0, 160)}` };
      }
    }
  }

  const layer = (tabId, options) => page(tabId, 'layer', { options }).catch(() => undefined);

  /** Chrome's own input for this tab, attached once a task; false where it can't be (DevTools open on the tab). */
  async function hands(run) {
    if (run.syntheticOnly) return false;
    return realInput.ensure(run.tabId);
  }

  /** The user's yes. A no ends the task, which browser-agent.js does: it's told the step was refused, or not answered. */
  async function asks(run, label, keep = null) {
    run.approvals ||= 0;
    const said = await approve(run, label, keep);
    if (said === null) run.unanswered = label;
    if (!said) return false;
    run.approvals++;
    return true;
  }

  /** The user's say-so for a step, where the rules call for it: true to go ahead; 'asked' when they were asked and said yes. */
  async function allowed(run, about, label, how = {}) {
    if (!requiresConfirmation(await boundary(), about.category)) return true;
    // `keep`: what a yes to it is kept as, so it isn't asked another day (common/allowed.js).
    // Asked about every step, by the setting that says so: then none is kept, nor let by.
    const keep = about.near && !requiresConfirmation(await boundary(), 'browse') ? keepFor(run, about, await chrome.tabs.get(run.tabId).catch(() => null), how) : null;
    return (await asks(run, label, keep)) && 'asked';
  }

  /** A step as it's to be judged: a move in the game he was asked to play is one like any other (agent-play.js). */
  async function eased(run, about, how) {
    if (about?.category !== 'sensitive' || !about.near) return about;
    return isMove(run, about, await chrome.tabs.get(run.tabId).catch(() => null), how) ? { ...about, category: 'browse' } : about;
  }

  /**
   * As `allowed`, for a press that may be one of several alike: a yes to the same button here, with something else
   * picked, stands (and is said to, when it's asked for); and so does one just given to doing this very thing again.
   */
  async function given(run, about, once, label, how) {
    const each = requiresConfirmation(await boundary(), 'browse');
    if (each || about.category !== 'sensitive') return allowed(run, about, label, how);
    if (once.agreed) return 'asked';
    const cover = coveredBy(run, about, once.effect, await chrome.tabs.get(run.tabId).catch(() => null));
    if (cover && run.leave?.has(cover)) return true;
    const said = await allowed(run, about, `${label}${covers(cover)}`, how);
    if (said === 'asked' && cover) (run.leave ||= new Set()).add(cover);
    return said;
  }

  /** A site the user said no to opening in this task: closed by any link or address. Never one the task was on already. */
  const shutIn = (run, address) => {
    const site = closedSite(run.refused, address);
    return site && !site.includes('/') && run.on?.has(hostOf(address)) ? '' : site;
  };

  /** The user's answer to a question of ours: which of `choices`, or their own words when they said something else. */
  async function pick(run, asked, choices) {
    const answer = await question(run, asked, choices);
    return { said: String(answer || '').replace(/\s+/g, ' ').trim().slice(0, 200), name: answer ? chooserPick(choices.map((name, index) => ({ id: String(index), name })), answer)?.name || '' : '' };
  }

  /** Whether this press goes on with what the page asked after the last one ("Delete report.pdf for good?"), or leaves it. */
  function answers(run, about, { enter = false } = {}) {
    const { buttons = [], dialog = '' } = run.asking || {};
    if (!buttons.includes(about.ref) && !(dialog && about.dialog === dialog)) return '';
    const name = about.name || about.label || '';
    if (leaves(name)) return 'no';
    return buttons.includes(about.ref) || (enter && about.field) ? 'yes' : '';
  }

  /** What was begun and is known not to have been done stands as it did before. */
  function takeBack(run, begun) {
    for (const { key, before } of begun || []) run.effects.undone(key, before);
  }

  /** The page's question left: what it was about wasn't done, if it's known to have been what the page was asking. */
  const letGo = (run, on) => { if (on?.sure) takeBack(run, on.begun); };

  /**
   * Before something is sent, bought or deleted: whether this task has done it already. 2026-12-24: a message sent, its
   * "sent" missed, was sent again by the next way of doing the same task. Only the very same thing, to the same one, is
   * known as done; one nearly the same, or to nobody the page names, may be another, and that's the user's to say.
   * @returns {Promise<{effect?:object, on?:object, own?:boolean, stop?:object}>}  `effect`: to be written down as it's
   *   tried; `on`: the one begun already that this press goes on with; `own`: that one only opened the way to it, and
   *   it's `effect` that's sent; `stop`: the step's result, for one that isn't to be done
   */
  async function onlyOnce(run, about, options) {
    if (!run.effects) return {};
    const tab = await chrome.tabs.get(run.tabId).catch(() => null);
    const effect = effectOf(about, tab?.url, options);
    const on = run.asking;
    const answer = on ? answers(run, about, options) : '';
    if (answer === 'no') {
      letGo(run, on);
      run.asking = null;
      return {};
    }
    // The message written after "Post" was pressed is what's sent, not that press: on the record by its own words, so that
    // they aren't sent a second time by another box (2026-12-24, they were).
    const own = !!on && effect?.kind === 'send' && effect.words && on.effect.kind === 'send' && !on.effect.words;
    if (answer === 'yes' && own) {
      const next = await notYet(run, about, effect);
      return next.stop ? next : { ...next, on, own };
    }
    if (answer === 'yes') {
      // The next step of buying is a thing of its own too ("Buy now", then "Place your order"); a second "Delete" isn't.
      const next = effect && effect.kind === 'buy' && on.effect.kind === 'buy' && !on.begun.some(({ key }) => key === keyOf(effect)) ? await notYet(run, about, effect) : {};
      return next.stop ? next : { ...next, on };
    }
    if (!effect) return {};
    // Sent some other way than by what the page asked: known to have been only asking, that one sent nothing.
    if (own) letGo(run, on);
    // Pressed again with its question left unanswered: whether anything came of the first isn't known, so it's as any other.
    return notYet(run, about, effect);
  }

  async function notYet(run, about, effect) {
    const key = keyOf(effect);
    const state = run.effects.state(key);
    const list = run.effects.list();
    const earlier = state ? list.find((one) => one.key === key) : !effect.picks && run.effects.alike(key) ? earlierEffect(list, effect) : null;
    if (!earlier) return { effect };
    const what = earlier.label || about.name;
    const stop = (text, ok = false) => ({ stop: { ok, target: about.name, text } });
    // Their own words for what to do instead are for the agent to go by, not a no.
    const instead = (said) => stop(`Not done: asked about it, the user answered “${said}”. Do what that says.`);
    if (state !== 'uncertain') {
      if (state === 'done' && effect.sure) return stop(`Already done in this task: ${what}. It isn’t done twice: carry on with what’s left.`);
      const other = 'It’s a different one';
      const { said, name } = await pick(run, state ? `I’ve already done this once: ${what}. Is this a different one?` : `I ${earlier.state === 'done' ? 'already did' : 'may already have done'} something very like this: ${what}. Is this a different one?`, [other, 'Don’t do it again']);
      const plain = sameText(said);
      if (name === other || (!name && (/^(?:yes|yeah|yep|yup)\b/.test(plain) || (/\b(?:different|another|new one)\b/.test(plain) && !/\b(?:not|isnt)\b/.test(plain))))) return { effect: { ...effect, ...(state ? { another: list.length } : {}) }, ...(state && effect.kind === 'send' && !effect.words ? { agreed: true } : {}) };
      if (said && !name && plain.split(' ').length > 2 && !/\b(?:dont|do not|not|leave|stop|same)\b/.test(plain)) return instead(said);
      return stop(`Not done: ${said ? `it was already done once in this task (${what}), and the user doesn’t want it again` : `it may have been done once already in this task (${what}), and nobody answered whether this is another`}. Carry on with what’s left.`);
    }
    // Tried, and not known to have worked: looked for on the page first, and then the user is asked.
    if (!run.looked) return stop(`This may have gone through already (${what}), so it wasn’t done again. Look for it on the page first (the conversation, the sent folder, the orders).`);
    const again = 'It didn’t, so do it again';
    const { said, name } = await pick(run, `I’m not sure this went through: ${what}. Did it?`, ['It went through', again]);
    const went = name ? name !== again : wentThrough(said);
    if (went === false) { run.effects.undone(earlier.key); return { effect, ...(effect.kind === 'send' && !effect.words ? { agreed: true } : {}) }; }
    if (went) { run.effects.done(earlier.key); return stop('Not done again: the user says it went through the first time. Carry on with what’s left.', true); }
    if (said) return instead(said);
    return stop(`Not done again: nobody could say whether it went through (${what}). Finish with success false and say that.`);
  }

  /**
   * Written down as uncertain just before it's tried, so one cut off part way is never simply done again; and how the
   * thing itself stands, for telling afterwards whether it went (cameOf).
   */
  async function trying(run, { effect, on, own = false }, label, { ref = '', name = '', typed = false } = {}) {
    if (!effect && !on) return;
    if (own) takeBack(run, on.begun);
    const begun = own ? [] : [...(on?.begun || [])];
    if (effect) {
      // What went, and to whom, for the question the user may be asked about it later: "Click “Send”" says neither.
      const words = effect.kind === 'send' && !label.includes(effect.text.slice(0, 20)) ? ` (${quoted(effect.text)}${effect.to && !effect.to.startsWith('/') ? ` to ${effect.to.slice(0, 40)}` : ''})` : '';
      const key = keyOf(effect);
      begun.push({ key, before: run.effects.begin(key, `${label}${words}`) });
    }
    const about = own ? effect : on?.effect || effect;
    run.acting = { effect: about, begun, ref, name };
    run.looked = false;
    run.asking = null;
    const stood = await page(run.tabId, 'stand', { before: true, ref, text: about.words ? about.text : '', typed, on: !!on && !own }).catch(() => null);
    Object.assign(run.acting, { before: stood?.page || '', cut: !!stood?.cut });
  }

  /**
   * What it came to, said with the step's result; the record is put right by it. The page is looked at once by the model
   * (run.went, browser-agent.js), which has the page's text for data and no say in anything but this.
   */
  async function settled(run, after) {
    const { effect, begun, ref, name, before, cut } = run.acting;
    await sleep(lateMs, run.signal);
    const now = await page(run.tabId, 'stand', { ref, text: effect.words ? effect.text : '' }).catch(() => null);
    const label = run.effects.list().find(({ key }) => key === begun[0]?.key)?.label || name;
    const text = effect.words ? effect.text : '';
    const pages = { before, after: now?.page || '', short: !!cut && !!now?.same, long: !!now?.cut };
    // "Nothing changed" is of the page's own elements alone: beside words new in a frame of it, it would be wrong.
    const news = !now?.same ? (now?.page ? '' : after.news) : after.changed === false ? '' : after.text;
    const verdict = now?.ok && run.went && !onlyOpened(effect, now) ? await run.went({ kind: effect.kind, label, text, facts: factsOf(effect, now), ...pages, news }).catch(() => null) : null;
    const { came, buttons, dialog, sure, opened } = cameOf(effect, now, { verdict, pressed: name, told: saysMore({ ...pages, text }) });
    if (came === 'done') for (const { key } of begun) run.effects.done(key);
    if (came === 'undone') takeBack(run, begun);
    if (came === 'asking') run.asking = { effect, begun, buttons, dialog, sure };
    if (opened) return '';
    const shows = verdict?.why && (came === 'done' || verdict.state !== 'done') ? ` (what the page shows, as data: ${verdict.why})` : '';
    return came === 'done' ? ` It went through, by a look at the page${shows}.`
      : came === 'undone' ? ` It didn’t go through${shows}: see to what the page wants first.`
        : came === 'asking' ? ` The page asks about it first: nothing is done until that’s answered${shows}.`
          : ` It isn’t clear that it went through${shows}: look before doing anything more about it, and never just do it again.`;
  }

  /**
   * After the user's yes, which takes seconds: the press goes where the thing they said yes to is now, and only if
   * it's still that thing. Until 2026-12-11 it went to the point taken before they were asked: in a mail list a new
   * message came in meanwhile, every row moved down, and the Delete pressed was the row above the one they'd agreed to.
   * @returns {{at:object}|{error:string}}
   */
  async function stillThere(run, input, about, where, moved) {
    let at = where;
    if (input.ref && !moved) {
      const found = await locate(run, { ref: input.ref });
      if (found.error) return { error: `It went from the page while the user was being asked, so nothing was pressed. ${found.error}` };
      at = { ...where, x: found.x, y: found.y };
    }
    const now = await page(run.tabId, 'about', { where: { x: at.x, y: at.y }, kind: 'click' });
    const wanted = moved ? where.name : about.name;
    const same = now?.ok && (now.ref && about.ref && !moved ? now.ref === about.ref : !wanted || now.name === wanted);
    return same ? { at } : { error: `The page changed while the user was being asked: what is there now isn’t ${quoted(wanted || 'what they said yes to')}, so nothing was pressed. Look at the page again.` };
  }

  /** Where a ref or coordinate is on the page now, scrolled into view if a ref isn't. */
  async function locate(run, input) {
    if (input.ref) {
      const found = await page(run.tabId, 'point', { ref: input.ref });
      if (!found?.ok) return { error: found?.detail || 'That ref couldn’t be found.', gone: !!found?.gone };
      return { x: found.x, y: found.y, name: found.name, role: found.role, ref: input.ref };
    }
    if (input.point) {
      const at = pagePoint(input.point, frames.get(run.tabId));
      if (at.error) return at;
      return { x: at.x, y: at.y, name: '', role: '', point: input.point };
    }
    const view = await page(run.tabId, 'view');
    return { x: (view?.width || 800) / 2, y: (view?.height || 600) / 2, name: '', role: '' };
  }

  /**
   * The chooser guard: a press on one of a page's "who's there" choices (a profile, an account) goes ahead only for
   * the one the user named, in this task or before; with none named they're asked, and nothing is pressed meanwhile.
   */
  async function chooser(run, about, at) {
    const seen = await observe(run).catch(() => null);
    if (!seen?.ok || !about.agentId) return { at };
    const step = chooserStep({ elements: seen.elements || [], targetId: about.agentId, goal: [run.goal, run.meant].filter(Boolean).join(' '),
      ways: run.ways || [], url: seen.url, title: seen.title });
    if (!step) return { at };
    const elsewhere = async (id) => {
      const other = await page(run.tabId, 'pointForAgent', { id });
      return other?.ok ? { x: other.x, y: other.y, name: other.name } : null;
    };
    if (step.do === 'click') {
      if (step.elementId === about.agentId) return { at };
      const other = await elsewhere(step.elementId);
      return other ? { at: other, note: ` (on the ${step.about} screen, ${step.name} is the one the user chose)` } : { at };
    }
    run.chooserAsked ||= new Set();
    const key = `${step.about}|${step.options.join('|')}`;
    if (run.chooserAsked.has(key)) return { refuse: `The user didn’t choose a ${step.about} when asked. Don’t pick one: finish with success false and say you weren’t sure which to use.` };
    run.chooserAsked.add(key);
    const answer = await question(run, step.question, step.options);
    if (!answer) return { refuse: `No answer came when the user was asked which ${step.about} to use. Finish with success false and say you weren’t sure which to use.` };
    const meant = chooserPick(step.choices, answer, { strict: true, plainly: true }) || chooserPick(step.choices.slice(0, step.options.length), answer);
    if (!meant) return { refuse: `The user answered “${String(answer).slice(0, 80)}”, which names none of the choices: do what it says, but don't pick one of them yourself.` };
    run.chose?.push({ about: step.about, choice: meant.name.slice(0, 80) });
    run.ways = [...(run.ways || []), `${step.about}: ${meant.name}`];
    const target = meant.ids.includes(about.agentId) ? at : await elsewhere(meant.id);
    return target ? { at: target, note: ` (the user chose ${meant.name})` } : { refuse: `The user chose ${meant.name}, which is no longer on the page. Read the page again.` };
  }

  /**
   * The page as it is just before the first press or key of a step: what it's set against afterwards. `afresh`: for one
   * the user was asked about, which may have taken them a minute, or that's to be told apart from the batch before it.
   */
  async function ready(run, { drawn = false, afresh = false } = {}) {
    if (drawn) run.drawn = true;
    if (run.before?.tabId === run.tabId && !afresh) return;
    const tab = await chrome.tabs.get(run.tabId).catch(() => null);
    const tabs = new Set((await chrome.tabs.query({}).catch(() => [])).map((other) => other.id));
    await page(run.tabId, 'mark').catch(() => undefined);
    run.before = { tabId: run.tabId, url: tab?.url || '', tabs };
  }

  /** The step's over: the next starts from the page as it is then. */
  function over(run) {
    run.before = null;
    run.drawn = false;
  }

  async function loaded(run) {
    let tab = await chrome.tabs.get(run.tabId).catch(() => null);
    for (const until = Date.now() + LOAD_MS; tab?.status === 'loading' && Date.now() < until && !run.signal?.aborted;) {
      await sleep(150, run.signal);
      tab = await chrome.tabs.get(run.tabId).catch(() => null);
    }
    return tab;
  }

  /** The page a step landed on, once it has settled: read here, so that seeing it isn't another turn of the model. */
  async function arrived(run, { settled = false } = {}) {
    if (!settled) await page(run.tabId, 'changes');
    const read = await page(run.tabId, 'read', { options: { filter: 'visible', maxChars: ARRIVED_CHARS } });
    if (!read?.ok || !read.text) return '';
    seen(run, [read.url, ...(read.links || [])]);
    return `\nThe page now:\n${read.text}`;
  }

  /**
   * What a step did, once the page has settled: where it went, a tab that opened, and what on it is new, altered or
   * gone (page-refs.js changes). `more`: a step of a batch with others after it, which is only waited out: the last
   * one says what they all did.
   * @returns {Promise<{text:string, changed?:boolean, news?:string}>}  `changed` undefined when the page can't say
   */
  async function aftermath(run, { more = false } = {}) {
    const before = run.before;
    // Long enough for a link's navigation to have started, which is what's looked for.
    await sleep(more ? 40 : 80, run.signal);
    let tab = await loaded(run);
    let after = await page(run.tabId, 'changes', { options: { quick: more } });
    // A press whose page took a moment to begin going.
    if ((await chrome.tabs.get(run.tabId).catch(() => null))?.status === 'loading') {
      tab = await loaded(run);
      after = await page(run.tabId, 'changes', { options: { quick: more } });
    } else tab = await chrome.tabs.get(run.tabId).catch(() => null) || tab;
    const notes = [];
    const moved = !!(tab && before?.url && tab.url !== before.url);
    if (moved) notes.push(` The page went to ${tab.url.slice(0, 160)}.`);
    const opened = before ? (await chrome.tabs.query({}).catch(() => [])).filter((other) => !before.tabs.has(other.id) && other.openerTabId === run.tabId) : [];
    if (opened.length) notes.push(` It opened a new tab (${opened.map((other) => other.id).join(', ')}): use tabs switch to work there.`);
    if (more) return { text: notes.join('') };
    const told = after?.ok && typeof after.text === 'string';
    if (told) seen(run, after.links || []);
    if ((told && after.fresh) || (moved && !(told && after.text))) {
      const landed = await arrived(run, { settled: !!after?.ok });
      return { text: `${notes.join('')}${landed}`, changed: true, news: landed };
    }
    if (!told) return { text: notes.join(''), ...(moved || opened.length ? { changed: true } : {}) };
    return { text: `${notes.join('')}${after.text ? `${after.changed === false ? ' ' : '\n'}${after.text}` : ''}`, changed: after.changed || moved || opened.length > 0 || after.changed, focus: after.focus || '', news: after.news || '' };
  }

  // ---------------------------------------------------------------------------
  // Pictures
  // ---------------------------------------------------------------------------
  async function screenshot(run, { region = null } = {}) {
    const tabId = run.tabId;
    if (run.codeTypedAt && Date.now() - run.codeTypedAt < CODE_PICTURE_MS) return { ok: false, text: 'No screenshots for a couple of minutes after a texted code was typed: use read_page to see how the sign-in went.' };
    if (!(await hands(run))) return { ok: false, text: 'Screenshots need Chrome’s debugger for this tab, which isn’t available (is DevTools open on it?). Use read_page.' };
    const view = await page(tabId, 'view');
    if (!view?.ok) return { ok: false, text: view?.detail || 'The page couldn’t be measured.' };
    const frame = frames.get(tabId);
    let clip;
    if (region) {
      if (!frame) return { ok: false, text: 'Take a screenshot before zooming into one.' };
      const [x0, y0, x1, y1] = region;
      const a = pagePoint([x0, y0], frame);
      const b = pagePoint([Math.min(x1, frame.imageWidth), Math.min(y1, frame.imageHeight)], frame);
      if (a.error || b.error) return { ok: false, text: a.error || b.error };
      const width = Math.max(4, b.x - a.x);
      const height = Math.max(4, b.y - a.y);
      // Up to the screenshot's size again, from a part of it: a closer look, never past the real pixels × 2.
      const scale = Math.min(2, SHOT.edge / Math.max(width * view.dpr, height * view.dpr));
      clip = { x: view.scrollX + a.x, y: view.scrollY + a.y, width, height, scale };
    } else {
      clip = { x: view.scrollX, y: view.scrollY, width: view.width, height: view.height, scale: shotScale(view.width, view.height, view.dpr) };
    }
    await layer(tabId, { hidden: true });
    let data;
    try {
      data = await realInput.capture(tabId, { clip, quality: SHOT.quality });
    } catch (error) {
      return { ok: false, text: `The screenshot couldn’t be taken: ${String(error?.message || error).slice(0, 160)}` };
    } finally {
      await layer(tabId, { hidden: false });
    }
    const size = jpegSize(data) || { width: Math.round(clip.width * clip.scale * view.dpr), height: Math.round(clip.height * clip.scale * view.dpr) };
    // Password and payment fields never reach a model, even as pictures, nor in a closer look at part of the page:
    // there each is moved to where it is in the part looked at. (Until 2026-12-11 a zoom left every one uncovered.)
    const masks = (view.masks || []).map((mask) => (region ? { ...mask, x: mask.x - (clip.x - view.scrollX), y: mask.y - (clip.y - view.scrollY) } : mask))
      .filter((mask) => !region || (mask.x < clip.width && mask.y < clip.height && mask.x + mask.w > 0 && mask.y + mask.h > 0));
    if (masks.length) {
      // A picture with such a field in it that can't be covered isn't sent.
      if (!cover) return { ok: false, text: 'There’s a password or payment field there, and it can’t be greyed out of a picture here: use read_page.' };
      try {
        data = await cover(data, masks, size.width / (region ? clip.width : view.width));
      } catch {
        return { ok: false, text: 'There’s a password or payment field there, and it couldn’t be greyed out of the picture: use read_page.' };
      }
    }
    if (!region) frames.set(tabId, { imageWidth: size.width, imageHeight: size.height, viewWidth: view.width, viewHeight: view.height });
    return { ok: true, image: { mimeType: 'image/jpeg', data },
      text: region ? `A closer look at [${region.join(', ')}]. Coordinates still mean pixels of the full screenshot.${masks.length ? ' Password and payment fields are greyed out.' : ''}`
        : `Screenshot of the page, ${size.width}×${size.height}.${masks.length ? ' Password and payment fields are greyed out.' : ''}` };
  }

  // ---------------------------------------------------------------------------
  // The tools
  // ---------------------------------------------------------------------------
  async function press(run, input, { status } = {}) {
    const tabId = run.tabId;
    const at = await locate(run, input);
    if (at.error) return { ok: false, gone: at.gone, text: at.error };
    await status?.(at.name);
    const about = await page(tabId, 'about', { where: input.ref ? { ref: input.ref } : { x: at.x, y: at.y }, kind: 'click' });
    if (!about?.ok) return { ok: false, target: at.name, text: about?.sensitive ? 'That’s a password or payment field: only the user fills those.' : about?.detail || 'The page couldn’t say what is there.' };
    const guard = about.chooser ? await chooser(run, about, at) : { at };
    if (guard.refuse) return { ok: false, target: about.name || at.name, text: guard.refuse };
    // What the press is on, as the page says: or, the guard having moved it, the choice the user named.
    const name = guard.at !== at ? guard.at.name || about.name : about.name || at.name;
    const verb = input.clicks === 2 ? 'Double-click' : input.clicks === 3 ? 'Triple-click' : input.button === 'right' ? 'Right-click' : 'Click';
    const shut = shutIn(run, about.url);
    if (shut) return { ok: false, refused: true, site: shut, target: name, text: `The user said no to opening ${shut} in this task, so it wasn’t pressed.` };
    const judged = await eased(run, { ...about, name });
    const once = await onlyOnce(run, judged);
    if (once.stop) return once.stop;
    const label = `${verb} ${quoted(name || 'that')}`;
    const said = await given(run, judged, once, label);
    if (!said) {
      letGo(run, once.on);
      return { ok: false, refused: true, target: name, text: 'The user said no, so it wasn’t pressed.' };
    }
    let where = guard.at;
    if (said === 'asked') {
      const now = await stillThere(run, input, about, where, guard.at !== at);
      if (now.error) return { ok: false, target: name, text: now.error };
      where = now.at;
    }
    const real = await hands(run);
    if (!real && !about.agentId) return { ok: false, target: name, text: 'Chrome’s debugger isn’t available on this tab (is DevTools open?), and there is no control there to press another way.' };
    await ready(run, { drawn: about.drawn, afresh: said === 'asked' || !!once.effect || !!once.on });
    await trying(run, once, label, { ref: about.ref || '', name });
    if (!real) return fallbackClick(run, about, name);
    const modifiers = String(input.modifiers || '').toLowerCase().split('+').reduce((bits, key) =>
      bits | ({ alt: 1, option: 1, ctrl: 2, control: 2, cmd: 4, command: 4, meta: 4, shift: 8 }[key.trim()] || 0), 0);
    let pressing = false;
    try {
      // The pointer is there first, so the page's hover happens while the drawn cursor glides over: no pause of its own.
      await realInput.hover(tabId, where.x, where.y);
      await layer(tabId, { glow: true, cursor: { x: where.x, y: where.y } });
      await layer(tabId, { cursor: { x: where.x, y: where.y, press: true } });
      pressing = true;
      await realInput.click(tabId, where.x, where.y, { button: input.button || 'left', count: input.clicks || 1, modifiers, settleMs: 0 });
    } catch (error) {
      if (!pressing) {
        takeBack(run, run.acting?.begun);
        return { ok: false, target: name, text: `It couldn’t be pressed (${String(error?.message || error).slice(0, 120)}).` };
      }
      return { ok: false, uncertain: true, target: name, text: `The press may not have landed (${String(error?.message || error).slice(0, 120)}). Look before trying again.` };
    }
    const what = `${about.role && about.role !== 'page' ? `${about.role} ` : ''}${name ? quoted(name) : ''}`.trim() || 'the page';
    return { ok: true, target: name, text: `${verb}ed ${what}${input.ref ? ` [${input.ref}]` : ` at (${Math.round(input.point?.[0] ?? where.x)}, ${Math.round(input.point?.[1] ?? where.y)})`}.${guard.note || ''}` };
  }

  /** Without the debugger, a click the page script makes: fewer sites take it, but most do. */
  async function fallbackClick(run, about, name) {
    const result = await chrome.tabs.sendMessage(run.tabId, { type: 'jester/agent-execute', action: { action: 'click', elementId: about.agentId },
      options: { boundary: await boundary(), approved: true } }, { frameId: 0 }).catch(() => null);
    // The page saying that it wasn't pressed is sure of it; no answer isn't.
    if (result?.ok === false) takeBack(run, run.acting?.begun);
    return result?.ok ? { ok: true, target: name, text: `Clicked ${quoted(name)} (without Chrome's debugger, so check it took).` }
      : { ok: false, target: name, text: result?.detail || 'The click didn’t go through.' };
  }

  async function hover(run, input, { status } = {}) {
    const at = await locate(run, input);
    if (at.error) return { ok: false, gone: at.gone, text: at.error };
    await status?.(at.name);
    if (!(await hands(run))) return { ok: false, text: 'Pointing needs Chrome’s debugger, which isn’t available on this tab.' };
    await ready(run);
    await layer(run.tabId, { glow: true, cursor: { x: at.x, y: at.y } });
    await realInput.hover(run.tabId, at.x, at.y);
    return { ok: true, target: at.name, text: `Pointing at ${at.name ? quoted(at.name) : `(${Math.round(at.x)}, ${Math.round(at.y)})`}.` };
  }

  async function drag(run, input, { status } = {}) {
    let from = await locate(run, { ref: input.from.ref, point: input.from.point });
    if (from.error) return { ok: false, gone: from.gone, text: `Start: ${from.error}` };
    const to = await locate(run, { ref: input.to.ref, point: input.to.point });
    if (to.error) return { ok: false, gone: to.gone, text: `End: ${to.error}` };
    // Bringing the end into view may have moved the start.
    if (input.from.ref && input.to.ref) from = await locate(run, { ref: input.from.ref });
    await status?.(from.name);
    const about = await page(run.tabId, 'about', { where: { x: from.x, y: from.y }, kind: 'click' });
    if (!about?.ok) return { ok: false, text: about?.detail || 'The page couldn’t say what is there.' };
    if (!(await allowed(run, about, `Drag ${quoted(about.name || 'that')}`))) return { ok: false, refused: true, text: 'The user said no, so nothing was dragged.' };
    if (!(await hands(run))) return { ok: false, text: 'Dragging needs Chrome’s debugger, which isn’t available on this tab.' };
    await ready(run, { drawn: about.drawn });
    await layer(run.tabId, { glow: true, cursor: { x: from.x, y: from.y } });
    await realInput.drag(run.tabId, from, to);
    await layer(run.tabId, { cursor: { x: to.x, y: to.y } });
    return { ok: true, target: about.name, text: `Dragged from (${Math.round(from.x)}, ${Math.round(from.y)}) to (${Math.round(to.x)}, ${Math.round(to.y)}).` };
  }

  async function type(run, input, { status } = {}) {
    if (input.ref) {
      const clicked = await press(run, { ref: input.ref, button: 'left', clicks: 1 }, { status });
      if (!clicked.ok) return clicked;
    }
    const about = await page(run.tabId, 'about', { where: { focused: true }, kind: 'type' });
    if (!about?.ok) return { ok: false, text: about?.sensitive ? 'That’s a password or payment field: only the user types there.' : about?.detail || 'There’s nowhere to type.' };
    await status?.(about.name);
    const into = about.field && about.name ? ` into ${quoted(about.name)}` : '';
    // Each line break is an Enter (real-input.js), which may send the message or submit the form: judged as that
    // too, and said. Until 2026-12-11 only the typing was judged, and the question showed no line break at all.
    const enters = (String(input.text).match(/\r\n|\r|\n/g) || []).length;
    let judged = about;
    if (enters) {
      const enter = await page(run.tabId, 'about', { where: { focused: true }, kind: 'press_key', extra: { key: 'Enter' } });
      if (!enter?.ok) return { ok: false, text: enter?.detail || 'There’s nowhere to type.' };
      if (enter.category === 'sensitive') judged = { ...about, category: 'sensitive', draft: enter.draft, near: enter.near, url: enter.url, ...(enter.dialog ? { dialog: enter.dialog } : {}) };
      judged = await eased(run, judged, { enter: true, text: input.text.trim() });
    } else judged = await eased(run, judged, { typing: true, text: input.text });
    const lines = enters ? `, pressing Enter ${enters === 1 ? `after ${quoted(String(input.text).split(/\r\n|\r|\n/)[0])}` : `${enters} times`} (it may send or submit it)` : '';
    const label = `Type ${quoted(input.text)}${into}${lines}`;
    const once = enters ? await onlyOnce(run, judged, { enter: true, text: input.text.trim() }) : {};
    if (once.stop) return once.stop;
    const said = await given(run, judged, once, label, enters ? { enter: true, text: input.text } : { typing: true });
    if (!said) {
      letGo(run, once.on);
      return { ok: false, refused: true, text: 'The user said no, so nothing was typed.' };
    }
    if (!(await hands(run))) return { ok: false, text: 'Typing needs Chrome’s debugger, which isn’t available on this tab.' };
    await ready(run, { drawn: about.drawn, afresh: said === 'asked' || !!once.effect });
    await trying(run, once, label, { ref: about.ref || '', name: about.name, typed: true });
    if (input.clear) {
      await realInput.combo(run.tabId, mac ? 'cmd+a' : 'ctrl+a', { mac });
      await realInput.combo(run.tabId, 'Backspace', { mac });
    }
    await realInput.type(run.tabId, input.text);
    return { ok: true, target: about.name, text: `Typed ${quoted(input.text)}${into || (about.field ? '' : ' (no field had the focus: the page got the keys)')}.` };
  }

  /**
   * A verification code that came by text, typed where the sign-in asks for it (enter_code): the box, or a figure in
   * each of a row of boxes, with Chrome's own keys. Asked of Jester Desktop for this tab's site; the boxes are marked
   * the user's own first, so what's typed is never read back to the model or shown in a picture. What comes back says
   * it was typed, never what.
   */
  async function enterCode(run, input, { status } = {}) {
    const tabId = run.tabId;
    if (!codeFor) return { ok: false, text: 'Codes that come by text need Jester Desktop linked, with Messages on: ask the user to type it.' };
    const tab = await chrome.tabs.get(tabId).catch(() => null);
    let url = null;
    try { url = new URL(tab?.url || ''); } catch { url = null; }
    // A code goes only to a secure page (or one on this computer), and only the site's own name goes to the app.
    if (!url || !(url.protocol === 'https:' || (url.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(url.hostname)))) return { ok: false, text: 'A code is only typed into a secure (https) page.' };
    const field = await page(tabId, 'codeField', { ref: input.ref });
    if (!field?.ok) return { ok: false, gone: !!field?.gone, text: field?.detail || 'That isn’t a field a code goes in.' };
    await status?.(field.name || 'the code field');
    const got = await codeFor(run, url.hostname);
    if (run.signal?.aborted) return { ok: false, text: 'Stopped.' };
    if (!got?.ok || typeof got.code !== 'string' || !got.code) return { ok: false, text: got?.why || 'No verification code came by text for this.' };
    // Waiting for it took a while: still the same site, and the same field, or it isn't typed at all.
    const nowTab = await chrome.tabs.get(tabId).catch(() => null);
    let nowHost = '';
    try { nowHost = new URL(nowTab?.url || '').hostname; } catch { nowHost = ''; }
    const fresh = nowHost === url.hostname ? await page(tabId, 'codeField', { ref: input.ref }) : null;
    if (!fresh?.ok) return { ok: false, text: 'The page changed while the code was on its way, so it wasn’t typed. Read the page again; if it still asks for the code, try enter_code again.' };
    if (!(await hands(run))) return { ok: false, text: 'Typing needs Chrome’s debugger, which isn’t available on this tab.' };
    const points = Array.isArray(fresh.points) ? fresh.points.filter((point) => Number.isFinite(point?.x) && Number.isFinite(point?.y)) : [];
    if (!points.length) return { ok: false, text: 'The code field couldn’t be found on screen.' };
    const code = got.code;
    const boxes = points.length > 1 && points.length >= code.length;
    await realInput.click(tabId, points[0].x, points[0].y, { button: 'left', count: 1, settleMs: 0 });
    if (!boxes) {
      // What the field holds already (a code tried before) goes first.
      await realInput.combo(tabId, mac ? 'cmd+a' : 'ctrl+a', { mac });
      await realInput.combo(tabId, 'Backspace', { mac });
    }
    await realInput.type(tabId, code);
    // A row of boxes that doesn't move on by itself: a figure typed into each.
    if (boxes) {
      const filled = await page(tabId, 'codeFilled');
      if (filled?.ok && filled.filled < Math.min(filled.boxes, code.length)) {
        for (let i = 0; i < code.length && i < points.length; i++) {
          await realInput.click(tabId, points[i].x, points[i].y, { button: 'left', count: 1, settleMs: 0 });
          await realInput.combo(tabId, 'Backspace', { mac });
          await realInput.type(tabId, code[i]);
        }
      }
    }
    // For a moment after, no picture of the page goes to the model: a code drawn where the page shows it is in one.
    run.codeTypedAt = Date.now();
    return { ok: true, target: field.name, text: `Typed the ${got.service ? `${got.service} ` : ''}verification code that came by text${boxes ? `, a figure in each of the ${points.length} boxes` : ''}. You never see it. If the page doesn’t go on by itself, press its Continue, Next or Verify, then check the sign-in worked.` };
  }

  /** What a key is where the focus is: Enter hands in, a letter or Backspace in a box types, Space on a button presses it. */
  const onKey = (key, about) => (key === 'Enter' ? { enter: true } : about.field ? { typing: true } : {});

  async function keys(run, input, { status } = {}) {
    const sequence = input.keys.trim().split(/\s+/);
    // Each key checked before any is pressed: a typo in the third shouldn't leave two pressed.
    let parsed;
    try { parsed = sequence.map((combo) => parseCombo(combo, { mac })); } catch (error) { return { ok: false, text: error.message }; }
    // What the keys would do where the focus is, by the rules: Enter submits, a letter types. Asked once for the lot,
    // about the most telling of them.
    let worst = null;
    let entering = null;
    for (const name of new Set(parsed.map((key) => (key.key.length === 1 ? 'a' : key.key)))) {
      const seenAs = await page(run.tabId, 'about', { where: { focused: true }, kind: 'press_key', extra: { key: name } });
      const about = seenAs?.ok ? await eased(run, seenAs, onKey(name, seenAs)) : seenAs;
      if (!about?.ok) return { ok: false, text: about?.sensitive ? 'The focus is in a password or payment field: only the user types there.' : about?.detail || 'There’s nowhere for keys to go.' };
      if (!worst || (about.category === 'sensitive' && worst.category !== 'sensitive')) worst = about;
      if (name === 'Enter' || (name === ' ' && !about.field)) entering = about;
    }
    // Past a key that moves the focus it's judged where the focus is then (below), and isn't about what's here.
    const first = parsed.findIndex((key) => key.key === 'Enter' || key.key === ' ');
    const moves = parsed.findIndex((key) => MOVES.test(key.key));
    // Shift and Enter is a new line.
    if (entering && ((moves >= 0 && moves < first) || parsed.every((key) => key.key !== 'Enter' || (key.modifiers & 8 && !(key.modifiers & 7))) && entering.field)) entering = null;
    const focus = worst;
    await status?.(focus?.name || '');
    const shut = entering && !entering.field ? shutIn(run, entering.url) : '';
    if (shut) return { ok: false, refused: true, site: shut, text: `The user said no to opening ${shut} in this task, so no key was pressed.` };
    const label = `Press ${input.keys}${worst?.name && worst.role !== 'page' ? ` in ${quoted(worst.name)}` : ''}`;
    const once = entering ? await onlyOnce(run, entering, { enter: true }) : {};
    if (once.stop) return once.stop;
    const said = await given(run, worst, once, label, entering && entering === worst ? { enter: true } : { typing: !!worst?.field && !entering });
    if (!said) {
      letGo(run, once.on);
      return { ok: false, refused: true, text: 'The user said no, so no key was pressed.' };
    }
    if (!(await hands(run))) return { ok: false, text: 'Keys need Chrome’s debugger, which isn’t available on this tab.' };
    await ready(run, { drawn: worst?.drawn, afresh: said === 'asked' || !!once.effect || !!once.on });
    await trying(run, once, label, { ref: entering?.ref || '', name: entering?.name || '' });
    // A key that moves the focus (Tab, an arrow) takes the keys after it somewhere that wasn't judged: an Enter, a
    // Space or a letter after one is judged where the focus is then, and asked about there if it must be. Until
    // 2026-12-11 "Tab Enter" in one call pressed a "Delete everything" button that Enter alone would have asked about.
    let moved = false;
    const judgedAt = new Set([worst?.ref || '']);
    let pressed = 0;
    for (let round = 0; round < input.repeat; round++) {
      for (const [index, combo] of sequence.entries()) {
        if (run.signal?.aborted) {
          if (!pressed) takeBack(run, run.acting?.begun);
          return { ok: false, text: 'Stopped.' };
        }
        const key = parsed[index];
        if (moved && (key.key === 'Enter' || key.key === ' ' || key.key.length === 1 || key.key === 'Backspace' || key.key === 'Delete')) {
          const lands = await page(run.tabId, 'about', { where: { focused: true }, kind: 'press_key', extra: { key: key.key.length === 1 ? 'a' : key.key } });
          const there = lands?.ok ? await eased(run, lands, onKey(key.key, lands)) : lands;
          if (!there?.ok) return { ok: false, text: `Pressed ${pressed} of the keys; then ${there?.sensitive ? 'the focus was in a password or payment field' : there?.detail || 'there was nowhere for them to go'}, so the rest weren’t pressed.` };
          const fresh = !judgedAt.has(there.ref || '');
          const onto = `Press ${combo}${there.name ? ` in ${quoted(there.name)}` : ''}`;
          const enters = key.key === 'Enter' || (key.key === ' ' && !there.field);
          const next = enters && (fresh || !run.acting) ? await onlyOnce(run, there, { enter: true }) : {};
          if (next.stop) return { ...next.stop, text: `Pressed ${pressed} of the keys. ${next.stop.text}` };
          if (fresh && !(await given(run, there, next, onto, onKey(key.key, there)))) {
            letGo(run, next.on);
            return { ok: false, refused: true, text: `Pressed ${pressed} of the keys; the user said no to ${combo}${there.name ? ` in ${quoted(there.name)}` : ''}, so it and the rest weren’t pressed.` };
          }
          await trying(run, next, onto, { ref: there.ref || '', name: there.name || '' });
          judgedAt.add(there.ref || '');
          moved = false;
        }
        await realInput.combo(run.tabId, combo, { mac });
        pressed += 1;
        if (MOVES.test(key.key)) moved = true;
      }
    }
    return { ok: true, target: focus?.name || '', text: `Pressed ${input.keys}${input.repeat > 1 ? ` ${input.repeat} times` : ''}.` };
  }

  async function scroll(run, input, { status } = {}) {
    const at = await locate(run, input);
    if (at.error) return { ok: false, gone: at.gone, text: at.error };
    await status?.(at.name);
    if (!(await hands(run))) return { ok: false, text: 'Scrolling needs Chrome’s debugger, which isn’t available on this tab.' };
    const distance = input.amount * 100;
    const [dx, dy] = { up: [0, -distance], down: [0, distance], left: [-distance, 0], right: [distance, 0] }[input.direction];
    const before = await page(run.tabId, 'view', { at: { x: at.x, y: at.y } });
    await ready(run, { drawn: before?.drawn });
    await realInput.wheel(run.tabId, at.x, at.y, dx, dy);
    // The wheel's own glide, before where it got to is read.
    await sleep(250, run.signal);
    const after = await page(run.tabId, 'view');
    const moved = before?.ok && after?.ok && (before.scrollY !== after.scrollY || before.scrollX !== after.scrollX);
    const where = after?.ok ? ` The page is scrolled ${Math.round(after.scrollY)} of ${Math.max(0, Math.round(after.docHeight - after.height))} down.` : '';
    return { ok: true, text: `Scrolled ${input.direction}${at.name ? ` over ${quoted(at.name)}` : ''}.${moved ? where : ' The page itself didn’t move (something inside it may have scrolled, or it was already at the end).'}` };
  }

  /**
   * One step. What it does to the page comes back with it: `changed` false when nothing on the page did.
   * @param {{status?:(name:string) => unknown, more?:boolean}} [options]  `more`: others follow it in its batch
   */
  async function act(run, tool, input, { status, more = false } = {}) {
    run.acting = null;
    run.unanswered = '';
    let outcome = await act1(run, tool, input, { status });
    // Nobody there to answer isn't a no: no site is closed by it, and nothing is taken for refused (2026-12-24).
    if (run.unanswered && !outcome.ok) outcome = { ok: false, target: outcome.target, unanswered: run.unanswered, text: 'The user was asked, and no answer came, so it wasn’t done.' };
    if (['read_page', 'page_text', 'find', 'screenshot'].includes(tool) && outcome.ok) run.looked = true;
    if (!DOES.has(tool) || !run.before) {
      if (!more) over(run);
      return outcome;
    }
    if (!outcome.ok) {
      // Stopped part way: the next step starts from the page as it is then.
      over(run);
      return outcome;
    }
    // Something sent or bought is looked at there and then, even part way through a batch.
    const quick = more && !run.acting;
    const after = await aftermath(run, { more: quick });
    const unsure = run.acting ? await settled(run, after) : '';
    // On a canvas or in a frame it can't be seen whether it did anything, and "nothing changed" would say that it didn't.
    const unseen = !quick && after.changed === false && run.drawn;
    if (!quick) over(run);
    if (unseen) return { ...outcome, text: `${outcome.text}${unsure || ' What’s drawn there, or in a frame, can’t be read, so what it did isn’t known: look at a picture of the page if you can.'}` };
    // Going into a field, or from one thing to the next by key, is what such a step is for, though the page is the same.
    const changed = after.changed === false && (after.focus === 'field' || (after.focus && tool === 'key')) ? undefined : after.changed;
    return { ...outcome, text: `${outcome.text}${unsure}${after.text}`, ...(changed === undefined ? {} : { changed }) };
  }

  async function act1(run, tool, input, { status } = {}) {
    const tab = await chrome.tabs.get(run.tabId).catch(() => null);
    if (!tab) return { ok: false, text: 'The task’s tab was closed.' };
    // However it was reached (a redirect, a script): a site they said no to isn't worked in.
    const shut = ['tabs', 'navigate'].includes(tool) ? '' : shutIn(run, tab.url);
    // Where it has been is never closed under it: a no to another of the same owner's sites isn't one to this.
    if (!closedSite(run.refused, tab.url)) (run.on ||= new Set()).add(hostOf(tab.url));
    if (shut) return { ok: false, text: `This is ${shut}, which the user said no to opening. Go back (navigate, go "back") and do without it.` };
    if (!['tabs', 'navigate', 'media', 'wait'].includes(tool)) {
      const reason = await pageAccess(tab);
      if (reason) return { ok: false, text: `Jester can’t read or act on this page: ${reason}. tabs and navigate still work.` };
    }
    switch (tool) {
      case 'read_page': {
        const read = await page(run.tabId, 'read', { options: { filter: input.filter, ref: input.ref, maxChars: input.max_chars } });
        if (read?.ok) seen(run, [read.url, ...(read.links || [])]);
        return read?.ok ? { ok: true, text: read.text } : { ok: false, gone: !!read?.gone, text: read?.detail || 'The page couldn’t be read.' };
      }
      case 'find': {
        const found = await page(run.tabId, 'find', { options: { query: input.query } });
        return found?.ok ? { ok: true, text: found.text } : { ok: false, text: found?.detail || 'The page couldn’t be searched.' };
      }
      case 'page_text': {
        const read = await page(run.tabId, 'text', { options: { maxChars: input.max_chars } });
        return read?.ok ? { ok: true, text: `From ${read.from}:\n${read.text}` } : { ok: false, text: read?.detail || 'The page’s text couldn’t be read.' };
      }
      case 'screenshot': return screenshot(run);
      case 'zoom': return screenshot(run, { region: input.region });
      case 'click': return press(run, input, { status });
      case 'hover': return hover(run, input, { status });
      case 'drag': return drag(run, input, { status });
      case 'type': return type(run, input, { status });
      case 'key': return keys(run, input, { status });
      case 'scroll': return scroll(run, input, { status });
      case 'scroll_to': {
        await ready(run);
        const moved = await page(run.tabId, 'scrollTo', { ref: input.ref });
        return moved?.ok ? { ok: true, text: moved.detail } : { ok: false, gone: !!moved?.gone, text: moved?.detail || 'It couldn’t be scrolled to.' };
      }
      case 'set_value': {
        const about = await page(run.tabId, 'about', { where: { ref: input.ref }, kind: 'select', extra: { value: input.value } });
        if (!about?.ok) return { ok: false, gone: !!about?.gone, text: about?.sensitive ? 'That’s a password or payment field: only the user fills those.' : about?.detail || 'That field couldn’t be found.' };
        await status?.(about.name);
        if (!(await allowed(run, await eased(run, about, { typing: true, text: String(input.value ?? '') }), `Set ${quoted(about.name || 'a field')} to ${quoted(input.value)}`, { typing: true, value: input.value }))) return { ok: false, refused: true, text: 'The user said no, so it wasn’t changed.' };
        await ready(run);
        const set = await page(run.tabId, 'setValue', { ref: input.ref, value: input.value });
        return set?.ok ? { ok: true, target: about.name, text: set.detail } : { ok: false, target: about.name, gone: !!set?.gone, text: set?.detail || 'It couldn’t be set.' };
      }
      case 'navigate': {
        const action = input.url ? { action: 'navigate', url: input.url } : { action: 'browser', op: input.go };
        const result = await execute(run, action);
        if (result?.ok && input.url) await page(run.tabId, 'layer', { options: { glow: true } });
        return { ok: !!result?.ok, refused: /not approved/i.test(result?.detail || ''), ...(result?.site ? { site: result.site } : {}),
          text: `${result?.detail || (result?.ok ? 'Done.' : 'It didn’t work.')}${result?.ok ? await arrived(run) : ''}` };
      }
      case 'tabs': {
        const result = await execute(run, { action: 'browser', ...input });
        const listed = [...(result?.tabs || []), ...(result?.items || [])].slice(0, 40)
          .map((entry) => `${entry.id ?? entry.tabId ?? ''} ${entry.active ? '(this one) ' : ''}${String(entry.title || '').slice(0, 80)} — ${String(entry.url || '').slice(0, 120)}`.trim());
        if (result?.ok && Number.isInteger(result.tabId)) await layer(run.tabId, { glow: true });
        const there = result?.ok && ['open', 'search', 'switch', 'next', 'previous', 'back', 'forward', 'reload'].includes(input.op) ? await arrived(run) : '';
        return { ok: !!result?.ok, refused: /not approved/i.test(result?.detail || ''), ...(result?.site ? { site: result.site } : {}), text: `${result?.detail || (result?.ok ? 'Done.' : 'It didn’t work.')}${listed.length ? `\n${listed.join('\n')}` : ''}${there}` };
      }
      case 'media': {
        const result = await execute(run, { action: 'command', actionId: input.control });
        return { ok: !!result?.ok, text: result?.detail || (result?.ok ? 'Done.' : 'It didn’t work.') };
      }
      case 'wait':
        await ready(run);
        await sleep(input.seconds * 1000, run.signal);
        return { ok: true, text: `Waited ${input.seconds} second${input.seconds === 1 ? '' : 's'}.` };
      case 'enter_code':
        return enterCode(run, input, { status });
      default:
        return { ok: false, text: `There’s no tool called ${tool}.` };
    }
  }

  /** What a step not taken yet would come to, by words alone, for one whose control isn't on the page to be asked. */
  const wouldAsk = (words) => SENDS.test(words) || BUYS.test(words) || DELETES.test(words) || /\b(?:sign|log) (?:in|out|up)\b/i.test(words);

  /**
   * What a planned step finds (agent-ways.js): whether what it needs is there now, and whether the user would be asked.
   * Nothing is done, and nothing is allowed by it: the step is judged again when it's taken.
   * @returns {Promise<{seen:'now'|'later'|'look'|'gone', asks:boolean, closed?:boolean}>}  `closed`: it leads to a site they said no to
   */
  async function judge(run, step) {
    const wants = async (category) => requiresConfirmation(await boundary(), category);
    if (step.kind === 'open' || step.url) {
      if (step.url && (!webPage(step.url) || shutIn(run, step.url))) return { seen: 'gone', asks: false };
      if (step.url) return { seen: 'now', asks: await wants(known(run, step.url) ? 'browse' : 'sensitive') };
    }
    if (step.ref) {
      const about = await page(run.tabId, 'about', { where: { ref: step.ref }, kind: step.kind === 'type' ? 'type' : 'click' });
      if (about?.ok) {
        if (shutIn(run, about.url)) return { seen: 'gone', asks: false, closed: true };
        return { seen: 'now', asks: await wants((await eased(run, about, step.kind === 'type' ? { typing: true, text: step.text || '' } : {})).category) };
      }
      // A field that's the user's alone to fill: this way can't be done by him.
      if (about?.sensitive) return { seen: 'gone', asks: false };
    }
    return { seen: step.where === 'look' || step.kind === 'look' ? 'look' : 'later', asks: await wants(wouldAsk(step.do) ? 'sensitive' : 'browse') };
  }

  /**
   * The task's tab made ready: Chrome's debugger attached first, since its "started debugging" bar takes height from
   * the page as it appears and a page centred in the window moves with it; then the glowing edge.
   */
  async function begin(run) {
    if (!run.syntheticOnly && !realInput.attached?.(run.tabId) && await realInput.ensure(run.tabId).catch(() => false)) await sleep(250, run.signal);
    const tab = await chrome.tabs.get(run.tabId).catch(() => null);
    // The page the user had in front when they asked is theirs to be on.
    run.on = new Set([hostOf(tab?.url)].filter(Boolean));
    await layer(run.tabId, { glow: true });
  }
  async function end(tabId) { if (Number.isInteger(tabId)) await layer(tabId, { done: true }); frames.delete(tabId); }

  return { act, judge, begin, end, frames };
}

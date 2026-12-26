/**
 * His screen on a phone (the user, 2026-12-07, from their Figma "AI Helper"): his latest reply big at the top, what
 * they said small above it, and the earlier lines of the chat a pull up from there; under it a row of cards to swipe
 * through (what the reply was made of, what he's doing for it, what it's waiting on them for: only the newest
 * request's, each with its × to close it); the orb at the bottom right, over the box to type in, and the orb is the
 * mic: a tap and he listens for one request, no name needed, and a tap while he listens stops him (2026-12-08), what
 * was being said answered; held, listening for his name goes on or off. Chats is a swipe right away, Settings a
 * swipe left.
 *
 * Only on a phone (`html.phone`: web/shim.js, or his iPhone app's page.js). The Mac's windows load this too and it
 * does nothing there: everything it draws is hidden till it's shown here, and phone.css is all `html.phone`.
 *
 * The chat going on is still drawn by home.js into #live-lines, the pending dots and what's being said (`.now`)
 * included: on the phone that list is the earlier lines, its newest exchange hidden from it (`.in-reply`) because
 * it's drawn big in #reply instead, from the same lines.
 */

import { cardElement, hasCompose, mediaTick, refreshCards, refreshMedia, tookAsking, updateCard, watchCards } from './cards.js';
import { lineCards, lineSources } from './chats.js';
import { closeGallery, galleryUp } from './gallery.js';
import { dismiss, haptic, isUp, onPhone, toast } from './toasts.js';
import { suggestionsFor } from './suggest.js';

/** The engine asleep (ENGINE.SLEEPING in the extension's constants, which only the app's pages can load). */
const SLEEPING = 'sleeping';

/** The orb in its corner: big enough to be its own, and over SMALL_PX so it keeps its full drawing (orb.js). */
export const PHONE_ORB_PX = 76;
/** Held this long, the orb turns listening for his name on or off rather than listening once. */
export const HOLD_MS = 500;
/** A swipe across his screen goes to Chats or Settings: this far sideways, and more sideways than up or down. */
const SWIPE_PX = 64;
/** What he's finished doing stays on its card this long, unless his reply comes first. */
const WORK_KEPT_MS = 20_000;
/**
 * What he's doing, with no word of it for this long, is taken down: its end was missed (the phone was put away, its
 * line to the server dropped, as the "done" went). A task at work says each step, far more often than this.
 */
const WORK_STALE_MS = 10 * 60_000;
/** Their line this soon after his question stopped waiting is their answer to it, not a new request (phone.js chat). */
const ANSWERED_MS = 10_000;
/** The server out of reach this long before it's said: a moment's drop as the phone wakes isn't news. */
const OFFLINE_MS = 4000;
/** Asked to restart and not back by now, it's more than a restart: it's said as any other time he can't be reached. */
const RESTART_SLOW_MS = 65_000;

const $ = (id) => document.getElementById(id);

/** A reply's first sentence, for a note while they're elsewhere: at most `most` long. */
export function firstSentence(text, most = 90) {
  const words = String(text ?? '').replace(/\s+/g, ' ').trim();
  let first = words.match(/^(.+?[.!?…])(?:\s|$)/)?.[1] || words;
  // "Done." says little alone: the next sentence with it, when there's room.
  if (first.length < 16 && first.length < words.length) first = words.match(/^(.+?[.!?…]\s+.+?[.!?…])(?:\s|$)/)?.[1] || words;
  return first.length <= most ? first : `${first.slice(0, most - 1).replace(/\s+\S*$/, '')}…`;
}

/**
 * The newest exchange of a chat: from what the user last said, and his lines after it. With nothing of theirs, his
 * last line. `start` is where it begins in the chat's lines (those before it are the earlier lines).
 * @param {{who:string, text:string}[]} lines
 * @returns {{start:number, you:object|null, replies:object[]}}
 */
export function latestExchange(lines = []) {
  const list = Array.isArray(lines) ? lines : [];
  let start = -1;
  for (let index = list.length - 1; index >= 0; index -= 1) {
    if (list[index]?.who === 'you') {
      start = index;
      break;
    }
  }
  if (start >= 0) return { start, you: list[start], replies: list.slice(start + 1).filter((line) => line?.who === 'jester') };
  const last = list.findLastIndex((line) => line?.who === 'jester');
  return last >= 0 ? { start: last, you: null, replies: [list[last]] } : { start: list.length, you: null, replies: [] };
}

/**
 * The cards a reply brought: the pictures or videos he found first, as they're what was asked for, then its `card`,
 * the rest of `cards[]`, and the web's results from its `sources` (less the pages those pictures are from).
 */
export function replyCards(line) {
  if (!line || line.hidden) return [];
  const cards = [];
  if (line.card && typeof line.card === 'object') cards.push(line.card);
  cards.push(...lineCards(line));
  const sources = lineSources(line);
  if (sources.length) cards.push({ kind: 'search', sources });
  return [...cards.filter((card) => card.kind === 'gallery'), ...cards.filter((card) => card.kind !== 'gallery')];
}

/** A card's place in the row, so the same thing is there once: its kind and id, or where it came from. */
export const cardKey = (card, fallback) => `${card?.kind || 'card'}:${card?.id !== undefined && card?.id !== null && card?.id !== '' ? card.id : fallback}`;

/**
 * Which request a card's of: the chat, and when they asked (their newest line's `at`, or where it is in the chat).
 * What one request brought shows only while it's the newest; a card closed is closed for that request.
 */
export function requestScope(chat = {}) {
  const lines = Array.isArray(chat?.lines) ? chat.lines : [];
  const { start, you } = latestExchange(lines);
  return `${String(chat?.id || '')}|${you ? String(you.at || `#${start}`) : '-'}`;
}

/** A task at work on one of their Macs (or that can be stopped): a card of its own, with its Stop, not a row of the rest. */
export const isMacTask = (one) => one?.stoppable === true || !!(one?.mac && typeof one.mac === 'object') || ['use_computer', 'use_browser'].includes(one?.tool);

const toolState = (state) => (state === 'done' ? 'ok' : state === 'failed' ? 'failed' : 'doing');

/**
 * A Mac's task as its card: at work, which Mac, the task, the step it's on and its Stop; over, a tool card of how
 * it went (cards.js macTaskView, toolView).
 * @param {{id:string, tool?:string, label?:string, text?:string, state?:string, mac?:{id?:string, name?:string}|null, stoppable?:boolean}} one
 * @param {boolean} stopping  Stop's been tapped, and it isn't over yet
 */
export function macTaskCard(one, stopping = false) {
  // A big job (hermes-jobs.js) is the same card, with a Stop, but it's Hermes's on his server, not a Mac's: `job`.
  const job = one.tool === 'big_job';
  const mac = one.mac && typeof one.mac === 'object' ? { id: String(one.mac.id || ''), name: String(one.mac.name || '') } : { id: '', name: '' };
  if (toolState(one.state) === 'doing')
    return { kind: 'tool', id: `mac-${one.id}`, live: true, work: String(one.id), ...(job ? { job: true } : { mac }), task: String(one.label || ''), step: String(one.text || ''), stoppable: one.stoppable === true, ...(stopping ? { stop: 'stopping' } : {}) };
  return { kind: 'tool', id: `mac-${one.id}`, ...(job ? {} : { mac }), items: [{ tool: String(one.tool || ''), label: String(one.label || ''), state: toolState(one.state), text: String(one.text || '') }] };
}

/**
 * The row of cards: only what the newest request brought (the user, 2026-12-07: cards "only show up when asked for a
 * task that involves them or asked for directly"). In order: a question it raised waiting on their OK, the tasks at
 * work on their Macs, what else he's doing for it, then what his reply carries (its card, cards[], the web's
 * results). Each once; none they've closed. Nothing of its own: no timers running, no briefing or offers waiting
 * (what's ringing is a pill at the top, not a card).
 * @param {object} options
 * @param {object|null} [options.asking]  the question waiting, if this request raised it
 * @param {object[]} [options.work]  what he's doing or has done for this request (`jester/work`)
 * @param {object[]} [options.replies]  his lines answering it
 * @param {string} [options.scope]  the request (requestScope): a card closed is closed for it
 * @param {Set<string>} [options.closed]  the cards closed, by closeKey
 * @param {Set<string>} [options.stopping]  the Mac tasks whose Stop's been tapped, by work id
 * @returns {{key:string, closeKey:string, card:object, go?:string}[]}
 */
export function rowOf({ asking = null, work = [], replies = [], scope = '', closed = new Set(), stopping = new Set() } = {}) {
  const row = [];
  const seen = new Set();
  const add = (card, fallback, go = '') => {
    const key = cardKey(card, fallback);
    if (seen.has(key)) return;
    seen.add(key);
    const closeKey = `${key}@${scope}`;
    if (closed.has(closeKey)) return;
    row.push({ key, closeKey, card, ...(go ? { go } : {}) });
  };
  // An email waiting on their OK comes with its box's view (cards.js draws it as the box, with its own Send and Cancel).
  if (asking?.id) add({ kind: 'ok', id: String(asking.id), question: asking.question, options: asking.options, status: 'open', ...(asking.compose && typeof asking.compose === 'object' ? { compose: asking.compose } : {}) }, 'asking');
  for (const one of work.filter(isMacTask)) add(macTaskCard(one, stopping.has(String(one.id))), `mac-${one.id}`);
  const rest = work.filter((one) => !isMacTask(one));
  if (rest.length) add({ kind: 'tool', id: 'work', items: rest.map((one) => ({ tool: one.tool, label: one.label, text: one.text, state: toolState(one.state) })) }, 'work');
  replies.forEach((line, lineIndex) =>
    answerCards(line).forEach((card, index) =>
      // The web's results by what they are, not where: a card come late (the weather) doesn't move them, and one closed stays so.
      add(card, card.kind === 'search' ? `${line.at || lineIndex}:search` : `${line.at || lineIndex}:${index}`, card.kind === 'task' ? 'tasks' : '')
    )
  );
  return row;
}

/**
 * The cards of one of his lines that the row shows. A line of his own accord (`unasked`: a reminder told, a timer
 * rung, a briefing given, a text come in) answers nothing they asked, so what it's about isn't put in front of them
 * (the user, 2026-12-07: cards "only show up when asked for"); only what it offers to do, which waits on their answer
 * as a question does: "Want me to…?", or the briefing offered.
 */
export function answerCards(line) {
  const cards = replyCards(line);
  if (!line?.unasked) return cards;
  return cards.flatMap((card) => {
    if (card?.kind === 'offers' || (card?.kind === 'brief' && card.offer === true)) return [card];
    // A person's email waiting on them: its own card, the reply's words with Send and Edit (cards.js mailBlock).
    if (card?.kind === 'mail' && Array.isArray(card.offerIds) && card.offerIds.length) return [card];
    const ids = Array.isArray(card?.offerIds) ? card.offerIds.filter((id) => typeof id === 'string' && id) : [];
    return ids.length ? [{ kind: 'offers', ids }] : [];
  });
}

/**
 * Where the caret is in a textarea that has grown to hold its words: its top and height, from the top of the box. A
 * copy of the words up to the caret is laid out the same way off to the side, and where its end falls is where the caret
 * is; a textarea that doesn't scroll inside itself has no other way to be asked.
 * @param {HTMLTextAreaElement} area
 * @returns {{top:number, height:number}|null}
 */
export function caretBox(area) {
  try {
    const style = getComputedStyle(area);
    const mirror = document.createElement('div');
    for (const name of ['boxSizing', 'width', 'paddingTop', 'paddingRight', 'paddingBottom', 'paddingLeft', 'fontFamily', 'fontSize', 'fontWeight', 'fontStyle', 'letterSpacing', 'wordSpacing', 'textTransform', 'textIndent', 'tabSize', 'lineHeight', 'whiteSpace', 'overflowWrap', 'wordBreak']) mirror.style[name] = style[name];
    mirror.style.cssText += ';position:absolute;top:0;left:-9999px;visibility:hidden;overflow:hidden;height:auto;border:0;';
    mirror.textContent = area.value.slice(0, area.selectionEnd ?? area.value.length);
    const marker = document.createElement('span');
    marker.textContent = '\u200b';
    mirror.append(marker);
    document.body.append(mirror);
    const top = marker.offsetTop + (parseFloat(style.borderTopWidth) || 0);
    const height = parseFloat(style.lineHeight) || marker.offsetHeight || 22;
    mirror.remove();
    return { top, height };
  } catch {
    return null;
  }
}

/**
 * What the pill says of a question waiting on their OK while they're on another screen, and what its buttons do. An
 * email to send is never answered from the pill: its one button is Review, which takes them to the email (never a Yes
 * for something they've not read). Any other question has its first two answers as buttons; with none, a tap takes
 * them to the box to write one (every yes-or-no question comes with Yes and No).
 * @param {{question?:string, options?:string[]}} asking  (an email's question is never put on the pill: it names who it's to)
 * @param {boolean} [composing]  it's an email waiting to be sent
 * @returns {{title:string, text:string, tap:'review'|'main'|'write', buttons:{title:string, do:'review'|'answer'}[]}}
 */
export function askingToast(asking, composing = false) {
  // The pill is drawn over whatever screen they're on, not in front of the email: so its words are the same whatever the
  // email says (the question names who it's to and what it's about), and who and what are in the box they're taken to.
  if (composing) return { title: 'Review this email', text: 'Look it over before it’s sent', tap: 'review', buttons: [{ title: 'Review', do: 'review' }] };
  const options = (Array.isArray(asking?.options) ? asking.options : []).slice(0, 2).map(String);
  return {
    title: String(asking?.question || 'Should I go ahead?'),
    text: options.length ? 'Jester needs your OK' : 'Jester needs your answer',
    tap: options.length ? 'main' : 'write',
    buttons: options.map((title) => ({ title, do: 'answer' }))
  };
}

/**
 * What the orb in its corner says of his listening: a word under it, and how its ring looks. `hearing`: the orb shows
 * him listening to something said right now, so a tap stops him.
 */
export function dockStatus({ settings, desktop } = {}, { hearing = false } = {}) {
  if (!settings) return { listen: 'idle', caption: '' };
  const { listening, problem, wanted } = desktop?.continuous || {};
  if (!settings.enabled) return { listen: 'off', caption: 'Off', wanted: !!wanted };
  if (desktop?.engine?.state === SLEEPING) return { listen: 'asleep', caption: 'Asleep', wanted: !!wanted };
  if (hearing) return { listen: listening ? 'on' : 'idle', caption: 'Tap to stop', wanted: !!(listening || wanted), hearing: true };
  if (listening) return { listen: 'on', caption: '', wanted: true };
  if (wanted && problem) return { listen: 'problem', caption: 'Can’t listen', wanted: true };
  return { listen: 'idle', caption: 'Tap to talk', wanted: !!wanted };
}

/**
 * @param {object} options
 * @param {{resize:(px:number)=>void}} options.orb
 * @param {(screen:string)=>void} options.go
 * @param {()=>string} options.current  the screen showing
 * @param {()=>{settings:object, desktop:object}} options.state  settings.js state, as last heard
 * @param {(listener:(state:object)=>void)=>void} options.onRender  settings.js: told each time it's drawn afresh
 */
export function createPhone({ orb, go, current, state = () => ({}), onRender = () => undefined }) {
  const nothing = { chat() {}, screen() {}, work() {}, asking() {}, live() {}, tasks() {}, research() {}, note: () => false, intro: () => false, on: false };
  if (!onPhone() || !$('reply')) return nothing;

  const html = document.documentElement;
  let chat = { id: '', lines: [] };
  let exchangeKey = '';
  let askingNow = null;
  /** The question whose email box they were taken to by its Review (so the screen is scrolled to it once it's drawn). */
  let reviewing = '';
  /** The email box in the row that the area's been scrolled to (by its key), so it's done once, not at every redraw. */
  let composeAligned = '';
  /** The request the question waiting was raised in (requestScope): its card is in the row only while that's newest. */
  let askingScope = '';
  /** When the last question stopped waiting: their answer's line, coming just after, carries on the same request. */
  let askingEndedAt = -Infinity;
  /** What he's doing or has just done, by id (`jester/work`), each with the request it's for (`scope`). */
  const works = new Map();
  let tasksState = {};
  const kept = new Map();
  /** The cards they've closed, by closeKey (rowOf), for as long as this page is open: redrawn, they stay closed. */
  const closed = new Set();
  /** The Mac tasks whose Stop they've tapped, by work id, till each is over. */
  const stopping = new Set();
  let rowFirst = '';
  let ringingId = '';
  const taskTypes = new Map();
  /** A search of his showing as it goes (jester/research-state): its own pill says so. */
  let researching = false;
  /** What he's doing, by id: taken down if nothing more is heard of it (WORK_STALE_MS). */
  const staleTimers = new Map();

  /** Nothing he's doing shows: its cards, and its pills. */
  function clearWorks() {
    for (const id of works.keys()) {
      dismiss(`work-${id}`);
      clearTimeout(staleTimers.get(id));
    }
    staleTimers.clear();
    works.clear();
  }
  /** No question waiting shows: its card (cards.js) and its pill. */
  function dropAsking() {
    if (askingNow?.id) dismiss(`ask-${askingNow.id}`);
    askingNow = null;
    tookAsking(null);
  }

  for (const el of [$('reply'), $('card-row'), $('orb-dock'), ...document.querySelectorAll('[data-phone-only]')]) if (el) el.hidden = false;
  const box = $('text');
  if (box?.dataset.phonePlaceholder) box.placeholder = box.dataset.phonePlaceholder;
  // The orb into its corner, over the box.
  $('orb-dock').prepend($('orb'));
  orb.resize(PHONE_ORB_PX);
  // The row of cards right under his reply (the Figma's): the two scroll together at the top, with the room that's
  // left under them, not pinned down by the orb. With no reply yet, it's under the words of how to start.
  $('reply').append($('card-row'));
  // Inside the reply's live region now, but not of it: a timer's every tick and each card remade would be read out.
  $('card-row').setAttribute('aria-live', 'off');

  // ——— The reply, big, at the top ———

  const live = $('live');
  function lineItems() {
    return [...$('live-lines').children].filter((item) => item.classList.contains('line') && !item.classList.contains('pending') && !item.classList.contains('now'));
  }

  function drawReply() {
    const { start, you, replies } = latestExchange(chat.lines);
    // The newest exchange is drawn big, not in the list of earlier lines.
    const items = lineItems();
    const offset = items.length - chat.lines.length;
    items.forEach((item, index) => item.classList.toggle('in-reply', index - offset >= start));
    const pending = !!$('live-lines').querySelector('.pending');
    // What's being said, before it's done (home.js drawNow): theirs, as it comes.
    const now = $('live-lines').querySelector('.now')?.textContent || '';
    const youText = now || you?.text || '';
    const text = now ? '' : replies.map((line) => line.text).join('\n\n');
    const idle = !chat.lines.length && !now;
    $('reply-you').textContent = idle ? '' : youText;
    $('reply-you').classList.toggle('now', !!now);
    $('reply-you').hidden = !youText || idle;
    const reply = $('reply-text');
    // Nothing going on: what to try, flipping from one thing to the next (drawIdle); else his reply.
    if (idle) drawIdle();
    else {
      stopFlipping();
      reply.textContent = text;
    }
    reply.classList.toggle('idle', idle);
    reply.classList.toggle('hidden-text', !idle && replies.some((line) => line.hidden));
    reply.classList.toggle('long', text.length > 220);
    reply.classList.toggle('longer', text.length > 600);
    $('reply-dots').hidden = !(pending && !now && !text);
    const key = `${chat.id}|${start}|${replies.length}|${text.length}|${!!now}`;
    if (key !== exchangeKey) {
      exchangeKey = key;
      // Its top at the top: the earlier lines are a pull down from there.
      fitReply();
      requestAnimationFrame(() => live.scrollTo({ top: Math.max(0, $('reply').offsetTop - 4), behavior: 'auto' }));
    }
  }

  /** The reply's room is at least the area's: scrolled to, it sits at the top, however short it is. */
  function fitReply() {
    // Only with earlier lines above it to pull down to: else nothing scrolls (the user, 2026-12-07: "the page is
    // scrollable right off the start").
    const earlier = lineItems().some((item) => !item.classList.contains('in-reply'));
    $('reply').style.minHeight = earlier ? `${live.clientHeight}px` : '';
    // An email box is as tall as the area it's scrolled into, less a little: its Send and Cancel are in sight, with
    // the box to scroll above them, whatever's above the keyboard (compose.css reads this).
    $('card-row').style.setProperty('--compose-max', `${Math.max(140, live.clientHeight - 20)}px`);
  }

  /** Scrolled to an email box now, and again as it settles: its message is sized once it's on the page, and the card slides in. */
  function alignComposeSoon(still = () => true) {
    for (const ms of [0, 160, 480]) setTimeout(() => requestAnimationFrame(() => still() && alignCompose()), ms);
  }

  /**
   * An email box in the row: the area is scrolled so the box is at the top of it, its Send and Cancel in sight under
   * the fields. Once when it comes, when they're taken to it (Review), and when a field of it is gone into.
   */
  function alignCompose({ smooth = false } = {}) {
    const box = $('card-row').querySelector('.compose-card, .has-compose');
    if (!box || $('card-row').hidden) return;
    const by = box.getBoundingClientRect().top - live.getBoundingClientRect().top - 8;
    if (Math.abs(by) < 2) return;
    live.scrollBy({ top: by, behavior: smooth && !calm() ? 'smooth' : 'auto' });
  }

  // ——— Nothing going on: what to try ———
  //
  // Not just "say Jester" (the user, 2026-12-07): a thing to try, from what he can really do for them now
  // (suggest.js), flipping to the next every few seconds; tapped, it's in the box to send or change.

  const idleEl = document.createElement('span');
  idleEl.className = 'suggest';
  const lead = document.createElement('span');
  lead.className = 'suggest-lead';
  const tryIt = document.createElement('button');
  tryIt.type = 'button';
  tryIt.className = 'suggest-try';
  // Inside the reply's live region, but its flips aren't read out every few seconds.
  tryIt.setAttribute('aria-live', 'off');
  idleEl.append(lead, tryIt);
  let ideas = [];
  let idea = -1;
  let flipTimer = 0;
  let ownScripts = [];
  let scriptsAt = 0;
  const FLIP_MS = 4200;

  /** Their scripts and scenes, by what's said to them: asked for now and then, not each flip. */
  function askScripts() {
    if (Date.now() - scriptsAt < 5 * 60_000) return;
    scriptsAt = Date.now();
    chrome.runtime
      .sendMessage({ type: 'jester/scripts', op: 'list' })
      .then((reply) => {
        if (!reply?.ok) return;
        ownScripts = [...(reply.blocks || []), ...(reply.scenes || []).map((scene) => ({ name: scene.name, example: scene.name }))];
        ideas = [];
      })
      .catch(() => undefined);
  }
  function freshIdeas() {
    const desktop = state().desktop || {};
    return suggestionsFor({
      now: new Date(),
      has: { calendar: (desktop.day?.calendars || []).length > 0, mail: !!desktop.mail?.signedIn, mac: !!desktop.server?.mac || !globalThis.jesterWeb },
      scripts: ownScripts
    });
  }
  function leadWords() {
    const { listen } = dockStatus(state());
    return { on: 'Say “Jester”, then try', idle: 'Tap the orb and try', asleep: 'He’s asleep. Swipe up and try', off: 'Jester’s off. Swipe up and try', problem: 'Swipe up and try' }[listen] || 'Tap the orb and try';
  }
  function showIdea(next, { flip = true } = {}) {
    const text = ideas[next];
    if (!text) return;
    idea = next;
    tryIt.setAttribute('aria-label', `Try: ${text}. Tap to type it.`);
    tryIt.dataset.text = text;
    const now = document.createElement('span');
    now.className = 'suggest-now';
    now.textContent = `“${text}”`;
    // One going at a time: a flip still finishing is done with now.
    for (const going of tryIt.querySelectorAll('.suggest-now.out')) going.remove();
    const was = tryIt.querySelector('.suggest-now');
    if (!flip || !was || calm()) {
      tryIt.replaceChildren(now);
      return;
    }
    was.classList.remove('in');
    was.classList.add('out');
    was.addEventListener('animationend', () => was.remove(), { once: true });
    // A page behind runs no animations: gone anyway.
    setTimeout(() => was.remove(), 700);
    now.classList.add('in');
    now.addEventListener('animationend', () => now.classList.remove('in'), { once: true });
    tryIt.append(now);
  }
  function flip() {
    if (document.hidden || current() !== 'main' || !$('reply-text').contains(idleEl)) return;
    if (!ideas.length || idea >= ideas.length - 1) {
      ideas = freshIdeas();
      idea = -1;
    }
    showIdea(idea + 1);
  }
  function drawIdle() {
    const reply = $('reply-text');
    lead.textContent = leadWords();
    if (reply.contains(idleEl)) return;
    reply.replaceChildren(idleEl);
    askScripts();
    ideas = freshIdeas();
    showIdea(0, { flip: false });
    clearInterval(flipTimer);
    flipTimer = setInterval(flip, FLIP_MS);
  }
  function stopFlipping() {
    clearInterval(flipTimer);
    flipTimer = 0;
  }
  // Tapped: in the box, out of the orb, to send as it is or change first.
  tryIt.addEventListener('click', () => {
    const text = tryIt.dataset.text || '';
    if (!text || !box) return;
    openBox();
    box.value = text;
    box.dispatchEvent(new Event('input', { bubbles: true }));
    box.setSelectionRange?.(text.length, text.length);
    haptic('selection');
  });

  // Whatever home.js draws into the chat (lines, the dots, what's being said) or under the orb (how to start).
  const watch = new MutationObserver(() => drawReply());
  watch.observe($('live-lines'), { childList: true, subtree: true, characterData: true });
  if ($('hint')) watch.observe($('hint'), { childList: true, subtree: true, characterData: true });

  // ——— The row of cards ———

  const row = $('card-row');
  // A card already on the page that's just been given an email box (cards.js): the area scrolls to it.
  row.addEventListener('jester-compose-shown', () => alignComposeSoon());
  const calm = () => !!globalThis.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
  function drawRow() {
    const scope = requestScope(chat);
    const { replies } = latestExchange(chat.lines);
    const list = rowOf({
      asking: askingNow && askingScope === scope ? askingNow : null,
      work: [...works.values()].filter((one) => one.scope === scope),
      replies,
      scope,
      closed,
      stopping
    });
    const elements = list.map(({ key, closeKey, card, go: place }) => {
      const sign = JSON.stringify(card);
      let entry = kept.get(key);
      if (!entry) {
        entry = { sign, card, closeKey };
        entry.el = cardElement(card, { go: place || '', close: () => closeCard(entry), stop: stopWork });
        entry.el.setAttribute('role', 'listitem');
        kept.set(key, entry);
      } else if (entry.sign !== sign) {
        // Of something newer (a task's next step, a timer of the next request): drawn again where it is.
        updateCard(entry.el, card, { go: place || '' });
        entry.sign = sign;
      }
      entry.card = card;
      entry.closeKey = closeKey;
      return entry.el;
    });
    for (const key of [...kept.keys()]) if (!list.some((item) => item.key === key)) kept.delete(key);
    row.hidden = elements.length === 0;
    // One card alone takes the whole width; a second coming, they both shrink to show there's more (the user,
    // 2026-12-07: "If there is only one card ... make that card take 100% of the width until another card shows up").
    row.classList.toggle('single', elements.length === 1);
    // Only what's changed: a card keeps itself current (its timer counting down), and isn't drawn again. Put in place
    // one by one: the cards that stay are never taken out and put back, which would play their coming-in again (a
    // task's every step, each card of the row fading in anew).
    // Those gone (answered, or remade with new words) are taken out first: left in place, every card after one would
    // fail its place check below and be moved, playing its coming-in again.
    for (const child of [...row.children]) if (!elements.includes(child)) child.remove();
    elements.forEach((el, index) => {
      if (row.children[index] !== el) row.insertBefore(el, row.children[index] || null);
    });
    // An email box that's just come, or that they were sent to by Review: the area's scrolled to it, once.
    const composeKey = list.find((item) => {
      const card = kept.get(item.key)?.el;
      return (item.card.kind === 'ok' && hasCompose(item.card.id)) || card?.classList?.contains?.('compose-card') || card?.classList?.contains?.('has-compose');
    })?.key || '';
    if (composeKey && (composeKey !== composeAligned || reviewing === composeKey.slice(3))) {
      composeAligned = composeKey;
      reviewing = '';
      alignComposeSoon(() => composeAligned === composeKey);
    } else if (!composeKey) composeAligned = '';
    // Something new at the front: the row's back to its start, to show it (in a moment, with less motion asked for).
    const first = list[0]?.key || '';
    if (first !== rowFirst) {
      rowFirst = first;
      row.scrollTo?.({ left: 0, behavior: calm() ? 'auto' : 'smooth' });
    }
    mediaLive();
  }

  /** Each piece of work going on: its pill where its card isn't in front of them (another screen, the card closed). */
  function workPills() {
    for (const item of works.values()) {
      if (item.state !== 'doing') continue;
      if (cardShown(item)) dismiss(`work-${item.id}`);
      else if (!isUp(`work-${item.id}`) && !(researching && item.tool === 'search_web'))
        toast({ id: `work-${item.id}`, type: 'loading', title: item.label, ...(item.stoppable && !stopping.has(item.id) ? { button: { title: 'Stop', onClick: () => stopWork({ work: item.id, mac: item.mac }) } } : {}) });
    }
  }

  /** Whether a piece of work's card is in the row on his screen now (so it needs no pill as well). */
  function cardShown(item) {
    return current() === 'main' && kept.has(isMacTask(item) ? `tool:mac-${item.id}` : 'tool:work');
  }

  /**
   * Their × on a card: it folds away and stays closed for this request (the user, 2026-12-07: "make sure all cards
   * are closeable"). Closing is all it does: a question isn't answered (it stays in the chat; its pill goes with it),
   * a task isn't stopped, the music plays on.
   */
  function closeCard(entry) {
    const { el, closeKey } = entry;
    if (!closeKey || closed.has(closeKey) || el.dataset.closing) return;
    haptic('light');
    const hadFocus = el.contains?.(document.activeElement);
    let over = false;
    const gone = () => {
      if (over) return;
      over = true;
      closed.add(closeKey);
      if (entry.card?.kind === 'ok' && entry.card.id) dismiss(`ask-${entry.card.id}`);
      const next = el.nextElementSibling || el.previousElementSibling;
      drawRow();
      // A task's card closed while it runs: its pill, with its Stop, is back (closing never stops it).
      workPills();
      // Their focus was on its ×: to the next card's, not lost to the top of the page.
      if (hadFocus) (next?.querySelector?.('.card-close') || $('text'))?.focus?.({ preventScroll: true });
    };
    if (calm()) return gone();
    el.dataset.closing = '1';
    el.addEventListener('animationend', (event) => event.animationName === 'card-out' && gone());
    setTimeout(gone, 400);
    return undefined;
  }

  /** Their Stop on a Mac's task: asked of the server (the one stop path, jester/stop), "Stopping…" till it's over. */
  async function stopWork(card) {
    const id = String(card?.work || '');
    if (!id || stopping.has(id)) return;
    stopping.add(id);
    drawRow();
    const one = works.get(id);
    // Its pill says so too, its Stop gone.
    if (isUp(`work-${id}`)) toast({ id: `work-${id}`, type: 'loading', title: String(one?.label || 'Working on it'), text: 'Stopping…' });
    const reply = await chrome.runtime
      .sendMessage({ type: 'jester/stop', op: 'stop', work: id, ...(one?.chat ? { chat: one.chat } : {}), ...(card.mac?.id ? { mac: card.mac.id } : {}) })
      .catch(() => null);
    if (reply?.ok) return;
    // Not asked after all: its Stop is back, and they're told.
    stopping.delete(id);
    drawRow();
    if (works.get(id)?.state === 'doing' && isUp(`work-${id}`)) toast({ id: `work-${id}`, type: 'loading', title: String(one?.label || 'Working on it'), button: { title: 'Stop', onClick: () => stopWork(card) } });
    toast({ id: `stop-${id}`, type: 'error', title: 'Couldn’t stop it', text: String(reply?.error || 'Try again in a moment.') });
  }

  // ——— What's playing, kept current while its card's on screen ———

  /** Their Mac is asked what's playing this often, and only while a music card's in the row on a page in view. */
  const MEDIA_POLL_MS = 5000;
  const MEDIA_STEP_MS = 500;
  let mediaTimer = null;
  let mediaBeat = 0;
  const mediaCards = () => [...row.children].filter((el) => el.card?.kind === 'media' && !el.dataset.closing);
  function mediaLive() {
    const on = !row.hidden && mediaCards().length > 0 && document.visibilityState !== 'hidden' && current() === 'main';
    if (on && !mediaTimer) {
      mediaBeat = 0;
      mediaTimer = setInterval(mediaStep, MEDIA_STEP_MS);
      // One read a while ago (the page opened on it, or come back to): asked at once, not in five seconds.
      for (const el of mediaCards()) if (Date.now() - Number(el.card.at || 0) > MEDIA_POLL_MS) refreshMedia(el);
    } else if (!on && mediaTimer) {
      clearInterval(mediaTimer);
      mediaTimer = null;
    }
  }
  function mediaStep() {
    const cards = mediaCards();
    if (!cards.length || document.visibilityState === 'hidden') return mediaLive();
    for (const el of cards) mediaTick(el);
    mediaBeat += 1;
    if (mediaBeat % (MEDIA_POLL_MS / MEDIA_STEP_MS) === 0) for (const el of cards) refreshMedia(el);
    return undefined;
  }
  document.addEventListener('visibilitychange', mediaLive);

  watchCards((list) => {
    tasksState = list;
    drawRinging();
  });

  // ——— What's ringing: a pill that stays, with Stop (and Snooze, for a reminder) ———

  function drawRinging() {
    const ringing = tasksState.ringing || null;
    const id = ringing ? String(ringing.id) : '';
    if (id === ringingId) return;
    if (ringingId) dismiss(`ring-${ringingId}`);
    ringingId = id;
    if (!ringing) return;
    const reminder = taskTypes.get(id) === 'reminder' || (tasksState.open || []).some((task) => task.id === id);
    const ask = (op) => chrome.runtime.sendMessage({ type: 'jester/tasks', op, id, ...(op === 'snooze' ? { minutes: 10 } : {}) }).then(() => refreshCards(), () => undefined);
    toast({
      id: `ring-${id}`,
      type: 'live',
      title: String(ringing.label || (reminder ? 'Reminder' : 'Timer')),
      text: reminder ? 'Reminder' : 'Timer’s up',
      button: { title: 'Stop', onClick: () => ask('quiet') },
      ...(reminder ? { secondary: { title: 'Snooze 10 min', onClick: () => ask('snooze') } } : {})
    });
  }

  // ——— The orb is the mic ———

  const dock = $('orb-dock');
  let holdTimer = null;
  let held = false;
  /** Tapped: he listens now, or, listening, he stops (main.js orbTapped decides, and says which it was). */
  async function talkNow() {
    const stopping = document.body.dataset.state === 'listening';
    haptic(stopping ? 'medium' : 'light');
    globalThis.jesterWeb?.claim?.();
    dock.classList.add('pressed');
    setTimeout(() => dock.classList.remove('pressed'), 220);
    const reply = await chrome.runtime.sendMessage({ type: 'jester/talk-now' }).catch(() => null);
    if (reply?.ok) return;
    toast({ id: 'talk-now', type: 'error', title: 'Couldn’t start listening', text: String(reply?.error || 'Type to him instead, or try again.') });
  }
  async function toggleListening() {
    haptic('medium');
    const on = !state().desktop?.continuous?.wanted;
    const reply = await chrome.runtime.sendMessage({ type: 'jester/talk-listen', on }).catch(() => null);
    if (reply?.ok === false) return void toast({ id: 'listening', type: 'error', title: 'Couldn’t change listening', text: String(reply.error || '') });
    toast({ id: 'listening', type: 'info', title: `Listening for his name: ${on ? 'on' : 'off'}`, text: on ? 'Say “Jester” whenever you want him.' : 'Tap the orb when you want him.', ms: 2600 });
  }
  const stopHold = () => clearTimeout(holdTimer);
  dock.addEventListener('pointerdown', (event) => {
    if (event.button > 0) return;
    held = false;
    stopHold();
    holdTimer = setTimeout(() => {
      held = true;
      toggleListening();
    }, HOLD_MS);
  });
  for (const type of ['pointerup', 'pointercancel', 'pointerleave']) dock.addEventListener(type, stopHold);
  // A long press is the orb's, not the phone's menu for a picture.
  dock.addEventListener('contextmenu', (event) => event.preventDefault());
  dock.addEventListener('click', (event) => {
    event.preventDefault();
    if (held || Date.now() - swipedAt < 450) {
      held = false;
      return;
    }
    talkNow();
  });

  // Under the orb: how he's listening, when there's something to say of it, and how to type, with its arrows going
  // up (the user, 2026-12-07: "add the words under it like in the artifact ... and the little animation for the
  // arrows"). Said always, while the box is put away: with listening for his name on, there was nothing there.
  const captionWords = document.createElement('span');
  captionWords.className = 'orb-caption-status';
  const arrows = document.createElement('span');
  arrows.className = 'swipe-arrows';
  arrows.setAttribute('aria-hidden', 'true');
  for (let i = 0; i < 2; i++) {
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('viewBox', '0 0 24 12');
    const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    path.setAttribute('d', 'M5 10l7-6 7 6');
    svg.append(path);
    arrows.append(svg);
  }
  const swipeWords = document.createElement('span');
  swipeWords.className = 'orb-caption-swipe';
  swipeWords.textContent = 'Swipe up to type';
  $('orb-caption').replaceChildren(captionWords, arrows, swipeWords);

  function drawDock(now = state()) {
    const status = dockStatus(now, { hearing: document.body.dataset.state === 'listening' });
    dock.dataset.listen = status.listen;
    captionWords.textContent = status.caption ? `${status.caption} ·` : '';
    captionWords.hidden = !status.caption;
    $('orb-caption').hidden = false;
    dock.title = `${status.hearing ? 'Tap to stop him listening' : 'Talk to Jester'}. Swipe up to type. Hold to turn listening for his name ${status.wanted ? 'off' : 'on'}.`;
    dock.setAttribute('aria-label', status.hearing ? 'Stop Jester listening' : 'Talk to Jester');
  }
  onRender((now) => drawDock(now));
  drawDock();
  // The orb going to listening and back (home.js mood): "Tap to stop" while it listens.
  new MutationObserver(() => drawDock()).observe(document.body, { attributes: true, attributeFilter: ['data-state'] });

  // ——— The box, out of the orb ———
  //
  // The user, 2026-12-07 (picked in the Orb Dock mock-up): the orb in the middle, alone at rest with its ring; the box
  // put away until it's asked for, by a swipe up on the orb or from the bottom of the screen; then one border that
  // comes out of the orb's ring and settles round the box, the box's top edge dipping round the orb (the orb all the
  // way out of it). Sent, swiped down, or a tap above it with nothing typed: back into the orb.
  //
  // It follows the finger (the user: "make the flow of the swiping cleaner, right now it is blocky"): as it goes up
  // the ring opens and the border draws round the box, a little more with each point moved; let go far enough (or
  // flicked) it carries on out, else it springs back. And the box is an ordinary box's height, the orb a little
  // smaller in it, so its dip is shallow and the words sit in the middle (the user: "the space on the sides where the
  // orb is not there looks really weird").

  const bottom = $('main').querySelector('.bottom');
  const form = $('type');
  const SVG = 'http://www.w3.org/2000/svg';
  const edge = document.createElementNS(SVG, 'svg');
  edge.setAttribute('class', 'dock-edge');
  edge.setAttribute('aria-hidden', 'true');
  const shape = (tag, cls) => {
    const el = document.createElementNS(SVG, tag);
    if (cls) el.setAttribute('class', cls);
    edge.append(el);
    return el;
  };
  const fill = shape('path', 'dock-fill');
  const halves = [shape('path', 'dock-line'), shape('path', 'dock-line')];
  const ring = shape('circle', 'dock-ring');
  bottom.prepend(edge);
  /** Its ring round the orb at rest; round it in the box's dip, the orb smaller there (OPEN_SCALE). */
  const RING_REST = PHONE_ORB_PX / 2 + 7;
  const OPEN_SCALE = 60 / PHONE_ORB_PX;
  const RING_OPEN = (PHONE_ORB_PX * OPEN_SCALE) / 2 + 6;
  /** How far a finger goes for the box to be all the way out. */
  const DRAG_PX = 150;
  let typing = false;
  let swipedAt = 0;
  /** How far out the box is: 0 put away, 1 out; in between while a finger has it, or it's on its way. */
  let shown = 0;
  let lengths = [0, 0];
  let tween = 0;
  const unit = (n) => Math.max(0, Math.min(1, n));

  /** The outline, from where the box and the orb are now (the box grows with what's typed). */
  function drawEdge() {
    const at = bottom.getBoundingClientRect();
    const boxAt = form.getBoundingClientRect();
    const dockAt = dock.getBoundingClientRect();
    if (!boxAt.width || !dockAt.width) return;
    const left = boxAt.left - at.left;
    const W = boxAt.width;
    const top = boxAt.top - at.top;
    const H = boxAt.height;
    const rad = Math.min(H / 2, 25);
    // The orb's middle: the dock's (it keeps its size; the orb in it is scaled), the same open or not.
    const cx = dockAt.left + dockAt.width / 2 - at.left;
    const cy = dockAt.top + dockAt.height / 2 - at.top;
    const Rr = RING_OPEN;
    const fr = 10;
    const dx = Math.sqrt(Math.max(0, Rr * Rr - (top - cy) ** 2));
    const right = left + W;
    const bot = top + H;
    const halfR = `M ${cx} ${cy + Rr} A ${Rr} ${Rr} 0 0 0 ${cx + dx} ${top + 1} Q ${cx + dx + 3} ${top} ${cx + dx + fr} ${top} L ${right - rad} ${top} A ${rad} ${rad} 0 0 1 ${right} ${top + rad} L ${right} ${bot - rad} A ${rad} ${rad} 0 0 1 ${right - rad} ${bot} L ${cx} ${bot}`;
    const halfL = `M ${cx} ${cy + Rr} A ${Rr} ${Rr} 0 0 1 ${cx - dx} ${top + 1} Q ${cx - dx - 3} ${top} ${cx - dx - fr} ${top} L ${left + rad} ${top} A ${rad} ${rad} 0 0 0 ${left} ${top + rad} L ${left} ${bot - rad} A ${rad} ${rad} 0 0 0 ${left + rad} ${bot} L ${cx} ${bot}`;
    halves[0].setAttribute('d', halfR);
    halves[1].setAttribute('d', halfL);
    fill.setAttribute('d', `${halfR} Z ${halfL} Z`);
    ring.setAttribute('cx', cx);
    ring.setAttribute('cy', cy);
    lengths = halves.map((half) => half.getTotalLength?.() || 0);
    halves.forEach((half, i) => (half.style.strokeDasharray = `${lengths[i]}`));
    paint(shown);
  }

  /** The box `p` of the way out: the border drawn that far from the orb's ring, the ring closing in, the orb smaller. */
  function paint(p) {
    shown = p;
    halves.forEach((half, i) => (half.style.strokeDashoffset = `${lengths[i] * (1 - p)}`));
    fill.style.opacity = String(p);
    ring.setAttribute('r', String(RING_REST + (RING_OPEN - RING_REST) * p));
    ring.style.opacity = String(1 - unit(p * 1.4));
    bottom.style.setProperty('--open', String(p));
    bottom.style.setProperty('--orb-scale', String(1 - (1 - OPEN_SCALE) * p));
  }

  /** On its own from where it is to out (1) or away (0): quick to start and settling, as iOS's own sheets go. */
  function glide(to) {
    cancelAnimationFrame(tween);
    const from = shown;
    if (calm() || Math.abs(to - from) < 0.001) return void paint(to);
    const ms = 220 + 360 * Math.abs(to - from);
    let start = 0;
    const step = (now) => {
      start ||= now;
      const t = Math.min(1, (now - start) / ms);
      paint(from + (to - from) * (1 - (1 - t) ** 4));
      if (t < 1) tween = requestAnimationFrame(step);
    };
    tween = requestAnimationFrame(step);
  }

  function openBox() {
    if (!typing) {
      typing = true;
      bottom.classList.add('typing');
      // In the touch itself: iOS raises the keyboard for a focus only while the finger's gesture lasts.
      box?.focus({ preventScroll: true });
      haptic('light');
    }
    glide(1);
  }
  function closeBox() {
    if (typing) {
      typing = false;
      bottom.classList.remove('typing');
      if (document.activeElement === box) box.blur();
    }
    glide(0);
  }

  // A swipe up on the orb, or from the bottom of the screen: the box, following the finger. (A tap on the orb is
  // still talking.) Watched with touch events, as the sideways swipe is: WebKit cancels a pointer it takes for a pan,
  // and touchend is a gesture iOS raises the keyboard in. A mouse (the harness, an iPad's trackpad) by its pointer.
  const BOTTOM_PX = 150;
  let flick = null;
  function flickStart(target, x, y, at) {
    const onOrb = !!target.closest?.('#orb-dock');
    const fromBottom = y > innerHeight - BOTTOM_PX && !target.closest?.('#card-row, a');
    flick = { y, x, at, lastY: y, lastAt: at, speed: 0, onOrb, fromBottom, onBox: !!target.closest?.('.dock-edge, #type'), dragging: '' };
    // Typing, a tap above the box with nothing in it puts it away.
    if (typing && !flick.onBox && !onOrb && !target.closest?.('.bottom') && !box?.value.trim()) closeBox();
  }
  function flickMove(x, y, at) {
    if (!flick) return;
    const dy = y - flick.y;
    const dx = x - flick.x;
    // Moving on the orb, it isn't a hold.
    if (flick.onOrb && Math.abs(dy) >= 10) stopHold();
    if (!flick.dragging) {
      if (Math.abs(dy) < 8 || Math.abs(dy) < Math.abs(dx) * 1.2) return;
      if (!typing && dy < 0 && (flick.onOrb || flick.fromBottom)) flick.dragging = 'up';
      else if (typing && dy > 0 && flick.onBox) flick.dragging = 'down';
      else return;
      cancelAnimationFrame(tween);
      // A click may follow on the orb (a mouse let go over it): not a tap to talk.
      if (flick.onOrb) swipedAt = Date.now();
    }
    if (at > flick.lastAt) flick.speed = (y - flick.lastY) / (at - flick.lastAt);
    flick.lastY = y;
    flick.lastAt = at;
    paint(flick.dragging === 'up' ? unit(-dy / DRAG_PX) : unit(1 - dy / DRAG_PX));
  }
  function flickEnd() {
    const from = flick;
    flick = null;
    if (!from?.dragging) return;
    if (from.onOrb) swipedAt = Date.now();
    // Far enough, or flicked that way (points a millisecond): it goes on; else back to where it was.
    if (from.dragging === 'up') (shown > 0.3 || from.speed < -0.4) && from.speed < 0.3 ? openBox() : glide(0);
    else (shown < 0.7 || from.speed > 0.4) && from.speed > -0.3 ? closeBox() : glide(1);
  }
  const main = $('main');
  main.addEventListener('touchstart', (event) => {
    if (event.touches.length !== 1) return void (flick = null);
    flickStart(event.target, event.touches[0].clientX, event.touches[0].clientY, event.timeStamp);
  }, { passive: true });
  main.addEventListener('touchmove', (event) => {
    const one = event.touches[0];
    if (one) flickMove(one.clientX, one.clientY, event.timeStamp);
  }, { passive: true });
  main.addEventListener('touchend', flickEnd, { passive: true });
  main.addEventListener('touchcancel', () => {
    if (flick?.dragging) glide(typing ? 1 : 0);
    flick = null;
  }, { passive: true });
  main.addEventListener('pointerdown', (event) => event.pointerType === 'mouse' && event.button === 0 && flickStart(event.target, event.clientX, event.clientY, event.timeStamp));
  main.addEventListener('pointermove', (event) => event.pointerType === 'mouse' && flickMove(event.clientX, event.clientY, event.timeStamp));
  main.addEventListener('pointerup', (event) => event.pointerType === 'mouse' && flickEnd());
  // The box focused some other way (typing anywhere on a keyboard, "answer in your own words"): it's out, not typed
  // into unseen.
  box?.addEventListener('focus', () => {
    if (typing) return;
    typing = true;
    bottom.classList.add('typing');
    glide(1);
  });
  // Sent: back into the orb.
  form?.addEventListener('submit', () => setTimeout(closeBox, 0));
  // The keyboard put away with nothing typed (iOS's Done, a tap elsewhere): so is the box.
  box?.addEventListener('blur', () => setTimeout(() => {
    if (typing && !box.value.trim() && !form.contains(document.activeElement) && !flick?.dragging) closeBox();
  }, 120));
  // Its outline follows the box as it grows, the keyboard coming up, the screen turning.
  if (globalThis.ResizeObserver && form) new ResizeObserver(() => drawEdge()).observe(form);
  addEventListener('resize', () => requestAnimationFrame(drawEdge));
  requestAnimationFrame(drawEdge);

  // ——— Opening: the orb, big, coming down into its place ———
  //
  // The user, 2026-12-07: "when jester opens have the orb fade in (80% width of screen on the phone) and then shrink
  // and flow down to where it sits while the rest of the ui fades in". Each fresh open (the page loaded): the orb is
  // drawn big in the middle of the screen, fades in, then glides down and shrinks into the ring at the bottom while
  // everything else comes in; there it's drawn at its own size again. With less motion asked for, it's just there.
  let landed = true;
  function intro() {
    const canvas = $('orb');
    if (calm() || !canvas || !dock.animate) return false;
    landed = false;
    // The ring he's drawn as is about 58% of his canvas (measured from renders): the canvas is sized for the ring to
    // be 80% of the screen's width.
    const big = Math.round((Math.min(innerWidth, innerHeight) * 0.8) / 0.58);
    const layer = document.createElement('div');
    layer.className = 'orb-intro';
    layer.setAttribute('aria-hidden', 'true');
    Object.assign(layer.style, { width: `${big}px`, height: `${big}px`, left: `${(innerWidth - big) / 2}px`, top: `${Math.round(innerHeight * 0.42 - big / 2)}px` });
    // On a stage the screen's size that clips it: the orb, wider than the screen, never makes the page scroll.
    const stage = document.createElement('div');
    stage.className = 'orb-intro-stage';
    stage.append(layer);
    document.body.append(stage);
    layer.append(canvas);
    orb.resize(big);
    document.body.classList.add('opening');
    bottom.classList.add('orb-away');
    const ease = 'cubic-bezier(0.32, 0.72, 0, 1)';
    const land = () => {
      if (landed) return;
      landed = true;
      dock.prepend(canvas);
      orb.resize(PHONE_ORB_PX);
      stage.remove();
      document.body.classList.remove('opening');
      bottom.classList.remove('orb-away');
      drawEdge();
    };
    layer
      .animate([{ opacity: 0 }, { opacity: 1 }], { duration: 500, easing: 'ease-out', fill: 'forwards' })
      .finished.then(() => new Promise((done) => setTimeout(done, 280)))
      .then(() => {
        const from = layer.getBoundingClientRect();
        const to = dock.getBoundingClientRect();
        const dx = to.left + to.width / 2 - (from.left + from.width / 2);
        const dy = to.top + to.height / 2 - (from.top + from.height / 2);
        // The rest of his screen comes in as the orb comes down.
        document.body.classList.add('revealing');
        document.body.classList.remove('opening');
        setTimeout(() => document.body.classList.remove('revealing'), 1100);
        return layer.animate([{ transform: 'translate(0px, 0px) scale(1)' }, { transform: `translate(${dx}px, ${dy}px) scale(${to.width / from.width})` }], { duration: 1000, easing: ease, fill: 'forwards' }).finished;
      })
      .then(land, land);
    // Whatever happens to its animations (the app sent away midway), it's home in a few seconds.
    setTimeout(land, 4000);
    return true;
  }

  // ——— Swiping across his screen: Chats to the right, Settings to the left ———

  let touch = null;
  $('main').addEventListener(
    'touchstart',
    (event) => {
      const target = event.target;
      // Not from what scrolls sideways itself, or what's typed in, or the orb.
      touch = event.touches.length === 1 && !target.closest?.('#card-row, textarea, input, #orb-dock, .type, a, button') ? { x: event.touches[0].clientX, y: event.touches[0].clientY, at: event.timeStamp } : null;
    },
    { passive: true }
  );
  $('main').addEventListener(
    'touchend',
    (event) => {
      if (!touch || current() !== 'main') return;
      const end = event.changedTouches[0];
      const dx = end.clientX - touch.x;
      const dy = end.clientY - touch.y;
      const quick = event.timeStamp - touch.at < 700;
      touch = null;
      if (!quick || Math.abs(dx) < SWIPE_PX || Math.abs(dx) < Math.abs(dy) * 1.6) return;
      go(dx > 0 ? 'chats' : 'settings');
    },
    { passive: true }
  );

  // ——— The keyboard: his screen fits what's left above it ———
  //
  // From visualViewport, which iOS tells once the keyboard's there; and in the iPhone app, from the app the moment it
  // starts to move, with how high and how long (jester-keyboard, Browser.swift), so his screen shrinks with it, the
  // box riding up on top, rather than jumping once it's up.
  //
  // The user, 2026-12-15: the swipe up to the keyboard was "not very clean and glitchy at times". Two things did it.
  // WebKit made room for the keyboard its own way as well (scrolling the page to the box, shrinking the viewport),
  // and its word came partway through the app's, moving the screen again; the app now keeps WebKit out of it
  // (jesterPhone.keyboard 'own') and only the app's word is read there. And the box's room under it (for the home
  // indicator) was swapped for a smaller one the moment the keyboard started up, and back only once it was down: the
  // box dropped before it rose, and popped up after it fell. Now nothing is swapped: the screen reaches that much
  // under the keyboard instead, in the one height that moves with it.

  const view = globalThis.visualViewport;
  const ownKeyboard = globalThis.jesterPhone?.keyboard === 'own';
  let moving = 0;
  /** How much of the page the keyboard covers, as the app last said. */
  let keyboardPx = 0;
  const typingNow = () => !!document.activeElement?.matches?.('textarea, input, [contenteditable]');
  /** The home indicator's room, measured: under the keyboard, all but a few px of what's below the box tucks away. */
  let tuckPx = null;
  function tuck(covered) {
    if (tuckPx === null) {
      const probe = document.createElement('div');
      probe.style.cssText = 'position:fixed;left:0;bottom:0;width:0;height:var(--safe-bottom,0px);visibility:hidden;pointer-events:none';
      document.body.append(probe);
      tuckPx = Math.max(0, probe.offsetHeight) + 4;
      probe.remove();
    }
    return Math.min(tuckPx, Math.max(0, covered));
  }
  function fitTo(height, top = 0) {
    html.style.setProperty('--vv-top', `${Math.round(top)}px`);
    html.style.setProperty('--vv-height', `${Math.round(height)}px`);
  }
  function letGo() {
    html.style.removeProperty('--vv-top');
    html.style.removeProperty('--vv-height');
  }
  function fitKeyboard() {
    if (ownKeyboard) {
      const open = typingNow() && keyboardPx > 120;
      html.classList.toggle('keyboard', open);
      if (open) fitTo(innerHeight - keyboardPx + tuck(keyboardPx));
      else if (!moving) letGo();
      fitReply();
      return;
    }
    if (!view) return;
    const covered = innerHeight - view.height;
    const open = typingNow() && covered > 120;
    html.classList.toggle('keyboard', open);
    if (open) fitTo(view.height + tuck(covered), view.offsetTop);
    else if (!moving) {
      letGo();
      // iOS can leave the page scrolled where it put the box: back, with the keyboard gone.
      if (scrollY) scrollTo(0, 0);
    }
    fitReply();
  }
  /**
   * In the app WebKit no longer scrolls what's focused into sight over the keyboard: a field low on another screen
   * (Settings, a chat's) is scrolled up in its own list. The box on his screen rides up with the screen itself.
   *
   * Every scrolling thing the field's in is scrolled to show it, the innermost first: a field in an email box is in
   * the box's card, which is in the area (`#live`), and scrolling only the card (as this did until 2026-12-17) left
   * the field under the keyboard. The card's own Send and Cancel (sticky at its foot) are kept clear of it too, and a
   * field taller than what's left (a long message) isn't moved unless it's out of sight altogether: where they
   * touched it is where they're writing.
   */
  function revealFocused({ instant = false } = {}) {
    const el = document.activeElement;
    if (!ownKeyboard || !html.classList.contains('keyboard') || !el?.matches?.('textarea, input, [contenteditable]')) return;
    if (el.closest('#main .bottom')) return;
    const above = innerHeight - keyboardPx;
    const box = el.closest('.compose-box');
    const sticky = (part) => (part && !part.hidden && getComputedStyle(part).position === 'sticky' ? part.offsetHeight : 0);
    const footPx = sticky(box?.querySelector?.('.cb-foot'));
    const headPx = sticky(box?.querySelector?.('.cb-head'));
    const at = el.getBoundingClientRect();
    let { top, bottom } = at;
    // The message of an email grows with its words and never scrolls inside itself, so where they're writing is the line
    // the caret's on, not the box: that's what's kept in sight (the whole box is taller than what's left, always).
    const caret = box && el.matches('textarea') ? caretBox(el) : null;
    if (caret) {
      top = at.top + caret.top - el.scrollTop;
      bottom = top + caret.height;
    }
    const moves = [];
    for (let scroller = el.parentElement; scroller && scroller !== document.body; scroller = scroller.parentElement) {
      const y = getComputedStyle(scroller).overflowY;
      if (!((y === 'auto' || y === 'scroll') && scroller.scrollHeight > scroller.clientHeight)) continue;
      const room = scroller.getBoundingClientRect();
      const floor = Math.min(room.bottom, above) - 16 - (moves.length === 0 ? footPx : 0);
      const ceiling = room.top + 16 + (moves.length === 0 ? headPx : 0);
      const tall = bottom - top > floor - ceiling;
      let by = 0;
      if (!tall) by = bottom > floor ? bottom - floor : top < ceiling ? top - ceiling : 0;
      else if (bottom < ceiling || top > floor) by = top - ceiling;
      // As far as it can go: a scroller already at its end moves nothing, and what's left is for the next one out.
      by = by > 0 ? Math.min(by, scroller.scrollHeight - scroller.clientHeight - scroller.scrollTop) : Math.max(by, -scroller.scrollTop);
      if (!by) continue;
      moves.push([scroller, by]);
      top -= by;
      bottom -= by;
    }
    // Smoothly, but each from where the one inside it has left it: all measured above, before any moved. Not while they're
    // typing: a line at a time, each would be chasing the last.
    for (const [scroller, by] of moves) scroller.scrollBy({ top: by, behavior: instant || calm() || moves.length > 1 ? 'auto' : 'smooth' });
  }

  /**
   * Typing in an email's message: the caret is kept above Send and Cancel as the words grow. The card is the scroller and
   * its foot sticks over its bottom edge, so the browser's own reveal (which stops at the card's edge) leaves the line being
   * written behind them (compose.css gives the card scroll padding for that; this is the same in WebKit, whose caret
   * reveal may not read it, and for a caret moved by a tap). Once a frame, however many keys.
   */
  let revealingSoon = 0;
  const revealWhileTyping = () => {
    if (revealingSoon || !document.activeElement?.closest?.('.compose-box')) return;
    revealingSoon = requestAnimationFrame(() => {
      revealingSoon = 0;
      revealFocused({ instant: true });
    });
  };
  document.addEventListener('input', revealWhileTyping, true);
  document.addEventListener('selectionchange', revealWhileTyping, true);

  /** Whether the keyboard (or a hardware one's cursor) is in a field of an email box: not on its buttons, which a mouse focuses. */
  const composingNow = () => !!document.activeElement?.matches?.('input, textarea') && !!document.activeElement.closest?.('.compose-box');
  /**
   * Writing an email: the orb and the box under it make way (compose.css), so the email has the screen above the
   * keyboard, with its Send and Cancel at its foot; the area's scrolled to it.
   */
  let pressing = false;
  let pressTimer = 0;
  function markComposing() {
    const on = composingNow();
    // Not while a finger or the pointer is down in the box: a mouse press on Send or Cancel moves the focus off the
    // field first, and the orb and the box coming back (the area changing height) would move the button out from under
    // the press, so its click would never come.
    if (!on && pressing) return;
    if (html.classList.contains('composing') === on) return;
    html.classList.toggle('composing', on);
    fitReply();
    // The area has a different height with the orb and the box back (or gone): the email is scrolled to again, once
    // the keyboard's finished with its own move.
    requestAnimationFrame(() => alignCompose());
    if (!on) setTimeout(() => alignCompose(), 420);
  }
  addEventListener('jester-keyboard', (event) => {
    const height = Math.max(0, Number(event.detail?.height) || 0);
    const ms = Math.round((Number(event.detail?.duration) || 0.25) * 1000);
    keyboardPx = height;
    html.style.setProperty('--kb-ms', `${ms}ms`);
    html.classList.add('keyboard-moving');
    clearTimeout(moving);
    moving = setTimeout(() => {
      moving = 0;
      html.classList.remove('keyboard-moving');
      fitKeyboard();
      revealFocused();
      // The area's height has changed with the keyboard: an email box is kept at its top, Send and Cancel in sight.
      if (composingNow() || html.classList.contains('composing') || composeAligned) alignCompose();
    }, ms + 80);
    if (height > 120 && typingNow()) {
      html.classList.add('keyboard');
      fitTo(innerHeight - height + tuck(height));
    } else {
      // Going down: to the whole height, over the keyboard's own time, and only then nothing set.
      fitTo(innerHeight);
    }
    fitReply();
  });
  // In the app the viewport no longer moves for the keyboard; whatever it tells, the app's word is the one.
  if (!ownKeyboard) {
    view?.addEventListener('resize', fitKeyboard);
    view?.addEventListener('scroll', fitKeyboard);
  }
  const pressed = (event) => {
    if (!event.target?.closest?.('.compose-box')) return;
    pressing = true;
    clearTimeout(pressTimer);
  };
  const released = () => {
    if (!pressing) return;
    clearTimeout(pressTimer);
    pressTimer = setTimeout(() => {
      pressing = false;
      markComposing();
    }, 350);
  };
  document.addEventListener('pointerdown', pressed, true);
  document.addEventListener('pointerup', released, true);
  document.addEventListener('pointercancel', released, true);
  document.addEventListener('focusin', () => {
    markComposing();
    setTimeout(() => {
      if (moving) return;
      fitKeyboard();
      revealFocused();
    }, 60);
  });
  // Not at once: going from one field of the box to the next is a focusout and then a focusin.
  document.addEventListener('focusout', () => {
    setTimeout(markComposing, 0);
    setTimeout(() => moving || fitKeyboard(), 60);
  });
  addEventListener('resize', () => {
    if (landed) orb.resize(PHONE_ORB_PX);
    // Turned: the home indicator's room is measured again.
    if (!html.classList.contains('keyboard')) tuckPx = null;
    fitReply();
  });

  // ——— His server, out of reach and back ———

  let offlineTimer = null;
  let slowTimer = null;
  let saidOffline = false;
  const cantReach = () => {
    saidOffline = 'offline';
    toast({ id: 'offline', type: 'warning', title: 'Can’t reach Jester’s server', text: 'Trying again…', ms: null });
  };
  let serverWas = html.dataset.server;
  new MutationObserver(() => {
    const server = html.dataset.server;
    // Each try that fails says "off" again (web/shim.js): how long he's been gone is from the first.
    if (server === serverWas) return;
    serverWas = server;
    clearTimeout(offlineTimer);
    clearTimeout(slowTimer);
    if (server === 'off')
      offlineTimer = setTimeout(() => {
        if (!html.dataset.restarting) return cantReach();
        // Asked to restart (web/shim.js), he's gone because he was told to be: until that's gone on too long to be it.
        saidOffline = 'restarting';
        toast({ id: 'offline', type: 'info', title: 'Jester is restarting', text: 'Back in a few seconds.', ms: null });
        slowTimer = setTimeout(() => {
          delete html.dataset.restarting;
          cantReach();
        }, RESTART_SLOW_MS);
      }, OFFLINE_MS);
    else if (server === 'on' && saidOffline) {
      const back = saidOffline === 'restarting' ? 'Jester is back' : 'Back online';
      saidOffline = false;
      dismiss('offline');
      toast({ id: 'online', type: 'success', title: back, ms: 2200, haptic: '' });
    }
  }).observe(html, { attributes: true, attributeFilter: ['data-server'] });

  // ——— A notification while he's in front (his iPhone app: page.js hands it here) ———

  // Through the app's onPush, which tells it this page shows them (without it, iOS shows them itself).
  const pushed = (detail) => {
    const { title, body, tag, opened, tapped } = detail || {};
    // (An older app said a tap this way too.)
    if (opened || tapped) return void (tag === 'reply' && go('main'));
    if (tag === 'reply' && current() === 'main') return;
    toast({ id: tag ? `push-${tag}` : undefined, type: 'info', title: String(title || 'Jester'), text: String(body || ''), ...(tag === 'reply' ? { onTap: () => go('main') } : {}) });
  };
  if (typeof globalThis.jesterPhone?.onPush === 'function') globalThis.jesterPhone.onPush(pushed);
  else addEventListener('jester-push', (event) => pushed(event.detail));
  // Tapped in the phone's notifications, which brought him up: a reply is on his screen. page.js keeps a tap that
  // came before this page was listening, and hands it over here (`onOpen`).
  const tappedOpen = (detail) => {
    if (detail?.tag === 'reply') go('main');
  };
  if (typeof globalThis.jesterPhone?.onOpen === 'function') globalThis.jesterPhone.onOpen(tappedOpen);
  else addEventListener('jester-push-open', (event) => tappedOpen(event.detail));

  // ——— Told by home.js ———

  return {
    on: true,
    /** The phone's opening (true), or nothing played (false: home.js plays its own). */
    intro,
    /** The chat going on, as home.js has just drawn it. */
    chat(next) {
      const before = chat;
      const scopeBefore = requestScope(before);
      chat = { id: String(next?.id || ''), lines: Array.isArray(next?.lines) ? next.lines : [] };
      // Another chat (another device's, looked at; or the next one): what he was doing in the last, and its pills, are
      // no news here; nor is a question asked in it, whose buttons would now type into this one. What this chat has
      // waiting comes with it (home.js: jester/chats' `working` and `asking`).
      if (chat.id !== before.id) {
        clearWorks();
        if (askingNow && askingNow.chat !== chat.id) dropAsking();
      }
      // A new request: the row's emptied of the last one's, and fills with what this one brings. What's over of the
      // last is let go; what's still at work keeps its pill (with its Stop), not a card. Unless what they said is
      // their answer to the question it raised ("Yes", tapped or typed, while a task waits on it): that's the same
      // request carried on, and what's at work for it, with its Stop, stays in the row, closed or not as it was.
      const scopeNow = requestScope(chat);
      if (scopeNow !== scopeBefore) {
        const answering = chat.id === before.id && askingScope === scopeBefore && (askingNow || Date.now() - askingEndedAt < ANSWERED_MS);
        for (const [id, one] of works) {
          if (one.state !== 'doing') works.delete(id);
          else if (answering && one.scope === scopeBefore) {
            one.scope = scopeNow;
            if (closed.has(`tool:mac-${id}@${scopeBefore}`)) closed.add(`tool:mac-${id}@${scopeNow}`);
          }
        }
        if (answering && askingNow) askingScope = scopeNow;
      }
      const fresh = chat.id === before.id && chat.lines.length > before.lines.length ? chat.lines.slice(before.lines.length) : [];
      const said = fresh.filter((line) => line.who === 'jester' && !line.hidden && String(line.text || '').trim()).at(-1);
      if (said) {
        // His reply is here: what was done for it is on its own card now.
        for (const [id, one] of works) if (one.state !== 'doing') works.delete(id);
        // Arriving while they're on another screen: its first words, and a tap back to it.
        if (current() !== 'main') toast({ id: 'reply', type: 'info', title: firstSentence(said.text), text: 'Jester', onTap: () => go('main') });
      }
      // The row first: its cards, or none, are part of the reply's height, which drawReply fits to the top.
      drawRow();
      drawReply();
    },
    screen(name) {
      if (name === 'main') dismiss('reply');
      // Work going on: its pill while they're elsewhere, its card (and no pill) back on his screen.
      workPills();
      // What's playing is kept current only while it's on screen.
      mediaLive();
    },
    /** `jester/work`: a slow tool starting, done, or not. */
    work(one) {
      if (!one?.id) return;
      const id = String(one.id);
      const was = works.get(id);
      const item = {
        id,
        tool: String(one.tool || ''),
        label: String(one.label || 'Working on it'),
        state: ['doing', 'done', 'failed'].includes(one.state) ? one.state : 'doing',
        text: String(one.text || ''),
        chat: String(one.chat || ''),
        // Which Mac it's on (a task there has its own card, with Stop: the user, 2026-12-07), and whether it can be.
        mac: one.mac && typeof one.mac === 'object' ? { id: String(one.mac.id || ''), name: String(one.mac.name || '') } : was?.mac || null,
        stoppable: one.stoppable === true || (one.stoppable === undefined && was?.stoppable === true),
        // The request it's for: the one newest when it started (their line's in before his tools start on it).
        scope: was?.scope || requestScope(chat)
      };
      works.set(id, item);
      if (item.state !== 'doing') stopping.delete(id);
      clearTimeout(staleTimers.get(id));
      staleTimers.delete(id);
      if (item.state === 'doing')
        staleTimers.set(
          id,
          setTimeout(() => {
            staleTimers.delete(id);
            if (works.get(id)?.state !== 'doing') return;
            works.delete(id);
            dismiss(`work-${id}`);
            drawRow();
          }, WORK_STALE_MS)
        );
      // A search the server shows as it goes (jester/research-state) has that pill, with its Stop: not this one too.
      if (item.state === 'doing') {
        // A Mac's task has its Stop on its pill too: its card may be closed, or another request's cards showing. Its
        // steps are on the card, not the pill, which would grow over his reply with each.
        const stop = item.stoppable && !stopping.has(id) ? { button: { title: 'Stop', onClick: () => stopWork({ work: id, mac: item.mac }) } } : {};
        // Once: its next steps don't put it up again (the island's pill would come in anew with each).
        const fresh = was?.state !== 'doing' || was.label !== item.label || !isUp(`work-${id}`);
        // Its card in the row in front of them says it already: the pill is for when it isn't (another screen, the
        // card closed), not the same thing twice on one screen.
        drawRow();
        if (cardShown(item)) dismiss(`work-${id}`);
        else if (fresh && !(researching && item.tool === 'search_web')) toast({ id: `work-${id}`, type: 'loading', title: item.label, ...stop });
      } else {
        dismiss(`work-${id}`);
        // Called off (the server's 'failed' with "Stopped"): stopped, not gone wrong.
        const stopped = item.state === 'failed' && /^stopped\.?$/i.test(item.text);
        toast({ id: `work-${id}-end`, type: item.state === 'done' ? 'success' : stopped ? 'info' : 'error', title: item.state === 'done' ? `Done: ${item.label}` : stopped ? `Stopped: ${item.label}` : `Didn’t work: ${item.label}`, text: stopped || /^didn.t work\.?$/i.test(item.text) ? '' : item.text, ms: item.state === 'done' || stopped ? 2600 : undefined });
        setTimeout(() => {
          if (works.get(id)?.state === item.state) {
            works.delete(id);
            drawRow();
          }
        }, WORK_KEPT_MS);
      }
      drawRow();
    },
    /** `jester/asking`: a question waiting on their OK, or null once it's answered. */
    asking(next) {
      const was = askingNow;
      askingNow = next && typeof next === 'object' && next.id ? next : null;
      // Answered (or gone): their line that answered it may come just after, and is the same request carried on (chat).
      if (was?.id && was.id !== askingNow?.id) askingEndedAt = Date.now();
      // Raised while this request's answered: its card's in the row for it, and not for the next.
      if (askingNow && askingNow.id !== was?.id) askingScope = requestScope(chat);
      if (was?.id && was.id !== askingNow?.id) dismiss(`ask-${was.id}`);
      // Asked while they're on another screen, or with a video or a picture over this one: the question, and its first
      // two answers, where they are.
      if (askingNow && (current() !== 'main' || galleryUp())) {
        const toMain = () => {
          closeGallery({ byHand: true });
          go('main');
        };
        const prompt = askingToast(askingNow, !!(askingNow.compose || hasCompose(askingNow.id)));
        const answer = (text) => () => chrome.runtime.sendMessage({ type: 'jester/talk-type', text }).catch(() => undefined);
        // To the email, scrolled to, not answered from here (the user, 2026-12-17: they should "see how the email will
        // be formatted ... before it is sent"): its own Send and Cancel are the answer.
        const review = () => {
          toMain();
          reviewing = askingNow?.id || '';
          setTimeout(() => alignCompose({ smooth: true }), 60);
        };
        // In the tap: the box out and focused while it lasts, so iOS raises the keyboard.
        const write = () => {
          toMain();
          openBox();
        };
        const act = (button) => (button.do === 'review' ? review : answer(button.title));
        toast({
          id: `ask-${askingNow.id}`,
          type: 'warning',
          title: prompt.title,
          text: prompt.text,
          ms: null,
          ...(prompt.buttons[0] ? { button: { title: prompt.buttons[0].title, onClick: act(prompt.buttons[0]) } } : {}),
          ...(prompt.buttons[1] ? { secondary: { title: prompt.buttons[1].title, onClick: act(prompt.buttons[1]) } } : {}),
          onTap: prompt.tap === 'review' ? review : prompt.tap === 'write' ? write : toMain
        });
      }
      drawRow();
    },
    /**
     * What the server says is going on in this chat now (jester/chats' answer, as this page opens, comes back to his
     * server or looks at another device's chat): what he's doing and what he's asking. Whatever else showed was
     * missed ending (its "done", or the question's answer, came while this page wasn't listening), and goes.
     * @param {{working?:object|null, asking?:object|null}} now
     */
    live(now = {}) {
      if (!now || typeof now !== 'object') return;
      if (Object.hasOwn(now, 'working')) {
        const keep = now.working?.id && now.working.state === 'doing' ? String(now.working.id) : '';
        for (const [id, one] of [...works]) {
          if (one.state !== 'doing' || id === keep) continue;
          works.delete(id);
          dismiss(`work-${id}`);
          clearTimeout(staleTimers.get(id));
          staleTimers.delete(id);
        }
        if (keep && !works.has(keep)) this.work(now.working);
      }
      if (Object.hasOwn(now, 'asking')) {
        const next = now.asking?.id ? now.asking : null;
        if (next?.id !== askingNow?.id) {
          if (!next) dropAsking();
          else {
            tookAsking(next);
            this.asking(next);
          }
        }
      }
      drawRow();
    },
    /** `jester/tasks-changed`, with what happened when the server says. */
    tasks(message) {
      const task = message?.task;
      if (task?.id && task.type) taskTypes.set(String(task.id), String(task.type));
      // A reminder come due (tasks.js rang): a pill that stays, with Done and Snooze, till it's one or the other.
      // Only a timer rings (ring.js: its pill is drawRinging's); a reminder is never "quiet", it's done, snoozed or
      // removed. The server can say `rang` twice for a task: one pill, by its id.
      if (!task?.id || task.type === 'timer') return;
      const id = String(task.id);
      if (message.event === 'rang' && !isUp(`remind-${id}`)) {
        const ask = (op) => () => chrome.runtime.sendMessage({ type: 'jester/tasks', op, id, ...(op === 'snooze' ? { minutes: 10 } : {}) }).then(() => refreshCards(), () => undefined);
        toast({ id: `remind-${id}`, type: 'live', title: String(task.text || 'Reminder'), text: 'Reminder', button: { title: 'Done', onClick: ask('done') }, secondary: { title: 'Snooze 10 min', onClick: ask('snooze') } });
      } else if (['done', 'snoozed', 'removed', 'cancelled'].includes(message.event)) dismiss(`remind-${id}`);
    },
    /** `jester/research-state`: his search, as a pill that stays while it goes, with Stop. */
    research(research) {
      researching = research?.active === true;
      if (!researching) return void dismiss('research');
      for (const [id, one] of works) if (one.tool === 'search_web' && one.state === 'doing') dismiss(`work-${id}`);
      const label = typeof research.label === 'string' ? research.label.replace(/\s+/g, ' ').trim().slice(0, 120) : '';
      toast({
        id: 'research',
        type: 'loading',
        title: research.phase === 'routing' ? 'Planning your search' : 'Searching the internet',
        text: /^searching the internet[.…]*$/i.test(label) ? '' : label,
        button: { title: 'Stop', onClick: () => chrome.runtime.sendMessage({ type: 'jester/research', op: 'stop' }).catch(() => undefined) }
      });
    },
    /** A word for a moment (that a chat's in Chats now, what a command said aloud did): a note at the top. */
    note(text) {
      if (!String(text || '').trim()) return true;
      toast({ type: 'info', title: String(text), haptic: '' });
      return true;
    }
  };
}

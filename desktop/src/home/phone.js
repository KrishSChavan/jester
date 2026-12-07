/**
 * His screen on a phone (the user, 2026-12-07, from their Figma "AI Helper"): his latest reply big at the top, what
 * they said small above it, and the earlier lines of the chat a pull up from there; under it a row of cards to swipe
 * through (what the reply was made of, what he's doing, what's ringing, what's waiting on them); the orb at the
 * bottom right, over the box to type in, and the orb is the mic: a tap and he listens for one request, no name
 * needed; held, listening for his name goes on or off. Chats is a swipe right away, Settings a swipe left.
 *
 * Only on a phone (`html.phone`: web/shim.js, or his iPhone app's page.js). The Mac's windows load this too and it
 * does nothing there: everything it draws is hidden till it's shown here, and phone.css is all `html.phone`.
 *
 * The chat going on is still drawn by home.js into #live-lines, the pending dots and what's being said (`.now`)
 * included: on the phone that list is the earlier lines, its newest exchange hidden from it (`.in-reply`) because
 * it's drawn big in #reply instead, from the same lines.
 */

import { cardElement, refreshCards, shelfOf, tookAsking, watchCards } from './cards.js';
import { lineCards } from './chats.js';
import { dismiss, haptic, isUp, onPhone, toast } from './toasts.js';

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
/** The server out of reach this long before it's said: a moment's drop as the phone wakes isn't news. */
const OFFLINE_MS = 4000;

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

/** The cards a reply brought: its `card`, then `cards[]`, then the web's results from its `sources`. */
export function replyCards(line) {
  if (!line || line.hidden) return [];
  const cards = [];
  if (line.card && typeof line.card === 'object') cards.push(line.card);
  cards.push(...lineCards(line));
  if (Array.isArray(line.sources) && line.sources.length) cards.push({ kind: 'search', sources: line.sources });
  return cards;
}

/** A card's place in the row, so the same thing is there once: its kind and id, or where it came from. */
export const cardKey = (card, fallback) => `${card?.kind || 'card'}:${card?.id !== undefined && card?.id !== null && card?.id !== '' ? card.id : fallback}`;

/**
 * The row of cards, in order: a question waiting on their OK, what he's doing, what's ringing, what this reply
 * brought, the timers and reminders running or soon, then briefings and offers waiting. Each once.
 * @returns {{key:string, card:object, go?:string}[]}
 */
export function rowOf({ asking = null, work = [], tasks = {}, replies = [], briefings = [], offers = [], now = Date.now() } = {}) {
  const row = [];
  const seen = new Set();
  const add = (card, fallback, go = '') => {
    const key = cardKey(card, fallback);
    if (seen.has(key)) return;
    seen.add(key);
    row.push({ key, card, ...(go ? { go } : {}) });
  };
  if (asking?.id) add({ kind: 'ok', id: String(asking.id), question: asking.question, options: asking.options, status: 'open' }, 'asking');
  if (work.length) add({ kind: 'tool', id: 'work', items: work.map((one) => ({ tool: one.tool, label: one.label, text: one.text, state: one.state === 'done' ? 'ok' : one.state === 'failed' ? 'failed' : 'doing' })) }, 'work');
  const shelf = shelfOf(tasks, now).cards;
  const ringing = tasks?.ringing ? shelf.filter((card) => card.id === tasks.ringing.id) : [];
  for (const card of ringing) add(card, 'ringing', 'tasks');
  const offered = new Set();
  replies.forEach((line, lineIndex) =>
    replyCards(line).forEach((card, index) => {
      for (const id of card.kind === 'offers' ? card.ids || [] : card.offerIds || []) offered.add(String(id));
      add(card, `${line.at || lineIndex}:${index}`, card.kind === 'task' ? 'tasks' : '');
    })
  );
  for (const card of shelf) add(card, 'shelf', 'tasks');
  for (const card of briefings) add(card, 'brief');
  // Offers his reply has on its own card already aren't shown again beside it.
  const waiting = offers.filter((id) => !offered.has(String(id)));
  if (waiting.length) add({ kind: 'offers', ids: waiting }, 'offers');
  return row;
}

/** What the orb in its corner says of his listening: a word under it, and how its ring looks. */
export function dockStatus({ settings, desktop } = {}) {
  if (!settings) return { listen: 'idle', caption: '' };
  const { listening, problem, wanted } = desktop?.continuous || {};
  if (!settings.enabled) return { listen: 'off', caption: 'Off', wanted: !!wanted };
  if (desktop?.engine?.state === SLEEPING) return { listen: 'asleep', caption: 'Asleep', wanted: !!wanted };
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
  const nothing = { chat() {}, screen() {}, work() {}, asking() {}, live() {}, tasks() {}, research() {}, shelves() {}, note: () => false, on: false };
  if (!onPhone() || !$('reply')) return nothing;

  const html = document.documentElement;
  let chat = { id: '', lines: [] };
  let exchangeKey = '';
  let askingNow = null;
  /** What he's doing or has just done, by id (`jester/work`). */
  const works = new Map();
  let tasksState = {};
  let briefings = [];
  let offers = [];
  const kept = new Map();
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
    reply.textContent = idle ? $('hint')?.textContent || '' : text;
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
    $('reply').style.minHeight = `${live.clientHeight}px`;
  }

  // Whatever home.js draws into the chat (lines, the dots, what's being said) or under the orb (how to start).
  const watch = new MutationObserver(() => drawReply());
  watch.observe($('live-lines'), { childList: true, subtree: true, characterData: true });
  if ($('hint')) watch.observe($('hint'), { childList: true, subtree: true, characterData: true });

  // ——— The row of cards ———

  const row = $('card-row');
  function drawRow() {
    const { replies } = latestExchange(chat.lines);
    const list = rowOf({ asking: askingNow, work: [...works.values()], tasks: tasksState, replies, briefings, offers, now: tasksState.now || Date.now() });
    const elements = list.map(({ key, card, go: place }) => {
      const sign = JSON.stringify(card);
      let entry = kept.get(key);
      if (!entry || entry.sign !== sign) {
        const el = cardElement(card, place ? { go: place } : {});
        el.setAttribute('role', 'listitem');
        entry = { el, sign };
        kept.set(key, entry);
      }
      return entry.el;
    });
    for (const key of [...kept.keys()]) if (!list.some((item) => item.key === key)) kept.delete(key);
    row.hidden = elements.length === 0;
    // Only what's changed: a card keeps itself current (its timer counting down), and isn't drawn again. Put in place
    // one by one: the cards that stay are never taken out and put back, which would play their coming-in again (a
    // task's every step, each card of the row fading in anew).
    // Those gone (answered, or remade with new words) are taken out first: left in place, every card after one would
    // fail its place check below and be moved, playing its coming-in again.
    for (const child of [...row.children]) if (!elements.includes(child)) child.remove();
    elements.forEach((el, index) => {
      if (row.children[index] !== el) row.insertBefore(el, row.children[index] || null);
    });
    // Something new at the front: the row's back to its start, to show it (in a moment, with less motion asked for).
    const first = list[0]?.key || '';
    if (first !== rowFirst) {
      rowFirst = first;
      row.scrollTo?.({ left: 0, behavior: globalThis.matchMedia?.('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
    }
  }

  watchCards((list) => {
    tasksState = list;
    drawRow();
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
  async function talkNow() {
    haptic('light');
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
    if (held) {
      held = false;
      return;
    }
    talkNow();
  });

  function drawDock(now = state()) {
    const status = dockStatus(now);
    dock.dataset.listen = status.listen;
    $('orb-caption').textContent = status.caption;
    $('orb-caption').hidden = !status.caption;
    dock.title = `Talk to Jester. Hold to turn listening for his name ${status.wanted ? 'off' : 'on'}.`;
  }
  onRender(drawDock);
  drawDock();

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

  const view = globalThis.visualViewport;
  function fitKeyboard() {
    if (!view) return;
    const typing = !!document.activeElement?.matches?.('textarea, input, [contenteditable]');
    const open = typing && innerHeight - view.height > 120;
    html.classList.toggle('keyboard', open);
    if (open) {
      html.style.setProperty('--vv-top', `${Math.round(view.offsetTop)}px`);
      html.style.setProperty('--vv-height', `${Math.round(view.height)}px`);
    } else {
      html.style.removeProperty('--vv-top');
      html.style.removeProperty('--vv-height');
      // iOS can leave the page scrolled where it put the box: back, with the keyboard gone.
      if (scrollY) scrollTo(0, 0);
    }
    fitReply();
  }
  view?.addEventListener('resize', fitKeyboard);
  view?.addEventListener('scroll', fitKeyboard);
  document.addEventListener('focusin', () => setTimeout(fitKeyboard, 60));
  document.addEventListener('focusout', () => setTimeout(fitKeyboard, 60));
  addEventListener('resize', () => {
    orb.resize(PHONE_ORB_PX);
    fitReply();
  });

  // ——— His server, out of reach and back ———

  let offlineTimer = null;
  let saidOffline = false;
  new MutationObserver(() => {
    const server = html.dataset.server;
    clearTimeout(offlineTimer);
    if (server === 'off')
      offlineTimer = setTimeout(() => {
        saidOffline = true;
        toast({ id: 'offline', type: 'warning', title: 'Can’t reach Jester’s server', text: 'Trying again…', ms: null });
      }, OFFLINE_MS);
    else if (server === 'on' && saidOffline) {
      saidOffline = false;
      dismiss('offline');
      toast({ id: 'online', type: 'success', title: 'Back online', ms: 2200, haptic: '' });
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
    /** The chat going on, as home.js has just drawn it. */
    chat(next) {
      const before = chat;
      chat = { id: String(next?.id || ''), lines: Array.isArray(next?.lines) ? next.lines : [] };
      // Another chat (another device's, looked at; or the next one): what he was doing in the last, and its pills, are
      // no news here; nor is a question asked in it, whose buttons would now type into this one. What this chat has
      // waiting comes with it (home.js: jester/chats' `working` and `asking`).
      if (chat.id !== before.id) {
        clearWorks();
        if (askingNow && askingNow.chat !== chat.id) dropAsking();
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
    },
    /** `jester/work`: a slow tool starting, done, or not. */
    work(one) {
      if (!one?.id) return;
      const id = String(one.id);
      const item = { id, tool: String(one.tool || ''), label: String(one.label || 'Working on it'), state: ['doing', 'done', 'failed'].includes(one.state) ? one.state : 'doing', text: String(one.text || '') };
      works.set(id, item);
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
        if (!(researching && item.tool === 'search_web')) toast({ id: `work-${id}`, type: 'loading', title: item.label });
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
      if (was?.id && was.id !== askingNow?.id) dismiss(`ask-${was.id}`);
      // Asked while they're on another screen: the question, and its first two answers, where they are.
      if (askingNow && current() !== 'main') {
        // No options: a question they answer in their own words (every yes-or-no one comes with Yes and No). No
        // buttons, then, that would send "Yes" as their answer: a tap takes them to the box to write it.
        const options = (Array.isArray(askingNow.options) ? askingNow.options : []).slice(0, 2).map(String);
        const answer = (text) => () => chrome.runtime.sendMessage({ type: 'jester/talk-type', text }).catch(() => undefined);
        const write = () => {
          go('main');
          setTimeout(() => $('text')?.focus(), 350);
        };
        toast({
          id: `ask-${askingNow.id}`,
          type: 'warning',
          title: String(askingNow.question || 'Should I go ahead?'),
          text: options.length ? 'Jester needs your OK' : 'Jester needs your answer',
          ms: null,
          ...(options[0] ? { button: { title: options[0], onClick: answer(options[0]) } } : {}),
          ...(options[1] ? { secondary: { title: options[1], onClick: answer(options[1]) } } : {}),
          onTap: options.length ? () => go('main') : write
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
    /** Today's briefings and the offers waiting, which the phone shows in the row rather than on shelves. */
    shelves(next = {}) {
      if (Array.isArray(next.briefings)) briefings = next.briefings;
      if (Array.isArray(next.offers)) offers = next.offers;
      drawRow();
    },
    /** A word for a moment (that a chat's in Chats now, what a command said aloud did): a note at the top. */
    note(text) {
      if (!String(text || '').trim()) return true;
      toast({ type: 'info', title: String(text), haptic: '' });
      return true;
    }
  };
}

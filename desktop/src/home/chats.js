/**
 * Chats: the chat going on, at the top (the user, 2026-12-06: "Live chats in the
 * list"), then every conversation that's over, word for word, kept until it's
 * deleted (main.js keeps them, chat-archive.js), in the screens to the left of
 * the orb, a page at a time. One opened can be read, deleted, or carried on:
 * picked up, it's the chat going on again, under the orb, and he has all of it
 * to go on. On his server it's one chat across every device, so what was said on
 * the phone is here on the Mac too.
 */

import { cardElement, hasCompose } from './cards.js';
import { sourceCardsElement } from './research.js';
import { fitBox } from './typing.js';

const $ = (id) => document.getElementById(id);
const DAY_MS = 24 * 60 * 60 * 1000;
/** Delete is clicked twice: the second click counts up to this long after the first. */
const CONFIRM_MS = 4000;
/** …but not sooner than this, or a double-click would delete before "Delete" was ever seen. */
const CONFIRM_AFTER_MS = 450;

const ask = (message) => chrome.runtime.sendMessage({ type: 'jester/chats', ...message }).catch(() => null);

const dayStart = (ms) => {
  const date = new Date(ms);
  return new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
};

/** "Today", "Yesterday", or the day's name and date. */
export function dayLabel(ms, now = Date.now()) {
  const days = Math.round((dayStart(now) - dayStart(ms)) / DAY_MS);
  if (days === 0) return 'Today';
  if (days === 1) return 'Yesterday';
  return new Date(ms).toLocaleDateString(undefined, { weekday: 'long', month: 'short', day: 'numeric' });
}

export const clock = (ms) => new Date(ms).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });

/** The cards a line has besides its one `card` (the server's `cards[]`, six at most): each a card's object. */
export const lineCards = (line) => (Array.isArray(line?.cards) ? line.cards.filter((card) => card && typeof card === 'object' && typeof card.kind === 'string').slice(0, 6) : []);

/**
 * The pages behind a line, less those its pictures or videos are from: each of those is on the gallery's own card,
 * with its link, and would only be there twice.
 */
export function lineSources(line) {
  const shown = new Set([line?.card, ...lineCards(line)].flatMap((card) => (card?.kind === 'gallery' && Array.isArray(card.items) ? card.items.map((item) => item?.url) : [])));
  return (Array.isArray(line?.sources) ? line.sources : []).filter((source) => !shown.has(source?.url));
}

/** A line of a chat: yours in a bubble, his as words. */
export function lineElement(line) {
  const item = document.createElement('li');
  const classes = ['line', line.who === 'jester' ? 'jester' : 'you'];
  if (line.hidden) classes.push('hidden-text');
  if (line.earlier) classes.push('earlier');
  // Only on a phone (phone.css, phone.js): the Mac's windows draw a line as they always have, its one card and its
  // sources, and ask their questions in their own window.
  const onPhone = !!globalThis.document?.documentElement?.classList?.contains('phone');
  // Two are the exceptions, on the Mac's window and his website too: pictures and videos he found (gallery.js), which
  // are for looking at wherever they are, and an email waiting on their OK, its box (cards.js, compose-box.js) where
  // they can read it and change it before it goes. Any other question's card stays out, as they have always been
  // asked in their own window.
  const more = onPhone ? lineCards(line) : lineCards(line).filter((card) => card.kind === 'gallery' || (card.kind === 'ok' && hasCompose(card.id)));
  if (line.card || more.length) classes.push('carded');
  item.className = classes.join(' ');
  item.textContent = line.text;
  // What the line was about, to look at and act on: the timer it set, the reminder, the note (cards.js); then any
  // more it brought on a phone (the weather asked about, what his tools did, a question for their OK): there, in the
  // chat going on, they're in the row of cards instead (phone.css hides them here), and in Chats they're on the line.
  if (line.card && !line.hidden) item.append(cardElement(line.card));
  if (!line.hidden) for (const card of more) item.append(cardElement(card));
  if (line.who === 'jester' && !line.hidden) {
    const sources = sourceCardsElement(lineSources(line));
    if (sources) item.append(sources);
  }
  return item;
}

/** A line across the chat, with a few words on it: when it was, or where it was picked up. */
export function dividerElement(text) {
  const item = document.createElement('li');
  item.className = 'divider';
  item.setAttribute('role', 'separator');
  item.setAttribute('aria-label', text);
  item.textContent = text;
  return item;
}

/**
 * A chat's lines: those said before it was picked up again, then a line, then what's been said since.
 * @param {{who:string, text:string, at:string, earlier?:boolean, hidden?:boolean}[]} lines
 */
export function chatElements(lines) {
  const items = [];
  const first = Date.parse(lines[0]?.at);
  if (lines[0]?.earlier && Number.isFinite(first)) items.push(dividerElement(`${dayLabel(first)}, ${clock(first)}`));
  lines.forEach((line, index) => {
    if (index > 0 && lines[index - 1].earlier && !line.earlier) items.push(dividerElement('Picked up'));
    items.push(lineElement(line));
  });
  return items;
}

/**
 * @param {object} options
 * @param {(screen:string) => void} options.go
 * @param {() => void} options.onPickedUp  a chat is the one going on again: the orb's screen shows it
 */
export function createChats({ go, onPickedUp }) {
  let openId = '';
  let confirmTimer = null;
  let confirmAt = 0;
  let goingTimer = null;

  /** The chats kept so far, newest first, and whether there are older ones to show. */
  let kept = [];
  let more = false;
  let drawing = 0;

  /** A row of the list: what it's about, when, how long, and where it was talked to from. */
  function chatButton(chat, { live = false } = {}) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = live ? 'chat-item live' : 'chat-item';
    const title = document.createElement('span');
    title.className = 'title';
    title.textContent = chat.title;
    const when = document.createElement('time');
    when.dateTime = new Date(chat.lastAt).toISOString();
    // Where it was talked to from, on his website: one device or several.
    const where = chat.device ? ` · ${chat.device}` : '';
    when.textContent = live
      ? `${chat.running ? 'Working on it' : 'Going on'} · ${chat.lines} line${chat.lines === 1 ? '' : 's'}${where}`
      : `${clock(chat.lastAt)} · ${chat.lines} line${chat.lines === 1 ? '' : 's'}${where}`;
    button.append(title, when);
    return button;
  }

  /** The chats going on, as the list's first part: the one this window shows goes back to the orb; another is shown here. */
  function liveParts(live) {
    if (!live.length) return [];
    const heading = document.createElement('h2');
    heading.textContent = 'Now';
    return [heading, ...live.map((chat) => {
      const button = chatButton(chat, { live: true });
      button.addEventListener('click', async () => {
        if (!chat.here) await ask({ op: 'view', key: chat.key });
        go('main');
      });
      return button;
    })];
  }

  /** What's kept, by day, and a button for older ones when there are more. */
  function keptParts() {
    const parts = [];
    let day = '';
    for (const chat of kept) {
      const label = dayLabel(chat.lastAt);
      if (label !== day) {
        day = label;
        const heading = document.createElement('h2');
        heading.textContent = label;
        parts.push(heading);
      }
      const button = chatButton(chat);
      button.addEventListener('click', () => open(chat.id));
      parts.push(button);
    }
    if (more) {
      const older = document.createElement('button');
      older.type = 'button';
      older.className = 'chat-older';
      older.textContent = 'Show older chats';
      older.addEventListener('click', () => drawList({ older: true }));
      parts.push(older);
    }
    return parts;
  }

  /** The list drawn again: from the newest, or with the next page of older ones added (`older`). */
  async function drawList({ older = false } = {}) {
    const mine = ++drawing;
    const before = older && kept.length ? kept.at(-1).lastAt : undefined;
    const got = await ask({ op: 'list', ...(before ? { before } : {}) });
    // A newer drawing began meanwhile: this one's out of date.
    if (mine !== drawing || !got) return;
    kept = older ? [...kept, ...(got.chats || []).filter((chat) => !kept.some((had) => had.id === chat.id))] : got.chats || [];
    more = got.more === true;
    const live = Array.isArray(got.live) ? got.live : [];
    $('chats-none').hidden = kept.length > 0 || live.length > 0;
    $('chat-list').replaceChildren(...liveParts(live), ...keptParts());
  }

  function resetDelete() {
    clearTimeout(confirmTimer);
    const button = $('chat-delete');
    button.classList.remove('confirming');
    // An SVG has no `hidden` property, only the attribute.
    button.querySelector('svg').removeAttribute('hidden');
    button.querySelector('span').hidden = true;
    button.setAttribute('aria-label', 'Delete this chat');
  }

  /** `at`: how far down it was being read, when it's opened again where it was. */
  async function open(id, { at = null } = {}) {
    const chat = (await ask({ op: 'get', id }))?.chat;
    if (!chat) return drawList();
    openId = id;
    resetDelete();
    $('chat-title').textContent = `${dayLabel(chat.startedAt)}, ${clock(chat.startedAt)}`;
    $('chat-lines').replaceChildren(...chatElements(chat.lines));
    $('chat-text').value = '';
    $('chat-type').classList.remove('filled');
    // One line again, whatever was left in it for the chat before.
    fitBox($('chat-type'));
    go('chat');
    // Read from the end, as a chat is: what was said last is nearest the box to carry on in.
    $('chat-scroll').scrollTop = at ?? $('chat-scroll').scrollHeight;
    return undefined;
  }

  /**
   * Carried on: with what was typed, said to him; without, it's there under the orb to talk or type in. Refused
   * (he's busy, or it's gone), the words typed are given back, and why is said once at the end of the chat.
   */
  async function pickUp(text = '') {
    if (!openId) return;
    const reply = await ask({ op: 'resume', id: openId, text });
    if (!reply?.ok) {
      if (text && !$('chat-text').value) {
        $('chat-text').value = text;
        $('chat-type').classList.add('filled');
        // Given back as it was typed, lines and all: the box is the size for it again.
        fitBox($('chat-type'));
      }
      $('chat-lines').querySelector('.divider.refused')?.remove();
      const why = dividerElement(reply?.error || 'Jester couldn’t pick that chat up.');
      why.classList.add('refused');
      $('chat-lines').append(why);
      $('chat-scroll').scrollTop = $('chat-scroll').scrollHeight;
      return;
    }
    openId = '';
    onPickedUp(text);
  }

  $('chat-delete').addEventListener('click', async () => {
    const button = $('chat-delete');
    if (!button.classList.contains('confirming')) {
      confirmAt = Date.now();
      button.classList.add('confirming');
      button.querySelector('svg').setAttribute('hidden', '');
      button.querySelector('span').hidden = false;
      button.setAttribute('aria-label', 'Click again to delete this chat');
      confirmTimer = setTimeout(resetDelete, CONFIRM_MS);
      return;
    }
    if (Date.now() - confirmAt < CONFIRM_AFTER_MS) return;
    resetDelete();
    const id = openId;
    openId = '';
    await ask({ op: 'remove', id });
    go('chats');
  });
  $('chat-resume').addEventListener('click', () => pickUp());
  $('chat-type').addEventListener('submit', (event) => {
    event.preventDefault();
    const text = $('chat-text').value.trim();
    if (!text) return;
    $('chat-text').value = '';
    $('chat-type').classList.remove('filled');
    pickUp(text);
  });

  return {
    open,
    /** The chat being read, and how far down: for a page about to start itself again (web/shim.js). */
    get reading() {
      return openId ? { id: openId, at: Math.round($('chat-scroll').scrollTop) } : null;
    },
    /** A screen's coming in: Chats is listed afresh as it does. */
    shown(screen) {
      if (screen === 'chats') drawList();
      if (screen !== 'chat') resetDelete();
    },
    /** What's kept has changed (main.js says so): the list, if it's showing, is drawn again. */
    changed(screen) {
      if (screen === 'chats') drawList();
    },
    /** The chat going on changed: the list's "Now", if it's showing, is drawn again (a moment later, once for a burst). */
    going(screen) {
      if (screen !== 'chats') return;
      clearTimeout(goingTimer);
      goingTimer = setTimeout(() => drawList(), 400);
    }
  };
}

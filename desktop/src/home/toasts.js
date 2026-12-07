/**
 * Notes that come and go on the phone (the user, 2026-12-07, from their Figma "AI Helper"): a timer ringing, what
 * he's working on and how it went, his reply arriving while they're on another screen, and small words like "That
 * chat is in Chats now".
 *
 * In his iPhone app, on an iPhone with a Dynamic Island, each is a black pill that comes out of the island (dynaura
 * 0.2.2, MIT, vendored unchanged in src/vendor/dynaura/, as the user's Anagram Jam has it). Everywhere else on a
 * phone (Safari, a Home Screen app, an iPhone with a notch) it's a small card of his own colours at the top, under
 * the status bar. On the Mac's windows nothing shows: they have their own ways of saying these (the hint under the
 * orb, the note at the end of the chat), and look as they always have.
 *
 *   toast({title, text, type, id, ms, button, secondary, onTap}) → its id ('' where nothing shows)
 *   dismiss(id)
 *
 * type: 'info' | 'success' | 'error' | 'warning' | 'loading' | 'live'. A 'loading' or 'live' one stays until it's
 * dismissed (live: a timer ringing, with how long), and so does any asked for with `ms: null`; the rest go by
 * themselves after long enough to read them. One
 * with the same id as one up is changed in place. A pill shows one at a time: a short note that comes over one that
 * stays (a timer ringing) gives it back when it goes.
 */

const ISLAND_THEME = {
  background: '#000',
  foreground: '#efe9f7',
  muted: '#a79bbe',
  ring: 'rgba(255, 255, 255, 0.10)',
  button: 'rgba(255, 255, 255, 0.14)',
  success: '#78d3a6',
  error: '#ff8a9b',
  warning: '#f1b46a',
  info: '#b69cf5',
  loading: '#867d9d',
  live: '#8a63d8'
};
const TYPES = ['info', 'success', 'error', 'warning', 'loading', 'live'];
/** Shown together at most, as cards. */
const CARDS_MOST = 2;
/** The haptic each kind gives, in his iPhone app (page.js `jesterPhone.haptic`). */
const HAPTICS = { success: 'success', error: 'error', live: 'warning' };

const html = () => globalThis.document?.documentElement;
/** A phone (web/shim.js, or his iPhone app's page.js): the only place these show. */
export const onPhone = () => !!html()?.classList?.contains('phone');
/** His iPhone app on an iPhone with a Dynamic Island (page.js marks it). */
export const hasIsland = () => !!html()?.classList?.contains('has-island') || globalThis.jesterPhone?.island === true;
const calm = () => !!globalThis.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

/** A tap felt, in his iPhone app; nothing anywhere else. */
export function haptic(style) {
  try {
    globalThis.jesterPhone?.haptic?.(style);
  } catch {
    /* no app to feel it */
  }
}

const plain = (value, most) =>
  String(value ?? '')
    .replace(/[\u0000-\u001f\u007f]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, most);

/** Long enough to read: from 3½ seconds up to 8, by how many words. */
export const readingMs = (words) => Math.min(8000, Math.max(3500, 2500 + 45 * String(words).length));

/**
 * What a toast is, made whole from what was asked for: its id, kind, words and how long it stays (null: until it's
 * dismissed).
 */
export function toastOf({ title, text, type, id, ms, button, secondary, onTap, haptic: feel } = {}, next = () => '') {
  const kind = TYPES.includes(type) ? type : 'info';
  const words = plain(title, 90) || plain(text, 90) || 'Jester';
  const under = plain(title, 90) ? plain(text, 200) : '';
  // A 'loading' or 'live' one stays unless it's given a time; any kind asked for with `ms: null` stays too (a
  // question waiting on their OK, the server out of reach): till it's dismissed, whatever its colour.
  const sticky = kind === 'loading' || kind === 'live' || ms === null;
  const button$ = (one) => (one && typeof one.onClick === 'function' && plain(one.title, 24) ? { title: plain(one.title, 24), onClick: one.onClick } : null);
  return {
    id: plain(id, 80) || next(),
    type: kind,
    title: words,
    text: under,
    ms: sticky && (ms === undefined || ms === null) ? null : Number.isFinite(ms) && ms > 0 ? ms : sticky ? null : readingMs(`${words} ${under}`),
    sticky: sticky && !(Number.isFinite(ms) && ms > 0),
    button: button$(button),
    secondary: button$(secondary),
    onTap: typeof onTap === 'function' ? onTap : null,
    haptic: feel === undefined ? HAPTICS[kind] || '' : feel || ''
  };
}

let count = 0;
const nextId = () => `toast-${++count}`;
/** Those that stay till they're dismissed, by id, newest last: given back when a short one over them goes. */
const staying = new Map();

// ——— From the island (dynaura) ———

let lib = null;
let loading = null;
/** The pill's toast now, by our id. */
let current = '';
/** Dismissed by us: its pill's going is not to give anything back. */
const ended = new Set();

function loadIsland() {
  if (loading) return loading;
  const sheet = new Promise((resolve, reject) => {
    const link = document.createElement('link');
    link.rel = 'stylesheet';
    link.href = new URL('../vendor/dynaura/dynaura.css', import.meta.url).href;
    link.onload = resolve;
    link.onerror = reject;
    document.head.append(link);
  });
  loading = Promise.all([import('../vendor/dynaura/dynaura.js'), sheet])
    .then(([module]) => {
      module.createToaster({ position: 'top', offset: 12, theme: ISLAND_THEME, haptics: false, swipe: 'up' });
      html().classList.add('island-toasts');
      lib = module.dynaura;
      return lib;
    })
    .catch(() => null);
  return loading;
}
// Fetched as the page starts, so the first note is the island's already.
if (onPhone() && hasIsland() && globalThis.document) {
  const early = () => loadIsland();
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', early, { once: true });
  else early();
}

function islandShow(one) {
  if (calm()) document.querySelector('.dynaura-root')?.style.setProperty('--dynaura-duration', '1ms');
  current = one.id;
  ended.delete(one.id);
  // Every key given, even empty: a pill already up with this id is changed by merging (dynaura's update), and a key
  // left out would keep the old one's words or buttons under the new title.
  lib[one.type]({
    id: one.id,
    title: one.title,
    description: one.text || undefined,
    duration: one.ms,
    button: one.button || undefined,
    secondaryButton: one.secondary || undefined,
    onClick: one.onTap ? () => (one.onTap(), dismiss(one.id)) : undefined,
    onDismiss: (reason) => {
      if (current === one.id) current = '';
      // Replaced by another (`api`, not ours): one that stays comes back after it. Otherwise it's done with.
      if (reason !== 'api' || ended.has(one.id)) staying.delete(one.id);
      if (!current) setTimeout(giveBack, 60);
    }
  });
}

/** Nothing on the pill, and something that stays was put aside for a short one: it's back. */
function giveBack() {
  if (current || !lib) return;
  const last = [...staying.values()].at(-1);
  if (last) islandShow(last);
}

// ——— As a card, at the top, everywhere else on a phone ———

let stack = null;
const cards = new Map();

function stackEl() {
  if (stack?.isConnected) return stack;
  stack = document.createElement('div');
  stack.className = 'toasts';
  stack.setAttribute('role', 'status');
  stack.setAttribute('aria-live', 'polite');
  document.body.append(stack);
  return stack;
}

function cardShow(one) {
  const old = cards.get(one.id);
  clearTimeout(old?.timer);
  const card = old?.el || document.createElement('div');
  // Its kind as data-type, not a class: .live and .error are his page's own (home.css).
  card.className = 'toast';
  card.dataset.type = one.type;
  if (one.type === 'error') card.setAttribute('role', 'alert');
  else card.removeAttribute('role');
  const mark = document.createElement('span');
  mark.className = 'toast-mark';
  mark.setAttribute('aria-hidden', 'true');
  const words = document.createElement('div');
  words.className = 'toast-words';
  const title = document.createElement('strong');
  title.textContent = one.title;
  words.append(title);
  if (one.text) {
    const text = document.createElement('span');
    text.textContent = one.text;
    words.append(text);
  }
  const parts = [mark, words];
  const buttons = [one.secondary, one.button].filter(Boolean).map((button, index, all) => {
    const el = document.createElement('button');
    el.type = 'button';
    el.className = index === all.length - 1 && one.button ? 'toast-button primary' : 'toast-button';
    el.textContent = button.title;
    el.addEventListener('click', (event) => {
      event.stopPropagation();
      button.onClick();
      dismiss(one.id);
    });
    return el;
  });
  if (buttons.length) {
    const row = document.createElement('div');
    row.className = 'toast-buttons';
    row.append(...buttons);
    parts.push(row);
  }
  card.replaceChildren(...parts);
  if (!old) {
    // A tap: what it's for (back to his screen, say), or put away. A swipe up puts it away too.
    let from = null;
    card.addEventListener('pointerdown', (event) => (from = { y: event.clientY, at: event.timeStamp }));
    card.addEventListener('pointerup', (event) => {
      if (!from || event.target.closest?.('button')) return;
      const dy = event.clientY - from.y;
      from = null;
      if (dy < -20) return dismiss(one.id);
      if (Math.abs(dy) < 10) {
        const now = cards.get(one.id)?.one;
        now?.onTap?.();
        dismiss(one.id);
      }
      return undefined;
    });
    stackEl().prepend(card);
    if (!calm()) card.animate?.([{ opacity: 0, transform: 'translateY(-12px) scale(0.98)' }, { opacity: 1, transform: 'none' }], { duration: 240, easing: 'cubic-bezier(0.32, 0.72, 0, 1)' });
  }
  const entry = { el: card, one, timer: one.ms ? setTimeout(() => dismiss(one.id), one.ms) : null };
  cards.set(one.id, entry);
  // Only the newest few short ones: the oldest goes first. Those that stay (a timer ringing, what he's doing) aren't
  // counted against them, and the one just shown is never what goes, however many stay.
  const shorts = [...cards.values()].filter((each) => !each.one.sticky && each.one.id !== one.id);
  const room = Math.max(0, CARDS_MOST - 1 - [...cards.values()].filter((each) => each.one.sticky && each.one.id !== one.id).length);
  for (const each of shorts.slice(0, Math.max(0, shorts.length - room))) dismiss(each.one.id);
}

function cardHide(id) {
  const entry = cards.get(id);
  if (!entry) return;
  cards.delete(id);
  clearTimeout(entry.timer);
  const gone = () => entry.el.remove();
  if (calm() || !entry.el.animate) return gone();
  entry.el.animate([{ opacity: 1 }, { opacity: 0, transform: 'translateY(-10px) scale(0.98)' }], { duration: 160, easing: 'ease-in' }).finished.then(gone, gone);
  return undefined;
}

// ——— Up and away ———

/**
 * A note on the phone. Nothing anywhere else (the Mac's windows).
 * @returns {string} its id, for dismiss() or to change it; '' where nothing's shown
 */
export function toast(options = {}) {
  if (!onPhone() || !globalThis.document) return '';
  const one = toastOf(options, nextId);
  // Put up again after it was dismissed (the same timer ringing again, say): it's wanted now.
  ended.delete(one.id);
  if (one.sticky) {
    staying.delete(one.id);
    staying.set(one.id, one);
  }
  if (one.haptic) haptic(one.haptic);
  if (hasIsland()) {
    if (lib) islandShow(one);
    else
      loadIsland().then((ready) => {
        // Dismissed while it was loading: not shown at all.
        if (ended.has(one.id)) return;
        if (ready) islandShow(one);
        else cardShow(one);
      });
    return one.id;
  }
  cardShow(one);
  return one.id;
}

/** Put away, wherever it is: the pill's, or a card. */
export function dismiss(id) {
  const key = String(id ?? '');
  if (!key) return;
  staying.delete(key);
  ended.add(key);
  if (lib) lib.dismiss(key);
  cardHide(key);
}

/** Whether one is up (or waiting to come back): for tests, and for not saying the same thing twice. */
export const isUp = (id) => staying.has(String(id)) || cards.has(String(id)) || current === String(id);

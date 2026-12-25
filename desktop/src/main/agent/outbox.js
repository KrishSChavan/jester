/**
 * Messages a task has written, each until it's seen to have left its box.
 *
 * Written isn't sent, and pressed isn't sent either: Return in the To field picks a name, Return in a search opens a
 * chat, and Mail's Send may only ask about a missing subject. Until 2026-12-24 each of those counted as the message
 * going, by the key alone, and "All done." was said over a message still in its box; a reply posted with a button that
 * only says "Reply" counted as unsent, and was posted again. So what's asked here is always the same one thing: is the
 * text still in a box it was written in?
 *
 * Kept in memory for the task and its "keep going", never logged.
 */

import { nearlySame, sameText } from '../../../../jester-extension/src/common/paths.js';
import { parseShortcut } from '../os-actions.js';
import { asksToSend, browserApp, mailApp, menuPath, notTheMessage, writesMessage } from './actions.js';
import { elementById } from './screen.js';

/** Fields a message is written in: what's in one is what a Send button, or Return, sends. */
const MESSAGE_ROLES = new Set(['textarea', 'textfield', 'combobox']);
/** As much of a field's text as a read of the screen carries (the driver's), less a little for a word cut in two. */
const SHOWN = 200;
const CUT = 16;
/** What a control that sends what's written is called. */
export const SENDING_NAMES = /\b(?:send|reply|post|submit|comment|tweet|publish)\b/i;
/** The same, by the picture on it. */
const SENDING_ICONS = /\b(?:arrow|paper ?plane|share|respond)\b/i;
/** Controls that may be a Send with no name, or another. A row opened, or a tab, isn't one. */
const PRESSED = new Set(['button', 'image']);

const valueOf = (item) => (typeof item?.value === 'string' ? item.value : '');
/** The fields on screen that text to be sent may be in: not who it's to, its subject, or a search. */
const fieldsOf = (screen) => (screen?.elements || []).filter((item) => MESSAGE_ROLES.has(item.role) && !notTheMessage(item));
/** A window's title without its unread count: "(1) WhatsApp" is WhatsApp, "Inbox (3) - Gmail" is "Inbox - Gmail". */
export const titleOf = (screen) =>
  String(screen?.window?.title || '')
    .replace(/^\s*[([]\d+\+?[)\]]\s*/, '')
    .replace(/\s*[([]\d+\+?[)\]](?=\s*(?:$|[-–—|•]))/g, '')
    .replace(/\s*[-–—|•]\s*\d+\+? (?:new|unread) (?:items?|messages?|notifications?)\b/gi, '');
/** Who a window is with, by its title; '' when it only says the app's name, or nothing. */
export const whoseWindow = (screen) => {
  const title = titleOf(screen);
  const app = sameText(screen?.app?.name);
  return !title || !app || sameText(title) === app ? '' : title;
};

/** Fields that say who a message is to. */
const WHO_FIELD = /^\s*(?:to|(?:to )?recipients?)\s*:?\s*$/i;
/** Windows named for what's in them, not for whom it's to: a mail's subject, an inbox, a message not addressed yet. */
const NO_ONES = /^\s*(?:new|untitled) (?:message|chat|e-?mail|conversation|imessage)\b|\b(?:inbox|compose)\b/i;
/** What's left of a title that's only the names of chat apps and sites: "WhatsApp", "Instagram • Messages", "Zoom Workplace". */
const ONLY_NAMES = /\b(?:whatsapp|messenger|facebook|instagram|telegram|signal|slack|discord|skype|zoom|workplace|microsoft|teams|google|voice|imessages?|messages?|chats?|direct|dms?|home|web|desktop|app|for|new)\b|[^\p{L}\p{N}]+/giu;
/**
 * Who a message on this screen is to, for the record of what was sent; '' when that can't be told, and then the same
 * words again are asked about, never taken for the one that went. By the window's title alone, two mails about
 * "Dinner" were one, and the second was never sent, and "All done." was said (2026-12-24, its review).
 */
export function whoTo(screen) {
  const field = (screen?.elements || []).find((item) => MESSAGE_ROLES.has(item.role) && [item.label, item.placeholder, item.beside].some((name) => WHO_FIELD.test(String(name || ''))));
  if (field) return valueOf(field).trim();
  // A reply goes to whoever wrote: "Re: Lunch" is one person's.
  const title = titleOf(screen);
  // A page's title is the site's, as often as not: Mom's chat and Dad's in WhatsApp's were one, and Dad's was passed over.
  if (browserApp(screen?.app?.name) || !title.replace(ONLY_NAMES, '')) return '';
  return (mailApp(screen?.app?.name) && !/^\s*re\s*:/i.test(title)) || NO_ONES.test(title) ? '' : whoseWindow(screen);
}

/** Whether a field, as read, has this text in it. One longer than the read carries is known by how it starts. */
function shows(item, text) {
  const raw = valueOf(item);
  // The hint some boxes give as their text while they're empty: "hi" was found in "Message Sophia".
  if ([item.label, item.placeholder].some((hint) => hint && sameText(hint) === sameText(raw))) return false;
  const value = sameText(raw);
  const wanted = sameText(text);
  if (!value || !wanted) return false;
  if (!/[\p{L}\p{N}]/u.test(wanted)) return raw.includes(wanted);
  return ` ${value} `.includes(` ${wanted} `) || (raw.length >= SHOWN && wanted.startsWith(value.slice(0, -CUT)));
}
/** Whether what was sent had this text in it: the same words, a box with more in it, or one read cut short. */
const wentWith = (sent, text) => {
  const [all, mine] = [sameText(sent), sameText(text)];
  return nearlySame(sent, text) || (!!mine && ` ${all} `.includes(` ${mine} `)) || (String(sent).length >= SHOWN && mine.startsWith(all.slice(0, -CUT)));
};
/** Whether a read says all that's in a field: not cut short, and read at all. */
const whole = (item) => typeof item.value === 'string' && item.value.length < SHOWN;

/** What's in a message's box already, and goes with what a step adds to it; '' for one that takes its place, or is empty. */
export function draftIn(action, screen) {
  if (action.action !== 'type' || !['append', 'insert'].includes(action.mode)) return '';
  const field = action.id === undefined ? (screen?.elements || []).find((item) => item.focused) : elementById(screen, action.id);
  const value = valueOf(field).trim();
  return value && writesMessage(screen, field) && ![field.label, field.placeholder].some((hint) => hint && sameText(hint) === sameText(value)) ? value : '';
}

/**
 * What a step would send, by the message in its own box: the text, or '' when it's no send of a message, or which
 * message it is can't be told. Return in the To field, or in a search, sends nothing whatever else is on screen; nor
 * does it in a mail, where it's a new line.
 * @param {object} action
 * @param {object} screen  the one it's done to
 * @param {{app:string, text:string, tried?:boolean}[]} [waiting]  an outbox's list: what a dialog that shows no box is about
 */
export function messageIn(action, screen, waiting = []) {
  const focused = (screen?.elements || []).find((item) => item.focused);
  if (action.action === 'type') {
    const field = action.id === undefined ? focused : elementById(screen, action.id);
    return action.enter && !mailApp(screen?.app?.name) && !(field && notTheMessage(field)) ? [draftIn(action, screen), String(action.text)].filter(Boolean).join(' ') : '';
  }
  const keys = action.action === 'press' ? parseShortcut(action.keys) : null;
  const pressed = action.action === 'click' ? elementById(screen, action.id) : focused?.role === 'button' ? focused : null;
  const names = `${pressed?.label || ''} ${action.under || ''} ${(action.resolved || action.runs || (action.action === 'menu' ? menuPath(action.path) : [])).join(' ')}`;
  const bare = keys?.key === 'enter' && !keys.modifiers.length;
  if (bare && MESSAGE_ROLES.has(focused?.role) && (mailApp(screen?.app?.name) || notTheMessage(focused))) return '';
  if (bare && focused?.role === 'searchfield') return '';
  if (!(keys?.key === 'enter' && (keys.modifiers.length || !pressed)) && !SENDING_NAMES.test(names)) return '';
  if (MESSAGE_ROLES.has(focused?.role) && !notTheMessage(focused) && valueOf(focused).trim()) return valueOf(focused);
  const full = fieldsOf(screen).filter((item) => valueOf(item).trim() && writesMessage(screen, item));
  if (full.length === 1) return valueOf(full[0]);
  // Several, or none to be seen (a sheet over them): the one that was written, or was tried already.
  const mine = waiting.filter((one) => sameText(one.app) === sameText(screen?.app?.name));
  const known = full.length ? mine.filter((one) => full.some((item) => shows(item, one.text))) : mine.filter((one) => one.tried);
  return known.length === 1 ? known[0].text : '';
}

/**
 * Whether a message is still in a box after a step that may have sent it: 'in', 'gone', or '' when that can't be seen
 * (another app in front, a box that can't be read, a read cut short).
 * @param {string} text
 * @param {object} before  the screen the step was done to
 * @param {object|null} after
 * @param {(screen:object, id:number, text:string) => Promise<object|null>} [peek]  host.js's: a field read in full
 */
export async function whereIs(text, before, after, peek) {
  if (!after || (before?.app?.name && sameText(after.app?.name) !== sameText(before.app.name))) return '';
  const fields = fieldsOf(after);
  if (fields.some((item) => shows(item, text))) return 'in';
  // It asks first: "This message has no subject. Send anyway?"
  if (asksToSend(after, before)) return 'in';
  let sure = !after.partial;
  for (const item of fields) {
    if (whole(item)) continue;
    const read = peek ? await Promise.resolve(peek(after, item.id, text)).catch(() => null) : null;
    if (read?.contains) return 'in';
    if (!read) sure = false;
  }
  return sure ? 'gone' : '';
}

/** @param {object[]} [kept]  an earlier go's, list() */
export function createOutbox(kept = []) {
  let items = (Array.isArray(kept) ? kept : []).filter((one) => typeof one?.text === 'string').map((one) => ({ ...one, read: undefined, id: undefined }));
  const here = (one, screen) => sameText(one.app) === sameText(screen?.app?.name);
  /** The ones a box on this screen has, or had: this window's, when there are any, before the same words in another. */
  const held = (screen) => {
    const fields = fieldsOf(screen);
    const window = whoseWindow(screen);
    const mine = items.filter((one) => here(one, screen) && (fields.some((item) => shows(item, one.text)) || (one.window === window && fields.some((item) => !whole(item)))));
    const its = mine.filter((one) => one.window === window);
    return its.length ? its : mine;
  };
  return {
    /** Text typed where messages are written, and left there. Over one that was in the same box, it takes its place. */
    wrote(action, screen) {
      const field = action.id === undefined ? (screen?.elements || []).find((item) => item.focused) : elementById(screen, action.id);
      if (!String(action.text).trim() || !writesMessage(screen, field)) return;
      const window = whoseWindow(screen);
      // Whatever this box had in it is written over, or added to, under whichever name its window went by then.
      items = items.filter((one) => !(here(one, screen) && (shows(field, one.text) || (one.window === window && (sameText(one.text) === sameText(action.text) || (one.read === screen.snapshot && one.id === field.id))))));
      items.push({ app: screen?.app?.name || '', window, text: String(action.text), read: screen.snapshot, id: field.id });
    },
    /** Send was pressed for this one, and it's in its box still: the text, whoever wrote it. */
    stayed(text, screen) {
      const one = held(screen).find((item) => nearlySame(item.text, text));
      const to = whoTo(screen);
      if (one) Object.assign(one, { tried: true }, to ? { to } : {});
      else items.push({ app: screen?.app?.name || '', window: whoseWindow(screen), text: String(text), tried: true, ...(to ? { to } : {}) });
    },
    /**
     * This one has gone, from this screen; with no screen, by another way (Chrome). Only what went: an empty box is read
     * as one with no value, like one that can't be read, and until 2026-12-24 (its review) every message written in a
     * window of that name was forgotten with the first to go.
     */
    left(text, screen = null, action = null) {
      const box = screen ? new Set(held(screen)) : null;
      // Written over by what went, or the name of whom it went to, typed on the way to finding them: no message of its own.
      const over = action?.action === 'type' && !draftIn(action, screen) ? (action.id === undefined ? (screen?.elements || []).find((item) => item.focused) : elementById(screen, action.id)) : null;
      const whom = screen ? sameText(whoseWindow(screen)) : '';
      // "Sam", in the window of "Sam Lee, Lunch next week?": the reply went, and was said not to have (path-check).
      const named = (one) => !!whom && (sameText(one.text) === whom || (!one.tried && one.text.trim().split(/\s+/).length < 3 && ` ${whom} `.includes(` ${sameText(one.text)} `)));
      if (screen) items = items.filter((one) => !(here(one, screen) && ((over && shows(over, one.text)) || named(one))));
      items = items.filter((one) => !(screen ? (box.has(one) && wentWith(text, one.text)) || (one.tried && here(one, screen) && nearlySame(one.text, text)) : nearlySame(one.text, text)));
      // Another written in the same window before it, for the same thing (forOutcome): a name typed in the message's box
      // instead of the search field's, as like as not. It's held to being sent only if it's in its box at the end.
      if (screen) for (const one of items) if (here(one, screen) && (!one.window || one.window === whoseWindow(screen))) one.passed = 'now';
    },
    /** One a press of this control may send without its name saying so: written here, and in a box on this screen. */
    mayGo(action, screen) {
      if (action.action !== 'click') return null;
      const control = elementById(screen, action.id);
      if (action.id !== undefined && !PRESSED.has(control?.role)) return null;
      const name = `${control ? control.label || '' : action.under || ''}`.trim();
      const one = held(screen).at(-1);
      return one && (!name || SENDING_NAMES.test(name) || SENDING_ICONS.test(name)) ? one.text : null;
    },
    /** What each new one was written for, of what was asked for. */
    forOutcome(place) {
      for (const one of items) {
        one.outcome ??= place;
        if (one.passed === 'now') one.passed = one.outcome === place;
      }
    },
    /** The same of those kept from an earlier go, by its words. */
    recount(placeFor) {
      items = items.map(({ outcome, for: was, ...one }) => ({ ...one, ...(was ? { outcome: placeFor({ for: was }) } : {}) }));
    },
    /** One that may have gone, unseen: never said to be unsent, nor sent again without asking. */
    maybe(text, screen) {
      for (const one of held(screen)) if (nearlySame(one.text, text)) one.maybe = true;
    },
    /** Whether Send was pressed for this text before, and it stayed. */
    tried: (text) => items.some((one) => one.tried && nearlySame(one.text, text)),
    waiting: () => [...items],
    /** Those passed over that a box on this screen still has: they wait like the others. */
    async stillHere(screen, peek) {
      for (const one of items) if (one.passed && here(one, screen) && (await whereIs(one.text, screen, screen, peek)) === 'in') one.passed = false;
    },
    list: () => items.map(({ read, id, ...one }) => one)
  };
}

/** Whether a line break in typed text is only that: in a chat it's Return, and may send what's before it. */
export const breaksSend = (action, screen) => action.action === 'type' && !action.enter && /[\r\n]/.test(action.text) && !mailApp(screen?.app?.name);

/**
 * Who a number or an address belongs to, and whom a name means, from Contacts on this Mac (native/jester-messages,
 * which asks macOS as Jester and reads on a worker thread).
 *
 * Messages keeps people as handles: "+15551234567", "sam@example.com". Contacts keeps them as cards with names and
 * numbers written however they were typed ("(555) 123-4567"). They're matched by the last ten figures of a number
 * (with or without a country code) and by an address in lower case.
 *
 * Read once allowed, and again every few minutes: kept in memory only, never written anywhere. Asked "Trisha", every
 * card that fits equally well comes back, so that two Trishas are a question for the user and never a guess.
 */

import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
export const ADDON = path.resolve(here, '../../../native/jester-messages/build/jester-messages.node');
const require = createRequire(import.meta.url);
/** Contacts are read again after this long, or when asked to be. */
export const REFRESH_MS = 10 * 60_000;

/**
 * The native module, or null: not a Mac, or not built (npm run messages; npm run app and the launcher build it).
 * @param {{file?:string, platform?:string, log?:(...parts:any[]) => void}} [options]
 */
export function loadNative({ file = ADDON, platform = process.platform, log = () => undefined } = {}) {
  if (platform !== 'darwin') return null;
  try {
    return require(file);
  } catch (err) {
    log('messages: no Contacts module, so numbers aren’t matched to names:', err.message);
    return null;
  }
}

/** A phone number's figures as compared: the last ten, so "+1 (555) 123-4567" and "5551234567" are one. */
export function phoneKey(value) {
  const digits = String(value ?? '').replace(/\D/g, '');
  return digits.length > 10 ? digits.slice(-10) : digits;
}
export const emailKey = (value) => String(value ?? '').trim().toLowerCase();

/** A handle as compared: "p:5551234567", "e:sam@example.com", or a name-like sender as itself. */
export function handleKey(handle) {
  const raw = String(handle ?? '').trim();
  if (!raw) return '';
  if (raw.includes('@')) return `e:${emailKey(raw)}`;
  const digits = phoneKey(raw);
  return digits.length >= 3 && /^[+\d\s().-]+$/.test(raw) ? `p:${digits}` : `n:${raw.toLowerCase()}`;
}

/** A name as compared: no accents, no "'s", no punctuation, lower case. */
export const plainName = (text) =>
  String(text ?? '')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/['\u2019]s\b/g, '')
    .replace(/[^a-z0-9 ]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

/** A card's name as it's said: given and family names, else the nickname, else the organization. */
export function nameOf(contact) {
  const full = [contact?.given, contact?.family].map((part) => String(part ?? '').trim()).filter(Boolean).join(' ');
  return full || String(contact?.nick || '').trim() || String(contact?.org || '').trim() || 'Someone in Contacts';
}

/** A number as it's said to the user without reading it all out: "mobile ending 4567". */
export function handleLabel(handle) {
  const label = String(handle?.label || '').trim().toLowerCase();
  if (handle?.kind === 'email') return `${label ? `${label} ` : ''}${handle.value}`.trim();
  const digits = String(handle?.value ?? '').replace(/\D/g, '');
  return `${label || 'number'} ending ${digits.slice(-4)}`;
}

/** Words for family and the labels Contacts gives them on the user's own card (its related names). */
const RELATIONS = {
  mother: ['mother', 'mom', 'mum', 'mommy', 'mama', 'ma'],
  father: ['father', 'dad', 'daddy', 'papa', 'pa', 'pops'],
  parent: ['parent'],
  brother: ['brother', 'bro'],
  sister: ['sister', 'sis'],
  sibling: ['sibling'],
  spouse: ['spouse', 'wife', 'husband'],
  partner: ['partner', 'girlfriend', 'boyfriend', 'fiance', 'fiancee'],
  child: ['child', 'son', 'daughter', 'kid'],
  grandmother: ['grandmother', 'grandma', 'granny', 'nana', 'grandmom'],
  grandfather: ['grandfather', 'grandpa', 'granddad', 'grandad'],
  aunt: ['aunt', 'auntie'],
  uncle: ['uncle'],
  cousin: ['cousin'],
  friend: ['friend', 'best friend'],
  manager: ['manager', 'boss'],
  assistant: ['assistant']
};
/** The relation a word means ("mom" → mother), or ''. */
export function relationOf(words) {
  const said = plainName(words).replace(/^(?:my|our|the) /, '');
  for (const [relation, names] of Object.entries(RELATIONS)) if (names.includes(said)) return relation;
  return '';
}

/** Words that are never anyone's name, nor the start of one: "him" isn't Himanshu, "the" isn't Theresa. */
const NOT_A_NAME = new Set(['him', 'her', 'them', 'they', 'he', 'she', 'it', 'the', 'a', 'an', 'my', 'our', 'me', 'us', 'you', 'we', 'i', 'someone', 'somebody', 'everyone', 'everybody', 'all', 'and']);
/**
 * How well a card fits a name: 100 the whole name, 95 its nickname, 80 the first name, 60 the last, 40 a start of
 * each word of the person's name. Below 80 it's a likeness, not the name: whoever sends to it asks first
 * (messages/index.js). A company's words are matched whole only: "Dan" isn't Sarah Lee for her "Dance Studio".
 */
export function scoreOf(contact, query) {
  const said = plainName(query);
  if (!said || NOT_A_NAME.has(said)) return 0;
  const given = plainName(contact.given);
  const family = plainName(contact.family);
  const nick = plainName(contact.nick);
  const org = plainName(contact.org);
  const full = [given, family].filter(Boolean).join(' ');
  if (full && said === full) return 100;
  if (nick && said === nick) return 95;
  if (!full && org && said === org) return 90;
  if (given && said === given) return 80;
  if (family && said === family) return 60;
  if (org && said === org) return 55;
  const words = said.split(' ');
  const theirs = [given, family, nick].join(' ').split(' ').filter(Boolean);
  if (words.join('').length >= 3 && !words.some((word) => NOT_A_NAME.has(word)) && words.every((word) => theirs.some((their) => their.startsWith(word)))) return 40;
  return 0;
}

/**
 * @param {object} deps
 * @param {{contactsStatus:() => string, contactsAsk:() => string, contacts:() => Promise<{list:object[], relations:object[]}>}|null} deps.native
 * @param {() => number} [deps.now]
 * @param {(...parts:any[]) => void} [deps.log]  told how many were read, never who
 */
export function createContacts({ native, now = Date.now, refreshMs = REFRESH_MS, log = () => undefined } = {}) {
  /** {list, byHandle: Map(handleKey → contact), relations, at} */
  let book = null;
  let reading = null;

  function index(read) {
    const list = (Array.isArray(read?.list) ? read.list : []).map((card) => ({
      id: String(card.id || ''),
      given: String(card.given || ''),
      family: String(card.family || ''),
      nick: String(card.nick || ''),
      org: String(card.org || ''),
      handles: [
        ...(Array.isArray(card.phones) ? card.phones : []).map((phone) => ({ kind: 'phone', value: String(phone.value || ''), label: String(phone.label || '') })),
        ...(Array.isArray(card.emails) ? card.emails : []).map((email) => ({ kind: 'email', value: String(email.value || ''), label: String(email.label || '') }))
      ].filter((handle) => handle.value)
    }));
    const byHandle = new Map();
    for (const contact of list) {
      contact.name = nameOf(contact);
      for (const handle of contact.handles) {
        const key = handleKey(handle.value);
        // Two cards with one number: the first keeps it (as Messages shows one name for it).
        if (key && !byHandle.has(key)) byHandle.set(key, contact);
      }
    }
    const relations = (Array.isArray(read?.relations) ? read.relations : []).map((one) => ({ label: plainName(one.label), name: String(one.name || '') })).filter((one) => one.name);
    return { list, byHandle, relations, at: now() };
  }

  const api = {
    /** 'allowed', 'not-determined', 'denied', 'restricted', or 'unavailable' (no module: not a Mac, or not built). */
    status() {
      if (!native) return 'unavailable';
      try {
        return String(native.contactsStatus());
      } catch {
        return 'unavailable';
      }
    },
    /** macOS's question, if it's never been answered: the status as it stands after asking. */
    ask() {
      if (!native) return 'unavailable';
      try {
        return String(native.contactsAsk());
      } catch {
        return api.status();
      }
    },
    /** Read (again, if `force` or it's been a while): only while Contacts is allowed. Never throws. */
    async load({ force = false } = {}) {
      if (api.status() !== 'allowed') {
        book = null;
        return null;
      }
      if (book && !force && now() - book.at < refreshMs) return book;
      reading ||= Promise.resolve()
        .then(() => native.contacts())
        .then((read) => {
          book = index(read);
          log(`messages: ${book.list.length} contacts read`);
          return book;
        })
        .catch((err) => {
          log('messages: Contacts couldn’t be read:', err.message);
          return book;
        })
        .finally(() => {
          reading = null;
        });
      return reading;
    },
    get ready() {
      return !!book;
    },
    /** How many cards were read. */
    get count() {
      return book?.list.length || 0;
    },
    /** The card a handle belongs to, from what was read last: null when nobody saved it (or Contacts isn't read). */
    card(handle) {
      return book?.byHandle.get(handleKey(handle)) || null;
    },
    /** The name a handle is saved under, or null. */
    nameFor(handle) {
      return api.card(handle)?.name || null;
    },
    /**
     * Every card that fits a name equally well, best first: [{id, name, handles:[{kind, value, label}]}]. "Mom"
     * also finds whoever the user's own card names as their mother. Empty when none does, or Contacts isn't read.
     */
    async find(words) {
      await api.load();
      if (!book) return [];
      // "my mom" is whoever "mom" is.
      const said = plainName(words).replace(/^(?:my|our|the) /, '');
      if (!said) return [];
      const scored = book.list.map((contact) => ({ contact, score: scoreOf(contact, said) })).filter((one) => one.score > 0);
      // "Mom": whoever the user's card says, as well as anyone saved as "Mom".
      const relation = relationOf(said);
      if (relation) {
        for (const named of book.relations.filter((one) => one.label === relation || (RELATIONS[relation] || []).includes(one.label))) {
          for (const contact of book.list) if (scoreOf(contact, named.name) >= 95 && !scored.some((one) => one.contact === contact)) scored.push({ contact, score: 100 });
        }
      }
      if (!scored.length) return [];
      const best = Math.max(...scored.map((one) => one.score));
      // `score`: how sure (scoreOf); under 80, a likeness to be asked about before anything is sent to it.
      return scored.filter((one) => one.score === best).map(({ contact, score }) => ({ id: contact.id, name: contact.name, score, handles: contact.handles.map((handle) => ({ ...handle })) }));
    },
    /** What's kept, let go: Messages turned off. */
    clear() {
      book = null;
    }
  };
  return api;
}

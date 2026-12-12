/**
 * The Messages app's own record of every text on this Mac (~/Library/Messages/chat.db), read and never written.
 *
 * Messages keeps iMessages, texts forwarded from the user's iPhone (SMS, RCS) and group chats in one SQLite
 * database. Reading it needs Full Disk Access for Jester (macOS refuses the file with EPERM until then); nothing here
 * asks for that, or for anything else: the folder is opened read-only, as SQLite's own read-only connection, and
 * only ever SELECTed from. No SIP change, no server and no helper process: Node's own SQLite (node:sqlite, in
 * Electron's Node) reads it in Jester's process.
 *
 * What a message says is in one of two places. Older macOS put it in `text`; macOS 13 on often leaves `text` empty
 * and keeps the words only in `attributedBody`, an NSAttributedString archived as a "typedstream" (bodyText).
 *
 * Times are Apple's: since 2001-01-01, in seconds before macOS 10.13 and in nanoseconds since. A nanosecond count
 * is too big for a JavaScript number (node:sqlite refuses one past 2^53), so SQL turns it into milliseconds first.
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/** Apple's epoch (2001-01-01T00:00:00Z) in Unix milliseconds. */
export const APPLE_EPOCH_MS = 978_307_200_000;
/** Where Messages keeps it, for the user Jester runs as. */
export const CHAT_DB = path.join(os.homedir(), 'Library/Messages/chat.db');
/** Group chats are style 43; one-to-one, 45. */
export const GROUP_STYLE = 43;
/** How many recent messages a search reads through: words kept only in attributedBody can't be found by SQL. */
const SEARCH_SPAN = 4000;
const MOST_ROWS = 500;

/** Milliseconds since 2001, in SQL: nanoseconds (macOS 10.13 on) or seconds (before), whichever the number is. */
const MS_2001 = (column) => `CASE WHEN ${column} > 100000000000 THEN ${column} / 1000000 ELSE ${column} * 1000 END`;

/** A typedstream integer: one byte, or 0x81 then two bytes, or 0x82 then four, little-endian. */
function streamInt(bytes, at) {
  const first = bytes[at];
  if (first === undefined) return null;
  if (first === 0x81) return at + 3 <= bytes.length ? { value: bytes[at + 1] | (bytes[at + 2] << 8), next: at + 3 } : null;
  if (first === 0x82) return at + 5 <= bytes.length ? { value: (bytes[at + 1] | (bytes[at + 2] << 8) | (bytes[at + 3] << 16) | (bytes[at + 4] << 24)) >>> 0, next: at + 5 } : null;
  if (first >= 0x80) return null;
  return { value: first, next: at + 1 };
}

const indexOfBytes = (bytes, needle, from = 0) => Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).indexOf(needle, from);

/**
 * The words of a message kept as an archived NSAttributedString (message.attributedBody), or '' when there are none
 * to be read. The archive's first object is the string itself: its class name (NSString or NSMutableString), then a
 * C string as typedstream writes one, '+' and a length, then that many bytes of UTF-8.
 * @param {Uint8Array|Buffer|null|undefined} blob
 */
export function bodyText(blob) {
  if (!blob || !blob.length) return '';
  const bytes = blob instanceof Uint8Array ? blob : new Uint8Array(blob);
  const starts = ['NSString', 'NSMutableString'].map((name) => indexOfBytes(bytes, Buffer.from(name, 'latin1'))).filter((at) => at >= 0);
  if (!starts.length) return '';
  const after = Math.min(...starts);
  const name = bytes[after + 2] === 0x4d /* 'M' of NSMutableString */ ? 'NSMutableString' : 'NSString';
  const from = after + name.length;
  // '+' is the type of what follows: "\x84\x01+" just after the class name, in every archive seen.
  let plus = indexOfBytes(bytes, Buffer.from([0x84, 0x01, 0x2b]), from);
  plus = plus >= 0 && plus - from <= 16 ? plus + 2 : bytes.indexOf(0x2b, from);
  if (plus < 0 || plus - from > 24) return '';
  const length = streamInt(bytes, plus + 1);
  if (!length || length.value <= 0 || length.next + length.value > bytes.length) return '';
  return Buffer.from(bytes.buffer, bytes.byteOffset + length.next, length.value).toString('utf8');
}

/** What a message says, as text: `text`, else its attributedBody's words. Attachments' placeholders taken out. */
export function messageWords(text, body) {
  const plain = typeof text === 'string' && text.trim() ? text : bodyText(body);
  return String(plain || '')
    .replace(/[\uFFFC\uFFFD]/g, '')
    .replace(/[\u200B\u200C\u2060\uFEFF]/g, '')
    // The joiner that builds one emoji out of several (a family, a profession, a flag) stays; a stray one goes.
    .replace(/(?<!\p{Extended_Pictographic}\uFE0F?)\u200D|\u200D(?!\p{Extended_Pictographic})/gu, '')
    .trim();
}

/** Unix milliseconds from what the SQL below gives (milliseconds since 2001); 0 for none. */
export const unixMs = (ms2001) => (Number.isFinite(Number(ms2001)) && Number(ms2001) > 0 ? Number(ms2001) + APPLE_EPOCH_MS : 0);

/** Why the file can't be read, in a word: 'missing' (no Messages history here), 'no-access' (Full Disk Access), or ''. */
export function accessOf(file = CHAT_DB, { fsImpl = fs } = {}) {
  try {
    const fd = fsImpl.openSync(file, 'r');
    fsImpl.closeSync(fd);
    return '';
  } catch (err) {
    if (err?.code === 'ENOENT') return 'missing';
    if (err?.code === 'EPERM' || err?.code === 'EACCES') return 'no-access';
    return 'unreadable';
  }
}

/**
 * @param {object} [options]
 * @param {string} [options.file]
 * @param {(file:string, options:object) => {prepare:(sql:string) => {all:Function, get:Function}, close:Function}} [options.open]
 *   node:sqlite's DatabaseSync, unless a test gives another
 */
export function createChatDb({ file = CHAT_DB, open = null } = {}) {
  let db = null;
  let columns = null;
  const prepared = new Map();

  async function opener() {
    if (open) return open;
    const { DatabaseSync } = await import('node:sqlite');
    return (where, options) => new DatabaseSync(where, options);
  }

  function statement(sql) {
    let made = prepared.get(sql);
    if (!made) {
      made = db.prepare(sql);
      prepared.set(sql, made);
    }
    return made;
  }

  /** The message table's columns: older macOS lacks some (date_retracted, date_edited), read only where they're there. */
  function messageColumns() {
    if (!columns) columns = new Set(db.prepare('PRAGMA table_info(message)').all().map((row) => String(row.name)));
    return columns;
  }
  const optional = (name, as, fallback = '0') => (messageColumns().has(name) ? `m.${name} AS ${as}` : `${fallback} AS ${as}`);

  const FIELDS = () => [
    'm.ROWID AS rowid', 'm.guid AS guid', 'm.text AS text', 'm.attributedBody AS body', `${MS_2001('m.date')} AS at`,
    'm.is_from_me AS fromMe', 'm.service AS service', 'm.item_type AS itemType', 'm.associated_message_type AS reaction',
    'm.cache_has_attachments AS attachments', 'm.is_read AS isRead', optional('error', 'error'), optional('is_sent', 'sent'), optional('is_delivered', 'delivered'),
    // date_retracted is a date in nanoseconds (an unsent text), too big for a number: only whether there is one.
    messageColumns().has('date_retracted') ? '(COALESCE(m.date_retracted, 0) <> 0) AS retracted' : '0 AS retracted', optional('balloon_bundle_id', 'balloon', 'NULL'), optional('is_audio_message', 'audio'),
    'h.id AS handle', 'c.ROWID AS chatId', 'c.guid AS chatGuid', 'c.style AS style', 'c.display_name AS chatName', 'c.chat_identifier AS chatIdentifier'
  ].join(', ');
  const FROM = 'FROM message m LEFT JOIN handle h ON h.ROWID = m.handle_id LEFT JOIN chat_message_join cmj ON cmj.message_id = m.ROWID LEFT JOIN chat c ON c.ROWID = cmj.chat_id';

  /** A row as the rest of Jester takes a message. */
  function messageOf(row) {
    return {
      rowid: Number(row.rowid),
      guid: String(row.guid || ''),
      text: messageWords(row.text, row.body),
      at: unixMs(row.at),
      fromMe: Number(row.fromMe) === 1,
      service: String(row.service || ''),
      itemType: Number(row.itemType) || 0,
      reaction: Number(row.reaction) || 0,
      attachments: Number(row.attachments) === 1,
      audio: Number(row.audio) === 1,
      read: Number(row.isRead) === 1,
      error: Number(row.error) || 0,
      sent: Number(row.sent) === 1,
      delivered: Number(row.delivered) === 1,
      retracted: Number(row.retracted) > 0,
      balloon: row.balloon ? String(row.balloon) : '',
      handle: row.handle ? String(row.handle) : '',
      chat: row.chatGuid ? { id: Number(row.chatId), guid: String(row.chatGuid), group: Number(row.style) === GROUP_STYLE, name: String(row.chatName || ''), identifier: String(row.chatIdentifier || '') } : null
    };
  }

  const api = {
    file,
    /** Opens it read-only. Throws with `code` 'no-access' (Full Disk Access) or 'missing' when it can't be. */
    async open() {
      if (db) return api;
      const problem = accessOf(file);
      if (problem) throw Object.assign(new Error(problem === 'no-access' ? 'Jester needs Full Disk Access to read Messages.' : problem === 'missing' ? 'There’s no Messages history on this Mac.' : 'Messages’ history couldn’t be read.'), { code: problem });
      const make = await opener();
      db = make(file, { readOnly: true });
      // Messages writes while it's read: a lock held a moment is waited for rather than failed.
      try {
        db.prepare('PRAGMA busy_timeout = 2000').get();
      } catch {
        /* read-only connections take it or not; reads simply retry later */
      }
      return api;
    },
    get isOpen() {
      return !!db;
    },
    close() {
      prepared.clear();
      columns = null;
      try {
        db?.close();
      } catch {
        /* already closed */
      }
      db = null;
    },
    /** The newest message's row number: the place new ones are looked for after. */
    latest() {
      return Number(statement('SELECT MAX(ROWID) AS last FROM message').get()?.last) || 0;
    },
    /** Messages after row `after`, oldest first. */
    since(after, limit = 50) {
      return statement(`SELECT ${FIELDS()} ${FROM} WHERE m.ROWID > ? ORDER BY m.ROWID ASC LIMIT ?`).all(Number(after) || 0, Math.min(MOST_ROWS, limit)).map(messageOf);
    },
    /** One message by its guid, or null. */
    byGuid(guid) {
      const row = statement(`SELECT ${FIELDS()} ${FROM} WHERE m.guid = ? LIMIT 1`).get(String(guid));
      return row ? messageOf(row) : null;
    },
    /** The newest messages, newest first: of every conversation, or of one (`chat`, its ROWID). */
    recent({ chat = null, limit = 20, before = 0 } = {}) {
      const capped = Math.min(MOST_ROWS, Math.max(1, limit));
      if (chat !== null && chat !== undefined) return statement(`SELECT ${FIELDS()} ${FROM} WHERE cmj.chat_id = ? AND (? = 0 OR m.ROWID < ?) ORDER BY m.date DESC LIMIT ?`).all(Number(chat), Number(before) || 0, Number(before) || 0, capped).map(messageOf);
      return statement(`SELECT ${FIELDS()} ${FROM} ORDER BY m.date DESC LIMIT ?`).all(capped).map(messageOf);
    },
    /** Messages since a time (Unix ms), oldest first: "who texted me while I was away". The newest `limit` of them. */
    after(ms, limit = 100) {
      const since2001 = Math.max(0, Number(ms) - APPLE_EPOCH_MS);
      return statement(`SELECT ${FIELDS()} ${FROM} WHERE ${MS_2001('m.date')} >= ? ORDER BY m.date DESC LIMIT ?`).all(since2001, Math.min(MOST_ROWS, limit)).map(messageOf).reverse();
    },
    /** Messages whose words hold every word of `query`, newest first, from the most recent SEARCH_SPAN. */
    search(query, { limit = 20, chat = null } = {}) {
      const words = String(query ?? '').toLowerCase().split(/\s+/).filter(Boolean).slice(0, 8);
      if (!words.length) return [];
      const rows = chat !== null && chat !== undefined
        ? statement(`SELECT ${FIELDS()} ${FROM} WHERE cmj.chat_id = ? ORDER BY m.date DESC LIMIT ?`).all(Number(chat), SEARCH_SPAN)
        : statement(`SELECT ${FIELDS()} ${FROM} ORDER BY m.date DESC LIMIT ?`).all(SEARCH_SPAN);
      const found = [];
      for (const row of rows) {
        const message = messageOf(row);
        const said = message.text.toLowerCase();
        if (words.every((word) => said.includes(word))) found.push(message);
        if (found.length >= limit) break;
      }
      return found;
    },
    /** The conversations, most recently active first: each with who's in it and when it last had a message. */
    chats(limit = 20) {
      const rows = statement(`SELECT c.ROWID AS id, c.guid AS guid, c.style AS style, c.display_name AS name, c.chat_identifier AS identifier, c.service_name AS service, MAX(${MS_2001('m.date')}) AS last
        FROM chat c JOIN chat_message_join cmj ON cmj.chat_id = c.ROWID JOIN message m ON m.ROWID = cmj.message_id GROUP BY c.ROWID ORDER BY last DESC LIMIT ?`).all(Math.min(MOST_ROWS, limit));
      return rows.map((row) => ({ id: Number(row.id), guid: String(row.guid), group: Number(row.style) === GROUP_STYLE, name: String(row.name || ''), identifier: String(row.identifier || ''), service: String(row.service || ''), last: unixMs(row.last), handles: api.members(row.id) }));
    },
    /** Every handle Messages knows (a number or an address, as Messages keeps it): matched to Contacts' by key. */
    handles() {
      return statement('SELECT DISTINCT id FROM handle').all().map((row) => String(row.id));
    },
    /** The handles (numbers and addresses) of a conversation's other people. */
    members(chat) {
      return statement('SELECT h.id AS handle FROM chat_handle_join chj JOIN handle h ON h.ROWID = chj.handle_id WHERE chj.chat_id = ? ORDER BY h.ROWID').all(Number(chat)).map((row) => String(row.handle));
    },
    /** The one-to-one conversations with a handle, most recently active first: where a text to them goes. */
    chatsWith(handle) {
      const rows = statement(`SELECT c.ROWID AS id, c.guid AS guid, c.service_name AS service, MAX(${MS_2001('m.date')}) AS last FROM chat c
        JOIN chat_handle_join chj ON chj.chat_id = c.ROWID JOIN handle h ON h.ROWID = chj.handle_id
        LEFT JOIN chat_message_join cmj ON cmj.chat_id = c.ROWID LEFT JOIN message m ON m.ROWID = cmj.message_id
        WHERE h.id = ? AND c.style != ${GROUP_STYLE} GROUP BY c.ROWID ORDER BY last DESC`).all(String(handle));
      return rows.map((row) => ({ id: Number(row.id), guid: String(row.guid), service: String(row.service || ''), last: unixMs(row.last) }));
    },
    /** A conversation by its ROWID, or null. */
    chat(id) {
      const row = statement('SELECT ROWID AS id, guid, style, display_name AS name, chat_identifier AS identifier, service_name AS service FROM chat WHERE ROWID = ?').get(Number(id));
      return row ? { id: Number(row.id), guid: String(row.guid), group: Number(row.style) === GROUP_STYLE, name: String(row.name || ''), identifier: String(row.identifier || ''), service: String(row.service || ''), handles: api.members(row.id) } : null;
    },
    /** Outgoing messages since a time with these words: whether something sent was taken by Messages. */
    sentSince(ms, words) {
      const since2001 = Math.max(0, Number(ms) - APPLE_EPOCH_MS);
      return statement(`SELECT ${FIELDS()} ${FROM} WHERE m.is_from_me = 1 AND ${MS_2001('m.date')} >= ? ORDER BY m.ROWID DESC LIMIT 20`).all(since2001)
        // Compared as each is read back (messageWords): until 2026-12-11 the words sent were compared raw, so a text
        // with a joined emoji in it was never found, and one Messages failed to send was reported as sent.
        .map(messageOf).filter((message) => !words || message.text === words || message.text.replace(/\s+/g, ' ').trim() === messageWords(String(words), null).replace(/\s+/g, ' ').trim());
    }
  };
  return api;
}

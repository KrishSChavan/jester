/**
 * Messages (desktop/src/main/messages) on a made-up chat.db shaped like Messages' own, with fake Contacts, a fake send
 * (nothing reaches osascript) and a fake user. Written by the texting reviewer on 2026-12-11.
 *   const w = messagesDb(); const { messages, said, c } = await service(w, { cards }); … w.close();
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
const SRC = new URL('../../desktop/src/main/messages', import.meta.url).href;
export const { APPLE_EPOCH_MS, createChatDb } = await import(`${SRC}/chat-db.js`);
export const { createCodes } = await import(`${SRC}/codes.js`);
export const { createContacts } = await import(`${SRC}/contacts.js`);
export const { createSender } = await import(`${SRC}/send.js`);
export const { createMessages } = await import(`${SRC}/index.js`);

const SCHEMA = `
CREATE TABLE handle (ROWID INTEGER PRIMARY KEY AUTOINCREMENT UNIQUE, id TEXT NOT NULL, country TEXT, service TEXT NOT NULL, uncanonicalized_id TEXT, person_centric_id TEXT, UNIQUE (id, service));
CREATE TABLE chat (ROWID INTEGER PRIMARY KEY AUTOINCREMENT, guid TEXT UNIQUE NOT NULL, style INTEGER, state INTEGER, account_id TEXT, chat_identifier TEXT, service_name TEXT, room_name TEXT, display_name TEXT, group_id TEXT, is_archived INTEGER DEFAULT 0);
CREATE TABLE message (ROWID INTEGER PRIMARY KEY AUTOINCREMENT, guid TEXT UNIQUE NOT NULL, text TEXT, handle_id INTEGER DEFAULT 0, attributedBody BLOB, service TEXT, error INTEGER DEFAULT 0, date INTEGER, date_read INTEGER, date_delivered INTEGER, is_delivered INTEGER DEFAULT 0, is_from_me INTEGER DEFAULT 0, is_read INTEGER DEFAULT 0, is_sent INTEGER DEFAULT 0, cache_has_attachments INTEGER DEFAULT 0, is_audio_message INTEGER DEFAULT 0, item_type INTEGER DEFAULT 0, other_handle INTEGER DEFAULT 0, group_title TEXT, associated_message_guid TEXT, associated_message_type INTEGER DEFAULT 0, balloon_bundle_id TEXT, date_retracted INTEGER DEFAULT 0, date_edited INTEGER DEFAULT 0, thread_originator_guid TEXT);
CREATE TABLE chat_message_join (chat_id INTEGER REFERENCES chat (ROWID) ON DELETE CASCADE, message_id INTEGER REFERENCES message (ROWID) ON DELETE CASCADE, message_date INTEGER DEFAULT 0, PRIMARY KEY (chat_id, message_id));
CREATE TABLE chat_handle_join (chat_id INTEGER REFERENCES chat (ROWID) ON DELETE CASCADE, handle_id INTEGER REFERENCES handle (ROWID) ON DELETE CASCADE, UNIQUE(chat_id, handle_id));
`;
const appleNs = (ms) => BigInt(Math.round(ms - APPLE_EPOCH_MS)) * 1_000_000n;

export function messagesDb() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jester-messages-'));
  const file = path.join(dir, 'chat.db');
  const writer = new DatabaseSync(file);
  writer.exec('PRAGMA journal_mode = WAL;');
  writer.exec(SCHEMA);
  let guid = 0;
  const handles = new Map();
  const chats = new Map();
  const w = {
    dir, file, writer,
    handle(id, service = 'iMessage') {
      const k = `${id}|${service}`;
      if (!handles.has(k)) {
        writer.prepare('INSERT INTO handle (id, service) VALUES (?, ?)').run(id, service);
        handles.set(k, Number(writer.prepare('SELECT last_insert_rowid() AS id').get().id));
      }
      return handles.get(k);
    },
    chat(key, { group = false, name = '', members = [], service = 'iMessage', guid: given = '' } = {}) {
      if (!chats.has(key)) {
        const chatGuid = given || (group ? `${service};+;chat${key}` : `any;-;${key}`);
        writer.prepare('INSERT INTO chat (guid, style, chat_identifier, service_name, display_name) VALUES (?, ?, ?, ?, ?)').run(chatGuid, group ? 43 : 45, group ? `chat${key}` : key, service, name);
        const id = Number(writer.prepare('SELECT last_insert_rowid() AS id').get().id);
        for (const member of members.length ? members : [key]) writer.prepare('INSERT INTO chat_handle_join (chat_id, handle_id) VALUES (?, ?)').run(id, w.handle(member, service));
        chats.set(key, { id, guid: chatGuid });
      }
      return chats.get(key);
    },
    add({ chat, from = '', me = false, text = null, body = null, at = Date.now(), reaction = 0, itemType = 0, attachments = 0, read = 0, retracted = 0, service = 'iMessage', sent = 0, delivered = 0, error = 0 }) {
      const id = `m-${++guid}`;
      writer.prepare(`INSERT INTO message (guid, text, handle_id, attributedBody, service, date, is_from_me, is_read, associated_message_type, item_type, cache_has_attachments, date_retracted, is_sent, is_delivered, error)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(id, text, from ? w.handle(from, service) : 0, body, service, appleNs(at), me ? 1 : 0, read, reaction, itemType, attachments, retracted ? appleNs(at + 1000) : 0, sent, delivered, error);
      const rowid = Number(writer.prepare('SELECT last_insert_rowid() AS id').get().id);
      if (chat) writer.prepare('INSERT INTO chat_message_join (chat_id, message_id, message_date) VALUES (?, ?, ?)').run(chat.id, rowid, appleNs(at));
      return { guid: id, rowid };
    },
    close() {
      writer.close();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  };
  return w;
}

export function clock(start = Date.now()) {
  const c = { time: start, timers: [] };
  c.now = () => c.time;
  c.setTimer = (fn, ms) => { const timer = { fn, at: c.time + ms, done: false }; c.timers.push(timer); return timer; };
  c.clearTimer = (timer) => timer && (timer.done = true);
  c.advance = async (ms) => {
    const until = c.time + ms;
    for (;;) {
      const next = c.timers.filter((t) => !t.done && t.at <= until).sort((a, b) => a.at - b.at)[0];
      if (!next) break;
      c.time = next.at; next.done = true; await next.fn(); await new Promise((r) => setImmediate(r));
    }
    c.time = until;
  };
  return c;
}

export const fakeNative = (status = 'allowed', cards = [], relations = []) => ({
  contactsStatus: () => status,
  contactsAsk: () => status,
  async contacts() { return { list: cards.map((card) => ({ phones: [], emails: [], ...card })), relations }; }
});

export async function service(w, { settings: given = {}, where = 'here', busy = false, cards = [], relations = [], contactsStatus = 'allowed', answer = () => true, choose = (_q, options) => options[0], run = null } = {}) {
  const c = clock(Date.now());
  const store = {};
  const said = { told: [], codes: [], confirms: [], questions: [], sent: [], logs: [] };
  const contacts = createContacts({ native: fakeNative(contactsStatus, cards, relations) });
  const codes = createCodes({ now: c.now, setTimer: c.setTimer, clearTimer: c.clearTimer });
  const db = createChatDb({ file: w.file });
  const sender = createSender({ db, run: run || (async (_script, args) => (said.sent.push(args), { ok: true, stdout: 'sent', stderr: '' })), now: c.now, wait: async () => undefined });
  const settings = { messagesEnabled: true, ...given };
  const messages = createMessages({
    settings: () => settings,
    storage: { get: async (key) => ({ [key]: store[key] }), set: async (items) => Object.assign(store, items) },
    db, contacts, sender, codes,
    focus: { on: () => null },
    tell: (item) => (said.told.push(item), Promise.resolve(true)),
    tellCode: (line, shown) => (said.codes.push({ line, shown }), Promise.resolve(true)),
    busy: () => busy,
    where: typeof where === 'function' ? where : () => where,
    confirm: async (label) => (said.confirms.push(label), answer(label)),
    inquire: async ({ question, options }) => (said.questions.push({ question, options }), choose(question, options)),
    dir: w.dir,
    watchImpl: () => ({ close() {}, on() {} }),
    now: c.now, setTimer: c.setTimer, clearTimer: c.clearTimer,
    log: (...parts) => said.logs.push(parts.join(' '))
  });
  return { messages, said, store, c, codes, settings, db };
}

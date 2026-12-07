/**
 * The chats, kept on his server and on each Mac linked to it (the user, 2026-12-06, choosing "Readable offline on
 * Mac"): the Mac keeps a copy of every chat, to read in Chats while his server can't be reached; a chat the Mac kept
 * on its own (with the cloud off, or with the server away) goes up to the server when it's back; and a chat deleted
 * anywhere is deleted everywhere (chat-archive.js remembers what's gone, so no copy brings it back).
 *
 * Over the cloud link (cloud-link.js on the Mac, remote-hands' clients on the server):
 * - Mac → server, as it links: {t:'chats-have', have:{id: version}, gone:[ids]}
 * - server → Mac: {t:'chats', chats:[whole chats], gone:[ids], want:[ids]}: what the Mac lacks or has older, what's
 *   been deleted, and which of the Mac's the server lacks
 * - Mac → server: {t:'chats-up', chats:[whole chats]}: those it asked for
 * - server → each Mac that's said what it has, as chats change there: {t:'chats', chats, gone}
 * The Mac sends nothing else: what changes there while it's linked is the server's (its window is his website).
 */

import { newerVersion } from './chat-archive.js';

/** Whole chats go a frame at a time, each at most this big as JSON: the server takes up to 8 MB a frame. */
export const FRAME_BYTES = 1024 * 1024;
const ID = /^[A-Za-z0-9_.:-]{1,80}$/;
const ids = (value) => (Array.isArray(value) ? value.filter((id) => typeof id === 'string' && ID.test(id)).slice(0, 200_000) : []);

/** Chats in frames no bigger than `most` bytes as JSON (a chat bigger than that alone goes alone). */
export function inFrames(chats, most = FRAME_BYTES) {
  const frames = [];
  let frame = [];
  let size = 0;
  for (const chat of chats) {
    const bytes = Buffer.byteLength(JSON.stringify(chat));
    if (frame.length && size + bytes > most) {
      frames.push(frame);
      frame = [];
      size = 0;
    }
    frame.push(chat);
    size += bytes;
  }
  if (frame.length) frames.push(frame);
  return frames;
}

/**
 * What a Mac's copy needs, from what it said it has: the chats it lacks or has older, its chats deleted here, and
 * those it has that aren't here (and weren't deleted here), to be sent up. Pure: for the server and for tests.
 * @param {{have:Record<string,string>, gone:string[]}} mine  the server's (chat-archive.js digest)
 * @param {{have?:Record<string,string>, gone?:string[]}} theirs  the Mac's
 */
export function planFor(mine, theirs) {
  const theirHave = theirs?.have && typeof theirs.have === 'object' ? theirs.have : {};
  const deletedHere = new Set(mine.gone);
  const send = Object.keys(mine.have).filter((id) => !(id in theirHave) || newerVersion(mine.have[id], theirHave[id]));
  const gone = Object.keys(theirHave).filter((id) => ID.test(id) && deletedHere.has(id));
  const want = Object.keys(theirHave).filter((id) => ID.test(id) && !deletedHere.has(id) && (!(id in mine.have) || newerVersion(theirHave[id], mine.have[id])));
  return { send, gone, want };
}

/**
 * The server's side.
 * @param {object} deps
 * @param {ReturnType<import('./chat-archive.js').createChatArchive>} deps.archive
 * @param {() => object[]} deps.macs  the Macs linked now (remote-hands.js clients), each with send(frame)
 * @param {() => void} [deps.onChats]  what's kept changed from a Mac: the Chats screens list them again
 */
export function createServerChatSync({ archive, macs, onChats = () => undefined, log = () => undefined }) {
  /** The Macs that have said what they have: they keep a copy, and are sent what changes. */
  const copying = new WeakSet();

  function sendChats(client, chats, more = {}) {
    const frames = inFrames(chats);
    if (!frames.length) frames.push([]);
    frames.forEach((batch, index) => client.send({ t: 'chats', chats: batch, ...(index === 0 ? more : {}) }));
  }

  return {
    /** A Mac linked and said what it has: what it deleted goes here too; then it's sent what it needs. */
    have(client, frame) {
      const theirGone = ids(frame?.gone);
      const deleted = theirGone.length ? archive.forgetIds(theirGone) : [];
      if (deleted.length) {
        log('chats: deleted on the Mac, so here too:', deleted.length);
        onChats();
      }
      const theirs = { have: Object.fromEntries(Object.entries(frame?.have && typeof frame.have === 'object' ? frame.have : {}).filter(([id, version]) => ID.test(id) && typeof version === 'string').slice(0, 200_000)), gone: theirGone };
      const plan = planFor(archive.digest(), theirs);
      copying.add(client);
      sendChats(client, archive.full(plan.send), { gone: plan.gone, want: plan.want });
      log('chats: the Mac’s copy:', plan.send.length, 'sent,', plan.gone.length, 'deleted there,', plan.want.length, 'asked for');
    },
    /** Chats the Mac kept on its own, sent up as asked: kept here, and so on every other copy. */
    up(client, frame) {
      if (!copying.has(client)) return;
      const kept = archive.merge(Array.isArray(frame?.chats) ? frame.chats.slice(0, 5000) : []);
      if (!kept.length) return;
      log('chats: kept from the Mac:', kept.length);
      onChats();
    },
    /** Kept, changed or deleted here (chat-archive.js onChanged): every Mac keeping a copy is sent it. */
    changed({ kept = [], gone = [] } = {}) {
      if (!kept.length && !gone.length) return;
      const chats = kept.length ? archive.full(kept) : [];
      for (const client of macs()) if (copying.has(client)) sendChats(client, chats, gone.length ? { gone } : {});
    }
  };
}

/**
 * A Mac's side.
 * @param {object} deps
 * @param {ReturnType<import('./chat-archive.js').createChatArchive>} deps.archive  this Mac's own
 * @param {(frame:object) => boolean} deps.send  to the server; false when not linked
 * @param {() => void} [deps.onChats]  what's kept changed: Chats lists them again
 */
export function createMacChatSync({ archive, send, onChats = () => undefined, log = () => undefined }) {
  return {
    /** Linked (and moved in): what's kept here is said, for the server to send what's missing and ask for its own. */
    linked() {
      const digest = archive.digest();
      if (send({ t: 'chats-have', ...digest })) log('chats: this Mac’s copy said to the server:', Object.keys(digest.have).length, 'kept,', digest.gone.length, 'deleted');
    },
    /** The server's chats, deleted ones and what it asks for. */
    fromServer(frame) {
      const deleted = archive.forgetIds(ids(frame?.gone));
      const kept = archive.merge(Array.isArray(frame?.chats) ? frame.chats : []);
      if (deleted.length || kept.length) onChats();
      const want = ids(frame?.want);
      if (want.length) {
        const chats = archive.full(want);
        for (const batch of inFrames(chats)) send({ t: 'chats-up', chats: batch });
        log('chats: sent up to the server:', chats.length);
      }
    },
    /** Nothing goes up as it changes here: linked, his window is his website, and what changes is the server's. */
    changed() {}
  };
}

/**
 * What's been said to Jester and what he said, as a JSON file on this computer.
 * It holds the conversation's context, and is emptied every hour; what's over
 * is kept word for word for a week as a chat (chat-archive.js), and as a
 * sentence for the model (recollections.js). Only what was said to him goes in:
 * not the room.
 *
 * Entries belong to numbered conversations, so what's over can be told from what's
 * still going on. A conversation is over once it's been quiet for `endAfterMs`
 * (conversation.js NEW_AFTER_MS), and goes to onEnded there and then: its memory
 * (recollections.js, and the vault's summary and facts) is written within minutes
 * of it going quiet, not when the hour comes round. Quiet while a task does what
 * it asked (`busy`) isn't its end, and nor is a line of his coming late: a task's
 * result belongs with what asked for it. Nor does the hour cut one in two: what's
 * over goes on the hour, and a conversation still going on waits for its end.
 * With no `endAfterMs`, the hour takes the conversation going on with it.
 *
 * Each conversation is a chat with an id, which its entries carry (`chat`). A chat
 * that was over can be carried on (`restore`): its lines come back marked `earlier`,
 * and it keeps its id, so when it's over again it takes the place of what was kept.
 *
 * What of a long conversation no longer fits what his model reads is kept beside it as notes (`keepNotes`,
 * talk-memory.js): every line stays here, and the notes go when the conversation does.
 */

import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { sourcesOf } from './research-sources.js';

export const EMPTIED_EVERY_MS = 60 * 60 * 1000;

function safeSources(entry) {
  const { sources, ...line } = entry;
  const kept = line.hidden ? [] : sourcesOf(sources);
  return { ...line, ...(kept.length ? { sources: kept } : {}) };
}

/**
 * @param {object} options
 * @param {string} options.file
 * @param {() => number} [options.now]
 * @param {number} [options.endAfterMs]  this long quiet, the conversation going on is over; by default only the hour ends one
 * @param {() => boolean} [options.busy]  a task is at work for the conversation (conversation.js acting): quiet doesn't
 *   end it meanwhile, for an hour at most, should one never finish
 * @param {(entries:object[]) => void} [options.onEnded]  a conversation that's over: gone quiet, or taken by the hour
 * @param {(entries:object[]) => void} [options.onEmptied]  onEnded's old name, still taken
 * @param {() => void} [options.onChange]  the conversation going on changed: a line, an end, a chat carried on.
 *   Called as it happens, so it shouldn't read the log back there and then.
 * @param {() => string} [options.newId]  a new chat's id
 * @returns {{add:Function, current:Function, entries:Function, chatId:Function, idleFor:Function, startNew:Function,
 *   restore:Function, justResumed:Function, expire:Function, clear:Function}}
 */
export function createConversationLog({ file, now = Date.now, endAfterMs = Infinity, busy = () => false, onEnded, onEmptied, onChange = () => undefined, newId = randomUUID }) {
  const ended = onEnded || onEmptied || (() => undefined);
  let data = { emptiedAt: now(), conversation: 1, chat: newId(), entries: [] };

  function write() {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    // Written beside it and swapped in: a crash never leaves half a file.
    const next = `${file}.tmp`;
    data.entries = data.entries.map(safeSources);
    fs.writeFileSync(next, `${JSON.stringify(data, null, 2)}\n`, { mode: 0o600 });
    fs.renameSync(next, file);
  }

  function changed() {
    try {
      onChange();
    } catch {
      /* the window's business, not the log's */
    }
  }

  try {
    const stored = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (Number.isFinite(stored?.emptiedAt) && Array.isArray(stored.entries)) data = { conversation: 1, ...stored, entries: stored.entries.map(safeSources) };
  } catch {
    /* no file yet, or not one of ours: start empty */
  }

  const going = () => data.entries.filter((entry) => entry.conversation === data.conversation);

  // A log from before chats were kept: what's going on is a chat from now.
  if (!data.chat) data.chat = newId();
  for (const entry of going()) entry.chat ??= data.chat;

  /** How long since anything was said, or since a chat was carried on; null with nothing going on. */
  function idleFor() {
    const last = going().at(-1);
    if (!last) return null;
    return now() - Math.max(Date.parse(last.at), data.resumedAt || 0);
  }

  /** The next conversation, a new chat; `id` carries one on. */
  /** They've just had him forget something: what he answers next is about it. */
  let forgetting = false;

  function begin(id = newId()) {
    forgetting = false;
    data.conversation += 1;
    data.chat = id;
    delete data.resumedAt;
    delete data.notes;
  }

  /**
   * Ends the conversation going on, but for its last `keep` entries, which open the next.
   * @returns {object[]} what was ended
   */
  function startNew(keep = 0) {
    const entries = going();
    const over = entries.slice(0, entries.length - keep);
    begin();
    for (const entry of entries.slice(entries.length - keep)) {
      entry.conversation = data.conversation;
      entry.chat = data.chat;
      delete entry.earlier;
    }
    write();
    changed();
    return over;
  }

  /**
   * A conversation gone quiet is over now, but not while a task is at work for it,
   * nor as a line of his comes: that's its task's result, or its question. The file
   * is emptied once its hour is up (also after a sleep, or a time Jester wasn't
   * running), but never mid-conversation.
   * @param {boolean} [his]  a line of his is being added
   */
  function expire(his = false) {
    const idle = idleFor();
    // A task's result is said once it's stopped working, so busy() can't keep that line: being his does. A task
    // that never finishes holds the conversation an hour at most, so what's said still goes within about the hour.
    if (idle !== null && idle >= endAfterMs && !his && !(idle < EMPTIED_EVERY_MS && busy())) {
      const over = startNew();
      if (over.length) ended(over);
    }
    if (now() - data.emptiedAt < EMPTIED_EVERY_MS) return;
    const taken = going();
    // A conversation still here was talked in under endAfterMs ago, or has a task at work: the hour waits for
    // its end, and empties the file then. What's over doesn't wait with it.
    if (Number.isFinite(endAfterMs) && taken.length) {
      if (taken.length < data.entries.length) {
        data.entries = taken;
        write();
      }
      return;
    }
    data = { emptiedAt: now(), conversation: data.conversation + 1, chat: newId(), entries: [] };
    write();
    if (taken.length) {
      changed();
      ended(taken);
    }
  }

  expire();
  return {
    /** What's gone quiet is over, and the hour empties the file: main.js checks once a minute. */
    expire: () => expire(),
    /**
     * @param {'you'|'jester'} who
     * @param {{card?:object, cards?:object[], sources?:object[], untrusted?:boolean, unasked?:boolean}} [more]  card: what the line is about, for his window to show with it
     *   (cards.js); cards: more of them, for the phone's row (chat-archive.js cardsOf); untrusted: it holds someone
     *   else's words (a calendar's titles), so what's asked after it is treated as carefully as if they'd been read out;
     *   unasked: a line of his own accord (a reminder told, a briefing, a text come in), not an answer to what they
     *   asked: the phone's row leaves its cards out (phone.js rowOf)
     */
    add(who, text, { card = null, cards = null, sources = null, untrusted = false, unasked = false, google = false, cut = false } = {}) {
      expire(who === 'jester');
      const forgot = forgetting && who === 'jester' && !unasked;
      // Only his answer: a reminder told meanwhile is neither about it nor the end of it.
      if (!unasked) forgetting = false;
      const more = Array.isArray(cards) && cards.length ? { cards: cards.slice(0, 6) } : {};
      // `google`: it holds what he read in their Google account (an email, a file), which Google's rules for AI tools
      // keep out of what he learns of them, and out of his chats after 30 days (chat-archive.js forgetGoogle).
      data.entries.push(safeSources({ at: new Date(now()).toISOString(), who, text: String(text), conversation: data.conversation, chat: data.chat, ...(card ? { card } : {}), ...more, sources, ...(untrusted ? { untrusted: true } : {}), ...(unasked && who === 'jester' ? { unasked: true } : {}), ...(google ? { google: true } : {}), ...(cut ? { cut: true } : {}), ...(forgot ? { forgot: true } : {}) }));
      write();
      changed();
    },
    /**
     * A card come late for a line of his already said (the weather, fetched while he answered): added to his newest
     * line, if it's his and was said at or after `since` (an ISO time: the turn's own words). False when there's no
     * such line, or it's hidden; the card is then dropped. `untrusted`: it holds other people's words, as the line
     * then does.
     */
    attach(card, { since = '', untrusted = false } = {}) {
      // Past a line of his own accord said since (a reminder told as the weather came): the card is the answer's.
      let index = data.entries.length - 1;
      while (index >= 0 && data.entries[index]?.who === 'jester' && data.entries[index].unasked) index -= 1;
      const last = data.entries[index];
      if (!card || typeof card !== 'object' || !last || last.who !== 'jester' || last.hidden || (since && String(last.at) < String(since))) return false;
      const cards = Array.isArray(last.cards) ? last.cards : [];
      if (cards.length >= 6) return false;
      last.cards = [...cards, card];
      // A card of other people's words (a calendar's events): the line holds them now.
      if (untrusted) last.untrusted = true;
      write();
      changed();
      return true;
    },
    /** The newest line taken back out, when it's `who`'s and says `text`: words that turned out not to be said to him. */
    take(who, text) {
      const last = data.entries.at(-1);
      if (!last || last.who !== who || last.text !== String(text)) return false;
      data.entries.pop();
      write();
      changed();
      return true;
    },
    /**
     * The newest line of `who`'s that says `text` was cut off: it says only `heard` from now on ('' for nothing, when
     * it goes, unless it holds a card), or what it did with `heard` null; and it's marked `cut`.
     */
    cut(who, text, heard = null) {
      const index = data.entries.findLastIndex((entry) => entry.who === who && entry.text === String(text) && entry.conversation === data.conversation);
      if (index < 0) return false;
      const entry = data.entries[index];
      if (heard === '' && !entry.card && !entry.cards?.length) data.entries.splice(index, 1);
      else data.entries[index] = { ...entry, ...(heard === null ? {} : { text: heard || '—' }), cut: true };
      write();
      changed();
      return true;
    },
    /** The last few things said in the conversation going on, oldest first. */
    current(count) {
      expire();
      return going().slice(-count);
    },
    /**
     * The notes of the conversation going on (talk-memory.js), or null: {text, covers, untrusted?, google?}. `covers`:
     * how many of its oldest lines they hold.
     */
    notes: () => (data.notes?.chat === data.chat && data.notes.covers <= going().length ? { ...data.notes } : null),
    /**
     * Notes made of its first `covers` lines. Not once it's another conversation than the one they were made of (`chat`).
     * @returns {boolean} whether they were kept
     */
    keepNotes({ chat, text, covers, untrusted = false, google = false }) {
      if (chat !== data.chat || !(covers > 0) || covers > going().length) return false;
      data.notes = { chat, text: String(text), covers, ...(untrusted ? { untrusted: true } : {}), ...(google ? { google: true } : {}) };
      write();
      return true;
    },
    /**
     * Something said was to be forgotten: the lines that say it (`says`) stay here, as the user can read, and out of
     * any notes from now on, and so does what he answers ("I've forgotten that Maya…"); the notes there are go, to be
     * made again from the rest.
     */
    forgot(says) {
      forgetting = true;
      delete data.notes;
      going().forEach((entry, index) => {
        if (says(entry, index)) entry.forgot = true;
      });
      write();
    },
    /** All of the conversation going on, as it is: nothing's ended by asking. */
    entries: () => going().map(safeSources),
    /** The id of the chat going on. */
    chatId: () => data.chat,
    idleFor,
    startNew,
    /**
     * A chat that was over, carried on: what's going on ends, and is handed back to be kept as any other; the
     * chat's lines, marked `earlier`, are the conversation going on, as if it had never stopped. Its quiet is
     * counted from now, so it isn't over again before anything's said.
     * @param {{who:string, text:string, at:string}[]} entries
     * @param {string} id  the chat's
     * @returns {object[]} what was ended
     */
    restore(entries, id) {
      const over = going();
      begin(String(id));
      data.resumedAt = now();
      for (const entry of entries) {
        const who = entry?.who === 'jester' ? 'jester' : 'you';
        // A line kept as only that it held a secret stays so: it's a placeholder, not the user's words.
        const hidden = entry?.hidden ? { hidden: true } : {};
        // What a line was about, and whether it held someone else's words, come back with it.
        const more = { ...(entry?.card && typeof entry.card === 'object' ? { card: entry.card } : {}), ...(Array.isArray(entry?.cards) && entry.cards.length ? { cards: entry.cards.slice(0, 6) } : {}), ...(entry?.untrusted ? { untrusted: true } : {}), ...(who === 'jester' && entry?.unasked ? { unasked: true } : {}), ...(entry?.google ? { google: true } : {}), ...(who === 'jester' && entry?.cut ? { cut: true } : {}), ...(entry?.forgot ? { forgot: true } : {}) };
        data.entries.push(safeSources({ at: String(entry?.at ?? new Date(now()).toISOString()), who, text: String(entry?.text ?? ''), conversation: data.conversation, chat: data.chat, earlier: true, ...hidden, ...more, sources: entry?.sources }));
      }
      write();
      changed();
      return over;
    },
    /** A chat was just carried on, and the user's said at most one thing since: it's still the chat they picked. */
    justResumed: () => !!data.resumedAt && going().filter((entry) => !entry.earlier && entry.who === 'you').length <= 1,
    /** Everything, now. */
    clear() {
      data = { emptiedAt: now(), conversation: data.conversation + 1, chat: newId(), entries: [] };
      write();
      changed();
    }
  };
}

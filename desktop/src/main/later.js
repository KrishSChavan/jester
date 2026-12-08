/**
 * What he's been asked to do when one of his connections is back: the user, 2026-12-08, for a task whose connection
 * is asleep or away ("Mac shut, Chrome closed"): "Try the next connection whose reasons fit… if none can, tell you and
 * offer to do it when it's back". Said yes to, the tool call is kept here, with what they said and when, and done
 * when its card is there again (main.js laterNow), then told like a reminder (said if they're there, sent to their
 * phone if not).
 *
 * Kept on disk, so a server restart doesn't lose it, and only so long: what was wanted a week ago isn't done now.
 */

import nodeFs from 'node:fs';
import path from 'node:path';

/** A thing kept for longer than this is let go, unasked: a week. */
export const LATER_KEEP_MS = 7 * 24 * 3600_000;
const MOST = 20;
const MOST_CHARS = 2000;

/**
 * @typedef {{id:string, card:string, tool:string, input:object, said:string, gist:string, chat:string, at:number}} LaterItem
 */

/**
 * @param {{file:string, fs?:typeof nodeFs, now?:() => number, log?:Function}} options
 */
export function createLater({ file, fs = nodeFs, now = Date.now, log = () => undefined }) {
  /** @type {LaterItem[]} */
  let items = [];
  let serial = 0;
  try {
    const kept = JSON.parse(fs.readFileSync(file, 'utf8'));
    items = (Array.isArray(kept?.items) ? kept.items : []).filter((item) => item && typeof item.tool === 'string' && typeof item.card === 'string' && now() - Number(item.at) < LATER_KEEP_MS);
  } catch (err) {
    if (err.code !== 'ENOENT') log('later: what was kept couldn’t be read:', err.message);
  }

  function save() {
    try {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      const next = `${file}.next`;
      fs.writeFileSync(next, JSON.stringify({ items }), { mode: 0o600 });
      fs.renameSync(next, file);
    } catch (err) {
      log('later: couldn’t be saved:', err.message);
    }
  }

  const fresh = () => {
    const before = items.length;
    items = items.filter((item) => now() - item.at < LATER_KEEP_MS);
    if (items.length !== before) {
      log(`later: ${before - items.length} kept too long, let go`);
      save();
    }
  };

  return {
    get count() {
      fresh();
      return items.length;
    },
    /** What's kept, oldest first: for Settings, and to say what he's waiting to do. */
    list() {
      fresh();
      return items.map((item) => ({ ...item }));
    },
    /**
     * Keep a tool call for when its card's back. The same call kept twice is kept once.
     * @param {{card:string, tool:string, input?:object, said?:string, gist?:string, chat?:string}} item
     * @returns {{ok:boolean, item?:LaterItem, why?:string}}
     */
    add({ card, tool, input = {}, said = '', gist = '', chat = 'local' }) {
      if (!card || !tool) return { ok: false, why: 'nothing to keep' };
      const kept = JSON.stringify(input ?? {});
      if (kept.length > MOST_CHARS) return { ok: false, why: 'too long to keep' };
      fresh();
      const same = items.find((item) => item.tool === tool && JSON.stringify(item.input) === kept);
      if (same) return { ok: true, item: { ...same } };
      if (items.length >= MOST) return { ok: false, why: `there are already ${MOST} things waiting` };
      const item = { id: `${now().toString(36)}${(serial++).toString(36)}`, card: String(card), tool: String(tool), input: JSON.parse(kept), said: String(said).slice(0, 500), gist: String(gist).slice(0, 200), chat: String(chat || 'local'), at: now() };
      items.push(item);
      save();
      log(`later: kept a ${tool} for when ${card} is back`);
      return { ok: true, item: { ...item } };
    },
    /**
     * What can be done now, taken off the list (done once, whatever comes of it).
     * @param {(card:string) => boolean} back  whether a card is there again
     */
    take(back) {
      fresh();
      const due = items.filter((item) => back(item.card));
      if (!due.length) return [];
      items = items.filter((item) => !due.includes(item));
      save();
      return due.map((item) => ({ ...item }));
    },
    /** One taken off by the user (Settings, or "never mind"). */
    drop(id) {
      const before = items.length;
      items = items.filter((item) => item.id !== id);
      if (items.length === before) return false;
      save();
      return true;
    }
  };
}

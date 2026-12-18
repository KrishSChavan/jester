/**
 * His iPhone app's own hands, on his server (the user, 2026-12-18: the phone should do things itself instead of
 * answering "your Mac isn't reachable"). Step 1 is the Roku projector: the app has its own program that imitates the
 * Mac's roku.py, given the very arguments the Mac's would be and answering as roku.py does ({code, out, err}), so
 * what's said of a step is worked out here exactly as the Mac works it out (scripts.js runStepWith), and nothing's
 * worded twice.
 *
 * What each phone can do it says itself, from its page (web/shim.js, in the app only):
 *   page → server  jester/phone-hands { kinds: {'roku-ecp': ['on','vol',…]}, seal, held: {block: version} }
 *                  as it opens, and whenever the app's hands change (a box opened, a permission given)
 *   server → page  jester/phone-do { id, block, kind, args, timeoutMs } → the app runs it →
 *   page → server  jester/phone-did { id, code, out, err }     only the page asked may answer its id
 *   server → page  jester/phone-keep { block, kind, version, box }   the block's shared files, sealed for it
 * A page that goes answers what it was asked with nothing, and the step goes to the next that can run it.
 *
 * Where a step runs (runRouted), the first that fits: the phone being talked to, if it can; the Mac that has it, as
 * ever (consecutive steps for it go in one 'scripts-run', as before); another phone that can, the one used last first;
 * else nothing, and today's words for no Mac. A phone that doesn't answer is passed over for the next, and one that
 * says it needs the Mac (a projector it can't wake) for the Mac, if it's there. A Mac that goes before it answers
 * isn't followed by a phone running the same steps again: it may already have run them.
 *
 * The files a phone needs (the Roku's address) are the Mac's, sealed there for that phone alone (phone-seal.js): this
 * server keeps each phone's public key ("seal") and its newest box for each block, which it can't open, asks the Mac
 * to seal again ('seal-for') when a Mac joins, its scripts change, or a phone's key or what it holds is new, and hands
 * each phone the box it doesn't have yet. Kept in a file of its own (phone-boxes.json), so a restart loses nothing.
 *
 * "Play Modern Family" on a phone: the app has no title lookup, so the words are looked up here first (roku-content.js
 * resolveWatch(words), never throws) and what was found goes with the step as '--resolved' and its JSON. Lookups are
 * kept here in memory a while (WATCH_KEEP_MS; ten minutes for nothing found), not on disk: a restart only costs one
 * lookup again.
 */

import nodeFs from 'node:fs';
import path from 'node:path';
import { checkSeal, sealFor as sealOne } from './phone-seal.js';
import { PHONE_KINDS, PHONE_SHARE_BYTES, shareName, stepArgs } from './script-manifest.js';
import { allOutcome, runStepWith, sceneOutcome } from './scripts.js';
import { deviceName } from './device-location.js';

/** A message from his worker, as a page's listener expects one (as device-location.js sends where-ask). */
const SENDER = Object.freeze({ id: 'jester-desktop', url: 'jester://ext/_desktop/worker' });
/** A phone's id, as web/shim.js makes it: the device id its page keeps. */
const PHONE_ID = /^[A-Za-z0-9_-]{8,64}$/;
const BLOCK_ID = /^[a-z0-9][a-z0-9-]{0,63}$/;
const VERB = /^[a-z][a-z0-9-]{0,31}$/;
const VERSION = /^[0-9a-f]{16}$/;
const BASE64 = /^[A-Za-z0-9+/]+={0,2}$/;
/**
 * His iPhone app, by its connection's own User-Agent (native/jester-phone Browser.swift): what a page in a browser
 * can't make its socket say, so a signed-in tab elsewhere isn't taken for his phone, given the Mac's files or steps.
 */
const PHONE_APP = /\bJesterPhone\//;
/**
 * A phone's answer that it can't do the step itself (RokuLogic.swift needsMac, and the projector it can't wake from
 * deep standby): the Mac's next, if it's there to; else the phone's own words are what's said.
 */
const NEEDS_MAC = /^(?:Error:\s*)?That needs your Mac\b/;
/** A step's time on a phone: its manifest's `timeout`, or this; and a little more here for the answer to come back. */
const DO_MS = 30_000;
const GRACE_MS = 5_000;
/** What's kept of a phone's answer, as script-runner.js keeps of a program's. */
const MOST_OUTPUT = 64 * 1024;
/** Boxes: at most this many phones kept, each box at most this long (four 64 KB files, sealed, in base64). */
const MOST_PHONES = 8;
const MOST_BOX = 400_000;
const MOST_HELD = 24;
/** A title looked up for a phone: found, kept six hours; not found, ten minutes (it may be added, or said better). */
const WATCH_KEEP_MS = 6 * 3600_000;
const WATCH_MISS_MS = 10 * 60_000;
const MOST_WATCHES = 64;
/** A Mac's scripts changed: its boxes are sealed again this long after, once for all the changes meanwhile. */
const LATER_MS = 15_000;

const clip = (value, most) => (typeof value === 'string' || typeof value === 'number' ? String(value).replace(/\s+/g, ' ').trim().slice(0, most) : '');

/**
 * What the title lookup found, as the phone takes it after '--resolved': {provider, app_id, content_id, media_type,
 * title, year?, source}, or {none: true, provider?, unavailable?} when nothing was found (the phone then does what
 * roku.py does: opens the app if one was named, and says it didn't find it, or that the lookup didn't answer).
 */
export function resolvedOf(found) {
  if (found && typeof found === 'object' && found.none !== true) {
    const contentId = clip(found.content_id ?? found.contentId, 200);
    const appId = clip(found.app_id ?? found.appId, 40);
    if (contentId && appId) {
      const one = (item) => {
        const itemYear = Number(item.year);
        return {
          provider: clip(item.provider, 40),
          app_id: clip(item.app_id ?? item.appId, 40),
          content_id: clip(item.content_id ?? item.contentId, 200),
          media_type: clip(item.media_type ?? item.mediaType, 20),
          title: clip(item.title, 200),
          ...(Number.isInteger(itemYear) && itemYear > 1800 && itemYear < 3000 ? { year: itemYear } : {}),
          source: clip(item.source, 40),
          ...(Number.isInteger(item.item) && item.item >= 0 && item.item < 10 ? { item: item.item } : {}),
          ...(item.matches === true ? { matches: true } : {})
        };
      };
      // The others found, best first: the phone keeps to the apps the projector has and prefers the one already open,
      // as roku.py does (content_tools.py play_content, _prefer_open_app), which only the projector can say.
      const others = (Array.isArray(found.alternatives) ? found.alternatives : []).slice(0, 5).map(one).filter((item) => item.content_id && item.app_id);
      return { ...one(found), ...(others.length ? { alternatives: others } : {}) };
    }
  }
  const provider = clip(found?.provider, 40);
  // `unavailable`: the lookup didn't answer (roku-content.js `down`), so the phone says that, as roku.py does, rather
  // than that the title isn't on any app (RokuLogic.swift Resolved).
  return { none: true, ...(provider ? { provider } : {}), ...(found?.down === true ? { unavailable: true } : {}) };
}

/**
 * The boxes asked of a Mac ('seal-for', main.js): each of its blocks that shares files with a phone, read from its
 * folder and sealed for each phone asked (phone-seal.js). The plaintext's `at` is when its files last changed, not
 * now, so the same files make the same version, and a phone isn't sent a box it already has each time it's asked.
 * A file that isn't a plain file in the folder (a link out of it), or is over 64 KB, is left out.
 * @param {{phones:{id:string, seal:string}[], blocks:{id:string, folder:string, manifest:object}[], seal?:Function, fs?:typeof nodeFs, log?:Function}} job
 * @returns {{phone:string, block:string, kind:string, version:string, box:string}[]}
 */
export function sealBoxes({ phones, blocks, seal = sealOne, fs = nodeFs, log = () => undefined }) {
  const asked = (Array.isArray(phones) ? phones : []).slice(0, MOST_PHONES).filter((phone) => typeof phone?.id === 'string' && PHONE_ID.test(phone.id) && checkSeal(phone.seal));
  if (!asked.length) return [];
  const out = [];
  for (const block of Array.isArray(blocks) ? blocks : []) {
    const phone = block?.manifest?.phone;
    if (!phone?.share?.length || !PHONE_KINDS.includes(phone.kind) || !BLOCK_ID.test(String(block.id))) continue;
    let folder;
    try {
      folder = fs.realpathSync(block.folder);
    } catch (err) {
      log(`phone hands: ${block.id}’s folder can’t be read (${err.code || err.message})`);
      continue;
    }
    const files = {};
    let at = 0;
    for (const name of phone.share) {
      const good = shareName(name);
      if (!good) continue;
      try {
        const real = fs.realpathSync(path.join(folder, good));
        if (path.dirname(real) !== folder) {
          log(`phone hands: ${block.id}’s ${good} isn’t in its folder, so it isn’t shared`);
          continue;
        }
        const stat = fs.statSync(real);
        if (!stat.isFile() || stat.size > PHONE_SHARE_BYTES) {
          log(`phone hands: ${block.id}’s ${good} ${stat.isFile() ? 'is over 64 KB' : 'isn’t a file'}, so it isn’t shared`);
          continue;
        }
        files[good] = fs.readFileSync(real, 'utf8');
        at = Math.max(at, Math.round(stat.mtimeMs));
      } catch (err) {
        log(`phone hands: ${block.id}’s ${good} can’t be read (${err.code || err.message})`);
      }
    }
    if (!Object.keys(files).length) continue;
    const plaintext = JSON.stringify({ v: 1, block: block.id, kind: phone.kind, files, at });
    for (const one of asked) {
      try {
        const { version, box } = seal({ phoneId: one.id, seal: one.seal, block: block.id, kind: phone.kind, plaintext });
        out.push({ phone: one.id, block: block.id, kind: phone.kind, version, box });
      } catch (err) {
        log(`phone hands: ${block.id} couldn’t be sealed for a phone (${err.message})`);
      }
    }
  }
  log(`phone hands: sealed ${out.length} box${out.length === 1 ? '' : 'es'} for ${asked.length} phone${asked.length === 1 ? '' : 's'}`);
  return out;
}

/**
 * His phones' hands, on the server.
 * @param {object} deps
 * @param {string} [deps.file]  where the phones' keys and boxes are kept (none: in memory only)
 * @param {() => object|null} [deps.talking]  the page being talked through (web-gateway.js voiceClient)
 * @param {(phones:{id:string, seal:string}[]) => Promise<object[]>} [deps.seal]  the Mac asked to seal boxes for these
 *   phones (remote-hands.js sealFor): [{phone, block, kind, version, box}]
 * @param {(words:string) => Promise<object>} [deps.resolveWatch]  the title lookup (roku-content.js's, by default)
 */
export function createPhoneHands({ file = '', fs = nodeFs, talking = () => null, seal = null, resolveWatch = null, log = () => undefined, now = Date.now, graceMs = GRACE_MS } = {}) {
  /** Phone pages that said what they can do, by their gateway client. */
  const pages = new Map();
  /** Steps sent to a phone and not answered yet: id → { resolve, timer, client }. */
  const waiting = new Map();
  let nextId = 0;
  /** Each phone's key and newest box per block: { [phoneId]: { seal, boxes: { [block]: {kind, version, box, at} } } }. */
  let kept = {};
  /** Titles looked up: words → { at, ms, value }. */
  const watches = new Map();
  /** A seal-for under way, and whether another's wanted after it. */
  let sealing = null;
  let sealAgain = false;

  if (file) {
    try {
      const read = JSON.parse(fs.readFileSync(file, 'utf8'));
      for (const [id, phone] of Object.entries(read?.phones || {}).slice(0, MOST_PHONES)) {
        if (!PHONE_ID.test(id) || !checkSeal(phone?.seal)) continue;
        const boxes = {};
        for (const [block, box] of Object.entries(phone.boxes || {})) if (goodBox(block, box)) boxes[block] = { kind: box.kind, version: box.version, box: box.box, at: Number(box.at) || 0 };
        kept[id] = { seal: phone.seal, boxes, at: Number(phone.at) || 0 };
      }
    } catch (err) {
      if (err.code !== 'ENOENT') log('phone hands: the phones’ boxes couldn’t be read:', err.message);
    }
  }

  function goodBox(block, box) {
    return BLOCK_ID.test(String(block)) && PHONE_KINDS.includes(box?.kind) && VERSION.test(String(box?.version)) && typeof box?.box === 'string' && box.box.length <= MOST_BOX && BASE64.test(box.box);
  }

  function save() {
    if (!file) return;
    try {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      const next = `${file}.next`;
      fs.writeFileSync(next, JSON.stringify({ phones: kept }), { mode: 0o600 });
      fs.renameSync(next, file);
    } catch (err) {
      log('phone hands: the phones’ boxes couldn’t be kept:', err.message);
    }
  }

  const nameOf = (client) => client?.device?.name || deviceName(client?.agent);
  /** When a phone was last used: its page's last message (main.js activeAt), else when it said what it can do. */
  const activity = (entry) => entry.client.activeAt || entry.since;

  /** Each box this phone doesn't hold yet (and wasn't just sent on this connection), sent to its page. */
  function deliver(entry) {
    const boxes = kept[entry.id]?.boxes || {};
    for (const [block, box] of Object.entries(boxes)) {
      if (entry.held[block] === box.version || entry.sent[block] === box.version) continue;
      entry.sent[block] = box.version;
      entry.client.message({ type: 'jester/phone-keep', block, kind: box.kind, version: box.version, box: box.box }, SENDER);
      log(`phone hands: ${block}’s box (${box.version.slice(0, 6)}) sent to ${entry.name}`);
    }
  }

  /** The phones whose keys are known, for the Mac to seal for: connected or not, a box is waiting when one comes. */
  const seals = () => Object.entries(kept).sort(([, a], [, b]) => (b.at || 0) - (a.at || 0)).slice(0, MOST_PHONES).map(([id, phone]) => ({ id, seal: phone.seal }));

  /** Boxes the Mac sealed, kept if they're for a key known here, and handed to the phones that don't have them. */
  function takeBoxes(list) {
    let changed = 0;
    for (const item of (Array.isArray(list) ? list : []).slice(0, MOST_PHONES * 24)) {
      const phone = kept[String(item?.phone ?? '')];
      if (!phone || !goodBox(item.block, item)) continue;
      const before = phone.boxes[item.block];
      if (before?.version === item.version && before.kind === item.kind) continue;
      phone.boxes[item.block] = { kind: item.kind, version: item.version, box: item.box, at: now() };
      changed += 1;
    }
    if (changed) {
      save();
      log(`phone hands: ${changed} new box${changed === 1 ? '' : 'es'} kept`);
    }
    for (const entry of pages.values()) deliver(entry);
    return changed;
  }

  /** The Mac asked to seal boxes for the phones known here; one ask at a time, another after it if wanted meanwhile. */
  async function boxesSoon() {
    if (!seal || !Object.keys(kept).length) return 0;
    if (sealing) {
      sealAgain = true;
      return sealing;
    }
    sealing = (async () => {
      let total = 0;
      do {
        sealAgain = false;
        let list = [];
        try {
          list = await seal(seals());
        } catch (err) {
          log('phone hands: the Mac didn’t seal boxes:', err.message);
        }
        total += takeBoxes(list);
      } while (sealAgain);
      return total;
    })().finally(() => (sealing = null));
    return sealing;
  }

  /**
   * boxesSoon, a little later, once for every change meanwhile: a Mac's scripts say they've changed whenever what's on
   * does, and the boxes only need sealing again when what's shared has.
   */
  let laterTimer = null;
  function boxesLater(ms = LATER_MS) {
    if (laterTimer || !seal) return;
    laterTimer = setTimeout(() => {
      laterTimer = null;
      void boxesSoon();
    }, ms);
    laterTimer.unref?.();
  }

  /** What a page said it can do (jester/phone-hands): kept for routing, and its boxes brought up to date. */
  function told(client, message) {
    if (!client || client.role !== 'page' || client.macWindow || !PHONE_APP.test(String(client.agent || ''))) return false;
    const kinds = {};
    for (const kind of PHONE_KINDS) {
      const verbs = message?.kinds?.[kind];
      if (Array.isArray(verbs)) kinds[kind] = [...new Set(verbs.filter((verb) => typeof verb === 'string' && VERB.test(verb)))].slice(0, 40);
    }
    const held = {};
    for (const [block, version] of Object.entries(message?.held && typeof message.held === 'object' ? message.held : {}).slice(0, MOST_HELD)) {
      if (BLOCK_ID.test(block) && VERSION.test(String(version))) held[block] = version;
    }
    const id = PHONE_ID.test(String(client.device?.id ?? '')) ? client.device.id : '';
    const key = checkSeal(message?.seal) ? message.seal : '';
    const before = pages.get(client);
    const entry = { client, id, name: nameOf(client), kinds, held, since: before?.since || now(), sent: before?.sent || {} };
    pages.set(client, entry);
    let ask = false;
    if (id && key) {
      if (kept[id]?.seal !== key) {
        // A new key (the app's first, or made again): what was sealed for the old one can't be opened by it.
        kept[id] = { seal: key, boxes: {}, at: now() };
        entry.sent = {};
        ask = true;
      } else kept[id].at = now();
      const ids = Object.keys(kept);
      if (ids.length > MOST_PHONES) for (const old of ids.sort((a, b) => (kept[a].at || 0) - (kept[b].at || 0)).slice(0, ids.length - MOST_PHONES)) delete kept[old];
      save();
      // What it holds isn't the newest box here (or there's none here for it): the Mac's files may have changed. And
      // with no box here for it at all, the Mac's asked: one that joined while the phone was away may not have been.
      ask ||= !Object.keys(kept[id].boxes).length || Object.entries(held).some(([block, version]) => kept[id].boxes[block]?.version !== version);
    }
    const can = Object.entries(kinds).map(([kind, verbs]) => `${kind} (${verbs.length})`).join(', ') || 'nothing';
    log(`phone hands: ${entry.name} can run ${can}; holds ${Object.keys(held).join(', ') || 'nothing'}`);
    if (id && key) deliver(entry);
    if (ask) void boxesSoon();
    return true;
  }

  /** A phone's answer to a step (jester/phone-did): only the page that was asked answers its own id. */
  function did(client, message) {
    const id = String(message?.id ?? '');
    const entry = waiting.get(id);
    if (!entry || entry.client !== client) return false;
    waiting.delete(id);
    clearTimeout(entry.timer);
    const code = Number.isInteger(message.code) ? message.code : 1;
    const text = (value) => (typeof value === 'string' ? value.slice(0, MOST_OUTPUT) : '');
    entry.resolve({ code, out: text(message.out), err: text(message.err) });
    return true;
  }

  /** A page went: its hands go with it, and what it was asked is answered for it, with nothing. */
  function gone(client) {
    const had = pages.delete(client);
    for (const [id, entry] of waiting) {
      if (entry.client !== client) continue;
      waiting.delete(id);
      clearTimeout(entry.timer);
      entry.resolve(null);
    }
    if (had) log('phone hands: a phone went;', pages.size, 'left');
  }

  /**
   * The phones that can run a step now: those that list its kind and its first argument and hold its block's files,
   * the one used last first; `talking` marks the one being talked through (or on the chat's device).
   */
  function fitting({ block, kind, verb, device = '' }) {
    const talked = talking();
    return [...pages.values()]
      .filter((entry) => entry.kinds[kind]?.includes(verb) && Object.hasOwn(entry.held, block))
      .sort((a, b) => activity(b) - activity(a))
      .map((entry) => ({ entry, talking: entry.client === talked || (!!device && entry.id === device) }));
  }

  /** A step on a phone: its answer as roku.py's would be, or null when none came (gone, or too slow). */
  function run(entry, { block, kind, args, timeoutMs = DO_MS }) {
    if (!pages.has(entry.client)) return Promise.resolve(null);
    const id = `do-${++nextId}`;
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        waiting.delete(id);
        log(`phone hands: ${entry.name} didn’t answer ${block} ${args[0]} in time`);
        resolve(null);
      }, timeoutMs + graceMs);
      timer.unref?.();
      waiting.set(id, { resolve, timer, client: entry.client });
      entry.client.message({ type: 'jester/phone-do', id, block, kind, args, timeoutMs }, SENDER);
    });
  }

  /** A title looked up for a phone's watch, kept a while (WATCH_KEEP_MS). */
  async function lookUp(words) {
    const key = words.toLowerCase();
    const had = watches.get(key);
    if (had && now() - had.at < had.ms) return had.value;
    let found = null;
    try {
      const look = resolveWatch || (await import('./roku-content.js')).resolveWatch;
      found = await look(words);
    } catch (err) {
      log('phone hands: the title couldn’t be looked up:', err.message);
      found = { none: true, down: true };
    }
    const value = resolvedOf(found);
    watches.delete(key);
    // A lookup that couldn't be reached (`down`, or it threw) isn't kept: asked again, it's looked up again.
    if (found && found.down !== true) watches.set(key, { at: now(), ms: value.none ? WATCH_MISS_MS : WATCH_KEEP_MS, value });
    while (watches.size > MOST_WATCHES) watches.delete(watches.keys().next().value);
    log(`phone hands: a title for the phone ${value.none ? 'wasn’t found' : `was found (${value.provider || value.app_id})`}`);
    return value;
  }

  /**
   * What a phone is given for a step: the Mac's arguments, and for the Roku's watch what the title lookup found
   * ('--resolved' and its JSON), the phone having no lookup of its own.
   */
  async function argsFor({ kind, args }) {
    if (kind !== 'roku-ecp' || args[0] !== 'watch' || !args[1]) return args;
    const found = await lookUp(String(args[1]));
    const rest = args.filter((arg, i) => i > 1 && arg !== '--jester' && arg !== '--resolved');
    return ['watch', args[1], '--jester', ...rest, '--resolved', JSON.stringify(found)];
  }

  return {
    told,
    did,
    gone,
    fitting,
    run,
    argsFor,
    boxesSoon,
    boxesLater,
    takeBoxes,
    seals,
    /** How many phone pages have said what they can do. */
    get count() {
      return pages.size;
    },
    /** The phones connected and what they can do, for a checkup or the log. */
    list: () => [...pages.values()].map((entry) => ({ id: entry.id, name: entry.name, kinds: structuredClone(entry.kinds), held: { ...entry.held } })),
    /**
     * Which of these blocks (a snapshot's) a connected phone can run something of now: for his abilities with the Mac
     * away (main.js abilitiesNow, connections.js).
     * @returns {{id:string, name:string, phone:string}[]}
     */
    runnable(blocks = []) {
      const out = [];
      for (const block of blocks) {
        const kind = block?.manifest?.phone?.kind;
        const by = kind && [...pages.values()].find((entry) => entry.kinds[kind]?.length && Object.hasOwn(entry.held, block.id));
        if (by) out.push({ id: block.id, name: block.manifest.name, phone: by.name });
      }
      return out;
    }
  };
}

/**
 * Where a step can run, in order (see the top of this file): [{phone: {entry, talking}} | {mac: true}], with its
 * block and arguments as the Mac's would be.
 */
function planOf(step, { snapshot, mac, phones, device }) {
  const block = (snapshot?.blocks || []).find((item) => item.id === step?.script) || null;
  const built = block?.manifest ? stepArgs(block.manifest, step) : null;
  const kind = block?.manifest?.phone?.kind;
  const fits = kind && built?.ok && phones ? phones.fitting({ block: block.id, kind, verb: built.args[0], device }) : [];
  const talked = fits.find((one) => one.talking);
  const candidates = [];
  if (talked) candidates.push({ phone: talked });
  if (mac?.has(String(step?.script ?? ''))) candidates.push({ mac: true });
  for (const one of fits) if (one !== talked) candidates.push({ phone: one });
  return { step, block, built, kind, candidates };
}

/** A run's top-level items: a step, or a scene with its steps (one that isn't known here is the Mac's to say so). */
function unitsOf(steps, snapshot) {
  return (Array.isArray(steps) ? steps : []).map((item) => {
    if (typeof item?.scene !== 'string') return { item };
    const scene = (snapshot?.scenes || []).find((one) => one.id === item.scene);
    return scene ? { item, scene } : { item };
  });
}

/**
 * Which of these steps (fromModel's) something connected can run now: the Mac that has its block, or a phone that
 * can. A scene is now only when every step of it is.
 * @returns {{now:object[], later:object[]}}
 */
export function nowPart({ steps, snapshot, mac, phones, device = '' }) {
  const out = { now: [], later: [] };
  const can = (step) => planOf(step, { snapshot, mac, phones, device }).candidates.length > 0;
  for (const unit of unitsOf(steps, snapshot)) {
    const ok = unit.scene ? unit.scene.steps.length > 0 && unit.scene.steps.every(can) : !unit.item?.scene && can(unit.item);
    (ok ? out.now : out.later).push(unit.item);
  }
  return out;
}

/**
 * Steps his brain chose, each run where it fits first (planOf), failing over to the next when a phone doesn't answer.
 * What's said is the Mac's own way of putting several together (scripts.js allOutcome, sceneOutcome).
 * @param {object} job
 * @param {object[]} job.steps  fromModel's: {script, control, value?, aim?} or {scene}
 * @param {{blocks:object[], scenes:object[]}|null} job.snapshot  the scripts as his brain here has them
 * @param {{has:(block:string) => boolean, run:(items:object[]) => Promise<{ok:boolean, text:string}>}} job.mac
 *   the Mac that has these scripts (run: one 'scripts-run'; one that went before answering isn't followed by a phone)
 * @param {ReturnType<typeof createPhoneHands>|null} job.phones
 * @param {string} [job.device]  the chat's device
 * @param {string} job.none  what's said with nothing to run it on (remote-hands.js NO_MAC_SCRIPTS)
 */
export async function runRouted({ steps, snapshot, mac, phones, device = '', none, log = () => undefined }) {
  const ctx = { snapshot, mac, phones, device };

  /** A step on a phone: its outcome as the Mac would word it, or null when the phone didn't answer. */
  async function onPhone(plan, { entry }) {
    const { block, built, kind } = plan;
    const timeoutMs = (Number(block.manifest.timeout) || DO_MS / 1000) * 1000;
    const args = await phones.argsFor({ kind, args: built.args });
    log(`phone hands: ${block.manifest.name} ${built.args[0]} → ${entry.name}`);
    const ran = await runStepWith({ manifest: block.manifest, built, args, timeoutMs, runner: { run: (given) => phones.run(entry, { block: block.id, kind, args: given, timeoutMs }) } });
    if (ran.unanswered) return null;
    log(`phone hands: ${block.manifest.name} ${built.args[0]} on ${entry.name}: exit ${ran.result.code}`);
    return { ok: ran.ok, text: ran.text, ...(ran.result.code !== 0 && NEEDS_MAC.test(String(ran.result.err || '').trim()) ? { needsMac: true } : {}) };
  }

  /** From candidate `from` on: a phone's outcome, `toMac` when the Mac's next, or why nothing could. */
  async function tryFrom(plan, from) {
    let missed = null;
    const rest = plan.candidates.slice(from);
    for (const [at, candidate] of rest.entries()) {
      if (candidate.mac) return { toMac: true };
      const outcome = await onPhone(plan, candidate.phone);
      // It can't do it itself, and said so ("That needs your Mac"): the Mac, if it's next in line; else its words.
      if (outcome?.needsMac) {
        if (rest.slice(at + 1).some((one) => one.mac)) {
          log(`phone hands: ${candidate.phone.entry.name} said it needs the Mac; the Mac runs it`);
          return { toMac: true };
        }
        return { ok: outcome.ok, text: outcome.text };
      }
      if (outcome) return outcome;
      missed = candidate.phone.entry;
      log(`phone hands: ${missed.name} didn’t answer; trying the next`);
    }
    if (!missed) return { ok: false, text: none };
    const name = missed.name.charAt(0).toUpperCase() + missed.name.slice(1);
    return { ok: false, text: `${name} didn’t answer, and nothing else that can run it is connected.` };
  }

  /** A list of entries ({item, plan}, or a whole scene for the Mac), run in order, the Mac's in batches. */
  async function runList(entries) {
    const outcomes = [];
    let batch = [];
    const flush = async () => {
      if (!batch.length) return;
      const sent = batch;
      batch = [];
      // A Mac that goes before it answers isn't followed by a phone running them again: it may have run some already,
      // and the projector's power pressed twice is off again. What's said is as it always was (NO_MAC_SCRIPTS).
      const told = await mac.run(sent.map((entry) => entry.item));
      outcomes.push({ ok: told?.ok !== false, text: String(told?.text || '') });
    };
    for (const entry of entries) {
      const first = entry.plan ? entry.plan.candidates[0] : { mac: true };
      if (!first || first.mac) {
        batch.push(entry);
        continue;
      }
      await flush();
      const outcome = await tryFrom(entry.plan, 0);
      if (outcome.toMac) batch.push(entry);
      else outcomes.push(outcome);
    }
    await flush();
    return outcomes;
  }

  /** A scene some of whose steps go to a phone: each step where it fits, said as the Mac says a scene. */
  async function runScene(scene) {
    const outcomes = await runList(scene.steps.map((step) => ({ item: step, plan: planOf(step, ctx) })));
    return sceneOutcome(scene, outcomes);
  }

  const outcomes = [];
  let entries = [];
  for (const unit of unitsOf(steps, snapshot)) {
    if (!unit.scene) {
      entries.push({ item: unit.item, plan: unit.item?.scene ? null : planOf(unit.item, ctx) });
      continue;
    }
    // A scene the Mac runs whole is sent whole: it says it as it always has ("Good night.").
    const plans = unit.scene.steps.map((step) => planOf(step, ctx));
    if (plans.every((plan) => plan.candidates[0]?.mac)) {
      entries.push({ item: unit.item, plan: null, scene: unit.scene });
      continue;
    }
    outcomes.push(...(await runList(entries)));
    entries = [];
    outcomes.push(await runScene(unit.scene));
  }
  outcomes.push(...(await runList(entries)));
  return allOutcome(outcomes);
}

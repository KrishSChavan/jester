/**
 * His iPhone app's own hands, on his server (the user, 2026-12-18: the phone should do things itself instead of
 * answering "your Mac isn't reachable"). Step 1 is the Roku projector: the app has its own program that imitates the
 * Mac's roku.py, given the very arguments the Mac's would be and answering as roku.py does ({code, out, err}), so
 * what's said of a step is worked out here exactly as the Mac works it out (scripts.js runStepWith), and nothing's
 * worded twice.
 *
 * What each phone can do it says itself, from its page (web/shim.js, in the app only):
 *   page → server  jester/phone-hands { kinds: {'roku-ecp': ['on','vol',…], 'cync-ble': […]}, seal, held: {block: version},
 *                  apps?: {block: [{id, name}]}, macs?: [macId] }   as it opens, and whenever the app's hands change (a
 *                  box opened, a permission given, a Mac paired); `apps`: the projector's, as the phone last read them,
 *                  for the title lookup; `macs`: the Macs the phone has paired with (it keeps only their boxes)
 *   server → page  jester/phone-do { id, block, kind, args, timeoutMs } → the app runs it →
 *   page → server  jester/phone-did { id, code, out, err, retry? }   only the page asked may answer its id; `retry`:
 *                  it couldn't reach the thing (out of range, Bluetooth off), so the next that can runs it; with any
 *                  exit code (lights.py's `status --json` says "Out of range" and exits 0)
 *   server → page  jester/phone-keep { block, kind, version, box, mac, sig }   the block's shared files, sealed for it
 *                  and signed by the Mac it's paired with (phone-pair.js), which the app checks before it keeps it. The
 *                  plaintext carries the block's checked manifest beside its files (step 3), so the phone can match his
 *                  words to a control itself with the server down, from what the Mac signed (an older app ignores it)
 *   server → page  jester/phone-scripts { scenes }   the scenes, as he knows them now: as a phone says what it can do,
 *                  and whenever the scripts change. Unsigned: a scene only names block controls, which still run by
 *                  the signed manifest's own arguments
 * A page that goes answers what it was asked with nothing, and the step goes to the next that can run it.
 *
 * The phone's own features (step 3, the user's choice 2026-12-18: flashlight, brightness, apps, Shortcuts, contacts,
 * text and call drafts, music, Reminders and Calendar; phone-uses.js), asked for by his brain (mcp/tools.js use_phone):
 *   page → server  jester/phone-hands { …, uses: ['flashlight', …] }   the ops the app can do now
 *   server → page  jester/phone-use { id, op, args, timeoutMs }   to the phone talked to, if it lists the op; else the
 *                  one used last that does
 *   page → server  jester/phone-used { id, ok, text, data? }   only the page asked may answer its id
 *
 * Any app on the phone, worked by touch (step 4, the user's choices 2026-12-20: his brain here decides each tap;
 * agent/phone-loop.js), through the helper the app runs during a task (iCTRL's runner):
 *   page → server  jester/phone-hands { …, helper: {installed, paired} }   whether the helper's on the phone, and paired
 *   server → page  jester/phone-task { task, caption }   a task begun (phone-tasks.js open): the app starts its helper
 *                  and polls POST /phone-task for the task's commands from then on, page or no page
 *   page → server  jester/phone-tasked { task, ok, why? }   at once: whether it took it; only the page told may answer
 *
 * Where a step runs (runRouted), the first that fits: the phone being talked to, if it can; the Mac that has it, as
 * ever (consecutive steps for it go in one 'scripts-run', as before); another phone that can, the one used last first;
 * else nothing, and today's words for no Mac. A phone that doesn't answer is passed over for the next, and one that
 * says it needs the Mac (a projector it can't wake) for the Mac, if it's there. A Mac that goes before it answers
 * isn't followed by a phone running the same steps again: it may already have run them.
 *
 * The files a phone needs (the Roku's address, the lights' mesh key) are the Mac's, sealed there for that phone alone,
 * and only once the two are paired (phone-pair.js; the pairing is relayed through here, see createPhoneHands): this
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
import os from 'node:os';
import path from 'node:path';
import { checkSeal, sealFor as sealOne, versionOf } from './phone-seal.js';
import { MANIFEST_FILE, PHONE_KINDS, PHONE_SHARE_BYTES, shareOf, stepArgs } from './script-manifest.js';
import { allOutcome, runStepWith, sceneOutcome, stateIn } from './scripts.js';
import { deviceName } from './device-location.js';
import { PHONE_USES, USE_MS } from './phone-uses.js';

/** A message from his worker, as a page's listener expects one (as device-location.js sends where-ask). */
const SENDER = Object.freeze({ id: 'jester-desktop', url: 'jester://ext/_desktop/worker' });
/** A phone's id, as web/shim.js makes it: the device id its page keeps. */
const PHONE_ID = /^[A-Za-z0-9_-]{8,64}$/;
const BLOCK_ID = /^[a-z0-9][a-z0-9-]{0,63}$/;
const VERB = /^[a-z][a-z0-9-]{0,31}$/;
const VERSION = /^[0-9a-f]{16}$/;
const BASE64 = /^[A-Za-z0-9+/]+={0,2}$/;
/** A Mac's signature on a box: 64 bytes (raw r‖s), base64. */
const SIG = /^[A-Za-z0-9+/]{86}==$/;
/** A Roku app's id, as /query/apps gives it ("2285", "tvinput.hdmi1"), and at most this many of them. */
const APP_ID = /^[A-Za-z0-9_.:-]{1,40}$/;
const MOST_APPS = 400;
/** Pairing asked of a phone at most this often while it's unanswered, and not for this long after "Not now". */
const ASK_AGAIN_MS = 10 * 60_000;
const LATER_PAIR_MS = 24 * 3600_000;
/** Pairing asks remembered (phone and Mac), at most this many: a page can name any Mac id it likes. */
const MOST_ASKS = 64;
/** The Macs a phone says it's paired with, at most this many (Sealed.swift keeps one pin per Mac). */
const MOST_MACS = 16;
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
/** A phone's answer to a use (jester/phone-used): its words at most this long, and what it found at most this big. */
const MOST_USE_TEXT = 2000;
const MOST_USE_DATA = 16 * 1024;
/** Scenes sent to a phone: at most this many (scripts.js MOST_SCENES is less). */
const MOST_PHONE_SCENES = 64;
/** Said when no page of his iPhone app is open to do it (the app's page is its only way in while it's in front). */
export const NO_PHONE = 'Your iPhone’s Jester app isn’t open.';
/** A task begun on a phone: how long its page has to say it took it (it answers at once), and the most of its caption. */
const TASKED_MS = 8_000;
const CAPTION_MOST = 80;
/** Said when no page of his app is open to begin a task on the phone with. */
export const NO_PHONE_TASK = 'Jester’s app on your iPhone isn’t open, so I can’t work the phone from here: open it there and ask me again.';
/** A title looked up for a phone: found, kept six hours; not found, ten minutes (it may be added, or said better). */
const WATCH_KEEP_MS = 6 * 3600_000;
const WATCH_MISS_MS = 10 * 60_000;
const MOST_WATCHES = 64;
/** A Mac's scripts changed: its boxes are sealed again this long after, once for all the changes meanwhile. */
const LATER_MS = 15_000;
/** On the Mac: its shared files looked at this often, and this soon after its scripts change (createShareWatch). */
const SHARE_CHECK_MS = 60_000;
const SHARE_SOON_MS = 2_000;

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
 * A block's shared files as they're read on the Mac: each by its name for the phone, from the folder (a plain file
 * directly in it: a link out of it isn't followed) or from where `from` says (an absolute path or one in the home
 * folder, read through its links, which must end at a plain file). Each at most 64 KB. `at` is when the newest last
 * changed. Null when none could be read.
 * @returns {{files:Object<string,string>, at:number}|null}
 */
export function sharedFiles(block, { fs = nodeFs, home = os.homedir(), log = () => undefined } = {}) {
  let folder;
  try {
    folder = fs.realpathSync(block.folder);
  } catch (err) {
    log(`phone hands: ${block.id}’s folder can’t be read (${err.code || err.message})`);
    return null;
  }
  const files = {};
  let at = 0;
  for (const item of block.manifest?.phone?.share || []) {
    const share = shareOf(item);
    if (!share || Object.hasOwn(files, share.as)) continue;
    const named = share.from ? `${share.as} (${share.from})` : share.as;
    try {
      let real;
      if (share.from) {
        const given = share.from.startsWith('~/') ? path.join(home, share.from.slice(2)) : share.from;
        if (!path.isAbsolute(given)) continue;
        real = fs.realpathSync(given);
      } else {
        real = fs.realpathSync(path.join(folder, share.as));
        if (path.dirname(real) !== folder) {
          log(`phone hands: ${block.id}’s ${share.as} isn’t in its folder, so it isn’t shared`);
          continue;
        }
      }
      const stat = fs.statSync(real);
      if (!stat.isFile() || stat.size > PHONE_SHARE_BYTES) {
        log(`phone hands: ${block.id}’s ${named} ${stat.isFile() ? 'is over 64 KB' : 'isn’t a file'}, so it isn’t shared`);
        continue;
      }
      const text = fs.readFileSync(real, 'utf8');
      // Read whole, and still small: it may have grown between the look and the read.
      if (Buffer.byteLength(text, 'utf8') > PHONE_SHARE_BYTES) {
        log(`phone hands: ${block.id}’s ${named} is over 64 KB, so it isn’t shared`);
        continue;
      }
      files[share.as] = text;
      at = Math.max(at, Math.round(stat.mtimeMs));
    } catch (err) {
      log(`phone hands: ${block.id}’s ${named} can’t be read (${err.code || err.message})`);
    }
  }
  return Object.keys(files).length ? { files, at } : null;
}

/** When a block's jester.json last changed, or 0 when that can't be read (then its shared files' time alone counts). */
function manifestAt(block, { fs = nodeFs } = {}) {
  try {
    const stat = fs.statSync(path.join(block.folder, MANIFEST_FILE));
    return stat.isFile() ? Math.round(stat.mtimeMs) : 0;
  } catch {
    return 0;
  }
}

/**
 * What's sealed of a block: the plaintext the spec names, and its version. Null when it shares nothing readable.
 * `manifest`: the block's checked jester.json (step 3), for the phone to match his words to its controls with the
 * server down. Inside the box, so the Mac's signature covers it and the server can't change it, and the version
 * changes with it, so an edited manifest reaches the phone as edited files do. A phone from before ignores it.
 * `at` is the latest of its shared files' times and its jester.json's: with the manifest inside, a box from before
 * a manifest-only edit must be older than the one after, or his server could hand the phone the old phrases again
 * and it would take them (Sealed.swift refuses only a box older than the one it holds).
 */
function plaintextOf(block, options) {
  const phone = block?.manifest?.phone;
  if (!phone?.share?.length || !PHONE_KINDS.includes(phone.kind) || !BLOCK_ID.test(String(block.id))) return null;
  const shared = sharedFiles(block, options);
  if (!shared) return null;
  const at = Math.max(shared.at, manifestAt(block, options));
  const plaintext = JSON.stringify({ v: 1, block: block.id, kind: phone.kind, files: shared.files, manifest: block.manifest, at });
  return { plaintext, version: versionOf(plaintext), kind: phone.kind };
}

/**
 * Each block's shared files' version as they are now (sealBoxes' `versions`), for the Mac to see they've changed
 * since it last sealed them (createShareWatch).
 * @returns {Object<string,string>}
 */
export function sharedVersions(blocks, options = {}) {
  const out = {};
  for (const block of Array.isArray(blocks) ? blocks : []) {
    const made = plaintextOf(block, { ...options, log: () => undefined });
    if (made) out[block.id] = made.version;
  }
  return out;
}

/**
 * The boxes asked of a Mac ('seal-for', main.js): each of its blocks that shares files with a phone, read (sharedFiles)
 * and sealed (phone-seal.js) for each phone asked that's paired with this Mac (phone-pair.js): pinned here, with the
 * very key the server gave. Each box is signed with this Mac's key, so the phone opens only what this Mac sealed.
 * The plaintext's `at` is when its files or its jester.json last changed, not now, so the same files make the same
 * version, and a phone isn't sent a box it already has each time it's asked.
 *
 * `unpaired`: phones asked that aren't pinned here (the server asks them to pair); `changed`: pinned, but the server
 * gave another key (nothing's sealed for it, and it's logged). `versions`: each sharing block whose files could be
 * read, by version, sealed for a phone or not: what the Mac's share watch compares with from then on (a block left
 * out, its files unreadable now, is told of once they can be read).
 * @param {{phones:{id:string, seal:string}[], blocks:{id:string, folder:string, manifest:object}[], pins?:Object<string,{seal:string}>, sign?:(fields:object) => string, seal?:Function, fs?:typeof nodeFs, home?:string, log?:Function}} job
 * @returns {{boxes:{phone:string, block:string, kind:string, version:string, box:string, sig:string}[], unpaired:string[], changed:string[], versions:Object<string,string>}}
 */
export function sealBoxes({ phones, blocks, pins = {}, sign = null, seal = sealOne, fs = nodeFs, home = os.homedir(), log = () => undefined }) {
  const out = { boxes: [], unpaired: [], changed: [], versions: {} };
  // A Mac with nothing to share has no phone to pair with, either.
  const sharing = (Array.isArray(blocks) ? blocks : []).filter((block) => block?.manifest?.phone?.share?.length && PHONE_KINDS.includes(block.manifest.phone.kind));
  if (!sharing.length) return out;
  const asked = (Array.isArray(phones) ? phones : []).slice(0, MOST_PHONES).filter((phone) => typeof phone?.id === 'string' && PHONE_ID.test(phone.id) && checkSeal(phone.seal));
  const paired = [];
  // Read whether or not any phone is paired, for the share watch; quietly when nothing's sealed with them.
  const quiet = () => undefined;
  const made = new Map();
  for (const phone of asked) {
    const pin = pins && Object.hasOwn(pins, phone.id) ? pins[phone.id] : null;
    if (!pin) out.unpaired.push(phone.id);
    else if (pin.seal !== phone.seal) {
      out.changed.push(phone.id);
      log(`phone hands: ${pin.name || phone.id} offered a key it wasn’t paired with`);
    } else paired.push(phone);
  }
  const sealing = paired.length && typeof sign === 'function';
  for (const block of sharing) {
    const one = plaintextOf(block, { fs, home, log: sealing ? log : quiet });
    if (!one) continue;
    made.set(block, one);
    out.versions[block.id] = one.version;
  }
  if (!sealing) {
    if (paired.length) log('phone hands: nothing sealed: this Mac can’t sign boxes');
    if (out.unpaired.length) log(`phone hands: ${out.unpaired.length} phone${out.unpaired.length === 1 ? ' isn’t' : 's aren’t'} paired with this Mac`);
    return out;
  }
  for (const [block, plain] of made) {
    for (const one of paired) {
      try {
        const { version, box } = seal({ phoneId: one.id, seal: one.seal, block: block.id, kind: plain.kind, plaintext: plain.plaintext });
        const sig = sign({ phoneId: one.id, block: block.id, kind: plain.kind, version, box });
        out.boxes.push({ phone: one.id, block: block.id, kind: plain.kind, version, box, sig });
      } catch (err) {
        log(`phone hands: ${block.id} couldn’t be sealed for a phone (${err.message})`);
      }
    }
  }
  log(`phone hands: sealed ${out.boxes.length} box${out.boxes.length === 1 ? '' : 'es'} for ${paired.length} paired phone${paired.length === 1 ? '' : 's'}${out.unpaired.length ? `; ${out.unpaired.length} not paired` : ''}`);
  return out;
}

/**
 * On the Mac: its shared files looked at every minute (and soon after its scripts change), and the server told
 * (`notify`, a 'phone-boxes' frame) when any differs from what was last sealed, so a file edited alone (the lights'
 * config.json, the projector's address) reaches the phone without anything else changing. Compared both ways: a
 * block whose files couldn't be read when it was sealed (a `from` file not made yet) is told of once they can be, and
 * one whose files went is told of too.
 */
export function createShareWatch({ blocks, notify, fs = nodeFs, home = os.homedir(), everyMs = SHARE_CHECK_MS, soonMs = SHARE_SOON_MS, log = () => undefined }) {
  let sealed = null;
  let told = '';
  let timer = null;
  let soon = null;
  function check() {
    if (!sealed) return false;
    let now;
    try {
      now = sharedVersions(blocks(), { fs, home });
    } catch (err) {
      log('phone hands: the shared files couldn’t be looked at:', err.message);
      return false;
    }
    const differs = [...new Set([...Object.keys(sealed), ...Object.keys(now)])].filter((block) => now[block] !== sealed[block]);
    if (!differs.length) return false;
    const key = JSON.stringify(now);
    if (key === told) return false;
    told = key;
    log(`phone hands: ${differs.join(', ')}’s shared files changed; the server is told`);
    notify();
    return true;
  }
  return {
    /** What was just sealed (sealBoxes' `versions`): what's compared from now on. */
    sealed(versions) {
      if (!versions || typeof versions !== 'object') return;
      sealed = { ...versions };
      told = '';
    },
    check,
    /** A check a moment from now, once for any number of asks meanwhile (the scripts changing). */
    soon() {
      if (soon) return;
      soon = setTimeout(() => {
        soon = null;
        check();
      }, soonMs);
      soon.unref?.();
    },
    start() {
      if (timer) return;
      timer = setInterval(check, everyMs);
      timer.unref?.();
    },
    stop() {
      clearInterval(timer);
      clearTimeout(soon);
      timer = null;
      soon = null;
    }
  };
}

/**
 * His phones' hands, on the server.
 *
 * Pairing (phone-pair.js) goes through here and is only relayed: when a Mac says a phone that told its key here isn't
 * paired with it, that phone's page is asked (jester/phone-pair 'ask', at most every ten minutes, and not for a day
 * after "Not now"); the app's own sheet answers, and its 'start' and 'reveal' go to that Mac (hands op 'pair') and the
 * Mac's key and nonce back ('mac'). The codes are compared on the two screens, never here. A Mac that pairs says so
 * ('phone-paired', remote-hands.js), and its boxes are asked for again.
 *
 * Each side pins on its own Matches, so one can pin while the other didn't (the phone's Cancel, the app closed with
 * its code up). The phone says which Macs it's paired with (`macs` in jester/phone-hands): a Mac that seals it boxes
 * (it pinned the phone) that the phone hasn't pinned is asked about again, as an unpaired one is, and its boxes wait
 * here until the phone has (it would only refuse them). Several Macs to pair with are asked about in turn, one
 * question at a time per phone.
 *
 *   server → page  jester/phone-pair { step: 'ask', mac: {id, name} }
 *   page → server  jester/phone-pair { step: 'later', mac } | { step: 'start', mac, seal, commit }
 *   server → page  jester/phone-pair { step: 'mac', mac: {id, name}, sign, nonce }
 *   page → server  jester/phone-pair { step: 'reveal', mac, nonce }
 *   server → page  jester/phone-pair { step: 'failed', mac, why } | { step: 'done', mac, paired }   for the app to show
 *
 * @param {object} deps
 * @param {string} [deps.file]  where the phones' keys and boxes are kept (none: in memory only)
 * @param {() => object|null} [deps.talking]  the page being talked through (web-gateway.js voiceClient)
 * @param {(phones:{id:string, seal:string}[]) => Promise<object[]|{boxes:object[], unpaired?:{phone:string, mac:{id:string, name:string}}[]}>} [deps.seal]
 *   the Mac asked to seal boxes for these phones (remote-hands.js sealFor): [{phone, block, kind, version, box, mac, sig}],
 *   or that as `boxes` with the phones a Mac said aren't paired with it
 * @param {(macId:string, args:object) => Promise<object>} [deps.pair]  hands op 'pair' asked of that Mac (remote-hands.js pair)
 * @param {(words:string, options?:{installed?:string[]}) => Promise<object>} [deps.resolveWatch]  the title lookup
 *   (roku-content.js's, by default), given the projector's apps when the phone said them
 * @param {() => object[]|null} [deps.scenes]  the scenes as his brain here knows them now (remote-hands.js scriptScenes),
 *   for the phone to keep (jester/phone-scripts); null while none are known, when nothing's sent
 * @param {ReturnType<import('./phone-tasks.js').createPhoneTasks>|null} [deps.tasks]  tasks on the phone (startTask)
 */
export function createPhoneHands({ file = '', fs = nodeFs, talking = () => null, seal = null, pair = null, resolveWatch = null, scenes = () => null, tasks = null, log = () => undefined, now = Date.now, graceMs = GRACE_MS, taskedMs = TASKED_MS } = {}) {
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
  /** Pairing asked of a phone, by `${phoneId}|${macId}`: { at, laterUntil }; the oldest first (MOST_ASKS). */
  const asks = new Map();
  /** Each phone the Macs last said isn't paired with them: phoneId → [{id, name}] of those Macs. */
  let unpairedBy = new Map();
  /** The Macs that answered the last seal-for, by id → name: the ones there now, to pair with. */
  let lastMacs = new Map();

  if (file) {
    try {
      const read = JSON.parse(fs.readFileSync(file, 'utf8'));
      for (const [id, phone] of Object.entries(read?.phones || {}).slice(0, MOST_PHONES)) {
        if (!PHONE_ID.test(id) || !checkSeal(phone?.seal)) continue;
        const boxes = {};
        // A box from before pairing (unsigned) is let go: the phone refuses it, and the paired Mac seals it again.
        for (const [block, box] of Object.entries(phone.boxes || {})) if (goodBox(block, box)) boxes[block] = { kind: box.kind, version: box.version, box: box.box, mac: box.mac, sig: box.sig, at: Number(box.at) || 0 };
        kept[id] = { seal: phone.seal, boxes, at: Number(phone.at) || 0 };
      }
    } catch (err) {
      if (err.code !== 'ENOENT') log('phone hands: the phones’ boxes couldn’t be read:', err.message);
    }
  }

  /** A box as it's kept and sent: a block, a kind the server knows, a version, the ciphertext, and its Mac's signature. */
  function goodBox(block, box) {
    return BLOCK_ID.test(String(block)) && PHONE_KINDS.includes(box?.kind) && VERSION.test(String(box?.version)) && typeof box?.box === 'string' && box.box.length <= MOST_BOX && BASE64.test(box.box)
      && PHONE_ID.test(String(box?.mac ?? '')) && SIG.test(String(box?.sig ?? ''));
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

  /**
   * Each box this phone doesn't hold yet (and wasn't just sent on this connection), sent to its page. One from a Mac
   * the phone says it isn't paired with waits: it would be refused, and it's sent once the phone says it is (told).
   */
  function deliver(entry) {
    const boxes = kept[entry.id]?.boxes || {};
    for (const [block, box] of Object.entries(boxes)) {
      if (entry.macs && !entry.macs.includes(box.mac)) continue;
      if (entry.held[block] === box.version || entry.sent[block] === box.version) continue;
      entry.sent[block] = box.version;
      entry.client.message({ type: 'jester/phone-keep', block, kind: box.kind, version: box.version, box: box.box, mac: box.mac, sig: box.sig }, SENDER);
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
      if (before?.version === item.version && before.kind === item.kind && before.mac === item.mac) continue;
      phone.boxes[item.block] = { kind: item.kind, version: item.version, box: item.box, mac: item.mac, sig: item.sig, at: now() };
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
        let got = [];
        try {
          got = await seal(seals());
        } catch (err) {
          log('phone hands: the Mac didn’t seal boxes:', err.message);
        }
        // An answer from before pairing is the boxes alone; one since says which phones aren't paired, too.
        const answer = Array.isArray(got) ? { boxes: got } : got && typeof got === 'object' ? got : {};
        if (Array.isArray(answer.macs)) {
          lastMacs = new Map(answer.macs.slice(0, MOST_PHONES).filter((mac) => PHONE_ID.test(String(mac?.id ?? ''))).map((mac) => [mac.id, clip(mac.name, 60) || 'your Mac']));
        }
        total += takeBoxes(answer.boxes);
        askToPair(Array.isArray(answer.unpaired) ? answer.unpaired : null);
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

  /**
   * The phones the Macs said aren't paired with them (null: the same as before), asked to pair, each that has a page
   * here: once every ten minutes while it's unanswered, and not for a day after it said "Not now".
   */
  function askToPair(list) {
    if (list) {
      const next = new Map();
      for (const item of list.slice(0, MOST_PHONES * 4)) {
        const phone = String(item?.phone ?? '');
        const mac = { id: String(item?.mac?.id ?? ''), name: clip(item?.mac?.name, 60) || 'your Mac' };
        if (!PHONE_ID.test(phone) || !PHONE_ID.test(mac.id) || !kept[phone]) continue;
        const macs = next.get(phone) || [];
        if (!macs.some((one) => one.id === mac.id)) macs.push(mac);
        next.set(phone, macs);
      }
      unpairedBy = next;
    }
    for (const entry of pages.values()) askOne(entry);
  }

  /**
   * The Macs this phone is to pair with: those that said it isn't paired with them, and those that pinned it (they
   * seal it boxes) when the phone says it hasn't pinned them, among the Macs there now.
   */
  function toPair(entry) {
    const out = [...(unpairedBy.get(entry.id) || [])];
    if (Array.isArray(entry.macs)) {
      for (const box of Object.values(kept[entry.id]?.boxes || {})) {
        if (entry.macs.includes(box.mac) || !lastMacs.has(box.mac) || out.some((mac) => mac.id === box.mac)) continue;
        out.push({ id: box.mac, name: lastMacs.get(box.mac) });
      }
    }
    return out;
  }

  /** A pairing ask remembered, the newest last; those that no longer hold anything back let go, and the oldest past MOST_ASKS. */
  function noteAsk(key, value) {
    asks.delete(key);
    for (const [other, was] of asks) if ((was.laterUntil || 0) <= now() && now() - (was.at || 0) >= ASK_AGAIN_MS) asks.delete(other);
    asks.set(key, value);
    while (asks.size > MOST_ASKS) asks.delete(asks.keys().next().value);
  }

  /**
   * One question to a phone at a time: none while one asked in the last ten minutes is unanswered, and of the Macs to
   * pair with, the one asked about longest ago (so a "Not now" to one doesn't keep it from being asked about another).
   */
  function askOne(entry) {
    if (!entry.id) return;
    const mine = [...asks].filter(([key]) => key.startsWith(`${entry.id}|`));
    if (mine.some(([, was]) => !was.answered && now() - (was.at || 0) < ASK_AGAIN_MS)) return;
    const due = toPair(entry)
      .map((mac) => ({ mac, was: asks.get(`${entry.id}|${mac.id}`) || {} }))
      .filter(({ was }) => (was.laterUntil || 0) <= now() && !(was.at && now() - was.at < ASK_AGAIN_MS))
      .sort((a, b) => (a.was.at || 0) - (b.was.at || 0));
    if (!due.length) return;
    const { mac, was } = due[0];
    noteAsk(`${entry.id}|${mac.id}`, { at: now(), laterUntil: was.laterUntil || 0 });
    entry.client.message({ type: 'jester/phone-pair', step: 'ask', mac: { id: mac.id, name: mac.name } }, SENDER);
    log(`phone pair: ${entry.name} asked to pair with ${mac.name}`);
  }

  /** Tells the app how a pairing it began went, when it didn't (`why`) or when the Mac's dialog was answered. */
  const tellPair = (entry, frame) => pages.has(entry.client) && entry.client.message({ type: 'jester/phone-pair', ...frame }, SENDER);

  /**
   * A page's part of pairing (jester/phone-pair): "Not now" kept, a start or a reveal relayed to the Mac it names, and
   * the Mac's key and nonce relayed back. Only his app's page, for the key it told here; nothing's judged here.
   */
  function pairFrom(client, message) {
    const entry = pages.get(client);
    const macId = String(message?.mac?.id ?? '');
    if (!entry?.id || !PHONE_ID.test(macId)) return false;
    const key = `${entry.id}|${macId}`;
    const known = toPair(entry).find((one) => one.id === macId);
    const mac = { id: macId, name: known?.name || clip(message?.mac?.name, 60) || 'your Mac' };
    const relay = async (args, then) => {
      let got = null;
      try {
        got = pair ? await pair(macId, args) : null;
      } catch (err) {
        got = { refused: true, why: /no_mac|isn’t connected/i.test(`${err.code} ${err.message}`) ? 'That Mac isn’t connected now.' : 'That Mac didn’t answer.' };
      }
      if (!got || got.refused || typeof got !== 'object') {
        const why = clip(got?.why, 200) || 'That Mac couldn’t pair.';
        log(`phone pair: ${entry.name}’s ${args.step} wasn’t taken by ${mac.name}: ${why}`);
        return tellPair(entry, { step: 'failed', mac, why });
      }
      then(got);
    };
    switch (message?.step) {
      case 'later':
        // Only for a Mac it was asked about: anything else would be remembered for nothing.
        if (!known && !asks.has(key)) return false;
        noteAsk(key, { at: now(), laterUntil: now() + LATER_PAIR_MS, answered: true });
        log(`phone pair: ${entry.name} said not now to pairing with ${mac.name}`);
        return true;
      case 'start': {
        const commit = BASE64.test(String(message.commit ?? '')) ? Buffer.from(message.commit, 'base64') : null;
        // The key it told here, the one the Mac would be asked to seal for: anything else would pair nothing usable.
        if (!checkSeal(message.seal) || kept[entry.id]?.seal !== message.seal || commit?.length !== 32) return false;
        noteAsk(key, { at: now(), laterUntil: 0, answered: true });
        void relay({ step: 'start', phone: { id: entry.id, name: entry.name }, seal: message.seal, commit: message.commit }, (got) => {
          if (typeof got.sign !== 'string' || typeof got.nonce !== 'string') return tellPair(entry, { step: 'failed', mac, why: 'That Mac didn’t answer as one that pairs.' });
          tellPair(entry, { step: 'mac', mac: { id: macId, name: clip(got.name, 60) || mac.name }, sign: got.sign, nonce: got.nonce });
        });
        return true;
      }
      case 'reveal': {
        const nonce = BASE64.test(String(message.nonce ?? '')) ? Buffer.from(message.nonce, 'base64') : null;
        if (nonce?.length !== 32) return false;
        void relay({ step: 'reveal', phone: { id: entry.id }, nonce: message.nonce }, () => log(`phone pair: ${mac.name} is showing its code for ${entry.name}`));
        return true;
      }
      default:
        return false;
    }
  }

  /**
   * A Mac's dialog answered ('phone-paired', remote-hands.js): paired, its boxes are asked for now; the app's told
   * either way.
   */
  function paired(phoneId, yes, mac = {}) {
    const id = String(phoneId ?? '');
    if (!PHONE_ID.test(id)) return false;
    const macId = String(mac.id ?? '');
    for (const entry of pages.values()) if (entry.id === id) tellPair(entry, { step: 'done', mac: { id: macId, name: clip(mac.name, 60) || 'your Mac' }, paired: yes === true });
    log(`phone pair: ${clip(mac.name, 60) || 'the Mac'} ${yes === true ? 'paired with' : 'didn’t pair with'} a phone`);
    if (yes !== true) return true;
    const rest = (unpairedBy.get(id) || []).filter((one) => one.id !== macId);
    if (rest.length) unpairedBy.set(id, rest);
    else unpairedBy.delete(id);
    asks.delete(`${id}|${macId}`);
    void boxesSoon();
    return true;
  }

  /**
   * The scenes as they're known now, sent to a phone that doesn't have them yet (jester/phone-scripts). Only the parts
   * a scene is (its id, name, askFirst and steps), so nothing the Mac read of a block's state goes with it.
   */
  function scenesTo(entry) {
    let known = null;
    try {
      known = scenes();
    } catch (err) {
      log('phone hands: the scenes couldn’t be read:', err.message);
    }
    if (!Array.isArray(known)) return false;
    const list = known.slice(0, MOST_PHONE_SCENES).filter((scene) => scene && typeof scene.id === 'string' && Array.isArray(scene.steps)).map((scene) => ({
      id: scene.id,
      name: String(scene.name ?? ''),
      askFirst: scene.askFirst === true,
      steps: scene.steps.filter((step) => step && typeof step.script === 'string' && typeof step.control === 'string').map((step) => ({ script: step.script, control: step.control, ...(['string', 'number'].includes(typeof step.value) ? { value: step.value } : {}), ...(typeof step.aim === 'string' && step.aim ? { aim: step.aim } : {}) }))
    }));
    const key = JSON.stringify(list);
    if (entry.scenesSent === key) return false;
    entry.scenesSent = key;
    entry.client.message({ type: 'jester/phone-scripts', scenes: list }, SENDER);
    log(`phone hands: ${list.length} scene${list.length === 1 ? '' : 's'} sent to ${entry.name}`);
    return true;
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
    // The projector's apps as the phone last read them (its /query/apps), for the title lookup (argsFor).
    const apps = {};
    for (const [block, list] of Object.entries(message?.apps && typeof message.apps === 'object' && !Array.isArray(message.apps) ? message.apps : {}).slice(0, MOST_HELD)) {
      if (!BLOCK_ID.test(block) || !Array.isArray(list)) continue;
      apps[block] = list.slice(0, MOST_APPS).map((app) => ({ id: clip(app?.id, 40), name: clip(app?.name, 80) })).filter((app) => APP_ID.test(app.id));
    }
    // The Macs the phone has paired with (it keeps only their boxes); an app from before it said them: unknown (null).
    const macs = Array.isArray(message?.macs) ? [...new Set(message.macs.filter((mac) => typeof mac === 'string' && PHONE_ID.test(mac)))].slice(0, MOST_MACS).sort() : null;
    const id = PHONE_ID.test(String(client.device?.id ?? '')) ? client.device.id : '';
    const key = checkSeal(message?.seal) ? message.seal : '';
    // The phone's own features it can do now (phone-uses.js): apart from the kinds, as they need no box or block.
    const uses = Array.isArray(message?.uses) ? PHONE_USES.filter((op) => message.uses.includes(op)) : [];
    // Whether the helper that works its other apps is on the phone, and paired with it (step 4).
    const helper = { installed: message?.helper?.installed === true, paired: message?.helper?.paired === true };
    const before = pages.get(client);
    const entry = { client, id, name: nameOf(client), kinds, held, apps, macs, uses, helper, since: before?.since || now(), sent: before?.sent || {}, scenesSent: before?.scenesSent ?? null };
    // Paired with another Mac since (its Matches tapped after the box came, and was refused): what was sent goes again.
    if (before && JSON.stringify(before.macs) !== JSON.stringify(macs)) entry.sent = {};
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
    log(`phone hands: ${entry.name} can run ${can}; holds ${Object.keys(held).join(', ') || 'nothing'}${uses.length ? `; can use ${uses.join(', ')}` : ''}${helper.installed ? `; helper ${helper.paired ? 'paired' : 'not paired'}` : ''}`);
    if (id && key) {
      deliver(entry);
      askOne(entry);
    }
    scenesTo(entry);
    if (ask) void boxesSoon();
    return true;
  }

  /** A phone's answer to a step (jester/phone-did): only the page that was asked answers its own id. */
  function did(client, message) {
    const id = String(message?.id ?? '');
    const entry = waiting.get(id);
    if (!entry || entry.client !== client || entry.use || entry.task) return false;
    waiting.delete(id);
    clearTimeout(entry.timer);
    const code = Number.isInteger(message.code) ? message.code : 1;
    const text = (value) => (typeof value === 'string' ? value.slice(0, MOST_OUTPUT) : '');
    // `retry`: it couldn't reach the thing (the lights out of Bluetooth range, Bluetooth off): the next that can runs it.
    // With any exit: lights.py's `status --json` heard nothing and says "Out of range", exiting 0.
    entry.resolve({ code, out: text(message.out), err: text(message.err), ...(message.retry === true ? { retry: true } : {}) });
    return true;
  }

  /**
   * A phone's answer to a use (jester/phone-used): only the page that was asked answers its own id, and only a use's.
   * Its words and what it found are the phone's: plain, and kept short.
   */
  function used(client, message) {
    const id = String(message?.id ?? '');
    const entry = waiting.get(id);
    if (!entry || entry.client !== client || !entry.use || entry.task) return false;
    waiting.delete(id);
    clearTimeout(entry.timer);
    let data = null;
    if (message.data && typeof message.data === 'object') {
      try {
        const json = JSON.stringify(message.data);
        if (json.length <= MOST_USE_DATA) data = JSON.parse(json);
      } catch {
        data = null;
      }
    }
    const text = typeof message.text === 'string' ? message.text.replace(/\s+/g, ' ').trim().slice(0, MOST_USE_TEXT) : '';
    entry.resolve({ ok: message.ok === true, text, ...(data ? { data } : {}) });
    return true;
  }

  /**
   * A page's answer to a task begun (jester/phone-tasked): only the page told it, for that task. A task already going
   * isn't the page's to end: the app's own side polls for it, page or no page.
   */
  function tasked(client, message) {
    const task = String(message?.task ?? '');
    const entry = waiting.get(`task-${task}`);
    if (!entry || entry.client !== client || !entry.task) return false;
    waiting.delete(`task-${task}`);
    clearTimeout(entry.timer);
    entry.resolve({ ok: message.ok === true, why: typeof message.why === 'string' ? message.why.replace(/\s+/g, ' ').trim().slice(0, 200) : '' });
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
   * The phone a task would be worked on (step 4): one whose helper is on it, the one talked to (or the chat's device)
   * first, then the one used last; failing that, the one talked to or used last, to say why it can't.
   */
  function taskPhone(device = '') {
    const talked = talking();
    const mine = (entry) => entry.client === talked || (!!device && entry.id === device);
    return [...pages.values()].sort((a, b) => Number(b.helper?.installed === true) - Number(a.helper?.installed === true) || Number(mine(b)) - Number(mine(a)) || activity(b) - activity(a))[0] || null;
  }

  /**
   * A task on the phone begun (step 4): opened here (phone-tasks.js), and the phone's page told to start the helper and
   * poll for it. Its session is the loop's (agent/phone-loop.js); null, why not, in words to say. `signal`: the task
   * called off ("stop", or Stop on its card) while the page is still being asked (up to taskedMs): it's over then, and
   * never begun (`cancelled`), whatever the page says after (the review, 2026-12-20).
   * @param {{caption?:string, device?:string, signal?:AbortSignal}} request
   * @returns {Promise<{ok:true, session:object, by:string}|{ok:false, text:string, cancelled?:true}>}
   */
  async function startTask({ caption = '', device = '', signal = null } = {}) {
    if (signal?.aborted) return { ok: false, text: '', cancelled: true };
    const entry = taskPhone(device);
    if (!entry || !tasks) return { ok: false, text: NO_PHONE_TASK };
    const session = tasks.open({ caption: clip(caption, CAPTION_MOST), phone: entry.id });
    const id = `task-${session.id}`;
    let calledOff = null;
    const answer = await new Promise((resolve) => {
      const timer = setTimeout(() => {
        waiting.delete(id);
        signal?.removeEventListener?.('abort', calledOff);
        resolve(null);
      }, taskedMs);
      timer.unref?.();
      calledOff = () => {
        if (!waiting.has(id)) return;
        waiting.delete(id);
        clearTimeout(timer);
        resolve({ cancelled: true });
      };
      waiting.set(id, { resolve: (got) => (signal?.removeEventListener?.('abort', calledOff), resolve(got)), timer, client: entry.client, task: true });
      signal?.addEventListener?.('abort', calledOff, { once: true });
      entry.client.message({ type: 'jester/phone-task', task: session.id, caption: session.caption }, SENDER);
    });
    // Called off while it was being begun, or as the page's answer came: over, and the app told so at its first poll.
    if (answer?.cancelled || signal?.aborted) {
      session.stop();
      log(`phone hands: task ${session.id.slice(0, 6)} called off before it began`);
      return { ok: false, text: '', cancelled: true };
    }
    if (!answer?.ok) {
      session.end();
      log(`phone hands: ${entry.name} didn’t take task ${session.id.slice(0, 6)}${answer ? '' : ' (no answer)'}`);
      const named = `${entry.name.charAt(0).toUpperCase()}${entry.name.slice(1)}`;
      return { ok: false, text: answer?.why || (answer ? 'Jester on your phone couldn’t start that.' : `${named} didn’t answer: the Jester app may have been closed or put away.`) };
    }
    log(`phone hands: task ${session.id.slice(0, 6)} → ${entry.name}`);
    return { ok: true, session, by: entry.name };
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

  /**
   * The phone pages that can do this op, the one being talked to first (by the gateway's voice client, or the device
   * the user's on: `device`), then the one used last.
   */
  function usable(op, device = '') {
    const talked = talking();
    return [...pages.values()]
      .filter((entry) => entry.uses.includes(op))
      .sort((a, b) => Number(b.client === talked || (!!device && b.id === device)) - Number(a.client === talked || (!!device && a.id === device)) || activity(b) - activity(a));
  }

  /**
   * One of the phone's own features (phone-uses.js), done on the phone talked to if it can, else the one used last
   * that can (the user's choice, 2026-12-18: the device talked to acts first). One phone, once: a text drafted on two
   * phones, or a flashlight turned on twice, is worse than an honest "didn't answer".
   * @param {{op:string, args?:object, device?:string, timeoutMs?:number}} request
   * @returns {Promise<{ok:boolean, text:string, data?:object, by?:string}>}
   */
  function use({ op, args = {}, device = '', timeoutMs = 0 } = {}) {
    if (!PHONE_USES.includes(op)) return Promise.resolve({ ok: false, text: 'That isn’t something the iPhone app does.' });
    const entry = usable(op, device)[0];
    if (!entry) {
      // A page of his app is open, but it can't do this one: an app from before it could, or it's turned off there.
      const any = [...pages.values()].some((one) => one.uses.length);
      return Promise.resolve({ ok: false, text: any ? 'Your iPhone’s Jester app can’t do that yet: it may need updating.' : NO_PHONE });
    }
    const ms = Number(timeoutMs) > 0 ? Number(timeoutMs) : USE_MS[op] || DO_MS;
    const id = `use-${++nextId}`;
    log(`phone use: ${op} → ${entry.name}`);
    return new Promise((resolve) => {
      const done = (answer) => {
        if (!answer) {
          log(`phone use: ${entry.name} didn’t answer ${op}`);
          return resolve({ ok: false, text: `${entry.name.charAt(0).toUpperCase()}${entry.name.slice(1)} didn’t answer: the Jester app may have been closed or put away.`, by: entry.name });
        }
        log(`phone use: ${op} on ${entry.name}: ${answer.ok ? 'done' : 'not done'}`);
        resolve({ ...answer, by: entry.name });
      };
      const timer = setTimeout(() => {
        waiting.delete(id);
        done(null);
      }, ms + graceMs);
      timer.unref?.();
      waiting.set(id, { resolve: done, timer, client: entry.client, use: true });
      entry.client.message({ type: 'jester/phone-use', id, op, args, timeoutMs: ms }, SENDER);
    });
  }

  /**
   * A title looked up for a phone's watch, kept a while (WATCH_KEEP_MS). `installed`: the projector's apps, as the phone
   * last read them, so an app it has wins as it would on the Mac (roku-content.js).
   */
  async function lookUp(words, installed = null) {
    const key = `${words.toLowerCase()}|${installed ? [...installed].sort().join(',') : ''}`;
    const had = watches.get(key);
    if (had && now() - had.at < had.ms) return had.value;
    let found = null;
    try {
      const look = resolveWatch || (await import('./roku-content.js')).resolveWatch;
      found = await (installed ? look(words, { installed }) : look(words));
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
  async function argsFor({ kind, args, entry = null, block = '' }) {
    if (kind !== 'roku-ecp' || args[0] !== 'watch' || !args[1]) return args;
    const apps = entry?.apps?.[block];
    const found = await lookUp(String(args[1]), apps?.length ? apps.map((app) => app.id) : null);
    const rest = args.filter((arg, i) => i > 1 && arg !== '--jester' && arg !== '--resolved');
    return ['watch', args[1], '--jester', ...rest, '--resolved', JSON.stringify(found)];
  }

  return {
    told,
    did,
    used,
    use,
    tasked,
    startTask,
    gone,
    pairFrom,
    paired,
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
    list: () => [...pages.values()].map((entry) => ({ id: entry.id, name: entry.name, kinds: structuredClone(entry.kinds), held: { ...entry.held }, apps: structuredClone(entry.apps), uses: [...entry.uses], helper: { ...entry.helper } })),
    /**
     * The phone's own features that can be done now (use_phone's ops, for his abilities and connections): the phone
     * talked to's, when it lists any; else every connected phone's.
     * @returns {string[]}
     */
    uses() {
      const talked = [...pages.values()].find((entry) => entry.client === talking() && entry.uses.length);
      if (talked) return [...talked.uses];
      return PHONE_USES.filter((op) => [...pages.values()].some((entry) => entry.uses.includes(op)));
    },
    /**
     * Whether the page talked through now is Jester's iPhone app (one that told what it can do): then "the screen" and
     * "the flashlight" are the phone's (abilities.js phoneTalking). Until 2026-12-19 his model wasn't told, so "the
     * screen's too bright" said to the phone could dim the Mac.
     */
    talkedFrom() {
      const talked = talking();
      return !!talked && [...pages.values()].some((entry) => entry.client === talked);
    },
    /**
     * The helper that works the phone's other apps (step 4), on the phone a task would be worked on: whether it's
     * installed and paired, and which phone; null with no phone page open. For his brain's tools (work_phone).
     * @returns {{installed:boolean, paired:boolean, name:string, id:string}|null}
     */
    helper(device = '') {
      const entry = taskPhone(device);
      return entry ? { installed: entry.helper?.installed === true, paired: entry.helper?.paired === true, name: entry.name, id: entry.id } : null;
    },
    /** The scripts changed: each phone that doesn't have the scenes as they are now is sent them. */
    scriptsChanged() {
      for (const entry of pages.values()) scenesTo(entry);
    },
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
export async function runRouted({ steps, snapshot, mac, phones, device = '', none, log = () => undefined, now = Date.now }) {
  const ctx = { snapshot, mac, phones, device };

  /**
   * What's on, as a phone read it: kept for the block as the Mac keeps its own (scripts.js settle), so his brain's
   * "what's on" lines (stateLines) and the next snapshot's readers see it. A question of what's on (an "ask" control, or
   * the block's own status command) is what says it; a phone's answer has no state beside its words. A change the
   * phone made leaves what was read before it untrue: it's let go, so nothing old is said as what's on. (The Mac reads
   * it again after such a change, scripts.js lookAgain; the phone doesn't, as it runs one step at a time and a read
   * of the lights over Bluetooth would hold up the next step. Asked what's on, it reads it then.)
   */
  function keepState(plan, result) {
    const { block, built } = plan;
    if (result.code !== 0) return;
    const status = block.manifest.status;
    const asked = built.control.kind === 'ask' || (Array.isArray(status) && status.length === built.args.length && status.every((arg, i) => arg === built.args[i]));
    if (!asked) {
      if (block.state) {
        block.state = null;
        log(`phone hands: ${block.manifest.name}’s state let go: the phone changed it`);
      }
      return;
    }
    const state = stateIn(result.out);
    if (!state) return;
    block.state = { ...state, at: now() };
    log(`phone hands: ${block.manifest.name}’s state, as the phone read it, kept`);
  }

  /** A step on a phone: its outcome as the Mac would word it, or null when the phone didn't answer. */
  async function onPhone(plan, { entry }) {
    const { block, built, kind } = plan;
    const timeoutMs = (Number(block.manifest.timeout) || DO_MS / 1000) * 1000;
    const args = await phones.argsFor({ kind, args: built.args, entry, block: block.id });
    log(`phone hands: ${block.manifest.name} ${built.args[0]} → ${entry.name}`);
    const ran = await runStepWith({ manifest: block.manifest, built, args, timeoutMs, runner: { run: (given) => phones.run(entry, { block: block.id, kind, args: given, timeoutMs }) } });
    if (ran.unanswered) return null;
    log(`phone hands: ${block.manifest.name} ${built.args[0]} on ${entry.name}: exit ${ran.result.code}${ran.result.retry ? ' (the next may)' : ''}`);
    const retry = ran.result.retry === true;
    // One that couldn't reach the thing read nothing of it ("Out of range" is the phone's, not the lights'): not kept.
    if (!retry) keepState(plan, ran.result);
    const failed = ran.result.code !== 0;
    return { ok: ran.ok, text: ran.text, ...(failed && NEEDS_MAC.test(String(ran.result.err || '').trim()) ? { needsMac: true } : {}), ...(retry ? { retry: true } : {}) };
  }

  /**
   * From candidate `from` on: a phone's outcome, `toMac` when the Mac's next, or why nothing could. A phone that
   * couldn't reach the thing (`retry`: the lights out of its Bluetooth's range) passes it to the next in line, the Mac
   * or another phone, and its own words are said only when nothing after it could run it.
   */
  async function tryFrom(plan, from) {
    let missed = null;
    let fallback = null;
    const rest = plan.candidates.slice(from);
    for (const [at, candidate] of rest.entries()) {
      if (candidate.mac) {
        if (fallback) log('phone hands: the Mac runs it instead');
        return { toMac: true };
      }
      const outcome = await onPhone(plan, candidate.phone);
      // It can't do it itself, and said so ("That needs your Mac"): the Mac, if it's next in line; else its words.
      if (outcome?.needsMac) {
        if (rest.slice(at + 1).some((one) => one.mac)) {
          log(`phone hands: ${candidate.phone.entry.name} said it needs the Mac; the Mac runs it`);
          return { toMac: true };
        }
        return { ok: outcome.ok, text: outcome.text };
      }
      if (outcome?.retry) {
        fallback ||= { ok: outcome.ok, text: outcome.text };
        log(`phone hands: ${candidate.phone.entry.name} couldn’t reach it; trying the next`);
        continue;
      }
      if (outcome) return outcome;
      missed = candidate.phone.entry;
      log(`phone hands: ${missed.name} didn’t answer; trying the next`);
    }
    if (fallback) return fallback;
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

/**
 * The iPhone helper's Developer Disk Image, kept mounted from this Mac (the user, 2026-12-20).
 *
 * The helper (native/jester-helper: iCTRL's XCUITest runner, an app of its own) only runs while a Developer Disk
 * Image is mounted on the phone, and a restart unmounts it. So whenever this Mac can reach the user's iPhone (a cable,
 * or the same Wi-Fi), Jester mounts it: every ten minutes, and whenever he's asked (`check`). The phone can also do it
 * itself, with iCTRL's companion app (LocalDevVPN and a pairing file), for when no Mac is near.
 *
 * It's all Xcode's `devicectl`: `list devices` for the paired iPhones it can reach, then for each,
 * `device info ddiServices --auto-mount-ddis`, which mounts the image if it isn't (or isn't current) and does nothing
 * if it is. Whether it took is read back from the list (`ddiServicesAvailable`). A Mac without Xcode has no devicectl:
 * then it's tried again only every six hours. dev.log gets one line when it mounted, or found it mounted, and one when
 * it couldn't, each only when that changes: the phone's id, never its name.
 *
 * `launchHelper` opens the helper on the phone from here (`devicectl device process launch`), as tapping it would.
 *
 * A Mac's only: not on a server (main.js SERVER) and not on Windows. Nothing here throws into its caller.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/** The helper's bundle id: iCTRL's project.yml under the user's prefix (scripts/helper.mjs RUNNER_ID). */
export const RUNNER_ID = 'com.krishchavan.jester.ictrl.uitests.xctrunner';
/** How often a reachable iPhone's image is checked. */
export const EVERY_MS = 10 * 60 * 1000;
/** The first check, a little after Jester starts rather than with everything else. */
export const FIRST_MS = 30 * 1000;
/** How long before trying again, once devicectl wasn't there. */
export const MISSING_MS = 6 * 60 * 60 * 1000;
/** devicectl's own limit for one mount or launch (it says so in its error), and ours over it. */
const DEVICECTL_S = 60;
const EXEC_MS = (DEVICECTL_S + 30) * 1000;
const LIST_MS = 30 * 1000;

/** devicectl (or Xcode itself) isn't on this Mac: xcrun missing, or xcrun with no Xcode to find it in. */
export function devicectlMissing(message) {
  return /ENOENT|unable to find utility|not a developer tool|invalid active developer path|xcode-select: error|requires Xcode/i.test(String(message || ''));
}

/**
 * The paired, physical iPhones this Mac can reach now. "connected" has a tunnel up; "disconnected" (devicectl's
 * "available (paired)") is reachable and gets one as soon as it's asked; "unavailable" isn't on a cable or this
 * Mac's network.
 */
export function reachablePhones(devices) {
  return (Array.isArray(devices) ? devices : []).filter(
    (device) =>
      typeof device?.identifier === 'string' &&
      device.hardwareProperties?.platform === 'iOS' &&
      device.hardwareProperties?.deviceType === 'iPhone' &&
      device.hardwareProperties?.reality === 'physical' &&
      device.connectionProperties?.pairingState === 'paired' &&
      ['connected', 'disconnected', 'connecting'].includes(device.connectionProperties?.tunnelState)
  );
}

/** A device id as devicectl gives it (a UUID, or a UDID): nothing that could read as one of its options. */
const ID = /^[A-Za-z0-9][A-Za-z0-9-]{7,63}$/;

/**
 * @param {object} deps
 * @param {(file:string, args:string[], options:{timeout:number}) => Promise<string>} deps.exec  runs a program; rejects
 *   with an Error saying why (voice-runner.js runFile)
 * @param {(...parts:any[]) => void} [deps.log]
 * @param {string} [deps.platform]
 * @param {string} [deps.tmpdir]  where devicectl writes its JSON
 * @param {() => number} [deps.now]
 * @param {number} [deps.every]
 * @param {number} [deps.first]
 */
export function createPhoneHelperMac({ exec, log = () => undefined, platform = process.platform, tmpdir = os.tmpdir(), now = Date.now, every = EVERY_MS, first = FIRST_MS } = {}) {
  let timer = null;
  let running = null;
  let stopped = true;
  /** Until when devicectl isn't tried again, after it wasn't there. */
  let missingUntil = 0;
  let saidMissing = false;
  let files = 0;
  /** What dev.log was last told about each phone, so a line is only written when it changes. */
  const told = new Map();

  const usable = () => platform === 'darwin' && typeof exec === 'function';

  /**
   * devicectl with its JSON written to a file of our own: {ok, json, error}. Never throws. `tail` goes after the file
   * option: a launch's bundle id, as what follows that is handed to the app.
   */
  async function devicectl(args, timeout, tail = []) {
    files += 1;
    const file = path.join(tmpdir, `jester-devicectl-${process.pid}-${files}.json`);
    let error = '';
    try {
      await exec('xcrun', ['devicectl', ...args, '--json-output', file, ...tail], { timeout });
    } catch (err) {
      error = String(err?.message || err || 'failed');
    }
    let json = null;
    try {
      json = JSON.parse(fs.readFileSync(file, 'utf8'));
    } catch {}
    try {
      fs.rmSync(file, { force: true });
    } catch {}
    if (error && devicectlMissing(error)) return { ok: false, missing: true, json, error };
    const outcome = json?.info?.outcome;
    const ok = !error && (outcome === undefined || outcome === 'success');
    const said = json?.error?.userInfo?.NSLocalizedDescription?.string;
    return { ok, json, error: ok ? '' : String(said || error.split('\n')[0] || outcome || 'failed').trim() };
  }

  function noteMissing() {
    missingUntil = now() + MISSING_MS;
    if (!saidMissing) log('phone helper: devicectl isn’t on this Mac (Xcode isn’t installed): the iPhone’s Developer Disk Image isn’t mounted from here');
    saidMissing = true;
  }

  async function listDevices() {
    const listed = await devicectl(['list', 'devices', '--quiet'], LIST_MS);
    if (listed.missing) {
      noteMissing();
      return null;
    }
    saidMissing = false;
    if (!listed.ok) return null;
    return listed.json?.result?.devices || [];
  }

  /** A phone's name taken out of devicectl's words: ids only in dev.log. */
  const nameless = (words, device) => {
    const name = device?.deviceProperties?.name;
    return name ? String(words).split(name).join('the iPhone') : String(words);
  };

  function tell(id, what, line) {
    if (told.get(id) === what) return;
    told.set(id, what);
    log(line);
  }

  async function checkNow() {
    const devices = await listDevices();
    if (!devices) return { ok: false, mounted: [], failed: [], ...(missingUntil > now() ? { skipped: 'missing' } : {}) };
    const phones = reachablePhones(devices);
    // A phone out of reach is forgotten, so its coming back (perhaps restarted) gets its line again.
    for (const id of [...told.keys()]) if (!phones.some((phone) => phone.identifier === id)) told.delete(id);
    if (!phones.length) return { ok: true, mounted: [], failed: [] };
    const tried = [];
    for (const phone of phones) {
      const id = phone.identifier;
      // Known only with a tunnel up: without one, devicectl's list can't see the image either way.
      const before = phone.connectionProperties?.tunnelState === 'connected' ? phone.deviceProperties?.ddiServicesAvailable === true : null;
      const done = await devicectl(['device', 'info', 'ddiServices', '--device', id, '--auto-mount-ddis', '--timeout', String(DEVICECTL_S), '--quiet'], EXEC_MS);
      if (done.missing) {
        noteMissing();
        return { ok: false, mounted: [], failed: [], skipped: 'missing' };
      }
      tried.push({ phone, id, before, done });
    }
    // Read back: the list says whether the image's services are up now.
    const after = new Map(((await listDevices()) || []).map((device) => [device.identifier, device.deviceProperties?.ddiServicesAvailable === true]));
    const mounted = [];
    const failed = [];
    for (const { phone, id, before, done } of tried) {
      if (done.ok && after.get(id) === true) {
        mounted.push(id);
        if (before === true) tell(id, 'mounted', `phone helper: Developer Disk Image found mounted on ${id}`);
        else {
          // Seen missing and mounted now is news every time (it's once a restart): always said.
          if (before === false) told.delete(id);
          tell(id, 'mounted', `phone helper: Developer Disk Image mounted on ${id}`);
        }
      } else {
        const why = nameless(done.ok ? 'devicectl finished, but its services aren’t up' : done.error, phone).slice(0, 200);
        failed.push({ id, error: why });
        tell(id, `failed ${why}`, `phone helper: Developer Disk Image not mounted on ${id}: ${why}`);
      }
    }
    return { ok: !failed.length, mounted, failed };
  }

  /**
   * Mount the image on every iPhone this Mac can reach, if it isn't. One at a time: a second call while one runs
   * gets that one's answer. `force` tries even while devicectl was found missing.
   * @returns {Promise<{ok:boolean, mounted:string[], failed:{id:string, error:string}[], skipped?:string}>}
   */
  function check({ force = false } = {}) {
    if (!usable()) return Promise.resolve({ ok: false, mounted: [], failed: [], skipped: 'platform' });
    if (!force && missingUntil > now()) return Promise.resolve({ ok: false, mounted: [], failed: [], skipped: 'missing' });
    if (running) return running;
    running = checkNow()
      .catch((err) => {
        log('phone helper: the check failed:', String(err?.message || err));
        return { ok: false, mounted: [], failed: [] };
      })
      .finally(() => {
        running = null;
      });
    return running;
  }

  function schedule(ms) {
    if (stopped) return;
    clearTimeout(timer);
    timer = setTimeout(async () => {
      timer = null;
      await check();
      schedule(missingUntil > now() ? Math.max(every, missingUntil - now()) : every);
    }, ms);
    timer.unref?.();
  }

  /** Checks a little after it's started, then every ten minutes (every six hours while devicectl isn't there). */
  function start() {
    if (!usable() || !stopped) return;
    stopped = false;
    schedule(first);
  }

  function stop() {
    stopped = true;
    clearTimeout(timer);
    timer = null;
  }

  /**
   * Opens the helper on the iPhone, as tapping it would (it serves while the image is mounted). `deviceId` is
   * devicectl's identifier; left out, it's the one iPhone this Mac can reach.
   * @returns {Promise<{ok:true, device:string} | {ok:false, error:string}>}
   */
  async function launchHelper(deviceId) {
    try {
      if (!usable()) return { ok: false, error: 'The helper is opened from a Mac.' };
      let id = deviceId;
      if (id === undefined || id === null || id === '') {
        const devices = await listDevices();
        if (!devices) return { ok: false, error: missingUntil > now() ? 'Xcode isn’t on this Mac.' : 'This Mac couldn’t list its devices.' };
        const phones = reachablePhones(devices);
        if (phones.length !== 1) return { ok: false, error: phones.length ? 'More than one iPhone is reachable: say which.' : 'No iPhone is reachable from this Mac.' };
        id = phones[0].identifier;
      }
      if (typeof id !== 'string' || !ID.test(id)) return { ok: false, error: 'That isn’t a device id.' };
      const done = await devicectl(['device', 'process', 'launch', '--device', id, '--timeout', String(DEVICECTL_S), '--quiet'], EXEC_MS, [RUNNER_ID]);
      if (done.missing) {
        noteMissing();
        return { ok: false, error: 'Xcode isn’t on this Mac.' };
      }
      if (!done.ok) {
        log(`phone helper: couldn’t open the helper on ${id}`);
        return { ok: false, error: String(done.error).slice(0, 200) };
      }
      log(`phone helper: opened the helper on ${id}`);
      return { ok: true, device: id };
    } catch (err) {
      return { ok: false, error: String(err?.message || err) };
    }
  }

  return { start, stop, check, launchHelper };
}

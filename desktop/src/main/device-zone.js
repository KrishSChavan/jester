/**
 * Whose clock his times are told by. His server runs on UTC: told "turn off the projector at 1.10am" at 1:06 Eastern,
 * he read 6:06 off it and said the time had gone (the user, 2026-12-02: "make sure it translates the time to the
 * current time of what device asks"). The device being talked to says its zone (web/shim.js), and the process keeps
 * it as TZ, which Node reads afresh on every Date: what he stamps, says, and sets is by that device's clock. A daily
 * job (the morning brief) follows it too: with them, wherever they are.
 *
 * It's kept on disk, so a restart doesn't put him back on UTC until a device next talks.
 */

import nodeFs from 'node:fs';

/** A zone name Intl knows ("America/New_York"), or ''. */
export function validZone(name) {
  const zone = String(name ?? '').trim().slice(0, 64);
  if (!/^[A-Za-z][A-Za-z0-9_+\-/]*$/.test(zone)) return '';
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: zone });
    return zone;
  } catch {
    return '';
  }
}

/**
 * @param {object} deps
 * @param {string} deps.file  where the zone last used is kept
 * @param {Record<string, string|undefined>} [deps.env]  process.env
 */
export function createDeviceZone({ file, env = process.env, fs = nodeFs, log = () => undefined }) {
  const zone = {
    /** The zone kept from before, put back: once, at start, before anything's on the clock. */
    restore() {
      let kept = '';
      try {
        kept = validZone(fs.readFileSync(file, 'utf8'));
      } catch {
        return '';
      }
      if (kept && env.TZ !== kept) {
        env.TZ = kept;
        log('clock: on', kept, '(kept from before)');
      }
      return kept;
    },
    /** The device being talked to keeps time in `name`: so does he, from now. */
    use(name) {
      const next = validZone(name);
      if (!next || env.TZ === next) return false;
      env.TZ = next;
      log('clock: now on', next, '(the device being talked to)');
      try {
        fs.writeFileSync(file, next);
      } catch (err) {
        log('clock: the zone couldn’t be kept:', err.message);
      }
      return true;
    }
  };
  return zone;
}

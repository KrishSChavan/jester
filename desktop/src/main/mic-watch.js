/**
 * Whether the always-on mic is really hearing anything (the user, 2026-12-17, after Freefall's MicrophoneAudioWatch:
 * "tell on the Mac's pill AND a phone notification, once per incident, and say when it's back").
 *
 * While the voice page has the mic open (src/voice/voice.js), its audio comes 128 ms at a time (speech.js). Three ways
 * it can be dead without a word from anything else, each told once until it mends:
 *   - not-open   the page couldn't open it: macOS hasn't allowed it, or there's no input to open
 *   - no-audio   it opened, and then nothing came for NO_AUDIO_MS (an input unplugged, a device that hung)
 *   - silent     audio comes, but every sample of it is digital zero for SILENT_MS: a muted input, or the wrong
 *                one chosen (a virtual device nothing plays into). Never "quiet": a quiet room is well above it.
 * It's back once audio that isn't zero has kept coming for BACK_MS: not a word let through a noise gate (a headset that
 * sends exact zeros in a quiet room, and sound only while you speak).
 *
 * An incident outlives the mic closing (screen locked, the phone taking the voice, voice toggled): opened again and
 * still dead, it isn't told again; mended after a reopen, "it's back" is still said. And one that comes again soon
 * after a "back" is held quietly, told only if it's still dead once REALERT_MS has gone by since (doubling each time
 * it flaps, up to REALERT_MOST_MS), so a mic that comes and goes doesn't fill the phone with notifications.
 *
 * Pure but for its timer: the voice page's reports and the audio come in, `onDead` and `onBack` go out.
 */

/** Digital zero, near enough: -90 dBFS. A silent room's mic noise is around -70 to -60. */
export const SILENT_PEAK = 10 ** (-90 / 20);
/** No audio at all for this long, with the mic open, is a dead mic. */
export const NO_AUDIO_MS = 5000;
/** Only zeros for this long is a dead mic. */
export const SILENT_MS = 30_000;
/** After the mic opens, how long its first audio is given to come. */
export const OPEN_GRACE_MS = 8000;
/** Sound must keep coming this long, with no frame of only zeros, before the mic is back. */
export const BACK_MS = 1500;
/** A new incident this soon after a "back" is held, and told only if it's still dead then. */
export const REALERT_MS = 10 * 60_000;
/** The longest a flapping mic's next incident is held. */
export const REALERT_MOST_MS = 4 * 60 * 60_000;
/** An hour without a "back", and a mic isn't flapping any more. */
const FLAPS_FORGOTTEN_MS = 60 * 60_000;
/** Frames this far apart aren't sound that kept coming (they come each 128 ms). */
const GAP_MS = 1000;
const TICK_MS = 1000;
/**
 * Checks this far apart mean the computer slept (or the process was held up): no audio came because nothing ran, and
 * what comes after waking is given its grace again, as if the mic had just opened.
 */
export const SLEPT_MS = 4000;

/** The plain-words fix for each way it's dead. `device`: the input's own name, when it's known. */
export function micWords(why, { device = '', detail = '' } = {}) {
  const named = device && !/^(?:open|default)$/i.test(device) ? ` (“${device}”)` : '';
  if (why === 'not-open') {
    if (/NotAllowed|Permission|denied/i.test(detail)) return 'Your microphone won’t open for me: macOS hasn’t allowed it. Switch “Jester” on in System Settings › Privacy & Security › Microphone.';
    if (/NotFound|Requested device not found|no device/i.test(detail)) return 'I can’t find a microphone to listen with. Plug one in, or choose one in System Settings › Sound › Input.';
    return 'Your microphone won’t open, so I can’t hear you. Choose your mic in System Settings › Sound › Input; if that doesn’t do it, check Jester is on in System Settings › Privacy & Security › Microphone.';
  }
  if (why === 'no-audio') return `Your microphone${named} stopped sending me any sound, so I can’t hear you. If it was unplugged, plug it back in, or choose another in System Settings › Sound › Input.`;
  return `Your microphone${named} is sending only silence, so I can’t hear you. It may be muted, or the wrong input may be chosen: pick your mic in System Settings › Sound › Input.`;
}

export const MIC_BACK = 'Your microphone’s working again: I can hear you.';

/**
 * @param {object} [deps]
 * @param {(incident:{why:'not-open'|'no-audio'|'silent', device:string, text:string, since:number}) => void} [deps.onDead]
 * @param {(incident:{why:string, device:string, text:string, since:number, back:number}) => void} [deps.onBack]
 * @param {(...parts:any[]) => void} [deps.log]
 * @param {() => number} [deps.now]
 * @param {Function} [deps.setTimer]  setInterval
 * @param {Function} [deps.clearTimer]  clearInterval
 */
export function createMicWatch({ onDead = () => undefined, onBack = () => undefined, log = () => undefined, now = Date.now, setTimer = setInterval, clearTimer = clearInterval, noAudioMs = NO_AUDIO_MS, silentMs = SILENT_MS, graceMs = OPEN_GRACE_MS } = {}) {
  /** The voice page has the mic (or is trying to). */
  let open = false;
  let openedAt = 0;
  let device = '';
  /** Why it couldn't open, as the page said, while it couldn't. */
  let failed = '';
  let lastFrameAt = 0;
  /** When the last sample that wasn't zero came. */
  let lastSoundAt = 0;
  /** The incident going on, told or held (`told`), kept while the mic is closed. */
  let dead = null;
  let timer = null;
  let checkedAt = 0;
  /** When the sound that's kept coming started (no all-zero frame since), or 0. */
  let soundFrom = 0;
  /** When the last incident mended, and how many have mended close together. */
  let backAt = 0;
  let flaps = 0;

  /** How long after the last "back" a new incident is held. */
  const heldFor = () => (flaps ? Math.min(REALERT_MS * 2 ** (flaps - 1), REALERT_MOST_MS) : 0);

  function tell(fn, incident) {
    try {
      fn(incident);
    } catch (err) {
      log('mic watch:', err.message);
    }
  }

  const incident = ({ told, ...rest }) => rest;

  function die(why) {
    if (dead) return;
    const at = now();
    if (backAt && at - backAt >= FLAPS_FORGOTTEN_MS) flaps = 0;
    const held = backAt && at - backAt < heldFor();
    dead = { why, device, text: micWords(why, { device, detail: failed }), since: at, told: !held };
    log(`mic watch: the mic is dead (${why}${device ? `, ${device}` : ''})${held ? ', held: it came back only lately' : ''}`);
    if (!held) tell(onDead, incident(dead));
  }

  /** A held incident, still dead once its wait is over: told now. */
  function tellHeld(at) {
    if (!dead || dead.told || at - backAt < heldFor()) return;
    dead = { ...dead, told: true };
    log(`mic watch: the mic is still dead (${dead.why}), told now`);
    tell(onDead, incident(dead));
  }

  function mend() {
    if (!dead) return;
    const was = dead;
    const at = now();
    dead = null;
    if (backAt && at - backAt >= FLAPS_FORGOTTEN_MS) flaps = 0;
    flaps += 1;
    backAt = at;
    log(`mic watch: the mic is back after ${Math.round((at - was.since) / 1000)} s${was.told ? '' : ' (it wasn’t told)'}`);
    if (was.told) tell(onBack, { ...incident(was), text: MIC_BACK, back: at });
  }

  function check() {
    if (!open) return;
    const at = now();
    const slept = checkedAt && at - checkedAt > SLEPT_MS;
    checkedAt = at;
    tellHeld(at);
    if (slept && !dead) {
      openedAt = at;
      lastFrameAt = 0;
      lastSoundAt = 0;
      return;
    }
    if (failed) {
      if (at - openedAt >= graceMs) die('not-open');
      return;
    }
    // Nothing yet since it opened: given its grace. After that, nothing for a while.
    const since = lastFrameAt || openedAt;
    if (at - since >= (lastFrameAt ? noAudioMs : Math.max(graceMs, noAudioMs))) return die('no-audio');
    if (dead?.why === 'no-audio' || dead?.why === 'not-open') return;
    if (lastFrameAt && at - Math.max(lastSoundAt, openedAt) >= silentMs) die('silent');
  }

  function start() {
    if (!timer) {
      timer = setTimer(check, TICK_MS);
      timer?.unref?.();
    }
  }

  function stop() {
    if (timer) clearTimer(timer);
    timer = null;
  }

  return {
    /**
     * What the voice page says of the mic (voice.js status `mic`): its input's name once open, or "not open: why".
     */
    device(report) {
      const text = String(report ?? '').slice(0, 200);
      const wasOpen = open;
      open = true;
      if (/^not open/i.test(text)) {
        if (!failed || !wasOpen) openedAt = now();
        failed = text;
      } else {
        // Opened (again): a new input's audio is given its grace.
        failed = '';
        device = text;
        openedAt = now();
        lastFrameAt = 0;
        soundFrom = 0;
        if (dead?.why === 'not-open') dead = { ...dead, why: 'no-audio' };
      }
      if (!wasOpen) lastSoundAt = 0;
      start();
    },
    /** A chunk of the mic's audio (Float32, -1…1). */
    frame(samples) {
      if (!samples?.length) return;
      const at = now();
      if (!open) {
        // A page that opened before this watch did: it's open.
        open = true;
        openedAt = at;
        start();
      }
      failed = '';
      // A gap in the audio ends the sound that was keeping on, as a frame of zeros does.
      if (!lastFrameAt || at - lastFrameAt > GAP_MS) soundFrom = 0;
      lastFrameAt = at;
      let peak = 0;
      for (let i = 0; i < samples.length; i += 1) {
        const level = Math.abs(samples[i]);
        if (level > peak) peak = level;
        if (peak > SILENT_PEAK) break;
      }
      if (peak > SILENT_PEAK) {
        lastSoundAt = at;
        if (!soundFrom) soundFrom = at;
        if (at - soundFrom >= BACK_MS) mend();
      } else {
        // Only zeros: sound that was coming hasn't kept on.
        soundFrom = 0;
        // Audio's coming again, only zeros: that's the silence, not the gap, from now.
        if (dead && dead.why !== 'silent') dead = { ...dead, why: 'silent' };
      }
    },
    /**
     * The mic closed on purpose (the voice page gone): nothing's said, and nothing's watched till it opens again. An
     * incident going on is kept: opened again still dead, it isn't told twice; mended, "it's back" is said.
     */
    closed() {
      open = false;
      checkedAt = 0;
      failed = '';
      lastFrameAt = 0;
      lastSoundAt = 0;
      soundFrom = 0;
      stop();
    },
    check,
    /** How it stands, for the doctor: open, the input's name, and the incident going on, if any. */
    state() {
      const at = now();
      return { open, device, dead: dead ? incident(dead) : null, failed, lastFrameMs: lastFrameAt ? at - lastFrameAt : null, lastSoundMs: lastSoundAt ? at - lastSoundAt : null };
    },
    stop
  };
}

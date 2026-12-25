/**
 * A Restart button in Settings › General (settings.js): his server's, and on his website his app's on the Mac
 * (main/restart.js). It says how it's going from the click to when he's back: asked for, gone, back, or not back.
 * Something he's in the middle of is said first, and the button becomes "Restart anyway" for a minute.
 *
 * No DOM of its own: the button and its line are handed in, so tests give it plain objects.
 */

/** Asked, and still there after this long: it didn't happen. (A new version may be looked for first, and he may be slow to quit.) */
const NEVER_WENT_MS = 45_000;
/** Gone this long: said to be slow, and still waited for. */
const SLOW_MS = 75_000;
const GIVE_UP_MS = 5 * 60_000;
const ANYWAY_MS = 60_000;
/** What it came to is shown this long: a day later, "Restarted just now" isn't so. */
const CAME_MS = 90_000;
/** An answer is waited for this long: a phone's line can be dead a while before it's noticed to be. */
const ASK_MS = 10_000;
const LOOK_MS = 400;
/** Looks this far apart: the page was stopped (the phone locked, another app in front), and that time isn't waited. */
const STOPPED_MS = 5000;

/**
 * @param {object} deps
 * @param {{disabled:boolean, textContent:string}} deps.button
 * @param {{textContent:string}} deps.words
 * @param {() => string} deps.idle   its line when nothing's going on
 * @param {(more:{anyway:boolean}) => Promise<{ok?:boolean, busy?:boolean, text?:string}|undefined>} deps.ask   nothing back is the
 *   line having dropped: with the answer on it, or before it was ever heard
 * @param {() => boolean} deps.up   he's there: his server's line, or the Mac's
 * @param {() => boolean} [deps.reached]   he can be asked right now, when that isn't the same (a Mac's is asked through his server)
 * @param {() => string} deps.who   "His server", "Jester on Krish’s MacBook Pro"
 * @param {() => string} [deps.which]   which start of him is there, or which line his app on the Mac is on ('' while that isn't known: it's said just after his line opens). The
 *   same one, after his line dropped and came back, was never restarted
 * @param {() => void} [deps.drawn]   told each time it's drawn, for what's beside it (its title) to say the same
 */
export function createRestartRow({ button, words, idle, ask, up, reached = up, who, which = null, drawn = () => undefined, now = () => Date.now(), every = setInterval, stop = clearInterval, after = setTimeout, askMs = ASK_MS }) {
  /** idle | asking | going */
  let state = 'idle';
  let heldAt = -Infinity;
  /** What it last came to, shown in place of its usual line `until` then. `down`: it's only so while he can't be reached. */
  let came = null;
  let timer = null;

  function settle(line = '', { down = false, ms = CAME_MS } = {}) {
    stop(timer);
    timer = null;
    state = 'idle';
    came = line ? { line, until: now() + ms, down } : null;
    draw();
    // Left alone, it's an ordinary button again.
    if (came) after(() => state === 'idle' && draw(), ms + 50)?.unref?.();
  }

  const anyway = () => now() - heldAt < ANYWAY_MS;

  function draw() {
    const busy = state !== 'idle';
    const held = anyway();
    if (came && (now() >= came.until || (came.down && reached()))) came = null;
    button.disabled = busy;
    button.textContent = busy ? 'Restarting…' : held ? 'Restart anyway' : 'Restart';
    if (!busy) words.textContent = came?.line || idle();
    drawn();
  }

  /** `sure`: he said he would. Otherwise it's found out by whether it's another start of him that comes back. */
  function follow(before, { sure }) {
    let askedAt = now();
    let lookedAt = askedAt;
    let gone = false;
    let looks = 0;
    const missed = 'That didn’t reach him. Try it again.';
    timer = every(() => {
      // Until 2026-12-25 a phone locked for a minute after the press said he hadn't restarted, on waking, when he had.
      const since = now() - lookedAt;
      lookedAt += since;
      if (since > STOPPED_MS) askedAt += since;
      const past = now() - askedAt;
      const there = up();
      const boot = there && which ? String(which() || '') : '';
      // Back, and which start of him it is not said yet: that's in a moment, and is what tells.
      if (!there || (gone && before && !boot)) {
        gone = true;
        words.textContent = past > SLOW_MS ? `${who()} hasn’t come back yet. Still trying…` : `${who()} is starting again…`;
        if (past > GIVE_UP_MS) settle(`${who()} hasn’t come back.`);
        return;
      }
      if (before && boot ? boot !== before : gone) settle('Restarted just now.');
      // His line only dropped and came back, with the ask lost on it.
      else if (gone && !sure && (looks += 1) > 3) settle(missed);
      else if (past > NEVER_WENT_MS) settle(sure ? `${who()} didn’t restart. Try it again.` : missed);
    }, LOOK_MS);
  }

  return {
    draw,
    async click() {
      if (state !== 'idle') return;
      if (!reached()) return settle(`${who()} can’t be reached right now.`, { down: true });
      const pressed = anyway();
      heldAt = -Infinity;
      state = 'asking';
      came = null;
      draw();
      // What it said before (that he was busy, say) is over.
      words.textContent = idle();
      const before = String(which?.() || '');
      let limit = null;
      const late = new Promise((resolve) => (limit = after(() => resolve(undefined), askMs)));
      const reply = await Promise.race([Promise.resolve().then(() => ask({ anyway: pressed })).catch(() => undefined), late]);
      clearTimeout(limit);
      if (reply?.busy) {
        heldAt = now();
        return settle(String(reply.text || 'He’s in the middle of something.'), { ms: ANYWAY_MS });
      }
      if (reply && reply.ok === false) return void settle(String(reply.text || 'That didn’t work. Try it again.'));
      // Nothing back, and no telling one start of him from the next: it's asked again rather than said to be done.
      if (!reply && !before) return void settle('That didn’t reach him. Try it again.');
      state = 'going';
      follow(before, { sure: !!reply });
    },
    /** Said once as it's opened again: this page itself was started again with him (web/shim.js). */
    back: (line) => settle(line),
    get state() {
      return state;
    },
    /** It's about the one it was pressed for: going, or showing what that came to. */
    get showing() {
      return state !== 'idle' || anyway() || (!!came && now() < came.until);
    }
  };
}

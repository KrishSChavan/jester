/**
 * The first read of the screen, got ready before a task asks for it: started as soon as a command is known to be
 * the assistant's (voice-runner.js), while the rest of the way to it is gone through, and taken by the task's first
 * look (executor.js) instead of a read of its own. After Freefall, which gets its planner ready while the user is
 * still speaking (server/session.py WARM_VENDORS): its click went from 2.8 s to 1.3 s at p50.
 *
 * A read kept is a screen gone by the moment anything changes, so it's used only when it's the screen now as far as
 * can be told: begun no more than a second before it's asked for, the newest read there is (the driver acts on its
 * newest read alone), and the same app and window still in front. Anything else and it's thrown away, and the task
 * reads the screen itself, as it always did. It's read as every read is (host.js observe): Jester's windows left
 * out, a code that came by text taken out. Nothing of it goes to any model until the task's own first look would.
 *
 * Its own state, and the times: no screen here, only what it's given.
 */

/** lifeMs: the oldest a read may be begun and still be used. everyMs: reads got ready at most this often unless forced. */
export const READ_AHEAD = Object.freeze({ lifeMs: 1000, everyMs: 5000 });

/**
 * @param {object} options
 * @param {() => Promise<{ok:boolean, snapshot?:object, detail?:string}>} options.observe  a read, as the task's would be
 * @param {(snapshot:object) => Promise<boolean>} options.inFront  whether that read's app and window are still in front
 * @param {() => (number|undefined)} [options.newest]  the number of the newest read (the driver's), when known
 * @param {() => number} [options.now]
 */
export function createReadAhead({ observe, inFront, newest = () => undefined, now = Date.now, lifeMs = READ_AHEAD.lifeMs, everyMs = READ_AHEAD.everyMs }) {
  /** The read got ready: when begun, its promise, and how long it took once it's in. */
  let held = null;
  let lastBegun = -Infinity;

  return {
    /**
     * Begins a read, unless one begun a moment ago is still fresh. Not forced (a wake, an orb tapped), at most one
     * every `everyMs`: a name heard by mistake costs a read, not one a second.
     * @returns {boolean} whether one was begun
     */
    start({ force = false } = {}) {
      const at = now();
      if (held && at - held.begun <= lifeMs) return false;
      if (!force && at - lastBegun < everyMs) return false;
      lastBegun = at;
      const entry = { begun: at, took: null };
      entry.read = Promise.resolve()
        .then(observe)
        .then(
          (seen) => {
            entry.took = now() - at;
            return seen;
          },
          () => null
        );
      held = entry;
      return true;
    },

    /**
     * The read got ready, when it's the screen now; used once. Null when none was got ready; else `seen` (as observe
     * gives it) and `saved`, the ms the task didn't spend reading; or `miss`, why it was thrown away.
     * @returns {Promise<null|{seen:object, saved:number}|{miss:string}>}
     */
    async take() {
      const entry = held;
      held = null;
      if (!entry) return null;
      const asked = now();
      if (asked - entry.begun > lifeMs) return { miss: 'too old' };
      // Still being read: waited for, as it's further along than a read begun now would be.
      const seen = await entry.read;
      const waited = now() - asked;
      if (!seen?.ok || !seen.snapshot) return { miss: 'unread' };
      // What a menu-bar icon opened is read by itself, and may have closed: never kept.
      if (seen.snapshot.panel) return { miss: 'a panel' };
      const latest = newest();
      if (Number.isFinite(latest) && Number.isFinite(seen.snapshot.snapshot) && latest !== seen.snapshot.snapshot) return { miss: 'read again since' };
      const checking = now();
      if (!(await inFront(seen.snapshot).catch(() => false))) return { miss: 'another window in front' };
      const checked = now() - checking;
      return { seen, saved: Math.max(0, (entry.took ?? 0) - waited - checked) };
    },

    /** Whatever's held is let go of: a task that reads for itself, or a screen known to have changed. */
    drop() {
      held = null;
    }
  };
}

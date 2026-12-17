/**
 * When an answer to one of his questions began, and whether that was too soon to be one (the user, 2026-12-17,
 * after Freefall's BuddyModel `approveSettle`): a yes, said, clicked or 👍, counts only for the question it answers,
 * and only if it began at least half a second after that question appeared. A no always counts.
 *
 * Said: from when the words began, where the speech service says (`startedAt`); else from when they arrived, less
 * about how long they took to say. Clicked or typed: from when it came. A 👍: from when the pose began, and a thumb
 * held up from before the question (for the volume, say) never counts until it's put down and made again.
 */

/** How long after a question appears before a yes to it counts. */
export const ARM_MS = 500;
/** About how long a word takes to say, for a line whose start the speech service didn't give. */
const WORD_MS = 300;
/**
 * Two 👍 triggers closer than this are one thumb held up: the engine repeats a held pose every 450 ms (constants.js
 * repeatMs), and a new one fires no sooner than a second after the last action (cooldownMs).
 */
export const HELD_GAP_MS = 900;
/** How long a pose is held before it fires, unless the settings say otherwise (constants.js holdMs). */
export const POSE_HOLD_MS = 450;

/** About how long it took to say `text`. */
export function spokenMs(text) {
  const words = String(text ?? '').trim().split(/\s+/).filter(Boolean).length;
  return words * WORD_MS;
}

/**
 * When an answer began: `startedAt` when it's known, else when it came (`at`, now by default) less `spokenMs`.
 * @param {{startedAt?:number, at?:number, spokenMs?:number}} [when]
 */
export function begunAt({ startedAt, at, spokenMs: took } = {}, now = Date.now) {
  if (Number.isFinite(startedAt)) return startedAt;
  return (Number.isFinite(at) ? at : now()) - (Number.isFinite(took) && took > 0 ? took : 0);
}

/** Whether an answer that began at `began` is too soon for a question that appeared at `askedAt`. An `armMs` of 0 takes any. */
export const tooSoon = (askedAt, began, armMs = ARM_MS) => armMs > 0 && Number.isFinite(askedAt) && began < askedAt + armMs;

/**
 * Each pose the camera fired, and when the hold it's part of began: one held up fires again and again (a repeating
 * binding), and those are all one hold, begun when the first of them was.
 */
export function createPoseWatch({ heldGapMs = HELD_GAP_MS } = {}) {
  const last = new Map();
  const began = new Map();
  return {
    /**
     * A pose fired at `at`. @returns {{startedAt:number, held:boolean}} when its hold began; `held`, it's one that was
     * already up (fired before, moments ago)
     */
    saw(name, at = Date.now(), holdMs = POSE_HOLD_MS) {
      const before = last.get(name);
      last.set(name, at);
      const held = Number.isFinite(before) && at - before < heldGapMs;
      if (!held) began.set(name, at - (Number.isFinite(holdMs) && holdMs > 0 ? holdMs : POSE_HOLD_MS));
      return { startedAt: began.get(name), held };
    }
  };
}

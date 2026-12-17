/**
 * What's done at the short pause (the user, 2026-12-17, after Freefall's "act before the sentence ends"): the speech
 * service reads what's been said once they've been quiet 0.3 s (service.js EARLY_SILENCE_S), and an utterance is
 * only over at 0.6 s. Words that are a whole request by their very shape needn't wait the other 0.3 s:
 *   - a simple command he knows with no model, said with his name: the music, the volume, the brightness, a scroll;
 *   - a plain yes or no to the question he's waiting on.
 * Anything else waits, as before. Rarely, the rest of a sentence comes after the pause ("pause… the video in Chrome"):
 * then what came after is taken as said next, on its own (conversation.js), which the user chose to accept.
 *
 * Pure: conversation.js decides when, with what it knows of the moment.
 */

/** A request made only of these words is whole as it stands (with "please", "now" or thanks on either side). */
const QUICK = new RegExp(
  '^(?:' +
    [
      // The music, or whatever's playing. "Play", "next", "previous" and "skip" only with what they're of: on their own
      // they're as often the start of something else ("play… Hotel California", "next… week's meetings").
      '(?:pause|resume|unpause)(?: (?:the |my )?(?:music|song|track|video|playback|it|that))?',
      'play (?:the |my )?(?:music|song|track|video|it|that)',
      '(?:next|previous|skip)(?: the)? (?:song|track|one|video)',
      'skip (?:this|that|it)(?: (?:song|track|one))?',
      '(?:go )?back a (?:song|track)',
      // The volume.
      '(?:turn |crank )?(?:the )?(?:volume|sound) (?:up|down)',
      'turn (?:it|the (?:volume|sound)) (?:up|down)',
      'turn (?:up|down) the (?:volume|sound)',
      '(?:a (?:bit|little) )?(?:louder|quieter|softer)',
      '(?:un)?mute(?: (?:it|the (?:sound|volume|audio)|(?:the )?(?:music|video)))?',
      // The screen.
      '(?:turn (?:the )?)?(?:screen )?brightness (?:up|down)',
      '(?:a (?:bit|little) )?(?:brighter|dimmer)',
      // Scrolling.
      'scroll (?:up|down)(?: (?:a (?:little |tiny )?bit|a little|a lot|a page|half a page))?',
      'page (?:up|down)'
    ].join('|') +
    ')$'
);
/** What may come either side of a whole request without changing it. */
const POLITE = /^(?:(?:please|ok(?:ay)?|just|now|thanks|thank you)\s+)*|(?:\s+(?:please|now|thanks|thank you|for me))*$/g;

/** Lowercase words, without punctuation: "Pause, the video!" → "pause the video". */
export function plain(text) {
  return String(text ?? '')
    .toLowerCase()
    .replace(/[’']/g, '')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
}

/** Whether `meant` (his name taken off) is a simple command that's whole as it stands. */
export function wholeCommand(meant) {
  const words = plain(meant).replace(POLITE, '').trim();
  return !!words && QUICK.test(words);
}

/**
 * Words that only finish a command already done at the pause, not a request of their own: what it was done to
 * ("pause… the music") or how much ("turn it up… a little more"). Said after one, they're let go, not taken as
 * said next: a fragment like "the music." on its own, his model could take for anything (2026-12-17 review).
 */
const FINISHING = new Set(['the', 'my', 'this', 'that', 'it', 'one', 'music', 'song', 'songs', 'track', 'video', 'playback', 'sound', 'volume', 'audio', 'screen', 'brightness', 'page', 'a', 'an', 'little', 'bit', 'tiny', 'lot', 'more', 'less', 'some', 'too', 'again', 'up', 'down', 'louder', 'quieter', 'softer', 'brighter', 'dimmer', 'way', 'all', 'please', 'now', 'thanks', 'thank', 'you', 'for', 'me', 'um', 'uh', 'jester']);

/** Whether what came after a command done at the pause (restAfter) only finishes it. */
export function onlyFinishes(rest) {
  const words = plain(rest).split(' ').filter(Boolean);
  return words.length > 0 && words.length <= 6 && words.every((word) => FINISHING.has(word));
}

/** Words that add nothing when they come after the pause: what was done at it stands. */
const FILLER = new Set(['um', 'uh', 'erm', 'hmm', 'mm', 'ah', 'oh', 'please', 'thanks', 'thank', 'you', 'now', 'ok', 'okay', 'jester', 'right', 'yeah']);

/**
 * What was said after the part already acted on, in the user's words ('' when nothing more, or nothing that matters).
 * `acted`: the words read at the pause; `whole`: the same utterance read again once it was over. The words are lined
 * up loosely: the second reading of the first part may not be letter for letter the first.
 */
export function restAfter(acted, whole) {
  const before = plain(acted).split(' ').filter(Boolean);
  const tokens = String(whole ?? '').trim().split(/\s+/).filter(Boolean);
  const words = tokens.map((token) => plain(token).replace(/\s+/g, ''));
  // Where the first part ends in the whole: past its last word, if that's there; else as many words in.
  const last = before.at(-1);
  let end = -1;
  if (last) {
    for (let i = Math.min(words.length, before.length + 2) - 1; i >= 0; i -= 1) {
      if (words[i] === last) {
        end = i + 1;
        break;
      }
    }
  }
  if (end < 0) end = before.length;
  const rest = tokens.slice(end).join(' ').replace(/^[\s,.;:!?—–-]+/, '').trim();
  return plain(rest).split(' ').filter(Boolean).every((word) => FILLER.has(word)) ? '' : rest;
}

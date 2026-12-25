/**
 * What it was, when someone's voice came over his: "mm-hmm", which means go on, or something that means stop.
 *
 * Only words it knows, by a list, and only when all of them are on it: anything else is an interruption, "right, but…"
 * as much as "stop", and so is anything that asks ("Okay?"). Whether he's waiting on an answer, when "yeah" is one, is
 * for the caller (conversation.js nodsAlong): this is never asked then. Kept this small, with nothing but the words
 * going in, so that a model that hears it better (vxpipe/barge-in-detector, say) could take its place.
 */

/** Said by someone who's listening. Not "no", "wait" or "hold on", which always stop him; nor "um", the start of something. */
const NODS = new Set([
  'uhhuh', 'aha', 'ah', 'ahh', 'oh', 'ooh', 'oooh',
  'yeah', 'yea', 'yah', 'yep', 'yup', 'yes', 'ok', 'okay', 'kay', 'right', 'alright', 'sure', 'exactly', 'true', 'totally', 'definitely', 'absolutely',
  'wow', 'whoa', 'woah', 'cool', 'nice', 'great', 'awesome', 'amazing', 'interesting', 'damn', 'gosh',
  'ha', 'hah', 'haha', 'hahaha', 'hahahaha', 'heh', 'hehe', 'hehehe', 'lol'
]);
/**
 * A hum, however it's written: "Mm-hmm" came back from the two recognizers as MMHM, MMH, EMHM, MM Hum and M H M
 * (2026-12-25, five made-up voices). Never "um" or "uhm", which is someone about to speak.
 */
const HUM = /^(?:[mh]{2,}|[aeu]?m+h+m+)$/;
/** The same, said in more than one word. */
const PHRASES = /\b(?:uh huh|mm hum|m h m|m hm+|all right|i see|got it|makes sense|that makes sense|of course|for sure|fair enough|oh my god|oh my gosh|no kidding|that s (?:cool|nice|great|awesome|amazing|interesting|funny|true|right|crazy))\b/g;
/** More than this many words is somebody talking, whatever the words. */
const MOST_WORDS = 8;

/**
 * @param {string} text  what was heard, or '' when there were no words in it (a cough, a laugh, a chair)
 * @returns {'acknowledgment'|'interruption'}
 */
export function bargeIn(text) {
  const said = String(text ?? '').trim();
  if (said.includes('?')) return 'interruption';
  const words = said.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
  if (!words) return 'acknowledgment';
  if (words.split(' ').length > MOST_WORDS) return 'interruption';
  const rest = words.replace(PHRASES, ' ').trim();
  return !rest || rest.split(/\s+/).every((word) => NODS.has(word) || HUM.test(word)) ? 'acknowledgment' : 'interruption';
}

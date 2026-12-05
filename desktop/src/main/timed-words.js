/**
 * Words that put something at a time, for whatever is asked with them to be kept for then, not done now: the user's
 * scripts (script-words.js) and the computer's own settings (voice-commands.js parseSetting, mcp/tools.js). Its own
 * module so both can use it: script-words.js reads numbers with voice-commands.js. Pure.
 */

/**
 * Words that put something at a time: "at 11", "at 5:30 pm", "at noon", "in 20 minutes", "tonight", "tomorrow".
 * Not a number where a level goes: "set the lights at 50", "at 30 percent", "at one hundred" (2026-11-18 review).
 * A script asked for with these is for later, kept with a task, never run now.
 */
const TIMED = new RegExp(
  [
    String.raw`\bat (?:[1-9]|1[0-2])(?::[0-5]\d)?(?![\d:])(?!\s*(?:%|percent|per ?cent))`,
    String.raw`\bat (?:[01]?\d|2[0-3]):[0-5]\d\b`,
    String.raw`\bat (?:one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve)\b(?!\s*(?:hundred|percent|%))`,
    String.raw`\bat (?:noon|midnight|midday)\b`,
    String.raw`\bin (?:\d+|a|an|one|two|three|four|five|ten|fifteen|twenty|thirty|forty|fifty|sixty|half an?) (?:minutes?|mins?|hours?|hrs?|seconds?|secs?)\b`,
    String.raw`\b(?:tonight|tomorrow|this (?:evening|afternoon|morning))\b`,
    String.raw`\b\d{1,2}(?::\d\d)? ?(?:am|pm|a\.m\.|p\.m\.)`,
    String.raw`\bo'?clock\b`,
    String.raw`\bwhen i (?:get|leave|wake)\b`,
    // "Lock my Mac in 5": a bare number of minutes, at the end.
    String.raw`\bin \d{1,3}[.!?]*$`
  ].join('|'),
  'i'
);
/** A goodbye that names a time is no time to run it: "good night, see you tomorrow" (2026-12-05). */
const PARTING = /\b(?:see|talk to|catch|speak to|chat with) (?:you|ya)(?: guys)? (?:tomorrow|tonight|in the morning|this (?:evening|afternoon|morning))\b|\b(?:until|till|'til) tomorrow\b/gi;
export const timedWords = (said) => TIMED.test(String(said ?? '').replace(/[‘’]/g, "'").replace(PARTING, ' '));

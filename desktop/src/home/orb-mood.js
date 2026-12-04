/**
 * The mood of something Jester says, from its words alone, for how his orb
 * looks while he says it: warmer and livelier for good news, cooler and slower
 * when he's gentle, a bright flush for a timer going off. The user, 2026-12-04,
 * chose this over asking the model to label each reply (tokens, and a format
 * the local models break) and over mirroring their own mood (mood.js).
 *
 * Only what's plain in the words counts; anything else is calm. The rules were
 * tried on his real lines in the Orb Audition page first.
 */

/** How each mood draws: `dh` turns the orb's hue (degrees), `energy` scales how far sound moves it, `speed` how fast it moves. */
export const LINE_MOODS = Object.freeze({
  calm: Object.freeze({ dh: 0, energy: 1, speed: 1 }),
  glad: Object.freeze({ dh: 30, energy: 1.25, speed: 1.15 }),
  gentle: Object.freeze({ dh: -32, energy: 0.72, speed: 0.7 }),
  brisk: Object.freeze({ dh: -10, energy: 1.05, speed: 1.45 }),
  asking: Object.freeze({ dh: 14, energy: 1, speed: 1 }),
  alert: Object.freeze({ dh: 70, energy: 1.35, speed: 1.3 }),
  sorry: Object.freeze({ dh: -18, energy: 0.8, speed: 0.85 })
});

/** First match wins: a timer going off before an apology, an apology before good news, all before a question. */
const RULES = [
  ['alert', /\b(?:timer|alarm)(?:'s)?\b[^.?!]*\b(?:done|up|going off|ringing)\b|\btime's up\b/i],
  ['sorry', /\b(?:sorry|my mistake|my bad|apologies)\b|\bwrong (?:song|one|app|thing|tab|site|page)\b/i],
  ['glad', /\b(?:brilliant|well done|congrat\w*|great news|good news|amazing|wonderful|fantastic|knew you would|happy for you)\b/i],
  ['gentle', /\b(?:of course|get some rest|take care|no rush|long day|it's okay|that's okay|take your time)\b/i],
  ['asking', /\?\s*$/]
];
/** Told what to do in short sentences: brisk. */
const ORDER = /\b(?:grab|bring|go|leave|run|take|hurry)\b/i;

/** @returns {{mood: keyof LINE_MOODS, cue: string}} the mood, and what in the words said so ('' for calm) */
export function moodOfLine(text) {
  const line = String(text ?? '').replace(/[’‘]/g, "'").trim();
  if (!line) return { mood: 'calm', cue: '' };
  for (const [mood, rule] of RULES) {
    const found = line.match(rule);
    if (found) return { mood, cue: found[0].trim() };
  }
  const sentences = line.split(/[.!?]+/).map((s) => s.trim()).filter(Boolean);
  const words = sentences.reduce((n, s) => n + s.split(/\s+/).length, 0) / Math.max(1, sentences.length);
  const order = line.match(ORDER);
  if (words <= 6 && order) return { mood: 'brisk', cue: order[0] };
  return { mood: 'calm', cue: '' };
}

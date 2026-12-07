/**
 * What to try saying to him, for his phone screen with nothing going on (phone.js): the user, 2026-12-07, "change the
 * words to be more than just say jester have it suggest something and it can have a flip animation to suggest
 * different things as well. Think about it".
 *
 * So: things he really can do for them, now. Only what's set up (a calendar connected, Gmail signed in, their Mac
 * linked), their own scripts by the words they'd say to them ("turn on the projector"), and what fits the hour: the
 * day ahead in the morning, tomorrow in the evening, an alarm and "good night" at night. Worked out apart from the
 * page, so it can be tested without one.
 */

/** Morning, day, evening or night, by the hour on this device's clock. */
export function partOfDay(hour) {
  if (hour >= 5 && hour < 11) return 'morning';
  if (hour >= 11 && hour < 17) return 'day';
  if (hour >= 17 && hour < 22) return 'evening';
  return 'night';
}

const first = (text) => (text ? text.charAt(0).toUpperCase() + text.slice(1) : '');
/** A script's own words, as said: "turn on the projector", not one asking for a value it would need. */
const said = (words) => first(String(words || '').replace(/\s+/g, ' ').trim().replace(/[.!?]+$/, ''));

/**
 * Things to try, the likeliest first (they're shown in turn, flipping from one to the next).
 * @param {object} what
 * @param {Date} [what.now]
 * @param {{calendar?:boolean, mail?:boolean, mac?:boolean}} [what.has]  what's set up: a calendar, Gmail, their Mac
 * @param {{name?:string, example?:string}[]} [what.scripts]  their scripts (Controls), with what's said to them
 * @returns {string[]}  each as they'd say it, no quotes, at most 10, none twice
 */
export function suggestionsFor({ now = new Date(), has = {}, scripts = [] } = {}) {
  const part = partOfDay(now.getHours());
  const day = now.getDay();
  const weekend = day === 5 || day === 6;
  const picks = [];
  const add = (...texts) => picks.push(...texts.filter(Boolean));

  // Their own scripts first: a scene for the hour ("good night" at night), then what they say to the rest.
  const own = scripts.map((one) => ({ name: String(one?.name || ''), says: said(one?.example) })).filter((one) => one.says);
  const night = own.find((one) => /\b(good ?night|bed ?time|sleep)\b/i.test(`${one.name} ${one.says}`));
  const evening = own.find((one) => /\b(movie|tv|projector|relax|chill)\b/i.test(`${one.name} ${one.says}`));
  const forNow = part === 'night' ? night : part === 'evening' ? evening : null;
  if (forNow) add(forNow.says);

  if (part === 'morning') {
    add(has.calendar && 'What’s on my calendar today?', 'What’s the weather like today?', has.mail && 'Any important emails?', 'Remind me to drink water every hour');
  } else if (part === 'day') {
    add(has.calendar && 'When’s my next meeting?', 'Set a timer for 25 minutes', 'Remind me to call the dentist at 4', has.mail && 'Any important emails?');
  } else if (part === 'evening') {
    add(has.calendar && 'What do I have tomorrow?', 'Will it rain tomorrow?', has.mac && 'Play something chill on Spotify', 'Remind me to take out the trash at 8');
  } else {
    add('Set an alarm for 7 AM', has.calendar && 'What’s my first thing tomorrow?', 'Will I need a jacket tomorrow?', 'Remind me to call Mom tomorrow at noon');
  }
  if (weekend) add('What’s the weather this weekend?', has.calendar && 'Anything on this weekend?');
  // Their other scripts, then what he does anywhere: look things up, and the Mac's hands when it's there.
  add(...own.filter((one) => one !== forNow).slice(0, 3).map((one) => one.says));
  add(has.mac && 'Text Mom that I’m on my way', 'What’s in the news today?', has.mac && 'What song is this?', 'Look up the best pizza near me', 'Remember that I parked on level 3');

  return [...new Set(picks)].slice(0, 10);
}

/**
 * What he's doing, and what he did, as the phone shows it (the user, 2026-12-07, from their "AI Helper" design): a
 * live "Searching the web" while a tool of his works (jester/work, main.js showWork), and afterwards, on the line he
 * says of it, a card with a row for each thing he did ("Projector on · Done"). Pure: conversation.js calls these as
 * its tools run, and main.js sends what comes of them.
 *
 * The words here are what a person reads at a glance, never a tool's own report to his model (which tells the model
 * what to do next, in words meant for it), and never other people's words: a text read out, a page, a file's name
 * found on the computer. A row says how it went in his own short words, or just "Done".
 */

/** Tools that aren't work to show: a question (it has its own card), staying quiet, and a choice kept or forgotten. */
export const QUIET_TOOLS = new Set(['ask_user', 'stay_quiet', 'remember_choice', 'forget_choice']);

/** Tools whose rows don't go on a tool card: the list has its own card, a search its sources, a code nothing at all. */
const NOT_ON_CARD = new Set([...QUIET_TOOLS, 'set_task', 'search_web', 'read_page', 'search_notes', 'say_code']);

/** Tools whose reports hold other people's words, or the computer's file names: their rows say only how it went. */
const PRIVATE_REPORTS = new Set(['read_messages', 'find_contact', 'find_files', 'say_code', 'search_notes', 'read_page', 'search_web']);

/** The longest a row's words, and a label, may be. */
const TEXT_CHARS = 140;
const LABEL_CHARS = 80;

const plain = (value, most) => String(value ?? '').replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2060-\u2069\ufeff]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, most);
const cut = (value, most) => {
  const text = plain(value, most + 1);
  return text.length > most ? `${text.slice(0, most - 1).trimEnd()}…` : text;
};
const capital = (text) => text.replace(/^\w/, (letter) => letter.toUpperCase());

/** What a setting change is, in a few words: "Brightness 10", "Dark mode on", "Volume". */
function settingLabel(input = {}) {
  const name = capital(plain(input.setting, 30).replace(/[_-]+/g, ' ')) || 'A setting';
  const to = input.to === undefined || input.to === null || input.to === '' ? '' : typeof input.to === 'boolean' ? (input.to ? 'on' : 'off') : plain(input.to, 20);
  return to ? `${name} ${to}` : name;
}

/**
 * Whether a tool is work to show on the phone while it runs: every one but a question, staying quiet, and a choice
 * kept or forgotten (the spec's four), and those he does in an instant (a note, a reminder, remembering).
 */
export function showsWork(name) {
  return !QUIET_TOOLS.has(name) && !['set_task', 'write_note', 'remember', 'forget'].includes(name);
}

/**
 * What he's doing, in plain words, while a tool works: "Searching the web", "Running Projector on", "Texting Mom",
 * "Working on your Mac". `scriptLabel`: run_scripts' steps as the user's scripts name them (scripts.js label).
 */
export function workLabel(name, input = {}, { scriptLabel = '', computer = 'Mac' } = {}) {
  switch (name) {
    case 'search_web': return 'Searching the web';
    case 'read_page': return 'Reading a page';
    case 'use_computer': return `Working on your ${computer || 'computer'}`;
    case 'use_browser': return 'Working in your browser';
    case 'send_message': return plain(input.to, 40) ? `Texting ${plain(input.to, 40)}` : 'Sending a text';
    case 'reply_message': return 'Replying to a text';
    case 'read_messages': return 'Reading your texts';
    case 'find_contact': return 'Looking in your contacts';
    case 'find_files': return `Looking on your ${computer || 'computer'}`;
    case 'computer_settings': return input.to === undefined && input.by === undefined ? 'Checking a setting' : `Changing ${settingLabel(input).replace(/^\w/, (letter) => letter.toLowerCase())}`;
    case 'run_scripts': return cut(`Running ${scriptLabel || 'your scripts'}`, LABEL_CHARS);
    case 'search_notes': return 'Looking through your notes';
    case 'say_code': return 'Reading out a code';
    case 'write_note': return 'Writing a note';
    default: return 'Working on it';
  }
}

/**
 * A row of his tool card: what was done, and how it went. `done`: the tool's outcome ({ok, text, say?, untrusted?}).
 * Null for a tool that has no row (a question, the list's, a search's).
 * @returns {{tool:string, label:string, ok:boolean, text?:string, go?:'controls'|'tasks'}|null}
 */
export function toolItem(name, input = {}, done = {}, { scriptLabel = '', computer = 'Mac' } = {}) {
  if (NOT_ON_CARD.has(name) || !/^[a-z][a-z_]{0,39}$/.test(String(name || ''))) return null;
  const ok = done?.ok !== false;
  let label;
  switch (name) {
    case 'run_scripts': label = scriptLabel || 'Your scripts'; break;
    case 'use_computer':
    case 'use_browser': label = capital(plain(input.task, LABEL_CHARS)) || (name === 'use_browser' ? 'In your browser' : `On your ${computer}`); break;
    case 'send_message': label = plain(input.to, 40) ? `Text to ${plain(input.to, 40)}` : 'A text'; break;
    case 'reply_message': label = 'Reply to a text'; break;
    case 'read_messages': label = 'Your texts'; break;
    case 'find_contact': label = 'Your contacts'; break;
    case 'find_files': label = plain(input.name, 40) ? `Files named “${plain(input.name, 40)}”` : 'Files'; break;
    case 'computer_settings': label = settingLabel(input); break;
    case 'write_note': label = plain(input.title, 60) ? `Note: ${plain(input.title, 60)}` : 'A note'; break;
    case 'remember': label = 'Remembered'; break;
    case 'forget': label = 'Forgotten'; break;
    default: label = capital(name.replace(/_/g, ' '));
  }
  // His own words of it when he has them ("Brightness 10%."), else a task's own report ("Sent to Trisha."): never what
  // a tool told his model, nor anyone else's words.
  // A task's report (mcp/tools.js task: `report`) is its own words; its `text` is for his model, and is said here only
  // for the tools whose text is a plain report (Messages' "Sent to Trisha.", a script's outcome).
  const plainReport = ['send_message', 'reply_message', 'run_scripts'].includes(name) && !/\b(?:Its report|Tell the user|Answer what they asked|in your own)\b/i.test(String(done?.text || ''));
  const own = typeof done?.say === 'string' && done.say.trim() ? done.say : typeof done?.report === 'string' && done.report.trim() ? done.report : plainReport && !done?.untrusted ? done?.text : '';
  const text = PRIVATE_REPORTS.has(name) || done?.untrusted || done?.phrase ? '' : cut(own, TEXT_CHARS);
  return { tool: name, label: cut(label, LABEL_CHARS), ok, text: text || (ok ? 'Done' : 'Didn’t work'), ...(name === 'run_scripts' ? { go: 'controls' } : {}) };
}

/** His tool card for a line: the rows of what he did since he last spoke, at most six, the latest kept. */
export function toolCard(items = []) {
  const rows = (Array.isArray(items) ? items : []).filter(Boolean).slice(-6);
  return rows.length ? { kind: 'tool', items: rows } : null;
}

/**
 * The user's own words asking about the weather (the spec's words, 2026-12-07): the phone shows a weather card with
 * his answer. Not words that only happen to hold one of these ("hot dog", "Snow White") as far as a word list can tell.
 */
export const WEATHER_ASKED = /\b(?:weather|forecast|rain(?:ing|y|s)?|snow(?:ing|y|s)?|temperature|hot|cold|umbrella|jacket|sunny|wind(?:y|s)?)\b/i;
// Every one of these taken out (`g`): with only the first, "a hot dog and a cold brew" still asked about the weather.
const NOT_WEATHER = /\b(?:hot ?dogs?|hot ?spots?|hotspots?|cold call\w*|cold brew|snow ?white|rain ?man|jacket potato\w*|wind(?:s|ing)? (?:up|down)|windows?|(?:have|had|has|caught|catching|got|getting|with) (?:a )?(?:bad |head |chest )?cold)\b/gi;
/** Music asked for ("play Purple Rain", "put on Snow Patrol"): a song's name, not the sky. */
const PLAY_SOMETHING = /^\s*(?:(?:hey |ok(?:ay)? )?jester,? )?(?:please )?(?:play|put on|queue(?: up)?|shuffle|listen to)\b/i;
export function weatherAsked(text) {
  const line = String(text ?? '');
  if (/\b(?:weather|forecast)\b/i.test(line)) return true;
  if (PLAY_SOMETHING.test(line)) return false;
  return WEATHER_ASKED.test(line.replace(NOT_WEATHER, ' '));
}

/**
 * The ways a question of the assistant's is answered on the phone's card (jester/asking): a yes or a no to leave
 * (what conversation.js told() takes typed: "Yes", "No"), or the options of a question only the user can settle, or
 * none, for one they answer in their own words.
 */
export function askingOptions(more = {}) {
  const options = (Array.isArray(more?.options) ? more.options : []).map((option) => plain(option, 80)).filter(Boolean).slice(0, 4);
  if (options.length) return options;
  return more?.open === true ? [] : ['Yes', 'No'];
}

/** A question as the card shows it: one sentence, ending in a question mark. */
export const askingQuestion = (label) => {
  const text = plain(label, 299).replace(/[.?!]+$/, '');
  return text ? `${text}?` : '';
};

/**
 * The user's own words asking about their calendar (the user, 2026-12-07): "what's on my calendar tomorrow", "do I
 * have anything Friday", "when's my next meeting". The phone shows the events of the day asked as cards with his
 * answer, at most four. Not a meeting to make ("schedule a meeting with Sam", "remind me about the meeting"): that's
 * something to do, not a day to look at. Nor the news's "current events".
 */
const CALENDAR_ASKED = new RegExp(
  [
    String.raw`\b(?:calendars?|schedule|agenda|meetings?|appointments?|events?)\b`,
    String.raw`\bwhat(?:['’]s| is| do i have| have i got| am i doing)\s+(?:on\s+|going on\s+|happening\s+|planned\s+)?(?:for\s+)?(?:today|tonight|tomorrow|this \w+|next \w+|on \w+|(?:sun|mon|tues|wednes|thurs|fri|satur)day)\b`,
    String.raw`\bwhat i (?:have|['’]ve got|got)(?: going on| planned| on)?\s+(?:for\s+|on\s+)?(?:today|tonight|tomorrow|this \w+|next \w+|(?:sun|mon|tues|wednes|thurs|fri|satur)day)\b`,
    String.raw`\bdo i have (?:anything|something|plans|any plans|class(?:es)?|work|school)\b`,
    String.raw`\bam i (?:busy|free)\b`,
    String.raw`\bmy (?:day|week|weekend)(?: look(?:s|ing)?(?: like)?)?\b`
  ].join('|'),
  'i'
);
const MAKES_ONE = /^\s*(?:(?:hey |ok(?:ay)? )?jester,? )?(?:please |can you |could you |would you )?(?:schedule|add|create|set up|book|make|put|move|reschedule|cancel|delete|remove|remind(?! me (?:what|of what|about my (?:day|week|schedule|calendar|plans)|of my (?:day|week|schedule|calendar|plans))\b)|invite|send|text|email|message|tell(?! me\b)|call)\b/i;
export function calendarAsked(text) {
  const line = String(text ?? '').replace(/\bcurrent events\b/gi, ' ');
  return !MAKES_ONE.test(line) && CALENDAR_ASKED.test(line);
}

const WEEKDAYS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];
const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];

/**
 * The stretch the user's words ask about, by this computer's clock (on his server, the device's zone: main.js): the
 * day named (today, tonight, tomorrow, yesterday, a weekday, "December 11"), the weekend, the week; or, asked what's
 * `next`, from now on. With no day named, today.
 * @returns {{from:number, to:number, next:boolean}}
 */
export function calendarDayOf(text, now) {
  const line = String(text ?? '').toLowerCase();
  const day = (days) => {
    const date = new Date(now);
    return new Date(date.getFullYear(), date.getMonth(), date.getDate() + days).getTime();
  };
  const today = new Date(now).getDay();
  if (/\bnext\s+(?:meeting|event|appointment|class|lecture|call|thing)\b|\bwhat(?:['’]s| is) next\b|\bcoming up\b/.test(line)) return { from: now, to: day(8), next: true };
  if (/\btonight\b/.test(line)) return { from: now, to: day(1), next: false };
  if (/\b(?:tomorrow|tmrw|tmr)\b/.test(line)) return { from: day(1), to: day(2), next: false };
  if (/\byesterday\b/.test(line)) return { from: day(-1), to: day(0), next: false };
  const named = WEEKDAYS.findIndex((name) => new RegExp(`\\b${name}\\b`).test(line));
  if (named >= 0) {
    let ahead = (named - today + 7) % 7;
    if (ahead === 0 && new RegExp(`\\bnext ${WEEKDAYS[named]}\\b`).test(line)) ahead = 7;
    return { from: day(ahead), to: day(ahead + 1), next: false };
  }
  const month = /\b(jan|feb|mar|apr|may|jun|jul|aug|sept?|oct|nov|dec)[a-z]*\.?\s+(\d{1,2})(?:st|nd|rd|th)?\b/.exec(line);
  if (month) {
    const date = new Date(now);
    let at = new Date(date.getFullYear(), MONTHS.indexOf(month[1].slice(0, 3)), Number(month[2])).getTime();
    if (at < day(-7)) at = new Date(date.getFullYear() + 1, MONTHS.indexOf(month[1].slice(0, 3)), Number(month[2])).getTime();
    const start = new Date(at);
    return { from: at, to: new Date(start.getFullYear(), start.getMonth(), start.getDate() + 1).getTime(), next: false };
  }
  if (/\bweekend\b/.test(line)) {
    const saturday = today === 6 ? 0 : today === 0 ? -1 : 6 - today;
    return { from: day(Math.max(0, saturday)), to: day(saturday + 2), next: false };
  }
  if (/\bnext week\b/.test(line)) {
    const monday = ((1 - today + 7) % 7) || 7;
    return { from: day(monday), to: day(monday + 7), next: false };
  }
  if (/\b(?:this|my) week\b/.test(line)) return { from: now, to: day(7), next: false };
  return { from: day(0), to: day(1), next: false };
}

/** The most event cards an answer brings. */
export const EVENT_CARDS = 4;

/**
 * The phone's event cards for the stretch asked about, from the calendars' events in it (calendars.js between): what,
 * when, where, and the event's own page when it has one (never the calendar's private link: calendars.js keeps only
 * an event's explicit URL). Asked what's next, the next one alone; an event over before now isn't shown, unless
 * they asked about a day that's gone. At most four.
 * @param {{title:string, start:number, end:number, allDay?:boolean, place?:string, url?:string}[]} events
 * @param {{from:number, to:number, next?:boolean, now:number}} asked
 */
export function eventCards(events, { from, to, next = false, now }) {
  const list = (Array.isArray(events) ? events : []).filter((event) => event && Number.isFinite(event.start) && Number.isFinite(event.end ?? event.start));
  const past = to <= now;
  const shown = next
    ? list.filter((event) => event.start >= now && !event.allDay).slice(0, 1)
    : list.filter((event) => event.start < to && Math.max(event.end, event.start + 1) > from && (past || Math.max(event.end, event.start + 1) > now)).slice(0, EVENT_CARDS);
  return shown.map((event) => {
    const where = plain(event.place ?? event.where, 200);
    const url = typeof event.url === 'string' && /^https:\/\//i.test(event.url) ? event.url : '';
    return {
      kind: 'event',
      title: cut(event.title, 200) || 'An event',
      start: event.start,
      ...(Number.isFinite(event.end) && event.end >= event.start ? { end: event.end } : {}),
      ...(event.allDay === true ? { allDay: true } : {}),
      ...(where ? { where } : {}),
      ...(url ? { url } : {})
    };
  });
}

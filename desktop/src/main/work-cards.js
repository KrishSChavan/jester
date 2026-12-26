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

import { didLines } from '../../../jester-extension/src/common/done-so-far.js';
import { useLabel, useWork } from './phone-uses.js';

/** Tools that aren't work to show: a question (it has its own card), staying quiet, a choice kept or forgotten, and starting again. */
export const QUIET_TOOLS = new Set(['ask_user', 'stay_quiet', 'remember_choice', 'forget_choice', 'use_connection', 'restart_jester', 'show_found']);

/** Tools whose rows don't go on a tool card: the list has its own card, a search its sources, a code nothing at all. */
const NOT_ON_CARD = new Set([...QUIET_TOOLS, 'set_task', 'search_web', 'find_videos', 'find_pictures', 'read_page', 'search_notes', 'say_code']);

/**
 * Tools whose reports hold other people's words, or the computer's file names: their rows say only how it went. The
 * iPhone's (use_phone) among them: a contact's numbers, what's on their calendar.
 */
const PRIVATE_REPORTS = new Set(['read_messages', 'find_contact', 'find_files', 'say_code', 'search_notes', 'read_page', 'search_web', 'find_videos', 'find_pictures', 'use_phone']);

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

/** A computer or browser task's own words, as a label: one line, a capital first, cut short; '' with none. */
const taskWords = (input = {}) => cut(capital(plain(input?.task, LABEL_CHARS * 2).replace(/^(?:hey |ok(?:ay)? )?jester[,.!]?\s+/i, '').replace(/[.!]+$/, '')), LABEL_CHARS);

/**
 * The tools that are a task on a computer of the user's (the assistant's, there or through his server): their work on
 * the phone says which computer, follows its steps, and has a Stop (the user, 2026-12-07).
 */
export const COMPUTER_TOOLS = new Set(['use_computer', 'use_browser']);
/** A task on the user's iPhone, worked by touch (work_phone): its card follows its steps and has a Stop too. */
export const PHONE_TOOLS = new Set(['work_phone']);

/**
 * Whether a tool is work to show on the phone while it runs: every one but a question, staying quiet, and a choice
 * kept or forgotten (the spec's four), and those he does in an instant (a note, a reminder, remembering).
 */
export function showsWork(name) {
  // A big job's own card is put up by the job itself, for as long as it works (main.js jobStep): not by the call that starts it.
  return !QUIET_TOOLS.has(name) && !['set_task', 'write_note', 'remember', 'forget', 'big_job'].includes(name);
}

/**
 * What he's doing, in plain words, while a tool works: "Searching the web", "Running Projector on", "Texting Mom",
 * "Working on your Mac". `scriptLabel`: run_scripts' steps as the user's scripts name them (scripts.js label).
 */
export function workLabel(name, input = {}, { scriptLabel = '', computer = 'Mac' } = {}) {
  switch (name) {
    case 'search_web': return 'Searching the web';
    case 'find_videos': return 'Finding videos';
    case 'find_pictures': return 'Finding pictures';
    case 'read_page': return 'Reading a page';
    // The task itself, in its own plain words, when there is one (the user, 2026-12-07: "your Mac is doing X", with a
    // Stop): "Play Gunna on Spotify", under "On Krish’s MacBook Pro" on the phone's card.
    case 'use_computer': return taskWords(input) || `Working on your ${computer || 'computer'}`;
    case 'use_browser': return taskWords(input) || 'Working in your browser';
    case 'work_phone': return taskWords(input) || 'Working on your iPhone';
    case 'send_message': return plain(input.to, 40) ? `Texting ${plain(input.to, 40)}` : 'Sending a text';
    case 'reply_message': return 'Replying to a text';
    case 'read_messages': return 'Reading your texts';
    case 'find_contact': return 'Looking in your contacts';
    case 'find_files': return `Looking on your ${computer || 'computer'}`;
    case 'computer_settings': return input.to === undefined && input.by === undefined ? 'Checking a setting' : `Changing ${settingLabel(input).replace(/^\w/, (letter) => letter.toLowerCase())}`;
    case 'arrange_windows': return 'Arranging your windows';
    case 'run_scripts': return cut(`Running ${scriptLabel || 'your scripts'}`, LABEL_CHARS);
    case 'search_notes': return 'Looking through your notes';
    case 'say_code': return 'Reading out a code';
    case 'write_note': return 'Writing a note';
    case 'remember': return 'Remembering that';
    case 'big_job': return taskWords(input) || 'Working on a big job';
    case 'use_phone': return useWork(input);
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
  // A big job (hermes-jobs.js): a row for one begun, "Started"; asking after one, adding to it or stopping it has none.
  if (name === 'big_job') return input?.op === 'start' && !(ok && !done?.started) ? { tool: name, label: cut(`Job: ${taskWords(input) || 'a big one'}`, LABEL_CHARS), ok, text: ok ? 'Started' : 'Didn’t start' } : null;
  let label;
  switch (name) {
    case 'run_scripts': label = scriptLabel || 'Your scripts'; break;
    case 'use_computer':
    case 'use_browser': label = capital(plain(input.task, LABEL_CHARS)) || (name === 'use_browser' ? 'In your browser' : `On your ${computer}`); break;
    case 'work_phone': label = capital(plain(input.task, LABEL_CHARS)) || 'On your iPhone'; break;
    case 'send_message': label = plain(input.to, 40) ? `Text to ${plain(input.to, 40)}` : 'A text'; break;
    case 'reply_message': label = 'Reply to a text'; break;
    case 'read_messages': label = 'Your texts'; break;
    case 'find_contact': label = 'Your contacts'; break;
    case 'find_files': label = plain(input.name, 40) ? `Files named “${plain(input.name, 40)}”` : 'Files'; break;
    case 'computer_settings': label = settingLabel(input); break;
    case 'arrange_windows': label = 'Your windows'; break;
    case 'write_note': label = plain(input.title, 60) ? `Note: ${plain(input.title, 60)}` : 'A note'; break;
    case 'remember': label = 'Remembered'; break;
    case 'forget': label = 'Forgotten'; break;
    case 'use_phone': label = useLabel(input); break;
    // Another app's tool (plugins.js): its app, then the tool, "Home assistant: turn off".
    default: label = capital(name.replace(/__/g, ': ').replace(/_/g, ' '));
  }
  // His own words of it when he has them ("Brightness 10%."), else a task's own report ("Sent to Trisha."): never what
  // a tool told his model, nor anyone else's words.
  // A task's report (mcp/tools.js task: `report`) is its own words; its `text` is for his model, and is said here only
  // for the tools whose text is a plain report (Messages' "Sent to Trisha.", a script's outcome).
  const plainReport = ['send_message', 'reply_message', 'run_scripts'].includes(name) && !/\b(?:Its report|Tell the user|Answer what they asked|in your own)\b/i.test(String(done?.text || ''));
  const own = typeof done?.say === 'string' && done.say.trim() ? done.say : typeof done?.report === 'string' && done.report.trim() ? done.report : plainReport && !done?.untrusted ? done?.text : '';
  const text = PRIVATE_REPORTS.has(name) || done?.untrusted || done?.phrase ? '' : cut(own, TEXT_CHARS);
  // A task that stopped part way, or was called off, keeps what it got done (mcp/tools.js task: `did`, in Jester's own
  // plain words, done-so-far.js): the card in his history then says chatgpt.com was opened, where until 2026-12-15 it
  // said only how it stopped, and his brain went on to tell the user nothing had been.
  const did = ok || PRIVATE_REPORTS.has(name) || done?.untrusted ? [] : didLines(done?.did);
  return { tool: name, label: cut(label, LABEL_CHARS), ok, text: text || (ok ? 'Done' : did.length ? 'Stopped part way' : 'Didn’t work'), ...(did.length ? { did } : {}), ...(name === 'run_scripts' ? { go: 'controls' } : {}) };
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

/**
 * The longest a text's question runs on a card: the whole text that goes (messages/index.js CONFIRM_WHOLE, 600), with
 * "Send “…” to" and who it's for. Cut at 300 as other questions are, a yes tapped on the phone sent words nobody saw.
 */
export const TEXT_QUESTION_MOST = 800;

/** A question as the card shows it: one sentence, ending in a question mark. A text's (`kind` 'text') whole. */
export const askingQuestion = (label, more = {}) => {
  const text = plain(label, more?.kind === 'text' ? TEXT_QUESTION_MOST - 1 : 299).replace(/[.?!]+$/, '');
  return text ? `${text}?` : '';
};

/**
 * The user's own words asking about their calendar (the user, 2026-12-07): "what's on my calendar tomorrow", "do I
 * have anything Friday", "when's my next meeting". The phone shows the events of the day asked as cards with his
 * answer, at most four. Not a meeting to make ("schedule a meeting with Sam", "remind me about the meeting"): that's
 * something to do, not a day to look at. Nor the news's "current events".
 */
// "What's on" a day, not "what's on my list" (their to-do list is tasksAsked's, 2026-12-07): a day or a date after it.
const CALENDAR_ASKED = new RegExp(
  [
    String.raw`\b(?:calendars?|schedule|agenda|meetings?|appointments?|events?)\b`,
    String.raw`\bwhat(?:['’]s| is| do i have| have i got| am i doing)\s+(?:on\s+|going on\s+|happening\s+|planned\s+)?(?:for\s+)?(?:today|tonight|tomorrow|this \w+|next \w+|on (?:the )?(?:\d{1,2}(?:st|nd|rd|th)?|(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*)|(?:sun|mon|tues|wednes|thurs|fri|satur)day)\b`,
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

/*
 * Cards only when asked (the user, 2026-12-07: "make sure all cards are closeable and only show up when asked for a
 * task that involves them or asked for directly"). The phone's row holds only what his newest line brings for the
 * newest thing asked: nothing sits there on its own any more. So what a request involves is said here, from the
 * user's own words, as the weather and the calendar are above: their music, and their timers, reminders and list.
 */

/** Their words begin with something to do, his name and a please aside: "Jester, please play…". */
const LEAD = String.raw`^\s*(?:(?:hey |ok(?:ay)? )?jester[,.!]?\s+)?(?:please |can you |could you |would you |will you |can we |let['’]?s |go ahead and |just )*`;
/** The Spotify or Music app, or music itself, named: "on Spotify", "the music", "this song", "my playlist". */
const MUSIC_NAMED = /\b(?:spotify|apple music|itunes|music|songs?|tracks?|albums?|playlists?|tunes?|artists?|singers?|bands?|rappers?|lyrics)\b/i;
/** Something else that plays, named: then what Spotify or Music has on isn't what was asked about. */
const OTHER_PLAYER = /\b(?:hulu|netflix|youtube|yt|disney(?: ?plus|\+)?|prime video|amazon prime|hbo(?: max)?|peacock|paramount(?: ?plus|\+)?|apple tv|tv|television|roku|projector|plex|twitch|tiktok|instagram|chrome|safari|firefox|the browser|vlc|quicktime|movies?|films?|episodes?|videos?|trailers?|series|clips?|the (?:show|game|intro|ads?|credits)|this (?:show|game)|next (?:show|game)|a (?:show|video|movie))\b/i;
/** "Play" that's a game or a pretend, not music: "play chess with me", "play twenty questions", "play dumb". */
const NOT_MUSIC_PLAY = /\bplay(?:ing)?\s+(?:(?:a|some|another|the|me|us)\s+)?(?:game|games|round|chess|checkers|cards|poker|blackjack|solitaire|tic[ -]?tac[ -]?toe|hangman|trivia|riddles?|(?:twenty|20) questions|rock[ ,]*paper[ ,]*scissors|with\b|outside|dumb|nice|fair|pretend|catch|tag|it cool|along|around|a (?:sound|tone|beep|chime|ringtone|alarm|recording|voice ?memo|message)|(?:the|my) (?:alarm|timer|reminder|recording|voice ?memo|voicemail|message))/i;
/** A thing they asked be played, paused or skipped that isn't music: their timer, a download, him talking. */
const NOT_MUSIC_THING = /\b(?:timers?|alarms?|reminders?|downloads?|updates?|uploads?|backups?|the (?:task|work|recording)|talking|reading|my (?:work|task|computer|mac))\b/i;
/** Music asked to play, or to be listened to: "play Purple Rain", "put on some Drake", "I want to hear Gunna". */
const PLAY_ASKED = new RegExp(`${LEAD}(?:play|put on|queue(?: up)?|shuffle|listen to|start playing|blast)\\b|\\bi(?:['’]d| would)? (?:want|like|wanna) to (?:hear|listen to)\\b|\\bi wanna (?:hear|listen to)\\b`, 'i');
/** Playing, paused or skipped as a word to the player: "pause", "resume", "skip this one", "next song", "go back a song". */
const CONTROL_ASKED = new RegExp(
  [
    String.raw`${LEAD}(?:pause|unpause|resume|skip|restart|replay)\b`,
    String.raw`\b(?:next|previous|last|prior|other) (?:song|track|tune|one please)\b`,
    String.raw`\bgo back (?:a|one) (?:song|track)\b`,
    String.raw`\b(?:stop|start|turn (?:up|down|off)|mute|unmute) (?:the|my|this|that) (?:music|song|track|tunes?|spotify|playlist)\b`,
    String.raw`\b(?:the|my|this|that) (?:music|song|track|spotify|tunes?) (?:up|down|louder|quieter|softer|off)\b`,
    String.raw`\bturn (?:the |my |this |that )?(?:music|song|track|spotify|tunes?) (?:up|down|off)\b`
  ].join('|'),
  'i'
);
/** Asked what's on: "what's playing", "what song is this", "who sings this", "what am I listening to". */
const NOW_ASKED = /\bwhat(?:['’]s| is) (?:(?:currently |now |this |that )?playing|this (?:song|track|tune)|that (?:song|track|tune)|the (?:song|track|tune) (?:that['’]?s |that is )?(?:playing|on))\b|\bwhat (?:song|track|tune) (?:is (?:this|that|playing|on)|['’]s (?:this|that|playing|on))|\bwhat(?:['’]s| is| am i) (?:i |we )?listening to\b|\bwho (?:sings|sang|is singing|['’]s singing|made|is this by|['’]s this by) (?:this|that|it)\b|\b(?:name|title) of (?:this|that) (?:song|track|tune)\b/i;

/**
 * The user's own words asking about their music, or asking it be played, paused or skipped (the user, 2026-12-07):
 * the phone shows what's playing as a card with his answer, read once his task has played it. Only when the words
 * name music, Spotify or Music, a song or an artist, or are a word to the player with no other app in them: "play the
 * next episode on Hulu" isn't Spotify's, whatever's on there, nor is "play chess with me" or "pause the timer".
 */
export function mediaAsked(text) {
  const line = String(text ?? '').replace(/\s+/g, ' ').trim();
  if (!line) return false;
  const app = /\b(?:spotify|apple music|itunes)\b/i.test(line) || /\bmusic app\b/i.test(line) || /\bon music\b/i.test(line);
  // Another player named, and not Spotify or Music: theirs, not this card's.
  if (!app && OTHER_PLAYER.test(line)) return false;
  if (NOT_MUSIC_THING.test(line) && !MUSIC_NAMED.test(line)) return false;
  if (NOW_ASKED.test(line) || CONTROL_ASKED.test(line)) return true;
  if (PLAY_ASKED.test(line)) return !NOT_MUSIC_PLAY.test(line) || MUSIC_NAMED.test(line.replace(NOT_MUSIC_PLAY, ' '));
  // Music named with something to do with it: "the music's too loud", "change the song", "louder on Spotify".
  return app || (MUSIC_NAMED.test(line) && /\b(?:play(?:ing)?|pause|resume|skip|next|previous|louder|quieter|softer|volume|turn|change|switch|stop|shuffle|repeat|queue|like this|love this)\b/i.test(line));
}

/** Asked about which, of their timers, reminders and list: words that make, change or end one aren't asked about. */
const TASK_MAKES = new RegExp(`${LEAD}(?:set|start|make|create|add|put|remind|cancel|stop|end|delete|remove|clear|snooze|move|change|reset|pause|mark|tick|check off|cross off)\\b`, 'i');
/** A list that's a note of theirs, not the one he keeps (tasks.js OTHER_LIST): their shopping list, a reading list. */
const NOTE_LIST = /\b(?:shopping|grocery|groceries|reading|wish|packing|bucket|guest|christmas|gift|movie|watch|play)\s*lists?\b/i;
const ASKS = /\?\s*$|^\s*(?:(?:hey |ok(?:ay)? )?jester[,.!]?\s+)?(?:what|which|how|when|is|are|do|does|did|have|any|show|list|read|tell|check|give|remind me what|let me (?:see|know|hear))\b|\b(?:what|which|how (?:long|much|many))\b/i;

/**
 * The user's own words asking about their timers, reminders or list, directly (the user, 2026-12-07): "what timers do
 * I have", "how long is left on my timer", "what are my reminders", "what's on my to-do list". Those he keeps are
 * then shown as cards with his answer, at most four. Null when the words don't ask that: a timer set or cancelled
 * already has its own card (tasks.js touched), and a shopping list is a note.
 * @returns {{type:'timer'|'reminder'|'task'}|null}
 */
export function tasksAsked(text) {
  const line = String(text ?? '').replace(/\s+/g, ' ').trim();
  if (!line || TASK_MAKES.test(line) || NOTE_LIST.test(line) || !ASKS.test(line)) return null;
  if (/\btimers?\b/i.test(line) || /\b(?:how (?:long|much time|many minutes)\b.*\b(?:left|remaining|to go)\b|time (?:left|remaining))/i.test(line)) return { type: 'timer' };
  if (/\breminders?\b/i.test(line) || /\bwhat (?:did|have) (?:i|you) (?:ask(?:ed)? you to remind|set to remind) me\b/i.test(line)) return { type: 'reminder' };
  if (/\b(?:to-?dos?|to do list|tasks?|my list|the list|your list|on my plate)\b/i.test(line) || /\bwhat (?:do|have|should) i (?:have|got|need|gotta) to do\b/i.test(line) || /\bwhat(?:['’]s| is) left to do\b/i.test(line)) return { type: 'task' };
  return null;
}

/** The most task cards an answer brings. */
export const TASK_CARDS = 4;

/**
 * The phone's task cards for what was asked about (tasksAsked), from the list as tasks.js gives it: the timers
 * running, soonest done first; the reminders with a time; or what's open on the list. As tasks.js's own cards are
 * ({kind:'task', id, type, text}), so the phone draws them as it does the one that comes with a timer set.
 * @param {{timers?:{id:string, text:string, due?:number}[], open?:{id:string, text:string, due?:number, allDay?:boolean}[]}} list
 * @param {{type:'timer'|'reminder'|'task'}} asked
 */
export function taskCards(list, asked) {
  const card = (task, type) => (task && typeof task.id === 'string' && task.id ? { kind: 'task', id: task.id.slice(0, 40), type, text: cut(task.text, 200) || 'A task' } : null);
  const due = (task) => (Number.isFinite(task?.due) ? task.due : Infinity);
  const timers = (Array.isArray(list?.timers) ? list.timers : []).slice().sort((a, b) => due(a) - due(b));
  const open = Array.isArray(list?.open) ? list.open : [];
  const timed = (task) => Number.isFinite(task?.due) && !task.allDay;
  let shown;
  if (asked?.type === 'timer') shown = timers.map((task) => card(task, 'timer'));
  else if (asked?.type === 'reminder') shown = open.filter(timed).map((task) => card(task, 'reminder'));
  else if (asked?.type === 'task') shown = open.map((task) => card(task, timed(task) ? 'reminder' : 'task'));
  else shown = [];
  return shown.filter(Boolean).slice(0, TASK_CARDS);
}

/**
 * Cards: a timer, a reminder, a task or a note as a thing to look at and act
 * on, wherever it turns up in his window. With the line he said it in, in the
 * chat ("10 minutes, starting now." has its timer under it, counting down);
 * on the shelf over the orb, while it's in play; and in the Tasks screen.
 *
 * A card is a view of what's kept in main.js (tasks.js), not a copy: every
 * card of one task shows the same thing, and changes when it does. Ticking a
 * box, snoozing a reminder, cancelling a timer or opening a note here is the
 * user's own click, which is the only way but their saying so that a task is
 * ever ticked.
 *
 * What a card shows is worked out apart from the page (cardView, shelfOf), so
 * it can be tested without one.
 *
 * An email Jester means to send is the one card that isn't read-only: it's drawn as the email box (compose-box.js),
 * every part of it a field to change, with Send and Cancel under it. It comes two ways, both as main's `compose` view:
 * with a question waiting on the user's OK (`jester/asking`, `jester/compose-changed`), and on the reply drafted under
 * an email that came in (`jester/offers`).
 */

import { cleanView, composeBox, captureFocus, disposeBox, forgetCompose, isEditing, restoreFocus, takeCompose, update as updateComposeBox } from './compose-box.js';

/** "3:20", "1:05:09": what's left of a timer. */
export function countdown(ms) {
  const seconds = Math.max(0, Math.ceil(ms / 1000));
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  const s = String(seconds % 60).padStart(2, '0');
  return h ? `${h}:${String(m).padStart(2, '0')}:${s}` : `${m}:${s}`;
}

const capital = (text) => (text ? text.charAt(0).toUpperCase() + text.slice(1) : '');
/** A reminder's time is soon, for the shelf, within this long. */
export const SOON_MS = 3 * 3600_000;
const SHELF_MOST = 4;

/**
 * What a card shows, from what it's of and the list as it stands.
 * @param {{kind:string, id?:string, type?:string, text?:string, title?:string, rel?:string, snippet?:string}} card
 * @param {{timers?:object[], open?:object[], done?:object[]}} state  the list (main.js `jester/tasks`)
 * @returns {{label:string, title:string, detail:string, icon:string, tick:null|boolean, tone:string, actions:string[], due?:number, span?:number, gone?:boolean}}
 *   tick: null for no box, else whether it's ticked; tone: '' | 'due' | 'done' | 'gone'; actions: of done, undo,
 *   snooze, remove, cancel, open, quiet (a ringing timer's Stop); due and span: a running timer's end and length
 */
export function cardView(card, state = {}) {
  // What his reply was made of, for the phone's row of cards (phone.js) and the line it's on: the web's results, the
  // weather asked about, what he did with his tools, a question waiting on their OK, a calendar event.
  if (card?.kind === 'search') return searchView(card.sources);
  if (card?.kind === 'weather') return weatherView(card);
  // By the clock it's played by (`clock`: fill's, the page's less its skew), not when the list was last asked.
  if (card?.kind === 'media') return mediaView(card, Number.isFinite(state.clock) ? state.clock : Date.now());
  // A task at work on one of their Macs, step by step, with its Stop (phone.js makes it from `jester/work`).
  if (card?.kind === 'tool' && card.live === true) return macTaskView(card);
  if (card?.kind === 'tool') return toolView(card);
  if (card?.kind === 'ok') return okView(card, state.asking);
  if (card?.kind === 'event') return eventView(card, state.now);
  if (card?.kind === 'note' || card?.kind === 'remembered') {
    const kept = card.kind === 'remembered';
    return { label: kept ? 'Remembered' : 'Note', title: String(card.title || 'A note'), detail: kept ? '' : String(card.snippet || ''), icon: kept ? 'i-book' : 'i-note', tick: null, tone: '', actions: card.rel ? ['open'] : [] };
  }
  if (card?.kind === 'brief') {
    const status = ['ready', 'offered', 'reading', 'read', 'later', 'dismissed', 'replaced', 'unavailable'].includes(card.status) ? card.status : '';
    const offer = card.offer === true && !['reading', 'read', 'dismissed', 'replaced'].includes(status);
    const detail = { reading: 'Reading…', read: 'Saved briefing', later: 'I’ll ask again in 10 minutes.', dismissed: 'Dismissed', replaced: 'Updated since', unavailable: 'No longer saved' }[status] || '';
    return { label: 'Briefing', title: String(card.title || 'Today'), detail, lines: Array.isArray(card.lines) ? card.lines.map(String) : [],
      ...(Array.isArray(card.items) && card.items.length ? { items: card.items.slice(0, 40) } : {}),
      icon: /evening/i.test(card.title || '') ? 'i-moon' : 'i-sun', tick: null, tone: '',
      actions: card.id && status !== 'unavailable' ? ['brief-read', ...(offer ? ['brief-later', 'brief-dismiss'] : [])] : [] };
  }
  // Work he's offered to do (offers.js): one, as itself; several, a row each, with what's said of how it's going.
  if (card?.kind === 'offers') {
    const rows = offerRows(Array.isArray(card.ids) ? card.ids.map(String) : [], state.offers || new Map());
    if (rows.length === 1) return { label: { doing: 'Doing it', done: 'Done', failed: 'Didn’t work', declined: 'Offered', expired: 'Offered', gone: 'Offered' }[rows[0].status] || 'Want me to?', title: rows[0].title, detail: rows[0].detail, icon: 'i-pulse', tick: null, tone: rows[0].tone, actions: rows[0].actions, offerIds: rows[0].actions.length ? [rows[0].id] : [] };
    const waiting = rows.some((row) => row.actions.length);
    return { label: waiting ? 'Want me to?' : 'Offered', title: `${['', 'One', 'Two', 'Three'][rows.length] || rows.length} things I could do`, detail: '', icon: 'i-pulse', tick: null, tone: '', actions: [], rows };
  }
  // A person's email: who, the subject and what they want, and the conversation to open in Gmail. What could be done
  // about it (the reply, its steps) is drawn under it by mailBlock.
  if (card?.kind === 'mail') return { label: card.account ? `Email · ${String(card.account)}` : 'Email', title: String(card.title || 'New mail'), detail: '', lines: Array.isArray(card.lines) ? card.lines.map(String) : [], icon: 'i-mail', tick: null, tone: '', actions: ['mail'] };
  // Texts that came in (main/messages/index.js): who, and what when Settings says to read it; nothing to open here.
  if (card?.kind === 'messages') return { label: 'Messages', title: String(card.title || 'New texts'), detail: '', lines: Array.isArray(card.lines) ? card.lines.map(String) : [], icon: 'i-chats', tick: null, tone: '', actions: [] };
  const id = String(card?.id ?? '');
  // A timer that's up and ringing (ring.js): off the list, and still to be turned off. Its card is one way.
  if (state.ringing && state.ringing.id === id) return { label: 'Timer', title: String(state.ringing.label || card?.text || 'Timer'), detail: 'Ringing', icon: 'i-timer', tick: null, tone: 'due', actions: ['quiet'] };
  const timer = (state.timers || []).find((task) => task.id === id);
  if (timer) return { label: 'Timer', title: timer.text, detail: '', icon: 'i-timer', tick: null, tone: '', actions: ['cancel'], due: timer.due, span: timer.timer };
  const open = (state.open || []).find((task) => task.id === id);
  if (open) {
    const reminder = Number.isFinite(open.due) && !open.allDay;
    const late = !!open.told || !!open.overdue;
    const detail = [capital(open.when || ''), open.told ? 'reminded' : open.overdue ? 'overdue' : ''].filter(Boolean).join(' · ');
    return { label: reminder ? 'Reminder' : 'To do', title: open.text, detail, icon: reminder ? 'i-bell' : 'i-tasks', tick: false, tone: late ? 'due' : '', actions: ['done', ...(reminder && late ? ['snooze'] : []), 'remove'] };
  }
  const done = (state.done || []).find((task) => task.id === id);
  if (done) return { label: 'Done', title: done.text, detail: '', icon: 'i-tasks', tick: true, tone: 'done', actions: ['undo'] };
  // Gone from the list: a timer that's rung or been cancelled, a task removed. The card says what it was.
  const wasTimer = card?.type === 'timer';
  return { label: wasTimer ? 'Timer' : card?.type === 'reminder' ? 'Reminder' : 'To do', title: String(card?.text || ''), detail: wasTimer ? 'Finished' : 'No longer on your list', icon: wasTimer ? 'i-timer' : 'i-tasks', tick: null, tone: 'gone', actions: [], gone: true };
}

/**
 * What's in play, for the shelf over the orb: timers running, reminders given and not yet ticked, and reminders due
 * within the next few hours.
 * @returns {{cards:{kind:'task', id:string, type:string, text:string}[], more:number}}  more: how many didn't fit
 */
export function shelfOf(state = {}, now = Date.now()) {
  const card = (task, type) => ({ kind: 'task', id: task.id, type, text: task.text });
  const timed = (task) => Number.isFinite(task.due) && !task.allDay;
  const all = [
    // What's ringing first: it's the one thing here that wants something of them now.
    ...(state.ringing ? [card({ id: state.ringing.id, text: state.ringing.label }, 'timer')] : []),
    ...(state.timers || []).map((task) => card(task, 'timer')),
    ...(state.open || []).filter((task) => timed(task) && (task.told || task.overdue)).map((task) => card(task, 'reminder')),
    ...(state.open || []).filter((task) => timed(task) && !task.told && !task.overdue && task.due - now <= SOON_MS).map((task) => card(task, 'reminder'))
  ];
  return { cards: all.slice(0, SHELF_MOST), more: Math.max(0, all.length - SHELF_MOST) };
}

/**
 * What each offer shows: its title, why it's offered or how it went, and the buttons while it waits on an answer.
 * @param {string[]} ids
 * @param {Map<string, {label:string, why?:string, status:string, result?:string}>} known  offers.js list, by id
 */
export function offerRows(ids, known) {
  return ids.map((id) => {
    const offer = known.get(id);
    if (!offer) return { id, title: 'Something I offered', detail: 'No longer on offer', status: 'gone', tone: 'gone', actions: [] };
    const waiting = ['open', 'asked', 'later'].includes(offer.status);
    const detail = { doing: 'Doing it…', done: offer.result || 'Done', failed: offer.result || 'Couldn’t do it', declined: 'Not doing it', expired: 'No longer on offer', later: offer.why ? `${offer.why} · I’ll ask again later` : 'I’ll ask again later' }[offer.status] || offer.why || '';
    const tone = offer.status === 'done' ? 'done-offer' : ['declined', 'expired', 'failed'].includes(offer.status) ? 'gone' : '';
    return { id, title: String(offer.label || ''), detail, status: String(offer.status || ''), tone, actions: waiting ? ['offer-yes', 'offer-later', 'offer-no'] : [] };
  });
}

// ——— The kinds his reply brings with it (the server's chat line: `card`, `cards[]`, `sources`) ———
//
// All of it came over the wire, some from web pages: words are kept as words (never markup), a picture or an icon
// only from an https address, and a link only to a web page.

/** Words fit for a card: no control characters, one line, at most `most` long. */
const plain = (value, most) =>
  String(value ?? '')
    .replace(/[\u0000-\u001f\u007f]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, most);

/** An address a picture can come from: https, no one's password in it, not absurdly long. '' for any other. */
function httpsUrl(value) {
  try {
    const url = new URL(String(value ?? ''));
    return url.protocol === 'https:' && !url.username && !url.password && url.href.length <= 2048 ? url.href : '';
  } catch {
    return '';
  }
}

/** An address a link can go to: a web page, http or https. */
function pageUrl(value) {
  try {
    const url = new URL(String(value ?? ''));
    return ['https:', 'http:'].includes(url.protocol) && !url.username && !url.password && url.href.length <= 4096 ? url.href : '';
  } catch {
    return '';
  }
}

/**
 * The web's results behind his answer, as a card: the sites, the first result's picture and words, and the first
 * few links, each with its site's icon. Those he cited first.
 * @param {{url:string, title?:string, site?:string, icon?:string, image?:string, snippet?:string, cited?:boolean}[]} sources
 */
export function searchView(sources) {
  const seen = new Set();
  const kept = [];
  const listed = Array.isArray(sources) ? sources : [];
  for (const source of [...listed.filter((one) => one?.cited), ...listed.filter((one) => !one?.cited)]) {
    const url = pageUrl(source?.url);
    if (!url || seen.has(url)) continue;
    seen.add(url);
    const host = new URL(url).hostname.replace(/^www\./, '');
    kept.push({ url, title: plain(source.title, 200) || host, site: plain(source.site, 60) || host, icon: httpsUrl(source.icon), image: httpsUrl(source.image), snippet: plain(source.snippet, 240) });
    if (kept.length >= 12) break;
  }
  const pictured = kept.find((one) => one.image);
  return {
    label: 'Web results',
    title: '',
    detail: kept.length ? '' : 'No pages to show',
    icon: 'i-search',
    tick: null,
    tone: '',
    actions: [],
    search: {
      sites: [...new Set(kept.map((one) => one.site))].slice(0, 4),
      image: pictured ? { src: pictured.image, url: pictured.url, title: pictured.title } : null,
      snippet: kept.find((one) => one.snippet)?.snippet || '',
      links: kept.slice(0, 4).map(({ url, title, site, icon }) => ({ url, title, site, icon }))
    }
  };
}

/** The weather's code (WMO, as weather.js has it) as one of his icons. */
export function weatherIcon(code) {
  const n = Number(code);
  if (code === null || code === undefined || code === '' || !Number.isFinite(n)) return 'i-cloud';
  if (n <= 1) return 'i-sun';
  if (n <= 48) return 'i-cloud';
  if ((n >= 71 && n <= 77) || n === 85 || n === 86) return 'i-snow';
  return 'i-rain';
}

const number = (value) => (value === null || value === undefined || value === '' || !Number.isFinite(Number(value)) ? null : Math.round(Number(value)));
const degrees = (value) => (number(value) === null ? '' : `${number(value)}°`);

/**
 * The weather for the day asked about: where, which day, how warm, the chance of rain, the wind, and the hours.
 * @param {{place?:string, label?:string, day?:string, now?:object, high?:number, low?:number, chance?:number, wind?:number, code?:number, summary?:string, units?:string, hours?:object[]}} card
 */
export function weatherView(card) {
  const units = card.units === 'C' ? 'C' : 'F';
  const now = card.now && typeof card.now === 'object' ? card.now : null;
  const temp = number(now?.temp) ?? number(card.high);
  const wind = number(card.wind) ?? number(now?.wind);
  const facts = [
    number(card.chance) !== null ? { icon: 'i-rain', text: `${number(card.chance)}%`, label: 'Chance of rain' } : null,
    number(now?.humidity) !== null ? { icon: 'i-drop', text: `${number(now.humidity)}%`, label: 'Humidity' } : null,
    wind !== null ? { icon: 'i-wind', text: `${wind} ${units === 'F' ? 'mph' : 'km/h'}`, label: 'Wind' } : null,
    number(now?.feels) !== null ? { icon: 'i-thermo', text: degrees(now.feels), label: 'Feels like' } : null
  ].filter(Boolean);
  const hours = (Array.isArray(card.hours) ? card.hours : [])
    .slice(0, 6)
    .map((hour) => ({ t: plain(hour?.t, 12), temp: degrees(hour?.temp), icon: weatherIcon(hour?.code), chance: number(hour?.chance) }))
    .filter((hour) => hour.t && hour.temp);
  return {
    label: plain(card.label, 30) ? `Weather · ${plain(card.label, 30)}` : 'Weather',
    title: plain(card.place, 80) || 'Here',
    detail: '',
    icon: weatherIcon(card.code ?? now?.code),
    tick: null,
    tone: '',
    actions: [],
    // A day ahead has no "now": its high is the big number, and only its low beside it.
    weather: { temp: temp === null ? '' : `${temp}°`, units, high: number(now?.temp) === null ? '' : degrees(card.high), low: degrees(card.low), facts, summary: plain(card.summary, 160), hours }
  };
}

const TOOL_STATES = ['doing', 'ok', 'failed'];
/** What the server says of a task they called off: its 'failed', with this as how it went. */
const STOPPED = /^stopped\.?$/i;
/** Where a tool's card can take them: Controls for his scripts, Tasks for the list. */
export const GO_PLACES = { controls: { text: 'Controls', label: 'Open Controls' }, tasks: { text: 'All tasks', label: 'See all your tasks' } };

/**
 * What he did with his tools this turn (or is doing now: phone.js makes one from `jester/work`), a row each: going,
 * done or not, with how it went.
 * @param {{items?:{tool?:string, label?:string, ok?:boolean, state?:string, text?:string, go?:string}[]}} card
 */
export function toolView(card) {
  const steps = (Array.isArray(card.items) ? card.items : []).slice(0, 6).map((item) => ({
    tool: plain(item?.tool, 40),
    label: plain(item?.label, 80) || 'Something',
    text: plain(item?.text, 140),
    state: TOOL_STATES.includes(item?.state) ? item.state : item?.ok === true ? 'ok' : item?.ok === false ? 'failed' : 'doing',
    go: Object.hasOwn(GO_PLACES, item?.go) ? item.go : ''
  }));
  const doing = steps.some((step) => step.state === 'doing');
  const failed = steps.filter((step) => step.state === 'failed');
  // Called off (the server's 'failed' with "Stopped"): stopped, not gone wrong.
  const stopped = failed.length > 0 && failed.length === steps.length && failed.every((step) => STOPPED.test(step.text));
  const go = [...new Set(steps.flatMap((step) => (step.go ? [step.go] : step.tool === 'run_scripts' ? ['controls'] : [])))];
  const said = doing ? 'Working on it' : stopped ? 'Stopped' : failed.length && failed.length === steps.length ? 'Didn’t work' : failed.length ? 'Partly done' : 'Done';
  // A task one of their Macs did (the live card below, over): which Mac, still.
  const mac = card.mac && typeof card.mac === 'object' ? plain(card.mac.name, 60) || 'your Mac' : '';
  return {
    label: mac ? `${said} · On ${mac}` : said,
    title: '',
    detail: steps.length ? '' : 'Nothing to show',
    icon: mac ? 'i-laptop' : go.includes('controls') ? 'i-sliders' : 'i-pulse',
    tick: null,
    tone: doing ? 'doing' : '',
    actions: [],
    steps,
    go
  };
}

/**
 * A task at work on one of their Macs (the user, 2026-12-07: "a 'your Mac is doing X' card with a Stop button"):
 * which Mac, the task in plain words, the step it's on as it changes, and Stop while it can be. phone.js makes it
 * from `jester/work` ({kind:'tool', live:true, work, mac:{id, name}, task, step, stoppable, stop}); once the task's
 * over it's an ordinary tool card again (toolView), with how it went.
 * @param {{mac?:{name?:string}, task?:string, step?:string, stoppable?:boolean, stop?:string}} card
 */
export function macTaskView(card) {
  const mac = plain(card.mac?.name, 60) || 'your Mac';
  // '' for no Stop at all (a task that can't be called off from here); 'stopping' once it's asked, till it's over.
  const stop = card.stoppable === true ? (card.stop === 'stopping' ? 'stopping' : 'ready') : '';
  return {
    // A big job is Hermes's, on his server: no Mac to name (phone.js macTaskCard `job`).
    label: card.job === true ? 'A big job, in the background' : `On ${mac}`,
    title: plain(card.task, 160) || 'Working on it',
    detail: '',
    icon: card.job === true ? 'i-chip' : 'i-laptop',
    tick: null,
    tone: 'doing',
    actions: [],
    live: { step: plain(card.step, 160), stop }
  };
}

// ——— What's playing on their Mac (kind `media`): the user, 2026-12-07, a now-playing card like their Figma's ———

/** The player it's in, as it's called. */
const PLAYERS = { spotify: 'Spotify', music: 'Music' };
const MEDIA_STATES = ['playing', 'paused', 'stopped'];
/** Seconds, as a number that can be used: a finite one, not under zero. null for anything else. */
const seconds = (value) => (value === null || value === undefined || value === '' || !Number.isFinite(Number(value)) || Number(value) < 0 ? null : Number(value));

/** "0:42", "3:15", "1:02:09": where a song is, or how long it is. */
export function mediaClock(value) {
  const all = Math.max(0, Math.floor(seconds(value) ?? 0));
  const h = Math.floor(all / 3600);
  const m = Math.floor((all % 3600) / 60);
  const s = String(all % 60).padStart(2, '0');
  return h ? `${h}:${String(m).padStart(2, '0')}:${s}` : `${m}:${s}`;
}

/**
 * Where the song is now: where it was when it was read (`position` at `at`), and, while it plays, the time since.
 * Never past its end, never under nothing. The card moves along by this between the server's answers.
 */
export function mediaPosition(card, now = Date.now()) {
  const at = Number(card?.at);
  let position = seconds(card?.position) ?? 0;
  if (card?.state === 'playing' && Number.isFinite(at) && at > 0 && now > at) position += (now - at) / 1000;
  const duration = seconds(card?.duration);
  return duration ? Math.min(position, duration) : position;
}

/**
 * What's playing: the song, who by, in which player, how far in, and how loud. Its art only from https.
 * @param {{app?:string, title?:string, artist?:string, album?:string, art?:string, state?:string, position?:number, duration?:number, volume?:number, at?:number}} card
 */
export function mediaView(card, now = Date.now()) {
  const state = MEDIA_STATES.includes(card.state) ? card.state : 'stopped';
  const app = PLAYERS[card.app] || '';
  const title = plain(card.title, 200);
  const duration = seconds(card.duration);
  const volume = seconds(card.volume) === null ? null : Math.round(Math.min(100, Number(card.volume)));
  const said = state === 'playing' ? 'Now playing' : state === 'paused' ? 'Paused' : 'Nothing playing';
  return {
    label: app ? `${said} · ${app}` : said,
    title: state === 'stopped' && !title ? '' : title || 'Something',
    detail: plain(card.artist, 120),
    icon: 'i-music',
    tick: null,
    tone: state === 'stopped' ? 'settled' : '',
    actions: [],
    media: {
      app,
      art: httpsUrl(card.art),
      album: plain(card.album, 120),
      state,
      position: mediaPosition(card, now),
      duration: duration ? Math.round(duration) : null,
      volume
    }
  };
}

/**
 * What the card shows the moment they tap, before their Mac has said: played or paused at once (where the song was
 * kept, so the bar stops where it is), back to its start for another song, the volume where they let go of it.
 * Their Mac's answer puts it right after.
 */
export function mediaNext(card, op, value, now = Date.now()) {
  const position = mediaPosition(card, now);
  if (op === 'toggle') return { ...card, state: card.state === 'playing' ? 'paused' : 'playing', position, at: now };
  if (op === 'next' || op === 'previous') return { ...card, state: card.state === 'stopped' ? 'stopped' : 'playing', position: 0, at: now };
  if (op === 'volume') return { ...card, volume: Math.round(Math.max(0, Math.min(100, Number(value) || 0))), position, at: now };
  return card;
}

/**
 * A question waiting on their OK (the assistant's approval, or his ask_user), with its answers as buttons, the first
 * the one he'd go with. Once it's answered, or he's stopped asking, the answer instead and no buttons.
 * @param {{id?:string, question?:string, options?:string[], status?:string, answer?:string}} card
 * @param {{current?:{id:string}|null, seen?:Set<string>}} [asking]  what's being asked now (`jester/asking`)
 */
export function okView(card, asking = null) {
  const id = String(card.id ?? '');
  // An email waiting on their OK is the email box, to change and send (or its ending, once it's over), not a question
  // with buttons: its own Send and Cancel are the answer.
  const compose = composeOf(id, card, asking);
  if (compose) return composeOkView(compose);
  let status = ['open', 'answered', 'gone'].includes(card.status) ? card.status : 'open';
  // Asked live, and not any more: it's been answered, here or by voice.
  if (status === 'open' && id && asking?.seen?.has(id) && asking.current?.id !== id) status = 'answered';
  const options = (Array.isArray(card.options) ? card.options : []).map((option) => plain(option, 40)).filter(Boolean).slice(0, 4);
  const answer = plain(card.answer, 80);
  // No options: a question they answer in their own words (main.js and work-cards.js give every yes-or-no question
  // its Yes and No). A Yes put there would be sent as their answer to "What should the text say?".
  return {
    label: status === 'open' ? (options.length ? 'Needs your OK' : 'Needs your answer') : status === 'gone' ? 'No longer asking' : 'Answered',
    title: plain(card.question, 300) || 'Should I go ahead?',
    detail: status === 'answered' && answer ? `You said: ${answer}` : status === 'open' && !options.length ? 'Answer in the box, or say it.' : '',
    icon: 'i-shield',
    tick: null,
    tone: status === 'open' ? '' : 'settled',
    actions: [],
    options: status !== 'open' ? [] : options,
    status
  };
}

/** The statuses of an email box, as the card's label says them. */
const COMPOSE_LABELS = { open: 'Review and send', sending: 'Sending', sent: 'Sent', cancelled: 'Not sent', failed: 'Didn’t send' };

/**
 * The email box's view for a question, if it has one worth drawing: asked now (the view came with it, or since), or
 * over and ended in a way the box knows (sent, cancelled, on its way, failed). A question that ended with its email
 * still open (answered by voice, or timed out) is just an answered question again.
 * @returns {object|null} main's `compose` view
 */
function composeOf(id, card, asking) {
  if (!id || !asking) return null;
  const live = asking.current?.id === id;
  const view = asking.composed?.get?.(id) || (live && asking.current.compose) || (live && card?.compose) || null;
  if (!view || typeof view !== 'object' || !cleanView(view)) return null;
  const status = cleanView(view).status;
  return live || status !== 'open' ? view : null;
}

/** The card's shape for an email box: its words are the box's own, so it has none of its own. */
function composeOkView(compose) {
  const status = cleanView(compose).status;
  return {
    label: COMPOSE_LABELS[status],
    title: '',
    detail: '',
    icon: 'i-mail',
    tick: null,
    tone: status === 'open' ? '' : 'settled',
    actions: [],
    options: [],
    status: status === 'open' ? 'open' : 'answered',
    compose
  };
}

/** Whether an email box is kept for a question (its id) or an email (the id of its compose view). */
export function hasCompose(id) {
  const key = String(id ?? '');
  return asking.composed.has(key) || composedBy.has(key) || (asking.current?.id === key && !!asking.current.compose);
}

/** The newer of two views of one email (by `rev`; sent and cancelled are final). */
function newer(was, next) {
  if (!was) return next;
  const a = cleanView(was);
  const b = cleanView(next);
  if (!b) return was;
  if (!a) return next;
  if (b.rev < a.rev) return was;
  if ((a.status === 'sent' || a.status === 'cancelled') && b.status !== a.status) return was;
  return next;
}

/** Keeps an email's view for the question it came with (so the card can show how it ended). */
function rememberCompose(cardId, compose) {
  const view = cleanView(compose);
  if (!view) return;
  composedBy.set(view.id, cardId);
  asking.composed.set(cardId, newer(asking.composed.get(cardId), compose));
  if (asking.current?.id === cardId) asking.current = { ...asking.current, compose: asking.composed.get(cardId) };
  while (asking.composed.size > 30) {
    const oldest = asking.composed.keys().next().value;
    composedBy.delete(cleanView(asking.composed.get(oldest))?.id);
    asking.composed.delete(oldest);
  }
}

const dayStart = (ms) => {
  const date = new Date(ms);
  return new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
};

/** When an event is: "Today · 3:00 PM–4:00 PM", "Tomorrow · All day", "Fri, Dec 11 · 9:30 AM". */
export function eventWhen(card, now = Date.now()) {
  const start = Number(card?.start);
  if (!Number.isFinite(start) || start <= 0) return '';
  const days = Math.round((dayStart(start) - dayStart(now)) / 86_400_000);
  const day = days === 0 ? 'Today' : days === 1 ? 'Tomorrow' : new Date(start).toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' });
  if (card.allDay) return `${day} · All day`;
  const time = (ms) => new Date(ms).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
  const end = Number(card.end);
  return `${day} · ${time(start)}${Number.isFinite(end) && end > start ? `–${time(end)}` : ''}`;
}

/** A calendar event he mentioned: what, when, where, and its page when it has one. */
export function eventView(card, now = Date.now()) {
  return {
    label: 'Event',
    title: plain(card.title, 200) || 'An event',
    detail: [eventWhen(card, now), plain(card.where, 120)].filter(Boolean).join(' · '),
    icon: 'i-calendar',
    tick: null,
    tone: '',
    actions: [],
    link: httpsUrl(card.url)
  };
}

const ACTIONS = {
  quiet: { label: 'Stop the ringing', icon: 'i-close', text: 'Stop' },
  cancel: { label: 'Cancel', icon: 'i-close' },
  remove: { label: 'Remove', icon: 'i-trash' },
  snooze: { label: 'Snooze 10 min', icon: 'i-snooze', text: '10 min' },
  open: { label: 'Open in Obsidian', icon: 'i-open', text: 'Open' },
  mail: { label: 'Open in Gmail', icon: 'i-open', text: 'Open' },
  'brief-read': { label: 'Read briefing', icon: 'i-voice', text: 'Read' },
  'brief-later': { label: 'Remind me in 10 minutes', icon: 'i-snooze', text: 'Later' },
  'brief-dismiss': { label: 'Dismiss briefing', icon: 'i-close', text: 'Dismiss' },
  'offer-yes': { label: 'Yes, do it', icon: 'i-tick', text: 'Yes' },
  'offer-later': { label: 'Not now: ask again later', icon: 'i-snooze', text: 'Not now' },
  'offer-no': { label: 'No: don’t offer it again', icon: 'i-close', text: 'No' }
};

// ——— The page's half: one list, kept up to date, and every card drawn from it ———

let state = { ok: false, now: Date.now(), count: 0, timers: [], open: [], done: [] };
/** main.js's clock, less this page's: a timer counts down by the clock that will ring it. */
let skew = 0;
let ticker = null;
const watchers = new Set();
const briefingCards = new Map();
let briefingSnapshotKnown = false;
/** What he's offered to do, by id (offers.js), as main last said. */
const offersKnown = new Map();
/** What's being asked now (`jester/asking`), and every question asked live this time the page has been open. */
const asking = { current: null, seen: new Set(), /** the email box's view for each question, by its id: kept once the question's over, to show how it ended */ composed: new Map() };
/** Which question an email's view belongs to: the email's id → the question's id. */
const composedBy = new Map();

const ask = (message) => chrome.runtime.sendMessage({ type: 'jester/tasks', ...message }).catch(() => null);

const icon = (name) => {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('class', 'icon-svg');
  const use = document.createElementNS('http://www.w3.org/2000/svg', 'use');
  use.setAttribute('href', `#${name}`);
  svg.append(use);
  return svg;
};

function tick() {
  const now = Date.now() + skew;
  for (const count of document.querySelectorAll('.card .count')) {
    const left = Number(count.dataset.due) - now;
    count.textContent = left > 0 ? `${countdown(left)} left` : 'Time’s up';
    const bar = count.closest('.card')?.querySelector('.bar > b');
    const span = Number(count.dataset.span);
    if (bar && span > 0) bar.style.width = `${Math.max(0, Math.min(100, (left / span) * 100))}%`;
  }
}

function took(list) {
  if (!list?.ok) return;
  state = list;
  skew = list.now - Date.now();
  for (const el of document.querySelectorAll('.card')) {
    // Not one whose volume their finger's on: it's drawn again when they let go.
    if (!el.card || el.sliding) continue;
    // The list has been asked since this card was made: what it doesn't hold is gone, not merely not here yet.
    el.settled = true;
    fill(el);
  }
  for (const watcher of watchers) watcher(state);
  counting();
}

/** Counting down only while there's something on the page to count. */
function counting() {
  const running = !!document.querySelector('.card .count');
  if (running && !ticker) ticker = setInterval(tick, 500);
  else if (!running && ticker) ticker = void clearInterval(ticker);
  tick();
}

async function act(action, card) {
  if (action === 'open') return void chrome.runtime.sendMessage({ type: 'jester/notes', op: 'open', rel: card.rel }).catch(() => null);
  if (action === 'mail') return void chrome.runtime.sendMessage({ type: 'jester/mail', op: 'open', id: card.id || '', accountId: card.accountId || '' }).catch(() => null);
  const op = { done: { op: 'done', on: true }, undo: { op: 'done', on: false }, remove: { op: 'remove' }, cancel: { op: 'remove' }, snooze: { op: 'snooze', minutes: 10 }, quiet: { op: 'quiet' } }[action];
  if (op) took(await ask({ ...op, id: card.id }));
  return undefined;
}

/** What he's offered, as it stands now: every card that shows one is drawn again. */
export function tookOffers(list) {
  if (!Array.isArray(list)) return;
  for (const offer of list) if (offer?.id) offersKnown.set(String(offer.id), offer);
  for (const el of document.querySelectorAll('.card')) if (el.card?.kind === 'offers' || el.card?.offerIds?.length) fill(el);
}

/** Their click on an offer's Yes, Not now or No (or a reply's Edit and Undo): main does it, and says how it went. */
async function offerAction(el, op, ids, more = {}) {
  if (el.offerPending) return false;
  el.offerPending = true;
  el.offerError = '';
  fill(el);
  let ok = false;
  try {
    const result = await chrome.runtime.sendMessage({ type: 'jester/offers', op, ids, ...more });
    ok = !!result?.ok;
    if (Array.isArray(result?.offers)) tookOffers(result.offers);
    if (!result?.ok) el.offerError = String(result?.error || 'That didn’t go through. Try again.');
  } catch {
    el.offerError = 'That didn’t go through. Try again.';
  } finally {
    el.offerPending = false;
    fill(el);
  }
  return ok;
}

/** A button with its words, for an email's card. */
function wordButton(text, glyph, kind, title, onClick, disabled) {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = `act worded${kind ? ` ${kind}` : ''}`;
  button.title = title;
  button.setAttribute('aria-label', title);
  button.disabled = !!disabled;
  if (glyph) button.append(icon(glyph));
  button.append(text);
  button.addEventListener('click', onClick);
  return button;
}

const WAITS = ['open', 'asked', 'later'];

/**
 * A person's email's reply, as he wrote it: its words to read, Send and Edit while it waits on them, Undo in its
 * seconds on the way, and how it went after.
 */
function replyBlock(el, offer) {
  const block = document.createElement('div');
  const waiting = WAITS.includes(offer.status);
  block.className = `mail-reply ${String(offer.status || '')}`;
  const head = document.createElement('span');
  head.className = 'mail-reply-head';
  head.textContent = offer.status === 'doing' ? `Sending to ${offer.to || 'them'} in a few seconds…`
    : offer.status === 'done' ? offer.result || 'Sent.'
      : offer.status === 'failed' ? offer.result || 'It didn’t go.'
        : !waiting ? 'Not sent.' : `Reply${offer.replyAll ? ' to everyone' : offer.to ? ` to ${offer.to}` : ''}`;
  block.append(head);
  const editing = waiting && el.mailEdit?.id === offer.id;
  if (editing) {
    const area = document.createElement('textarea');
    area.className = 'mail-reply-edit';
    area.value = el.mailEdit.text;
    area.rows = Math.min(10, Math.max(3, area.value.split('\n').length + 1));
    area.setAttribute('aria-label', 'Your reply');
    area.maxLength = 4000;
    area.addEventListener('input', () => {
      el.mailEdit.text = area.value;
    });
    block.append(area);
  } else if (offer.text) {
    const text = document.createElement('p');
    text.className = 'mail-reply-text';
    text.textContent = offer.text;
    block.append(text);
  }
  const acts = document.createElement('div');
  acts.className = 'acts';
  const busy = !!el.offerPending;
  if (editing) {
    acts.append(
      wordButton('Save', 'i-tick', 'yes', 'Save your changes to the reply', async () => {
        const text = String(el.mailEdit?.text || '').trim();
        if (!text) return;
        if (await offerAction(el, 'edit', [offer.id], { text })) {
          el.mailEdit = null;
          fill(el);
        }
      }, busy),
      wordButton('Cancel', 'i-close', '', 'Leave the reply as it was', () => {
        el.mailEdit = null;
        fill(el);
      }, busy)
    );
  } else if (waiting) {
    acts.append(
      wordButton('Send', 'i-send', 'yes', `Send the reply${offer.to ? ` to ${offer.to}` : ''}`, () => offerAction(el, 'yes', [offer.id]), busy),
      wordButton('Edit', '', '', 'Change the reply before it’s sent', () => {
        el.mailEdit = { id: offer.id, text: offer.text || '' };
        fill(el);
        el.querySelector('textarea.mail-reply-edit')?.focus();
      }, busy)
    );
  } else if (offer.status === 'doing') {
    acts.append(wordButton('Undo', 'i-close', 'danger', 'Don’t send it', () => offerAction(el, 'undo', [offer.id]), busy));
  }
  if (acts.childElementCount) block.append(acts);
  return block;
}

/** An email's other steps (an event, an invitation, a reminder, archiving, a link): a button each, then how it went. */
function stepButton(el, offer) {
  if (!WAITS.includes(offer.status)) {
    const done = document.createElement('span');
    done.className = `mail-step-done ${offer.status === 'done' ? 'ok' : ''}`;
    done.textContent = offer.status === 'doing' ? 'Doing it…' : offer.status === 'done' ? offer.result || 'Done.' : offer.status === 'failed' ? offer.result || 'That didn’t work.' : `${offer.label}: not done`;
    return done;
  }
  const glyph = { calendar: 'i-calendar', respond: 'i-calendar', remind: 'i-bell', tidy: 'i-tick', open: 'i-open', research: 'i-search' }[offer.kind] || 'i-tick';
  return wordButton(offer.label, glyph, '', offer.why ? `${offer.label} (${offer.why})` : offer.label, () => offerAction(el, 'yes', [offer.id]), !!el.offerPending);
}

/**
 * A reply's `compose` view, with how its offer stands: an offer that's over (done, declined, gone, failed, on its way)
 * says so even if its view hasn't caught up. An offer still waiting never takes a view back from sent or sending.
 */
export function composeOfOffer(offer) {
  const compose = offer?.compose;
  if (!compose || typeof compose !== 'object') return null;
  const status = { done: 'sent', declined: 'cancelled', expired: 'cancelled', failed: 'failed' }[offer.status] || (offer.status === 'doing' && cleanView(compose)?.status === 'open' ? 'sending' : '');
  const undoUntil = Number.isFinite(Number(offer.undoUntil)) && Number(offer.undoUntil) > 0 ? Number(offer.undoUntil) : compose.undoUntil;
  return { ...compose, source: 'offer', id: String(compose.id ?? offer.id), ...(status && cleanView(compose)?.status !== status ? { status } : {}), ...(undoUntil ? { undoUntil } : {}), ...(!compose.note && offer.status === 'failed' && offer.result ? { note: String(offer.result) } : {}) };
}

/**
 * A reply drafted under an email: the email box, to change and send. Kept from one drawing of the card to the next
 * (the same element, moved), so a field in use keeps its caret.
 */
function composeBlock(el, offer) {
  const compose = composeOfOffer(offer);
  const same = el.composeEl && el.composeEl.composeId === String(compose.id);
  if (same) updateComposeBox(el.composeEl, compose);
  else {
    disposeBox(el.composeEl);
    el.composeEl = composeBox(compose, composeTransport(cleanView(compose)), composeOptions());
    el.composeFresh = true;
  }
  el.composeUsed = true;
  return el.composeEl;
}

/** Under a person's email: its reply, then its other steps. */
function mailBlock(el, ids) {
  const known = ids.map((id) => offersKnown.get(id)).filter(Boolean);
  if (!known.length) return null;
  const box = document.createElement('div');
  box.className = 'mail-offers';
  const reply = known.find((offer) => offer.kind === 'reply');
  // Drafted by main as an email to change (`compose`): the box. Without one (main's older shape): Send, Edit, Undo.
  if (reply?.compose && cleanView(composeOfOffer(reply))) {
    box.append(composeBlock(el, reply));
    box.hasCompose = true;
  } else if (reply) box.append(replyBlock(el, reply));
  const steps = known.filter((offer) => offer !== reply);
  if (steps.length) {
    const row = document.createElement('div');
    row.className = 'mail-steps acts';
    for (const offer of steps) row.append(stepButton(el, offer));
    box.append(row);
  }
  return box;
}

/** An offer's three buttons. */
function offerButtons(el, row) {
  return row.actions.filter((name) => ACTIONS[name]).map((action) => {
    const { label: name, icon: glyph, text } = ACTIONS[action];
    const button = document.createElement('button');
    button.type = 'button';
    button.className = `act worded${action === 'offer-yes' ? ' yes' : ''}`;
    button.title = name;
    button.setAttribute('aria-label', `${name}: ${row.title}`);
    button.disabled = !!el.offerPending;
    button.append(icon(glyph), text);
    button.addEventListener('click', () => offerAction(el, action.slice('offer-'.length), [row.id]));
    return button;
  });
}

/** Offers under a card (new mail's reply to draft), or the rows of several: a line each, with its buttons. */
function offerList(el, rows) {
  if (!rows.length) return null;
  const list = document.createElement('ul');
  list.className = 'offer-rows';
  for (const row of rows) {
    const item = document.createElement('li');
    if (row.tone) item.className = row.tone;
    const words = document.createElement('div');
    const title = document.createElement('strong');
    title.textContent = row.title;
    words.append(title);
    if (row.detail) {
      const detail = document.createElement('span');
      detail.className = 'detail';
      detail.textContent = row.detail;
      words.append(detail);
    }
    item.append(words);
    const buttons = offerButtons(el, row);
    if (buttons.length) {
      const acts = document.createElement('div');
      acts.className = 'acts';
      acts.append(...buttons);
      item.append(acts);
    }
    list.append(item);
  }
  return list;
}

/** Voice answers and card buttons share the same stored briefing. Refresh all
 * copies, including a card in an older chat, from the authoritative state. */
export function refreshBriefingCards(cards = [], { replace = false } = {}) {
  const updated = new Map(cards.filter((card) => card?.kind === 'brief' && card.id).map((card) => [String(card.id), card]));
  if (replace) {
    briefingCards.clear();
    briefingSnapshotKnown = true;
  }
  for (const [id, card] of updated) briefingCards.set(id, card);
  for (const el of document.querySelectorAll('.card')) {
    if (el.card?.kind !== 'brief' || (!replace && !updated.has(String(el.card.id)))) continue;
    const next = currentBriefingCard(el.card);
    if (JSON.stringify(el.card) === JSON.stringify(next)) continue;
    el.card = next;
    fill(el);
  }
}

function currentBriefingCard(card) {
  if (card?.kind !== 'brief' || !card.id) return card;
  return briefingCards.get(String(card.id)) || (briefingSnapshotKnown
    ? { ...card, offer: false, status: 'unavailable' } : card);
}

function responseCard(result, previous) {
  if (result?.card?.kind === 'brief') return result.card;
  const record = result?.record;
  if (!record || String(record.id) !== String(previous.id)) return null;
  return { ...previous, ...record.card, kind: 'brief', id: record.id, title: record.title || previous.title,
    lines: record.lines || record.card?.lines || previous.lines, items: record.items || record.card?.items || previous.items,
    status: record.status, offer: record.status === 'offered' };
}

/**
 * Whether a briefing's item opens a web page (its own address, not a calendar feed's, or a letter in Gmail), for his
 * website, which opens the window for one in the tap itself (shim.js); a task or an event is shown in his window.
 */
function opensPage(item) {
  if (item?.kind === 'mail' && item.mailId) return true;
  try {
    const address = new URL(String(item?.url || ''));
    return address.protocol === 'https:' && !/(?:\.ics$|\/(?:ical|feeds?)(?:\/|$))/i.test(address.pathname);
  } catch {
    return false;
  }
}

async function briefingAction(el, op, itemId = '', web = false) {
  if (el.briefingPending) return;
  el.briefingPending = true;
  fill(el);
  try {
    const result = await chrome.runtime.sendMessage({ type: 'jester/briefings', op, id: el.card.id, ...(itemId ? { itemId } : {}), ...(web ? { web: true } : {}) });
    if (result?.ok) {
      const card = responseCard(result, el.card);
      if (card) {
        el.card = card;
        refreshBriefingCards([card]);
      }
      if (result.navigate) document.dispatchEvent(new CustomEvent('jester/briefing-navigate', { detail: result.navigate }));
      if (result.view) showBriefingView(result.view);
      el.briefingError = '';
    } else el.briefingError = String(result?.error || 'That action could not finish. Please try again.');
  } catch { el.briefingError = 'That action could not finish. Please try again.'; }
  finally { el.briefingPending = false; fill(el); }
}

/** Calendar feeds often have no original event page. Keep those event details
 * in Jester instead of opening a subscription address or guessing a provider. */
export function showBriefingView(view, document = globalThis.document) {
  if (view?.kind !== 'calendar' || !Array.isArray(view.items)) return null;
  const priorFocus = document.activeElement;
  const dialog = document.createElement('dialog');
  dialog.className = 'briefing-dialog';
  dialog.setAttribute('aria-label', String(view.title || 'Calendar'));
  const heading = document.createElement('h2');
  heading.textContent = String(view.title || 'Calendar');
  const close = document.createElement('button');
  close.type = 'button';
  close.className = 'briefing-dialog-close';
  close.textContent = 'Close';
  close.setAttribute('aria-label', 'Close calendar');
  const finish = () => { dialog.remove(); priorFocus?.focus?.(); };
  close.addEventListener('click', () => typeof dialog.close === 'function' ? dialog.close() : finish());
  dialog.addEventListener('close', finish);
  const list = document.createElement('ul');
  list.className = 'briefing-items';
  for (const item of view.items.slice(0, 100)) {
    if (!item || typeof item.title !== 'string') continue;
    const row = document.createElement('li');
    const words = document.createElement('div');
    const title = document.createElement('strong');
    title.textContent = item.title;
    words.append(title);
    if (item.detail) {
      const detail = document.createElement('p');
      detail.textContent = String(item.detail);
      words.append(detail);
    }
    if (item.source) {
      const source = document.createElement('span');
      source.className = 'briefing-item-source';
      source.textContent = String(item.source);
      words.append(source);
    }
    row.append(words); list.append(row);
  }
  dialog.append(heading, close, list);
  document.body.append(dialog);
  if (typeof dialog.showModal === 'function') dialog.showModal();
  else dialog.setAttribute('open', '');
  close.focus?.();
  return dialog;
}

function briefingDetails(el, view) {
  if (el.card.kind !== 'brief' || !view.items?.length) return null;
  const details = document.createElement('details');
  details.className = 'briefing-details';
  details.open = el.briefDetails?.open === true;
  el.briefDetails = details;
  const summary = document.createElement('summary');
  summary.textContent = 'See more';
  summary.setAttribute('aria-label', `See more: ${view.title}`);
  details.append(summary);
  if (view.lines?.length) {
    const facts = document.createElement('ul');
    facts.className = 'facts';
    for (const line of view.lines) {
      const fact = document.createElement('li');
      fact.textContent = line;
      facts.append(fact);
    }
    details.append(facts);
  }
  const list = document.createElement('ul');
  list.className = 'briefing-items';
  for (const item of view.items) {
    if (!item || typeof item.title !== 'string' || !['event', 'task', 'mail', 'page', 'activity'].includes(item.kind)) continue;
    const row = document.createElement('li');
    const words = document.createElement('div');
    const heading = document.createElement('strong');
    heading.textContent = item.title;
    words.append(heading);
    if (item.detail) {
      const detail = document.createElement('p');
      detail.textContent = String(item.detail);
      words.append(detail);
    }
    if (item.source) {
      const source = document.createElement('span');
      source.className = 'briefing-item-source';
      source.textContent = String(item.source);
      words.append(source);
    }
    row.append(words);
    if (el.card.status !== 'unavailable' && item.id && ['event', 'task', 'mail', 'page'].includes(item.kind) && (item.kind !== 'page' || item.url)) {
      const open = document.createElement('button');
      open.type = 'button';
      open.className = 'act worded';
      open.textContent = 'Open';
      open.disabled = !!el.briefingPending;
      open.setAttribute('aria-label', `Open ${item.title}`);
      open.addEventListener('click', () => briefingAction(el, 'open', item.id, opensPage(item)));
      row.append(open);
    }
    list.append(row);
  }
  details.append(list);
  return details;
}

// ——— Drawing the new kinds: words as text, pictures from https only, links to the system's browser ———

const make = (tag, className = '', text = '') => {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text) node.textContent = text;
  return node;
};

/** A picture from the web: lazy, sent nowhere it came from, and gone if it doesn't load. */
function picture(src, className, hide = null) {
  const img = make('img', className);
  img.src = src;
  img.alt = '';
  img.loading = 'lazy';
  img.decoding = 'async';
  img.referrerPolicy = 'no-referrer';
  img.addEventListener('error', () => {
    img.hidden = true;
    if (hide) hide.hidden = true;
  });
  return img;
}

/** A link out: a page of the web, opened by the system (the iPhone app sends other sites to Safari). */
function outLink(url, className) {
  const link = make('a', className);
  link.href = url;
  link.target = '_blank';
  link.rel = 'noopener noreferrer';
  return link;
}

function searchBody(search) {
  const body = make('div', 'search-body');
  if (search.sites.length) {
    const sites = make('div', 'search-sites');
    sites.append(...search.sites.map((site) => make('span', 'site-chip', site)));
    body.append(sites);
  }
  if (search.image) {
    const thumb = outLink(search.image.url, 'search-thumb');
    thumb.setAttribute('aria-label', search.image.title);
    thumb.append(picture(search.image.src, '', thumb));
    body.append(thumb);
  }
  if (search.snippet) body.append(make('p', 'search-snippet', search.snippet));
  if (search.links.length) {
    const list = make('ul', 'search-links');
    for (const one of search.links) {
      const item = make('li');
      const link = outLink(one.url, 'search-link');
      // The site's icon, or its first letter where it has none (or it doesn't load).
      const mark = make('span', 'favicon', one.site.charAt(0).toUpperCase());
      if (one.icon) {
        const image = picture(one.icon, '');
        image.addEventListener('load', () => mark.classList.add('pictured'));
        mark.append(image);
      }
      const words = make('span', 'search-link-words');
      words.append(make('span', 'search-link-title', one.title), make('span', 'search-link-site', one.site));
      link.append(mark, words);
      item.append(link);
      list.append(item);
    }
    body.append(list);
  }
  return body;
}

function weatherBody(weather) {
  const body = make('div', 'weather-body');
  const now = make('div', 'wx-now');
  if (weather.temp) now.append(make('span', 'wx-temp', weather.temp));
  if (weather.high || weather.low) {
    const range = make('span', 'wx-range');
    if (weather.high) range.append(make('span', '', `H ${weather.high}`));
    if (weather.low) range.append(make('span', '', `L ${weather.low}`));
    now.append(range);
  }
  if (now.children?.length !== 0) body.append(now);
  if (weather.facts.length) {
    const facts = make('ul', 'wx-facts');
    for (const fact of weather.facts) {
      const item = make('li');
      item.title = fact.label;
      item.setAttribute('aria-label', `${fact.label}: ${fact.text}`);
      item.append(icon(fact.icon), fact.text);
      facts.append(item);
    }
    body.append(facts);
  }
  if (weather.summary) body.append(make('p', 'wx-summary', weather.summary));
  if (weather.hours.length) {
    const hours = make('ol', 'wx-hours');
    for (const hour of weather.hours) {
      const item = make('li');
      item.append(make('span', 'wx-hour', hour.t), icon(hour.icon), make('span', 'wx-hour-temp', hour.temp));
      if (hour.chance) item.append(make('span', 'wx-hour-chance', `${hour.chance}%`));
      hours.append(item);
    }
    body.append(hours);
  }
  return body;
}

/** What he did, a row each: a spinner while it goes, then a tick or a cross, and how it went. */
function stepsList(steps) {
  const list = make('ul', 'tool-steps');
  for (const step of steps) {
    const item = make('li', step.state);
    const dot = make('span', 'step-dot');
    dot.setAttribute('aria-hidden', 'true');
    if (step.state !== 'doing') dot.append(icon(step.state === 'ok' ? 'i-tick' : 'i-close'));
    const words = make('div', 'step-words');
    words.append(make('strong', '', step.label));
    if (step.text) words.append(make('span', 'detail', step.text));
    item.setAttribute('aria-label', `${step.label}: ${step.state === 'doing' ? 'working on it' : step.state === 'ok' ? 'done' : 'didn’t work'}${step.text ? `. ${step.text}` : ''}`);
    item.append(dot, words);
    list.append(item);
  }
  return list;
}

/** Their answer to his question, typed for them: what he'd take from the box (conversation.js `told`). */
async function okAnswer(node, option) {
  if (node.okPending) return;
  node.okPending = true;
  node.okError = '';
  fill(node);
  try {
    // With the question it was on: one that's over answers nothing, not the one asked since (main.js talk-type).
    const result = await chrome.runtime.sendMessage({ type: 'jester/talk-type', text: option, ...(node.card?.id ? { asking: String(node.card.id) } : {}) });
    if (result?.ok === false) throw new Error(String(result.error || ''));
    node.okAnswer = option;
  } catch {
    node.okError = 'That didn’t go through. Try again.';
  } finally {
    node.okPending = false;
    fill(node);
  }
}

function okOptions(node, view) {
  const row = make('div', 'ok-options');
  view.options.forEach((option, index) => {
    const button = make('button', `act worded ok-option${index === 0 ? ' yes' : ''}`, option);
    button.type = 'button';
    button.disabled = !!node.okPending;
    button.setAttribute('aria-label', `${option}: ${view.title}`);
    button.addEventListener('click', () => okAnswer(node, option));
    row.append(button);
  });
  return row;
}

function linkButton(url, title) {
  const link = outLink(url, 'act worded');
  link.setAttribute('aria-label', `Open ${title}`);
  link.append(icon('i-open'), 'Open');
  return link;
}

function goButton(place) {
  const button = make('button', 'act worded go');
  button.type = 'button';
  button.dataset.go = place;
  button.title = GO_PLACES[place].label;
  button.setAttribute('aria-label', GO_PLACES[place].label);
  button.append(GO_PLACES[place].text, icon('i-forward'));
  return button;
}

/** A tap felt, in his iPhone app (page.js); nothing anywhere else. */
function feel(style) {
  try {
    globalThis.jesterPhone?.haptic?.(style);
  } catch {
    /* no app to feel it */
  }
}

/**
 * The × in a card's corner, on the phone's row only (phone.js asks for it: `close`). It only takes the card away:
 * nothing it's of is answered, stopped or paused.
 */
function closeButton(el) {
  const button = make('button', 'card-close');
  button.type = 'button';
  button.title = 'Close this card';
  button.setAttribute('aria-label', 'Close this card');
  button.append(icon('i-close'));
  button.addEventListener('click', (event) => {
    event.stopPropagation();
    el.onClose?.(el);
  });
  return button;
}

/** A task at work on their Mac: the step it's on, a spinner beside it. */
function macStep(view) {
  const line = make('div', 'mac-step');
  const dot = make('span', 'step-dot');
  dot.setAttribute('aria-hidden', 'true');
  line.append(dot, make('span', 'mac-step-text', view.live.step || 'Starting…'));
  return line;
}

/** Its Stop, or that it's being stopped. */
function stopButton(el, view) {
  const stopping = view.live.stop === 'stopping';
  const button = make('button', `act worded danger mac-stop${stopping ? ' stopping' : ''}`);
  button.type = 'button';
  button.disabled = stopping;
  button.title = stopping ? 'Stopping it' : 'Stop this task';
  button.setAttribute('aria-label', stopping ? `Stopping: ${view.title}` : `Stop: ${view.title}`);
  if (!stopping) button.append(icon('i-stop'));
  button.append(stopping ? 'Stopping…' : 'Stop');
  button.addEventListener('click', () => {
    if (button.disabled) return;
    feel('medium');
    el.onStop?.(el.card);
  });
  return button;
}

// ——— What's playing: its buttons and its volume, done on their Mac (`jester/media`) ———

/** How long after their own tap an answer to an earlier "what's playing?" is old news, and not shown. */
const MEDIA_SETTLE_MS = 1500;
/** Another song asked for: what's playing is asked again this long after, once the player's on it. */
const MEDIA_FOLLOW_MS = 1200;

/** What their Mac said is playing, as this card: null is nothing at all (no player open). */
function mediaCard(before, media) {
  if (media && typeof media === 'object') return { ...media, kind: 'media', ...(media.mac || !before.mac ? {} : { mac: before.mac }) };
  return { kind: 'media', ...(before.mac ? { mac: before.mac } : {}), app: before.app, state: 'stopped', title: '', at: Date.now() + skew };
}

/** Taken from their Mac's answer: drawn again only when more than where the song is has changed. */
function tookMedia(el, next) {
  const before = el.card;
  el.card = next;
  const same = (card) => JSON.stringify({ ...card, position: 0, at: 0 });
  if (same(before) === same(next) && !el.mediaError) return void mediaTick(el);
  // Not while their finger's on the volume: drawing it again would take it from under them.
  if (el.sliding) return void (el.mediaRedraw = true);
  fill(el);
}

/** Their tap on a player's button, or the volume let go: shown done at once, then done on their Mac. */
async function mediaAction(el, op, value) {
  const before = el.card;
  feel('selection');
  el.mediaAt = Date.now();
  el.mediaError = '';
  el.card = mediaNext(before, op, value, Date.now() + skew);
  fill(el);
  try {
    const result = await chrome.runtime.sendMessage({ type: 'jester/media', op, ...(op === 'volume' ? { value: el.card.volume } : {}), ...(before.mac ? { mac: before.mac } : {}) });
    if (!result?.ok) throw new Error(String(result?.error || ''));
    if (Object.hasOwn(result, 'media')) tookMedia(el, mediaCard(el.card, result.media));
    if (op === 'next' || op === 'previous') setTimeout(() => refreshMedia(el, { force: true }), MEDIA_FOLLOW_MS);
  } catch {
    el.card = before;
    el.mediaError = 'Couldn’t reach the music on your Mac. Try again.';
    fill(el);
  }
}

/**
 * What's playing, asked afresh (phone.js, every few seconds while the card's in view): taken unless they've tapped
 * since it was asked, which says more than it can.
 * @returns {Promise<void>}
 */
export async function refreshMedia(el, { force = false } = {}) {
  if (el?.card?.kind !== 'media' || (el.mediaAsking && !force)) return;
  el.mediaAsking = true;
  const asked = Date.now();
  try {
    const result = await chrome.runtime.sendMessage({ type: 'jester/media', op: 'now', ...(el.card.mac ? { mac: el.card.mac } : {}) });
    if (!result?.ok || !Object.hasOwn(result, 'media')) return;
    if ((el.mediaAt || 0) > asked || Date.now() - (el.mediaAt || 0) < MEDIA_SETTLE_MS) return;
    tookMedia(el, mediaCard(el.card, result.media));
  } catch {
    /* asked again in a moment */
  } finally {
    el.mediaAsking = false;
  }
}

/** The song's bar and its time, moved along to now: between their Mac's answers, the card plays along by itself. */
export function mediaTick(el, now = Date.now() + skew) {
  if (el?.card?.kind !== 'media' || !el.querySelector) return;
  const view = mediaView(el.card, now);
  const at = el.querySelector('.media-at');
  if (at) at.textContent = mediaClock(view.media.position);
  const bar = el.querySelector('.media-bar > b');
  if (bar && view.media.duration) bar.style.width = `${Math.min(100, (view.media.position / view.media.duration) * 100)}%`;
}

function mediaButton(el, op, glyph, label, className = '') {
  const button = make('button', `media-button${className ? ` ${className}` : ''}`);
  button.type = 'button';
  button.title = label;
  button.setAttribute('aria-label', label);
  button.append(icon(glyph));
  button.addEventListener('click', () => mediaAction(el, op));
  return button;
}

/** The song's art in the card's corner, the note where it has none (or it doesn't load). */
function mediaArt(view) {
  const art = make('span', 'glyph media-art');
  art.append(icon('i-music'));
  if (view.media.art) {
    const image = picture(view.media.art, '');
    image.addEventListener('load', () => art.classList.add('pictured'));
    art.append(image);
  }
  return art;
}

function mediaBody(el, view) {
  const { media } = view;
  const body = make('div', 'media-body');
  if (media.duration) {
    const bar = make('div', 'media-bar');
    bar.setAttribute('aria-hidden', 'true');
    const fill$ = make('b');
    fill$.style.width = `${Math.min(100, (media.position / media.duration) * 100)}%`;
    bar.append(fill$);
    const times = make('div', 'media-times');
    times.append(make('span', 'media-at', mediaClock(media.position)), make('span', 'media-length', mediaClock(media.duration)));
    body.append(bar, times);
  }
  const controls = make('div', 'media-controls');
  const playing = media.state === 'playing';
  controls.append(
    mediaButton(el, 'previous', 'i-previous', 'Previous song'),
    mediaButton(el, 'toggle', playing ? 'i-pause' : 'i-play', playing ? 'Pause' : 'Play', 'main'),
    mediaButton(el, 'next', 'i-next', 'Next song')
  );
  body.append(controls);
  if (media.volume !== null) {
    const volume = make('label', 'media-volume');
    const slider = make('input');
    slider.type = 'range';
    slider.min = '0';
    slider.max = '100';
    slider.step = '1';
    slider.value = String(media.volume);
    slider.setAttribute('aria-label', 'Volume');
    slider.style.setProperty('--level', `${media.volume}%`);
    slider.addEventListener('input', () => {
      el.sliding = true;
      slider.style.setProperty('--level', `${slider.value}%`);
    });
    slider.addEventListener('change', () => {
      el.sliding = false;
      el.mediaRedraw = false;
      mediaAction(el, 'volume', Number(slider.value));
    });
    volume.append(icon('i-volume'), slider);
    body.append(volume);
  }
  if (el.mediaError) {
    const error = make('span', 'briefing-error', el.mediaError);
    error.setAttribute('role', 'status');
    body.append(error);
  }
  return body;
}

/**
 * What he's asking now, from `jester/asking` ({id, question, options, chat} or null): every card of a question asked
 * live that isn't being asked any more shows it answered.
 */
export function tookAsking(next) {
  const before = asking.current;
  asking.current = next && typeof next === 'object' && next.id ? { ...next, id: String(next.id) } : null;
  if (asking.current) {
    asking.seen.add(asking.current.id);
    // An email waiting on their OK comes with its box's view.
    if (asking.current.compose) rememberCompose(asking.current.id, asking.current.compose);
  }
  // A question that's over: its email's draft is let go, once there's nothing more to come of it (on its way, it
  // stays, for main to say it's gone).
  if (before?.id && before.id !== asking.current?.id) {
    const view = cleanView(asking.composed.get(before.id));
    if (view && (view.status === 'open' || view.status === 'sent' || view.status === 'cancelled')) forgetCompose(view.id);
  }
  for (const node of document.querySelectorAll('.card')) if (node.card?.kind === 'ok') fill(node);
}

/**
 * An email's box changed: `jester/compose-changed` (an edit from another of their screens, a send finishing or
 * failing), or main's answer to a tap here. The view is kept for its question or its reply, the box drawn again in
 * place (a field in use keeps its caret) and any card that shows it follows.
 * @param {{source?:string, compose?:object}} message
 * @returns {boolean} whether it's an email's view
 */
export function tookCompose(message) {
  const compose = message?.compose;
  const view = cleanView(compose);
  if (!view) return false;
  if (message.source === 'offer' || view.source === 'offer') {
    const offer = offersKnown.get(view.id);
    if (offer) offersKnown.set(view.id, { ...offer, compose: newer(offer.compose, compose) });
    takeCompose(compose);
    for (const node of document.querySelectorAll('.card')) if (node.card?.offerIds?.includes?.(view.id) || (node.card?.kind === 'offers' && node.card.ids?.includes?.(view.id))) fill(node);
    return true;
  }
  const cardId = composedBy.get(view.id) || (asking.current?.compose && String(asking.current.compose.id) === view.id ? asking.current.id : view.id);
  rememberCompose(cardId, compose);
  takeCompose(compose);
  for (const node of document.querySelectorAll('.card')) if (node.card?.kind === 'ok' && String(node.card.id) === cardId) fill(node);
  return true;
}

// The page hears of an email's box changing on its own (main: jester/compose-changed), and of a question that came with
// its email beside it rather than in it.
try {
  globalThis.chrome?.runtime?.onMessage?.addListener?.((message) => {
    if (message?.type === 'jester/compose-changed') tookCompose(message);
    else if (message?.type === 'jester/asking' && message.compose && message.asking?.id) rememberCompose(String(message.asking.id), message.compose);
  });
} catch {
  /* a page with no messages: nothing to hear */
}

/** The email box's way to main: each op is one `jester/compose` message, and its answer is taken in as it comes. */
function composeTransport(view) {
  const call = async (op, extra, rev) => {
    try {
      const reply = await chrome.runtime.sendMessage({ type: 'jester/compose', op, id: view.id, source: view.source, rev, ...extra });
      if (reply?.compose) tookCompose({ source: view.source, compose: reply.compose });
      return reply && typeof reply === 'object' ? reply : { ok: false, error: 'offline' };
    } catch {
      return { ok: false, error: 'offline' };
    }
  };
  return {
    edit: (patch, rev) => call('edit', { patch }, rev),
    send: (patch, rev) => call('send', { patch }, rev),
    cancel: (rev) => call('cancel', {}, rev),
    undo: (rev) => call('undo', {}, rev)
  };
}

/** What the email box counts the undo seconds by: main's clock, as everything timed here is. */
const composeOptions = () => ({ now: () => Date.now() + skew, feel });

const onPhone = () => !!globalThis.document?.documentElement?.classList?.contains?.('phone');

/**
 * A card that is an email box. The box is made once for its email and kept: drawn again, it's updated in place, so a
 * field in use keeps its caret, and the draft is the user's own (compose-box.js), whatever the card does around it.
 */
function fillCompose(el, view) {
  const compose = view.compose;
  const id = cleanView(compose).id;
  // The × only once it's over (sent, not sent, failed). While it's open or going, the card can't be put away: closing sends
  // and cancels nothing, so the email would stay waiting on a spoken yes with the box they'd have read it in gone.
  const closable = !!el.onClose && SETTLED.has(cleanView(compose).status);
  el.dataset.kind = 'ok';
  el.className = `card compose-card${closable ? ' closable' : ''}${view.tone ? ` ${view.tone}` : ''}`;
  el.hidden = false;
  if (el.composeEl?.composeId === id) {
    updateComposeBox(el.composeEl, compose);
    // Its status may have changed since (it's sent, or failed): the × comes, or goes, with it.
    syncClose(el, closable);
    return undefined;
  }
  // A box made afresh (the first time, or another email's): its keyboard, if it had it, put back.
  const held = captureFocus();
  disposeBox(el.composeEl);
  el.composeEl = composeBox(compose, composeTransport(cleanView(compose)), composeOptions());
  el.composeClose = null;
  // Its × first, so it can stay at the corner (sticky, compose.css) while the box scrolls under it.
  el.replaceChildren(...(closable ? [(el.composeClose = closeButton(el))] : []), el.composeEl);
  restoreFocus(held);
  el.composeFresh = true;
  announceCompose(el);
  return undefined;
}

/** The statuses of an email box in which nothing more can come of it: its card may be put away. */
const SETTLED = new Set(['sent', 'cancelled', 'failed']);

/** A card's × added or taken off in place (the box under it is left alone, so a field in use keeps its keyboard). */
function syncClose(el, wanted) {
  if (wanted && !el.composeClose) {
    el.composeClose = closeButton(el);
    el.prepend(el.composeClose);
  } else if (!wanted && el.composeClose) {
    el.composeClose.remove();
    el.composeClose = null;
  }
}

/**
 * An email box has just come onto a card that may already be on the page (a reply drafted under an email that came a
 * moment ago): the page is told, so its screen can scroll to it (phone.js). A card made with its box is placed by the
 * page itself.
 */
function announceCompose(el) {
  if (!el.composeFresh) return;
  el.composeFresh = false;
  try {
    el.dispatchEvent?.(new CustomEvent('jester-compose-shown', { bubbles: true }));
  } catch {
    /* no events here */
  }
}

function fill(el) {
  const card = el.card;
  let view = cardView(card, { ...state, offers: offersKnown, asking, clock: Date.now() + skew });
  // Answered from this card: what was said, at once, rather than when he's next heard from.
  if (card.kind === 'ok' && el.okAnswer && view.status === 'open') view = { ...view, label: 'Answered', detail: `You said: ${el.okAnswer}`, options: [], status: 'answered', tone: 'settled' };
  // His line can reach the page before the list that holds what it made: until the list's been asked again, a card
  // that isn't in it is shown as what it's of, and not as finished.
  if (view.gone && !el.settled) view = { ...view, detail: '', tone: '', gone: false };
  // An email waiting on their OK: the email box, which keeps itself up to date in place.
  if (view.compose) return fillCompose(el, view);
  // Their keyboard's in this card's email box: not drawn again under their fingers, but once it's put away.
  if (el.composeEl && isEditing(el)) {
    el.composeStale = true;
    return undefined;
  }
  el.composeUsed = false;
  // A person's email draws its offers its own way (mailBlock): its reply's words, Send, Edit, Undo, its steps.
  const mailed = card.kind === 'mail' && card.offerIds?.length > 0;
  const offered = mailed ? null : view.rows || (card.offerIds?.length ? offerRows(card.offerIds.map(String), offersKnown) : null);
  // A reply being changed keeps its place and what's typed when the card's drawn again.
  const typing = el.querySelector?.('textarea.mail-reply-edit');
  const caret = typing && document.activeElement === typing ? typing.selectionStart : null;
  // Its kind, for the colour of its edge on the phone (phone.css: --card-edge).
  el.dataset.kind = String(card.kind || 'task');
  el.className = `card${card.kind === 'brief' ? ' briefing-card' : ''}${offered || mailed || card.kind === 'offers' ? ' offer-card' : ''}${el.dataset.compact ? ' compact' : ''}${view.tone ? ` ${view.tone}` : ''}${view.due ? ' timer' : ''}${el.onClose ? ' closable' : ''}${view.live ? ' mac-task' : ''}`;
  const parts = [];
  // The song's art where another card has its icon.
  if (view.media) parts.push(mediaArt(view));
  else if (view.tick === null) {
    const glyph = document.createElement('span');
    glyph.className = 'glyph';
    glyph.append(icon(view.icon));
    parts.push(glyph);
  } else {
    const box = document.createElement('button');
    box.type = 'button';
    box.className = 'tick';
    box.setAttribute('role', 'checkbox');
    box.setAttribute('aria-checked', String(view.tick));
    box.setAttribute('aria-label', view.tick ? `Put back: ${view.title}` : `Done: ${view.title}`);
    box.title = view.tick ? 'Put it back on the list' : 'Tick it off';
    box.append(icon('i-tick'));
    box.addEventListener('click', () => act(view.tick ? 'undo' : 'done', card));
    parts.push(box);
  }
  const words = document.createElement('div');
  words.className = 'words';
  const label = document.createElement('span');
  label.className = 'label';
  label.textContent = view.label;
  const title = document.createElement('span');
  title.className = 'title';
  title.textContent = view.title;
  words.append(label);
  if (view.title) words.append(title);
  if (view.due) {
    const count = document.createElement('span');
    count.className = 'detail count';
    count.dataset.due = String(view.due);
    count.dataset.span = String(view.span || 0);
    const bar = document.createElement('i');
    bar.className = 'bar';
    bar.append(document.createElement('b'));
    words.append(count, bar);
  } else if (view.detail) {
    const detail = document.createElement('span');
    detail.className = 'detail';
    detail.textContent = view.detail;
    words.append(detail);
  }
  if (view.lines?.length && !(card.kind === 'brief' && view.items?.length)) {
    const list = document.createElement('ul');
    list.className = 'facts';
    for (const line of view.lines) {
      const item = document.createElement('li');
      item.textContent = line;
      list.append(item);
    }
    words.append(list);
  }
  if (view.search) words.append(searchBody(view.search));
  if (view.weather) words.append(weatherBody(view.weather));
  if (view.steps?.length) words.append(stepsList(view.steps));
  if (view.live) words.append(macStep(view));
  if (view.options?.length) words.append(okOptions(el, view));
  if (el.okError) {
    const error = document.createElement('span');
    error.className = 'briefing-error';
    error.setAttribute('role', 'status');
    error.textContent = el.okError;
    words.append(error);
  }
  const details = briefingDetails(el, view);
  if (details) words.append(details);
  const rows = offered ? offerList(el, offered) : mailed ? mailBlock(el, card.offerIds.map(String)) : null;
  // A reply drafted as an email box has the card's whole width, under the email's own words.
  const wide = rows?.hasCompose === true;
  if (rows && !wide) words.append(rows);
  if (el.offerError) {
    const error = document.createElement('span');
    error.className = 'briefing-error';
    error.setAttribute('role', 'status');
    error.textContent = el.offerError;
    words.append(error);
  }
  if (el.briefingError) {
    const error = document.createElement('span');
    error.className = 'briefing-error';
    error.setAttribute('role', 'status');
    error.textContent = el.briefingError;
    words.append(error);
  }
  parts.push(words);
  if (wide) {
    rows.classList.add('mail-compose');
    parts.push(rows);
  }
  // Its player's buttons and volume, across the card under the song.
  if (view.media) parts.push(mediaBody(el, view));
  const acts = document.createElement('div');
  acts.className = 'acts';
  if (view.live?.stop && el.onStop) acts.append(stopButton(el, view));
  for (const action of view.actions.filter((name) => ACTIONS[name])) {
    const { label: name, icon: glyph, text: said } = ACTIONS[action];
    // Beside the card's own × (the phone's row), a timer's Cancel says so: two ×s, one closing the card and one
    // cancelling the timer, would be a guess.
    const text = said || (el.onClose && (action === 'cancel' || action === 'remove') ? name : '');
    const button = document.createElement('button');
    button.type = 'button';
    button.className = `act${text ? ' worded' : ''}${action === 'remove' || action === 'cancel' ? ' danger' : ''}`;
    button.title = name;
    button.setAttribute('aria-label', `${name}: ${view.title}`);
    button.append(icon(glyph));
    if (text) button.append(text);
    if (action.startsWith('brief-')) {
      button.disabled = !!el.briefingPending || card.status === 'reading';
      button.addEventListener('click', () => briefingAction(el, action.slice('brief-'.length)));
    } else if (action.startsWith('offer-')) {
      if (action === 'offer-yes') button.classList.add('yes');
      button.disabled = !!el.offerPending;
      button.addEventListener('click', () => offerAction(el, action.slice('offer-'.length), view.offerIds || []));
    } else button.addEventListener('click', () => act(action, card));
    acts.append(button);
  }
  if (view.link) acts.append(linkButton(view.link, view.title));
  // Where this card leads: Controls from what his scripts did, all the tasks from one of them.
  for (const place of [...new Set([...(view.go || []), ...(el.goTo ? [el.goTo] : [])])].filter((name) => GO_PLACES[name])) acts.append(goButton(place));
  if (acts.childElementCount) parts.push(acts);
  if (el.onClose) parts.push(closeButton(el));
  el.replaceChildren(...parts);
  el.classList?.toggle?.('has-compose', wide);
  announceCompose(el);
  // Asked for on a phone (phone.css); the Mac's window asks its questions in its own: until it has an email box to
  // show, a question's card isn't there.
  if (card.kind === 'ok') el.hidden = !onPhone();
  if (el.composeEl && !el.composeUsed) {
    disposeBox(el.composeEl);
    el.composeEl = null;
  }
  el.composeStale = false;
  if (caret !== null) {
    const again = el.querySelector('textarea.mail-reply-edit');
    again?.focus();
    again?.setSelectionRange(caret, caret);
  }
}

/**
 * A card's element, drawn from the list as it stands and again whenever it changes.
 * @param {object} card  what it's of: {kind:'task', id, type, text}, or {kind:'note'|'remembered', title, rel, snippet}
 * @param {{compact?:boolean, go?:string, close?:(el:object)=>void, stop?:(card:object)=>void}} [options]  compact: one
 *   line, for the shelf; go: a button to there too (GO_PLACES), as the phone's row has on its tasks; close: an × in
 *   its corner that calls this (the phone's row: phone.js takes it away); stop: what a Mac task's Stop calls
 */
export function cardElement(card, { compact = false, go = '', close = null, stop = null } = {}) {
  const el = document.createElement('div');
  el.card = currentBriefingCard(card);
  if (compact) el.dataset.compact = '1';
  // Not data-go on the card itself: a tap anywhere on it would go there (home.js).
  if (go && GO_PLACES[go]) el.goTo = go;
  if (typeof close === 'function') el.onClose = close;
  if (typeof stop === 'function') el.onStop = stop;
  // Drawn again, now, what waited while their keyboard was in an email box.
  el.addEventListener?.('focusout', () =>
    setTimeout(() => {
      if (el.composeStale && !isEditing(el)) fill(el);
    }, 0)
  );
  fill(el);
  // Once it's on the page: a timer on it starts the count. One the list doesn't hold yet asks for the list.
  queueMicrotask(counting);
  if (card?.kind === 'task' && cardView(card, state).gone) settle();
  return el;
}

/** The list asked for once, for however many cards were made before it arrived. */
let settling = null;
function settle() {
  settling ||= refreshCards().finally(() => (settling = null));
}

/**
 * The same card, now of something newer (phone.js: a task's next step, a question answered): drawn again where it
 * is, rather than a new one put in its place, which would play its coming-in again and lose what's been done on it.
 * @param {{go?:string}} [options]
 */
export function updateCard(el, card, { go } = {}) {
  if (!el) return el;
  el.card = currentBriefingCard(card);
  if (go !== undefined) el.goTo = go && GO_PLACES[go] ? go : '';
  fill(el);
  queueMicrotask(counting);
  return el;
}

/** The list as it stands, asked afresh: at the start, and whenever main.js says it changed. */
export async function refreshCards() {
  took(await ask({ op: 'list' }));
  return state;
}

/** Told the list each time it changes: the shelf, the Tasks screen, the count on its button. */
export function watchCards(watcher) {
  watchers.add(watcher);
  if (state.ok) watcher(state);
}

/** An action taken somewhere else in the page (the Tasks screen's box to add one): its answer is the new list. */
export const tookCards = took;

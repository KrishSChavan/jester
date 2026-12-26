/**
 * The phone redesign's review fixes (2026-12-07): the calendar's events as cards with his answer, a spoken yes that
 * shows on its card as said, the weather card asked for only by weather words and for the right day after midnight,
 * the assistant's own work card saying how a task really ended, notes that stay when they're asked to, a search's bar
 * only on the chat whose search it is, a replacement Apple key found while he runs, and links opened in the tap on
 * his website in a browser.
 */
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { readFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { registerHooks } from 'node:module';
import { calendarAsked, calendarDayOf, eventCards, EVENT_CARDS, weatherAsked } from '../desktop/src/main/work-cards.js';
import { weatherCard } from '../desktop/src/main/weather.js';
import { cardOf } from '../desktop/src/main/chat-archive.js';
import { createConversation } from '../desktop/src/main/conversation.js';
import { createConversationLog } from '../desktop/src/main/conversation-log.js';
import { createResearchPresentation } from '../desktop/src/main/research-presentation.js';
import { createApns } from '../desktop/src/main/apns.js';
import { createRemoteHands } from '../desktop/src/main/remote-hands.js';
import { rowOf } from '../desktop/src/home/phone.js';
import { okView } from '../desktop/src/home/cards.js';
import { isUp, toast, toastOf } from '../desktop/src/home/toasts.js';

const tick = () => new Promise((resolve) => setImmediate(resolve));
const dirs = [];
after(() => {
  for (const dir of dirs) fs.rmSync(dir, { recursive: true, force: true });
});
function scratch() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jester-phone-fixes-'));
  dirs.push(dir);
  return dir;
}

// ——— B. The calendar's events, as cards with his answer ———

test('their words asking about their calendar, and not about making a meeting', () => {
  for (const asked of ['what’s on my calendar tomorrow', 'do I have anything Friday', 'when’s my next meeting', 'what do I have today?', 'am I free this afternoon', 'how does my week look', 'any events this weekend?', 'What’s my schedule like on Dec 11'])
    assert.equal(calendarAsked(asked), true, asked);
  for (const said of ['schedule a meeting with Sam tomorrow', 'remind me about the meeting', 'add dentist to my calendar', 'tell me the current events', 'play some music', 'what time is it'])
    assert.equal(calendarAsked(said), false, said);
});

test('the day their words ask about, by this computer’s clock; what’s next is from now', () => {
  // Monday 7 December 2026, 10:00 here.
  const now = new Date(2026, 11, 7, 10, 0).getTime();
  const day = (d) => new Date(2026, 11, d).getTime();
  assert.deepEqual(calendarDayOf('what’s on my calendar', now), { from: day(7), to: day(8), next: false });
  assert.deepEqual(calendarDayOf('what’s on my calendar tomorrow', now), { from: day(8), to: day(9), next: false });
  assert.deepEqual(calendarDayOf('do I have anything Friday', now), { from: day(11), to: day(12), next: false });
  assert.deepEqual(calendarDayOf('anything next Monday', now), { from: day(14), to: day(15), next: false });
  assert.deepEqual(calendarDayOf('what’s my schedule on Dec 11th', now), { from: day(11), to: day(12), next: false });
  assert.deepEqual(calendarDayOf('this weekend', now), { from: day(12), to: day(14), next: false });
  assert.deepEqual(calendarDayOf('when’s my next meeting', now), { from: now, to: day(15), next: true });
});

test('the events as cards: at most four, none over already, the next alone, a page only when the event has one', () => {
  const now = new Date(2026, 11, 7, 10, 0).getTime();
  const at = (h, m = 0) => new Date(2026, 11, 7, h, m).getTime();
  const events = [
    { title: 'Standup', start: at(9), end: at(9, 15), allDay: false, place: '' },
    { title: 'Holiday party', start: new Date(2026, 11, 7).getTime(), end: new Date(2026, 11, 8).getTime(), allDay: true, place: '' },
    { title: 'CMPSC 465', start: at(11), end: at(12, 15), allDay: false, place: 'Westgate E201', url: 'https://canvas.example.edu/events/1' },
    { title: 'Dentist', start: at(14), end: at(15), allDay: false, place: '12 Main St', url: 'http://not-https.example/' },
    { title: 'Gym', start: at(17), end: at(18), allDay: false, place: '' },
    { title: 'Dinner', start: at(19), end: at(21), allDay: false, place: '' }
  ];
  const cards = eventCards(events, { from: new Date(2026, 11, 7).getTime(), to: new Date(2026, 11, 8).getTime(), now });
  assert.equal(cards.length, EVENT_CARDS);
  assert.deepEqual(cards.map((card) => card.title), ['Holiday party', 'CMPSC 465', 'Dentist', 'Gym'], 'standup is over');
  assert.deepEqual(cards[0], { kind: 'event', title: 'Holiday party', start: events[1].start, end: events[1].end, allDay: true });
  assert.deepEqual(cards[1], { kind: 'event', title: 'CMPSC 465', start: at(11), end: at(12, 15), where: 'Westgate E201', url: 'https://canvas.example.edu/events/1' });
  assert.equal('url' in cards[2], false, 'no https page, no link');
  for (const card of cards) assert.deepEqual(cardOf(card), card, 'as the chat keeps it');
  // What's next: the next one that starts from now, not one going on all day.
  assert.deepEqual(eventCards(events, { from: now, to: now + 7 * 86_400_000, now, next: true }).map((card) => card.title), ['CMPSC 465']);
  // A day gone by: its events as they were.
  assert.equal(eventCards(events, { from: new Date(2026, 11, 7).getTime(), to: new Date(2026, 11, 8).getTime(), now: at(23, 59) + 86_400_000 }).length, 4);
  assert.deepEqual(eventCards(null, { from: 0, to: 1, now }), []);
});

/** A conversation as desktop-phone-server.test.mjs makes it, with a real log, so cards and `untrusted` are kept. */
function jester({ eventCards: events = null, weather = null, assistant = null, onAnswered = () => undefined } = {}) {
  const log = createConversationLog({ file: path.join(scratch(), 'conversation.json') });
  const shown = [];
  const conversation = createConversation({
    chat: async () => ({ say: 'You have class at eleven.', do: '' }),
    speaker: { say: async () => undefined, stop: () => undefined },
    memory: log,
    recollections: { keep: async () => undefined, relevant: () => [] },
    commands: { knows: async () => false, risky: async () => false, run: async () => ({ outcome: { ok: true, text: 'Done.' } }) },
    assistant: assistant || { asking: false, running: false, asked: null, answer: () => undefined, cancel: () => undefined, async confirm() { return true; }, async inquire() { return null; } },
    show: (frame) => shown.push(frame),
    weatherCard: weather,
    eventCards: events,
    onAnswered
  });
  return { conversation, log, shown };
}

test('asked about their calendar, his answer carries the day’s events, and holds other people’s words', async () => {
  const card = { kind: 'event', title: 'CMPSC 465', start: Date.parse('2026-12-08T16:00:00Z'), end: Date.parse('2026-12-08T17:15:00Z'), where: 'Westgate E201' };
  const asked = [];
  const j = jester({ eventCards: async (text) => (asked.push(text), [card, { ...card, title: 'Gym' }]) });
  await j.conversation.told('what’s on my calendar tomorrow?');
  await tick();
  await tick();
  assert.deepEqual(asked, ['what’s on my calendar tomorrow?']);
  const line = j.log.entries().at(-1);
  assert.equal(line.who, 'jester');
  assert.deepEqual(line.cards.map((one) => one.title), ['CMPSC 465', 'Gym']);
  assert.equal(line.untrusted, true, 'a calendar’s titles are other people’s words');
  // Not about the calendar: nothing's read.
  const none = jester({ eventCards: async (text) => (asked.push(text), [card]) });
  await none.conversation.told('tell me a joke');
  await tick();
  assert.equal(asked.length, 1);
});

// ——— C. A spoken (or typed) answer shows on its card as said ———

test('their yes, no or words to his question are told before it’s answered, so the card says what they said', async () => {
  const answers = [];
  const told = [];
  const assistant = {
    asking: true,
    running: true,
    asked: { label: 'Send it to Trisha', options: [], open: false },
    answer: (value) => answers.push(value),
    cancel: () => undefined,
    reask: () => true
  };
  const j = jester({ assistant, onAnswered: (value) => told.push([value, answers.length]) });
  await j.conversation.told('Yes', { typed: true });
  await j.conversation.told('No', { typed: true });
  assert.deepEqual(answers, [true, false]);
  assert.deepEqual(told, [[true, 0], [false, 1]], 'told first, then answered');
  // Their own words, to a question only they can settle; "never mind" leaves it, and tells nothing.
  assistant.asked = { label: 'Which profile', options: ['Krish', 'Sandeep'], open: true };
  await j.conversation.told('Krish', { typed: true });
  await j.conversation.told('never mind', { typed: true });
  assert.deepEqual(told.map(([value]) => value), [true, false, 'Krish']);
  assert.deepEqual(answers.slice(2), ['Krish', null]);
});

test('main.js keeps the answer as said for the card: answered with it, gone only when nothing was', () => {
  const main = fs.readFileSync(new URL('../desktop/src/main/main.js', import.meta.url), 'utf8');
  const body = (name) => main.slice(main.indexOf(`function ${name}(`), main.indexOf('\n}\n', main.indexOf(`function ${name}(`)));
  assert.match(body('askingAnswered'), /answer === true \? 'Yes' : answer === false \? 'No'/);
  assert.match(body('askingAnswered'), /askingSaid\.set\(key, \{ id: waiting\.id, answer: words \}\)/);
  assert.match(body('showAsking'), /said\?\.id === was\.id \? said\.answer/);
  assert.match(body('showAsking'), /answer \? \{ status: 'answered', answer \} : \{ status: 'gone' \}/);
  // A page asking for the chat gets what's going on in it too, to take down what it missed ending.
  assert.match(main, /chat: currentChat\(key\), \.\.\.chatLive\(key\)/);
  assert.match(main, /const chatLive = \(key\) => \(\{ working: workNow\.get\(key\) \|\| null, asking: askingNow\.get\(key\) \|\| null \}\)/);
  // The assistant's own work card ends as the task did.
  assert.match(body('assistantWork'), /ok && !stopped \? \{ state: 'done' \} : \{ state: 'failed', text: stopped \? 'Stopped' : 'Didn’t work' \}/);
  // The weather for a place they named needs no location of theirs.
  assert.match(body('weatherCardFor'), /if \(!there && !whereabouts\?\.connected\) return null;/);
});

// ——— The weather card: asked by weather words, for the right day ———

test('the weather’s asked about by its words, not a song’s, a cold of theirs, or a hot dog and a cold brew', () => {
  for (const asked of ['what’s the weather tomorrow', 'will it rain friday', 'is it cold out', 'do I need a jacket'])
    assert.equal(weatherAsked(asked), true, asked);
  for (const said of ['order a hot dog and a cold brew', 'close the windows and turn on the hot spot', 'make a cold call then another cold call', 'play Purple Rain', 'put on November Rain on Spotify', 'I have a cold', 'I caught a cold, remind me to buy medicine', 'play Snow Patrol'])
    assert.equal(weatherAsked(said), false, said);
});

test('a forecast kept from before midnight: "tomorrow" is tomorrow’s, by date, not its second day', () => {
  // Fetched Sunday 6 December at 23:55 in New York (UTC−5); asked Monday at 00:30.
  const offset = -5 * 3600;
  const day0 = Date.parse('2026-12-06T05:00:00Z') / 1000;
  const days = Array.from({ length: 8 }, (_, i) => day0 + i * 86400);
  const forecast = { units: 'fahrenheit', offset, current: { time: day0 + 86_100, temperature: 30 }, hourly: { time: [], temperature: [] },
    daily: { time: days, code: days.map(() => 0), high: [40, 41, 42, 43, 44, 45, 46, 47], low: [20, 21, 22, 23, 24, 25, 26, 27], chance: days.map(() => 0) } };
  const now = Date.parse('2026-12-07T05:30:00Z');
  const tomorrow = weatherCard(forecast, { now, asked: 'weather tomorrow?' });
  assert.equal(tomorrow.label, 'Tomorrow');
  assert.equal(tomorrow.day, '2026-12-08');
  assert.equal(tomorrow.high, 42);
  const today = weatherCard(forecast, { now, asked: 'weather today' });
  assert.equal(today.day, '2026-12-07');
  assert.equal(today.high, 41);
  // A forecast with no day that's today there: no card, rather than the wrong day's.
  assert.equal(weatherCard(forecast, { now: Date.parse('2026-12-20T12:00:00Z'), asked: 'weather' }), null);
  // Past its end: none.
  assert.equal(weatherCard(forecast, { now, asked: 'weather next monday' }), null);
});

// ——— The assistant's own work card says how its task ended ———

const electron = `data:text/javascript,
  export const app = {}, BrowserWindow = {}, ipcMain = {};
  export const webContents = { getAllWebContents: () => [] };`;
registerHooks({ resolve: (specifier, context, next) => (specifier === 'electron' ? { url: electron, shortCircuit: true } : next(specifier, context)) });
const { createAssistant } = await import('../desktop/src/main/assistant.js');

test('a task over says whether it went, or was stopped, for its card on the phone', async () => {
  const busy = [];
  const assistant = createAssistant({
    driver: { call: async () => ({}) },
    openApp: async () => ({ ok: true, text: '' }),
    activate: async () => undefined,
    openUrl: async () => undefined,
    dispatch: async () => ({ ok: true, detail: '' }),
    listen: () => undefined,
    prompt: { show: () => undefined, hide: () => undefined },
    onBusy: (on, task) => busy.push([on, task]),
    platform: 'darwin'
  });
  await assistant.elsewhere('open notes', async () => ({ ok: true, text: 'Opened.' }));
  assert.deepEqual(busy.at(-1), [false, { kind: 'task', ok: true, stopped: false }]);
  await assistant.elsewhere('open notes', async () => ({ ok: false, text: 'It wasn’t there.' }));
  assert.deepEqual(busy.at(-1), [false, { kind: 'task', ok: false, stopped: false }]);
  const going = assistant.elsewhere('open notes', (signal) => new Promise((resolve) => signal.addEventListener('abort', () => resolve(null))));
  await tick();
  await assistant.cancel();
  await going;
  assert.deepEqual(busy.at(-1), [false, { kind: 'task', ok: false, stopped: true }]);
});

// ——— A search's bar: on the chat whose search it is ———

test('a search’s progress goes to the pages on its chat only, and only they can stop it', () => {
  const sent = [];
  const pages = [{ name: 'phone', viewing: 'phone-1' }, { name: 'mac', viewing: 'mac-1' }];
  const postRemote = (message, only) => {
    for (const page of pages) if (!only || only(page)) sent.push([page.name, message.research.active]);
  };
  let stopped = 0;
  const presentation = createResearchPresentation({ home: () => null, post: () => undefined, postTo: () => undefined, postRemote, viewingOf: (page) => page.viewing, stopButton: () => null });
  presentation.update({ active: true, phase: 'searching', label: 'Finding sources' }, { owner: 'a', stop: () => (stopped += 1), key: 'mac-1' });
  assert.deepEqual(sent, [['mac', true]]);
  assert.equal(presentation.stop({ key: 'phone-1' }), false, 'another chat’s Stop stops nothing');
  assert.equal(stopped, 0);
  assert.equal(presentation.stop({ key: 'mac-1' }), true);
  assert.equal(stopped, 1);
  presentation.update({ active: false }, { owner: 'a' });
  assert.deepEqual(sent.at(-1), ['mac', false], 'over: said to the pages that were shown it');
  // With no chat (the Mac on its own): every page, as before.
  sent.length = 0;
  presentation.update({ active: true, label: 'x' }, { owner: 'b' });
  assert.deepEqual(sent, [['phone', true], ['mac', true]]);
});

// ——— Apple's key, replaced while he runs ———

test('a newer Apple key put beside the old is used within a minute, with nothing restarted; a key whose file goes is gone', () => {
  let clock = 0;
  const logs = [];
  let inFolder = { keyId: 'AAAAAAAAAA', key: 'a', file: '/k/AuthKey_AAAAAAAAAA.p8', at: 1 };
  let there = true;
  const apns = createApns({ dir: '/k', now: () => clock, log: (line) => logs.push(line), find: () => inFolder, exists: () => there });
  assert.equal(apns.ready, true);
  inFolder = { keyId: 'BBBBBBBBBB', key: 'b', file: '/k/AuthKey_BBBBBBBBBB.p8', at: 2 };
  clock = 30_000;
  assert.equal(apns.ready, true);
  assert.equal(logs.length, 1, 'not looked at again within the minute');
  clock = 61_000;
  assert.equal(apns.ready, true);
  assert.match(logs.at(-1), /BBBBBBBBBB found, used from now on instead of AAAAAAAAAA/);
  // The folder emptied, and the file gone: off.
  inFolder = null;
  there = false;
  clock = 200_000;
  assert.equal(apns.ready, false);
  assert.match(logs.join('\n'), /BBBBBBBBBB is gone/);
});

// ——— The phone's row and its notes ———

test('offers show only on the line he offers them on, never waiting in the row on their own (round 2)', () => {
  const replies = [{ who: 'jester', at: 'x', text: 'Want me to?', cards: [{ kind: 'offers', ids: ['o1'] }] }];
  assert.deepEqual(rowOf({ replies, offers: ['o1'] }).map((item) => item.key), ['offers:x:0']);
  assert.deepEqual(rowOf({ replies, offers: ['o1', 'o2'] }).map((item) => [item.key, item.card.ids]), [['offers:x:0', ['o1']]]);
});

test('an open question has no Yes to tap: its card says to answer in the box', () => {
  const view = okView({ id: 'a', question: 'What should the text say?', options: [], status: 'open' });
  assert.deepEqual(view.options, []);
  assert.equal(view.label, 'Needs your answer');
});

test('a note asked to stay (ms: null) stays, whatever its kind', () => {
  const stays = toastOf({ type: 'warning', ms: null, title: 'Should I go ahead?', text: 'Jester needs your OK' }, () => 'x');
  assert.equal(stays.ms, null);
  assert.equal(stays.sticky, true);
  const goes = toastOf({ type: 'warning', title: 'Careful' }, () => 'y');
  assert.equal(goes.sticky, false);
  assert.ok(goes.ms >= 3500);
});

function cardsPage(t) {
  const made = (tag) => {
    const node = {
      tag,
      children: [],
      dataset: {},
      style: {},
      listeners: {},
      attributes: {},
      append(...nodes) { this.children.push(...nodes); },
      prepend(...nodes) { this.children.unshift(...nodes); },
      replaceChildren(...nodes) { this.children = nodes; },
      setAttribute(name, value) { this.attributes[name] = value; },
      removeAttribute(name) { delete this.attributes[name]; },
      addEventListener(name, fn) { (this.listeners[name] ||= []).push(fn); },
      remove() { this.removed = true; },
      get isConnected() { return !this.removed; }
    };
    return node;
  };
  const classes = new Set(['phone']);
  const document = { createElement: made, body: made('body'), documentElement: { classList: { contains: (name) => classes.has(name) } }, querySelector: () => null };
  const before = globalThis.document;
  globalThis.document = document;
  t.after(() => (globalThis.document = before));
  return document;
}

test('with two notes that stay up (a timer ringing, his work), a new one shows and isn’t put away at once', (t) => {
  cardsPage(t);
  toast({ id: 'ring-x', type: 'live', title: 'Tea' });
  toast({ id: 'work-1', type: 'loading', title: 'Running Projector on' });
  toast({ id: 'reply', type: 'info', title: 'It’s on.' });
  assert.equal(isUp('reply'), true);
  toast({ id: 'ask-1', type: 'warning', ms: null, title: 'Send it?' });
  assert.equal(isUp('ask-1'), true);
  assert.equal(isUp('ring-x') && isUp('work-1'), true, 'those that stay, stay');
  // Short ones: the newest few, the oldest going first.
  toast({ id: 'n1', title: 'One' });
  toast({ id: 'n2', title: 'Two' });
  assert.equal(isUp('n2'), true);
  assert.equal(isUp('reply'), false);
});

// ——— Opening from his website in a browser: in the tap ———

const SHIM = await readFile(new URL('../desktop/src/web/shim.js', import.meta.url), 'utf8');

function website({ agent = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148', blocked = false } = {}) {
  const sockets = [];
  const opened = [];
  const appended = [];
  class FakeSocket {
    constructor() {
      this.sent = [];
      sockets.push(this);
    }
    send(text) { this.sent.push(JSON.parse(text)); }
    close() {}
  }
  const context = {
    console, Object, Array, Map, Set, Promise, JSON, Math, Number, String, Uint8Array, Date, btoa, URL,
    crypto: globalThis.crypto, setTimeout, clearTimeout,
    location: { protocol: 'https:', host: 'jester.example' },
    WebSocket: FakeSocket,
    Audio: class { addEventListener() {} },
    Event: class {},
    dispatchEvent() {},
    addEventListener() {},
    matchMedia: () => ({ matches: false }),
    screen: { width: 390, height: 844 },
    localStorage: { getItem: () => null, setItem() {}, removeItem() {} },
    navigator: { userAgent: agent, maxTouchPoints: 5 },
    open: () => {
      if (blocked) return null;
      const tab = { location: { href: '' }, closed: false, close() { this.closed = true; } };
      opened.push(tab);
      return tab;
    },
    document: {
      visibilityState: 'visible',
      documentElement: { dataset: {}, classList: { add() {}, contains: () => false } },
      body: { append: (node) => appended.push(node) },
      addEventListener() {},
      getElementById: () => null,
      createElement: (tag) => ({ tag, children: [], append(...nodes) { this.children.push(...nodes); }, addEventListener() {} })
    }
  };
  context.window = context;
  context.globalThis = context;
  vm.runInNewContext(SHIM, context);
  const socket = sockets[0];
  socket.onopen?.();
  const answer = (reply) => {
    const asked = socket.sent.filter((frame) => frame.t === 'msg').at(-1);
    socket.onmessage({ data: JSON.stringify({ t: 'reply', id: asked.id, reply }) });
    return asked;
  };
  return { context, socket, opened, appended, answer };
}

test('on his website in a browser, what’s opened is opened in the tap, and the server is told not to send it', async () => {
  const site = website();
  const reply = site.context.chrome.runtime.sendMessage({ type: 'jester/mail', op: 'open', id: 'abc123' });
  assert.equal(site.opened.length, 1, 'a window opened at once, in the tap');
  const asked = site.answer({ ok: true, url: 'https://mail.google.com/mail/#inbox/abc123', sent: false });
  assert.equal(asked.message.opens, true);
  await reply;
  assert.equal(site.opened[0].location.href, 'https://mail.google.com/mail/#inbox/abc123');
  // A briefing's page that turned out to have nothing to open: the blank window's closed.
  const none = site.context.chrome.runtime.sendMessage({ type: 'jester/briefings', op: 'open', id: 'b', itemId: 'i', web: true });
  site.answer({ ok: false, error: 'There is no original page available for this item.' });
  await none;
  assert.equal(site.opened[1].closed, true);
  // An old page with no https: a clip's, on a card of videos he found. Nothing but a web page, though.
  for (const [url, to] of [['http://old.example/clip', 'http://old.example/clip'], ['javascript:alert(1)', '']]) {
    const old = site.context.chrome.runtime.sendMessage({ type: 'jester/research', op: 'open', url });
    site.answer({ ok: true, url, sent: false });
    await old;
    assert.equal(site.opened.pop().location.href, to);
  }
  const before = site.opened.length;
  site.socket.onmessage({ data: JSON.stringify({ t: 'msg', message: { type: 'jester/open-url', url: 'http://old.example/clip' } }) });
  site.socket.onmessage({ data: JSON.stringify({ t: 'msg', message: { type: 'jester/open-url', url: 'file:///etc/passwd' } }) });
  assert.equal(site.opened.length, before + 1);
  site.opened.pop();
  // Anything else goes as it did: a note (Obsidian's), a briefing's task or event (shown here), a list.
  site.context.chrome.runtime.sendMessage({ type: 'jester/notes', op: 'open', rel: 'x.md' });
  site.context.chrome.runtime.sendMessage({ type: 'jester/briefings', op: 'open', id: 'b', itemId: 'event' });
  site.context.chrome.runtime.sendMessage({ type: 'jester/tasks', op: 'list' });
  assert.equal(site.opened.length, 2);
});

test('a browser that keeps even that from opening gets a link to tap; his iPhone app and the Mac’s window go on as before', async () => {
  const blocked = website({ blocked: true });
  const reply = blocked.context.chrome.runtime.sendMessage({ type: 'jester/research', op: 'open', url: 'https://example.com/' });
  blocked.answer({ ok: true, url: 'https://example.com/', sent: false });
  await reply;
  assert.equal(blocked.appended.length, 1);
  assert.equal(blocked.appended[0].id, 'jester-open');
  const app = website({ agent: 'Mozilla/5.0 (iPhone) Mobile/15E148 JesterPhone/0.1.0' });
  app.context.chrome.runtime.sendMessage({ type: 'jester/research', op: 'open', url: 'https://example.com/' });
  assert.equal(app.opened.length, 0, 'the app opens it when the server says (Browser.swift)');
  assert.equal('opens' in app.socket.sent.filter((frame) => frame.t === 'msg').at(-1).message, false);
});

// ——— The fixes' own review (2026-12-07) ———

test('a search on one chat is never told to a page on another by desktop-state, and its end reaches every page', () => {
  const sent = [];
  const pages = [{ name: 'phone', viewing: 'phone-1' }, { name: 'mac', viewing: 'mac-1' }];
  const postRemote = (message, only) => {
    for (const page of pages) if (!only || only(page)) sent.push([page.name, message.research.active]);
  };
  const presentation = createResearchPresentation({ home: () => null, post: () => undefined, postTo: () => undefined, postRemote, viewingOf: (page) => page.viewing, stopButton: () => null });
  presentation.update({ active: true, label: 'Finding sources' }, { owner: 'a', key: 'mac-1' });
  assert.equal(presentation.scoped(), true);
  assert.equal(presentation.stateFor('phone-1').active, false, 'another chat’s page sees no search');
  assert.equal(presentation.stateFor('mac-1').active, true);
  sent.length = 0;
  presentation.update({ active: false }, { owner: 'a' });
  assert.deepEqual(sent, [['mac', false], ['phone', false], ['mac', false]], 'over: to its chat, then to every page');
  assert.equal(presentation.scoped(), false);
  const main = fs.readFileSync(new URL('../desktop/src/main/main.js', import.meta.url), 'utf8');
  assert.match(main, /\.\.\.\(researchPresentation\.scoped\(\) \? \{\} : \{ research: researchPresentation\.state\(\) \}\),/);
  assert.match(main, /case 'jester\/desktop-state':\s*researchPresentation\.sync\(\);\s*return \{ \.\.\.desktopState\(\), research: researchPresentation\.stateFor\(/);
});

test('"tell me" and "remind me what" about the calendar get its cards; telling or reminding someone else doesn’t', () => {
  for (const line of ['Tell me what’s on my calendar tomorrow', 'Can you tell me my schedule for today', 'Remind me what I have going on tomorrow']) assert.equal(calendarAsked(line), true, line);
  for (const line of ['tell Sam about the meeting tomorrow', 'remind me to add a meeting tomorrow', 'Remind mom about the appointment']) assert.equal(calendarAsked(line), false, line);
});

test('a weather card for a day past a daylight-saving change names that day', () => {
  // US Eastern, Saturday 2026-03-07: clocks go forward early on Sunday the 8th.
  const midnights = Array.from({ length: 7 }, (_, d) => Date.UTC(2026, 2, 7 + d) / 1000 + (d >= 2 ? 4 : 5) * 3600);
  const daily = { time: midnights, code: midnights.map(() => 0), high: midnights.map((_, i) => 50 + i), low: midnights.map(() => 30), chance: midnights.map(() => 0) };
  const forecast = { units: 'fahrenheit', offset: -18000, daily, hourly: {}, current: { time: midnights[0] + 43200, temperature: 40 } };
  const now = (midnights[0] + 43200) * 1000;
  const monday = weatherCard(forecast, { now, asked: 'weather on monday' });
  assert.equal(monday.label, 'Monday');
  assert.equal(monday.day, '2026-03-09');
  assert.equal(monday.high, 52);
  assert.equal(weatherCard(forecast, { now, asked: 'weather tuesday' }).label, 'Tuesday');
});

test('the Mac’s own answer to its question (its window, a 👍) is said on the question’s card, here and on a server', () => {
  const main = fs.readFileSync(new URL('../desktop/src/main/main.js', import.meta.url), 'utf8');
  const prompt = main.slice(main.indexOf('function askingPrompt('), main.indexOf('\n}\n', main.indexOf('function askingPrompt(')));
  assert.match(prompt, /hide\(answer\) \{[^]*askingAnswered\('local', answer\);\s*showAsking\('local', null\);/);
  assert.match(main, /handsState: \(\) => \(\{ running: assistant\.running, asking: assistant\.asking, \.\.\.\(!assistant\.asking && macAnswered !== null \? \{ answered: macAnswered \} : \{\}\),/);
  const assistantJs = fs.readFileSync(new URL('../desktop/src/main/assistant.js', import.meta.url), 'utf8');
  assert.match(assistantJs, /prompt\.hide\(given \? value : undefined\);/);
  // A question nobody answers is a no after APPROVAL_MS; an email being edited waits longer, and starts over with each edit (compose.js).
  assert.match(assistantJs, /const idle = idleMs > 0 \? idleMs : APPROVAL_MS;/);
  assert.match(assistantJs, /setTimeout\(\(\) => settle\(none, false\), idle\)/);
});

test('a Mac’s question answered there carries its answer to the server’s card', () => {
  const settled = [];
  const hands = createRemoteHands({ onSettled: (chat, answered) => settled.push([chat, answered]), adopt: () => 'phone-1' });
  const mac = { id: 1, device: { id: 'mac-1', name: 'Mac' }, send: () => undefined };
  hands.join(mac);
  hands.frame(mac, { t: 'hands-state', running: true, asking: true });
  hands.frame(mac, { t: 'hands-state', running: true, asking: false, answered: true });
  hands.frame(mac, { t: 'hands-state', running: true, asking: true });
  hands.frame(mac, { t: 'hands-state', running: true, asking: false });
  assert.deepEqual(settled, [['phone-1', true], ['phone-1', undefined]]);
});

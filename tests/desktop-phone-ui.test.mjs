// The phone redesign (2026-12-07): the new kinds of card his reply brings (search, weather, tool, ok, event), how the
// phone's screen picks its reply and row of cards (phone.js), the notes at the top (toasts.js), and that only a phone
// is marked a phone (web/shim.js) so the Mac's windows stay as they were.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';
import { cardElement, cardView, eventWhen, okView, searchView, toolView, tookAsking, weatherIcon, weatherView } from '../desktop/src/home/cards.js';
import { lineElement } from '../desktop/src/home/chats.js';
import { cardKey, dockStatus, firstSentence, latestExchange, replyCards, rowOf } from '../desktop/src/home/phone.js';
import { dismiss, isUp, toast, toastOf } from '../desktop/src/home/toasts.js';

// ——— A page made by hand: elements that never take markup ———

function dom({ classes = [] } = {}) {
  const document = {
    roots: [],
    createElement(tag) {
      const node = {
        tag,
        ownerDocument: document,
        children: [],
        attributes: {},
        dataset: {},
        listeners: {},
        style: { setProperty() {}, removeProperty() {} },
        classList: {
          set: new Set(),
          add(...names) { names.forEach((name) => this.set.add(name)); },
          remove(...names) { names.forEach((name) => this.set.delete(name)); },
          contains(name) { return this.set.has(name); },
          toggle(name, on) { if (on ?? !this.set.has(name)) this.set.add(name); else this.set.delete(name); }
        },
        append(...nodes) { this.children.push(...nodes); for (const one of nodes) if (typeof one === 'object') one.parentNode = this; },
        prepend(...nodes) { this.children.unshift(...nodes); for (const one of nodes) if (typeof one === 'object') one.parentNode = this; },
        replaceChildren(...nodes) { this.children = nodes; },
        setAttribute(name, value) { this.attributes[name] = String(value); },
        removeAttribute(name) { delete this.attributes[name]; },
        addEventListener(name, listener) { (this.listeners[name] ||= []).push(listener); },
        remove() { this.removed = true; if (this.parentNode) this.parentNode.children = this.parentNode.children.filter((one) => one !== this); },
        get isConnected() { return !this.removed; },
        get childElementCount() { return this.children.filter((one) => typeof one === 'object').length; },
        set innerHTML(_) { assert.fail('what came over the wire stays text'); }
      };
      return node;
    },
    createElementNS(_ns, tag) { return this.createElement(tag); },
    querySelectorAll(selector) { return selector === '.card' ? this.roots.flatMap(elements).filter((node) => /(?:^| )card(?: |$)/.test(node.className || '')) : []; },
    querySelector() { return null; },
    head: null,
    readyState: 'complete',
    addEventListener() {}
  };
  document.documentElement = document.createElement('html');
  for (const name of classes) document.documentElement.classList.add(name);
  document.body = document.createElement('body');
  document.head = document.createElement('head');
  return document;
}
const elements = (node) => (typeof node === 'object' ? [node, ...node.children.flatMap(elements)] : []);
const text = (node) => (typeof node === 'object' ? (node.textContent ?? '') + node.children.map(text).join('') : String(node));
const tick = () => new Promise((resolve) => setImmediate(resolve));

function globals(t, document, sendMessage = async () => ({ ok: true })) {
  const before = { document: globalThis.document, chrome: globalThis.chrome };
  globalThis.document = document;
  globalThis.chrome = { runtime: { sendMessage } };
  t.after(async () => {
    await tick();
    globalThis.document = before.document;
    globalThis.chrome = before.chrome;
  });
}

// ——— The new kinds, as views ———

test('search: links only to web pages, pictures and icons only from https, words kept as words, cited first', () => {
  const view = searchView([
    { url: 'javascript:alert(1)', title: 'bad' },
    { url: 'https://www.example.com/a', title: 'Plain page', snippet: '' },
    { url: 'http://old.example.org/b', title: 'Old <b>site</b>', image: 'http://old.example.org/x.png', icon: 'data:image/png;base64,AAAA' },
    { url: 'https://en.wikipedia.org/wiki/X', title: 'X - Wikipedia', site: 'Wikipedia', snippet: 'First\u0000 line\nsecond', image: 'https://upload.example/x.jpg', icon: 'https://en.wikipedia.org/favicon.ico', cited: true },
    { url: 'https://user:pw@example.net/', title: 'with a password' },
    { url: 'https://www.example.com/a', title: 'again' },
    { url: 'https://c.example/', title: 'C' },
    { url: 'https://d.example/', title: 'D' }
  ]);
  assert.equal(view.label, 'Web results');
  assert.equal(view.icon, 'i-search');
  assert.deepEqual(view.search.links.map((link) => link.url), ['https://en.wikipedia.org/wiki/X', 'https://www.example.com/a', 'http://old.example.org/b', 'https://c.example/']);
  assert.equal(view.search.links[0].site, 'Wikipedia');
  assert.equal(view.search.links[1].site, 'example.com', 'no site given: the host, without www');
  assert.equal(view.search.links[2].title, 'Old <b>site</b>', 'a title is text, never markup');
  assert.equal(view.search.links[2].icon, '', 'an icon only from https');
  assert.deepEqual(view.search.image, { src: 'https://upload.example/x.jpg', url: 'https://en.wikipedia.org/wiki/X', title: 'X - Wikipedia' });
  assert.equal(view.search.snippet, 'First line second', 'control characters and line breaks are gone');
  assert.ok(view.search.sites.length <= 4);
  assert.equal(new Set(view.search.sites).size, view.search.sites.length);
  assert.equal(searchView([]).detail, 'No pages to show');
  assert.equal(cardView({ kind: 'search', sources: [{ url: 'https://a.example/' }] }).search.links.length, 1);
});

test('weather: rounded, its icons by code, the day ahead with its high as the big number, six hours at most', () => {
  const today = weatherView({ place: 'Westford, MA', label: 'Today', now: { temp: 41.6, feels: 37.2, code: 3, wind: 9.4, humidity: 62.4 }, high: 50.4, low: 37.6, chance: 20, code: 3, summary: 'Cloudy, a high of 50°F', units: 'F', hours: Array.from({ length: 8 }, (_, index) => ({ t: `${index + 1} PM`, temp: 40 + index, chance: index * 10, code: 61 })) });
  assert.equal(today.label, 'Weather · Today');
  assert.equal(today.title, 'Westford, MA');
  assert.equal(today.icon, 'i-cloud');
  assert.equal(today.weather.temp, '42°');
  assert.equal(today.weather.high, '50°');
  assert.equal(today.weather.low, '38°');
  assert.deepEqual(today.weather.facts.map((fact) => [fact.icon, fact.text]), [['i-rain', '20%'], ['i-drop', '62%'], ['i-wind', '9 mph'], ['i-thermo', '37°']]);
  assert.equal(today.weather.hours.length, 6);
  assert.equal(today.weather.hours[0].icon, 'i-rain');
  const friday = weatherView({ place: 'Paris', label: 'Friday', high: 12, low: 4, units: 'C', wind: 20, code: 0 });
  assert.equal(friday.weather.temp, '12°');
  assert.equal(friday.weather.high, '', 'no "now": the high is the big number, not said twice');
  assert.equal(friday.weather.facts.find((fact) => fact.icon === 'i-wind').text, '20 km/h');
  assert.equal(friday.icon, 'i-sun');
  assert.deepEqual([0, 2, 45, 61, 73, 86, 95, undefined].map(weatherIcon), ['i-sun', 'i-cloud', 'i-cloud', 'i-rain', 'i-snow', 'i-snow', 'i-rain', 'i-cloud']);
});

test('tool: a row each, going, done or not, and Controls when his scripts were run', () => {
  const view = toolView({ items: [{ tool: 'run_scripts', label: 'Projector on', ok: true, text: 'It’s on' }, { tool: 'send_message', label: 'Texting Mom', state: 'doing' }, { tool: 'find_files', label: 'Finding files', ok: false, text: 'Nothing matched', go: 'tasks' }] });
  assert.deepEqual(view.steps.map((step) => step.state), ['ok', 'doing', 'failed']);
  assert.equal(view.label, 'Working on it');
  assert.deepEqual(view.go, ['controls', 'tasks']);
  assert.equal(view.icon, 'i-sliders');
  assert.equal(toolView({ items: [{ label: 'A', ok: true }] }).label, 'Done');
  assert.equal(toolView({ items: [{ label: 'A', ok: false }] }).label, 'Didn’t work');
  assert.equal(toolView({ items: [{ label: 'A', ok: false }, { label: 'B', ok: true }] }).label, 'Partly done');
  assert.equal(toolView({ items: Array.from({ length: 9 }, () => ({ label: 'x', ok: true })) }).steps.length, 6);
  assert.deepEqual(toolView({ items: [{ label: 'x', ok: true, go: 'elsewhere' }] }).go, [], 'only the places there are');
});

test('ok: the question with its answers; none given, one to answer in their own words; none once it’s answered', () => {
  const open = okView({ id: 'a1', question: 'Send it?', options: ['Yes', 'No'], status: 'open' });
  assert.deepEqual(open.options, ['Yes', 'No']);
  assert.equal(open.label, 'Needs your OK');
  // No options: an open question ("What should the text say?"). No Yes to send as their answer: the box instead.
  const words = okView({ id: 'a2', question: 'What should the text say?', options: [], status: 'open' });
  assert.deepEqual(words.options, []);
  assert.equal(words.label, 'Needs your answer');
  assert.match(words.detail, /box/);
  assert.deepEqual(okView({ id: 'a1', question: 'Which?', options: ['One', 'Two', 'Three', 'Four', 'Five'] }).options, ['One', 'Two', 'Three', 'Four']);
  const answered = okView({ id: 'a1', question: 'Send it?', status: 'answered', answer: 'Yes' });
  assert.deepEqual(answered.options, []);
  assert.equal(answered.detail, 'You said: Yes');
  assert.equal(okView({ id: 'a1', status: 'gone' }).label, 'No longer asking');
  // Asked live, and not any more: answered, here or aloud.
  const seen = new Set(['a1']);
  assert.equal(okView({ id: 'a1', question: 'Send it?', status: 'open' }, { current: { id: 'a1' }, seen }).status, 'open');
  assert.equal(okView({ id: 'a1', question: 'Send it?', status: 'open' }, { current: null, seen }).status, 'answered');
  assert.equal(okView({ id: 'b2', question: 'Other?', status: 'open' }, { current: null, seen }).status, 'open', 'never asked live: as the line says');
});

test('event: when and where, and its page only from https', () => {
  const now = new Date(2026, 11, 7, 9, 0).getTime();
  assert.match(eventWhen({ start: new Date(2026, 11, 7, 15, 0).getTime(), end: new Date(2026, 11, 7, 16, 0).getTime() }, now), /^Today · .+–.+$/);
  assert.equal(eventWhen({ start: new Date(2026, 11, 8, 0, 0).getTime(), allDay: true }, now), 'Tomorrow · All day');
  assert.equal(eventWhen({}, now), '');
  const view = cardView({ kind: 'event', title: 'Dentist', start: new Date(2026, 11, 8, 10, 0).getTime(), where: 'Main St', url: 'https://calendar.example/e/1' }, { now });
  assert.equal(view.title, 'Dentist');
  assert.match(view.detail, /^Tomorrow · .+ · Main St$/);
  assert.equal(view.link, 'https://calendar.example/e/1');
  assert.equal(cardView({ kind: 'event', title: 'x', url: 'javascript:alert(1)' }).link, '');
});

// ——— Drawn ———

test('a search card’s links open in the system’s browser, its pictures load lazily and say nothing of where they came from', (t) => {
  const document = dom();
  globals(t, document);
  const card = cardElement({ kind: 'search', sources: [{ url: 'https://en.wikipedia.org/wiki/X', title: 'X', snippet: 'About X.', image: 'https://upload.example/x.jpg', icon: 'https://en.wikipedia.org/favicon.ico' }] });
  assert.equal(card.dataset.kind, 'search');
  const links = elements(card).filter((node) => node.tag === 'a');
  assert.ok(links.length >= 2, 'the picture and the link');
  for (const link of links) {
    assert.equal(link.target, '_blank');
    assert.equal(link.rel, 'noopener noreferrer');
    assert.match(link.href, /^https:\/\//);
  }
  const images = elements(card).filter((node) => node.tag === 'img');
  assert.equal(images.length, 2);
  for (const image of images) {
    assert.equal(image.loading, 'lazy');
    assert.equal(image.referrerPolicy, 'no-referrer');
    image.listeners.error[0]();
    assert.equal(image.hidden, true, 'one that doesn’t load is gone');
  }
  assert.ok(text(card).includes('About X.'));
});

test('an OK card answers by typing the option for them, then says what was said', async (t) => {
  const document = dom();
  const sent = [];
  globals(t, document, async (message) => (sent.push(message), { ok: true }));
  const card = cardElement({ kind: 'ok', id: 'a1', question: 'Turn the lights off?', options: ['Yes', 'Not now'], status: 'open' });
  document.roots.push(card);
  assert.equal(card.dataset.kind, 'ok');
  const options = elements(card).filter((node) => node.tag === 'button' && /ok-option/.test(node.className));
  assert.deepEqual(options.map((node) => node.textContent), ['Yes', 'Not now']);
  assert.match(options[0].className, /\byes\b/, 'the first is the one he’d go with');
  await options[1].listeners.click[0]();
  assert.deepEqual(sent, [{ type: 'jester/talk-type', text: 'Not now' }]);
  assert.ok(text(card).includes('You said: Not now'));
  assert.equal(elements(card).filter((node) => node.tag === 'button' && /ok-option/.test(node.className)).length, 0);
});

test('an OK card asked live shows answered once he stops asking (jester/asking null)', async (t) => {
  const document = dom();
  globals(t, document);
  tookAsking({ id: 'live-1', question: 'Go?', options: ['Yes', 'No'] });
  const card = cardElement({ kind: 'ok', id: 'live-1', question: 'Go?', options: ['Yes', 'No'], status: 'open' });
  document.roots.push(card);
  assert.ok(text(card).includes('Needs your OK'));
  tookAsking(null);
  assert.ok(text(card).includes('Answered'));
});

test('a tool card has Controls when scripts ran, through data-go on its button and not on the card', (t) => {
  const document = dom();
  globals(t, document);
  const card = cardElement({ kind: 'tool', items: [{ tool: 'run_scripts', label: 'Projector on', ok: true }] });
  assert.equal(card.dataset.go, undefined, 'a tap anywhere on the card goes nowhere');
  const go = elements(card).find((node) => node.dataset?.go);
  assert.equal(go.dataset.go, 'controls');
  assert.equal(go.tag, 'button');
  const tasks = cardElement({ kind: 'task', id: 'gone', type: 'timer', text: 'Tea' }, { go: 'tasks' });
  assert.ok(elements(tasks).some((node) => node.dataset?.go === 'tasks'), 'the row’s task cards lead to all the tasks');
});

test('on a phone, a chat line draws its card, then its cards[]; a hidden line draws none', (t) => {
  const document = dom({ classes: ['phone'] });
  globals(t, document);
  const line = lineElement({ who: 'jester', text: 'Friday’s sunny.', card: { kind: 'note', title: 'N', rel: 'a.md' }, cards: [{ kind: 'weather', place: 'Here', high: 50 }, { kind: 'event', title: 'E' }, null, 'junk'] });
  const kinds = line.children.filter((node) => typeof node === 'object').map((node) => node.dataset.kind);
  assert.deepEqual(kinds, ['note', 'weather', 'event']);
  assert.match(line.className, /carded/);
  const hidden = lineElement({ who: 'jester', text: '(left out)', hidden: true, cards: [{ kind: 'weather' }] });
  assert.equal(hidden.children.filter((node) => typeof node === 'object').length, 0);
});

test('on the Mac, a chat line is drawn as it always was: its one card, never cards[]', (t) => {
  const document = dom();
  globals(t, document);
  const line = lineElement({ who: 'jester', text: 'Friday’s sunny.', card: { kind: 'note', title: 'N', rel: 'a.md' }, cards: [{ kind: 'weather', place: 'Here', high: 50 }, { kind: 'ok', id: 'a', question: 'Go?' }] });
  const kinds = line.children.filter((node) => typeof node === 'object').map((node) => node.dataset.kind);
  assert.deepEqual(kinds, ['note']);
  const bare = lineElement({ who: 'jester', text: 'Done.', cards: [{ kind: 'tool', items: [{ tool: 'run_scripts', label: 'Projector on', ok: true }] }] });
  assert.doesNotMatch(bare.className, /carded/);
});

// ——— The phone's screen, worked out apart from the page ———

test('the newest exchange: what they last said and his lines after it; with none of theirs, his last', () => {
  const lines = [
    { who: 'you', text: 'one', at: '1' },
    { who: 'jester', text: 'a', at: '2' },
    { who: 'you', text: 'two', at: '3' },
    { who: 'jester', text: 'b', at: '4' },
    { who: 'jester', text: 'c', at: '5' }
  ];
  assert.deepEqual(latestExchange(lines), { start: 2, you: lines[2], replies: [lines[3], lines[4]] });
  assert.deepEqual(latestExchange(lines.slice(0, 3)), { start: 2, you: lines[2], replies: [] }, 'thinking: no reply yet');
  assert.deepEqual(latestExchange([{ who: 'jester', text: 'hi' }, { who: 'jester', text: 'there' }]), { start: 1, you: null, replies: [{ who: 'jester', text: 'there' }] });
  assert.deepEqual(latestExchange([]), { start: 0, you: null, replies: [] });
});

test('a reply’s cards: card, then cards[], then the web’s results; none for a hidden line', () => {
  const line = { who: 'jester', text: 'x', card: { kind: 'task', id: 't1' }, cards: [{ kind: 'weather' }], sources: [{ url: 'https://a.example/' }] };
  assert.deepEqual(replyCards(line).map((card) => card.kind), ['task', 'weather', 'search']);
  assert.deepEqual(replyCards({ ...line, hidden: true }), []);
  assert.deepEqual(replyCards(null), []);
});

test('the row: asking, what he’s doing, ringing, the reply’s cards, timers and reminders, briefings, offers; each once', () => {
  const now = 1_000_000;
  const tasks = {
    ringing: { id: 'r1', label: 'Tea' },
    timers: [{ id: 't1', text: 'Pasta', due: now + 60_000, timer: 600_000 }],
    open: [{ id: 'm1', text: 'Call Mom', due: now + 3_600_000 }]
  };
  const replies = [{ who: 'jester', at: 'x', card: { kind: 'task', id: 't1', type: 'timer', text: 'Pasta' }, cards: [{ kind: 'weather', place: 'Here' }], sources: [{ url: 'https://a.example/' }] }];
  const row = rowOf({ asking: { id: 'a1', question: 'Go?', options: ['Yes', 'No'] }, work: [{ id: 'w1', tool: 'search_web', label: 'Searching the web', state: 'doing' }, { id: 'w2', label: 'Texting Mom', state: 'failed' }], tasks, replies, briefings: [{ kind: 'brief', id: 'b1', title: 'Morning' }], offers: ['o1', 'o2'], now });
  assert.deepEqual(row.map((item) => item.key), ['ok:a1', 'tool:work', 'task:r1', 'task:t1', 'weather:x:1', 'search:x:2', 'task:m1', 'brief:b1', 'offers:offers']);
  assert.deepEqual(row[1].card.items.map((item) => item.state), ['doing', 'failed']);
  assert.equal(row.find((item) => item.key === 'task:r1').go, 'tasks', 'task cards lead to all the tasks');
  assert.equal(row.find((item) => item.key === 'weather:x:1').go, undefined);
  assert.deepEqual(rowOf({}), []);
  assert.equal(cardKey({ kind: 'note' }, 'f'), 'note:f');
  assert.equal(cardKey({ kind: 'task', id: 0 }, 'f'), 'task:0');
});

test('the orb’s corner says how his listening stands', () => {
  assert.deepEqual(dockStatus({}), { listen: 'idle', caption: '' });
  assert.equal(dockStatus({ settings: { enabled: false } }).caption, 'Off');
  assert.equal(dockStatus({ settings: { enabled: true }, desktop: { engine: { state: 'sleeping' } } }).listen, 'asleep');
  assert.deepEqual(dockStatus({ settings: { enabled: true }, desktop: { engine: { state: 'running' }, continuous: { listening: true, wanted: true } } }), { listen: 'on', caption: '', wanted: true });
  assert.equal(dockStatus({ settings: { enabled: true }, desktop: { continuous: { wanted: true, problem: 'No mic' } } }).caption, 'Can’t listen');
  assert.equal(dockStatus({ settings: { enabled: true }, desktop: { continuous: {} } }).caption, 'Tap to talk');
});

test('a reply’s first sentence, for a note while they’re elsewhere', () => {
  assert.equal(firstSentence('It’s 50 degrees. Bring a jacket.'), 'It’s 50 degrees.');
  assert.equal(firstSentence('No full stop here'), 'No full stop here');
  assert.equal(firstSentence('Done. The projector is on. Anything else?'), 'Done. The projector is on.', 'a short first sentence takes the next with it');
  const long = firstSentence('word '.repeat(60), 40);
  assert.ok(long.length <= 40 && long.endsWith('…'));
});

// ——— Notes at the top ———

test('a toast is made whole: its kind, words, how long it stays, and only buttons that do something', () => {
  const next = () => 'id-1';
  const note = toastOf({ title: 'Saved\u0000', text: 'All of it' }, next);
  assert.equal(note.id, 'id-1');
  assert.equal(note.type, 'info');
  assert.equal(note.title, 'Saved');
  assert.ok(note.ms >= 3500 && note.ms <= 8000);
  assert.equal(note.sticky, false);
  const ring = toastOf({ id: 'ring-1', type: 'live', title: 'Tea', button: { title: 'Stop', onClick() {} }, secondary: { title: 'x' } }, next);
  assert.equal(ring.ms, null);
  assert.equal(ring.sticky, true);
  assert.equal(ring.button.title, 'Stop');
  assert.equal(ring.secondary, null, 'a button with nothing to do isn’t one');
  assert.equal(ring.haptic, 'warning');
  assert.equal(toastOf({ type: 'nonsense', text: 'Only words' }, next).title, 'Only words');
  assert.equal(toastOf({ type: 'error', title: 'x' }, next).haptic, 'error');
});

test('no toast on the Mac’s windows: nothing shows unless the page is a phone’s', (t) => {
  const document = dom();
  globals(t, document);
  assert.equal(toast({ title: 'Hello' }), '');
  assert.equal(document.body.children.length, 0);
});

test('on a phone with no island, a toast is a card at the top: tap its button, and it goes', async (t) => {
  const document = dom({ classes: ['phone'] });
  globals(t, document);
  let stopped = 0;
  const id = toast({ id: 'ring-x', type: 'live', title: 'Tea', text: 'Timer’s up', button: { title: 'Stop', onClick: () => (stopped += 1) } });
  assert.equal(id, 'ring-x');
  const stack = document.body.children[0];
  assert.equal(stack.className, 'toasts');
  const card = stack.children[0];
  assert.equal(card.className, 'toast', 'its kind is data-type, never a class his page uses (.live is the chat’s)');
  assert.equal(card.dataset.type, 'live');
  assert.ok(text(card).includes('Tea') && text(card).includes('Timer’s up'));
  assert.ok(isUp('ring-x'));
  const stop = elements(card).find((node) => node.tag === 'button');
  stop.listeners.click[0]({ stopPropagation() {} });
  assert.equal(stopped, 1);
  assert.equal(isUp('ring-x'), false);
  dismiss('nothing-up');
});

// ——— Only a phone is a phone ———

const SHIM = await readFile(new URL('../desktop/src/web/shim.js', import.meta.url), 'utf8');

function shimOn({ agent, coarse = false, screen = { width: 1512, height: 982 }, appClass = false }) {
  const classes = new Set(appClass ? ['phone-app'] : []);
  class FakeSocket {
    send() {}
    close() {}
  }
  const context = {
    console,
    Object,
    Array,
    Map,
    Set,
    Promise,
    JSON,
    Math,
    Number,
    String,
    Uint8Array,
    Date,
    btoa,
    URL,
    crypto: globalThis.crypto,
    setTimeout,
    clearTimeout,
    location: { protocol: 'https:', host: 'jester.example' },
    WebSocket: FakeSocket,
    Audio: class { addEventListener() {} },
    Event: class {},
    dispatchEvent() {},
    addEventListener() {},
    matchMedia: (query) => ({ matches: coarse && /pointer: coarse/.test(query) }),
    screen,
    localStorage: { getItem: () => null, setItem() {}, removeItem() {} },
    navigator: { userAgent: agent, maxTouchPoints: coarse ? 5 : 0 },
    document: {
      visibilityState: 'visible',
      documentElement: { dataset: {}, classList: { add: (...names) => names.forEach((name) => classes.add(name)), contains: (name) => classes.has(name) } },
      body: { append: () => undefined },
      addEventListener() {},
      getElementById: () => null
    }
  };
  context.globalThis = context;
  vm.runInNewContext(SHIM, context);
  return classes;
}

test('web/shim.js marks a phone a phone: his iPhone app, or a phone’s browser; never the Mac’s window, never by width', () => {
  const iphone = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148';
  assert.ok(shimOn({ agent: `${iphone} JesterPhone/0.1.0` }).has('phone'), 'his app, by its agent');
  assert.ok(shimOn({ agent: `${iphone} JesterPhone/0.1.0` }).has('phone-app'));
  assert.ok(shimOn({ agent: iphone, appClass: true }).has('phone'), 'his app, by page.js’s mark');
  assert.ok(shimOn({ agent: iphone, coarse: true, screen: { width: 390, height: 844 } }).has('phone'), 'Safari on an iPhone');
  assert.ok(!shimOn({ agent: iphone, coarse: true, screen: { width: 1024, height: 1366 } }).has('phone'), 'an iPad is not a phone');
  assert.ok(!shimOn({ agent: 'Mozilla/5.0 (Macintosh) Chrome/140', screen: { width: 380, height: 700 } }).has('phone'), 'a narrow window on a Mac is not a phone');
  assert.ok(!shimOn({ agent: 'Mozilla/5.0 (Macintosh) Jester/0.1.0 Electron/38.0', coarse: true, screen: { width: 390, height: 844 } }).has('phone'), 'the Mac’s own window never is');
});

// ——— The Mac's windows look as they did ———

test('phone.css is all html.phone’s, so the Mac’s windows look as they always have', async () => {
  const css = await readFile(new URL('../desktop/src/home/phone.css', import.meta.url), 'utf8');
  const rules = css.replace(/\/\*[\s\S]*?\*\//g, '').split('}').map((rule) => rule.split('{')[0].trim()).filter((selector) => selector && !selector.startsWith('@') && !/^(from|to|\d+%)/.test(selector));
  // Commas between selectors, not those inside :not(…) and :is(…).
  const split = (list) => {
    const parts = [''];
    let depth = 0;
    for (const char of list) {
      depth += char === '(' ? 1 : char === ')' ? -1 : 0;
      if (char === ',' && depth === 0) parts.push('');
      else parts[parts.length - 1] += char;
    }
    return parts;
  };
  for (const selectors of rules) for (const selector of split(selectors.replace(/^@media[^{]*\{/, ''))) assert.match(selector.trim(), /^html\.phone\b/, selector.trim());
  const html = await readFile(new URL('../desktop/src/home/home.html', import.meta.url), 'utf8');
  for (const id of ['reply', 'card-row', 'orb-dock']) assert.match(html, new RegExp(`id="${id}"[^>]*\\shidden`), `#${id} starts hidden: only phone.js shows it`);
  assert.match(html, /href="home\.css"[\s\S]*href="phone\.css"/, 'phone.css after home.css');
});

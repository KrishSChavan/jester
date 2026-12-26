// The phone's cards, round 2 (2026-12-07): the row holds only what the newest request brought, every card in it has
// an × that only closes it, what's playing on their Mac has a card with its player's buttons, and a task at work on
// their Mac has one with the step it's on and a Stop (phone.js, cards.js).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { cardElement, cardView, macTaskView, refreshCards, mediaClock, mediaNext, mediaPosition, mediaTick, mediaView, refreshMedia, toolView, updateCard } from '../desktop/src/home/cards.js';
import { isMacTask, macTaskCard, requestScope, rowOf } from '../desktop/src/home/phone.js';

// ——— A page made by hand: elements that never take markup ———

function dom() {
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
        style: { props: {}, setProperty(name, value) { this.props[name] = value; }, removeProperty(name) { delete this.props[name]; } },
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
        querySelector(selector) {
          // Only what these cards ask: '.a' or '.a > b'.
          const [first, child] = selector.split(/\s*>\s*/);
          const name = first.replace(/^\./, '');
          const found = elements(this).find((one) => one !== this && new RegExp(`(?:^| )${name}(?: |$)`).test(one.className || ''));
          return child ? found?.children.find((one) => one.tag === child) || null : found || null;
        },
        get childElementCount() { return this.children.filter((one) => typeof one === 'object').length; },
        set innerHTML(_) { assert.fail('what came over the wire stays text'); }
      };
      return node;
    },
    createElementNS(_ns, tag) { return this.createElement(tag); },
    querySelectorAll(selector) { return selector === '.card' ? this.roots.flatMap(elements).filter((node) => /(?:^| )card(?: |$)/.test(node.className || '')) : []; },
    querySelector() { return null; }
  };
  document.documentElement = document.createElement('html');
  document.documentElement.classList.add('phone');
  return document;
}
const elements = (node) => (typeof node === 'object' ? [node, ...node.children.flatMap(elements)] : []);
const text = (node) => (typeof node === 'object' ? (node.textContent ?? '') + node.children.map(text).join('') : String(node));
const buttons = (node) => elements(node).filter((one) => one.tag === 'button');
const tick = () => new Promise((resolve) => setImmediate(resolve));

function globals(t, document, sendMessage = async () => ({ ok: true }), phone = undefined) {
  const before = { document: globalThis.document, chrome: globalThis.chrome, jesterPhone: globalThis.jesterPhone };
  globalThis.document = document;
  globalThis.chrome = { runtime: { sendMessage } };
  globalThis.jesterPhone = phone;
  t.after(async () => {
    await tick();
    globalThis.document = before.document;
    globalThis.chrome = before.chrome;
    globalThis.jesterPhone = before.jesterPhone;
  });
}

// ——— Only what the newest request brought ———

test('a request is the chat and when they asked: his lines after it don’t make a new one, their next line does', () => {
  const lines = [{ who: 'you', text: 'Play Gunna', at: 'A' }];
  const first = requestScope({ id: 'c1', lines });
  assert.equal(first, 'c1|A');
  assert.equal(requestScope({ id: 'c1', lines: [...lines, { who: 'jester', text: 'Playing.', at: 'B' }] }), first, 'his reply is of the same request');
  assert.notEqual(requestScope({ id: 'c1', lines: [...lines, { who: 'jester', text: 'Playing.', at: 'B' }, { who: 'you', text: 'Weather?', at: 'C' }] }), first);
  assert.notEqual(requestScope({ id: 'c2', lines }), first, 'another chat is another request');
  assert.equal(requestScope({ id: 'c1', lines: [{ who: 'you', text: 'no time' }] }), 'c1|#0', 'a line with no time: where it is');
  assert.equal(requestScope({ id: 'c1', lines: [{ who: 'jester', text: 'Morning!' }] }), 'c1|-');
  assert.equal(requestScope(), '|-');
});

test('the row has nothing ambient: no running timer, reminder, briefing or offer unless his reply for this request carries it', () => {
  // rowOf takes no tasks, briefings or offers at all any more: whatever's passed for them is not drawn.
  const row = rowOf({ tasks: { ringing: { id: 'r1' }, timers: [{ id: 't1', text: 'Pasta', due: 2e12 }] }, briefings: [{ kind: 'brief', id: 'b1' }], offers: ['o1'], replies: [] });
  assert.deepEqual(row, []);
  // Asked about directly ("what timers do I have"): his reply carries them, and they're there.
  const asked = rowOf({ replies: [{ who: 'jester', at: 'x', text: 'One timer.', cards: [{ kind: 'task', id: 't1', type: 'timer', text: 'Pasta' }, { kind: 'brief', id: 'b1', title: 'Morning' }] }] });
  assert.deepEqual(asked.map((item) => item.key), ['task:t1', 'brief:b1']);
});

test('a card closed stays closed for its request, and only for it: the same card in the next request shows', () => {
  const replies = [{ who: 'jester', at: 'x', card: { kind: 'task', id: 't1', type: 'timer', text: 'Pasta' }, cards: [{ kind: 'weather', place: 'Here' }] }];
  const open = rowOf({ replies, scope: 'c1|A' });
  assert.deepEqual(open.map((item) => item.closeKey), ['task:t1@c1|A', 'weather:x:1@c1|A']);
  const closed = new Set([open[0].closeKey]);
  assert.deepEqual(rowOf({ replies, scope: 'c1|A', closed }).map((item) => item.key), ['weather:x:1'], 'drawn again, it stays closed');
  assert.deepEqual(rowOf({ replies, scope: 'c1|B', closed }).map((item) => item.key), ['task:t1', 'weather:x:1'], 'asked about again, it’s back');
  // The live question and the same question on his line are one card: closed as one.
  const asking = { id: 'a1', question: 'Go?', options: ['Yes', 'No'] };
  const both = rowOf({ asking, replies: [{ who: 'jester', at: 'y', cards: [{ kind: 'ok', id: 'a1', question: 'Go?', options: ['Yes', 'No'], status: 'open' }] }], scope: 's', closed: new Set(['ok:a1@s']) });
  assert.deepEqual(both, []);
});

test('a task on a Mac has a card of its own, first after a question; the rest of what he does share one', () => {
  const work = [
    { id: 'w1', tool: 'search_web', label: 'Searching the web', state: 'doing' },
    { id: 'w2', tool: 'use_computer', label: 'Playing Gunna on Spotify', text: 'Click “Play Gunna”', state: 'doing', mac: { id: 'm1', name: 'Krish’s MacBook' }, stoppable: true }
  ];
  const row = rowOf({ asking: { id: 'a1', question: 'Go?' }, work, scope: 's' });
  assert.deepEqual(row.map((item) => item.key), ['ok:a1', 'tool:mac-w2', 'tool:work']);
  assert.deepEqual(row[1].card, { kind: 'tool', id: 'mac-w2', live: true, work: 'w2', mac: { id: 'm1', name: 'Krish’s MacBook' }, task: 'Playing Gunna on Spotify', step: 'Click “Play Gunna”', stoppable: true });
  assert.deepEqual(row[2].card.items.map((item) => item.label), ['Searching the web']);
  assert.equal(rowOf({ work, stopping: new Set(['w2']) })[0].card.stop, 'stopping');
  assert.equal(isMacTask({ tool: 'use_browser' }), true, 'a browser task, even with no Mac named');
  assert.equal(isMacTask({ tool: 'run_scripts', stoppable: true }), true);
  assert.equal(isMacTask({ tool: 'run_scripts' }), false);
  assert.equal(isMacTask(null), false);
});

test('a Mac’s task over is a tool card again, with how it went and on which Mac', () => {
  const done = macTaskCard({ id: 'w2', tool: 'use_computer', label: 'Playing Gunna on Spotify', text: 'Gunna’s playing.', state: 'done', mac: { id: 'm1', name: 'Studio' } });
  assert.deepEqual(done, { kind: 'tool', id: 'mac-w2', mac: { id: 'm1', name: 'Studio' }, items: [{ tool: 'use_computer', label: 'Playing Gunna on Spotify', state: 'ok', text: 'Gunna’s playing.' }] });
  const view = cardView(done);
  assert.equal(view.label, 'Done · On Studio');
  assert.equal(view.icon, 'i-laptop');
  const stopped = toolView(macTaskCard({ id: 'w3', label: 'Booking it', text: 'Stopped.', state: 'failed', mac: { id: 'm1', name: '' } }));
  assert.equal(stopped.label, 'Stopped · On your Mac', 'called off is stopped, not gone wrong');
  assert.equal(toolView({ items: [{ label: 'A', ok: false, text: 'Stopped' }, { label: 'B', ok: false, text: 'Timed out' }] }).label, 'Didn’t work');
  assert.equal(toolView({ items: [{ label: 'A', ok: true }] }).label, 'Done', 'no Mac: as before');
});

test('a Mac task’s card: which Mac, the task, the step it’s on, and Stop only when it can be stopped', () => {
  const view = macTaskView({ live: true, mac: { name: 'Krish’s\u0000 MacBook' }, task: 'Playing Gunna on Spotify', step: 'Click “Play Gunna”', stoppable: true });
  assert.equal(view.label, 'On Krish’s MacBook');
  assert.equal(view.title, 'Playing Gunna on Spotify');
  assert.deepEqual(view.live, { step: 'Click “Play Gunna”', stop: 'ready' });
  assert.equal(view.tone, 'doing');
  assert.equal(macTaskView({ live: true, stoppable: true, stop: 'stopping' }).live.stop, 'stopping');
  assert.equal(macTaskView({ live: true }).live.stop, '', 'no Stop for one that can’t be');
  assert.equal(macTaskView({ live: true }).label, 'On your Mac');
  assert.equal(cardView({ kind: 'tool', live: true, task: 'X' }).live.step, '', 'cardView sends a live tool card here');
});

test('a Mac task’s Stop asks once, then says it’s stopping; updated in place, the card is the same element', (t) => {
  const document = dom();
  globals(t, document);
  const stops = [];
  const card = { kind: 'tool', id: 'mac-w2', live: true, work: 'w2', mac: { id: 'm1', name: 'Studio' }, task: 'Playing Gunna', step: 'Opening Spotify', stoppable: true };
  const el = cardElement(card, { stop: (one) => stops.push(one.work) });
  assert.ok(text(el).includes('On Studio'));
  assert.ok(text(el).includes('Opening Spotify'));
  const stop = buttons(el).find((one) => /mac-stop/.test(one.className));
  assert.equal(stop.attributes['aria-label'], 'Stop: Playing Gunna');
  stop.listeners.click[0]();
  assert.deepEqual(stops, ['w2']);
  const same = updateCard(el, { ...card, step: 'Click “Play Gunna”', stop: 'stopping' });
  assert.equal(same, el);
  assert.ok(text(el).includes('Click “Play Gunna”'), 'the step as it changes');
  const stopping = buttons(el).find((one) => /mac-stop/.test(one.className));
  assert.equal(stopping.disabled, true);
  assert.ok(text(stopping).includes('Stopping…'));
  // With no stop given (a chat line on the Chats screen), no Stop is drawn.
  assert.equal(buttons(cardElement(card)).filter((one) => /mac-stop/.test(one.className)).length, 0);
});

// ——— Every card closeable ———

test('a card given a close has an × that only calls it: nothing is sent, answered or stopped', async (t) => {
  const document = dom();
  const sent = [];
  globals(t, document, async (message) => (sent.push(message), { ok: true }));
  const closes = [];
  for (const card of [
    { kind: 'ok', id: 'a1', question: 'Go?', options: ['Yes', 'No'], status: 'open' },
    { kind: 'weather', place: 'Here', high: 50 },
    { kind: 'tool', id: 'mac-w', live: true, work: 'w', task: 'X', stoppable: true },
    { kind: 'media', app: 'spotify', title: 'Song', state: 'playing', at: Date.now() },
    { kind: 'search', sources: [{ url: 'https://a.example/' }] },
    { kind: 'gallery', id: 'g-abc123', of: 'pictures', items: [{ n: 1, url: 'https://a.example/', title: 'One', thumb: 'https://a.example/1.jpg' }] }
  ]) {
    const el = cardElement(card, { close: (node) => closes.push(node.card.kind), stop: () => assert.fail('closing never stops') });
    const close = buttons(el).find((one) => one.className === 'card-close');
    assert.ok(close, `${card.kind} has its ×`);
    assert.equal(close.attributes['aria-label'], 'Close this card');
    assert.match(el.className, /\bclosable\b/);
    close.listeners.click[0]({ stopPropagation() {} });
  }
  await tick();
  assert.deepEqual(closes, ['ok', 'weather', 'tool', 'media', 'search', 'gallery']);
  assert.deepEqual(sent, [], 'closing sends nothing anywhere');
  // Off the row (the Chats screen, the Mac's windows): no ×.
  assert.equal(buttons(cardElement({ kind: 'weather', place: 'Here' })).filter((one) => one.className === 'card-close').length, 0);
});

test('phone.js folds a closed card away (none under reduced motion), and closing a question takes its pill too', async () => {
  const source = await readFile(new URL('../desktop/src/home/phone.js', import.meta.url), 'utf8');
  const close = source.slice(source.indexOf('function closeCard'), source.indexOf('async function stopWork'));
  assert.match(close, /if \(calm\(\)\) return gone\(\);/);
  assert.match(close, /dismiss\(`ask-\$\{entry\.card\.id\}`\)/);
  assert.doesNotMatch(close, /sendMessage/, 'it never acts on what the card is of');
  const css = await readFile(new URL('../desktop/src/home/phone.css', import.meta.url), 'utf8');
  assert.match(css, /\.card-close \{[^}]*width: 44px;[^}]*height: 44px;/s, 'a 44 px place to tap');
  assert.match(css, /@keyframes card-out/);
  assert.match(css, /--kind-media: #f5d76e;/);
});

test('in the row, a timer’s Cancel says so, so it isn’t taken for the card’s ×; off the row it’s as it was', async (t) => {
  const document = dom();
  globals(t, document, async () => ({ ok: true, now: Date.now(), timers: [{ id: 't1', text: 'Pasta', due: Date.now() + 60_000, timer: 600_000 }], open: [], done: [] }));
  await refreshCards();
  const view = { kind: 'task', id: 't1', type: 'timer', text: 'Pasta' };
  const cancel = (el) => buttons(el).find((one) => /\bdanger\b/.test(one.className));
  const inRow = cardElement(view, { close: () => undefined });
  const offRow = cardElement(view);
  assert.equal(cancel(inRow).attributes['aria-label'], 'Cancel: Pasta');
  assert.ok(text(cancel(inRow)).includes('Cancel'));
  assert.match(cancel(inRow).className, /\bworded\b/);
  assert.ok(!text(cancel(offRow)).includes('Cancel'), 'the Mac’s and the Chats screen’s cards are as they were');
});

// ——— What's playing ———

test('the list asked again leaves his pictures and videos as they are: the strip stays where it was swiped to', async (t) => {
  const document = dom();
  const list = { ok: true, now: Date.now(), timers: [], open: [], done: [] };
  globals(t, document, async () => list);
  const found = cardElement({ kind: 'gallery', id: 'g-abc123', of: 'pictures', items: [{ n: 1, url: 'https://a.example/', title: 'One', thumb: 'https://a.example/1.jpg' }] });
  const timer = cardElement({ kind: 'task', id: 't1', type: 'timer', text: 'Pasta' });
  // Both `.card`, as on the page.
  document.roots.push(found, timer);
  await tick();
  const strip = found.querySelector('.gallery-items');
  const words = timer.children[0];
  assert.ok(strip && words);
  await refreshCards();
  assert.equal(found.querySelector('.gallery-items'), strip);
  assert.notEqual(timer.children[0], words, 'the others are drawn again');
});

test('what’s playing: its player, the song, its art only from https, the volume kept to 0–100', () => {
  const now = 1_000_000;
  const view = mediaView({ kind: 'media', app: 'spotify', title: 'Fukumean\u0007', artist: 'Gunna', album: 'a Gift & a Curse', art: 'https://i.scdn.co/image/abc', state: 'playing', position: 30, duration: 125.4, volume: 140, at: now - 5000 }, now);
  assert.equal(view.label, 'Now playing · Spotify');
  assert.equal(view.title, 'Fukumean');
  assert.equal(view.detail, 'Gunna');
  assert.equal(view.media.art, 'https://i.scdn.co/image/abc');
  assert.equal(view.media.position, 35, 'played on since it was read');
  assert.equal(view.media.duration, 125);
  assert.equal(view.media.volume, 100);
  assert.equal(mediaView({ app: 'music', state: 'paused', title: 'X', art: 'http://a.example/x.jpg' }).media.art, '', 'no http art');
  assert.equal(mediaView({ app: 'music', state: 'paused', title: 'X' }).label, 'Paused · Music');
  assert.equal(mediaView({ app: 'vlc', state: 'weird' }).label, 'Nothing playing', 'an unknown player and state are nothing');
  assert.equal(mediaView({ state: 'stopped' }).title, '');
  assert.equal(mediaView({ state: 'playing', volume: -3 }).media.volume, null, 'no volume read: no slider');
  assert.equal(cardView({ kind: 'media', state: 'paused', title: 'Y', position: 10, duration: 60 }, { clock: 5 }).media.position, 10);
});

test('the song’s place: on while it plays, still while it’s paused, never past its end', () => {
  assert.equal(mediaPosition({ state: 'playing', position: 10, at: 1000 }, 3000), 12);
  assert.equal(mediaPosition({ state: 'paused', position: 10, at: 1000 }, 3000), 10);
  assert.equal(mediaPosition({ state: 'playing', position: 100, duration: 101, at: 1 }, 1e9), 101);
  assert.equal(mediaPosition({ state: 'playing', position: 'x' }), 0);
  assert.deepEqual([0, 5.9, 65, 3599, 3725].map(mediaClock), ['0:00', '0:05', '1:05', '59:59', '1:02:05']);
  assert.equal(mediaClock(-4), '0:00');
});

test('a tap shows at once what it’ll do: paused where it is, played from there, another song from its start, the volume', () => {
  const playing = { kind: 'media', state: 'playing', position: 10, at: 1000, volume: 40 };
  assert.deepEqual(mediaNext(playing, 'toggle', undefined, 3000), { ...playing, state: 'paused', position: 12, at: 3000 });
  assert.equal(mediaNext({ ...playing, state: 'paused' }, 'toggle', undefined, 3000).state, 'playing');
  assert.deepEqual(mediaNext(playing, 'next', undefined, 3000), { ...playing, state: 'playing', position: 0, at: 3000 });
  assert.equal(mediaNext(playing, 'volume', 73.6, 3000).volume, 74);
  assert.equal(mediaNext(playing, 'volume', 900, 3000).volume, 100);
  assert.equal(mediaNext(playing, 'what', undefined, 3000), playing);
});

test('the music card’s buttons: felt, shown at once, done on the Mac it’s of; a failure puts it back and says so', async (t) => {
  const document = dom();
  const sent = [];
  const felt = [];
  let answer = { ok: true, media: { app: 'spotify', title: 'Next one', artist: 'Gunna', state: 'playing', position: 0, duration: 200, volume: 40, at: Date.now() } };
  globals(t, document, async (message) => (sent.push(message), answer), { haptic: (style) => felt.push(style) });
  const el = cardElement({ kind: 'media', mac: 'mac-1', app: 'spotify', title: 'Song', artist: 'Gunna', art: 'https://i.scdn.co/image/abc', state: 'playing', position: 20, duration: 180, volume: 40, at: Date.now() });
  document.roots.push(el);
  assert.equal(el.dataset.kind, 'media');
  const art = elements(el).find((one) => one.tag === 'img');
  assert.equal(art.referrerPolicy, 'no-referrer');
  const labels = buttons(el).map((one) => one.attributes['aria-label']);
  assert.deepEqual(labels, ['Previous song', 'Pause', 'Next song']);
  const slider = elements(el).find((one) => one.tag === 'input');
  assert.equal(slider.type, 'range');
  assert.equal(slider.value, '40');
  assert.equal(slider.attributes['aria-label'], 'Volume');

  // Pause: the card says paused before the Mac's answered, and the Mac's answer is what stays.
  answer = { ok: true, media: { app: 'spotify', title: 'Song', artist: 'Gunna', state: 'paused', position: 21, duration: 180, volume: 40, at: Date.now() } };
  const pause = buttons(el).find((one) => one.attributes['aria-label'] === 'Pause');
  const going = pause.listeners.click[0]();
  assert.equal(el.card.state, 'paused', 'at once');
  await going;
  assert.deepEqual(sent.at(-1), { type: 'jester/media', op: 'toggle', mac: 'mac-1' });
  assert.deepEqual(felt, ['selection']);
  assert.equal(el.card.mac, 'mac-1', 'still of that Mac');
  assert.ok(buttons(el).some((one) => one.attributes['aria-label'] === 'Play'));

  // The volume, let go of: sent as a number, shown where it was let go.
  slider.value = '65';
  slider.listeners.input[0]();
  assert.equal(el.sliding, true);
  answer = { ok: true, media: { ...answer.media, volume: 65 } };
  await slider.listeners.change[0]();
  assert.deepEqual(sent.at(-1), { type: 'jester/media', op: 'volume', value: 65, mac: 'mac-1' });
  assert.equal(el.sliding, false);
  assert.equal(el.card.volume, 65);

  // Didn't go through: back as it was, and a word on the card.
  answer = { ok: false, error: 'No Mac' };
  await buttons(el).find((one) => one.attributes['aria-label'] === 'Next song').listeners.click[0]();
  assert.equal(el.card.volume, 65);
  assert.equal(el.card.state, 'paused');
  assert.ok(text(el).includes('Couldn’t reach the music on your Mac'));
});

test('asked afresh, what’s playing is taken; an answer from before their own tap isn’t; nothing open is "Nothing playing"', async (t) => {
  const document = dom();
  let answer = null;
  const sent = [];
  globals(t, document, async (message) => (sent.push(message), answer));
  const el = cardElement({ kind: 'media', app: 'music', title: 'Old', state: 'playing', position: 5, duration: 100, at: Date.now() });
  answer = { ok: true, media: { app: 'music', title: 'New', state: 'playing', position: 50, duration: 100, at: Date.now() } };
  await refreshMedia(el);
  assert.deepEqual(sent.at(-1), { type: 'jester/media', op: 'now' });
  assert.equal(el.card.title, 'New');
  assert.ok(text(el).includes('New'));
  // A tap just now says more than an answer asked for before it.
  el.mediaAt = Date.now();
  answer = { ok: true, media: { app: 'music', title: 'Stale', state: 'paused', at: Date.now() } };
  await refreshMedia(el);
  assert.equal(el.card.title, 'New');
  el.mediaAt = 0;
  answer = { ok: true, media: null };
  await refreshMedia(el);
  assert.equal(el.card.state, 'stopped');
  assert.ok(text(el).includes('Nothing playing'));
  // Not a music card: nothing asked.
  const count = sent.length;
  await refreshMedia(cardElement({ kind: 'weather', place: 'Here' }));
  assert.equal(sent.length, count);
});

test('between answers the bar and the time move along by themselves', (t) => {
  const document = dom();
  globals(t, document);
  const at = Date.now();
  const el = cardElement({ kind: 'media', app: 'spotify', title: 'Song', state: 'playing', position: 10, duration: 100, at });
  mediaTick(el, at + 15_000);
  assert.equal(el.querySelector('.media-at').textContent, '0:25');
  assert.equal(el.querySelector('.media-bar > b').style.width, '25%');
});

// ——— Wiring ———

test('home.js no longer hands the phone briefings and offers for its row; phone.js keeps its music card current only in view', async () => {
  const home = await readFile(new URL('../desktop/src/home/home.js', import.meta.url), 'utf8');
  assert.doesNotMatch(home, /phone\.shelves/);
  const phone = await readFile(new URL('../desktop/src/home/phone.js', import.meta.url), 'utf8');
  assert.match(phone, /document\.visibilityState !== 'hidden' && current\(\) === 'main'/);
  assert.match(phone, /MEDIA_POLL_MS = 5000/);
  assert.match(phone, /type: 'jester\/stop', op: 'stop', work: id/);
  const html = await readFile(new URL('../desktop/src/home/home.html', import.meta.url), 'utf8');
  for (const name of ['i-laptop', 'i-music', 'i-play', 'i-pause', 'i-previous', 'i-next', 'i-volume', 'i-stop']) assert.match(html, new RegExp(`<symbol id="${name}"`));
});

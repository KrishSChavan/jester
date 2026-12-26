// Pictures and videos on his pages (home/gallery.js, 2026-12-25): the card's small ones, one of them large over the
// page, the sites' players talked to by message, turned down while they or he talk, and what he's asked by voice.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { cardElement, cardView } from '../desktop/src/home/cards.js';
import { lineElement, lineSources } from '../desktop/src/home/chats.js';
import { closeGallery, createStage, galleryElement, galleryUp, openGallery, playerOf, watchGallery } from '../desktop/src/home/gallery.js';
import { replyCards, rowOf } from '../desktop/src/home/phone.js';
import { cardOf, cardsOf } from '../desktop/src/main/chat-archive.js';

// ——— A page made by hand: elements that never take markup ———

const elements = (node) => (typeof node === 'object' ? [node, ...node.children.flatMap(elements)] : []);
const text = (node) => (typeof node === 'object' ? (node.textContent ?? '') + node.children.map(text).join('') : String(node));
const of = (node, name) => elements(node).filter((one) => new RegExp(`(?:^| )${name}(?: |$)`).test(one.className || ''));
const tick = () => new Promise((resolve) => setImmediate(resolve));

/** The page's own words for something, run as they stand: `source` of home.js, windows.js or phone.js, from one mark to the next. */
const source = (name) => readFile(new URL(`../desktop/src/${name}`, import.meta.url), 'utf8');
const between = (text, from, to) => {
  const at = text.indexOf(from);
  assert.ok(at >= 0, from);
  return text.slice(at, text.indexOf(to, at));
};

function page(t, { phone = false, sendMessage = async () => ({ ok: true }) } = {}) {
  const windowListeners = new Set();
  const others = [];
  const observers = [];
  const heard = [];
  const sent = [];
  const document = { activeElement: null };
  const make = (tag) => {
    const node = {
      tag, children: [], attributes: {}, dataset: {}, listeners: {}, className: '', parentNode: null,
      style: { setProperty() {} },
      classList: {
        set: new Set(),
        add(...names) { names.forEach((name) => this.set.add(name)); },
        contains(name) { return this.set.has(name); },
        toggle(name, on) { if (on ?? !this.set.has(name)) this.set.add(name); else this.set.delete(name); }
      },
      append(...nodes) { for (const one of nodes) { if (typeof one === 'object') one.parentNode = this; this.children.push(one); } },
      replaceChildren(...nodes) { for (const one of this.children) if (typeof one === 'object') one.parentNode = null; this.children = []; this.append(...nodes); },
      remove() { if (this.parentNode) this.parentNode.children = this.parentNode.children.filter((one) => one !== this); this.parentNode = null; },
      setAttribute(name, value) { this.attributes[name] = String(value); if (name === 'open') this.open = true; },
      removeAttribute(name) { delete this.attributes[name]; },
      addEventListener(name, listener) { (this.listeners[name] ||= []).push(listener); },
      fire(name, event = {}) { for (const listener of this.listeners[name] || []) listener({ target: this, preventDefault() { this.defaultPrevented = true; }, stopPropagation() {}, ...event }); },
      focus() { document.activeElement = this; },
      querySelector(selector) { return of(this, selector.replace('.', ''))[0] || null; },
      get childElementCount() { return this.children.filter((one) => typeof one === 'object').length; },
      set innerHTML(_) { assert.fail('what came over the wire stays text'); }
    };
    if (tag === 'iframe') node.contentWindow = { posted: [], postMessage(message, origin) { this.posted.push({ message, origin }); } };
    if (tag === 'dialog') Object.assign(node, { showModal() { assert.fail('nothing could be seen or pressed over a modal one'); } });
    return node;
  };
  Object.assign(document, { createElement: make, createElementNS: (_ns, tag) => make(tag), querySelector: () => null, documentElement: make('html'), body: make('body') });
  const screens = Object.assign(make('main'), { id: 'screens', inert: false });
  document.querySelectorAll = (selector) => (selector.includes('#screens') ? [screens] : []);
  if (phone) document.documentElement.classList.add('phone');
  const stubs = {
    document,
    chrome: { runtime: { sendMessage: async (message) => (sent.push(message), sendMessage(message)), onMessage: { addListener: (listener) => heard.push(listener) } } },
    addEventListener: (name, listener) => (name === 'message' ? windowListeners.add(listener) : others.push({ name, listener })),
    removeEventListener: (name, listener) => (name === 'message' ? windowListeners.delete(listener) : others.splice(0, others.length, ...others.filter((one) => one.name !== name || one.listener !== listener))),
    MutationObserver: class { constructor(run) { observers.push(run); } observe() {} }
  };
  const before = Object.fromEntries(Object.keys(stubs).map((name) => [name, globalThis[name]]));
  Object.assign(globalThis, stubs);
  t.after(async () => {
    closeGallery();
    await tick();
    Object.assign(globalThis, before);
  });
  return {
    document, sent, screens, listeners: windowListeners,
    /** Something happening to the window itself: a key, or the Mac's word (main/windows.js). @returns {boolean} whether it was taken */
    window(name, event = {}) {
      const taken = { ...event, preventDefault() { this.stopped = true; }, stopPropagation() { this.kept = true; } };
      for (const one of [...others]) if (one.name === name) one.listener(taken);
      return taken.stopped === true && taken.kept === true;
    },
    /** The player says something, as its site's page would. */
    says: (frame, data, { origin = new URL(frame.src).origin, source = frame.contentWindow } = {}) => [...windowListeners].forEach((listener) => listener({ data, origin, source })),
    state(next) { document.body.dataset.state = next; observers.forEach((run) => run()); },
    /** home.js's own drawVoice and mood, from the frames main sends. */
    async voices() {
      const home = await source('home/home.js');
      const draw = new Function('orb', 'ORB_STATES', 'followMic', 'drawPending', 'heard', 'drawNow', 'THINKING_MS', `let moodTimer = null, heardNow = '', chat = { lines: [] };
        ${between(home, 'function mood(', '\n}\n')}\n}\n${between(home, 'function drawVoice(', '\n}\n')}\n}\nreturn { drawVoice, end: () => clearTimeout(moodTimer) };`)({ show() {}, say() {}, levels() {} }, {}, () => {}, () => {}, () => {}, () => {}, 60000);
      t.after(draw.end);
      return (voice) => { draw.drawVoice(voice); observers.forEach((run) => run()); };
    },
    ask: (message) => heard.forEach((listener) => listener({ type: 'jester/gallery', ...message })),
    did: (ask) => sent.find((one) => one.op === 'did' && one.ask === ask),
    frame: (node = document.body) => elements(node).find((one) => one.tag === 'iframe'),
    dialog: () => elements(document.body).find((one) => one.tag === 'dialog')
  };
}

const YT = 'dQw4w9WgXcQ';
const videos = () => ({ kind: 'gallery', id: 'g-abc123', of: 'videos', query: 'fold a sheet', items: [
  { n: 1, url: `https://www.youtube.com/watch?v=${YT}`, title: 'Folding it <b>well</b>', site: 'YouTube', thumb: 'https://i.ytimg.com/vi/x/mq.jpg', from: 'youtube', video: YT, channel: 'Home', length: '3:34' },
  { n: 2, url: 'https://vimeo.com/1084537', title: 'Another', site: 'vimeo.com', from: 'vimeo', video: '1084537' },
  { n: 4, url: 'https://news.example/clip', title: 'Elsewhere', site: 'news.example' }
] });
const pictures = () => ({ kind: 'gallery', id: 'g-def456', of: 'pictures', query: 'red pandas', items: [
  { n: 1, url: 'https://a.example/one', title: 'One', site: 'a.example', thumb: 'https://t.example/1.jpg', image: 'https://a.example/1.jpg' },
  { n: 2, url: 'https://b.example/two', title: 'Two', site: 'b.example', thumb: 'https://t.example/2.jpg' }
] });
const youtubeSays = (playerState, more = {}) => JSON.stringify({ event: 'infoDelivery', info: { playerState, ...more } });
const commands = (frame) => frame.contentWindow.posted.map(({ message }) => JSON.parse(message)).filter((one) => one.event === 'command' && one.func !== 'addEventListener').map(({ func, args }) => [func, ...args].join(' '));

// ——— The players ———

test('a player’s address is made from which video it is, and from nothing else of the card’s', () => {
  assert.deepEqual(playerOf({ from: 'youtube', video: YT, url: 'https://evil.example/' }), { src: `https://www.youtube-nocookie.com/embed/${YT}?autoplay=1&playsinline=1&enablejsapi=1&rel=0`, origin: 'https://www.youtube-nocookie.com' });
  assert.equal(playerOf({ from: 'vimeo', video: '1084537' }).src, 'https://player.vimeo.com/video/1084537?autoplay=1&playsinline=1');
  assert.equal(playerOf({ from: 'tiktok', video: '7106594312292453675' }).src, 'https://www.tiktok.com/player/v1/7106594312292453675?autoplay=1');
  for (const item of [{ from: 'youtube', video: `${YT}?x` }, { from: 'youtube', video: '../../evil' }, { from: 'constructor', video: YT }, { from: 'dailymotion', video: 'x84sh87' }, { url: 'https://news.example/clip' }, null]) assert.equal(playerOf(item), null);
});

test('the frame is walled in, tells YouTube where it is, and only its own site is talked to or heard', async (t) => {
  const { document, frame, says } = page(t);
  const stage = createStage({ host: document.body, card: videos(), n: 1 });
  const player = frame();
  assert.equal(player.referrerPolicy, 'strict-origin-when-cross-origin');
  assert.equal(player.attributes.sandbox, 'allow-scripts allow-same-origin allow-presentation allow-popups allow-popups-to-escape-sandbox');
  player.fire('load');
  assert.deepEqual(player.contentWindow.posted[0], { message: '{"event":"listening","id":1}', origin: 'https://www.youtube-nocookie.com' });
  says(player, JSON.stringify({ event: 'onError', info: 150 }), { origin: 'https://evil.example' });
  says(player, JSON.stringify({ event: 'onError', info: 150 }), { source: {} });
  assert.equal(frame(), player, 'another page can’t take it down');
  says(player, youtubeSays(1));
  assert.deepEqual(await stage.ready, { ok: true });
  stage.close();
  assert.equal(elements(document.body).length, 1, 'nothing left behind');
});

test('one YouTube won’t have played here says so, with the link to where it does', async (t) => {
  const { document, frame, says, listeners } = page(t);
  const stage = createStage({ host: document.body, card: videos(), n: 1 });
  says(frame(), JSON.stringify({ event: 'onError', info: 101 }));
  assert.deepEqual(await stage.ready, { ok: false, text: 'YouTube won’t let that one play here. Its link is on the screen.' });
  assert.equal(frame(), undefined);
  assert.equal(listeners.size, 0);
  const still = of(document.body, 'gallery-still')[0];
  assert.match(text(still), /YouTube won’t let this one play here\.Open in YouTube/);
  assert.equal(elements(still).find((one) => one.tag === 'a').href, `https://www.youtube.com/watch?v=${YT}`);
  assert.equal(await stage.pause(), false);
  stage.close();
});

test('paused and played only when the player says it did', async (t) => {
  const { document, frame, says } = page(t);
  const stage = createStage({ host: document.body, card: videos(), n: 1 });
  says(frame(), youtubeSays(1));
  const pausing = stage.pause();
  assert.deepEqual(commands(frame()), ['pauseVideo']);
  says(frame(), youtubeSays(2));
  assert.equal(await pausing, true);
  const playing = stage.play();
  says(frame(), youtubeSays(1));
  assert.equal(await playing, true);
  stage.close();
});

test('turned down while they or he talk, and back to as loud as it was; paused, it stays paused', async (t) => {
  const { document, frame, says } = page(t);
  const stage = createStage({ host: document.body, card: videos(), n: 1 });
  says(frame(), youtubeSays(1, { volume: 80 }));
  stage.duck(true);
  says(frame(), youtubeSays(1, { volume: 15 }));
  stage.duck(true);
  stage.duck(false);
  assert.deepEqual(commands(frame()), ['setVolume 15', 'setVolume 80'], 'never played or paused for it');
  stage.close();
});

test('one that comes up while he’s talking goes back to how loud they’d left that player, not to full', (t) => {
  const { document, frame, says } = page(t);
  const stage = createStage({ host: document.body, card: videos(), n: 1 });
  stage.duck(true);
  says(frame(), youtubeSays(1, { volume: 30 }));
  says(frame(), youtubeSays(1, { volume: 15 }));
  stage.duck(false);
  assert.deepEqual(commands(frame()).filter((said) => said.startsWith('setVolume')), ['setVolume 15', 'setVolume 30']);
  stage.close();
});

test('gone to another screen or chat, or asked something on a computer: the video’s put away, not left over it', async () => {
  const home = await source('home/home.js');
  assert.match(between(home, '  onChange: (screen) => {', 'orb.pause'), /closeGallery\(\{ byHand: true \}\)/);
  assert.match(between(home, '  onChat: (chat, reply) => {', 'drawChat'), /closeGallery\(\{ byHand: true \}\)/);
  assert.match(between(home, "    case 'jester/asking':", 'break;'), /message\.asking\?\.id && !onPhone\(\)\) closeGallery\(\{ byHand: true \}\)/);
});

test('on an iPhone it’s paused for the talking instead, and played again only if it was playing', async (t) => {
  const { document, frame, says } = page(t, { phone: true });
  const stage = createStage({ host: document.body, card: videos(), n: 1 });
  // Opened by voice: he's still talking as it starts.
  stage.duck(true);
  says(frame(), youtubeSays(1));
  assert.deepEqual(commands(frame()), ['pauseVideo']);
  says(frame(), youtubeSays(2));
  stage.duck(false);
  assert.deepEqual(commands(frame()), ['pauseVideo', 'playVideo']);
  says(frame(), youtubeSays(1));
  // "Pause", said while it's paused for them saying it: it stays so.
  stage.duck(true);
  says(frame(), youtubeSays(2));
  assert.equal(await stage.pause(), true);
  stage.duck(false);
  assert.deepEqual(commands(frame()), ['pauseVideo', 'playVideo', 'pauseVideo']);
  // Paused by hand before they talk: nothing's done to it.
  stage.duck(true);
  stage.duck(false);
  assert.equal(commands(frame()).length, 3);
  // "Play it": once they've done talking.
  stage.duck(true);
  assert.equal(await stage.play(), true);
  assert.equal(commands(frame()).length, 3);
  stage.duck(false);
  assert.equal(commands(frame()).at(-1), 'playVideo');
  stage.close();
});

// ——— Pictures ———

test('a picture: the small one at once, the whole one when it’s here, and the small one kept if it never is', async (t) => {
  const { document } = page(t);
  const shown = [];
  const stage = createStage({ host: document.body, card: pictures(), n: 1, onShow: (n, { byHand }) => shown.push([n, byHand]) });
  const view = of(document.body, 'gallery-view')[0];
  const [small] = view.children;
  assert.equal(small.src, 'https://t.example/1.jpg');
  assert.equal(small.referrerPolicy, 'no-referrer');
  assert.equal(small.alt, 'One');
  small.fire('load');
  assert.deepEqual(await stage.ready, { ok: true });
  // Round again past the last, by the arrows and by voice.
  of(document.body, 'gallery-step')[0].fire('click');
  assert.equal(stage.n, 2);
  const last = stage.next();
  assert.equal(stage.n, 1);
  view.children[0].fire('error');
  view.children[0].fire('error');
  assert.equal((await last).ok, false);
  assert.match(text(view), /This picture won’t load\.Open on a\.example/);
  assert.deepEqual(shown, [[1, false], [2, true], [1, false]]);
  assert.equal(await stage.play(), false, 'a picture doesn’t play');
  stage.close();
});

// ——— The card ———

test('the card: each a button with its number and what it is, one with no player here a link to its page', (t) => {
  page(t);
  const opened = [];
  const list = galleryElement(videos(), { onOpen: (n) => opened.push(n) });
  const items = of(list, 'gallery-item');
  assert.deepEqual(items.map((one) => one.tag), ['button', 'button', 'a']);
  assert.deepEqual(items.map((one) => one.attributes['aria-label']), ['1. Folding it <b>well</b>, Home, 3:34', '2. Another', '4. Elsewhere, news.example, opens on news.example']);
  assert.deepEqual(of(list, 'gallery-n').map(text), ['1', '2', '4'], 'the number it’s asked for by, not its place');
  assert.equal(items[2].href, 'https://news.example/clip');
  assert.equal(items[2].rel, 'noopener noreferrer');
  items[1].fire('click');
  assert.deepEqual(opened, [2]);
  const bad = galleryElement({ of: 'pictures', items: [{ n: 1, url: 'javascript:alert(1)', thumb: 'https://t.example/1.jpg' }, { n: 2, url: 'https://a.example/', thumb: 'http://t.example/1.jpg' }] }, { onOpen() {} });
  assert.equal(of(bad, 'gallery-item').length, 1);
  assert.equal(elements(bad).filter((one) => one.tag === 'img').length, 0);
});

test('a card in his chats: kept as it is, drawn on his window and website too, with no player in it', (t) => {
  page(t);
  assert.equal(cardOf(videos()).kind, 'gallery');
  assert.deepEqual(cardsOf([pictures(), { kind: 'gallery', id: 'nope' }]), [cardOf(pictures())]);
  assert.equal(cardView(pictures()).label, 'Pictures');
  assert.equal(cardView(videos()).title, 'fold a sheet');
  const card = cardElement(videos());
  assert.equal(card.dataset.kind, 'gallery');
  assert.equal(of(card, 'gallery-item').length, 3);
  assert.equal(elements(card).some((one) => one.tag === 'iframe'), false);
  const line = lineElement({ who: 'jester', text: 'Here.', cards: [{ kind: 'weather', place: 'Here' }, videos()], sources: [{ url: 'https://news.example/clip', title: 'Elsewhere' }] });
  assert.deepEqual(elements(line).filter((one) => one.card).map((one) => one.card.kind), ['gallery'], 'the others stay the phone’s');
  assert.equal(of(line, 'research-source').length, 0, 'its pages are on the card already');
});

test('on the phone it’s first, and the web’s results are only the pages it isn’t of', () => {
  const line = { who: 'jester', at: 'x', cards: [{ kind: 'weather', place: 'Here' }, pictures()], sources: [{ url: 'https://a.example/one' }, { url: 'https://b.example/two' }] };
  assert.deepEqual(replyCards(line).map((card) => card.kind), ['gallery', 'weather']);
  const more = { ...line, sources: [...line.sources, { url: 'https://c.example/' }] };
  assert.deepEqual(lineSources(more), [{ url: 'https://c.example/' }]);
  assert.deepEqual(rowOf({ replies: [more], scope: 's' }).map((one) => one.key), ['gallery:g-def456', 'weather:x:1', 'search:x:search']);
  assert.deepEqual(replyCards({ ...line, cards: [] }).map((card) => card.kind), ['search'], 'with no pictures, as before');
});

// ——— Over the page, by hand and by voice ———

test('opened by hand he’s told, and told again when it’s put away; Escape is this one’s alone', async (t) => {
  const { document, sent, dialog, frame, screens, window } = page(t);
  const button = document.createElement('button');
  button.focus();
  openGallery(videos(), 1);
  assert.equal(dialog().open, true);
  assert.equal(document.activeElement.className, 'gallery-close');
  assert.equal(screens.inert, true, 'what’s under it is out of reach');
  assert.equal(window('keydown', { key: 'a' }), false);
  assert.equal(window('keydown', { key: 'Escape' }), true, 'home.js’s Escape leaves it alone, wherever the focus is');
  assert.equal(screens.inert, false);
  assert.equal(window('keydown', { key: 'Escape' }), false, 'put away, Escape is the page’s again');
  assert.equal(dialog(), undefined);
  assert.equal(frame(), undefined);
  assert.equal(document.activeElement, button);
  openGallery(videos(), 2);
  of(document.body, 'gallery-step')[1].fire('click');
  of(document.body, 'gallery-close')[0].fire('click');
  assert.deepEqual(sent.map(({ op, id, n }) => [op, id, n]), [['opened', 'g-abc123', 1], ['closed', 'g-abc123', undefined], ['opened', 'g-abc123', 2], ['opened', 'g-abc123', 4], ['closed', 'g-abc123', undefined]]);
});

test('asked by voice: done, then said to be done, and only then', async (t) => {
  const { ask, did, sent, says, frame, dialog, state } = page(t);
  watchGallery();
  ask({ ask: 'a0', op: 'pause' });
  await tick();
  assert.deepEqual(did('a0'), { type: 'jester/gallery', op: 'did', ask: 'a0', ok: false }, 'with no words, so main knows nothing’s up');
  state('speaking');
  ask({ ask: 'a1', op: 'open', card: videos(), n: 1 });
  await tick();
  assert.equal(did('a1'), undefined, 'not till it’s playing');
  says(frame(), youtubeSays(1));
  await tick();
  assert.deepEqual(did('a1'), { type: 'jester/gallery', op: 'did', ask: 'a1', ok: true, n: 1 });
  assert.deepEqual(commands(frame()), ['setVolume 15'], 'he’s still talking');
  state('resting');
  assert.deepEqual(commands(frame()), ['setVolume 15', 'setVolume 100']);
  const opened = dialog();
  // The same one again carries on; another of the same card is in the same place.
  ask({ ask: 'a2', op: 'open', card: videos(), n: 2 });
  assert.equal(dialog(), opened);
  assert.match(frame().src, /player\.vimeo\.com/);
  // One that plays only on its own page: opened there, its link up here.
  ask({ ask: 'a3', op: 'open', card: videos(), n: 4 });
  await tick();
  assert.deepEqual(sent.filter((one) => one.type === 'jester/research'), [{ type: 'jester/research', op: 'open', url: 'https://news.example/clip' }]);
  assert.equal(did('a3').text, 'That one plays only on news.example, so I opened it there.');
  ask({ ask: 'a4', op: 'open', card: videos(), n: 9 });
  ask({ ask: 'a5', op: 'close' });
  await tick();
  assert.equal(did('a4').ok, false);
  assert.equal(did('a5').ok, true);
  assert.equal(dialog(), undefined);
  assert.equal(sent.some((one) => one.op === 'opened' || one.op === 'closed'), false, 'he knows: he was asked');
});

test('asked aloud on the phone: it plays on through the mic’s being open after, and is hushed the moment they talk', async (t) => {
  const { ask, says, frame, voices } = page(t, { phone: true });
  watchGallery();
  const voice = await voices();
  // As conversation.js says it: their words, his thinking, what he says of it, and the mic open for more.
  voice({ active: true, start: true, hold: 8000, called: true });
  voice({ transcript: { text: 'play the first one' } });
  voice({ phase: 'heard', text: 'play the first one' });
  voice({ phase: 'thinking' });
  ask({ ask: 'w1', op: 'open', card: videos(), n: 1 });
  says(frame(), youtubeSays(1));
  assert.deepEqual(commands(frame()), ['pauseVideo'], 'he’s about to talk');
  says(frame(), youtubeSays(2));
  voice({ phase: 'speaking', text: 'Opened number 1.' });
  voice({ phase: 'speaking', done: true });
  assert.deepEqual(commands(frame()), ['pauseVideo', 'playVideo']);
  says(frame(), youtubeSays(1));
  voice({ active: true, start: true, hold: 12000, waiting: true });
  assert.equal(commands(frame()).length, 2, 'only the mic’s open: it plays on');
  // Said without his name: a voice, then words. Hushed at the voice, though it was listening all along.
  voice({ active: true, start: true, hold: 8000 });
  assert.equal(commands(frame()).at(-1), 'pauseVideo');
  says(frame(), youtubeSays(2));
  voice({ transcript: { text: 'who is that' } });
  assert.equal(commands(frame()).length, 3);
  // A cough after all: back to only being open.
  voice({ active: true, start: true, hold: 5000, waiting: true });
  assert.equal(commands(frame()).at(-1), 'playVideo');
  says(frame(), youtubeSays(1));
  // Heard whole, with no frame of its own before it: down while he thinks, if not for long.
  voice({ phase: 'heard', text: 'who is that' });
  assert.equal(commands(frame()).at(-1), 'pauseVideo');
});

test('a long think gives the video back once, however many steps he says he’s on', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
  const { ask, says, frame, state } = page(t);
  watchGallery();
  ask({ ask: 'l1', op: 'open', card: videos(), n: 1 });
  says(frame(), youtubeSays(1));
  state('listening');
  for (let i = 0; i < 7; i += 1) {
    state('thinking');
    t.mock.timers.tick(1000);
  }
  assert.deepEqual(commands(frame()), ['setVolume 15', 'setVolume 100']);
});

test('over, it’s over: played again when asked, and only then; “pause” has nothing to do', async (t) => {
  const { document, frame, says } = page(t, { phone: true });
  const stage = createStage({ host: document.body, card: videos(), n: 1 });
  says(frame(), youtubeSays(1));
  says(frame(), youtubeSays(0));
  // On the phone, their talking doesn't start it over.
  stage.duck(true);
  stage.duck(false);
  assert.equal(await stage.pause(), true);
  assert.deepEqual(commands(frame()), []);
  // "Play it again", said: once they've done talking.
  stage.duck(true);
  assert.equal(await stage.play(), true);
  assert.deepEqual(commands(frame()), []);
  stage.duck(false);
  assert.deepEqual(commands(frame()), ['playVideo']);
  says(frame(), youtubeSays(1));
  says(frame(), youtubeSays(0));
  // The same number again, by hand.
  let done = null;
  stage.show(1).then((result) => (done = result));
  await tick();
  assert.equal(commands(frame()).length, 2);
  assert.equal(done, null, 'not till it’s playing');
  says(frame(), youtubeSays(1));
  await tick();
  assert.deepEqual(done, { ok: true });
  stage.close();
});

test('the other players’ way of saying it’s over', async (t) => {
  const { document, frame, says } = page(t);
  const card = videos();
  card.items.push({ n: 5, url: 'https://www.tiktok.com/@x/video/7106594312292453675', title: 'T', from: 'tiktok', video: '7106594312292453675' });
  const stage = createStage({ host: document.body, card, n: 2 });
  const posted = () => frame().contentWindow.posted.map(({ message }) => message);
  says(frame(), JSON.stringify({ event: 'play' }));
  assert.ok(posted().includes(JSON.stringify({ method: 'addEventListener', value: 'ended' })));
  says(frame(), JSON.stringify({ event: 'ended' }));
  let before = posted().length;
  void stage.play();
  assert.deepEqual(posted().slice(before), [JSON.stringify({ method: 'play' })]);
  void stage.show(5);
  says(frame(), { 'x-tiktok-player': true, type: 'onStateChange', value: 1 });
  says(frame(), { 'x-tiktok-player': true, type: 'onStateChange', value: 0 });
  before = posted().length;
  void stage.play();
  assert.deepEqual(posted().slice(before), [{ 'x-tiktok-player': true, type: 'play', value: undefined }]);
  stage.close();
});

test('with one up, a phone’s notes are over it, not in it or under it: a timer’s Stop can be pressed', async (t) => {
  const { document, dialog } = page(t, { phone: true });
  openGallery(videos(), 1);
  assert.equal(dialog().parentNode.className, 'gallery-veil');
  assert.equal(dialog().attributes['aria-modal'], undefined, 'or VoiceOver would leave the notes out');
  assert.equal(document.body.inert, undefined);
  const [css, phone, web] = await Promise.all(['home/home.css', 'home/phone.css', 'web/web.css'].map(source));
  const layer = (sheet, rule) => Number(/z-index: (\d+);/.exec(between(sheet, `${rule} {`, '}'))[1]);
  assert.ok(layer(css, '\n.gallery-veil') < layer(web, '\n.jester-landing'));
  assert.ok(layer(css, '\n.gallery-veil') < layer(phone, 'html.phone .toasts'));
  // Pressed beside it, it's put away; on it, not.
  const veil = dialog().parentNode;
  veil.fire('click', { target: dialog() });
  assert.ok(dialog());
  veil.fire('click');
  assert.equal(dialog(), undefined);
});

test('a question while one’s up is a note over it, and going to it puts the video away', async (t) => {
  const { sent, dialog } = page(t, { phone: true });
  const phone = await source('home/phone.js');
  const toasts = [];
  const went = [];
  const asking = new Function('requestScope', 'dismiss', 'current', 'galleryUp', 'closeGallery', 'askingToast', 'hasCompose', 'go', 'openBox', 'alignCompose', 'toast', 'drawRow', `let askingNow = null, askingEndedAt = 0, askingScope = '', reviewing = ''; const chat = {};
    return { ${between(phone, '    asking(next) {', '\n    },\n')}\n    } };`)(() => '', () => {}, () => 'main', galleryUp, closeGallery, () => ({ title: 'Send it?', text: '', buttons: [{ title: 'Yes' }], tap: '' }), () => false, (screen) => went.push(screen), () => {}, () => {}, (one) => toasts.push(one), () => {});
  asking.asking({ id: 'q1' });
  assert.equal(toasts.length, 0, 'on his screen it’s a card in the row');
  openGallery(videos(), 1);
  asking.asking({ id: 'q2' });
  assert.equal(toasts[0].id, 'ask-q2');
  toasts[0].onTap();
  assert.equal(dialog(), undefined);
  assert.deepEqual(went, ['main']);
  assert.equal(sent.at(-1).op, 'closed', 'he’s told');
});

test('the website’s window put out of the way: its video is paused, not left playing in a window nobody sees', async (t) => {
  const { ask, says, frame, window } = page(t);
  watchGallery();
  ask({ ask: 'h1', op: 'open', card: videos(), n: 1 });
  says(frame(), youtubeSays(1));
  const windows = await source('main/windows.js');
  const did = [];
  const cloud = { isDestroyed: () => false, hide: () => did.push('hidden'), webContents: { executeJavaScript: async (code) => new Function('dispatchEvent', 'CustomEvent', code)((event) => (did.push(event.name), window(event.name)), class { constructor(name) { this.name = name; } }) } };
  new Function('cloud', `${between(windows, 'function hideCloud()', '\n}\n')}\n}\nhideCloud();`)(cloud);
  assert.deepEqual(did, ['jester-away', 'hidden']);
  assert.deepEqual(commands(frame()), ['pauseVideo']);
  assert.equal(windows.match(/cloud\.hide\(\)/g).length, 1, 'never hidden without its page being told');
  assert.equal(windows.match(/if \(spot\) hideCloud\(\);/g).length, 2);
});

test('a link in his window or the website’s goes to the browser, an old page’s plain http too, and nothing else does', async () => {
  const windows = await source('main/windows.js');
  const opened = [];
  const openOutside = new Function('shell', `${between(windows, 'function openOutside(', '\n}\n')}\n}\nreturn openOutside;`)({ openExternal: (url) => opened.push(url) });
  for (const url of ['https://a.example/', 'http://old.example/clip', 'file:///etc/passwd', 'javascript:alert(1)', 'about:blank']) openOutside(url);
  assert.deepEqual(opened, ['https://a.example/', 'http://old.example/clip']);
  assert.equal(windows.match(/setWindowOpenHandler\(\(\{ url \}\) => \{\n\s+openOutside\(url\);\n\s+return \{ action: 'deny' \};/g).length, 2);
});

test('paused while it’s still loading, it’s paused as it starts, once; played again by hand, it’s left', async (t) => {
  const { ask, did, says, frame } = page(t);
  watchGallery();
  ask({ ask: 'c1', op: 'open', card: videos(), n: 1 });
  says(frame(), JSON.stringify({ event: 'initialDelivery', info: { playerState: -1 } }));
  ask({ ask: 'c2', op: 'pause' });
  await tick();
  assert.equal(did('c2').ok, true);
  const before = commands(frame()).filter((one) => one.startsWith('pauseVideo')).length;
  says(frame(), youtubeSays(1));
  assert.equal(commands(frame()).filter((one) => one.startsWith('pauseVideo')).length, before + 1);
  says(frame(), youtubeSays(2));
  says(frame(), youtubeSays(1));
  assert.equal(commands(frame()).filter((one) => one.startsWith('pauseVideo')).length, before + 1);
});

test('asked for by voice and not to be played here: he’s told why, and that it’s up', async (t) => {
  const { ask, did, sent, says, frame } = page(t);
  watchGallery();
  ask({ ask: 'b1', op: 'open', card: videos(), n: 1 });
  says(frame(), JSON.stringify({ event: 'onError', info: 153 }));
  await tick();
  assert.equal(did('b1').ok, false);
  assert.match(did('b1').text, /YouTube won’t let that one play here/);
  assert.deepEqual(sent.map((one) => one.op), ['opened', 'did'], '“close it” is about this one from now on');
});

test('the page: icons, places to tap, and room for the island', async () => {
  const read = (name) => readFile(new URL(`../desktop/src/home/${name}`, import.meta.url), 'utf8');
  const [html, css, phone, home] = await Promise.all(['home.html', 'home.css', 'phone.css', 'home.js'].map(read));
  for (const name of ['i-picture', 'i-play', 'i-open', 'i-close', 'i-back', 'i-forward']) assert.equal(html.split(`id="${name}"`).length, 2, name);
  assert.match(css, /\.gallery-step,\n\.gallery-close \{[^}]*width: 44px;\n {2}height: 44px;/);
  assert.match(phone, /html\.phone \.gallery-stage \{\n {2}padding: calc\(56px \+ var\(--safe-top\)\) 0 var\(--safe-bottom\);/);
  assert.match(phone, /html\.phone \.card-row \.gallery-items \{[^}]*overscroll-behavior-x: contain;/);
  assert.match(home, /^watchGallery\(\);$/m);
});

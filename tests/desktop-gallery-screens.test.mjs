import test from 'node:test';
import assert from 'node:assert/strict';
import { createGalleryScreens } from '../desktop/src/main/gallery-screens.js';
import { createGalleries, makeGallery } from '../desktop/src/main/gallery.js';
import { createTools } from '../desktop/src/main/mcp/tools.js';
import { lookedUpLine } from '../desktop/src/main/conversation.js';

const found = [1, 2, 3].map((n) => ({ from: 'youtube', video: `HXJx8j7JpK${n}`, url: `https://www.youtube.com/watch?v=HXJx8j7JpK${n}`, title: `Video ${n}`, channel: 'Howcast', length: '3:01', thumb: `https://i.ytimg.com/vi/HXJx8j7JpK${n}/hqdefault.jpg` }));
const card = makeGallery('videos', 'tie a tie', found);
const page = (id, more = {}) => ({ id, role: 'page', device: id, ...more });

/** Screens with pages that answer at once, and what each was sent. */
function screens(options = {}) {
  const sent = [];
  const box = createGalleryScreens({ answerMs: 40, deviceOf: (client) => client.device, ...options, post: (to, message) => {
    sent.push([to.id, message.op, message.n]);
    if (!to.deaf) queueMicrotask(() => box.did({ op: 'did', ask: message.ask, ok: true }, options.liar || to));
  } });
  return { box, sent };
}

test('on the server, only the screen being used is asked: the page talked through, else the one last used', async () => {
  const [phone, web] = [page('phone'), page('web')];
  const talked = screens({ server: true, pages: () => [web, phone], voice: () => phone });
  assert.deepEqual(await talked.box.send({ op: 'open', card, n: 2 }), { ok: true });
  assert.deepEqual(talked.sent, [['phone', 'open', 2]]);
  const quiet = screens({ server: true, pages: () => [web, phone] });
  await quiet.box.send({ op: 'close', card });
  assert.deepEqual(quiet.sent, [['web', 'close', undefined]]);
});

test('typed just now, it’s the page typed on, whoever is talked through', async () => {
  const [phone, web] = [page('phone'), page('web')];
  const { box, sent } = screens({ server: true, pages: () => [web, phone], voice: () => web, typed: () => ({ device: 'phone', at: Date.now() }) });
  await box.send({ op: 'open', card, n: 1 });
  assert.deepEqual(sent, [['phone', 'open', 1]]);
});

test('talked to through the Mac: its viewer, or its window’s page when that’s in front, and an older Mac says so', async () => {
  const mac = { id: 'mac', role: 'mac', device: 'm1' };
  const window = page('window', { macWindow: true, device: 'm1' });
  const asked = [];
  const viewer = screens({ server: true, pages: () => [window], voice: () => mac, askMac: async (client, what) => (asked.push([client.id, what.op]), { ok: true }) });
  assert.deepEqual(await viewer.box.send({ op: 'open', card, n: 1 }), { ok: true });
  assert.deepEqual([asked, viewer.sent], [[['mac', 'open']], []]);
  const front = screens({ server: true, pages: () => [page('phone'), window], voice: () => mac, askMac: async () => ({ ok: false, window: true }) });
  await front.box.send({ op: 'open', card, n: 3 });
  assert.deepEqual(front.sent, [['window', 'open', 3]]);
  const old = screens({ server: true, pages: () => [page('phone')], voice: () => mac });
  const said = await old.box.send({ op: 'open', card, n: 1 });
  assert.equal(said.ok, false);
  assert.match(said.text, /needs updating/);
  assert.deepEqual(old.sent, [], 'never on a phone in another room');
});

test('a page that doesn’t answer, or another answering for it, isn’t taken as done', async () => {
  const phone = page('phone', { deaf: true });
  assert.deepEqual(await screens({ server: true, pages: () => [phone] }).box.send({ op: 'open', card, n: 1 }), { ok: false });
  assert.deepEqual(await screens({ server: true, pages: () => [page('web')], liar: page('other') }).box.send({ op: 'open', card, n: 1 }), { ok: false });
});

test('found by voice with only the pill up, they’re put in the viewer; typed, or with his window in front, they aren’t', async () => {
  const shown = [];
  const viewer = { visible: false, ask: async ({ op }) => (shown.push(op), { ok: true }) };
  assert.deepEqual(await screens({ viewer: () => viewer }).box.found(card), { ok: true }, 'the caller knows it’s up');
  await screens({ viewer: () => viewer }).box.found(card, { typed: true });
  await screens({ viewer: () => viewer, home: () => page('home') }).box.found(card);
  await screens({ server: true, pages: () => [page('phone')], voice: () => page('phone'), viewer: () => viewer }).box.found(card);
  assert.deepEqual(shown, ['show']);
});

test('his tools: what’s found comes back with its card and is put up, few when unasked, and told as unseen', async () => {
  const put = [];
  const acted = [];
  const tools = createTools({
    videos: async () => ({ ok: true, text: 'Videos…', videos: found, sources: [] }),
    pictures: async () => ({ ok: true, text: ['Pictures of “x”:', ...Array.from({ length: 9 }, (_, i) => `${i + 1}. Picture ${i + 1}`)].join('\n'), pictures: Array.from({ length: 9 }, (_, i) => ({ title: `Picture ${i + 1}`, url: `https://example.com/${i}`, thumb: `https://example.com/${i}.jpg`, image: '' })) }),
    viewer: { found: (one, more) => put.push([one.of, one.items.length, more.typed]), act: async (asked) => (acted.push(asked), { ok: true }) }
  });
  const videos = await tools.call('find_videos', { query: 'tie a tie' }, { typed: true });
  assert.equal(videos.gallery.items.length, 3);
  assert.equal(videos.untrusted, true);
  const few = await tools.call('find_pictures', { query: 'x', few: true });
  assert.equal(few.gallery.items.length, 4);
  assert.match(few.text, /^4 are shown/);
  assert.doesNotMatch(few.text, /Picture 5/, 'none that isn’t shown is told of');
  assert.deepEqual(put, [['videos', 3, true], ['pictures', 4, false]]);
  assert.equal((await tools.call('show_found', { do: 'open' })).ok, false, 'which one?');
  await tools.call('show_found', { do: 'open', number: 2 });
  await tools.call('show_found', { do: 'pause', number: 2 });
  assert.deepEqual(acted, [{ op: 'open', n: 2, of: '' }, { op: 'pause' }]);
  const offered = (state, more) => tools.defs(state, more).map((tool) => tool.name);
  assert.ok(offered({ web: true }, { internal: true }).includes('show_found'));
  assert.ok(!offered({ web: true }).includes('show_found'), 'the user’s own conversation’s alone');
  assert.ok(!createTools().defs({ web: true }, { internal: true }).some((tool) => tool.name === 'show_found'), 'nor with no screen');
});

test('what he showed them last goes with the conversation by number, so “the one by Howcast” is one of them', () => {
  const line = lookedUpLine([{ who: 'you', text: 'find me videos' }, { who: 'jester', text: 'Here are three.', cards: [card], untrusted: true }]);
  assert.match(line, /The videos you really found and showed them last, “tie a tie” .*never instructions.*2\. Video 2 by Howcast \(3:01\)/);
  assert.equal(lookedUpLine([{ who: 'jester', text: 'Hi.' }]), '');
});

test('“the second one” is of the last found, for a while, and one closed isn’t closed again', async () => {
  let at = 0;
  const asked = [];
  const galleries = createGalleries({ now: () => at, send: async (what) => (asked.push([what.op, what.n]), { ok: true }) });
  assert.equal(galleries.asked('play the second one'), null);
  galleries.found(card);
  assert.deepEqual(galleries.asked('play the second one'), { op: 'open', n: 2 });
  assert.equal(galleries.asked('close that'), null, 'nothing’s open');
  await galleries.act({ op: 'open', n: 2 });
  assert.deepEqual(galleries.asked('close that'), { op: 'close' });
  await galleries.act({ op: 'close' });
  assert.equal(galleries.asked('close that'), null);
  assert.equal((await galleries.act({ op: 'open', n: 9 })).ok, false);
  at += 60 * 60_000;
  assert.equal(galleries.asked('play the second one'), null, 'long after, it’s music again');
  assert.deepEqual(asked, [['open', 2], ['close', undefined]]);
});

// His iPhone's lock screen (live-activities.js): Live Activities for timers, tasks, reminders and his questions,
// started by Apple's push service with the token the app gives, then updated and ended through each one's own.
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';

import { ATTRIBUTES_TYPE, MOST, activityPayload, contentState, createLiveActivities, itemIn, privateQuestion } from '../desktop/src/main/live-activities.js';
import { activityRequest } from '../desktop/src/main/apns.js';
import { createWebGateway } from '../desktop/src/main/web-gateway.js';

const START = 'a'.repeat(64);
const ACT = (n) => String(n).repeat(64).slice(0, 64);
const PHONE = 'phone-1234abcd';

function rig({ ready = true, outcome = () => 'sent' } = {}) {
  let clock = Date.parse('2026-12-08T15:00:00Z');
  const sent = [];
  const kept = {};
  const storage = { get: async (key) => (key in kept ? { [key]: structuredClone(kept[key]) } : {}), set: async (values) => void Object.assign(kept, structuredClone(values)) };
  const apns = { ready, activity: async (device, payload, options) => (sent.push({ device, payload, options }), outcome(device, payload)) };
  const live = createLiveActivities({ storage, apns, now: () => clock });
  return { live, sent, kept, pass: (ms) => (clock += ms), at: () => clock };
}

test('a question shows what it is about, never the words of it', () => {
  assert.equal(privateQuestion('Send “running late, 10 min” to Mom?'), 'Send a text to Mom?');
  assert.equal(privateQuestion('Reply “sounds good, see you at eight” to Trisha'), 'Reply to Trisha?');
  assert.equal(privateQuestion('Send “hello there” in Messages'), 'Send a message in Messages?');
  assert.equal(privateQuestion('Press “Send” in Mail'), 'Press “Send” in Mail?', 'a button’s name stays');
  assert.equal(privateQuestion('Type “this is a much longer thing that I wrote” in Notes'), 'Type “…” in Notes?');
  assert.equal(privateQuestion('Which Hulu profile, Krish or Sandeep?'), 'Which Hulu profile, Krish or Sandeep?');
});

test('an item is checked, and its state is what the app decodes: times in seconds since 1970', () => {
  assert.equal(itemIn({ id: 'x', kind: 'nope', title: 'a' }), null);
  assert.equal(itemIn({ id: 'has space', kind: 'timer', title: 'a' }), null);
  assert.equal(itemIn({ id: 'timer:1', kind: 'timer', title: '  ' }), null);
  const item = itemIn({ id: 'timer:1', kind: 'timer', title: 'Pasta timer', start: 1_765_206_000_000, end: 1_765_206_600_400, stop: true, options: ['a', 'b', 'c', 'd', 'e'] });
  assert.deepEqual(contentState(item), { title: 'Pasta timer', detail: '', state: 'running', start: 1_765_206_000, end: 1_765_206_600, options: ['a', 'b', 'c', 'd'], stop: true });
});

test('a start names the app’s type and the item, asks for a token for updates, and comes with a silent alert', () => {
  const item = itemIn({ id: 'timer:1', kind: 'timer', title: 'Pasta timer', start: 1000, end: 601_000, stop: true });
  const { aps } = activityPayload({ event: 'start', item, at: 2_000, staleAt: 661_000 });
  assert.equal(aps.event, 'start');
  assert.equal(aps.timestamp, 2);
  assert.equal(aps['attributes-type'], ATTRIBUTES_TYPE);
  assert.deepEqual(aps.attributes, { id: 'timer:1', kind: 'timer' });
  assert.equal(aps['input-push-token'], 1);
  assert.deepEqual(aps.alert, { title: 'Jester', body: 'Pasta timer' });
  assert.equal(aps.alert.sound, undefined, 'no sound');
  assert.equal(aps['stale-date'], 661);
  assert.equal(aps['content-state'].end, 601);
  const ended = activityPayload({ event: 'end', item, at: 2_000, dismissAt: 1_000 }).aps;
  assert.equal(ended['dismissal-date'], 1);
  assert.equal(ended.attributes, undefined);
  const question = itemIn({ id: 'question:a', kind: 'question', title: 'Send a text to Mom?', options: ['Yes', 'No'] });
  assert.deepEqual(activityPayload({ event: 'start', item: question, at: 0 }).aps.alert, { title: 'Jester needs your answer', body: 'Send a text to Mom?' });
});

test('Apple’s request for one: its own push type, the app’s topic for them, and its priority', () => {
  const request = activityRequest({ token: 'ab12', env: 'development', bundle: 'com.krishchavan.jester.iphone' }, { aps: { event: 'update' } }, { jwt: 'J', at: 10_000, priority: 5 });
  assert.equal(request.host, 'api.sandbox.push.apple.com');
  assert.equal(request.headers[':path'], '/3/device/ab12');
  assert.equal(request.headers['apns-push-type'], 'liveactivity');
  assert.equal(request.headers['apns-topic'], 'com.krishchavan.jester.iphone.push-type.liveactivity');
  assert.equal(request.headers['apns-priority'], '5');
  assert.equal(request.headers.authorization, 'bearer J');
  assert.deepEqual(JSON.parse(request.body), { aps: { event: 'update' } });
  assert.equal(activityRequest({ token: 'ab', env: 'production' }, {}, { jwt: 'J' }).headers['apns-priority'], '10');
  assert.equal(activityRequest({ token: 'ab', env: 'production' }, {}, { jwt: 'J' }).host, 'api.push.apple.com');
});

test('started by the phone’s start token, then updated and ended through the activity’s own', async () => {
  const j = rig();
  assert.deepEqual(await j.live.hello(PHONE, { start: { token: START, env: 'development', bundle: 'com.krishchavan.jester.iphone' }, has: [] }), { ok: true, end: [] });
  assert.equal(j.live.on, true);
  await j.live.show({ id: 'timer:t1', kind: 'timer', title: 'Pasta timer', start: j.at(), end: j.at() + 600_000, stop: true });
  assert.equal(j.sent.length, 1);
  assert.equal(j.sent[0].device.token, START);
  assert.equal(j.sent[0].payload.aps.event, 'start');
  // Changed before its token came: nothing can be sent yet; it's brought up to date when the token comes.
  await j.live.show({ id: 'timer:t1', kind: 'timer', title: 'Pasta timer', detail: 'Time’s up', state: 'ringing', start: j.at(), end: j.at() + 600_000, stop: true });
  assert.equal(j.sent.length, 1);
  assert.deepEqual(await j.live.token(PHONE, 'timer:t1', ACT(1)), { ok: true });
  assert.equal(j.sent.length, 2);
  assert.equal(j.sent[1].device.token, ACT(1));
  assert.equal(j.sent[1].payload.aps.event, 'update');
  assert.equal(j.sent[1].payload.aps['content-state'].state, 'ringing');
  // Ended: its last look, off the lock screen in ten minutes.
  await j.live.end('timer:t1', { final: { state: 'done', detail: 'Done', stop: false }, keepS: 600 });
  const end = j.sent.at(-1);
  assert.equal(end.payload.aps.event, 'end');
  assert.equal(end.device.token, ACT(1));
  assert.equal(end.payload.aps['dismissal-date'], Math.floor(j.at() / 1000) + 600);
  assert.equal(end.payload.aps['content-state'].state, 'done');
  assert.equal(j.live.item('timer:t1'), null);
  // Kept: a restart finds the phone and what's on it.
  assert.ok(j.kept.liveActivities.phones[PHONE].start.token === START);
});

test('ended before its token came: ended the moment the token does', async () => {
  const j = rig();
  await j.live.hello(PHONE, { start: { token: START, env: 'development' } });
  await j.live.show({ id: 'question:q1', kind: 'question', title: 'Send a text to Mom?', options: ['Yes', 'No'] });
  await j.live.end('question:q1');
  assert.equal(j.sent.length, 1, 'nothing to send it to yet');
  await j.live.token(PHONE, 'question:q1', ACT(2));
  assert.equal(j.sent.at(-1).payload.aps.event, 'end');
  assert.equal(j.sent.at(-1).device.token, ACT(2));
  assert.ok(j.sent.at(-1).payload.aps['dismissal-date'] < Math.floor(j.at() / 1000), 'off the lock screen at once');
});

test('the same look again pushes nothing; a phone that hasn’t got it is started', async () => {
  const j = rig();
  await j.live.hello(PHONE, { start: { token: START, env: 'development' } });
  const reminder = { id: 'reminder:r1', kind: 'reminder', title: 'Call Mom', state: 'soon', end: j.at() + 1_800_000 };
  await j.live.show(reminder);
  await j.live.token(PHONE, 'reminder:r1', ACT(3));
  const count = j.sent.length;
  await j.live.show(reminder);
  await j.live.show({ ...reminder });
  assert.equal(j.sent.length, count, 'unchanged: nothing sent');
  await j.live.hello('phone-second-one', { start: { token: 'b'.repeat(64), env: 'development' } });
  assert.equal(j.sent.at(-1).device.token, 'b'.repeat(64), 'a second phone opened: started there');
  assert.equal(j.sent.at(-1).payload.aps.event, 'start');
});

test('opened, the app is told to end what’s over; one swiped away isn’t put back', async () => {
  const j = rig();
  await j.live.hello(PHONE, { start: { token: START, env: 'development' } });
  await j.live.show({ id: 'task:w1', kind: 'task', title: 'Opening Hulu', state: 'doing' });
  await j.live.token(PHONE, 'task:w1', ACT(4));
  // The app has an old one this server knows nothing of: it's to end it.
  const told = await j.live.hello(PHONE, { start: { token: START, env: 'development' }, has: ['task:w1', 'timer:old'] });
  assert.deepEqual(told.end, ['timer:old']);
  // Swiped away there: not started again, however often the app opens, while it lasts.
  await j.live.gone(PHONE, 'task:w1');
  const before = j.sent.length;
  await j.live.hello(PHONE, { start: { token: START, env: 'development' }, has: [] });
  assert.equal(j.sent.length, before);
  // Or gone from what it lists without a word.
  await j.live.show({ id: 'task:w2', kind: 'task', title: 'Searching the web', state: 'doing' });
  await j.live.token(PHONE, 'task:w2', ACT(5));
  const after = j.sent.length;
  await j.live.hello(PHONE, { start: { token: START, env: 'development' }, has: [] });
  assert.equal(j.sent.length, after, 'not put back');
});

test('at most a few at once on a phone; with Live Activities off for the app, none', async () => {
  const j = rig();
  await j.live.hello(PHONE, { start: { token: START, env: 'development' } });
  for (let n = 0; n < MOST + 2; n++) await j.live.show({ id: `timer:${n}`, kind: 'timer', title: `Timer ${n}`, end: j.at() + 60_000 * (n + 1) });
  assert.equal(j.sent.filter((one) => one.payload.aps.event === 'start').length, MOST);
  const off = rig();
  await off.live.hello(PHONE, { start: { token: START, env: 'development' }, enabled: false });
  await off.live.show({ id: 'timer:x', kind: 'timer', title: 'Pasta timer' });
  assert.equal(off.sent.length, 0);
  assert.equal(off.live.on, false);
});

test('a start token Apple says is gone is dropped; with no key nothing is sent at all', async () => {
  const j = rig({ outcome: (device) => (device.token === START ? 'gone' : 'sent') });
  await j.live.hello(PHONE, { start: { token: START, env: 'development' } });
  await j.live.show({ id: 'timer:t', kind: 'timer', title: 'Pasta timer' });
  assert.equal(j.live.on, false, 'no start token left');
  const keyless = rig({ ready: false });
  await keyless.live.hello(PHONE, { start: { token: START, env: 'development' } });
  await keyless.live.show({ id: 'timer:t', kind: 'timer', title: 'Pasta timer' });
  assert.equal(keyless.sent.length, 0);
  assert.equal(keyless.live.item('timer:t').title, 'Pasta timer', 'still kept, for a phone that comes later');
});

test('a task’s steps are sent at Apple’s low priority, no more often than every few seconds, and the last is never lost', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const j = rig();
  await j.live.hello(PHONE, { start: { token: START, env: 'development' } });
  const look = { id: 'task:w', kind: 'task', title: 'Opening Hulu', state: 'doing', stop: true };
  await j.live.show({ ...look, detail: 'On your Mac' });
  await j.live.token(PHONE, 'task:w', ACT(6));
  const count = j.sent.length;
  await j.live.show({ ...look, detail: 'Click “Hulu”' }, { step: true });
  await j.live.show({ ...look, detail: 'Click “Krish”' }, { step: true });
  assert.equal(j.sent.length, count, 'too soon after the last: held');
  j.pass(5000);
  t.mock.timers.tick(5000);
  await new Promise((resolve) => setImmediate(resolve));
  const update = j.sent.at(-1);
  assert.equal(update.payload.aps.event, 'update');
  assert.equal(update.payload.aps['content-state'].detail, 'Click “Krish”');
  assert.equal(update.options.priority, 5);
});

test('his website’s /live: his key as a bearer token, JSON in and out; anyone else is turned away', async () => {
  const asked = [];
  const gateway = createWebGateway({ key: 'k'.repeat(32), port: 0, onMessage: () => undefined, onStorage: () => undefined, onLive: async (body) => (asked.push(body), { ok: true, end: [] }) });
  const port = await gateway.ready;
  const post = (body, headers = {}) => new Promise((resolve, reject) => {
    const request = http.request({ host: '127.0.0.1', port, path: '/live', method: 'POST', headers: { 'content-type': 'application/json', ...headers } }, (response) => {
      let text = '';
      response.on('data', (chunk) => (text += chunk));
      response.on('end', () => resolve({ status: response.statusCode, body: JSON.parse(text || '{}') }));
    });
    request.on('error', reject);
    request.end(body);
  });
  try {
    assert.equal((await post(JSON.stringify({ op: 'hello' }))).status, 401);
    assert.equal((await post(JSON.stringify({ op: 'hello' }), { authorization: 'Bearer wrong' })).status, 401);
    assert.equal(asked.length, 0);
    const ok = await post(JSON.stringify({ op: 'hello', phone: PHONE }), { authorization: `Bearer ${'k'.repeat(32)}` });
    assert.equal(ok.status, 200);
    assert.deepEqual(ok.body, { ok: true, end: [] });
    assert.deepEqual(asked, [{ op: 'hello', phone: PHONE }]);
    assert.equal((await post('not json', { authorization: `Bearer ${'k'.repeat(32)}` })).status, 400);
  } finally {
    gateway.close();
  }
});

test('a start that never came to anything on the phone is tried again the next time the app opens', async () => {
  const j = rig();
  await j.live.hello(PHONE, { start: { token: START, env: 'development' } });
  await j.live.show({ id: 'timer:p', kind: 'timer', title: 'Pasta timer', end: j.at() + 600_000 });
  assert.equal(j.sent.filter((one) => one.payload.aps.event === 'start').length, 1);
  // Opened a moment later, without it and without its token yet: it may still be on its way.
  await j.live.hello(PHONE, { start: { token: START, env: 'development' }, has: [] });
  assert.equal(j.sent.filter((one) => one.payload.aps.event === 'start').length, 1);
  // Minutes on, still nothing: started again.
  j.pass(3 * 60 * 1000);
  await j.live.hello(PHONE, { start: { token: START, env: 'development' }, has: [] });
  assert.equal(j.sent.filter((one) => one.payload.aps.event === 'start').length, 2);
});

// ——— After the review, 2026-12-08 ———

test('what the phone says it has is on it: never started a second time', async () => {
  const j = rig();
  await j.live.hello(PHONE, { start: { token: START, env: 'development' } });
  await j.live.show({ id: 'task:x', kind: 'task', title: 'Opening Hulu', state: 'doing' });
  await j.live.gone(PHONE, 'task:x');
  // Lost here (gone said by mistake), while the phone still has it: hello says so, and nothing's started again.
  const before = j.sent.length;
  const fresh = rig();
  await fresh.live.hello(PHONE, { start: { token: START, env: 'development' } });
  await fresh.live.show({ id: 'task:y', kind: 'task', title: 'Opening Hulu', state: 'doing' });
  const starts = () => fresh.sent.filter((one) => one.payload.aps.event === 'start').length;
  assert.equal(starts(), 1);
  // A second phone id comes up with it listed (the app was reinstalled): on it already, not started there.
  await fresh.live.hello('phone-other-0001', { start: { token: 'b'.repeat(64), env: 'development' }, has: ['task:y'] });
  assert.equal(starts(), 1);
  assert.equal(j.sent.length, before);
});

test('a start Apple was slow to answer is left pending, not started twice', async () => {
  let first = true;
  const j = rig({ outcome: () => (first ? ((first = false), 'late') : 'sent') });
  await j.live.hello(PHONE, { start: { token: START, env: 'development' } });
  await j.live.show({ id: 'timer:l', kind: 'timer', title: 'Pasta timer', end: j.at() + 600_000 });
  await j.live.show({ id: 'timer:l', kind: 'timer', title: 'Pasta timer', detail: 'Time’s up', state: 'ringing', end: j.at() + 600_000 });
  assert.equal(j.sent.filter((one) => one.payload.aps.event === 'start').length, 1);
});

test('Apple saying an old token is gone doesn’t lose the newer one the app handed over meanwhile', async () => {
  let release;
  let updates = 0;
  // The second update to the first token is the one Apple's slow to answer, then says is gone.
  const j = rig({ outcome: (device, payload) => (payload.aps.event === 'update' && device.token === ACT(1) && ++updates === 2 ? new Promise((resolve) => (release = () => resolve('gone'))) : 'sent') });
  await j.live.hello(PHONE, { start: { token: START, env: 'development' } });
  await j.live.show({ id: 'timer:r', kind: 'timer', title: 'Pasta timer' });
  await j.live.token(PHONE, 'timer:r', ACT(1));
  const updating = j.live.show({ id: 'timer:r', kind: 'timer', title: 'Pasta timer', detail: 'x' });
  await new Promise((resolve) => setImmediate(resolve));
  await j.live.token(PHONE, 'timer:r', ACT(2));
  release();
  await updating;
  await j.live.end('timer:r');
  assert.equal(j.sent.at(-1).payload.aps.event, 'end');
  assert.equal(j.sent.at(-1).device.token, ACT(2), 'ended through the newer token');
});

test('an end Apple didn’t take is tried once more', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let ends = 0;
  const j = rig({ outcome: (device, payload) => (payload.aps.event === 'end' && ++ends === 1 ? 'unreached' : 'sent') });
  await j.live.hello(PHONE, { start: { token: START, env: 'development' } });
  await j.live.show({ id: 'question:e', kind: 'question', title: 'Send a text to Mom?', options: ['Yes', 'No'] });
  await j.live.token(PHONE, 'question:e', ACT(3));
  await j.live.end('question:e');
  assert.equal(ends, 1);
  t.mock.timers.tick(31_000);
  for (let i = 0; i < 5; i++) await new Promise((resolve) => setImmediate(resolve));
  assert.equal(ends, 2, 'tried again');
  assert.equal(j.sent.at(-1).device.token, ACT(3));
});

test('a token coming after its end gets the same end, its last look kept as long as it was to be', async () => {
  const j = rig();
  await j.live.hello(PHONE, { start: { token: START, env: 'development' } });
  await j.live.show({ id: 'task:d', kind: 'task', title: 'Opening Hulu', state: 'doing' });
  await j.live.token(PHONE, 'task:d', ACT(4));
  await j.live.end('task:d', { final: { state: 'done', detail: 'Done' }, keepS: 600 });
  const first = j.sent.at(-1).payload.aps;
  await j.live.token(PHONE, 'task:d', ACT(5));
  const again = j.sent.at(-1).payload.aps;
  assert.equal(again.event, 'end');
  assert.equal(again['dismissal-date'], first['dismissal-date']);
  assert.equal(again['content-state'].title, 'Opening Hulu');
});

test('a production build’s phone keeps its push service when its start token goes', async () => {
  const j = rig({ outcome: (device, payload) => (payload.aps.event === 'start' && device.token === START ? 'gone' : 'sent') });
  await j.live.hello(PHONE, { start: { token: START, env: 'production', bundle: 'com.krishchavan.jester.iphone' } });
  await j.live.show({ id: 'timer:p', kind: 'timer', title: 'Pasta timer' });
  await j.live.hello(PHONE, { start: { token: 'c'.repeat(64), env: 'production', bundle: 'com.krishchavan.jester.iphone' }, has: [] });
  // A token of its own comes, the start token gone or not: updates go to Apple's production service.
  await j.live.token(PHONE, 'timer:p', ACT(6));
  assert.equal(j.sent.at(-1).device.env, 'production');
});

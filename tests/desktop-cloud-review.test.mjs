/**
 * What a read-through of his server's side found on 2026-12-10, each run against the real code before it was mended:
 * a request that took the whole server down, a sign-in lock that guesses sent together walked past, a notification
 * that failed once and was never tried again, and a job's question that called off what the user had him doing.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import { WebSocket } from '../desktop/node_modules/ws/wrapper.mjs';
import { createWebGateway } from '../desktop/src/main/web-gateway.js';
import { createWebLogin } from '../desktop/src/main/web-login.js';
import { createPush } from '../desktop/src/main/push.js';
import { createTeller, PHONE_RETRY_MS } from '../desktop/src/main/tell.js';
import { createHermesKit } from '../desktop/src/main/hermes-tools.js';

const KEY = 'review-test-key-0123456789abcdef';
const memoryStorage = () => {
  const kept = {};
  return { get: async (key) => ({ [key]: kept[key] }), set: async (items) => void Object.assign(kept, items), remove: async (key) => void delete kept[key] };
};
const until = async (check, what = 'it', ms = 4000) => {
  for (const end = Date.now() + ms; ; ) {
    const got = await check();
    if (got) return got;
    if (Date.now() > end) throw new Error(`${what} never happened`);
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
};

/** The first line of what comes back to a request for the socket, written by hand: a browser would never send these. */
function upgradeWith(port, headers) {
  return new Promise((resolve) => {
    const socket = net.connect(port, '127.0.0.1', () => socket.write(`GET /socket HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: ${crypto.randomBytes(16).toString('base64')}\r\nSec-WebSocket-Version: 13\r\n${headers}\r\n`));
    let got = '';
    socket.on('data', (chunk) => (got += chunk));
    socket.on('error', () => resolve(got.split('\r\n')[0] || 'closed with an error'));
    socket.on('close', () => resolve(got.split('\r\n')[0] || 'closed with no answer'));
    setTimeout(() => socket.destroy(), 1500).unref();
  });
}

test('a request for the socket that can’t be read is turned away, and nothing gets out of the gateway uncaught', async (t) => {
  const failures = [];
  const caught = (err) => failures.push(err);
  process.on('uncaughtException', caught);
  t.after(() => process.removeListener('uncaughtException', caught));
  const gateway = createWebGateway({ key: KEY, port: 0, onMessage: async () => null, onStorage: async () => null });
  t.after(() => gateway.close());
  const port = await gateway.ready;
  assert.match(await upgradeWith(port, ''), /401/);
  assert.match(await upgradeWith(port, 'Cookie: jester_key=not-the-key\r\n'), /401/);
  // A cookie that doesn't decode: until 2026-12-10 this threw out of the listener, and the server's process ended.
  assert.match(await upgradeWith(port, 'Cookie: jester_key=%\r\n'), /401/);
  assert.match(await upgradeWith(port, 'Cookie: jester_key=%E0%A4%A\r\n'), /401/);
  // The same cookie on a plain request is no key either.
  const page = await fetch(`http://127.0.0.1:${port}/app/home/home.html`, { headers: { cookie: 'jester_key=%' }, redirect: 'manual' });
  assert.ok([401, 302, 303].includes(page.status), `answered ${page.status}`);
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(failures, []);
  // And he's still there for whoever has the key.
  const ws = new WebSocket(`ws://127.0.0.1:${port}/socket`, { headers: { Authorization: `Bearer ${KEY}` } });
  t.after(() => ws.terminate());
  await new Promise((resolve, reject) => (ws.once('open', resolve), ws.once('error', reject)));
});

test('a frame bigger than he takes closes that socket, and only that', async (t) => {
  const failures = [];
  const caught = (err) => failures.push(err);
  process.on('uncaughtException', caught);
  t.after(() => process.removeListener('uncaughtException', caught));
  const logged = [];
  const gateway = createWebGateway({ key: KEY, port: 0, onMessage: async () => null, onStorage: async () => null, log: (...parts) => logged.push(parts.join(' ')) });
  t.after(() => gateway.close());
  const port = await gateway.ready;
  const open = async () => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}/socket`, { headers: { Authorization: `Bearer ${KEY}` } });
    t.after(() => ws.terminate());
    await new Promise((resolve, reject) => (ws.once('open', resolve), ws.once('error', reject)));
    return ws;
  };
  const big = await open();
  const other = await open();
  const closed = new Promise((resolve) => big.once('close', (code) => resolve(code)));
  big.on('error', () => undefined);
  // 9 MB where 8 is the most: a Mac's first move-in can be this big, and has no limit of its own.
  big.send(JSON.stringify({ t: 'hello', role: 'mac', padding: 'x'.repeat(9 * 1024 * 1024) }));
  assert.equal(await closed, 1009, 'closed as too big');
  await new Promise((resolve) => setTimeout(resolve, 50));
  assert.deepEqual(failures, [], 'and nothing uncaught: with nobody listening for a socket’s error it ended the server');
  assert.ok(logged.some((line) => /socket failed/.test(line)), logged.join('\n'));
  assert.equal(other.readyState, 1, 'the other device is still connected');
});

test('wrong passwords sent together are counted one by one: the lock isn’t walked past, and the right one among them doesn’t sign in', async (t) => {
  const login = createWebLogin({ storage: memoryStorage() });
  await login.start();
  assert.deepEqual(await login.set('correct horse battery'), { ok: true, error: '' });
  // Straight at it: sixty wrong and then the right one, in the same moment, from one address.
  const tries = await Promise.all([...Array.from({ length: 60 }, (_, index) => login.check(`wrong guess number ${index}`, '203.0.113.9')), login.check('correct horse battery', '203.0.113.9')]);
  assert.equal(tries.filter((one) => !one.ok && !/Too many/.test(one.error)).length, 5, 'five were worked out, as when they come one at a time');
  assert.equal(tries.at(-1).ok, false, 'until 2026-12-10 all sixty were, and this one signed in');
  assert.ok(login.waitFor('203.0.113.9') > 0);
  // Another address isn't locked by that one's guessing, and the right password still signs in.
  assert.equal((await login.check('correct horse battery', '198.51.100.20')).ok, true);

  // Through his own door, as a browser posts it.
  const second = createWebLogin({ storage: memoryStorage() });
  await second.start();
  await second.set('correct horse battery');
  const gateway = createWebGateway({ key: KEY, port: 0, login: second, onMessage: async () => null, onStorage: async () => null });
  t.after(() => gateway.close());
  const port = await gateway.ready;
  const post = (password) => fetch(`http://127.0.0.1:${port}/sign-in`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ password }) }).then((reply) => ({ status: reply.status, cookie: reply.headers.get('set-cookie') || '' }));
  const answers = await Promise.all([...Array.from({ length: 40 }, (_, index) => post(`nope nope nope ${index}`)), post('correct horse battery')]);
  assert.equal(answers.filter((answer) => answer.status === 200).length, 0);
  assert.ok(!/jester_key=/.test(answers.at(-1).cookie), 'no key was handed out');
  assert.ok(answers.filter((answer) => answer.status === 429).length >= 35, 'the rest were turned away unread');
});

test('a notification the push service never got is tried again; one it may have got is not sent twice', async () => {
  let clock = 1_800_000_000_000;
  const now = () => clock;
  let calls = 0;
  let how = 'down';
  const fetchImpl = async () => {
    calls += 1;
    if (how === 'down') throw new TypeError('fetch failed');
    return { ok: true, status: 201 };
  };
  const push = createPush({ storage: memoryStorage(), fetchImpl, now, allowed: () => true });
  await push.start();
  const ecdh = crypto.createECDH('prime256v1');
  ecdh.generateKeys();
  await push.subscribe('phone', { endpoint: 'https://fcm.googleapis.com/x', keys: { p256dh: ecdh.getPublicKey().toString('base64url'), auth: crypto.randomBytes(16).toString('base64url') } });
  const teller = createTeller({ where: () => 'away', announce: () => null, release: async () => undefined, held: () => 0, phone: (message) => push.send(message), now });
  const job = { id: 'reminder-1', payload: { text: 'Call the dentist.', title: 'Reminder' } };
  // The push service can't be reached: to be tried again in half a minute.
  assert.deepEqual(await teller.say(job), { retryIn: PHONE_RETRY_MS });
  assert.equal(calls, 1);
  clock += PHONE_RETRY_MS;
  how = 'up';
  // Until 2026-12-10 the words were still marked "just sent" from the try that failed: nothing went, and it was held.
  const again = await teller.say(job);
  assert.equal(calls, 2, 'it went this time');
  assert.notDeepEqual(again, { hold: true });
  // Gone now: the same words straight after aren't sent a second time.
  assert.deepEqual(await push.send({ title: 'Reminder', text: 'Call the dentist.' }), { went: false, again: false, withheld: false });
  assert.equal(calls, 2);
});

/**
 * His hands as a chat on the server has them, with something of the user's own at work on the computer until
 * `freeNow`. `passing`: time goes by while the kit waits (a second and a half each look), for a computer that's never
 * free; without it the clock stands still, and the kit just looks again.
 */
function handsRig({ passing = false } = {}) {
  const did = [];
  let clock = 1_000_000;
  let busy = true;
  const hands = {
    run: async (command) => (did.push(['run', command]), { outcome: { ok: true, text: 'Done.' } }),
    inquire: async ({ question }) => (did.push(['asked', question]), 'JFK'),
    confirm: async (line) => (did.push(['leave asked', line]), true),
    get busy() {
      return busy;
    }
  };
  const logged = [];
  const kit = createHermesKit({
    hands: () => hands,
    job: () => ({ chat: 'local', said: 'plan my trip' }),
    tell: () => undefined,
    wait: async (ms) => {
      if (passing) clock += ms;
      await new Promise((resolve) => setTimeout(resolve, 2));
    },
    now: () => clock,
    busyMs: 10_000,
    log: (...parts) => logged.push(parts.join(' '))
  });
  return { kit, did, logged, freeNow: () => (busy = false), at: () => clock };
}

test('a job’s question waits its turn behind what the user has him doing, as its tasks do: asked at once, it called that off', async () => {
  const j = handsRig();
  const asking = j.kit.call('ask_user', { question: 'Which airport do you prefer?' });
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.deepEqual(j.did, [], 'not asked while their own task is at work');
  j.freeNow();
  const answered = await asking;
  assert.deepEqual(j.did, [['asked', 'Which airport do you prefer?']]);
  assert.match(answered.text, /JFK/);

  // Never free in the time it's given: Hermes is told they weren't asked, and what to do about it.
  const k = handsRig({ passing: true });
  const gave = await k.kit.call('ask_user', { question: 'Which airport do you prefer?' });
  assert.equal(gave.ok, false);
  assert.match(gave.text, /they weren’t asked/);
  assert.deepEqual(k.did, []);
  assert.match(k.logged.join('\n'), /its ask_user gave way to what the user was doing/);
});

test('Hermes’s pause for an OK takes the same turn: asked once the computer’s free, and a no if it never is', async () => {
  const j = handsRig();
  const leave = j.kit.confirm('local', 'Hermes wants to run: rm -rf ./scratch');
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.deepEqual(j.did, []);
  j.freeNow();
  assert.equal(await leave, true);
  assert.deepEqual(j.did, [['leave asked', 'Hermes wants to run: rm -rf ./scratch']]);

  // Busy for longer than it waits: not asked, and taken as a no, well inside the four minutes Hermes waits.
  const k = handsRig({ passing: true });
  const from = k.at();
  assert.equal(await k.kit.confirm('local', 'Hermes wants to run: rm -rf ./scratch'), false);
  assert.deepEqual(k.did, []);
  assert.ok(k.at() - from <= 151_500, `it waited ${k.at() - from} ms`);
  assert.match(k.logged.join('\n'), /taken as a no/);

  // One thing at a time: a task of the job's and its pause for an OK don't run together.
  const l = handsRig();
  l.freeNow();
  const [task, ok] = await Promise.all([l.kit.call('use_computer', { task: 'Open Notes' }), l.kit.confirm('local', 'Delete the draft?')]);
  assert.equal(task.ok, true);
  assert.equal(ok, true);
  assert.deepEqual(l.did.map(([what]) => what), ['run', 'leave asked']);
});

test('main.js: what’s typed in a linked Mac’s window, and what that Mac notes, go to the chat it’s in', () => {
  const main = fs.readFileSync(new URL('../desktop/src/main/main.js', import.meta.url), 'utf8');
  // With one chat across devices that's 'local', not a chat of the computer's own id that nobody is in.
  assert.match(main, /const macChat = \(computer\) => \(ONE_CHAT \? 'local' : computer\?\.id \|\| 'local'\);/);
  assert.match(main, /sessions\?\.used\(macChat\(computer\)\)\.conversation\.told\(text, \{ typed: true \}\)/);
  assert.match(main, /onNote: \(text, computer\) => sessions\?\.get\(macChat\(computer\)\)\.conversation\.note\?\.\(text, \{ untrusted: true \}\)/);
  assert.doesNotMatch(main, /sessions\?\.(?:used|get)\(computer\?\.id \|\| 'local'\)/);
  // Hermes's pause for an OK goes through its turn at the computer.
  assert.match(main, /confirm: \(job, line\) => hermesKit\.confirm\(job\.chat, line\)/);
  // On a server an error nobody caught ends him, to be started again: left to Electron it waits on a box nobody sees.
  assert.match(main, /if \(SERVER\) \{\n\s+process\.on\('uncaughtException'/);
});

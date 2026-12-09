// Notifications to his iPhone app through Apple's own push service (desktop/src/main/apns.js), the user's phone
// redesign, 2026-12-07: what's sent is signed as his team's, goes to the right one of Apple's two services for the
// app's token, and a token Apple says is gone is let go. Every key here is made for the test and thrown away.
import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http2 from 'node:http2';
import path from 'node:path';
import { HOSTS, TEAM, TOKEN_MS, TOPIC, apnsBody, apnsJwt, apnsRequest, createApns, findKey, keyIdOf, keyIn, tokenIn } from '../desktop/src/main/apns.js';
import { createPush } from '../desktop/src/main/push.js';
import { checkKey, localDir, serverCommands } from '../desktop/scripts/apns-key.mjs';
import { withShim } from '../desktop/src/main/web-gateway.js';
import { pushProblem } from '../desktop/src/home/devices-page.js';

/** A throwaway key, as Apple's .p8 is: a P-256 private key in PKCS#8 PEM. */
function throwaway() {
  const { privateKey, publicKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  return { pem: privateKey.export({ format: 'pem', type: 'pkcs8' }), privateKey, publicKey };
}

const scratch = () => fs.mkdtempSync(path.join(fs.realpathSync(process.env.TMPDIR || '/tmp'), 'jester-apns-'));
const TOKEN = 'ab'.repeat(32);
const PHONE = { token: TOKEN, env: 'development', bundle: TOPIC };

test('the signed token is ES256, names the key and his team, and verifies with the key’s public half', () => {
  const { privateKey, publicKey } = throwaway();
  const jwt = apnsJwt({ keyId: 'ABC123DEFG', key: privateKey, at: 1_800_000_000_500 });
  const [head, claims, signature] = jwt.split('.');
  assert.deepEqual(JSON.parse(Buffer.from(head, 'base64url')), { alg: 'ES256', kid: 'ABC123DEFG' });
  assert.deepEqual(JSON.parse(Buffer.from(claims, 'base64url')), { iss: TEAM, iat: 1_800_000_000 });
  assert.equal(Buffer.from(signature, 'base64url').length, 64, 'r‖s, as JOSE has it, not DER');
  assert.ok(crypto.verify('sha256', Buffer.from(`${head}.${claims}`), { key: publicKey, dsaEncoding: 'ieee-p1363' }, Buffer.from(signature, 'base64url')));
  assert.equal(TEAM, 'UXXL68D688');
});

test('a push as a request: the token’s host, Apple’s headers, and the body the app and page read', () => {
  const at = 1_800_000_000_000;
  const urgent = apnsRequest(PHONE, { title: 'Timer', body: 'Tea’s ready.', tag: 'reply', priority: 4 }, { jwt: 'J', at });
  assert.equal(urgent.host, HOSTS.development);
  assert.equal(urgent.host, 'api.sandbox.push.apple.com');
  assert.equal(urgent.headers[':method'], 'POST');
  assert.equal(urgent.headers[':path'], `/3/device/${TOKEN}`);
  assert.equal(urgent.headers.authorization, 'bearer J');
  assert.equal(urgent.headers['apns-topic'], 'com.krishchavan.jester.iphone');
  assert.equal(urgent.headers['apns-push-type'], 'alert');
  assert.equal(urgent.headers['apns-priority'], '10');
  assert.equal(urgent.headers['apns-collapse-id'], 'reply');
  assert.equal(urgent.headers['apns-expiration'], String(1_800_000_000 + 86400));
  assert.deepEqual(JSON.parse(urgent.body), { aps: { alert: { title: 'Timer', body: 'Tea’s ready.' }, sound: 'default', 'thread-id': 'reply' }, tag: 'reply' });
  const later = apnsRequest({ ...PHONE, env: 'production' }, { body: 'Mail from Sam.', priority: 3 }, { jwt: 'J', at });
  assert.equal(later.host, 'api.push.apple.com');
  assert.equal(later.headers['apns-priority'], '5');
  assert.equal(later.headers['apns-collapse-id'], undefined, 'no tag, nothing to fold into');
  assert.deepEqual(JSON.parse(later.body), { aps: { alert: { title: 'Jester', body: 'Mail from Sam.' }, sound: 'default', 'thread-id': 'jester' }, tag: '' });
});

test('a body too long for Apple’s 4 KB is cut, and says so', () => {
  const made = apnsBody({ title: 'Jester', body: 'é'.repeat(5000), tag: 'reply' });
  assert.ok(Buffer.byteLength(made) <= 4096);
  const { aps } = JSON.parse(made);
  assert.match(aps.alert.body, /^é+…$/);
  assert.ok(aps.alert.body.length > 1500);
  // Quotes and backslashes take two bytes each once escaped: still under.
  assert.ok(Buffer.byteLength(apnsBody({ body: '"\\'.repeat(3000) })) <= 4096);
  assert.equal(apnsBody({ body: 'short' }), JSON.stringify({ aps: { alert: { title: 'Jester', body: 'short' }, sound: 'default', 'thread-id': 'jester' }, tag: '' }));
});

test('only a token Apple gives, for one of its two services, is kept', () => {
  assert.deepEqual(tokenIn({ token: TOKEN.toUpperCase(), env: 'production', bundle: TOPIC }), { token: TOKEN, env: 'production', bundle: TOPIC, at: 0 });
  assert.equal(tokenIn({ token: TOKEN, env: 'staging' }), null);
  assert.equal(tokenIn({ token: 'abc', env: 'development' }), null);
  assert.equal(tokenIn({ token: `${TOKEN}zz`, env: 'development' }), null);
  assert.equal(tokenIn({ token: TOKEN, env: 'development', bundle: 'evil/../x' }), null);
  assert.equal(tokenIn(null), null);
});

test('the key: its id from Apple’s name for the file, the newest that reads as one', () => {
  assert.equal(keyIdOf('/x/AuthKey_ABC123DEFG.p8'), 'ABC123DEFG');
  assert.equal(keyIdOf('AuthKey_short.p8'), '');
  assert.equal(keyIdOf('key.pem'), '');
  assert.ok(keyIn(throwaway().pem).key);
  assert.match(keyIn('hello').why, /isn’t a private key/);
  const rsa = crypto.generateKeyPairSync('rsa', { modulusLength: 1024 }).privateKey.export({ format: 'pem', type: 'pkcs8' });
  assert.match(keyIn(rsa).why, /ES256/);
  const dir = scratch();
  assert.equal(findKey(dir), null);
  fs.writeFileSync(path.join(dir, 'AuthKey_OLDOLDOLD1.p8'), throwaway().pem);
  fs.utimesSync(path.join(dir, 'AuthKey_OLDOLDOLD1.p8'), new Date(1_000_000), new Date(1_000_000));
  fs.writeFileSync(path.join(dir, 'AuthKey_NEWNEWNEW1.p8'), throwaway().pem);
  fs.writeFileSync(path.join(dir, 'AuthKey_BROKENKEY1.p8'), 'not a key');
  assert.equal(findKey(dir).keyId, 'NEWNEWNEW1');
  assert.equal(findKey(path.join(dir, 'none')), null);
  fs.rmSync(dir, { recursive: true, force: true });
});

/** Apple's push service, played by an HTTP/2 server here: `answer(headers, body)` gives {status, reason}. */
async function apple(answer) {
  const asked = [];
  const server = http2.createServer();
  server.on('stream', (stream, headers) => {
    let body = '';
    stream.setEncoding('utf8');
    stream.on('data', (chunk) => (body += chunk));
    stream.on('end', () => {
      asked.push({ headers, body });
      const { status = 200, reason = '' } = answer(headers, body, asked.length) || {};
      stream.respond({ ':status': status, ...(reason ? { 'content-type': 'application/json' } : {}) });
      stream.end(reason ? JSON.stringify({ reason }) : '');
    });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  return { asked, origin: () => `http://127.0.0.1:${port}`, close: () => new Promise((resolve) => server.close(resolve)) };
}

function keyed() {
  const dir = scratch();
  const key = throwaway();
  fs.writeFileSync(path.join(dir, 'AuthKey_TESTKEY001.p8'), key.pem);
  return { dir, key, done: () => fs.rmSync(dir, { recursive: true, force: true }) };
}

test('sent over HTTP/2, signed once and kept, and a token Apple says is gone comes back as gone', async () => {
  const { dir, key, done } = keyed();
  const answers = [{ status: 200 }, { status: 200 }, { status: 410, reason: 'Unregistered' }, { status: 400, reason: 'BadDeviceToken' }, { status: 400, reason: 'PayloadTooLarge' }, { status: 200 }];
  const service = await apple((headers, body, n) => answers[n - 1]);
  let time = 1_800_000_000_000;
  const logged = [];
  const apns = createApns({ dir, origin: service.origin, now: () => time, log: (line) => logged.push(line) });
  try {
    assert.equal(apns.ready, true);
    assert.equal(await apns.send(PHONE, { title: 'Reminder', body: 'Call the dentist.', tag: 'reminder', priority: 4 }), 'sent');
    const first = service.asked[0];
    assert.equal(first.headers[':path'], `/3/device/${TOKEN}`);
    assert.equal(first.headers['apns-topic'], TOPIC);
    assert.equal(first.headers['apns-priority'], '10');
    assert.deepEqual(JSON.parse(first.body).aps.alert, { title: 'Reminder', body: 'Call the dentist.' });
    const jwt = first.headers.authorization.replace(/^bearer /, '');
    const [head, claims, signature] = jwt.split('.');
    assert.equal(JSON.parse(Buffer.from(head, 'base64url')).kid, 'TESTKEY001');
    assert.ok(crypto.verify('sha256', Buffer.from(`${head}.${claims}`), { key: key.publicKey, dsaEncoding: 'ieee-p1363' }, Buffer.from(signature, 'base64url')));
    time += 10 * 60 * 1000;
    assert.equal(await apns.send(PHONE, { body: 'Again.' }), 'sent');
    assert.equal(service.asked[1].headers.authorization, first.headers.authorization, 'the same signed token, well within the hour');
    assert.equal(await apns.send(PHONE, { body: 'x' }), 'gone');
    assert.equal(await apns.send(PHONE, { body: 'x' }), 'gone');
    assert.equal(await apns.send(PHONE, { body: 'x' }), 'refused 400 PayloadTooLarge');
    assert.ok(logged.some((line) => /refused a notification: 400 PayloadTooLarge/.test(line)));
    assert.ok(logged.every((line) => !line.includes(TOKEN)), 'no token in the log');
    time += TOKEN_MS;
    assert.equal(await apns.send(PHONE, { body: 'Later.' }), 'sent');
    assert.notEqual(service.asked[5].headers.authorization, first.headers.authorization, 'signed again after 50 minutes');
  } finally {
    apns.close();
    await service.close();
    done();
  }
});

test('a signed token Apple calls expired is made again and the push tried once more', async () => {
  const { dir, done } = keyed();
  let time = 1_800_000_000_000;
  const service = await apple((headers, body, n) => (n === 1 ? { status: 403, reason: 'ExpiredProviderToken' } : { status: 200 }));
  const apns = createApns({ dir, origin: service.origin, now: () => (time += 1000) });
  try {
    assert.equal(await apns.send(PHONE, { body: 'Hi' }), 'sent');
    assert.equal(service.asked.length, 2);
    assert.notEqual(service.asked[0].headers.authorization, service.asked[1].headers.authorization);
  } finally {
    apns.close();
    await service.close();
    done();
  }
});

test('no key: quietly off, said once in the log, and found when it’s put there', async () => {
  const dir = scratch();
  let time = 0;
  const logged = [];
  const apns = createApns({ dir, now: () => time, log: (line) => logged.push(line), connect: () => assert.fail('nothing is sent without a key') });
  assert.equal(apns.ready, false);
  assert.equal(await apns.send(PHONE, { body: 'Hi' }), 'unready');
  time += 120_000;
  assert.equal(apns.ready, false);
  assert.deepEqual(logged, ['push: no APNs key, iPhone app notifications off']);
  fs.writeFileSync(path.join(dir, 'AuthKey_LATEKEY001.p8'), throwaway().pem);
  assert.equal(apns.ready, false, 'not looked for again within the minute');
  time += 61_000;
  assert.equal(apns.ready, true);
  assert.match(logged.at(-1), /APNs key LATEKEY001 found/);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('a service that can’t be reached is "unreached", to be tried again', async () => {
  const { dir, done } = keyed();
  const apns = createApns({ dir, origin: () => 'http://127.0.0.1:1' });
  try {
    assert.equal(await apns.send(PHONE, { body: 'Hi' }), 'unreached');
  } finally {
    apns.close();
    done();
  }
});

/** push.js with Apple's service faked: what it was asked to send, and what it says back. */
function pusher(outcome = () => 'sent', { ready = true } = {}) {
  let kept = {};
  const sent = [];
  const apns = { ready, send: async (device, message) => (sent.push({ device, message }), outcome(device)) };
  const make = () => createPush({ storage: { get: async () => ({ push: kept.push }), set: async (items) => Object.assign(kept, structuredClone(items)) }, apns, fetchImpl: async () => new Response(null, { status: 201 }), now: () => 1_800_000_000_000 });
  return { push: make(), make, sent, kept: () => kept };
}

test('his iPhone app’s token is kept beside the browsers’ subscriptions, sent to, and outlasts a restart', async () => {
  const { push, make, sent, kept } = pusher();
  await push.start();
  assert.equal(push.appleReady, true);
  assert.equal(await push.subscribeApple('phone', { token: 'nope', env: 'development' }), false);
  assert.equal(push.has('phone'), false);
  assert.equal(await push.subscribeApple('phone', { token: TOKEN, env: 'development', bundle: TOPIC }), true);
  assert.equal(push.has('phone'), true);
  assert.equal(push.hasApple('phone'), true);
  assert.deepEqual(kept().push.subs.phone.apns, { token: TOKEN, env: 'development', bundle: TOPIC, at: 1_800_000_000_000 });
  assert.deepEqual(await push.send({ title: 'Timer', text: 'Tea’s ready.', tag: 'reply', priority: 4 }), { went: true, again: false, withheld: false });
  assert.deepEqual(sent[0].message, { title: 'Timer', body: 'Tea’s ready.', tag: 'reply', priority: 4 });
  assert.equal(sent[0].device.token, TOKEN);
  const again = make();
  await again.start();
  assert.equal(again.hasApple('phone'), true);
  assert.equal(push.state().apple, 1);
  assert.equal(await push.unsubscribeApple('phone'), true);
  assert.equal(push.has('phone'), false);
});

test('a token Apple says is gone is let go; no key on the server is tried again later, as an unreached one is', async () => {
  const gone = pusher(() => 'gone');
  await gone.push.start();
  await gone.push.subscribeApple('phone', PHONE);
  assert.deepEqual(await gone.push.send({ text: 'Hello' }), { went: false, again: false, withheld: false });
  assert.equal(gone.push.has('phone'), false);
  const off = pusher(() => 'unready', { ready: false });
  await off.push.start();
  assert.equal(off.push.appleReady, false);
  await off.push.subscribeApple('phone', PHONE);
  assert.deepEqual(await off.push.send({ text: 'Hello' }), { went: false, again: true, withheld: false });
  assert.match(off.push.state().last.problem, /no Apple key/);
});

test('apns-key: Apple’s file checked, where it goes here, and the server’s commands printed, not run', () => {
  assert.deepEqual(checkKey('/d/AuthKey_ABC123DEFG.p8', throwaway().pem), { keyId: 'ABC123DEFG' });
  assert.match(checkKey('/d/mykey.p8', throwaway().pem).problem, /Keep the name Apple gave it/);
  assert.match(checkKey('/d/AuthKey_ABC123DEFG.p8', 'nope').problem, /isn’t a private key/);
  assert.equal(localDir({ platform: 'darwin', home: '/Users/me' }), '/Users/me/Library/Application Support/Jester/apns');
  assert.equal(localDir({ platform: 'linux', home: '/home/me', env: {} }), '/home/me/.config/Jester/apns');
  const commands = serverCommands("/Users/me/Down loads/AuthKey_ABC123DEFG.p8", { host: 'my-server' });
  assert.deepEqual(commands, [
    "ssh my-server 'mkdir -p ~/.config/Jester/apns && chmod 700 ~/.config/Jester/apns'",
    "scp '/Users/me/Down loads/AuthKey_ABC123DEFG.p8' my-server:.config/Jester/apns/AuthKey_ABC123DEFG.p8",
    "ssh my-server 'chmod 600 ~/.config/Jester/apns/AuthKey_ABC123DEFG.p8'"
  ]);
});

test('his website’s pages are drawn edge to edge on a phone (viewport-fit=cover), once', () => {
  const page = withShim('<html><head><meta name="viewport" content="width=device-width, initial-scale=1" /></head><body></body></html>');
  assert.match(page, /content="width=device-width, initial-scale=1, viewport-fit=cover"/);
  assert.equal(withShim(page).match(/viewport-fit/g).length, 1);
});

test('in his iPhone app, notifications are offered unless the server has no Apple key or iOS was told no', () => {
  const agent = 'Mozilla/5.0 (iPhone; CPU iPhone OS 27_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 JesterPhone/0.1.0';
  const phone = { push: { state() {}, enable() {} } };
  assert.equal(pushProblem({ agent, phone, has: false, apns: null }), '');
  assert.equal(pushProblem({ agent, phone, has: false, apns: { ready: true, on: false } }), '');
  assert.equal(pushProblem({ agent, phone, has: false, apns: { ready: false, on: false } }), 'Notifications on this iPhone need Jester’s server to have its Apple key.');
  assert.match(pushProblem({ agent, phone, has: false, apns: { ready: true }, phoneStatus: 'denied' }), /turned off for Jester in the iPhone’s Settings/);
  // The app from before it took them (no jesterPhone.push) still says so.
  assert.match(pushProblem({ agent, phone: undefined, has: false }), /doesn’t take notifications yet/);
});

/** Settings › Devices in his iPhone app, with the server and the app faked (no DOM: nothing's drawn, only asked). */
async function appSettings({ server = {}, phone = {} } = {}) {
  const { createDevicesPage } = await import('../desktop/src/home/devices-page.js');
  const asked = [];
  const phoneAsked = [];
  const saved = { document: globalThis.document, chrome: globalThis.chrome, matchMedia: globalThis.matchMedia, jesterPhone: globalThis.jesterPhone };
  globalThis.document = { getElementById: () => null, activeElement: null };
  globalThis.matchMedia = () => ({ matches: false });
  globalThis.chrome = {
    runtime: {
      sendMessage: async (message) => {
        asked.push(message);
        const answer = server[`${message.type}:${message.op}`];
        return typeof answer === 'function' ? answer(message) : answer ?? null;
      }
    }
  };
  globalThis.jesterPhone = {
    push: {
      state: async () => (phoneAsked.push('state'), phone.state || { status: 'notDetermined', env: 'development', bundle: TOPIC }),
      enable: async () => (phoneAsked.push('enable'), phone.enable || { status: 'denied', env: 'development', bundle: TOPIC })
    }
  };
  // What the page goes on doing after (the token sent again as it opens) is let finish before the globals go back.
  const restore = async () => (await new Promise((resolve) => setTimeout(resolve, 10)), Object.assign(globalThis, saved));
  return { page: createDevicesPage(), asked, phoneAsked, restore };
}

test('Settings › Devices in the app: turning them on asks iOS and hands Apple’s token to the server', async () => {
  let on = false;
  const { page, asked, phoneAsked, restore } = await appSettings({
    server: {
      'jester/push:state': () => ({ ok: true, on, apns: { ready: true, on } }),
      'jester/push:apns-subscribe': () => ((on = true), { ok: true, on, apns: { ready: true, on } }),
      'jester/push:apns-unsubscribe': () => ((on = false), { ok: true, on, apns: { ready: true, on } })
    },
    phone: { enable: { status: 'authorized', token: TOKEN, env: 'development', bundle: TOPIC } }
  });
  try {
    await page.setPush(true);
    assert.equal(page.note, '');
    assert.ok(phoneAsked.includes('enable'));
    const subscribed = asked.find((message) => message.op === 'apns-subscribe');
    assert.deepEqual(subscribed, { type: 'jester/push', op: 'apns-subscribe', token: TOKEN, env: 'development', bundle: TOPIC });
    assert.equal(asked.some((message) => message.op === 'subscribe'), false, 'no Web Push in the app');
    await page.setPush(false);
    assert.ok(asked.some((message) => message.op === 'apns-unsubscribe'));
    assert.equal(on, false);
  } finally {
    await restore();
  }
});

test('in the app: iOS told no is said; no Apple key on the server is said; neither asks for a token', async () => {
  const denied = await appSettings({ server: { 'jester/push:state': { ok: true, on: false, apns: { ready: true, on: false } } } });
  try {
    await denied.page.setPush(true);
    assert.match(denied.page.note, /weren’t allowed/);
    assert.equal(denied.asked.some((message) => message.op === 'apns-subscribe'), false);
  } finally {
    await denied.restore();
  }
  const keyless = await appSettings({ server: { 'jester/push:state': { ok: true, on: false, apns: { ready: false, on: false } } } });
  try {
    await keyless.page.load();
    assert.equal(keyless.page.problem(), 'Notifications on this iPhone need Jester’s server to have its Apple key.');
  } finally {
    await keyless.restore();
  }
});

test('in the app, as it opens: the token’s sent again if they were on, once; never if they were turned off', async () => {
  const on = await appSettings({
    server: { 'jester/push:state': { ok: true, on: true, apns: { ready: true, on: true } }, 'jester/push:apns-subscribe': { ok: true, on: true, apns: { ready: true, on: true } } },
    phone: { state: { status: 'authorized', token: TOKEN, env: 'development', bundle: TOPIC } }
  });
  try {
    await on.page.load();
    await on.page.load();
    await new Promise((resolve) => setTimeout(resolve, 5));
    assert.equal(on.asked.filter((message) => message.op === 'apns-subscribe').length, 1);
  } finally {
    await on.restore();
  }
  const off = await appSettings({
    server: { 'jester/push:state': { ok: true, on: false, apns: { ready: true, on: false } } },
    phone: { state: { status: 'authorized', token: TOKEN, env: 'development', bundle: TOPIC } }
  });
  try {
    await off.page.load();
    await new Promise((resolve) => setTimeout(resolve, 5));
    assert.equal(off.asked.some((message) => message.op === 'apns-subscribe'), false);
  } finally {
    await off.restore();
  }
});

test('an email’s notification carries its buttons: the category the app gave them, and the offer they answer', () => {
  const made = JSON.parse(apnsBody({ title: 'Email from Sam', body: 'Sam emailed.', tag: 'm1', category: 'JESTER_MAIL', offer: 'r1' }));
  assert.equal(made.aps.category, 'JESTER_MAIL');
  assert.equal(made.offer, 'r1');
  const plain = JSON.parse(apnsBody({ body: 'x', category: 'not a category!', offer: 'r1' }));
  assert.equal(plain.aps.category, undefined);
  assert.equal(plain.offer, undefined, 'no buttons, nothing for them to answer');
  const sent = apnsRequest({ token: 'a'.repeat(64), env: 'development' }, { title: 'Email', body: 'x', category: 'JESTER_SENDING', offer: 'r1' }, { jwt: 'j', at: 0 });
  assert.equal(JSON.parse(sent.body).aps.category, 'JESTER_SENDING');
});

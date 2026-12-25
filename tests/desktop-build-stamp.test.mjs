import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import WebSocket from '../desktop/node_modules/ws/index.js';
import { buildFrame, checkoutVersions, cleanBuild, compareVersions, extensionChangedAt, isNewer, linkGap, LINKS, phoneAppBuild, readStamp, stampWords, versionLines } from '../desktop/src/main/build-stamp.js';
import { createChromeLink } from '../desktop/src/main/chrome-link.js';
import { createCloudLink, parseCloudLink } from '../desktop/src/main/cloud-link.js';
import { createRemoteHands } from '../desktop/src/main/remote-hands.js';
import { createWebGateway } from '../desktop/src/main/web-gateway.js';
import { createDesktopLink } from '../jester-extension/src/background/desktop-link.js';

const GIT_ENV = { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' };
const git = (cwd, ...args) => execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', '-c', 'commit.gpgsign=false', ...args], { cwd, env: GIT_ENV, encoding: 'utf8' }).trim();
const pause = (ms = 0) => new Promise((resolve) => setTimeout(resolve, ms));
const until = async (check, ms = 3000) => {
  const end = Date.now() + ms;
  while (!check()) {
    if (Date.now() > end) throw new Error('timed out');
    await pause(10);
  }
};
const temp = (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jester-stamp-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
};

test('a checkout’s stamp is its commit and that commit’s time; a packaged build’s is the file baked into it', (t) => {
  const root = temp(t);
  const desktop = path.join(root, 'desktop');
  fs.mkdirSync(path.join(desktop, 'src'), { recursive: true });
  fs.writeFileSync(path.join(desktop, 'package.json'), '{"version":"0.1.0"}');
  git(root, 'init', '-q', '-b', 'main');
  git(root, 'add', '-A');
  execFileSync('git', ['-c', 'user.name=T', '-c', 'user.email=t@e', '-c', 'commit.gpgsign=false', 'commit', '-q', '-m', 'one'], { cwd: root, env: { ...GIT_ENV, GIT_COMMITTER_DATE: '2026-12-14T12:00:00Z', GIT_AUTHOR_DATE: '2026-12-14T12:00:00Z' } });
  const head = git(root, 'rev-parse', 'HEAD');
  const file = path.join(desktop, 'src', 'build-stamp.json');
  const fromGit = readStamp({ root, desktopDir: desktop, file });
  assert.deepEqual(fromGit, { commit: head, short: head.slice(0, 7), time: Date.parse('2026-12-14T12:00:00Z'), version: '0.1.0', source: 'git', packaged: false });
  assert.equal(stampWords(fromGit), `${head.slice(0, 7)} (Dec 14)`);
  // Packaged: never git, even where there is one; the file baked in, or nothing but the version.
  assert.deepEqual(readStamp({ root, desktopDir: desktop, file, packaged: true }), { commit: '', short: '', time: 0, version: '0.1.0', source: 'none', packaged: true });
  fs.writeFileSync(file, JSON.stringify({ commit: 'abcdef1234567', time: 5, version: '0.2.0' }));
  assert.deepEqual(readStamp({ root, desktopDir: desktop, file, packaged: true }), { commit: 'abcdef1234567', short: 'abcdef1', time: 5, version: '0.2.0', source: 'file', packaged: true });
  assert.deepEqual(buildFrame({ commit: 'abcdef1234567', time: 5, version: '0.2.0', packaged: true }, 'cloud'), { commit: 'abcdef1234567', time: 5, version: '0.2.0', link: LINKS.cloud, packaged: true });
});

test('what another piece says of itself is checked; newer is by commit time; versions compare as numbers', () => {
  assert.equal(cleanBuild(null), null);
  assert.equal(cleanBuild([1]), null);
  assert.deepEqual(cleanBuild({ commit: 'not a commit', time: -1, version: '0.4.3<script>', link: 1.5, extra: 'x' }), { commit: '', time: 0, version: '0.4.3script', link: 0 });
  assert.deepEqual(cleanBuild({ commit: 'c0421db', time: 9, version: '0.4.3', link: 1, unpacked: true, loadedAt: 7 }), { commit: 'c0421db', time: 9, version: '0.4.3', link: 1, unpacked: true, loadedAt: 7 });
  assert.deepEqual(phoneAppBuild('Mozilla/5.0 (iPhone) Mobile/15E148 JesterPhone/0.1.0'), { commit: '', time: 0, version: '0.1.0', link: 0, app: 'iphone' });
  assert.equal(phoneAppBuild('Mozilla/5.0 Safari'), null);
  assert.equal(isNewer({ commit: 'bbbbbbb', time: 2 }, { commit: 'aaaaaaa', time: 1 }), true);
  assert.equal(isNewer({ commit: 'aaaaaaa', time: 2 }, { commit: 'aaaaaaa', time: 1 }), false, 'the same commit');
  assert.equal(isNewer({ commit: '', time: 9 }, { commit: 'aaaaaaa', time: 1 }), false, 'no commit to go by');
  assert.equal(compareVersions('0.4.10', '0.4.9'), 1);
  assert.equal(compareVersions('0.4.3', '0.4.3'), 0);
  assert.equal(compareVersions('0.2.9', '0.4.3'), -1);
  const lines = versionLines({ self: { commit: 'c0421db0', time: 0 }, server: { commit: '8c144bb0', time: 0 }, macs: [{ name: 'Krish’s MacBook Pro', build: null }], extension: { version: '0.4.2', unpacked: true }, phones: [{ name: 'iPhone', build: { version: '0.1.0' } }] });
  assert.deepEqual(lines, ['This Jester: c0421db', 'His server: 8c144bb', 'Krish’s MacBook Pro: from before versions were said', 'Chrome’s extension: version 0.4.2, loaded from a folder', 'iPhone: version 0.1.0']);
});

test('the checkout’s own copies of the extension and the iPhone app, and when the extension’s files last changed', (t) => {
  const root = temp(t);
  fs.mkdirSync(path.join(root, 'jester-extension', 'src'), { recursive: true });
  fs.mkdirSync(path.join(root, 'jester-extension', 'tests'), { recursive: true });
  fs.mkdirSync(path.join(root, 'desktop', 'native', 'jester-phone', 'JesterPhone.xcodeproj'), { recursive: true });
  fs.writeFileSync(path.join(root, 'jester-extension', 'manifest.json'), '{"version":"0.4.3"}');
  fs.writeFileSync(path.join(root, 'desktop', 'native', 'jester-phone', 'JesterPhone.xcodeproj', 'project.pbxproj'), 'MARKETING_VERSION = 0.1.2;\n');
  assert.deepEqual(checkoutVersions(root), { extension: '0.4.3', iphone: '0.1.2' });
  const code = path.join(root, 'jester-extension', 'src', 'a.js');
  const testFile = path.join(root, 'jester-extension', 'tests', 'a.test.mjs');
  fs.writeFileSync(code, '1');
  fs.writeFileSync(testFile, '1');
  fs.utimesSync(path.join(root, 'jester-extension', 'manifest.json'), new Date(1000), new Date(1000));
  fs.utimesSync(code, new Date(5000), new Date(5000));
  fs.utimesSync(testFile, new Date(9_000_000), new Date(9_000_000));
  assert.equal(extensionChangedAt(root), 5000, 'its tests aren’t its files');
});

test('the Mac says which Jester it is as it links, and the server says which it is back', async (t) => {
  const key = 'build-stamp-test-key-0123';
  const hands = createRemoteHands();
  const server = { commit: 'c0421db5240ba5a5', time: 2000, version: '0.1.0', link: LINKS.web };
  const gateway = createWebGateway({
    key,
    port: 0,
    build: server,
    onMessage: async () => null,
    onStorage: async () => null,
    onConnect: (client) => client.role === 'mac' && hands.join(client),
    onClose: (client) => hands.leave(client),
    onOther: (client, frame) => hands.frame(client, frame)
  });
  const port = await gateway.ready;
  const welcomed = [];
  const mac = { commit: '8785506aaaaaaaaa', time: 1000, version: '0.1.0', link: LINKS.cloud };
  const link = createCloudLink({
    link: parseCloudLink(`http://127.0.0.1:${port}/?key=${key}`),
    build: mac,
    onWelcome: (build) => welcomed.push(build),
    onVoice: () => undefined,
    onPlay: () => undefined,
    onHands: async () => null,
    handsState: () => ({ running: false, asking: false, abilities: {} }),
    idleSeconds: () => 0
  });
  t.after(() => {
    link.close();
    gateway.close();
  });
  await until(() => hands.connected && welcomed.length);
  assert.deepEqual(welcomed, [server]);
  assert.deepEqual(link.serverBuild, server);
  assert.deepEqual(hands.list()[0].build, mac);

  // His iPhone app says nothing of a commit: its version is in what its web view calls itself.
  const phone = new WebSocket(`ws://127.0.0.1:${port}/socket`, { headers: { Authorization: `Bearer ${key}`, 'User-Agent': 'Mozilla/5.0 (iPhone) Mobile/15E148 JesterPhone/0.1.0' } });
  t.after(() => phone.close());
  const frames = [];
  phone.on('message', (data) => frames.push(JSON.parse(String(data))));
  await new Promise((resolve) => phone.on('open', resolve));
  phone.send(JSON.stringify({ t: 'hello', role: 'page', device: { id: 'phone-1', app: true } }));
  await until(() => frames.length);
  assert.deepEqual([frames[0].t, frames[0].build], ['welcome', server]);
  assert.match(frames[0].boot, /^[a-z0-9]+$/, 'and which start of him it is');
  const client = gateway.clients.find((one) => one.device.id === 'phone-1');
  assert.deepEqual(client.build, { commit: '', time: 0, version: '0.1.0', link: 0, app: 'iphone' });
});

test('a server that says nothing of itself sends no welcome, and a Mac takes it as one from before', async (t) => {
  const key = 'build-stamp-test-key-4567';
  const gateway = createWebGateway({ key, port: 0, onMessage: async () => null, onStorage: async () => null });
  const port = await gateway.ready;
  const ws = new WebSocket(`ws://127.0.0.1:${port}/socket`, { headers: { Authorization: `Bearer ${key}` } });
  t.after(() => {
    ws.close();
    gateway.close();
  });
  const frames = [];
  ws.on('message', (data) => frames.push(JSON.parse(String(data))));
  await new Promise((resolve) => ws.on('open', resolve));
  ws.send(JSON.stringify({ t: 'hello', role: 'mac', build: { commit: 'zzz', time: 'soon' } }));
  await until(() => gateway.clients[0]?.role === 'mac');
  await pause(50);
  assert.deepEqual(frames, []);
  assert.deepEqual(gateway.clients[0].build, { commit: '', time: 0, version: '', link: 0 });
});

test('the app and Chrome’s extension say which each is; only a copy loaded from a folder is asked to reload, and only it does', async () => {
  const sent = [];
  const app = { commit: 'c0421db5240ba5a5', time: 2000, version: '0.1.0', link: LINKS.chrome };
  const link = createChromeLink({ send: (message) => (sent.push(message), true), version: '0.1.0', build: app });
  link.connected('o', { browser: 1 });
  link.message({ type: 'hello', version: '0.4.2', settings: {}, build: { version: '0.4.2', unpacked: true, loadedAt: 1234, link: 1 } });
  assert.deepEqual(sent[0], { type: 'welcome', version: '0.1.0', scraping: false, codes: false, build: app });
  assert.deepEqual(link.extension, { version: '0.4.2', unpacked: true, loadedAt: 1234, link: 1 });
  assert.equal(link.reload(), true);
  assert.deepEqual(sent.at(-1), { type: 'reload' });
  // Not mid-task: it waits for one to be over.
  void link.task('open my canvas');
  assert.equal(link.reload(), false);
  link.disconnected();
  // The Web Store's copy, or one from before (no build): never asked.
  link.connected('o', { browser: 1 });
  link.message({ type: 'hello', version: '0.4.2', settings: {} });
  assert.deepEqual(link.extension, { version: '0.4.2', unpacked: false, loadedAt: 0, link: 0 });
  const before = sent.length;
  assert.equal(link.reload(), false);
  assert.equal(sent.length, before);

  // The extension's half.
  for (const store of [false, true]) {
    const ports = [];
    const reloads = [];
    const session = {};
    const manifest = store ? { version: '0.4.2', update_url: 'https://clients2.google.com/service/update2/crx' } : { version: '0.4.3' };
    const api = {
      runtime: {
        lastError: null,
        reload: () => reloads.push(1),
        getManifest: () => manifest,
        getURL: (file) => `chrome-extension://jester/${file}`,
        getContexts: async () => [],
        connectNative: (host) => {
          const port = { host, posted: [], message: [], postMessage: (message) => port.posted.push(message), onMessage: { addListener: (fn) => port.message.push(fn) }, onDisconnect: { addListener: () => undefined } };
          port.receive = (message) => port.message.forEach((fn) => fn(message));
          ports.push(port);
          return port;
        }
      },
      permissions: { contains: async () => true, onAdded: { addListener: () => undefined }, onRemoved: { addListener: () => undefined } },
      alarms: { create: () => undefined, clear: () => undefined, onAlarm: { addListener: () => undefined } },
      storage: { local: { get: async () => ({}), set: async () => undefined }, session: { get: async (k) => (k in session ? { [k]: session[k] } : {}), set: async (items) => Object.assign(session, items) } },
      tabs: { create: async () => undefined }
    };
    const ext = createDesktopLink({ api: () => api, version: manifest.version, settings: async () => ({}), task: async () => ({ ok: true }), cancel: () => undefined, request: async () => null });
    ext.start();
    await pause(10);
    const hello = ports[0].posted[0];
    assert.equal(hello.type, 'hello');
    assert.equal(hello.build.version, manifest.version);
    assert.equal(hello.build.unpacked, !store);
    assert.equal(hello.build.link, 1);
    assert.ok(hello.build.loadedAt > 0);
    assert.equal(session.jesterLoadedAt, hello.build.loadedAt, 'kept for the session: the same after the worker starts again');
    ports[0].receive({ type: 'welcome', version: '0.1.0', build: app });
    await pause(0);
    assert.deepEqual(ext.appBuild, app);
    ports[0].receive({ type: 'reload' });
    await pause(10);
    assert.equal(reloads.length, store ? 0 : 1, store ? 'the Web Store’s copy updates itself' : 'a folder’s copy reloads');
  }
});

test('a link on another number than this one’s is noticed, and which side is older', () => {
  assert.equal(linkGap({ link: LINKS.cloud }, 'cloud'), '');
  assert.equal(linkGap({ link: LINKS.cloud + 1 }, 'cloud'), 'newer');
  assert.equal(linkGap({ link: 0 }, 'cloud'), '', 'one from before says nothing');
  assert.equal(linkGap(null, 'web'), '');
  assert.equal(linkGap({ link: LINKS.web + 5 }, 'nope'), '', 'no such link here');
});

test('a Mac linked to his server knows when the server last used his voice there (a voice conversation touches no key)', async (t) => {
  const key = 'build-stamp-test-key-8910';
  const gateway = createWebGateway({ key, port: 0, onMessage: async () => null, onStorage: async () => null });
  const port = await gateway.ready;
  let clock = 5000;
  const link = createCloudLink({
    link: parseCloudLink(`http://127.0.0.1:${port}/?key=${key}`),
    onVoice: () => undefined,
    onPlay: () => undefined,
    onHands: async () => null,
    handsState: () => ({ running: false, asking: false, abilities: {} }),
    idleSeconds: () => 0,
    now: () => clock
  });
  t.after(() => {
    link.close();
    gateway.close();
  });
  await until(() => gateway.clients[0]?.role === 'mac');
  assert.equal(link.voiceAt, 0);
  gateway.openVoice();
  await pause(50);
  assert.equal(link.voiceAt, 0, 'the mic opened for his name is no conversation');
  clock = 9000;
  await gateway.play(1, new Uint8Array([1, 2, 3]), 'audio/wav');
  await until(() => link.voiceAt === 9000);
});

test('a Mac says what its Jester did about updating itself, for the server to tell', () => {
  const told = [];
  const hands = createRemoteHands({ onUpdate: (text, computer) => told.push([text, computer.name]) });
  const client = { role: 'mac', device: { id: 'mac-1', name: 'Krish’s MacBook' }, send: () => undefined };
  hands.join(client);
  hands.frame(client, { t: 'update', text: 'I updated myself on this Mac\n while things were quiet.' });
  hands.frame(client, { t: 'update', text: '   ' });
  hands.frame(client, { t: 'update', text: 7 });
  assert.equal(told.length, 1);
  assert.equal(told[0][0], 'I updated myself on this Mac while things were quiet.');
  assert.equal(told[0][1], 'Krish’s MacBook');
});

test('a reload isn’t asked across the extension’s work, and the extension waits out its own task', async () => {
  const sent = [];
  const link = createChromeLink({ send: (message) => (sent.push(message), true), version: '0.1.0', onScrape: () => new Promise(() => undefined) });
  link.connected('o', { browser: 1 });
  link.message({ type: 'hello', version: '0.4.2', settings: {}, build: { version: '0.4.2', unpacked: true, loadedAt: 1, link: 1 } });
  link.message({ type: 'scrape', id: 's1', request: { url: 'https://example.com' } });
  await pause(0);
  assert.equal(link.reload(), false, 'a page being read for it');

  let busy = true;
  const reloads = [];
  const ports = [];
  const api = {
    runtime: {
      lastError: null,
      reload: () => reloads.push(1),
      getManifest: () => ({ version: '0.4.3' }),
      getURL: (file) => `chrome-extension://jester/${file}`,
      getContexts: async () => [],
      connectNative: (host) => {
        const port = { host, posted: [], message: [], postMessage: (message) => port.posted.push(message), onMessage: { addListener: (fn) => port.message.push(fn) }, onDisconnect: { addListener: () => undefined } };
        port.receive = (message) => port.message.forEach((fn) => fn(message));
        ports.push(port);
        return port;
      }
    },
    permissions: { contains: async () => true, onAdded: { addListener: () => undefined }, onRemoved: { addListener: () => undefined } },
    alarms: { create: () => undefined, clear: () => undefined, onAlarm: { addListener: () => undefined } },
    storage: { local: { get: async () => ({}), set: async () => undefined }, session: { get: async () => ({}), set: async () => undefined } },
    tabs: { create: async () => undefined }
  };
  const ext = createDesktopLink({ api: () => api, version: '0.4.3', settings: async () => ({}), task: async () => ({ ok: true }), cancel: () => undefined, request: async () => null, busy: () => busy });
  ext.start();
  await pause(10);
  ports[0].receive({ type: 'welcome', version: '0.1.0' });
  await pause(0);
  ports[0].receive({ type: 'reload' });
  await pause(10);
  assert.deepEqual(reloads, [], 'its own task (typed into its popup) goes on');
  assert.deepEqual(ports[0].posted.at(-1), { type: 'reload-later', why: 'a task' });
  busy = false;
  ports[0].receive({ type: 'reload' });
  await pause(10);
  assert.deepEqual(reloads, [1]);
});

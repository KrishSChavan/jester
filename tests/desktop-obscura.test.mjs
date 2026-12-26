/**
 * His own browser with no window (obscura.js), with a made-up program in its place: what it's given, what it's
 * never given, that it's stopped with everything it began, and how it's fetched. Nothing here uses the network.
 */
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { EventEmitter, getEventListeners } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { OBSCURA_FILES, OBSCURA_VERSION, createObscura, webAddress } from '../desktop/src/main/obscura.js';

const dirs = [];
after(() => { for (const dir of dirs) fs.rmSync(dir, { recursive: true, force: true }); });
function scratch() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jester-obscura-'));
  dirs.push(dir);
  return dir;
}
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function until(sure, most = 3000) {
  for (const end = Date.now() + most; Date.now() < end; await wait(10)) if (sure()) return true;
  return false;
}
const alive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};
const none = async () => assert.fail('nothing should be fetched');
const unix = { skip: process.platform === 'win32' };

/** A program that does what the page's address says, as Obscura is called: `fetch <address> --timeout 9 …`. */
const PROGRAM = `#!/bin/sh
case "$2" in
  */env) env ;;
  */args) printf '%s\\n' "$@" ;;
  */hang) sleep 60 & echo $! > "$HOME/began"; echo $$ > "$HOME/pid"; wait ;;
  */left) sleep 60 & echo $! > "$HOME/began"; echo $$ > "$HOME/pid"; exit 0 ;;
  */long) head -c 300000 /dev/zero | tr '\\0' 'x' ;;
  */page) cat "$HOME/page.json" ;;
  */fail) echo half; exit 3 ;;
  */nothing) exit 0 ;;
esac
`;
function real() {
  const dir = scratch();
  const program = path.join(dir, 'obscura-made-up');
  fs.writeFileSync(program, PROGRAM, { mode: 0o755 });
  fs.mkdirSync(path.join(dir, 'home'));
  const own = createObscura({ dir, program, fetchImpl: none });
  const pid = (name) => Number(fs.readFileSync(path.join(dir, 'home', name), 'utf8'));
  return { dir, own, home: path.join(dir, 'home'), pid, page: (value) => fs.writeFileSync(path.join(dir, 'home', 'page.json'), typeof value === 'string' ? value : JSON.stringify(value)) };
}

/** Programs that only end when told, to see how many are run at once. */
function made(more = {}) {
  const children = [];
  const spawn = (binary, args, options) => {
    const child = Object.assign(new EventEmitter(), { stdout: new EventEmitter(), pid: undefined, args, options, killed: false, kill() { child.killed = true; } });
    child.end = (said = 'words', code = 0) => {
      if (said) child.stdout.emit('data', Buffer.from(said));
      child.emit('close', code);
    };
    children.push(child);
    return child;
  };
  const dir = scratch();
  return { children, dir, own: createObscura({ dir, program: process.execPath, spawn, fetchImpl: none, ...more }) };
}

// --- What it's given ---

test('only http and https addresses, with no name or password, are ever given to it', async () => {
  for (const url of ['file:///etc/hosts', 'FILE:///etc/hosts', ' file:///etc/hosts', 'ftp://a.example/x', 'data:text/html,x', 'javascript:alert(1)', 'about:blank', 'view-source:https://a.example', 'https://me:pw@a.example/', 'https://me@a.example/', '--eval', '/etc/hosts', '', null, undefined, {}]) assert.equal(webAddress(url), '', String(url));
  assert.equal(webAddress('https://a.example/x?q=1'), 'https://a.example/x?q=1');
  const { own, children } = made();
  for (const url of ['file:///etc/hosts', '--dump', 'javascript:alert(1)']) {
    assert.equal((await own.raw(url)).code, 'invalid_url');
    assert.equal((await own.read(url)).code, 'invalid_url');
  }
  assert.equal(children.length, 0, 'the program is never started for one');
});

test('it’s asked for the page as sent, or read once its scripts have run, with its own time limit', unix, async () => {
  const { own } = real();
  const raw = await own.raw('https://a.example/args', { timeoutMs: 8200 });
  assert.deepEqual(raw, { ok: true, body: 'fetch\nhttps://a.example/args\n--timeout\n9\n--dump\noriginal\n' });
  const { own: other, children } = made();
  const reading = other.read('https://a.example/x', { timeoutMs: 1000 });
  await until(() => children.length);
  assert.deepEqual(children[0].args.slice(0, 9), ['fetch', 'https://a.example/x', '--timeout', '1', '--wait-until', 'domcontentloaded', '--wait', '1', '--eval']);
  assert.equal(children[0].options.shell, false);
  children[0].end('not json');
  assert.equal((await reading).code, 'unreadable');
});

test('a page with hardly a word on it yet is waited for in full, and one asking for a person isn’t asked again', async () => {
  const { own, children } = made();
  const page = (text, title = 'A page') => JSON.stringify({ title, url: 'https://a.example/x', text, links: [] });
  const reading = own.read('https://a.example/x', { settle: 0 });
  await until(() => children.length);
  assert.ok(children[0].args.join(' ').includes('--wait 0'));
  children[0].end(page('Loading…'));
  await until(() => children.length === 2);
  assert.equal(children[1].args.includes('--wait-until'), false, 'everything it loads, this time');
  children[1].end(page('The scores, all of them. '.repeat(20)));
  assert.equal((await reading).ok, true);
  const walled = own.read('https://a.example/x');
  await until(() => children.length === 3);
  children[2].end(page('Checking your browser', 'Just a moment...'));
  assert.equal((await walled).code, 'needs_browser');
  assert.equal(children.length, 3);
  // Too little time left for another go: what there is of it is said.
  const late = own.read('https://a.example/x', { timeoutMs: 1000 });
  await until(() => children.length === 4);
  children[3].end(page(''));
  assert.equal((await late).code, 'needs_browser');
  assert.equal(children.length, 4);
});

test('nothing of Jester’s environment reaches it: no keys, no home folder, no switch that lets it onto this network', unix, async () => {
  const secrets = { JESTER_FAKE_SECRET: 'sk-ant-sekrit', ANTHROPIC_API_KEY: 'sekrit-too', OBSCURA_ALLOW_PRIVATE_NETWORK: '1', HTTPS_PROXY: 'http://sekrit' };
  Object.assign(process.env, secrets);
  try {
    const { own, home } = real();
    const got = await own.raw('https://a.example/env');
    assert.equal(got.ok, true);
    for (const name of Object.keys(secrets)) assert.ok(!got.body.includes(name), name);
    assert.doesNotMatch(got.body, /sekrit/);
    const seen = Object.fromEntries(got.body.trim().split('\n').map((line) => [line.slice(0, line.indexOf('=')), line.slice(line.indexOf('=') + 1)]));
    assert.equal(seen.HOME, home);
    assert.equal(seen.TMPDIR, home);
    // PWD and the like are the shell's own; the rest is only what's named in obscura.js.
    assert.deepEqual(Object.keys(seen).filter((name) => !['PWD', 'OLDPWD', 'SHLVL', '_', '__CF_USER_TEXT_ENCODING'].includes(name)).sort(), ['HOME', 'LANG', 'PATH', 'TEMP', 'TMP', 'TMPDIR', 'USERPROFILE']);
  } finally {
    for (const name of Object.keys(secrets)) delete process.env[name];
  }
});

// --- Stopped ---

test('at its time limit it’s stopped, with what it began', unix, async () => {
  const { own, pid } = real();
  const began = Date.now();
  const got = await own.raw('https://a.example/hang', { timeoutMs: 100 });
  assert.equal(got.code, 'timeout');
  assert.ok(Date.now() - began < 2500);
  assert.ok(await until(() => !alive(pid('pid')) && !alive(pid('began'))), 'both are gone');
});

test('what it began is stopped even when the program itself has gone', unix, async () => {
  const { own, pid } = real();
  assert.equal((await own.raw('https://a.example/left', { timeoutMs: 100 })).code, 'timeout');
  assert.ok(await until(() => !alive(pid('began'))));
});

test('asked to stop, it stops at once with what it began, and leaves nothing listening', unix, async () => {
  const { own, home, pid } = real();
  const stop = new AbortController();
  const going = own.raw('https://a.example/hang', { signal: stop.signal });
  assert.ok(await until(() => fs.existsSync(path.join(home, 'pid')) && pid('began') > 0));
  stop.abort();
  assert.equal((await going).code, 'aborted');
  assert.ok(await until(() => !alive(pid('pid')) && !alive(pid('began'))));
  assert.equal(getEventListeners(stop.signal, 'abort').length, 0);
  assert.equal((await own.raw('https://a.example/args', { signal: stop.signal })).code, 'aborted', 'already stopped: never begun');
});

test('closing stops all of them, those waiting for a place too', async () => {
  const { own, children } = made();
  const going = Array.from({ length: 14 }, () => own.raw('https://a.example/x'));
  await until(() => children.length === 5);
  own.close();
  const all = await Promise.race([Promise.all(going), wait(500)]);
  assert.ok(all, 'every one of them is answered');
  assert.ok(all.every((one) => one.code === 'aborted'));
  assert.equal(children.length, 5);
  assert.ok(children.every((child) => child.killed));
  assert.equal(own.ready(), false);
});

// --- What comes back ---

test('a page that’s too long is cut off; one that fails or says nothing couldn’t be opened', unix, async () => {
  const { own } = real();
  assert.equal((await own.raw('https://a.example/long', { most: 1000 })).code, 'too_large');
  assert.equal((await own.raw('https://a.example/long')).body.length, 300000);
  assert.equal((await own.raw('https://a.example/fail')).code, 'unreadable');
  assert.equal((await own.raw('https://a.example/nothing')).code, 'unreadable');
});

const LONG = 'The Burj Khalifa in Dubai is 828 metres tall, and has been the tallest building in the world since it was finished in 2010, ahead of Merdeka 118 in Kuala Lumpur.';
test('a page read comes in the page reader’s shape, its lines tidied', unix, async () => {
  const { own, page } = real();
  page({ title: 'Tallest', url: 'https://a.example/tall', text: `${LONG}  \n\n\n\n  Second\tline`, links: [{ url: 'https://a.example/b', text: 'B' }] });
  const got = await own.read('https://a.example/page');
  assert.equal(got.ok, true);
  assert.equal(got.text, `${LONG}\n\nSecond line`);
  assert.deepEqual([got.url, got.title, got.mode, got.status, got.links], ['https://a.example/tall', 'Tallest', 'obscura', 200, [{ url: 'https://a.example/b', text: 'B' }]]);
  assert.ok(Number.isFinite(Date.parse(got.fetchedAt)));
});

test('a page that asks for a person, shows nothing, or went somewhere that isn’t the web is not read', unix, async () => {
  const { own, page } = real();
  for (const [title, text, code, url = 'https://a.example/'] of [
    ['Just a moment...', LONG, 'needs_browser'],
    ['A site', `Checking your browser before you go on. ${LONG}`, 'needs_browser'],
    ['A site', 'Loading', 'needs_browser'],
    ['A site', LONG, 'unreadable', 'file:///etc/hosts'],
    ['A site', LONG, 'unreadable', 'about:blank']
  ]) {
    page({ title, text, url, links: [] });
    assert.equal((await own.read('https://a.example/page')).code, code, `${title} ${url}`);
  }
  for (const odd of ['null', '[]', '7', '{"text":{}}']) {
    page(odd);
    assert.equal((await own.read('https://a.example/page')).ok, false, odd);
  }
});

test('a page that says it isn’t there isn’t one read, however many words its menu has; one about such pages is', async () => {
  const { own, children } = made();
  const titled = async (title) => {
    const at = children.length;
    const reading = own.read('https://a.example/x');
    await until(() => children.length > at);
    children[at].end(JSON.stringify({ title, url: 'https://a.example/x', text: LONG, links: [] }));
    const got = await reading;
    assert.equal(children.length, at + 1, `asked once: ${title}`);
    return got.ok ? 'read' : got.code;
  };
  for (const title of ['Page not found · GitHub', 'Page Not Found | NFL.com', '404', '404 Not Found', 'Error 404 (Not Found)!!1', '404: This page could not be found.', 'Site - Page can’t be found', 'HTTP 404 error', 'NOT FOUND', 'This page doesn\'t exist']) assert.equal(await titled(title), 'http_error', title);
  for (const title of ['404 Media', 'How to fix a “404 Not Found” error in WordPress', 'Lost city not found until 1922', 'Peugeot 404 - Wikipedia', '']) assert.equal(await titled(title), 'read', title);
});

test('a page’s scripts can put anything in the answer: it’s held to the shape and size asked for', unix, async () => {
  const { own, page } = real();
  page({ title: 7, url: 'https://a.example/', text: LONG.repeat(1000), links: [null, 'x', { url: 'javascript:alert(1)', text: 'a' }, { url: 'https://a.example/ok', text: { a: 1 } }, { url: 'https://a.example/b', text: 'B'.repeat(900), more: 'x' }, ...Array.from({ length: 500 }, (_, i) => ({ url: `https://a.example/${i}`, text: 'n' }))] });
  const got = await own.read('https://a.example/page');
  assert.equal(got.ok, true);
  assert.ok(got.text.length <= 60_000);
  assert.ok(got.links.length <= 80);
  assert.ok(got.links.every((link) => /^https:/.test(link.url) && typeof link.text === 'string' && link.text.length <= 160 && Object.keys(link).length === 2));
});

// --- At once ---

test('five at once at most, the rest in turn', async () => {
  const { own, children } = made();
  let most = 0;
  const going = Array.from({ length: 12 }, () => own.raw('https://a.example/x'));
  for (let i = 0; i < 12; i += 1) {
    await until(() => children.length > i);
    await wait(2);
    most = Math.max(most, children.filter((child) => !child.over).length);
    children[i].over = true;
    children[i].end();
  }
  assert.ok((await Promise.all(going)).every((one) => one.ok));
  assert.equal(most, 5);
});

test('one asked for the moment another ends doesn’t make six', async () => {
  const { own, children } = made();
  const again = [];
  const first = Array.from({ length: 5 }, () => own.raw('https://a.example/x').then(() => again.push(own.raw('https://a.example/y'))));
  await until(() => children.length === 5);
  const waiting = Array.from({ length: 3 }, () => own.raw('https://a.example/z'));
  children[0].over = true;
  children[0].end();
  await wait(20);
  assert.equal(children.filter((child) => !child.over).length, 5);
  own.close();
  await Promise.all([...first, ...waiting]);
  await Promise.all(again);
});

test('one given up on while it waits never holds a place, even stopped along with the one before it', async () => {
  const { own, children } = made();
  const stop = new AbortController();
  // The one running and the one waiting are the same question's; the last is someone else's.
  const mine = [own.raw('https://a.example/mine', { signal: stop.signal })];
  const others = Array.from({ length: 4 }, () => own.raw('https://a.example/x'));
  await until(() => children.length === 5);
  mine.push(own.raw('https://a.example/mine2', { signal: stop.signal }), own.raw('https://a.example/mine3', { signal: stop.signal }));
  const last = own.raw('https://a.example/last');
  await wait(5);
  stop.abort();
  assert.ok((await Promise.all(mine)).every((one) => one.code === 'aborted'));
  assert.ok(await until(() => children.length === 6, 500), 'the last one is begun, with four still going');
  assert.equal(children[5].args[1], 'https://a.example/last');
  assert.equal(getEventListeners(stop.signal, 'abort').length, 0);
  for (const child of children) child.end();
  assert.equal((await last).ok, true);
  assert.ok((await Promise.all(others)).every((one) => one.ok));
});

test('one given up on while it waits is answered at once, and the rest keep their turn', async () => {
  const { own, children } = made();
  const five = Array.from({ length: 5 }, () => own.raw('https://a.example/x'));
  await until(() => children.length === 5);
  const stop = new AbortController();
  const gone = own.raw('https://a.example/gone', { signal: stop.signal });
  const next = own.raw('https://a.example/next');
  await wait(5);
  stop.abort();
  assert.equal((await gone).code, 'aborted');
  children[0].end();
  assert.ok(await until(() => children.length === 6, 500));
  assert.equal(children[5].args[1], 'https://a.example/next');
  for (const child of children) child.end();
  assert.equal((await next).ok, true);
  await Promise.all(five);
});

// --- Fetched ---

const KIND = 'linux-x64';
const NAME = OBSCURA_FILES[KIND].file;
/** A release of our own making, and a server of it that can answer oddly. */
function release(bytes = Buffer.from('an archive, made up for this test'), sha256 = createHash('sha256').update(bytes).digest('hex')) {
  const asked = [];
  const net = { asked, answers: [], files: { [KIND]: { file: NAME, size: bytes.length, sha256 } }, bytes };
  net.fetchImpl = async (url, { headers = {}, signal } = {}) => {
    asked.push({ url, range: headers.Range || '' });
    signal?.throwIfAborted();
    const odd = net.answers.shift();
    if (odd === 'away') throw new TypeError('fetch failed');
    if (typeof odd === 'number') return new Response('no', { status: odd });
    const from = Number(/bytes=(\d+)-/.exec(headers.Range || '')?.[1] || 0);
    const rest = bytes.subarray(from);
    const sent = odd?.cut ? rest.subarray(0, odd.cut) : rest;
    return new Response(sent, { status: from ? 206 : 200, headers: { 'content-length': String(rest.length) } });
  };
  return net;
}
/** Unpacked as the release is: its program at the top. */
const unpackImpl = async (archive, into) => {
  assert.ok(fs.existsSync(archive));
  fs.writeFileSync(path.join(into, 'obscura'), PROGRAM);
};
const fetcher = (dir, net, more = {}) => createObscura({ dir, platform: 'linux', arch: 'x64', files: net.files, fetchImpl: net.fetchImpl, unpackImpl, retryMs: [15], ...more });

test('it’s fetched once from its own release, unpacked, and ready', async () => {
  const dir = path.join(scratch(), 'obscura');
  const net = release();
  const told = [];
  const own = fetcher(dir, net, { onChange: () => told.push(own?.state()) });
  assert.equal(own.ready(), false);
  assert.equal((await own.raw('https://a.example/x')).code, 'setup_required');
  const [one, two] = await Promise.all([own.ensure(), own.ensure()]);
  assert.ok(one && two);
  assert.deepEqual(net.asked, [{ url: `https://github.com/h4ckf0r0day/obscura/releases/download/v${OBSCURA_VERSION}/${NAME}`, range: '' }]);
  assert.equal(own.ready(), true);
  assert.deepEqual(own.state(), { ready: true, fetching: false, share: 0, error: '', version: OBSCURA_VERSION });
  assert.ok(told.some((state) => state?.fetching), 'Settings hears it’s on its way');
  assert.deepEqual(fs.readdirSync(dir), [OBSCURA_VERSION], 'the archive and the half-made folder are gone');
  if (process.platform !== 'win32') assert.ok(fs.statSync(path.join(dir, OBSCURA_VERSION, 'obscura')).mode & 0o100);
  await own.ensure();
  assert.equal(net.asked.length, 1);
  assert.equal(fetcher(dir, net).ready(), true, 'there the next time he starts');
});

test('a real archive is unpacked by this computer’s own tar', unix, async () => {
  const from = scratch();
  fs.writeFileSync(path.join(from, 'obscura'), PROGRAM);
  execFileSync('tar', ['-czf', path.join(from, 'a.tar.gz'), '-C', from, 'obscura']);
  const net = release(fs.readFileSync(path.join(from, 'a.tar.gz')));
  const own = fetcher(scratch(), net, { unpackImpl: undefined });
  assert.equal(await own.ensure(), true);
  assert.match((await own.raw('https://a.example/args')).body, /^fetch\n/);
});

test('what isn’t the release, byte for byte, is never unpacked or kept', async () => {
  const dir = scratch();
  const net = release(undefined, '0'.repeat(64));
  const own = fetcher(dir, net, { unpackImpl: async () => assert.fail('it’s never unpacked'), retryMs: [60_000] });
  assert.equal(await own.ensure(), false);
  assert.equal(own.ready(), false);
  assert.match(own.state().error, /isn’t the file it should be/);
  assert.deepEqual(fs.readdirSync(dir), []);
  own.close();
});

test('a download that stops halfway is carried on by itself from where it was', async () => {
  const net = release();
  net.answers = [{ cut: 10 }];
  const own = fetcher(scratch(), net);
  assert.equal(await own.ensure(), false);
  assert.ok(own.state().error);
  assert.ok(await until(() => own.ready()));
  assert.deepEqual(net.asked.map((one) => one.range), ['', 'bytes=10-']);
  assert.equal(own.state().error, '');
});

test('with the network away it’s tried again by itself, and not after closing', async () => {
  const net = release();
  net.answers = ['away', 503];
  const own = fetcher(scratch(), net, { retryMs: [10, 20] });
  assert.equal(await own.ensure(), false);
  assert.equal(own.state().error, 'No connection to download it over.');
  assert.ok(await until(() => own.ready()));
  assert.equal(net.asked.length, 3);
  const off = release();
  off.answers = ['away', 'away'];
  const closed = fetcher(scratch(), off);
  await closed.ensure();
  closed.close();
  await wait(40);
  assert.equal(off.asked.length, 1);
  assert.equal(await closed.ensure(), false);
  assert.equal(off.asked.length, 1);
});

test('older versions go once the new one’s here, and nothing else in the folder does', async () => {
  const dir = scratch();
  for (const name of ['0.2.8', '0.2.8.staging', '0.10.1', 'home', 'notes', '0.2', 'v0.2.8']) {
    fs.mkdirSync(path.join(dir, name));
    fs.writeFileSync(path.join(dir, name, 'x'), 'x');
  }
  fs.writeFileSync(path.join(dir, 'obscura-0.2.8-x86_64-linux.tar.gz.part'), 'half');
  fs.writeFileSync(path.join(dir, 'obscura-notes.txt'), 'mine');
  const own = fetcher(dir, release());
  assert.equal(await own.ensure(), true);
  assert.deepEqual(fs.readdirSync(dir).sort(), ['0.2', OBSCURA_VERSION, 'home', 'notes', 'obscura-notes.txt', 'v0.2.8'].sort());
});

test('an older version that can’t be removed doesn’t stop the new one', { skip: process.platform === 'win32' || process.getuid?.() === 0 }, async () => {
  const dir = scratch();
  const old = path.join(dir, '0.2.8');
  fs.mkdirSync(old);
  fs.writeFileSync(path.join(old, 'x'), 'x');
  fs.chmodSync(old, 0o500);
  try {
    const net = release();
    const own = fetcher(dir, net, { retryMs: [60_000] });
    assert.equal(await own.ensure(), true);
    assert.equal(net.asked.length, 1);
    own.close();
  } finally {
    fs.chmodSync(old, 0o700);
  }
});

test('gone from the disk, it’s fetched again', unix, async () => {
  const dir = scratch();
  const net = release();
  const own = fetcher(dir, net);
  await own.ensure();
  fs.rmSync(path.join(dir, OBSCURA_VERSION), { recursive: true });
  assert.equal((await own.raw('https://a.example/args')).code, 'worker_failed');
  assert.ok(await until(() => own.ready()));
  assert.equal(net.asked.length, 2);
  assert.equal((await own.raw('https://a.example/args')).ok, true);
});

test('a computer it isn’t made for, and one that mustn’t fetch, are said so and never asked for', async () => {
  const net = release();
  const odd = createObscura({ dir: scratch(), platform: 'freebsd', arch: 'x64', fetchImpl: none });
  assert.equal(await odd.ensure(), false);
  assert.match(odd.state().error, /no Obscura for this kind of computer/);
  const held = fetcher(scratch(), net, { fetches: false });
  assert.equal(await held.ensure(), false);
  assert.equal(net.asked.length, 0);
  assert.equal(await createObscura({ dir: scratch(), program: '/nowhere/obscura', fetchImpl: none }).ensure(), false);
});

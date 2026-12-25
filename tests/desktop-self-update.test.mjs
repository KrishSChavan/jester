import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ASIDE_DIR, createSelfUpdate, createUpdateTeller, HELPERS, linksIn, runCommand, STAGE_DIR } from '../desktop/src/main/self-update.js';
import { RELEASES_URL } from '../desktop/src/main/build-stamp.js';

/** Git as the tests run it: none of this computer's own settings (signing, hooks) in the way. */
const GIT_ENV = { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1', GIT_TERMINAL_PROMPT: '0' };
const git = (cwd, ...args) => execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', '-c', 'commit.gpgsign=false', ...args], { cwd, env: GIT_ENV, encoding: 'utf8' }).trim();
const write = (root, name, text) => {
  fs.mkdirSync(path.dirname(path.join(root, name)), { recursive: true });
  fs.writeFileSync(path.join(root, name), text);
};

/**
 * A fake origin (bare), a copy that pushes to it (`dev`), and the copy Jester runs from (`mine`), cloned from it.
 * `push(files)` commits those files in dev and pushes them: origin is then ahead of mine.
 */
function repos(t) {
  const top = fs.mkdtempSync(path.join(os.tmpdir(), 'jester-update-'));
  t.after(() => fs.rmSync(top, { recursive: true, force: true }));
  const origin = path.join(top, 'origin.git');
  const dev = path.join(top, 'dev');
  const mine = path.join(top, 'mine');
  git(top, 'init', '-q', '--bare', '-b', 'main', origin);
  git(top, 'init', '-q', '-b', 'main', dev);
  git(dev, 'remote', 'add', 'origin', origin);
  write(dev, 'desktop/package.json', '{"version":"0.1.0"}\n');
  write(dev, 'desktop/package-lock.json', '{"lockfileVersion":3}\n');
  write(dev, 'desktop/src/main/a.js', 'export const a = 1;\n');
  write(dev, 'desktop/native/jester-driver/src/main.rs', 'fn main() {}\n');
  git(dev, 'add', '-A');
  git(dev, 'commit', '-q', '-m', 'first');
  git(dev, 'push', '-q', 'origin', 'main');
  git(top, 'clone', '-q', origin, mine);
  let n = 0;
  const push = (files) => {
    for (const [name, text] of Object.entries(files)) write(dev, name, text);
    git(dev, 'add', '-A');
    git(dev, 'commit', '-q', '-m', `change ${(n += 1)}`);
    git(dev, 'push', '-q', 'origin', 'main');
    return git(dev, 'rev-parse', 'HEAD');
  };
  return { top, origin, dev, mine, push, head: () => git(mine, 'rev-parse', 'HEAD') };
}

/**
 * An updater on `mine`: git is real, npm, sudo and the driver's build are faked and counted (`calls`).
 * `fail`: what a faked command answers instead of success, by its name.
 */
function updater(r, { role = 'mac', busy = () => '', idle = () => Infinity, activeAt, usedAt, soonPollMs, linkHold, fail = {}, stamp, tools, platform = 'darwin', file } = {}) {
  const calls = [];
  const told = [];
  const restarts = [];
  const run = async (cmd, args, options) => {
    if (cmd === 'git') return runCommand(cmd, args, { ...options, env: { ...GIT_ENV, ...(options.env || {}), GIT_CONFIG_GLOBAL: '/dev/null' } });
    const name = path.basename(cmd);
    calls.push({ name, args, cwd: options.cwd, env: options.env });
    const key = name === 'electron' ? path.basename(args[0]).replace(/^build-|\.mjs$/g, '') : name === 'sudo' ? `sudo ${args[1]}` : `${name} ${args[0]}`;
    const failing = typeof fail[key] === 'function' ? fail[key]() : fail[key];
    // npm ci, as npm does it: packages in node_modules where it's run, whole, or half there when it fails.
    if (key === 'npm ci') write(options.cwd, failing ? 'node_modules/half' : 'node_modules/made', options.cwd);
    return failing ? { code: 1, stdout: '', stderr: failing } : { code: 0, stdout: '', stderr: '' };
  };
  const self = createSelfUpdate({
    root: r.mine,
    role,
    stamp: stamp || { commit: r.head(), time: 1, packaged: false },
    busy,
    idleSeconds: idle,
    ...(activeAt ? { activeAt } : {}),
    ...(usedAt ? { usedAt } : {}),
    ...(soonPollMs ? { soonPollMs } : {}),
    ...(linkHold ? { linkHold } : {}),
    restart: () => restarts.push(r.head()),
    tell: (text) => told.push(text),
    file: file ?? path.join(r.top, 'self-update.json'),
    run,
    tools: () => tools || { node: '/fake/bin', cargo: '/fake/cargo/cargo' },
    platform,
    execPath: '/fake/electron',
    env: GIT_ENV
  });
  return { self, calls, told, restarts };
}

test('origin ahead, nothing of its own here: fast-forwarded at a calm moment, started again, and said after', async (t) => {
  const r = repos(t);
  const before = r.head();
  const after = r.push({ 'desktop/src/main/a.js': 'export const a = 2;\n' });
  const { self, calls, told, restarts } = updater(r);
  assert.equal((await self.check()).state, 'pending');
  assert.equal(r.head(), before, 'nothing is touched until a calm moment');
  assert.equal(await self.poll(), 'restarted');
  assert.equal(r.head(), after);
  assert.deepEqual(restarts, [after]);
  assert.deepEqual(calls, [], 'no npm ci and no driver build: neither changed');
  assert.deepEqual(told, [], 'told once he is back, not before');
  const entry = self.history().at(-1);
  assert.equal(entry.outcome, 'updated');
  assert.equal(entry.from, before);
  assert.equal(entry.to, after);
  // Back, on the new version: said once.
  const back = updater(r, { stamp: { commit: after, time: 2 } });
  back.self.start({ auto: false });
  assert.equal(back.told.length, 1);
  assert.match(back.told[0], new RegExp(`^I updated myself on this Mac while things were quiet: from ${before.slice(0, 7)} to ${after.slice(0, 7)}`));
  const again = updater(r, { stamp: { commit: after, time: 2 } });
  again.self.start({ auto: false });
  assert.deepEqual(again.told, [], 'not said twice');
  // Up to date now.
  assert.equal((await again.self.check()).state, 'current');
});

test('asked to start again: what’s waiting is taken there and then, busy or not, and isn’t told on top of “I’m back”', async (t) => {
  const r = repos(t);
  const { self, calls, told, restarts } = updater(r, { role: 'server', platform: 'linux', busy: () => 'he’s in a conversation', idle: () => 0 });
  assert.equal(await self.lookQuick(), null, 'nothing new');
  // On the server the driver and the Mac helpers are nobody's to build: no wait.
  const after = r.push({ 'desktop/src/main/a.js': 'export const a = 2;\n', 'desktop/native/jester-driver/src/main.rs': 'fn main() { }\n', 'desktop/native/jester-eyes/eyes.swift': '// new\n' });
  const take = await self.lookQuick();
  assert.notEqual(r.head(), after, 'only looked for: he may yet be told not to');
  assert.equal(await take(), true);
  assert.equal(r.head(), after);
  assert.deepEqual([calls.length, restarts.length, told.length], [0, 0, 0], 'starting again is whoever asked’s');
  assert.equal(await (await self.lookQuick())(), true, 'in already');
  const back = updater(r, { role: 'server', platform: 'linux', stamp: { commit: after, time: 2 } });
  back.self.start({ auto: false });
  assert.deepEqual(back.told, []);
});

test('asked to start again: packages to install, the driver on a Mac, and an origin that doesn’t answer all wait', async (t) => {
  const r = repos(t);
  const before = r.head();
  r.push({ 'desktop/package-lock.json': '{"lockfileVersion":3,"x":1}\n' });
  const { self, calls } = updater(r, { role: 'server', platform: 'linux' });
  assert.equal(await self.lookQuick(), null);
  assert.equal(r.head(), before);
  assert.deepEqual(calls, []);
  assert.deepEqual(self.state.pending?.from, before, 'it’s still waiting for its calm moment');
  const mac = repos(t);
  mac.push({ 'desktop/native/jester-driver/src/main.rs': 'fn main() { }\n' });
  assert.equal(await updater(mac).self.lookQuick(), null);
  const slow = repos(t);
  slow.push({ 'desktop/src/main/a.js': 'export const a = 2;\n' });
  assert.equal(await updater(slow, { role: 'server' }).self.lookQuick({ limitMs: 0 }), null);
});

test('changes not committed: left as it is, and told once why', async (t) => {
  const r = repos(t);
  const before = r.head();
  r.push({ 'desktop/src/main/a.js': 'export const a = 2;\n' });
  write(r.mine, 'desktop/src/main/a.js', 'export const a = "mine";\n');
  const { self, told, restarts } = updater(r);
  assert.deepEqual(await self.check(), { state: 'held', why: 'uncommitted' });
  assert.equal(await self.poll(), 'nothing');
  assert.equal(r.head(), before);
  assert.equal(fs.readFileSync(path.join(r.mine, 'desktop/src/main/a.js'), 'utf8'), 'export const a = "mine";\n', 'the change is kept');
  assert.equal(told.length, 1);
  assert.match(told[0], /changes that aren’t committed, so I left it as it is/);
  await self.check();
  assert.equal(told.length, 1, 'once for that commit');
  assert.deepEqual(restarts, []);
});

test('commits of its own that origin hasn’t: left as it is, and told', async (t) => {
  const r = repos(t);
  r.push({ 'desktop/src/main/a.js': 'export const a = 2;\n' });
  write(r.mine, 'desktop/src/main/b.js', 'export const b = 1;\n');
  git(r.mine, 'add', '-A');
  git(r.mine, 'commit', '-q', '-m', 'mine only');
  const mineHead = r.head();
  const { self, told, restarts } = updater(r);
  assert.deepEqual(await self.check(), { state: 'held', why: 'local-commits' });
  assert.equal(r.head(), mineHead);
  assert.match(told[0], /commits of its own that aren’t on GitHub/);
  assert.deepEqual(restarts, []);
});

test('another branch checked out: left as it is', async (t) => {
  const r = repos(t);
  r.push({ 'desktop/src/main/a.js': 'export const a = 2;\n' });
  git(r.mine, 'checkout', '-q', '-b', 'desktop-app');
  const { self, told } = updater(r);
  assert.deepEqual(await self.check(), { state: 'held', why: 'branch' });
  assert.match(told[0], /on the branch “desktop-app”, not main/);
});

test('package-lock.json changed: npm ci runs in desktop/, with node’s folder first on the PATH', async (t) => {
  const r = repos(t);
  const after = r.push({ 'desktop/package-lock.json': '{"lockfileVersion":3,"x":1}\n' });
  const { self, calls, restarts } = updater(r);
  await self.check();
  assert.equal(await self.poll(), 'restarted');
  assert.equal(r.head(), after);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].name, 'npm');
  assert.deepEqual(calls[0].args, ['ci', '--no-audit', '--no-fund']);
  assert.equal(calls[0].cwd, path.join(r.mine, 'desktop', STAGE_DIR), 'installed beside the packages he’s running');
  assert.equal(fs.readFileSync(path.join(r.mine, 'desktop/node_modules/made'), 'utf8'), path.join(r.mine, 'desktop', STAGE_DIR), 'then swapped in');
  assert.equal(fs.existsSync(path.join(r.mine, 'desktop', STAGE_DIR)), false);
  assert.ok(calls[0].env.PATH.startsWith(`/fake/bin${path.delimiter}`));
  assert.equal(calls[0].env.ELECTRON_RUN_AS_NODE, undefined);
  assert.deepEqual(restarts, [after]);
  const back = updater(r, { stamp: { commit: after, time: 2 } });
  back.self.start({ auto: false });
  assert.match(back.told[0], /and installed its packages again\./);
});

test('the driver’s sources changed: it’s built again when cargo is there, and not when it isn’t', async (t) => {
  const r = repos(t);
  const after = r.push({ 'desktop/native/jester-driver/src/main.rs': 'fn main() { println!("new"); }\n' });
  const { self, calls } = updater(r);
  await self.check();
  assert.equal(await self.poll(), 'restarted');
  assert.equal(r.head(), after);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].name, 'electron');
  assert.deepEqual(calls[0].args, [path.join(r.mine, 'desktop', 'scripts', 'build-driver.mjs')]);
  assert.equal(calls[0].env.CARGO, '/fake/cargo/cargo');
  assert.equal(calls[0].env.ELECTRON_RUN_AS_NODE, '1');

  const r2 = repos(t);
  r2.push({ 'desktop/native/jester-driver/src/main.rs': 'fn main() { println!("new"); }\n' });
  const none = updater(r2, { tools: { node: '/fake/bin', cargo: null } });
  await none.self.check();
  assert.equal(await none.self.poll(), 'restarted');
  assert.deepEqual(none.calls, [], 'no cargo: nothing built');
  const back = updater(r2, { stamp: { commit: r2.head(), time: 2 } });
  back.self.start({ auto: false });
  assert.match(back.told[0], /Rust isn’t installed here: run npm run driver/);
});

/** The scripts his Mac helpers are built with, there in the copy as they are in the real one. */
const helperScripts = Object.fromEntries(HELPERS.map((helper) => [`desktop/scripts/${helper.script}`, '// builds\n']));

test('his Mac helpers: the ones whose source or build script changed are built again, the others left', async (t) => {
  const r = repos(t);
  r.push({ ...helperScripts, 'desktop/native/jester-ducker/ducker.swift': 'let old = 1\n', 'desktop/native/jester-eyes/eyes.swift': 'let old = 1\n' });
  git(r.mine, 'pull', '-q');
  // Built before: the stamp each build script leaves.
  write(r.mine, 'desktop/native/jester-eyes/build/jester-eyes.source', 'as it was\n');
  const after = r.push({ 'desktop/native/jester-ducker/ducker.swift': 'let new = 2\n', 'desktop/scripts/build-eyes.mjs': '// builds for another macOS\n' });
  const { self, calls, restarts } = updater(r);
  await self.check();
  assert.equal(await self.poll(), 'restarted');
  assert.deepEqual(restarts, [after]);
  assert.deepEqual(calls.map((call) => [call.name, path.basename(call.args[0])]), [['xcode-select', '-p'], ['electron', 'build-ducker.mjs'], ['electron', 'build-eyes.mjs']]);
  assert.equal(calls[1].env.ELECTRON_RUN_AS_NODE, '1');
  assert.equal(calls[1].cwd, path.join(r.mine, 'desktop'));
  assert.equal(fs.existsSync(path.join(r.mine, 'desktop/native/jester-eyes/build/jester-eyes.source')), false, 'its source hadn’t changed: without its stamp it’s built all the same');
  const back = updater(r, { stamp: { commit: after, time: 2 } });
  back.self.start({ auto: false });
  back.self.stop();
  assert.match(back.told[0], /, and built my Mac helpers again\.$/);
});

test('a helper that can’t be built never stops an update: the one there was stays, and it’s said', async (t) => {
  const r = repos(t);
  const after = r.push({ ...helperScripts, 'desktop/native/jester-eyes/eyes.swift': 'let broken =\n', 'desktop/native/jester-location/location.m': 'int x;\n' });
  write(r.mine, 'desktop/native/jester-eyes/build/jester-eyes', 'the old one');
  const { self, calls, told, restarts } = updater(r, { fail: { eyes: 'eyes.swift:1:13: error: expected expression' } });
  await self.check();
  assert.equal(await self.poll(), 'restarted');
  assert.equal(r.head(), after, 'the new files stay');
  assert.deepEqual(restarts, [after]);
  assert.deepEqual(told, []);
  assert.ok(calls.some((call) => call.args[0]?.endsWith('build-location.mjs')), 'the others are built still');
  assert.equal(fs.readFileSync(path.join(r.mine, 'desktop/native/jester-eyes/build/jester-eyes'), 'utf8'), 'the old one');
  const back = updater(r, { stamp: { commit: after, time: 2 } });
  back.self.start({ auto: false });
  back.self.stop();
  assert.match(back.told[0], /I couldn’t build my helper that watches the screen while I work, so I’m on what I had: in the desktop folder, run npm run eyes\.$/);
});

test('no command line tools: no helper is tried (macOS would put its own window up), and the update goes on', async (t) => {
  const r = repos(t);
  const after = r.push({ ...helperScripts, 'desktop/native/jester-eyes/eyes.swift': 'let new = 2\n', 'desktop/native/jester-ducker/ducker.swift': 'let new = 2\n' });
  const { self, calls } = updater(r, { fail: { 'xcode-select -p': 'xcode-select: error: unable to get active developer directory' } });
  await self.check();
  assert.equal(await self.poll(), 'restarted');
  assert.deepEqual(calls.map((call) => call.name), ['xcode-select']);
  const back = updater(r, { stamp: { commit: after, time: 2 } });
  back.self.start({ auto: false });
  back.self.stop();
  assert.match(back.told[0], /couldn’t build my helpers \(ducker, location, messages, eyes and glow\), so I’m on what I had: .*npm run ducker && npm run location/);
});

test('the server (Linux) has no Mac helpers: none is built, updated or missing', async (t) => {
  const r = repos(t);
  const after = r.push({ ...helperScripts, 'desktop/native/jester-eyes/eyes.swift': 'let new = 2\n' });
  const { self, calls, restarts } = updater(r, { role: 'server', platform: 'linux' });
  await self.check();
  assert.equal(await self.poll(), 'restarted');
  assert.deepEqual(restarts, [after]);
  assert.deepEqual(await self.buildMissing(), []);
  assert.deepEqual(calls, []);
});

test('the driver failing puts the files back, and no helper was built for files that aren’t there any more', async (t) => {
  const r = repos(t);
  const before = r.head();
  r.push({ ...helperScripts, 'desktop/native/jester-eyes/eyes.swift': 'let new = 2\n', 'desktop/native/jester-driver/src/main.rs': 'fn main() { broken }\n' });
  const { self, calls } = updater(r, { fail: { driver: 'error[E0425]' } });
  await self.check();
  assert.equal(await self.poll(), 'not applied');
  assert.equal(r.head(), before);
  assert.deepEqual(calls.map((call) => path.basename(call.args[0])), ['build-driver.mjs']);
});

test('a helper an older updater brought and couldn’t build is built after the start; one that’s there isn’t', async (t) => {
  const r = repos(t);
  r.push({ ...helperScripts, 'desktop/native/jester-ducker/ducker.swift': 'let a = 1\n', 'desktop/native/jester-eyes/eyes.swift': 'let a = 1\n' });
  git(r.mine, 'pull', '-q');
  write(r.mine, 'desktop/native/jester-ducker/build/jester-ducker', 'built');
  const { self, calls, told } = updater(r);
  assert.deepEqual(await self.buildMissing(), ['eyes helper built']);
  assert.deepEqual(calls.map((call) => path.basename(call.args[0])), ['-p', 'build-eyes.mjs']);
  assert.deepEqual(told, [], 'nothing said: he works without it');
});

test('only at a calm moment: not while busy, not while someone’s using it, then the update and the restart', async (t) => {
  const r = repos(t);
  const before = r.head();
  const after = r.push({ 'desktop/src/main/a.js': 'export const a = 2;\n' });
  let busy = 'a task is running';
  let idle = 600;
  const { self, restarts } = updater(r, { busy: () => busy, idle: () => idle });
  await self.check();
  assert.equal(await self.poll(), 'waiting: a task is running');
  assert.equal(r.head(), before, 'not even the files');
  busy = '';
  idle = 20;
  assert.match(await self.poll(), /^waiting: in use/);
  assert.equal(r.head(), before);
  assert.deepEqual(restarts, []);
  idle = 600;
  assert.equal(await self.poll(), 'restarted');
  assert.equal(r.head(), after);
  assert.deepEqual(restarts, [after]);
});

test('updated, then busy again before the restart: the restart waits for the next calm moment', async (t) => {
  const r = repos(t);
  const after = r.push({ 'desktop/package-lock.json': '{"lockfileVersion":3,"y":2}\n' });
  let calls = 0;
  // Calm as the update starts, busy by the time npm ci is done.
  const { self, restarts } = updater(r, { busy: () => ((calls += 1) > 1 ? 'he’s in a conversation' : '') });
  await self.check();
  assert.equal(await self.poll(), 'waiting: he’s in a conversation');
  assert.equal(r.head(), after, 'the files are in');
  assert.deepEqual(restarts, []);
  assert.equal(self.state.restartWaiting, true);
  calls = -100;
  assert.equal(await self.poll(), 'restarted');
  assert.deepEqual(restarts, [after]);
});

test('a step that fails puts the files back, keeps the old version running, and says so', async (t) => {
  const r = repos(t);
  const before = r.head();
  const after = r.push({ 'desktop/package-lock.json': '{"lockfileVersion":3,"z":3}\n' });
  let npmRuns = 0;
  // The new packages fail; the old ones, put back, install.
  const { self, calls, told, restarts } = updater(r, { fail: { 'npm ci': () => ((npmRuns += 1) === 1 ? 'npm ERR! network' : '') } });
  await self.check();
  assert.equal(await self.poll(), 'not applied');
  assert.equal(r.head(), before, 'back as it was');
  assert.equal(fs.readFileSync(path.join(r.mine, 'desktop/package-lock.json'), 'utf8'), '{"lockfileVersion":3}\n');
  assert.deepEqual(restarts, [], 'the old version goes on running');
  assert.equal(calls.filter((call) => call.name === 'npm').length, 1, 'the packages he runs were never touched: nothing to install again');
  assert.equal(fs.existsSync(path.join(r.mine, 'desktop', 'node_modules')), false, 'the half-done install is gone with its folder');
  assert.equal(told.length, 1);
  assert.match(told[0], new RegExp(`to ${after.slice(0, 7)}.*but npm ci failed, so I’m still on ${before.slice(0, 7)}, as I was`));
  const entry = self.history().at(-1);
  assert.equal(entry.outcome, 'failed');
  assert.equal(entry.step, 'npm ci');
  assert.equal(entry.back, true);
  // Not tried again for that commit straight away.
  assert.deepEqual(await self.check(), { state: 'held', why: 'failed before' });
});

test('npm ci failing (no network) leaves the packages he’s running as they were, with no second npm ci', async (t) => {
  const r = repos(t);
  const before = r.head();
  r.push({ 'desktop/package-lock.json': '{"lockfileVersion":3,"w":4}\n' });
  write(r.mine, 'desktop/node_modules/electron/dist/electron', 'the old one');
  const { self, calls, told, restarts } = updater(r, { fail: { 'npm ci': 'npm ERR! network ENOTFOUND registry.npmjs.org' } });
  await self.check();
  assert.equal(await self.poll(), 'not applied');
  assert.equal(r.head(), before);
  assert.equal(calls.filter((call) => call.name === 'npm').length, 1);
  assert.equal(fs.readFileSync(path.join(r.mine, 'desktop/node_modules/electron/dist/electron'), 'utf8'), 'the old one', 'what systemd starts is still there');
  assert.equal(fs.existsSync(path.join(r.mine, 'desktop/node_modules/half')), false);
  assert.equal(fs.existsSync(path.join(r.mine, 'desktop', STAGE_DIR)), false);
  assert.match(told[0], /but npm ci failed, so I’m still on/);
  assert.equal(self.history().at(-1).back, true);
  assert.deepEqual(restarts, []);
});

test('a step after the new packages are in fails: the old packages are swapped back, offline', async (t) => {
  const r = repos(t);
  const before = r.head();
  r.push({ 'desktop/package-lock.json': '{"lockfileVersion":3,"v":5}\n', 'desktop/native/jester-driver/src/main.rs': 'fn main() { broken }\n' });
  write(r.mine, 'desktop/node_modules/old', 'old');
  const { self, calls, told, restarts } = updater(r, { fail: { driver: 'error[E0425]' } });
  await self.check();
  assert.equal(await self.poll(), 'not applied');
  assert.equal(r.head(), before);
  assert.deepEqual(calls.map((call) => call.name), ['npm', 'electron'], 'npm ci once, the driver, and no npm ci to put things back');
  assert.equal(fs.readFileSync(path.join(r.mine, 'desktop/node_modules/old'), 'utf8'), 'old');
  assert.equal(fs.existsSync(path.join(r.mine, 'desktop/node_modules/made')), false);
  assert.equal(fs.existsSync(path.join(r.mine, 'desktop', ASIDE_DIR)), false);
  assert.match(told[0], /but building the driver failed, so I’m still on/);
  assert.deepEqual(restarts, []);
});

test('the new packages swapped in keep the old ones aside until he starts again', async (t) => {
  const r = repos(t);
  const after = r.push({ 'desktop/package-lock.json': '{"lockfileVersion":3,"u":6}\n' });
  write(r.mine, 'desktop/node_modules/old', 'old');
  const { self, restarts } = updater(r);
  await self.check();
  assert.equal(await self.poll(), 'restarted');
  assert.deepEqual(restarts, [after]);
  assert.equal(fs.existsSync(path.join(r.mine, 'desktop/node_modules/made')), true);
  assert.equal(fs.readFileSync(path.join(r.mine, 'desktop', ASIDE_DIR, 'old'), 'utf8'), 'old');
  const back = updater(r, { stamp: { commit: after, time: 2 } });
  back.self.start({ auto: false });
  for (let i = 0; i < 50 && fs.existsSync(path.join(r.mine, 'desktop', ASIDE_DIR)); i += 1) await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(fs.existsSync(path.join(r.mine, 'desktop', ASIDE_DIR)), false, 'gone once he’s back');
});

test('a commit that failed isn’t tried again after a restart either', async (t) => {
  const r = repos(t);
  r.push({ 'desktop/package-lock.json': '{"lockfileVersion":3,"q":7}\n' });
  const first = updater(r, { fail: { 'npm ci': 'npm ERR! network' } });
  await first.self.check();
  assert.equal(await first.self.poll(), 'not applied');
  assert.equal(first.told.length, 1);
  // Started again (the menu, a crash, systemd): the same file.
  const second = updater(r, { fail: { 'npm ci': 'npm ERR! network' } });
  assert.deepEqual(await second.self.check(), { state: 'held', why: 'failed before' });
  assert.equal(await second.self.poll(), 'nothing');
  assert.deepEqual(second.calls, [], 'no npm ci again');
  assert.deepEqual(second.told, [], 'and nothing said again');
});

test('talked to by voice is someone using him: no update while a conversation by voice goes on, keys or not', async (t) => {
  const r = repos(t);
  const before = r.head();
  const after = r.push({ 'desktop/src/main/a.js': 'export const a = 3;\n' });
  let talked = Date.now() - 30_000;
  const { self, restarts } = updater(r, { idle: () => 3600, activeAt: () => talked });
  await self.check();
  assert.match(await self.poll(), /^waiting: in use \(idle 3\d s\)/);
  assert.equal(r.head(), before);
  talked = Date.now() - 10 * 60_000;
  assert.equal(await self.poll(), 'restarted');
  assert.deepEqual(restarts, [after]);
});

test('with the new files in, he starts again after a short quiet, not minutes more', async (t) => {
  const r = repos(t);
  const after = r.push({ 'desktop/package-lock.json': '{"lockfileVersion":3,"p":8}\n' });
  let busy = '';
  let idle = 600;
  let checks = 0;
  // Calm as it starts; by the time npm ci's done, someone's opened his website.
  const { self, restarts } = updater(r, { busy: () => busy, idle: () => ((checks += 1) > 1 ? idle : 600) });
  idle = 5;
  await self.check();
  assert.equal(await self.poll(), 'waiting: in use (idle 5 s)');
  assert.equal(r.head(), after, 'the files are in');
  busy = 'a task is running';
  idle = 600;
  assert.equal(await self.poll(), 'waiting: a task is running');
  busy = '';
  idle = 30;
  assert.equal(await self.poll(), 'restarted', '30 s quiet is enough now');
  assert.deepEqual(restarts, [after]);
});

test('an update that changes how two pieces talk is held while linkHold says so, and taken once it doesn’t', async (t) => {
  const r = repos(t);
  const stampFile = 'desktop/src/main/build-stamp.js';
  write(r.dev, stampFile, 'export const LINKS = Object.freeze({ cloud: 1, web: 1, chrome: 1 });\n');
  git(r.dev, 'add', '-A');
  git(r.dev, 'commit', '-q', '-m', 'stamp');
  git(r.dev, 'push', '-q', 'origin', 'main');
  git(r.mine, 'pull', '-q', '--ff-only');
  const after = r.push({ [stampFile]: 'export const LINKS = Object.freeze({ cloud: 2, web: 1, chrome: 1 });\n' });
  const asked = [];
  let hold = 'Your Mac isn’t on it yet.';
  const { self, told, restarts } = updater(r, { role: 'server', platform: 'linux', linkHold: (links, to) => (asked.push({ links, to: to.to }), hold) });
  assert.deepEqual(await self.check(), { state: 'held', why: 'link' });
  assert.deepEqual(asked, [{ links: ['cloud'], to: after }]);
  assert.deepEqual(told, ['Your Mac isn’t on it yet.']);
  assert.equal(await self.poll(), 'nothing');
  hold = '';
  assert.equal((await self.check()).state, 'pending');
  assert.equal(await self.poll(), 'restarted');
  assert.deepEqual(restarts, [after]);
  assert.deepEqual(linksIn('export const LINKS = Object.freeze({ cloud: 3, web: 1 });'), { cloud: 3, web: 1 });
  assert.deepEqual(linksIn('nothing'), {});
});

test('what self-update says is told so it’s heard: a linked Mac sends it to the server, held till the line opens', () => {
  const sent = [];
  const shown = [];
  const said = [];
  let open = false;
  const linkedMac = createUpdateTeller({ linked: () => true, send: (text) => open && (sent.push(text), true), say: (text) => (said.push(text), true), show: (text) => shown.push(text) });
  linkedMac.tell('I updated myself on this Mac.');
  assert.deepEqual(shown, ['I updated myself on this Mac.'], 'on its screen too');
  assert.deepEqual(sent, []);
  assert.equal(linkedMac.held, 1);
  open = true;
  linkedMac.flush();
  assert.deepEqual(sent, ['I updated myself on this Mac.']);
  assert.equal(linkedMac.held, 0);
  assert.deepEqual(said, [], 'the server tells it, not this Mac');

  // The server, or a Mac on its own: said as any line of his (tell.js), shown only where that can't be.
  const own = createUpdateTeller({ linked: () => false, send: () => true, say: (text) => (said.push(text), true), show: (text) => shown.push(text) });
  own.tell('I updated myself on the server.');
  assert.deepEqual(said, ['I updated myself on the server.']);
  assert.equal(shown.length, 1);
  const noClock = createUpdateTeller({ linked: () => false, send: () => true, say: () => false, show: (text) => shown.push(text) });
  noClock.tell('x');
  assert.deepEqual(shown.at(-1), 'x');
});

test('a fast-forward git refuses changes nothing', async (t) => {
  const r = repos(t);
  const before = r.head();
  r.push({ 'desktop/src/main/new.js': 'export const n = 1;\n' });
  // A file of the same name, not git's: the merge would overwrite it, so git refuses.
  write(r.mine, 'desktop/src/main/new.js', 'mine\n');
  const { self, told, restarts } = updater(r);
  await self.check();
  assert.equal(await self.poll(), 'not applied');
  assert.equal(r.head(), before);
  assert.equal(fs.readFileSync(path.join(r.mine, 'desktop/src/main/new.js'), 'utf8'), 'mine\n');
  assert.match(told[0], /but the fast-forward failed, so I’m still on/);
  assert.deepEqual(restarts, []);
});

test('on the server, packages changed and no sudo without a password: left as it is, and told', async (t) => {
  const r = repos(t);
  const before = r.head();
  r.push({ 'desktop/package-lock.json': '{"lockfileVersion":3,"s":1}\n' });
  const { self, told, calls, restarts } = updater(r, { role: 'server', platform: 'linux', fail: { 'sudo true': 'a password is required' } });
  await self.check();
  assert.equal(await self.poll(), 'not applied');
  assert.equal(r.head(), before);
  assert.deepEqual(calls.map((call) => call.name), ['sudo']);
  assert.match(told[0], /needs sudo without a password/);
  assert.deepEqual(restarts, []);
});

test('on the server, npm ci is followed by Electron’s sandbox helper made root’s, as setup.sh does', async (t) => {
  const r = repos(t);
  const after = r.push({ 'desktop/package-lock.json': '{"lockfileVersion":3,"s":2}\n' });
  const stage = path.join(r.mine, 'desktop', STAGE_DIR);
  const { self, calls, restarts } = updater(r, { role: 'server', platform: 'linux' });
  await self.check();
  assert.equal(await self.poll(), 'restarted');
  // npm ci's Electron left undone (the fake makes no binary): its download, then the sandbox helper, all in the new packages.
  assert.deepEqual(calls.map((call) => [call.name, ...call.args.slice(0, 2)]), [
    ['sudo', '-n', 'true'],
    ['npm', 'ci', '--no-audit'],
    ['node', path.join(stage, 'node_modules', 'electron', 'install.js')],
    ['sudo', '-n', 'chown'],
    ['sudo', '-n', 'chmod']
  ]);
  assert.equal(calls[3].args[3], path.join(stage, 'node_modules', 'electron', 'dist', 'chrome-sandbox'));
  assert.deepEqual(restarts, [after]);
});

test('a linked piece on something newer brings the look forward; a downloaded Jester is told where the new one is', async (t) => {
  const r = repos(t);
  r.push({ 'desktop/src/main/a.js': 'export const a = 2;\n' });
  const after = git(r.dev, 'rev-parse', 'HEAD');
  const { self, restarts } = updater(r, { stamp: { commit: r.head(), time: 1000 } });
  assert.equal(self.peer({ commit: 'a'.repeat(40), time: 500 }, 'the server'), false, 'older: nothing');
  assert.equal(self.peer({ commit: 'b'.repeat(40), time: 5000 }, 'the server'), true);
  for (let i = 0; i < 100 && !restarts.length; i += 1) await new Promise((resolve) => setTimeout(resolve, 50));
  assert.deepEqual(restarts, [after], 'looked, found it, and took it, all being calm');
  assert.equal(self.peer({ commit: 'b'.repeat(40), time: 5000 }, 'the server'), false, 'not looked at again so soon for the same one');
  assert.equal(self.peer({ commit: 'e'.repeat(40), time: 6000 }, 'the server'), true, 'another is news');

  const packaged = updater(r, { stamp: { commit: 'c'.repeat(40), time: 1000, packaged: true } });
  assert.equal(packaged.self.peer({ commit: 'd'.repeat(40), time: 5000 }), true);
  assert.equal(packaged.self.peer({ commit: 'd'.repeat(40), time: 5000 }), true);
  assert.equal(packaged.told.length, 1, 'once');
  assert.ok(packaged.told[0].includes(RELEASES_URL));
  assert.equal((await packaged.self.check()).state, 'packaged');
});

test('the server follows a Mac that’s ahead with no minutes of quiet: only nothing going on, and nobody just talking to him', async (t) => {
  const r = repos(t);
  const after = r.push({ 'desktop/src/main/a.js': 'export const a = 2;\n' });
  const until = async (done) => {
    for (let i = 0; i < 100 && !done(); i += 1) await new Promise((resolve) => setTimeout(resolve, 20));
  };
  // As on 2026-12-24: they're at the Mac's keyboard, and people are talking in the room.
  const here = { idle: () => 0, activeAt: () => Date.now() };
  let used = Date.now();
  let busy = '';
  const { self, restarts } = updater(r, { ...here, role: 'server', platform: 'linux', busy: () => busy, usedAt: () => used, soonPollMs: 20, stamp: { commit: r.head(), time: 1000 } });
  await self.check();
  assert.match(await self.poll(), /^waiting: in use/, 'by itself it still waits for quiet');
  assert.equal(self.peer({ commit: after, time: 5000 }, 'the Mac'), true);
  await new Promise((resolve) => setTimeout(resolve, 300));
  assert.deepEqual(restarts, [], 'they had just said something to him');
  used = Date.now() - 25_000;
  busy = 'a task is running';
  await new Promise((resolve) => setTimeout(resolve, 150));
  assert.deepEqual(restarts, [], 'nor in the middle of a task');
  busy = '';
  await until(() => restarts.length);
  assert.deepEqual(restarts, [after]);
  self.stop();
});

test('a Mac behind the server still waits for its own quiet: starting again there takes his window from under them', async (t) => {
  const r = repos(t);
  r.push({ 'desktop/src/main/a.js': 'export const a = 2;\n' });
  const { self, restarts } = updater(r, { idle: () => 0, usedAt: () => 0, soonPollMs: 20, stamp: { commit: r.head(), time: 1000 } });
  assert.equal(self.peer({ commit: 'b'.repeat(40), time: 5000 }, 'the server'), true);
  await new Promise((resolve) => setTimeout(resolve, 400));
  assert.deepEqual(restarts, []);
  assert.ok(self.state.pending);
});

test('following a Mac is over once it’s in or has failed: the next update waits for its quiet as any does', async (t) => {
  const r = repos(t);
  r.push({ 'desktop/package-lock.json': '{"lockfileVersion":3,"p":2}\n' });
  const { self, restarts, told } = updater(r, { role: 'server', platform: 'linux', idle: () => 0, activeAt: () => Date.now(), usedAt: () => Date.now() - 25_000, soonPollMs: 20, fail: { 'npm ci': 'no network' }, stamp: { commit: r.head(), time: 1000 } });
  assert.match(self.quietNow(), /^in use/);
  assert.equal(self.peer({ commit: 'b'.repeat(40), time: 5000 }, 'the Mac'), true);
  for (let i = 0; i < 100 && !told.length; i += 1) await new Promise((resolve) => setTimeout(resolve, 30));
  assert.match(told[0], /npm ci failed/);
  await new Promise((resolve) => setTimeout(resolve, 50));
  assert.match(self.quietNow(), /^in use/, 'no longer in a hurry');
  r.push({ 'desktop/src/main/a.js': 'export const a = 9;\n' });
  assert.equal((await self.check()).state, 'pending');
  assert.match(await self.poll(), /^waiting: in use/);
  assert.deepEqual(restarts, []);
});

test('a Mac that comes back while the server is already looking is followed all the same', async (t) => {
  const r = repos(t);
  const after = r.push({ 'desktop/src/main/a.js': 'export const a = 2;\n' });
  const { self, restarts } = updater(r, { role: 'server', platform: 'linux', idle: () => 0, usedAt: () => Date.now() - 25_000, soonPollMs: 20, stamp: { commit: r.head(), time: 1000 } });
  const look = self.check();
  assert.equal(self.peer({ commit: after, time: 5000 }, 'the Mac'), true);
  assert.equal((await look).state, 'pending');
  for (let i = 0; i < 100 && !restarts.length; i += 1) await new Promise((resolve) => setTimeout(resolve, 30));
  assert.deepEqual(restarts, [after]);
  self.stop();
});

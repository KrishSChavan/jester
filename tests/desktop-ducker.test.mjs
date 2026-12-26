import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { createDucker, DUCK_LEVELS, TAIL_MS } from '../desktop/src/main/ducker.js';

/**
 * A stand-in for native/jester-ducker: what Jester writes it is kept in `sent`, and it answers as the real one does,
 * with `permission` and `playing` as given (both can be changed as it goes).
 */
function fakeHelper({ permission = 'granted', playing = true, duckFails = false } = {}) {
  const sent = [];
  const helper = { sent, permission, playing, duckFails, spawned: 0 };
  helper.spawn = () => {
    helper.spawned += 1;
    const child = new EventEmitter();
    child.stdin = new PassThrough();
    child.stdout = new PassThrough();
    child.stderr = new PassThrough();
    helper.child = child;
    const say = (object) => child.stdout.write(`${JSON.stringify(object)}\n`);
    helper.say = say;
    let buffered = '';
    child.stdin.on('data', (chunk) => {
      buffered += chunk;
      let at;
      while ((at = buffered.indexOf('\n')) >= 0) {
        const command = JSON.parse(buffered.slice(0, at));
        buffered = buffered.slice(at + 1);
        sent.push(command);
        if (command.op === 'status') say({ t: 'status', permission: helper.permission, playing: helper.playing });
        else if (command.op === 'ask') say({ t: 'asked', permission: helper.permission });
        else if (command.op === 'duck') {
          if (helper.beforeDuck) helper.beforeDuck(say);
          if (helper.permission !== 'granted') say({ t: 'error', id: command.id, need: 'permission', permission: helper.permission });
          else if (helper.duckFails) say({ t: 'error', id: command.id, detail: 'tap (-1)' });
          else say({ t: 'ducked', id: command.id, gain: command.gain });
        } else if (command.op === 'release') say({ t: 'released' });
      }
    });
    child.stdin.on('finish', () => child.emit('exit', 0, null));
    return child;
  };
  return helper;
}

/** Spotify, as now-playing.js reads and sets it. `offBy`: it reads back this much less than it's set to, as Spotify does. */
function fakeMedia({ state = 'playing', volume = 80, offBy = 0 } = {}) {
  const media = { app: 'spotify', state, volume, sets: [] };
  media.now = async () => ({ app: media.app, state: media.state, volume: media.volume });
  media.do = async (action, { value }) => {
    media.sets.push(value);
    media.volume = Math.max(0, value - offBy);
    return { ok: true, media: { app: media.app, state: media.state, volume: media.volume } };
  };
  return media;
}

const tick = (ms = 5) => new Promise((resolve) => setTimeout(resolve, ms));
const ops = (helper, op) => helper.sent.filter((command) => command.op === op);

test('his voice playing turns other apps down, and they come back once a moment has passed after it', async () => {
  const helper = fakeHelper();
  let clock = 1000;
  const ducker = createDucker({ binary: '/fake/jester-ducker', spawnImpl: helper.spawn, pids: () => [7, 8], now: () => clock });
  await tick();
  assert.equal(ducker.permission, 'granted');
  assert.equal(ducker.playing, true);
  ducker.hold('voice', { gain: DUCK_LEVELS.speaking });
  await tick();
  const [duck] = ops(helper, 'duck');
  assert.equal(duck.gain, DUCK_LEVELS.speaking);
  assert.deepEqual(duck.exclude, ['com.jester.desktop']);
  assert.ok(duck.pids.includes(7) && duck.pids.includes(process.pid), 'Jester’s own processes are left alone');
  assert.equal(ducker.ducked, true);
  // His line ends: not straight back up, for the next line may follow.
  ducker.drop('voice');
  await tick();
  assert.equal(ops(helper, 'release').length, 0);
  clock += TAIL_MS + 1;
  await tick(TAIL_MS + 50);
  assert.equal(ops(helper, 'release').length, 1);
  assert.equal(ducker.ducked, false);
  await ducker.stop();
});

test('a gap between two of his lines is no dip back up', async () => {
  const helper = fakeHelper();
  let clock = 0;
  const ducker = createDucker({ binary: '/fake', spawnImpl: helper.spawn, now: () => clock });
  await tick();
  ducker.hold('voice');
  await tick();
  ducker.drop('voice');
  clock += 300;
  ducker.hold('voice');
  await tick();
  assert.equal(ops(helper, 'release').length, 0);
  assert.equal(ops(helper, 'duck').length, 1, 'already down: not told again');
  await ducker.stop();
});

test('the deepest hold is the one that counts: hearing you goes lower than his talking', async () => {
  const helper = fakeHelper();
  const ducker = createDucker({ binary: '/fake', spawnImpl: helper.spawn });
  await tick();
  ducker.hold('voice', { gain: DUCK_LEVELS.speaking });
  await tick();
  ducker.hold('turn', { gain: DUCK_LEVELS.hearing, ms: 5000 });
  await tick();
  assert.deepEqual(ops(helper, 'duck').map((command) => command.gain), [DUCK_LEVELS.speaking, DUCK_LEVELS.hearing]);
  await ducker.stop();
});

test('with nothing else playing, nothing is turned down: no tap, no purple dot', async () => {
  const helper = fakeHelper({ playing: false });
  const ducker = createDucker({ binary: '/fake', spawnImpl: helper.spawn });
  await tick();
  ducker.hold('voice');
  await tick();
  assert.equal(ops(helper, 'duck').length, 0);
  // Music starts while he's still talking: down then.
  helper.say({ t: 'playing', on: true });
  await tick();
  assert.equal(ops(helper, 'duck').length, 1);
  await ducker.stop();
});

test('a hold whose end is never heard lets go by itself', async () => {
  const helper = fakeHelper();
  let clock = 0;
  const ducker = createDucker({ binary: '/fake', spawnImpl: helper.spawn, now: () => clock });
  await tick();
  ducker.hold('turn', { gain: DUCK_LEVELS.hearing, ms: 30 });
  await tick();
  assert.equal(ops(helper, 'duck').length, 1);
  clock += 31;
  await tick(60);
  assert.equal(ops(helper, 'release').length, 1);
  await ducker.stop();
});

test('not yet allowed: macOS is asked once, and Spotify is turned down meanwhile and given back after', async () => {
  const helper = fakeHelper({ permission: 'unknown' });
  const media = fakeMedia({ volume: 80 });
  let clock = 0;
  const ducker = createDucker({ binary: '/fake', spawnImpl: helper.spawn, media, now: () => clock });
  await tick();
  ducker.hold('voice');
  await tick(20);
  assert.equal(ops(helper, 'ask').length, 1);
  assert.equal(ops(helper, 'duck').length, 0, 'never tapped without a yes: that would silence the apps');
  assert.deepEqual(media.sets, [24]);
  ducker.hold('voice');
  await tick(20);
  assert.equal(ops(helper, 'ask').length, 1, 'asked once');
  assert.deepEqual(media.sets, [24], 'turned down once');
  ducker.drop('voice', { tailMs: 0 });
  clock += 1;
  await tick(20);
  assert.deepEqual(media.sets, [24, 80]);
  await ducker.stop();
});

test('a volume they changed meanwhile is theirs: not put back', async () => {
  const helper = fakeHelper({ permission: 'denied' });
  const media = fakeMedia({ volume: 60 });
  let clock = 0;
  const ducker = createDucker({ binary: '/fake', spawnImpl: helper.spawn, media, now: () => clock });
  await tick();
  ducker.hold('voice');
  await tick(20);
  assert.deepEqual(media.sets, [18]);
  media.volume = 40;
  ducker.drop('voice', { tailMs: 0 });
  clock += 1;
  await tick(20);
  assert.deepEqual(media.sets, [18]);
  assert.equal(ops(helper, 'ask').length, 0, 'a no isn’t asked again');
  await ducker.stop();
});

test('a tap that fails falls back to Spotify’s own volume', async () => {
  const helper = fakeHelper({ duckFails: true });
  const media = fakeMedia({ volume: 50 });
  const ducker = createDucker({ binary: '/fake', spawnImpl: helper.spawn, media });
  await tick();
  ducker.hold('voice');
  await tick(20);
  assert.deepEqual(media.sets, [15]);
  await ducker.stop();
  assert.deepEqual(media.sets, [15, 50]);
});

test('turned off in Settings, everything is given back and nothing more is turned down', async () => {
  const helper = fakeHelper();
  const ducker = createDucker({ binary: '/fake', spawnImpl: helper.spawn });
  await tick();
  ducker.hold('voice');
  await tick();
  ducker.setEnabled(false);
  await tick();
  assert.equal(ops(helper, 'release').length, 1);
  ducker.hold('voice');
  await tick();
  assert.equal(ops(helper, 'duck').length, 1);
  await ducker.stop();
});

test('without the helper (not built, or not a Mac) only Spotify or Music is turned down', async () => {
  const media = fakeMedia({ volume: 70 });
  let clock = 0;
  const ducker = createDucker({ binary: null, spawnImpl: () => assert.fail('nothing to start'), media, now: () => clock });
  assert.equal(ducker.permission, 'missing');
  // No helper says what's playing, so his own check does: Spotify playing.
  ducker.hold('voice');
  await tick(20);
  assert.deepEqual(media.sets, [21]);
  await ducker.stop();
  assert.deepEqual(media.sets, [21, 70]);
});

test('its helper ending gives every app back (macOS takes the tap down with it), and quitting ends the helper', async () => {
  const helper = fakeHelper();
  const ducker = createDucker({ binary: '/fake', spawnImpl: helper.spawn });
  await tick();
  ducker.hold('voice');
  await tick();
  assert.equal(ducker.ducked, true);
  helper.child.emit('exit', null, 'SIGKILL');
  assert.equal(ducker.ducked, false);
  await ducker.stop();
  // Quitting with it running: its stdin closes, which is what ends it (and gives everything back).
  const running = fakeHelper();
  const other = createDucker({ binary: '/fake', spawnImpl: running.spawn });
  await tick();
  other.hold('voice');
  await tick();
  await other.stop();
  assert.equal(running.child.stdin.writableEnded, true);
  assert.equal(ops(running, 'release').length, 1);
});

test('an error the helper says by itself (the output moved) isn’t taken for the answer to a duck', async () => {
  const helper = fakeHelper();
  helper.beforeDuck = (say) => say({ t: 'error', detail: 'the duck couldn’t follow the new output: tap (-1)' });
  const media = fakeMedia();
  let clock = 0;
  const ducker = createDucker({ binary: '/fake', spawnImpl: helper.spawn, media, now: () => clock });
  await tick();
  ducker.hold('voice');
  await tick(20);
  assert.equal(ducker.ducked, true);
  assert.deepEqual(media.sets, [], 'the tap is down: Spotify left alone');
  ducker.drop('voice', { tailMs: 0 });
  clock += 1;
  await tick(20);
  assert.equal(ops(helper, 'release').length, 1, 'and it comes back up');
  await ducker.stop();
});

test('Spotify reading back one less than it was set to is still as he left it: put back', async () => {
  const helper = fakeHelper({ permission: 'denied' });
  const media = fakeMedia({ volume: 80, offBy: 1 });
  let clock = 0;
  const ducker = createDucker({ binary: '/fake', spawnImpl: helper.spawn, media, now: () => clock });
  await tick();
  ducker.hold('voice');
  await tick(20);
  ducker.drop('voice', { tailMs: 0 });
  clock += 1;
  await tick(20);
  assert.deepEqual(media.sets, [24, 80]);
  await ducker.stop();
});

test('quitting while Spotify is turned down puts it back at once, without waiting on it', async () => {
  const helper = fakeHelper({ permission: 'denied' });
  const media = fakeMedia({ volume: 70 });
  const kept = [];
  const restored = [];
  const ducker = createDucker({ binary: '/fake', spawnImpl: helper.spawn, media, keep: { load: () => null, save: (value) => kept.push(value) }, restoreSync: (app, volume) => restored.push([app, volume]) });
  await tick();
  ducker.hold('voice');
  await tick(20);
  assert.deepEqual(kept.at(-1), { app: 'spotify', was: 70, set: 21 });
  void ducker.stop();
  assert.deepEqual(restored, [['spotify', 70]]);
  assert.equal(kept.at(-1), null);
});

test('a Jester that crashed with Spotify turned down puts it back when he starts', async () => {
  const media = fakeMedia({ volume: 21 });
  const kept = [{ app: 'spotify', was: 70, set: 21 }];
  const ducker = createDucker({ binary: null, spawnImpl: () => null, media, keep: { load: () => kept.at(-1), save: (value) => kept.push(value) } });
  await tick(20);
  assert.deepEqual(media.sets, [70]);
  assert.equal(kept.at(-1), null);
  await ducker.stop();
});

test('the Mac’s volume is the helper’s to change, once it’s up; an older one, or none, leaves it to another way', async () => {
  // Started and not a word from it yet, as it is for its first few seconds.
  const starting = Object.assign(new EventEmitter(), { stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough() });
  assert.equal(await createDucker({ binary: '/fake/jester-ducker', spawnImpl: () => starting }).volume({ to: 30 }), null);
  assert.doesNotMatch(String(starting.stdin.read()), /volume/, 'never asked of it: done late as well, it would be done twice');
  const helper = fakeHelper();
  const ducker = createDucker({ binary: '/fake/jester-ducker', spawnImpl: helper.spawn });
  await tick();
  const pending = ducker.volume({ to: 30 });
  await tick();
  const [asked] = ops(helper, 'volume');
  assert.equal(asked.to, 30);
  helper.say({ t: 'volume', id: asked.id, level: 30, muted: false });
  assert.deepEqual(await pending, { level: 30, muted: false });
  const old = ducker.volume();
  await tick();
  helper.say({ t: 'error', id: ops(helper, 'volume')[1].id, detail: 'unknown op volume' });
  assert.equal(await old, null);
  await ducker.stop();
  assert.equal(await ducker.volume(), null);
  assert.equal(await createDucker({ binary: null, spawnImpl: helper.spawn }).volume(), null);
});

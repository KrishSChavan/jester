import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createPhoneHelperMac, devicectlMissing, reachablePhones, RUNNER_ID, MISSING_MS } from '../desktop/src/main/phone-helper-mac.js';
import { RUNNER_ID as BUILT_RUNNER_ID, COMPANION_ID, signingIsOurs, unreachable } from '../desktop/scripts/helper.mjs';

const PHONE = 'E18F8DB2-CBE7-5EC0-8183-90B71B9726C2';
const OTHER = '0A1B2C3D-0000-4000-8000-123456789ABC';
const NAME = 'Krish’s iPhone (3)';

/** A device as `devicectl list devices --json-output` gives it. */
function device(id, { tunnel = 'connected', ddi = false, name = NAME, reality = 'physical', type = 'iPhone', platform = 'iOS', paired = 'paired' } = {}) {
  return {
    identifier: id,
    deviceProperties: { name, ddiServicesAvailable: ddi, developerModeStatus: 'enabled', osVersionNumber: '27.0.1' },
    hardwareProperties: { platform, deviceType: type, reality, udid: `udid-${id}` },
    connectionProperties: { pairingState: paired, tunnelState: tunnel }
  };
}

/**
 * A stand-in for `xcrun devicectl`: writes its JSON where --json-output says, as the real one does. `lists` are the
 * device lists it gives, in turn (the last one again after that); `mount(id)` and `launch(id)` say how those go:
 * {ok:true} or {error:'words'} (the command fails, with that in its JSON).
 */
function fakeDevicectl({ lists = [[]], mount = () => ({ ok: true }), launch = () => ({ ok: true }), missing = false } = {}) {
  const calls = [];
  let listed = 0;
  const exec = async (file, args, options) => {
    calls.push({ file, args: [...args], options });
    if (missing) throw new Error('spawn xcrun ENOENT');
    assert.equal(file, 'xcrun');
    assert.equal(args[0], 'devicectl');
    const out = args[args.indexOf('--json-output') + 1];
    assert.ok(out, 'devicectl is always given a file for its JSON');
    const write = (object) => fs.writeFileSync(out, JSON.stringify(object));
    const answer = (how) => {
      if (how.ok) {
        write({ info: { outcome: 'success' }, result: {} });
        return '';
      }
      write({ error: { code: 4016, userInfo: { NSLocalizedDescription: { string: how.error } } }, info: { outcome: 'failed' } });
      throw new Error(`ERROR: ${how.error}`);
    };
    const words = args.slice(1, 4).join(' ');
    if (words.startsWith('list devices')) {
      const devices = lists[Math.min(listed, lists.length - 1)];
      listed += 1;
      write({ info: { outcome: 'success' }, result: { devices } });
      return '';
    }
    const id = args[args.indexOf('--device') + 1];
    if (words === 'device info ddiServices') return answer(mount(id));
    if (words === 'device process launch') return answer(launch(id));
    throw new Error(`unexpected devicectl ${words}`);
  };
  return { exec, calls, mounts: () => calls.filter((call) => call.args[2] === 'info'), lists: () => calls.filter((call) => call.args[1] === 'list') };
}

const made = [];
after(() => made.forEach((dir) => fs.rmSync(dir, { recursive: true, force: true })));
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function setup(fake, extra = {}) {
  const lines = [];
  const tmpdir = fs.mkdtempSync(path.join(os.tmpdir(), 'jester-phone-helper-test-'));
  made.push(tmpdir);
  const keeper = createPhoneHelperMac({ exec: fake.exec, log: (...parts) => lines.push(parts.join(' ')), platform: 'darwin', tmpdir, ...extra });
  return { keeper, lines, tmpdir, leftovers: () => fs.readdirSync(tmpdir) };
}

test('the helper’s id is the one scripts/helper.mjs builds, under the user’s prefix', () => {
  assert.equal(RUNNER_ID, BUILT_RUNNER_ID);
  assert.equal(RUNNER_ID, 'com.krishchavan.jester.ictrl.uitests.xctrunner');
  assert.equal(COMPANION_ID, 'com.krishchavan.jester.ictrl');
});

test('reachable: paired physical iPhones on a cable or this Mac’s network, nothing else', () => {
  const list = [
    device('A0000001-0000-0000-0000-000000000001', { tunnel: 'connected' }),
    device('A0000002-0000-0000-0000-000000000002', { tunnel: 'disconnected' }),
    device('A0000003-0000-0000-0000-000000000003', { tunnel: 'unavailable' }),
    device('A0000004-0000-0000-0000-000000000004', { reality: 'simulated' }),
    device('A0000005-0000-0000-0000-000000000005', { type: 'appleWatch', platform: 'watchOS' }),
    device('A0000006-0000-0000-0000-000000000006', { type: 'iPad' }),
    device('A0000007-0000-0000-0000-000000000007', { paired: 'unpaired' })
  ];
  assert.deepEqual(
    reachablePhones(list).map((phone) => phone.identifier),
    ['A0000001-0000-0000-0000-000000000001', 'A0000002-0000-0000-0000-000000000002']
  );
  assert.deepEqual(reachablePhones(null), []);
  assert.deepEqual(reachablePhones([null, {}, { identifier: 5 }]), []);
});

test('a reachable iPhone without the image gets it mounted, said once with its id and not its name', async () => {
  const fake = fakeDevicectl({ lists: [[device(PHONE, { ddi: false })], [device(PHONE, { ddi: true })]] });
  const { keeper, lines, leftovers } = setup(fake);
  const result = await keeper.check();
  assert.deepEqual(result, { ok: true, mounted: [PHONE], failed: [] });
  const [mount] = fake.mounts();
  assert.deepEqual(mount.args.slice(0, 6), ['devicectl', 'device', 'info', 'ddiServices', '--device', PHONE]);
  assert.ok(mount.args.includes('--auto-mount-ddis'));
  assert.ok(mount.options.timeout >= 60000, 'a mount is given time');
  assert.deepEqual(lines, [`phone helper: Developer Disk Image mounted on ${PHONE}`]);
  assert.ok(!lines.join('\n').includes('Krish'));
  assert.deepEqual(leftovers(), [], 'devicectl’s JSON files are cleaned up');
});

test('found mounted is said once, not every ten minutes; a remount after a restart is said again', async () => {
  let mounted = true;
  const lists = () => [device(PHONE, { ddi: mounted })];
  const fake = fakeDevicectl();
  const realExec = fake.exec;
  // The list follows `mounted`, and a mount turns it on (as a restart's remount would).
  fake.exec = async (file, args, options) => {
    if (args[1] === 'list') {
      const out = args[args.indexOf('--json-output') + 1];
      fs.writeFileSync(out, JSON.stringify({ info: { outcome: 'success' }, result: { devices: lists() } }));
      fake.calls.push({ file, args, options });
      return '';
    }
    const done = await realExec(file, args, options);
    mounted = true;
    return done;
  };
  const { keeper, lines } = setup(fake);
  await keeper.check();
  await keeper.check();
  assert.deepEqual(lines, [`phone helper: Developer Disk Image found mounted on ${PHONE}`]);
  mounted = false; // the phone restarted
  await keeper.check();
  assert.deepEqual(lines.slice(1), [`phone helper: Developer Disk Image mounted on ${PHONE}`]);
  await keeper.check();
  assert.equal(lines.length, 2);
});

test('with no tunnel up the image can’t be seen beforehand: “mounted” is said once, and again when the phone comes back', async () => {
  const away = [device(PHONE, { tunnel: 'unavailable' })];
  const here = [device(PHONE, { tunnel: 'disconnected', ddi: false })];
  const up = [device(PHONE, { tunnel: 'connected', ddi: true })];
  const fake = fakeDevicectl({ lists: [here, up, here, up, away, here, up] });
  const { keeper, lines } = setup(fake);
  await keeper.check();
  await keeper.check();
  assert.deepEqual(lines, [`phone helper: Developer Disk Image mounted on ${PHONE}`]);
  await keeper.check(); // out of reach
  await keeper.check(); // back
  assert.deepEqual(lines, [`phone helper: Developer Disk Image mounted on ${PHONE}`, `phone helper: Developer Disk Image mounted on ${PHONE}`]);
});

test('a mount that fails is said once, in devicectl’s words, with the phone’s name taken out', async () => {
  const fake = fakeDevicectl({
    lists: [[device(PHONE)]],
    mount: () => ({ error: `Enabling developer disk image services on ${NAME} requires an active network connection.` })
  });
  const { keeper, lines, leftovers } = setup(fake);
  const result = await keeper.check();
  assert.equal(result.ok, false);
  assert.deepEqual(result.mounted, []);
  assert.equal(result.failed[0].id, PHONE);
  assert.match(result.failed[0].error, /requires an active network connection/);
  assert.ok(!result.failed[0].error.includes('Krish'));
  await keeper.check();
  assert.equal(lines.length, 1);
  assert.match(lines[0], new RegExp(`^phone helper: Developer Disk Image not mounted on ${PHONE}: Enabling .* on the iPhone requires`));
  assert.deepEqual(leftovers(), []);
});

test('devicectl finishing without the services up is not called mounted', async () => {
  const fake = fakeDevicectl({ lists: [[device(PHONE, { ddi: false })]] });
  const { keeper, lines } = setup(fake);
  const result = await keeper.check();
  assert.equal(result.ok, false);
  assert.match(lines[0], /not mounted on .*services aren’t up/);
});

test('an iPhone out of reach, a simulator, or no phone at all: nothing is tried', async () => {
  const fake = fakeDevicectl({ lists: [[device(PHONE, { tunnel: 'unavailable' }), device(OTHER, { reality: 'simulated' })]] });
  const { keeper, lines } = setup(fake);
  assert.deepEqual(await keeper.check(), { ok: true, mounted: [], failed: [] });
  assert.equal(fake.mounts().length, 0);
  assert.deepEqual(lines, []);
});

test('two reachable iPhones are each mounted', async () => {
  const fake = fakeDevicectl({ lists: [[device(PHONE), device(OTHER)], [device(PHONE, { ddi: true }), device(OTHER, { ddi: true })]] });
  const { keeper } = setup(fake);
  const result = await keeper.check();
  assert.deepEqual(result.mounted, [PHONE, OTHER]);
  assert.equal(fake.mounts().length, 2);
});

test('no devicectl (no Xcode): said once, then left alone for hours unless forced', async () => {
  const fake = fakeDevicectl({ missing: true });
  let clock = 1_000_000;
  const { keeper, lines } = setup(fake, { now: () => clock });
  assert.deepEqual(await keeper.check(), { ok: false, mounted: [], failed: [], skipped: 'missing' });
  assert.equal(fake.calls.length, 1);
  assert.equal(lines.length, 1);
  assert.match(lines[0], /devicectl isn’t on this Mac/);
  assert.equal((await keeper.check()).skipped, 'missing');
  assert.equal(fake.calls.length, 1, 'not tried again in the back-off');
  await keeper.check({ force: true });
  assert.equal(fake.calls.length, 2, 'forced, it is');
  assert.equal(lines.length, 1, 'and not said again');
  clock += MISSING_MS + 1;
  await keeper.check();
  assert.equal(fake.calls.length, 3, 'tried again after the back-off');
  assert.ok(devicectlMissing('xcrun: error: unable to find utility "devicectl", not a developer tool or in PATH'));
  assert.ok(devicectlMissing('xcrun: error: invalid active developer path (/Library/Developer/CommandLineTools)'));
  assert.ok(!devicectlMissing('ERROR: The device is not able to fulfill the requested usage assertion requirements.'));
});

test('never throws: an exec that throws, one that returns junk, a list that fails', async () => {
  const thrower = { exec: () => { throw new Error('boom'); } };
  const { keeper } = setup(thrower);
  assert.deepEqual(await keeper.check(), { ok: false, mounted: [], failed: [] });
  assert.equal((await keeper.launchHelper(PHONE)).ok, false);

  const junk = { exec: async (file, args) => fs.writeFileSync(args[args.indexOf('--json-output') + 1], '{not json') };
  const second = setup(junk);
  assert.deepEqual(await second.keeper.check(), { ok: true, mounted: [], failed: [] });

  const none = createPhoneHelperMac({});
  assert.equal((await none.check()).ok, false);
  assert.equal((await none.launchHelper(PHONE)).ok, false);
});

test('a check while one runs gets that one’s answer', async () => {
  const fake = fakeDevicectl({ lists: [[device(PHONE)], [device(PHONE, { ddi: true })]] });
  const { keeper } = setup(fake);
  const [one, two] = await Promise.all([keeper.check(), keeper.check()]);
  assert.equal(one, two);
  assert.equal(fake.mounts().length, 1);
});

test('not a Mac (a server, Windows): nothing runs', async () => {
  const fake = fakeDevicectl({ lists: [[device(PHONE)]] });
  const { keeper } = setup(fake, { platform: 'linux' });
  assert.deepEqual(await keeper.check(), { ok: false, mounted: [], failed: [], skipped: 'platform' });
  keeper.start();
  keeper.stop();
  assert.equal((await keeper.launchHelper(PHONE)).ok, false);
  assert.equal(fake.calls.length, 0);
});

test('launchHelper opens the helper by its bundle id on the phone named, or the one in reach', async () => {
  const fake = fakeDevicectl({ lists: [[device(PHONE), device(OTHER, { tunnel: 'unavailable' })]] });
  const { keeper, lines } = setup(fake);
  assert.deepEqual(await keeper.launchHelper(PHONE), { ok: true, device: PHONE });
  const launch = fake.calls.at(-1).args;
  assert.deepEqual(launch.slice(0, 6), ['devicectl', 'device', 'process', 'launch', '--device', PHONE]);
  assert.equal(launch.at(-1), RUNNER_ID, 'the bundle id comes last: what follows it is handed to the app');
  assert.ok(launch.indexOf('--json-output') < launch.indexOf(RUNNER_ID));
  assert.ok(!launch.includes('--terminate-existing'), 'a helper already serving is left running');
  assert.deepEqual(await keeper.launchHelper(), { ok: true, device: PHONE });
  assert.deepEqual(lines, [`phone helper: opened the helper on ${PHONE}`, `phone helper: opened the helper on ${PHONE}`]);
});

test('launchHelper refuses what isn’t a device id, and says why it couldn’t', async () => {
  const fake = fakeDevicectl({ lists: [[]], launch: () => ({ error: 'The application could not be launched because the Developer Disk Image is not mounted.' }) });
  const { keeper } = setup(fake);
  for (const bad of ['--terminate-existing', 'x', 'a b c d e f g h', 42, {}]) {
    assert.deepEqual(await keeper.launchHelper(bad), { ok: false, error: 'That isn’t a device id.' });
  }
  assert.equal(fake.calls.length, 0);
  assert.deepEqual(await keeper.launchHelper(), { ok: false, error: 'No iPhone is reachable from this Mac.' });
  const failed = await keeper.launchHelper(PHONE);
  assert.equal(failed.ok, false);
  assert.match(failed.error, /Developer Disk Image is not mounted/);
});

test('start checks a little later and then on its timer; stop ends it', async () => {
  const fake = fakeDevicectl({ lists: [[]] });
  const { keeper } = setup(fake, { first: 5, every: 20 });
  keeper.start();
  keeper.start(); // a second start is no second timer
  const deadline = Date.now() + 3000;
  while (fake.lists().length < 2 && Date.now() < deadline) await sleep(5);
  keeper.stop();
  const seen = fake.lists().length;
  assert.ok(seen >= 2, `checked at first and again on its timer (${seen} times)`);
  await sleep(80);
  assert.equal(fake.lists().length, seen, 'nothing after stop');
});

test('helper.mjs: the signing file is the user’s team and prefix, and an iPhone out of reach is said plainly', () => {
  assert.ok(signingIsOurs('// mine\nDEVELOPMENT_TEAM = UXXL68D688\nICTRL_BUNDLE_PREFIX = com.krishchavan.jester\n'));
  assert.ok(!signingIsOurs('DEVELOPMENT_TEAM = Y8NA9C58G7\nICTRL_BUNDLE_PREFIX = com.krishchavan.jester\n'));
  assert.ok(!signingIsOurs('DEVELOPMENT_TEAM = UXXL68D688\nICTRL_BUNDLE_PREFIX = com.openminis.uxxl68d688\n'));
  assert.ok(!signingIsOurs(''));
  assert.match(unreachable(device(PHONE, { tunnel: 'unavailable' })), /isn’t reachable from this Mac right now/);
  assert.equal(unreachable(device(PHONE, { tunnel: 'disconnected' })), '');
  const off = device(PHONE);
  off.deviceProperties.developerModeStatus = 'disabled';
  assert.match(unreachable(off), /Developer Mode is off/);
});

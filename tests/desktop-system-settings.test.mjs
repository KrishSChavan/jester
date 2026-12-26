import test from 'node:test';
import assert from 'node:assert/strict';
import { batteryIn, createSystemSettings, LOCKED, MAC_BRIGHTNESS, MAC_LOCK, MAC_NIGHT_SHIFT, MAC_SCREEN_STATE, requestOf, volumeIn } from '../desktop/src/main/system-settings.js';
import { parseCommand, parseSequence } from '../desktop/src/main/voice-commands.js';
import { createVoiceRunner } from '../desktop/src/main/voice-runner.js';
import { createTools } from '../desktop/src/main/mcp/tools.js';
import { greetingOf, sceneAsked } from '../desktop/src/main/script-words.js';
import { createCloudLink, parseCloudLink } from '../desktop/src/main/cloud-link.js';
import { createRemoteHands, NO_MAC } from '../desktop/src/main/remote-hands.js';
import { createWebGateway } from '../desktop/src/main/web-gateway.js';

const said = (text) => parseSequence(text, { platform: 'darwin', talking: true });

test('a setting said any of the ways people say it is done with no model (2026-12-05: "set the display brightness on this Mac to 10 percent" went to the screen)', () => {
  const cases = {
    // What his brain on the server actually handed the Mac that night, twice.
    'Set the display brightness on this Mac to 10 percent.': { setting: 'brightness', to: 10 },
    'Set the screen brightness of this Mac to 10 percent.': { setting: 'brightness', to: 10 },
    'Turn the brightness down on my Mac to 10%': { setting: 'brightness', to: 10 },
    "Lower the Mac's screen brightness to ten percent": { setting: 'brightness', to: 10 },
    'turn down the brightness on my mac': { setting: 'brightness', to: 'down' },
    'dim the screen': { setting: 'brightness', to: 'down' },
    'the screen is too bright': { setting: 'brightness', to: 'down' },
    "it's too dim": null,
    'the screen is too dim': { setting: 'brightness', to: 'up' },
    'make the screen a little brighter': { setting: 'brightness', to: 'up' },
    'turn the screen brightness down by twenty percent': { setting: 'brightness', to: 'down', by: 20 },
    'screen brightness 30': { setting: 'brightness', to: 30 },
    'turn the laptop brightness up 10': { setting: 'brightness', to: 'up', by: 10 },
    "what's the screen brightness": { setting: 'brightness', to: '' },
    'how bright is my screen': { setting: 'brightness', to: '' },
    'max screen brightness': { setting: 'brightness', to: 100 },
    'turn the laptop brightness all the way down': { setting: 'brightness', to: 0 },
    darker: { setting: 'brightness', to: 'down' },
    'brightness up': { setting: 'brightness', to: 'up' },
    'dim the monitor': { setting: 'brightness', to: 'down', screen: 'monitor' },
    'set the monitor brightness to 40': { setting: 'brightness', to: 40, screen: 'monitor' },
    'turn the mac volume down by 10': { setting: 'volume', to: 'down', by: 10 },
    'turn the volume on my mac up 2': { setting: 'volume', to: 'up', by: 2 },
    'unmute the mac': { setting: 'mute', to: 'off' },
    mute: { setting: 'mute', to: 'on' },
    'turn on dark mode': { setting: 'dark_mode', to: 'on' },
    'switch to light mode': { setting: 'dark_mode', to: 'off' },
    'turn off light mode': { setting: 'dark_mode', to: 'on' },
    'is dark mode on': { setting: 'dark_mode', to: '' },
    'toggle dark mode': { setting: 'dark_mode', to: 'toggle' },
    'night shift on': { setting: 'night_shift', to: 'on' },
    'turn off night shift': { setting: 'night_shift', to: 'off' },
    'turn off the screen': { setting: 'screen', to: 'off' },
    'put the display to sleep': { setting: 'screen', to: 'off' },
    'wake up the screen': { setting: 'screen', to: 'on' },
    'start the screen saver': { setting: 'screen_saver', to: 'on' },
    'stop the screensaver': { setting: 'screen_saver', to: 'off' },
    'lock my mac': { setting: 'lock', to: 'on' },
    'how much battery do I have': { setting: 'battery', to: '' },
    "what's my battery at": { setting: 'battery', to: '' }
  };
  for (const [text, want] of Object.entries(cases)) {
    const steps = said(text);
    if (want === null) assert.equal(steps[0].kind, 'unknown', text);
    else assert.deepEqual(steps, [{ kind: 'setting', ...want }], text);
  }
  // A level of the volume is the volume command it always was.
  assert.deepEqual(said('set the volume on my mac to 20'), [{ kind: 'volume', level: 20 }]);
  // Several at once.
  assert.deepEqual(said('dim the screen and turn on dark mode'), [{ kind: 'setting', setting: 'brightness', to: 'down' }, { kind: 'setting', setting: 'dark_mode', to: 'on' }]);
});

test('words for the user’s own scripts, or anything else, are never taken for the computer’s settings', () => {
  for (const text of ['dim the light', 'dim the bedside lights', 'turn the projector volume down', 'turn up the volume on spotify', 'lock the door', "What's on my monitor?", 'good night', 'turn off the lights', 'make the lights brighter', 'what does brightness mean', 'crank the volume',
    // From the 2026-12-05 review: with no screen or computer named, brightness may be the lights' (theirs answer to
    // "dim" and "brightness") and the volume the projector's; statements and questions about a setting aren't asks;
    // "lock it" may be a door; and what's asked for later isn't done now.
    'turn down the brightness', 'dim it', 'dim to 20', 'turn the brightness down to 20', 'turn the volume down to 20', 'turn the volume down by 10',
    'I like dark mode', 'what is dark mode', 'what is night shift', 'my screen is off', 'dark mode is on', 'lock it', 'lock up', 'lock all',
    'turn on dark mode at 9', 'lock my mac in 5', 'lock my mac in 5.', 'dim the screen at 9', 'turn the mac volume down at 11', 'turn off the screen in 10 minutes']) {
    assert.equal(said(text)[0].kind, 'unknown', text);
  }
  // Windows keeps its own lock and mute keys.
  assert.deepEqual(parseCommand('lock my computer', { platform: 'win32' }), { kind: 'action', action: 'LOCK_SCREEN' });
  assert.deepEqual(parseCommand('mute', { platform: 'win32' }), { kind: 'action', action: 'MUTE_TOGGLE' });
});

test('a model’s request is made plain, or refused with why', () => {
  assert.deepEqual(requestOf({ setting: 'brightness', to: '10%' }), { setting: 'brightness', to: 10 });
  assert.deepEqual(requestOf({ setting: 'Brightness', to: 10 }), { setting: 'brightness', to: 10 });
  assert.deepEqual(requestOf({ setting: 'brightness', to: 0.4 }), { setting: 'brightness', to: 40 }, 'a fraction from a model is a share of 100');
  assert.deepEqual(requestOf({ setting: 'brightness', to: '0.4' }), { setting: 'brightness', to: 40 });
  assert.deepEqual(requestOf({ setting: 'volume', to: 'ten' }), { setting: 'volume', to: 10 });
  assert.deepEqual(requestOf({ setting: 'volume', to: 'down', by: 20 }), { setting: 'volume', to: 'down', by: 20 });
  assert.deepEqual(requestOf({ setting: 'brightness', to: 'max' }), { setting: 'brightness', to: 100 });
  assert.deepEqual(requestOf({ setting: 'brightness' }), { setting: 'brightness', to: '' });
  assert.deepEqual(requestOf({ setting: 'dark mode', to: 'on' }), { setting: 'dark_mode', to: 'on' });
  assert.deepEqual(requestOf({ setting: 'dark_mode', to: 'toggle' }), { setting: 'dark_mode', to: 'toggle' });
  assert.deepEqual(requestOf({ setting: 'lock' }), { setting: 'lock', to: 'on' });
  assert.match(requestOf({ setting: 'brightness', to: 150 }).why, /0 to 100/);
  // A sign is how far, never a level (2026-12-05 review: "-20" became 20%).
  assert.deepEqual(requestOf({ setting: 'volume', to: '-20' }), { setting: 'volume', to: 'down', by: 20 });
  assert.deepEqual(requestOf({ setting: 'volume', to: -20 }), { setting: 'volume', to: 'down', by: 20 });
  assert.deepEqual(requestOf({ setting: 'brightness', to: '+10' }), { setting: 'brightness', to: 'up', by: 10 });
  assert.deepEqual(requestOf({ setting: 'brightness', to: 40, screen: 'monitor' }), { setting: 'brightness', to: 40, screen: 'monitor' });
  // Claude Haiku once sent an amount with no way for "way too bright" (2026-12-05): never taken for a read.
  assert.match(requestOf({ setting: 'brightness', by: 30 }).why, /which way/);
  assert.deepEqual(requestOf({ setting: 'brightness', by: -30 }), { setting: 'brightness', to: 'down', by: 30 });
  assert.match(requestOf({ setting: 'wifi', to: 'off' }).why, /no setting called “wifi”/);
  assert.match(requestOf({ setting: 'dark_mode', to: 'purple' }).why, /on or off/);
});

/** A Mac as osascript, pmset and the rest would answer: each program run is kept, and answered by `answers`. */
function fakeMac(answers = {}) {
  const ran = [];
  const run = async (file, args = [], options = {}) => {
    ran.push({ file, args, options });
    const script = file === 'osascript' ? args[args.indexOf('-e') + 1] : '';
    const key = file === 'osascript'
      ? script === MAC_BRIGHTNESS ? 'brightness' : script === MAC_SCREEN_STATE ? 'state' : script === MAC_LOCK ? 'lock' : script === MAC_NIGHT_SHIFT ? 'nightShift' : /System Events/.test(script) ? 'systemEvents' : /volume/.test(script) ? 'volume' : /SkyLight/.test(script) ? 'dark' : 'osascript'
      : file;
    const answer = answers[key];
    if (answer instanceof Error) throw answer;
    return typeof answer === 'function' ? answer(args, script) : answer ?? '';
  };
  return { ran, run };
}

test('brightness is read and set on the screen’s own backlight, not through System Settings, in one call each', async () => {
  const mac = fakeMac({ brightness: (args) => JSON.stringify({ shown: [{ id: 1, builtin: true, level: args.at(-3) === 'set' ? Number(args.at(-2)) : args.at(-3) === 'by' ? 0.68 + Number(args.at(-2)) : 0.68 }], others: 1 }) });
  const settings = createSystemSettings({ platform: 'darwin', run: mac.run });
  assert.deepEqual(await settings.change({ setting: 'brightness', to: 10 }), { ok: true, text: 'Brightness 10% (the other screen sets its own)' });
  assert.deepEqual(mac.ran.at(-1).args.slice(-3), ['set', '0.1', 'all']);
  assert.deepEqual(await settings.change({ setting: 'brightness', to: 'down', by: 20 }), { ok: true, text: 'Brightness 48% (the other screen sets its own)' });
  assert.deepEqual(mac.ran.at(-1).args.slice(-3), ['by', '-0.2', 'all']);
  assert.deepEqual(await settings.change({ setting: 'brightness' }), { ok: true, text: 'Brightness 68%' });
  assert.equal(mac.ran.length, 3, 'one program each');
  assert.ok(mac.ran.every((run) => run.file === 'osascript'), 'never System Settings');
  // Only an external screen, which sets its own.
  const external = createSystemSettings({ platform: 'darwin', run: fakeMac({ brightness: JSON.stringify({ shown: [], others: 1 }) }).run });
  assert.deepEqual(await external.change({ setting: 'brightness', to: 50 }), { ok: false, text: 'This screen’s brightness is set on the screen itself: macOS can’t change it.' });
  // The monitor named: only screens plugged in are asked, and the laptop's is never changed in its place.
  const monitorMac = fakeMac({ brightness: JSON.stringify({ shown: [], others: 1 }) });
  assert.deepEqual(await createSystemSettings({ platform: 'darwin', run: monitorMac.run }).change({ setting: 'brightness', to: 'down', screen: 'monitor' }), { ok: false, text: 'Your monitor’s brightness is set with its own buttons: macOS can’t change it.' });
  assert.equal(monitorMac.ran.at(-1).args.at(-1), 'external');
});

test('the volume and mute are read and changed in one osascript each (each takes 2.5 s on the user’s Mac)', async () => {
  let level = 54;
  let muted = true;
  const mac = fakeMac({
    volume: (_args, script) => {
      if (/set volume output volume wanted/.test(script)) {
        const by = script.match(/\+ \((-?\d+)\)/);
        level = Math.max(0, Math.min(100, by ? level + Number(by[1]) : Number(script.match(/set wanted to (\d+)/)[1])));
        muted = false;
      }
      if (/set volume output muted/.test(script)) muted = /muted not/.test(script) ? !muted : /muted true/.test(script);
      return `output volume:${level}, input volume:50, alert volume:100, output muted:${muted}`;
    }
  });
  const settings = createSystemSettings({ platform: 'darwin', run: mac.run });
  assert.deepEqual(await settings.change({ setting: 'volume' }), { ok: true, text: 'Volume 54%, muted' });
  assert.deepEqual(await settings.change({ setting: 'volume', to: 'up' }), { ok: true, text: 'Volume 64%' });
  assert.deepEqual(await settings.change({ setting: 'volume', to: 20 }), { ok: true, text: 'Volume 20%' });
  assert.deepEqual(await settings.change({ setting: 'mute', to: 'on' }), { ok: true, text: 'Muted' });
  assert.deepEqual(await settings.change({ setting: 'mute', to: 'toggle' }), { ok: true, text: 'Unmuted' });
  assert.equal(mac.ran.length, 5);
  // Sound going somewhere with no volume of its own (HDMI).
  const hdmi = createSystemSettings({ platform: 'darwin', run: fakeMac({ volume: 'output volume:missing value, input volume:50, alert volume:100, output muted:missing value' }).run });
  assert.match((await hdmi.change({ setting: 'volume', to: 30 })).text, /no volume of its own/);
  assert.deepEqual(volumeIn('output volume:40, input volume:75, alert volume:100, output muted:false'), { level: 40, muted: false });
});

test('dark mode by the system’s own switch, then System Events if that didn’t take; already so is said', async () => {
  let dark = false;
  const mac = fakeMac({ defaults: () => (dark ? 'Dark' : Promise.reject(new Error('does not exist'))), dark: () => ((dark = true), 'done') });
  const settings = createSystemSettings({ platform: 'darwin', run: mac.run, wait: async () => undefined });
  assert.deepEqual(await settings.change({ setting: 'dark_mode' }), { ok: true, text: 'Dark mode is off' });
  assert.deepEqual(await settings.change({ setting: 'dark_mode', to: 'on' }), { ok: true, text: 'Dark mode on' });
  assert.deepEqual(await settings.change({ setting: 'dark_mode', to: 'on' }), { ok: true, text: 'Dark mode was already on' });
  // The private switch gone: System Events does it, and macOS refusing it is said with where to allow it.
  let light = true;
  const events = fakeMac({ defaults: () => (light ? Promise.reject(new Error('does not exist')) : 'Dark'), dark: 'missing', systemEvents: () => ((light = false), '') });
  assert.deepEqual(await createSystemSettings({ platform: 'darwin', run: events.run, wait: async () => undefined }).change({ setting: 'dark_mode', to: 'toggle' }), { ok: true, text: 'Dark mode on' });
  assert.ok(events.ran.some((run) => /System Events/.test(run.args.join(' '))));
  const refused = fakeMac({ defaults: new Error('does not exist'), dark: 'missing', systemEvents: new Error('Not authorized to send Apple events to System Events. (-1743)') });
  assert.match((await createSystemSettings({ platform: 'darwin', run: refused.run, wait: async () => undefined }).change({ setting: 'dark_mode', to: 'on' })).text, /Privacy & Security › Automation/);
});

test('Night Shift, the screen, the screen saver, the lock and the battery', async () => {
  const mac = fakeMac({ nightShift: 'done', state: JSON.stringify({ locked: false, saver: false }), lock: '0', pmset: (args) => (args[0] === '-g' ? "Now drawing from 'Battery Power'\n -InternalBattery-0 (id=1)\t64%; discharging; 3:12 remaining present: true" : '') });
  const settings = createSystemSettings({ platform: 'darwin', run: mac.run });
  assert.deepEqual(await settings.change({ setting: 'night_shift', to: 'on' }), { ok: true, text: 'Night Shift on' });
  assert.match((await settings.change({ setting: 'night_shift', to: 'toggle' })).text, /say on or off/);
  assert.deepEqual(await settings.change({ setting: 'screen', to: 'off' }), { ok: true, text: 'Screen off' });
  assert.deepEqual(mac.ran.at(-1), { file: 'pmset', args: ['displaysleepnow'], options: {} });
  assert.deepEqual(await settings.change({ setting: 'screen', to: 'on' }), { ok: true, text: 'Screen on' });
  assert.equal(mac.ran.at(-1).file, 'caffeinate');
  assert.deepEqual(await settings.change({ setting: 'screen_saver', to: 'on' }), { ok: true, text: 'Screen saver on' });
  assert.deepEqual(mac.ran.at(-1).args, ['-a', 'ScreenSaverEngine']);
  assert.deepEqual(await settings.change({ setting: 'lock' }), { ok: true, text: 'Locked' });
  assert.deepEqual(await settings.change({ setting: 'battery' }), { ok: true, text: 'Battery 64%, on battery, about 3:12 left' });
  // The lock's private call gone: the menu bar's own shortcut, by the driver.
  const keys = [];
  const old = createSystemSettings({ platform: 'darwin', run: fakeMac({ lock: 'missing' }).run, driver: { call: async (cmd, args) => keys.push([cmd, args]) } });
  assert.deepEqual(await old.change({ setting: 'lock' }), { ok: true, text: 'Locked' });
  assert.deepEqual(keys, [['key', { key: 'q', modifiers: ['ctrl', 'cmd'] }]]);
  assert.equal(batteryIn("Now drawing from 'AC Power'\n -InternalBattery-0 (id=2)\t100%; charged; 0:00 remaining present: true"), 'Battery 100%, full and plugged in');
  assert.equal(batteryIn("Now drawing from 'AC Power'\n -InternalBattery-0 (id=2)\t80%; charging; 0:45 remaining present: true"), 'Battery 80%, charging, 0:45 until full');
  assert.equal(batteryIn("Now drawing from 'AC Power'"), null);
  // Charging held on power (a charge limit, Optimized Battery Charging): plugged in, not "on battery".
  assert.equal(batteryIn("Now drawing from 'AC Power'\n -InternalBattery-0 (id=2)\t80%; AC attached; not charging present: true"), 'Battery 80%, plugged in, not charging');
});

test('before the screen is worked by hand, the screen saver is put away and a locked screen is said', async () => {
  let saver = true;
  const mac = fakeMac({ state: () => JSON.stringify({ locked: false, saver }), killall: () => ((saver = false), '') });
  const settings = createSystemSettings({ platform: 'darwin', run: mac.run, wait: async () => undefined });
  assert.equal(await settings.clear(), '');
  assert.ok(mac.ran.some((run) => run.file === 'killall' && run.args[0] === 'ScreenSaverEngine'));
  const locked = createSystemSettings({ platform: 'darwin', run: fakeMac({ state: JSON.stringify({ locked: true, saver: true }) }).run, wait: async () => undefined });
  assert.equal(await locked.clear(), LOCKED);
  // Put away, it showed the lock screen.
  let gone = false;
  const behind = createSystemSettings({ platform: 'darwin', run: fakeMac({ state: () => JSON.stringify({ locked: gone, saver: !gone }), killall: () => ((gone = true), '') }).run, wait: async () => undefined });
  assert.equal(await behind.clear(), LOCKED);
  // What can't be read is no reason to stop.
  assert.equal(await createSystemSettings({ platform: 'darwin', run: fakeMac({ state: new Error('osascript died') }).run }).clear(), '');
});

test('said to the computer, a setting is done there; a task for its screen with the screen locked stops at once, and with the screen saver up, goes on behind it', async () => {
  const done = [];
  let state = { locked: false, saver: false };
  const machine = {
    change: async (request) => (done.push(request), { ok: true, text: 'Brightness 10%' }),
    clear: async () => (state.locked ? LOCKED : ''),
    state: async () => state
  };
  let assisted = 0;
  const runner = createVoiceRunner({
    driver: { call: async (cmd) => (cmd === 'apps' ? { apps: [] } : {}) },
    dispatch: async () => ({ ok: true, label: '', detail: '' }),
    canPost: () => true,
    onJester: () => undefined,
    run: async () => '',
    installed: () => [],
    platform: 'darwin',
    wait: async () => undefined,
    machine,
    assistant: { ready: async () => true, run: async () => ((assisted += 1), { ok: true, text: 'Done.' }) }
  });
  assert.deepEqual((await runner.run('Set the display brightness on this Mac to 10 percent.', { talking: true })).outcome, { ok: true, text: 'Brightness 10%' });
  assert.deepEqual(done, [{ setting: 'brightness', to: 10 }]);
  assert.equal(await runner.knows('Set the screen brightness of this Mac to 10 percent.'), true, 'his server sees it needs no model');
  assert.equal(await runner.risky('turn the brightness down'), false);
  state = { locked: true, saver: true };
  assert.deepEqual((await runner.run('turn on bluetooth', { talking: true, where: 'computer' })).outcome, { ok: false, text: LOCKED });
  assert.equal(assisted, 0, 'no model calls behind a locked screen');
  state = { locked: false, saver: false };
  assert.equal((await runner.run('turn on bluetooth', { talking: true, where: 'computer' })).outcome.ok, true);
  assert.equal(assisted, 1);
  // With no model to do it, the screen saver is left as it is (2026-12-05 review).
  let cleared = 0;
  const idle = createVoiceRunner({
    driver: { call: async (cmd) => (cmd === 'apps' ? { apps: [] } : {}) }, dispatch: async () => ({ ok: true, label: '', detail: '' }), canPost: () => true, onJester: () => undefined,
    run: async () => '', installed: () => [], platform: 'darwin', wait: async () => undefined,
    machine: { ...machine, clear: async () => ((cleared += 1), '') },
    assistant: { ready: async () => false, run: async () => assert.fail('no model') }
  });
  assert.equal((await idle.run('turn on bluetooth', { talking: true, where: 'computer' })).outcome.ok, false);
  assert.equal(cleared, 0);
});

test('his brain’s computer_settings: done directly and said as it is; a check goes back to his model; an older Mac does it by hand', async () => {
  const asked = [];
  const tasks = [];
  const tools = createTools({
    setting: async (request) => (asked.push(request), request.setting === 'battery' ? { ok: true, text: 'Battery 64%, on battery' } : request.setting === 'night_shift' ? { ok: false, text: 'macOS didn’t take that.' } : { ok: true, text: 'Brightness 10%' }),
    run: async (sentence, more) => (tasks.push([sentence, more.where]), { outcome: { ok: true, text: 'Done.' } })
  });
  assert.ok(tools.defs({ computer: 'Mac' }).some((tool) => tool.name === 'computer_settings'));
  assert.ok(!tools.defs({ computer: false }).some((tool) => tool.name === 'computer_settings'), 'no computer, no settings');
  assert.deepEqual(await tools.call('computer_settings', { setting: 'brightness', to: '10' }), { ok: true, text: 'Brightness 10%', say: 'Brightness 10%.' });
  assert.deepEqual(asked.at(-1), { setting: 'brightness', to: '10' });
  const check = await tools.call('computer_settings', { setting: 'battery' });
  assert.equal(check.phrase, true);
  assert.match(check.text, /Battery 64%.*in a sentence of your own/);
  assert.match((await tools.call('computer_settings', { setting: 'night_shift', to: 'on' })).text, /didn’t change.*macOS didn’t take that/);
  assert.match((await tools.call('computer_settings', { setting: 'wifi', to: 'off' })).text, /must be one of/);
  // Asked for later: not done now.
  const before = asked.length;
  assert.match((await tools.call('computer_settings', { setting: 'dark_mode', to: 'on' }, { said: 'turn on dark mode at 9' })).text, /at a time.*nothing was changed/);
  assert.equal(asked.length, before);
  assert.deepEqual(tasks, [], 'none of it by hand');
  const older = createTools({ setting: async () => ({ ok: false, off: true, text: 'older' }), run: async (sentence, more) => (tasks.push([sentence, more.where]), { outcome: { ok: true, text: 'Done.' } }) });
  assert.equal((await older.call('computer_settings', { setting: 'brightness', to: 10, by: null })).ok, true);
  assert.deepEqual(tasks, [['Set the brightness to 10%.', 'computer']]);
});

test('his brain on the server changes the Mac’s settings over its link; an older Mac and no Mac are said', async (t) => {
  const KEY = 'settings-hands-test-key-0123';
  const hands = createRemoteHands();
  const gateway = createWebGateway({ key: KEY, port: 0, onMessage: async () => null, onStorage: async () => null, onConnect: (client) => client.role === 'mac' && hands.join(client), onClose: (client) => hands.leave(client), onOther: (client, frame) => hands.frame(client, frame) });
  const port = await gateway.ready;
  const did = [];
  let older = false;
  const link = createCloudLink({
    link: parseCloudLink(`http://127.0.0.1:${port}/?key=${KEY}`),
    onVoice: () => undefined,
    onPlay: () => undefined,
    handsState: () => ({ running: false, asking: false, abilities: { computer: 'Mac' } }),
    idleSeconds: () => 0,
    onHands: async (frame) => {
      did.push(frame);
      if (frame.op !== 'setting' || older) throw new Error(`Not something the Mac does: ${frame.op}`);
      return { ok: true, text: `Brightness ${frame.request.to}%`, extra: 'not sent on' };
    }
  });
  t.after(() => {
    link.close();
    gateway.close();
  });
  const end = Date.now() + 3000;
  while (!hands.connected && Date.now() < end) await new Promise((resolve) => setTimeout(resolve, 10));
  const chat = hands.for('phone', () => '');
  assert.deepEqual(await chat.commands.setting({ setting: 'brightness', to: 10 }), { ok: true, text: 'Brightness 10%' });
  assert.deepEqual(did.at(-1).request, { setting: 'brightness', to: 10 });
  older = true;
  assert.equal((await chat.commands.setting({ setting: 'brightness', to: 10 })).off, true);
  assert.deepEqual(await createRemoteHands().for('chat', () => '').commands.setting({ setting: 'lock' }), { ok: false, text: NO_MAC });
});

test('a scene’s name said with its words run together or apart is that scene (2026-12-05: "good night." missed "goodnight")', () => {
  assert.equal(sceneAsked('good night.', 'goodnight'), true);
  assert.equal(sceneAsked('Goodnight!', 'good night'), true);
  assert.equal(sceneAsked('Good night, Jester.', 'goodnight'), true);
  assert.equal(sceneAsked('Alright, good night.', 'goodnight'), true);
  assert.equal(sceneAsked('run the movietime scene', 'movie time'), true);
  assert.equal(sceneAsked('start movie time', 'movie'), true);
  assert.equal(sceneAsked('good night everyone', 'goodnight'), false);
  assert.equal(sceneAsked('say good night to mom', 'goodnight'), false);
  assert.equal(sceneAsked('good', 'goodnight'), false);
  assert.equal(greetingOf('goodnight'), 'Good night');
  assert.equal(greetingOf('Good Morning'), 'Good morning');
  assert.equal(greetingOf('goodbye'), 'Goodbye');
  assert.equal(greetingOf('movie'), '');
});

test('the volume by the helper that has sound set up already, with no osascript; without its answer, as before', async () => {
  const mac = fakeMac({ volume: 'output volume:41, input volume:50, alert volume:100, output muted:false' });
  const asked = [];
  let answer = (change) => ({ level: change.to ?? 60 + (change.by ?? 0), muted: change.mute === 'on' });
  const settings = createSystemSettings({ platform: 'darwin', run: mac.run, volumeBy: async (change) => (asked.push(change), answer(change)) });
  assert.deepEqual(await settings.change({ setting: 'volume', to: 30 }), { ok: true, text: 'Volume 30%' });
  assert.deepEqual(await settings.change({ setting: 'volume', to: 'down', by: 20 }), { ok: true, text: 'Volume 40%' });
  assert.deepEqual(await settings.change({ setting: 'volume' }), { ok: true, text: 'Volume 60%' });
  assert.deepEqual(await settings.change({ setting: 'mute', to: 'on' }), { ok: true, text: 'Muted' });
  assert.deepEqual(await settings.volumeAtOnce(25), { ok: true, text: 'Volume 25%' });
  assert.deepEqual(asked, [{ to: 30 }, { by: -20 }, {}, { mute: 'on' }, { to: 25 }]);
  assert.equal(mac.ran.length, 0);
  answer = () => ({ level: null, muted: null });
  assert.match((await settings.change({ setting: 'volume', to: 30 })).text, /no volume of its own/);
  answer = () => null;
  assert.deepEqual(await settings.change({ setting: 'volume', to: 41 }), { ok: true, text: 'Volume 41%' });
  assert.equal(mac.ran.length, 1);
  assert.equal(await settings.volumeAtOnce(25), null);
});

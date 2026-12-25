/**
 * 2026-12-15, "open Spotify and start my relax and chill playlist": Spotify, running on the user's monitor, was
 * opened with `open -a` and never counted as in front (seven times "Spotify didn't come to the front", 5.4 s each);
 * the plan was then traded for Spotify's website, where the user's library wasn't to be found, so he asked which
 * playlist, when "my relax" had said: their "Relax / upbeat". And the answer was kept as "which playlist".
 *
 * Here: a running app not in front half a second after `open -a` is brought by the driver (mac.rs activate_app);
 * what was in front when one still isn't is logged; an installed app that wouldn't come forward isn't traded for
 * its website; and the step prompt says what "my" settles and that a kept answer is named for what it was for.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { runPlannedAgent } from '../desktop/src/main/agent/executor.js';
import { systemPrompt } from '../desktop/src/main/agent/prompt.js';
import { createVoiceRunner } from '../desktop/src/main/voice-runner.js';

/**
 * A Mac with Spotify (running, as pid 77, unless `cold`) and Chrome in front. `open -a` brings it only when
 * `openBrings`; the driver's activateApp only when `driverBrings`.
 */
function macWithSpotify({ openBrings = false, driverBrings = true, cold = false, startsAfterOpen = true, windows = null } = {}) {
  const running = [{ name: 'Google Chrome', pid: 5, path: '/Applications/Google Chrome.app' }];
  if (!cold) running.push({ name: 'Spotify', pid: 77, path: '/Applications/Spotify.app' });
  const seen = { front: 'Google Chrome', looks: 0, activated: [], opened: 0, logs: [] };
  const runner = createVoiceRunner({
    driver: {
      call: async (cmd, args) => {
        if (cmd === 'frontmost') {
          seen.looks += 1;
          return { app: { name: seen.front }, ...(seen.front === 'Google Chrome' ? { top: { name: 'Google Chrome' } } : {}) };
        }
        if (cmd === 'activateApp') {
          seen.activated.push(args.pid);
          if (driverBrings) seen.front = 'Spotify';
          return {};
        }
        if (cmd === 'windows' && windows) {
          if (windows.quits) running.pop();
          return windows;
        }
        return cmd === 'apps' ? { apps: running } : {};
      }
    },
    dispatch: async () => ({ ok: true, label: '', detail: '' }),
    canPost: () => true,
    onJester: () => undefined,
    log: (...parts) => seen.logs.push(parts.join(' ')),
    run: async (file, args) => {
      if (file === 'open' && args[0] === '-a') {
        seen.opened += 1;
        if (cold && startsAfterOpen && !running.some((app) => app.name === 'Spotify')) running.push({ name: 'Spotify', pid: 78, path: args[1] });
        if (openBrings) seen.front = 'Spotify';
      }
      return '';
    },
    installed: () => [
      { name: 'Spotify', path: '/Applications/Spotify.app' },
      { name: 'Google Chrome', path: '/Applications/Google Chrome.app' }
    ],
    platform: 'darwin',
    wait: async () => undefined
  });
  return { runner, seen };
}

test('a running app that open -a didn’t bring forward is brought by the driver, about half a second in', async () => {
  const mac = macWithSpotify();
  assert.deepEqual(await mac.runner.openApp('Spotify'), { ok: true, text: 'Switched to Spotify' });
  assert.equal(mac.seen.opened, 1, 'open -a is asked first: it gives an app with no window a new one');
  assert.deepEqual(mac.seen.activated, [77], 'then the driver, with the process it runs as');
  assert.ok(mac.seen.looks <= 6, `in front at look ${mac.seen.looks}, not after five seconds of them`);
  assert.ok(mac.seen.logs.some((line) => /open: Spotify not in front yet, so the driver brought it$/.test(line)), mac.seen.logs.join('\n'));
});

test('one that open -a brings needs nothing more', async () => {
  const mac = macWithSpotify({ openBrings: true });
  assert.deepEqual(await mac.runner.openApp('Spotify'), { ok: true, text: 'Switched to Spotify' });
  assert.deepEqual(mac.seen.activated, []);
});

test('one that won’t come forward at all is brought twice, then said so, with what was in front logged', async () => {
  const mac = macWithSpotify({ driverBrings: false });
  assert.deepEqual(await mac.runner.openApp('Spotify'), { ok: false, text: 'Spotify didn’t come to the front.' });
  assert.deepEqual(mac.seen.activated, [77, 77]);
  assert.equal(mac.seen.looks, 33, 'the same five seconds as before');
  assert.ok(mac.seen.logs.includes('open: Spotify didn’t come to the front; in front: Google Chrome, Google Chrome over it'), mac.seen.logs.join('\n'));
});

test('one that won’t come forward says why, from what its windows are, for the plan to go by', async () => {
  const spotify = (state, more = {}) => ({ app: 'Spotify', pid: 77, title: 'Spotify', state, ...more });
  const chrome = (more = {}) => ({ app: 'Google Chrome', pid: 5, title: 'Home', state: 'front', ...more });
  const said = async (windows) => (await macWithSpotify({ driverBrings: false, windows }).runner.openApp('Spotify')).text;
  assert.equal(await said({ windows: [chrome(), spotify('minimized')] }), 'Spotify didn’t come to the front: its window is minimized.');
  assert.equal(await said({ windows: [chrome(), spotify('hidden')] }), 'Spotify didn’t come to the front: it’s hidden.');
  assert.equal(await said({ windows: [chrome(), spotify('elsewhere')] }), 'Spotify didn’t come to the front: its window is on another desktop.');
  assert.equal(await said({ windows: [chrome({ fullscreen: true }), spotify('elsewhere', { fullscreen: true })] }), 'Spotify didn’t come to the front: its window is in full screen on another desktop, and Google Chrome is in full screen in front.');
  assert.equal(await said({ windows: [chrome()] }), 'Spotify didn’t come to the front: it’s running with no window open.');
  assert.equal(await said({ windows: [chrome()], quits: true }), 'Spotify didn’t come to the front: it quit.');
  assert.equal(await said({ windows: [chrome()], unanswered: [77] }), 'Spotify didn’t come to the front: it isn’t answering.');
});

test('a cause that isn’t known is never made up', async () => {
  const said = async (windows) => (await macWithSpotify({ driverBrings: false, windows }).runner.openApp('Spotify')).text;
  assert.equal(await said(null), 'Spotify didn’t come to the front.', 'a driver with no such list');
  assert.equal(await said({ windows: [], partial: true }), 'Spotify didn’t come to the front.', 'a list cut short says nothing of what it left out');
  assert.equal(await said({ windows: [{ app: 'Spotify', pid: 77, state: 'visible' }, { app: 'Spotify', pid: 77, state: 'minimized' }] }), 'Spotify didn’t come to the front.');
});

test('an app that had to start is brought too, once it runs, when it doesn’t come forward by itself', async () => {
  const mac = macWithSpotify({ cold: true });
  assert.deepEqual(await mac.runner.openApp('Spotify'), { ok: true, text: 'Opening Spotify' });
  assert.deepEqual(mac.seen.activated, [78], 'its process is learned from the running apps');
  const never = macWithSpotify({ cold: true, startsAfterOpen: false, driverBrings: false });
  assert.deepEqual(await never.runner.openApp('Spotify'), { ok: false, text: 'Spotify didn’t come to the front.' });
  assert.deepEqual(never.seen.activated, [], 'nothing to bring while it isn’t running');
});

/** A planned run whose first step opens Spotify, and whose replan, as on 2026-12-15, goes to its website. */
async function replannedToWebsite({ missing = false } = {}) {
  const chrome = { snapshot: 1, app: { name: 'Google Chrome', pid: 5 }, window: { title: 'iOS App Control Possibilities - Google Chrome' }, elements: [{ id: 0, role: 'textfield', label: 'Address and search bar', value: 'chatgpt.com' }] };
  const executed = [];
  const player = { snapshot: 2, app: { name: 'Google Chrome', pid: 5 }, window: { title: 'Spotify – Web Player - Google Chrome' }, elements: [{ id: 0, role: 'button', label: 'Play Relax / upbeat' }] };
  const host = {
    observe: async () => ({ ok: true, snapshot: executed.includes('open_url') ? player : chrome }),
    execute: async (action) => {
      executed.push(action.action);
      if (action.action === 'open_app') return missing ? { ok: false, missing: true, detail: 'No app called “Spotify” is installed.' } : { ok: false, front: false, detail: 'Spotify didn’t come to the front.' };
      if (action.action === 'open_url') return { ok: true };
      return { ok: true };
    }
  };
  const first = { task: 'Play relax playlist', say: 'Playing your relax playlist.', steps: [{ label: 'Open Spotify', action: 'open_app', name: 'Spotify' }, { label: 'Find and play playlist', action: 'look', what: 'play my relax playlist' }] };
  const web = { task: 'Play relax playlist', say: 'Playing your relax playlist.', steps: [{ label: 'Open Spotify web', action: 'open_url', url: 'https://open.spotify.com' }] };
  let plans = 0;
  const model = async (request) => {
    if (/You plan one spoken command/.test(request.system)) return { json: plans++ === 0 ? first : web };
    // The step model, told the open failed, tries it again: it fails again, until the run is stuck on it.
    return { json: { action: { action: 'open_app', name: 'Spotify' } } };
  };
  const result = await runPlannedAgent({ goal: 'open Spotify and start my relax and chill playlist', host, model, confirm: async () => assert.fail('nothing to ask'), onStep: () => undefined, platform: 'darwin' });
  return { result, executed, plans };
}

test('an installed app that wouldn’t come forward isn’t traded for its website', async () => {
  const { result, executed, plans } = await replannedToWebsite();
  assert.equal(plans, 3, 'other ways were asked for, twice');
  assert.equal(executed.includes('open_url'), false, 'Spotify’s web player wasn’t opened');
  assert.equal(result.ok, false);
  assert.match(result.say, /Spotify wouldn’t come to the front, so I stopped\./);
});

test('an app that isn’t installed may still be done on its website', async () => {
  const { result, executed } = await replannedToWebsite({ missing: true });
  assert.ok(executed.includes('open_url'), executed.join(', '));
  assert.equal(result.ok, true, result.say);
});

test('“my” settles which of the user’s own, and a kept answer is named for what it was for', () => {
  for (const see of [false, true]) {
    const prompt = systemPrompt('darwin', { see });
    assert.match(prompt, /"My" settles which: of the user's own, the one sharing its main word \("my relax playlist": their "Relax \/ upbeat"\); ask only if several fit, or none\./);
    assert.match(prompt, /kept for that alone: "Hulu profile", "which Dad", "my relax playlist", not "which playlist"/);
    assert.match(prompt, /Open or switch apps with open_app \(an app the user named, not its website\)/);
  }
  const tools = fs.readFileSync(new URL('../desktop/src/main/mcp/tools.js', import.meta.url), 'utf8');
  assert.match(tools, /whose it is kept \("my playlist" is theirs\), and no guesses of your own added \("or the closest match"\)/, 'use_computer keeps "my" and adds no guesses');
});

test('stopped from Chrome’s side, “keep going” is about that one, never the task before it', async () => {
  for (const stopped of [{ ok: false, text: '', cancelled: true }, null]) {
    const ran = [];
    let reply = { ok: false, text: 'I couldn’t find Dad.' };
    const runner = createVoiceRunner({
      driver: { call: async (command) => (command === 'apps' ? { apps: [{ name: 'Google Chrome', pid: 5 }] } : command === 'frontmost' ? { app: { name: 'Google Chrome', pid: 5 } } : {}) },
      dispatch: async () => ({ ok: true }), canPost: () => true, onJester: () => {}, log: () => {}, run: async () => '', installed: () => [], platform: 'darwin', wait: async () => {},
      browser: { linked: async () => true, claims: async () => true, run: async (words, meant) => (ran.push(meant || words), reply) }
    });
    await runner.run('message Dad on LinkedIn that dinner is off');
    reply = stopped;
    assert.equal((await runner.run('order the usual groceries on Instacart in Chrome')).outcome, null);
    reply = { ok: true, text: 'Ordered.' };
    await runner.run('keep going');
    assert.equal(ran.at(-1), 'order the usual groceries on Instacart in Chrome');
  }
});

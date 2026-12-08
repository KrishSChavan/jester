/**
 * His brain on a server knows the Mac's own scripts and runs them there (2026-12-01: with a script in Controls that
 * opens Hulu on the user's projector, "open up Hulu on the projector" went to the computer, which offered AirPlay:
 * the server's brain had never been told the Mac's scripts, and had no run_scripts to call).
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createCloudLink, parseCloudLink } from '../desktop/src/main/cloud-link.js';
import { createRemoteHands, NO_MAC_SCRIPTS } from '../desktop/src/main/remote-hands.js';
import { createWebGateway } from '../desktop/src/main/web-gateway.js';
import { createRemoteScripts, createScripts, snapshotIn } from '../desktop/src/main/scripts.js';
import { brainPrompt, SCRIPTS_LINE } from '../desktop/src/main/brain.js';
import { toolPrompt } from '../desktop/src/main/conversation.js';

const KEY = 'cloud-scripts-test-key-0123';
const until = async (check, ms = 5000) => {
  const end = Date.now() + ms;
  while (!check()) {
    if (Date.now() > end) throw new Error('timed out');
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
};

/** A projector's folder as the user has it, its program an echo of what it's asked to do. */
function projectorFolder(t) {
  const dir = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'jester-cloud-scripts-')), 'roku projector');
  fs.mkdirSync(dir);
  fs.writeFileSync(path.join(dir, 'roku.sh'), '#!/bin/sh\necho "asked: $*" >> asked.log\necho "Opening $2."\n', { mode: 0o755 });
  fs.writeFileSync(path.join(dir, 'jester.json'), JSON.stringify({
    jester: 1, name: 'Roku', icon: 'tv', about: 'The Roku projector: turns it on and off and opens apps on it.', run: 'roku.sh',
    controls: [
      { id: 'launchhulu', kind: 'button', label: 'Hulu', args: ['launch', 'hulu'], done: 'Hulu is opening on the projector.', words: ['open hulu on the projector'] },
      { id: 'poweroff', kind: 'button', label: 'Power Off', args: ['off'], askFirst: true, words: ['turn off the projector'] }
    ]
  }));
  t.after(() => fs.rmSync(path.dirname(dir), { recursive: true, force: true }));
  return dir;
}

function macScripts(folder) {
  const store = { scripts: [{ id: 'roku', folder, menu: true }], scenes: [{ id: 'movie', name: 'movie', steps: [{ script: 'roku', control: 'launchhulu' }], askFirst: false }] };
  return createScripts({ storage: { get: async () => structuredClone(store), set: async (items) => Object.assign(store, structuredClone(items)) } });
}

/** A server (gateway + hands) and a Mac (cloud link, its own scripts), talking over a real socket. */
async function rig(t, scripts) {
  const changed = [];
  const hands = createRemoteHands({ onScriptsChanged: (change) => changed.push(change) });
  const gateway = createWebGateway({
    key: KEY,
    port: 0,
    onMessage: async () => null,
    onStorage: async () => null,
    onConnect: (client) => client.role === 'mac' && hands.join(client),
    onClose: (client) => hands.leave(client),
    onOther: (client, frame) => hands.frame(client, frame)
  });
  const port = await gateway.ready;
  const asked = [];
  const link = createCloudLink({
    link: parseCloudLink(`http://127.0.0.1:${port}/?key=${KEY}`),
    onVoice: () => undefined,
    onPlay: () => undefined,
    handsState: () => ({ running: false, asking: false, abilities: { computer: 'Mac', scripts: true } }),
    idleSeconds: () => 3,
    scripts: () => scripts.snapshot(),
    // As main.js handsAsked answers it.
    onHands: async (frame) => (asked.push(frame), frame.op === 'scripts-run' ? scripts.runChecked(frame.steps) : null)
  });
  t.after(() => {
    link.close();
    gateway.close();
  });
  await until(() => hands.connected);
  return { hands, link, asked, changed };
}

test('the Mac tells the server its scripts as it connects: his brain there sees what the Mac sees', async (t) => {
  const folder = projectorFolder(t);
  const scripts = macScripts(folder);
  await scripts.ready();
  const { hands } = await rig(t, scripts);
  const chat = hands.for('phone-chat', () => 'phone-1').scripts;
  await until(() => chat.count === 1);
  assert.equal(chat.catalog(), scripts.catalog());
  assert.match(chat.catalog(), /- roku\.launchhulu: Roku, Hulu/);
  assert.match(chat.catalog(), /- roku\.poweroff: Roku, Power Off \(asks the user first\)/);
  assert.match(chat.catalog(), /- scene\.movie: the movie scene: Roku: Hulu/);
  assert.deepEqual(chat.prompt(), scripts.prompt());
  // The model's choice is checked here as on the Mac, "Ask first" and all, and the Mac's words match here too.
  assert.deepEqual(chat.fromModel([{ id: 'roku.launchhulu' }, { id: 'roku.nothing' }]), { steps: [{ script: 'roku', control: 'launchhulu' }], problems: ['Roku has no control called “nothing”.'] });
  assert.equal(chat.asksFirst([{ script: 'roku', control: 'poweroff' }]), true);
  assert.equal(chat.label([{ script: 'roku', control: 'poweroff' }]), 'Roku: Power Off');
  assert.deepEqual(chat.match('open Hulu on the projector'), { steps: [{ script: 'roku', control: 'launchhulu' }] });
  assert.equal(chat.mentions('is the projector on'), true);
  // And the timed runs, which are no chat's, see them too.
  assert.equal(hands.userScripts.count, 1);
  assert.equal(typeof hands.scripts, 'function', 'Controls on his website is still asked through it');
});

test('a run his brain chooses is done on the Mac, checked there again, and how it went comes back', async (t) => {
  const folder = projectorFolder(t);
  const scripts = macScripts(folder);
  await scripts.ready();
  const { hands, asked } = await rig(t, scripts);
  const chat = hands.for('mac-chat', () => '').scripts;
  await until(() => chat.count === 1);
  const outcome = await chat.runAll(chat.fromModel([{ id: 'roku.launchhulu' }]).steps);
  assert.deepEqual(outcome, { ok: true, text: 'Hulu is opening on the projector.' });
  assert.equal(fs.readFileSync(path.join(folder, 'asked.log'), 'utf8'), 'asked: launch hulu\n');
  assert.deepEqual(asked.at(-1), { t: 'hands', id: asked.at(-1).id, op: 'scripts-run', steps: [{ script: 'roku', control: 'launchhulu' }] });
  // A scene by its id.
  assert.equal((await chat.runAll([{ scene: 'movie' }])).text, 'movie, done.');
  // What the server sends is never more than a step: anything else is checked away on the Mac.
  assert.deepEqual(await scripts.runChecked([{ script: 'roku', control: 'launchhulu', args: ['rm', '-rf'] }]), { ok: true, text: 'Hulu is opening on the projector.' });
  assert.equal(fs.readFileSync(path.join(folder, 'asked.log'), 'utf8').trim().split('\n').at(-1), 'asked: launch hulu');
  assert.deepEqual(await scripts.runChecked([{ script: 'lights', control: 'off' }, 'rm -rf /']), { ok: false, text: 'None of that is in Controls on this Mac any more.' });
});

test('when the Mac’s scripts change, the server knows at once; with the Mac gone, their list is kept but none run', async (t) => {
  const folder = projectorFolder(t);
  const scripts = macScripts(folder);
  await scripts.ready();
  const { hands, link, changed } = await rig(t, scripts);
  const chat = hands.for('chat', () => '').scripts;
  await until(() => chat.count === 1);
  // A control added to its jester.json, read again by the Mac and sent on its next change.
  const manifest = JSON.parse(fs.readFileSync(path.join(folder, 'jester.json'), 'utf8'));
  manifest.controls.push({ id: 'launchnetflix', kind: 'button', label: 'Netflix', args: ['launch', 'netflix'] });
  fs.writeFileSync(path.join(folder, 'jester.json'), JSON.stringify(manifest));
  fs.utimesSync(path.join(folder, 'jester.json'), new Date(), new Date(Date.now() + 5000));
  link.scriptsChanged({ script: 'roku' });
  await until(() => /roku\.launchnetflix/.test(chat.catalog()));
  assert.ok(changed.some((change) => change.script === 'roku'), 'Controls on his website reads them again too');
  link.close();
  await until(() => !hands.connected);
  // The last Mac's list stays, so "turn off the lights" still goes to its scripts and is offered for when it's back
  // (connections.js, 2026-12-08); nothing can run without it.
  assert.equal(chat.count, 1);
  assert.match(chat.catalog(), /roku\.launchnetflix/);
  assert.ok(hands.away?.since > 0, 'the Mac that went is known, and since when');
  assert.equal(hands.away.scripts.blocks.length, 1);
  assert.deepEqual(await chat.runAll([{ script: 'roku', control: 'launchhulu' }]), { ok: false, text: NO_MAC_SCRIPTS });
});

test('what a Mac sends is checked as any jester.json is: a bad id, a manifest that can’t run, junk, all left out', () => {
  const good = { name: 'Roku', run: 'roku.py', controls: [{ kind: 'button', label: 'Hulu', args: ['launch', 'hulu'], words: ['open hulu on the projector'] }] };
  const read = snapshotIn({
    blocks: [
      { id: 'roku', manifest: good, state: { summary: 'On, Hulu', say: 'It’s on, with Hulu open.', ago: 60000 } },
      { id: 'roku', manifest: good },
      { id: '../evil', manifest: good },
      { id: 'evil', manifest: { name: 'Evil', run: '/bin/rm', controls: [{ kind: 'button', label: 'Go', args: ['-rf', '/'] }] } },
      { id: 'junk', manifest: 'not one' },
      null
    ],
    scenes: [{ id: 'movie', name: 'movie', steps: [{ script: 'roku', control: 'hulu', extra: 'x' }, { nope: true }] }, { id: 'empty', name: 'empty', steps: [] }, 'junk']
  }, 1_000_000);
  assert.deepEqual(read.blocks.map((block) => block.id), ['roku']);
  assert.equal(read.blocks[0].manifest.run, 'roku.py');
  assert.deepEqual(read.blocks[0].state, { summary: 'On, Hulu', say: 'It’s on, with Hulu open.', values: {}, where: '', by: {}, at: 940_000 });
  assert.deepEqual(read.scenes, [{ id: 'movie', name: 'movie', askFirst: false, steps: [{ script: 'roku', control: 'hulu' }] }]);
  assert.equal(snapshotIn(null), null);
  assert.equal(snapshotIn([]), null);
  // What's on, read a minute ago on the Mac, is a line for his brackets here; read long ago, it isn't.
  const remote = createRemoteScripts({ snapshot: () => read, run: async () => ({ ok: true, text: '' }), now: () => 1_000_000 });
  assert.equal(remote.stateLines(), 'What the user\'s scripts said is on:\nRoku: On, Hulu, 1 minute ago.');
  const old = snapshotIn({ blocks: [{ id: 'roku', manifest: good, state: { summary: 'On', ago: 60 * 60 * 1000 } }] }, 1_000_000);
  assert.equal(createRemoteScripts({ snapshot: () => old, run: async () => ({}), now: () => 1_000_000 }).stateLines(), '');
});

test('his brain is told to run a script for what it works, and to ask, once, where both it and the computer could', () => {
  const prompt = brainPrompt({ facts: 'F', known: 'K', live: 'L', bracketed: 'B', abilities: 'A', scripts: '- roku.launchhulu: Roku, Hulu' });
  assert.ok(prompt.includes(`${SCRIPTS_LINE}\n- roku.launchhulu: Roku, Hulu`));
  assert.match(SCRIPTS_LINE, /never with use_computer or use_browser, which can't reach what they work/);
  assert.match(SCRIPTS_LINE, /don't pick: ask with ask_user whether they mean the computer or that, with "about" set/);
  assert.doesNotMatch(brainPrompt({ facts: 'F', known: 'K', live: 'L', bracketed: 'B', abilities: 'A' }), /run_scripts/);
  // As the conversation gives it, from the scripts it has: on a server, the Mac's.
  const remote = createRemoteScripts({ snapshot: () => snapshotIn({ blocks: [{ id: 'roku', manifest: { name: 'Roku', about: 'The projector.', run: 'roku.py', controls: [{ kind: 'button', label: 'Hulu', args: ['launch', 'hulu'] }] } }] }), run: async () => ({}) });
  assert.match(toolPrompt(new Date('2026-12-01T22:00:00'), [], { scripts: remote.prompt() }), /Roku: The projector\.\n- roku\.hulu: Roku, Hulu/);
});

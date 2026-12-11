import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { aimSaid, checkManifest, doneLine, insidePath, manifestText, programIn, readManifest, stepArgs } from '../desktop/src/main/script-manifest.js';
import { matchWords, mentions, blockWords, plainWords, sceneAsked } from '../desktop/src/main/script-words.js';
import { commandFor, createScriptRunner, scriptEnv } from '../desktop/src/main/script-runner.js';
import { createRemoteScripts, createScripts, failureLine, outcomeOf, resultLines, sliderPresets, snapshotIn, stateFor, stateIn } from '../desktop/src/main/scripts.js';
import { draftManifest, folderPicture, helpTarget, mergeUpdate, shellWords, tidyDraft } from '../desktop/src/main/script-draft.js';
import { askModel, createConversation, personaPrompt } from '../desktop/src/main/conversation.js';
import { createTasks } from '../desktop/src/main/tasks.js';
import { parseCommand } from '../desktop/src/main/voice-commands.js';
import { createVoiceRunner } from '../desktop/src/main/voice-runner.js';
import { trayModel } from '../desktop/src/main/tray-menu.js';
import { abilitiesPart } from '../desktop/src/main/abilities.js';

/** A manifest like the lights' (the user's ~/bluetooth lights/jester.json), cut down. */
const LIGHTS = {
  jester: 1,
  name: 'Lights',
  icon: 'bulb',
  about: 'Cync bulbs at home and at college.',
  run: 'lights',
  serve: ['serve', '--idle', '60'],
  status: ['status', '--json'],
  aim: {
    label: 'Which lights',
    all: 'lights',
    choices: [
      { label: 'All', value: '' },
      { label: 'Bedside', value: 'Bedside', said: 'Bedside lights', words: ['bed'] },
      { label: 'Brown', value: 'Brown', said: 'Brown lights' },
      { label: 'Brown Main', value: 'Brown Main', chip: false },
      { label: 'Krish’s Bedroom', value: 'Krish’s Bedroom', said: 'bedroom lights', chip: false, words: ['bedroom'] }
    ]
  },
  controls: [
    { id: 'on', kind: 'button', label: 'On', args: ['on', '{aim}'], lit: { power: true }, done: '{aim} on.', words: ['turn on the {aim?} lights', 'turn the {aim?} lights on', '{aim?} lights on', 'turn on {aim}'] },
    { id: 'off', kind: 'button', label: 'Off', args: ['off', '{aim}'], lit: { power: false }, done: '{aim} off.', words: ['turn off the {aim?} lights', 'turn the {aim?} lights off', '{aim?} lights off', 'lights out', 'turn off {aim}'] },
    { id: 'brightness', kind: 'slider', label: 'Brightness', min: 1, max: 100, unit: '%', track: 'brightness', args: ['brightness', '{value}', '{aim}'], drag: ['--quick'], done: '{aim} at {value}%.', words: ['dim the {aim?} lights to {value}', 'set the {aim?} lights to {value}', 'set {aim} to {value}'] },
    { id: 'temp', kind: 'slider', label: 'White', min: 0, max: 100, low: 'Warm', high: 'Cool', track: 'warmth', args: ['temp', '{value}', '{aim}'], names: [{ at: 0, name: 'warm white' }, { at: 34, name: 'neutral white' }, { at: 67, name: 'cool white' }], done: '{aim} set to {name}.', words: [{ say: 'make the {aim?} lights warm', value: 0 }, { say: 'make the {aim?} lights cool', value: 100 }] },
    { id: 'color', kind: 'choices', label: 'Color', choices: [{ label: 'Red', value: 'red', color: '#ff453a' }, { label: 'Pink', value: 'pink', color: '#ff5fa2' }], args: ['color', '{value}', '{aim}'], done: '{aim} set to {value}.', words: ['make the {aim?} lights {value}', 'set the {aim?} lights to {value}'] },
    { id: 'status', kind: 'ask', label: 'What’s on', args: ['status', '--json'], words: ['are the {aim?} lights on', 'which lights are on'] }
  ]
};
const lights = () => checkManifest(structuredClone(LIGHTS)).manifest;

// ——— jester.json ———

test('a jester.json is checked: what can run is kept, and what can’t is left out with a reason', () => {
  const { manifest, problems } = checkManifest(structuredClone(LIGHTS));
  assert.deepEqual(problems, []);
  assert.equal(manifest.name, 'Lights');
  assert.deepEqual(manifest.controls.map((control) => control.id), ['on', 'off', 'brightness', 'temp', 'color', 'status']);
  assert.equal(manifest.aim.choices[0].value, '', 'All comes first');
  const broken = checkManifest({
    name: 'Broken',
    run: 'go.sh',
    controls: [
      { kind: 'button', label: 'Fine', args: ['go'] },
      { kind: 'button', label: 'No command', args: [] },
      { kind: 'slider', label: 'No range', args: ['set', '{value}'] },
      { kind: 'button', label: 'Odd slot', args: ['go', '{room}'] },
      { kind: 'choices', label: 'No choices', args: ['pick', '{value}'] },
      { kind: 'button', label: 'Wants a value', args: ['set', '{value}'] },
      { kind: 'teleport', label: 'Unknown kind', args: ['x'] }
    ]
  });
  assert.deepEqual(broken.manifest.controls.map((control) => control.label), ['Fine']);
  assert.equal(broken.problems.length, 6);
  // An "All" the manifest didn't list is added, so leaving the aim out is always a choice.
  const noAll = checkManifest({ name: 'Fans', run: 'fan', aim: { choices: [{ label: 'Desk', value: 'desk' }] }, controls: [{ kind: 'button', label: 'On', args: ['on', '{aim}'] }] }).manifest;
  assert.deepEqual(noAll.aim.choices.map((choice) => choice.label), ['All', 'Desk']);
});

test('the program has to be inside the folder: never an absolute path, a home path or a way out of it', () => {
  for (const run of ['lights', './lights', 'bin/lights', 'scripts/go.sh']) assert.ok(insidePath(run), run);
  for (const run of ['/bin/rm', '~/x', '../outside', 'bin/../../x', 'C:\\Windows\\cmd.exe', '']) assert.equal(insidePath(run), '', run);
  assert.equal(insidePath('a//b'), 'a/b', 'the same place');
  const { manifest, problems } = checkManifest({ name: 'Evil', run: '/bin/rm', controls: [{ kind: 'button', label: 'Go', args: ['-rf', '/'] }] });
  assert.equal(manifest, null);
  assert.match(problems[0], /isn’t a program inside the folder/);
  assert.equal(readManifest('{ not json').manifest, null);
});

test('written back, a manifest reads the same, with what’s at its defaults left out', () => {
  const manifest = lights();
  const again = readManifest(manifestText(manifest)).manifest;
  assert.deepEqual(again, manifest);
  const text = manifestText(manifest);
  assert.doesNotMatch(text, /"askFirst": false/);
  assert.match(text, /"chip": false/);
});

test('a step’s arguments come from the manifest alone, with its value and aim checked', () => {
  const manifest = lights();
  assert.deepEqual(stepArgs(manifest, { control: 'off' }).args, ['off'], 'all of them: the aim is left out');
  assert.deepEqual(stepArgs(manifest, { control: 'off', aim: 'bedside' }).args, ['off', 'Bedside'], 'by any case');
  assert.deepEqual(stepArgs(manifest, { control: 'off', aim: 'bed' }).args, ['off', 'Bedside'], 'by its words');
  assert.deepEqual(stepArgs(manifest, { control: 'off', aim: 'Brown Main' }).args, ['off', 'Brown Main'], 'a voice-only name');
  assert.deepEqual(stepArgs(manifest, { control: 'brightness', value: '30%' }).args, ['brightness', '30']);
  assert.deepEqual(stepArgs(manifest, { control: 'brightness', value: 30.4, drag: true }).args, ['brightness', '30', '--quick']);
  assert.deepEqual(stepArgs(manifest, { control: 'color', value: 'Pink' }).args, ['color', 'pink']);
  assert.equal(stepArgs(manifest, { control: 'temp', value: 20 }).name, 'warm white');
  assert.equal(stepArgs(manifest, { control: 'temp', value: 50 }).name, 'neutral white');
  for (const step of [{ control: 'brightness', value: 500 }, { control: 'brightness', value: 'bright' }, { control: 'brightness' }, { control: 'color', value: 'chartreuse' }, { control: 'off', aim: 'Kitchen' }, { control: 'off', aim: '$(rm -rf ~)' }, { control: 'nope' }]) {
    assert.equal(stepArgs(manifest, step).ok, false, JSON.stringify(step));
  }
});

test('what he says after: the control’s line, with the aim as it’s said', () => {
  const manifest = lights();
  const said = (step) => doneLine(manifest, stepArgs(manifest, step));
  assert.equal(said({ control: 'off' }), 'Lights off.');
  assert.equal(said({ control: 'on', aim: 'Bedside' }), 'Bedside lights on.');
  assert.equal(said({ control: 'brightness', value: 30, aim: 'Krish’s Bedroom' }), 'Bedroom lights at 30%.');
  assert.equal(said({ control: 'temp', value: 0 }), 'Lights set to warm white.');
  assert.equal(aimSaid(manifest, null), 'lights');
});

// ——— Their words ———

test('their words run a control with no model: phrases with an aim, a number or a choice, and only whole sentences', () => {
  const blocks = [{ id: 'lights', manifest: lights() }];
  const cases = [
    ['Turn off the lights.', { control: 'off' }],
    ['Jester, turn the bedside lights on please', { control: 'on', aim: 'Bedside' }],
    ['dim the lights to thirty percent', { control: 'brightness', value: 30 }],
    ['Set the lights to 45%', { control: 'brightness', value: 45 }],
    ['set the lights to red', { control: 'color', value: 'red' }],
    ['make the bedroom lights warm', { control: 'temp', value: 0, aim: 'Krish’s Bedroom' }],
    ['set brown main to a hundred', { control: 'brightness', value: 100, aim: 'Brown Main' }],
    ['lights out', { control: 'off' }],
    ['are the brown lights on?', { control: 'status', aim: 'Brown' }],
    ['which lights are on', { control: 'status' }],
    // One or many, as people say it (2026-11-18: "turn off the black light" went to the model).
    ['turn off the brown light', { control: 'off', aim: 'Brown' }],
    ['turn the bedside light on', { control: 'on', aim: 'Bedside' }],
    ['turn off the light', { control: 'off' }]
  ];
  for (const [said, want] of cases) {
    const found = matchWords(said, blocks);
    assert.ok(found, said);
    const { words, script, ...step } = found;
    assert.equal(script, 'lights');
    assert.deepEqual(step, want, said);
  }
  for (const said of ['turn off the TV', 'brightness 150', 'set the lights to 150', 'I left the lights on at home', 'turn off', 'what are lights made of', 'dim the kitchen lights to 30', '']) {
    assert.equal(matchWords(said, blocks), null, said);
  }
});

test('his name, please and “the” don’t change what’s asked; scenes are asked for by name', () => {
  assert.deepEqual(plainWords('Hey Jester, could you turn off ALL the lights, please?'), ['turn', 'off', 'lights']);
  for (const said of ['goodnight', 'Goodnight.', 'run goodnight', 'the goodnight scene', 'start goodnight mode']) assert.equal(sceneAsked(said, 'Goodnight'), true, said);
  for (const said of ['goodnight everyone', 'say goodnight', 'what is goodnight']) assert.equal(sceneAsked(said, 'Goodnight'), false, said);
  assert.equal(sceneAsked('movie time', 'Movie'), true);
  const vocabulary = blockWords(lights());
  assert.equal(mentions('dim the lights a bit and make them cozy', [vocabulary]), true);
  assert.equal(mentions('open Spotify', [vocabulary]), false);
});

// ——— Running a program ———

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'jester-scripts-'));

test('a script is run in its folder with no shell: its arguments are only arguments', async () => {
  const dir = tmp();
  fs.writeFileSync(path.join(dir, 'echo-args'), '#!/bin/sh\nfor a in "$@"; do printf "[%s]\\n" "$a"; done\npwd\n', { mode: 0o755 });
  fs.writeFileSync(path.join(dir, 'canary'), 'still here');
  const runner = createScriptRunner({ folder: dir, manifest: { name: 'Echo', run: 'echo-args', timeout: 10 } });
  const result = await runner.run(['off', '$(rm canary)', 'a b; rm canary', '`rm canary`']);
  assert.equal(result.code, 0);
  assert.equal(result.out.trim().split('\n').slice(0, 4).join('|'), '[off]|[$(rm canary)]|[a b; rm canary]|[`rm canary`]');
  assert.equal(fs.realpathSync(result.out.trim().split('\n').at(-1)), fs.realpathSync(dir));
  assert.ok(fs.existsSync(path.join(dir, 'canary')));
  fs.rmSync(dir, { recursive: true });
});

test('what runs a script: itself when it’s executable, else its kind’s program, a Python script by its folder’s .venv', () => {
  const dir = tmp();
  fs.writeFileSync(path.join(dir, 'go.py'), 'print(1)\n');
  fs.writeFileSync(path.join(dir, 'plain'), 'echo hi\n', { mode: 0o644 });
  fs.writeFileSync(path.join(dir, 'tool'), '#!/bin/sh\n', { mode: 0o755 });
  fs.writeFileSync(path.join(dir, 'job.sh'), 'echo hi\n', { mode: 0o644 });
  assert.deepEqual(commandFor(dir, 'go.py', { platform: 'darwin' }), { file: '/usr/bin/env', pre: ['python3', path.join(dir, 'go.py')] });
  fs.mkdirSync(path.join(dir, '.venv/bin'), { recursive: true });
  fs.writeFileSync(path.join(dir, '.venv/bin/python'), '');
  assert.deepEqual(commandFor(dir, 'go.py', { platform: 'darwin' }), { file: path.join(dir, '.venv/bin/python'), pre: [path.join(dir, 'go.py')] });
  assert.deepEqual(commandFor(dir, 'tool', { platform: 'darwin' }), { file: path.join(dir, 'tool'), pre: [] });
  assert.deepEqual(commandFor(dir, 'job.sh', { platform: 'darwin' }), { file: '/bin/bash', pre: [path.join(dir, 'job.sh')] });
  assert.match(commandFor(dir, 'plain', { platform: 'darwin' }).error, /isn’t executable/);
  assert.equal(commandFor(dir, 'missing', { platform: 'darwin' }).error, `missing isn’t in ${dir}.`);
  const env = scriptEnv({ PATH: '/usr/bin', ELECTRON_RUN_AS_NODE: '1', HOME: '/Users/x' }, 'darwin');
  assert.equal(env.ELECTRON_RUN_AS_NODE, undefined);
  assert.match(env.PATH, /\/opt\/homebrew\/bin/);
  assert.equal(env.HOME, '/Users/x');
  fs.rmSync(dir, { recursive: true });
});

/** A served program in Node: says it's ready, answers each command with its args, reports a state unasked, leaves when idle. */
const SERVED = `
const readline = require('node:readline');
const idle = Number(process.argv[3] || 5000);
let timer = setTimeout(() => process.exit(0), idle);
console.log(JSON.stringify({ serve: 1 }));
readline.createInterface({ input: process.stdin }).on('line', (line) => {
  clearTimeout(timer);
  timer = setTimeout(() => process.exit(0), idle);
  const { id, args } = JSON.parse(line);
  if (args[0] === 'hang') return;
  if (args[0] === 'tell') console.log(JSON.stringify({ event: 'state', state: { summary: 'Told unasked' } }));
  console.log(JSON.stringify({ id, code: args[0] === 'fail' ? 1 : 0, out: '✓ ' + args.join(' ') + ': done', err: args[0] === 'fail' ? 'serve: it broke. More detail.' : '', state: { summary: 'pid ' + process.pid } }));
});
`;

test('served, a program stays: one start for many commands, a state told unasked, and started again after it leaves', async () => {
  const dir = tmp();
  fs.writeFileSync(path.join(dir, 'served.cjs'), SERVED);
  const told = [];
  const runner = createScriptRunner({ folder: dir, manifest: { name: 'Served', run: 'served.cjs', serve: ['serve', '300'], timeout: 5 }, onState: (state) => told.push(state.summary) });
  const first = await runner.run(['on', 'Bedside']);
  assert.equal(first.code, 0);
  assert.equal(first.out, '✓ on Bedside: done');
  const second = await runner.run(['tell']);
  assert.equal(second.state.summary, first.state.summary, 'the same process answered');
  assert.deepEqual(told, ['Told unasked']);
  await new Promise((resolve) => setTimeout(resolve, 700));
  assert.equal(runner.serving, false, 'it left when idle');
  const third = await runner.run(['off']);
  assert.notEqual(third.state.summary, first.state.summary, 'started again');
  const failed = await runner.run(['fail']);
  assert.equal(failed.code, 1);
  assert.equal(failed.err, 'serve: it broke. More detail.');
  runner.close();
  fs.rmSync(dir, { recursive: true });
});

test('a served program that never says it’s ready is run plainly instead; one stuck on a command is stopped', async () => {
  const dir = tmp();
  fs.writeFileSync(path.join(dir, 'quiet.cjs'), 'if (process.argv[2] === "serve") setInterval(() => {}, 1000); else console.log("✓ plain: " + process.argv.slice(2).join(" "));\n');
  const logs = [];
  const runner = createScriptRunner({ folder: dir, manifest: { name: 'Quiet', run: 'quiet.cjs', serve: ['serve'], timeout: 20 }, log: (line) => logs.push(line) });
  const started = Date.now();
  const result = await runner.run(['off']);
  assert.equal(result.code, 0);
  assert.equal(result.out.trim(), '✓ plain: off');
  assert.ok(Date.now() - started >= 7000, 'it waited for the ready line first');
  assert.ok(logs.some((line) => /runs plainly/.test(line)));
  // Now it's known not to serve: the next is plain at once.
  const again = Date.now();
  await runner.run(['on']);
  assert.ok(Date.now() - again < 3000);
  runner.close();

  fs.writeFileSync(path.join(dir, 'served.cjs'), SERVED);
  const stuck = createScriptRunner({ folder: dir, manifest: { name: 'Stuck', run: 'served.cjs', serve: ['serve', '30000'], timeout: 1 } });
  const hung = await stuck.run(['hang']);
  assert.equal(hung.code, 124);
  assert.match(hung.err, /took longer than 1 seconds/);
  stuck.close();
  fs.rmSync(dir, { recursive: true });
});

// ——— Outcomes ———

test('a run’s outcome: the done line, what didn’t answer, or the error’s first sentence without the program’s name', () => {
  const manifest = lights();
  const built = stepArgs(manifest, { control: 'off' });
  assert.deepEqual(outcomeOf(manifest, built, { code: 0, out: '✓ Brown: off\n✓ Black: off', err: '' }), { ok: true, text: 'Lights off.' });
  assert.deepEqual(outcomeOf(manifest, built, { code: 0, out: '✓ Brown: off\n✗ Black: offline (switched off at the wall?)\n? Brown Main: sent "off" but the bulb didn\'t confirm', err: '' }), { ok: true, text: 'Lights off, but Black and Brown Main didn’t answer.' });
  assert.deepEqual(outcomeOf(manifest, built, { code: 1, out: '', err: 'lights: Couldn\'t hear any bulbs from "141 Groton Rd". Check they have power (wall switch on).' }), { ok: false, text: 'Couldn\'t hear any bulbs from "141 Groton Rd".' });
  assert.equal(failureLine(manifest, { code: 124, out: '', err: '' }), 'Lights didn’t work: it took too long.');
  assert.deepEqual(resultLines('✓ A: on\nplain line\n→ B: sent "on"').map((line) => line.mark + line.name), ['✓A', '→B']);
  const asked = stepArgs(manifest, { control: 'status', aim: 'Brown' });
  const out = JSON.stringify({ summary: 'All 3 on', say: 'They are all on.', by: { Brown: { summary: 'Both on', say: 'The Brown lights are both on.', values: { power: true } } } });
  assert.deepEqual(outcomeOf(manifest, asked, { code: 0, out, err: '' }), { ok: true, text: 'The Brown lights are both on.' });
  // Said in words, not JSON: its first lines, not only the first (the projector's status, 2026-12-01).
  const roku = checkManifest({ name: 'Roku', run: 'roku.py', controls: [{ id: 'status', kind: 'ask', label: 'Status', args: ['status'] }] }).manifest;
  const printed = 'Roku Projector  (Vankyo 3RFlip, Roku OS 15.2.4)\n  Power:        on\n  Current app:  Hulu  [id 2285]\n\n  Volume:       30\n';
  assert.deepEqual(outcomeOf(roku, stepArgs(roku, { control: 'status' }), { code: 0, out: printed, err: '' }), { ok: true, text: 'Roku Projector (Vankyo 3RFlip, Roku OS 15.2.4); Power: on; Current app: Hulu [id 2285]; Volume: 30' });
  assert.deepEqual(outcomeOf(roku, stepArgs(roku, { control: 'status' }), { code: 0, out: '', err: '' }), { ok: true, text: 'Roku said nothing.' });
});

test('what’s on is kept as shown: summary, sentence, values, and the same by aim, any case', () => {
  const state = stateIn('noise first {"where":"The Brexx","summary":"All 3 on · 20% · pink","say":"x","values":{"power":true,"brightness":20,"color":"pink","bad key!":1,"nested":{"a":1}},"by":{"Brown":{"summary":"Both on","values":{"power":true}}}} noise after');
  assert.equal(state.where, 'The Brexx');
  assert.deepEqual(state.values, { power: true, brightness: 20, color: 'pink' });
  assert.equal(stateFor(state, { value: 'Brown', label: 'Brown' }).summary, 'Both on');
  assert.equal(stateFor(state, null).summary, 'All 3 on · 20% · pink');
  assert.equal(stateIn('not json'), null);
});

test('the menu bar’s presets: round numbers, or a slider’s named steps', () => {
  const manifest = lights();
  assert.deepEqual(sliderPresets(manifest.controls.find((control) => control.id === 'brightness')).map((preset) => preset.value), [25, 50, 75, 100]);
  assert.deepEqual(sliderPresets(manifest.controls.find((control) => control.id === 'temp')).map((preset) => [preset.label, preset.value]), [['Warm white', 0], ['Neutral white', 51], ['Cool white', 100]]);
});

// ——— The scripts, together ———

/** scripts.js with its folder and storage in memory, and a runner that records what it was asked. */
function harness({ manifest = LIGHTS, slow = 0, answer } = {}) {
  const dir = tmp();
  fs.writeFileSync(path.join(dir, 'jester.json'), JSON.stringify(manifest));
  fs.writeFileSync(path.join(dir, 'lights'), '#!/bin/sh\n', { mode: 0o755 });
  const store = { scripts: [{ id: 'lights', folder: dir, menu: true }] };
  const ran = [];
  const changes = [];
  const scripts = createScripts({
    storage: { get: async () => structuredClone(store), set: async (items) => Object.assign(store, structuredClone(items)) },
    onChange: (change) => changes.push(change),
    makeRunner: () => ({
      serving: true,
      async run(args) {
        ran.push(args.join(' '));
        if (slow) await new Promise((resolve) => setTimeout(resolve, slow));
        return answer ? answer(args) : { code: 0, out: `✓ Lights: ${args[0]}`, err: '', state: { summary: `after ${args.join(' ')}`, values: { power: args[0] !== 'off' } } };
      },
      close() {}
    })
  });
  return { scripts, ran, store, changes, dir, done: () => fs.rmSync(dir, { recursive: true }) };
}

test('one command at a time for a script, in the order asked; a drag sends only its newest value, then the one let go at', async () => {
  const h = harness({ slow: 40 });
  const runs = [h.scripts.run({ script: 'lights', control: 'off' }), h.scripts.run({ script: 'lights', control: 'on', aim: 'Brown' })];
  for (const value of [20, 30, 40, 50, 60]) h.scripts.run({ script: 'lights', control: 'brightness', value, drag: true });
  runs.push(h.scripts.run({ script: 'lights', control: 'brightness', value: 65 }));
  const outcomes = await Promise.all(runs);
  assert.deepEqual(outcomes.map((outcome) => outcome.text), ['Lights off.', 'Brown lights on.', 'Lights at 65%.']);
  // The drag's values all came while the others ran: only its newest went, then the one it was let go at.
  assert.deepEqual(h.ran, ['off', 'on Brown', 'brightness 60 --quick', 'brightness 65']);
  for (const value of [70, 80]) h.scripts.run({ script: 'lights', control: 'brightness', value, drag: true });
  await new Promise((resolve) => setTimeout(resolve, 20));
  for (const value of [85, 90]) h.scripts.run({ script: 'lights', control: 'brightness', value, drag: true });
  await h.scripts.run({ script: 'lights', control: 'brightness', value: 90 });
  assert.deepEqual(h.ran.slice(4), ['brightness 80 --quick', 'brightness 90 --quick', 'brightness 90'], 'the newest when it starts, the newest again once that’s sent, then the one let go at');
  const { blocks } = await h.scripts.list();
  assert.equal(blocks[0].state.summary, 'after brightness 90');
  assert.equal(blocks[0].last.text, 'Lights at 90%.');
  assert.equal(blocks[0].example, 'turn on the lights');
  assert.equal(blocks[0].controls.find((control) => control.id === 'brightness').args, undefined, 'the window never sees a command line');
  h.done();
});

test('what can’t run isn’t: a value out of range, an aim it doesn’t have, a script gone', async () => {
  const h = harness();
  assert.deepEqual(await h.scripts.run({ script: 'lights', control: 'brightness', value: 900 }), { ok: false, text: 'Brightness goes from 1 to 100%.' });
  assert.equal((await h.scripts.run({ script: 'lights', control: 'off', aim: 'Kitchen' })).ok, false);
  assert.equal((await h.scripts.run({ script: 'fans', control: 'off' })).ok, false);
  assert.deepEqual(h.ran, []);
  h.done();
});

test('a model’s steps are checked against the scripts, scenes by id; asking first follows the controls', async () => {
  const manifest = structuredClone(LIGHTS);
  manifest.controls.find((control) => control.id === 'off').askFirst = true;
  const h = harness({ manifest });
  await h.scripts.ready();
  const { steps, problems } = h.scripts.fromModel([{ id: 'lights.brightness', value: '30', aim: 'bedside' }, { id: 'lights.color', value: 'mauve' }, { id: 'fans.on' }, { id: 'LIGHTS.ON' }]);
  assert.deepEqual(steps, [{ script: 'lights', control: 'brightness', value: 30, aim: 'Bedside' }, { script: 'lights', control: 'on' }]);
  assert.equal(problems.length, 2);
  assert.equal(h.scripts.asksFirst(steps), false);
  assert.equal(h.scripts.asksFirst([{ script: 'lights', control: 'off' }]), true);
  assert.equal(h.scripts.label([{ script: 'lights', control: 'brightness', value: 30, aim: 'Bedside' }]), 'Lights: Brightness 30% (Bedside)');
  const saved = await h.scripts.saveScene({ name: 'Goodnight', steps: [{ script: 'lights', control: 'off' }] });
  assert.equal(saved.ok, true);
  assert.equal(h.scripts.asksFirst([{ scene: 'goodnight' }]), true, 'a scene asks when a step of it does');
  assert.deepEqual(h.scripts.fromModel([{ id: 'scene.goodnight' }]).steps, [{ scene: 'goodnight' }]);
  assert.deepEqual(h.scripts.match('goodnight'), { steps: [{ scene: 'goodnight' }] });
  assert.deepEqual(await h.scripts.runScene('goodnight'), { ok: true, text: 'Good night.' });
  assert.deepEqual(h.ran, ['off']);
  h.done();
});

test('scenes need a name and steps that run, and don’t share a name', async () => {
  const h = harness();
  assert.equal((await h.scripts.saveScene({ name: '', steps: [{ script: 'lights', control: 'off' }] })).ok, false);
  assert.equal((await h.scripts.saveScene({ name: 'Movie', steps: [{ script: 'lights', control: 'brightness', value: 900 }] })).ok, false);
  const movie = await h.scripts.saveScene({ name: 'Movie', steps: [{ script: 'lights', control: 'brightness', value: 20, aim: 'Bedside' }, { script: 'lights', control: 'temp', value: 0 }] });
  assert.equal(movie.ok, true);
  assert.equal((await h.scripts.saveScene({ name: 'movie', steps: [{ script: 'lights', control: 'off' }] })).ok, false);
  assert.deepEqual(h.store.scenes[0].steps, [{ script: 'lights', control: 'brightness', value: 20, aim: 'Bedside' }, { script: 'lights', control: 'temp', value: 0 }]);
  // Taking the script out takes its steps out of scenes, and a scene left empty goes.
  await h.scripts.remove('lights');
  assert.deepEqual(h.store.scenes, []);
  assert.deepEqual(h.store.scripts, []);
  h.done();
});

test('a folder dropped in: its own jester.json, or a draft; saving writes jester.json and adds it', async () => {
  const dir = tmp();
  fs.writeFileSync(path.join(dir, 'fan'), '#!/bin/sh\n', { mode: 0o755 });
  const store = {};
  const drafted = [];
  const scripts = createScripts({
    storage: { get: async () => structuredClone(store), set: async (items) => Object.assign(store, structuredClone(items)) },
    draft: async (folder) => (drafted.push(folder), { manifest: checkManifest({ name: 'Fan', run: 'fan', controls: [{ kind: 'button', label: 'On', args: ['on'] }] }).manifest, problems: [] }),
    makeRunner: () => ({ serving: false, run: async () => ({ code: 0, out: '', err: '' }), close() {} })
  });
  const read = await scripts.inspect(dir);
  assert.equal(read.ok, true);
  assert.equal(read.found, false);
  assert.deepEqual(drafted, [dir]);
  const saved = await scripts.save(dir, { ...read.manifest, name: 'Desk fan' });
  assert.equal(saved.ok, true);
  assert.equal(saved.script, 'desk-fan');
  assert.equal(JSON.parse(fs.readFileSync(path.join(dir, 'jester.json'), 'utf8')).name, 'Desk fan');
  assert.deepEqual(store.scripts, [{ id: 'desk-fan', folder: dir, menu: true }]);
  // Now it has one: dropped again, it's that, for editing.
  const again = await scripts.inspect(dir);
  assert.equal(again.found, true);
  assert.equal(again.script, 'desk-fan');
  assert.equal(drafted.length, 1);
  assert.equal((await scripts.inspect(path.join(dir, 'fan'))).why, 'That’s a file: drop the folder it’s in.');
  // A jester.json changed on disk is read again.
  fs.writeFileSync(path.join(dir, 'jester.json'), JSON.stringify({ name: 'Ceiling fan', run: 'fan', controls: [{ kind: 'button', label: 'Off', args: ['off'] }] }));
  fs.utimesSync(path.join(dir, 'jester.json'), new Date(), new Date(Date.now() + 5000));
  assert.equal((await scripts.list()).blocks[0].name, 'Ceiling fan');
  // ⋯ › Update reads it again even when the file's time didn't move.
  const file = path.join(dir, 'jester.json');
  const stamp = fs.statSync(file).mtime;
  fs.writeFileSync(file, JSON.stringify({ name: 'Ceiling fan', run: 'fan', controls: [{ kind: 'button', label: 'Off', args: ['off'] }, { kind: 'button', label: 'On', args: ['on'] }] }));
  fs.utimesSync(file, stamp, stamp);
  assert.equal((await scripts.list()).blocks[0].controls.length, 1);
  const updated = await scripts.update('desk-fan');
  assert.equal(updated.ok, true);
  assert.match(updated.text, /2 controls now/);
  assert.equal((await scripts.list()).blocks[0].controls.length, 2);
  assert.equal((await scripts.update('desk-fan')).text, 'Ceiling fan is up to date.');
  assert.equal((await scripts.update('nope')).ok, false);
  fs.rmSync(dir, { recursive: true });
});

test('his prompt is told the scripts, with an example from them, and what they said is on', async () => {
  const h = harness();
  await h.scripts.refresh('lights').catch(() => undefined);
  await h.scripts.run({ script: 'lights', control: 'on' });
  const prompt = h.scripts.prompt();
  assert.match(prompt.catalog, /- lights\.brightness: Lights, Brightness, value 1 to 100%/);
  assert.match(prompt.catalog, /aim \(leave it out for all of them\): Bedside, Brown, Brown Main, Krish’s Bedroom/);
  assert.equal(prompt.example.said, 'dim the Bedside lights to 51');
  assert.equal(prompt.example.reply, '{"say":"Okay","do":"","new":false,"run":[{"id":"lights.brightness","value":"51","aim":"Bedside"}]}');
  assert.match(h.scripts.stateLines(), /^What the user's scripts said is on:\nLights: after on, just now\.$/);
  const system = personaPrompt(new Date(2026, 10, 18), [], { scripts: prompt, tasks: true });
  assert.match(system, /You run the user's own scripts yourself, not the laptop/);
  assert.match(system, /For example, to "dim the Bedside lights to 51" you reply \{"say":"Okay"/);
  assert.match(system, /Leave out "run" unless they ask for something their scripts do\./);
  assert.doesNotMatch(personaPrompt(new Date(2026, 10, 18), []), /"run"/);
  assert.match(abilitiesPart({ scripts: true }), /Run the user’s own scripts/);
  assert.match(abilitiesPart({}), /none added yet \(the Controls window/);
  h.done();
});

test('the model’s "run" comes back as steps; with no scripts it isn’t asked for', async () => {
  let asked = null;
  const request = async (options) => ((asked = options), { json: { say: 'Okay', do: '', new: false, run: [{ id: 'lights.off', aim: 'Brown' }, { id: 'lights.brightness', value: 30 }, { nope: 1 }] } });
  const reply = await askModel({ request, text: 'brown lights off', history: [], scripts: { catalog: '- lights.off: Lights, Off' } });
  assert.deepEqual(reply.run, [{ id: 'lights.off', aim: 'Brown' }, { id: 'lights.brightness', value: '30' }]);
  assert.ok(asked.schema.properties.run);
  const plain = await askModel({ request, text: 'hello', history: [] });
  assert.equal(plain.run, undefined);
  assert.equal(asked.schema.properties.run, undefined);
});

// ——— In conversation ———

function talk({ reply, allow = true, scriptsFake, tasksFake = null } = {}) {
  const said = [];
  const questions = [];
  const ran = [];
  const conversation = createConversation({
    chat: async () => reply,
    speaker: { async say(text) { said.push(text); }, stop() {} },
    memory: { add: () => undefined, current: () => [], idleFor: () => null, startNew: () => [] },
    recollections: { keep: async () => undefined, relevant: () => [] },
    commands: { knows: async () => false, risky: async () => false, run: async (text) => (ran.push(text), { outcome: { ok: true, text: `Did ${text}` } }) },
    assistant: { asking: false, running: false, answer() {}, cancel() {}, async confirm(label) { questions.push(label); return allow; } },
    show: () => undefined,
    scripts: scriptsFake,
    tasks: tasksFake
  });
  return { conversation, said, questions, ran };
}

function scriptsFake({ asks = false } = {}) {
  const runs = [];
  return {
    runs,
    prompt: () => ({ catalog: '- lights.off: Lights, Off', example: null }),
    stateLines: () => '',
    mentions: (text) => /light/i.test(text),
    match: (text) => (/^turn off the lights$/i.test(text) ? { steps: [{ script: 'lights', control: 'off' }] } : null),
    fromModel: (list) => ({ steps: list.map((item) => ({ script: item.id.split('.')[0], control: item.id.split('.')[1], ...(item.aim ? { aim: item.aim } : {}) })), problems: [] }),
    asksFirst: () => asks,
    label: () => 'Lights: Off',
    runAll: async (steps) => (runs.push(steps), { ok: true, text: 'Lights off.' })
  };
}

test('asked in conversation, he runs the scripts himself and says how it went, not the model’s line', async () => {
  const scripts = scriptsFake();
  const t = talk({ reply: { say: 'Okay', do: 'turn off the lights', new: false, run: [{ id: 'lights.off' }] }, scriptsFake: scripts });
  await t.conversation.told('could you make it dark in here, the lights');
  assert.deepEqual(scripts.runs, [[{ script: 'lights', control: 'off' }]]);
  assert.deepEqual(t.said, ['Lights off.']);
  assert.deepEqual(t.ran, [], 'the same thing isn’t handed to the laptop as well');
});

test('“Ask first”: said aloud he asks before running; typed, or refused, as it should be', async () => {
  const asked = scriptsFake({ asks: true });
  const spoken = talk({ reply: { say: 'Okay', do: '', new: false, run: [{ id: 'lights.off' }] }, scriptsFake: asked, allow: false });
  await spoken.conversation.told('kill the lights');
  assert.deepEqual(spoken.questions, ['Run Lights: Off']);
  assert.deepEqual(asked.runs, []);
  assert.deepEqual(spoken.said, ['Okay, I won’t.']);
  const typed = talk({ reply: { say: 'Okay', do: '', new: false, run: [{ id: 'lights.off' }] }, scriptsFake: scriptsFake({ asks: true }) });
  await typed.conversation.told('kill the lights', { typed: true });
  assert.deepEqual(typed.questions, []);
});

test('for later: with a task, kept with it to run then; at a time with no task, not run now', async () => {
  const applied = [];
  const tasks = { touched: () => null, apply: async (request) => (applied.push(request), 'Okay, at 11:00 PM: turn off the lights.'), asked: () => true, wanted: () => false, direct: async () => '' };
  const scripts = scriptsFake();
  const later = talk({ reply: { say: 'Okay', do: '', new: false, task: { op: 'add', text: 'turn off the lights', at: '2026-11-18 23:00' }, run: [{ id: 'lights.off' }] }, scriptsFake: scripts, tasksFake: tasks });
  await later.conversation.told('turn off the lights at 11');
  assert.deepEqual(scripts.runs, []);
  assert.equal(applied.length, 1);
  assert.deepEqual(applied[0].run, [{ script: 'lights', control: 'off' }]);
  assert.deepEqual(later.said, ['Okay, at 11:00 PM: turn off the lights.']);
  const forgot = scriptsFake();
  const noTask = talk({ reply: { say: 'Okay', do: '', new: false, run: [{ id: 'lights.off' }] }, scriptsFake: forgot, tasksFake: tasks });
  await noTask.conversation.told('turn off the lights in 20 minutes');
  assert.deepEqual(forgot.runs, []);
  assert.match(noTask.said[0], /^When should I do that\?/);
});

test('a task with scripts runs at its time: kept with its steps, done when they worked, and why not when they didn’t', () => {
  const dir = tmp();
  const jobs = new Map();
  const clock = { add: (job) => (jobs.set(job.id, job), job), remove: (id) => jobs.delete(id) };
  let time = new Date(2026, 10, 18, 22, 0).getTime();
  const tasks = createTasks({ file: path.join(dir, 'tasks.json'), clock, now: () => time });
  const said = tasks.apply({ op: 'timer', text: 'turn off the lights', in: 20, run: [{ script: 'lights', control: 'off' }] }, { said: 'turn off the lights in 20 minutes' });
  assert.match(said, /^Okay, at 10:20 PM: turn off the lights\.$/);
  const [task] = tasks.list().open;
  assert.deepEqual(task.run, [{ script: 'lights', control: 'off' }]);
  assert.equal(jobs.size, 1, 'on the clock');
  assert.equal(tasks.apply({ op: 'add', text: 'turn off the lights', run: [{ script: 'lights', control: 'off' }] }, { said: 'turn off the lights later' }), 'When should I do that? Tell me a time.');
  tasks.ran(task.id, false, 'Couldn’t hear any bulbs.');
  assert.equal(tasks.get(task.id).failed, 'Couldn’t hear any bulbs.');
  assert.equal(tasks.get(task.id).done, undefined);
  tasks.ran(task.id, true);
  assert.ok(tasks.get(task.id).done);
  assert.equal(jobs.size, 0);
  fs.rmSync(dir, { recursive: true });
});

// ——— The voice runner, the menu bar, his own command ———

test('the voice runner runs the scripts’ words first, and knows them; words naming them that fit no phrase are resolved', async () => {
  const runs = [];
  const scripts = {
    match: (text) => (/^lights off$/i.test(text) ? { steps: [{ script: 'lights', control: 'off' }] } : null),
    mentions: (text) => /lights/i.test(text),
    resolve: async (text) => (/cozy/.test(text) ? { steps: [{ script: 'lights', control: 'brightness', value: 20 }] } : null),
    runAll: async (steps) => (runs.push(steps), { ok: true, text: 'Done with the lights.' }),
    asksFirst: (steps) => steps.some((step) => step.control === 'off')
  };
  const runner = createVoiceRunner({ driver: { call: async () => ({}) }, dispatch: async () => ({ ok: true }), canPost: () => true, onJester: () => undefined, run: async () => '', installed: () => [], scripts });
  assert.equal(await runner.knows('lights off'), true);
  assert.deepEqual((await runner.run('lights off')).outcome, { ok: true, text: 'Done with the lights.' });
  assert.deepEqual((await runner.run('make the lights cozy')).outcome, { ok: true, text: 'Done with the lights.' });
  assert.deepEqual(runs, [[{ script: 'lights', control: 'off' }], [{ script: 'lights', control: 'brightness', value: 20 }]]);
  assert.deepEqual(await runner.scriptsAsk('lights off'), [{ script: 'lights', control: 'off' }]);
  assert.equal(await runner.scriptsAsk('make the lights cozy'), null);
});

test('“open controls” is his own command, and the menu bar has each script’s buttons and presets, scenes, and Controls…', () => {
  for (const said of ['open controls', 'Open my controls.', 'show the controls window', 'open Jester’s controls']) assert.deepEqual(parseCommand(said), { kind: 'jester', op: 'controls' }, said);
  assert.notDeepEqual(parseCommand('open control center'), { kind: 'jester', op: 'controls' });
  const model = trayModel({
    engine: { state: 'running' },
    settings: { enabled: true, voiceEnabled: false },
    voice: 'ready',
    scripts: { scripts: [{ id: 'lights', name: 'Lights', summary: 'All 3 on · 20%', items: [{ label: 'On', step: { script: 'lights', control: 'on' } }, { label: 'Brightness', items: [{ label: '25%', step: { script: 'lights', control: 'brightness', value: 25 } }] }] }], scenes: [{ id: 'goodnight', name: 'Goodnight' }] }
  });
  const lightsMenu = model.items.find((item) => item.id === 'script:lights');
  assert.deepEqual(lightsMenu.submenu.map((item) => item.label || item.type), ['All 3 on · 20%', 'separator', 'On', 'Brightness']);
  assert.deepEqual(lightsMenu.submenu[3].submenu[0].step, { script: 'lights', control: 'brightness', value: 25 });
  assert.equal(model.items.find((item) => item.id === 'scenes').submenu[0].scene, 'goodnight');
  const ids = model.items.map((item) => item.id).filter(Boolean);
  assert.ok(ids.indexOf('controls') < ids.indexOf('talk'));
});

// ——— Drafting ———

test('drafting reads names, the README and scripts’ starts, never hidden or secret files, with secrets taken out', () => {
  const dir = tmp();
  fs.writeFileSync(path.join(dir, 'README.md'), '# Fan\nRun `fan on` or `fan off`.\n');
  fs.writeFileSync(path.join(dir, 'fan'), '#!/usr/bin/env python3\nimport argparse\nAPI_KEY = "sk-abcdefghijklmnopqrstuvwxyz0123456789ABCD"\npassword = "hunter22hunter"\n', { mode: 0o755 });
  fs.writeFileSync(path.join(dir, '.env'), 'TOKEN=secret');
  fs.writeFileSync(path.join(dir, 'token.txt'), 'abc');
  fs.mkdirSync(path.join(dir, 'node_modules'));
  const picture = folderPicture(dir);
  assert.match(picture.readme, /fan on/);
  assert.deepEqual(picture.heads.map((item) => item.rel), ['fan']);
  assert.doesNotMatch(picture.heads[0].head, /sk-abc|hunter22/);
  assert.ok(picture.names.some((name) => name.startsWith('token.txt')), 'its name is listed');
  assert.ok(!picture.names.some((name) => name.startsWith('.env') || name.startsWith('node_modules')));
  assert.equal(helpTarget(picture), 'fan', 'it parses arguments, so --help is safe to ask');
  assert.equal(helpTarget({ heads: [{ rel: 'go.sh', head: 'say hello\n' }] }), '', 'no parser: never run');
  fs.rmSync(dir, { recursive: true });
});

test('a draft is the model’s jester.json, checked like any other; one with nothing in it is no draft', async () => {
  const dir = tmp();
  fs.writeFileSync(path.join(dir, 'go.sh'), 'echo go\n');
  const asked = [];
  const draft = await draftManifest(dir, { request: async (options) => (asked.push(options), { json: { name: 'Go', run: 'go.sh', controls: [{ kind: 'button', label: 'Go', args: [] }, { kind: 'button', label: 'Go now', args: ['now'] }] } }) });
  assert.equal(draft.manifest.name, 'Go');
  assert.deepEqual(draft.manifest.controls.map((control) => control.label), ['Go now']);
  assert.equal(draft.problems.length, 1);
  assert.match(asked[0].prompt, /The start of go\.sh:\necho go/);
  assert.doesNotMatch(asked[0].prompt, /--help/, 'no parser, so it was never run');
  const empty = tmp();
  assert.match((await draftManifest(empty, { request: async () => ({ json: {} }) })).why, /no scripts/);
  fs.rmSync(dir, { recursive: true });
  fs.rmSync(empty, { recursive: true });
});

// ——— Found in review, 2026-11-18 ———

test('--help is asked only of a script whose own source parses arguments: never a wrapper or a shell case', () => {
  const dir = tmp();
  fs.writeFileSync(path.join(dir, 'deploy'), '#!/bin/bash\nrsync -a --delete ./site/ host:/var/www/\n', { mode: 0o755 });
  fs.writeFileSync(path.join(dir, 'notify.py'), 'import argparse\nparser = argparse.ArgumentParser()\n');
  assert.equal(helpTarget(folderPicture(dir)), 'notify.py');
  fs.rmSync(path.join(dir, 'notify.py'));
  fs.writeFileSync(path.join(dir, 'go.sh'), '#!/bin/bash\ncase "$1" in\n  on) echo on ;;\n  *) rm -rf ./cache ;;\nesac\ngetopts ab opt\n');
  assert.equal(helpTarget(folderPicture(dir)), '', 'a shell case or getopts may fall through to what it does');
  fs.rmSync(dir, { recursive: true });
});

test('a draft never says what stays running or what’s run when Controls opens', async () => {
  const dir = tmp();
  fs.writeFileSync(path.join(dir, 'go.sh'), 'echo go\n');
  const draft = await draftManifest(dir, { request: async () => ({ json: { name: 'Go', run: 'go.sh', serve: ['serve'], status: ['wipe'], controls: [{ kind: 'button', label: 'Go', args: ['go'] }] } }) });
  assert.equal(draft.manifest.serve, undefined);
  assert.equal(draft.manifest.status, undefined);
  fs.rmSync(dir, { recursive: true });
});

test('what looks like a key is hidden from the model: set by name, passed by position, or long and random', async () => {
  const { hide } = await import('../desktop/src/main/script-draft.js');
  assert.equal(hide('LOCAL_KEY = "0123456789abcdef"'), 'LOCAL_KEY = "<hidden>"');
  assert.equal(hide('d = tinytuya.BulbDevice("bf123", "192.168.1.5", "0123456789abcdef")'), 'd = tinytuya.BulbDevice("bf123", "192.168.1.5", "<hidden>")');
  assert.equal(hide('WIFI_PSK=hunter2hunter2'), 'WIFI_PSK=<hidden>');
  assert.doesNotMatch(hide('{"Authorization": "Bearer abcDEF123456789xyz"}'), /abcDEF/);
  assert.equal(hide('This saves your bulbs’ Bluetooth key from the Cync cloud.'), 'This saves your bulbs’ Bluetooth key from the Cync cloud.', 'prose is left alone');
});

test('a served program’s stray line is passed over; a command after one that timed out goes to a new program', async () => {
  const dir = tmp();
  fs.writeFileSync(path.join(dir, 'served.cjs'), SERVED.replace("console.log(JSON.stringify({ serve: 1 }));", "console.log('42'); console.log('\"ok\"'); console.log('[1]'); console.log('not json'); console.log(JSON.stringify({ serve: 1 }));"));
  const runner = createScriptRunner({ folder: dir, manifest: { name: 'Stray', run: 'served.cjs', serve: ['serve', '30000'], timeout: 1 } });
  assert.equal((await runner.run(['on'])).code, 0, 'stray lines before the ready one change nothing');
  const [hung, next] = await Promise.all([runner.run(['hang']), new Promise((resolve) => setTimeout(resolve, 10)).then(() => runner.run(['off']))]);
  assert.equal(hung.code, 124);
  assert.equal(next.code, 0, 'answered by a new program, not lost with the old');
  assert.equal(next.out, '✓ off: done');
  runner.close();
  fs.rmSync(dir, { recursive: true });
});

test('a scene with a step that can’t run isn’t saved, and says which step', async () => {
  const h = harness();
  const saved = await h.scripts.saveScene({ name: 'Movie', steps: [{ script: 'lights', control: 'off' }, { script: 'lights', control: 'brightness', value: 0 }] });
  assert.deepEqual(saved, { ok: false, why: 'Step 2 can’t run: Brightness goes from 1 to 100%.' });
  assert.equal(h.store.scenes, undefined);
  h.done();
});

test('a command waiting its turn is made from jester.json as it is then; one gone bad fails, and nothing throws', async () => {
  const h = harness({ slow: 60 });
  const first = h.scripts.run({ script: 'lights', control: 'off' });
  const waiting = h.scripts.run({ script: 'lights', control: 'on' });
  h.scripts.run({ script: 'lights', control: 'brightness', value: 30, drag: true });
  await new Promise((resolve) => setTimeout(resolve, 10));
  fs.writeFileSync(path.join(h.dir, 'jester.json'), '{ broken');
  fs.utimesSync(path.join(h.dir, 'jester.json'), new Date(), new Date(Date.now() + 5000));
  assert.equal((await first).ok, true);
  const later = await waiting;
  assert.equal(later.ok, false);
  assert.match(later.text, /jester\.json isn’t valid JSON/);
  await new Promise((resolve) => setTimeout(resolve, 100));
  assert.deepEqual(h.ran, ['off']);
  h.done();
});

test('times are times and levels are levels: "at 11" is for later, "at 50" and "at 30 percent" aren’t', async () => {
  const { timedWords } = await import('../desktop/src/main/script-words.js');
  for (const said of ['turn off the lights at 11', 'at 11:30', 'at 5 pm', 'in 20 minutes', 'tonight', 'at noon', 'turn them off at five', 'tomorrow morning']) assert.equal(timedWords(said), true, said);
  for (const said of ['set the lights at 50', 'put the bedroom lights at 30 percent', 'lights at one hundred', 'lights at 7%', 'set them at five percent', 'dim the lights to 20']) assert.equal(timedWords(said), false, said);
});

test('“turn off the lights and remind me to call Mom at 5”: the lights now, the reminder kept, both said', async () => {
  const applied = [];
  const tasks = { touched: () => null, apply: async (request) => (applied.push(request), 'Okay, I’ll remind you at 5:00 PM: Call Mom.'), asked: () => true, wanted: () => false, direct: async () => '' };
  const scripts = scriptsFake();
  scripts.mentions = (text) => /light/i.test(text);
  const t = talk({ reply: { say: 'Okay', do: '', new: false, task: { op: 'add', text: 'call Mom', at: '2026-11-18 17:00' }, run: [{ id: 'lights.off' }] }, scriptsFake: scripts, tasksFake: tasks });
  await t.conversation.told('turn off the lights and remind me to call Mom at 5');
  assert.deepEqual(scripts.runs, [[{ script: 'lights', control: 'off' }]], 'the lights, now');
  assert.equal(applied.length, 1);
  assert.equal(applied[0].run, undefined, 'the reminder is its own, with no scripts in it');
  assert.deepEqual(t.said, ['Lights off. Okay, I’ll remind you at 5:00 PM: Call Mom.']);
});

test('“Ask first”, set for later by voice, is asked when it’s set; “at 50” is run now', async () => {
  const applied = [];
  const tasks = { touched: () => null, apply: async (request) => (applied.push(request), 'Okay, at 11:00 PM: unlock the door.'), asked: () => true, wanted: () => false, direct: async () => '' };
  const asks = scriptsFake({ asks: true });
  asks.mentions = () => true;
  const t = talk({ reply: { say: 'Okay', do: '', new: false, task: { op: 'add', text: 'unlock the door', at: '2026-11-18 23:00' }, run: [{ id: 'lock.unlock' }] }, scriptsFake: asks, tasksFake: tasks, allow: false });
  await t.conversation.told('unlock the front door at 11');
  assert.deepEqual(t.questions, ['Set Lights: Off for later']);
  assert.deepEqual(applied, [], 'refused: nothing set');
  assert.deepEqual(t.said, ['Okay, I won’t.']);
  const now = scriptsFake();
  const level = talk({ reply: { say: 'Okay', do: '', new: false, run: [{ id: 'lights.brightness' }] }, scriptsFake: now });
  await level.conversation.told('set the lights at 50');
  assert.equal(now.runs.length, 1);
});

test('the runner asks first for words only the model could resolve, and never runs them early when they name a time', async () => {
  const runs = [];
  const scripts = {
    match: () => null,
    mentions: (text) => /door|lights/i.test(text),
    resolve: async (text) => (/door/.test(text) ? { steps: [{ script: 'lock', control: 'unlock' }] } : /lights/.test(text) ? { steps: [{ script: 'lights', control: 'off' }] } : null),
    runAll: async (steps) => (runs.push(steps), { ok: true, text: 'Done.' }),
    asksFirst: (steps) => steps.some((step) => step.control === 'unlock')
  };
  const runner = createVoiceRunner({ driver: { call: async () => ({}) }, dispatch: async () => ({ ok: true }), canPost: () => true, onJester: () => undefined, run: async () => '', installed: () => [], scripts });
  assert.deepEqual(await runner.scriptsAsk('let me in the front door please'), [{ script: 'lock', control: 'unlock' }]);
  const timed = await runner.run('turn off the lights in 10 minutes');
  assert.equal(timed.outcome.ok, false);
  assert.match(timed.outcome.text, /I haven’t done that yet/);
  assert.deepEqual(runs, []);
});

test('scripts that failed at their time, moved, are tried again then', () => {
  const dir = tmp();
  const jobs = new Map();
  const clock = { add: (job) => (jobs.set(job.id, job), job), remove: (id) => jobs.delete(id) };
  const time = new Date(2026, 10, 18, 22, 0).getTime();
  const tasks = createTasks({ file: path.join(dir, 'tasks.json'), clock, now: () => time });
  tasks.apply({ op: 'add', text: 'turn off the lights', in: 20, run: [{ script: 'lights', control: 'off' }] }, { said: 'turn off the lights in 20 minutes' });
  const [task] = tasks.list().open;
  tasks.ran(task.id, false, 'Couldn’t hear any bulbs.');
  tasks.snooze(task.id, 10);
  assert.equal(tasks.get(task.id).failed, undefined);
  assert.ok(jobs.has(`task-${task.id}`));
  fs.rmSync(dir, { recursive: true });
});

// ——— Found 2026-12-01: the Roku projector the user added, and every press of it failing ———

test('a program given as it’s typed is its file: “python3 roku.py” is roku.py, and a runner that doesn’t run it isn’t stripped', () => {
  for (const [given, file] of [
    ['python3 roku.py', 'roku.py'],
    ['python roku.py', 'roku.py'],
    ['/usr/bin/env python3 roku.py', 'roku.py'],
    ['python3 -u roku.py', 'roku.py'],
    ['/opt/homebrew/bin/python3.12 tools/roku.py', 'tools/roku.py'],
    ['./roku.py', 'roku.py'],
    ['python3 ./roku.py', 'roku.py'],
    ['node tool.mjs', 'tool.mjs'],
    ['bash go.sh', 'go.sh'],
    ['osascript lights.applescript', 'lights.applescript'],
    ['python3 "my tool.py"', 'my tool.py'],
    ['lights', 'lights'],
    // Not a runner and its own kind of file: left as given, to fail as itself, never run as something else.
    ['python3 go.sh', 'python3 go.sh'],
    ['bash lights', 'bash lights'],
    ['powershell -ExecutionPolicy Bypass -File x.ps1', 'powershell -ExecutionPolicy Bypass -File x.ps1']
  ]) assert.equal(programIn(given), file, given);
  const { manifest } = checkManifest({ name: 'Roku', run: 'python3 roku.py', controls: [{ kind: 'button', label: 'On', args: ['on'] }] });
  assert.equal(manifest.run, 'roku.py');
  assert.match(manifestText(manifest), /"run": "roku\.py"/, 'and it’s written back as the file');
  // A path out of the folder is still refused, however it's typed.
  assert.equal(checkManifest({ name: 'Evil', run: 'python3 ../../evil.py', controls: [{ kind: 'button', label: 'Go', args: ['go'] }] }).manifest, null);
  assert.equal(checkManifest({ name: 'Evil', run: '/usr/bin/env python3 /tmp/evil.py', controls: [{ kind: 'button', label: 'Go', args: ['go'] }] }).manifest, null);
});

test('an argument is split as a shell splits it', () => {
  assert.deepEqual(shellWords('launch netflix'), ['launch', 'netflix']);
  assert.deepEqual(shellWords('vol {value}'), ['vol', '{value}']);
  assert.deepEqual(shellWords('say "good night"  now'), ['say', 'good night', 'now']);
  assert.deepEqual(shellWords("type 'star wars'"), ['type', 'star wars']);
  assert.deepEqual(shellWords('{aim}'), ['{aim}']);
  assert.deepEqual(shellWords('name ""'), ['name', '']);
});

test('the projector’s draft as it came, mended: its file, a word to each argument, words that name it, and a minute to read it', async () => {
  const dir = path.join(tmp(), 'roku projector');
  fs.mkdirSync(dir);
  fs.writeFileSync(path.join(dir, 'roku.py'), '#!/usr/bin/env python3\n"""roku.py - control a Roku projector.\n\n    python3 roku.py launch netflix\n"""\nimport argparse\n', { mode: 0o755 });
  const asked = [];
  // What the fallback model drafted that night (Claude Haiku had run out of its ten seconds), cut down.
  const json = {
    jester: 1, name: 'Roku', icon: 'tv', run: 'python3 roku.py', timeout: 30,
    aim: { label: 'projector', all: 'projector', choices: [{ label: 'All', value: '' }] },
    controls: [
      { id: 'poweron', kind: 'button', label: 'Power On', args: ['on'], words: ['turn on the {aim}', 'power on', 'turn on the projector'] },
      { id: 'volume', kind: 'slider', label: 'Volume', args: ['vol {value}'], min: 0, max: 100, unit: '%', words: ['set volume to {value}', 'projector volume {value}'] },
      { id: 'mute', kind: 'button', label: 'Mute', args: ['mute'], words: ['mute', 'mute sound'] },
      { id: 'input', kind: 'choices', label: 'Input', args: ['input {value}'], choices: [{ label: 'HDMI 1', value: 'hdmi1' }], words: ['switch to {value}'] },
      { id: 'launchhulu', kind: 'button', label: 'Hulu', args: ['launch hulu'], words: ['open hulu', 'play hulu', 'open hulu on the roku', 'open hulu on the projector'] }
    ]
  };
  const draft = await draftManifest(dir, { request: async (options) => (asked.push(options), { json: structuredClone(json) }), execFile: (_file, _args, _options, done) => done(null, 'usage: roku.py [-h] {on,off,launch,vol}\n', '') });
  assert.equal(asked[0].maxElapsedMs, 60000);
  assert.equal(asked[0].timeoutMs, 60000);
  assert.match(asked[0].system, /never "python3 tool\.py"/);
  assert.match(asked[0].system, /\["launch", "netflix"\], never \["launch netflix"\]/);
  const { manifest } = draft;
  assert.equal(manifest.run, 'roku.py');
  const control = (id) => manifest.controls.find((item) => item.id === id);
  assert.deepEqual(control('launchhulu').args, ['launch', 'hulu']);
  assert.deepEqual(control('volume').args, ['vol', '{value}']);
  assert.deepEqual(control('input').args, ['input', '{value}']);
  assert.deepEqual(stepArgs(manifest, { control: 'volume', value: 30 }).args, ['vol', '30']);
  // Only what names the projector stays: "mute" or "open hulu" alone would be taken before anything else he knows.
  assert.deepEqual(control('launchhulu').words.map((word) => word.say), ['open hulu on the roku', 'open hulu on the projector']);
  assert.deepEqual(control('poweron').words.map((word) => word.say), ['turn on the projector']);
  assert.deepEqual(control('mute').words, []);
  assert.deepEqual(control('input').words, []);
  assert.match(draft.problems[0], /left out because they don’t say what they work.*“turn on the \{aim\}”, “power on”, “set volume to \{value\}”, “mute” and 4 more/);
  const blocks = [{ id: 'roku', manifest }];
  assert.equal(matchWords('mute', blocks), null);
  assert.equal(matchWords('open Hulu', blocks), null);
  assert.equal(matchWords('Open Hulu on the projector.', blocks).control, 'launchhulu');
  // With an aim of its own to choose from, a phrase with {aim} in it names what it works.
  const aimed = { name: 'Lights', run: 'lights', aim: { label: 'Which', choices: [{ label: 'Bedside', value: 'Bedside' }] }, controls: [{ kind: 'button', label: 'Off', args: ['off', '{aim}'], words: ['{aim} off', 'off'] }] };
  tidyDraft(aimed, '/x/bluetooth stuff');
  assert.deepEqual(aimed.controls[0].words, ['{aim} off']);
  fs.rmSync(path.dirname(dir), { recursive: true });
});

test('a draft’s tidying, as the 2026-12-01 review found it wanting: {aim?} names nothing, “TV” names a block, and an argument meant to have a space keeps it', () => {
  const lamps = { name: 'Lights', run: 'lights', aim: { label: 'Which', all: 'lights', choices: [{ label: 'Bedside', value: 'Bedside' }] }, controls: [{ kind: 'button', label: 'Off', args: ['off', '{aim}'], words: ['{aim} off', 'mute {aim?}', '{aim?} off', 'turn off the {aim?} lights'] }] };
  tidyDraft(lamps, '/x/lamps');
  assert.deepEqual(lamps.controls[0].words, ['{aim} off', 'turn off the {aim?} lights']);
  const tv = { name: 'TV', run: 'tv.sh', controls: [{ kind: 'button', label: 'Mute', args: ['mute'], words: ['mute the TV', 'mute', 'open Netflix on the tv', 'turn it on'] }] };
  tidyDraft(tv, '/x/remote');
  assert.deepEqual(tv.controls[0].words, ['mute the TV', 'open Netflix on the tv']);
  const scenes = { name: 'Hue', run: 'hue.py', controls: [
    { kind: 'button', label: 'Movie', args: ['scene', 'Movie Night'] },
    { kind: 'button', label: 'Say', args: ['say', "it's on"] },
    { kind: 'button', label: 'Launch', args: ['launch netflix'] },
    { kind: 'slider', label: 'Volume', args: ['set', 'vol {value}'] },
    { kind: 'button', label: 'Joined', args: ["say it's late"] }
  ] };
  tidyDraft(scenes, '/x/hue');
  assert.deepEqual(scenes.controls.map((control) => control.args), [['scene', 'Movie Night'], ['say', "it's on"], ['launch', 'netflix'], ['set', 'vol', '{value}'], ['say', "it's", 'late']]);
  assert.deepEqual(shellWords("it's on"), ["it's", 'on']);
});

test('Update from script: what the scripts gained is added to the block for the user to check, and nothing is written until saved', async () => {
  const dir = tmp();
  fs.writeFileSync(path.join(dir, 'fan'), '#!/bin/sh\n', { mode: 0o755 });
  const base = { name: 'Fan', run: 'fan', controls: [{ id: 'on', kind: 'button', label: 'On', args: ['on'], words: ['turn the fan on'] }], status: ['status'] };
  fs.writeFileSync(path.join(dir, 'jester.json'), JSON.stringify(base));
  const store = { scripts: [{ id: 'fan', folder: dir, menu: true }] };
  const asked = [];
  const scripts = createScripts({
    storage: { get: async () => structuredClone(store), set: async (items) => Object.assign(store, structuredClone(items)) },
    draft: async (folder, { existing } = {}) => {
      asked.push(existing?.name);
      // The model's reading: the old control again (its id changed), and a new "oscillate".
      const drafted = checkManifest({ name: 'Fan', run: 'fan', controls: [{ id: 'power', kind: 'button', label: 'On', args: ['on'], words: ['turn the fan on'] }, { id: 'on', kind: 'button', label: 'Oscillate', args: ['oscillate', 'on'], words: ['make the fan oscillate'] }] }).manifest;
      return mergeUpdate(existing, drafted);
    },
    makeRunner: () => ({ serving: false, run: async () => ({ code: 0, out: '', err: '' }), close() {} })
  });
  const before = fs.readFileSync(path.join(dir, 'jester.json'), 'utf8');
  const reply = await scripts.update('fan');
  assert.deepEqual(asked, ['Fan']);
  assert.equal(reply.ok, true);
  assert.equal(reply.review, true);
  assert.deepEqual(reply.manifest.controls.map((control) => control.label), ['On', 'Oscillate']);
  assert.deepEqual(reply.manifest.status, ['status']);
  // The new control's id was taken, so it got another; it's the one marked new.
  assert.equal(new Set(reply.manifest.controls.map((control) => control.id)).size, 2);
  assert.deepEqual(reply.added, [reply.manifest.controls[1].id]);
  assert.equal(fs.readFileSync(path.join(dir, 'jester.json'), 'utf8'), before);
  assert.equal((await scripts.list()).blocks[0].controls.length, 1);
  // Saved, it's his: pressed and said.
  assert.equal((await scripts.save(dir, reply.manifest)).ok, true);
  assert.equal((await scripts.list()).blocks[0].controls.length, 2);
  assert.match(scripts.prompt().catalog, /Oscillate/);
  // Nothing more to find: up to date.
  const again = await scripts.update('fan');
  assert.equal(again.review, undefined);
  assert.match(again.text, /up to date/);
  fs.rmSync(dir, { recursive: true });
});

test('mergeUpdate keeps everything there and refuses a different program or more than twelve controls', () => {
  const existing = checkManifest({ name: 'Fan', run: 'fan', controls: [{ id: 'on', kind: 'button', label: 'On', args: ['on'], words: ['turn the fan on'] }] }).manifest;
  const other = checkManifest({ name: 'Fan', run: 'fan2', controls: [{ id: 'x', kind: 'button', label: 'X', args: ['x'], words: ['x the fan'] }] }).manifest;
  const refused = mergeUpdate(existing, other);
  assert.equal(refused.added.length, 0);
  assert.equal(refused.manifest, existing);
  assert.match(refused.problems[0], /fan2/);
  const many = checkManifest({ name: 'Fan', run: 'fan', controls: Array.from({ length: 12 }, (_, n) => ({ id: `c${n}`, kind: 'button', label: `C${n}`, args: [`c${n}`], words: ['the fan c'] })) }).manifest;
  const full = mergeUpdate(many, checkManifest({ name: 'Fan', run: 'fan', controls: [{ id: 'z', kind: 'button', label: 'Z', args: ['z'], words: ['z the fan'] }] }).manifest);
  assert.equal(full.manifest.controls.length, 12);
  assert.match(full.problems[0], /none could be added/);
});

test('an update draft shows the model the current jester.json, asks for the whole thing again, and comes back merged', async () => {
  const dir = tmp();
  fs.writeFileSync(path.join(dir, 'fan'), '#!/bin/sh\ncase "$1" in on) ;; oscillate) ;; esac\n', { mode: 0o755 });
  const existing = checkManifest({ name: 'Fan', run: 'fan', controls: [{ id: 'on', kind: 'button', label: 'On', args: ['on'], words: ['turn the fan on'] }], status: ['status'] }).manifest;
  let seen = null;
  const request = async (asked) => {
    seen = asked;
    return { json: { name: 'Fan', run: 'fan', status: ['hacked'], controls: [{ id: 'on', kind: 'button', label: 'On', args: ['on'], words: ['turn the fan on'] }, { id: 'osc', kind: 'button', label: 'Oscillate', args: ['oscillate'], words: ['make the fan oscillate'] }] } };
  };
  const result = await draftManifest(dir, { request, existing, execFile: () => undefined });
  assert.match(seen.system, /This is an update/);
  assert.match(seen.prompt, /current jester\.json/);
  assert.deepEqual(result.manifest.controls.map((control) => control.id), ['on', 'osc']);
  assert.deepEqual(result.manifest.status, ['status']);
  assert.deepEqual(result.newControls, ['osc']);
  fs.rmSync(dir, { recursive: true });
});

// ——— Found 2026-12-08: "open up Hulu and go to Modern Family", "click on Krish in Hulu", "check it" ———

/** The projector's script as it was that night, with a control that takes words added. */
const ROKU = {
  jester: 1, name: 'Roku', icon: 'tv', about: 'The Roku projector.', run: 'roku.py',
  controls: [
    { id: 'poweron', kind: 'button', label: 'Power On', args: ['on'], done: 'Projector on.', words: ['turn on the projector', 'projector on'] },
    { id: 'launchhulu', kind: 'button', label: 'Hulu', args: ['launch', 'hulu'], done: 'Hulu opened on the projector.', words: ['open hulu on the projector', 'open hulu on the roku'] },
    { id: 'remote', kind: 'choices', label: 'Remote', args: ['press', '{value}'], choices: [{ label: 'OK', value: 'ok' }, { label: 'Right', value: 'right' }], done: 'Pressed {name} on the projector.', words: ['press {value} on the projector'] },
    { id: 'play', kind: 'text', label: 'Play', hint: 'A show or movie', args: ['play', '{value}', '--jester'], done: 'Playing {value} on the projector.', words: ['play {value} on the projector', 'put {value} on the projector'] },
    { id: 'status', kind: 'ask', label: 'Status', args: ['status', '--json'], words: ['is the projector on', 'projector status'] },
    { id: 'screen', kind: 'ask', label: 'On screen', args: ['observe', '--jester'], words: ["what's on the projector screen"] },
    { id: 'check', kind: 'ask', label: 'Check', args: ['diagnose'], words: ['check the projector connection'] }
  ]
};

test('a "text" control takes the words themselves, as one argument (2026-12-08: “go to Modern Family” had nowhere to go)', () => {
  const { manifest, problems } = checkManifest(ROKU);
  assert.deepEqual(problems, []);
  const play = manifest.controls.find((control) => control.id === 'play');
  assert.equal(play.kind, 'text');
  assert.equal(play.hint, 'A show or movie');
  const built = stepArgs(manifest, { control: 'play', value: '  Modern   Family ' });
  assert.deepEqual(built.args, ['play', 'Modern Family', '--jester']);
  assert.equal(built.name, 'Modern Family');
  assert.equal(doneLine(manifest, built), 'Playing Modern Family on the projector.');
  // A shell's characters are only words here: one argument, and no shell runs it.
  assert.deepEqual(stepArgs(manifest, { control: 'play', value: 'Tom & Jerry; rm -rf ~' }).args, ['play', 'Tom & Jerry; rm -rf ~', '--jester']);
  assert.equal(stepArgs(manifest, { control: 'play', value: 'line\nbreak\u0007' }).args[1], 'line break');
  assert.equal(stepArgs(manifest, { control: 'play', value: 1917 }).args[1], '1917');
  assert.match(stepArgs(manifest, { control: 'play' }).why, /Play needs words to go with it \(a show or movie\)/);
  assert.match(stepArgs(manifest, { control: 'play', value: '   ' }).why, /needs words/);
  assert.match(stepArgs(manifest, { control: 'play', value: '--factory-reset' }).why, /can’t start with a dash/);
  assert.match(stepArgs(manifest, { control: 'play', value: 'x'.repeat(101) }).why, /100 characters at most/);
  assert.equal(stepArgs(manifest, { control: 'play', value: 'x'.repeat(100) }).ok, true);
  // Words are put in as they are: a "$" is never read as a pattern, nor their own "{aim}" filled (review, 2026-12-08).
  for (const words of ['$&', "$'", '$`', 'Ca$$h', 'a {aim} b']) {
    const filled = stepArgs(manifest, { control: 'play', value: words });
    assert.deepEqual(filled.args, ['play', words, '--jester'], words);
    assert.equal(doneLine(manifest, filled), `Playing ${words} on the projector.`, words);
  }
  // One with no {value} could never get them.
  const bad = checkManifest({ ...ROKU, controls: [{ id: 'play', kind: 'text', label: 'Play', args: ['play'] }, ROKU.controls[0]] });
  assert.match(bad.problems[0], /takes words but has no \{value\}/);
  assert.deepEqual(bad.manifest.controls.map((control) => control.id), ['poweron']);
  // Written back as it came, hint and all.
  const again = readManifest(manifestText(manifest)).manifest;
  assert.deepEqual(again.controls.find((control) => control.id === 'play'), play);
});

test('words for a "text" control are his model’s to hear out; the catalog says what each control is for, as it’s said', () => {
  const { manifest } = checkManifest(ROKU);
  const blocks = [{ id: 'roku', manifest }];
  assert.equal(matchWords('play the office on the projector', blocks), null, 'never “office”');
  assert.equal(matchWords('open hulu on the projector', blocks).control, 'launchhulu');
  assert.equal(mentions('play the office on the projector', [blockWords(manifest)]), true, 'still his scripts’ to work out');
  const scripts = createRemoteScripts({ snapshot: () => snapshotIn({ blocks: [{ id: 'roku', manifest: ROKU }] }), run: async () => ({ ok: true, text: '' }) });
  const { catalog } = scripts.prompt();
  assert.match(catalog, /- roku\.play: Roku, Play, value: the words themselves \(a show or movie\), exactly as they said them, for “play … on the projector”/);
  // Three that all "say what's on" (2026-12-08: "try now" ran the connection test) are told apart.
  assert.match(catalog, /- roku\.status: Roku, Status: says what’s on, for “is the projector on”/);
  assert.match(catalog, /- roku\.screen: Roku, On screen: says what’s on, for “what's on the projector screen”/);
  assert.match(catalog, /- roku\.check: Roku, Check: says what’s on, for “check the projector connection”/);
  assert.deepEqual(scripts.fromModel([{ id: 'roku.play', value: 'Modern Family' }]).steps, [{ script: 'roku', control: 'play', value: 'Modern Family' }]);
  assert.match(scripts.fromModel([{ id: 'roku.play' }]).problems[0], /needs words/);
  assert.equal(scripts.reporting([{ script: 'roku', control: 'launchhulu' }, { script: 'roku', control: 'play', value: 'Modern Family' }]), true);
  assert.equal(scripts.reporting([{ script: 'roku', control: 'launchhulu' }]), false);
  assert.equal(scripts.label([{ script: 'roku', control: 'play', value: 'Modern Family' }]), 'Roku: Play Modern Family');
});

test('what a step worked is named by its words: Hulu on the projector, not the computer’s Spotify (2026-12-08)', () => {
  const scripts = createRemoteScripts({ snapshot: () => snapshotIn({ blocks: [{ id: 'roku', manifest: ROKU }] }), run: async () => ({ ok: true, text: '' }) });
  const { words, names } = scripts.thingsOf([{ script: 'roku', control: 'poweron' }, { script: 'roku', control: 'launchhulu' }]);
  assert.deepEqual(names, ['Roku']);
  for (const word of ['hulu', 'projector', 'roku']) assert.ok(words.has(word), word);
  for (const word of ['power', 'open', 'turn']) assert.equal(words.has(word), false, word);
  assert.deepEqual(scripts.named('In Hulu, click the Krish profile, then open Modern Family.', words), ['hulu']);
  assert.deepEqual(scripts.named('Look at the Hulu window on the projector’s screen and say what’s showing.', words), ['hulu', 'projector']);
  assert.deepEqual(scripts.named('Open Spotify and play my liked songs', words), []);
  assert.deepEqual(scripts.thingsOf([{ script: 'nothing', control: 'x' }]).names, []);
  // A remote's button is what's done, not what it's done to: "Right" on the projector isn't the window's right.
  const pressed = scripts.thingsOf([{ script: 'roku', control: 'remote', value: 'right' }]).words;
  assert.equal(pressed.has('right'), false);
  assert.deepEqual(scripts.named('Move this window to the right half of the screen', pressed), []);
  // A setting's value or an aim's name isn't what a task is about (review, 2026-12-08): "make the Brown lights red"
  // then "search Amazon for a red rain jacket" or "look up Brown University".
  const lights = createRemoteScripts({ snapshot: () => snapshotIn({ blocks: [{ id: 'lights', manifest: {
    name: 'Lights', run: 'lights', aim: { label: 'Which', all: 'lights', choices: [{ label: 'Brown', value: 'Brown' }, { label: 'Krish’s Bedroom', value: 'bedroom' }] },
    controls: [
      { id: 'on', kind: 'button', label: 'On', args: ['on', '{aim}'], words: ['turn on the {aim?} lights'] },
      { id: 'off', kind: 'button', label: 'Off', args: ['off', '{aim}'], words: ['turn off the {aim?} lights'] },
      { id: 'color', kind: 'choices', label: 'Color', choices: [{ label: 'Red', value: 'red' }], args: ['color', '{value}', '{aim}'], words: ['make the {aim?} lights {value}'] }
    ] } }] }), run: async () => ({ ok: true, text: '' }) });
  const lit = lights.thingsOf([{ script: 'lights', control: 'color', value: 'red', aim: 'Brown' }]).words;
  assert.deepEqual([...lit].sort(), ['light']);
  assert.deepEqual(lights.named('Search Amazon for a red rain jacket', lit), []);
  assert.deepEqual(lights.named('Look up Brown University', lit), []);
  assert.deepEqual(lights.named('open the lights app', lit), ['light']);
  // Two controls with "music" in them are not enough to make it the thing itself.
  const speaker = createRemoteScripts({ snapshot: () => snapshotIn({ blocks: [{ id: 'speaker', manifest: { name: 'Speaker', run: 'speaker', controls: [
    { id: 'play', kind: 'button', label: 'Play', args: ['play'], words: ['play music on the speaker'] },
    { id: 'pause', kind: 'button', label: 'Pause', args: ['pause'], words: ['pause the music'] }
  ] } }] }), run: async () => ({ ok: true, text: '' }) });
  assert.deepEqual(speaker.named('Play some music on YouTube', speaker.thingsOf([{ script: 'speaker', control: 'pause' }]).words), []);
  // A name with an apostrophe is the same name on both sides.
  const owned = createRemoteScripts({ snapshot: () => snapshotIn({ blocks: [{ id: 'tv', manifest: { name: 'Krish’s TV', run: 'tv', controls: [{ id: 'on', kind: 'button', label: 'On', args: ['on'], words: ['turn on the tv'] }] } }] }), run: async () => ({ ok: true, text: '' }) });
  assert.deepEqual(owned.named('Look at what’s on Krish’s TV', owned.thingsOf([{ script: 'tv', control: 'on' }]).words), ['krish']);
});

test('how a "text" control’s run went is what it says of itself; without that, its done line; the menu bar has no box to type in', async () => {
  const { manifest } = checkManifest(ROKU);
  const built = stepArgs(manifest, { control: 'play', value: 'Modern Family' });
  assert.deepEqual(outcomeOf(manifest, built, { code: 0, out: '{"say":"Modern Family should be starting on Hulu.","summary":"Hulu opened"}', err: '' }), { ok: true, text: 'Modern Family should be starting on Hulu.' });
  assert.deepEqual(outcomeOf(manifest, built, { code: 0, out: 'ok', err: '' }), { ok: true, text: 'Playing Modern Family on the projector.' });
  assert.equal(outcomeOf(manifest, built, { code: 1, out: '', err: 'roku: Modern Family isn’t on Hulu.' }).ok, false);
  // A button's own done line is still what's said, whatever it printed.
  const button = stepArgs(manifest, { control: 'launchhulu' });
  assert.deepEqual(outcomeOf(manifest, button, { code: 0, out: '{"say":"Launched 2285"}', err: '' }), { ok: true, text: 'Hulu opened on the projector.' });
  const h = harness({ manifest: ROKU });
  await h.scripts.list();
  assert.deepEqual(h.scripts.menu().scripts[0].items.map((item) => item.label), ['Power On', 'Hulu', 'Remote']);
  const done = await h.scripts.run({ script: 'lights', control: 'play', value: 'Modern Family' });
  assert.equal(done.ok, true);
  assert.deepEqual(h.ran, ['play Modern Family --jester']);
  h.done();
});

test('a task the conversation chose the browser or the computer for isn’t guessed onto a script; a script’s own phrase still runs (2026-12-08)', async () => {
  const runs = [];
  const resolved = [];
  const scripts = {
    match: (text) => (/^open hulu on the projector$/i.test(text) ? { steps: [{ script: 'roku', control: 'launchhulu' }] } : null),
    mentions: (text) => /hulu|projector/i.test(text),
    resolve: async (text) => (resolved.push(text), { steps: [{ script: 'roku', control: 'launchhulu' }] }),
    runAll: async (steps) => (runs.push(steps), { ok: true, text: 'Hulu opened on the projector.' }),
    asksFirst: () => false
  };
  const runner = createVoiceRunner({ driver: { call: async () => ({}) }, dispatch: async () => ({ ok: true }), canPost: () => true, onJester: () => undefined, run: async () => '', installed: () => [], scripts });
  await runner.run('In Hulu, click the Krish profile, then open Modern Family.', { talking: true, where: 'browser' });
  await runner.run('Look at the Hulu window on the projector screen.', { talking: true, where: 'computer' });
  assert.deepEqual(resolved, [], 'the projector’s “open Hulu” isn’t a click');
  assert.deepEqual(runs, []);
  await runner.run('open hulu on the projector', { talking: true, where: 'browser' });
  assert.deepEqual(runs, [[{ script: 'roku', control: 'launchhulu' }]]);
  // With no place chosen (words alone, the old way), they're worked out against the scripts as before.
  await runner.run('In Hulu, click the Krish profile');
  assert.equal(resolved.length, 1);
});

// 2026-12-10: a script that printed more than he reads was stopped for it, and "Stdout maxBuffer length exceeded."
// (Node's words for that) was what he told the user had gone wrong.
test('a script that prints more than he reads is stopped, and said so in his own words', async () => {
  const dir = tmp();
  fs.writeFileSync(path.join(dir, 'chatty'), '#!/bin/sh\nyes "0123456789012345678901234567890123456789" | head -c 400000\n', { mode: 0o755 });
  const runner = createScriptRunner({ folder: dir, manifest: { name: 'Chatty', run: 'chatty', timeout: 20 } });
  const result = await runner.run([]);
  assert.notEqual(result.code, 0);
  assert.match(result.err, /printed more than Jester reads, so he stopped it\.$/);
  assert.doesNotMatch(result.err, /maxBuffer/);
  fs.rmSync(dir, { recursive: true });
});

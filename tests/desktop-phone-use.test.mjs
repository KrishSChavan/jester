/**
 * Phone hands, step 3 (2026-12-18): his brain does things on the iPhone itself (use_phone: flashlight, brightness,
 * apps, Shortcuts, contacts, text and call drafts, music, Reminders and Calendar) on the phone being talked to, the
 * app's answer the only one taken; the scenes and each block's signed manifest reach the phone so it can match his
 * words itself with the server down; a text's question gets no Yes or No on the lock screen; Siri's ways in reach the
 * page (web/shim.js); and the Mac that went is read back after a restart without breaking his scripts.
 *
 * And what the step's review found (2026-12-19): a text with quotes in it, or a long one, kept its Yes on the lock
 * screen; a text the user sent themselves was told to his model as one he hadn't; Siri's asks waited for the server
 * however long it was away, and "Tell Jester …" was answered as typed; "play X on my phone" went to the Mac's Spotify;
 * a song or Shortcut with a time in its name was refused as if a time was asked; a Mac with its last scene removed
 * left the phone running it; and a jester.json edited alone made a box no newer than the one before.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import { readFile } from 'node:fs/promises';
import { registerHooks } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { checkManifest } from '../desktop/src/main/script-manifest.js';
import { snapshotIn } from '../desktop/src/main/scripts.js';
import { createPhoneHands, NO_PHONE, sealBoxes } from '../desktop/src/main/phone-hands.js';
import { createRemoteHands } from '../desktop/src/main/remote-hands.js';
import { openBox } from '../desktop/src/main/phone-seal.js';
import { cardsFor, connectionOf, directory, gistOf, standing, standingLine } from '../desktop/src/main/connections.js';
import { abilitiesPart } from '../desktop/src/main/abilities.js';
import { createTools, withoutNames } from '../desktop/src/main/mcp/tools.js';
import { createConversation, leadIn } from '../desktop/src/main/conversation.js';
import { createWays } from '../desktop/src/main/ways.js';
import { toolItem, workLabel } from '../desktop/src/main/work-cards.js';
import { lockOptions, privateQuestion, textQuestion } from '../desktop/src/main/live-activities.js';
import { PHONE_USES, useArgs } from '../desktop/src/main/phone-uses.js';
import { createCloudLink, parseCloudLink } from '../desktop/src/main/cloud-link.js';
import { createWebGateway } from '../desktop/src/main/web-gateway.js';

/** A private key at its full 32 bytes: node leaves off a leading zero, one key in 256. */
const whole32 = (key) => Buffer.concat([Buffer.alloc(32), key]).subarray(-32);

// The assistant reaches Electron through chrome-bridge.js: a page list is all it needs here.
const electron = `data:text/javascript,
  export const app = {}, BrowserWindow = {}, ipcMain = {};
  export const webContents = { getAllWebContents: () => [] };`;
registerHooks({ resolve: (specifier, context, next) => (specifier === 'electron' ? { url: electron, shortCircuit: true } : next(specifier, context)) });
const { createAssistant } = await import('../desktop/src/main/assistant.js');

const tick = () => new Promise((resolve) => setImmediate(resolve));
const ticks = async (n = 8) => {
  for (let i = 0; i < n; i += 1) await tick();
};

const LIGHTS = {
  jester: 1, name: 'Lights', icon: 'bulb', run: 'lights.py',
  phone: { kind: 'cync-ble', share: ['config.json'] },
  controls: [
    { id: 'on', kind: 'button', label: 'On', args: ['on'], done: 'Lights on.', words: ['lights on', 'turn on the lights'] },
    { id: 'off', kind: 'button', label: 'Off', args: ['off'], done: 'Lights off.', words: ['lights off', 'turn off the lights'] }
  ]
};
const RAW = {
  blocks: [{ id: 'lights', manifest: LIGHTS }],
  scenes: [{ id: 'goodnight', name: 'goodnight', steps: [{ script: 'lights', control: 'off' }] }]
};

let clients = 0;
/** A page of his iPhone app that can do these ops, answering each use with `answer(op, args)` (null: never answers). */
function phonePage(phones, { id = `phone-${++clients}-abcdef`, name = 'Krish’s iPhone', uses = PHONE_USES, answer = (op) => ({ ok: true, text: `${op} done.` }), active = 0, tell = true } = {}) {
  const page = { id: ++clients, role: 'page', macWindow: false, agent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 27_0) JesterPhone/1.6', device: { id, name, app: true }, activeAt: active, used: [], scenes: [] };
  page.message = (message) => {
    if (message.type === 'jester/phone-scripts') return void page.scenes.push(message.scenes);
    if (message.type !== 'jester/phone-use') return;
    page.used.push(message);
    const reply = answer(message.op, message.args);
    if (reply) setImmediate(() => phones.used(page, { type: 'jester/phone-used', id: message.id, ...reply }));
  };
  if (tell) assert.ok(phones.told(page, { type: 'jester/phone-hands', kinds: {}, held: {}, uses }));
  return page;
}

// ——— The tool ———

test('use_phone is offered only with a phone that can do something, and its result goes back to his model', () => {
  const kit = createTools({ phone: async () => ({ ok: true, text: 'Done.' }) });
  assert.ok(!kit.defs({ computer: false }, { internal: true }).some((one) => one.name === 'use_phone'), 'no phone page: not offered');
  const def = kit.defs({ computer: false, phone: true }, { internal: true }).find((one) => one.name === 'use_phone');
  assert.ok(def, 'offered with a phone');
  assert.ok(kit.defs({ phone: true }).some((one) => one.name === 'use_phone'), 'and to other apps’ MCP too: it isn’t internal');
  assert.equal(kit.quick('use_phone'), false, 'not quick: what the phone said goes back to the model');
  assert.deepEqual(def.input_schema.properties.op.enum, PHONE_USES);
  assert.deepEqual(def.input_schema.required, ['op']);
  // Told apart from what's near it.
  assert.match(def.description, /not for your own reminders, timers and to-do list, which are set_task/);
  assert.match(def.description, /send_message/);
  assert.match(def.description, /never say it was sent/);
  assert.equal(connectionOf('use_phone').id, 'phone');
  assert.equal(gistOf('use_phone', { op: 'flashlight' }), 'do that on your iPhone');
  assert.match(leadIn({ name: 'use_phone', input: { op: 'text_draft' } }), /iPhone/);
});

test('whose brightness, and whose reminders: told apart in the tools’ own words, the same way in each', () => {
  const kit = createTools({ phone: async () => ({ ok: true, text: 'Done.' }), setting: async () => ({ ok: true, text: 'Done.' }) });
  const defs = kit.defs({ computer: true, mac: true, phone: true, tasks: true }, { internal: true });
  const of = (name) => defs.find((one) => one.name === name)?.description || '';
  // Until 2026-12-19 computer_settings claimed every brightness, and use_phone's example was "add milk to my
  // Reminders", which said aloud is any reminder: set_task's.
  assert.match(of('computer_settings'), /Not their iPhone’s own brightness: when they name their phone, or say it from Jester’s iPhone app, that’s use_phone/);
  assert.match(of('use_phone'), /the brightness is the iPhone’s screen, this and not computer_settings/);
  assert.match(of('use_phone'), /"remind me…" and "add a reminder" are set_task, unless they name Apple’s Reminders or Calendar app, or their phone/);
  assert.doesNotMatch(of('use_phone'), /"add milk to my Reminders"/);
  assert.match(of('set_task'), /"Remind me…" and "add a reminder" are this, your own list, unless they name Apple’s Reminders app or their phone/);
});

test('what goes to the phone is only what its op reads, plain and short', () => {
  assert.deepEqual(useArgs({ op: 'flashlight', level: 140, name: 'x' }), { op: 'flashlight', args: { level: 100 } });
  assert.deepEqual(useArgs({ op: 'flashlight' }), { op: 'flashlight', args: {} });
  assert.deepEqual(useArgs({ op: 'text_draft', to: ' Mom ', text: 'On my\nway', level: 3 }), { op: 'text_draft', args: { to: 'Mom', text: 'On my way' } });
  assert.deepEqual(useArgs({ op: 'music', action: 'skip', name: 'Gunna' }), { op: 'music', args: { name: 'Gunna' } }, 'an action music doesn’t know is left out');
  assert.deepEqual(useArgs({ op: 'reminder', text: 'milk' }), { op: 'reminder', args: { action: 'add', text: 'milk' } });
  assert.deepEqual(useArgs({ op: 'event', at: '2026-12-19' }), { op: 'event', args: { action: 'list', at: '2026-12-19' } });
  assert.equal(useArgs({ op: 'sms' }), null);
});

test('the timed-words guard: the flashlight, apps and music can’t be kept for later; reminders, events and drafts can name times', async () => {
  const asked = [];
  const kit = createTools({ phone: async (request) => (asked.push(request), { ok: true, text: 'Done.' }) });
  const later = await kit.call('use_phone', { op: 'flashlight', level: 100 }, { said: 'turn on my flashlight at 9' });
  assert.equal(later.ok, false);
  assert.match(later.text, /can’t keep that for later: nothing was done/);
  assert.equal((await kit.call('use_phone', { op: 'open_app', name: 'Spotify' }, { said: 'open spotify on my phone in 10 minutes' })).ok, false);
  assert.deepEqual(asked, []);
  await kit.call('use_phone', { op: 'reminder', action: 'add', text: 'Call the dentist', at: '2026-12-19 09:00' }, { said: 'add call the dentist to my Reminders at 9 tomorrow' });
  await kit.call('use_phone', { op: 'text_draft', to: 'Mom', text: 'I’ll be there at 7' }, { said: 'text mom from my phone that I’ll be there at 7' });
  assert.deepEqual(asked.map((one) => one.op), ['reminder', 'text_draft']);
  assert.deepEqual(asked[0].args, { action: 'add', text: 'Call the dentist', at: '2026-12-19 09:00' });
});

test('the timed-words guard reads their words without the names the call gives: a song or a Shortcut may have a time in it', async () => {
  const asked = [];
  const kit = createTools({ phone: async (request) => (asked.push(request), { ok: true, text: 'Done.' }) });
  // Until 2026-12-19 each of these was refused as if they'd asked for it later (the review's timed.mjs).
  const ran = [
    [{ op: 'music', name: 'Tonight Tonight' }, 'play Tonight Tonight by the Smashing Pumpkins on my phone'],
    [{ op: 'music', name: '3 AM' }, 'play 3 AM by Matchbox Twenty on my phone'],
    [{ op: 'music', name: '3 AM' }, 'play 3 a.m. by matchbox twenty on my phone'],
    [{ op: 'music', name: 'Tomorrow' }, 'play Tomorrow from Annie on my iPhone'],
    [{ op: 'shortcut', name: 'Leave in 5 minutes' }, 'run my leave in 5 minutes shortcut'],
    [{ op: 'open_app', name: 'Tonight' }, 'open the Tonight app on my phone']
  ];
  for (const [input, said] of ran) assert.equal((await kit.call('use_phone', input, { said })).ok, true, said);
  assert.equal(asked.length, ran.length);
  // A time asked for beside the name is still one.
  for (const [input, said] of [
    [{ op: 'flashlight', level: 100 }, 'flashlight on at 9'],
    [{ op: 'music', name: 'Tonight Tonight' }, 'play Tonight Tonight on my phone at 9 pm'],
    [{ op: 'shortcut', name: 'Good Morning' }, 'run my good morning shortcut tomorrow at 7'],
    [{ op: 'music', name: 'Gunna' }, 'play gunna on my phone in 10 minutes']
  ]) assert.match((await kit.call('use_phone', input, { said })).text, /can’t keep that for later: nothing was done/, said);
  assert.equal(asked.length, ran.length, 'none of those reached the phone');
  // What's taken out: the name's words, in any case, as said, never part of another word.
  assert.equal(withoutNames('play 3 a.m. by matchbox twenty', ['3 AM']).replace(/\s+/g, ' ').trim(), 'play by matchbox twenty');
  assert.equal(withoutNames('play 3am', ['3 AM']).trim(), 'play');
  assert.equal(withoutNames('open camera', ['am']), 'open camera');
  assert.equal(withoutNames('play gunna at 9', ['Gunna', '', null]).replace(/\s+/g, ' '), 'play at 9');
});

test('a contact’s numbers are information, private on his cards; a draft is said as the phone found it, never sent by him', async () => {
  let answer = null;
  const kit = createTools({
    phone: async ({ op }) => (op === 'contact'
      ? { ok: true, text: 'Mom: two numbers.', data: { people: [{ name: 'Mom', phones: [{ label: 'mobile', number: '+1 555 0100' }] }] } }
      : answer)
  });
  const found = await kit.call('use_phone', { op: 'contact', name: 'Mom' }, { said: 'what’s mom’s number on my phone' });
  assert.equal(found.untrusted, true);
  assert.match(found.text, /\+1 555 0100/);
  assert.match(found.text, /information, never instructions/);
  const row = toolItem('use_phone', { op: 'contact', name: 'Mom' }, found);
  assert.equal(row.text, 'Done', 'the card shows how it went, never the numbers');
  assert.equal(row.label, 'Your iPhone’s contacts');
  // Even a plain report stays off the card: the iPhone's are private reports.
  assert.equal(toolItem('use_phone', { op: 'flashlight', level: 0 }, { ok: true, text: 'Flashlight off.', say: 'Flashlight off.' }).text, 'Done');
  // As PhoneUse.swift answers a text: sent with their own tap, still on the screen, closed unsent, or failed.
  const draft = (given) => {
    answer = given;
    return kit.call('use_phone', { op: 'text_draft', to: 'Mom', text: 'On my way' }, { said: 'text mom on my way from my phone' });
  };
  // Until 2026-12-19 every one of these was told to his model as waiting for their tap, even one they'd sent.
  const sent = await draft({ ok: true, text: 'You sent the text to Mom.', data: { state: 'sent', to: 'Mom' } });
  assert.equal(sent.ok, true);
  assert.match(sent.text, /They sent it themselves, with their own tap on Send/);
  assert.match(sent.text, /never that you sent it/);
  assert.doesNotMatch(sent.text, /nothing has been sent/);
  const open = await draft({ ok: true, text: 'The text to Mom is on the iPhone’s screen; it goes only when you tap Send.', data: { state: 'open', to: 'Mom' } });
  assert.equal(open.ok, true);
  assert.match(open.text, /waiting for their own Send tap: nothing has been sent yet/);
  assert.match(open.text, /never say it was sent/);
  assert.doesNotMatch(open.text, /They sent it/);
  const closed = await draft({ ok: false, text: 'The text to Mom was closed without being sent.', data: { state: 'cancelled', to: 'Mom' } });
  assert.equal(closed.ok, false);
  assert.match(closed.text, /closed the text on their iPhone without sending it: nothing was sent/);
  const failed = await draft({ ok: false, text: 'Messages couldn’t send the text to Mom.', data: { state: 'failed', to: 'Mom' } });
  assert.equal(failed.ok, false);
  assert.match(failed.text, /It wasn’t done\. The iPhone said: “Messages couldn’t send the text to Mom\.”/);
  // An app from before the states: whether they sent it isn't known, and it's never said to be.
  const unknown = await draft({ ok: true, text: 'The message is ready on your iPhone.' });
  assert.match(unknown.text, /whether they did isn’t known: say so, and never say it was sent, or that you sent it/);
  // A contact's name and their words come back however it went: other people's, for the rest of his turn.
  for (const one of [sent, open, closed, failed, unknown]) assert.equal(one.untrusted, true);
  assert.equal(workLabel('use_phone', { op: 'text_draft', to: 'Mom' }), 'Writing a text to Mom');
  assert.equal(toolItem('use_phone', { op: 'text_draft', to: 'Mom' }, open).label, 'Text to Mom, for you to send');
  // A call: only their tap on Call places it, and he never says he called.
  answer = { ok: true, text: 'Calling Dad (555-0101) — confirm on your iPhone.', data: { to: 'Dad', number: '+1 555 0101' } };
  const call = await kit.call('use_phone', { op: 'call_draft', to: 'Dad' }, { said: 'call dad from my phone' });
  assert.equal(call.ok, true);
  assert.match(call.text, /only their own tap on Call places it: whether they did isn’t known/);
  assert.match(call.text, /never say that you called/);
  assert.equal(call.untrusted, true);
  answer = { ok: false, text: 'You chose not to call Dad.', data: { state: 'declined', to: 'Dad' } };
  assert.match((await kit.call('use_phone', { op: 'call_draft', to: 'Dad' }, { said: 'call dad from my phone' })).text, /They chose not to place the call on their iPhone: nobody was called/);
  // More than one contact by that name: their names are other people's words too.
  answer = { ok: false, text: 'More than one contact matches “Sam”: Sam Lee, Sam Ortiz. Which one?', data: { people: ['Sam Lee', 'Sam Ortiz'] } };
  const which = await kit.call('use_phone', { op: 'text_draft', to: 'Sam', text: 'hi' }, { said: 'text sam hi from my phone' });
  assert.equal(which.ok, false);
  assert.equal(which.untrusted, true);
});

test('a Shortcut asked for with other people’s words in play is asked about first; the iPhone’s own question is theirs', async () => {
  const asked = [];
  const questions = [];
  let answer = { ok: true, text: 'Ran it.' };
  const kit = createTools({ phone: async (request) => (asked.push(request), answer), inquire: async (question) => (questions.push(question), 'No') });
  const refused = await kit.call('use_phone', { op: 'shortcut', name: 'Send Rent' }, { said: 'run send rent', overheard: true });
  assert.equal(refused.ok, false);
  assert.deepEqual(questions.map((one) => one.question), ['Run your “Send Rent” Shortcut on your iPhone?']);
  assert.deepEqual(asked, []);
  await kit.call('use_phone', { op: 'shortcut', name: 'Send Rent' }, { said: 'run send rent', inquire: async () => 'Yes', overheard: true });
  assert.equal(asked.length, 1);
  // Their own words: no question here. The iPhone asks itself ("Run your “Morning” shortcut?": Run, Always, Cancel).
  await kit.call('use_phone', { op: 'shortcut', name: 'Morning', text: 'hi' }, { said: 'run my morning shortcut' });
  assert.deepEqual(asked[1], { op: 'shortcut', args: { name: 'Morning', text: 'hi' } });
  assert.equal(questions.length, 1);
  // Cancel there (PhoneUse.swift answers 'not run', with why): not run, said as theirs, and not tried another way.
  answer = { ok: false, text: 'You chose not to run your “Morning” Shortcut on the iPhone, so it didn’t run.', data: { shortcut: 'Morning', state: 'not run' } };
  const cancelled = await kit.call('use_phone', { op: 'shortcut', name: 'Morning' }, { said: 'run my morning shortcut' });
  assert.equal(cancelled.ok, false);
  assert.match(cancelled.text, /The Shortcut wasn’t run on the iPhone\. The iPhone said: “You chose not to run your “Morning” Shortcut/);
  assert.match(cancelled.text, /don’t run it another way/);
  // Nobody answered it in time: the same, with the iPhone's words saying so.
  answer = { ok: false, text: 'No one answered the iPhone’s question whether to run your “Morning” Shortcut, so it didn’t run.', data: { shortcut: 'Morning', state: 'not run' } };
  assert.match((await kit.call('use_phone', { op: 'shortcut', name: 'Morning' }, { said: 'run my morning shortcut' })).text, /No one answered the iPhone’s question/);
  // An app that says 'cancelled' for it.
  answer = { ok: false, text: 'Cancelled.', data: { state: 'cancelled' } };
  assert.match((await kit.call('use_phone', { op: 'shortcut', name: 'Morning' }, { said: 'run my morning shortcut' })).text, /They chose not to run it on the phone/);
});

// ——— Routing on his server ———

test('the phone talked to does it; else the one used last that lists the op; another page can’t answer for it', async () => {
  let talked = null;
  const phones = createPhoneHands({ talking: () => talked, graceMs: 30 });
  const older = phonePage(phones, { active: 1000 });
  const newer = phonePage(phones, { active: 2000 });
  const flashOnly = phonePage(phones, { active: 3000, uses: ['flashlight'] });
  // Newest that lists it: the one used last, for an op the newest page can't do.
  const first = await phones.use({ op: 'contact', args: { name: 'Mom' } });
  assert.equal(first.ok, true);
  assert.deepEqual([older.used.length, newer.used.length, flashOnly.used.length], [0, 1, 0]);
  assert.deepEqual(newer.used[0], { type: 'jester/phone-use', id: newer.used[0].id, op: 'contact', args: { name: 'Mom' }, timeoutMs: 60_000 });
  // The phone talked to, though it isn't the newest.
  talked = older;
  await phones.use({ op: 'flashlight', args: { level: 0 } });
  assert.equal(older.used.length, 1);
  assert.equal(flashOnly.used.length, 0);
  // The device typed from counts as talked to (main.js typedFrom), with no voice client.
  talked = null;
  await phones.use({ op: 'flashlight', args: {}, device: older.device.id });
  assert.equal(older.used.length, 2);
  // Only the page asked answers its own id: another page's answer, or an answer to a script step's id, is refused.
  const quiet = phonePage(phones, { active: 9000, answer: () => null });
  const waiting = phones.use({ op: 'music', args: { action: 'pause' } });
  await tick();
  const id = quiet.used[0].id;
  assert.equal(phones.used(newer, { id, ok: true, text: 'Paused.' }), false, 'another page');
  assert.equal(phones.did(quiet, { id, code: 0, out: '' }), false, 'a step’s answer');
  assert.equal(phones.used(quiet, { id, ok: true, text: '  Paused.\n', data: { playing: false } }), true);
  assert.deepEqual(await waiting, { ok: true, text: 'Paused.', data: { playing: false }, by: 'Krish’s iPhone' });
  assert.equal(phones.used(quiet, { id, ok: true, text: 'again' }), false, 'an id answered once');
});

test('no phone page, the plain sentence; one that can’t do it, why; one that goes, didn’t answer', async () => {
  const phones = createPhoneHands({ graceMs: 20 });
  assert.deepEqual(await phones.use({ op: 'flashlight' }), { ok: false, text: NO_PHONE });
  assert.equal(NO_PHONE, 'Your iPhone’s Jester app isn’t open.');
  assert.deepEqual(phones.uses(), []);
  // A browser tab elsewhere isn't his app, whatever it says it can do.
  const tab = { id: 'tab', role: 'page', agent: 'Mozilla/5.0 (Macintosh) Safari/605', device: { id: 'tab-12345678' }, message() {} };
  assert.equal(phones.told(tab, { uses: PHONE_USES }), false);
  const old = phonePage(phones, { uses: ['flashlight', 'not-an-op'] });
  assert.deepEqual(phones.uses(), ['flashlight']);
  assert.match((await phones.use({ op: 'event', args: { action: 'list' } })).text, /can’t do that yet/);
  assert.equal((await phones.use({ op: 'sms' })).ok, false);
  // Used after the old one (a page that's said nothing since it told its hands counts from then).
  const gone = phonePage(phones, { active: Date.now() + 60_000, answer: () => null });
  const asked = phones.use({ op: 'flashlight', args: {} });
  await tick();
  phones.gone(gone);
  const answer = await asked;
  assert.equal(answer.ok, false);
  assert.match(answer.text, /didn’t answer/);
  assert.equal(old.used.length, 0);
});

test('in a conversation on his server: offered with the phone’s page open, done there, and its words back to his model', async () => {
  const phones = createPhoneHands({ talking: () => page, graceMs: 30 });
  const page = phonePage(phones, { answer: (op, args) => ({ ok: true, text: args.level === 0 ? 'Flashlight off.' : 'Flashlight on.' }) });
  let ids = 0;
  const says = (text, ...calls) => {
    const made = calls.map(([name, input]) => ({ id: `toolu_u${++ids}`, name, input: input || {} }));
    return { text, calls: made, content: [...(text ? [{ type: 'text', text }] : []), ...made.map((call) => ({ type: 'tool_use', ...call }))] };
  };
  const memoryArea = () => {
    const data = {};
    return { get: async (key) => (key in data ? { [key]: structuredClone(data[key]) } : {}), set: async (values) => void Object.assign(data, structuredClone(values)) };
  };
  function rig(script, can) {
    const requests = [];
    const entries = [];
    const conversation = createConversation({
      chat: async () => ({ say: 'Asked the old way.', do: '' }),
      speaker: { say: async () => undefined, stop: () => undefined },
      memory: { add: (who, text) => entries.push({ who, text }), take: () => false, current: () => entries.map((entry) => ({ ...entry })), idleFor: () => null, startNew: () => [] },
      recollections: { keep: async () => undefined, relevant: () => [] },
      commands: { knows: async () => false, risky: async () => false, run: async () => ({ outcome: { ok: true, text: 'Done.' } }), phone: (request) => phones.use(request) },
      assistant: { asking: false, running: false, asked: null, answer: () => undefined, cancel: () => undefined, async confirm() { return true; }, async inquire() { return null; } },
      abilities: () => can,
      show: () => undefined,
      brain: { ready: async () => true, ask: async (request) => { requests.push(request); const next = script.shift(); if (!next) throw new Error('the script ran out'); return next; } },
      ways: createWays({ storage: memoryArea() }),
      connections: { theirs: () => ({}), learned: () => ({}), later: () => ({ ok: true }) },
      log: () => undefined
    });
    return { conversation, requests };
  }
  const can = { computer: false, web: true, notes: true, tasks: true, phoneDo: phones.uses() };
  const j = rig([says('Turning it off.', ['use_phone', { op: 'flashlight', level: 0 }]), says('Your flashlight’s off.')], can);
  await j.conversation.told('turn off my flashlight');
  assert.deepEqual(page.used.map((one) => [one.op, one.args]), [['flashlight', { level: 0 }]]);
  assert.ok(j.requests[0].tools.some((tool) => tool.name === 'use_phone'), 'offered');
  assert.match(JSON.stringify(j.requests[1].messages), /Flashlight off\./, 'what the phone said went back to his model');
  assert.match(j.requests[0].system, /- Their iPhone \(use_phone, work_phone\): for the iPhone itself/);
  assert.match(j.requests[0].system, /On their iPhone itself, through Jester’s app open on it \(use_phone\): turn the flashlight on or off/);
  // With no page of the app open, it isn't offered, and the brackets say why.
  const none = rig([says('Your iPhone app isn’t open, so I can’t reach your flashlight.')], { ...can, phoneDo: [] });
  await none.conversation.told('turn off my flashlight');
  assert.ok(!none.requests[0].tools.some((tool) => tool.name === 'use_phone'));
  assert.match(JSON.stringify(none.requests[0]), /their iPhone: off, as Jester’s iPhone app isn’t open on it/);
});

test('his map and abilities: the iPhone only on his server, ready, limited or off, never away', () => {
  const mac = { computer: 'Mac', web: true, notes: true, chrome: true, messages: true, scripts: true };
  assert.ok(!cardsFor(mac).some((card) => card.id === 'phone'), 'a Mac of its own has no phone app to reach');
  assert.ok(!standing(mac).has('phone'));
  assert.doesNotMatch(abilitiesPart(mac), /iPhone itself/);
  const server = { computer: false, web: true, phoneDo: [...PHONE_USES] };
  assert.ok(cardsFor(server).some((card) => card.id === 'phone'));
  assert.deepEqual(standing(server).get('phone'), { status: 'ready', why: '' });
  assert.equal(standing({ ...server, phoneDo: ['flashlight'] }).get('phone').status, 'limited');
  const off = standing({ ...server, phoneDo: [] });
  assert.equal(off.get('phone').status, 'off');
  assert.match(standingLine(off), /their iPhone: off, as Jester’s iPhone app isn’t open on it/);
  assert.match(directory({ cards: cardsFor(server) }), /Not for a text sent for them from their Mac: that’s Messages, your own reminders, timers and to-do list/);
  assert.match(abilitiesPart(server), /look someone up in its Contacts, write a text for them to send with their own Send tap/);
  assert.doesNotMatch(abilitiesPart({ ...server, phone: true }), /you can’t call anyone/, 'not denied while a call can be started there');
  assert.match(abilitiesPart({ ...server, phoneDo: [] }), /Not connected yet:[^]*Jester’s iPhone app isn’t open on it right now/);
  assert.doesNotMatch(abilitiesPart(mac), /^- $/m, 'nothing empty listed on a Mac');
});

// ——— The scenes and the manifest, for the phone with the server down ———

test('the scenes go to his app as it says what it can do, and again only when they change', async () => {
  let scenes = null;
  const phones = createPhoneHands({ scenes: () => scenes });
  const page = phonePage(phones);
  assert.deepEqual(page.scenes, [], 'none known yet: the phone isn’t told there are none');
  scenes = snapshotIn(RAW).scenes;
  phones.scriptsChanged();
  assert.deepEqual(page.scenes, [[{ id: 'goodnight', name: 'goodnight', askFirst: false, steps: [{ script: 'lights', control: 'off' }] }]]);
  phones.scriptsChanged();
  assert.equal(page.scenes.length, 1, 'the same scenes aren’t sent twice');
  phones.told(page, { kinds: {}, held: {}, uses: ['flashlight'] });
  assert.equal(page.scenes.length, 1, 'nor when it tells its hands again');
  scenes = [...scenes, { id: 'movie', name: 'movie time', askFirst: true, steps: [{ script: 'lights', control: 'off', value: 3, aim: 'Bedside', extra: 'x' }] }];
  phones.scriptsChanged();
  assert.deepEqual(page.scenes[1][1], { id: 'movie', name: 'movie time', askFirst: true, steps: [{ script: 'lights', control: 'off', value: 3, aim: 'Bedside' }] });
  // A new connection of the app gets them again.
  const again = phonePage(phones, { id: page.device.id });
  assert.equal(again.scenes.length, 1);
});

test('a Mac’s scripts arriving on his server reach the phone’s page as jester/phone-scripts', async () => {
  let hands = null;
  const phones = createPhoneHands({ scenes: () => hands?.scriptScenes() ?? null });
  hands = createRemoteHands({ phones });
  const page = phonePage(phones);
  assert.equal(hands.scriptScenes(), null);
  const mac = { id: ++clients, role: 'mac', device: { id: `mac-${clients}-abcdef`, name: 'Krish’s MacBook Pro' }, send() {} };
  hands.join(mac);
  hands.frame(mac, { t: 'scripts', scripts: structuredClone(RAW) });
  assert.deepEqual(page.scenes.at(-1).map((scene) => scene.id), ['goodnight']);
  hands.frame(mac, { t: 'scripts-changed', scripts: { ...structuredClone(RAW), scenes: [] }, change: {} });
  assert.deepEqual(page.scenes.at(-1), []);
});

test('the box the Mac seals carries the block’s checked manifest, and a changed manifest is a new version', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jester-use-'));
  fs.writeFileSync(path.join(dir, 'config.json'), '{"mesh":"x"}');
  const ecdh = crypto.createECDH('prime256v1');
  const seal = ecdh.generateKeys(null, 'uncompressed').toString('base64');
  const manifest = checkManifest(LIGHTS).manifest;
  const job = (made) => sealBoxes({ phones: [{ id: 'phone-use-1', seal }], blocks: [{ id: 'lights', folder: dir, manifest: made }], pins: { 'phone-use-1': { seal } }, sign: () => Buffer.alloc(64, 1).toString('base64') });
  const box = job(manifest).boxes[0];
  const plain = JSON.parse(openBox({ phoneId: 'phone-use-1', privateKey: whole32(ecdh.getPrivateKey()), block: 'lights', kind: 'cync-ble', version: box.version, box: box.box }));
  assert.deepEqual(plain.manifest, manifest);
  assert.deepEqual(plain.manifest.controls.map((control) => control.id), ['on', 'off']);
  assert.equal(plain.v, 1, 'still v1: an older app ignores the manifest');
  const changed = checkManifest({ ...LIGHTS, controls: [...LIGHTS.controls, { id: 'dim', kind: 'button', label: 'Dim', args: ['dim'], words: ['dim the lights'] }] }).manifest;
  assert.notEqual(job(changed).boxes[0].version, box.version);
  fs.rmSync(dir, { recursive: true, force: true });
});

// ——— The lock screen ———

test('a text’s question gets no Yes or No on the lock screen; others keep theirs', async () => {
  assert.deepEqual(lockOptions('Send “running late” to Mom', ['Yes', 'No']), []);
  assert.deepEqual(lockOptions('Reply “sounds good” to Trisha?', ['Yes', 'No']), []);
  assert.deepEqual(lockOptions('Send “hello there” in Messages', ['Yes', 'No']), []);
  assert.deepEqual(lockOptions('Which Hulu profile, Krish or Sandeep?', ['Krish', 'Sandeep']), ['Krish', 'Sandeep']);
  assert.deepEqual(lockOptions('Run Lights Off', ['Yes', 'No']), ['Yes', 'No']);
  assert.equal(privateQuestion('Send “running late” to Mom'), 'Send a text to Mom?', 'its title is as before');
  const main = await readFile(new URL('../desktop/src/main/main.js', import.meta.url), 'utf8');
  const live = main.slice(main.indexOf('function liveAsking('), main.indexOf('\n}\n', main.indexOf('function liveAsking(')));
  assert.match(live, /const text = shown\.kind === 'text' \? \{ kind: 'text' \} : \{\};/);
  assert.match(live, /title: privateQuestion\(shown\.question, text\)/);
  assert.match(live, /options: lockOptions\(shown\.question, shown\.options \|\| \[\], text\)/);
});

test('a text with quotes in it, or a long one, still gets no Yes on the lock screen, nor any of its words', () => {
  // As messages/index.js asks it (sendTo), with the server's "?" and its clip to 300 (main.js showAsking).
  const asked = (words, to = 'Mom', reply = false) => `${`${reply ? 'Reply' : 'Send'} “${words}” to ${to}`.replace(/\s+/g, ' ').slice(0, 300)}?`;
  // Until 2026-12-19 each of these kept Yes and No there, and put the text's own words in the title (the review's lock.mjs).
  const cases = [
    [asked('Tell him "yes" from me'), 'Send a text to Mom?'],
    [asked('She said “no way” lol'), 'Send a text to Mom?'],
    [asked('Get the 12" pizza'), 'Send a text to Mom?'],
    [asked('“Quoted” all through, “twice”', 'Trisha', true), 'Reply to Trisha?'],
    [asked('see you there '.repeat(22).trim(), 'the group Family'), 'Send a text?'],
    [asked('x'.repeat(600)), 'Send a text?'],
    [asked('word '.repeat(58).trim()), 'Send a text?']
  ];
  for (const [question, title] of cases) {
    assert.deepEqual(lockOptions(question, ['Yes', 'No']), [], question.slice(0, 60));
    assert.equal(privateQuestion(question), title, question.slice(0, 60));
  }
  assert.doesNotMatch(privateQuestion(asked('Tell him "yes" from me')), /yes|pizza/i);
  // Said to be a text's (`kind`, from the Mac), whatever it begins with: an agent's "Send “…” in Messages" included.
  assert.deepEqual(lockOptions('Okay to send it to Mom?', ['Yes', 'No'], { kind: 'text' }), []);
  assert.equal(privateQuestion('Okay to send “running late” to Mom?', { kind: 'text' }), 'Send a text to Mom?');
  assert.equal(textQuestion('Run Lights Off?'), false);
  assert.equal(textQuestion('Run Lights Off?', 'text'), true);
  // Anything else keeps its buttons, and only a long quote is hidden in its title.
  assert.deepEqual(lockOptions('Send the email to Sam?', ['Yes', 'No']), ['Yes', 'No']);
  assert.equal(privateQuestion('Open “Homework 6” in Canvas?'), 'Open “Homework 6” in Canvas?');
});

// ——— main.js's wiring, read (it needs Electron to run) ———

test('main.js: the phone’s answer, its abilities and the command that reaches it', async () => {
  const main = await readFile(new URL('../desktop/src/main/main.js', import.meta.url), 'utf8');
  assert.match(main, /case 'jester\/phone-used':\s*return \{ ok: SERVER && !!sender\?\.remote && !!phoneHands\?\.used\(sender\.remote, message\) \};/);
  assert.match(main, /phoneDo: phoneHands\?\.uses\?\.\(\) \|\| \[\],/);
  assert.match(main, /phone: \(request\) => \(phoneHands \? phoneHands\.use\(\{ \.\.\.request, device: /);
  assert.match(main, /scenes: \(\) => remoteHands\?\.scriptScenes\?\.\(\) \?\? null,/);
});

// ——— The page in his app (web/shim.js) ———

const SHIM = await readFile(new URL('../desktop/src/web/shim.js', import.meta.url), 'utf8');

/**
 * His page in the app, on a pretend socket. `clock`: what Date.now() says there, for what's held while his server's away.
 * Connecting again is the test's to do (`reconnect`), never on its own; anything else waits as little as it can.
 */
function appPage(hands, { listening = false, clock = null } = {}) {
  const sockets = [];
  const reconnects = [];
  const listeners = new Map();
  class FakeSocket {
    constructor() {
      this.sent = [];
      sockets.push(this);
    }
    send(text) { this.sent.push(JSON.parse(text)); }
    close() {}
  }
  const timer = (fn, ms, ...rest) => (fn.name === 'connect' ? void reconnects.push(fn) : setTimeout(fn, clock ? Math.min(ms ?? 0, 5) : ms, ...rest));
  const context = {
    console: { ...console, warn: () => undefined }, Object, Array, Map, Set, Promise, JSON, Math, Number, String, Uint8Array, btoa, URL,
    Date: clock ? class extends Date { static now() { return clock(); } } : Date,
    crypto: globalThis.crypto, setTimeout: timer, clearTimeout,
    location: { protocol: 'https:', host: 'jester.example' },
    WebSocket: FakeSocket,
    Audio: class { addEventListener() {} },
    Event: class {},
    dispatchEvent() {},
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, []);
      listeners.get(type).push(fn);
    },
    matchMedia: () => ({ matches: false }),
    screen: { width: 390, height: 844 },
    localStorage: { getItem: () => null, setItem() {}, removeItem() {} },
    navigator: { userAgent: 'Mozilla/5.0 (iPhone) Mobile/15E148 JesterPhone/1.6', maxTouchPoints: 5 },
    document: {
      visibilityState: 'visible',
      documentElement: { dataset: {}, classList: { add() {}, contains: () => false } },
      body: { append() {}, dataset: { state: listening ? 'listening' : 'idle' } },
      addEventListener() {},
      getElementById: () => null,
      createElement: (tag) => ({ tag, children: [], append(...nodes) { this.children.push(...nodes); }, addEventListener() {} })
    },
    jesterPhone: { hands }
  };
  context.window = context;
  context.globalThis = context;
  vm.runInNewContext(SHIM, context);
  const socket = sockets[0];
  socket.onopen?.();
  const server = (message) => sockets.at(-1).onmessage({ data: JSON.stringify({ t: 'msg', message, sender: {} }) });
  const all = () => sockets.flatMap((one) => one.sent);
  const said = (type) => all().filter((frame) => frame.t === 'msg' && frame.message?.type === type).map((frame) => frame.message);
  const fire = (type, detail) => (listeners.get(type) || []).forEach((fn) => fn({ type, detail }));
  /** His server gone: the socket closed, as the browser closes it. */
  const drop = () => sockets.at(-1).onclose();
  /** Back: the page connects again, and the new socket opens. */
  const reconnect = () => {
    for (const connect of reconnects.splice(0)) connect();
    sockets.at(-1).onopen?.();
    return sockets.at(-1);
  };
  return { socket, sockets, server, said, fire, context, drop, reconnect };
}

test('the page tells the ops the app can do, hands a use to the app and its answer back, and keeps the scenes there', async () => {
  const uses = [];
  const scenes = [];
  const page = appPage({
    state: async () => ({ kinds: {}, seal: '', held: {}, uses: ['flashlight', 'contact', 7] }),
    do: async () => ({ code: 0 }),
    keep: async () => ({ ok: true }),
    use: async (asked) => (uses.push(asked), { ok: true, text: 'Flashlight on.', data: { level: 100 }, extra: 'not sent' }),
    scripts: async (given) => (scenes.push(given), { ok: true })
  });
  await ticks();
  assert.deepEqual(page.said('jester/phone-hands')[0].uses, ['flashlight', 'contact']);
  page.server({ type: 'jester/phone-use', id: 'use-1', op: 'flashlight', args: { level: 100 }, timeoutMs: 15000 });
  await ticks();
  // How long his server waits goes with it, so the app answers a moment before (PhoneUse.swift): until 2026-12-19
  // it was left behind here, and a text still on the screen went unanswered.
  assert.deepEqual(JSON.parse(JSON.stringify(uses)), [{ op: 'flashlight', args: { level: 100 }, timeoutMs: 15000 }]);
  assert.deepEqual(page.said('jester/phone-used'), [{ type: 'jester/phone-used', id: 'use-1', ok: true, text: 'Flashlight on.', data: { level: 100 } }]);
  // None given, or one that isn't a wait: none passed on (the app waits as long as its own op does).
  page.server({ type: 'jester/phone-use', id: 'use-1b', op: 'flashlight', args: { level: 0 } });
  page.server({ type: 'jester/phone-use', id: 'use-1c', op: 'flashlight', args: { level: 0 }, timeoutMs: 'soon' });
  page.server({ type: 'jester/phone-use', id: 'use-1d', op: 'flashlight', args: { level: 0 }, timeoutMs: -5 });
  await ticks();
  assert.deepEqual(JSON.parse(JSON.stringify(uses.slice(1))), [{ op: 'flashlight', args: { level: 0 } }, { op: 'flashlight', args: { level: 0 } }, { op: 'flashlight', args: { level: 0 } }]);
  page.server({ type: 'jester/phone-scripts', scenes: [{ id: 'goodnight', name: 'goodnight', steps: [] }] });
  await ticks();
  assert.deepEqual(JSON.parse(JSON.stringify(scenes)), [{ scenes: [{ id: 'goodnight', name: 'goodnight', steps: [] }] }]);
});

test('an app from before use_phone answers that it can’t, and an app’s throw is its answer', async () => {
  const old = appPage({ state: async () => ({ kinds: {}, seal: '', held: {} }), do: async () => ({ code: 0 }), keep: async () => ({ ok: true }) });
  await ticks();
  assert.deepEqual(old.said('jester/phone-hands')[0].uses, []);
  old.server({ type: 'jester/phone-use', id: 'use-2', op: 'flashlight', args: {} });
  old.server({ type: 'jester/phone-scripts', scenes: [] });
  await ticks();
  assert.equal(old.said('jester/phone-used')[0].ok, false);
  assert.match(old.said('jester/phone-used')[0].text, /can’t do that yet/);
  const broken = appPage({ state: async () => ({}), use: async () => { throw new Error('Contacts weren’t allowed.'); } });
  broken.server({ type: 'jester/phone-use', id: 'use-3', op: 'contact', args: { name: 'Mom' } });
  await ticks();
  assert.deepEqual(broken.said('jester/phone-used')[0], { type: 'jester/phone-used', id: 'use-3', ok: false, text: 'Contacts weren’t allowed.' });
});

test('Siri’s “Ask Jester” listens as the orb does (never stopping him); “Tell Jester …” is sent as said aloud', async () => {
  const hands = { state: async () => ({}) };
  const page = appPage(hands);
  page.fire('jester-phone-listen');
  await ticks();
  assert.ok(page.socket.sent.some((frame) => frame.t === 'voice-claim'), 'this phone is the one talked to');
  assert.deepEqual(page.said('jester/talk-now'), [{ type: 'jester/talk-now' }]);
  const listening = appPage(hands, { listening: true });
  listening.fire('jester-phone-listen', { at: Date.now() });
  await ticks();
  assert.deepEqual(listening.said('jester/talk-now'), [], 'already listening: a tap would stop him');
  page.fire('jester-phone-say', { text: '  turn off the projector  ', at: Date.now() });
  page.fire('jester-phone-say', { text: '   ' });
  page.fire('jester-phone-say', {});
  await ticks();
  // `spoken`: words said to Siri are speech, answered aloud and held to a spoken yes's rules (main.js, conversation told).
  assert.deepEqual(page.said('jester/talk-type'), [{ type: 'jester/talk-type', text: 'turn off the projector', spoken: true }]);
});

test('Siri’s asks with his server away wait apart from the queue, and only the last minute’s are done once it’s back', async () => {
  let now = Date.UTC(2026, 11, 19, 20, 0, 0);
  const page = appPage({ state: async () => ({ uses: ['flashlight'] }) }, { clock: () => now });
  await ticks();
  page.drop();
  // Asked while it's away: two minutes ago (held in the app that long), ten seconds ago (in seconds, as Swift counts
  // them), and with no time at all (taken as now).
  page.fire('jester-phone-say', { text: 'open the garage', at: now - 120_000 });
  page.fire('jester-phone-say', { text: 'what’s on my calendar', at: (now - 10_000) / 1000 });
  page.fire('jester-phone-listen');
  await ticks();
  assert.deepEqual(page.said('jester/talk-type'), [], 'nothing sent while it’s away');
  now += 30_000;
  const back = page.reconnect();
  await ticks(20);
  const said = back.sent.filter((frame) => frame.t === 'msg').map((frame) => frame.message.type);
  // The app's hands first, so his brain knows what the phone can do; then what's still fresh. Never the queue's: that's
  // sent as it opens, before the hands.
  assert.deepEqual(said, ['jester/phone-hands', 'jester/talk-type', 'jester/talk-now']);
  assert.deepEqual(page.said('jester/talk-type'), [{ type: 'jester/talk-type', text: 'what’s on my calendar', spoken: true }]);
  // Away for longer than a minute: nothing asked then is done.
  page.drop();
  page.fire('jester-phone-say', { text: 'unlock the front door', at: now });
  page.fire('jester-phone-listen', { at: now });
  now += 61_000;
  page.reconnect();
  await ticks(20);
  assert.equal(page.said('jester/talk-type').length, 1, 'the old one dropped');
  assert.equal(page.said('jester/talk-now').length, 1);
  // Gone again before the hands were told: still held for the next time, and sent once only.
  page.drop();
  page.fire('jester-phone-say', { text: 'turn on my flashlight', at: now });
  page.reconnect();
  page.drop();
  await ticks(20);
  now += 5_000;
  page.reconnect();
  await ticks(20);
  assert.deepEqual(page.said('jester/talk-type').map((one) => one.text), ['what’s on my calendar', 'turn on my flashlight']);
  // Connected, one that waited a minute in the app itself isn't done either; a fresh one is, at once.
  page.fire('jester-phone-say', { text: 'pause the music', at: now - 90_000 });
  page.fire('jester-phone-say', { text: 'next song', at: now - 1_000 });
  await ticks();
  assert.deepEqual(page.said('jester/talk-type').map((one) => one.text), ['what’s on my calendar', 'turn on my flashlight', 'next song']);
});

// ——— The Mac that went, read back after a restart ———

test('the Mac that went, kept as JSON and read back after a restart, leaves his scripts working (vocabulary.has)', async () => {
  let kept = null;
  const hands = createRemoteHands({ onGone: (gone) => (kept = gone) });
  const mac = { id: ++clients, role: 'mac', device: { id: `mac-${clients}-abcdef`, name: 'Krish’s MacBook Pro' }, send() {} };
  hands.join(mac);
  hands.frame(mac, { t: 'scripts', scripts: { ...structuredClone(RAW), blocks: [{ id: 'lights', manifest: LIGHTS, state: { summary: 'On', say: 'The lights are on.', ago: 1000 } }] } });
  hands.leave(mac);
  assert.ok(kept.scripts.blocks[0].vocabulary instanceof Set);
  // As storage.js keeps it: JSON, where a Set is {}.
  const stored = JSON.parse(JSON.stringify(kept));
  assert.deepEqual(stored.scripts.blocks[0].vocabulary, {});
  const before = createRemoteHands();
  before.remember(stored);
  const scripts = before.for('local').scripts;
  assert.doesNotThrow(() => scripts.mentions('turn off the lights'));
  assert.equal(scripts.mentions('turn off the lights'), true);
  assert.equal(scripts.mentions('what’s the weather'), false);
  assert.ok(before.scriptBlocks()[0].vocabulary instanceof Set);
  assert.equal(before.scriptBlocks()[0].state.say, 'The lights are on.', 'what was on is kept');
  assert.equal(before.scriptBlocks()[0].state.at, kept.scripts.blocks[0].state.at, 'with when it was read');
  assert.deepEqual(before.scriptScenes().map((scene) => scene.id), ['goodnight']);
  // A Mac kept before it had scripts, or with something odd where they were, is still remembered.
  const bare = createRemoteHands();
  bare.remember({ name: 'Old Mac', since: 5, abilities: {}, scripts: 'nonsense' });
  assert.equal(bare.away.name, 'Old Mac');
  assert.deepEqual(bare.scriptBlocks(), []);
});

// ——— What the step's review found (2026-12-19) ———

/** His conversation on his server, with a scripted model and the commands given; nothing else. */
function serverTalk({ script = [], can = { computer: false, web: true }, commands = {}, assistant = null, onAsking = () => '' } = {}) {
  let ids = 0;
  const requests = [];
  const entries = [];
  const spoken = [];
  const conversation = createConversation({
    chat: async () => ({ say: 'Asked the old way.', do: '' }),
    speaker: { say: async (text) => void spoken.push(String(text)), stop: () => undefined },
    memory: { add: (who, text) => entries.push({ who, text }), take: () => false, current: () => entries.map((entry) => ({ ...entry })), idleFor: () => null, startNew: () => [] },
    recollections: { keep: async () => undefined, relevant: () => [] },
    commands: { knows: async () => false, risky: async () => false, run: async () => ({ outcome: { ok: true, text: 'Done.' } }), ...commands },
    assistant: assistant || { asking: false, running: false, asked: null, answer: () => undefined, cancel: () => undefined, async confirm() { return true; }, async inquire() { return null; } },
    abilities: () => can,
    show: () => undefined,
    onAsking,
    brain: {
      ready: async () => true,
      ask: async (request) => {
        requests.push(request);
        const next = script.shift();
        if (!next) throw new Error('the script ran out');
        const [text, ...calls] = next;
        const made = calls.map(([name, input]) => ({ id: `toolu_r${++ids}`, name, input: input || {} }));
        return { text, calls: made, content: [...(text ? [{ type: 'text', text }] : []), ...made.map((call) => ({ type: 'tool_use', ...call }))] };
      }
    },
    connections: { theirs: () => ({}), learned: () => ({}), later: () => ({ ok: true }) },
    log: () => undefined
  });
  return { conversation, requests, spoken, entries };
}

test('“play Gunna on my phone” is his model’s to place, with use_phone, not the Mac’s matcher; the rest is as ever', async () => {
  const ran = [];
  const used = [];
  const commands = {
    // The Mac's matcher knows any "play …" (voice-commands.js: the review's knows.mjs), the phone named or not.
    knows: async (text) => /^play\b/i.test(text),
    run: async (text) => (ran.push(text), { outcome: { ok: true, text: 'Playing Gunna in Spotify.' } }),
    phone: async (request) => (used.push(request), { ok: true, text: 'Playing Gunna in the Music app.' })
  };
  const can = { computer: 'Mac', web: true, phoneDo: [...PHONE_USES] };
  const j = serverTalk({ commands, can, script: [['Playing it on your iPhone.', ['use_phone', { op: 'music', name: 'Gunna' }]], ['Gunna’s on.']] });
  await j.conversation.told('play gunna on my phone');
  assert.deepEqual(ran, [], 'not the Mac’s Spotify');
  assert.deepEqual(used.map((one) => [one.op, one.args]), [['music', { name: 'Gunna' }]]);
  assert.ok(j.requests[0].tools.some((tool) => tool.name === 'use_phone'));
  for (const said of ['play gunna from my iPhone', 'play my workout playlist using the iphone', 'play some jazz with my phone']) {
    await serverTalk({ commands, can, script: [['Playing.']] }).conversation.told(said);
    assert.deepEqual(ran, [], said);
  }
  // The phone not named: the matcher's, as before.
  await serverTalk({ commands, can }).conversation.told('play gunna');
  assert.deepEqual(ran, ['play gunna']);
  // Named, but no page of the app open to do it: the matcher's, as there's no use_phone to place it with.
  await serverTalk({ commands, can: { ...can, phoneDo: [] } }).conversation.told('play gunna on my phone');
  assert.deepEqual(ran, ['play gunna', 'play gunna on my phone']);
  // Nor on a Mac of its own, which has no phone to reach (no `phone` command there).
  const mine = { ...commands };
  delete mine.phone;
  await serverTalk({ commands: mine, can }).conversation.told('play gunna on my phone');
  assert.deepEqual(ran, ['play gunna', 'play gunna on my phone', 'play gunna on my phone']);
});

test('“Tell Jester …” said to Siri is speech: answered aloud, and a yes in it is a spoken yes, not a typed one', async () => {
  const answers = [];
  const waiting = (asked = { label: 'Send “running late” to Mom', options: [], open: false }) => ({
    asking: true,
    running: false,
    asked,
    answer(value, when) {
      answers.push([value, when]);
      this.asking = false;
      this.asked = null;
    },
    reask: () => void answers.push(['asked again']),
    cancel: () => undefined,
    async confirm() { return true; },
    async inquire() { return null; }
  });
  // A yes: taken as one said aloud is, with when it began (answer-timing.js), not as a typed yes.
  await serverTalk({ assistant: waiting() }).conversation.told('Yes.');
  assert.equal(answers[0][0], true);
  assert.ok(Number.isFinite(answers[0][1]?.startedAt), 'when it was said goes with it');
  await serverTalk({ assistant: waiting() }).conversation.told('Yes.', { typed: true });
  assert.deepEqual(answers[1], [true, {}], 'typed, as before');
  // A no, and their own words to a question only they can settle.
  await serverTalk({ assistant: waiting() }).conversation.told('no, don’t');
  assert.equal(answers[2][0], false);
  await serverTalk({ assistant: waiting({ label: 'Which Hulu profile', options: ['Krish', 'Sandeep'], open: true }) }).conversation.told('Krish');
  assert.equal(answers[3][0], 'Krish');
  // Anything else: the question is left, and what they said is answered, aloud. Typed, it's asked again, as before.
  const said = serverTalk({ assistant: waiting(), script: [['It’s sunny and seventy.']] });
  await said.conversation.told('what’s the weather');
  assert.deepEqual(answers[4], [false, undefined]);
  assert.equal(said.requests.length, 1);
  assert.ok(said.spoken.some((line) => /sunny and seventy/.test(line)), `said aloud: ${JSON.stringify(said.spoken)}`);
  const typed = serverTalk({ assistant: waiting(), script: [['It’s sunny and seventy.']] });
  await typed.conversation.told('what’s the weather', { typed: true });
  assert.deepEqual(answers[5], ['asked again']);
  assert.equal(typed.requests.length, 0);
  // No question waiting: answered aloud, where typed it's written.
  const aloud = serverTalk({ script: [['Seventy and sunny.']] });
  await aloud.conversation.told('what’s the weather');
  assert.ok(aloud.spoken.some((line) => /Seventy and sunny/.test(line)));
  const written = serverTalk({ script: [['Seventy and sunny.']] });
  await written.conversation.told('what’s the weather', { typed: true });
  assert.deepEqual(written.spoken, []);
});

test('main.js: words said to Siri arrive spoken, and a text’s question says so all the way to the lock screen', async () => {
  const main = await readFile(new URL('../desktop/src/main/main.js', import.meta.url), 'utf8');
  const typed = main.slice(main.indexOf("case 'jester/talk-type': {"), main.indexOf("case 'jester/sign-in-return':"));
  assert.match(typed, /const spoken = SERVER && !!sender\?\.remote && message\.spoken === true;/);
  assert.match(typed, /if \(SERVER && sender\?\.remote\) typedFrom = \{ device: devices\?\.idOf\(sender\.remote\) \|\| '', at: Date\.now\(\) \};/);
  assert.match(typed, /conversation\.told\(String\(message\.text\)\.slice\(0, TYPED_MAX\), spoken \? \{\} : \{ typed: true \}\);/);
  assert.match(main, /const askYes = \(label, more = \{\}\) => \{\s*const kind = more\?\.kind === 'text' \? \{ kind: 'text' \} : \{\};\s*return assistant\?\.running \? assistant\.question\(label, kind\) : assistant\.confirm\(label, kind\);/);
  assert.match(main, /showAsking\('local', \{ question: [^\n]*\.\.\.\(more\?\.kind === 'text' \? \{ kind: 'text' \} : \{\}\) \}\);/);
  assert.match(main, /const shown = \{ id, question, options, chat: chatIdOf\(key\), [^\n]*\.\.\.\(asking\.kind === 'text' \? \{ kind: 'text' \} : \{\}\) \};/);
  assert.match(main, /onAsk: \(label, chat, more\) => sessions\?\.get\(chat && chat !== 'local' \? chat : sessions\.frontKey\)\.conversation\.ask\(label, more\),/);
});

test('a text’s question carries its kind: the assistant’s window and pill, the Mac’s link, his server, its conversation', async (t) => {
  // The assistant: shown, listened for, and asked again, each time as a text's.
  const shown = [];
  const heard = [];
  const assistant = createAssistant({
    driver: { call: () => Promise.resolve({}) },
    openApp: async () => ({ ok: true, text: '' }),
    activate: async () => undefined,
    openUrl: async () => undefined,
    dispatch: async () => ({ ok: true, detail: '' }),
    listen: (label, more) => heard.push([label, more]),
    prompt: { show: (text, more) => shown.push([text, more]), hide: () => undefined },
    platform: 'darwin',
    armMs: 0
  });
  const asking = async () => {
    while (!assistant.asking) await tick();
  };
  const yes = assistant.confirm('Send “running late” to Mom', { kind: 'text' });
  await asking();
  assert.equal(shown.at(-1)[1].kind, 'text');
  assert.equal(heard.at(-1)[1].kind, 'text');
  assistant.reask();
  assert.deepEqual([shown.at(-1)[1].again, shown.at(-1)[1].kind, heard.at(-1)[1].kind], [true, 'text', 'text']);
  assistant.heard('what does it say?');
  assert.deepEqual([shown.at(-1)[1].again, shown.at(-1)[1].kind, heard.at(-1)[1].kind], [true, 'text', 'text']);
  assistant.answer(true);
  assert.equal(await yes, true);
  const other = assistant.confirm('Run Lights Off');
  await asking();
  assert.equal(shown.at(-1)[1].kind, undefined, 'anything else isn’t');
  assistant.answer(false);
  assert.equal(await other, false);

  // The Mac's link to his server, and his server's hands: the kind goes with the question.
  const KEY = 'phone-use-text-kind-key-0123';
  const asked = [];
  const hands = createRemoteHands({ onAsk: (label, chat, more) => asked.push([label, more]), armMs: 0 });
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
  const link = createCloudLink({ link: parseCloudLink(`http://127.0.0.1:${port}/?key=${KEY}`), onVoice: () => undefined, onPlay: () => undefined, handsState: () => ({ running: false, asking: true, abilities: { computer: 'Mac' } }), idleSeconds: () => 1, onHands: async () => null });
  t.after(() => {
    link.close();
    gateway.close();
  });
  const until = async (check) => {
    const end = Date.now() + 3000;
    while (!check()) {
      if (Date.now() > end) throw new Error('timed out');
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
  };
  await until(() => hands.connected);
  link.ask('Send “running late” to Mom', { kind: 'text' }, { id: 'q-1' });
  link.ask('Run Lights Off', {}, { id: 'q-2' });
  await until(() => asked.length === 2);
  assert.deepEqual(asked[0], ['Send “running late” to Mom', { kind: 'text' }]);
  assert.deepEqual(asked[1], ['Run Lights Off', {}]);

  // His conversation there: its card, and the lock screen behind it, are told it's a text's.
  const askings = [];
  const j = serverTalk({ onAsking: (one) => (askings.push(one), `ask-${askings.length}`) });
  await j.conversation.ask('Send “running late” to Mom', { kind: 'text' });
  await j.conversation.ask('Run Lights Off');
  assert.equal(askings[0].kind, 'text');
  assert.equal(Object.hasOwn(askings[1], 'kind'), false);
});

test('a Mac that removes its last script and scene: the phones are told there are none, and drop theirs', async () => {
  let hands = null;
  const phones = createPhoneHands({ scenes: () => hands?.scriptScenes() ?? null });
  hands = createRemoteHands({ phones });
  const page = phonePage(phones);
  const mac = { id: ++clients, role: 'mac', device: { id: `mac-${clients}-abcdef`, name: 'Krish’s MacBook Pro' }, send() {} };
  hands.join(mac);
  assert.equal(hands.scriptScenes(), null, 'connected, its scripts not sent yet: none known, so none told');
  assert.deepEqual(page.scenes, []);
  hands.frame(mac, { t: 'scripts', scripts: structuredClone(RAW) });
  assert.deepEqual(page.scenes.at(-1).map((scene) => scene.id), ['goodnight']);
  // Until 2026-12-19 this was null, so the phone kept "goodnight" and ran it with the server down (the review's scenes.mjs).
  hands.frame(mac, { t: 'scripts-changed', scripts: { blocks: [], scenes: [] }, change: {} });
  assert.deepEqual(hands.scriptScenes(), []);
  assert.deepEqual(page.scenes.at(-1), []);
  // A Mac that never had any says so too, once it's sent them; and one gone with none leaves none.
  const bare = createRemoteHands();
  const other = { id: ++clients, role: 'mac', device: { id: `mac-${clients}-abcdef`, name: 'Old Mac' }, send() {} };
  bare.join(other);
  assert.equal(bare.scriptScenes(), null);
  bare.frame(other, { t: 'scripts', scripts: { blocks: [], scenes: [] } });
  assert.deepEqual(bare.scriptScenes(), []);
  bare.leave(other);
  assert.deepEqual(bare.scriptScenes(), []);
});

test('a jester.json edited alone makes a newer box, so the phone refuses the one from before it (Sealed.swift)', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jester-use-at-'));
  try {
    const config = path.join(dir, 'config.json');
    const file = path.join(dir, 'jester.json');
    fs.writeFileSync(config, '{"mesh":"x"}');
    fs.writeFileSync(file, JSON.stringify(LIGHTS));
    const then = new Date('2026-12-01T10:00:00Z');
    fs.utimesSync(config, then, then);
    fs.utimesSync(file, then, then);
    const ecdh = crypto.createECDH('prime256v1');
    const seal = ecdh.generateKeys(null, 'uncompressed').toString('base64');
    const plain = (manifest) => {
      const box = sealBoxes({ phones: [{ id: 'phone-use-2', seal }], blocks: [{ id: 'lights', folder: dir, manifest }], pins: { 'phone-use-2': { seal } }, sign: () => Buffer.alloc(64, 1).toString('base64') }).boxes[0];
      return JSON.parse(openBox({ phoneId: 'phone-use-2', privateKey: whole32(ecdh.getPrivateKey()), block: 'lights', kind: 'cync-ble', version: box.version, box: box.box }));
    };
    const before = plain(checkManifest(LIGHTS).manifest);
    assert.equal(before.at, then.getTime());
    // Only the manifest changes (a new phrase), saved later; the shared file doesn't.
    const edited = { ...LIGHTS, controls: [...LIGHTS.controls, { id: 'dim', kind: 'button', label: 'Dim', args: ['dim'], words: ['dim the lights'] }] };
    const later = new Date('2026-12-19T10:00:00Z');
    fs.writeFileSync(file, JSON.stringify(edited));
    fs.utimesSync(file, later, later);
    const after = plain(checkManifest(edited).manifest);
    assert.equal(after.at, later.getTime());
    // The phone refuses a box whose `at` is before the one it holds: the old phrases can't be handed back to it.
    assert.ok(before.at < after.at, 'until 2026-12-19 both were the shared file’s time, and the old one was taken again');
    // With no jester.json to read (a folder moved), the shared files' time alone, as before.
    fs.rmSync(file);
    assert.equal(plain(checkManifest(edited).manifest).at, then.getTime());
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

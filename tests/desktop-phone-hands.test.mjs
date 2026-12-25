/**
 * His iPhone app's own hands (2026-12-18): the phone runs the projector itself instead of "your Mac isn't
 * reachable". Where a step runs (the phone talked through, the Mac, another phone, nothing), a phone that doesn't
 * answer passed over, the Mac's own wording for what was done, the boxes of shared files carried unread, and the away
 * offer kept for what only the Mac can do.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { checkManifest, PHONE_KINDS, shareName } from '../desktop/src/main/script-manifest.js';
import { allOutcome, createRemoteScripts, outcomeOf, runStepWith, sceneOutcome, snapshotIn } from '../desktop/src/main/scripts.js';
import { stepArgs } from '../desktop/src/main/script-manifest.js';
import { createPhoneHands, nowPart, resolvedOf, runRouted, sealBoxes } from '../desktop/src/main/phone-hands.js';
import { createRemoteHands, NO_MAC_SCRIPTS } from '../desktop/src/main/remote-hands.js';
import { openBox, versionOf } from '../desktop/src/main/phone-seal.js';
import { standing, standingLine } from '../desktop/src/main/connections.js';
import { abilitiesPart } from '../desktop/src/main/abilities.js';
import { createConversation } from '../desktop/src/main/conversation.js';
import { createWays } from '../desktop/src/main/ways.js';

/** A private key at its full 32 bytes: node leaves off a leading zero, one key in 256. */
const whole32 = (key) => Buffer.concat([Buffer.alloc(32), key]).subarray(-32);

const tick = () => new Promise((resolve) => setImmediate(resolve));
const VERBS = ['on', 'off', 'power', 'vol', 'mute', 'input', 'launch', 'watch', 'profile', 'playback', 'press', 'status'];

const ROKU = {
  jester: 1, name: 'Roku', icon: 'tv', about: 'The Roku projector.', run: 'roku.py', timeout: 5,
  phone: { kind: 'roku-ecp', share: ['roku_config.json'] },
  controls: [
    { id: 'poweron', kind: 'button', label: 'Power On', args: ['on'], done: 'Projector on.', words: ['turn on the projector'] },
    { id: 'poweroff', kind: 'button', label: 'Power Off', args: ['off'], done: 'Projector off.', words: ['turn off the projector'] },
    { id: 'volume', kind: 'slider', label: 'Volume', args: ['vol', '{value}'], min: 0, max: 100, done: 'Projector volume at {value}.', words: ['projector volume {value}'] },
    { id: 'watch', kind: 'text', label: 'Play', args: ['watch', '{value}', '--jester'], done: 'Asked the projector to play {value}.', words: ['play {value} on the projector'] },
    { id: 'screen', kind: 'ask', label: 'On screen', args: ['observe', '--jester'], words: ['what’s on the projector screen'] }
  ]
};
const LIGHTS = { jester: 1, name: 'Lights', icon: 'bulb', run: 'lights.py', controls: [{ id: 'off', kind: 'button', label: 'Off', args: ['off'], done: 'Lights off.', words: ['lights off'] }] };
const RAW = {
  blocks: [{ id: 'roku', manifest: ROKU }, { id: 'lights', manifest: LIGHTS }],
  scenes: [
    { id: 'goodnight', name: 'goodnight', steps: [{ script: 'lights', control: 'off' }, { script: 'roku', control: 'poweroff' }] },
    { id: 'lightsout', name: 'lights out', steps: [{ script: 'lights', control: 'off' }] }
  ]
};

/** A phone's key pair, as the app keeps one: its seal (public, X9.63, base64) and the private half for opening. */
function phoneKey() {
  const ecdh = crypto.createECDH('prime256v1');
  const pub = ecdh.generateKeys(null, 'uncompressed');
  return { seal: pub.toString('base64'), privateKey: whole32(ecdh.getPrivateKey()) };
}

let clients = 0;
/** A page of his iPhone app: answers each step with `answer(args)` (null: never answers). */
function phonePage(phones, { id = `phone-${++clients}-abcdef`, name = '', answer = () => ({ code: 0, out: '', err: '' }), active = 0 } = {}) {
  const page = { id: ++clients, role: 'page', macWindow: false, agent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 27_0) JesterPhone/1.4', device: { id, name, app: true }, activeAt: active, did: [], kept: [] };
  page.message = (message) => {
    if (message.type === 'jester/phone-keep') return void page.kept.push(message);
    if (message.type !== 'jester/phone-do') return;
    page.did.push(message);
    const reply = answer(message.args, message);
    if (reply) setImmediate(() => phones.did(page, { type: 'jester/phone-did', id: message.id, ...reply }));
  };
  return page;
}

/** A Mac on his server: answers scripts-run as its own runChecked would, recording what it was sent. */
function macClient(hands, { answer = (steps) => ({ ok: true, text: `Mac ran ${steps.length}.` }), ops = {} } = {}) {
  const mac = { id: ++clients, role: 'mac', device: { id: `mac-${clients}-abcdef`, name: 'Krish’s MacBook Pro' }, runs: [], sent: [] };
  mac.send = (frame) => {
    if (frame.t !== 'hands') return;
    mac.sent.push(frame);
    setImmediate(() => {
      if (ops[frame.op]) {
        const got = ops[frame.op](frame);
        return hands.frame(mac, { t: 'hands-reply', id: frame.id, ...got });
      }
      if (frame.op === 'scripts-run') {
        mac.runs.push(frame.steps);
        hands.frame(mac, { t: 'hands-reply', id: frame.id, result: answer(frame.steps) });
      }
    });
  };
  return mac;
}

function rig({ talking = null, mac = true, macOptions = {}, resolveWatch = async () => null } = {}) {
  let talked = talking;
  const phones = createPhoneHands({ talking: () => talked, resolveWatch, graceMs: 30 });
  const hands = createRemoteHands({ phones });
  const theMac = mac ? macClient(hands, macOptions) : null;
  if (theMac) {
    hands.join(theMac);
    hands.frame(theMac, { t: 'scripts', scripts: structuredClone(RAW) });
  } else hands.remember({ name: 'Krish’s MacBook Pro', since: Date.now() - 3600_000, abilities: { computer: 'Mac', scripts: true }, scripts: snapshotIn(structuredClone(RAW)) });
  return { phones, hands, mac: theMac, talk: (page) => (talked = page), scripts: hands.for('local').scripts };
}

/** A Mac's signature's shape (64 bytes, base64): the server keeps and relays it, never checks it (the phone does). */
const SIG = Buffer.alloc(64, 7).toString('base64');
const MAC_ID = 'mac-0001-abcdef';

const able = (phones, page, held = { roku: '0123456789abcdef' }) => assert.ok(phones.told(page, { type: 'jester/phone-hands', kinds: { 'roku-ecp': VERBS }, held }));

test('a jester.json may say a phone can run it: a kind the server knows, and plain file names to share', () => {
  assert.deepEqual(PHONE_KINDS, ['roku-ecp', 'cync-ble']);
  const { manifest, problems } = checkManifest({ ...ROKU, phone: { kind: 'roku-ecp', share: ['roku_config.json', '../secret', '.env', 'a/b.json', 'b.json', 'c.json', 'd.json', 'e.json'] } });
  assert.deepEqual(manifest.phone, { kind: 'roku-ecp', share: ['roku_config.json', 'b.json', 'c.json', 'd.json'] });
  assert.equal(problems.filter((line) => /isn’t a file’s name/.test(line)).length, 3);
  assert.ok(problems.some((line) => /4 files at most/.test(line)));
  const odd = checkManifest({ ...ROKU, phone: { kind: 'telnet' } });
  assert.ok(odd.manifest, 'the manifest is otherwise as good as it was');
  assert.equal(odd.manifest.phone, undefined);
  assert.match(odd.problems.join(' '), /“telnet”, which isn’t one Jester’s phone app knows/);
  const { phone, ...old } = ROKU;
  assert.equal(checkManifest(old).manifest.phone, undefined, 'old manifests are unchanged');
  assert.deepEqual(checkManifest(old).problems, []);
  assert.equal(snapshotIn(RAW).blocks[0].manifest.phone.kind, 'roku-ecp', 'the server sees it in the Mac’s snapshot');
  for (const bad of ['', '..', '.hidden', 'a/b', 'a\\b', 'x\u0000y']) assert.equal(shareName(bad), '', JSON.stringify(bad));
});

test('a step’s words are the Mac’s own, whichever runner ran it; a runner that never answered is “unanswered”', async () => {
  const manifest = checkManifest(ROKU).manifest;
  const step = { control: 'volume', value: 30 };
  const asked = [];
  const ran = await runStepWith({ manifest, step, runner: { run: async (args, options) => (asked.push([args, options]), { code: 0, out: '', err: '' }) }, timeoutMs: 5000 });
  assert.deepEqual(asked, [[['vol', '30'], { timeoutMs: 5000 }]]);
  assert.deepEqual({ ok: ran.ok, text: ran.text }, outcomeOf(manifest, stepArgs(manifest, step), { code: 0, out: '', err: '' }));
  assert.equal(ran.text, 'Projector volume at 30.');
  const failed = await runStepWith({ manifest, step, runner: { run: async () => ({ code: 1, out: '', err: 'roku: The projector didn’t answer at 192.0.2.4. Is it plugged in?' }) } });
  assert.deepEqual({ ok: failed.ok, text: failed.text }, { ok: false, text: 'The projector didn’t answer at 192.0.2.4.' });
  assert.equal((await runStepWith({ manifest, step, runner: { run: async () => null } })).unanswered, true);
  assert.deepEqual(await runStepWith({ manifest, step: { control: 'nope' }, runner: { run: async () => assert.fail('not run') } }).then(({ ok, text }) => ({ ok, text })), { ok: false, text: 'Roku has no control called “nope”.' });
  assert.deepEqual(allOutcome([{ ok: true, text: 'A.' }, { ok: true, text: 'A.' }, { ok: true, text: 'B.' }]), { ok: true, text: 'A. B.' });
  assert.deepEqual(allOutcome([{ ok: true, text: 'A.' }, { ok: false, text: 'B broke.' }]), { ok: false, text: 'B broke.' });
  assert.deepEqual(sceneOutcome({ name: 'goodnight' }, [{ ok: true, text: 'x' }]), { ok: true, text: 'Good night.' });
});

test('only a page of his app says what it can run; another page can’t answer a step it wasn’t sent', async () => {
  const phones = createPhoneHands({ graceMs: 20 });
  assert.equal(phones.told({ role: 'mac', device: { id: 'mac-12345678' }, message: () => undefined }, { kinds: { 'roku-ecp': ['on'] } }), false);
  assert.equal(phones.told({ role: 'page', macWindow: true, device: { id: 'win-12345678' }, message: () => undefined }, { kinds: { 'roku-ecp': ['on'] } }), false);
  const page = phonePage(phones, { answer: () => null });
  phones.told(page, { kinds: { 'roku-ecp': ['on', 'BAD VERB', 7], telnet: ['x'] }, held: { roku: '0123456789abcdef', 'Bad Id': '0123456789abcdef', lights: 'short' } });
  assert.deepEqual(phones.list()[0].kinds, { 'roku-ecp': ['on'] });
  assert.deepEqual(phones.list()[0].held, { roku: '0123456789abcdef' });
  const [{ entry }] = phones.fitting({ block: 'roku', kind: 'roku-ecp', verb: 'on' });
  assert.deepEqual(phones.fitting({ block: 'roku', kind: 'roku-ecp', verb: 'observe' }), [], 'observe isn’t one it listed');
  assert.deepEqual(phones.fitting({ block: 'lights', kind: 'roku-ecp', verb: 'on' }), [], 'it doesn’t hold that block');
  const waiting = phones.run(entry, { block: 'roku', kind: 'roku-ecp', args: ['on'], timeoutMs: 1000 });
  const sent = page.did[0];
  assert.deepEqual({ type: sent.type, block: sent.block, kind: sent.kind, args: sent.args, timeoutMs: sent.timeoutMs }, { type: 'jester/phone-do', block: 'roku', kind: 'roku-ecp', args: ['on'], timeoutMs: 1000 });
  const other = phonePage(phones);
  assert.equal(phones.did(other, { id: sent.id, code: 0, out: 'forged' }), false);
  assert.equal(phones.did(page, { id: sent.id, code: 0, out: 'Projector on.\n', err: 7 }), true);
  assert.deepEqual(await waiting, { code: 0, out: 'Projector on.\n', err: '' });
  assert.equal(phones.did(page, { id: sent.id, code: 0 }), false, 'an id is answered once');
  // A page that goes answers its waiting steps with nothing; one that says nothing is let go after its time.
  const gone = phones.run(entry, { block: 'roku', kind: 'roku-ecp', args: ['off'], timeoutMs: 1000 });
  phones.gone(page);
  assert.equal(await gone, null);
  assert.equal(phones.count, 0, 'the other page never said what it can do');
  assert.equal(await phones.run(entry, { block: 'roku', kind: 'roku-ecp', args: ['off'] }), null, 'a page gone is sent nothing');
  const quiet = phonePage(phones, { answer: () => null });
  able(phones, quiet);
  const [{ entry: slow }] = phones.fitting({ block: 'roku', kind: 'roku-ecp', verb: 'off' }).filter((one) => one.entry.client === quiet);
  assert.equal(await phones.run(slow, { block: 'roku', kind: 'roku-ecp', args: ['off'], timeoutMs: 10 }), null);
});

test('the phone being talked through runs a step it can, before the Mac', async () => {
  const r = rig();
  const page = phonePage(r.phones, { answer: () => ({ code: 0, out: '', err: '' }) });
  able(r.phones, page);
  r.talk(page);
  const said = await r.scripts.runAll([{ script: 'roku', control: 'volume', value: 30 }]);
  assert.deepEqual(said, { ok: true, text: 'Projector volume at 30.' });
  assert.deepEqual(page.did.map((one) => one.args), [['vol', '30']]);
  assert.equal(page.did[0].timeoutMs, 5000, 'the manifest’s timeout');
  assert.equal(r.mac.runs.length, 0);
});

test('a phone that isn’t the one talked through comes after the Mac', async () => {
  const r = rig();
  const page = phonePage(r.phones);
  able(r.phones, page);
  const said = await r.scripts.runAll([{ script: 'roku', control: 'poweron' }]);
  assert.deepEqual(said, { ok: true, text: 'Mac ran 1.' });
  assert.deepEqual(r.mac.runs, [[{ script: 'roku', control: 'poweron' }]]);
  assert.equal(page.did.length, 0);
});

test('with the Mac gone, a phone that can runs it, the one used last first; what no phone can do gets today’s words', async () => {
  const r = rig({ mac: false });
  const older = phonePage(r.phones, { active: 1 });
  const newer = phonePage(r.phones, { active: 2, answer: () => ({ code: 0, out: '', err: '' }) });
  able(r.phones, older);
  able(r.phones, newer);
  assert.deepEqual(await r.scripts.runAll([{ script: 'roku', control: 'poweron' }]), { ok: true, text: 'Projector on.' });
  assert.equal(newer.did.length, 1);
  assert.equal(older.did.length, 0);
  // Reading the screen isn't the phone's: today's answer for no Mac.
  assert.deepEqual(await r.scripts.runAll([{ script: 'roku', control: 'screen' }]), { ok: false, text: NO_MAC_SCRIPTS });
  assert.deepEqual(await r.scripts.runAll([{ script: 'lights', control: 'off' }]), { ok: false, text: NO_MAC_SCRIPTS }, 'a block no phone has');
  // A phone holding nothing of the block's isn't sent it.
  const bare = createRemoteHands({ phones: r.phones });
  assert.equal(bare.connected, false);
});

test('a phone that doesn’t answer is passed over: the talked-to one for the Mac, then the next phone', async () => {
  const r = rig();
  const dead = phonePage(r.phones, { answer: () => null });
  able(r.phones, dead);
  r.talk(dead);
  const going = r.scripts.runAll([{ script: 'roku', control: 'poweron' }]);
  await tick();
  r.phones.gone(dead);
  assert.deepEqual(await going, { ok: true, text: 'Mac ran 1.' }, 'the Mac, next in order');
  // No Mac: the next phone.
  const away = rig({ mac: false });
  const first = phonePage(away.phones, { active: 5, answer: () => null });
  const second = phonePage(away.phones, { active: 1, name: 'Krish’s iPad', answer: () => ({ code: 0, out: '', err: '' }) });
  able(away.phones, first);
  able(away.phones, second);
  away.talk(first);
  const run = away.scripts.runAll([{ script: 'roku', control: 'poweroff' }]);
  await tick();
  away.phones.gone(first);
  assert.deepEqual(await run, { ok: true, text: 'Projector off.' });
  assert.equal(second.did.length, 1);
  // Nothing left after it: said so, by its name.
  const alone = rig({ mac: false });
  const only = phonePage(alone.phones, { answer: () => null });
  able(alone.phones, only);
  const lone = alone.scripts.runAll([{ script: 'roku', control: 'poweroff' }]);
  await tick();
  alone.phones.gone(only);
  assert.deepEqual(await lone, { ok: false, text: 'Your iPhone didn’t answer, and nothing else that can run it is connected.' });
});

test('steps for the Mac on either side of a phone’s stay batched, in order', async () => {
  const order = [];
  const r = rig({ macOptions: { answer: (steps) => (order.push(`mac:${steps.map((step) => step.control).join('+')}`), { ok: true, text: `Mac ran ${steps.length}.` }) } });
  const page = phonePage(r.phones, { answer: (args) => (order.push(`phone:${args[0]}`), { code: 0, out: '', err: '' }) });
  able(r.phones, page);
  r.talk(page);
  const said = await r.scripts.runAll([
    { script: 'lights', control: 'off' },
    { script: 'roku', control: 'screen' },
    { script: 'roku', control: 'volume', value: 20 },
    { script: 'lights', control: 'off' }
  ]);
  assert.deepEqual(order, ['mac:off+screen', 'phone:vol', 'mac:off']);
  assert.deepEqual(r.mac.runs, [[{ script: 'lights', control: 'off' }, { script: 'roku', control: 'screen' }], [{ script: 'lights', control: 'off' }]]);
  assert.deepEqual(said, { ok: true, text: 'Mac ran 2. Projector volume at 20. Mac ran 1.' });
});

test('with no phone that’s said what it can do, it all goes to the Mac exactly as before, scenes and all', async () => {
  const r = rig();
  const steps = [{ scene: 'goodnight' }, { script: 'roku', control: 'watch', value: 'Modern Family' }];
  await r.scripts.runAll(steps);
  assert.deepEqual(r.mac.runs, [steps]);
  // An old phone page never says phone-hands: nothing goes to it.
  const old = phonePage(r.phones);
  await r.scripts.runAll([{ script: 'roku', control: 'poweron' }]);
  assert.equal(old.did.length, 0);
});

test('a scene: sent whole when it’s all the Mac’s; with a phone step, each step where it fits, said as a scene', async () => {
  const r = rig();
  const page = phonePage(r.phones, { answer: () => ({ code: 0, out: '', err: '' }) });
  able(r.phones, page);
  assert.deepEqual(await r.scripts.runAll([{ scene: 'lightsout' }]), { ok: true, text: 'Mac ran 1.' });
  assert.deepEqual(r.mac.runs.at(-1), [{ scene: 'lightsout' }], 'whole: it says it as it always has');
  r.talk(page);
  assert.deepEqual(await r.scripts.runAll([{ scene: 'goodnight' }]), { ok: true, text: 'Good night.' });
  assert.deepEqual(r.mac.runs.at(-1), [{ script: 'lights', control: 'off' }]);
  assert.deepEqual(page.did.map((one) => one.args), [['off']]);
  const failing = rig({ mac: false });
  const broke = phonePage(failing.phones, { answer: () => ({ code: 1, out: '', err: 'The projector didn’t answer.' }) });
  able(failing.phones, broke);
  assert.deepEqual(await failing.scripts.runAll([{ scene: 'goodnight' }]), { ok: false, text: `goodnight: ${NO_MAC_SCRIPTS} The projector didn’t answer.` });
});

test('play on a phone: the title is looked up here and sent with the step; nothing found is said so', async () => {
  const looked = [];
  const r = rig({ mac: false, resolveWatch: async (words) => (looked.push(words), words === 'Modern Family' ? { provider: 'hulu', app_id: '2285', content_id: 'abc-123', media_type: 'series', title: 'Modern Family', year: 2009, source: 'wikidata', extra: 'dropped' } : { none: true, provider: 'netflix' }) });
  const page = phonePage(r.phones, { answer: () => ({ code: 0, out: '{"say":"Modern Family is starting on Hulu."}', err: '' }) });
  able(r.phones, page);
  assert.deepEqual(await r.scripts.runAll([{ script: 'roku', control: 'watch', value: 'Modern Family' }]), { ok: true, text: 'Modern Family is starting on Hulu.' });
  assert.deepEqual(page.did[0].args, ['watch', 'Modern Family', '--jester', '--resolved', JSON.stringify({ provider: 'hulu', app_id: '2285', content_id: 'abc-123', media_type: 'series', title: 'Modern Family', year: 2009, source: 'wikidata' })]);
  await r.scripts.runAll([{ script: 'roku', control: 'watch', value: 'modern family' }]);
  assert.deepEqual(looked, ['Modern Family'], 'kept a while: the same words aren’t looked up again');
  await r.scripts.runAll([{ script: 'roku', control: 'watch', value: 'Nothing Real on Netflix' }]);
  assert.deepEqual(page.did.at(-1).args.slice(3), ['--resolved', '{"none":true,"provider":"netflix"}']);
  assert.deepEqual(resolvedOf(null), { none: true });
  assert.deepEqual(resolvedOf({ provider: 'hulu', app_id: '2285' }), { none: true, provider: 'hulu' }, 'no content id is nothing found');
  const throws = createPhoneHands({ resolveWatch: async () => { throw new Error('offline'); } });
  assert.deepEqual(await throws.argsFor({ kind: 'roku-ecp', args: ['watch', 'X', '--jester'] }), ['watch', 'X', '--jester', '--resolved', '{"none":true,"unavailable":true}'], 'a lookup that threw is one that didn’t answer');
  assert.deepEqual(resolvedOf({ none: true, provider: 'hulu', down: true, why: 'x' }), { none: true, provider: 'hulu', unavailable: true }, 'the lookup down: the phone says so (RokuLogic.swift Resolved.unavailable)');
  assert.deepEqual(await throws.argsFor({ kind: 'roku-ecp', args: ['vol', '30'] }), ['vol', '30']);
});

test('which steps can run now: what a phone or the Mac can, and a scene only when every step of it can', () => {
  const phones = createPhoneHands();
  const page = phonePage(phones);
  able(phones, page);
  const snapshot = snapshotIn(RAW);
  const noMac = { has: () => false, run: async () => ({ ok: false, text: NO_MAC_SCRIPTS }) };
  const part = nowPart({ steps: [{ script: 'roku', control: 'volume', value: 30 }, { script: 'roku', control: 'screen' }, { scene: 'goodnight' }, { script: 'lights', control: 'off' }], snapshot, mac: noMac, phones });
  assert.deepEqual(part.now, [{ script: 'roku', control: 'volume', value: 30 }]);
  assert.equal(part.later.length, 3);
  const withMac = nowPart({ steps: [{ scene: 'goodnight' }], snapshot, mac: { has: () => true }, phones: null });
  assert.equal(withMac.now.length, 1);
  assert.deepEqual(phones.runnable(snapshot.blocks), [{ id: 'roku', name: 'Roku', phone: 'your iPhone' }]);
  const remote = createRemoteScripts({ snapshot: () => snapshot, run: async () => ({ ok: true, text: '' }) });
  assert.deepEqual(remote.nowPart([{ script: 'roku', control: 'poweron' }]).later.length, 1, 'without routing, all of it waits as before');
});

test('with the Mac away, how his scripts stand says what the phone runs, and his abilities say so too', () => {
  const NOW = Date.UTC(2026, 11, 18, 20);
  const away = { computer: false, web: true, notes: true, macAway: { name: 'Krish’s MacBook Pro', since: NOW - 3600_000, abilities: { computer: 'Mac', scripts: true } } };
  const plain = standing(away, { now: NOW });
  assert.equal(plain.get('scripts').phone, undefined);
  const stands = standing({ ...away, phoneScripts: [{ id: 'roku', name: 'Roku', phone: 'your iPhone' }] }, { now: NOW });
  assert.equal(stands.get('scripts').status, 'away', 'what needs the Mac is still offered for when it’s back');
  const line = standingLine(stands);
  assert.match(line, /their scripts: away, as Krish’s MacBook Pro isn’t connected right now/);
  assert.match(line, /all the same, their iPhone runs Roku itself, right now, without the Mac: for those, call run_scripts as usual/);
  assert.equal(standingLine(standing({ computer: 'Mac', web: true, notes: true, scripts: true, chrome: true, messages: true, phoneScripts: [{ id: 'roku', name: 'Roku', phone: 'your iPhone' }] }, { now: NOW })), '', 'with the Mac here, nothing to say');
  const prompt = abilitiesPart({ ...away, phoneScripts: [{ id: 'roku', name: 'Roku', phone: 'your iPhone' }] });
  assert.match(prompt, /Their Mac isn’t connected right now, but their iPhone runs Roku itself, so those work now; what else needs the Mac waits for it\./);
});

// A conversation whose model takes tools, as desktop-connections.test.mjs has it, on his server with the Mac gone.
let ids = 0;
const says = (text, ...calls) => {
  const made = calls.map(([name, input]) => ({ id: `toolu_p${++ids}`, name, input: input || {} }));
  return { text, calls: made, content: [...(text ? [{ type: 'text', text }] : []), ...made.map((call) => ({ type: 'tool_use', ...call }))] };
};
const memoryArea = () => {
  const data = {};
  return { get: async (key) => (key in data ? { [key]: structuredClone(data[key]) } : {}), set: async (values) => void Object.assign(data, structuredClone(values)) };
};

function talkingRig(script, answers = []) {
  const r = rig({ mac: false });
  const page = phonePage(r.phones, { answer: () => ({ code: 0, out: '', err: '' }) });
  able(r.phones, page);
  r.talk(page);
  const NOW = Date.now();
  const can = { computer: false, web: true, notes: true, tasks: true, phoneScripts: r.phones.runnable(r.hands.scriptBlocks()), macAway: { name: 'Krish’s MacBook Pro', since: NOW - 3600_000, abilities: { computer: 'Mac', scripts: true } } };
  const inquiries = [];
  const kept = [];
  const requests = [];
  const entries = [];
  const conversation = createConversation({
    chat: async () => ({ say: 'Asked the old way.', do: '' }),
    speaker: { say: async () => undefined, stop: () => undefined },
    memory: { add: (who, text) => entries.push({ who, text }), take: () => false, current: () => entries.map((entry) => ({ ...entry })), idleFor: () => null, startNew: () => [] },
    recollections: { keep: async () => undefined, relevant: () => [] },
    commands: { knows: async () => false, risky: async () => false, run: async () => ({ outcome: { ok: true, text: 'Sent.' } }) },
    assistant: { asking: false, running: false, asked: null, answer: () => undefined, cancel: () => undefined, async confirm() { return true; }, async inquire(asked) { inquiries.push(asked); return answers.length ? answers.shift() : null; } },
    scripts: r.scripts,
    abilities: () => can,
    show: () => undefined,
    brain: { ready: async () => true, ask: async (request) => { requests.push(request); const next = script.shift(); if (!next) throw new Error('the script ran out'); return next; } },
    ways: createWays({ storage: memoryArea() }),
    connections: { theirs: () => ({}), learned: () => ({}), later: (item) => (kept.push(item), { ok: true }) },
    log: () => undefined
  });
  return { conversation, page, inquiries, kept, requests };
}

test('with the Mac away, a step the phone can run is run, not offered for when the Mac is back', async () => {
  const j = talkingRig([says('', ['run_scripts', { steps: [{ id: 'roku.volume', value: '30' }] }]), says('Volume’s at 30.')]);
  await j.conversation.told('projector volume to 30');
  assert.deepEqual(j.page.did.map((one) => one.args), [['vol', '30']]);
  assert.deepEqual(j.inquiries, [], 'no “isn’t connected… when it’s back?”');
  assert.match(j.requests[0].prompt, /their iPhone runs Roku itself/);
});

test('with the Mac away, what only the Mac can do still gets the away offer; a mix runs the phone’s part now', async () => {
  const only = talkingRig([says('', ['run_scripts', { steps: [{ id: 'roku.screen' }] }]), says('Okay.')], ['Yes, when it’s back']);
  await only.conversation.told('what’s on the projector screen');
  assert.equal(only.page.did.length, 0);
  assert.deepEqual(only.inquiries.map((one) => one.question), ['Krish’s MacBook Pro isn’t connected right now. Want me to run your scripts when it’s back?']);
  assert.deepEqual(only.kept[0].input.steps, [{ id: 'roku.screen' }]);
  const mixed = talkingRig([says('', ['run_scripts', { steps: [{ id: 'roku.poweron' }, { id: 'roku.screen' }] }]), says('Done.')], ['Yes, when it’s back']);
  await mixed.conversation.told('turn on the projector and tell me what’s on it');
  assert.deepEqual(mixed.page.did.map((one) => one.args), [['on']]);
  assert.equal(mixed.inquiries.length, 1);
  assert.deepEqual(mixed.kept[0].input.steps, [{ id: 'roku.screen' }], 'only the Mac’s part kept for later');
  // His model is told what ran and what didn't, apart, never a bare "nothing was done" for the whole of it.
  const result = JSON.stringify(mixed.requests[1]);
  assert.match(result, /What could run without their Mac was run just now: Projector on\. The rest \([^)]*\) needs their Mac: /);
  // No to keeping the rest: "nothing was done" is about the rest only.
  const refused = talkingRig([says('', ['run_scripts', { steps: [{ id: 'roku.poweron' }, { id: 'roku.screen' }] }]), says('Projector’s on.')], ['No']);
  await refused.conversation.told('turn on the projector and tell me what’s on it');
  assert.deepEqual(refused.page.did.map((one) => one.args), [['on']]);
  assert.match(JSON.stringify(refused.requests[1]), /was run just now: Projector on\. The rest \([^)]*\) needs their Mac: Krish’s MacBook Pro isn’t connected right now[^,]*, so nothing was done/);
  assert.doesNotMatch(JSON.stringify(refused.requests[1]), /"is_error":true/, 'what ran, ran: the call isn’t an error for the rest left');
});

test('the Mac seals each block’s shared files for each phone; the box opens only for that phone, block and version', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jester-phone-seal-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const folder = path.join(dir, 'roku projector');
  fs.mkdirSync(folder);
  fs.writeFileSync(path.join(folder, 'roku_config.json'), '{"ip":"192.0.2.4"}');
  fs.writeFileSync(path.join(dir, 'outside.txt'), 'not shared');
  fs.symlinkSync(path.join(dir, 'outside.txt'), path.join(folder, 'link.json'));
  fs.writeFileSync(path.join(folder, 'big.json'), 'x'.repeat(64 * 1024 + 1));
  const manifest = checkManifest({ ...ROKU, phone: { kind: 'roku-ecp', share: ['roku_config.json', 'link.json', 'big.json', 'missing.json'] } }).manifest;
  const a = phoneKey();
  const b = phoneKey();
  const logs = [];
  const phones = [{ id: 'phoneA-123', seal: a.seal }, { id: 'phoneB-123', seal: b.seal }, { id: 'bad', seal: a.seal }, { id: 'phoneC-123', seal: 'AAAA' }];
  const blocks = [{ id: 'roku', folder, manifest }, { id: 'lights', folder, manifest: checkManifest(LIGHTS).manifest }];
  // Both paired with this Mac (phone-pair.js): the boxes are sealed for them, and signed.
  const pins = { 'phoneA-123': { seal: a.seal }, 'phoneB-123': { seal: b.seal } };
  const sign = () => SIG;
  const sealed = sealBoxes({ phones, blocks, pins, sign, log: (line) => logs.push(line) });
  const boxes = sealed.boxes;
  assert.deepEqual(sealed.unpaired, []);
  assert.deepEqual(sealed.versions, { roku: boxes[0].version });
  assert.ok(boxes.every((box) => box.sig === SIG));
  assert.deepEqual(boxes.map((box) => [box.phone, box.block, box.kind]), [['phoneA-123', 'roku', 'roku-ecp'], ['phoneB-123', 'roku', 'roku-ecp']]);
  assert.equal(boxes[0].version, boxes[1].version, 'one plaintext, sealed for each');
  const opened = openBox({ phoneId: 'phoneA-123', privateKey: a.privateKey, block: 'roku', kind: 'roku-ecp', version: boxes[0].version, box: boxes[0].box });
  const plain = JSON.parse(opened);
  // The block's checked manifest rides in the box too (step 3): signed with the files, for the phone to match words itself.
  assert.deepEqual(Object.keys(plain), ['v', 'block', 'kind', 'files', 'manifest', 'at']);
  assert.deepEqual(plain.manifest, manifest);
  assert.deepEqual(plain.files, { 'roku_config.json': '{"ip":"192.0.2.4"}' }, 'a link out of the folder, a big file and a missing one are left out');
  assert.equal(versionOf(opened), boxes[0].version);
  assert.throws(() => openBox({ phoneId: 'phoneB-123', privateKey: b.privateKey, block: 'roku', kind: 'roku-ecp', version: boxes[0].version, box: boxes[0].box }), 'phone A’s box doesn’t open for B');
  assert.ok(logs.some((line) => /link\.json isn’t in its folder/.test(line)));
  assert.ok(logs.some((line) => /big\.json is over 64 KB/.test(line)));
  // The same files make the same version (their time, not now), so a phone isn't sent what it has each time.
  assert.equal(sealBoxes({ phones, blocks, pins, sign }).boxes.at(0).version, boxes[0].version);
  fs.writeFileSync(path.join(folder, 'roku_config.json'), '{"ip":"192.0.2.9"}');
  assert.notEqual(sealBoxes({ phones, blocks, pins, sign }).boxes.at(0).version, boxes[0].version);
  assert.deepEqual(sealBoxes({ phones: [], blocks, pins, sign }).boxes, []);
});

test('the server keeps each phone’s key and newest box, asks the Mac on a new key, and sends a box only where it’s new', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jester-phone-boxes-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'phone-boxes.json');
  const key = phoneKey();
  const asked = [];
  let version = 'aaaaaaaaaaaaaaaa';
  const seal = async (list) => (asked.push(list), list.map((one) => ({ phone: one.id, block: 'roku', kind: 'roku-ecp', version, box: Buffer.from(`sealed ${version}`).toString('base64'), mac: MAC_ID, sig: SIG })));
  const phones = createPhoneHands({ file, seal });
  const page = phonePage(phones, { id: 'phone-abcdef12' });
  phones.told(page, { kinds: { 'roku-ecp': VERBS }, seal: key.seal, held: {} });
  await tick();
  await tick();
  assert.deepEqual(asked, [[{ id: 'phone-abcdef12', seal: key.seal }]], 'a new key: the Mac is asked to seal');
  assert.deepEqual(page.kept.map(({ type, block, kind, version: v, mac, sig }) => ({ type, block, kind, version: v, mac, sig })), [{ type: 'jester/phone-keep', block: 'roku', kind: 'roku-ecp', version: 'aaaaaaaaaaaaaaaa', mac: MAC_ID, sig: SIG }], 'the Mac’s signature goes with it');
  const onDisk = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.equal(onDisk.phones['phone-abcdef12'].boxes.roku.version, 'aaaaaaaaaaaaaaaa');
  assert.equal(JSON.stringify(onDisk).includes('192.0.2'), false, 'only ciphertext is kept');
  // It holds that version now: told so, nothing's sent again, and the Mac isn't asked.
  phones.told(page, { kinds: { 'roku-ecp': VERBS }, seal: key.seal, held: { roku: 'aaaaaaaaaaaaaaaa' } });
  await tick();
  assert.equal(page.kept.length, 1);
  assert.equal(asked.length, 1);
  // The Mac's files changed: a new version sent, once, though the Mac's asked again with the same.
  version = 'bbbbbbbbbbbbbbbb';
  await phones.boxesSoon();
  await phones.boxesSoon();
  assert.deepEqual(page.kept.map((box) => box.version), ['aaaaaaaaaaaaaaaa', 'bbbbbbbbbbbbbbbb']);
  // A restart keeps them; a phone whose held version differs gets the newest at once, and the Mac is asked.
  const again = createPhoneHands({ file, seal });
  const back = phonePage(again, { id: 'phone-abcdef12' });
  again.told(back, { kinds: { 'roku-ecp': VERBS }, seal: key.seal, held: { roku: 'aaaaaaaaaaaaaaaa' } });
  assert.deepEqual(back.kept.map((box) => box.version), ['bbbbbbbbbbbbbbbb']);
  await tick();
  assert.equal(asked.length, 4);
  // A box the Mac sealed for a phone it wasn't asked for, or that isn't a box, isn't kept.
  assert.equal(again.takeBoxes([{ phone: 'someone-else1', block: 'roku', kind: 'roku-ecp', version: 'cccccccccccccccc', box: 'AAAA' }, { phone: 'phone-abcdef12', block: 'roku', kind: 'roku-ecp', version: 'nothex', box: 'AAAA' }]), 0);
  // A new key: what was sealed for the old one is let go.
  const fresh = phoneKey();
  version = 'dddddddddddddddd';
  again.told(back, { kinds: { 'roku-ecp': VERBS }, seal: fresh.seal, held: {} });
  await tick();
  await tick();
  assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).phones['phone-abcdef12'].seal, fresh.seal);
  assert.equal(back.kept.at(-1).version, 'dddddddddddddddd');
});

test('an old Mac that doesn’t know seal-for has no boxes; a Mac asks every Mac with scripts', async () => {
  const hands = createRemoteHands();
  const old = macClient(hands, { ops: { 'seal-for': () => ({ error: 'Not something the Mac does: seal-for' }) } });
  hands.join(old);
  hands.frame(old, { t: 'scripts', scripts: structuredClone(RAW) });
  assert.deepEqual(await hands.sealFor([{ id: 'phone-abcdef12', seal: phoneKey().seal }]), { boxes: [], unpaired: [], macs: [] }, 'an old Mac that didn’t answer isn’t one there to pair with');
  const box = { phone: 'phone-abcdef12', block: 'roku', kind: 'roku-ecp', version: 'aaaaaaaaaaaaaaaa', box: 'AAAA' };
  // A Mac from before pairing answers with its boxes alone: taken, marked with the Mac (and unsigned, so no phone keeps them).
  const now = macClient(hands, { ops: { 'seal-for': (frame) => ({ result: frame.phones.length ? [box] : [] }) } });
  hands.join(now);
  hands.frame(now, { t: 'scripts', scripts: structuredClone(RAW) });
  const got = await hands.sealFor([{ id: 'phone-abcdef12', seal: 'x' }]);
  assert.deepEqual(got.boxes, [{ ...box, mac: now.device.id }]);
  assert.deepEqual(now.sent.at(-1).phones, [{ id: 'phone-abcdef12', seal: 'x' }]);
  assert.deepEqual(await hands.sealFor([]), { boxes: [], unpaired: [], macs: [] });
});

test('a Mac that went before it answered isn’t followed by a phone running the same steps again', async () => {
  // It may have run them already: the projector's power pressed twice is off again (review, 2026-12-18).
  const r = rig();
  const page = phonePage(r.phones, { answer: () => ({ code: 0, out: '', err: '' }) });
  able(r.phones, page);
  r.mac.send = (frame) => {
    if (frame.t === 'hands' && frame.op === 'scripts-run') setImmediate(() => r.hands.leave(r.mac));
  };
  const said = await r.scripts.runAll([{ script: 'roku', control: 'poweroff' }]);
  assert.deepEqual(page.did, [], 'not run again on the phone');
  assert.deepEqual(said, { ok: false, text: NO_MAC_SCRIPTS }, 'said as it was before phones');
  // runRouted alone, a Mac that answers with nothing more than that.
  const phones = createPhoneHands();
  const other = phonePage(phones, { answer: () => ({ code: 0, out: '', err: '' }) });
  able(phones, other);
  const mac = { has: () => true, run: async () => ({ ok: false, text: NO_MAC_SCRIPTS }) };
  assert.deepEqual(await runRouted({ steps: [{ script: 'roku', control: 'poweron' }, { script: 'lights', control: 'off' }], snapshot: snapshotIn(RAW), mac, phones, none: NO_MAC_SCRIPTS }), { ok: false, text: NO_MAC_SCRIPTS });
  assert.deepEqual(other.did, []);
});

test('a phone that says it needs the Mac (a projector it can’t wake) hands the step to the Mac; with none, its words', async () => {
  const NEEDS = 'Error: That needs your Mac: the projector isn’t answering, and only the Mac can wake it from deep standby (Wake-on-LAN). On the projector, turn on Fast TV start.\n';
  const r = rig();
  const page = phonePage(r.phones, { answer: () => ({ code: 1, out: '', err: NEEDS }) });
  able(r.phones, page);
  r.talk(page);
  assert.deepEqual(await r.scripts.runAll([{ script: 'roku', control: 'poweron' }]), { ok: true, text: 'Mac ran 1.' });
  assert.deepEqual(page.did.map((one) => one.args), [['on']], 'the phone tried first');
  assert.deepEqual(r.mac.runs, [[{ script: 'roku', control: 'poweron' }]], 'then the Mac, which wakes it');
  const away = rig({ mac: false });
  const only = phonePage(away.phones, { answer: () => ({ code: 1, out: '', err: NEEDS }) });
  able(away.phones, only);
  const said = await away.scripts.runAll([{ script: 'roku', control: 'poweron' }]);
  assert.equal(said.ok, false);
  assert.match(said.text, /^That needs your Mac: the projector isn’t answering/);
  // Any other failure is the phone's answer: the Mac isn't asked as well.
  const other = rig();
  const failing = phonePage(other.phones, { answer: () => ({ code: 1, out: '', err: 'Error: Volume can’t be read.\n' }) });
  able(other.phones, failing);
  other.talk(failing);
  assert.equal((await other.scripts.runAll([{ script: 'roku', control: 'volume', value: 30 }])).ok, false);
  assert.equal(other.mac.runs.length, 0);
});

test('only his iPhone app says what a phone can do: a signed-in browser tab isn’t taken for it', () => {
  const phones = createPhoneHands({ seal: async () => [] });
  const tab = phonePage(phones);
  tab.agent = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 Safari/605.1.15';
  assert.equal(phones.told(tab, { kinds: { 'roku-ecp': VERBS }, seal: phoneKey().seal, held: { roku: '0123456789abcdef' } }), false);
  assert.equal(phones.count, 0);
  assert.deepEqual(phones.seals(), [], 'its key isn’t kept, so nothing’s sealed for it');
  assert.deepEqual(phones.fitting({ block: 'roku', kind: 'roku-ecp', verb: 'on' }), [], 'and no step goes to it');
});

test('a Mac that joins seals for his phones once its scripts arrive, and a phone with no box here asks again', async () => {
  const key = phoneKey();
  let hands;
  const phones = createPhoneHands({ seal: (list) => hands.sealFor(list) });
  hands = createRemoteHands({ phones, onScriptsChanged: (change) => (change?.mac ? void phones.boxesSoon() : phones.boxesLater()) });
  // The phone said its hands while the Mac was away: its key's kept, with no box.
  const page = phonePage(phones, { id: 'phone-abcdef12' });
  phones.told(page, { kinds: { 'roku-ecp': VERBS }, seal: key.seal, held: {} });
  await tick();
  const box = (frame) => ({ result: { boxes: frame.phones.map((one) => ({ phone: one.id, block: 'roku', kind: 'roku-ecp', version: 'aaaaaaaaaaaaaaaa', box: 'AAAA', sig: SIG })), unpaired: [], changed: [] } });
  const mac = macClient(hands, { ops: { 'seal-for': box } });
  // cloud-link.js's order: hello, then its scripts.
  hands.join(mac);
  hands.frame(mac, { t: 'scripts', scripts: structuredClone(RAW) });
  for (let i = 0; i < 6; i += 1) await tick();
  assert.ok(mac.sent.some((frame) => frame.op === 'seal-for'), 'asked once it had scripts');
  assert.deepEqual(page.kept.map((one) => one.version), ['aaaaaaaaaaaaaaaa']);
  // A Mac with scripts that share nothing isn't asked.
  const plain = macClient(hands, { ops: { 'seal-for': box } });
  hands.join(plain);
  const before = plain.sent.length;
  hands.frame(plain, { t: 'scripts', scripts: { blocks: [{ id: 'lights', manifest: LIGHTS }], scenes: [] } });
  for (let i = 0; i < 6; i += 1) await tick();
  assert.equal(plain.sent.slice(before).filter((frame) => frame.op === 'seal-for').length, 0, 'its scripts share nothing');
  // A phone that comes back holding nothing, with no box kept here for it, asks the Mac again.
  const asked = [];
  const lone = createPhoneHands({ seal: async (list) => (asked.push(list), []) });
  lone.told(phonePage(lone, { id: 'phone-abcdef13' }), { kinds: { 'roku-ecp': VERBS }, seal: key.seal, held: {} });
  await tick();
  lone.told(phonePage(lone, { id: 'phone-abcdef13' }), { kinds: { 'roku-ecp': VERBS }, seal: key.seal, held: {} });
  await tick();
  assert.equal(asked.length, 2);
});

test('the others a title was found on go to the phone, for it to pick as roku.py does', () => {
  const found = { provider: 'disney', app_id: '291097', content_id: 'abc', media_type: 'movie', title: 'T', source: 'wikidata', item: 0, matches: true,
    alternatives: [{ provider: 'hulu', app_id: '2285', content_id: 'def', media_type: 'movie', title: 'T', source: 'wikidata', item: 0, matches: true, extra: 'dropped' }, { provider: 'x', app_id: '', content_id: 'no app' }] };
  assert.deepEqual(resolvedOf(found), {
    provider: 'disney', app_id: '291097', content_id: 'abc', media_type: 'movie', title: 'T', source: 'wikidata', item: 0, matches: true,
    alternatives: [{ provider: 'hulu', app_id: '2285', content_id: 'def', media_type: 'movie', title: 'T', source: 'wikidata', item: 0, matches: true }]
  });
});

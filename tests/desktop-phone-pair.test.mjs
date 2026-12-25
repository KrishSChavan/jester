/**
 * Phone hands, step 2 (2026-12-18): pairing his iPhone with the Mac so his server can't put its own key in the phone's
 * place (phone-pair.js), the Mac's signature on every box, and step 1's loose ends: a shared file edited alone sealed
 * again, the phone's status read kept as what's on, the projector's apps given to the title lookup, the lights from
 * the phone, and a phone that can't reach them handing the step on.
 *
 * PAIR_VECTORS are the known answers the phone's side (Phone/Hands/Pairing.swift) must give too: the commit, the code
 * and a box signature it must accept, from fixed keys and nonces.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { readFile } from 'node:fs/promises';
import { CODE_LABEL, COMMIT_LABEL, codeOf, codeText, commitOf, createPairing, keepText, loadSigningKey, signBox, signOf, verifyBox } from '../desktop/src/main/phone-pair.js';
import { createPhoneHands, createShareWatch, runRouted, sealBoxes, sharedFiles, sharedVersions } from '../desktop/src/main/phone-hands.js';
import { createRemoteHands, NO_MAC_SCRIPTS } from '../desktop/src/main/remote-hands.js';
import { checkManifest, PHONE_KINDS, shareOf } from '../desktop/src/main/script-manifest.js';
import { commandLines } from '../desktop/src/main/script-remote.js';
import { snapshotIn } from '../desktop/src/main/scripts.js';
import { openBox } from '../desktop/src/main/phone-seal.js';

/** A private key at its full 32 bytes: node leaves off a leading zero, one key in 256. */
const whole32 = (key) => Buffer.concat([Buffer.alloc(32), key]).subarray(-32);

const tick = () => new Promise((resolve) => setImmediate(resolve));
const ticks = async (n = 8) => {
  for (let i = 0; i < n; i += 1) await tick();
};

/**
 * Known answers, for Pairing.swift to be checked against (the same numbers, from the same inputs):
 *   phone key: P-256 private scalar 0x11 × 32; Mac key: 0x22 × 32 (their public halves below, X9.63, base64)
 *   Np: bytes 1…32; Nm: bytes 33…64
 *   commit = SHA256("jester pair commit v1" ‖ PKp ‖ Np);  code = uint32be(SHA256("jester pair code v1" ‖ PKp ‖ PKm ‖ Np ‖ Nm)[0..4]) % 1e6
 *   keep = "jester phone keep v1|phone|block|kind|version|box", and `sig` a Node signature over it with the Mac's key
 *   (ECDSA is randomized: the phone checks it verifies, not that it makes the same bytes).
 */
export const PAIR_VECTORS = Object.freeze({
  phonePrivate: '11'.repeat(32),
  macPrivate: '22'.repeat(32),
  phoneSeal: 'BAIX5hfwtkQ5KCePlpmeaaI6TywVK99tbN9m5bgCgtTtGUp968uXcS0t2jyoWqh2Wlb0X8dYWZZS8ol8ZTBuV5Q=',
  macSign: 'BNZak5d8qj0bCBhS/1ennkZfFmBXcwS66tUF3TpIWJzzUBheiVNy32Ih6joTdVfkc/3bZ1XwW9UHw8Uz/OnJEoU=',
  phoneNonce: 'AQIDBAUGBwgJCgsMDQ4PEBESExQVFhcYGRobHB0eHyA=',
  macNonce: 'ISIjJCUmJygpKissLS4vMDEyMzQ1Njc4OTo7PD0+P0A=',
  commit: '4/RkPy64Vloi4EVVcWPMBN7+7PANNpIFwTT7FYmxVMQ=',
  code: 306582,
  codeText: '306 582',
  box: { phoneId: 'phone-7f3a-0001', block: 'lights', kind: 'cync-ble', version: '0123456789abcdef', box: 'Qk9Y' },
  keep: 'jester phone keep v1|phone-7f3a-0001|lights|cync-ble|0123456789abcdef|Qk9Y',
  sig: 'CrnWhXNgv2eYezxQB7+QuIDS+X3Ql8vZ4d5yYEl/yLQ/LXOSk2oSTxt0IADCQhCb/9sooQ1V4JxbhrOuewKTnA=='
});

/** The Mac's signing key in the vectors, as a KeyObject. */
function vectorMacKey() {
  const sign = Buffer.from(PAIR_VECTORS.macSign, 'base64');
  return crypto.createPrivateKey({ key: { kty: 'EC', crv: 'P-256', d: Buffer.from(PAIR_VECTORS.macPrivate, 'hex').toString('base64url'), x: sign.subarray(1, 33).toString('base64url'), y: sign.subarray(33).toString('base64url') }, format: 'jwk' });
}

/** A phone as the app is: its seal key, and what it does at each step of pairing (Pairing.swift's part). */
function fakePhone() {
  const ecdh = crypto.createECDH('prime256v1');
  const seal = ecdh.generateKeys('base64', 'uncompressed');
  const nonce = crypto.randomBytes(32);
  return { seal, privateKey: whole32(ecdh.getPrivateKey()), nonce, commit: commitOf(seal, nonce) };
}

function tmp(t, name) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), name));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test('the known answers: commit, code and a box signature, as the phone must make and check them', () => {
  const pub = (hex) => {
    const ecdh = crypto.createECDH('prime256v1');
    ecdh.setPrivateKey(Buffer.from(hex, 'hex'));
    return ecdh.getPublicKey('base64', 'uncompressed');
  };
  const v = PAIR_VECTORS;
  assert.equal(pub(v.phonePrivate), v.phoneSeal);
  assert.equal(pub(v.macPrivate), v.macSign);
  assert.equal(signOf(vectorMacKey()), v.macSign);
  assert.equal(commitOf(v.phoneSeal, v.phoneNonce), v.commit);
  // Worked out again from the spec's words alone, not through phone-pair.js.
  const b = (text) => Buffer.from(text, 'base64');
  assert.equal(crypto.createHash('sha256').update(Buffer.concat([Buffer.from(COMMIT_LABEL), b(v.phoneSeal), b(v.phoneNonce)])).digest('base64'), v.commit);
  assert.equal(crypto.createHash('sha256').update(Buffer.concat([Buffer.from(CODE_LABEL), b(v.phoneSeal), b(v.macSign), b(v.phoneNonce), b(v.macNonce)])).digest().readUInt32BE(0) % 1_000_000, v.code);
  assert.equal(codeOf({ phoneSeal: v.phoneSeal, macSign: v.macSign, phoneNonce: v.phoneNonce, macNonce: v.macNonce }), v.code);
  assert.equal(codeText(v.code), v.codeText);
  assert.equal(codeText(4213), '004 213');
  assert.equal(codeText(0), '000 000');
  assert.equal(keepText(v.box), v.keep);
  assert.equal(verifyBox(v.macSign, v.box, v.sig), true);
  // Each side's inputs matter: swapping the nonces, or the keys, is another code.
  assert.notEqual(codeOf({ phoneSeal: v.phoneSeal, macSign: v.macSign, phoneNonce: v.macNonce, macNonce: v.phoneNonce }), v.code);
  assert.notEqual(codeOf({ phoneSeal: v.macSign, macSign: v.phoneSeal, phoneNonce: v.phoneNonce, macNonce: v.macNonce }), v.code);
  assert.throws(() => commitOf(v.phoneSeal, Buffer.alloc(31)), /32 bytes/);
  assert.throws(() => commitOf('AAAA', v.phoneNonce), /P-256/);
});

test('a box signed by the Mac verifies with its key; another key’s, or any field changed, doesn’t', () => {
  const mine = vectorMacKey();
  const fields = { phoneId: 'phone-abcdef12', block: 'roku', kind: 'roku-ecp', version: 'aaaaaaaaaaaaaaaa', box: Buffer.from('sealed').toString('base64') };
  const sig = signBox(mine, fields);
  assert.equal(Buffer.from(sig, 'base64').length, 64, 'raw r‖s, as CryptoKit’s rawRepresentation');
  assert.equal(verifyBox(PAIR_VECTORS.macSign, fields, sig), true);
  // A server that was taken over signs with a key of its own: refused by the key the phone pinned.
  const forger = crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' }).privateKey;
  assert.equal(verifyBox(PAIR_VECTORS.macSign, fields, signBox(forger, fields)), false);
  assert.equal(verifyBox(signOf(forger), fields, sig), false);
  for (const change of [{ phoneId: 'phone-other1' }, { block: 'lights' }, { kind: 'cync-ble' }, { version: 'bbbbbbbbbbbbbbbb' }, { box: 'AAAA' }]) {
    assert.equal(verifyBox(PAIR_VECTORS.macSign, { ...fields, ...change }, sig), false, JSON.stringify(change));
  }
  for (const bad of ['', 'AAAA', null, Buffer.alloc(64).toString('base64'), `${sig.slice(0, -4)}!!!!`]) assert.equal(verifyBox(PAIR_VECTORS.macSign, fields, bad), false);
  assert.equal(verifyBox('not a key', fields, sig), false);
});

test('the Mac’s signing key is made once, kept for this user only, and never written over', (t) => {
  const dir = tmp(t, 'jester-pair-key-');
  const file = path.join(dir, 'phone-pair-key.pem');
  const logs = [];
  const first = loadSigningKey({ file, log: (line) => logs.push(line) });
  assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  assert.equal(signOf(loadSigningKey({ file })), signOf(first), 'the same key each start');
  assert.ok(logs.some((line) => /signing key was made/.test(line)));
  fs.writeFileSync(file, 'not a key');
  assert.throws(() => loadSigningKey({ file }));
  assert.equal(fs.readFileSync(file, 'utf8'), 'not a key', 'a key the phones pinned isn’t replaced behind their back');
});

/** The Mac's pairing, with its dialog answered by `answer` and what it tells the server kept. */
function macPairing(t, { answer = async () => true, now = () => Date.now() } = {}) {
  const dir = tmp(t, 'jester-pair-');
  const asked = [];
  const told = [];
  const logs = [];
  const pairing = createPairing({
    keyFile: path.join(dir, 'key.pem'),
    pinsFile: path.join(dir, 'pairs.json'),
    name: () => 'Krish’s MacBook Pro',
    confirm: async (ask) => (asked.push(ask), answer(ask)),
    notify: (frame) => told.push(frame),
    log: (...parts) => logs.push(parts.join(' ')),
    now
  });
  return { pairing, asked, told, logs, dir };
}

test('pairing: the code the Mac’s dialog shows is the one the phone works out; Matches pins the phone', async (t) => {
  const { pairing, asked, told, dir } = macPairing(t);
  const phone = fakePhone();
  const started = pairing.handle({ step: 'start', phone: { id: 'phone-abcdef12', name: 'Krish’s iPhone' }, seal: phone.seal, commit: phone.commit });
  assert.equal(started.name, 'Krish’s MacBook Pro');
  assert.equal(started.sign, pairing.sign);
  assert.equal(Buffer.from(started.nonce, 'base64').length, 32);
  const phoneCode = codeText(codeOf({ phoneSeal: phone.seal, macSign: started.sign, phoneNonce: phone.nonce, macNonce: started.nonce }));
  assert.deepEqual(pairing.handle({ step: 'reveal', phone: { id: 'phone-abcdef12' }, nonce: phone.nonce.toString('base64') }), { shown: true }, 'answered at once; the dialog’s answer comes on its own');
  await ticks();
  assert.deepEqual(asked, [{ phone: 'Krish’s iPhone', code: phoneCode }]);
  assert.deepEqual(told, [{ t: 'phone-paired', phone: 'phone-abcdef12', paired: true }]);
  assert.deepEqual(Object.keys(pairing.pins()), ['phone-abcdef12']);
  assert.equal(pairing.pins()['phone-abcdef12'].seal, phone.seal);
  assert.equal(fs.statSync(path.join(dir, 'pairs.json')).mode & 0o777, 0o600);
  // Forgetting is one call and a log line; nothing's sealed for it until it pairs again.
  assert.equal(pairing.forget(), 1);
  assert.deepEqual(pairing.pins(), {});
});

test('pairing: a nonce that isn’t the one committed to is refused, with no dialog', async (t) => {
  const { pairing, asked, logs } = macPairing(t);
  const phone = fakePhone();
  pairing.handle({ step: 'start', phone: { id: 'phone-abcdef12' }, seal: phone.seal, commit: phone.commit });
  const other = crypto.randomBytes(32).toString('base64');
  assert.equal(pairing.handle({ step: 'reveal', phone: { id: 'phone-abcdef12' }, nonce: other }).refused, true);
  assert.ok(logs.some((line) => /doesn’t match what the phone committed to/.test(line)));
  // That pairing's over: the right nonce now finds nothing under way.
  assert.equal(pairing.handle({ step: 'reveal', phone: { id: 'phone-abcdef12' }, nonce: phone.nonce.toString('base64') }).refused, true);
  await ticks();
  assert.deepEqual(asked, []);
  assert.deepEqual(pairing.pins(), {});
  for (const bad of [{ seal: 'AAAA', commit: phone.commit }, { seal: phone.seal, commit: 'AAAA' }]) {
    assert.equal(pairing.handle({ step: 'start', phone: { id: 'phone-abcdef12' }, ...bad }).refused, true);
  }
  assert.equal(pairing.handle({ step: 'start', phone: { id: 'x' }, seal: phone.seal, commit: phone.commit }).refused, true);
  assert.equal(pairing.handle({ step: 'nope' }).refused, true);
});

test('pairing: “Doesn’t match” pins nothing and keeps that phone out ten minutes; one dialog at a time', async (t) => {
  let clock = 1_000_000;
  let release;
  const { pairing, told } = macPairing(t, { now: () => clock, answer: () => new Promise((resolve) => (release = resolve)) });
  const phone = fakePhone();
  const start = (who = 'phone-abcdef12', key = phone) => pairing.handle({ step: 'start', phone: { id: who }, seal: key.seal, commit: key.commit });
  start();
  // A newer start takes the place of one not revealed yet.
  const again = start();
  pairing.handle({ step: 'reveal', phone: { id: 'phone-abcdef12' }, nonce: phone.nonce.toString('base64') });
  assert.ok(again.nonce);
  await ticks();
  assert.equal(pairing.asking, true);
  assert.match(start('phone-other12', fakePhone()).why, /already asking/);
  release(false);
  await ticks();
  assert.equal(pairing.asking, false);
  assert.deepEqual(told, [{ t: 'phone-paired', phone: 'phone-abcdef12', paired: false }]);
  assert.deepEqual(pairing.pins(), {});
  assert.match(start().why, /didn’t match/);
  clock += 10 * 60_000 + 1;
  assert.ok(start().sign, 'asked again after ten minutes');
});

test('pairing: the Mac takes at most three starts in ten minutes, from every phone together, revealed or not', async (t) => {
  let clock = 2_000_000;
  const { pairing, asked, logs } = macPairing(t, { now: () => clock, answer: async () => false });
  // A server playing the phone: start after start, each giving it the code the Mac would show, never revealing one
  // that doesn't match the phone's. Counted, it gets three tries, not as many as it likes.
  let taken = 0;
  for (let i = 0; i < 50; i += 1) {
    const phone = fakePhone();
    if (pairing.handle({ step: 'start', phone: { id: `phone-try-${String(i).padStart(4, '0')}` }, seal: phone.seal, commit: phone.commit }).nonce) taken += 1;
  }
  assert.equal(taken, 3);
  assert.ok(logs.some((line) => /3 were begun in the last ten minutes/.test(line)));
  assert.deepEqual(asked, [], 'a start shows nothing');
  // Nor can it put up dialog after dialog by naming a new phone each time.
  clock += 10 * 60_000 + 1;
  for (let i = 0; i < 6; i += 1) {
    const phone = fakePhone();
    const id = `phone-new-${i}-abcd`;
    if (!pairing.handle({ step: 'start', phone: { id }, seal: phone.seal, commit: phone.commit }).nonce) continue;
    pairing.handle({ step: 'reveal', phone: { id }, nonce: phone.nonce.toString('base64') });
    await ticks();
  }
  assert.equal(asked.length, 3);
  clock += 10 * 60_000 + 1;
  const phone = fakePhone();
  assert.ok(pairing.handle({ step: 'start', phone: { id: 'phone-abcdef12' }, seal: phone.seal, commit: phone.commit }).nonce, 'again ten minutes on');
});

test('the Mac seals only for a phone pinned with the key the server gave: unpaired gets nothing, a changed key is logged', (t) => {
  const dir = tmp(t, 'jester-pair-seal-');
  fs.writeFileSync(path.join(dir, 'roku_config.json'), '{"ip":"192.0.2.4"}');
  const ROKU = { jester: 1, name: 'Roku', run: 'roku.py', phone: { kind: 'roku-ecp', share: ['roku_config.json'] }, controls: [{ id: 'on', kind: 'button', label: 'On', args: ['on'] }] };
  const blocks = [{ id: 'roku', folder: dir, manifest: checkManifest(ROKU).manifest }];
  const paired = fakePhone();
  const stranger = fakePhone();
  const swapped = fakePhone();
  const key = vectorMacKey();
  const logs = [];
  const pins = { 'phone-paired1': { seal: paired.seal, name: 'Krish’s iPhone' }, 'phone-swapped': { seal: swapped.seal, name: 'Old iPhone' } };
  const sealed = sealBoxes({
    phones: [{ id: 'phone-paired1', seal: paired.seal }, { id: 'phone-strange', seal: stranger.seal }, { id: 'phone-swapped', seal: fakePhone().seal }],
    blocks, pins, sign: (fields) => signBox(key, fields), log: (line) => logs.push(line)
  });
  assert.deepEqual(sealed.boxes.map((box) => box.phone), ['phone-paired1']);
  assert.deepEqual(sealed.unpaired, ['phone-strange']);
  assert.deepEqual(sealed.changed, ['phone-swapped']);
  assert.ok(logs.includes('phone hands: Old iPhone offered a key it wasn’t paired with'));
  const [box] = sealed.boxes;
  assert.equal(verifyBox(PAIR_VECTORS.macSign, { phoneId: box.phone, block: box.block, kind: box.kind, version: box.version, box: box.box }, box.sig), true);
  assert.match(openBox({ phoneId: 'phone-paired1', privateKey: paired.privateKey, block: 'roku', kind: 'roku-ecp', version: box.version, box: box.box }), /192\.0\.2\.4/);
  // With no way to sign, nothing's sealed at all; with nothing shared, no phone's asked to pair.
  assert.deepEqual(sealBoxes({ phones: [{ id: 'phone-paired1', seal: paired.seal }], blocks, pins }).boxes, []);
  assert.deepEqual(sealBoxes({ phones: [{ id: 'phone-strange', seal: stranger.seal }], blocks: [{ id: 'x', folder: dir, manifest: { ...blocks[0].manifest, phone: undefined } }], pins }).unpaired, []);
});

/**
 * His server with the Mac (its real pairing and sealing, as main.js's 'pair' and 'seal-for' do them) and the phone's
 * page (its native side played by the test): what goes through the server is only relayed.
 */
function wholeRig(t, { answer = async () => true } = {}) {
  const dir = tmp(t, 'jester-pair-rig-');
  const folder = path.join(dir, 'lights');
  fs.mkdirSync(folder);
  const config = path.join(dir, 'home', '.config', 'cync-lights', 'config.json');
  fs.mkdirSync(path.dirname(config), { recursive: true });
  fs.writeFileSync(config, '{"version":1,"homes":[{"name":"Home","mesh_key":"made-up-key"}]}');
  const LIGHTS = {
    jester: 1, name: 'Lights', run: 'lights', status: ['status', '--json'],
    phone: { kind: 'cync-ble', share: [{ as: 'config.json', from: '~/.config/cync-lights/config.json' }] },
    controls: [{ id: 'off', kind: 'button', label: 'Off', args: ['off'], done: 'Lights off.', words: ['lights off'] }]
  };
  const manifest = checkManifest(LIGHTS).manifest;
  const mac = macPairing(t, { answer });
  let hands;
  const phones = createPhoneHands({ file: path.join(dir, 'server', 'phone-boxes.json'), seal: (list) => hands.sealFor(list), pair: (macId, args) => hands.pair(macId, args), graceMs: 20 });
  hands = createRemoteHands({ phones });
  const client = { id: 1, role: 'mac', device: { id: 'mac-krish-0001', name: 'Krish’s MacBook Pro' }, sent: [] };
  client.send = (frame) => {
    if (frame.t !== 'hands') return;
    client.sent.push(frame);
    setImmediate(() => {
      let result;
      if (frame.op === 'seal-for') result = sealBoxes({ phones: frame.phones, blocks: [{ id: 'lights', folder, manifest }], pins: mac.pairing.pins(), sign: mac.pairing.signBox, home: path.join(dir, 'home') });
      else if (frame.op === 'pair') result = mac.pairing.handle(frame);
      else return;
      hands.frame(client, { t: 'hands-reply', id: frame.id, result: JSON.parse(JSON.stringify(result)) });
    });
  };
  // How the Mac tells the server its dialog was answered (cloud-link.js send).
  const notified = mac.told;
  const pump = () => {
    while (notified.length) hands.frame(client, notified.shift());
  };
  hands.join(client);
  hands.frame(client, { t: 'scripts', scripts: { blocks: [{ id: 'lights', manifest }], scenes: [] } });
  const phone = fakePhone();
  const page = { id: 2, role: 'page', agent: 'Mozilla/5.0 (iPhone) JesterPhone/1.5', device: { id: 'phone-abcdef12', name: 'Krish’s iPhone' }, got: [] };
  page.message = (message) => page.got.push(message);
  return { dir, phones, hands, client, mac, phone, page, pump, config };
}

test('pairing end to end through the server: asked, relayed, compared, paired, then a signed box only the phone opens', async (t) => {
  const r = wholeRig(t);
  r.phones.told(r.page, { kinds: { 'cync-ble': ['on', 'off', 'status'] }, seal: r.phone.seal, held: {} });
  await ticks();
  const ask = r.page.got.find((m) => m.type === 'jester/phone-pair');
  assert.deepEqual(ask, { type: 'jester/phone-pair', step: 'ask', mac: { id: 'mac-krish-0001', name: 'Krish’s MacBook Pro' } });
  assert.equal(r.page.got.filter((m) => m.type === 'jester/phone-keep').length, 0, 'nothing for an unpaired phone');
  // The app's sheet: Pair. Its start goes to the Mac as it is; the Mac's key and nonce come back.
  assert.equal(r.phones.pairFrom(r.page, { type: 'jester/phone-pair', step: 'start', mac: ask.mac, seal: r.phone.seal, commit: r.phone.commit }), true);
  await ticks();
  const macStep = r.page.got.find((m) => m.step === 'mac');
  assert.equal(macStep.sign, r.mac.pairing.sign);
  const startOp = r.client.sent.find((f) => f.op === 'pair');
  assert.deepEqual({ step: startOp.step, phone: startOp.phone, seal: startOp.seal, commit: startOp.commit }, { step: 'start', phone: { id: 'phone-abcdef12', name: 'Krish’s iPhone' }, seal: r.phone.seal, commit: r.phone.commit }, 'relayed, nothing added');
  const phoneCode = codeText(codeOf({ phoneSeal: r.phone.seal, macSign: macStep.sign, phoneNonce: r.phone.nonce, macNonce: macStep.nonce }));
  r.phones.pairFrom(r.page, { type: 'jester/phone-pair', step: 'reveal', mac: ask.mac, nonce: r.phone.nonce.toString('base64') });
  await ticks();
  assert.deepEqual(r.mac.asked, [{ phone: 'Krish’s iPhone', code: phoneCode }], 'the same six digits on the Mac');
  r.pump();
  await ticks(12);
  assert.ok(r.page.got.some((m) => m.step === 'done' && m.paired === true));
  const keep = r.page.got.find((m) => m.type === 'jester/phone-keep');
  assert.equal(keep.mac, 'mac-krish-0001');
  assert.equal(verifyBox(macStep.sign, { phoneId: 'phone-abcdef12', block: keep.block, kind: keep.kind, version: keep.version, box: keep.box }, keep.sig), true);
  const opened = JSON.parse(openBox({ phoneId: 'phone-abcdef12', privateKey: r.phone.privateKey, block: 'lights', kind: 'cync-ble', version: keep.version, box: keep.box }));
  assert.deepEqual(Object.keys(opened.files), ['config.json'], 'keyed by its `as` name');
  const kept = fs.readFileSync(path.join(r.dir, 'server', 'phone-boxes.json'), 'utf8');
  assert.equal(kept.includes('made-up-key'), false, 'the server keeps ciphertext only');
  assert.equal(JSON.parse(kept).phones['phone-abcdef12'].boxes.lights.sig, keep.sig);
});

test('a start for a key the phone didn’t tell is dropped; “Not now” holds a day; asking waits ten minutes', async (t) => {
  let clock = 5_000_000;
  const phones = createPhoneHands({ now: () => clock, seal: async (list) => ({ boxes: [], unpaired: list.map((one) => ({ phone: one.id, mac: { id: 'mac-krish-0001', name: 'Mac' } })) }) });
  const page = { role: 'page', agent: 'JesterPhone/1.5', device: { id: 'phone-abcdef12' }, got: [], message(m) { this.got.push(m); } };
  const phone = fakePhone();
  phones.told(page, { kinds: {}, seal: phone.seal, held: {} });
  await ticks();
  const asks = () => page.got.filter((m) => m.step === 'ask').length;
  assert.equal(asks(), 1);
  await phones.boxesSoon();
  assert.equal(asks(), 1, 'not again within ten minutes');
  clock += 10 * 60_000 + 1;
  await phones.boxesSoon();
  assert.equal(asks(), 2);
  assert.equal(phones.pairFrom(page, { step: 'later', mac: { id: 'mac-krish-0001' } }), true);
  clock += 23 * 3600_000;
  await phones.boxesSoon();
  assert.equal(asks(), 2, 'a day after “Not now”');
  clock += 3600_000 + 1;
  await phones.boxesSoon();
  assert.equal(asks(), 3);
  assert.equal(phones.pairFrom(page, { step: 'start', mac: { id: 'mac-krish-0001' }, seal: fakePhone().seal, commit: phone.commit }), false, 'another key than the one it told');
  assert.equal(phones.pairFrom(page, { step: 'reveal', mac: { id: 'mac-krish-0001' }, nonce: 'AAAA' }), false);
  assert.equal(phones.pairFrom({ role: 'page', device: { id: 'phone-other12' }, message() {} }, { step: 'later', mac: { id: 'mac-krish-0001' } }), false, 'a page that never said its hands');
  // With no Mac to relay to, the app's told the pairing failed.
  assert.equal(phones.pairFrom(page, { step: 'start', mac: { id: 'mac-krish-0001' }, seal: phone.seal, commit: phone.commit }), true);
  await ticks();
  assert.equal(page.got.at(-1).step, 'failed');
});

test('paired on the Mac alone (the phone’s Cancel): its boxes wait, the phone is asked again, and they go once it pins', async (t) => {
  const r = wholeRig(t);
  // The app says which Macs it's paired with: none yet.
  r.phones.told(r.page, { kinds: { 'cync-ble': ['on', 'off', 'status'] }, seal: r.phone.seal, held: {}, macs: [] });
  await ticks();
  const ask = r.page.got.find((m) => m.step === 'ask');
  r.phones.pairFrom(r.page, { type: 'jester/phone-pair', step: 'start', mac: ask.mac, seal: r.phone.seal, commit: r.phone.commit });
  await ticks();
  r.phones.pairFrom(r.page, { type: 'jester/phone-pair', step: 'reveal', mac: ask.mac, nonce: r.phone.nonce.toString('base64') });
  await ticks();
  r.pump();
  await ticks(12);
  // The Mac pinned the phone and sealed it a box; the phone hasn't pinned the Mac, so the box isn't sent to be refused.
  assert.ok(r.page.got.some((m) => m.step === 'done' && m.paired === true));
  assert.equal(r.page.got.filter((m) => m.type === 'jester/phone-keep').length, 0, 'held back while the phone isn’t paired');
  assert.equal(r.page.got.filter((m) => m.step === 'ask').length, 2, 'asked again: it pinned nothing (Cancel)');
  // The phone pairs (its Matches) and says so: the box goes now, on the same connection.
  r.phones.told(r.page, { kinds: { 'cync-ble': ['on', 'off', 'status'] }, seal: r.phone.seal, held: {}, macs: ['mac-krish-0001'] });
  const keeps = r.page.got.filter((m) => m.type === 'jester/phone-keep');
  assert.equal(keeps.length, 1);
  assert.equal(keeps[0].mac, 'mac-krish-0001');
  // A box the phone refused before it pinned (an app from before `macs`, or a race) goes again once it says it has.
  const before = r.page.got.length;
  r.phones.told(r.page, { kinds: { 'cync-ble': ['on', 'off', 'status'] }, seal: r.phone.seal, held: {}, macs: ['mac-krish-0001'] });
  assert.equal(r.page.got.length, before, 'not again on the same connection while nothing changed');
  r.phones.told(r.page, { kinds: { 'cync-ble': ['on', 'off', 'status'] }, seal: r.phone.seal, held: {}, macs: ['mac-krish-0001', 'mac-other-0002'] });
  assert.equal(r.page.got.filter((m) => m.type === 'jester/phone-keep').length, 2);
});

test('two Macs to pair with: “Not now” to one, and the other is asked about; a “Not now” for a Mac never asked about is dropped', async () => {
  const clock = 7_000_000;
  const both = [{ id: 'mac-projector1', name: 'Projector Mac' }, { id: 'mac-lights-001', name: 'Lights Mac' }];
  const phones = createPhoneHands({ now: () => clock, seal: async (list) => ({ boxes: [], unpaired: list.flatMap((one) => both.map((mac) => ({ phone: one.id, mac }))) }) });
  const page = { role: 'page', agent: 'JesterPhone/1.5', device: { id: 'phone-abcdef12' }, got: [], message(m) { this.got.push(m); } };
  phones.told(page, { kinds: {}, seal: fakePhone().seal, held: {} });
  await ticks();
  const asked = () => page.got.filter((m) => m.step === 'ask').map((m) => m.mac.id);
  assert.deepEqual(asked(), ['mac-projector1']);
  await phones.boxesSoon();
  assert.deepEqual(asked(), ['mac-projector1'], 'one question at a time');
  assert.equal(phones.pairFrom(page, { step: 'later', mac: { id: 'mac-projector1' } }), true);
  await phones.boxesSoon();
  assert.deepEqual(asked(), ['mac-projector1', 'mac-lights-001']);
  assert.equal(phones.pairFrom(page, { step: 'later', mac: { id: 'mac-made-up-0001' } }), false, 'nothing kept for it');
});

test('a box from before pairing (unsigned) isn’t kept or sent', async (t) => {
  const dir = tmp(t, 'jester-pair-old-');
  const file = path.join(dir, 'phone-boxes.json');
  const phone = fakePhone();
  fs.writeFileSync(file, JSON.stringify({ phones: { 'phone-abcdef12': { seal: phone.seal, boxes: { roku: { kind: 'roku-ecp', version: 'aaaaaaaaaaaaaaaa', box: 'AAAA', at: 1 } } } } }));
  const phones = createPhoneHands({ file });
  const page = { role: 'page', agent: 'JesterPhone/1.5', device: { id: 'phone-abcdef12' }, got: [], message(m) { this.got.push(m); } };
  phones.told(page, { kinds: {}, seal: phone.seal, held: {} });
  assert.deepEqual(page.got, []);
  assert.equal(phones.takeBoxes([{ phone: 'phone-abcdef12', block: 'roku', kind: 'roku-ecp', version: 'bbbbbbbbbbbbbbbb', box: 'AAAA', mac: 'mac-krish-0001' }]), 0, 'no signature');
});

test('the server marks each box with the Mac that sealed it; unpaired and changed-key phones are asked to pair', async () => {
  const hands = createRemoteHands();
  const mac = { id: 1, role: 'mac', device: { id: 'mac-krish-0001', name: 'Krish’s MacBook Pro' } };
  mac.send = (frame) => frame.t === 'hands' && frame.op === 'seal-for' && setImmediate(() => hands.frame(mac, { t: 'hands-reply', id: frame.id, result: {
    boxes: [{ phone: 'phone-paired1', block: 'roku', kind: 'roku-ecp', version: 'aaaaaaaaaaaaaaaa', box: 'AAAA', sig: 'S', mac: 'forged-by-mac' }],
    unpaired: ['phone-strange'], changed: ['phone-swapped'], versions: { roku: 'aaaaaaaaaaaaaaaa' }
  } }));
  hands.join(mac);
  hands.frame(mac, { t: 'scripts', scripts: { blocks: [{ id: 'roku', manifest: { jester: 1, name: 'Roku', run: 'roku.py', phone: { kind: 'roku-ecp', share: ['roku_config.json'] }, controls: [{ id: 'on', kind: 'button', label: 'On', args: ['on'] }] } }], scenes: [] } });
  const got = await hands.sealFor([{ id: 'phone-paired1', seal: 'x' }]);
  assert.equal(got.boxes[0].mac, 'mac-krish-0001', 'the Mac it came from, as the server knows it');
  assert.deepEqual(got.unpaired, [
    { phone: 'phone-strange', mac: { id: 'mac-krish-0001', name: 'Krish’s MacBook Pro' } },
    { phone: 'phone-swapped', mac: { id: 'mac-krish-0001', name: 'Krish’s MacBook Pro' }, changed: true }
  ]);
});

// ——— The lights' manifest and its files from outside the folder ———

test('a manifest may share a file from elsewhere on the Mac as {as, from}; cync-ble is a kind', () => {
  assert.ok(PHONE_KINDS.includes('cync-ble'));
  const base = { jester: 1, name: 'Lights', run: 'lights', controls: [{ id: 'off', kind: 'button', label: 'Off', args: ['off'] }] };
  const { manifest, problems } = checkManifest({ ...base, phone: { kind: 'cync-ble', share: [{ as: 'config.json', from: '~/.config/cync-lights/config.json' }, 'notes.txt', { as: 'x.json', from: 'relative/x.json' }, { as: 'y.json', from: '/etc/../y.json' }, { as: '../z', from: '/tmp/z' }, { as: 'w.json' }] } });
  assert.deepEqual(manifest.phone, { kind: 'cync-ble', share: [{ as: 'config.json', from: '~/.config/cync-lights/config.json' }, 'notes.txt', 'w.json'] });
  assert.equal(problems.length, 3);
  assert.ok(problems.some((line) => /isn’t a file’s full path/.test(line)));
  // Checked again on the server (snapshotIn), it's the same.
  assert.deepEqual(checkManifest(manifest).manifest.phone, manifest.phone);
  assert.deepEqual(shareOf('a.json'), { as: 'a.json', from: '' });
  assert.equal(shareOf({ as: 'a.json', from: 'x\u0000' }), null);
  // The Mac's dialog before such a manifest is allowed says what's shared, and from where.
  assert.ok(commandLines(manifest).includes('Shared with your paired iPhone: config.json (from ~/.config/cync-lights/config.json), notes.txt, w.json'));
});

test('a `from` file is read through its links, must be a plain file of at most 64 KB, and ~ is the home folder', (t) => {
  const dir = tmp(t, 'jester-pair-from-');
  const home = path.join(dir, 'home');
  const folder = path.join(dir, 'lights');
  fs.mkdirSync(path.join(home, '.config', 'cync-lights'), { recursive: true });
  fs.mkdirSync(folder);
  fs.writeFileSync(path.join(home, '.config', 'cync-lights', 'real.json'), '{"homes":[]}');
  fs.symlinkSync(path.join(home, '.config', 'cync-lights', 'real.json'), path.join(home, '.config', 'cync-lights', 'config.json'));
  fs.writeFileSync(path.join(dir, 'big.json'), 'x'.repeat(64 * 1024 + 1));
  fs.mkdirSync(path.join(dir, 'adir'));
  const block = (share) => ({ id: 'lights', folder, manifest: { phone: { kind: 'cync-ble', share } } });
  const logs = [];
  const read = sharedFiles(block([
    { as: 'config.json', from: '~/.config/cync-lights/config.json' },
    { as: 'big.json', from: path.join(dir, 'big.json') },
    { as: 'dir.json', from: path.join(dir, 'adir') },
    { as: 'gone.json', from: '~/nothing.json' }
  ]), { home, log: (line) => logs.push(line) });
  assert.deepEqual(read.files, { 'config.json': '{"homes":[]}' });
  assert.ok(logs.some((line) => /big\.json .* is over 64 KB/.test(line)));
  assert.ok(logs.some((line) => /dir\.json .* isn’t a file/.test(line)));
  assert.ok(logs.some((line) => /gone\.json .* can’t be read \(ENOENT\)/.test(line)));
  // ~ is this Mac's home, not the folder's; and the same files make the same version.
  assert.equal(sharedFiles(block([{ as: 'config.json', from: '~/.config/cync-lights/config.json' }]), { home: folder }), null);
  assert.deepEqual(sharedVersions([block([{ as: 'config.json', from: '~/.config/cync-lights/config.json' }])], { home }), sharedVersions([block([{ as: 'config.json', from: '~/.config/cync-lights/config.json' }])], { home }));
});

test('a shared file edited alone: the Mac tells the server once, and again only after another change', (t) => {
  const dir = tmp(t, 'jester-pair-watch-');
  const file = path.join(dir, 'config.json');
  fs.writeFileSync(file, '{"a":1}');
  const blocks = [{ id: 'lights', folder: dir, manifest: { phone: { kind: 'cync-ble', share: [{ as: 'config.json', from: file }] } } }];
  let notices = 0;
  const watch = createShareWatch({ blocks: () => blocks, notify: () => (notices += 1) });
  assert.equal(watch.check(), false, 'nothing sealed yet: nothing to compare');
  watch.sealed(sharedVersions(blocks));
  assert.equal(watch.check(), false);
  fs.writeFileSync(file, '{"a":2}');
  fs.utimesSync(file, new Date(), new Date(Date.now() + 5000));
  assert.equal(watch.check(), true);
  assert.equal(watch.check(), false, 'told once for that change');
  assert.equal(notices, 1);
  // The server sealed it again: what's compared is that, and a further edit is told again.
  watch.sealed(sharedVersions(blocks));
  assert.equal(watch.check(), false);
  fs.writeFileSync(file, '{"a":3}');
  fs.utimesSync(file, new Date(), new Date(Date.now() + 9000));
  assert.equal(watch.check(), true);
  assert.equal(notices, 2);
  watch.stop();
});

test('a shared file that couldn’t be read when it was sealed is told of once it can be, and the Mac reads it unpaired too', (t) => {
  const dir = tmp(t, 'jester-pair-later-');
  const file = path.join(dir, 'home', '.config', 'cync-lights', 'config.json');
  const blocks = [{ id: 'lights', folder: dir, manifest: { phone: { kind: 'cync-ble', share: [{ as: 'config.json', from: '~/.config/cync-lights/config.json' }] } } }];
  const stranger = fakePhone();
  const seal = (pins = {}) => sealBoxes({ phones: [{ id: 'phone-strange', seal: stranger.seal }], blocks, pins, sign: () => 'x', home: path.join(dir, 'home') });
  let notices = 0;
  const watch = createShareWatch({ blocks: () => blocks, notify: () => (notices += 1), home: path.join(dir, 'home') });
  // `lights setup` hasn't written its config yet: nothing to seal.
  watch.sealed(seal().versions);
  assert.equal(watch.check(), false);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, '{"version":1}');
  assert.equal(watch.check(), true, 'it appeared');
  assert.equal(notices, 1);
  // Sealed again, with no phone paired: what was read is still what's compared, so it isn't told every minute.
  const again = seal();
  assert.deepEqual(Object.keys(again.versions), ['lights']);
  assert.deepEqual(again.boxes, []);
  watch.sealed(again.versions);
  assert.equal(watch.check(), false);
  fs.rmSync(file);
  assert.equal(watch.check(), true, 'and it went');
  watch.stop();
});

test('the Mac’s “phone-boxes” notice has the server ask for its boxes again', async () => {
  let asked = 0;
  const phones = { boxesSoon: async () => (asked += 1), count: 0 };
  const hands = createRemoteHands({ phones });
  const mac = { id: 1, role: 'mac', device: { id: 'mac-krish-0001', name: 'Mac' }, send() {} };
  hands.join(mac);
  hands.frame(mac, { t: 'scripts', scripts: { blocks: [{ id: 'lights', manifest: { jester: 1, name: 'Lights', run: 'lights', phone: { kind: 'cync-ble', share: ['config.json'] }, controls: [{ id: 'off', kind: 'button', label: 'Off', args: ['off'] }] } }], scenes: [] } });
  const before = asked;
  hands.frame(mac, { t: 'phone-boxes' });
  assert.equal(asked, before + 1);
});

// ——— Routing: a phone that can't reach the lights, what's on, the projector's apps ———

const LIGHTS = {
  jester: 1, name: 'Lights', icon: 'bulb', run: 'lights', status: ['status', '--json'],
  phone: { kind: 'cync-ble', share: [{ as: 'config.json', from: '~/.config/cync-lights/config.json' }] },
  controls: [
    { id: 'off', kind: 'button', label: 'Off', args: ['off'], done: 'Lights off.', words: ['lights off'] },
    { id: 'state', kind: 'ask', label: 'What’s on', args: ['status', '--json'], words: ['are the lights on'] }
  ]
};
const ROKU = {
  jester: 1, name: 'Roku', icon: 'tv', run: 'roku.py', phone: { kind: 'roku-ecp', share: ['roku_config.json'] },
  controls: [{ id: 'watch', kind: 'text', label: 'Play', args: ['watch', '{value}', '--jester'], done: 'Asked the projector to play {value}.', words: ['play {value} on the projector'] }]
};
const RAW = { blocks: [{ id: 'lights', manifest: LIGHTS }, { id: 'roku', manifest: ROKU }], scenes: [] };
const CYNC_VERBS = ['on', 'off', 'brightness', 'temp', 'color', 'status', 'toggle', 'dim', 'list'];
let pages = 0;
function lightsPhone(phones, { answer, active = 0, apps } = {}) {
  const page = { id: ++pages, role: 'page', agent: 'Mozilla/5.0 (iPhone) JesterPhone/1.5', device: { id: `phone-${pages}-abcdef`, name: `phone ${pages}` }, activeAt: active, did: [] };
  page.message = (message) => {
    if (message.type !== 'jester/phone-do') return;
    page.did.push(message);
    const reply = answer(message.args);
    if (reply) setImmediate(() => phones.did(page, { type: 'jester/phone-did', id: message.id, ...reply }));
  };
  phones.told(page, { kinds: { 'cync-ble': CYNC_VERBS, 'roku-ecp': ['watch'] }, held: { lights: '0123456789abcdef', roku: '0123456789abcdef' }, ...(apps ? { apps } : {}) });
  return page;
}
const OUT_OF_RANGE = { code: 3, out: '', err: 'lights: None of your lights answered. Are they in range?\n', retry: true };

test('a phone that can’t reach the lights hands the step on: to the Mac, or another phone; its words only when nothing else can', async () => {
  // The phone talked through is out of range: the Mac runs it.
  let talked = null;
  const phones = createPhoneHands({ talking: () => talked, graceMs: 20 });
  const near = lightsPhone(phones, { answer: () => OUT_OF_RANGE });
  talked = near;
  const macRuns = [];
  const mac = { has: () => true, run: async (items) => (macRuns.push(items), { ok: true, text: 'Lights off.' }) };
  const snapshot = snapshotIn(structuredClone(RAW));
  assert.deepEqual(await runRouted({ steps: [{ script: 'lights', control: 'off' }], snapshot, mac, phones, none: NO_MAC_SCRIPTS }), { ok: true, text: 'Lights off.' });
  assert.deepEqual(near.did.map((one) => one.args), [['off']], 'the phone tried first');
  assert.deepEqual(macRuns, [[{ script: 'lights', control: 'off' }]]);
  // No Mac: the next phone that can (at home, in range) runs it.
  const away = { has: () => false, run: async () => assert.fail('no Mac') };
  const home = lightsPhone(phones, { answer: () => ({ code: 0, out: '✓ Lights: off\n', err: '' }) });
  assert.deepEqual(await runRouted({ steps: [{ script: 'lights', control: 'off' }], snapshot, mac: away, phones, none: NO_MAC_SCRIPTS }), { ok: true, text: 'Lights off.' });
  assert.equal(home.did.length, 1);
  // Nothing else can: the phone's own words ("Are they in range?") are what's said.
  const alone = createPhoneHands({ graceMs: 20 });
  lightsPhone(alone, { answer: () => OUT_OF_RANGE });
  const said = await runRouted({ steps: [{ script: 'lights', control: 'off' }], snapshot, mac: away, phones: alone, none: NO_MAC_SCRIPTS });
  assert.equal(said.ok, false);
  assert.match(said.text, /None of your lights answered/);
  // A failure without `retry` is the phone's answer: nothing else is asked.
  const firm = createPhoneHands({ talking: () => talked2, graceMs: 20 });
  let talked2 = null;
  talked2 = lightsPhone(firm, { answer: () => ({ code: 1, out: '', err: 'lights: That color isn’t one I know.\n' }) });
  const runs = [];
  assert.equal((await runRouted({ steps: [{ script: 'lights', control: 'off' }], snapshot, mac: { has: () => true, run: async (items) => (runs.push(items), { ok: true, text: 'x' }) }, phones: firm, none: NO_MAC_SCRIPTS })).ok, false);
  assert.deepEqual(runs, []);
  // `retry` only as the app sends it, for a step it was asked.
  assert.equal(phones.did(near, { id: 'nope', code: 0, retry: true }), false);
});

test('the phone’s status read is kept as what’s on: his brain’s state lines say it', async () => {
  const hands = createRemoteHands({ phones: null });
  hands.remember({ name: 'Krish’s MacBook Pro', since: Date.now() - 3600_000, abilities: {}, scripts: snapshotIn(structuredClone(RAW)) });
  const phones = createPhoneHands({ graceMs: 20 });
  const withPhones = createRemoteHands({ phones });
  withPhones.remember({ name: 'Krish’s MacBook Pro', since: Date.now() - 3600_000, abilities: {}, scripts: snapshotIn(structuredClone(RAW)) });
  const page = lightsPhone(phones, { answer: (args) => (args[0] === 'status' ? { code: 0, out: '{"summary":"2 of 3 on","say":"Two of your three lights are on.","values":{"power":true}}\n', err: '' } : null) });
  const scripts = withPhones.for('local').scripts;
  assert.equal(scripts.stateLines(), '', 'nothing read yet');
  const said = await scripts.runAll([{ script: 'lights', control: 'state' }]);
  assert.deepEqual(said, { ok: true, text: 'Two of your three lights are on.' });
  assert.deepEqual(page.did.map((one) => one.args), [['status', '--json']]);
  assert.match(scripts.stateLines(), /Lights: 2 of 3 on, just now\./);
  assert.equal(hands.for('local').scripts.stateLines(), '', 'another server’s snapshot isn’t touched');
});

test('a phone’s status read that heard no bulbs (exit 0, “Out of range”) goes to the Mac, and isn’t kept as what’s on', async () => {
  const OUT = { code: 0, out: '{"where": "", "summary": "Out of range", "say": "None of your lights are within Bluetooth range of this Mac.", "values": {}}\n', err: '', retry: true };
  let talked = null;
  const phones = createPhoneHands({ talking: () => talked, graceMs: 20 });
  talked = lightsPhone(phones, { answer: () => OUT });
  const macRuns = [];
  const mac = { has: () => true, run: async (items) => (macRuns.push(items), { ok: true, text: 'Two of your three lights are on.' }) };
  const snapshot = snapshotIn(structuredClone(RAW));
  assert.deepEqual(await runRouted({ steps: [{ script: 'lights', control: 'state' }], snapshot, mac, phones, none: NO_MAC_SCRIPTS }), { ok: true, text: 'Two of your three lights are on.' });
  assert.deepEqual(macRuns, [[{ script: 'lights', control: 'state' }]]);
  assert.equal(snapshot.blocks.find((block) => block.id === 'lights').state, null, 'the phone’s range isn’t the lights’ state');
  // With nothing else to run it, the phone's words are said, and still not kept.
  const away = { has: () => false, run: async () => assert.fail('no Mac') };
  const said = await runRouted({ steps: [{ script: 'lights', control: 'state' }], snapshot, mac: away, phones, none: NO_MAC_SCRIPTS });
  assert.match(said.text, /None of your lights/);
  assert.equal(snapshot.blocks.find((block) => block.id === 'lights').state, null);
});

test('a change the phone made lets go of what was read before it: his brain isn’t told the old state', async () => {
  const phones = createPhoneHands({ graceMs: 20 });
  const withPhones = createRemoteHands({ phones });
  withPhones.remember({ name: 'Krish’s MacBook Pro', since: Date.now() - 3600_000, abilities: {}, scripts: snapshotIn(structuredClone(RAW)) });
  lightsPhone(phones, { answer: (args) => (args[0] === 'status' ? { code: 0, out: '{"summary":"on","say":"Your lights are on."}\n', err: '' } : { code: 0, out: '✓ Lights: off\n', err: '' }) });
  const scripts = withPhones.for('local').scripts;
  await scripts.runAll([{ script: 'lights', control: 'state' }]);
  assert.match(scripts.stateLines(), /Lights: on/);
  assert.deepEqual(await scripts.runAll([{ script: 'lights', control: 'off' }]), { ok: true, text: 'Lights off.' });
  assert.equal(scripts.stateLines(), '');
});

test('the projector’s apps, as the phone last read them, go to the title lookup', async () => {
  const looked = [];
  const phones = createPhoneHands({ graceMs: 20, resolveWatch: async (words, options) => (looked.push([words, options]), { none: true }) });
  const page = lightsPhone(phones, { answer: () => ({ code: 1, out: '', err: 'x' }), apps: { roku: [{ id: '2285', name: 'Hulu' }, { id: '12', name: 'Netflix' }, { id: 'bad id!', name: 'x' }], 'Bad Block': [{ id: '1' }] } });
  assert.deepEqual(phones.list()[0].apps, { roku: [{ id: '2285', name: 'Hulu' }, { id: '12', name: 'Netflix' }] });
  const mac = { has: () => false, run: async () => assert.fail('no Mac') };
  await runRouted({ steps: [{ script: 'roku', control: 'watch', value: 'Modern Family' }], snapshot: snapshotIn(structuredClone(RAW)), mac, phones, none: NO_MAC_SCRIPTS });
  assert.deepEqual(looked, [['Modern Family', { installed: ['2285', '12'] }]]);
  assert.equal(page.did.length, 1);
  // A phone that said no apps: looked up as before, with no list.
  const bare = createPhoneHands({ resolveWatch: async (words, options) => (looked.push([words, options]), { none: true }) });
  await bare.argsFor({ kind: 'roku-ecp', args: ['watch', 'Bluey', '--jester'] });
  assert.deepEqual(looked.at(-1), ['Bluey', undefined]);
});

// ——— The page in his app (web/shim.js) ———

const SHIM = await readFile(new URL('../desktop/src/web/shim.js', import.meta.url), 'utf8');

function appPage(hands) {
  const sockets = [];
  class FakeSocket {
    constructor() {
      this.sent = [];
      sockets.push(this);
    }
    send(text) { this.sent.push(JSON.parse(text)); }
    close() {}
  }
  const context = {
    console, Object, Array, Map, Set, Promise, JSON, Math, Number, String, Uint8Array, Date, btoa, URL,
    crypto: globalThis.crypto, setTimeout, clearTimeout,
    location: { protocol: 'https:', host: 'jester.example' },
    WebSocket: FakeSocket,
    Audio: class { addEventListener() {} },
    Event: class {},
    dispatchEvent() {},
    addEventListener() {},
    matchMedia: () => ({ matches: false }),
    screen: { width: 390, height: 844 },
    localStorage: { getItem: () => null, setItem() {}, removeItem() {} },
    navigator: { userAgent: 'Mozilla/5.0 (iPhone) Mobile/15E148 JesterPhone/1.5', maxTouchPoints: 5 },
    document: {
      visibilityState: 'visible',
      documentElement: { dataset: {}, classList: { add() {}, contains: () => false } },
      body: { append() {} },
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
  const server = (message) => socket.onmessage({ data: JSON.stringify({ t: 'msg', message, sender: {} }) });
  const said = (type) => socket.sent.filter((frame) => frame.t === 'msg' && frame.message?.type === type).map((frame) => frame.message);
  return { socket, server, said };
}

test('the page passes pairing to the app and sends back only what the app gives; boxes carry their signature; apps and retry go up', async () => {
  const pairs = [];
  const keeps = [];
  const hands = {
    state: async () => ({ kinds: { 'cync-ble': ['off'] }, seal: 'SEAL', held: {}, apps: { roku: [{ id: '2285', name: 'Hulu' }] } }),
    do: async () => ({ code: 3, out: '', err: 'lights: Bluetooth is off on this iPhone.', retry: true }),
    keep: async (box) => (keeps.push(box), { ok: true }),
    pair: async (frame) => {
      pairs.push(frame);
      if (frame.step === 'ask') return { type: 'jester/phone-pair', step: 'start', mac: frame.mac, seal: 'SEAL', commit: 'C' };
      if (frame.step === 'mac') return { type: 'jester/phone-pair', step: 'reveal', mac: frame.mac, nonce: 'N' };
      if (frame.step === 'done') return { type: 'jester/phone-pair', step: 'paired-and-more' };
      return null;
    }
  };
  const page = appPage(hands);
  await ticks();
  assert.deepEqual(page.said('jester/phone-hands')[0].apps, { roku: [{ id: '2285', name: 'Hulu' }] });
  page.server({ type: 'jester/phone-pair', step: 'ask', mac: { id: 'mac-krish-0001', name: 'Mac' } });
  await ticks();
  assert.deepEqual(page.said('jester/phone-pair'), [{ type: 'jester/phone-pair', step: 'start', mac: { id: 'mac-krish-0001', name: 'Mac' }, seal: 'SEAL', commit: 'C' }]);
  page.server({ type: 'jester/phone-pair', step: 'mac', mac: { id: 'mac-krish-0001', name: 'Mac' }, sign: 'S', nonce: 'M' });
  page.server({ type: 'jester/phone-pair', step: 'done', mac: { id: 'mac-krish-0001' }, paired: true });
  await ticks();
  assert.deepEqual(page.said('jester/phone-pair').map((m) => m.step), ['start', 'reveal'], 'nothing but a step of pairing goes back');
  assert.deepEqual(pairs.map((frame) => frame.step), ['ask', 'mac', 'done']);
  page.server({ type: 'jester/phone-keep', block: 'lights', kind: 'cync-ble', version: '0123456789abcdef', box: 'BOX', mac: 'mac-krish-0001', sig: 'SIG' });
  await ticks();
  assert.deepEqual({ mac: keeps[0].mac, sig: keeps[0].sig, box: keeps[0].box }, { mac: 'mac-krish-0001', sig: 'SIG', box: 'BOX' });
  page.server({ type: 'jester/phone-do', id: 'do-1', block: 'lights', kind: 'cync-ble', args: ['off'], timeoutMs: 1000 });
  await ticks();
  const did = page.said('jester/phone-did')[0];
  assert.equal(did.retry, true);
  assert.equal(did.code, 3);
});

test('an app from before pairing (no hands.pair) is sent pairing and does nothing', async () => {
  const page = appPage({ state: async () => ({ kinds: {}, seal: '', held: {} }), do: async () => ({ code: 0 }), keep: async () => ({ ok: true }) });
  page.server({ type: 'jester/phone-pair', step: 'ask', mac: { id: 'mac-krish-0001' } });
  await ticks();
  assert.deepEqual(page.said('jester/phone-pair'), []);
});

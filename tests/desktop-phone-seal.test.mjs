// Config boxes: a script's shared files sealed on the Mac for one iPhone, carried by a server that can't read them
// (the user, 2026-12-18: secrets go Mac → phone directly, never readable by the server). The phone's side is CryptoKit;
// desktop/native/jester-phone/tools/seal-interop.swift is that side, and the last test runs it when asked:
//   JESTER_SWIFT_INTEROP=1 node --test tests/desktop-phone-seal.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { checkSeal, openBox, sealFor, versionOf } from '../desktop/src/main/phone-seal.js';

/** A private key at its full 32 bytes: node leaves off a leading zero, one key in 256. */
const whole32 = (key) => Buffer.concat([Buffer.alloc(32), key]).subarray(-32);

/** A phone's key, as the app makes it: the seal it tells the server, and the private bytes kept in its Keychain. */
function phoneKey() {
  const ecdh = crypto.createECDH('prime256v1');
  const seal = ecdh.generateKeys('base64', 'uncompressed');
  return { seal, privateKey: whole32(ecdh.getPrivateKey()) };
}

const FIELDS = { phoneId: 'phone-7f3a', block: 'roku', kind: 'roku-ecp' };
const PLAINTEXT = JSON.stringify({ v: 1, block: 'roku', kind: 'roku-ecp', files: { 'roku_config.json': '{"ip":"192.168.1.40"}\n' }, at: 1766000000000 });

test('a box opens for the phone it was sealed for, with the version of what’s in it', () => {
  const phone = phoneKey();
  const { version, box } = sealFor({ ...FIELDS, seal: phone.seal, plaintext: PLAINTEXT });
  assert.equal(version, versionOf(PLAINTEXT));
  assert.match(version, /^[0-9a-f]{16}$/);
  assert.equal(version, crypto.createHash('sha256').update(PLAINTEXT).digest('hex').slice(0, 16));
  assert.equal(openBox({ ...FIELDS, privateKey: phone.privateKey, version, box }), PLAINTEXT);
  // The private key may also come as base64 (as the Swift script prints it) or a KeyObject.
  assert.equal(openBox({ ...FIELDS, privateKey: phone.privateKey.toString('base64'), version, box }), PLAINTEXT);
  const { privateKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const pub = crypto.createPublicKey(privateKey).export({ format: 'jwk' });
  const seal = Buffer.concat([Buffer.from([4]), Buffer.from(pub.x, 'base64url'), Buffer.from(pub.y, 'base64url')]).toString('base64');
  const sealed = sealFor({ ...FIELDS, seal, plaintext: PLAINTEXT });
  assert.equal(openBox({ ...FIELDS, privateKey, version: sealed.version, box: sealed.box }), PLAINTEXT);
});

test('the box is laid out as the phone reads it: a fresh key, a nonce, the ciphertext and the tag', () => {
  const phone = phoneKey();
  const one = sealFor({ ...FIELDS, seal: phone.seal, plaintext: PLAINTEXT });
  const two = sealFor({ ...FIELDS, seal: phone.seal, plaintext: PLAINTEXT });
  const bytes = Buffer.from(one.box, 'base64');
  assert.equal(bytes.length, 65 + 12 + Buffer.byteLength(PLAINTEXT) + 16);
  assert.equal(bytes[0], 0x04);
  assert.ok(checkSeal(bytes.subarray(0, 65).toString('base64')));
  // Same contents, same version, but never the same box: each is sealed with a key of its own.
  assert.equal(one.version, two.version);
  assert.notEqual(one.box, two.box);
  assert.ok(!bytes.includes(Buffer.from('192.168.1.40')), 'the address isn’t readable in the box');
});

test('a box doesn’t open for another phone, block, kind or version', () => {
  const phone = phoneKey();
  const { version, box } = sealFor({ ...FIELDS, seal: phone.seal, plaintext: PLAINTEXT });
  const open = (changes) => openBox({ ...FIELDS, privateKey: phone.privateKey, version, box, ...changes });
  assert.throws(() => open({ phoneId: 'phone-other' }));
  assert.throws(() => open({ block: 'lights' }));
  assert.throws(() => open({ kind: 'cync-ble' }));
  assert.throws(() => open({ version: '0123456789abcdef' }));
  assert.throws(() => open({ privateKey: phoneKey().privateKey }), 'another phone’s key');
  assert.equal(open({}), PLAINTEXT);
});

test('a box changed by one byte anywhere doesn’t open', () => {
  const phone = phoneKey();
  const { version, box } = sealFor({ ...FIELDS, seal: phone.seal, plaintext: PLAINTEXT });
  const bytes = Buffer.from(box, 'base64');
  for (const at of [1, 64, 65, 76, 77, bytes.length - 17, bytes.length - 1]) {
    const changed = Buffer.from(bytes);
    changed[at] ^= 0x01;
    assert.throws(() => openBox({ ...FIELDS, privateKey: phone.privateKey, version, box: changed.toString('base64') }), `byte ${at}`);
  }
  assert.throws(() => openBox({ ...FIELDS, privateKey: phone.privateKey, version, box: bytes.subarray(0, 90).toString('base64') }));
  assert.throws(() => openBox({ ...FIELDS, privateKey: phone.privateKey, version, box: 'not a box!' }));
});

test('what’s in a box is checked as the phone checks it: v 1, the frame’s block and kind', () => {
  const phone = phoneKey();
  const sealed = (plaintext, fields = FIELDS) => ({ ...sealFor({ ...fields, seal: phone.seal, plaintext }), ...fields, privateKey: phone.privateKey });
  assert.throws(() => openBox(sealed('not json')), /JSON/);
  assert.throws(() => openBox(sealed(JSON.stringify({ v: 2, block: 'roku', kind: 'roku-ecp' }))), /kind this phone/);
  assert.throws(() => openBox(sealed(JSON.stringify({ v: 1, block: 'lights', kind: 'roku-ecp' }))), /another block/);
  assert.throws(() => openBox(sealed(JSON.stringify({ v: 1, block: 'roku', kind: 'cync-ble' }))), /another block/);
});

test('only a P-256 public key is a seal', () => {
  const { seal } = phoneKey();
  assert.equal(checkSeal(seal), true);
  const bytes = Buffer.from(seal, 'base64');
  const offCurve = Buffer.from(bytes);
  offCurve[64] ^= 0x01;
  const compressed = crypto.ECDH.convertKey(bytes, 'prime256v1', undefined, undefined, 'compressed');
  const wrongPrefix = Buffer.from(bytes);
  wrongPrefix[0] = 0x05;
  for (const bad of [offCurve.toString('base64'), compressed.toString('base64'), wrongPrefix.toString('base64'),
    Buffer.concat([Buffer.from([4]), Buffer.alloc(64)]).toString('base64'), bytes.subarray(0, 64).toString('base64'),
    seal.slice(0, -4) + '!!!!', '', null, undefined, 42, { seal }]) {
    assert.equal(checkSeal(bad), false, String(bad));
    assert.throws(() => sealFor({ ...FIELDS, seal: bad, plaintext: PLAINTEXT }), /seal/);
  }
  // A P-384 key is 97 bytes, not a P-256 one.
  const p384 = crypto.createECDH('secp384r1');
  assert.equal(checkSeal(p384.generateKeys('base64', 'uncompressed')), false);
});

test('a box needs its fields', () => {
  const { seal } = phoneKey();
  assert.throws(() => sealFor({ ...FIELDS, phoneId: '', seal, plaintext: PLAINTEXT }), /phone id/);
  assert.throws(() => sealFor({ ...FIELDS, block: undefined, seal, plaintext: PLAINTEXT }), /block/);
  assert.throws(() => sealFor({ ...FIELDS, kind: 3, seal, plaintext: PLAINTEXT }), /kind/);
  assert.throws(() => sealFor({ ...FIELDS, seal, plaintext: { v: 1 } }), /text/);
  assert.throws(() => openBox({ ...FIELDS, privateKey: Buffer.alloc(31), version: '0123456789abcdef', box: 'AAAA' }));
});

test('the phone’s CryptoKit side opens what Node seals', { skip: process.env.JESTER_SWIFT_INTEROP !== '1' && 'set JESTER_SWIFT_INTEROP=1 to run swift' }, () => {
  const script = fileURLToPath(new URL('../desktop/native/jester-phone/tools/seal-interop.swift', import.meta.url));
  const swift = (...args) => execFileSync('swift', [script, ...args], { encoding: 'utf8', timeout: 180_000, stdio: ['ignore', 'pipe', 'pipe'] });
  const phone = JSON.parse(swift('make'));
  assert.equal(checkSeal(phone.seal), true);
  const { version, box } = sealFor({ ...FIELDS, seal: phone.seal, plaintext: PLAINTEXT });
  assert.equal(swift('open', phone.privateKey, FIELDS.phoneId, FIELDS.block, FIELDS.kind, version, box), PLAINTEXT);
  // The same key in Node opens it too: CryptoKit's rawRepresentation is the private scalar Node's ECDH takes.
  assert.equal(openBox({ ...FIELDS, privateKey: phone.privateKey, version, box }), PLAINTEXT);
  assert.throws(() => swift('open', phone.privateKey, 'phone-other', FIELDS.block, FIELDS.kind, version, box), 'another phone id');
  assert.throws(() => swift('open', phone.privateKey, FIELDS.phoneId, FIELDS.block, FIELDS.kind, '0123456789abcdef', box), 'another version');
});

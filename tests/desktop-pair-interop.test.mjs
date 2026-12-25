// Pairing an iPhone with the Mac (phone hands, step 2): both sides must make the same commit and the same six digits,
// and the phone must take the Mac's box signatures, byte for byte. The Mac's side is desktop/src/main/phone-pair.js;
// the phone's is PairCrypto in desktop/native/jester-phone/Phone/Hands/Sealed.swift (Pairing.swift shows the code).
// tools/seal-interop.swift is the phone's side as a standalone script; the last test also compiles the app's own
// Sealed.swift and asks it directly. Both need swift, so they run only when asked:
//   JESTER_SWIFT_INTEROP=1 node --test tests/desktop-pair-interop.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { codeOf, commitOf, signBox, verifyBox } from '../desktop/src/main/phone-pair.js';
import { sealFor } from '../desktop/src/main/phone-seal.js';

const SKIP = process.env.JESTER_SWIFT_INTEROP !== '1' && 'set JESTER_SWIFT_INTEROP=1 to run swift';
const PHONE_DIR = fileURLToPath(new URL('../desktop/native/jester-phone/', import.meta.url));
const SCRIPT = path.join(PHONE_DIR, 'tools/seal-interop.swift');
const swift = (...args) => execFileSync('swift', [SCRIPT, ...args], { encoding: 'utf8', timeout: 180_000, stdio: ['ignore', 'pipe', 'pipe'] }).trim();

/** A P-256 public key as both sides send it: 65 bytes X9.63 uncompressed, base64. */
const x963 = (publicKey) => {
  const jwk = publicKey.export({ format: 'jwk' });
  return Buffer.concat([Buffer.from([4]), Buffer.from(jwk.x, 'base64url'), Buffer.from(jwk.y, 'base64url')]).toString('base64');
};
/** A key pair made by node:crypto, as the Mac makes its signing key: the private KeyObject and the public half. */
const keyPair = () => {
  const { privateKey, publicKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' });
  return { privateKey, key: x963(publicKey) };
};
const nonce = () => crypto.randomBytes(32).toString('base64');

/** The spec's formulas written out here, so a mistake shared by both sides' code still shows. */
const sha256 = (...parts) => crypto.createHash('sha256').update(Buffer.concat(parts)).digest();
const b = (text) => Buffer.from(text, 'base64');
const specCommit = (seal, np) => sha256(Buffer.from('jester pair commit v1'), b(seal), b(np)).toString('base64');
const specCode = (seal, sign, np, nm) => sha256(Buffer.from('jester pair code v1'), b(seal), b(sign), b(np), b(nm)).readUInt32BE(0) % 1_000_000;
const shown = (code) => `${String(code).padStart(6, '0').slice(0, 3)} ${String(code).padStart(6, '0').slice(3)}`;

const FIELDS = { phoneId: 'phone-7f3a9c21', block: 'lights', kind: 'cync-ble', version: '0123456789abcdef', box: 'QUJDRA==' };
const fieldArgs = (fields = FIELDS) => [fields.phoneId, fields.block, fields.kind, fields.version, fields.box];

test('the phone’s commit and code are the Mac’s, for many keys and nonces', { skip: SKIP }, () => {
  for (let round = 0; round < 4; round += 1) {
    const phone = keyPair();
    const mac = keyPair();
    const np = nonce();
    const nm = nonce();
    const got = JSON.parse(swift('pair', phone.key, mac.key, np, nm));
    assert.equal(got.commit, specCommit(phone.key, np));
    assert.equal(got.commit, commitOf(phone.key, np));
    assert.equal(got.code, specCode(phone.key, mac.key, np, nm));
    assert.equal(got.code, codeOf({ phoneSeal: phone.key, macSign: mac.key, phoneNonce: np, macNonce: nm }));
    assert.equal(got.shown, shown(got.code));
    assert.match(got.shown, /^\d{3} \d{3}$/);
  }
});

test('a code under 100 000 is shown zero-padded on the phone', { skip: SKIP }, () => {
  // Searched for here: about one pair in ten gives a code that starts with 0.
  const phone = keyPair();
  const mac = keyPair();
  const np = nonce();
  let nm = nonce();
  while (specCode(phone.key, mac.key, np, nm) >= 100_000) nm = nonce();
  const got = JSON.parse(swift('pair', phone.key, mac.key, np, nm));
  assert.equal(got.shown, shown(specCode(phone.key, mac.key, np, nm)));
  assert.ok(got.shown.startsWith('0'));
});

test('the phone takes a box the Mac signed, and nothing changed or signed by another key', { skip: SKIP }, () => {
  const mac = keyPair();
  const sig = signBox(mac.privateKey, FIELDS);
  assert.equal(swift('verify', mac.key, sig, ...fieldArgs()), 'signed');
  const refused = (key, signature, fields) => assert.throws(() => swift('verify', key, signature, ...fieldArgs(fields)), (error) => error.status === 1);
  refused(keyPair().key, sig, FIELDS);
  for (const change of [{ phoneId: 'phone-other12' }, { block: 'roku' }, { kind: 'roku-ecp' }, { version: 'fedcba9876543210' }, { box: 'QUJDRQ==' }]) {
    refused(mac.key, sig, { ...FIELDS, ...change });
  }
  const flipped = b(sig);
  flipped[10] ^= 0x01;
  refused(mac.key, flipped.toString('base64'), FIELDS);
  // A DER signature (Node's default encoding) isn't what's sent: raw r‖s only.
  const der = crypto.sign('sha256', Buffer.from(`jester phone keep v1|${fieldArgs().join('|')}`), mac.privateKey).toString('base64');
  refused(mac.key, der, FIELDS);
});

test('the Mac’s check takes what CryptoKit signs', { skip: SKIP }, () => {
  const made = JSON.parse(swift('make-sign'));
  const sig = swift('sign', made.privateKey, ...fieldArgs());
  assert.equal(b(sig).length, 64);
  assert.equal(verifyBox(made.sign, FIELDS, sig), true);
  assert.equal(verifyBox(made.sign, { ...FIELDS, box: 'QUJDRQ==' }, sig), false);
});

test('the app’s own PairCrypto (Phone/Hands/Sealed.swift) gives the same commit, code and signature check', { skip: SKIP }, () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jester-pair-'));
  try {
    const main = path.join(dir, 'main.swift');
    fs.writeFileSync(
      main,
      `import Foundation
@main enum Ask {
  static func main() {
    let a = CommandLine.arguments
    let d = { (i: Int) in Data(base64Encoded: a[i])! }
    let code = PairCrypto.code(phoneKey: d(1), macKey: d(2), phoneNonce: d(3), macNonce: d(4))
    let message = PairCrypto.keepMessage(phone: a[7], block: a[8], kind: a[9], version: a[10], box: a[11])
    let signed = PairCrypto.macKey(a[2]).map { PairCrypto.signed(a[6], by: $0, over: message) } ?? false
    let other = PairCrypto.macKey(a[5]).map { PairCrypto.signed(a[6], by: $0, over: message) } ?? false
    print([PairCrypto.commit(phoneKey: d(1), nonce: d(3)).base64EncodedString(), String(code), PairCrypto.shown(code), String(signed), String(other)].joined(separator: "\\n"))
  }
}
`
    );
    const binary = path.join(dir, 'ask');
    execFileSync('swiftc', ['-parse-as-library', path.join(PHONE_DIR, 'Phone/Hands/Sealed.swift'), main, '-o', binary], { timeout: 300_000, stdio: ['ignore', 'pipe', 'pipe'] });
    const phone = keyPair();
    const mac = keyPair();
    const np = nonce();
    const nm = nonce();
    const sig = signBox(mac.privateKey, FIELDS);
    const [commit, code, text, signed, other] = execFileSync(binary, [phone.key, mac.key, np, nm, keyPair().key, sig, ...fieldArgs()], { encoding: 'utf8' }).trim().split('\n');
    assert.equal(commit, commitOf(phone.key, np));
    const want = codeOf({ phoneSeal: phone.key, macSign: mac.key, phoneNonce: np, macNonce: nm });
    assert.equal(Number(code), want);
    assert.equal(text, shown(want));
    assert.equal(signed, 'true');
    assert.equal(other, 'false', 'another Mac’s key');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('the phone reads when a box’s files last changed, and won’t take an older box in place of the one it holds', { skip: SKIP }, () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jester-pair-at-'));
  try {
    const main = path.join(dir, 'main.swift');
    fs.writeFileSync(
      main,
      `import CryptoKit
import Foundation

/** A private key at its full 32 bytes: node leaves off a leading zero, one key in 256. */
const whole32 = (key) => Buffer.concat([Buffer.alloc(32), key]).subarray(-32);
@main enum Ask {
  static func main() throws {
    let a = CommandLine.arguments
    let key = try P256.KeyAgreement.PrivateKey(rawRepresentation: Data(base64Encoded: a[1])!)
    var out: [String] = []
    for i in stride(from: 2, to: a.count, by: 2) {
      let opened = try SealedBox.open(a[i + 1], key: key, phone: "phone-7f3a9c21", block: "lights", kind: "cync-ble", version: a[i])
      out.append(String(Int(opened.at)))
    }
    out.append(String(SealedBox.older(1000, than: 2000)))
    out.append(String(SealedBox.older(2000, than: 2000)))
    out.append(String(SealedBox.older(3000, than: 2000)))
    print(out.joined(separator: "\\n"))
  }
}
`
    );
    const binary = path.join(dir, 'ask');
    execFileSync('swiftc', ['-parse-as-library', path.join(PHONE_DIR, 'Phone/Hands/Sealed.swift'), main, '-o', binary], { timeout: 300_000, stdio: ['ignore', 'pipe', 'pipe'] });
    const ecdh = crypto.createECDH('prime256v1');
    const seal = ecdh.generateKeys('base64', 'uncompressed');
    const box = (at) => {
      const plaintext = JSON.stringify({ v: 1, block: 'lights', kind: 'cync-ble', files: { 'config.json': `{"at":${at}}` }, ...(at === null ? {} : { at }) });
      const made = sealFor({ phoneId: 'phone-7f3a9c21', seal, block: 'lights', kind: 'cync-ble', plaintext });
      return [made.version, made.box];
    };
    const got = execFileSync(binary, [whole32(ecdh.getPrivateKey()).toString('base64'), ...box(1765000000123), ...box(null)], { encoding: 'utf8' }).trim().split('\n');
    assert.deepEqual(got, ['1765000000123', '0', 'true', 'false', 'false'], 'the Mac’s `at` read whole; none is 0; only an earlier one is older');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

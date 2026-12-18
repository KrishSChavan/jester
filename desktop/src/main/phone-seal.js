/**
 * Config boxes: a script's shared files (the Roku's address, later the Cync key), sealed on the Mac for one iPhone, so
 * the server can carry and keep them without being able to read them (the user, 2026-12-18: secrets go Mac → phone
 * directly, never readable by the server).
 *
 * The phone makes a P-256 key once and keeps the private half in its Keychain; its public half (its "seal", X9.63
 * uncompressed, 65 bytes, base64) reaches the Mac through the server. The Mac seals with a fresh key of its own each
 * time (ECIES): ECDH gives a shared X coordinate, HKDF-SHA256 turns it into an AES-256-GCM key bound to that phone,
 * and the box's AAD binds the phone, block, kind and version, so a box can't be replayed to another phone, block or
 * version without failing to open.
 *
 *   key = HKDF-SHA256(ikm = ECDH x, salt = ePub (65), info = "jester phone keep v1|" + phoneId, 32 bytes)
 *   AAD = `${phoneId}|${block}|${kind}|${version}`
 *   box = base64( ePub(65) || nonce(12) || ciphertext || tag(16) )
 *
 * The phone's side (CryptoKit, JesterPhone) must match this byte for byte; tools/seal-interop.swift is that side as a
 * standalone script, run against this file to prove it (tests/desktop-phone-seal.test.mjs says how).
 */

import crypto from 'node:crypto';

const CURVE = 'prime256v1';
const INFO = 'jester phone keep v1|';
const POINT = 65;
const NONCE = 12;
const TAG = 16;
const VERSION = /^[0-9a-f]{16}$/;
const BASE64 = /^[A-Za-z0-9+/]*={0,2}$/;

/** The first 16 hex chars of SHA-256 over the plaintext (UTF-8): how the Mac, server and phone tell boxes apart. */
export function versionOf(plaintext) {
  return crypto.createHash('sha256').update(String(plaintext), 'utf8').digest('hex').slice(0, 16);
}

/** The bytes of a base64 string, or null for anything that isn't strictly base64 (Buffer.from just skips junk). */
function bytesOf(text) {
  if (typeof text !== 'string' || !text || text.length % 4 || !BASE64.test(text)) return null;
  return Buffer.from(text, 'base64');
}

/** A phone's seal as bytes, if it's a real P-256 public key: 65 bytes, 0x04 first, a point on the curve. */
function pointOf(seal) {
  const bytes = bytesOf(seal);
  if (!bytes || bytes.length !== POINT || bytes[0] !== 0x04) return null;
  try {
    // Decoding the point checks it's on the curve; a point that isn't would leak the Mac's key bits to whoever sent it.
    crypto.ECDH.convertKey(bytes, CURVE, undefined, undefined, 'uncompressed');
    return bytes;
  } catch {
    return null;
  }
}

/** Whether `seal` (base64) is a phone key a box can be sealed for. */
export function checkSeal(seal) {
  return pointOf(seal) !== null;
}

function field(name, value) {
  if (typeof value !== 'string' || !value) throw new Error(`A box needs a ${name}`);
  return value;
}

function keyFor(shared, ePub, phoneId) {
  return Buffer.from(crypto.hkdfSync('sha256', shared, ePub, Buffer.from(INFO + phoneId, 'utf8'), 32));
}

function aadOf(phoneId, block, kind, version) {
  return Buffer.from(`${phoneId}|${block}|${kind}|${version}`, 'utf8');
}

/**
 * Seals `plaintext` (the JSON the spec names, as a string) for the phone `phoneId` whose public key is `seal`.
 * → `{ version, box }`; throws on a seal that isn't a P-256 point or a missing field.
 */
export function sealFor({ phoneId, seal, block, kind, plaintext } = {}) {
  field('phone id', phoneId);
  field('block', block);
  field('kind', kind);
  if (typeof plaintext !== 'string') throw new Error('A box seals text');
  const phonePub = pointOf(seal);
  if (!phonePub) throw new Error('That phone’s seal isn’t a P-256 key');
  const version = versionOf(plaintext);
  const mine = crypto.createECDH(CURVE);
  const ePub = mine.generateKeys(null, 'uncompressed');
  const key = keyFor(mine.computeSecret(phonePub), ePub, phoneId);
  const nonce = crypto.randomBytes(NONCE);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, nonce, { authTagLength: TAG });
  cipher.setAAD(aadOf(phoneId, block, kind, version));
  const sealed = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  return { version, box: Buffer.concat([ePub, nonce, sealed, cipher.getAuthTag()]).toString('base64') };
}

/**
 * The phone's private key as the 32 raw scalar bytes, which is what CryptoKit's
 * `P256.KeyAgreement.PrivateKey.rawRepresentation` holds and what Node's ECDH `setPrivateKey` takes. Takes those bytes
 * (Buffer/Uint8Array), the same as base64, or a node KeyObject for a P-256 private key.
 */
function scalarOf(privateKey) {
  if (privateKey instanceof crypto.KeyObject) {
    const jwk = privateKey.export({ format: 'jwk' });
    if (privateKey.type !== 'private' || jwk.crv !== 'P-256') throw new Error('Not a P-256 private key');
    return Buffer.from(jwk.d, 'base64url');
  }
  const bytes = typeof privateKey === 'string' ? bytesOf(privateKey) : privateKey && Buffer.from(privateKey);
  if (!bytes || bytes.length !== 32) throw new Error('Not a P-256 private key');
  return bytes;
}

/**
 * Opens a box as the phone does, for tests and the interop check: decrypts, then checks the plaintext is JSON with
 * `v === 1`, the frame's `block` and `kind`, and the `version` it was sent with. → the plaintext; throws otherwise.
 * `privateKey`: the 32 raw private bytes (Buffer, Uint8Array or base64) or a P-256 private KeyObject.
 */
export function openBox({ phoneId, privateKey, block, kind, version, box } = {}) {
  field('phone id', phoneId);
  field('block', block);
  field('kind', kind);
  if (!VERSION.test(String(version))) throw new Error('A box’s version is 16 hex characters');
  const bytes = bytesOf(box);
  if (!bytes || bytes.length < POINT + NONCE + TAG) throw new Error('That isn’t a box');
  const ePub = bytes.subarray(0, POINT);
  const nonce = bytes.subarray(POINT, POINT + NONCE);
  const sealed = bytes.subarray(POINT + NONCE, bytes.length - TAG);
  const tag = bytes.subarray(bytes.length - TAG);
  if (!pointOf(ePub.toString('base64'))) throw new Error('That box’s key isn’t a P-256 point');
  const mine = crypto.createECDH(CURVE);
  mine.setPrivateKey(scalarOf(privateKey));
  const key = keyFor(mine.computeSecret(ePub), ePub, phoneId);
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, nonce, { authTagLength: TAG });
  decipher.setAAD(aadOf(phoneId, block, kind, version));
  decipher.setAuthTag(tag);
  const plaintext = Buffer.concat([decipher.update(sealed), decipher.final()]).toString('utf8');
  let said;
  try {
    said = JSON.parse(plaintext);
  } catch {
    throw new Error('That box doesn’t hold JSON');
  }
  if (said?.v !== 1) throw new Error('That box is a kind this phone doesn’t know');
  if (said.block !== block || said.kind !== kind) throw new Error('That box is for another block');
  if (versionOf(plaintext) !== version) throw new Error('That box isn’t the version it says');
  return plaintext;
}

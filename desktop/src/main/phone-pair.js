/**
 * Pairing an iPhone with this Mac, so his server can't put its own key in the phone's place (phone hands, step 2,
 * 2026-12-18). Without it the Mac sealed a script's shared files (the Roku's address, the Cync mesh key that works the
 * lights) for whatever phone key the server handed it, and a server that was taken over could hand it its own.
 *
 * So once, the user compares a six-digit code on both screens, each shown by the device's own native UI (never the
 * website, which the server writes): an Electron dialog here, a sheet in the iPhone app. Only then does this Mac pin
 * that phone's key, and it seals only for a phone whose key is pinned. The phone, likewise, pins this Mac's signing
 * key, and opens only boxes this Mac signed.
 *
 *   phone  Np: 32 random bytes; commit = SHA256("jester pair commit v1" ‖ PKp ‖ Np)        sent first, Np kept back
 *   Mac    Nm: 32 random bytes, sent only once it holds the commit, with PKm (its signing key)
 *   phone  reveals Np; the Mac checks it against the commit
 *   both   code = uint32be(SHA256("jester pair code v1" ‖ PKp ‖ PKm ‖ Np ‖ Nm)[0..4]) mod 1 000 000, shown "123 456"
 *
 * A server in the middle has to fix one side's key and nonce before it learns the other's nonce, so a swapped key
 * shows the same code by chance once in a million, each try. Keys are P-256, 65 bytes X9.63 uncompressed (as the
 * phone's seal).
 *
 * Tries are what this Mac counts: at most MOST_STARTS starts in START_WINDOW_MS, from every phone together. A server
 * playing the phone here learns this Mac's nonce from each start, so it can work out the code this Mac would show
 * before it decides to reveal; with starts uncounted it could start again and again, unseen (a start shows nothing),
 * until one gave the code already on the phone's screen, and reveal only that one. Counted, that's a few chances in a
 * million while the phone's code is up. The same count bounds the dialogs a server could put up by naming a new phone
 * each time (a "Doesn't match" keeps out only the phone it was for).
 *
 * Every box is then signed with this Mac's key, over
 *   `jester phone keep v1|${phoneId}|${block}|${kind}|${version}|${box}`
 * ECDSA P-256 SHA-256, the signature raw r‖s (64 bytes) in base64: Node's `dsaEncoding: 'ieee-p1363'`, CryptoKit's
 * `P256.Signing.ECDSASignature(rawRepresentation:)`. The phone's side is Phone/Hands/Pairing.swift; the numbers in
 * tests/desktop-phone-pair.test.mjs (PAIR_VECTORS) are what both must give.
 *
 * Kept on this Mac only, in its own files (mode 0600, as the phones' boxes are on the server): the signing key, made
 * once, and the phones pinned. The Mac answers a reveal at once ({shown: true}) and says how the dialog went later, as
 * a frame of its own (`phone-paired`), so the server's request isn't held open while the user looks at two screens.
 */

import crypto from 'node:crypto';
import nodeFs from 'node:fs';
import path from 'node:path';
import { checkSeal } from './phone-seal.js';

export const COMMIT_LABEL = 'jester pair commit v1';
export const CODE_LABEL = 'jester pair code v1';
const KEEP_LABEL = 'jester phone keep v1';
const POINT = 65;
const NONCE = 32;
const SIG = 64;
const BASE64 = /^[A-Za-z0-9+/]*={0,2}$/;
const PHONE_ID = /^[A-Za-z0-9_-]{8,64}$/;
/** A pairing begun and not revealed in this long is let go; a "Doesn't match" keeps that phone out this long. */
const PENDING_MS = 10 * 60_000;
const REFUSE_MS = 10 * 60_000;
/** Pairings this Mac starts, from all phones together, at most this many in this long (see the top of this file). */
const MOST_STARTS = 3;
const START_WINDOW_MS = 10 * 60_000;
/** At most this many phones pinned: the oldest goes first. */
const MOST_PINS = 8;

/** Strict base64 to bytes, or null (Buffer.from just skips what isn't base64). */
function bytesOf(value) {
  if (Buffer.isBuffer(value) || value instanceof Uint8Array) return Buffer.from(value);
  if (typeof value !== 'string' || !value || value.length % 4 || !BASE64.test(value)) return null;
  return Buffer.from(value, 'base64');
}

function pointOf(value, what) {
  const bytes = bytesOf(value);
  if (!bytes || bytes.length !== POINT || !checkSeal(bytes.toString('base64'))) throw new Error(`${what} isn’t a P-256 key`);
  return bytes;
}

function nonceOf(value, what) {
  const bytes = bytesOf(value);
  if (!bytes || bytes.length !== NONCE) throw new Error(`${what} isn’t 32 bytes`);
  return bytes;
}

const sha256 = (...parts) => crypto.createHash('sha256').update(Buffer.concat(parts)).digest();

/**
 * What the phone commits to before it sees the Mac's key and nonce: SHA256("jester pair commit v1" ‖ PKp ‖ Np), base64.
 * @param {string|Buffer} seal  the phone's key (base64 or the 65 bytes)
 * @param {string|Buffer} nonce  Np (base64 or the 32 bytes)
 */
export function commitOf(seal, nonce) {
  return sha256(Buffer.from(COMMIT_LABEL, 'utf8'), pointOf(seal, 'The phone’s key'), nonceOf(nonce, 'The phone’s nonce')).toString('base64');
}

/**
 * The six digits both screens show: the first four bytes of SHA256("jester pair code v1" ‖ PKp ‖ PKm ‖ Np ‖ Nm), as a
 * big-endian uint32, mod 1 000 000. Each argument base64 or bytes. → a number, 0…999999.
 */
export function codeOf({ phoneSeal, macSign, phoneNonce, macNonce }) {
  const hash = sha256(Buffer.from(CODE_LABEL, 'utf8'), pointOf(phoneSeal, 'The phone’s key'), pointOf(macSign, 'The Mac’s key'), nonceOf(phoneNonce, 'The phone’s nonce'), nonceOf(macNonce, 'The Mac’s nonce'));
  return hash.readUInt32BE(0) % 1_000_000;
}

/** A code as it's shown: "123 456", zero-padded ("004 213"). */
export function codeText(code) {
  const digits = String(Math.trunc(Number(code)) % 1_000_000).padStart(6, '0');
  return `${digits.slice(0, 3)} ${digits.slice(3)}`;
}

/** What a box's signature covers: every field the phone keeps it by, and the box itself. */
export function keepText({ phoneId, block, kind, version, box }) {
  return `${KEEP_LABEL}|${phoneId}|${block}|${kind}|${version}|${box}`;
}

/** A P-256 public key object from its 65 bytes (base64 or bytes). */
function publicKeyOf(sign) {
  const bytes = pointOf(sign, 'The Mac’s key');
  return crypto.createPublicKey({ key: { kty: 'EC', crv: 'P-256', x: bytes.subarray(1, 33).toString('base64url'), y: bytes.subarray(33).toString('base64url') }, format: 'jwk' });
}

/** A signing key's public half as the phone pins it: 65 bytes X9.63 uncompressed, base64. */
export function signOf(privateKey) {
  const jwk = crypto.createPublicKey(privateKey).export({ format: 'jwk' });
  return Buffer.concat([Buffer.from([4]), Buffer.from(jwk.x, 'base64url'), Buffer.from(jwk.y, 'base64url')]).toString('base64');
}

/** A box signed with this Mac's key: raw r‖s, base64. */
export function signBox(privateKey, fields) {
  return crypto.sign('sha256', Buffer.from(keepText(fields), 'utf8'), { key: privateKey, dsaEncoding: 'ieee-p1363' }).toString('base64');
}

/** Whether `sig` is the Mac with key `sign`'s over these fields, as the phone checks it. Never throws. */
export function verifyBox(sign, fields, sig) {
  try {
    const bytes = bytesOf(sig);
    if (!bytes || bytes.length !== SIG) return false;
    return crypto.verify('sha256', Buffer.from(keepText(fields), 'utf8'), { key: publicKeyOf(sign), dsaEncoding: 'ieee-p1363' }, bytes);
  } catch {
    return false;
  }
}

/** A new P-256 signing key. */
export function makeSigningKey() {
  return crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' }).privateKey;
}

/** Writes `text` to `file` whole, readable by this user only. */
function writeOwn(fs, file, text) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const next = `${file}.next`;
  fs.writeFileSync(next, text, { mode: 0o600 });
  fs.renameSync(next, file);
}

/**
 * This Mac's signing key, made the first time and kept in `file` (PKCS#8 PEM, mode 0600). One that's there but can't
 * be read as a P-256 key is never written over (the phones pinned its public half): it throws, and nothing's sealed.
 */
export function loadSigningKey({ file, fs = nodeFs, log = () => undefined }) {
  let pem;
  try {
    pem = fs.readFileSync(file, 'utf8');
  } catch (err) {
    if (err.code !== 'ENOENT') throw err;
    const key = makeSigningKey();
    writeOwn(fs, file, key.export({ type: 'pkcs8', format: 'pem' }));
    log('phone pair: this Mac’s signing key was made');
    return key;
  }
  const key = crypto.createPrivateKey(pem);
  if (key.asymmetricKeyType !== 'ec' || key.asymmetricKeyDetails?.namedCurve !== 'prime256v1') throw new Error('This Mac’s signing key isn’t a P-256 key');
  return key;
}

const plain = (value, most) => String(value ?? '').replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2060-\u2069\ufeff]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, most);

/**
 * This Mac's side of pairing (main.js, hands op 'pair'), its pins, and its signature on each box (phone-hands.js
 * sealBoxes).
 * @param {object} deps
 * @param {string} deps.keyFile   this Mac's signing key (made the first time)
 * @param {string} deps.pinsFile  the phones pinned here: { v: 1, phones: { [id]: { seal, name, at } } }
 * @param {(ask:{phone:string, code:string}) => Promise<boolean>} deps.confirm  the native dialog: true for Matches
 * @param {(frame:{t:'phone-paired', phone:string, paired:boolean}) => void} [deps.notify]  how the dialog went, to the server
 * @param {() => string} [deps.name]  this Mac's name, for the phone's sheet
 */
export function createPairing({ keyFile, pinsFile, fs = nodeFs, confirm, notify = () => undefined, name = () => 'your Mac', log = () => undefined, now = Date.now, random = crypto.randomBytes } = {}) {
  let key = null;
  /** The one pairing under way: { phoneId, name, seal, commit, nonce, at }. */
  let pending = null;
  /** A dialog's up: no other pairing starts meanwhile. */
  let asking = false;
  /** Phones a "Doesn't match" keeps out a while: id → until. */
  const refused = new Map();
  /** When each start lately was taken (MOST_STARTS in START_WINDOW_MS), whichever phone it named. */
  let starts = [];
  let pinned = null;

  function signer() {
    key ||= loadSigningKey({ file: keyFile, fs, log });
    return key;
  }

  function readPins() {
    if (pinned) return pinned;
    pinned = {};
    try {
      const read = JSON.parse(fs.readFileSync(pinsFile, 'utf8'));
      for (const [id, pin] of Object.entries(read?.phones || {})) {
        if (PHONE_ID.test(id) && checkSeal(pin?.seal)) pinned[id] = { seal: pin.seal, name: plain(pin.name, 60), at: Number(pin.at) || 0 };
      }
    } catch (err) {
      if (err.code !== 'ENOENT') log('phone pair: the paired phones couldn’t be read:', err.message);
    }
    return pinned;
  }

  function savePins() {
    try {
      writeOwn(fs, pinsFile, JSON.stringify({ v: 1, phones: pinned }));
    } catch (err) {
      log('phone pair: the paired phones couldn’t be kept:', err.message);
    }
  }

  function pin(id, seal, phoneName) {
    readPins();
    pinned[id] = { seal, name: phoneName, at: now() };
    const ids = Object.keys(pinned);
    if (ids.length > MOST_PINS) for (const old of ids.sort((a, b) => pinned[a].at - pinned[b].at).slice(0, ids.length - MOST_PINS)) delete pinned[old];
    savePins();
  }

  /** A pairing begun by the phone: its key and commit kept, this Mac's key and a fresh nonce back. */
  function start(frame) {
    const phoneId = String(frame?.phone?.id ?? '');
    const phoneName = plain(frame?.phone?.name, 60) || 'your iPhone';
    if (!PHONE_ID.test(phoneId)) return { refused: true, why: 'That isn’t a phone this Mac knows how to pair with.' };
    if (!checkSeal(frame?.seal)) return { refused: true, why: 'That phone’s key isn’t a P-256 key.' };
    const commit = bytesOf(frame?.commit);
    if (!commit || commit.length !== 32) return { refused: true, why: 'That pairing has no commitment.' };
    if (asking) return { refused: true, why: 'Your Mac is already asking about a pairing.' };
    if ((refused.get(phoneId) || 0) > now()) return { refused: true, why: 'Your Mac said the codes didn’t match a moment ago. Try again in a few minutes.' };
    starts = starts.filter((at) => now() - at < START_WINDOW_MS);
    if (starts.length >= MOST_STARTS) {
      log(`phone pair: ${phoneName}’s pairing was refused: ${MOST_STARTS} were begun in the last ten minutes`);
      return { refused: true, why: 'Your Mac was asked to pair several times just now. Try again in a few minutes.' };
    }
    let sign;
    try {
      sign = signOf(signer());
    } catch (err) {
      log('phone pair: this Mac’s signing key can’t be used:', err.message);
      return { refused: true, why: 'Your Mac’s signing key can’t be used.' };
    }
    const nonce = Buffer.from(random(NONCE));
    // Counted whether it's revealed or not: one never revealed is a try all the same.
    starts.push(now());
    if (pending) log(`phone pair: ${pending.name}’s pairing was let go unrevealed for a newer one`);
    // A newer start takes the place of one that wasn't revealed (the phone asked again, or another phone did).
    pending = { phoneId, name: phoneName, seal: frame.seal, commit, nonce, at: now() };
    log(`phone pair: ${phoneName} asked to pair`);
    return { sign, nonce: nonce.toString('base64'), name: plain(name(), 60) || 'your Mac' };
  }

  /** The phone's nonce, revealed: checked against its commit, and the code shown here for the user to compare. */
  function reveal(frame) {
    const phoneId = String(frame?.phone?.id ?? '');
    const was = pending;
    if (!was || was.phoneId !== phoneId || now() - was.at > PENDING_MS) return { refused: true, why: 'There’s no pairing with that phone under way.' };
    pending = null;
    let code;
    try {
      const nonce = nonceOf(frame?.nonce, 'The phone’s nonce');
      const commit = Buffer.from(commitOf(was.seal, nonce), 'base64');
      if (!crypto.timingSafeEqual(commit, was.commit)) throw new Error('it doesn’t match what the phone committed to');
      code = codeText(codeOf({ phoneSeal: was.seal, macSign: signOf(signer()), phoneNonce: nonce, macNonce: was.nonce }));
    } catch (err) {
      log(`phone pair: ${was.name}’s pairing was refused: ${err.message}`);
      return { refused: true, why: 'That pairing didn’t check out.' };
    }
    if (asking) return { refused: true, why: 'Your Mac is already asking about a pairing.' };
    asking = true;
    void Promise.resolve()
      .then(() => confirm({ phone: was.name, code }))
      .catch((err) => (log('phone pair: the dialog couldn’t be shown:', err.message), false))
      .then((yes) => {
        if (yes === true) {
          pin(phoneId, was.seal, was.name);
          log(`phone pair: ${was.name} is paired with this Mac`);
        } else {
          refused.set(phoneId, now() + REFUSE_MS);
          log(`phone pair: ${was.name} wasn’t paired (the codes didn’t match)`);
        }
        notify({ t: 'phone-paired', phone: phoneId, paired: yes === true });
      })
      .finally(() => (asking = false));
    return { shown: true };
  }

  return {
    /** Hands op 'pair' (main.js): { step: 'start' | 'reveal', … } → what the server relays to the phone. */
    handle(frame) {
      if (frame?.step === 'start') return start(frame);
      if (frame?.step === 'reveal') return reveal(frame);
      return { refused: true, why: 'Not a step of pairing.' };
    },
    /** The phones pinned here: { [id]: { seal, name, at } }. */
    pins: () => structuredClone(readPins()),
    /** This Mac's signing key's public half (base64, 65 bytes), as the phone pins it. */
    get sign() {
      return signOf(signer());
    },
    /** A box signed with this Mac's key (sealBoxes `sign`). */
    signBox: (fields) => signBox(signer(), fields),
    /**
     * Forget paired phones (all, or the one named): nothing's sealed for them until they pair again.
     * @returns {number} how many were forgotten
     */
    forget(phoneId = '') {
      readPins();
      const gone = phoneId ? (Object.hasOwn(pinned, phoneId) ? [phoneId] : []) : Object.keys(pinned);
      for (const id of gone) delete pinned[id];
      if (gone.length) savePins();
      log(`phone pair: forgot ${gone.length} paired phone${gone.length === 1 ? '' : 's'}`);
      return gone.length;
    },
    /** Whether a dialog is up (for a test). */
    get asking() {
      return asking;
    }
  };
}

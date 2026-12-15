/**
 * Notifications to his iPhone app (native/jester-phone), through Apple's own push service (APNs). The user,
 * 2026-12-07: the app was to "get notifications like the website did". His website on a Home Screen takes Web Push
 * (push.js); an app's WebKit takes none, so the app asks iOS for an address of its own (a device token) and hands it
 * to his server, and this sends to it.
 *
 * Apple only takes a push from someone who proves they're the app's developer: a token signed with a key made in the
 * developer account (Certificates, IDs & Profiles › Keys, "Apple Push Notifications service"), a .p8 file Apple gives
 * once. It's kept on the server at <userData>/apns/AuthKey_<KEYID>.p8 (scripts/apns-key.mjs puts it there), the key's
 * id read from the file's name, and never in the repo. No key, and the app's notifications are simply off: said once
 * in the log, and Settings says why.
 *
 * Over HTTP/2, which is all Apple's push service speaks (node:http2: fetch doesn't), one connection kept per host while
 * it's in use. A token says which host is its: a build signed for development (Xcode's, `npm run phone`) gets its
 * tokens from Apple's sandbox, an App Store or TestFlight build from production, and each is only good at its own.
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import http2 from 'node:http2';
import path from 'node:path';

/** His paid team (WEREWARDS LLC), whose key signs: JESTER_APNS_TEAM says another. */
export const TEAM = 'UXXL68D688';
/** The app's bundle id, which every push names (native/jester-phone, PRODUCT_BUNDLE_IDENTIFIER). */
export const TOPIC = 'com.krishchavan.jester.iphone';
export const HOSTS = { production: 'api.push.apple.com', development: 'api.sandbox.push.apple.com' };
/** Apple wants the signed token kept for 20 to 60 minutes, not made for every push: a new one each 50. */
export const TOKEN_MS = 50 * 60 * 1000;
const SEND_MS = 10_000;
/** A connection with nothing sent on it this long is closed; the next push opens one again. */
const IDLE_MS = 10 * 60 * 1000;
/** What couldn't be delivered (a phone that's off) is kept by Apple this long, as Web Push's is (push.js). */
const KEEP_S = 24 * 60 * 60;
/** Apple's limit on a notification's body is 4 KB. */
const MOST_BYTES = 4096;
/** Apple's answers that mean the token's no good any more: the app removed, or notifications turned off for it. */
const GONE = new Set(['BadDeviceToken', 'Unregistered', 'DeviceTokenNotForTopic']);

const b64 = (bytes) => Buffer.from(bytes).toString('base64url');

/** The key's id from its file's name, as Apple names it (AuthKey_ABC123DEFG.p8), or '' if it isn't one. */
export function keyIdOf(file) {
  return /^AuthKey_([A-Z0-9]{10})\.p8$/.exec(path.basename(String(file || '')))?.[1] || '';
}

/** A .p8 as Apple gives it, read as a signing key: a P-256 private key, or null with why. */
export function keyIn(pem) {
  try {
    const key = crypto.createPrivateKey({ key: String(pem || ''), format: 'pem' });
    if (key.asymmetricKeyType !== 'ec' || key.asymmetricKeyDetails?.namedCurve !== 'prime256v1') return { key: null, why: 'It isn’t the kind of key Apple gives for notifications (an ES256 one).' };
    return { key, why: '' };
  } catch {
    return { key: null, why: 'That file isn’t a private key (an Apple .p8 starts “-----BEGIN PRIVATE KEY-----”).' };
  }
}

/** The key in a folder: the newest AuthKey_<KEYID>.p8 that reads as one, or null. */
export function findKey(dir, { read = fs.readFileSync, list = fs.readdirSync, stat = fs.statSync } = {}) {
  let names = [];
  try {
    names = list(dir).filter((name) => keyIdOf(name));
  } catch {
    return null;
  }
  const found = names
    .map((name) => {
      const file = path.join(dir, name);
      try {
        const { key } = keyIn(read(file, 'utf8'));
        return key ? { keyId: keyIdOf(name), key, file, at: stat(file).mtimeMs || 0 } : null;
      } catch {
        return null;
      }
    })
    .filter(Boolean)
    .sort((a, b) => b.at - a.at);
  return found[0] || null;
}

/** A device token as kept: what the app handed over, checked. Null if it isn't one. */
export function tokenIn(given) {
  const token = String(given?.token || '').toLowerCase();
  if (!/^[0-9a-f]{64,200}$/.test(token) || token.length % 2) return null;
  const env = given?.env === 'production' ? 'production' : given?.env === 'development' ? 'development' : '';
  if (!env) return null;
  const bundle = String(given?.bundle || TOPIC).slice(0, 120);
  if (!/^[A-Za-z0-9.-]+$/.test(bundle)) return null;
  return { token, env, bundle, at: Number(given?.at) || 0 };
}

/** The signed token Apple takes as proof (ES256, header {alg, kid}, claims {iss, iat}). */
export function apnsJwt({ keyId, team = TEAM, key, at = Date.now() }) {
  const part = (value) => b64(JSON.stringify(value));
  const unsigned = `${part({ alg: 'ES256', kid: keyId })}.${part({ iss: team, iat: Math.floor(at / 1000) })}`;
  const signature = crypto.sign('sha256', Buffer.from(unsigned), { key, dsaEncoding: 'ieee-p1363' });
  return `${unsigned}.${b64(signature)}`;
}

/**
 * What's sent for a notification: {aps:{alert:{title, body}, sound, thread-id}, tag}. The tag is the page's too (a
 * reply's is 'reply'). Kept under Apple's 4 KB, the body cut if it must be.
 */
export function apnsBody({ title = 'Jester', body = '', tag = '', category = '', offer = '', quiet = false } = {}) {
  // `category`: the buttons iOS shows with it (Notifier.swift's, an email's Send / Reply / Not now), and `offer` what
  // they answer.
  const buttons = /^[A-Z_]{3,40}$/.test(String(category)) ? { category: String(category) } : {};
  // `quiet`: no sound, no buzz, not lighting the screen, only kept with the others: a timer or an alarm the phone is
  // ringing for already (phone-alarms.js), whose notification was the one buzz the user didn't want on top.
  const sound = quiet ? { 'interruption-level': 'passive' } : { sound: 'default' };
  const make = (text) => JSON.stringify({ aps: { alert: { title: String(title || 'Jester').slice(0, 80), body: text }, ...sound, 'thread-id': String(tag || '') || 'jester', ...buttons }, tag: String(tag || ''), ...(buttons.category && offer ? { offer: String(offer).slice(0, 80) } : {}) });
  const text = String(body || '');
  const made = make(text);
  if (Buffer.byteLength(made) <= MOST_BYTES) return made;
  // The most whole characters that fit once escaped, found by halves; "…" says it was cut.
  const chars = Array.from(text);
  const fits = (count) => Buffer.byteLength(make(`${chars.slice(0, count).join('')}…`)) <= MOST_BYTES;
  let low = 0;
  let high = chars.length;
  while (low < high) {
    const middle = Math.ceil((low + high) / 2);
    if (fits(middle)) low = middle;
    else high = middle - 1;
  }
  return make(`${chars.slice(0, low).join('')}…`);
}

/**
 * One push as a request: the host it goes to (the token's), and its headers and body. Pure, so a test reads it.
 * @param {{token:string, env:string, bundle?:string}} device
 * @param {{title?:string, body:string, tag?:string, priority?:number}} message
 * @param {{jwt:string, at?:number}} signed
 */
export function apnsRequest(device, message, { jwt, at = Date.now() }) {
  const tag = String(message?.tag || '').slice(0, 60);
  const headers = {
    ':method': 'POST',
    ':path': `/3/device/${device.token}`,
    authorization: `bearer ${jwt}`,
    'apns-topic': device.bundle || TOPIC,
    'apns-push-type': 'alert',
    'apns-priority': (Number(message?.priority) || 3) < 4 ? '5' : '10',
    'apns-expiration': String(Math.floor(at / 1000) + KEEP_S),
    'content-type': 'application/json'
  };
  // The same tag again (a timer's ring, then its follow-up) shows as one notification, the newest.
  if (tag) headers['apns-collapse-id'] = tag;
  return { host: HOSTS[device.env] || HOSTS.development, headers, body: apnsBody({ title: message?.title, body: message?.body, tag, category: message?.category, offer: message?.offer, quiet: message?.quiet === true }) };
}

/** A background push not delivered in this long is no use: what it carried has changed again, or been fetched. */
const BACKGROUND_KEEP_S = 60 * 60;

/**
 * A push that shows nothing and wakes the app for a moment (`content-available`), carrying `data` beside `aps`: the
 * phone's alarms (phone-alarms.js), set there ahead of their time. Apple's rules for these: push type `background`,
 * priority 5 (10 is refused), and no more than a few an hour, or iOS holds them back. Pure, so a test reads it.
 * @param {{token:string, env:string, bundle?:string}} device
 * @param {object} data
 * @param {{jwt:string, at?:number}} signed
 */
export function backgroundRequest(device, data, { jwt, at = Date.now() }) {
  const headers = {
    ':method': 'POST',
    ':path': `/3/device/${device.token}`,
    authorization: `bearer ${jwt}`,
    'apns-topic': device.bundle || TOPIC,
    'apns-push-type': 'background',
    'apns-priority': '5',
    'apns-expiration': String(Math.floor(at / 1000) + BACKGROUND_KEEP_S),
    // Only the newest list matters: one not yet delivered is replaced by the next.
    'apns-collapse-id': 'jester-alarms',
    'content-type': 'application/json'
  };
  const { aps: _ignored, ...rest } = data && typeof data === 'object' ? data : {};
  return { host: HOSTS[device.env] || HOSTS.development, headers, body: JSON.stringify({ aps: { 'content-available': 1 }, ...rest }) };
}

/** A Live Activity's push not delivered in this long is no use: the lock screen has moved on. */
const ACTIVITY_KEEP_S = 60 * 60;

/**
 * One Live Activity push (live-activities.js activityPayload) as a request: Apple's own push type for them, to the
 * app's topic with `.push-type.liveactivity` after it, at 10 (now, and counted against the hourly budget) or 5 (when
 * it suits the phone, and not counted). Pure, so a test reads it.
 * @param {{token:string, env:string, bundle?:string}} device  a push-to-start token, or an activity's own
 * @param {{aps:object}} payload
 * @param {{jwt:string, at?:number, priority?:number}} signed
 */
export function activityRequest(device, payload, { jwt, at = Date.now(), priority = 10 }) {
  const headers = {
    ':method': 'POST',
    ':path': `/3/device/${device.token}`,
    authorization: `bearer ${jwt}`,
    'apns-topic': `${device.bundle || TOPIC}.push-type.liveactivity`,
    'apns-push-type': 'liveactivity',
    'apns-priority': priority >= 10 ? '10' : '5',
    'apns-expiration': String(Math.floor(at / 1000) + ACTIVITY_KEEP_S),
    'content-type': 'application/json'
  };
  return { host: HOSTS[device.env] || HOSTS.development, headers, body: JSON.stringify(payload) };
}

/**
 * @param {object} deps
 * @param {string} deps.dir  where the key is kept: <userData>/apns
 * @param {string} [deps.team]
 * @param {(host:string) => string} [deps.origin]  for a test: where a host is reached
 * @param {typeof http2.connect} [deps.connect]
 */
export function createApns({ dir, team = process.env.JESTER_APNS_TEAM || TEAM, origin = (host) => `https://${host}`, connect = http2.connect, now = Date.now, log = () => undefined, find = findKey, exists = fs.existsSync } = {}) {
  let found = null;
  let lookedAt = -Infinity;
  let toldNone = false;
  let signed = null;
  /** host → an open HTTP/2 session */
  const sessions = new Map();

  /**
   * The key, looked for again at most once a minute, whether or not there's one: it may be put there while he runs,
   * and a newer one put beside it (a key revoked at Apple and replaced: `npm run apns-key` says he finds it within a
   * minute, with nothing restarted), which is used from then on, the newest being the one. A key whose file is gone is
   * gone; one that can't be read just now is kept.
   */
  function key() {
    if (now() - lookedAt < 60_000) return found;
    lookedAt = now();
    const next = dir ? find(dir) : null;
    if (next && (!found || next.keyId !== found.keyId || next.file !== found.file || next.at !== found.at)) {
      log(found ? `push: APNs key ${next.keyId} found, used from now on instead of ${found.keyId}` : `push: APNs key ${next.keyId} found, iPhone app notifications on`);
      found = next;
      toldNone = false;
    } else if (!next && found && !safeExists(found.file)) {
      log(`push: APNs key ${found.keyId} is gone, iPhone app notifications off`);
      found = null;
    }
    if (!found && !toldNone) {
      toldNone = true;
      log('push: no APNs key, iPhone app notifications off');
    }
    return found;
  }
  function safeExists(file) {
    try {
      return !!file && exists(file);
    } catch {
      return true;
    }
  }

  function jwt() {
    const at = now();
    if (!signed || at - signed.at >= TOKEN_MS || signed.keyId !== found.keyId) signed = { at, keyId: found.keyId, jwt: apnsJwt({ keyId: found.keyId, team, key: found.key, at }) };
    return signed.jwt;
  }

  function session(host) {
    const open = sessions.get(host);
    if (open && !open.closed && !open.destroyed) return open;
    const made = connect(origin(host));
    const drop = () => sessions.get(host) === made && sessions.delete(host);
    made.on('error', drop);
    made.on('goaway', drop);
    made.on('close', drop);
    made.setTimeout?.(IDLE_MS, () => made.close());
    made.unref?.();
    sessions.set(host, made);
    return made;
  }

  /** One request: {status, reason}, or throws why it got no answer. */
  function request(host, headers, body) {
    return new Promise((resolve, reject) => {
      let stream;
      try {
        stream = session(host).request(headers);
      } catch (err) {
        return reject(err);
      }
      let status = 0;
      let text = '';
      const timer = setTimeout(() => {
        stream.close(http2.constants.NGHTTP2_CANCEL);
        reject(Object.assign(new Error('Apple didn’t answer'), { name: 'TimeoutError' }));
      }, SEND_MS);
      stream.setEncoding('utf8');
      stream.on('response', (answer) => (status = Number(answer[':status']) || 0));
      stream.on('data', (chunk) => (text = (text + chunk).slice(0, 2000)));
      stream.on('end', () => {
        clearTimeout(timer);
        let reason = '';
        try {
          reason = String(JSON.parse(text || '{}').reason || '');
        } catch {
          // No reason given: the status says enough.
        }
        resolve({ status, reason });
      });
      stream.on('error', (err) => (clearTimeout(timer), reject(err)));
      stream.end(body);
    });
  }

  return {
    /** Whether a key is here to send with. */
    get ready() {
      return !!key();
    },
    /**
     * A notification to one device's token. As push.js's `post` says how it went: 'sent'; 'gone' (the token's no
     * good: drop it); 'late' or 'unreached' (try again later); 'unready' (no key); or `refused <status> <reason>`.
     * @param {{token:string, env:string, bundle?:string}} device
     * @param {{title?:string, body:string, tag?:string, priority?:number}} message
     */
    async send(device, message) {
      if (!key()) return 'unready';
      return deliver(apnsRequest(device, message, { jwt: jwt(), at: now() }));
    },
    /** A background push to one app's token (backgroundRequest): said as `send` says it. */
    async background(device, data) {
      if (!key()) return 'unready';
      if (!device?.token || !/^[0-9a-f]+$/i.test(device.token)) return 'gone';
      return deliver(backgroundRequest(device, data, { jwt: jwt(), at: now() }));
    },
    /**
     * A Live Activity's start, update or end (live-activities.js), to a push-to-start token or an activity's own.
     * Said as `send` says it.
     * @param {{token:string, env:string, bundle?:string}} device
     * @param {{aps:object}} payload
     * @param {{priority?:number}} [options]
     */
    async activity(device, payload, { priority = 10 } = {}) {
      if (!key()) return 'unready';
      if (!device?.token || !/^[0-9a-f]+$/i.test(device.token)) return 'gone';
      return deliver(activityRequest(device, payload, { jwt: jwt(), at: now(), priority }));
    },
    close() {
      for (const open of sessions.values()) open.close();
      sessions.clear();
    }
  };

  /** A request made, sent: how it went, as `send` says it. */
  async function deliver({ host, headers, body }) {
    let answer;
    try {
      answer = await request(host, headers, body);
      // A signed token Apple says is too old (a clock that jumped): made again, and tried once more.
      if (answer.status === 403 && answer.reason === 'ExpiredProviderToken') {
        signed = null;
        answer = await request(host, { ...headers, authorization: `bearer ${jwt()}` }, body);
      }
      // A key Apple no longer takes (revoked, replaced): the folder's looked in again on the next send.
      if (answer.status === 403 && answer.reason === 'InvalidProviderToken') lookedAt = -Infinity;
    } catch (err) {
      return err?.name === 'TimeoutError' ? 'late' : 'unreached';
    }
    if (answer.status === 200) return 'sent';
    if (answer.status === 410 || GONE.has(answer.reason)) return 'gone';
    // Why, never what: no token or words in the log.
    log(`push: Apple refused ${headers['apns-push-type'] === 'liveactivity' ? 'a Live Activity' : headers['apns-push-type'] === 'background' ? 'the phone’s alarms' : 'a notification'}: ${answer.status} ${answer.reason || ''}`.trim());
    return `refused ${answer.status}${answer.reason ? ` ${answer.reason}` : ''}`;
  }
}

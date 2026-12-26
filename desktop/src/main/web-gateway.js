/**
 * Jester's window as a website, for when he runs on a server (main.js's JESTER_SERVER).
 *
 * The window's pages talk to the main process with `chrome.runtime` messages and `chrome.storage`, over IPC in the
 * app. Here the same pages are served over HTTP, and src/web/shim.js gives them the same `chrome` over one
 * WebSocket: messages and their replies, storage and its changes. The same socket carries the always-on mic's
 * audio in (16 kHz mono floats, as the voice page sends them) and his voice out, for whichever browser said last
 * that it's the one being talked to (`voice-claim`): a phone, a laptop, or the Mac using him in the cloud.
 *
 * Only this machine can reach it (127.0.0.1): Tailscale (`tailscale serve`) puts it on the user's own devices, over
 * HTTPS. A key is asked for as well, so another program on the server, or a device someone else has on the tailnet,
 * gets nothing: opened once as `/?key=…`, it's kept as a cookie; the Mac sends it as a bearer token.
 *
 * No Electron here: tests run it in plain Node.
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { WebSocketServer } from 'ws';
import { resolveFile, ROOTS } from './files.js';
import { cleanBuild, phoneAppBuild } from './build-stamp.js';
import { PHONE_TASK_BYTES } from './phone-tasks.js';
import { voiceNamed } from './voice/voices.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const WEB_ROOT = path.resolve(here, '../web');
export const HOME_PATH = '/app/home/home.html';
const COOKIE = 'jester_key';
const YEAR_S = 365 * 24 * 3600;
/** A message bigger than this is no page's: a script's folder or a voice's take is far smaller. */
const MAX_FRAME = 8 * 1024 * 1024;
/**
 * How often each device on a socket is asked whether it's still there; one that hasn't answered the asking before is
 * dropped. A Mac whose lid is closed says nothing as it goes, and nor does a phone out of signal: the line just
 * stops, and until 2026-12-10 that device was "there" until the network gave up on it, minutes or hours on. A task
 * for a sleeping Mac waited its ten minutes to be told "the Mac didn't answer in time", where a Mac known to be away
 * is offered for when it's back. A browser answers these itself, with nothing for the page to do.
 */
const BEAT_MS = 25_000;
/**
 * How long a Mac is given to make a piece of his voice (createRemoteVoice) before the server makes it instead. Its
 * M4 Pro makes one in well under half a second, and loading Kokoro there first is about half a second more.
 */
const MAKE_MS = 4000;
/** How many pieces it's played a client keeps, for one he was stopped in the middle of: the one playing and the one queued. */
const PLAYED_MOST = 3;
/** The extension's page policy, with the socket allowed: `'self'` covers wss:// to the same host. */
const CSP = "script-src 'self' 'wasm-unsafe-eval'; object-src 'none'; worker-src 'self'; connect-src 'self'; frame-ancestors 'none'";
const TYPES = {
  '.webmanifest': 'application/manifest+json',
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.woff2': 'font/woff2',
  '.wasm': 'application/wasm',
  '.wav': 'audio/wav',
  '.mp3': 'audio/mpeg',
  '.ico': 'image/x-icon'
};
/**
 * Only his window's own files: the home page, what it imports, and the mic's worklet. Never the data folder, or the
 * main process's code. Checked on the file a path resolves to, so `..` can't step out of them.
 */
const SERVED_DIRS = [path.join(ROOTS.app, 'home'), path.join(ROOTS.app, 'controls'), path.join(ROOTS.app, 'vendor'), path.join(ROOTS.app, 'worklets'), path.join(ROOTS.ext, 'src', 'common'), path.join(ROOTS.ext, 'icons'), WEB_ROOT];
// The voice's tone, for the orb on his website (home.js micTone): measures only, nothing of the voice page's.
const SERVED_FILES = [path.join(ROOTS.app, 'main', 'os-actions.js'), path.join(ROOTS.app, 'main', 'watch-status.js'), path.join(ROOTS.app, 'voice', 'tone.js')];

/**
 * What anyone who reaches the server may have, signed in or not, for his website as an app on a Home Screen (the
 * user, 2026-11-18: "make the website so that I can download it as a PWA especially on my phone"): its worker, its
 * icons, and the pages for signing in and for being offline. Nothing of his is in them. The manifest is made below.
 */
const PUBLIC = new Map([
  ['/sw.js', 'sw.js'],
  ['/web/offline.html', 'offline.html'],
  ['/web/sign-in.js', 'sign-in.js'],
  ['/web/icons/apple-touch-icon.png', 'icons/apple-touch-icon.png'],
  ['/web/icons/icon-192.png', 'icons/icon-192.png'],
  ['/web/icons/icon-512.png', 'icons/icon-512.png'],
  ['/web/icons/maskable-512.png', 'icons/maskable-512.png'],
  // A browser's tab. It asks for /favicon.ico by that name whatever a page says, the sign-in page's tab included.
  ['/web/icons/favicon-32.png', 'icons/favicon-32.png'],
  ['/favicon.ico', 'icons/favicon.ico']
]);

/**
 * A few letters that change when the icons' art does, put on every icon's address a page or the manifest gives
 * (`?v=`). A browser keeps a tab's icon, and a phone or a desktop its installed app's, by address: at the same
 * address a new icon was never looked for (the user, 2026-11-19: "the website did not get the new icon for the pwa
 * or favicon"). The files answer at their plain addresses too: the query is only what makes an address new.
 */
const ICON_FILES = ['apple-touch-icon.png', 'icon-192.png', 'icon-512.png', 'maskable-512.png', 'favicon-32.png', 'favicon.ico'];
const ICONS_DIR = path.join(WEB_ROOT, 'icons');
let iconStamp = null;
export function iconVersion(dir = ICONS_DIR) {
  if (dir === ICONS_DIR && iconStamp !== null) return iconStamp;
  const hash = crypto.createHash('sha256');
  for (const name of ICON_FILES) {
    try {
      hash.update(name).update(fs.readFileSync(path.join(dir, name)));
    } catch {
      /* one that isn't there is no part of it */
    }
  }
  const stamp = hash.digest('hex').slice(0, 8);
  if (dir === ICONS_DIR) iconStamp = stamp;
  return stamp;
}

/**
 * A page of the website's own (the sign-in), with its icons' addresses stamped: only in `<link>` tags, and only
 * ones not stamped already. A picture on the page keeps its plain address, which the worker's offline copy has.
 */
export function withIconVersion(html, version = iconVersion()) {
  return html.replace(/(<link\b[^>]*\bhref=")(\/favicon\.ico|\/web\/icons\/[\w.-]+)(")/g, `$1$2?v=${version}$3`);
}
/**
 * A sign-in code (`?install=`) works this long: in the manifest his signed-in page links, so his website added to a
 * phone's Home Screen (which keeps its own cookies, apart from the browser's) signs itself in when first opened; and
 * copied from Settings, for another device. Never the key itself, which stays in its HttpOnly cookie.
 */
export const INSTALL_MS = 24 * 60 * 60 * 1000;
const INSTALL_KEPT = 64;

/** His website's app manifest: opened at `start`, the address that signs it in when there's a code to. */
export function manifestFor(install = '') {
  return {
    id: '/',
    name: 'Jester',
    short_name: 'Jester',
    description: 'Your own AI: talk or type to him, from your phone or any computer of yours.',
    start_url: install ? `/?install=${encodeURIComponent(install)}` : '/',
    scope: '/',
    display: 'standalone',
    background_color: '#08060c',
    theme_color: '#08060c',
    icons: [
      { src: `/web/icons/icon-192.png?v=${iconVersion()}`, sizes: '192x192', type: 'image/png', purpose: 'any' },
      { src: `/web/icons/icon-512.png?v=${iconVersion()}`, sizes: '512x512', type: 'image/png', purpose: 'any' },
      { src: `/web/icons/maskable-512.png?v=${iconVersion()}`, sizes: '512x512', type: 'image/png', purpose: 'maskable' }
    ]
  };
}

/** The address the proxy in front of him says a request came from: the last in X-Forwarded-For, the only one it wrote. */
export const forwardedFrom = (request) => String(request.headers['x-forwarded-for'] || '').split(',').at(-1).trim().slice(0, 64);

/** A key the gateway can be opened with: printed by the server's setup, kept in its data folder. */
export function makeKey() {
  return crypto.randomBytes(24).toString('base64url');
}

function sameKey(given, key) {
  const a = Buffer.from(String(given || ''));
  const b = Buffer.from(key);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

function cookieOf(request) {
  for (const part of String(request.headers.cookie || '').split(';')) {
    const [name, ...rest] = part.trim().split('=');
    if (name !== COOKIE) continue;
    // One that doesn't decode is no key at all: `jester_key=%` threw here, out of whoever asked (below).
    try {
      return decodeURIComponent(rest.join('='));
    } catch {
      return '';
    }
  }
  return '';
}

function keyOf(request) {
  const bearer = /^Bearer\s+(.+)$/i.exec(String(request.headers.authorization || ''))?.[1];
  return bearer || cookieOf(request);
}

/** The file a request names, or null: only what SERVED allows, inside its root. */
export function servedFile(pathname) {
  let clean;
  try {
    clean = decodeURIComponent(pathname);
  } catch {
    return null;
  }
  if (clean.includes('\0')) return null;
  const file = clean.startsWith('/web/') ? path.resolve(WEB_ROOT, `.${clean.slice('/web'.length)}`) : clean.startsWith('/app/') ? resolveFile(`jester:/${clean}`, ROOTS) : null;
  if (!file) return null;
  return SERVED_FILES.includes(file) || SERVED_DIRS.some((dir) => file.startsWith(dir + path.sep)) ? file : null;
}

/**
 * An HTML page, with the shim run before any of its own scripts; and what makes it an app on a Home Screen: its
 * manifest (with a sign-in code, for one added from this signed-in page), its icon, and its look there.
 */
export function withShim(html, { install = '' } = {}) {
  const tag = '<script src="/web/shim.js"></script>';
  const app = [
    `<link rel="manifest" href="/manifest.webmanifest${install ? `?install=${encodeURIComponent(install)}` : ''}" />`,
    '<meta name="theme-color" content="#08060c" />',
    '<meta name="mobile-web-app-capable" content="yes" />',
    '<meta name="apple-mobile-web-app-capable" content="yes" />',
    '<meta name="apple-mobile-web-app-status-bar-style" content="black" />',
    '<meta name="apple-mobile-web-app-title" content="Jester" />',
    // The tab's icon, which a page of his had none of; and the Home Screen's.
    `<link rel="icon" href="/favicon.ico?v=${iconVersion()}" sizes="48x48" />`,
    `<link rel="icon" type="image/png" sizes="32x32" href="/web/icons/favicon-32.png?v=${iconVersion()}" />`,
    `<link rel="icon" type="image/png" sizes="192x192" href="/web/icons/icon-192.png?v=${iconVersion()}" />`,
    `<link rel="apple-touch-icon" href="/web/icons/apple-touch-icon.png?v=${iconVersion()}" />`
  ].join('\n    ');
  // A phone draws his page edge to edge, under the status bar, the Dynamic Island and the home indicator (his iPhone
  // app's web view goes under them too), and the page keeps clear of them with env(safe-area-inset-*). The Mac's
  // window isn't served this way, so it's as it was.
  const covered = html.replace(/(<meta\s+name=["']viewport["']\s+content=["'])([^"']*)(["'])/i, (whole, start, content, end) => (/viewport-fit/i.test(content) ? whole : `${start}${content}${content.trim() ? ', ' : ''}viewport-fit=cover${end}`));
  // The website's own styles, after the page's, so they win.
  const styled = /<\/head>/i.test(covered) ? covered.replace(/<\/head>/i, `    <link rel="stylesheet" href="/web/web.css" />\n    ${app}\n  </head>`) : covered;
  return /<head[^>]*>/i.test(styled) ? styled.replace(/<head[^>]*>/i, (head) => `${head}\n    ${tag}`) : `${tag}\n${styled}`;
}

/**
 * A sign-in his server started sends the browser back to http://127.0.0.1:<port>/?state=…&code=…: on a phone, nothing.
 * The address is pasted instead, and this says where on the server it goes: only to the port that sign-in opened, its
 * root, with that sign-in's own state, and only the answer's own parameters. Anything else is null, so a page can't
 * use a pasted address to reach any other service on the server.
 * @param {string} pasted  what the user pasted
 * @param {string|null} page  the sign-in page that was opened (its redirect_uri and state)
 */
export function landingAddress(pasted, page) {
  let landed;
  let asked;
  let state;
  try {
    landed = new URL(String(pasted || '').trim());
    const opened = new URL(page);
    asked = new URL(opened.searchParams.get('redirect_uri'));
    state = opened.searchParams.get('state');
  } catch {
    return null;
  }
  if (!state || asked.hostname !== '127.0.0.1' || !asked.port) return null;
  if (landed.protocol !== 'http:' || landed.hostname !== '127.0.0.1' || landed.port !== asked.port || landed.pathname !== '/' || landed.searchParams.get('state') !== state) return null;
  const kept = [...landed.searchParams].filter(([name]) => ['state', 'code', 'scope', 'error'].includes(name));
  return `http://127.0.0.1:${asked.port}/?${new URLSearchParams(kept)}`;
}

/** A device whose line came back while another was being used waits this long for that one to go. */
const HELD_MS = 2 * 60_000;
/** A page that starts itself again is back within this. */
const PAGE_BACK_MS = 4000;

/**
 * @param {object} options
 * @param {string} options.key
 * @param {number} [options.port]
 * @param {string} [options.host]
 * @param {(client:object, message:any) => Promise<any>} options.onMessage   a page's chrome.runtime.sendMessage
 * @param {(area:string, op:string, arg:any) => Promise<any>} options.onStorage   a page's chrome.storage
 * @param {(client:object) => void} [options.onConnect]
 * @param {(client:object) => void} [options.onClose]
 * @param {(samples:Float32Array) => void} [options.onAudio]   the mic, from the client being talked to
 * @param {(report:object) => void} [options.onVoiceStatus]   the mic opened, or a sound ended
 * @param {(client:object, message:object) => void} [options.onOther]   anything else a client sends (the Mac's hands)
 * @param {(client:object) => void} [options.onVoiceClient]   the client being talked to changed
 * @param {object|null} [options.build]   which Jester the server is (build-stamp.js buildFrame): each client's hello is
 *   answered with it ({t:'welcome', build}), and each client's own, as it said it, is kept as `client.build`
 * @param {(client:object) => string} [options.deviceOf]   which of the user's devices a client is (devices.js idOf)
 * @param {((asked:object, options:{signal:AbortSignal}) => Promise<object>|object)|null} [options.onPhoneTask]   his
 *   iPhone app's side of a task on the phone (phone-tasks.js handle): a poll, held, or a word heard
 */
export function createWebGateway({ key, port = 8770, host = '127.0.0.1', onMessage, onStorage, onConnect = () => undefined, onClose = () => undefined, onAudio = () => undefined, onVoiceStatus = () => undefined, onOther = () => undefined, onVoiceClient = () => undefined, onSeen = () => undefined, onZone = () => undefined, onLive = null, onPhoneTask = null, onGoogleBack = null, login = null, log = () => undefined, beatMs = BEAT_MS, build = null, deviceOf = (client) => client.device?.id || '', heldMs = HELD_MS }) {
  if (!key || key.length < 16) throw new Error('The web gateway needs a key of at least 16 characters');
  const clients = new Set();
  /** The client being talked to: the mic is theirs, and so is his voice. */
  let voiceClient = null;
  /**
   * When each device was last taken up by the user themself (his page opened or tapped, the Mac come back to, or he was
   * asked something through it), by devices.js's id: kept over its line dropping.
   */
  const takenUp = new Map();
  const usedAt = (client) => takenUp.get(deviceOf(client)) || 0;
  function took(device, at = Date.now()) {
    if (!device || at <= (takenUp.get(device) || 0)) return;
    // The latest last, and only so many: a tab with no id of its own is another each time.
    takenUp.delete(device);
    takenUp.set(device, at);
    if (takenUp.size > 40) takenUp.delete(takenUp.keys().next().value);
  }
  /** One whose line came back while they were using another: {client, at}. It's talked through once that one's gone. */
  let heldClaim = null;
  /** Whether the mic should be open (the continuous assistant is listening). */
  let voiceWanted = false;
  /** Which start of him this is. */
  const boot = Date.now().toString(36);
  let clientCount = 0;
  /** Pieces of his voice a Mac's been asked to make: id → {client, finish}. */
  const making = new Map();
  /** Ones it's made and keeps until told to play them: id → the client keeping it. */
  const kept = new Map();
  /** The last few of those played, by a client that keeps them a moment longer (keepsPlayed): one may be played again. */
  const played = new Map();
  let makes = 0;
  /** Pauses a Mac's been asked about (hearTurn): id → {client, finish}. */
  const turnsAsked = new Map();

  function refuse(response, status, text) {
    response.writeHead(status, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' });
    response.end(text);
  }

  /** Sign-in codes (INSTALL_MS), and when each runs out: kept in memory, so a restart ends them. */
  const installs = new Map();
  function installToken() {
    const at = Date.now();
    for (const [code, until] of installs) if (until <= at) installs.delete(code);
    while (installs.size >= INSTALL_KEPT) installs.delete(installs.keys().next().value);
    const code = crypto.randomBytes(18).toString('base64url');
    installs.set(code, at + INSTALL_MS);
    return code;
  }
  const installed = (code) => (installs.get(String(code ?? '')) || 0) > Date.now();

  /** A page opened, not a script or a message: shown the sign-in, not a plain refusal. */
  const opening = (request) => request.headers['sec-fetch-mode'] === 'navigate' || (!request.headers['sec-fetch-mode'] && /text\/html/.test(String(request.headers.accept || '')));

  /** A file of his website, as it's served: HTML with its policy (and, for a page of his, the shim). */
  async function send200(request, response, file, { status = 200, shim = false } = {}) {
    let body;
    try {
      body = await fs.promises.readFile(file);
    } catch {
      return refuse(response, 404, 'Not found');
    }
    const type = TYPES[path.extname(file).toLowerCase()] || 'application/octet-stream';
    const headers = { 'Content-Type': type, 'Cache-Control': 'no-cache', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer', 'X-Robots-Tag': 'noindex, nofollow' };
    if (type.startsWith('text/html')) {
      if (shim) body = Buffer.from(withShim(body.toString('utf8'), { install: installToken() }));
      // The sign-in page's own icon links, stamped. Not the offline page, which the worker keeps as it is.
      else if (path.basename(file) !== 'offline.html') body = Buffer.from(withIconVersion(body.toString('utf8')));
      headers['Content-Security-Policy'] = CSP;
    }
    response.writeHead(status, headers);
    response.end(request.method === 'HEAD' ? undefined : body);
  }

  const signIn = (request, response) => send200(request, response, path.join(WEB_ROOT, 'sign-in.html'), { status: 401 });
  const keep = (response, location) => {
    response.writeHead(303, { 'Set-Cookie': `${COOKIE}=${encodeURIComponent(key)}; Path=/; Max-Age=${YEAR_S}; HttpOnly; Secure; SameSite=Strict`, Location: location, 'Cache-Control': 'no-store' });
    return response.end();
  };

  /**
   * Where a request comes from, for counting wrong tries: the last address in X-Forwarded-For, which is the one
   * Tailscale's proxy on this machine wrote (he only listens to this machine). Anything before it is the sender's
   * own say-so, and a sender could change it with every try.
   */
  const sourceOf = (request) => forwardedFrom(request) || String(request.socket.remoteAddress || 'unknown');

  const json = (response, status, body, headers = {}) => {
    response.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', ...headers });
    response.end(JSON.stringify(body));
  };

  /**
   * Signing in with the password (web-login.js): posted by his sign-in page, from this site only. Right, the browser
   * is given the cookie his key link gives; wrong, why, and how long before another try.
   */
  async function passwordSignIn(request, response) {
    const origin = request.headers.origin;
    let from = '';
    try {
      from = origin ? new URL(origin).host : '';
    } catch {
      from = 'unreadable';
    }
    if (origin && ![request.headers.host, request.headers['x-forwarded-host']].includes(from)) return json(response, 403, { ok: false, error: 'Sign in from Jester’s own page.' });
    if (!login) return json(response, 404, { ok: false, error: 'This Jester has no password sign-in.' });
    let body = '';
    for await (const chunk of request) {
      body += chunk;
      if (body.length > 2048) return json(response, 413, { ok: false, error: 'That’s too long to be a password.' });
    }
    let password = '';
    try {
      password = String(JSON.parse(body)?.password ?? '');
    } catch {
      return json(response, 400, { ok: false, error: 'That wasn’t a sign-in.' });
    }
    const result = await login.check(password, sourceOf(request));
    if (!result.ok) return json(response, result.wait ? 429 : 401, { ok: false, error: result.error, wait: Math.ceil(result.wait / 1000) }, result.wait ? { 'Retry-After': String(Math.ceil(result.wait / 1000)) } : {});
    log('web: signed in with the password');
    return json(response, 200, { ok: true }, { 'Set-Cookie': `${COOKIE}=${encodeURIComponent(key)}; Path=/; Max-Age=${YEAR_S}; HttpOnly; Secure; SameSite=Strict` });
  }

  /**
   * His iPhone app's own side, with no page open (iOS wakes it for its lock screen's Live Activities, and their
   * buttons run in it): JSON in, JSON out, signed in with his key as the Mac is, as a bearer token. live-activities.js
   * and main.js say what's done with it.
   */
  async function live(request, response) {
    if (!onLive) return json(response, 404, { ok: false, error: 'Not here.' });
    if (!sameKey(keyOf(request), key)) return json(response, 401, { ok: false, error: 'Signed out: open Jester’s app to sign in again.' });
    let body = '';
    for await (const chunk of request) {
      body += chunk;
      if (body.length > 16_384) return json(response, 413, { ok: false, error: 'Too long.' });
    }
    let asked;
    try {
      asked = JSON.parse(body || '{}');
    } catch {
      return json(response, 400, { ok: false, error: 'That wasn’t JSON.' });
    }
    if (!asked || typeof asked !== 'object' || Array.isArray(asked)) return json(response, 400, { ok: false, error: 'That wasn’t one.' });
    const answer = await onLive(asked);
    return json(response, answer?.ok === false && answer.status ? answer.status : 200, answer && typeof answer === 'object' ? answer : { ok: true });
  }

  /**
   * His iPhone app working an app on the phone for his brain (phone-tasks.js): the app's native side polls here for
   * the next command, sends each one's result back with its next poll, and tells what the phone heard. Signed in as
   * /live is; up to PHONE_TASK_BYTES, for a screen's picture. A poll is held until there's a command for it (20 s at
   * most), and let go if the app goes first.
   */
  async function phoneTask(request, response) {
    if (!onPhoneTask) return json(response, 404, { ok: false, error: 'Not here.' });
    if (!sameKey(keyOf(request), key)) return json(response, 401, { ok: false, error: 'Signed out: open Jester’s app to sign in again.' });
    if (Number(request.headers['content-length']) > PHONE_TASK_BYTES) {
      request.resume();
      return json(response, 413, { ok: false, error: 'Too long.' }, { Connection: 'close' });
    }
    const chunks = [];
    let bytes = 0;
    for await (const chunk of request) {
      bytes += chunk.length;
      if (bytes > PHONE_TASK_BYTES) return json(response, 413, { ok: false, error: 'Too long.' }, { Connection: 'close' });
      chunks.push(chunk);
    }
    let asked;
    try {
      asked = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
    } catch {
      return json(response, 400, { ok: false, error: 'That wasn’t JSON.' });
    }
    if (!asked || typeof asked !== 'object' || Array.isArray(asked)) return json(response, 400, { ok: false, error: 'That wasn’t one.' });
    // The app gone before it's answered (its line dropped, or it was closed): whatever's held for it is let go.
    const going = new AbortController();
    response.once('close', () => {
      if (!response.writableFinished) going.abort();
    });
    const answer = await onPhoneTask(asked, { signal: going.signal });
    if (going.signal.aborted || response.writableEnded) return;
    const { status, ...rest } = answer && typeof answer === 'object' ? answer : { ok: true };
    return json(response, rest.ok === false && status ? status : 200, rest);
  }

  async function serve(request, response) {
    const url = new URL(request.url, 'http://jester');
    if (request.method === 'POST' && url.pathname === '/sign-in') return passwordSignIn(request, response);
    if (request.method === 'POST' && url.pathname === '/live') return live(request, response);
    if (request.method === 'POST' && url.pathname === '/phone-task') return phoneTask(request, response);
    if (request.method !== 'GET' && request.method !== 'HEAD') return refuse(response, 405, 'Not allowed');
    // Reachable from anywhere, he's nobody's to list: search engines are asked to stay out.
    if (url.pathname === '/robots.txt') return refuse(response, 200, 'User-agent: *\nDisallow: /\n');
    // Google's sign-in sending the browser back (google.js landed): from whatever browser Google's page was in, so
    // with no sign-in of his own. Only the sign-in he's waiting for, by its state, is answered; the page says how
    // it went and nothing else.
    if (url.pathname === '/google/back' && onGoogleBack) {
      const back = await Promise.resolve(onGoogleBack(url.searchParams)).catch(() => ({ status: 500, html: 'Something went wrong.' }));
      response.writeHead(back?.status || 200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'referrer-policy': 'no-referrer', 'x-frame-options': 'DENY' });
      return void response.end(String(back?.html || ''));
    }
    // For his sign-in page: whether there's a password to ask for.
    if (url.pathname === '/sign-in.json') return json(response, 200, { password: !!login?.state().set });
    // This browser, signed out: its cookie's taken back.
    if (url.pathname === '/sign-out') {
      response.writeHead(303, { 'Set-Cookie': `${COOKIE}=; Path=/; Max-Age=0; HttpOnly; Secure; SameSite=Strict`, Location: '/', 'Cache-Control': 'no-store' });
      return response.end();
    }
    // His website as an app: what's needed before signing in, for anyone.
    if (PUBLIC.has(url.pathname)) return send200(request, response, path.join(WEB_ROOT, PUBLIC.get(url.pathname)));
    if (url.pathname === '/manifest.webmanifest') {
      const code = url.searchParams.get('install');
      response.writeHead(200, { 'Content-Type': TYPES['.webmanifest'], 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
      return response.end(request.method === 'HEAD' ? undefined : JSON.stringify(manifestFor(installed(code) ? code : '')));
    }
    const signedIn = sameKey(keyOf(request), key);
    // Opened with the key: kept, and the address shown without it.
    const given = url.searchParams.get('key');
    if (given !== null) {
      if (!sameKey(given, key)) return opening(request) ? signIn(request, response) : refuse(response, 401, 'That key isn’t this Jester’s.');
      return keep(response, url.pathname === '/' ? HOME_PATH : url.pathname);
    }
    // Opened with a sign-in code (his website on a Home Screen, or a link copied from Settings): kept the same way.
    const code = url.searchParams.get('install');
    if (code !== null && url.pathname === '/') {
      if (installed(code)) return keep(response, HOME_PATH);
      if (!signedIn) return signIn(request, response);
    }
    if (!signedIn) return opening(request) ? signIn(request, response) : refuse(response, 401, 'Open Jester with the link his server printed (it ends in ?key=…), once on each device.');
    if (url.pathname === '/' || url.pathname === '/app' || url.pathname === '/app/') {
      response.writeHead(302, { Location: HOME_PATH });
      return response.end();
    }
    const file = servedFile(url.pathname);
    if (!file) return refuse(response, 404, 'Not found');
    return send200(request, response, file, { shim: true });
  }

  const server = http.createServer((request, response) => {
    serve(request, response).catch((err) => {
      log('web: a request failed:', err.message);
      if (!response.headersSent) refuse(response, 500, 'Something went wrong');
    });
  });
  // Reachable from anywhere, a request that dawdles is dropped: nothing he's asked takes long to send.
  server.headersTimeout = 15_000;
  server.requestTimeout = 30_000;
  const sockets = new WebSocketServer({ noServer: true, maxPayload: MAX_FRAME });

  /**
   * A browser (or a Mac) asking for the socket. Nothing a stranger sends may get out of here uncaught: this runs for
   * anyone who can reach the address, before any key is checked, and an error thrown from it has nobody to catch it
   * but the process. Until 2026-12-10 one request with a cookie that wouldn't decode took the whole server down.
   */
  server.on('upgrade', (request, socket, head) => {
    try {
      upgrade(request, socket, head);
    } catch (err) {
      log('web: a request for the socket failed:', err.message);
      socket.on('error', () => undefined);
      socket.end('HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n');
      socket.destroy();
    }
  });

  function upgrade(request, socket, head) {
    const url = new URL(request.url, 'http://jester');
    // A page on another site can't use a browser's cookie to reach him: its Origin isn't this one.
    // Behind `tailscale serve`, the host the browser asked for may come as X-Forwarded-Host.
    const origin = request.headers.origin;
    let originHost = '';
    try {
      originHost = origin ? new URL(origin).host : '';
    } catch {
      originHost = 'unreadable';
    }
    const sameSite = !origin || [request.headers.host, request.headers['x-forwarded-host']].includes(originHost);
    if (url.pathname !== '/socket' || !sameSite || !sameKey(keyOf(request), key)) {
      socket.write('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n');
      socket.destroy();
      return;
    }
    sockets.handleUpgrade(request, socket, head, (ws) => accept(ws, request));
  }

  function send(client, frame) {
    if (client.ws.readyState === 1) client.ws.send(JSON.stringify(frame));
  }

  /**
   * A line that's only come back (`again`) doesn't take his voice from a device they've taken up since: until
   * 2026-12-25 any that did took it, so with him restarted, the Mac's app coming back a few seconds later than the
   * iPhone's page closed the mic they were talking into. A page out of sight (the phone locked) keeps nothing.
   */
  const keepsVoice = (from) => !!voiceClient && voiceClient !== from && voiceClient.visible !== false && deviceOf(voiceClient) !== deviceOf(from) && usedAt(voiceClient) > usedAt(from);

  function setVoiceClient(client) {
    if (client) heldClaim = null;
    if (voiceClient === client) return;
    const before = voiceClient;
    voiceClient = client;
    if (before && voiceWanted) send(before, { t: 'voice', op: 'close' });
    if (client && voiceWanted) send(client, { t: 'voice', op: 'open' });
    log('web: talking through', client ? `${client.role} #${client.id}${client.makesVoice ? ', his voice made there' : ''}` : 'nobody');
    onVoiceClient(client);
  }

  /**
   * A device's words, or its taking the mic: his clock is that device's (device-zone.js). A page (a phone, a browser,
   * the Mac's own window) also as it opens; a linked Mac only when it's talked to, not for being on.
   */
  const keepTime = (client, { opened = false } = {}) => {
    if (client.zone && (client.role === 'page' || !opened)) onZone(client.zone);
  };

  function accept(ws, request) {
    clientCount += 1;
    const client = {
      id: clientCount,
      ws,
      role: 'page',
      url: 'jester://app/home/home.html',
      address: request.socket.remoteAddress,
      // What it's on (device-location.js names it: "your iPhone"), and whether it's the Mac's own window (hello).
      agent: String(request.headers['user-agent'] || '').slice(0, 300),
      macWindow: false,
      // Where it connects from, as `tailscale serve` says: a computer and the browsers on it share one.
      from: forwardedFrom(request),
      device: { id: '', name: '', app: false },
      // Which Jester it is, as its hello says (a Mac's), or his iPhone app's version from what it calls itself.
      build: null,
      zone: '',
      visible: true,
      micSamples: 0,
      message: (message, sender) => send(client, { t: 'msg', message, sender }),
      storageChanged: (changes, area) => send(client, { t: 'storage-changed', changes, area }),
      send: (frame) => send(client, frame)
    };
    clients.add(client);
    log('web: connected', `#${client.id}`);

    // A frame past what's taken (MAX_FRAME), or one that isn't a frame: `ws` says so here and closes the socket
    // itself. With nobody listening it was an error nobody caught, and one signed-in device sending 9 MB (a Mac's
    // first move-in has no limit of its own) took the server down with it.
    ws.on('error', (err) => log(`web: ${client.role} #${client.id}’s socket failed:`, err.message));
    // Still there, as of now; and each time it answers the asking (BEAT_MS).
    client.alive = true;
    ws.on('pong', () => (client.alive = true));
    ws.on('message', async (data, binary) => {
      if (binary) {
        // All it sends is counted, taken or not: it counts the same, and is asked about a stretch by it (hearTurn).
        client.micSamples += data.byteLength >> 2;
        // The mic: only the client being talked to's, and only while it should be open.
        if (client !== voiceClient || !voiceWanted || data.byteLength % 4) return;
        const bytes = Buffer.isBuffer(data) ? data : Buffer.concat(data);
        onAudio(new Float32Array(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength)));
        return;
      }
      let frame;
      try {
        frame = JSON.parse(String(data));
      } catch {
        return;
      }
      try {
        switch (frame?.t) {
          case 'hello':
            client.role = frame.role === 'mac' ? 'mac' : 'page';
            // Which of the user's devices it is (devices.js): an id it keeps, a computer's own name, his app or a tab.
            client.device = { id: String(frame.device?.id ?? '').slice(0, 64), name: String(frame.device?.name ?? '').replace(/\s+/g, ' ').trim().slice(0, 40), app: frame.device?.app === true };
            if (typeof frame.visible === 'boolean') client.visible = frame.visible;
            // His website in the Mac's own window (web/shim.js says so): the Mac answers where it is, not the page.
            client.macWindow = client.role === 'page' && frame.macWindow === true;
            // A Mac with his voice on it makes it there, when it's the one being talked to (createRemoteVoice), and so
            // does his iPhone app once it has his voice and makes it faster than here (native/jester-phone VoiceMaker).
            client.makesVoice = frame.makesVoice === true;
            // What it's played of those it keeps a moment longer, for one he was stopped in the middle of (keepsMade).
            client.keepsPlayed = frame.keepsPlayed === true;
            // It can tell whether what's said into its mic sounds finished (turn.js), sooner than here.
            client.hearsTurns = frame.hearsTurns === true;
            client.zone = String(frame.zone ?? '').slice(0, 64);
            client.build = cleanBuild(frame.build) || phoneAppBuild(client.agent);
            // Which Jester this server is, for a piece that's behind to notice (self-update.js).
            // `boot`: this start of him, for a page to tell one from the next (home/restart-row.js).
            if (build) send(client, { t: 'welcome', build, boot });
            keepTime(client, { opened: true });
            onConnect(client);
            return;
          case 'msg':
            // Words from this device: its clock is the one the answer's times are told in.
            if (client.role === 'page') keepTime(client);
            send(client, { t: 'reply', id: frame.id, reply: (await onMessage(client, frame.message)) ?? null });
            return;
          case 'storage':
            send(client, { t: 'reply', id: frame.id, reply: (await onStorage(String(frame.area), String(frame.op), frame.arg)) ?? null });
            return;
          case 'voice-claim':
            keepTime(client);
            // Taken up by them there: his page opened or tapped. (`again`: only its line, come back; `ago`: how long since it
            // was last taken up, as that may have been said down a line that was dead, or to him before he restarted.)
            if (frame.again !== true) took(deviceOf(client));
            else if (Number.isFinite(frame.ago) && frame.ago >= 0) took(deviceOf(client), Date.now() - frame.ago);
            if (frame.again === true && keepsVoice(client)) {
              heldClaim = { client, at: Date.now() };
              log('web: still talking through', `${voiceClient.role} #${voiceClient.id}: ${client.role} #${client.id} only came back`);
              return;
            }
            setVoiceClient(client);
            return;
          case 'voice-status':
            if (client === voiceClient) onVoiceStatus(frame.report || {});
            return;
          // His iPhone app has his voice now (fetched, and quick enough), or has let it go.
          case 'makes-voice': {
            const now = frame.on === true;
            if (client.makesVoice === now) return;
            client.makesVoice = now;
            if (client === voiceClient) log(`web: ${client.role} #${client.id} ${now ? 'makes his voice itself now' : 'has no voice of its own now; made here'}`);
            return;
          }
          // A piece of his voice it was asked to make (make): made and kept, or not.
          case 'made': {
            const asked = making.get(frame.id);
            if (asked?.client === client) asked.finish(frame);
            return;
          }
          case 'turn-said': {
            const asked = turnsAsked.get(frame.id);
            if (asked?.client === client) asked.finish(Number.isFinite(frame.score) ? frame.score : null);
            return;
          }
          // Its page came to the front or went behind.
          case 'here':
            onSeen(client, { visible: frame.visible === true });
            // Put away: one whose line came back while this was in use has his voice now.
            if (frame.visible !== true && client === voiceClient && heldClaim && clients.has(heldClaim.client) && Date.now() - heldClaim.at < heldMs) setVoiceClient(heldClaim.client);
            return;
          default:
            onOther(client, frame);
        }
      } catch (err) {
        log('web: a message failed:', err.message);
        if (frame?.id !== undefined) send(client, { t: 'reply', id: frame.id, reply: null, error: err.message });
      }
    });

    ws.on('close', () => {
      clients.delete(client);
      log('web: gone', `#${client.id}`);
      for (const asked of [...making.values(), ...turnsAsked.values()]) if (asked.client === client) asked.finish(null);
      for (const [id, keeper] of [...kept]) if (keeper === client) kept.delete(id);
      for (const [id, keeper] of [...played]) if (keeper === client) played.delete(id);
      onClose(client);
      if (client === voiceClient) {
        // The newest one left that has talked is talked through instead; until one claims it, nobody.
        voiceClient = null;
        onVoiceStatus({ gone: true });
        onVoiceClient(null);
        // One that would have had it, but for this one, has it now: unless this was a page starting again, back by then.
        const held = heldClaim;
        if (held) setTimeout(() => !voiceClient && heldClaim === held && clients.has(held.client) && Date.now() - held.at < heldMs && setVoiceClient(held.client), PAGE_BACK_MS).unref?.();
      }
    });
  }

  const beat = setInterval(() => {
    // After what's waiting to be read has been: had he been held up for longer than a beat, the answers to the last
    // asking are sitting unread, and a timer comes round before they do. Nobody's dropped for his own lateness.
    setImmediate(() => {
      for (const client of clients) {
        if (!client.alive) {
          log('web: gone quiet, so dropped:', `${client.role} #${client.id}`);
          // Its 'close' follows, as for any that goes: whoever kept things for it, and whoever's told it's gone.
          client.ws.terminate();
          continue;
        }
        client.alive = false;
        try {
          if (client.ws.readyState === 1) client.ws.ping();
        } catch {
          // On its way out already.
        }
      }
    });
  }, beatMs);
  beat.unref?.();

  const ready = new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, host, () => {
      server.off('error', reject);
      log(`web: Jester's window at http://${host}:${server.address().port}`);
      resolve(server.address().port);
    });
  });

  return {
    ready,
    get clients() {
      return [...clients];
    },
    /** A sign-in code for another device, for a signed-in page to copy (Settings): never the key itself. */
    installToken,
    get voiceClient() {
      return voiceClient;
    },
    /** They're talking to him through that device, or were `at` then: a line that only comes back doesn't take his voice from it. */
    took,
    /**
     * The one being talked to, though it didn't say so itself: he was asked to restart through it (restart.js). Not
     * once they've taken up another. @returns {boolean} whether it is
     */
    giveVoice(client) {
      if (!clients.has(client) || [...takenUp].some(([device, at]) => device !== deviceOf(client) && at > usedAt(client))) return voiceClient === client;
      setVoiceClient(client);
      return true;
    },
    /** The mic opens on the client being talked to, now and whenever another claims it. */
    openVoice() {
      voiceWanted = true;
      if (voiceClient) send(voiceClient, { t: 'voice', op: 'open' });
    },
    closeVoice() {
      voiceWanted = false;
      if (voiceClient) send(voiceClient, { t: 'voice', op: 'close' });
    },
    /**
     * His voice, to the client being talked to. False when there's nobody to play it. `made`: a piece that client
     * made and kept (make), played from there; false when it's another's, or gone. `near`: said again after a pause,
     * from the start of the phrase that was this many seconds in (voice/phrase.js), where the client can tell.
     */
    play(id, bytes, type, queued = false, made = undefined, near = 0) {
      if (!voiceClient) return false;
      if (made !== undefined) {
        const keeper = kept.get(made) || played.get(made);
        kept.delete(made);
        played.delete(made);
        if (keeper !== voiceClient) return false;
        if (keeper.keepsPlayed) {
          played.set(made, keeper);
          if (played.size > PLAYED_MOST) played.delete(played.keys().next().value);
        }
        send(voiceClient, { t: 'play', id, made, ...(queued ? { queued: true } : {}), ...(near > 0 ? { near } : {}) });
        return true;
      }
      send(voiceClient, { t: 'play', id, type, bytes: Buffer.from(bytes).toString('base64'), ...(queued ? { queued: true } : {}) });
      return true;
    },
    /** Whether a piece made where it's played can be played (again) from there: by the one being talked to now. */
    keepsMade: (made) => !!voiceClient && (kept.get(made) || played.get(made)) === voiceClient,
    /** Whether the client being talked to can say if they sound finished: a Mac. */
    get turnsHeardThere() {
      return !!voiceClient?.hearsTurns;
    },
    /**
     * Whether what's been said sounds finished, asked of the Mac it was said into: which stretch of what it sent, so no
     * sound goes back. `length`: how much, in samples; `behind`: how much more had come since.
     * @returns {Promise<{score:number, ms:number}|null>}  ms: the asking and all
     */
    hearTurn({ length, behind = 0 }) {
      const client = voiceClient;
      const to = client ? client.micSamples - Math.max(0, behind) : 0;
      if (!client?.hearsTurns || !(to > 0)) return Promise.resolve(null);
      const id = (makes += 1);
      const from = performance.now();
      return new Promise((resolve) => {
        const timer = setTimeout(() => finish(null), TURN_GIVE_UP_MS);
        const finish = (score) => {
          clearTimeout(timer);
          turnsAsked.delete(id);
          resolve(score === null ? null : { score, ms: Math.round(performance.now() - from) });
        };
        turnsAsked.set(id, { client, finish });
        send(client, { t: 'turn', id, from: Math.max(0, to - length), to });
      });
    },
    /** Whether the client being talked to makes his voice itself: a Mac with Kokoro on it, or his iPhone app. */
    get voiceMadeThere() {
      return !!voiceClient?.makesVoice;
    },
    /**
     * The voice he has where he's talked to: his iPhone app makes only Kokoro's (VoiceMaker.swift), and what's made here
     * for it, a piece it couldn't or all of them, is in the same one, or he'd be two men in one answer.
     */
    voiceFor: (voice) => (phoneAppBuild(voiceClient?.agent) ? voiceNamed(voice).id : voice),
    /** Which client that is, for how quickly it makes it (a Mac's and a phone's differ): '' when none does. */
    get voiceMaker() {
      return voiceClient?.makesVoice ? `${voiceClient.role}:${voiceClient.device?.id || voiceClient.id}` : '';
    },
    /**
     * A piece of his voice made by the client being talked to, a Mac with his voice on it, and kept there to play:
     * its id there and how long it lasts, or null (it isn't one, can't, or took too long; the server makes it then).
     * Dropped there if `signal` ends before it's played.
     * @returns {Promise<{made:number, seconds:number}|null>}
     */
    make(text, { signal, tight = false, speed = 1, voice, limitMs = MAKE_MS } = {}) {
      const client = voiceClient;
      if (!client?.makesVoice || client.ws.readyState !== 1 || signal?.aborted) return Promise.resolve(null);
      makes += 1;
      const id = makes;
      const drop = () => {
        if (making.has(id) || kept.has(id)) send(client, { t: 'unmake', id });
        kept.delete(id);
        making.get(id)?.finish(null);
      };
      return new Promise((resolve) => {
        const limit = setTimeout(() => {
          if (making.has(id)) log(`web: ${client.role} #${client.id} took too long to make his voice; made here instead`);
          drop();
        }, limitMs);
        making.set(id, {
          client,
          finish: (reply) => {
            if (!making.has(id)) return;
            making.delete(id);
            clearTimeout(limit);
            const ok = reply?.ok === true && client.ws.readyState === 1 && !signal?.aborted;
            if (ok) kept.set(id, client);
            // A Mac whose voice isn't there (not downloaded) isn't asked again until it connects again.
            else if (reply?.missing && client.makesVoice) {
              client.makesVoice = false;
              log(`web: ${client.role} #${client.id} has no voice of its own now; made here`);
            }
            resolve(ok ? { made: id, seconds: Number(reply.seconds) || 0 } : null);
          }
        });
        signal?.addEventListener('abort', drop, { once: true });
        send(client, { t: 'make', id, text: String(text), ...(voice ? { voice } : {}), ...(tight ? { tight: true } : {}), ...(speed !== 1 ? { speed } : {}) });
      });
    },
    /** Someone's started talking to him: a Mac that makes his voice loads it meanwhile. */
    warmVoice(voice) {
      if (voiceClient?.makesVoice) send(voiceClient, { t: 'warm', ...(voice ? { voice } : {}) });
    },
    stopPlaying() {
      if (voiceClient) send(voiceClient, { t: 'play', stop: true });
    },
    /** A frame for one client, while it's connected: the conversation for a computer's own pill (main.js showConversation). */
    tell(client, frame) {
      if (clients.has(client)) send(client, frame);
    },
    /** To every client of a role ('mac'), or all. */
    broadcast(frame, role = null) {
      for (const client of clients) if (!role || client.role === role) send(client, frame);
    },
    close() {
      clearInterval(beat);
      for (const client of clients) client.ws.terminate();
      sockets.close();
      server.close();
    }
  };
}

/**
 * The voice page's half, for a gateway: what main.js's voice page does with a hidden window, done by the client
 * being talked to. Same shape as createVoicePage (voice-page.js).
 */
export function createRemoteVoicePage(gateway, { log = () => undefined } = {}) {
  let plays = 0;
  /** The sounds playing or queued after it: id → what ends each. */
  const playing = new Map();
  const PLAY_LIMIT_MS = 90000;
  /** One sound over, or with no id every one of them. */
  const finish = (id) => {
    for (const [each, sound] of [...playing]) {
      if (id !== undefined && each !== id) continue;
      clearTimeout(sound.limit);
      playing.delete(each);
      sound.resolve();
    }
  };
  return {
    open: () => gateway.openVoice(),
    close() {
      finish();
      gateway.closeVoice();
    },
    /**
     * `queued`: played as what's playing there ends, with no gap and no round trip between. `made`: a piece the
     * client made and kept (createRemoteVoice), played from there.
     */
    play(bytes, type, { queued = false, made, near = 0, onFrom } = {}) {
      if (!queued) finish();
      plays += 1;
      const id = plays;
      if (!gateway.voiceClient) return Promise.reject(new Error('Nobody’s browser is open to play his voice'));
      let refused = () => undefined;
      const ended = new Promise((resolve, reject) => {
        refused = reject;
        playing.set(id, { resolve, onFrom, limit: setTimeout(() => finish(id), PLAY_LIMIT_MS) });
      });
      // Sent a moment later, after what's being asked meanwhile: the next piece's `make` goes before this one's
      // `play`. A phone's page is held up as its first sound starts (2.5 s in a simulator, 2026-12-08), and a
      // `make` behind that waited too: the server gave up on it and made the piece itself.
      setImmediate(() => {
        if (!playing.has(id)) return;
        if (gateway.play(id, bytes, type, queued, made, near)) return;
        clearTimeout(playing.get(id).limit);
        playing.delete(id);
        refused(new Error('Nobody’s browser is open to play his voice'));
      });
      return ended;
    },
    stop() {
      if (!playing.size) return;
      gateway.stopPlaying();
      finish();
    },
    /** What the client being talked to said: its mic, or a sound that ended. */
    status(report) {
      if (report?.mic) log('web mic:', report.mic);
      // Held for a tap, or played after one (web/shim.js): a phone plays no sound before it's touched.
      if (report?.voice) log('web voice:', report.voice);
      // What the listening orb on his website found to follow (home.js micTone).
      if (report?.orb) log('web orb:', report.orb);
      if (Number.isFinite(report?.from)) playing.get(report.of)?.onFrom?.(report.from);
      if (report?.gone) finish();
      else if (report?.ended !== undefined && playing.has(report.ended)) finish(report.ended);
    }
  };
}

/** Whether they sound finished is no use this late: the turn's long been over (turn.js). */
const TURN_GIVE_UP_MS = 1000;

/**
 * Whether they sound finished (turn.js createTurnSense, `local`), on his server: asked of the Mac they're talking into
 * when it can say. The server's own takes 325 ms, too long to be any use (LATE_MS), and the Mac's 57 with the server
 * 13 ms away (2026-12-25). Talked to through anything else, it's the server's own, for as long as it keeps up.
 * @param {{on?:() => boolean}} [options]  the setting
 */
export function createRemoteTurns(gateway, local, { on = () => true } = {}) {
  let wanted = false;
  const settle = () => local.want(wanted && !gateway.turnsHeardThere);
  return {
    want(listening) {
      wanted = listening === true;
      settle();
    },
    /** The setting changed, the model's arrived, or they're talking through something else now. */
    sync: settle,
    ask(samples, { behind = 0 } = {}) {
      if (!gateway.turnsHeardThere) return local.ask(samples);
      return on() ? gateway.hearTurn({ length: samples.length, behind }) : Promise.resolve(null);
    }
  };
}

/**
 * His voice, for a server's speaker (speaker.js): made by the client being talked to when that's a Mac with his voice
 * on it, and by the server's own (`local`, kokoro.js) otherwise. His server's four cores take about half a second and
 * then 28 to 42 ms a character, against about a tenth of a second and 7 to 10 on an M4 Pro, and the Mac is a round
 * trip of 40 ms or so away: "The speaking is still just a little slow even on the electron app" (2026-11-21).
 * What's made there stays there, and only which piece to play is sent.
 * @param {ReturnType<typeof createWebGateway>} gateway
 * @param {{sound:Function, warm?:Function}} local
 * @param {{voice?:() => string|undefined, now?:() => number}} [options]  `voice`: the one Settings names, on the server
 */
export function createRemoteVoice(gateway, local, { voice = () => undefined, now = Date.now } = {}) {
  return {
    /** Where it's made: how quickly differs (speaker.js keeps each one's timing), a phone's from a Mac's too. */
    get where() {
      return gateway.voiceMadeThere ? `there:${gateway.voiceMaker}` : 'here';
    },
    async sound(text, options = {}) {
      const started = now();
      const his = gateway.voiceFor?.(voice()) ?? voice();
      const made = gateway.voiceMadeThere ? await gateway.make(text, { ...options, voice: his }) : null;
      if (options.signal?.aborted) return null;
      // How long it took, round trip and all: what the speaker cuts the first sentence by.
      if (made) return { made: made.made, bytes: null, type: 'audio/wav', seconds: made.seconds, tookMs: now() - started };
      return local.sound(text, his === voice() ? options : { ...options, voice: his });
    },
    /** Whether what was made there is still there to play again (speaker.js, after a pause). */
    keeps: (made) => !!gateway.keepsMade?.(made),
    warm() {
      local.warm?.();
      gateway.warmVoice(voice());
    }
  };
}

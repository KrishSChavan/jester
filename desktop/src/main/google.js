/**
 * Signing in with Google: one or more of the user's Google accounts (their own Gmail, a school account), each with
 * everything Google's servers for AI assistants offer (google-mcp.js): Gmail, Calendar, Drive, Docs, Sheets,
 * Slides, Tasks, Contacts and Chat. The user, 2026-12-08: "have him have full access to all of my google services
 * when I signin with google".
 *
 * Google has each app that signs people in use a client (an id and a "secret"). Jester has none baked in: each
 * account's comes from the file Google's console gives for it ("Download JSON"), read once and kept sealed. The
 * way to make one is Google's Personal mode (console.cloud.google.com/auth/overview/personal): a client only its
 * maker's own account can sign in to, with no verification, no "unverified app" page and none of the seven-day
 * sign-outs of a client in Testing. So each account has a client of its own, and a friend makes theirs.
 *
 * A client is of one of two kinds, by its file:
 *   web        ("Web application"): Google sends the browser back to an address the client lists. On his server
 *              that's the server's own public address (/google/back, web-gateway.js), so a sign-in started on the
 *              phone or the Mac finishes by itself; on a computer it's http://localhost:8771/google/back, a port
 *              open here only while the answer's waited for.
 *   installed  ("Desktop app"): any port on this computer; on a server, the address the browser lands on is pasted.
 *
 * What a sign-in yields (a refresh token, from which an hour's token at a time) is kept sealed, never logged and
 * never shown to a page: Settings is shown each account's address, what it may do and any problem. Signing out
 * tells Google to forget it, and everything kept of that account's (main.js onForget) is let go.
 */

import crypto from 'node:crypto';
import http from 'node:http';

const AUTH = 'https://accounts.google.com/o/oauth2/v2/auth';
const TOKEN = 'https://oauth2.googleapis.com/token';
const REVOKE = 'https://oauth2.googleapis.com/revoke';
const full = (scope) => `https://www.googleapis.com/auth/${scope}`;

/** The old one, reading mail only (Jester before 2026-12-08). An account signed in with only it signs in again. */
export const READ_ONLY_MAIL = full('gmail.readonly');

/**
 * What's asked for, by service: exactly what Google's Workspace MCP servers list (developers.google.com/workspace/
 * guides/configure-mcp-servers, read 2026-12-08), and who the account is.
 */
export const SCOPES = Object.freeze({
  who: Object.freeze(['openid', full('userinfo.email'), full('userinfo.profile')]),
  gmail: Object.freeze(['gmail.readonly', 'gmail.compose', 'gmail.modify'].map(full)),
  calendar: Object.freeze(['calendar.calendarlist.readonly', 'calendar.events.freebusy', 'calendar.events.readonly', 'calendar.events'].map(full)),
  drive: Object.freeze(['drive.readonly', 'drive.file'].map(full)),
  docs: Object.freeze(['documents.readonly', 'documents'].map(full)),
  sheets: Object.freeze(['spreadsheets.readonly', 'spreadsheets'].map(full)),
  slides: Object.freeze(['presentations.readonly', 'presentations'].map(full)),
  tasks: Object.freeze(['tasks.readonly', 'tasks'].map(full)),
  people: Object.freeze(['contacts.readonly'].map(full)),
  chat: Object.freeze(['chat.spaces.readonly', 'chat.memberships.readonly', 'chat.messages.readonly', 'chat.messages.create', 'chat.users.readstate', 'chat.users.spacesettings'].map(full))
});
/** Every service's, in one asking. */
export const ALL_SCOPES = Object.freeze([...new Set(Object.values(SCOPES).flat())]);
/** The services, in the order they're shown. */
export const SERVICE_NAMES = Object.freeze(['gmail', 'calendar', 'drive', 'docs', 'sheets', 'slides', 'tasks', 'people', 'chat']);

/** How long the browser's given to come back with an answer. */
const SIGN_IN_MS = 5 * 60_000;
const FETCH_MS = 15_000;
/** A token is asked for again this long before it runs out. */
const EARLY_MS = 60_000;
/** Accounts at most: theirs, school, work, and a spare. */
const MOST_ACCOUNTS = 4;
/** The port a web client's computer address uses (it's written into the client, so it can't be any port). */
export const LOCAL_PORT = 8771;
export const BACK_PATH = '/google/back';

const base64url = (bytes) => Buffer.from(bytes).toString('base64url');
const clip = (value, most) => String(value ?? '').replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, most);

/**
 * The client in the file Google's console gives: a Web application's or a Desktop app's.
 * @returns {{id:string, secret:string, type:'web'|'installed', redirects:string[]}}  Throws, in words for Settings.
 */
export function clientIn(text) {
  let json;
  try {
    json = JSON.parse(String(text ?? ''));
  } catch {
    throw new Error('That isn’t the file from Google: it should be the JSON downloaded when the client was made.');
  }
  const type = json?.web ? 'web' : json?.installed ? 'installed' : '';
  const client = json?.web || json?.installed;
  const id = String(client?.client_id ?? '');
  const secret = String(client?.client_secret ?? '');
  if (!type || !/^[\w.-]+\.apps\.googleusercontent\.com$/.test(id) || !secret) throw new Error('That isn’t the file from Google: it should be the JSON downloaded when the client was made.');
  const redirects = (Array.isArray(client.redirect_uris) ? client.redirect_uris : []).map(String).filter((uri) => {
    try {
      const url = new URL(uri);
      return url.protocol === 'https:' || (url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname));
    } catch {
      return false;
    }
  }).slice(0, 10);
  if (type === 'web' && !redirects.length) throw new Error('That client has no “Authorized redirect URI”: add your server’s address ending in /google/back in Google’s console, download the file again, and choose that.');
  return { id, secret, type, redirects };
}

/** Who a sign-in is, from its id token: the address only, read from the token Google handed straight back. */
export function emailIn(idToken) {
  try {
    const payload = JSON.parse(Buffer.from(String(idToken).split('.')[1] || '', 'base64url').toString('utf8'));
    return typeof payload?.email === 'string' && payload.email_verified !== false ? clip(payload.email, 120).toLowerCase() : '';
  } catch {
    return '';
  }
}

/** An account's short name, for Settings and his model: "personal" for a Gmail address, else its organisation's. */
export function labelOf(email) {
  const domain = String(email || '').split('@')[1] || '';
  if (!domain) return 'Google';
  if (/^(?:gmail|googlemail)\.com$/i.test(domain)) return 'personal';
  return domain.split('.').slice(-2, -1)[0] || domain;
}

/** The services a set of granted scopes lets him use: any of a service's scopes, as Google's servers each check. */
export function servicesOf(scopes) {
  const granted = new Set(Array.isArray(scopes) ? scopes : String(scopes || '').split(' '));
  return SERVICE_NAMES.filter((name) => SCOPES[name].some((scope) => granted.has(scope)));
}

const page = (words) => `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Jester</title><body style="font:16px system-ui;background:#08060c;color:#efe9f7;display:grid;place-items:center;min-height:100vh;margin:0;padding:24px;box-sizing:border-box;text-align:center"><p>${words}</p>`;
const escapeHtml = (text) => String(text).replace(/[&<>"']/g, (char) => `&#${char.charCodeAt(0)};`);

/**
 * A port on this computer, open for the one answer. Only a request carrying this asking's `state`, at the path the
 * client gave, is the answer; anything else is told no and the wait goes on.
 * @param {string} state
 * @param {{port?:number, path?:string, finish?:(params:URLSearchParams) => Promise<string>}} [where]
 */
function loopback(state, { port = 0, path = '/', finish = null } = {}) {
  let settle;
  const answered = new Promise((resolve) => (settle = resolve));
  const servers = [];
  const handle = async (request, response) => {
    try {
      const url = new URL(request.url || '/', 'http://127.0.0.1');
      if (url.pathname !== path) return void response.writeHead(404).end();
      if (url.searchParams.get('state') !== state) return void response.writeHead(400).end();
      settle(url.searchParams);
      const words = finish ? await finish(url.searchParams) : 'That’s all Jester needed from your browser. You can close this tab.';
      response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      response.end(page(escapeHtml(words)));
    } catch {
      // Not a request he can read, so not his answer.
      if (!response.headersSent) response.writeHead(400).end();
    }
  };
  // "localhost" may be either: both are listened on, this computer's own and nothing else.
  const hosts = port ? ['127.0.0.1', '::1'] : ['127.0.0.1'];
  return Promise.all(hosts.map((host) => new Promise((resolve) => {
    const server = http.createServer(handle);
    server.once('error', () => resolve(null));
    server.listen(port, host, () => {
      servers.push(server);
      resolve(server);
    });
  }))).then((opened) => {
    const first = opened.find(Boolean);
    if (!first) throw new Error('no port');
    return { port: first.address().port, answered, close: () => servers.forEach((server) => server.close()) };
  });
}

/**
 * @param {object} deps
 * @param {{get:Function, set:Function}} deps.storage  storage.local: the `google` key, sealed
 * @param {(url:string, how?:{landing?:boolean}) => Promise<void>} deps.open  opens the user's browser at Google's page
 * @param {boolean} [deps.server]  running as his server: a web client's answer comes to its public address
 * @param {typeof loopback} [deps.listen]
 */
export function createGoogle({ storage, open, server = false, listen = loopback, fetchImpl = globalThis.fetch, now = Date.now, log = () => undefined, onChange = () => undefined, newId = () => `g${crypto.randomBytes(4).toString('hex')}` }) {
  /**
   * @type {{id:string, client:{id:string, secret:string, type:'web'|'installed', redirects:string[]}|null, refresh:string,
   *   access:string, expiresAt:number, email:string, scopes:string[], problem:string, signedInAt:number}[]}
   */
  let accounts = [];
  /** The sign-in under way: its account, its state, how to call it off, and (web) the answer it waits for. */
  let waiting = null;
  /** How the last sign-in went, for Settings to say: {ok, error, email, at}. */
  let last = null;
  const refreshing = new Map();

  const byId = (id) => accounts.find((account) => account.id === id) || null;
  const signedIn = (account) => !!account?.client && !!account.refresh;
  /**
   * Signed in before 2026-12-08, to read mail only, with a client Google's servers for AI assistants won't take: kept,
   * and shown as needing the new file and a sign-in, but not used.
   */
  const old = (account) => account.scopes.length === 1 && account.scopes[0] === READ_ONLY_MAIL;
  const usable = (account) => signedIn(account) && !old(account);

  async function save() {
    // On disk first: a sign-in that couldn't be kept isn't one he has.
    await storage.set({ google: { version: 2, accounts: accounts.map(({ id, client, refresh, email, scopes, signedInAt, problem }) => ({ id, client, refresh, email, scopes, signedInAt, problem })) } });
    onChange();
  }

  /** Google's told to forget a sign-in; whether or not it answers. */
  const revoke = (refresh) => (refresh ? fetchImpl(REVOKE, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ token: refresh }).toString(), redirect: 'error', signal: AbortSignal.timeout(FETCH_MS) }).catch(() => undefined) : Promise.resolve());

  /** Google's token endpoint. Throws {code}: its own word for what went wrong, or 'unreachable'. */
  async function token(params) {
    let response;
    try {
      response = await fetchImpl(TOKEN, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(params).toString(), redirect: 'error', signal: AbortSignal.timeout(FETCH_MS) });
    } catch {
      throw Object.assign(new Error('Google couldn’t be reached.'), { code: 'unreachable' });
    }
    const json = await response.json().catch(() => ({}));
    if (!response.ok || !json.access_token) throw Object.assign(new Error(`Google refused it (${String(json.error || response.status).slice(0, 40)}).`), { code: String(json.error || 'refused').slice(0, 40) });
    return json;
  }

  /** An hour's token for one account, asked for afresh when the one kept is about to run out. Throws {code:'signin'}. */
  async function access(id, { fresh = false } = {}) {
    const account = byId(id);
    if (!signedIn(account)) throw Object.assign(new Error('Not signed in to that Google account.'), { code: 'signin' });
    if (!fresh && account.access && account.expiresAt - EARLY_MS > now()) return account.access;
    if (!refreshing.has(id)) {
      refreshing.set(id, (async () => {
        try {
          const json = await token({ grant_type: 'refresh_token', refresh_token: account.refresh, client_id: account.client.id, client_secret: account.client.secret });
          account.access = json.access_token;
          account.expiresAt = now() + Number(json.expires_in || 3600) * 1000;
          if (account.problem) {
            account.problem = '';
            await save();
          }
          return account.access;
        } catch (err) {
          // Google's taken the sign-in back: they took his access away, or changed their password (Gmail's rule).
          if (['invalid_grant', 'invalid_client', 'unauthorized_client'].includes(err.code)) {
            log(`google: ${account.label || 'an account'} signed out by Google (${err.code})`);
            Object.assign(account, { refresh: '', access: '', expiresAt: 0, problem: err.code === 'invalid_grant' ? 'signin' : 'client' });
            await save();
            throw Object.assign(new Error('Google wants you to sign in again.'), { code: 'signin', account: id });
          }
          throw err;
        } finally {
          refreshing.delete(id);
        }
      })());
    }
    return refreshing.get(id);
  }

  /**
   * Where Google sends the browser back, for a client and where the sign-in was begun: {redirect, how} where how is
   * 'web' (to his server's own address, answered by landed()), 'local' (a port here), or 'paste' (a server with a
   * Desktop app's client: the address it lands on is pasted).
   */
  function backFor(client, origin) {
    if (client.type === 'installed') return { how: server ? 'paste' : 'local', redirect: '' };
    const https = client.redirects.filter((uri) => uri.startsWith('https://'));
    const local = client.redirects.find((uri) => uri.startsWith('http://'));
    if (server) {
      const mine = origin ? https.find((uri) => new URL(uri).origin === origin) : null;
      if (mine || https[0]) return { how: 'web', redirect: mine || https[0] };
      return null;
    }
    if (local) return { how: 'local', redirect: local };
    return null;
  }

  /** The account's view, for Settings and his model: nothing here is a key. */
  const view = (account) => ({
    id: account.id, email: account.email, label: labelOf(account.email), signedIn: signedIn(account), kind: account.client?.type || '',
    services: usable(account) ? servicesOf(account.scopes) : [], problem: account.problem || (signedIn(account) && old(account) ? 'old' : ''),
    connecting: waiting?.id === account.id
  });

  return {
    async start() {
      const stored = (await storage.get('google')).google;
      if (!stored || typeof stored !== 'object') return;
      const sound = (client) => (client && typeof client.id === 'string' && typeof client.secret === 'string' ? { id: client.id, secret: client.secret, type: client.type === 'web' ? 'web' : 'installed', redirects: Array.isArray(client.redirects) ? client.redirects.map(String) : [] } : null);
      if (stored.version === 2 && Array.isArray(stored.accounts)) {
        accounts = stored.accounts.filter((one) => one && typeof one.id === 'string').slice(0, MOST_ACCOUNTS).map((one) => {
          const client = sound(one.client);
          return { id: one.id, client, refresh: client && typeof one.refresh === 'string' ? one.refresh : '', access: '', expiresAt: 0, email: clip(one.email, 120), scopes: Array.isArray(one.scopes) ? one.scopes.map(String) : [], signedInAt: Number(one.signedInAt) || 0, problem: clip(one.problem, 20) };
        });
        return;
      }
      // Kept before 2026-12-08: one account, a Desktop app's client, reading mail only. Kept as it was, and said to
      // need signing in again for the rest.
      const client = sound(stored.client);
      if (client || stored.refresh) accounts = [{ id: newId(), client, refresh: client && typeof stored.refresh === 'string' ? stored.refresh : '', access: '', expiresAt: 0, email: clip(stored.email, 120), scopes: [READ_ONLY_MAIL], signedInAt: 0, problem: '' }];
    },
    /** For Settings: each account as it stands, and whether a sign-in is open. */
    state() {
      const list = accounts.map(view);
      const first = list.find((account) => account.signedIn && account.problem !== 'old');
      return { accounts: list, connecting: !!waiting, signedIn: !!first, email: first?.email || '', client: accounts.some((account) => !!account.client), ...(last && now() - last.at < 10 * 60_000 ? { last } : {}) };
    },
    /** Signed in to any account he can use. */
    get signedIn() {
      return accounts.some(usable);
    },
    /** The accounts signed in, for what uses them: {id, email, label, services}. */
    accounts() {
      return accounts.filter(usable).map((account) => ({ id: account.id, email: account.email, label: labelOf(account.email), services: servicesOf(account.scopes) }));
    },
    /** Whether an account may use a service. */
    has(id, service) {
      const account = byId(id);
      return usable(account) && servicesOf(account.scopes).includes(service);
    },
    /**
     * The file from Google's console, read: a new account with it, or the account given taking it. Another client than
     * an account had signs that account out.
     * @returns {Promise<{account:string, changed:boolean}>}
     */
    async setClient(text, { account: id = '' } = {}) {
      const client = clientIn(text);
      let account = id ? byId(id) : accounts.find((one) => one.client?.id === client.id) || null;
      if (!account) {
        if (accounts.length >= MOST_ACCOUNTS) throw new Error(`There can be ${MOST_ACCOUNTS} Google accounts at most.`);
        account = { id: newId(), client: null, refresh: '', access: '', expiresAt: 0, email: '', scopes: [], signedInAt: 0, problem: '' };
        accounts.push(account);
      }
      const changed = account.client?.id !== client.id;
      if (changed) {
        if (waiting?.id === account.id) waiting.cancel();
        const old = account.refresh;
        Object.assign(account, { client, refresh: '', access: '', expiresAt: 0, scopes: [], problem: '' });
        revoke(old);
      } else account.client = client;
      await save();
      log(`google: a sign-in client was kept (${client.type === 'web' ? 'web' : 'desktop'})`);
      return { account: account.id, changed };
    },
    /**
     * Signs an account in: their browser opens Google's page, and this waits for its answer.
     * @param {string} id  the account
     * @param {{origin?:string, open?:Function}} [where]  the website's own address, when begun there (a web client's way
     *   back), and how to open Google's page there
     * @returns {Promise<{ok:boolean, email?:string, error?:string, account?:string}>}
     */
    async connect(id, { origin = '', open: opener = null } = {}) {
      const account = byId(id) || (!id && accounts.length === 1 ? accounts[0] : null);
      const client = account?.client;
      if (!client) return { ok: false, error: 'Choose the file from Google first.' };
      if (waiting) return { ok: false, error: 'A sign-in is already open in your browser.' };
      const back = backFor(client, origin);
      if (!back) return { ok: false, error: server ? 'That client has no https address to come back to: in Google’s console, add your server’s address ending in /google/back to its Authorized redirect URIs.' : 'That client has no address on this computer to come back to: in Google’s console, add http://localhost:8771/google/back to its Authorized redirect URIs.' };
      // Taken at once, before anything's waited on: a second click finds it under way.
      let giveUp;
      let timer;
      const gaveUp = new Promise((resolve) => {
        giveUp = () => resolve(null);
        timer = setTimeout(resolve, SIGN_IN_MS, null);
      });
      const verifier = base64url(crypto.randomBytes(32));
      const state = base64url(crypto.randomBytes(16));
      let landedWith;
      const landed = new Promise((resolve) => (landedWith = resolve));
      let finished;
      const outcome = new Promise((resolve) => (finished = resolve));
      waiting = { id: account.id, state, cancel: giveUp, land: landedWith, outcome, how: back.how };
      let port = null;
      onChange();
      const done = (result) => {
        last = { ok: !!result.ok, error: result.error || '', email: result.email || '', at: now() };
        finished(result);
        return result;
      };
      try {
        let redirect = back.redirect;
        let answer = null;
        if (back.how === 'local') {
          const path = redirect ? new URL(redirect).pathname : '/';
          try {
            port = await listen(state, { port: redirect ? Number(new URL(redirect).port) || 80 : 0, path, finish: () => outcome.then((result) => (result.ok ? `Signed in${result.email ? ` as ${result.email}` : ''}. You can close this tab.` : result.error)) });
          } catch {
            return done({ ok: false, error: redirect ? `Couldn’t open port ${new URL(redirect).port} on this computer for Google’s answer: is something else using it?` : 'Couldn’t open a port on this computer for Google’s answer.' });
          }
          if (!redirect) redirect = `http://127.0.0.1:${port.port}`;
        }
        if (back.how === 'paste') {
          port = await listen(state, {});
          redirect = `http://127.0.0.1:${port.port}`;
        }
        const url = `${AUTH}?${new URLSearchParams({ client_id: client.id, redirect_uri: redirect, response_type: 'code', scope: ALL_SCOPES.join(' '), code_challenge: base64url(crypto.createHash('sha256').update(verifier).digest()), code_challenge_method: 'S256', state, access_type: 'offline', prompt: 'consent', ...(account.email ? { login_hint: account.email } : {}) })}`;
        await (opener || open)(url, { landing: back.how === 'paste' });
        answer = await Promise.race([port ? port.answered : landed, gaveUp]);
        if (!answer) return done({ ok: false, error: 'The sign-in wasn’t finished. If Google showed an error about the account, sign in with the account that made this file in Google’s console.' });
        // Only the answer to this asking counts: another page sending the browser here is nobody's sign-in.
        if (answer.get('state') !== state) return done({ ok: false, error: 'That answer wasn’t to this sign-in. Try it again.' });
        if (!answer.get('code')) {
          const why = answer.get('error');
          return done({ ok: false, error: why === 'access_denied' ? 'You didn’t allow it, so nothing was connected.' : why === 'admin_policy_enforced' ? 'That account’s organisation doesn’t let outside apps in: its admin would have to allow it.' : 'Google didn’t sign you in.' });
        }
        const json = await token({ grant_type: 'authorization_code', code: answer.get('code'), client_id: client.id, client_secret: client.secret, code_verifier: verifier, redirect_uri: redirect });
        // The file was changed or forgotten while the browser was open: this sign-in was with the one before.
        if (byId(account.id)?.client?.id !== client.id) {
          revoke(json.refresh_token);
          return done({ ok: false, error: 'Google’s file was changed while you signed in. Try it again.' });
        }
        if (!json.refresh_token) return done({ ok: false, error: 'Google signed you in for an hour only. Try it again.' });
        const scopes = String(json.scope || '').split(' ').filter(Boolean);
        const services = servicesOf(scopes);
        if (!services.length) {
          revoke(json.refresh_token);
          return done({ ok: false, error: 'Nothing was ticked on Google’s page, so there’s nothing he can use. Try again and leave the boxes ticked.' });
        }
        const email = emailIn(json.id_token) || account.email;
        // The same account twice (signed in again from another file): one's enough.
        const twin = accounts.find((one) => one !== account && one.email && one.email === email);
        if (twin) {
          revoke(twin.refresh);
          accounts = accounts.filter((one) => one !== twin);
        }
        const replaced = twin ? { replaced: twin.id } : {};
        // The sign-in it had, with this same file (a changed file's was taken back above, as it changed), is let go
        // and not taken back at Google. Taking a sign-in back there takes back the user's leave for the whole
        // program, the one just given included: signed in again to add Calendar, it said "Signed in", and an hour
        // on, at the first asking for a fresh token, Google had signed him out. (Read so on 2026-12-10, from how
        // Google's own page says taking one back works; not tried against Google.) Google keeps a hundred of a
        // program's sign-ins for an account and drops the oldest itself.
        Object.assign(account, { refresh: json.refresh_token, access: json.access_token, expiresAt: now() + Number(json.expires_in || 3600) * 1000, email, scopes, signedInAt: now(), problem: '' });
        await save();
        log(`google: signed in (${labelOf(email)}; ${services.join(', ')})`);
        return done({ ok: true, email, account: account.id, services, ...replaced });
      } catch (err) {
        log('google: the sign-in failed:', err.code || 'error');
        return done({ ok: false, error: err.code ? err.message || 'Google didn’t sign you in.' : 'Google didn’t sign you in.' });
      } finally {
        clearTimeout(timer);
        if (waiting?.state === state) waiting = null;
        port?.close();
        onChange();
      }
    },
    /**
     * A web client's answer, come to his server's own address (web-gateway.js /google/back): handed to the sign-in
     * waiting for it, and the words for the browser's tab once it's done. Only that sign-in's own `state` counts.
     * @returns {Promise<{status:number, html:string}>}
     */
    async landed(params) {
      const state = params?.get?.('state') || '';
      if (!waiting || waiting.how !== 'web' || !state || state !== waiting.state) return { status: 400, html: page('That sign-in isn’t one Jester is waiting for. Start it again from Settings › Google.') };
      waiting.land(params);
      const result = await Promise.race([waiting.outcome, new Promise((resolve) => setTimeout(resolve, 20_000, null))]);
      const words = !result ? 'Jester is finishing the sign-in. You can close this tab.' : result.ok ? `Signed in${result.email ? ` as ${result.email}` : ''}. You can close this tab.` : result.error;
      return { status: 200, html: page(escapeHtml(words)) };
    },
    /** A sign-in that's waiting is called off. */
    cancel() {
      waiting?.cancel();
    },
    /** An hour's token for an account (google-mcp.js), renewed when it's about to run out. Throws {code:'signin'}. */
    token: (id) => access(id),
    /** A token Google turned down, asked for afresh once (a 401). */
    renew: (id) => access(id, { fresh: true }),
    /** Signs one account out: Google's told to forget it, and it's forgotten here whether or not Google answered. */
    async signOut(id) {
      const account = byId(id);
      if (!account) return;
      if (waiting?.id === id) waiting.cancel();
      const refresh = account.refresh;
      Object.assign(account, { refresh: '', access: '', expiresAt: 0, scopes: [], problem: '' });
      await save();
      await revoke(refresh);
      log('google: signed out');
    },
    /** The account gone altogether, its file with it. */
    async forget(id) {
      await this.signOut(id);
      accounts = accounts.filter((account) => account.id !== id);
      await save();
    }
  };
}

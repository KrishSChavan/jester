/**
 * Claude, for Hermes, through Jester. Hermes (hermes.js) thinks with a model, and the user, 2026-12-10, chose
 * "Claude, your existing key". Their key is Jester's to hold: sealed on disk, and never handed to another program.
 * So Hermes is given this door as its Anthropic address, with a token of its own for a key, and each request it
 * makes is passed on to Anthropic here with the real key put on it.
 *
 * Being in the way, Jester also knows what Hermes spends, as it happens: every reply's tokens are counted into his
 * own ledger (spend.js), and past the day's limit for big jobs the door stops answering, which ends the job with
 * the reason. That limit holds whatever Hermes's own counters say. The user was told "long Hermes tasks can use far
 * more credits than a normal Jester request", and promised a guard.
 *
 * Only this machine can reach it (127.0.0.1), only with the token, and only for the three things a Claude client
 * asks: messages, counting tokens, and the list of models.
 */

import http from 'node:http';
import crypto from 'node:crypto';

const ANTHROPIC_VERSION = '2023-06-01';
/** A request's body: tool results can carry pictures. */
const MOST_BYTES = 40 * 1024 * 1024;
const ALLOWED = [
  { method: 'POST', path: /^\/v1\/messages(?:\/count_tokens)?$/ },
  { method: 'GET', path: /^\/v1\/models(?:\/[\w.:-]+)?$/ }
];
/** Headers of Hermes's request that Anthropic is given: the rest stay here. */
const PASSED = ['anthropic-version', 'anthropic-beta', 'content-type', 'accept'];

/** An error as Anthropic words one, so a Claude client reads it as it would theirs. */
const errorBody = (type, message) => JSON.stringify({ type: 'error', error: { type, message } });

const same = (a, b) => {
  const left = Buffer.from(String(a));
  const right = Buffer.from(String(b));
  return left.length === right.length && crypto.timingSafeEqual(left, right);
};

/**
 * What a reply used, read as it streams by: `message_start` carries what went in (and what was read from or written
 * to the cache), each `message_delta` what's come out so far.
 */
export function usageMeter() {
  const usage = {};
  let pending = '';
  const take = (event) => {
    const from = event?.type === 'message_start' ? event.message?.usage : event?.type === 'message_delta' ? event.usage : event?.usage;
    if (!from || typeof from !== 'object') return;
    for (const [name, value] of Object.entries(from)) if (typeof value === 'number' || (value && typeof value === 'object')) usage[name] = value;
  };
  return {
    /** A piece of a streamed reply. */
    stream(text) {
      pending += text;
      const lines = pending.split('\n');
      pending = lines.pop();
      for (const line of lines) {
        if (!line.startsWith('data:')) continue;
        try {
          take(JSON.parse(line.slice(5)));
        } catch {
          // Not an event of its own: nothing to count.
        }
      }
    },
    /** A reply that came whole. */
    whole(text) {
      try {
        take(JSON.parse(text));
      } catch {
        // An error page, or nothing: nothing was used.
      }
    },
    get usage() {
      return Object.keys(usage).length ? { ...usage } : null;
    }
  };
}

/**
 * @param {object} deps
 * @param {string} deps.token  what Hermes sends as its key
 * @param {() => Promise<{key:string, baseUrl?:string}|null>} deps.claude  the user's own Claude key, as saved in Settings › Models
 * @param {(used:{model:string, usage:object}) => void} [deps.onUsed]  a reply's tokens, for the ledger
 * @param {() => {ok:boolean, why?:string}|Promise<{ok:boolean, why?:string}>} [deps.allowed]  whether there's leave to spend more now
 * @param {typeof fetch} [deps.fetch]
 * @param {(...parts:any[]) => void} [deps.log]
 */
export function createModelDoor({ token, claude, onUsed = () => undefined, allowed = () => ({ ok: true }), fetch: fetcher = globalThis.fetch, log = () => undefined }) {
  let server = null;

  async function handle(request, response) {
    const answer = (status, type, message) => {
      response.writeHead(status, { 'Content-Type': 'application/json' });
      response.end(errorBody(type, message));
    };
    const given = String(request.headers['x-api-key'] || '') || String(request.headers.authorization || '').replace(/^Bearer\s+/i, '');
    if (!token || !given || !same(given, token)) return answer(401, 'authentication_error', 'That key isn’t this door’s.');
    const url = new URL(request.url, 'http://127.0.0.1');
    if (!ALLOWED.some((one) => one.method === request.method && one.path.test(url.pathname))) return answer(404, 'not_found_error', 'Nothing here by that name.');

    const chunks = [];
    let size = 0;
    for await (const chunk of request) {
      size += chunk.length;
      if (size > MOST_BYTES) return answer(413, 'request_too_large', 'That request is too large.');
      chunks.push(chunk);
    }
    const body = Buffer.concat(chunks);
    const messages = request.method === 'POST' && url.pathname === '/v1/messages';
    let model = '';
    if (messages) {
      try {
        model = String(JSON.parse(body.toString('utf8')).model || '');
      } catch {
        return answer(400, 'invalid_request_error', 'The request wasn’t JSON.');
      }
      // Past the day's limit: refused as a rule of the user's, which a client doesn't try again.
      const leave = await allowed();
      if (!leave?.ok) {
        log('door: a request refused:', leave?.why || 'no leave to spend');
        return answer(403, 'permission_error', leave?.why || 'Jester’s limit for big jobs is used up for today.');
      }
    }
    const mine = await claude().catch(() => null);
    if (!mine?.key) return answer(401, 'authentication_error', 'Jester has no Claude key saved (Settings › Models).');

    const headers = { 'x-api-key': mine.key, 'anthropic-version': ANTHROPIC_VERSION };
    for (const name of PASSED) if (request.headers[name]) headers[name] = String(request.headers[name]);
    const gone = new AbortController();
    response.on('close', () => !response.writableEnded && gone.abort());
    let reply;
    try {
      reply = await fetcher(`${String(mine.baseUrl || 'https://api.anthropic.com/v1').replace(/\/v1\/?$/, '')}${url.pathname}${url.search}`, {
        method: request.method, headers, ...(request.method === 'POST' ? { body } : {}), signal: gone.signal, redirect: 'error'
      });
    } catch (err) {
      if (gone.signal.aborted) return undefined;
      log('door: Anthropic couldn’t be reached:', err.message);
      return answer(502, 'api_error', 'Anthropic couldn’t be reached.');
    }
    const kind = String(reply.headers.get('content-type') || 'application/json');
    const passed = { 'Content-Type': kind };
    for (const name of ['retry-after', 'request-id', 'anthropic-ratelimit-requests-remaining', 'anthropic-ratelimit-tokens-remaining']) {
      const value = reply.headers.get(name);
      if (value) passed[name] = value;
    }
    response.writeHead(reply.status, passed);
    const meter = usageMeter();
    const streamed = kind.includes('text/event-stream');
    const decoder = new TextDecoder();
    let whole = '';
    try {
      if (reply.body) {
        for await (const chunk of reply.body) {
          response.write(chunk);
          if (!messages || !reply.ok) continue;
          const text = decoder.decode(chunk, { stream: true });
          if (streamed) meter.stream(text);
          else whole += text;
        }
      }
    } catch (err) {
      if (!gone.signal.aborted) log('door: a reply stopped part-way:', err.message);
    }
    response.end();
    if (!streamed && whole) meter.whole(whole);
    // Counted even when it stopped part-way: what came was paid for.
    if (messages && meter.usage) {
      try {
        onUsed({ model, usage: meter.usage });
      } catch (err) {
        log('door: couldn’t count what a reply used:', err.message);
      }
    }
    return undefined;
  }

  return {
    get port() {
      return server?.address()?.port || 0;
    },
    /** Opens it on this machine alone. Resolves to the port, or 0 when it couldn't be opened. */
    start(port = 0) {
      if (server) return Promise.resolve(this.port);
      return new Promise((resolve) => {
        const made = http.createServer((request, response) => {
          handle(request, response).catch((err) => {
            log('door: a request failed:', err.message);
            if (!response.headersSent) response.writeHead(500, { 'Content-Type': 'application/json' });
            response.end(errorBody('api_error', 'Jester’s door failed.'));
          });
        });
        made.once('error', (err) => {
          log('door: couldn’t be opened:', err.message);
          resolve(0);
        });
        made.listen(port, '127.0.0.1', () => {
          server = made;
          resolve(made.address().port);
        });
      });
    },
    stop() {
      const was = server;
      server = null;
      if (!was) return Promise.resolve();
      was.closeAllConnections?.();
      return new Promise((resolve) => was.close(() => resolve()));
    }
  };
}

/**
 * What big jobs have spent today, against the day's limit. Kept in memory with the day it's for: a restart forgets
 * the day so far, which errs toward letting a job go on, and the month's real figure is in the ledger (spend.js).
 * @param {{limit:() => number, cost:(used:{model:string, usage:object}) => number|null, now?:() => number}} deps
 *   limit: dollars a day, 0 for none; cost: what a reply cost, or null for a model with no price known
 */
export function createDayBudget({ limit, cost, now = Date.now }) {
  let day = '';
  let usd = 0;
  const today = () => new Date(now()).toDateString();
  const roll = () => {
    if (day !== today()) {
      day = today();
      usd = 0;
    }
  };
  return {
    /** A reply's cost, counted. One with no price known counts as nothing: the limit can't judge it. */
    spent(used) {
      roll();
      usd += Math.max(0, Number(cost(used)) || 0);
    },
    get today() {
      roll();
      return usd;
    },
    allowed() {
      roll();
      const most = Number(limit()) || 0;
      return most > 0 && usd >= most
        ? { ok: false, why: `Jester’s limit for big jobs is used up for today ($${most.toFixed(2)}). It can be raised in his Settings › Models.` }
        : { ok: true };
    }
  };
}

/**
 * Hermes Agent's door: the HTTP API its gateway serves on this machine. Hermes is Nous Research's open-source agent
 * (github.com/NousResearch/hermes-agent, MIT), made for long jobs: it plans, works through many steps, hands parts
 * to helpers of its own, and writes itself a skill when something works. The user, 2026-12-10: "integrate hermes
 * agent into jester to make him better at performing all tasks", as his helper for the big ones: Jester stays who
 * they talk to, and hands Hermes what's long or hard (hermes-jobs.js), which works with Jester's own tools over MCP
 * (mcp/server.js) and Jester's own memory.
 *
 * What's spoken here is its Runs API, read from its documentation and its source at v1.0.0 (2026-12-10:
 * user-guide/features/api-server, gateway/platforms/api_server_runs.py):
 *
 *   POST /v1/runs {input, session_id?, instructions?}      → 202 {run_id, status}
 *   GET  /v1/runs/{id}                                      → {status, output, error, usage, pending_controls?}
 *   GET  /v1/runs/{id}/events        (Server-Sent Events)   each `data:` a JSON object {event, run_id, seq, …}:
 *        tool.started {tool, preview} · tool.completed {tool, duration, error} · message.delta {delta}
 *        approval.request {command, description, choices, request_id?|prompt_id?, execution_generation?}
 *        subagent.start · subagent.complete · run.completed {output, usage, runtime}
 *        run.failed {error, output?} · run.cancelled · run.interrupted
 *        `Last-Event-ID` (or ?last_seq=) picks a dropped stream up where it was; `: keepalive` every 10 s
 *   POST /v1/runs/{id}/approval {choice: once|session|always|deny, request_id?, execution_generation?}
 *   POST /v1/runs/{id}/steer {input}    words added to a run at work, taken at its next step
 *   POST /v1/runs/{id}/stop
 *   GET  /health · GET /v1/skills · GET /api/jobs
 *
 * Every call carries the key Jester started it with (hermes-host.js): the door is this machine's own (127.0.0.1),
 * and still closed to anything on it that doesn't hold the key.
 *
 * Pure but for the fetch it's given.
 */

/** How a run can have ended. `lost` is this file's own: Hermes no longer knows it, or can't be reached to ask. */
const ENDED = new Set(['completed', 'failed', 'cancelled', 'interrupted']);
export const runEnded = (status) => ENDED.has(String(status));

/** Each call's own patience: its door is local, so a slow answer is a stuck one. */
const CALL_MS = 15_000;
/** A stream that won't open, or keeps closing with the run still going, is tried this many times in a row. */
const MOST_MISSES = 6;

/**
 * @param {object} deps
 * @param {string|(() => string)} deps.base  its address, "http://127.0.0.1:8642"
 * @param {string|(() => string)} deps.key  API_SERVER_KEY
 * @param {typeof fetch} [deps.fetch]
 * @param {(ms:number) => Promise<void>} [deps.wait]
 * @param {(...parts:any[]) => void} [deps.log]
 */
export function createHermesClient({ base, key, fetch: fetcher = globalThis.fetch, wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms)), log = () => undefined }) {
  const address = () => String(typeof base === 'function' ? base() : base || '').replace(/\/+$/, '');
  const secret = () => String(typeof key === 'function' ? key() : key || '');
  const run = (id) => `/v1/runs/${encodeURIComponent(String(id))}`;

  async function call(method, path, { body, signal, timeoutMs = CALL_MS, headers = {} } = {}) {
    if (!address()) throw Object.assign(new Error('Hermes isn’t running.'), { code: 'not_running' });
    const stop = AbortSignal.any([...(signal ? [signal] : []), AbortSignal.timeout(timeoutMs)]);
    const response = await fetcher(`${address()}${path}`, {
      method,
      headers: { Authorization: `Bearer ${secret()}`, ...(body === undefined ? {} : { 'Content-Type': 'application/json' }), ...headers },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      signal: stop,
      redirect: 'error'
    });
    let data = null;
    try {
      data = await response.json();
    } catch {
      data = null;
    }
    if (!response.ok) {
      const error = data?.error && typeof data.error === 'object' ? data.error : {};
      throw Object.assign(new Error(String(error.message || data?.message || `Hermes answered ${response.status}`).slice(0, 300)), { status: response.status, code: String(error.code || '') });
    }
    return data && typeof data === 'object' ? data : {};
  }

  /** A run's events from after `after`, each as Hermes sends it, until its stream closes. */
  async function* stream(id, { after = -1, signal } = {}) {
    const response = await fetcher(`${address()}${run(id)}/events${after >= 0 ? `?last_seq=${after}` : ''}`, {
      headers: { Authorization: `Bearer ${secret()}`, Accept: 'text/event-stream', ...(after >= 0 ? { 'Last-Event-ID': String(after) } : {}) },
      signal,
      redirect: 'error'
    });
    if (!response.ok || !response.body) {
      await response.body?.cancel?.().catch(() => undefined);
      throw Object.assign(new Error(`Hermes answered ${response.status} for a run’s events`), { status: response.status });
    }
    const decoder = new TextDecoder();
    let pending = '';
    for await (const chunk of response.body) {
      pending += decoder.decode(chunk, { stream: true });
      for (;;) {
        const cut = /\r?\n\r?\n/.exec(pending);
        if (!cut) break;
        const frame = pending.slice(0, cut.index);
        pending = pending.slice(cut.index + cut[0].length);
        // A frame of comments alone (": keepalive") has no data: nothing to hand on.
        const data = frame.split(/\r?\n/).filter((line) => line.startsWith('data:')).map((line) => line.slice(5).replace(/^ /, '')).join('\n');
        if (!data) continue;
        try {
          const event = JSON.parse(data);
          if (event && typeof event === 'object') yield event;
        } catch {
          log('hermes: an event that wasn’t JSON was let go');
        }
      }
    }
  }

  /** How a run stands, as its ending is told: {status, output, error, usage, …}. */
  const ending = (status, fields = {}) => ({ ...fields, status, output: String(fields.output ?? ''), error: String(fields.error ?? '') });

  return {
    /** Whether its door answers: it's up, whoever asks. */
    async healthy({ timeoutMs = 2500 } = {}) {
      try {
        if (!address()) return false;
        const response = await fetcher(`${address()}/health`, { signal: AbortSignal.timeout(timeoutMs), redirect: 'error' });
        const data = await response.json().catch(() => null);
        return response.ok && data?.status === 'ok';
      } catch {
        return false;
      }
    },

    /**
     * A run begun.
     * @param {{input:string, session?:string, instructions?:string, once?:string, model?:string, provider?:string}} job
     *   session: runs in the same one share what was said in it; once: a name for this beginning, so asking twice
     *   starts it once; model, provider: what it thinks with for this run, when it isn't Hermes's own default
     * @returns {Promise<{id:string}>}
     */
    async start({ input, session = '', instructions = '', once = '', model = '', provider = '' }, { signal } = {}) {
      const data = await call('POST', '/v1/runs', {
        body: { input: String(input), ...(session ? { session_id: session } : {}), ...(instructions ? { instructions } : {}), ...(model ? { model, ...(provider ? { provider } : {}) } : {}) },
        ...(once ? { headers: { 'Idempotency-Key': once } } : {}),
        signal
      });
      const id = String(data.run_id || '');
      if (!id) throw new Error('Hermes started nothing: it gave no run.');
      return { id };
    },

    status: (id, options) => call('GET', run(id), options),
    stop: (id) => call('POST', `${run(id)}/stop`, { body: {} }),
    /** Words added to a run at work: taken at its next step. False when it's past taking them. */
    async steer(id, text) {
      try {
        const data = await call('POST', `${run(id)}/steer`, { body: { input: String(text) } });
        return data.accepted !== false;
      } catch (err) {
        if (err.status === 409) return false;
        throw err;
      }
    },

    /**
     * A run's request for an OK, answered. Hermes takes the bare choice, or (run by its "session authority") only
     * with the request's own id and generation: what the event carried is sent, and when that's refused as
     * unidentified, what the run itself says is pending.
     * @param {'once'|'session'|'always'|'deny'} choice
     * @param {{request_id?:string, prompt_id?:string, execution_generation?:number}} [asked]  the approval.request event
     */
    async approve(id, choice, asked = {}) {
      const named = (from) => {
        const request = String(from?.request_id || from?.prompt_id || '');
        return { ...(request ? { request_id: request } : {}), ...(Number.isInteger(from?.execution_generation) ? { execution_generation: from.execution_generation } : {}) };
      };
      try {
        return await call('POST', `${run(id)}/approval`, { body: { choice, ...named(asked) } });
      } catch (err) {
        if (![400, 409].includes(err.status)) throw err;
        const now = await call('GET', run(id));
        const pending = (Array.isArray(now.pending_controls) ? now.pending_controls : []).find((prompt) => prompt?.kind === 'approval');
        if (!pending) throw err;
        return call('POST', `${run(id)}/approval`, { body: { choice, ...named({ ...pending, execution_generation: pending.execution_generation ?? now.execution_generation }) } });
      }
    },

    /**
     * A run followed to its end, through dropped connections: each event handed to `on` in order, and how it ended,
     * {status: completed|failed|cancelled|interrupted|lost, output, error, usage?, runtime?}.
     * @param {(event:object) => void|Promise<void>} on
     * @param {{signal?:AbortSignal, after?:number}} [options]  after: the last event already seen (its `seq`)
     */
    async follow(id, on, { signal, after = -1 } = {}) {
      let seen = after;
      let misses = 0;
      for (;;) {
        try {
          for await (const event of stream(id, { after: seen, signal })) {
            misses = 0;
            if (Number.isInteger(event.seq)) seen = event.seq;
            const name = String(event.event || '');
            if (name.startsWith('run.') && runEnded(name.slice(4))) return ending(name.slice(4), event);
            try {
              await on(event);
            } catch (err) {
              log('hermes: an event couldn’t be taken:', err.message);
            }
          }
        } catch (err) {
          if (signal?.aborted) throw err;
          misses += 1;
          log('hermes: a run’s events stopped coming:', err.message);
        }
        // Closed with no ending in it (a slow reader dropped, the connection gone): how it stands is asked.
        try {
          const now = await call('GET', run(id), { signal });
          if (runEnded(now.status)) return ending(now.status, now);
        } catch (err) {
          if (signal?.aborted) throw err;
          if (err.status === 404) return ending('lost', { error: 'Hermes no longer knows this job.' });
          misses += 1;
        }
        if (misses > MOST_MISSES) return ending('lost', { error: 'Hermes stopped answering.' });
        await wait(Math.min(400 * 2 ** misses, 8000));
      }
    },

    /** The skills it has, each {name, description, category}. */
    async skills() {
      const data = await call('GET', '/v1/skills');
      return (Array.isArray(data) ? data : Array.isArray(data.skills) ? data.skills : Array.isArray(data.data) ? data.data : []).filter((skill) => skill && typeof skill.name === 'string');
    },
    /** Its own scheduled jobs. */
    async scheduled() {
      const data = await call('GET', '/api/jobs');
      return (Array.isArray(data) ? data : Array.isArray(data.jobs) ? data.jobs : []).filter((job) => job && typeof job === 'object');
    }
  };
}

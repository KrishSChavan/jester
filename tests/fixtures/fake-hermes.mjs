/**
 * A stand-in for Hermes Agent's API server, for tests: it speaks the Runs API as Hermes's own source does at v1.0.0
 * (gateway/platforms/api_server_runs.py, read 2026-12-10), as far as Jester uses it (desktop/src/main/hermes.js).
 *
 *   POST /v1/runs                     → 202 {run_id, status: "started"}; an Idempotency-Key seen before gives the same run
 *   GET  /v1/runs/{id}                → {object: "hermes.run", run_id, status, output, error, usage, pending_controls}
 *   GET  /v1/runs/{id}/events         SSE: ": open", then each event as "id: <seq>\ndata: {…, seq}", with what was
 *                                     missed replayed after Last-Event-ID / ?last_seq=, ": stream closed" at the end
 *   POST /v1/runs/{id}/approval       {choice, request_id?, execution_generation?}; with `authority` on, only with
 *                                     the pending request's own id and generation (409 otherwise), as its
 *                                     "session authority" asks
 *   POST /v1/runs/{id}/steer · /stop
 *   GET  /health · /v1/skills · /api/jobs
 *
 * A test drives a run by hand: `push(id, 'tool.started', {tool})`, `end(id, 'completed', {output})`, `drop(id)` to
 * cut the streams open on it.
 */

import http from 'node:http';

export async function startFakeHermes({ key = 'test-key-0123456789abcdef', authority = false, skills = [], scheduled = [] } = {}) {
  /** @type {Map<string, any>} */
  const runs = new Map();
  const byOnce = new Map();
  const seen = { started: [], approvals: [], steers: [], stops: [], streams: [] };
  let serial = 0;
  let up = true;

  const frame = (seq, event) => `id: ${seq}\ndata: ${JSON.stringify({ ...event, seq })}\n\n`;

  function push(id, name, fields = {}) {
    const run = runs.get(id);
    if (!run || run.closed) return;
    const event = { event: name, run_id: id, timestamp: Date.now() / 1000, ...fields };
    const seq = run.events.length;
    run.events.push(event);
    if (name === 'approval.request') {
      run.status = 'waiting_for_approval';
      run.pending = { kind: 'approval', prompt_id: fields.prompt_id || fields.request_id || `prompt-${seq}`, execution_generation: run.generation };
    }
    for (const response of run.open) response.write(frame(seq, event));
  }

  function end(id, status, fields = {}) {
    const run = runs.get(id);
    if (!run || run.closed) return;
    run.status = status;
    Object.assign(run, { output: fields.output ?? run.output, error: fields.error ?? run.error, usage: fields.usage ?? run.usage });
    push(id, `run.${status}`, fields);
    run.closed = true;
    for (const response of run.open) response.end(': stream closed\n\n');
    run.open.clear();
  }

  const server = http.createServer(async (request, response) => {
    const url = new URL(request.url, 'http://127.0.0.1');
    const json = (status, body) => {
      response.writeHead(status, { 'Content-Type': 'application/json' });
      response.end(JSON.stringify(body));
    };
    const refuse = (status, code, message) => json(status, { error: { message, type: 'invalid_request_error', code } });
    if (url.pathname === '/health') return up ? json(200, { status: 'ok' }) : json(503, { status: 'down' });
    if (request.headers.authorization !== `Bearer ${key}`) return refuse(401, 'invalid_api_key', 'Invalid API key');
    let body = {};
    if (request.method === 'POST') {
      let text = '';
      for await (const chunk of request) text += chunk;
      try {
        body = text ? JSON.parse(text) : {};
      } catch {
        return refuse(400, '', 'Invalid JSON');
      }
    }
    if (request.method === 'GET' && url.pathname === '/v1/skills') return json(200, skills);
    if (request.method === 'GET' && url.pathname === '/api/jobs') return json(200, { jobs: scheduled });
    if (request.method === 'POST' && url.pathname === '/v1/runs') {
      if (typeof body.input !== 'string' || !body.input.trim()) return refuse(400, 'invalid_input', 'Missing input');
      const once = String(request.headers['idempotency-key'] || '');
      if (once && byOnce.has(once)) {
        response.writeHead(202, { 'Content-Type': 'application/json', 'Idempotency-Replayed': 'true' });
        return response.end(JSON.stringify({ run_id: byOnce.get(once), status: 'started' }));
      }
      const id = `run_${(serial += 1).toString(16).padStart(6, '0')}`;
      runs.set(id, { id, status: 'running', events: [], open: new Set(), output: '', error: '', usage: {}, pending: null, generation: 3, closed: false, body });
      if (once) byOnce.set(once, id);
      seen.started.push({ id, body, once });
      return json(202, { run_id: id, status: 'started' });
    }
    const match = /^\/v1\/runs\/([^/]+)(?:\/(events|approval|steer|stop))?$/.exec(url.pathname);
    const run = match ? runs.get(decodeURIComponent(match[1])) : null;
    if (!match) return refuse(404, 'not_found', 'Not found');
    if (!run) return refuse(404, 'run_not_found', `Run not found: ${match[1]}`);
    const [, , part] = match;
    if (!part && request.method === 'GET') {
      return json(200, { object: 'hermes.run', run_id: run.id, status: run.status, session_id: run.body.session_id || run.id, output: run.output, ...(run.error ? { error: run.error } : {}), usage: run.usage, execution_generation: run.generation, pending_controls: run.pending ? [run.pending] : [] });
    }
    if (part === 'events' && request.method === 'GET') {
      const raw = request.headers['last-event-id'] ?? url.searchParams.get('last_seq');
      const last = raw === null || raw === undefined ? -1 : Math.max(-1, Number(raw) | 0);
      seen.streams.push({ id: run.id, after: last });
      response.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' });
      response.write(': open\n\n');
      run.events.forEach((event, seq) => seq > last && response.write(frame(seq, event)));
      if (run.closed) return response.end(': stream closed\n\n');
      response.write(': keepalive\n\n');
      run.open.add(response);
      response.on('close', () => run.open.delete(response));
      return undefined;
    }
    if (part === 'approval' && request.method === 'POST') {
      if (!run.pending) return refuse(409, 'approval_not_pending', `Run has no pending approval: ${run.id}`);
      if (!['once', 'session', 'always', 'deny'].includes(body.choice)) return refuse(400, 'invalid_approval_choice', 'Invalid approval choice');
      if (authority && (body.request_id !== run.pending.prompt_id || body.execution_generation !== run.pending.execution_generation)) return refuse(409, 'stale_generation', 'Canonical controls need the exact prompt identity');
      seen.approvals.push({ id: run.id, body });
      run.pending = null;
      run.status = 'running';
      push(run.id, 'approval.responded', { choice: body.choice, resolved: 1 });
      return json(200, { object: 'hermes.run.approval_response', run_id: run.id, choice: body.choice, resolved: 1 });
    }
    if (part === 'steer' && request.method === 'POST') {
      if (run.closed || run.status !== 'running') return refuse(409, 'run_not_accepting_steer', 'Run is not currently accepting steer input');
      seen.steers.push({ id: run.id, text: String(body.input || body.message || body.text || '') });
      return json(200, { object: 'hermes.run.steer', run_id: run.id, accepted: true });
    }
    if (part === 'stop' && request.method === 'POST') {
      if (run.closed) return refuse(409, 'run_not_active', 'Run is over');
      seen.stops.push(run.id);
      run.status = 'stopping';
      setTimeout(() => end(run.id, 'cancelled', { completed: false, partial: false, interrupted: true }), 20);
      return json(200, { status: 'stopping' });
    }
    return refuse(405, '', 'Method not allowed');
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));

  return {
    key,
    base: `http://127.0.0.1:${server.address().port}`,
    runs,
    seen,
    push,
    end,
    /** The streams open on a run, cut: as a connection that went. */
    drop(id) {
      const run = runs.get(id);
      for (const response of [...(run?.open || [])]) {
        // Gone at once: what's pushed next was never sent down it.
        run.open.delete(response);
        response.destroy();
      }
    },
    /** Forgotten, as after its own restart: asked about, it says it has no such run. */
    forget: (id) => runs.delete(id),
    set up(value) {
      up = !!value;
    },
    async close() {
      for (const run of runs.values()) for (const response of run.open) response.destroy();
      server.closeAllConnections?.();
      await new Promise((resolve) => server.close(resolve));
    }
  };
}

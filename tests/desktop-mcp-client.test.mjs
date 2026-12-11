/**
 * Jester as an MCP client (2026-12-08): another server's tools, used by him, over its program (stdio) or its web
 * address (Streamable HTTP), in either era of the protocol: modern (2026-07-28, `_meta` on every request, no
 * handshake) or legacy (`initialize` first). Pretend servers here, written to the spec as read that day.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { createMcpClient, errorWords, headerParams, headerValue, MODERN, resultText } from '../desktop/src/main/mcp/client.js';

const META = 'io.modelcontextprotocol/';

/** A pretend server as a program: `modern`, `legacy` (no server/discover), or `silent` (says nothing to it). */
const PROGRAM = String.raw`
const mode = process.argv[2];
let initialized = false;
let buffer = '';
const send = (message) => process.stdout.write(JSON.stringify(message) + '\n');
const tools = [{ name: 'lights_off', description: 'Turn the lights off in a room', inputSchema: { type: 'object', properties: { room: { type: 'string' } }, required: ['room'] }, annotations: { readOnlyHint: false } }];
process.stdin.setEncoding('utf8');
process.stdin.on('data', (chunk) => {
  buffer += chunk;
  let at;
  while ((at = buffer.indexOf('\n')) >= 0) {
    const line = buffer.slice(0, at);
    buffer = buffer.slice(at + 1);
    if (!line.trim()) continue;
    const message = JSON.parse(line);
    if (message.method === 'notifications/cancelled') { process.stderr.write('cancelled ' + message.params.requestId + '\n'); continue; }
    if (message.id === undefined) { if (message.method === 'notifications/initialized') initialized = true; continue; }
    if (message.result !== undefined || message.error !== undefined) { send({ jsonrpc: '2.0', method: 'notifications/message', params: { answered: message.error ? message.error.code : 'ok' } }); continue; }
    const meta = message.params && message.params._meta;
    if (mode === 'modern') {
      if (!meta || meta['${META}protocolVersion'] !== '${MODERN}' || !meta['${META}clientCapabilities']) { send({ jsonrpc: '2.0', id: message.id, error: { code: -32602, message: 'Invalid params: _meta' } }); continue; }
      if (message.method === 'server/discover') send({ jsonrpc: '2.0', id: message.id, result: { resultType: 'complete', supportedVersions: ['${MODERN}'], capabilities: { tools: {} }, instructions: 'The lights.' } });
      else if (message.method === 'tools/list') send({ jsonrpc: '2.0', id: message.id, result: { resultType: 'complete', tools } });
      else if (message.method === 'tools/call') {
        if (message.params.arguments.room === 'slow') continue;
        send({ jsonrpc: '2.0', id: message.id, result: { resultType: 'complete', content: [{ type: 'text', text: 'Off in the ' + message.params.arguments.room }] } });
      } else send({ jsonrpc: '2.0', id: message.id, error: { code: -32601, message: 'Method not found' } });
      continue;
    }
    if (message.method === 'server/discover') { if (mode === 'legacy') send({ jsonrpc: '2.0', id: message.id, error: { code: -32601, message: 'Method not found' } }); continue; }
    if (message.method === 'initialize') {
      send({ jsonrpc: '2.0', id: message.id, result: { protocolVersion: '2025-06-18', capabilities: { tools: { listChanged: true } }, serverInfo: { name: 'old', version: '1' }, instructions: 'Old lights.' } });
      // A request of its own, which Jester doesn't offer: answered with no such method.
      send({ jsonrpc: '2.0', id: 'ask-roots', method: 'roots/list' });
      continue;
    }
    if (!initialized) { send({ jsonrpc: '2.0', id: message.id, error: { code: -32000, message: 'Server not initialized' } }); continue; }
    if (meta) { send({ jsonrpc: '2.0', id: message.id, error: { code: -32602, message: 'legacy wants no _meta' } }); continue; }
    if (message.method === 'tools/list') {
      // Two pages.
      if (!message.params || !message.params.cursor) send({ jsonrpc: '2.0', id: message.id, result: { tools, nextCursor: 'two' } });
      else send({ jsonrpc: '2.0', id: message.id, result: { tools: [{ name: 'lights_on', description: 'On', inputSchema: { type: 'object' } }] } });
    } else if (message.method === 'tools/call') send({ jsonrpc: '2.0', id: message.id, result: { content: [{ type: 'text', text: 'Old: off in the ' + message.params.arguments.room }], isError: false } });
    else send({ jsonrpc: '2.0', id: message.id, error: { code: -32601, message: 'Method not found' } });
  }
});
`;

function programFile(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jester-mcp-client-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'server.cjs');
  fs.writeFileSync(file, PROGRAM);
  return file;
}

test('a modern program: asked server/discover first, then every request with its _meta; its tools listed and called', async (t) => {
  const client = createMcpClient({ server: { name: 'Lights', kind: 'program', command: process.execPath, args: [programFile(t), 'modern'] } });
  t.after(() => client.end());
  assert.deepEqual(await client.open(), { era: 'modern', instructions: 'The lights.' });
  const tools = await client.tools();
  assert.deepEqual(tools.map((tool) => tool.name), ['lights_off']);
  assert.deepEqual(tools[0].annotations, { readOnlyHint: false });
  assert.deepEqual(await client.call('lights_off', { room: 'bedroom' }), { ok: true, text: 'Off in the bedroom' });
});

test('a legacy program: server/discover refused, so the handshake of its day, in the version it chose; every page of tools', async (t) => {
  const client = createMcpClient({ server: { name: 'Old lights', kind: 'program', command: process.execPath, args: [programFile(t), 'legacy'] } });
  t.after(() => client.end());
  assert.deepEqual(await client.open(), { era: '2025-06-18', instructions: 'Old lights.' });
  assert.deepEqual((await client.tools()).map((tool) => tool.name), ['lights_off', 'lights_on']);
  assert.deepEqual(await client.call('lights_off', { room: 'kitchen' }), { ok: true, text: 'Old: off in the kitchen' });
});

test('a legacy program that says nothing to server/discover is legacy after a moment', async (t) => {
  const client = createMcpClient({ server: { name: 'Quiet', kind: 'program', command: process.execPath, args: [programFile(t), 'silent'] }, probeMs: 300 });
  t.after(() => client.end());
  assert.equal((await client.open()).era, '2025-06-18');
});

test('a call that’s stopped is cancelled at the server, and one that never answers times out', async (t) => {
  const client = createMcpClient({ server: { name: 'Lights', kind: 'program', command: process.execPath, args: [programFile(t), 'modern'] } });
  t.after(() => client.end());
  await client.open();
  const stop = new AbortController();
  const call = client.call('lights_off', { room: 'slow' }, { signal: stop.signal });
  setTimeout(() => stop.abort(), 50);
  await assert.rejects(call, { code: 'stopped' });
  await assert.rejects(client.call('lights_off', { room: 'slow' }, { ms: 100 }), { code: 'timeout' });
  assert.equal(errorWords({ code: 'timeout' }), 'it didn’t answer in time');
});

test('a program that isn’t there says so in words', async () => {
  const client = createMcpClient({ server: { name: 'Nothing', kind: 'program', command: '/nowhere/jester-no-such-program' } });
  await assert.rejects(client.open(), (err) => errorWords(err) === 'its program isn’t installed where it was said to be');
  client.end();
});

/** A pretend server at a web address: `modern` (checks every header the spec asks for) or `legacy` (sessions). */
function serve(t, mode) {
  const seen = [];
  const sessions = new Set();
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (chunk) => (body += chunk));
    req.on('end', () => {
      const message = body ? JSON.parse(body) : {};
      seen.push({ headers: req.headers, message });
      const json = (status, value, more = {}) => {
        res.writeHead(status, { 'Content-Type': 'application/json', ...more });
        res.end(value === undefined ? '' : JSON.stringify(value));
      };
      if (!String(req.headers.accept || '').includes('text/event-stream')) return json(406, { jsonrpc: '2.0', error: { code: -32600, message: 'Accept' } });
      if (mode === 'modern') {
        const version = req.headers['mcp-protocol-version'];
        if (version !== MODERN) return json(400, { jsonrpc: '2.0', id: message.id, error: { code: -32022, message: 'Unsupported protocol version', data: { supported: [MODERN], requested: version } } });
        if (req.headers['mcp-method'] !== message.method) return json(400, { jsonrpc: '2.0', id: message.id, error: { code: -32020, message: 'Header mismatch' } });
        if (message.method === 'server/discover') return json(200, { jsonrpc: '2.0', id: message.id, result: { resultType: 'complete', supportedVersions: [MODERN], capabilities: { tools: {} }, instructions: 'Home.' } });
        if (message.method === 'tools/list') {
          return json(200, { jsonrpc: '2.0', id: message.id, result: { resultType: 'complete', tools: [
            { name: 'run_query', description: 'SQL', inputSchema: { type: 'object', properties: { region: { type: 'string', 'x-mcp-header': 'Region' }, query: { type: 'string' } } } },
            { name: 'bad_one', description: 'Breaks the rule', inputSchema: { type: 'object', properties: { list: { type: 'array', items: { type: 'string', 'x-mcp-header': 'Item' } } } } }
          ] } });
        }
        if (message.method === 'tools/call') {
          if (req.headers['mcp-name'] !== message.params.name) return json(400, { jsonrpc: '2.0', id: message.id, error: { code: -32020, message: 'Header mismatch' } });
          // As a stream: a progress note, then the answer.
          res.writeHead(200, { 'Content-Type': 'text/event-stream' });
          res.write(`: keep-alive\n\ndata: ${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/progress', params: { progress: 1 } })}\n\n`);
          res.end(`data: ${JSON.stringify({ jsonrpc: '2.0', id: message.id, result: { resultType: 'complete', content: [{ type: 'text', text: `Region ${req.headers['mcp-param-region'] || 'none'}` }] } })}\n\n`);
          return undefined;
        }
        return json(404, { jsonrpc: '2.0', id: message.id, error: { code: -32601, message: 'Method not found' } });
      }
      // Legacy: a session from initialize, and nothing without it.
      if (message.method === 'initialize') {
        const id = `s${sessions.size + 1}`;
        sessions.add(id);
        return json(200, { jsonrpc: '2.0', id: message.id, result: { protocolVersion: '2025-11-25', capabilities: { tools: {} }, serverInfo: { name: 'old', version: '1' } } }, { 'Mcp-Session-Id': id });
      }
      if (!sessions.has(req.headers['mcp-session-id'])) return json(400, { jsonrpc: '2.0', id: message.id ?? null, error: { code: -32000, message: 'Bad Request: No valid session ID provided' } });
      if (message.method === 'notifications/initialized') return json(202);
      if (message.method === 'tools/list') return json(200, { jsonrpc: '2.0', id: message.id, result: { tools: [{ name: 'lights_off', description: 'Off', inputSchema: { type: 'object' } }] } });
      if (message.method === 'tools/call') return json(200, { jsonrpc: '2.0', id: message.id, result: { content: [{ type: 'text', text: `Off, session ${req.headers['mcp-session-id']}, ${req.headers['mcp-protocol-version']}` }] } });
      return json(404, { jsonrpc: '2.0', id: message.id, error: { code: -32601, message: 'Method not found' } });
    });
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => {
    t.after(() => server.close());
    resolve({ url: `http://127.0.0.1:${server.address().port}/mcp`, seen });
  }));
}

test('a modern address: every POST with its version, method and name in headers; a tool’s marked input mirrored; a stream read', async (t) => {
  const { url, seen } = await serve(t, 'modern');
  const client = createMcpClient({ server: { name: 'Home', kind: 'address', url, headers: { Authorization: 'Bearer token-1' } } });
  assert.deepEqual(await client.open(), { era: 'modern', instructions: 'Home.' });
  const tools = await client.tools();
  assert.deepEqual(tools.map((tool) => tool.name), ['run_query'], 'one breaking the x-mcp-header rules is left out');
  assert.deepEqual(await client.call('run_query', { region: 'us-west1', query: 'SELECT 1' }), { ok: true, text: 'Region us-west1' });
  const call = seen.at(-1);
  assert.equal(call.headers['mcp-name'], 'run_query');
  assert.equal(call.headers['mcp-param-region'], 'us-west1');
  assert.equal(call.headers.authorization, 'Bearer token-1');
  assert.equal(call.message.params._meta[`${META}protocolVersion`], MODERN);
  assert.ok(call.message.params._meta[`${META}clientCapabilities`]);
});

test('a legacy address: the modern request refused without a modern error, so initialize, its session, and its version after', async (t) => {
  const { url, seen } = await serve(t, 'legacy');
  const client = createMcpClient({ server: { name: 'Old home', kind: 'address', url } });
  assert.equal((await client.open()).era, '2025-11-25');
  assert.deepEqual((await client.tools()).map((tool) => tool.name), ['lights_off']);
  assert.deepEqual(await client.call('lights_off', {}), { ok: true, text: 'Off, session s1, 2025-11-25' });
  assert.ok(seen.some((one) => one.message.method === 'notifications/initialized' && one.headers['mcp-session-id'] === 's1'));
  assert.equal(seen.filter((one) => one.message.method === 'tools/call')[0].message.params._meta, undefined, 'no _meta in the legacy era');
});

// 2026-12-10: "begun again, once" had nothing counting the once. A server that says 404 of the session it has only
// just handed out (two of it behind one address, not sharing theirs) was greeted and asked again for as long as he ran.
test('a legacy address that turns away the session it has just given is begun again once, and then says so', async () => {
  let hellos = 0;
  let asked = 0;
  const json = (status, value, headers = {}) => new Response(JSON.stringify(value), { status, headers: { 'content-type': 'application/json', ...headers } });
  const fetchImpl = async (_url, init) => {
    const body = JSON.parse(init.body);
    if (body.method === 'server/discover') return json(400, { jsonrpc: '2.0', id: body.id, error: { code: -32601, message: 'Method not found' } });
    if (body.method === 'initialize') return json(200, { jsonrpc: '2.0', id: body.id, result: { protocolVersion: '2025-06-18', capabilities: {}, serverInfo: { name: 'x', version: '1' } } }, { 'mcp-session-id': `s${(hellos += 1)}` });
    if (body.method === 'notifications/initialized') return new Response(null, { status: 202 });
    asked += 1;
    if (asked > 20) throw new Error('asked over and over');
    return json(404, { jsonrpc: '2.0', id: body.id, error: { code: -32001, message: 'Session not found' } });
  };
  const client = createMcpClient({ server: { name: 'notes', kind: 'address', url: 'https://mcp.example/mcp' }, fetchImpl });
  await assert.rejects(client.tools(), /Session not found/);
  assert.equal(hellos, 2, 'greeted, turned away, greeted once more');
  assert.equal(asked, 2, 'and asked twice in all');
});

test('headers as the spec has them sent, and the x-mcp-header rules', () => {
  assert.equal(headerValue('us-west1'), 'us-west1');
  assert.equal(headerValue('Hello, 世界'), '=?base64?SGVsbG8sIOS4lueVjA==?=');
  assert.equal(headerValue(' padded '), '=?base64?IHBhZGRlZCA=?=');
  assert.equal(headerValue('=?base64?literal?='), '=?base64?PT9iYXNlNjQ/bGl0ZXJhbD89?=');
  assert.equal(headerValue(true), 'true');
  assert.deepEqual(headerParams({ type: 'object', properties: { a: { type: 'object', properties: { b: { type: 'integer', 'x-mcp-header': 'B' } } } } }), [{ header: 'B', path: ['a', 'b'] }]);
  assert.equal(headerParams({ type: 'object', properties: { n: { type: 'number', 'x-mcp-header': 'N' } } }), null, 'a number isn’t allowed');
  assert.equal(headerParams({ type: 'object', properties: { a: { type: 'string', 'x-mcp-header': 'X' }, b: { type: 'string', 'x-mcp-header': 'x' } } }), null, 'names are unique, whatever their case');
  assert.equal(headerParams({ type: 'object', anyOf: [{ properties: { a: { type: 'string', 'x-mcp-header': 'A' } } }] }), null, 'not through anyOf');
  assert.equal(headerParams({ type: 'object', properties: { a: { type: 'string', 'x-mcp-header': 'Bad Name' } } }), null);
  assert.deepEqual(headerParams({ type: 'object', properties: { a: { type: 'string' } } }), []);
});

test('a result in words: its text, and a word for what isn’t', () => {
  assert.equal(resultText({ content: [{ type: 'text', text: 'One' }, { type: 'image', data: 'x' }, { type: 'resource', resource: { uri: 'file:///a', text: 'Two' } }] }), 'One\n(a picture)\nTwo');
  assert.equal(resultText({ content: [], structuredContent: { on: true } }), '{"on":true}');
});

// 2026-12-08: Google's Workspace servers pause a send or a delete for the user's OK (MRTR, revision 2026-07-28): the
// client says it can answer (elicitation, in every request's _meta), answers through its caller, and sends the call
// again, a new id, with the answers and the server's own state as it came. And a sign-in's token, asked each time.

/** A pretend server that pauses `send_mail` once for an OK, then does it if it was given. */
function pausing(t) {
  const seen = [];
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (chunk) => (body += chunk));
    req.on('end', () => {
      const message = JSON.parse(body || '{}');
      seen.push({ headers: req.headers, message });
      const json = (value) => {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(value));
      };
      if (message.method === 'server/discover') return json({ jsonrpc: '2.0', id: message.id, result: { resultType: 'complete', supportedVersions: [MODERN] } });
      const can = message.params?._meta?.[`${META}clientCapabilities`]?.elicitation;
      if (!can) return json({ jsonrpc: '2.0', id: message.id, error: { code: -32021, message: 'Missing required client capability: elicitation' } });
      const answers = message.params.inputResponses;
      if (!answers) return json({ jsonrpc: '2.0', id: message.id, result: { resultType: 'input_required', requestState: 'state-é-1', inputRequests: { ok: { method: 'elicitation/create', params: { mode: 'form', message: 'Send this email?', requestedSchema: { type: 'object', properties: { decision: { type: 'string', enum: ['ALLOW_ONCE', 'DENY_ONCE'] } } } } } } } });
      const yes = answers.ok?.content?.decision === 'ALLOW_ONCE' && message.params.requestState === 'state-é-1';
      return json({ jsonrpc: '2.0', id: message.id, result: { resultType: 'complete', content: [{ type: 'text', text: yes ? 'Sent.' : 'Not sent.' }], isError: !yes } });
    });
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => {
    t.after(() => server.close());
    resolve({ url: `http://127.0.0.1:${server.address().port}/mcp`, seen });
  }));
}

test('a call paused for the user’s OK: answered through the caller, and sent again with its state as it came', async (t) => {
  const { url, seen } = await pausing(t);
  let token = 0;
  const client = createMcpClient({ server: { name: 'Gmail', kind: 'address', url, headers: async () => ({ Authorization: `Bearer t${(token += 1)}` }) }, capabilities: { elicitation: { form: {} } } });
  const asked = [];
  const done = await client.call('send_mail', { to: 'sam@x.edu' }, { onInput: async (requests, call) => (asked.push([Object.keys(requests), call.name]), { ok: { action: 'accept', content: { decision: 'ALLOW_ONCE' } } }) });
  assert.deepEqual(done, { ok: true, text: 'Sent.' });
  assert.equal(done.result.resultType, 'complete', 'the server’s own answer goes with it, unlisted');
  assert.deepEqual(asked, [[['ok'], 'send_mail']]);
  const [first, again] = seen.filter((one) => one.message.method === 'tools/call');
  assert.notEqual(first.message.id, again.message.id, 'a new id');
  assert.equal(again.message.params.requestState, 'state-é-1', 'its state byte for byte');
  assert.deepEqual(again.message.params.arguments, { to: 'sam@x.edu' });
  assert.deepEqual(first.message.params._meta[`${META}clientCapabilities`], { elicitation: { form: {} } });
  assert.deepEqual(seen.map((one) => one.headers.authorization), ['Bearer t1', 'Bearer t2', 'Bearer t3'], 'the token asked for each request');
  // No OK: nothing done, and said so. No one to ask: the old answer.
  assert.deepEqual(await client.call('send_mail', {}, { onInput: async () => null }), { ok: false, text: 'It was asked for their OK, and didn’t have it, so nothing was done.', declined: true });
  assert.deepEqual(await client.call('send_mail', {}), { ok: false, text: 'It needs more from them than it can be given here (it asked for input of its own).' });
});

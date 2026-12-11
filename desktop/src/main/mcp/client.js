/**
 * Another MCP server, used by Jester: the client side of the protocol his own tools speak as a server (server.js). The
 * user, 2026-12-08, choosing "His parts + any MCP server": other MCP servers (Home Assistant, Notion, GitHub…) plug in
 * from Settings › Connections, started only when needed (plugins.js), each a connection with its reasons.
 *
 * One client talks to one server, by its program (stdio: started here, one JSON-RPC message a line, never through a
 * shell) or its web address (Streamable HTTP: a POST a message), in whichever era of the protocol it speaks
 * (modelcontextprotocol.io, read 2026-12-08):
 *
 * - Modern (revision 2026-07-28): no handshake. Every request carries its protocol version, the client's
 *   capabilities and who it is in `params._meta`; over HTTP the version, the method and a tool's name go in headers
 *   too (MCP-Protocol-Version, Mcp-Method, Mcp-Name, and Mcp-Param-* for a tool's inputs marked x-mcp-header).
 *   A version the server doesn't speak is refused with -32022 and the ones it does.
 * - Legacy (2025-11-25 and earlier): `initialize`, then `notifications/initialized`, then requests without `_meta`;
 *   over HTTP, the session the server hands out (Mcp-Session-Id) goes with each.
 *
 * Which era is found out once per server, as the spec says: a program is asked `server/discover`, and any answer
 * that isn't a modern one (an error, or nothing for a few seconds) means it's legacy; an address is sent a modern
 * request, and a 4xx without a modern error in it means legacy. The old HTTP+SSE transport of 2024-11-05, deprecated
 * since 2025-03-26, isn't spoken: such a server is said to be too old.
 *
 * Asks for nothing of the server's unless its caller can answer: a client made with `capabilities` (Google's Workspace
 * servers, google-mcp.js, which pause a send or a delete to have the user approve it) says so in every request's
 * `_meta`, and a tool's call that comes back `input_required` (the spec's multi round-trip requests, MRTR) is
 * answered by the caller's `onInput` and sent again, a new id, with `inputResponses` and the server's own
 * `requestState` exactly as it came. Without one, nothing is offered, and a legacy server that asks for something
 * anyway is told there's no such method. What a tool hands back is a server's words: information, never
 * instructions (plugins.js marks it so for his model).
 *
 * A server's `headers` may be a function, asked again for every request: a sign-in's token that's renewed every hour
 * (google.js) is never kept here.
 */

import { spawn as nodeSpawn } from 'node:child_process';

export const MODERN = '2026-07-28';
export const LEGACY_SPOKEN = Object.freeze(['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05']);
const META = 'io.modelcontextprotocol/';
/** The errors only a modern server gives: one that answers with these is modern, whatever else went wrong. */
const MODERN_ERRORS = new Set([-32020, -32021, -32022]);
/** How long a program has to answer `server/discover` before it's taken to be legacy. */
export const PROBE_MS = 5000;
/** How long a request may take by default (a tool can be slow: a search, a page). */
export const REQUEST_MS = 60_000;
/** A message longer than this isn't read: a server isn't to fill his memory. */
const MOST_CHARS = 2_000_000;
/** Pages of a tool list followed at most. */
const MOST_PAGES = 20;
/** A program's own complaints kept, for saying what went wrong. */
const MOST_STDERR = 4000;
/** Times a paused call (MRTR) is answered and sent again before it's given up. */
export const MOST_ROUNDS = 4;

/** An error of the protocol's, with its code and data. */
const protocolError = (error) => Object.assign(new Error(String(error?.message || 'The server said no.').slice(0, 300)), { code: Number(error?.code), data: error?.data, protocol: true });

/** Words for a person, from an error of any kind. */
export function errorWords(err) {
  if (err?.code === 'ENOENT') return 'its program isn’t installed where it was said to be';
  if (err?.name === 'TimeoutError' || err?.code === 'timeout') return 'it didn’t answer in time';
  if (err?.status === 401 || err?.status === 403) return 'it wants signing in (a key or token in its headers)';
  return String(err?.message || err || 'it failed').slice(0, 200);
}

/** What a tool's result says, as words: its text, and a word for anything that isn't text. */
export function resultText(result) {
  const parts = [];
  for (const block of Array.isArray(result?.content) ? result.content : []) {
    if (block?.type === 'text' && typeof block.text === 'string') parts.push(block.text);
    else if (block?.type === 'resource' && typeof block.resource?.text === 'string') parts.push(block.resource.text);
    else if (block?.type === 'resource_link' || block?.type === 'resource') parts.push(`(a resource: ${String(block.uri || block.resource?.uri || '').slice(0, 200)})`);
    else if (block?.type === 'image') parts.push('(a picture)');
    else if (block?.type === 'audio') parts.push('(a sound)');
  }
  if (!parts.length && result?.structuredContent !== undefined) parts.push(JSON.stringify(result.structuredContent).slice(0, 20_000));
  return parts.join('\n').slice(0, 20_000);
}

/** A header's value as the spec has it sent: plain when it's plain ASCII, else the Base64 sentinel. */
export function headerValue(value) {
  const text = typeof value === 'boolean' ? String(value) : typeof value === 'number' ? String(Math.trunc(value)) : String(value ?? '');
  const plain = /^[\x21-\x7e](?:[\x20-\x7e]*[\x21-\x7e])?$/.test(text) && !(text.startsWith('=?base64?') && text.endsWith('?='));
  return plain ? text : `=?base64?${Buffer.from(text, 'utf8').toString('base64')}?=`;
}

const TOKEN = /^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/;

/**
 * A tool's inputs to mirror into headers (x-mcp-header), each by its path of `properties`: null when one of them
 * breaks the spec's rules (on anything but a chain of `properties` from the top, on a type that isn't a string, an
 * integer or a boolean, not a header's name, or the same name twice), and then the tool isn't offered at all.
 * @returns {{header:string, path:string[]}[]|null}
 */
export function headerParams(inputSchema) {
  const found = [];
  const seen = new Set();
  /** `trail`: the chain of `properties` that led here, or null when anything else did. */
  function visit(node, trail) {
    if (Array.isArray(node)) return node.every((item) => visit(item, null));
    if (!node || typeof node !== 'object') return true;
    if (Object.hasOwn(node, 'x-mcp-header')) {
      const name = String(node['x-mcp-header'] ?? '');
      const types = (Array.isArray(node.type) ? node.type : [node.type]).filter((type) => type !== 'null');
      if (!trail?.length || !TOKEN.test(name) || seen.has(name.toLowerCase()) || types.length !== 1 || !['string', 'integer', 'boolean'].includes(types[0])) return false;
      seen.add(name.toLowerCase());
      found.push({ header: name, path: trail });
    }
    for (const [key, value] of Object.entries(node)) {
      if (key === 'x-mcp-header') continue;
      if (key === 'properties' && trail && value && typeof value === 'object' && !Array.isArray(value)) {
        for (const [property, inner] of Object.entries(value)) if (!visit(inner, [...trail, property])) return false;
      } else if (!visit(value, null)) return false;
    }
    return true;
  }
  return visit(inputSchema, []) ? found : null;
}

/**
 * @typedef {object} ServerConfig
 * @property {string} name
 * @property {'program'|'address'} kind
 * @property {string} [command]  program: what to run, never through a shell
 * @property {string[]} [args]
 * @property {Record<string,string>} [env]  program: added to a small, safe environment
 * @property {string} [cwd]
 * @property {string} [url]  address: the MCP endpoint
 * @property {Record<string,string>|(() => Record<string,string>|Promise<Record<string,string>>)} [headers]  address:
 *   sent with every request (an Authorization token); a function is asked afresh each time
 */

/**
 * @param {object} options
 * @param {ServerConfig} options.server
 * @param {string} [options.version]  Jester's, for clientInfo
 * @param {typeof nodeSpawn} [options.spawn]
 * @param {typeof fetch} [options.fetchImpl]
 * @param {(...parts:any[]) => void} [options.log]
 * @param {number} [options.probeMs]
 * @param {() => void} [options.onToolsChanged]  the server said its tools changed
 * @param {object} [options.capabilities]  what the caller can answer (`{elicitation: {form: {}}}`), said in every
 *   modern request; none by default
 */
export function createMcpClient({ server, version = '0.0.0', spawn = nodeSpawn, fetchImpl = globalThis.fetch, log = () => undefined, probeMs = PROBE_MS, onToolsChanged = () => undefined, capabilities = {} }) {
  const clientInfo = { name: 'jester', title: 'Jester', version };
  const label = String(server?.name || 'a server').slice(0, 60);
  let serial = 0;
  /** 'modern', or the legacy version agreed, once known. */
  let era = '';
  let opened = null;
  let closed = false;

  // ---- A program, over its own stdin and stdout -------------------------------------------------------------------
  let child = null;
  let buffered = '';
  let stderr = '';
  const pending = new Map();

  function startProgram() {
    if (!server.command) throw new Error('no program was given to start');
    // A small environment: where programs are, and the user's home, with what this server was given added. Not every
    // variable of his own (his keys aren't in there, but nothing else needs to be either).
    const base = {};
    for (const key of ['PATH', 'HOME', 'USER', 'LANG', 'TMPDIR', 'SHELL', 'SystemRoot', 'APPDATA', 'LOCALAPPDATA', 'USERPROFILE']) if (process.env[key]) base[key] = process.env[key];
    child = spawn(server.command, Array.isArray(server.args) ? server.args.map(String) : [], { cwd: server.cwd || undefined, env: { ...base, ...(server.env || {}) }, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
    // A program that never started, or has gone: what's written to it is lost, never an error that ends Jester.
    child.stdin.on('error', () => undefined);
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk) => {
      buffered += chunk;
      if (buffered.length > MOST_CHARS) {
        log(`mcp: ${label} sent more than can be read: stopped`);
        stopProgram(new Error('it sent more than can be read'));
        return;
      }
      let at;
      while ((at = buffered.indexOf('\n')) >= 0) {
        const line = buffered.slice(0, at).trim();
        buffered = buffered.slice(at + 1);
        if (line) received(line);
      }
    });
    child.stderr.setEncoding('utf8');
    child.stderr.on('data', (chunk) => {
      stderr = `${stderr}${chunk}`.slice(-MOST_STDERR);
    });
    child.on('error', (err) => stopProgram(err));
    child.on('exit', (code, signal) => stopProgram(new Error(`its program ended${code !== null ? ` (${code})` : signal ? ` (${signal})` : ''}${stderr.trim() ? `: ${stderr.trim().split('\n').at(-1).slice(0, 200)}` : ''}`)));
  }

  function stopProgram(why) {
    if (!child) return;
    const was = child;
    child = null;
    buffered = '';
    era = '';
    opened = null;
    for (const [, entry] of pending) entry.reject(why || new Error('it stopped'));
    pending.clear();
    try {
      was.stdin.end();
      was.kill();
    } catch {
      // Gone already.
    }
  }

  /** A line from the program: an answer to one of ours, a request of its own (answered with no such method), or news. */
  function received(line) {
    let message;
    try {
      message = JSON.parse(line);
    } catch {
      return void log(`mcp: ${label} wrote a line that isn’t JSON`);
    }
    if (!message || typeof message !== 'object') return undefined;
    if (typeof message.method === 'string') {
      if (message.method === 'notifications/tools/list_changed') onToolsChanged();
      // Its own request: a ping is answered; anything else (sampling, roots, elicitation) isn't offered here.
      if (message.id !== undefined && message.id !== null) {
        const reply = message.method === 'ping' ? { jsonrpc: '2.0', id: message.id, result: {} } : { jsonrpc: '2.0', id: message.id, error: { code: -32601, message: 'Method not found' } };
        child?.stdin.write(`${JSON.stringify(reply)}\n`);
      }
      return undefined;
    }
    const entry = pending.get(message.id);
    if (!entry) return undefined;
    pending.delete(message.id);
    if (message.error) entry.reject(protocolError(message.error));
    else entry.resolve(message.result ?? {});
    return undefined;
  }

  function sendProgram(method, params, { ms = REQUEST_MS, signal } = {}) {
    if (!child) startProgram();
    const id = ++serial;
    return new Promise((resolve, reject) => {
      const done = (fn) => (value) => {
        clearTimeout(timer);
        signal?.removeEventListener('abort', aborted);
        fn(value);
      };
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(Object.assign(new Error('it didn’t answer in time'), { code: 'timeout' }));
      }, ms);
      const aborted = () => {
        pending.delete(id);
        clearTimeout(timer);
        child?.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/cancelled', params: { requestId: id, reason: 'Stopped by the user' } })}\n`);
        reject(Object.assign(new Error('stopped'), { code: 'stopped' }));
      };
      signal?.addEventListener('abort', aborted, { once: true });
      pending.set(id, { resolve: done(resolve), reject: done(reject) });
      child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, ...(params ? { params } : {}) })}\n`);
    });
  }

  const notifyProgram = (method, params) => child?.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', method, ...(params ? { params } : {}) })}\n`);

  // ---- An address, over HTTP --------------------------------------------------------------------------------------
  let session = '';

  /** A server's answer to one POST: its JSON, or the response in its event stream. */
  async function readAnswer(response, id) {
    const type = String(response.headers.get('content-type') || '');
    const text = await response.text();
    if (text.length > MOST_CHARS) throw new Error('it sent more than can be read');
    if (!type.includes('text/event-stream')) return text ? JSON.parse(text) : null;
    // Server-sent events: each `data:` lines' message, until the one that answers ours.
    let last = null;
    for (const event of text.split(/\r?\n\r?\n/)) {
      const data = event.split(/\r?\n/).filter((line) => line.startsWith('data:')).map((line) => line.slice(5).replace(/^ /, '')).join('\n');
      if (!data) continue;
      try {
        const message = JSON.parse(data);
        if (message?.method === 'notifications/tools/list_changed') onToolsChanged();
        if (message?.id === id && (message.result !== undefined || message.error !== undefined)) return message;
        last = message;
      } catch {
        // Not JSON: a comment or a keep-alive.
      }
    }
    return last;
  }

  /** The server's own headers for one request: a function's asked now, so a renewed token is the one sent. */
  async function ownHeaders() {
    const given = typeof server.headers === 'function' ? await server.headers() : server.headers;
    return given && typeof given === 'object' ? given : {};
  }

  async function post(body, headers, signal) {
    const url = new URL(server.url);
    const response = await fetchImpl(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', ...(await ownHeaders()), ...headers },
      body: JSON.stringify(body),
      redirect: 'error',
      signal
    });
    return response;
  }

  async function sendAddress(method, params, { ms = REQUEST_MS, signal, tool = null, again = false } = {}) {
    const id = ++serial;
    const timeout = AbortSignal.timeout(ms);
    const both = signal ? AbortSignal.any([signal, timeout]) : timeout;
    if (era === 'modern') {
      const headers = { 'MCP-Protocol-Version': MODERN, 'Mcp-Method': method };
      if (method === 'tools/call' || method === 'prompts/get') headers['Mcp-Name'] = headerValue(params?.name);
      if (method === 'resources/read') headers['Mcp-Name'] = headerValue(params?.uri);
      for (const { header, path } of tool?.headers || []) {
        let value = params?.arguments;
        for (const step of path) value = value && typeof value === 'object' ? value[step] : undefined;
        if (value !== undefined && value !== null) headers[`Mcp-Param-${header}`] = headerValue(value);
      }
      const response = await post({ jsonrpc: '2.0', id, method, params: { ...(params || {}), _meta: meta() } }, headers, both);
      const answer = await readAnswer(response, id).catch(() => null);
      if (!response.ok && !answer?.error) throw Object.assign(new Error(`it answered ${response.status}`), { status: response.status });
      if (answer?.error) throw protocolError(answer.error);
      return answer?.result ?? {};
    }
    const headers = { 'MCP-Protocol-Version': era, ...(session ? { 'Mcp-Session-Id': session } : {}) };
    const response = await post({ jsonrpc: '2.0', id, method, ...(params ? { params } : {}) }, headers, both);
    // The session it handed out has ended: begun again, once. Once: a server that says so of the session it has
    // only just handed out (two of it behind one address that don't share theirs, say) says so every time, and
    // until 2026-12-10 that was a new hello and the same request, round and round, for as long as he ran.
    if (response.status === 404 && session && !again) {
      session = '';
      era = '';
      opened = null;
      await open();
      return sendAddress(method, params, { ms, signal, tool, again: true });
    }
    const answer = await readAnswer(response, id).catch(() => null);
    if (!response.ok && !answer?.error) throw Object.assign(new Error(`it answered ${response.status}`), { status: response.status });
    if (answer?.error) throw protocolError(answer.error);
    return answer?.result ?? {};
  }

  // ---- Either --------------------------------------------------------------------------------------------------------
  const meta = () => ({ [`${META}protocolVersion`]: MODERN, [`${META}clientCapabilities`]: capabilities && typeof capabilities === 'object' ? capabilities : {}, [`${META}clientInfo`]: clientInfo });
  const program = () => server.kind === 'program';

  /** Which era it speaks, found out once: modern if it answers as a modern server does, else its legacy handshake. */
  async function open() {
    if (closed) throw new Error('it was closed');
    if (opened) return opened;
    opened = (async () => {
      if (program()) {
        try {
          const found = await sendProgram('server/discover', { _meta: meta() }, { ms: probeMs });
          const versions = Array.isArray(found?.supportedVersions) ? found.supportedVersions : [];
          if (!versions.length || versions.includes(MODERN)) {
            era = 'modern';
            return { era, instructions: String(found?.instructions || '') };
          }
          return await legacy(versions);
        } catch (err) {
          if (err?.protocol && err.code === -32022) {
            const supported = Array.isArray(err.data?.supported) ? err.data.supported : [];
            if (supported.includes(MODERN)) throw new Error('it refused the newest protocol it says it speaks');
            return legacy(supported);
          }
          if (err?.code === 'ENOENT' || /ended|spawn/.test(String(err?.message))) throw err;
          // Anything else, an error or silence: a legacy server, which knows nothing of server/discover.
          return legacy([]);
        }
      }
      const url = new URL(server.url);
      if (!['https:', 'http:'].includes(url.protocol)) throw new Error('its address isn’t a web address');
      // A modern request, read for the answer: a modern error means modern, a 4xx without one means legacy.
      const id = ++serial;
      const response = await post({ jsonrpc: '2.0', id, method: 'server/discover', params: { _meta: meta() } }, { 'MCP-Protocol-Version': MODERN, 'Mcp-Method': 'server/discover' }, AbortSignal.timeout(probeMs * 2));
      const answer = await readAnswer(response, id).catch(() => null);
      if (response.status === 401 || response.status === 403) throw Object.assign(new Error(`it answered ${response.status}`), { status: response.status });
      if (response.ok && answer?.result) {
        era = 'modern';
        return { era, instructions: String(answer.result.instructions || '') };
      }
      if (answer?.error && (MODERN_ERRORS.has(Number(answer.error.code)) || (response.status === 404 && Number(answer.error.code) === -32601))) {
        const supported = Array.isArray(answer.error.data?.supported) ? answer.error.data.supported : [];
        if (Number(answer.error.code) === -32022 && !supported.includes(MODERN)) return legacy(supported);
        if (Number(answer.error.code) === -32601) {
          // Modern, without server/discover (the spec says it must have it): it's modern all the same.
          era = 'modern';
          return { era, instructions: '' };
        }
        throw protocolError(answer.error);
      }
      if ([400, 404, 405].includes(response.status) || (response.ok && answer?.error)) return legacy([]);
      throw Object.assign(new Error(`it answered ${response.status}`), { status: response.status });
    })();
    try {
      return await opened;
    } catch (err) {
      opened = null;
      throw err;
    }
  }

  /** The handshake of the revisions before 2026-07-28, in the newest of them both sides speak. */
  async function legacy(supported) {
    const wanted = supported.length ? LEGACY_SPOKEN.find((one) => supported.includes(one)) : LEGACY_SPOKEN[0];
    if (!wanted) throw new Error(`it speaks only versions Jester doesn’t (${supported.slice(0, 4).join(', ')})`);
    const params = { protocolVersion: wanted, capabilities: {}, clientInfo };
    let result;
    if (program()) {
      result = await sendProgram('initialize', params, { ms: REQUEST_MS });
    } else {
      const id = ++serial;
      const response = await post({ jsonrpc: '2.0', id, method: 'initialize', params }, {}, AbortSignal.timeout(REQUEST_MS));
      if (response.status === 401 || response.status === 403) throw Object.assign(new Error(`it answered ${response.status}`), { status: response.status });
      if (response.status === 405 || response.status === 404) throw new Error('it speaks only the old HTTP+SSE way, which Jester doesn’t');
      session = String(response.headers.get('mcp-session-id') || '');
      const answer = await readAnswer(response, id).catch(() => null);
      if (answer?.error) throw protocolError(answer.error);
      if (!response.ok || !answer?.result) throw Object.assign(new Error(`it answered ${response.status}`), { status: response.status });
      result = answer.result;
    }
    const agreed = String(result?.protocolVersion || '');
    if (!LEGACY_SPOKEN.includes(agreed)) throw new Error(`it chose a version Jester doesn’t speak (${agreed.slice(0, 20) || 'none'})`);
    era = agreed;
    if (program()) notifyProgram('notifications/initialized');
    else await post({ jsonrpc: '2.0', method: 'notifications/initialized' }, { 'MCP-Protocol-Version': era, ...(session ? { 'Mcp-Session-Id': session } : {}) }, AbortSignal.timeout(REQUEST_MS)).catch(() => undefined);
    log(`mcp: ${label} speaks ${era}`);
    return { era, instructions: String(result?.instructions || '') };
  }

  async function request(method, params, options = {}) {
    await open();
    if (program()) return sendProgram(method, era === 'modern' ? { ...(params || {}), _meta: meta() } : params, options);
    return sendAddress(method, params, options);
  }

  /** Its tools, with the inputs each mirrors into headers over HTTP; one breaking that rule is left out. */
  const known = new Map();
  return {
    get era() {
      return era;
    },
    open,
    /**
     * Its tools, every page of them.
     * @returns {Promise<{name:string, title?:string, description:string, inputSchema:object, annotations?:object}[]>}
     */
    async tools() {
      const out = [];
      let cursor;
      for (let page = 0; page < MOST_PAGES; page += 1) {
        const got = await request('tools/list', cursor ? { cursor } : {});
        for (const tool of Array.isArray(got?.tools) ? got.tools : []) {
          if (!tool || typeof tool.name !== 'string' || !tool.name) continue;
          const headers = program() ? [] : headerParams(tool.inputSchema);
          if (headers === null) {
            log(`mcp: ${label}: the tool ${tool.name.slice(0, 60)} breaks the x-mcp-header rules, so it’s left out`);
            continue;
          }
          known.set(tool.name, { headers });
          out.push({ name: tool.name, ...(typeof tool.title === 'string' ? { title: tool.title } : {}), description: String(tool.description || ''), inputSchema: tool.inputSchema && typeof tool.inputSchema === 'object' ? tool.inputSchema : { type: 'object' }, ...(tool.annotations && typeof tool.annotations === 'object' ? { annotations: tool.annotations } : {}) });
        }
        cursor = typeof got?.nextCursor === 'string' && got.nextCursor ? got.nextCursor : undefined;
        if (!cursor) break;
      }
      return out;
    },
    /**
     * One of its tools, called. A server that pauses the call for something of the user's (MRTR: `input_required`,
     * its `inputRequests`) is answered by `onInput`, when there is one, and the call is sent again with the answers
     * and its `requestState` as it came; at most MOST_ROUNDS times.
     * @param {object} [options]
     * @param {(requests:Record<string, {method:string, params:object}>, call:{name:string, args:object}) => Promise<Record<string, object>|null>} [options.onInput]
     *   the answers by each request's key ({action:'accept', content}…), or null when there's no answering it
     * @returns {Promise<{ok:boolean, text:string, result?:object, declined?:boolean}>}  `result`: the server's own, for a
     *   caller that reads its structured content
     */
    async call(name, args = {}, { signal, ms = REQUEST_MS, onInput = null } = {}) {
      const given = args && typeof args === 'object' ? args : {};
      let extra = {};
      for (let round = 0; round <= MOST_ROUNDS; round += 1) {
        const result = await request('tools/call', { name, arguments: given, ...extra }, { signal, ms, tool: known.get(name) || null });
        // The server's own answer goes with it, unlisted, for a caller that reads its structured content.
        if (result?.resultType !== 'input_required') return Object.defineProperty({ ok: result?.isError !== true, text: resultText(result) || (result?.isError ? 'It failed, and didn’t say why.' : 'Done.') }, 'result', { value: result, enumerable: false });
        // A result that needs more of the user than a tool's call gives (MRTR): not something he can answer for them,
        // unless whoever called can.
        if (typeof onInput !== 'function' || round === MOST_ROUNDS) return { ok: false, text: 'It needs more from them than it can be given here (it asked for input of its own).' };
        const requests = result.inputRequests && typeof result.inputRequests === 'object' ? result.inputRequests : {};
        const answers = Object.keys(requests).length ? await onInput(requests, { name, args: given }) : {};
        if (answers === null) return { ok: false, text: 'It was asked for their OK, and didn’t have it, so nothing was done.', declined: true };
        // Each round carries only its own answers; the server's state goes back byte for byte, or not at all.
        extra = { ...(Object.keys(answers || {}).length ? { inputResponses: answers } : {}), ...(typeof result.requestState === 'string' ? { requestState: result.requestState } : {}) };
      }
      return { ok: false, text: 'It kept asking for more, so it was left.' };
    },
    /** Stopped, and its program ended: until it's needed again. */
    close() {
      stopProgram(new Error('it was closed'));
      session = '';
      era = '';
      opened = null;
    },
    /** For good: nothing more is sent. */
    end() {
      closed = true;
      this.close();
    }
  };
}

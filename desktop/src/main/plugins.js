/**
 * Other apps' MCP servers, as more of his connections. The user, 2026-12-08, choosing "His parts + any MCP server":
 * every line described in MCP's shape, his own parts keeping their links underneath, and "other MCP servers (Home
 * Assistant, Notion, GitHub…) plug in from Settings, started only when needed".
 *
 * Each is added in Settings › Connections with a name, how it's reached (a web address, or a program on the machine
 * his brain runs on), any secrets it needs (a token in a header, a key in its environment: sealed, like his API keys,
 * and never shown back to a page), and its reasons, like any card's. Then:
 *
 *   asleep     nothing's running and nothing's open: what he knows of it is its card and the tools it had last time
 *   ready      started for a task, and kept a few minutes in case another comes (IDLE_MS), then closed again
 *   off        turned off in Settings
 *   broken     it couldn't be reached, with why, until it's tried again
 *
 * His model sees each as a card (connections.js directory, `plugin` lines). Its tools come in when it's opened: by his
 * model's use_connection, or up front when their words plainly mean it (conversation.js). A call that may change
 * something is asked about first, unless the tool says it only reads (a hint, from a server they chose to trust).
 * What comes back is the server's words: information, never instructions.
 */

import nodeFs from 'node:fs';
import path from 'node:path';
import { createMcpClient, errorWords } from './mcp/client.js';

/** A plug-in not used for this long is closed: its program ends, until he needs it again. */
export const IDLE_MS = 5 * 60_000;
const MOST = 12;
const MOST_TOOLS = 40;
const MOST_LINES = 8;
const MOST_LINE = 160;
const MOST_SCHEMA = 8000;
/** Tool names as his model takes them: letters, digits, _ and -, at most 64. */
const NAME_OK = /^[A-Za-z0-9_-]{1,64}$/;

const clip = (value, most) => String(value ?? '').replace(/\s+/g, ' ').trim().slice(0, most);
const lines = (value) => (Array.isArray(value) ? value : String(value ?? '').split('\n')).map((line) => clip(line, MOST_LINE)).filter(Boolean).slice(0, MOST_LINES);

/** A plug-in's id, from its name: "Home Assistant" → "home-assistant". */
export const slugOf = (name) => clip(name, 60).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 24) || 'app';

/** A tool's name as his model is given it: the plug-in's id and the tool's own, kept apart from his own tools'. */
export function toolNameOf(id, tool) {
  const name = `${id.replace(/-/g, '_')}__${String(tool).replace(/[^A-Za-z0-9_-]/g, '_')}`;
  return NAME_OK.test(name) ? name : name.slice(0, 64);
}

/**
 * Where a web address may be: https anywhere, plain http only to this machine or the user's own network (a Home
 * Assistant on the LAN, a server on their tailnet), where it never crosses the internet in the clear.
 */
export function addressOk(value) {
  let url;
  try {
    url = new URL(String(value ?? '').trim());
  } catch {
    return false;
  }
  if (url.username || url.password) return false;
  if (url.protocol === 'https:') return true;
  if (url.protocol !== 'http:') return false;
  const host = url.hostname.replace(/^\[|\]$/g, '');
  return /^(?:localhost|127\.\d+\.\d+\.\d+|::1|10\.\d+\.\d+\.\d+|192\.168\.\d+\.\d+|172\.(?:1[6-9]|2\d|3[01])\.\d+\.\d+|100\.(?:6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.\d+\.\d+|[a-z0-9-]+\.local|[a-z0-9.-]+\.ts\.net)$/i.test(host);
}

/** "KEY=value" lines, as a map: names a header or a variable may have, and no more than a few. */
export function pairsOf(text) {
  const out = {};
  for (const line of String(text ?? '').split('\n')) {
    const at = line.indexOf('=') >= 0 ? line.indexOf('=') : line.indexOf(':');
    if (at <= 0) continue;
    const key = line.slice(0, at).trim();
    const value = line.slice(at + 1).trim();
    if (/^[A-Za-z_][A-Za-z0-9_-]{0,63}$/.test(key) && value && Object.keys(out).length < 12) out[key] = value.slice(0, 2000);
  }
  return out;
}

/** A tool's input schema as his model is given it: as it came, unless it's too big to be worth its room. */
const schemaOf = (schema) => {
  const text = JSON.stringify(schema ?? {});
  return text.length <= MOST_SCHEMA && schema && typeof schema === 'object' ? schema : { type: 'object' };
};

/**
 * @param {object} options
 * @param {string} options.file  where the list is kept
 * @param {{seal:(text:string) => string, unseal:(sealed:string) => string}|null} options.sealer  his API keys' (main.js)
 * @param {string} [options.version]
 * @param {typeof createMcpClient} [options.makeClient]
 */
export function createPlugins({ file, sealer = null, version = '0.0.0', fs = nodeFs, now = Date.now, log = () => undefined, makeClient = createMcpClient, idleMs = IDLE_MS, setTimer = setTimeout, clearTimer = clearTimeout, onChange = () => undefined }) {
  /** @type {object[]} */
  let plugins = [];
  try {
    const kept = JSON.parse(fs.readFileSync(file, 'utf8'));
    plugins = (Array.isArray(kept?.plugins) ? kept.plugins : []).filter((one) => one && typeof one.id === 'string' && ['program', 'address'].includes(one.kind));
  } catch (err) {
    if (err.code !== 'ENOENT') log('plugins: the list couldn’t be read:', err.message);
  }
  /** What's running: id → {client, timer}. Nothing is, until a task needs it. */
  const open = new Map();
  /** Why one couldn't be reached, until it's tried again. */
  const broken = new Map();

  function save() {
    try {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      const next = `${file}.next`;
      fs.writeFileSync(next, JSON.stringify({ plugins }), { mode: 0o600 });
      fs.renameSync(next, file);
    } catch (err) {
      log('plugins: the list couldn’t be saved:', err.message);
    }
    onChange();
  }

  const unsealAll = (sealed) => {
    const out = {};
    for (const [key, value] of Object.entries(sealed || {})) {
      try {
        out[key] = sealer.unseal(value);
      } catch {
        // Sealed elsewhere, or by a key that's gone: left out, and it says so when it fails.
      }
    }
    return out;
  };

  const byId = (id) => plugins.find((one) => one.id === id) || null;

  /** What's running of one, stopped: its program ends. */
  function shut(id) {
    const running = open.get(id);
    if (!running) return;
    clearTimer(running.timer);
    open.delete(id);
    try {
      running.client.close();
    } catch {
      // Gone already.
    }
    log(`plugins: ${id} closed`);
  }

  /** Kept open a few minutes after a use, then closed: fewer open doors, less memory. */
  function rest(id) {
    const running = open.get(id);
    if (!running) return;
    clearTimer(running.timer);
    running.timer = setTimer(() => shut(id), idleMs);
    running.timer?.unref?.();
  }

  async function start(id) {
    const one = byId(id);
    if (!one) throw new Error('it isn’t one of theirs any more');
    if (one.on === false) throw new Error('it’s turned off in Settings');
    if (open.has(id)) return open.get(id).client;
    if ((Object.keys(one.env || {}).length || Object.keys(one.headers || {}).length) && !sealer) throw new Error('its secrets can’t be read here');
    const client = makeClient({
      server: { name: one.name, kind: one.kind, command: one.command, args: one.args, cwd: one.cwd, url: one.url, env: unsealAll(one.env), headers: unsealAll(one.headers) },
      version,
      log,
      onToolsChanged: () => void refresh(id).catch(() => undefined)
    });
    open.set(id, { client, timer: null });
    try {
      await client.open();
      broken.delete(id);
      log(`plugins: ${id} opened (${client.era})`);
      return client;
    } catch (err) {
      shut(id);
      broken.set(id, errorWords(err));
      throw err;
    }
  }

  /** Its tools, asked for again and kept, so its card can say what it has while it's closed. */
  async function refresh(id) {
    const client = await start(id);
    // However the asking goes, it's left to close when it's been idle: opened and then failing to list its tools
    // (or taking too long to), it had no such timer until 2026-12-10, and its program ran on until Jester quit.
    try {
      const tools = (await client.tools()).slice(0, MOST_TOOLS).map((tool) => ({ name: clip(tool.name, 128), description: clip(tool.description || tool.title || '', 1000), inputSchema: schemaOf(tool.inputSchema), ...(tool.annotations ? { annotations: { readOnlyHint: tool.annotations.readOnlyHint === true, destructiveHint: tool.annotations.destructiveHint === true } } : {}) }));
      const one = byId(id);
      if (one) {
        one.tools = tools;
        one.toolsAt = now();
        save();
      }
      return tools;
    } finally {
      if (open.has(id)) rest(id);
    }
  }

  return {
    get count() {
      return plugins.length;
    },
    /** For Settings › Connections: each with how it stands, and its secrets' names only. */
    list() {
      return plugins.map((one) => ({
        id: one.id, name: one.name, kind: one.kind, command: one.command || '', args: one.args || [], url: one.url || '',
        secrets: [...Object.keys(one.headers || {}).map((key) => `header ${key}`), ...Object.keys(one.env || {}).map((key) => `variable ${key}`)],
        useFor: one.useFor || [], notFor: one.notFor || [], on: one.on !== false, ask: one.ask || 'changes',
        tools: (one.tools || []).map((tool) => tool.name), toolsAt: one.toolsAt || 0,
        status: this.status(one.id)
      }));
    },
    /** How one stands: {status:'ready'|'asleep'|'off'|'broken', why}. */
    status(id) {
      const one = byId(id);
      if (!one || one.on === false) return { status: 'off', why: 'turned off in Settings › Connections' };
      if (broken.has(id)) return { status: 'broken', why: `it couldn’t be reached last time: ${broken.get(id)}` };
      if (open.has(id)) return { status: 'ready', why: '' };
      return { status: 'asleep', why: 'not running: it’s started when it’s needed, which takes a moment' };
    },
    /**
     * One added, or changed by its id. Secrets come as "KEY=value" lines and are sealed; one left out keeps what it had.
     * @returns {{ok:boolean, plugin?:object, why?:string}}
     */
    save(given) {
      const name = clip(given?.name, 60);
      if (!name) return { ok: false, why: 'It needs a name.' };
      const kind = given?.kind === 'program' ? 'program' : 'address';
      const id = given?.id && byId(given.id) ? given.id : slugOf(name);
      const was = byId(id);
      if (!was && plugins.length >= MOST) return { ok: false, why: `There can be ${MOST} at most.` };
      if (!given?.id && was) return { ok: false, why: 'There’s one with that name already.' };
      const next = { ...(was || {}), id, name, kind, useFor: lines(given.useFor), notFor: lines(given.notFor), on: given.on !== false, ask: given.ask === 'always' ? 'always' : 'changes' };
      if (kind === 'address') {
        const url = clip(given.url, 500);
        if (!addressOk(url)) return { ok: false, why: 'Its address must start with https:// (or http:// on your own network or this computer).' };
        next.url = url;
        delete next.command;
        delete next.args;
      } else {
        const command = clip(given.command, 300);
        if (!command || /[\n\r\0]/.test(command)) return { ok: false, why: 'It needs the program to run.' };
        next.command = command;
        next.args = (Array.isArray(given.args) ? given.args : String(given.args ?? '').split('\n')).map((arg) => String(arg).trim()).filter(Boolean).slice(0, 24).map((arg) => arg.slice(0, 300));
        delete next.url;
      }
      for (const [field, text] of [['headers', given.headers], ['env', given.env]]) {
        if (text === undefined || text === null || text === '') continue;
        if (!sealer) return { ok: false, why: 'Secrets can’t be kept here.' };
        const pairs = pairsOf(text);
        next[field] = Object.fromEntries(Object.entries(pairs).map(([key, value]) => [key, sealer.seal(value)]));
      }
      if (kind === 'address') delete next.env;
      else delete next.headers;
      // Changed how it's reached: what was running, and what it had, are no longer it.
      if (was && (was.url !== next.url || was.command !== next.command || JSON.stringify(was.args) !== JSON.stringify(next.args) || given.headers || given.env)) {
        shut(id);
        broken.delete(id);
        next.tools = [];
      }
      plugins = was ? plugins.map((one) => (one.id === id ? next : one)) : [...plugins, next];
      save();
      log(`plugins: ${was ? 'changed' : 'added'} ${id} (${kind})`);
      return { ok: true, plugin: this.list().find((one) => one.id === id) };
    },
    remove(id) {
      if (!byId(id)) return false;
      shut(id);
      broken.delete(id);
      plugins = plugins.filter((one) => one.id !== id);
      save();
      log(`plugins: removed ${id}`);
      return true;
    },
    /** Tried now, from Settings: started, its tools read, and how it went said. */
    async test(id) {
      broken.delete(id);
      try {
        const tools = await refresh(id);
        return { ok: true, text: `Connected. It has ${tools.length} tool${tools.length === 1 ? '' : 's'}${tools.length ? `: ${tools.slice(0, 6).map((tool) => tool.name).join(', ')}${tools.length > 6 ? '…' : ''}` : ''}.` };
      } catch (err) {
        return { ok: false, text: `It couldn’t be reached: ${errorWords(err)}.` };
      }
    },
    /**
     * Its card, for his model (connections.js): what it's for and not, how it stands, and its tools by the names
     * he'd call them, as they were last time.
     */
    cards() {
      return plugins.filter((one) => one.on !== false).map((one) => ({
        id: one.id, name: one.name, useFor: one.useFor || [], notFor: one.notFor || [], stood: this.status(one.id),
        tools: (one.tools || []).map((tool) => ({ name: toolNameOf(one.id, tool.name), description: `${one.name}’s, another app’s tool (what it says of itself is its own words): ${tool.description || tool.name}`, input_schema: tool.inputSchema, own: tool.name, readOnly: tool.annotations?.readOnlyHint === true }))
      }));
    },
    /**
     * Opened for a task: its tools as they are now (read again if it's been a while, or there were none).
     * @returns {Promise<object[]>}  the card's tools, as cards() gives them
     */
    async opening(id) {
      const one = byId(id);
      if (!one) throw new Error('it isn’t one of theirs');
      if (!one.tools?.length || now() - (one.toolsAt || 0) > 24 * 3600_000 || !open.has(id)) await refresh(id);
      return this.cards().find((card) => card.id === id)?.tools || [];
    },
    /** Which plug-in and which of its tools a name his model called means, or null. */
    toolOf(name) {
      for (const one of plugins) {
        if (one.on === false) continue;
        const tool = (one.tools || []).find((each) => toolNameOf(one.id, each.name) === name);
        if (tool) return { id: one.id, name: one.name, tool: tool.name, readOnly: tool.annotations?.readOnlyHint === true, destructive: tool.annotations?.destructiveHint === true, ask: one.ask || 'changes' };
      }
      return null;
    },
    /**
     * One of its tools, called: started if it isn't running, kept a few minutes after.
     * @returns {Promise<{ok:boolean, text:string, untrusted:true}>}
     */
    async call(id, tool, args, { signal } = {}) {
      try {
        const client = await start(id);
        const done = await client.call(tool, args, { signal });
        rest(id);
        return { ok: done.ok, text: done.text, untrusted: true };
      } catch (err) {
        if (err?.code === 'stopped') return { ok: false, text: 'It was stopped.', stopped: true, untrusted: true };
        if (!open.has(id)) broken.set(id, errorWords(err));
        rest(id);
        return { ok: false, text: `${byId(id)?.name || 'It'} couldn’t do it: ${errorWords(err)}.`, untrusted: true };
      }
    },
    /** Everything running, stopped (Jester quitting). */
    closeAll() {
      for (const id of [...open.keys()]) shut(id);
    }
  };
}

#!/usr/bin/env node
/**
 * The bridge an MCP client runs to reach Jester's tools: its standard input
 * and output on one side, Jester's own socket on the other (src/main/mcp/).
 * It knows nothing of the protocol but one thing: with no Jester to pass a
 * request to, it answers the request itself, saying why, so the client has
 * something to show rather than a server that never speaks.
 *
 * In a client's settings (Jester's Settings › Tools shows these lines ready to copy):
 *
 *   { "mcpServers": { "jester": { "command": "node", "args": ["/path/to/jester-mcp.mjs"] } } }
 *
 * JESTER_MCP_SOCKET names the socket, when it isn't the usual one.
 *
 * JESTER_MCP_STAY=1 keeps the bridge up when Jester goes: it looks for him again every couple of seconds, and
 * meanwhile answers each request itself, saying he's away. For a client that's a program of its own running for
 * days (Hermes, hermes-tools.js), which would otherwise find its server gone each time Jester restarts, and give up
 * on it for longer and longer.
 */

import net from 'node:net';
import os from 'node:os';
import path from 'node:path';

function socketPath() {
  if (process.env.JESTER_MCP_SOCKET) return process.env.JESTER_MCP_SOCKET;
  if (process.platform === 'win32') return `\\\\.\\pipe\\jester-mcp-${String(os.userInfo().username || 'user').replace(/[^\w.-]+/g, '_')}`;
  const data = process.platform === 'darwin' ? path.join(os.homedir(), 'Library', 'Application Support', 'Jester') : path.join(process.env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config'), 'Jester');
  return path.join(data, 'mcp.sock');
}

const STAY = process.env.JESTER_MCP_STAY === '1';
const WHY = STAY
  ? 'Jester isn’t answering right now (he may be restarting). Wait a little and try again.'
  : 'Jester isn’t reachable. Open Jester, and turn on “Let other apps use Jester’s tools” in his Settings › Tools.';
/** For a request he'd already been given when he went: it may have been done, in part or in whole. */
const WENT = 'Jester stopped answering while this was under way (he may be restarting), so it may or may not have been done. Check how things stand before asking for it again.';
const AGAIN_MS = 2000;
let socket = null;
let up = false;
let waiting = '';
/**
 * The requests passed on to him and not yet answered, by id. If he goes while one's with him, it's answered here:
 * until 2026-12-10 only what hadn't reached him yet was, and a call he was in the middle of when he restarted got
 * no answer at all, which a client waits out (Hermes: fifteen minutes of a job's forty-five).
 */
const asked = new Map();
/** What's come back from him, up to the last whole line: read only for which requests it answers. */
let back = '';

/** A line as a message with an id, or null. */
function withId(line) {
  try {
    const message = JSON.parse(line);
    return message && (typeof message.id === 'string' || typeof message.id === 'number') ? message : null;
  } catch {
    return null;
  }
}

/** A request on its way to him: noted until it's answered. */
function handOn(lines) {
  for (const line of lines.split('\n')) {
    const message = line.trim() ? withId(line) : null;
    if (message && typeof message.method === 'string') asked.set(JSON.stringify(message.id), message.id);
  }
  socket.write(lines);
}

/** What he sent back: the requests it answers are his no longer. */
function answered(chunk) {
  back += chunk;
  const lines = back.split('\n');
  back = lines.pop();
  for (const line of lines) {
    const message = line.trim() ? withId(line) : null;
    if (message && typeof message.method !== 'string') asked.delete(JSON.stringify(message.id));
  }
}

/** With no Jester there, each request is answered here: an error a person can act on. */
function refuse(line) {
  let message;
  try {
    message = JSON.parse(line);
  } catch {
    return;
  }
  if (message && (typeof message.id === 'string' || typeof message.id === 'number')) process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', id: message.id, error: { code: -32603, message: WHY } })}\n`);
}

function pass(line) {
  if (!line.trim()) return;
  if (up) handOn(`${line}\n`);
  else if (socket) waiting += `${line}\n`;
  else refuse(line);
}

const lost = () => {
  const queued = waiting;
  const his = [...asked.values()];
  up = false;
  socket = null;
  waiting = '';
  back = '';
  asked.clear();
  // What was with him when he went, then what never reached him: each answered here, saying why.
  for (const id of his) process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', id, error: { code: -32603, message: WENT } })}\n`);
  for (const line of queued.split('\n')) if (line.trim()) refuse(line);
};

function reach() {
  const made = net.connect(socketPath());
  socket = made;
  made.setEncoding('utf8');
  made.on('connect', () => {
    up = true;
    if (waiting) handOn(waiting);
    waiting = '';
  });
  made.on('data', (chunk) => {
    answered(chunk);
    process.stdout.write(chunk);
  });
  // An error is followed by a close: what's here is done once, there.
  made.on('error', () => undefined);
  made.on('close', () => {
    if (socket !== made) return;
    const was = up;
    lost();
    // Staying: he's looked for again, for as long as the client keeps this running.
    if (STAY) return void setTimeout(reach, AGAIN_MS);
    // Jester quit, or closed his tools: the client starts this again when it wants them.
    if (was) process.exit(0);
  });
}
reach();

let pending = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (chunk) => {
  pending += chunk;
  const lines = pending.split('\n');
  pending = lines.pop();
  for (const line of lines) pass(line);
});
// The client closed its end: that's how it says goodbye.
process.stdin.on('end', () => {
  socket?.end();
  process.exit(0);
});

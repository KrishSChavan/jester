/**
 * Where Jester's MCP server (server.js) is reached: a socket of the user's
 * own, in Jester's data folder, open only while they've said other apps may
 * use his tools (Settings › Tools). A client doesn't open it itself: it runs
 * the little bridge beside this file (desktop/bin/jester-mcp.mjs), as MCP
 * clients run any server, and the bridge passes its lines here.
 *
 * A socket file, not a network port: nothing off this computer can reach it,
 * and macOS keeps other users out of it (mode 600). Whatever of the user's
 * own can open it is using Jester's hands with Jester's permissions, which is
 * why it's off until they turn it on, and why what's done through it shows on
 * his pill and still asks before anything is sent, bought or deleted.
 *
 * On Windows the same thing is a named pipe.
 *
 * One more door is made the same way, for Hermes alone (hermes-tools.js): Hermes runs as a user of its own, so that
 * door's socket is opened to that user's group as well (`group`), and to nobody else.
 */

import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';

/** Where the socket is, for a data folder: a named pipe on Windows, where a socket can't be a file. */
export function mcpSocketPath(dataDir, { platform = process.platform, user = '' } = {}) {
  if (platform === 'win32') return `\\\\.\\pipe\\jester-mcp-${String(user || 'user').replace(/[^\w.-]+/g, '_')}`;
  return path.join(dataDir, 'mcp.sock');
}

/**
 * A group's number, by its name, as /etc/group has it: what chown takes. Null when there's no such group here.
 * @param {string} name
 * @param {{readFileSync:Function}} [files]
 */
export function groupId(name, files = fs) {
  try {
    const line = String(files.readFileSync('/etc/group', 'utf8')).split('\n').find((one) => one.split(':')[0] === String(name));
    const id = line ? Number(line.split(':')[2]) : NaN;
    return Number.isInteger(id) ? id : null;
  } catch {
    return null;
  }
}

/**
 * @param {object} deps
 * @param {string} deps.file  mcpSocketPath's
 * @param {{connect:(send:(line:string) => void) => {receive:Function, close:Function}}} deps.server  server.js
 * @param {string} [deps.group]  a group whose members may open it too (Hermes's own user's): else only the user's own programs
 * @param {string} [deps.what]  whose tools these are to, for the log
 * @param {(...parts:any[]) => void} [deps.log]
 */
export function createMcpSocket({ file, server, group = '', what = 'other apps on this computer', log = () => undefined }) {
  let listening = null;
  const open = new Set();

  function serve(socket) {
    open.add(socket);
    socket.setEncoding('utf8');
    const client = server.connect((line) => {
      if (!socket.destroyed) socket.write(`${line}\n`);
    });
    let pending = '';
    socket.on('data', (chunk) => {
      pending += chunk;
      // A line that never ends isn't a message.
      if (pending.length > 2_000_000) return void socket.destroy();
      const lines = pending.split('\n');
      pending = lines.pop();
      for (const line of lines) client.receive(line);
    });
    const gone = () => {
      if (!open.delete(socket)) return;
      client.close();
    };
    socket.on('close', gone);
    socket.on('error', gone);
  }

  return {
    get listening() {
      return !!listening;
    },
    /** Opens it. A socket file left by a Jester that quit without closing it is cleared first. */
    start() {
      if (listening) return Promise.resolve(true);
      return new Promise((resolve) => {
        const made = net.createServer(serve);
        const failed = (err) => {
          log('mcp: couldn’t open his tools to other apps:', err.message);
          resolve(false);
        };
        made.once('error', (err) => {
          if (err.code !== 'EADDRINUSE' || process.platform === 'win32') return failed(err);
          // In use, or only left behind: if nothing answers there, it's ours to clear.
          const probe = net.connect(file);
          probe.once('connect', () => {
            probe.destroy();
            failed(new Error('another Jester already has them open'));
          });
          probe.once('error', () => {
            try {
              fs.rmSync(file, { force: true });
            } catch (rmErr) {
              return failed(rmErr);
            }
            made.once('error', failed);
            made.listen(file, ready);
          });
        });
        const ready = () => {
          // Only the user's own programs; with `group`, that group's too (and then it must be: left open to
          // nobody else, or not opened at all).
          if (process.platform !== 'win32') {
            try {
              const gid = group ? groupId(group) : null;
              if (group && gid === null) throw new Error(`there’s no group “${group}” here`);
              if (gid !== null) fs.chownSync(file, -1, gid);
              fs.chmodSync(file, gid !== null ? 0o660 : 0o600);
            } catch (err) {
              log('mcp: couldn’t close the socket to other users:', err.message);
              if (group) {
                made.close();
                fs.rmSync(file, { force: true });
                return resolve(false);
              }
            }
          }
          listening = made;
          log(`mcp: his tools are open to ${what}`);
          resolve(true);
        };
        made.listen(file, ready);
      });
    },
    /** Closes it, and whoever's connected. */
    stop() {
      const was = listening;
      listening = null;
      for (const socket of open) socket.destroy();
      if (!was) return Promise.resolve();
      return new Promise((resolve) => {
        was.close(() => {
          if (process.platform !== 'win32') fs.rmSync(file, { force: true });
          log('mcp: his tools are closed to other apps');
          resolve();
        });
      });
    }
  };
}

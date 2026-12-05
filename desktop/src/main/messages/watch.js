/**
 * Noticing that Messages has written something, the moment it does, with a look every so often in case that stops
 * working (a watcher that died, a file that couldn't be watched, the Mac waking). Whatever notices calls `onChange`,
 * which reads what's new (messages/index.js); calls that come close together are made one.
 *
 * Messages writes each new text to chat.db's write-ahead log (chat.db-wal), and keeps that file open. Watching the
 * folder (FSEvents) isn't enough: macOS reports a file's content changing only when it's closed, so a folder watch
 * saw nothing of a new text (measured 2026-12-04, a WAL database written and kept open: no event in 4 s). Watching
 * the log file itself (kqueue) is told of every write. So the log is watched, and the folder only for the log being
 * made or replaced (Messages started, or its database rebuilt), when the log is watched afresh.
 *
 * Looking costs one tiny query, so the fallback can be quick: every few seconds while there's no watch on the log,
 * and every so often while there is.
 */

import fs from 'node:fs';
import path from 'node:path';

/** Events this close together are one change. */
export const SETTLE_MS = 300;
/** How often it looks anyway: with the log watched, and without. */
export const POLL_MS = Object.freeze({ events: 20_000, polling: 4_000 });
/** A watcher that failed, or a log that went, is tried again after this long. */
const REWATCH_MS = 1500;
const LOG_FILE = 'chat.db-wal';
const NAMES = /^chat\.db(?:-wal|-shm)?$/;

/**
 * @param {object} deps
 * @param {string} deps.dir  the folder chat.db is in
 * @param {() => void} deps.onChange
 * @param {typeof fs.watch} [deps.watchImpl]
 * @param {(...parts:any[]) => void} [deps.log]
 */
export function createWatch({ dir, onChange, watchImpl = fs.watch, setTimer = setTimeout, clearTimer = clearTimeout, log = () => undefined }) {
  let folder = null;
  let file = null;
  let on = false;
  let settle = null;
  let poll = null;
  let rewatch = null;

  const changed = () => {
    if (settle !== null) return;
    settle = setTimer(() => {
      settle = null;
      if (on) onChange();
    }, SETTLE_MS);
    settle?.unref?.();
  };

  const mode = () => (!on ? 'off' : file ? 'events' : 'polling');

  function schedulePoll() {
    if (poll !== null) clearTimer(poll);
    poll = null;
    if (!on) return;
    poll = setTimer(() => {
      poll = null;
      if (!on) return;
      onChange();
      schedulePoll();
    }, file ? POLL_MS.events : POLL_MS.polling);
    poll?.unref?.();
  }

  const close = (watcher) => {
    try {
      watcher?.close();
    } catch {
      /* gone already */
    }
  };

  function dropFile() {
    close(file);
    file = null;
  }

  /** The log, watched for every write. None yet (Messages hasn't written since it started): the folder says when. */
  function watchFile() {
    if (!on || file) return;
    try {
      file = watchImpl(path.join(dir, LOG_FILE), { persistent: false }, (event) => {
        changed();
        // Deleted or replaced: the watch is on a file that's gone. Watched again in a moment.
        if (event === 'rename') {
          dropFile();
          later();
        }
      });
      file.on?.('error', () => {
        dropFile();
        later();
        schedulePoll();
      });
    } catch {
      file = null;
    }
    schedulePoll();
  }

  function later() {
    if (rewatch !== null || !on) return;
    rewatch = setTimer(() => {
      rewatch = null;
      if (!on) return;
      if (!folder) watchFolder();
      watchFile();
    }, REWATCH_MS);
    rewatch?.unref?.();
  }

  /** The folder, for the log being made or replaced. */
  function watchFolder() {
    try {
      folder = watchImpl(dir, { persistent: false }, (_event, name) => {
        if (name && !NAMES.test(String(name))) return;
        changed();
        if (String(name) === LOG_FILE || !name) {
          if (!file) watchFile();
          else later();
        }
      });
      folder.on?.('error', (err) => {
        log('messages: the folder watcher stopped:', err?.code || err?.message || 'error');
        close(folder);
        folder = null;
        later();
      });
    } catch (err) {
      log('messages: the folder can’t be watched:', err?.code || err?.message);
      folder = null;
    }
  }

  return {
    start() {
      if (on) return;
      on = true;
      watchFolder();
      watchFile();
      if (!file) log('messages: no log to watch yet, so it’s looked at every few seconds until there is');
      schedulePoll();
    },
    stop() {
      on = false;
      close(folder);
      folder = null;
      dropFile();
      for (const timer of [settle, poll, rewatch]) if (timer !== null) clearTimer(timer);
      settle = poll = rewatch = null;
    },
    /** 'events' (told of every write, and looking now and then), 'polling' (looking every few seconds), or 'off'. */
    get mode() {
      return mode();
    },
    /** Something else says to look now (the Mac woke): and the log's watched afresh, in case it was replaced. */
    poke() {
      changed();
      if (on) {
        dropFile();
        watchFile();
      }
    }
  };
}

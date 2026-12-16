/**
 * The window behind the always-on mic and Jester's audio (src/voice/voice.html).
 * Hidden, and only there while the continuous assistant is on. Audio goes through
 * Chromium rather than a player of the OS's, so it works the same on Windows.
 */

import { BrowserWindow, ipcMain } from 'electron';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const PRELOAD = path.join(here, '../preload/voice.cjs');
const PAGE = 'jester://app/voice/voice.html';
/** Audio that never reports its end doesn't hold up what comes next. */
const PLAY_LIMIT_MS = 90000;
/** A page that crashed is loaded again after this long. */
const RELOAD_MS = 1000;

/**
 * `onTone(frame)`: the tone of his voice as it plays, or of the mic while he's listening (src/voice/tone.js), about
 * 30 frames a second, for his orb. `onBusy(on)`: his voice has started playing, or nothing of it is playing or queued
 * any more (other apps are turned down meanwhile: ducker.js).
 */
export function createVoicePage({ log = () => undefined, onTone = () => undefined, onBusy = () => undefined } = {}) {
  let win = null;
  let plays = 0;
  /** Whether the orb wants the mic's tone: only while he's listening to someone. */
  let micTone = false;
  /** The sounds playing or queued after it: id → what ends each. */
  const playing = new Map();

  /** One sound over, or with no id every one of them. */
  const finish = (id) => {
    const was = playing.size;
    for (const [each, sound] of [...playing]) {
      if (id !== undefined && each !== id) continue;
      clearTimeout(sound.limit);
      playing.delete(each);
      sound.resolve();
    }
    if (was && !playing.size) busy(false);
  };
  const busy = (on) => {
    try {
      onBusy(on);
    } catch (err) {
      log('voice page: onBusy:', err.message);
    }
  };

  ipcMain.on('jester:voice-status', (event, report) => {
    if (event.sender !== win?.webContents) return;
    if (report?.mic) log('always-on mic:', report.mic);
    if (report?.ended !== undefined && playing.has(report.ended)) finish(report.ended);
  });

  ipcMain.on('jester:voice-tone', (event, frame) => {
    if (event.sender !== win?.webContents || !frame || typeof frame !== 'object') return;
    onTone(frame);
  });

  return {
    open() {
      if (win) return;
      win = new BrowserWindow({
        show: false,
        // Timers and audio run on in a window nobody can see.
        webPreferences: { preload: PRELOAD, contextIsolation: true, sandbox: true, backgroundThrottling: false, autoplayPolicy: 'no-user-gesture-required' }
      });
      const page = win;
      page.webContents.on('console-message', ({ level, message }) => level === 'error' && log('voice page error:', message));
      // A page loaded again starts not wanting the mic's tone; it's told again if it is.
      page.webContents.on('did-finish-load', () => micTone && page.webContents.send('jester:voice-tone-want', { mic: true }));
      page.webContents.on('render-process-gone', (_event, details) => {
        log('voice page gone:', details.reason);
        finish();
        setTimeout(() => page === win && page.reload(), RELOAD_MS);
      });
      page.loadURL(PAGE);
    },
    /** Closing the window is what closes the mic. */
    close() {
      finish();
      win?.destroy();
      win = null;
    },
    /**
     * `queued`: it starts the moment what's playing ends, with no gap, rather than in its place.
     * @returns {Promise<void>} when the sound has ended, or been stopped
     */
    play(bytes, type, { queued = false } = {}) {
      if (!win) return Promise.reject(new Error('The voice page isn’t open'));
      if (!queued) finish();
      plays += 1;
      const id = plays;
      const ended = new Promise((resolve) => {
        playing.set(id, { resolve, limit: setTimeout(() => finish(id), PLAY_LIMIT_MS) });
      });
      if (playing.size === 1) busy(true);
      win.webContents.send('jester:voice-play', { id, bytes, type, queued });
      return ended;
    },
    /** Something's playing, or queued after it: his voice is at work. */
    get busy() {
      return playing.size > 0;
    },
    stop() {
      if (!playing.size) return;
      win?.webContents.send('jester:voice-play', { stop: true });
      finish();
    },
    /** The mic's tone wanted for the orb, or not. His own voice's comes whenever it plays. */
    listenTone(on) {
      if (micTone === !!on) return;
      micTone = !!on;
      win?.webContents.send('jester:voice-tone-want', { mic: micTone });
    }
  };
}

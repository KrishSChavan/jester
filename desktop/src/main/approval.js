/**
 * The assistant's question — "Type “hello” in “Message”, then Enter?" — as a
 * small window of its own, just above the voice pill, with Allow and Don't.
 * A question with an answer of the user's own ("Which profile should I use?")
 * has a button for each way to answer it instead, and one to leave it.
 *
 * The overlay lets every click through to the apps below it, and asking it to
 * take some didn't work: a click on its Allow landed in the app underneath,
 * which came to the front. This window takes clicks itself, and without making
 * Jester the active app, so the app the assistant works in stays in front.
 *
 * Each question comes with its id (assistant.js ask), which a click sends back: an answer is only ever taken for the
 * question it was clicked on. Its page takes no click in the first half second a question is up (answer-timing.js
 * ARM_MS): a click meant for what was there before it isn't an Allow.
 */

import { BrowserWindow, screen } from 'electron';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ARM_MS } from './answer-timing.js';
import { postTo } from './chrome-bridge.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const PRELOAD = path.join(here, '../preload/chrome-shim.cjs');
const PAGE = 'jester://app/overlay/approval.html';
const WIDTH = 600;
const HEIGHT = 64;
/** With a row of answers under the question. */
const HEIGHT_OPTIONS = 112;
/** Its bottom edge above the usable area's: clear of the voice pill (24 px up and 34 tall, 50 with a step on two lines) and a gap. */
const ABOVE = 84;

export function createApprovalPrompt() {
  let win = null;
  let text = '';
  /** The ways to answer it, for a question that isn't a yes or a no; `open`: it is one of those, with or without any. */
  let options = [];
  let open = false;
  /** The question's id, sent back with a click on it. */
  let id = '';

  /** Over the display with the pointer, centred, above the Dock. */
  function place() {
    const area = screen.getDisplayNearestPoint(screen.getCursorScreenPoint()).workArea;
    const height = options.length ? HEIGHT_OPTIONS : HEIGHT;
    return { width: WIDTH, height, x: Math.round(area.x + (area.width - WIDTH) / 2), y: Math.round(area.y + area.height - height - ABOVE) };
  }
  const told = () => ({ type: 'jester/approval-text', text, options, open, id, armMs: ARM_MS });

  return {
    /**
     * @param {{options?:string[], open?:boolean}} [more]  a question answered in the user's own words: its options, if it has any
     * @param {{id?:string}} [asked]  the question's own id
     */
    show(question, more = {}, asked = {}) {
      text = question;
      id = String(asked?.id || '');
      options = Array.isArray(more?.options) ? more.options.map(String).slice(0, 4) : [];
      open = more?.open === true || options.length > 0;
      if (win && !win.isDestroyed()) {
        win.setBounds(place());
        postTo(win.webContents, told());
        win.showInactive();
        return;
      }
      win = new BrowserWindow({
        ...place(),
        transparent: true,
        frame: false,
        hasShadow: false,
        resizable: false,
        movable: false,
        minimizable: false,
        maximizable: false,
        fullscreenable: false,
        // Clicks reach it; Jester doesn't become the active app.
        focusable: false,
        acceptFirstMouse: true,
        skipTaskbar: true,
        show: false,
        type: process.platform === 'darwin' ? 'panel' : 'toolbar',
        webPreferences: { preload: PRELOAD, contextIsolation: true, sandbox: true }
      });
      win.setAlwaysOnTop(true, 'screen-saver');
      win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true, skipTransformProcessType: true });
      const shown = win;
      shown.webContents.once('did-finish-load', () => {
        if (shown.isDestroyed()) return;
        postTo(shown.webContents, told());
        shown.showInactive();
      });
      shown.loadURL(PAGE);
    },
    hide() {
      if (win && !win.isDestroyed()) win.destroy();
      win = null;
    }
  };
}

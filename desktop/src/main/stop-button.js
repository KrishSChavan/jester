/**
 * The × beside the voice pill. It comes when the pointer is on the pill or near it, and goes when the pointer leaves.
 * A click hides the pill until he's next called (the user, 2026-12-05: "give me the option to hide the pill whenever
 * with the x"). While the assistant works it asks first: Hide, which leaves the task running out of sight, or Stop
 * task. Until then the × was only there during a task, and asked "Stop automation?", Yes or No.
 *
 * A window of its own, like the assistant's question (approval.js): the overlay
 * lets every click through, and can't tell where the pointer is. It takes clicks
 * without making Jester the active app, so the app the task works in stays in front.
 *
 * It stays where it is while the assistant reads the screen, when the overlay blinks out:
 * a click must never fall through to the app below. So it sits at a lower window
 * level than the overlay, away from what stopped those reads (README).
 *
 * The pill itself is clicked through a window of its own over it, made and shown with the × (the user, 2026-12-08:
 * clicking the orb toggles listening, the pill's too): it draws nothing but a faint ring on hover, and a click on it
 * goes to `onOrb`. Only with an `onOrb` to go to.
 *
 * The pill is the size of its words, and they change as he works (overlay.js fitPill). While the × is up the pointer
 * is on its way to it, so `onAim` says when it comes and goes, and the pill gets no smaller meanwhile: a × that moved
 * from under a click would let it fall on the app below.
 */

import { BrowserWindow, screen } from 'electron';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { postTo } from './chrome-bridge.js';
import { besidePill, nearPill } from './pill-math.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const PRELOAD = path.join(here, '../preload/chrome-shim.cjs');
const PAGE = 'jester://app/overlay/stop.html';
const BEAD_PAGE = 'jester://app/overlay/bead.html';
/** The × alone, and its two choices: what stop.css draws, with room around the ×. */
const BUTTON = { width: 30, height: 30 };
const CHOICE = { width: 172, height: 34 };
/** How often the pointer is looked for while the pill is up. */
const WATCH_MS = 120;
/** The pointer gone from the pill for this long, and the × goes: its choices are given a little longer. */
const AWAY_MS = 600;
const CHOICE_AWAY_MS = 3000;

/**
 * @param {object} deps
 * @param {() => void} deps.onStop  Stop task, clicked
 * @param {() => void} deps.onHide  the pill is to be hidden until he's next called
 * @param {(() => void)|null} [deps.onOrb]  the pill itself, clicked: listening goes on or off (main.js orbTapped)
 * @param {((on:boolean) => void)|null} [deps.onAim]  the × has come (true) or gone (false): the pointer is at the pill, or has left
 * @param {() => {x:number, y:number}} [deps.pointer]  where the pointer is on the screen
 */
export function createStopButton({ onStop, onHide, onOrb = null, onAim = null, pointer = () => screen.getCursorScreenPoint(), now = Date.now }) {
  let win = null;
  /** The window over the pill, for clicking the pill itself: made with the ×, when there's an `onOrb`. */
  let bead = null;
  /** The window is on the screen, not only made. */
  let shown = false;
  let asking = false;
  /** A task is at work: the × asks whether to hide or to stop it. */
  let working = false;
  /** Where the pill is on the screen while it's up: its right end at its middle, and its size (overlay.js). */
  let pill = null;
  let watch = null;
  let awaySince = 0;

  function place() {
    const area = screen.getDisplayNearestPoint({ x: Math.round(pill.x), y: Math.round(pill.y) }).workArea;
    return besidePill(pill, asking ? CHOICE : BUTTON, area);
  }

  const up = () => !!win && !win.isDestroyed();
  const beadUp = () => !!bead && !bead.isDestroyed();

  /** The pill's own box on the screen: from its right end back by its width, level with its middle. */
  const overPill = () => ({ x: Math.round(pill.x - pill.width), y: Math.round(pill.y - pill.height / 2), width: Math.max(1, Math.round(pill.width)), height: Math.max(1, Math.round(pill.height)) });

  /** A panel that takes clicks without making Jester the active app, at `bounds`, loading `page`. */
  function panel(bounds, page) {
    const made = new BrowserWindow({
      ...bounds,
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
    made.setAlwaysOnTop(true, 'pop-up-menu');
    made.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true, skipTransformProcessType: true });
    made.loadURL(page);
    return made;
  }

  function ask(on) {
    asking = on;
    if (!up()) return;
    win.setBounds(place());
    postTo(win.webContents, { type: 'jester/stop-asking', asking });
  }

  function drop() {
    if (up()) win.destroy();
    if (beadUp()) bead.destroy();
    win = null;
    bead = null;
    if (shown) onAim?.(false);
    shown = false;
    asking = false;
    awaySince = 0;
  }

  function reveal() {
    if (shown) return;
    shown = true;
    onAim?.(true);
    if (onOrb) {
      if (beadUp()) {
        bead.setBounds(overPill());
        bead.showInactive();
      } else {
        // Made before the ×, so the × is the newest window (as it always was).
        const made = (bead = panel(overPill(), BEAD_PAGE));
        made.webContents.once('did-finish-load', () => {
          if (!made.isDestroyed() && made === bead && shown) made.showInactive();
        });
      }
    }
    if (up()) {
      win.setBounds(place());
      return win.showInactive();
    }
    const made = (win = panel(place(), PAGE));
    made.webContents.once('did-finish-load', () => {
      // The pointer may have left, or the pill gone, while it loaded.
      if (!made.isDestroyed() && made === win && shown) made.showInactive();
    });
  }

  function conceal() {
    if (!shown) return;
    shown = false;
    onAim?.(false);
    awaySince = 0;
    if (asking) ask(false);
    if (up()) win.hide();
    if (beadUp()) bead.hide();
  }

  /** The pointer, looked for: the × comes while it's on the pill, and goes a moment after it's left. */
  function look() {
    if (!pill) return;
    if (nearPill(pointer(), pill, place())) {
      awaySince = 0;
      return reveal();
    }
    if (!shown) return;
    awaySince ||= now();
    if (now() - awaySince >= (asking ? CHOICE_AWAY_MS : AWAY_MS)) conceal();
  }

  return {
    /** A task is at work: the × asks whether it's to be hidden or stopped. */
    show() {
      working = true;
    },

    /** No task is at work: the × hides the pill, and that's all. */
    hide() {
      working = false;
      if (asking) ask(false);
    },

    /**
     * The pill is up, moved or changed size: {x, y, width, height}, its right end at its middle. Null: it's gone,
     * and so is the ×.
     */
    anchor(rect) {
      pill = rect && Number.isFinite(rect.x) && Number.isFinite(rect.y) ? { x: rect.x, y: rect.y, width: Number(rect.width) || 0, height: Number(rect.height) || 0 } : null;
      if (!pill) {
        clearInterval(watch);
        watch = null;
        return drop();
      }
      if (up()) win.setBounds(place());
      if (beadUp()) bead.setBounds(overPill());
      if (!watch) {
        watch = setInterval(look, WATCH_MS);
        // Never what keeps the app (or a test) alive.
        watch.unref?.();
      }
    },

    /** One look for the pointer now, without waiting on the clock: tests, and the self-test. */
    look,

    /**
     * A click on the page: 'x' (the ×), 'hide' or 'stop'; or 'orb', the pill itself, which leaves it all where it is.
     * One that arrives after the window went is too late.
     */
    clicked(op) {
      if (op === 'orb') {
        if (onOrb && beadUp() && shown) onOrb();
        return;
      }
      if (!up() || !shown) return;
      if (op === 'x' && working) return ask(true);
      if (op === 'x' || op === 'hide') {
        drop();
        onHide();
      } else if (op === 'stop') {
        drop();
        onStop();
      }
    }
  };
}

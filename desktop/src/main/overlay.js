/**
 * The overlay: one transparent, click-through window over each display,
 * above everything (full-screen apps included), that never takes focus. It
 * draws Jester's feedback — how long a pose has been held, what an action
 * just did — and, from phase 3, the cursor.
 *
 * Feedback goes to the display the user is working on, taken to be the one
 * with the mouse pointer.
 */

import { BrowserWindow, screen } from 'electron';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { post, postTo } from './chrome-bridge.js';
import { toDipFrame } from './driver.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const PRELOAD = path.join(here, '../preload/chrome-shim.cjs');
const PAGE = 'jester://app/overlay/overlay.html';
/** The longest any mark of the assistant's stays up: longer than a question waits (assistant.js APPROVAL_MS). */
const MARK_MOST_MS = 5 * 60_000;

function makeWindow(display) {
  const win = new BrowserWindow({
    ...display.bounds,
    transparent: true,
    frame: false,
    hasShadow: false,
    resizable: false,
    movable: false,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    focusable: false,
    skipTaskbar: true,
    show: false,
    // A panel on macOS can float over other apps' full-screen spaces.
    type: process.platform === 'darwin' ? 'panel' : 'toolbar',
    webPreferences: { preload: PRELOAD, contextIsolation: true, sandbox: true, backgroundThrottling: false }
  });
  // Every click goes through to the apps below. (The assistant's question,
  // which needs clicks, has a window of its own: approval.js.)
  win.setIgnoreMouseEvents(true);
  win.setAlwaysOnTop(true, 'screen-saver');
  // skipTransformProcessType: don't let this put Jester back in the Dock.
  win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true, skipTransformProcessType: true });
  win.loadURL(`${PAGE}?display=${display.id}`);
  win.once('ready-to-show', () => win.showInactive());
  return win;
}

export function createOverlays() {
  const windows = new Map();
  let active = null;
  let showHud = true;

  function build() {
    const displays = screen.getAllDisplays();
    for (const [id, win] of windows) {
      if (displays.some((display) => display.id === id)) continue;
      win.destroy();
      windows.delete(id);
    }
    for (const display of displays) {
      const win = windows.get(display.id);
      if (win) win.setBounds(display.bounds);
      else {
        const created = makeWindow(display);
        windows.set(display.id, created);
        created.webContents.on('did-finish-load', () => {
          // track() may have picked a display before this renderer subscribed.
          // Restore that cached selection so feedback can appear when the app
          // is later hidden without requiring the pointer to change displays.
          postTo(created.webContents, { type: 'jester/overlay-active', display: active, showHud });
        });
      }
    }
    active = null;
  }
  screen.on('display-added', build);
  screen.on('display-removed', build);
  screen.on('display-metrics-changed', build);
  build();

  const cursorDisplay = () => screen.getDisplayNearestPoint(screen.getCursorScreenPoint()).id;
  /** The overlay over a point, and the point in that overlay's own coordinates. */
  function over(point) {
    const id = screen.getDisplayNearestPoint({ x: Math.round(point.x), y: Math.round(point.y) }).id;
    const win = windows.get(id);
    if (!win || win.isDestroyed()) return null;
    // macOS keeps the window below the menu bar, so it may not start at the display's corner.
    const bounds = win.getBounds();
    return { id, win, x: point.x - bounds.x, y: point.y - bounds.y };
  }
  let cursorOn = null;
  let outlinedOn = null;
  /** The assistant's marks on screen (`marks`), by id: the display each is on, and its timer when it goes by itself. */
  const marked = new Map();
  let marksMade = 0;
  const dropMark = (id) => {
    const one = marked.get(id);
    if (!one) return;
    clearTimeout(one.timer);
    marked.delete(id);
    const win = windows.get(one.on);
    if (win && !win.isDestroyed()) postTo(win.webContents, { type: 'jester/overlay-mark', id, hidden: true });
  };
  const hideCursor = () => {
    const win = cursorOn === null ? null : windows.get(cursorOn);
    if (win && !win.isDestroyed()) postTo(win.webContents, { type: 'jester/overlay-cursor', hidden: true });
    cursorOn = null;
  };

  return {
    /** The ring around the real cursor: where it is, how closed the hand is. null hides it. */
    cursor(state) {
      if (!state) return hideCursor();
      const target = over(state);
      if (!target) return;
      if (cursorOn !== null && cursorOn !== target.id) hideCursor();
      cursorOn = target.id;
      postTo(target.win.webContents, { type: 'jester/overlay-cursor', ...state, x: target.x, y: target.y });
    },
    /** A point on a display's overlay, on the screen. */
    toScreen(id, point) {
      const win = windows.get(id);
      if (!win || win.isDestroyed()) return null;
      const bounds = win.getBounds();
      return { x: bounds.x + point.x, y: bounds.y + point.y };
    },
    /** The outline round a window being carried ({x, y, w, h}), on the display most of it is on. null hides it. */
    outline(frame) {
      const target = frame && over({ x: frame.x + frame.w / 2, y: frame.y + frame.h / 2 });
      if (outlinedOn !== null && outlinedOn !== target?.id) {
        const win = windows.get(outlinedOn);
        if (win && !win.isDestroyed()) postTo(win.webContents, { type: 'jester/overlay-outline', hidden: true });
      }
      outlinedOn = target ? target.id : null;
      if (target) postTo(target.win.webContents, { type: 'jester/overlay-outline', x: target.x - frame.w / 2, y: target.y - frame.h / 2, w: frame.w, h: frame.h });
    },
    /** A click's ripple, where it landed. */
    ripple(point) {
      const target = over(point);
      if (target) postTo(target.win.webContents, { type: 'jester/overlay-ripple', x: target.x, y: target.y });
    },
    /**
     * What the assistant draws of where it acts (agent/host.js), given in the driver's coordinates (screen pixels on
     * Windows, points on a Mac) and drawn in each display's own: a ripple where a click lands, an outline held on the
     * control a question is about (tone 'ask'), and show mode's numbered points ('show', then 'done' once the next is
     * up). A mark stays until it's taken down, or for `ms`; at most MARK_MOST_MS whatever it is, so none is left up.
     */
    marks: {
      ripple(point) {
        const at = point && Number.isFinite(point.x) && Number.isFinite(point.y) ? toDipFrame(screen, { x: point.x, y: point.y, w: 0, h: 0 }) : null;
        if (!at) return;
        const target = over(at);
        if (target) postTo(target.win.webContents, { type: 'jester/overlay-ripple', x: target.x, y: target.y, mark: true });
      },
      /** @returns {string|null} the mark's id: `id` when one is given (it's redrawn), else a new one */
      mark(frame, { label = '', step = 0, tone = 'show', ms = 0, id = '' } = {}) {
        const dip = frame && [frame.x, frame.y, frame.w, frame.h].every(Number.isFinite) && frame.w > 0 && frame.h > 0 ? toDipFrame(screen, frame) : null;
        const target = dip && over({ x: dip.x + dip.w / 2, y: dip.y + dip.h / 2 });
        if (!target) return null;
        const key = id && marked.has(id) ? id : `m${(marksMade += 1)}`;
        const was = marked.get(key);
        if (was && was.on !== target.id) dropMark(key);
        clearTimeout(was?.timer);
        const timer = setTimeout(() => dropMark(key), ms > 0 ? Math.min(ms, MARK_MOST_MS) : MARK_MOST_MS);
        marked.set(key, { on: target.id, timer });
        postTo(target.win.webContents, {
          type: 'jester/overlay-mark',
          id: key,
          x: target.x - dip.w / 2,
          y: target.y - dip.h / 2,
          w: dip.w,
          h: dip.h,
          label: String(label || '').slice(0, 200),
          step: Number.isInteger(step) && step > 0 ? step : 0,
          tone: ['ask', 'show', 'done'].includes(tone) ? tone : 'show'
        });
        return key;
      },
      unmark: (id) => dropMark(id),
      clear() {
        for (const id of [...marked.keys()]) dropMark(id);
      }
    },
    /**
     * Runs `task` with every overlay hidden: macOS's accessibility lookups
     * stop at an Electron window drawn over everything, click-through or not.
     */
    async whileHidden(task) {
      const shown = [...windows.values()].filter((win) => !win.isDestroyed() && win.isVisible());
      for (const win of shown) win.hide();
      try {
        return await task();
      } finally {
        for (const win of shown) if (!win.isDestroyed()) win.showInactive();
      }
    },
    /** Re-reads which display has the pointer; cheap enough to call often. */
    track(hud = showHud) {
      const id = cursorDisplay();
      if (id === active && hud === showHud) return;
      active = id;
      showHud = hud;
      post({ type: 'jester/overlay-active', display: id, showHud });
    },
    /** A short message on the active display. `tone`: 'info' | 'warn'. */
    toast(text, { tone = 'info', detail = '' } = {}) {
      const win = windows.get(active ?? cursorDisplay());
      if (win && !win.isDestroyed()) postTo(win.webContents, { type: 'jester/overlay-toast', text, tone, detail });
    },
    windows: () => [...windows.values()],
    /** The overlay on the display with the pointer. */
    activeWindow: () => windows.get(active ?? cursorDisplay()) || null,
    destroy() {
      for (const one of marked.values()) clearTimeout(one.timer);
      marked.clear();
      for (const win of windows.values()) if (!win.isDestroyed()) win.destroy();
      windows.clear();
    }
  };
}

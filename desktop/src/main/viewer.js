/**
 * The Mac's small viewer: the pictures or videos he found, in a window of their own over what the user's doing, for
 * when they asked aloud and only his pill is up. It's put away with its ×, or by "close it".
 *
 * It takes clicks without making Jester the active app, like the assistant's question (approval.js). It sits at a lower
 * level than that question and the pill, so neither is ever under it, and clear of where both go: a video is watched
 * for a long while, and questions come meanwhile. At that level it doesn't stop the assistant reading other apps'
 * windows either (README: only windows at the overlay's level were seen to), so it needn't blink out for that.
 *
 * What it shows is drawn by the same code as in his window (home/gallery.js). Its page is told what to do with a
 * `jester/gallery` message and says when it has really done it; it also says how much room it needs (`look`).
 */

import { BrowserWindow, screen } from 'electron';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { postTo } from './chrome-bridge.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const PRELOAD = path.join(here, '../preload/chrome-shim.cjs');
const PAGE = 'jester://app/overlay/viewer.html';
/** The small pictures, to choose from: this wide, and as tall as they are, up to this. */
const GRID = { width: 460, most: 520 };
const PLAY_WIDTH = 640;
/** "Make it bigger": this much of the screen's width. */
const BIG = 0.7;
/** Room left at the bottom for the pill and, above it, the assistant's question (approval.js: 84 px up, 112 tall at most). */
const CLEAR = 84 + 112 + 12;
const MARGIN = 12;
/** How long its page has to do what it was told: long enough for the window to load and a player to come up. */
const ASK_MS = 6000;
/** Every message to its page is numbered this way, so one meant for his window is never taken for its own. */
const ASKED = 'viewer-';

/**
 * How big it is for what it shows, whole on the screen it's on.
 * @param {{mode:'grid'|'play'|'big', around:number}} look  `around`: the height of what isn't the video (its bars), or of the whole grid
 * @param {{x:number, y:number, width:number, height:number}} area  the screen's usable area
 */
export function viewerSize({ mode, around }, area) {
  const most = { width: area.width - 2 * MARGIN, height: area.height - CLEAR - MARGIN };
  if (mode === 'grid') return { width: Math.min(GRID.width, most.width), height: Math.round(Math.max(120, Math.min(around, GRID.most, most.height))) };
  const wanted = mode === 'big' ? Math.max(PLAY_WIDTH, area.width * BIG) : PLAY_WIDTH;
  // As wide as leaves its height, at 16:9, on the screen too.
  const width = Math.round(Math.min(wanted, most.width, ((most.height - around) * 16) / 9));
  return { width, height: Math.round((width * 9) / 16 + around) };
}

/**
 * Where it goes: centred over the pill, above it and the assistant's question. Where the user dragged it, it stays,
 * growing and shrinking about its middle and its bottom edge, and is only ever brought back on to the screen.
 * @param {{width:number, height:number}} size
 * @param {{x:number, width:number, bottom:number}|null} at  where the user put it, or null
 */
export function viewerPlace(size, area, pill = null, at = null) {
  const middle = at ? at.x + at.width / 2 : pill ? pill.x - (pill.width || 0) / 2 : area.x + area.width / 2;
  const bottom = at ? at.bottom : area.y + area.height - CLEAR;
  const within = (value, low, high) => Math.round(Math.max(low, Math.min(value, high)));
  return {
    ...size,
    x: within(middle - size.width / 2, area.x + MARGIN, area.x + area.width - size.width - MARGIN),
    y: within(bottom - size.height, area.y + MARGIN, area.y + area.height - size.height - MARGIN)
  };
}

/** The players' own pages (home/gallery.js makes their addresses). */
const PLAYERS = ['https://www.youtube-nocookie.com/embed/*', 'https://www.youtube.com/embed/*', 'https://player.vimeo.com/video/*', 'https://*.dailymotion.com/*', 'https://www.tiktok.com/player/*'];

/**
 * YouTube's player won't play for a page that doesn't say where it is ("Error 153"), and a jester:// page's requests
 * never do. So a player asked for with no Referer gets one. A page that has one, his website in its window, keeps it.
 * @param {Electron.Session} session
 */
export function installPlayerReferrer(session) {
  session.webRequest.onBeforeSendHeaders({ urls: PLAYERS }, ({ requestHeaders }, done) => {
    const has = Object.keys(requestHeaders).some((name) => name.toLowerCase() === 'referer' && requestHeaders[name]);
    done({ requestHeaders: has ? requestHeaders : { ...requestHeaders, Referer: 'https://jester.app/' } });
  });
}

/**
 * @param {object} deps
 * @param {(url:string) => void} deps.openExternal  a link in it, or the player's "Watch on YouTube": the user's browser
 * @param {(one:{id:string, n:number, card:object}) => void} [deps.onOpened]  the user opened one by hand
 * @param {(one:{id:string}) => void} [deps.onClosed]  the user put it away. Not when they go from one back to the
 *   small ones: "close it" still means what's up
 */
export function createViewer({ openExternal, onOpened = () => undefined, onClosed = () => undefined, log = () => undefined, askMs = ASK_MS }) {
  let win = null;
  /** Its page is there to be told things. */
  let ready = null;
  let card = null;
  let pill = null;
  /** What it shows, as its page last said, and where it was put for it. */
  let look = null;
  let placed = null;
  let dragged = false;
  let ducked = false;
  let asks = 0;
  const waiting = new Map();

  const up = () => !!win && !win.isDestroyed();

  function place() {
    const now = placed && win.getBounds();
    if (now && (now.x !== placed.x || now.y !== placed.y)) dragged = true;
    const from = dragged ? { x: now.x + now.width / 2, y: now.y + now.height / 2 } : pill || screen.getCursorScreenPoint();
    const area = screen.getDisplayNearestPoint({ x: Math.round(from.x), y: Math.round(from.y) }).workArea;
    win.setBounds(viewerPlace(viewerSize(look, area), area, pill, dragged ? { x: now.x, width: now.width, bottom: now.y + now.height } : null));
    // As the system has it, so only a drag since then counts as one.
    placed = win.getBounds();
  }

  function make() {
    const made = (win = new BrowserWindow({
      width: PLAY_WIDTH,
      height: 400,
      transparent: true,
      frame: false,
      hasShadow: false,
      resizable: false,
      // By its top edge (viewer.css).
      movable: true,
      minimizable: false,
      maximizable: false,
      fullscreenable: false,
      // Clicks reach it; Jester doesn't become the active app.
      focusable: false,
      acceptFirstMouse: true,
      skipTaskbar: true,
      show: false,
      type: process.platform === 'darwin' ? 'panel' : 'toolbar',
      webPreferences: { preload: PRELOAD, contextIsolation: true, sandbox: true, backgroundThrottling: false }
    }));
    made.setAlwaysOnTop(true, 'floating');
    made.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true, skipTransformProcessType: true });
    made.webContents.setWindowOpenHandler(({ url }) => {
      if (/^https?:\/\//.test(url)) openExternal(url);
      return { action: 'deny' };
    });
    made.webContents.on('will-navigate', (event) => event.preventDefault());
    made.webContents.on('render-process-gone', (_event, details) => {
      log('viewer: its page is gone:', details?.reason);
      if (made === win) shut();
    });
    ready = made.loadURL(PAGE);
    return made;
  }

  /** Gone, and its player with it: a window only hidden would play on. */
  function drop() {
    if (up()) win.destroy();
    win = ready = card = look = placed = null;
    dragged = false;
    for (const done of [...waiting.values()]) done({ ok: false });
  }

  /** Put away with its ×, or its page is gone. */
  function shut() {
    const id = card?.id;
    drop();
    if (id) onClosed({ id });
  }

  return {
    /**
     * Do this in it: 'show' (its card's small pictures) and 'open' (item `n` of its card) bring it up.
     * @param {{op:string, card?:object, n?:number}} asked
     * @returns {Promise<{ok:boolean, text?:string}>} ok only once it's really done
     */
    async ask({ op, card: next = null, n }) {
      const brings = (op === 'show' || op === 'open') && !!next;
      if (!brings && !up()) return { ok: false };
      if (op === 'close') {
        drop();
        return { ok: true };
      }
      if (brings) {
        if (!up()) make();
        card = next;
      }
      const shown = win;
      const id = `${ASKED}${(asks += 1)}`;
      const answer = new Promise((resolve) => {
        const timer = setTimeout(() => done({ ok: false }), askMs);
        const done = (reply) => {
          clearTimeout(timer);
          waiting.delete(id);
          resolve(reply);
        };
        waiting.set(id, done);
      });
      ready.then(
        () => {
          if (shown !== win || !waiting.has(id)) return;
          postTo(win.webContents, { type: 'jester/gallery', op: 'duck', ask: id, on: ducked });
          postTo(win.webContents, { type: 'jester/gallery', op, ask: id, ...(card ? { card } : {}), ...(n ? { n } : {}) });
        },
        (err) => {
          // Put away while it was loading: that's no fault of the page's.
          if (!waiting.has(id)) return;
          log('viewer: its page wouldn’t load:', err?.message || err);
          waiting.get(id)?.({ ok: false });
        }
      );
      const reply = await answer;
      // Never came up: nothing's left to come up later, over whatever they're doing by then. One that's up stays: a
      // video its site won't have played here is on it with its link.
      if (!reply.ok && shown === win && up() && !win.isVisible()) drop();
      return reply;
    },

    /** A `jester/gallery` message from its page (main.js: when its sender is `owns`). */
    message({ op, ask, ok, n, text, id, mode, around, grid } = {}) {
      if (!up()) return;
      if (op === 'did') waiting.get(ask)?.({ ok: ok === true, ...(grid === true ? { grid: true } : {}), ...(typeof text === 'string' && text ? { text: text.slice(0, 200) } : {}) });
      else if (op === 'look' && ['grid', 'play', 'big'].includes(mode) && Number.isFinite(around)) {
        look = { mode, around: Math.max(0, around) };
        place();
        if (!win.isVisible()) win.showInactive();
      } else if (op === 'opened' && id === card?.id && card.items.some((item) => item.n === n)) onOpened({ id, n, card });
      else if (op === 'shut') shut();
    },

    owns: (contents) => up() && contents === win.webContents,

    /** He's talking, or listening: what plays is turned down meanwhile. */
    duck(on) {
      ducked = on === true;
      if (up()) postTo(win.webContents, { type: 'jester/gallery', op: 'duck', ask: ASKED, on: ducked });
    },

    /** Where the pill is: its right end at its middle, with its size. Null (it's gone): where it last was. */
    anchor(at) {
      if (at && Number.isFinite(at.x) && Number.isFinite(at.y)) pill = at;
    },

    hide: drop,

    get visible() {
      return up() && win.isVisible();
    },

    windows: () => (up() ? [win] : [])
  };
}

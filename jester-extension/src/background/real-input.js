/**
 * Chrome's own mouse and keyboard, through chrome.debugger, for the length of one
 * voice task. Sites receive trusted input — hover, press, typing — exactly as from
 * a person, which synthetic DOM events cannot promise: a page can ignore those, and
 * anything that waits for a real mouse move never sees one. The page script still
 * chooses where, and confirms the approved target is under the real pointer before
 * any press. Chrome shows "Jester started debugging this browser" while attached.
 *
 * The API is read when used, not when this module loads, so a worker without the
 * permission (or a test without the mock) simply reports real input unavailable.
 */
const PROTOCOL = '1.3';
const KEY_CODES = { Enter: 13, Escape: 27, Tab: 9, ' ': 32, Backspace: 8, Delete: 46, ArrowLeft: 37,
  ArrowUp: 38, ArrowRight: 39, ArrowDown: 40, Home: 36, End: 35, PageUp: 33, PageDown: 34 };
const KEY_TEXT = { Enter: '\r', ' ': ' ' };

/** keyDown/keyUp for one key the agent may press; text keys carry their text so pages see input. */
export function keyEvents(key) {
  const name = key === 'Space' ? ' ' : key;
  if (Object.hasOwn(KEY_CODES, name)) {
    const text = KEY_TEXT[name];
    const base = { key: name, code: name === ' ' ? 'Space' : name,
      windowsVirtualKeyCode: KEY_CODES[name], nativeVirtualKeyCode: KEY_CODES[name] };
    return [{ ...base, type: text ? 'keyDown' : 'rawKeyDown', ...(text ? { text, unmodifiedText: text } : {}) },
      { ...base, type: 'keyUp' }];
  }
  if (typeof name === 'string' && /^[\p{L}\p{N}]$/u.test(name)) {
    const upper = name.toUpperCase();
    const ascii = /^[A-Z0-9]$/.test(upper);
    const base = { key: name, code: !ascii ? '' : /\d/.test(upper) ? `Digit${upper}` : `Key${upper}`,
      windowsVirtualKeyCode: ascii ? upper.charCodeAt(0) : 0, nativeVirtualKeyCode: ascii ? upper.charCodeAt(0) : 0 };
    return [{ ...base, type: 'keyDown', text: name, unmodifiedText: name }, { ...base, type: 'keyUp' }];
  }
  throw new Error('Unsupported key');
}

// ---------------------------------------------------------------------------
// The keyboard as the Claude-style agent uses it: any key, with modifiers ("cmd+a"), and typing a key at a time
// ---------------------------------------------------------------------------

/** CDP's modifier bits. */
export const MODIFIERS = Object.freeze({ alt: 1, option: 1, ctrl: 2, control: 2, meta: 4, cmd: 4, command: 4, super: 4, win: 4, shift: 8 });
const NAMED = {
  enter: ['Enter', 'Enter', 13, '\r'], return: ['Enter', 'Enter', 13, '\r'], tab: ['Tab', 'Tab', 9], escape: ['Escape', 'Escape', 27],
  esc: ['Escape', 'Escape', 27], backspace: ['Backspace', 'Backspace', 8], delete: ['Delete', 'Delete', 46], del: ['Delete', 'Delete', 46],
  space: [' ', 'Space', 32, ' '], arrowup: ['ArrowUp', 'ArrowUp', 38], up: ['ArrowUp', 'ArrowUp', 38],
  arrowdown: ['ArrowDown', 'ArrowDown', 40], down: ['ArrowDown', 'ArrowDown', 40], arrowleft: ['ArrowLeft', 'ArrowLeft', 37],
  left: ['ArrowLeft', 'ArrowLeft', 37], arrowright: ['ArrowRight', 'ArrowRight', 39], right: ['ArrowRight', 'ArrowRight', 39],
  home: ['Home', 'Home', 36], end: ['End', 'End', 35], pageup: ['PageUp', 'PageUp', 33], pagedown: ['PageDown', 'PageDown', 34],
  insert: ['Insert', 'Insert', 45]
};
for (let n = 1; n <= 12; n++) NAMED[`f${n}`] = [`F${n}`, `F${n}`, 111 + n];
/** Punctuation: [code, keyCode, shifted]. The shifted character is the same key with Shift held. */
const PUNCTUATION = { '-': ['Minus', 189, '_'], '=': ['Equal', 187, '+'], '[': ['BracketLeft', 219, '{'], ']': ['BracketRight', 221, '}'],
  '\\': ['Backslash', 220, '|'], ';': ['Semicolon', 186, ':'], "'": ['Quote', 222, '"'], ',': ['Comma', 188, '<'], '.': ['Period', 190, '>'],
  '/': ['Slash', 191, '?'], '`': ['Backquote', 192, '~'] };
const SHIFTED_DIGITS = ')!@#$%^&*(';
/** Editing a Mac does from its shortcuts rather than from the key: Chrome needs the command named. */
const MAC_COMMANDS = { 'meta+a': ['selectAll'], 'meta+c': ['copy'], 'meta+x': ['cut'], 'meta+v': ['paste'], 'meta+z': ['undo'],
  'meta+shift+z': ['redo'], 'meta+ArrowLeft': ['moveToBeginningOfLine'], 'meta+ArrowRight': ['moveToEndOfLine'],
  'meta+ArrowUp': ['moveToBeginningOfDocument'], 'meta+ArrowDown': ['moveToEndOfDocument'], 'alt+ArrowLeft': ['moveWordLeft'],
  'alt+ArrowRight': ['moveWordRight'], 'meta+shift+ArrowLeft': ['moveToBeginningOfLineAndModifySelection'],
  'meta+shift+ArrowRight': ['moveToEndOfLineAndModifySelection'], 'alt+shift+ArrowLeft': ['moveWordLeftAndModifySelection'],
  'alt+shift+ArrowRight': ['moveWordRightAndModifySelection'], 'meta+Backspace': ['deleteToBeginningOfLine'],
  'alt+Backspace': ['deleteWordBackward'] };

/** One character as the key that types it: {key, code, keyCode, text, shift}; null when no key does (é, emoji). */
export function keyForCharacter(char) {
  if (char === '\n' || char === '\r') return { key: 'Enter', code: 'Enter', keyCode: 13, text: '\r', shift: false };
  if (char === ' ') return { key: ' ', code: 'Space', keyCode: 32, text: ' ', shift: false };
  if (char === '\t') return { key: 'Tab', code: 'Tab', keyCode: 9, text: '', shift: false };
  if (/^[a-z]$/.test(char)) return { key: char, code: `Key${char.toUpperCase()}`, keyCode: char.toUpperCase().charCodeAt(0), text: char, shift: false };
  if (/^[A-Z]$/.test(char)) return { key: char, code: `Key${char}`, keyCode: char.charCodeAt(0), text: char, shift: true };
  if (/^[0-9]$/.test(char)) return { key: char, code: `Digit${char}`, keyCode: char.charCodeAt(0), text: char, shift: false };
  const shiftedDigit = SHIFTED_DIGITS.indexOf(char);
  if (shiftedDigit >= 0) return { key: char, code: `Digit${shiftedDigit}`, keyCode: 48 + shiftedDigit, text: char, shift: true };
  for (const [plain, [code, keyCode, shifted]] of Object.entries(PUNCTUATION)) {
    if (char === plain) return { key: char, code, keyCode, text: char, shift: false };
    if (char === shifted) return { key: char, code, keyCode, text: char, shift: true };
  }
  return null;
}

/**
 * "cmd+shift+t", "Enter", "a", "ArrowDown": one key with what's held, as CDP sends it. Throws on a key it doesn't know,
 * with the reason in words the model can act on.
 */
export function parseCombo(combo, { mac = false } = {}) {
  const text = String(combo || '').trim();
  if (!text) throw new Error('No key was named.');
  const parts = text === '+' ? ['+'] : text.endsWith('++') ? [...text.slice(0, -2).split('+'), '+'] : text.split('+');
  let modifiers = 0;
  const held = [];
  let main = null;
  for (const raw of parts) {
    const part = raw.trim();
    const lower = part.toLowerCase();
    if (Object.hasOwn(MODIFIERS, lower) && parts.length > 1) {
      modifiers |= MODIFIERS[lower];
      continue;
    }
    if (main) throw new Error(`“${text}” names more than one key: hold modifiers with one key, like cmd+a; for keys one after another, put spaces between them.`);
    main = part;
  }
  if (!main) throw new Error(`“${text}” has modifiers but no key.`);
  let info;
  const named = NAMED[main.toLowerCase()];
  if (named) info = { key: named[0], code: named[1], keyCode: named[2], text: named[3] || '' };
  else if ([...main].length === 1) {
    const found = keyForCharacter(main);
    if (!found) throw new Error(`There's no key for “${main}”: type it instead.`);
    info = { ...found };
    if (found.shift) modifiers |= MODIFIERS.shift;
  } else if (Object.hasOwn(MODIFIERS, main.toLowerCase())) {
    info = { key: main[0].toUpperCase() + main.slice(1).toLowerCase(), code: '', keyCode: { 1: 18, 2: 17, 4: 91, 8: 16 }[MODIFIERS[main.toLowerCase()]], text: '' };
  } else throw new Error(`Unknown key “${main}”. Keys: Enter, Tab, Escape, Backspace, Delete, Space, arrows, Home, End, PageUp, PageDown, F1–F12, a letter or digit, with shift/ctrl/alt/cmd.`);
  // A shortcut types nothing: ctrl or cmd held means a command, not text.
  const command = modifiers & (MODIFIERS.ctrl | MODIFIERS.meta);
  const name = ['meta', 'alt', 'ctrl', 'shift'].filter((mod) => modifiers & MODIFIERS[mod]).join('+');
  const commands = mac ? MAC_COMMANDS[`${name ? `${name}+` : ''}${info.key.length === 1 ? info.key.toLowerCase() : info.key}`] || [] : [];
  return { key: info.key, code: info.code, keyCode: info.keyCode, text: command ? '' : info.text, modifiers, commands };
}

/**
 * @param onUserCancel called with the tab ID when the user dismisses Chrome's
 *        debugging bar, so the run in progress can stop asking for it.
 */
export function createRealInput({ api = () => globalThis.chrome?.debugger, onUserCancel } = {}) {
  /** tabId → { ready: Promise<boolean>, scale, last } */
  const sessions = new Map();
  /** tabId → a detach still in flight, which a new attach must wait out. */
  const detaching = new Map();
  /** Tabs whose debugging bar the user dismissed: not attached again behind their back, until a new attach() asks. */
  const dismissed = new Set();
  let listening = false;
  const debuggerApi = () => api();
  const command = (tabId, method, params) => debuggerApi().sendCommand({ tabId }, method, params);
  const mouse = (tabId, params) => command(tabId, 'Input.dispatchMouseEvent', params);
  const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
  /**
   * A debugger command that can't hang a task: a frozen page, or one whose debugger went away, answers in words.
   * Chrome dropped the session ("not attached"): attached again once and sent again, since it never arrived.
   */
  async function timed(tabId, method, params, ms = 10000) {
    const once = () => {
      let timer;
      return Promise.race([command(tabId, method, params), new Promise((_, reject) => {
        timer = setTimeout(() => reject(Object.assign(new Error(`The page didn’t answer in time (${method}). It may be busy or frozen.`), { code: 'cdp_timeout' })), ms);
      })]).finally(() => clearTimeout(timer));
    };
    try {
      return await once();
    } catch (error) {
      if (!/not attached|no tab with given id|target closed/i.test(String(error?.message || error))) throw error;
      // The user dismissed Chrome's debugging bar: that's "stop debugging", and the step in hand isn't finished by
      // attaching again (until 2026-12-11 it was, and the bar came straight back).
      if (dismissed.has(tabId)) throw Object.assign(new Error('The user turned off Jester’s control of this tab (Chrome’s debugging bar was dismissed).'), { code: 'debugger_dismissed' });
      sessions.delete(tabId);
      const api = debuggerApi();
      if (!api?.attach) throw error;
      await api.attach({ tabId }, PROTOCOL);
      sessions.set(tabId, { scale: 1, last: null, ready: Promise.resolve(true), focused: true });
      await command(tabId, 'Emulation.setFocusEmulationEnabled', { enabled: true }).catch(() => undefined);
      return once();
    }
  }

  function listen() {
    if (listening || !debuggerApi()?.onDetach?.addListener) return;
    listening = true;
    debuggerApi().onDetach.addListener((source, reason) => {
      sessions.delete(source?.tabId);
      if (reason === 'canceled_by_user') {
        dismissed.add(source?.tabId);
        onUserCancel?.(source?.tabId);
      }
    });
  }

  /** Where the page will see a point: debugger units are scaled until a trusted move proves them. */
  const scaled = (tabId, x, y) => {
    const scale = sessions.get(tabId)?.scale || 1;
    return { x: x * scale, y: y * scale };
  };

  return {
    supported: () => typeof debuggerApi()?.attach === 'function',
    attached: (tabId) => sessions.has(tabId),

    /** Attaches once per tab; false when Chrome or the page will not allow it. */
    async attach(tabId) {
      if (typeof debuggerApi()?.attach !== 'function') return false;
      listen();
      // Asked for afresh (a new task, or the run choosing to): the user's dismissal was of the task before.
      dismissed.delete(tabId);
      let session = sessions.get(tabId);
      if (!session) {
        const previous = detaching.get(tabId);
        session = { scale: 1, last: null, ready: Promise.resolve(previous)
          .then(() => debuggerApi().attach({ tabId }, PROTOCOL)).then(() => true, () => false) };
        sessions.set(tabId, session);
      }
      const ok = await session.ready;
      if (!ok && sessions.get(tabId) === session) sessions.delete(tabId);
      return ok && sessions.get(tabId) === session;
    },

    /** Detaches, which also takes Chrome's debugging bar away. */
    release(tabId) {
      const session = sessions.get(tabId);
      if (!session) return Promise.resolve();
      sessions.delete(tabId);
      const detach = session.ready
        .then((ok) => ok && debuggerApi()?.detach({ tabId }))
        .catch(() => undefined)
        .finally(() => { if (detaching.get(tabId) === detach) detaching.delete(tabId); });
      detaching.set(tabId, detach);
      return detach;
    },

    /**
     * Corrects the scale from where the page saw the pointer land, for pages whose
     * zoom makes debugger units differ from CSS pixels.
     */
    calibrate(tabId, wanted, seen) {
      const session = sessions.get(tabId);
      const axis = Math.abs(wanted.x) >= Math.abs(wanted.y) ? 'x' : 'y';
      if (!session || !(seen?.[axis] > 0) || !(wanted[axis] > 0)) return false;
      session.scale *= wanted[axis] / seen[axis];
      return Number.isFinite(session.scale) && session.scale > 0.2 && session.scale < 5;
    },

    async move(tabId, x, y) {
      const session = sessions.get(tabId);
      const at = scaled(tabId, x, y);
      // A move to where the pointer already rests may never reach the page as an event.
      if (session?.last && Math.abs(session.last.x - at.x) < 1 && Math.abs(session.last.y - at.y) < 1) {
        await mouse(tabId, { type: 'mouseMoved', x: at.x + 2, y: at.y + 2, button: 'none', buttons: 0 });
      }
      await mouse(tabId, { type: 'mouseMoved', x: at.x, y: at.y, button: 'none', buttons: 0 });
      if (session) session.last = at;
    },

    async press(tabId, x, y) {
      const at = scaled(tabId, x, y);
      await mouse(tabId, { type: 'mousePressed', x: at.x, y: at.y, button: 'left', buttons: 1, clickCount: 1 });
      await mouse(tabId, { type: 'mouseReleased', x: at.x, y: at.y, button: 'left', buttons: 0, clickCount: 1 });
    },

    insertText: (tabId, text) => command(tabId, 'Input.insertText', { text }),

    /** The visible viewport as base64 JPEG; works whether or not the tab is in front. */
    async screenshot(tabId) {
      const { data } = await command(tabId, 'Page.captureScreenshot', { format: 'jpeg', quality: 70, captureBeyondViewport: false });
      return data;
    },

    async key(tabId, name) {
      for (const event of keyEvents(name)) await command(tabId, 'Input.dispatchKeyEvent', event);
    },

    // -------------------------------------------------------------------------
    // The Claude-style agent's hands: Chrome's own input, sent as Claude in Chrome sends it
    // -------------------------------------------------------------------------

    /**
     * Attached, with the page told it has the focus even while another window has it (Jester's own talk window,
     * where the request was typed): clicks and keys then land as they would with the page in front of the user.
     */
    async ensure(tabId) {
      if (!(await this.attach(tabId))) return false;
      const session = sessions.get(tabId);
      if (session && !session.focused) {
        session.focused = true;
        await timed(tabId, 'Emulation.setFocusEmulationEnabled', { enabled: true }, 3000).catch(() => { session.focused = false; });
      }
      return true;
    },

    /** A press as a mouse makes one: move there, a moment for hover, then down and up (twice for a double click). */
    async click(tabId, x, y, { button = 'left', count = 1, modifiers = 0, settleMs = 90 } = {}) {
      const at = scaled(tabId, x, y);
      const mask = { left: 1, right: 2, middle: 4 }[button] || 1;
      await timed(tabId, 'Input.dispatchMouseEvent', { type: 'mouseMoved', x: at.x, y: at.y, button: 'none', buttons: 0, modifiers });
      const session = sessions.get(tabId);
      if (session) session.last = at;
      if (settleMs > 0) await sleep(settleMs);
      for (let n = 1; n <= Math.min(3, Math.max(1, count)); n++) {
        await timed(tabId, 'Input.dispatchMouseEvent', { type: 'mousePressed', x: at.x, y: at.y, button, buttons: mask, clickCount: n, modifiers });
        await sleep(12);
        await timed(tabId, 'Input.dispatchMouseEvent', { type: 'mouseReleased', x: at.x, y: at.y, button, buttons: 0, clickCount: n, modifiers });
        if (n < count) await sleep(60);
      }
    },

    async hover(tabId, x, y) {
      const at = scaled(tabId, x, y);
      await timed(tabId, 'Input.dispatchMouseEvent', { type: 'mouseMoved', x: at.x, y: at.y, button: 'none', buttons: 0 });
      const session = sessions.get(tabId);
      if (session) session.last = at;
    },

    /** Press at one point, move through the way there with the button held, let go at the other. */
    async drag(tabId, from, to, { steps = 14 } = {}) {
      const a = scaled(tabId, from.x, from.y);
      const b = scaled(tabId, to.x, to.y);
      await timed(tabId, 'Input.dispatchMouseEvent', { type: 'mouseMoved', x: a.x, y: a.y, button: 'none', buttons: 0 });
      await sleep(60);
      await timed(tabId, 'Input.dispatchMouseEvent', { type: 'mousePressed', x: a.x, y: a.y, button: 'left', buttons: 1, clickCount: 1 });
      try {
        for (let n = 1; n <= steps; n++) {
          const t = n / steps;
          await timed(tabId, 'Input.dispatchMouseEvent', { type: 'mouseMoved', x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t, button: 'left', buttons: 1 });
          await sleep(16);
        }
      } finally {
        await timed(tabId, 'Input.dispatchMouseEvent', { type: 'mouseReleased', x: b.x, y: b.y, button: 'left', buttons: 0, clickCount: 1 }).catch(() => undefined);
      }
      const session = sessions.get(tabId);
      if (session) session.last = b;
    },

    /** The mouse wheel at a point: what scrolls is whatever is under it, as for a person. */
    async wheel(tabId, x, y, deltaX, deltaY) {
      const at = scaled(tabId, x, y);
      await timed(tabId, 'Input.dispatchMouseEvent', { type: 'mouseWheel', x: at.x, y: at.y, deltaX, deltaY });
    },

    /** One key with what's held ("cmd+a"), down and up. */
    async combo(tabId, combo, { mac = false } = {}) {
      const key = parseCombo(combo, { mac });
      const base = { modifiers: key.modifiers, key: key.key, code: key.code, windowsVirtualKeyCode: key.keyCode, nativeVirtualKeyCode: key.keyCode };
      await timed(tabId, 'Input.dispatchKeyEvent', { ...base, type: key.text ? 'keyDown' : 'rawKeyDown',
        ...(key.text ? { text: key.text, unmodifiedText: key.text } : {}), ...(key.commands.length ? { commands: key.commands } : {}) });
      await timed(tabId, 'Input.dispatchKeyEvent', { ...base, type: 'keyUp' });
    },

    /**
     * Text a key at a time, as a keyboard types it, so a page that listens for keys (a word game) hears each one;
     * a character no key types is inserted. Long text is inserted whole: no page needs a thousand keys.
     */
    async type(tabId, text) {
      const chars = [...String(text)];
      if (chars.length > 400) {
        for (let at = 0; at < chars.length; at += 2000) await timed(tabId, 'Input.insertText', { text: chars.slice(at, at + 2000).join('') });
        return;
      }
      // Sent without waiting on each: the debugger keeps them in order, and a word goes in at once.
      const sent = [];
      for (const char of chars) {
        const key = keyForCharacter(char);
        if (!key) { sent.push(timed(tabId, 'Input.insertText', { text: char })); continue; }
        const base = { modifiers: key.shift ? MODIFIERS.shift : 0, key: key.key, code: key.code, windowsVirtualKeyCode: key.keyCode, nativeVirtualKeyCode: key.keyCode };
        sent.push(timed(tabId, 'Input.dispatchKeyEvent', { ...base, type: key.text ? 'keyDown' : 'rawKeyDown', ...(key.text ? { text: key.text, unmodifiedText: key.text } : {}) }));
        sent.push(timed(tabId, 'Input.dispatchKeyEvent', { ...base, type: 'keyUp' }));
      }
      await Promise.all(sent);
    },

    /** A picture of the page: `clip` in page pixels with its scale, as JPEG at `quality`. */
    async capture(tabId, { clip = null, quality = 75 } = {}) {
      const { data } = await timed(tabId, 'Page.captureScreenshot', { format: 'jpeg', quality, captureBeyondViewport: false,
        fromSurface: true, ...(clip ? { clip } : {}) }, 15000);
      return data;
    }
  };
}

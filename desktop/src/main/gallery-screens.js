/**
 * Which screen pictures and videos go on (gallery.js): the one the user's using. In a chat they're a card on his line,
 * drawn on every page the chat's on; but "play the second one" is for one screen only, or every device would play it.
 *
 * On his server: the page typed or talked on; or, talked to through the Mac's own mic, that Mac, which knows whether
 * his window is in front of the user (its page is asked then) or only the pill (its small viewer is, viewer.js).
 * In the app with no server: his window when it's in front, else the viewer. That's for one to be opened: once one is
 * up, what's asked of it goes to the screen it's on.
 */

/** A page is given this long to say it did it. A video's player may take a moment to come. */
const ANSWER_MS = 6000;
/** Typed this lately, it's the page typed on that's meant, whoever is talked through. */
const TYPED_MS = 5000;

/**
 * @param {object} deps
 * @param {() => object[]} [deps.pages]  on a server: the pages open, newest used first
 * @param {() => object|null} [deps.voice]  on a server: what he's talked to through (a page, or a Mac's own line)
 * @param {() => {device:string, at:number}} [deps.typed]  on a server: the device last typed on, and when
 * @param {(client:object) => string} [deps.deviceOf]
 * @param {(client:object, asked:object) => Promise<{ok?:boolean, text?:string, window?:boolean}|null>} [deps.askMac]
 *   a Mac asked over its link; `window`: his window's in front there, so its page is the one to ask. null: an older Mac
 * @param {(page:object, message:object) => void} deps.post  a message to one page
 * @param {() => object|null} [deps.home]  in the app: his window's page, when it's in front of the user
 * @param {() => {ask:Function, visible:boolean}|null} [deps.viewer]  in the app: the small viewer
 */
export function createGalleryScreens({ server = false, pages = () => [], voice = () => null, typed = () => ({ device: '', at: 0 }), deviceOf = () => '', askMac = async () => null, post, home = () => null, viewer = () => null, now = Date.now, answerMs = ANSWER_MS }) {
  const waiting = new Map();
  let asks = 0;

  function askPage(page, { op, card, n }) {
    const ask = `v${(asks += 1)}`;
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        waiting.delete(ask);
        resolve({ ok: false });
      }, answerMs);
      waiting.set(ask, { page, done: (result) => {
        clearTimeout(timer);
        waiting.delete(ask);
        resolve(result);
      } });
      post(page, { type: 'jester/gallery', ask, op, card, ...(n ? { n } : {}) });
    });
  }

  /**
   * Where the one that's up is: {page}, {mac} (that Mac's small viewer, over its link) or {viewer} (this one's). Known,
   * because where the user is changes while it plays: "pause" said with his window behind another app is about the
   * video in his window, which until 2026-12-26 played on while he said that none was open.
   */
  let on = null;
  const same = (a, b) => !!a && !!b && a.page === b.page && a.mac === b.mac && !!a.viewer === !!b.viewer;
  const there = (at) => (at?.page ? (server ? pages().includes(at.page) : !at.page.isDestroyed?.()) : at?.mac ? true : !!at?.viewer && !!viewer()?.visible);
  const askAt = async (at, asked) => (at.page ? askPage(at.page, asked) : at.mac ? (await askMac(at.mac, asked)) || { ok: false } : viewer().ask(asked));

  /** Asked of the screen the user's at. @returns {Promise<{done:object, at:object|null}>} */
  async function askHere(asked) {
    const small = viewer();
    // Already in the viewer: it stays there, whatever's in front.
    const page = small?.visible ? null : home();
    const at = page ? { page } : small ? { viewer: true } : null;
    return { done: at ? await askAt(at, asked) : { ok: false }, at };
  }

  async function askUsed(asked) {
    const open = pages();
    const last = typed();
    const by = now() - last.at < TYPED_MS ? open.find((page) => deviceOf(page) === last.device) : null;
    const spoken = voice();
    const page = by || (spoken && open.includes(spoken) ? spoken : null) || (spoken?.role === 'mac' ? null : open[0]);
    if (page) return { done: await askPage(page, asked), at: { page } };
    if (spoken?.role !== 'mac') return { done: { ok: false }, at: null };
    const done = await askMac(spoken, asked);
    if (done && !done.window) return { done, at: { mac: spoken } };
    const window = open.find((one) => one.macWindow && deviceOf(one) === deviceOf(spoken)) || (done ? open.find((one) => one.macWindow) : null);
    if (window) return { done: await askPage(window, asked), at: { page: window } };
    return { done: { ok: false, text: done ? '' : 'Jester’s app on that Mac needs updating before it can show those.' }, at: null };
  }
  const ask = (asked) => (server ? askUsed(asked) : askHere(asked));

  /** It's up at `at` now, or nowhere: what was up somewhere else is put away, or two would play at once. */
  async function nowOn(at, card) {
    const was = on;
    on = at;
    if (was && !same(was, at) && there(was)) await askAt(was, { op: 'close', card });
  }

  return {
    /** Done on the screen it's on, or for one to be opened, the screen being used: ok only when that said so. */
    async send(asked) {
      if (asked.op !== 'open' && on && there(on)) {
        const done = await askAt(on, asked);
        // Closed; or not up there any more, by its own word or for want of one.
        if (done.ok ? asked.op === 'close' : !done.text && !done.grid) on = null;
        return done;
      }
      const { done, at } = await ask(asked);
      if (done.ok && asked.op === 'open') await nowOn(at, asked.card);
      return done;
    },
    /**
     * Just found. Asked for aloud with only the pill up, they're put up there; in his window, or on a page, the card on
     * his line shows them already, and one that's up over it is put away.
     * @returns {Promise<{ok?:boolean}|null>}  ok: it's up there now; null: nowhere but the chat
     */
    async found(card, { typed: written = false } = {}) {
      const spoken = server ? voice() : null;
      const small = written ? null : server ? (spoken?.role === 'mac' ? { mac: spoken } : null) : !home() && viewer() ? { viewer: true } : null;
      const done = small ? await askAt(small, { op: 'show', card }) : null;
      await nowOn(done?.ok ? small : null, card);
      return done;
    },
    /**
     * Opened or closed by hand, on a page or in a small viewer.
     * @param {{page?:object, mac?:object, viewer?:boolean}} at
     * @returns {boolean}  whether that's news of the one that's up: one closed on another screen isn't
     */
    told(op, at) {
      if (op === 'opened') on = at;
      else if (on && !same(on, at)) return false;
      else on = null;
      return true;
    },
    /** A page's word that it did it, or couldn't: only the page asked is heard. */
    did(message, page) {
      const entry = waiting.get(String(message?.ask || ''));
      if (!entry || entry.page !== page) return false;
      entry.done({ ok: message.ok === true, ...(message.grid === true ? { grid: true } : {}), ...(typeof message.text === 'string' && message.text ? { text: message.text.slice(0, 200) } : {}) });
      return true;
    }
  };
}

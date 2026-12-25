/**
 * The extension's half of the link to Jester Desktop (the app's half is
 * desktop/src/main/chrome-link.js, where the messages are listed).
 *
 * The user turns it on from Settings, which asks Chrome for the
 * nativeMessaging permission; having it is the switch. Connecting starts the
 * app's relay, which reaches the app if it's running. If it isn't, the relay
 * says so and goes, and this tries again every half minute: the app can't
 * reach an extension by itself. While linked, the open port keeps the worker
 * awake, so a command from the app is never waiting on it to start.
 *
 * Chrome gives a worker runtime.connectNative only if it held the permission
 * when it started: one already running when the user says Link never gets it.
 * So that worker reloads the extension once, and the next one connects.
 */

import { didLines } from '../common/done-so-far.js';

export const DESKTOP_HOST = 'com.jester.desktop';
export const LINK_STATE = Object.freeze({ OFF: 'off', MISSING: 'missing', WAITING: 'waiting', LINKED: 'linked', RESTART: 'restart' });
const RETRY_ALARM = 'jester-desktop-link';
/** Chrome's shortest alarm. */
const RETRY_MINUTES = 0.5;
/** How long starting up waits to learn whether the app has the camera, before opening Jester's own. */
const FIRST_TRY_MS = 1500;
/** When the extension last reloaded to get connectNative, and whether Settings was open then. */
const RESTART_KEY = 'desktopLinkRestart';
/** A reload this recent that still didn't bring connectNative won't be followed by another: Chrome itself needs restarting. */
const RESTART_GUARD_MS = 60_000;
/** Includes a headless page load, without keeping the worker waiting indefinitely. */
const SCRAPE_MS = 90_000;
const SETTINGS_PAGE = 'src/options/options.html';
/**
 * This link's frames, by number (the app's build-stamp.js LINKS.chrome): a field taken away or renamed, or one that
 * means something else now, takes the next one.
 */
const LINK = 1;
/** When this copy's files were loaded: kept for the session, which a reload or a new Chrome starts afresh. */
const LOADED_KEY = 'jesterLoadedAt';
/** What the app needs to know of the extension's settings: what each gesture does. */
const BINDING_KEYS = ['bindings', 'windowedBindings', 'swipeBindings', 'windowedSwipeBindings', 'windowedBindingsEnabled'];

export const desktopBindings = (settings) => Object.fromEntries(BINDING_KEYS.filter((key) => key in (settings || {})).map((key) => [key, settings[key]]));

/**
 * What was learnt when a task was tried before, as it may cross the link either way: the ways that failed, what was
 * done, the sites said no to, and what was sent, bought or deleted (paths.js createEffects list). Short, and text only;
 * null when there's none. It's held in memory by both, and never written down.
 */
export function triedOf(value) {
  if (!value || typeof value !== 'object') return null;
  const lines = (list) => (Array.isArray(list) ? list : []).filter((line) => typeof line === 'string' && line.trim()).slice(-12).map((line) => line.trim().slice(0, 140));
  const effects = (Array.isArray(value.effects) ? value.effects : []).filter((one) => typeof one?.key === 'string' && one.key.length <= 5000).slice(-30)
    .map((one) => ({ key: one.key, state: one.state === 'done' ? 'done' : 'uncertain', label: String(one.label || '').slice(0, 140) }));
  const kept = { struck: lines(value.struck), done: lines(value.done), refused: lines(value.refused), effects };
  return Object.values(kept).some((list) => list.length) ? kept : null;
}

/**
 * Two accounts of the same task as one: everything either has, and of a thing sent, bought or deleted that both have, the
 * surer. Until 2026-12-24 one was taken in place of the other, and a message sent just before a stop was forgotten.
 */
export function joinTried(one, other) {
  const both = [triedOf(one), triedOf(other)].filter(Boolean);
  const lines = (name) => [...new Set(both.flatMap((tried) => tried[name]))];
  const effects = new Map();
  for (const effect of both.flatMap((tried) => tried.effects)) if (effects.get(effect.key)?.state !== 'done') effects.set(effect.key, effect);
  return triedOf({ struck: lines('struck'), done: lines('done'), refused: lines('refused'), effects: [...effects.values()] });
}

/**
 * How a task ended, as it goes to the app: `unconfirmed`, done but not seen to be; or, not done, one of `declined` (the
 * user said no), `cancelled` (stopped or replaced here), `unanswered` (the question nobody answered, which is no "no")
 * and `clarification` ({question, options?}, what the research has to know first). Without them all four came to the
 * app as a failure, and it did the task again (2026-12-24).
 */
export function endingOf(result) {
  if (result?.ok) return result.unconfirmed === true ? { unconfirmed: true } : {};
  const question = (value) => (typeof value === 'string' ? value.trim().slice(0, 400) : '');
  if (question(result?.clarification?.question)) {
    const options = (Array.isArray(result.clarification.options) ? result.clarification.options : []).filter((one) => typeof one === 'string' && one.trim()).slice(0, 4).map((one) => one.trim().slice(0, 80));
    return { clarification: { question: question(result.clarification.question), ...(options.length ? { options } : {}) } };
  }
  if (result?.cancelled === true) return { cancelled: true };
  if (result?.declined === true) return { declined: true };
  return question(result?.unanswered) ? { unanswered: question(result.unanswered) } : {};
}

/**
 * @param {object} deps
 * @param {() => typeof chrome} [deps.api]
 * @param {string} deps.version  this extension's
 * @param {() => Promise<object>} deps.settings
 * @param {(id:string, text:string, meant:string, options:{skipResearch:boolean, ways:string[], tried?:object}) => Promise<{ok:boolean, say:string, chose?:{about:string, choice:string}[], unconfirmed?:boolean, declined?:boolean, cancelled?:boolean, unanswered?:string, clarification?:{question:string, options?:string[]}}>} deps.task
 *   a command from the app, carried out; `meant`: what the app's conversation took the words to mean, or ''; `ways`:
 *   the user's earlier answers to "which?" ("Hulu profile: Krish"), to go by without asking again; `chose`: what
 *   they chose when this task asked, for the app to remember; `tried`: what was learnt when it was tried before
 *   (triedOf), given back filled in again with `done`
 * @param {() => void} deps.cancel  the app stopped it
 * @param {(op:string, args:object, options?:{signal:AbortSignal}) => Promise<unknown>} deps.request  a question from the app: knows, aim, act, web
 * @param {(state:string, detail:string) => void} [deps.onChange]
 * @param {() => boolean} [deps.busy]  the extension at work of its own (a task typed into its popup): no reload then
 */
export function createDesktopLink({ api = () => globalThis.chrome, version, settings, task, cancel, request, onChange = () => undefined, busy = () => false, scrapeTimeoutMs = SCRAPE_MS }) {
  const chrome = api;
  let port = null;
  let state = LINK_STATE.OFF;
  let detail = '';
  let next = 0;
  const asking = new Map();
  const scraping = new Map();
  const webRequests = new Map();
  /** Codes asked for and not yet answered: id → settle. */
  const coding = new Map();
  let scraperAvailable = false;
  /** Whether the app hands over codes that come by text (its welcome says): an older one doesn't. */
  let codesAvailable = false;
  let firstTry = null;
  let settleFirst = () => undefined;
  /** Which Jester the app is, as its welcome said (null: an app from before 2026-12-17). */
  let appBuild = null;

  /**
   * What this copy is, for the app's hello: its version, whether it's loaded from a folder (no update_url: the
   * Web Store's copy has one and updates itself), and since when. Null where Chrome can't say.
   */
  async function buildInfo() {
    const manifest = typeof chrome().runtime?.getManifest === 'function' ? chrome().runtime.getManifest() : null;
    if (!manifest) return null;
    let loadedAt = 0;
    try {
      const store = chrome().storage?.session;
      loadedAt = Number((await store?.get(LOADED_KEY))?.[LOADED_KEY]) || 0;
      if (!loadedAt && store) {
        loadedAt = Date.now();
        await store.set({ [LOADED_KEY]: loadedAt });
      }
    } catch {
      loadedAt = 0;
    }
    return { version: String(manifest.version || version || ''), unpacked: !manifest.update_url, ...(loadedAt ? { loadedAt } : {}), link: LINK };
  }

  const permitted = async () => {
    try {
      return await chrome().permissions.contains({ permissions: ['nativeMessaging'] });
    } catch {
      return false;
    }
  };

  function become(next, why = '') {
    // Whatever it is, it's now known whether the app has the camera.
    settleFirst();
    if (next === state && why === detail) return;
    state = next;
    detail = why;
    if (state === LINK_STATE.LINKED || state === LINK_STATE.OFF || state === LINK_STATE.RESTART) chrome().alarms?.clear(RETRY_ALARM);
    else chrome().alarms?.create(RETRY_ALARM, { periodInMinutes: RETRY_MINUTES });
    if (state !== LINK_STATE.LINKED) {
      scraperAvailable = false;
      codesAvailable = false;
      for (const [id, settle] of asking) (asking.delete(id), settle(null));
      for (const [id, settle] of coding) (coding.delete(id), settle({ ok: false, why: 'The link to Jester Desktop closed.' }));
      for (const pending of [...scraping.values()]) pending.finish({ ok: false, code: 'scrape_unavailable', detail: 'The link to Jester Desktop closed before the web request finished.' });
      for (const controller of webRequests.values()) controller.abort();
      webRequests.clear();
    }
    onChange(state, detail);
  }

  const post = (message) => {
    if (!port || state !== LINK_STATE.LINKED) return false;
    try {
      port.postMessage(message);
      return true;
    } catch {
      return false;
    }
  };

  async function onMessage(message) {
    switch (message?.type) {
      case 'welcome':
        scraperAvailable = message.scraping === true;
        codesAvailable = message.codes === true;
        appBuild = message.build && typeof message.build === 'object' ? message.build : null;
        return become(LINK_STATE.LINKED);
      // A verification code for a sign-in this task is doing (agent-hands.js enter_code): only ever over this link.
      case 'code-result': {
        const settle = coding.get(String(message.id));
        coding.delete(String(message.id));
        return settle?.(message.ok === true && typeof message.code === 'string' ? { ok: true, code: message.code, service: String(message.service || '') } : { ok: false, why: String(message.why || 'No code came by text for this.') });
      }
      case 'scrape-result':
        return scraping.get(String(message.id))?.finish(message.result && typeof message.result === 'object'
          ? message.result : { ok: false, code: 'scrape_failed', detail: 'Jester Desktop returned no web data.' });
      case 'jester/link-error':
        return become(LINK_STATE.WAITING, String(message.detail || 'Jester Desktop isn’t running.'));
      case 'task': {
        const ways = (Array.isArray(message.ways) ? message.ways : []).filter((way) => typeof way === 'string' && way.trim()).slice(0, 12).map((way) => way.trim().slice(0, 120));
        const tried = triedOf(message.tried);
        const result = await task(String(message.id), String(message.text || ''), String(message.meant || ''), { skipResearch: message.skipResearch === true, ways, ...(tried ? { tried } : {}) }).catch((err) => ({ ok: false, say: String(err?.message || err) }));
        const chose = (Array.isArray(result?.chose) ? result.chose : []).filter((entry) => typeof entry?.about === 'string' && typeof entry?.choice === 'string' && entry.about && entry.choice)
          .slice(-5).map((entry) => ({ about: entry.about.slice(0, 40), choice: entry.choice.slice(0, 80) }));
        // did: what a task that stopped part way got done (done-so-far.js), so Jester doesn't take it for nothing done.
        const did = result?.ok ? [] : didLines(result?.did);
        const learnt = triedOf(result?.tried);
        return void post({ type: 'done', id: message.id, ok: !!result?.ok, say: String(result?.say || ''), ...(typeof result?.answer === 'string' ? { answer: result.answer.slice(0, 6000) } : {}), ...(Array.isArray(result?.sources) ? { sources: result.sources.slice(0, 24) } : {}), ...(Array.isArray(result?.trace) ? { trace: result.trace.slice(-40).map((line) => String(line).slice(0, 220)) } : {}), ...(chose.length ? { chose } : {}), ...(did.length ? { did } : {}), ...(learnt ? { tried: learnt } : {}), ...endingOf(result) });
      }
      case 'cancel':
        return cancel();
      // The app's copy of these files is newer than what's loaded (a repository's copy, loaded from its folder): loaded
      // again. The Web Store's copy updates itself, and never reloads for the app.
      case 'reload': {
        const info = await buildInfo();
        if (!info?.unpacked || typeof chrome().runtime.reload !== 'function') return undefined;
        // Not across work under way: its own task (the popup's, a typed one, one going on), or the app's requests.
        let doing = '';
        try {
          if (busy()) doing = 'a task';
        } catch {
          doing = 'a task';
        }
        if (!doing && (asking.size || scraping.size || webRequests.size || coding.size)) doing = 'a request';
        if (doing) return post({ type: 'reload-later', why: doing });
        return chrome().runtime.reload();
      }
      case 'answer':
        asking.get(String(message.id))?.(message);
        return asking.delete(String(message.id));
      case 'request': {
        const { id, op, type: _type, ...args } = message;
        if (op === 'web') {
          if (state !== LINK_STATE.LINKED || typeof id !== 'string' || id.length > 80 || webRequests.has(id)) return;
          if (webRequests.size >= 8) return void post({ type: 'reply', id, result: { ok: false, code: 'browser_busy', detail: 'Too many background page reads are already running.' } });
          const controller = new AbortController();
          webRequests.set(id, controller);
          const result = await request('web', args, { signal: controller.signal }).catch(() => ({ ok: false, code: 'browser_failed', detail: 'The background page read failed.' }));
          if (webRequests.get(id) !== controller) return;
          webRequests.delete(id);
          if (!controller.signal.aborted) post({ type: 'reply', id, result });
          return;
        }
        const result = await request(String(op), args).catch(() => null);
        return void post({ type: 'reply', id, result });
      }
      case 'web-cancel': {
        const controller = webRequests.get(message.id);
        webRequests.delete(message.id);
        controller?.abort();
        return;
      }
      default:
        return undefined;
    }
  }

  /** Reloads the extension, so a worker that starts with the permission connects; Settings, if open, opens again after. */
  async function restartForLink() {
    const store = chrome().storage?.local;
    const last = (await store?.get(RESTART_KEY).catch(() => null))?.[RESTART_KEY];
    if (!store || typeof chrome().runtime.reload !== 'function' || Date.now() - (last?.at || 0) < RESTART_GUARD_MS) {
      return become(LINK_STATE.RESTART, 'Quit and reopen Chrome to finish linking.');
    }
    const settingsPage = chrome().runtime.getURL(SETTINGS_PAGE);
    const tabs = await chrome().runtime.getContexts?.({ contextTypes: ['TAB'] }).catch(() => []);
    const reopen = (tabs || []).some((context) => String(context.documentUrl || '').startsWith(settingsPage));
    await store.set({ [RESTART_KEY]: { at: Date.now(), reopen } });
    chrome().runtime.reload();
  }

  /** After that reload: Settings back where the user was. */
  async function reopenSettings() {
    const store = chrome().storage?.local;
    const last = (await store?.get(RESTART_KEY).catch(() => null))?.[RESTART_KEY];
    if (!last?.reopen) return;
    await store.set({ [RESTART_KEY]: { ...last, reopen: false } });
    await chrome().tabs?.create({ url: chrome().runtime.getURL(`${SETTINGS_PAGE}#desktop`) });
  }

  async function connect() {
    if (port) return;
    if (!(await permitted())) return become(LINK_STATE.OFF);
    if (port) return;
    if (typeof chrome().runtime.connectNative !== 'function') return restartForLink();
    let opened;
    try {
      opened = chrome().runtime.connectNative(DESKTOP_HOST);
    } catch (err) {
      return become(LINK_STATE.MISSING, String(err?.message || err));
    }
    port = opened;
    opened.onMessage.addListener((message) => void onMessage(message));
    opened.onDisconnect.addListener(() => {
      const error = chrome().runtime.lastError?.message || '';
      if (port !== opened) return;
      port = null;
      // Chrome's words when no manifest names the app: it isn't installed, or hasn't run since.
      if (/not found/i.test(error)) become(LINK_STATE.MISSING, 'Jester Desktop isn’t installed, or hasn’t been opened yet.');
      else if (state !== LINK_STATE.OFF) become(LINK_STATE.WAITING, state === LINK_STATE.WAITING && detail ? detail : 'Jester Desktop isn’t running.');
    });
    const build = await buildInfo();
    opened.postMessage({ type: 'hello', version, settings: desktopBindings(await settings()), ...(build ? { build } : {}) });
  }

  chrome().alarms?.onAlarm.addListener((alarm) => alarm.name === RETRY_ALARM && connect());
  chrome().permissions?.onAdded?.addListener(({ permissions = [] }) => permissions.includes('nativeMessaging') && connect());
  chrome().permissions?.onRemoved?.addListener(({ permissions = [] }) => {
    if (!permissions.includes('nativeMessaging')) return;
    const closing = port;
    port = null;
    closing?.disconnect();
    become(LINK_STATE.OFF);
  });

  return {
    /** Connects, if the user has turned the link on. */
    start() {
      firstTry ||= new Promise((resolve) => {
        settleFirst = resolve;
        setTimeout(resolve, FIRST_TRY_MS);
      });
      connect();
      reopenSettings().catch(() => undefined);
      return firstTry;
    },
    /** Resolves once it's known whether the app is there, or a moment has passed: before Jester opens its own camera. */
    ready: () => firstTry || Promise.resolve(),
    get state() {
      return state;
    },
    get detail() {
      return detail;
    },
    get linked() {
      return state === LINK_STATE.LINKED;
    },
    /** Which Jester the app said it is (its commit and time), or null. */
    get appBuild() {
      return appBuild;
    },
    /** Older apps do not advertise a scraper; their ordinary browser link still works. */
    get scraping() {
      return state === LINK_STATE.LINKED && scraperAvailable;
    },
    /** Read web data through the desktop's Scrapling worker; no Chrome tab is opened or focused. */
    scrape(request, { signal } = {}) {
      if (signal?.aborted) return Promise.reject(Object.assign(new Error('cancelled'), { name: 'AbortError' }));
      if (state !== LINK_STATE.LINKED || !scraperAvailable) return Promise.resolve({ ok: false, code: 'scrape_unavailable', detail: 'Open an updated Jester Desktop and link it from Settings to use Scrapling.' });
      const id = String(++next);
      return new Promise((resolve, reject) => {
        const finish = (result, error) => {
          if (!scraping.delete(id)) return;
          clearTimeout(timer);
          signal?.removeEventListener('abort', abort);
          if (error) reject(error); else resolve(result);
        };
        const abort = () => {
          post({ type: 'scrape-cancel', id });
          finish(null, Object.assign(new Error('cancelled'), { name: 'AbortError' }));
        };
        const timer = setTimeout(() => {
          post({ type: 'scrape-cancel', id });
          finish({ ok: false, code: 'scrape_timeout', detail: 'The background web request timed out.' });
        }, Math.max(1, scrapeTimeoutMs));
        scraping.set(id, { finish });
        signal?.addEventListener('abort', abort, { once: true });
        if (!post({ type: 'scrape', id, request })) finish({ ok: false, code: 'scrape_unavailable', detail: 'Jester Desktop is no longer linked.' });
      });
    },
    /** Whether the app hands over verification codes that come by text (Messages on, in Jester Desktop). */
    get codes() {
      return state === LINK_STATE.LINKED && codesAvailable;
    },
    /**
     * A verification code that came by text to the Mac, for the site this task is signing in at (`host`): the app
     * checks it's one of its own tasks, that the code is for that site, and asks the user where that isn't plain, so
     * this can wait a while. {ok, code, service} or {ok:false, why}. The code is typed, and kept nowhere.
     */
    code(host, { signal } = {}) {
      if (state !== LINK_STATE.LINKED || !codesAvailable) return Promise.resolve({ ok: false, why: 'Jester Desktop isn’t linked with Messages on, so no code can be used: ask the user to type it.' });
      const id = String(++next);
      return new Promise((resolve) => {
        const settle = (result) => {
          clearTimeout(timer);
          signal?.removeEventListener?.('abort', abort);
          resolve(result);
        };
        const abort = () => {
          if (!coding.delete(id)) return;
          post({ type: 'code-cancel', id });
          settle({ ok: false, why: 'Stopped.' });
        };
        // The app waits up to a minute and a half for the code, and longer while the user's asked: past that, it's none.
        const timer = setTimeout(() => {
          if (!coding.delete(id)) return;
          post({ type: 'code-cancel', id });
          settle({ ok: false, why: 'No code came by text in time.' });
        }, 4 * 60_000);
        coding.set(id, settle);
        signal?.addEventListener?.('abort', abort, { once: true });
        if (!post({ type: 'code', id, host: String(host || '').slice(0, 253) })) {
          coding.delete(id);
          settle({ ok: false, why: 'Jester Desktop is no longer linked.' });
        }
      });
    },
    /** A frame for the app's pill, in place of this one's. */
    pill: (voice) => post({ type: 'pill', voice }),
    /**
     * The app asks the user, and listens for their answer: a yes or no to a step, or, to a question only they can
     * settle (`open`: which profile, which account), the option they chose or their own words, null when none came.
     * An app from before such questions answers one with a bare yes or no: a yes that says nothing of which is no
     * answer, and is never taken for one. A yes or no that nobody gave is null too, where the app says so (2026-12-24 on).
     * @param {{open?:boolean, options?:string[]}} [more]
     * @returns {Promise<boolean|string|null>}
     */
    ask(label, signal, { open = false, options = [], keep = null } = {}) {
      const id = String(++next);
      const choices = open ? (Array.isArray(options) ? options : []).filter((option) => typeof option === 'string' && option.trim()).slice(0, 4).map((option) => option.trim().slice(0, 80)) : [];
      return new Promise((resolve) => {
        const none = null;
        if (!post({ type: 'ask', id, label: String(label).slice(0, 400), ...(open ? { open: true } : {}), ...(choices.length ? { options: choices } : {}), ...(keep && !open ? { keep } : {}) })) return resolve(none);
        asking.set(id, (answer) => resolve(!answer ? none
          : !open ? (answer.unanswered === true ? none : answer.approved === true)
            : answer.approved === true && typeof answer.text === 'string' && answer.text.trim() ? answer.text.trim().slice(0, 400) : null));
        signal?.addEventListener('abort', () => (asking.delete(id), resolve(none)), { once: true });
      });
    },
    /** Jester's voice shortcut or gesture, here: the app's mic answers it. */
    voice: () => post({ type: 'voice' }),
    /** What the gestures do changed. */
    settingsChanged: (next) => post({ type: 'settings', settings: desktopBindings(next) })
  };
}

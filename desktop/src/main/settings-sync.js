/**
 * One Jester's settings, wherever they're changed, while a Mac is linked to his server (the user, 2026-12-05: "the
 * settings window from the menu bar is different than the settings window from the inside of jester ... fix that to
 * be the same now and for future updates").
 *
 * Linked, there's one Settings (his website's, in the Mac's window too) and one set of values. A setting is shared
 * unless it's a computer's own (DEVICE_SETTINGS): changed on the server (his website, a phone) it goes to the Mac;
 * changed on the Mac (its menu bar, a voice command there) it goes to the server, which sends it on to any other Mac.
 * The server's values win when a Mac links. A computer's own settings stay on it: its camera, cursor, gestures,
 * watch, Messages, training mode, speech model, and its own switches (the Devices page throws those one computer at
 * a time). A new setting is shared until it's listed here: the same everywhere, unless it's said not to be.
 *
 * The models his tasks use go one way, server to Mac: Settings › Models is the server's page, and a Mac's computer
 * tasks use what's set there. Each side keeps its own cooldowns (a paid model that just failed rests there alone).
 */

import { mergeAllowed } from '../../../jester-extension/src/common/allowed.js';

/** Settings that are a computer's own: never sent, never taken. tests/desktop-settings-sync.test.mjs checks that
 * every control on a Mac page or a Mac row (home.html .computer-only, home/places.js) is one. */
export const DEVICE_SETTINGS = Object.freeze([
  // Which version its settings were made by: each computer moves its own on.
  'settingsVersion',
  // Its switches (Settings › Devices throws them one computer at a time), camera, cursor and the engine's tuning.
  'enabled', 'gesturesEnabled', 'pointerEnabled', 'pointerInput', 'pointerAim', 'pointerArmMs', 'pointerSmoothing', 'headSpeed', 'longRange',
  'cameraDeviceId', 'mirrorPreview', 'targetFps', 'delegate', 'numHands', 'minHandDetectionConfidence', 'minTrackingConfidence', 'minGestureScore',
  'holdMs', 'cooldownMs', 'repeatMs', 'releaseMs', 'maxHoldSpeed', 'swipeEnabled', 'swipeMinDistance', 'swipeMaxDurationMs', 'swipeAxisRatio',
  // Settings › Gestures and shortcuts: what its gestures and keys do there.
  'bindings', 'swipeBindings', 'windowedBindings', 'windowedSwipeBindings', 'windowedBindingsEnabled', 'fullscreenMode', 'seekSeconds', 'volumeStep',
  'speedStep', 'scrollStep', 'showHud', 'showToasts', 'pauseWhenNoVideo', 'actWhenOutOfView', 'desktopShortcuts',
  // Settings › Apple Watch.
  'watchEnabled', 'watchSpeed', 'watchInvertY',
  // Settings › Messages: its Messages.
  'messagesEnabled', 'messagesAnnounce', 'messagesRead', 'messagesCodes', 'messagesCodesAuto', 'messagesFilterSpam', 'messagesUnknown',
  'messagesConfirm', 'messagesDnd', 'messagesAi', 'messagesMuted',
  // Training mode watches with its camera; the speech model is the one it has; its vault is a folder there.
  'voiceTraining', 'speechModel', 'vaultPath', 'vault', 'memoryVault',
  // Its other apps' sound, turned down while he talks (ducker.js).
  'duckMedia',
  // Its screen, watched while he works on it (eyes.js).
  'assistantWatch'
]);

const DEVICE = new Set(DEVICE_SETTINGS);
/** At most this many settings in one frame, each at most this long as JSON: a frame that isn't settings is dropped. */
const MOST_KEYS = 400;
const MOST_VALUE = 64 * 1024;

/** The shared part of a settings object, as plain data. */
export function sharedPart(settings) {
  const shared = {};
  for (const [key, value] of Object.entries(settings && typeof settings === 'object' ? settings : {})) {
    if (!DEVICE.has(key) && value !== undefined) shared[key] = value;
  }
  return shared;
}

/** What `after` changed of `before`'s shared settings: only those, as they are now. */
export function sharedChanges(before, after) {
  const was = sharedPart(before);
  const changed = {};
  for (const [key, value] of Object.entries(sharedPart(after))) {
    if (JSON.stringify(value) !== JSON.stringify(was[key])) changed[key] = value;
  }
  return changed;
}

/** Settings sent over the link, checked: shared keys only, plain JSON, none too big. Null when it's nothing. */
export function checkedSettings(values) {
  if (!values || typeof values !== 'object' || Array.isArray(values)) return null;
  const entries = Object.entries(values).filter(([key, value]) => typeof key === 'string' && key.length <= 80 && !DEVICE.has(key) && value !== undefined && !/^(?:__proto__|constructor|prototype)$/.test(key));
  if (!entries.length || entries.length > MOST_KEYS) return null;
  const out = {};
  for (const [key, value] of entries) {
    const json = JSON.stringify(value);
    if (json === undefined || json.length > MOST_VALUE) continue;
    out[key] = JSON.parse(json);
  }
  return Object.keys(out).length ? out : null;
}

/**
 * Settings from the other side, with the one that's a list each side adds to (what's been allowed, common/allowed.js)
 * put together with this side's: a yes given while the link was down, or on both at once, isn't lost, and one taken
 * back stays so. What comes of it then goes to the other side as any change does.
 */
export const together = (values, mine) => (values?.allowedBefore === undefined ? values : { ...values, allowedBefore: mergeAllowed(mine?.allowedBefore, values.allowedBefore) });

/** A model connection as it's set up, without what happens to it as it's used (its cooldown). */
const setUp = ({ cooldownUntil, ...rest }) => rest;

/** The connections the server sends, set up as on the server. Null when it's nothing like them. */
export function checkedModels(connections) {
  if (!Array.isArray(connections) || connections.length > 40) return null;
  const out = connections.filter((one) => one && typeof one === 'object' && typeof one.id === 'string' && typeof one.provider === 'string').map((one) => JSON.parse(JSON.stringify(setUp(one))));
  return JSON.stringify(out).length > 256 * 1024 ? null : out;
}

/** What the server's model connections say, as compared and sent: without cooldowns. */
export const modelsSetUp = (connections) => (Array.isArray(connections) ? connections.map(setUp) : []);

/**
 * The server's connections kept on a Mac: in the server's order, with what's set up from the server, and each one's
 * cooldown kept here when it's the same connection as before (the same id, set up the same).
 */
export function mergedModels(server, mine) {
  const before = new Map((Array.isArray(mine) ? mine : []).map((one) => [one.id, one]));
  return server.map((one) => {
    const was = before.get(one.id);
    const same = was && JSON.stringify(setUp(was)) === JSON.stringify(one);
    return { ...one, cooldownUntil: same && Number.isFinite(was.cooldownUntil) ? was.cooldownUntil : 0 };
  });
}

/** Whether it's the shape of a Brave Search key ("BSA", then letters, digits, - and _). */
export const searchKeyShaped = (key) => typeof key === 'string' && /^[A-Za-z0-9_-]{20,80}$/.test(key);

/**
 * A Mac's side. The server's settings, `apply`d (all of them when the link comes up, then what changes); this Mac's
 * own changes, `changed`, sent when they differ from what was last agreed with the server (so what came from the
 * server never goes back); and the server's model connections, `models`.
 * @param {object} deps
 * @param {(frame:object) => boolean} deps.send  to the server; false when not connected
 * @param {(patch:object) => Promise<void>} deps.save  this Mac's settings, merged
 * @param {() => Promise<object>} [deps.mine]  this Mac's settings as they are, for what's put together (together)
 * @param {() => Promise<object[]>} deps.readModels  this Mac's model connections
 * @param {(connections:object[]) => Promise<void>} deps.writeModels
 * @param {(key:string) => Promise<void>} [deps.writeSearch]  the Brave Search key, kept ('' removes it)
 */
export function createMacSync({ send, save, mine = async () => ({}), readModels, writeModels, writeSearch = null, log = () => undefined }) {
  /** The shared settings as last agreed with the server; null until it's said what its are, since the link came up. */
  let agreed = null;

  return {
    /** The link went down: nothing's sent till the server's said its settings again (it does when the Mac's back). */
    reset() {
      agreed = null;
    },
    /** The server's settings: `all` of them (the link just came up), or some that changed there. */
    async apply(values, { all = false } = {}) {
      const checked = checkedSettings(values) || {};
      agreed = all ? { ...checked } : { ...(agreed || {}), ...checked };
      if (!Object.keys(checked).length) return;
      await save(together(checked, checked.allowedBefore === undefined ? null : await mine()));
      log('settings: the server’s, kept here:', Object.keys(checked).length);
    },
    /** This Mac's settings as they are now: what's shared and differs from what was agreed goes to the server. */
    changed(now) {
      if (!agreed) return null;
      const changes = sharedChanges(agreed, now);
      if (!Object.keys(changes).length) return null;
      if (!send({ t: 'settings', values: changes })) return null;
      agreed = { ...agreed, ...changes };
      log('settings: changed here, sent to the server:', Object.keys(changes).join(', '));
      return changes;
    },
    /**
     * The server's web search key: kept here too, for when this Mac's Jester is on its own. '' takes it away. A frame
     * without one (an older server's, whose key is another service's) changes nothing.
     */
    async search(key) {
      if (!writeSearch || (key !== '' && !searchKeyShaped(key))) return;
      await writeSearch(key);
      log(key ? 'settings: the server’s web search key, kept here' : 'settings: the web search key, taken away here as on the server');
    },
    async models(connections) {
      const server = checkedModels(connections);
      if (!server) return;
      const mine = await readModels();
      if (JSON.stringify(modelsSetUp(mine)) === JSON.stringify(server)) return;
      await writeModels(mergedModels(server, mine));
      log('settings: the server’s models, kept here:', server.length);
    }
  };
}

/**
 * The server's side, for each Mac: what of its shared settings and models that Mac hasn't been sent yet. A Mac that's
 * just linked is sent everything (`all`); after that, what changed.
 */
export function createServerSync() {
  const sent = new WeakMap();
  return {
    /**
     * The frames for one Mac now: settings (all, or what changed since last sent), models if they changed, and the
     * web search key (web-search.js) if it changed: '' when it was removed. It goes under its service's name, so an
     * older end never takes one service's key for another's.
     */
    framesFor(client, { settings, models, search = '' }) {
      const last = sent.get(client);
      const shared = sharedPart(settings);
      const frames = [];
      if (!last) frames.push({ t: 'settings', all: true, values: shared });
      else {
        const changes = sharedChanges(last.settings, shared);
        if (Object.keys(changes).length) frames.push({ t: 'settings', values: changes });
      }
      const setUpNow = modelsSetUp(models);
      const modelsJson = JSON.stringify(setUpNow);
      if (Array.isArray(models) && models.length && (!last || last.models !== modelsJson)) frames.push({ t: 'models', connections: setUpNow });
      const key = typeof search === 'string' ? search : '';
      if (last ? last.search !== key : !!key) frames.push({ t: 'search', brave: key });
      sent.set(client, { settings: shared, models: Array.isArray(models) && models.length ? modelsJson : last?.models ?? '', search: key });
      return frames;
    },
    /** A Mac's own change, taken: it's counted as sent to that Mac, so it isn't sent back. */
    took(client, values) {
      const last = sent.get(client);
      if (last) last.settings = { ...last.settings, ...values };
    },
    forget(client) {
      sent.delete(client);
    }
  };
}

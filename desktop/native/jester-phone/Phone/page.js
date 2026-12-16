/**
 * Jester's iPhone app (native/jester-phone): run in his page before the page's own scripts, in the page's world
 * (Browser.swift adds it), so what the page reads of `navigator` is what's set here.
 *
 * It's his app on the Home Screen, so the page does what it does there (web/shim.js `standalone`): he's talked
 * through as it opens, and his server knows it as the phone itself, not a browser on it.
 *
 * Where the phone is comes from the app (Whereabouts.swift), not from WebKit's geolocation: in an app, WebKit asks
 * about a site again each time the app's opened, as Safari's Home Screen apps did about the mic. The app asks iOS
 * once, the first time it's wanted, and answers from then on. So the page is told it may know where it is unless iOS
 * was told no: while iOS hasn't been asked yet, the app asks it as the page first wants to know, and the page puts
 * up no bar of its own in front of iOS's question.
 */
(() => {
  const app = globalThis.webkit?.messageHandlers?.jester;
  if (!app) return;
  /** A question for the app: a promise of its answer. */
  const ask = (message) => app.postMessage(message);

  try {
    Object.defineProperty(navigator, 'standalone', { value: true, configurable: true });
  } catch {
    // Not settable here: the page takes it for a browser, and works as one.
  }

  /*
   * What the app tells his page about itself (the user's phone redesign, 2026-12-07), as `jesterPhone`:
   *
   *   version        the app's (CFBundleShortVersionString)
   *   island         the phone has a Dynamic Island, so his notes come out of it (home/toasts.js)
   *   insets         {top, bottom}: the status bar's and the home indicator's room, in CSS pixels, as the page
   *                  draws under both
   *   keyboard       'own' when the app keeps WebKit from making room for the keyboard itself: the page moves for
   *                  it from the app's `jester-keyboard` alone (home/phone.js)
   *   haptic(style)  a tap felt: light, medium, heavy, soft, rigid, success, warning, error or selection
   *   push.state()   what iOS says of his notifications: {status, token?, env, bundle}
   *   push.enable()  iOS asked (the first time only; after that its answer is kept) and the token got
   *   onPush(fn)     a notification come while he's in front: {title, body, tag}. iOS shows nothing itself then;
   *                  the page does, as one of his own notes (with no page listening, iOS shows it)
   *   onOpen(fn)     a notification tapped, which brought him up: {title, body, tag} (a reply's tag is 'reply')
 *   voice          his voice, made on this phone (VoiceMaker.swift): `ready` once it's fetched and made faster
 *                  than his server makes it; `fetched`; make({text, voice, tight, speed}) gives {bytes (a WAV, in
 *                  base64), type, seconds} or null; warm(voice) loads it. The app tells changes as `jester-voice`
   *
   * Browser.swift puts what only it knows (the island, the insets) in `jesterPhoneNative` just before this runs.
   */
  const told = globalThis.jesterPhoneNative || {};
  try {
    delete globalThis.jesterPhoneNative;
  } catch {
    // Left: it's only what's below.
  }
  const STYLES = ['light', 'medium', 'heavy', 'soft', 'rigid', 'success', 'warning', 'error', 'selection'];
  const STATUSES = ['notDetermined', 'denied', 'authorized', 'provisional'];
  /** A portrait iPhone's top inset is at least this with a Dynamic Island (59 to 62), under it with a notch (44 to 50). */
  const ISLAND_TOP = 51;
  const inset = (value) => (Number.isFinite(Number(value)) && Number(value) > 0 ? Math.round(Number(value)) : 0);
  const insets = { top: inset(told.insets?.top), bottom: inset(told.insets?.bottom) };
  const version = String(told.version || /\bJesterPhone\/([\w.]+)/.exec(navigator.userAgent || '')?.[1] || '');

  /** The page's own classes for his app, put on as early as there's a page to put them on. */
  function mark() {
    const root = document.documentElement;
    if (!root?.classList) return false;
    root.classList.add('phone-app');
    root.classList.toggle('has-island', phone.island);
    return true;
  }

  /** What iOS said, in the shape the page reads, whatever the app answered. */
  const pushState = (given) => {
    const status = STATUSES.includes(given?.status) ? given.status : 'notDetermined';
    const token = typeof given?.token === 'string' && /^[0-9a-f]{64,200}$/i.test(given.token) ? given.token.toLowerCase() : undefined;
    return { status, ...(token ? { token } : {}), env: given?.env === 'production' ? 'production' : 'development', bundle: String(given?.bundle || '') };
  };
  const listen = (event, fn) => {
    if (typeof fn !== 'function') return () => undefined;
    const heard = (happened) => fn(happened.detail || {});
    addEventListener(event, heard);
    return () => removeEventListener(event, heard);
  };

  /** A notification tapped as the app opened may come before the page is listening: the last one is kept a while. */
  const OPEN_KEPT_MS = 30_000;
  let opened = null;
  addEventListener('jester-push-open', (happened) => (opened = { detail: happened.detail || {}, at: Date.now() }));

  /** His voice here: what the app said of it last. */
  const voiceNow = { ready: told.voice?.ready === true, fetched: told.voice?.fetched === true };
  addEventListener('jester-voice', (happened) => {
    voiceNow.ready = happened.detail?.ready === true;
    voiceNow.fetched = happened.detail?.fetched === true;
  });
  const voice = {
    get ready() {
      return voiceNow.ready;
    },
    get fetched() {
      return voiceNow.fetched;
    },
    make: ({ text, voice: named, tight = false, speed = 1 } = {}) =>
      Promise.resolve(ask({ t: 'voice-make', text: String(text || ''), voice: typeof named === 'string' ? named : '', tight: tight === true, speed: Number(speed) || 1 })).then((sound) =>
        typeof sound?.bytes === 'string' && sound.bytes ? { bytes: sound.bytes, type: 'audio/wav', seconds: Number(sound.seconds) || 0 } : null
      ),
    warm: (named) => Promise.resolve(ask({ t: 'voice-warm', voice: typeof named === 'string' ? named : '' })).catch(() => undefined)
  };

  const phone = {
    version,
    voice,
    island: told.island === true || (told.island === undefined && insets.top >= ISLAND_TOP),
    insets,
    // 'own': the app keeps WebKit out of the keyboard (Browser.swift): the page moves for it from jester-keyboard only.
    keyboard: told.keyboard === 'own' ? 'own' : '',
    haptic(style) {
      if (!STYLES.includes(style)) return;
      Promise.resolve(ask({ t: 'haptic', style })).catch(() => undefined);
    },
    push: {
      state: () => Promise.resolve(ask({ t: 'push-state' })).then(pushState),
      enable: () => Promise.resolve(ask({ t: 'push-enable' })).then(pushState)
    },
    // Listened for: the app's told so, and from then on leaves a notification come while he's in front to this page
    // (Notifier.swift willPresent). A page that never says so (the sign-in) has iOS show them.
    onPush(fn) {
      const stop = listen('jester-push', fn);
      if (typeof fn === 'function') Promise.resolve(ask({ t: 'push-listening' })).catch(() => undefined);
      return stop;
    },
    onOpen(fn) {
      const stop = listen('jester-push-open', fn);
      const kept = opened;
      if (kept && typeof fn === 'function' && Date.now() - kept.at < OPEN_KEPT_MS) {
        opened = null;
        queueMicrotask(() => fn(kept.detail));
      }
      return stop;
    }
  };
  Object.defineProperty(globalThis, 'jesterPhone', { value: phone, configurable: true });
  if (!mark()) document.addEventListener?.('DOMContentLoaded', mark, { once: true });
  // The phone turned, or the app's room changed: the app says so (Browser.swift viewSafeAreaInsetsDidChange).
  addEventListener('jester-phone-insets', (happened) => {
    insets.top = inset(happened.detail?.top);
    insets.bottom = inset(happened.detail?.bottom);
    if (typeof happened.detail?.island === 'boolean') phone.island = happened.detail.island;
    mark();
  });

  const CODES = { PERMISSION_DENIED: 1, POSITION_UNAVAILABLE: 2, TIMEOUT: 3 };
  const failure = (code, message) => ({ code, message: String(message || ''), ...CODES });
  const position = (place) => ({
    coords: {
      latitude: place.lat,
      longitude: place.lon,
      accuracy: place.accuracy,
      altitude: place.altitude ?? null,
      altitudeAccuracy: place.altitudeAccuracy ?? null,
      heading: null,
      speed: null
    },
    timestamp: place.at
  });

  function getCurrentPosition(success, error, options) {
    let done = false;
    let timer = null;
    const finish = (callback, value) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      if (typeof callback === 'function') callback(value);
    };
    const timeout = Number(options?.timeout);
    if (Number.isFinite(timeout) && timeout >= 0) timer = setTimeout(() => finish(error, failure(CODES.TIMEOUT, 'Timed out.')), timeout);
    ask({ t: 'where', high: !!options?.enableHighAccuracy, maximumAge: Math.max(0, Number(options?.maximumAge) || 0) }).then(
      (place) => (place?.ok ? finish(success, position(place)) : finish(error, failure(place?.code || CODES.POSITION_UNAVAILABLE, place?.message))),
      (why) => finish(error, failure(CODES.POSITION_UNAVAILABLE, why?.message || why))
    );
  }

  let watches = 0;
  const geolocation = {
    getCurrentPosition,
    // Answered once: nothing of his follows the phone as it moves.
    watchPosition(success, error, options) {
      getCurrentPosition(success, error, options);
      watches += 1;
      return watches;
    },
    clearWatch() {}
  };
  Object.defineProperty(navigator, 'geolocation', { value: geolocation, configurable: true });

  const permissions = navigator.permissions;
  const query = permissions?.query?.bind(permissions);
  const status = (state) => ({ name: 'geolocation', state, onchange: null, addEventListener() {}, removeEventListener() {}, dispatchEvent: () => false });
  const asked = (about) => {
    if (about?.name === 'geolocation') return ask({ t: 'where-state' }).then(status);
    return query ? query(about) : Promise.reject(new TypeError('Not supported here.'));
  };
  if (permissions) permissions.query = asked;
  else Object.defineProperty(navigator, 'permissions', { value: { query: asked }, configurable: true });
})();

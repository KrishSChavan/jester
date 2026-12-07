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

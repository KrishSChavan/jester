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
   *   hands          what this phone does itself for his server's steps (PhoneHands.swift): the projector and the
   *                  lights when his Mac isn't on. state() gives {kinds: {kind: [first words]}, seal (the public key
   *                  his Mac seals a script's settings to, base64), held: {block: version}, apps: {block: [{id,
   *                  name}]} (a projector's installed apps as last listed here)}; do({block, kind, args, timeoutMs})
   *                  runs one step and gives {code, out, err, retry?} as the Mac's program would (retry: this phone
   *                  can't reach it now, try another device; rejecting only when the app couldn't be asked);
   *                  keep({block, kind, version, box, phone?, mac, sig}) opens a sealed box of a script's settings
   *                  and keeps it if `sig` is the paired Mac `mac`'s signature (phone: the page's device id the box
   *                  was sealed to, else this page's own), giving {ok: true, kinds, seal, held, apps} or {ok: false,
   *                  why}; `macs`: the Macs paired with. pair(frame) takes each jester/phone-pair frame from his server; the app asks and shows
   *                  the code itself (Pairing.swift), and it gives the frame to send back ('start', 'later' or
   *                  'reveal') or null. What's held changing is told as `jester-hands` (its detail the new state),
   *                  and onChange(fn) listens for it. state()'s `uses`: the iPhone's own features it can do now (op
   *                  names, PhoneUse.swift); use({op, args, timeoutMs?}) does one for his brain's use_phone and gives
   *                  {ok, text, data?} (text in plain words; never rejecting); scripts({scenes}) keeps his scenes on
   *                  the phone for when his server's down, giving true once kept. state()'s `helper`: {installed,
   *                  paired} (booleans), the helper app that works any app on this iPhone (Helper/Helper.swift);
   *                  task({task, caption}) hands it a jester/phone-task: {ok: true} at once, or {ok: false, why} (no
   *                  helper, not signed in); the app then works it with his server itself (Helper/PhoneTask.swift)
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

  /** This page's device id (web/shim.js deviceId): a script's settings are sealed to it as well as to this phone. */
  const deviceId = () => {
    try {
      const id = localStorage.getItem('jesterDevice');
      return /^[A-Za-z0-9_-]{8,64}$/.test(id || '') ? id : '';
    } catch {
      return '';
    }
  };
  const handsState = (given) => {
    const kinds = {};
    for (const [kind, words] of Object.entries(given?.kinds && typeof given.kinds === 'object' ? given.kinds : {})) {
      if (Array.isArray(words)) kinds[kind] = words.filter((word) => typeof word === 'string');
    }
    const held = {};
    for (const [block, version] of Object.entries(given?.held && typeof given.held === 'object' ? given.held : {})) {
      if (typeof version === 'string') held[block] = version;
    }
    const apps = {};
    for (const [block, listed] of Object.entries(given?.apps && typeof given.apps === 'object' ? given.apps : {})) {
      if (!Array.isArray(listed)) continue;
      apps[block] = listed.filter((app) => typeof app?.id === 'string' && app.id).map((app) => ({ id: app.id, name: String(app.name ?? '') }));
    }
    // The Macs paired with here: his server sends only their boxes, and asks to pair with one that pinned this phone.
    const macs = Array.isArray(given?.macs) ? given.macs.filter((mac) => typeof mac === 'string') : [];
    // The iPhone's own features it can do now (PhoneUse.swift): his server offers his brain use_phone for these.
    const uses = Array.isArray(given?.uses) ? given.uses.filter((op) => typeof op === 'string' && /^[a-z_]{1,40}$/.test(op)) : [];
    // The helper app (Helper.swift): whether it's on this iPhone, and paired with Jester.
    const helper = { installed: given?.helper?.installed === true, paired: given?.helper?.paired === true };
    return { kinds, seal: typeof given?.seal === 'string' ? given.seal : '', held, apps, macs, uses, helper };
  };
  /** The app's answer to a task, in the shape his server reads, whatever came. */
  const tasked = (given) =>
    given?.ok === true ? { ok: true } : { ok: false, why: String(given?.why || 'Jester’s iPhone app couldn’t take that task.') };
  /** A use's arguments as the app takes them: plain values only (text, a finite number, true or false). */
  const useArgs = (args) => {
    const out = {};
    if (!args || typeof args !== 'object' || Array.isArray(args)) return out;
    for (const [key, value] of Object.entries(args)) {
      if (!/^[A-Za-z_]{1,40}$/.test(key)) continue;
      if (typeof value === 'string' || typeof value === 'boolean' || (typeof value === 'number' && Number.isFinite(value))) out[key] = value;
    }
    return out;
  };
  /** The app's answer to a use, in the shape his server reads, whatever came. */
  const used = (given) => ({
    ok: given?.ok === true,
    text: String(given?.text ?? '') || (given?.ok === true ? 'Done.' : 'The iPhone didn’t say.'),
    ...(given?.data && typeof given.data === 'object' ? { data: given.data } : {})
  });
  const did = (given) => ({
    code: Number.isInteger(given?.code) ? given.code : 1,
    out: String(given?.out ?? ''),
    err: String(given?.err ?? ''),
    ...(given?.retry === true ? { retry: true } : {})
  });
  /** jester/phone-pair as the app takes it: only the fields it reads, as text. */
  const PAIR_STEPS = ['ask', 'mac', 'failed', 'done'];
  const ANSWER_STEPS = ['start', 'later', 'reveal'];
  const text = (value) => (typeof value === 'string' ? value : '');
  const pairFrame = (frame) => ({
    type: 'jester/phone-pair',
    step: text(frame?.step),
    mac: { id: text(frame?.mac?.id), name: text(frame?.mac?.name) },
    ...(typeof frame?.sign === 'string' ? { sign: frame.sign } : {}),
    ...(typeof frame?.nonce === 'string' ? { nonce: frame.nonce } : {}),
    ...(typeof frame?.paired === 'boolean' ? { paired: frame.paired } : {})
  });
  /** The app's answer, if it's a frame to send back. */
  const pairAnswer = (given) =>
    given && typeof given === 'object' && given.type === 'jester/phone-pair' && ANSWER_STEPS.includes(given.step) && typeof given.mac?.id === 'string' ? given : null;
  const hands = {
    state: () => Promise.resolve(ask({ t: 'hands-state' })).then(handsState),
    do: ({ block, kind, args, timeoutMs } = {}) =>
      Promise.resolve(
        ask({ t: 'hands-do', block: String(block || ''), kind: String(kind || ''), args: Array.isArray(args) ? args.map(String) : [], timeoutMs: Number(timeoutMs) > 0 ? Number(timeoutMs) : 30_000 })
      ).then(did),
    keep: ({ block, kind, version, box, phone, mac, sig } = {}) =>
      Promise.resolve(
        ask({
          t: 'hands-keep',
          block: String(block || ''),
          kind: String(kind || ''),
          version: String(version || ''),
          box: String(box || ''),
          phone: /^[A-Za-z0-9_-]{8,64}$/.test(phone || '') ? phone : deviceId(),
          mac: String(mac || ''),
          sig: String(sig || '')
        })
      ).then(
        (state) => ({ ok: true, ...handsState(state) }),
        (why) => ({ ok: false, why: String(why?.message || why || 'The box wasn’t kept.') })
      ),
    pair: (frame) =>
      frame?.type !== 'jester/phone-pair' || !PAIR_STEPS.includes(frame?.step)
        ? Promise.resolve(null)
        : Promise.resolve(ask({ t: 'hands-pair', frame: pairFrame(frame) })).then(pairAnswer, () => null),
    onChange: (fn) => listen('jester-hands', (detail) => fn(handsState(detail))),
    use: ({ op, args, timeoutMs } = {}) =>
      Promise.resolve(
        ask({ t: 'hands-use', op: String(op || ''), args: useArgs(args), ...(Number(timeoutMs) > 0 ? { timeoutMs: Number(timeoutMs) } : {}) })
      ).then(used, (why) => ({ ok: false, text: `Jester’s iPhone app couldn’t do that: ${String(why?.message || why || 'it didn’t answer')}.` })),
    task: ({ task, caption } = {}) =>
      Promise.resolve(ask({ t: 'hands-task', task: String(task || ''), caption: String(caption ?? '').slice(0, 200) })).then(tasked, (why) => ({
        ok: false,
        why: `Jester’s iPhone app couldn’t take that task: ${String(why?.message || why || 'it didn’t answer').replace(/[.\s]+$/, '')}.`
      })),
    scripts: ({ scenes } = {}) =>
      Array.isArray(scenes)
        ? Promise.resolve()
            .then(() => ask({ t: 'hands-scripts', scenes: JSON.parse(JSON.stringify(scenes)) }))
            .then(
              (kept) => kept === true,
              () => false
            )
        : Promise.resolve(false)
  };

  const phone = {
    version,
    voice,
    hands,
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

/**
 * Jester's window in a browser (main/web-gateway.js): the `chrome` it has in the app (src/preload/chrome-shim.cjs),
 * over one WebSocket to his server. Runs before the page's own scripts.
 *
 *   chrome.runtime.sendMessage / onMessage    messages, as in the app
 *   chrome.storage.local / session / onChanged    his settings, private keys never sent
 *
 * The same socket is his ears and mouth in this browser, like the app's hidden voice page (src/voice/voice.js): the
 * mic is opened when the server says so, and only on the browser being talked to, which is whichever was last
 * clicked in (`voice-claim`), or his app on a phone's Home Screen as it opens. His voice plays here too, through
 * players readied by the first touch: a browser plays no sound before one (see `ready`).
 */
(() => {
  const RUNTIME_ID = 'jester-desktop';
  const MIC = { channelCount: 1, echoCancellation: true, noiseSuppression: false, autoGainControl: false };
  const RETRY_MS = [500, 1000, 2000, 5000];
  const messageListeners = new Set();
  const storageListeners = new Set();
  const waiting = new Map();
  let socket = null;
  let open = false;
  let queue = [];
  let nextId = 0;
  let tries = 0;
  let claimed = false;
  /** When they last took him up here (opened, tapped): said again as the line comes back, as it may have been dead then. */
  let claimedAt = 0;
  /** Which Jester his server is, as this line's welcome said. */
  let serverCommit = '';
  /** Which start of him it is: another after he's restarted (home/restart-row.js). */
  let serverBoot = '';
  /** He said he was starting again, because he was asked to (main/restart.js): {fresh, commit} as he went. */
  let leaving = null;

  /**
   * Which of the user's devices this is (main/devices.js): an id made here once and kept, apart for a browser and for
   * his app on the Home Screen, which keep their own storage. With storage refused, it's a new device each time.
   */
  const standalone = () => globalThis.matchMedia?.('(display-mode: standalone)').matches || navigator.standalone === true;
  function deviceId() {
    try {
      let id = localStorage.getItem('jesterDevice');
      if (!/^[A-Za-z0-9_-]{8,64}$/.test(id || '')) {
        id = btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(12)))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
        localStorage.setItem('jesterDevice', id);
      }
      return id;
    } catch {
      return '';
    }
  }

  /** The IANA zone this device keeps time in ("America/New_York"): his server runs on UTC, so it's told. */
  function zoneName() {
    try {
      return String(Intl.DateTimeFormat().resolvedOptions().timeZone || '');
    } catch {
      return '';
    }
  }

  function connect() {
    socket = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/socket`);
    socket.binaryType = 'arraybuffer';
    socket.onopen = () => {
      open = true;
      tries = 0;
      // The Mac's own window (his website in Electron) says so: the Mac says where it is for it (device-location.js).
      socket.send(JSON.stringify({ t: 'hello', role: 'page', device: { id: deviceId(), app: standalone() }, zone: zoneName(), visible: document.visibilityState !== 'hidden', ...(/\bElectron\//.test(navigator.userAgent) ? { macWindow: true } : {}), ...(makesVoiceHere() ? { makesVoice: true } : {}), keepsPlayed: true }));
      if (claimed) socket.send(JSON.stringify({ t: 'voice-claim', again: true, ...(claimedAt ? { ago: Math.max(0, Date.now() - claimedAt) } : {}) }));
      for (const frame of queue) socket.send(frame);
      queue = [];
      // What the phone app can do, told again; then what was asked through Siri meanwhile, if it's still fresh.
      if (siriHeld.length) afterHands(siriFresh);
      else tellHands();
      document.documentElement.dataset.server = 'on';
    };
    socket.onmessage = ({ data }) => {
      let frame;
      try {
        frame = JSON.parse(data);
      } catch {
        return;
      }
      if (frame.t === 'reply') {
        waiting.get(frame.id)?.(frame.reply ?? undefined);
        waiting.delete(frame.id);
      } else if (frame.t === 'msg') {
        if (frame.message?.type === 'jester/open-url') openUrl(frame.message);
        if (frame.message?.type === 'jester/where-ask') answerWhere(frame.message);
        if (frame.message?.type === 'jester/phone-do') doHands(frame.message);
        if (frame.message?.type === 'jester/phone-keep') keepHands(frame.message);
        if (frame.message?.type === 'jester/phone-pair') pairHands(frame.message);
        if (frame.message?.type === 'jester/phone-use') useHands(frame.message);
        if (frame.message?.type === 'jester/phone-scripts') scenesHands(frame.message);
        if (frame.message?.type === 'jester/phone-task') taskHands(frame.message);
        for (const listener of messageListeners) {
          try {
            listener(frame.message, frame.sender, () => undefined);
          } catch (err) {
            console.error(err);
          }
        }
      } else if (frame.t === 'storage-changed') {
        for (const listener of storageListeners) {
          try {
            listener(frame.changes, frame.area);
          } catch (err) {
            console.error(err);
          }
        }
      } else if (frame.t === 'voice') {
        if (frame.op === 'open') openMic();
        else closeMic();
      } else if (frame.t === 'play') play(frame.made !== undefined ? madeFor(frame) : frame);
      else if (frame.t === 'make') makeHere(frame);
      else if (frame.t === 'unmake') unmakeHere(frame.id);
      else if (frame.t === 'warm') phoneVoice()?.warm(typeof frame.voice === 'string' ? frame.voice : undefined);
      else if (frame.t === 'restarting') {
        leaving = { fresh: frame.fresh === true, commit: serverCommit, at: Date.now() };
        // Out of reach because he was asked to be: the phone says so, rather than that he can't be reached (home/phone.js).
        document.documentElement.dataset.restarting = 'yes';
      }
      else if (frame.t === 'restart-page') startAgain({ newer: false, server: false });
      else if (frame.t === 'welcome') {
        const was = leaving;
        leaving = null;
        delete document.documentElement.dataset.restarting;
        serverCommit = String(frame.build?.commit || '');
        serverBoot = String(frame.boot || '');
        const newer = !!was?.commit && !!serverCommit && was.commit !== serverCommit;
        if (was && Date.now() - was.at < 5 * 60_000 && (was.fresh || newer)) startAgain({ newer, server: true });
      }
    };
    socket.onclose = () => {
      open = false;
      serverBoot = '';
      forgetMadeHere();
      closeMic();
      stopPlaying();
      document.documentElement.dataset.server = 'off';
      // Asked and never answered: nothing will answer now.
      for (const resolve of waiting.values()) resolve(undefined);
      waiting.clear();
      setTimeout(connect, RETRY_MS[Math.min(tries++, RETRY_MS.length - 1)]);
    };
  }

  /**
   * This page, started again with him: it's from the version he was on, and he was asked to start afresh. In his
   * iPhone app and the Mac's window only: a page in a browser would have to be let use the mic again by a tap. Not
   * with something half typed here. Where it was, it is again (home.js).
   */
  const AGAIN = 'jesterRestarted';
  /** Something typed here is still to be sent or kept: looked at again this often, for this long, and then it stays. */
  const UNSENT_LOOK_MS = 2000;
  const UNSENT_MS = 2 * 60_000;
  /** Typed longer ago than this and left, a box in Settings is no longer being filled in. */
  const TYPED_MS = 30 * 60_000;
  /** A form sent is his server's to answer: this long after, what's still in its boxes is only what they show, unless it was refused. */
  const SENT_MS = 10_000;
  /** He's gone again meanwhile: not started again then, and not waited for longer than this in all. */
  const AGAIN_MOST_MS = 10 * 60_000;
  let againTimer = null;
  /**
   * The boxes typed in and not saved since, and when, whether or not they still have the keyboard: a form in Settings
   * left half filled in. One outside a form saves as it's left ('change': this device's name), and keeps its words, as
   * a form's boxes may once it's sent. (An email's own box says for itself what's saved: home.js unsaved.)
   */
  const typedIn = new Map();
  const isBox = (field) => /^(?:TEXTAREA|INPUT)$/.test(field?.tagName || '') && !/^(?:checkbox|radio|range|button|color|file)$/.test(field.type || '');
  document.addEventListener('input', (event) => isBox(event.target) && typedIn.set(event.target, Date.now()), true);
  document.addEventListener('change', (event) => !event.target?.form && event.target?.type !== 'password' && typedIn.delete(event.target), true);
  const sentForms = new WeakMap();
  document.addEventListener('submit', (event) => event.target && sentForms.set(event.target, Date.now()), true);
  /** Sent, answered, and not refused: a form that was says why, with its words left to be put right. */
  function formSent({ form }, at) {
    const sentAt = (form && sentForms.get(form)) || 0;
    return sentAt >= at && Date.now() - sentAt > SENT_MS && ![...((form.closest?.('.cards') || form).querySelectorAll?.('[role="alert"], .error') || [])].some((line) => !line.hidden && String(line.textContent || '').trim());
  }
  const has = (field) => isBox(field) && !!String(field.value || '').trim();
  function unsent() {
    // The boxes he's written to in are emptied as they're sent.
    if (has(document.getElementById('text')) || has(document.getElementById('chat-text'))) return true;
    for (const [field, at] of typedIn) {
      if (field.isConnected === false || !has(field) || Date.now() - at > TYPED_MS) typedIn.delete(field);
      else if (!field.closest?.('.compose-box') && !formSent(field, at)) return true;
    }
    return globalThis.jesterHome?.unsaved === true;
  }
  /** `server`: he was started again, and this page with him; else only this page. */
  function startAgain({ newer, server, since = Date.now(), waited = 0 }) {
    if (!/\b(?:Electron|JesterPhone)\//.test(navigator.userAgent)) return;
    clearTimeout(againTimer);
    const typed = unsent();
    // With his server out of reach there'd be no page to come back to, and what's been said to him and is still to go
    // would be lost with this one.
    const away = !open || queue.length > 0;
    if (typed || away) {
      const more = { newer, server, since, waited: waited + (typed && !away ? UNSENT_LOOK_MS : 0) };
      if (more.waited <= UNSENT_MS && Date.now() - since < AGAIN_MOST_MS) againTimer = setTimeout(() => startAgain(more), UNSENT_LOOK_MS);
      // They asked for this page to be, and it wasn't: why (home.js).
      else if (!server) document.dispatchEvent(new CustomEvent('jester/page-kept', { detail: typed ? 'typed' : 'away' }));
      return;
    }
    try {
      const home = globalThis.jesterHome;
      sessionStorage.setItem(AGAIN, JSON.stringify({ at: Date.now(), newer, server, screen: home?.current || '', ...(home?.current === 'chat' && home.chat ? { chat: home.chat } : {}) }));
    } catch {
      /* it only opens on his screen */
    }
    location.reload();
  }
  /** What startAgain left for the page it started: {newer, server, screen}, once. */
  function startedAgain() {
    try {
      const left = JSON.parse(sessionStorage.getItem(AGAIN) || 'null');
      sessionStorage.removeItem(AGAIN);
      return left && Date.now() - left.at < 60_000 ? { newer: left.newer === true, server: left.server === true, screen: String(left.screen || ''), chat: left.chat && typeof left.chat === 'object' ? { id: String(left.chat.id || ''), at: Number(left.chat.at) || 0 } : null } : null;
    } catch {
      return null;
    }
  }

  function send(frame) {
    const text = JSON.stringify(frame);
    if (open) socket.send(text);
    else queue.push(text);
  }

  function ask(frame) {
    const id = ++nextId;
    return new Promise((resolve) => {
      waiting.set(id, resolve);
      send({ ...frame, id });
    });
  }

  const event = (listeners) => ({
    addListener: (fn) => void listeners.add(fn),
    removeListener: (fn) => void listeners.delete(fn),
    hasListener: (fn) => listeners.has(fn)
  });

  const area = (name) => ({
    get: (keys) => ask({ t: 'storage', area: name, op: 'get', arg: keys ?? null }).then((items) => items || {}),
    set: (items) => ask({ t: 'storage', area: name, op: 'set', arg: items }),
    remove: (keys) => ask({ t: 'storage', area: name, op: 'remove', arg: keys })
  });

  if (typeof globalThis.chrome !== 'object' || globalThis.chrome === null) globalThis.chrome = {};
  globalThis.chrome.runtime = {
    id: RUNTIME_ID,
    getURL: (file = '') => `/app/ext/${String(file).replace(/^\/+/, '')}`,
    // Asked to restart with his server out of reach, it isn't kept for when he's back: minutes later, having been told
    // it didn't reach him, it's no longer wanted (home/restart-row.js).
    sendMessage: (message) => (!open && message?.type === 'jester/desktop-restart' ? Promise.resolve(undefined) : opensHere(message) ? openAsked(message) : ask({ t: 'msg', message })),
    onMessage: event(messageListeners)
  };

  /*
   * Something to open, tapped on his website in a phone's or a laptop's browser (a search's page, a briefing's item,
   * a letter in Gmail): the server says where it is, but the browser only lets a page open a window in the tap
   * itself, and the server's answer (or its jester/open-url) comes after the tap is over, so Safari kept every one
   * from opening and nothing said so (2026-12-07). So the window's opened here, in the tap, blank, and sent where the
   * answer says; the server's told the page opens it itself (`opens`), so it doesn't send jester/open-url as well.
   * A browser that kept even that from opening gets a link to tap instead. His iPhone app (which lets the server's
   * jester/open-url open a page: Browser.swift) and the Mac's own window go on as they did.
   */
  // A briefing's item only when it leads to a web page (`web`, cards.js: a page or a letter): a task or an event
  // shown in his window, opened blank, would flash a tab open and shut. A note opens in Obsidian, never a web page.
  const OPENED_BY_TAP = new Set(['jester/research', 'jester/mail', 'jester/briefings']);
  function opensHere(message) {
    // Google's sign-in, begun from Settings › Google: its page opened in the tap too.
    const signIn = message?.type === 'jester/google' && message?.op === 'connect';
    if (!signIn && (message?.op !== 'open' || !OPENED_BY_TAP.has(message.type))) return false;
    if (message.type === 'jester/briefings' && message.web !== true) return false;
    return !/\b(?:Electron|JesterPhone)\//.test(navigator.userAgent) && !document.documentElement.classList?.contains('phone-app');
  }
  function openAsked(message) {
    let tab = null;
    try {
      tab = window.open('', '_blank');
      // Nothing of this page's for the page it shows (noopener, which would leave `tab` null).
      if (tab) tab.opener = null;
    } catch {
      tab = null;
    }
    const done = (reply) => {
      const url = String(reply?.url || '');
      if (reply?.ok !== false && /^https?:\/\//i.test(url)) {
        if (tab && !tab.closed) tab.location.href = url;
        else offerOpen(url);
      } else if (tab && !tab.closed) tab.close();
      return reply;
    };
    return ask({ t: 'msg', message: { ...message, opens: true } }).then(done);
  }
  /** The browser kept a window from opening: a link to tap, which it lets open. */
  function offerOpen(url) {
    document.getElementById('jester-open')?.remove();
    const box = document.createElement('div');
    box.id = 'jester-open';
    box.className = 'jester-landing jester-hear';
    const words = document.createElement('p');
    words.textContent = 'Your browser kept that from opening.';
    const link = document.createElement('a');
    link.href = url;
    link.target = '_blank';
    link.rel = 'noopener noreferrer';
    link.className = 'primary';
    link.textContent = 'Open it';
    link.addEventListener('click', () => setTimeout(() => box.remove(), 0));
    const later = document.createElement('button');
    later.type = 'button';
    later.textContent = 'Not now';
    later.onclick = () => box.remove();
    const buttons = document.createElement('div');
    buttons.append(later, link);
    box.append(words, buttons);
    document.body.append(box);
  }
  globalThis.chrome.storage = { local: area('local'), session: area('session'), onChanged: event(storageListeners) };
  // His window can't close a browser's tab.
  globalThis.close = () => undefined;
  // In front or behind: he knows where he's being looked at (main/devices.js).
  document.addEventListener('visibilitychange', () => send({ t: 'here', visible: document.visibilityState !== 'hidden' }));

  // For pages that do something else in a browser: Settings' card for putting him on a Home Screen (home/install.js).
  // And whether this is the Mac's own window, where Settings opens the pages that are the Mac's (home.js MAC_PAGES).
  const inMacWindow = /\bElectron\//.test(navigator.userAgent);
  // `micAnalyser()`: this device's mic, for his orb while he listens (home.js): his server's website has no voice
  // page to send the orb its tone, so before 2026-12-07 the listening orb on a phone never moved with the voice.
  globalThis.jesterWeb = { claim: () => claim(), installPrompt: null, macWindow: inMacWindow, restarted: startedAgain(), get boot() { return serverBoot; }, micAnalyser: () => (micWanted && context?.state === 'running' ? analyser : null),
    // The mic's latest samples as they go to his server, for an orb whose analyser hands back nothing.
    micSamples: () => (micWanted && lastPiece && Date.now() - pieceAt < 400 ? { samples: lastPiece, at: pieceAt, rate: context?.sampleRate || 16000 } : null),
    // What the orb found, once each time it listens, for his server's log (`web orb:`).
    orbSays: (words) => status({ orb: String(words).slice(0, 200) })
  };

  /*
   * A phone: his iPhone app (its page.js marks the page `phone-app` before this runs; its agent says JesterPhone too),
   * or his website in a phone's browser, told by a finger for a pointer and a screen a phone's size. Never by the
   * window's width alone: the Mac's own window can be narrowed to 380 px, and must look as it always has. Marked
   * `phone` on the page, for home/phone.css and home/phone.js, before the page's own scripts and styles look.
   */
  const root = document.documentElement;
  const inApp = /\bJesterPhone\//.test(navigator.userAgent) || !!root.classList?.contains('phone-app');
  const touchPhone = () => {
    try {
      const small = Math.min(globalThis.screen?.width || Infinity, globalThis.screen?.height || Infinity) <= 500;
      return !!globalThis.matchMedia?.('(hover: none) and (pointer: coarse)').matches && small;
    } catch {
      return false;
    }
  };
  if (!inMacWindow && (inApp || touchPhone())) {
    root.classList?.add('phone');
    if (inApp) root.classList?.add('phone-app');
  }

  // ---------------------------------------------------------------------------
  // His website as an app (a phone's Home Screen)
  // ---------------------------------------------------------------------------
  //
  // The worker shows a page of his own when the server can't be reached (sw.js). Not in the Mac's own window, which
  // is an app already. A browser that can install him says so before his page's scripts run: its prompt is kept
  // for Settings' Install button.
  if (!inMacWindow && 'serviceWorker' in navigator) {
    addEventListener('load', () => navigator.serviceWorker.register('/sw.js', { scope: '/' }).catch(() => undefined));
  }
  addEventListener('beforeinstallprompt', (event) => {
    event.preventDefault();
    globalThis.jesterWeb.installPrompt = event;
    dispatchEvent(new Event('jester-installable'));
  });
  addEventListener('appinstalled', () => {
    globalThis.jesterWeb.installPrompt = null;
    dispatchEvent(new Event('jester-installable'));
  });

  // ---------------------------------------------------------------------------
  // His ears and mouth, here
  // ---------------------------------------------------------------------------

  let stream = null;
  let context = null;
  let micWanted = false;
  /** The mic being opened: asked for, or its sound being joined up. */
  let micOpening = null;
  /** The mic's sound, read for the orb (jesterWeb.micAnalyser): pulled by the graph, heard by no one. */
  let analyser = null;
  /** When the mic's sound was joined up, and when a piece of it last came, and last had anything in it. */
  let soundFrom = 0;
  let pieceAt = 0;
  let heardAt = 0;
  /** The last piece of the mic's sound (2048 samples): the orb's, when the analyser gives nothing. */
  let lastPiece = null;

  /*
   * An iPhone forgets that the mic was allowed soon after it's let go, and asks again: WebKit's rule (its
   * UserMediaPermissionRequestManagerProxy.cpp and WebPreferencesDefaultValues.cpp, read 2026-11-21) is that a mic
   * asked for without a tap is given without asking only within a minute of the last one being used, on an iPhone or
   * iPad; with a tap, within ten. This mic was let go each time his server's connection dropped, which it does as his
   * app is put away, so coming back asked again (the user, 2026-11-21: "everytime I open a new app even if the pwa is
   * not closed and come back to it it still asks for my microphone access").
   *
   * Put away, an iPhone only mutes a page's mic (WebKit's InterruptAudioOnPageVisibilityChangeEnabled, on there): it's
   * there again as the page comes back. So on an iPhone or iPad it's never let go while the page is open: closed, it's
   * muted (its tracks disabled) and its sound closed, and opened again it's the same mic, with nothing to ask, and a
   * new sound for it. Anywhere else it's let go, as before: those browsers keep the site's answer.
   *
   * A fresh start of his app on a Home Screen still asks, once: WebKit keeps no answer for those between launches
   * (WebKit bug 327237, 2026-10-12), and nothing a page does changes that. His iPhone app (native/jester-phone) asks
   * nothing at all: the app lets his pages use the mic itself, so there it's let go like anywhere else, and the
   * phone's mic light goes out while he isn't listening.
   */
  const inPhoneApp = /\bJesterPhone\//.test(navigator.userAgent);
  const keepsMic = !inPhoneApp && (/\b(?:iPhone|iPad|iPod)\b/.test(navigator.userAgent) || (/\bMacintosh\b/.test(navigator.userAgent) && navigator.maxTouchPoints > 1));

  function status(report) {
    if (open) socket.send(JSON.stringify({ t: 'voice-status', report }));
  }

  /** This browser is the one being talked to: its mic opens if he's listening, and his voice plays here. */
  function claim() {
    claimed = true;
    claimedAt = Date.now();
    if (open) socket.send(JSON.stringify({ t: 'voice-claim' }));
  }

  /** The mic's there to be used again: one of its tracks hasn't ended. */
  const kept = () => !!stream && stream.getAudioTracks().some((track) => track.readyState === 'live');

  /**
   * Nothing's heard here: the mic's sound isn't made or sent. Let go of, unless letting go would mean being asked again.
   * Kept, it's muted, and its sound closed rather than suspended: in Chrome, a context suspended while its mic was
   * muted made no sound again once both were back, unless it was going before the mic was (measured, 2026-11-21).
   */
  function closeMic() {
    micWanted = false;
    if (!keepsMic) return releaseMic();
    for (const track of stream?.getAudioTracks() || []) track.enabled = false;
    closeSound();
    return undefined;
  }

  function closeSound() {
    Promise.resolve(context?.close()).catch(() => undefined);
    context = null;
    analyser = null;
    lastPiece = null;
  }

  function releaseMic() {
    // Not this page's any more before its tracks stop: their end isn't taken for the device's (lostMic).
    const tracks = stream?.getTracks() || [];
    stream = null;
    for (const track of tracks) track.stop();
    closeSound();
  }

  /** Opened again while it was being opened: it may have been closed in between, so it's gone through once more. */
  let micAgain = false;
  function openMic() {
    micWanted = true;
    if (!checking) {
      checking = true;
      setInterval(checkMic, 1000);
    }
    if (micOpening) {
      micAgain = true;
      return micOpening;
    }
    micOpening = (async () => {
      do {
        micAgain = false;
        await startMic();
      } while (micAgain && micWanted);
    })().finally(() => (micOpening = null));
    return micOpening;
  }

  /** The mic, the one kept or a new one, made to send its sound: unless it's closed again meanwhile. */
  async function startMic() {
    let got = null;
    let made = null;
    try {
      // Open and sending already (back in front, say): nothing to do, or to say.
      if (kept() && context?.state === 'running' && stream.getAudioTracks().every((track) => track.enabled) && !deadWhy()) return undefined;
      if (!kept()) {
        releaseMic();
        got = await navigator.mediaDevices.getUserMedia({ audio: MIC, video: false });
        if (!micWanted && !keepsMic) return got.getTracks().forEach((track) => track.stop());
        stream = got;
        for (const track of got.getAudioTracks()) track.addEventListener('ended', () => lostMic(got));
      }
      if (!micWanted) return closeMic();
      const mic = stream;
      for (const track of mic.getAudioTracks()) track.enabled = true;
      if (!context) {
        // The recognizer wants 16 kHz mono; the audio context resamples to it.
        made = new AudioContext({ sampleRate: 16000 });
        context = made;
        await made.audioWorklet.addModule('/app/worklets/speech-capture.js');
        // Closed or let go of meanwhile: so is this.
        if (context !== made || stream !== mic) return made.close().catch(() => undefined);
        const tap = new AudioWorkletNode(made, 'jester-speech-capture');
        tap.port.onmessage = ({ data }) => {
          if (context !== made) return;
          pieceAt = Date.now();
          lastPiece = data;
          // A real mic is never exactly nothing; one the phone has muted is (checkMic).
          for (let i = 0; i < data.length; i += 8) {
            if (data[i] !== 0) {
              heardAt = pieceAt;
              break;
            }
          }
          if (micWanted && open) socket.send(data.buffer);
        };
        const source = made.createMediaStreamSource(mic);
        source.connect(tap);
        tap.connect(made.destination);
        const look = made.createAnalyser();
        look.fftSize = 1024;
        look.smoothingTimeConstant = 0;
        const silent = made.createGain();
        silent.gain.value = 0;
        source.connect(look);
        look.connect(silent);
        silent.connect(made.destination);
        analyser = look;
        soundFrom = Date.now();
      }
      // A phone may not start it without a touch: ready() starts it at the next one.
      const started = context.state === 'running' || (await Promise.race([context.resume().then(() => true), new Promise((resolve) => setTimeout(() => resolve(false), 1500))]));
      if (!micWanted) return undefined;
      // Its sound is looked for from now (checkMic): a start that waited isn't counted against it.
      soundFrom = Date.now();
      const label = stream?.getAudioTracks()[0]?.label || 'open';
      status({ mic: started || context?.state === 'running' ? `${label}${got ? '' : ', the one kept: not asked for again'}` : 'waiting for a tap: this browser starts no mic before one' });
    } catch (error) {
      // Let go of, or closed, on purpose while it was being joined up: nothing went wrong, and a mic kept stays kept.
      if ((got && stream !== got) || (made && context !== made)) return undefined;
      const why = error?.message || String(error);
      releaseMic();
      status({ mic: `not open: ${why}` });
    }
    return undefined;
  }

  /*
   * A mic that says it's open and sends nothing (the user, 2026-12-07: back in his iPhone app after another app, "he
   * didn't pick anything up", not even with the orb tapped; the server's log had `web mic: iPhone Microphone` each
   * time and then no speech at all). A phone that put the app away can leave the mic muted, which sends exact
   * silence, or its sound stopped, which sends nothing. Looked at each second while it's wanted and in front: found
   * so, it's opened again from scratch, and the server's told why, so its log says what happened next time. A few
   * times a minute at most; after that a tap does it (ready), which a phone allows more than a page on its own.
   */
  const NOTHING_MS = 2500;
  const SILENCE_MS = 4000;
  const MUTED_MS = 2000;
  const AGAIN_LIMIT = 3;
  let mutedAt = 0;
  let agains = [];
  let gaveUp = false;

  /** Why the mic open here isn't really: '' when it's sending sound, or it's too soon to say. */
  function deadWhy() {
    if (!micWanted || !stream || !context || micOpening) return '';
    const now = Date.now();
    // Echo cancellation may give nothing back while his own voice plays here: no silence counted meanwhile.
    if (playing) heardAt = now;
    const track = stream.getAudioTracks()[0];
    if (track?.muted) mutedAt ||= now;
    else mutedAt = 0;
    if (mutedAt && now - mutedAt > MUTED_MS) return 'muted by the phone';
    // Not started yet (waiting for a tap) is said already; a context the phone interrupted is tried again.
    if (context.state !== 'running') return context.state === 'interrupted' && now - soundFrom > NOTHING_MS ? 'its sound interrupted by the phone' : '';
    if (now - Math.max(soundFrom, pieceAt) > NOTHING_MS) return 'no sound coming from it';
    if (now - Math.max(soundFrom, heardAt) > SILENCE_MS) return `only silence from it${track?.muted ? ', muted' : ''}`;
    return '';
  }

  /** Opened again from the start: a new mic where the old one's lost, else (one kept on an iPhone) new sound for it. */
  function reopenMic(why, { tapped = false } = {}) {
    const now = Date.now();
    agains = agains.filter((at) => now - at < 60000);
    if (!tapped && agains.length >= AGAIN_LIMIT) {
      if (!gaveUp) status({ mic: `${why}: left till a tap` });
      gaveUp = true;
      return;
    }
    agains.push(now);
    gaveUp = false;
    mutedAt = 0;
    status({ mic: `${why}: opened again${tapped ? ' at a tap' : ''}` });
    // A mic kept so as not to be asked again (keepsMic) is let go only if it's the mic itself that's quiet.
    const track = stream?.getAudioTracks()[0];
    if (keepsMic && track && !track.muted && kept()) closeSound();
    else releaseMic();
    openMic();
  }

  function checkMic() {
    if (!micWanted || !open || document.visibilityState === 'hidden') return;
    const why = deadWhy();
    if (why) reopenMic(why);
  }
  /** Looked at from the first time the mic's opened here, never before: most pages never open it. */
  let checking = false;

  /**
   * Ended by the browser or the phone, not here (another app took the mic, it was unplugged): gone. Asked for again
   * if it's wanted, once his page is in front: a page behind gets no mic.
   */
  function lostMic(got) {
    if (stream !== got) return;
    releaseMic();
    status({ mic: 'ended by this device' });
    if (micWanted && document.visibilityState !== 'hidden') openMic();
  }

  /*
   * His voice made on this phone, by his iPhone app (native/jester-phone VoiceMaker.swift, `jesterPhone.voice` from
   * page.js), once it has his voice and makes it faster than his server: the server sends the words of each piece
   * (make), the app makes it, and it's kept here until the server says to play it (play {made}), as a Mac does
   * (cloud-link.js). The server made it otherwise, about half as fast as it's said, and a long sentence after a short
   * one wasn't ready in time: a pause after a comma or a full stop (the user, 2026-12-08).
   */
  const phoneVoice = () => (inPhoneApp ? globalThis.jesterPhone?.voice : null);
  const makesVoiceHere = () => phoneVoice()?.ready === true;
  /** Pieces made and waiting to be played: id → {bytes, type, at}. And the ids being made, and whether still wanted. */
  const madeHere = new Map();
  const makingHere = new Map();
  /** The last few played, for one he was stopped in the middle of: his server may ask for it again. */
  const playedHere = new Map();
  const PLAYED_MOST = 3;
  const KEEP_MOST = 24;
  const KEEP_MS = 2 * 60 * 1000;

  function makeHere(frame) {
    const id = frame.id;
    if (!Number.isFinite(id) || makingHere.has(id)) return;
    const voice = phoneVoice();
    if (!voice?.ready) return send({ t: 'made', id, ok: false, ...(voice?.ready === false && !voice.fetched ? { missing: true } : {}) });
    makingHere.set(id, true);
    Promise.resolve()
      .then(() => voice.make({ text: String(frame.text || ''), voice: typeof frame.voice === 'string' ? frame.voice : undefined, tight: frame.tight === true, speed: Number.isFinite(frame.speed) ? frame.speed : 1 }))
      .catch(() => null)
      .then((sound) => {
        const wanted = makingHere.get(id);
        makingHere.delete(id);
        if (!wanted) return;
        if (!sound?.bytes) return send({ t: 'made', id, ok: false });
        for (const [each, piece] of madeHere) if (madeHere.size >= KEEP_MOST || Date.now() - piece.at > KEEP_MS) madeHere.delete(each);
        madeHere.set(id, { bytes: sound.bytes, type: sound.type || 'audio/wav', at: Date.now() });
        send({ t: 'made', id, ok: true, seconds: Number(sound.seconds) || 0 });
      });
  }

  function unmakeHere(id) {
    if (makingHere.has(id)) makingHere.set(id, false);
    madeHere.delete(id);
  }

  function forgetMadeHere() {
    for (const id of makingHere.keys()) makingHere.set(id, false);
    madeHere.clear();
    playedHere.clear();
  }

  /** A piece made here, to play: as if its sound had come with the frame. Gone (too old): an empty piece, over at once. */
  function madeFor(frame) {
    const piece = madeHere.get(frame.made) || playedHere.get(frame.made);
    madeHere.delete(frame.made);
    playedHere.delete(frame.made);
    if (piece) playedHere.set(frame.made, piece);
    if (playedHere.size > PLAYED_MOST) playedHere.delete(playedHere.keys().next().value);
    if (!piece) status({ voice: 'asked to play a piece of his voice made here that isn’t here' });
    return { id: frame.id, bytes: piece?.bytes || '', type: piece?.type || 'audio/wav', queued: frame.queued === true, ...(piece ? {} : { gone: true }) };
  }

  // The app has his voice now, or has let it go (fetched, measured, or unloaded for good): the server's told.
  addEventListener('jester-voice', (happened) => {
    if (happened.detail?.said) status({ voice: String(happened.detail.said).slice(0, 300) });
    if (open) socket.send(JSON.stringify({ t: 'makes-voice', on: makesVoiceHere() }));
  });

  /*
   * His voice. A browser plays nothing until the page has been touched, and an iPhone plays only from a player that
   * was readied in a touch: measured in iOS 27's Safari (2026-11-19), a new <audio> made 12 s after a tap is refused,
   * while one that had load() called in the tap plays then. His voice came as a new <audio> per sentence, seconds
   * after any tap, so a phone said nothing. Now two players are made once, readied by load() in the first touch,
   * click or key (no sound, so the user's music isn't stopped), and every sentence plays through them: one plays
   * while the next loads, as each starts when the one before ends (2026-11-19, a pause after every sentence).
   *
   * A sentence that comes before any touch can't be played at all. It's kept, the server is told it's over (its
   * words are on the screen), and a bar offers it: "Hear it" is a tap, which is what plays it.
   */
  const players = [new Audio(), new Audio()];
  /** The piece playing: {id, url, el}. */
  let playing = null;
  /** The pieces after it, in order. The first may be loading in the other player already. */
  let upcoming = [];
  /** Pieces this browser wouldn't play before a touch, kept for the bar. */
  let held = [];
  let heldTimer = null;
  let readied = false;
  const HELD_MS = 2 * 60 * 1000;

  for (const el of players) {
    el.preload = 'auto';
    el.addEventListener('ended', () => el.piece && over(el.piece));
    el.addEventListener('error', () => el.piece && over(el.piece));
    // Paused by the phone itself (a call, the lock screen's controls, the app put away): over. Still paused, so not a
    // pause of its last piece's arriving after its next one has started.
    el.addEventListener('pause', () => el.piece && el.piece === playing && el.paused && !el.ended && over(el.piece));
  }

  /** In a touch, a click or a key: the players may play from now on, and a mic refused its start without one opens. */
  function ready() {
    // A touch that scrolled isn't one a browser counts.
    if (navigator.userActivation && !navigator.userActivation.isActive) return;
    // Suspended, or interrupted by an iPhone while his app was put away.
    if (micWanted && context && context.state !== 'running' && context.state !== 'closed') context.resume().then(() => status({ mic: 'open, after a tap' }), () => undefined);
    // Open, but nothing coming from it, or given up on: opened again in the tap (the orb tapped to talk, say).
    else if (micWanted && !micOpening && (gaveUp || deadWhy())) reopenMic(deadWhy() || 'given up on before', { tapped: true });
    if (readied) return;
    readied = true;
    for (const el of players) if (!el.piece) el.load();
  }

  /** A player for a piece, so it loads while the one before it plays. None while both are busy. */
  function load(piece) {
    if (piece.el) return piece.el;
    const el = players.find((each) => !each.piece);
    if (!el) return null;
    el.piece = piece;
    piece.el = el;
    el.src = piece.url;
    return el;
  }

  /** Its player is free for the next piece. */
  function letGo(piece) {
    const el = piece.el;
    if (!el) return;
    el.piece = null;
    piece.el = null;
    el.pause();
    el.removeAttribute('src');
  }

  /** The server hears that a piece is over once: played, refused, or stopped. */
  function told(piece) {
    if (piece.told) return;
    piece.told = true;
    status({ ended: piece.id });
  }

  function over(piece) {
    if (piece.done) return;
    piece.done = true;
    letGo(piece);
    URL.revokeObjectURL(piece.url);
    upcoming = upcoming.filter((each) => each !== piece);
    told(piece);
    if (playing !== piece) return;
    playing = null;
    startNext();
  }

  function startNext() {
    const piece = upcoming.shift();
    if (!piece) return;
    playing = piece;
    const el = load(piece);
    if (!el) return over(piece);
    el.play().catch((error) => {
      if (piece.done || held.includes(piece)) return;
      if (error?.name === 'NotAllowedError') hold(piece);
      else over(piece);
    });
    if (upcoming[0]) load(upcoming[0]);
    return undefined;
  }

  /** Refused before a touch: this piece and the ones after it wait for the bar's tap. */
  function hold(piece) {
    if (!held.length) status({ voice: 'held until this browser is tapped: it plays no sound before' });
    readied = false;
    const pieces = [piece, ...(playing === piece ? upcoming : [])];
    if (playing === piece) {
      playing = null;
      upcoming = [];
    }
    for (const each of pieces) {
      letGo(each);
      told(each);
      held.push(each);
    }
    clearTimeout(heldTimer);
    heldTimer = setTimeout(dropHeld, HELD_MS);
    offerHeld();
  }

  function dropHeld() {
    clearTimeout(heldTimer);
    for (const piece of held) URL.revokeObjectURL(piece.url);
    held = [];
    document.getElementById('jester-hear')?.remove();
  }

  /** The bar's "Hear it", a tap: what was kept plays now. */
  function hearHeld() {
    ready();
    const pieces = held;
    held = [];
    dropHeld();
    status({ voice: `a held line played after a tap (${pieces.length} ${pieces.length === 1 ? 'piece' : 'pieces'})` });
    upcoming.push(...pieces);
    if (!playing) startNext();
  }

  function stopPlaying() {
    const pieces = [playing, ...upcoming].filter(Boolean);
    playing = null;
    upcoming = [];
    for (const piece of pieces) over(piece);
    dropHeld();
  }

  function play({ id, bytes, type, stop, queued, gone }) {
    if (!queued || stop) stopPlaying();
    if (stop) return;
    if (gone) return status({ ended: id });
    const raw = atob(bytes);
    const data = new Uint8Array(raw.length);
    for (let i = 0; i < raw.length; i += 1) data[i] = raw.charCodeAt(i);
    const piece = { id, url: URL.createObjectURL(new Blob([data], { type })) };
    // The pieces before it are waiting for a tap: so is this one.
    if (held.length) return hold(piece);
    upcoming.push(piece);
    if (!playing) startNext();
    else load(upcoming[0]);
    return undefined;
  }

  /** The bar at the top of his page: he said something this browser couldn't play, and a tap that plays it. */
  function offerHeld() {
    if (document.getElementById('jester-hear')) return;
    const box = document.createElement('div');
    box.id = 'jester-hear';
    box.className = 'jester-landing jester-hear';
    box.setAttribute('role', 'alert');
    const words = document.createElement('p');
    words.textContent = 'Jester said something. This browser plays sound only after a tap.';
    const no = document.createElement('button');
    no.type = 'button';
    no.textContent = 'Not now';
    no.onclick = dropHeld;
    const yes = document.createElement('button');
    yes.type = 'button';
    yes.className = 'primary';
    yes.textContent = 'Hear it';
    yes.onclick = hearHeld;
    const buttons = document.createElement('div');
    buttons.append(no, yes);
    box.append(words, buttons);
    document.body.append(box);
  }

  // ---------------------------------------------------------------------------
  // A page his server can't open itself: a sign-in
  // ---------------------------------------------------------------------------
  //
  // Google's sign-in sends the browser back to a port on the computer that asked, which here is his server. The tab
  // it lands on shows nothing; its address is what he needs, pasted here.

  /**
   * Where this device is, asked by his server (main/device-location.js) when he's talked to here and the last
   * position is old, or this is a different device: the browser's own location, which it asks the user about the
   * first time. Answered with why not, too, so Settings can say.
   *
   * A browser that's never been answered for this site may only put its question after a tap, and his server asks
   * whenever it needs to know, with no tap behind it: asked that way, some never show the question at all (the
   * user, 2026-11-19: nothing asked until Location was switched off and on in Settings, which is a tap). So while
   * the answer is still "ask", a bar says what he wants and why, and its button asks from a tap. `sure`: asked
   * for from Settings, on purpose; otherwise a "Not now" stands for a week.
   *
   * Allowed once, the bar never comes back, and the position is kept here. A browser that forgets it was allowed
   * (an iPhone's, for his app on the Home Screen, often each time it's opened: the user, 2026-11-19, "still asks me
   * each time on my phone") isn't asked again while the one kept is under 12 hours old, unless it's asked for on
   * purpose (`sure`) or the turn's about where they are (`fresh`): the kept one is answered with, and how old it is.
   */
  let whereDeclined = false;
  function answerWhere({ id, timeoutMs, sure, fresh }) {
    const answer = (fields) => ask({ t: 'msg', message: { type: 'jester/where-told', id, ...fields } }).catch(() => undefined);
    if (!globalThis.isSecureContext || !navigator.geolocation) return answer({ ok: false, code: 2, message: 'This browser can’t tell where it is.' });
    const limit = Math.min(Math.max(Number(timeoutMs) || 20000, 3000), 85000);
    const last = keptWhere();
    const lastAge = last ? Math.max(0, Date.now() - last.at) : Infinity;
    /** This browser has said where it is before: the bar's done its job. */
    const allowedBefore = !!last || storedWhere(WHERE_OK) === '1';
    const fromLast = () => ({ ok: true, lat: last.lat, lon: last.lon, accuracy: last.accuracy, kept: true, ageMs: lastAge });
    let done = false;
    let tapped = false;
    /** Whether the browser still has to ask: its question may be up, or waiting for a tap. */
    let unanswered = false;
    let timer = null;
    const finish = (fields) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      document.getElementById('jester-where')?.remove();
      answer(fields);
    };
    const offer = () =>
      askForWhere(
        () => {
          tapped = true;
          locate();
        },
        () => {
          whereDeclined = true;
          storeWhere(WHERE_NO, String(Date.now()));
          finish({ ok: false, code: 1, message: 'Not now.' });
        }
      );
    const locate = () =>
      navigator.geolocation.getCurrentPosition(
        ({ coords }) => {
          // Kept even when it comes too late for this question: the next is answered with it.
          keepWhere(coords);
          finish({ ok: true, lat: coords.latitude, lon: coords.longitude, accuracy: coords.accuracy });
        },
        (error) => {
          // Refused without a tap, while the browser had still to ask: it wants the tap first. Allowed before, the
          // bar's only put up now; otherwise it's up already.
          if (error.code === 1 && unanswered && !tapped) {
            if (allowedBefore && !document.getElementById('jester-where')) offer();
            return;
          }
          // No position to be had just now (indoors, no signal): where it was last is better than nothing.
          if (error.code !== 1 && last && !sure) return finish(fromLast());
          // Refused: what was kept goes, and the bar isn't put up again for a week, unless it's asked for on purpose.
          if (error.code === 1) forgetWhere();
          finish({ ok: false, code: error.code, message: error.message });
        },
        { enableHighAccuracy: false, maximumAge: 5 * 60 * 1000, timeout: limit }
      );
    timer = setTimeout(() => finish(last && !sure ? fromLast() : { ok: false, code: 3, message: '', ...(unanswered ? { asking: true } : {}) }), limit);
    const state = navigator.permissions?.query ? navigator.permissions.query({ name: 'geolocation' }).then((status) => status.state, () => 'unknown') : Promise.resolve('unknown');
    state.then((allowed) => {
      if (done) return;
      if (allowed === 'denied') return finish({ ok: false, code: 1, message: 'Location is turned off for this site.' });
      if (allowed === 'granted') return locate();
      // The browser would ask again: not while the one kept here will do.
      if (last && !sure && !fresh && lastAge < KEEP_WHERE_MS) return finish(fromLast());
      unanswered = true;
      // Allowed here before: the browser's own question, if it has one, with no bar of his.
      if (allowedBefore) return locate();
      if (!sure && (whereDeclined || Date.now() - Number(storedWhere(WHERE_NO) || 0) < NOT_NOW_MS)) return finish({ ok: false, code: 1, message: 'Not now.' });
      offer();
      // And at once, for a browser that will ask without the tap.
      locate();
    });
  }

  /** Where this device was last, as this browser said: kept here, and only here. */
  const WHERE = 'jesterWhere';
  /** When "Not now" was said to the bar, or the browser's question refused. */
  const WHERE_NO = 'jesterWhereNo';
  /** This browser has said where it is, once. */
  const WHERE_OK = 'jesterWhereOk';
  const KEEP_WHERE_MS = 12 * 60 * 60 * 1000;
  const NOT_NOW_MS = 7 * 24 * 60 * 60 * 1000;
  function storedWhere(key) {
    try {
      return localStorage.getItem(key);
    } catch {
      return null;
    }
  }
  function storeWhere(key, value) {
    try {
      if (value === null) localStorage.removeItem(key);
      else localStorage.setItem(key, value);
    } catch {
      /* storage refused: asked as before */
    }
  }
  /** The position kept, if it's a day old at most. */
  function keptWhere() {
    try {
      const kept = JSON.parse(storedWhere(WHERE) || 'null');
      const fine = kept && [kept.lat, kept.lon, kept.at].every(Number.isFinite) && Date.now() - kept.at < 24 * 60 * 60 * 1000 && kept.at <= Date.now() + 60000;
      return fine ? { lat: kept.lat, lon: kept.lon, accuracy: Math.max(0, Number(kept.accuracy) || 0), at: kept.at } : null;
    } catch {
      return null;
    }
  }
  function keepWhere(coords) {
    storeWhere(WHERE, JSON.stringify({ lat: coords.latitude, lon: coords.longitude, accuracy: Math.round(coords.accuracy || 0), at: Date.now() }));
    storeWhere(WHERE_OK, '1');
    storeWhere(WHERE_NO, null);
  }
  function forgetWhere() {
    storeWhere(WHERE, null);
    storeWhere(WHERE_OK, null);
    storeWhere(WHERE_NO, String(Date.now()));
  }

  /** The bar over his page: what he wants to know and why, and the tap a browser needs before it asks. */
  function askForWhere(allow, later) {
    document.getElementById('jester-where')?.remove();
    const box = document.createElement('div');
    box.id = 'jester-where';
    box.className = 'jester-landing';
    box.setAttribute('role', 'dialog');
    box.setAttribute('aria-label', 'Location');
    const words = document.createElement('p');
    words.textContent = 'Jester would like to know where this device is, for the weather and what’s near you. Your browser will ask you to allow it.';
    const yes = document.createElement('button');
    yes.type = 'button';
    yes.className = 'primary';
    yes.textContent = 'Allow location';
    yes.onclick = () => {
      words.textContent = 'Your browser is asking: choose Allow.';
      yes.disabled = true;
      allow();
    };
    const no = document.createElement('button');
    no.type = 'button';
    no.textContent = 'Not now';
    no.onclick = later;
    const buttons = document.createElement('div');
    buttons.append(no, yes);
    box.append(words, buttons);
    document.body.append(box);
  }

  function openUrl({ url, landing, opened }) {
    if (!/^https?:\/\//i.test(String(url))) return;
    // Opened already, in the tap that asked for it (openAsked): only where to paste the address it ends on.
    if (opened) return void (landing && askForLanding(url, false));
    const tab = window.open(url, '_blank', 'noopener');
    if (landing) askForLanding(url, !tab);
  }

  function askForLanding(url, blocked) {
    document.getElementById('jester-landing')?.remove();
    const box = document.createElement('form');
    box.id = 'jester-landing';
    box.className = 'jester-landing';
    const words = document.createElement('p');
    words.textContent = blocked
      ? 'Your browser kept the sign-in from opening. Open it, sign in, then paste the address of the page it ends on (it starts with http://127.0.0.1 and says it can’t be reached).'
      : 'Sign in in the tab that opened. It ends on a page that can’t be reached: copy that page’s whole address from the address bar and paste it here.';
    const open = document.createElement('a');
    open.href = url;
    open.target = '_blank';
    open.rel = 'noopener';
    open.textContent = 'Open the sign-in';
    const input = document.createElement('input');
    input.type = 'url';
    input.placeholder = 'http://127.0.0.1:…/?state=…&code=…';
    input.required = true;
    const error = document.createElement('p');
    error.className = 'error';
    error.setAttribute('role', 'alert');
    const send = document.createElement('button');
    send.type = 'submit';
    send.className = 'primary';
    send.textContent = 'Finish signing in';
    const cancel = document.createElement('button');
    cancel.type = 'button';
    cancel.textContent = 'Cancel';
    cancel.onclick = () => box.remove();
    box.onsubmit = async (event) => {
      event.preventDefault();
      send.disabled = true;
      const reply = await ask({ t: 'msg', message: { type: 'jester/sign-in-return', url: input.value } });
      send.disabled = false;
      if (reply?.ok) box.remove();
      else error.textContent = reply?.error || 'His server didn’t answer.';
    };
    const buttons = document.createElement('div');
    buttons.append(cancel, send);
    box.append(words, open, input, error, buttons);
    document.body.append(box);
    input.focus();
  }

  // A click or a key here makes this the browser he's talking to. Not in Jester's own app on a Mac, whose window this
  // is when it uses him in the cloud: the Mac's own voice page is his ears there, and it claims him itself.
  //
  // The end of a touch, a click or a key is what lets a browser play his voice (ready): a touch's start isn't one.
  //
  // His app on a phone's Home Screen is in the user's hand while it's open, so it's talked through as it opens or
  // comes to the front, as the Mac's window is when it's focused. Before, it waited for a tap, and what he said as it
  // opened went to nobody (2026-11-19: "Nobody's browser is open to play his voice" each time it was opened).
  if (!/\bElectron\//.test(navigator.userAgent)) {
    addEventListener('pointerdown', claim, { capture: true });
    addEventListener('keydown', claim, { capture: true });
    for (const type of ['touchend', 'click', 'keydown']) addEventListener(type, ready, { capture: true, passive: true });
    if (standalone()) {
      // (Started again with him, by nobody's hand: talked through as it was, unless they've taken up another since.)
      if (document.visibilityState !== 'hidden') globalThis.jesterWeb.restarted ? (claimed = true) : claim();
      document.addEventListener('visibilitychange', () => document.visibilityState === 'visible' && claim());
    }
    // Back in front with the mic still wanted (the connection lasted while it was away): the kept one, going again, or
    // a new one for one that was lost meanwhile.
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState !== 'visible' || !micWanted) return;
      // Nothing came while it was away: not counted against it (checkMic) until it's had a moment back in front.
      soundFrom = Date.now();
      openMic();
    });
  }
  /**
   * His iPhone app's own hands (main/phone-hands.js): what it runs itself without the Mac (the Roku over home Wi-Fi),
   * told to his server as this page connects and whenever the app says they've changed ('jester-hands' on window);
   * steps it's given run there (`jesterPhone.hands.do`), answered as the Mac's program would answer; and boxes of a
   * script's files, sealed on the Mac for this phone, opened and kept there (`hands.keep`), never here. Only in the
   * app: anywhere else there's no `jesterPhone.hands`, nothing's said, and nothing's ever sent here to run.
   *
   * Pairing with a Mac (main/phone-pair.js) is the app's alone too: each jester/phone-pair from the server goes to
   * `hands.pair`, whose own native sheet asks and shows the code (never this page, which the server writes); what it
   * hands back (a start, a "not now", a reveal) is sent on as it is. A box comes with its Mac's signature (`mac`,
   * `sig`), which the app checks against the key it pinned for that Mac before it keeps anything.
   *
   * The phone's own features (step 3, main/phone-uses.js): the ops the app can do now are told with its hands (`uses`);
   * one asked of it (jester/phone-use, with how long the server waits: `timeoutMs`) goes to `hands.use`, and its
   * plain-words answer back (jester/phone-used). The scenes (jester/phone-scripts) go to `hands.scripts` for the app to
   * keep, so it can run one itself with the server down. And the app's own ways in (Siri's "Ask Jester", "Tell Jester
   * …", a Shortcut) come here as window events, each with when it was asked (`at`): 'jester-phone-listen', to listen as
   * a tap on the orb does, and 'jester-phone-say' with {text}, sent as said aloud (`spoken`). With the server away
   * they're held, and done once it's back only if they're fresh (siriFresh).
   *
   * Any app on the phone, worked by touch (step 4, main/phone-tasks.js): whether the helper that does it is on the
   * phone, and paired, is told with the hands (`helper`); a task his brain begins (jester/phone-task, by its id) goes to
   * `hands.task`, which starts the helper and polls his server for the task's commands natively, and whether it took
   * it goes back at once (jester/phone-tasked). The commands and the screens never pass through this page.
   */
  const phoneHands = () => (inPhoneApp ? globalThis.jesterPhone?.hands || null : null);
  async function tellHands() {
    const hands = phoneHands();
    if (!hands || !open) return;
    try {
      const state = (await hands.state()) || {};
      const plain = (value) => (value && typeof value === 'object' && !Array.isArray(value) ? value : {});
      // `apps`: the projector's, as the app last read them, for the title lookup on the server (phone-hands.js argsFor).
      // `macs`: the Macs the app has paired with, whose boxes alone it keeps (an app from before says none: left out).
      const macs = Array.isArray(state.macs) ? state.macs.filter((mac) => typeof mac === 'string') : null;
      // `uses`: the phone's own features it can do now (an app from before them says none).
      const uses = Array.isArray(state.uses) ? state.uses.filter((op) => typeof op === 'string') : [];
      // `helper`: whether the helper that works the phone's other apps is installed, and paired (an older app: neither).
      const helper = { installed: state.helper?.installed === true, paired: state.helper?.paired === true };
      ask({ t: 'msg', message: { type: 'jester/phone-hands', kinds: plain(state.kinds), seal: typeof state.seal === 'string' ? state.seal : '', held: plain(state.held), apps: plain(state.apps), uses, helper, ...(macs ? { macs } : {}) } }).catch(() => undefined);
    } catch (err) {
      console.error(err);
    }
  }
  async function doHands({ id, block, kind, args, timeoutMs }) {
    const hands = phoneHands();
    let answer;
    try {
      answer = hands ? await hands.do({ block, kind, args: Array.isArray(args) ? args.map(String) : [], timeoutMs }) : { code: 2, out: '', err: 'That needs your Mac.' };
    } catch (err) {
      answer = { code: 1, out: '', err: String(err?.message || err) };
    }
    // `retry`: it couldn't reach the thing (the lights out of range, Bluetooth off), so the server tries the next.
    ask({ t: 'msg', message: { type: 'jester/phone-did', id, code: Number.isInteger(answer?.code) ? answer.code : 1, out: String(answer?.out ?? ''), err: String(answer?.err ?? ''), ...(answer?.retry === true ? { retry: true } : {}) } }).catch(() => undefined);
  }
  async function keepHands({ block, kind, version, box, mac, sig }) {
    const hands = phoneHands();
    if (!hands) return;
    try {
      // `phone`: the id this page gave his server (deviceId), which the box was sealed for and which opens it; `mac`
      // and `sig`: who sealed it, and its signature, checked by the app against the key it pinned for that Mac.
      const kept = await hands.keep({ block, kind, version, box, phone: deviceId(), mac: typeof mac === 'string' ? mac : '', sig: typeof sig === 'string' ? sig : '' });
      if (!kept?.ok) console.warn('Jester: a box for this phone wasn’t kept:', kept?.why || 'no reason given');
    } catch (err) {
      console.error(err);
    }
    // What it holds now, told again: the app may say so itself too, and the server takes either.
    tellHands();
  }
  async function pairHands(message) {
    const hands = phoneHands();
    if (typeof hands?.pair !== 'function') return;
    try {
      const answer = await hands.pair(message);
      // Only a step of pairing goes back, as the app gave it: this page adds nothing to it.
      if (answer && typeof answer === 'object' && answer.type === 'jester/phone-pair' && ['start', 'later', 'reveal'].includes(answer.step)) ask({ t: 'msg', message: answer }).catch(() => undefined);
    } catch (err) {
      console.error(err);
    }
  }
  /**
   * One of the phone's own features, asked of it: the app's plain-words answer goes back as it is, and nothing more.
   * `timeoutMs`: how long his server waits for it, so the app answers a moment before (a text still on the screen is
   * said to be waiting for the user's Send, not left unanswered: PhoneUse.swift).
   */
  async function useHands({ id, op, args, timeoutMs }) {
    const hands = phoneHands();
    let answer;
    try {
      const waits = Number.isFinite(timeoutMs) && timeoutMs > 0 ? { timeoutMs } : {};
      answer = typeof hands?.use === 'function' ? await hands.use({ op: String(op ?? ''), args: args && typeof args === 'object' && !Array.isArray(args) ? args : {}, ...waits }) : { ok: false, text: 'This iPhone app can’t do that yet: it may need updating.' };
    } catch (err) {
      answer = { ok: false, text: String(err?.message || err) };
    }
    const data = answer?.data && typeof answer.data === 'object' ? answer.data : null;
    ask({ t: 'msg', message: { type: 'jester/phone-used', id, ok: answer?.ok === true, text: String(answer?.text ?? ''), ...(data ? { data } : {}) } }).catch(() => undefined);
  }
  /** A task on the phone begun by his brain: the app's at-once answer (it took it, or why not) goes back as it is. */
  async function taskHands({ task, caption }) {
    const hands = phoneHands();
    if (typeof task !== 'string') return;
    let answer;
    try {
      answer = typeof hands?.task === 'function' ? await hands.task({ task, caption: typeof caption === 'string' ? caption.slice(0, 80) : '' }) : { ok: false, why: 'This iPhone app can’t work other apps yet: it may need updating.' };
    } catch (err) {
      answer = { ok: false, why: String(err?.message || err) };
    }
    const why = answer?.ok !== true && typeof answer?.why === 'string' ? answer.why : '';
    ask({ t: 'msg', message: { type: 'jester/phone-tasked', task, ok: answer?.ok === true, ...(why ? { why } : {}) } }).catch(() => undefined);
  }
  /** The scenes, for the app to keep (unsigned: a scene only names controls, which run by their signed manifest). */
  async function scenesHands({ scenes }) {
    const hands = phoneHands();
    if (typeof hands?.scripts !== 'function') return;
    try {
      await hands.scripts({ scenes: Array.isArray(scenes) ? scenes : [] });
    } catch (err) {
      console.error(err);
    }
  }
  globalThis.addEventListener?.('jester-hands', () => tellHands());

  /*
   * Siri's ways in come as window events, each with `at`, when it was asked (ms since 1970; one without is taken as
   * asked now). Only those asked in the last SIRI_FRESH_MS are done: the rest are dropped. Sent at once while his
   * server's connected; otherwise held here, apart from the queue of what's sent on connecting again, until it is. Until
   * 2026-12-19 they waited in that queue however long the server was away, so a "Tell Jester open the garage" said with
   * it down was done hours later, and an "Ask Jester" from then opened the mic. Held ones go once the app's told its
   * hands again, so his brain knows what the phone can do before he hears what's asked of it.
   */
  const SIRI_FRESH_MS = 60_000;
  const SIRI_MOST = 4;
  /** How long what's held waits, on connecting again, for the app to say what it can do (afterHands). */
  const HANDS_WAIT_MS = 1500;
  let siriHeld = [];
  function siriAt(detail) {
    let at = Number(detail?.at);
    // Seconds (Swift's timeIntervalSince1970), not ms: no time in ms since 1973 is that small.
    if (at > 0 && at < 1e11) at *= 1000;
    const now = Date.now();
    return Number.isFinite(at) && at > 0 && at <= now + 5000 ? at : now;
  }
  const siriStale = () => console.warn('Jester: something asked through Siri waited too long to be done now.');
  function siriAsked(detail, go) {
    const at = siriAt(detail);
    // Connected: done now, unless it waited in the app itself that long (it holds them a minute, for his page).
    if (open) return Date.now() - at < SIRI_FRESH_MS ? go() : siriStale();
    siriHeld = [...siriHeld, { at, go }].slice(-SIRI_MOST);
    return undefined;
  }
  function siriFresh() {
    // Gone again meanwhile: still held, for the next connection (never into the queue).
    if (!open) return;
    const held = siriHeld;
    siriHeld = [];
    for (const one of held) {
      if (Date.now() - one.at < SIRI_FRESH_MS) one.go();
      else siriStale();
    }
  }
  /** Once the app's said what it can do again (tellHands), or after a moment if it doesn't: what's held goes. */
  function afterHands(go) {
    let went = false;
    const finish = () => {
      if (went) return;
      went = true;
      clearTimeout(timer);
      go();
    };
    const timer = setTimeout(finish, HANDS_WAIT_MS);
    tellHands().then(finish, finish);
  }
  // Siri's "Ask Jester" (and the Control Center button): he listens, as when the orb's tapped, unless he already is
  // (a tap while he listens stops him, which Siri never means).
  globalThis.addEventListener?.('jester-phone-listen', (event) => {
    if (!inPhoneApp) return;
    siriAsked(event?.detail, () => {
      claim();
      if (document.body?.dataset?.state === 'listening') return;
      ask({ t: 'msg', message: { type: 'jester/talk-now' } }).catch(() => undefined);
    });
  });
  // "Tell Jester …" the phone couldn't do itself: words said to Siri, so they go as said (`spoken`), not as typed. He
  // answers aloud, on this phone (it claims his voice first), and a yes in them is held to what a spoken yes is. A
  // server from before `spoken` takes them as typed, and writes its answer.
  globalThis.addEventListener?.('jester-phone-say', (event) => {
    const text = typeof event?.detail?.text === 'string' ? event.detail.text.trim() : '';
    if (!inPhoneApp || !text) return;
    siriAsked(event?.detail, () => {
      claim();
      ask({ t: 'msg', message: { type: 'jester/talk-type', text: text.slice(0, 4000), spoken: true } }).catch(() => undefined);
    });
  });

  connect();
})();

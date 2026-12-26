/**
 * The Mac's line to Jester's brain on a server ("Use Jester in the cloud", Settings › Jester in the cloud).
 *
 * With it on, the conversation, memory, tasks, reminders, mail and briefs are the server's (main.js JESTER_SERVER),
 * the same ones his website shows; the Mac is his hands, eyes and ears. Over the server's web gateway socket
 * (web-gateway.js), as a client of the role 'mac':
 *
 *   - his ears and mouth, when the Mac is the one being talked to: the always-on mic's audio goes up, and his voice
 *     is played here, through the same hidden voice page as ever (voice-page.js). It's made here too, by the Mac's
 *     own Kokoro, when it's there: the server says what to say, piece by piece (`make`), and which piece to play;
 *     the sound never leaves the Mac. Otherwise the server makes it and sends it down;
 *   - his hands (remote-hands.js): the server asks, the Mac's own voice runner and assistant do it, and Controls on
 *     his website runs the Mac's scripts (script-remote.js says what it may);
 *   - how long since the user touched the Mac, so the server knows whether they're here.
 *
 * Reconnects by itself, a little slower each time, for as long as it's on.
 */

import WebSocket from 'ws';
import { fromPhrase } from './voice/phrase.js';

/** The zone this Mac keeps time in: his server tells the time by it while the Mac's the one talked to (device-zone.js). */
const zoneName = () => {
  try {
    return String(Intl.DateTimeFormat().resolvedOptions().timeZone || '');
  } catch {
    return '';
  }
};

const RETRY_MS = [1000, 2000, 5000, 10000, 30000];
/** How often what the hands are up to is looked at, and the user's idle time sent. */
const STATE_MS = 200;
const PRESENCE_MS = 10000;
/**
 * His server asks each device whether it's still there every 25 s (web-gateway.js BEAT_MS). Once it has asked this
 * Mac, going this long without being asked again means the line is dead though nothing has said so (the server's
 * machine frozen, a network that drops what's sent without a word): it's closed here and tried afresh. An older
 * server never asks, and is never held to this.
 */
const SERVER_QUIET_MS = 70_000;
/** A piece of his voice made here and never played (a line cut short) is let go after this long, or past this many. */
const KEEP_MS = 2 * 60 * 1000;
const KEEP_MOST = 32;
const PLAYED_MOST = 3;
/** How much of the mic's audio is kept to be asked about: the eight seconds Smart Turn hears, and the asking's time. */
const RECENT_SAMPLES = 12 * 16000;
/** A task's steps go up at most this often (the phone's card of it shows the newest): the last one's never dropped. */
const STEP_MS = 500;

/** The link the user pasted ("https://jester.tailnet.ts.net/?key=…"), as the socket's address and its key; null if it isn't one. */
export function parseCloudLink(link) {
  let url;
  try {
    url = new URL(String(link || '').trim());
  } catch {
    return null;
  }
  const key = url.searchParams.get('key') || '';
  if (!['https:', 'http:'].includes(url.protocol) || key.length < 16) return null;
  // Plain http only to this machine (a test, or an SSH tunnel): anything else carries the key in the clear.
  if (url.protocol === 'http:' && !['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)) return null;
  return { origin: url.origin, socket: `${url.protocol === 'https:' ? 'wss' : 'ws'}://${url.host}/socket`, key, page: `${url.origin}/?key=${encodeURIComponent(key)}` };
}

/** A server's address as typed ("jester.tail1234.ts.net", with or without https://), as its origin. Throws in words. */
export function serverOrigin(input) {
  const text = String(input ?? '').trim();
  if (!text) throw new Error('Type his server’s address, like jester.your-tailnet.ts.net.');
  let url;
  try {
    url = new URL(/^[a-z]+:\/\//i.test(text) ? text : `https://${text}`);
  } catch {
    throw new Error('That isn’t a server’s address. It looks like jester.your-tailnet.ts.net.');
  }
  const local = ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname);
  if (url.protocol !== 'https:' && !(local && url.protocol === 'http:')) throw new Error('His server’s address starts with https://.');
  return url.origin;
}

/** Signs in to his server with the password, as his sign-in page does: the key it answers with, or why not, in words. */
export async function cloudKeyFor(server, password, { fetchImpl = globalThis.fetch } = {}) {
  const origin = serverOrigin(server);
  if (!password) throw new Error('Type the password you set for Jester (his website’s Settings › Devices).');
  let response;
  try {
    response = await fetchImpl(`${origin}/sign-in`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ password }), redirect: 'error', signal: AbortSignal.timeout(15000) });
  } catch {
    throw new Error('His server couldn’t be reached at that address. Check it, and that this Mac is online.');
  }
  const reply = await response.json().catch(() => ({}));
  if (!response.ok || !reply.ok) throw new Error(reply.error || (response.status === 404 ? 'That server has no password set. Set one on his website (Settings › Devices), or paste his link.' : `His server answered ${response.status}.`));
  const cookie = (response.headers.getSetCookie?.() || []).map((line) => /^jester_key=([^;]+)/.exec(line)?.[1]).find(Boolean);
  const key = cookie ? decodeURIComponent(cookie) : '';
  if (key.length < 16) throw new Error('His server signed in, but gave no key. Is it up to date?');
  return key;
}

/**
 * @param {object} deps
 * @param {{socket:string, key:string, origin:string}} deps.link   parseCloudLink's
 * @param {(op:'open'|'close') => void} deps.onVoice   open or close the always-on mic, for the server
 * @param {(sound:{id?:number, bytes?:Buffer, type?:string, stop?:boolean}) => void} deps.onPlay   his voice, to play here
 * @param {(text:string, options:{signal:AbortSignal, tight?:boolean, speed?:number, voice?:string}) => Promise<{bytes:Uint8Array, type:string, seconds?:number}|null>} [deps.makeVoice]
 *   his voice made here (kokoro.js sound): null when it can't be
 * @param {() => string} [deps.voiceState]   kokoro.js state: 'missing' means the server makes it
 * @param {() => boolean} [deps.claims]   whether the user is at this Mac as its line opens: only then is it the one talked to
 * @param {() => boolean} [deps.voiceLoaded]   whether it's loaded here: until it is, the server makes his voice
 * @param {(samples:Float32Array) => Promise<{score:number}|null>} [deps.hearTurn]   whether what was said into this Mac's
 *   mic sounds finished (turn.js): his server asks at each short pause, as it's too slow to tell in time itself
 * @param {(voice?:string) => void} [deps.onWarm]   someone's started talking to him: his voice loads meanwhile
 * @param {(request:object) => Promise<any>} deps.onHands   do what the server asks; the result goes back
 * @param {() => object} deps.handsState   { running, asking, abilities }: sent when it changes
 * @param {() => number} deps.idleSeconds
 * @param {{id:string, name:string}} [deps.device]   which of the user's computers this is (devices.js)
 * @param {() => object|null} [deps.scripts]   this Mac's scripts as his brain there is told them (scripts.js snapshot)
 * @param {(frame:object) => void} [deps.onFrame]   anything else the server says (a move's answer)
 * @param {() => void} [deps.onRefused]   the server turned its key away: the user has to sign in again
 * @param {(connected:boolean) => void} [deps.onChange]
 * @param {object|null} [deps.build]   which Jester this Mac is (build-stamp.js buildFrame), said in its hello
 * @param {(build:object|null) => void} [deps.onWelcome]   which Jester the server is, from its welcome (null: one from
 *   before 2026-12-17, which says nothing)
 */
export function createCloudLink({ link: given, device = null, build = null, onWelcome = () => undefined, onVoice, onPlay, onHands, handsState, idleSeconds, makeVoice = null, voiceState = () => 'missing', voiceLoaded = () => true, hearTurn = null, onWarm = () => undefined, onChange = () => undefined, onFrame = () => undefined, onRefused = () => undefined, scripts = () => null, log = () => undefined, now = Date.now, WebSocketImpl = WebSocket, claims = () => true, quietMs = SERVER_QUIET_MS, presenceMs = PRESENCE_MS }) {
  /** Where it connects, and with what key: changed when the user signs in again (`use`). */
  let link = given;
  /** The server said the key isn't its own (it was replaced): told once, and tried again more slowly. */
  let refused = false;
  let socket = null;
  let connected = false;
  let closed = false;
  let tries = 0;
  let retry = null;
  /** Which Jester the server is, as its welcome said (build-stamp.js); null until one does. */
  let serverBuild = null;
  /**
   * When the server last did something with his voice here (played it, asked for a piece, warmed it as someone
   * started talking): his conversation is the server's, so nothing here touched says someone's talking to him.
   */
  let voiceAt = 0;
  /** When his server last asked whether this Mac's still there (0: not on this line yet, or it's a server that doesn't). */
  let askedAt = 0;
  let lastState = '';
  let wantsClaim = true;
  /** When the user last took him up here, whether or not the line was there to say so. */
  let claimedAt = 0;
  /** Pieces of his voice the server asked for, being made here: id → its AbortController. */
  const making = new Map();
  /** Made, and kept until the server says to play them: id → {bytes, type, at}. */
  const kept = new Map();
  /** The last few played, for one he was stopped in the middle of: the server may ask for it again (speaker.js). */
  const played = new Map();
  /** The mic's audio this line has taken, in samples, as the server counts it too, and the last of it: [{end, samples}]. */
  let sentSamples = 0;
  let recent = [];

  /** The mic's audio from one count to another, or null when that's not here any more (or isn't sent yet). */
  function sentBetween(from, to) {
    if (!(from >= 0) || !(to > from) || to > sentSamples || !recent.length || from < recent[0].end - recent[0].samples.length) return null;
    const out = new Float32Array(to - from);
    for (const { end, samples } of recent) {
      const start = end - samples.length;
      if (end <= from || start >= to) continue;
      out.set(samples.subarray(Math.max(0, from - start), Math.min(samples.length, to - start)), Math.max(0, start - from));
    }
    return out;
  }

  /** The server's at a short pause in what's being said here: whether it sounds finished, told while it still matters. */
  async function soundsFinished(frame) {
    const samples = hearTurn ? sentBetween(Number(frame.from), Number(frame.to)) : null;
    const said = samples ? await Promise.resolve(hearTurn(samples)).catch(() => null) : null;
    send({ t: 'turn-said', id: frame.id, ...(Number.isFinite(said?.score) ? { score: said.score } : {}) });
  }

  /** A step of the assistant's task waiting to go up (`step`), when one went less than STEP_MS ago. */
  let stepWaiting = null;
  let stepTimer = null;
  let stepAt = -Infinity;

  function send(frame) {
    if (connected) socket.send(JSON.stringify(frame));
  }

  /**
   * This Mac's scripts, as they are now, for his brain on the server: what it can run here, and what's on. Before
   * 2026-12-01 only Controls on his website knew them, so "open up Hulu on the projector" was taken for AirPlay.
   */
  function scriptsNow() {
    try {
      return scripts() ?? null;
    } catch (err) {
      log('cloud: this Mac’s scripts couldn’t be read for the server:', err.message);
      return null;
    }
  }

  const makesVoice = () => {
    try {
      return !!makeVoice && voiceState() !== 'missing';
    } catch {
      return false;
    }
  };

  /** A piece the server wants said: made here and kept, and the server told how long it lasts, or that it can't be. */
  function make(frame) {
    const id = frame.id;
    if (!Number.isFinite(id) || making.has(id)) return;
    // Let go after a quiet spell (kokoro.js), it's most of a second to load again: the server makes this piece
    // meanwhile, and the next is made here.
    if (!voiceLoaded()) {
      onWarm(typeof frame.voice === 'string' ? frame.voice : undefined);
      return send({ t: 'made', id, ok: false });
    }
    const controller = new AbortController();
    making.set(id, controller);
    const options = { signal: controller.signal, ...(frame.tight === true ? { tight: true } : {}), ...(Number.isFinite(frame.speed) ? { speed: frame.speed } : {}), ...(typeof frame.voice === 'string' ? { voice: frame.voice } : {}) };
    Promise.resolve()
      .then(() => makeVoice(String(frame.text || ''), options))
      .catch((err) => {
        if (!controller.signal.aborted) log('cloud: couldn’t make his voice here:', err.message);
        return null;
      })
      .then((sound) => {
        if (making.get(id) !== controller) return;
        making.delete(id);
        if (controller.signal.aborted) return;
        if (!sound?.bytes) return send({ t: 'made', id, ok: false, ...(makesVoice() ? {} : { missing: true }) });
        for (const [each, piece] of kept) if (kept.size >= KEEP_MOST || now() - piece.at > KEEP_MS) kept.delete(each);
        kept.set(id, { bytes: sound.bytes, type: String(sound.type || 'audio/wav'), at: now() });
        send({ t: 'made', id, ok: true, seconds: Number(sound.seconds) || 0 });
      });
  }

  function unmake(id) {
    making.get(id)?.abort();
    making.delete(id);
    kept.delete(id);
  }

  function forgetMade() {
    for (const controller of making.values()) controller.abort();
    making.clear();
    kept.clear();
    played.clear();
  }

  function connect() {
    if (closed) return;
    // One line at a time: a try already on its way, or open, is the one.
    if (socket && (socket.readyState === 0 || socket.readyState === 1)) return;
    const mine = new WebSocketImpl(link.socket, { headers: { Authorization: `Bearer ${link.key}` }, handshakeTimeout: 10000 });
    socket = mine;
    askedAt = 0;
    socket.on('ping', () => {
      if (socket === mine) askedAt = Date.now();
    });
    socket.on('open', () => {
      connected = true;
      refused = false;
      tries = 0;
      lastState = '';
      sentSamples = 0;
      recent = [];
      log('cloud: connected to', link.origin);
      send({ t: 'hello', role: 'mac', device, zone: zoneName(), ...(makesVoice() ? { makesVoice: true } : {}), keepsPlayed: true, ...(hearTurn ? { hearsTurns: true } : {}), ...(build ? { build } : {}) });
      // The one being talked to, when it's this Mac's to say so (`claims`: they're at it). Not on every line opened:
      // until 2026-12-10 a Mac that came back after the server restarted, or after a blip in its Wi-Fi, took him
      // from the phone they were talking through, which went deaf until its page was tapped. Back at the Mac, it's
      // claimed then (main.js, presence).
      if (wantsClaim && claims()) send({ t: 'voice-claim', again: true, ...(claimedAt ? { ago: Date.now() - claimedAt } : {}) });
      send({ t: 'presence', idleSeconds: idleSeconds() });
      pushState();
      // What its scripts are, for his brain there: Controls on his website reads them anyway when a Mac comes.
      send({ t: 'scripts', scripts: scriptsNow() });
      onChange(true);
    });
    socket.on('message', (data, binary) => {
      if (binary) return;
      let frame;
      try {
        frame = JSON.parse(String(data));
      } catch {
        return;
      }
      if (frame.t === 'welcome') {
        // Which Jester the server is: a piece that's behind updates itself (self-update.js).
        serverBuild = frame.build && typeof frame.build === 'object' ? frame.build : null;
        try {
          onWelcome(serverBuild);
        } catch (err) {
          log('cloud: the server’s welcome couldn’t be taken:', err.message);
        }
        return;
      }
      if (frame.t === 'play' || frame.t === 'make' || frame.t === 'warm') voiceAt = now();
      if (frame.t === 'voice') onVoice(frame.op === 'open' ? 'open' : 'close');
      else if (frame.t === 'play' && frame.made !== undefined) {
        // A piece made here: played from what's kept.
        const piece = kept.get(frame.made) || played.get(frame.made);
        kept.delete(frame.made);
        played.delete(frame.made);
        if (!piece) {
          log('cloud: asked to play a piece of his voice that isn’t here');
          return send({ t: 'voice-status', report: { ended: frame.id } });
        }
        played.set(frame.made, piece);
        if (played.size > PLAYED_MOST) played.delete(played.keys().next().value);
        const phrase = frame.near > 0 ? fromPhrase(piece.bytes, Number(frame.near)) : { bytes: piece.bytes, from: 0 };
        // Where that is in it: the server hasn't its sound to tell by (speaker.js onFrom).
        if (phrase.from) send({ t: 'voice-status', report: { from: phrase.from, of: frame.id } });
        onPlay({ id: frame.id, type: piece.type, bytes: phrase.bytes, queued: frame.queued === true });
      } else if (frame.t === 'play') onPlay(frame.stop ? { stop: true } : { id: frame.id, type: String(frame.type || 'audio/wav'), bytes: Buffer.from(String(frame.bytes || ''), 'base64'), queued: frame.queued === true });
      else if (frame.t === 'make') makesVoice() ? make(frame) : send({ t: 'made', id: frame.id, ok: false, missing: true });
      else if (frame.t === 'unmake') unmake(frame.id);
      else if (frame.t === 'turn') void soundsFinished(frame);
      else if (frame.t === 'warm') {
        if (makesVoice()) onWarm(typeof frame.voice === 'string' ? frame.voice : undefined);
      } else if (frame.t === 'hands') {
        Promise.resolve()
          .then(() => onHands(frame))
          .then(
            (result) => send({ t: 'hands-reply', id: frame.id, result: result ?? null }),
            (err) => send({ t: 'hands-reply', id: frame.id, error: String(err?.message || err) })
          );
      } else onFrame(frame);
    });
    socket.on('close', () => {
      // A line given up for a newer one (signed in again): its end is nothing.
      if (socket !== mine) return;
      const was = connected;
      connected = false;
      forgetMade();
      // The mic was the server's to open: with no server, it's closed.
      onVoice('close');
      if (was) {
        log('cloud: disconnected');
        onChange(false);
      }
      // Turned away, it's tried again only now and then: signing in again connects at once (use).
      if (!closed) retry = setTimeout(connect, refused ? RETRY_MS.at(-1) : RETRY_MS[Math.min(tries++, RETRY_MS.length - 1)]);
    });
    socket.on('error', (err) => {
      // Reached, and turned away: its key was replaced, or the user signed this Mac out. Signing in again mends it.
      if (/\b401\b/.test(String(err?.message))) {
        if (!refused) {
          refused = true;
          log('cloud: the server no longer takes this Mac’s key: sign in again');
          onRefused();
        }
        return;
      }
      if (tries < 2 || tries % 10 === 0) log('cloud: can’t reach the server:', err.message);
    });
  }

  function pushState() {
    let state;
    try {
      state = handsState();
    } catch {
      return;
    }
    const text = JSON.stringify(state);
    if (text === lastState) return;
    lastState = text;
    send({ t: 'hands-state', ...state });
  }

  const stateTimer = setInterval(() => connected && pushState(), STATE_MS);
  const presenceTimer = setInterval(() => {
    if (!connected) return;
    if (askedAt && Date.now() - askedAt > quietMs) {
      log('cloud: the server has gone quiet: this line is closed, and tried afresh');
      askedAt = 0;
      // Its 'close' follows, and the next try with it.
      return void socket?.terminate?.();
    }
    send({ t: 'presence', idleSeconds: idleSeconds() });
  }, presenceMs);
  stateTimer.unref?.();
  presenceTimer.unref?.();
  connect();

  return {
    get connected() {
      return connected;
    },
    /** How many pieces of his voice made here are kept, waiting to be played. */
    get voiceKept() {
      return kept.size;
    },
    /** Which Jester the server said it is, as it welcomed this line (null: not yet, or one from before). */
    get serverBuild() {
      return serverBuild;
    },
    /** When the server last played, made or warmed his voice here (ms; 0: not since starting). */
    get voiceAt() {
      return voiceAt;
    },
    /** The server turned this Mac's key away, and nothing's mended it yet. */
    get refused() {
      return refused;
    },
    /** Signed in again: the new key, used at once. */
    use(next) {
      link = next;
      refused = false;
      tries = 0;
      clearTimeout(retry);
      const old = socket;
      socket = null;
      if (connected) {
        connected = false;
        forgetMade();
        onVoice('close');
        onChange(false);
      }
      try {
        old?.terminate();
      } catch {
        /* not open */
      }
      connect();
    },
    /** The Mac is the one being talked to: its mic opens if he's listening, and his voice plays here. */
    claim() {
      wantsClaim = true;
      claimedAt = Date.now();
      send({ t: 'voice-claim' });
    },
    /** The mic's audio, 16 kHz mono floats. */
    audio(samples) {
      if (!connected || !samples?.length) return;
      socket.send(Buffer.from(samples.buffer, samples.byteOffset, samples.byteLength));
      sentSamples += samples.length;
      if (!hearTurn) return;
      recent.push({ end: sentSamples, samples: Float32Array.from(samples) });
      while (recent[0].end < sentSamples - RECENT_SAMPLES) recent.shift();
    },
    /** A sound he was playing here ended, or the mic opened (or didn't). */
    status(report) {
      send({ t: 'voice-status', report });
    },
    /**
     * The Mac's assistant has a question: the server asks it in the conversation. `more`: one answered in the user's
     * own words (`open`), with the ways to answer it; `again`: asked again; `kind` 'text': a text's (messages/index.js),
     * which the phone's lock screen shows with no Yes or No (live-activities.js).
     */
    ask(label, more = {}, asked = {}) {
      const options = Array.isArray(more?.options) ? more.options.slice(0, 4).map((option) => String(option).slice(0, 80)) : [];
      // `qid`: the question's own id (assistant.js), for the server's answer to name.
      send({ t: 'hands-ask', label: String(label || ''), ...(more?.open || options.length ? { open: true, options } : {}), ...(more?.again ? { again: true } : {}), ...(more?.kind === 'text' ? { kind: 'text' } : {}), ...(asked?.id ? { qid: String(asked.id).slice(0, 40) } : {}) });
    },
    /**
     * A line he said here himself (a text announced, messages/index.js), for his conversation on the server to keep:
     * who wrote, never what. So "reply to that" has something to follow there.
     */
    note(text) {
      if (!connected || !String(text || '').trim()) return false;
      send({ t: 'note', text: String(text).slice(0, 400) });
      return true;
    },
    /**
     * A step of this Mac's assistant's task ("Click “Play Gunna”"): up to the server for the phone's card of the task
     * (remote-hands.js hands-step), at most twice a second, the newest kept for when it may go.
     */
    step({ task = '', step = '' } = {}) {
      if (!connected || !String(step || '').trim()) return false;
      stepWaiting = { task: String(task || '').slice(0, 200), step: String(step).slice(0, 140) };
      if (stepTimer) return true;
      const go = () => {
        stepTimer = null;
        if (!stepWaiting || !connected) return;
        send({ t: 'hands-step', ...stepWaiting });
        stepWaiting = null;
        stepAt = now();
      };
      const wait = STEP_MS - (now() - stepAt);
      if (wait <= 0) go();
      else {
        stepTimer = setTimeout(go, wait);
        stepTimer.unref?.();
      }
      return true;
    },
    /** Typed to him in the Mac's own window: said to him on the server. */
    told(text) {
      if (!connected) return false;
      send({ t: 'told', text: String(text || '') });
      return true;
    },
    /** Something changed that the server should know at once. */
    stateChanged: pushState,
    /** Anything else for the server: this Mac's things, moved in (move-in.js). */
    send(frame) {
      if (!connected) return false;
      socket.send(JSON.stringify(frame));
      return true;
    },
    /** This Mac's scripts, or what's on, changed: Controls on his website reads them again, and his brain knows them as they are. */
    scriptsChanged(change = {}) {
      if (!connected) return;
      send({ t: 'scripts-changed', change: { ...(typeof change.script === 'string' ? { script: change.script } : {}) }, scripts: scriptsNow() });
    },
    close() {
      closed = true;
      forgetMade();
      clearTimeout(retry);
      clearTimeout(stepTimer);
      clearInterval(stateTimer);
      clearInterval(presenceTimer);
      socket?.close();
    }
  };
}

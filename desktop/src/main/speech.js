/**
 * Offline speech for the engine page: speech/service.js in a utilityProcess,
 * fed by the page's SpeechRecognition stand-in (src/preload/chrome-shim.cjs)
 * one utterance at a time.
 *
 * The page asks `jester:speech-available` before listening, then sends
 * begin / audio / end / abort for a numbered session and hears back
 * speech / partial / final / error for that session.
 *
 * The recognizer holds 0.6–1.9 GB depending on the model, so it is loaded
 * when a command begins and let go after IDLE_MS without one. Loading takes
 * 0.4–1.5 s, about what it takes to say a command; what is said meanwhile
 * waits in the service's queue behind the load and is heard once it's done.
 *
 * The continuous assistant keeps it loaded and listening, fed by a page of its
 * own (src/voice/voice.html). A command spoken with the shortcut, or the mic
 * opened for a yes, comes first: listening picks up again once that's over.
 */

import { app, ipcMain, utilityProcess } from 'electron';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { isInstalled, pickModel, SPEECH_CHOICES } from './speech/models.js';
import { FINISHED } from './turn.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const SERVICE = path.join(here, 'speech/service.js');
/** Only the engine page listens. */
const ENGINE_PAGE = 'jester://ext/src/offscreen/offscreen.html';
/** The always-on mic. */
const VOICE_PAGE = 'jester://app/voice/voice.html';
const IDLE_MS = 10 * 60 * 1000;
const SAMPLE_RATE = 16000;
/** A service that died is started again after this long, if something is listening. */
const REVIVE_MS = 1000;

/** If speech activity stops arriving, don't stay busy forever after a lost mic or service. */
const HEARING_MS = 10_000;
/** Still being said: the service's word that it goes on comes each second while it does. */
const UTTERANCE_MS = 2500;

export function startSpeech({ log = () => undefined } = {}) {
  /** The service, from the moment it's asked to load until it's let go. */
  let service = null;
  let loadedModel = null;
  let model = pickModel(undefined);
  let enabled = false;
  let quitting = false;
  let idleTimer = null;
  /** The utterance being heard: who asked, which of their sessions, and how much audio has come. */
  let current = null;
  /** Called with everything overheard, while the continuous assistant is on. */
  let listener = null;
  /** Where the always-on mic's audio goes instead, while the Mac uses him in the cloud. */
  let diverted = null;
  /** Called when his name starts something still being said. */
  let waker = null;
  /** Told what's been said so far at a pause that may be its end, and when they went on talking after all. */
  let pauser = null;
  /** Speech starts and stays active, including across a long answer. */
  let activity = null;
  /** The user's voice, sent to each service as it starts. */
  let voiceprint = null;
  /** Other ways the user's been heard to sound (voiceprint.js). */
  let learned = [];
  /** What training mode taught of it (voice-training.js), and whether it's on: every utterance's voice comes out then. */
  let trained = null;
  let training = false;
  /** Other apps are making sound (ducker.js): his name heard over it is let through on a lower bar (service.js). */
  let backdrop = false;
  /** Told of an utterance that wasn't the user's, with its voice, while training: the camera may say it was. */
  let stranger = null;
  /** Told when an utterance ends as nobody's: a stranger's voice, or no words at all. */
  let nobody = null;
  /** Told of the always-on mic's audio as it comes (face-witness.js keeps how loud it was). */
  let tap = null;
  /** Whether the always-on mic is really hearing anything (mic-watch.js): told its audio, and what its page says of it. */
  let micWatch = null;
  /** The voice pages it's been told of: one gone is the mic closed on purpose. */
  const watchedPages = new WeakSet();
  /** Where voices he wasn't sure of are kept for tuning, or '' (the user's choice, off until made). */
  let keepDir = '';
  /** Clearer hearing's key and how to ask (speech/cloud-stt.js), or null: everything's heard here. */
  let cloud = null;
  let teaching = false;
  /** Kept across utility-process reloads so interruption checks follow playback. */
  let speaking = false;
  /** Whether what's been said so far sounds finished, asked at each short pause (useTurns), or null. */
  let turns = null;
  /** That, for the utterance being heard: {startedAt, pause, said:Promise, score?, ms?, held}. */
  let sounded = null;

  /** All the audio the service has been given since it started, in samples: as it counts them (`upTo`). */
  let given = 0;
  function giveAudio(samples) {
    if (!service) return;
    given += samples.length;
    service.postMessage({ type: 'audio', samples });
  }

  /**
   * How they sound at a short pause, told: unfinished, it's listened on for from here, before a word of it is read. His
   * server takes 0.9 to 1.9 s to read what was said (its log, 2026-12-25), and by then the turn was over at 0.6 s. What's read
   * then says whether it's to be let go again (atPause).
   */
  async function atSound(child, mine) {
    const said = await mine.said;
    if (!said || sounded !== mine || service !== child) return;
    mine.score = said.score;
    mine.ms = said.ms;
    if (said.score > FINISHED || mine.ordinary === false) return;
    mine.held += 1;
    mine.holding = true;
    child.postMessage({ type: 'hold', pause: mine.pause });
  }

  /**
   * A short pause, read: whether that's the end of it. Finished, and nothing to be done (`ordinary`), it's over now;
   * unfinished, it's listened on for. A command, an answer he's waiting on, or no word in time: as it always was.
   */
  async function atPause(child, message) {
    const mine = sounded;
    if (!mine || mine.pause !== message.pause) return;
    mine.ordinary = !!(await turns?.ordinary(message.text, message));
    if (!mine.ordinary && mine.holding && sounded === mine && service === child) {
      mine.holding = false;
      mine.held -= 1;
      child.postMessage({ type: 'release', pause: message.pause });
    }
    const said = await mine.said;
    if (!said || !mine.ordinary || sounded !== mine || service !== child) return;
    mine.over = said.score > FINISHED;
    if (mine.over) child.postMessage({ type: 'over', pause: message.pause });
  }

  function send(message) {
    if (!current || current.contents.isDestroyed()) return;
    current.contents.send('jester:speech-event', { session: current.session, ...message });
  }

  function unload() {
    clearTimeout(idleTimer);
    const child = service;
    service = null;
    soundAt = 0;
    if (current) send({ type: 'error', detail: 'service-ended' });
    current = null;
    turns?.want(false);
    child?.kill();
  }

  /** Let the recognizer go once nothing has been said for a while. */
  function rest() {
    clearTimeout(idleTimer);
    idleTimer = setTimeout(() => {
      if (current || listener) return rest();
      log(`speech: unloaded after ${IDLE_MS / 60000} idle minutes`);
      unload();
    }, IDLE_MS);
  }

  /** Last speech activity, and which utterance it belongs to; an older decode can't clear a newer voice. */
  let soundAt = 0;
  let soundStartedAt = null;

  function load() {
    if (service || quitting) return service;
    const child = utilityProcess.fork(SERVICE, [], { serviceName: 'Jester speech', stdio: 'pipe' });
    service = child;
    given = 0;
    loadedModel = model;
    child.stderr?.on('data', (chunk) => log('speech:', String(chunk).trim()));
    child.on('message', (message) => {
      if (service !== child) return;
      if (message?.type === 'ready') return log('speech loaded:', message.model, `${message.loadMs} ms`);
      if (message?.type === 'speech' || message?.type === 'activity') {
        soundAt = Date.now();
        soundStartedAt = message.startedAt;
        if (listener && !current) activity?.(message);
      } else if (['heard', 'stranger', 'ended', 'final', 'error'].includes(message?.type) &&
        (message.startedAt === undefined || message.startedAt === soundStartedAt)) soundAt = 0;
      if (message?.type === 'turn') {
        const held = sounded?.startedAt === message.startedAt ? sounded.held : 0;
        sounded = { startedAt: message.startedAt, pause: message.pause, held, said: Promise.resolve(turns?.ask(message.samples, { behind: given - (message.upTo ?? given) })).catch(() => null) };
        return void atSound(child, sounded);
      }
      if (message?.type === 'heard') {
        if (sounded && sounded.startedAt === message.startedAt && Number.isFinite(sounded.score)) message.sounded = { score: sounded.score, ms: sounded.ms, held: sounded.held, ...(sounded.over ? { over: true } : {}) };
        // Every score, for tuning voiceprint.js against a real voice.
        // The voiceprint's own score too, when what was learned from use raised it.
        const raised = typeof message.enrolled === 'number' && message.score - message.enrolled >= 0.005 ? `, ${message.enrolled.toFixed(2)} by the voiceprint alone` : '';
        if (message.score !== null) log(`speech: ${message.unsure ? 'maybe your voice: with his name, or as an answer to him' : 'your voice'} (${message.score.toFixed(2)}${raised}, ${message.seconds.toFixed(1)} s)`);
        return void listener?.(message.text, message);
      }
      if (message?.type === 'wake') return void waker?.(message);
      if (message?.type === 'early') {
        if (turns && message.pause) atPause(child, message).catch((err) => log('speech: couldn’t tell whether that was the end:', err.message));
        return void pauser?.(message.text, message);
      }
      if (message?.type === 'resumed') {
        // `soft`: a word too quiet for the detector came after the pause (speech/room.js): read whole once it's over.
        if (message.soft) log('speech: a soft word after the pause: what was read there is read again whole');
        return void pauser?.(null);
      }
      // Over with nothing in it for him: whoever was listening on for it is told.
      if (message?.type === 'stranger' || message?.type === 'ended') nobody?.({ startedAt: message.startedAt, type: message.type });
      if (message?.type === 'stranger') {
        if (message.voice) stranger?.(message);
        return log(`speech: not your voice (${message.score.toFixed(2)}, ${message.seconds.toFixed(1)} s)`);
      }
      if (message?.type === 'error') log('speech error:', message.detail);
      if (message?.type === 'final' && current) {
        // Audio heard well short of the time taken means some never arrived.
        const heard = current.samples / SAMPLE_RATE;
        // `reused`: nothing was said after the last partial, so its words were the command's, with no second reading.
        const read = message.reused ? `from the last partial, nothing said after it (saved about ${message.savedMs} ms)` : `in ${message.decodeMs} ms`;
        log('speech heard', JSON.stringify(message.text), `${read} · ${heard.toFixed(1)} s of audio over ${((Date.now() - current.started) / 1000).toFixed(1)} s`);
      }
      send(message);
      if (current && (message?.type === 'final' || message?.type === 'error')) {
        current = null;
        rest();
        resume();
      }
    });
    child.on('exit', (code) => {
      // Let go on purpose, or replaced: nothing to tidy.
      if (service !== child) return;
      service = null;
      soundAt = 0;
      if (current) send({ type: 'error', detail: 'service-ended' });
      current = null;
      if (quitting) return;
      log('speech service exited', code);
      if (listener) setTimeout(resume, REVIVE_MS);
    });
    // Messages queue behind this one, so audio sent while it loads waits.
    child.postMessage({ type: 'start', model });
    child.postMessage({ type: 'voiceprint', print: voiceprint, learned, trained });
    child.postMessage({ type: 'keep', dir: keepDir });
    child.postMessage({ type: 'cloud', config: cloud });
    child.postMessage({ type: 'teaching', on: teaching });
    child.postMessage({ type: 'training', on: training });
    child.postMessage({ type: 'backdrop', on: backdrop });
    child.postMessage({ type: 'speaking', on: speaking });
    child.postMessage({ type: 'turns', on: !!turns });
    turns?.want(!!listener);
    return child;
  }

  /** Back to listening, if that's wanted and nobody's holding the mic. */
  function resume() {
    if (listener && !current) load()?.postMessage({ type: 'listen' });
  }

  const fromEngine = (event) => String(event.senderFrame?.url || event.sender.getURL()).startsWith(ENGINE_PAGE);

  // What SpeechRecognition.available() says, in the Web Speech API's words.
  ipcMain.handle('jester:speech-available', (event) => {
    if (!fromEngine(event)) return 'unavailable';
    if (!model) return 'downloadable';
    return enabled ? 'available' : 'unavailable';
  });

  ipcMain.on('jester:speech', (event, op, session, payload) => {
    if (!fromEngine(event)) return;
    if (op === 'begin') {
      // A new choice of model takes over at the next command.
      if (service && loadedModel !== model && !current) unload();
      const child = enabled && model ? load() : null;
      if (!child) {
        event.sender.send('jester:speech-event', { session, type: 'error', detail: 'not-ready' });
        return;
      }
      clearTimeout(idleTimer);
      current = { contents: event.sender, session, started: Date.now(), samples: 0 };
      child.postMessage({ type: 'begin' });
      const mic = payload || {};
      log(`speech: listening (${loadedModel}; mic ${mic.sampleRate || '?'} Hz, echo cancellation ${mic.echoCancellation}, noise suppression ${mic.noiseSuppression}, auto gain ${mic.autoGainControl})`);
      return;
    }
    if (!current || current.session !== session || current.contents !== event.sender) return;
    if (op === 'audio' && payload?.length) {
      current.samples += payload.length;
      giveAudio(payload);
    } else if (op === 'end') service?.postMessage({ type: 'end' });
    else if (op === 'abort') {
      current = null;
      service?.postMessage({ type: 'abort' });
      rest();
      resume();
    }
  });

  // The always-on mic, unless a command has it. Only ever the voice page's.
  ipcMain.on('jester:listen-audio', (event, samples) => {
    if (!String(event.senderFrame?.url || event.sender.getURL()).startsWith(VOICE_PAGE)) return;
    if (samples?.length) {
      tap?.(samples);
      micWatch?.frame(samples);
    }
    // Using him in the cloud: the server's recognizer hears it (cloud-link.js), not this one.
    if (diverted) return void (samples?.length && diverted(samples));
    if (listener && !current && samples?.length) giveAudio(samples);
  });

  // What the voice page says of its mic (voice.js status `mic`): its input's name, or why it wouldn't open.
  ipcMain.on('jester:voice-status', (event, report) => {
    if (!micWatch || typeof report?.mic !== 'string' || !String(event.senderFrame?.url || event.sender.getURL()).startsWith(VOICE_PAGE)) return;
    micWatch.device(report.mic);
    const page = event.sender;
    if (watchedPages.has(page)) return;
    watchedPages.add(page);
    page.once('destroyed', () => micWatch?.closed());
  });

  app.on('will-quit', () => {
    quitting = true;
    unload();
  });

  return {
    /** The always-on mic's audio goes to `to` (a function) instead of this recognizer, or back to it (null). */
    divert(to) {
      diverted = typeof to === 'function' ? to : null;
    },
    /**
     * The always-on mic's audio, from somewhere other than the voice page: a browser whose page is his window (the
     * web gateway), or the Mac using him in the cloud. 16 kHz mono, as the voice page sends it.
     */
    feed(samples) {
      if (listener && !current && samples?.length) giveAudio(samples);
    },
    /** 'ready' | 'off' (voice commands switched off) | 'missing' (no model downloaded) */
    get state() {
      if (!model) return 'missing';
      return enabled ? 'ready' : 'off';
    },
    /** The model in use, and the choices with whether each is downloaded, for Settings. */
    get model() {
      return model;
    },
    get choices() {
      return SPEECH_CHOICES.map((choice) => ({ ...choice, installed: isInstalled(choice.id) }));
    },
    /** Voice off lets the recognizer go at once. */
    setEnabled(on) {
      enabled = !!on;
      if (!enabled && service) {
        log('speech: unloaded (voice commands off)');
        unload();
      }
    },
    /** The setting's choice, or the best downloaded model without one. */
    setModel(wanted) {
      model = pickModel(wanted);
      if (listener && service && loadedModel !== model && !current) {
        unload();
        resume();
      }
    },
    /**
     * Every utterance from now on goes to `onHeard`, until stopListening; `onWake` hears his name as it's said.
     * `startedAt` on wake, pause, activity and heard identifies the same utterance, from when speech began.
     * `onPause(text, {unsure, startedAt})`: what's been said so far, at a pause that may be its end (it's `onHeard`'s, marked
     * `early`, if it was); `onPause(null)` when they went on talking instead.
     * `onActivity({startedAt})`: the utterance has begun or is still being spoken.
     * With `interrupt:true`, it is a verified user's voice, or partial `text`
     * without a voiceprint that the conversation must screen for playback echo.
     * `onNobody({startedAt})`: the utterance ended as a voice that isn't the user's, or with no words in it.
     */
    listen(onHeard, onWake = () => undefined, onPause = () => undefined, onActivity = () => undefined, onNobody = () => undefined) {
      listener = onHeard;
      waker = onWake;
      pauser = onPause;
      activity = onActivity;
      nobody = onNobody;
      clearTimeout(idleTimer);
      turns?.want(true);
      resume();
    },
    /**
     * `sense`: whether what's been said sounds finished (turn.js), asked at each short pause; `ordinary(text, early)`:
     * whether that would be talk, which may end sooner or be waited on longer for it, rather than a command or an
     * answer, which end as they always did.
     */
    useTurns(sense, ordinary) {
      turns = sense ? { want: (on) => sense.want(on), ask: (samples, where) => sense.ask(samples, where), ordinary } : null;
      service?.postMessage({ type: 'turns', on: !!turns });
      turns?.want(!!listener);
    },
    /** Whatever's being heard right now doesn't count: he's just stopped talking, and it's him. */
    listenAfresh: () => resume(),
    /**
     * What's being said to the always-on mic ends here and is heard, as if they'd paused (the orb tapped while he
     * listened, 2026-12-08). Nothing being said, nothing happens.
     */
    cut() {
      if (listener && !current) service?.postMessage({ type: 'cut' });
    },
    /**
     * He's waiting on an answer to something he asked, for this long (0: no longer): a word or two said then is read
     * though it's too short to tell whose voice it is (service.js ANSWER_FLOOR).
     */
    expect(ms) {
      service?.postMessage({ type: 'awaiting', ms: Number(ms) > 0 ? Number(ms) : 0 });
    },
    /** Playback, for low-latency interruption checks. Never resets the mic. */
    setSpeaking(on) {
      const next = on === true;
      if (next === speaking) return;
      speaking = next;
      service?.postMessage({ type: 'speaking', on: speaking });
    },
    /**
     * `known`: other ways the user's been heard to sound, learned from use; `taught`: what training mode taught
     * (voice-training.js buildImpression), or left out to keep what it last taught. Both count only with a voiceprint.
     * @param {number[]|null} print
     */
    setVoiceprint(print, known = [], taught = undefined) {
      voiceprint = print;
      learned = print ? known : [];
      if (!print) trained = null;
      else if (taught !== undefined) trained = taught?.centroid ? { centroid: Array.from(taught.centroid), exemplars: (taught.exemplars || []).map((voice) => Array.from(voice)) } : null;
      service?.postMessage({ type: 'voiceprint', print, learned, trained });
    },
    /** Other apps are playing sound, or have stopped: what's heard with his name is judged knowing the music's there. */
    setBackdrop(on) {
      const next = on === true;
      if (next === backdrop) return;
      backdrop = next;
      service?.postMessage({ type: 'backdrop', on: backdrop });
    },
    /** Training mode: while on, every utterance comes out with its voice, a stranger's (undecoded) too. */
    setTraining(on) {
      const next = on === true;
      if (next === training) return;
      training = next;
      service?.postMessage({ type: 'training', on: training });
    },
    /** `onStranger(message)`: an utterance that wasn't the user's, with its voice, while training. */
    onStranger(fn) {
      stranger = typeof fn === 'function' ? fn : null;
    },
    /** `watch` (mic-watch.js): told the always-on mic's audio and its page's reports, to say when the mic is dead. */
    watchMic(watch) {
      micWatch = watch && typeof watch.frame === 'function' ? watch : null;
    },
    /** `fn(samples)`: the always-on mic's audio, as it arrives, wherever it then goes. */
    tapAudio(fn) {
      tap = typeof fn === 'function' ? fn : null;
    },
    /** Clearer hearing (speech/cloud-stt.js cloudHearingConfig): the user's own voice written down by Groq; null stops. */
    setCloudHearing(config) {
      cloud = config?.key ? config : null;
      service?.postMessage({ type: 'cloud', config: cloud });
    },
    /** Keeps voices he wasn't sure of in `dir`, for tuning; '' stops. */
    setKeeping(dir) {
      keepDir = dir || '';
      service?.postMessage({ type: 'keep', dir: keepDir });
    },
    /** While on, what's heard comes with its voice, and nobody's turned away. */
    setTeaching(on) {
      teaching = on;
      service?.postMessage({ type: 'teaching', on });
    },
    /** A voice is being heard right now, the always-on mic's: not the moment to start talking. */
    get hearing() {
      return !!listener && soundAt > 0 && Date.now() - soundAt < HEARING_MS;
    },
    /**
     * What's being said to the always-on mic right now, by when it began (its startedAt); null when nothing is. The
     * service says each second that speech goes on (service.js ACTIVITY_S): a word of it in the last UTTERANCE_MS.
     */
    get utterance() {
      return listener && soundAt > 0 && Date.now() - soundAt < UTTERANCE_MS && Number.isFinite(soundStartedAt) ? soundStartedAt : null;
    },
    stopListening() {
      soundAt = 0;
      if (!listener) return;
      listener = null;
      waker = null;
      pauser = null;
      activity = null;
      nobody = null;
      turns?.want(false);
      if (!current) service?.postMessage({ type: 'abort' });
      rest();
    }
  };
}

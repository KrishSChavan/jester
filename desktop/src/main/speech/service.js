/**
 * Speech recognition, in a process of its own.
 *
 * Runs as an Electron utilityProcess so a decode never stalls the main process,
 * which moves the cursor and draws the overlay. Audio arrives as 16 kHz mono
 * Float32 chunks; a voice-activity detector decides where the utterance ends,
 * and the recognizer turns it into text. Nothing leaves the machine, unless the
 * user has a Groq key and clearer hearing on: then a voice the voiceprint says
 * is theirs is written down by Groq (cloud-stt.js), and nobody else's ever is.
 *
 * Messages in:  start {model} · begin · listen · speaking {on} · awaiting {ms} · voiceprint {print, learned?, trained?} · teaching {on} · training {on} · keep {dir} · cloud {config} · audio {samples} · turns {on} · over {pause} · hold {pause} · release {pause} · end · abort · transcribe {samples}
 * Messages out: ready {model, loadMs} · speech/activity {startedAt, interrupt?, verified?, text?} · partial {text} · final {text, decodeMs, reused?, savedMs?} · wake · early {text, startedAt, afterMs, unsure?, pause?} · turn {pause, startedAt, samples, upTo} · resumed {soft?} · heard {text, startedAt, endedAt, decodeMs, afterMs, early?, score, enrolled, seconds, unsure?, voice?, learn?} · stranger {startedAt, endedAt, score, enrolled, seconds, voice?} · ended {startedAt} · error {detail}
 *
 * `begin` hears one command. `listen` never stops: every utterance comes out as
 * `heard`, for the continuous assistant, and only a second or so is kept in
 * between. While someone's still talking, the last couple of seconds of it
 * are read a few times a second for his name, wherever in a sentence it
 * comes, and `wake` says it's there: only that, never the words.
 * Nothing heard this way is saved, whatever JESTER_SAVE_SPEECH says, unless the
 * user has turned on keeping what he wasn't sure of (`keep {dir}`, Settings ›
 * Assistant and voice): then a voice that scored near theirs without being
 * taken as theirs is kept as a WAV with its score, the newest KEEP_MOST of
 * them, on this computer only, for tuning voiceprint.js against the real voice
 * (scripts/hear-check.mjs reads them).
 * With a voiceprint set, a voice that isn't the user's is never even decoded:
 * no text of what anyone else says exists, here or anywhere. One that's only
 * maybe theirs (voiceprint.js MAYBE) is, marked `unsure`: it needs his name.
 * While training mode is on (`training`), every utterance comes out with its
 * voice, a stranger's too, still undecoded: whether it's kept is the camera's
 * to say (voice-training.js), and the rest is let go there and then.
 *
 * JESTER_SAVE_SPEECH=folder keeps each utterance as a WAV with what was
 * heard beside it, for comparing models on a real voice. Off unless set.
 */

import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { judged, scored, worthLearning } from '../voiceprint.js';
import { named, wakesEarly } from '../wake.js';
import { modelDir, SPEECH_MODELS, VAD_MODEL, VOICE_MODEL } from './models.js';
import { createRoom } from './room.js';
import { createCloudHearing } from './cloud-stt.js';

const require = createRequire(import.meta.url);
const sherpa = require('sherpa-onnx-node');

const SAMPLE_RATE = 16000;
/** Silero reads 512-sample windows. */
const WINDOW = 512;
const MIN_SPEECH_S = 0.2;
/** How long the speaker must be quiet before the utterance counts as over. */
const END_SILENCE_S = 0.6;
/**
 * A pause this long, while listening, may be the end: who's talking and what they've said is read then (`early`), so
 * whoever's listening can start thinking, and the utterance is still only over at END_SILENCE_S. Shorter than that
 * it can't simply be: of 91 real utterances kept (2026-11-15), a 0.45 s pause came mid-sentence in a fifth to a third.
 */
const EARLY_SILENCE_S = 0.3;
/**
 * The longest anyone's waited for, once they've stopped somewhere that doesn't sound finished (`turns`: at each short
 * pause what's been said so far goes to main as `turn`, which asks turn/service.js; `over` then ends it there, `hold`
 * goes on listening). Longer than a breath or a word being looked for, and short enough to be answered all the same
 * when it was finished and only sounded as if it weren't.
 */
const MAX_PAUSE_S = 1.5;
/** And a sound begun as that runs out is given this long to be a word. */
const BEGUN_S = 0.4;
/** How much of a turn is listened to for that: Smart Turn reads its last eight seconds. */
const TURN_S = 8;
/** Partial text is re-decoded from the audio so far this often while someone talks. */
const PARTIAL_EVERY_MS = 500;
/**
 * Decoding starts this long before the detector fired. It fires a syllable or
 * two into the first word, so its own segment loses "lock" in "lock the screen".
 */
const PREROLL_S = 1;
/** voice.js gives up on a capture after 30 s; so does this. */
const MAX_CAPTURE_S = 30;
/**
 * Listening, an utterance ends on a pause, or at this length: a television or music the detector takes for a voice
 * would otherwise make one utterance that never ends, held in memory and decoded whole, with someone "talking" all
 * the while. The detectors are refreshed every VAD_REFRESH_S below it, so the pause they allow stays the same.
 */
const MAX_HEARD_S = 60;
/** Keep the native detectors below their 20 s limit, which otherwise shortens pauses and raises the threshold. */
const VAD_REFRESH_S = 10;
/** How often to tell the main process that the same utterance is still being spoken. */
const ACTIVITY_S = 1;
/** While Jester speaks, check for the user's interruption before the endpoint.
 * The detector has already heard MIN_SPEECH_S before these samples begin. */
const INTERRUPT_CHECK_S = 0.45;
/** A recent slice can detect the user joining an already-active speaker echo. */
const INTERRUPT_WINDOW_S = 1.2;
/**
 * While someone's talking, the last LOOK_S of it is read for his name every LOOK_EVERY_S, from LOOK_FIRST_S in: so
 * that he shows he's listening the moment he's named, wherever in a sentence that is (the user, 2026-11-21: "the
 * listening animation is only shown after my whole sentence is complete… show that he is listening the second his
 * name is heard"). Before, the start of an utterance was read twice, a second and two seconds in, and only a name
 * that came first counted: named a moment in, or last, he showed nothing until it was all said.
 *
 * Measured that day on this Mac (M4 Pro, two threads), over six synthetic voices saying his name first, in the
 * middle and last: heard in 36 of 36 within a quarter second of the name ending, and in none of 24 sentences
 * without it ("the gesture he made at Chester"); a look takes 22 ms with the Light model and 71 ms with Accurate.
 * A slower computer looks less often: never again sooner than LOOK_BUSY times as long as the last look took.
 * Past LOOK_FAST_S of one utterance (a television, a long story) it's once a second.
 */
const LOOK_S = 2;
const LOOK_EVERY_S = 0.25;
const LOOK_FIRST_S = 0.4;
const LOOK_BUSY = 2;
const LOOK_FAST_S = 15;
/** All that's kept before speech while listening: the preroll, and a little. */
const KEPT_WINDOWS = Math.ceil((PREROLL_S * SAMPLE_RATE) / WINDOW) + 2;
/** The detector counts samples in 32 bits and finds nothing past 37 hours of them (measured), so it starts over. */
const VAD_RESTART_S = 6 * 60 * 60;
/**
 * A word or two said in answer to a question of his ("yes", "Krish") is too short to tell whose voice it is. On
 * 2026-11-21 the bare yes-and-no clips kept on the user's server, six of them, scored 0.26 to 0.44 against their
 * voiceprint: three "maybe", three "not theirs" and so never read, and none "theirs", which is what leave to do
 * something asked for. So a spoken yes could not work ("he is unable to register my simple yes"). While he's
 * waiting on an answer (`awaiting`), a short utterance that ends once he's stopped speaking is read from
 * ANSWER_FLOOR up and passed as maybe theirs: whoever asked decides what a yes, a no or a name is worth, and screens
 * it against his own words. It may begin on his last word (ANSWER_EARLY_MS), as answers do, and no sooner: nothing
 * said while he's still speaking, or under most of a sentence of his, is given that room.
 */
const ANSWER_FLOOR = 0.2;
/** With the second kept before speech: about a second and a half of talking. */
const ANSWER_SECONDS = 2.6;
const ANSWER_EARLY_MS = 600;
const AWAIT_MOST_MS = 2 * 60 * 1000;
const SAVE_DIR = process.env.JESTER_SAVE_SPEECH || '';
/** Kept for tuning, when the user's said to: voices that scored at least this, and weren't plainly theirs. */
const KEEP_FLOOR = 0.2;
const KEEP_MOST = 200;

const port = process.parentPort;
const send = (message) => port.postMessage(message);

let recognizer = null;
let vad = null;
/** A second detector, quicker to call a pause: see EARLY_SILENCE_S. */
let soon = null;
let state = null;
/** Windows since the detector last started over. */
let sinceRestart = 0;
let decoding = false;
/** The newest utterance overheard while another was decoding. */
let waiting = null;
/** Each `listen` starts one: what was said before it doesn't count, however late its decode ends. */
let listens = 0;
let voices = null;
/** The user's voice, once known. */
let voiceprint = null;
/** Where what he wasn't sure of is kept for tuning, or '' when the user hasn't said to. */
let keepDir = '';
/** Clearer hearing (cloud-stt.js), once told the user's Groq key (`cloud {config}`); null hears everything here. */
let clearer = null;
/** Other ways the user's been heard to sound, learned from use (voiceprint.js). */
let learned = [];
/** What training mode taught of the user's voice (voice-training.js): {centroid, exemplars}, or null. */
let trained = null;
/** Training mode: every utterance's voice goes out with it. */
let training = false;
/** Reading the lines that make a voiceprint: each utterance comes with its voice. */
let teaching = false;
/** Playback is active: only then do the extra low-latency speaker/text checks. */
let speaking = false;
/**
 * Other apps are making sound (main.js, from ducker.js): music or a film under the user's voice. Measured 2026-12-16
 * with made-up mixes: a sentence that scores 0.88 alone scores about 0.54 with music 5 dB under it, and a "yes, go
 * ahead" falls to a stranger's 0.31. So with his name heard over it, a voice down to BACKDROP_FLOOR is taken as maybe
 * the user's (which needs his name, and it has it). Not lower: someone else saying "Jester" over a video scored 0.24.
 */
let backdrop = false;
/** Whether it's asked at each short pause if they sound finished (MAX_PAUSE_S), and which pause this is. */
let turns = false;
let pauses = 0;
const BACKDROP_FLOOR = 0.3;
/**
 * His name heard part-way into a long sound while other apps play (a film's dialogue held the detector open a minute,
 * 2026-12-16): what's kept of it is from this long before the stretch his name was heard in, so "play the next one,
 * Jester" keeps its start and the minute before it isn't read. Only when it had gone on longer than ANCHOR_PAST_S
 * before that stretch: a long request said in a quiet room is never cut.
 */
const ANCHOR_BEFORE_S = 2;
const ANCHOR_PAST_S = 6;
/** When his playback last ended, and until when an answer to a question of his is awaited (ANSWER_FLOOR). */
let quietSince = 0;
let awaitUntil = 0;
/**
 * The room's level (room.js), across utterances while listening, from the start of each `begin`: what's read at a
 * pause, or a push-to-talk's last partial, is what was said only if nothing louder than the room came after it.
 */
let room = createRoom();
/**
 * Windows in a row louder than the room that make more said, after a pause (64 ms): a soft "please" lasts a few
 * hundred, and one loud moment of music or the TV is no word.
 */
const SOFT_RUN = 2;

function freshState(listening = false) {
  // `unread`: at a short pause that hasn't been read yet, the window it was found at;
  // `pause`: the short pause it's at, as `turn` numbered it, till they go on; `held`: they didn't sound finished at it;
  // `waiting`: and it would have been over by now if they had.
  // `windows` is everything since `begin`; `speechAt` the window where speech was first detected.
  // `ahead`: what was read at a pause that may be the end (readAhead), until they go on talking.
  // `lookAt`: how much must have been said before the next look for his name; `woke`: it's been heard in this one.
  // `soundAt`: the last window louder than the room (room.js), and `softRun` how many in a row up to now; `voicedAt`:
  // the last window the quick detector still held speech in (it holds on EARLY_SILENCE_S past the last word);
  // `lastRead`: a push-to-talk's last partial, {text, upto, decodeMs}, read from the first `upto` windows.
  return { carry: new Float32Array(0), windows: [], speechAt: -1, startedAt: null, activityAt: 0, interruptAt: 0, interrupting: false, interruptVerified: false, vadWindows: 0, lastPartialAt: 0, partialBusy: false, done: false, listening, lookAt: LOOK_FIRST_S * SAMPLE_RATE, lookMs: 0, woke: false, peeking: false, ahead: null, anchorMs: 0, wakeScore: null, soundAt: -1, softRun: 0, voicedAt: -1, lastRead: null, unread: 0, pause: 0, held: false, waiting: false };
}

/** The utterance: from just before speech was detected to now. */
function utterance() {
  if (state.speechAt < 0) return new Float32Array(0);
  const from = Math.max(0, state.speechAt - Math.round((PREROLL_S * SAMPLE_RATE) / WINDOW));
  return concat(state.windows.slice(from));
}

/**
 * All the audio given since it started, in samples, and how much of the last lot is still to be gone through: where in
 * it a pause was, for a Mac that's sending it to find in what it sent (cloud-link.js), and nothing to be sent back.
 */
let given = 0;
let toCome = 0;

/** How long they've been quiet, in seconds: the quick detector holds on EARLY_SILENCE_S past the last word. */
const quietFor = () => ((state.windows.length - 1 - state.voicedAt) * WINDOW) / SAMPLE_RATE + EARLY_SILENCE_S;

/** How an utterance's voice is judged (judge): with his name heard in it, by how the stretch with his name scored too. */
function judgingOf(during) {
  return { named: during.woke, wakeScore: during.wakeScore };
}

function concat(chunks) {
  const out = new Float32Array(chunks.reduce((sum, chunk) => sum + chunk.length, 0));
  let at = 0;
  for (const chunk of chunks) {
    out.set(chunk, at);
    at += chunk.length;
  }
  return out;
}

async function decode(samples) {
  const stream = recognizer.createStream();
  // A quarter second of silence either side helps short words like "mute".
  const pad = new Float32Array(SAMPLE_RATE / 4);
  stream.acceptWaveform({ sampleRate: SAMPLE_RATE, samples: concat([pad, samples, pad]) });
  const started = performance.now();
  const result = await recognizer.decodeAsync(stream);
  return { text: String(result?.text || '').trim(), decodeMs: Math.round(performance.now() - started) };
}

/** A speaker's voice as numbers, or null with no model or too little to go on. */
function voiceOf(samples) {
  if (!voices) return null;
  const stream = voices.createStream();
  stream.acceptWaveform({ sampleRate: SAMPLE_RATE, samples });
  stream.inputFinished();
  // Not an external buffer: Electron has none (see README, sherpa-onnx).
  return voices.isReady(stream) ? voices.compute(stream, false) : null;
}

function start(modelName) {
  const model = SPEECH_MODELS[modelName];
  if (!model || model.kind !== 'offline') throw new Error(`"${modelName}" is not an offline speech model`);
  const started = performance.now();
  recognizer = new sherpa.OfflineRecognizer(model.config(modelDir(modelName)));
  soon = new sherpa.Vad({ sileroVad: { model: VAD_MODEL, threshold: 0.5, minSilenceDuration: EARLY_SILENCE_S, minSpeechDuration: MIN_SPEECH_S, windowSize: WINDOW, maxSpeechDuration: 20 }, sampleRate: SAMPLE_RATE, numThreads: 1, provider: 'cpu', debug: 0 }, 30);
  vad = new sherpa.Vad({
    sileroVad: { model: VAD_MODEL, threshold: 0.5, minSilenceDuration: END_SILENCE_S, minSpeechDuration: MIN_SPEECH_S, windowSize: WINDOW, maxSpeechDuration: 20 },
    sampleRate: SAMPLE_RATE,
    numThreads: 1,
    provider: 'cpu',
    debug: 0
  }, 30);
  // Without its model, everyone's heard, as before it existed.
  if (fs.existsSync(VOICE_MODEL)) voices = new sherpa.SpeakerEmbeddingExtractor({ model: VOICE_MODEL, numThreads: 1, debug: 0, provider: 'cpu' });
  state = freshState();
  send({ type: 'ready', model: modelName, loadMs: Math.round(performance.now() - started) });
}

/**
 * A push-to-talk's last partial, when it's all that was said: read from audio that's still the whole of it but for
 * quiet (nothing louder than the room since, room.js). The gesture let go or the watch tapped then costs no second
 * reading of the same words (Freefall's push-to-talk, server/session.py). null: read it all again.
 */
function lastReadStands() {
  const read = state.lastRead;
  // And the detector had heard them stop before it was read: a word said far off is under the room's measure
  // (AFTER_MIN_DB) but not under the detector's (2026-12-17 review: "…on Hulu" let go right after, from across the room).
  return read?.text && state.soundAt < read.upto && state.voicedAt < read.upto ? read : null;
}

async function finish(samples) {
  if (state.done) return;
  state.done = true;
  const kept = lastReadStands();
  const { text, decodeMs } = kept ? { text: kept.text, decodeMs: 0 } : samples.length ? await decode(samples) : { text: '', decodeMs: 0 };
  if (SAVE_DIR && samples.length) save(samples, text);
  // `reused`: the last partial's words, and `savedMs` how long reading them again would have taken, about.
  send({ type: 'final', text, decodeMs, ...(kept ? { reused: true, savedMs: kept.decodeMs } : {}) });
}

function save(samples, text) {
  try {
    const name = path.join(SAVE_DIR, new Date().toISOString().replace(/[:.]/g, '-'));
    fs.mkdirSync(SAVE_DIR, { recursive: true });
    sherpa.writeWave(`${name}.wav`, { samples, sampleRate: SAMPLE_RATE });
    fs.writeFileSync(`${name}.txt`, `${text}\n`);
  } catch (err) {
    console.error('could not save the utterance:', err.message);
  }
}

/**
 * Keeps a voice he wasn't sure of, for tuning: its sound, and beside it what it scored and how it was judged. What
 * was said is there only for a voice that was decoded anyway (maybe the user's). The oldest go past KEEP_MOST.
 */
function keepUnsure(samples, facts) {
  try {
    fs.mkdirSync(keepDir, { recursive: true });
    const name = path.join(keepDir, new Date().toISOString().replace(/[:.]/g, '-'));
    sherpa.writeWave(`${name}.wav`, { samples, sampleRate: SAMPLE_RATE });
    fs.writeFileSync(`${name}.json`, `${JSON.stringify(facts)}\n`);
    const kept = fs.readdirSync(keepDir).filter((file) => file.endsWith('.wav')).sort();
    for (const old of kept.slice(0, Math.max(0, kept.length - KEEP_MOST))) {
      fs.rmSync(path.join(keepDir, old), { force: true });
      fs.rmSync(path.join(keepDir, old.replace(/\.wav$/, '.json')), { force: true });
    }
  } catch (err) {
    console.error('could not keep the utterance:', err.message);
  }
}

/** Utterances are told in the order they were said, though Groq may take longer over one than the recognizer here does over the next. */
let told = Promise.resolve();

/** Decodes off the audio's path, so nothing said meanwhile is lost. Falling behind keeps only the newest. */
async function overheard(samples, ahead = null, startedAt = null, endedAt = null, judging = {}) {
  const during = listens;
  if (decoding) {
    waiting = { samples, ahead, startedAt, endedAt, during, judging };
    return;
  }
  decoding = true;
  try {
    for (let next = { samples, ahead, startedAt, endedAt, during, judging }; next; ) {
      const at = next.startedAt;
      // The recognizer's part holds it; Groq's, when it's asked (cloud-stt.js), is waited on without, so what's said
      // meanwhile is still looked at for his name, read at its pauses, heard over him and decoded, as ever.
      const tell = await hear(next.samples, next.ahead, next.startedAt, next.during, next.endedAt, next.judging);
      told = told.then(tell).catch((err) => send({ type: 'error', startedAt: at, detail: String(err?.message || err) }));
      next = waiting;
      waiting = null;
    }
  } finally {
    decoding = false;
  }
}

/** Who it was, then, if that's someone to listen to, what they said: a stranger's words aren't read. */
async function judge(samples, startedAt = null, talked = null, { named = false, wakeScore = null } = {}, { cloud = true, signal = null, onAsk = null, onTheirs = null } = {}) {
  const seconds = samples.length / SAMPLE_RATE;
  const voice = voiceprint || teaching || training ? voiceOf(samples) : null;
  const { score, enrolled } = voiceprint ? (voice ? scored(voice, voiceprint, learned, trained) : { score: 0, enrolled: 0 }) : { score: null, enrolled: null };
  // Whose voice, by how long they talked: a word or two is given a lower bar (voiceprint.js sounds). Not by the
  // clip's length, which has the second kept before speech and the pause that ended it in it: until 2026-12-10 that
  // was what was gone by, no clip was ever under 0.9 s, and the lower bar never applied to anything.
  const spoke = Number.isFinite(talked) ? talked : Math.max(0, seconds - PREROLL_S);
  let who = voiceprint && !teaching ? judged(score, spoke) : 'you';
  // His name heard in it over other sound: judged by the stretch his name was in (look), which is the user's own
  // voice, rather than by the whole of it, which a film's talking before it drags down (0.12-0.28 for the user, measured
  // 2026-12-16). Maybe theirs, then, which needs his name, and it has it.
  if (who === 'stranger' && named && backdrop && Number.isFinite(wakeScore) && (wakeScore >= BACKDROP_FLOOR || judged(wakeScore, LOOK_S) !== 'stranger')) who = 'maybe';
  else if (who === 'stranger' && named && backdrop && score >= BACKDROP_FLOOR) who = 'maybe';
  // A short answer to what he's just asked, ended once he'd stopped: read, and whoever asked says what it's worth.
  const answer = who === 'stranger' && !speaking && seconds <= ANSWER_SECONDS && score >= ANSWER_FLOOR && Number.isFinite(startedAt) && startedAt <= awaitUntil && startedAt >= quietSince - ANSWER_EARLY_MS;
  if (answer) who = 'maybe';
  if (who === 'stranger') return { seconds, spoke, voice, score, enrolled, who };
  onTheirs?.();
  const local = await decode(samples);
  const got = { seconds, spoke, voice, score, enrolled, who, text: local.text, decodeMs: local.decodeMs };
  // Clearer hearing: only a voice the voiceprint says is the user's is ever sent, never a maybe or a stranger's.
  // And only what's said to him: his name in it, or a follow-up soon after he spoke (cloud-stt.js FOLLOW_MS).
  if (!clearer?.on || !voiceprint || who !== 'you' || teaching || training) return got;
  // Not at this pause (readAhead): asked once it's over instead (hear).
  if (!cloud) return { ...got, heldBack: true };
  // `clearer`: Groq's words to come, waited on by whoever tells them (settled), not here.
  return { ...got, clearer: clearerWords(samples, got, named, { signal, onAsk }) };
}

/** Groq's words for a reading of the user's voice (cloud-stt.js), as the reading they'd replace: the same, else. */
function clearerWords(samples, got, named, { signal = null, onAsk = null } = {}) {
  return clearer
    .words(samples, { text: got.text, decodeMs: got.decodeMs }, { named, quietMs: speaking ? 0 : Date.now() - quietSince, signal, onAsk })
    .then((words) => ({ ...got, text: words.text, decodeMs: words.decodeMs }), () => got);
}

/** A reading's last words: Groq's, once they're back, when it was asked. */
const settled = (got) => (got?.clearer ? got.clearer : got);

/**
 * What was read at a pause wasn't all of it (they went on, or his name came after it): let go, and the request to
 * Groq for it with it, stopped and not counted. Once one's been let go, this utterance's later pauses are read here
 * only, and Groq's asked once it's over (hear): a request said with pauses in it costs two requests at most, not one
 * a pause.
 */
function letAheadGo(during) {
  during.ahead = null;
  during.aheadStop?.abort();
  during.aheadStop = null;
  if (during.aheadAsked) during.cloudLater = true;
}

/**
 * An utterance that's over: whose voice and what it said, read with the recognizer here. `ahead`: it was read at its
 * last pause (readAhead), and nothing was said after. `endedAt`: when its last word did, about (the pause that ended
 * it taken off). Returns what tells it, once Groq's words are back when it was asked (tell).
 */
async function hear(samples, ahead, startedAt, during, endedAt = null, judging = {}) {
  const began = performance.now();
  const early = ahead ? await ahead.catch(() => null) : null;
  let got = early || (await judge(samples, startedAt, Number.isFinite(startedAt) && Number.isFinite(endedAt) ? (endedAt - startedAt) / 1000 : null, judging));
  // Read at its pause here only (letAheadGo): Groq's asked now it's over, once.
  if (got.heldBack && clearer?.on) got = { ...got, heldBack: false, clearer: clearerWords(samples, got, !!judging.named) };
  return () => tell(samples, settled(got), { startedAt, during, endedAt, began, early: !!early, quiet: judging.quiet ?? END_SILENCE_S });
}

/** An utterance that's over, told. */
async function tell(samples, reading, { startedAt, during, endedAt, began, early, quiet }) {
  const { seconds, spoke, voice, score, enrolled, who, text, decodeMs } = await reading;
  if (during !== listens) return;
  const round = (value) => Math.round(value * 1000) / 1000;
  if (who === 'stranger') {
    if (keepDir && score >= KEEP_FLOOR) keepUnsure(samples, { who, score: round(score), enrolled: round(enrolled), seconds: round(seconds) });
    // Training: its voice, for the camera to say whose it was. Its words are never read.
    return send({ type: 'stranger', startedAt, endedAt, score, enrolled, seconds, ...(training && voice ? { voice: Array.from(voice) } : {}) });
  }
  if (keepDir && who === 'maybe') keepUnsure(samples, { who, score: round(score), enrolled: round(enrolled), seconds: round(seconds), text });
  if (!text) return send({ type: 'ended', startedAt });
  // The voice goes along while teaching and training, and when it's one more way the user sounds: kept only if this
  // was for him.
  // Long enough to learn from, by how long they talked (as above): a second and a half of speech, not of clip.
  const learns = !!voice && !teaching && who === 'you' && !!voiceprint && worthLearning(voice, { score, enrolled, seconds: spoke ?? seconds }, learned);
  const keep = !!voice && (teaching || training || learns);
  // afterMs: how long after the last word this is: the pause that ended it, then telling whose voice and what it said.
  // early: these are the words told at the pause, so what was begun on them then is this utterance's.
  return send({ type: 'heard', text, startedAt, endedAt, decodeMs, afterMs: Math.round(quiet * 1000 + performance.now() - began), ...(early ? { early: true } : {}), score, enrolled, seconds, ...(who === 'maybe' ? { unsure: true } : {}), ...(keep ? { voice: Array.from(voice), ...(learns ? { learn: true } : {}) } : {}) });
}

/** One utterance over, and straight on to the next. `quiet`: how long they'd been quiet, when it wasn't END_SILENCE_S. */
function endOverheard({ cut = false, quiet = END_SILENCE_S } = {}) {
  const samples = utterance();
  // What was read at the pause is what was said, when nothing was said after it.
  const ahead = state.ahead;
  const startedAt = state.startedAt;
  // When the last word was, by the audio itself rather than the clock (a decode can hold up what comes after it):
  // from when speech began, what's been heard since, less the pause that ended it, unless it was cut off at its length.
  const heardSince = (state.windows.length - Math.max(0, state.speechAt)) * WINDOW;
  const cutOff = heardSince + (state.anchorMs * SAMPLE_RATE) / 1000 >= MAX_HEARD_S * SAMPLE_RATE;
  // Ended by a tap (`cut`), it ended on its last word, with no pause after it.
  const spoken = Math.max(MIN_SPEECH_S * SAMPLE_RATE, heardSince + MIN_SPEECH_S * SAMPLE_RATE - (cutOff || cut ? 0 : quiet * SAMPLE_RATE));
  // Kept from where his name was heard (anchor): the part let go was said before what's measured here.
  const endedAt = Number.isFinite(startedAt) ? Math.round(startedAt + state.anchorMs + (spoken / SAMPLE_RATE) * 1000) : null;
  const judging = { ...judgingOf(state), quiet };
  state = freshState(true);
  if (samples.length) overheard(samples, ahead, startedAt, endedAt, judging).catch((err) => send({ type: 'error', startedAt, detail: String(err?.message || err) }));
}

/**
 * A pause that may be the end of what's being said: whose voice it is and what it said are read now, and told as
 * `early` when it's someone to listen to. If nothing more is said, that reading is the utterance's own (hear), so
 * it's `heard` the moment the pause has lasted END_SILENCE_S, with nothing left to read.
 */
function readAhead(quiet = EARLY_SILENCE_S) {
  const during = state;
  const samples = utterance();
  if (!samples.length) return;
  // So far: from when speech began, less the pause it's being read at.
  const talked = Math.max(MIN_SPEECH_S, ((during.windows.length - Math.max(0, during.speechAt)) * WINDOW) / SAMPLE_RATE + MIN_SPEECH_S - quiet);
  const began = performance.now();
  // What stops its request to Groq, if it's let go of (letAheadGo).
  const stop = clearer?.on ? new AbortController() : null;
  during.aheadAsked = false;
  const pause = turns ? (pauses += 1) : 0;
  during.pause = pause;
  // Whether they sound finished is asked while it's being read. Not of a stranger's voice, which goes no further.
  const upTo = given - toCome;
  const onTheirs = pause ? () => send({ type: 'turn', pause, startedAt: during.startedAt, samples: samples.slice(-TURN_S * SAMPLE_RATE), upTo }) : null;
  const read = judge(samples, during.startedAt, talked, judgingOf(during), { cloud: !during.cloudLater, signal: stop?.signal, onAsk: () => (during.aheadAsked = true), onTheirs });
  during.ahead = read;
  during.aheadStop = stop;
  read
    .then(settled)
    .then((got) => {
      if (state !== during || during.ahead !== read) return;
      // Held as unfinished before it was read, and there's nothing in it: over when it always was.
      if (got.who === 'stranger' || !got.text) return void (pause && letGo(pause));
      // afterMs: how long after the last word this is, as `heard` says it: the pause, then reading it.
      send({ type: 'early', text: got.text, startedAt: during.startedAt, afterMs: Math.round(quiet * 1000 + performance.now() - began), ...(got.who === 'maybe' ? { unsure: true } : {}), ...(pause ? { pause } : {}) });
    })
    .catch((err) => {
      send({ type: 'error', detail: String(err?.message || err) });
      if (pause && state === during) letGo(pause);
    });
}

/** At this pause it's not to be listened on for after all: over at 0.6 s, or now if that's gone by. */
function letGo(pause) {
  if (state.pause !== pause || !state.held) return;
  state.held = false;
  if (state.waiting) endOverheard({ quiet: quietFor() });
}

/**
 * Whether his name is in what's just been said: the last LOOK_S of it. Not while teaching, nor while the last
 * utterance is still decoding; and a voiceprint keeps everyone else's words from being decoded here too, so the
 * voice is judged first and a stranger's is left unread. From the start of what's being said, the words that stand
 * for his name there count as well ("Just open…", "Jay, …": wake.js wakesEarly); further in, only his own name.
 */
async function look() {
  const during = state;
  const began = performance.now();
  during.peeking = true;
  try {
    const all = utterance();
    // Where the stretch looked at begins, in the utterance's windows.
    const lookFrom = during.windows.length - Math.ceil((LOOK_S * SAMPLE_RATE) / WINDOW);
    const whole = all.length <= LOOK_S * SAMPLE_RATE;
    const samples = whole ? all : all.subarray(all.length - LOOK_S * SAMPLE_RATE);
    let score = null;
    if (voiceprint) {
      // Only his name wakes him early, so maybe the user's will do: over music, nearly theirs will (BACKDROP_FLOOR).
      const voice = voiceOf(samples);
      score = voice ? scored(voice, voiceprint, learned, trained).score : 0;
      if (judged(score, samples.length / SAMPLE_RATE) === 'stranger' && !(backdrop && score >= BACKDROP_FLOOR)) return;
    }
    const { text } = await decode(samples);
    if (state !== during || during.woke || !(named(text) || (whole && wakesEarly(text)))) return;
    during.woke = true;
    during.wakeScore = score;
    // Read at a pause before his name was found: judged without it, so read again when it's over (hear).
    if (during.ahead) {
      letAheadGo(during);
      send({ type: 'resumed' });
    }
    if (!whole && backdrop) anchor(during, lookFrom);
    send({ type: 'wake', startedAt: during.startedAt });
  } finally {
    during.peeking = false;
    during.lookMs = performance.now() - began;
  }
}

/**
 * His name heard part-way into a long sound, over other apps: what came well before it is let go (ANCHOR_BEFORE_S).
 * `startedAt` stays as it was, which is how the conversation knows this utterance; `anchorMs` is how much later what's
 * kept begins, for when its last word was (endOverheard) and how long it's gone on (keepListening).
 */
function anchor(during, lookFrom) {
  const preroll = Math.round((PREROLL_S * SAMPLE_RATE) / WINDOW);
  if ((lookFrom - during.speechAt) * WINDOW < ANCHOR_PAST_S * SAMPLE_RATE) return;
  const keepFrom = lookFrom - Math.ceil((ANCHOR_BEFORE_S * SAMPLE_RATE) / WINDOW);
  // utterance() keeps a second before speechAt: speechAt moved to a second after where it's to begin.
  const speechAt = keepFrom + preroll;
  if (speechAt <= during.speechAt) return;
  const moved = speechAt - during.speechAt;
  during.speechAt = speechAt;
  during.anchorMs += Math.round((moved * WINDOW * 1000) / SAMPLE_RATE);
  // What's measured from speechAt goes on from where it had got to.
  during.activityAt = Math.max(0, during.activityAt - moved * WINDOW);
  during.interruptAt = Math.max(0, during.interruptAt - moved * WINDOW);
  during.lookAt = Math.max(0, during.lookAt - moved * WINDOW);
}

/**
 * A raw VAD event may be Jester's own loudspeaker. With a voiceprint, only a
 * confident match can interrupt; without one, send actual partial words for
 * the conversation to compare with the line currently playing. No audio is
 * reset or consumed: the full utterance still reaches readAhead/hear later.
 */
async function checkInterruption() {
  const during = state;
  const listening = listens;
  during.interrupting = true;
  try {
    const from = Math.max(0, during.speechAt - Math.ceil(MIN_SPEECH_S * SAMPLE_RATE / WINDOW),
      during.windows.length - Math.ceil(INTERRUPT_WINDOW_S * SAMPLE_RATE / WINDOW));
    const samples = concat(during.windows.slice(from));
    const seconds = samples.length / SAMPLE_RATE;
    const current = () => state === during && listens === listening && !during.done && speaking && !teaching;
    if (voiceprint) {
      const voice = voiceOf(samples);
      if (!voice) return;
      const { score, enrolled } = scored(voice, voiceprint, learned, trained);
      if (!current() || judged(score, seconds) !== 'you') return;
      during.interruptVerified = true;
      send({ type: 'activity', startedAt: during.startedAt, interrupt: true, verified: true, unsure: false, score, enrolled, seconds });
      return;
    }
    const { text } = await decode(samples);
    if (!current() || !text) return;
    // Repeat text checks until playback stops: a first slice may have been
    // only echo, with the user starting later in the same VAD segment.
    send({ type: 'activity', startedAt: during.startedAt, interrupt: true, verified: false, unsure: false, text, seconds });
  } finally {
    during.interrupting = false;
  }
}

/** One more window of listening: quiet ones aren't kept. */
function keepListening() {
  sinceRestart += 1;
  if (state.speechAt >= 0) {
    const said = (state.windows.length - state.speechAt) * WINDOW;
    // Its length from when it really began: what anchor let go counts too.
    if (said + (state.anchorMs * SAMPLE_RATE) / 1000 >= MAX_HEARD_S * SAMPLE_RATE) return endOverheard();
    if (said - state.activityAt >= ACTIVITY_S * SAMPLE_RATE) {
      state.activityAt = said;
      send({ type: 'activity', startedAt: state.startedAt });
    }
    if (speaking && !teaching && !decoding && !state.peeking && !state.interrupting && !state.interruptVerified &&
      said - state.interruptAt >= INTERRUPT_CHECK_S * SAMPLE_RATE) {
      state.interruptAt = said;
      checkInterruption().catch((err) => send({ type: 'error', detail: String(err?.message || err) }));
    }
    // A native detector holds its own audio and tightens its endpoint after 20 s.
    // Refresh it during ongoing speech, replaying a second to preserve a pause
    // already in progress. The utterance's audio and start time stay intact.
    state.vadWindows += 1;
    if (state.vadWindows * WINDOW >= VAD_REFRESH_S * SAMPLE_RATE && vad.isDetected() && soon?.isDetected()) {
      const recent = state.windows.slice(-Math.ceil(PREROLL_S * SAMPLE_RATE / WINDOW));
      vad.reset();
      soon.reset();
      for (const window of recent) {
        vad.acceptWaveform(window);
        soon.acceptWaveform(window);
      }
      // Segments wholly within the replay were already handled on the first pass.
      while (!vad.isEmpty()) vad.pop();
      while (!soon.isEmpty()) soon.pop();
      state.vadWindows = recent.length;
      sinceRestart = recent.length;
    }
    // Not while he's speaking: what's heard then is mostly him, and talking over him has its own check above.
    if (!teaching && !speaking && !decoding && !state.woke && !state.peeking && !state.interrupting && said >= state.lookAt) {
      // The next one no sooner than a slow computer can keep up with, and seldom once this has gone on a while.
      const gap = Math.max(said >= LOOK_FAST_S * SAMPLE_RATE ? 1 : LOOK_EVERY_S, (state.lookMs / 1000) * LOOK_BUSY);
      state.lookAt = said + gap * SAMPLE_RATE;
      look().catch((err) => send({ type: 'error', detail: String(err?.message || err) }));
    }
    return;
  }
  if (state.windows.length > KEPT_WINDOWS) state.windows.shift();
  if (sinceRestart * WINDOW >= VAD_RESTART_S * SAMPLE_RATE) {
    vad.reset();
    soon?.reset();
    sinceRestart = 0;
  }
}

async function partial() {
  if (state.partialBusy || state.done || state.speechAt < 0) return;
  const during = state;
  during.partialBusy = true;
  try {
    // Read from this many windows: kept, so that if nothing more's said, it's the command's own words (finish).
    const upto = during.windows.length;
    const { text, decodeMs } = await decode(utterance());
    if (state !== during || during.done) return;
    during.lastRead = { text, upto, decodeMs };
    if (text) send({ type: 'partial', text });
  } finally {
    during.partialBusy = false;
  }
}

async function audio(samples) {
  given += samples.length;
  if (!vad || state.done) return;
  let buffer = concat([state.carry, samples]);
  let at = 0;
  for (; at + WINDOW <= buffer.length; at += WINDOW) {
    const window = buffer.slice(at, at + WINDOW);
    toCome = buffer.length - at - WINDOW;
    state.windows.push(window);
    // Louder than the room: something's being said, if only softly (room.js).
    const louder = room.hear(window, { talking: state.speechAt >= 0 });
    if (louder) state.soundAt = state.windows.length - 1;
    state.softRun = louder ? state.softRun + 1 : 0;
    vad.acceptWaveform(window);
    if (vad.isDetected() && state.speechAt < 0) {
      state.speechAt = state.windows.length - 1;
      // Account for the detector's minimum speech and the rest of this audio
      // packet: starting just before the reply window closes still counts.
      state.startedAt = Math.round(Date.now() - ((buffer.length - at - WINDOW) / SAMPLE_RATE + MIN_SPEECH_S) * 1000);
      send({ type: 'speech', startedAt: state.startedAt });
    }
    if (soon) {
      soon.acceptWaveform(window);
      if (soon.isDetected()) state.voicedAt = state.windows.length - 1;
      // A push-to-talk only asks it when the last word was (voicedAt): its pauses aren't read.
      if (!state.listening) while (!soon.isEmpty()) soon.pop();
    }
    if (state.listening && soon) {
      if (soon.isDetected()) Object.assign(state, { unread: 0, pause: 0, held: false, waiting: false });
      // They've gone on talking: what was read at the pause was only part of it.
      if (state.ahead && soon.isDetected()) {
        letAheadGo(state);
        send({ type: 'resumed' });
      } else if (state.ahead && state.softRun >= SOFT_RUN && !speaking) {
        // A word too soft or short for the detector ("…please", "…now", said low over a fan): still more said, so
        // the reading made at the pause isn't all of it, and the whole is read once it's over. Costs a reading, no
        // words. Not while he's talking: his own voice from the speakers would do it every time.
        letAheadGo(state);
        send({ type: 'resumed', soft: true });
      }
      if (!soon.isEmpty()) {
        while (!soon.isEmpty()) soon.pop();
        state.unread = state.windows.length;
      }
      // Not over another reading: one utterance is read at a time. A look for his name under way as they paused is
      // waited out, a few hundredths of a second (until 2026-12-25 the pause then went unread, and was only over at 0.6 s).
      if (state.unread && state.speechAt >= 0 && !state.ahead && !teaching && !decoding && !state.peeking && !state.interrupting && vad.isEmpty()) {
        readAhead(EARLY_SILENCE_S + ((state.windows.length - state.unread) * WINDOW) / SAMPLE_RATE);
        state.unread = 0;
      }
    }
    // The detector hands back a segment once the speaker has been quiet for
    // END_SILENCE_S: that is the end of the command. Only its timing is
    // used — see PREROLL_S.
    if (!vad.isEmpty()) {
      while (!vad.isEmpty()) vad.pop();
      if (state.listening && state.held) state.waiting = true;
      else if (state.listening) {
        endOverheard();
        continue;
      } else return void (await finish(utterance()));
    }
    // They didn't sound finished, and have said nothing more all the same. Not on a sound that's just begun: it may be
    // the word they were after, which the detector takes a quarter of a second to know for one.
    if (state.waiting && quietFor() >= MAX_PAUSE_S + (state.softRun ? BEGUN_S : 0)) {
      endOverheard({ quiet: quietFor() });
      continue;
    }
    if (state.listening) {
      keepListening();
      continue;
    }
    if (state.windows.length * WINDOW >= MAX_CAPTURE_S * SAMPLE_RATE) {
      await finish(utterance());
      return;
    }
  }
  state.carry = buffer.slice(at);
  if (!state.listening && state.speechAt >= 0 && performance.now() - state.lastPartialAt >= PARTIAL_EVERY_MS) {
    state.lastPartialAt = performance.now();
    partial().catch((err) => send({ type: 'error', detail: String(err?.message || err) }));
  }
}

port.on('message', async ({ data }) => {
  try {
    switch (data?.type) {
      case 'start':
        start(data.model);
        break;
      case 'begin':
        vad?.reset();
        soon?.reset();
        state = freshState();
        // Another mic, maybe (the shortcut's page): its room is learned afresh.
        room = createRoom();
        break;
      case 'voiceprint':
        voiceprint = data.print ? Float32Array.from(data.print) : null;
        learned = voiceprint && Array.isArray(data.learned) ? data.learned.map((voice) => Float32Array.from(voice)) : [];
        trained = voiceprint && Array.isArray(data.trained?.centroid)
          ? { centroid: Float32Array.from(data.trained.centroid), exemplars: (Array.isArray(data.trained.exemplars) ? data.trained.exemplars : []).map((voice) => Float32Array.from(voice)) }
          : null;
        break;
      case 'training':
        training = !!data.on;
        break;
      case 'backdrop':
        backdrop = data.on === true;
        break;
      case 'speaking':
        if (speaking && data.on !== true) quietSince = Date.now();
        speaking = data.on === true;
        break;
      case 'awaiting':
        awaitUntil = data.ms > 0 ? Date.now() + Math.min(Number(data.ms), AWAIT_MOST_MS) : 0;
        break;
      case 'teaching':
        teaching = !!data.on;
        break;
      case 'cloud':
        if (data.config?.key) clearer ||= createCloudHearing({ log: (...parts) => console.error(...parts) });
        clearer?.configure(data.config || null);
        break;
      case 'keep':
        keepDir = typeof data.dir === 'string' ? data.dir : '';
        break;
      case 'listen':
        vad?.reset();
        soon?.reset();
        listens += 1;
        waiting = null;
        sinceRestart = 0;
        state = freshState(true);
        room = createRoom();
        break;
      // The orb tapped while they were saying something (main.js orbTapped): what's being said ends here, as if
      // they'd paused, and is heard. Nothing being said, nothing happens. Listening goes on.
      case 'cut':
        if (vad && state.listening && !state.done && state.speechAt >= 0) {
          vad.reset();
          soon?.reset();
          endOverheard({ cut: true });
        }
        break;
      case 'turns':
        turns = data.on === true;
        break;
      // At this pause they sounded finished, and it was talk rather than a command: over, 0.3 s sooner. Not if they've
      // gone on since, or said something softly (what was read then isn't all of it).
      case 'over':
        if (vad && data.pause && state.pause === data.pause && state.ahead) {
          const quiet = quietFor();
          vad.reset();
          soon?.reset();
          endOverheard({ quiet });
        }
        break;
      // They didn't: listened on for, as long as MAX_PAUSE_S.
      case 'hold':
        if (data.pause && state.pause === data.pause) state.held = true;
        break;
      // They sounded unfinished, and it's a command or an answer all the same.
      case 'release':
        if (data.pause) letGo(data.pause);
        break;
      // A capture called off: forget it, say nothing.
      case 'abort':
        vad?.reset();
        state = { ...freshState(), done: true };
        break;
      case 'audio':
        await audio(data.samples instanceof Float32Array ? data.samples : new Float32Array(data.samples));
        break;
      case 'end':
        // Capture ended (gesture, timeout) before the speaker went quiet.
        if (vad && !state.done) {
          vad.flush();
          while (!vad.isEmpty()) vad.pop();
          await finish(utterance());
        }
        break;
      case 'transcribe':
        send({ type: 'final', ...(await decode(new Float32Array(data.samples))) });
        break;
      default:
        break;
    }
  } catch (err) {
    send({ type: 'error', detail: String(err?.message || err) });
  }
});

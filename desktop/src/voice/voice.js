/**
 * Jester's ears and mouth while the continuous assistant is on: the always-on
 * mic, and the audio of what he says. A window nobody sees, opened with the
 * setting and closed without it, so the mic is only ever open when it should be.
 */

import { createToneTracker } from './tone.js';

const { audio, status, onPlay, tone, onToneWant } = window.jesterVoice;
/** The continuous mic hears the user while this same page plays Jester's
 * voice. Browser echo cancellation keeps that output out of incoming speech. */
const MIC = { channelCount: 1, echoCancellation: true, noiseSuppression: false, autoGainControl: false };
/** A device that changed or went away is looked for again after this long. */
const REOPEN_MS = 1000;

let stream = null;
let context = null;
let reopening = null;
/** What the mic hears, for the orb's tone while he listens (tone.js). */
let micAnalyser = null;

function closeMic() {
  stream?.getTracks().forEach((track) => {
    track.onended = null;
    track.stop();
  });
  stream = null;
  Promise.resolve(context?.close()).catch(() => undefined);
  context = null;
  micAnalyser = null;
  listenForTone();
}

function reopen() {
  clearTimeout(reopening);
  reopening = setTimeout(openMic, REOPEN_MS);
}

async function openMic() {
  closeMic();
  try {
    stream = await navigator.mediaDevices.getUserMedia({ audio: MIC, video: false });
    // The recognizer wants 16 kHz mono; the audio context resamples to it.
    context = new AudioContext({ sampleRate: 16000 });
    await context.audioWorklet.addModule('../worklets/speech-capture.js');
    const tap = new AudioWorkletNode(context, 'jester-speech-capture');
    tap.port.onmessage = ({ data }) => audio(data);
    const mic = context.createMediaStreamSource(stream);
    mic.connect(tap);
    micAnalyser = analyserOn(context, 1024);
    mic.connect(micAnalyser);
    listenForTone();
    // Connected through, so the graph keeps pulling it; it outputs silence.
    tap.connect(context.destination);
    await context.resume();
    const [track] = stream.getAudioTracks();
    track.onended = reopen;
    status({ mic: track.label || 'open' });
  } catch (error) {
    closeMic();
    status({ mic: `not open: ${error?.message || error}` });
    reopen();
  }
}

/**
 * His voice, through one audio context that stays open while he talks: each piece of a line is started on the
 * context's own clock the moment the one before it ends. A new player per piece, started once main had heard the last
 * one end, left a pause at the end of every sentence (2026-11-19).
 */
/** With nothing said for this long, the output is let go: the next line opens it again. */
const OUTPUT_IDLE_MS = 30000;
let output = null;
/** What's playing or waiting its turn: {id, source}. */
let sounds = [];
/** When, on the output's clock, what's been given to it ends. */
let endsAt = 0;
let idleTimer = null;
/** Counted up by a stop and by a line that isn't queued: a piece still being got ready from before is dropped. */
let generation = 0;

function stopPlaying() {
  generation += 1;
  const over = sounds;
  sounds = [];
  endsAt = 0;
  listenForTone();
  for (const { id, source } of over) {
    source.onended = null;
    try {
      source.stop();
    } catch {
      // Never started.
    }
    status({ ended: id });
  }
}

function idle() {
  clearTimeout(idleTimer);
  idleTimer = setTimeout(() => {
    if (sounds.length) return idle();
    Promise.resolve(output?.close()).catch(() => undefined);
    output = null;
    outAnalyser = null;
  }, OUTPUT_IDLE_MS);
}

/** A 16-bit mono WAV (main/voice/voices.js wav()) as an AudioBuffer: read here, so nothing waits on a decoder. */
function wavBuffer(bytes, into) {
  const data = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const pcm = data.byteLength >= 44 && data.getUint32(0, false) === 0x52494646 && data.getUint16(20, true) === 1 && data.getUint16(22, true) === 1 && data.getUint16(34, true) === 16;
  if (!pcm) return null;
  const rate = data.getUint32(24, true);
  const count = Math.floor(Math.min(data.getUint32(40, true), data.byteLength - 44) / 2);
  const buffer = into.createBuffer(1, Math.max(1, count), rate);
  const channel = buffer.getChannelData(0);
  for (let index = 0; index < count; index++) channel[index] = data.getInt16(44 + index * 2, true) / 32768;
  return buffer;
}

async function play({ id, bytes, type, queued }) {
  if (!queued) stopPlaying();
  const mine = generation;
  clearTimeout(idleTimer);
  const ended = () => {
    sounds = sounds.filter((sound) => sound.id !== id);
    status({ ended: id });
    listenForTone();
    idle();
  };
  try {
    output ||= new AudioContext({ latencyHint: 'interactive' });
    const context = output;
    if (context.state !== 'running') await context.resume();
    const raw = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
    const buffer = wavBuffer(raw, context) || (await context.decodeAudioData(raw.slice().buffer));
    if (context !== output || mine !== generation) return ended();
    const source = context.createBufferSource();
    source.buffer = buffer;
    source.connect(context.destination);
    if (outAnalyser?.context !== context) outAnalyser = analyserOn(context, 2048);
    source.connect(outAnalyser);
    const at = Math.max(context.currentTime, endsAt);
    endsAt = at + buffer.duration;
    sounds.push({ id, source });
    source.onended = ended;
    source.start(at);
    listenForTone();
  } catch (error) {
    console.error('voice: couldn’t play', error?.message || error, type);
    ended();
  }
}

/**
 * The orb's tone (tone.js), 30 times a second: his own voice while it plays, else the mic while main says he's
 * listening to someone. Nothing's read at rest: the user, 2026-12-04, wanted the orb still until he's called.
 */
const TONE_MS = 33;
let outAnalyser = null;
let micWanted = false;
let toneTimer = null;
const trackers = { mic: createToneTracker(), out: createToneTracker() };
const scratch = new WeakMap();

/** An analyser of a context's sound, pulled by the graph but heard by no one. */
function analyserOn(into, fftSize) {
  const analyser = into.createAnalyser();
  analyser.fftSize = fftSize;
  analyser.smoothingTimeConstant = 0;
  const silent = into.createGain();
  silent.gain.value = 0;
  analyser.connect(silent);
  silent.connect(into.destination);
  return analyser;
}

function readTone(from, analyser) {
  let buffers = scratch.get(analyser);
  if (!buffers) {
    buffers = { time: new Float32Array(analyser.fftSize), freq: new Float32Array(analyser.frequencyBinCount) };
    scratch.set(analyser, buffers);
  }
  analyser.getFloatTimeDomainData(buffers.time);
  analyser.getFloatFrequencyData(buffers.freq);
  tone({ from, ...trackers[from].frame(buffers.time, buffers.freq, analyser.context.sampleRate, analyser.fftSize) });
}

function toneTick() {
  if (sounds.length && outAnalyser) readTone('out', outAnalyser);
  else if (micWanted && micAnalyser) readTone('mic', micAnalyser);
  listenForTone();
}

function listenForTone() {
  const wanted = (sounds.length && outAnalyser) || (micWanted && micAnalyser);
  if (wanted && !toneTimer) toneTimer = setInterval(toneTick, TONE_MS);
  else if (!wanted && toneTimer) {
    clearInterval(toneTimer);
    toneTimer = null;
  }
}

onToneWant((want) => {
  micWanted = want?.mic === true;
  listenForTone();
});

onPlay((sound) => {
  if (sound.stop) return stopPlaying();
  play(sound);
});

navigator.mediaDevices.addEventListener('devicechange', reopen);
openMic();

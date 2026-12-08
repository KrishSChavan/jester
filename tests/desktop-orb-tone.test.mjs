/**
 * His orb's ears: the tone of a voice (desktop/src/voice/tone.js), the mood of
 * his words (home/orb-mood.js), and what the orb draws from them
 * (home/orb-sound.js). The user picked these orbs on 2026-12-04: listening
 * follows their tone, speaking his tone and his words.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { BAND_EDGES, bandsOf, createToneTracker, dbOf, pitchOf, semitonesOf, spectrumOf } from '../desktop/src/voice/tone.js';
import { LINE_MOODS, moodOfLine } from '../desktop/src/home/orb-mood.js';
import { createSoundFollower } from '../desktop/src/home/orb-sound.js';
import { ORB_STATES } from '../desktop/src/home/orb.js';

/** A voice-like sound: a fundamental and falling harmonics. */
function voiced(hz, rate, n, amp = 0.4) {
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const t = i / rate;
    out[i] = amp * (Math.sin(2 * Math.PI * hz * t) + 0.5 * Math.sin(4 * Math.PI * hz * t) + 0.25 * Math.sin(6 * Math.PI * hz * t)) / 1.75;
  }
  return out;
}

const quietBins = (n) => new Float32Array(n).fill(-120);
const near = (actual, expected, tolerance, what) => assert.ok(Math.abs(actual - expected) <= tolerance, `${what}: ${actual} not within ${tolerance} of ${expected}`);

test('the pitch of a voice is found, low and high, at the mic’s rate', () => {
  for (const hz of [95, 150, 220, 310]) near(pitchOf(voiced(hz, 16000, 1024), 16000), hz, hz * 0.02, `${hz} Hz`);
});

test('silence and hiss have no pitch', () => {
  assert.equal(pitchOf(new Float32Array(1024), 16000), 0);
  let seed = 7;
  const hiss = Float32Array.from({ length: 1024 }, () => ((seed = (seed * 16807) % 2147483647) / 2147483647 - 0.5) * 0.4);
  assert.equal(pitchOf(hiss, 16000), 0);
});

test('loudness is dBFS', () => {
  near(dbOf(Float32Array.from({ length: 4800 }, (_, i) => 0.5 * Math.sin((2 * Math.PI * 440 * i) / 48000))), -9.03, 0.1, 'a half-scale sine');
  assert.ok(dbOf(new Float32Array(100)) < -150);
});

test('a reading an octave off is folded back toward the speaker’s usual', () => {
  const usual = semitonesOf(150);
  near(semitonesOf(75, usual), usual, 0.01, 'half the period counted twice');
  near(semitonesOf(300, usual), usual, 0.01, 'half a period');
  near(semitonesOf(190, usual), semitonesOf(190), 0.01, 'a real rise stays');
});

test('the bands show where the sound is', () => {
  const fftSize = 2048;
  const rate = 48000;
  const freq = quietBins(fftSize / 2);
  const bin = Math.round(1000 / (rate / fftSize));
  freq[bin] = -30;
  const bands = bandsOf(freq, rate, fftSize);
  assert.equal(bands.length, 24);
  const loudest = bands.indexOf(Math.max(...bands));
  assert.ok(BAND_EDGES[loudest] <= 1000 && BAND_EDGES[loudest + 1] >= 1000 - rate / fftSize, `band ${loudest} holds 1 kHz`);
  assert.ok(bands.filter((v) => v > 0).length <= 2, 'the rest are empty');
});

test('the tracker learns a usual pitch and says how far above it a voice goes, at his voice’s 48 kHz too', () => {
  const tone = createToneTracker({ usualSeconds: 2 });
  let at = 0;
  let frame;
  for (let i = 0; i < 90; i++) frame = tone.frame(voiced(150, 48000, 2048), quietBins(1024), 48000, 2048, (at += 33));
  near(frame.hz, 150, 3, 'his usual');
  near(frame.semis, 0, 0.3, 'at his usual');
  near(tone.usualHz, 150, 3, 'learned');
  frame = tone.frame(voiced(190, 48000, 2048), quietBins(1024), 48000, 2048, (at += 33));
  assert.ok(frame.semis > 3.2, `a rise of about four semitones reads as one: ${frame.semis}`);
  frame = tone.frame(new Float32Array(2048), quietBins(1024), 48000, 2048, (at += 33));
  assert.equal(frame.hz, 0);
  assert.equal(frame.semis, 0);
});

test('his words set the mood: the lines tried in the Orb Audition', () => {
  const lines = {
    'Clear and sunny until about six, then a little cooler. It’s seventy-two degrees right now.': 'calm',
    'You got it? That’s brilliant news. Well done, I knew you would!': 'glad',
    'Of course. They’re moved to tomorrow morning. Get some rest.': 'gentle',
    'Ten past eight, from the usual stop. Grab your calculator.': 'brisk',
    'I couldn’t find that in your notes. Shall I look on YouTube instead?': 'asking',
    'Your pasta timer’s done!': 'alert',
    'Sorry, wrong song. Here’s the one you asked for.': 'sorry',
    '': 'calm'
  };
  for (const [line, mood] of Object.entries(lines)) assert.equal(moodOfLine(line).mood, mood, line);
  assert.ok(LINE_MOODS.glad.dh > 0 && LINE_MOODS.gentle.dh < 0, 'good news warms, gentleness cools');
});

/** Steps a follower through `seconds` at 30 frames a second, calling `each(now)` before every step. */
function run(follower, orbState, seconds, each = () => undefined, start = 0) {
  let now = start;
  for (let i = 0; i < seconds * 30; i++) {
    now += 1000 / 30;
    each(now);
    follower.step(1 / 30, now, orbState);
  }
  return now;
}

const loudBands = (lift = 0) => Array.from({ length: 24 }, (_, b) => Math.max(0, 0.8 - Math.abs(b - 8) / 10) + lift);

test('listening follows the mic, not his own voice, and settles when it stops', () => {
  const ears = createSoundFollower();
  let now = run(ears, 'listening', 1, (at) => ears.tone({ from: 'out', db: -15, hz: 150, semis: 0, bands: loudBands() }, at));
  assert.ok(ears.state.L < 0.05, 'his voice is not what it listens to');
  now = run(ears, 'listening', 1, (at) => ears.tone({ from: 'mic', db: -18, hz: 140, semis: 3, bands: loudBands() }, at), now);
  assert.ok(ears.state.L > 0.6, `the user's voice moves it: ${ears.state.L}`);
  assert.ok(ears.state.P > 0.75, 'higher than their usual');
  assert.ok(ears.state.hueShift > 8, 'and warmer');
  assert.ok(Math.max(...ears.state.bands) > 0.5);
  run(ears, 'listening', 1, () => undefined, now);
  assert.ok(ears.state.L < 0.05, 'frames stop: still again');
});

test('a syllable starting flares', () => {
  const ears = createSoundFollower();
  let now = run(ears, 'listening', 0.3, (at) => ears.tone({ from: 'mic', db: -45, hz: 0, semis: 0, bands: loudBands(-0.6) }, at));
  ears.tone({ from: 'mic', db: -15, hz: 150, semis: 0, bands: loudBands(0.3) }, (now += 33));
  ears.step(1 / 30, now, 'listening');
  assert.ok(ears.state.O > 0.2, `flare: ${ears.state.O}`);
});

test('speaking: his words turn the colour, warm for good news and cool for gentle, and calm again after', () => {
  const speakingAs = (line) => {
    const ears = createSoundFollower();
    ears.say(line);
    run(ears, 'speaking', 1, (at) => ears.tone({ from: 'out', db: -20, hz: 148, semis: 0, bands: loudBands() }, at));
    return ears;
  };
  const glad = speakingAs('That’s brilliant news!');
  const gentle = speakingAs('Of course. Get some rest.');
  assert.ok(glad.state.hueShift > 20, `glad: ${glad.state.hueShift}`);
  assert.ok(gentle.state.hueShift < -20, `gentle: ${gentle.state.hueShift}`);
  assert.ok(glad.state.Le > gentle.state.Le, 'good news moves it further');
  assert.ok(glad.state.speed > 1 && gentle.state.speed < 1);
  run(glad, 'thinking', 1);
  assert.equal(glad.mood, 'calm');
  assert.ok(Math.abs(glad.state.hueShift) < 1, 'his own colour once he stops');
});

test('resting and thinking are still: no sound moves them', () => {
  const ears = createSoundFollower();
  run(ears, 'resting', 1, (at) => ears.tone({ from: 'mic', db: -10, hz: 200, semis: 6, bands: loudBands() }, at));
  assert.ok(ears.state.L < 0.01 && Math.abs(ears.state.hueShift) < 0.01);
});

test('with no voice page, speaking gets a gentle made-up pulse, but a real pause between his sentences stays quiet', () => {
  const ears = createSoundFollower();
  run(ears, 'speaking', 2);
  assert.ok(ears.state.L > 0.1, `nothing heard: made up: ${ears.state.L}`);
  const real = createSoundFollower();
  let now = run(real, 'speaking', 0.5, (at) => real.tone({ from: 'out', db: -20, hz: 148, semis: 0, bands: loudBands() }, at));
  now = run(real, 'speaking', 2, () => undefined, now);
  assert.ok(real.state.L < 0.05, `a pause in real sound is a pause: ${real.state.L}`);
});

test('listening for a spoken command with the always-on mic off moves to the engine’s five levels', () => {
  const ears = createSoundFollower();
  run(ears, 'listening', 0.5, (at) => ears.levels([0.2, 0.7, 0.9, 0.5, 0.1], at));
  assert.ok(ears.state.L > 0.7);
  assert.ok(ears.state.bands[10] > 0.6);
});

test('the orb has a look for each of his moods', () => {
  assert.deepEqual(Object.keys(ORB_STATES).sort(), ['listening', 'resting', 'speaking', 'thinking']);
});

// The user, 2026-12-07: on the phone the listening orb still didn't move with their voice. Where a page's analyser
// gives nothing, the orb is fed from the mic's own samples, through spectrumOf in place of getFloatFrequencyData.
test('spectrumOf finds a voice’s loudest band where an analyser would, and a silent stretch is quiet in every band', () => {
  const rate = 16000;
  const samples = voiced(200, rate, 1024);
  const freq = spectrumOf(samples);
  assert.equal(freq.length, 512);
  const peakBin = freq.indexOf(Math.max(...freq));
  near(peakBin * (rate / 1024), 200, 32, 'loudest bin');
  const bands = bandsOf(freq, rate, 1024);
  const loudest = bands.indexOf(Math.max(...bands));
  assert.ok(BAND_EDGES[loudest] <= 220 && BAND_EDGES[loudest + 1] >= 180, `band ${loudest} holds 200 Hz`);
  assert.ok(bands.every((v) => v === 0) === false);
  assert.ok(bandsOf(spectrumOf(new Float32Array(1024)), rate, 1024).every((v) => v === 0), 'silence fills no band');
  const frame = createToneTracker().frame(samples, freq, rate, 1024);
  near(frame.hz, 200, 6, 'pitch from the same samples');
});

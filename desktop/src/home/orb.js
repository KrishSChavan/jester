/**
 * Jester's orb, one look for each of his moods, picked by the user in the Orb
 * Audition page (2026-12-04):
 *
 *   resting    Loop: a thin ring of light, barely moving.
 *   listening  Halo: the sound's spectrum around a ring, low notes at the
 *              bottom and high at the top, ticks reaching out as you speak.
 *   thinking   thinking-orbs' `working`, as before.
 *   speaking   thinking-orbs' `composing` ribbon, twisting with his voice.
 *
 * While he listens or speaks it follows the tone of the voice (orb-sound.js:
 * loudness, pitch against the speaker's usual, each syllable's start), and
 * while he speaks the mood of his words (orb-mood.js); its colour turns warmer
 * as the pitch rises or the news is good, cooler as it falls or he's gentle.
 *
 * thinking-orbs 0.3.2 (MIT, Jakub Antalik) is drawn without its React
 * component: only its engine is vendored, in src/vendor/thinking-orbs. The loop
 * here is its component's, plus a short crossfade when he changes what he's
 * doing, and his window's opening: a dot of light the orb spreads out from.
 */

import {
  r as resolvePreset,
  s as scaleCounts,
  a as scaleRadii,
  M as MODE_FRAMES,
  p as paintFrame
} from '../vendor/thinking-orbs/engine.js';
import { BAND_COUNT, createSoundFollower } from './orb-sound.js';

/** What the orb shows for each of his moods. */
export const ORB_STATES = { resting: 'resting', listening: 'listening', thinking: 'thinking', speaking: 'speaking' };
/** The library's state for the moods drawn with it. */
const ENGINE_STATES = { thinking: 'working', speaking: 'composing' };

/** How long one state hands over to the next. */
const FADE_MS = 320;
/** The frame the library shows when motion is reduced. */
const STILL_T = 0.6;
/**
 * A frame is a thousand or two dots, each its own fill. At a 120 Hz display's
 * every frame that kept the GPU process and the window server busy enough to
 * slow the whole Mac; 30 a second looks the same at the speeds it moves. The
 * opening, a second and a half of it, is drawn at the display's rate.
 */
const FRAME_MS = 1000 / 30;
/** The opening: the dot of light comes up, then the orb spreads out of it from here to the end. */
const SPREAD_FROM = 0.24;
/** Small enough to be the pill's: fewer points and ticks, thicker lines. */
const SMALL_PX = 60;
const TAU = Math.PI * 2;

const clamp = (x, low = 0, high = 1) => Math.min(high, Math.max(low, x));
const easeOut = (x) => 1 - (1 - x) ** 3;
const easeInOut = (x) => (x < 0.5 ? 4 * x ** 3 : 1 - (-2 * x + 2) ** 3 / 2);

function tintOf(color) {
  const hex = String(color || '').trim().match(/^#([0-9a-f]{3}|[0-9a-f]{6})$/i);
  if (!hex) return undefined;
  const digits = hex[1].length === 3 ? hex[1].replace(/./g, (c) => c + c) : hex[1];
  const n = parseInt(digits, 16);
  return { r: (n >> 16) & 255, g: (n >> 8) & 255, b: n & 255 };
}

/** RGB as hue (degrees), saturation and lightness (percent). */
function hslOf({ r, g, b }) {
  const [R, G, B] = [r / 255, g / 255, b / 255];
  const most = Math.max(R, G, B);
  const least = Math.min(R, G, B);
  const l = (most + least) / 2;
  const d = most - least;
  if (!d) return { h: 0, s: 0, l: l * 100 };
  const s = d / (1 - Math.abs(2 * l - 1));
  const h = most === R ? ((G - B) / d) % 6 : most === G ? (B - R) / d + 2 : (R - G) / d + 4;
  return { h: (h * 60 + 360) % 360, s: s * 100, l: l * 100 };
}

function rgbOf(h, s, l) {
  const S = s / 100;
  const L = l / 100;
  const k = (n) => (n + h / 30) % 12;
  const a = S * Math.min(L, 1 - L);
  const f = (n) => L - a * Math.max(-1, Math.min(k(n) - 3, Math.min(9 - k(n), 1)));
  return { r: Math.round(255 * f(0)), g: Math.round(255 * f(8)), b: Math.round(255 * f(4)) };
}

const hsla = (h, s, l, a) => `hsla(${h.toFixed(1)},${s.toFixed(1)}%,${l.toFixed(1)}%,${clamp(a).toFixed(3)})`;

/** A closed shape through points, smoothed through their midpoints. */
function smoothLoop(ctx, pts) {
  const n = pts.length;
  ctx.beginPath();
  ctx.moveTo((pts[n - 1][0] + pts[0][0]) / 2, (pts[n - 1][1] + pts[0][1]) / 2);
  for (let i = 0; i < n; i++) {
    const p = pts[i];
    const q = pts[(i + 1) % n];
    ctx.quadraticCurveTo(p[0], p[1], (p[0] + q[0]) / 2, (p[1] + q[1]) / 2);
  }
  ctx.closePath();
}

/** Resting: a ring of light with a slow swell travelling round it. */
function drawLoop(ctx, size, t, hue, base) {
  const c = size / 2;
  const R0 = size * 0.28;
  const small = size < SMALL_PX;
  const n = small ? 64 : 160;
  const pts = [];
  for (let i = 0; i < n; i++) {
    const th = (i / n) * TAU - Math.PI / 2 + t * 0.05;
    const r = R0 + R0 * 0.32 * 0.04 * Math.sin(3 * th + t * 0.9);
    pts.push([c + Math.cos(th) * r, c + Math.sin(th) * r]);
  }
  const passes = small
    ? [[size * 0.1, 0.12, 70], [size * 0.045, 0.9, 86]]
    : [[size * 0.05, 0.08, 68], [size * 0.022, 0.25, 76], [Math.max(1, size * 0.008), 0.95, 90]];
  ctx.lineJoin = 'round';
  for (const [width, alpha, light] of passes) {
    ctx.lineWidth = width;
    ctx.strokeStyle = hsla(hue, base.s, light, alpha * 0.85);
    smoothLoop(ctx, pts);
    ctx.stroke();
  }
}

/**
 * Listening: the sound's 24 bands round a ring, mirrored left and right, low at the bottom and high at the top. Each
 * tick reaches out as far as its band is loud (the user's note: outward, not in), over a glow as bright as the voice.
 */
function drawHalo(ctx, size, t, hue, base, sound) {
  const c = size / 2;
  const R0 = size * 0.27;
  const small = size < SMALL_PX;
  const n = small ? 20 : 64;
  const core = ctx.createRadialGradient(c, c, 0, c, c, R0 * 0.8);
  core.addColorStop(0, hsla(hue, base.s, 82, 0.1 + 0.3 * sound.Le));
  core.addColorStop(1, hsla(hue, base.s, 60, 0));
  ctx.fillStyle = core;
  ctx.beginPath();
  ctx.arc(c, c, R0 * 0.8, 0, TAU);
  ctx.fill();
  ctx.lineCap = 'round';
  ctx.lineWidth = Math.max(1, size * (small ? 0.05 : 0.014));
  for (let i = 0; i < n; i++) {
    const a = (i / n) * TAU + Math.PI / 2 + t * 0.08;
    const mirrored = i <= n / 2 ? i : n - i;
    const band = sound.bands[Math.min(BAND_COUNT - 1, Math.floor((mirrored / (n / 2)) * (BAND_COUNT - 0.01)))];
    const heard = band * (0.55 + 0.6 * sound.energy) * (0.4 + 0.6 * sound.L);
    // Waiting to be spoken to, a faint shimmer goes round.
    const waiting = 0.03 + 0.03 * (0.5 + 0.5 * Math.sin(a * 3 - t * 1.6));
    const v = clamp(Math.max(heard + 0.03, waiting));
    const r2 = R0 + R0 * (0.05 + 0.6 * v);
    ctx.strokeStyle = hsla(hue + v * 24, Math.max(base.s, 70), 62 + 28 * v, 0.35 + 0.65 * v);
    ctx.beginPath();
    ctx.moveTo(c + Math.cos(a) * R0, c + Math.sin(a) * R0);
    ctx.lineTo(c + Math.cos(a) * r2, c + Math.sin(a) * r2);
    ctx.stroke();
  }
}

/**
 * `size` is the canvas's CSS size; `preset` is which of the library's tuned
 * designs its moods are drawn from (64, 32 or 20); `tune` is the library's own
 * `dots` and `dotSize` multipliers, by mood (thinking, speaking). `show(state)`
 * animates one of ORB_STATES, `show(null)` stops and clears. `hear(tone)` takes
 * the voice page's tone frames, `levels(five)` the engine's mic levels, and
 * `say(text)` what he's saying, for its mood. `intro()` opens with a dot of
 * light the orb spreads out of.
 */
export function createOrb(canvas, { size, preset = 64, color, tune = {} }) {
  const ctx = canvas.getContext('2d');
  const tint = tintOf(color);
  const light = tint || { r: 182, g: 156, b: 245 };
  const base = hslOf(light);
  const still = matchMedia('(prefers-reduced-motion: reduce)');
  const sound = createSoundFollower();
  let dpr = 1;
  let current = null;
  let leaving = null;
  let fadeFrom = 0;
  let raf = 0;
  let drawnAt = -Infinity;
  let steppedAt = 0;
  /** The opening: waiting to be played and seen (`from` null), then under way. */
  let opening = null;
  /** Covered by another of the window's screens: nothing's drawn until it's back. */
  let paused = false;

  /** One mood as drawn: its own clock, which runs faster as the sound grows. */
  function look(state) {
    const engine = ENGINE_STATES[state];
    if (!engine) return { state, clock: 0 };
    const { mode, speed, opts: tuned } = resolvePreset(engine, preset);
    const { dots = 1, dotSize = 1 } = tune[state] || {};
    let opts = dots !== 1 ? scaleCounts(tuned, dots) : tuned;
    if (dotSize !== 1) opts = scaleRadii(opts, dotSize);
    return { state, clock: 0, frame: MODE_FRAMES[mode], speed, opts };
  }

  function rate(state) {
    if (state === 'listening' || state === 'speaking') return sound.state.speed * (0.45 + 1.15 * sound.state.Le);
    return 1;
  }

  function fit() {
    dpr = Math.min(2, devicePixelRatio || 1);
    canvas.width = Math.round(size * dpr);
    canvas.height = Math.round(size * dpr);
    canvas.style.width = canvas.style.height = `${size}px`;
  }

  /** One mood at `alpha`, gathered in to the middle by `k` (0 all at one point, 1 as it is). */
  function paint(one, alpha, k = 1) {
    const t = still.matches ? STILL_T : one.clock;
    const s = sound.state;
    const hue = base.h + (still.matches ? 0 : s.hueShift);
    ctx.save();
    ctx.globalAlpha = alpha;
    if (k < 1) {
      const middle = size / 2;
      ctx.translate(middle, middle);
      ctx.scale(k, k);
      ctx.translate(-middle, -middle);
    }
    if (one.state === 'resting') drawLoop(ctx, size, t, hue, base);
    else if (one.state === 'listening') drawHalo(ctx, size, t, hue, base, s);
    else {
      let opts = one.opts;
      if (one.state === 'speaking' && !still.matches) {
        opts = { ...opts, wobMul: 0.45 + 1.9 * s.Le + 0.4 * s.O };
        if (s.O > 0.02) opts = scaleRadii(opts, 1 + 0.3 * s.O);
      }
      const rgb = s.hueShift && !still.matches ? rgbOf(hue, base.s, base.l) : tint;
      paintFrame(ctx, one.frame(size, t * one.speed, opts), true, rgb);
    }
    ctx.restore();
  }

  /** The dot of light: a white point in a glow of the orb's colour. */
  function glow(radius, alpha) {
    if (radius <= 0 || alpha <= 0) return;
    const middle = size / 2;
    const shine = ctx.createRadialGradient(middle, middle, 0, middle, middle, radius);
    shine.addColorStop(0, `rgba(255, 255, 255, ${alpha})`);
    shine.addColorStop(0.16, `rgba(${light.r}, ${light.g}, ${light.b}, ${0.9 * alpha})`);
    shine.addColorStop(0.45, `rgba(${light.r}, ${light.g}, ${light.b}, ${0.25 * alpha})`);
    shine.addColorStop(1, `rgba(${light.r}, ${light.g}, ${light.b}, 0)`);
    ctx.globalAlpha = 1;
    ctx.fillStyle = shine;
    ctx.beginPath();
    ctx.arc(middle, middle, radius, 0, Math.PI * 2);
    ctx.fill();
  }

  /** One frame of the opening, `p` from 0 to 1. @returns {boolean} whether it's over */
  function drawOpening(p) {
    // The dot comes up, then swells as the orb spreads out of it, and fades as it does.
    const rise = easeOut(clamp(p / SPREAD_FROM));
    const spread = easeInOut(clamp((p - SPREAD_FROM) / (1 - SPREAD_FROM)));
    const bloom = Math.sin(Math.PI * clamp((p - SPREAD_FROM * 0.7) / 0.55));
    const radius = size * (0.035 + 0.05 * rise + 0.22 * bloom);
    if (current && spread > 0) paint(current, Math.min(1, spread * 1.5), spread);
    glow(radius, rise * (1 - spread) ** 1.4 + 0.3 * bloom * (1 - spread));
    if (opening.onReveal && p >= opening.revealAt) {
      opening.onReveal();
      opening.onReveal = null;
    }
    return p >= 1;
  }

  /** Moves the sound and the clocks on to `now`. */
  function step(now) {
    const dt = clamp((now - (steppedAt || now)) / 1000, 0, 0.1);
    steppedAt = now;
    sound.step(dt, now, current?.state ?? null);
    for (const one of [current, leaving]) if (one) one.clock += dt * rate(one.state);
  }

  function draw(now = performance.now()) {
    drawnAt = now;
    step(now);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, size, size);
    if (opening) {
      // Not seen yet: nothing, so the orb never shows before its dot.
      if (opening.from === null) return;
      const over = drawOpening(clamp((now - opening.from) / opening.ms));
      ctx.globalAlpha = 1;
      if (!over) return;
      opening = null;
      ctx.clearRect(0, 0, size, size);
    }
    const k = leaving && !still.matches ? Math.min(1, (now - fadeFrom) / FADE_MS) : 1;
    if (k >= 1) leaving = null;
    if (leaving) paint(leaving, 1 - k);
    if (current) paint(current, k);
    ctx.globalAlpha = 1;
  }

  /** The opening starts once it's played and the window's on screen, or the dot would spread before anyone saw it. */
  function begin() {
    if (opening?.playing && opening.from === null && document.visibilityState !== 'hidden') {
      opening.from = performance.now();
      leaving = null;
    }
  }

  function loop(now) {
    raf = 0;
    if (paused || (!current && !leaving && !opening?.playing)) return;
    // Motion reduced, even mid-opening (its change event isn't to be relied on while frames are drawn): one still frame.
    if (still.matches) {
      endOpening();
      draw(now);
      return;
    }
    begin();
    // A little early still counts, or a 60 Hz display would only get 20.
    if (opening?.playing || now - drawnAt >= FRAME_MS - 4) draw(now);
    if (document.visibilityState !== 'hidden') raf = requestAnimationFrame(loop);
  }

  function run() {
    if (!raf && !paused) raf = requestAnimationFrame(loop);
  }

  function show(state) {
    const next = ORB_STATES[state] ? state : null;
    if ((current?.state ?? null) === next) return;
    leaving = still.matches || opening ? null : current;
    fadeFrom = performance.now();
    current = next ? look(next) : null;
    draw();
    run();
  }

  /**
   * Readies the opening: a dot of light the orb spreads out of, `ms` long.
   * Nothing's drawn until `play()`, once the window is on screen. `onReveal`
   * is called `revealAt` of the way through, for what's around the orb to
   * come in. With motion reduced, there's no opening, and it's called at once.
   */
  function intro({ ms = 1800, revealAt = 0.55, onReveal = null } = {}) {
    if (still.matches) {
      opening = null;
      onReveal?.();
      return;
    }
    opening = { from: null, playing: false, ms, revealAt, onReveal };
    draw();
  }

  /** The opening readied, played: from now, or once the window is seen. */
  function play() {
    if (!opening || opening.playing) return;
    if (still.matches) {
      endOpening();
      draw();
      return;
    }
    opening.playing = true;
    begin();
    draw();
    run();
  }

  /**
   * Paused, no frames are drawn: a thousand dots thirty times a second are for
   * someone to see. An opening under way is over at once, with what it reveals.
   */
  function pause(on) {
    if (!!on === paused) return;
    paused = !!on;
    if (paused) {
      cancelAnimationFrame(raf);
      raf = 0;
      endOpening();
      return;
    }
    draw();
    run();
  }

  function resize(next) {
    if (next === size || next <= 0) return;
    size = next;
    fit();
    draw();
  }

  /** An opening under way when motion's reduced is over at once, with what it reveals. */
  function endOpening() {
    if (!opening) return;
    const reveal = opening.onReveal;
    opening = null;
    reveal?.();
  }

  /** Moved to a display with other pixels (a Retina one, say), the canvas is made sharp for it. */
  function watchPixels() {
    const media = matchMedia(`(resolution: ${devicePixelRatio || 1}dppx)`);
    media.addEventListener(
      'change',
      () => {
        fit();
        draw();
        watchPixels();
      },
      { once: true }
    );
  }

  fit();
  watchPixels();
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') return;
    begin();
    run();
  });
  still.addEventListener('change', () => {
    if (still.matches) endOpening();
    draw();
    run();
  });
  return {
    show,
    resize,
    intro,
    play,
    pause,
    /** A tone frame from the voice page (src/voice/tone.js). */
    hear: (tone) => sound.tone(tone, performance.now()),
    /** The engine's five mic levels, listening for a spoken command with the always-on mic off. */
    levels: (five) => sound.levels(five, performance.now()),
    /** What he's saying, for its mood. */
    say: (text) => sound.say(text)
  };
}

/**
 * One display's overlay. The engine's telemetry reaches every page; only the
 * overlay on the active display (the main process says which) draws from it.
 */

import { GESTURES, MSG } from '../ext/src/common/constants.js';
import { createOrb, ORB_STATES } from '../home/orb.js';
import { pillEnd, pillSizeFor } from '../main/pill-math.js';

const display = Number(new URLSearchParams(location.search).get('display'));
const $ = (id) => document.getElementById(id);
const TOAST_MS = { info: 1600, warn: 3200 };
/** No frame for this long while listening and the pill leaves: the engine stopped mid-sentence. */
const VOICE_IDLE_MS = 1600;
/** How long what a command did stays up; a failure needs reading, and a little longer. */
const VOICE_ANSWER_MS = { ok: 2600, bad: 5200 };
/** The assistant ends its own phase; this only catches one that died mid-task. */
const VOICE_THINKING_MS = 90000;
/** The main process ends what's said; this only catches a voice that died mid-sentence. */
const VOICE_SPEAKING_MS = 120000;
/** What has been heard so far, kept to its end: the pill is one line. */
const HEARD_CHARS = 48;
/**
 * The library's 32 px design: its 20 px one is too faint to read in the pill, and its thinking dots are only drawn at
 * a size it has a design for (26 threw, and no pill came up at all). overlay.css scales it down to fit the bead.
 */
const ORB_PX = 32;
/** At 32 px, speaking's dots are too faint beside thinking's. Picked by eye from renders. */
const ORB_TUNE = { speaking: { dotSize: 1.2 } };
/** What the orb is saying, in a word, for a screen reader: it isn't drawn (overlay.css). A task says what it's doing instead. */
const LABELS = { listening: 'Listening…', thinking: 'Thinking…', speaking: 'Speaking…' };

let active = false;
let showHud = true;
let toastTimer = null;
let voiceTimer = null;
/** What came for the pill while Jester talked, and takes it when he stops. */
let afterSpeech = null;
/** The last place reportPill said the pill ends. */
let pillSaid = '';
/** The size the pill's been given while it's up (fitPill); null while it's down, when it's whatever its words left it. */
let pillSize = null;
/**
 * The pointer's on the pill, or on the × beside it (src/main/stop-button.js says so): until it leaves, the pill gets
 * no smaller, so the × is never taken from under a click on its way to it. That click would land on the app below.
 */
let aimed = false;
/**
 * Hidden with its × (src/main/stop-button.js), and staying so until he's next called: by his name, the shortcut or a
 * gesture. What he says and does meanwhile is heard and done, and not shown here.
 */
let hiddenUntilCalled = false;
/** Only while the pill's up: this window always is, so a running orb would never stop. */
const orb = createOrb($('voice-orb'), {
  size: ORB_PX,
  preset: ORB_PX,
  color: getComputedStyle(document.documentElement).getPropertyValue('--orb'),
  tune: ORB_TUNE
});

/**
 * Keeps the pills inside the screen's usable area. macOS slides this window
 * down below the menu bar, so its bottom hangs off the screen, and the Dock
 * (or Windows' taskbar) covers the bottom of what's left.
 */
function fitToScreen() {
  const hidden = window.screenY + window.innerHeight - (screen.availTop + screen.availHeight);
  document.documentElement.style.setProperty('--inset-bottom', `${Math.max(0, hidden)}px`);
  // A pill that's up has moved with it: so must the × beside it.
  reportPill();
}

function hideHud() {
  $('hud').hidden = true;
}

/** How far through holding a pose you are; gone once it fires or you let go. */
function drawHud(telemetry) {
  const pose = telemetry && GESTURES.find((gesture) => gesture.id === telemetry.gesture);
  const progress = Number(telemetry?.progress) || 0;
  if (!pose || telemetry.sleeping || progress <= 0 || progress >= 1) return hideHud();
  if ($('hud').hidden) fitToScreen();
  $('hud-glyph').textContent = pose.glyph;
  $('hud-label').textContent = pose.label;
  $('hud-fill').style.width = `${Math.round(progress * 100)}%`;
  $('hud').hidden = false;
}

function toast(text, tone = 'info', detail = '') {
  hideHud();
  fitToScreen();
  $('toast-text').textContent = text;
  $('toast-detail').textContent = detail;
  $('toast').className = `pill toast ${tone}`;
  $('toast').hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => ($('toast').hidden = true), TOAST_MS[tone] || TOAST_MS.info);
}

const RING = 125.66;

/** The ring around the real cursor, in this overlay's own coordinates. */
function drawCursor(message) {
  const cursor = $('cursor');
  if (message.hidden) {
    cursor.hidden = true;
    return;
  }
  cursor.style.transform = `translate3d(${message.x}px, ${message.y}px, 0)`;
  $('ring').style.strokeDashoffset = String(RING * (1 - Math.min(1, Math.max(0, message.progress || 0))));
  cursor.classList.toggle('down', !!message.down);
  cursor.classList.toggle('head', !!message.head);
  cursor.classList.toggle('away', !!message.away);
  cursor.hidden = false;
}

/** The outline round a window being carried, in this overlay's own coordinates. */
function drawOutline(message) {
  const outline = $('outline');
  outline.hidden = !!message.hidden;
  if (message.hidden) return;
  outline.style.transform = `translate3d(${message.x}px, ${message.y}px, 0)`;
  outline.style.width = `${message.w}px`;
  outline.style.height = `${message.h}px`;
}

/**
 * Says where the pill ends, for the × beside it (src/main/stop-button.js), which
 * has a window of its own: this one lets every click through. Where it's laid
 * out, so before it has slid into place too; and at the size it's on its way to
 * (fitPill), not each size it passes through, so the × is told once where to be.
 */
function reportPill() {
  const pill = $('voice');
  if (pill.hidden || !pillSize) return;
  // Centred on `left`, and standing on `bottom`, whatever size it is this moment. With its size: the × comes when
  // the pointer's on the pill, or near it.
  const end = pillEnd({ left: pill.offsetLeft, bottom: window.innerHeight - parseFloat(getComputedStyle(pill).bottom) }, pillSize);
  const said = JSON.stringify(end);
  if (said === pillSaid) return;
  pillSaid = said;
  chrome.runtime.sendMessage({ type: 'jester/pill', display, end });
}

/**
 * A block of words on more than one line, made as wide as its longest line. Laid out, it's as wide as the room it
 * was given, and the pill around it would be too: its words in the middle of it, with nothing either side.
 */
function hug(block) {
  const range = document.createRange();
  range.selectNodeContents(block);
  // Each line's left and right, by where its top is: a line may come back in pieces.
  const lines = new Map();
  for (const piece of range.getClientRects()) {
    if (!piece.width) continue;
    const line = lines.get(Math.round(piece.top));
    lines.set(Math.round(piece.top), { left: Math.min(piece.left, line?.left ?? piece.left), right: Math.max(piece.right, line?.right ?? piece.right) });
  }
  if (lines.size < 2) return;
  // A pixel over: a width that's the longest line's to the last fraction may break it a word sooner.
  block.style.width = `${Math.ceil(Math.max(...[...lines.values()].map((line) => line.right - line.left))) + 1}px`;
}

/**
 * The pill's words, laid out for the face it has: a long answer's lines hugged; the assistant's step and task on one
 * line while the pill has room for both, and `tight` (overlay.css) when it hasn't.
 */
function layWords() {
  const pill = $('voice');
  const [say, step, task, work] = ['voice-say', 'voice-step', 'voice-task', 'voice-work'].map($);
  pill.classList.remove('tight');
  for (const block of [say, step, task]) block.style.width = '';
  if (pill.classList.contains('answer')) return hug(say);
  if (!pill.classList.contains('thinking') || work.scrollWidth <= work.clientWidth) return;
  pill.classList.add('tight');
  hug(step.textContent ? step : task);
}

/**
 * Makes the pill the size of what's in it (the user, 2026-12-10: "the pill should adjust to the text in it not just
 * stay one size throughout"). Coming up, it's that size at once; already up, it glides there (overlay.css), wider or
 * narrower. Until then it only ever grew during a task ("the × beside it is something to aim at"), so after one long
 * step a short one sat in the middle of a pill 500 px wide, and so did his orb alone. The × is still something to aim
 * at: while the pointer's there (`aimed`) the pill gets no smaller.
 */
function fitPill() {
  const pill = $('voice');
  if (pill.hidden) return;
  const size = pillSizeFor($('voice-body').getBoundingClientRect(), pillSize, aimed);
  if (pillSize?.width === size.width && pillSize.height === size.height) return;
  pillSize = size;
  pill.style.width = `${size.width}px`;
  pill.style.height = `${size.height}px`;
  // The hold bar and the toast sit above it, however tall it is.
  document.documentElement.style.setProperty('--voice-height', `${size.height}px`);
  reportPill();
}

function hideVoice() {
  clearTimeout(voiceTimer);
  afterSpeech = null;
  orb.show(null);
  $('voice').hidden = true;
  // Down, it's the size its words left it, and next comes up at the size of its new ones rather than gliding to it.
  $('voice').style.width = $('voice').style.height = '';
  pillSize = null;
  aimed = false;
  // Gone: so is the × beside it.
  if (pillSaid) chrome.runtime.sendMessage({ type: 'jester/pill', display, end: null });
  pillSaid = '';
  document.body.classList.remove('voice-up');
}

/** A frame that says he's been called: his name heard (`called`), or a command begun with the shortcut or a gesture. */
const calls = (voice) => voice.called === true || (voice.start === true && voice.active === true && !voice.hold);

/**
 * Puts the pill up with one face — listening, thinking, speaking or an
 * answer — and re-arms its timeout. `held`: listening with no mic frames
 * coming, as when he's waiting for what's said to him; the orb shows it.
 */
function showVoice(face, ms, { held = false } = {}) {
  if ($('voice').hidden) fitToScreen();
  $('voice').className = `voice ${face}${held ? ' held' : ''}${aimed ? ' aimed' : ''}`;
  const mood = face;
  orb.show(ORB_STATES[mood] || null);
  const working = mood === 'thinking' && !!($('voice-task').textContent || $('voice-step').textContent);
  $('voice-label').textContent = working ? '' : LABELS[mood] || '';
  layWords();
  $('voice').hidden = false;
  document.body.classList.add('voice-up');
  clearTimeout(voiceTimer);
  voiceTimer = setTimeout(hideVoice, ms);
  fitPill();
}

function answer(text, ok) {
  $('voice-say').textContent = String(text || '');
  showVoice(ok ? 'answer' : 'answer bad', ok ? VOICE_ANSWER_MS.ok : VOICE_ANSWER_MS.bad);
}

/** Which face the pill shows now, if it's up. */
function face() {
  const pill = $('voice');
  return pill.hidden ? '' : ['speaking', 'listening', 'thinking', 'answer'].find((name) => pill.classList.contains(name)) || '';
}

/** The assistant's work is over, and was said rather than shown: its pill goes, and so does one waiting behind his speech. */
function taskOver() {
  if (afterSpeech?.phase === 'thinking') afterSpeech = null;
  if (face() === 'thinking') hideVoice();
}

/** Jester talking: {ms?} starts it or keeps it up, {done:true} ends it, and what waited takes over. */
function speak({ done = false, ms = VOICE_SPEAKING_MS, text = '' }) {
  if (!done) {
    // What he's saying sets the orb's mood (orb-mood.js).
    if (text) orb.say(text);
    return showVoice('speaking', ms);
  }
  if (face() !== 'speaking') return;
  const next = afterSpeech;
  afterSpeech = null;
  $('voice').classList.remove('speaking');
  orb.show(null);
  if (next) drawVoice(next);
  else hideVoice();
}

/**
 * The engine's voice frames — the mic's levels, what has been heard — and the
 * main process's: the assistant at work and how a command went (as in
 * content.js). The assistant's questions have a window of their own
 * (src/main/approval.js), which takes clicks; this one never does.
 */
function drawVoice(voice) {
  const showing = face();
  if (voice.phase === 'speaking') return speak(voice);
  if (voice.phase === 'thinking' && voice.done) return taskOver();
  if (showing === 'speaking') {
    // Only the end of speech, or a deliberate new command, takes the pill from him.
    if (voice.phase === 'thinking' || voice.phase === 'answer' || voice.hold) afterSpeech = voice;
    else if (voice.active === false || voice.start) afterSpeech = null;
    if (!voice.start || voice.hold) return;
  }
  if (voice.mic?.detail && ['error', 'no-permission'].includes(voice.mic.state)) return answer(voice.mic.detail, false);
  if (voice.phase === 'answer') return answer(voice.text, voice.ok !== false);
  // The assistant at work: what it's doing ("stop" ends it).
  if (voice.phase === 'thinking') {
    $('voice-task').textContent = voice.task || '';
    $('voice-step').textContent = voice.step || '';
    return showVoice('thinking', VOICE_THINKING_MS);
  }
  if (voice.transcript?.text) {
    const text = voice.transcript.text;
    $('voice-heard').textContent = text.length > HEARD_CHARS ? `…${text.slice(-HEARD_CHARS)}` : text;
  }
  // A transcript-only frame says nothing about whether the pill should be up.
  if (voice.active === undefined) return;
  if (!voice.active) return hideVoice();
  // The assistant at work keeps the pill, unless a new command is starting.
  if (showing === 'thinking' && !voice.start) return;
  if (voice.start) $('voice-heard').textContent = '';
  // `hold`: Jester waiting for more, with no mic frames to keep the pill up.
  // The engine's mic levels move the orb when the always-on mic's tone isn't coming.
  if (Array.isArray(voice.levels)) orb.levels(voice.levels);
  showVoice('listening', voice.hold || VOICE_IDLE_MS, { held: !!voice.hold });
}

/**
 * One of the assistant's marks, in this overlay's own coordinates (src/main/overlay.js marks): an outline on a
 * control, numbered in show mode, with its words beside it, below it where there's room and above where there isn't.
 * `hidden` takes it down. Drawn again by id, it moves and changes as it's told.
 */
function drawMark(message) {
  const id = `mark-${String(message.id || '').replace(/[^\w-]/g, '')}`;
  let mark = document.getElementById(id);
  if (message.hidden) {
    mark?.remove();
    return;
  }
  if (!mark) {
    mark = document.createElement('div');
    mark.id = id;
    mark.className = 'mark';
    mark.innerHTML = '<span class="badge"></span><span class="words"></span>';
    $('marks').append(mark);
  }
  const pad = 4;
  mark.dataset.tone = message.tone || 'show';
  // Placed by left and top: a transform's move would be scaled by its animation's `scale` (CSS applies that after it).
  mark.style.left = `${message.x - pad}px`;
  mark.style.top = `${message.y - pad}px`;
  mark.style.width = `${message.w + pad * 2}px`;
  mark.style.height = `${message.h + pad * 2}px`;
  const badge = mark.querySelector('.badge');
  badge.textContent = message.step ? String(message.step) : '';
  badge.hidden = !message.step;
  const words = mark.querySelector('.words');
  // Its words are kept when it's only redrawn dimmed (a show's earlier point): the number is enough then.
  if (typeof message.label === 'string' && message.label) words.textContent = message.label;
  words.hidden = message.tone === 'done' || !words.textContent;
  mark.classList.toggle('above', message.y + message.h + 72 > window.innerHeight);
  // Kept on screen: words near the right edge go left of the box's start instead of off it.
  words.style.left = `${Math.min(0, window.innerWidth - 16 - Math.min(360, window.innerWidth * 0.6) - (message.x - pad))}px`;
}

function ripple(message) {
  const ring = $('ripple');
  // By left and top, not a transform: its animation's `scale` would scale a transform's move too, and the ring
  // landed further from the corner of the screen the further the click was from it.
  ring.style.left = `${message.x}px`;
  ring.style.top = `${message.y}px`;
  // A task's click (src/main/overlay.js marks): in the marks' colour, with a dark edge, so it shows on a white page too.
  ring.classList.toggle('task', message.mark === true);
  ring.classList.remove('go');
  void ring.offsetWidth; // restart the animation
  ring.classList.add('go');
}

// What's in the pill changed size without a face being shown (more of what's been heard): the pill follows.
new ResizeObserver(fitPill).observe($('voice-body'));
// The display changed: the pill may have more room for its words, or less, and stands somewhere else.
window.addEventListener('resize', () => {
  if ($('voice').hidden) return;
  layWords();
  fitPill();
  reportPill();
});

chrome.runtime.onMessage.addListener((message) => {
  switch (message?.type) {
    case 'jester/overlay-cursor':
      drawCursor(message);
      break;
    case 'jester/overlay-outline':
      drawOutline(message);
      break;
    case 'jester/overlay-ripple':
      ripple(message);
      break;
    case 'jester/overlay-mark':
      drawMark(message);
      break;
    case 'jester/overlay-active':
      active = message.display === display;
      showHud = message.showHud !== false;
      if (!active || !showHud) hideHud();
      break;
    case 'jester/telemetry':
      if (active && showHud) drawHud(message.telemetry);
      break;
    case 'jester/overlay-toast':
      toast(message.text, message.tone, message.detail);
      break;
    case MSG.VOICE:
      if (hiddenUntilCalled) {
        if (!calls(message.voice || {})) break;
        hiddenUntilCalled = false;
      }
      // An ending reaches a display the pointer has left, or its pill would stay up.
      if (active || message.voice?.done) drawVoice(message.voice || {});
      break;
    // The × beside the pill, clicked: it goes, from every display, until he's called.
    case 'jester/pill-hide':
      hiddenUntilCalled = true;
      hideVoice();
      break;
    // The pointer's come to the pill or the × beside it, or left them (stop-button.js): left, the pill fits its words again.
    case 'jester/pill-aim':
      aimed = message.on === true && !$('voice').hidden;
      $('voice').classList.toggle('aimed', aimed);
      if (!aimed) fitPill();
      break;
    // The tone of the voice (src/voice/tone.js), for the orb while he listens or speaks.
    case 'jester/tone':
      if (active) orb.hear(message.tone);
      break;
    default:
      break;
  }
});

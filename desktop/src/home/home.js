/**
 * Jester's one window. Its middle screen is him: the orb shows what he's doing,
 * from the same frames as the pill, so the two never disagree, and the chat
 * going on scrolls under it, from his conversation log (main.js sends it as it
 * changes). Type to him there, or let him listen. Chats, to the left, are the
 * conversations that are over, for a week, to read again or carry on; Settings,
 * to the right, is everything else. Each slides in from its button's side.
 */

import { ENGINE, MSG } from '../ext/src/common/constants.js';
import { chatElements, createChats, dividerElement, lineElement } from './chats.js';
import { createOrb, ORB_STATES } from './orb.js';
import { backOf, createScreens } from './screens.js';
import { MAC_PAGES, MAC_PARTS } from './places.js';
import { createTasksPanel } from './tasks.js';
import { cardElement, refreshBriefingCards, refreshCards, shelfOf, tookAsking, tookOffers, watchCards } from './cards.js';
import { onRender, save, showing, startSettings, state } from './settings.js';
import { renderResearchState } from './research.js';
import { fitBox, putInBox, typingBox } from './typing.js';
import { mountControls } from '../controls/controls.js';
import { startInstall } from './install.js';
import { createOthers } from './others.js';
import { composeUnsaved } from './compose-box.js';
import { closeGallery, watchGallery } from './gallery.js';
import { onPhone } from './toasts.js';
import { createDevicesPage } from './devices-page.js';
import { createPhone, PHONE_ORB_PX } from './phone.js';
import { createToneTracker, spectrumOf } from '../voice/tone.js';

const $ = (id) => document.getElementById(id);
document.documentElement.dataset.platform = /^Win/i.test(navigator.platform) ? 'win' : 'mac';

/** He ends his own thinking; this only catches a task that died. */
const THINKING_MS = 90000;
/** How long the light says it was your voice. */
const MATCHED_MS = 2500;
/** Typing says so this often at most: his model, loading meanwhile, stays loaded a while (conversation.js). */
const TYPING_MS = 30000;
/** How long a word under the orb stays: the answer to a spoken command, or that a chat's in Chats now. */
const NOTE_MS = 6000;
/** The orb's size when the window has room for it. */
const ORB_PX = 220;
/** A dot of light, the orb spreading out of it, then everything else. */
const INTRO_MS = 1800;
/** main.js says when the window's on screen (jester/home-shown); should it never, the intro plays after this. */
const INTRO_WAIT_MS = 1500;
/**
 * The library's designs (thinking and speaking; resting and listening are the
 * orb's own) are tuned at 64 px; this big, they want about twice the dots, and
 * thinking's a little larger. Picked by eye from renders.
 */
const ORB_TUNE = {
  thinking: { dots: 2, dotSize: 1.2 },
  speaking: { dots: 2, dotSize: 1.08 }
};

let moodTimer = null;
let matchedTimer = null;
let matched = false;
let typedAt = -Infinity;
/** The chat going on, as drawn: its id and how many of its lines. */
let chat = { id: '', lines: [] };
let drawnId = '';
let drawnCount = 0;
/** What's being said, before it's done (push to talk). */
let heardNow = '';
/** A word under the orb for a while. */
let note = '';
let noteTimer = null;
let introTimer = null;
let research = null;

function drawResearch(next) {
  research = next || null;
  renderResearchState($('research-progress'), research);
  document.body.classList.toggle('researching', research?.active === true);
  // On a phone, a pill at the top that stays while it goes (phone.js), rather than the strip.
  phone.research(research);
  if (research?.active) mood('thinking', THINKING_MS);
  else drawPending();
}

// ——— The orb ———

// On a phone it's in its corner over the box (phone.js), one size.
const orbSize = () => (document.documentElement.classList.contains('phone') ? PHONE_ORB_PX : Math.max(120, Math.min(ORB_PX, Math.floor(innerHeight * 0.3))));
const orb = createOrb($('orb'), {
  size: orbSize(),
  color: getComputedStyle(document.documentElement).getPropertyValue('--orb'),
  tune: ORB_TUNE
});

/**
 * His screen as a phone's (phone.js, phone.css): the reply big at the top, a row of cards under it, the orb in the
 * corner as the mic. Nothing at all on the Mac's windows, where every one of these calls does nothing.
 */
const phone = createPhone({ orb, go: (screen) => screens.go(screen), current: () => screens.current, state, onRender });

/**
 * His website: the listening orb moves with this device's own mic (web/shim.js micAnalyser), about 30 times a
 * second, as the voice page's tone moves it in his app on a Mac (voice/tone.js). His server has no voice page to
 * send it, so on a phone the orb never moved with the user's voice while he listened (the user, 2026-12-07).
 * Nothing's read at rest, or where the shim's mic isn't the one he hears through (the Mac's own window).
 */
const TONE_MS = 33;
let toneTimer = 0;
let toneTracker = null;
let toneBuffers = null;
/** The frame made from the mic's last piece, and which piece it was (the analyser's stand-in). */
let pieceFrame = null;
let pieceAt = 0;
/** What this listen found, said once to his server's log: where the tone came from, and the loudest it was. */
let toneFound = null;
const TONE_SAY_MS = 2500;
function micTone() {
  const web = globalThis.jesterWeb;
  toneTracker ||= createToneTracker();
  let frame = null;
  let from = '';
  const analyser = web?.micAnalyser?.();
  if (analyser) {
    if (toneBuffers?.time.length !== analyser.fftSize) toneBuffers = { time: new Float32Array(analyser.fftSize), freq: new Float32Array(analyser.frequencyBinCount) };
    analyser.getFloatTimeDomainData(toneBuffers.time);
    // An analyser handing back exact nothing (an iPhone's, maybe) while the mic's sound comes: that sound instead.
    if (toneBuffers.time.some((v) => v !== 0)) {
      analyser.getFloatFrequencyData(toneBuffers.freq);
      frame = toneTracker.frame(toneBuffers.time, toneBuffers.freq, analyser.context.sampleRate, analyser.fftSize);
      from = 'analyser';
    }
  }
  if (!frame) {
    const piece = web?.micSamples?.();
    if (piece && piece.at !== pieceAt) {
      pieceAt = piece.at;
      const time = piece.samples.subarray(Math.max(0, piece.samples.length - 1024));
      pieceFrame = time.length === 1024 ? toneTracker.frame(time, spectrumOf(time), piece.rate, 1024) : null;
    }
    if (piece) {
      frame = pieceFrame;
      from = 'samples';
    }
  }
  if (toneFound && !toneFound.said) {
    if (frame) {
      toneFound.from.add(from);
      toneFound.loudest = Math.max(toneFound.loudest, frame.db);
    }
    if (analyser) toneFound.analysed = true;
    if (performance.now() - toneFound.at > TONE_SAY_MS) sayTone();
  }
  if (frame) orb.hear({ from: 'mic', ...frame });
}
/** Said once a listen: where its tone came from and how loud, or why there was none. */
function sayTone() {
  if (!toneFound || toneFound.said) return;
  toneFound.said = true;
  const seconds = ((performance.now() - toneFound.at) / 1000).toFixed(1);
  globalThis.jesterWeb?.orbSays?.(toneFound.from.size ? `following the mic (${[...toneFound.from].join(', ')}), loudest ${Math.round(toneFound.loudest)} dB, ${seconds} s` : `nothing to follow for ${seconds} s: ${toneFound.analysed ? 'the analyser and the mic’s samples are silent' : 'no mic sound here'}`);
}
/**
 * His website in his window on a Mac (its preload, preload/cloud.cjs): the Mac's voice page has the mic and plays his
 * voice, and the tone of both comes from there, as it does to the Mac's own pages ('jester/tone'). This page's mic
 * isn't his ears there, so it isn't read.
 */
const macTone = globalThis.jesterMacTone;
macTone?.on?.((tone) => {
  if (tone && typeof tone === 'object') orb.hear(tone);
});
function followMic(on) {
  if (macTone) return;
  if (on && !toneTimer && globalThis.jesterWeb?.micAnalyser) {
    toneFound = { at: performance.now(), from: new Set(), loudest: -Infinity, said: false };
    toneTimer = setInterval(micTone, TONE_MS);
  } else if (!on && toneTimer) {
    clearInterval(toneTimer);
    toneTimer = 0;
    sayTone();
  }
}

/** `waiting`: listening only in case they say more, nobody talking yet (gallery.js: a video plays on through it). */
function mood(next, ms = 0, { waiting = false } = {}) {
  clearTimeout(moodTimer);
  if (waiting) document.body.dataset.waiting = '1';
  else delete document.body.dataset.waiting;
  document.body.dataset.state = next;
  orb.show(ORB_STATES[next]);
  followMic(next === 'listening');
  if (ms) moodTimer = setTimeout(() => mood('resting'), ms);
  drawPending();
}

/**
 * The window opens on a dot of light that the orb spreads out of; what's around the orb comes in after. It plays
 * once the window's on screen: `now`, it's being shown already.
 */
function intro({ now = false } = {}) {
  document.body.classList.add('opening');
  orb.intro({ ms: INTRO_MS, onReveal: () => document.body.classList.remove('opening') });
  clearTimeout(introTimer);
  if (now) orb.play();
  else introTimer = setTimeout(() => orb.play(), INTRO_WAIT_MS);
}

// ——— The chat going on ———

const nearEnd = (box) => box.scrollHeight - box.scrollTop - box.clientHeight < 80;

/** He's thinking about what you said: three dots where his words will go. */
function drawPending() {
  const lines = $('live-lines');
  const waiting = !research?.active && document.body.dataset.state === 'thinking' && chat.lines.at(-1)?.who === 'you';
  const pending = lines.querySelector('.pending');
  if (waiting && !pending) {
    const dots = document.createElement('li');
    dots.className = 'line jester pending';
    dots.setAttribute('aria-label', 'Jester is thinking');
    dots.append(document.createElement('i'), document.createElement('i'), document.createElement('i'));
    lines.append(dots);
    // Right after what the user said, which they've just seen: however long that was, the dots are in view.
    $('live').scrollTo({ top: $('live').scrollHeight, behavior: 'smooth' });
  } else if (!waiting && pending) pending.remove();
}

/** What's being said, before it's done: a bubble of its own at the end. */
function drawNow() {
  const lines = $('live-lines');
  let now = lines.querySelector('.now');
  if (!heardNow || !chat.lines.length) {
    now?.remove();
    drawHint();
    return;
  }
  if (!now) {
    now = lineElement({ who: 'you', text: '' });
    now.classList.add('now');
    lines.append(now);
  }
  now.textContent = heardNow;
  $('live').scrollTop = $('live').scrollHeight;
}

/**
 * The chat going on, from main: lines are only ever added to one, so those new are added to what's drawn; another
 * chat (one over, a new one, one picked up) is drawn afresh.
 */
function drawChat(next, { forgotten = false } = {}) {
  const was = chat.lines.length;
  const lines = Array.isArray(next?.lines) ? next.lines : [];
  // A chat with something the user said is kept in Chats when it's over; one of only his lines isn't. Not counting
  // what a new subject carried into the next chat: the line that opened it.
  const carried = new Set(lines.map((line) => `${line.at}|${line.who}|${line.text}`));
  const kept = chat.lines.some((line) => line.who === 'you' && String(line.text ?? '').trim() && !carried.has(`${line.at}|${line.who}|${line.text}`));
  chat = { id: String(next?.id || ''), lines };
  const box = $('live');
  const end = nearEnd(box);
  if (chat.id !== drawnId || chat.lines.length < drawnCount) {
    // A new subject: what was going on is over, with this the next chat's first line. Not a chat picked up.
    const split = was && kept && !forgotten && chat.lines.length && !chat.lines[0].earlier;
    $('live-lines').classList.add('static');
    $('live-lines').replaceChildren(...(split ? [dividerElement('The chat before is in Chats now')] : []), ...chatElements(chat.lines));
    requestAnimationFrame(() => $('live-lines').classList.remove('static'));
    box.scrollTop = box.scrollHeight;
  } else {
    const fresh = chat.lines.slice(drawnCount);
    const lines = $('live-lines');
    lines.querySelector('.pending')?.remove();
    lines.querySelector('.now')?.remove();
    fresh.forEach((line, index) => {
      if (chat.lines[drawnCount + index - 1]?.earlier && !line.earlier) lines.append(dividerElement('Picked up'));
      lines.append(lineElement(line));
    });
    if (end || fresh.some((line) => line.who === 'you')) box.scrollTo({ top: box.scrollHeight, behavior: 'smooth' });
  }
  drawnId = chat.id;
  drawnCount = chat.lines.length;
  if (chat.lines.length) heardNow = '';
  // A chat that's just ended is in Chats now: the orb settles back, and says so. Forgotten, or never kept, it isn't.
  if (was && kept && !chat.lines.length && !forgotten) say('That chat is in Chats now.');
  document.body.classList.toggle('chatting', chat.lines.length > 0);
  drawPending();
  drawHint();
  phone.chat(chat);
}

// ——— What he's listening for, and the words under the orb ———

/** A word at the end of the chat going on, for a moment: what a command said aloud did. */
function flash(text) {
  // On a phone, a note at the top (toasts.js).
  if (phone.note(text)) return;
  const note = dividerElement(text);
  note.classList.add('note');
  $('live-lines').append(note);
  $('live').scrollTo({ top: $('live').scrollHeight, behavior: 'smooth' });
  setTimeout(() => note.remove(), NOTE_MS);
}

function say(text) {
  if (phone.note(text)) return;
  note = text;
  clearTimeout(noteTimer);
  noteTimer = setTimeout(() => {
    note = '';
    drawHint();
  }, NOTE_MS);
  drawHint();
}

/** Under the orb with no chat going: what's being said, or a word from him, or how to start. */
function drawHint() {
  const { settings, desktop } = state();
  const { listening, problem, wanted } = desktop?.continuous || {};
  const asleep = settings?.enabled && desktop?.engine?.state === ENGINE.SLEEPING;
  $('hint').textContent =
    heardNow && !chat.lines.length
      ? heardNow
      : note ||
        (!settings
          ? ''
          : !settings.enabled
            ? 'Jester is off. You can still type to him.'
            : asleep
              ? 'Asleep. Wake him to talk, or type to him.'
              : listening
                ? 'Say “Jester”, or type to him.'
                : wanted && problem
                  ? problem
                  : phone.on
                    ? 'Tap the orb to talk to him, or swipe up to type.'
                    : 'Not listening. Type to him, or start listening.');
}

/** The light at the top: whose voice he's listening for, or why he isn't. A click opens where that's set. */
function drawLight() {
  const { settings, desktop } = state();
  if (!settings) return;
  const { listening, knowsYou, problem, wanted } = desktop?.continuous || {};
  const asleep = settings.enabled && desktop?.engine?.state === ENGINE.SLEEPING;
  const [text, tone, go] = !settings.enabled
    ? ['Jester is off', '', 'settings/general']
    : asleep
      ? ['Asleep', '', 'settings/general']
      : matched
        ? ['Your voice', 'on', 'settings/assistant']
        : listening
          ? [knowsYou ? 'Listening for you' : 'Listening for anyone', 'on', 'settings/assistant']
          : wanted && problem
            ? ['Can’t listen', 'warn', 'settings/assistant']
            : ['Not listening', '', 'settings/assistant'];
  $('light-text').textContent = text;
  $('light').dataset.tone = tone;
  $('light').dataset.go = go;
  $('light').title = wanted && problem && !listening ? problem : `${text}: its settings`;
}

/** Gestures, Sleep and listening, along the bottom. */
function drawControls() {
  const { settings, desktop } = state();
  if (!settings) return;
  // On his website the hand and the moon are a computer's, thrown from here (the phone as a remote): there with one
  // connected, and saying how it stands.
  const remote = globalThis.jesterWeb ? devicesPage.computer() : null;
  const on = remote ? remote.computer.switches?.enabled !== false : !!settings.enabled;
  const engine = remote ? (remote.computer.engine === 'sleeping' ? ENGINE.SLEEPING : ENGINE.RUNNING) : desktop?.engine?.state;
  $('gestures').hidden = $('sleep').hidden = !!globalThis.jesterWeb && !remote;

  const gestures = on && (remote ? remote.computer.switches?.gestures !== false : settings.gesturesEnabled !== false);
  const hand = $('gestures');
  hand.disabled = !on;
  // The name stays; whether it's on is aria-pressed's to say.
  hand.setAttribute('aria-pressed', String(gestures));
  hand.querySelector('use').setAttribute('href', gestures ? '#i-hand' : '#i-hand-off');
  hand.title = remote ? `Gestures on ${remote.name}: ${gestures ? 'on' : 'off'}` : !on ? 'Gestures: Jester is off' : gestures ? 'Gestures on: click to close the camera' : 'Gestures off: click to watch for them';

  const asleep = on && engine === ENGINE.SLEEPING;
  const canSleep = on && (engine === ENGINE.RUNNING || asleep);
  const moon = $('sleep');
  moon.disabled = !canSleep;
  moon.querySelector('use').setAttribute('href', asleep ? '#i-sun' : '#i-moon');
  moon.setAttribute('aria-label', asleep ? 'Wake Jester' : 'Put Jester to sleep');
  moon.title = asleep ? 'Wake Jester' : canSleep ? 'Sleep: camera and mic off until you wake him' : 'Sleep: needs Jester on and watching for gestures';

  const wanted = !!desktop?.continuous?.wanted;
  const mic = $('listen');
  mic.disabled = desktop?.voice === 'missing';
  mic.setAttribute('aria-pressed', String(wanted));
  mic.querySelector('use').setAttribute('href', wanted ? '#i-mic' : '#i-mic-off');
  mic.title = mic.disabled ? 'Listening needs the speech model: Settings › Controls' : wanted ? 'Stop listening' : 'Start listening for his name';
}

/** What's needed and not there yet (main.js `jester/setup`): as last told. */
let setup = null;
/** How the download of what he hears and speaks with stands (main.js modelsState): told as it goes. */
let modelsNow = null;
const models = () => modelsNow || state().desktop?.models || null;
/** The step of Getting started a download is for, by what's being fetched. */
const stepFetching = () => {
  const id = models()?.fetching?.id;
  return !id ? '' : id === 'kokoro' ? 'ownVoice' : id === 'voice' ? '' : 'hearing';
};

/**
 * What's still needed before he's any use, over the orb, a click from Getting started: a permission macOS hasn't
 * given says which; anything else, how many things are left.
 */
function drawBanner() {
  // As main.js counts them (permission-list.js): not the camera with gestures off, and the microphone with voice on.
  const desktop = state().desktop;
  const missing = (desktop?.permissions || []).filter((item) => (desktop?.missing || []).includes(item.id));
  const left = setup?.left || 0;
  // Linked, with his server out of reach: said first, with the way to the chats kept here.
  if (offline()) {
    $('banner').hidden = false;
    $('banner-text').textContent = 'Jester’s server can’t be reached right now. Your chats are kept on this Mac to read.';
    $('banner-fix').textContent = 'Chats';
    $('banner-fix').dataset.go = 'chats';
    return;
  }
  $('banner-fix').textContent = 'Set up';
  $('banner-fix').dataset.go = 'setup';
  $('banner').hidden = !missing.length && !left;
  // All that's left is a download he's already at: how far it's got, rather than a thing for them to do.
  const fetching = models()?.fetching;
  const onlyHearing = left === 1 && !missing.length && setup?.steps?.some((step) => step.id === 'hearing' && !step.done);
  if (onlyHearing && fetching && stepFetching() === 'hearing') $('banner-text').textContent = fetching.unpacking ? 'Jester’s unpacking what he hears with. You can type to him meanwhile.' : `Jester’s downloading what he hears with: ${fetching.percent}%. You can type to him meanwhile.`;
  else if (missing.length && left <= 1) $('banner-text').textContent = `Jester needs ${missing.map((item) => item.label).join(' and ')} to work.`;
  else if (left) $('banner-text').textContent = `${left} thing${left === 1 ? '' : 's'} left to set up before Jester’s ready.`;
}

/** Getting started: each thing to set up, whether it's done, and the way to where it's done. */
function drawSetup() {
  if (!setup?.steps) return;
  const listening = setup.steps.find((step) => step.id === 'listening')?.done;
  $('setup-words').textContent = !setup.ready
    ? `${setup.left} thing${setup.left === 1 ? '' : 's'} left before he’s ready.`
    : !listening
      ? 'He’s ready, and not listening yet: turn on listening for his name below, or type to him.'
      : setup.more
        ? 'He’s ready: say “Jester”, then what you want. The rest is yours to add when you want it.'
        : 'Everything’s set up.';
  const row = (step) => {
    const item = document.createElement('div');
    item.className = `setup-step${step.done ? ' done' : ''}${step.required ? ' needed' : ''}`;
    const mark = document.createElement('span');
    mark.className = 'mark';
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('class', 'icon-svg');
    const use = document.createElementNS('http://www.w3.org/2000/svg', 'use');
    use.setAttribute('href', '#i-tick');
    svg.append(use);
    mark.append(svg);
    const words = document.createElement('div');
    words.className = 'words';
    const title = document.createElement('span');
    title.className = 'title';
    title.textContent = step.title;
    const why = document.createElement('span');
    why.className = 'why';
    // A download under way says how far it's got, as it goes.
    const live = !step.done && stepFetching() === step.id;
    why.textContent = live ? models().words : step.why;
    words.append(title, why);
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'chip';
    const does = !step.done && !live && (step.act === 'fetch-models' || step.act === 'push-on');
    // The step's own button does it there and then (the download, this device's notifications); any other goes to
    // where it's done.
    if (does && step.act === 'push-on') {
      button.addEventListener('click', async () => {
        button.disabled = true;
        await devicesPage.setPush(true);
        askSetup();
        // Not allowed, or the server didn't take it: said where it's done, in Settings › Devices.
        if (devicesPage.note) screens.go('settings/devices');
      });
    } else if (does) button.addEventListener('click', () => chrome.runtime.sendMessage({ type: 'jester/desktop-models', op: 'fetch' }).then(askSetup, () => undefined));
    else button.dataset.go = step.go;
    const says = step.done ? 'Change' : does ? step.button || 'Download' : live ? 'See' : 'Set up';
    button.textContent = says;
    button.setAttribute('aria-label', `${says}: ${step.title}`);
    item.append(mark, words, button);
    return item;
  };
  const heading = (text) => {
    const h2 = document.createElement('h2');
    h2.textContent = text;
    return h2;
  };
  const needed = setup.steps.filter((step) => step.required);
  const optional = setup.steps.filter((step) => !step.required);
  $('setup-list').replaceChildren(heading('Needed'), ...needed.map(row), heading('When you want them'), ...optional.map(row));
}

/** Asked again whenever something about the computer changes: a permission given, a model saved, a vault chosen. */
let setupAsked = null;
function askSetup() {
  clearTimeout(setupAsked);
  setupAsked = setTimeout(async () => {
    // On his website, the list has this device's notifications in it (setup.js): whether this browser can take them.
    const reply = await chrome.runtime.sendMessage({ type: 'jester/setup', ...(globalThis.jesterWeb ? { pushProblem: devicesPage.problem() } : {}) }).catch(() => null);
    if (!reply?.ok) return;
    setup = reply;
    drawBanner();
    drawSetup();
    const aside = $('sum-setup');
    aside.textContent = reply.ready ? (reply.more ? `${reply.more} to add` : 'All set') : `${reply.left} left`;
    if (reply.ready) delete aside.dataset.tone;
    else aside.dataset.tone = 'warn';
  }, 150);
}

function drawMain() {
  // Whatever changed may have been something he was waiting on to be set up.
  askSetup();
  drawLight();
  drawControls();
  drawBanner();
  drawHint();
}

/** Who was heard: the light says so, for a moment. */
function heard(voice) {
  heardNow = '';
  drawNow();
  if (!voice.matched) return;
  matched = true;
  drawLight();
  clearTimeout(matchedTimer);
  matchedTimer = setTimeout(() => {
    matched = false;
    drawLight();
  }, MATCHED_MS);
}

function drawVoice(voice) {
  // What he's saying sets the speaking orb's mood; the engine's mic levels move the listening one when there's no tone.
  if (voice.phase === 'speaking' && voice.text) orb.say(voice.text);
  if (Array.isArray(voice.levels)) orb.levels(voice.levels);
  if (voice.phase === 'heard') {
    heard(voice);
    mood('thinking', THINKING_MS);
  } else if (voice.phase === 'thinking') mood(voice.done ? 'resting' : 'thinking', voice.done ? 0 : THINKING_MS);
  else if (voice.phase === 'speaking') mood(voice.done ? 'resting' : 'speaking');
  else if (voice.phase === 'answer') {
    // What was being said is done with. A reply written to what was typed is in the chat already; a command said
    // aloud outside the conversation (`command`) isn't: under the orb, or at the end of a chat going on, for a moment.
    heardNow = '';
    drawNow();
    if (voice.command && voice.text) (chat.lines.length ? flash : say)(String(voice.text));
    mood('resting');
  } else if (voice.transcript?.text) {
    heardNow = String(voice.transcript.text);
    drawNow();
    mood('listening', voice.hold);
  } else if (voice.active === false) {
    heardNow = '';
    drawNow();
    mood('resting');
  } else if (voice.active) mood('listening', voice.hold, { waiting: voice.waiting === true && voice.called !== true });
}

// ——— Screens ———

// Picked up, the chat's under the orb, and the box to type in has the focus (screens.js data-autofocus).
const chats = createChats({ go: (screen) => screens.go(screen), onPickedUp: () => screens.go('main') });

// The to-do list, reminders and timers, to the left of the orb beside Chats.
const tasksPanel = createTasksPanel();

let briefingShelfKey = '';
/** Today, as the briefings' `day` is written (briefing-manager.js dayOf). */
const today = () => { const date = new Date(); return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`; };
function drawBriefings(cards = []) {
  refreshBriefingCards(cards, { replace: true });
  // Today's, waiting to be read: yesterday's offer left unanswered isn't news any more. One put off ("later", said
  // or clicked) leaves the shelf until he offers it again: it isn't asking anything meanwhile.
  const waiting = cards.filter((card) => ['offered', 'ready'].includes(card.status) && card.day === today()).slice(0, 3);
  // A phone's shelves are hidden: there a briefing's card comes with his line when it's asked for or read (phone.js).
  const key = JSON.stringify(waiting);
  if (key === briefingShelfKey) return;
  briefingShelfKey = key;
  $('briefing-shelf').hidden = waiting.length === 0;
  $('briefing-shelf').replaceChildren(...waiting.map((card) => cardElement(card)));
}

// What he's offered to do and is waiting on an answer for, as Duet keeps what needs you: one card, a row each, with
// Yes, Not now and No. What's been answered leaves the shelf, "not now" included (said or clicked: until 2026-11-22
// a put-off one stayed, still asking), and stays on the line he offered it on. Offered again, it's back.
let offerShelfKey = '';
function drawOffers(list = []) {
  tookOffers(list);
  // A person's email's reply and steps are on its own card (cards.js mailBlock), with Send and Edit: not here too.
  const waiting = list.filter((offer) => ['open', 'asked'].includes(offer.status) && !String(offer.group || '').startsWith('mail:')).slice(0, 3).map((offer) => offer.id);
  const key = waiting.join(',');
  if (key === offerShelfKey) return;
  offerShelfKey = key;
  $('offer-shelf').hidden = waiting.length === 0;
  $('offer-shelf').replaceChildren(...(waiting.length ? [cardElement({ kind: 'offers', ids: waiting })] : []));
}

// The shelf over the orb: what's in play right now, as cards. Timers running, reminders given and not ticked, and
// those coming up in the next few hours. Drawn again only when what's on it changes: a card keeps itself current.
let shelved = '';
watchCards((list) => {
  const { cards, more } = shelfOf(list, list.now);
  const key = `${cards.map((card) => card.id).join(',')}+${more}`;
  $('shelf').hidden = cards.length === 0;
  if (key === shelved) return;
  shelved = key;
  const parts = cards.map((card) => cardElement(card, { compact: true }));
  if (more) {
    const rest = document.createElement('button');
    rest.type = 'button';
    rest.className = 'chip more';
    rest.dataset.go = 'tasks';
    rest.textContent = `+${more} more`;
    parts.push(rest);
  }
  $('shelf').replaceChildren(...parts);
});
refreshCards();
// A reminder's time passing changes what it says ("overdue") with nothing else happening: looked at each minute.
setInterval(refreshCards, 60_000);

// His website: this page in a browser, or in the Mac's own window when that's linked to the cloud (web/shim.js).
const website = !!globalThis.jesterWeb;
const inMacWindow = !!globalThis.jesterWeb?.macWindow;
/*
 * His website on an iPhone or iPad leaves its address alone. There, an app on the Home Screen counts a change of the
 * address's # (a hash, pushState, and replaceState: WebKit hands all three to Safari as one kind of navigation,
 * WebPageProxy::didSameDocumentNavigationForFrame, read 2026-12-06) as leaving the page: it ends the mic and forgets it
 * was allowed (WebKit bug 215884, still seen there in 2026-10). Each screen opened wrote its name there, so the mic kept
 * for coming back to (web/shim.js keepsMic) was ended, and asked for again (the user, 2026-12-06: "keeps asking me
 * everytime I leave and come back to it for microphone access"). Nothing there reads it back: the Mac's menu bar asks
 * for a screen through the address only in the Mac's own window.
 */
const keepsAddress = website && !inMacWindow && (/\b(?:iPhone|iPad|iPod)\b/.test(navigator.userAgent) || (/\bMacintosh\b/.test(navigator.userAgent) && navigator.maxTouchPoints > 1));

/** Back from what this window shows of the Mac's, when his website's Settings opened it (windows.js): the screen there. */
const opened = new URLSearchParams(location.search);
let backTo = !website && opened.get('from') === 'website' ? opened.get('back') || 'settings' : '';
/** Linked to his server, this Mac's window: only what's the Mac's own, his website's Settings having the rest. */
const linked = () => !website && !!state().desktop?.cloud?.on;
/**
 * Linked, with his server out of reach a while (main.js cloudReachable): his screen and Chats stay in this window, with
 * the chats kept on this Mac to read (chat-sync.js; the user, 2026-12-06: "Readable offline on Mac").
 */
const offline = () => linked() && state().desktop?.cloud?.reachable === false;

/**
 * Linked to his server, one Settings: his website's, in the Mac's window and from the menu bar alike (places.js).
 *
 * This Mac's own window (the app's page, not the website's) shows only what's the Mac's: its own pages (MAC_PAGES),
 * the Mac's rows of pages that are partly its own (MAC_PARTS), and its Getting started. Anything else is his
 * website's, in the window it's in, which comes back where this one is while this one closes (main.js
 * `jester/home-cloud`, windows.js backToCloud); back from where the website sent it is the website's screen it was
 * on. Before 2026-11-19 the orb's screen here took typing that opened the website's window over this one; before
 * 2026-12-05 this window had a Settings list of its own, different from the website's (the user).
 *
 * His website in the Mac's window: a page of the Mac's goes in the address (`#mac/settings/messages`), where the
 * Mac sees it and opens its own (windows.js); the website stays where it is, for coming back to.
 */
/**
 * His website in the Mac's window: a screen of the Mac's asked for in the address, which the Mac sees (windows.js),
 * and the address put back at once to the screen showing here, which is where back from there comes to.
 */
function handToMac(screen) {
  location.replace(`#mac/${screen}`);
  history.replaceState(null, '', `#${screens.current}`);
}

function inCloudWindow(screen) {
  const name = String(screen);
  if (inMacWindow) {
    if (!MAC_PAGES.includes(name)) return false;
    handToMac(name);
    return true;
  }
  if (!linked() || MAC_PAGES.includes(name) || MAC_PARTS.includes(name)) return false;
  if (offline() && ['main', 'chats', 'chat'].includes(name)) return false;
  const to = backTo && name === backOf(screens.current) ? backTo : name;
  chrome.runtime.sendMessage({ type: 'jester/home-cloud', screen: to }).catch(() => undefined);
  return true;
}

const screens = createScreens({
  root: $('screens'),
  elsewhere: inCloudWindow,
  onChange: (screen) => {
    // Over every screen, a video would hide the one that's been gone to.
    closeGallery({ byHand: true });
    // The orb is drawn only while its screen is showing.
    orb.pause(screen !== 'main');
    chrome.runtime.sendMessage({ type: 'jester/home-screen', screen }).catch(() => undefined);
    showing(screen);
    // Back from where something was set up, or come to see what's left: how things stand now, not when last told.
    if (screen === 'main' || screen === 'setup') askSetup();
    chats.shown(screen);
    tasksPanel.shown(screen);
    phone.screen(screen);
    if (screen === 'controls') controls.opened();
    if (!keepsAddress) history.replaceState(null, '', `#${screen}`);
  }
});

// Linked to his server, this Mac's window shows only the Mac's rows of a page that's partly the server's (home.css).
onRender(() => document.body.classList.toggle('linked-mac', linked()));

/**
 * His website: the Mac's own pages (places.js). In a browser, nowhere: nothing on a server can use them. In the Mac's
 * own window, listed as they stand on the Mac (main.js sends that in, as `jester-mac`), and each page that's partly
 * the Mac's has an "On this Mac" row, the names of its Mac rows under it, which opens them there.
 */
let macLines = null;
function drawMacRows() {
  for (const page of MAC_PAGES) {
    const row = document.querySelector(`.index [data-go="${page}"]`);
    if (!row) continue;
    const line = macLines?.[page];
    row.hidden = line?.shown === false;
    sayAside(row, line?.text || 'On this Mac', line?.tone);
  }
  for (const row of document.querySelectorAll('.mac-part')) sayAside(row, macLines?.[row.dataset.mac]?.text || '', macLines?.[row.dataset.mac]?.tone);
}
function sayAside(row, text, tone) {
  const side = row.querySelector('.aside');
  if (!side) return;
  side.textContent = text;
  if (tone) side.dataset.tone = tone;
  else delete side.dataset.tone;
}
function macPartRow(part) {
  const section = document.querySelector(`[data-screen="${part}"]`);
  const scroll = section?.querySelector('.scroll');
  const names = [...(section?.querySelectorAll('.computer-only strong') || [])].map((el) => el.textContent.trim()).filter(Boolean);
  if (!scroll || (part !== 'setup' && !names.length)) return;
  const row = document.createElement('button');
  row.type = 'button';
  row.className = 'row go mac-part';
  row.dataset.mac = part;
  const words = document.createElement('span');
  const title = document.createElement('strong');
  title.textContent = 'On this Mac';
  const under = document.createElement('small');
  under.textContent = part === 'setup' ? 'Its own steps: what macOS allows, and what it watches and listens with.' : names.join(', ');
  words.append(title, under);
  const side = document.createElement('span');
  side.className = 'aside';
  const chev = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  chev.setAttribute('class', 'chev');
  const use = document.createElementNS('http://www.w3.org/2000/svg', 'use');
  use.setAttribute('href', '#i-forward');
  chev.append(use);
  row.append(words, side, chev);
  row.addEventListener('click', () => handToMac(part));
  const cards = document.createElement('div');
  cards.className = 'cards';
  cards.append(row);
  scroll.prepend(cards);
}
if (website && !inMacWindow) for (const page of MAC_PAGES) document.querySelector(`.index [data-go="${page}"]`)?.classList.add('not-here');
if (inMacWindow) {
  for (const part of MAC_PARTS) macPartRow(part);
  addEventListener('jester-mac', (event) => {
    macLines = event.detail && typeof event.detail === 'object' ? event.detail : null;
    drawMacRows();
  });
  onRender(drawMacRows);
  drawMacRows();
}

// Controls (src/controls/), on its screen: the user's scripts. On his website it's the Mac's scripts, through the
// cloud link: choosing a folder there opens a dialog on the Mac, so it's offered only in the Mac's own window.
const controls = mountControls($('controls-host'), {
  active: () => screens.current === 'controls',
  leave: () => screens.go('main'),
  onMac: !website || inMacWindow,
  canDrop: !!globalThis.jesterFiles
});
// His website: Settings › Devices, and the computer whose switches the hand and the moon throw from here.
// Its notifications turned on or off change Getting started too (setup.js: this device's alerts).
const devicesPage = createDevicesPage({ onChange: () => (drawControls(), askSetup()) });
if (website) devicesPage.load();
// His website: the banner for a chat going on on another device.
const others = createOthers({
  onChat: (chat, reply) => {
    closeGallery({ byHand: true });
    drawChat(chat);
    tookLive(reply);
  }
});
// His website only: Settings' card for putting him on a Home Screen.
startInstall();
// Asked for from elsewhere (the Mac's menu bar, "open controls", for his website in the Mac's window): a screen's
// name put in the address, which always holds the one showing.
addEventListener('hashchange', () => {
  const asked = decodeURIComponent(location.hash.slice(1));
  if (asked && asked !== screens.current) screens.go(asked === 'chat' ? 'chats' : asked);
});

document.addEventListener('click', (event) => {
  const target = event.target.closest?.('[data-go]');
  if (target && !target.disabled) screens.go(target.dataset.go);
});

window.addEventListener('keydown', (event) => {
  const command = event.metaKey || event.ctrlKey;
  // ⌘, is Settings, as in any Mac app; ⌘[ and Esc go back.
  if (command && event.key === ',') {
    event.preventDefault();
    screens.go('settings');
  } else if (command && event.key === '[') {
    event.preventDefault();
    screens.back();
  } else if (event.key === 'Escape' && !event.defaultPrevented) {
    if (screens.current !== 'main') screens.back();
    else if (document.activeElement === $('text') && $('text').value) {
      $('text').value = '';
      $('type').classList.remove('filled');
      fitBox($('type'));
    }
  } else if (screens.current === 'main' && !command && !event.altKey && event.key.length === 1 && event.key !== ' ' && !event.target.closest?.('input, select, textarea, [contenteditable]')) {
    // On his screen, typing anywhere is typing to him.
    $('text').focus();
  }
});

// ——— Talking to him ———

$('type').addEventListener('submit', (event) => {
  event.preventDefault();
  const text = $('text').value.trim();
  if (!text) return;
  $('text').value = '';
  $('type').classList.remove('filled');
  // Turned away (this Mac linked to his server, and the server out of reach): the words go back in the box, with
  // why. Until 2026-12-10 the box was emptied, the refusal never read, and what was typed was gone with nothing
  // said. No answer at all is his website waiting on its socket: what was typed is sent when it's back.
  Promise.resolve(chrome.runtime.sendMessage({ type: 'jester/talk-type', text }))
    .then((reply) => {
      if (reply?.ok !== false) return;
      if (!$('text').value.trim()) putInBox($('type'), text);
      say(String(reply.error || 'I couldn’t take that just now. Try it again in a moment.'));
    })
    .catch(() => undefined);
});
// His boxes (typing.js): Return sends; Shift-Return, pasted lines and "now this:" make a tall one. The tasks box
// (#task-add) is a .type too, with an input: Return there adds the task, as it always has.
for (const form of document.querySelectorAll('.type')) typingBox(form);
// A box sized for words that no longer fit as they did: the window's narrower now.
window.addEventListener('resize', () => document.querySelectorAll('.type').forEach(fitBox));
// On his screen, pasting anywhere is pasting to him, as typing anywhere is (a passage copied from a document, say).
document.addEventListener('paste', (event) => {
  if (screens.current !== 'main' || event.target.closest?.('input, select, textarea, [contenteditable]')) return;
  const text = event.clipboardData?.getData('text/plain');
  if (!text) return;
  event.preventDefault();
  putInBox($('type'), text);
});
// Typing to him, here or to carry a chat on: his model loads meanwhile, rather than after Return.
for (const form of document.querySelectorAll('.type')) {
  const box = form.querySelector('textarea, input');
  form.addEventListener('input', () => {
    fitBox(form);
    form.classList.toggle('filled', !!box.value.trim());
    if (Date.now() - typedAt < TYPING_MS) return;
    typedAt = Date.now();
    chrome.runtime.sendMessage({ type: 'jester/talk-typing' });
  });
}
$('listen').addEventListener('click', () => chrome.runtime.sendMessage({ type: 'jester/talk-listen', on: !state().desktop?.continuous?.wanted }));
// His orb, clicked in his window on a computer (the user, 2026-12-08: clicking the orb toggles listening): he listens
// now, no name needed; listening, he stops, and what was being said is answered (main.js orbTapped). On a phone the
// orb's in its dock, which does the same (phone.js). This page as a Mac's window in the cloud hears through the Mac,
// which claims him itself (web/shim.js): only a browser's claims him here.
$('orb').addEventListener('click', async () => {
  if (phone.on) return;
  if (!globalThis.jesterWeb?.macWindow) globalThis.jesterWeb?.claim?.();
  const reply = await chrome.runtime.sendMessage({ type: 'jester/talk-now' }).catch(() => null);
  if (reply && reply.ok === false) say(String(reply.error || 'He can’t listen right now.'));
});
/** Its title says what a click does now: "Click to stop" while it's listening. */
function titleOrb() {
  if (phone.on) return;
  const listening = document.body.dataset.state === 'listening';
  $('orb').title = listening ? 'Click to stop him listening' : 'Click to talk to him';
  $('orb').setAttribute('aria-label', listening ? 'Stop Jester listening' : 'Talk to Jester');
}
new MutationObserver(titleOrb).observe(document.body, { attributes: true, attributeFilter: ['data-state'] });
titleOrb();
// A button, to the keyboard and to VoiceOver as well, on a computer. (On a phone its dock is the button.)
if (!phone.on) {
  const orbButton = $('orb');
  orbButton.removeAttribute('aria-hidden');
  orbButton.setAttribute('role', 'button');
  orbButton.tabIndex = 0;
  orbButton.addEventListener('keydown', (event) => {
    if (event.key !== 'Enter' && event.key !== ' ') return;
    event.preventDefault();
    orbButton.click();
  });
}
/** A computer's switch thrown from here that it didn't take: said here, where the button is (its reason was shown only in Settings › Devices). */
const saidIfRefused = (thrown) => Promise.resolve(thrown).then((done) => void (done?.why && say(done.why))).catch(() => undefined);
$('gestures').addEventListener('click', () => {
  const remote = globalThis.jesterWeb ? devicesPage.computer() : null;
  if (remote) return saidIfRefused(devicesPage.throwSwitch(remote.id, { gestures: remote.computer.switches?.gestures === false }));
  return save({ gesturesEnabled: state().settings?.gesturesEnabled === false });
});
$('sleep').addEventListener('click', () => {
  const remote = globalThis.jesterWeb ? devicesPage.computer() : null;
  if (remote) return saidIfRefused(devicesPage.throwSwitch(remote.id, { sleep: remote.computer.engine !== 'sleeping' }));
  return chrome.runtime.sendMessage({ type: 'jester/desktop-sleep', on: state().desktop?.engine?.state !== ENGINE.SLEEPING });
});
// The banner's button goes to Getting started (its data-go), where what's needed is listed.
askSetup();

// Pictures and videos, opened and played when he's asked to ("play the second one").
watchGallery();

chrome.runtime.onMessage.addListener((message) => {
  switch (message?.type) {
    case MSG.VOICE:
      drawVoice(message.voice || {});
      break;
    // The tone of the voice (src/voice/tone.js), for the orb while he listens or speaks.
    case 'jester/tone':
      orb.hear(message.tone);
      break;
    case 'jester/chat':
      drawChat(message.chat, { forgotten: message.forgotten === true });
      // It's at the top of Chats too, while it goes on.
      chats.going(screens.current);
      break;
    // A download's progress: the banner and Getting started say how far it's got.
    case 'jester/desktop-models':
      modelsNow = message.models;
      drawBanner();
      drawSetup();
      break;
    // His website: where he's open changed, or what a computer's doing.
    case 'jester/devices-changed':
      devicesPage.load();
      break;
    // His website: the chats going on on other devices changed.
    case 'jester/chats-live':
      others.draw(message);
      break;
    case 'jester/research-state':
      drawResearch(message.research);
      break;
    case 'jester/chats-changed':
      chats.changed(screens.current);
      break;
    case 'jester/tasks-changed':
      phone.tasks(message);
      refreshCards();
      break;
    // A slow tool of his starting, done or not (main.js: around each in the conversation, and the assistant's tasks).
    case 'jester/work':
      phone.work(message.work);
      break;
    // A question waiting on their OK, or null once it's answered: its cards say so (cards.js).
    case 'jester/asking':
      tookAsking(message.asking);
      // On a computer a question, or an email to look over, is only in the chat, under a video that's up. (On the phone
      // a note comes up over it.)
      if (message.asking?.id && !onPhone()) closeGallery({ byHand: true });
      phone.asking(message.asking);
      break;
    case 'jester/briefings-changed':
      drawBriefings(message.cards);
      break;
    case 'jester/offers-changed':
      drawOffers(message.offers);
      break;
    // Opened again from the menu bar or the Dock: to the screen asked for, with the intro if it wasn't on screen.
    case 'jester/home-go':
      if (!website) backTo = message.from === 'website' ? message.back || 'settings' : '';
      screens.go(message.screen, { instant: !!message.intro });
      if (message.intro && message.screen === 'main') intro({ now: true });
      break;
    // On screen now: the intro can play.
    case 'jester/home-shown':
      clearTimeout(introTimer);
      orb.play();
      break;
    default:
      break;
  }
});

// The whole state came again: it has the download's latest, and the one told in passing is done with.
onRender(() => (modelsNow = null));
onRender(drawMain);
onRender(({ desktop }) => {
  if (desktop && Object.hasOwn(desktop, 'research')) drawResearch(desktop.research);
});
// Not while the phone's opening has it big in the middle (phone.js intro): it's sized when it lands.
addEventListener('resize', () => document.querySelector('.orb-intro') || orb.resize(orbSize()));

// Where it opens: the orb, with its intro, unless the menu bar asked for Settings. A chat needs picking from Chats.
// Started again with him (web/shim.js): where it was, with no opening over it. In Settings, that's where the button says
// how it went; a chat being read is opened again, as far down as it was.
const again = globalThis.jesterWeb?.restarted || null;
const wasOn = again?.screen && again.screen !== 'main' && document.querySelector(`[data-screen="${CSS.escape(again.screen)}"]`) ? again.screen : '';
const asked = decodeURIComponent(location.hash.slice(1)) || wasOn || 'main';
const first = asked === 'chat' ? 'chats' : asked;
// On a phone, its own opening: the orb big in the middle, coming down into its place (phone.js).
if (first === 'main') phone.intro() || intro();
else {
  document.body.classList.remove('opening');
  screens.go(first, { instant: true });
  if (asked === wasOn && asked === 'chat' && again.chat?.id) chats.open(again.chat.id, { at: again.chat.at }).catch(() => undefined);
}
showing(screens.current);
// Something done outside his window (the models downloaded in a terminal, Ollama started) shows when they come back.
window.addEventListener('focus', askSetup);

// The window may have been shown before this page was listening for jester/home-shown: if so, the intro plays now.
chrome.runtime
  .sendMessage({ type: 'jester/home-screen', screen: screens.current })
  .then((reply) => {
    if (!reply?.shown) return;
    clearTimeout(introTimer);
    orb.play();
  })
  .catch(() => undefined);
mood(document.body.dataset.state);
/** What's going on in the chat shown, as his server says with it (jester/chats): a question waiting, what he's doing. */
function tookLive(reply) {
  if (!reply || !Object.hasOwn(reply, 'asking')) return;
  tookAsking(reply.asking);
  phone.live({ asking: reply.asking, working: reply.working });
}
function askCurrent() {
  return chrome.runtime.sendMessage({ type: 'jester/chats', op: 'current' }).then((reply) => {
    if (reply?.chat) drawChat(reply.chat);
    tookLive(reply);
    others.draw(reply || {});
  });
}
askCurrent();
// His website, back in touch with his server (the phone put away and back, say): what it missed meanwhile is asked
// for again, so a "done" or an answer that went while it wasn't listening doesn't leave a card or a pill up.
if (website) {
  let wasOff = false;
  new MutationObserver(() => {
    const server = document.documentElement.dataset.server;
    if (server === 'off') {
      wasOff = true;
      // Whatever he was in the middle of here, its end won't reach this page: his voice has stopped with the line
      // (web/shim.js), and the orb with it. Speaking has no time of its own to give up after, so a phone locked
      // while he spoke came back, until 2026-12-10, to an orb still speaking until the next thing said.
      heardNow = '';
      drawNow();
      mood('resting');
    } else if (server === 'on' && wasOff) {
      wasOff = false;
      askCurrent().catch(() => undefined);
      // And what else changed meanwhile: timers and reminders (a "Timer's up" that was stopped elsewhere), what he's
      // offered to do, the briefings waiting.
      refreshCards();
      Promise.resolve(chrome.runtime.sendMessage({ type: 'jester/briefings', op: 'list' })).then((reply) => reply?.ok && drawBriefings(reply.cards)).catch(() => undefined);
      Promise.resolve(chrome.runtime.sendMessage({ type: 'jester/offers', op: 'list' })).then((reply) => reply?.ok && drawOffers(reply.offers)).catch(() => undefined);
    }
  }).observe(document.documentElement, { attributes: true, attributeFilter: ['data-server'] });
}
chrome.runtime.sendMessage({ type: 'jester/briefings', op: 'list' }).then((reply) => reply?.ok && drawBriefings(reply.cards));
chrome.runtime.sendMessage({ type: 'jester/offers', op: 'list' }).then((reply) => reply?.ok && drawOffers(reply.offers)).catch(() => undefined);
// A change in Settings that couldn't be kept (settings.js save: his server out of reach for the moment).
document.addEventListener('jester/unsaved', () => say('I can’t reach my server just now, so that wasn’t changed. Try it again in a moment.'));
// Asked to start this page again, and it couldn't be (web/shim.js).
document.addEventListener('jester/page-kept', (event) => say(event.detail === 'typed' ? 'I didn’t restart this page: something you’ve typed here isn’t sent or saved yet.' : 'I didn’t restart this page: I can’t reach my server just now.'));
document.addEventListener('jester/briefing-navigate', (event) => {
  if (event.detail === 'tasks') screens.go('tasks');
});
startSettings().then(drawMain);

// For main.js's self-test, and anyone checking the window from outside: go to a screen.
window.jesterHome = {
  go: (screen, options) => screens.go(screen, options),
  /** The screen showing, for a page that's about to start itself again (web/shim.js). */
  get current() {
    return screens.current;
  },
  /** The chat being read, and how far down it. */
  get chat() {
    return chats.reading;
  },
  /** An email being written here, or a scene being made in Controls, has something in it that's nowhere else yet. */
  get unsaved() {
    return composeUnsaved() || controls.editing;
  }
};

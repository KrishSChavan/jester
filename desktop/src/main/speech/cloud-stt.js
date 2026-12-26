/**
 * Clearer hearing: what the user says to him, written down by Groq's Whisper instead of the recognizer here, when
 * the user has a Groq key saved in Settings › Models and hasn't turned it off (the user, 2026-12-17: "Groq Whisper
 * (free), ONLY for clips the voiceprint says are the user's, local recognizer as fallback").
 *
 * The recognizer here still hears everything first, and its words are kept whenever:
 *   - it isn't said to him: no name in it, and he hasn't spoken in FOLLOW_MS (the user talking to someone else);
 *   - the voice isn't plainly the user's (speech/service.js asks only for one the voiceprint says is theirs: never a
 *     maybe, never a stranger's, never with no voiceprint set), so no one else's voice ever leaves;
 *   - nothing was heard, or a word or two: a name, "thanks", where Whisper gains nothing and makes things up;
 *   - it's a yes or a no ("yes, send it", "no, not now"), or a command he knows with no model ("J, next song",
 *     "volume up", early-act.js, voice-commands.js), whatever called him: those act at the short pause and mustn't
 *     wait on the network;
 *   - it was read at a pause and they went on talking: that request is stopped and not counted (`signal`);
 *   - there's no key, Groq is resting (a 429, a refused key, two failures running), the minute's share is used up,
 *     Groq answers with an error, or it hasn't answered in TIMEOUT_MS;
 *   - what Whisper wrote looks wrong: only noise tags, a line it writes for near-silence ("Thank you."), much longer
 *     than what was heard here, or without his name where the recognizer here heard it and it can't be put back
 *     (withHisName).
 * Listening for his name is never sent: that's read here, four times a second (service.js look).
 *
 * Pure but for the fetch it's handed: tests give it a fake one.
 */

import { addressed, named } from '../wake.js';
import { parseSequence } from '../voice-commands.js';
import { plain, wholeCommand } from '../early-act.js';

export const GROQ_TRANSCRIBE_URL = 'https://api.groq.com/openai/v1/audio/transcriptions';
export const GROQ_MODEL = 'whisper-large-v3-turbo';
const SAMPLE_RATE = 16000;
/** Waiting longer than this for Groq, the words heard here are used. */
export const TIMEOUT_MS = 2500;
/** Groq's free plan takes 20 transcriptions a minute: a couple are left for anything else using the key. */
export const PER_MINUTE = 18;
/** After a 429 without a Retry-After, a refused key, or failures running: how long Groq is left alone. */
const REST_MS = 60 * 1000;
const KEY_REST_MS = 10 * 60 * 1000;
const MOST_REST_MS = 60 * 60 * 1000;
/** Failures (timeouts, no network) in a row before resting, so a dead network doesn't hold up every sentence. */
const FAILS_TO_REST = 2;
/**
 * Only what's said to him is sent: with his name in it, or within this long of his last words (a follow-up, as the
 * conversation takes them without his name). The user talking to someone else in the room stays here.
 */
export const FOLLOW_MS = 30 * 1000;
/** Fewer words than this, heard here, aren't sent: a yes, a name, "thanks". */
const FEWEST_WORDS = 3;
/** Whisper's prompt is read as the words before the clip: a short list of names keeps their spelling. */
const PROMPT_MOST = 400;
/** Whisper's guesses at near-silence (and at the end of a clip), unless they were heard here too. */
const MADE_UP = /^(?:thank you(?: (?:very much|so much|for watching))?|thanks(?: for watching)?|you|bye|okay|so|subtitles by .*|please subscribe.*)[.!]*$/i;
/**
 * An answer to a question of his, kept here so it's quick: made only of the words a yes or a no is (every one the
 * conversation takes at the short pause, conversation.js YES and EARLY_NO, and a few more), however many of them.
 * "Yes, send it", "okay, sounds good", "no, not now please". Nothing more than that: "okay, what time is it" is sent.
 */
const ANSWER_WORDS = new Set([
  'yes', 'yeah', 'yep', 'yup', 'sure', 'ok', 'okay', 'alright', 'please', 'absolutely', 'definitely', 'of', 'course',
  'do', 'it', 'that', 'go', 'ahead', 'for', 'allow', 'send', 'thats', 'fine', 'right', 'sounds', 'good', 'thanks', 'thank',
  'you', 'no', 'nope', 'nah', 'not', 'now', 'yet', 'dont', 'stop', 'cancel', 'jester'
]);
const answers = (text) => {
  const words = plain(text).split(' ').filter(Boolean);
  return words.length > 0 && words.every((word) => ANSWER_WORDS.has(word));
};
/** [BLANK_AUDIO], [ Silence ], (coughs), (music), *laughs*, ♪ (as Freefall's utterance.py:34-43). */
const TAGS = /\[[^\]]*\]|\([^)]*\)|\*[^*]*\*|[♪♫]+/g;

const wordsIn = (text) => String(text ?? '').match(/[\p{L}\p{N}]+(?:'[\p{L}]+)?/gu) || [];

/** The spoken words of a Whisper transcript only: '' when it's nothing but noise tags. */
export function cleanWhisper(text) {
  const words = String(text ?? '').replace(TAGS, ' ');
  if (!/[\p{L}\p{N}]/u.test(words)) return '';
  return words.replace(/\s+/g, ' ').trim();
}

/** 16 kHz mono samples (-1..1) as a 16-bit WAV file. */
export function encodeWav(samples, rate = SAMPLE_RATE) {
  const data = samples.length * 2;
  const out = Buffer.alloc(44 + data);
  out.write('RIFF', 0, 'ascii');
  out.writeUInt32LE(36 + data, 4);
  out.write('WAVE', 8, 'ascii');
  out.write('fmt ', 12, 'ascii');
  out.writeUInt32LE(16, 16);
  out.writeUInt16LE(1, 20); // PCM
  out.writeUInt16LE(1, 22); // mono
  out.writeUInt32LE(rate, 24);
  out.writeUInt32LE(rate * 2, 28);
  out.writeUInt16LE(2, 32);
  out.writeUInt16LE(16, 34);
  out.write('data', 36, 'ascii');
  out.writeUInt32LE(data, 40);
  for (let i = 0; i < samples.length; i += 1) {
    const value = Math.max(-1, Math.min(1, Number(samples[i]) || 0));
    out.writeInt16LE(Math.round(value < 0 ? value * 0x8000 : value * 0x7fff), 44 + i * 2);
  }
  return out;
}

/**
 * Why words heard here stay as they are without asking Groq, or '' when they're worth sending: too few of them, an
 * answer, or a command he knows with no model.
 */
export function staysHere(text) {
  const said = String(text ?? '').trim();
  if (!said) return 'nothing heard';
  // What's meant, with whatever called him taken off, first or last ("J, next song", "Chester next song", "next song,
  // Jester"), as the conversation reads it at the short pause (actEarly).
  const call = addressed(said);
  const meant = call.woken ? call.rest : said;
  if (answers(meant)) return 'an answer';
  // Whole at the short pause (early-act.js): acted on 0.3 s after the last word, which mustn't wait on the network.
  if (wholeCommand(meant)) return 'a command he knows';
  if (wordsIn(said).length < FEWEST_WORDS) return 'a word or two';
  const command = meant.replace(/[\s,]+(?:jester|jesters)\s*[.?!]*$/i, '');
  const steps = parseSequence(command, { talking: true });
  if (steps.length && steps.every((step) => step.kind !== 'unknown')) return 'a command he knows';
  return '';
}

const LOST_NAME = 'lost his name';
const callsHim = (text) => named(text) || addressed(text).woken;

/** Whether Whisper's words should give way to the ones heard here, and why. */
export function distrust(cloud, local) {
  if (!cloud) return 'nothing written';
  if (MADE_UP.test(cloud) && !MADE_UP.test(String(local ?? '').trim())) return 'made up';
  const theirs = wordsIn(cloud).length;
  const here = wordsIn(local).length;
  if (theirs > here * 3 + 4) return 'much longer';
  if (callsHim(local) && !callsHim(cloud)) return LOST_NAME;
  return '';
}

/** What Whisper writes for his name when it doesn't write it, first in what's said. */
const FOR_HIS_NAME = /^(?:just|jest|jess|jesse|jessie|jessica|jeff|chess|chest|chester|guess|gesture|gestures|jazz|jay|j)$/i;
/** How far into each the two readings are looked at for the word they first agree on. */
const AGREE_WITHIN = 3;
const MOST_FOR_NAME = 2;

/**
 * Whisper's words with his name put back, when all that's wrong with them is that it's missing: heard first here
 * ("Jester, open the…"), and written there as something else ("Just open the…") or not at all. The two are lined up by
 * the first word they agree on. '' when they can't be, or his name wasn't what they began with here: the words heard
 * here are kept then, as they all were until 2026-12-25, when three of an evening's five requests lost Groq's better
 * reading this way.
 */
export function withHisName(cloud, local) {
  const call = addressed(local);
  if (!call.woken || call.before) return '';
  const heard = wordsIn(call.rest).map((word) => word.toLowerCase());
  const all = wordsIn(local).map((word) => word.toLowerCase());
  const led = all.length - heard.length;
  // First, and not last ("what time is it, Jester?"): what's left of it is how it ends.
  if (!heard.length || led < 1 || led > 4 || all.slice(led).join(' ') !== heard.join(' ')) return '';
  const wrote = [...String(cloud ?? '').matchAll(/[\p{L}\p{N}]+(?:'[\p{L}]+)?/gu)];
  const there = wrote.map((match) => match[0].toLowerCase());
  const agreed = (i, j) => heard[i] !== undefined && heard[i] === there[j];
  let best = null;
  for (let i = 0; i < AGREE_WITHIN; i += 1) {
    for (let j = 0; j < AGREE_WITHIN + MOST_FOR_NAME; j += 1) {
      // A short word both have ("a", "to") is no sign by itself.
      if (agreed(i, j) && (heard[i].length > 2 || agreed(i + 1, j + 1)) && (!best || i + j < best.i + best.j)) best = { i, j };
    }
  }
  if (!best) return '';
  let from = Math.max(0, best.j - best.i);
  if (!from && best.j > 0 && FOR_HIS_NAME.test(there[0]) && there[0] !== heard[0]) from = 1;
  if (from > MOST_FOR_NAME) return '';
  return `Jester, ${cloud.slice(wrote[from].index).trim()}`;
}

/** The names to spell right, as Whisper's prompt: his first. */
export function promptOf(names = []) {
  const all = [...new Set(['Jester', ...names.map((name) => String(name ?? '').trim()).filter(Boolean)])];
  let prompt = '';
  for (const name of all) {
    const next = prompt ? `${prompt}, ${name}` : name;
    if (next.length + 1 > PROMPT_MOST) break;
    prompt = next;
  }
  return `${prompt}.`;
}

/**
 * What the speech service is told: the key and how to ask, or null for hearing here only. On unless the user's
 * turned it off (`cloudHearing: false`), and only with a Groq key saved.
 * @param {{settings?:object, connections?:object[], names?:string[]}} options
 */
export function cloudHearingConfig({ settings = {}, connections = [], names = [] } = {}) {
  if (settings?.cloudHearing === false) return null;
  const groq = (Array.isArray(connections) ? connections : []).find((one) => one?.provider === 'groq' && typeof one.key === 'string' && one.key.trim());
  if (!groq) return null;
  const language = typeof settings?.speechLanguage === 'string' && /^[a-z]{2}$/.test(settings.speechLanguage) ? settings.speechLanguage : 'en';
  return { key: groq.key.trim(), language, prompt: promptOf(names) };
}

/**
 * @param {object} [deps]
 * @param {typeof fetch} [deps.fetch]
 * @param {() => number} [deps.now]
 * @param {(...parts:any[]) => void} [deps.log]  told which way each was heard, and why; never the words
 * @param {number} [deps.timeoutMs]
 * @param {number} [deps.perMinute]
 */
export function createCloudHearing({ fetch: fetcher = globalThis.fetch, now = Date.now, log = () => undefined, timeoutMs = TIMEOUT_MS, perMinute = PER_MINUTE } = {}) {
  let config = null;
  let restUntil = 0;
  let fails = 0;
  /** When each of the last minute's requests went. */
  let sent = [];

  function rest(ms, why) {
    restUntil = now() + Math.min(MOST_REST_MS, Math.max(1000, ms));
    log(`hearing: Groq resting ${Math.round((restUntil - now()) / 1000)} s (${why})`);
  }

  /** Whisper's words for a clip, or why it couldn't. `signal`: let go of (they went on talking), when it aborts. */
  async function ask(samples, signal) {
    const form = new FormData();
    form.append('file', new Blob([encodeWav(samples)], { type: 'audio/wav' }), 'speech.wav');
    form.append('model', GROQ_MODEL);
    form.append('response_format', 'json');
    form.append('temperature', '0');
    if (config.language) form.append('language', config.language);
    if (config.prompt) form.append('prompt', config.prompt);
    const controller = new AbortController();
    let timer = null;
    let letGo = null;
    const late = new Promise((resolve) => {
      timer = setTimeout(() => {
        controller.abort();
        resolve({ why: 'too slow' });
      }, timeoutMs);
      letGo = () => {
        controller.abort();
        resolve({ why: 'let go', dropped: true });
      };
      signal?.addEventListener('abort', letGo, { once: true });
    });
    const asked = (async () => {
      const response = await fetcher(GROQ_TRANSCRIBE_URL, { method: 'POST', headers: { Authorization: `Bearer ${config.key}` }, body: form, signal: controller.signal });
      if (!response.ok) return { status: response.status, retry: Number(response.headers?.get?.('retry-after')), why: `Groq said ${response.status}` };
      const body = await response.json();
      return { text: cleanWhisper(body?.text) };
    })().catch((err) => (signal?.aborted ? { why: 'let go', dropped: true } : { why: controller.signal.aborted ? 'too slow' : `couldn’t reach Groq (${err?.name || 'error'})` }));
    try {
      return await Promise.race([asked, late]);
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener('abort', letGo);
    }
  }

  return {
    /** The key and how to ask (cloudHearingConfig), or null: everything heard here. */
    configure(next) {
      const key = next?.key || '';
      if (key !== (config?.key || '')) {
        restUntil = 0;
        fails = 0;
      }
      config = key ? { key, language: next.language || '', prompt: next.prompt || '' } : null;
    },
    get on() {
      return !!config;
    },
    /**
     * The words for a clip of the user's voice: Whisper's when it can, else `local`'s (the recognizer here, already
     * run). Only ever called for a voice the voiceprint said is the user's.
     * @param {Float32Array} samples
     * @param {{text:string, decodeMs?:number}} local
     * @param {{named?:boolean, quietMs?:number, signal?:AbortSignal, onAsk?:() => void}} [said]  his name was heard in it as it was said
     *   (service.js look); how long since he last spoke (0 while he is); `signal` aborts when what was read is let go
     *   (they went on talking after the pause it was read at): the request is stopped and not counted against the
     *   minute's share, and the words heard here come back at once; `onAsk` is told when it's sent
     * @returns {Promise<{text:string, decodeMs?:number, heardBy:'groq'|'here', cloudMs?:number, why?:string}>}
     */
    async words(samples, local, { named: withName = false, quietMs = Infinity, signal = null, onAsk = null } = {}) {
      const here = (why, extra = {}) => ({ ...local, heardBy: 'here', why, ...extra });
      if (!config) return here('off');
      const keep = staysHere(local?.text);
      if (keep) return here(keep);
      if (!withName && !callsHim(local?.text) && !(quietMs < FOLLOW_MS)) return here('not said to him');
      if (signal?.aborted) return here('let go');
      if (now() < restUntil) {
        log('hearing: here (Groq resting)');
        return here('Groq resting');
      }
      sent = sent.filter((at) => now() - at < 60 * 1000);
      if (sent.length >= perMinute) {
        log('hearing: here (a minute’s share of Groq used)');
        return here('a minute’s share used');
      }
      const at = now();
      sent.push(at);
      onAsk?.();
      const began = now();
      const got = await ask(samples, signal);
      const cloudMs = Math.round(now() - began);
      if (got.dropped) {
        // Let go of before it came back: not one of the minute's share (a 429 says so, if Groq counted it anyway).
        const index = sent.indexOf(at);
        if (index >= 0) sent.splice(index, 1);
        log(`hearing: Groq’s reading let go after ${cloudMs} ms (more was said)`);
        return here('let go', { cloudMs });
      }
      if (got.status === 429) rest(Number.isFinite(got.retry) && got.retry > 0 ? got.retry * 1000 : REST_MS, 'too many');
      else if (got.status === 401 || got.status === 403) rest(KEY_REST_MS, 'the key was refused');
      if (got.why) {
        if (!got.status || got.status >= 500) fails += 1;
        if (fails >= FAILS_TO_REST) {
          fails = 0;
          rest(REST_MS, 'failing');
        }
        log(`hearing: here, ${got.why} after ${cloudMs} ms`);
        return here(got.why, { cloudMs });
      }
      fails = 0;
      const doubt = distrust(got.text, local?.text);
      const named = doubt === LOST_NAME ? withHisName(got.text, local.text) : '';
      if (named) {
        log(`hearing: Groq Whisper, ${cloudMs} ms, his name kept from here`);
        return { ...local, text: named, heardBy: 'groq', cloudMs };
      }
      if (doubt) {
        log(`hearing: here, Groq’s words ${doubt} (${cloudMs} ms)`);
        return here(doubt, { cloudMs });
      }
      log(`hearing: Groq Whisper, ${cloudMs} ms${got.text.toLowerCase() === String(local?.text || '').toLowerCase() ? ', same as here' : ', different from here'}`);
      return { ...local, text: got.text, heardBy: 'groq', cloudMs };
    }
  };
}

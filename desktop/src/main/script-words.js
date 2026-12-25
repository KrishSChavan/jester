/**
 * The words that ask for a script's control, matched with no model, so "lights off" is done the moment it's said.
 * Each control's manifest lists phrases ("dim the {aim?} lights to {value}"): the whole sentence has to be one of
 * them, give or take "the", "my", "please" and his name, so a sentence that only mentions the lights is the model's
 * to make sense of. Pure.
 *
 *   {aim}    one of the manifest's aim choices, by label, value or its words ("bedside", "Krish's bedroom")
 *   {aim?}   the same, or nothing: then all of them
 *   {value}  a slider's number ("30", "thirty", "30 percent", "full") or one of a control's choices ("red"); a
 *            "text" control's words are never matched here, only by his model
 *
 * A phrase may come with its value fixed: {"say": "make the {aim?} lights warm", "value": 0}.
 */

import { aimChoice, choiceOf, sliderValue } from './script-manifest.js';
import { numberFrom } from './voice-commands.js';

/** Words that never change what's asked of a script. "All" too: no aim is all of them. */
const FILLER = new Set(['the', 'my', 'a', 'an', 'all', 'of', 'our', 'please', 'some', 'just']);
const LEADING = /^(?:(?:hey|ok|okay|alright|all right|well|so|and|um|uh|jester|please|can you|could you|would you|will you|can i get|i want|i'd like|go ahead and|let's)\s+)+/;
const TRAILING = /(?:\s+(?:please|thanks|thank you|now|for me|right now|jester))+$/;
const ENDS = { full: 'max', max: 'max', maximum: 'max', highest: 'max', brightest: 'max', min: 'min', minimum: 'min', lowest: 'min', dimmest: 'min' };

/** What was said, as the matcher reads it: lower case, no punctuation, "%" as "percent", his name and please gone. */
export function plainWords(said) {
  return String(said ?? '')
    .toLowerCase()
    .replace(/[‘’]/g, "'")
    .replace(/[“”"]/g, '')
    .replace(/(\d)\s*%/g, '$1 percent')
    .replace(/%/g, ' percent')
    .replace(/[.,!?;:()]+/g, ' ')
    .replace(/-/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(LEADING, '')
    .replace(TRAILING, '')
    .split(' ')
    .filter((word) => word && !FILLER.has(word));
}

/** A phrase's tokens: words, and its slots as they're written. Marked so plainWords leaves them be ("?" is punctuation to it). */
const SLOTS = { 'aim': 'zzaimzz', 'aim?': 'zzaimoptzz', 'value': 'zzvaluezz', 'value?': 'zzvalueoptzz' };
const SLOT_OF = Object.fromEntries(Object.entries(SLOTS).map(([slot, mark]) => [mark, `{${slot}}`]));
const patternWords = (say) => plainWords(String(say).replace(/\{(aim\??|value\??)\}/g, (_, slot) => ` ${SLOTS[slot]} `)).map((word) => SLOT_OF[word] || word);

/** One and many are the same word here: "the black light" is a "{aim} lights" phrase, "bedside lamps" a "bedside lamp". */
const stem = (word) => (word.length > 3 && word.endsWith('s') && !word.endsWith('ss') ? word.slice(0, -1) : word);
/** Words that name an aim choice, as plainWords would leave them, one or many alike. */
const named = (phrase) => plainWords(phrase).map(stem).join(' ');

/**
 * A control's value said in so many words, or undefined: a slider's number, or one of its choices.
 * @returns {number|string|undefined}
 */
function valueSaid(control, words) {
  const phrase = words.join(' ');
  if (control.kind === 'slider') {
    const end = ENDS[phrase];
    if (end) return end === 'max' ? control.max : control.min;
    const number = numberFrom(phrase.replace(/\s*percent$/, ''));
    if (number === null || !/\d|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|teen|twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety|hundred|zero/.test(phrase)) return undefined;
    const value = sliderValue(control, number);
    return Number.isFinite(value) ? value : undefined;
  }
  if (control.kind === 'choices') return choiceOf(control, phrase)?.value ?? choiceOf(control, words.join(''))?.value;
  return undefined;
}

/** The aim choice some words name, or undefined. */
function aimSaid(manifest, words) {
  const phrase = words.map(stem).join(' ');
  if (!phrase) return undefined;
  for (const choice of manifest.aim?.choices || []) {
    if (!choice.value) continue;
    if ([choice.label, choice.value, ...choice.words].some((name) => named(name) === phrase)) return choice;
  }
  return undefined;
}

/**
 * Whether `words` are one of a phrase's ways of saying it, and what its slots held.
 * @returns {{aim?:string, value?:any}|null}
 */
function fit(manifest, control, tokens, words, i = 0, j = 0, found = {}) {
  if (i === tokens.length) return j === words.length ? found : null;
  const token = tokens[i];
  if (token === '{aim}' || token === '{aim?}') {
    if (!manifest.aim) return token === '{aim?}' ? fit(manifest, control, tokens, words, i + 1, j, found) : null;
    // The longest name first: "brown main" before "brown".
    for (let k = Math.min(words.length, j + 5); k > j; k--) {
      const choice = aimSaid(manifest, words.slice(j, k));
      if (!choice) continue;
      const rest = fit(manifest, control, tokens, words, i + 1, k, { ...found, aim: choice.value });
      if (rest) return rest;
    }
    return token === '{aim?}' ? fit(manifest, control, tokens, words, i + 1, j, found) : null;
  }
  if (token === '{value}' || token === '{value?}') {
    for (let k = Math.min(words.length, j + 5); k > j; k--) {
      const value = valueSaid(control, words.slice(j, k));
      if (value === undefined) continue;
      const rest = fit(manifest, control, tokens, words, i + 1, k, { ...found, value });
      if (rest) return rest;
    }
    return token === '{value?}' ? fit(manifest, control, tokens, words, i + 1, j, found) : null;
  }
  return j < words.length && stem(words[j]) === stem(token) ? fit(manifest, control, tokens, words, i + 1, j + 1, found) : null;
}

/**
 * The control a sentence asks for, among the blocks', or null. Of several phrases that fit, the one with the most
 * words of its own wins ("set the lights to red" is color's, not brightness's: red isn't a number).
 * @param {string} said
 * @param {{id:string, manifest:object}[]} blocks
 * @returns {{script:string, control:string, value?:any, aim?:string, words:number}|null}
 */
export function matchWords(said, blocks) {
  const words = plainWords(said);
  if (!words.length) return null;
  let best = null;
  for (const { id, manifest } of blocks) {
    for (const control of manifest.controls) {
      // Words a "text" control takes (a title, a name) are his model's to hear out: read here, "the" and "a" are
      // dropped, so "play The Office" would play "office".
      if (control.kind === 'text') continue;
      for (const entry of control.words) {
        const tokens = patternWords(entry.say);
        const own = tokens.filter((token) => !token.startsWith('{')).length;
        if (!own || (best && best.words >= own)) continue;
        const found = fit(manifest, control, tokens, words);
        if (!found) continue;
        let { value } = found;
        if ('value' in entry) {
          // A fixed value has to be one the control takes.
          value = control.kind === 'slider' ? sliderValue(control, entry.value) : control.kind === 'choices' ? choiceOf(control, entry.value)?.value : undefined;
          if (value === undefined || Number.isNaN(value)) continue;
        }
        if ((control.kind === 'slider' || control.kind === 'choices') && value === undefined) continue;
        best = { script: id, control: control.id, ...(value !== undefined ? { value } : {}), ...(found.aim ? { aim: found.aim } : {}), words: own };
      }
    }
  }
  return best;
}

/**
 * Words of a sentence's that name something of a block's: its name, an aim, a control. For "is this about my scripts?".
 * A word only some of the time (an aim's name, a remote's button, "warm") is kept marked `~`: it counts with another of
 * theirs, or with words that ask for a change ("turn the bedside off"), never alone. Everyday words aren't kept at all.
 * 2026-12-14: the vocabulary held "you", "keep", "check", "read", "which", "what's" and "college" (an aim), so "Are you
 * sure those are the only spots?" and "Keep it." were about their scripts, and his answers about food in State College
 * were taken for claims about the lights and never said.
 */
export function blockWords(manifest) {
  const vocabulary = new Set();
  const add = (phrase, weak = false) => {
    for (const word of plainWords(phrase)) {
      const plain = word.replace(/s$/, '');
      if (word.length <= 2 || GENERIC.has(word) || COMMON.has(plain.replace(/'$/, '')) || COMMON.has(word)) continue;
      if (weak || DOINGS.has(word) || DOINGS.has(plain) || SOMETIMES.has(plain)) vocabulary.add(`~${plain}`);
      else vocabulary.add(plain);
    }
  };
  add(manifest.name);
  add(manifest.aim?.all || '');
  for (const choice of manifest.aim?.choices || []) [choice.label, ...choice.words].forEach((phrase) => add(phrase, true));
  for (const control of manifest.controls) {
    add(control.label);
    for (const entry of control.words) add(entry.say.replace(/\{[^}]*\}/g, ' '));
  }
  // A word that's both (the "lights" of "Black light"): it names the thing.
  for (const word of vocabulary) if (!word.startsWith('~') && vocabulary.has(`~${word}`)) vocabulary.delete(`~${word}`);
  return vocabulary;
}
const GENERIC = new Set(['turn', 'set', 'make', 'put', 'switch', 'on', 'off', 'to', 'up', 'down', 'and', 'what', 'whats', 'is', 'are', 'it', 'them', 'they', 'that', 'this', 'run', 'start', 'stop', 'open', 'show', 'status', 'all']);
/** Words said about anything at all: never what makes a sentence about their scripts. */
const COMMON = new Set(`you your yours can could would should will shall may might must what which who whom whose how when where why
  any anything something nothing everything every some other another out with without into onto from about over under
  for but not yes yeah nope now then there here again still also too very really only more most much many few less
  than like just sure well even ever never always once twice both each either neither the and was were been being
  have has had having does did doing done get gets got getting give gave given tell told say said let look looking
  see saw seen seeing find found use used try tried want wanted need needed know knew think thought keep kept read
  check checking change changed changing pick picked choose chose click clicked hit describe showing show watching
  connection connected connect test testing wake going come came take took bit lot way thing things time times today
  tonight tomorrow yesterday good great nice fine okay last first next new old little big his her him she they them
  their theirs our ours its this that these those mine myself yourself while until since because though if else
  diagnose`.split(/\s+/).filter(Boolean));
/** A thing's own word only some of the time ("it's warm out", "watch a movie"): counted only with another of theirs. */
const SOMETIMES = new Set(['kill', 'warm', 'cool', 'bright', 'temperature', 'movie', 'video', 'show', 'profile', 'watch', 'playing', 'lamp', 'side', 'main', 'secondary']);
/** Words that ask a thing to change: with one of a block's sometime words ("turn the bedside off"), they're about it. */
const ASKS = new Set(['turn', 'switch', 'set', 'make', 'put', 'dim', 'brighten', 'kill', 'mute', 'unmute', 'pause', 'unpause', 'resume', 'raise', 'lower', 'launch', 'play']);

/** A control's own label that names what it does, not what it's done to: "Play", "Mute", "Power On". */
const DOINGS = new Set(['power', 'mute', 'unmute', 'volume', 'play', 'pause', 'resume', 'stop', 'back', 'home', 'select', 'press', 'toggle', 'input', 'check', 'status', 'launch', 'search', 'remote', 'open', 'screen', 'playback', 'app', 'brightness', 'color', 'colour', 'warmth', 'white',
  // A remote's buttons and a player's: "Right" pressed on the projector isn't what "move the window to the right" is about.
  'left', 'right', 'enter', 'option', 'options', 'info', 'menu', 'rewind', 'forward', 'fast', 'replay', 'normal', 'speed', 'guide', 'channel', 'caption', 'captions', 'subtitle', 'subtitles', 'keyboard', 'hdmi', 'tuner', 'louder', 'quieter', 'next', 'previous', 'skip']);
const own = (word) => word.length > 2 && !GENERIC.has(word) && !FILLER.has(word);
/** A word as both sides of "is this task about it?" read it: one or many alike, "Krish's" as "krish". */
const token = (word) => stem(word.replace(/'s$/, ''));
/** A control that opens something ("open hulu on the projector"): what it names is a thing, not a setting like "red". */
const OPENS = /\b(?:open|launch|start|put on|bring up|switch to)\b/;

/**
 * The words that name what a step worked, for "is this other task about the same thing?" (conversation.js): the
 * script's name, the app a control that opens things named ("Hulu"), and the words most of its controls' phrases share,
 * which are the thing itself ("projector"; "lights"). Never a setting's value or an aim's name: "make the Brown lights
 * red" isn't what "search Amazon for a red jacket" or "look up Brown University" is about. One or many alike.
 * @param {object} manifest
 * @param {object} control
 * @param {{value?:any, aim?:{label:string, value:string}|null, itself?:boolean}} [step]  itself: only the thing's own words,
 *   not the apps its controls open
 * @returns {Set<string>}
 */
export function thingWords(manifest, control, { value = '', aim = null, itself = false } = {}) {
  const words = new Set();
  const add = (phrase, skip = new Set()) => {
    for (const word of plainWords(phrase)) if (own(word) && !skip.has(word)) words.add(token(word));
  };
  add(manifest.name);
  const opens = !itself && control.words.some((entry) => OPENS.test(entry.say.toLowerCase()));
  if (opens && control.kind === 'button') add(control.label, DOINGS);
  if (opens && control.kind === 'choices') add(control.choices.find((choice) => choice.value === value)?.label || '', DOINGS);
  // The thing itself: a word in the phrases of at least half its controls, and of three at least.
  const spoken = manifest.controls.filter((item) => item.words.length);
  const counts = new Map();
  for (const item of spoken) {
    const said = new Set(item.words.flatMap((entry) => plainWords(entry.say.replace(/\{[^}]*\}/g, ' '))).filter(own).map(token));
    for (const word of said) counts.set(word, (counts.get(word) || 0) + 1);
  }
  for (const [word, count] of counts) if (count >= 3 && count * 2 >= spoken.length && !DOINGS.has(word)) words.add(word);
  return words;
}

/** Which of these words a sentence says, one or many alike, and "the projector's screen" as "projector". */
export function wordsSaid(said, words) {
  return [...new Set(plainWords(said).map(token).filter((word) => words.has(word)))];
}

/** Whether a sentence names anything of these blocks'. */
export function mentions(said, vocabularies) {
  const words = plainWords(said).map((word) => word.replace(/s$/, ''));
  return vocabularies.some((vocabulary) => {
    if (words.some((word) => vocabulary.has(word))) return true;
    const sometimes = [...new Set(words.filter((word) => vocabulary.has(`~${word}`)))];
    return sometimes.length > 1 || (sometimes.length === 1 && words.some((word) => word !== sometimes[0] && ASKS.has(word)));
  });
}

/**
 * Whether a sentence names one of these blocks' things outright ("the lights", "the projector", "Hulu"): not a word it
 * shares with everything else. For "has his model said something of their scripts?", where "the gym at State College
 * is open" mustn't count, as the aim "College" would by mentions. `itself`: only the lights or the projector, not an app
 * its controls open, which the computer has too: "Spotify’s on the left" isn't about the projector (2026-12-24).
 */
export function namesThing(said, manifests, { itself = false } = {}) {
  const words = new Set(plainWords(said).map(token));
  return manifests.some((manifest) => {
    const things = new Set();
    for (const control of manifest.controls) for (const word of thingWords(manifest, control, { itself })) things.add(word);
    return [...things].some((word) => words.has(word) && !COMMON.has(word));
  });
}

/** Whether words put something at a time (timed-words.js): "at 11", "in 20 minutes", "tomorrow". */
export { timedWords } from './timed-words.js';

/**
 * A scene's name said as asking for it: "goodnight", "movie time", "start movie", "the movie scene". Run together or
 * not, it's the same name: 2026-12-05 the user said "good night." to run their "goodnight" scene, and it was taken
 * for words to answer, so nothing ran.
 */
export function sceneAsked(said, name) {
  const words = plainWords(said).join(' ');
  const scene = plainWords(name).join(' ');
  if (!scene || !words) return false;
  const bare = words.replace(SCENE_VERBS, '');
  const shapes = [scene, `${scene} scene`, `${scene} mode`, `${scene} time`, `${scene} lights`].map(squash);
  return shapes.some((shape) => squash(words) === shape || (bare !== words && squash(bare) === shape));
}
const SCENE_VERBS = /^(?:run|start|set|activate|do|play|put on|turn on|switch to|go to|use|make it) /;
const squash = (text) => text.replace(/\s+/g, '');

/** A scene named as a greeting ("goodnight", "Good morning"): said back as one when it's run. */
export function greetingOf(name) {
  const plain = String(name ?? '').trim().toLowerCase().replace(/\s+/g, ' ');
  const found = plain.match(/^good ?(night|morning|evening|afternoon|bye)$|^(night night|bye|see you|see ya)$/);
  if (!found) return '';
  if (found[1]) return found[1] === 'bye' ? 'Goodbye' : `Good ${found[1]}`;
  return found[2][0].toUpperCase() + found[2].slice(1);
}

export { aimChoice };

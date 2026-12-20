/*
 * What his scripts' words do, written down by the real JS (the user, 2026-12-18: with his server down, the iPhone
 * matches script phrases itself): Phone/Offline/ScriptWords.swift is a port of script-words.js, the parts of
 * script-manifest.js and scripts.js it uses, voice-commands.js numberFrom and timed-words.js, and
 * tools/script-words-check.swift checks every answer here against it, byte for byte.
 *
 *   node desktop/native/jester-phone/tools/script-words-vectors.mjs > vectors.json
 *
 * Over the user's own two manifests, read and never written ("~/roku projector/jester.json", "~/bluetooth
 * lights/jester.json"; SCRIPT_WORDS_MANIFESTS, colon-separated, points elsewhere), when they're there, and made-up
 * ones that reach what those don't: steps of half a unit, named steps, choices of two words, phrases with a fixed
 * value, ties, "text" controls, scenes. The sentences: every phrase filled in many ways (numbers in words and
 * digits, aims by label, value and their own words, his name and please around them), near misses, and timed words.
 * The outcomes: every kind of control with every way a run can end. Deterministic: the same vectors every run.
 */
import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { aimChoice, aimSaid, checkManifest, choiceOf, doneLine, sliderValue, stepArgs, textValue } from '../../../src/main/script-manifest.js';
import { greetingOf, matchWords, plainWords, sceneAsked } from '../../../src/main/script-words.js';
import { allOutcome, failureLine, outcomeOf, resultLines, sceneOutcome, scriptsView, stateFor, stateIn } from '../../../src/main/scripts.js';
import { timedWords } from '../../../src/main/timed-words.js';
import { numberFrom } from '../../../src/main/voice-commands.js';

/** A number as JSON can't hold it, kept so the Swift can tell NaN and the infinities from null. */
const num = (n) => (typeof n !== 'number' ? n : Number.isNaN(n) ? { nan: true } : n === Infinity ? { inf: 1 } : n === -Infinity ? { inf: -1 } : Object.is(n, -0) ? { negzero: true } : n);
/** undefined kept apart from null: JSON drops one and keeps the other. */
const opt = (value) => (value === undefined ? { undefined: true } : value);

/** A small seeded random, so the same sentences come every run. */
let seed = 20261218;
const rand = () => {
  seed = (seed * 1103515245 + 12345) % 2147483648;
  return seed / 2147483648;
};
const pick = (list) => list[Math.floor(rand() * list.length)];

// MARK: The manifests

const REAL = (process.env.SCRIPT_WORDS_MANIFESTS || [join(homedir(), 'roku projector', 'jester.json'), join(homedir(), 'bluetooth lights', 'jester.json')].join(':'))
  .split(':')
  .filter(Boolean);
const real = [];
for (const file of REAL) {
  if (!existsSync(file)) continue;
  const { manifest } = checkManifest(JSON.parse(readFileSync(file, 'utf8')));
  if (!manifest) continue;
  // The block's id as the Mac names it: the folder's own word ("roku", "lights").
  real.push({ id: manifest.name.toLowerCase().replace(/[^a-z0-9]+/g, '-'), manifest });
}

const checked = (raw) => {
  const { manifest, problems } = checkManifest(raw);
  if (!manifest) throw new Error(`a made-up manifest didn't check: ${problems.join(' ')}`);
  return manifest;
};

/** Made up: lamps with every slot, half steps, named steps, two-word choices, fixed values good and bad. */
const lamps = checked({
  jester: 1,
  name: 'Lamps',
  run: 'bin/lamp-ctl.sh',
  timeout: 12,
  status: ['status', '--json'],
  phone: { kind: 'cync-ble', share: ['config.json'] },
  aim: {
    label: 'Which lamp',
    all: 'lamps',
    choices: [
      { label: 'Reading', value: 'reading', said: 'reading lamp', words: ['book lamp', 'the reading light'] },
      { label: 'Floor', value: 'floor', words: ['tall lamp'] },
      { label: 'Kitchen Island', value: 'Kitchen Island', said: 'island lights', words: ['island'] },
      { label: 'Glass', value: 'glass', said: '' },
      { label: 'Dyson’s Corner', value: 'dyson', words: ['corner'] }
    ]
  },
  controls: [
    { id: 'on', kind: 'button', label: 'On', args: ['on', '{aim}'], done: '{aim} on.', words: ['turn on the {aim?} lamps', '{aim?} lamps on', 'lamps up', { say: 'turn {aim} on', value: 3 }, 'light up {aim}'] },
    { id: 'off', kind: 'button', label: 'Off', args: ['off', '{aim}'], askFirst: true, words: ['turn off the {aim?} lamps', '{aim?} lamps off', 'turn {aim} off'] },
    { id: 'level', kind: 'slider', label: 'Level', min: 0, max: 10, step: 0.5, unit: '', args: ['level', '{value}', '{aim}'], done: '{aim} at level {value}.', words: ['set the {aim?} lamps to {value}', '{aim?} level {value?}', 'lamps to level {value}', { say: 'lamps halfway', value: '5' }, { say: 'lamps a bit', value: '2.26' }, { say: 'lamps way too high', value: 11 }, { say: 'lamps nowhere', value: 'nope' }, { say: 'lamps truly', value: true }] },
    { id: 'warmth', kind: 'slider', label: 'Warmth', min: -20, max: 20, step: 5, unit: '°', names: [{ at: -20, name: 'icy' }, { at: 0, name: 'neutral' }, { at: 15, name: 'toasty' }], args: ['warmth', '{value}', '{aim}'], words: ['make the {aim?} lamps {value} degrees', 'warmth {value}', { say: 'make it toasty', value: 15 }, { say: 'make it icy', value: '-20' }, 'warm the {aim?} lamps'] },
    { id: 'percent', kind: 'slider', label: 'Glow', min: 1, max: 100, unit: '%', args: ['glow', '{value}'], done: 'Glow at {value}%: {name}.', words: ['glow {value}', 'glow at {value}'] },
    { id: 'scene', kind: 'choices', label: 'Mood', choices: [{ label: 'Warm White', value: 'warmwhite' }, { label: 'Deep Blue', value: 'deep-blue' }, { label: 'Party', value: 'party' }, { label: 'Off-Grid', value: 'offgrid' }], args: ['mood', '{value}', '{aim}'], words: ['make the {aim?} lamps {value}', 'mood {value}', '{value} mood', { say: 'party time', value: 'Party' }, { say: 'chill out', value: 'chill' }, { say: 'get cozy', value: 'WARMWHITE' }] },
    { id: 'tie-a', kind: 'button', label: 'Tie A', args: ['tie', 'a'], words: ['ring the bell'] },
    { id: 'tie-b', kind: 'button', label: 'Tie B', args: ['tie', 'b'], done: 'Rang B.', words: ['ring the bell', 'ring the big bell'] },
    { id: 'blank', kind: 'button', label: 'Blank', args: ['blank'], words: ['{aim?}', '{value}'] },
    { id: 'ask', kind: 'ask', label: 'What’s on', args: ['status', '--json'], words: ['are the {aim?} lamps on', 'lamp status'] },
    { id: 'say', kind: 'text', label: 'Say', hint: 'Words to show', args: ['say', '{value}', '--jester'], done: 'Showed {value}.', words: ['say {value} on the lamps', 'lamps say {value}'] },
    { id: 'silent', kind: 'text', label: 'Silent', args: ['silent', '{value}'], words: ['whisper {value}'] },
    { id: 'quiet', kind: 'ask', label: 'Quiet ask', args: ['quiet'], done: '', words: ['anything quiet'] },
    { id: 'nowords', kind: 'button', label: 'No Words', args: ['nowords'] }
  ]
});

/** Made up: a block with no aim, a program with regex characters in its name, and a word another block has too. */
const fan = checked({
  jester: 1,
  name: 'Fan+',
  run: 'my.fan(v2).py',
  controls: [
    { id: 'spin', kind: 'slider', label: 'Speed', min: 1, max: 5, args: ['speed', '{value}'], words: ['fan speed {value}', 'fan to {value}', 'set {aim?} fan to {value}'] },
    { id: 'off', kind: 'button', label: 'Off', args: ['off'], askFirst: true, words: ['fan off', 'turn off the fan', 'ring the bell'] },
    { id: 'osc', kind: 'choices', label: 'Swing', choices: [{ label: 'Left Right', value: 'lr' }, { label: 'Up', value: 'up' }], args: ['swing', '{value}'], words: ['swing {value}', 'fan swing {value}'] }
  ]
});

/** Made up: an aim whose names are plural, one word over three letters, and "ss". */
const blinds = checked({
  jester: 1,
  name: 'Blinds',
  run: 'blinds',
  aim: { label: 'Which', choices: [{ label: 'Glass', value: 'glass' }, { label: 'Bus', value: 'bus' }, { label: 'Windows', value: 'windows', words: ['big windows', 'the bay windows'] }, { label: 'Kids', value: 'kids' }] },
  controls: [
    { id: 'open', kind: 'button', label: 'Open', args: ['open', '{aim}'], words: ['open the {aim?} blinds', 'open {aim}'] },
    { id: 'close', kind: 'button', label: 'Close', args: ['close', '{aim}'], done: '', words: ['close the {aim?} blinds', 'close {aim}'] },
    { id: 'tilt', kind: 'slider', label: 'Tilt', min: 0, max: 90, step: 15, args: ['tilt', '{value}', '{aim}'], words: ['tilt the {aim?} blinds to {value}', 'tilt {aim} {value}'] }
  ]
});

const SETS = {
  real: { blocks: real, scenes: [] },
  made: {
    blocks: [{ id: 'lamps', manifest: lamps }, { id: 'fan', manifest: fan }, { id: 'blinds', manifest: blinds }],
    scenes: [
      { id: 'goodnight', name: 'goodnight', askFirst: false, steps: [{ script: 'lamps', control: 'off' }, { script: 'fan', control: 'off' }] },
      { id: 'movie', name: 'Movie', askFirst: true, steps: [{ script: 'lamps', control: 'level', value: 2 }, { script: 'blinds', control: 'close', aim: 'windows' }] },
      { id: 'focus', name: 'Deep Focus', askFirst: false, steps: [{ script: 'lamps', control: 'scene', value: 'warmwhite', aim: 'reading' }] },
      { id: 'morning', name: 'Good Morning', askFirst: false, steps: [{ script: 'blinds', control: 'open' }, { script: 'lamps', control: 'on' }] },
      { id: 'bye', name: 'see ya', askFirst: false, steps: [{ script: 'fan', control: 'spin', value: '3' }] },
      { id: 'night-night', name: 'Night  Night', askFirst: false, steps: [{ script: 'lamps', control: 'off', aim: 'floor' }] }
    ]
  },
  both: { blocks: [...real, { id: 'lamps', manifest: lamps }, { id: 'fan', manifest: fan }], scenes: [{ id: 'lights-out', name: 'lights out', askFirst: false, steps: [{ script: 'lamps', control: 'off' }] }] }
};
// A scene of the real blocks, when they're here: as the user's own "goodnight" would be.
if (real.length) {
  const lights = real.find((block) => block.manifest.aim);
  const roku = real.find((block) => !block.manifest.aim);
  const steps = [];
  if (lights) steps.push({ script: lights.id, control: lights.manifest.controls.find((control) => control.kind === 'button')?.id || lights.manifest.controls[0].id });
  if (roku) steps.push({ script: roku.id, control: roku.manifest.controls[0].id });
  SETS.real.scenes.push({ id: 'goodnight', name: 'goodnight', askFirst: false, steps }, { id: 'movie-time', name: 'movie', askFirst: true, steps: steps.slice(0, 1) });
}

const vectors = { sets: SETS, plain: [], number: [], timed: [], greeting: [], scene: [], match: [], asks: [], step: [], outcome: [], failure: [], state: [], lines: [], all: [], sceneOut: [], slider: [], choice: [], aim: [], text: [], jsString: [], jsNumber: [] };

// MARK: Sentences from the phrases

const LEAD = ['', '', '', 'hey jester ', 'ok ', 'please ', 'can you ', 'jester, ', 'Alright, so ', 'um, could you ', "let's ", 'go ahead and ', 'I want ', 'Hey. Jester. '];
const TRAIL = ['', '', '', ' please', ' thanks', ' now', ', jester', ' for me', ' right now.', '!', '?', ' thank you', '.'];
const NUMBER_WORDS = ['thirty five', 'thirty-five', 'a hundred', 'one hundred', 'zero', 'twelve', 'seventy', 'ninety nine', 'two', 'fifteen', 'forty and five', 'an eighty'];

function slider(control) {
  const mid = Math.round((control.min + control.max) / 2);
  return [String(mid), `${mid}%`, `${mid} percent`, String(control.max), String(control.min), String(control.max + 1), String(control.min - 1), 'full', 'max', 'minimum', 'lowest', 'brightest', 'half', pick(NUMBER_WORDS), pick(NUMBER_WORDS), `${control.min + control.step / 2}`, `${control.max}.5`, '007', 'someone', 'none'];
}

function aims(manifest) {
  if (!manifest.aim) return ['', 'bedside'];
  const out = [''];
  for (const choice of manifest.aim.choices) {
    if (!choice.value) {
      out.push('all');
      continue;
    }
    out.push(choice.label, choice.value.toLowerCase(), ...choice.words);
    if (choice.label.length > 3) out.push(`${choice.label}s`);
  }
  out.push('garage', 'the', 'kitchen');
  return [...new Set(out)];
}

function fill(say, aim, value) {
  return say.replace(/\{aim\??\}/g, aim).replace(/\{value\??\}/g, value).replace(/\s+/g, ' ').trim();
}

const sentences = new Map();
for (const [set, { blocks }] of Object.entries(SETS)) {
  const said = new Set();
  for (const { manifest } of blocks) {
    const aimList = aims(manifest);
    for (const control of manifest.controls) {
      const values = control.kind === 'slider' ? slider(control) : control.kind === 'choices' ? [...control.choices.flatMap((choice) => [choice.value, choice.label, choice.label.toUpperCase()]), 'purple-ish', 'hdmi 1', 'h d m i 1'] : control.kind === 'text' ? ['The Office', 'modern family'] : ['x'];
      for (const entry of control.words) {
        const usesAim = /\{aim\??\}/.test(entry.say);
        const usesValue = /\{value\??\}/.test(entry.say);
        const aimsHere = usesAim ? aimList : [''];
        const valuesHere = usesValue ? values : [''];
        // Every aim with one value, every value with one aim, and a few of the rest: not all of them, which is
        // tens of thousands of sentences for nothing more.
        const pairs = [...aimsHere.map((aim) => [aim, valuesHere[0]]), ...valuesHere.map((value) => [pick(aimsHere), value])];
        for (let i = 0; i < 4; i++) pairs.push([pick(aimsHere), pick(valuesHere)]);
        for (const [aim, value] of pairs) {
          {
            said.add(fill(entry.say, aim, value));
            // Around it, as he'd say it.
            if (rand() < 0.35) said.add(`${pick(LEAD)}${fill(entry.say, aim, value)}${pick(TRAIL)}`);
            if (rand() < 0.08) said.add(fill(entry.say, aim, value).toUpperCase());
            if (rand() < 0.05) said.add(`${fill(entry.say, aim, value)} at 7`);
          }
        }
        // Near misses: a word more, a word less, a word changed.
        const plain = fill(entry.say, aimsHere[1] || '', valuesHere[0] || '');
        const words = plain.split(' ');
        said.add(`${plain} too`);
        said.add(`maybe ${plain}`);
        if (words.length > 1) said.add(words.slice(1).join(' '));
        if (words.length > 2) said.add([...words.slice(0, 1), 'very', ...words.slice(1)].join(' '));
      }
    }
  }
  sentences.set(set, said);
}

// By hand: what the user says, and what's close to it.
const HAND = [
  'turn off the bedside lights', 'dim the lights to thirty percent', 'make the brown lights red', 'set the projector volume to 12', 'open hulu on the projector',
  'play modern family on the projector', 'turn the lights off at 11', 'turn off the lights in 10 minutes', 'Turn off the lights.', 'lights out', 'Lights out!',
  'turn on the bed side lights', 'turn on the bedside lamps', 'turn the black light on', 'make Krish’s bedroom lights blue', "make krish's bedroom lights blue",
  'set the lights to red', 'set the lights to 50', 'set the lights at 50', 'set the lights to 50%', 'set the lights to 50 %', 'set the lights to fifty percent',
  'set the lights to one hundred', 'set the lights to 101', 'set the lights to 0', 'set the lights to full', 'dim the brown main lights to 10', 'dim the brown lights to 10',
  'dim the brown secondary lights to 10', 'make the lights warm', 'make the lights warm white', 'make the bedside lights cool', 'set the white to 34', 'set the white to 66',
  'projector on', 'projector off', 'turn on the projector please', 'Hey Jester, turn on the projector.', 'switch the projector to HDMI 2', 'switch the projector to hdmi2',
  'switch the projector to hdmi-2', 'put netflix on the projector', 'open prime video on the projector', 'open disney+ on the projector', 'open disney on the projector',
  'pause the projector', 'pause the movie on the projector', 'fast forward the projector', 'fast-forward the projector', 'press play/pause on the projector', 'press ok on the projector',
  'go home on the projector', 'is the projector on', "what's on the projector", 'what’s on the projector?', 'goodnight', 'good night', 'Good night.', 'run goodnight', 'the goodnight scene',
  'start movie', 'movie time', 'movie mode', 'movie scene', 'put on movie', 'switch to movie', 'make it movie', 'deep focus', 'Deep-Focus', 'deepfocus', 'good morning', 'see ya', 'see you',
  'night night', 'nightnight', 'lights out please', 'turn on the lamps', 'turn the reading lamp on', 'turn the book lamp on', 'turn on the reading light lamps', 'light up kitchen island',
  'light up island', 'lamps to level 4.5', 'lamps to level 4.6', 'lamps to level four', 'lamps halfway', 'lamps a bit', 'lamps way too high', 'lamps nowhere', 'lamps truly', 'level',
  'reading level', 'reading level 3', 'floor level ten', 'make it toasty', 'make it icy', 'make the lamps -10 degrees', 'make the lamps minus 10 degrees', 'warmth 5', 'warmth -5', 'warmth -20',
  'glow 50', 'glow at 50 percent', 'glow at fifty', 'glow at 1', 'glow at 0', 'glow 100%', 'mood party', 'party mood', 'party time', 'chill out', 'get cozy', 'make the lamps warm white',
  'make the lamps warmwhite', 'make the lamps deep blue', 'make the lamps deep-blue', 'mood off grid', 'mood off-grid', 'ring the bell', 'ring the big bell', 'turn on dyson', 'turn on corner',
  'turn dyson’s corner on', "turn dyson's corner on", 'fan speed 3', 'fan speed three', 'fan to max', 'set fan to 2', 'set the fan to 2', 'fan off', 'swing left right', 'swing leftright',
  'fan swing up', 'open the blinds', 'open the glass blinds', 'open glass', 'open the bus blinds', 'open bus', 'open the windows blinds', 'open the window blinds', 'open the big windows blinds',
  'open the big window blinds', 'open kids', 'open kid', 'tilt the blinds to 45', 'tilt the blinds to 50', 'tilt the blinds to 37', 'tilt glass 90', 'tilt the bay windows 15',
  'say hello on the lamps', 'whisper hi', 'are the lamps on', 'lamp status', 'anything quiet', '', '   ', '?!', 'please', 'jester', 'the', 'hey jester please', 'thanks',
  'what time is it', 'turn on the lights tomorrow', 'turn on the lights tonight', 'turn the lights off when i get home', 'lights off at 11pm', 'turn off the lights at 5:30 pm',
  'set the lights to 30 at 7', 'set the lights to 50 percent at noon', 'good night, see you tomorrow', 'lights on', 'LIGHTS ON', 'Lights On, Jester!', 'lights on please please',
  'lights on now thanks', 'and so um lights on', 'well okay lights on', 'can i get lights on', "i'd like lights on", 'would you lights on', 'will you turn on the lights',
  'turn on all the lights', 'turn on all of the lights', 'turn on all lights', 'turn on just the bedside lights', 'turn on some lights', 'turn on our lights', 'turn on the the lights',
  'turn on my bedside', 'turn on bedside', 'turn bedside on', 'turn bed on', 'turn the desk on', 'turn on deskside main', 'turn on college', 'turn on the dorm lights', 'turn on brexx',
  'turn on the brexx', 'turn on home', 'turn home on', 'turn on the home lights', 'kill the lights', 'kill the bedside lights', '“lights off”', '"lights off"', 'lights (off)', 'lights; off',
  'lights: off', 'lights-off', 'lights — off', 'lights\toff', 'lights off', 'lights　off', 'ΣΟΦΙΑ lights', 'lights ΟΔΟΣ', 'İstanbul lights on', 'straße lights on',
  'dim the lights to 3 0', 'dim the lights to thirty five', 'dim the lights to thirtyfive', 'dim the lights to 35.5', 'dim the lights to .5', 'dim the lights to 1e2',
  'dim the lights to 0x10', 'dim the lights to twenty one percent please', 'dim the lights to one', 'dim the lights to someone', 'dim the lights to a', 'dim the lights to percent'
];
for (const said of HAND) for (const set of Object.keys(SETS)) sentences.get(set).add(said);

for (const [set, said] of sentences) {
  const view = scriptsView({ list: () => SETS[set].blocks, scenes: () => SETS[set].scenes });
  for (const sentence of said) {
    const found = matchWords(sentence, SETS[set].blocks);
    vectors.match.push({ set, said: sentence, words: found, steps: view.match(sentence) });
  }
}

// MARK: The pieces, each on its own

const PLAIN = [...HAND, 'Hey, OK, so — the lights!', 'can you please please turn on', 'jester jester', 'please thanks', 'now now now', 'thank you jester', 'for me for me', 'lights 50%', 'lights 50 %', '50%%', '%',
  'a-b-c', '(hi)', 'what’s up', '‘quoted’', 'ALL CAPS', 'the my a an all of our please some just', 'some just all', 'İ', 'Σ', 'ΑΣ', 'ΑΣ ΑΣ', 'ΑΣ.', 'aΣb', 'Σa', 'x y', 'x\u0085y',
  'x﻿y', 'x​y', 'x᠎y', 'tab\tbed', 'line\nbreak', 'cr\rlf', ' lead', 'trail ', 'em—dash', 'en–dash', 'okay alright well so and um uh lights', 'all right lights',
  'lights right now please thanks', 'lights for me jester', "let's go", 'i want i want', 'can you could you would you', 'café lights', 'naïve', '🙂 lights 🙂', '1,000 lights', '3.5 lights',
  'one:two', 'go ahead and go ahead and'];
for (const said of PLAIN) vectors.plain.push({ said, words: plainWords(said) });

const NUMBERS = ['0', '7', '007', '42', '100', '1000', '12345678901234567890', '3.5', '-5', '+5', '1e2', 'thirty five', 'thirty-five', 'Thirty Five', 'a hundred', 'an hundred', 'one hundred', 'one hundred and five',
  'hundred', 'two hundred', 'five hundred twenty', 'twenty hundred', 'zero', 'nineteen', 'ninety nine', 'a', 'an', 'and', 'percent', '50 percent', '50%', '%', 'fifty%', '', '  ', 'one two', 'one ten',
  'eleventy', 'one, two', 'one-hundred', 'A', 'twenty five percent', '25 percent', 'half', 'max', '١٢', '１２', 'one 5', '5 one', 'and and', 'twelve hundred'];
for (const text of NUMBERS) vectors.number.push({ text, n: numberFrom(text) });

const TIMED = ['at 7', 'at 7pm', 'at 7 pm', 'at 12', 'at 13', 'at 0', 'at 10:30', 'at 23:59', 'at 24:00', 'at 7:61', 'at 50', 'at 50 percent', 'at 5%', 'at 5 per cent', 'at 5 percent', 'at five', 'at five hundred',
  'at five percent', 'at noon', 'at midnight', 'at Midnight', 'AT NOON', 'in 10 minutes', 'in 10 mins', 'in an hour', 'in half an hour', 'in a sec', 'in twenty seconds', 'in 5', 'in 5.', 'in 5 please',
  'in 1000', 'tonight', 'tomorrow', 'this evening', 'this morning', 'at 5 o’clock', "at 5 o'clock", 'oclock', '5 a.m.', '5am', '11 pm', '11:30pm', 'when i get home', 'when I wake up', 'when i leave',
  'good night, see you tomorrow', 'see ya tonight', 'talk to you tomorrow', 'until tomorrow', 'til tomorrow', "'til tomorrow", 'see you tomorrow and turn off the lights at 7', 'chat with you guys tomorrow',
  'turn on the lights', 'set the lights at 50', 'at 1 2', 'that 7', 'cat 7', 'at7', 'at 7a', 'at 3:15:00', 'tomorrowland', 'in 10 minuteslater', 'éat 5', 'at 5é', 'at ７', 'see you tomorrow at 7'];
for (const said of TIMED) vectors.timed.push({ said, timed: timedWords(said) });

const GREETINGS = ['goodnight', 'Good Night', 'good  night', ' good morning ', 'goodevening', 'good afternoon', 'goodbye', 'good bye', 'bye', 'Bye', 'see you', 'see ya', 'Night Night', 'night  night', 'night',
  'good nights', 'movie', '', 'GOOD MORNING', 'good\tmorning', 'Σ', 'good night'];
for (const name of GREETINGS) vectors.greeting.push({ name, greeting: greetingOf(name) });

const SCENE_NAMES = ['goodnight', 'Movie', 'Deep Focus', 'Good Morning', 'see ya', 'lights out', 'Night  Night', '', '!!', 'the', 'Movie Night', 'TV-time'];
const SCENE_SAID = ['goodnight', 'good night', 'Good night.', 'run goodnight', 'run good night', 'the goodnight scene', 'goodnight mode', 'goodnight time', 'goodnight lights', 'start movie', 'movie',
  'movie time', 'movie scene', 'movie mode', 'movie lights', 'movie please', 'play movie', 'put on movie', 'turn on movie', 'switch to movie', 'go to movie', 'use movie', 'make it movie', 'activate movie',
  'do movie', 'set movie', 'run the movie scene', 'deep focus', 'deepfocus', 'Deep-Focus', 'start deep focus mode', 'good morning', 'see ya', 'lights out', 'lights out please', 'turn off movie', 'movie night',
  'movie nights', 'tv time', 'tv time time', 'start tv time', '', 'the', 'night night', 'nightnight', 'run run movie', 'run', 'hey jester movie time thanks'];
for (const name of SCENE_NAMES) for (const said of SCENE_SAID) vectors.scene.push({ said, name, asked: sceneAsked(said, name) });

// MARK: Steps, ask first, and what's said after

const blocksOf = (set) => SETS[set].blocks;
const STEP_VALUES = [undefined, null, 0, 1, 2.26, 2.25, 4.75, 5, '5', ' 5 ', '5%', '50%', '0x5', '1e1', '', 'abc', true, false, 'Red', 'red', 'RED', ' red ', 'hdmi1', 'HDMI 1', 'Party', 'warmwhite', 'Deep Blue',
  -20, -12.5, -7.5, 7.5, 15, 16, 34, 33.5, 66.9, 67, 100, 101, 1, 'The Office', '  The   Office ', '-x', 'x'.repeat(101), 'x'.repeat(100), 'a\u0007b', 'tab\there', 1e21, 0.1, 1 / 3, [1, 2], {}];
const STEP_AIMS = [undefined, '', 'all', 'All', 'everything', 'reading', 'Reading', 'READING', 'book lamp', 'tall lamp', 'Kitchen Island', 'kitchen island', 'island', 'glass', 'dyson', 'corner', 'nope', 'Bedside', 'bed',
  'Krish’s Bedroom', 'home', 'windows', 'big windows', 'Brown secondary', 'x'.repeat(50)];
for (const [set, { blocks }] of Object.entries(SETS)) {
  if (set === 'both') continue;
  for (const { id, manifest } of blocks) {
    for (const control of [...manifest.controls, { id: 'missing' }, { id: 'ç'.repeat(45) }]) {
      for (const value of STEP_VALUES) {
        const aim = pick(STEP_AIMS);
        const step = { control: control.id, ...(value !== undefined ? { value } : {}), ...(aim !== undefined ? { aim } : {}) };
        const built = stepArgs(manifest, step);
        vectors.step.push({ set, block: id, step, built: built.ok ? { ok: true, args: built.args, control: built.control.id, value: num(built.value), name: built.name, aim: built.aim ? built.aim.value : null } : built, done: built.ok ? doneLine(manifest, built) : null, said: built.ok ? aimSaid(manifest, built.aim) : null });
      }
      if (control.kind === 'slider') {
        const built = stepArgs(manifest, { control: control.id, value: control.min, drag: true });
        vectors.step.push({ set, block: id, step: { control: control.id, value: control.min, drag: true }, built: built.ok ? { ok: true, args: built.args, control: built.control.id, value: num(built.value), name: built.name, aim: built.aim ? built.aim.value : null } : built, done: built.ok ? doneLine(manifest, built) : null, said: built.ok ? aimSaid(manifest, built.aim) : null });
      }
    }
  }
}

for (const [set, { blocks, scenes }] of Object.entries(SETS)) {
  const view = scriptsView({ list: () => blocks, scenes: () => scenes });
  const lists = [];
  for (const { id, manifest } of blocks) for (const control of manifest.controls) lists.push([{ script: id, control: control.id, ...(control.kind === 'slider' ? { value: control.max } : control.kind === 'choices' ? { value: control.choices[0].value } : control.kind === 'text' ? { value: 'Words' } : {}), ...(manifest.aim && rand() < 0.5 ? { aim: manifest.aim.choices.at(-1).value } : {}) }]);
  for (const scene of scenes) lists.push([{ scene: scene.id }]);
  lists.push([{ scene: 'nope' }], [{ script: 'nope', control: 'x' }], [{ script: blocks[0]?.id, control: 'nope' }], []);
  for (let i = 0; i < 30; i++) lists.push([pick(lists)[0], pick(lists)[0]].filter(Boolean));
  for (const steps of lists) vectors.asks.push({ set, steps, asksFirst: view.asksFirst(steps), label: view.label(steps) });
}

/** The ways a run ends: what a program prints, and how it exits. */
const STATUS = JSON.stringify({ summary: 'On, 3 of 5', say: 'Three of the lights are on.', where: 'Home', values: { power: true, brightness: 40, name: 'x'.repeat(50), bad_key: null, 'no way': 1, nested: { a: 1 } }, by: { Bedside: { summary: 'On', say: 'The bedside lights are on at 40%.' }, 'Krish’s Bedroom': { summary: 'Off' }, reading: { say: '' }, READING: { summary: 'Later wins' }, 10: { summary: 'ten' }, 2: { summary: 'two' } } });
const OUTS = [
  { code: 0, out: '', err: '' },
  { code: 0, out: 'done\n', err: '' },
  { code: 0, out: '✓ Bedside: on\n✗ Black: no answer\n? Brown main: not confirmed\n✘ Black: again\n→ Desk: sent\n', err: '' },
  { code: 0, out: '✓ Bedside: on\n✓ Desk: on', err: '' },
  { code: 0, out: '  ✗   Kitchen Island  :   timed out  \n✗ : nothing\n✗ ' + 'n'.repeat(70) + ': long\nnot a line ✗ X: y', err: '' },
  { code: 0, out: STATUS, err: '' },
  { code: 0, out: `Reading...\n${STATUS}\ntrailing`, err: '' },
  { code: 0, out: '{"say": "Playing Modern Family on Hulu."}', err: '' },
  { code: 0, out: '{"summary": "Opened Hulu, title not found"}', err: '' },
  { code: 0, out: '{"say": "", "summary": ""}', err: '' },
  { code: 0, out: '{not json}', err: '' },
  { code: 0, out: '[1, 2, 3]', err: '' },
  { code: 0, out: 'Roku Projector (Vankyo 3RFlip, Roku OS 15.2.4)\n  Power:    On\n\n  App:   Hulu\n4\n5\n6\n7\n8\n9\n10', err: '' },
  { code: 0, out: 'x'.repeat(500), err: '' },
  { code: 0, out: '{"by": {"bedside": {"say": "Bedside is off."}}}', err: '' },
  { code: 0, out: '{"say": "  spaced   out  ", "where": 5, "by": []}', err: '' },
  { code: 1, out: '', err: 'lights: Couldn\'t hear any bulbs from "141 Main St". Check they have power and are near.\n' },
  { code: 1, out: '', err: 'lamp-ctl: error: bad level' },
  { code: 1, out: '', err: 'LAMP-CTL: Error: shouting' },
  { code: 1, out: '', err: 'error: plain error' },
  { code: 1, out: '', err: 'Error: That needs your Mac.\n' },
  { code: 2, out: '', err: "This phone doesn't have Lamps's settings yet. That needs your Mac.\n" },
  { code: 2, out: '', err: 'usage: lamp-ctl [-h] {on,off}\nlamp-ctl: error: argument: invalid choice\n' },
  { code: 1, out: '', err: 'Traceback (most recent call last):\n  File "lamp.py", line 3, in <module>\n    boom()\nValueError: nope\n' },
  { code: 1, out: 'partial out', err: '' },
  { code: 1, out: '', err: '' },
  { code: 124, out: 'connecting...', err: 'Lamps took longer than 12 seconds, so Jester stopped it.' },
  { code: 124, out: '', err: '' },
  { code: 3, out: '', err: 'First sentence! Second sentence. third? Fourth.' },
  { code: 3, out: '', err: 'Ends with no stop' },
  { code: 3, out: '', err: 'e.g. Something. And more' },
  { code: 3, out: '', err: 'y'.repeat(200) },
  { code: 3, out: '', err: 'my.fan(v2): oops' },
  { code: 3, out: '', err: 'my.fan(v2).py: oops' },
  { code: 3, out: '', err: 'fan+: plus' },
  { code: 0, out: '{"say": "A"}{"say": "B"}', err: '' },
  { code: 0, out: '{"summary": "Ünïcödé ✓", "say": "\\u00e9t\\u00e9", "values": {"0": 1, "b": 2, "a": 3}}', err: '' },
  { code: 0, out: '{"by": {"Glass": {"summary": "glass part"}, "glass": {"say": "lower wins"}}}', err: '' },
  { code: 0, out: '{"say": 5, "summary": ["x"]}', err: '' },
  { code: 0, out: '{"say": "dup", "say": "second"}', err: '' }
];
for (const [set, { blocks }] of Object.entries(SETS)) {
  if (set === 'both') continue;
  for (const { id, manifest } of blocks) {
    for (const control of manifest.controls) {
      const value = control.kind === 'slider' ? control.min + control.step : control.kind === 'choices' ? control.choices.at(-1).value : control.kind === 'text' ? 'Modern Family' : undefined;
      const aimsHere = manifest.aim ? [undefined, ...manifest.aim.choices.filter((choice) => choice.value).slice(0, 3).map((choice) => choice.value)] : [undefined];
      for (const aim of aimsHere) {
        const step = { control: control.id, ...(value !== undefined ? { value } : {}), ...(aim ? { aim } : {}) };
        const built = stepArgs(manifest, step);
        if (!built.ok) throw new Error(`a step for the outcomes didn't build: ${built.why}`);
        for (const result of OUTS) vectors.outcome.push({ set, block: id, step, result, outcome: outcomeOf(manifest, built, result) });
      }
    }
  }
}

for (const manifest of [...real.map((block) => block.manifest), lamps, fan, blinds]) for (const result of OUTS) vectors.failure.push({ manifest: { name: manifest.name, run: manifest.run }, result, line: failureLine(manifest, result) });
for (const run of ['a/b/', 'prog', 'x.PY', 'x.tar.gz', 'dir.d/prog', 'ünï.sh', 'a/b/c.']) for (const result of OUTS.slice(16, 24)) vectors.failure.push({ manifest: { name: 'N', run }, result, line: failureLine({ name: 'N', run }, result) });

const SOURCES = [...OUTS.map((result) => result.out), '{}', '{"by": null}', '{"by": {"A": 1, "b": "x"}}', '{"values": {"' + 'k'.repeat(33) + '": 1, "ok-key_1": "v", "x": true, "y": null, "z": [1]}}', '}{', '{', 'no braces', '{"a": 1e400}', '{"say": "\\ud83d\\ude00"}', '{"by": {"' + 'K'.repeat(70) + '": {}}}'];
for (const source of SOURCES) {
  const state = stateIn(source);
  vectors.state.push({ source, state });
  for (const aim of [null, { value: '', label: 'All' }, { value: 'Bedside', label: 'Bedside' }, { value: 'Krish’s Bedroom', label: 'x' }, { value: 'nope', label: 'Glass' }, { value: 'READING', label: 'r' }, { value: '10', label: '' }]) {
    vectors.state.push({ source, aim, part: stateFor(state, aim) });
  }
}
for (const result of OUTS) vectors.lines.push({ out: result.out, lines: resultLines(result.out) });

const OUTCOME_SETS = [[], [{ ok: true, text: 'A.' }], [{ ok: true, text: 'A.' }, { ok: true, text: 'A.' }, { ok: true, text: 'B.' }], [{ ok: true, text: '' }], [{ ok: false, text: 'Bad.' }, { ok: true, text: 'Good.' }, { ok: false, text: 'Bad.' }], [{ ok: false, text: '' }], [{ ok: true, text: 'x' }, { ok: false, text: 'y' }, { ok: false, text: 'z' }]];
for (const outcomes of OUTCOME_SETS) {
  vectors.all.push({ outcomes, all: allOutcome(outcomes) });
  for (const name of ['goodnight', 'Movie', 'Good Morning', 'see ya', 'Night  Night', 'bye now']) vectors.sceneOut.push({ scene: { name }, outcomes, out: sceneOutcome({ name }, outcomes) });
}

for (const { manifest } of [...SETS.made.blocks, ...real]) {
  for (const control of manifest.controls) {
    if (control.kind === 'slider') for (const value of [...STEP_VALUES, control.min, control.max, control.min - 0.0001, control.max + 1e-9, '  12%', '12 %', '%', 'Infinity', '-Infinity', '0b11', '0o7', '1_0', '.5', '5.', '+5', '-0', '0.0000001', 'NaN']) vectors.slider.push({ control, value: opt(value), n: num(sliderValue(control, value)) });
    if (control.kind === 'choices') for (const value of [...STEP_VALUES, ...control.choices.flatMap((choice) => [choice.value, choice.label.toLowerCase()])]) vectors.choice.push({ control, value: opt(value), choice: choiceOf(control, value) });
    if (control.kind === 'text') for (const value of STEP_VALUES) vectors.text.push({ control, value: opt(value), text: textValue(control, value) });
  }
  if (manifest.aim) for (const value of [...STEP_AIMS, null, 5, 'Bedside Main', 'bedside main', 'BED SIDE']) vectors.aim.push({ manifest, value: opt(value), choice: aimChoice(manifest, value) });
}

// JS's own way of writing a number down, and of reading one, which the Swift copies (String(n), Number(s)).
const NUMS = [0, -0, 1, -1, 0.1, 0.2 + 0.1, 1 / 3, 2 / 3, 100, 1e20, 1e21, 1.5e21, 123456789012345680000, 1e-6, 1e-7, 1.5e-7, 0.000001, 0.0000015, 2 ** 53, 2 ** 53 + 2, 5e-324, 1.7976931348623157e308, 12.5, -12.5, 0.5, 33.333333, 4.35, 1234.5678, 1e15, 1e16, 1e17, 99.99999999999999];
for (let i = 0; i < 200; i++) NUMS.push(Number(((rand() - 0.5) * 10 ** Math.floor(rand() * 30 - 12)).toPrecision(1 + Math.floor(rand() * 17))));
for (const n of NUMS) vectors.jsString.push({ n: num(n), s: String(n) });
const STRS = ['', ' ', '5', ' 5 ', '+5', '-5', '5.', '.5', '.', '-.5', '1e3', '1E-3', '1e', 'e3', '0x1A', '0X1a', '-0x1A', '0b101', '0o17', '0B1', '0O8', 'Infinity', '-Infinity', '+Infinity', 'infinity', 'NaN', '1_000', '5px', '00012', '1.2.3', ' 5 ', ' 5', '5﻿', '１２', '0x', '1e400', '-1e400', '9007199254740993', '0.1e-400'];
for (const s of STRS) vectors.jsNumber.push({ s, n: num(Number(s)) });

process.stdout.write(JSON.stringify(vectors));

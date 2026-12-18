/**
 * A script folder's jester.json: what its block in Controls holds, and what
 * each button, slider or choice runs (the user, 2026-11-18: "attach a folder
 * for scripts for him to execute", "a block for lights and then turn them off
 * and control their brightness and white level"). Pure: text in, a checked
 * manifest and what was wrong with it out, or a step in and the arguments out.
 *
 *   {
 *     "jester": 1,
 *     "name": "Lights", "icon": "bulb", "about": "What it does, in a sentence.",
 *     "run": "lights",                       the program, inside the folder
 *     "timeout": 30,                         seconds a command may take
 *     "serve": ["serve"],                    optional: stays running and takes commands as JSON lines (script-runner.js)
 *     "status": ["status", "--json"],        optional: prints what's on now, as JSON (stateIn)
 *     "phone": {"kind": "roku-ecp",          optional: his iPhone app can run it too, without the Mac (phone-hands.js):
 *               "share": ["roku_config.json"]}  `kind` is which of the app's own programs imitates this one, and `share`
 *                                            the folder's files it needs, sealed on the Mac for the phone alone; or a
 *                                            file from elsewhere on the Mac, named for the phone:
 *                                            {"as": "config.json", "from": "~/.config/cync-lights/config.json"}
 *     "aim": {                               optional: chips that aim every control at a part of it
 *       "label": "Which lights",
 *       "all": "lights",                     what all of them are called when no chip is picked ("Lights off.")
 *       "choices": [{"label": "Bedside", "value": "Bedside", "said": "Bedside lights", "chip": true, "words": ["bed"]}]
 *     },
 *     "controls": [
 *       {"id": "off", "kind": "button", "label": "Off", "args": ["off", "{aim}"], "lit": {"power": false},
 *        "done": "{aim} off.", "words": ["turn off the {aim?} lights", "{aim?} lights off"]},
 *       {"id": "brightness", "kind": "slider", "label": "Brightness", "min": 1, "max": 100, "unit": "%",
 *        "track": "brightness", "args": ["brightness", "{value}", "{aim}"], "drag": ["--quick"],
 *        "done": "{aim} at {value}%.", "words": ["dim the {aim?} lights to {value}"]},
 *       {"id": "color", "kind": "choices", "label": "Color", "choices": [{"label": "Red", "value": "red", "color": "#ff453a"}],
 *        "args": ["color", "{value}", "{aim}"], "done": "{aim} {name}.", "words": ["make the {aim?} lights {value}"]},
 *       {"id": "status", "kind": "ask", "label": "What's on", "args": ["status", "--json"],
 *        "words": ["are the {aim?} lights on"]},
 *       {"id": "play", "kind": "text", "label": "Play", "hint": "A show or movie", "args": ["play", "{value}"],
 *        "words": ["play {value} on the projector"]}
 *     ]
 *   }
 *
 * A step is only ever a control's id, a value and an aim: the arguments are the
 * manifest's own, with `{value}` and `{aim}` filled in from what the manifest
 * allows (a number in the slider's range, one of the choices, one of the aim's
 * values, or for a "text" control the words themselves, a title or a name, as
 * one argument). Nothing a model or a page says becomes an argument of its own,
 * and the program is never run through a shell (script-runner.js). An `{aim}`
 * with nothing picked is left out, so "lights off" acts on all of them.
 *
 * A "text" control is for what no list could hold (the user, 2026-12-08: "open up Hulu and go to Modern Family", and
 * the projector's script could play any title by name, but no button, slider or choice could carry one, so it was
 * dropped). What it prints as JSON ({"say": …}) is how it went, told to his model; without it, its "done" line.
 */

export const MANIFEST_FILE = 'jester.json';
export const ICONS = Object.freeze(['script', 'bulb', 'plug', 'fan', 'speaker', 'tv', 'lock', 'blinds', 'thermostat', 'music', 'power', 'bolt', 'camera', 'desktop', 'sparkle', 'home']);
export const KINDS = Object.freeze(['button', 'slider', 'choices', 'ask', 'text']);
const TRACKS = new Set(['brightness', 'warmth', 'plain']);
const LIMITS = Object.freeze({ name: 40, about: 240, label: 32, args: 24, arg: 200, controls: 24, choices: 40, words: 30, word: 80, done: 120, timeout: 300, hint: 40, value: 100 });

/**
 * A "text" control's words as they're given to the script: one argument, spaces made single, nothing unprintable.
 * @returns {{ok:true, value:string} | {ok:false, why:string}}
 */
export function textValue(control, value) {
  const words = typeof value === 'string' || typeof value === 'number' ? String(value).replace(/[\u0000-\u001f\u007f-\u009f]+/g, ' ').replace(/\s+/g, ' ').trim() : '';
  if (!words) return { ok: false, why: `${control.label} needs words to go with it${control.hint ? ` (${control.hint.toLowerCase()})` : ''}.` };
  // An argument starting with a dash is an option to most programs, not words.
  if (words.startsWith('-')) return { ok: false, why: `${control.label} can’t start with a dash.` };
  if (words.length > LIMITS.value) return { ok: false, why: `${control.label} takes ${LIMITS.value} characters at most.` };
  return { ok: true, value: words };
}
const ID = /^[a-z0-9][a-z0-9-]{0,31}$/;

/**
 * What his iPhone app can imitate (phone-hands.js): its own program for each, given the same arguments the Mac's
 * would be. One the server doesn't know is never sent to a phone.
 */
export const PHONE_KINDS = Object.freeze(['roku-ecp', 'cync-ble']);
/** At most this many of a folder's files go to the phone, each at most PHONE_SHARE_BYTES when read on the Mac. */
export const PHONE_SHARE_MOST = 4;
export const PHONE_SHARE_BYTES = 64 * 1024;

/**
 * A file a manifest shares with the phone, if it's a plain name in the folder: no folders, nothing hidden, no way out.
 * @returns {string} '' when it isn't one
 */
export function shareName(name) {
  const given = typeof name === 'string' ? name.trim() : '';
  if (!given || given.length > 100 || /[/\\\u0000-\u001f]/.test(given) || given.startsWith('.') || given.includes('..')) return '';
  return given;
}

/** Where a shared file from outside the folder is read on the Mac: an absolute path, or one in the home folder. */
const SHARE_FROM_MOST = 1024;
export function shareFrom(from) {
  const given = typeof from === 'string' ? from.trim() : '';
  if (!given || given.length > SHARE_FROM_MOST || /[\u0000-\u001f]/.test(given)) return '';
  if (!given.startsWith('/') && !given.startsWith('~/')) return '';
  // No ".." anywhere: what's named is what's read (its links are followed on the Mac, through realpath).
  if (given.split('/').some((part) => part === '..')) return '';
  return given;
}

/**
 * One of a manifest's shared files as it's read on the Mac (phone-hands.js sealBoxes): its name for the phone (`as`),
 * and where it's read from (`from`: '' for a file directly in the folder, named the same). Null for one that isn't.
 * @returns {{as:string, from:string}|null}
 */
export function shareOf(item) {
  if (typeof item === 'string') {
    const as = shareName(item);
    return as ? { as, from: '' } : null;
  }
  if (!item || typeof item !== 'object' || Array.isArray(item)) return null;
  const as = shareName(item.as);
  if (!as) return null;
  if (item.from === undefined || item.from === null || item.from === '') return { as, from: '' };
  const from = shareFrom(item.from);
  return from ? { as, from } : null;
}

/**
 * A manifest's "phone", checked: a kind the server knows and the files it may share. Anything wrong drops the key
 * alone, with why: the manifest is as good as it was without it. A file in the folder stays its name (as it always
 * was); one from elsewhere is {as, from}.
 * @returns {{phone:{kind:string, share:(string|{as:string, from:string})[]}|null, problems:string[]}}
 */
export function phoneIn(raw) {
  if (raw === undefined || raw === null) return { phone: null, problems: [] };
  const kind = typeof raw?.kind === 'string' ? raw.kind.trim() : '';
  if (!PHONE_KINDS.includes(kind)) return { phone: null, problems: [`Its “phone” says ${kind ? `“${kind.slice(0, 40)}”` : 'no kind'}, which isn’t one Jester’s phone app knows, so no phone will run it.`] };
  const problems = [];
  const share = [];
  for (const item of Array.isArray(raw.share) ? raw.share : []) {
    const good = shareOf(item);
    const shown = (typeof item === 'string' ? item : JSON.stringify(item) ?? '').slice(0, 40);
    if (!good) problems.push(typeof item === 'string' || !item?.from ? `Its “phone” shares “${shown}”, which isn’t a file’s name in the folder, so it was left out.` : `Its “phone” shares “${shown}”, which isn’t a file’s full path (or one starting ~/), so it was left out.`);
    else if (share.length >= PHONE_SHARE_MOST) problems.push(`Its “phone” shares ${PHONE_SHARE_MOST} files at most, so “${good.as.slice(0, 40)}” was left out.`);
    else if (!share.some((had) => (typeof had === 'string' ? had : had.as) === good.as)) share.push(good.from ? good : good.as);
  }
  return { phone: { kind, share }, problems };
}

const text = (value, most) => (typeof value === 'string' ? value.replace(/\s+/g, ' ').trim().slice(0, most) : '');
const strings = (value, most, each) => (Array.isArray(value) ? value.filter((item) => typeof item === 'string').map((item) => item.slice(0, each)).slice(0, most) : null);
const finite = (value) => (typeof value === 'number' && Number.isFinite(value) ? value : typeof value === 'string' && value.trim() && Number.isFinite(Number(value)) ? Number(value) : NaN);
/** "Brightness" → "brightness": an id from a label, for controls the draft didn't give one. */
export const slug = (value) => String(value ?? '').toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 32) || 'x';

/**
 * The program's path as the manifest gives it, if it stays inside the folder: relative, with no `..` out of it.
 * @returns {string} '' when it doesn't
 */
export function insidePath(run) {
  const rel = String(run ?? '').trim().replace(/^\.\/+/, '');
  if (!rel || rel.startsWith('/') || rel.startsWith('~') || /^[A-Za-z]:[\\/]/.test(rel) || rel.includes('\0')) return '';
  const parts = rel.split(/[\\/]+/);
  if (parts.some((part) => part === '..' || part === '')) return '';
  return parts.join('/');
}

/** What runs each kind of file, as a command line may name it before the file, by the endings it runs. */
const RUNS = [
  [/^python[0-9.]*$/, /\.py$/i],
  [/^(?:node|nodejs)$/, /\.(?:js|mjs|cjs)$/i],
  [/^(?:bash|sh|zsh)$/, /\.(?:sh|bash|zsh)$/i],
  [/^ruby$/, /\.rb$/i],
  [/^osascript$/, /\.(?:applescript|scpt)$/i],
  [/^(?:pwsh|powershell)(?:\.exe)?$/i, /\.ps1$/i]
];

/**
 * The program's file, when a manifest gives it as it would be typed: "python3 roku.py" is roku.py, as are
 * "/usr/bin/env python3 roku.py", "python3 -u roku.py" and "./roku.py". Jester picks what runs a .py, .sh or .js file
 * itself (script-runner.js commandFor). A draft wrote "python3 roku.py" on 2026-12-01, from the script's own usage
 * lines, and every press of its buttons failed: "python3 roku.py isn’t in the folder."
 * @returns {string} the file, or what was given when it isn't a runner and its file
 */
export function programIn(run) {
  const given = String(run ?? '').trim();
  const parts = given.split(/\s+/);
  let at = /^(?:\/usr\/bin\/)?env$/.test(parts[0]) ? 1 : 0;
  const runs = RUNS.find(([runner]) => runner.test(String(parts[at] ?? '').split('/').at(-1)));
  if (!runs) return given.replace(/^\.\/+/, '');
  at += 1;
  while (/^-[A-Za-z]+$/.test(parts[at] ?? '')) at += 1;
  const rest = parts.slice(at).join(' ');
  // A file with a space in its name is one only when it's quoted: "-File x.ps1" after a flag's value isn't one.
  const quoted = /^(["'])(.+)\1$/.exec(rest);
  const file = (quoted ? quoted[2] : rest).replace(/^\.\/+/, '');
  return file && runs[1].test(file) && (quoted || !/\s/.test(file)) ? file : given;
}

/** Arguments with only `{value}` and `{aim}` in braces: anything else in braces would never be filled in. */
const goodArgs = (args) => !!args && args.length > 0 && args.every((arg) => !/\{(?!value\}|aim\})[^}]*\}/.test(arg));

/** A slider's or choice's spoken value names: [{at, name}], ascending. */
function namesIn(value, min, max) {
  if (!Array.isArray(value)) return [];
  return value
    .map((entry) => ({ at: finite(entry?.at), name: text(entry?.name, 24) }))
    .filter((entry) => Number.isFinite(entry.at) && entry.at >= min && entry.at <= max && entry.name)
    .sort((a, b) => a.at - b.at)
    .slice(0, 12);
}

/** Words that ask for a control: phrases, or {say, value} with the value fixed ("make the lights warm" → 0). */
function wordsIn(value) {
  if (!Array.isArray(value)) return [];
  return value
    .map((entry) => (typeof entry === 'string' ? { say: text(entry, LIMITS.word) } : { say: text(entry?.say, LIMITS.word), ...(entry && 'value' in entry ? { value: entry.value } : {}) }))
    .filter((entry) => entry.say)
    .slice(0, LIMITS.words);
}

const lit = (value) =>
  value && typeof value === 'object' && !Array.isArray(value)
    ? Object.fromEntries(Object.entries(value).filter(([key, want]) => /^[\w-]{1,32}$/.test(key) && ['boolean', 'number', 'string'].includes(typeof want)).slice(0, 4))
    : null;

/**
 * A checked manifest, with what was wrong: a control that can't be run is dropped with a reason, and a manifest
 * with no name, no program inside the folder or no control left is no manifest (null).
 * @param {object} raw  jester.json, parsed, or a model's draft of it
 * @returns {{manifest:object|null, problems:string[]}}
 */
export function checkManifest(raw) {
  const problems = [];
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { manifest: null, problems: ['It isn’t a JSON object.'] };
  const name = text(raw.name, LIMITS.name);
  if (!name) problems.push('It has no name.');
  const run = insidePath(programIn(raw.run));
  if (!run) problems.push(raw.run ? `“${text(raw.run, 80)}” isn’t a program inside the folder.` : 'It doesn’t say which program to run.');
  const timeout = Math.min(Math.max(Math.round(finite(raw.timeout)) || 30, 1), LIMITS.timeout);
  const serve = strings(raw.serve, LIMITS.args, LIMITS.arg);
  const status = strings(raw.status, LIMITS.args, LIMITS.arg);
  let aim = null;
  if (raw.aim && typeof raw.aim === 'object') {
    const seen = new Set();
    const choices = (Array.isArray(raw.aim.choices) ? raw.aim.choices : [])
      .map((choice) => ({ label: text(choice?.label, LIMITS.label), value: typeof choice?.value === 'string' ? choice.value.trim().slice(0, 60) : '', said: text(choice?.said, 40), chip: choice?.chip !== false, words: strings(choice?.words, 8, 40)?.map((word) => word.trim()).filter(Boolean) || [] }))
      .filter((choice) => choice.label && !/^-/.test(choice.value) && !seen.has(choice.value.toLowerCase()) && seen.add(choice.value.toLowerCase()))
      .slice(0, LIMITS.choices);
    if (choices.length) {
      // "All" is the empty value: a manifest that doesn't list it gets it first.
      if (!choices.some((choice) => choice.value === '')) choices.unshift({ label: 'All', value: '', said: '', chip: true, words: [] });
      aim = { label: text(raw.aim.label, LIMITS.label) || 'Which', all: text(raw.aim.all, 40), choices };
    }
  }
  const ids = new Set();
  const controls = [];
  for (const [index, entry] of (Array.isArray(raw.controls) ? raw.controls : []).slice(0, LIMITS.controls).entries()) {
    const label = text(entry?.label, LIMITS.label);
    const kind = KINDS.includes(entry?.kind) ? entry.kind : '';
    const where = `Control ${index + 1}${label ? ` (“${label}”)` : ''}`;
    if (!label || !kind) {
      problems.push(`${where} has no ${label ? 'kind' : 'label'}, so it was left out.`);
      continue;
    }
    let id = ID.test(String(entry.id ?? '')) ? entry.id : slug(entry.id || label);
    while (ids.has(id)) id = `${id.slice(0, 29)}-${ids.size}`;
    const args = strings(entry.args, LIMITS.args, LIMITS.arg);
    if (!goodArgs(args)) {
      problems.push(`${where} has no command to run, so it was left out.`);
      continue;
    }
    const usesValue = args.some((arg) => arg.includes('{value}'));
    const control = { id, kind, label, args, askFirst: entry.askFirst === true, done: text(entry.done, LIMITS.done), words: wordsIn(entry.words) };
    if (kind === 'slider') {
      const min = finite(entry.min);
      const max = finite(entry.max);
      if (!Number.isFinite(min) || !Number.isFinite(max) || min >= max || !usesValue) {
        problems.push(`${where} is a slider without a range or a {value} in its command, so it was left out.`);
        continue;
      }
      const step = finite(entry.step) > 0 ? finite(entry.step) : 1;
      Object.assign(control, { min, max, step, unit: text(entry.unit, 4), low: text(entry.low, 14), high: text(entry.high, 14), track: TRACKS.has(entry.track) ? entry.track : 'plain', drag: strings(entry.drag, 4, 40) || [], names: namesIn(entry.names, min, max) });
    } else if (kind === 'choices') {
      const seen = new Set();
      const choices = (Array.isArray(entry.choices) ? entry.choices : [])
        .map((choice) => ({ label: text(choice?.label, LIMITS.label), value: typeof choice?.value === 'string' ? choice.value.trim().slice(0, 60) : '', ...(/^#[0-9a-f]{6}$/i.test(String(choice?.color ?? '')) ? { color: choice.color.toLowerCase() } : {}) }))
        .filter((choice) => choice.label && choice.value && !/^-/.test(choice.value) && !seen.has(choice.value.toLowerCase()) && seen.add(choice.value.toLowerCase()))
        .slice(0, LIMITS.choices);
      if (!choices.length || !usesValue) {
        problems.push(`${where} has no choices or no {value} in its command, so it was left out.`);
        continue;
      }
      control.choices = choices;
    } else if (kind === 'text') {
      if (!usesValue) {
        problems.push(`${where} takes words but has no {value} in its command, so it was left out.`);
        continue;
      }
      const hint = text(entry.hint, LIMITS.hint);
      if (hint) control.hint = hint;
    } else if (usesValue) {
      problems.push(`${where} is a ${kind} but its command needs a {value}, so it was left out.`);
      continue;
    }
    if (kind === 'button') {
      const shows = lit(entry.lit);
      if (shows && Object.keys(shows).length) control.lit = shows;
    }
    ids.add(id);
    controls.push(control);
  }
  if (!controls.length) problems.push('It has no controls Jester can run.');
  const phone = phoneIn(raw.phone);
  problems.push(...phone.problems);
  const manifest = name && run && controls.length
    ? { jester: 1, name, icon: ICONS.includes(raw.icon) ? raw.icon : 'script', about: text(raw.about, LIMITS.about), run, timeout, ...(serve?.length ? { serve } : {}), ...(status?.length ? { status } : {}), ...(phone.phone ? { phone: phone.phone } : {}), ...(aim ? { aim } : {}), controls }
    : null;
  return { manifest, problems };
}

/** jester.json's text, parsed and checked. */
export function readManifest(source) {
  try {
    return checkManifest(JSON.parse(String(source)));
  } catch (err) {
    return { manifest: null, problems: [`jester.json isn’t valid JSON (${String(err.message).slice(0, 120)}).`] };
  }
}

/** A manifest as it's written back to jester.json: two-space JSON, what's at its defaults left out. */
export function manifestText(manifest) {
  const control = ({ askFirst, done, words, drag, names, step, unit, low, high, track, lit: shows, ...rest }) => ({
    ...rest,
    ...(rest.kind === 'slider' ? { ...(step !== 1 ? { step } : {}), ...(unit ? { unit } : {}), ...(low ? { low } : {}), ...(high ? { high } : {}), ...(track && track !== 'plain' ? { track } : {}), ...(drag?.length ? { drag } : {}), ...(names?.length ? { names } : {}) } : {}),
    ...(shows ? { lit: shows } : {}),
    ...(done ? { done } : {}),
    ...(words?.length ? { words: words.map((word) => ('value' in word ? word : word.say)) } : {}),
    ...(askFirst ? { askFirst: true } : {})
  });
  const aim = manifest.aim && {
    label: manifest.aim.label,
    ...(manifest.aim.all ? { all: manifest.aim.all } : {}),
    choices: manifest.aim.choices.map(({ label, value, said, chip, words }) => ({ label, value, ...(said ? { said } : {}), ...(chip ? {} : { chip: false }), ...(words?.length ? { words } : {}) }))
  };
  const { controls, aim: _aim, ...rest } = manifest;
  return `${JSON.stringify({ ...rest, ...(aim ? { aim } : {}), controls: controls.map(control) }, null, 2)}\n`;
}

/** The aim choice a value names: by value or label, any case; '' and "all" are all of them. */
export function aimChoice(manifest, value) {
  if (!manifest.aim) return null;
  const want = String(value ?? '').trim().toLowerCase();
  if (!want || want === 'all' || want === 'everything') return manifest.aim.choices.find((choice) => choice.value === '') || null;
  return manifest.aim.choices.find((choice) => choice.value.toLowerCase() === want || choice.label.toLowerCase() === want || choice.words.some((word) => word.toLowerCase() === want)) || null;
}

/** A choice of a control's, by value or label, any case. */
export const choiceOf = (control, value) => {
  const want = String(value ?? '').trim().toLowerCase();
  return want ? control.choices?.find((choice) => choice.value.toLowerCase() === want || choice.label.toLowerCase() === want) || null : null;
};

/** A slider's value as a number in its range, on its steps, or NaN. */
export function sliderValue(control, value) {
  const number = finite(typeof value === 'string' ? value.replace(/%$/, '').trim() : value);
  if (!Number.isFinite(number) || number < control.min || number > control.max) return NaN;
  const stepped = control.min + Math.round((number - control.min) / control.step) * control.step;
  return Math.min(control.max, Math.max(control.min, Number(stepped.toFixed(6))));
}

/**
 * A step's command line, from the manifest alone, or why it can't be run.
 * @param {object} manifest
 * @param {{control:string, value?:any, aim?:string, drag?:boolean}} step
 * @returns {{ok:true, args:string[], control:object, value:any, name:string, aim:object|null} | {ok:false, why:string}}
 *   name: the value as it's said (a choice's label, a slider's named step)
 */
export function stepArgs(manifest, step) {
  const control = manifest.controls.find((item) => item.id === step?.control);
  if (!control) return { ok: false, why: `${manifest.name} has no control called “${String(step?.control ?? '').slice(0, 40)}”.` };
  let value = '';
  let name = '';
  if (control.kind === 'slider') {
    value = sliderValue(control, step.value);
    if (!Number.isFinite(value)) return { ok: false, why: `${control.label} goes from ${control.min} to ${control.max}${control.unit}.` };
    name = control.names.filter((entry) => entry.at <= value).at(-1)?.name || `${value}${control.unit}`;
  } else if (control.kind === 'choices') {
    const choice = choiceOf(control, step.value);
    if (!choice) return { ok: false, why: `${control.label} can be ${control.choices.map((item) => item.label).join(', ')}.` };
    value = choice.value;
    name = choice.label;
  } else if (control.kind === 'text') {
    const words = textValue(control, step.value);
    if (!words.ok) return { ok: false, why: words.why };
    value = words.value;
    name = words.value;
  }
  let aim = null;
  if (manifest.aim) {
    aim = aimChoice(manifest, step.aim);
    if (!aim) return { ok: false, why: `${manifest.name} has nothing called “${String(step.aim).slice(0, 40)}”: ${manifest.aim.choices.filter((choice) => choice.value).map((choice) => choice.label).slice(0, 8).join(', ')}.` };
  }
  // In one pass, with what's put in taken as it is: a title's "$&" or "{aim}" is only words (replaceAll's string would
  // read "$&" as a pattern, and the second pass would fill the words' own "{aim}").
  const fill = (arg) => arg.replace(/\{(value|aim)\}/g, (_, slot) => (slot === 'value' ? String(value) : aim?.value ?? ''));
  const args = control.args.filter((arg) => !(arg === '{aim}' && !aim?.value)).map(fill);
  if (step.drag && control.kind === 'slider') args.push(...control.drag);
  return { ok: true, args, control, value, name, aim };
}

/** What all of a block, or the part an aim picks, is called aloud: "lights", "Bedside lights", "Black". */
export function aimSaid(manifest, aim) {
  if (aim?.value) return aim.said || aim.label;
  return manifest.aim?.all || manifest.name.toLowerCase();
}

/** "{aim} at {value}%." → "Bedside lights at 30%.", capitalised. */
export function doneLine(manifest, { control, value, name, aim }) {
  const template = control.done || (control.kind === 'button' ? `{aim}: ${control.label.toLowerCase()}.` : control.kind === 'ask' ? '' : `${control.label} {name}.`);
  if (!template) return '';
  const slots = { aim: aimSaid(manifest, aim), value: String(value), name: String(name || value) };
  const line = template.replace(/\{(aim|value|name)\}/g, (_, slot) => slots[slot]).replace(/\s+/g, ' ').trim();
  return line.charAt(0).toUpperCase() + line.slice(1);
}

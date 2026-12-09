/**
 * A folder dropped on Controls with no jester.json, drafted into one by the talking model (the user, 2026-11-18,
 * chose "he drafts, you approve"): the folder's file names, its README, the start of each script, and the --help of
 * one whose source shows it answers --help, go to the model with the manifest's shape; what comes back is checked
 * like any jester.json (script-manifest.js) and shown to the user to change and approve before anything is saved.
 *
 * Nothing in the folder is run but that --help, and only for the very script whose own source uses an argument
 * parser that answers it and leaves (argparse, click, typer, optparse, commander, yargs): not a wrapper that hands
 * its arguments on, and not a shell script's own `case "$1"` or getopts, which may well fall through to what the
 * script does. Hidden files, keys and .env files aren't read; what looks like a password, key or token (set by a
 * name like those, or a long hex or random string) goes to the model as <hidden>.
 *
 * A draft never says how to keep a script running ("serve") or how to ask what's on ("status"): the first stays
 * running, the second is run unasked whenever Controls opens, and neither should rest on a model's reading. A
 * folder's own jester.json can have both, and the review shows them.
 */

import { execFile as nodeExecFile } from 'node:child_process';
import nodeFs from 'node:fs';
import path from 'node:path';
import { ICONS, KINDS, checkManifest, slug } from './script-manifest.js';
import { commandFor, scriptEnv } from './script-runner.js';
import { plainWords } from './script-words.js';

const SKIP_DIRS = new Set(['node_modules', '.venv', 'venv', '__pycache__', '.git', 'dist', 'build', '.idea', '.vscode']);
const SCRIPT_EXT = new Set(['.sh', '.bash', '.zsh', '.py', '.js', '.mjs', '.cjs', '.rb', '.applescript', '.ps1']);
const SECRET_FILE = /(?:^\.env|\.(?:key|pem|p12|pfx|keychain)$|secret|credential|token|passw)/i;
/** Parsers that answer --help and leave, before the script does anything. */
const PARSER = /\b(?:argparse|ArgumentParser|click\.(?:command|group)|typer\.(?:Typer|run)|optparse|OptionParser|require\(['"]commander['"]\)|from ['"]commander['"]|require\(['"]yargs['"]\)|from ['"]yargs['"])/;
/** A name that says its value is a secret, set to something: LOCAL_KEY = "…", "psk": "…", password=…; and Bearer … */
const SECRET_SET = /((?:[\w-]*(?:key|psk|pass(?:word|wd|phrase)?|pwd|secret|token|auth|credential|cookie|session|private)[\w-]*)["']?\s*[:=]\s*["']?)[^\s"',;)]{4,}/gi;
const BEARER = /\b(Bearer\s+)[A-Za-z0-9._~+/=-]{8,}/g;
/** Quoted hex of 16 or more (device keys, passed by position), and long strings of letters and digits mixed. */
const QUOTED_HEX = /(["'])[0-9a-fA-F]{16,}\1/g;
const LONG_RANDOM = /\b(?=[A-Za-z0-9+/_=-]*\d)(?=[A-Za-z0-9+/_=-]*[A-Za-z])[A-Za-z0-9+/_=-]{24,}\b/g;
const BUDGET = { readme: 8000, file: 6000, files: 24000, help: 6000, entries: 80 };

export const hide = (text) => String(text).replace(BEARER, '$1<hidden>').replace(SECRET_SET, '$1<hidden>').replace(QUOTED_HEX, '$1<hidden>$1').replace(LONG_RANDOM, '<hidden>');

/** What the model is shown of a folder. */
export function folderPicture(folder, { fs = nodeFs } = {}) {
  const names = [];
  const scripts = [];
  let readme = '';
  const walk = (dir, depth) => {
    let entries = [];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
      if (names.length >= BUDGET.entries || entry.name.startsWith('.')) continue;
      const full = path.join(dir, entry.name);
      const rel = path.relative(folder, full);
      if (entry.isDirectory()) {
        if (SKIP_DIRS.has(entry.name)) continue;
        names.push(`${rel}/`);
        if (depth < 1) walk(full, depth + 1);
        continue;
      }
      if (!entry.isFile()) continue;
      let stat;
      try {
        stat = fs.statSync(full);
      } catch {
        continue;
      }
      // eslint-disable-next-line no-bitwise
      const executable = !!(stat.mode & 0o111);
      names.push(`${rel}${executable ? ' (executable)' : ''}, ${stat.size} bytes`);
      if (SECRET_FILE.test(entry.name) || stat.size > 512 * 1024) continue;
      if (!readme && depth === 0 && /^readme(?:\.(?:md|txt|markdown))?$/i.test(entry.name)) readme = read(full, BUDGET.readme);
      else if (SCRIPT_EXT.has(path.extname(entry.name).toLowerCase()) || (executable && !path.extname(entry.name))) scripts.push({ rel, executable });
    }
  };
  const read = (file, most) => {
    try {
      return hide(fs.readFileSync(file, 'utf8').slice(0, most));
    } catch {
      return '';
    }
  };
  walk(folder, 0);
  let left = BUDGET.files;
  // Executables without an extension first (the command people type), then the rest.
  const ordered = scripts.sort((a, b) => Number(b.executable && !path.extname(b.rel)) - Number(a.executable && !path.extname(a.rel))).slice(0, 8);
  const heads = [];
  for (const script of ordered) {
    if (left <= 0) break;
    const head = read(path.join(folder, script.rel), Math.min(BUDGET.file, left));
    left -= head.length;
    heads.push({ rel: script.rel, head });
  }
  return { names, readme, heads };
}

/** The script to ask for --help: the one whose own source uses a parser that answers it and leaves, or none. */
export function helpTarget(picture) {
  return picture.heads.find((item) => PARSER.test(item.head))?.rel || '';
}

const SYSTEM = `You write jester.json for a folder of the user's own scripts, so Jester, their desktop assistant, can show them as a block of buttons, sliders and choices in its Controls window and run them when asked by voice. Use only what the folder shows: never invent a command, option or value the scripts don't have.
The JSON object:
{"jester":1, "name":"a short name for the block, like Lights or Backup", "icon":"one of ${ICONS.join(', ')}", "about":"one sentence: what these scripts control", "run":"the script's own file, relative to the folder, like lights or tool.py", "timeout":30,
 "aim":{"label":"what the targets are, like Which lights","all":"what all of them are called aloud, like lights","choices":[{"label":"All","value":""},{"label":"a target as people say it","value":"the exact argument the script takes","said":"how it's said aloud"}]},
 "controls":[{"id":"short-id","kind":"${KINDS.join('|')}","label":"one or two words","args":["each","word","after","the","program"],"done":"a few words said after it, using {aim}, {value} or {name}","words":["3 to 8 short phrases a person might say for it"],"askFirst":false}]}
Rules:
- run is the file alone: never "python3 tool.py" or "./tool.py", just "tool.py". Jester knows what runs a .py, .sh or .js file.
- args are the words typed after the program, one to each item, split as a shell splits them: ["launch", "netflix"], never ["launch netflix"]; ["volume", "{value}"], never ["volume {value}"].
- controls are the useful everyday actions, at most 12. Never a setup, sign-in, install or interactive command, nor anything that asks questions or runs forever.
- kind: button takes no value; slider is a number in a range (add "min", "max" and "unit"; "low" and "high" name its ends); choices is one of a few values (add "choices":[{"label":"…","value":"…"}], and "color":"#rrggbb" when they're colours); ask prints something worth saying back, like a status; text takes any words a person says, like a title to play or a name to pick (add "hint", a few words saying what to type), only where the script really takes free words.
- {value} goes where a slider's, choice's or text's value goes. {aim} goes where the target goes, and only if the commands take one of several targets; leave "aim" out for scripts that work one thing. "All" with value "" means leaving the target out acts on everything.
- words: every phrase names the thing it works, by the block's name, by what all of it is called, or with {aim} ({aim?} alone doesn't, as it may be left out), so it never takes an everyday command meant for the computer: "mute the projector", never just "mute"; "open Netflix on the TV", never just "open Netflix". Use {value} where a value is said.
- timeout is the seconds the slowest command could take.
- askFirst is true for anything that deletes, sends, buys, unlocks, shuts down or can't be undone.
- Leave out "serve" and "status".
Reply with the JSON object only.`;

/** A draft is a model reading whole scripts and writing them all up: given a minute, not a reply's few seconds. */
const DRAFT_MS = 60000;

/**
 * An argument as a shell would split it: "launch netflix" is two, "say 'good night'" two, "{value}" one. Quotes count
 * only in pairs: in "it's on" the apostrophe is the word's own.
 */
export function shellWords(arg) {
  const text = String(arg);
  const paired = (mark) => (text.split(mark).length - 1) % 2 === 0;
  if (!paired('"') || !paired("'")) return text.split(/\s+/).filter(Boolean);
  const words = [];
  let word = '';
  let quote = '';
  let started = false;
  for (const ch of text) {
    if (quote) {
      if (ch === quote) quote = '';
      else word += ch;
    } else if (ch === '"' || ch === "'") {
      quote = ch;
      started = true;
    } else if (/\s/.test(ch)) {
      if (started) words.push(word);
      word = '';
      started = false;
    } else {
      word += ch;
      started = true;
    }
  }
  if (started) words.push(word);
  return words;
}

/** Short words that name nothing ("TV", "AC" and "PC" do). */
const SHORT_COMMON = new Set(['on', 'to', 'up', 'in', 'it', 'is', 'me', 'at', 'by', 'do', 'go', 'no', 'of', 'or', 'so', 'us', 'we', 'be', 'as', 'if', 'my', 'an', 'am', 'oh', 'ok', 'hi']);

/** Words a phrase may name a block by: its name, its folder's, what all of it is called, and each of its aims. */
function namesOf(raw, folder) {
  const names = new Set();
  const add = (phrase) => {
    for (const word of plainWords(String(phrase ?? ''))) if (word.length > 2 || (word.length === 2 && !SHORT_COMMON.has(word))) names.add(stem(word));
  };
  add(raw.name);
  add(path.basename(folder));
  add(raw.aim?.all);
  for (const choice of Array.isArray(raw.aim?.choices) ? raw.aim.choices : []) {
    if (!choice?.value) continue;
    [choice.label, choice.value, choice.said, ...(Array.isArray(choice.words) ? choice.words : [])].forEach(add);
  }
  return names;
}
const stem = (word) => (word.length > 3 && word.endsWith('s') && !word.endsWith('ss') ? word.slice(0, -1) : word);

/**
 * Whether a drafted argument is several run together: the first ("launch netflix": the command with what follows it),
 * or one with a {value} or {aim} among other words ("vol {value}"). A later one with a space in it, and nothing to
 * fill in, is taken as meant: a scene called "Movie Night" is one argument (2026-12-01 review).
 */
const joined = (arg, index) => typeof arg === 'string' && /\s/.test(arg.trim()) && (index === 0 || /\{(?:value|aim)\}/.test(arg));

/**
 * A model's draft, as a draft should have been written: each argument a word of its own (2026-12-01: "launch netflix"
 * went to the script as one, and its parser refused it), and only phrases that name what they work. "mute" or "open
 * YouTube" alone would be taken before anything else Jester knows (voice-runner.js), so the projector would mute when
 * the Mac was meant.
 * @returns {string[]} what was changed that the user should know of
 */
export function tidyDraft(raw, folder) {
  const told = [];
  if (!raw || typeof raw !== 'object' || !Array.isArray(raw.controls)) return told;
  const names = namesOf(raw, folder);
  const aims = Array.isArray(raw.aim?.choices) && raw.aim.choices.some((choice) => choice?.value);
  const dropped = [];
  for (const control of raw.controls) {
    if (!control || typeof control !== 'object') continue;
    if (Array.isArray(control.args)) control.args = control.args.flatMap((arg, index) => (joined(arg, index) ? shellWords(arg.trim()) : [arg]));
    if (!Array.isArray(control.words)) continue;
    control.words = control.words.filter((entry) => {
      const say = typeof entry === 'string' ? entry : entry?.say;
      if (typeof say !== 'string') return false;
      // {aim?} may be left out, so on its own it names nothing: "mute {aim?}" is "mute" (2026-12-01 review).
      const named = plainWords(say.replace(/\{[^}]*\}/g, ' ')).some((word) => names.has(stem(word))) || (aims && /\{aim\}/.test(say));
      if (!named) dropped.push(say.trim());
      return named;
    });
  }
  if (dropped.length) told.push(`Some phrases were left out because they don’t say what they work, so they’d take everyday commands: ${dropped.slice(0, 4).map((say) => `“${say}”`).join(', ')}${dropped.length > 4 ? ` and ${dropped.length - 4} more` : ''}.`);
  return told;
}

/** What the model is told when a block is already there and its scripts have grown. */
const UPDATE_SYSTEM = `${SYSTEM}
This is an update. The folder already has a jester.json (shown below) and its scripts may have gained things since. Write the whole jester.json again: keep "run" exactly as it is, keep every control already there exactly as it is, and add a control only for something the scripts do now that none of the current controls covers. Add nothing for what is already covered, and nothing the scripts don't show. Never reuse an existing control's id.`;

const MOST_CONTROLS = 12;
const argsKey = (control) => JSON.stringify(control?.args ?? []);

/**
 * A draft read against the block already there, as an update: everything the block has stays as it is (its controls,
 * words, aim, status, serve, timeout), and only what the draft found that no control there runs is added. Nothing here
 * writes anything: the user checks the result before it's saved.
 * @returns {{manifest:object|null, added:string[], problems:string[]}}
 */
export function mergeUpdate(existing, drafted) {
  const problems = [];
  if (!existing || !drafted) return { manifest: null, added: [], problems };
  if (drafted.run !== existing.run) {
    problems.push(`The scripts now seem to start from ${drafted.run} rather than ${existing.run}, so nothing was added: use Edit controls if that’s right.`);
    return { manifest: existing, added: [], problems };
  }
  const have = new Set(existing.controls.map(argsKey));
  const ids = new Set(existing.controls.map((control) => control.id));
  const room = MOST_CONTROLS - existing.controls.length;
  const fresh = drafted.controls.filter((control) => !have.has(argsKey(control)));
  if (fresh.length > room) problems.push(`Controls holds ${MOST_CONTROLS} controls a block at most: ${room > 0 ? `only the first ${room} new ones were added` : 'none could be added until one is removed'}.`);
  const added = fresh.slice(0, Math.max(0, room)).map((control) => {
    let id = control.id;
    for (let n = 2; ids.has(id); n++) id = `${slug(control.id).slice(0, 28)}-${n}`;
    ids.add(id);
    return { ...control, id };
  });
  // Another target the scripts now take: added to the choices there, never replacing any.
  let aim = existing.aim;
  const known = new Set((existing.aim?.choices || []).map((choice) => choice.value));
  const newTargets = existing.aim ? (drafted.aim?.choices || []).filter((choice) => choice.value && !known.has(choice.value)) : [];
  if (newTargets.length) aim = { ...existing.aim, choices: [...existing.aim.choices, ...newTargets] };
  if (!added.length && !newTargets.length) return { manifest: existing, added: [], problems };
  const { manifest, problems: invalid } = checkManifest({ ...existing, ...(aim ? { aim } : {}), controls: [...existing.controls, ...added] });
  if (!manifest) return { manifest: null, added: [], problems: [...problems, ...invalid] };
  return { manifest, added: [...added.map((control) => control.id), ...newTargets.map((choice) => choice.value)], newControls: added.map((control) => control.id), problems: [...problems, ...invalid] };
}

const SCHEMA = {
  type: 'object',
  properties: {
    jester: { type: 'number' },
    name: { type: 'string' },
    icon: { type: 'string' },
    about: { type: 'string' },
    run: { type: 'string' },
    timeout: { type: 'number' },
    aim: { type: 'object' },
    controls: { type: 'array', items: { type: 'object' } }
  },
  required: ['name', 'run', 'controls']
};

/**
 * @param {string} folder
 * @param {object} deps
 * @param {(request:object) => Promise<{json:any}>} deps.request  the talking model
 * @param {object|null} [deps.existing]  the block's manifest as it is, when the scripts are being read again for more
 * @returns {Promise<{manifest:object|null, problems:string[], why?:string}>}
 */
export async function draftManifest(folder, { request, existing = null, fs = nodeFs, execFile = nodeExecFile, log = () => undefined, platform = process.platform }) {
  const picture = folderPicture(folder, { fs });
  if (!picture.heads.length && !picture.readme) return { manifest: null, problems: [], why: 'There are no scripts in that folder for Jester to run.' };
  let help = '';
  const target = helpTarget(picture);
  if (target) {
    const command = commandFor(folder, target, { fs, platform });
    if (!command.error) {
      help = await new Promise((resolve) => {
        execFile(command.file, [...command.pre, '--help'], { cwd: folder, env: scriptEnv(), timeout: 6000, maxBuffer: 256 * 1024, windowsHide: true }, (_err, stdout, stderr) => resolve(hide(`${stdout || ''}${stderr || ''}`).slice(0, BUDGET.help)));
      });
    }
  }
  const prompt = [
    `The folder: ${path.basename(folder)}`,
    existing && `The folder's current jester.json:\n${JSON.stringify(existing)}`,
    `What's in it:\n${picture.names.join('\n')}`,
    picture.readme && `Its README:\n${picture.readme}`,
    ...picture.heads.map((item) => `The start of ${item.rel}:\n${item.head}`),
    help && `What \`${target} --help\` printed:\n${help}`
  ].filter(Boolean).join('\n\n');
  log(`scripts: drafting ${path.basename(folder)} (${picture.heads.length} scripts read${help ? ', --help asked' : ''})`);
  let json;
  try {
    // A minute to read it all: in the ten seconds a reply gets, Claude Haiku ran out of time on a 31 KB script, and the
    // draft that was used was a fallback model's, which had every one of the faults tidyDraft now mends.
    ({ json } = await request({ system: existing ? UPDATE_SYSTEM : SYSTEM, prompt, schema: SCHEMA, plain: true, maxOutputTokens: existing ? 4500 : 3000, maxElapsedMs: DRAFT_MS, timeoutMs: DRAFT_MS }));
  } catch (err) {
    return { manifest: null, problems: [], why: `Jester couldn’t ask his model to read it: ${String(err?.message || err).slice(0, 160)}` };
  }
  const raw = json?.controls ? json : json?.manifest || json?.jester || json;
  // Never a model's: what stays running, and what's run unasked when Controls opens (above).
  if (raw && typeof raw === 'object') {
    delete raw.serve;
    delete raw.status;
  }
  const tidied = tidyDraft(raw, folder);
  const { manifest, problems } = checkManifest(raw);
  if (existing && manifest) {
    const merged = mergeUpdate(existing, manifest);
    return { manifest: merged.manifest, added: merged.added, newControls: merged.newControls || [], problems: [...tidied, ...problems, ...merged.problems] };
  }
  return manifest ? { manifest, problems: [...tidied, ...problems] } : { manifest: null, problems, why: problems[0] ? `His draft didn’t work out: ${problems[0]}` : 'Jester couldn’t work out what those scripts do.' };
}

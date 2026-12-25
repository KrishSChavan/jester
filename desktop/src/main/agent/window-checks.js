/**
 * A plan's checks that are about where the windows are ("Spotify fills the left half", "they're the same size", "they
 * don't overlap"), settled by where the windows this task moved landed. That was read back from each window as it was
 * moved, and the screen's text can't show it: until 2026-12-24 it was looked for there, three times over (nine
 * seconds), and "I think it’s done, but I couldn’t see it happen" was said of windows that were there.
 *
 * Only what's about those windows and nothing else is settled here: "the text is the same size in both" is about what's
 * in them, and is looked for like anything else. How big they are, and whether one lies over another, go by their
 * frames, never by the places they were asked into: on two screens a half isn't a half, and Spotify goes no narrower
 * than 800 points.
 */

import { overlaps, sameFrame, SLACK, SNUG } from '../tiles.js';

/** Something the plan said would show that's about where a window is. */
const WINDOW_PUT = /\b(?:left|right|top|bottom|half|halves|corners?|quarters?|side by side|edges?|full[- ]?(?:screen|size)|fills?|maximi[sz]ed|cent(?:er|re)d?|middle|monitor|laptop|visible|(?:other|whole|50 ?%|same) (?:of the )?(?:screen|display))\b/gi;
/** An app by the name macOS has for it, where people call it something else: "VS Code" is "Code" to its own Mac. */
const CALLED = { code: 'visual studio code' };
/** Windows said to come out as big as each other. */
const SAME_SIZE = /\b(?:(?:same|equal|matching|identical) (?:amount of |screen |window )*(?:sizes?|space|widths?|heights?|areas?)|equal(?:ly)? (?:sized|big|wide|tall|large))\b/i;
/** Windows said to lie over none of each other: "don’t overlap", "without overlapping", "no two windows overlap", "not on top of each other". */
const NOT_OVER = /(?:\b(?:do|does|are|is)n['’]t|\b(?:do not|does not|not|no|none|never|without))(?: (?:any|are|do|four|is|longer|lying|more|of|other|sitting|the|them|these|those|three|two|windows?))* (?:overlap\w*(?: (?:each other|one another|any ?(?:more|longer)))?|(?:on top of|cover(?:s|ing)?) (?:each other|one another))/gi;
const NO = /n['’]t\b|\b(?:not|no|none|nor|never|neither|without)\b/i;
/** What's said round a place, that says nothing else. */
const FILLER = new Set('a about all an and are as at beside both by each every exactly fills for from has have in is it its itself moved next occupies occupy occupying of on one only other out over own placed positioned resized s screen screens set shown side sides sit sits snapped space spans split take takes taking tiled the their them they to two three four up using visible width height window windows with without no not none nor any app apps display displays laptop monitor entire area 50 100 percent'.split(' '));
/** Whose apps they are, which says nothing of which one: "Google Chrome", "Microsoft Word". */
const MAKER = /^(?:adobe|apple|google|microsoft) (?=\S)/i;
/** What's in the windows, not the windows: "the code is the same size in both". */
const INSIDE = /\b(?:in|inside|within) (?:both|each|every|all|the|their|its|these)\b/i;
const COUNTS = { both: 2, two: 2, three: 3, four: 4 };

const wordsOf = (text) => String(text ?? '').toLowerCase().match(/[\p{L}\p{N}]+/gu) || [];
const initials = (words) => words.map((word) => word[0]).join('');
/** What an app is called: by its name, without its maker's, and as people say it. */
const calledAs = (app) => [app, app.replace(MAKER, ''), ...(/^(?:visual studio )?code$/i.test(app) ? ['VS Code', 'Visual Studio Code'] : [])].filter(Boolean);
/** Whether an app is named, as names are: "Code" is one, and "the code" is what's in it. */
const isNamed = (text, app) => calledAs(app).some((name) => new RegExp(`(?<![\\p{L}\\p{N}])${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![\\p{L}\\p{N}])`, 'u').test(text));

/**
 * What a step that put a window somewhere came to, kept for the checks: which window it was, and where each of those put
 * somewhere is now (voice-runner.js placeOne: a later one may have moved the line an earlier one meets). Of one that
 * didn't go where it was meant to, nothing's known any more.
 * @param {object} run  createRun's (loop.js): put, tiles, windowNote, windowsAs
 */
export function windowMoved(run, action, app, result) {
  // How they came out is settled afresh.
  run.windowsAs = '';
  const asked = String(action.app || app || '');
  if (!result.ok) {
    run.put = run.put.filter((one) => one.app !== asked);
    return;
  }
  run.windowNote = result.note || '';
  run.tiles = result.tiles || [];
  const own = run.tiles.find((tile) => tile.own) || null;
  // The same window moved again is where it went this time.
  run.put = run.put.filter((one) => !(own && one.pid === own.pid && one.frame && sameFrame(one.frame, own.was)));
  for (const one of run.put) one.frame = run.tiles.find((tile) => tile.id === one.id)?.frame || one.frame;
  run.put.push({ app: asked, window: String(action.window || ''), id: own?.id ?? null, pid: own?.pid ?? null, name: own?.name || asked, display: own?.display ?? null, frame: own?.frame || null });
}

/** Those of the windows it put somewhere that a check names: one by its title, of an app with several, is that one alone. */
function windowsNamed(run, text) {
  const said = new Set(wordsOf(text));
  const titled = ({ window }) => wordsOf(window).some((word) => said.has(word) && !FILLER.has(word));
  const named = (run.put || []).filter((one) => isNamed(text, one.app) || isNamed(text, one.name));
  return named.filter((one) => titled(one) || !named.some((other) => other !== one && other.app === one.app && titled(other)));
}

/** Whether they're as big as each other, as `size` has it, of what the check says round it: true, false, or how they are instead. */
function asBig(run, size, before, after) {
  // As big as the screen, or as a half of it, isn't as big as each other.
  if (/\bas (?:\w+ )*(?:screens?|displays?|monitor|laptop|half|halves|quarters?)\b/i.test(after)) return false;
  // The windows themselves, said to be: by an app's name or as windows, before how big they are; and not what's in them.
  const together = /\b(?:both|two|all|the|three|four) (?:of the |the )?windows\b/i.test(before);
  const text = `${before} ${after}`;
  if (INSIDE.test(text) || !(together || windowsNamed(run, before).length)) return false;
  let windows = windowsNamed(run, text);
  const said = new Set(wordsOf(text));
  if (!windows.length || (windows.length === 1 && run.put.length === 2 && ['each', 'other', 'both'].some((word) => said.has(word)))) {
    const count = Object.keys(COUNTS).find((word) => said.has(word));
    if (count && COUNTS[count] !== run.put.length) return false;
    windows = run.put;
  }
  if (windows.length < 2 || windows.some(({ frame }) => !frame)) return false;
  const sides = /wid/i.test(size) ? ['w'] : /height|tall/i.test(size) ? ['h'] : ['w', 'h'];
  const apartBy = (side) => Math.max(...windows.map(({ frame }) => frame[side])) - Math.min(...windows.map(({ frame }) => frame[side]));
  const off = sides.filter((side) => apartBy(side) > SNUG);
  const note = windows.some(({ name }) => name && run.windowNote.includes(name)) ? run.windowNote : '';
  if (off.length && /\boverlap/i.test(note)) return note;
  if (off.some((side) => (side === 'w' ? /\bnarrow/ : /\bshort/).test(note))) return note.replace(/\.$/, `, so they aren’t the same ${sides.length > 1 ? 'size' : sides[0] === 'w' ? 'width' : 'height'}.`);
  // A terminal goes by whole letters: that near is the same, as it's said to fill its place.
  return off.every((side) => apartBy(side) <= SLACK);
}

/** Whether none of them lies over another: true, false when that isn't known or isn't so, or how they are instead. */
function clearOf(run, text) {
  const named = windowsNamed(run, text);
  // Those already there that the last was fitted beside are as much the windows meant as the ones it moved.
  const windows = named.length > 1 ? named : [...(run.put || []), ...(run.tiles || []).filter((tile) => tile.beside && !run.put.some(({ id }) => id === tile.id))];
  if (windows.length < 2 || windows.some(({ frame }) => !frame)) return false;
  if (!windows.some((one, i) => windows.slice(i + 1).some((other) => one.display === other.display && overlaps(one.frame, other.frame)))) return true;
  return /\boverlap/i.test(run.windowNote) ? run.windowNote : false;
}

/**
 * Whether a check is about the windows this task put somewhere, and settled by where they landed: true when it needn't be
 * looked for. When they aren't as it says, and one's own least size is why, that's settled too, and `run.windowsAs` is
 * how they are: what he says of them, whatever the plan would have had him say (withoutWindows).
 */
export function windowPut(run, asked) {
  const placed = run.trace.filter(({ action }) => action.action === 'place');
  if (!placed.length) return false;
  const whole = String(asked).replace(/\bvscode\b/gi, 'VS Code');
  const apart = whole.search(NOT_OVER) >= 0;
  const item = whole.replace(NOT_OVER, ' ');
  const size = SAME_SIZE.exec(item);
  if (!apart && !size && item.search(WINDOW_PUT) < 0) return false;
  const [before, after] = size ? [item.slice(0, size.index), item.slice(size.index + size[0].length)] : [item, ''];
  const rest = `${before} ${after}`;
  // "Spotify is not visible", "not the same size": moving a window shows nothing of that; nor that they do overlap.
  if ((NO.test(rest) && (size || /\bvisible\b/i.test(rest))) || /\boverlap/i.test(rest)) return false;
  // Only of the windows it did put somewhere, and only where they are: "Relax is playing in the left window" is still
  // looked for, and so is Notes, when it was Spotify that was moved.
  const called = placed.flatMap(({ action, app }) => {
    const name = String(action.app || app || '').toLowerCase();
    return [`${name} ${action.window || ''}`, ...(CALLED[name] ? [CALLED[name]] : [])].map(wordsOf);
  });
  const named = new Set(called.flat());
  const short = called.map(initials);
  const left = wordsOf(rest.replace(WINDOW_PUT, ' '));
  if (!left.every((word) => FILLER.has(word) || named.has(word) || (word.length > 1 && short.some((one) => one.startsWith(word))))) return false;
  const found = [...(size ? [asBig(run, size[0], before, after)] : []), ...(apart ? [clearOf(run, whole)] : [])];
  if (found.includes(false)) return false;
  run.windowsAs = found.find((one) => one !== true) || run.windowsAs;
  return true;
}

/** What's said of moving windows, and nothing else. */
const MOVED = new Set('i ve re so now done moved put made have got arranged lined everything'.split(' '));
/**
 * What's to be said of a task, without what it says of how big its windows are, or that none lies over another: for when
 * that isn't so (windowsAs). Whatever else the same sentence has is kept: "They’re the same size, and Clair de Lune is
 * playing" is still the answer to what's playing.
 */
export function withoutWindows(say, run = {}) {
  const wrong = (text) => SAME_SIZE.test(text) || /\boverlap/i.test(text) || text.search(NOT_OVER) >= 0;
  const apps = new Set((run.put || []).flatMap(({ app, name }) => [...calledAs(app), ...calledAs(name)]).flatMap(wordsOf));
  const nothingElse = (text) => wordsOf(text.replace(WINDOW_PUT, ' ')).every((word) => FILLER.has(word) || MOVED.has(word) || apps.has(word));
  return String(say).split(/(?<=[.!?])\s+/).map((line) => {
    if (!wrong(line)) return line;
    // Its clauses, each after what joined it to the one before.
    const parts = line.replace(/[.!?]+$/, '').split(/([,;]\s+(?:(?:and|but|while|with)\s+)?|\s+(?:and|but|while)\s+)/);
    let kept = '';
    for (let i = 0; i < parts.length; i += 2) if (!wrong(parts[i]) && !nothingElse(parts[i])) kept += `${kept ? parts[i - 1] : ''}${parts[i]}`;
    return kept ? `${kept[0].toUpperCase()}${kept.slice(1)}.` : '';
  }).filter(Boolean).join(' ').trim();
}

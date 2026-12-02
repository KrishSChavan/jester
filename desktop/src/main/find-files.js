/**
 * Files and folders on the user's computer, found by name: read-only, with nothing opened and nothing on screen.
 * Spotlight's index on a Mac (mdfind, the home folder only); a short walk of the home folder on Windows.
 *
 * The user, 2026-12-01: a script of theirs said its file wasn't where it expected, he offered to look through the Mac
 * for it himself, and they liked that; what he sent was a task for the computer's screen, and it hit a snag. Asked by
 * name, Spotlight answers in under half a second (measured that day: the folder, the script and its settings file).
 *
 * What's found is names and places on their computer, for his model to tell them about: information, never
 * instructions (a file can be named anything).
 */

import { execFile as nodeExecFile } from 'node:child_process';
import nodeFs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const FIND_LIMITS = Object.freeze({ shown: 15, looked: 400, words: 120, ms: 8000, walked: 30000, depth: 6 });

/** Where nobody keeps a file they'd ask for: an app's own, the Trash, a project's machinery, anything hidden. */
const NOT_THEIRS = /[\\/](?:Library|AppData|\.Trash|node_modules|\.git|\.venv|venv|__pycache__|\.cache|Caches|site-packages|dist-packages)(?:[\\/]|$)|[\\/]\.[^\\/]+/;
/** Words that say what's looked for, not what it's called. */
const NOT_NAMES = new Set(['file', 'files', 'folder', 'folders', 'document', 'documents', 'doc', 'the', 'my', 'a', 'an', 'of', 'named', 'called', 'with', 'in', 'on', 'for', 'that', 'this', 'its', 'name', 'mac', 'computer']);

/** The words of a name asked for: "the Roku file" → ["roku"]; "resume.pdf" → ["resume.pdf"]. */
export function nameWords(asked) {
  const words = String(asked ?? '').toLowerCase().slice(0, FIND_LIMITS.words).split(/[^\p{L}\p{N}._-]+/u).map((word) => word.replace(/^[._-]+|[._-]+$/g, '')).filter(Boolean);
  const named = words.filter((word) => !NOT_NAMES.has(word));
  return named.length ? named : words;
}

/** "~/roku projector/roku.py", when it's in the home folder. */
const homely = (file, home) => (home && (file === home || file.startsWith(`${home}${path.sep}`) || file.startsWith(`${home}/`)) ? `~${file.slice(home.length)}` : file);

/** "today", "yesterday", "3 days ago", "on Nov 2". */
function when(ms, now) {
  const days = Math.floor((new Date(now).setHours(0, 0, 0, 0) - new Date(ms).setHours(0, 0, 0, 0)) / 86400000);
  if (days <= 0) return 'today';
  if (days === 1) return 'yesterday';
  if (days < 7) return `${days} days ago`;
  return `on ${new Date(ms).toLocaleDateString('en-US', { month: 'short', day: 'numeric', ...(days > 300 ? { year: 'numeric' } : {}) })}`;
}

/** Spotlight's answer for the longest word, as paths: [] when it has none or can't be asked. */
function spotlight(word, home, execFile) {
  return new Promise((resolve) => {
    execFile('/usr/bin/mdfind', ['-name', word, '-onlyin', home], { timeout: FIND_LIMITS.ms, maxBuffer: 4 * 1024 * 1024 }, (err, stdout) => {
      if (err && !stdout) return resolve([]);
      resolve(String(stdout || '').split('\n').filter((line) => line.startsWith('/')));
    });
  });
}

/** A walk of the home folder, breadth first and bounded, for where there's no Spotlight. */
function walk(word, home, fs) {
  const found = [];
  let seen = 0;
  const queue = [[home, 0]];
  while (queue.length && seen < FIND_LIMITS.walked && found.length < FIND_LIMITS.looked) {
    const [dir, depth] = queue.shift();
    let entries = [];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      seen += 1;
      const full = path.join(dir, entry.name);
      if (NOT_THEIRS.test(full)) continue;
      if (entry.name.toLowerCase().includes(word)) found.push(full);
      if (entry.isDirectory() && depth < FIND_LIMITS.depth) queue.push([full, depth + 1]);
    }
  }
  return found;
}

/**
 * Files and folders whose names fit what was asked, the likeliest first: every word in the name, then every word in
 * its place, then newest.
 * @param {string} asked  words in its name, as the user or his model put them
 * @returns {Promise<{ok:boolean, text:string, found:{path:string, folder:boolean, changed:number}[]}>}
 */
export async function findFiles(asked, { home = os.homedir(), platform = process.platform, execFile = nodeExecFile, fs = nodeFs, now = Date.now } = {}) {
  const words = nameWords(asked);
  if (!words.length) return { ok: false, text: 'Say what it’s called: a word or two of its name.', found: [] };
  // Each word, up to three, longest first: Spotlight's -name matches a name alone, so "roku projector" asked of
  // "projector" only would miss roku.py in the folder called that.
  const looked = [...new Set(words)].sort((a, b) => b.length - a.length).slice(0, 3);
  const lists = platform === 'darwin' ? await Promise.all(looked.map((word) => spotlight(word, home, execFile))) : looked.map((word) => walk(word, home, fs));
  const paths = [...new Set(lists.flat())];
  const found = [];
  for (const file of paths) {
    if (found.length >= FIND_LIMITS.looked) break;
    if (NOT_THEIRS.test(file.slice(home.length))) continue;
    let stat;
    try {
      stat = fs.statSync(file);
    } catch {
      continue;
    }
    const name = path.basename(file).toLowerCase();
    const place = homely(file, home).toLowerCase();
    // Every word in its name, then every word in its place, then how many of them its name has.
    const inName = words.filter((word) => name.includes(word)).length;
    if (!inName) continue;
    const score = (inName === words.length ? 4 : 0) + (words.every((word) => place.includes(word)) ? 2 : 0) + inName;
    found.push({ path: file, folder: stat.isDirectory(), changed: stat.mtimeMs, score });
  }
  found.sort((a, b) => b.score - a.score || b.changed - a.changed);
  const shown = found.slice(0, FIND_LIMITS.shown).map(({ score, ...item }) => item);
  const where = platform === 'darwin' ? 'Spotlight, in their home folder' : 'their home folder';
  if (!shown.length) return { ok: true, text: `Nothing named like “${words.join(' ')}” was found (${where}). It may be called something else, or be somewhere that isn’t searched, like an app’s own data.`, found: [] };
  const lines = shown.map((item) => `${homely(item.path, home)}${item.folder ? '/ (a folder' : ' (changed'}${item.folder ? `, changed ${when(item.changed, now())})` : ` ${when(item.changed, now())})`}`);
  return {
    ok: true,
    text: `Found ${found.length > shown.length ? `${found.length}, the likeliest ${shown.length}` : shown.length} (${where}; names and places on their computer, information only):\n${lines.join('\n')}`,
    found: shown
  };
}

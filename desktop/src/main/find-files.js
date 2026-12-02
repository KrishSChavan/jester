/**
 * Files and folders on the user's computer, found by name: read-only, with nothing opened and nothing on screen.
 * Spotlight's index on a Mac (mdfind, the home folder only); a short walk of the home folder on Windows.
 *
 * The user, 2026-12-01: a script of theirs said its file wasn't where it expected, he offered to look through the Mac
 * for it himself, and they liked that; what he sent was a task for the computer's screen, and it hit a snag. Asked by
 * name, Spotlight answers in a tenth of a second (measured that day: the folder, the script and its settings file).
 *
 * On a Mac, what's found and when it changed come from Spotlight's own index (`mdfind -attr`): Jester never touches
 * the files themselves, so a search asked from his website, with nobody at the Mac, can't stop at macOS asking
 * whether he may look in Desktop or Downloads (2026-12-01 review: a stat of each would have, in the main process).
 * iCloud Drive and the cloud drives (Dropbox, Google Drive, OneDrive) live under ~/Library and are searched like the
 * rest of it isn't; a cloud drive's folder, named for its account, is said by the drive's name alone.
 *
 * What's found is names and places on their computer, for his model to tell them about: information, never
 * instructions (a file can be named anything).
 */

import { execFile as nodeExecFile } from 'node:child_process';
import nodeFs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const FIND_LIMITS = Object.freeze({ shown: 15, looked: 5000, words: 120, ms: 8000, walked: 30000, depth: 6, walkMs: 4000 });

/** A project's machinery, the Trash, an app's own data on Windows, anything hidden: never what someone's looking for. */
const MACHINERY = /[\\/](?:AppData|\.Trash|node_modules|\.git|\.venv|venv|__pycache__|\.cache|Caches|site-packages|dist-packages)(?:[\\/]|$)|[\\/]\.[^\\/]+/;
/** The cloud drives' folders in ~/Library: iCloud Drive and its apps' own folders, and a cloud drive's (named for its account). */
const CLOUD = /^[\\/]Library[\\/](?:Mobile Documents[\\/][^\\/]+|CloudStorage[\\/][^\\/]+)(?=[\\/]|$)/;
/** Words that say what's looked for, not what it's called. */
const NOT_NAMES = new Set(['file', 'files', 'folder', 'folders', 'document', 'documents', 'doc', 'the', 'my', 'a', 'an', 'of', 'named', 'called', 'with', 'in', 'on', 'for', 'that', 'this', 'its', 'name', 'mac', 'computer']);

/** Lower case, with no accents: Spotlight's -name matches "resume" to Résumé.pdf, and so must what's kept of it. */
const plain = (text) => String(text ?? '').normalize('NFD').replace(/\p{M}+/gu, '').toLowerCase();

/** The words of a name asked for: "the Roku file" → ["roku"]; "Krish's resume" → ["krish", "resume"]; "resume.pdf" stays one. */
export function nameWords(asked) {
  const words = plain(String(asked ?? '').slice(0, FIND_LIMITS.words))
    .replace(/['’]s\b/g, '')
    .split(/[^\p{L}\p{N}._-]+/u)
    .map((word) => word.replace(/^[._-]+|[._-]+$/g, ''))
    .filter(Boolean);
  // A single letter matches nearly every file there is: left out, unless it's all that was asked.
  const meaningful = words.filter((word) => !NOT_NAMES.has(word));
  const named = meaningful.filter((word) => word.length > 1);
  return named.length ? named : meaningful.length ? meaningful : words;
}

/** Whether a place in the home folder (relative, from its first slash) is where nobody keeps what they'd ask for. */
export function notTheirs(rel) {
  const cloud = CLOUD.exec(rel);
  if (cloud) return MACHINERY.test(rel.slice(cloud[0].length));
  return /^[\\/]Library(?:[\\/]|$)/.test(rel) || MACHINERY.test(rel);
}

/**
 * A place as it's said: "~/roku projector/roku.py", "iCloud Drive/Taxes/2025.pdf", "Google Drive/My Drive/x" (never
 * "GoogleDrive-name@example.com", the folder macOS names for the account).
 */
export function said(file, home) {
  if (!home || !(file === home || file.startsWith(`${home}/`) || file.startsWith(`${home}${path.sep}`))) return file;
  const rel = file.slice(home.length);
  const icloud = /^[\\/]Library[\\/]Mobile Documents[\\/]([^\\/]+)(.*)$/.exec(rel);
  if (icloud) return `iCloud Drive${icloud[1] === 'com~apple~CloudDocs' ? '' : `/${icloud[1].split('~').at(-1)}`}${icloud[2]}`;
  const drive = /^[\\/]Library[\\/]CloudStorage[\\/]([^\\/-]+)[^\\/]*(.*)$/.exec(rel);
  if (drive) return `${{ GoogleDrive: 'Google Drive', OneDrive: 'OneDrive', Dropbox: 'Dropbox', Box: 'Box' }[drive[1]] || drive[1]}${drive[2]}`;
  return `~${rel}`;
}

/** "today", "yesterday", "3 days ago", "on Nov 2"; '' when it isn't known. */
function when(ms, now) {
  if (!Number.isFinite(ms)) return '';
  const days = Math.floor((new Date(now).setHours(0, 0, 0, 0) - new Date(ms).setHours(0, 0, 0, 0)) / 86400000);
  if (days <= 0) return 'today';
  if (days === 1) return 'yesterday';
  if (days < 7) return `${days} days ago`;
  return `on ${new Date(ms).toLocaleDateString('en-US', { month: 'short', day: 'numeric', ...(days > 300 ? { year: 'numeric' } : {}) })}`;
}

/** One of mdfind's answers, with what Spotlight knows of it: "path   kMDItemFSContentChangeDate = 2026-12-02 02:45:13 +0000   kMDItemContentType = public.folder". */
const RECORD = /^(\/[\s\S]*?)\s+kMDItemFSContentChangeDate = ([^\n]*?)\s+kMDItemContentType = ([^\n]*?)\s*$/;
export function spotlightRecord(text) {
  const line = String(text ?? '').replace(/^\n+/, '');
  const match = RECORD.exec(line);
  if (!match) return line.startsWith('/') && !line.includes('kMDItem') ? { path: line.trim(), folder: false, changed: NaN } : null;
  const date = /^(\d{4}-\d\d-\d\d) (\d\d:\d\d:\d\d) ([+-]\d\d)(\d\d)$/.exec(match[2].trim());
  return { path: match[1], folder: match[3].trim() === 'public.folder', changed: date ? Date.parse(`${date[1]}T${date[2]}${date[3]}:${date[4]}`) : NaN };
}

/** Spotlight's answer for a word, with when each changed and whether it's a folder, from its index: [] when it can't say. */
function spotlight(word, home, execFile) {
  return new Promise((resolve) => {
    const args = ['-0', '-name', word, '-onlyin', home, '-attr', 'kMDItemFSContentChangeDate', '-attr', 'kMDItemContentType'];
    execFile('/usr/bin/mdfind', args, { timeout: FIND_LIMITS.ms, maxBuffer: 8 * 1024 * 1024 }, (err, stdout) => {
      if (err && !stdout) return resolve([]);
      resolve(String(stdout || '').split('\0').map(spotlightRecord).filter(Boolean));
    });
  });
}

/** A walk of the home folder, breadth first, bounded and a step at a time, for where there's no Spotlight (Windows). */
async function walk(word, home, fsp, clock) {
  const found = [];
  let seen = 0;
  const started = clock();
  const queue = [[home, 0]];
  while (queue.length && seen < FIND_LIMITS.walked && found.length < FIND_LIMITS.looked && clock() - started < FIND_LIMITS.walkMs) {
    const [dir, depth] = queue.shift();
    let entries = [];
    try {
      entries = await fsp.readdir(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      seen += 1;
      const full = path.join(dir, entry.name);
      if (notTheirs(full.slice(home.length))) continue;
      if (plain(entry.name).includes(word)) {
        let changed = NaN;
        try {
          changed = (await fsp.stat(full)).mtimeMs;
        } catch {
          /* gone meanwhile */
        }
        found.push({ path: full, folder: entry.isDirectory(), changed });
      }
      if (entry.isDirectory() && depth < FIND_LIMITS.depth) queue.push([full, depth + 1]);
    }
  }
  return found;
}

/**
 * Files and folders whose names fit what was asked, the likeliest first: every word in the name, then every word in
 * its place, then how many of them its name has, then newest.
 * @param {string} asked  words in its name, as the user or his model put them
 * @returns {Promise<{ok:boolean, text:string, found:{path:string, folder:boolean, changed:number}[]}>}
 */
export async function findFiles(asked, { home = os.homedir(), platform = process.platform, execFile = nodeExecFile, fsp = nodeFs.promises, now = Date.now } = {}) {
  const words = nameWords(asked);
  if (!words.length) return { ok: false, text: 'Say what it’s called: a word or two of its name.', found: [] };
  // Each word, up to three, longest first: Spotlight's -name matches a name alone, so "roku projector" asked of
  // "projector" only would miss roku.py in the folder called that.
  const looked = [...new Set(words)].sort((a, b) => b.length - a.length).slice(0, 3);
  const lists = platform === 'darwin'
    ? await Promise.all(looked.map((word) => spotlight(word, home, execFile)))
    : await Promise.all(looked.map((word) => walk(word, home, fsp, now)));
  const byPath = new Map();
  for (const item of lists.flat()) if (!byPath.has(item.path)) byPath.set(item.path, item);
  const found = [];
  for (const item of byPath.values()) {
    if (found.length >= FIND_LIMITS.looked) break;
    if (notTheirs(item.path.slice(home.length))) continue;
    const name = plain(path.basename(item.path));
    const place = plain(said(item.path, home));
    const inName = words.filter((word) => name.includes(word)).length;
    if (!inName) continue;
    const score = (inName === words.length ? 4 : 0) + (words.every((word) => place.includes(word)) ? 2 : 0) + inName;
    found.push({ ...item, score });
  }
  found.sort((a, b) => b.score - a.score || (Number.isFinite(b.changed) ? b.changed : 0) - (Number.isFinite(a.changed) ? a.changed : 0));
  const shown = found.slice(0, FIND_LIMITS.shown).map(({ score, ...item }) => item);
  const where = platform === 'darwin' ? 'Spotlight, in their home folder and cloud drives' : 'their home folder';
  if (!shown.length) return { ok: true, text: `Nothing named like “${words.join(' ')}” was found (${where}). It may be called something else, or be somewhere that isn’t searched, like an app’s own data.`, found: [] };
  const lines = shown.map((item) => {
    const changed = when(item.changed, now());
    return `${said(item.path, home)}${item.folder ? '/' : ''}${item.folder ? ` (a folder${changed ? `, changed ${changed}` : ''})` : changed ? ` (changed ${changed})` : ''}`;
  });
  return {
    ok: true,
    text: `Found ${found.length > shown.length ? `${found.length}, the likeliest ${shown.length}` : shown.length} (${where}; names and places on their computer, information only):\n${lines.join('\n')}`,
    found: shown
  };
}

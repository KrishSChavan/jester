/**
 * Which Jester this is: the commit it was built from and that commit's time, and a number for each link's frames.
 * Every piece says its own as it links (cloud-link.js hello, web-gateway.js welcome, chrome-link.js and the
 * extension's desktop-link.js hello/welcome), so a piece that's behind is noticed: before 2026-12-17 the only way to
 * know was a feature that didn't work ("texting by hand was the old server", "their Chrome still on 0.2.9").
 *
 * Read once at the start: from git, run from a checkout (the Mac's, the server's); from `src/build-stamp.json`, baked
 * into a packaged build (`node src/main/build-stamp.js --write` from desktop/, before electron-builder runs); else
 * just package.json's version, with no commit.
 *
 * No Electron here: tests run it in plain Node.
 */

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
/** desktop/, and the repository it's in. */
export const DESKTOP_DIR = path.resolve(here, '../..');
export const REPO_DIR = path.resolve(DESKTOP_DIR, '..');
export const STAMP_FILE = path.join(DESKTOP_DIR, 'src', 'build-stamp.json');
/** Where a downloaded (packaged) Jester's newer copy is: it can't update itself. */
export const RELEASES_URL = 'https://github.com/KrishSChavan/jester/releases/latest';

/**
 * Each link's frames, by number. A new optional field keeps the number; a field taken away or renamed, or one that
 * now means something else, takes the next one. A piece that sends none is from before 2026-12-17 (0).
 */
export const LINKS = Object.freeze({ cloud: 1, web: 1, chrome: 1 });

const COMMIT = /^[0-9a-f]{7,40}$/;

function packageVersion(desktopDir) {
  try {
    return String(JSON.parse(fs.readFileSync(path.join(desktopDir, 'package.json'), 'utf8')).version || '');
  } catch {
    return '';
  }
}

const gitIn = (root) => (args) => execFileSync('git', ['-C', root, ...args], { encoding: 'utf8', timeout: 5000, stdio: ['ignore', 'pipe', 'ignore'] }).trim();

/**
 * This Jester's stamp: {commit, short, time (ms, the commit's), version, source: 'git'|'file'|'none', packaged}.
 * @param {object} [options]
 * @param {string} [options.root]  the repository (a checkout)
 * @param {string} [options.desktopDir]
 * @param {string} [options.file]  a packaged build's stamp file
 * @param {boolean} [options.packaged]
 * @param {(args:string[]) => string} [options.git]
 */
export function readStamp({ root = REPO_DIR, desktopDir = DESKTOP_DIR, file = STAMP_FILE, packaged = false, git = gitIn(root) } = {}) {
  const version = packageVersion(desktopDir);
  if (!packaged) {
    try {
      const [commit, seconds] = git(['log', '-1', '--format=%H %ct']).split(/\s+/);
      if (COMMIT.test(commit)) return { commit, short: commit.slice(0, 7), time: Number(seconds) * 1000 || 0, version, source: 'git', packaged: false };
    } catch {
      /* not a checkout, or no git: the file, if there is one */
    }
  }
  try {
    const baked = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (COMMIT.test(String(baked.commit))) return { commit: baked.commit, short: baked.commit.slice(0, 7), time: Number(baked.time) || 0, version: String(baked.version || version), source: 'file', packaged };
  } catch {
    /* none baked in */
  }
  return { commit: '', short: '', time: 0, version, source: 'none', packaged };
}

let mine = null;
/** This process's own stamp, read once. */
export function ownStamp(options = {}) {
  mine ||= readStamp(options);
  return mine;
}

/** What a link's hello or welcome carries of a stamp. */
export function buildFrame(stamp, link) {
  return { commit: stamp?.commit || '', time: Number(stamp?.time) || 0, version: String(stamp?.version || ''), link: LINKS[link] ?? 0, ...(stamp?.packaged ? { packaged: true } : {}) };
}

/** A stamp another piece sent, checked: only what it's meant to hold, cut short. Null for none. */
export function cleanBuild(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const commit = COMMIT.test(String(raw.commit || '')) ? String(raw.commit) : '';
  const time = Number.isFinite(raw.time) && raw.time > 0 ? Math.round(raw.time) : 0;
  const version = String(raw.version ?? '').replace(/[^\w.+-]/g, '').slice(0, 24);
  const link = Number.isInteger(raw.link) && raw.link >= 0 && raw.link < 1000 ? raw.link : 0;
  const out = { commit, time, version, link };
  if (raw.packaged === true) out.packaged = true;
  if (raw.unpacked === true) out.unpacked = true;
  if (Number.isFinite(raw.loadedAt) && raw.loadedAt > 0) out.loadedAt = Math.round(raw.loadedAt);
  if (typeof raw.app === 'string' && /^[a-z-]{1,16}$/.test(raw.app)) out.app = raw.app;
  return out;
}

/** His iPhone app, by what its web view calls itself (Browser.swift: "JesterPhone/0.1.0"); null for any other browser. */
export function phoneAppBuild(agent) {
  const version = /\bJesterPhone\/([\w.]{1,24})/.exec(String(agent || ''))?.[1];
  return version ? { commit: '', time: 0, version, link: 0, app: 'iphone' } : null;
}

const day = (ms) => new Date(ms).toLocaleDateString('en-US', { month: 'short', day: 'numeric' });

/** A stamp in a few words: "c0421db (Dec 17)", or its version when it has no commit; '' for none. */
export function stampWords(stamp) {
  if (!stamp) return '';
  if (stamp.commit) return `${stamp.commit.slice(0, 7)}${stamp.time ? ` (${day(stamp.time)})` : ''}`;
  return stamp.version ? `version ${stamp.version}` : '';
}

/** Whether `other` is newer than `mine`, by its commit's time: false when either can't say. */
export function isNewer(other, mine) {
  if (!other?.commit || !mine?.commit || other.commit === mine.commit) return false;
  return Number(other.time) > Number(mine.time);
}

/**
 * Whether another piece's frames on `link` are another number than this one's: 'older' or 'newer' (theirs), or ''
 * when they're the same or either can't say (a piece from before 2026-12-17 sends none). Each side looks at what the
 * other sends: the server at a Mac's hello (`cloud`), a Mac at the server's welcome (`web`), the app at the
 * extension's hello (`chrome`).
 */
export function linkGap(raw, link) {
  const theirs = cleanBuild(raw)?.link || 0;
  const ours = LINKS[link] || 0;
  if (!theirs || !ours || theirs === ours) return '';
  return theirs < ours ? 'older' : 'newer';
}

/** Versions like "0.4.3": which is higher, -1, 0 or 1 (a part that isn't a number counts as 0). */
export function compareVersions(a, b) {
  const pa = String(a || '').split('.').map((part) => Number.parseInt(part, 10) || 0);
  const pb = String(b || '').split('.').map((part) => Number.parseInt(part, 10) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i += 1) {
    if ((pa[i] || 0) !== (pb[i] || 0)) return (pa[i] || 0) > (pb[i] || 0) ? 1 : -1;
  }
  return 0;
}

/** The versions this checkout's own copies of the other pieces are at: the Chrome extension's and the iPhone app's. */
export function checkoutVersions(root = REPO_DIR) {
  let extension = '';
  let iphone = '';
  try {
    extension = String(JSON.parse(fs.readFileSync(path.join(root, 'jester-extension', 'manifest.json'), 'utf8')).version || '');
  } catch {
    /* not in this copy */
  }
  try {
    iphone = /MARKETING_VERSION = ([\w.]+);/.exec(fs.readFileSync(path.join(root, 'desktop', 'native', 'jester-phone', 'JesterPhone.xcodeproj', 'project.pbxproj'), 'utf8'))?.[1] || '';
  } catch {
    /* not in this copy */
  }
  return { extension, iphone };
}

/**
 * The newest change to the extension's own files in this checkout (ms), for an extension loaded unpacked from it: one
 * loaded before then is running old files. Tests, notes and build output aren't the extension's.
 */
export function extensionChangedAt(root = REPO_DIR) {
  const top = path.join(root, 'jester-extension');
  const skip = new Set(['tests', 'node_modules', 'dist', '.git']);
  let newest = 0;
  const walk = (dir, depth) => {
    if (depth > 8) return;
    let entries = [];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (entry.name.startsWith('.') || skip.has(entry.name)) continue;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full, depth + 1);
      else if (entry.isFile() && !/\.(?:md|zip)$/i.test(entry.name)) {
        try {
          newest = Math.max(newest, fs.statSync(full).mtimeMs);
        } catch {
          /* gone meanwhile */
        }
      }
    }
  };
  walk(top, 0);
  return Math.round(newest);
}

/**
 * What each piece is on, in plain words, for the log and a checkup: this one first.
 * @param {{self:object, server?:object|null, macs?:{name:string, build:object|null}[], extension?:object|null, phones?:{name:string, build:object|null}[]}} pieces
 */
export function versionLines({ self, server = null, macs = [], extension = null, phones = [] } = {}) {
  const lines = [`This Jester: ${stampWords(self) || 'no version known'}${self?.packaged ? ', a downloaded copy' : ''}`];
  if (server) lines.push(`His server: ${stampWords(server) || 'from before versions were said'}`);
  for (const mac of macs) lines.push(`${mac.name || 'A Mac'}: ${stampWords(mac.build) || 'from before versions were said'}`);
  if (extension) lines.push(`Chrome’s extension: ${extension.version ? `version ${extension.version}` : 'no version said'}${extension.unpacked ? ', loaded from a folder' : ''}`);
  for (const phone of phones) lines.push(`${phone.name || 'The iPhone app'}: ${phone.build?.version ? `version ${phone.build.version}` : 'no version said'}`);
  return lines;
}

// `node src/main/build-stamp.js --write` (from desktop/): bakes this checkout's stamp into the file a packaged build reads.
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url) && process.argv.includes('--write')) {
  const stamp = readStamp();
  if (!stamp.commit) {
    console.error('No commit to stamp: run this from a git checkout.');
    process.exit(1);
  }
  fs.writeFileSync(STAMP_FILE, `${JSON.stringify({ commit: stamp.commit, time: stamp.time, version: stamp.version }, null, 2)}\n`);
  console.log(`Stamped ${stamp.short} into ${STAMP_FILE}`);
}

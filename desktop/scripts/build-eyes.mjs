/**
 * Builds native/jester-eyes (macOS): the helper that watches the screen while Jester works on it (src/main/eyes.js),
 * with ScreenCaptureKit and, for words, Vision. Built with the Xcode command line tools' swiftc, for Apple silicon and
 * Intel both, and remade only when its source, or how it's built, changes. jester-app.mjs builds it too, so `npm run app`,
 * `npm run dev:mac`, `npm start` and `npm run launcher` all leave it ready.
 *
 *   npm run eyes
 *   native/jester-eyes/build/jester-eyes --self-test     what needs no screen and no permission
 */

import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = fileURLToPath(import.meta.url);
const folder = path.resolve(path.dirname(here), '../native/jester-eyes');
export const SOURCE = path.join(folder, 'eyes.swift');
export const HELPER = path.join(folder, 'build/jester-eyes');
/** A still taken through a stream's own filter (SCScreenshotManager) is macOS 14's. */
const LEAST_MACOS = '14.0';

/** swiftc's arguments for building `source` into `out` for one architecture. */
export function swiftArgs(source, out, arch) {
  return ['swiftc', '-swift-version', '5', '-O', '-target', `${arch}-apple-macos${LEAST_MACOS}`, '-o', out, source];
}

/**
 * The helper's path, built first if it's missing or its source has changed since.
 * @param {{source?:string, out?:string, log?:(line:string)=>void}} [options]
 */
export function buildEyes({ source = SOURCE, out = HELPER, log = (line) => console.log(line) } = {}) {
  if (process.platform !== 'darwin') throw new Error('jester-eyes is for macOS.');
  // How it's built counts as well: a build for another macOS is another helper.
  const made = crypto.createHash('sha256').update(fs.readFileSync(source)).update(JSON.stringify(swiftArgs('', '', ''))).digest('hex');
  const stamp = `${out}.source`;
  const have = fs.existsSync(out) && fs.existsSync(stamp) ? fs.readFileSync(stamp, 'utf8').trim() : '';
  if (have === made) return out;
  fs.mkdirSync(path.dirname(out), { recursive: true });
  const parts = [];
  for (const arch of ['arm64', 'x86_64']) {
    const part = `${out}.${arch}`;
    const result = spawnSync('xcrun', swiftArgs(source, part, arch), { encoding: 'utf8' });
    if (result.status !== 0) {
      for (const each of [...parts, part]) fs.rmSync(each, { force: true });
      const why = (result.stderr || result.error?.message || '').trim().split('\n').filter((line) => /error/.test(line)).join('\n');
      throw new Error(`Couldn’t build jester-eyes (it needs the Xcode command line tools: xcode-select --install). ${why}`);
    }
    parts.push(part);
  }
  const building = `${out}.building`;
  const joined = spawnSync('lipo', ['-create', '-output', building, ...parts], { encoding: 'utf8' });
  for (const part of parts) fs.rmSync(part, { force: true });
  if (joined.status !== 0) {
    fs.rmSync(building, { force: true });
    throw new Error(`Couldn’t build jester-eyes: ${(joined.stderr || '').trim()}`);
  }
  // Swapped in whole: a Jester that's running keeps the one it started.
  fs.renameSync(building, out);
  fs.writeFileSync(stamp, `${made}\n`);
  log(`Built ${out}.`);
  return out;
}

if (process.argv[1] && path.resolve(process.argv[1]) === here) {
  try {
    let said = false;
    const out = buildEyes({ log: (line) => ((said = true), console.log(line)) });
    if (!said) console.log(`${out} is up to date.`);
  } catch (err) {
    console.error(err.message);
    process.exit(1);
  }
}

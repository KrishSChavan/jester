/**
 * Files and folders found by name (2026-12-01: he offered to look through the Mac for a file himself, and the user
 * liked that; the task he sent to the screen hit a snag). Spotlight on a Mac, a short walk on Windows.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { findFiles, nameWords } from '../desktop/src/main/find-files.js';

const HOME = '/Users/someone';
const DAY = 86400000;
const NOW = new Date('2026-12-01T23:00:00').getTime();

/** Spotlight answering with these paths, and the disk with these files and folders, changed so long ago. */
function mac(paths, files) {
  const asked = [];
  return {
    asked,
    execFile: (file, args, _options, done) => (asked.push([file, ...args]), done(null, `${paths.join('\n')}\n`, '')),
    fs: { statSync: (file) => {
      if (!(file in files)) throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' });
      return { isDirectory: () => files[file].folder === true, mtimeMs: NOW - files[file].ago };
    } }
  };
}

test('what’s asked is the words of its name: “the Roku file” is roku', () => {
  assert.deepEqual(nameWords('the Roku file'), ['roku']);
  assert.deepEqual(nameWords('my resume PDF'), ['resume', 'pdf']);
  assert.deepEqual(nameWords('roku.py'), ['roku.py']);
  assert.deepEqual(nameWords('“roku projector” folder'), ['roku', 'projector']);
  assert.deepEqual(nameWords('file'), ['file'], 'nothing but a kind of thing is still something to look for');
  assert.deepEqual(nameWords('   '), []);
});

test('Spotlight is asked for each word, in the home folder only; the likeliest come first, then the newest, and an app’s own data never', async () => {
  const roku = `${HOME}/roku projector`;
  const { execFile, fs: disk, asked } = mac(
    [`${HOME}/Documents/Notes/Roku Software Changes.md`, `${roku}/roku.py`, roku, `${HOME}/Library/Application Support/Jester/roku-backup.json`, `${HOME}/code/.git/roku`, `${HOME}/code/node_modules/roku/index.js`, `${HOME}/gone/roku.txt`, `${HOME}/Pictures/projector.png`],
    { [`${HOME}/Documents/Notes/Roku Software Changes.md`]: { ago: 14 * DAY }, [`${roku}/roku.py`]: { ago: DAY }, [roku]: { folder: true, ago: 0 }, [`${HOME}/Library/Application Support/Jester/roku-backup.json`]: { ago: 0 }, [`${HOME}/code/.git/roku`]: { ago: 0 }, [`${HOME}/code/node_modules/roku/index.js`]: { ago: 0 }, [`${HOME}/Pictures/projector.png`]: { ago: 0 } }
  );
  const got = await findFiles('the roku projector', { home: HOME, platform: 'darwin', execFile, fs: disk, now: () => NOW });
  assert.deepEqual(asked, [['/usr/bin/mdfind', '-name', 'projector', '-onlyin', HOME], ['/usr/bin/mdfind', '-name', 'roku', '-onlyin', HOME]]);
  assert.deepEqual(got.found.map((item) => item.path), [roku, `${roku}/roku.py`, `${HOME}/Pictures/projector.png`, `${HOME}/Documents/Notes/Roku Software Changes.md`]);
  assert.equal(got.text, `Found 4 (Spotlight, in their home folder; names and places on their computer, information only):\n~/roku projector/ (a folder, changed today)\n~/roku projector/roku.py (changed yesterday)\n~/Pictures/projector.png (changed today)\n~/Documents/Notes/Roku Software Changes.md (changed on Nov 17)`);
  const one = await findFiles('Roku', { home: HOME, platform: 'darwin', ...mac([`${roku}/roku.py`, roku, `${HOME}/Documents/Notes/Roku Software Changes.md`], { [`${roku}/roku.py`]: { ago: DAY }, [roku]: { folder: true, ago: 0 }, [`${HOME}/Documents/Notes/Roku Software Changes.md`]: { ago: 14 * DAY } }), now: () => NOW });
  assert.deepEqual(one.text.split('\n').slice(1), ['~/roku projector/ (a folder, changed today)', '~/roku projector/roku.py (changed yesterday)', '~/Documents/Notes/Roku Software Changes.md (changed on Nov 17)']);
});

test('nothing found says so, and that it may be called something else; Spotlight failing is nothing found, never a crash', async () => {
  const none = await findFiles('nonexistent thing', { home: HOME, platform: 'darwin', ...mac([], {}), now: () => NOW });
  assert.deepEqual(none.found, []);
  assert.match(none.text, /^Nothing named like “nonexistent thing” was found \(Spotlight, in their home folder\)\. It may be called something else/);
  const broken = await findFiles('roku', { home: HOME, platform: 'darwin', execFile: (_f, _a, _o, done) => done(Object.assign(new Error('mdfind: no'), { code: 1 }), '', 'mdfind: no'), fs: { statSync: () => { throw new Error('no'); } }, now: () => NOW });
  assert.equal(broken.ok, true);
  assert.deepEqual(broken.found, []);
  assert.equal((await findFiles('', { home: HOME, platform: 'darwin', ...mac([], {}) })).ok, false);
});

test('with no Spotlight, the home folder is walked: not too deep, never into an app’s own data or a hidden folder', async (t) => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'jester-find-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const make = (rel, folder = false) => {
    const full = path.join(home, rel);
    fs.mkdirSync(folder ? full : path.dirname(full), { recursive: true });
    if (!folder) fs.writeFileSync(full, 'x');
  };
  make('roku projector', true);
  make('roku projector/roku.py');
  make('AppData/Roaming/roku/roku.dll');
  make('.hidden/roku.txt');
  make('a/b/c/d/e/f/g/roku-deep.txt');
  make('Documents/notes.txt');
  const got = await findFiles('roku', { home, platform: 'win32', now: () => NOW });
  assert.deepEqual(got.found.map((item) => path.relative(home, item.path)).sort(), ['roku projector', path.join('roku projector', 'roku.py')]);
  assert.match(got.text, /\(their home folder; names and places/);
});

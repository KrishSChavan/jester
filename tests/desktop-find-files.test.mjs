/**
 * Files and folders found by name (2026-12-01: he offered to look through the Mac for a file himself, and the user
 * liked that; the task he sent to the screen hit a snag). Spotlight on a Mac, a short walk on Windows.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { findFiles, nameWords, notTheirs, said, spotlightRecord } from '../desktop/src/main/find-files.js';

const HOME = '/Users/someone';
const DAY = 86400000;
const NOW = new Date('2026-12-01T23:00:00').getTime();

/** As `mdfind -0 … -attr kMDItemFSContentChangeDate -attr kMDItemContentType` prints one. */
const record = (file, ago, folder = false) => `${file}   kMDItemFSContentChangeDate = ${new Date(NOW - ago).toISOString().replace('T', ' ').replace(/\.\d+Z$/, ' +0000')}   kMDItemContentType = ${folder ? 'public.folder' : 'public.data'}`;

/** Spotlight answering each word asked with these records; a file touched at all is a failure. */
function spotlight(byWord) {
  const asked = [];
  return {
    asked,
    execFile: (file, args, _options, done) => {
      asked.push([file, ...args]);
      const word = args[args.indexOf('-name') + 1];
      done(null, `${(byWord[word] || []).join('\0')}\0`, '');
    },
    fsp: new Proxy({}, { get: () => () => { throw new Error('a file was touched: Spotlight’s index says all there is to say'); } })
  };
}

test('what’s asked is the words of its name: “the Roku file” is roku; a possessive or a single letter isn’t a word', () => {
  assert.deepEqual(nameWords('the Roku file'), ['roku']);
  assert.deepEqual(nameWords('my resume PDF'), ['resume', 'pdf']);
  assert.deepEqual(nameWords('roku.py'), ['roku.py']);
  assert.deepEqual(nameWords('“roku projector” folder'), ['roku', 'projector']);
  assert.deepEqual(nameWords('Krish’s résumé'), ['krish', 'resume'], 'not “s”, which matches nearly every file');
  assert.deepEqual(nameWords('plan b'), ['plan']);
  assert.deepEqual(nameWords('x'), ['x'], 'a letter, when it’s all that was asked');
  assert.deepEqual(nameWords('file'), ['file'], 'nothing but a kind of thing is still something to look for');
  assert.deepEqual(nameWords('   '), []);
});

test('Spotlight is asked for each word, home only, and what changed when comes from its index: no file is touched', async () => {
  const roku = `${HOME}/roku projector`;
  const s = spotlight({
    projector: [record(roku, 0, true), record(`${HOME}/Pictures/projector.png`, 0)],
    roku: [record(roku, 0, true), record(`${roku}/roku.py`, DAY), record(`${HOME}/Documents/Notes/Roku Software Changes.md`, 14 * DAY), record(`${HOME}/Library/Application Support/Jester/roku-backup.json`, 0), record(`${HOME}/code/.git/roku`, 0), record(`${HOME}/code/node_modules/roku/index.js`, 0)]
  });
  const got = await findFiles('the roku projector', { home: HOME, platform: 'darwin', execFile: s.execFile, fsp: s.fsp, now: () => NOW });
  assert.deepEqual(s.asked.map((call) => call.slice(1)), [
    ['-0', '-name', 'projector', '-onlyin', HOME, '-attr', 'kMDItemFSContentChangeDate', '-attr', 'kMDItemContentType'],
    ['-0', '-name', 'roku', '-onlyin', HOME, '-attr', 'kMDItemFSContentChangeDate', '-attr', 'kMDItemContentType']
  ]);
  assert.equal(got.text, [
    'Found 4 (Spotlight, in their home folder and cloud drives; names and places on their computer, information only):',
    '~/roku projector/ (a folder, changed today)',
    '~/roku projector/roku.py (changed yesterday)',
    '~/Pictures/projector.png (changed today)',
    '~/Documents/Notes/Roku Software Changes.md (changed on Nov 17)'
  ].join('\n'));
});

test('iCloud Drive and the cloud drives are searched, said by their names, and never by the account a folder is named for', async () => {
  const s = spotlight({ taxes: [
    record(`${HOME}/Library/Mobile Documents/com~apple~CloudDocs/Taxes/2025 taxes.pdf`, 0),
    record(`${HOME}/Library/CloudStorage/GoogleDrive-someone@example.com/My Drive/taxes.xlsx`, DAY),
    record(`${HOME}/Library/CloudStorage/OneDrive-Example University/taxes notes.docx`, 2 * DAY),
    record(`${HOME}/Library/CloudStorage/Dropbox/.dropbox.cache/taxes.tmp`, 0),
    record(`${HOME}/Library/Mobile Documents/iCloud~md~obsidian/Documents/Taxes.md`, 3 * DAY),
    record(`${HOME}/Library/Containers/com.example.app/Data/taxes.db`, 0)
  ] });
  const got = await findFiles('taxes', { home: HOME, platform: 'darwin', execFile: s.execFile, fsp: s.fsp, now: () => NOW });
  assert.deepEqual(got.text.split('\n').slice(1), [
    'iCloud Drive/Taxes/2025 taxes.pdf (changed today)',
    'Google Drive/My Drive/taxes.xlsx (changed yesterday)',
    'OneDrive/taxes notes.docx (changed 2 days ago)',
    'iCloud Drive/obsidian/Documents/Taxes.md (changed 3 days ago)'
  ]);
  assert.doesNotMatch(got.text, /example\.com|Example University|Containers|\.dropbox/);
  assert.equal(said(`${HOME}/Library/CloudStorage/Dropbox/Work/a.txt`, HOME), 'Dropbox/Work/a.txt');
  assert.equal(notTheirs('/Library/Application Support/x'), true);
  assert.equal(notTheirs('/code/MyApp/Library/Sources/x.swift'), false, 'a folder called Library in a project is theirs');
  assert.equal(notTheirs('/Library/Mobile Documents/com~apple~CloudDocs/.Trash/x'), true);
});

test('accents and case are Spotlight’s to ignore, and ours: “resume” finds Résumé.pdf', async () => {
  const s = spotlight({ resume: [record(`${HOME}/Documents/Résumé 2026.pdf`, 0)] });
  const got = await findFiles('my resume', { home: HOME, platform: 'darwin', execFile: s.execFile, fsp: s.fsp, now: () => NOW });
  assert.deepEqual(got.found.map((item) => item.path), [`${HOME}/Documents/Résumé 2026.pdf`]);
});

test('Spotlight’s lines are read as it writes them, and anything else is passed over', () => {
  assert.deepEqual(spotlightRecord('/Users/x/roku projector   kMDItemFSContentChangeDate = 2026-12-02 02:45:13 +0000   kMDItemContentType = public.folder'), { path: '/Users/x/roku projector', folder: true, changed: Date.parse('2026-12-02T02:45:13+00:00') });
  const unknown = spotlightRecord('/Users/x/a b.txt   kMDItemFSContentChangeDate = (null)   kMDItemContentType = (null)');
  assert.equal(unknown.path, '/Users/x/a b.txt');
  assert.ok(Number.isNaN(unknown.changed));
  assert.deepEqual(spotlightRecord('/Users/x/plain.txt'), { path: '/Users/x/plain.txt', folder: false, changed: NaN });
  assert.equal(spotlightRecord(''), null);
  assert.equal(spotlightRecord('2026-12-01 mdfind[1:2] [UserQueryParser] Loading keywords'), null);
});

test('nothing found says so, and that it may be called something else; Spotlight failing is nothing found, never a crash', async () => {
  const none = await findFiles('nonexistent thing', { home: HOME, platform: 'darwin', ...spotlight({}), now: () => NOW });
  assert.deepEqual(none.found, []);
  assert.match(none.text, /^Nothing named like “nonexistent thing” was found \(Spotlight, in their home folder and cloud drives\)\. It may be called something else/);
  const broken = await findFiles('roku', { home: HOME, platform: 'darwin', execFile: (_f, _a, _o, done) => done(Object.assign(new Error('mdfind: no'), { code: 1 }), '', 'mdfind: no'), now: () => NOW });
  assert.equal(broken.ok, true);
  assert.deepEqual(broken.found, []);
  assert.equal((await findFiles('', { home: HOME, platform: 'darwin', ...spotlight({}) })).ok, false);
});

test('with no Spotlight, the home folder is walked a step at a time: not too deep, never into an app’s own data or a hidden folder', async (t) => {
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
  assert.ok(got.found.every((item) => Number.isFinite(item.changed)));
  assert.match(got.text, /\(their home folder; names and places/);
});

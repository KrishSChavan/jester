// The phone's script words (desktop/native/jester-phone/Phone/Offline/ScriptWords.swift) against the JS they port:
// script-words.js, the parts of script-manifest.js and scripts.js it uses, numberFrom and timed-words.js (the user,
// 2026-12-18: with his server down, the iPhone matches script phrases itself). tools/script-words-vectors.mjs runs the
// real JS over the user's two manifests (read, never written; made-up ones alone where they aren't) and writes down
// every answer; tools/script-words-check.swift checks the Swift gives the same, byte for byte. Needs swiftc, so it
// runs only when asked:
//   JESTER_SWIFT_INTEROP=1 node --test tests/desktop-script-words-swift.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const PHONE = fileURLToPath(new URL('../desktop/native/jester-phone/', import.meta.url));

const skip = process.env.JESTER_SWIFT_INTEROP !== '1' ? 'set JESTER_SWIFT_INTEROP=1 to run swiftc' : false;

test('the phone’s script words say what the JS says, vector for vector', { skip, timeout: 900_000 }, () => {
  const work = mkdtempSync(join(tmpdir(), 'script-words-'));
  try {
    const vectors = join(work, 'script-words-vectors.json');
    const written = execFileSync(process.execPath, [join(PHONE, 'tools', 'script-words-vectors.mjs')],
      { encoding: 'utf8', timeout: 300_000, maxBuffer: 256 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'] });
    writeFileSync(vectors, written);
    const made = JSON.parse(written);
    // What the made-up manifests alone give: the user's own add to it.
    assert.ok(made.match.length >= 3000 && made.step.length >= 1000 && made.outcome.length >= 2000 && made.scene.length >= 500, 'the vectors cover sentences, steps, outcomes and scenes');
    assert.ok(made.timed.length >= 60 && made.plain.length >= 250 && made.jsString.length >= 200 && made.jsNumber.length >= 30, 'and times, plain words and numbers');

    const check = join(work, 'script-words-check');
    execFileSync('swiftc', ['-O', '-parse-as-library', join(PHONE, 'Phone', 'Offline', 'ScriptWords.swift'), join(PHONE, 'tools', 'script-words-check.swift'), '-o', check],
      { encoding: 'utf8', timeout: 600_000, stdio: ['ignore', 'pipe', 'pipe'] });
    let said;
    try {
      said = execFileSync(check, [vectors], { encoding: 'utf8', timeout: 300_000, maxBuffer: 16 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'] });
    } catch (failed) {
      assert.fail(`the Swift differs from the JS:\n${String(failed.stdout || '').slice(-6000)}`);
    }
    assert.match(said, /^script-words-check: all \d+ vectors match the JS/m);
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
});

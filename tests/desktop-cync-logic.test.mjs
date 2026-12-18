// The phone's lights.py (desktop/native/jester-phone/Phone/Hands/CyncLogic.swift) against the user's own lights.py
// (the user, 2026-12-18: Cync stays Bluetooth-only and the iPhone drives the bulbs itself). tools/cync-vectors.py runs
// lights.py read-only with a made-up setup and made-up bulbs in place of Bluetooth and writes down every answer;
// tools/cync-logic-check.swift checks the Swift gives the same, byte for byte, whole command lines included. Needs
// swiftc and the lights folder's Python, so it runs only when asked:
//   JESTER_SWIFT_INTEROP=1 node --test tests/desktop-cync-logic.test.mjs
// (CYNC_LIGHTS_DIR points it at the lights folder when it isn't ~/bluetooth lights.) Nothing here touches Bluetooth
// or the user's ~/.config/cync-lights/config.json.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const PHONE = fileURLToPath(new URL('../desktop/native/jester-phone/', import.meta.url));
const LIGHTS = process.env.CYNC_LIGHTS_DIR || join(homedir(), 'bluetooth lights');
const PYTHON = join(LIGHTS, '.venv', 'bin', 'python');

const skip = process.env.JESTER_SWIFT_INTEROP !== '1' ? 'set JESTER_SWIFT_INTEROP=1 to run swiftc and lights.py'
  : !existsSync(join(LIGHTS, 'lights.py')) || !existsSync(PYTHON) ? `no lights.py with its .venv at ${LIGHTS}` : false;

test('the phone’s lights.py says what lights.py says, vector for vector', { skip, timeout: 900_000 }, () => {
  const work = mkdtempSync(join(tmpdir(), 'cync-logic-'));
  try {
    const vectors = join(work, 'cync-vectors.json');
    // -I: lights.py's folder is passed in, nothing from the environment or the user's site-packages leaks into the run.
    const written = execFileSync(PYTHON, ['-I', join(PHONE, 'tools', 'cync-vectors.py'), LIGHTS],
      { encoding: 'utf8', timeout: 300_000, maxBuffer: 64 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'] });
    writeFileSync(vectors, written);
    const made = JSON.parse(written);
    assert.ok(made.runs.length >= 30 && made.argv.length >= 80 && made.crypto.encrypt.length >= 60, 'the vectors cover commands, argv and crypto');

    const check = join(work, 'cync-logic-check');
    execFileSync('swiftc', ['-parse-as-library', join(PHONE, 'Phone', 'Hands', 'CyncLogic.swift'), join(PHONE, 'tools', 'cync-logic-check.swift'), '-o', check],
      { encoding: 'utf8', timeout: 600_000, stdio: ['ignore', 'pipe', 'pipe'] });
    let said;
    try {
      said = execFileSync(check, [vectors], { encoding: 'utf8', timeout: 300_000, maxBuffer: 16 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'] });
    } catch (failed) {
      assert.fail(`the Swift differs from lights.py:\n${String(failed.stdout || '').slice(-6000)}`);
    }
    assert.match(said, /^cync-logic-check: all \d+ vectors match lights\.py/m);
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
});

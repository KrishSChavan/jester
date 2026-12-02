/**
 * His server runs on UTC; the user's device doesn't. At 1:06 AM Eastern he read 6:06 off the server's clock and said
 * a 1:10 request had passed (2026-12-02). The device's zone is kept as TZ, and on disk for a restart.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createDeviceZone, validZone } from '../desktop/src/main/device-zone.js';

test('only a zone Intl knows is taken', () => {
  assert.equal(validZone('America/New_York'), 'America/New_York');
  assert.equal(validZone(' Europe/London\n'), 'Europe/London');
  for (const bad of ['', 'Mars/Olympus', '../etc/passwd', 'America/New_York; rm', null, 42]) assert.equal(validZone(bad), '', String(bad));
});

test('the device’s zone becomes the process’s, is kept, and is put back after a restart', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jester-zone-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'time-zone');
  const env = { TZ: 'UTC' };
  const zone = createDeviceZone({ file, env });
  assert.equal(zone.restore(), '', 'nothing kept yet: still UTC');
  assert.equal(env.TZ, 'UTC');
  assert.equal(zone.use('Nowhere/Land'), false);
  assert.equal(zone.use('America/New_York'), true);
  assert.equal(env.TZ, 'America/New_York');
  assert.equal(zone.use('America/New_York'), false, 'the same again changes nothing');
  const restarted = { TZ: 'UTC' };
  assert.equal(createDeviceZone({ file, env: restarted }).restore(), 'America/New_York');
  assert.equal(restarted.TZ, 'America/New_York');
});

test('with TZ set, the time he’s told is the device’s: 6:06 UTC is 1:06 AM in State College', () => {
  const before = process.env.TZ;
  try {
    const at = new Date('2026-12-02T06:06:00Z');
    process.env.TZ = 'UTC';
    assert.match(at.toLocaleTimeString('en-US'), /^6:06/);
    process.env.TZ = 'America/New_York';
    assert.match(at.toLocaleTimeString('en-US'), /^1:06/);
  } finally {
    if (before === undefined) delete process.env.TZ;
    else process.env.TZ = before;
  }
});

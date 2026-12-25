// His checkup (the user, 2026-12-17: "a plain-words check everything across server, Mac, phone and Chrome"), and the
// always-on mic watched for going dead: what's found, how each fix is worded, that the silent one at the start never
// asks a model anything, that keys never show, and that a Mac's part comes over the link.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { checkupAsked, createDoctor, eyesFindings, findingIn, groqHearingFindings, micFindings, modelFindings, permissionFindings, phoneFindings, PING_TOKENS, reportOf, startLine, TOLD_AGAIN_MS, wrong, fine } from '../desktop/src/main/doctor.js';
import { BACK_MS, createMicWatch, NO_AUDIO_MS, OPEN_GRACE_MS, REALERT_MS, SILENT_MS } from '../desktop/src/main/mic-watch.js';
import { requestModel } from '../jester-extension/src/background/model-client.js';
import { parseCommand } from '../desktop/src/main/voice-commands.js';
import { permissionItems } from '../desktop/src/main/permission-list.js';
import { createRemoteHands } from '../desktop/src/main/remote-hands.js';

const tick = () => new Promise((resolve) => setImmediate(resolve));
const KEY = 'sk-ant-secret-value-1234567890';
const claude = { id: 'c1', provider: 'anthropic', model: 'claude-haiku-5.5', key: KEY, uses: ['talk', 'act'], plan: 'paid' };
const groq = { id: 'g1', provider: 'groq', model: 'openai/gpt-oss-120b', key: 'gsk_secret_groq_key_0987654321', uses: ['talk'], plan: 'free' };

test('the spoken checkup: the user’s three ways of asking, and never a near miss', () => {
  for (const said of ['Check everything', 'Jester, check everything.', 'run a checkup', 'Can you run a check up?', 'is everything working?', 'Is everything OK with you?', 'do a health check', 'give yourself a checkup']) {
    assert.equal(checkupAsked(said), true, said);
    assert.deepEqual(parseCommand(said), { kind: 'jester', op: 'checkup' }, said);
  }
  for (const said of ['check everything in my inbox', 'is everything working in the kitchen', 'check my email', 'run Spotify', 'everything is working now', 'what time is it']) {
    assert.equal(checkupAsked(said), false, said);
  }
});

test('permissions: what macOS hasn’t allowed, with the exact pane to open', () => {
  const items = permissionItems('darwin', { camera: 'granted', accessibility: 'denied', microphone: 'granted', screen: 'denied' });
  const found = permissionFindings(items, { voiceEnabled: true, gesturesEnabled: true }, { area: 'mac', platform: 'darwin' });
  assert.equal(found.length, 1, 'only what he needs as set up: Screen Recording is optional');
  assert.equal(found[0].ok, false);
  assert.match(found[0].text, /Accessibility isn’t allowed, so I can’t click, type/);
  assert.match(found[0].fix, /Open System Settings › Privacy & Security › Accessibility and switch “Jester” on/);
  const allowed = permissionFindings(permissionItems('darwin', { camera: 'granted', accessibility: 'granted', microphone: 'granted' }), {}, { platform: 'darwin' });
  assert.equal(allowed.length, 1);
  assert.equal(allowed[0].ok, true);
  // Run as npm's Electron, System Settings lists it so: the fix names that.
  assert.match(permissionFindings(items, {}, { platform: 'darwin', listedAs: 'Electron' })[0].fix, /switch “Electron” on/);
});

test('his live eyes: missing, not allowed or stopped by you is worth knowing, never something broken', async () => {
  const [missing] = eyesFindings({ state: 'missing' }, { area: 'mac' });
  assert.deepEqual([missing.area, missing.ok, missing.minor], ['mac', false, true]);
  assert.match(missing.text, /helper I watch the screen with while I work is missing/);
  assert.match(missing.fix, /run “npm run eyes” in desktop/);
  assert.match(eyesFindings({ state: 'missing', packaged: true })[0].fix, /Install Jester again/);
  assert.match(eyesFindings({ state: 'not-allowed' })[0].fix, /System Settings › Privacy & Security › Screen & System Audio Recording/);
  assert.match(eyesFindings({ state: 'not-allowed' })[0].fix, /switch “Jester” on/);
  assert.match(eyesFindings({ state: 'stopped-by-you' })[0].fix, /“Watch the screen while working” off and on again/);
  assert.equal(eyesFindings({ state: 'idle' })[0].ok, true);
  assert.deepEqual(eyesFindings({ state: 'off' }), [], 'switched off: not something to be told of');
  assert.deepEqual(eyesFindings(null), []);
  const doctor = createDoctor({ platform: 'darwin', eyes: () => ({ state: 'missing' }) });
  const report = await doctor.run();
  assert.deepEqual(report.minor.map((finding) => finding.id), ['eyes']);
  assert.equal((await doctor.quiet()).line, '', 'not told at the start');
  // Run as npm's Electron, System Settings lists it so, as for the other permissions.
  const electron = await createDoctor({ platform: 'darwin', listedAs: 'Electron', eyes: () => ({ state: 'not-allowed' }) }).run();
  assert.match(electron.minor[0].fix, /switch “Electron” on/);
  assert.deepEqual((await createDoctor({ platform: 'win32', eyes: () => ({ state: 'missing' }) }).run()).findings, [], 'a Mac’s only');
});

test('the silent checkup asks no model anything: only that a key is there and its provider’s door opens', async () => {
  const asked = [];
  const opened = [];
  const found = await modelFindings([claude, groq], { request: async (options) => (asked.push(options), {}), connect: async (config) => (opened.push(config.provider), { ok: true }) });
  assert.deepEqual(asked, [], 'no model asked');
  assert.deepEqual(opened.sort(), ['anthropic', 'groq']);
  assert.ok(found.every((finding) => finding.ok));
  assert.ok(!JSON.stringify(found).includes(KEY), 'never a key');
  const unreachable = await modelFindings([claude], { connect: async () => ({ ok: false }) });
  assert.equal(unreachable[0].ok, false);
  assert.match(unreachable[0].text, /couldn’t reach Claude \(claude-haiku-5\.5\)’s servers/);
  const keyless = await modelFindings([{ ...claude, key: '' }], { connect: async () => ({ ok: true }) });
  assert.match(keyless[0].text, /No key is saved for Claude/);
  assert.match(keyless[0].fix, /Settings › Models/);
});

test('asked aloud, each saved model is asked once, a few tokens, no retries, and what it says is put in words', async () => {
  const asked = [];
  const request = async (options) => {
    asked.push(options);
    if (options.config.provider === 'anthropic') throw Object.assign(new Error(`anthropic rejected the API key ${KEY}`), { code: 'http_error', status: 401 });
    throw Object.assign(new Error('cut off'), { code: 'model_output_truncated' });
  };
  const found = await modelFindings([claude, groq, { ...claude, id: 'c2' }], { ping: true, request, connect: async () => ({ ok: true }) });
  assert.equal(asked.length, 2, 'the same model saved twice is asked once');
  assert.ok(asked.every((options) => options.maxOutputTokens === PING_TOKENS && options.maxRetries === 0 && options.timeoutMs <= 8000));
  const byName = Object.fromEntries(found.map((finding) => [finding.name, finding]));
  assert.equal(byName['Claude (claude-haiku-5.5)'].ok, false);
  assert.match(byName['Claude (claude-haiku-5.5)'].text, /refused its key/);
  assert.match(byName['Claude (claude-haiku-5.5)'].fix, /Paste the key again in Settings › Models/);
  assert.equal(byName['Groq (openai/gpt-oss-120b)'].ok, true, 'cut off at its few tokens is an answer');
  assert.ok(!JSON.stringify(found).includes(KEY), 'a provider’s message with the key in it is never passed on');
  const credit = await modelFindings([claude], { ping: true, request: async () => { throw Object.assign(new Error('x'), { code: 'http_error', status: 400, message: 'Your credit balance is too low' }); } });
  assert.match(credit[0].text, /out of credit/);
  const limited = await modelFindings([groq], { ping: true, request: async () => { throw Object.assign(new Error('x'), { code: 'rate_limit' }); } });
  assert.equal(limited[0].ok, true, 'rate limited: the key works');
});

test('clearer hearing: Groq’s key is tried on its free list of models, never sent anywhere else', async () => {
  const calls = [];
  const fetchImpl = async (url, init) => (calls.push({ url, auth: init.headers.authorization }), { ok: false, status: 401, body: null });
  const found = await groqHearingFindings({ key: 'gsk_abc' }, { ping: true, fetchImpl });
  assert.deepEqual(calls, [{ url: 'https://api.groq.com/openai/v1/models', auth: 'Bearer gsk_abc' }]);
  assert.match(found[0].text, /Groq refused the key/);
  assert.equal((await groqHearingFindings(null, { ping: true, fetchImpl })).length, 0, 'off, or no key: nothing checked');
  const quiet = await groqHearingFindings({ key: 'gsk_abc' }, { fetchImpl: () => assert.fail('no request at the start'), connect: async () => ({ ok: true }) });
  assert.equal(quiet[0].ok, true);
});

test('what’s said: broken first and numbered with its fix; the silent one only tells what’s broken, once', () => {
  const report = reportOf([
    fine('server', 'speech', 'Speech model', 'Ready.'),
    wrong('mac', 'permission-accessibility', 'Accessibility', 'Accessibility isn’t allowed, so I can’t click.', 'Open System Settings › Privacy & Security › Accessibility and switch “Jester” on.'),
    wrong('chrome', 'chrome', 'Chrome', 'Chrome isn’t linked to me.', 'Open Chrome.', { minor: true })
  ]);
  assert.equal(report.ok, false);
  assert.match(report.summary, /^One thing needs you: 1\. Accessibility isn’t allowed, so I can’t click\. Open System Settings › Privacy & Security › Accessibility/);
  assert.match(report.summary, /One smaller thing is in Settings › General › Check everything/);
  const told = new Map();
  const first = startLine(report, { told, now: 1000 });
  assert.match(first, /^Something needs you: Accessibility isn’t allowed/);
  assert.doesNotMatch(first, /Chrome/, 'nothing minor at the start');
  assert.equal(startLine(report, { told, now: 2000 }), '', 'not told again soon');
  assert.notEqual(startLine(report, { told, now: 1000 + TOLD_AGAIN_MS }), '', 'told again after a while');
  const fineReport = reportOf([fine('server', 'a', 'A', 'ok'), fine('mac', 'b', 'B', 'ok')]);
  assert.match(fineReport.summary, /^Everything checks out: I looked at 2 things on your server and your Mac\./);
  assert.equal(startLine(fineReport), '');
});

test('his phones: no Apple key on the server is broken; none taking notifications is worth a look', () => {
  const noKey = phoneFindings({ appleReady: false, phones: [{ name: 'iPhone', app: true, notifies: false }] });
  assert.ok(noKey.some((finding) => finding.id === 'apns' && !finding.ok && !finding.minor));
  assert.ok(noKey.some((finding) => finding.id === 'phone-alerts' && finding.minor));
  const good = phoneFindings({ appleReady: true, phones: [{ name: 'iPhone', app: true, notifies: true }] });
  assert.deepEqual(good.map((finding) => finding.ok), [true]);
});

test('on his server: each Mac’s part is asked over the link, and one that can’t say is named, not failed', async () => {
  const pinged = [];
  const doctor = createDoctor({
    server: true,
    connections: async () => [claude],
    request: async (options) => (pinged.push(options.config.provider), { usage: null }),
    connect: async () => ({ ok: true }),
    speechState: () => 'ready',
    kokoroState: () => 'missing',
    voiceElsewhere: () => true,
    macs: () => [{ name: 'MacBook Pro' }, { name: 'Old iMac' }],
    askMacs: async ({ ping }) => [
      { name: 'MacBook Pro', findings: [{ area: 'mac', id: 'mic', name: 'Microphone', ok: false, text: 'Your microphone is sending only silence.\u0007', fix: '' }, { area: 'mac', id: 'driver', name: 'Input helper', ok: true, text: `ping ${ping}` }] },
      { name: 'Old iMac', error: 'Not something the Mac does: checkup' }
    ],
    phones: () => ({ appleReady: true, phones: [{ name: 'iPhone', app: true, notifies: true }] })
  });
  const quiet = await doctor.quiet();
  assert.deepEqual(pinged, [], 'the silent one asks no model');
  assert.match(quiet.line, /Your microphone is sending only silence\./);
  assert.doesNotMatch(quiet.line, /\u0007/);
  const report = await doctor.run({ ping: true });
  assert.deepEqual(pinged, ['anthropic']);
  assert.ok(report.findings.some((finding) => finding.text === 'ping true'), 'the Mac is told whether models are being asked');
  const old = report.findings.find((finding) => finding.id === 'mac-part');
  assert.equal(old.minor, true);
  assert.match(old.text, /Old iMac didn’t answer my checkup: its Jester is older than this one/);
  assert.ok(report.findings.some((finding) => finding.id === 'kokoro' && finding.minor), 'the server’s own voice is a backup when a Mac makes it');
  assert.ok(!JSON.stringify(report).includes(KEY));
});

test('two asked at once share one checkup, and a ping asked meanwhile isn’t lost', async () => {
  let runs = 0;
  let release;
  const doctor = createDoctor({ connections: async () => (runs += 1, await new Promise((resolve) => (release = resolve)), [claude]), connect: async () => ({ ok: true }), request: async () => ({}) });
  const a = doctor.run({ ping: true });
  const b = doctor.run({ ping: false });
  await tick();
  release();
  assert.equal(await a, await b);
  assert.equal(runs, 1);
});

test('a Mac’s own part: its permissions, its input helper, its mic and Chrome, never a model', async () => {
  const doctor = createDoctor({
    platform: 'darwin',
    permissions: () => permissionItems('darwin', { camera: 'granted', accessibility: 'granted', microphone: 'denied' }),
    settings: () => ({ voiceEnabled: true }),
    driver: async () => ({ present: true, answered: null, error: 'no answer in 3 s' }),
    mic: () => ({ open: true, device: 'MacBook Pro Microphone', dead: null }),
    chrome: () => ({ linked: true, version: '0.2.9', built: '0.4.3' }),
    kokoroState: () => 'ready',
    connections: async () => assert.fail('a Mac’s part never reads the models')
  });
  const part = await doctor.macPart();
  assert.ok(part.every((finding) => ['mac', 'chrome'].includes(finding.area)));
  const byId = Object.fromEntries(part.map((finding) => [finding.id, finding]));
  assert.match(byId['permission-microphone'].fix, /Privacy & Security › Microphone/);
  assert.match(byId.driver.text, /isn’t answering/);
  assert.match(byId.driver.fix, /Restart Jester/);
  assert.equal(byId.mic.ok, true);
  assert.match(byId.chrome.text, /0\.2\.9, older than this Jester’s 0\.4\.3/);
  assert.equal(byId.chrome.minor, true);
  assert.equal(byId.kokoro.ok, true);
});

test('a Mac linked to his server checks its own part and its line there, not the server’s models', async () => {
  const doctor = createDoctor({ serverLink: () => ({ linked: false, address: 'https://jester.example' }), connections: async () => assert.fail('the server’s to check'), mic: () => null });
  const report = await doctor.run({ ping: true });
  assert.deepEqual(report.findings.map((finding) => finding.id), ['server-link']);
  assert.match(report.summary, /I can’t reach your server/);
});

test('a finding from the wire is plain text, short, with a known area', () => {
  assert.equal(findingIn(null), null);
  assert.equal(findingIn({ text: '' }), null);
  const one = findingIn({ area: 'elsewhere', id: 'x'.repeat(200), ok: 'yes', text: 'a\nb', fix: 'c'.repeat(900) });
  assert.equal(one.area, 'mac');
  assert.equal(one.id.length, 60);
  assert.equal(one.ok, false);
  assert.equal(one.text, 'a b');
  assert.equal(one.fix.length, 300);
});

test('micFindings: dead is said as it was told; voice off is nothing to fix', () => {
  assert.equal(micFindings(null, { voiceOn: false })[0].ok, true);
  assert.equal(micFindings({ open: true, dead: { text: 'Your microphone is sending only silence.' } })[0].ok, false);
});

// --- the mic, watched ---------------------------------------------------------------------------------------------

function micClock() {
  let at = 0;
  const told = [];
  const watch = createMicWatch({ now: () => at, setTimer: () => ({}), clearTimer: () => undefined, onDead: (incident) => told.push(['dead', incident.why, incident.text]), onBack: (incident) => told.push(['back', incident.text]) });
  // Time going by as the watch's own timer has it: a check each second.
  const wait = (ms) => {
    for (let gone = 0; gone < ms; gone += 1000) {
      at += Math.min(1000, ms - gone);
      watch.check();
    }
  };
  return { watch, told, wait, pass: (ms) => (at += ms), now: () => at };
}
const loud = () => Float32Array.from({ length: 2048 }, (_, i) => Math.sin(i / 5) * 0.01);
const zeros = () => new Float32Array(2048);
/** Sound for this long, a frame each 128 ms, as the voice page sends it. */
function sound(watch, pass, ms, frame = loud) {
  for (let gone = 0; gone < ms; gone += 128) {
    watch.frame(frame());
    pass(128);
  }
}

test('the mic: audio that stops is a dead mic, told once, and its return is told once', () => {
  const { watch, told, wait, pass } = micClock();
  watch.device('MacBook Pro Microphone');
  watch.frame(loud());
  wait(NO_AUDIO_MS - 1000);
  assert.deepEqual(told, []);
  wait(1000);
  wait(10_000);
  assert.equal(told.length, 1, 'once per incident');
  assert.equal(told[0][1], 'no-audio');
  assert.match(told[0][2], /“MacBook Pro Microphone”\) stopped sending me any sound/);
  assert.match(told[0][2], /System Settings › Sound › Input/);
  sound(watch, pass, BACK_MS + 200);
  assert.deepEqual(told[1], ['back', 'Your microphone’s working again: I can hear you.']);
  assert.equal(told.length, 2);
});

test('the mic: only digital zeros for half a minute is silence; a quiet room isn’t', () => {
  const { watch, told, pass } = micClock();
  watch.device('ZoomAudioDevice');
  for (let ms = 0; ms < SILENT_MS + 2000; ms += 128) {
    watch.frame(zeros());
    pass(128);
    watch.check();
  }
  assert.equal(told.length, 1);
  assert.equal(told[0][1], 'silent');
  assert.match(told[0][2], /sending only silence.*muted, or the wrong input/);
  const room = micClock();
  room.watch.device('Mic');
  const hush = Float32Array.from({ length: 2048 }, (_, i) => (i % 2 ? 1 : -1) * 0.0005);
  for (let ms = 0; ms < SILENT_MS * 2; ms += 128) {
    room.watch.frame(hush);
    room.pass(128);
    room.watch.check();
  }
  assert.deepEqual(room.told, [], 'a quiet room (-66 dBFS) is not a dead mic');
});

test('the mic: one that won’t open says why, after its grace; closed on purpose, nothing is said', () => {
  const { watch, told, wait } = micClock();
  watch.device('not open: NotAllowedError: Permission denied');
  wait(OPEN_GRACE_MS - 1000);
  assert.deepEqual(told, []);
  watch.device('not open: NotAllowedError: Permission denied');
  wait(1000);
  assert.equal(told[0][1], 'not-open');
  assert.match(told[0][2], /Privacy & Security › Microphone/);
  watch.closed();
  assert.equal(watch.state().open, false);
  assert.equal(told.length, 1, 'no "back" for a mic closed on purpose');
  wait(60_000);
  assert.equal(told.length, 1);
  // No audio ever, from a page that said it opened: given its grace, then dead.
  const never = micClock();
  never.watch.device('USB Mic');
  never.wait(Math.max(OPEN_GRACE_MS, NO_AUDIO_MS));
  assert.equal(never.told[0]?.[1], 'no-audio');
});

test('the mic: the computer asleep is no dead mic: waking, its audio is given its grace again', () => {
  const { watch, told, wait, pass } = micClock();
  watch.device('MacBook Pro Microphone');
  watch.frame(loud());
  wait(1000);
  // Asleep for ten minutes: no check ran, and no audio came.
  pass(10 * 60_000);
  wait(1000);
  assert.deepEqual(told, [], 'not told on waking');
  watch.frame(loud());
  wait(3000);
  assert.deepEqual(told, []);
  // And a mic that really stops after waking is still told.
  wait(NO_AUDIO_MS + 1000);
  assert.equal(told[0]?.[1], 'no-audio');
});

// --- over the link ------------------------------------------------------------------------------------------------

test('his server asks a Mac its part of the checkup, and hears its mic go dead', async () => {
  const frames = [];
  const mics = [];
  const remote = createRemoteHands({ onMic: (mic, computer) => mics.push({ ...mic, name: computer.name }) });
  const mac = { id: 1, device: { id: 'mac-1', name: 'MacBook Pro' }, send: (frame) => frames.push(frame) };
  remote.join(mac);
  const asked = remote.checkup({ ping: true });
  await tick();
  const frame = frames.find((one) => one.op === 'checkup');
  assert.equal(frame.ping, true);
  remote.frame(mac, { t: 'hands-reply', id: frame.id, result: [{ area: 'mac', id: 'driver', name: 'Input helper', ok: true, text: 'ok' }] });
  assert.deepEqual(await asked, [{ id: 'mac-1', name: 'MacBook Pro', findings: [{ area: 'mac', id: 'driver', name: 'Input helper', ok: true, text: 'ok' }] }]);
  const old = remote.checkup();
  await tick();
  remote.frame(mac, { t: 'hands-reply', id: frames.at(-1).id, error: 'Not something the Mac does: checkup' });
  assert.match((await old)[0].error, /Not something the Mac does/);
  remote.frame(mac, { t: 'mic', dead: true, why: 'silent', text: 'Your microphone is sending only silence.\n' });
  remote.frame(mac, { t: 'mic', dead: false, text: '' });
  assert.deepEqual(mics, [{ dead: true, why: 'silent', text: 'Your microphone is sending only silence.', name: 'MacBook Pro' }]);
  remote.leave(mac);
  assert.deepEqual(await remote.checkup(), [], 'no Mac: nothing to ask');
});

// --- the reviewer's findings (2026-12-17) ---------------------------------------------------------------------------

test('the ping: OpenAI’s 16-token minimum and Groq’s JSON cut short are answers, not a broken model', async () => {
  const sent = [];
  const fake = (status, body) => async (_url, init) => {
    sent.push(JSON.parse(init.body));
    return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
  };
  const ping = async (connection, fetchImpl) => (await modelFindings([connection], { ping: true, request: (options) => requestModel({ ...options, fetchImpl }) }))[0];
  const openai = await ping({ provider: 'openai', model: 'gpt-5-mini', key: 'sk-test' }, fake(400, { error: { message: "Invalid 'max_output_tokens': integer below minimum value. Expected a value >= 16, but got 1 instead.", type: 'invalid_request_error' } }));
  assert.equal(openai.ok, true, openai.text);
  assert.ok(sent.at(-1).max_output_tokens >= 16, 'OpenAI is asked at least its minimum');
  const gptOss = await ping({ provider: 'groq', model: 'openai/gpt-oss-120b', key: 'gsk-test' }, fake(400, { error: { message: "Failed to generate JSON. Please adjust your prompt. See 'failed_generation' for more details.", type: 'invalid_request_error', code: 'json_validate_failed' } }));
  assert.equal(gptOss.ok, true, gptOss.text);
  // A 400 that's about something else is still turned away.
  const other = await ping({ provider: 'openai', model: 'gpt-5-mini', key: 'sk-test' }, fake(400, { error: { message: 'Unsupported parameter: text.format', type: 'invalid_request_error' } }));
  assert.equal(other.ok, false);
  assert.match(other.text, /turned my test away \(400\)/);
});

test('the mic: an incident outlives the mic closing: not told again on reopening, and "back" is still said', () => {
  const { watch, told, wait, pass } = micClock();
  for (let round = 0; round < 3; round += 1) {
    watch.device('not open: NotAllowedError: Permission denied');
    wait(10_000);
    watch.closed();
    wait(5000);
  }
  assert.deepEqual(told.map(([kind]) => kind), ['dead'], 'once per incident, however often the mic is closed and opened');
  assert.match(micFindings(watch.state())[0].text, /^The last time I listened, your microphone won’t open/);
  watch.device('MacBook Pro Microphone');
  sound(watch, pass, 3000);
  assert.deepEqual(told.map(([kind]) => kind), ['dead', 'back']);
  assert.equal(watch.state().dead, null);
});

test('the mic: a noise-gated mic in a quiet room is told once, not every time a word gets through', () => {
  const { watch, told, pass } = micClock();
  watch.device('USB Headset');
  // Ten minutes of exact zeros, with half a second of quiet speech every 40 s.
  for (let second = 0; second < 600; second += 1) {
    for (let k = 0; k < 8; k += 1) {
      watch.frame(second % 40 === 39 && k < 4 ? loud() : zeros());
      pass(125);
    }
    watch.check();
  }
  assert.deepEqual(told.map(([kind, why]) => `${kind}${why && kind === 'dead' ? ` ${why}` : ''}`), ['dead silent']);
});

test('the mic: one that comes and goes is held after a "back", and told only if it’s still dead later', () => {
  const { watch, told, wait, pass } = micClock();
  watch.device('USB Mic');
  sound(watch, pass, 1000);
  wait(NO_AUDIO_MS + 1000);
  sound(watch, pass, BACK_MS + 200);
  assert.deepEqual(told.map(([kind]) => kind), ['dead', 'back']);
  // Gone again moments later: held, not told.
  wait(NO_AUDIO_MS + 1000);
  assert.equal(told.length, 2, 'held so soon after a "back"');
  assert.ok(watch.state().dead, 'the checkup still sees it');
  // A word's worth of sound isn't back; sound that keeps on is, and nothing is said of a held one either way.
  sound(watch, pass, 500);
  assert.ok(watch.state().dead);
  wait(2000);
  sound(watch, pass, BACK_MS + 200);
  assert.equal(watch.state().dead, null);
  assert.equal(told.length, 2);
  // Gone a third time and still dead once the (now doubled) wait has passed: told then, once.
  wait(NO_AUDIO_MS + 1000);
  assert.equal(told.length, 2);
  wait(2 * REALERT_MS);
  assert.deepEqual(told.map(([kind]) => kind), ['dead', 'back', 'dead']);
  wait(REALERT_MS);
  assert.equal(told.length, 3);
});

test('the mic’s notifications never pass `anyway`: their phone-alerts switch and push’s same-words rule hold', () => {
  const main = fs.readFileSync(new URL('../desktop/src/main/main.js', import.meta.url), 'utf8');
  const micTold = main.slice(main.indexOf('function micTold('), main.indexOf('\n}\n', main.indexOf('function micTold(')));
  assert.match(micTold, /phone\?\.send\(/);
  assert.doesNotMatch(micTold.replace(/\/\/.*$/gm, ''), /anyway/);
  const onMic = main.slice(main.indexOf('onMic: (mic, computer)'), main.indexOf('onSettings:', main.indexOf('onMic: (mic, computer)')));
  assert.match(onMic, /push\?\.send\(/);
  assert.doesNotMatch(onMic.replace(/\/\/.*$/gm, ''), /anyway/);
});

test('what the silent checkup told is kept: a restart (a self-update’s) doesn’t tell it again', async () => {
  let kept = null;
  const keep = { load: async () => kept, save: async (told) => { kept = JSON.parse(JSON.stringify(told)); } };
  let at = 1_000_000;
  const make = () => createDoctor({ server: true, phones: () => ({ appleReady: false, phones: [{ name: 'iPhone', app: true, notifies: true }] }), keep, now: () => at });
  const first = await make().quiet();
  assert.match(first.line, /no Apple key/);
  assert.ok(kept && Object.keys(kept).length === 1);
  at += 60_000;
  assert.equal((await make().quiet()).line, '', 'restarted, the same thing isn’t told again');
  at += TOLD_AGAIN_MS;
  assert.match((await make().quiet()).line, /no Apple key/, 'told again after its while');
  // Nothing kept, or what's kept unreadable: told, as before.
  const broken = createDoctor({ server: true, phones: () => ({ appleReady: false, phones: [{ name: 'iPhone', app: true, notifies: true }] }), keep: { load: async () => { throw new Error('no'); }, save: async () => undefined } });
  assert.match((await broken.quiet()).line, /no Apple key/);
});

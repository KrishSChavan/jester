// 2026-12-15, two asks: "make alarms on my phone make the phone ring instead of just one buzz from a notification"
// (timers and alarms rung by his iPhone app with AlarmKit, which it's told of ahead of time: desktop/src/main/
// phone-alarms.js, native/jester-phone Shared/Alarms.swift), and "the mac app orb doesn't pulse" (his window on a Mac
// linked to his server is the server's page, which never got the tone of the Mac's mic or of his voice).
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MOST_ALARMS, alarmsOf, createPhoneAlarms } from '../desktop/src/main/phone-alarms.js';
import { ALARM_ASKED, createTasks } from '../desktop/src/main/tasks.js';
import { TOPIC, apnsBody, apnsRequest, backgroundRequest } from '../desktop/src/main/apns.js';
import { createPush } from '../desktop/src/main/push.js';
import { createTeller } from '../desktop/src/main/tell.js';
import { createRing } from '../desktop/src/main/ring.js';

const MIN = 60_000;
const NOW = new Date(2026, 11, 15, 14, 30).getTime();
const TOKEN = 'ab'.repeat(32);
const PHONE = { token: TOKEN, env: 'development', bundle: TOPIC };
const read = (file) => readFileSync(new URL(`../desktop/${file}`, import.meta.url), 'utf8');
const made = [];
after(() => {
  for (const dir of made) rmSync(dir, { recursive: true, force: true });
});

function book(start = NOW) {
  const dir = mkdtempSync(join(tmpdir(), 'jester-alarms-'));
  made.push(dir);
  const world = { time: start, changes: [] };
  world.tasks = createTasks({ file: join(dir, 'tasks.json'), clock: { add: (job) => job, remove: () => undefined }, now: () => world.time, onChange: (change) => world.changes.push(change) });
  return world;
}

/** Phone alarms over a fake Apple: what's sent, and a clock that runs only when told. */
function alarms({ listed, ready = true, tokens = [PHONE], outcome = 'sent' } = {}) {
  const world = { time: NOW, sent: [], logs: [], timers: [], listed };
  world.apns = { ready, background: async (device, data) => (world.sent.push({ device, data: structuredClone(data) }), outcome) };
  world.alarms = createPhoneAlarms({
    tasks: () => world.listed,
    tokens: () => tokens,
    apns: world.apns,
    now: () => world.time,
    setTimer: (fn) => (world.timers.push(fn), world.timers.length),
    clearTimer: (id) => id && (world.timers[id - 1] = null),
    log: (...parts) => world.logs.push(parts.join(' '))
  });
  /** The debounce's wait, over: what it sends, sent. */
  world.flush = async () => {
    const waiting = world.timers.filter(Boolean);
    world.timers = [];
    for (const fn of waiting) fn();
    await new Promise((resolve) => setImmediate(resolve));
  };
  return world;
}

test('what the phone rings for: every timer, and a reminder asked for as an alarm; soonest first, in seconds', () => {
  const listed = {
    timers: [{ id: 't1', text: 'Pasta timer', due: NOW + 8 * MIN, timer: 8 * MIN }],
    open: [
      { id: 'a1', text: 'Wake up', due: NOW + 60 * MIN, alarm: true },
      { id: 'r1', text: 'Call Mom', due: NOW + 30 * MIN },
      { id: 'a2', text: 'Rung already', due: NOW - 5 * MIN, alarm: true, told: NOW - 5 * MIN },
      { id: 'a3', text: 'A day', due: NOW + 24 * 60 * MIN, alarm: true, allDay: true },
      { id: 'a4', text: '', due: NOW + 2 * MIN, alarm: true }
    ]
  };
  assert.deepEqual(alarmsOf(listed, NOW), [
    { id: 'a4', kind: 'alarm', title: 'Alarm', at: Math.round((NOW + 2 * MIN) / 1000) },
    { id: 't1', kind: 'timer', title: 'Pasta timer', at: Math.round((NOW + 8 * MIN) / 1000) },
    { id: 'a1', kind: 'alarm', title: 'Wake up', at: Math.round((NOW + 60 * MIN) / 1000) }
  ]);
  const many = { timers: Array.from({ length: 30 }, (_, i) => ({ id: `t${i}`, text: 'Timer', due: NOW + (30 - i) * MIN })), open: [] };
  const some = alarmsOf(many, NOW);
  assert.equal(some.length, MOST_ALARMS);
  assert.equal(some[0].id, 't29', 'the soonest kept when there are too many');
  assert.deepEqual(alarmsOf(null, NOW), []);
});

test('"set an alarm" and "wake me up" make an alarm; a plain reminder, a day’s to-do or a timer never is', () => {
  for (const said of ['set an alarm for 7 am', 'Wake me up at 6:30 tomorrow', 'alarm at noon to leave', 'can you wake me at 8']) assert.ok(ALARM_ASKED.test(said), said);
  for (const said of ['remind me to call mom at 3', 'set a timer for ten minutes', 'is alarming', 'awake at last']) assert.ok(!ALARM_ASKED.test(said), said);
  const w = book();
  assert.equal(w.tasks.apply({ op: 'add', text: 'wake up', at: '2026-12-16 07:00' }, { said: 'set an alarm for 7 am tomorrow' }), 'Okay, your alarm’s set tomorrow at 7:00 AM: Wake up.');
  assert.equal(w.tasks.apply({ op: 'add', text: 'alarm', at: '2026-12-16 08:00' }, { said: 'set an alarm for 8 am tomorrow' }), 'Okay, your alarm’s set tomorrow at 8:00 AM.');
  assert.equal(w.tasks.apply({ op: 'add', text: 'call mom', at: '2026-12-15 15:00' }, { said: 'remind me to call mom at 3' }), 'Okay, I’ll remind you at 3:00 PM: Call mom.');
  assert.equal(w.tasks.apply({ op: 'add', text: 'pack', at: '2026-12-17' }, { said: 'set an alarm on Thursday to pack' }), 'Added to your list for Thursday: Pack.');
  const open = w.tasks.list().open;
  assert.deepEqual(open.filter((task) => task.alarm).map((task) => task.text), ['Wake up', 'Alarm']);
  assert.equal(open.find((task) => task.text === 'Pack').alarm, undefined, 'a day’s to-do can’t ring');
  assert.equal(w.tasks.add({ text: 'Tea timer', due: NOW + MIN, timer: MIN, alarm: true }).alarm, undefined);
  // Kept across a restart, and moved or snoozed it's still an alarm.
  const wake = open.find((task) => task.text === 'Wake up');
  w.tasks.snooze(wake.id, 10);
  assert.equal(w.tasks.get(wake.id).alarm, true);
});

test('a change to the list is one background push, a moment later; the same list again isn’t sent', async () => {
  const w = alarms({ listed: { timers: [{ id: 't1', text: 'Pasta timer', due: NOW + 8 * MIN }], open: [] } });
  w.alarms.changed({ event: 'set', task: { id: 't1' } });
  w.alarms.changed({ event: 'set', task: { id: 't1' } });
  assert.equal(w.sent.length, 0, 'not at once');
  await w.flush();
  assert.equal(w.sent.length, 1, 'two changes, one push');
  assert.deepEqual(w.sent[0].data, { alarms: [{ id: 't1', kind: 'timer', title: 'Pasta timer', at: Math.round((NOW + 8 * MIN) / 1000) }] });
  assert.equal(w.sent[0].device.token, TOKEN);
  w.alarms.changed({});
  await w.flush();
  assert.equal(w.sent.length, 1, 'nothing new');
  w.listed = { timers: [], open: [] };
  w.alarms.changed({ event: 'cancelled', task: { id: 't1' } });
  await w.flush();
  assert.equal(w.sent.length, 2);
  assert.deepEqual(w.sent[1].data, { alarms: [] }, 'cancelled with minutes to go: taken off, not "stopped"');
  assert.match(w.logs.at(-1), /^phone alarms: 0 sent to the phone$/);
});

test('one rung here stays listed two minutes, so a phone whose clock is behind still rings for it', async () => {
  const w = alarms({ listed: { timers: [{ id: 't1', text: 'Pasta timer', due: NOW + 1000 }], open: [] } });
  assert.equal(w.alarms.list().length, 1);
  w.time = NOW + 1000;
  w.listed = { timers: [], open: [] };
  w.alarms.changed({ event: 'rang', task: { id: 't1' } });
  assert.deepEqual(w.alarms.list().map((one) => one.id), ['t1']);
  w.time = NOW + 3 * MIN;
  assert.deepEqual(w.alarms.list(), []);
});

test('done, snoozed or taken off while it rings: stopped on the phone too, unless the phone did it', async () => {
  const wake = { id: 'a1', text: 'Wake up', due: NOW, alarm: true };
  const w = alarms({ listed: { timers: [], open: [wake] } });
  w.time = NOW - 500;
  w.alarms.list();
  w.time = NOW + 20_000;
  w.listed = { timers: [], open: [] };
  w.alarms.changed({ event: 'done', task: { id: 'a1' } });
  await w.flush();
  assert.deepEqual(w.sent.at(-1).data.stop, ['a1']);
  // Snoozed from the phone: the phone stopped it already, and nothing is sent back to stop.
  const p = alarms({ listed: { timers: [], open: [wake] } });
  p.alarms.list();
  p.time = NOW + 5000;
  p.alarms.fromPhone('a1');
  p.listed = { timers: [], open: [{ ...wake, due: NOW + 10 * MIN }] };
  p.alarms.changed({ event: 'snoozed', task: { id: 'a1' } });
  await p.flush();
  assert.equal(p.sent.at(-1).data.stop, undefined);
  assert.equal(p.sent.at(-1).data.alarms[0].at, Math.round((NOW + 10 * MIN) / 1000));
});

test('a timer’s ring answered here stops the phone’s; one that rang itself out, or stopped on the phone, doesn’t', async () => {
  const w = alarms({ listed: { timers: [], open: [] } });
  w.alarms.ringEnded('t1', 'itself, unanswered');
  w.alarms.ringEnded('t1', 'the screen locking or the computer sleeping');
  await w.flush();
  assert.equal(w.sent.length, 0);
  w.alarms.fromPhone('t2');
  w.alarms.ringEnded('t2', 'the phone’s alarm');
  w.alarms.ringEnded('t2', 'their saying so');
  await w.flush();
  assert.equal(w.sent.length, 0, 'stopped there a moment ago');
  w.alarms.ringEnded('t1', 'their saying so');
  await w.flush();
  assert.deepEqual(w.sent[0].data, { alarms: [], stop: ['t1'] });
  // Not reached: the stop is kept for the next push.
  const off = alarms({ listed: { timers: [], open: [] }, outcome: 'unreached' });
  off.alarms.ringEnded('t1', 'a click');
  await off.flush();
  assert.match(off.logs.at(-1), /didn’t reach the phone \(unreached\)/);
  off.apns.background = async (device, data) => (off.sent.push({ data }), 'sent');
  off.alarms.changed({});
  await off.flush();
  assert.deepEqual(off.sent.at(-1).data.stop, ['t1']);
});

test('no key or no app on a phone: nothing is sent, and nothing breaks', async () => {
  for (const w of [alarms({ ready: false, listed: { timers: [], open: [] } }), alarms({ tokens: [], listed: { timers: [], open: [] } })]) {
    assert.equal(await w.alarms.send(), 'nobody');
    assert.equal(w.sent.length, 0);
  }
});

test('the phone says what it has set: only then is a notification for it sent with no sound', () => {
  const w = alarms({ listed: { timers: [], open: [] } });
  assert.equal(w.alarms.armed('t1'), false);
  w.alarms.reported('phone-1', { armed: ['t1'], allowed: 'denied' });
  assert.equal(w.alarms.armed('t1'), false, 'iOS said no: it can’t ring');
  assert.match(w.logs.at(-1), /was told no/);
  w.alarms.reported('phone-1', { armed: ['t1'], allowed: 'authorized' });
  assert.equal(w.alarms.armed('t1'), true);
  assert.match(w.logs.at(-1), /rings for timers and alarms/);
  w.alarms.reported('phone-1', { armed: [] });
  assert.equal(w.alarms.armed('t1'), false);
  assert.equal(w.logs.filter((line) => /rings for/.test(line)).length, 1, 'said once, not with each report');
});

test('Apple’s background push: its own type, priority 5, the newest only, the list beside aps', () => {
  const at = 1_800_000_000_000;
  const request = backgroundRequest(PHONE, { alarms: [{ id: 't1' }], stop: ['t2'], aps: { alert: 'no' } }, { jwt: 'J', at });
  assert.equal(request.headers['apns-push-type'], 'background');
  assert.equal(request.headers['apns-priority'], '5');
  assert.equal(request.headers['apns-topic'], TOPIC);
  assert.equal(request.headers['apns-collapse-id'], 'jester-alarms');
  assert.equal(request.headers[':path'], `/3/device/${TOKEN}`);
  assert.deepEqual(JSON.parse(request.body), { aps: { 'content-available': 1 }, alarms: [{ id: 't1' }], stop: ['t2'] });
});

test('a quiet notification: no sound and passive, so it doesn’t buzz over the ring; any other as before', () => {
  assert.deepEqual(JSON.parse(apnsBody({ title: 'Timer', body: 'Your pasta timer is up.', quiet: true })).aps, { alert: { title: 'Timer', body: 'Your pasta timer is up.' }, 'interruption-level': 'passive', 'thread-id': 'jester' });
  assert.equal(JSON.parse(apnsBody({ body: 'Hi' })).aps.sound, 'default');
  assert.equal(JSON.parse(apnsRequest(PHONE, { body: 'Hi', quiet: true }, { jwt: 'J' }).body).aps.sound, undefined);
});

test('quiet goes from the clock’s line to Apple: tell.js, push.js', async () => {
  const sent = [];
  let kept = {};
  const push = createPush({ storage: { get: async () => ({ push: kept.push }), set: async (items) => Object.assign(kept, structuredClone(items)) }, apns: { ready: true, send: async (device, message) => (sent.push(message), 'sent') }, now: () => NOW });
  await push.start();
  await push.subscribeApple('phone', PHONE);
  await push.subscribeApple('phone-2', PHONE);
  assert.equal(push.appTokens().length, 1, 'one token, however many devices name it');
  const teller = createTeller({ where: () => 'away', announce: () => null, release: async () => undefined, held: () => 0, phone: (message) => push.send(message), now: () => NOW });
  await teller.say({ id: 'x', payload: { text: 'Your pasta timer is up.', title: 'Timer', priority: 4, quiet: true } });
  assert.equal(sent.at(-1).quiet, true);
  await teller.say({ id: 'y', payload: { text: 'Reminder: call Mom.', title: 'Reminder', priority: 4 } });
  assert.equal(sent.at(-1).quiet, undefined);
});

test('a ring says what ended it, for the phone’s alarm to follow', () => {
  const ends = [];
  const ring = createRing({ page: { show: () => undefined, hide: () => undefined }, setTimer: () => 1, clearTimer: () => undefined, onChange: (by) => ends.push(by) });
  ring.start({ id: 't1', label: 'Pasta timer' });
  ring.stop('their saying so');
  assert.deepEqual(ends, [undefined, 'their saying so']);
});

test('the server wires it: quiet when the phone rings for it, the list in its hello, Stop and Snooze from the phone', () => {
  const main = read('src/main/main.js');
  assert.match(main, /livelySafe\(\(\) => phoneAlarms\?\.changed\(change\)\)/);
  assert.match(main, /const ringsThere = \(timer \|\| !!tasks\.get\(id\)\?\.alarm\) && !!phoneAlarms\?\.armed\(id\);/);
  assert.match(main, /\.\.\.\(ringsThere \? \{ quiet: true \} : \{\}\)/);
  assert.match(main, /alarms: phoneAlarms\.list\(\)/);
  assert.match(main, /if \(phoneAlarms && Array\.isArray\(asked\.armed\)\) phoneAlarms\.reported\(phone, \{ armed: asked\.armed, allowed: String\(asked\.allowed \|\| ''\) \}\);/, 'each hello says what rings there: a restart forgets');
  assert.match(main, /case 'alarm':\s*return alarmOnPhone\(/);
  assert.match(main, /phoneAlarms\?\.ringEnded\(ringWas\.id, by\)/);
  // "Your timer is up" sent on to the phone the user last talked from: silent when the phone rings for it, or its
  // banner over the alarm is tapped and iOS stops the alarm (2026-12-15: "the noise stopped").
  assert.match(main, /const ringing = line\.card\?\.kind === 'task' && !!phoneAlarms\?\.armed\(line\.card\.id\);\s*push\.send\(\{ title: 'Jester', text: line\.text, tag: 'reply', \.\.\.\(ringing \? \{ quiet: true \} : \{\}\) \}/);
  assert.match(main, /“\$\{action === 'snooze' \? 'snooze' : 'stop'\}” pressed on the phone\$\{rang\}/);
  const swift = readFileSync(new URL('../desktop/native/jester-phone/Shared/Alarms.swift', import.meta.url), 'utf8');
  assert.match(swift, /\["op": "alarm", "id": id, "action": "stop"\]/);
  assert.match(swift, /if let after = Ringer\.since\(alarm\) \{ body\["after"\] = after \}/);
  assert.match(swift, /\["op": "alarm", "id": id, "action": "snooze"\]/);
  assert.match(swift, /"jester-alarm\|\\\(id\)\|\\\(seconds\)"/, 'the same id and second, the same alarm');
  const plist = readFileSync(new URL('../desktop/native/jester-phone/PhoneInfo.plist', import.meta.url), 'utf8');
  assert.match(plist, /<key>NSAlarmKitUsageDescription<\/key>/);
  assert.match(plist, /<string>remote-notification<\/string>/);
});

test('the Mac’s window, the server’s page: the tone of the Mac’s mic and his voice reaches its orb', () => {
  const preload = read('src/preload/cloud.cjs');
  assert.match(preload, /exposeInMainWorld\('jesterMacTone', \{\s*on: \(fn\) => void ipcRenderer\.on\('jester:tone'/);
  assert.doesNotMatch(preload, /ipcRenderer\.(send|invoke)/, 'nothing goes from the page to the Mac');
  const windows = read('src/main/windows.js');
  assert.match(windows, /webPreferences: \{ preload: CLOUD_PRELOAD, contextIsolation: true, sandbox: true, nodeIntegration: false \}/);
  assert.match(windows, /export function toneToCloud\(tone\) \{\s*if \(!cloud \|\| cloud\.isDestroyed\(\) \|\| !cloud\.isVisible\(\) \|\| cloud\.isMinimized\(\)\) return;\s*cloud\.webContents\.send\('jester:tone', tone\);/);
  const main = read('src/main/main.js');
  assert.match(main, /if \(home\) postTo\(home\.webContents, message\);\s*toneToCloud\(tone\);/);
  const home = read('src/home/home.js');
  assert.match(home, /const macTone = globalThis\.jesterMacTone;\s*macTone\?\.on\?\.\(\(tone\) => \{\s*if \(tone && typeof tone === 'object'\) orb\.hear\(tone\);/);
  assert.match(home, /function followMic\(on\) \{\s*if \(macTone\) return;/, 'the page’s own mic, silent there, isn’t read');
});

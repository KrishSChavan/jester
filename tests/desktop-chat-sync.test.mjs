/**
 * One set of chats on his server and on each linked Mac (2026-12-06, "Readable offline on Mac"): the Mac's copy made
 * whole as it links, kept up as chats change on the server, its own chats sent up, and deleted anywhere, deleted
 * everywhere.
 */
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createChatArchive } from '../desktop/src/main/chat-archive.js';
import { createMacChatSync, createServerChatSync, inFrames, planFor } from '../desktop/src/main/chat-sync.js';

const dirs = [];
after(() => {
  for (const dir of dirs) fs.rmSync(dir, { recursive: true, force: true });
});
function scratch() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jester-chat-sync-'));
  dirs.push(dir);
  return path.join(dir, 'chats.json');
}
const iso = (ms) => new Date(ms).toISOString();
let time = Date.UTC(2026, 11, 6, 22);
const said = (id, text, more = {}) => [{ who: 'you', text, at: iso(time), chat: id, ...more }, { who: 'jester', text: `About ${text}.`, at: iso(time), chat: id }];

/** A server and a Mac, each with its own archive, joined by frames passed by hand. */
function pair() {
  const serverArchive = createChatArchive({ file: scratch(), now: () => time, onChanged: (change) => server.changed(change) });
  const macArchive = createChatArchive({ file: scratch(), now: () => time });
  const toMac = [];
  const toServer = [];
  const mac = { send: (frame) => (toMac.push(JSON.parse(JSON.stringify(frame))), true) };
  let linked = true;
  const server = createServerChatSync({ archive: serverArchive, macs: () => (linked ? [mac] : []) });
  const macSide = createMacChatSync({ archive: macArchive, send: (frame) => (linked ? (toServer.push(JSON.parse(JSON.stringify(frame))), true) : false) });
  /** Every frame waiting, delivered, until none are left. */
  function flow() {
    for (let rounds = 0; rounds < 20 && (toMac.length || toServer.length); rounds += 1) {
      for (const frame of toServer.splice(0)) frame.t === 'chats-have' ? server.have(mac, frame) : server.up(mac, frame);
      for (const frame of toMac.splice(0)) macSide.fromServer(frame);
    }
  }
  return { serverArchive, macArchive, server, macSide, toMac, toServer, flow, setLinked: (on) => (linked = on) };
}

test('what a Mac needs: the chats it lacks or has older, its ones deleted here, and its own the server lacks', () => {
  const plan = planFor({ have: { a: '5.2.0', b: '9.4.0', c: '3.1.0' }, gone: ['d'] }, { have: { a: '5.2.0', b: '8.2.0', d: '1.1.0', e: '2.1.0', c: '4.1.0' }, gone: [] });
  assert.deepEqual(plan, { send: ['b'], gone: ['d'], want: ['e', 'c'] });
  assert.deepEqual(planFor({ have: {}, gone: [] }, { have: { '../x': '1.1.0' } }).want, [], 'not an id: not asked for');
});

test('chats go in frames of a size the link takes', () => {
  const chats = Array.from({ length: 5 }, (_, n) => ({ id: `c${n}`, text: 'x'.repeat(400) }));
  const frames = inFrames(chats, 1000);
  assert.ok(frames.length > 1);
  assert.deepEqual(frames.flat().map((chat) => chat.id), ['c0', 'c1', 'c2', 'c3', 'c4']);
  assert.deepEqual(inFrames([]), []);
});

test('linking: the Mac gets every chat the server has, and the server every chat the Mac kept on its own', () => {
  const j = pair();
  j.serverArchive.keep(said('phone', 'nfl games today'), { device: 'iPhone' });
  j.serverArchive.titled('phone', 'The user asked about tonight’s NFL games.');
  time += 1000;
  j.macArchive.keep(said('mac-alone', 'lights off'));
  j.macSide.linked();
  j.flow();
  assert.deepEqual(Object.keys(j.macArchive.digest().have).sort(), ['mac-alone', 'phone']);
  assert.deepEqual(Object.keys(j.serverArchive.digest().have).sort(), ['mac-alone', 'phone']);
  assert.equal(j.macArchive.get('phone').title, 'The user asked about tonight’s NFL games.');
  assert.equal(j.macArchive.get('phone').device, 'iPhone');
  assert.deepEqual(j.macArchive.digest().have, j.serverArchive.digest().have, 'the same, version and all');
  // Linking again: nothing more to send either way.
  j.macSide.linked();
  const before = JSON.stringify(j.macArchive.digest());
  j.flow();
  assert.equal(JSON.stringify(j.macArchive.digest()), before);
});

test('linked: what changes on the server reaches the Mac as it happens, deletions too', () => {
  const j = pair();
  j.macSide.linked();
  j.flow();
  time += 1000;
  j.serverArchive.keep(said('later', 'what time is it'));
  j.flow();
  assert.ok(j.macArchive.get('later'));
  time += 1000;
  j.serverArchive.titled('later', 'The user asked the time.');
  j.flow();
  assert.equal(j.macArchive.get('later').title, 'The user asked the time.');
  j.serverArchive.remove('later');
  j.flow();
  assert.equal(j.macArchive.get('later'), null);
  assert.equal(j.macArchive.wasDeleted('later'), true);
  // Forget it all on the server: the Mac's copy goes too.
  j.serverArchive.keep(said('x', 'one'));
  j.flow();
  j.serverArchive.clear();
  j.flow();
  assert.deepEqual(j.macArchive.list(), []);
});

test('deleted on the Mac while the server was away: deleted on the server as the Mac links, and never brought back', () => {
  const j = pair();
  j.serverArchive.keep(said('old', 'plan my trip'));
  j.macSide.linked();
  j.flow();
  assert.ok(j.macArchive.get('old'));
  j.setLinked(false);
  j.macArchive.remove('old');
  j.setLinked(true);
  j.macSide.linked();
  j.flow();
  assert.equal(j.serverArchive.get('old'), null);
  assert.equal(j.macArchive.get('old'), null);
});

test('a Mac that hasn’t said what it has (an older Jester) is sent nothing, and its chats-up aren’t taken', () => {
  const j = pair();
  j.serverArchive.keep(said('s', 'hello'));
  assert.deepEqual(j.toMac, []);
  j.server.up({ send: () => true }, { chats: [{ id: 'sneak', endedAt: time, lines: [{ who: 'you', text: 'x', at: iso(time) }] }] });
  assert.equal(j.serverArchive.get('sneak'), null);
});

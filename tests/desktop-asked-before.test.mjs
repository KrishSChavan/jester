import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ASKED_WITHIN_MS, askedBefore, askedBeforeLine } from '../desktop/src/main/asked-before.js';
import { createChatArchive } from '../desktop/src/main/chat-archive.js';

const HOUR = 3600_000;
const NOW = Date.UTC(2026, 11, 26, 4, 9);
const NYT = { text: 'open up the New York Times connections and solve them.', at: NOW - 17 * HOUR };

test('what they asked for more fully before is found from the short way of saying it', () => {
  assert.deepEqual(askedBefore('open the connections and play it.', [NYT, { text: 'I was thinking we could um find a good restaurant to eat at.', at: NOW - HOUR }], { now: NOW }), [NYT]);
  assert.match(askedBeforeLine([NYT], NOW), /“open up the New York Times connections and solve them\.” \(17 hours ago\)/);
  assert.equal(askedBeforeLine([]), '');
});

test('nothing is brought up for talk, a question, a full request, one that says no more, or one from too long ago', () => {
  const find = (said, ...lines) => askedBefore(said, lines, { now: NOW });
  assert.deepEqual(find('what’s the weather', { text: 'show me the weather in Boston', at: NOW - HOUR }), [], 'a question');
  assert.deepEqual(find('those connections were hard', NYT), [], 'talk');
  assert.deepEqual(find('open it', NYT), [], 'nothing named');
  assert.deepEqual(find('open the connections', { text: 'open the connections', at: NOW - HOUR }), [], 'says no more');
  assert.deepEqual(find('open the airport connections page for my Denver flight in March', NYT), [], 'it says what it is by itself');
  assert.deepEqual(find('open the connections', { ...NYT, at: NOW - ASKED_WITHIN_MS - 1 }), [], 'too long ago');
  assert.deepEqual(find('open the connections', { text: 'the New York Times connections were hard today', at: NOW - HOUR }), [], 'not something they asked for');
});

test('at most two, the newest first, and the same request only once', () => {
  const lines = [NYT, { ...NYT, at: NOW - 30 * HOUR }, { text: 'play the connections on the LinkedIn site', at: NOW - 2 * HOUR }, { text: 'open the connections page in Home Assistant', at: NOW - 40 * HOUR }];
  assert.deepEqual(askedBefore('open the connections', lines, { now: NOW }).map((one) => one.at), [NOW - 2 * HOUR, NYT.at]);
});

test('their own words come out of the kept chats: not his, not this chat’s, nothing hidden or older', (t) => {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'jester-asked-'));
  t.after(() => fs.rmSync(folder, { recursive: true, force: true }));
  const archive = createChatArchive({ file: path.join(folder, 'chats.json'), now: () => NOW });
  const at = (ms) => new Date(NOW - ms).toISOString();
  archive.keep([{ who: 'you', text: NYT.text, at: at(17 * HOUR), chat: 'a' }, { who: 'jester', text: 'Solved it.', at: at(17 * HOUR), chat: 'a' }]);
  archive.keep([{ who: 'you', text: 'open the connections', at: at(HOUR), chat: 'b' }]);
  archive.keep([{ who: 'you', text: 'play the old connections game', at: at(200 * HOUR), chat: 'c' }]);
  assert.deepEqual(archive.theirWords({ since: NOW - ASKED_WITHIN_MS, except: 'b' }), [NYT]);
});

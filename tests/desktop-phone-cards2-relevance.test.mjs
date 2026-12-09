// The phone's cards, round 2, put together (2026-12-07): "only show up when asked for a task that involves them or
// asked for directly". A line he says of his own accord (a reminder told, a briefing given, a text come in) is
// marked `unasked` all the way from the conversation to the page, and the phone's row leaves its cards out, but for
// what it offers to do; a card come late for an answer goes on the answer, not on such a line; "what's on my to-do
// list" isn't the calendar; and the web's results keep their place in the row when a card comes late.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { readFile } from 'node:fs/promises';
import { answerCards, replyCards, rowOf } from '../desktop/src/home/phone.js';
import { createConversationLog } from '../desktop/src/main/conversation-log.js';
import { checkedChat, createChatArchive } from '../desktop/src/main/chat-archive.js';
import { calendarAsked } from '../desktop/src/main/work-cards.js';

const dirs = [];
test.after(() => dirs.forEach((dir) => fs.rmSync(dir, { recursive: true, force: true })));
function scratch() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jester-relevance-'));
  dirs.push(dir);
  return dir;
}

test('a line of his own accord brings no cards to the row, only what it offers to do', () => {
  const told = { who: 'jester', at: 'a', unasked: true, text: 'Your pasta timer is done.', card: { kind: 'task', id: 't1', type: 'timer', text: 'Pasta' } };
  assert.deepEqual(answerCards(told), []);
  // A person's email, with a reply offered (2026-12-08): its own card, the reply's words with Send and Edit on it.
  const mail = { who: 'jester', at: 'b', unasked: true, text: 'Mom emailed. Want me to say yes?', card: { kind: 'mail', id: 'm1', offerIds: ['o1'] } };
  assert.deepEqual(answerCards(mail), [mail.card]);
  // Anything else told unasked with offers on it: the offers, not the thing.
  const other = { who: 'jester', at: 'b', unasked: true, text: 'A call soon. Want me to open it?', card: { kind: 'event', id: 'e1', offerIds: ['o3'] } };
  assert.deepEqual(answerCards(other), [{ kind: 'offers', ids: ['o3'] }]);
  const offers = { who: 'jester', at: 'c', unasked: true, text: 'Want me to…?', card: { kind: 'offers', ids: ['o2'] } };
  assert.deepEqual(answerCards(offers), [{ kind: 'offers', ids: ['o2'] }]);
  // The morning's briefing offered is a question waiting on them; one given unasked is not.
  const offered = { kind: 'brief', id: 'b1', offer: true };
  assert.deepEqual(answerCards({ who: 'jester', unasked: true, text: 'Your brief is ready.', card: offered }), [offered]);
  assert.deepEqual(answerCards({ who: 'jester', unasked: true, text: 'Here is your brief.', card: { kind: 'brief', id: 'b2' }, sources: [{ url: 'https://a.example/' }] }), []);
  // An answer keeps all of its own.
  const answer = { ...told, unasked: undefined };
  assert.deepEqual(answerCards(answer), replyCards(answer));
});

test('the row: an answer’s cards, and not those of a reminder told after it', () => {
  const replies = [
    { who: 'jester', at: 'x', text: 'Sunny.', cards: [{ kind: 'weather', place: 'Here' }] },
    { who: 'jester', at: 'y', unasked: true, text: 'Your timer is done.', card: { kind: 'task', id: 't1', type: 'timer', text: 'Pasta' } }
  ];
  assert.deepEqual(rowOf({ replies, scope: 's' }).map((item) => item.key), ['weather:x:0']);
});

test('the web’s results keep their place in the row when a card comes late, so one closed stays closed', () => {
  const before = { who: 'jester', at: 'x', text: 'Here.', sources: [{ url: 'https://a.example/' }] };
  const after = { ...before, cards: [{ kind: 'weather', place: 'Here' }] };
  const closed = new Set([`search:x:search@s`]);
  assert.deepEqual(rowOf({ replies: [before], scope: 's' }).map((item) => item.closeKey), ['search:x:search@s']);
  assert.deepEqual(rowOf({ replies: [after], scope: 's', closed }).map((item) => item.key), ['weather:x:0']);
});

test('the conversation keeps a line of his own accord marked, and a card come late skips past it to the answer', () => {
  let time = Date.parse('2026-12-07T10:00:00Z');
  const log = createConversationLog({ file: path.join(scratch(), 'log.json'), now: () => time });
  log.add('you', 'what’s playing?');
  const since = log.entries().at(-1).at;
  time += 1000;
  log.add('jester', 'Gunna, on Spotify.');
  time += 1000;
  log.add('jester', 'Your pasta timer is done.', { card: { kind: 'task', id: 't1' }, unasked: true });
  // Theirs is never marked.
  log.add('you', 'thanks', { unasked: true });
  assert.equal(log.entries().at(-1).unasked, undefined);
  log.take('you', 'thanks');
  assert.equal(log.attach({ kind: 'media', app: 'spotify', title: 'Gunna', state: 'playing' }, { since }), true);
  const [, answer, told] = log.entries();
  assert.deepEqual(answer.cards.map((card) => card.kind), ['media'], 'on his answer');
  assert.equal(told.unasked, true);
  assert.equal(told.cards, undefined, 'not on the reminder told');
  // A line of his own accord with nothing before it: no answer to put it on.
  const lone = createConversationLog({ file: path.join(scratch(), 'log.json'), now: () => time });
  lone.add('jester', 'Your timer is done.', { unasked: true });
  assert.equal(lone.attach({ kind: 'weather', place: 'Here' }), false);
  // Picked up again, it's still his own accord.
  const again = createConversationLog({ file: path.join(scratch(), 'log.json'), now: () => time });
  again.restore([{ who: 'jester', text: 'Your timer is done.', at: new Date(time).toISOString(), unasked: true }, { who: 'you', text: 'ok', unasked: true }], 'chat-1');
  assert.deepEqual(again.entries().map((entry) => !!entry.unasked), [true, false]);
});

test('Chats keeps it too, and a copy from another computer', () => {
  const at = Date.parse('2026-12-07T10:00:00Z');
  const archive = createChatArchive({ file: path.join(scratch(), 'chats.json'), now: () => at });
  archive.keep([{ who: 'you', text: 'hi', at: new Date(at).toISOString() }, { who: 'jester', text: 'Your timer is done.', at: new Date(at).toISOString(), unasked: true }]);
  const [kept] = archive.list();
  const lines = archive.get(kept.id).lines;
  assert.deepEqual(lines.map((line) => !!line.unasked), [false, true]);
  const copy = checkedChat({ id: 'c1', endedAt: at, lines: [{ who: 'jester', text: 'Your timer is done.', unasked: true }, { who: 'you', text: 'ok', unasked: true }] });
  assert.deepEqual(copy.lines.map((line) => !!line.unasked), [true, false]);
});

test('announce marks its line, which takes none of the cards held for an answer; main passes the mark to the page', async () => {
  const source = await readFile(new URL('../desktop/src/main/conversation.js', import.meta.url), 'utf8');
  assert.match(source, /say\(whole, \{ written, card: shown, untrusted, keepLine, unasked: true(?:, google)? \}\)/);
  assert.match(source, /const kept = unasked \? Object\.assign\(\[\], \{ untrusted: false \}\) : takeHeld\(\);/);
  const main = await readFile(new URL('../desktop/src/main/main.js', import.meta.url), 'utf8');
  assert.match(main, /\.\.\.\(unasked && who === 'jester' \? \{ unasked: true \} : \{\}\)/);
});

test('“what’s on my to-do list” is their list, not their calendar; a day or a date after “what’s on” still is', () => {
  for (const line of ['what’s on my to-do list', "what's on my list", "what's on my mind"]) assert.equal(calendarAsked(line), false, line);
  for (const line of ["what's on Friday", "what's on the 11th", "what's on for tomorrow", "what's on December 3rd", 'what do I have on tomorrow']) assert.equal(calendarAsked(line), true, line);
});

test('their answer to his question carries on the same request: what’s at work for it stays in the row', async () => {
  const source = await readFile(new URL('../desktop/src/home/phone.js', import.meta.url), 'utf8');
  const chat = source.slice(source.indexOf('    chat(next) {'), source.indexOf('    screen(name) {'));
  assert.match(chat, /askingScope === scopeBefore && \(askingNow \|\| Date\.now\(\) - askingEndedAt < ANSWERED_MS\)/);
  assert.match(chat, /one\.scope = scopeNow;/);
  assert.match(source, /if \(was\?\.id && was\.id !== askingNow\?\.id\) askingEndedAt = Date\.now\(\);/);
});

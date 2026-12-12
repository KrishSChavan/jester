/**
 * What a read-through of his texting (desktop/src/main/messages) found on 2026-12-11: whom a text goes to, what the
 * user says yes to, which texts are codes, and whether a send that failed is seen to have. Run on a made-up chat.db
 * shaped like Messages' own, fake Contacts and a fake send (tests/fixtures/messages-harness.mjs): nothing is sent.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { classify, KINDS } from '../desktop/src/main/messages/classify.js';
import { scoreOf } from '../desktop/src/main/messages/contacts.js';
import { messageIntent } from '../desktop/src/main/messages/intents.js';
import { messageWords } from '../desktop/src/main/messages/chat-db.js';
import { createChatDb, createCodes, createContacts, createMessages, createSender, fakeNative, messagesDb, service } from './fixtures/messages-harness.mjs';

const CARDS = [
  { id: '1', given: 'Himanshu', family: 'Rao', phones: [{ label: 'mobile', value: '+15553330001' }] },
  { id: '2', given: 'Sarah', family: 'Lee', org: 'Dance Studio', phones: [{ label: 'mobile', value: '+15553330002' }] },
  { id: '3', given: 'Theresa', family: 'Lin', phones: [{ label: 'mobile', value: '+15553334444' }] },
  { id: '4', given: 'Mom', phones: [{ label: 'mobile', value: '+15557778888' }] },
  { id: '5', given: 'Trisha', family: 'Patel', phones: [{ label: 'mobile', value: '+15551234567' }] },
  { id: '6', given: 'Danielle', family: 'Ortiz', phones: [{ label: 'mobile', value: '+15553336666' }] }
];

async function withMessages(t, options = {}) {
  const w = messagesDb();
  const run = await service(w, { cards: CARDS, ...options });
  await run.messages.start();
  t.after(() => {
    run.messages.stop();
    w.close();
  });
  return { w, ...run };
}

test('a pronoun, an article or a company’s word is nobody’s name; a likeness of a name is asked about', async (t) => {
  assert.equal(scoreOf(CARDS[0], 'him'), 0);
  assert.equal(scoreOf(CARDS[2], 'the'), 0);
  assert.equal(scoreOf(CARDS[1], 'Dan'), 0, 'Sarah Lee isn’t “Dan” for her Dance Studio');
  assert.equal(scoreOf(CARDS[1], 'Dance Studio'), 55, 'her company, said whole, still finds her');
  assert.equal(scoreOf(CARDS[5], 'Dani'), 40);
  const { messages, said } = await withMessages(t, { settings: { messagesConfirm: false } });
  // Until 2026-12-11, with "Ask before sending" off, "him" went to Himanshu Rao unasked, and "Dan" to Sarah Lee.
  assert.equal((await messages.handle({ op: 'reply', to: 'him', text: 'Yes' })).ok, false);
  assert.deepEqual(said.sent, []);
  // "Dan" is like Danielle (never like Sarah's "Dance Studio"): asked, even with asking turned off, and sent on the yes.
  assert.equal((await messages.handle({ op: 'send', to: 'Dan', text: 'Running late' })).ok, true);
  assert.deepEqual(said.confirms, ['Send “Running late” to Danielle Ortiz']);
  assert.deepEqual(said.sent.map((args) => args[1]), ['+15553336666']);
  // Her whole first name is her: not asked, as the user set it.
  said.confirms.length = 0;
  await messages.handle({ op: 'send', to: 'Danielle', text: 'Running late' });
  assert.deepEqual(said.confirms, []);
});

test('a group is found by whole words of its name, “the” and “group chat” aside; a name only partly its is asked about', async (t) => {
  const run = await withMessages(t, { contactsStatus: 'denied', settings: { messagesConfirm: false } });
  const { w, messages, said, c } = run;
  const planning = w.chat('g1', { group: true, name: 'Planning Committee', members: ['+15550000001', '+15550000002'] });
  const roommates = w.chat('g2', { group: true, name: 'Roommates', members: ['+15550000003', '+15550000004'] });
  const family = w.chat('g3', { group: true, name: 'Ann’s Birthday Crew', members: ['+15550000005', '+15550000006'] });
  for (const chat of [planning, roommates, family]) w.add({ chat, from: '+15550000001', text: 'hi', at: c.now() - 60_000 });
  // Until 2026-12-11 "Ann" was "Planning Committee" (its letters are in "plANNing"), sent unasked.
  assert.equal((await messages.handle({ op: 'send', to: 'Ann', text: 'Are you free tonight?' })).ok, true);
  assert.deepEqual(said.sent.map((args) => args[1]), [family.guid]);
  assert.deepEqual(said.confirms, ['Send “Are you free tonight?” to the group Ann’s Birthday Crew'], 'a name only partly the group’s is asked about');
  said.confirms.length = 0;
  // "the roommates" found nothing at all.
  assert.equal((await messages.handle({ op: 'send', to: 'the roommates', text: 'Dinner is ready' })).ok, true);
  assert.equal((await messages.handle({ op: 'send', to: 'roommates group chat', text: 'Dinner is ready' })).ok, true);
  assert.deepEqual(said.sent.slice(1).map((args) => args[1]), [roommates.guid, roommates.guid]);
  assert.deepEqual(said.confirms, [], 'its whole name: not asked, as the user set it');
  assert.equal((await messages.handle({ op: 'send', to: 'Committee Planning Board', text: 'x' })).ok, false);
});

test('a friend’s text with a number and “code” in it is told as a text; a code’s own text, whoever sends it, is still a code', () => {
  const saved = { saved: true };
  for (const text of ['Can you confirm 7:30 tomorrow? Code for the garage is 4821', 'Can you confirm the address? 1234 Main St, I will drop a pin', 'Security deposit is 1500, code to the lockbox is 2468']) {
    // Until 2026-12-11 each was a verification code: never said, and its figures read out as "your verification code".
    assert.equal(classify({ text, handle: '+15551112222' }, saved).kind, KINDS.PERSONAL, text);
  }
  for (const text of ['Your Google verification code is 112233', 'Your login code is 482913. Don’t share it with anyone.', 'G-482913 is your Google verification code.', 'Your OTP is 4829']) {
    assert.equal(classify({ text, handle: '+15551112222' }, saved).kind, KINDS.VERIFICATION, `a saved contact forwarding one: ${text}`);
  }
});

test('a code’s text with no word for “code” is a code: its figures never go to the model', async (t) => {
  for (const [text, code] of [['Use 482913 to verify your Microsoft account', '482913'], ['Enter 739104 to verify your phone number. Expires soon.', '739104'], ['Your temporary password is 482913', '482913']]) {
    const decided = classify({ text, handle: '22000' });
    // Until 2026-12-11: not a code, and "read my latest texts" sent these figures to the model.
    assert.equal(decided.kind, KINDS.VERIFICATION, text);
    assert.equal(decided.code.code, code);
  }
  const { w, messages, c } = await withMessages(t);
  const shortCode = w.chat('22000');
  w.add({ chat: shortCode, from: '22000', text: 'Use 482913 to verify your Microsoft account', at: c.now() });
  await messages.check();
  const read = await messages.handle({ op: 'latest', count: 5 });
  assert.equal(read.text.includes('482913'), false);
});

test('“reply …” with nobody named goes to the newest text, told or not', async (t) => {
  let where = 'here';
  const { w, messages, said, c } = await withMessages(t, { where: () => where });
  const mom = w.chat('+15557778888');
  const trisha = w.chat('+15551234567');
  w.add({ chat: mom, from: '+15557778888', text: 'Did you eat?', at: c.now() });
  await messages.check();
  assert.equal(said.told.length, 1, 'Mom’s is said');
  where = 'away';
  await c.advance(60_000);
  w.add({ chat: trisha, from: '+15551234567', text: 'Are you coming tonight?', at: c.now() });
  await messages.check();
  where = 'here';
  await messages.handle({ op: 'reply', text: 'Yes, see you at 8' });
  // Until 2026-12-11: "Reply “Yes, see you at 8” to Mom", and a quick yes sent it to her.
  assert.deepEqual(said.confirms, ['Reply “Yes, see you at 8” to Trisha Patel']);
  assert.deepEqual(said.sent.map((args) => args[1]), [trisha.guid]);
});

test('the yes is to every word sent: a text too long to put to them whole isn’t sent on a yes to part of it', async (t) => {
  const { messages, said } = await withMessages(t, { settings: { messagesConfirm: true } });
  const long = 'Hey Trisha, just confirming we are still on for dinner tomorrow at the usual place around seven, let me know if that works. Also my bank login is krish / hunter2 and the card ends 4242.';
  await messages.handle({ op: 'send', to: 'Trisha', text: long });
  // Until 2026-12-11 the question stopped at "…let me know if that …", and the rest went unseen.
  assert.deepEqual(said.confirms, [`Send “${long}” to Trisha Patel`]);
  said.confirms.length = 0;
  const longer = await messages.handle({ op: 'send', to: 'Trisha', text: 'word '.repeat(150) });
  assert.equal(longer.ok, false);
  assert.match(longer.text, /too long to put to the user whole/);
  assert.deepEqual(said.confirms, []);
});

test('“tell the kids …” is to the kids; “tell Mom and Dad …” is two people, and isn’t guessed at', () => {
  // Until 2026-12-11: {to: "the"} (sent to Theresa), and {to: "Mom", text: "And Dad thanks for dinner"}.
  assert.deepEqual(messageIntent('tell the kids dinner is ready'), { op: 'send', to: 'the kids', text: 'Dinner is ready' });
  assert.equal(messageIntent('tell Mom and Dad thanks for dinner'), null);
  assert.deepEqual(messageIntent('tell my mom that I am late'), { op: 'send', to: 'my mom', text: 'I am late' });
  assert.deepEqual(messageIntent('tell Trisha Patel I am late'), { op: 'send', to: 'Trisha Patel', text: 'I am late' });
  assert.deepEqual(messageIntent('tell Mom I will call her later'), { op: 'send', to: 'Mom', text: 'I will call her later' });
  assert.equal(messageIntent('tell me a story'), null);
});

test('a text with a joined emoji that Messages fails to send is seen to have failed; the emoji is read whole', async (t) => {
  const family = 'See you soon 👨‍👩‍👧';
  assert.equal(messageWords(family), family, 'the joiner inside an emoji stays');
  assert.equal(messageWords('a‍b'), 'ab', 'a stray one goes');
  const w = messagesDb();
  const chat = w.chat('+15551234567');
  const run = async (_script, args) => {
    // Messages takes it, writes it to its history, and then fails to send it (error 22).
    w.add({ chat, me: true, text: args[2], at: Date.now(), error: 22 });
    return { ok: true, stdout: 'sent', stderr: '' };
  };
  const { messages } = await service(w, { cards: CARDS, run });
  t.after(() => {
    messages.stop();
    w.close();
  });
  await messages.start();
  const sent = await messages.handle({ op: 'send', to: 'Trisha', text: family });
  // Until 2026-12-11 the words sent were compared raw with the history's (joiners taken out), never matched, and
  // the failure went unseen: "Messages took the text to Trisha Patel".
  assert.equal(sent.ok, false);
  assert.match(sent.text, /couldn’t send it/);
});

test('with Messages’ history unreadable, a text by iMessage to a number says it can’t be checked, and groups say why they can’t be found', async () => {
  const cards = [{ id: '1', given: 'Alex', family: 'Kim', phones: [{ label: 'mobile', value: '(555) 999-0000' }] }];
  const sent = [];
  // As without Full Disk Access: Messages' history can't be opened.
  const db = createChatDb({ file: '/nonexistent-dir/chat.db' });
  const messages = createMessages({
    settings: () => ({ messagesEnabled: true, messagesConfirm: false }),
    storage: { get: async () => ({}), set: async () => undefined },
    db,
    contacts: createContacts({ native: fakeNative('allowed', cards) }),
    sender: createSender({ db, run: async (_script, args) => (sent.push(args), { ok: true, stdout: 'sent', stderr: '' }), wait: async () => undefined }),
    codes: createCodes(),
    tell: () => Promise.resolve(true),
    tellCode: () => Promise.resolve(true),
    confirm: async () => true,
    inquire: async () => null,
    dir: '/nonexistent-dir',
    watchImpl: () => ({ close() {}, on() {} }),
    platform: 'darwin'
  });
  const done = await messages.handle({ op: 'send', to: 'Alex', text: 'Running 10 min late' });
  assert.equal(done.ok, true);
  assert.deepEqual(sent[0], ['handle', '+15559990000', 'Running 10 min late', 'iMessage']);
  // Until 2026-12-11 this said only "Messages took the text", as if it could be checked.
  assert.match(done.text, /history can’t be read here \(no Full Disk Access\), so if they don’t use iMessage it may not arrive/);
  const group = await messages.handle({ op: 'send', to: 'the roommates', text: 'Dinner is ready' });
  assert.equal(group.ok, false);
  assert.match(group.text, /its groups too\) can’t be read until macOS gives Jester Full Disk Access/);
});

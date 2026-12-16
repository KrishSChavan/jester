/**
 * What a read-through of the conversation found on 2026-12-10, each a way an answer went astray. (A yes said before
 * his question had been asked is in desktop-questions.test.mjs; a sentence ending in "gesture" in
 * desktop-conversation.test.mjs; a word or two judged by its own length in desktop-speech.test.mjs.)
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { briefingReply, createConversation } from '../desktop/src/main/conversation.js';
import { offersLine } from '../desktop/src/main/offers.js';

const tick = (times = 1) =>
  new Promise((resolve) => {
    let left = times;
    const go = () => ((left -= 1) > 0 ? setImmediate(go) : resolve());
    setImmediate(go);
  });

function rig({ known = true, chat = null, briefs = null, work = null, assistant = null, brain = null, commands = null, tasks = null, ring = null, extra = {} } = {}) {
  let time = 1_000_000;
  const entries = [];
  const said = [];
  const asked = [];
  const expected = [];
  const shown = [];
  const logs = [];
  const helper = assistant || { asking: false, running: false, answers: [], answer(yes) { this.answers.push(yes); }, confirm: async () => true, cancel() {} };
  const conversation = createConversation({
    // His model, which stays quiet when the words came without his name: someone else's, it judges.
    chat: chat || (async (request) => (asked.push(request), request.unnamed ? { say: '', do: '', new: false, notFor: true } : { say: 'Okay.', do: '' })),
    speaker: { say: async (line) => void said.push(line), stop: () => undefined },
    memory: {
      add: (who, text, more) => entries.push({ who, text, ...(more || {}) }),
      take: (who, text) => entries.at(-1)?.who === who && entries.at(-1).text === text && (entries.pop(), true),
      current: (most) => (most ? entries.slice(-most) : entries.slice()),
      idleFor: () => null,
      startNew: () => []
    },
    recollections: { keep: async () => undefined, relevant: () => [] },
    knowsYou: () => known,
    expecting: (ms) => expected.push(ms),
    commands: commands || { knows: async () => false, risky: async () => false, run: async () => ({ outcome: { ok: true, text: 'Done.' } }) },
    assistant: helper,
    show: (frame) => shown.push(frame),
    briefs, work, brain, tasks, ring,
    log: (...parts) => logs.push(parts.join(' ')),
    now: () => time,
    ...extra
  });
  return { conversation, entries, said, asked, expected, shown, logs, assistant: helper, advance: (ms) => (time += ms), at: () => time };
}

const BRIEF_OFFER = 'Good morning. Your brief’s ready: three things today. Want me to read it?';
const briefsThatRead = (read) => ({ asked: () => '', read: async (id) => (read.push(id), { text: 'Here is your brief.', card: null, untrusted: false, briefingId: id }), respond: async () => undefined, given: async () => undefined, interrupted: async () => undefined });
const OFFERS = [
  { id: 'o1', ask: 'draft a reply to Sam Lee', label: 'Draft a reply to Sam Lee', kind: 'draft', assure: 'I won’t send it.' },
  { id: 'o2', ask: 'move “Call the dentist” to 5:00 PM', label: 'Move “Call the dentist” to 5:00 PM', kind: 'move' }
];
const workThatAnswers = (answered) => ({ asked: async () => undefined, answer: async (ids, op) => (answered.push([op, ids]), op === 'yes' ? ids.map((id) => ({ id })) : []), run: async () => ({ ok: true, text: 'Done.' }), finish: async () => undefined });

test('something said to someone else leaves what he’d offered still to be answered', async () => {
  // "Want me to read it?" on the pill, "Hang on, let me get my coffee." to the room, then "Yes.": the yes went to his
  // model as two words about nothing, and the brief was never read.
  const read = [];
  const j = rig({ briefs: briefsThatRead(read) });
  await j.conversation.announce(BRIEF_OFFER, { card: { kind: 'brief', offer: true, id: 'b1' } });
  await tick(3);
  assert.deepEqual(j.expected, [20000], 'a word in answer is read for the 20 s he waits');
  await j.conversation.heard('Hang on, let me get my coffee.', { startedAt: j.advance(2000) });
  await tick(3);
  assert.deepEqual(j.shown.at(-1), { active: true, start: true, hold: 18000, waiting: true }, 'still listening for the answer');
  assert.equal(j.expected.at(-1), 18000, 'and a word in answer is read again, for what’s left of it');
  await j.conversation.heard('Yes.', { startedAt: j.advance(3000), unsure: true });
  await tick(3);
  assert.deepEqual(read, ['b1']);
  assert.equal(j.said.at(-1), 'Here is your brief.');
  assert.equal(j.asked.length, 1, 'his model was asked about the aside, and not about the yes');

  // Work he'd offered with someone's email, the same.
  const answered = [];
  const k = rig({ work: workThatAnswers(answered) });
  await k.conversation.announce('Sam Lee wrote about Friday.', { offers: [OFFERS[0]] });
  await tick(3);
  await k.conversation.heard('Hang on, let me get my coffee.', { startedAt: k.advance(2000) });
  await tick(3);
  await k.conversation.heard('Yes.', { startedAt: k.advance(3000), unsure: true });
  await tick(3);
  assert.deepEqual(answered, [['yes', ['o1']]]);
});

test('an answer to what he offered, in his offer’s own words, isn’t thrown away as his echo', async () => {
  const takenUp = async (answer, { unsure = true, overlapping = false } = {}) => {
    const answered = [];
    const briefs = { asked: (text) => (/brief me/i.test(text) ? { kind: 'morning' } : null), compose: async () => ({ text: 'Morning. It’s 34 degrees and clear.', card: null, untrusted: false, offers: OFFERS }), given: async () => undefined, interrupted: async () => undefined };
    const j = rig({ work: workThatAnswers(answered), briefs });
    await j.conversation.heard('Jester, brief me', { startedAt: j.at() - 2000 });
    await tick(8);
    assert.equal(j.said.at(-1), offersLine(OFFERS));
    await j.conversation.heard(answer, { startedAt: j.advance(2500), unsure });
    await tick(8);
    return answered;
  };
  // In a voice the voiceprint only half knows, as a short answer's is.
  assert.deepEqual(await takenUp('Yes, do both.'), [['yes', ['o1', 'o2']]]);
  assert.deepEqual(await takenUp('Draft the reply.'), [['yes', ['o1']], ['later', ['o2']]]);
  assert.deepEqual(await takenUp('The dentist one.'), [['yes', ['o2']], ['later', ['o1']]]);
  // His offer's words to the letter are what his own voice coming back late would be: still not taken from a voice
  // that only may be theirs. From theirs for sure, they are.
  assert.deepEqual(await takenUp('draft a reply to Sam Lee'), []);
  assert.deepEqual(await takenUp('draft a reply to Sam Lee', { unsure: false }), [['yes', ['o1']], ['later', ['o2']]]);
});

test('a yes to "Want me to read it?" with the question’s own words reads the brief; a yes and something else is that something else', async () => {
  for (const yes of ['Yes.', 'Yes, read it.', 'Sure, read it.', 'Go ahead and read it.', 'Read it to me.', 'Okay, read me the briefing', 'Yes please read it out loud', 'read my wrap-up']) assert.equal(briefingReply(yes), 'read', yes);
  for (const other of ['okay open my calendar', 'Sure, please remind me later', 'Yes, later', 'yes and what is the weather', 'Sure, what is in it?', 'ok read it in ten minutes', 'read the news', 'read it again tomorrow', 'yes but what is in it?'])
    assert.equal(briefingReply(other), '', other);
  assert.equal(briefingReply('not now'), 'later');
  assert.equal(briefingReply('No thanks'), 'dismiss');
  // Through the conversation: it's read, and his model isn't asked what "Yes, read it." might mean.
  const read = [];
  const j = rig({ briefs: briefsThatRead(read) });
  await j.conversation.announce(BRIEF_OFFER, { card: { kind: 'brief', offer: true, id: 'b1' } });
  await tick(3);
  await j.conversation.heard('Yes, read it.', { startedAt: j.advance(2500) });
  await tick(3);
  assert.deepEqual(read, ['b1']);
  assert.deepEqual(j.asked, []);
});

test('his tools having acted, a model that then can’t be asked how it went doesn’t leave only its error said', async () => {
  // "text Mom that I'm running late": sent, then Claude overloaded. He said the error and nothing else, and asked
  // again it would have gone twice.
  const sent = [];
  const commands = { knows: async () => false, risky: async () => false, run: async () => ({ outcome: { ok: true, text: 'Done.' } }), messages: async (request) => (sent.push(request.text), { ok: true, text: 'Sent to Mom.' }) };
  let rounds = 0;
  const brain = {
    ready: async () => true,
    ask: async () => {
      if (rounds++ === 0) return { text: 'Texting your mom now.', calls: [{ id: 'c1', name: 'send_message', input: { to: 'Mom', text: 'Running late' } }], content: [] };
      throw new Error('Anthropic is overloaded right now (529).');
    }
  };
  const j = rig({ known: false, commands, brain, extra: { abilities: () => ({ messages: true, computer: 'Mac' }) } });
  await j.conversation.heard('Jester, text Mom that I’m running late', { startedAt: j.at() - 3000 });
  await tick(20);
  assert.deepEqual(sent, ['Running late']);
  assert.deepEqual(j.said, ['Texting your mom now.', 'Text to Mom: Sent to Mom. I couldn’t get to my model to say more: Anthropic is overloaded right now (529).']);
  assert.equal(j.entries.at(-1).text, j.said.at(-1), 'and it’s in the conversation, for whoever asks what happened');
  assert.match(j.logs.join('\n'), /jester couldn’t be asked how it went/);
});

test('with a search question left unanswered, a request of its own is done, not searched for', async () => {
  const searchedFor = async (next) => {
    const ran = [];
    const timers = [];
    const commands = {
      knows: async (text) => /^search/i.test(text) || /^mute$/i.test(text),
      risky: async () => false,
      run: async (text) => (ran.push(text), ran.length === 1 ? { outcome: { ok: true, text: 'What would you like me to search for?', clarification: { goal: text, question: 'What would you like me to search for?' } } } : { outcome: { ok: true, text: 'Done.' } })
    };
    const tasks = { direct: async (text) => (timers.push(text), /timer/.test(text) ? 'Timer set for ten minutes.' : ''), wanted: () => false, asked: () => true, touched: () => null, apply: async () => '', list: null };
    const j = rig({ known: false, commands, tasks, chat: async (request) => (j.asked.push(request), { say: 'Okay.', do: '' }) });
    await j.conversation.heard('Jester, search the web', { startedAt: j.at() });
    await tick(5);
    assert.equal(j.said.at(-1), 'What would you like me to search for?');
    // A minute later, the question unanswered.
    await j.conversation.heard(next, { startedAt: j.advance(60_000) });
    await tick(5);
    return ran.slice(1).filter((text) => /Search target supplied by the user/.test(text));
  };
  for (const request of ['Jester, remind me to call Mom at five', 'Jester, start a timer for ten minutes', 'Jester, text Mom I’m running late', 'Jester, turn off the lights', 'Jester, what time is it?', 'Jester, mute', 'Jester, add milk to my grocery list'])
    assert.deepEqual(await searchedFor(request), [], request);
  // What's searched for is still the answer.
  assert.equal((await searchedFor('Jester, the best ramen near me')).length, 1);
});

test('the pill hidden with its ×, a yes from the room no longer takes up what he’d offered', async () => {
  const afterHiding = async (hide) => {
    const answered = [];
    const j = rig({ known: false, work: workThatAnswers(answered) });
    await j.conversation.announce('Sam Lee wrote about Friday.', { offers: [{ id: 'o1', ask: 'send the reply to Sam Lee', label: 'Reply to Sam Lee', kind: 'reply' }] });
    await tick(4);
    if (hide) j.conversation.dismiss();
    await j.conversation.heard('Yes.', { startedAt: j.advance(4000) });
    await tick(4);
    return answered;
  };
  assert.deepEqual(await afterHiding(false), [['yes', ['o1']]], 'left up, a yes is a yes');
  assert.deepEqual(await afterHiding(true), []);
});

test('a typed yes with its go-ahead is a yes, as it is said; a question back is still asked again', async () => {
  const typedTo = async (answer) => {
    const helper = { asking: true, running: true, asked: { label: 'Send “Running late” to Mom', options: [], open: false }, answers: [], answer(value) { this.answers.push(value); }, reask() { this.answers.push('asked again'); return true; }, cancel() {}, confirm: async () => true };
    const j = rig({ assistant: helper });
    await j.conversation.told(answer, { typed: true });
    return helper.answers;
  };
  for (const yes of ['Yes', 'Yes, do that.', 'Yes, you can.', 'ok go ahead and send', 'Yeah go ahead and do it']) assert.deepEqual(await typedTo(yes), [true], yes);
  for (const back of ['ok, what’s it sending?', 'yes but change the wording first', 'sure, which Mom', 'yes, go ahead and send it to Dad instead?']) assert.deepEqual(await typedTo(back), ['asked again'], back);
  assert.deepEqual(await typedTo('no, don’t'), [false]);
});

test('while a timer rings, a word that turns it off is read as an answer is; his own question’s wait isn’t cut short by it', async () => {
  const j = rig();
  j.conversation.rings(60_000);
  assert.deepEqual(j.expected, [60_000], 'for as long as it rings');
  j.advance(5000);
  j.conversation.rings(0);
  assert.equal(j.expected.at(-1), 0, 'stopped, nothing more is awaited');
  // He asks something (20 s), a timer rings (60 s) and is stopped after five: his question still has its time.
  await j.conversation.announce(BRIEF_OFFER, { card: { kind: 'brief', offer: true, id: 'b1' } });
  await tick(3);
  assert.equal(j.expected.at(-1), 20000);
  j.conversation.rings(60_000);
  assert.equal(j.expected.at(-1), 60_000);
  j.advance(5000);
  j.conversation.rings(0);
  assert.equal(j.expected.at(-1), 15000, 'what’s left of his own question’s wait');
});

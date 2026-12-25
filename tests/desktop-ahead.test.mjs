/**
 * A step done by eye that went further than its own part, and a message written and never sent, 2026-12-24: told to
 * open Sam's email, the model opened it, pressed Reply and wrote it, and the plan did both again; and "I wrote your
 * reply to Sam" was said of a reply still in its box.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { aheadOf, runPlannedAgent } from '../desktop/src/main/agent/executor.js';
import { PLAN_SCHEMA } from '../desktop/src/main/agent/plan.js';

// `sent`: seen to have left its box by it (loop.js noteMessage).
const click = (label, role = 'button') => ({ action: { action: 'click' }, target: { role, label }, ...(label === 'Send' ? { sent: true } : {}) });
const typed = (text, more = {}) => ({ action: { action: 'type', text, ...more }, target: { role: 'textarea', label: 'Message body' }, ...(more.enter ? { sent: true } : {}) });
const REPLY = { label: 'Reply', action: 'press', keys: 'cmd+r' };
const WRITE = { label: 'Write the reply', action: 'write', text: 'Tuesday works for me' };
const SEND = { label: 'Send', action: 'click', target: 'Send button' };

const look = (what, more = {}) => ({ label: what, action: 'look', what, ...more });

test('the steps a look did as well aren’t done again, as far as they’re plainly the same', () => {
  const acts = [click('Sam Lee, Lunch?', 'row'), click('Reply'), typed('Tuesday works for me.')];
  const step = look('Open Sam’s latest email', { outcome: 1 });
  assert.equal(aheadOf(acts, step, [REPLY, WRITE, SEND]), 2, 'what’s left is to send it');
  assert.equal(aheadOf([...acts, click('Send')], step, [REPLY, WRITE, SEND]), 3);
  const search = [{ label: 'Type Sam', action: 'write', text: 'Sam' }, look('open his email'), REPLY, WRITE, SEND].map((one) => ({ ...one, outcome: 1 }));
  assert.equal(aheadOf(acts, look('Search for Sam', { outcome: 1 }), search), 4, 'ways to it that weren’t needed');
  const unlisted = [{ label: 'Type Sam', action: 'write', text: 'Sam', enter: true }, { label: 'Open Sam’s email', action: 'click', target: 'First email from Sam in the message list' }, REPLY, WRITE, { label: 'Send', action: 'press', keys: 'cmd+shift+d' }];
  assert.equal(aheadOf([...acts, click('Send')], { label: 'Search for Sam', action: 'click', target: 'Search field' }, unlisted), 5, 'with no list of what was asked for');
  assert.equal(aheadOf(acts, look('x'), [REPLY, { ...WRITE, enter: true }]), 1, 'written isn’t sent: its Enter is still to press');
  assert.equal(aheadOf([...acts, { action: { action: 'press', keys: 'Return' }, sent: true }], look('x'), [REPLY, { ...WRITE, enter: true }]), 2, 'and pressed, it is');
  assert.equal(aheadOf([...acts, { action: { action: 'press', keys: 'Return' } }], look('x'), [REPLY, WRITE, SEND]), 2, 'a Return that sent nothing leaves the Send to do');
  assert.equal(aheadOf([...acts, { ...click('Send'), sent: false }], step, [REPLY, WRITE, SEND]), 2, 'so does a Send it stayed in its box after');
});

test('what isn’t plainly the same is still done', () => {
  assert.equal(aheadOf([click('Next')], look('Fill in the page and press Next'), [{ label: 'Next', action: 'click', target: 'Next button' }]), 0, 'that press was the step’s own');
  assert.equal(aheadOf([typed('Milk')], look('x'), [{ label: 'New note', action: 'press', keys: 'cmd+n' }, { label: 'Write', action: 'write', text: 'Milk' }]), 0, 'in a new one, it was to be');
  assert.equal(aheadOf([typed('See you at 6')], look('x', { outcome: 1 }), [{ label: 'To', action: 'write', text: 'Trisha', outcome: 1 }, { label: 'Write', action: 'write', text: 'See you at 6', outcome: 1 }]), 0, 'who it’s to wasn’t seen done');
  assert.equal(aheadOf([typed('Tuesday')], look('x'), [WRITE]), 0);
  assert.equal(aheadOf([click('Reply All')], look('x'), [{ label: 'Reply', action: 'click', target: 'Reply button' }]), 0);
  assert.equal(aheadOf([click('Reply')], look('x'), [{ label: 'Second Reply', action: 'click', target: 'Reply button', nth: 2 }]), 0);
  assert.equal(aheadOf([], look('x'), [REPLY]), 0);
});

test('one person’s message is never taken for the next one’s, nor a word in one app for the same in another', () => {
  const dad = [look('Open Dad’s chat', { outcome: 2 }), { label: 'Text Dad', action: 'write', text: 'I’m home', enter: true, outcome: 2 }];
  const sent = [typed('I’m home', { enter: true })];
  assert.equal(aheadOf(sent, { label: 'Text Mom', action: 'write', text: 'I’m home', enter: true, outcome: 1 }, dad), 0, 'its own text');
  assert.equal(aheadOf(sent, look('text Mom I’m home', { outcome: 1 }), dad), 0);
  assert.equal(aheadOf(sent, look('send Mom the message', { outcome: 1 }), dad), 0, 'another thing asked for');
  for (const outcome of [undefined, 1]) assert.equal(aheadOf([click('Mom', 'row'), ...sent], look('send Mom the message', { outcome }), dad.map((one) => ({ ...one, outcome }))), 0, 'with nothing to tell the two apart but the name');
  const music = [{ label: 'Open Notes', action: 'open_app', name: 'Notes', outcome: 1 }, { label: 'Add Drake', action: 'write', text: 'Drake', outcome: 1 }];
  assert.equal(aheadOf([{ ...typed('Drake'), app: 'Spotify' }], look('play something', { outcome: 1 }), music), 0);
  assert.equal(aheadOf([{ ...typed('Drake'), app: 'Notes' }], look('play something', { outcome: 1 }), music), 2);
});

test('a step with work of its own between is never passed over: the file is still attached', () => {
  const body = { label: 'Write the email', action: 'write', text: 'Here is the report', outcome: 1 };
  const acts = [click('New Message'), typed('Here is the report')];
  for (const between of [look('attach the report file', { outcome: 1 }), look('attach the report file', { outcome: 2 }), { label: 'Add Bcc', action: 'click', target: 'Bcc button', outcome: 1 }, { label: 'Attach', action: 'menu', path: 'File > Attach', outcome: 1 }, { label: 'Look it up', action: 'web', what: 'open the site', outcome: 1 }]) {
    assert.equal(aheadOf(acts, look('start an email to Sam', { outcome: 1 }), [between, body, SEND]), 0, between.label);
  }
});

test('a new document made by eye is the plan’s, and so is a Return that has sent it', () => {
  const press = (keys) => ({ action: { action: 'press', keys }, app: 'TextEdit' });
  const milk = [{ label: 'New document', action: 'press', keys: 'cmd+n' }, { label: 'Write', action: 'write', text: 'Milk' }];
  assert.equal(aheadOf([press('command+n'), typed('Milk')], look('bring TextEdit up'), milk), 2);
  assert.equal(aheadOf([{ action: { action: 'menu', path: 'File > New' } }, typed('Milk')], look('bring TextEdit up'), milk), 2, 'made another way');
  assert.equal(aheadOf([press('cmd+n')], milk[0], milk), 0, 'the step’s own');
  const enter = { label: 'Send it', action: 'press', keys: 'enter' };
  const write = { label: 'Write', action: 'write', text: 'On my way' };
  assert.equal(aheadOf([typed('On my way', { enter: true })], look('open Dave’s chat'), [write, enter]), 2);
  assert.equal(aheadOf([typed('On my way', { enter: true })], write, [enter]), 1, 'its own text, sent');
  assert.equal(aheadOf([typed('On my way')], write, [enter]), 0);
  assert.equal(aheadOf([typed('Coming now', { enter: true })], look('write to Dave that I’m coming'), [enter]), 1, 'sent in words of its own: that Return would press on an empty box');
  const next = [{ label: 'Next field', action: 'press', keys: 'tab' }, { label: 'Subject', action: 'write', text: 'Lunch' }, { label: 'Next field', action: 'press', keys: 'tab' }, WRITE];
  assert.equal(aheadOf([typed('Sam'), typed('Lunch')], look('start an email to Sam'), next), 2, 'the way to a field that’s written is behind it');
});

/** A mail window with a reply open; `sent` once Send is pressed. */
function mail(goal, steps, { more = {}, looks = [], app = 'Mail', box = 'Message body', outcomes = [] } = {}) {
  const state = { sent: 0, asked: [], looks: [], n: 0 };
  const shown = () => ({
    snapshot: (state.n += 1), app: { name: app, pid: 5 }, window: { title: 'Re: Lunch' },
    elements: [{ id: 0, role: 'button', label: 'Send', depth: 3 }, { id: 1, role: 'textarea', label: box, focused: true, value: state.text || '', depth: 3 }, ...[2, 3, 4, 5].map((id) => ({ id, role: 'button', label: `Tool ${id}`, depth: 3 }))]
  });
  return {
    state,
    run: () => runPlannedAgent({
      goal, platform: 'darwin', ...more,
      confirm: async ({ label }) => (state.asked.push(label), true),
      host: {
        observe: async () => ({ ok: true, snapshot: shown() }),
        peek: async (snapshot, id, text) => ({ length: (state.text || '').length, value: state.text || '', tail: state.text || '', contains: !!text && (state.text || '').includes(text) }),
        execute: async (action) => {
          const before = state.text;
          if (action.action === 'type') state.text = action.enter ? '' : action.text;
          if (action.action === 'click' && action.id === 0 && before) {
            state.sent += 1;
            state.text = '';
          }
          return { ok: true, changed: true, ...(action.action === 'type' ? { landed: true } : {}), snapshot: shown() };
        }
      },
      model: async ({ schema, prompt }) => {
        if (schema === PLAN_SCHEMA) return { json: { task: 'Reply', say: 'I wrote your reply.', outcomes, doneWhen: [], blocked: '', paths: [{ how: 'x', confidence: 1, steps }] } };
        state.looks.push(JSON.parse(prompt).doing?.what);
        return { json: { action: looks.shift() || { action: 'finish', say: 'Sent.', success: true } } };
      }
    })
  };
}

test('a message written and not sent isn’t done: it’s gone back to, and sent with their yes', async () => {
  const one = mail('reply to Sam and say Tuesday works for me', [WRITE], { looks: [{ action: 'click', id: 0 }] });
  const result = await one.run();
  assert.equal(result.ok, true, result.say);
  assert.equal(one.state.sent, 1);
  assert.equal(one.state.asked.length, 1);
  assert.match(one.state.looks[0], /sent, not only written/);
});

test('a draft, or a command that sends nothing, isn’t held to it', async () => {
  for (const goal of ['draft a reply to Sam saying Tuesday works', 'reply to Sam saying Tuesday works but don’t send it', 'write Tuesday works for me in this email', 'open my message list and type Tuesday works']) {
    const one = mail(goal, [WRITE]);
    const result = await one.run();
    assert.deepEqual([result.ok, one.state.sent, one.state.looks.length], [true, 0, 0], goal);
  }
  const sent = mail('reply to Sam and say Tuesday works for me', [WRITE, SEND]);
  assert.equal((await sent.run()).ok, true);
  assert.deepEqual([sent.state.sent, sent.state.looks.length], [1, 0], 'sent once, and not looked for again');
});

test('still in its box after going back to it, it’s said not to be sent, whatever the model says', async () => {
  const one = mail('reply to Sam and say Tuesday works for me', [WRITE]);
  const result = await one.run();
  assert.equal(result.ok, false);
  assert.match(result.say, /I didn’t send it/);
  assert.equal(one.state.looks.length, 1, 'gone back to once');
  assert.equal(one.state.sent, 0);
  assert.ok(!result.resume.done.some((line) => /sent/.test(line)), 'and not listed as done');
});

test('asked for in other words, it’s held to being sent; a word in the message isn’t the command’s', async () => {
  for (const goal of ['tell Sam on Slack Tuesday works for me', 'let Sam know Tuesday works for me', 'ask Sam if Tuesday works for me', 'write back to Sam that Tuesday works for me', 'okay text Sam Tuesday works for me', 'in Slack message Sam Tuesday works for me', 'open Slack, message Sam Tuesday works for me', 'write Sam an email saying Tuesday works for me', 'text Sam that the draft is ready', 'email Sam and say don’t send the invoice yet', 'answer Sam’s email saying Tuesday works']) {
    const one = mail(goal, [WRITE], { app: 'Slack' });
    const result = await one.run();
    assert.deepEqual([result.ok, one.state.looks.length], [false, 1], goal);
  }
  const planned = mail('Sam: Tuesday works for me', [WRITE], { outcomes: ['Tuesday works for me sent to Sam'], more: { meant: 'send Sam Tuesday works for me' } });
  assert.equal((await planned.run()).ok, false);
});

test('written where nothing is sent from, nothing is: a reminder to text Mom is a reminder', async () => {
  for (const [goal, app, box] of [['add a reminder to text Mom', 'Reminders', 'Title'], ['make a note and email Sam the invoice later', 'Notes', 'Note'], ['write a haiku and send it to the back', 'Pages', 'Body'], ['type hello and text wrap it', 'TextEdit', '']]) {
    const one = mail(goal, [WRITE], { app, box });
    const result = await one.run();
    assert.deepEqual([result.ok, one.state.sent, one.state.looks.length], [true, 0, 0], goal);
  }
});

test('sent already, and written again: it was sent', async () => {
  const again = [WRITE, SEND, { label: 'Write it', action: 'write', text: 'Tuesday works for me.', into: 'end' }, { ...SEND, label: 'Send again' }];
  const one = mail('reply to Sam and say Tuesday works for me', again);
  const result = await one.run();
  assert.equal(result.ok, true, result.say);
  assert.equal(one.state.sent, 1);
});

test('sent with Return where nothing says it would be, it isn’t called unsent and sent again', async () => {
  const one = mail('tell Dave on WeChat Tuesday works for me', [{ ...WRITE, enter: true }], { app: 'WeChat', box: '' });
  const result = await one.run();
  assert.equal(result.ok, true, result.say);
  assert.equal(one.state.looks.length, 0);
});

test('the same words for someone else, with the first one’s chat still open, isn’t done: theirs is opened first', async () => {
  const state = { chat: 'Mom', text: '', sent: [], told: [] };
  let n = 0;
  const shown = () => ({ snapshot: (n += 1), app: { name: 'Messages', pid: 5 }, window: { title: state.chat }, elements: [{ id: 0, role: 'row', label: 'Mom', depth: 2 }, { id: 1, role: 'row', label: 'Dad', depth: 2 }, { id: 2, role: 'textarea', label: 'Message', focused: true, value: state.text, depth: 3 }, ...[3, 4, 5].map((id) => ({ id, role: 'button', label: `Tool ${id}`, depth: 3 }))] });
  const act = { 'open Dad’s chat': [{ action: 'finish', say: 'It’s open.', success: true }], 'Text Dad': [{ action: 'click', id: 1 }, { action: 'type', id: 2, text: 'I’m home', enter: true }, { action: 'finish', say: 'Sent.', success: true }] };
  const steps = [{ label: 'Text Mom', action: 'write', text: 'I’m home', enter: true, outcome: 1 }, { label: 'Open Dad’s chat', action: 'look', what: 'open Dad’s chat', outcome: 2 }, { label: 'Text Dad', action: 'write', text: 'I’m home', enter: true, outcome: 2 }];
  const result = await runPlannedAgent({
    goal: 'text Mom I’m home and text Dad I’m home', platform: 'darwin', confirm: async () => true,
    host: {
      observe: async () => ({ ok: true, snapshot: shown() }), peek: async () => ({ length: 0, value: '', contains: false }),
      execute: async (action) => {
        if (action.action === 'click') state.chat = ['Mom', 'Dad'][action.id];
        if (action.action === 'type') state.sent.push(state.chat);
        return { ok: true, changed: true, snapshot: shown() };
      }
    },
    model: async ({ schema, prompt }) => {
      if (schema === PLAN_SCHEMA) return { json: { task: 'Text them', say: 'I texted them both.', outcomes: ['text Mom I’m home', 'text Dad I’m home'], doneWhen: [], blocked: '', paths: [{ how: 'x', confidence: 1, steps }] } };
      const { doing, lastResult } = JSON.parse(prompt);
      if (doing.what === 'Text Dad' && !state.told.length) state.told.push(lastResult.detail);
      return { json: { action: act[doing.what].shift() } };
    }
  });
  assert.equal(result.ok, true, result.say);
  assert.deepEqual(state.sent, ['Mom', 'Dad']);
  assert.match(state.told[0], /sent already in what’s open now \(Mom\)/);
});

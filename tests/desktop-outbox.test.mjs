/**
 * Written isn't sent, and pressed isn't sent, 2026-12-24 (its reviews): a message is what's in its own box, and it has
 * gone when it's seen to have left it. Return in the To field struck off the plan's Send; a reply posted with a button
 * called "Reply" was called unsent and posted again; Mail's Send that only asked about a subject was "All done."; and
 * "keep going" after "I didn't send it" sent nothing. A pretend Mail and a pretend chat, worked by the real executor.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { disputed, runPlannedAgent } from '../desktop/src/main/agent/executor.js';
import { classify, stillMeant } from '../desktop/src/main/agent/actions.js';
import { effectOf, playedFromSearch } from '../desktop/src/main/agent/loop.js';
import { createOutbox, messageIn, whereIs } from '../desktop/src/main/agent/outbox.js';

/** The pretend app: `elements(S)` as they are now, `act(S, action, element)` what a step does. */
async function work({ goal, app, steps, outcomes = [goal], doneWhen = [], looks = [], verify, resume, confirm = () => true, web, meant }) {
  const S = { asked: [], looks: [], sent: [], n: 0, ...structuredClone(app.state) };
  let last = null;
  const see = () => (last = { snapshot: (S.n += 1), app: { name: S.app || app.name, pid: 5 }, window: { title: app.title(S), id: 1 }, elements: app.elements(S).map((one) => ({ depth: 2, ...one })) });
  const at = (id) => last.elements.find((one) => one.id === id);
  const result = await runPlannedAgent({
    goal, meant, platform: 'darwin', resume, wait: async () => undefined, ...(web ? { web } : {}), ...(verify ? { verify: async () => verify(S) } : {}),
    confirm: async ({ label }) => (S.asked.push(label), confirm(label)),
    host: {
      observe: async () => ({ ok: true, snapshot: see() }),
      peek: async (snapshot, id, text) => ({ length: (at(id)?.value || '').length, value: at(id)?.value || '', contains: !!text && (at(id)?.value || '').includes(text) }),
      execute: async (action) => {
        const before = JSON.stringify(app.elements(S)) + app.title(S);
        app.act(S, action, at(action.id));
        return { ok: true, changed: before !== JSON.stringify(app.elements(S)) + app.title(S), ...(action.action === 'type' ? { landed: true } : {}), snapshot: see() };
      }
    },
    model: async ({ schema, prompt }) => {
      if (JSON.stringify(schema).includes('"paths"')) return { json: { task: 'T', say: 'All done.', outcomes, doneWhen, blocked: '', paths: [{ how: 'x', confidence: 1, steps: structuredClone(steps) }] } };
      S.looks.push(JSON.parse(prompt).doing?.what);
      return { json: { action: looks.shift() || { action: 'finish', say: 'Finished.', success: true } } };
    }
  });
  return { result, S };
}

const FIELDS = { 10: 'to', 11: 'subject', 12: 'body' };
/** Mail with a message being written. asks: Send asks first when there's no subject. */
const mail = ({ state = {}, body = '', asks = false } = {}) => ({
  name: 'Mail',
  state: { f: { to: 'Sam', subject: 'Re: Lunch', body: '' }, focus: 'body', picker: false, sheet: false, open: true, files: [], ...state },
  title: (S) => (S.picker ? 'Open' : S.open ? S.f.subject || 'New Message' : 'Inbox'),
  elements: (S) => {
    if (S.sheet) return [{ id: 1, role: 'text', label: 'This message has no subject. Do you want to send it anyway?' }, { id: 2, role: 'button', label: 'Send Anyway', focused: true }, { id: 3, role: 'button', label: 'Cancel' }];
    if (S.picker) return [{ id: 40, role: 'searchfield', label: 'Search', focused: true, value: S.find || '' }, { id: 41, role: 'button', label: 'Choose File' }];
    if (!S.open) return [{ id: 30, role: 'row', label: 'Sam: Lunch?' }, { id: 31, role: 'button', label: 'Forward' }];
    return [{ id: 10, role: 'textfield', label: 'To:', value: S.f.to, focused: S.focus === 'to' }, { id: 11, role: 'textfield', label: 'Subject:', value: S.f.subject, focused: S.focus === 'subject' }, { id: 12, role: 'textarea', label: body, value: S.f.body, focused: S.focus === 'body' }, { id: 13, role: 'button', label: 'Send' }, { id: 14, role: 'button', label: 'Attach' }];
  },
  act: (S, action, element) => {
    const enter = action.enter || (action.action === 'press' && /^(?:enter|return)$/i.test(action.keys));
    if (S.picker && enter) Object.assign(S, { picker: false, files: ['report.pdf'] });
    else if (action.action === 'type' && !S.picker) S.f[S.focus = FIELDS[action.id] || S.focus] = action.text;
    if (action.action !== 'click') return;
    if (element.label === 'Forward') Object.assign(S, { open: true, focus: 'to', f: { to: '', subject: 'Fwd: Lunch', body: '> Lunch?' } });
    if (element.label === 'Attach') S.picker = true;
    if (element.label === 'Send' && asks && !S.f.subject) S.sheet = true;
    else if (/^Send/.test(element.label)) {
      S.sent.push({ ...S.f, files: S.files });
      Object.assign(S, { open: false, sheet: false });
    }
  }
});
/** A chat app. send: its button's name, if it has one; dead: nothing goes. */
const chat = ({ name = 'Messages', rooms = { Mom: '', Dad: '' }, room = Object.keys(rooms)[0], send, box = 'iMessage', dead = false, titled = true, state = {} } = {}) => {
  const go = (S) => {
    if (dead || !S.t[S.room]) return;
    S.sent.push([S.room, S.t[S.room]]);
    S.t[S.room] = '';
  };
  return {
    name,
    state: { t: { ...rooms }, room, find: '', focus: 'box', ...state },
    title: (S) => (titled ? S.room : name),
    elements: (S) => [{ id: 5, role: 'searchfield', label: 'Search', value: S.find, focused: S.focus === 'find' }, ...Object.keys(S.t).map((one, index) => ({ id: 20 + index, role: 'row', label: one })), { id: 10, role: 'textarea', label: box, value: S.t[S.room], focused: S.focus === 'box' }, ...(send === undefined ? [] : [{ id: 11, role: 'button', label: send }]), { id: 12, role: 'text', label: `sent ${S.sent.length}` }],
    act: (S, action) => {
      const enter = action.enter || (action.action === 'press' && /^(?:enter|return)$/i.test(action.keys));
      if (action.action === 'type') {
        if (action.id === 5) Object.assign(S, { find: action.text, focus: 'find' });
        else S.t[S.room] = action.text;
      }
      if (enter && S.focus === 'find') Object.assign(S, { room: Object.keys(S.t).find((one) => one.startsWith(S.find)) || S.room, find: '', focus: 'box' });
      else if (enter) go(S);
      if (action.action === 'click' && action.id >= 20) S.room = Object.keys(S.t)[action.id - 20];
      if (action.action === 'click' && action.id === 11) go(S);
    }
  };
};
const write = (text, more = {}) => ({ label: 'Write it', action: 'write', text, outcome: 1, ...more });
const look = (what, more = {}) => ({ label: what, action: 'look', what, outcome: 1, ...more });
const SEND = { label: 'Send', action: 'click', target: 'Send button', outcome: 1 };
const LATE = 'I’m running late';

test('Return that picks who it’s to, a file or a chat sends nothing: the plan’s Send is still pressed', async () => {
  const forward = [{ label: 'Forward', action: 'click', target: 'Forward button', outcome: 1 }];
  const toSam = { action: 'type', id: 10, text: 'Sam', enter: true };
  const byEye = await work({ goal: 'forward this email to Sam', app: mail({ state: { open: false } }), steps: [...forward, look('put Sam in the To field'), SEND], looks: [toSam] });
  const direct = await work({ goal: 'forward this email to Sam', app: mail({ state: { open: false } }), steps: [...forward, write('Sam', { enter: true }), SEND] });
  for (const { result, S } of [byEye, direct]) {
    assert.equal(result.ok, true, result.say);
    assert.deepEqual(S.sent.map(({ to, body }) => [to, body]), [['Sam', '> Lunch?']]);
    assert.deepEqual(S.asked, ['Type “Sam” in “To:” and press Enter', 'Press “Send” in Mail'], 'and it isn’t called sending “Sam”');
  }
  const file = await work({ goal: 'email Sam here is the report and attach it', app: mail(), steps: [write('Here is the report'), look('attach the report file'), SEND], looks: [{ action: 'click', id: 14 }, { action: 'type', id: 40, text: 'report', enter: true }] });
  assert.deepEqual(file.S.sent.map(({ body, files }) => [body, files]), [['Here is the report', ['report.pdf']]]);
  const draft = await work({ goal: 'send the draft I have for Sam on WhatsApp', app: chat({ name: 'WhatsApp', rooms: { Mom: '', Sam: 'See you at 6' }, titled: false, send: 'Send' }), steps: [look('open the chat with Sam'), SEND], looks: [{ action: 'type', id: 5, text: 'Sam', enter: true }] });
  assert.deepEqual(draft.S.sent, [['Sam', 'See you at 6']]);
});

test('posted with a button that doesn’t say Send: asked about, sent once, and not called unsent', async () => {
  for (const [name, box, send] of [['Google Chrome', 'Post your reply', 'Reply'], ['Google Chrome', 'Add a comment…', 'Comment'], ['Telegram', 'Message', ''], ['Telegram', 'Message', 'Arrow up']]) {
    const { result, S } = await work({ goal: `reply to Sam that ${LATE}`, app: chat({ name, rooms: { Sam: '' }, box, send }), steps: [write(LATE), look('post it')], looks: [{ action: 'click', id: 11 }] });
    assert.equal(result.ok, true, `${send}: ${result.say}`);
    assert.deepEqual(S.sent, [['Sam', LATE]], send);
    assert.equal(S.asked.length, 1, send || 'nameless');
  }
  const screen = (value) => ({ app: { name: 'Google Chrome' }, window: { title: 'Sam on X' }, elements: [{ id: 0, role: 'button', label: 'Reply' }, { id: 1, role: 'textarea', label: 'Post your reply', value }] });
  assert.equal(classify({ action: 'click', id: 0 }, { screen: screen('') }).category, 'browse', 'with nothing written, it only opens the box');
  assert.equal(classify({ action: 'click', id: 0 }, { screen: screen('Congrats!') }).category, 'sensitive');
});

test('“keep going” after “I didn’t send it” sends it, however the new plan is put', async () => {
  const app = (text = '') => chat({ rooms: { Sam: text } });
  const goal = `text Sam ${LATE}`;
  const first = await work({ goal, app: app(), steps: [write(LATE)] });
  assert.equal(first.result.ok, false);
  assert.match(first.result.say, /I wrote it, but I didn’t send it/);
  assert.deepEqual(first.result.resume.finished, []);
  for (const resume of [first.result.resume, disputed(first.result.resume)]) {
    const again = await work({ goal, app: app(LATE), steps: [{ label: 'Send it', action: 'press', keys: 'enter', outcome: 1 }], resume });
    assert.equal(again.result.ok, true, again.result.say);
    assert.deepEqual(again.S.sent, [['Sam', LATE]]);
  }
  const still = await work({ goal, app: app(LATE), steps: [write(LATE)], resume: first.result.resume });
  assert.equal(still.result.ok, false, 'still in its box: still said');
});

test('gone on with, and nothing left to do: that’s said, not “All done.”', async () => {
  const goal = 'open the list';
  const { result } = await work({ goal, app: chat(), steps: [{ label: 'Open it', action: 'press', keys: 'cmd+l', outcome: 1 }], resume: { outcomes: [goal], finished: [1], done: ['Open it'], effects: [] } });
  assert.match(result.say, /I did nothing more/);
  assert.equal(result.unconfirmed, true);
});

test('Send pressed isn’t sent while it’s in its box, or while the app asks first', async () => {
  const none = { f: { to: 'Sam', subject: '', body: '' } };
  const goal = `email Sam that ${LATE}`;
  const left = await work({ goal, app: mail({ asks: true, state: none }), steps: [write(LATE), SEND] });
  assert.equal(left.result.ok, false, 'the question is still up');
  assert.deepEqual(left.S.sent, []);
  for (const body of ['', 'Message body']) {
    const { result, S } = await work({ goal, app: mail({ asks: true, state: none, body }), steps: [write(LATE), SEND, look('send it without a subject if asked')], looks: [{ action: 'click', id: 2 }] });
    assert.equal(result.ok, true, result.say);
    assert.equal(S.sent.length, 1);
    assert.match(S.asked[1], /^I pressed Send once, and it’s still in its box\. Press “Send Anyway”/);
  }
  const dead = await work({ goal: `text Sam ${LATE}`, app: chat({ rooms: { Sam: '' }, send: 'Send', dead: true }), steps: [write(LATE), SEND], looks: [{ action: 'click', id: 11 }] });
  assert.equal(dead.result.ok, false);
  assert.match(dead.result.say, /I didn’t send it/);
});

test('every message written is kept in mind, not the last one: Mom’s, with Dad’s sent after, or an email in Chrome', async () => {
  const goal = 'text Mom dinner is at 6 and text Dad bring wine';
  const outcomes = ['text Mom dinner is at 6', 'text Dad bring wine'];
  const two = await work({ goal, outcomes, app: chat(), steps: [write('dinner is at 6'), { label: 'Open Dad', action: 'click', target: 'Dad row', outcome: 2 }, write('bring wine', { enter: true, outcome: 2 })] });
  assert.equal(two.result.ok, false);
  assert.deepEqual([two.S.sent, two.result.resume.finished], [[['Dad', 'bring wine']], [2]]);
  const web = async () => ({ ok: true, text: 'Sent it to Sam.', tried: { effects: [{ key: '["send","mail.google.com","sam","bring wine"]', state: 'done', label: 'Send' }] } });
  const mixed = await work({ goal: 'text Mom dinner is at 6 and email Sam on Gmail to bring wine', outcomes, app: chat(), web, steps: [write('dinner is at 6'), { label: 'Email Sam', action: 'web', what: 'email Sam bring wine on Gmail', outcome: 2 }] });
  assert.equal(mixed.result.ok, false);
  const same = async () => ({ ok: true, text: 'Sent.', tried: { effects: [{ key: '["send","messages.google.com","mom","dinner is at 6"]', state: 'done', label: 'Send' }] } });
  const there = await work({ goal: 'text Mom dinner is at 6', app: chat(), web: same, steps: [write('dinner is at 6'), { label: 'Send it', action: 'web', what: 'text Mom dinner is at 6 on Google Messages', outcome: 1 }] });
  assert.equal(there.result.ok, true, 'that very message went from there');
});

test('a name typed in the message’s box by mistake is no message to send; the one for someone else still is', async () => {
  const typed = [{ action: 'type', id: 10, text: 'Sam' }, { action: 'click', id: 21 }, { action: 'type', id: 10, text: LATE }, { action: 'press', keys: 'enter' }];
  const wrong = await work({ goal: `text Sam ${LATE}`, app: chat({ rooms: { Mom: '', Sam: '' }, titled: false }), steps: [look(`text Sam ${LATE}`)], looks: [...typed] });
  assert.equal(wrong.result.ok, true, wrong.result.say);
  assert.deepEqual(wrong.S.sent, [['Sam', LATE]]);
  const both = await work({ goal: 'text Mom dinner is at 6 and text Dad bring wine', outcomes: ['text Mom dinner is at 6', 'text Dad bring wine'], app: chat({ name: 'WhatsApp', titled: false }), steps: [write('dinner is at 6'), { label: 'Open Dad', action: 'click', target: 'Dad row', outcome: 2 }, write('bring wine', { enter: true, outcome: 2 })] });
  assert.equal(both.result.ok, false, 'Mom’s, in a window that doesn’t say whose it is');
});

test('a step that failed and was done by eye, with all the rest: what’s left of the plan isn’t done over it', async () => {
  const S = { playing: '' };
  const app = { name: 'Spotify', state: {}, title: () => 'Spotify', elements: () => [{ id: 0, role: 'row', label: 'Relax / upbeat' }, { id: 1, role: 'button', label: 'Play' }, { id: 2, role: 'button', label: 'Play top result' }, { id: 3, role: 'text', label: `Playing ${S.playing}` }], act: (_, action) => { if (action.action === 'click') S.playing = ['Relax / upbeat', 'Relax / upbeat', 'someone else’s'][action.id]; } };
  const steps = [{ label: 'Open the library', action: 'click', target: 'Library button', outcome: 1 }, { label: 'Play it', action: 'click', target: 'Play top result button', outcome: 1 }];
  const run = (verify) => ((S.playing = ''), work({ goal: 'start my relax playlist', app, steps, doneWhen: ['the relax playlist is playing'], looks: [{ action: 'click', id: 0 }], verify }));
  const { result } = await run(() => ({ missing: S.playing === 'Relax / upbeat' ? [] : ['the relax playlist is playing'] }));
  assert.deepEqual([result.ok, S.playing], [true, 'Relax / upbeat']);
  await run(() => { throw new Error('offline'); });
  assert.equal(S.playing, 'someone else’s', 'with no answer, the plan goes on as it was');
});

test('lines written in a chat are only written; the Return after them sends them', async () => {
  for (const box of ['Reply…', 'iMessage']) {
    const { result, S } = await work({ goal: 'reply to Sam with one, then two on the next line', app: chat({ name: 'Slack', rooms: { Sam: '' }, box }), steps: [write('One\nTwo'), { label: 'Send it', action: 'press', keys: 'enter', outcome: 1 }] });
    assert.equal(result.ok, true, result.say);
    assert.deepEqual(S.sent, [['Sam', 'One\nTwo']], box);
  }
});

test('asked only to write it, or to leave the sending to them, nothing is added', async () => {
  for (const [goal, outcome] of [['draft a reply to Sam saying Tuesday works', 'reply to Sam drafted'], ['write a text to Mom saying hi but don’t hit send', 'text to Mom written'], ['write an email to Sam saying Tuesday works but don’t send it until I’ve read it', 'email to Sam written'], ['write an email to Sam saying Tuesday works but do not send it yet please', 'email to Sam'], ['reply to Sam saying Tuesday works, and let me check it before it goes', 'reply to Sam'], ['write Sam an email saying Tuesday works and leave it open for me to check', 'email to Sam'], ['write a reply to Sam that Tuesday works, I’ll send it myself', 'reply to Sam'], ['compose an email to Sam saying Tuesday works', 'email to Sam composed']]) {
    const { result, S } = await work({ goal, outcomes: [outcome], app: mail(), steps: [write('Tuesday works')] });
    assert.deepEqual([result.ok, S.asked, S.looks], [true, [], []], goal);
  }
  for (const goal of ['say hi to Trisha on Messages', 'wish Mom a happy birthday on WhatsApp', 'thank Sam for the gift on Messages', 'can we text Sam hi', 'tell Sam I’ll send the invoice', 'text Sam don’t send the invoice yet']) {
    const { result } = await work({ goal, outcomes: ['x'], app: chat({ rooms: { Sam: '' } }), steps: [write('hi')] });
    assert.match(result.say, /I didn’t send it/, goal);
  }
});

test('after a no and “keep going”, what was sent is known by what it was for, and never sent to another', async () => {
  const goal = 'write milk in my notes chat, text Mom I’m home, and text Dad bring wine';
  const outcomes = ['milk in my notes chat', 'text Mom I’m home', 'text Dad bring wine'];
  const steps = [write('milk', { enter: true }), { label: 'Open Mom', action: 'click', target: 'Mom row', outcome: 2 }, write('I’m home', { enter: true, outcome: 2 }), { label: 'Open Dad', action: 'click', target: 'Dad row', outcome: 3 }, write('bring wine', { enter: true, outcome: 3 })];
  const rooms = { Mom: '', Dad: '', Notes: '' };
  const first = await work({ goal, outcomes, steps, app: chat({ rooms, room: 'Notes' }), confirm: (label) => !/wine/.test(label) });
  assert.equal(first.result.declined, true);
  const again = await work({ goal, outcomes, steps, app: chat({ rooms, room: 'Notes' }), resume: first.result.resume });
  assert.equal(again.result.ok, true, again.result.say);
  assert.deepEqual([again.S.sent, again.S.looks], [[['Dad', 'bring wine']], []], 'and no step is said to be for someone else');
});

test('where a message is: its own box, never the To field; and not known where it can’t be seen', async () => {
  const screen = (elements, more = {}) => ({ snapshot: 1, app: { name: 'Mail' }, window: { title: 'Lunch' }, elements, ...more });
  const box = (value) => ({ id: 2, role: 'textarea', label: '', value });
  const to = { id: 1, role: 'textfield', label: 'To:', value: 'Sam', focused: true };
  const send = { id: 3, role: 'button', label: 'Send' };
  assert.equal(messageIn({ action: 'click', id: 3 }, screen([to, box('Hello'), send])), 'Hello');
  assert.equal(messageIn({ action: 'press', keys: 'enter' }, screen([to, box('Hello'), send])), '');
  assert.equal(messageIn({ action: 'press', keys: 'cmd+enter' }, screen([to, box('Hello'), send])), 'Hello');
  const before = screen([box('Hello'), send]);
  assert.equal(await whereIs('Hello', before, screen([box('')])), 'gone');
  assert.equal(await whereIs('Hello', before, screen([box('Hello')])), 'in');
  assert.equal(await whereIs('Hello', before, screen([box(undefined)])), '');
  assert.equal(await whereIs('Hello', before, screen([], { partial: true })), '');
  assert.equal(await whereIs('Hello', before, screen([box('')], { app: { name: 'Notes' } })), '', 'another app came in front');
  const long = `Hello ${'and so on '.repeat(40)}`;
  assert.equal(await whereIs(long, before, screen([box(long.slice(0, 200))])), 'in', 'as much of it as a read shows');
  assert.equal(await whereIs('PS: call me', before, screen([box(long.slice(0, 200))]), async () => ({ contains: true })), 'in', 'past what a read shows, the field itself is read');
  const outbox = createOutbox();
  outbox.wrote({ action: 'type', id: 1, text: 'Sam' }, screen([to, box('')]));
  assert.equal(outbox.waiting().length, 0, 'who it’s to is no message');
  outbox.wrote({ action: 'type', id: 2, text: 'Hello' }, screen([to, box('')]));
  outbox.wrote({ action: 'type', id: 2, text: 'Hello there' }, screen([to, box('Hello')], { snapshot: 2 }));
  assert.deepEqual(outbox.list().map(({ text }) => text), ['Hello there'], 'written over');
});

test('a yes to one of two buttons lent the same name is never used on the other', () => {
  const screen = (labels, partial = false) => ({ app: { name: 'Google Chrome', pid: 1 }, window: { title: 'Files' }, ...(partial ? { partial } : {}), elements: labels.map((label, id) => ({ id, role: 'button', label, own: '', frame: { x: 9, y: (id + 1) * 100, w: 20, h: 20 } })) });
  const press = { action: 'click', id: 1 };
  assert.equal(stillMeant(press, screen(['Remove', 'Remove']), screen(['Remove', ''], true)).action.id, 1, 'the one in its place, its name not lent yet');
  assert.equal(stillMeant(press, screen(['Remove', 'Remove']), screen(['Remove'], true)).action, null, 'not there any more: neither');
  const late = stillMeant(press, screen(['', ''], true), screen(['Copy', 'Delete all']));
  assert.deepEqual([late.action.id, late.same], [1, false], 'nameless when asked about, and named now: found, and asked again by its name');
});

/** As the driver reads an empty field: with no value at all. */
const unread = (app) => ({ ...app, elements: (S) => app.elements(S).map(({ value, ...one }) => (value ? { ...one, value } : one)) });

test('an empty box is no reason to forget what was written in another of the same name', async () => {
  const app = unread(chat({ name: 'WhatsApp', titled: false }));
  const steps = [write('Dinner is at 6'), { label: 'Open Dad', action: 'click', target: 'Dad row', outcome: 2 }, write('Bring wine', { enter: true, outcome: 2 })];
  const { result, S } = await work({ goal: 'text Mom dinner is at 6 and text Dad bring wine', app, steps, outcomes: ['Mom texted', 'Dad texted'] });
  assert.deepEqual(S.sent, [['Dad', 'Bring wine']]);
  assert.equal(result.ok, false);
  assert.match(result.say, /didn’t send it/);
  assert.deepEqual(result.resume.finished, [2]);
});

test('Send pressed, and still in its box, is unsent however it was asked for', async () => {
  for (const goal of ['comment congrats on Sam’s post', 'WhatsApp Mom congrats', 'Slack Sam congrats', 'draft an email to Sam saying congrats and send it', 'tell Sam I’ll look at it tonight, congrats', 'put congrats under the video']) {
    const { result, S } = await work({ goal, app: chat({ name: 'Google Chrome', rooms: { Sam: '' }, box: 'Add a comment…', send: 'Comment', dead: true }), steps: [write('Congrats'), { label: 'Post it', action: 'click', target: 'Comment button', outcome: 1 }] });
    assert.equal(result.ok, false, goal);
    assert.deepEqual(S.sent, [], goal);
  }
});

test('“don’t send it yet” is theirs to say; the same words in the message are the message', async () => {
  const run = (goal, text) => work({ goal, app: chat({ rooms: { Sam: '' } }), steps: [write(text)], outcomes: ['x'] });
  for (const goal of ['reply to Sam that Tuesday works but show me first', 'text Sam that Tuesday works but hold off on sending', 'text Sam Tuesday works, wait for me to check it', 'draft a reply to Sam that Tuesday works', 'text Sam Tuesday works and let me check it before it goes']) assert.equal((await run(goal, 'Tuesday works')).result.ok, true, goal);
  for (const [goal, text] of [['tell Sam I’ll check it tomorrow', 'I’ll check it tomorrow'], ['text Sam that I’m late and I’ll send it later', 'I’m late and I’ll send it later'], ['text Priya let me check that and get back to you', 'Let me check that and get back to you'], ['tell Mom to keep it up', 'Keep it up']]) assert.equal((await run(goal, text)).result.ok, false, goal);
});

test('the same words to a second person, by mail with one subject, are asked about and sent', async () => {
  const steps = [write('Dinner is at 6'), SEND];
  const state = { f: { to: 'Mom', subject: 'Dinner', body: '' } };
  const screen = (to) => ({ app: { name: 'Mail' }, window: { title: 'Dinner' }, elements: [{ id: 1, role: 'textfield', label: 'To:', value: to }, { id: 2, role: 'textarea', label: 'Message', value: 'Dinner is at 6', focused: true }, { id: 3, role: 'button', label: 'Send' }] });
  const send = { action: 'click', id: 3 };
  assert.notEqual(effectOf(send, screen('Mom'), 'it may send something'), effectOf(send, screen('Dad'), 'it may send something'));
  assert.equal(JSON.parse(effectOf(send, screen(undefined), 'it may send something'))[2], '', 'nothing says who: never taken for the one that went');
  assert.equal((await work({ goal: 'email Mom dinner is at 6', app: mail({ state }), steps })).S.sent.length, 1);
});

test('two emoji are two messages, and a short word isn’t in every hint', async () => {
  const { S } = await work({ goal: 'text Mom a thumbs up and then a heart', app: chat(), steps: [write('👍', { enter: true }), write('❤️', { enter: true, outcome: 2 })], outcomes: ['a thumbs up sent', 'a heart sent'] });
  assert.deepEqual(S.sent, [['Mom', '👍'], ['Mom', '❤️']]);
  const box = (value, label = 'Message Sophia') => ({ app: { name: 'Slack' }, window: { title: 'Sophia' }, elements: [{ id: 1, role: 'textarea', label, value }] });
  assert.equal(await whereIs('hi', box('hi'), box('Message Sophia')), 'gone');
  assert.equal(await whereIs('hi', box('hi'), box('this and that', 'Message')), 'gone');
  assert.equal(await whereIs('👍', box('👍'), box('👍')), 'in');
});

test('sent with a draft of theirs still in the box: the question says that goes too', async () => {
  const { S } = await work({ goal: 'text Mom I’m late', app: chat({ rooms: { Mom: 'are you mad at me??' } }), steps: [write('I’m late', { into: 'end', enter: true })], confirm: () => false });
  assert.equal(S.asked.length, 1);
  assert.match(S.asked[0], /already says “are you mad at me\?\?”, and that would go too/);
});

test('a step that went further leaves out only ways to what’s already seen, never another thing asked for', async () => {
  const state = { t: { Mom: '' }, room: '', opened: false, app: 'Finder' };
  const app = {
    name: 'Finder', state, title: (S) => (S.app === 'Messages' ? 'Mom' : S.opened ? 'Lease.pdf' : 'Documents'),
    elements: (S) => (S.app === 'Messages' ? [{ id: 10, role: 'textarea', label: 'iMessage', value: S.t.Mom, focused: true }] : [{ id: 1, role: 'row', label: 'Lease' }, { id: 2, role: 'button', label: 'Open' }]),
    act: (S, action) => {
      if (action.action === 'open_app') S.app = action.name;
      if (action.action === 'click' && action.id === 2) S.opened = true;
      if (action.action === 'click' && action.id === 1) S.chosen = true;
      if (action.action === 'type' && action.enter) S.sent.push(action.text);
    }
  };
  const steps = [look('find the lease and open it'), { label: 'Open Messages', action: 'open_app', name: 'Messages', outcome: 2 }, write('I found it', { enter: true, outcome: 2 })];
  const { result, S } = await work({ goal: 'open the lease and text Mom I found it', app, steps, outcomes: ['the lease is open', 'Mom texted'], doneWhen: ['the lease is open'], verify: () => ({ missing: [] }), looks: [{ action: 'click', id: 1 }, { action: 'click', id: 2 }] });
  assert.equal(result.ok, true, result.say);
  assert.deepEqual(S.sent, ['I found it']);
});

test('a name typed in the wrong box on the way to a chat is no message left unsent', async () => {
  const goal = `text Sam Lee ${LATE}`;
  const steps = [look('find Sam Lee'), write(LATE, { enter: true })];
  // In Mom's box, where it stays; and in one box that all the chats share.
  const { result, S } = await work({ goal, app: chat({ rooms: { Mom: '', 'Sam Lee': '' } }), steps, looks: [{ action: 'type', id: 10, text: 'Sam Lee' }, { action: 'click', id: 21 }] });
  assert.deepEqual(S.sent, [['Sam Lee', LATE]]);
  assert.equal(result.ok, true, result.say);
  const box = createOutbox([{ app: 'Chat', window: 'Mom', text: 'Sam Lee' }]);
  const screen = { app: { name: 'Chat' }, window: { title: 'Sam' }, elements: [{ id: 1, role: 'textarea', label: 'Message', value: 'Sam Lee', focused: true }] };
  box.left(LATE, screen, { action: 'type', text: LATE, enter: true });
  assert.deepEqual(box.list(), []);
});

test('the message typed in the search box, and nothing sent: it’s gone back to, never “All done.”', async () => {
  const steps = [look('find Mom'), write('Dinner is ready', { enter: true })];
  const goal = 'text Mom dinner is ready';
  const again = [{ action: 'click', id: 21 }, { action: 'type', id: 10, text: 'Dinner is ready', enter: true }];
  const { result, S } = await work({ goal, app: chat({ rooms: { Sam: '', Mom: '' }, state: { focus: 'find' } }), steps, looks: [{ action: 'click', id: 21 }, { action: 'finish', say: 'Found.', success: true }, ...again] });
  assert.equal(result.ok, true, result.say);
  assert.deepEqual(S.sent, [['Mom', 'Dinner is ready']]);
  assert.match(S.looks.join('\n'), /“Dinner is ready” sent as a message/);
  // The name of whom it's to, typed in a search on the way: nothing to go back to.
  const plain = await work({ goal: `text Sam ${LATE}`, app: chat({ rooms: { Mom: '', Sam: '' }, state: { focus: 'find' } }), steps: [write('Sam', { enter: true }), write(LATE, { enter: true })] });
  assert.deepEqual([plain.S.sent, plain.S.looks], [[['Sam', LATE]], []]);
});

test('two looks at the same screen that disagree, with nothing done between, are no “Done.”', async () => {
  let looks = 0;
  const app = { name: 'Spotify', state: { on: '' }, title: (S) => S.on || 'Spotify', elements: () => [{ id: 1, role: 'button', label: 'Play relax (Top result)' }, { id: 2, role: 'button', label: 'Pause' }], act: (S) => { S.on = 'relax'; } };
  const steps = [{ label: 'Play it', action: 'click', target: 'Play relax (Top result) button', outcome: 1 }];
  const run = (more) => work({ goal: 'play my relax playlist', app, steps, outcomes: ['their relax playlist playing'], doneWhen: ['their relax playlist is playing'], verify: () => ({ missing: (looks += 1) === 1 ? ['their relax playlist is playing'] : [] }), ...more });
  const { result } = await run();
  assert.equal(result.unconfirmed, true);
  assert.match(result.say, /can’t be sure of: their relax playlist is playing/);
  looks = 0;
  const mended = await run({ looks: [{ action: 'click', id: 2 }] });
  assert.equal(mended.result.unconfirmed, undefined, 'something was done about it');
});

/** A search box, in an app where nothing is sent. */
const searches = (name, label = 'Search') => ({ name, state: { q: '' }, title: () => name, elements: (S) => [{ id: 1, role: 'searchfield', label, value: S.q, focused: true }, { id: 2, role: 'text', label: S.q ? `Results for ${S.q}` : 'Nothing yet' }], act: (S, action) => { if (action.action === 'type') S.q = action.text; } });

test('a search that ends a plan is a search, whatever else was sent, and is never sent as a message', async () => {
  const seen = () => ({ missing: [] });
  for (const [goal, outcome, text] of [['search my email for the lease', 'Email search for the lease', 'lease'], ['find the message from Mom about dinner', 'Message from Mom about dinner found', 'dinner']]) {
    const { result, S } = await work({ goal, app: searches('Mail'), outcomes: [outcome], doneWhen: ['the results'], verify: seen, steps: [write(text, { label: 'Search for it', enter: true })] });
    assert.deepEqual([result.ok, result.unconfirmed, S.looks], [true, undefined, []], goal);
  }
  const room = chat({ rooms: { Mom: '' } });
  const web = searches('Safari', 'Smart Search Field');
  const its = (S) => (S.app === 'Safari' ? web : room);
  const app = { name: 'Messages', state: { ...room.state, ...web.state }, title: (S) => its(S).title(S), elements: (S) => its(S).elements(S), act: (S, action, element) => (action.action === 'open_app' ? void (S.app = action.name) : its(S).act(S, action, element)) };
  // By its part, by its name, or by that part's message having gone: with one part for the lot, too.
  for (const [outcomes, place, label] of [[['text Mom I’m home', 'look up pizza near me'], 2, 'Pizza'], [['text Mom I’m home and look up pizza near me'], 1, 'Pizza']]) {
    const { result, S } = await work({ goal: 'text Mom I’m home and look up pizza near me in Safari', app, outcomes, doneWhen: ['pizza near me'], verify: seen, steps: [write('I’m home', { enter: true }), { label: 'Open Safari', action: 'open_app', name: 'Safari', outcome: place }, write('pizza near me', { label, enter: true, outcome: place })] });
    assert.deepEqual([result.ok, result.unconfirmed, S.looks, S.sent], [true, undefined, [], [['Mom', 'I’m home']]]);
  }
});

test('typed in the search box twice over, or left there: said not to have been seen to go, and “keep going” sends it', async () => {
  const goal = 'text Mom dinner is ready';
  const steps = [write('Dinner is ready', { enter: true })];
  const app = chat({ rooms: { Mom: '' }, state: { focus: 'find' } });
  const { result, S } = await work({ goal, app: { ...app, act: (now, action, element) => (action.enter && now.focus === 'find' ? void (now.find = action.text) : app.act(now, action, element)) }, steps });
  assert.deepEqual([result.ok, S.sent], [false, []]);
  assert.match(result.say, /never saw it go/);
  const again = await work({ goal, app: chat({ rooms: { Mom: '' } }), steps, resume: result.resume });
  assert.deepEqual([again.result.ok, again.S.sent], [true, [['Mom', 'Dinner is ready']]]);
});

test('the same words to two people in a window named for the site: the second is asked about and sent', async () => {
  const steps = [{ label: 'Open Mom', action: 'click', target: 'Mom row', outcome: 1 }, write('I’m home', { enter: true }), { label: 'Open Dad', action: 'click', target: 'Dad row', outcome: 1 }, write('I’m home', { enter: true })];
  for (const [name, title] of [['Safari', 'WhatsApp'], ['Google Chrome', 'Instagram • Messages'], ['zoom.us', 'Zoom Workplace']]) {
    const { result, S } = await work({ goal: 'tell Mom and Dad I’m home', app: { ...chat({ name, box: 'Type a message' }), title: () => title }, steps });
    assert.equal(result.ok, true, result.say);
    assert.deepEqual(S.sent, [['Mom', 'I’m home'], ['Dad', 'I’m home']], title);
    assert.match(S.asked[1], /already sent this once/);
  }
});

test('a draft asked for beside a text to someone else is left a draft, and the text is held to being sent', async () => {
  const outcomes = ['email to Sam drafted', 'text Mom I’m home'];
  const goal = 'draft an email to Sam that the report is ready and text Mom I’m home';
  const both = (dead) => {
    const [letter, room] = [mail(), chat({ rooms: { Mom: '' }, dead })];
    const its = (S) => (S.app === 'Messages' ? room : letter);
    return { name: 'Mail', state: { ...room.state, ...letter.state }, title: (S) => its(S).title(S), elements: (S) => its(S).elements(S), act: (S, action, element) => (action.action === 'open_app' ? void Object.assign(S, { app: action.name, focus: 'box' }) : its(S).act(S, action, element)) };
  };
  const steps = [write('The report is ready'), { label: 'Open Messages', action: 'open_app', name: 'Messages', outcome: 2 }, write('I’m home', { enter: true, outcome: 2 })];
  const { result, S } = await work({ goal, app: both(false), outcomes, steps });
  assert.deepEqual([result.ok, S.sent, S.looks], [true, [['Mom', 'I’m home']], []], result.say);
  const stuck = await work({ goal, app: both(true), outcomes, steps });
  assert.deepEqual([stuck.result.ok, stuck.S.sent], [false, []]);
  // Written, and its Return left out: the text is unsent, the draft isn't.
  const half = await work({ goal, app: both(false), outcomes, steps: [...steps.slice(0, 2), write('I’m home', { outcome: 2 })] });
  assert.equal(half.result.ok, false);
});

test('pressed with their OK and still in its box is unsent, whatever else was said; and more ways to ask for a message', async () => {
  for (const [goal, text] of [['text Mom I got the lease and I’ll read it tonight', 'Got the lease, will read it tonight'], ['reply to Mom, let me look at it first and get back to her', 'Let me look at this first and get back to you'], ['text Mom I’m home and draft an email to Kate', 'I’m home']]) {
    const { result } = await work({ goal, app: chat({ rooms: { Mom: '' }, dead: true }), steps: [write(text, { enter: true })] });
    assert.deepEqual([result.ok, /didn’t send it/.test(result.say)], [false, true], goal);
  }
  for (const goal of ['put a comment on Mom’s post saying congrats', 'remind Mom about dinner', 'give Mom a heads up that I’m late']) {
    assert.equal((await work({ goal, app: chat({ rooms: { Mom: '' } }), steps: [write('Congrats')] })).result.ok, false, goal);
  }
  for (const goal of ['write Mom a message saying yes, I’ll hit send', 'reply to Mom saying yes but not send it', 'text Mom yes, don’t send it I want to look at it']) {
    assert.equal((await work({ goal, app: chat({ rooms: { Mom: '' } }), steps: [write('Yes')] })).result.ok, true, goal);
  }
});

test('a mail done again to another name for them is asked about as one that went', async () => {
  const again = [{ action: 'click', id: 31 }, { action: 'type', id: 10, text: 'sam@work.com' }, { action: 'type', id: 12, text: LATE }, { action: 'click', id: 13 }];
  const { S } = await work({ goal: `email Sam ${LATE}`, app: mail(), steps: [write(LATE), SEND, look('see that it went')], looks: again });
  assert.equal(S.asked.length, 2);
  assert.match(S.asked[1], /already sent this once, to a different name/);
});

test('shuffle, and a line to add, are done though the rest of it shows already', async () => {
  const seen = () => ({ missing: [] });
  const player = { name: 'Music', state: { open: false, shuffle: false, on: false }, title: (S) => (S.open ? 'Relax' : 'Music'), elements: (S) => [{ id: 2, role: 'row', label: 'Relax' }, ...(S.open ? [{ id: 3, role: 'button', label: 'Shuffle' }, { id: 4, role: 'button', label: S.on ? 'Pause' : 'Play' }] : [])], act: (S, { action, id }) => { if (action === 'click') Object.assign(S, id === 2 ? { open: true } : id === 3 ? { shuffle: true } : { on: true }); } };
  const goal = 'play my Relax playlist on shuffle';
  const played = await work({ goal, app: player, doneWhen: ['Relax is playing'], verify: seen, steps: [look('open my Relax playlist'), { label: 'Shuffle', action: 'click', target: 'Shuffle button', outcome: 1 }, { label: 'Play', action: 'click', target: 'Play button', outcome: 1 }], looks: [{ action: 'click', id: 2 }, { action: 'click', id: 4 }] });
  assert.equal(played.S.shuffle, true);
  const notes = { name: 'Notes', state: { find: '', note: '' }, title: (S) => (S.note ? 'Groceries' : 'Notes'), elements: (S) => [{ id: 1, role: 'searchfield', label: 'Search', value: S.find, focused: !S.note }, { id: 2, role: 'row', label: 'Groceries' }, { id: 3, role: 'textarea', label: 'Note', value: S.note, focused: !!S.note }], act: (S, { action, id, text }) => { if (action === 'click') S.note = 'Eggs'; else if (id === 1) S.find = text; else S.note += text; } };
  const added = await work({ goal: 'find my groceries note and add milk to it', app: notes, doneWhen: ['the Groceries note'], verify: seen, steps: [look('find the Groceries note and open it'), { label: 'Add milk', action: 'write', text: 'Milk', into: 'end', outcome: 1 }], looks: [{ action: 'type', id: 1, text: 'groceries' }, { action: 'click', id: 2 }] });
  assert.match(added.S.note, /Milk/);
});

test('Return in a mail is a new line; a name typed there by mistake on the way is no message left unsent', async () => {
  const letter = mail();
  const steps = [{ label: 'Type Sam', action: 'write', text: 'Sam', enter: true, outcome: 1 }, look('write the reply', { outcome: 2 }), { ...SEND, outcome: 2 }];
  const { result, S } = await work({ goal: 'reply to Sam’s email and say Tuesday works', app: { ...letter, title: () => 'Re: Sam Lee, Lunch?' }, outcomes: ['Sam’s email open', 'reply to Sam sent'], steps, looks: [{ action: 'type', id: 12, text: 'Tuesday works.' }] });
  assert.equal(result.ok, true, result.say);
  assert.deepEqual(S.sent.map(({ body }) => body), ['Tuesday works.']);
  const screen = { app: { name: 'Mail' }, window: { title: 'Re: Lunch' }, elements: [{ id: 1, role: 'textarea', label: 'Message body', value: 'Hi', focused: true }] };
  assert.equal(messageIn({ action: 'press', keys: 'enter' }, screen), '');
  assert.equal(messageIn({ action: 'type', text: 'Hi', enter: true }, screen), '');
  assert.equal(messageIn({ action: 'press', keys: 'cmd+shift+d', runs: ['Message', 'Send'] }, screen), 'Hi');
});

test('their own playlist, played out of a search of everyone’s: whose it is, is looked for by name', () => {
  const click = (label, where) => ({ action: { action: 'click' }, target: { role: 'button', label, ...(where ? { in: where } : {}) } });
  const typed = (label) => ({ action: { action: 'type', text: 'relax', enter: true }, target: { role: 'searchfield', label } });
  const from = (goal, ...trace) => playedFromSearch({ goal, trace });
  const mine = 'start my relax and chill playlist';
  assert.equal(from(mine, typed('What do you want to play?'), click('Play relax (Top result)', 'Search')), true);
  assert.equal(from(mine, typed('What do you want to play?'), click('Play relax')), true);
  assert.equal(from(mine, typed('Search in Your Library'), click('Play Relax')), false);
  assert.equal(from(mine, click('Relax / upbeat', 'Your Library'), click('Play Relax / upbeat')), false);
  assert.equal(from('play Gunna', typed('What do you want to play?'), click('Play Gunna (Top result)', 'Search')), false);
});

test('⌘F that did nothing: the name goes in the search box, never in the message box and off to whoever’s chat is open', async () => {
  const goal = `text Sam ${LATE}`;
  const open = [{ label: 'Open the chat', action: 'click', target: 'Sam row', outcome: 1 }, { label: 'Write and send', action: 'write', text: LATE, enter: true, outcome: 1 }];
  const rooms = { Mom: '', Sam: '' };
  /** As Messages does: a chat opened has the cursor in its message box. */
  const messages = () => {
    const app = chat({ rooms });
    return { ...app, act: (S, action, element) => (app.act(S, action, element), action.action === 'click' && action.id >= 20 && Object.assign(S, { focus: 'box', find: '' })) };
  };
  // Measured 2026-12-24: "Sam Lee" was typed in "Message", then Enter. By its own words, or for coming after ⌘F.
  for (const label of ['Search Sam', 'Type the name']) for (const enter of [true, false]) {
    const { result, S } = await work({ goal, app: messages(), steps: [{ label: 'Search', action: 'press', keys: 'cmd+f', outcome: 1 }, { label, action: 'write', text: 'Sam', ...(enter ? { enter } : {}), outcome: 1 }, ...open] });
    assert.deepEqual(S.sent, [['Sam', LATE]], `${label}, enter ${enter}: ${result.say}`);
    assert.equal(result.ok, true, result.say);
    assert.equal(S.asked.some((one) => /Send “Sam”/.test(one)), false);
  }
  // No search box to be seen: nothing's written, and it's done another way.
  const app = chat({ rooms });
  const { S } = await work({ goal, app: { ...app, elements: (at) => app.elements(at).filter(({ role }) => role !== 'searchfield') }, steps: [{ label: 'Search Sam', action: 'write', text: 'Sam', enter: true, outcome: 1 }, ...open] });
  assert.equal(S.sent.some(([, words]) => words === 'Sam'), false);
  // A message that only begins with such a word is still a message.
  const asks = await work({ goal: 'text Mom find my keys please', app: chat({ rooms }), steps: [write('find my keys please', { label: 'Write the message', enter: true })] });
  assert.deepEqual(asks.S.sent, [['Mom', 'find my keys please']]);
});

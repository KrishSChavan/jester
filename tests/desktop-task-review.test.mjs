/**
 * What the review of the scored paths and of "keep going" found (2026-12-24), each as it went wrong: a message taken
 * for one already sent, something asked for that was never done and called done, a text left in its box and called
 * sent, a no that wasn't one.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { runPlannedAgent } from '../desktop/src/main/agent/executor.js';
import { DESKTOP_LIMITS, insteadOf, perform, createRun } from '../desktop/src/main/agent/loop.js';
import { borrowed, PLAN_SCHEMA, QUESTION_SCHEMA } from '../desktop/src/main/agent/plan.js';
import { screenChanges } from '../desktop/src/main/agent/screen.js';
import { AGAIN } from '../desktop/src/main/voice-runner.js';
import { createEffects, effectKey, placesOf, theirs } from '../jester-extension/src/common/paths.js';

const screen = (app, title, elements = []) => ({ snapshot: 1, app: { name: app, pid: app.length }, window: { title }, elements });
const field = (label, value = '', role = 'textfield') => ({ id: 1, role, label, value, focused: true, depth: 2 });
const open = (name, outcome) => ({ label: `Open ${name}`, action: 'open_app', name, ...(outcome ? { outcome } : {}) });
const plan = (steps, more = {}) => ({ task: 't', say: 'All done.', outcomes: [], doneWhen: [], blocked: '', paths: [{ how: 'a way', confidence: 0.9, steps }], ...more });
const finish = (success, say) => ({ action: 'finish', success, say });

/** A task on a made-up screen: `see` draws it from `state`, `act` does a step to it, `look` is the model's eyes. */
async function task({ goal, plans, see, act = () => undefined, look = () => finish(false, 'I can’t.'), state = {}, ...options }) {
  const acts = [];
  const asked = [];
  let made = 0;
  let looks = 0;
  const model = async ({ schema, prompt }) => {
    if (schema === PLAN_SCHEMA) {
      const next = plans[Math.min(made++, plans.length - 1)];
      if (next instanceof Error) throw next;
      return { json: next };
    }
    if (schema === QUESTION_SCHEMA) return { json: { question: 'Should I keep trying this', options: ['Try again', 'Leave it'] } };
    return { json: { action: look(JSON.parse(prompt), looks++, state) } };
  };
  const result = await runPlannedAgent({
    goal,
    model,
    platform: 'darwin',
    verify: false,
    wait: async () => undefined,
    host: { observe: async () => ({ ok: true, snapshot: see(state) }), execute: async (action) => (acts.push(action), act(action, state) || { ok: true, changed: true }) },
    confirm: async ({ label }) => (asked.push(label), true),
    ...options
  });
  return { ...result, acts, asked, plans: made, looks, state };
}

test('a message that only reads like one already sent is asked about, never taken for it', async () => {
  const chat = (state) => screen('WhatsApp', '(2) WhatsApp', [field('Message', state.text || ''), { id: 2, role: 'button', label: 'Send', depth: 2 }]);
  const write = (text, outcome) => ({ label: text, action: 'write', text, enter: true, into: 'end', outcome });
  const both = await task({
    goal: 'tell Alice I will be at the dinner tonight and tell Bob I will not be at the dinner tonight',
    see: chat,
    act: () => ({ ok: true, changed: true, landed: true }),
    plans: [plan([write('I will be at the dinner tonight', 1), write('I will not be at the dinner tonight', 2)], { outcomes: ['tell Alice I will be at the dinner', 'tell Bob I will not be at the dinner'] })]
  });
  assert.deepEqual(both.acts.map(({ text }) => text), ['I will be at the dinner tonight', 'I will not be at the dinner tonight']);
  assert.match(both.asked[1], /^I already sent something very like this\. Send “I will not be/);

  // The very same words to somebody else, in a window that names nobody: theirs to say.
  let looks = 0;
  const same = await task({
    goal: 'text on my way to Alice and to Bob',
    see: chat,
    act: () => ({ ok: true, changed: true, landed: true }),
    look: () => (looks++ ? finish(true, 'Sent.') : { action: 'click', id: 3 }),
    plans: [plan([write('on my way', 1), { label: 'Open Bob', action: 'press', keys: 'down', outcome: 2 }, write('on my way', 2)], { outcomes: ['text on my way to Alice', 'text on my way to Bob'] })]
  });
  assert.equal(same.acts.filter(({ action }) => action === 'type').length, 2);
  assert.match(same.asked.at(-1), /^I already sent this once, and can’t tell if this is to someone else\. Send/);
});

test('the record of what was sent: an unread count is no other person, and a go that failed leaves it as it stood', () => {
  const effects = createEffects();
  const key = effectKey({ kind: 'send', where: 'Messages', to: 'Trisha', text: 'I’m on my way' });
  assert.equal(effects.begin(key, 'Send'), null);
  const before = effects.begin(key, 'Send');
  effects.undone(key, before);
  assert.equal(effects.state(key), 'uncertain', 'the first may still have gone');
  effects.done(key);
  const other = effectKey({ kind: 'send', where: 'Messages', to: 'Trisha', text: 'I am on my way there' });
  assert.equal(effects.state(other), '');
  assert.equal(effects.alike(effectKey({ kind: 'send', where: 'Messages', to: 'Trisha', text: 'I’m on my way now' })), true);
  assert.equal(effects.alike(effectKey({ kind: 'send', where: 'Messages', to: 'Bob', text: 'I’m on my way now' })), false);
});

test('two files deleted one after the other are two', async () => {
  const files = (state) => screen('Finder', 'Downloads', ['Letter', 'Invoice'].map((label, id) => ({ id, role: 'row', label, depth: 2, ...(state.at === id ? { selected: true } : {}) })));
  const remove = (outcome) => ({ label: `Delete ${outcome}`, action: 'press', keys: 'cmd+backspace', outcome });
  const both = await task({
    goal: 'delete Letter and Invoice',
    state: { at: -1 },
    see: files,
    act: (action, state) => void (action.action === 'click' && (state.at = action.id)),
    plans: [plan([{ label: 'Letter', action: 'click', target: 'Letter row', outcome: 1 }, remove(1), { label: 'Invoice', action: 'click', target: 'Invoice row', outcome: 2 }, remove(2)], { outcomes: ['delete Letter', 'delete Invoice'] })]
  });
  assert.equal(both.acts.filter(({ action }) => action === 'press').length, 2);
});

test('something asked for that a later plan leaves out is still done, or he doesn’t say it is', async () => {
  const see = (state) => screen(state.app || 'Finder', state.app || 'Finder');
  const act = (action, state) => (action.name === 'Mail' ? { ok: false, missing: true, detail: 'No app called Mail.' } : void (state.app = action.name || 'Chrome'));
  const first = plan([open('Notes', 1), open('Mail', 2), open('Calendar', 3)], { outcomes: ['open Notes', 'open Mail', 'open Calendar'] });
  const less = plan([{ label: 'Mail’s site', action: 'open_url', url: 'https://mail.example.com', outcome: 1 }], { outcomes: ['open Mail'], say: 'Everything is open.' });
  const seen = [];
  const done = await task({ goal: 'open Notes, open Mail and open Calendar', see, act, plans: [first, less], look: (prompt) => (seen.push(prompt.doing.what), finish(false, 'I can’t.')) });
  assert.equal(done.ok, false);
  assert.deepEqual(done.resume.outcomes, first.outcomes);
  assert.ok(seen.includes('open Calendar'), 'what the plan left out is gone and done');

  // Steps that don't say what they're for: what was asked is looked at before it's called done.
  const unsaid = await task({ goal: 'open Notes and open Calendar', see, act, plans: [plan([open('Notes')], { outcomes: ['open Notes', 'open Calendar'], say: 'Both are open.' })] });
  assert.notEqual(unsaid.say, 'Both are open.');
});

test('a later list of what was asked for is read by the first', () => {
  const asked = ['open Notes', 'open Mail', 'open Calendar'];
  assert.deepEqual(placesOf(['open Mail'], asked), [2]);
  assert.deepEqual(placesOf(['Calendar is open', 'Mail is open'], asked), [3, 2]);
  assert.deepEqual(placesOf(['a message to Alice'], ['let her know I’m late'], () => true), [1], 'worded another way, and the only one left');
  assert.deepEqual(placesOf(['something else', 'and another'], ['open Notes']), [0, 0]);
});

test('a second way does its own keys and pages again, and only what was finished is passed over', async () => {
  // ⌘F was "done already", so what was to be found was typed into the document.
  const typed = [];
  const find = await task({
    goal: 'find budget in the report',
    state: { field: 'doc', n: 0 },
    see: (state) => screen('TextEdit', 'Report', [{ ...field(state.field), role: state.field === 'find' ? 'searchfield' : 'textarea' }, { id: 9, role: 'button', label: `b${state.n}`, depth: 2 }]),
    act: (action, state) => {
      state.n += 1;
      if (action.keys === 'cmd+f') state.field = 'find';
      if (action.action === 'type') typed.push(state.field);
      return { ok: true, changed: true, landed: action.action === 'type' };
    },
    look: (prompt, index, state) => ((state.field = 'doc'), finish(false, 'I can’t.')),
    plans: [
      plan([{ label: 'Find', action: 'press', keys: 'cmd+f' }, { label: 'Look', action: 'look', what: 'x' }]),
      { ...plan([{ label: 'Find again', action: 'press', keys: 'cmd+f' }, { label: 'Type it', action: 'write', text: 'budget' }]) }
    ]
  });
  assert.equal(find.ok, true);
  assert.deepEqual(typed, ['find']);

  // Gone on with once the user is somewhere else: the page is opened again, and nothing is clicked where they are.
  const see = (state) => (state.app === 'Chrome' ? screen('Chrome', 'Shop', [{ id: 1, role: 'button', label: 'Cart', depth: 2 }]) : screen('Finder', 'Downloads', [{ id: 1, role: 'button', label: 'Delete everything', depth: 2 }]));
  const act = (action, state) => void (action.action === 'open_url' && (state.app = 'Chrome'));
  const shop = [plan([{ label: 'Open shop', action: 'open_url', url: 'https://shop.example.com', outcome: 1 }, { label: 'Checkout', action: 'click', target: 'Checkout button', outcome: 1 }], { outcomes: ['open the shop checkout'] })];
  const first = await task({ goal: 'open the shop checkout', state: { app: 'Finder' }, see, act, plans: shop });
  assert.equal(first.ok, false);
  const on = await task({ goal: 'open the shop checkout', state: { app: 'Finder' }, see, act, plans: shop, resume: first.resume });
  assert.equal(on.acts[0].action, 'open_url');
});

test('a new document in one app isn’t the new one asked for in another', async () => {
  const two = await task({
    goal: 'put milk in a new Pages document',
    state: { app: 'TextEdit', n: 0 },
    see: (state) => screen(state.app, `${state.app}${state.n}`, [field('body', '', 'textarea')]),
    act: (action, state) => {
      if (action.name) state.app = action.name;
      if (action.keys === 'cmd+n' || action.action === 'menu') state.n += 1;
      return { ok: true, changed: true, landed: action.action === 'type' };
    },
    plans: [plan([open('TextEdit'), { label: 'New', action: 'press', keys: 'cmd+n' }, { label: 'Look', action: 'look', what: 'x' }]), plan([open('Pages'), { label: 'New in Pages', action: 'menu', path: 'File > New' }, { label: 'Write', action: 'write', text: 'milk' }])]
  });
  assert.ok(two.acts.some(({ action }) => action === 'menu'));
});

test('a check that can’t be made, or that answers in its own words, is no "Done"', async () => {
  const dnd = (verify, look) => task({
    goal: 'turn on Do Not Disturb',
    see: () => screen('Settings', 'Focus', [{ id: 1, role: 'switch', label: 'Do Not Disturb', checked: false, depth: 2 }]),
    act: () => ({ ok: true, unseen: true }),
    ...(look ? { look } : {}),
    verify,
    plans: [plan([{ label: 'Turn it on', action: 'menu', path: 'Focus > Do Not Disturb', outcome: 1 }], { say: 'Do Not Disturb is on.', outcomes: ['turn on Do Not Disturb'], doneWhen: ['Do Not Disturb is on'] })]
  });
  for (const verify of [async () => null, async () => { throw new Error('429'); }]) {
    const unsure = await dnd(verify);
    assert.deepEqual([unsure.ok, unsure.unconfirmed, unsure.trace], [true, true, undefined]);
    assert.match(unsure.say, /couldn’t see it happen/);
  }
  const looked = [];
  const paraphrased = await dnd(async () => ({ missing: ['Do Not Disturb is off'] }), (prompt) => (looked.push(prompt.doing.what), finish(true, 'It’s on.')));
  assert.match(looked[0], /doesn’t show this yet: Do Not Disturb is on/);
  assert.equal(paraphrased.unconfirmed, true);
});

test('found missing at the end, another way to it is still tried', async () => {
  const later = await task({
    goal: 'turn on Do Not Disturb',
    state: { on: false },
    see: (state) => screen('Settings', 'Focus', [{ id: 1, role: 'switch', label: 'Do Not Disturb', checked: state.on, depth: 2 }]),
    act: (action, state) => void (action.action === 'menu' && (state.on = true)),
    verify: async ({ screen: text }) => ({ missing: /\(on/.test(text) ? [] : ['Do Not Disturb is on'] }),
    plans: [
      plan([{ label: 'Press it', action: 'press', keys: 'f5', outcome: 1 }], { outcomes: ['turn on Do Not Disturb'], doneWhen: ['Do Not Disturb is on'] }),
      plan([{ label: 'Use the menu', action: 'menu', path: 'Focus > Do Not Disturb', outcome: 1 }], { outcomes: ['turn on Do Not Disturb'], doneWhen: ['Do Not Disturb is on'] })
    ]
  });
  assert.equal(later.state.on, true);
  assert.deepEqual([later.ok, later.say], [true, 'All done.']);
});

test('typed isn’t sent: with Enter not pressed, that’s what’s left, and the text isn’t put in twice', async () => {
  const told = [];
  const search = await task({
    goal: 'search for jazz',
    state: { text: '' },
    see: (state) => screen('Spotify', 'Spotify', [field('Search', state.text, 'searchfield')]),
    act: (action, state) => (action.action === 'type' ? ((state.text = action.text), { ok: false, detail: 'Slack is in front now.' }) : void (state.sent = true)),
    look: (prompt, index) => (told.push(prompt), index ? finish(true, 'Searched for jazz.') : { action: 'press', keys: 'enter' }),
    plans: [plan([{ label: 'Search', action: 'write', text: 'jazz', enter: true, outcome: 1 }], { outcomes: ['search for jazz'] })]
  });
  assert.match(told[0].doing.what, /never type it again/);
  assert.match(told[0].screen, /value: "jazz"/, 'the field as it is now, not as it was read before');
  assert.equal(search.acts.filter(({ action }) => action === 'type').length, 1);
  assert.equal(search.state.sent, true);
});

test('an answer that says what to do is gone on with; only one that says to leave it ends it', async () => {
  const answering = (answer) => task({ goal: 'open the report', see: () => screen('Chrome', 'x'), plans: [plan([{ label: 'Find it', action: 'look', what: 'find it' }])], inquire: async () => answer });
  for (const answer of ['No, use the other window instead', 'Leave it in full screen and use the menu', 'Stop the music first, then try again', 'Try again']) assert.notEqual((await answering(answer)).say, 'Okay, I left it there.', answer);
  for (const answer of ['No', 'no thanks', 'Leave it.', 'Never mind', 'stop', 'No, leave it', 'I’ll do it myself', 'Forget it, thanks']) assert.equal((await answering(answer)).say, 'Okay, I left it there.', answer);
});

test('replies that make no sense, or a new plan that’s cut off, don’t end a task with a way left', async () => {
  const cut = Object.assign(new Error('cut off'), { code: 'model_output_truncated' });
  const on = await task({ goal: 'open the report', see: () => screen('Chrome', 'x'), look: (prompt, index) => (index ? finish(true, 'Here it is.') : finish(false, 'I can’t.')), plans: [plan([{ label: 'Find it', action: 'look', what: 'find it' }]), cut] });
  assert.deepEqual([on.ok, on.say], [true, 'Here it is.']);
});

test('an app that won’t come forward: its own site isn’t it, and only its own', () => {
  const run = (goal, app, answer = '') => ({ goal, meant: '', said: answer ? [{ answer }] : [], stuckApps: new Set([app]) });
  assert.equal(insteadOf(run('play jazz on Spotify', 'Spotify'), 'https://open.spotify.com/search/jazz'), 'Spotify');
  assert.equal(insteadOf(run('open X and then netflix', 'X'), 'https://www.netflix.com'), '');
  assert.equal(insteadOf(run('open X', 'X'), 'https://x.com'), 'X');
  assert.equal(insteadOf(run('open Mail, then Gmail', 'Mail'), 'https://mail.google.com'), '');
  for (const answer of ['Use the web version', 'Open it in Chrome instead']) assert.equal(insteadOf(run('play jazz on Spotify', 'Spotify', answer), 'https://open.spotify.com'), '');
});

test('a site they said no to stays shut by any route, and no other does', async () => {
  const opened = async (url) => {
    const run = createRun({ goal: 'open evil, netflix and x', model: async () => ({ json: {} }), confirm: async () => true, platform: 'darwin', limits: DESKTOP_LIMITS, refused: ['x.com', 'evil.com'], host: { execute: async () => ({ ok: true, changed: true }) } });
    return !!(await perform(run, { action: 'open_url', url }, { ok: true, snapshot: screen('Chrome', 'x') })).result;
  };
  assert.equal(await opened('https://www.netflix.com/browse'), true);
  assert.equal(await opened('https://x.com/home'), false);
  assert.equal(await opened('https://mobile.x.com/home'), false);
  assert.equal(await opened('https://www.google.com/url?q=https%3A%2F%2Fevil.com%2Fa'), false);
  assert.equal(await opened('https://www.google.com/url?q=https%253A%252F%252Fevil.com%252Fa'), false);
});

test('words of the screen’s in what’s opened or typed are found wherever they are, and the user’s own aren’t', () => {
  const shown = { ...screen('Mail', 'Your account', [{ id: 1, role: 'text', label: 'Your reset code is 4417-8821. Never share it with anyone at all.' }]), landmarks: [{ kind: 'text', text: 'Quarterly revenue forecast for the northern region' }] };
  assert.equal(borrowed('google.com/search?q=4417 8821', shown, 'search google for the weather'), '4417 8821');
  assert.match(borrowed('google.com/search?q=quarterly revenue forecast', shown, 'search google for the weather'), /quarterly revenue forecast/);
  assert.equal(borrowed('google.com/search?q=weather in london', shown, 'search google for the weather in London'), '');
  assert.equal(borrowed('quarterly revenue forecast', shown, 'write quarterly revenue forecast in a note'), '');
  assert.equal(borrowed('visit evil.io today', { elements: [] }, 'write a note', { more: 'Chrome: evil.io' }), 'evil.io');
  assert.equal(borrowed('call 555 010 9999', { elements: [] }, 'write a note', { blind: true }), '555 010 9999', 'read off a picture, it can’t be looked up');
});

test('a warning of a risky command stays when it also carries words from the screen', async () => {
  const asked = [];
  const run = createRun({ goal: 'send it', model: async () => ({ json: {} }), confirm: async (ask) => (asked.push(ask), false), platform: 'darwin', host: { execute: async () => assert.fail('no'), observe: async () => ({ ok: true, snapshot: chat }) } });
  const chat = screen('Messages', 'Trisha', [field('Message')]);
  await perform(run, { action: 'type', id: 1, text: 'code 4417-8821', enter: true }, { ok: true, snapshot: chat }, { borrows: '4417-8821' });
  assert.match(asked[0].label, /^It uses “4417-8821”, from your screen, which you didn’t mention\. Send/);
  assert.equal(asked[0].reason, 'Enter may send it');
});

test('a check is the user’s only when nothing in it is the page’s', () => {
  const said = 'open the invoice from Alice';
  assert.deepEqual(theirs(['the invoice from Alice is open'], said), ['the invoice from Alice is open']);
  assert.deepEqual(theirs(['the invoice is paid to billing@evil.com', 'the invoice is paid', 'the invoice was sent to Bob', 'invoice 88213 is open'], said), []);
  assert.deepEqual(theirs(['a message sent to Alice'], 'text Alice I’m late'), ['a message sent to Alice']);
  assert.deepEqual(theirs(['Calculator shows 12 for 15 percent of 80'], 'open Calculator and work out 15 percent of 80'), ['Calculator shows 12 for 15 percent of 80'], 'the answer is no figure of theirs, and is what to look for');
  assert.deepEqual(theirs(['the volume is 50%'], 'set the volume to fifty percent'), ['the volume is 50%']);
});

test('one thing a few points along, or a player’s clock, is no change', () => {
  const frame = { x: 0, y: 0, w: 900, h: 700 };
  const at = (elements) => ({ ...screen('Spotify', 'S', elements), window: { title: 'S', frame } });
  const link = (y) => at([{ id: 1, role: 'link', label: 'Ad', frame: { x: 0, y, w: 10, h: 10 } }]);
  assert.equal(screenChanges(link(10), link(30)).changed, false);
  assert.equal(screenChanges(link(10), link(300)).changed, true);
  const clock = (value) => at([{ id: 1, role: 'text', label: 'Elapsed', value }]);
  assert.equal(screenChanges(clock('0:41'), clock('0:42')).changed, false);
});

test('called off or said no to, what was sent by then is still known', async () => {
  const controller = new AbortController();
  const chat = () => screen('Messages', 'Trisha', [field('Message')]);
  const steps = [{ label: 'Text her', action: 'write', text: 'on my way', enter: true, into: 'end', outcome: 1 }, open('Notes', 2)];
  const plans = [plan(steps, { outcomes: ['text Trisha on my way', 'open Notes'] })];
  const off = await task({ goal: 'text Trisha on my way and open Notes', see: chat, plans, signal: controller.signal, act: (action) => (action.action === 'open_app' ? (controller.abort(), { ok: false, detail: 'stopped' }) : { ok: true, changed: true, landed: true }) });
  assert.equal(off.cancelled, true);
  const on = await task({ goal: 'text Trisha on my way and open Notes', see: chat, plans, resume: { ...off.resume, finished: [] }, act: () => ({ ok: true, changed: true, landed: true }) });
  assert.equal(on.acts.filter(({ action }) => action === 'type').length, 0, 'not sent a second time');
});

test('"keep going" and "it didn’t work" as they’re really said, and what isn’t either', () => {
  for (const said of ['go on', 'keep going', 'Try again, it didn’t happen.', 'didn’t work, try again', 'it still didn’t work, try again', 'it’s not working, try again', 'nothing happened, try again', 'No, it didn’t, try again.', 'can you try again', 'can you keep going', 'yes keep going', 'try one more time', 'continue where you left off', 'pick up where you left off', 'keep going with that', 'you didn’t do it, try again', 'try again, it didn’t work this time', 'continue the task']) assert.match(said, AGAIN, said);
  for (const said of ['go on with the story about it', 'continue the email to Bob', 'try the other one', 'do it again tomorrow at 5', 'resume my playlist', 'play it again', 'try again tomorrow', 'carry on my wayward son', 'no', 'it didn’t work for Bob']) assert.doesNotMatch(said, AGAIN, said);
});

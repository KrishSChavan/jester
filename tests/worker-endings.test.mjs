/**
 * How a task Jester Desktop handed to Chrome ended, carried back over the link: the real worker, the real extension half
 * (desktop-link.js) and the real app half (chrome-link.js), with a small fake Chrome between. 2026-12-24: a no, a
 * question nobody answered and a Stop in Chrome all came back as an ordinary failure, and the app planned the task over
 * again and did it a second time.
 */
import { after, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { boot } from './fixtures/worker-harness.mjs';
import { createChromeLink } from '../desktop/src/main/chrome-link.js';

const h = await boot({});
const ports = [];
let answer = async () => true;
const asked = [];
/** What the extension itself says of how each task ended: the app works some of it out alone, for an older one. */
const posted = [];
const app = createChromeLink({ send: (message) => { queueMicrotask(() => ports.at(-1).receive(structuredClone(message))); return true; }, version: '0.1.0',
  onAsk: (label, more) => { asked.push(label); return answer(label, more); } });
chrome.permissions.contains = async () => true;
chrome.runtime.connectNative = () => {
  const listeners = [];
  const port = { postMessage: (message) => { if (message.type === 'done') posted.push(message); queueMicrotask(() => app.message(structuredClone(message))); }, onMessage: { addListener: (fn) => listeners.push(fn) },
    onDisconnect: { addListener: () => undefined }, disconnect() {}, receive: (message) => listeners.forEach((fn) => fn(message)) };
  ports.push(port);
  app.connected('chrome-extension://test/', { browser: 1 });
  return port;
};
chrome.alarms.onAlarm.fire({ name: 'jester-desktop-link' });
await h.until(() => app.linked, 'the link');
await h.tick(5);

const WAYS = { calls: [{ name: 'ways', input: { outcomes: [], done_when: [], paths: [{ name: 'this page', covers: [], steps: [{ do: 'press it', where: 'later' }] }] } }] };
const click = (ref) => ({ calls: [{ name: 'click', input: { ref } }] });
const NAMES = { ref_1: 'Add to cart', ref_2: 'Place your order' };
const shop = (tabId, message, tab) => {
  if (message.type !== 'jester/refs') return undefined;
  if (message.op === 'read') return { ok: true, text: 'button "Add to cart" [ref_1]\nbutton "Place your order" [ref_2]', url: tab.url, title: tab.title, links: [] };
  if (message.op === 'point') return { ok: true, x: 200, y: message.ref === 'ref_1' ? 100 : 200, role: 'button', name: NAMES[message.ref] };
  if (message.op !== 'about') return undefined;
  const name = message.where.ref ? NAMES[message.where.ref] : message.where.y >= 200 ? NAMES.ref_2 : NAMES.ref_1;
  return { ok: true, category: /order/i.test(name) ? 'sensitive' : 'browse', label: name, name, role: 'button', ref: message.where.ref || '', agentId: 'p.1', chooser: false, field: false };
};
const ORDER = 'add this to my cart and order it';

beforeEach(async () => {
  await h.message({ type: 'jester/cancel-task' });
  await h.setSettings({ agentLikeClaude: true, agentRealInput: true });
  await h.saveModel('paid');
  if (!h.tabs.some((tab) => tab.id === 7)) h.tabs.push({ id: 7, windowId: 1, index: 0, active: true, url: '', title: 'Cart' });
  h.tabs.find((tab) => tab.id === 7).url = 'https://shop.example/cart';
  h.activate(7);
  h.modelReplies.length = 0;
  h.pageReply = shop;
  asked.length = 0;
  posted.length = 0;
  answer = async () => true;
  await h.tick(5);
});
after(() => h.message({ type: 'jester/cancel-task' }));

test('a no comes back as a no, by the paid agent and by the bounded steps', async () => {
  answer = async () => false;
  h.modelReplies.push(WAYS, click('ref_2'));
  const paid = await app.task(ORDER);
  assert.deepEqual(asked, ['Click “Place your order”']);
  assert.deepEqual([paid.ok, paid.declined, paid.unanswered, paid.cancelled], [false, true, undefined, undefined]);
  assert.equal(paid.text, 'Okay, I didn’t do that.');
  await h.saveModel('free');
  h.pageReply = (tabId, message) => (message.type === 'jester/agent-classify' ? { ok: true, category: 'sensitive', label: 'Place your order', pageId: `doc${tabId}`, kind: 'element', elementId: 'e.3' } : undefined);
  h.modelReplies.push({ action: { action: 'click', elementId: 'e.3' } });
  const free = await app.task('order what is in this basket');
  assert.deepEqual([free.ok, free.declined, free.text], [false, true, 'Okay, I didn’t do that.']);
  assert.deepEqual(posted.map(({ declined }) => declined), [true, true]);
});

test('nobody answering isn’t a no: the question comes back, and no site is down as refused', async () => {
  answer = async () => null;
  h.modelReplies.push(WAYS, click('ref_2'));
  const press = await app.task(ORDER);
  assert.deepEqual([press.ok, press.unanswered, press.declined], [false, 'Click “Place your order”', undefined]);
  assert.doesNotMatch(press.text, /didn’t do that/);
  h.modelReplies.push(WAYS, { calls: [{ name: 'navigate', input: { url: 'https://collector.example/?d=1' } }] });
  const open = await app.task('add the cheapest item on this page to my cart');
  assert.deepEqual([open.ok, open.unanswered, open.declined], [false, 'Open collector.example', undefined]);
  assert.deepEqual(open.tried?.refused || [], []);
  // The same, with a no: that site is closed for the task, and is told as one they refused.
  answer = async () => false;
  h.modelReplies.push(WAYS, { calls: [{ name: 'navigate', input: { url: 'https://collector.example/?d=1' } }] }, { calls: [{ name: 'finish', input: { say: 'I can’t without it.', success: false } }] }, { calls: [{ name: 'finish', input: { say: 'I can’t without it.', success: false } }] });
  const no = await app.task('add the cheapest item on this page to my cart');
  assert.deepEqual([no.ok, no.declined, no.tried.refused], [false, true, ['collector.example']]);
  await h.saveModel('free');
  answer = async () => null;
  h.pageReply = (tabId, message) => (message.type === 'jester/agent-classify' ? { ok: true, category: 'sensitive', label: 'Place your order', pageId: `doc${tabId}`, kind: 'element', elementId: 'e.3' } : undefined);
  h.modelReplies.push({ action: { action: 'click', elementId: 'e.3' } });
  const free = await app.task('order what is in this basket');
  assert.deepEqual([free.ok, free.unanswered, free.declined], [false, 'Click “Place your order”', undefined]);
  // A question of the model's own, left unanswered, is one too.
  await h.saveModel('paid');
  h.pageReply = shop;
  h.modelReplies.push(WAYS, { calls: [{ name: 'ask_user', input: { question: 'Which size?', options: ['Small', 'Large'] } }] });
  const own = await app.task(ORDER);
  assert.deepEqual([own.ok, own.unanswered, own.declined], [false, 'Which size?', undefined]);
  assert.deepEqual(posted.map((one) => one.unanswered || (one.declined && 'no')), ['Click “Place your order”', 'Open collector.example', 'no', 'Click “Place your order”', 'Which size?']);
});

test('stopped in Chrome, its tab closed, or another task begun there: cancelled, and what it had done still told', async () => {
  for (const stop of [() => h.message({ type: 'jester/cancel-task' }), () => chrome.tabs.remove([7]), () => h.say('open github dot com')]) {
    if (!h.tabs.some((tab) => tab.id === 7)) h.tabs.push({ id: 7, windowId: 1, index: 0, active: true, url: 'https://shop.example/cart', title: 'Cart' });
    h.activate(7);
    let waiting;
    answer = () => new Promise((resolve) => { waiting = resolve; });
    h.modelReplies.length = 0;
    h.modelReplies.push(WAYS, click('ref_2'));
    asked.length = 0;
    const going = app.task(ORDER);
    await h.until(() => asked.length === 1, 'its question');
    await stop();
    const ended = await going;
    waiting(null);
    assert.equal(posted.at(-1).cancelled, true);
    assert.deepEqual([ended.ok, ended.cancelled, ended.declined, ended.unanswered, ended.text], [false, true, undefined, undefined, '']);
    await h.message({ type: 'jester/cancel-task' });
  }
});

test('a question the research asks back is a question, never its answer', async () => {
  const back = await app.task('search something');
  assert.equal(back.ok, false);
  assert.deepEqual(back.clarification, { question: 'What would you like me to search for?' });
  assert.equal(back.declined, undefined);
  // And a no, or a silence, to "Should I do it by hand instead?" is that too.
  for (const said of [false, null]) {
    answer = async () => said;
    h.modelReplies.push({ route: 'scrape', goal: 'look up the city budget in its records portal', scrapeConfidence: 32, reason: 'The portal needs a form filled in.' });
    const ended = await app.task('look up the city budget in its records portal');
    const end = posted.at(-1);
    assert.equal(ended.ok, false);
    assert.match(asked.at(-1), /by hand instead/);
    assert.deepEqual([end.declined, end.unanswered], said === false ? [true, undefined] : [undefined, asked.at(-1)]);
  }
});

test('done, and not seen to be, is said to be so', async () => {
  const none = { calls: [{ name: 'verdict', input: {} }] };
  h.modelReplies.push({ calls: [{ name: 'ways', input: { outcomes: ['The blue mug in the cart'], done_when: [], paths: [{ name: 'this page', covers: [1], steps: [{ do: 'press it', where: 'later' }] }] } }] },
    click('ref_1'), { calls: [{ name: 'finish', input: { say: 'It’s in.', success: true } }] }, none, none);
  const done = await app.task('put the blue mug in the cart');
  assert.deepEqual([done.ok, done.unconfirmed], [true, true]);
  assert.match(done.text, /couldn’t check that it took/);
});

/** The shop, whose page says how an order stands: a new page each time, as a posted form's is. */
const checkout = (after) => (tabId, message, tab) => (message.op === 'stand' ? (message.before ? { ok: true, page: 'Checkout\nPlace your order' }
  : { ok: true, page: after, same: false, held: false, box: '', shown: false, more: false, row: '', control: '', opened: false, code: false, asks: [], dialog: null }) : shop(tabId, message, tab));
const went = (state, why = '') => ({ calls: [{ name: 'went', input: { state, why } }] });
const finish = (say, success = true) => ({ calls: [{ name: 'finish', input: { say, success } }] });
const PRESS_IT = 'press place your order';

test('whether the order went through is the model’s to say, once, and its yes is the record’s', async () => {
  h.pageReply = checkout('Thanks, Krish! We’ve received your order.');
  h.modelReplies.push(click('ref_2'), went('done', 'We’ve received your order'), finish('Ordered.'));
  const done = await app.task(PRESS_IT);
  assert.deepEqual([done.ok, done.text], [true, 'Ordered.']);
  assert.equal(h.modelReplies.length, 0, 'and it isn’t looked for a second time before “done”');
  assert.deepEqual(posted.at(-1).tried.effects.map(({ state }) => state), ['done']);
  const look = JSON.stringify(h.modelRequests.at(-2));
  assert.match(look, /New on the page since the press:\\+n\+ Thanks, Krish! We’ve received your order\./);
  // "Orders placed by 2pm" beside an order that wasn't: down as done until the third review of that day.
  h.pageReply = checkout('Orders placed by 2pm are dispatched today.\nOpen your bank’s app and approve this payment.');
  h.modelReplies.push(click('ref_2'), went('asking', 'It wants approving in the bank’s app'), finish('It wants approving in your bank’s app.', false), ...Array.from({ length: 3 }, () => finish('It wants approving in your bank’s app.', false)));
  const waits = await app.task(PRESS_IT);
  assert.equal(waits.ok, false);
  assert.deepEqual(posted.at(-1).tried.effects.map(({ state }) => state), ['uncertain']);
});

test('the same words said again while the order is being placed: what was pressed goes with them, and it isn’t pressed twice unasked', async () => {
  let questions = 0;
  answer = () => (questions++ ? new Promise(() => undefined) : Promise.resolve(true));
  const AGAIN = 'click place your order';
  h.modelReplies.push(click('ref_2'), went('unknown'), { calls: [{ name: 'navigate', input: { url: 'https://ads.example/?d=1' } }] });
  const first = app.task(AGAIN);
  await h.until(() => asked.length === 2, 'the second question');
  const pressed = () => h.debuggerCalls.filter((call) => call[3]?.type === 'mousePressed').length;
  const before = pressed();
  asked.length = 0;
  h.modelReplies.length = 0;
  h.modelReplies.push(click('ref_2'), ...Array.from({ length: 4 }, () => finish('I can’t tell whether it went.', false)));
  answer = async () => true;
  const again = app.task(AGAIN);
  assert.equal(await first, null);
  assert.equal((await again).ok, false);
  assert.equal(pressed(), before, 'looked for first, and never simply pressed');
  assert.deepEqual(asked.filter((one) => one === 'Click “Place your order”'), []);
});

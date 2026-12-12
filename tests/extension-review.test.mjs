/**
 * What a read-through of the Chrome extension found on 2026-12-11: its page script (content/agent-page.js,
 * page-refs.js) and the paid browser agent's hands and turns (background/agent-hands.js, browser-agent.js,
 * real-input.js). Each was reproduced against the code as it was; each test says what used to happen.
 *
 * The page scripts run over the small DOM in tests/fixtures/page-dom.mjs; the hands over a fake page and fake Chrome
 * that keep what a real one would do (a row that moves, a focus a Tab moves on, a debugger the user turns off).
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { createAgentHands } from '../jester-extension/src/background/agent-hands.js';
import { runBrowserAgent } from '../jester-extension/src/background/browser-agent.js';
import { createRealInput } from '../jester-extension/src/background/real-input.js';
import { checkInput } from '../jester-extension/src/common/agent-tools.js';
import { browser, browserWithRefs } from './fixtures/page-dom.mjs';

const idFor = (state, name) => state.elements.find((entry) => entry.name === name)?.id;
const chromeFor = (page, url = 'https://mail.example/inbox') => ({
  tabs: { get: async (id) => ({ id, url, status: 'complete' }), query: async () => [{ id: 7 }], sendMessage: async (tabId, message) => page[message.op]?.(message) ?? { ok: true } },
  scripting: { executeScript: async () => [] }
});
const VIEW = { ok: true, width: 1000, height: 700, scrollX: 0, scrollY: 0, docWidth: 1000, docHeight: 700, dpr: 1, visible: true, url: 'https://mail.example/inbox', masks: [] };
const aRun = (goal = 'tidy up') => ({ tabId: 7, goal, signal: new AbortController().signal, abort() {}, ways: [], chose: [] });
const handsWith = ({ page, realInput, approve = async () => true, cover = null, url }) =>
  createAgentHands({ realInput, chrome: chromeFor(page, url), pageScripts: [], boundary: async () => 'entertainment', approve, question: async () => null,
    execute: async () => ({ ok: true }), observe: async () => ({ ok: false }), pageAccess: async () => '', cover });

// ---------------------------------------------------------------------------------------------------------------
// The page script
// ---------------------------------------------------------------------------------------------------------------

test('a field for a card, its CVV, a code or a PIN is the user’s: never read out, never typed into, greyed out of a picture', () => {
  const { refs, body, el } = browserWithRefs();
  const form = el('form', { action: '/checkout' });
  const add = (attrs, value, top) => {
    const node = el('input', attrs);
    node.value = value;
    node.rect = { left: 40, top, width: 300, height: 36, right: 340, bottom: top + 36 };
    form.append(node);
  };
  add({ type: 'text', name: 'cardnumber', placeholder: 'Card number' }, '4242 4242 4242 4242', 100);
  add({ type: 'text', name: 'cvv', placeholder: 'CVV' }, '737', 150);
  add({ type: 'text', name: 'otp', 'aria-label': 'Verification code' }, '482913', 200);
  add({ type: 'text', name: 'pin', 'aria-label': 'PIN' }, '1234', 250);
  add({ type: 'text', name: 'exp', placeholder: 'MM / YY', 'aria-label': 'Expiry date' }, '12/29', 300);
  add({ type: 'text', name: 'zip', 'aria-label': 'PIN code' }, '411001', 350);
  body.append(form);
  const read = refs.read({ filter: 'interactive' }).text;
  // Until 2026-12-11 read_page sent the model value="4242 4242 4242 4242", value="737" and value="482913".
  for (const secret of ['4242', '737', '482913', '1234', '12/29']) assert.equal(read.includes(secret), false, secret);
  assert.equal((read.match(/sensitive: the user types here/g) || []).length, 5);
  assert.match(read, /value="411001"/, 'an Indian address’s “PIN code” is a postal code, and is read');
  assert.equal(refs.view().masks.length, 5, 'and each of the five is greyed out of a screenshot');
});

test('a button or a label with such a word in its name is no secret: only fields are', () => {
  const { api, body, el } = browser();
  body.append(el('button', { type: 'button', 'aria-label': 'Pin' }, 'Pin'), el('button', { type: 'button', id: 'card-number-help' }, 'Where’s my card number?'));
  const names = api.observe().elements.map((entry) => entry.name);
  assert.ok(names.includes('Pin'));
  assert.ok(names.includes('Where’s my card number?'));
});

test('typing and Enter go ahead unasked only in a search box, not in a field with “title” or “episode” near it', () => {
  const { api, body, el } = browser();
  let top = 10;
  const place = (node) => ((node.rect = { left: 10, top, width: 300, height: 30, right: 310, bottom: top + 30 }), (top += 40), node);
  const review = el('form', { action: '/reviews' });
  review.append(place(el('label', {}, 'Rate and review this movie')), place(el('textarea', { name: 'review', 'aria-label': 'Your review' })), place(el('button', { type: 'submit' }, 'Submit')));
  const issue = el('form', { action: '/acme/app/issues' });
  issue.append(place(el('input', { type: 'text', name: 'issue[title]', 'aria-label': 'Add a title' })), place(el('button', { type: 'submit' }, 'Create')));
  const comment = el('form', { action: '/comments' });
  comment.append(place(el('input', { type: 'text', name: 'c', 'aria-label': 'Comment on this episode' })));
  const search = el('form', { action: '/search', role: 'search' });
  search.append(place(el('input', { type: 'text', name: 'q', 'aria-label': 'Search titles' })), place(el('button', { type: 'submit' }, 'Go')));
  const streaming = place(el('input', { type: 'text', name: 'searchInput', placeholder: 'Titles, people, genres' }));
  body.append(review, issue, comment, search, streaming);
  const seen = api.observe({ maxElements: 50 });
  const category = (action) => api.classify({ pageId: seen.pageId, ...action }).category;
  // Until 2026-12-11 each of these went ahead: "movie", "title" and "episode" were taken for a search.
  assert.equal(category({ action: 'click', elementId: idFor(seen, 'Submit') }), 'sensitive', 'a review’s Submit');
  assert.equal(category({ action: 'type', elementId: idFor(seen, 'Add a title'), text: 'Everything is broken' }), 'sensitive');
  assert.equal(category({ action: 'press_key', elementId: idFor(seen, 'Add a title'), key: 'Enter' }), 'sensitive', 'creates the issue');
  assert.equal(category({ action: 'type', elementId: idFor(seen, 'Comment on this episode'), text: 'first!' }), 'sensitive');
  assert.equal(category({ action: 'press_key', elementId: idFor(seen, 'Comment on this episode'), key: 'Enter' }), 'sensitive', 'posts it');
  // A search is still a search.
  assert.equal(category({ action: 'type', elementId: idFor(seen, 'Search titles'), text: 'rick and morty' }), 'browse');
  assert.equal(category({ action: 'press_key', elementId: idFor(seen, 'Search titles'), key: 'Enter' }), 'browse');
  assert.equal(category({ action: 'click', elementId: idFor(seen, 'Go') }), 'browse');
  assert.equal(category({ action: 'type', elementId: idFor(seen, 'Titles, people, genres'), text: 'the office' }), 'browse', 'a streaming site’s');
});

test('a link to mail, a call or another app is asked about, and says what kind it is', () => {
  const { api, body, el } = browser();
  for (const [href, label] of [['https://other.example/play', 'Play'], ['mailto:someone@example.com?subject=Hi', 'Email us'], ['tel:+15551234567', 'Call'],
    ['zoommtg://zoom.us/join?confno=1', 'Join on Zoom'], ['file:///Users/me/secret.txt', 'The file'], ['javascript:void(0)', 'More']]) {
    body.append(el('a', { href }, label));
  }
  const seen = api.observe({ maxElements: 50 });
  const of = (name) => api.classify({ action: 'click', elementId: idFor(seen, name), pageId: seen.pageId });
  // Until 2026-12-11 each was "browse", with no address: the worker's guard against a link that isn't a web page
  // never saw one.
  assert.deepEqual([of('Email us').category, of('Email us').external], ['sensitive', 'mailto']);
  assert.deepEqual([of('Call').category, of('Call').external], ['sensitive', 'tel']);
  assert.deepEqual([of('Join on Zoom').category, of('Join on Zoom').external], ['sensitive', 'zoommtg']);
  assert.equal(of('The file').external, 'file');
  assert.equal(JSON.stringify(of('Email us')).includes('someone@example.com'), false, 'the address itself is never said');
  assert.equal(of('Play').category, 'browse');
  assert.equal(of('More').category, 'browse', 'a script link is the page’s own button');
});

// ---------------------------------------------------------------------------------------------------------------
// The paid agent's hands
// ---------------------------------------------------------------------------------------------------------------

test('after a yes, the press goes where the row they said yes to is now: or nowhere, if it has gone', async () => {
  // A mail list: rows 40 px apart from y = 100, each with a Delete at x = 900. While the question waits, a new
  // message arrives at the top and every row moves down a place.
  let rows = ['Receipt from Apple', 'Newsletter: 20% off', 'Dinner Friday?'];
  const refs = new Map([['ref_1', 'Receipt from Apple'], ['ref_2', 'Newsletter: 20% off'], ['ref_3', 'Dinner Friday?']]);
  const yOf = (name) => (rows.includes(name) ? 100 + rows.indexOf(name) * 40 + 20 : null);
  const rowAt = (y) => rows[Math.floor((y - 100) / 40)];
  const page = {
    point: ({ ref }) => (yOf(refs.get(ref)) === null ? { ok: false, gone: true, detail: `${ref} is gone from the page.` } : { ok: true, x: 900, y: yOf(refs.get(ref)), role: 'button', name: `Delete “${refs.get(ref)}”` }),
    about: ({ where }) => {
      const name = where.ref ? refs.get(where.ref) : rowAt(where.y);
      return { ok: true, category: 'sensitive', label: `Delete “${name}”`, name: `Delete “${name}”`, role: 'button', ref: where.ref || '', agentId: 'p.1', chooser: false, field: false };
    },
    view: () => VIEW,
    layer: () => ({ ok: true })
  };
  const pressed = [];
  const realInput = { ensure: async () => true, hover: async () => undefined, click: async (_tab, _x, y) => pressed.push(rowAt(y)) };
  const moving = handsWith({ page, realInput, approve: async () => ((rows = ['Your flight is confirmed', ...rows]), true) });
  const done = await moving.act(aRun('delete the newsletter'), 'click', { ref: 'ref_2', button: 'left', clicks: 1 });
  // Until 2026-12-11: "Receipt from Apple" was deleted, and the model told the newsletter was.
  assert.equal(done.ok, true);
  assert.deepEqual(pressed, ['Newsletter: 20% off']);

  // Gone while they were asked (deleted elsewhere): nothing is pressed.
  rows = ['Receipt from Apple', 'Newsletter: 20% off', 'Dinner Friday?'];
  pressed.length = 0;
  const vanishing = handsWith({ page, realInput, approve: async () => ((rows = rows.filter((row) => !row.startsWith('Newsletter'))), true) });
  const gone = await vanishing.act(aRun('delete the newsletter'), 'click', { ref: 'ref_2', button: 'left', clicks: 1 });
  assert.equal(gone.ok, false);
  assert.match(gone.text, /went from the page while the user was being asked, so nothing was pressed/);
  assert.deepEqual(pressed, []);

  // A press at a point (from a screenshot): what's at the point now must be what they said yes to.
  rows = ['Receipt from Apple', 'Newsletter: 20% off', 'Dinner Friday?'];
  const atPoint = handsWith({ page, realInput, approve: async () => ((rows = ['Your flight is confirmed', ...rows]), true) });
  const moved = await atPoint.act(aRun('delete the newsletter'), 'click', { point: [900, 160], button: 'left', clicks: 1 });
  assert.equal(moved.ok, false);
  assert.match(moved.text, /The page changed while the user was being asked/);
  assert.deepEqual(pressed, []);
});

test('a line break typed is an Enter: judged as one, and said in the question', async () => {
  const keys = [];
  const debuggerApi = { attach: async () => undefined, detach: async () => undefined, onDetach: { addListener() {} },
    sendCommand: async (_target, method, params) => { if (method === 'Input.dispatchKeyEvent' && params.type !== 'keyUp') keys.push(params.key); return {}; } };
  const realInput = createRealInput({ api: () => debuggerApi });
  // A chat box: typing in it is fine by the page's rules, and Enter there sends.
  const page = {
    about: ({ kind, extra }) => ({ ok: true, category: kind === 'press_key' && extra?.key === 'Enter' ? 'sensitive' : 'browse', label: 'Message Sam', name: 'Message Sam', role: 'textbox', ref: 'ref_9', agentId: 'p.9', chooser: false, field: true }),
    view: () => VIEW,
    layer: () => ({ ok: true })
  };
  const asked = [];
  const hands = handsWith({ page, realInput, approve: async (_run, label) => (asked.push(label), false) });
  const input = checkInput('type', { text: 'Running late, sorry\n' });
  const refused = await hands.act(aRun('tell Sam I am running late'), 'type', input);
  // Until 2026-12-11 nobody was asked (typing was "browse"), and the Enter went with it: the message was sent.
  assert.deepEqual(asked, ['Type “Running late, sorry” into “Message Sam”, pressing Enter after “Running late, sorry” (it may send or submit it)']);
  assert.equal(refused.refused, true);
  assert.deepEqual(keys, []);
  // Text with no line break, into the same box, goes ahead as before.
  const plain = await handsWith({ page, realInput, approve: async () => assert.fail('nothing to ask') }).act(aRun(), 'type', checkInput('type', { text: 'hi' }));
  assert.equal(plain.ok, true);
});

test('keys after a Tab are judged where the Tab took the focus', async () => {
  const buttons = ['Cancel', 'Delete everything'];
  let focus = 0;
  const activated = [];
  const page = {
    about: () => {
      const name = buttons[focus];
      return { ok: true, category: /delete/i.test(name) ? 'sensitive' : 'browse', label: name, name, role: 'button', ref: `ref_${focus + 1}`, agentId: `p.${focus}`, chooser: false, field: false };
    },
    view: () => VIEW,
    layer: () => ({ ok: true })
  };
  const realInput = { ensure: async () => true, combo: async (_tab, combo) => {
    if (/^tab$/i.test(combo)) focus = (focus + 1) % buttons.length;
    if (/^(?:enter|space)$/i.test(combo)) activated.push(buttons[focus]);
  } };
  const asked = [];
  const hands = handsWith({ page, realInput, approve: async (_run, label) => (asked.push(label), false) });
  const result = await hands.act(aRun('tidy up my drive'), 'key', { keys: 'Tab Enter', repeat: 1 });
  // Until 2026-12-11 the keys were judged where the focus was before the Tab (Cancel), nobody was asked, and
  // "Delete everything" was pressed.
  assert.deepEqual(asked, ['Press Enter in “Delete everything”']);
  assert.deepEqual(activated, []);
  assert.equal(result.refused, true);
  assert.match(result.text, /Pressed 1 of the keys; the user said no to Enter/);
  // Said yes to, it's pressed.
  focus = 0;
  const yes = await handsWith({ page, realInput, approve: async () => true }).act(aRun(), 'key', { keys: 'Tab Enter', repeat: 1 });
  assert.equal(yes.ok, true);
  assert.deepEqual(activated, ['Delete everything']);
});

test('a closer look keeps password and payment fields greyed out, and with no way to grey them nothing is sent', async () => {
  const jpeg = (width, height) => Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x04, 0x00, 0x00, 0xff, 0xc0, 0x00, 0x11, 0x08, height >> 8, height & 255, width >> 8, width & 255, 3, 0, 0, 0, 0]).toString('base64');
  const card = { x: 300, y: 400, w: 320, h: 40 };
  const page = { view: () => ({ ...VIEW, url: 'https://shop.example/checkout', masks: [card] }), layer: () => ({ ok: true }) };
  const covered = [];
  const realInput = { ensure: async () => true, capture: async (_tab, { clip }) => jpeg(Math.round(clip.width * clip.scale), Math.round(clip.height * clip.scale)) };
  const hands = handsWith({ page, realInput, cover: async (data, rects, scale) => (covered.push({ rects, scale }), data) });
  const run = aRun('check my order');
  assert.equal((await hands.act(run, 'screenshot', {})).ok, true);
  covered.length = 0;
  const closer = await hands.act(run, 'zoom', { region: [250, 350, 700, 480] });
  // Until 2026-12-11 a zoom covered nothing: the card number went to the model at twice the size.
  assert.equal(closer.ok, true);
  assert.deepEqual(covered, [{ rects: [{ x: 50, y: 50, w: 320, h: 40 }], scale: 2 }], 'moved to where it is in the part looked at, at the zoom’s scale');
  covered.length = 0;
  assert.equal((await hands.act(run, 'zoom', { region: [0, 0, 200, 200] })).ok, true);
  assert.deepEqual(covered, [], 'a part with no such field in it needs nothing greyed');
  const blind = handsWith({ page, realInput, cover: null });
  assert.equal((await blind.act(run, 'screenshot', {})).ok, false, 'with no way to grey it out, no picture');
});

test('when the user turns off Chrome’s debugging bar mid-step, the step isn’t finished by attaching again', async () => {
  let attached = false;
  const log = [];
  const detach = [];
  const api = {
    attach: async () => ((attached = true), log.push('attach')),
    detach: async () => ((attached = false), log.push('detach')),
    sendCommand: async ({ tabId }, method, params) => {
      if (!attached) throw new Error(`Debugger is not attached to the tab with id: ${tabId}.`);
      log.push(`${method}${params?.type ? `:${params.type}` : ''}`);
      return {};
    },
    onDetach: { addListener: (fn) => detach.push(fn) }
  };
  const cancelled = [];
  const input = createRealInput({ api: () => api, onUserCancel: (tabId) => cancelled.push(tabId) });
  await input.ensure(7);
  await input.hover(7, 100, 100);
  attached = false;
  for (const fn of detach) fn({ tabId: 7 }, 'canceled_by_user');
  // Until 2026-12-11 this attached again (the bar came straight back) and pressed.
  await assert.rejects(input.click(7, 100, 100, { settleMs: 0 }), { code: 'debugger_dismissed' });
  assert.equal(log.filter((entry) => entry === 'attach').length, 1);
  assert.equal(log.some((entry) => /mousePressed/.test(entry)), false);
  assert.deepEqual(cancelled, [7]);
  // A dismissal isn't for ever: a new task asks afresh.
  assert.equal(await input.ensure(7), true);
  await input.click(7, 100, 100, { settleMs: 0 });
  assert.ok(log.some((entry) => /mousePressed/.test(entry)));
});

// ---------------------------------------------------------------------------------------------------------------
// The paid agent's turns
// ---------------------------------------------------------------------------------------------------------------

test('stopped part way through a batch, “keep going” is told what of it ran', async () => {
  const controller = new AbortController();
  const done = [];
  const host = {
    act: async (tool, input) => {
      if (tool === 'read_page') return { ok: true, text: 'button "Add to cart" [ref_1]\nbutton "Place your order" [ref_2]' };
      // The user says no to the order: the hands stop the run (agent-hands.js asks).
      if (tool === 'click' && input.ref === 'ref_2') return controller.abort(), { ok: false, refused: true, text: 'The user said no, so it wasn’t pressed.' };
      done.push(input.ref);
      return { ok: true, text: `Clicked [${input.ref}].` };
    },
    ask: async () => null,
    thinking: async () => undefined
  };
  const first = await runBrowserAgent({ goal: 'add this to my cart and order it', host, signal: controller.signal,
    model: async () => ({ text: '', calls: [{ id: 'call_1', name: 'batch', input: { actions: [{ tool: 'click', input: { ref: 'ref_1' } }, { tool: 'click', input: { ref: 'ref_2' } }] } }] }) });
  assert.equal(first.cancelled, true);
  assert.deepEqual(done, ['ref_1']);
  let told = null;
  await runBrowserAgent({ goal: 'add this to my cart and order it', host: { ...host, act: async () => ({ ok: true, text: 'ok' }) }, saved: first.saved,
    model: async ({ conversation }) => ((told = conversation.findLast((turn) => turn.role === 'tool').results[0]), { text: '', calls: [{ id: 'call_2', name: 'finish', input: { say: 'Stopped.', success: false } }] }) });
  // Until 2026-12-11: "Not run: the task was stopped before this step." The model added it to the cart again.
  assert.equal(told.content[0].text, '1. ✓ Clicked [ref_1].\n2. ✗ The user said no, so it wasn’t pressed.');
});

test('an empty reply from the model is asked again, never kept as a turn a provider would refuse', async () => {
  const replies = [{ text: '', calls: [{ id: 'call_1', name: 'click', input: { ref: 'ref_1' } }] }, { text: '', calls: [] }, { text: '', calls: [{ id: 'call_2', name: 'finish', input: { say: 'Done.', success: true } }] }];
  const seen = [];
  const host = { act: async (tool) => ({ ok: true, text: tool === 'read_page' ? 'button "Go" [ref_1]' : 'Clicked.' }), ask: async () => null, thinking: async () => undefined };
  const result = await runBrowserAgent({ goal: 'press go', host, model: async ({ conversation }) => (seen.push(structuredClone(conversation)), replies.shift()) });
  assert.equal(result.ok, true);
  // Until 2026-12-11 the empty reply went into the conversation, and Claude and Gemini each answer that with a 400.
  const empty = (turn) => turn.role === 'assistant' && !turn.text && !(turn.calls || []).length;
  assert.equal(seen.at(-1).some(empty), false);
  assert.match(JSON.stringify(seen.at(-1).at(-1)), /Your last reply was empty/);
  // Empty every time: it stops, and can be picked up again.
  const silent = await runBrowserAgent({ goal: 'press go', host, model: async () => ({ text: '', calls: [] }) });
  assert.equal(silent.paused, true);
  assert.equal(silent.saved.conversation.some(empty), false);
});

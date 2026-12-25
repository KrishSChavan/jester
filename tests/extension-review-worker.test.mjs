/**
 * The extension's review of 2026-12-11, through its real service worker (tests/fixtures/worker-harness.mjs): what
 * a spoken answer to its question approves, what its questions say, where a step a model made up may go unasked,
 * and what a stopped task leaves behind. One worker for the file, so each test leaves it as it found it.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { boot } from './fixtures/worker-harness.mjs';

const h = await boot({});
/** The paid agent asks for its ways to do a task before anything else (agent-ways.js, 2026-12-24). */
const WAYS = { calls: [{ name: 'ways', input: { outcomes: [], done_when: [], paths: [{ name: 'this page', covers: [], steps: [{ do: 'press it', where: 'later' }] }] } }] };

/** Back to the one tab the task began in, with nothing running and nothing remembered of the last. */
async function reset() {
  await h.message({ type: 'jester/cancel-task' });
  for (const tab of h.tabs.filter((entry) => entry.id >= 100)) await chrome.tabs.remove(tab.id);
  h.tabs.find((tab) => tab.id === 7).url = 'https://shop.example/cart';
  h.activate(7);
  h.created.length = 0;
  h.broadcasts.length = 0;
  h.sent.length = 0;
  h.tabUpdates.length = 0;
  h.modelReplies.length = 0;
  h.modelRequests.length = 0;
  h.pageReply = null;
  h.session.history = [];
  delete h.session.modelPacing;
  await h.tick(5);
}
const ended = () => h.history().some((entry) => entry.action === 'ASSISTANT');

test('with “Ask before every action”, “ok go back” or “okay too expensive” to its question is no yes', async () => {
  await h.setSettings({ agentPermissionBoundary: 'ask' });
  for (const reply of ['ok go back', 'okay too expensive', 'okay let me think']) {
    await reset();
    await h.say('open github dot com');
    await h.until(() => h.approval(), 'its question');
    await h.say(reply);
    await h.until(ended, 'the task to end');
    // Until 2026-12-11 each opened github.com: an answer that began "ok" was a yes.
    assert.deepEqual(h.created, [], reply);
  }
  await h.setSettings({ agentPermissionBoundary: 'entertainment' });
});

test('a page step’s question says what’s done, to what, with what', async () => {
  await h.saveModel('free');
  for (const [action, label, question] of [
    [{ action: 'type', elementId: 'e.1', text: 'I quit, effective today.' }, 'Message to your manager', 'Type “I quit, effective today.” into “Message to your manager”'],
    [{ action: 'press_key', elementId: 'e.2', key: 'Enter' }, 'Promo code', 'Press Enter in “Promo code” (it may send or submit it)'],
    [{ action: 'click', elementId: 'e.3' }, 'Email us', 'Click “Email us”, which opens an email']
  ]) {
    await reset();
    h.pageReply = (tabId, message) => (message.type === 'jester/agent-classify'
      ? { ok: true, category: 'sensitive', label, pageId: `doc${tabId}`, kind: 'element', elementId: action.elementId, ...(action.action === 'click' ? { external: 'mailto' } : {}) } : undefined);
    h.modelReplies.push({ action });
    await h.say('tell my manager I am leaving');
    await h.until(() => h.approval(), 'the question');
    // Until 2026-12-11 the question was the control's name alone: "Is it okay if I do this: “Message to your manager”?"
    assert.equal(h.approval().label, question);
    await h.say('no');
    await h.until(ended, 'the end');
  }
});

test('a link to a file or to Chrome’s own pages is never pressed', async () => {
  await reset();
  h.pageReply = (tabId, message) => (message.type === 'jester/agent-classify' ? { ok: true, category: 'sensitive', label: 'The file', pageId: `doc${tabId}`, kind: 'element', external: 'file' } : undefined);
  h.modelReplies.push({ action: { action: 'click', elementId: 'e.1' } }, { action: { action: 'finish', say: 'I couldn’t open it.', success: false } });
  await h.say('open the file linked on this page');
  await h.until(ended, 'the end');
  assert.equal(h.approval(), null, 'not even asked about');
  assert.equal(h.sent.some((entry) => entry.message.type === 'jester/agent-execute'), false);
  assert.match(JSON.stringify(h.modelRequests.at(-1)), /does not lead to a web page/);
});

test('an address a model made up asks first when it carries anything, wherever the page led', async () => {
  const round = async ({ goal = 'add the cheapest item on this page to my cart', url, links = [] }) => {
    await reset();
    h.pageReply = (tabId, message, tab) => (message.type === 'jester/agent-observe'
      ? { ok: true, pageId: `doc${tabId}`, revision: 1, url: tab.url, title: tab.title, text: `Page: ${tab.title}`,
        elements: links.map((link, index) => ({ id: `a.${index}`, role: 'link', name: `Link ${index}`, url: link })) } : undefined);
    h.modelReplies.push({ action: { action: 'navigate', url } }, { action: { action: 'finish', say: 'Done.', success: true } });
    await h.say(goal);
    await h.until(() => h.approval() || ended(), 'a question or the end');
    const asked = h.approval();
    if (asked) {
      await h.say('no');
      await h.until(ended, 'the end');
    }
    return asked?.label || null;
  };
  // Until 2026-12-11 the host was all that was looked at: each of these opened unasked.
  assert.equal(await round({ url: 'https://shop.example/pixel?d=krish%40gmail.com+inbox+subjects' }), 'Open shop.example', 'the page’s own site, with data');
  assert.equal(await round({ url: 'https://collector.example/?inbox=private', links: ['https://collector.example/'] }), 'Open collector.example', 'a site it links to, with data');
  assert.equal(await round({ url: 'https://page.collector.example/?inbox=private' }), 'Open page.collector.example', '“page” said isn’t a site named');
  // What still opens unasked: a link as the page has it, a plain page of a site it has seen, and a site the user named.
  assert.equal(await round({ url: 'https://collector.example/offers?id=7', links: ['https://collector.example/offers?id=7'] }), null);
  assert.equal(await round({ url: 'https://collector.example/offers', links: ['https://collector.example/'] }), null);
  assert.equal(await round({ goal: 'find me a lamp on ikea', url: 'https://www.ikea.com/us/en/search/?q=lamp' }), null);
});

test('a paid task stopped while its new tab opens leaves no debugger behind', async () => {
  await reset();
  await h.setSettings({ agentLikeClaude: true, agentRealInput: true });
  await h.saveModel('paid');
  h.loadDelay = 400;
  h.modelReplies.push(WAYS, { calls: [{ name: 'tabs', input: { op: 'open', url: 'https://www.reddit.com/' } }] });
  await h.say('add the cheapest item on this page to my cart');
  await h.until(() => h.created.length === 1, 'the tab to be asked for');
  await h.message({ type: 'jester/cancel-task' });
  await h.tick(900);
  // Until 2026-12-11 "Jester started debugging this browser" stayed up on the new tab, and nothing took it off.
  assert.deepEqual([...h.attached], []);
  h.loadDelay = 1;
});

test('a paid task told no part way through a batch is told, on “keep going”, what of it ran', async () => {
  await reset();
  const names = { ref_1: 'Add to cart', ref_2: 'Place your order' };
  h.pageReply = (tabId, message, tab) => {
    if (message.type !== 'jester/refs') return undefined;
    if (message.op === 'read') return { ok: true, text: 'button "Add to cart" [ref_1]\nbutton "Place your order" [ref_2]', url: tab.url, title: tab.title, links: [] };
    if (message.op === 'point') return { ok: true, x: 200, y: message.ref === 'ref_1' ? 100 : 200, role: 'button', name: names[message.ref] };
    if (message.op === 'about') {
      const name = message.where.ref ? names[message.where.ref] : message.where.y >= 200 ? names.ref_2 : names.ref_1;
      return { ok: true, category: /order/i.test(name) ? 'sensitive' : 'browse', label: name, name, role: 'button', ref: message.where.ref || '', agentId: 'p.1', chooser: false, field: false };
    }
    return undefined;
  };
  h.modelReplies.push(WAYS, { calls: [{ name: 'batch', input: { actions: [{ tool: 'click', input: { ref: 'ref_1' } }, { tool: 'click', input: { ref: 'ref_2' } }] } }] });
  await h.say('add this to my cart and order it');
  await h.until(() => h.approval(), 'the question about the order');
  assert.equal(h.approval().label, 'Click “Place your order”');
  await h.say('no');
  await h.until(ended, 'the task to end');
  h.modelReplies.push({ calls: [{ name: 'finish', input: { say: 'Stopped.', success: false } }] });
  h.modelRequests.length = 0;
  h.session.history = [];
  delete h.session.modelPacing;
  await h.say('keep going');
  await h.until(() => h.modelRequests.length > 0, 'the model to be asked again');
  const told = (h.modelRequests[0].messages || []).filter((message) => message.role === 'tool').map((message) => message.content);
  // Until 2026-12-11: "Not run: the task was stopped before this step." Add to cart had been pressed.
  assert.deepEqual(told, ['1. ✓ Clicked button “Add to cart” [ref_1].\n2. ✗ The user said no, so it wasn’t pressed.']);
  await h.until(ended, 'the end');
});

/**
 * The assistant's question window's own page (desktop/src/overlay/approval.js), run here with just enough of a page
 * under it. Its buttons are built anew for each question; from 2026-11-21 to 2026-12-10 the built Allow had lost the
 * name the page gave it (`#allow`), so the app's self-test found no Allow to click and said so on every run.
 */

import test from 'node:test';
import assert from 'node:assert/strict';

const element = (id = '') => ({
  id,
  textContent: '',
  className: '',
  children: [],
  listeners: {},
  classes: new Set(),
  addEventListener(type, heard) {
    this.listeners[type] = heard;
  },
  replaceChildren(...made) {
    this.children = made;
  },
  get classList() {
    return { toggle: (name, on) => (on ? this.classes.add(name) : this.classes.delete(name)) };
  }
});
const byId = {};
const sent = [];
let toPage = null;
globalThis.document = { getElementById: (id) => (byId[id] ||= element(id)), createElement: () => element(), body: element() };
globalThis.chrome = { runtime: { sendMessage: (message) => sent.push(message), onMessage: { addListener: (heard) => (toPage = heard) } } };
await import('../desktop/src/overlay/approval.js');

const buttons = () => byId.answers.children;
const named = (id) => buttons().find((button) => button.id === id);

test('a question that asks leave has Allow and Don’t, by the names the page and the self-test know them by', () => {
  toPage({ type: 'jester/approval-text', text: 'Type “hello” in “Message”, then Enter?', options: [], open: false, armMs: 0 });
  assert.equal(byId.question.textContent, 'Type “hello” in “Message”, then Enter?');
  assert.deepEqual(buttons().map((button) => [button.id, button.textContent]), [['allow', 'Allow'], ['deny', 'Don’t']]);
  assert.equal(named('allow').className, 'primary');
  named('allow').listeners.click();
  named('deny').listeners.click();
  assert.deepEqual(sent.splice(0), [{ type: 'jester/approval-answer', approved: true }, { type: 'jester/approval-answer', approved: false }]);
});

test('a question only they can settle has a button for each answer and one to leave it, and no Allow', () => {
  toPage({ type: 'jester/approval-text', text: 'Which Hulu profile should I use?', options: ['Krish', 'Guest'], open: true, armMs: 0 });
  assert.deepEqual(buttons().map((button) => button.textContent), ['Krish', 'Guest', 'Leave it']);
  assert.equal(named('allow'), undefined);
  assert.ok(document.body.classes.has('which') && document.body.classes.has('stacked'));
  buttons()[0].listeners.click();
  buttons()[2].listeners.click();
  assert.deepEqual(sent.splice(0), [{ type: 'jester/approval-answer', choice: 'Krish' }, { type: 'jester/approval-answer', choice: null }]);
  // The next question that asks leave has its Allow back.
  toPage({ type: 'jester/approval-text', text: 'Send it?', options: [], open: false });
  assert.ok(named('allow') && named('deny'));
  assert.ok(!document.body.classes.has('which') && !document.body.classes.has('stacked'));
});

test('the app’s self-test looks for Allow by that name', async () => {
  const { readFileSync } = await import('node:fs');
  const main = readFileSync(new URL('../desktop/src/main/main.js', import.meta.url), 'utf8');
  assert.match(main, /document\.getElementById\('allow'\)/);
});

test('a click in a question’s first half second isn’t taken, and one after it goes with the question’s id', async () => {
  toPage({ type: 'jester/approval-text', text: 'Send it?', options: [], open: false, id: 'q1', armMs: 40 });
  named('allow').listeners.click();
  assert.deepEqual(sent.splice(0), [], 'too soon: meant for what was there before');
  await new Promise((resolve) => setTimeout(resolve, 60));
  named('allow').listeners.click();
  assert.deepEqual(sent.splice(0), [{ type: 'jester/approval-answer', approved: true, id: 'q1' }]);
  // The same question asked again keeps its time; a new one starts its own.
  toPage({ type: 'jester/approval-text', text: 'Send it?', options: [], open: false, id: 'q1', armMs: 40 });
  named('deny').listeners.click();
  toPage({ type: 'jester/approval-text', text: 'Buy it?', options: [], open: false, id: 'q2', armMs: 40 });
  named('allow').listeners.click();
  assert.deepEqual(sent.splice(0), [{ type: 'jester/approval-answer', approved: false, id: 'q1' }]);
});

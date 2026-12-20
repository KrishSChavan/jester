// A text's question shows the whole text (2026-12-19). The Mac asks "Send “…” to Mom" with every word that goes (up to
// 600: messages/index.js CONFIRM_WHOLE), but the server cut a Mac's question to 300 characters on its way to the
// phone's card (remote-hands.js hands-ask, work-cards.js askingQuestion, main.js showAsking), so a yes tapped on the
// phone sent words nobody there had seen. Other questions are still cut at 300.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { askingQuestion, TEXT_QUESTION_MOST } from '../desktop/src/main/work-cards.js';
import { createRemoteHands } from '../desktop/src/main/remote-hands.js';

const words = `${'All the words of a long text, every one of them seen before a yes. '.repeat(9)}The end`.slice(0, 600);
const label = `Send “${words}” to the group Friday night dinner plans`;

test('a text’s question keeps its whole text on the card; others are still cut at 300', () => {
  assert.ok(label.length > 600 && label.length < TEXT_QUESTION_MOST, 'the label is longer than 600 and fits the text limit');
  const shown = askingQuestion(label, { kind: 'text' });
  assert.ok(shown.includes(words), 'every word of the text is on the card');
  assert.ok(shown.endsWith('to the group Friday night dinner plans?'), 'and who it goes to');
  assert.equal(askingQuestion(label).length, 300, 'a question that isn’t a text’s is cut as before');
  assert.equal(askingQuestion(label, { kind: 'email' }).length, 300);
});

test('a Mac’s text question reaches the server whole; its other questions are cut at 300', () => {
  const asked = [];
  const hands = createRemoteHands({ onAsk: (said, chat, more) => asked.push({ said, more }) });
  const mac = { id: 1, device: { id: 'mac-text-question', name: 'Mac' }, send: () => undefined };
  hands.join(mac);
  hands.frame(mac, { t: 'hands-state', running: true, asking: true });
  hands.frame(mac, { t: 'hands-ask', label, kind: 'text', qid: 'q-text-1' });
  hands.frame(mac, { t: 'hands-ask', label, qid: 'q-other-1' });
  hands.leave(mac);
  assert.equal(asked.length, 2);
  assert.equal(asked[0].said, label, 'the text’s question, every word');
  assert.equal(asked[0].more?.kind, 'text');
  assert.equal(asked[1].said.length, 300, 'a question that isn’t a text’s is cut as before');
});

test('the server’s card keeps a text’s whole question (main.js showAsking)', async () => {
  const main = await readFile(new URL('../desktop/src/main/main.js', import.meta.url), 'utf8');
  assert.match(main, /slice\(0, asking\.kind === 'text' \? TEXT_QUESTION_MOST : 300\)/);
  const conversation = await readFile(new URL('../desktop/src/main/conversation.js', import.meta.url), 'utf8');
  assert.match(conversation, /askingQuestion\(label, more\)/);
});

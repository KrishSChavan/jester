// "Back to this device" on the banner for another device's chat: it goes, and doesn't come straight back offering
// the chat just left (the user, 2026-12-07: "Back to this device button does not go away when clicked").
import { test } from 'node:test';
import assert from 'node:assert/strict';

function element() {
  const listeners = {};
  return { hidden: false, textContent: '', addEventListener: (type, fn) => (listeners[type] = fn), click: () => listeners.click?.(), listeners };
}

test('back to this device hides the banner and does not re-offer the chat just left', async () => {
  const els = { others: element(), 'others-see': element(), 'others-text': element(), 'others-close': element() };
  globalThis.document = { getElementById: (id) => els[id] || null, documentElement: { classList: { contains: () => false } } };
  const others = [{ key: 'mac', chat: 'c1', name: 'MacBook Pro', running: false }];
  const sent = [];
  globalThis.chrome = { runtime: { sendMessage: async (message) => (sent.push(message), { ok: true, chat: { id: 'own', lines: [] }, others, viewing: null }) } };
  const { createOthers } = await import('../desktop/src/home/others.js');
  const shownChats = [];
  const banner = createOthers({ onChat: (chat) => shownChats.push(chat.id) });
  banner.draw({ others, viewing: { key: 'mac', name: 'MacBook Pro' } });
  assert.equal(els.others.hidden, false);
  assert.match(els['others-text'].textContent, /Back to this device/);
  const going = els['others-see'].listeners.click();
  assert.equal(els.others.hidden, true, 'gone as it is tapped');
  await going;
  assert.deepEqual(sent.at(-1), { type: 'jester/chats', op: 'view', key: '' });
  assert.deepEqual(shownChats, ['own']);
  assert.equal(els.others.hidden, true, 'and not back as “See current chat from” the chat just left');
  // That device starting a task is news again.
  banner.draw({ others: [{ ...others[0], running: true }], viewing: null });
  assert.equal(els.others.hidden, false);
  assert.match(els['others-text'].textContent, /See current chat from: MacBook Pro \(a task is running\)/);
});

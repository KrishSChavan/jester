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
  let banner;
  // The server's answer comes after a chats-live of its own, as it can: nothing is offered in between.
  const offered = [];
  globalThis.chrome = { runtime: { sendMessage: async (message) => {
    sent.push(message);
    banner.draw({ others: [...others, { key: 'tab', chat: 'c9', name: 'Chrome on a Mac', running: false }], viewing: null });
    offered.push(els.others.hidden);
    return { ok: true, chat: { id: 'own', lines: [] }, others: [...others, { key: 'tab', chat: 'c9', name: 'Chrome on a Mac', running: false }], viewing: null };
  } } };
  const { createOthers } = await import('../desktop/src/home/others.js');
  const shownChats = [];
  banner = createOthers({ onChat: (chat) => shownChats.push(chat.id) });
  banner.draw({ others, viewing: { key: 'mac', name: 'MacBook Pro' } });
  assert.equal(els.others.hidden, false);
  assert.match(els['others-text'].textContent, /Back to this device/);
  const going = els['others-see'].listeners.click();
  assert.equal(els.others.hidden, true, 'gone as it is tapped');
  await going;
  assert.deepEqual(sent.at(-1), { type: 'jester/chats', op: 'view', key: '' });
  assert.deepEqual(shownChats, ['own']);
  assert.equal(els.others.hidden, true, 'and not back as “See current chat from” the chat just left');
  assert.deepEqual(offered, [true], 'nor any other device’s while it goes back');
  // A task in the chat just left isn't put up again either (the user, 2026-12-07: after "Back", "a pill pops up").
  banner.draw({ others: [{ ...others[0], running: true }], viewing: null });
  assert.equal(els.others.hidden, true);
  // A new chat on that device, with a task in it, is news again.
  banner.draw({ others: [{ ...others[0], chat: 'c2', running: true }], viewing: null });
  assert.equal(els.others.hidden, false);
  assert.match(els['others-text'].textContent, /See current chat from: MacBook Pro \(a task is running\)/);
});

test('one chat across devices: the shared chat is every device’s own, so no page is told it shows another’s', async () => {
  const { readFile } = await import('node:fs/promises');
  const main = await readFile(new URL('../desktop/src/main/main.js', import.meta.url), 'utf8');
  assert.match(main, /const ONE_CHAT = true;/);
  assert.match(main, /const home = ONE_CHAT \? 'local' : own;\n\s*return \{ others, viewing: showing === home \? null :/);
});

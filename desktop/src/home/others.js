/**
 * His website, with a chat per device: the banner on his screen for a chat going on somewhere else (the user,
 * 2026-11-18: "a little banner that I can close that allows me to 'see current chat from:' and then the device",
 * one with a running task first, which main.js puts first).
 *
 * Tapped, this device shows that chat instead, live, and what's typed here goes into it; the banner then says whose
 * it is and takes it back to this device's own. Closed, it stays away until that device starts another chat, or a
 * task there begins.
 */

import { dismiss, onPhone, toast } from './toasts.js';

const $ = (id) => document.getElementById(id);

/** What the banner says and does, from what the server says is going on: null for none. */
export function bannerFor({ others = [], viewing = null } = {}, dismissed = new Set()) {
  if (viewing) return { text: `Showing the chat from ${viewing.name}`, action: 'Back to this device', key: '' };
  const other = others.find((chat) => !dismissed.has(`${chat.chat}|${chat.running ? 'task' : ''}`));
  if (!other) return null;
  return { text: `See current chat from: ${other.name}${other.running ? ' (a task is running)' : ''}`, action: '', key: other.key, mark: `${other.chat}|${other.running ? 'task' : ''}` };
}

/** @param {{onChat:(chat:object) => void}} options  the chat to show instead, once the server's switched */
export function createOthers({ onChat }) {
  const dismissed = new Set();
  let state = {};
  let shown = null;
  /** On a phone, the note last put up for another device's chat (which mark), so it isn't put up again each time. */
  let noted = '';
  /** Going back to this device's own chat, the server not yet answered: its other chats aren't offered meanwhile. */
  let returning = false;

  function draw(next = state) {
    state = { others: Array.isArray(next.others) ? next.others : [], viewing: next.viewing || null };
    shown = bannerFor(state, dismissed);
    // On its way back to this device's own (see): nothing else is offered while that's being done, there or here.
    if (returning && !shown?.action) {
      $('others').hidden = true;
      return;
    }
    // On a phone, another device's chat is news, not a place: a note at the top (toasts.js) with "See it", rather
    // than a banner. Showing it here is a place, and keeps its banner, the way back to this device's own.
    if (onPhone() && shown && !shown.action) {
      $('others').hidden = true;
      // On its way back to this device's own (see): nothing's offered while that's being done.
      if (returning || noted === shown.mark) return;
      noted = shown.mark;
      toast({ id: 'others', type: 'info', title: shown.text, ms: 12000, button: { title: 'See it', onClick: see }, secondary: { title: 'Not now', onClick: close } });
      return;
    }
    // Its note put away (showing another's chat, or none to offer); what it was of stays noted, so coming back to
    // this device's own doesn't put the same one up again.
    if (noted) dismiss('others');
    $('others').hidden = !shown;
    if (!shown) return;
    $('others-text').textContent = shown.action ? `${shown.text} · ${shown.action}` : shown.text;
    // Its own chat can't be closed away from: only gone back to.
    $('others-close').hidden = !!shown.action;
  }

  async function see() {
    if (!shown) return;
    // Back to this device's own: the chat just left is put away with it, the way closing its banner would, so the
    // banner doesn't come straight back as "See current chat from" that same chat (the user, 2026-12-07: "Back to
    // this device button does not go away when clicked"). It's offered again when that device starts another chat,
    // or a task there begins. And it goes as it's tapped, not once the server has answered.
    const back = !!shown.action;
    const leaving = back ? state.viewing?.key || '' : '';
    if (back) {
      $('others').hidden = true;
      returning = true;
    }
    const reply = await chrome.runtime.sendMessage({ type: 'jester/chats', op: 'view', key: shown.key }).catch(() => null);
    returning = false;
    if (!reply?.ok) {
      draw();
      return;
    }
    // Back to this device's own is done with the others for now (the user, 2026-12-07: after "Back to this device",
    // "a pill pops up"): every chat going on elsewhere is put away as it stands, the one just left whether or not a
    // task's running in it. A new chat on one of them, or a task begun there, is news again.
    if (back)
      for (const chat of Array.isArray(reply.others) ? reply.others : []) {
        dismissed.add(`${chat.chat}|${chat.running ? 'task' : ''}`);
        if (chat.key === leaving) dismissed.add(`${chat.chat}|task`).add(`${chat.chat}|`);
      }
    onChat(reply.chat, reply);
    draw(reply);
  }
  function close() {
    if (shown?.mark) dismissed.add(shown.mark);
    draw();
  }
  $('others-see')?.addEventListener('click', see);
  $('others-close')?.addEventListener('click', close);

  return { draw };
}

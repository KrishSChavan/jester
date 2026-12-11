/**
 * Settings › Messages (main/messages/index.js): the switch, what macOS allows (Full Disk Access, Contacts,
 * Automation of Messages), a test, how he tells of texts, and who's muted. On a Mac only: his website has no Messages
 * of its own, and a Mac in the cloud keeps these settings itself. In the Mac's own window, his website's Settings lists
 * Messages all the same, and it opens the Mac's page there (places.js MAC_PAGES).
 *
 * What the page is told (main.js messagesState): what's on and what's allowed, and the muted list by name. Never a
 * message, and never a code.
 */

import { messagesSummary } from './places.js';

const $ = (id) => document.getElementById(id);
const ask = (message) => chrome.runtime.sendMessage({ type: 'jester/messages', ...message }).catch(() => null);

/** A permission's line, as it stands. */
const ALLOWED = {
  fda: { granted: 'Allowed: he can read Messages.', 'no-access': 'Not allowed yet. In System Settings › Privacy & Security › Full Disk Access, press +, choose Jester, and switch it on. He notices within a minute; if not, quit and reopen him.', missing: 'There’s no Messages history on this Mac: open Messages and sign in first.', unreadable: 'Messages’ history couldn’t be read.', unknown: 'Looked at once Messages is turned on.' },
  contacts: { allowed: 'Allowed: texts come with names.', 'not-determined': 'Not asked yet: Allow… puts macOS’s question up.', denied: 'Not allowed: switch Jester on in System Settings › Privacy & Security › Contacts.', restricted: 'Not allowed on this Mac.', unavailable: 'Jester’s Contacts module isn’t built here (npm run messages).' },
  automation: { granted: 'Allowed: he can send texts through Messages.', denied: 'Not allowed: switch Messages on under Jester in System Settings › Privacy & Security › Automation.', 'not-determined': 'Not asked yet: macOS asks the first time he sends one, or press Allow….', 'not-running': 'Checked once Messages is open; macOS asks the first time he sends one.', unknown: 'Checked the first time he sends one, or press Allow….' }
};

/**
 * @param {{save:(patch:object) => Promise<void>}} deps  save: Settings' own (settings.js)
 */
export function createMessagesPage({ save }) {
  let state = null;
  let settings = null;

  /** Draws the page and its line in Settings' list: `state` main.js's (desktop.messages), `values` the settings. */
  function draw(next, values, { aside = () => undefined } = {}) {
    if (next !== undefined) state = next;
    if (values) settings = values;
    // His website in the Mac's own window: its line is the Mac's, drawn from what the Mac says (home.js, places.js).
    if (globalThis.jesterWeb?.macWindow) return;
    const supported = !!state && state.supported !== false;
    $('go-messages').hidden = !supported;
    if (!supported || !settings) return;
    const on = settings.messagesEnabled === true;
    $('messagesEnabled').checked = on;
    $('messagesAnnounce').checked = settings.messagesAnnounce !== false;
    $('messagesReadFull').checked = settings.messagesRead !== 'sender';
    $('messagesCodes').checked = settings.messagesCodes !== false;
    $('messagesCodesAuto').checked = settings.messagesCodesAuto !== false;
    $('messagesFilterSpam').checked = settings.messagesFilterSpam !== false;
    $('messagesUnknown').checked = settings.messagesUnknown === true;
    $('messagesConfirm').checked = settings.messagesConfirm !== false;
    $('messagesDnd').checked = settings.messagesDnd !== false;
    $('messagesAi').checked = settings.messagesAi === true;
    $('messagesReadFull').disabled = !$('messagesAnnounce').checked;
    $('messages-options').hidden = !on;
    $('messages-access').hidden = !on;
    $('messages-mutes').hidden = !on;
    const access = state.access || 'unknown';
    const reading = on && access === 'granted';
    $('messages-status').textContent = !on
      ? 'Off. Turned on, he reads Messages here; nothing from before is said.'
      : reading
        ? state.watching === 'events'
          ? 'On: new texts are noticed as they arrive.'
          : 'On: new texts are looked for every few seconds.'
        : access === 'no-access'
          ? 'On, but macOS hasn’t given him Full Disk Access yet (below). He can still send texts.'
          : access === 'missing'
            ? 'On, but there’s no Messages history on this Mac.'
            : 'On: starting…';
    $('messages-fda').textContent = ALLOWED.fda[access] || ALLOWED.fda.unknown;
    $('messages-fda-open').hidden = access === 'granted';
    const people = state.contacts || 'unavailable';
    $('messages-contacts').textContent = ALLOWED.contacts[people] || ALLOWED.contacts.unavailable;
    $('messages-contacts-ask').hidden = people !== 'not-determined';
    $('messages-contacts-open').hidden = !['denied', 'restricted'].includes(people);
    const sending = state.automation || 'unknown';
    $('messages-automation').textContent = ALLOWED.automation[sending] || ALLOWED.automation.unknown;
    $('messages-automation-ask').hidden = sending === 'granted' || sending === 'denied';
    $('messages-automation-open').hidden = sending !== 'denied';
    $('messages-focus').textContent = `While Do Not Disturb or another Focus is on (on this Mac, or shared from your iPhone), texts aren’t said.${state.focus === true ? ' A Focus is on now.' : state.focus === null && reading ? ' (Whether one is on can’t be read here.)' : ''}`;
    const muted = Array.isArray(state.muted) ? state.muted : [];
    $('messages-muted-none').hidden = muted.length > 0;
    const list = $('messages-muted-list');
    list.replaceChildren(
      ...muted.map((one) => {
        const row = document.createElement('div');
        row.className = 'row';
        const words = document.createElement('span');
        const name = document.createElement('strong');
        name.textContent = one.name || 'Someone';
        const kind = document.createElement('small');
        kind.textContent = one.kind === 'chat' ? 'A group' : 'A person';
        words.append(name, kind);
        const buttons = document.createElement('span');
        buttons.className = 'buttons';
        const unmute = document.createElement('button');
        unmute.type = 'button';
        unmute.textContent = 'Unmute';
        // Unmuted, they're one who can be muted again.
        unmute.addEventListener('click', () => Promise.resolve(ask({ op: 'unmute', key: one.key })).then(() => readChats()).catch(() => undefined));
        buttons.append(unmute);
        row.append(words, buttons);
        return row;
      })
    );
    const line = messagesSummary(state, settings);
    aside('sum-messages', line.text, line.tone);
  }

  /** The conversations of late, for the mute list: by name only. */
  async function readChats() {
    const reply = await ask({ op: 'chats' });
    const pick = $('messages-mute-pick');
    const muted = new Set((state?.muted || []).map((one) => one.key));
    const chats = (reply?.chats || []).filter((one) => !muted.has(one.key));
    pick.replaceChildren(
      ...chats.map((one) => {
        const option = document.createElement('option');
        option.value = one.key;
        option.textContent = one.name;
        option.dataset.kind = one.kind;
        return option;
      })
    );
    $('messages-mute').disabled = !chats.length;
  }

  for (const id of ['messagesEnabled', 'messagesAnnounce', 'messagesCodes', 'messagesCodesAuto', 'messagesFilterSpam', 'messagesUnknown', 'messagesConfirm', 'messagesDnd', 'messagesAi']) {
    $(id).addEventListener('change', (event) => save({ [id]: event.target.checked }));
  }
  $('messagesReadFull').addEventListener('change', (event) => save({ messagesRead: event.target.checked ? 'full' : 'sender' }));
  $('messages-fda-open').addEventListener('click', () => ask({ op: 'open', pane: 'fullDisk' }));
  $('messages-contacts-ask').addEventListener('click', () => ask({ op: 'ask', what: 'contacts' }));
  $('messages-contacts-open').addEventListener('click', () => ask({ op: 'open', pane: 'contacts' }));
  $('messages-automation-ask').addEventListener('click', () => ask({ op: 'ask', what: 'automation' }));
  $('messages-automation-open').addEventListener('click', () => ask({ op: 'open', pane: 'automation' }));
  $('messages-test').addEventListener('click', async () => {
    $('messages-test').disabled = true;
    $('messages-test-result').textContent = 'Testing…';
    const reply = await ask({ op: 'test' });
    $('messages-test').disabled = false;
    $('messages-test-result').textContent = (reply?.lines || ['The test didn’t answer.']).join(' ');
    readChats();
  });
  $('messages-mute').addEventListener('click', async () => {
    const option = $('messages-mute-pick').selectedOptions[0];
    if (!option) return;
    await ask({ op: 'mute', key: option.value, name: option.textContent, kind: option.dataset.kind });
    readChats();
  });
  // The mute list is read when the page is shown, however it was come to (settings.js `showing`). Until 2026-12-10
  // it was read on a click of its line in Settings, and the page opened any other way (from his website's Settings
  // in the Mac's window, which opens this page directly) had nobody to mute: an empty list, and a button that did
  // nothing.
  return { draw, shown: () => readChats().catch(() => undefined) };
}

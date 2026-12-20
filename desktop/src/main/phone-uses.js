/**
 * What his iPhone app does with the phone's own features (the user, 2026-12-18: "flashlight + brightness; open apps +
 * run Shortcuts; contacts + text/call drafts; music + Apple Reminders/Calendar"), as his brain asks for them (mcp/tools.js
 * use_phone) and his server carries them to the phone being talked to (phone-hands.js use). The app does each with
 * Apple's own frameworks (Phone/PhoneUse.swift) and answers in plain words ({ok, text, data?}).
 *
 * Nothing here sends or calls: a text is Apple's message sheet filled in, and the user's own Send tap is the yes; a call
 * is iOS's own "Call …?". Pure: names and words only, shared by the tool, the routing and the phone's cards.
 */

/** The ops, as the tool's enum has them and the app lists those it can do (`uses` in jester/phone-hands). */
export const PHONE_USES = Object.freeze(['flashlight', 'brightness', 'open_app', 'shortcut', 'contact', 'text_draft', 'call_draft', 'music', 'reminder', 'event']);

/** music's actions, and the two for Reminders and Calendar. */
export const MUSIC_ACTIONS = Object.freeze(['play', 'pause', 'next', 'previous', 'now']);
export const LIST_ACTIONS = Object.freeze(['add', 'list']);

/**
 * How long the server waits for the phone's answer. A draft waits on the user (the sheet's Send or Cancel, iOS's Call);
 * the first contact, reminder, calendar or music use waits on iOS's permission question too.
 */
export const USE_MS = Object.freeze({ flashlight: 15_000, brightness: 15_000, open_app: 20_000, shortcut: 30_000, contact: 60_000, text_draft: 180_000, call_draft: 90_000, music: 60_000, reminder: 60_000, event: 60_000 });

/**
 * Ops whose answer may hold other people's words (a contact's name, an invitation's title): information only, done or
 * not. A draft's names who it went to, or the contacts that matched when it couldn't tell which, from Contacts.
 */
export const UNTRUSTED_USES = new Set(['contact', 'text_draft', 'call_draft', 'reminder', 'event', 'music']);

/** Ops that act on the phone this moment, so "at 7" or "in ten minutes" can't be kept for them (tools.js timedWords). */
export const NOW_USES = new Set(['flashlight', 'brightness', 'open_app', 'shortcut', 'music']);

const plain = (value, most) => String(value ?? '').replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2060-\u2069\ufeff]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, most);

/**
 * What's sent to the phone for a call: only the fields its op reads, each plain and short. `level` a whole number
 * 0–100; `action` one its op knows. The app checks them again.
 * @returns {{op:string, args:object}|null}  null for an op it doesn't know
 */
export function useArgs(input = {}) {
  const op = String(input?.op ?? '');
  if (!PHONE_USES.includes(op)) return null;
  const args = {};
  const put = (key, most) => {
    const value = plain(input[key], most);
    if (value) args[key] = value;
  };
  const level = Number(input.level);
  switch (op) {
    case 'flashlight':
    case 'brightness':
      if (input.level !== undefined && input.level !== null && input.level !== '' && Number.isFinite(level)) args.level = Math.max(0, Math.min(100, Math.round(level)));
      break;
    case 'open_app':
      put('name', 60);
      break;
    case 'shortcut':
      put('name', 100);
      put('text', 2000);
      break;
    case 'contact':
      put('name', 120);
      break;
    case 'text_draft':
      put('to', 120);
      put('text', 2000);
      break;
    case 'call_draft':
      put('to', 120);
      break;
    case 'music':
      if (MUSIC_ACTIONS.includes(input.action)) args.action = input.action;
      put('name', 200);
      break;
    case 'reminder':
    case 'event':
      args.action = LIST_ACTIONS.includes(input.action) ? input.action : plain(input.text, 10) ? 'add' : 'list';
      put('text', 300);
      put('at', 40);
      if (op === 'event') put('until', 40);
      put('list', 60);
      break;
    default:
      break;
  }
  return { op, args };
}

/** What a use_phone call is, in a few words: "Flashlight off", "Open Spotify", "Text to Mom". For the phone's cards. */
export function useLabel(input = {}) {
  const name = plain(input?.name, 40);
  const to = plain(input?.to, 40);
  const level = Number(input?.level);
  const leveled = input?.level !== undefined && input?.level !== null && input?.level !== '' && Number.isFinite(level);
  switch (input?.op) {
    case 'flashlight': return leveled ? (level <= 0 ? 'Flashlight off' : level >= 100 ? 'Flashlight on' : `Flashlight ${Math.round(level)}%`) : 'Flashlight';
    case 'brightness': return leveled ? `iPhone brightness ${Math.round(level)}%` : 'iPhone brightness';
    case 'open_app': return name ? `Open ${name}` : 'Open an app';
    case 'shortcut': return name ? `Shortcut: ${name}` : 'A Shortcut';
    case 'contact': return 'Your iPhone’s contacts';
    case 'text_draft': return to ? `Text to ${to}, for you to send` : 'A text, for you to send';
    case 'call_draft': return to ? `Call ${to}` : 'A call';
    case 'music': return name ? `Play ${name}` : input?.action === 'now' ? 'What’s playing' : input?.action ? `Music: ${input.action}` : 'Music';
    case 'reminder': return input?.action === 'list' || (!input?.action && !plain(input?.text, 10)) ? 'Your Reminders' : 'A reminder in Reminders';
    case 'event': return input?.action === 'list' || (!input?.action && !plain(input?.text, 10)) ? 'Your Calendar' : 'An event in Calendar';
    default: return 'On your iPhone';
  }
}

/** What he's doing on the phone, while it works: "Opening Spotify on your iPhone". */
export function useWork(input = {}) {
  const name = plain(input?.name, 40);
  const to = plain(input?.to, 40);
  switch (input?.op) {
    case 'flashlight': return 'Working the flashlight';
    case 'brightness': return 'Changing your iPhone’s brightness';
    case 'open_app': return name ? `Opening ${name} on your iPhone` : 'Opening an app on your iPhone';
    case 'shortcut': return name ? `Running ${name}` : 'Running a Shortcut';
    case 'contact': return 'Looking in your iPhone’s contacts';
    case 'text_draft': return to ? `Writing a text to ${to}` : 'Writing a text';
    case 'call_draft': return to ? `Getting a call to ${to} ready` : 'Getting a call ready';
    case 'music': return name ? `Playing ${name}` : 'Working the music';
    case 'reminder': return 'In your Reminders';
    case 'event': return 'In your Calendar';
    default: return 'On your iPhone';
  }
}

/** The ops in a sentence, for his abilities ("work the flashlight, open apps, …"). */
const SAID = {
  flashlight: 'turn the flashlight on or off',
  brightness: 'set the screen’s brightness',
  open_app: 'open an app',
  shortcut: 'run one of their Shortcuts',
  contact: 'look someone up in its Contacts',
  text_draft: 'write a text for them to send with their own Send tap',
  call_draft: 'start a call for them to confirm',
  music: 'play, pause or skip music, or play something from their library',
  reminder: 'add to or read their Apple Reminders',
  event: 'add to or read their Apple Calendar'
};
export function usesSaid(ops = []) {
  const said = PHONE_USES.filter((op) => ops.includes(op)).map((op) => SAID[op]);
  return said.length < 2 ? said.join('') : `${said.slice(0, -1).join(', ')} and ${said.at(-1)}`;
}

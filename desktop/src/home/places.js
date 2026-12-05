/**
 * Where Settings' pages live while a Mac is linked to his server: one Settings, the same from the menu bar as in his
 * window (the user, 2026-12-05: "the settings window from the menu bar is different than the settings window from the
 * inside of jester ... fix that to be the same now and for future updates").
 *
 * Linked, Settings is his website's (in the Mac's window, from the menu bar too: windows.js). Its pages are the
 * server's, but for those that are the Mac's own (MAC_PAGES) and the Mac's rows of pages that are partly its own
 * (MAC_PARTS: their rows marked .computer-only in home.html). Those open the Mac's own page in the website's place,
 * and back is the website's again. The values are one set too: settings-sync.js. No DOM here: main.js and windows.js
 * use this as well.
 */

/** Settings' pages that are the Mac's own, whole. */
export const MAC_PAGES = Object.freeze(['settings/permissions', 'settings/watch', 'settings/gestures', 'settings/chrome', 'settings/messages', 'settings/activity']);

/**
 * Pages of his website that are partly the Mac's: its rows of them (.computer-only), and Getting started's steps for
 * the Mac, open on the Mac. Jester in the cloud's are signing this Mac in again and Stop, which unlinks it.
 */
export const MAC_PARTS = Object.freeze(['settings/general', 'settings/assistant', 'settings/cloud', 'setup']);

/** A screen of the Mac's, as the website's address asks for it (`mac/settings/messages`), or null. */
export function macScreenOf(asked) {
  const name = String(asked || '').replace(/^#/, '');
  if (!name.startsWith('mac/')) return null;
  const screen = name.slice(4);
  return MAC_PAGES.includes(screen) || MAC_PARTS.includes(screen) ? screen : null;
}

/** Settings › Messages' line in the list (messages-page.js), from main.js's messagesState and the settings. */
export function messagesSummary(state, settings) {
  if (!state || state.supported === false) return { shown: false, text: '', tone: '' };
  const on = settings?.messagesEnabled === true;
  const access = state.access || 'unknown';
  const people = state.contacts || 'unavailable';
  const reading = on && access === 'granted';
  return {
    shown: true,
    text: !on ? 'Off' : reading ? (people === 'allowed' ? 'On' : 'On, no names') : access === 'no-access' ? 'Needs Full Disk Access' : 'On',
    tone: on && (access === 'no-access' || people === 'denied') ? 'warn' : ''
  };
}

/**
 * How the Mac's own pages stand, for their lines in Settings' list: drawn the same in the Mac's window (settings.js)
 * and in his website's there (sent by main.js, drawn by home.js). Keyed by screen; a part's by its page.
 * @param {{settings:object, desktop:object, platform?:string}} now
 * @returns {Record<string, {shown:boolean, text:string, tone:string}>}
 */
export function macSummaries({ settings = {}, desktop = {}, platform = desktop?.platform || 'darwin' } = {}) {
  const missing = (desktop?.permissions || []).filter((item) => (desktop?.missing || []).includes(item.id));
  const watch = desktop?.watch || {};
  const line = (text, tone = '', shown = true) => ({ shown, text, tone });
  return {
    'settings/permissions': line(missing.length ? `${missing.length} needed` : desktop?.permissions?.length ? 'All set' : '', missing.length ? 'warn' : ''),
    // Only on a Mac: there's no Apple Watch to steer with on Windows.
    'settings/watch': line(settings.watchEnabled && watch.paired ? 'Steering' : watch.paired ? 'Paired' : '', '', platform === 'darwin'),
    'settings/gestures': line(settings.windowedBindingsEnabled ? 'Two sets' : ''),
    'settings/chrome': line(desktop?.chrome?.linked ? 'Linked' : 'Not linked'),
    'settings/messages': messagesSummary(desktop?.messages, settings),
    'settings/activity': line(''),
    'settings/general': line(!settings.enabled ? 'Off' : [settings.gesturesEnabled === false ? 'Gestures off' : 'Gestures on', settings.pointerEnabled ? 'cursor on' : ''].filter(Boolean).join(', ')),
    'settings/assistant': line(settings.voiceTraining ? 'Training mode on' : ''),
    'settings/cloud': line(desktop?.cloud?.refused ? 'Sign in again' : '', desktop?.cloud?.refused ? 'warn' : ''),
    setup: line((desktop?.missing || []).length ? 'Something to set up' : '', (desktop?.missing || []).length ? 'warn' : '')
  };
}

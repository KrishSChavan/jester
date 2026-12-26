/**
 * The computer's own settings, changed and read directly: no app opened, nothing on the screen touched.
 *
 * The user, 2026-12-05, from their phone: "turn down the brightness on my Mac". The Mac was plugged in and awake
 * with the screen saver up. The only way he had was a task for the screen: Claude Sonnet clicked at System Settings
 * for five steps and ten model calls, it never came to the front, and he said the brightness "wouldn't respond".
 * Here each setting is a call the system answers in a fraction of a second, screen saver or not:
 *
 *   brightness    0–100, up/down (by 10 unless said), or read     the screen's own backlight (DisplayServices)
 *   volume        0–100, up/down, or read                         the output volume
 *   mute          on/off/toggle, or read
 *   dark_mode     on/off/toggle, or read
 *   night_shift   on/off (macOS can't be asked which it is)
 *   screen        off (to sleep now) / on (woken)
 *   screen_saver  on (started) / off (stopped)
 *   lock          locks the screen now
 *   battery       read: how much is left, and whether it's charging
 *
 * A request is {setting, to?, by?}: `to` a number, 'up', 'down', 'on', 'off' or 'toggle', or left out to read it.
 * What comes back is {ok, text}, the text short enough to be said as it is ("Brightness 10%").
 *
 * macOS: osascript (JavaScript for Automation, whose bridge reaches the system's own frameworks), pmset, killall.
 * DisplayServices, CoreBrightness, SkyLight and login are private frameworks: what they don't have any more is said
 * as such, and dark mode falls back to System Events (which macOS asks the user about once). Measured on the user's
 * MacBook (2026-12-05): brightness read and set in ~0.2 s, the screen lock and screen saver read in ~0.1 s.
 * Windows: PowerShell (WMI) and the registry, never run on a real PC yet; what it has no way to do is said so.
 */

import { numberFrom } from './voice-commands.js';

export const SETTING_NAMES = Object.freeze(['brightness', 'volume', 'mute', 'dark_mode', 'night_shift', 'screen', 'screen_saver', 'lock', 'battery']);
/** How far up or down "up" and "down" go when no amount is said, in points of 100. */
export const STEP = 10;
const RUN_MS = 8000;
/** System Events may be waiting on macOS's question to the user: not for longer than this. */
const ASKED_MS = 15000;

const LEVELED = new Set(['brightness', 'volume']);
const SWITCHED = new Set(['mute', 'dark_mode', 'night_shift', 'screen', 'screen_saver']);
const SAID = { brightness: 'Brightness', volume: 'Volume', mute: 'Sound', dark_mode: 'Dark mode', night_shift: 'Night Shift', screen: 'The screen', screen_saver: 'The screen saver', lock: 'The screen lock', battery: 'Battery' };

const UPS = new Set(['up', 'raise', 'increase', 'higher', 'more', 'brighter', 'louder', 'brighten', 'boost']);
const DOWNS = new Set(['down', 'lower', 'decrease', 'less', 'dim', 'dimmer', 'darker', 'quieter', 'softer', 'reduce']);
const HIGHEST = new Set(['max', 'maximum', 'full', 'highest', 'brightest', 'loudest', 'all the way up']);
const LOWEST = new Set(['min', 'minimum', 'lowest', 'dimmest', 'quietest', 'all the way down']);
const ONS = new Set(['on', 'true', 'yes', 'enable', 'enabled', 'start', 'activate', 'dark', 'wake', 'mute', 'muted']);
const OFFS = new Set(['off', 'false', 'no', 'disable', 'disabled', 'stop', 'end', 'deactivate', 'light', 'sleep', 'unmute', 'unmuted']);
const READS = new Set(['', 'read', 'status', 'check', 'get', 'what', 'current', 'level', 'now', '?']);

/**
 * A request as a model or a voice command gave it, made plain: `to` a number from 0 to 100, 'up', 'down', 'on',
 * 'off', 'toggle' or '' (read it), with `by` for how far up or down. Null with why, when it can't be one.
 * @param {{setting?:string, to?:any, by?:any}} asked
 * @returns {{setting:string, to:number|string, by?:number}|{why:string}}
 */
export function requestOf(asked) {
  const setting = String(asked?.setting ?? '').trim().toLowerCase().replace(/[\s-]+/g, '_');
  if (!SETTING_NAMES.includes(setting)) return { why: `There’s no setting called “${String(asked?.setting ?? '').slice(0, 40)}”: it’s one of ${SETTING_NAMES.join(', ')}.` };
  const raw = asked?.to;
  const word = typeof raw === 'number' ? '' : String(raw ?? '').trim().toLowerCase().replace(/[.!]+$/, '').replace(/\s*(?:%|percent|per cent)$/, '');
  const by = Number.isFinite(Number(asked?.by)) && asked?.by !== null && asked?.by !== '' ? Math.abs(Number(asked.by)) : undefined;
  const level = typeof raw === 'number' ? raw : /^\d+(?:\.\d+)?$/.test(word) ? Number(word) : numberFrom(word);
  // Only the external screen, when that's the one they named.
  const screen = asked?.screen === 'monitor' ? { screen: 'monitor' } : {};
  if (setting === 'lock') return { setting, to: 'on' };
  if (setting === 'battery') return { setting, to: '' };
  if (LEVELED.has(setting)) {
    // "-20" or "+10" is how far, never a level: numberFrom would read "-20" as 20 (2026-12-05 review).
    const signed = typeof raw === 'number' ? (raw < 0 ? raw : null) : /^[-+]\s*\d/.test(word) ? Number(word.replace(/\s+/g, '')) : null;
    if (signed !== null && Number.isFinite(signed)) return signed === 0 ? { why: `${SAID[setting]} wasn’t changed by nothing.` } : { setting, to: signed < 0 ? 'down' : 'up', by: Math.min(100, Math.abs(signed)), ...screen };
    if (word && HIGHEST.has(word)) return { setting, to: 100, ...screen };
    if (word && LOWEST.has(word)) return { setting, to: 0, ...screen };
    if (UPS.has(word) || DOWNS.has(word)) return { setting, to: UPS.has(word) ? 'up' : 'down', ...(by ? { by: Math.min(100, by) } : {}), ...screen };
    // An amount with no way: down when it's below nothing, else asked for. Measured 2026-12-05: Claude Haiku sent
    // {by: 30} alone for "way too bright", and a read was taken for a change it then claimed.
    if (READS.has(word) && typeof raw !== 'number' && by) {
      if (Number(asked.by) < 0) return { setting, to: 'down', by: Math.min(100, by), ...screen };
      return { why: `Say which way with "by": "to" is "up" or "down".` };
    }
    if (READS.has(word) && typeof raw !== 'number') return { setting, to: '', ...screen };
    if (level !== null && Number.isFinite(level)) {
      // 0.4 from a model that thinks in fractions is 40: no level is under one point.
      const points = level > 0 && level < 1 ? level * 100 : level;
      if (points < 0 || points > 100) return { why: `${SAID[setting]} goes from 0 to 100.` };
      return { setting, to: Math.round(points), ...screen };
    }
    return { why: `${SAID[setting]} takes a level from 0 to 100, up or down.` };
  }
  if (word === 'toggle' || word === 'switch') return { setting, to: 'toggle' };
  if (READS.has(word)) return { setting, to: '' };
  if (ONS.has(word)) return { setting, to: 'on' };
  if (OFFS.has(word)) return { setting, to: 'off' };
  return { why: `${SAID[setting]} is on or off.` };
}

const percent = (fraction) => Math.round(Math.max(0, Math.min(1, fraction)) * 100);

/**
 * The screen's brightness, read or set, on every display whose backlight the system works itself (the laptop's own,
 * an Apple display): argv 'read', 'set <0–1>' or 'by <−1–1>', then 'external' for only the screens plugged in.
 * Screens it can't reach are counted, not changed.
 */
export const MAC_BRIGHTNESS = `ObjC.import('Foundation'); ObjC.import('AppKit'); ObjC.import('CoreGraphics');
function run(argv) {
  if (!$.NSBundle.bundleWithPath('/System/Library/PrivateFrameworks/DisplayServices.framework').load) return JSON.stringify({ missing: true });
  ObjC.bindFunction('DisplayServicesGetBrightness', ['int', ['unsigned int', 'void *']]);
  ObjC.bindFunction('DisplayServicesSetBrightness', ['int', ['unsigned int', 'float']]);
  ObjC.bindFunction('DisplayServicesCanChangeBrightness', ['bool', ['unsigned int']]);
  const ids = [];
  const screens = $.NSScreen.screens;
  for (let i = 0; i < screens.count; i++) ids.push(ObjC.unwrap(screens.objectAtIndex(i).deviceDescription.objectForKey('NSScreenNumber')));
  // Asleep or shut, a display may not be listed as a screen: the main one, and the laptop's (1 on Apple silicon).
  for (const id of [$.CGMainDisplayID(), 1]) if (!ids.includes(id)) ids.push(id);
  const how = argv[0] || 'read';
  const amount = Number(argv[1]);
  const external = argv[2] === 'external';
  const shown = [];
  let others = 0;
  for (const id of ids) {
    if (external && $.CGDisplayIsBuiltin(id)) continue;
    if (!$.DisplayServicesCanChangeBrightness(id)) { if (screens.count && ids.indexOf(id) < screens.count) others++; continue; }
    const level = Ref('float');
    if ($.DisplayServicesGetBrightness(id, level) !== 0) continue;
    let now = level[0];
    if (how === 'set' || how === 'by') {
      const want = Math.max(0, Math.min(1, how === 'set' ? amount : now + amount));
      if ($.DisplayServicesSetBrightness(id, want) !== 0) return JSON.stringify({ refused: true });
      const after = Ref('float');
      now = $.DisplayServicesGetBrightness(id, after) === 0 ? after[0] : want;
    }
    shown.push({ id, builtin: !!$.CGDisplayIsBuiltin(id), level: now });
  }
  return JSON.stringify({ shown, others });
}`;

/**
 * Night Shift on or off: argv 'on' or 'off'. Whether it's on can't be read: its status is a C struct, and handing one
 * through this bridge crashed osascript (2026-12-05), so "toggle" asks which.
 */
export const MAC_NIGHT_SHIFT = `ObjC.import('Foundation');
function run(argv) {
  $.NSBundle.bundleWithPath('/System/Library/PrivateFrameworks/CoreBrightness.framework').load;
  const kind = $.NSClassFromString('CBBlueLightClient');
  if (!kind || kind.isNil()) return 'missing';
  return kind.alloc.init.setEnabled(argv[0] === 'on') ? 'done' : 'refused';
}`;

/** Dark mode, the way the system's own switch sets it: argv 'on' or 'off'. Checked after by reading the setting. */
export const MAC_DARK = `ObjC.import('Foundation');
function run(argv) {
  if (!$.NSBundle.bundleWithPath('/System/Library/PrivateFrameworks/SkyLight.framework').load) return 'missing';
  ObjC.bindFunction('SLSSetAppearanceThemeLegacy', ['void', ['bool']]);
  $.SLSSetAppearanceThemeLegacy(argv[0] === 'on');
  return 'done';
}`;

/** The screen locked now, as the menu bar's Lock Screen does. */
export const MAC_LOCK = `ObjC.import('Foundation');
function run() {
  if (!$.NSBundle.bundleWithPath('/System/Library/PrivateFrameworks/login.framework').load) return 'missing';
  ObjC.bindFunction('SACLockScreenImmediate', ['int', []]);
  return String($.SACLockScreenImmediate());
}`;

/** Whether the screen is locked, and whether the screen saver is up. */
export const MAC_SCREEN_STATE = `ObjC.import('Foundation'); ObjC.import('AppKit'); ObjC.import('CoreGraphics');
function run() {
  const session = ObjC.castRefToObject($.CGSessionCopyCurrentDictionary());
  const locked = session.isNil() ? false : !!ObjC.unwrap(session.objectForKey('CGSSessionScreenIsLocked'));
  const apps = $.NSWorkspace.sharedWorkspace.runningApplications;
  let saver = false;
  for (let i = 0; i < apps.count; i++) if (ObjC.unwrap(apps.objectAtIndex(i).bundleIdentifier) === 'com.apple.ScreenSaver.Engine') saver = true;
  return JSON.stringify({ locked, saver });
}`;

/** "output volume:40, input volume:75, alert volume:100, output muted:false" → {level, muted}. */
export function volumeIn(text) {
  const level = String(text).match(/output volume:\s*(\d+)/);
  const muted = String(text).match(/output muted:\s*(true|false)/);
  return { level: level ? Number(level[1]) : null, muted: muted ? muted[1] === 'true' : null };
}

/** pmset -g batt → "Battery 82%, charging, 1:05 until full" (or null with no battery). */
export function batteryIn(text) {
  const line = String(text);
  const found = line.match(/(\d+)%;\s*([^;]+);\s*([^\n]*)/);
  if (!found) return null;
  const [, level, state, rest] = found;
  const plugged = /AC Power/.test(line);
  const left = rest.match(/(\d+:\d\d) remaining/);
  // On power with charging held ("AC attached; not charging": a charge limit, or Optimized Battery Charging), it's
  // plugged in, whatever the state says (2026-12-05 review).
  const how = /^charged/i.test(state) || /finishing charge/i.test(state)
    ? 'full'
    : /^charging/i.test(state)
      ? `charging${left && left[1] !== '0:00' ? `, ${left[1]} until full` : ''}`
      : plugged || /AC attached/i.test(state)
        ? 'plugged in, not charging'
        : `on battery${left && left[1] !== '0:00' ? `, about ${left[1]} left` : ''}`;
  return `Battery ${level}%, ${how}${plugged && how === 'full' ? ' and plugged in' : ''}`;
}

const POWERSHELL = ['-NoProfile', '-NonInteractive', '-Command'];
const WIN = {
  brightness: '(Get-CimInstance -Namespace root/WMI -ClassName WmiMonitorBrightness -ErrorAction Stop | Select-Object -First 1).CurrentBrightness',
  setBrightness: (level) => `Get-CimInstance -Namespace root/WMI -ClassName WmiMonitorBrightnessMethods -ErrorAction Stop | Invoke-CimMethod -MethodName WmiSetBrightness -Arguments @{Timeout=1; Brightness=${level}} | Out-Null`,
  // The monitors off, as the power button's "turn off the display" does.
  screenOff: "(Add-Type -MemberDefinition '[DllImport(\"user32.dll\")] public static extern int SendMessage(int h, int m, int w, int l);' -Name P -Namespace J -PassThru)::SendMessage(0xffff, 0x0112, 0xF170, 2) | Out-Null",
  battery: '$b = Get-CimInstance Win32_Battery | Select-Object -First 1; if ($b) { "$($b.EstimatedChargeRemaining);$($b.BatteryStatus)" }',
  theme: 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Themes\\Personalize'
};
const NO_VOLUME = 'What’s playing the sound right now has no volume of its own here: it’s set on that speaker or screen.';
/** One media-key press moves Windows' volume 2 points. */
const WIN_VOLUME_STEP = 2;

/**
 * @param {object} deps
 * @param {string} [deps.platform]
 * @param {(file:string, args:string[], options?:{timeout?:number}) => Promise<string>} deps.run  a program, run;
 *   resolves with what it printed, rejects with its complaint (voice-runner.js runFile)
 * @param {{call:Function}} [deps.driver]  media keys, on Windows
 * @param {(change:{to?:number, by?:number, mute?:'on'|'off'|'toggle'}) => Promise<{level:number|null, muted:boolean|null}|null>} [deps.volumeBy]
 *   the Mac's volume, read and changed by a program that has sound set up already (ducker.js); null, and osascript does it
 * @param {(ms:number) => Promise<void>} [deps.wait]
 * @param {(...parts:any[]) => void} [deps.log]
 */
export function createSystemSettings({ platform = process.platform, run, driver = null, volumeBy = async () => null, wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms)), log = () => undefined }) {
  const mac = platform === 'darwin';
  const win = platform === 'win32';
  const ok = (text) => ({ ok: true, text });
  const bad = (text) => ({ ok: false, text });
  const jxa = (script, args = [], timeout = RUN_MS) => run('osascript', ['-l', 'JavaScript', '-e', script, ...args.map(String)], { timeout }).then((out) => String(out).trim());
  const powershell = (command, timeout = RUN_MS) => run('powershell.exe', [...POWERSHELL, command], { timeout }).then((out) => String(out).trim());
  const step = (request) => (request.by ?? STEP) * (request.to === 'down' ? -1 : 1);

  async function brightness(request) {
    if (mac) {
      const how = request.to === '' ? ['read', 0] : typeof request.to === 'number' ? ['set', request.to / 100] : ['by', step(request) / 100];
      const monitor = request.screen === 'monitor';
      const got = JSON.parse((await jxa(MAC_BRIGHTNESS, [...how, monitor ? 'external' : 'all'])) || '{}');
      if (got.missing) return bad('This version of macOS doesn’t let Jester reach the screen’s brightness.');
      if (got.refused) return bad('macOS didn’t take the new brightness.');
      // The monitor named, and it's one whose brightness is its own (most are): nothing else is changed in its place.
      if (!got.shown?.length) return bad(monitor ? 'Your monitor’s brightness is set with its own buttons: macOS can’t change it.' : got.others ? 'This screen’s brightness is set on the screen itself: macOS can’t change it.' : 'macOS didn’t say how bright the screen is: it may be asleep or shut.');
      const main = got.shown.find((shown) => shown.builtin) || got.shown[0];
      const also = got.others ? ` (the other screen sets its own)` : '';
      return ok(`Brightness ${percent(main.level)}%${request.to === '' ? '' : also}`);
    }
    if (win) {
      const now = Number(await powershell(WIN.brightness).catch(() => NaN));
      if (!Number.isFinite(now)) return bad('This PC’s screen brightness is set on the monitor itself: Windows can’t change it.');
      if (request.to === '') return ok(`Brightness ${now}%`);
      const want = Math.max(0, Math.min(100, typeof request.to === 'number' ? request.to : now + step(request)));
      await powershell(WIN.setBrightness(want));
      return ok(`Brightness ${want}%`);
    }
    return bad('There’s no brightness to set here.');
  }

  /**
   * The sound, read and changed in one go: each osascript that touches it took 2.5 s on the user's Mac (2026-12-05),
   * so a change is never a read and then a set. `asked`: the change for the program that does it at once (volumeBy).
   * `change`: the same as AppleScript, run on `settings` (the volume settings as they were) before they're read back.
   */
  async function sound(asked = {}, change = '') {
    const got = await Promise.resolve(volumeBy(asked)).catch(() => null);
    if (got) return got;
    const script = ['set settings to get volume settings', change, 'return get volume settings'].filter(Boolean).join('\n');
    return volumeIn(await run('osascript', ['-e', script]));
  }

  async function volume(request) {
    if (mac) {
      if (request.to === '') {
        const now = await sound();
        return now.level === null ? bad(NO_VOLUME) : ok(`Volume ${now.level}%${now.muted ? ', muted' : ''}`);
      }
      const want = typeof request.to === 'number' ? String(request.to) : `(output volume of settings) + (${step(request)})`;
      const now = await sound(typeof request.to === 'number' ? { to: request.to } : { by: step(request) }, [
        'if output volume of settings is missing value then return settings',
        `set wanted to ${want}`,
        'if wanted > 100 then set wanted to 100',
        'if wanted < 0 then set wanted to 0',
        'set volume output volume wanted without output muted'
      ].join('\n'));
      return now.level === null ? bad(NO_VOLUME) : ok(`Volume ${now.level}%`);
    }
    if (win && driver) {
      if (request.to === '') return bad('Windows doesn’t say its volume to Jester.');
      const presses = typeof request.to === 'number' ? null : Math.max(1, Math.round((request.by ?? STEP) / WIN_VOLUME_STEP));
      if (presses) {
        for (let i = 0; i < presses; i++) await driver.call('media', { key: request.to === 'down' ? 'volumeDown' : 'volumeUp' });
        return ok(`Volume ${request.to}`);
      }
      // No key sets a level: all the way down, then up to it.
      for (let i = 0; i < 100 / WIN_VOLUME_STEP; i++) await driver.call('media', { key: 'volumeDown' });
      for (let i = 0; i < Math.round(request.to / WIN_VOLUME_STEP); i++) await driver.call('media', { key: 'volumeUp' });
      return ok(`Volume ${request.to}%`);
    }
    return bad('There’s no volume to set here.');
  }

  async function mute(request) {
    if (mac) {
      const want = request.to === 'toggle' ? 'not (output muted of settings)' : request.to === 'on' ? 'true' : 'false';
      const now = await sound(request.to === '' ? {} : { mute: request.to }, request.to === '' ? '' : `set volume output muted ${want}`);
      if (request.to === '') return ok(now.muted ? 'The sound is muted' : `The sound is on${now.level !== null ? `, volume ${now.level}%` : ''}`);
      return now.muted === null ? bad('macOS didn’t say whether it’s muted.') : ok(now.muted ? 'Muted' : 'Unmuted');
    }
    if (win && driver) {
      if (request.to === '') return bad('Windows doesn’t say whether it’s muted to Jester.');
      // One key, which flips it: Windows doesn't say which way it was.
      await driver.call('media', { key: 'mute' });
      return ok('Mute switched');
    }
    return bad('There’s no sound to mute here.');
  }

  async function darkNow() {
    if (mac) return run('defaults', ['read', '-g', 'AppleInterfaceStyle']).then((out) => /dark/i.test(out), () => false);
    if (win) return run('reg', ['query', WIN.theme, '/v', 'AppsUseLightTheme']).then((out) => /0x0\b/.test(out), () => false);
    return false;
  }

  async function darkMode(request) {
    if (!mac && !win) return bad('There’s no dark mode to set here.');
    const now = await darkNow();
    if (request.to === '') return ok(`Dark mode is ${now ? 'on' : 'off'}`);
    const want = request.to === 'toggle' ? !now : request.to === 'on';
    if (want === now) return ok(`Dark mode was already ${now ? 'on' : 'off'}`);
    if (win) {
      for (const name of ['AppsUseLightTheme', 'SystemUsesLightTheme']) await run('reg', ['add', WIN.theme, '/v', name, '/t', 'REG_DWORD', '/d', want ? '0' : '1', '/f']);
      return ok(`Dark mode ${want ? 'on' : 'off'}`);
    }
    // The system's own switch first; if it didn't take, System Events (macOS asks the user about that once).
    const tried = await jxa(MAC_DARK, [want ? 'on' : 'off'], 4000).catch((err) => `failed: ${err.message}`);
    for (let i = 0; i < 5 && (await darkNow()) !== want; i++) await wait(150);
    if ((await darkNow()) === want) return ok(`Dark mode ${want ? 'on' : 'off'}`);
    log('settings: dark mode by the system’s switch didn’t take:', tried);
    try {
      await run('osascript', ['-e', `tell application "System Events" to tell appearance preferences to set dark mode to ${want}`], { timeout: ASKED_MS });
    } catch (err) {
      if (/not allowed|-1743|not authori[sz]ed/i.test(err.message)) return bad('macOS needs to let Jester control System Events to switch dark mode: say yes when your Mac asks, or switch Jester on in System Settings › Privacy & Security › Automation.');
      return bad(`Dark mode didn’t switch: ${err.message.slice(0, 120)}`);
    }
    return (await darkNow()) === want ? ok(`Dark mode ${want ? 'on' : 'off'}`) : bad('Dark mode didn’t switch.');
  }

  async function nightShift(request) {
    if (!mac) return bad('Jester can’t switch Night light on Windows yet.');
    if (request.to === '' || request.to === 'toggle') return bad('macOS doesn’t tell Jester whether Night Shift is on: say on or off.');
    const done = await jxa(MAC_NIGHT_SHIFT, [request.to]);
    if (done === 'missing') return bad('This version of macOS doesn’t let Jester reach Night Shift.');
    if (done !== 'done') return bad('macOS didn’t take that: Night Shift may not be available on this screen.');
    return ok(`Night Shift ${request.to}`);
  }

  async function screen(request) {
    if (request.to === '' || request.to === 'toggle') return bad('Say whether to turn the screen off or on.');
    const off = request.to === 'off';
    if (mac) {
      if (off) await run('pmset', ['displaysleepnow']);
      // Declared as someone using it for a moment: the screen wakes, and its usual sleep timer takes over.
      else await run('caffeinate', ['-u', '-t', '2'], { timeout: 4000 });
      return ok(off ? 'Screen off' : 'Screen on');
    }
    if (win) {
      if (!off) return bad('Windows wakes the screen when the mouse moves: Jester can’t do it from here yet.');
      await powershell(WIN.screenOff);
      return ok('Screen off');
    }
    return bad('There’s no screen to turn off here.');
  }

  async function screenSaver(request) {
    if (!mac) return bad('Jester can’t start the screen saver on this computer yet.');
    const { saver } = await state();
    if (request.to === '') return ok(`The screen saver is ${saver ? 'on' : 'off'}`);
    const want = request.to === 'toggle' ? !saver : request.to === 'on';
    if (want === saver) return ok(`The screen saver was already ${saver ? 'on' : 'off'}`);
    if (want) await run('open', ['-a', 'ScreenSaverEngine']);
    else await run('killall', ['ScreenSaverEngine']).catch(() => undefined);
    return ok(want ? 'Screen saver on' : 'Screen saver off');
  }

  async function lock() {
    if (mac) {
      const done = await jxa(MAC_LOCK).catch((err) => `failed: ${err.message}`);
      if (done === '0') return ok('Locked');
      log('settings: locking by login.framework didn’t:', done);
      // The menu bar's own shortcut, ^⌘Q, by the driver.
      if (driver) {
        await driver.call('key', { key: 'q', modifiers: ['ctrl', 'cmd'] });
        return ok('Locked');
      }
      return bad('macOS didn’t lock the screen.');
    }
    if (win) {
      await run('rundll32.exe', ['user32.dll,LockWorkStation']);
      return ok('Locked');
    }
    return bad('There’s no screen to lock here.');
  }

  async function battery() {
    if (mac) {
      const said = batteryIn(await run('pmset', ['-g', 'batt']));
      return said ? ok(said) : ok('This Mac has no battery: it runs on power.');
    }
    if (win) {
      const [level, status] = (await powershell(WIN.battery).catch(() => '')).split(';');
      if (!level) return ok('This PC has no battery: it runs on power.');
      return ok(`Battery ${level}%, ${['2', '6', '7', '8', '9'].includes(status) ? 'plugged in' : 'on battery'}`);
    }
    return bad('There’s no battery to read here.');
  }

  /** Whether the screen is locked, and whether the screen saver is up. Unknown is neither. */
  async function state() {
    if (!mac) return { locked: false, saver: false };
    try {
      const got = JSON.parse(await jxa(MAC_SCREEN_STATE, [], 4000));
      return { locked: got.locked === true, saver: got.saver === true };
    } catch {
      return { locked: false, saver: false };
    }
  }

  const DO = { brightness, volume, mute, dark_mode: darkMode, night_shift: nightShift, screen, screen_saver: screenSaver, lock, battery };

  return {
    /**
     * The volume set by the program that does it at once (volumeBy), or null when there's none: a spoken "volume 30",
     * which is otherwise the voice runner's own to do.
     * @returns {Promise<{ok:boolean, text:string}|null>}
     */
    async volumeAtOnce(level) {
      const now = await Promise.resolve(volumeBy({ to: level })).catch(() => null);
      return !now ? null : now.level === null ? bad(NO_VOLUME) : ok(`Volume ${now.level}%`);
    },
    /**
     * A setting changed, or read when `to` is left out.
     * @param {{setting:string, to?:any, by?:any}} asked
     * @returns {Promise<{ok:boolean, text:string}>}
     */
    async change(asked) {
      const request = requestOf(asked);
      if (request.why) return bad(request.why);
      try {
        return await DO[request.setting](request);
      } catch (err) {
        log(`settings: ${request.setting} failed:`, err.message);
        return bad(`${SAID[request.setting]} didn’t change: ${String(err.message).split('\n')[0].slice(0, 160)}`);
      }
    },
    state,
    /**
     * Before working the screen by hand: the screen saver put away, and a locked screen said, since nothing behind
     * either can be clicked. '' when the screen is free; else what to tell the user.
     */
    async clear() {
      if (!mac) return '';
      let now = await state();
      if (now.locked) return LOCKED;
      if (!now.saver) return '';
      await run('killall', ['ScreenSaverEngine']).catch(() => undefined);
      for (let i = 0; i < 6; i++) {
        await wait(250);
        now = await state();
        if (!now.saver) break;
      }
      if (now.locked) return LOCKED;
      if (now.saver) return 'The screen saver wouldn’t go away, so I couldn’t use the Mac’s screen.';
      log('settings: the screen saver put away for a task on the screen');
      return '';
    }
  };
}

/** What's said when a task needs the screen and it's locked. The settings above still work. */
export const LOCKED = 'Your Mac’s screen is locked, so I can’t use its apps until it’s unlocked. I can still change its brightness, volume, dark mode and the like.';

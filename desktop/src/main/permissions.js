/**
 * Reading and asking for the OS permissions in permission-list.js.
 *
 * macOS keeps these per app, and only shows its camera and microphone prompt
 * once; after a "Don't Allow", the only way back is System Settings, which
 * `openSettings` opens at the right pane.
 *
 * Screen Recording lists an app only once it has asked to see the screen, and
 * Electron reads its status as granted or denied, never "not asked": so until
 * Jester asks, it's "not asked", and Allow… asks.
 *
 * Input Monitoring (Esc twice stops a task) is one Electron can't read or ask for: the driver does both, through
 * esc-stop.js, which main.js hands in with `useListenAccess`.
 */

import { desktopCapturer, shell, systemPreferences } from 'electron';
import { listedAsFor, permissionItems } from './permission-list.js';

/** Long enough for macOS to put up its question; the answer comes later, in System Settings. */
const SCREEN_ASK_MS = 3000;
/** Whether macOS has been asked for the screen since Jester started. */
let askedForScreen = false;

function screenStatus() {
  if (systemPreferences.getMediaAccessStatus('screen') === 'granted') return 'granted';
  return askedForScreen ? 'denied' : 'not-determined';
}

/**
 * Asks to see the screen once, which is how macOS asks the user: its prompt
 * comes up and Jester joins the list in System Settings, where it's allowed.
 * The one-pixel picture isn't kept.
 */
async function askForScreen() {
  askedForScreen = true;
  const asked = desktopCapturer.getSources({ types: ['screen'], thumbnailSize: { width: 1, height: 1 }, fetchWindowIcons: false }).catch(() => []);
  await Promise.race([asked, new Promise((resolve) => setTimeout(resolve, SCREEN_ASK_MS))]);
  return screenStatus() === 'granted';
}

/** Input Monitoring's status and question, from esc-stop.js: null until main.js hands them in. */
let listen = null;

/**
 * Where Input Monitoring is read and asked from (esc-stop.js): `status()` 'granted' | 'not-determined' | 'denied',
 * or '' while it isn't known (and isn't listed); `ask()` puts macOS's question.
 * @param {{status: () => string, ask: () => Promise<boolean>, recheck?: () => void}|null} access
 */
export function useListenAccess(access) {
  listen = access;
}

const SETTINGS_URLS = {
  darwin: {
    camera: 'x-apple.systempreferences:com.apple.preference.security?Privacy_Camera',
    microphone: 'x-apple.systempreferences:com.apple.preference.security?Privacy_Microphone',
    accessibility: 'x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility',
    screen: 'x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture',
    location: 'x-apple.systempreferences:com.apple.preference.security?Privacy_LocationServices',
    bluetooth: 'x-apple.systempreferences:com.apple.preference.security?Privacy_Bluetooth',
    files: 'x-apple.systempreferences:com.apple.preference.security?Privacy_FilesAndFolders',
    automation: 'x-apple.systempreferences:com.apple.preference.security?Privacy_Automation',
    fullDisk: 'x-apple.systempreferences:com.apple.preference.security?Privacy_AllFiles',
    contacts: 'x-apple.systempreferences:com.apple.preference.security?Privacy_Contacts',
    inputMonitoring: 'x-apple.systempreferences:com.apple.preference.security?Privacy_ListenEvent'
  },
  win32: {
    camera: 'ms-settings:privacy-webcam',
    microphone: 'ms-settings:privacy-microphone',
    location: 'ms-settings:privacy-location'
  }
};

/**
 * @param {string} [platform]
 * @param {Record<string, string>} [others]  what Electron can't read and main.js knows: `location` (Location
 *   Services, once Settings says to use this computer's), `bluetooth` (from the watch's helper) and `files` (a vault
 *   macOS won't let him into)
 */
export function readStatuses(platform = process.platform, others = {}) {
  if (platform === 'darwin') {
    // Input Monitoring switched on in System Settings since it was refused: noticed here, as the others are (it's
    // looked at again at most every few seconds, and found allowed it says so through main.js's onChange).
    listen?.recheck?.();
    return {
      camera: systemPreferences.getMediaAccessStatus('camera'),
      microphone: systemPreferences.getMediaAccessStatus('microphone'),
      accessibility: systemPreferences.isTrustedAccessibilityClient(false) ? 'granted' : 'not-determined',
      screen: screenStatus(),
      ...(listen?.status() ? { inputMonitoring: listen.status() } : {}),
      ...others
    };
  }
  if (platform === 'win32') {
    return { camera: systemPreferences.getMediaAccessStatus('camera'), microphone: systemPreferences.getMediaAccessStatus('microphone'), ...others };
  }
  // Linux has no per-app switch for these.
  return { camera: 'granted', microphone: 'granted' };
}

export function readPermissions(platform = process.platform, others = {}) {
  // Run on npm's own Electron.app rather than Jester.app, it's "Electron" that macOS lists and asks about.
  return permissionItems(platform, readStatuses(platform, others), { listedAs: listedAsFor(process.execPath, platform) });
}

/** Shows the OS prompt where there is one; resolves when it is answered. */
export async function requestPermission(id, platform = process.platform) {
  if (platform !== 'darwin') return false;
  if (id === 'camera' || id === 'microphone') return systemPreferences.askForMediaAccess(id);
  if (id === 'accessibility') return systemPreferences.isTrustedAccessibilityClient(true);
  if (id === 'screen') return askForScreen();
  if (id === 'inputMonitoring') return listen ? listen.ask() : false;
  return false;
}

export function openSettings(id, platform = process.platform) {
  const url = SETTINGS_URLS[platform]?.[id];
  if (url) shell.openExternal(url);
  return !!url;
}

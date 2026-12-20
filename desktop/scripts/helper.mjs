/**
 * `npm run helper`: the any-app helper (native/jester-helper, iCTRL) built, and put on the user's iPhone.
 *
 * The helper is iCTRL's XCUITest runner, an app of its own so his iPhone app stays free of private APIs (the user,
 * 2026-12-20). Two apps are made and installed:
 *   - the runner, iCTRLUITests-Runner (RUNNER_ID): taps, types and reads the screen for him, on 127.0.0.1:8200 only,
 *     started (`ictrl://start`) by his iPhone app when a phone task begins, and stopped after it;
 *   - its companion app, iCTRL (COMPANION_ID): mounts the Developer Disk Image on the phone itself after a restart,
 *     with LocalDevVPN and a pairing file (Settings › Runtime requirements › Mount without a Mac). Jester on the Mac
 *     mounts it too, whenever it can reach the phone (src/main/phone-helper-mac.js).
 *
 * Built with iCTRL's own `make ipa`, which signs the runner from the inside out (the .xctest first, with the runner's
 * id) and checks every binary is signed. Signing is the user's paid team, WEREWARDS LLC, under his own bundle prefix:
 * written to Config/Local.xcconfig (git-ignored) by iCTRL's Scripts/setup-signing.sh, the way iCTRL expects it.
 * XcodeGen (which makes the Xcode project from project.yml) is fetched into native/jester-helper/.tools (git-ignored,
 * nothing is installed system-wide), and iCTRL's Makefile fetches idevice's IDevice.xcframework into Frameworks/
 * (git-ignored, ~215 MB, once).
 *
 *   npm run helper                         build both, then install both on the iPhone
 *   npm run helper -- --build-only         build both IPAs only
 *   npm run helper -- --device "Krish’s iPhone (3)"
 */
import { execFileSync, spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { pickPhone } from './phone.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
export const ROOT = path.resolve(here, '../native/jester-helper');

/** The user's paid team, WEREWARDS LLC (Apple Development certificates in the keychain), and his bundle prefix. */
export const TEAM = 'UXXL68D688';
export const PREFIX = 'com.krishchavan.jester';
/** What iCTRL's project.yml makes of the prefix: `$(prefix).ictrl` and `$(prefix).ictrl.uitests`, the runner + Xcode's `.xctrunner`. */
export const COMPANION_ID = `${PREFIX}.ictrl`;
export const RUNNER_ID = `${PREFIX}.ictrl.uitests.xctrunner`;

/** XcodeGen, pinned. The SHA-256 is GitHub's own digest of the release's xcodegen.zip. */
export const XCODEGEN = Object.freeze({
  version: '2.49.1',
  url: 'https://github.com/yonaskolb/XcodeGen/releases/download/2.49.1/xcodegen.zip',
  sha256: '85a9fc411a8d0c1679093b9cd56f6cc4d6b360758eb8a0819cc730e10730f63b'
});
const TOOLS = path.join(ROOT, '.tools');
const XCODEGEN_DIR = path.join(TOOLS, `xcodegen-${XCODEGEN.version}`);
const XCODEGEN_BIN = path.join(XCODEGEN_DIR, 'xcodegen/bin');

/** Where `make ipa` leaves its apps and IPAs (Makefile: BUILD_DIR, MAIN_IPA, RUNNER_IPA). */
const PRODUCTS = path.join(ROOT, 'build/Build/Products/Debug-iphoneos');
export const APPS = Object.freeze([
  { what: 'the helper (iCTRLUITests-Runner)', app: 'iCTRLUITests-Runner.app', ipa: 'iCTRLUITests-Runner.ipa', id: RUNNER_ID },
  { what: 'its companion app (iCTRL)', app: 'iCTRL.app', ipa: 'iCTRL.ipa', id: COMPANION_ID }
]);
/** iCTRL rewrites this on every build (Scripts/stamp-build.sh); it's put back after, so git sees no change. */
const STAMP = path.join(ROOT, 'iCTRLKit/BuildStamp.swift');

function fail(words) {
  console.error(`\n${words}`);
  process.exit(1);
}

function run(command, list, options = {}) {
  const done = spawnSync(command, list, { stdio: 'inherit', ...options });
  if (done.error?.code === 'ENOENT') fail(`${command} isn’t on this Mac. Install Xcode (from the App Store) and open it once.`);
  return done.status ?? 1;
}

/** XcodeGen in .tools, fetched and checked the first time. Returns the folder its binary is in. */
async function ensureXcodegen() {
  if (fs.existsSync(path.join(XCODEGEN_BIN, 'xcodegen'))) return XCODEGEN_BIN;
  console.log(`Fetching XcodeGen ${XCODEGEN.version} (6 MB) into native/jester-helper/.tools, once…`);
  let answer;
  try {
    answer = await fetch(XCODEGEN.url);
  } catch (err) {
    fail(`Couldn’t fetch XcodeGen: ${err.message}.`);
  }
  if (!answer.ok) fail(`Couldn’t fetch XcodeGen: ${answer.status}.`);
  const bytes = Buffer.from(await answer.arrayBuffer());
  if (crypto.createHash('sha256').update(bytes).digest('hex') !== XCODEGEN.sha256) fail('XcodeGen wasn’t the file it should be (its SHA-256 differs): not used.');
  fs.mkdirSync(TOOLS, { recursive: true });
  const work = fs.mkdtempSync(path.join(TOOLS, 'fetch-'));
  try {
    const zip = path.join(work, 'xcodegen.zip');
    fs.writeFileSync(zip, bytes);
    const unpacked = path.join(work, 'out');
    if (run('ditto', ['-x', '-k', zip, unpacked]) !== 0) fail('XcodeGen’s zip didn’t unpack.');
    if (!fs.existsSync(path.join(unpacked, 'xcodegen/bin/xcodegen'))) fail('XcodeGen’s zip doesn’t hold xcodegen/bin/xcodegen.');
    fs.rmSync(XCODEGEN_DIR, { recursive: true, force: true });
    fs.renameSync(unpacked, XCODEGEN_DIR);
  } finally {
    fs.rmSync(work, { recursive: true, force: true });
  }
  return XCODEGEN_BIN;
}

/** Config/Local.xcconfig as iCTRL wants it (Config/Signing.xcconfig includes it): his team and prefix. */
export function signingIsOurs(text) {
  const value = (key) => String(text || '').match(new RegExp(`^\\s*${key}\\s*=\\s*(\\S+)\\s*$`, 'm'))?.[1];
  return value('DEVELOPMENT_TEAM') === TEAM && value('ICTRL_BUNDLE_PREFIX') === PREFIX;
}

function ensureSigning() {
  const file = path.join(ROOT, 'Config/Local.xcconfig');
  let text = '';
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch {}
  if (signingIsOurs(text)) return;
  const status = run('bash', ['Scripts/setup-signing.sh'], { cwd: ROOT, env: { ...process.env, DEVELOPMENT_TEAM: TEAM, ICTRL_BUNDLE_PREFIX: PREFIX } });
  if (status !== 0) fail('Config/Local.xcconfig couldn’t be written (Scripts/setup-signing.sh).');
}

/** A bundle's id, read from what was built. */
function bundleId(app) {
  try {
    return execFileSync('plutil', ['-extract', 'CFBundleIdentifier', 'raw', '-o', '-', path.join(app, 'Info.plist')], { encoding: 'utf8' }).trim();
  } catch {
    return '';
  }
}

async function build() {
  if (process.platform !== 'darwin') fail('The helper is built on a Mac, with Xcode.');
  const bin = await ensureXcodegen();
  ensureSigning();
  console.log(`Signing: team ${TEAM}, bundle ids ${COMPANION_ID} and ${RUNNER_ID}.`);
  const stamp = fs.readFileSync(STAMP);
  let status;
  try {
    status = run('make', ['ipa'], { cwd: ROOT, env: { ...process.env, PATH: `${bin}:${process.env.PATH || ''}` } });
  } finally {
    fs.writeFileSync(STAMP, stamp);
  }
  if (status !== 0) {
    fail(
      `The helper didn’t build (make ipa, exit ${status}). If the lines above are about signing or provisioning: open Xcode › ` +
        'Settings › Accounts, check the WEREWARDS LLC team is signed in, and run this again.'
    );
  }
  for (const { what, app, ipa, id } of APPS) {
    const built = bundleId(path.join(PRODUCTS, app));
    if (built !== id) fail(`${what} was built as “${built || 'no id'}”, not ${id}: Config/Local.xcconfig or project.yml has changed.`);
    if (!fs.existsSync(path.join(ROOT, ipa))) fail(`${ipa} wasn’t made.`);
  }
  console.log(`\nBuilt: ${APPS.map(({ ipa, id }) => `${path.join(ROOT, ipa)} (${id})`).join(', ')}.`);
}

function devicectlDevices() {
  const file = path.join(os.tmpdir(), `jester-helper-devices-${process.pid}.json`);
  try {
    execFileSync('xcrun', ['devicectl', 'list', 'devices', '--json-output', file], { stdio: 'ignore' });
    return JSON.parse(fs.readFileSync(file, 'utf8')).result?.devices || [];
  } catch (err) {
    fail(`This Mac couldn’t list its devices (xcrun devicectl): ${err.message.split('\n')[0]}`);
  } finally {
    fs.rmSync(file, { force: true });
  }
}

/** Why the picked iPhone can't be installed on now, in words, or '' when it can. */
export function unreachable(phone) {
  const name = phone.deviceProperties?.name || 'The iPhone';
  if (phone.connectionProperties?.tunnelState === 'unavailable') {
    return `${name} isn’t reachable from this Mac right now. Plug it in with a cable (or put it on this Mac’s Wi-Fi), unlock it, and run this again.`;
  }
  if (phone.deviceProperties?.developerModeStatus && phone.deviceProperties.developerModeStatus !== 'enabled') {
    return `Developer Mode is off on ${name}: Settings › Privacy & Security › Developer Mode, then run this again.`;
  }
  return '';
}

function install(named) {
  const built = `Both apps are built: ${APPS.map(({ ipa }) => path.join(ROOT, ipa)).join(' and ')}.`;
  const { phone, problem } = pickPhone(devicectlDevices(), named);
  if (!phone) fail(`${problem}\n${built}`);
  const why = unreachable(phone);
  if (why) fail(`${why}\n${built}`);
  const name = phone.deviceProperties?.name || 'the iPhone';
  console.log(`\niPhone: ${name} (iOS ${phone.deviceProperties?.osVersionNumber || '?'})`);
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'jester-helper-install-'));
  try {
    for (const { what, app, ipa } of APPS) {
      // What's installed is exactly what's in the IPA: devicectl installs a .app, so it's unpacked first.
      const unpacked = path.join(work, path.basename(ipa, '.ipa'));
      if (run('ditto', ['-x', '-k', path.join(ROOT, ipa), unpacked]) !== 0) fail(`${ipa} didn’t unpack.`);
      console.log(`Installing ${what}…`);
      const status = run('xcrun', ['devicectl', 'device', 'install', 'app', '--device', phone.identifier, path.join(unpacked, 'Payload', app)]);
      if (status !== 0) fail(`${what} didn’t install on ${name} (exit ${status}): the lines above say why. Unlock it and run this again.`);
    }
  } finally {
    fs.rmSync(work, { recursive: true, force: true });
  }
  // It's here now, so the Developer Disk Image is mounted while we're at it (it goes with every restart).
  console.log('Mounting the Developer Disk Image, if it isn’t…');
  const mounted = run('xcrun', ['devicectl', 'device', 'info', 'ddiServices', '--device', phone.identifier, '--auto-mount-ddis', '--quiet']);
  console.log(
    `\nThe helper is on ${name}.${mounted === 0 ? '' : ' The Developer Disk Image didn’t mount from here: Jester on this Mac tries again every ten minutes, or use the iCTRL app.'}\n` +
      'Once, on the iPhone: open iCTRLUITests-Runner from the Home Screen and allow Notifications and Local Network (that is how a ' +
      'pairing is approved). If iOS says the developer isn’t trusted: Settings › General › VPN & Device Management › your Apple account › Trust.\n' +
      'After a restart with no Mac near: iCTRL › Settings › Runtime requirements › Mount without a Mac (LocalDevVPN and a pairing file).'
  );
}

async function main(args) {
  const at = args.indexOf('--device');
  const named = at >= 0 ? args[at + 1] || '' : '';
  await build();
  if (args.includes('--build-only')) return;
  install(named);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main(process.argv.slice(2));

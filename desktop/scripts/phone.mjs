/**
 * `npm run phone`: his iPhone app (native/jester-phone) built, put on the user's iPhone, and opened.
 *
 * The app is his website in an app of its own, so the mic is asked about once, ever (the user, 2026-12-06): his
 * website on the Home Screen is asked again each time it's opened fresh, and iOS gives a page no way not to be.
 *
 * It's built with his server's address in it: JESTER_SERVER, or the server this Mac is linked to (`cloudMoved` in
 * its storage), so the app opens straight to him. The iPhone is the one paired with this Mac (plugged in, or on the
 * same Wi-Fi), or the one named with `--device`. Xcode signs it with the user's paid team, WEREWARDS LLC (in the
 * project; the user, 2026-12-07), so it opens for a year; running this again renews it. Under their free team it
 * opened for 7 days, and that team keeps the app's first id (com.krishchavan.jesterphone), so this one has another.
 * The app takes notifications (Phone/Phone.entitlements, aps-environment): -allowProvisioningUpdates lets Xcode turn
 * Push Notifications on for its id and sign it so. They're sent by his server with Apple's key (npm run apns-key).
 *
 *   npm run phone                            build, install and open it on the iPhone
 *   npm run phone -- --device "Krish’s iPhone (3)"
 *   npm run phone -- --simulator             the same in an iPhone simulator here (a test page on this Mac:
 *                                            JESTER_SERVER=http://localhost:PORT)
 */
import { execFileSync, spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(here, '../native/jester-phone');
const PROJECT = path.join(ROOT, 'JesterPhone.xcodeproj');
const DERIVED = path.join(ROOT, 'build/derived');
export const BUNDLE_ID = 'com.krishchavan.jester.iphone';
const STORAGE = path.join(os.homedir(), 'Library/Application Support/Jester/storage-local.json');

/** His server's address: JESTER_SERVER, else the server this Mac is linked to; '' if neither. */
export function serverAddress(env = process.env, storageFile = STORAGE) {
  if (env.JESTER_SERVER?.trim()) return env.JESTER_SERVER.trim();
  try {
    return String(JSON.parse(fs.readFileSync(storageFile, 'utf8')).cloudMoved || '').trim();
  } catch {
    return '';
  }
}

/**
 * The iPhone to put him on, from devicectl's list: the one named (its name, identifier or UDID), else the only paired
 * physical iPhone. {phone} or {problem}, in words.
 */
export function pickPhone(devices, name = '') {
  const phones = devices.filter(
    (device) =>
      device.hardwareProperties?.platform === 'iOS' &&
      device.hardwareProperties?.deviceType === 'iPhone' &&
      device.hardwareProperties?.reality === 'physical' &&
      device.connectionProperties?.pairingState === 'paired'
  );
  const said = (device) => [device.identifier, device.hardwareProperties?.udid, device.deviceProperties?.name];
  const wanted = name ? phones.filter((device) => said(device).includes(name)) : phones;
  if (wanted.length === 1) return { phone: wanted[0] };
  const names = phones.map((device) => `“${device.deviceProperties?.name}”`).join(', ');
  if (name) return { problem: `No iPhone paired with this Mac is called “${name}”.${names ? ` These are: ${names}.` : ''}` };
  if (!phones.length) return { problem: 'No iPhone is paired with this Mac. Plug it in, unlock it, and tap Trust if it asks.' };
  return { problem: `More than one iPhone is paired with this Mac (${names}): say which with --device "<name>".` };
}

function fail(words) {
  console.error(`\n${words}`);
  process.exit(1);
}

function run(command, list) {
  const done = spawnSync(command, list, { stdio: 'inherit' });
  if (done.status !== 0) fail(`${command} ${list.slice(0, 3).join(' ')} … failed (exit ${done.status ?? done.signal}).`);
}

function devicectlDevices() {
  const file = path.join(os.tmpdir(), `jester-phone-devices-${process.pid}.json`);
  try {
    execFileSync('xcrun', ['devicectl', 'list', 'devices', '--json-output', file], { stdio: 'ignore' });
    return JSON.parse(fs.readFileSync(file, 'utf8')).result?.devices || [];
  } finally {
    fs.rmSync(file, { force: true });
  }
}

/** An iPhone simulator: the one running, else the newest iOS's first iPhone. */
function simulatorPhone() {
  const { devices } = JSON.parse(execFileSync('xcrun', ['simctl', 'list', 'devices', 'available', '--json'], { encoding: 'utf8' }));
  const phones = Object.entries(devices)
    .filter(([runtime]) => /SimRuntime\.iOS-/.test(runtime))
    .sort(([a], [b]) => b.localeCompare(a, 'en', { numeric: true }))
    .flatMap(([, list]) => list.filter((device) => /^iPhone/.test(device.name)));
  return phones.find((device) => device.state === 'Booted') || phones[0] || null;
}

/**
 * sherpa-onnx and onnxruntime for iOS, which his voice is made with on the phone (Phone/VoiceMaker.swift): fetched
 * into Frameworks/ the first time (45 MB, 200 MB unpacked: too big for git), from sherpa-onnx's own release, and
 * checked. 1.13.4 is the newest with an iOS build; his Mac's and server's sherpa-onnx is 1.13.8, the same Kokoro.
 */
export const IOS_ENGINE = Object.freeze({
  url: 'https://github.com/k2-fsa/sherpa-onnx/releases/download/v1.13.4/sherpa-onnx-v1.13.4-ios.tar.bz2',
  sha256: '596f33bff80046a52144745745fe54d55e8b23659d92209f5ab7d94c1259fe6d'
});
const FRAMEWORKS = path.join(ROOT, 'Frameworks');

export async function ensureEngine() {
  const want = ['sherpa-onnx.xcframework', 'onnxruntime.xcframework'];
  if (want.every((name) => fs.existsSync(path.join(FRAMEWORKS, name, 'Info.plist')))) return;
  console.log('Fetching sherpa-onnx for iOS (45 MB), once…');
  const answer = await fetch(IOS_ENGINE.url);
  if (!answer.ok) fail(`Couldn’t fetch sherpa-onnx for iOS: ${answer.status}.`);
  const bytes = Buffer.from(await answer.arrayBuffer());
  if (crypto.createHash('sha256').update(bytes).digest('hex') !== IOS_ENGINE.sha256) fail('sherpa-onnx for iOS wasn’t the file it should be (its SHA-256 differs): not used.');
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'jester-ios-engine-'));
  try {
    const archive = path.join(work, 'ios.tar.bz2');
    fs.writeFileSync(archive, bytes);
    run('tar', ['-xjf', archive, '-C', work]);
    fs.mkdirSync(FRAMEWORKS, { recursive: true });
    const from = { 'sherpa-onnx.xcframework': 'build-ios/sherpa-onnx.xcframework', 'onnxruntime.xcframework': 'build-ios/ios-onnxruntime/1.27.0/onnxruntime.xcframework' };
    for (const name of want) {
      fs.rmSync(path.join(FRAMEWORKS, name), { recursive: true, force: true });
      fs.cpSync(path.join(work, from[name]), path.join(FRAMEWORKS, name), { recursive: true });
    }
  } finally {
    fs.rmSync(work, { recursive: true, force: true });
  }
}

function build({ destination, configuration, server, signing }) {
  run('xcodebuild', [
    '-project', PROJECT,
    '-scheme', 'JesterPhone',
    '-configuration', configuration,
    '-destination', destination,
    '-derivedDataPath', DERIVED,
    ...signing,
    '-quiet',
    `JESTER_SERVER=${server}`,
    'build'
  ]);
}

async function main(args) {
  await ensureEngine();
  const simulator = args.includes('--simulator');
  const at = args.indexOf('--device');
  const named = at >= 0 ? args[at + 1] || '' : '';
  const server = serverAddress();
  if (!server) {
    console.log('No server address: this Mac isn’t linked to his server, and JESTER_SERVER isn’t set. The app will ask for it when it opens.');
  } else {
    console.log(`His server: ${server}`);
  }

  if (simulator) {
    const phone = simulatorPhone();
    if (!phone) fail('No iPhone simulator is installed (Xcode › Settings › Components).');
    console.log(`Simulator: ${phone.name} (${phone.udid})`);
    if (phone.state !== 'Booted') run('xcrun', ['simctl', 'boot', phone.udid]);
    build({ destination: `id=${phone.udid}`, configuration: 'Debug', server, signing: [] });
    const app = path.join(DERIVED, 'Build/Products/Debug-iphonesimulator/Jester.app');
    run('xcrun', ['simctl', 'install', phone.udid, app]);
    run('xcrun', ['simctl', 'launch', '--terminate-running-process', phone.udid, BUNDLE_ID]);
    console.log('\nJester is open in the simulator.');
    return;
  }

  const { phone, problem } = pickPhone(devicectlDevices(), named);
  if (!phone) fail(problem);
  const name = phone.deviceProperties?.name || 'the iPhone';
  console.log(`iPhone: ${name} (iOS ${phone.deviceProperties?.osVersionNumber || '?'})`);
  if (phone.deviceProperties?.developerModeStatus && phone.deviceProperties.developerModeStatus !== 'enabled') {
    fail(`Developer Mode is off on ${name}: Settings › Privacy & Security › Developer Mode, then run this again.`);
  }
  build({
    destination: `id=${phone.hardwareProperties.udid}`,
    configuration: 'Release',
    server,
    signing: ['-allowProvisioningUpdates', '-allowProvisioningDeviceRegistration']
  });
  const app = path.join(DERIVED, 'Build/Products/Release-iphoneos/Jester.app');
  run('xcrun', ['devicectl', 'device', 'install', 'app', '--device', phone.identifier, app]);
  const opened = spawnSync('xcrun', ['devicectl', 'device', 'process', 'launch', '--device', phone.identifier, '--terminate-existing', BUNDLE_ID], { stdio: 'inherit' });
  if (opened.status !== 0) {
    console.log(`\nJester is on ${name}, but didn’t open: unlock it and open him from the Home Screen. If iOS says the developer isn’t trusted: Settings › General › VPN & Device Management › your Apple account › Trust.`);
    return;
  }
  console.log(`\nJester is open on ${name}.`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main(process.argv.slice(2));

/**
 * `npm run apns-key -- <AuthKey_KEYID.p8>`: Apple's key for his iPhone app's notifications (main/apns.js), put where
 * Jester looks for it, <userData>/apns/. Apple gives the file once (developer.apple.com › Certificates, IDs & Profiles
 * › Keys › +, "Apple Push Notifications service (APNs)"), named with the key's id, which is how Jester knows the id:
 * keep the name Apple gave it.
 *
 * The key is a secret: it's never put in the repo, and this never sends it anywhere itself.
 *
 *   npm run apns-key -- ~/Downloads/AuthKey_ABC123DEFG.p8            checked, and copied in for Jester on this Mac
 *   npm run apns-key -- ~/Downloads/AuthKey_ABC123DEFG.p8 --server   checked, and the commands that put it on his
 *                                                                    server printed, to run yourself
 *   … --host <ssh name>   the server's name for ssh (default jester-server, or JESTER_SSH)
 *   … --to <folder>       another folder than this Mac's Jester's
 *
 * Jester looks for the key again each minute while he has none, so nothing needs restarting.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { keyIdOf, keyIn } from '../src/main/apns.js';

/** Where Jester keeps his things on this computer (Electron's userData for "Jester"), and his key there. */
export function localDir({ platform = process.platform, home = os.homedir(), env = process.env } = {}) {
  if (platform === 'darwin') return path.join(home, 'Library/Application Support/Jester/apns');
  if (platform === 'win32') return path.join(env.APPDATA || path.join(home, 'AppData/Roaming'), 'Jester/apns');
  return path.join(env.XDG_CONFIG_HOME || path.join(home, '.config'), 'Jester/apns');
}

/** A key file checked: {keyId} if it's Apple's, named as Apple names it, else {problem} in words. */
export function checkKey(file, text) {
  const keyId = keyIdOf(file);
  if (!keyId) return { problem: `“${path.basename(String(file))}” isn’t named as Apple names the key (AuthKey_ followed by its 10-character id, .p8). Keep the name Apple gave it: that’s how Jester knows its id.` };
  const { key, why } = keyIn(text);
  if (!key) return { problem: why };
  return { keyId };
}

/** The commands that put the key on his server (its Jester's userData is ~/.config/Jester there), for the user to run. */
export function serverCommands(file, { keyId = keyIdOf(file), host = 'jester-server' } = {}) {
  const quoted = `'${String(file).replace(/'/g, `'\\''`)}'`;
  const name = `AuthKey_${keyId}.p8`;
  return [
    `ssh ${host} 'mkdir -p ~/.config/Jester/apns && chmod 700 ~/.config/Jester/apns'`,
    `scp ${quoted} ${host}:.config/Jester/apns/${name}`,
    `ssh ${host} 'chmod 600 ~/.config/Jester/apns/${name}'`
  ];
}

function main(args) {
  const valueOf = (flag) => {
    const at = args.indexOf(flag);
    return at >= 0 ? args[at + 1] || '' : '';
  };
  const file = args.find((arg, at) => !arg.startsWith('--') && !['--host', '--to'].includes(args[at - 1]));
  if (!file) {
    console.error('Which key? npm run apns-key -- ~/Downloads/AuthKey_ABC123DEFG.p8 [--server]');
    process.exit(1);
  }
  const full = path.resolve(file.replace(/^~(?=\/)/, os.homedir()));
  let text;
  try {
    text = fs.readFileSync(full, 'utf8');
  } catch (err) {
    console.error(`Couldn’t read ${full}: ${err.message}`);
    process.exit(1);
  }
  const { keyId, problem } = checkKey(full, text);
  if (problem) {
    console.error(problem);
    process.exit(1);
  }
  console.log(`Apple’s key ${keyId}: it reads as one (ES256).`);

  if (args.includes('--server')) {
    console.log('\nTo put it on his server, run these (nothing’s been sent):\n');
    for (const command of serverCommands(full, { keyId, host: valueOf('--host') || process.env.JESTER_SSH || 'jester-server' })) console.log(`  ${command}`);
    console.log('\nHe finds it within a minute; the server’s log then says “push: APNs key … found”.');
    return;
  }

  const dir = valueOf('--to') ? path.resolve(valueOf('--to')) : localDir();
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const into = path.join(dir, path.basename(full));
  fs.copyFileSync(full, into);
  fs.chmodSync(into, 0o600);
  // Newest is the one used (apns.js findKey): a copy may keep the download's time.
  fs.utimesSync(into, new Date(), new Date());
  const others = fs.readdirSync(dir).filter((name) => keyIdOf(name) && name !== path.basename(full));
  console.log(`Copied to ${into}. Jester here finds it within a minute.`);
  if (others.length) console.log(`Older keys are there too (${others.join(', ')}): the newest is used. Remove those Apple has revoked.`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main(process.argv.slice(2));

/**
 * His server, frozen: its process there, and doing nothing at all. A button can't restart that, as the button's asked
 * of the very process that's stuck, and systemd starts again only one that's ended. So a small process beside him
 * hears from him every few seconds, and ends him once he's said nothing for a minute and a half: his service then
 * starts him again (setup.sh: Restart=always).
 *
 * It counts its own looks, never the clock: a server put to sleep and woken, or one so loaded that neither runs, has
 * both of them stopped, and neither is late. He's never quiet for that long at work: what takes a while (his voice,
 * a recognizer loading) is seconds.
 *
 * Only on his server, and only with a service over him (systemd sets INVOCATION_ID): ended with none, he'd stay ended.
 */

import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

/** How often he says he's there, and it looks. */
const BEAT_MS = 5000;
/** Looks in a row with nothing heard: a minute and a half. */
const MISSES = 18;

/**
 * The watching itself, in its own process. Its input closing is him ending, as he does to restart: it goes too.
 * @param {{input:NodeJS.ReadableStream, end:() => void, exit:() => void, beatMs?:number, misses?:number, log?:Function}} deps
 */
export function watchOver({ input, end, exit, beatMs = BEAT_MS, misses = MISSES, log = () => undefined }) {
  let missed = 0;
  const timer = setInterval(() => {
    missed += 1;
    if (missed < misses) return;
    clearInterval(timer);
    log(`nothing from him in ${Math.round((misses * beatMs) / 1000)} s: he's frozen, so he's ended and started again`);
    end();
    exit();
  }, beatMs);
  input.on('data', () => (missed = 0));
  input.on('end', () => (clearInterval(timer), exit()));
  input.on('error', () => (clearInterval(timer), exit()));
  input.resume();
  return () => clearInterval(timer);
}

/** Starts it, and tells it he's there from here on. Returns how to stop it. */
export function startWatchdog({ execPath = process.execPath, env = process.env, pid = process.pid, beatMs = BEAT_MS, misses = MISSES, spawnImpl = spawn, log = () => undefined } = {}) {
  let child = null;
  try {
    child = spawnImpl(execPath, [fileURLToPath(import.meta.url), String(pid), String(beatMs), String(misses)], { env: { ...env, ELECTRON_RUN_AS_NODE: '1' }, stdio: ['pipe', 'ignore', 'inherit'] });
  } catch (err) {
    log('watchdog: couldn’t be started:', err.message);
    return () => undefined;
  }
  const beat = setInterval(() => child.stdin.writable && child.stdin.write('.'), beatMs);
  beat.unref?.();
  const over = (why) => {
    clearInterval(beat);
    if (why) log(`watchdog: gone (${why}): he goes on without it`);
  };
  child.on('error', (err) => over(err.message));
  child.on('exit', (code, signal) => over(stopped ? '' : signal || `exit ${code}`));
  child.stdin.on('error', () => undefined);
  // Nothing of his waits on it.
  child.unref?.();
  child.stdin.unref?.();
  let stopped = false;
  log('watchdog: watching over him');
  return () => {
    stopped = true;
    clearInterval(beat);
    child.stdin.end();
  };
}

// Run as its own process: node server-watchdog.js <his pid> <beat> <misses>.
if (process.argv[1] === fileURLToPath(import.meta.url) && Number(process.argv[2]) > 1) {
  const pid = Number(process.argv[2]);
  watchOver({
    input: process.stdin,
    beatMs: Number(process.argv[3]) || BEAT_MS,
    misses: Number(process.argv[4]) || MISSES,
    // His own parent still, or he's ended and the number may be another's.
    end: () => {
      if (process.ppid !== pid) return;
      try {
        process.kill(pid, 'SIGKILL');
      } catch {
        /* ended already */
      }
    },
    exit: () => process.exit(0),
    log: (line) => console.error(`[jester] watchdog: ${line}`)
  });
}

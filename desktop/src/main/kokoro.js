/**
 * Jester's own voice (voice/service.js) from the main process's side: Kokoro, on
 * this computer.
 *
 * The model holds about a gigabyte while it's loaded, so it's loaded when
 * someone starts talking to him (warm) or he has something to say, and let go
 * after IDLE_MS without a line. Loading takes under half a second, about what it
 * takes to say his name.
 *
 * Not on a server, which has the memory to spare and takes four times as long to
 * load it (2.4 s on his, 2026-11-21: the first line after three quiet minutes
 * waited for that every time). There it's kept (`idleMs: null`).
 */

import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { startEngine } from './voice/engine.js';
import { kokoroInstalled, voiceNamed } from './voice/voices.js';

const SERVICE = path.join(path.dirname(fileURLToPath(import.meta.url)), 'voice/service.js');

/**
 * @param {object} deps  as startEngine's, and:
 * @param {number} [deps.threads]  how many make a line; the service decides, without (voices.js kokoroThreads)
 */
export function startKokoro({ installed = kokoroInstalled, threads = 0, ...deps }) {
  return startEngine({
    name: 'Kokoro',
    service: SERVICE,
    installed,
    start: (named) => {
      const { accent } = voiceNamed(named);
      return { for: accent, message: { accent, ...(threads > 0 ? { threads } : {}) } };
    },
    // Made whole, a sentence at a time: `stream` is nothing to it.
    say: (named, { tight, speed }) => ({ sid: voiceNamed(named).sid, ...(tight ? { tight: true } : {}), ...(speed === 1 ? {} : { speed }) }),
    ...deps
  });
}

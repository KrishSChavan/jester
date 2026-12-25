/**
 * Jester's other voice (voice/phonon-service.js) from the main process's side: Gradium's Phonon, on this computer.
 * It's 8 times as quick as it's said on one thread of an M4 Pro (2026-12-25), and made as it goes, so he's heard
 * before the line's done. It can't be sped up or slowed: how he paces himself to someone's mood (mood.js) is Kokoro's.
 */

import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { startEngine } from './voice/engine.js';
import { phononDir, phononInstalled, PHONON_VOICES } from './voice/voices.js';

const SERVICE = path.join(path.dirname(fileURLToPath(import.meta.url)), 'voice/phonon-service.js');
const named = (id) => PHONON_VOICES.find((voice) => voice.id === id) || PHONON_VOICES[0];

/** @param {object} deps  as startEngine's; `dir`: where the model is */
export function startPhonon({ installed = phononInstalled, dir = phononDir(), ...deps }) {
  return startEngine({
    name: 'Phonon',
    service: SERVICE,
    installed,
    start: () => ({ for: 'en', message: { dir } }),
    say: (id, { tight, stream }) => ({ voice: named(id).file, ...(tight ? { tight: true } : {}), ...(stream ? { stream: true } : {}) }),
    ...deps
  });
}

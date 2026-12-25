/**
 * His voice, whichever makes it: Kokoro (kokoro.js), or Phonon (phonon.js) when one of its voices is the one asked
 * for. The same shape as either of them, so the speaker, the cloud link and Settings needn't know which.
 *
 * Phonon not here, not starting, or failing before a line's first sound, it's Kokoro's George: he's never silent for
 * want of it. Failing part-way through one, the computer's voice finishes it, as when any sound of his can't be played.
 */

import { DEFAULT_VOICE, voiceChosen } from './voices.js';

/**
 * @param {object} deps
 * @param {ReturnType<typeof import('../kokoro.js').startKokoro>} deps.kokoro
 * @param {ReturnType<typeof import('../phonon.js').startPhonon>} deps.phonon
 * @param {() => string|undefined} [deps.voice]  the one Settings names
 */
export function createEngines({ kokoro, phonon, voice = () => undefined, log = () => undefined }) {
  const isPhonon = (named) => voiceChosen(named).engine === 'phonon' && phonon.state === 'ready';
  /** The engine for a voice, and the voice to ask it for. */
  const engineFor = (named = voice()) => (isPhonon(named) ? { engine: phonon, named } : { engine: kokoro, named: voiceChosen(named).engine === 'phonon' ? DEFAULT_VOICE : named });
  return {
    get state() {
      return engineFor().engine.state;
    },
    get loaded() {
      return engineFor().engine.loaded;
    },
    /** Its sound comes as it's made (`stream`), so there's no need to cut a sentence to hear it sooner. */
    get streams() {
      return isPhonon(voice());
    },
    warm(named) {
      const asked = engineFor(named);
      asked.engine.warm(asked.named);
    },
    async sound(text, options = {}) {
      const { engine, named } = engineFor(options.voice);
      if (engine === kokoro) return kokoro.sound(text, { ...options, voice: named });
      const sound = await phonon.sound(text, { ...options, voice: named }).catch((err) => void log('Phonon couldn’t say it; Kokoro does:', err.message));
      if (sound || options.signal?.aborted) return sound ?? null;
      return kokoro.sound(text, { ...options, voice: DEFAULT_VOICE });
    },
    stop() {
      phonon.stop();
      kokoro.stop();
    }
  };
}

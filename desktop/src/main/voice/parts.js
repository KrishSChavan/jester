/**
 * A sound that's played while it's still being made (phonon-service.js `stream`): its parts so far, and the rest as
 * they come. Kept whole, so that he can be paused in it and go on from the start of a phrase (speaker.js).
 */

import { wav } from './voices.js';

const HEADER = 44;

export function createParts() {
  /** @type {{bytes:Uint8Array, seconds:number}[]} */
  const list = [];
  let over = false;
  let error = null;
  let tell = () => undefined;
  let news = new Promise((resolve) => (tell = resolve));
  const told = () => {
    tell();
    news = new Promise((resolve) => (tell = resolve));
  };
  return {
    list,
    get over() {
      return over;
    },
    /** It stopped before its end. */
    get failed() {
      return !!error;
    },
    /** How long what's made of it lasts, so far. */
    get seconds() {
      return list.reduce((sum, part) => sum + part.seconds, 0);
    },
    add(part) {
      if (over) return;
      list.push(part);
      told();
    },
    /** All made; or, with an error, it stopped before the end. */
    end(failed = null) {
      if (over) return;
      over = true;
      error = failed;
      told();
    },
    /** Each part from this one on, waiting for those still to come. Throws where the making stopped. */
    async *from(index = 0) {
      for (let at = index; ; at += 1) {
        while (at >= list.length && !over) await news;
        if (at < list.length) yield list[at];
        else if (error) throw error;
        else return;
      }
    },
    /** What's made of it so far, as one sound. */
    joined() {
      const pcm = list.map(({ bytes }) => bytes.subarray(HEADER));
      const all = new Uint8Array(pcm.reduce((sum, part) => sum + part.length, 0));
      let at = 0;
      for (const part of pcm) {
        all.set(part, at);
        at += part.length;
      }
      const { bytes } = list[0];
      const rate = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint32(24, true);
      const view = new DataView(all.buffer);
      return wav(Float32Array.from({ length: all.length / 2 }, (_, index) => view.getInt16(index * 2, true) / 32768), rate);
    }
  };
}

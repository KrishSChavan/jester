/**
 * Whether what's been said so far sounds finished: Smart Turn v3.2 (Pipecat's, BSD-2-Clause), in a process of its own.
 *
 * It listens to how a turn is said, not what's said: "I think we should leave on…" trails off where "…on Friday."
 * falls. An Electron utilityProcess, as hearing and his voice are, for two reasons: it's run while he's deciding
 * whether to speak, so it mustn't hold up either of them; and sherpa-onnx has an ONNX Runtime of its own, which on
 * Windows a second one can't share a process with. This one's onnxruntime-web, compiled to WebAssembly: no native
 * code, the same file on every computer, and none of the reports to Microsoft its native builds send by default.
 *
 * Messages in:  start {model, threads} · hear {id, samples}
 * Messages out: ready {loadMs} · said {id, score, ms} · error {id?, detail}
 */

import fs from 'node:fs';
import * as ort from 'onnxruntime-web';
import { FRAMES, MELS, turnFeatures } from './features.js';

const port = process.parentPort;
let session = null;

async function say(samples) {
  const from = performance.now();
  const { logits } = await session.run({ input_features: new ort.Tensor('float32', turnFeatures(samples), [1, MELS, FRAMES]) });
  // Called logits, it's a probability already: the model ends in a sigmoid.
  return { score: logits.data[0], ms: Math.round(performance.now() - from) };
}

port.on('message', async ({ data }) => {
  try {
    if (data?.type === 'start') {
      const from = performance.now();
      ort.env.wasm.numThreads = data.threads;
      session = await ort.InferenceSession.create(fs.readFileSync(data.model), { extra: { session: { intra_op: { allow_spinning: '0' } } } });
      // Its first run is slower: not on someone's first words.
      await say(new Float32Array(1600));
      port.postMessage({ type: 'ready', loadMs: Math.round(performance.now() - from) });
    } else if (data?.type === 'hear' && session) port.postMessage({ type: 'said', id: data.id, ...(await say(data.samples)) });
  } catch (err) {
    port.postMessage({ type: 'error', id: data?.id, detail: String(err?.message || err) });
  }
});

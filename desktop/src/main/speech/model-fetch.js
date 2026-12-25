/**
 * Fetching what he hears and speaks with. The models come from sherpa-onnx's own release page: they're too big to
 * keep in git or ship inside the app, so Jester downloads them himself the first time he's opened (main.js), and
 * `npm run models` does the same from a checkout (scripts/fetch-models.mjs). Both use this.
 *
 * One at a time, in the order asked for. A download that stops is carried on from where it stopped (a `.part` file
 * beside where the model goes) rather than started over: his voice is 350 MB. An archive is unpacked beside the
 * models and moved into place whole, so a half-unpacked model is never taken for one that's there. tar unpacks the
 * .tar.bz2 archives; macOS and Windows 10+ both ship one.
 *
 * Plain Node, no Electron: the script runs it too.
 */

import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const RELEASE = 'https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models/';
/** Their spelling. */
const VOICE_RELEASE = 'https://github.com/k2-fsa/sherpa-onnx/releases/download/speaker-recongition-models/';
const TTS_RELEASE = 'https://github.com/k2-fsa/sherpa-onnx/releases/download/tts-models/';

/** Smart Turn's own, at one commit of it. */
const TURN_RELEASE = 'https://huggingface.co/pipecat-ai/smart-turn-v3/resolve/f766f81d3cfdf7737ac64aad813d91bbfd56bf93/';

/** Gradium's Phonon, its 31M English model and the British men's voices, each at one commit of it. Only this model: its others aren't for commercial use. */
const PHONON = 'https://huggingface.co/gradium/phonon-31m-en/resolve/a924866d9e6e2ad91fc3c797d3ef28587f021026/';
const PHONON_VOICE = 'https://huggingface.co/gradium/phonon-voices/resolve/6eb682034a8b7ddf8b0cc14664975b93f1bcb403/voices/';
const PHONON_FILES = [
  { file: 'config.json', release: PHONON, size: 4634, sha256: 'b5d0f88353638370d94035b7d73d7d6577c0554d78f8d7ecfd40490aae39ae85' },
  { file: 'tokenizer.json', release: PHONON, size: 277967, sha256: '691a00068fa7b989f2f3e5ae5daa2d1a5bb319f2d5360deafcfb19a8bb6e7936' },
  { file: 'model.q8.gguf', release: PHONON, size: 64512352, sha256: 'a7d9aad2cd6dc66473f24a08bc6d2939030ef4d751ef82349361fbef3272dbae' },
  { file: 'CF0NgaMwHMMrHZn0.safetensors', release: PHONON_VOICE, size: 256136, sha256: 'dc537478eaadc1a5257fcda2e3501ab81e14c111a5d95a5838f350db2afd0f1a' },
  { file: 'YyKcxPG7iIgS3jsK.safetensors', release: PHONON_VOICE, size: 256136, sha256: '3169d74b47a54d1eb15e4c243f56393abe9fe90c7e1c308ecf96ee67618b152a' },
  { file: 'zUCxzrOrugTSis03.safetensors', release: PHONON_VOICE, size: 256136, sha256: 'ff1d0735b8b45710462b1d1f846da040f970c6eb62c7c2f36dbfb8e5bde74f1e' },
  { file: 'JOW0vchyswkQUMDS.safetensors', release: PHONON_VOICE, size: 256136, sha256: 'cc9ac1107b0ffce282374a19beb7bfa95847724e6b7afbac991b4ae4277d5e6d' },
  { file: 'dME3IWyZBvmh1n1q.safetensors', release: PHONON_VOICE, size: 256136, sha256: '09ab315c7f4b72b4d71e66cb756184cedfb1f14d222d096e115bf95bfe7b29dc' },
  { file: 'X6NceqF285Gr04gb.safetensors', release: PHONON_VOICE, size: 256136, sha256: '4de75497fff3030168e8aa6dca23ffeb332b1bc8c25d0bf3507ceadac953ae9c' },
  { file: 'Zn7g6NxLqXlJb7Qi.safetensors', release: PHONON_VOICE, size: 256136, sha256: 'baea0ea9506f3237a5ebfc61afb7c72dbd189c5603b199ef42fbb00dbda379e0' }
];

/**
 * `file`: fetched as it is. `archive`: a .tar.bz2 that unpacks to a folder of the same name. `size`: the download,
 * in bytes, for a percentage before the server has said (2026-11-19). `sha256`: what the file has to be, or it isn't kept.
 * `folder`, `files`: several, each fetched as it is, into a folder of their own. `label`: what it is, as Settings says it.
 */
export const MODEL_FILES = Object.freeze({
  vad: { file: 'silero_vad.onnx', size: 643854, label: 'what tells speech from silence' },
  voice: { file: 'nemo_en_titanet_small.onnx', release: VOICE_RELEASE, size: 40257283, label: 'what tells your voice from anyone else’s' },
  'moonshine-tiny': { archive: 'sherpa-onnx-moonshine-tiny-en-quantized-2026-02-27.tar.bz2', size: 29858559, label: 'a small recognizer' },
  kroko: { archive: 'sherpa-onnx-streaming-zipformer-en-kroko-2025-08-06.tar.bz2', size: 57267600, label: 'a streaming recognizer' },
  'parakeet-110m': { archive: 'sherpa-onnx-nemo-parakeet_tdt_transducer_110m-en-36000-int8.tar.bz2', size: 108035095, label: 'what he hears with' },
  'parakeet-0.6b': { archive: 'sherpa-onnx-nemo-parakeet-tdt-0.6b-v2-int8.tar.bz2', size: 482440461, label: 'the Accurate recognizer' },
  // Jester's own voice (Kokoro v1.0, Apache-2.0).
  kokoro: { archive: 'kokoro-multi-lang-v1_0.tar.bz2', release: TTS_RELEASE, size: 349886476, label: 'his own voice' },
  // Pipecat's Smart Turn v3.2 (BSD-2-Clause): whether someone sounds finished (turn.js).
  turn: { file: 'smart-turn-v3.2-cpu.onnx', release: TURN_RELEASE, size: 8679182, sha256: '2bb026316b14a660486a75b1733cd3fbab8c2fd0314dc9af7be49f8cca967e4f', label: 'what tells whether you’ve finished' },
  // Gradium's Phonon 31M English (Apache-2.0): another voice for him, fetched only once one of its is chosen.
  phonon: { folder: 'phonon-31m-en', files: PHONON_FILES, size: PHONON_FILES.reduce((sum, each) => sum + each.size, 0), label: 'Phonon, his other voice' }
});

/**
 * What a new Jester fetches for himself, in the order it's useful: he can hear once the first two are here (about
 * 110 MB), tell the user's voice after the third, and speaks with the computer's voice until the last.
 */
export const FIRST_SET = Object.freeze(['vad', 'parakeet-110m', 'voice', 'kokoro']);

const folderOf = (model) => model.folder || model.archive.replace(/\.tar\.bz2$/, '');

/** The same models, fetched from somewhere else: a mirror, or a test's own server (main.js JESTER_MODELS_URL). */
export function modelsAt(base) {
  const from = String(base).replace(/\/?$/, '/');
  return Object.fromEntries(Object.entries(MODEL_FILES).map(([key, model]) => [key, { ...model, release: from, size: 0, sha256: '', ...(model.files ? { files: model.files.map(({ file }) => ({ file, release: from, size: 0, sha256: '' })) } : {}) }]));
}

/** Where a model is once fetched: its file, or the folder its archive unpacks to. */
export function modelPath(key, dir) {
  const model = MODEL_FILES[key];
  if (!model) throw new Error(`Unknown model "${key}". Known: ${Object.keys(MODEL_FILES).join(', ')}`);
  return path.join(dir, model.file || folderOf(model));
}

/** Whether a model's been fetched. */
export function modelFetched(key, dir) {
  try {
    return fs.existsSync(modelPath(key, dir));
  } catch {
    return false;
  }
}

/** Windows' own tar: one from Git or MSYS earlier on the PATH reads "C:\…" as a host called C. */
function tarProgram(platform = process.platform, env = process.env) {
  if (platform !== 'win32') return 'tar';
  const own = path.join(env.SystemRoot || env.windir || 'C:\\Windows', 'System32', 'tar.exe');
  return fs.existsSync(own) ? own : 'tar';
}

/** Unpacks a .tar.bz2 into a folder. */
export function untar(archive, into) {
  return new Promise((resolve, reject) => {
    execFile(tarProgram(), ['-xjf', archive, '-C', into], { windowsHide: true, maxBuffer: 1024 * 1024 }, (err, _out, stderr) => {
      if (!err) return resolve();
      reject(new Error(err.code === 'ENOENT' ? 'This computer has no tar to unpack it with.' : `Couldn’t unpack it: ${String(stderr || err.message).trim().split('\n').pop().slice(0, 200)}`));
    });
  });
}

/**
 * One file, to `target`, carried on from `target.part` when there's one.
 * @param {string} url
 * @param {string} target
 * @param {{fetchImpl?:typeof fetch, signal?:AbortSignal, size?:number, sha256?:string, onBytes?:(got:number, total:number) => void}} [options]
 */
export async function download(url, target, { fetchImpl = fetch, signal, size = 0, sha256 = '', onBytes = () => undefined } = {}) {
  const part = `${target}.part`;
  let have = fs.statSync(part, { throwIfNoEntry: false })?.size || 0;
  let response = await fetchImpl(url, { redirect: 'follow', signal, headers: have ? { Range: `bytes=${have}-` } : {} });
  // Nothing left to send, or a part that's no part of this file: start it over.
  if (have && response.status === 416) {
    await response.body?.cancel().catch(() => undefined);
    fs.rmSync(part, { force: true });
    have = 0;
    response = await fetchImpl(url, { redirect: 'follow', signal });
  }
  if (!response.ok) throw new Error(`The server answered ${response.status}.`);
  // A server that ignores the range sends the whole file again.
  if (have && response.status !== 206) have = 0;
  const coming = Number(response.headers.get('content-length')) || 0;
  const total = coming ? have + coming : size;
  const out = fs.openSync(part, have ? 'a' : 'w');
  let got = have;
  try {
    onBytes(got, total);
    for await (const chunk of response.body) {
      fs.writeSync(out, chunk);
      got += chunk.length;
      onBytes(got, total);
    }
  } finally {
    fs.closeSync(out);
  }
  if (coming && got !== total) throw new Error('The download stopped before the end.');
  if (sha256) {
    const hash = createHash('sha256');
    for await (const chunk of fs.createReadStream(part)) hash.update(chunk);
    if (hash.digest('hex') !== sha256 || (size && got !== size)) {
      fs.rmSync(part, { force: true });
      throw new Error('What came isn’t the file it should be.');
    }
  }
  fs.renameSync(part, target);
}

/** How long before a download that failed is tried again by itself: the network may only have been away. */
const RETRY_MS = [30 * 1000, 2 * 60 * 1000, 10 * 60 * 1000];
/** Progress is told this often at most. */
const TELL_MS = 400;

const reason = (err) => {
  const said = String(err?.cause?.code || err?.code || '');
  if (/ENOTFOUND|EAI_AGAIN|ECONNREFUSED|ECONNRESET|ENETUNREACH|ETIMEDOUT|UND_ERR/.test(said) || /fetch failed|network/i.test(String(err?.message))) return 'No connection to download it over.';
  if (said === 'ENOSPC') return 'There isn’t room on the disk for it.';
  return String(err?.message || err || 'It didn’t download.').slice(0, 200);
};

/**
 * @param {object} deps
 * @param {string} deps.dir  where models are kept
 * @param {typeof fetch} [deps.fetchImpl]
 * @param {(archive:string, into:string) => Promise<void>} [deps.unpack]
 * @param {(done:string|null) => void} [deps.onChange]  progress, or (with a model's key) one's arrived
 * @param {(...parts:any[]) => void} [deps.log]
 * @param {Record<string, {file?:string, archive?:string, folder?:string, files?:object[], release?:string, size?:number, label?:string}>} [deps.models]
 * @param {number[]} [deps.retryMs]  [] never tries again by itself
 */
export function createModelFetcher({ dir, fetchImpl = fetch, unpack = untar, onChange = () => undefined, log = () => undefined, models = MODEL_FILES, retryMs = RETRY_MS, now = Date.now }) {
  /** Keys still to fetch, the one being fetched first. */
  const queue = [];
  /** The one being fetched: { key, got, total, unpacking }. */
  let current = null;
  let error = '';
  let failures = 0;
  let running = false;
  let controller = null;
  let retry = null;
  let toldAt = 0;

  const here = (key) => {
    const model = models[key];
    return !!model && fs.existsSync(path.join(dir, model.file || folderOf(model)));
  };

  /** Tells his window: every so often as bytes come, and at once (`sure`) when something changes or arrives. */
  function tell(arrived = null, sure = false) {
    if (!arrived && !sure && now() - toldAt < TELL_MS) return;
    toldAt = now();
    onChange(arrived);
  }

  async function fetchOne(key, signal) {
    const model = models[key];
    fs.mkdirSync(dir, { recursive: true });
    if (model.files) return fetchFiles(key, model, signal);
    const name = model.file || model.archive;
    const target = path.join(dir, name);
    await download((model.release || RELEASE) + name, target, {
      fetchImpl,
      signal,
      size: model.size,
      sha256: model.sha256,
      onBytes: (got, total) => {
        current = { key, got, total, unpacking: false };
        tell();
      }
    });
    if (model.file) return;
    current = { ...current, unpacking: true };
    tell(null, true);
    // Unpacked out of the way, then moved in whole: a folder that's there is a model that's all there.
    const staging = path.join(dir, `.unpacking-${key}`);
    fs.rmSync(staging, { recursive: true, force: true });
    fs.mkdirSync(staging, { recursive: true });
    try {
      await unpack(target, staging);
      const folder = folderOf(model);
      if (!fs.existsSync(path.join(staging, folder))) throw new Error('It unpacked to something else than expected.');
      fs.rmSync(path.join(dir, folder), { recursive: true, force: true });
      fs.renameSync(path.join(staging, folder), path.join(dir, folder));
    } catch (err) {
      // An archive that won't unpack is no use kept: the next try downloads it again.
      fs.rmSync(target, { force: true });
      throw err;
    } finally {
      fs.rmSync(staging, { recursive: true, force: true });
    }
    fs.rmSync(target, { force: true });
  }

  /**
   * Several files into a folder of their own, moved into place once all of them are there. What's come of them is kept
   * for the next try, where they were being put.
   */
  async function fetchFiles(key, model, signal) {
    const staging = path.join(dir, `.fetching-${key}`);
    fs.mkdirSync(staging, { recursive: true });
    let before = 0;
    for (const { file, release, size, sha256 } of model.files) {
      const target = path.join(staging, file);
      if (!fs.existsSync(target)) {
        await download(release + file, target, {
          fetchImpl,
          signal,
          size,
          sha256,
          onBytes: (got) => {
            current = { key, got: before + got, total: model.size || 0, unpacking: false };
            tell();
          }
        });
      }
      before += fs.statSync(target).size;
    }
    fs.rmSync(path.join(dir, folderOf(model)), { recursive: true, force: true });
    fs.renameSync(staging, path.join(dir, folderOf(model)));
  }

  async function run() {
    if (running) return;
    running = true;
    clearTimeout(retry);
    retry = null;
    try {
      while (queue.length) {
        const key = queue[0];
        if (here(key)) {
          queue.shift();
          continue;
        }
        controller = new AbortController();
        current = { key, got: 0, total: models[key].size || 0, unpacking: false };
        error = '';
        tell(null, true);
        try {
          await fetchOne(key, controller.signal);
        } catch (err) {
          current = null;
          if (controller.signal.aborted) {
            log('models: stopped fetching', key);
            return;
          }
          error = reason(err);
          log('models: couldn’t fetch', key, '·', err?.message || err);
          const wait = retryMs[Math.min(failures, retryMs.length - 1)];
          failures += 1;
          if (wait !== undefined) {
            retry = setTimeout(run, wait);
            retry.unref?.();
          }
          return;
        }
        failures = 0;
        current = null;
        queue.shift();
        log('models: fetched', key);
        tell(key);
      }
    } finally {
      running = false;
      controller = null;
      tell(null, true);
    }
  }

  return {
    /** Fetches these, after any already asked for: those that aren't here. */
    want(keys) {
      for (const key of keys) {
        if (!models[key]) throw new Error(`Unknown model "${key}". Known: ${Object.keys(models).join(', ')}`);
        if (!here(key) && !queue.includes(key)) queue.push(key);
      }
      failures = 0;
      error = '';
      const going = run();
      return { state: this.state(), done: going };
    },
    /** Stops, keeping what's come so far for another time. */
    stop() {
      queue.length = 0;
      clearTimeout(retry);
      retry = null;
      controller?.abort();
      error = '';
    },
    has: here,
    get busy() {
      return running;
    },
    /** For his window: what's being fetched and how far it's got, what's waiting, and why it stopped if it did. */
    state() {
      const model = current ? models[current.key] : null;
      return {
        fetching: current
          ? {
              id: current.key,
              label: model?.label || current.key,
              got: current.got,
              total: current.total,
              percent: current.total ? Math.min(100, Math.floor((current.got / current.total) * 100)) : 0,
              unpacking: !!current.unpacking
            }
          : null,
        waiting: queue.filter((key) => key !== current?.key),
        error
      };
    }
  };
}

/** "46 of 108 MB". */
export function megabytes(got, total) {
  const mb = (bytes) => Math.round(bytes / 1048576);
  return total ? `${mb(got)} of ${mb(total)} MB` : `${mb(got)} MB`;
}

/** How a fetch stands, in a sentence, or '' when nothing's being fetched or has failed. */
export function fetchWords(state) {
  if (!state) return '';
  if (state.fetching) {
    const { label, got, total, percent, unpacking } = state.fetching;
    const more = state.waiting.length ? `, then ${state.waiting.length} more` : '';
    return unpacking ? `Unpacking ${label}${more}…` : `Downloading ${label}: ${percent}% (${megabytes(got, total)})${more}.`;
  }
  if (state.error) return `The download stopped. ${state.error}`;
  return '';
}

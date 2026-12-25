/**
 * How Jester hears: his own speech service (speech/service.js: the voice
 * detector, the speaker model, the recognizer and voiceprint.js's rules), run
 * on audio from files rather than the mic.
 *
 *   npm run hear-check                  a made-up voice (macOS `say`): taught up close, then heard across a room,
 *                                       before and after it learns from use; and another voice, to be turned away
 *   npm run hear-check -- kept          what he wasn't sure of and kept (Settings › Assistant and voice › Keep what
 *                                       he wasn't sure of), each scored against the user's own voiceprint, with
 *                                       what was said: for telling which of them were the user after all
 *   npm run hear-check -- kept <folder> the same, for recordings somewhere else
 *   npm run hear-check -- pauses        a sentence said at its own speed: read at its last pause (`early`), over 0.6 s
 *                                       after the last word; and one with a pause in the middle, heard whole
 *   npm run hear-check -- turns         whether they sound finished (turn.js, Smart Turn): sentences said whole and the
 *                                       same ones stopped part-way, in his own voices; and when what's said is over by it
 *   npm run hear-check -- training      training mode's voice side: lines "on camera" kept with their voice, and what
 *                                       that makes of it heard with after, taught up close first or never taught
 *
 * `kept` reads the user's sealed voiceprint as Jester does (Electron's safeStorage; macOS may ask to let it use
 * "Jester Safe Storage"), prints scores and words, and never the voiceprint. It decodes voices the app itself
 * wouldn't have (it turns strangers away undecoded): they're the user's own recordings, kept by their choice.
 *
 * The made-up voice says nothing about a real one's numbers; it checks that the pipeline does what the rules say:
 * a voice the voiceprint half-knows becomes theirs outright once it's been heard that way, and one it doesn't
 * know stays out whatever was learned.
 */

import { execFileSync, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = fileURLToPath(import.meta.url);
const desktop = path.resolve(path.dirname(here), '..');
const RATE = 16000;

if (!process.versions.electron) {
  const { default: electron } = await import('electron');
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  const child = spawn(electron, [here, ...process.argv.slice(2)], { stdio: 'inherit', env });
  child.on('exit', (code) => process.exit(code ?? 1));
} else {
  const { app, safeStorage, utilityProcess } = await import('electron');
  const { averageVoice, judged, MATCH, MAYBE, TEACHING_LINES, withLearned } = await import('../src/main/voiceprint.js');
  const { addressed } = await import('../src/main/wake.js');
  app.setName('Jester');
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'jester-hear-'));
  app.setPath('userData', scratch);
  app.dock?.hide();
  const args = process.argv.slice(2).filter((arg) => !arg.startsWith('-'));
  const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

  /** A WAV file's samples, 16 kHz mono, as the service takes them: 16-bit or float, the first channel. */
  function readWav(file) {
    const data = fs.readFileSync(file);
    let at = 12;
    let format = null;
    while (at + 8 <= data.length) {
      const id = data.toString('ascii', at, at + 4);
      const size = data.readUInt32LE(at + 4);
      if (id === 'fmt ') format = { tag: data.readUInt16LE(at + 8), channels: data.readUInt16LE(at + 10), rate: data.readUInt32LE(at + 12), bits: data.readUInt16LE(at + 22) };
      if (id === 'data' && format) {
        const bytes = format.bits / 8;
        const frames = Math.floor(Math.min(size, data.length - at - 8) / (bytes * format.channels));
        const samples = new Float32Array(frames);
        for (let i = 0; i < frames; i++) {
          const offset = at + 8 + i * bytes * format.channels;
          samples[i] = format.bits === 32 ? data.readFloatLE(offset) : data.readInt16LE(offset) / 32768;
        }
        if (format.rate !== RATE) throw new Error(`${path.basename(file)} is ${format.rate} Hz, not ${RATE}`);
        return samples;
      }
      at += 8 + size + (size % 2);
    }
    throw new Error(`${path.basename(file)} isn't a WAV file this reads`);
  }

  /** The speech service, as speech.js starts it, with each thing it says handed to whoever's waiting. */
  function startService() {
    const child = utilityProcess.fork(path.join(desktop, 'src/main/speech/service.js'), [], { serviceName: 'Jester speech (hear-check)', stdio: 'pipe' });
    const waiting = [];
    /** Everything it says while a recording is being gone through (hearWhole), or null. */
    let gathered = null;
    /** Told all it says (turns). */
    let onMessage = null;
    child.stderr?.on('data', (chunk) => String(chunk).trim() && console.log('   service:', String(chunk).trim()));
    child.on('message', (message) => {
      if (gathered && ['heard', 'stranger', 'error', 'early', 'resumed'].includes(message?.type)) gathered.push({ ...message, at: performance.now() });
      if (onMessage?.(message) || gathered) return;
      const at = waiting.findIndex((want) => want.types.includes(message?.type));
      if (at >= 0) waiting.splice(at, 1)[0].resolve(message);
    });
    const next = (types, ms = 30000) =>
      new Promise((resolve, reject) => {
        const want = { types, resolve };
        waiting.push(want);
        setTimeout(() => {
          const still = waiting.indexOf(want);
          if (still >= 0) {
            waiting.splice(still, 1);
            reject(new Error(`the speech service never said ${types.join(' or ')}`));
          }
        }, ms);
      });
    const post = (message) => child.postMessage(message);
    return {
      post,
      next,
      /** One utterance in, as the mic would bring it, and how he took it: heard {…} or stranger {…}. */
      async hear(samples) {
        const answer = next(['heard', 'stranger', 'error']);
        const quiet = new Float32Array(RATE * 1.5);
        const all = new Float32Array(samples.length + quiet.length);
        all.set(samples);
        for (let at = 0; at < all.length; at += 1600) post({ type: 'audio', samples: all.slice(at, at + 1600) });
        return answer;
      },
      /**
       * A real recording, which he may take as two utterances, or as one he says nothing of (speech he couldn't
       * read): how he took the longest part of it, or {type:'nothing'}. It's given `ms` after the last thing he says.
       */
      async hearWhole(samples, ms = 1500) {
        gathered = [];
        const all = new Float32Array(samples.length + RATE * 1.5);
        all.set(samples);
        for (let at = 0; at < all.length; at += 1600) post({ type: 'audio', samples: all.slice(at, at + 1600) });
        for (let seen = -1, quiet = 0; quiet < ms; quiet += 100) {
          await new Promise((resolve) => setTimeout(resolve, 100));
          if (gathered.length !== seen) quiet = 0;
          seen = gathered.length;
        }
        const said = gathered.filter((message) => !['early', 'resumed'].includes(message.type));
        gathered = null;
        return said.sort((a, b) => (b.seconds || 0) - (a.seconds || 0))[0] || { type: 'nothing' };
      },
      /**
       * An utterance at the speed it was said, as the mic brings it, then quiet: everything he says of it, each with
       * `after`, the milliseconds since its last sample went in.
       */
      async live(samples) {
        gathered = [];
        const all = new Float32Array(samples.length + RATE * 2);
        all.set(samples);
        const started = performance.now();
        let ended = 0;
        for (let at = 0; at < all.length; at += 1600) {
          post({ type: 'audio', samples: all.slice(at, at + 1600) });
          if (!ended && at + 1600 >= samples.length) ended = performance.now();
          // Kept to the clock, not to a count of waits: a late timer is caught up, as a mic's audio is.
          const due = started + ((at + 1600) / RATE) * 1000;
          await new Promise((resolve) => setTimeout(resolve, Math.max(0, due - performance.now())));
        }
        const said = gathered.map((message) => ({ ...message, after: Math.round(message.at - ended) }));
        gathered = null;
        return said;
      },
      /** What was said, whoever said it. */
      async words(samples) {
        const answer = next(['final', 'error']);
        post({ type: 'transcribe', samples });
        return (await answer).text || '';
      },
      listenTo: (fn) => (onMessage = fn),
      stop: () => child.kill()
    };
  }

  const verdict = (message) => (message.type === 'stranger' ? 'not theirs' : message.type === 'nothing' ? 'no speech' : message.type === 'error' ? `error: ${message.detail}` : message.unsure ? 'maybe theirs' : 'theirs');
  const two = (value) => (typeof value === 'number' ? value.toFixed(2) : ' -  ');

  // --- a made-up voice -------------------------------------------------------------------------------------------

  /** A fixed-seed generator, so every run degrades the same way. */
  let seed = 20261114;
  const rand = () => (seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296;
  const gauss = () => Math.sqrt(-2 * Math.log(rand() + 1e-12)) * Math.cos(2 * Math.PI * rand());
  const level = (x) => Math.sqrt(x.reduce((sum, value) => sum + value * value, 0) / x.length);
  const noisy = (x, snrDb) => {
    const noise = level(x) / 10 ** (snrDb / 20);
    return x.map((value) => value + gauss() * noise);
  };
  /** A room: noise dying away over `rt60` seconds as its echo, `wet` of it against the voice itself. */
  function room(x, rt60, wet) {
    const taps = Math.floor(rt60 * RATE);
    const echo = new Float32Array(taps);
    for (let i = 0; i < taps; i++) echo[i] = gauss() * Math.exp((-6.9 * i) / taps);
    const size = Math.sqrt(echo.reduce((sum, value) => sum + value * value, 0));
    const out = new Float32Array(x.length);
    const step = 4;
    for (let i = 0; i < x.length; i++) {
      let sum = 0;
      for (let k = step; k < taps && k <= i; k += step) sum += x[i - k] * echo[k];
      out[i] = x[i] * (1 - wet) + (sum / size) * wet * Math.sqrt(step);
    }
    return out;
  }
  const acrossTheRoom = (x) => noisy(room(x, 0.4, 0.5), 20);
  const clipOf = (voice, text) => path.join(scratch, `${voice}-${createHash('sha1').update(text).digest('hex').slice(0, 16)}.wav`);
  function say(voice, text) {
    const file = clipOf(voice, text);
    if (!fs.existsSync(file)) execFileSync('say', ['-v', voice, '-o', file, `--data-format=LEI16@${RATE}`, text]);
    return readWav(file);
  }

  async function madeUp() {
    if (process.platform !== 'darwin') throw new Error('the made-up voice needs macOS’s `say`');
    const [theirs, other] = ['Daniel', 'Karen'];
    const USE = ['Jester, what is the weather like outside right now?', 'Jester, open my Canvas bookmark and tell me what is due.', 'Jester, remind me to call my mom after class.', 'Jester, turn the volume down a little bit.', 'Hey Jester, how long should I boil an egg?', 'Jester, play some music while I finish this.'];
    const LATER = ['Jester, what time does my lecture start tomorrow?', 'Jester, write down milk and eggs on my grocery list.', 'Jester, what did we talk about yesterday afternoon?', 'Jester, tell me a joke about the ocean.', 'Jester, how far is it to the library from here?', 'Jester, set the volume to thirty percent.'];
    const service = startService();
    const ready = service.next(['ready', 'error'], 60000);
    service.post({ type: 'start', model: 'parakeet-110m' });
    console.log(`speech service: ${(await ready).model} loaded`);

    // Taught up close: five lines, as Settings has the user read them.
    service.post({ type: 'teaching', on: true });
    service.post({ type: 'listen' });
    const takes = [];
    for (const line of TEACHING_LINES) {
      const heard = await service.hear(say(theirs, line));
      if (heard.voice) takes.push(heard.voice);
    }
    if (takes.length < TEACHING_LINES.length) throw new Error(`only ${takes.length} of ${TEACHING_LINES.length} lines gave a voice`);
    const print = averageVoice(takes);
    service.post({ type: 'teaching', on: false });

    /** A run of utterances, with what's been learned so far; `learn`: keep what he says is worth keeping, as main.js does. */
    async function run(label, lines, voice, degrade, learned, { learn = false } = {}) {
      service.post({ type: 'voiceprint', print, learned });
      service.post({ type: 'listen' });
      await pause(50);
      const out = [];
      for (const line of lines) {
        const heard = await service.hear(degrade(say(voice, line)));
        const took = heard.type === 'heard' && addressed(heard.text).woken;
        if (learn && took && heard.learn && heard.voice) {
          learned = withLearned(learned, heard.voice);
          service.post({ type: 'voiceprint', print, learned });
        }
        out.push(heard);
        console.log(`   ${verdict(heard).padEnd(12)} ${two(heard.score)}${typeof heard.enrolled === 'number' && heard.score - heard.enrolled > 0.005 ? ` (${two(heard.enrolled)} by the voiceprint alone)` : ''}  ${heard.text ? JSON.stringify(heard.text) : ''}`);
      }
      const count = (kind) => out.filter((heard) => verdict(heard) === kind).length;
      console.log(`${label}: ${count('theirs')} theirs, ${count('maybe theirs')} maybe, ${count('not theirs')} turned away, of ${out.length}`);
      return { out, learned, theirs: count('theirs'), maybe: count('maybe theirs') };
    }

    console.log(`\n${theirs}, across the room, before anything's learned:`);
    const before = await run('before', LATER, theirs, acrossTheRoom, []);
    console.log(`\n${theirs}, across the room, a day's use (what's worth keeping is kept):`);
    const used = await run('in use', USE, theirs, acrossTheRoom, [], { learn: true });
    console.log(`   ${used.learned.length} ways of sounding learned`);
    console.log(`\n${theirs}, across the room, other sentences, after:`);
    const after = await run('after', LATER, theirs, acrossTheRoom, used.learned);
    console.log(`\n${other}, another voice, up close and across the room, with what was learned:`);
    const strangerNear = await run('another voice, up close', LATER.slice(0, 3), other, (x) => x, used.learned);
    const strangerFar = await run('another voice, across the room', LATER.slice(3), other, acrossTheRoom, used.learned);
    service.stop();

    const checks = [
      ['the voice taught is heard as theirs at least as often once it’s learned from use', after.theirs >= before.theirs && after.theirs + after.maybe >= before.theirs + before.maybe, `before ${before.theirs}, after ${after.theirs}`],
      ['another voice is never taken as theirs, whatever was learned', strangerNear.theirs + strangerFar.theirs === 0, `${strangerNear.theirs + strangerFar.theirs} taken as theirs`],
      ['what’s said is still read right across the room', after.out.filter((heard) => heard.type === 'heard' && addressed(heard.text).woken).length >= Math.min(after.theirs + after.maybe, 4), 'his name was lost in what was heard']
    ];
    console.log('');
    for (const [name, ok, detail] of checks) console.log(`${ok ? '  ok  ' : ' FAIL '} ${name}${ok ? '' : `: ${detail}`}`);
    console.log(`\nheard as theirs across the room: ${before.theirs}/${LATER.length} before, ${after.theirs}/${LATER.length} after learning ${used.learned.length} ways of sounding`);
    return checks.every(([, ok]) => ok);
  }

  // --- pauses ----------------------------------------------------------------------------------------------------

  /**
   * At a pause that may be the end of what's being said, he reads it and says so (`early`), so thinking can start;
   * it's only over (`heard`) once the pause has lasted, and if they go on instead he says that (`resumed`).
   */
  async function pauses() {
    if (process.platform !== 'darwin') throw new Error('this needs macOS’s `say`');
    const service = startService();
    const ready = service.next(['ready', 'error'], 60000);
    service.post({ type: 'start', model: 'parakeet-110m' });
    await ready;
    service.post({ type: 'listen' });
    await pause(50);
    const quiet = (seconds) => new Float32Array(Math.round(RATE * seconds));
    const join = (...parts) => {
      const out = new Float32Array(parts.reduce((sum, part) => sum + part.length, 0));
      let at = 0;
      for (const part of parts) {
        out.set(part, at);
        at += part.length;
      }
      return out;
    };
    /** `say` leaves quiet at each end of what it renders: the voice alone, so a pause here is the pause given. */
    const voiced = (x) => {
      const loud = (value) => Math.abs(value) > 0.01;
      let from = 0;
      let to = x.length;
      while (from < to && !loud(x[from])) from += 1;
      while (to > from && !loud(x[to - 1])) to -= 1;
      return x.slice(from, to);
    };
    const one = voiced(say('Daniel', 'Jester, what is the weather like outside right now?'));
    const first = voiced(say('Daniel', 'Jester, remind me to call my mom'));
    const second = voiced(say('Daniel', 'after my class ends tomorrow afternoon.'));
    const told = (events) => events.map((event) => `${event.type}${event.type === 'heard' && event.early ? ' (as read at the pause)' : ''} at ${event.after} ms${event.text ? ` ${JSON.stringify(event.text)}` : ''}`).join('\n      ');

    console.log('\nOne sentence, then quiet:');
    const plain = await service.live(one);
    console.log(`      ${told(plain)}`);
    console.log('\nA sentence with a 0.45 s pause in the middle of it:');
    const broken = await service.live(join(first, quiet(0.45), second));
    console.log(`      ${told(broken)}`);
    service.stop();

    const early = plain.find((event) => event.type === 'early');
    const heard = plain.find((event) => event.type === 'heard');
    const kinds = broken.map((event) => event.type);
    const whole = broken.findLast((event) => event.type === 'heard');
    const checks = [
      ['a sentence is read at its last pause, before it’s over', !!early && !!heard && early.after < heard.after, 'no `early` before `heard`'],
      ['and those are the words it’s heard as, with nothing read twice', !!early && heard?.early === true && heard.text === early.text, `early ${JSON.stringify(early?.text)}, heard ${JSON.stringify(heard?.text)}`],
      ['it’s over 0.6 s after the last word, with no reading left to wait for', !!heard && heard.after >= 500 && heard.after <= 800, `${heard?.after} ms`],
      ['a pause mid-sentence is read, and then they’re heard going on', kinds.indexOf('early') >= 0 && kinds.indexOf('resumed') > kinds.indexOf('early'), kinds.join(', ')],
      ['and the sentence is heard whole, once, both halves of it', broken.filter((event) => event.type === 'heard').length === 1 && /m[ou]m/i.test(whole?.text || '') && /tomorrow/i.test(whole?.text || ''), JSON.stringify(whole?.text)]
    ];
    console.log('');
    for (const [name, ok, detail] of checks) console.log(`${ok ? '  ok  ' : ' FAIL '} ${name}${ok ? '' : `: ${detail}`}`);
    return checks.every(([, ok]) => ok);
  }

  // --- turns -----------------------------------------------------------------------------------------------------

  /**
   * Whether they sound finished, by the real model, and when what they said is over by it, as speech.js has it.
   *
   * It goes by how a line's said, and a made-up voice says nearly every line as if it were all of it: macOS's do, and
   * most of his own (Kokoro). George, Daniel and Emma leave one hanging that is, so they're who's heard here. How often
   * it's right about a real person this can't say.
   */
  async function turns() {
    const { createTurnSense, FINISHED, TURN_SERVICE } = await import('../src/main/turn.js');
    const { TURN_MODEL } = await import('../src/main/speech/models.js');
    const { kokoroConfig, voiceNamed } = await import('../src/main/voice/voices.js');
    if (!fs.existsSync(TURN_MODEL)) throw new Error('Smart Turn isn’t downloaded: npm run models -- turn');
    let loaded;
    const ready = new Promise((resolve) => (loaded = resolve));
    const sense = createTurnSense({ fork: () => utilityProcess.fork(TURN_SERVICE, [], { stdio: 'pipe' }), model: () => TURN_MODEL, log: (line) => (console.log(line), loaded()) });
    sense.want(true);
    await ready;

    const sherpa = createRequire(import.meta.url)('sherpa-onnx-node');
    const tts = new sherpa.OfflineTts(kokoroConfig('gb'));
    const quiet = (seconds) => new Float32Array(Math.round(RATE * seconds));
    const join = (...parts) => {
      const out = new Float32Array(parts.reduce((sum, part) => sum + part.length, 0));
      parts.reduce((at, part) => (out.set(part, at), at + part.length), 0);
      return out;
    };
    /** A line in one of his voices, at the mic's rate, with nothing after its last sound. */
    const speak = (voice, text) => {
      const { samples, sampleRate } = tts.generate({ text, sid: voiceNamed(voice).sid, speed: 1, enableExternalBuffer: false });
      const step = sampleRate / RATE;
      const out = Float32Array.from({ length: Math.floor(samples.length / step) - 1 }, (_, i) => {
        const at = Math.floor(i * step);
        return samples[at] + (samples[at + 1] - samples[at]) * (i * step - at);
      });
      return out.slice(0, out.findLastIndex((value) => Math.abs(value) > 0.01) + 1);
    };
    const SAID = [['I think we should leave on Friday.', 'I think we should leave on'], ['My sister is coming to stay with us next week.', 'My sister is coming to stay with'], ['I had the best tacos of my life today.', 'I had the best tacos of my'],
      ['So I told him that it was fine.', 'So I told him that'], ['What do you think I should do about it?', 'What do you think I should'], ['We could go to the beach, or we could stay home.', 'We could go to the beach, or']];
    const right = [0, 0];
    const ms = [];
    for (const voice of ['george', 'daniel', 'emma']) {
      for (const lines of SAID) {
        for (const [part, text] of lines.entries()) {
          const said = await sense.ask(join(speak(voice, text), quiet(0.3)));
          if (said.score > FINISHED === !part) right[part] += 1;
          ms.push(said.ms);
        }
      }
    }
    ms.sort((a, b) => a - b);
    console.log(`\nsaid whole: ${right[0]} of ${ms.length / 2} sound finished; stopped part-way: ${right[1]} of ${ms.length / 2} sound unfinished; ${ms[ms.length >> 1]} ms to tell (median; slowest ${ms.at(-1)})`);

    const service = startService();
    const up = service.next(['ready', 'error'], 60000);
    service.post({ type: 'start', model: 'parakeet-110m' });
    await up;
    service.post({ type: 'turns', on: true });
    service.post({ type: 'listen' });
    let asked = null;
    service.listenTo((message) => {
      if (message?.type === 'turn') asked = sense.ask(message.samples);
      if (message?.type === 'early') asked?.then((said) => said && service.post({ type: said.score > FINISHED ? 'over' : 'hold', pause: message.pause }));
      return message?.type === 'turn';
    });
    const [whole, part, rest] = ['I had the best tacos of my life today.', 'I had the best tacos of my', 'life, at that new place.'].map((text) => speak('george', text));
    const heard = (events) => events.filter((event) => event.type === 'heard');
    const told = (events) => heard(events).map((event) => `heard at ${event.after} ms ${JSON.stringify(event.text)}`).join('\n      ') || 'nothing heard';
    const finished = await service.live(whole);
    console.log(`\nSaid whole:\n      ${told(finished)}`);
    const joined = await service.live(join(part, quiet(1), rest));
    console.log(`Stopped part-way, and gone on with after a second:\n      ${told(joined)}`);
    const left = await service.live(part);
    console.log(`Stopped part-way, and left there:\n      ${told(left)}`);
    service.stop();
    sense.want(false);
    const checks = [
      ['a sentence said whole is over before 0.6 s', heard(finished).length === 1 && heard(finished)[0].after < 550, told(finished)],
      ['stopped part-way for a second and gone on with, it’s one turn', heard(joined).length === 1 && /tacos.*place/i.test(heard(joined)[0]?.text || ''), told(joined)],
      ['stopped part-way and left, it’s over within about a second and a half', heard(left).length === 1 && heard(left)[0].after > 1300 && heard(left)[0].after < 1750, told(left)]
    ];
    console.log('');
    for (const [name, ok, detail] of checks) console.log(`${ok ? '  ok  ' : ' FAIL '} ${name}${ok ? '' : `: ${detail}`}`);
    return checks.every(([, ok]) => ok);
  }

  // --- training mode ---------------------------------------------------------------------------------------------

  /**
   * Training mode, its voice's side (voice-training.js), with a made-up voice: everything it says "on camera" is
   * taken as the camera would take the user talking, and kept, its voice and when it ended coming out with it (a
   * stranger's too, still undecoded); what that makes of the voice is then what he hears with. Two ways: taught up
   * close and then trained across the room, and never taught at all, the voiceprint made by training alone. The
   * camera's side is face-witness.js's, and its tests'.
   */
  async function training() {
    if (process.platform !== 'darwin') throw new Error('this needs macOS’s `say`');
    const { buildImpression } = await import('../src/main/voice-training.js');
    const { SYNC_FROM_MS } = await import('../src/main/face-witness.js');
    const [theirs, other] = ['Daniel', 'Karen'];
    const ON_CAMERA = ['Jester, what is the weather like outside right now?', 'Can you open my Canvas bookmark and tell me what is due?', 'Remind me to call my mom after class.', 'Turn the volume down a little bit.', 'How long should I boil an egg for?', 'Play some music while I finish this essay.', 'Yes.', 'No, that is okay.', 'Sure, go ahead.', 'What did I have on my calendar for Friday?'];
    const LATER = ['Jester, what time does my lecture start tomorrow?', 'Write down milk and eggs on my grocery list.', 'What did we talk about yesterday afternoon?', 'Tell me a joke about the ocean.', 'How far is it to the library from here?', 'Set the volume to thirty percent.'];
    const SHORT = ['Yeah.', 'Okay.', 'No thanks.', 'Yes please.'];
    const service = startService();
    const ready = service.next(['ready', 'error'], 60000);
    service.post({ type: 'start', model: 'parakeet-110m' });
    console.log(`speech service: ${(await ready).model} loaded`);
    const trainedOf = (impression) => (impression ? { centroid: Array.from(impression.centroid), exemplars: impression.exemplars.map((voice) => Array.from(voice)) } : null);

    /** How a run of lines is taken, with this voiceprint and what training made. */
    async function heardAs(label, lines, voice, degrade, print, impression) {
      service.post({ type: 'voiceprint', print, learned: [], trained: trainedOf(impression) });
      service.post({ type: 'listen' });
      await pause(50);
      const out = [];
      for (const line of lines) {
        const heard = await service.hear(degrade(say(voice, line)));
        out.push(heard);
        console.log(`   ${verdict(heard).padEnd(12)} ${two(heard.score)}${typeof heard.enrolled === 'number' && heard.score - heard.enrolled > 0.005 ? ` (${two(heard.enrolled)} by the voiceprint alone)` : ''}  ${JSON.stringify(line)}`);
      }
      const count = (kind) => out.filter((heard) => verdict(heard) === kind).length;
      console.log(`${label}: ${count('theirs')} theirs, ${count('maybe theirs')} maybe, ${count('not theirs')} turned away, of ${out.length}`);
      return { theirs: count('theirs'), maybe: count('maybe theirs'), of: out.length };
    }

    /** Training on: every line's voice kept, as voice-training.js keeps one the camera saw the user say. */
    async function train(lines, voice, degrade, print) {
      service.post({ type: 'voiceprint', print, learned: [] });
      service.post({ type: 'training', on: true });
      service.post({ type: 'listen' });
      await pause(50);
      const clips = [];
      let told = 0;
      for (const line of lines) {
        const heard = await service.hear(degrade(say(voice, line)));
        if (Array.isArray(heard.voice) && Number.isFinite(heard.endedAt) && Number.isFinite(heard.startedAt)) {
          told += 1;
          const lasted = heard.endedAt - heard.startedAt;
          // A line this long has its timing checked by the camera (face-witness.js): only those make a voiceprint.
          clips.push({ v: heard.voice, s: Math.max(0.5, lasted / 1000), ...(lasted >= SYNC_FROM_MS ? { t: 1 } : {}) });
        }
      }
      service.post({ type: 'training', on: false });
      const impression = buildImpression(clips);
      console.log(`   ${told} of ${lines.length} lines came with their voice; ${impression?.inliers ?? 0} like the rest (${impression?.timed ?? 0} long enough to check the timing of), ${impression?.exemplars.length ?? 0} ways of sounding, ${impression?.ready ? 'enough to know the voice by' : 'not yet enough to know it by'}`);
      return { impression, told };
    }

    // Taught up close, as Settings has the user read five sentences.
    service.post({ type: 'teaching', on: true });
    service.post({ type: 'listen' });
    const takes = [];
    for (const line of TEACHING_LINES) {
      const heard = await service.hear(say(theirs, line));
      if (heard.voice) takes.push(heard.voice);
    }
    service.post({ type: 'teaching', on: false });
    if (takes.length < TEACHING_LINES.length) throw new Error(`only ${takes.length} of ${TEACHING_LINES.length} lines gave a voice`);
    const print = averageVoice(takes);

    console.log(`\n${theirs}, taught up close, heard across the room before training:`);
    const before = await heardAs('before', LATER, theirs, acrossTheRoom, print, null);
    const shortBefore = await heardAs('a word or two, before', SHORT, theirs, acrossTheRoom, print, null);
    console.log(`\n${theirs}, training mode on, across the room, ${ON_CAMERA.length} lines on camera:`);
    const taught = await train(ON_CAMERA, theirs, acrossTheRoom, print);
    console.log(`\n${theirs}, across the room, after training, other sentences:`);
    const after = await heardAs('after', LATER, theirs, acrossTheRoom, print, taught.impression);
    const shortAfter = await heardAs('a word or two, after', SHORT, theirs, acrossTheRoom, print, taught.impression);
    console.log(`\n${other}, another voice, with what training made:`);
    const near = await heardAs('another voice, up close', LATER.slice(0, 3), other, (x) => x, print, taught.impression);
    const far = await heardAs('another voice, across the room', LATER.slice(3), other, acrossTheRoom, print, taught.impression);

    console.log(`\nNever taught: ${theirs}, training mode on, across the room:`);
    const alone = await train(ON_CAMERA, theirs, acrossTheRoom, null);
    // As main.js makes it: of the lines whose timing was checked.
    const made = alone.impression?.ready ? Array.from(alone.impression.anchor) : null;
    console.log(`\n${theirs}, across the room, with the voiceprint training made:`);
    const camera = made ? await heardAs('voiceprint from the camera', LATER, theirs, acrossTheRoom, made, alone.impression) : { theirs: 0, maybe: 0, of: LATER.length };
    const nearAlone = made ? await heardAs('another voice, up close', LATER.slice(0, 3), other, (x) => x, made, alone.impression) : { theirs: 0 };
    const farAlone = made ? await heardAs('another voice, across the room', LATER.slice(3), other, acrossTheRoom, made, alone.impression) : { theirs: 0 };
    service.stop();

    const checks = [
      ['while training, every line comes out with its voice and when it ended', taught.told === ON_CAMERA.length && alone.told === ON_CAMERA.length, `${taught.told} and ${alone.told} of ${ON_CAMERA.length}`],
      ['trained, the voice is heard as theirs at least as often across the room', after.theirs >= before.theirs && after.theirs + after.maybe >= before.theirs + before.maybe, `before ${before.theirs}, after ${after.theirs}`],
      ['and a word or two of theirs at least as often', shortAfter.theirs >= shortBefore.theirs, `before ${shortBefore.theirs}, after ${shortAfter.theirs}`],
      ['never taught, training alone makes a voiceprint', !!made, 'not enough to know it by'],
      ['and that voiceprint hears them as theirs', camera.theirs >= Math.ceil(LATER.length / 2), `${camera.theirs} of ${LATER.length}`],
      ['another voice is never taken as theirs, whatever training made', near.theirs + far.theirs + nearAlone.theirs + farAlone.theirs === 0, `${near.theirs + far.theirs + nearAlone.theirs + farAlone.theirs} taken as theirs`]
    ];
    console.log('');
    for (const [name, ok, detail] of checks) console.log(`${ok ? '  ok  ' : ' FAIL '} ${name}${ok ? '' : `: ${detail}`}`);
    console.log(`\nheard as theirs across the room: ${before.theirs}/${LATER.length} before training, ${after.theirs}/${LATER.length} after; a word or two ${shortBefore.theirs}/${SHORT.length} → ${shortAfter.theirs}/${SHORT.length}; from the camera alone ${camera.theirs}/${LATER.length}`);
    return checks.every(([, ok]) => ok);
  }

  // --- what was kept ---------------------------------------------------------------------------------------------

  async function kept(folder) {
    const dir = folder ? path.resolve(folder) : path.join(os.homedir(), 'Library/Application Support/Jester/heard');
    const files = fs.existsSync(dir) ? fs.readdirSync(dir).filter((file) => file.endsWith('.wav')).sort() : [];
    if (!files.length) {
      console.log(`Nothing kept in ${dir}. Turn on Settings › Assistant and voice › Keep what he wasn’t sure of, and talk to him for a while.`);
      return true;
    }
    const stored = JSON.parse(fs.readFileSync(path.join(os.homedir(), 'Library/Application Support/Jester/storage-local.json'), 'utf8'));
    const unseal = (key) => (typeof stored[key]?.sealed === 'string' ? JSON.parse(safeStorage.decryptString(Buffer.from(stored[key].sealed, 'base64'))) : null);
    const print = unseal('voiceprint');
    if (!print) throw new Error('no voiceprint: teach him your voice in Settings › Assistant and voice first');
    const learned = unseal('voiceLearned') || [];
    const service = startService();
    const ready = service.next(['ready', 'error'], 60000);
    service.post({ type: 'start', model: 'parakeet-110m' });
    await ready;
    service.post({ type: 'voiceprint', print, learned });
    service.post({ type: 'listen' });
    console.log(`${files.length} kept in ${dir}; ${learned.length} ways of sounding learned so far. MATCH ${MATCH}, MAYBE ${MAYBE}.\n`);
    console.log('then          now           score  alone  secs  said (his name?)');
    const rows = [];
    for (const file of files) {
      const samples = readWav(path.join(dir, file));
      let then = {};
      try {
        then = JSON.parse(fs.readFileSync(path.join(dir, file.replace(/\.wav$/, '.json')), 'utf8'));
      } catch {
        /* no note beside it */
      }
      const heard = await service.hearWhole(samples);
      // Whoever it was: these are the user's own recordings, and whether it was them is the question.
      const text = heard.text || (await service.words(samples));
      const named = addressed(text).woken;
      rows.push({ score: heard.score ?? 0, named, now: verdict(heard) });
      console.log(`${String(then.who === 'maybe' ? 'maybe theirs' : then.who === 'stranger' ? 'not theirs' : then.who || '?').padEnd(13)} ${verdict(heard).padEnd(13)} ${two(heard.score)}   ${two(heard.enrolled)}   ${(samples.length / RATE).toFixed(1).padStart(4)}  ${named ? '★ ' : '  '}${JSON.stringify(text.slice(0, 90))}`);
    }
    service.stop();
    const withName = rows.filter((row) => row.named);
    const scores = (list) => (list.length ? `${Math.min(...list.map((row) => row.score)).toFixed(2)}–${Math.max(...list.map((row) => row.score)).toFixed(2)}` : 'none');
    console.log(`\n★ with his name (most likely the user, to him): ${withName.length} of ${rows.length}, scoring ${scores(withName)}; ${withName.filter((row) => row.now === 'not theirs').length} of them turned away as things stand.`);
    console.log(`Without his name: ${rows.length - withName.length}, scoring ${scores(rows.filter((row) => !row.named))}.`);
    return true;
  }

  app.whenReady().then(async () => {
    let ok = false;
    try {
      ok = args[0] === 'kept' ? await kept(args[1]) : args[0] === 'pauses' ? await pauses() : args[0] === 'turns' ? await turns() : args[0] === 'training' ? await training() : await madeUp();
    } catch (err) {
      console.log(`hear-check failed: ${err.message}`);
    }
    fs.rmSync(scratch, { recursive: true, force: true });
    app.exit(ok ? 0 : 1);
  });
}

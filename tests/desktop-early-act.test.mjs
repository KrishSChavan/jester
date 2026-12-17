/**
 * Acting at the short pause (the user, 2026-12-17, after Freefall): a simple command he knows, said with his name, and
 * a plain yes or no to what he's waiting on, are taken when they've been quiet 0.3 s, not the full 0.6 s. The same
 * words heard whole aren't done twice; words that come after the pause are what's said next. The way to his talking
 * model is opened when his name is heard, free and at most once a minute.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { onlyFinishes, plain, restAfter, wholeCommand } from '../desktop/src/main/early-act.js';
import { createConversation } from '../desktop/src/main/conversation.js';
import { createModelJob, PRECONNECT_EVERY_MS, WARM_LIFE_MS } from '../desktop/src/main/model-jobs.js';
import { preconnect } from '../jester-extension/src/background/model-client.js';

const tick = () => new Promise((resolve) => setImmediate(resolve));

test('whole by its shape: the music, the volume, the brightness and a scroll; nothing that could go on', () => {
  for (const said of ['pause', 'Pause.', 'play music', 'play it', 'pause the music please', 'next song', 'next track', 'skip the song', 'skip this song', 'previous track', 'volume up', 'turn the volume down', 'turn it up', 'louder', 'a bit quieter', 'mute', 'unmute', 'brightness down', 'dimmer', 'scroll down', 'scroll up a bit', 'page down', 'please resume'])
    assert.equal(wholeCommand(said), true, said);
  // "Play", "next", "previous" and "skip" on their own are as often the start of something else (2026-12-17 review).
  for (const said of ['play', 'next', 'skip', 'previous', 'open Spotify', 'pause the video in Chrome', 'play Bohemian Rhapsody', 'next week’s meetings', 'set the volume to 30', 'text Mom', 'what’s the weather', 'turn off the lights', 'send it', ''])
    assert.equal(wholeCommand(said), false, said);
  assert.equal(plain('Pause, the VIDEO!'), 'pause the video');
});

test('what came after the pause, in their words: nothing when it’s the same, or only a please', () => {
  assert.equal(restAfter('Jester, pause', 'Jester, pause the video in Chrome'), 'the video in Chrome');
  assert.equal(restAfter('Jester, next', 'Jester, next week’s meetings'), 'week’s meetings');
  assert.equal(restAfter('Jester, pause', 'Jester, pause.'), '');
  assert.equal(restAfter('Jester, pause', 'Jester, pause please'), '');
  assert.equal(restAfter('Jester, pause', 'Jester, pause, um, thanks'), '');
  // Read again whole, the first part needn't come out letter for letter the same.
  assert.equal(restAfter('Jester pause', 'Chester, pause the video'), 'the video');
  assert.equal(restAfter('Yes.', 'Yes, but send it to Bob'), 'but send it to Bob');
});

/** A conversation on its own clock, whose commands are known when they're whole, and run as they're asked. */
function rig({ risky = async () => false, knows = async (text) => wholeCommand(text), knowsYou = () => true, knowsDelay = 0 } = {}) {
  let time = 1_000_000;
  const ran = [];
  const asked = [];
  const logged = [];
  const answers = [];
  const assistant = { asking: false, running: false, asked: null, answer: (value, when) => answers.push([value, when]), confirm: async () => true, cancel: () => undefined, reask: () => true };
  const conversation = createConversation({
    chat: async ({ text }) => (asked.push(text), { say: `About ${text}.`, do: '', new: false }),
    speaker: { say: async () => undefined, stop: () => undefined },
    memory: { add: () => undefined, current: () => [], idleFor: () => 0, startNew: () => [] },
    recollections: { keep: async () => undefined, relevant: () => [] },
    knowsYou,
    commands: {
      knows: async (text) => {
        if (knowsDelay) await new Promise((resolve) => setTimeout(resolve, knowsDelay));
        return knows(text);
      },
      risky,
      run: async (text) => (ran.push({ text, at: time }), { outcome: { ok: true, text: 'Done.' } })
    },
    assistant,
    show: () => undefined,
    log: (...parts) => logged.push(parts.join(' ')),
    now: () => time
  });
  return { conversation, ran, asked, logged, answers, assistant, pass: (ms) => (time += ms), get now() { return time; } };
}

test('a named simple command is done at the short pause, 300 ms sooner, and once', async () => {
  const j = rig();
  const startedAt = j.now - 900;
  // The speech service reads it at the 0.3 s pause; reading took 40 ms.
  await j.conversation.paused('Jester, pause.', { startedAt, afterMs: 340 });
  await tick();
  assert.deepEqual(j.ran.map((run) => run.text), ['pause.']);
  const doneAt = j.ran[0].at;
  assert.ok(j.logged.some((line) => line === 'taken at the short pause: a command he knows, 340 ms after the last word'), j.logged.join('\n'));
  // The pause lasts: 0.3 s on, the utterance is over, with the same words.
  j.pass(300);
  await j.conversation.heard('Jester, pause.', { startedAt, lag: 600 });
  await tick();
  assert.equal(j.ran.length, 1, 'not done twice');
  // Measured on the test's clock: begun when it would otherwise only have been heard whole.
  assert.equal(j.now - doneAt, 300);
  assert.equal(j.asked.length, 0, 'no model asked');
});

test('they went on after the pause: what came after is taken as said next, to him', async () => {
  const j = rig();
  const startedAt = j.now - 900;
  await j.conversation.paused('Jester, pause', { startedAt, afterMs: 330 });
  await tick();
  j.conversation.wentOn();
  j.pass(1200);
  await j.conversation.heard('Jester, pause the video in Chrome', { startedAt });
  await tick();
  assert.deepEqual(j.ran.map((run) => run.text), ['pause']);
  assert.deepEqual(j.asked, ['the video in Chrome']);
  assert.ok(j.logged.some((line) => /went on after the short pause: “the video in Chrome” is taken as said next/.test(line)));
});

test('not taken at the pause: what isn’t whole, or known, or without his name, or that asks first, or over a task', async () => {
  for (const [said, setup] of [
    ['Jester, open Spotify', {}],
    ['pause', {}],
    ['Jester, pause', { knows: async () => false }],
    ['Jester, volume up', { risky: async () => true }]
  ]) {
    const j = rig(setup);
    await j.conversation.paused(said, { startedAt: j.now - 800 });
    await tick();
    assert.deepEqual(j.ran, [], said);
  }
  const busy = rig();
  busy.assistant.running = true;
  await busy.conversation.paused('Jester, pause', { startedAt: busy.now - 800 });
  await tick();
  assert.deepEqual(busy.ran, []);
  // With no start time, there'd be no telling the whole of it from the start: left for the end.
  const untimed = rig();
  await untimed.conversation.paused('Jester, pause', {});
  await tick();
  assert.deepEqual(untimed.ran, []);
});

test('a check still under way when they go on, or when it’s heard whole, comes to nothing: done once, the usual way', async () => {
  const j = rig({ knowsDelay: 5 });
  const startedAt = j.now - 800;
  const early = j.conversation.paused('Jester, next song', { startedAt });
  j.conversation.wentOn();
  await early;
  assert.deepEqual(j.ran, []);
  const k = rig({ knowsDelay: 5 });
  const at = k.now - 800;
  const pausedK = k.conversation.paused('Jester, next song', { startedAt: at });
  const whole = k.conversation.heard('Jester, next song', { startedAt: at });
  await pausedK;
  await whole;
  await tick();
  assert.deepEqual(k.ran.map((run) => run.text), ['next song']);
});

test('a plain yes or no to leave he’s asked, at the pause; a yes begun in its first half second still isn’t one', async () => {
  const j = rig({ knowsYou: () => false });
  j.assistant.asking = true;
  j.assistant.running = true;
  j.assistant.asked = { label: 'Send it', options: [], open: false };
  await j.conversation.ask('Send it');
  await tick();
  const askedAt = j.now;
  j.pass(1500);
  // Begun 0.2 s into his asking: no yes at the pause, and none once heard whole either.
  await j.conversation.paused('Yes.', { startedAt: askedAt + 200 });
  await tick();
  assert.deepEqual(j.answers, []);
  await j.conversation.heard('Yes.', { startedAt: askedAt + 200 });
  assert.deepEqual(j.answers, []);
  // Begun after: taken at the pause, with when it began, and not again when heard whole.
  await j.conversation.paused('Yes.', { startedAt: askedAt + 700, afterMs: 320 });
  assert.deepEqual(j.answers, [[true, { startedAt: askedAt + 700 }]]);
  j.assistant.asking = false;
  j.pass(300);
  await j.conversation.heard('Yes.', { startedAt: askedAt + 700 });
  assert.equal(j.answers.length, 1);
  assert.ok(j.logged.some((line) => line === 'taken at the short pause: a plain answer to what he asked, 320 ms after the last word'));
});

test('a plain no is taken at the pause; "wait", a yes with more to it, or an open question wait for the end', async () => {
  const ask = async (asked = { label: 'Send it', options: [], open: false }) => {
    const j = rig({ knowsYou: () => false });
    Object.assign(j.assistant, { asking: true, running: true, asked });
    await j.conversation.ask(asked.label);
    await tick();
    j.pass(2000);
    return j;
  };
  for (const said of ['Nope.', 'No, thanks.', 'Nah']) {
    const no = await ask();
    await no.conversation.paused(said, { startedAt: no.now - 600 });
    assert.deepEqual(no.answers.map(([value]) => value), [false], said);
  }
  // And the words a sentence opens with, to leave that can't be taken back: "Okay… wait", "No… problem, go ahead".
  for (const said of ['Wait', 'Hold on', 'Yes, but', 'Yes, send it to', 'Okay.', 'Alright.', 'Sure.', 'Yeah.', 'No.']) {
    const j = await ask();
    await j.conversation.paused(said, { startedAt: j.now - 600 });
    assert.deepEqual(j.answers, [], said);
  }
  const open = await ask({ label: 'Which profile', options: ['Work', 'Home'], open: true });
  await open.conversation.paused('Yes', { startedAt: open.now - 600 });
  assert.deepEqual(open.answers, []);
});

test('a plain yes to a question of his in conversation is begun on at the pause', async () => {
  const j = rig();
  await j.conversation.announce('Want me to look up the tickets?');
  await tick();
  j.pass(1500);
  const startedAt = j.now - 500;
  await j.conversation.paused('Yeah.', { startedAt });
  await tick();
  assert.deepEqual(j.asked, ['Yeah.']);
  j.pass(300);
  await j.conversation.heard('Yeah.', { startedAt });
  await tick();
  assert.deepEqual(j.asked, ['Yeah.'], 'asked once');
});

test('his name heard opens the way to his talking model: free, once a minute, and counted when a request comes over it', async () => {
  let time = 50_000;
  const heads = [];
  const logged = [];
  const saved = async () => [{ id: 'c1', provider: 'anthropic', model: 'claude-haiku-5-5', key: 'secret-key', baseUrl: 'https://api.anthropic.com/v1', plan: 'paid', uses: ['talk'] }];
  const job = createModelJob({
    job: 'talk',
    local: async () => ({ model: '', uses: [] }),
    keepAlive: '2m',
    saved,
    request: async () => ({ json: { say: 'Hi.' }, provider: 'anthropic', model: 'claude-haiku-5-5' }),
    connect: (connection) => preconnect(connection, { fetchImpl: async (url, init) => (heads.push({ url, init }), new Response(null, { status: 404 })) }),
    log: (...parts) => logged.push(parts.join(' ')),
    now: () => time
  });
  const opened = await job.preconnect();
  assert.equal(opened.ok, true);
  assert.equal(heads.length, 1);
  // The front door, looked at: no key, nothing asked of a model.
  assert.equal(heads[0].url, 'https://api.anthropic.com/');
  assert.equal(heads[0].init.method, 'HEAD');
  assert.equal(JSON.stringify(heads[0].init).includes('secret-key'), false);
  // Heard again within the minute: not opened again.
  time += 20_000;
  assert.equal(await job.preconnect(), null);
  time += PRECONNECT_EVERY_MS;
  await job.preconnect();
  assert.equal(heads.length, 2);
  // The turn's request comes 2.5 s later: over the way opened ahead.
  time += 2500;
  await job({ system: 's', prompt: 'p' });
  assert.deepEqual(job.warmth(), { opened: 2, used: 1 });
  assert.ok(logged.some((line) => /^talking: asked over the way opened ahead, 2\.5 s after: 1 of 2 used$/.test(line)), logged.join('\n'));
  // A false wake: opened, and nothing came until long after, when it had closed. Not counted as used.
  time += PRECONNECT_EVERY_MS;
  await job.preconnect();
  time += WARM_LIFE_MS + 5000;
  await job({ system: 's', prompt: 'p' });
  assert.deepEqual(job.warmth(), { opened: 3, used: 1 });
});

test('nothing to open for a model on this computer, and a provider that doesn’t answer costs the turn nothing', async () => {
  assert.equal(await preconnect({ baseUrl: 'http://localhost:11434/v1' }), null);
  assert.equal(await preconnect({ baseUrl: 'not a url' }), null);
  const failed = await preconnect({ baseUrl: 'https://api.groq.com/openai/v1' }, { fetchImpl: async () => { throw new TypeError('fetch failed'); } });
  assert.equal(failed.ok, false);
  assert.equal(failed.origin, 'https://api.groq.com');
  // Too slow: given up on, quietly.
  const slow = await preconnect({ baseUrl: 'https://api.groq.com/openai/v1' }, { timeoutMs: 5, fetchImpl: (_url, init) => new Promise((_resolve, reject) => init.signal.addEventListener('abort', () => reject(new Error('aborted')))) });
  assert.equal(slow.ok, false);
});

test('“Okay… wait, change it to Friday” to a send: no yes at the pause, and the whole is no yes either', async () => {
  // 2026-12-17 review: "Okay." read at the pause sent the text the rest of the sentence took back.
  const j = rig();
  Object.assign(j.assistant, { asking: true, running: true, asked: { label: 'Send the text to Mom', options: [], open: false } });
  await j.conversation.ask('Send the text to Mom');
  await tick();
  j.pass(2000);
  const startedAt = j.now - 600;
  await j.conversation.paused('Okay.', { startedAt });
  await tick();
  assert.deepEqual(j.answers, [], 'nothing at the pause');
  j.conversation.wentOn();
  j.pass(1500);
  await j.conversation.heard('Okay, wait, change it to Friday.', { startedAt });
  await tick();
  assert.equal(j.answers.some(([value]) => value === true), false, 'never a yes');
  // A plain "Yes." still is one, at the pause.
  const k = rig();
  Object.assign(k.assistant, { asking: true, running: true, asked: { label: 'Send the text to Mom', options: [], open: false } });
  await k.conversation.ask('Send the text to Mom');
  await tick();
  k.pass(2000);
  await k.conversation.paused('Yes.', { startedAt: k.now - 600 });
  assert.deepEqual(k.answers.map(([value]) => value), [true]);
});

test('words after a command done at the pause that only finish it aren’t a request of their own', async () => {
  // 2026-12-17 review: "the music." and "a little more." went to his model on their own.
  assert.equal(onlyFinishes('the music.'), true);
  assert.equal(onlyFinishes('a little more'), true);
  assert.equal(onlyFinishes('the video in Chrome'), false);
  assert.equal(onlyFinishes(''), false);
  for (const [first, whole, done] of [
    ['Jester, pause.', 'Jester, pause the music.', 'pause.'],
    ['Jester, turn it up.', 'Jester, turn it up a little more.', 'turn it up.'],
    ['Jester, next song.', 'Jester, next song please.', 'next song.']
  ]) {
    const j = rig();
    const startedAt = j.now - 900;
    await j.conversation.paused(first, { startedAt });
    await tick();
    j.conversation.wentOn();
    j.pass(900);
    await j.conversation.heard(whole, { startedAt });
    await tick();
    assert.deepEqual(j.ran.map((run) => run.text), [done], whole);
    assert.deepEqual(j.asked, [], whole);
  }
});

test('“Jester, next… week’s meetings” and “Jester, play… Hotel California”: nothing done at the pause', async () => {
  for (const [first, whole] of [['Jester, next', 'Jester, next week’s meetings'], ['Jester, play', 'Jester, play Hotel California']]) {
    const j = rig({ knows: async () => true });
    const startedAt = j.now - 900;
    await j.conversation.paused(first, { startedAt });
    await tick();
    assert.deepEqual(j.ran, [], first);
    j.conversation.wentOn();
    j.pass(900);
    await j.conversation.heard(whole, { startedAt });
    await tick();
    // Heard whole, it's one request, as before.
    assert.deepEqual(j.ran.map((run) => run.text), [whole.replace('Jester, ', '')], whole);
  }
});

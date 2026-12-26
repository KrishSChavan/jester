/**
 * Where things belong, learned (2026-12-08): the user chose each connection's reasons to be "Written, learns, you
 * edit". Put right ("no, I meant the app"), or one connection failing where another then worked, he keeps a lesson,
 * brings it up for a request like it, and is stopped once before making the same mistake.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { alike, CORRECTION, putsRight, createLessons, wordsOf } from '../desktop/src/main/lessons.js';
import { connectionById, inSentence } from '../desktop/src/main/connections.js';
import { createConversation } from '../desktop/src/main/conversation.js';
import { createWays } from '../desktop/src/main/ways.js';

const temp = (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jester-lessons-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return path.join(dir, 'lessons.json');
};
const names = (id) => inSentence(connectionById(id)?.name || id);

test('a request’s words are what it is, without his name or filler; alike is shared words over all of them', () => {
  assert.deepEqual([...wordsOf('Jester, open up Hulu please')].sort(), ['hulu', 'open']);
  assert.equal(alike('Jester, open up Hulu please', 'open hulu'), 1);
  assert.ok(alike('open hulu in chrome', 'open hulu') >= 0.75, 'every word of the lesson is in it');
  assert.ok(alike('what’s the weather', 'open hulu') < 0.5);
  assert.equal(alike('', 'open hulu'), 0);
});

test('their words putting him right are read as such; others aren’t', () => {
  for (const said of ['no, on the projector', 'Nope, the app', 'not in Chrome', 'I meant the Messages app', 'use the app instead', 'actually, do it on my Mac', 'put it on the TV not on my Mac', 'open it in Spotify']) assert.ok(CORRECTION.test(said), said);
  for (const said of ['nothing much', 'know what, play jazz', 'notes from class', 'open Hulu', 'what about tomorrow']) assert.equal(CORRECTION.test(said), false, said);
});

test('lessons: kept on disk, the same one counted twice, the opposite one replacing it, taken back by id', (t) => {
  const file = temp(t);
  let now = Date.UTC(2026, 11, 8, 20);
  const lessons = createLessons({ file, now: () => now, names });
  assert.equal(lessons.learn({ said: 'Jester, open Hulu', wrong: 'chrome', right: 'scripts' }).said, 'open Hulu', 'without his name');
  assert.equal(lessons.learn({ said: 'open hulu', wrong: 'chrome', right: 'scripts', why: 'failed' }).times, 2);
  assert.equal(lessons.count, 1);
  assert.equal(lessons.list()[0].why, 'corrected', 'put right once, it stays a correction');
  assert.equal(lessons.learn({ said: 'x', wrong: 'chrome', right: 'chrome' }), null, 'nothing to learn from the same place');
  // Read again, as after a restart.
  const again = createLessons({ file, now: () => now, names });
  assert.equal(again.recall('open up hulu')[0].right, 'scripts');
  assert.deepEqual(again.recall('what’s the weather'), []);
  // They change their mind: Chrome it is.
  now += 60_000;
  again.learn({ said: 'open hulu', wrong: 'scripts', right: 'chrome' });
  assert.deepEqual(again.list().map((one) => `${one.wrong}→${one.right}`), ['scripts→chrome']);
  assert.equal(again.forget(again.list()[0].id), true);
  assert.equal(again.count, 0);
  assert.equal(again.forget('nope'), false);
});

test('only lessons he was put right with, or that came twice, go on the cards; any that bears goes before their words', (t) => {
  const lessons = createLessons({ file: temp(t), now: () => Date.UTC(2026, 11, 8, 20), names });
  lessons.learn({ said: 'play jazz', wrong: 'chrome', right: 'apps', why: 'failed' });
  assert.deepEqual(lessons.lines(), {}, 'one failure isn’t sure enough for the cards');
  lessons.learn({ said: 'open hulu', wrong: 'chrome', right: 'scripts' });
  assert.deepEqual(lessons.lines(), { scripts: { goodFor: ['open hulu'], badFor: [] }, chrome: { goodFor: [], badFor: ['open hulu'] } });
  const line = lessons.line(lessons.recall('open hulu please'));
  assert.match(line, /^Where things like this belong, as you’ve learned it \(go by it unless their words now say otherwise\): “open hulu” belongs with their scripts, not Chrome \(they put you right, Dec 8\)\.$/);
  assert.equal(lessons.line([]), '');
});

// A conversation whose model takes tools, with his connections and real lessons.
let ids = 0;
const says = (text, ...calls) => {
  const made = calls.map(([name, input]) => ({ id: `toolu_${++ids}`, name, input: input || {} }));
  return { text, calls: made, content: [...(text ? [{ type: 'text', text }] : []), ...made.map((call) => ({ type: 'tool_use', ...call }))] };
};
const results = (request) => request.messages.at(-1).content.map((block) => ({ ok: !block.is_error, text: block.content }));
const memoryArea = () => {
  const data = {};
  return { get: async (key) => (key in data ? { [key]: structuredClone(data[key]) } : {}), set: async (values) => void Object.assign(data, structuredClone(values)), data };
};

function jester(t, { script = [], outcomes = [] } = {}) {
  const entries = [];
  const said = [];
  const requests = [];
  const ran = [];
  const lessons = createLessons({ file: temp(t), names });
  const conversation = createConversation({
    chat: async () => ({ say: 'Asked the old way.', do: '' }),
    speaker: { say: async (line) => void said.push(line), stop: () => undefined },
    memory: {
      add: (who, text) => entries.push({ who, text }),
      take: (who, text) => entries.at(-1)?.who === who && entries.at(-1).text === text && (entries.pop(), true),
      current: () => entries.map((entry) => ({ ...entry })),
      idleFor: () => null,
      startNew: () => []
    },
    recollections: { keep: async () => undefined, relevant: () => [] },
    commands: {
      knows: async () => false,
      risky: async () => false,
      run: async (text, saidWords, context, more) => (ran.push({ text, more }), { outcome: outcomes.length ? outcomes.shift() : { ok: true, text: 'Done.' } })
    },
    assistant: { asking: false, running: false, asked: null, answer: () => undefined, cancel: () => undefined, confirm: async () => true, inquire: async () => null },
    abilities: () => ({ computer: 'Mac', chrome: true, web: true }),
    show: () => undefined,
    brain: {
      ready: async () => true,
      ask: async (request) => {
        requests.push(request);
        const next = script.shift();
        if (!next) throw new Error('the script ran out');
        return typeof next === 'function' ? next(request) : next;
      }
    },
    ways: createWays({ storage: memoryArea() }),
    connections: {
      theirs: () => ({}),
      learned: () => lessons.lines(),
      later: () => ({ ok: false }),
      recall: (words) => lessons.recall(words),
      lessonLine: (recalled) => lessons.line(recalled),
      learn: (lesson) => lessons.learn(lesson)
    },
    log: () => undefined
  });
  return { conversation, said, requests, ran, lessons };
}

test('put right after a task, he learns where it belongs, and next time is stopped once before the same mistake', async (t) => {
  const j = jester(t, {
    script: [
      says('Opening Hulu in Chrome.', ['use_browser', { task: 'Open Hulu' }]), says('Hulu’s open in Chrome.'),
      says('The app it is.', ['use_computer', { task: 'Open the Hulu app', app: 'Hulu' }]), says('Hulu’s open in its app.'),
      // A day later, the same request: he reaches for Chrome again, is stopped, and goes by the lesson.
      says('Opening Hulu.', ['use_browser', { task: 'Open Hulu' }]),
      says('', ['use_computer', { task: 'Open the Hulu app', app: 'Hulu' }]),
      says('Hulu’s open in its app.')
    ]
  });
  await j.conversation.told('open Hulu');
  assert.equal(j.lessons.count, 0, 'nothing to learn from a task that went fine');
  await j.conversation.told('no, I meant the app');
  assert.deepEqual(j.lessons.list().map(({ said, wrong, right, why }) => ({ said, wrong, right, why })), [{ said: 'open Hulu', wrong: 'chrome', right: 'apps', why: 'corrected' }]);
  // His cards say so from now on, and a request like it brings the lesson before their words.
  await j.conversation.told('open up hulu');
  const asked = j.requests[4];
  assert.match(asked.system, /Chrome \(use_browser\): .*They’ve put you right: not for “open Hulu”\./);
  assert.match(asked.prompt, /“open Hulu” belongs with their Mac’s apps, not Chrome \(they put you right/);
  assert.match(results(j.requests[5])[0].text, /^Nothing was done yet\. When they asked “open Hulu” before, Chrome was the wrong place for it and their Mac’s apps was right/);
  assert.deepEqual(j.ran.map((one) => one.more.where), ['browser', 'computer', 'computer'], 'the stopped call never ran');
  assert.equal(j.said.at(-1), 'Hulu’s open in its app.');
});

test('stopped once, the same call again goes ahead: their words may say otherwise now', async (t) => {
  const j = jester(t, {
    script: [says('', ['use_browser', { task: 'Open Hulu in Chrome' }]), says('', ['use_browser', { task: 'Open Hulu in Chrome' }]), says('It’s open in Chrome.')]
  });
  j.lessons.learn({ said: 'open hulu', wrong: 'chrome', right: 'apps' });
  await j.conversation.told('open hulu in chrome');
  assert.match(results(j.requests[1])[0].text, /^Nothing was done yet/);
  assert.equal(j.ran.length, 1);
  assert.equal(j.ran[0].more.where, 'browser');
});

test('one connection failing at it and another then doing it, in the same turn, is a lesson too, if a weaker one', async (t) => {
  const j = jester(t, {
    script: [says('', ['use_browser', { task: 'Play some jazz' }]), says('', ['use_computer', { task: 'Play some jazz on Spotify', app: 'Spotify' }]), says('Jazz is on.')],
    outcomes: [{ ok: false, text: 'There was nothing to play it with in Chrome.' }, { ok: true, text: 'Playing jazz on Spotify.' }]
  });
  await j.conversation.told('play some jazz');
  assert.deepEqual(j.lessons.list().map(({ wrong, right, why }) => ({ wrong, right, why })), [{ wrong: 'chrome', right: 'apps', why: 'failed' }]);
  assert.deepEqual(j.lessons.lines(), {}, 'not on his cards until it comes again');
});

test('a bare “no” to something, with nothing done elsewhere after, teaches nothing', async (t) => {
  const j = jester(t, { script: [says('Opening Hulu.', ['use_browser', { task: 'Open Hulu' }]), says('It’s open.'), says('Okay, I’ll leave it there.')] });
  await j.conversation.told('open Hulu');
  await j.conversation.told('no');
  assert.equal(j.lessons.count, 0);
});

test('another request that begins like a correction isn’t one', () => {
  const restaurant = 'I was thinking we could um find a good restaurant to eat at.';
  assert.equal(putsRight('No, instead change the volume to 30 and open Spotify.', restaurant), false, 'the 2026-12-25 false lesson');
  assert.equal(putsRight('no, open Spotify instead', 'open Hulu'), false, 'another app, not another place for it');
  assert.equal(putsRight('actually, what’s the weather', 'open Hulu'), false);
  // Only a place, or what was asked for again: that's putting him right.
  for (const said of ['no, on the projector', 'Nope, the app', 'not in Chrome', 'I meant the Messages app', 'use the app instead', 'actually, do it on my Mac', 'put it on the TV not on my Mac', 'open it in Spotify', 'no, open Hulu in the app', 'No, I said Hulu on the projector']) assert.ok(putsRight(said, 'open Hulu'), said);
});

test('and it teaches him nothing, though it’s done somewhere else', async (t) => {
  const j = jester(t, {
    script: [says('Opening Hulu in Chrome.', ['use_browser', { task: 'Open Hulu' }]), says('Hulu’s open.'), says('Opening it.', ['use_computer', { task: 'Open Spotify', app: 'Spotify' }]), says('Spotify’s open.')]
  });
  await j.conversation.told('open Hulu');
  await j.conversation.told('no, instead open Spotify');
  assert.deepEqual(j.ran.map((one) => one.more.where), ['browser', 'computer']);
  assert.equal(j.lessons.count, 0);
});

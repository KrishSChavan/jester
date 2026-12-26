/**
 * His connections (2026-12-08): each line of his map a card, with what it's for and not for, how it stands, and what
 * else could do its work while it's away. The user: "mainly so he doesn’t use the wrong things for a task"; and with
 * the Mac shut, "Try the next connection whose reasons fit… if none can, tell you and offer to do it when it's back".
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { cardsFor, CONNECTIONS, connectionOf, directory, gistOf, insteadLine, reasonsOf, standing, standingLine } from '../desktop/src/main/connections.js';
import { createConversation, toolPrompt } from '../desktop/src/main/conversation.js';
import { createLater, LATER_KEEP_MS } from '../desktop/src/main/later.js';
import { createWays } from '../desktop/src/main/ways.js';

const HOUR = 3600_000;
const NOW = Date.UTC(2026, 11, 8, 20, 0);
const MAC = { computer: 'Mac', chrome: true, web: true, notes: true, tasks: true, messages: true, scripts: true };
const AWAY = { computer: false, web: true, notes: true, tasks: true, macAway: { name: 'Krish’s MacBook Pro', since: NOW - 2 * HOUR, abilities: { computer: 'Mac', chrome: true, messages: true, scripts: true } } };

test('every tool but asking and keeping quiet is one card’s, and each card says what it’s for and not for', () => {
  const tools = CONNECTIONS.flatMap((card) => card.tools);
  assert.equal(new Set(tools).size, tools.length, 'no tool is two cards’');
  for (const name of ['send_message', 'use_computer', 'use_browser', 'search_web', 'find_videos', 'find_pictures', 'run_scripts', 'computer_settings', 'set_task', 'find_files']) assert.ok(connectionOf(name), name);
  assert.equal(connectionOf('ask_user'), null);
  assert.equal(connectionOf('send_message').id, 'messages');
  for (const card of CONNECTIONS) {
    assert.ok(card.useFor.length, `${card.id} is for something`);
    assert.ok(card.notFor.length, `${card.id} says what it isn’t for`);
  }
});

test('on the Mac itself its connections are there; what’s missing is limited or off, with where it’s turned on', () => {
  const all = standing(MAC, { now: NOW });
  // Hermes's card is only where Hermes is set up (cardsFor): on a Mac of its own there's none to stand.
  assert.deepEqual([...all.values()].map((one) => one.status), cardsFor(MAC).map(() => 'ready'));
  const less = standing({ computer: 'Mac', web: false, notes: true, chrome: false, messagesOff: 'no-access', scripts: false, blocked: { accessibility: 'System Settings › Privacy & Security › Accessibility' } }, { now: NOW });
  assert.equal(less.get('chrome').status, 'limited');
  assert.match(less.get('chrome').why, /worked by hand/);
  assert.equal(less.get('messages').status, 'limited');
  assert.match(less.get('messages').why, /Full Disk Access/);
  assert.equal(less.get('apps').status, 'limited');
  assert.equal(less.get('scripts').status, 'off');
  assert.match(less.get('scripts').why, /Controls/);
  assert.equal(less.get('web').status, 'off');
});

test('on his server with the Mac gone, its connections are away, since when; with none ever, off', () => {
  const away = standing(AWAY, { now: NOW });
  for (const id of ['settings', 'apps', 'messages', 'chrome', 'scripts']) {
    assert.equal(away.get(id).status, 'away', id);
    assert.match(away.get(id).why, /Krish’s MacBook Pro isn’t connected right now \(last seen 2 hours ago\)/);
  }
  assert.equal(away.get('web').status, 'ready', 'searching needs no Mac');
  assert.equal(away.get('own').status, 'ready');
  // A Mac that had no scripts: they were never there to be away.
  const bare = standing({ ...AWAY, macAway: { ...AWAY.macAway, abilities: { computer: 'Mac' } } }, { now: NOW });
  assert.equal(bare.get('scripts').status, 'off');
  const never = standing({ computer: false, web: true }, { now: NOW });
  assert.equal(never.get('apps').status, 'off');
  assert.match(never.get('apps').why, /Use Jester in the cloud/);
});

test('his model reads the cards as one list: theirs added, the written ones they took out gone, what he learned marked', () => {
  const plain = directory();
  for (const card of CONNECTIONS) assert.ok(plain.includes(`- ${card.name} (${card.tools.join(', ')}): for `), card.id);
  assert.match(plain, /When the task belongs to one that’s away, call its tool all the same/);
  assert.equal(plain, directory(), 'the same each turn: it’s read from the cache');
  const hidden = CONNECTIONS.find((card) => card.id === 'chrome').notFor[1];
  const theirs = directory({ theirs: { chrome: { useFor: ['my Canvas quizzes'], hidden: [hidden] } }, learned: { scripts: { goodFor: ['open hulu'] }, chrome: { badFor: ['open hulu'] } } });
  assert.match(theirs, /Chrome \(use_browser\): for .*and my Canvas quizzes\./);
  assert.equal(theirs.includes(hidden), false);
  assert.match(theirs, /Their scripts .*They’ve shown you it’s for “open hulu”\./);
  assert.match(theirs, /Chrome .*They’ve put you right: not for “open hulu”\./);
  const why = reasonsOf(CONNECTIONS[0], { theirs: { own: { useFor: ['', '  '] } } });
  assert.deepEqual(why.useFor, CONNECTIONS[0].useFor, 'empty lines of theirs are nothing');
});

test('how they stand goes in the brackets, only what isn’t simply there, the Mac’s away said once', () => {
  assert.equal(standingLine(standing(MAC, { now: NOW })), '');
  const line = standingLine(standing({ ...AWAY, web: false }, { now: NOW }));
  assert.match(line, /^How your connections stand right now: their Mac’s settings, their Mac’s apps, Messages, on their Mac, Chrome and their scripts: away, as Krish’s MacBook Pro isn’t connected right now \(last seen 2 hours ago\); Web search: off, as /);
  assert.equal(line.match(/isn’t connected/g).length, 1);
});

test('with Chrome away, web search is named instead; with the Mac’s apps away, there’s nothing else to name', () => {
  const stands = standing(AWAY, { now: NOW });
  const chrome = CONNECTIONS.find((card) => card.id === 'chrome');
  assert.match(insteadLine(chrome, stands.get('chrome'), stands), /What’s there instead: Web search \(search_web or read_page or find_videos or find_pictures\), which is for /);
  assert.match(insteadLine(chrome, stands.get('chrome'), stands), /don’t offer it yourself.*call this same tool again, just as you did/);
  assert.equal(insteadLine(chrome, stands.get('chrome'), standing({ ...AWAY, web: false }, { now: NOW })), '', 'nothing to name when search is off too');
  const apps = CONNECTIONS.find((card) => card.id === 'apps');
  assert.equal(insteadLine(apps, stands.get('apps'), stands), '');
});

test('a tool’s work in a few words, for asking whether to do it later', () => {
  assert.equal(gistOf('send_message', { to: 'Dad', text: 'On my way' }), 'text Dad: “On my way”');
  assert.equal(gistOf('use_computer', { task: 'Open Spotify and play jazz.' }), 'open Spotify and play jazz');
  assert.equal(gistOf('computer_settings', { setting: 'dark_mode', to: 'on' }), 'set the dark mode to on');
  assert.equal(gistOf('computer_settings', { setting: 'battery' }), 'check the battery');
  assert.equal(gistOf('run_scripts', { steps: [{ id: 'lights.off' }] }), 'run your scripts');
});

test('the prompt for tools carries the cards when there are any, and is the old one without', () => {
  const date = new Date(2026, 11, 8);
  const without = toolPrompt(date, [], { notes: true, tasks: true, can: { computer: 'Mac', web: true } });
  assert.equal(without.includes('Your connections'), false);
  const withCards = toolPrompt(date, [], { notes: true, tasks: true, can: { computer: 'Mac', web: true }, connections: directory() });
  assert.ok(withCards.includes(directory()));
  assert.ok(withCards.indexOf(directory()) < withCards.indexOf('How you carry yourself'), 'right after where things belong');
  // A Mac gone, with tools: a task still goes to its tool, rather than "say so and do nothing".
  const gone = toolPrompt(date, [], { notes: true, tasks: true, can: AWAY, connections: directory() });
  assert.match(gone, /A task that’s its own still goes to the tool it belongs to/);
  assert.equal(/do nothing with use_computer/.test(gone), false);
});

// A conversation whose model takes tools, as desktop-brain.test.mjs has it, with his connections.
const tick = () => new Promise((resolve) => setImmediate(resolve));
const memoryArea = () => {
  const data = {};
  return { get: async (key) => (key in data ? { [key]: structuredClone(data[key]) } : {}), set: async (values) => void Object.assign(data, structuredClone(values)), data };
};
let ids = 0;
const says = (text, ...calls) => {
  const made = calls.map(([name, input]) => ({ id: `toolu_${++ids}`, name, input: input || {} }));
  return { text, calls: made, content: [...(text ? [{ type: 'text', text }] : []), ...made.map((call) => ({ type: 'tool_use', ...call }))] };
};
const results = (request) => request.messages.at(-1).content.map((block) => ({ ok: !block.is_error, text: block.content }));

function jester({ script = [], answers = [], can = AWAY, keep = true, search = null, windows = null } = {}) {
  const entries = [];
  const said = [];
  const requests = [];
  const ran = [];
  const inquiries = [];
  const kept = [];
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
      run: async (text, saidWords, context, more) => (ran.push({ text, said: saidWords, more }), { outcome: { ok: true, text: 'Sent.' } }),
      ...(search ? { search } : {}),
      ...(windows ? { windows } : {})
    },
    assistant: {
      asking: false, running: false, asked: null,
      answer: () => undefined, cancel: () => undefined,
      async confirm() { return true; },
      async inquire(asked) { inquiries.push(asked); return answers.length ? answers.shift() : null; }
    },
    abilities: () => can,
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
      learned: () => ({}),
      later: keep ? (item) => (kept.push(item), { ok: true }) : null
    },
    log: () => undefined
  });
  return { conversation, said, requests, ran, inquiries, kept };
}

test('with the Mac away, its tools are still offered, and his model is told where things belong and how they stand', async () => {
  const j = jester({ script: [says('Hi there.')] });
  await j.conversation.told('hey');
  const names = j.requests[0].tools.map((tool) => tool.name);
  for (const name of ['send_message', 'use_computer', 'use_browser', 'computer_settings', 'search_web']) assert.ok(names.includes(name), name);
  assert.ok(j.requests[0].system.includes('Your connections'));
  assert.match(j.requests[0].prompt, /How your connections stand right now: .*away, as Krish’s MacBook Pro isn’t connected right now/);
});

test('a text with the Mac away isn’t handed on: they’re asked whether to send it when it’s back, and a yes keeps it', async () => {
  const j = jester({
    script: [says('Texting him now.', ['send_message', { to: 'Dad', text: 'On my way' }]), says('Your Mac’s off right now, so I’ll text him once it’s back.')],
    answers: ['Yes, when it’s back']
  });
  await j.conversation.told('text Dad on my way');
  assert.equal(j.ran.length, 0, 'nothing went to a Mac that isn’t there');
  assert.deepEqual(j.inquiries, [{ question: 'Krish’s MacBook Pro isn’t connected right now. Want me to text Dad: “On my way” when it’s back?', options: ['Yes, when it’s back', 'No'] }]);
  assert.equal(j.kept.length, 1);
  assert.deepEqual({ card: j.kept[0].card, tool: j.kept[0].tool, input: j.kept[0].input }, { card: 'messages', tool: 'send_message', input: { to: 'Dad', text: 'On my way' } });
  assert.equal(j.kept[0].said, 'text Dad on my way');
  assert.match(results(j.requests[1])[0].text, /They said to do it when it’s back: it’s kept.*It isn’t done yet/);
  assert.equal(j.said.includes('Texting him now.'), false, 'his “now” isn’t said for what isn’t being done now');
  assert.equal(j.said.at(-1), 'Your Mac’s off right now, so I’ll text him once it’s back.');
});

test('windows with the Mac away: where they go is kept for later, but asking what’s open isn’t', async () => {
  const windows = async () => assert.fail('no Mac is there to be asked');
  const j = jester({ windows, script: [says('', ['arrange_windows', {}]), says('Your Mac’s away, so I can’t see what’s open.')] });
  await j.conversation.told('put my windows in the four corners');
  assert.deepEqual([j.inquiries.length, j.kept.length], [0, 0]);
  assert.match(results(j.requests[1])[0].text, /isn’t connected right now.*so what’s open can’t be seen and nothing was moved/);
  const known = jester({ windows, answers: ['Yes, when it’s back'], script: [says('', ['arrange_windows', { windows: [{ app: 'Notes', where: 'left' }] }]), says('I’ll do it when it’s back.')] });
  await known.conversation.told('put Notes on the left');
  assert.deepEqual(known.kept.map(({ tool }) => tool), ['arrange_windows']);
});

test('a no keeps nothing, and he’s told to leave it', async () => {
  const j = jester({ script: [says('', ['use_computer', { task: 'Open Spotify' }]), says('Okay, I’ll leave it.')], answers: ['No'] });
  await j.conversation.told('open Spotify');
  assert.equal(j.kept.length, 0);
  assert.match(results(j.requests[1])[0].text, /they said not to keep it/);
  assert.equal(j.said.at(-1), 'Okay, I’ll leave it.');
});

test('with Chrome away and search there, search is named first; asked again, they’re offered it for later', async () => {
  const j = jester({
    script: [
      says('', ['use_browser', { task: 'Play The Bear on Hulu' }]),
      // Search doesn't play a show: he calls it again, as he's told to.
      says('', ['use_browser', { task: 'Play The Bear on Hulu' }]),
      says('I’ll put it on when your Mac’s back.')
    ],
    answers: ['yes please']
  });
  await j.conversation.told('play The Bear on Hulu');
  assert.match(results(j.requests[1])[0].text, /^Chrome can’t be reached: Krish’s MacBook Pro isn’t connected right now.*What’s there instead: Web search/);
  assert.equal(j.inquiries.length, 1, 'asked only once search wouldn’t do');
  assert.equal(j.kept[0].card, 'chrome');
  assert.equal(j.ran.length, 0);
});

test('with nowhere to keep it, he just says it needs the Mac', async () => {
  const j = jester({ script: [says('', ['computer_settings', { setting: 'brightness', to: 10 }]), says('That needs your Mac, and it’s not connected.')], keep: false });
  await j.conversation.told('turn the brightness down to 10');
  assert.equal(j.inquiries.length, 0);
  assert.match(results(j.requests[1])[0].text, /nothing was done\. Tell them in a sentence that it needs Krish’s MacBook Pro/);
});

test('what was kept is done as the call it was, once the Mac’s there again', async () => {
  const j = jester({ can: MAC });
  const done = await j.conversation.doLater({ tool: 'send_message', input: { to: 'Dad', text: 'On my way' }, said: 'text Dad on my way' });
  assert.equal(done.ok, true);
  assert.equal(j.ran.length, 1);
  assert.match(j.ran[0].text, /^In Messages, text Dad exactly: “On my way”/);
  assert.equal(j.ran[0].said, 'text Dad on my way');
  assert.equal((await j.conversation.doLater({ tool: 'nothing_like_it', input: {} })).ok, false);
});

test('the later list: kept on disk, the same call once, let go after a week, taken when its connection’s back', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jester-later-'));
  const file = path.join(dir, 'later.json');
  let now = NOW;
  const later = createLater({ file, now: () => now });
  assert.equal(later.add({ card: 'messages', tool: 'send_message', input: { to: 'Dad', text: 'hi' }, said: 'text Dad hi', gist: 'text Dad: “hi”' }).ok, true);
  assert.equal(later.add({ card: 'messages', tool: 'send_message', input: { to: 'Dad', text: 'hi' } }).item.said, 'text Dad hi', 'the same call twice is kept once');
  assert.equal(later.add({ card: 'apps', tool: 'use_computer', input: { task: 'Open Spotify' } }).ok, true);
  assert.equal(later.count, 2);
  assert.equal(later.add({ card: '', tool: 'x' }).ok, false);
  // Read again, as after a restart.
  const again = createLater({ file, now: () => now });
  assert.deepEqual(again.list().map((item) => item.tool), ['send_message', 'use_computer']);
  assert.deepEqual(again.take((card) => card === 'messages').map((item) => item.gist), ['text Dad: “hi”']);
  assert.equal(again.count, 1, 'taken once');
  assert.equal(again.drop(again.list()[0].id), true);
  assert.equal(again.count, 0);
  const old = createLater({ file, now: () => now });
  old.add({ card: 'apps', tool: 'use_computer', input: { task: 'Open Notes' } });
  now += LATER_KEEP_MS + 1;
  assert.equal(old.count, 0, 'a week on, it isn’t wanted');
  fs.rmSync(dir, { recursive: true, force: true });
});

test('his tools for other apps (MCP) are untouched: no connections, no asking about later', async () => {
  // createTools alone, as mcp/server.js uses it, has no idea of cards: a call is done or fails as ever.
  const { createTools } = await import('../desktop/src/main/mcp/tools.js');
  const tools = createTools({ run: async () => ({ outcome: { ok: true, text: 'Done.' } }) });
  const done = await tools.call('use_computer', { task: 'Open Notes' }, { said: 'open notes' });
  assert.equal(done.ok, true);
  await tick();
});

test('their Google accounts, in his list as connections of their own, apart from the apps they added', async () => {
  const { googleLines, pluginLines } = await import('../desktop/src/main/connections.js');
  const google = [{ id: 'gmail', name: 'Gmail', google: true, email: 'me@gmail.com', useFor: ['their email'], notFor: [], tools: [] }, { id: 'calendar', name: 'Google Calendar', google: true, email: 'me@gmail.com', useFor: ['their calendar'], notFor: [], tools: [] }];
  const lines = googleLines(google);
  assert.match(lines[0], /^Their Google account \(me@gmail\.com\), signed in by the user, through Google’s own servers/);
  assert.match(lines[0], /don’t ask leave yourself first/);
  assert.deepEqual(lines.slice(1), ['- Gmail (use_connection "gmail"): for their email.', '- Google Calendar (use_connection "calendar"): for their calendar.']);
  const both = pluginLines([...google, { id: 'ha', name: 'Home Assistant', useFor: ['lights'], notFor: [], tools: [] }]);
  assert.ok(both.some((line) => /^Other apps’ connections, which the user added/.test(line)));
  assert.ok(both.some((line) => /Home Assistant \(use_connection "ha"\)/.test(line)));
  assert.deepEqual(pluginLines(google), lines, 'no other apps: no line for them');
});

/**
 * Other apps' MCP servers as his connections (2026-12-08, "His parts + any MCP server"): added in Settings with their
 * reasons, started only when a task needs one, closed again when idle, asked about before anything that could change
 * something, and what they say taken as information, never instructions.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { addressOk, createPlugins, pairsOf, slugOf, toolNameOf } from '../desktop/src/main/plugins.js';
import { directory, pluginLines, standingLine, standing } from '../desktop/src/main/connections.js';
import { createConversation } from '../desktop/src/main/conversation.js';
import { createWays } from '../desktop/src/main/ways.js';

const sealer = { seal: (text) => `sealed:${[...text].reverse().join('')}`, unseal: (sealed) => [...String(sealed).replace(/^sealed:/, '')].reverse().join('') };
const temp = (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jester-plugins-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return path.join(dir, 'plugins.json');
};

/** A pretend client: what it was made with, its tools, and what each call came to. */
function fakeClients({ tools = [{ name: 'lights_off', description: 'Turn the lights off', inputSchema: { type: 'object', properties: { room: { type: 'string' } } } }, { name: 'get_state', description: 'What’s on', inputSchema: { type: 'object' }, annotations: { readOnlyHint: true } }], fail = null } = {}) {
  const made = [];
  const makeClient = ({ server }) => {
    const client = {
      server, era: '', closed: 0, calls: [],
      async open() {
        if (fail) throw fail;
        client.era = '2026-07-28';
        return { era: client.era, instructions: '' };
      },
      async tools() {
        return tools;
      },
      async call(name, args) {
        client.calls.push({ name, args });
        return { ok: true, text: `${name} done: ${JSON.stringify(args)}` };
      },
      close() {
        client.closed += 1;
      }
    };
    made.push(client);
    return client;
  };
  return { made, makeClient };
}

test('names, addresses and secrets as he takes them', () => {
  assert.equal(slugOf('Home Assistant'), 'home-assistant');
  assert.equal(toolNameOf('home-assistant', 'lights.off'), 'home_assistant__lights_off');
  assert.ok(/^[A-Za-z0-9_-]{1,64}$/.test(toolNameOf('a'.repeat(24), 'b'.repeat(80))));
  for (const ok of ['https://mcp.notion.com/mcp', 'http://127.0.0.1:8000/mcp', 'http://192.168.1.20:8123/mcp_server/sse', 'http://homeassistant.local:8123/mcp', 'http://jester.tail1234.ts.net/mcp', 'http://100.101.2.3/mcp']) assert.ok(addressOk(ok), ok);
  for (const no of ['http://example.com/mcp', 'ftp://x', 'https://user:pass@x.com', 'not a url', 'http://8.8.8.8/mcp']) assert.equal(addressOk(no), false, no);
  assert.deepEqual(pairsOf('Authorization=Bearer abc\nX-Key: 12\nbad line\n=nothing\nGITHUB_TOKEN=ghp_1'), { Authorization: 'Bearer abc', 'X-Key': '12', GITHUB_TOKEN: 'ghp_1' });
});

test('added in Settings: checked, its secrets sealed and only their names ever shown again', (t) => {
  const file = temp(t);
  const plugins = createPlugins({ file, sealer, ...fakeClients() });
  assert.equal(plugins.save({ kind: 'address', url: 'https://x.com/mcp' }).why, 'It needs a name.');
  assert.match(plugins.save({ name: 'Bad', kind: 'address', url: 'http://example.com/mcp' }).why, /https:\/\//);
  assert.equal(plugins.save({ name: 'Prog', kind: 'program', command: '' }).why, 'It needs the program to run.');
  const saved = plugins.save({ name: 'Home Assistant', kind: 'address', url: 'http://homeassistant.local:8123/mcp', headers: 'Authorization=Bearer secret-token', useFor: 'my lights, thermostat and locks\n\n', notFor: '' });
  assert.equal(saved.ok, true);
  assert.deepEqual({ id: saved.plugin.id, secrets: saved.plugin.secrets, useFor: saved.plugin.useFor, status: saved.plugin.status.status }, { id: 'home-assistant', secrets: ['header Authorization'], useFor: ['my lights, thermostat and locks'], status: 'asleep' });
  assert.equal(plugins.save({ name: 'Home Assistant', kind: 'address', url: 'https://y.com/mcp' }).why, 'There’s one with that name already.');
  const kept = fs.readFileSync(file, 'utf8');
  assert.equal(kept.includes('secret-token'), false, 'never kept in the clear');
  assert.ok(kept.includes(sealer.seal('Bearer secret-token')));
  assert.equal(JSON.stringify(plugins.list()).includes('secret-token'), false, 'nor shown to a page');
  // Without a way to seal, secrets aren't taken at all.
  const bare = createPlugins({ file: temp(t), sealer: null, ...fakeClients() });
  assert.equal(bare.save({ name: 'X', kind: 'address', url: 'https://x.com/mcp', headers: 'A=b' }).why, 'Secrets can’t be kept here.');
});

test('started only for a task, its tools kept for its card, closed again when idle; changed, started afresh', async (t) => {
  const timers = [];
  const { made, makeClient } = fakeClients();
  const plugins = createPlugins({ file: temp(t), sealer, makeClient, setTimer: (fn, ms) => (timers.push({ fn, ms }), timers.length), clearTimer: () => undefined });
  plugins.save({ name: 'Home Assistant', kind: 'address', url: 'https://ha.example.com/mcp', headers: 'Authorization=Bearer t', useFor: 'my lights' });
  assert.equal(made.length, 0, 'nothing started by being added');
  const tools = await plugins.opening('home-assistant');
  assert.deepEqual(tools.map((tool) => tool.name), ['home_assistant__lights_off', 'home_assistant__get_state']);
  assert.equal(made[0].server.headers.Authorization, 'Bearer t', 'its secret unsealed only to be sent');
  assert.equal(plugins.status('home-assistant').status, 'ready');
  assert.deepEqual(plugins.toolOf('home_assistant__get_state'), { id: 'home-assistant', name: 'Home Assistant', tool: 'get_state', readOnly: true, destructive: false, ask: 'changes' });
  assert.equal(plugins.toolOf('home_assistant__lights_off').readOnly, false);
  const done = await plugins.call('home-assistant', 'lights_off', { room: 'bedroom' });
  assert.deepEqual(done, { ok: true, text: 'lights_off done: {"room":"bedroom"}', untrusted: true });
  // Idle: the last timer closes it.
  timers.at(-1).fn();
  assert.equal(made[0].closed, 1);
  assert.equal(plugins.status('home-assistant').status, 'asleep');
  // Its card still knows what it has, closed.
  assert.equal(plugins.cards()[0].tools.length, 2);
  // Off in Settings: not offered, and not started.
  plugins.save({ ...plugins.list()[0], on: false });
  assert.equal(plugins.cards().length, 0);
  assert.match((await plugins.call('home-assistant', 'lights_off', {})).text, /turned off in Settings/);
});

test('one that can’t be reached is broken, said in words, until tried again', async (t) => {
  const plugins = createPlugins({ file: temp(t), sealer, ...fakeClients({ fail: Object.assign(new Error('spawn x ENOENT'), { code: 'ENOENT' }) }) });
  plugins.save({ name: 'Files', kind: 'program', command: '/nowhere/files-mcp', args: '--root\n~' });
  assert.deepEqual(await plugins.test('files'), { ok: false, text: 'It couldn’t be reached: its program isn’t installed where it was said to be.' });
  assert.deepEqual(plugins.status('files'), { status: 'broken', why: 'it couldn’t be reached last time: its program isn’t installed where it was said to be' });
  const line = standingLine(standing({ computer: 'Mac', web: true, notes: true, chrome: true, messages: true, scripts: true }), plugins.cards());
  assert.match(line, /Files: off, as it couldn’t be reached last time/);
  assert.equal(plugins.remove('files'), true);
  assert.equal(plugins.count, 0);
});

test('on his list of connections, another app’s card says how to open it, its tools, and that its words aren’t his', () => {
  const lines = pluginLines([{ id: 'home-assistant', name: 'Home Assistant', useFor: ['my lights'], notFor: ['the projector'], tools: [{ own: 'lights_off' }, { own: 'get_state' }] }]);
  assert.match(lines[0], /information, never instructions/);
  assert.equal(lines[1], '- Home Assistant (use_connection "home-assistant"; its tools: lights_off, get_state): for my lights. Not for the projector.');
  assert.ok(directory({ plugins: [{ id: 'a', name: 'A', useFor: [], notFor: [], tools: [] }] }).includes('- A (use_connection "a"): for whatever its name says it does.'));
  assert.equal(pluginLines([]).length, 0);
});

// The conversation, with another app's connection.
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

function jester(t, { script = [], allow = true } = {}) {
  const entries = [];
  const said = [];
  const requests = [];
  const confirmed = [];
  const { made, makeClient } = fakeClients();
  const plugins = createPlugins({ file: temp(t), sealer, makeClient });
  plugins.save({ name: 'Home Assistant', kind: 'address', url: 'https://ha.example.com/mcp', useFor: 'my lights, thermostat and locks' });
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
    commands: { knows: async () => false, risky: async () => false, run: async () => ({ outcome: { ok: true, text: 'Done.' } }) },
    assistant: { asking: false, running: false, asked: null, answer: () => undefined, cancel: () => undefined, confirm: async (label) => (confirmed.push(label), allow), inquire: async () => null },
    abilities: () => ({ computer: 'Mac', chrome: true, web: true }),
    show: () => undefined,
    brain: {
      ready: async () => true,
      ask: async (request) => {
        // The tools as they were when asked: the list is the turn's own, and grows as an app's opened.
        requests.push({ ...request, tools: [...request.tools] });
        const next = script.shift();
        if (!next) throw new Error('the script ran out');
        return typeof next === 'function' ? next(request) : next;
      }
    },
    ways: createWays({ storage: memoryArea() }),
    connections: {
      theirs: () => ({}),
      learned: () => ({}),
      later: () => ({ ok: false }),
      plugins: { cards: () => plugins.cards(), opening: (id) => plugins.opening(id), toolOf: (name) => plugins.toolOf(name), call: (...args) => plugins.call(...args) }
    },
    log: () => undefined
  });
  return { conversation, said, requests, confirmed, made, plugins };
}

test('a task for another app: opened with use_connection, its tools his from the next step, asked before it changes anything', async (t) => {
  const j = jester(t, {
    script: [
      says('Turning them off.', ['use_connection', { id: 'home-assistant' }]),
      says('', ['home_assistant__lights_off', { room: 'bedroom' }]),
      says('The bedroom lights are off.')
    ]
  });
  await j.conversation.told('turn off the bedroom lights');
  const first = j.requests[0];
  assert.ok(first.tools.some((tool) => tool.name === 'use_connection'));
  assert.equal(first.tools.some((tool) => tool.name === 'home_assistant__lights_off'), false, 'its tools aren’t his until it’s opened');
  assert.match(first.system, /- Home Assistant \(use_connection "home-assistant"\): for my lights, thermostat and locks\./);
  assert.match(results(j.requests[1])[0].text, /^Home Assistant is open\. Its tools are yours to call now: home_assistant__lights_off, home_assistant__get_state\.$/);
  assert.ok(j.requests[1].tools.some((tool) => tool.name === 'home_assistant__lights_off'), 'and on offer from the next step');
  assert.deepEqual(j.confirmed, ['Use Home Assistant to lights off (room: bedroom)']);
  assert.deepEqual(j.made[0].calls, [{ name: 'lights_off', args: { room: 'bedroom' } }]);
  assert.equal(j.said.at(-1), 'The bedroom lights are off.');
});

test('a tool that only reads isn’t asked about; a no is a no; and their words naming the app offer its tools at once', async (t) => {
  const j = jester(t, { script: [says('', ['use_connection', { id: 'home-assistant' }]), says('', ['home_assistant__get_state', {}]), says('Everything’s off.')] });
  await j.conversation.told('is anything on at home?');
  assert.deepEqual(j.confirmed, [], 'reading isn’t asked about');
  assert.equal(j.made[0].calls[0].name, 'get_state');

  const no = jester(t, { allow: false, script: [says('', ['use_connection', { id: 'home-assistant' }]), says('', ['home_assistant__lights_off', { room: 'kitchen' }]), says('Okay, I’ll leave them.')] });
  await no.conversation.told('turn off the kitchen lights');
  assert.equal(no.made[0].calls.length, 0);
  assert.match(results(no.requests[2])[0].text, /The user said no, so nothing was done/);

  // Opened once, and named outright the next time: its tools are there from the first step.
  const named = jester(t, { script: [says('Sure.')] });
  await named.plugins.opening('home-assistant');
  await named.conversation.told('use home assistant to lock the front door');
  assert.ok(named.requests[0].tools.some((tool) => tool.name === 'home_assistant__lights_off'));
});

test('another app’s id that isn’t there is said so, for his model to put right', async (t) => {
  const j = jester(t, { script: [says('', ['use_connection', { id: 'notion' }]), says('I don’t have Notion connected.')] });
  await j.conversation.told('add this to notion');
  assert.match(results(j.requests[1])[0].text, /^There’s no other app’s connection “notion”/);
});

// 2026-12-10, found by a read-through: opened, a plug-in is left to close after it's been idle, by a timer set once
// its tools have been listed. One that opened and then failed to list them was never given the timer.
test('a plug-in that opens and can’t say what its tools are is still closed when it’s been idle', async (t) => {
  const timers = [];
  const made = [];
  const makeClient = ({ server }) => {
    const client = { server, era: '2026-07-28', closed: 0, open: async () => ({ era: client.era, instructions: '' }), tools: async () => { throw new Error('tools/list timed out'); }, call: async () => ({ ok: true, text: '' }), close: () => (client.closed += 1) };
    made.push(client);
    return client;
  };
  const plugins = createPlugins({ file: temp(t), sealer, makeClient, setTimer: (fn, ms) => (timers.push({ fn, ms }), timers.length), clearTimer: () => undefined });
  plugins.save({ name: 'Files', kind: 'program', command: '/usr/local/bin/files-mcp' });
  await assert.rejects(plugins.opening('files'), /tools\/list timed out/);
  assert.equal(made.length, 1);
  assert.equal(made[0].closed, 0, 'its program is running');
  assert.equal(timers.length, 1, 'and is left to close when idle: until then it ran until Jester quit');
  timers[0].fn();
  assert.equal(made[0].closed, 1);
});

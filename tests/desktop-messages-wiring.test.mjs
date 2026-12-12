// 2026-12-04: Messages wired through Jester: his tools (mcp/tools.js), commands that didn't come through them
// (messages/intents.js), the desktop agent's enter_code and its scrubbed screens (agent/host.js), the Chrome link's
// code handoff on both sides, the extension's enter_code tool, Settings' permission rows, and what the conversation
// keeps of a text announced. Every text, code and person here is made up; nothing is sent.
import test from 'node:test';
import assert from 'node:assert/strict';
import { classify, describeAction, validateAction } from '../desktop/src/main/agent/actions.js';
import { codeBoxes, createDesktopHost, pageHost, scrubbedSnapshot } from '../desktop/src/main/agent/host.js';
import { systemPrompt } from '../desktop/src/main/agent/prompt.js';
import { createChromeLink } from '../desktop/src/main/chrome-link.js';
import { createConversation } from '../desktop/src/main/conversation.js';
import { createTools } from '../desktop/src/main/mcp/tools.js';
import { createCodes } from '../desktop/src/main/messages/codes.js';
import { aboutThem, directSpeech, messageIntent } from '../desktop/src/main/messages/intents.js';
import { createVoiceRunner } from '../desktop/src/main/voice-runner.js';
import { permissionItems, refusal } from '../desktop/src/main/permission-list.js';
import { abilitiesPart } from '../desktop/src/main/abilities.js';
import { agentTools, checkInput } from '../jester-extension/src/common/agent-tools.js';
import { agentSystemPrompt } from '../jester-extension/src/background/browser-agent.js';
import { createDesktopLink } from '../jester-extension/src/background/desktop-link.js';

const pause = (ms = 0) => new Promise((resolve) => setTimeout(resolve, ms));

// ---------------------------------------------------------------------------------------------------------------
// His tools
// ---------------------------------------------------------------------------------------------------------------

test('his texting tools are offered only with Messages readable; send_message goes to Messages itself', async () => {
  const asked = [];
  const tasks = [];
  const kit = createTools({
    run: async (sentence, more) => (tasks.push({ sentence, more }), { outcome: { ok: true, text: 'Done.' } }),
    messages: async (request) => (asked.push(request), { ok: true, text: `did ${request.op}`, ...(request.op === 'with' ? { untrusted: true } : {}) }),
    ways: { find: (who) => (who === 'Dad' ? 'the contact Sandeep Chavan' : ''), lines: () => [] }
  });
  const names = (state) => kit.defs(state, { internal: true }).map((tool) => tool.name);
  assert.equal(names({ computer: true, mac: true }).includes('read_messages'), false, 'no reading without Messages on');
  assert.ok(names({ computer: true, mac: true }).includes('send_message'), 'sending is always there, by hand if need be');
  for (const name of ['reply_message', 'read_messages', 'find_contact', 'say_code']) assert.ok(names({ computer: true, mac: true, messages: true }).includes(name), name);
  const sent = await kit.call('send_message', { to: 'Dad', text: 'What time will you be home?' }, { overheard: true });
  assert.deepEqual(asked[0], { op: 'send', to: 'Dad', text: 'What time will you be home?', meant: 'Sandeep Chavan', tainted: true });
  assert.equal(sent.text, 'did send');
  assert.equal(tasks.length, 0, 'never through the Messages window by hand while Messages is on');
  const read = await kit.call('read_messages', { what: 'conversation', who: 'Trisha' }, {});
  assert.deepEqual(asked.at(-1), { op: 'with', who: 'Trisha', query: '' });
  assert.equal(read.untrusted, true, 'other people’s words stay marked');
  assert.match((await kit.call('read_messages', { what: 'conversation' }, {})).text, /"who" is needed/);
  await kit.call('say_code', { service: 'Google' }, {});
  assert.deepEqual(asked.at(-1), { op: 'say_code', service: 'Google' });
  await kit.call('reply_message', { text: 'On my way' }, {});
  assert.deepEqual(asked.at(-1), { op: 'reply', text: 'On my way', to: '', tainted: false });
});

test('with Messages off, send_message works the Messages app by hand, as before', async () => {
  const tasks = [];
  const kit = createTools({
    run: async (sentence) => (tasks.push(sentence), { outcome: { ok: true, text: 'Sent.' } }),
    messages: async () => ({ ok: false, off: true, text: 'Messages isn’t turned on for Jester.' })
  });
  const done = await kit.call('send_message', { to: 'Trisha', text: 'hi' }, {});
  assert.equal(done.ok, true);
  assert.match(tasks[0], /In Messages, text Trisha exactly: “hi”/);
  // The conversation already there first, a new message only without one, and the words never in the To field
  // (the user, 2026-12-05: a new message was started though one existed, and the words replaced the name).
  assert.match(tasks[0], /First look for the conversation already there[^.]*\. Only if there is none, press Command-N/);
  assert.match(tasks[0], /write it there \(never in the To field\)/);
});

test('with Messages on, the app itself is worked only when the user asked for it', async () => {
  const tasks = [];
  const asked = [];
  const kit = createTools({
    run: async (sentence) => (tasks.push(sentence), { outcome: { ok: true, text: 'Sent.' } }),
    messages: async (request) => (asked.push(request), { ok: true, text: 'did send' })
  });
  await kit.call('send_message', { to: 'Trisha', text: 'hi' }, {});
  assert.equal(tasks.length, 0, 'in the background, nothing opened');
  assert.equal(asked.length, 1);
  await kit.call('send_message', { to: 'Trisha', text: 'hi', in_app: true }, {});
  assert.equal(tasks.length, 1, 'asked for in the app: by hand');
  assert.equal(asked.length, 1);
  assert.match(tasks[0], /In Messages, text Trisha exactly/);
});

test('what he can do says Messages when it’s on, where it’s turned on when off, and Full Disk Access when blocked', () => {
  assert.match(abilitiesPart({ messages: true }), /Texts, through Messages on their Mac/);
  assert.match(abilitiesPart({}), /Reading their texts \(Settings › Messages\)/);
  const blocked = abilitiesPart({ messages: false, messagesOff: 'no-access', os: 'macOS' });
  assert.match(blocked, /hasn’t given you Full Disk Access \(you’re “Jester” in its list\)/);
  assert.doesNotMatch(blocked, /Not connected yet:[^]*Reading their texts/, 'blocked, not “not connected”');
});

// ---------------------------------------------------------------------------------------------------------------
// Commands that didn't come through his tools
// ---------------------------------------------------------------------------------------------------------------

test('texting commands are read from their words; anything else is left alone', () => {
  const cases = [
    ['Text Trisha that I’m on my way.', { op: 'send', to: 'Trisha', text: 'I’m on my way' }],
    ['Tell Mom I’ll call her later', { op: 'send', to: 'Mom', text: 'I’ll call her later' }],
    ['Send Dad a message asking what time he’ll be home', { op: 'send', to: 'Dad', text: 'What time he’ll be home', asking: true }],
    ['Reply to my last message saying I’ll be there in ten minutes', { op: 'reply', text: 'I’ll be there in ten minutes' }],
    ['Read my latest message', { op: 'latest', count: 1 }],
    ['Who texted me while I was away?', { op: 'away' }],
    ['Summarize my conversation with Trisha', { op: 'with', who: 'Trisha', summarize: true }],
    ['Did I get any verification codes recently?', { op: 'codes' }],
    ['what’s my Google verification code', { op: 'say_code', service: 'Google' }],
    ['Open Messages and text Dad saying how are you doing?', { op: 'send', to: 'Dad', text: 'How are you doing?' }],
    ['any new texts?', { op: 'unread' }],
    ['what did Mom say?', { op: 'with', who: 'Mom', summarize: true, count: 8 }]
  ];
  for (const [said, meant] of cases) assert.deepEqual(messageIntent(said), meant, said);
  for (const said of ['tell me a joke', 'what’s the code for the wifi', 'email Sam that the report is done', 'message board rules', 'open Spotify and play Gunna', 'text me a reminder at 5']) assert.equal(messageIntent(said), null, said);
});

test('words about the person become words to them, and only then is a text worded again', () => {
  assert.equal(directSpeech('I’ll call her later'), 'I’ll call you later');
  assert.equal(directSpeech('his car is ready'), 'Your car is ready');
  assert.equal(directSpeech('I saw her friend at the store'), 'I saw your friend at the store');
  assert.equal(aboutThem({ text: 'I’m on my way' }), false);
  assert.equal(aboutThem({ text: 'what time he’ll be home', asking: true }), true);
});

// ---------------------------------------------------------------------------------------------------------------
// The desktop agent: enter_code, and screens without codes
// ---------------------------------------------------------------------------------------------------------------

const LOGIN = {
  snapshot: 7,
  app: { name: 'Discord', pid: 42 },
  window: { title: 'Log in to Discord' },
  elements: [
    { id: 1, role: 'text', label: 'Enter the code we texted you' },
    { id: 2, role: 'textfield', label: 'Code', value: '', frame: { x: 100, y: 200, w: 200, h: 30 } },
    { id: 3, role: 'button', label: 'Verify' }
  ]
};

/**
 * A driver that acts on its newest read alone, as the real one does (mac.rs act: "the screen has been read again
 * since"). Until 2026-12-11 this fake took any read's numbers, which is the only reason enter_code passed here: on
 * the real driver it could never type a code (tests/desktop-hands-review.test.mjs).
 */
function codeDriver(screen = LOGIN) {
  const calls = [];
  let newest = screen.snapshot;
  return {
    calls,
    activate: async () => undefined,
    driver: {
      call: async (cmd, params) => {
        calls.push([cmd, params]);
        if (cmd === 'frontmost') return { app: { pid: 42 } };
        if (cmd === 'focused') return { element: { secure: false }, app: { pid: 42 } };
        if (cmd === 'snapshot') return { ...screen, snapshot: ++newest };
        if (cmd === 'act' && params.snapshot !== newest) throw new Error('the screen has been read again since; use the newest numbers');
        if (cmd === 'act' && params.action === 'setValue') return { landed: true, value: params.value };
        return {};
      }
    }
  };
}

test('enter_code: the code is claimed for this app and the user’s words, typed by the host, and never said back', async () => {
  const fake = codeDriver();
  const claims = [];
  const codes = { ready: true, hiding: false, scrub: (text) => text, claim: async (asked) => (claims.push(asked), { ok: true, code: '482913', service: 'Discord' }) };
  const host = createDesktopHost({ driver: fake.driver, activate: fake.activate, openApp: async () => ({ ok: true }), openUrl: async () => undefined, dispatch: async () => ({ ok: true }), wait: async () => undefined, behind: () => false, codes, platform: 'darwin' });
  const done = await host.execute({ action: 'enter_code', id: 2 }, LOGIN, { goal: 'log me into Discord', ask: { confirm: async () => true, pick: async () => null } });
  assert.equal(done.ok, true);
  assert.equal(JSON.stringify(done).includes('482913'), false, 'what comes back never holds the code');
  assert.match(done.detail, /Typed the Discord verification code that came by text/);
  assert.equal(claims[0].place.app, 'Discord');
  assert.equal(claims[0].said, 'log me into Discord');
  assert.ok(fake.calls.some(([cmd, params]) => cmd === 'act' && params.action === 'setValue' && params.value === '482913'), 'typed into the field by the host itself');
  // No code: the model is told so, and nothing is typed.
  const none = createDesktopHost({ driver: codeDriver().driver, activate: async () => undefined, openApp: async () => ({ ok: true }), openUrl: async () => undefined, dispatch: async () => ({ ok: true }), wait: async () => undefined, behind: () => false, codes: { ...codes, claim: async () => ({ ok: false, why: 'No verification code for this came by text.' }) } });
  assert.deepEqual(await none.execute({ action: 'enter_code', id: 2 }, LOGIN, {}), { ok: false, detail: 'No verification code for this came by text.' });
  // Without Messages: said, and nothing done.
  const off = createDesktopHost({ driver: codeDriver().driver, activate: async () => undefined, openApp: async () => ({ ok: true }), openUrl: async () => undefined, dispatch: async () => ({ ok: true }), wait: async () => undefined });
  assert.match((await off.execute({ action: 'enter_code', id: 2 }, LOGIN, {})).detail, /Messages isn’t turned on/);
  // Never into a password field.
  const secret = { ...LOGIN, elements: [{ id: 2, role: 'password', label: 'Password' }] };
  assert.equal(classify({ action: 'enter_code', id: 2 }, { screen: secret }).category, 'blocked');
  assert.equal(classify({ action: 'enter_code', id: 2 }, { screen: LOGIN }).category, 'browse');
  assert.throws(() => validateAction({ action: 'enter_code' }), /needs the id/);
  assert.equal(describeAction({ action: 'enter_code', id: 2 }, LOGIN), 'Enter the code that came by text');
});

test('a row of boxes takes a figure each; a browser window’s site is read from its address bar', () => {
  const boxes = Array.from({ length: 6 }, (_, i) => ({ id: 10 + i, role: 'textfield', value: '', frame: { x: 100 + i * 40, y: 300, w: 32, h: 40 } }));
  const screen = { elements: [{ id: 9, role: 'textfield', label: 'Email', frame: { x: 100, y: 100, w: 300, h: 30 } }, ...boxes] };
  assert.deepEqual(codeBoxes(screen, boxes[0], 6).map((box) => box.id), [10, 11, 12, 13, 14, 15]);
  assert.equal(codeBoxes(screen, boxes[0], 4).length, 4);
  assert.equal(codeBoxes(screen, screen.elements[0], 6), null, 'one wide field is one field');
  assert.equal(pageHost({ elements: [{ role: 'textfield', label: 'Address and search bar', value: 'accounts.google.com/v3/signin' }] }), 'accounts.google.com');
  assert.equal(pageHost({ elements: [{ role: 'textfield', label: 'Smart Search Field', value: 'https://www.github.com/login' }] }), 'github.com');
  assert.equal(pageHost({ elements: [{ role: 'textfield', label: 'Search', value: 'pizza near me' }] }), '');
});

test('a recent code is scrubbed from every read a model gets, and no picture is taken while one may show', async () => {
  const codes = createCodes();
  codes.arrived({ code: '482913', service: 'Google' });
  const screen = { ...LOGIN, window: { title: 'Messages' }, elements: [{ id: 1, role: 'text', label: 'G-482913 is your Google verification code.' }, { id: 2, role: 'textfield', label: 'Code', value: '482913' }] };
  const scrubbed = scrubbedSnapshot(screen, (text) => codes.scrub(text));
  assert.equal(JSON.stringify(scrubbed).includes('482913'), false);
  assert.equal(scrubbed.elements[1].value, '[verification code]');
  const fake = codeDriver(screen);
  const pictures = [];
  const host = createDesktopHost({ driver: fake.driver, activate: fake.activate, openApp: async () => ({ ok: true }), openUrl: async () => undefined, dispatch: async () => ({ ok: true }), wait: async () => undefined, picture: async () => (pictures.push(1), { ok: true, image: 'x' }), codes: { ready: true, get hiding() { return codes.hiding; }, scrub: (text) => codes.scrub(text), claim: async () => ({ ok: false }) } });
  const seen = await host.observe();
  assert.equal(JSON.stringify(seen).includes('482913'), false, 'read with the code taken out');
  const shot = await host.execute({ action: 'screenshot' }, screen, {});
  assert.equal(shot.ok, false);
  assert.match(shot.detail, /No pictures while a verification code/);
  assert.equal(pictures.length, 0);
  codes.clear();
});

test('the desktop agent hears of enter_code only when a code can be typed', () => {
  assert.doesNotMatch(systemPrompt('darwin'), /enter_code/);
  assert.match(systemPrompt('darwin', { codes: true }), /enter_code: id \(a sign-in's code field, or its first box\)/);
  assert.match(systemPrompt('darwin', { codes: true }), /a texted sign-in code goes in with enter_code, unseen/);
});

// ---------------------------------------------------------------------------------------------------------------
// The Chrome link: the app hands a code to its own task in Chrome, and only then
// ---------------------------------------------------------------------------------------------------------------

test('Chrome link (app): a code goes only to a task of Jester’s running there, over the link, for its site', async () => {
  const sent = [];
  const asked = [];
  let release = null;
  const link = createChromeLink({
    send: (message) => (sent.push(message), true),
    version: '0.1.0',
    onCode: (request, { signal }) => (asked.push(request), new Promise((resolve) => {
      release = resolve;
      signal.addEventListener('abort', () => resolve({ ok: false, why: 'stopped' }), { once: true });
    }))
  });
  link.message({ type: 'hello', version: '0.4.2', settings: {} });
  assert.deepEqual(sent[0], { type: 'welcome', version: '0.1.0', scraping: false, codes: true });
  // No task of Jester's in Chrome: nothing is handed over.
  link.message({ type: 'code', id: 'a', host: 'accounts.google.com' });
  await pause();
  assert.deepEqual(sent.at(-1), { type: 'code-result', id: 'a', ok: false, why: 'No task of Jester’s is running in Chrome, so no code is handed over.' });
  assert.equal(asked.length, 0);
  // Its task: the app's own record of what the user asked goes with the request, not the extension's.
  const running = link.task('sign me into my Google account');
  link.message({ type: 'code', id: 'b', host: 'accounts.google.com' });
  await pause();
  assert.equal(asked[0].host, 'accounts.google.com');
  assert.equal(asked[0].said, 'sign me into my Google account');
  assert.ok(asked[0].since > 0);
  release({ ok: true, code: '482913', service: 'Google' });
  await pause();
  assert.deepEqual(sent.at(-1), { type: 'code-result', id: 'b', ok: true, code: '482913', service: 'Google' });
  // A code asked for by a task that's over isn't handed over after it.
  link.message({ type: 'code', id: 'c', host: 'accounts.google.com' });
  await pause();
  link.message({ type: 'done', id: sent.find((message) => message.type === 'task').id, ok: true, say: 'Signed in.' });
  await running;
  await pause();
  assert.equal(sent.some((message) => message.type === 'code-result' && message.id === 'c' && message.ok), false);
});

function extensionWithLink() {
  const ports = [];
  const api = {
    runtime: {
      lastError: null,
      getURL: (file) => `chrome-extension://jester/${file}`,
      connectNative: (host) => {
        const port = { host, posted: [], listeners: [], postMessage: (message) => port.posted.push(message), onMessage: { addListener: (fn) => port.listeners.push(fn) }, onDisconnect: { addListener: () => undefined } };
        port.receive = (message) => port.listeners.forEach((fn) => fn(message));
        ports.push(port);
        return port;
      }
    },
    permissions: { contains: async () => true, onAdded: { addListener: () => undefined }, onRemoved: { addListener: () => undefined } },
    alarms: { create: () => undefined, clear: () => undefined, onAlarm: { addListener: () => undefined } },
    storage: { local: { get: async () => ({}), set: async () => undefined } },
    tabs: { create: async () => undefined }
  };
  const link = createDesktopLink({ api: () => api, version: '0.4.2', settings: async () => ({}), task: async () => ({ ok: true, say: '' }), cancel: () => undefined, request: async () => null });
  return { link, ports };
}

test('Chrome link (extension): a code is asked of the app for the tab’s site, and only an app that offers codes is asked', async () => {
  const { link, ports } = extensionWithLink();
  link.start();
  await pause();
  const [port] = ports;
  port.receive({ type: 'welcome', version: '0.1.0', scraping: false });
  assert.equal(link.codes, false, 'an app that doesn’t say it hands codes over isn’t asked');
  assert.equal((await link.code('accounts.google.com')).ok, false);
  port.receive({ type: 'welcome', version: '0.1.0', scraping: false, codes: true });
  assert.equal(link.codes, true);
  const asking = link.code('accounts.google.com');
  const request = port.posted.at(-1);
  assert.equal(request.type, 'code');
  assert.equal(request.host, 'accounts.google.com');
  port.receive({ type: 'code-result', id: request.id, ok: true, code: '135790', service: 'Google' });
  assert.deepEqual(await asking, { ok: true, code: '135790', service: 'Google' });
  // Stopped while waiting: the app is told to stop looking.
  const controller = new AbortController();
  const stopped = link.code('accounts.google.com', { signal: controller.signal });
  const second = port.posted.at(-1);
  controller.abort();
  assert.deepEqual(await stopped, { ok: false, why: 'Stopped.' });
  assert.deepEqual(port.posted.at(-1), { type: 'code-cancel', id: second.id });
});

test('the extension’s agent is offered enter_code only when the app can type codes, never in a batch', () => {
  assert.equal(agentTools({ codes: false }).some((tool) => tool.name === 'enter_code'), false);
  assert.ok(agentTools({ codes: true }).some((tool) => tool.name === 'enter_code'));
  assert.deepEqual(checkInput('enter_code', { ref: 'ref_7' }), { ref: 'ref_7' });
  assert.throws(() => checkInput('enter_code', { ref: 'ref_7' }, { inBatch: true }), /not in a batch/);
  assert.match(agentSystemPrompt({ vision: false, mac: true, codes: true }), /a verification code sent by text for a sign-in the user asked for goes in with enter_code/);
  assert.doesNotMatch(agentSystemPrompt({ vision: false, mac: true }), /enter_code/);
});

// ---------------------------------------------------------------------------------------------------------------
// Settings' permission rows
// ---------------------------------------------------------------------------------------------------------------

test('Full Disk Access, Contacts and Automation are listed once Messages is on, each with what to do', () => {
  const without = permissionItems('darwin', { camera: 'granted', microphone: 'granted', accessibility: 'granted', screen: 'granted' }).map((item) => item.id);
  assert.equal(without.includes('fullDisk'), false, 'not listed until Messages is on');
  const items = permissionItems('darwin', { camera: 'granted', microphone: 'granted', accessibility: 'granted', screen: 'granted', fullDisk: 'denied', contacts: 'not-determined', automation: 'unknown' });
  const by = Object.fromEntries(items.map((item) => [item.id, item]));
  assert.equal(by.fullDisk.action, 'open-settings', 'macOS has no question for Full Disk Access');
  assert.equal(by.fullDisk.where, 'System Settings › Privacy & Security › Full Disk Access');
  assert.equal(by.contacts.action, 'request');
  assert.equal(by.automation.action, 'request');
  assert.match(refusal('fullDisk', { platform: 'darwin' }).say, /I can’t read your texts: macOS hasn’t allowed it\. Switch “Jester” on in System Settings › Privacy & Security › Full Disk Access/);
});

// ---------------------------------------------------------------------------------------------------------------
// What the conversation keeps of a text, and a code said aside
// ---------------------------------------------------------------------------------------------------------------

function conversing() {
  const world = { time: Date.UTC(2026, 11, 4, 18), spoken: [], shown: [], entries: [], asking: false, running: false };
  world.conversation = createConversation({
    chat: async () => ({ say: 'Hello.', do: '', new: false }),
    speaker: { say: async (text) => world.spoken.push(text), stop: () => undefined },
    memory: {
      add: (who, text, more) => world.entries.push({ who, text, ...(more?.untrusted ? { untrusted: true } : {}), ...(more?.card ? { card: more.card } : {}) }),
      current: () => [...world.entries],
      idleFor: () => 0,
      startNew: () => [],
      clear: () => (world.entries.length = 0)
    },
    recollections: { keep: async () => '', relevant: () => [], forget: () => undefined },
    commands: { knows: async () => false, risky: () => false, run: async () => ({ ok: true, text: '' }) },
    assistant: { get asking() { return world.asking; }, get running() { return world.running; }, cancel: () => undefined },
    show: (voice) => world.shown.push(voice),
    now: () => world.time
  });
  return world;
}

test('a text announced: said in full, but his conversation (and so his model) keeps only who wrote', async () => {
  const w = conversing();
  await w.conversation.announce('You have a new message from Trisha. It says, “What time are you coming over?”', { untrusted: true, keepLine: 'You have a new message from Trisha.', card: { kind: 'messages', title: 'From Trisha', lines: ['What time are you coming over?'] } });
  assert.deepEqual(w.spoken, ['You have a new message from Trisha. It says, “What time are you coming over?”']);
  assert.equal(w.entries[0].text, 'You have a new message from Trisha.');
  assert.equal(w.entries[0].untrusted, true);
  assert.equal(w.entries[0].card.lines[0], 'What time are you coming over?', 'his window shows it; the model is never given cards');
});

test('a code said aside is kept nowhere: not in the conversation, and not on the pill', async () => {
  const w = conversing();
  await w.conversation.aside('Your Google verification code is four, eight, two, nine, one, three.', { shown: 'Your Google verification code' });
  assert.deepEqual(w.spoken, ['Your Google verification code is four, eight, two, nine, one, three.']);
  assert.deepEqual(w.entries, [], 'nothing in the conversation');
  assert.equal(w.shown.some((voice) => String(voice.text || '').includes('four')), false, 'the pill shows whose code, not the code');
  // Not across a task at work: tried again later.
  w.running = true;
  w.time += 60_000;
  assert.equal(w.conversation.aside('again'), null);
});

test('a line the Mac said itself (in the cloud) is kept in the server’s conversation as his, unsaid', () => {
  const w = conversing();
  w.conversation.note('You have a new message from Mom.', { untrusted: true });
  assert.deepEqual(w.entries, [{ who: 'jester', text: 'You have a new message from Mom.', untrusted: true }]);
  assert.deepEqual(w.spoken, []);
});


test('review: split into a box a figure, a code is masked as a whole in what the model reads', () => {
  const codes = createCodes();
  codes.arrived({ code: '482913', service: 'Discord' });
  const boxes = '482913'.split('').map((figure, i) => ({ id: 20 + i, role: 'textfield', label: `Digit ${i + 1}`, value: figure }));
  const drawn = '482913'.split('').map((figure, i) => ({ id: 40 + i, role: 'text', label: figure }));
  const screen = { ...LOGIN, elements: [{ id: 1, role: 'text', label: 'Enter the code' }, ...boxes, { id: 30, role: 'button', label: 'Verify' }, ...drawn] };
  const seen = scrubbedSnapshot(screen, (text) => codes.scrub(text));
  assert.deepEqual(seen.elements.filter((element) => element.id >= 20 && element.id < 30).map((element) => element.value), ['•', '•', '•', '•', '•', '•']);
  assert.deepEqual(seen.elements.filter((element) => element.id >= 40).map((element) => element.label), ['•', '•', '•', '•', '•', '•'], 'drawn a figure at a time, too');
  assert.equal(seen.elements.find((element) => element.id === 30).label, 'Verify', 'what’s around it is left as it is');
  // A run of single figures that isn't the code stays.
  const other = scrubbedSnapshot({ elements: [1, 2, 3].map((n) => ({ id: n, role: 'text', label: String(n) })) }, (text) => codes.scrub(text));
  assert.deepEqual(other.elements.map((element) => element.label), ['1', '2', '3']);
  codes.clear();
});

test('review: the window changed while the code was on its way: nothing is typed', async () => {
  let reads = 0;
  const moved = { ...LOGIN, app: { name: 'Safari', pid: 42 } };
  const calls = [];
  const driver = { call: async (cmd, params) => {
    calls.push([cmd, params]);
    if (cmd === 'frontmost') return { app: { pid: 42 } };
    if (cmd === 'focused') return { element: { secure: false }, app: { pid: 42 } };
    if (cmd === 'snapshot') return (reads += 1) > 0 ? moved : LOGIN;
    if (cmd === 'act' && params.action === 'setValue') return { landed: true };
    return {};
  } };
  const codes = { ready: true, hiding: false, scrub: (text) => text, claim: async () => ({ ok: true, code: '482913', service: 'Discord' }) };
  const host = createDesktopHost({ driver, activate: async () => undefined, openApp: async () => ({ ok: true }), openUrl: async () => undefined, dispatch: async () => ({ ok: true }), wait: async () => undefined, behind: () => false, codes });
  const done = await host.execute({ action: 'enter_code', id: 2 }, LOGIN, { goal: 'log me into Discord' });
  assert.equal(done.ok, false);
  assert.match(done.detail, /The window changed while the code was on its way/);
  assert.equal(calls.some(([cmd, params]) => cmd === 'act' && params.action === 'setValue'), false);
});

test('review: a text or a reply is a risky command, so with other people’s words in play it’s asked about first', async () => {
  const runner = createVoiceRunner({ driver: { call: async () => ({ apps: [] }) }, dispatch: async () => ({ ok: true }), canPost: () => true, onJester: () => undefined, run: async () => '', installed: () => [], platform: 'darwin' });
  assert.equal(await runner.risky('text Mom that I’ll be late'), true);
  assert.equal(await runner.risky('reply saying sounds good'), true);
  assert.equal(await runner.risky('read my latest message'), false);
  assert.equal(messageIntent('tell Spotify to play jazz'), null);
  assert.equal(messageIntent('tell Mom about the party'), null);
});

test('review: a Chrome code request stopped (task ended, cancelled, unlinked) stops the wait for the code', async () => {
  const sent = [];
  const stopped = [];
  const link = createChromeLink({
    send: (message) => (sent.push(message), true),
    version: '0.1.0',
    onCode: (_request, { signal }) => new Promise((resolve) => signal.addEventListener('abort', () => (stopped.push(true), resolve({ ok: false, why: 'stopped' })), { once: true }))
  });
  link.message({ type: 'hello', version: '0.4.2', settings: {} });
  link.task('sign me in to google');
  link.message({ type: 'code', id: 'x', host: 'accounts.google.com' });
  await pause();
  link.message({ type: 'code-cancel', id: 'x' });
  await pause();
  assert.deepEqual(stopped, [true], 'the signal reaches whoever waits for the code');
});

test('extension enter_code: the code is asked for this site, typed with Chrome’s own keys, never said back; a moved page gets nothing', async () => {
  const { createAgentHands } = await import('../jester-extension/src/background/agent-hands.js');
  const make = ({ moveTo = '' } = {}) => {
    const calls = [];
    let url = 'https://accounts.google.com/v3/signin/challenge';
    const chrome = {
      tabs: {
        get: async (id) => ({ id, url, status: 'complete' }),
        query: async () => [{ id: 7 }],
        sendMessage: async (_tab, message) => {
          calls.push(['page', message.op]);
          if (message.op === 'codeField') return { ok: true, name: 'Enter code', points: [{ x: 200, y: 300 }] };
          if (message.op === 'view') return { ok: true, width: 1000, height: 800, scrollX: 0, scrollY: 0, dpr: 1, masks: [] };
          return { ok: true };
        }
      },
      scripting: { executeScript: async () => [] }
    };
    const realInput = { ensure: async () => true, click: async (_tab, x, y) => calls.push(['click', x, y]), type: async (_tab, text) => calls.push(['type', text]), combo: async (_tab, combo) => calls.push(['combo', combo]), capture: async () => calls.push(['capture']) };
    const hosts = [];
    const hands = createAgentHands({ realInput, chrome, pageScripts: ['a.js'], boundary: async () => 'entertainment', approve: async () => true, question: async () => null, execute: async () => ({ ok: true }), observe: async () => ({ ok: false }), pageAccess: async () => '', mac: true,
      codeFor: async (_run, host) => {
        hosts.push(host);
        if (moveTo) url = moveTo;
        return { ok: true, code: '482913', service: 'Google' };
      } });
    return { hands, calls, hosts, run: { tabId: 7, signal: new AbortController().signal } };
  };
  const plain = make();
  const done = await plain.hands.act(plain.run, 'enter_code', { ref: 'ref_9' });
  assert.equal(done.ok, true);
  assert.deepEqual(plain.hosts, ['accounts.google.com'], 'asked for this tab’s site, by name only');
  assert.ok(plain.calls.some(([kind, text]) => kind === 'type' && text === '482913'), 'typed with Chrome’s own keys');
  assert.equal(JSON.stringify(done).includes('482913'), false, 'never said back to the model');
  const shot = await plain.hands.act(plain.run, 'screenshot', {});
  assert.equal(shot.ok, false, 'no picture right after: a page can draw the code where it shows it');
  const moved = make({ moveTo: 'https://evil.example/fake-google' });
  const refused = await moved.hands.act(moved.run, 'enter_code', { ref: 'ref_9' });
  assert.equal(refused.ok, false);
  assert.match(refused.text, /The page changed while the code was on its way/);
  assert.equal(moved.calls.some(([kind]) => kind === 'type'), false, 'nothing typed into the page it moved to');
});

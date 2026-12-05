import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { browserish, createChromeLink } from '../desktop/src/main/chrome-link.js';
import { EXTENSION_IDS, idForPath, installLinkHost, linkOrigins, unpackedId } from '../desktop/src/main/link-host.js';
import { createDesktopLink, desktopBindings, LINK_STATE } from '../jester-extension/src/background/desktop-link.js';

const pause = (ms = 0) => new Promise((resolve) => setTimeout(resolve, ms));

/** The app's half, with what it sends recorded and the extension's replies scripted. */
function appSide(overrides = {}) {
  const sent = [];
  const changes = [];
  const pills = [];
  const link = createChromeLink({
    send: (message) => (sent.push(message), true),
    version: '0.1.0',
    onChange: () => changes.push(link.linked),
    onPill: (voice) => pills.push(voice),
    onAsk: async (label) => label === 'Send the email',
    ...overrides
  });
  return { link, sent, changes, pills };
}

const hello = { type: 'hello', version: '0.2.0', settings: { bindings: { Open_Palm: { action: 'PLAY_PAUSE' } }, windowedBindingsEnabled: true, voiceEnabled: true } };

test('linked once the extension says hello, which the app answers; its gestures are the extension’s with its browser in front', () => {
  const { link, sent, changes } = appSide();
  link.connected('chrome-extension://jbfmeaijggbkkakdiinamgjjmcfblpab/', { browser: 4242 });
  assert.equal(link.linked, false);
  link.message(hello);
  assert.equal(link.linked, true);
  assert.equal(link.version, '0.2.0');
  // codes: whether the app hands over codes that come by text (messages/codes.js): not without onCode.
  assert.deepEqual(sent, [{ type: 'welcome', version: '0.1.0', scraping: false, codes: false }]);
  assert.deepEqual(link.bindings(), { bindings: { Open_Palm: { action: 'PLAY_PAUSE' } }, windowedBindingsEnabled: true });
  assert.equal(link.inFront(4242), true);
  assert.equal(link.inFront(17), false, 'another app');
  link.message({ type: 'settings', settings: { bindings: {} } });
  assert.deepEqual(link.bindings(), { bindings: {} });
  link.disconnected();
  assert.equal(link.linked, false);
  assert.equal(link.inFront(4242), false);
  assert.equal(link.bindings(), null);
  assert.deepEqual(changes, [true, true, false]);
});

test('a command is the browser’s by its words, with the browser in front, or by a name the extension knows', async () => {
  assert.equal(browserish('open my Canvas bookmark'), true);
  assert.equal(browserish('close the other tabs'), true);
  assert.equal(browserish('go to canvas.instructure.com'), true);
  assert.equal(browserish('open my canvas'), false);
  assert.equal(browserish('write a grocery list in Notes'), false);
  const { link, sent } = appSide();
  assert.equal(await link.claims('close the other tabs'), false, 'not linked: nothing is the browser’s');
  link.connected('o', { browser: 1 });
  link.message(hello);
  assert.equal(await link.claims('close the other tabs'), true);
  assert.equal(await link.claims('make it louder', { browserInFront: true }), true);
  const asking = link.claims('open my canvas');
  const request = sent.at(-1);
  assert.deepEqual({ type: request.type, op: request.op, text: request.text }, { type: 'request', op: 'knows', text: 'open my canvas' });
  link.message({ type: 'reply', id: request.id, result: true });
  assert.equal(await asking, true);
  // No answer in time is a no: the app's own assistant takes it.
  const slow = link.claims('open my notes');
  assert.equal(await slow, false);
});

test('a task the extension carries out: its steps and question on the app’s pill, its outcome back', async () => {
  const { link, sent, pills } = appSide();
  link.connected('o', { browser: 1 });
  link.message(hello);
  const done = link.task('open my canvas and tell me what’s due');
  const task = sent.at(-1);
  assert.equal(task.type, 'task');
  link.message({ type: 'pill', voice: { phase: 'thinking', step: 'Opening Canvas' } });
  assert.deepEqual(pills, [{ phase: 'thinking', step: 'Opening Canvas' }]);
  link.message({ type: 'ask', id: 'q1', label: 'Send the email' });
  await pause();
  assert.deepEqual(sent.at(-1), { type: 'answer', id: 'q1', approved: true });
  link.message({ type: 'done', id: 'someone else’s', ok: true, say: 'no' });
  link.message({ type: 'done', id: task.id, ok: true, say: 'Two assignments are due Friday.' });
  assert.deepEqual(await done, { ok: true, text: 'Two assignments are due Friday.' });
  assert.equal(link.running, false);
});

test('what the extension did, step by step, comes back with how it ended, for the app’s log', async () => {
  // 2026-11-13: "A control is not responding", with nothing anywhere to say which control or why.
  const logged = [];
  const { link, sent } = appSide({ log: (...parts) => logged.push(parts.join(' ')) });
  link.connected('o', { browser: 1 });
  link.message(hello);
  const done = link.task('open YouTube and play a funny video');
  link.message({ type: 'done', id: sent.at(-1).id, ok: false, say: 'A control is not responding.', trace: ['did: Open youtube.com', 'did: Click “FUNNY VIDEOS”', 'finish refused: no video playing (one paused); the model said "Playing it."', 'x'.repeat(500), 7] });
  assert.deepEqual(await done, { ok: false, text: 'A control is not responding.' });
  const lines = logged.filter((line) => line.startsWith('chrome ') && !line.startsWith('chrome link'));
  assert.deepEqual(lines.slice(0, 3), ['chrome did: Open youtube.com', 'chrome did: Click “FUNNY VIDEOS”', 'chrome finish refused: no video playing (one paused); the model said "Playing it."']);
  assert.equal(lines[3].length, 'chrome '.length + 220, 'a line is cut short');
  assert.equal(lines[4], 'chrome 7', 'and whatever it is, it’s written as words');
  // An extension from before this sends none: nothing more is logged, and the task ends as it did.
  const older = link.task('close the tab');
  const before = logged.length;
  link.message({ type: 'done', id: sent.at(-1).id, ok: true, say: 'Closed.' });
  assert.deepEqual(await older, { ok: true, text: 'Closed.' });
  assert.equal(logged.length, before);
});

test('a task goes with what the conversation took the words to mean, when there’s that', async () => {
  const { link, sent } = appSide();
  link.connected('o', { browser: 1 });
  link.message(hello);
  link.task('Try now', { meant: 'open Chrome and open PSU Canvas bookmark' });
  assert.deepEqual({ ...sent.at(-1), id: 'x' }, { type: 'task', id: 'x', text: 'Try now', meant: 'open Chrome and open PSU Canvas bookmark' });
  link.task('open my PSU Canvas bookmark');
  assert.equal('meant' in sent.at(-1), false);
});

test('a task stopped from the app is cancelled in Chrome, and one cut off by the link closing says so', async () => {
  const { link, sent } = appSide();
  link.connected('o', { browser: 1 });
  link.message(hello);
  const controller = new AbortController();
  const stopped = link.task('play something', { signal: controller.signal });
  controller.abort();
  assert.equal(await stopped, null);
  assert.deepEqual(sent.at(-1), { type: 'cancel' });
  const cut = link.task('open my bookmarks');
  const aimed = link.aim({ x: 10.4, y: 20.6, radius: 40 });
  assert.deepEqual(sent.at(-1).x, 10);
  link.disconnected();
  assert.deepEqual(await cut, { ok: false, text: 'The link to Chrome closed before that was done.' });
  assert.equal(await aimed, null);
  assert.deepEqual(await link.task('anything'), { ok: false, text: 'Chrome isn’t linked.' });
});

test('a gesture’s action and an aim are answered by the extension', async () => {
  const { link, sent } = appSide();
  link.connected('o', { browser: 1 });
  link.message(hello);
  const acted = link.act('SEEK_FORWARD', { source: 'swipe', gesture: 'right' });
  const request = sent.at(-1);
  assert.deepEqual({ op: request.op, action: request.action, source: request.source, gesture: request.gesture }, { op: 'act', action: 'SEEK_FORWARD', source: 'swipe', gesture: 'right' });
  link.message({ type: 'reply', id: request.id, result: { ok: true, detail: 'Forward 10 s' } });
  assert.deepEqual(await acted, { ok: true, detail: 'Forward 10 s' });
  const aimed = link.aim({ x: 300, y: 200, radius: 60 });
  link.message({ type: 'reply', id: sent.at(-1).id, result: { x: 280, y: 190, w: 80, h: 24 } });
  assert.deepEqual(await aimed, { x: 280, y: 190, w: 80, h: 24 });
});

test('the relay is copied out of the guarded folders, and a manifest goes only to browsers that are there', () => {
  const home = fs.mkdtempSync(path.join(tmpdir(), 'jh-'));
  const support = path.join(home, 'Library/Application Support');
  fs.mkdirSync(path.join(support, 'Google/Chrome'), { recursive: true });
  fs.mkdirSync(path.join(support, 'BraveSoftware/Brave-Browser'), { recursive: true });
  const source = path.join(home, 'jester-driver');
  fs.writeFileSync(source, 'binary');
  const first = installLinkHost({ relaySource: source, home, platform: 'darwin' });
  assert.equal(first.relay, path.join(support, 'Jester/jester-link-relay'));
  assert.deepEqual(first.browsers, ['Google Chrome', 'Brave']);
  assert.equal(first.changed, true);
  assert.equal(fs.statSync(first.relay).mode & 0o777, 0o755);
  const manifest = JSON.parse(fs.readFileSync(path.join(support, 'Google/Chrome/NativeMessagingHosts/com.jester.desktop.json'), 'utf8'));
  assert.equal(manifest.path, first.relay);
  // The Web Store's, and this copy of the repo's own, loaded unpacked: whatever Chrome calls that on this computer.
  assert.deepEqual(manifest.allowed_origins, [...EXTENSION_IDS, unpackedId()].map((id) => `chrome-extension://${id}/`));
  assert.equal(fs.existsSync(path.join(support, 'Microsoft Edge')), false, 'no folder made for a browser that isn’t there');
  assert.equal(installLinkHost({ relaySource: source, home, platform: 'darwin' }).changed, false, 'nothing rewritten');
  fs.writeFileSync(source, 'newer binary');
  assert.equal(installLinkHost({ relaySource: source, home, platform: 'darwin' }).changed, true);
  assert.match(installLinkHost({ relaySource: source, home, platform: 'win32' }).why, /macOS/);
  assert.deepEqual(linkOrigins('abcdefghijklmnopabcdefghijklmnop, not-an-id').at(-1), 'chrome-extension://abcdefghijklmnopabcdefghijklmnop/');
  // An unpacked extension's id comes from where its folder is: worked out, never one computer's written down.
  assert.equal(idForPath('/Users/someone/jester/jester-extension'), 'bbgokfidbfdbmeoneocempjfclklbnbe');
  assert.match(unpackedId(), /^[a-p]{32}$/);
  assert.equal(unpackedId(home), idForPath(fs.realpathSync(home)));
  assert.equal(unpackedId(path.join(home, 'not-there')), '');
  assert.deepEqual(linkOrigins('', ''), EXTENSION_IDS.map((id) => `chrome-extension://${id}/`), 'no copy of the repo beside him: the Web Store’s alone');
  fs.rmSync(home, { recursive: true, force: true });
});

/** The extension's half, against a fake Chrome whose native port is scripted. */
function extensionSide({ granted = true, bound = true, stored = {}, tabs = [], scrapeTimeoutMs, webRequest } = {}) {
  const ports = [];
  const reloads = [];
  const opened = [];
  const alarms = new Map();
  const listeners = { alarm: [], added: [], removed: [] };
  let lastError = null;
  const api = {
    runtime: {
      get lastError() {
        return lastError;
      },
      reload: () => reloads.push(Date.now()),
      getURL: (file) => `chrome-extension://jester/${file}`,
      getContexts: async () => tabs.map((documentUrl) => ({ contextType: 'TAB', documentUrl })),
      connectNative: (host) => {
        const port = { host, posted: [], message: [], disconnect: [], postMessage: (message) => port.posted.push(message), onMessage: { addListener: (fn) => port.message.push(fn) }, onDisconnect: { addListener: (fn) => port.disconnect.push(fn) } };
        port.receive = (message) => port.message.forEach((fn) => fn(message));
        port.close = (error = null) => {
          lastError = error && { message: error };
          port.disconnect.forEach((fn) => fn());
          lastError = null;
        };
        port.disconnect = [];
        ports.push(port);
        return port;
      }
    },
    permissions: {
      contains: async () => granted,
      onAdded: { addListener: (fn) => listeners.added.push(fn) },
      onRemoved: { addListener: (fn) => listeners.removed.push(fn) }
    },
    alarms: { create: (name, info) => alarms.set(name, info), clear: (name) => alarms.delete(name), onAlarm: { addListener: (fn) => listeners.alarm.push(fn) } },
    storage: { local: { get: async (key) => (key in stored ? { [key]: stored[key] } : {}), set: async (items) => Object.assign(stored, items) } },
    tabs: { create: async ({ url }) => opened.push(url) }
  };
  // Chrome gives a worker connectNative only if it had the permission when it started.
  if (!bound) delete api.runtime.connectNative;
  const tasks = [];
  const understood = [];
  const states = [];
  const link = createDesktopLink({
    api: () => api,
    version: '0.2.0',
    settings: async () => ({ enabled: true, bindings: { Victory: { action: 'SLEEP' } }, seekSeconds: 10 }),
    task: async (id, text, meant) => (tasks.push(text), meant && understood.push([text, meant]), { ok: true, say: `Did ${text}`, ...(text === 'traced' ? { trace: ['did: one thing', 'y'.repeat(400)] } : {}) }),
    cancel: () => tasks.push('cancelled'),
    request: webRequest || (async (op, args) => (op === 'knows' ? args.text.includes('canvas') : null)),
    ...(scrapeTimeoutMs === undefined ? {} : {scrapeTimeoutMs}),
    onChange: (state) => states.push(state)
  });
  return { link, ports, alarms, listeners, tasks, meant: understood, states, reloads, opened, stored, grant: (on) => (granted = on) };
}

test('the extension links once the app welcomes it, does what the app hands it, and answers its questions', async () => {
  const side = extensionSide();
  side.link.start();
  await pause();
  const [port] = side.ports;
  assert.equal(port.host, 'com.jester.desktop');
  assert.deepEqual(port.posted[0], { type: 'hello', version: '0.2.0', settings: { bindings: { Victory: { action: 'SLEEP' } } } });
  port.receive({ type: 'welcome', version: '0.1.0' });
  assert.equal(side.link.linked, true);
  assert.equal(side.alarms.size, 0, 'no retrying while linked');
  await side.link.ready();
  port.receive({ type: 'task', id: '3', text: 'open my canvas' });
  await pause();
  assert.deepEqual(port.posted.at(-1), { type: 'done', id: '3', ok: true, say: 'Did open my canvas' });
  // With what was done, when the task has it to give: each line cut short.
  port.receive({ type: 'task', id: '4', text: 'traced' });
  await pause();
  assert.deepEqual(port.posted.at(-1), { type: 'done', id: '4', ok: true, say: 'Did traced', trace: ['did: one thing', 'y'.repeat(220)] });
  port.receive({ type: 'task', id: '5', text: 'Try now', meant: 'open my canvas bookmark' });
  await pause();
  assert.deepEqual(side.meant.at(-1), ['Try now', 'open my canvas bookmark']);
  port.receive({ type: 'request', id: '4', op: 'knows', text: 'open my canvas' });
  await pause();
  assert.deepEqual(port.posted.at(-1), { type: 'reply', id: '4', result: true });
  assert.equal(side.link.pill({ phase: 'thinking', step: 'Opening' }), true);
  const asked = side.link.ask('Close 3 tabs');
  const question = port.posted.at(-1);
  assert.equal(question.type, 'ask');
  port.receive({ type: 'answer', id: question.id, approved: true });
  assert.equal(await asked, true);
  port.receive({ type: 'cancel' });
  assert.deepEqual(side.tasks, ['open my canvas', 'traced', 'Try now', 'cancelled']);
  assert.deepEqual(desktopBindings({ bindings: 1, seekSeconds: 10, windowedBindingsEnabled: false }), { bindings: 1, windowedBindingsEnabled: false });
});

test('with the app closed it waits, trying every half minute; with it not installed it says so; unlinked, it stops', async () => {
  const side = extensionSide();
  side.link.start();
  await pause();
  side.ports[0].receive({ type: 'jester/link-error', detail: 'Jester Desktop isn’t running.' });
  side.ports[0].close('Native host has exited.');
  assert.equal(side.link.state, LINK_STATE.WAITING);
  assert.deepEqual(side.alarms.get('jester-desktop-link'), { periodInMinutes: 0.5 });
  assert.equal(side.link.pill({ phase: 'thinking' }), false, 'no pill but its own while the app is away');
  assert.equal(await side.link.ask('Anything'), false);
  side.listeners.alarm.forEach((fn) => fn({ name: 'jester-desktop-link' }));
  await pause();
  assert.equal(side.ports.length, 2, 'tried again');
  side.ports[1].close('Specified native messaging host not found.');
  assert.equal(side.link.state, LINK_STATE.MISSING);
  side.grant(false);
  side.listeners.removed.forEach((fn) => fn({ permissions: ['nativeMessaging'] }));
  assert.equal(side.link.state, LINK_STATE.OFF);
  assert.equal(side.alarms.size, 0);
  const off = extensionSide({ granted: false });
  await off.link.start();
  assert.equal(off.ports.length, 0, 'never connects without the user’s say-so');
  assert.equal(off.link.state, LINK_STATE.OFF);
});

test('a worker that started before Link has no connectNative: it reloads once, Settings opens again after, and a second time it asks for Chrome to be reopened', async () => {
  const settings = 'chrome-extension://jester/src/options/options.html';
  const before = extensionSide({ bound: false, tabs: [`${settings}#welcome`, 'https://example.com/'] });
  before.link.start();
  await pause();
  assert.equal(before.reloads.length, 1, 'reloaded, not called missing');
  assert.equal(before.link.state, LINK_STATE.OFF);
  assert.equal(before.stored.desktopLinkRestart.reopen, true);

  // The next worker has it: it connects, and Settings comes back at the link.
  const after = extensionSide({ stored: before.stored });
  after.link.start();
  await pause();
  assert.equal(after.ports.length, 1);
  assert.deepEqual(after.opened, [`${settings}#desktop`]);
  assert.equal(after.stored.desktopLinkRestart.reopen, false);
  after.link.start();
  await pause();
  assert.equal(after.opened.length, 1, 'only once');

  // Still without it straight after a reload: no reload loop, and no retrying.
  const stuck = extensionSide({ bound: false, stored: { desktopLinkRestart: { at: Date.now(), reopen: false } } });
  stuck.link.start();
  await pause();
  assert.equal(stuck.reloads.length, 0);
  assert.equal(stuck.link.state, LINK_STATE.RESTART);
  assert.equal(stuck.alarms.size, 0);

  // No Settings open: none opened after.
  const quiet = extensionSide({ bound: false });
  quiet.link.start();
  await pause();
  assert.equal(quiet.stored.desktopLinkRestart.reopen, false);
});

test('Scrapling reads cross the native link with correlated results and an advertised capability', async () => {
  const calls = [];
  const result = {ok:true,url:'https://example.com/',title:'Example',text:'Fresh data',fetchedAt:'2026-11-16T12:00:00Z',links:[]};
  const app = appSide({onScrape:async (request, {signal}) => (calls.push({request,signal}), result)});
  app.link.message(hello);
  assert.equal(app.sent[0].scraping,true);
  app.link.message({type:'scrape',id:'read-1',request:{op:'scrape',url:'https://example.com/',mode:'auto'}});
  await pause();
  assert.deepEqual(calls[0].request,{op:'scrape',url:'https://example.com/',mode:'auto'});
  assert.equal(calls[0].signal.aborted,false);
  assert.deepEqual(app.sent.at(-1),{type:'scrape-result',id:'read-1',result});

  const ext = extensionSide();
  ext.link.start();
  await pause();
  const port = ext.ports[0];
  port.receive({type:'welcome',version:'new',scraping:true});
  assert.equal(ext.link.scraping,true);
  const reading = ext.link.scrape({op:'search',query:'current events'});
  const request = port.posted.at(-1);
  assert.equal(request.type,'scrape');
  assert.deepEqual(request.request,{op:'search',query:'current events'});
  port.receive({type:'scrape-result',id:'unrelated',result:{ok:false}});
  port.receive({type:'scrape-result',id:request.id,result});
  assert.deepEqual(await reading,result);
  port.close();
  assert.equal(ext.link.scraping,false);
});

test('research task replies retain their plain answer and more than eight source cards', async () => {
  const { link, sent } = appSide();
  link.message(hello);
  const pending = link.task('Search for news');
  const id = sent.at(-1).id;
  const sources = Array.from({ length: 12 }, (_, index) => ({ url: `https://example.com/${index}`, title: `Source ${index}` }));
  link.message({ type: 'done', id, ok: true, say: 'Answer with citations.', answer: 'Plain answer.', sources });
  const result = await pending;
  assert.equal(result.answer, 'Plain answer.');
  assert.deepEqual(result.sources, sources);
});

test('native scraping aborts on cancellation, disconnect and timeout, and late results are ignored', async () => {
  const ext = extensionSide({scrapeTimeoutMs:10});
  ext.link.start();
  await pause();
  const port = ext.ports[0];
  port.receive({type:'welcome',scraping:true});
  const controller = new AbortController();
  const reading = ext.link.scrape({op:'scrape',url:'https://example.com/'},{signal:controller.signal});
  const request = port.posted.at(-1);
  const stopped = assert.rejects(reading,{name:'AbortError'});
  controller.abort();
  await stopped;
  assert.deepEqual(port.posted.at(-1),{type:'scrape-cancel',id:request.id});
  port.receive({type:'scrape-result',id:request.id,result:{ok:true,text:'too late'}});
  const timed = await ext.link.scrape({op:'search',query:'test'});
  assert.equal(timed.code,'scrape_timeout');
  assert.equal(port.posted.at(-1).type,'scrape-cancel');
  const interrupted = ext.link.scrape({op:'search',query:'test'});
  port.close();
  assert.equal((await interrupted).code,'scrape_unavailable');
  assert.equal((await ext.link.scrape({op:'search',query:'test'})).code,'scrape_unavailable');
});

test('desktop scraping cancels the worker on cancel/disconnect and does not send stale data', async () => {
  const calls = [];
  const app = appSide({onScrape:(request,{signal}) => new Promise(resolve => calls.push({request,signal,resolve}))});
  app.link.message(hello);
  app.link.message({type:'scrape',id:'one',request:{op:'search',query:'one'}});
  await pause();
  app.link.message({type:'scrape-cancel',id:'one'});
  assert.equal(calls[0].signal.aborted,true);
  calls[0].resolve({ok:true,text:'stale'});
  await pause();
  assert.equal(app.sent.some(message => message.type === 'scrape-result'),false);
  app.link.message({type:'scrape',id:'two',request:{op:'search',query:'two'}});
  await pause();
  app.link.disconnected();
  assert.equal(calls[1].signal.aborted,true);
  calls[1].resolve({ok:true});
  await pause();
  assert.equal(app.sent.some(message => message.type === 'scrape-result'),false);
});

test('older linked apps do not advertise scraping and failed workers return a structured error', async () => {
  const ext = extensionSide();
  ext.link.start();
  await pause();
  ext.ports[0].receive({type:'welcome',version:'old'});
  assert.equal(ext.link.linked,true);
  assert.equal(ext.link.scraping,false);
  assert.equal((await ext.link.scrape({op:'search',query:'test'})).code,'scrape_unavailable');
  const app = appSide({onScrape:async () => { throw new Error('private runtime path'); }});
  app.link.message(hello);
  app.link.message({type:'scrape',id:'broken',request:{op:'search',query:'test'}});
  await pause();
  assert.deepEqual(app.sent.at(-1),{type:'scrape-result',id:'broken',result:{ok:false,code:'scrape_failed',detail:'The background web request failed.'}});
});

test('desktop reads open signed-in pages through the extension and cancels the read when stopped', async () => {
  const app = appSide();
  app.link.message(hello);
  const controller = new AbortController();
  const waiting = app.link.web({op:'scrape',url:'https://canvas.example.edu/courses',openOnly:true},{signal:controller.signal});
  const request = app.sent.at(-1);
  assert.equal(request.type,'request');
  assert.equal(request.op,'web');
  assert.equal(request.request.openOnly,true);
  app.link.message({type:'reply',id:request.id,result:{ok:true,text:'Assignment due tomorrow'}});
  assert.deepEqual(await waiting,{ok:true,text:'Assignment due tomorrow'});
  const cancelled = app.link.web({op:'tabs'},{signal:controller.signal});
  const pending = app.sent.at(-1);
  const stopped = assert.rejects(cancelled,{name:'AbortError'});
  controller.abort();
  await stopped;
  assert.deepEqual(app.sent.at(-1),{type:'web-cancel',id:pending.id});
  assert.equal(app.link.running,false);
});

test('extension receives cancellable desktop page reads without delegating them back to Scrapling', async () => {
  const calls = [];
  const ext = extensionSide({webRequest:(op,args,{signal}) => new Promise(resolve => calls.push({op,args,signal,resolve}))});
  ext.link.start();
  await pause();
  const port = ext.ports[0];
  port.receive({type:'welcome',scraping:true});
  port.receive({type:'request',id:'web-one',op:'web',request:{op:'tabs'}});
  await pause();
  assert.equal(calls[0].op,'web');
  assert.deepEqual(calls[0].args,{request:{op:'tabs'}});
  calls[0].resolve({ok:true,tabs:[]});
  await pause();
  assert.deepEqual(port.posted.at(-1),{type:'reply',id:'web-one',result:{ok:true,tabs:[]}});
  port.receive({type:'request',id:'web-two',op:'web',request:{op:'tabs'}});
  await pause();
  port.receive({type:'web-cancel',id:'web-two'});
  assert.equal(calls[1].signal.aborted,true);
  calls[1].resolve({ok:true,tabs:[]});
  await pause();
  assert.equal(port.posted.some(message => message.type === 'reply' && message.id === 'web-two'),false);
  assert.equal(port.posted.some(message => message.type === 'scrape'),false);
});

test('desktop-approved UI fallback carries skipResearch once so the extension does not ask again', () => {
  const app = appSide();
  app.link.message(hello);
  const waiting = app.link.task('research Canvas',{skipResearch:true});
  assert.equal(app.sent.at(-1).skipResearch,true);
  app.link.message({type:'done',id:app.sent.at(-1).id,ok:true,say:'Read Canvas'});
  return waiting;
});

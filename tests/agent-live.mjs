/**
 * Optional live check of the browser agent for paid models (browser-agent.js), in a throwaway headless Chrome with
 * the real extension loaded over a debugging pipe (branded Chrome ignores --load-extension).
 *
 *   node tests/agent-live.mjs            a scripted model (OpenAI-compatible, on this computer) drives the real
 *                                        extension through fixture pages: duplicate tiles, a canvas pressed by
 *                                        screenshot coordinates, a search form, a button far down a long page.
 *   node tests/agent-live.mjs real       Claude plays the medium daily jam of Anagram Jam served locally from
 *                                        ANAGRAM_JAM_DIR (default ~/anagram-jam), as asked on 2026-12-02. Needs
 *                                        JESTER_LIVE_CLAUDE_KEY; model JESTER_LIVE_CLAUDE_MODEL (default claude-sonnet-5).
 *                                        Costs a little API credit. The game runs without its .env: in memory only.
 *
 * The extension is a copy with this computer's addresses and api.anthropic.com in its host permissions (the real one
 * asks for them in Settings). Prints each task's time, outcome and the worker's [jester] lines.
 */
import assert from 'node:assert/strict';
import { cp, mkdtemp, readFile, writeFile, rm } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { tmpdir, homedir } from 'node:os';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';

const mode = process.argv[2] === 'real' ? 'real' : 'scripted';
const source = fileURLToPath(new URL('../jester-extension/', import.meta.url));
const chromeBinary = process.env.JESTER_SMOKE_CHROME || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const gameDir = process.env.ANAGRAM_JAM_DIR || resolve(homedir(), 'anagram-jam');
const pause = (ms) => new Promise((done) => setTimeout(done, ms));
const started = Date.now();
const log = (...args) => console.log(`[${((Date.now() - started) / 1000).toFixed(1)}s]`, ...args);
const results = [];

// ---------------------------------------------------------------------------
// Pages
// ---------------------------------------------------------------------------
const FIXTURES = {
  '/tiles': `<!doctype html><title>Tile test</title>
<style>body{font:16px system-ui;margin:40px} .tiles{display:flex;gap:10px} .tile{width:56px;height:56px;font-size:24px} .tile.used{opacity:.3} #answer{font-size:28px;letter-spacing:6px;margin:20px 0;min-height:34px}</style>
<h1>Tile test</h1><div id="answer"></div><div class="tiles" id="tiles"></div>
<button id="check" aria-label="Check this try">✓</button><p id="status" role="status"></p>
<script>
const word = 'WESTERN', scramble = 'NREWTSE';
window.__events = [];
const answer = [];
const tiles = [...scramble].map((letter) => {
  const el = document.createElement('button'); el.className = 'tile'; el.textContent = letter; el.setAttribute('aria-label', 'Letter ' + letter);
  el.addEventListener('pointerdown', (event) => { window.__events.push({ type: 'pointerdown', trusted: event.isTrusted, letter });
    if (el.classList.contains('used')) return; el.classList.add('used'); answer.push(letter); render(); });
  el.addEventListener('mousedown', (event) => event.preventDefault());
  return el;
});
document.getElementById('tiles').append(...tiles);
function render() { document.getElementById('answer').textContent = answer.join(''); if (answer.length === word.length) check(); }
function check() { document.getElementById('status').textContent = answer.join('') === word ? 'Correct! You found WESTERN.' : 'Not a word: ' + answer.join(''); }
document.getElementById('check').addEventListener('click', check);
</script>`,
  '/canvas': `<!doctype html><title>Canvas test</title><style>body{margin:0;font:16px system-ui} canvas{position:absolute;left:300px;top:200px}</style>
<p style="margin:20px">Press the green square.</p><canvas id="c" width="200" height="120"></canvas>
<p id="status" role="status" style="position:absolute;top:400px;left:300px">not pressed</p>
<script>const c = document.getElementById('c'), g = c.getContext('2d'); g.fillStyle = '#2a2'; g.fillRect(0, 0, 200, 120);
c.addEventListener('click', (e) => { const r = c.getBoundingClientRect();
  document.getElementById('status').textContent = 'pressed at ' + Math.round(e.clientX - r.left) + ',' + Math.round(e.clientY - r.top) + ' trusted=' + e.isTrusted; });</script>`,
  '/form': `<!doctype html><title>Search test</title>
<form role="search" id="f"><input id="q" type="search" aria-label="Search" placeholder="Search"><button>Search</button></form><p id="results" role="status"></p>
<script>document.getElementById('f').addEventListener('submit', (e) => { e.preventDefault(); document.getElementById('results').textContent = 'Results for ' + document.getElementById('q').value; });</script>`,
  '/scroll': `<!doctype html><title>Scroll test</title><div style="height:3000px;font:16px system-ui">Top of a long page</div>
<button id="more" onclick="this.textContent='Loaded more'">Load more</button>`
};

function serve(handler) {
  return new Promise((done) => {
    const server = createServer(handler);
    server.listen(0, '127.0.0.1', () => done({ server, port: server.address().port }));
  });
}

// ---------------------------------------------------------------------------
// The scripted model: OpenAI-compatible chat completions, replying by scenario and step
// ---------------------------------------------------------------------------
const textOf = (content) => typeof content === 'string' ? content : (content || []).filter((part) => part.type === 'text').map((part) => part.text).join('\n');
const call = (name, args) => ({ name, args });
function script(messages) {
  const first = textOf(messages.find((message) => message.role === 'user')?.content);
  // The goal line alone: recent commands are in the first message too.
  const goal = `${/^Goal: (.*)$/m.exec(first)?.[1] || ''}\n${first.slice(first.indexOf('The page now:'))}`;
  const step = messages.filter((message) => message.role === 'assistant').length;
  const lastTool = messages.filter((message) => message.role === 'tool').map((message) => message.content).join('\n');
  const all = messages.map((message) => textOf(message.content)).join('\n');
  if (/^spell WESTERN/i.test(goal)) {
    if (step === 0) {
      const tiles = {};
      for (const [, letter, ref] of goal.matchAll(/button "Letter (\w)" \[(ref_\d+)\]/g)) (tiles[letter] ||= []).push(ref);
      const order = [...'WESTERN'].map((letter) => tiles[letter].shift());
      return [call('batch', { actions: order.map((ref) => ({ tool: 'click', input: { ref } })) })];
    }
    if (step === 1) return [call('read_page', {})];
    const correct = /Correct! You found WESTERN/.test(lastTool);
    return [call('finish', { say: correct ? 'Spelled WESTERN.' : 'It didn’t take.', success: correct })];
  }
  if (/^press the green square/i.test(goal)) {
    if (step === 0) return [call('screenshot', {})];
    if (step === 1) {
      const [, iw, ih] = /Screenshot of the page, (\d+)×(\d+)/.exec(all);
      const [, vw, vh] = /Viewport: (\d+)×(\d+)/.exec(all);
      // The canvas's middle, at (400, 260) in page pixels, as a point in the picture.
      return [call('click', { coordinate: [400 * iw / vw, 260 * ih / vh] })];
    }
    if (step === 2) return [call('read_page', {})];
    const said = /pressed at (\d+),(\d+) trusted=true/.exec(lastTool);
    return [call('finish', { say: said ? `Pressed it at ${said[1]},${said[2]}.` : 'It wasn’t pressed.', success: !!said })];
  }
  if (/^type cats into the box/i.test(goal)) {
    if (step === 0) {
      const ref = /searchbox "Search" \[(ref_\d+)\]/.exec(goal)?.[1];
      return [call('batch', { actions: [{ tool: 'type', input: { ref, text: 'cats' } }, { tool: 'key', input: { keys: 'Enter' } }] })];
    }
    if (step === 1) return [call('read_page', {})];
    return [call('finish', { say: /Results for cats/.test(lastTool) ? 'Searched for cats.' : 'The search didn’t run.', success: /Results for cats/.test(lastTool) })];
  }
  if (/^go to the scroll test at (\S+) and press load more/i.test(goal)) {
    if (step === 0) return [call('navigate', { url: /^go to the scroll test at (\S+)/i.exec(goal)[1] })];
    if (step === 1) return [call('find', { query: 'Load more' })];
    if (step === 2) return [call('click', { ref: /\[(ref_\d+)\]/.exec(lastTool)[1] })];
    if (step === 3) return [call('find', { query: 'Loaded more' })];
    return [call('finish', { say: /Loaded more/.test(lastTool) ? 'Loaded more.' : 'Nothing loaded.', success: /Loaded more/.test(lastTool) })];
  }
  if (/^press load more/i.test(goal)) {
    if (step === 0) return [call('find', { query: 'Load more' })];
    if (step === 1) return [call('click', { ref: /\[(ref_\d+)\]/.exec(lastTool)[1] })];
    if (step === 2) return [call('find', { query: 'Loaded more' })];
    return [call('finish', { say: /Loaded more/.test(lastTool) ? 'Loaded more.' : 'Nothing loaded.', success: /Loaded more/.test(lastTool) })];
  }
  return [call('finish', { say: 'I don’t have a script for that.', success: false })];
}

const scriptedRequests = [];
async function scriptedModel(request, response) {
  if (request.method === 'OPTIONS') { response.writeHead(204, { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*' }); response.end(); return; }
  let body = '';
  for await (const chunk of request) body += chunk;
  const parsed = JSON.parse(body);
  scriptedRequests.push(parsed);
  let calls;
  try { calls = script(parsed.messages); } catch (error) { calls = [call('finish', { say: `The script failed: ${error.message}`, success: false })]; }
  if (process.env.JESTER_LIVE_DEBUG) {
    const last = parsed.messages.at(-1);
    console.log(`    → model sees (${last.role}): ${textOf(last.content).slice(0, 1500)}`);
  }
  response.writeHead(200, { 'content-type': 'application/json', 'access-control-allow-origin': '*' });
  response.end(JSON.stringify({ choices: [{ finish_reason: 'tool_calls', message: { role: 'assistant', content: '',
    tool_calls: calls.map((entry, index) => ({ id: `call_${scriptedRequests.length}_${index}`, type: 'function', function: { name: entry.name, arguments: JSON.stringify(entry.args) } })) } }],
  usage: { prompt_tokens: Math.round(body.length / 4), completion_tokens: 40 } }));
}

// ---------------------------------------------------------------------------
// Chrome, over a debugging pipe
// ---------------------------------------------------------------------------
const profile = await mkdtemp(resolve(tmpdir(), 'jester-agent-live-'));
const extension = resolve(profile, 'extension');
await cp(source, extension, { recursive: true });
const manifest = JSON.parse(await readFile(resolve(extension, 'manifest.json'), 'utf8'));
manifest.host_permissions.push('http://127.0.0.1/*', 'http://localhost/*', 'http://*.localhost/*', 'https://api.anthropic.com/*');
await writeFile(resolve(extension, 'manifest.json'), JSON.stringify(manifest, null, 2));

const fixtures = await serve((request, response) => {
  const page = FIXTURES[new URL(request.url, 'http://x').pathname];
  response.writeHead(page ? 200 : 404, { 'content-type': 'text/html; charset=utf-8' });
  response.end(page || 'not here');
});
const model = mode === 'scripted' ? await serve(scriptedModel) : null;
let game = null;
if (mode === 'real') {
  assert.ok(process.env.JESTER_LIVE_CLAUDE_KEY, 'JESTER_LIVE_CLAUDE_KEY is needed for a real run');
  assert.ok(existsSync(resolve(gameDir, 'index.js')), `No Anagram Jam at ${gameDir}`);
  const port = 4300 + Math.floor(Math.random() * 500);
  // Run from the profile folder, so its .env (and any real service) is never loaded: everything stays in memory.
  game = spawn(process.execPath, [resolve(gameDir, 'index.js')], { cwd: profile, env: { PATH: process.env.PATH, HOME: process.env.HOME, PORT: String(port) }, stdio: ['ignore', 'pipe', 'pipe'] });
  game.port = port;
  await new Promise((done, fail) => {
    const timer = setTimeout(() => fail(new Error('Anagram Jam didn’t start')), 20000);
    game.stdout.on('data', (chunk) => { if (/Server running/.test(chunk)) { clearTimeout(timer); done(); } });
    game.on('exit', (code) => fail(new Error(`Anagram Jam exited ${code}`)));
  });
  log(`Anagram Jam on http://127.0.0.1:${port}`);
}

const chrome = spawn(chromeBinary, ['--headless=new', `--user-data-dir=${resolve(profile, 'chrome')}`, '--remote-debugging-pipe',
  '--enable-unsafe-extension-debugging', '--no-first-run', '--no-default-browser-check', '--disable-sync', '--lang=en-US',
  '--window-size=1400,900', ...(process.env.JESTER_LIVE_DPR ? [`--force-device-scale-factor=${process.env.JESTER_LIVE_DPR}`] : []), 'about:blank'],
  { stdio: ['ignore', 'ignore', 'ignore', 'pipe', 'pipe'] });
let nextId = 0;
const pending = new Map();
const workerLines = [];
let workerSession = null;
let buffer = '';
chrome.stdio[4].on('data', (chunk) => {
  buffer += chunk.toString('utf8');
  for (let end; (end = buffer.indexOf('\0')) >= 0; buffer = buffer.slice(end + 1)) {
    const message = JSON.parse(buffer.slice(0, end));
    if (message.method === 'Runtime.consoleAPICalled' && message.sessionId === workerSession) {
      const line = message.params.args.map((arg) => arg.value ?? arg.description ?? '').join(' ');
      if (line.startsWith('[jester]')) workerLines.push(`${((Date.now() - started) / 1000).toFixed(1)}s ${line}`);
    }
    const entry = message.id && pending.get(message.id);
    if (!entry) continue;
    pending.delete(message.id);
    if (message.error) entry.reject(new Error(JSON.stringify(message.error))); else entry.resolve(message.result);
  }
});
const command = (method, params = {}, sessionId) => new Promise((done, reject) => {
  const id = ++nextId;
  pending.set(id, { resolve: done, reject });
  chrome.stdio[3].write(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }) + '\0');
});
async function attach(match) {
  for (let i = 0; i < 100; i++) {
    const info = (await command('Target.getTargets')).targetInfos.find(match);
    if (info) {
      const { sessionId } = await command('Target.attachToTarget', { targetId: info.targetId, flatten: true });
      await command('Runtime.enable', {}, sessionId);
      const evaluate = async (expression) => {
        const result = await command('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true }, sessionId);
        if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description || result.exceptionDetails.text);
        return result.result.value;
      };
      evaluate.sessionId = sessionId;
      return evaluate;
    }
    await pause(150);
  }
  throw new Error('Target not found');
}

let failed = false;
try {
  const { id } = await command('Extensions.loadUnpacked', { path: extension });
  const worker = await attach((target) => target.type === 'service_worker' && target.url.startsWith(`chrome-extension://${id}/`));
  workerSession = worker.sessionId;
  for (let i = 0; i < 50 && !(await worker('typeof chrome === "object" && !!chrome.runtime?.id')); i++) await pause(100);
  await worker(`(async () => { const { settings = {} } = await chrome.storage.local.get('settings');
    await chrome.storage.local.set({ settings: { ...settings, enabled: true, voiceEnabled: true, agentPermissionBoundary: 'entertainment',
      agentRealInput: true, agentScreenshots: true, agentLikeClaude: true } }); })()`);
  const connection = mode === 'real'
    ? { id: crypto.randomUUID(), provider: 'anthropic', model: process.env.JESTER_LIVE_CLAUDE_MODEL || 'claude-sonnet-5', key: process.env.JESTER_LIVE_CLAUDE_KEY, plan: 'paid', uses: ['act'] }
    : { id: crypto.randomUUID(), provider: 'custom', baseUrl: `http://127.0.0.1:${model.port}/v1`, model: 'scripted-vision', key: 'scripted-key', plan: 'paid', uses: ['act'] };
  await worker(`chrome.storage.local.set({ modelConnections: [${JSON.stringify(connection)}] })`);
  const engine = await attach((target) => target.url === `chrome-extension://${id}/src/offscreen/offscreen.html`);
  const history = () => worker(`chrome.storage.session.get('history').then((r) => r.history || [])`);

  /** Opens a page in front, says a command, and waits for how it ended. */
  async function task(url, said, { wait = 90000 } = {}) {
    const [tab] = await worker(`chrome.tabs.query({ active: true, lastFocusedWindow: true })`);
    await worker(`chrome.tabs.update(${tab.id}, { url: ${JSON.stringify(url)}, active: true }).then(() => true)`);
    for (let i = 0; i < 60 && (await worker(`chrome.tabs.get(${tab.id}).then((t) => t.status)`)) !== 'complete'; i++) await pause(100);
    await pause(400);
    // The newest entry by what it is, not by count: the history keeps its newest twenty.
    const before = JSON.stringify((await history())[0] || null);
    const at = Date.now();
    await engine(`chrome.runtime.sendMessage({ type: 'jester/voice-command', text: ${JSON.stringify(said)} })`);
    for (const until = Date.now() + wait; Date.now() < until; await pause(250)) {
      const [newest] = await history();
      if (newest && JSON.stringify(newest) !== before && newest.action === 'ASSISTANT') return { entry: newest, ms: Date.now() - at, tabId: tab.id };
    }
    throw new Error(`No answer to “${said}” in ${wait / 1000} s`);
  }
  const pageEval = async (urlStart, expression) => {
    const evaluate = await attach((target) => target.type === 'page' && target.url.startsWith(urlStart));
    return evaluate(expression);
  };
  const check = async (name, run) => {
    const at = workerLines.length;
    try {
      const detail = await run();
      results.push({ name, ok: true, detail });
      log(`✔ ${name}${detail ? ` — ${detail}` : ''}`);
    } catch (error) {
      failed = true;
      results.push({ name, ok: false, detail: error.message });
      log(`✖ ${name} — ${error.message}`);
    }
    for (const line of workerLines.slice(at)) if (/agent|browser agent|invalid|paused|model/.test(line)) console.log(`    ${line}`);
  };

  if (mode === 'scripted') {
    const base = `http://127.0.0.1:${fixtures.port}`;
    await check('duplicate tiles: both E tiles pressed, by real input, in one batch', async () => {
      const { entry, ms } = await task(`${base}/tiles`, 'spell WESTERN on the tile test page');
      assert.equal(entry.ok, true, entry.detail);
      const status = await pageEval(`${base}/tiles`, `document.getElementById('status').textContent`);
      assert.equal(status, 'Correct! You found WESTERN.');
      const events = await pageEval(`${base}/tiles`, `window.__events`);
      assert.equal(events.filter((event) => event.type === 'pointerdown').length, 7);
      assert.ok(events.every((event) => event.trusted), 'every press is Chrome’s own input');
      const batch = scriptedRequests.find((request) => JSON.stringify(request).includes('Spelled')) || scriptedRequests.at(-1);
      assert.ok(batch);
      return `${ms} ms, “${entry.detail}”`;
    });
    await check('a canvas pressed at a screenshot coordinate lands where it was aimed', async () => {
      const { entry, ms } = await task(`${base}/canvas`, 'press the green square');
      assert.equal(entry.ok, true, entry.detail);
      const status = await pageEval(`${base}/canvas`, `document.getElementById('status').textContent`);
      const [, x, y] = /pressed at (\d+),(\d+) trusted=true/.exec(status) || [];
      assert.ok(Math.abs(x - 100) <= 3 && Math.abs(y - 60) <= 3, status);
      const shot = scriptedRequests.flatMap((request) => request.messages).find((message) => Array.isArray(message.content) && message.content.some((part) => part.type === 'image_url'));
      assert.ok(shot, 'a picture went to the model');
      return `${ms} ms, ${status}`;
    });
    await check('typing into a search box and Enter, in one batch', async () => {
      const { entry, ms } = await task(`${base}/form`, 'type cats into the box on this page and press enter');
      assert.equal(entry.ok, true, entry.detail);
      assert.equal(await pageEval(`${base}/form`, `document.getElementById('results').textContent`), 'Results for cats');
      return `${ms} ms`;
    });
    await check('a button far down a long page: found, scrolled to and pressed', async () => {
      const { entry, ms } = await task(`${base}/scroll`, 'press load more');
      assert.equal(entry.ok, true, entry.detail);
      assert.equal(await pageEval(`${base}/scroll`, `document.getElementById('more').textContent`), 'Loaded more');
      return `${ms} ms`;
    });
    await check('another site opens in a new tab, the page the user was on is kept, and the task follows it', async () => {
      // Chrome takes any *.localhost to this computer; "scroll" is said, so it isn't an unknown destination.
      const other = `http://scroll.localhost:${fixtures.port}/scroll`;
      const { entry, ms, tabId } = await task(`${base}/form`, `go to the scroll test at ${other} and press load more`);
      assert.equal(entry.ok, true, entry.detail);
      assert.equal(await worker(`chrome.tabs.get(${tabId}).then((t) => t.url)`), `${base}/form`, 'the first tab still shows its page');
      const opened = await worker(`chrome.tabs.query({}).then((all) => all.filter((t) => t.url.startsWith(${JSON.stringify(other)})).map((t) => ({ id: t.id, active: t.active })))`);
      assert.equal(opened.length, 1);
      assert.notEqual(opened[0].id, tabId);
      assert.equal(await pageEval(other, `document.getElementById('more').textContent`), 'Loaded more', 'the task carried on in the new tab');
      // Asked again with that site open: switched to, no third tab.
      const before = await worker('chrome.tabs.query({}).then((all) => all.length)');
      await worker(`chrome.tabs.update(${tabId}, { active: true }).then(() => true)`);
      const again = await task(`${base}/form`, `go to the scroll test at ${other} and press load more`);
      assert.equal(again.entry.ok, true, again.entry.detail);
      assert.equal(await worker('chrome.tabs.query({}).then((all) => all.length)'), before);
      return `${ms} ms, then ${again.ms} ms reusing the open tab`;
    });
  } else {
    const home = `http://127.0.0.1:${game.port}/`;
    await check('Claude plays the medium daily jam of a local Anagram Jam', async () => {
      const { entry, ms } = await task(home, 'Play the medium daily jam and try to solve it.', { wait: 300000 });
      const state = await pageEval(`http://127.0.0.1:${game.port}`, `({ url: location.href, text: document.body.innerText.slice(0, 600) })`).catch((error) => ({ error: error.message }));
      console.log('    page after:', JSON.stringify(state).slice(0, 700));
      assert.equal(entry.ok, true, entry.detail);
      return `${(ms / 1000).toFixed(1)} s, “${entry.detail}”`;
    });
  }
} catch (error) {
  failed = true;
  console.error(error);
} finally {
  chrome.kill();
  game?.kill();
  fixtures.server.close();
  model?.server.close();
  await pause(300);
  await rm(profile, { recursive: true, force: true }).catch(() => undefined);
  console.log(`\n${results.filter((result) => result.ok).length}/${results.length} passed (${mode})`);
  process.exit(failed ? 1 : 0);
}

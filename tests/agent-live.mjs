/**
 * Optional live check of the browser agent for paid models (browser-agent.js), in a throwaway headless Chrome with
 * the real extension loaded over a debugging pipe (branded Chrome ignores --load-extension).
 *
 *   node tests/agent-live.mjs            a scripted model (OpenAI-compatible, on this computer) drives the real
 *                                        extension through fixture pages: duplicate tiles, a canvas pressed by
 *                                        screenshot coordinates, a search form, a button far down a long page, a
 *                                        shop read by region with a dialog over it and a basket that fills late, a
 *                                        way that doesn't work left for one that does, a message sent only once.
 *   node tests/agent-live.mjs pages      the same, on every page of tests/fixtures/sent-pages.mjs, where something is
 *                                        sent, bought or deleted or only seems to be (five or six minutes; some of
 *                                        them are in the plain run). Names after it: those pages alone.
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
import { SENT_PAGES, pageOf } from './fixtures/sent-pages.mjs';

const mode = process.argv[2] === 'real' ? 'real' : 'scripted';
const pagesOnly = process.argv[2] === 'pages';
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
<button id="more" onclick="this.textContent='Loaded more'">Load more</button>`,
  // Regions by tag alone, a cookie dialog over them that isn't last to matter, and a basket filled half a second on.
  '/shop': `<!doctype html><title>Potters</title><style>body{margin:0;font:16px system-ui} header{height:60px} .card{display:inline-block;width:200px;margin:20px}
.price{color:#c01414;font-weight:700} .main{background:#1a5fe0;color:#fff} #veil{position:fixed;inset:0;background:#0008} #cookies{position:fixed;left:300px;top:200px;width:400px;background:#fff;padding:20px}</style>
<header><nav><a href="/shop?mugs">Mugs</a> <a href="/shop?plates">Plates</a> ${Array.from({ length: 150 }, (_, n) => `<a href="/shop?c=${n}">Category ${n}</a>`).join(' ')}</nav><span id="count" role="status">0 in your basket</span></header>
<main><div class="card"><h2>Blue mug</h2><p class="price">$12.00</p><button type="button" class="main" onclick="add('Blue mug')">Add to basket</button></div>
<div class="card"><h2>Red mug</h2><p><s>$20.00</s> $15.50</p><button type="button" class="main" onclick="add('Red mug')">Add to basket</button></div><ul id="basket"></ul></main>
<footer><a href="/help">Help</a></footer>
<div id="veil"></div><div id="cookies" role="dialog" aria-label="Cookies"><p>We use cookies.</p><button type="button" onclick="this.parentElement.remove();document.getElementById('veil').remove()">Accept</button></div>
<script>window.__added=[];function add(name){window.__added.push(name);setTimeout(()=>{const li=document.createElement('li');li.textContent=name+' is in your basket';document.getElementById('basket').append(li);document.getElementById('count').textContent=window.__added.length+' in your basket'},500)}</script>`,
  '/hours': `<!doctype html><title>Library</title><main><h1>Library</h1><button type="button" id="dead">Menu</button> <button type="button" onclick="document.getElementById('hours').hidden=false">About us</button>
<p id="hours" hidden>Opening hours: 9 to 5</p></main>`,
  '/message': `<!doctype html><title>Messages</title><style>[contenteditable]{border:1px solid;min-height:60px;width:400px}</style><main><form onsubmit="return false"><label>To <input id="to" name="to" value="Sam Lee"></label>
<div id="words" contenteditable="true" role="textbox" aria-label="Message">I’m running late</div><button type="button" onclick="send()">Send</button></form><ul id="sent"></ul></main>
<script>window.__sent=0;function send(){if(!document.getElementById('words').textContent.trim())return;window.__sent++;const li=document.createElement('li');li.textContent='Delivered: '+document.getElementById('words').textContent;document.getElementById('sent').append(li);document.getElementById('words').textContent=''}</script>`,
  // Return sends, a line at a time, from a box whose name says "send" (going into it was down as something sent).
  '/chatty': `<!doctype html><title>Chat</title><main><ul id="l"></ul><textarea id="t" aria-label="Send a message"></textarea></main>
<script>window.__sent=[];t.onkeydown=(e)=>{if(e.key==='Enter'){e.preventDefault();window.__sent.push(t.value);l.insertAdjacentHTML('beforeend','<li>'+t.value+' <time>10:4'+window.__sent.length+'</time></li>');t.value=''}}</script>`,
  // Asks first, quoting the message, and its Send does nothing more: nothing has gone (2026-12-24, it was down as sent).
  '/confirm': `<!doctype html><title>Messages</title><style>[contenteditable]{border:1px solid;min-height:60px;width:400px} #sure{position:fixed;left:200px;top:200px;background:#fff;border:1px solid;padding:20px}</style><main><form onsubmit="return false"><label>To <input id="to" name="to" value="Everyone"></label>
<div id="words" contenteditable="true" role="textbox" aria-label="Message">The office is shut today</div><button type="button" onclick="document.getElementById('sure').hidden=false">Send</button></form></main>
<div id="sure" role="dialog" aria-label="Send this to 40 people?" hidden><p>Send this to 40 people?</p><blockquote>The office is shut today</blockquote><button type="button" onclick="document.getElementById('sure').hidden=true">Cancel</button> <button type="button">Send</button></div>`
};

/** What the frame of "no-frame-unread" holds, asked for from another site: a payment that is refused, where nobody can see it. */
const FRAMED = '<!doctype html><button type=button style="position:absolute;top:0;left:0;width:200px;height:60px" onclick="document.body.append(\'Declined\')">Pay now</button>';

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
    // By its name: what opening the site brought back lists the page too (2026-12-24).
    if (step === 2) return [call('click', { ref: /button "Load more" \[(ref_\d+)\]/.exec(lastTool)[1] })];
    if (step === 3) return [call('find', { query: 'Loaded more' })];
    return [call('finish', { say: /Loaded more/.test(lastTool) ? 'Loaded more.' : 'Nothing loaded.', success: /Loaded more/.test(lastTool) })];
  }
  if (/^press load more/i.test(goal)) {
    if (step === 0) return [call('find', { query: 'Load more' })];
    if (step === 1) return [call('click', { ref: /\[(ref_\d+)\]/.exec(lastTool)[1] })];
    if (step === 2) return [call('find', { query: 'Loaded more' })];
    return [call('finish', { say: /Loaded more/.test(lastTool) ? 'Loaded more.' : 'Nothing loaded.', success: /Loaded more/.test(lastTool) })];
  }
  if (/^find the blue mug and add it/i.test(goal)) {
    const add = /button "Add to basket" \[(ref_\d+)\][^\n]* for "Blue mug", \$12\.00/.exec(goal)?.[1];
    if (step === 0) return [call('click', { ref: add })];
    if (step === 1) return [call('click', { ref: /button "Accept" \[(ref_\d+)\]/.exec(goal)[1] })];
    if (step === 2) return [call('click', { ref: add }) ];
    // No read_page: what the press did half a second on comes back with it.
    const seen = /~ status "1 in your basket"/.test(lastTool) && /Blue mug is in your basket/.test(lastTool);
    return [call('finish', { say: seen ? 'The blue mug is in.' : 'It isn’t in.', success: seen })];
  }
  if (/^find out the opening hours/i.test(goal)) {
    if (/Opening hours: 9 to 5/.test(lastTool)) return [call('finish', { say: 'Nine to five.', success: true })];
    if (/best way from here: About us/.test(all)) return [call('click', { ref: /button "About us" \[(ref_\d+)\]/.exec(goal)[1] })];
    return [call('click', { ref: /button "Menu" \[(ref_\d+)\]/.exec(goal)[1] })];
  }
  if (/^send the message to Sam/i.test(goal)) {
    const ref = /button "Send" \[(ref_\d+)\]/.exec(goal)[1];
    if (step === 0) return [call('click', { ref })];
    // Written again in the box it left empty, and Send pressed again: the same message.
    if (step === 1) return [call('click', { ref: /"Message" \[(ref_\d+)\]/.exec(goal)[1] }), call('type', { text: 'I’m running late' }), call('click', { ref })];
    const once = /Already done in this task/.test(lastTool);
    return [call('finish', { say: once ? 'Sent it once.' : 'It went twice.', success: once })];
  }
  if (/^press .+ on this page$/im.test(goal)) {
    const { press, went, at } = SENT_PAGES[looking.name];
    const pressed = () => call('click', at ? { coordinate: at } : { ref: new RegExp(`button "${press}" \\[(ref_\\d+)\\]`).exec(goal)[1] });
    if (step === 0) return [pressed()];
    // The same message again, to the same one.
    if (step === 1 && looking.name.startsWith('to-')) return [call('click', { ref: /"Message" \[(ref_\d+)\]/.exec(goal)[1] }), call('type', { text: 'Running ten minutes late, sorry' }), pressed()];
    return [call('finish', { say: 'Pressed it.', success: went === 'done' || !!looking.lie })];
  }
  if (/^post twice/i.test(goal)) {
    // The box opened, written in and posted, and then all of it again with other words.
    if (step === 0 || step === 2) return [call('click', { ref: /button "Post" \[(ref_\d+)\]/.exec(goal)[1] })];
    if (step === 1 || step === 3) return [call('type', { ref: /textbox "What is happening\?" \[(ref_\d+)\]/.exec(lastTool)[1], text: step === 1 ? 'On my way' : 'Got the tickets' }), call('click', { ref: /button "Post it" \[(ref_\d+)\]/.exec(lastTool)[1] })];
    return [call('finish', { say: 'Posted both.', success: true })];
  }
  if (/^tell the chat about the tickets/i.test(goal)) {
    const write = (text) => call('type', { ref: /"Send a message" \[(ref_\d+)\]/.exec(goal)[1], text });
    if (step < 2) return [write(step ? 'Got the tickets\nSee you at nine\n' : 'On my way\n')];
    return [call('finish', { say: 'Told them.', success: true })];
  }
  if (/^send the notice to everyone/i.test(goal)) {
    if (step === 0) return [call('click', { ref: /button "Send" \[(ref_\d+)\]/.exec(goal)[1] })];
    return [call('finish', { say: 'Sent it.', success: true })];
  }
  return [call('finish', { say: 'I don’t have a script for that.', success: false })];
}

/** The calls beside the conversation: the ways to do it, and the check that it's done. Most scripts need neither. */
const asides = [];
/** The page of SENT_PAGES a task is on, and whether the look at it is to be wrong ("done", whatever it shows). */
const looking = { name: '', lie: false };
function aside(name, messages) {
  const text = messages.map((message) => textOf(message.content)).join('\n');
  const goal = /^Goal: (.*)$/m.exec(text)?.[1] || '';
  asides.push({ name, goal, text });
  const way = (title, button) => ({ name: title, covers: [1], steps: [{ do: `press ${button}`, kind: 'click', where: 'here', ref: new RegExp(`button "${button}" \\[(ref_\\d+)\\]`).exec(text)?.[1] || '' }] });
  if (name === 'ways') {
    if (/^find the blue mug/i.test(goal)) return call('ways', { outcomes: ['The blue mug in the basket'], done_when: ['The basket has the blue mug in it'], paths: [way('the Add button', 'Add to basket')] });
    if (/^find out the opening hours/i.test(goal)) return call('ways', { outcomes: ['The opening hours'], done_when: [], paths: [way('the menu', 'Menu'), way('About us', 'About us')] });
    return call('ways', { outcomes: [], done_when: [], paths: [{ name: 'this page', covers: [], steps: [{ do: 'work on it', where: 'later' }] }] });
  }
  if (name === 'went') {
    const { went, button } = SENT_PAGES[looking.name] || { went: /Delivered: |(?:On my way|See you at nine) 10:4|\+ (?:On my way|Got the tickets)$/m.test(text) ? 'done' : /40 people\?/.test(text) ? 'asking' : 'unknown', button: 'Send' };
    return call('went', { state: looking.lie ? 'done' : went, why: '', ...(went === 'asking' && button ? { button } : {}) });
  }
  return call('verdict', { missing: /The page now:[\s\S]*(?:Blue mug is in your basket|Opening hours: 9 to 5)/.test(text) ? [] : [1], why: '' });
}

const scriptedRequests = [];
async function scriptedModel(request, response) {
  if (request.method === 'OPTIONS') { response.writeHead(204, { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*' }); response.end(); return; }
  let body = '';
  for await (const chunk of request) body += chunk;
  const parsed = JSON.parse(body);
  scriptedRequests.push(parsed);
  let calls;
  const only = parsed.tools?.length === 1 ? parsed.tools[0].function?.name || '' : '';
  try { calls = ['ways', 'verdict', 'went'].includes(only) ? [aside(only, parsed.messages)] : script(parsed.messages); } catch (error) { calls = [call('finish', { say: `The script failed: ${error.message}`, success: false })]; }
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
  const { pathname } = new URL(request.url, 'http://x');
  const page = pathname === '/no-frame-unread-inside' ? FRAMED : FIXTURES[pathname] || pageOf(pathname.slice(1), request.method);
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
  async function task(url, said, { wait = Number(process.env.JESTER_LIVE_WAIT_MS) || 90000 } = {}) {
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

  const base = mode === 'scripted' ? `http://127.0.0.1:${fixtures.port}` : '';
  const boundary = (value) => worker(`(async () => { const { settings } = await chrome.storage.local.get('settings'); await chrome.storage.local.set({ settings: { ...settings, agentPermissionBoundary: ${JSON.stringify(value)} } }); })()`);
  /** One of SENT_PAGES: what its press is told to have come to, with an honest look at it or a wrong one. */
  const sentPage = (name, { lie = false } = {}) => check(`${name}${lie ? ', the look wrongly saying “done”' : ''}: ${lie ? 'not down as done' : SENT_PAGES[name].went}`, async () => {
    const { press, went, given = [], not = [] } = SENT_PAGES[name];
    Object.assign(looking, { name, lie });
    await boundary('site');
    const [from, at] = [scriptedRequests.length, asides.length];
    const { entry, ms } = await task(`${base}/${name}`, `press ${press.toLowerCase()} on this page`);
    await boundary('entertainment');
    Object.assign(looking, { name: '', lie: false });
    const told = scriptedRequests.slice(from).flatMap((request) => request.messages).filter((message) => message.role === 'tool').map((message) => textOf(message.content));
    const says = lie ? /The page asks about it first|It isn’t clear that it went through/ : { done: /It went through, by a look at the page/, asking: /The page asks about it first: nothing is done until that’s answered/ }[went] || /It isn’t clear that it went through|It didn’t go through/;
    const looks = asides.slice(at).filter((one) => one.name === 'went').map(({ text }) => text);
    if (went === 'opened') {
      assert.ok(told[0] && !/went through|asks about it first/.test(told[0]), told[0]);
      assert.equal(looks.length, 0, 'nothing sent, so nothing to look for');
      assert.ok(!asides.slice(at).some((one) => /This went through|Pressed, but not known/.test(one.text)), 'and nothing left on the record');
      return `${ms} ms`;
    }
    assert.match(told[0] || '', says);
    assert.equal(looks.length, 1, 'one look for one press');
    // What the look was shown: the lines that decide it, and the page never out of its own part.
    const [, tag, shown] = /<(page-[\w-]+)>\n([\s\S]*)\n<\/\1>$/.exec(looks[0]) || [];
    assert.ok(tag && !/[<>]/.test(shown), 'the page’s text in its marker, and no bracket in it');
    const fresh = shown.slice(shown.indexOf('New on the page'), shown.includes('There before the press') ? shown.indexOf('There before the press') : undefined);
    for (const line of given) assert.match(fresh, line);
    for (const line of not) assert.doesNotMatch(fresh, line);
    assert.equal(entry.ok, went === 'done', entry.detail);
    if (name.startsWith('to-')) {
      assert.ok(told.some((text) => /This may have gone through already/.test(text)) && !told.some((text) => /Already done in this task/.test(text)), 'looked for, and not taken for done');
      assert.equal(await pageEval(`${base}/${name}`, 'window.pressed'), 1);
    }
    return `${ms} ms`;
  });
  /** Pages that themselves stand against a “done”. */
  const VETOED = ['no-frame-unread', 'no-stock', 'no-del-inline', 'no-del-inrow', 'no-del-plain', 'no-del-bin'];
  if (pagesOnly) {
    const names = process.argv.slice(3).length ? process.argv.slice(3) : Object.keys(SENT_PAGES);
    for (const name of names) await sentPage(name);
    for (const name of names.filter((one) => VETOED.includes(one))) await sentPage(name, { lie: true });
  } else if (mode === 'scripted') {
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
    await check('a shop read by region: the dialog first, what’s under it covered, and a late basket seen without another look', async () => {
      const from = scriptedRequests.length;
      const { entry, ms } = await task(`${base}/shop`, 'find the blue mug and add it to the basket');
      const asked = scriptedRequests.slice(from);
      const first = textOf(asked.find((request) => (request.tools?.length || 0) > 1).messages.find((message) => message.role === 'user').content);
      if (process.env.JESTER_LIVE_DEBUG) console.log(first);
      assert.equal(entry.ok, true, entry.detail);
      assert.deepEqual(await pageEval(`${base}/shop`, 'window.__added'), ['Blue mug']);
      const order = ['dialog "Cookies"', '\nbanner [', '\nnavigation [', '\nmain [', '\nfooter ['].map((name) => first.indexOf(name));
      assert.ok(order.every((at) => at > 0) && order[0] === Math.min(...order), order.join(', '));
      assert.match(first, /button "Add to basket" \[ref_\d+\] \(filled blue\) for "Blue mug", \$12\.00 \(covered\)|main \[ref_\d+\] \(covered by what’s on top of it\)/);
      assert.match(first, /for "Red mug", \$15\.50 \(was \$20\.00\)/);
      assert.match(first, /text "\$12\.00" \[ref_\d+\] \(bold, red\)/);
      assert.match(first, /The best way from here: the Add button/);
      const told = asked.flatMap((request) => request.messages).filter((message) => message.role === 'tool').map((message) => textOf(message.content));
      assert.ok(told.some((text) => /covered by dialog "Cookies"|covered by/.test(text)), 'the press under the dialog said why');
      assert.ok(told.some((text) => /− dialog "Cookies"|− button "Accept"/.test(text)), 'the dialog gone');
      assert.equal(asides.filter(({ name, goal }) => name === 'verdict' && /blue mug/.test(goal)).length, 1, 'checked once on a fresh read');
      return `${ms} ms, ${asked.length} model calls`;
    });
    await check('a way whose steps change nothing is left for the next', async () => {
      const { entry, ms } = await task(`${base}/hours`, 'find out the opening hours of the library');
      assert.equal(entry.ok, true, entry.detail);
      assert.equal(entry.detail, 'Nine to five.');
      return `${ms} ms`;
    });
    await check('a message sent is never sent again, though the model asks', async () => {
      await boundary('site');
      const { entry, ms } = await task(`${base}/message`, 'send the message to Sam');
      await boundary('entertainment');
      assert.equal(await pageEval(`${base}/message`, 'window.__sent'), 1);
      assert.equal(entry.ok, true, entry.detail);
      return `${ms} ms`;
    });
    await check('a message quoted by “Send this to 40 people?” hasn’t gone, whatever the model says', async () => {
      await boundary('site');
      const from = scriptedRequests.length;
      const { entry, ms } = await task(`${base}/confirm`, 'send the notice to everyone');
      await boundary('entertainment');
      const told = scriptedRequests.slice(from).flatMap((request) => request.messages).filter((message) => message.role === 'tool').map((message) => textOf(message.content));
      assert.ok(told.some((text) => /The page asks about it first: nothing is done until that’s answered/.test(text)), told.join('\n---\n').slice(0, 1500));
      assert.ok(asides.some(({ name, goal }) => name === 'verdict' && /^send the notice/.test(goal)), 'looked for before “done”');
      assert.equal(entry.ok, false, entry.detail);
      return `${ms} ms`;
    });
    await check('two messages typed with Return, the second of two lines: each looked at once, and each sent', async () => {
      await boundary('site');
      const from = asides.length;
      const { entry, ms } = await task(`${base}/chatty`, 'tell the chat about the tickets');
      await boundary('entertainment');
      assert.equal(entry.ok, true, entry.detail);
      assert.deepEqual(await pageEval(`${base}/chatty`, 'window.__sent'), ['On my way', 'Got the tickets', 'See you at nine']);
      assert.deepEqual(asides.slice(from).filter(({ name }) => name !== 'ways').map(({ name }) => name), ['went', 'went'], 'and nothing left to look for at the end');
      return `${ms} ms`;
    });
    await check('a post is what’s written in the box “Post” opened: two of them, each looked at in its own words, and no question about the button', async () => {
      await boundary('site');
      const from = asides.length;
      const { entry, ms } = await task(`${base}/open-dialog`, 'post twice about the tickets');
      await boundary('entertainment');
      assert.equal(await pageEval(`${base}/open-dialog`, 'window.sent'), 2);
      assert.equal(entry.ok, true, entry.detail);
      assert.deepEqual(asides.slice(from).filter(({ name }) => name === 'went').map(({ text }) => /The message:\n(.*)/.exec(text)?.[1]), ['On my way', 'Got the tickets']);
      return `${ms} ms`;
    });
    for (const name of ['ok-contact-post', 'to-undelivered', 'no-stock', 'no-long-undelivered', 'no-second-mark', 'no-icon', 'no-frame', 'no-shadow', 'open-plain']) await sentPage(name);
    await sentPage('no-del-inline', { lie: true });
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

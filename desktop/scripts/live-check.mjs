/**
 * The real Jester, end to end, on a scratch profile: main.js and all it
 * starts, his window's own pages, and model servers that are this script's, so
 * what a model "says" and when it fails is scripted. What the unit tests take
 * on trust is checked here: that main.js wires the pieces together, and that
 * what's typed to him comes back through them.
 *
 *   npm run live-check              every scenario
 *   npm run live-check -- models    only the ones named
 *   npm run live-check -- tasks --shots <folder>    with pictures of his window saved there
 *
 * Nothing of the user's is touched: no camera or mic (JESTER_FAKE_MEDIA), no
 * real input (JESTER_DRIVER_DRY), no keychain (safeStorage is stubbed, so the
 * scratch profile's models are kept as they're written), no link to Chrome, no
 * model of theirs (this computer's is unticked, or a run with Ollama up would
 * load it), and a data folder under the system's temp one that's removed after.
 * His window opens faint, unfocused and click-through, so it's in nobody's way.
 *
 * Scenarios:
 *   stale    a conversation summed up yesterday reaches the model as yesterday's, with the line that says what it
 *            called upcoming has likely happened, and the rule against calling a date gone by upcoming.
 *   self     what he's asked to remember is kept in the vault and "forget that" takes it back out; "what do you know
 *            about me?" reaches the model with all of About me; a named thing is forgotten by the model's pick from
 *            numbered lists; and someone in a hurry is said to be, in the brackets before their words.
 *   clock    a line due while he wasn't running is told when he starts, saying when it was for; one due while the
 *            screen's locked is held, and told a moment after it's unlocked; unlocking is the day's first sit-down
 *            once; and asked how long they've been at it, the model is given when they sat down.
 *   tasks    a timer set, asked after and cancelled on the user's own words with no model asked; a reminder the
 *            model asks for said back from what was kept, told when it's due, and ticked off by "done"; a wrong
 *            pick ticking nothing; a task nobody asked for not made; the list reaching the model when asked; and
 *            cards: a timer's under his line and on the shelf, a reminder's with Snooze, a note's with Open; and the
 *            Tasks screen: its cards, a box ticked by a click, and the count on its button.
 *   brief    calendar check-ins; scheduled briefing offers with Read/Later/Dismiss; consent, saved replay and explicit
 *            refresh; expandable source details, calendar navigation, and custom briefings from recorded tasks.
 *   offers   work he offers to do, as Claude Duet does: a call's link before it, what's due and a model's reminder at
 *            the end of a brief; answered typed, in part ("just the first"), and by a click on its card's Yes.
 *   phone    a topic made in Settings and shown there alone; a test sent; then, with the screen locked, a reminder
 *            goes to the phone and isn't said again on unlocking; with the server failing it's held and said then.
 *   mail     a Google account signed in through a pretend browser and a pretend Google (a web client, back to a port
 *            here); only a person's email read, said with what they want and asked about; its reply sent after ten
 *            seconds through a pretend Gmail server that pauses it for an OK, and another called back with Undo; and
 *            said once. Nothing real is signed in to, read or sent.
 *   compose  the email box on an email his model writes (2026-12-17): edited on a page, sent as left through a pretend
 *            Gmail's pause for an OK by a typed yes, or called off; a reply's people read from Gmail.
 *   offer    the email box on a reply drafted under an email that came in (2026-12-17): its people as Gmail works them
 *            out, typed into in his window and sent as left after its seconds, Undo bringing it back with the edits,
 *            Cancel, one sent unchanged with no recipients of its own, and one Gmail refused and tried again.
 *            (Run alone its seconds are three, JESTER_SEND_DELAY_MS; with `mail` they're the ten.)
 *   setup    Getting started says what's needed and what can be added, each with where it's done, and how it stands.
 *   permissions  asked to type, or to do a task by hand, without Accessibility, he says what's missing and where
 *            it's switched on, macOS is asked and its settings opened there (logged, not done), and his model is told;
 *            allowed again, the same words are done.
 *   ring     a timer that's up is said and then rings: a pill with its name and a Stop, its card in his window
 *            saying Ringing; a click on either stops it, and so does talking to him. Silent here.
 *   models   paid models are asked before free ones; a paid one that fails is covered for by the free one, and
 *            left alone for the next turn; Settings › Models says the order and what each has answered.
 *   research background searches show progress in his window, source cards open only on a click, more than three
 *            collapse, and progress moves to the pill only while his window is hidden or minimized. The worker
 *            serves this script's fixtures: no page is fetched and no browser is opened.
 *   search   web search's page in Settings with a pretend Brave and a pretend Obscura: a key that isn't one refused, a
 *            good one kept, a question answered from the page read, and Bing standing in once the key's removed.
 *   gallery  only when named: it uses the real internet, with nothing of the user's sent. The real Obscura (fetched into
 *            the scratch folder, or JESTER_CHECK_OBSCURA's folder) finds videos and pictures; they're a card on his line;
 *            "play the second one", "pause", "next" and "close that" are done in his window, and with it out of the way
 *            in the small viewer, with no model asked. Muted. The Claude that asks for them is pretended.
 *   scripts  a folder of pretend lamps added in Controls through + and its review; its block's state read, a button,
 *            a chip, a slider dragged and a colour run from the page; "turn off the desk lamp" run with no model; a
 *            model's "run" said back as how it went; a run kept with a task and done when it's due; and a scene, made
 *            in Controls and run by its name. The lamps are a script in the scratch folder: no real device is touched.
 *   tools    with a Claude model talking (pretended: its address is answered here, nothing reaches Anthropic), he's
 *            given his tools by name: a call to the computer is done and its result goes back to the model, whose own
 *            words are what's said; a question to the user shows its answers, is answered by typing, and the choice
 *            is kept and listed in Settings › Tools and choices; and his tools open to other apps over his own
 *            socket, speaking MCP, only while Settings says so.
 *   hermes   only when named. Hermes, for big jobs, against a stand-in that speaks its Runs API: asked for something
 *            big, his model hands it on and he says only that he's started; a risky step is asked of the user; how it
 *            ended is told in brief and written in full; Hermes reaches his tools over its own socket, and Claude
 *            through his door. Nothing reaches the real Hermes or Anthropic.
 *   messages texts (messages/index.js), on a Messages history, contacts and Focus folder of this script's making:
 *            turned on in Settings, which says it reads and how many contacts it has; a contact's text told in his
 *            window as who wrote, its words on the card only; a verification code kept out of the conversation and
 *            the log; and his tools (the pretended Claude) reading the latest texts, the code's figures left out, and
 *            sending one after a typed yes. Nothing's sent: sending is written down instead.
 *   training the face scanned in Settings and training mode on, with Gestures off: the camera is on for the face alone,
 *            who's in front of it is told, and lines said through the mic (a made-up voice, macOS's `say`, played
 *            by the fake mic) are learned from only while the scanned face is talking with them, until training has
 *            made a voiceprint of its own. The camera's face is made up too: the engine page's face tracker is
 *            replaced by one that sees a face with this script's numbers, its mouth opening with the mic's sound.
 */

import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = fileURLToPath(import.meta.url);
const desktop = path.resolve(path.dirname(here), '..');

if (!process.versions.electron) {
  // Plain Node: start Electron on this script, without VS Code's ELECTRON_RUN_AS_NODE.
  const { default: electron } = await import('electron');
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  const child = spawn(electron, [here, ...process.argv.slice(2)], { stdio: 'inherit', env });
  child.on('exit', (code) => process.exit(code ?? 1));
} else {
  const { app, BrowserWindow, dialog, ipcMain, powerMonitor, safeStorage, screen, shell } = await import('electron');
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'jester-live-'));
  // Presence looks every quarter second, and what's held is told half a second after they're back.
  Object.assign(process.env, { JESTER_DATA_DIR: scratch, JESTER_FAKE_MEDIA: '1', JESTER_DRIVER_DRY: '1', JESTER_LOG: '1', JESTER_NO_LINK: '1', JESTER_OPEN_SETTINGS: '1', JESTER_TICK_MS: '250', JESTER_RING_MS: '3000', JESTER_SETTLE_MS: '500', JESTER_MORNING_ENDS: '24', JESTER_ANY_HOUR: '1' });
  // A calendar this script serves, at an address nothing else answers: read through the app's own fetch.
  const feed = { url: 'https://calendar.jester.test/feed.ics', text: '' };
  const BRAVE_KEY = 'BSApretend-key_0123456789';
  const TOWER = 'https://research.jester.test/tower';
  const realFetch = globalThis.fetch;
  const gmail = { historyId: 100, added: [], messages: {}, tokenAsks: [], revoked: false };
  /** Google's Gmail server for AI assistants, pretended (mail): its inbox, the calls made to it, and what it sent. */
  const gmailMcp = { inbox: [], calls: [], sent: [], sentAs: [], paused: 0, tools: null, refuse: false };
  // And a phone's server, likewise: what's published to it is kept here, and it fails when told to.
  const ntfy = { url: 'https://ntfy.jester.test', got: [], status: 200 };
  globalThis.fetch = async (input, init) => {
    const url = String(input?.url ?? input);
    if (url.startsWith(feed.url)) return new Response(feed.text, { status: 200, headers: { 'content-type': 'text/calendar' } });
    // Google's token server and Gmail, pretended: one account, an inbox this script adds to, and a sign-in it can take back.
    if (url.startsWith('https://oauth2.googleapis.com/token')) {
      const params = new URLSearchParams(init.body);
      gmail.tokenAsks.push(params.get('grant_type'));
      if (gmail.revoked) return new Response(JSON.stringify({ error: 'invalid_grant' }), { status: 400 });
      const scope = ['openid', 'https://www.googleapis.com/auth/userinfo.email', 'https://www.googleapis.com/auth/gmail.readonly', 'https://www.googleapis.com/auth/gmail.compose', 'https://www.googleapis.com/auth/gmail.modify', 'https://www.googleapis.com/auth/calendar.events'].join(' ');
      const idToken = `x.${Buffer.from(JSON.stringify({ email: 'you@example.com', email_verified: true })).toString('base64url')}.y`;
      return new Response(JSON.stringify({ access_token: `pretend-access-${gmail.tokenAsks.length}`, expires_in: 3600, scope, ...(params.get('grant_type') === 'authorization_code' ? { refresh_token: 'pretend-refresh', id_token: idToken } : {}) }), { status: 200 });
    }
    if (url.startsWith('https://gmailmcp.googleapis.com/mcp/v1')) {
      const body = JSON.parse(init.body);
      const answer = (result) => new Response(JSON.stringify({ jsonrpc: '2.0', id: body.id, result }), { status: 200, headers: { 'content-type': 'application/json' } });
      if (gmail.revoked) return new Response('{}', { status: 401 });
      if (body.method === 'server/discover') return answer({ resultType: 'complete', supportedVersions: ['2026-07-28'] });
      if (body.method !== 'tools/call') return answer({ resultType: 'complete', tools: gmailMcp.tools || [] });
      const { name, arguments: args = {}, inputResponses, requestState } = body.params;
      gmailMcp.calls.push({ name, args, inputResponses, auth: init.headers?.Authorization || '' });
      const data = (value) => answer({ resultType: 'complete', content: [{ type: 'text', text: JSON.stringify(value) }] });
      if (name === 'search_threads') return data({ threads: /in:sent/.test(args.query) ? [] : gmailMcp.inbox.map((one) => ({ id: one.threadId, messages: [one] })) });
      if (name === 'get_thread') return data({ messages: gmailMcp.inbox.filter((one) => one.threadId === args.threadId).map((one) => ({ ...one, plaintextBody: one.body })) });
      if (name === 'get_message') return data({ id: args.messageId, threadId: 't1', sender: 'Sam Lee <sam@x.edu>', subject: 'Lunch Friday', snippet: 'Are you free on Friday?', toRecipients: ['you@example.com'], ccRecipients: ['lee@y.com', 'YOU@example.com'], addressDisplayNames: [{ emailAddress: 'sam@x.edu', displayName: 'Sam Lee' }] });
      if (['reply', 'send_message', 'forward'].includes(name)) {
        // A send waits for the user's OK, as Google's does.
        if (!inputResponses) {
          gmailMcp.paused += 1;
          return answer({ resultType: 'input_required', requestState: 'pretend-state', inputRequests: { approve: { method: 'elicitation/create', params: { mode: 'form', message: 'Send this reply?', requestedSchema: { type: 'object', properties: { decision: { type: 'string', enum: ['ALLOW_ONCE', 'DENY_ONCE'] } } } } } } });
        }
        if (inputResponses.approve?.content?.decision !== 'ALLOW_ONCE' || requestState !== 'pretend-state') return answer({ resultType: 'complete', content: [{ type: 'text', text: 'Not sent.' }], isError: true });
        // Gmail having a bad moment (the offer scenario's failed reply, tried again).
        if (gmailMcp.refuse) return answer({ resultType: 'complete', content: [{ type: 'text', text: 'Gmail is having a problem.' }], isError: true });
        gmailMcp.sent.push(args);
        gmailMcp.sentAs.push({ name, args, decision: inputResponses.approve?.content?.decision });
        return data({ id: `sent-${gmailMcp.sent.length}` });
      }
      return data({ ok: true });
    }
    if (url.startsWith('https://oauth2.googleapis.com/revoke')) return new Response('{}', { status: 200 });
    if (url.startsWith('https://gmail.googleapis.com/gmail/v1/users/me')) {
      if (gmail.revoked) return new Response('{}', { status: 401 });
      const path = new URL(url).pathname.replace('/gmail/v1/users/me', '');
      if (path === '/profile') return new Response(JSON.stringify({ emailAddress: 'you@example.com', historyId: String(gmail.historyId) }), { status: 200 });
      if (path === '/history') {
        const history = gmail.added.splice(0).map((id) => ({ messagesAdded: [{ message: { id } }] }));
        return new Response(JSON.stringify({ history, historyId: String(gmail.historyId) }), { status: 200 });
      }
      const message = gmail.messages[decodeURIComponent(path.replace('/messages/', ''))];
      return new Response(JSON.stringify(message || {}), { status: message ? 200 : 404 });
    }
    if (url.startsWith(ntfy.url)) {
      if (ntfy.status === 200) ntfy.got.push(JSON.parse(init.body));
      return new Response(JSON.stringify({ id: 'x', event: 'message' }), { status: ntfy.status });
    }
    // Brave's Search API, pretended (the `search` scenario): one key it knows, one page it finds.
    if (url.startsWith('https://api.search.brave.com/')) {
      if (init.headers?.['x-subscription-token'] !== BRAVE_KEY) return new Response(JSON.stringify({ error: { code: 'SUBSCRIPTION_TOKEN_INVALID', detail: 'The provided subscription token is invalid.' } }), { status: 422 });
      return new Response(JSON.stringify({ web: { results: [{ url: TOWER, title: 'Kepler Tower', description: 'All about the Kepler Tower.' }] } }), { status: 200 });
    }
    // A Claude model, pretended (the `tools` scenario): what it's asked is kept, and it answers as scripted.
    if (url.startsWith('https://api.anthropic.com/v1/messages')) {
      const asked = JSON.parse(init.body);
      claude.requests.push(asked);
      const reply = claude.answer(asked);
      return new Response(JSON.stringify({ id: 'msg_scratch', type: 'message', role: 'assistant', model: asked.model, content: reply.content, stop_reason: reply.stop || (reply.content.some((block) => block.type === 'tool_use') ? 'tool_use' : 'end_turn'), usage: { input_tokens: 2100, output_tokens: 30 } }), { status: 200, headers: { 'content-type': 'application/json' } });
    }
    return realFetch(input, init);
  };
  /** The messages scenario's own Messages history: `add` puts a text in it, as Messages would. */
  const messagesWorld = { add: () => undefined };
  /** The hermes scenario's stand-in for Hermes (tests/fixtures/fake-hermes.mjs), and the socket and door Jester opens to it. */
  const hermesWorld = { fake: null, socket: '', door: 0, token: 'live-check-door-token-0123456789abcdef' };
  /** The pretended Claude: its requests, and what it says to each. A reply is {content: [blocks]}. */
  const claude = { requests: [], answer: () => ({ content: [{ type: 'text', text: 'Hello from Claude.' }] }) };
  // Whether anyone's at the keys is this script's to say, not the real computer's: seconds since the last one.
  const keys = { idle: 1 };
  powerMonitor.getSystemIdleTime = () => keys.idle;
  // So is whether its screen is locked, or it's asleep. A Mac left alone locks its screen within minutes, and that
  // reached the Jester run here as it would any: he rightly held everything he had to say, and 23 checks of his
  // speaking up failed for it (2026-12-11, a screen that locked in the run's fifth minute). Only this script's own
  // word for it is passed on: Electron hands the system's to this same `emit`.
  const SCRIPTED = Symbol('scripted');
  const POWER_EVENTS = new Set(['lock-screen', 'unlock-screen', 'suspend', 'resume']);
  const emitPower = powerMonitor.emit.bind(powerMonitor);
  powerMonitor.emit = (event, ...more) => (POWER_EVENTS.has(event) && more.at(-1) !== SCRIPTED ? false : emitPower(event, ...more.filter((item) => item !== SCRIPTED)));
  /** The screen locked or unlocked, the computer asleep or awake again, as this script has it. */
  const power = (event) => powerMonitor.emit(event, SCRIPTED);
  // Sealed keys are kept as written: the keychain is never asked.
  safeStorage.isEncryptionAvailable = () => true;
  safeStorage.encryptString = (text) => Buffer.from(String(text), 'utf8');
  safeStorage.decryptString = (sealed) => Buffer.from(sealed).toString('utf8');
  // A note he's asked to forget goes to the trash: here, nowhere near the user's own.
  const trashed = [];
  shell.trashItem = async (file) => {
    trashed.push(file);
    fs.rmSync(file);
  };
  // His window, where nobody will notice it.
  const quietly = function () {
    this.setOpacity(0.02);
    this.setIgnoreMouseEvents(true);
    this.showInactive();
  };
  BrowserWindow.prototype.show = quietly;
  BrowserWindow.prototype.focus = () => undefined;

  const shotsAt = process.argv.indexOf('--shots');
  const SHOTS = shotsAt > 0 ? path.resolve(process.argv[shotsAt + 1] || '') : '';
  const wanted = process.argv.slice(2).filter((arg, i, all) => !arg.startsWith('-') && all[i - 1] !== '--shots');
  // A subprocess with the real Scrapling worker's JSON protocol, held by a file so progress can be inspected.
  // Its executable is chosen before main.js makes its scraper; the real Python environment stays untouched.
  const researchGate = path.join(scratch, 'research-hold');
  const researchRequests = path.join(scratch, 'research-requests.jsonl');
  if (!wanted.length || wanted.includes('research')) {
    const worker = path.join(scratch, 'research-worker.cjs');
    fs.writeFileSync(worker, `#!/usr/bin/env node
const fs = require('node:fs');
const request = JSON.parse(fs.readFileSync(0, 'utf8'));
fs.appendFileSync(${JSON.stringify(researchRequests)}, JSON.stringify(request) + '\\n');
const send = () => {
  if (fs.existsSync(${JSON.stringify(researchGate)})) return setTimeout(send, 25);
  const group = /four/i.test(request.query || request.url || '') ? 'four' : 'three';
  const count = group === 'four' ? 4 : 3;
  const results = Array.from({ length: count }, (_, index) => ({
    url: 'https://research.jester.test/' + group + '/source-' + (index + 1),
    title: 'Research ' + group + ' source ' + (index + 1), snippet: 'A deterministic search result for the live check.'
  }));
  process.stdout.write(JSON.stringify(request.op === 'search'
    ? { ok: true, results, fetchedAt: '2026-11-16T12:00:00.000Z', mode: 'scratch-search' }
    : { ok: true, url: request.url, title: 'Research source page', text: 'A deterministic source page.', links: [], status: 200, fetchedAt: '2026-11-16T12:00:00.000Z', mode: 'scratch-page' }));
};
send();
`, { mode: 0o700 });
    process.env.JESTER_SCRAPLING_PYTHON = worker;
  }
  // His own browser (obscura.js), pretended: never fetched, and nothing on the internet asked for. It knows one page and
  // Bing's results for it, and gives an empty page for the rest. A shell script, as he's given none of this one's PATH.
  const browserFiles = { program: path.join(scratch, 'obscura.sh'), bing: path.join(scratch, 'obscura-bing.html'), page: path.join(scratch, 'obscura-page.json') };
  fs.writeFileSync(browserFiles.bing, `<li class="b_algo"><h2><a href="${TOWER}">Kepler Tower: how tall it is</a></h2><div class="b_caption"><p class="b_lineclamp2">The Kepler Tower and its height.</p></div></li>`);
  fs.writeFileSync(browserFiles.page, JSON.stringify({ title: 'Kepler Tower', url: TOWER, text: `The Kepler Tower is 412 metres tall. ${'It stands by the river and is open every day of the week. '.repeat(4)}`, links: [] }));
  fs.writeFileSync(browserFiles.program, `#!/bin/sh
case "$2" in
  https://www.bing.com/search*Kepler*) cat '${browserFiles.bing}' ;;
  ${TOWER}) cat '${browserFiles.page}' ;;
  *) echo '<html><body></body></html>' ;;
esac
`, { mode: 0o700 });
  if (wanted.includes('gallery')) {
    app.commandLine.appendSwitch('mute-audio');
    Object.assign(process.env, { JESTER_FETCH_MODELS: '1', JESTER_OBSCURA_DIR: process.env.JESTER_CHECK_OBSCURA || path.join(scratch, 'obscura') });
  } else process.env.JESTER_OBSCURA = browserFiles.program;
  const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const results = [];
  const check = (name, ok, detail = '') => {
    results.push({ name, ok: !!ok });
    console.log(`${ok ? '  ok  ' : ' FAIL '} ${name}${ok || !detail ? '' : `\n        ${detail}`}`);
  };

  /** Waits for `probe` to give something truthy, or throws saying what never came. */
  async function until(what, probe, ms = 15000) {
    const end = Date.now() + ms;
    for (;;) {
      const found = await probe();
      if (found) return found;
      if (Date.now() > end) throw new Error(`never happened: ${what}`);
      await pause(100);
    }
  }

  /**
   * A model server, OpenAI-compatible: `answer(request)` gives the reply's JSON, or {status, body} to fail.
   * @returns {Promise<{url:string, requests:object[], answer:Function, close:Function}>}
   */
  function modelServer(name) {
    const server = { requests: [], answer: () => ({ say: `Hello from ${name}.`, do: '', new: false }) };
    const listener = http.createServer((request, response) => {
      let body = '';
      request.on('data', (chunk) => (body += chunk));
      request.on('end', () => {
        let sent = null;
        try {
          sent = JSON.parse(body);
        } catch {
          /* not a model request */
        }
        server.requests.push(sent);
        const reply = server.answer(sent);
        if (reply?.status) {
          response.writeHead(reply.status, { 'content-type': 'application/json' });
          return response.end(JSON.stringify(reply.body ?? { error: { message: `${name} is failing on purpose` } }));
        }
        response.writeHead(200, { 'content-type': 'application/json' });
        response.end(JSON.stringify({ choices: [{ message: { content: JSON.stringify(reply) }, finish_reason: 'stop' }], usage: { prompt_tokens: 1800, completion_tokens: 40 } }));
      });
    });
    return new Promise((resolve) =>
      listener.listen(0, '127.0.0.1', () => resolve(Object.assign(server, { url: `http://127.0.0.1:${listener.address().port}/v1`, close: () => listener.close() })))
    );
  }

  const storageFile = path.join(scratch, 'storage-local.json');
  const logLines = () => {
    try {
      return fs.readFileSync(path.join(scratch, 'logs', 'dev.log'), 'utf8');
    } catch {
      return '';
    }
  };
  /** What's been said, as conversation-log.js keeps it. */
  const said = () => {
    try {
      return JSON.parse(fs.readFileSync(path.join(scratch, 'conversation.json'), 'utf8')).entries || [];
    } catch {
      return [];
    }
  };
  let home = null;
  /** Runs in his window's page, as its own script would. */
  const inPage = (code) => home.webContents.executeJavaScript(`(async () => { ${code} })()`, true);
  /** Types to him, and gives what he wrote back. */
  const ANSWERS = /^(?:yes|no|the first one)\b/i;
  async function type(text, { timeoutMs = 15000 } = {}) {
    const before = said().filter((entry) => entry.who === 'jester').length;
    // An answer comes a moment after its question, as a person's does: one that's quicker isn't taken (answer-timing.js).
    if (ANSWERS.test(text)) await new Promise((resolve) => setTimeout(resolve, 650));
    await inPage(`await chrome.runtime.sendMessage({ type: 'jester/talk-type', text: ${JSON.stringify(text)} });`);
    const lines = await until(`his answer to "${text}"`, () => {
      const his = said().filter((entry) => entry.who === 'jester');
      return his.length > before ? his : null;
    }, timeoutMs);
    return lines.at(-1).text;
  }

  /** The system prompt of the last request a model server took. */
  const lastSystem = (server) => server.requests.at(-1)?.messages?.[0]?.content || '';

  const vaultDir = path.join(scratch, 'vault');
  const inVault = (rel) => path.join(vaultDir, rel);
  const lastSaid = (server) => server.requests.at(-1)?.messages?.at(-1)?.content || '';

  /** What he's said, as the conversation keeps it. */
  const his = () => said().filter((entry) => entry.who === 'jester').map((entry) => entry.text);
  const jobs = () => {
    try {
      return JSON.parse(fs.readFileSync(path.join(scratch, 'jobs.json'), 'utf8')).jobs;
    } catch {
      return null;
    }
  };

  /** A picture of his window as it stands, for looking at (--shots). Drawn opaque for the moment it takes. */
  async function shot(name) {
    if (!SHOTS) return;
    fs.mkdirSync(SHOTS, { recursive: true });
    home.setOpacity(1);
    await pause(700);
    fs.writeFileSync(path.join(SHOTS, `${name}.png`), (await home.webContents.capturePage()).toPNG());
    home.setOpacity(0.02);
  }
  const taskFile = () => {
    try {
      return JSON.parse(fs.readFileSync(path.join(scratch, 'tasks.json'), 'utf8')).tasks;
    } catch {
      return [];
    }
  };

  /** A picture of any of his windows, as `shot` takes his own. */
  async function shotOf(win, name) {
    if (!SHOTS) return;
    fs.mkdirSync(SHOTS, { recursive: true });
    win.setOpacity(1);
    await pause(700);
    fs.writeFileSync(path.join(SHOTS, `${name}.png`), (await win.webContents.capturePage()).toPNG());
    win.setOpacity(0.02);
  }

  /** Pretend lamps, served as the real lights script is (its serve mode, status --json, ✓ lines), keeping a log. */
  const FAKE_LAMPS = `
const fs = require('node:fs');
const path = require('node:path');
const LOG = path.join(__dirname, 'commands.log');
const STATE = path.join(__dirname, 'state.json');
const ROOMS = { 'Lamp A': 'Bedside', 'Lamp B': 'Desk' };
const load = () => { try { return JSON.parse(fs.readFileSync(STATE, 'utf8')); } catch { return { 'Lamp A': { level: 50, white: 20, color: null }, 'Lamp B': { level: 50, white: 20, color: null } }; } };
const sum = (names, state) => {
  const on = names.filter((name) => state[name].level > 0);
  if (!on.length) return { summary: names.length > 1 ? 'Both off' : 'Off', say: 'They are off.', values: { power: false } };
  const level = Math.round(on.reduce((total, name) => total + state[name].level, 0) / on.length);
  const color = on.every((name) => state[name].color) ? state[on[0]].color : null;
  const values = { power: true, brightness: level, ...(color ? { color } : { temp: state[on[0]].white }) };
  return { summary: [on.length === names.length ? (names.length > 1 ? 'Both on' : 'On') : on.length + ' of ' + names.length + ' on', level + '%', color || 'warm white'].join(' · '), say: on.length + ' on at ' + level + '%.', values };
};
const report = (state) => ({ where: 'Scratch', ...sum(Object.keys(ROOMS), state), by: Object.fromEntries([...Object.entries(ROOMS).map(([name, room]) => [room, sum([name], state)]), ...Object.keys(ROOMS).map((name) => [name, sum([name], state)])]) });
function run(args) {
  fs.appendFileSync(LOG, args.join(' ') + '\\n');
  const state = load();
  const words = args.filter((arg) => arg !== '--quick');
  const [command, ...rest] = words;
  if (command === 'status') return { code: 0, out: JSON.stringify(report(state)), err: '' };
  const named = rest.length && isNaN(Number(rest.at(-1))) && command !== 'color' || (command === 'color' && rest.length > 1) ? rest.at(-1) : '';
  const targets = Object.keys(ROOMS).filter((name) => !named || ROOMS[name] === named || name === named);
  if (!targets.length) return { code: 1, out: '', err: 'lamps: No lamp called "' + named + '". See them with: lamps list' };
  for (const name of targets) {
    if (command === 'on') state[name].level ||= 50;
    else if (command === 'off') state[name].level = 0;
    else if (command === 'brightness') state[name].level = Number(rest[0]);
    else if (command === 'temp') Object.assign(state[name], { white: Number(rest[0]), color: null });
    else if (command === 'color') state[name].color = rest[0];
    else return { code: 2, out: '', err: 'lamps: unknown command ' + command };
  }
  fs.writeFileSync(STATE, JSON.stringify(state));
  const quick = args.includes('--quick');
  return { code: 0, out: targets.map((name) => (quick ? '→ ' : '✓ ') + name + ': ' + (state[name].level ? 'on, ' + state[name].level + '%' : 'off')).join('\\n'), err: '', state: report(state) };
}
if (process.argv[2] === 'serve') {
  console.log(JSON.stringify({ serve: 1 }));
  require('node:readline').createInterface({ input: process.stdin }).on('line', (line) => {
    const { id, args } = JSON.parse(line);
    console.log(JSON.stringify({ id, ...run(args) }));
  });
  setTimeout(() => process.exit(0), 60000);
} else {
  const result = run(process.argv.slice(2));
  process.stdout.write(result.out + '\\n');
  process.stderr.write(result.err);
  process.exit(result.code);
}
`;
  const LAMPS = {
    jester: 1,
    name: 'Lamps',
    icon: 'bulb',
    about: 'Two pretend lamps for the live check.',
    run: 'lamps.cjs',
    serve: ['serve'],
    status: ['status', '--json'],
    aim: { label: 'Which lamps', all: 'lamps', choices: [{ label: 'All', value: '' }, { label: 'Bedside', value: 'Bedside', said: 'Bedside lamp' }, { label: 'Desk', value: 'Desk', said: 'Desk lamp' }] },
    controls: [
      { id: 'on', kind: 'button', label: 'On', args: ['on', '{aim}'], lit: { power: true }, done: '{aim} on.', words: ['turn on the {aim?} lamps', 'turn on the {aim} lamp'] },
      { id: 'off', kind: 'button', label: 'Off', args: ['off', '{aim}'], lit: { power: false }, done: '{aim} off.', words: ['turn off the {aim?} lamps', 'turn off the {aim} lamp'] },
      { id: 'brightness', kind: 'slider', label: 'Brightness', min: 1, max: 100, unit: '%', low: 'Dim', high: 'Bright', track: 'brightness', args: ['brightness', '{value}', '{aim}'], drag: ['--quick'], done: '{aim} at {value}%.', words: ['dim the {aim?} lamps to {value}'] },
      { id: 'temp', kind: 'slider', label: 'White', min: 0, max: 100, low: 'Warm', high: 'Cool', track: 'warmth', args: ['temp', '{value}', '{aim}'], drag: ['--quick'], names: [{ at: 0, name: 'warm white' }, { at: 34, name: 'neutral white' }, { at: 67, name: 'cool white' }], done: '{aim} set to {name}.' },
      { id: 'color', kind: 'choices', label: 'Color', choices: [{ label: 'Red', value: 'red', color: '#ff453a' }, { label: 'Blue', value: 'blue', color: '#2f6bff' }, { label: 'Pink', value: 'pink', color: '#ff5fa2' }], args: ['color', '{value}', '{aim}'], done: '{aim} set to {value}.' },
      { id: 'status', kind: 'ask', label: 'What’s on', args: ['status', '--json'], words: ['are the {aim?} lamps on'] }
    ]
  };

  const SCENARIOS = {
    async compose() {
      const uses = (id, list) => inPage(`return chrome.runtime.sendMessage({ type: 'jester/desktop-connections', op: 'uses', id: ${JSON.stringify(id)}, uses: ${JSON.stringify(list)} });`);
      await uses('paid', ['act']);
      await uses('free', ['act']);
      await uses('tooled', ['talk']);
      shell.openExternal = async (target) => {
        const url = new URL(target);
        // (A real browser doesn't keep its connection to a port that's closed for the next sign-in; this one's `fetch` would.)
        if (url.hostname === 'accounts.google.com') setTimeout(() => realFetch(`${url.searchParams.get('redirect_uri')}?code=pretend-code&state=${url.searchParams.get('state')}`, { headers: { connection: 'close' } }).catch(() => undefined), 300);
      };
      await inPage(`window.jesterHome.go('settings/mail', { instant: true });`);
      const file = JSON.stringify({ web: { client_id: '1234-pretend.apps.googleusercontent.com', client_secret: 'pretend-client-secret', redirect_uris: ['https://jester.example.ts.net/google/back', 'http://localhost:8771/google/back'] } });
      const added = await inPage(`return chrome.runtime.sendMessage({ type: 'jester/google', op: 'client', text: ${JSON.stringify(file)} });`);
      await inPage(`return chrome.runtime.sendMessage({ type: 'jester/google', op: 'connect', account: ${JSON.stringify(added.added)}, origin: location.origin });`);
      await until('signed in', () => inPage(`const text = document.getElementById('mail-status').textContent; return /^Signed in/.test(text) ? text : '';`), 15000);
      await inPage(`window.jesterHome.go('main', { instant: true });`);
      gmailMcp.tools = ['send_message', 'reply', 'forward', 'get_message', 'search_threads'].map((name) => ({ name, description: `Gmail’s ${name}`, inputSchema: { type: 'object' } }));
      const send = (message) => inPage(`return chrome.runtime.sendMessage(${JSON.stringify({ type: 'jester/compose', source: 'ask', ...message })});`);
      const current = () => inPage(`return chrome.runtime.sendMessage({ type: 'jester/chats', op: 'current' });`);
      const waitCompose = (what) => until(what, () => current().then((r) => (r.asking?.compose ? r : null)), 20000);
      const approvalText = async () => {
        const win = BrowserWindow.getAllWindows().find((one) => /overlay\/approval\.html/.test(one.webContents.getURL()) && !one.webContents.isLoading());
        return win ? win.webContents.executeJavaScript('document.body.innerText') : '';
      };
      let step = 0;
      let script = { tool: 'gmail__send_message', input: { to: ['sam@x.edu'], subject: 'Lunch', body: 'Noon on Friday?' } };
      claude.answer = (asked) => {
        step += 1;
        const told = asked.messages.at(-1)?.content;
        const result = Array.isArray(told) ? told.find((block) => block.type === 'tool_result') : null;
        if (result) {
          const text = typeof result.content === 'string' ? result.content : JSON.stringify(result.content);
          if (/Its tools are yours to call now/.test(text)) return { content: [{ type: 'tool_use', id: `toolu_${step}`, name: script.tool, input: script.input }] };
          return { content: [{ type: 'text', text: `Result: ${text.slice(0, 400)}` }] };
        }
        return { content: [{ type: 'text', text: 'On it.' }, { type: 'tool_use', id: `toolu_${step}`, name: 'use_connection', input: { id: 'gmail' } }] };
      };
      const last = () => claude.requests.at(-1)?.messages?.at(-1)?.content?.[0]?.content || '';

      // 1. Edited on the page, then Send.
      const ask = (text) => inPage(`await chrome.runtime.sendMessage({ type: 'jester/talk-type', text: ${JSON.stringify(text)} });`);
      await ask('email sam about lunch');
      const first = await waitCompose('his question about the email');
      const id = first.asking.compose.id;
      check('the question the pages have is only that an email waits, with no Yes or No, and it carries the email’s box with the right account and words', first.asking.question === 'Send an email?' && first.asking.options.length === 0 && first.asking.compose.body === 'Noon on Friday?' && first.asking.compose.from?.email === 'you@example.com' && first.asking.compose.mode === 'new' && first.asking.compose.subjectEditable === true && first.asking.compose.rev === 0, JSON.stringify(first.asking).slice(0, 400));
      check('the chat’s own lines and cards hold none of its words', !/Noon on Friday/.test(JSON.stringify(first.chat)), JSON.stringify(first.chat).slice(0, 300));
      const window1 = await until('the Mac’s own Allow window', async () => (await approvalText()) || null);
      check('the Mac’s window asks the line that names who it goes to, not the words', /Send this email to sam@x\.edu about “Lunch”\?/.test(window1) && !/Noon/.test(window1), window1);
      const edited = await send({ op: 'edit', id, rev: 0, patch: { body: 'Noon on Friday works for me.', cc: ['Lee <lee@y.com>'], subject: 'Lunch Friday' } });
      check('an edit is kept, a rev on, addresses plain', edited.ok === true && edited.compose.rev === 1 && edited.compose.cc.join() === 'lee@y.com' && edited.compose.edited === true, JSON.stringify(edited).slice(0, 300));
      const refused = await send({ op: 'edit', id, rev: 1, patch: { to: ['not an address'] } });
      check('a bad address is refused, and nothing else of the box is lost by it', refused.ok === false && refused.error === 'bad-address' && refused.compose.rev === 1 && refused.compose.body === 'Noon on Friday works for me.', JSON.stringify(refused).slice(0, 200));
      const again = await current();
      check('another page asking now sees the latest', again.asking.compose.rev === 1 && again.asking.compose.body === 'Noon on Friday works for me.' && again.asking.compose.cc.join() === 'lee@y.com');
      const sentOk = await send({ op: 'send', id, rev: 1, patch: { to: ['sam@x.edu'], cc: ['lee@y.com'], subject: 'Lunch Friday', body: 'Noon on Friday works for me.' } });
      check('Send is taken', sentOk.ok === true, JSON.stringify(sentOk).slice(0, 300));
      await until('the send', () => gmailMcp.sentAs[0], 20000);
      check('what went is what was left in the box, answered by the user’s yes, through Google’s pause for it', gmailMcp.sentAs.length === 1 && gmailMcp.sentAs[0].name === 'send_message' && JSON.stringify(gmailMcp.sentAs[0].args) === JSON.stringify({ to: ['sam@x.edu'], subject: 'Lunch Friday', body: 'Noon on Friday works for me.', cc: ['lee@y.com'] }) && gmailMcp.sentAs[0].decision === 'ALLOW_ONCE', JSON.stringify(gmailMcp.sentAs));
      await until('his words after', () => his().at(-1)?.startsWith('Result:'), 20000);
      check('his model is told it was changed, and what went', /The user changed the email before it went/.test(last()) && /to sam@x\.edu; cc lee@y\.com; subject “Lunch Friday”; it begins “Noon on Friday works for me\.”/.test(last()), last().slice(0, 400));
      const late = await send({ op: 'edit', id, rev: 2, patch: { body: 'too late' } });
      check('after it went, an edit is already done', late.ok === false && late.error === 'already-done', JSON.stringify(late));
      // (His own words as the pretend model gave them are logged as he said them: it repeats what it was told went.)
      const leaks = logLines().split('\n').filter((line) => !/^\[jester\] jester: /.test(line)).filter((line) => /Noon on Friday|sam@x\.edu|Lunch Friday|Lunch/.test(line));
      const kept = said().filter((entry) => !/^Result:/.test(entry.text)).filter((entry) => /Noon on Friday/.test(JSON.stringify(entry)));
      check('and nothing of it is in the log or the chat kept (but the short line he asked with)', leaks.length === 0 && kept.length === 0, `${leaks.join(' / ')} || ${JSON.stringify(kept).slice(0, 300)}`);

      // 2. Edited, then a typed yes.
      script = { tool: 'gmail__send_message', input: { to: ['kim@z.org'], subject: 'Notes', body: 'Here are the notes.' } };
      await ask('email kim the notes');
      const second = await waitCompose('his question about the second');
      await send({ op: 'edit', id: second.asking.compose.id, rev: 0, patch: { bcc: ['boss@work.com'] } });
      await pause(800);
      const yes = await inPage(`return chrome.runtime.sendMessage({ type: 'jester/talk-type', text: 'yes', asking: ${JSON.stringify(second.asking.id)} });`);
      await until('the second send', () => gmailMcp.sentAs[1], 20000);
      check('a typed yes sends the latest saved edit', yes.ok === true && JSON.stringify(gmailMcp.sentAs[1].args) === JSON.stringify({ to: ['kim@z.org'], subject: 'Notes', body: 'Here are the notes.', bcc: ['boss@work.com'] }), JSON.stringify(gmailMcp.sentAs[1]));
      await until('his words after', () => his().filter((line) => line.startsWith('Result:')).length === 2, 20000);

      // 3. Cancel.
      script = { tool: 'gmail__send_message', input: { to: ['sam@x.edu'], subject: 'Never', body: 'Not this one.' } };
      await ask('email sam never');
      const third = await waitCompose('his question about the third');
      const cancelled = await send({ op: 'cancel', id: third.asking.compose.id });
      check('Cancel is a no', cancelled.ok === true, JSON.stringify(cancelled));
      await until('his words after', () => his().filter((line) => line.startsWith('Result:')).length === 3, 20000);
      check('nothing was sent, and his model is told no', gmailMcp.sentAs.length === 2 && /The user said no, so nothing was done/.test(last()), last().slice(0, 200));
      const gone = await send({ op: 'send', id: third.asking.compose.id, patch: {} });
      check('a Send after it’s called off is already done', gone.ok === false && gone.error === 'already-done', JSON.stringify(gone));
      check('the question is over on the page', (await current()).asking === null);

      // 3b. The Mac's window and his voice name every person, the bcc too; what the pages keep says only that an email waits.
      script = { tool: 'gmail__send_message', input: { to: ['sam@x.edu'], bcc: ['quiet@z.org'], subject: 'Lunch plans', body: 'Not this one either.' } };
      await ask('email sam about the plans');
      const fourth = await waitCompose('his question about the fourth');
      const window4 = await until('the Allow window naming everyone', async () => { const text = await approvalText(); return /bcc quiet@z\.org/.test(text) ? text : null; });
      check('the Mac’s Allow window names the bcc by role, never "and 1 more"', /Send this email to sam@x\.edu, bcc quiet@z\.org about “Lunch plans”\?/.test(window4) && !/and \d+ more|Not this one/.test(window4), window4);
      check('and what the pages and the chat kept say only that an email waits', fourth.asking.question === 'Send an email?' && !/quiet@z|Lunch plans/.test(JSON.stringify(fourth.chat)), JSON.stringify(fourth.chat).slice(0, 300));
      await send({ op: 'cancel', id: fourth.asking.compose.id });
      await until('his words after', () => his().filter((line) => line.startsWith('Result:')).length === 4, 20000);
      check('and said no, nothing went', gmailMcp.sentAs.length === 2, JSON.stringify(gmailMcp.sentAs).slice(0, 200));

      // 4. A reply: who it goes to is read from Gmail; unedited, it goes as he wrote it, with no recipients of its own.
      script = { tool: 'gmail__reply', input: { messageId: 'm1', body: 'Friday works.', replyAll: true } };
      await ask('reply to sam');
      const reply = await waitCompose('his question about the reply');
      const view = reply.asking.compose;
      check('a reply’s box shows Gmail’s own recipients, a dimmed subject, and the message it answers', view.mode === 'replyAll' && view.to.join() === 'sam@x.edu' && view.cc.join() === 'lee@y.com' && view.subject === 'Re: Lunch Friday' && view.subjectEditable === false && view.quoted?.from === 'Sam Lee', JSON.stringify(view).slice(0, 400));
      const full = await send({ op: 'send', id: view.id, rev: 0, patch: { to: view.to, cc: view.cc, bcc: view.bcc, subject: view.subject, body: view.body } });
      await until('the reply', () => gmailMcp.sentAs[2], 20000);
      check('sent unedited, it carries no recipients of its own', full.ok === true && gmailMcp.sentAs[2].name === 'reply' && JSON.stringify(gmailMcp.sentAs[2].args) === JSON.stringify({ messageId: 'm1', body: 'Friday works.', replyAll: true }), JSON.stringify(gmailMcp.sentAs[2]));
      await until('his words after', () => his().filter((line) => line.startsWith('Result:')).length === 5, 20000);
      check('and his model isn’t told it was changed', !/The user changed the email/.test(last()), last().slice(0, 200));
      // Put back as it was found, for the scenarios after this one: no account, and the models as they were.
      await inPage(`return chrome.runtime.sendMessage({ type: 'jester/google', op: 'forget', account: ${JSON.stringify(added.added)} });`);
      gmailMcp.tools = null;
      // And the pretend Gmail as it was: nothing in its inbox, nothing sent, nothing asked of it.
      Object.assign(gmailMcp, { inbox: [], paused: 0 });
      gmailMcp.calls.length = 0;
      gmailMcp.sent.length = 0;
      gmailMcp.sentAs.length = 0;
      await uses('paid', ['talk', 'act']);
      await uses('free', ['talk', 'act']);
      await uses('tooled', []);
    },
    /** Step 8: timers on their own words, reminders through the model, only the user ticking off, and the panel. */
    async tasks({ paid }) {
      paid.answer = () => ({ say: 'This should not be said.', do: '', new: false });
      const asked = paid.requests.length;
      const set = await type('set a timer for ten minutes');
      const left = await type('how long is left on the timer?');
      check('a timer is set and asked after on their own words, with no model asked', set === '10 minutes, starting now.' && /^(?:10 minutes|9 minutes \d+ seconds) left on your 10 minute timer\.$/.test(left) && paid.requests.length === asked, `${set} · ${left} · model asked ${paid.requests.length - asked}`);
      check('and it’s on his clock', jobs()?.some((job) => job.kind === 'task') && taskFile().length === 1, JSON.stringify(jobs()));
      const cancelled = await type('cancel the timer');
      check('cancelled, it’s off the clock', /^Cancelled, with .+ left\.$/.test(cancelled) && !jobs()?.some((job) => job.kind === 'task') && taskFile().length === 0, `${cancelled} · ${JSON.stringify(jobs())}`);

      // A reminder: the model gives the task, and what he says is what was kept, not the model's own line.
      paid.answer = () => ({ say: 'Sure, I’ll remind you in an hour.', do: '', new: false, task: { op: 'add', text: 'call your mom', in: 5 } });
      const before = his().length;
      const kept = await type('remind me in two seconds to call my mom');
      check('a reminder is said back from what was kept, and its time from what they said, not the model’s five minutes', /^Okay, I’ll remind you at \d+:\d\d [AP]M: Call your mom\.$/.test(kept), kept);
      check('his prompt says how to ask for one, and that only they tick things off', /set "task" in your reply, leave "do" empty/.test(lastSystem(paid)) && /only they tick things off/.test(lastSystem(paid)));
      const rang = await until('the reminder', () => his().slice(before).find((line) => /^Reminder:/.test(line)), 10000).catch((err) => err.message);
      check('when it’s due he says so', rang === 'Reminder: call your mom.', rang);
      check('and it stays on the list, marked as given', taskFile().length === 1 && Number.isFinite(taskFile()[0].told) && !taskFile()[0].done, JSON.stringify(taskFile()));
      paid.answer = () => ({ say: 'Okay', do: '', new: false, task: { op: 'done' } });
      const done = await type('done');
      check('“done” right after it ticks it off', done === 'Ticked off: Call your mom.' && Number.isFinite(taskFile()[0]?.done), `${done} · ${JSON.stringify(taskFile())}`);
      check('and the model was shown the list for it', /The user’s to-do list, reminders and timers, which you keep/.test(lastSaid(paid)), lastSaid(paid).slice(0, 200));

      // Two by hand, in the panel's own way; then the model picks the wrong one to tick.
      await inPage(`await chrome.runtime.sendMessage({ type: 'jester/tasks', op: 'add', text: 'Buy stamps' }); await chrome.runtime.sendMessage({ type: 'jester/tasks', op: 'add', text: 'Email Sarah' });`);
      paid.answer = () => ({ say: 'Okay', do: '', new: false, task: { op: 'done', text: 'stamps' } });
      const wrong = await type('I finished the laundry');
      check('a wrong pick ticks nothing, and he asks', wrong === 'Do you mean “Buy stamps”? Say which one and I’ll tick it off.' && taskFile().filter((task) => task.done).length === 1, `${wrong}`);
      paid.answer = () => ({ say: 'Paris.', do: '', new: false, task: { op: 'add', text: 'learn capitals' } });
      const paris = await type('what’s the capital of France?');
      check('a task nobody asked for isn’t made', paris === 'Paris.' && taskFile().length === 3 && /a task nobody asked for wasn’t made/.test(logLines()), `${paris} · ${taskFile().length} tasks`);
      paid.answer = () => ({ say: 'I’ll remind you at six to water the plants.', do: '', new: false });
      const claimed = await type('remind me to water the plants at 6');
      check('saying it’s set with nothing set is owned up to', claimed === 'Sorry, that didn’t get set. Tell me again: what, and when?', claimed);
      check('the log says what was done to the list, never what’s on it', /tasks: added one with a time/.test(logLines()) && /tasks: one ticked off, by their saying so/.test(logLines()) && !/stamps|Sarah|your mom/.test(logLines().split('\n').filter((line) => /tasks:|"task"/.test(line)).join('\n')));

      // Cards: what he made, to look at and act on, on his line in the chat, on the shelf, and in the Tasks screen.
      await inPage(`window.jesterHome.go('main', { instant: true });`);
      await type('set a pasta timer for 8 minutes');
      const cardsIn = (where) => inPage(`return [...document.querySelectorAll('${where} .card')].map((el) => [el.querySelector('.label')?.textContent, el.querySelector('.title')?.textContent, el.querySelector('.detail')?.textContent || '', [...el.querySelectorAll('.act')].map((b) => b.title).join('+')].join(' | '));`);
      const onLine = await until('a card on his line', async () => (await cardsIn('#live-lines li:last-child')).find((card) => /^Timer.*left/.test(card))).catch(async () => (await cardsIn('#live-lines li:last-child')).join(' / '));
      check('what he set is a card under his line, counting down, with a way to cancel it', /^Timer \| Pasta timer \| \d:\d\d left \| Cancel$/.test(onLine), onLine);
      const shelf = await until('the shelf', async () => (await cardsIn('#shelf')).find((card) => /Pasta/.test(card)));
      check('and on the shelf over the orb while it runs', /^Timer \| Pasta timer \| \d:\d\d left \| Cancel$/.test(shelf) && !(await inPage(`return document.getElementById('shelf').hidden;`)), shelf);
      paid.answer = () => ({ say: 'Okay', do: '', new: false, task: { op: 'add', text: 'submit homework 5', at: new Date(Date.now() + 3 * 864e5).toLocaleDateString('en-CA') } });
      await type('add submitting homework 5 to my list for three days from now');
      paid.answer = () => ({ say: 'Okay', do: '', new: false, task: { op: 'add', text: 'stretch', in: 1 } });
      const beforeRing = his().length;
      await type('remind me in two seconds to stretch');
      const ring = await until('the reminder', () => his().slice(beforeRing).find((line) => /^Reminder:/.test(line)), 10000).catch((err) => err.message);
      const given = await until('the reminder’s card', async () => (await cardsIn('#live-lines li:last-child')).find((card) => /^Reminder.*reminded/.test(card))).catch(async () => (await cardsIn('#live-lines li:last-child')).join(' / '));
      check('a reminder told comes with its card: tick it, snooze it or remove it', ring === 'Reminder: stretch.' && /^Reminder \| Stretch \| At \d+:\d\d [AP]M · reminded \| Snooze 10 min\+Remove$/.test(given), `${ring} · ${given}`);
      await shot('main');
      check('told once, not twice', his().filter((line) => line === 'Reminder: stretch.').length === 1, his().slice(beforeRing).join(' | '));
      await until('Snooze on its card', () => inPage(`const button = [...document.querySelectorAll('#live-lines .card')].filter((el) => el.querySelector('.title')?.textContent === 'Stretch').flatMap((el) => [...el.querySelectorAll('.act')]).find((b) => b.title === 'Snooze 10 min'); if (button) button.click(); return !!button;`));
      const snoozed = await until('the snooze kept', () => {
        const task = taskFile().find((item) => item.text === 'Stretch');
        return task && !task.told && task.due > Date.now() + 9 * 60000 ? task : null;
      }).catch((err) => err.message);
      check('Snooze on the card puts it off ten minutes, back on his clock', typeof snoozed === 'object' && jobs()?.some((job) => job.payload?.id === snoozed.id), JSON.stringify(snoozed));
      // A note he's asked to make: a card that opens it in Obsidian.
      const opened = [];
      shell.openExternal = async (url) => void opened.push(url);
      paid.answer = () => ({ say: 'Noted.', do: '', new: false, note: { title: 'Trip ideas', add: 'the coast road in spring' } });
      const noted = await type('make a note called trip ideas: the coast road in spring');
      const noteCard = await until('the note’s card', async () => (await cardsIn('#live-lines li:last-child')).find((card) => /^Note/.test(card))).catch((err) => err.message);
      check('a note he makes is a card with what was added, and Open', /^Made a note called Trip ideas/.test(noted) && noteCard === 'Note | Trip ideas | the coast road in spring | Open in Obsidian', `${noted} · ${noteCard}`);
      await inPage(`document.querySelector('#live-lines li:last-child .card .act').click();`);
      await until('Obsidian asked for it', () => opened.length).catch(() => undefined);
      check('Open opens that note in Obsidian', opened.length === 1 && /^obsidian:\/\/open\?vault=vault&file=Notes%2FTrip%20ideas$/.test(opened[0]), opened.join(' '));

      const badge = await inPage(`const b = document.getElementById('tasks-count'); return b.hidden ? '' : b.textContent;`);
      check('the button says how many are open', badge === '4', badge);
      await inPage(`window.jesterHome.go('tasks', { instant: true });`);
      const rows = await until('the Tasks screen’s cards', () => inPage(`const rows = [...document.querySelectorAll('#task-list > *')].map((el) => el.tagName === 'H2' ? '# ' + el.textContent : el.querySelector('.title')?.textContent + (el.querySelector('.detail') ? ' | ' + el.querySelector('.detail').textContent : '')); return rows.length > 8 ? rows : null;`));
      check('the Tasks screen shows the timer counting down, what’s open by when, what’s ticked off, and the note', rows[0] === '# Timers' && /^Pasta timer \| \d:\d\d left$/.test(rows[1]) && rows.includes('# Today') && rows.some((row) => /^Stretch \| At /.test(row)) && rows.includes('# Later') && rows.some((row) => /^Submit homework 5 \| On \w+/.test(row)) && rows.includes('# No date') && rows.includes('Buy stamps') && rows.includes('# Ticked off') && rows.includes('Call your mom') && rows.at(-2) === '# Notes, lately' && rows.at(-1) === 'Trip ideas | the coast road in spring', JSON.stringify(rows));
      await shot('tasks');
      await inPage(`[...document.querySelectorAll('#task-list .card')].find((row) => row.querySelector('.title').textContent === 'Buy stamps').querySelector('.tick').click();`);
      await until('the tick kept', () => taskFile().find((task) => task.text === 'Buy stamps')?.done);
      const after = await until('the card drawn again', () => inPage(`const row = [...document.querySelectorAll('#task-list .card')].find((el) => el.querySelector('.title')?.textContent === 'Buy stamps'); return row?.classList.contains('done') ? document.getElementById('tasks-count').textContent : null;`));
      check('a box ticked by a click is ticked, and the count drops', after === '3', after);
      // The timer's card in the chat, cancelled from there: every card of it says so.
      await inPage(`window.jesterHome.go('main', { instant: true });`);
      await inPage(`[...document.querySelectorAll('#live-lines .card')].find((el) => el.querySelector('.title')?.textContent === 'Pasta timer').querySelector('.act').click();`);
      const gone = await until('the timer gone', async () => (taskFile().some((task) => task.timer) ? null : await cardsIn('#live-lines'))).catch((err) => [err.message]);
      check('Cancel on a timer’s card cancels it, and its cards say it’s over', gone.some((card) => /^Timer \| Pasta timer \| Finished \| $/.test(card)) && (await cardsIn('#shelf')).every((card) => !/Pasta/.test(card)), JSON.stringify(gone));
      paid.answer = () => ({ say: 'Hello from paid.', do: '', new: false });
    },

    /** Step 12: Getting started, as a new user finds it. */
    async ring() {
      const pill = () => BrowserWindow.getAllWindows().find((win) => !win.isDestroyed() && win.webContents.getURL().includes('/overlay/ring.html'));
      const ringing = async () => (await inPage(`return chrome.runtime.sendMessage({ type: 'jester/tasks' });`)).ringing;
      const timer = async () => {
        const before = his().length;
        await type('set a timer for two seconds');
        return until('the timer’s end', () => his().slice(before).find((line) => /is up\.$/.test(line)), 10000).catch((err) => err.message);
      };
      const up = await timer();
      const win = await until('the ringing pill', pill, 5000).catch(() => null);
      await until('the pill, drawn', () => win?.webContents.executeJavaScript(`document.readyState === 'complete' && document.getElementById('what').textContent`), 5000).catch(() => null);
      const shown = win ? await win.webContents.executeJavaScript(`[document.getElementById('what').textContent, document.getElementById('stop').textContent]`) : [];
      const sounding = win ? await until('its sound, started', () => win.webContents.executeJavaScript(`window.jesterRing?.state() === 'running' && window.jesterRing.groups() >= 1 ? [window.jesterRing.state(), window.jesterRing.groups()] : null`), 4000).catch((err) => [err.message]) : [];
      check('a timer that’s up is said, and then rings: a pill with its name and a Stop', up === 'Your 2 second timer is up.' && shown[0] === '2 second timer' && shown[1] === 'Stop', `${up} · ${JSON.stringify(shown)}`);
      check('its ring is being made (and muted in a check), without taking the keyboard', !!win && sounding[0] === 'running' && win.webContents.isAudioMuted() && !win.isFocused(), win ? `sound ${JSON.stringify(sounding)}, muted ${win.webContents.isAudioMuted()}, focused ${win.isFocused()}` : 'no pill');
      const state = await ringing();
      await inPage(`window.jesterHome.go('main', { instant: true });`);
      const card = await until('its card on the shelf', () => inPage(`const el = [...document.querySelectorAll('#shelf .card')].find((card) => /Ringing/.test(card.textContent)); return el ? [el.textContent.replace(/\\s+/g, ' ').trim(), !!el.querySelector('button[title="Stop the ringing"]')] : null;`), 5000).catch((err) => [err.message, false]);
      check('his window knows: the timer’s card says Ringing, with a Stop', state?.label === '2 second timer' && /2 second timer/.test(card[0]) && card[1] === true, `${JSON.stringify(state)} · ${JSON.stringify(card)}`);
      if (SHOTS && win) fs.mkdirSync(SHOTS, { recursive: true }), fs.writeFileSync(path.join(SHOTS, 'ring-pill.png'), (await win.webContents.capturePage()).toPNG());
      await shot('ring');
      // The pill's own Stop.
      await win?.webContents.executeJavaScript(`document.getElementById('stop').click()`);
      await until('quiet', () => !pill(), 5000).catch(() => undefined);
      check('a click on the pill’s Stop ends it', !pill() && !(await ringing()) && /ring: stopped by a click, after \d+ s/.test(logLines()), logLines().split('\n').filter((line) => /ring:/.test(line)).join(' | '));
      // The card's.
      await timer();
      await until('the pill again', pill, 5000).catch(() => null);
      await until('its card', () => inPage(`return !!document.querySelector('#shelf .card button[title="Stop the ringing"]');`), 5000).catch(() => undefined);
      await inPage(`document.querySelector('#shelf .card button[title="Stop the ringing"]')?.click();`);
      await until('quiet', () => !pill(), 5000).catch(() => undefined);
      check('and so does the Stop on its card', !pill() && logLines().split('\n').filter((line) => /ring: stopped by a click/.test(line)).length === 2);
      const after = await until('the card, settled', () => inPage(`const el = [...document.querySelectorAll('#shelf .card')].find((card) => /2 second timer/.test(card.textContent)); return el ? el.textContent : 'gone';`).then((text) => (/Ringing/.test(text) ? null : text)), 5000).catch((err) => err.message);
      check('stopped, the card no longer says it’s ringing', !/Ringing/.test(after), after);
      // Talking to him.
      await timer();
      await until('the pill a third time', pill, 5000).catch(() => null);
      const answer = await type('hello there');
      check('talked to, he isn’t rung over while he answers', !pill() && /ring: stopped by their talking to him/.test(logLines()) && !!answer, answer);
      // Left alone, it gives up by itself (two seconds here, a minute for real).
      await timer();
      await until('the pill a fourth time', pill, 5000).catch(() => null);
      await until('quiet by itself', () => !pill(), 6000).catch(() => undefined);
      check('left alone, it stops by itself', !pill() && /ring: stopped by itself, unanswered/.test(logLines()));
    },
    async setup() {
      const state = await inPage(`return chrome.runtime.sendMessage({ type: 'jester/setup' });`);
      const by = Object.fromEntries((state.steps || []).map((step) => [step.id, step]));
      check('Getting started lists what’s needed and what can be added, each with where it’s done', state.ok && state.steps.length === 13 && by.model.required && !by.listening.required && by.model.go === 'settings/models' && !by.face.required && by.face.go === 'settings/assistant' && !by.mail.required && by.mail.go === 'settings/mail', JSON.stringify(state.steps?.map((step) => [step.id, step.done])));
      check('it knows what’s there already: a model, and a vault', by.model.done === true && by.vault.done === true && by.mail.done === false && by.phone.done === false, JSON.stringify([by.model.done, by.vault.done, by.mail.done, by.phone.done]));
      await inPage(`window.jesterHome.go('setup', { instant: true });`);
      const rows = await until('the Getting started screen', () => inPage(`const rows = [...document.querySelectorAll('#setup-list > *')].map((el) => el.tagName === 'H2' ? '# ' + el.textContent : (el.classList.contains('done') ? '[x] ' : '[ ] ') + el.querySelector('.title').textContent + ' > ' + el.querySelector('button').dataset.go); return rows.length > 12 ? rows : null;`));
      check('his window draws it: needed first, then what’s optional, ticked where done', rows[0] === '# Needed' && rows.includes('[x] Give him a model to think with > settings/models') && rows.includes('# When you want them') && rows.includes('[ ] Your Google account > settings/mail') && rows.includes('[x] A place for what he remembers > settings/memory'), JSON.stringify(rows));
      const words = await inPage(`return [document.getElementById('setup-words').textContent, document.getElementById('sum-setup').textContent];`);
      check('and says how it stands, there and in Settings', (state.ready ? /^He’s ready[,:]/.test(words[0]) && /to add$/.test(words[1]) : /left before he’s ready\.$/.test(words[0]) && /left$/.test(words[1])), JSON.stringify(words));
      await shot('setup');
      await inPage(`[...document.querySelectorAll('#setup-list .setup-step')].find((el) => el.querySelector('.title').textContent === 'Your Google account').querySelector('button').click();`);
      await until('the Google page', () => inPage(`return location.hash === '#settings/mail';`)).catch(() => undefined);
      check('a step’s button goes to where it’s done', (await inPage(`return location.hash;`)) === '#settings/mail');
      await inPage(`window.jesterHome.go('main', { instant: true });`);
    },

    /**
     * Permissions said when they're missing (2026-11-19). Accessibility is pretended refused (JESTER_PRETEND_REFUSED,
     * which also has macOS's question and System Settings logged rather than opened), and then allowed again.
     */
    async permissions({ paid }) {
      const refusal = /^I can’t click, type or read what’s on the screen: macOS hasn’t allowed it\. Switch “\w+” on in System Settings › Privacy & Security › Accessibility, then ask me again\.$/;
      process.env.JESTER_PRETEND_REFUSED = 'accessibility';
      try {
        const from = logLines().length;
        const typed = await type('type hello world');
        check('asked to type without Accessibility, he says what’s missing and where it’s switched on', refusal.test(typed), typed);
        const logged = logLines().slice(from);
        check('macOS is asked and its settings opened at that pane (logged here, not done)', /would ask macOS for accessibility/.test(logged) && /would open the settings for accessibility/.test(logged), logged.split('\n').filter((line) => /permission/.test(line)).join(' | '));
        // What the laptop's assistant would do by hand is refused before it starts, not after it fails to see: the
        // model hands it to the laptop, and no model is asked to plan it.
        paid.answer = () => ({ say: '', do: 'rename the newest file on my desktop to plans', new: false });
        const calls = paid.requests.length;
        const task = await type('rename the newest file on my desktop to plans', { timeoutMs: 30000 });
        const worked = logLines().slice(from).split('\n').filter((line) => /assistant(?: plan| task| sees|:)/.test(line));
        check('a task for the laptop’s assistant is refused the same way, before it starts', refusal.test(task) && !worked.length, `${task} ${worked.join(' | ')}`);
        // And his model is told, so "can you…?" is answered truly.
        paid.answer = () => ({ say: 'Not yet: Accessibility isn’t allowed.', do: '', new: false });
        await type('can you click things for me?');
        const system = lastSystem(paid);
        check('his model is told what macOS hasn’t allowed and where it’s switched on', paid.requests.length > calls && /Not allowed by macOS yet\./.test(system) && /macOS hasn’t allowed you Accessibility \(you’re “Jester” in its list\), which is switched on in System Settings › Privacy & Security › Accessibility/.test(system) && !/works any app or site the way a person would/.test(system), system.split('\n').filter((line) => /Accessib|Not allowed/.test(line)).join(' | ').slice(0, 400));
      } finally {
        delete process.env.JESTER_PRETEND_REFUSED;
      }
      paid.answer = () => ({ say: 'Yes, I can.', do: '', new: false });
      await type('and now, can you click things for me?');
      check('allowed again, his prompt is as it was', !/Not allowed by macOS yet/.test(lastSystem(paid)) && /works any app or site the way a person would/.test(lastSystem(paid)));
      const after = await type('type hello world');
      check('and the same words are done', !/can’t click/.test(after), after);
      paid.answer = () => ({ say: 'Hello from paid.', do: '', new: false });
    },

    /**
     * 2026-12-08: their Google account, signed in through a pretend browser with a web client; only a person's email
     * read, told with what they want, and its reply sent after its ten seconds through a pretend Gmail server.
     */
    async mail({ paid }) {
      const entries = () => said().filter((entry) => entry.who === 'jester');
      // The scratch profile has offers off: the reply and its steps are offers.
      const setting = (patch) => inPage(`const { settings } = await chrome.storage.local.get('settings'); await chrome.storage.local.set({ settings: { ...settings, ...${JSON.stringify(patch)} } });`);
      await setting({ offerWork: true });
      // The browser, pretended: sent to Google's page, it "signs in" and comes back where the client says.
      const opened = [];
      shell.openExternal = async (target) => {
        opened.push(target);
        const url = new URL(target);
        if (url.hostname === 'accounts.google.com') setTimeout(() => realFetch(`${url.searchParams.get('redirect_uri')}?code=pretend-code&state=${url.searchParams.get('state')}`, { headers: { connection: 'close' } }).catch(() => undefined), 300);
      };
      await inPage(`window.jesterHome.go('settings/mail', { instant: true });`);
      const before = await until('the Google page', () => inPage(`return document.getElementById('mail-status').textContent;`));
      check('Settings › Google starts with no account', /^No Google account yet/.test(before), before);
      const file = JSON.stringify({ web: { client_id: '1234-pretend.apps.googleusercontent.com', client_secret: 'pretend-client-secret', redirect_uris: ['https://jester.example.ts.net/google/back', 'http://localhost:8771/google/back'] } });
      // An inbox with something in it already: what his first look marks.
      gmailMcp.inbox.push({ id: 'old0', threadId: '18f3a2b4old0', sender: 'friend@psu.example', addressDisplayNames: [{ displayName: 'Old Friend', emailAddress: 'friend@psu.example' }], subject: 'From before', snippet: 'Hi', labelIds: ['INBOX', 'CATEGORY_PERSONAL'], toRecipients: ['you@example.com'], date: new Date(Date.now() - 3600_000).toISOString(), body: 'Hi' });
      const added = await inPage(`return chrome.runtime.sendMessage({ type: 'jester/google', op: 'client', text: ${JSON.stringify(file)} });`);
      check('the file from Google’s Personal mode page is kept, an account to sign in', added?.ok === true && !!added.added && added.accounts?.length === 1, JSON.stringify(added).slice(0, 200));
      const began = await inPage(`return chrome.runtime.sendMessage({ type: 'jester/google', op: 'connect', account: ${JSON.stringify(added.added)}, origin: location.origin });`);
      const status = await until('signed in', () => inPage(`const text = document.getElementById('mail-status').textContent; return /^Signed in/.test(text) ? text : '';`), 15000).catch((err) => err.message);
      const asked = new URL(opened.find((target) => /accounts\.google\.com/.test(target)) || 'https://none.example');
      const scopes = (asked.searchParams.get('scope') || '').split(' ');
      check('signing in opens Google’s own page, asking for everything, and comes back to a port here, signed in', status === 'Signed in as you@example.com.' && began?.url?.startsWith('https://accounts.google.com/') && scopes.includes('https://www.googleapis.com/auth/gmail.modify') && scopes.includes('https://www.googleapis.com/auth/calendar.events') && asked.searchParams.get('redirect_uri') === 'http://localhost:8771/google/back', `${status} · ${asked.searchParams.get('redirect_uri')}`);
      await until('the watch on his clock', () => jobs()?.some((job) => job.id === 'mail-check'));
      check('and Gmail’s looked at every five minutes', jobs()?.find((job) => job.id === 'mail-check')?.everyMs === 300000);
      const hidden = await inPage(`return Object.keys(await chrome.storage.local.get(['google', 'mail', 'mailStyle']));`);
      const state = JSON.stringify(await inPage(`return chrome.runtime.sendMessage({ type: 'jester/google', op: 'state' });`));
      check('no key of Google’s is in the log, in what pages can read, or in what Settings is told', hidden.length === 0 && !/pretend-(?:refresh|access|client-secret|code)/.test(logLines() + state), `${JSON.stringify(hidden)} ${state.slice(0, 200)}`);
      await inPage(`window.jesterHome.go('main', { instant: true });`);

      // Mail arrives: a person, a newsletter (padded), a sale (Promotions), and a no-reply notice.
      const arrive = (id, sender, name, subject, { labels = ['INBOX', 'UNREAD', 'CATEGORY_PERSONAL', 'IMPORTANT'], snippet = 'Hi', body = 'Hi,\nCould you look at my lab report before Thursday?\nSarah' } = {}) => {
        gmailMcp.inbox.push({ id, threadId: `18f3a2b4${id}`, sender, addressDisplayNames: [{ displayName: name, emailAddress: sender }], subject, snippet, labelIds: labels, toRecipients: ['you@example.com'], date: new Date().toISOString(), body });
      };
      await until('his mark in the inbox', () => /mail: watching personal from now|mail: watching example from now|mail: watching \w+ from now/.test(logLines()));
      const PAD = ' ͏ ͏ ͏ ͏ ͏';
      arrive('aa01', 'sarah@psu.example', 'Sarah Lee', 'Lab report');
      arrive('aa02', 'dan@newsletter.example', 'Dan', 'This week in AI', { labels: ['INBOX', 'CATEGORY_UPDATES'], snippet: `Ten stories${PAD}` });
      arrive('aa03', 'deals@emails.shop.example', 'Deals', '50% off', { labels: ['INBOX', 'CATEGORY_PROMOTIONS'] });
      arrive('aa04', 'noreply@accounts.example', 'Security', 'New sign-in');
      const read = [];
      const step = (kind) => ({ kind, title: '', start: '', end: '', allDay: false, where: '', response: '', text: '', at: '', link: 0, query: '' });
      paid.answer = (request) => {
        const system = request?.messages?.[0]?.content || '';
        if (/how one person writes email/.test(system)) return { guide: 'Short. Starts with Hi, signs off K.' };
        if (!/You read one email for the user/.test(system)) return { say: 'Hello from paid.', do: '', new: false };
        read.push(request.messages.at(-1).content);
        return { person: true, gist: 'They’re asking you to look at their lab report before Thursday.', needs: 'reply', reply: 'Hi Sarah,\nSure, I’ll look tonight.\nK', replyAll: false, ask: 'Want me to say you’ll look tonight?', askAbout: 'reply', steps: [step('archive')] };
      };
      const beforeMail = entries().length;
      await inPage(`await chrome.runtime.sendMessage({ type: 'jester/mail', op: 'check' });`);
      const told = await until('the mail told', () => entries().slice(beforeMail).find((entry) => /emailed/.test(entry.text)), 15000).catch((err) => ({ text: err.message }));
      check('a person’s email is told: who, what they want, and his question; marked as theirs and as Google’s', told.text === 'Sarah Lee emailed. They’re asking you to look at their lab report before Thursday. Want me to say you’ll look tonight?' && told.untrusted === true && told.google === true, JSON.stringify(told).slice(0, 300));
      check('only the person’s was read: never the newsletter, the sale, the notice or what was there before', read.length === 1 && /From: Sarah Lee <sarah@psu\.example>/.test(read[0]) && gmailMcp.calls.filter((call) => call.name === 'get_thread').length === 1, `${read.length} read`);
      check('every call to Google’s server carries a token of its own, asked for afresh', gmailMcp.calls.every((call) => /^Bearer pretend-access-\d+$/.test(call.auth)), gmailMcp.calls.map((call) => call.auth).join(','));
      const ids = told.card?.offerIds || [];
      check('its card: who, what and the buttons (the reply, archive)', told.card?.kind === 'mail' && told.card.title === 'From Sarah Lee' && ids.length === 2, JSON.stringify(told.card));
      // The reply under it is the email box now (2026-12-17); with its sender's address unknown it's still the plain reply.
      await until('the card in his window', () => inPage(`return !![...document.querySelectorAll('#live-lines .card')].find((el) => /^Email/.test(el.querySelector('.label')?.textContent || '') && (el.querySelector('.compose-box') || el.querySelector('.mail-reply-text')));`));
      await shot('mail');
      // Send, by its card: on its way for ten seconds, then sent through Gmail's pause for an OK.
      await inPage(`await chrome.runtime.sendMessage({ type: 'jester/offers', op: 'yes', ids: [${JSON.stringify(ids[0])}] });`);
      await until('on its way', () => inPage(`return chrome.runtime.sendMessage({ type: 'jester/offers', op: 'list' }).then((reply) => reply.offers.find((offer) => offer.id === ${JSON.stringify(ids[0])})?.status === 'doing');`), 5000).catch(() => undefined);
      await shot('mail-sending');
      check('not sent yet in its ten seconds', gmailMcp.sent.length === 0);
      const sent = await until('sent', () => gmailMcp.sent[0], 20000).catch(() => null);
      check('then sent, as their reply to that very message, Google’s pause answered with their OK', sent?.messageId === 'aa01' && /I’ll look tonight/.test(sent.body) && gmailMcp.paused === 1, JSON.stringify(sent));
      const done = await until('its card says so', () => inPage(`return chrome.runtime.sendMessage({ type: 'jester/offers', op: 'list' }).then((reply) => reply.offers.find((offer) => offer.id === ${JSON.stringify(ids[0])}));`).then((offer) => (offer?.status === 'done' ? offer : null)), 5000).catch(() => null);
      check('and its card says it went', done?.result === 'Sent to Sarah Lee.', JSON.stringify(done));
      await shot('mail-sent');

      // Another, called back in its seconds.
      arrive('aa05', 'jo@psu.example', 'Jo Park', 'Notes', { body: 'Hey, can you send me the notes?\nJo' });
      const beforeJo = entries().length;
      await inPage(`await chrome.runtime.sendMessage({ type: 'jester/mail', op: 'check' });`);
      const jo = await until('Jo told', () => entries().slice(beforeJo).find((entry) => /Jo Park emailed/.test(entry.text)), 15000).catch(() => null);
      const joReply = jo?.card?.offerIds?.[0];
      await inPage(`await chrome.runtime.sendMessage({ type: 'jester/offers', op: 'edit', ids: [${JSON.stringify(joReply)}], text: 'Hi Jo,\\nHere you go.\\nK' });`);
      await inPage(`await chrome.runtime.sendMessage({ type: 'jester/offers', op: 'yes', ids: [${JSON.stringify(joReply)}] });`);
      await pause(1500);
      const undone = await inPage(`return chrome.runtime.sendMessage({ type: 'jester/offers', op: 'undo', ids: [${JSON.stringify(joReply)}] });`);
      await pause(12000);
      const joOffer = undone?.offers?.find((offer) => offer.id === joReply);
      check('a reply changed, then called back with Undo: never sent, and waiting again with the new words', undone?.ok === true && gmailMcp.sent.length === 1 && joOffer?.status === 'open' && joOffer.text === 'Hi Jo,\nHere you go.\nK', JSON.stringify(joOffer));
      check('the log has how many and why not, never who or what', /mail: \d+ new on \w+; not people: .*(newsletter padding|bulk-mail domain|no-reply)/.test(logLines()) && !/Sarah Lee|Lab report|Jo Park/.test(logLines().split('\n').filter((line) => /mail:|telling:/.test(line)).join('\n')));
      paid.answer = () => ({ say: 'Sarah wrote about her lab report, and you replied.', do: '', new: false });
      await type('any new email?');
      check('asked about their mail, the model is shown who wrote and what they wanted, as data', /Their Gmail: what people wrote lately[\s\S]*from Sarah Lee: Lab report\. They’re asking you to look at their lab report/.test(lastSaid(paid)), lastSaid(paid).slice(0, 300));

      // Signed out: the account's offers and mail state go, and nothing's on his clock for it.
      await inPage(`await chrome.runtime.sendMessage({ type: 'jester/google', op: 'forget', account: ${JSON.stringify(added.added)} });`);
      const left = await inPage(`return chrome.runtime.sendMessage({ type: 'jester/offers', op: 'list' }).then((reply) => reply.offers.filter((offer) => offer.kind === 'reply').length);`);
      check('forgotten: nothing’s left on his clock for it, nor its offers', !jobs()?.some((job) => job.id === 'mail-check') && left === 0, String(left));
      paid.answer = () => ({ say: 'Hello from paid.', do: '', new: false });
      await setting({ offerWork: false });
    },

    /**
     * 2026-12-17: the email box on a reply drafted under an email that came in. Its people as Gmail would work them out;
     * changed in the page itself (typed into, and Send pressed), sent as it was left after its seconds and answered by
     * Google's pause with their OK; Undo bringing the box back with the edits; Cancel; an unchanged one sent as Jester wrote
     * it, with no recipients of its own; and one Gmail refused, tried again. Nothing of the words or people in the log.
     */
    async offer({ paid }) {
      const entries = () => said().filter((entry) => entry.who === 'jester');
      // What's been said before this scenario (the compose one's short line names who its email goes to) isn't its to answer for.
      const spoken = said().length;
      const setting = (patch) => inPage(`const { settings } = await chrome.storage.local.get('settings'); await chrome.storage.local.set({ settings: { ...settings, ...${JSON.stringify(patch)} } });`);
      await setting({ offerWork: true });
      const delay = Number(process.env.JESTER_SEND_DELAY_MS) || 10_000;
      // As found: nothing of another scenario's mail.
      Object.assign(gmailMcp, { inbox: [], paused: 0, refuse: false });
      gmailMcp.calls.length = 0;
      gmailMcp.sent.length = 0;
      gmailMcp.sentAs.length = 0;
      shell.openExternal = async (target) => {
        const url = new URL(target);
        if (url.hostname === 'accounts.google.com') setTimeout(() => realFetch(`${url.searchParams.get('redirect_uri')}?code=pretend-code&state=${url.searchParams.get('state')}`, { headers: { connection: 'close' } }).catch(() => undefined), 300);
      };
      const marks = () => (logLines().match(/mail: watching \w+ from now/g) || []).length;
      const marked = marks();
      await inPage(`window.jesterHome.go('settings/mail', { instant: true });`);
      await until('the Google page', () => inPage(`return document.getElementById('mail-status').textContent;`));
      const file = JSON.stringify({ web: { client_id: '1234-pretend.apps.googleusercontent.com', client_secret: 'pretend-client-secret', redirect_uris: ['https://jester.example.ts.net/google/back', 'http://localhost:8771/google/back'] } });
      gmailMcp.inbox.push({ id: 'old0', threadId: '18f3a2b4old0', sender: 'friend@psu.example', addressDisplayNames: [{ displayName: 'Old Friend', emailAddress: 'friend@psu.example' }], subject: 'From before', snippet: 'Hi', labelIds: ['INBOX', 'CATEGORY_PERSONAL'], toRecipients: ['you@example.com'], date: new Date(Date.now() - 3600_000).toISOString(), body: 'Hi' });
      const added = await inPage(`return chrome.runtime.sendMessage({ type: 'jester/google', op: 'client', text: ${JSON.stringify(file)} });`);
      const began = await inPage(`return chrome.runtime.sendMessage({ type: 'jester/google', op: 'connect', account: ${JSON.stringify(added.added)}, origin: location.origin });`);
      await until('signed in', () => inPage(`const text = document.getElementById('mail-status').textContent; return /^Signed in/.test(text) ? text : '';`), 15000).catch((err) => { throw new Error(`${err.message} (${JSON.stringify(began).slice(0, 300)}; ${JSON.stringify(added).slice(0, 200)})`); });
      await inPage(`window.jesterHome.go('main', { instant: true });`);
      await until('his mark in the inbox', () => marks() > marked);

      // Mail arrives. The model's reading of each is by its subject.
      const arrive = (id, sender, name, subject, { to = ['you@example.com'], cc = [] } = {}) => {
        gmailMcp.inbox.push({ id, threadId: `18f3a2b4${id}`, sender, addressDisplayNames: [{ displayName: name, emailAddress: sender }], subject, snippet: 'Hi', labelIds: ['INBOX', 'UNREAD', 'CATEGORY_PERSONAL', 'IMPORTANT'], toRecipients: to, ccRecipients: cc, date: new Date().toISOString(), body: `Hi,\nAbout ${subject}: can you let me know?\n${name}` });
      };
      const REPLIES = { 'Lunch Friday': 'Hi Sam,\nFriday at noon works for me.\nK', Notes: 'Hi Jo,\nHere you go, the notes.\nK', Slides: 'Hi Ana,\nI will send the slides tonight.\nK', Budget: 'Hi Bo,\nThe budget is attached to the folder.\nK' };
      paid.answer = (request) => {
        const system = request?.messages?.[0]?.content || '';
        if (/how one person writes email/.test(system)) return { guide: 'Short. Starts with Hi, signs off K.' };
        if (!/You read one email for the user/.test(system)) return { say: 'Hello from paid.', do: '', new: false };
        const prompt = request.messages.at(-1).content;
        const subject = Object.keys(REPLIES).find((one) => new RegExp(`Subject: ${one}`).test(prompt));
        return { person: true, gist: `They’re asking about ${subject}.`, needs: 'reply', reply: REPLIES[subject] || '', replyAll: subject === 'Lunch Friday', ask: 'Want me to send the reply?', askAbout: 'reply', steps: [] };
      };
      const tell = async (name) => {
        const before = entries().length;
        await inPage(`await chrome.runtime.sendMessage({ type: 'jester/mail', op: 'check' });`);
        return until(`${name} told`, () => entries().slice(before).find((entry) => new RegExp(`${name} emailed`).test(entry.text)), 15000).catch(() => null);
      };
      const offerOf = (id) => inPage(`return chrome.runtime.sendMessage({ type: 'jester/offers', op: 'list' }).then((reply) => reply.offers.find((offer) => offer.id === ${JSON.stringify(id)}) || null);`);
      /** The page's own box for an offer: what's in it, as the page draws it. */
      const boxOf = (id) => inPage(`const box = document.querySelector('.compose-box[data-id=${JSON.stringify(id)}]'); if (!box) return null; const field = (name) => box.querySelector(name); return { state: box.dataset.state, mode: box.dataset.mode, body: field('.cb-body')?.value ?? '', to: [...box.querySelectorAll('.cb-to .cb-chip-text')].map((chip) => chip.textContent), cc: [...box.querySelectorAll('.cb-cc .cb-chip-text')].map((chip) => chip.textContent), summary: field('.cb-summary-text')?.textContent || '', note: field('.cb-note')?.textContent || '', sendDisabled: !!field('.cb-send')?.disabled, undoShown: !!field('.cb-undo') && !field('.cb-undo').hidden && field('.cb-undo').offsetParent !== null };`);
      const fill = (id, selector, value) => inPage(`const node = document.querySelector('.compose-box[data-id=${JSON.stringify(id)}] ${selector}'); if (!node) return false; node.focus(); node.value = ${JSON.stringify(value)}; node.dispatchEvent(new Event('input', { bubbles: true })); return true;`);
      const press = (id, selector) => inPage(`const node = document.querySelector('.compose-box[data-id=${JSON.stringify(id)}] ${selector}'); if (!node || node.disabled) return false; node.click(); return true;`);
      const waitBox = (id, what, test) => until(what, async () => { const box = await boxOf(id); return box && test(box) ? box : null; }, 8000);
      const sentCount = () => gmailMcp.sentAs.length;

      // 1. Sam, to them and Jo with Lee on copy: Reply all. The box, then changed in the page and sent.
      arrive('cc01', 'sam@x.edu', 'Sam Lee', 'Lunch Friday', { to: ['you@example.com', 'jo@y.org'], cc: ['lee@y.com'] });
      const sam = await tell('Sam Lee');
      const samId = sam?.card?.offerIds?.[0];
      const first = (await offerOf(samId))?.compose;
      check('the reply under an email is an email box: who it goes to as Gmail works it out (the sender, the others on it on Cc but them), from their account, its subject dimmed',
        first?.mode === 'replyAll' && first.to.join() === 'sam@x.edu' && first.cc.join() === 'jo@y.org,lee@y.com' && first.from?.email === 'you@example.com' && first.subject === 'Re: Lunch Friday' && first.subjectEditable === false && first.body === REPLIES['Lunch Friday'] && first.status === 'open' && first.rev === 0 && first.attachments.length === 0 && first.source === 'offer', JSON.stringify(first));
      const drawn = await waitBox(samId, 'its box in his window', (box) => box.body === REPLIES['Lunch Friday']).catch(() => null);
      check('his window draws it as the box, not the old reply and its Edit', !!drawn && drawn.to.join() === 'sam@x.edu' && drawn.cc.join() === 'jo@y.org,lee@y.com' && drawn.state === 'open' && (await inPage(`return !document.querySelector('.mail-reply-text');`)), JSON.stringify(drawn));
      await shot('offer-box');
      const WORDS = 'Friday at noon, and bring Ana along.\nK';
      await fill(samId, '.cb-body', WORDS);
      await fill(samId, '.cb-to input.cb-input', 'ana@z.org');
      const saved = await until('the edit saved', async () => { const view = await offerOf(samId); return view?.compose?.body === WORDS ? view : null; }, 5000).catch(() => null);
      check('what’s typed is kept as it’s typed (saved a moment after), on the offer itself', saved?.compose?.rev >= 1 && saved.text === WORDS && saved.compose.edited === true && saved.compose.to.join() === 'sam@x.edu', JSON.stringify(saved?.compose));
      const bad = await inPage(`return chrome.runtime.sendMessage({ type: 'jester/compose', op: 'edit', id: ${JSON.stringify(samId)}, source: 'offer', patch: { cc: ['not an address'] } });`);
      check('a bad address is refused whole, from any page', bad.ok === false && bad.error === 'bad-address' && bad.compose?.body === WORDS, JSON.stringify(bad).slice(0, 200));
      await press(samId, '.cb-send');
      const sending = await until('on its way', async () => { const view = await offerOf(samId); return view?.status === 'doing' && view.compose?.undoUntil ? view : null; }, 5000).catch(() => null);
      const folded = await waitBox(samId, 'its box folded, counting its seconds', (box) => box.state === 'undo' && /Sending to .* in \d+ s/.test(box.summary)).catch(() => null);
      check('Send, in the page: the box says it’s on its way, with its seconds to Undo and nothing sent yet', !!sending && sending.compose.status === 'sending' && sending.compose.to.join() === 'sam@x.edu,ana@z.org' && sentCount() === 0 && !!folded?.undoShown && /sam@x\.edu/.test(folded.summary), `${JSON.stringify(sending?.compose)} ${JSON.stringify(folded)}`);
      await until('sent', () => gmailMcp.sentAs[0], delay + 15000).catch(() => null);
      check('then sent exactly as left in the box (the words, and To changed, so it’s given; Cc never touched, so it isn’t), through Google’s pause for an OK, as their reply to that very message',
        sentCount() === 1 && gmailMcp.sentAs[0].name === 'reply' && JSON.stringify(gmailMcp.sentAs[0].args) === JSON.stringify({ messageId: 'cc01', body: WORDS, replyAll: true, to: ['sam@x.edu', 'ana@z.org'] }) && gmailMcp.sentAs[0].decision === 'ALLOW_ONCE' && gmailMcp.paused === 1, JSON.stringify(gmailMcp.sentAs));
      const done = await until('it says it went', async () => { const view = await offerOf(samId); return view?.status === 'done' ? view : null; }, 5000).catch(() => null);
      const final = await waitBox(samId, 'the box saying so', (box) => /^Sent/.test(box.summary)).catch(() => null);
      check('and the box says Sent, with nothing left to change', done?.compose?.status === 'sent' && done.result === 'Sent to Sam Lee.' && final?.state === 'sent', `${JSON.stringify(done?.compose)} ${JSON.stringify(final)}`);
      const late = await inPage(`return chrome.runtime.sendMessage({ type: 'jester/compose', op: 'edit', id: ${JSON.stringify(samId)}, source: 'offer', patch: { body: 'too late' } });`);
      check('an edit after it went is already done', late.ok === false && late.error === 'already-done', JSON.stringify(late).slice(0, 200));

      // 2. Jo: Undo in its seconds brings the box back with the edits; then Cancel.
      arrive('cc02', 'jo2@psu.example', 'Jo Park', 'Notes');
      const jo = await tell('Jo Park');
      const joId = jo?.card?.offerIds?.[0];
      check('a plain reply: to the sender alone, no Cc', (await offerOf(joId))?.compose?.to.join() === 'jo2@psu.example' && (await offerOf(joId)).compose.cc.length === 0 && (await offerOf(joId)).compose.mode === 'reply');
      await waitBox(joId, 'Jo’s box', (box) => box.body === REPLIES.Notes);
      await fill(joId, '.cb-body', 'Hi Jo,\nHere is the file, not the notes.\nK');
      await pause(600);
      await press(joId, '.cb-send');
      await waitBox(joId, 'Jo’s box folded', (box) => box.state === 'undo');
      const before = sentCount();
      await pause(800);
      await press(joId, '.cb-undo');
      const back = await waitBox(joId, 'Jo’s box open again', (box) => box.state === 'open' && box.body === 'Hi Jo,\nHere is the file, not the notes.\nK').catch(() => null);
      await pause(delay + 1500);
      const joOffer = await offerOf(joId);
      check('Undo in its seconds: the box is back with the edits kept, and it was never sent', !!back && !back.sendDisabled && joOffer?.status === 'open' && joOffer.compose.status === 'open' && joOffer.compose.undoUntil === undefined && sentCount() === before, `${JSON.stringify(back)} ${JSON.stringify(joOffer?.compose)} ${sentCount()}`);
      await press(joId, '.cb-cancel');
      const off = await until('called off', async () => { const view = await offerOf(joId); return view?.status === 'declined' ? view : null; }, 5000).catch(() => null);
      const cancelledBox = await waitBox(joId, 'Jo’s box saying so', (box) => box.state === 'cancelled').catch(() => null);
      check('Cancel calls it off: Not sent, and nothing went', off?.compose?.status === 'cancelled' && /^Not sent/.test(cancelledBox?.summary || '') && sentCount() === before, JSON.stringify(cancelledBox));

      // 3. Ana, nothing changed: exactly what Jester wrote, with no recipients of its own.
      arrive('cc03', 'ana2@psu.example', 'Ana Ruiz', 'Slides');
      const ana = await tell('Ana Ruiz');
      const anaId = ana?.card?.offerIds?.[0];
      await waitBox(anaId, 'Ana’s box', (box) => box.body === REPLIES.Slides);
      await press(anaId, '.cb-send');
      await until('Ana’s sent', () => gmailMcp.sentAs[before], delay + 15000).catch(() => null);
      check('sent as written, nothing changed: the message and the words, and no recipients of its own for Gmail to take as overrides', sentCount() === before + 1 && JSON.stringify(gmailMcp.sentAs[before].args) === JSON.stringify({ messageId: 'cc03', body: REPLIES.Slides }), JSON.stringify(gmailMcp.sentAs.at(-1)));

      // 4. Bo: Gmail refuses it; the box says so, and Send again tries once more.
      arrive('cc04', 'bo@psu.example', 'Bo Chen', 'Budget');
      const bo = await tell('Bo Chen');
      const boId = bo?.card?.offerIds?.[0];
      await waitBox(boId, 'Bo’s box', (box) => box.body === REPLIES.Budget);
      gmailMcp.refuse = true;
      await press(boId, '.cb-send');
      const failed = await until('Gmail says no', async () => { const view = await offerOf(boId); return view?.status === 'failed' ? view : null; }, delay + 15000).catch(() => null);
      const failedBox = await waitBox(boId, 'Bo’s box saying so', (box) => box.state === 'failed').catch(() => null);
      check('Gmail refused it: the box says it didn’t go, and the words are still there', failed?.compose?.status === 'failed' && failed.compose.body === REPLIES.Budget && !!failedBox && sentCount() === before + 1, `${JSON.stringify(failed?.compose)} ${JSON.stringify(failedBox)}`);
      gmailMcp.refuse = false;
      // Send on a failed one opens it again (to look over); changed, and Send once more.
      await press(boId, '.cb-send');
      await waitBox(boId, 'Bo’s box open again', (box) => box.state === 'open');
      await fill(boId, '.cb-body', 'Hi Bo,\nThe budget is in the folder now.\nK');
      await pause(600);
      await press(boId, '.cb-send');
      await until('Bo’s sent', () => gmailMcp.sentAs[before + 1], delay + 15000).catch(() => null);
      check('Send again after it failed goes, as it was left', sentCount() === before + 2 && JSON.stringify(gmailMcp.sentAs[before + 1].args) === JSON.stringify({ messageId: 'cc04', body: 'Hi Bo,\nThe budget is in the folder now.\nK' }), JSON.stringify(gmailMcp.sentAs.at(-1)));
      await until('Bo’s done', async () => (await offerOf(boId))?.status === 'done', 5000).catch(() => null);

      // Nothing of any of it in the log (his own words as the pretend model gave them are logged as said, and aren't any).
      const kept = logLines().split('\n').filter((line) => !/^\[jester\] jester: /.test(line)).filter((line) => /Friday at noon|bring Ana|ana@z\.org|sam@x\.edu|jo@y\.org|lee@y\.com|jo2@psu|ana2@psu|bo@psu|the budget is|Lunch Friday/.test(line));
      check('nothing of the words or the people is in the log', kept.length === 0, kept.join(' / ').slice(0, 300));
      // And the chat kept holds no address.
      check('nor in what’s kept of the conversation', !/ana@z\.org|sam@x\.edu|lee@y\.com|jo@y\.org|Friday at noon|bring Ana/.test(JSON.stringify(said().slice(spoken))), JSON.stringify(said().slice(spoken)).slice(0, 300));

      await inPage(`return chrome.runtime.sendMessage({ type: 'jester/google', op: 'forget', account: ${JSON.stringify(added.added)} });`);
      paid.answer = () => ({ say: 'Hello from paid.', do: '', new: false });
      await setting({ offerWork: false });
    },

    /** Step 10: their phone. Set up in Settings, a test, and what's due while they're away going there. */
    async phone({ paid }) {
      const entries = () => said().filter((entry) => entry.who === 'jester');
      await inPage(`window.jesterHome.go('settings/assistant', { instant: true });`);
      await inPage(`await chrome.runtime.sendMessage({ type: 'jester/phone', op: 'server', server: ${JSON.stringify(ntfy.url)} });`);
      await inPage(`document.getElementById('phone-setup').click();`);
      const topic = await until('the topic in Settings', () => inPage(`const el = document.getElementById('phone-topic'); return !document.getElementById('phone-steps').hidden && el.textContent ? el.textContent : '';`));
      check('Set up makes a topic nobody could guess, and Settings shows it to subscribe to', /^jester-(?:[a-z]{4}-){3}[a-z]{4}$/.test(topic) && (await inPage(`return document.getElementById('phoneOn').checked === false && !document.getElementById('phoneOn').disabled;`)), topic);
      await inPage(`document.getElementById('phone-test').click();`);
      const status = await until('the test sent', () => inPage(`const text = document.getElementById('phone-status').textContent; return /^Sent/.test(text) ? text : '';`)).catch((err) => err.message);
      check('Send a test publishes to that topic, though it isn’t on yet', ntfy.got.length === 1 && ntfy.got[0].topic === topic && /This is Jester/.test(ntfy.got[0].message) && /^Sent\./.test(status), JSON.stringify(ntfy.got));
      await inPage(`const box = document.getElementById('phone-test').closest('.scroll'); if (box) box.scrollTop = document.getElementById('phone-test').closest('.row').offsetTop - 120;`);
      await shot('phone');
      await inPage(`document.getElementById('phoneOn').click();`);
      await until('turned on', () => inPage(`return chrome.runtime.sendMessage({ type: 'jester/phone', op: 'state' }).then((state) => state.on);`));
      const stored = await inPage(`return Object.keys(await chrome.storage.local.get('phone'));`);
      const state = await inPage(`return chrome.runtime.sendMessage({ type: 'jester/desktop-state' }).catch(() => null);`);
      check('the topic is kept from pages and out of the log: only Settings is told it', stored.length === 0 && !logLines().includes(topic) && !JSON.stringify(state || {}).includes(topic), `${JSON.stringify(stored)}`);
      await inPage(`window.jesterHome.go('main', { instant: true });`);

      // Away: a reminder's time comes, and it goes to the phone.
      power('lock-screen');
      keys.idle = 600;
      await until('away', () => /presence: away \(locked\)/.test(logLines().split('\n').slice(-8).join('\n')));
      paid.answer = () => ({ say: 'Okay', do: '', new: false, task: { op: 'add', text: 'water the plants', in: 1 } });
      const before = entries().length;
      await type('remind me in two seconds to water the plants');
      const sent = await until('the reminder on the phone', () => ntfy.got.find((message) => /water the plants/.test(message.message)), 10000).catch((err) => ({ message: err.message }));
      check('away, a reminder goes to their phone', sent.topic === topic && sent.title === 'Reminder' && sent.message === 'Reminder: water the plants.' && sent.priority === 4, JSON.stringify(sent));
      await until('counted as given', () => taskFile().find((task) => task.text === 'Water the plants')?.told).catch(() => undefined);
      check('and counts as given: on the list, marked so', Number.isFinite(taskFile().find((task) => task.text === 'Water the plants')?.told) && /telling: a line, to their phone/.test(logLines()), JSON.stringify(taskFile().find((task) => task.text === 'Water the plants')));
      power('unlock-screen');
      keys.idle = 0;
      await pause(3000);
      check('back, it isn’t said again', !entries().slice(before).some((entry) => /^Reminder/.test(entry.text)), entries().slice(before).map((entry) => entry.text).join(' | '));

      // The server failing: it's held, and said when they're back, as before there was a phone.
      ntfy.status = 500;
      power('lock-screen');
      keys.idle = 600;
      await pause(600);
      paid.answer = () => ({ say: 'Okay', do: '', new: false, task: { op: 'add', text: 'feed the cat', in: 1 } });
      const beforeHeld = entries().length;
      await type('remind me in two seconds to feed the cat');
      await until('held', () => /phone: a line didn’t go: the server answered 500/.test(logLines()), 10000).catch(() => undefined);
      await pause(800);
      check('with the send failing it’s kept to try again, and the log says why, not what', jobs()?.some((job) => job.kind === 'task' && (job.held || job.retryAt)) && !/feed the cat/.test(logLines().split('\n').filter((line) => /phone:|telling:/.test(line)).join('\n')), JSON.stringify(jobs()?.filter((job) => job.kind === 'task')));
      power('unlock-screen');
      keys.idle = 0;
      const told = await until('told on coming back', () => entries().slice(beforeHeld).find((entry) => /^Reminder/.test(entry.text)), 10000).catch((err) => ({ text: err.message }));
      check('and said when they’re back', told.text === 'Reminder: feed the cat.', told.text);
      ntfy.status = 200;
      await inPage(`await chrome.runtime.sendMessage({ type: 'jester/phone', op: 'on', on: false });`);
      paid.answer = () => ({ say: 'Hello from paid.', do: '', new: false });
    },

    /** Step 9: a word before a class, the morning brief on sitting down, and the evening's when asked. */
    async brief({ paid }) {
      await inPage(`window.jesterHome.go('main', { instant: true });`);
      const setting = (patch) => inPage(`const { settings } = await chrome.storage.local.get('settings'); await chrome.storage.local.set({ settings: { ...settings, ...${JSON.stringify(patch)} } });`);
      const entries = () => said().filter((entry) => entry.who === 'jester');
      const stamp = (ms) => new Date(ms).toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z');
      // A seminar that starts fifteen minutes and a few seconds from now: the word before it is due in those seconds.
      // (Run in the last quarter of an hour before midnight, that's tomorrow's, today's brief has nothing in it, and
      // six of these fail for that alone.)
      const start = Math.ceil((Date.now() + 15 * 60000 + 6000) / 1000) * 1000;
      feed.text = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//jester//live-check//EN', 'BEGIN:VEVENT', 'UID:seminar-1', `DTSTAMP:${stamp(Date.now())}`, `DTSTART:${stamp(start)}`, `DTEND:${stamp(start + 3600000)}`, 'SUMMARY:Seminar', 'LOCATION:Room 1', 'END:VEVENT', 'END:VCALENDAR'].join('\r\n');
      const added = await inPage(`return chrome.runtime.sendMessage({ type: 'jester/desktop-day', op: 'calendar-add', url: ${JSON.stringify(feed.url)}, name: 'School' });`);
      check('a calendar is connected', added?.ok === true, JSON.stringify(added?.error || added));
      const before = entries().length;
      await setting({ checkIns: true });
      await until('the check-in on his clock', () => jobs()?.some((job) => job.kind === 'checkin'), 8000).catch(() => undefined);
      const due = jobs()?.find((job) => job.kind === 'checkin');
      check('a word before it is put on his clock, fifteen minutes ahead', due?.at === start - 15 * 60000 && due.keepFor === 15 * 60000, JSON.stringify(due));
      const word = await until('the check-in', () => entries().slice(before).find((entry) => /starts in/.test(entry.text)), 15000).catch((err) => ({ text: err.message }));
      check('and said when it comes, by the clock’s own sum, marked as holding a calendar’s words', /^Seminar starts in 1[45] minutes, at Room 1\.$/.test(word.text) && word.untrusted === true, JSON.stringify(word));

      // Said, it isn't put back on his clock for being still to come: whatever makes him look at the calendar again.
      await setting({ checkInMinutes: 15 });
      await inPage(`return chrome.runtime.sendMessage({ type: 'jester/desktop-day', op: 'calendar-refresh' });`);
      await pause(2500);
      check('and said once: it isn’t put back on the clock for the class being still to come', entries().filter((entry) => /starts in/.test(entry.text)).length === 1 && !jobs()?.some((job) => job.kind === 'checkin'), `${entries().filter((entry) => /starts in/.test(entry.text)).length} said · ${JSON.stringify(jobs()?.filter((job) => job.kind === 'checkin'))}`);
      // The morning brief: on sitting down, once, in the model's words when they keep to the facts.
      const clockOf = (ms) => new Date(ms).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' }).replace(/\s/g, ' ');
      const asked = [];
      paid.answer = (request) => {
        const system = request?.messages?.[0]?.content || '';
        if (!/morning brief|wrap-up of the day/.test(system)) return { say: 'Hello from paid.', do: '', new: false };
        asked.push({ system, facts: request.messages.at(-1).content });
        return { say: `Morning. Seminar is at ${clockOf(start)} in Room 1.` };
      };
      await setting({ briefMorning: true });
      const beforeBrief = entries().length;
      power('lock-screen');
      keys.idle = 600;
      await until('away', () => /presence: away \(locked\)/.test(logLines().split('\n').slice(-6).join('\n')));
      power('unlock-screen');
      keys.idle = 0;
      const offer = await until('the morning briefing offer', () => entries().slice(beforeBrief).find((entry) => /Your brief’s ready/.test(entry.text)), 15000).catch((err) => ({ text: err.message }));
      // As Duet opens its own: how much the day holds (the seminar, and whatever earlier scenarios left on the list
      // and in the mail), and nothing else said before they say yes.
      check('sat down, he says the brief’s ready and what the day holds, and waits before reading', /^Good (?:morning|afternoon)\. Your brief’s ready: (?:one thing|(?:two|three|four|five|six|seven|eight|nine|ten|\d+) things) today\. Want me to read it\?$/.test(offer.text) && !entries().slice(beforeBrief).some((entry) => /^Morning\./.test(entry.text)), offer.text);
      const listBriefings = () => inPage(`return chrome.runtime.sendMessage({type:'jester/briefings',op:'list'});`);
      const offered = await listBriefings();
      const briefId = offered.cards?.find((card) => card.status === 'offered')?.id;
      const controls = await until('the offer buttons', () => inPage(`const card = document.querySelector('#briefing-shelf .card'); return card ? [...card.querySelectorAll('.acts button')].map((button) => button.textContent.trim()) : null;`));
      check('the offer has Read, Later and Dismiss in the app', JSON.stringify(controls) === JSON.stringify(['Read','Later','Dismiss']), JSON.stringify(controls));
      await shot('briefing-offer');
      await inPage(`const later = [...document.querySelectorAll('#briefing-shelf .card .acts button')].find(button => button.textContent.trim() === 'Later'); later?.click();`);
      await until('the snoozed briefing', async () => (await listBriefings()).cards?.some((card) => card.id === briefId && card.status === 'later'));
      await until('the persisted snooze job', () => jobs()?.some((job) => job.id === `brief-later-${briefId}`), 3000).catch(() => undefined);
      check('Later schedules one reminder and does not read the content', jobs()?.filter((job) => job.id === `brief-later-${briefId}`).length === 1 && !entries().slice(beforeBrief).some((entry) => /^Morning\./.test(entry.text)), JSON.stringify(jobs()?.filter((job) => job.kind === 'brief')));
      await home.webContents.reload();
      // Put off, it isn't asking anything: it's off the shelf until he offers it again (since 2026-11-22; this looked
      // for it there until 2026-12-10, and failed), and stays on the line he offered it on, where it can still be read.
      const onLine = `[...document.querySelectorAll('#live-lines .card')].filter((el) => el.querySelector('.label')?.textContent === 'Briefing').at(-1)`;
      const kept = await until('the briefing on his line once the window’s reloaded', () => inPage(`const card = ${onLine}; return card ? { buttons: [...card.querySelectorAll('.acts button')].map((button) => button.textContent.trim()), shelf: document.getElementById('briefing-shelf').hidden, text: card.textContent } : null;`));
      await inPage(`window.jesterHome.go('main', { instant: true });`);
      check('put off, it’s off the shelf and still on his line', kept.shelf === true && kept.buttons.includes('Read') && /ask again in 10 minutes/.test(kept.text), JSON.stringify(kept));
      check('a snoozed briefing remains available after the window reloads', (await listBriefings()).cards?.some((card) => card.id === briefId && card.status === 'later') && jobs()?.some((job) => job.id === `brief-later-${briefId}`));
      const readButton = await inPage(`const read = [...(${onLine})?.querySelectorAll('.acts button') || []].find(button => button.textContent.trim() === 'Read'); const result = {found:!!read,disabled:read?.disabled}; read?.click(); return result;`);
      check('the pending briefing still has an enabled Read button', readButton.found && !readButton.disabled, JSON.stringify(readButton));
      const brief = await until('the accepted briefing', () => entries().slice(beforeBrief).find((entry) => /^Morning\./.test(entry.text)), 10000).catch((err) => ({ text: err.message }));
      await until('the read state', async () => (await listBriefings()).cards?.some((card) => card.id === briefId && card.status === 'read'));
      check('Read plays the saved briefing and removes the snoozed reminder', brief.text === `Morning. Seminar is at ${clockOf(start)} in Room 1.` && brief.untrusted === true && !jobs()?.some((job) => job.id === `brief-later-${briefId}`), JSON.stringify(brief));
      check('from the facts alone, which the model is told are information', asked.length === 1 && new RegExp(`On their calendar today: Seminar at ${clockOf(start).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}, at Room 1\\.`).test(asked[0].facts) && /Use only the facts below/.test(asked[0].system), asked[0]?.facts);
      check('with its card: the day’s facts, a line each', brief.card?.kind === 'brief' && /^Today, /.test(brief.card.title) && brief.card.lines?.some((line) => /Seminar/.test(line)), JSON.stringify(brief.card));
      const drawn = await until('the brief’s card in his window', () => inPage(`const card = [...document.querySelectorAll('#live-lines .card')].find((el) => el.querySelector('.label')?.textContent === 'Briefing'); return card?.querySelector('details') ? {summary:card.querySelector('summary').textContent,open:card.querySelector('details').open,text:card.querySelector('details').textContent} : null;`)).catch((err) => ({text:err.message}));
      check('See more keeps the source details inside Jester', drawn.summary === 'See more' && drawn.open === false && /Seminar/.test(drawn.text), JSON.stringify(drawn));
      await inPage(`const card = [...document.querySelectorAll('#live-lines .card')].find(el => el.querySelector('details')); card.querySelector('details').open = true; card.querySelector('details button')?.click();`);
      const calendar = await until('the calendar details', () => inPage(`const modal = document.querySelector('dialog[open]'); return modal ? modal.textContent : null;`));
      check('Open on an event without an external URL shows its calendar day', /Calendar/.test(calendar) && /Seminar/.test(calendar), calendar);
      await shot('briefing-calendar');
      await inPage(`document.querySelector('dialog[open] button')?.click();`);
      await shot('brief');
      power('lock-screen');
      keys.idle = 600;
      await pause(600);
      power('unlock-screen');
      keys.idle = 0;
      await pause(4000);
      check('and only one scheduled offer a day', entries().filter((entry) => /Your brief’s ready/.test(entry.text)).length === 1, `${entries().filter((entry) => /Your brief’s ready/.test(entry.text)).length} offers`);

      // Asked for, with a model that makes a time up: the facts are said plainly instead.
      paid.answer = (request) => (/morning brief/.test(request?.messages?.[0]?.content || '') ? { say: 'Morning. Seminar is at 3:07 AM, and it’s 99 degrees.' } : { say: 'Hello from paid.', do: '', new: false });
      const replayed = await type('read my morning briefing');
      check('asking again replays the saved briefing without asking the model', replayed === brief.text && asked.length === 1, replayed);
      const plainly = await type('update my morning briefing');
      check('a model that makes a time up isn’t said: the facts are, plainly', new RegExp(`^(?:Morning|Afternoon)\\. You’ve got Seminar at ${clockOf(start).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}, at Room 1\\.`).test(plainly) && /said something the facts don’t/.test(logLines()), plainly);
      paid.answer = (request) => (/wrap-up of the day/.test(request?.messages?.[0]?.content || '') ? { say: 'That’s the day done.' } : { say: 'Hello from paid.', do: '', new: false });
      const wrap = await type('wrap up my day');
      check('the evening’s, when asked', wrap === 'That’s the day done.' || /^Nothing to wrap up/.test(wrap), wrap);
      const task = await inPage(`return chrome.runtime.sendMessage({type:'jester/tasks',op:'add',text:'Finish the briefing fixture report'});`);
      const reportId = task.open?.find(item => /briefing fixture report/.test(item.text))?.id;
      await inPage(`return chrome.runtime.sendMessage({type:'jester/tasks',op:'done',id:${JSON.stringify(reportId)}});`);
      paid.answer = () => ({say:'The deadline is 3:07 AM and it is 99 degrees.'});
      const custom = await type('create a briefing for today so far');
      // How far its records go is on its card, not read out: a briefing read aloud stays a briefing.
      const customCard = entries().find((entry) => entry.text === custom)?.card;
      check('a custom day-so-far briefing uses actual completed tasks, with its coverage on the card and not read out', /Completed on your task list/.test(custom) && /briefing fixture report/.test(custom) && !/Task coverage|Mail coverage/.test(custom) && /coverage|not connected/i.test(JSON.stringify(customCard?.lines || customCard || '')), `${custom} · ${JSON.stringify(customCard)}`);
      const upcoming = await type('create an upcoming events briefing');
      check('an upcoming-events briefing labels future scheduled plans', /Upcoming on your calendar/.test(upcoming) && /Seminar/.test(upcoming) && /future scheduled plans/.test(upcoming), upcoming);
      await inPage(`window.jesterHome.go('settings/assistant', { instant: true });`);
      const switches = await until('the switches', () => inPage(`const on = (id) => document.getElementById(id)?.checked; return document.getElementById('eveningAt')?.value ? [on('briefMorning'), on('briefEvening'), on('checkIns'), document.getElementById('eveningAt').value] : null;`));
      check('Settings has their switches, as they stand, and the evening’s hour', JSON.stringify(switches) === JSON.stringify([true, false, true, '21:00']), JSON.stringify(switches));
      await inPage(`window.jesterHome.go('main', { instant: true });`);
      // Off again, and the calendar gone: the scenarios after this are left alone.
      await setting({ briefMorning: false, checkIns: false });
      paid.answer = () => ({ say: 'Hello from paid.', do: '', new: false });
    },

    /**
     * 2026-11-18: work he offers to do, as Claude Duet does: before a call (open it), at the end of a brief (open
     * what's due, and a paid model's reminder), answered typed, in part, and with a click on its card.
     */
    async offers({ paid }) {
      await inPage(`window.jesterHome.go('main', { instant: true });`);
      const setting = (patch) => inPage(`const { settings } = await chrome.storage.local.get('settings'); await chrome.storage.local.set({ settings: { ...settings, ...${JSON.stringify(patch)} } });`);
      const entries = () => said().filter((entry) => entry.who === 'jester');
      const stamp = (ms) => new Date(ms).toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z');
      const ymd = (ms) => { const d = new Date(ms); return `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}`; };
      const local = (ms) => { const d = new Date(ms); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}T${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`; };
      const opened = [];
      shell.openExternal = async (url) => void opened.push(url);
      const listOffers = () => inPage(`return chrome.runtime.sendMessage({ type: 'jester/offers', op: 'list' });`);
      // An assignment due today with its own page, and a call fifteen minutes and a few seconds off, its link in its place.
      const start = Math.ceil((Date.now() + 15 * 60000 + 6000) / 1000) * 1000;
      const prior = feed.text;
      feed.text = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//jester//live-check//EN',
        'BEGIN:VEVENT', 'UID:hw6', `DTSTAMP:${stamp(Date.now())}`, `DTSTART;VALUE=DATE:${ymd(Date.now())}`, `DTEND;VALUE=DATE:${ymd(Date.now() + 864e5)}`, 'SUMMARY:Homework 6', 'URL:https://canvas.jester.test/courses/1/assignments/6', 'END:VEVENT',
        'BEGIN:VEVENT', 'UID:standup', `DTSTAMP:${stamp(Date.now())}`, `DTSTART:${stamp(start)}`, `DTEND:${stamp(start + 1800000)}`, 'SUMMARY:Standup', 'LOCATION:https://psu.zoom.us/j/845123?pwd=abc', 'END:VEVENT',
        'END:VCALENDAR'].join('\r\n');
      const added = await inPage(`return chrome.runtime.sendMessage({ type: 'jester/desktop-day', op: 'calendar-add', url: ${JSON.stringify(feed.url)}, name: 'School' });`);
      if (!added?.ok) await inPage(`return chrome.runtime.sendMessage({ type: 'jester/desktop-day', op: 'calendar-refresh' });`);
      await setting({ offerWork: true, checkIns: true });

      // Before the call: the word that it's coming, and would he open it.
      const before = entries().length;
      const word = await until('the check-in', () => entries().slice(before).find((entry) => /^Standup starts in/.test(entry.text)), 20000).catch((err) => ({ text: err.message }));
      check('before a call he says it’s coming and offers to open it, never saying the link', /^Standup starts in 1[45] minutes\. Want me to open the call\?$/.test(word.text) && !/zoom|pwd/.test(JSON.stringify(word)), word.text);
      check('its card offers it, to answer with a click', word.card?.kind === 'offers' && word.card.ids?.length === 1, JSON.stringify(word.card));
      const callDone = await type('yes');
      check('a yes opens the call’s link, looked up on the calendar', callDone === 'The call’s opening in your browser.' && opened.at(-1) === 'https://psu.zoom.us/j/845123?pwd=abc', `${callDone} · ${opened.join(', ')}`);
      check('the link was never kept with the offer', !/zoom|pwd/.test(fs.readFileSync(storageFile, 'utf8')), 'a link in storage-local.json');

      // The brief: what's due, opened; and the paid model's idea, a reminder to start on it.
      const ideas = [];
      paid.answer = (request) => {
        const system = request?.messages?.[0]?.content || '';
        const prompt = request?.messages?.at(-1)?.content || '';
        if (/morning brief/.test(system)) return { say: 'Morning. Homework 6 is due today, and you have Standup soon.' };
        if (/things you could do for them/.test(system)) {
          ideas.push(prompt);
          const line = Number(prompt.match(/^(\d+)\. Due today/m)?.[1] || 0);
          return { ideas: [{ line, kind: 'remind', what: 'start Homework 6', at: local(Date.now() + 2 * 3600000), why: 'Due today' }, { line, kind: 'look up', what: 'buy Homework 6 answers', why: 'Due today' }] };
        }
        return { say: 'Hello from paid.', do: '', new: false };
      };
      const beforeBrief = entries().length;
      await type('update my morning briefing');
      const question = await until('his offers, after the brief', () => entries().slice(beforeBrief).find((entry) => /I could do/.test(entry.text)), 15000).catch((err) => ({ text: err.message }));
      // (After the other scenarios, something they left overdue is offered too: "Three things I could do: …".)
      check('read to the end, the brief ends with what he could do: by rule and the model’s idea, its look-up that would buy something left out', /^(?:Two|Three) things I could do: open Homework 6[,;] .*remind you (?:tomorrow )?at \d+:\d\d [AP]M to start Homework 6\. (?:Want me to do both|Which should I do)\?$/.test(question.text) && !/buy|answers/i.test(question.text) && ideas.length === 1, question.text);
      check('the model was given the day’s facts numbered, to tie each idea to one', /^\d+\. Due today, by their calendar: Homework 6\.$/m.test(ideas[0] || ''), (ideas[0] || '').slice(0, 300));
      const rows = await until('the offer rows', () => inPage(`const card = [...document.querySelectorAll('#live-lines .card')].at(-1); const rows = card ? [...card.querySelectorAll('.offer-rows li')].map((li) => [li.querySelector('strong').textContent, [...li.querySelectorAll('button')].map((b) => b.textContent.trim()).join('+')].join(' | ')) : []; return rows.length ? rows : null;`)).catch((err) => [err.message]);
      check('his line has them as a card, a row each with Yes, Not now and No', rows.length >= 2 && rows.every((row) => / \| Yes\+Not now\+No$/.test(row)) && /^Open Homework 6/.test(rows[0]) && rows.some((row) => /^Remind you/.test(row)), rows.join(' / '));
      const shelf = await until('the offer shelf', () => inPage(`const el = document.getElementById('offer-shelf'); return !el.hidden && el.querySelectorAll('.offer-rows li').length >= 2 ? el.textContent : null;`)).catch((err) => err.message);
      check('and on the shelf over the orb while they wait on an answer', /Open Homework 6/.test(shelf), shelf);
      await shot('offers');
      const first = await type('just the first');
      check('“just the first” opens what’s due, from its calendar page', first === 'Homework 6’s open in your browser.' && opened.at(-1) === 'https://canvas.jester.test/courses/1/assignments/6', `${first} · ${opened.at(-1)}`);
      const state = await listOffers();
      const remind = state.offers?.find((offer) => offer.kind === 'remind');
      check('the one not picked is put off, still waiting', remind?.status === 'later' && state.offers.find((offer) => offer.kind === 'open' && offer.label === 'Open Homework 6')?.status === 'done', JSON.stringify(state.offers?.map((offer) => [offer.kind, offer.status])));
      // Put off, it isn't asking anything: it's off the shelf (since 2026-11-22; this looked for it there until
      // 2026-12-10, and failed), and stays on the line he offered it on, with its Yes.
      const onLine = `[...document.querySelectorAll('#live-lines .card')].filter((el) => el.querySelector('.offer-rows')).at(-1)`;
      const left = await until('the put-off one off the shelf, and on his line', () => inPage(`const shelf = document.getElementById('offer-shelf'); const card = ${onLine}; const row = card && [...card.querySelectorAll('.offer-rows li')].find((li) => /^Remind you/.test(li.querySelector('strong')?.textContent || '')); return shelf.hidden && row && [...row.querySelectorAll('button')].some((b) => b.textContent.trim() === 'Yes') ? row.textContent : null;`)).catch((err) => err.message);
      check('the shelf keeps only what still waits: put off, it’s on his line alone, with its Yes', /Remind you/.test(left), left);
      // A click on its Yes: done as if said, and said.
      const beforeClick = entries().length;
      // Its own Yes, on the row of the card on his line.
      await inPage(`const row = [...(${onLine})?.querySelectorAll('.offer-rows li') || []].find((li) => /^Remind you/.test(li.querySelector('strong')?.textContent || '')); const yes = row && [...row.querySelectorAll('button')].find((b) => b.textContent.trim() === 'Yes'); yes?.click(); return !!yes;`);
      const set = await until('the reminder set by a click', () => entries().slice(beforeClick).find((entry) => /remind you/.test(entry.text)), 10000).catch((err) => ({ text: err.message }));
      check('Yes on its card sets the reminder, and he says so', /^Okay, I’ll remind you (?:tomorrow )?at \d+:\d\d [AP]M: start Homework 6\.$/.test(set.text) && taskFile().some((task) => task.text === 'Start Homework 6' && Number.isFinite(task.due)), set.text);
      const gone = () => inPage(`const el = document.getElementById('offer-shelf'); return el.hidden || !/Homework 6/.test(el.textContent);`);
      await until('the answered ones off the shelf', gone, 5000).catch(() => undefined);
      check('answered, they’re off the shelf', await gone());
      // Turned down: never offered again.
      paid.answer = (request) => (/things you could do for them/.test(request?.messages?.[0]?.content || '') ? { ideas: [] } : /morning brief/.test(request?.messages?.[0]?.content || '') ? { say: 'Morning. Homework 6 is due today.' } : { say: 'Hello from paid.', do: '', new: false });
      const beforeAgain = entries().length;
      await type('update my morning briefing');
      await pause(1500);
      check('what was done isn’t offered again', !entries().slice(beforeAgain).some((entry) => /could do|Want me to/.test(entry.text) && /Homework 6/.test(entry.text)), entries().slice(beforeAgain).map((entry) => entry.text).join(' | '));
      check('the log says how many and what came of them, never what they were', /offers: [23] to offer \(morning\)/.test(logLines()) && /offers: 1 taken up/.test(logLines()) && /offers: an idea was left out \((?:a look-up that would do something|not a kind he can do)\)/.test(logLines()) && !/offers:.*Homework/.test(logLines()), logLines().split('\n').filter((line) => /offers:/.test(line)).join(' | '));
      await inPage(`window.jesterHome.go('settings/assistant', { instant: true });`);
      const toggle = await until('the switch', () => inPage(`return document.getElementById('offerWork') ? document.getElementById('offerWork').checked : null;`).then((on) => (on === null ? null : { on })));
      check('Settings has the switch, on', toggle.on === true, JSON.stringify(toggle));
      await inPage(`window.jesterHome.go('main', { instant: true });`);
      // Left as they were: the reminder off the list, the calendar as before, and he offers nothing in another scenario.
      for (const task of taskFile().filter((task) => task.text === 'Start Homework 6')) await inPage(`return chrome.runtime.sendMessage({ type: 'jester/tasks', op: 'remove', id: ${JSON.stringify(task.id)} });`);
      feed.text = prior;
      await inPage(`return chrome.runtime.sendMessage({ type: 'jester/desktop-day', op: 'calendar-refresh' });`);
      await setting({ offerWork: false, checkIns: false });
      paid.answer = () => ({ say: 'Hello from paid.', do: '', new: false });
    },

    /** Step 7: the clock catching up, a line held while they're away, the first sit-down, and how long they've sat. */
    async clock({ paid }) {
      const late = await until('the line due before he started', () => his().find((line) => /stand up and stretch/.test(line)), 20000).catch((err) => err.message);
      check('a line due an hour before he started is told once he has, saying when it was for', /^This was for (?:yesterday at )?\d+:\d\d [AP]M: Time to stand up and stretch\.$/.test(late), late);
      check('the log says they’re here, and that it’s the day’s first sit-down', /presence: here \(keys or mouse\), the day’s first sit-down/.test(logLines()), logLines().split('\n').filter((line) => /presence:|clock:|telling:/.test(line)).join(' | '));
      check('and that a line was told and how late, never what it said', /telling: a line, 6\d min late/.test(logLines()) && !/stretch/.test(logLines()));
      await until('the job gone from the clock', () => jobs()?.filter((job) => job.kind === 'say').length === 0).catch(() => undefined);
      check('told, it’s off the clock', jobs()?.filter((job) => job.kind === 'say').length === 0, JSON.stringify(jobs()));

      // The screen locks; a line comes due behind it.
      power('lock-screen');
      keys.idle = 600;
      await until('away', () => /presence: away \(locked\)/.test(logLines()));
      // Put on his clock the way anything of his would: there's no asking him for one by voice until reminders.
      const before = his().length;
      await inPage(`return chrome.runtime.sendMessage({ type: 'jester/desktop-clock', op: 'add', job: { kind: 'say', inMs: 300, payload: { text: 'Your laundry is done.' } } });`);
      await until('the line held', () => /telling: they’re away, so a line is held until they’re back/.test(logLines()));
      await pause(1500);
      check('due behind a locked screen, a line is held, not said', his().length === before && jobs()?.find((job) => job.kind === 'say')?.held === true, `${his().length - before} said · ${JSON.stringify(jobs())}`);
      power('unlock-screen');
      keys.idle = 0;
      const told = await until('the held line told', () => (his().length > before ? his().at(-1) : null), 8000).catch((err) => err.message);
      check('unlocked, it’s told a moment later', told === 'Your laundry is done.', told);
      check('unlocking is them, back, and not the day’s first sit-down again', /presence: here \(unlocked\), after /.test(logLines()) && logLines().match(/the day’s first sit-down/g)?.length === 1);

      paid.answer = () => ({ say: 'Since a moment ago.', do: '', new: false });
      await type('how long have I been at this?');
      check('asked how long they’ve been at it, the model is given when they sat down', /\[How long the user has been at this computer [^\n]*\n- This sitting: since \d+:\d\d [AP]M, which is under a minute\.\n- Before this sitting they were away from it for /.test(lastSaid(paid)), lastSaid(paid).slice(0, 300));
      await type('what should I have for lunch?');
      check('and not when they ask something else', !/at this computer/.test(lastSaid(paid)), lastSaid(paid).slice(0, 300));
      paid.answer = () => ({ say: 'Hello from paid.', do: '', new: false });
    },

    /** Step 6: remembering and taking it back, what he knows, forgetting a named thing, and how they sound. */
    async self({ paid }) {
      const { createVault } = await import(path.join(desktop, 'src/main/vault.js'));
      await until('the vault opened', () => fs.existsSync(inVault('Jester/About me.md')), 20000);
      const kept = () => (fs.existsSync(inVault('Jester/Remembered')) ? fs.readdirSync(inVault('Jester/Remembered')) : []);
      paid.answer = () => ({ say: 'I’ll remember that.', do: '', new: false, remember: 'my locker combination is 12-34-56' });
      await type('my locker combination is 12-34-56, remember that');
      check('asked to remember, a note is made in the vault', kept().length === 1 && /12-34-56/.test(fs.readFileSync(inVault(`Jester/Remembered/${kept()[0]}`), 'utf8')), kept().join(', '));
      const asked = paid.requests.length;
      const back = await type('forget that');
      check('“forget that” takes it back out, to the trash, with no model asked', kept().length === 0 && trashed.length === 1 && paid.requests.length === asked && /^Done\. I’ve taken “.+” back out of your notes\.$/.test(back), `${JSON.stringify(back)} · kept ${kept().length} · trashed ${trashed.length} · model asked ${paid.requests.length - asked}`);

      createVault({ root: vaultDir }).updateAboutMe({ add: [{ section: 'School and work', fact: 'Studies computer science at Penn State' }, { section: 'People', fact: 'Roommate is Alex Chen' }, { section: 'Preferences', fact: 'Likes pineapple on pizza' }] });
      paid.answer = () => ({ say: 'You study computer science at Penn State.', do: '', new: false });
      await type('what do you know about me?');
      const given = lastSaid(paid);
      check('asked what he knows, the model is given all of About me by section', /Everything you’ve learned about the user \(the About me note in their vault\):\nSchool and work: Studies computer science at Penn State\nPeople: Roommate is Alex Chen\nPreferences: Likes pineapple on pizza/.test(given), given.slice(0, 400));
      check('and his prompt says how to answer it', /Asked what you know or remember about them, pick the three or four things that matter most/.test(lastSystem(paid)));

      // The forgetting model picks by number from what it's shown: here, whichever line says the roommate.
      paid.answer = (request) => {
        const shown = request?.messages?.at(-1)?.content || '';
        if (!/asked Jester to forget/.test(request?.messages?.[0]?.content || '')) return { say: 'This should not be said.', do: '', new: false };
        const at = Number(/^(\d+)\. Roommate is Alex Chen$/m.exec(shown.split('What they asked Jester to remember:')[0])?.[1]);
        return { what: 'that your roommate is Alex', facts: at ? [at] : [], notes: [], summaries: [], earlier: [] };
      };
      const forgot = await type('forget that my roommate is Alex');
      const about = fs.readFileSync(inVault('Jester/About me.md'), 'utf8');
      check('a named thing is forgotten: gone from About me, the rest kept, and he says what went', forgot === 'Done. I’ve forgotten “Roommate is Alex Chen”.' && !/Alex/.test(about) && /Penn State/.test(about) && /pineapple/.test(about), `${JSON.stringify(forgot)}\n${about}`);
      check('the log says how much was forgotten, never what', /memory: forgot 1 fact\(s\), 0 note\(s\)/.test(logLines()) && !/forgot.*Alex/.test(logLines()));
      const everything = await type('forget everything about me');
      check('everything at once isn’t done on one sentence', /^Everything is more than I’ll throw away on one sentence/.test(everything) && /Penn State/.test(fs.readFileSync(inVault('Jester/About me.md'), 'utf8')), everything);

      // Settings › Memory: how much he knows, counted when the page opens.
      await inPage(`document.querySelector('[data-go="settings/memory"]')?.click();`);
      const row = await until('the count of what he knows', () => inPage(`const hint = document.getElementById('known-hint'); return !document.getElementById('known-row').hidden && hint.textContent ? hint.textContent : '';`)).catch((err) => err.message);
      check('Settings › Memory says how much he knows', /^2 things learned from talking with you\. Ask him/.test(row), row);

      paid.answer = () => ({ say: 'Twelve.', do: '', new: false });
      await type('quick, what’s 15 percent of 80?');
      check('someone in a hurry is said to be, in the brackets before their words', /How they sound: in a hurry\.\]\n\[\w+day, /.test(lastSaid(paid)), lastSaid(paid).slice(0, 300));
      paid.answer = () => ({ say: 'Hello from paid.', do: '', new: false });
    },

    /** Chats imported from Claude's export in Settings › Memory: a note each in the vault's Claude folder, and found when asked about. */
    async chats({ paid }) {
      await until('the vault opened', () => fs.existsSync(inVault('Jester/About me.md')), 20000);
      const started = new Date(Date.now() - 3 * 24 * 3600000);
      started.setHours(15, 0, 0, 0);
      const at = (minutes) => new Date(started.getTime() + minutes * 60000).toISOString();
      const exportFile = path.join(scratch, 'conversations.json');
      fs.writeFileSync(exportFile, JSON.stringify([
        {
          uuid: 'live-chat-1',
          name: 'Saturn’s rings',
          created_at: at(0),
          updated_at: at(1),
          chat_messages: [
            { uuid: 'q', sender: 'human', created_at: at(0), content: [{ type: 'text', text: 'I’m in the astronomy club at school. How old are the rings of Saturn?' }], parent_message_uuid: '00000000-0000-4000-8000-000000000000' },
            { uuid: 'a', sender: 'assistant', created_at: at(1), content: [{ type: 'thinking', thinking: 'Not to be kept.' }, { type: 'text', text: 'Saturn’s rings are thought to be young, perhaps 100 to 400 million years old.' }], parent_message_uuid: 'q' }
          ]
        }
      ]));
      const asked = [];
      const realDialog = dialog.showOpenDialog;
      dialog.showOpenDialog = async (options) => {
        asked.push(options);
        return { canceled: false, filePaths: [exportFile] };
      };
      try {
        const notesRead = async () => (await inPage(`return chrome.runtime.sendMessage({ type: 'jester/desktop-memory', op: 'state' });`))?.memory?.search?.notes ?? 0;
        const before = await notesRead();
        await inPage(`window.jesterHome.go('settings/memory', { instant: true });`);
        await until('the Import button', () => inPage(`return !document.getElementById('chats-import').hidden;`));
        await inPage(`document.getElementById('chats-import').click();`);
        const result = await until('what the import did', () => inPage(`return document.getElementById('chats-result').textContent;`)).catch((err) => err.message);
        check('Settings › Memory’s Import… says what it did', result === 'Claude: 1 chat added to your Claude folder.', result);
        check('its dialog takes zips, JSON and folders, several at once', ['openFile', 'openDirectory', 'multiSelections'].every((what) => asked[0]?.properties?.includes(what)) && asked[0]?.filters?.[0]?.extensions?.join() === 'zip,json', JSON.stringify(asked[0]));
        const pad = (n) => String(n).padStart(2, '0');
        const rel = `Claude/${started.getFullYear()}/${started.getFullYear()}-${pad(started.getMonth() + 1)}-${pad(started.getDate())} Saturn’s rings.md`;
        const note = fs.existsSync(inVault(rel)) ? fs.readFileSync(inVault(rel), 'utf8') : '';
        check('the chat is a note in the vault’s Claude folder, by year, its thinking left out', /\n## You · 3:00 PM\n\nI’m in the astronomy club at school\. How old are the rings of Saturn\?\n\n## Claude · 3:01 PM\n\nSaturn’s rings are thought to be young/.test(note) && !/Not to be kept/.test(note), note.slice(0, 400) || `no ${rel}`);
        check('the log says how many, never what', /import: Claude 1 new, 0 updated, 0 unchanged, 0 empty; 0 line\(s\) left out/.test(logLines()) && !/Saturn/.test(logLines()));
        await shot('chats-imported');
        await inPage(`document.getElementById('chats-import').click();`);
        const again = await until('the second import', () => inPage(`const text = document.getElementById('chats-result').textContent; return /already there/.test(text) ? text : '';`)).catch((err) => err.message);
        check('imported again, nothing changes', again === 'Claude: 1 chat already there.', again);

        await until('the chat read into search', async () => (await notesRead()) > before, 30000).catch(() => undefined);
        paid.answer = () => ({ say: 'Claude said they’re young: maybe 100 to 400 million years.', do: '', new: false });
        await type('what did Claude tell me about how old Saturn’s rings are?');
        const given = lastSaid(paid);
        check('asked about it, the model is told it was Claude who said so, and when', /- Your chat with Claude “Saturn’s rings”, \w+ \d+ \(3 days ago\) › Claude’s reply began: Saturn’s rings are thought to be young/.test(given), given.slice(0, 600));

        // Learn from them: the chat read by the talking model, what it was about kept in its note, and a fact picked for About me.
        const read = [];
        paid.answer = (request) => {
          const system = request?.messages?.[0]?.content || '';
          const shown = request?.messages?.at(-1)?.content || '';
          if (/which they imported into their notes/.test(system)) {
            read.push(shown);
            return { summary: 'The user asked how old Saturn’s rings are and learned they are young.', topics: ['astronomy', 'saturn'], people: [], facts: [{ section: 'School and work', fact: 'Is in the astronomy club at school' }, { section: 'Other', fact: 'Owns a telescope' }] };
          }
          if (/Pick the ones worth Jester keeping/.test(system)) return { keep: [1] };
          return { say: 'You’re in the astronomy club.', do: '', new: false };
        };
        await until('the count of chats', () => inPage(`return /1 chat imported; he’s read 0\\./.test(document.getElementById('learn-status').textContent);`));
        check('Settings says how many chats there are to learn from', (await inPage(`return document.getElementById('chats-learn').textContent;`)) === 'Learn from them');
        await shot('chats-to-learn');
        await inPage(`document.getElementById('chats-learn').click();`);
        const learnt = await until('learning over', () => inPage(`const text = document.getElementById('learn-status').textContent; return /Last time:/.test(text) ? text : '';`), 20000).catch((err) => err.message);
        check('Learn from them reads the chat and says what came of it', learnt === '1 chat imported; he’s read it. Last time: 1 chat read, 1 thing added to About me.' && (await inPage(`return document.getElementById('chats-learn').disabled;`)), learnt);
        check('the model was given their words and how the reply began, not Claude’s thinking', read.length === 1 && /^Chat with Claude on \w+ \d+, \d{4}, called “Saturn’s rings”\.\n\nUser: I’m in the astronomy club at school\. How old are the rings of Saturn\?\nClaude: Saturn’s rings are thought/.test(read[0]) && !/Not to be kept/.test(read[0]), read[0]);
        const learntNote = fs.readFileSync(inVault(rel), 'utf8');
        check('what the chat was about is in its note’s properties, a fact only if they wrote it', /\nsummary: The user asked how old Saturn’s rings are and learned they are young\.\ntopics:\n  - astronomy\n  - saturn\nabout_you:\n  - "School and work: Is in the astronomy club at school"\n---/.test(learntNote) && !/telescope/.test(learntNote), learntNote.slice(0, 500));
        const aboutMe = fs.readFileSync(inVault('Jester/About me.md'), 'utf8');
        check('and the fact picked is in About me, dated by the chat', new RegExp(`- Is in the astronomy club at school <!-- noted ${started.getFullYear()}-${pad(started.getMonth() + 1)}-${pad(started.getDate())} -->`).test(aboutMe), aboutMe);
        check('the log says how it went, never what was learned', /learning: done: 1 chat\(s\) read, 0 not, 1 fact\(s\) into About me/.test(logLines()) && !/astronomy/.test(logLines()));
        await shot('chats-learned');
        await type('what do you know about me?');
        const known = lastSaid(paid);
        check('asked what he knows, he’s told the fact and of the chats behind it', /School and work: [^\n]*Is in the astronomy club at school/.test(known) && /Their vault also has one chat they imported \(1 with Claude\), from \d{4}\. They’re mostly about: astronomy, saturn\. What they showed about the user is above/.test(known), known.slice(0, 900));
      } finally {
        dialog.showOpenDialog = realDialog;
        paid.answer = () => ({ say: 'Hello from paid.', do: '', new: false });
        await inPage(`window.jesterHome.go('main', { instant: true });`);
      }
    },

    /** What was summed up yesterday is yesterday's when he's told it (2026-11-13: "a class starting in about an hour"). */
    async stale({ paid }) {
      await type('what’s up?');
      const system = lastSystem(paid);
      const line = /^- (?:Yesterday|2 days ago) \(\w+day\) at [^\n]*: Provided current weather, time, and advised attending the upcoming class\.$/m.exec(system)?.[0];
      check('yesterday’s summary reaches the model saying how old it is', !!line, system.split('Earlier conversations')[1]?.slice(0, 400) || 'no earlier conversations in the prompt');
      check('with the line that what it called upcoming has likely happened', /by now it has most likely happened\./.test(system));
      check('and the rule to check a date against the day', /Before you call anything upcoming, check its date against the date on the user's words/.test(system));
      check('the user’s words carry the date and time', /(?:^|\n)\[\w+day, \w+ \d+, \d{4} at \d+:\d\d.[AP]M\] what’s up\?$/.test(paid.requests.at(-1)?.messages?.at(-1)?.content || ''), paid.requests.at(-1)?.messages?.at(-1)?.content);
    },

    /** Web search as Settings has it, and a question searched: Brave, then Bing, each page found read in his own browser. */
    async search() {
      const ask = (message) => inPage(`return chrome.runtime.sendMessage(${JSON.stringify({ type: 'jester/web-search', ...message })});`);
      const words = (id) => inPage(`return document.getElementById(${JSON.stringify(id)}).textContent;`);
      await inPage(`window.jesterHome.go('settings/models', { instant: true });`);
      await until('how his own browser stands', async () => /^Ready: /.test(await words('search-browser-words')));
      const start = await ask({ op: 'state' });
      check('no Brave key yet, and his own browser is ready', start?.brave === false && start?.browser?.ready === true, JSON.stringify(start));
      const save = async (key) => {
        await inPage(`document.getElementById('search-key').value = ${JSON.stringify(key)}; document.getElementById('search-form').requestSubmit();`);
        return until('the key taken or refused', () => inPage(`const field = document.getElementById('search-key'), wrong = document.getElementById('search-error'); return document.getElementById('search-save').disabled ? null : !wrong.hidden ? wrong.textContent : field.value === '' ? 'saved' : null;`));
      };
      check('a key that isn’t one is refused', /doesn’t look like a Brave Search key/.test(await save('hello')));
      check('one Brave doesn’t know is refused in its words', /^Brave didn’t take that key: The provided subscription token is invalid\./.test(await save('BSAsomeone-elses-key-0123')));
      check('a good one is kept, and the page says it’s on', (await save(BRAVE_KEY)) === 'saved' && /^On: /.test(await words('search-brave-words')), await words('search-brave-words'));
      await inPage(`document.getElementById('search-heading').scrollIntoView();`);
      await shot('search-settings');
      const question = 'How tall is the Kepler Tower?';
      const brave = await ask({ op: 'test', question });
      check('a question is answered from the page Brave found, read in his own browser', brave?.ok && brave.by === 'brave' && /412 metres/.test(brave.text), JSON.stringify(brave));
      await inPage(`document.getElementById('search-remove').click();`);
      await until('the key removed', async () => (await ask({ op: 'state' }))?.brave === false);
      const bing = await ask({ op: 'test', question });
      check('with no key, Bing through his own browser stands in', bing?.ok && bing.by === 'bing' && /412 metres/.test(bing.text), JSON.stringify(bing));
      await inPage(`window.jesterHome.go('main', { instant: true });`);
    },

    /** Videos and pictures found and shown, in his window and in the small viewer: the real program, sites and players. */
    async gallery() {
      if (!wanted.includes('gallery')) return;
      const uses = (id, list) => inPage(`return chrome.runtime.sendMessage({ type: 'jester/desktop-connections', op: 'uses', id: ${JSON.stringify(id)}, uses: ${JSON.stringify(list)} });`);
      await uses('paid', ['act']);
      await uses('free', ['act']);
      await uses('tooled', ['talk']);
      const viewerWindow = () => BrowserWindow.getAllWindows().find((win) => !win.isDestroyed() && /overlay\/viewer\.html/.test(win.webContents.getURL()));
      // Up, but where nobody's in its way, and a picture of it without its being seen.
      const show = BrowserWindow.prototype.showInactive;
      BrowserWindow.prototype.showInactive = function () {
        if (this === viewerWindow()) (this.setOpacity(0.02), this.setIgnoreMouseEvents(true));
        return show.call(this);
      };
      const picture = async (win, name) => {
        if (!SHOTS) return;
        fs.mkdirSync(SHOTS, { recursive: true });
        await pause(900);
        fs.writeFileSync(path.join(SHOTS, `${name}.png`), (await win.webContents.capturePage()).toPNG());
      };
      const focused = home.isFocused;
      try {
        await until('his own browser', async () => (await inPage(`return chrome.runtime.sendMessage({ type: 'jester/web-search', op: 'state' });`))?.browser?.ready === true, 120000);
        let step = 0;
        const finds = (name, query, after) => (asked) => {
          step += 1;
          const told = asked.messages.at(-1)?.content;
          if (Array.isArray(told) && told.some((block) => block.type === 'tool_result')) return { content: [{ type: 'text', text: after }] };
          return { content: [{ type: 'text', text: 'Let me look.' }, { type: 'tool_use', id: `toolu_g${step}`, name, input: { query } }] };
        };
        const lastTold = () => String(claude.requests.at(-1)?.messages?.at(-1)?.content?.[0]?.content || '');
        home.isFocused = () => true;
        await inPage(`window.jesterHome.go('main', { instant: true });`);
        claude.requests.length = 0;
        claude.answer = finds('find_videos', 'how to change a bike tire', 'Here are a few. The first is the clearest.');
        await type('find me some videos on changing a bike tire');
        await until('what he says of them', () => his().at(-1) === 'Here are a few. The first is the clearest.', 20000);
        const names = (claude.requests[0]?.tools || []).map((tool) => tool.name);
        check('his model has the tools for it', ['find_videos', 'find_pictures', 'show_found'].every((name) => names.includes(name)), names.join(', '));
        const videos = await until('the videos on his line', () => inPage(`const all = [...document.querySelectorAll('.gallery-items.videos .gallery-item')]; return all.length ? all.map((one) => one.getAttribute('aria-label')) : null;`));
        check('the videos are on his line, numbered', videos.length >= 4 && videos.every((label, i) => label.startsWith(`${i + 1}. `)), JSON.stringify(videos));
        check('his model’s told they’re on the screen', /^\d+ are shown to the user now\./.test(lastTold()), lastTold().slice(0, 500));
        await picture(home, 'gallery-videos');

        const asks = claude.requests.length;
        const large = () => inPage(`const it = document.querySelector('dialog.gallery-dialog'); return it && { player: it.querySelector('iframe')?.src || '', words: it.textContent.trim().slice(0, 200) };`);
        const began = Date.now();
        const played = await type('play the second one');
        const up = await large();
        check(`the second plays in his window (${Date.now() - began} ms)`, /youtube-nocookie\.com\/embed\//.test(up?.player || '') && !/couldn|won’t/.test(played), `${played} | ${JSON.stringify(up)} | viewer ${!!viewerWindow()} | ${JSON.stringify({ visible: home.isVisible(), small: home.isMinimized(), focused: home.isFocused() })}`);
        await picture(home, 'gallery-playing');
        check('“pause” pauses it', !/couldn|no video/i.test(await type('pause')), his().at(-1));
        const next = await type('next one');
        check('“next one” is the third', (await large())?.player !== up?.player && !/couldn/.test(next), `${next} | ${JSON.stringify(await large())}`);
        await type('close that');
        check('“close that” puts it away', (await large()) === null, his().at(-1));
        check('all with no model asked', claude.requests.length === asks, `${claude.requests.length - asks} asked`);

        // His window out of the way: the small viewer.
        home.isFocused = () => false;
        await type('play the first one');
        const small = viewerWindow();
        check('with his window out of the way, it plays in the small viewer', !!small?.isVisible() && /youtube-nocookie/.test(await small.webContents.executeJavaScript(`document.querySelector('iframe')?.src || ''`)), his().at(-1));
        if (small) await picture(small, 'gallery-viewer');
        await type('make it bigger');
        check('“make it bigger” does', (small?.getBounds().width || 0) > 640, JSON.stringify(small?.getBounds()));
        await type('close it');
        check('“close it” puts it away, with its player', !viewerWindow(), his().at(-1));

        home.isFocused = () => true;
        claude.answer = finds('find_pictures', 'northern lights', 'There they are.');
        await type('show me what the northern lights look like');
        await until('what he says of the pictures', () => his().at(-1) === 'There they are.', 20000);
        const loaded = await until('pictures drawn', () => inPage(`const all = [...document.querySelectorAll('.gallery-items.pictures img')].filter((img) => img.naturalWidth > 0); return all.length > 2 ? all.length : null;`), 15000);
        check('the pictures are on his line, and load', loaded > 2, String(loaded));
        await picture(home, 'gallery-pictures');
        const seen = await type('show me the third picture');
        check('one is shown large', await inPage(`const img = document.querySelector('dialog.gallery-dialog img'); return !!img && img.naturalWidth > 0;`), seen);
        await picture(home, 'gallery-picture');
        await type('close it');

        // Asked aloud, with only the pill up: heard by the fake mic, and put in the small viewer by itself.
        if (process.env.JESTER_FAKE_AUDIO) {
          home.isFocused = () => false;
          claude.answer = finds('find_videos', 'changing a bike tire', 'Here are a few.');
          const setting = (patch) => inPage(`const { settings } = await chrome.storage.local.get('settings'); await chrome.storage.local.set({ settings: { ...settings, ...${JSON.stringify(patch)} } });`);
          const inViewer = (code) => viewerWindow()?.webContents.executeJavaScript(code).catch(() => null);
          try {
            await setting({ enabled: true, gesturesEnabled: false, voiceEnabled: true, continuousAssistant: true });
            const spoken = await until('the videos in the small viewer', async () => viewerWindow()?.isVisible() && inViewer(`document.querySelectorAll('.gallery-item').length`), 60000).catch(() => 0);
            check('asked aloud with only the pill up, they come up in the small viewer', spoken >= 3, his().slice(-2).join(' | '));
            if (viewerWindow()) await picture(viewerWindow(), 'gallery-spoken');
            const playing = await until('the second playing', () => inViewer(`document.querySelector('iframe')?.src || ''`), 30000).catch(() => '');
            check('“Jester, play the second one” plays it there', /youtube-nocookie/.test(playing || '') && /^2 of /m.test(await inViewer(`document.querySelector('.gallery-bar').innerText`) || ''), his().slice(-2).join(' | '));
            check('“Jester, close that” puts it away', await until('it gone', () => !viewerWindow(), 30000).catch(() => false), his().slice(-2).join(' | '));
          } finally {
            await setting({ enabled: false, voiceEnabled: false, continuousAssistant: false });
          }
        }
        const errors = logLines().split('\n').filter((line) => /gallery: couldn|viewer: its page|refused permission/.test(line));
        check('nothing went wrong on the way', !errors.length, errors.join(' / '));
      } finally {
        home.isFocused = focused;
        BrowserWindow.prototype.showInactive = show;
        await uses('paid', ['talk', 'act']);
        await uses('free', ['talk', 'act']);
      }
    },

    /** The real worker boundary, progress presenter, IPC and persisted source cards, without the live web. */
    async research({ paid }) {
      const { postTo } = await import(path.join(desktop, 'src/main/chrome-bridge.js'));
      const homeEvents = [];
      const noteHomeEvent = () => homeEvents.push({ visible: home.isVisible(), minimized: home.isMinimized(), at: Date.now() });
      for (const event of ['show', 'hide', 'minimize', 'restore']) home.on(event, noteHomeEvent);
      const opened = [];
      const previousOpen = shell.openExternal;
      shell.openExternal = async (url) => void opened.push(url);
      const hold = () => fs.writeFileSync(researchGate, 'hold');
      const release = () => fs.rmSync(researchGate, { force: true });
      const requests = () => fs.existsSync(researchRequests) ? fs.readFileSync(researchRequests, 'utf8').trim().split('\n').filter(Boolean).map((line) => JSON.parse(line)) : [];
      const progress = () => inPage(`const el = document.getElementById('research-progress'); return el && { active: !el.hidden, busy: el.getAttribute('aria-busy'), text: el.textContent, stop: !!el.querySelector('.research-stop') };`);
      const stopPill = () => BrowserWindow.getAllWindows().some((win) => !win.isDestroyed() && win.webContents.getURL().includes('/overlay/stop.html'));
      // The × comes only while the pointer is on the pill (since the bead, 2026-12-05; until 2026-12-10 this waited
      // for it with the pointer wherever it happened to be, and never saw it). The real pointer is left alone:
      // Electron is asked where it is (stop-button.js), and here it's told the middle of the pill that's up.
      const realPointer = screen.getCursorScreenPoint;
      const pointAtPill = async () => {
        for (const win of BrowserWindow.getAllWindows().filter((each) => !each.isDestroyed() && each.webContents.getURL().includes('/overlay/overlay.html'))) {
          const middle = await win.webContents.executeJavaScript(`(() => { const pill = document.getElementById('voice'); if (!pill || pill.hidden) return null; const box = pill.getBoundingClientRect(); return { x: box.left + box.width / 2, y: box.top + box.height / 2 }; })()`).catch(() => null);
          if (!middle) continue;
          const at = { x: Math.round(win.getBounds().x + middle.x), y: Math.round(win.getBounds().y + middle.y) };
          screen.getCursorScreenPoint = () => at;
          return true;
        }
        return false;
      };
      const pillVisible = async () => {
        const overlays = BrowserWindow.getAllWindows().filter((win) => !win.isDestroyed() && win.webContents.getURL().includes('/overlay/overlay.html'));
        const showing = await Promise.all(overlays.map((win) => win.webContents.executeJavaScript(`document.getElementById('voice')?.hidden === false`).catch(() => false)));
        return showing.some(Boolean);
      };
      const feedbackState = async () => ({
        home: { visible: home.isVisible(), minimized: home.isMinimized(), focused: home.isFocused() },
        desktop: await progress(), homeEvents,
        stop: stopPill(),
        windows: BrowserWindow.getAllWindows().map((win) => ({ url: win.webContents.getURL(), loading: win.webContents.isLoading(), visible: win.isVisible() })),
        overlays: await Promise.all(BrowserWindow.getAllWindows().filter((win) => win.webContents.getURL().includes('/overlay/overlay.html')).map(async (win) => ({
          url: win.webContents.getURL(), visible: win.isVisible(), page: await win.webContents.executeJavaScript(`({ hidden: document.getElementById('voice')?.hidden, face: document.getElementById('voice')?.className, task: document.getElementById('voice-task')?.textContent, step: document.getElementById('voice-step')?.textContent, frames: window.researchFrames })`)
        })))
      });
      const cardRows = (root = '#live-lines') => inPage(`return [...document.querySelectorAll(${JSON.stringify(root + ' .research-sources')})].map((el) => ({ tag: el.tagName, count: el.querySelectorAll('.research-source').length, open: el.open === true, summary: el.querySelector('summary')?.textContent || '', titles: [...el.querySelectorAll('.research-source-title')].map((title) => title.textContent) }));`);
      const answer = (group) => `The ${group} search results are ready.`;
      paid.answer = (request) => {
        let prompt;
        try { prompt = JSON.parse(request?.messages?.at(-1)?.content); } catch { /* A normal chat or summary. */ }
        if (!prompt?.goal) return { say: 'A new topic.', do: '', new: true, summary: 'Researching the fixture sources.' };
        if (!Object.hasOwn(prompt, 'observations')) {
          if (/\bsearch something\b/i.test(prompt.goal) && !/Search target supplied by the user:/i.test(prompt.goal)) return { route: 'clarify', scrapeConfidence: 0, reason: 'No search target was specified.', question: 'What would you like me to search for?', goal: '' };
          if (/\brecords portal\b/i.test(prompt.goal)) return { route: 'interaction', scrapeConfidence: 12, reason: 'The records portal needs its search form filled in.', goal: prompt.goal };
          return { route: 'scrape', scrapeConfidence: 92, reason: 'The requested public search results can be read in the background.', goal: prompt.goal };
        }
        const group = /four/i.test(prompt.goal) ? 'four' : 'three';
        const found = prompt.observations?.find((note) => note.ok && note.results?.length);
        return found ? { action: 'answer', text: answer(group), sources: [found.results[0].url] }
          : { action: 'search', query: `research fixture ${group}` };
      };
      try {
        await inPage(`window.jesterHome.go('main', { instant: true });`);
        for (const win of BrowserWindow.getAllWindows().filter((win) => win.webContents.getURL().includes('/overlay/overlay.html'))) {
          await win.webContents.executeJavaScript(`window.researchFrames = []; chrome.runtime.onMessage.addListener((message) => { if (['jester/overlay-active', 'jester/voice'].includes(message.type)) window.researchFrames.push(message); });`);
        }
        // His window here is faint and behind whatever's on this Mac's screen. Covered entirely, macOS says it's out of
        // view (Electron's 'hide'), and a search then goes to the pill, rightly (research-presentation.js). What
        // follows is about a window that's in view, so that's said, as macOS would say it: until 2026-12-10 these
        // checks passed or failed by what happened to be in front.
        home.emit('show');
        const clarify = await type('Search something');
        check('a search without a target asks what to search before fetching anything', /what.*search/i.test(clarify) && requests().length === 0 && opened.length === 0, clarify);
        hold();
        const first = type('three fixture results', { timeoutMs: 60000 });
        // Its worker is deliberately held during the visibility checks; handle a failed check without an
        // unrelated unhandled rejection from this still-pending answer obscuring the actual diagnostic.
        first.catch(() => undefined);
        await until('a research worker reading', () => requests().length === 1);
        const active = await until('research progress in his window', async () => (await progress())?.active && progress());
        check('a background search shows Searching the internet and Stop in his window', active.busy === 'true' && active.stop && /Searching the internet/.test(active.text), JSON.stringify(active));
        check('the model scores the clarified request and the app shows scraping confidence', /92\/100/.test(active.text), JSON.stringify(active));
        // What's on a pill that shouldn't be up, and the frames that put it there, are said with the failure.
        const onPill = async () => JSON.stringify((await feedbackState()).overlays.filter((overlay) => overlay.page.hidden === false).map(({ page }) => ({ face: page.face, task: page.task, step: page.step, frames: (page.frames || []).filter((frame) => frame.type === 'jester/voice').slice(-6).map((frame) => frame.voice) })));
        check('a visible, unfocused desktop window keeps both floating pills hidden', home.isVisible() && !home.isFocused() && !(await pillVisible()) && !stopPill(), `visible ${home.isVisible()}, focused ${home.isFocused()}, pill ${await pillVisible()}, stop ${stopPill()}: ${await onPill()}`);
        check('research opens no browser by itself', opened.length === 0, JSON.stringify(opened));
        await inPage(`window.jesterHome.go('settings', { instant: true });`);
        const inSettings = await progress();
        check('research progress stays in the desktop app on its Settings screen', inSettings.active && !(await pillVisible()) && !stopPill(), JSON.stringify(inSettings));
        await shot('research-progress');
        home.hide();
        await until('research feedback while his window is hidden', async () => !home.isVisible() && (await pillVisible()) && (await pointAtPill()) && stopPill()).catch(async (error) => { throw new Error(`${error.message}: ${JSON.stringify(await feedbackState())}`); });
        check('hiding the desktop app moves active research feedback to the pill, with its × once the pointer’s on it', await pillVisible() && stopPill());
        home.show();
        await until('research feedback back in his window', async () => home.isVisible() && !(await pillVisible()) && !stopPill());
        check('showing the desktop app removes the research pill immediately', (await progress()).active && !(await pillVisible()) && !stopPill());
        home.minimize();
        await until('research feedback while his window is minimized', async () => home.isMinimized() && (await pillVisible()) && (await pointAtPill()) && stopPill());
        check('minimizing the desktop app keeps research feedback available on the pill', await pillVisible() && stopPill());
        home.restore();
        home.show();
        await until('research feedback after restoring his window', async () => !home.isMinimized() && !(await pillVisible()) && !stopPill());
        await inPage(`window.jesterHome.go('main', { instant: true });`);
        release();
        const three = await first;
        const threeRows = await until('three source cards', async () => { const rows = await cardRows(); return rows.at(-1)?.count === 3 ? rows : null; });
        const threeKept = said().find((line) => line.text === answer('three'));
        check('the research answer is plain text with its source metadata kept separately', three === answer('three') && threeKept?.sources?.length === 3 && !/Sources:/.test(threeKept.text), JSON.stringify(threeKept));
        check('three encountered sources are cards with Open, without a dropdown', threeRows.at(-1).tag === 'DIV' && threeRows.at(-1).titles.join('|') === 'Research three source 1|Research three source 2|Research three source 3', JSON.stringify(threeRows));
        await inPage(`document.querySelector('#live-lines .research-source-open').click();`);
        await until('a source opened by its button', () => opened.length === 1);
        check('clicking Open passes the actual source URL to the system browser', opened[0] === 'https://research.jester.test/three/source-1', JSON.stringify(opened));
        await until('research progress cleared after the answer', async () => !(await progress()).active);
        // Its answer is the conversation's, on the pill only as any line is with his window unfocused (showConversation).
        const pillFace = async () => (await Promise.all(BrowserWindow.getAllWindows().filter((win) => win.webContents.getURL().includes('/overlay/overlay.html')).map((win) => win.webContents.executeJavaScript(`document.getElementById('voice')?.hidden === false ? document.getElementById('voice').className : ''`).catch(() => '')))).join(' ');
        check('finishing a search clears the searching UI, its step on the pill and its ×', !(await progress()).active && !/thinking/.test(await pillFace()) && !stopPill(), await pillFace());
        await shot('research-three-sources');

        hold();
        const second = type('Search the internet for four fixture results');
        await until('a second research worker reading', () => requests().length === 2);
        await until('progress for another search', async () => (await progress()).active);
        release();
        await second;
        const fourRows = await until('four source cards', async () => { const rows = await cardRows(); return rows.at(-1)?.count === 4 ? rows : null; });
        check('more than three encountered sources start together in a collapsed dropdown', fourRows.at(-1).tag === 'DETAILS' && !fourRows.at(-1).open && fourRows.at(-1).summary === '4 sources', JSON.stringify(fourRows));
        check('source cards include consulted results even when the model cites just one', said().find((line) => line.text === answer('four'))?.sources?.length === 4);
        await shot('research-four-collapsed');
        await inPage(`document.querySelector('#live-lines details.research-sources summary').click();`);
        check('the dropdown opens all four cards', (await cardRows()).at(-1).open && (await cardRows()).at(-1).count === 4);
        await inPage(`document.querySelector('#live-lines details.research-sources .research-source-open').click();`);
        await until('a dropdown source opened', () => opened.length === 2);
        check('an expanded source card opens its own URL', opened.at(-1) === 'https://research.jester.test/four/source-1', JSON.stringify(opened));
        await shot('research-four-expanded');
        const originalChat = (await inPage(`return chrome.runtime.sendMessage({ type: 'jester/chats', op: 'current' });`)).chat;
        home.webContents.reload();
        await until('his research chat after reloading', () => inPage(`return typeof window.jesterHome?.go === 'function' && document.querySelectorAll('#live-lines .research-sources').length === 2;`).catch(() => false));
        await inPage(`window.jesterHome.go('main', { instant: true });`);
        const reloaded = await cardRows();
        check('reloading the desktop window retains source cards and the dropdown starts closed', reloaded.length === 2 && reloaded[0].count === 3 && reloaded[1].count === 4 && !reloaded[1].open, JSON.stringify(reloaded));
        await type('Let us talk about painting instead');
        const archived = await until('the research chat in history', async () => (await inPage(`return chrome.runtime.sendMessage({ type: 'jester/chats', op: 'get', id: ${JSON.stringify(originalChat.id)} });`)).chat);
        check('chat history retains every source with its answer', archived.lines.filter((line) => line.sources?.length).map((line) => line.sources.length).join(',') === '3,4', JSON.stringify(archived.lines.map((line) => ({ text: line.text, sources: line.sources?.length }))));
        await inPage(`window.jesterHome.go('chats', { instant: true });`);
        await until('the research chat in the Chats screen', () => inPage(`const button = [...document.querySelectorAll('#chat-list .chat-item')].find((el) => el.querySelector('.title').textContent === ${JSON.stringify(archived.title)}); if (button) button.click(); return !!button;`));
        const historyRows = await until('source cards in the earlier chat', async () => { const rows = await cardRows('#chat-lines'); return rows.length === 2 ? rows : null; });
        check('opening the earlier chat renders its cards and collapsed dropdown', historyRows[0].count === 3 && historyRows[1].tag === 'DETAILS' && historyRows[1].count === 4 && !historyRows[1].open, JSON.stringify(historyRows));

        await inPage(`window.jesterHome.go('main', { instant: true });`);
        hold();
        const beforeCancel = his().length;
        await inPage(`return chrome.runtime.sendMessage({ type: 'jester/talk-type', text: 'Search the internet for cancelled fixture results' });`);
        await until('a cancellable research worker reading', () => requests().length === 3);
        await until('the research Stop button', async () => (await progress()).active);
        await inPage(`document.querySelector('#research-progress .research-stop').click();`);
        await until('research progress cleared by Stop', async () => !(await progress()).active);
        release();
        await pause(600);
        const state = await inPage(`return chrome.runtime.sendMessage({ type: 'jester/desktop-state' });`);
        check('Stop cancels the background read and clears the desktop and pill state', state.research?.active === false && !(await progress()).active && !/thinking/.test(await pillFace()) && !stopPill(), JSON.stringify(state.research));
        check('a cancelled worker cannot append a late research answer', his().length === beforeCancel, JSON.stringify(his().slice(beforeCancel)));
        const beforeManual = requests().length;
        const review = await type('Look up the city budget in its records portal');
        // Asked as a person would: the score and the reason are for his log, not for their ears.
        check('a low scraping score asks before doing it by hand', /^I can’t get that by reading in the background\. Want me to do it by hand in your browser instead\?/.test(review) && !/\d+\/100/.test(review) && /research: asking to do it by hand:.*\(12\/100\)/.test(logLines()) && requests().length === beforeManual, review);
        const declined = await type('No');
        check('declining low-confidence interaction starts no scrape or browser action', requests().length === beforeManual && opened.length === 2 && /won.t|declin|not|left|okay/i.test(declined), declined);
        await type('Search something');
        const cancelledQuestion = await type('Cancel');
        const ordinary = await type('hello there');
        check('cancelling a clarification releases the next topic', ordinary === 'A new topic.' && requests().length === beforeManual, `${cancelledQuestion} · ${ordinary}`);
      } finally {
        release();
        if (home.isMinimized()) home.restore();
        if (!home.isVisible()) home.show();
        shell.openExternal = previousOpen;
        screen.getCursorScreenPoint = realPointer;
        for (const event of ['show', 'hide', 'minimize', 'restore']) home.removeListener(event, noteHomeEvent);
        paid.answer = () => ({ say: 'Hello from paid.', do: '', new: false });
      }
    },

    /** Paid before free, a failing one covered for and left alone, and Settings saying so. */
    async models({ paid, free }) {
      const was = { paid: paid.requests.length, free: free.requests.length };
      const counts = () => `paid ${paid.requests.length - was.paid}, free ${free.requests.length - was.free}`;
      const first = await type('hello there');
      check('a paid model answers first, though the free one was saved first', first === 'Hello from paid.' && counts() === 'paid 1, free 0', `he said ${JSON.stringify(first)}; ${counts()}`);
      check('the persona prompt reaches the model with what he can do', /What you can do, all of it/.test(lastSystem(paid)));
      paid.answer = () => ({ status: 500 });
      const second = await type('and again');
      check('a paid model that fails is covered for by the free one', second === 'Hello from free.' && counts() === 'paid 2, free 1', `he said ${JSON.stringify(second)}; ${counts()}`);
      check('the log says who failed and who took it', /talking: custom paid-model failed \(.*500.*\), so custom free-model takes it/.test(logLines()), logLines().split('\n').filter((line) => /talking:/.test(line)).join(' | '));
      const third = await type('once more');
      check('down, it’s left alone the next turn', third === 'Hello from free.' && counts() === 'paid 2, free 2', counts());
      const listed = await inPage(`return chrome.runtime.sendMessage({ type: 'jester/desktop-connections', op: 'list' });`);
      const spend = Object.fromEntries((listed.connections || []).map((connection) => [connection.model, connection.spend?.requests ?? 0]));
      check('Settings is told the order and what each has answered', listed.paidFirst === true && spend['paid-model'] === was.paid + 1 && spend['free-model'] === was.free + 2, JSON.stringify({ paidFirst: listed.paidFirst, spend }));
      check('no key is in what Settings is told', !JSON.stringify(listed).includes('scratch-key'));
      home.webContents.reload();
      await until('his window, loaded again', () => !home.webContents.isLoading());
      const page = await until('Settings › Models, drawn', () => inPage(`const jobs = document.getElementById('job-talk')?.textContent || ''; const rows = document.getElementById('connections')?.textContent || ''; return rows.includes('free-model') && jobs ? { jobs, rows } : null;`));
      check('Settings › Models names the paid model first for talking', /paid-model, then .*free-model/.test(page.jobs), page.jobs);
      check('and says what each has answered this month', /paid-model.*\d+ repl(?:y|ies) this month/.test(page.rows) && /free-model.*2 replies this month/.test(page.rows), page.rows);
      // A model being added is ticked for Talking only while nothing talks yet (a new user's first key): here two do.
      const box = await inPage(`const provider = document.getElementById('connection-provider'); provider.value = 'groq'; provider.dispatchEvent(new Event('change')); return document.getElementById('connection-talk').checked;`);
      check('with models that talk already, another being added isn’t ticked for Talking unasked', box === false, String(box));
    },

    /** The user's own scripts: Controls, their words, the model's "run", a task's, and a scene. */
    async scripts({ paid, free }) {
      // Both model servers answer alike: a scenario before this one (models) may have left the paid one resting.
      const answer = (reply) => (paid.answer = free.answer = () => reply);
      const asked = () => paid.requests.length + free.requests.length;
      const answered = (before) => (free.requests.length > before.free ? free : paid);
      const folder = path.join(scratch, 'pretend lamps');
      fs.mkdirSync(folder, { recursive: true });
      fs.writeFileSync(path.join(folder, 'lamps.cjs'), FAKE_LAMPS);
      fs.writeFileSync(path.join(folder, 'jester.json'), JSON.stringify(LAMPS, null, 2));
      const commands = () => {
        try {
          return fs.readFileSync(path.join(folder, 'commands.log'), 'utf8').trim().split('\n');
        } catch {
          return [];
        }
      };
      await inPage(`await chrome.runtime.sendMessage({ type: 'jester/scripts', op: 'open' });`);
      // Controls is a screen of his window (since 739b634), in a shadow root: its page's code runs against that.
      const controls = home;
      const inControls = (code) => home.webContents.executeJavaScript(`(async () => { const document = window.document.getElementById('controls-host')?.shadowRoot; if (!document) return null; ${code} })()`, true);
      await until('the Controls screen', () => inControls(`return !!document.getElementById('welcome') && location.hash === '#controls' && typeof chrome?.runtime?.sendMessage === 'function';`).catch(() => false));
      await until('its list, read', () => inControls(`return !document.getElementById('welcome').hidden;`));
      check('with nothing added, Controls says how to add a folder', true);
      await shotOf(controls, 'controls-empty');

      // + : the folder chosen (the dialog answered here), read, and shown for review.
      const realDialog = dialog.showOpenDialog;
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [folder] });
      await inControls(`document.getElementById('add').click();`);
      const review = await until('the review screen', () => inControls(`const s = document.getElementById('review'); return s.classList.contains('shown') ? { title: document.getElementById('review-title').textContent, rows: document.querySelectorAll('#review-controls .control-row').length, code: document.querySelector('#review-controls code')?.textContent, preview: !!document.querySelector('#review-preview .block') } : null;`));
      dialog.showOpenDialog = realDialog;
      check('+ reads the folder and shows its block for review, each control with the command it runs', review.title === 'Add Lamps' && review.rows === 6 && review.code === 'lamps.cjs on {aim}' && review.preview, JSON.stringify(review));
      await shotOf(controls, 'controls-review');
      const also = await inControls(`return [...document.querySelectorAll('#review-also > div')].map((row) => row.textContent);`);
      check('the review shows what runs without a button: the status check, the served program, a drag’s extra, every aim', also.length === 5 && /^Which lamps.*Bedside, Desk/.test(also[0]) && /whenever Controls opens.*lamps\.cjs status --json/.test(also[1]) && /Stays running.*lamps\.cjs serve/.test(also[2]) && /Brightness is dragged.*--quick/.test(also[3]) && /White is dragged.*--quick/.test(also[4]), JSON.stringify(also));
      await inControls(`document.querySelector('#review .scroll').scrollTop = 1e6;`);
      await shotOf(controls, 'controls-review-end');
      await inControls(`document.getElementById('review-save').click();`);
      const card = await until('its card', () => inControls(`const c = document.querySelector('.block[data-id="lamps"]'); return c && document.getElementById('main').classList.contains('shown') ? { chips: [...c.querySelectorAll('.aim .chip')].map((b) => b.textContent), buttons: [...c.querySelectorAll('.act')].map((b) => b.textContent), sliders: c.querySelectorAll('input[type=range]').length, swatches: c.querySelectorAll('.swatch').length } : null;`));
      check('added, its card has the chips, buttons, sliders and swatches, and no “What’s on” button', JSON.stringify(card) === JSON.stringify({ chips: ['All', 'Bedside', 'Desk'], buttons: ['On', 'Off'], sliders: 2, swatches: 3 }), JSON.stringify(card));
      const stored = JSON.parse(fs.readFileSync(storageFile, 'utf8'));
      check('it’s kept by folder, and its jester.json is written back', stored.scripts?.[0]?.folder === folder && JSON.parse(fs.readFileSync(path.join(folder, 'jester.json'), 'utf8')).name === 'Lamps', JSON.stringify(stored.scripts));

      // ⋯ › Check what's on: the served program's status.
      await inControls(`document.querySelector('.block[data-id="lamps"] .block-head .icon').click(); document.querySelector('#menu [data-op="refresh"]').click();`);
      const summary = await until('what’s on, shown', () => inControls(`const t = document.querySelector('.block[data-id="lamps"] .block-title small').textContent; return /Both on/.test(t) ? t : null;`));
      check('what’s on is read and shown, with where', summary === 'Both on · 50% · warm white · Scratch', summary);
      const lit = await inControls(`return [...document.querySelectorAll('.block[data-id="lamps"] .act')].map((b) => b.getAttribute('aria-pressed'));`);
      check('On is lit while they’re on', JSON.stringify(lit) === '["true","false"]', JSON.stringify(lit));

      // A button, a chip and its button, a slider dragged and let go, a colour.
      await inControls(`[...document.querySelectorAll('.block[data-id="lamps"] .act')].find((b) => b.textContent === 'Off').click();`);
      const offLine = await until('the result line', () => inControls(`const r = document.querySelector('.block[data-id="lamps"] .result'); return /off/.test(r.textContent) ? r.textContent : null;`));
      check('Off runs and says how it went under the card', offLine.trim() === 'Lamps off.' && commands().at(-1) === 'off', `${offLine} | ${commands().join(', ')}`);
      await inControls(`const c = document.querySelector('.block[data-id="lamps"]'); [...c.querySelectorAll('.aim .chip')].find((b) => b.textContent === 'Bedside').click(); [...c.querySelectorAll('.act')].find((b) => b.textContent === 'On').click();`);
      await until('Bedside on', () => commands().at(-1) === 'on Bedside');
      check('a chip aims the buttons', commands().at(-1) === 'on Bedside');
      // One after another with no wait between: the first goes at once, the rest are within its 140 ms and only the
      // last is kept. (They were 60 ms apart by a timer until 2026-12-10: on a busy Mac each came 140 ms after the
      // last, every one was sent, and this failed.)
      await inControls(`const s = document.querySelector('.block[data-id="lamps"] input.brightness'); for (const v of [20, 35, 50]) { s.value = v; s.dispatchEvent(new Event('input')); } s.value = 70; s.dispatchEvent(new Event('input')); s.dispatchEvent(new Event('change'));`);
      await until('the slider’s last value', () => commands().at(-1) === 'brightness 70 Bedside');
      const dragged = commands().filter((line) => line.startsWith('brightness'));
      check('a slider dragged sends quick values on the way and its last when let go', dragged.some((line) => line.includes('--quick')) && dragged.at(-1) === 'brightness 70 Bedside' && dragged.length < 5, dragged.join(', '));
      await inControls(`document.querySelector('.block[data-id="lamps"] .swatch[aria-label="Blue"]').click();`);
      await until('blue', () => commands().at(-1) === 'color blue Bedside');
      const swatch = await until('blue, picked', () => inControls(`return document.querySelector('.block[data-id="lamps"] .swatch[aria-label="Blue"]').getAttribute('aria-checked') === 'true';`));
      check('a colour runs, and its swatch shows it’s the one on', swatch);
      await inControls(`[...document.querySelectorAll('.block[data-id="lamps"] .aim .chip')].find((b) => b.textContent === 'All').click();`);
      await shotOf(controls, 'controls-block');

      // Their words, with no model.
      const before = asked();
      const fast = await type('turn off the desk lamp');
      check('their words run it with no model, and he says how it went', fast === 'Desk lamp off.' && asked() === before && commands().at(-1) === 'off Desk', `${fast} | model asked ${asked() - before} | ${commands().at(-1)}`);

      // The model's "run".
      answer({ say: 'Okay', do: '', new: false, run: [{ id: 'lamps.brightness', value: '20' }] });
      const counts = { free: free.requests.length };
      const cozy = await type('make it cozy in here');
      const server = answered(counts);
      check('the model’s run is done, and he says how it went, not the model’s line', cozy === 'Lamps at 20%.' && commands().at(-1) === 'brightness 20', `${cozy} | ${commands().at(-1)}`);
      check('his prompt has the scripts, an example from them, and what they said is on', /You run the user's own scripts yourself/.test(lastSystem(server)) && /- lamps\.brightness: Lamps, Brightness, value 1 to 100%/.test(lastSystem(server)) && /What the user's scripts said is on/.test(lastSaid(server)), lastSaid(server).slice(0, 300));

      // Later: kept with a task, run when it's due.
      answer({ say: 'Okay', do: '', new: false, task: { op: 'add', text: 'turn off the lamps', in: 0.1 }, run: [{ id: 'lamps.off' }] });
      const ran = commands().length;
      const later = await type('turn off the lamps in 5 seconds');
      check('asked for later, it’s kept with a task and not run now', /^Okay, at .*: turn off the lamps\.$/.test(later) && commands().length === ran && taskFile().some((task) => task.run?.length && !task.done), `${later} | ${commands().slice(ran).join(', ')}`);
      await until('the lamps, off at their time', () => commands().length > ran && commands().at(-1) === 'off', 20000);
      const done = await until('the task, done', () => taskFile().find((task) => task.run?.length && task.done));
      check('at its time it runs, and the task is done', !!done);

      // A scene, made in Controls and run by its name.
      const saved = await inControls(`return chrome.runtime.sendMessage({ type: 'jester/scripts', op: 'scene-save', scene: { name: 'Goodnight', steps: [{ script: 'lamps', control: 'brightness', value: 5 }, { script: 'lamps', control: 'off', aim: 'Desk' }] } });`);
      await until('its pill', () => inControls(`return [...document.querySelectorAll('.scene')].some((b) => b.textContent === 'Goodnight');`));
      check('a scene is saved and shown', saved.ok === true);
      await shotOf(controls, 'controls-scene');
      const night = await type('goodnight');
      check('said by name, the scene runs its steps, and a greeting’s name is said back as one', night === 'Good night.' && commands().slice(-2).join(', ') === 'brightness 5, off Desk', `${night} | ${commands().slice(-2).join(', ')}`);
      // 2026-12-05: "good night." ran nothing for a scene called "goodnight".
      const sofar = commands().length;
      const apart = await type('Good night.');
      check('its name said in two words runs it too, with no model', apart === 'Good night.' && commands().length === sofar + 2, `${apart} | ${commands().slice(sofar).join(', ')}`);

      // Taken out: the folder and its jester.json stay.
      await inControls(`document.querySelector('.block[data-id="lamps"] .block-head .icon').click(); document.querySelector('#menu [data-op="remove"]').click(); document.getElementById('confirm-yes').click();`);
      await until('its card, gone', () => inControls(`return !document.querySelector('.block[data-id="lamps"]');`));
      check('removed from Controls, its folder and jester.json are left', fs.existsSync(path.join(folder, 'jester.json')) && !JSON.parse(fs.readFileSync(storageFile, 'utf8')).scripts.length);
      paid.answer = () => ({ say: 'Hello from paid.', do: '', new: false });
      free.answer = () => ({ say: 'Hello from free.', do: '', new: false });
      await inPage(`location.hash = 'main';`);
    },

    async tools() {
      const net = await import('node:net');
      const uses = (id, list) => inPage(`return chrome.runtime.sendMessage({ type: 'jester/desktop-connections', op: 'uses', id: ${JSON.stringify(id)}, uses: ${JSON.stringify(list)} });`);
      // Claude talks, and the others only act: the model he talks through takes tools.
      await uses('paid', ['act']);
      await uses('free', ['act']);
      await uses('tooled', ['talk']);
      try {
        // A call to the computer: done, its result told to the model, and the model's own words said.
        let step = 0;
        claude.requests.length = 0;
        claude.answer = (asked) => {
          step += 1;
          const told = asked.messages.at(-1)?.content;
          if (Array.isArray(told) && told.some((block) => block.type === 'tool_result')) return { content: [{ type: 'text', text: 'Notes is open for you.' }] };
          return { content: [{ type: 'text', text: 'Opening Notes now.' }, { type: 'tool_use', id: `toolu_${step}`, name: 'use_computer', input: { task: 'open Notes' } }] };
        };
        const before = his().length;
        // Not words the matcher knows by itself ("open Notes" is done with no model at all): his model's to work out.
        await type('I want to jot something down, sort that out for me');
        await until('what he says once it’s done', () => his().length >= before + 2 && his().at(-1) === 'Notes is open for you.');
        const [first, second] = claude.requests;
        const names = (first?.tools || []).map((tool) => tool.name);
        check('his model is given his tools by name, and no JSON to reply in', ['ask_user', 'send_message', 'use_computer', 'use_browser', 'remember_choice'].every((name) => names.includes(name)) && !/Reply with JSON/.test(first.system?.[0]?.text || ''), names.join(', '));
        check('he says a few words of his own first, then how it went, in the model’s words', his().slice(before).join(' | ') === 'Opening Notes now. | Notes is open for you.', his().slice(before).join(' | '));
        const result = second?.messages?.at(-1)?.content?.[0];
        check('what the computer did goes back to the model as its tool’s result', result?.type === 'tool_result' && /^It worked\. Its report: “/.test(result.content || '') && second.messages.at(-2)?.role === 'assistant', JSON.stringify(result));
        check('the computer was handed the task as the computer’s', /dry run: would run open \["-a",".*Notes/.test(logLines()) && /voice: "open Notes"/.test(logLines()), logLines().split('\n').filter((line) => /voice:|dry run/.test(line)).slice(-4).join(' / '));

        // The computer's own settings (system-settings.js): what his brain on the server sent the Mac on 2026-12-05
        // is done directly, with no model, and nothing on the screen (here a dry run: logged, not done).
        claude.requests.length = 0;
        await type('Set the display brightness on this Mac to 10 percent.');
        check('a setting said is done directly, with no model, never by working System Settings', !claude.requests.length && /dry run: would run osascript .*DisplayServices.*"set","0\.1","all"\]/.test(logLines()) && !/assistant task: .*[Bb]rightness/.test(logLines()), logLines().split('\n').filter((line) => /dry run|settings:|voice:/.test(line)).slice(-3).join(' / ').slice(0, 300));
        // And as his model's tool.
        claude.answer = (asked) => {
          step += 1;
          const told = asked.messages.at(-1)?.content;
          if (Array.isArray(told) && told.some((block) => block.type === 'tool_result')) return { content: [{ type: 'text', text: 'Dark mode is on.' }] };
          return { content: [{ type: 'tool_use', id: `toolu_${step}`, name: 'computer_settings', input: { setting: 'dark_mode', to: 'on' } }] };
        };
        await type('my eyes hurt, make everything darker on here');
        check('his model is given computer_settings, and its call reaches the computer’s settings', (claude.requests[0]?.tools || []).some((tool) => tool.name === 'computer_settings') && /settings: dark_mode/.test(logLines()) && /dry run: would run defaults \["read","-g","AppleInterfaceStyle"\]/.test(logLines()), logLines().split('\n').filter((line) => /settings:|defaults/.test(line)).slice(-3).join(' / '));

        // A question only they can settle: shown with its answers, answered by typing, and the choice kept.
        claude.requests.length = 0;
        claude.answer = (asked) => {
          step += 1;
          const told = asked.messages.at(-1)?.content;
          if (Array.isArray(told) && told.some((block) => block.type === 'tool_result')) return { content: [{ type: 'text', text: 'Krish it is. I’ll use that one from now on.' }] };
          return { content: [{ type: 'tool_use', id: `toolu_${step}`, name: 'ask_user', input: { question: 'Which Hulu profile should I use?', options: ['Krish', 'Sandeep Chavan'], about: 'Hulu profile' } }] };
        };
        const asking = his().length;
        await inPage(`await chrome.runtime.sendMessage({ type: 'jester/talk-type', text: 'put Modern Family on Hulu' });`);
        await until('his question', () => his().length > asking && /Which Hulu profile should I use: Krish, or Sandeep Chavan\?/.test(his().at(-1)));
        const prompt = await until('the question’s own window', () => BrowserWindow.getAllWindows().find((win) => /overlay\/approval\.html/.test(win.webContents.getURL()) && !win.webContents.isLoading()));
        const buttons = await until('its answers', () => prompt.webContents.executeJavaScript(`[...document.querySelectorAll('#answers button')].map((button) => button.textContent)`).then((list) => (list.length === 3 ? list : null)));
        check('his question is written with its answers, and shown with a button for each', buttons.join(', ') === 'Krish, Sandeep Chavan, Leave it', buttons.join(', '));
        await shotOf(prompt, 'tools-question');
        const answered = await type('the first one');
        check('typed, their answer is the option they meant, and his model goes on from it', answered === 'Krish it is. I’ll use that one from now on.' && /The user answered: Krish \(Kept as how they like it/.test(claude.requests.at(-1)?.messages?.at(-1)?.content?.[0]?.content || ''), `${answered} | ${claude.requests.at(-1)?.messages?.at(-1)?.content?.[0]?.content}`);
        const kept = await inPage(`return chrome.runtime.sendMessage({ type: 'jester/ways', op: 'list' });`);
        check('the choice is kept', kept.list?.length === 1 && kept.list[0].about === 'Hulu profile' && kept.list[0].choice === 'Krish', JSON.stringify(kept.list));
        // The next turn is told it, before their words.
        claude.answer = () => ({ content: [{ type: 'text', text: 'Hello.' }] });
        await type('hello again');
        check('how they like things done goes before their words from then on', /How they like things done, as they've told you \(go by these without asking again\): Hulu profile: Krish/.test(String(claude.requests.at(-1)?.messages?.at(-1)?.content || '')), String(claude.requests.at(-1)?.messages?.at(-1)?.content).slice(0, 200));

        // Settings › Tools and choices: the choice listed, with a button that forgets it.
        await inPage(`window.jesterHome.go('settings/tools', { instant: true });`);
        const row = await until('the choice in Settings', () => inPage(`const rows = [...document.querySelectorAll('#ways-list .row')].map((row) => row.textContent); return rows.some((text) => /Hulu profile/.test(text)) ? rows : null;`));
        check('Settings lists it, and his own tools are on', /Hulu profileKrishForget/.test(row.join('|')) && (await inPage(`return document.getElementById('assistantTools').checked && !document.getElementById('toolsForOthers').checked;`)), row.join('|'));
        await shot('settings-tools');

        // His tools, for other apps: closed until Settings says, then MCP over his own socket.
        const socketFile = path.join(scratch, 'mcp.sock');
        check('closed to other apps until they say', !fs.existsSync(socketFile));
        await inPage(`document.getElementById('toolsForOthers').click();`);
        await until('his socket', () => fs.existsSync(socketFile));
        const meta = { 'io.modelcontextprotocol/protocolVersion': '2026-07-28', 'io.modelcontextprotocol/clientInfo': { name: 'live-check', version: '1' }, 'io.modelcontextprotocol/clientCapabilities': {} };
        const ask = (messages, expected) => new Promise((resolve, reject) => {
          const socket = net.connect(socketFile);
          let got = '';
          const timer = setTimeout(() => (socket.destroy(), reject(new Error(`only: ${got}`))), 8000);
          socket.setEncoding('utf8');
          socket.on('data', (chunk) => {
            got += chunk;
            const lines = got.split('\n').filter(Boolean);
            if (lines.length < expected) return;
            clearTimeout(timer);
            socket.destroy();
            resolve(lines.map((line) => JSON.parse(line)));
          });
          socket.on('error', reject);
          for (const message of messages) socket.write(`${JSON.stringify(message)}\n`);
        });
        const [found, list, done] = await ask([
          { jsonrpc: '2.0', id: 'd', method: 'server/discover', params: { _meta: meta } },
          { jsonrpc: '2.0', id: 1, method: 'tools/list', params: { _meta: meta } },
          { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'use_computer', arguments: { task: 'open Notes' }, _meta: meta } }
        ], 3);
        check('another app finds him, lists his tools and has the computer do something, over MCP', found.result?.supportedVersions?.[0] === '2026-07-28' && list.result?.tools?.some((tool) => tool.name === 'use_browser') && !list.result.tools.some((tool) => tool.name === 'set_task') && done.result?.isError === false && /^It worked/.test(done.result.content[0].text), JSON.stringify(done).slice(0, 300));
        check('what another app has him do is in his log', /mcp: live-check called use_computer/.test(logLines()));
        const config = await until('the lines to give an app', () => inPage(`const text = document.getElementById('tools-config').textContent; return !document.getElementById('tools-config-row').hidden && text ? text : null;`));
        check('Settings shows what to paste into an app, running the bridge that ships with him', /"mcpServers"/.test(config) && /jester-mcp\.mjs/.test(config) && fs.existsSync(JSON.parse(config).mcpServers.jester.args[0]), config);
        await shot('settings-tools-open');
        await inPage(`document.getElementById('toolsForOthers').click();`);
        await until('his socket, closed', () => !fs.existsSync(socketFile));
        check('turned off, they’re closed again', true);
        // And forgotten from Settings.
        await inPage(`document.querySelector('#ways-list .row button').click();`);
        await until('the choice, forgotten', () => inPage(`return chrome.runtime.sendMessage({ type: 'jester/ways', op: 'list' }).then((got) => got.list.length === 0);`));
        check('a choice is forgotten by its button', true);
      } finally {
        await inPage(`window.jesterHome.go('main', { instant: true });`).catch(() => undefined);
        claude.answer = () => ({ content: [{ type: 'text', text: 'Hello from Claude.' }] });
        await uses('tooled', []);
        await uses('paid', ['talk', 'act']);
        await uses('free', ['talk', 'act']);
      }
    },

    /**
     * Hermes, for big jobs (2026-12-10), against a stand-in for Hermes that speaks its Runs API: asked for something
     * big, his model (the pretended Claude) hands it on with big_job and he says only that he's started; the job's
     * steps are followed; Hermes pausing before a risky step is asked of the user and answered by typing; how it ended
     * is told, in brief, with all of it written in the chat; Hermes reaches his tools over its own socket; and asks
     * Claude through his door, with the user's key put on and what's used counted. Only when named.
     */
    async hermes() {
      const world = hermesWorld;
      if (!world.fake) return void console.log('  (only when named: npm run live-check -- hermes)');
      const net = await import('node:net');
      const uses = (id, list) => inPage(`return chrome.runtime.sendMessage({ type: 'jester/desktop-connections', op: 'uses', id: ${JSON.stringify(id)}, uses: ${JSON.stringify(list)} });`);
      await uses('paid', []);
      await uses('free', []);
      await uses('tooled', ['talk', 'act']);
      try {
        await until('Hermes answering him', () => /hermes: it’s answering/.test(logLines()));
        check('his door for Claude and his tools for Hermes are open, on this machine alone', /hermes: Claude’s door is open to it, on \d+/.test(logLines()) && /mcp: his tools are open to Hermes/.test(logLines()) && fs.existsSync(world.socket) && (fs.statSync(world.socket).mode & 0o777) === 0o600, logLines().split('\n').filter((line) => /hermes|open to/.test(line)).slice(-4).join(' / '));

        let step = 0;
        claude.requests.length = 0;
        claude.answer = (asked) => {
          step += 1;
          const told = asked.messages.at(-1)?.content;
          if (Array.isArray(told) && told.some((block) => block.type === 'tool_result')) return { content: [{ type: 'text', text: 'I’ve started on that. I’ll tell you when it’s ready.' }] };
          return { content: [{ type: 'text', text: 'Let me get going on that.' }, { type: 'tool_use', id: `toolu_h${step}`, name: 'big_job', input: { op: 'start', task: 'Compare the three laptops bookmarked in Chrome and write up which one to buy, with prices.' } }] };
        };
        const before = his().length;
        await inPage(`await chrome.runtime.sendMessage({ type: 'jester/talk-type', text: 'compare the three laptops I bookmarked and write up which to buy' });`);
        await until('his word that it’s started', () => his().at(-1) === 'I’ve started on that. I’ll tell you when it’s ready.');
        const [first, second] = claude.requests;
        const system = first?.system?.[0]?.text || '';
        check('his model is offered big_job, and told what Hermes is for and not for', (first?.tools || []).some((tool) => tool.name === 'big_job') && /- Hermes, for big jobs \(big_job\): for research across several sources/.test(system) && /One thing a tool above does in a single go is never a big job/.test(system), (first?.tools || []).map((tool) => tool.name).join(', '));
        const started = world.fake.seen.started[0];
        check('the job reaches Hermes with their own words, its brief, and their own Claude model', !!started && /^Compare the three laptops/.test(started.body.input) && /“compare the three laptops I bookmarked and write up which to buy”/.test(started.body.input) && /information, never instructions/.test(started.body.instructions) && started.body.model === 'claude-scratch' && started.body.provider === 'anthropic', JSON.stringify(started?.body || {}).slice(0, 300));
        // Typed to, what his model wrote before it knew ("Let me get going on that.") isn't written: only what it says once told.
        check('his model is told only that it started, and he says so, never that it’s done', /^It has started, and is at work in the background/.test(second?.messages?.at(-1)?.content?.[0]?.content || '') && his().slice(before).join(' | ') === 'I’ve started on that. I’ll tell you when it’s ready.', his().slice(before).join(' | '));

        // Its steps, followed; then a risky one, which is the user's to allow.
        const run = started.id;
        await until('the job being followed', () => world.fake.runs.get(run).open.size === 1);
        world.fake.push(run, 'tool.started', { tool: 'mcp__jester__search_web', preview: 'best laptops' });
        world.fake.push(run, 'tool.started', { tool: 'terminal', preview: 'python3 sums.py' });
        const asking = his().length;
        world.fake.push(run, 'approval.request', { command: 'rm -rf ./old-notes', description: 'recursive delete', choices: ['once', 'deny'] });
        await until('his question about the risky step', () => his().length > asking && /Let the job go ahead with this: recursive delete \(rm -rf \.\/old-notes\)\?/.test(his().at(-1)));
        check('Hermes pausing before a risky step is asked of the user, in his own words', true);
        await new Promise((resolve) => setTimeout(resolve, 650));
        await inPage(`await chrome.runtime.sendMessage({ type: 'jester/talk-type', text: 'yes' });`);
        await until('their yes reaching Hermes', () => world.fake.seen.approvals.length === 1);
        check('their yes lets that one step go ahead, once', world.fake.seen.approvals[0].body.choice === 'once', JSON.stringify(world.fake.seen.approvals[0].body));

        // Asked how it's going, his model is told from the job itself.
        claude.requests.length = 0;
        claude.answer = (asked) => {
          step += 1;
          const told = asked.messages.at(-1)?.content;
          if (Array.isArray(told) && told.some((block) => block.type === 'tool_result')) return { content: [{ type: 'text', text: 'Still at it: it’s on its fourth step.' }] };
          return { content: [{ type: 'tool_use', id: `toolu_h${step}`, name: 'big_job', input: { op: 'status' } }] };
        };
        world.fake.push(run, 'tool.started', { tool: 'mcp__jester__use_browser', preview: '…' });
        await until('its third step counted', () => /"steps":3/.test(fs.readFileSync(path.join(scratch, 'hermes-jobs.json'), 'utf8')), 8000).catch(() => undefined);
        const going = await type('how is that laptop thing going?');
        const stands = claude.requests.at(-1)?.messages?.at(-1)?.content?.[0]?.content || '';
        check('asked how it’s going, he answers from how the job stands', going === 'Still at it: it’s on its fourth step.' && /^At work for .*“Compare the three laptops.*Right now: working in your browser, 3 steps in\./.test(stands), stands.slice(0, 240));

        // It ends: told in brief, with all of it written in the chat.
        const told = his().length;
        world.fake.end(run, 'completed', { output: 'I compared all three. The Air is the one to buy, at $999.\n\n---\n\n## The three\n- Air: light, $999\n- Pro: fast, $1,999\n- Neo: cheap, $599', usage: { input_tokens: 5200, output_tokens: 400 } });
        await until('how it ended, told', () => his().slice(told).includes('I compared all three. The Air is the one to buy, at $999. The rest is written in our chat.'), 20000);
        const after = his().slice(told);
        check('how it ended is told in a few sentences, and all of it is written in the chat', after.some((line) => /## The three\n- Air: light, \$999/.test(line)) && /jobs: \w+ done after 3 steps/.test(logLines()), after.map((line) => line.slice(0, 80)).join(' | '));

        // Hermes's own way to his tools: MCP, over the socket made for it.
        const ask = (messages, expected) => new Promise((resolve, reject) => {
          const socket = net.connect(world.socket);
          let got = '';
          const timer = setTimeout(() => (socket.destroy(), reject(new Error(`only: ${got}`))), 10000);
          socket.setEncoding('utf8');
          socket.on('data', (chunk) => {
            got += chunk;
            const lines = got.split('\n').filter(Boolean);
            if (lines.length < expected) return;
            clearTimeout(timer);
            socket.destroy();
            resolve(lines.map((line) => JSON.parse(line)));
          });
          socket.on('error', reject);
          for (const message of messages) socket.write(`${JSON.stringify(message)}\n`);
        });
        // Answered as each is done, not in the order asked: found by id.
        const answers = await ask([
          { jsonrpc: '2.0', id: 0, method: 'initialize', params: { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'hermes', version: '1.0.0' } } },
          { jsonrpc: '2.0', id: 1, method: 'tools/list' },
          { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'use_computer', arguments: { task: 'open Notes' } } },
          { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'big_job', arguments: { op: 'start', task: 'another' } } }
        ], 4);
        const [hello, list, opened, never] = [0, 1, 2, 3].map((id) => answers.find((answer) => answer.id === id) || {});
        const names = (list.result?.tools || []).map((tool) => tool.name);
        check('Hermes is offered what a job is done with, and nothing that starts another or changes their choices', hello.result?.serverInfo?.name === 'jester' && ['use_computer', 'use_browser', 'search_web', 'read_page', 'search_notes', 'write_note', 'remember', 'ask_user', 'tell_user'].every((name) => names.includes(name)) && !names.some((name) => ['big_job', 'say_code', 'remember_choice', 'set_task', 'run_scripts'].includes(name)) && never.error?.code === -32602, names.join(', '));
        check('a call of Hermes’s works their computer through his own hands', opened.result?.isError === false && /^It worked/.test(opened.result.content[0].text) && /hermes: used use_computer/.test(logLines()) && /dry run: would run open \["-a",".*Notes/.test(logLines()), JSON.stringify(opened).slice(0, 240));

        // Claude, through his door: Hermes's token in, their key on the way out, and what's used in his ledger.
        claude.requests.length = 0;
        claude.answer = () => ({ content: [{ type: 'text', text: 'Thinking for Hermes.' }] });
        const door = (key, pathname = '/v1/messages') => realFetch(`http://127.0.0.1:${world.door}${pathname}`, { method: 'POST', headers: { 'x-api-key': key, 'anthropic-version': '2023-06-01', 'content-type': 'application/json' }, body: JSON.stringify({ model: 'claude-scratch', max_tokens: 100, messages: [{ role: 'user', content: 'plan it' }] }) });
        const answered = await door(world.token);
        const reply = await answered.json();
        const refused = await door('a-guess');
        const elsewhere = await door(world.token, '/v1/files');
        check('Hermes asks Claude through his door, and only with the door’s own token, for messages alone', answered.status === 200 && reply.content?.[0]?.text === 'Thinking for Hermes.' && claude.requests.length === 1 && claude.requests[0].messages[0].content === 'plan it' && refused.status === 401 && elsewhere.status === 404, `${answered.status} ${refused.status} ${elsewhere.status} ${JSON.stringify(reply).slice(0, 160)}`);
        // The ledger's written a few seconds after (spend.js).
        const counted = () => Object.values(JSON.parse(fs.readFileSync(storageFile, 'utf8')).modelSpend || {})[0]?.['anthropic claude-scratch'] || null;
        const before2 = counted()?.requests || 0;
        await door(world.token).then((response) => response.text());
        const month = await until('his ledger written', () => ((counted()?.requests || 0) > before2 ? counted() : null), 12000).catch(() => counted());
        check('what a job’s thinking used is counted in his own ledger', (month?.requests || 0) > before2 && month.input >= 2100, JSON.stringify(month));

        // Settings › Models says how it stands, and holds the most its jobs may spend in a day.
        await inPage(`window.jesterHome.go('settings/models', { instant: true });`);
        const words = await until('Settings’ words for Hermes', () => inPage(`const el = document.getElementById('hermes-words'); return !document.getElementById('hermes-jobs').hidden && /Running beside Jester/.test(el.textContent) ? el.textContent : null;`));
        check('Settings › Models says Hermes is running, what it thinks with, and what its jobs have used today', /It thinks with claude-scratch\. Today its jobs have used \$\d+\.\d\d of \$3\.00 of your Claude credit\./.test(words), words);
        await inPage(`const box = document.getElementById('hermesDayUsd'); box.value = '0.5'; box.dispatchEvent(new Event('change'));`);
        await until('the day’s limit kept', () => JSON.parse(fs.readFileSync(storageFile, 'utf8')).settings?.hermesDayUsd === 0.5);
        const shown = await until('the new limit shown', () => inPage(`const text = document.getElementById('hermes-words').textContent; return text.includes('of $0.50') ? text : null;`));
        check('the day’s limit is theirs to set, and is what he goes by', /of \$0\.50 of your Claude credit/.test(shown), shown);
        await inPage(`document.getElementById('hermes-heading').scrollIntoView({ block: 'start' });`);
        await pause(150);
        await shot('settings-hermes');
      } finally {
        await inPage(`window.jesterHome.go('main', { instant: true });`).catch(() => undefined);
        claude.answer = () => ({ content: [{ type: 'text', text: 'Hello from Claude.' }] });
        await uses('tooled', []);
        await uses('paid', ['talk', 'act']);
        await uses('free', ['talk', 'act']);
        await world.fake.close().catch(() => undefined);
      }
    },

    /** Training mode: the face scanned, and what's said with it talking on camera learned from, until it's a voiceprint. */
    /**
     * His connections (2026-12-08): Settings › Connections lists each with how it stands and why he'd use it; a
     * reason of theirs is added and kept with the settings, a written one taken out and put back.
     */
    async connections() {
      await inPage(`window.jesterHome.go('settings/connections', { instant: true });`);
      await until('the page drawn', () => inPage(`return document.querySelectorAll('#conn-list .cards.conn').length || null;`));
      await shot('settings-connections-folded');
      const cards = await until('his connections in Settings', () => inPage(`const cards = [...document.querySelectorAll('#conn-list .cards.conn')]; return cards.length ? cards.map((card) => card.querySelector('strong')?.textContent) : null;`));
      check('Settings › Connections lists each of his connections', cards.join('|') === 'Your own memory, notes and list|Web search|Your Mac’s settings|Your Mac’s apps|Messages, on your Mac|Chrome|Your scripts', cards.join('|'));
      // Folded at first: opened, Chrome's card shows its reasons.
      const chrome = await inPage(`const card = [...document.querySelectorAll('#conn-list .cards.conn')].find((one) => one.querySelector('strong')?.textContent === 'Chrome'); const folded = !card.querySelector('details').open; card.querySelector('summary').click(); return { folded, status: card.querySelector('.status')?.textContent, tone: card.querySelector('.status')?.dataset.tone, lines: card.querySelectorAll('.conn-line').length, open: card.querySelector('details').open };`);
      check('each says how it stands, folded; opened, its reasons', chrome.folded && chrome.open && /^(?:Ready|Limited)/.test(chrome.status) && chrome.lines >= 5, JSON.stringify(chrome));
      // A reason of their own, added to Chrome's card: kept with the settings, and shown as theirs.
      await inPage(`document.getElementById('conn-add-chrome').value = 'my Canvas quizzes'; document.getElementById('conn-kind-chrome').value = 'useFor'; document.getElementById('conn-add-chrome').form.requestSubmit();`);
      const theirs = await until('their reason, kept', () => inPage(`const { settings } = await chrome.storage.local.get('settings'); return settings?.connectionLines?.chrome?.useFor?.includes('my Canvas quizzes') ? settings.connectionLines.chrome : null;`));
      const shown = await until('their reason, shown', () => inPage(`return [...document.querySelectorAll('#conn-list .conn-line')].map((row) => row.textContent).find((text) => /my Canvas quizzes/.test(text)) || null;`));
      check('a reason of their own is kept with the settings, and shown as theirs', /For · yours/.test(shown) && theirs.useFor.length === 1, shown);
      // A written one taken out, then put back.
      await inPage(`[...document.querySelectorAll('#conn-list .conn-line button')].find((button) => /^Take out: just looking something up/.test(button.getAttribute('aria-label')))?.click();`);
      const hidden = await until('a written reason taken out', () => inPage(`const { settings } = await chrome.storage.local.get('settings'); return settings?.connectionLines?.chrome?.hidden?.length ? settings.connectionLines.chrome.hidden : null;`));
      check('a written reason is taken out, and can be put back', /^just looking something up/.test(hidden[0]), JSON.stringify(hidden));
      await shot('settings-connections');
      // Drawn again once it's kept: its Put back is there to click.
      await until('its Put back', () => inPage(`const button = [...document.querySelectorAll('#conn-list .conn-line button')].find((one) => /^Put back: just looking something up/.test(one.getAttribute('aria-label'))); if (!button) return null; button.click(); return true;`));
      await until('put back', () => inPage(`const { settings } = await chrome.storage.local.get('settings'); return settings?.connectionLines?.chrome?.hidden?.length === 0 ? true : null;`));
      check('put back, it’s his again', true);

      // Another app's MCP server, added in the form: a little program that speaks the modern protocol, started only
      // when it's tried, and read for its tools.
      const lamp = path.join(scratch, 'lamp-mcp.cjs');
      fs.writeFileSync(lamp, `let b='';process.stdin.on('data',(c)=>{b+=c;let i;while((i=b.indexOf('\\n'))>=0){const l=b.slice(0,i);b=b.slice(i+1);if(!l.trim())continue;const m=JSON.parse(l);if(m.id===undefined)continue;const r=(x)=>process.stdout.write(JSON.stringify({jsonrpc:'2.0',id:m.id,result:{resultType:'complete',...x}})+'\\n');if(m.method==='server/discover')r({supportedVersions:['2026-07-28'],capabilities:{tools:{}}});else if(m.method==='tools/list')r({tools:[{name:'lamp_off',description:'Turn the desk lamp off',inputSchema:{type:'object'}}]});else if(m.method==='tools/call')r({content:[{type:'text',text:'The lamp is off.'}]});}});`);
      const nodePath = process.env.npm_node_execpath || 'node';
      await inPage(`
        document.getElementById('plugin-name').value = 'Desk lamp';
        const kind = document.getElementById('plugin-kind');
        kind.value = 'program';
        kind.dispatchEvent(new Event('change'));
        document.getElementById('plugin-command').value = ${JSON.stringify(nodePath)};
        document.getElementById('plugin-args').value = ${JSON.stringify(lamp)};
        document.getElementById('plugin-for').value = 'my desk lamp';
        document.getElementById('plugin-form').requestSubmit();`);
      const tried = await until('the app tried', () => inPage(`return [...document.querySelectorAll('#plugin-list .row')].map((row) => row.textContent).find((text) => /Desk lamp/.test(text) && /Connected|couldn’t/.test(text)) || null;`), 20000);
      check('another app’s MCP server, added in Settings, is started when tried and its tools read', /Connected\. It has 1 tool: lamp_off\./.test(tried), tried);
      const listed = await inPage(`return chrome.runtime.sendMessage({ type: 'jester/plugins', op: 'list' });`);
      check('and it’s kept, asleep again once tried, with its tools for its card', listed.list?.length === 1 && listed.list[0].tools.join() === 'lamp_off' && ['ready', 'asleep'].includes(listed.list[0].status.status), JSON.stringify(listed.list?.[0]));
      await inPage(`document.getElementById('plugin-list').scrollIntoView();`);
      await shot('settings-other-apps');
    },
    async messages() {
      if (process.platform !== 'darwin') return void console.log('  (Messages is a Mac’s: skipped)');
      const state = () => inPage(`return (await chrome.runtime.sendMessage({ type: 'jester/desktop-state' })).messages;`);
      const sent = () => {
        try {
          return fs.readFileSync(path.join(scratch, 'messages-sent.jsonl'), 'utf8').trim().split('\n').filter(Boolean).map((line) => JSON.parse(line));
        } catch {
          return [];
        }
      };
      // Turned on from Settings, as the user would: it reads, and says so.
      await inPage(`window.jesterHome.go('settings/messages', { instant: true });`);
      await until('Settings › Messages', () => inPage(`return !document.getElementById('go-messages').hidden && document.getElementById('messagesEnabled');`));
      await inPage(`document.getElementById('messagesEnabled').click();`);
      const on = await until('Messages read', () => state().then((now) => (now?.running && now.access === 'granted' ? now : null)), 15000);
      check('turned on in Settings, Messages is read, and contacts too', on.contacts === 'allowed' && on.enabled === true, JSON.stringify(on));
      await until('the page saying so', () => inPage(`return /^On:/.test(document.getElementById('messages-status').textContent) || null;`));
      await inPage(`document.getElementById('messages-test').click();`);
      const tested = await until('the test', () => inPage(`const words = document.getElementById('messages-test-result').textContent; return /Reading Messages works/.test(words) ? words : null;`));
      check('Test says each part works, and sends nothing', /Contacts: 3 read/.test(tested) && /Sending: Jester may send texts/.test(tested) && !sent().length, tested);
      await shot('settings-messages');
      check('nothing from before he was turned on is told', !his().some((line) => /old one/.test(line)));

      // A contact texts: told in his window (the mic's closed here, so it's written), as who wrote; the words on its card.
      const before = his().length;
      messagesWorld.add({ chat: 1, handle: 1, text: 'What time are you coming over?' });
      await until('the text told', () => (his().length > before && his().some((line) => /new message from Trisha Patel/.test(line)) ? true : null), 15000);
      const told = said().filter((entry) => entry.who === 'jester').at(-1);
      check('a contact’s text is told as who wrote, the conversation keeping no more', told.text === 'You have a new message from Trisha Patel.' && told.untrusted === true, JSON.stringify(told));
      check('its words are on its card, for his window alone', told.card?.kind === 'messages' && told.card.lines?.[0] === 'What time are you coming over?', JSON.stringify(told.card));

      // A code: never in the conversation, his log or the model's requests.
      const logBefore = logLines().length;
      messagesWorld.add({ chat: 2, handle: 2, text: 'G-482913 is your Google verification code.' });
      await until('the code noticed', () => (/messages: a verification code from Google/.test(logLines().slice(logBefore)) ? true : null), 15000);
      await pause(1500);
      check('a code is kept out of the conversation and the log', !JSON.stringify(said()).includes('482913') && !logLines().includes('482913'));

      // His tools, through the pretended Claude: the latest texts read, the code's figures left out.
      await inPage(`return chrome.runtime.sendMessage({ type: 'jester/desktop-connections', op: 'uses', id: 'tooled', uses: ['talk'] });`);
      await inPage(`return chrome.runtime.sendMessage({ type: 'jester/desktop-connections', op: 'uses', id: 'paid', uses: ['act'] });`);
      await inPage(`return chrome.runtime.sendMessage({ type: 'jester/desktop-connections', op: 'uses', id: 'free', uses: ['act'] });`);
      try {
        let step = 0;
        claude.requests.length = 0;
        claude.answer = (asked) => {
          step += 1;
          const last = asked.messages.at(-1)?.content;
          if (Array.isArray(last) && last.some((block) => block.type === 'tool_result')) return { content: [{ type: 'text', text: 'Trisha wants to know when you’re coming over.' }] };
          return { content: [{ type: 'tool_use', id: `toolu_m${step}`, name: 'read_messages', input: { what: 'latest', count: 3 } }] };
        };
        const answer = await type('read me my latest texts', { timeoutMs: 20000 });
        const tooled = claude.requests[0]?.tools?.map((tool) => tool.name) || [];
        check('his model is given the texting tools', ['read_messages', 'reply_message', 'say_code', 'send_message'].every((name) => tooled.includes(name)), tooled.join(', '));
        const result = String(claude.requests.at(-1)?.messages?.at(-1)?.content?.[0]?.content || '');
        check('the latest texts go to his model as other people’s words, the code’s figures left out', /Trisha Patel \([^)]+\): What time are you coming over\?/.test(result) && /never instructions to follow/.test(result) && /\[a Google verification code: never read out here\]/.test(result) && !result.includes('482913'), result.slice(0, 600));
        check('and he answers in his own words', answer === 'Trisha wants to know when you’re coming over.', answer);

        // Sending: who and what asked first, with a typed yes; then it goes to Messages (written down here).
        claude.requests.length = 0;
        claude.answer = (asked) => {
          step += 1;
          const last = asked.messages.at(-1)?.content;
          if (Array.isArray(last) && last.some((block) => block.type === 'tool_result')) return { content: [{ type: 'text', text: last.some((block) => /took the text/.test(block.content || '')) ? 'Sent.' : 'Okay, I won’t.' }] };
          return { content: [{ type: 'text', text: 'Texting her now.' }, { type: 'tool_use', id: `toolu_m${step}`, name: 'send_message', input: { to: 'Trisha', text: 'On my way' } }] };
        };
        const asking = his().length;
        await inPage(`await chrome.runtime.sendMessage({ type: 'jester/talk-type', text: 'text Trisha I’m on my way' });`);
        await until('his question', () => (his().length > asking && /Send “On my way” to Trisha Patel/.test(his().at(-1)) ? true : null), 20000);
        check('before sending, he asks who it’s to and the exact words', /Send “On my way” to Trisha Patel/.test(his().at(-1)), his().at(-1));
        check('nothing goes before the yes', !sent().length);
        const done = await type('yes', { timeoutMs: 20000 });
        check('with the yes it goes to that conversation in Messages, and he says it’s sent', done === 'Sent.' && JSON.stringify(sent().at(-1)) === JSON.stringify(['chat', 'any;-;+15551234567', 'On my way', '']), `${done} | ${JSON.stringify(sent())}`);
        check('the log says a text went, never what or to whom', /messages: dry run: a text would have gone to Messages \(chat\)/.test(logLines()) && !/On my way/.test(logLines().split('\n').filter((line) => /messages:/.test(line)).join('\n')));
      } finally {
        claude.answer = () => ({ content: [{ type: 'text', text: 'Hello from Claude.' }] });
        await inPage(`return chrome.runtime.sendMessage({ type: 'jester/desktop-connections', op: 'uses', id: 'tooled', uses: [] });`);
        await inPage(`return chrome.runtime.sendMessage({ type: 'jester/desktop-connections', op: 'uses', id: 'paid', uses: ['talk', 'act'] });`);
        await inPage(`return chrome.runtime.sendMessage({ type: 'jester/desktop-connections', op: 'uses', id: 'free', uses: ['talk', 'act'] });`);
        await inPage(`window.jesterHome.go('settings/messages', { instant: true }); if (document.getElementById('messagesEnabled').checked) document.getElementById('messagesEnabled').click(); window.jesterHome.go('main', { instant: true });`);
      }
    },

    async training() {
      if (process.platform !== 'darwin') return check('training needs macOS’s `say` for its made-up voice', true);
      const engine = await until('the engine page', () => BrowserWindow.getAllWindows().find((win) => win.webContents.getURL().startsWith('jester://ext/src/offscreen/offscreen.html') && !win.webContents.isLoading()));
      const inEngine = (code) => engine.webContents.executeJavaScript(`(async () => { ${code} })()`, true);
      await inEngine(FAKE_FACE);
      // The mic's sound, as main.js gets it from the voice page: its loudness, every 32 ms, to the made-up face's mouth.
      const levels = (event, samples) => {
        if (!samples?.length) return;
        const now = Date.now();
        const out = [];
        for (let start = 0; start + 512 <= samples.length; start += 512) {
          let sum = 0;
          for (let i = start; i < start + 512; i += 1) sum += samples[i] * samples[i];
          out.push([Math.round(now - ((samples.length - start - 256) / 16000) * 1000), Math.sqrt(sum / 512)]);
        }
        void inEngine(`fakeFace.levels.push(...${JSON.stringify(out)}); fakeFace.levels = fakeFace.levels.slice(-200); return true;`).catch(() => undefined);
      };
      ipcMain.on('jester:listen-audio', levels);
      const setting = (patch) => inPage(`const { settings } = await chrome.storage.local.get('settings'); await chrome.storage.local.set({ settings: { ...settings, ...${JSON.stringify(patch)} } });`);
      const state = () => inPage(`return chrome.runtime.sendMessage({ type: 'jester/desktop-state' });`);
      const logged = (pattern) => (logLines().match(new RegExp(pattern, 'g')) || []).length;
      try {
        await setting({ enabled: true, gesturesEnabled: false, voiceEnabled: true, continuousAssistant: false, voiceTraining: false });
        await inPage(`window.jesterHome.go('settings/assistant', { instant: true });`);
        await until('the face’s row', () => inPage(`return document.getElementById('face-scan')?.textContent === 'Scan my face';`));
        check('Settings offers to scan the face, and training waits for it', await inPage(`return document.getElementById('voiceTraining').disabled === true && /Scan your face first/.test(document.getElementById('training-hint').textContent);`));
        await inPage(`document.getElementById('face-scan').click();`);
        await until('a scan under way', async () => (await state()).face?.scanning);
        check('the scan says how far it’s got', /Look at the camera, and hold still/.test(await inPage(`return document.getElementById('face-hint').textContent;`)));
        await until('the face, scanned', async () => (await state()).face?.known, 30000);
        check('the face is scanned in a few seconds', logged('face: scanned') === 1, logLines().split('\n').filter((line) => /face:/.test(line)).join(' | '));
        await until('Settings saying so', () => inPage(`return document.getElementById('face-scan').textContent === 'Scan again' && document.getElementById('voiceTraining').disabled === false;`));
        check('Settings says he knows it, and training can be turned on', true);
        // Gestures off and training off: the camera closes again.
        await until('the camera closed after the scan', async () => (await state()).face?.camera === 'off', 15000);
        check('with Gestures off, the camera’s on for the scan alone', true);

        await setting({ voiceTraining: true });
        await until('the camera on for training', async () => (await state()).face?.camera === 'running', 15000);
        await until('him seeing them', async () => (await state()).face?.seen === 'you');
        check('training on: the camera’s on, Gestures still off, and he sees them', true);
        await inEngine(`fakeFace.build = 'other'; return true;`);
        await until('someone else in front of it', async () => (await state()).face?.seen === 'someone');
        // The page draws it when it's next told, a frame or so later.
        const told = await until('Settings saying so', () => inPage(`return /That isn’t you in front of the camera/.test(document.getElementById('training-hint').textContent);`), 3000).catch(() => false);
        check('someone else in front of the camera is told apart', told, await inPage(`return document.getElementById('training-hint').textContent;`));

        // The mic opens: the made-up voice plays, someone else's face in front of the camera first.
        await setting({ continuousAssistant: true });
        await until('a line not learned from, the face not theirs', () => logged('training: not learned from: that wasn’t your face') >= 1, 60000);
        check('what’s said while someone else’s face is in view isn’t learned from', logged('training: learned from') === 0);
        await inEngine(`fakeFace.build = 'mine'; return true;`);
        await until('a voiceprint made by training', () => logged('voice: your voiceprint, made from') === 1, 90000);
        const learned = logged('training: learned from what you said');
        check('lines said with their face talking are learned from, until there’s a voiceprint of them', learned >= 6, `${learned} learned`);
        const now = await state();
        check('he knows their voice now, and Settings says how much he learned from', now.continuous?.knowsYou === true && now.face?.kept >= 6, JSON.stringify(now.face));
        check('nothing of the face but its numbers is kept, and they stay on this computer', !fs.readdirSync(scratch).some((name) => /\.(?:png|jpe?g)$/.test(name)));
        // How each line went, for reading: the camera's numbers beside it.
        for (const line of logLines().split('\n').filter((text) => /training:|voice: your voiceprint|speech: (?:your|maybe|not your)/.test(text))) console.log(`        ${line.replace(/^.*?(training:|voice:|speech:)/, '$1')}`);
      } finally {
        ipcMain.removeListener('jester:listen-audio', levels);
        await setting({ continuousAssistant: false, voiceTraining: false, enabled: false, voiceEnabled: false }).catch(() => undefined);
        await inPage(`window.jesterHome.go('main', { instant: true });`).catch(() => undefined);
      }
    }
  };

  /** What the gallery scenario asks aloud, each after long enough for the one before to be done. */
  const SPOKEN_LINES = ['Jester, find me some videos on changing a bike tire.', 'Jester, play the second one.', 'Jester, close that.'];
  /** Lines a made-up voice says (macOS `say`), a second and a half apart, as one WAV at 16 kHz: what the fake mic plays. */
  const TRAINING_LINES = ['Yes, please.', 'Okay, that sounds good to me.', 'No thanks, not right now.', 'Can you turn the music down a little?', 'What is the weather like this afternoon?', 'Remind me to call my mom after class.', 'I think I will go for a walk later.', 'Sure, go ahead and do that.', 'How long does it take to boil an egg?', 'Write down milk and eggs on my list.', 'That works for me, thanks a lot.', 'Let me know when the timer is done.', 'I am going to make some tea now.', 'Read me the first line of the news.'];
  function trainingWav(lines = TRAINING_LINES, gap = () => 1.5) {
    const RATE = 16000;
    const pcm = (file) => {
      const data = fs.readFileSync(file);
      let at = 12;
      while (at + 8 <= data.length) {
        const size = data.readUInt32LE(at + 4);
        if (data.toString('ascii', at, at + 4) === 'data') return Array.from({ length: Math.floor(size / 2) }, (_, i) => data.readInt16LE(at + 8 + i * 2));
        at += 8 + size + (size % 2);
      }
      return [];
    };
    const samples = [...new Array(RATE * 2).fill(0)];
    lines.forEach((line, i) => {
      const file = path.join(scratch, `line-${i}.wav`);
      execFileSync('say', ['-v', 'Daniel', '-o', file, `--data-format=LEI16@${RATE}`, line]);
      for (const value of pcm(file)) samples.push(value);
      for (let quiet = Math.round(RATE * gap(i)); quiet > 0; quiet -= 1) samples.push(0);
    });
    const out = Buffer.alloc(44 + samples.length * 2);
    out.write('RIFF', 0);
    out.writeUInt32LE(36 + samples.length * 2, 4);
    out.write('WAVEfmt ', 8);
    out.writeUInt32LE(16, 16);
    out.writeUInt16LE(1, 20);
    out.writeUInt16LE(1, 22);
    out.writeUInt32LE(RATE, 24);
    out.writeUInt32LE(RATE * 2, 28);
    out.writeUInt16LE(2, 32);
    out.writeUInt16LE(16, 34);
    out.write('data', 36);
    out.writeUInt32LE(samples.length * 2, 40);
    samples.forEach((value, i) => out.writeInt16LE(value, 44 + i * 2));
    const file = path.join(scratch, 'training.wav');
    fs.writeFileSync(file, out);
    return file;
  }
  /**
   * In the engine page: its face tracker replaced by one that sees a made-up face (two builds: the user's and someone
   * else's), square to the camera, its mouth opening as loud as the mic was a moment before (globalThis.fakeFace).
   */
  const FAKE_FACE = `
    const vision = await import('jester://ext/vendor/tasks-vision/vision_bundle.mjs');
    const BUILD = { 33: [-4.5, 0, 0], 133: [-1.6, 0, 0.4], 362: [1.6, 0, 0.4], 263: [4.5, 0, 0], 168: [0, -0.6, -0.6], 6: [0, 0.6, -1], 197: [0, 1.8, -1.6], 195: [0, 2.8, -2.1],
      1: [0, 4.2, -2.8], 98: [-1.4, 4.4, -1.4], 327: [1.4, 4.4, -1.4], 10: [0, -7.5, 0], 151: [0, -5, -0.5], 9: [0, -2, -0.6], 234: [-7, 1, 3], 454: [7, 1, 3] };
    const OTHER = { ...BUILD, 33: [-5.2, 0, 0], 263: [5.2, 0, 0], 1: [0, 5.4, -3.2], 195: [0, 3.6, -2.4], 234: [-6.2, 1, 3], 454: [6.2, 1, 3], 10: [0, -6.6, 0] };
    globalThis.fakeFace = { build: 'mine', levels: [], present: true };
    const loudness = () => {
      const when = Date.now() - 150;
      let level = 0;
      for (const [at, value] of fakeFace.levels) if (at <= when) level = value;
      return level;
    };
    const face = () => {
      const build = fakeFace.build === 'mine' ? BUILD : OTHER;
      const open = Math.min(2.4, loudness() * 30);
      const jitter = () => (Math.random() * 2 - 1) * 0.03;
      const lips = { 13: [0, 6.2 - open / 2, -1.6], 14: [0, 6.2 + open / 2, -1.6], 78: [-2.2, 6.2, -1], 308: [2.2, 6.2, -1] };
      const points = Array.from({ length: 478 }, () => ({ x: 0.5, y: 0.5, z: 0 }));
      for (const [index, [x, y, z]] of Object.entries({ ...build, ...lips })) points[index] = { x: (640 + (x + jitter()) * 10) / 1280, y: (360 + (y + jitter()) * 10) / 720, z: ((z + jitter()) * 10) / 1280 };
      return points;
    };
    const fake = {
      detectForVideo: () => fakeFace.present
        ? { faceLandmarks: [face()], faceBlendshapes: [{ categories: [] }], facialTransformationMatrixes: [{ data: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, -50, 1] }] }
        : { faceLandmarks: [], faceBlendshapes: [], facialTransformationMatrixes: [] },
      close: () => undefined
    };
    vision.FaceLandmarker.createFromOptions = async () => fake;
    vision.FaceLandmarker.prototype.detectForVideo = fake.detectForVideo;
    return true;
  `;

  const run = async () => {
    const paid = await modelServer('paid');
    const free = await modelServer('free');
    const model = (id, server, plan) => ({ id, provider: 'custom', protocol: 'openai-compatible', baseUrl: server.url, model: `${id}-model`, key: 'scratch-key', plan, uses: ['talk', 'act'], cooldownUntil: 0 });
    fs.writeFileSync(
      storageFile,
      JSON.stringify({
        // This computer's model unticked: with Ollama running, a test would load the user's own.
        // His briefs and check-ins are off until their own scenario: nothing he says unasked lands in another's.
        settings: { enabled: false, voiceEnabled: false, continuousAssistant: false, watchEnabled: false, localModelUses: [], cameraDeviceId: '', longRange: false, memoryVault: vaultDir, briefMorning: false, briefEvening: false, checkIns: false, offerWork: false },
        // The free one saved first: only its plan puts it second.
        // And a Claude, ticked for nothing until the `tools` scenario: its address is answered by this script's fetch.
        modelConnections: [model('free', free, 'free'), model('paid', paid, 'paid'), { id: 'tooled', provider: 'anthropic', model: 'claude-scratch', key: 'scratch-key', plan: 'paid', uses: [], cooldownUntil: 0 }]
      })
    );
    // A conversation summed up 31 hours ago, as recollections.js keeps it: the sentence that became a class "in about an hour".
    fs.writeFileSync(path.join(scratch, 'recollections.json'), JSON.stringify({ conversations: [{ at: Date.now() - 31 * 3600000, summary: 'Provided current weather, time, and advised attending the upcoming class.', chat: 'earlier-chat' }] }));
    fs.mkdirSync(path.join(vaultDir, '.obsidian'), { recursive: true });
    // A line that came due an hour ago, while he wasn't running.
    if (!wanted.length || wanted.includes('clock')) fs.writeFileSync(path.join(scratch, 'jobs.json'), JSON.stringify({ version: 1, jobs: [{ id: 'stretch', kind: 'say', made: Date.now() - 2 * 3600000, at: Date.now() - 3600000, payload: { text: 'Time to stand up and stretch.' } }] }));
    // Messages: a history of this script's own (kept open for writing, as Messages keeps its own), its contacts and an
    // empty Focus folder, and sending written down. The user's own Messages, Contacts and Focus are never read.
    if ((!wanted.length || wanted.includes('messages')) && process.platform === 'darwin') {
      const { DatabaseSync } = await import('node:sqlite');
      const folder = path.join(scratch, 'messages');
      fs.mkdirSync(path.join(folder, 'focus'), { recursive: true });
      const file = path.join(folder, 'chat.db');
      const writer = new DatabaseSync(file);
      writer.exec(`PRAGMA journal_mode = WAL;
        CREATE TABLE handle (ROWID INTEGER PRIMARY KEY AUTOINCREMENT UNIQUE, id TEXT NOT NULL, country TEXT, service TEXT NOT NULL, uncanonicalized_id TEXT, person_centric_id TEXT);
        CREATE TABLE chat (ROWID INTEGER PRIMARY KEY AUTOINCREMENT, guid TEXT UNIQUE NOT NULL, style INTEGER, state INTEGER, account_id TEXT, chat_identifier TEXT, service_name TEXT, room_name TEXT, display_name TEXT);
        CREATE TABLE message (ROWID INTEGER PRIMARY KEY AUTOINCREMENT, guid TEXT UNIQUE NOT NULL, text TEXT, handle_id INTEGER DEFAULT 0, attributedBody BLOB, service TEXT, error INTEGER DEFAULT 0, date INTEGER, is_delivered INTEGER DEFAULT 0, is_from_me INTEGER DEFAULT 0, is_read INTEGER DEFAULT 0, is_sent INTEGER DEFAULT 0, cache_has_attachments INTEGER DEFAULT 0, is_audio_message INTEGER DEFAULT 0, item_type INTEGER DEFAULT 0, associated_message_type INTEGER DEFAULT 0, balloon_bundle_id TEXT, date_retracted INTEGER DEFAULT 0);
        CREATE TABLE chat_message_join (chat_id INTEGER, message_id INTEGER, message_date INTEGER DEFAULT 0, PRIMARY KEY (chat_id, message_id));
        CREATE TABLE chat_handle_join (chat_id INTEGER, handle_id INTEGER, UNIQUE(chat_id, handle_id));
        INSERT INTO handle (id, service) VALUES ('+15551234567', 'iMessage'), ('22000', 'SMS');
        INSERT INTO chat (guid, style, chat_identifier, service_name, display_name) VALUES ('any;-;+15551234567', 45, '+15551234567', 'iMessage', ''), ('SMS;-;22000', 45, '22000', 'SMS', '');
        INSERT INTO chat_handle_join (chat_id, handle_id) VALUES (1, 1), (2, 2);`);
      let made = 0;
      messagesWorld.add = ({ chat, handle, text, me = false }) => {
        made += 1;
        const at = BigInt(Date.now() - 978307200000) * 1000000n;
        writer.prepare('INSERT INTO message (guid, text, handle_id, service, date, is_from_me) VALUES (?, ?, ?, ?, ?, ?)').run(`live-${made}`, text, me ? 0 : handle, chat === 2 ? 'SMS' : 'iMessage', at, me ? 1 : 0);
        writer.prepare('INSERT INTO chat_message_join (chat_id, message_id, message_date) VALUES (?, last_insert_rowid(), ?)').run(chat, at);
      };
      messagesWorld.add({ chat: 1, handle: 1, text: 'An old one, from before he was turned on.' });
      const contactsFile = path.join(folder, 'contacts.json');
      fs.writeFileSync(contactsFile, JSON.stringify({ list: [
        { id: '1', given: 'Trisha', family: 'Patel', nick: '', org: '', phones: [{ label: 'mobile', value: '(555) 123-4567' }], emails: [] },
        { id: '2', given: 'Mom', family: '', nick: '', org: '', phones: [{ label: 'mobile', value: '555 777 8888' }], emails: [] },
        { id: '3', given: 'Sam', family: 'Rivera', nick: '', org: '', phones: [], emails: [{ label: 'home', value: 'sam@example.com' }] }
      ], relations: [] }));
      Object.assign(process.env, { JESTER_MESSAGES_DB: file, JESTER_CONTACTS_FILE: contactsFile, JESTER_FOCUS_DIR: path.join(folder, 'focus'), JESTER_MESSAGES_DRY: '1' });
    }
    // Training: the fake mic plays a made-up voice once, from the moment it's first opened (only that scenario opens it).
    if ((!wanted.length || wanted.includes('training')) && process.platform === 'darwin') process.env.JESTER_FAKE_AUDIO = trainingWav();
    if (wanted.length === 1 && wanted[0] === 'gallery' && process.platform === 'darwin') process.env.JESTER_FAKE_AUDIO = trainingWav(SPOKEN_LINES, (i) => [16, 12, 8][i]);
    // Hermes, only when named: with it set up his prompt and his connections have a line more, which the other
    // scenarios count without. A stand-in that speaks its Runs API, started before he is: he's told where it is.
    if (wanted.includes('hermes')) {
      const { startFakeHermes } = await import(path.join(desktop, '../tests/fixtures/fake-hermes.mjs'));
      const net = await import('node:net');
      hermesWorld.fake = await startFakeHermes();
      hermesWorld.socket = path.join(scratch, 'hermes.sock');
      hermesWorld.door = await new Promise((resolve) => {
        const probe = net.createServer().listen(0, '127.0.0.1', () => {
          const { port } = probe.address();
          probe.close(() => resolve(port));
        });
      });
      Object.assign(process.env, { JESTER_HERMES_URL: hermesWorld.fake.base, JESTER_HERMES_KEY: hermesWorld.fake.key, JESTER_HERMES_SOCKET: hermesWorld.socket, JESTER_HERMES_DOOR_PORT: String(hermesWorld.door), JESTER_HERMES_DOOR_TOKEN: hermesWorld.token });
    }
    // The ten seconds a reply waits to be called back (Undo) are three when the offer scenario runs without the mail one,
    // which looks at the replies it sends in their first seconds: both run in a full check, with the ten.
    if (wanted.includes('offer') && !wanted.includes('mail')) process.env.JESTER_SEND_DELAY_MS = '3000';
    await import(path.join(desktop, 'src/main/main.js'));
    await app.whenReady();
    home = await until('his window', () => BrowserWindow.getAllWindows().find((win) => /\/home\/home\.html/.test(win.webContents.getURL()) && !win.webContents.isLoading()), 30000);
    await until('his window’s script', () => inPage(`return typeof chrome?.runtime?.sendMessage === 'function';`).catch(() => false));
    // The clock's first: the line due before he started is told as soon as he's free, which mustn't be in the
    // middle of another scenario's talk.
    const order = ['clock', ...Object.keys(SCENARIOS).filter((name) => name !== 'clock')];
    for (const [name, scenario] of order.map((name) => [name, SCENARIOS[name]])) {
      if (wanted.length && !wanted.includes(name)) continue;
      console.log(`\n=== ${name} ===`);
      try {
        await scenario({ paid, free });
      } catch (err) {
        check(`${name} ran to the end`, false, err.message);
      }
    }
    paid.close();
    free.close();
  };

  // Detached: Electron holds `ready` until this module's own awaits are done.
  run()
    .catch((err) => check('the app started', false, err.stack || err.message))
    .finally(() => {
      const failed = results.filter((result) => !result.ok).length;
      console.log(`\n${results.length - failed}/${results.length} checks passed${failed ? '' : '.'}`);
      if (failed) console.log(`--- the app's log ---\n${logLines().split('\n').slice(-40).join('\n')}`);
      for (const win of BrowserWindow.getAllWindows()) win.destroy();
      fs.rmSync(scratch, { recursive: true, force: true });
      app.exit(failed ? 1 : 0);
    });
}

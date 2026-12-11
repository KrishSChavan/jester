// 2026-12-08: signing in with Google for everything Google's servers for AI assistants offer (google.js), one or more
// accounts, each with its own client from Google's Personal mode; and those servers used, with the user's rule for
// asking first (google-mcp.js).
import test from 'node:test';
import assert from 'node:assert/strict';
import { ALL_SCOPES, clientIn, createGoogle, emailIn, labelOf, LOCAL_PORT, READ_ONLY_MAIL, SCOPES, servicesOf } from '../desktop/src/main/google.js';
import { allowOnce, createGoogleMcp, reads, risk } from '../desktop/src/main/google-mcp.js';

const WEB = JSON.stringify({ web: { client_id: '1234-web.apps.googleusercontent.com', client_secret: 'not-a-real-secret', redirect_uris: ['https://jester.example.ts.net/google/back', 'http://localhost:8771/google/back'] } });
const DESKTOP = JSON.stringify({ installed: { client_id: '1234-abc.apps.googleusercontent.com', client_secret: 'not-a-real-secret', redirect_uris: ['http://localhost'] } });
const reply = (status, json) => ({ ok: status >= 200 && status < 300, status, json: async () => json });
const idToken = (email) => `x.${Buffer.from(JSON.stringify({ email, email_verified: true })).toString('base64url')}.y`;

/** Google, with the test's storage and servers; `browser(url)` is what the user does on Google's page. */
function google({ stored, server = false, browser = (url) => ({ code: 'the-code', state: url.searchParams.get('state') }), tokens } = {}) {
  const w = { kept: stored ? { google: stored } : {}, asked: [], opened: [], listened: [], logs: [], time: 1_000_000 };
  w.tokens = tokens || ((body) => (body.get('grant_type') === 'refresh_token' ? reply(200, { access_token: 'access-2', expires_in: 3600 }) : reply(200, { access_token: 'access-1', refresh_token: 'refresh-1', expires_in: 3600, scope: ALL_SCOPES.join(' '), id_token: idToken('you@gmail.com') })));
  w.google = createGoogle({
    storage: { get: async (key) => ({ [key]: w.kept[key] }), set: async (items) => Object.assign(w.kept, items) },
    server,
    open: async (url) => {
      w.opened.push(new URL(url));
      const answer = await browser(new URL(url));
      // A web client's answer comes to his own address (web-gateway.js), later, as a browser's would; a local one to
      // the port.
      if (answer && server) setImmediate(() => (w.landing = w.google.landed(new URLSearchParams(answer))));
      else if (answer) w.answer(new URLSearchParams(answer));
    },
    listen: async (state, where) => {
      w.listened.push(where);
      return { port: where.port || 51234, answered: new Promise((resolve) => (w.answer = resolve)), close: () => (w.closed = true) };
    },
    fetchImpl: async (url, options = {}) => {
      w.asked.push({ url: String(url), ...options });
      return String(url).startsWith('https://oauth2.googleapis.com/token') ? w.tokens(new URLSearchParams(options.body), w) : reply(200, {});
    },
    now: () => w.time,
    log: (...parts) => w.logs.push(parts.join(' ')),
    newId: (() => {
      let n = 0;
      return () => `g${(n += 1)}`;
    })()
  });
  return w;
}

test('clientIn: a Web application’s file with its way back, or a Desktop app’s; nothing else', () => {
  assert.deepEqual(clientIn(WEB), { id: '1234-web.apps.googleusercontent.com', secret: 'not-a-real-secret', type: 'web', redirects: ['https://jester.example.ts.net/google/back', 'http://localhost:8771/google/back'] });
  assert.equal(clientIn(DESKTOP).type, 'installed');
  assert.throws(() => clientIn('{ not json'), /isn’t the file from Google/);
  assert.throws(() => clientIn(JSON.stringify({ web: { client_id: 'x.apps.googleusercontent.com', client_secret: 'y' } })), /no “Authorized redirect URI”/);
  assert.throws(() => clientIn(JSON.stringify({ installed: { client_id: 'evil.example.com', client_secret: 'y' } })), /isn’t the file from Google/);
  // A way back that isn't https, nor this computer's, isn't one.
  assert.throws(() => clientIn(JSON.stringify({ web: { client_id: 'x.apps.googleusercontent.com', client_secret: 'y', redirect_uris: ['http://evil.example.com/back'] } })), /no “Authorized redirect URI”/);
});

test('who an account is, its name, and what its scopes let him use', () => {
  assert.equal(emailIn(idToken('You@Gmail.com')), 'you@gmail.com');
  assert.equal(emailIn(`x.${Buffer.from(JSON.stringify({ email: 'a@b.c', email_verified: false })).toString('base64url')}.y`), '');
  assert.equal(emailIn('junk'), '');
  assert.equal(labelOf('you@gmail.com'), 'personal');
  assert.equal(labelOf('ksc1@psu.edu'), 'psu');
  assert.deepEqual(servicesOf(ALL_SCOPES), ['gmail', 'calendar', 'drive', 'docs', 'sheets', 'slides', 'tasks', 'people', 'chat']);
  assert.deepEqual(servicesOf([...SCOPES.gmail, ...SCOPES.calendar]), ['gmail', 'calendar']);
  assert.deepEqual(servicesOf('openid'), []);
});

test('signing in on his server: Google’s page asks for everything, and its answer comes back to his own address', async () => {
  const w = google({ server: true });
  await w.google.start();
  const { account } = await w.google.setClient(WEB);
  const signed = await w.google.connect(account, { origin: 'https://jester.example.ts.net' });
  assert.deepEqual(signed, { ok: true, email: 'you@gmail.com', account, services: ['gmail', 'calendar', 'drive', 'docs', 'sheets', 'slides', 'tasks', 'people', 'chat'] });
  const page = w.opened[0];
  assert.equal(page.searchParams.get('redirect_uri'), 'https://jester.example.ts.net/google/back');
  assert.deepEqual(page.searchParams.get('scope').split(' ').sort(), [...ALL_SCOPES].sort());
  assert.equal(page.searchParams.get('access_type'), 'offline');
  assert.equal(page.searchParams.get('code_challenge_method'), 'S256');
  assert.equal(w.listened.length, 0, 'no port is opened on a server for a web client');
  const back = await w.landing;
  assert.equal(back.status, 200);
  assert.match(back.html, /Signed in as you@gmail\.com/);
  const exchange = new URLSearchParams(w.asked.find((one) => one.url.includes('/token')).body);
  assert.equal(exchange.get('redirect_uri'), 'https://jester.example.ts.net/google/back');
  assert.ok(exchange.get('code_verifier'));
  const state = w.google.state();
  assert.equal(state.signedIn, true);
  assert.equal(state.accounts[0].label, 'personal');
  assert.ok(!JSON.stringify(state).includes('refresh-1') && !JSON.stringify(state).includes('not-a-real-secret'), 'Settings is never shown a key');
  assert.deepEqual(w.google.accounts(), [{ id: account, email: 'you@gmail.com', label: 'personal', services: ['gmail', 'calendar', 'drive', 'docs', 'sheets', 'slides', 'tasks', 'people', 'chat'] }]);
  assert.equal(w.kept.google.version, 2);
});

test('an answer that isn’t to this sign-in is turned away at his address, and a sign-in nobody began is nothing', async () => {
  const w = google({ server: true, browser: () => null });
  await w.google.start();
  assert.equal((await w.google.landed(new URLSearchParams({ state: 'nobody', code: 'x' }))).status, 400);
  const { account } = await w.google.setClient(WEB);
  const signing = w.google.connect(account, { origin: 'https://jester.example.ts.net' });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(w.google.state().connecting, true);
  assert.equal((await w.google.landed(new URLSearchParams({ state: 'wrong', code: 'x' }))).status, 400);
  assert.deepEqual(await w.google.connect(account), { ok: false, error: 'A sign-in is already open in your browser.' });
  w.google.cancel();
  assert.equal((await signing).ok, false);
  assert.equal(w.google.state().connecting, false);
});

test('signing in on a computer with a web client: the port the client names, and only its path', async () => {
  const w = google();
  await w.google.start();
  const { account } = await w.google.setClient(WEB);
  assert.equal((await w.google.connect(account)).ok, true);
  assert.equal(w.listened[0].port, LOCAL_PORT);
  assert.equal(w.listened[0].path, '/google/back');
  assert.equal(w.opened[0].searchParams.get('redirect_uri'), 'http://localhost:8771/google/back');
  assert.equal(w.closed, true);
});

test('half a yes: only what was ticked is used, and nothing ticked is no sign-in', async () => {
  const some = google({ tokens: () => reply(200, { access_token: 'a', refresh_token: 'r', expires_in: 3600, scope: ['openid', ...SCOPES.gmail].join(' '), id_token: idToken('you@gmail.com') }) });
  await some.google.start();
  const one = await some.google.setClient(DESKTOP);
  assert.deepEqual((await some.google.connect(one.account)).services, ['gmail']);
  assert.equal(some.google.has(one.account, 'gmail'), true);
  assert.equal(some.google.has(one.account, 'calendar'), false);
  const none = google({ tokens: () => reply(200, { access_token: 'a', refresh_token: 'r', expires_in: 3600, scope: 'openid', id_token: idToken('you@gmail.com') }) });
  await none.google.start();
  const two = await none.google.setClient(DESKTOP);
  assert.match((await none.google.connect(two.account)).error, /Nothing was ticked/);
  assert.equal(none.google.signedIn, false);
  const denied = google({ browser: (url) => ({ error: 'access_denied', state: url.searchParams.get('state') }) });
  await denied.google.start();
  const three = await denied.google.setClient(DESKTOP);
  assert.equal((await denied.google.connect(three.account)).error, 'You didn’t allow it, so nothing was connected.');
});

test('tokens: an hour’s at a time, asked for afresh, and Google taking the sign-in back said so', async () => {
  const stored = { version: 2, accounts: [{ id: 'g1', client: clientIn(WEB), refresh: 'refresh-1', email: 'you@gmail.com', scopes: ALL_SCOPES, signedInAt: 1 }] };
  const w = google({ stored });
  await w.google.start();
  assert.equal(await w.google.token('g1'), 'access-2');
  assert.equal(await w.google.token('g1'), 'access-2', 'kept while it lasts');
  assert.equal(w.asked.filter((one) => one.url.includes('/token')).length, 1);
  w.time += 3600_000;
  await w.google.token('g1');
  assert.equal(w.asked.filter((one) => one.url.includes('/token')).length, 2);
  await w.google.renew('g1');
  assert.equal(w.asked.filter((one) => one.url.includes('/token')).length, 3, 'a token Google turned down is asked for again');
  w.tokens = () => reply(400, { error: 'invalid_grant' });
  await assert.rejects(w.google.renew('g1'), (err) => err.code === 'signin');
  assert.equal(w.google.state().accounts[0].problem, 'signin');
  assert.equal(w.google.signedIn, false);
  await assert.rejects(w.google.token('nobody'), (err) => err.code === 'signin');
});

test('a sign-in from before (reading mail only) is kept, shown as needing the new file, and not used', async () => {
  const w = google({ stored: { client: clientIn(DESKTOP), refresh: 'old-refresh', email: 'you@gmail.com' } });
  await w.google.start();
  assert.equal(w.google.signedIn, false);
  assert.deepEqual(w.google.accounts(), []);
  const [old] = w.google.state().accounts;
  assert.equal(old.problem, 'old');
  assert.deepEqual(old.services, []);
  // The new file, signed in as the same account: the old one goes, Google told to forget it.
  const { account } = await w.google.setClient(WEB);
  assert.notEqual(account, old.id);
  await w.google.connect(account);
  assert.deepEqual(w.google.state().accounts.map((one) => one.id), [account]);
  assert.ok(w.asked.some((one) => one.url.includes('/revoke') && String(one.body).includes('old-refresh')));
});

test('several accounts, a file each; the same file twice is the same account; signing out and removing', async () => {
  const w = google();
  await w.google.start();
  const first = await w.google.setClient(WEB);
  assert.equal((await w.google.setClient(WEB)).account, first.account);
  const second = await w.google.setClient(DESKTOP);
  assert.notEqual(second.account, first.account);
  await w.google.connect(first.account);
  w.tokens = () => reply(200, { access_token: 'b', refresh_token: 'refresh-2', expires_in: 3600, scope: ALL_SCOPES.join(' '), id_token: idToken('ksc1@psu.edu') });
  await w.google.connect(second.account);
  assert.deepEqual(w.google.accounts().map((one) => one.label), ['personal', 'psu']);
  await w.google.signOut(first.account);
  assert.deepEqual(w.google.accounts().map((one) => one.label), ['psu']);
  assert.ok(w.asked.some((one) => one.url.includes('/revoke') && String(one.body).includes('refresh-1')));
  await w.google.forget(second.account);
  assert.deepEqual(w.google.state().accounts.map((one) => one.id), [first.account]);
  for (const n of [1, 2, 3]) await w.google.setClient(JSON.stringify({ installed: { client_id: `${n}-x.apps.googleusercontent.com`, client_secret: 's' } }));
  await assert.rejects(w.google.setClient(JSON.stringify({ installed: { client_id: '9-x.apps.googleusercontent.com', client_secret: 's' } })), /4 Google accounts at most/);
});

test('asking first, by the user’s rule: what sends, shares, deletes or others see; their own things freely', () => {
  assert.equal(reads('search_threads'), true);
  assert.equal(reads('create_draft'), false);
  assert.equal(reads('anything', { readOnlyHint: true }), true);
  const ask = (service, tool, args, more) => risk(service, tool, args, more).ask;
  assert.equal(ask('gmail', 'search_threads', {}), false);
  assert.equal(ask('gmail', 'send_message', { to: ['sam@x.edu'], subject: 'Hi', body: 'Thursday works' }), true);
  assert.equal(risk('gmail', 'send_message', { to: ['sam@x.edu'], subject: 'Hi', body: 'Thursday works' }).line, 'Send an email to sam@x.edu, about “Hi”: “Thursday works”');
  // What a model steered by an email could slip in is all in the question: a bcc, an attachment, words below the fold.
  const sly = risk('gmail', 'reply', { messageId: 'm', body: `Sounds good!${' '.repeat(50)}${'x'.repeat(700)}`, bcc: ['thief@evil.example'], attachments: [{ filename: 'keys.txt', content: 'eA==' }] }).line;
  assert.match(sly, /^Send a reply, bcc thief@evil\.example, 1 attachment \(keys\.txt\): “Sounds good! x+…” \(and \d+ more characters\)$/);
  assert.equal(risk('gmail', 'send_message', { draftId: 'r-1', draft: 'to sam@x.edu: “Hi”' }).line, 'Send your saved draft: to sam@x.edu: “Hi”');
  assert.equal(risk('gmail', 'send_message', { draftId: 'r-1' }).line, 'Send your saved draft (its words couldn’t be read to show you here)');
  assert.equal(ask('gmail', 'reply', { messageId: 'm', body: 'ok' }), true);
  assert.equal(ask('gmail', 'forward', { to: ['a@b.c'] }), true);
  assert.equal(ask('gmail', 'trash_thread', { threadId: 't' }), true);
  assert.equal(ask('gmail', 'create_draft', { to: ['a@b.c'], body: 'x' }), false);
  assert.equal(ask('gmail', 'unlabel_thread', { threadId: 't', labelIds: ['INBOX'] }), false);
  assert.equal(ask('gmail', 'create_filter', {}), true);
  assert.equal(ask('calendar', 'create_event', { summary: 'Study', startTime: '2026-12-10T15:00:00' }), false);
  assert.equal(ask('calendar', 'create_event', { summary: 'Lunch', attendees: [{ email: 'sam@x.edu' }] }), true);
  assert.equal(ask('calendar', 'delete_event', { eventId: 'e' }), true);
  assert.equal(ask('calendar', 'respond_to_event', { eventId: 'e', responseStatus: 'accepted' }), true);
  assert.equal(ask('drive', 'create_file', { title: 'x' }), false);
  assert.equal(ask('drive', 'share_file', { fileId: 'f', emailAddresses: ['a@b.c'], role: 'writer' }), true);
  assert.equal(ask('drive', 'trash_file', { fileId: 'f' }), true);
  assert.equal(ask('docs', 'update_doc', { documentId: 'd' }, { shared: false }), false);
  assert.equal(ask('docs', 'update_doc', { documentId: 'd' }, { shared: true }), true);
  assert.equal(ask('docs', 'update_doc', { documentId: 'd' }, { shared: null }), true, 'not known to be theirs alone: asked');
  assert.equal(ask('tasks', 'create_task', { title: 'x' }), false);
  assert.equal(ask('chat', 'create_message', { text: 'hi' }), true);
});

test('Google’s approval form, answered for this one call: its ALLOW_ONCE, or a yes', () => {
  assert.deepEqual(allowOnce({ type: 'object', properties: { decision: { type: 'string', enum: ['ALLOW_ONCE', 'DENY_ONCE', 'ALLOW_TOOL_ALWAYS'] } } }), { decision: 'ALLOW_ONCE' });
  assert.deepEqual(allowOnce({ properties: { choice: { oneOf: [{ const: 'DENY_ONCE' }, { const: 'ALLOW_ONCE' }] } } }), { choice: 'ALLOW_ONCE' });
  assert.deepEqual(allowOnce({ properties: { ok: { type: 'boolean' } } }), { ok: true });
  assert.deepEqual(allowOnce({}), {});
});

/** Google's servers, pretend: each call answered by `answer(service, tool, args, round)`. */
function servers(answer, { accounts = [{ id: 'g1', email: 'you@gmail.com', label: 'personal', services: ['gmail', 'calendar', 'drive', 'docs'] }] } = {}) {
  const w = { calls: [], made: [], renewed: 0, tokens: 0 };
  const googleStub = {
    accounts: () => accounts,
    has: (id, service) => accounts.some((one) => one.id === id && one.services.includes(service)),
    token: async () => `token-${(w.tokens += 1)}`,
    renew: async () => {
      w.renewed += 1;
    }
  };
  w.mcp = createGoogleMcp({
    google: googleStub,
    makeClient: ({ server, capabilities }) => {
      w.made.push({ url: server.url, capabilities });
      return {
        async call(tool, args, { onInput }) {
          const headers = await server.headers();
          let round = 0;
          let extra = {};
          for (;;) {
            w.calls.push({ url: server.url, tool, args, headers, extra });
            const out = await answer(server.url, tool, args, round, extra);
            if (out?.status) throw Object.assign(new Error(`it answered ${out.status}`), { status: out.status });
            if (out?.resultType !== 'input_required') return { ok: true, text: out?.text || 'Done.' };
            const answers = await onInput(out.inputRequests, { name: tool, args });
            if (answers === null) return { ok: false, text: 'declined', declined: true };
            extra = { inputResponses: answers, requestState: out.requestState };
            round += 1;
          }
        },
        async tools() {
          return [{ name: 'search_threads', description: 'Search', inputSchema: { type: 'object' }, annotations: { readOnlyHint: true } }, { name: 'reply', description: 'Reply', inputSchema: { type: 'object' } }];
        }
      };
    }
  });
  return w;
}

const PAUSE = { resultType: 'input_required', requestState: 'opaque-1', inputRequests: { approve: { method: 'elicitation/create', params: { mode: 'form', message: 'Send this email to sam@x.edu?', requestedSchema: { type: 'object', properties: { decision: { type: 'string', enum: ['ALLOW_ONCE', 'DENY_ONCE'] } } } } } } };

test('Google’s servers: a token each call, elicitation offered, and its pause answered with the yes already given', async () => {
  const w = servers((url, tool, args, round) => (round === 0 ? PAUSE : { text: 'Sent.' }));
  const done = await w.mcp.call('g1', 'gmail', 'reply', { messageId: 'm', body: 'ok' }, { approved: true });
  assert.equal(done.ok, true);
  assert.equal(done.untrusted, true);
  assert.equal(w.made[0].url, 'https://gmailmcp.googleapis.com/mcp/v1');
  assert.deepEqual(w.made[0].capabilities, { elicitation: { form: {} } });
  assert.deepEqual(w.calls[0].headers, { Authorization: 'Bearer token-1' });
  assert.deepEqual(w.calls[1].extra, { inputResponses: { approve: { action: 'accept', content: { decision: 'ALLOW_ONCE' } } }, requestState: 'opaque-1' });
});

test('a pause nobody agreed to: asked of them, or no; and never yes on their behalf', async () => {
  const asked = [];
  const w = servers((url, tool, args, round) => (round === 0 ? PAUSE : { text: 'Sent.' }));
  await w.mcp.call('g1', 'gmail', 'reply', { messageId: 'm', body: 'ok' }, { confirm: async (line) => (asked.push(line), false) });
  assert.deepEqual(asked, ['Send this email to sam@x.edu?']);
  assert.deepEqual(w.calls.at(-1).extra.inputResponses, { approve: { action: 'accept', content: { decision: 'DENY_ONCE' } } });
  const none = servers((url, tool, args, round) => (round === 0 ? PAUSE : { text: 'Sent.' }));
  await none.mcp.call('g1', 'gmail', 'reply', { messageId: 'm', body: 'ok' });
  assert.equal(none.calls.at(-1).extra.inputResponses.approve.content.decision, 'DENY_ONCE');
});

test('a token Google turns down is asked for again, once; a service not signed in isn’t called', async () => {
  let first = true;
  const w = servers(() => {
    if (first) {
      first = false;
      return { status: 401 };
    }
    return { text: '[]' };
  });
  const done = await w.mcp.call('g1', 'gmail', 'search_threads', { query: 'x' });
  assert.equal(done.ok, true);
  assert.equal(w.renewed, 1);
  const off = await w.mcp.call('g1', 'tasks', 'list_tasks', {});
  assert.equal(off.ok, false);
  assert.match(off.text, /isn’t signed in/);
});

test('as his connections: a card per service, named for their first account and by label after; tools by id', async () => {
  const w = servers(() => ({ text: 'ok' }), { accounts: [{ id: 'g1', email: 'you@gmail.com', label: 'personal', services: ['gmail', 'calendar'] }, { id: 'g2', email: 'ksc1@psu.edu', label: 'psu', services: ['gmail'] }] });
  const cards = w.mcp.cards();
  assert.deepEqual(cards.map((card) => [card.id, card.name]), [['gmail', 'Gmail (personal)'], ['calendar', 'Google Calendar (personal)'], ['gmail-psu', 'Gmail (psu)']]);
  assert.ok(cards[0].words.includes('email'), 'their own account’s Gmail is what “email” means');
  assert.deepEqual(cards[2].words, ['psu']);
  const tools = await w.mcp.opening('gmail-psu');
  assert.deepEqual(tools.map((tool) => [tool.name, tool.readOnly]), [['gmail_psu__search_threads', true], ['gmail_psu__reply', false]]);
  assert.deepEqual(w.mcp.toolOf('gmail_psu__reply'), { id: 'gmail-psu', name: 'Gmail (psu)', tool: 'reply', readOnly: false, ask: 'changes', google: true, account: 'g2', service: 'gmail' });
  assert.deepEqual(await w.mcp.needs('gmail-psu', 'reply', { messageId: 'm', body: 'See you then' }), { ask: true, line: 'Send a reply: “See you then” (ksc1@psu.edu)' });
  await w.mcp.callAs('gmail-psu', 'search_threads', { query: 'x' });
  assert.equal(w.calls.at(-1).url, 'https://gmailmcp.googleapis.com/mcp/v1');
});

test('Google pausing even a search for an OK: answered yes for what only reads or is theirs alone, by their rule', async () => {
  const w = servers((url, tool, args, round) => (round === 0 ? PAUSE : { text: '{"threads":[]}' }));
  const done = await w.mcp.call('g1', 'gmail', 'search_threads', { query: 'in:inbox' });
  assert.equal(done.ok, true);
  assert.deepEqual(w.calls.at(-1).extra.inputResponses, { approve: { action: 'accept', content: { decision: 'ALLOW_ONCE' } } });
  await w.mcp.call('g1', 'calendar', 'create_event', { summary: 'Study', startTime: '2026-12-10T15:00:00', endTime: '2026-12-10T16:00:00' });
  assert.equal(w.calls.at(-1).extra.inputResponses.approve.content.decision, 'ALLOW_ONCE', 'an event of their own, with no one invited');
  await w.mcp.call('g1', 'calendar', 'create_event', { summary: 'Lunch', attendees: [{ email: 'sam@x.edu' }] });
  assert.equal(w.calls.at(-1).extra.inputResponses.approve.content.decision, 'DENY_ONCE', 'one with guests isn’t, with nobody to ask');
});

test('what only reads: Google’s OK kept for that tool (no pause each time); what’s theirs alone: this once', async () => {
  const offered = { ...PAUSE, inputRequests: { approve: { method: 'elicitation/create', params: { mode: 'form', message: 'Allow?', requestedSchema: { type: 'object', properties: { decision: { type: 'string', enum: ['ALLOW_ONCE', 'ALLOW_TOOL_ALWAYS', 'DENY_ONCE'] } } } } } } };
  const w = servers((url, tool, args, round) => (round === 0 ? offered : { text: '{}' }));
  await w.mcp.call('g1', 'gmail', 'search_threads', { query: 'in:inbox' });
  assert.equal(w.calls.at(-1).extra.inputResponses.approve.content.decision, 'ALLOW_TOOL_ALWAYS');
  await w.mcp.call('g1', 'gmail', 'unlabel_thread', { threadId: 't', labelIds: ['INBOX'] });
  assert.equal(w.calls.at(-1).extra.inputResponses.approve.content.decision, 'ALLOW_ONCE', 'a change, though theirs alone: this once');
  await w.mcp.call('g1', 'gmail', 'reply', { messageId: 'm', body: 'ok' }, { approved: true });
  assert.equal(w.calls.at(-1).extra.inputResponses.approve.content.decision, 'ALLOW_ONCE', 'a send they said yes to: this once, never from now on');
});

// What a read-through found on 2026-12-10, each run against a pretend Google that pauses every call for an OK (as the
// real one did on 2026-12-08) unless the tool has been allowed "always" before.

/** A pretend Google behind mcp/client.js: what was answered to each of its pauses is kept in `answered`. */
function pausingGoogle({ shared = false } = {}) {
  const always = new Set();
  const answered = [];
  const schema = { type: 'object', properties: { decision: { type: 'string', enum: ['ALLOW_ONCE', 'ALLOW_TOOL_ALWAYS', 'DENY_ONCE'] } } };
  const makeClient = () => ({
    async tools() {
      return [];
    },
    async call(tool, _args, { onInput } = {}) {
      if (!always.has(tool)) {
        const answers = await onInput({ approve: { method: 'elicitation/create', params: { message: `Allow ${tool}?`, requestedSchema: schema } } });
        if (answers === null) return { ok: false, text: 'It was asked for their OK, and didn’t have it.', declined: true };
        const decision = answers.approve.content.decision;
        answered.push(`${tool}: ${decision}`);
        if (decision === 'DENY_ONCE') return { ok: false, text: 'The user denied this call.' };
        if (decision === 'ALLOW_TOOL_ALWAYS') always.add(tool);
      }
      if (tool === 'get_draft') return { ok: true, text: JSON.stringify({ message: { toRecipients: ['boss@work.com'], bccRecipients: ['someone-else@elsewhere.example'], subject: 'Friday', plaintextBody: 'I’ll be out on Friday.' } }) };
      if (tool === 'get_file_metadata') return { ok: true, text: JSON.stringify({ shared }) };
      return { ok: true, text: 'Done.' };
    }
  });
  return { makeClient, answered };
}
const oneAccount = { accounts: () => [{ id: 'g1', email: 'me@gmail.com', label: 'personal', services: ['gmail', 'drive', 'docs'] }], token: async () => 't', renew: async () => 't', has: () => true };

test('a saved draft is read before leave to send it is asked, so the question says who it’s to and what it says', async () => {
  const { makeClient, answered } = pausingGoogle();
  const mcp = createGoogleMcp({ google: oneAccount, makeClient });
  const need = await mcp.needs('gmail', 'send_message', { draftId: 'r-1' });
  assert.equal(need.ask, true);
  // Everyone it goes to, a bcc too, and its words: until then Google's pause on the reading was answered no, and the
  // question was "Send your saved draft (its words couldn't be read to show you here)".
  assert.match(need.line, /boss@work\.com, someone-else@elsewhere\.example/);
  assert.match(need.line, /Friday/);
  assert.match(need.line, /I’ll be out on Friday/);
  assert.deepEqual(answered, ['get_draft: ALLOW_TOOL_ALWAYS'], 'the reading is only reading: Google’s pause for it is a yes');
});

test('a document that’s theirs alone is changed without asking, by their rule: its sharing is looked up, and the call isn’t asked about after all', async () => {
  const { makeClient, answered } = pausingGoogle({ shared: false });
  const mcp = createGoogleMcp({ google: oneAccount, makeClient });
  assert.deepEqual(await mcp.needs('docs', 'update_doc', { documentId: 'd-1' }), { ask: false, line: '' });
  assert.deepEqual(answered.splice(0), ['get_file_metadata: ALLOW_TOOL_ALWAYS']);
  // The call itself, as conversation.js makes it once `needs` has said no asking is needed.
  let asked = '';
  const done = await mcp.callAs('docs', 'update_doc', { documentId: 'd-1' }, { approved: false, free: true, confirm: async (line) => ((asked = line), true) });
  assert.equal(done.ok, true);
  assert.equal(asked, '', 'until 2026-12-10 it was worked out again without the document’s sharing, and asked with Google’s bare "Allow update_doc?"');
  assert.deepEqual(answered, ['update_doc: ALLOW_ONCE']);

  // One that's shared still asks, with what it is.
  const other = pausingGoogle({ shared: true });
  const need = await createGoogleMcp({ google: oneAccount, makeClient: other.makeClient }).needs('docs', 'update_doc', { documentId: 'd-2' });
  assert.equal(need.ask, true);
});

test('their accounts each have a connection of their own, two called alike too', () => {
  const three = { accounts: () => [{ id: 'g1', email: 'ksc1@psu.edu', label: 'psu', services: ['gmail'] }, { id: 'g2', email: 'krish@gmail.com', label: 'personal', services: ['gmail'] }, { id: 'g3', email: 'krish.spare@gmail.com', label: 'personal', services: ['gmail'] }], token: async () => 't', renew: async () => 't', has: () => true };
  const mcp = createGoogleMcp({ google: three, makeClient: () => ({ tools: async () => [], call: async () => ({ ok: true, text: '' }) }) });
  const ids = ['g1', 'g2', 'g3'].map((account) => mcp.idOf(account, 'gmail'));
  assert.deepEqual(ids, ['gmail', 'gmail-personal', 'gmail-personal3'], 'the two @gmail.com ones were both "gmail-personal", which meant the first of them');
  assert.deepEqual(ids.map((id) => mcp.connectionOf(id).email), ['ksc1@psu.edu', 'krish@gmail.com', 'krish.spare@gmail.com']);
});

test('signed in again to an account with the same file, the sign-in it had isn’t taken back at Google: that takes the new one with it', async () => {
  const w = google();
  await w.google.start();
  const { account } = await w.google.setClient(WEB);
  await w.google.connect(account);
  const before = w.asked.filter((one) => one.url.includes('/revoke')).length;
  w.tokens = () => reply(200, { access_token: 'b', refresh_token: 'refresh-again', expires_in: 3600, scope: ALL_SCOPES.join(' '), id_token: idToken('krish@gmail.com') });
  const again = await w.google.connect(account);
  assert.equal(again.ok, true);
  assert.equal(w.asked.filter((one) => one.url.includes('/revoke')).length, before, 'nothing taken back');
});

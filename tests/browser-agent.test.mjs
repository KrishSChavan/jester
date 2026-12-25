import { test } from 'node:test';
import assert from 'node:assert/strict';
import { runBrowserAgent, agentSystemPrompt, AGENT_LIMITS } from '../jester-extension/src/background/browser-agent.js';
import { createDesktopLink, triedOf } from '../jester-extension/src/background/desktop-link.js';
import { missingOf, needsWays, wentThrough } from '../jester-extension/src/background/agent-ways.js';
import { buildModelRequest } from '../jester-extension/src/background/model-client.js';

const PICTURE = { mimeType: 'image/jpeg', data: '/9j/fake' };
const OUTLINE = 'Page: Anagram Jam\nURL: https://anagram.test/solo\n\nbutton "Letter W" [ref_1]\nbutton "Letter E" [ref_2]\nbutton "Letter S" [ref_3]\nbutton "Letter T" [ref_4]\nbutton "Letter E" [ref_5]\nbutton "Letter R" [ref_6]\nbutton "Letter N" [ref_7]\nbutton "Check this try" [ref_8]';

/**
 * A page that does what it's told and remembers it, and a model that replies from a script. The calls beside the
 * conversation (the ways, the check that it's done) are answered from `ways` and `verdicts`, and kept in `plans` and
 * `checks`; `result` lets a test say what a step came to.
 */
function harness(replies, { failOn = () => null, answers = [], ways = [], verdicts = [], result = () => null } = {}) {
  const plans = [];
  const checks = [];
  const acted = [];
  const asked = [];
  const statuses = [];
  const requests = [];
  const host = {
    act: async (tool, input, { status } = {}) => {
      acted.push([tool, input]);
      await status?.(input.ref ? `name of ${input.ref}` : '');
      const special = result(tool, input, acted.length);
      if (special) return special;
      const failure = failOn(tool, input, acted.length);
      if (failure) return { ok: false, text: failure };
      if (tool === 'read_page') return { ok: true, text: OUTLINE };
      if (tool === 'screenshot') return { ok: true, text: 'Screenshot of the page, 1400×875.', image: PICTURE };
      return { ok: true, text: `${tool} done`, target: input.ref ? `name of ${input.ref}` : '' };
    },
    ask: async (question) => { asked.push(question); return answers.shift() ?? null; },
    thinking: async (status) => { statuses.push(status); }
  };
  let at = 0;
  const model = async (request) => {
    const only = request.tools?.length === 1 ? request.tools[0].name : '';
    if (only === 'ways' || only === 'verdict') {
      (only === 'ways' ? plans : checks).push(structuredClone({ ...request, signal: undefined }));
      const next = (only === 'ways' ? ways : verdicts).shift();
      if (next instanceof Error) throw next;
      return { text: '', calls: next ? [{ id: 'p', name: only, input: next }] : [], native: null };
    }
    requests.push(structuredClone(request.conversation));
    const next = typeof replies === 'function' ? replies(at++, request) : replies[at++];
    if (next instanceof Error) throw next;
    if (!next) throw new Error('The script ran out');
    return { text: next.text || '', calls: (next.calls || []).map((call, index) => ({ id: `c${at}-${index}`, ...call })), native: null };
  };
  return { host, model, acted, asked, statuses, requests, plans, checks };
}

const finish = (say = 'Solved it: WESTERN.', success = true) => ({ name: 'finish', input: { say, success } });

test('the first look is in the first message, and seven tiles are one batch in one turn', async () => {
  const tiles = ['ref_1', 'ref_2', 'ref_3', 'ref_4', 'ref_5', 'ref_6', 'ref_7'];
  const h = harness([
    { calls: [{ name: 'batch', input: { actions: tiles.map((ref) => ({ tool: 'click', input: { ref } })) } }] },
    { calls: [finish()] }
  ]);
  const trace = [];
  const result = await runBrowserAgent({ goal: 'play the medium daily jam and solve it', host: h.host, model: h.model, vision: true, trace });
  assert.deepEqual(result, { ok: true, say: 'Solved it: WESTERN.', saved: null });
  const first = h.requests[0][0];
  assert.equal(first.role, 'user');
  assert.match(first.content[0].text, /Goal: play the medium daily jam/);
  assert.match(first.content[0].text, /button "Letter E" \[ref_2\][\s\S]*button "Letter E" \[ref_5\]/, 'both E tiles, each its own ref');
  assert.deepEqual(first.content.at(-1), { type: 'image', image: PICTURE }, 'a model that reads pictures sees one from the start');
  // Both E tiles pressed, in the order asked, in one model turn.
  assert.deepEqual(h.acted.filter(([tool]) => tool === 'click').map(([, input]) => input.ref), tiles);
  assert.equal(h.requests.length, 2, 'two model turns for the whole word');
  const results = h.requests[1].at(-1).results[0].content[0].text;
  assert.match(results, /^1\. ✓ click done/m);
  assert.match(results, /^7\. ✓ click done/m);
  assert.ok(trace.some((line) => line === 'did: Clicking “name of ref_5”'), trace.join('\n'));
});

test('a batch stops at the first step that fails, and says which didn’t run', async () => {
  const h = harness([
    { calls: [{ name: 'batch', input: { actions: [{ tool: 'click', input: { ref: 'ref_1' } }, { tool: 'click', input: { ref: 'ref_2' } }, { tool: 'click', input: { ref: 'ref_3' } }] } }] },
    { calls: [finish('Stopped.', false)] }
  ], { failOn: (tool, input) => (input.ref === 'ref_2' ? 'ref_2 is no longer on the page.' : null) });
  const result = await runBrowserAgent({ goal: 'press three', host: h.host, model: h.model });
  assert.equal(result.ok, false);
  assert.deepEqual(h.acted.filter(([tool]) => tool === 'click').map(([, input]) => input.ref), ['ref_1', 'ref_2']);
  const told = h.requests[1].at(-1).results[0];
  assert.equal(told.isError, true);
  assert.match(told.content[0].text, /2\. ✗ ref_2 is no longer on the page\.\nStopped there: the 1 step after it didn't run\./);
});

test('a model that can’t read pictures gets no screenshot and no screenshot tools', async () => {
  const h = harness([{ calls: [finish('Done.', true)] }]);
  const tools = [];
  const model = async (request) => { tools.push(...request.tools.map((tool) => tool.name)); return h.model(request); };
  await runBrowserAgent({ goal: 'look', host: h.host, model, vision: false });
  assert.ok(!tools.includes('screenshot') && !tools.includes('zoom'));
  assert.ok(!h.acted.some(([tool]) => tool === 'screenshot'));
  assert.ok(!h.requests[0][0].content.some((block) => block.type === 'image'));
  assert.doesNotMatch(agentSystemPrompt({ vision: false, mac: false }), /screenshot shows the page/);
});

test('a call held to its tool’s shape: a bad one is answered with what to fix, and nothing runs', async () => {
  const h = harness([
    { calls: [{ name: 'click', input: { ref: '#play' } }, { name: 'click', input: { ref: 'ref_1' } }] },
    { calls: [finish('Done.', true)] }
  ]);
  await runBrowserAgent({ goal: 'click play', host: h.host, model: h.model });
  assert.ok(!h.acted.some(([tool]) => tool === 'click'), 'not the bad call, nor the one after it in that turn');
  const [bad, after] = h.requests[1].at(-1).results;
  assert.match(bad.content[0].text, /Not run: ref must be a ref like "ref_12"/);
  assert.match(after.content[0].text, /Not run: a call before it in this turn failed/);
});

test('words with nothing called: told once to carry on, then those words end it', async () => {
  const h = harness([{ text: 'I think that is it.' }, { text: 'All done, I believe.' }]);
  const result = await runBrowserAgent({ goal: 'do it', host: h.host, model: h.model });
  assert.deepEqual(result, { ok: false, say: 'All done, I believe.', saved: null });
  assert.match(h.requests[1].at(-1).content[0].text, /Carry on with your tools, or call finish/);
});

test('a question goes to the user, the answer comes back, and a choice about something is remembered', async () => {
  const h = harness([
    { calls: [{ name: 'ask_user', input: { question: 'Which Hulu profile should I use?', options: ['Krish', 'Sandeep'], about: 'Hulu profile' } }] },
    { calls: [finish('Playing on Krish’s profile.', true)] }
  ], { answers: ['the first one'] });
  const chose = [];
  const result = await runBrowserAgent({ goal: 'play modern family on hulu', host: h.host, model: h.model, chose });
  assert.equal(result.ok, true);
  assert.equal(h.asked[0].question, 'Which Hulu profile should I use?');
  assert.deepEqual(chose, [{ about: 'Hulu profile', choice: 'Krish' }]);
  assert.match(h.requests[1].at(-1).results[0].content[0].text, /The user answered: “the first one” \(that is: Krish\)/);
});

test('no answer to a question ends the task, unsure and saying of what', async () => {
  const h = harness([{ calls: [{ name: 'ask_user', input: { question: 'Which account?', about: 'Google account' } }] }]);
  const result = await runBrowserAgent({ goal: 'sign in', host: h.host, model: h.model });
  assert.deepEqual(result, { ok: false, say: 'I wasn’t sure which Google account to use, so I stopped there.', saved: null });
});

test('a model that runs out of time pauses with the conversation kept, and “keep going” carries on in it', async () => {
  const timeout = Object.assign(new Error('The model took too long to answer. The task is paused.'), { code: 'model_timeout' });
  // Twice: since 2026-12-24 one bad answer is asked for again before anything is said.
  const h = harness([{ calls: [{ name: 'click', input: { ref: 'ref_1' } }] }, timeout, timeout]);
  const paused = await runBrowserAgent({ goal: 'press it', host: h.host, model: h.model, limits: { retryMs: 1 } });
  assert.equal(paused.paused, true);
  assert.equal(paused.reason, 'model_timeout');
  assert.equal(paused.say, 'The model took too long to answer. Say “keep going” and I’ll try again.');
  const kept = paused.saved.conversation;
  assert.equal(kept.at(-1).role, 'tool', 'every call answered before the pause');
  const again = harness([{ calls: [finish('Done.', true)] }]);
  const result = await runBrowserAgent({ goal: 'press it', host: again.host, model: again.model, saved: paused.saved });
  assert.equal(result.ok, true);
  assert.match(again.requests[0].at(-1).content[0].text, /The user said to keep going/);
  assert.ok(!again.acted.some(([tool]) => tool === 'read_page'), 'no second first look');
});

test('a task stopped while its calls ran: carried on, the calls get results before anything else', async () => {
  const saved = { conversation: [
    { role: 'user', content: [{ type: 'text', text: 'Goal: x' }] },
    { role: 'assistant', text: '', calls: [{ id: 'a1', name: 'click', input: { ref: 'ref_1' } }] }
  ] };
  const h = harness([{ calls: [finish('Done.', true)] }]);
  await runBrowserAgent({ goal: 'x', host: h.host, model: h.model, saved });
  const [, , repaired, told] = h.requests[0];
  assert.equal(repaired.role, 'tool');
  assert.deepEqual(repaired.results.map((result) => [result.id, result.isError]), [['a1', true]]);
  assert.equal(told.role, 'user');
});

test('the same failing call a third time pauses, saying where it was stuck', async () => {
  const again = { calls: [{ name: 'click', input: { ref: 'ref_8' } }] };
  const h = harness([again, again, again], { failOn: (tool) => (tool === 'click' ? 'It’s covered by dialog "Cookies" [ref_9]' : null) });
  const result = await runBrowserAgent({ goal: 'check it', host: h.host, model: h.model });
  assert.equal(result.paused, true);
  assert.equal(result.reason, 'stuck');
  assert.equal(h.acted.filter(([tool]) => tool === 'click').length, 3);
});

test('pictures past the newest few are taken out a few at a time, and long old readings when there are too many words', async () => {
  let turn = 0;
  const h = harness((at) => (at < 9 ? { calls: [{ name: 'screenshot', input: {} }, { name: 'page_text', input: {} }] } : { calls: [finish('Done.', true)] }));
  const act = h.host.act;
  h.host.act = async (tool, input, extra) => (tool === 'page_text' ? { ok: true, text: `article ${turn++} `.padEnd(30000, 'x') } : act(tool, input, extra));
  await runBrowserAgent({ goal: 'read', host: h.host, model: h.model, vision: true });
  const last = h.requests.at(-1);
  const blocks = last.flatMap((entry) => entry.role === 'tool' ? entry.results.flatMap((result) => result.content) : entry.content || []);
  const pictures = blocks.filter((block) => block.type === 'image').length;
  assert.ok(pictures <= AGENT_LIMITS.images + 2 && pictures >= AGENT_LIMITS.images, `${pictures} pictures kept`);
  assert.ok(blocks.some((block) => block.text === '[An earlier picture, taken out to save room.]'));
  const words = blocks.filter((block) => block.type === 'text').reduce((sum, block) => sum + block.text.length, 0);
  assert.ok(words <= AGENT_LIMITS.contextChars + 31000, `${words} characters kept`);
  assert.ok(blocks.some((block) => /^\[An earlier reading of the page, taken out to save room\. It began: article 0/.test(block.text)));
});

test('stopping mid-task: nothing more runs, and the conversation is kept', async () => {
  const controller = new AbortController();
  const h = harness([{ calls: [{ name: 'click', input: { ref: 'ref_1' } }, { name: 'click', input: { ref: 'ref_2' } }] }]);
  const act = h.host.act;
  h.host.act = async (tool, input, extra) => { const done = await act(tool, input, extra); if (input.ref === 'ref_1') controller.abort(); return done; };
  const result = await runBrowserAgent({ goal: 'x', host: h.host, model: h.model, signal: controller.signal });
  assert.equal(result.cancelled, true);
  assert.deepEqual(h.acted.filter(([tool]) => tool === 'click').map(([, input]) => input.ref), ['ref_1']);
});

test('steps are counted, a batch’s each: past the budget nothing runs and the task pauses', async () => {
  const h = harness([{ calls: [{ name: 'batch', input: { actions: Array.from({ length: 5 }, (_, n) => ({ tool: 'click', input: { ref: `ref_${n + 1}` } })) } }] }]);
  const result = await runBrowserAgent({ goal: 'x', host: h.host, model: h.model, limits: { ...AGENT_LIMITS, actions: 4 } });
  assert.equal(result.paused, true);
  assert.equal(result.reason, 'action-budget');
  assert.equal(h.acted.filter(([tool]) => tool === 'click').length, 4, 'four of the five, and not the fifth');
});

// ---------------------------------------------------------------------------------------------------------------------
// Ways of doing it, the check that it's done, and what the user said no to (2026-12-24)
// ---------------------------------------------------------------------------------------------------------------------

const click = (ref) => ({ calls: [{ name: 'click', input: { ref } }] });
const done = (say = 'Done.') => ({ calls: [finish(say, true)] });
const cant = (say = 'I couldn’t.') => ({ calls: [finish(say, false)] });
const way = (name, { ref = '', covers = [1], url = '', confidence, does = `go by ${name}` } = {}) => ({ name, covers, ...(confidence === undefined ? {} : { confidence }),
  steps: [{ do: does, where: ref || url ? 'here' : 'later', ...(ref ? { ref } : {}), ...(url ? { url, kind: 'open' } : {}) }] });
const MUG = 'put the blue mug in the basket';
const mugWays = (...paths) => ({ outcomes: ['The blue mug in the basket'], done_when: [], paths });
const lastWords = (request) => { const turn = request.at(-1); return (turn.role === 'tool' ? turn.results.flatMap((one) => one.content) : turn.content).map((block) => block.text || '').join('\n'); };
const quick = { retryMs: 1 };

test('one obvious step goes straight to it; anything more is asked for its ways first', async () => {
  for (const goal of ['press load more', 'please click the green button', 'scroll down', 'open the menu', 'go back']) {
    const h = harness([click('ref_1'), done()]);
    await runBrowserAgent({ goal, host: h.host, model: h.model, plans: true });
    assert.equal(h.plans.length, 0, `“${goal}” isn’t held up`);
  }
  for (const goal of [MUG, 'open the menu and find the opening hours', 'click every box', 'find the cheapest blue mug']) {
    const h = harness([click('ref_1'), done()], { ways: [mugWays(way('this page'))] });
    await runBrowserAgent({ goal, host: h.host, model: h.model, plans: true });
    assert.equal(h.plans.length, 1, `“${goal}” is thought through`);
  }
  // Off unless the worker asks for it.
  const h = harness([click('ref_1'), done()]);
  await runBrowserAgent({ goal: MUG, host: h.host, model: h.model });
  assert.equal(h.plans.length, 0);
});

test('the best way is the one whose control is on the page, whatever the model thinks of the others', async () => {
  const h = harness([click('ref_3'), done()], { ways: [mugWays(way('the menu', { confidence: 0.99 }), way('the Add button', { ref: 'ref_3', confidence: 0.3 }))] });
  h.host.judge = async (step) => ({ seen: step.ref ? 'now' : 'gone', asks: false });
  await runBrowserAgent({ goal: MUG, host: h.host, model: h.model, plans: true });
  const told = lastWords(h.requests[0]);
  assert.match(told, /The best way from here: the Add button\. \(1\) go by the Add button \[ref_3\]/);
  assert.match(told, /What was asked for: “The blue mug in the basket”/);
  assert.match(told, /not a script/);
  assert.equal(h.acted.filter(([tool, input]) => tool === 'read_page' && input.filter === 'visible').length, 1, 'planned from the look it already had');
  assert.match(h.plans[0].conversation[0].content[0].text, /The page now:\nPage: Anagram Jam/);
});

test('of two ways as good, the one that needs no question to the user', async () => {
  const h = harness([done()], { ways: [mugWays(way('buying it', { ref: 'ref_1' }), way('the basket', { ref: 'ref_2' }))] });
  h.host.judge = async (step) => ({ seen: 'now', asks: step.ref === 'ref_1' });
  await runBrowserAgent({ goal: MUG, host: h.host, model: h.model, plans: true });
  assert.match(lastWords(h.requests[0]), /best way from here: the basket\.[\s\S]*If it doesn't work out: buying it/);
});

test('no ways, or a planner that fails, holds nothing up', async () => {
  const gone = Object.assign(new Error('500'), { status: 500 });
  for (const ways of [[], [{ outcomes: [], paths: [] }], [gone, gone], [gone, mugWays(way('the shelf', { ref: 'ref_1' }))]]) {
    const last = ways.length === 2 && !(ways[1] instanceof Error);
    const h = harness([click('ref_1'), done()], { ways: [...ways] });
    const result = await runBrowserAgent({ goal: MUG, host: h.host, model: h.model, plans: true, limits: quick });
    assert.equal(result.ok, true);
    assert.equal(/best way/.test(lastWords(h.requests[0])), last, 'asked once more after a server’s error');
  }
});

test('a way that keeps failing is left for the next, and isn’t offered again under another name', async () => {
  const h = harness([click('ref_8'), click('ref_8'), click('ref_8'), click('ref_2'), done()],
    { failOn: (tool, input) => (input.ref === 'ref_8' ? 'It’s covered.' : null), ways: [mugWays(way('the shelf', { ref: 'ref_8' }), way('the search box', { ref: 'ref_2' }))], verdicts: [{ missing: [] }] });
  const tried = {};
  const result = await runBrowserAgent({ goal: MUG, host: h.host, model: h.model, plans: true, tried });
  assert.equal(result.ok, true);
  assert.match(lastWords(h.requests[3]), /That way didn't work\. Don't go back to it\. [\s\S]*The best way from here: the search box/);
  assert.equal(h.plans.length, 1, 'the second was known already');
  assert.deepEqual(tried.struck, ['the shelf']);
  assert.deepEqual(tried.done, ['The blue mug in the basket']);
});

test('no way left: new ones once, then one question to the user, and only then does it stop', async () => {
  const failing = [click('ref_8'), click('ref_8'), click('ref_8')];
  const h = harness([...failing, click('ref_7'), click('ref_7'), click('ref_7'),
    { calls: [{ name: 'ask_user', input: { question: 'Where on the page do you see the basket?' } }] }, ...failing],
  { failOn: (tool) => (tool === 'click' ? 'Nothing there.' : null), answers: ['at the bottom, under the picture'],
    ways: [mugWays(way('the shelf', { ref: 'ref_8' })), mugWays(way('the SHELF', { ref: 'ref_8' }), way('the search box', { ref: 'ref_7' }))] });
  const result = await runBrowserAgent({ goal: MUG, host: h.host, model: h.model, plans: true });
  assert.equal(h.plans.length, 2);
  assert.match(h.plans[1].conversation[0].content.at(-1).text, /Ways that didn't work, so don't give them again: “the shelf” \(its steps kept failing\)/);
  assert.match(lastWords(h.requests[3]), /The best way from here: the search box/, 'the struck one, given again, isn’t taken');
  assert.match(lastWords(h.requests[6]), /Before giving up, ask the user one question with ask_user/);
  assert.deepEqual(h.asked.map(({ question }) => question), ['Where on the page do you see the basket?']);
  assert.equal(result.paused, true);
  assert.equal(result.reason, 'stuck');
});

test('giving up with a way untried is sent back once to it; said again, it’s taken', async () => {
  const h = harness([click('ref_1'), cant(), cant('It isn’t sold here.')], { ways: [mugWays(way('the shelf', { ref: 'ref_1' }), way('the search box', { ref: 'ref_2' }))] });
  const result = await runBrowserAgent({ goal: MUG, host: h.host, model: h.model, plans: true });
  assert.match(lastWords(h.requests[2]), /Not given up yet\.[\s\S]*The best way from here: the search box/);
  assert.deepEqual(result, { ok: false, say: 'It isn’t sold here.', saved: null });
});

test('steps that change nothing are a way not working, though each one “worked”', async () => {
  const h = harness((at) => (at < 6 ? click(`ref_${at + 1}`) : done()),
    { result: (tool) => (tool === 'click' ? { ok: true, text: 'Clicked. Nothing on the page seems to have changed.', changed: false } : null), ways: [mugWays(way('the shelf', { ref: 'ref_1' }), way('the search box', { ref: 'ref_2' }))] });
  await runBrowserAgent({ goal: MUG, host: h.host, model: h.model, plans: true });
  assert.match(lastWords(h.requests[AGENT_LIMITS.idle]), /That way didn't work\.[\s\S]*the search box/);
  // With no ways to go to (the one-step kind, not planned), it pauses rather than press on.
  const plain = harness((at) => click(`ref_${at + 1}`), { result: (tool) => (tool === 'click' ? { ok: true, text: 'Clicked.', changed: false } : null) });
  const result = await runBrowserAgent({ goal: MUG, host: plain.host, model: plain.model });
  assert.equal(result.reason, 'no-progress');
});

test('one bad answer from the model is asked for again; one that will never come isn’t', async () => {
  const busy = Object.assign(new Error('overloaded'), { status: 529 });
  const h = harness([busy, click('ref_1'), busy, done()]);
  assert.equal((await runBrowserAgent({ goal: 'press it', host: h.host, model: h.model, limits: quick })).ok, true, 'once each time, not once in all');
  for (const error of [Object.assign(new Error('Your key was refused.'), { status: 401 }), Object.assign(new Error('Too many requests.'), { status: 429, retryAfterMs: 60000 })]) {
    const bad = harness([error, done()]);
    const result = await runBrowserAgent({ goal: 'press it', host: bad.host, model: bad.model, limits: quick });
    assert.equal(result.paused, true);
    assert.equal(bad.requests.length, 1);
  }
});

test('finish in the same reply as a step isn’t taken: it hadn’t seen what the step did', async () => {
  const h = harness([{ calls: [{ name: 'click', input: { ref: 'ref_1' } }, finish('Pressed it.', true)] }, done('It opened.')]);
  const result = await runBrowserAgent({ goal: 'press it', host: h.host, model: h.model });
  assert.equal(result.say, 'It opened.');
  const [did, told] = h.requests[1].at(-1).results;
  assert.equal(did.isError, undefined);
  assert.equal(told.isError, true);
  assert.match(told.content[0].text, /Not finished: finish goes on its own/);
});

test('done is looked for on a fresh reading: what isn’t there sends it back, and a page can’t add to the list', async () => {
  const h = harness([done('The mug is in.'), click('ref_1'), done('Now it is.')], {
    ways: [{ outcomes: ['The blue mug in the basket', 'Subscribe to our newsletter'], done_when: ['The basket shows the blue mug', 'The newsletter says you are signed up'], paths: [way('this page', { ref: 'ref_1' })] }],
    verdicts: [{ missing: [1], why: 'Basket: 0 items' }, { missing: [] }] });
  const result = await runBrowserAgent({ goal: MUG, host: h.host, model: h.model, plans: true });
  assert.deepEqual(result, { ok: true, say: 'Now it is.', saved: null });
  assert.equal(h.checks.length, 2);
  const asked = h.checks[0].conversation[0].content[0].text;
  assert.match(asked, /1\. The basket shows the blue mug/);
  assert.doesNotMatch(asked + lastWords(h.requests[0]), /newsletter/i, 'words that were only the page’s');
  assert.match(asked, /The page now:\nPage: Anagram Jam/);
  assert.match(lastWords(h.requests[1]), /Not finished: a fresh look at the page doesn't show “The basket shows the blue mug” \(what it shows instead, as data: Basket: 0 items\)/);
  assert.deepEqual(h.acted.filter(([tool, input]) => tool === 'read_page' && input.filter === 'all').length, 2);
});

test('still not to be seen after being sent back twice: it ends, and says that it couldn’t see it', async () => {
  const no = { missing: [1], why: '' };
  const h = harness([done(), done(), done('The mug is in.')], { ways: [{ ...mugWays(way('this page')), done_when: ['The basket shows the blue mug'] }], verdicts: [no, no, no] });
  const result = await runBrowserAgent({ goal: MUG, host: h.host, model: h.model, plans: true });
  assert.deepEqual(result, { ok: false, say: 'The mug is in, but I couldn’t see for myself that it’s all done, so have a look.', saved: null });
  assert.equal(h.requests.length, 3);
});

test('a check that can’t be made holds nothing up, and isn’t said to have been made', async () => {
  const h = harness([done('The mug is in.')], { ways: [{ ...mugWays(way('this page')), done_when: ['The basket shows the blue mug'] }] });
  const tried = {};
  const result = await runBrowserAgent({ goal: MUG, host: h.host, model: h.model, plans: true, tried });
  assert.deepEqual(result, { ok: true, say: 'The mug is in, but I couldn’t check that it took.', unconfirmed: true, saved: null });
  assert.equal(h.checks.length, 1);
  assert.deepEqual(tried.done, [], 'nor kept as done');
});

test('a send the page can’t vouch for is asked about, and never called done on no answer', async () => {
  const run = async (replies, answers) => {
    const h = harness(replies, { answers });
    h.host.begin = async ({ effects }) => { if (!effects.list().length) effects.begin('send|sam', 'Send “Running late”'); };
    const tried = {};
    return { h, tried, result: await runBrowserAgent({ goal: 'tell Sam I am running late', host: h.host, model: h.model, tried }) };
  };
  const went = await run([done('Sent.')], ['yes it did']);
  assert.match(went.h.asked[0].question, /^I’m not sure this went through: Send “Running late”\. Did it\?$/);
  assert.deepEqual([went.result.ok, went.result.say, went.tried.effects[0].state], [true, 'Sent.', 'done']);
  const unsaid = await run([done('Sent.')], []);
  assert.deepEqual([unsaid.result.ok, unsaid.result.say], [false, 'Sent, but I couldn’t tell whether it went through, so have a look.']);
  assert.equal(unsaid.tried.effects[0].state, 'uncertain');
  const didnt = await run([done('Sent.'), done('Sent now.')], ['no, it’s still there']);
  assert.match(lastWords(didnt.h.requests[1]), /the user says this didn’t go through: Send “Running late”\. Do it again, once/);
  assert.deepEqual(didnt.tried.effects, [], 'free to be done again');
});

test('asked to send, words typed and left in their box aren’t it', async () => {
  const goal = 'open Sam’s chat and send him hello';
  const h = harness([done('Sent hello.'), click('ref_1'), done('Sent hello.')], { ways: [{ outcomes: ['Send Sam hello'], done_when: [], paths: [way('his chat')] }],
    verdicts: [{ missing: [1], why: 'The box still says hello' }, { missing: [] }] });
  const result = await runBrowserAgent({ goal, host: h.host, model: h.model, plans: true });
  assert.match(h.checks[0].conversation[0].content[0].text, /1\. Send Sam hello\n2\. It was sent, and isn’t still in the box it was typed in/);
  assert.match(lastWords(h.requests[1]), /^Not finished: [\s\S]*The box still says hello/);
  assert.equal(result.ok, true);
});

test('of several things asked for, one that a new plan leaves out is still looked for', async () => {
  const goal = 'put the blue mug in the basket and text Sam';
  const failing = Array.from({ length: 3 }, () => click('ref_8'));
  const h = harness([...failing, done('All done.'), done('All done.'), done('All done.')], { failOn: (tool, input) => (input.ref === 'ref_8' ? 'It’s covered.' : null),
    ways: [{ outcomes: ['The blue mug in the basket', 'Text Sam'], done_when: [], paths: [way('the shelf', { ref: 'ref_8', covers: [1, 2] })] },
      { outcomes: ['The blue mug in the basket'], done_when: [], paths: [way('the search box', { ref: 'ref_2' })] }],
    verdicts: Array.from({ length: 3 }, () => ({ missing: [2], why: 'No message to Sam' })) });
  const result = await runBrowserAgent({ goal, host: h.host, model: h.model, plans: true });
  assert.equal(h.plans.length, 2);
  assert.match(h.checks[0].conversation[0].content[0].text, /1\. The blue mug in the basket\n2\. Text Sam/);
  assert.equal(result.ok, false);
});

test('finish isn’t taken with a step beside it, whichever comes first', async () => {
  const h = harness([{ calls: [finish('Pressed it.', true), { name: 'click', input: { ref: 'ref_1' } }] }, click('ref_1'), done('It opened.')]);
  const result = await runBrowserAgent({ goal: 'press it', host: h.host, model: h.model });
  assert.equal(result.say, 'It opened.');
  assert.match(h.requests[1].at(-1).results[0].content[0].text, /finish goes on its own/);
  assert.equal(h.acted.filter(([tool]) => tool === 'click').length, 1, 'and the step after it waits to be asked for again');
});

test('a no to a site the way doesn’t need leaves the way be; keeping at it stops the task soon', async () => {
  const stray = { calls: [{ name: 'navigate', input: { url: 'https://ads.example/x' } }] };
  const closing = { result: (tool) => (tool === 'navigate' ? { ok: false, refused: true, site: 'ads.example', text: 'The user said no.' } : null) };
  const ways = () => [mugWays(way('this shop’s search', { ref: 'ref_2' }), way('the menu', { ref: 'ref_3' }))];
  const h = harness([stray, click('ref_2'), done('It’s in.')], { ...closing, ways: ways(), verdicts: [{ missing: [] }] });
  const tried = {};
  const result = await runBrowserAgent({ goal: MUG, host: h.host, model: h.model, plans: true, tried });
  assert.match(lastWords(h.requests[1]), /no to opening ads\.example: it stays closed, by any link or address\. Go on without it, the way you were\./);
  assert.equal(result.ok, true);
  assert.deepEqual(tried.struck, []);
  // The same address again and again was no failure: it went round until its turns ran out.
  const stuck = harness(() => stray, { ...closing, ways: [...ways(), ...ways()] });
  const ended = await runBrowserAgent({ goal: MUG, host: stuck.host, model: stuck.model, plans: true });
  assert.equal(ended.paused, true);
  assert.ok(stuck.requests.length <= 15, `${stuck.requests.length} turns`);
});

test('what one thing done says of another: nothing, however alike they’re worded', async () => {
  const tried = { done: ['tell Alice I will be there'] };
  const h = harness([done()], { ways: [{ outcomes: ['tell Alice I will be there', 'tell Bob I will not be there'], done_when: [], paths: [way('Messages', { covers: [2] })] }], verdicts: [{ missing: [] }] });
  await runBrowserAgent({ goal: 'tell Alice I will be there and tell Bob I will not be there', host: h.host, model: h.model, plans: true, tried });
  assert.match(lastWords(h.requests[0]), /still to do: “tell Bob I will not be there”/);
});

test('short as it is, a task of more than one step is thought through; one step isn’t', () => {
  for (const goal of ['play jazz on Spotify', 'find out the opening hours and call', 'delete all of them', 'buy the cheapest one', 'search YouTube for cats and play one', 'find a plumber in Boston']) assert.equal(needsWays(goal), true, goal);
  for (const goal of ['press load more', 'mute this tab', 'scroll down', 'play the first video', 'what is the headline here', 'close this tab', 'pause']) assert.equal(needsWays(goal), false, goal);
});

test('a verdict that names what’s missing in words is no “nothing missing”; an answer is read for what it says', () => {
  const items = ['The basket shows the blue mug', 'Text Sam'];
  assert.deepEqual(missingOf({ missing: ['2'] }, items).items, ['Text Sam']);
  assert.deepEqual(missingOf({ missing: ['the basket shows the blue mug'] }, items).items, [items[0]]);
  assert.deepEqual(missingOf({ missing: ['the order number'] }, items), { items, why: 'the order number' }, 'which, it doesn’t say: so any of them');
  assert.deepEqual(missingOf({ missing: [] }, items).items, []);
  assert.equal(missingOf({}, items), null);
  assert.deepEqual(['yes', 'it went through', 'no', 'it didn’t', 'It’s not there', 'leave it', 'um', ''].map(wentThrough), [true, true, false, false, false, null, null, null]);
});

test('working out the ways gets more thought than a press does, and the provider is told so', async () => {
  const h = harness([done()], { ways: [{ ...mugWays(way('this page')), done_when: ['The basket shows the blue mug'] }], verdicts: [{ missing: [] }] });
  await runBrowserAgent({ goal: MUG, host: h.host, model: h.model, plans: true });
  assert.deepEqual([h.plans[0].effort, h.checks[0].effort], ['medium', 'low']);
  const request = { system: 's', tools: [{ name: 'ways', description: 'd', input_schema: { type: 'object', properties: {} } }], conversation: [{ role: 'user', content: [{ type: 'text', text: 'x' }] }], maxOutputTokens: 500 };
  const body = (config, effort) => JSON.parse(buildModelRequest({ key: 'k', baseUrl: 'https://api.example.test/v1', ...config }, { ...request, ...(effort ? { effort } : {}) }).init.body);
  const claude = { provider: 'anthropic', protocol: 'anthropic', model: 'claude-sonnet-5' };
  const openai = { provider: 'openai', protocol: 'openai-responses', model: 'gpt-5.1' };
  assert.deepEqual([body(claude, 'medium').output_config.effort, body(claude).output_config.effort], ['medium', 'low']);
  assert.deepEqual([body(openai, 'medium').reasoning.effort, body(openai).reasoning.effort], ['medium', 'low']);
});

test('the user’s no to a step ends the task there, and what it did before is kept', async () => {
  const h = harness([click('ref_1'), { calls: [{ name: 'click', input: { ref: 'ref_2' } }, { name: 'click', input: { ref: 'ref_3' } }] }],
    { ways: [mugWays(way('the shelf'), way('the search box'))], result: (tool, input) => (input.ref === 'ref_2' ? { ok: false, refused: true, text: 'The user said no.' } : null) });
  const result = await runBrowserAgent({ goal: MUG, host: h.host, model: h.model, plans: true });
  assert.equal(result.refused, true);
  assert.equal(result.cancelled, true);
  assert.equal(result.say, 'Okay, I didn’t do that.');
  assert.deepEqual(h.acted.filter(([tool]) => tool === 'click').map(([, input]) => input.ref), ['ref_1', 'ref_2'], 'no other way round it');
  const kept = result.saved.conversation.at(-1).results;
  assert.match(kept[0].content[0].text, /The user said no/);
  assert.match(kept[1].content[0].text, /Not run/);
  // "Keep going" after a no: it may stop at once, and isn't sent to look for another way to the thing refused.
  const again = harness([cant('I left it.')], {});
  const after = await runBrowserAgent({ goal: MUG, host: again.host, model: again.model, plans: true, saved: result.saved });
  assert.deepEqual([after.ok, after.say, again.requests.length], [false, 'I left it.', 1]);
});

test('a no to opening a site takes out only the ways that go there, and it stays closed after a pause too', async () => {
  const shop = way('Mug World', { url: 'https://mugworld.example/' });
  const stop = Object.assign(new Error('Your key was refused.'), { status: 401 });
  const h = harness([{ calls: [{ name: 'navigate', input: { url: 'https://mugworld.example/' } }] }, stop],
    { ways: [mugWays(shop, way('Mug World again', { url: 'https://mugworld.example/blue', does: 'open the page for blue' }), way('this shop’s search', { ref: 'ref_2' }))],
      result: (tool) => (tool === 'navigate' ? { ok: false, refused: true, site: 'mugworld.example', text: 'The user said no.' } : null) });
  let closed;
  h.host.begin = async ({ refused }) => { closed = refused; };
  h.host.judge = async (step) => ({ seen: step.url && closed.has('mugworld.example') ? 'gone' : 'now', asks: false });
  const tried = {};
  const paused = await runBrowserAgent({ goal: MUG, host: h.host, model: h.model, plans: true, tried });
  assert.match(lastWords(h.requests[1]), /The user said no to opening mugworld\.example: it stays closed, by any link or address\.[\s\S]*this shop’s search/);
  assert.equal(paused.paused, true, 'and the task went on');
  assert.deepEqual(paused.saved.refused, ['mugworld.example']);
  assert.deepEqual(tried.refused, ['mugworld.example']);
  let carried;
  const again = harness([done()]);
  again.host.begin = async ({ refused }) => { carried = [...refused]; };
  await runBrowserAgent({ goal: MUG, host: again.host, model: again.model, saved: structuredClone(paused.saved) });
  assert.deepEqual(carried, ['mugworld.example']);
});

test('what an earlier go learnt comes in, and what this one did goes out, however it ends', async () => {
  const sent = { key: 'send|x', state: 'done', label: 'Send to Sam' };
  const tried = { struck: ['the shelf'], done: ['The blue mug in the basket'], refused: ['mugworld.example'], effects: [sent] };
  const h = harness([done()], { ways: [{ outcomes: ['The blue mug in the basket', 'Text Sam'], done_when: [], paths: [way('the shelf', { covers: [2] }), way('Messages', { covers: [2] })] }] });
  let began;
  h.host.begin = async (given) => { began = { effects: given.effects.list(), refused: [...given.refused] }; };
  await runBrowserAgent({ goal: `${MUG} and text Sam`, host: h.host, model: h.model, plans: true, tried });
  assert.deepEqual(began, { effects: [sent], refused: ['mugworld.example'] });
  assert.match(JSON.stringify(h.plans[0].conversation), /Done already, and not to be done again: “The blue mug in the basket”/);
  assert.match(lastWords(h.requests[0]), /still to do: “Text Sam”[\s\S]*best way from here: Messages/);
  assert.deepEqual(tried.struck, ['the shelf']);
  assert.deepEqual(tried.effects, [sent]);
  const broken = {};
  await runBrowserAgent({ goal: MUG, host: { ...h.host, begin: async ({ effects }) => { effects.begin('k', 'Send'); throw new Error('gone'); } }, model: h.model, tried: broken }).catch(() => null);
  assert.equal(broken.effects[0].state, 'uncertain');
});

test('a send nobody saw go through is looked for before “done”, and kept as unsure across a pause', async () => {
  const h = harness([done('Sent.')], { verdicts: [{ missing: [] }] });
  h.host.begin = async ({ effects }) => { if (!effects.list().length) effects.begin('send|sam', 'Send “Running late”'); };
  const tried = {};
  await runBrowserAgent({ goal: 'tell Sam I am running late', host: h.host, model: h.model, tried });
  assert.match(h.checks[0].conversation[0].content[0].text, /This went through: Send “Running late”/);
  assert.equal(tried.effects[0].state, 'done');
  const stop = Object.assign(new Error('Your key was refused.'), { status: 401 });
  const cut = harness([stop]);
  cut.host.begin = async ({ effects }) => { effects.begin('send|sam', 'Send “Running late”'); };
  const paused = await runBrowserAgent({ goal: 'tell Sam', host: cut.host, model: cut.model });
  assert.equal(paused.saved.effects[0].state, 'uncertain');
});

test('over the link to Jester Desktop, what was learnt goes both ways, held to its shape', async () => {
  const learnt = { struck: ['the shelf'], done: ['The blue mug in the basket'], refused: ['mugworld.example'], effects: [{ key: 'send|x', state: 'done', label: 'Send' }] };
  assert.deepEqual(triedOf({ ...learnt, extra: 1, struck: ['the shelf', 7, ' '], effects: [...learnt.effects, { state: 'done' }, null, { key: 'k', state: 'odd' }] }),
    { ...learnt, effects: [...learnt.effects, { key: 'k', state: 'uncertain', label: '' }] });
  for (const nothing of [null, 'x', {}, { struck: [] }]) assert.equal(triedOf(nothing), null);
  const posted = [];
  const heard = [];
  let receive = () => undefined;
  const api = { runtime: { connectNative: () => ({ postMessage: (message) => posted.push(message), onMessage: { addListener: (fn) => { receive = fn; } }, onDisconnect: { addListener: () => undefined } }) },
    permissions: { contains: async () => true, onAdded: { addListener: () => undefined }, onRemoved: { addListener: () => undefined } },
    alarms: { create: () => undefined, clear: () => undefined, onAlarm: { addListener: () => undefined } }, storage: { local: { get: async () => ({}), set: async () => undefined } } };
  const link = createDesktopLink({ api: () => api, version: '0.5.0', settings: async () => ({}), cancel: () => undefined, request: async () => null,
    task: async (_id, _text, _meant, options) => { heard.push(options.tried); return { ok: false, say: 'Stopped.', ...(options.tried ? { tried: options.tried } : {}) }; } });
  link.start();
  await new Promise((resolve) => { setTimeout(resolve); });
  receive({ type: 'welcome', version: '0.1.0' });
  receive({ type: 'task', id: '1', text: MUG, tried: learnt });
  receive({ type: 'task', id: '2', text: MUG });
  await new Promise((resolve) => { setTimeout(resolve); });
  assert.deepEqual(heard, [learnt, undefined]);
  const ends = posted.filter(({ type }) => type === 'done');
  assert.deepEqual(ends[0].tried, learnt);
  assert.equal('tried' in ends[1], false, 'an app that knows nothing of it sees what it always saw');
});

// ---------------------------------------------------------------------------------------------------------------------
// What's looked for before “done”, and what's kept as done (2026-12-24, the second review)
// ---------------------------------------------------------------------------------------------------------------------

const BOTH = 'put the blue mug in the basket and put the red mug in the basket';
const bothWays = (more = {}) => ({ outcomes: ['The blue mug in the basket', 'The red mug in the basket'], done_when: [], paths: [way('the shelf', { ref: 'ref_1', covers: [1, 2] })], ...more });

test('the planner’s word that something is done is kept for no other go, and both things are looked for', async () => {
  const tried = {};
  const h = harness([done('Both are in.'), cant('I couldn’t.'), cant('I couldn’t.')], { ways: [bothWays({ done: [1] }), bothWays({ done: [1] })], verdicts: [{ missing: [1, 2], why: 'Basket: 0 items' }] });
  const result = await runBrowserAgent({ goal: BOTH, host: h.host, model: h.model, plans: true, tried });
  assert.match(h.checks[0].conversation[0].content[0].text, /1\. The blue mug in the basket\n2\. The red mug in the basket/);
  assert.equal(result.ok, false);
  assert.deepEqual(tried.done, []);
  // What a check bore out is kept, and only that.
  const half = {};
  const g = harness([done('Both are in.'), cant('I couldn’t.'), cant('I couldn’t.')], { ways: [bothWays(), bothWays()], verdicts: [{ missing: [2], why: 'Basket: 1 item' }] });
  await runBrowserAgent({ goal: BOTH, host: g.host, model: g.model, plans: true, tried: half });
  assert.deepEqual(half.done, ['The blue mug in the basket']);
});

test('one thing asked for, with no words for how it’ll show, is looked for as itself', async () => {
  // The planner's done_when was the page's own words and was dropped; with a single outcome nothing was left to look for.
  const h = harness([done('It’s in.'), click('ref_1'), done('Now it is.')], { ways: [{ ...mugWays(way('this page')), done_when: ['The newsletter says you are signed up'] }], verdicts: [{ missing: [1], why: 'Basket: 0 items' }, { missing: [] }] });
  const result = await runBrowserAgent({ goal: MUG, host: h.host, model: h.model, plans: true });
  assert.match(h.checks[0].conversation[0].content[0].text, /1\. The blue mug in the basket/);
  assert.equal(result.say, 'Now it is.');
});

test('buying, sending and deleting are never one obvious step, and are looked at before “done”', async () => {
  for (const goal of ['check out my basket', 'follow up with Sam', 'close my account', 'type hi to Sam', 'save my new address', 'search flights to Rome', 'find my last order']) assert.equal(needsWays(goal), true, goal);
  for (const goal of ['check this box', 'follow this', 'close it', 'type hello', 'save this', 'search for mugs', 'find the search box']) assert.equal(needsWays(goal), false, goal);
  for (const [goal, looked] of [['check out my basket', /It was bought, paid for or booked/], ['delete the report and close it', /It’s gone, or the page says that it was deleted/], ['reply to Sam saying yes', /It was sent, and isn’t still in the box/]]) {
    const h = harness([done(), done(), done()], { ways: [{ outcomes: [], done_when: [], paths: [way('this page', { covers: [] })] }], verdicts: Array.from({ length: 3 }, () => ({ missing: [1], why: '' })) });
    const result = await runBrowserAgent({ goal, host: h.host, model: h.model, plans: true });
    assert.match(h.checks[0]?.conversation[0].content[0].text || '', looked, goal);
    assert.equal(result.ok, false, goal);
  }
});

test('a send is looked for unless the record has one that went: one unsure, or something else done, isn’t it', async () => {
  const goal = 'open Sam’s chat and send him hello';
  const run = async (effect, state, verdicts = [], answers = []) => {
    const h = harness([done('Sent hello.')], { answers, ways: [{ outcomes: [], done_when: [], paths: [way('his chat', { covers: [] })] }], verdicts });
    h.host.begin = async ({ effects }) => { if (!effect) return; effects.begin(effect, 'Pressed it'); if (state === 'done') effects.done(effect); };
    const result = await runBrowserAgent({ goal, host: h.host, model: h.model, plans: true });
    return { result, asked: h.checks[0]?.conversation[0].content[0].text || '' };
  };
  const SENT = JSON.stringify(['send', 'chat test', 'sam', 'hello']);
  const OTHER = JSON.stringify(['delete', 'chat test', '', 'draft']);
  assert.match((await run(SENT, 'uncertain', [{ missing: [] }])).asked, /It was sent/);
  assert.match((await run(OTHER, 'done', [{ missing: [] }])).asked, /It was sent/);
  assert.equal((await run(SENT, 'done')).asked, '', 'on the record as sent: nothing to look for');
  // With neither the page nor the user to say that it went, it isn't called done.
  const unseen = (await run('', '')).result;
  assert.deepEqual([unseen.ok, unseen.say], [false, 'Sent hello, but I couldn’t tell whether it went through, so have a look.']);
});

test('a step nobody answered for ends the task as that, not as a no', async () => {
  const silent = { ok: false, unanswered: 'Click “Place your order”', text: 'The user was asked, and no answer came, so it wasn’t done.' };
  for (const step of [click('ref_1'), { calls: [{ name: 'batch', input: { actions: [{ tool: 'click', input: { ref: 'ref_1' } }, { tool: 'click', input: { ref: 'ref_2' } }] } }] }]) {
    const h = harness([step], { result: (tool) => (tool === 'click' ? silent : null) });
    const result = await runBrowserAgent({ goal: 'press it', host: h.host, model: h.model });
    assert.deepEqual([result.ok, result.unanswered, result.refused], [false, 'Click “Place your order”', undefined]);
    assert.equal(result.say, 'I needed your OK for this and no answer came, so I stopped there: Click “Place your order”.');
    assert.equal(h.acted.filter(([tool]) => tool === 'click').length, 1, 'and nothing after it');
  }
});

test('what an earlier go was unsure of on a site this one was never on isn’t looked for here', async () => {
  const effect = { key: JSON.stringify(['send', 'messages', 'sam', 'hello']), state: 'uncertain', label: 'Send “hello” to Sam' };
  for (const [been, looks] of [[false, 0], [true, 1]]) {
    const h = harness([done('It’s open.')], { verdicts: [{ missing: [] }] });
    h.host.been = () => been;
    const tried = { effects: [effect] };
    await runBrowserAgent({ goal: 'open the menu', host: h.host, model: h.model, tried });
    assert.equal(h.checks.length, looks);
    assert.equal(tried.effects[0].state, been ? 'done' : 'uncertain', 'and it stays on the record as it was');
  }
});

test('“it was sent” not to be seen leaves the press that was to send it unsure, though the check named only the one', async () => {
  const h = harness([done('Sent.'), done('Sent.'), done('Sent.')], { ways: [{ outcomes: [], done_when: [], paths: [way('his chat', { covers: [] })] }], verdicts: Array.from({ length: 3 }, () => ({ missing: [1], why: 'It asks “Send this to 40 people?”' })) });
  h.host.begin = async ({ effects }) => { effects.begin(JSON.stringify(['send', 'chat test', 'sam', 'hello']), 'Click “Send”'); };
  const tried = {};
  const result = await runBrowserAgent({ goal: 'open the chat and send him hello', host: h.host, model: h.model, plans: true, tried });
  assert.equal(result.ok, false);
  assert.equal(tried.effects[0].state, 'uncertain');
});

// ---------------------------------------------------------------------------------------------------------------------
// The look at whether a press went through, made for the hands (2026-12-24, the third review)
// ---------------------------------------------------------------------------------------------------------------------

const PRESS = { kind: 'send', label: 'Click “Send” (“hello” to Sam)', text: 'hello', facts: ['The box the message was in is empty again.'], news: '', before: 'Sam\nSend', after: 'Sam\nhello Undelivered\nSend' };
/** A task whose first click asks for the look, as agent-hands.js does, and what came of it. */
async function looking(reply, { limits = quick, stop = false, goal = 'press send' } = {}) {
  const h = harness([click('ref_1'), done('Sent.')]);
  const looks = [];
  const controller = new AbortController();
  const model = async (request) => {
    if (request.tools[0].name !== 'went' || request.tools.length !== 1) return h.model(request);
    looks.push(request);
    if (stop) controller.abort();
    const next = typeof reply === 'function' ? reply(looks.length) : reply;
    if (next instanceof Error) throw next;
    return { text: '', calls: next ? [{ id: 'w', name: 'went', input: next }] : [] };
  };
  let went;
  let answer;
  const act = h.host.act;
  h.host.begin = async (given) => { went = given.went; };
  h.host.act = async (tool, input, more) => { if (tool === 'click') answer = await went(PRESS); return act(tool, input, more); };
  const result = await runBrowserAgent({ goal, host: h.host, model, plans: true, signal: controller.signal, limits });
  return { h, looks, answer, result };
}

test('whether a press went through is one short call to the task’s own model, on the pill and in its budget', async () => {
  const { h, looks, answer } = await looking({ state: 'not_done', why: 'Marked “Undelivered”' });
  assert.deepEqual(answer, { state: 'not_done', why: 'Marked “Undelivered”', button: '' });
  assert.equal(looks.length, 1);
  assert.deepEqual([looks[0].effort, looks[0].maxOutputTokens, looks[0].maxElapsedMs], ['low', AGENT_LIMITS.checkTokens, AGENT_LIMITS.wentMs]);
  assert.match(looks[0].conversation[0].content[0].text, /<(page-[\w-]+)>[\s\S]*New on the page since the press:\n= Sam\n\+ hello Undelivered\n= Send[\s\S]*<\/\1>$/);
  assert.ok(h.statuses.includes('Checking it went through'));
  // It counts among the turns: with none left it isn't made, and with one gone the task pauses a turn sooner.
  const spent = await looking({ state: 'done', why: '' }, { limits: { ...quick, turns: 1 } });
  assert.deepEqual([spent.looks.length, spent.answer, spent.result.reason], [0, null, 'turn-budget']);
  const last = await looking({ state: 'done', why: '' }, { limits: { ...quick, turns: 2 } });
  assert.deepEqual([last.looks.length, last.answer.state, last.result.reason], [1, 'done', 'turn-budget']);
});

test('a look that can’t be had is no answer: unreadable, refused, held up at a limit, or stopped', async () => {
  for (const reply of [null, { state: 'yes, sent' }, Object.assign(new Error('Your key was refused.'), { status: 401 }), Object.assign(new Error('All saved models are rate-limited.'), { code: 'all_models_rate_limited', retryAfterMs: 40000 })]) {
    const { looks, answer } = await looking(reply);
    assert.deepEqual([looks.length, answer], [1, null]);
  }
  const busy = await looking((time) => (time === 1 ? Object.assign(new Error('overloaded'), { status: 529 }) : { state: 'done', why: 'In the chat' }));
  assert.deepEqual([busy.looks.length, busy.answer.state], [2, 'done'], 'a server’s hiccup is asked past once');
  const stopped = await looking({ state: 'done', why: '' }, { stop: true });
  assert.deepEqual([stopped.answer, stopped.result.cancelled], [null, true]);
});

test('what the look showed of a press that wasn’t seen to go goes to the check before “done”', async () => {
  const again = harness([click('ref_1'), done('Sent.')], { verdicts: [{ missing: [1] }] });
  let went;
  again.host.begin = async (given) => { went = given.went; given.effects.begin(JSON.stringify(['send', 'chat test', 'sam', 'hello']), PRESS.label); };
  again.host.act = async (tool) => { if (tool === 'click') await went(PRESS); return { ok: true, text: OUTLINE }; };
  const model = async (request) => (request.tools[0].name === 'went' ? { text: '', calls: [{ id: 'w', name: 'went', input: { state: 'not_done', why: 'Marked “Undelivered”' } }] } : again.model(request));
  await runBrowserAgent({ goal: 'press send', host: again.host, model, plans: true, limits: quick });
  assert.match(again.checks[0].conversation[0].content[0].text, /Pressed, but not known to have gone through: Click “Send” \(“hello” to Sam\) \(what the page showed: Marked “Undelivered”\)/);
});

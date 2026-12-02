import { test } from 'node:test';
import assert from 'node:assert/strict';
import { runBrowserAgent, agentSystemPrompt, AGENT_LIMITS } from '../jester-extension/src/background/browser-agent.js';

const PICTURE = { mimeType: 'image/jpeg', data: '/9j/fake' };
const OUTLINE = 'Page: Anagram Jam\nURL: https://anagram.test/solo\n\nbutton "Letter W" [ref_1]\nbutton "Letter E" [ref_2]\nbutton "Letter S" [ref_3]\nbutton "Letter T" [ref_4]\nbutton "Letter E" [ref_5]\nbutton "Letter R" [ref_6]\nbutton "Letter N" [ref_7]\nbutton "Check this try" [ref_8]';

/** A page that does what it's told and remembers it, and a model that replies from a script. */
function harness(replies, { failOn = () => null, answers = [] } = {}) {
  const acted = [];
  const asked = [];
  const statuses = [];
  const requests = [];
  const host = {
    act: async (tool, input, { status } = {}) => {
      acted.push([tool, input]);
      await status?.(input.ref ? `name of ${input.ref}` : '');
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
    requests.push(structuredClone(request.conversation));
    const next = typeof replies === 'function' ? replies(at++, request) : replies[at++];
    if (next instanceof Error) throw next;
    if (!next) throw new Error('The script ran out');
    return { text: next.text || '', calls: (next.calls || []).map((call, index) => ({ id: `c${at}-${index}`, ...call })), native: null };
  };
  return { host, model, acted, asked, statuses, requests };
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
  const h = harness([{ calls: [{ name: 'click', input: { ref: 'ref_1' } }] }, timeout]);
  const paused = await runBrowserAgent({ goal: 'press it', host: h.host, model: h.model });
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

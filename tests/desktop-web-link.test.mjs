/**
 * A task's part in Chrome over the real link, both halves of it (chrome-link.js, desktop-link.js), 2026-12-24: how it
 * ended there is how it ends here, and what was sent in one place is known in the other. Its review found a no, an
 * unanswered question and a Stop all coming back as a part that failed, and the part done again.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { createDesktopLink } from '../jester-extension/src/background/desktop-link.js';
import { disputed, runPlannedAgent } from '../desktop/src/main/agent/executor.js';
import { PLAN_SCHEMA, WEB_PLAN_SCHEMA } from '../desktop/src/main/agent/plan.js';
import { createChromeLink } from '../desktop/src/main/chrome-link.js';

const GOAL = 'message Sam on LinkedIn that I’m running late';
const NOTES = { snapshot: 1, app: { name: 'Notes', pid: 4 }, window: { title: 'Coffee' }, elements: [0, 1, 2, 3, 4, 5].map((id) => ({ id, role: 'button', label: `Tool ${id}`, depth: 3 })) };
const SENT = { key: '["send","linkedin com","sam","im running late"]', state: 'done', label: 'Send' };

/** The two halves joined. `task` is the extension's hands on a page; `answer`, the user's on Jester's pill. */
async function joined({ task, answer, now }) {
  const seen = { asked: [], tasks: [], plans: 0 };
  const event = { addListener() {} };
  let toExtension;
  let desk;
  const port = { postMessage: (message) => queueMicrotask(() => desk.message(structuredClone(message))), onMessage: { addListener: (heard) => { toExtension = heard; } }, onDisconnect: event, disconnect() {} };
  const store = { get: async () => ({}), set: async () => undefined };
  const chrome = { runtime: { connectNative: () => port, getManifest: () => ({ version: '0.5.0' }), lastError: null }, permissions: { contains: async () => true }, alarms: { clear() {}, create() {}, onAlarm: event }, storage: { session: store, local: store } };
  desk = createChromeLink({ version: '1', send: (message) => (queueMicrotask(() => toExtension(structuredClone(message))), true), onAsk: async (label) => (seen.asked.push(label), typeof answer === 'function' ? answer() : answer), ...(now ? { now } : {}) });
  const extension = createDesktopLink({ api: () => chrome, version: '0.5.0', settings: async () => ({}), task: (id, text, meant, options) => (seen.tasks.push({ text, meant, ...options }), task(extension, seen.tasks.length)), cancel() {}, request: async () => null });
  extension.start();
  for (let turn = 0; turn < 100 && !desk.linked; turn++) await new Promise((resolve) => setTimeout(resolve, 2));
  const plan = { task: 'Message', say: 'I told Sam.', outcomes: [GOAL], doneWhen: [], blocked: '', paths: [{ how: 'x', confidence: 0.9, steps: [{ label: 'Message Sam', action: 'web', what: GOAL, outcome: 1 }] }] };
  const run = (options = {}) => runPlannedAgent({
    goal: GOAL, platform: 'darwin', confirm: async () => assert.fail('nothing to ask here'), inquire: async () => null, web: (text, more) => desk.task(text, more),
    host: { observe: async () => ({ ok: true, snapshot: NOTES }), execute: async () => ({ ok: true, changed: true }), apart() {} },
    model: async ({ schema }) => (schema === PLAN_SCHEMA || schema === WEB_PLAN_SCHEMA ? ((seen.plans += 1), { json: plan }) : schema.properties?.question ? { json: { question: 'Go on?', options: ['Yes', 'Leave it'] } } : { json: { action: { action: 'finish', say: 'Done.', success: true } } }),
    ...options
  });
  return { seen, run };
}
/** An extension that asks before it sends, and one that says how it ended, or (an older one) doesn't. */
const asks = (says) => async (link) => {
  const yes = await link.ask('Send the message to Sam');
  return yes === true ? { ok: true, say: 'Sent.' } : { ok: false, say: 'Okay, I didn’t do that.', ...(says ? says(yes) : {}) };
};

test('a no in Chrome is the user’s no: nothing is asked again, by this extension or an older one', async () => {
  for (const says of [() => ({ declined: true }), null]) {
    const { seen, run } = await joined({ task: asks(says), answer: false });
    const result = await run();
    assert.deepEqual([result.ok, result.declined, seen.tasks.length, seen.asked.length, seen.plans], [false, true, 1, 1, 1]);
  }
});

test('a question in Chrome nobody answered waits for them, and is no “no”', async () => {
  const { seen, run } = await joined({ task: asks(null), answer: null });
  const result = await run();
  assert.deepEqual([result.ok, result.unanswered, result.declined, seen.tasks.length, seen.plans], [false, true, undefined, 1, 1]);
  assert.match(result.waiting, /Send the message to Sam/);
  assert.deepEqual(result.resume.refused, []);
});

test('stopped in Chrome, the task is stopped', async () => {
  const { seen, run } = await joined({ task: async () => ({ ok: false, say: '' }), answer: true });
  const result = await run();
  assert.deepEqual([result.ok, result.cancelled, seen.tasks.length, seen.plans], [false, true, 1, 1]);
});

test('what it sent just before it was cancelled is told to it on “keep going”; said not to have worked, as something that may have gone', async () => {
  for (const [from, state] of [[(resume) => resume, 'done'], [disputed, 'uncertain']]) {
    const controller = new AbortController();
    const { seen, run } = await joined({
      answer: true,
      task: async (link, time) => {
        if (time > 1) return { ok: true, say: 'It had gone.' };
        controller.abort();
        return { ok: false, say: '', tried: { struck: [], done: [], refused: [], effects: [SENT] } };
      }
    });
    const left = await run({ signal: controller.signal, resume: { effects: [{ key: '["send","messages","mom","im home"]', state: 'done', label: 'Send' }] } });
    assert.equal(left.cancelled, true);
    await new Promise((resolve) => setTimeout(resolve, 10));
    await run({ resume: from(left.resume) });
    assert.deepEqual(seen.tasks[1].tried.effects.map((one) => [JSON.parse(one.key)[2], one.state]).sort(), [['mom', state], ['sam', state]]);
  }
});

test('the time they take to answer Chrome’s question isn’t the task’s', async () => {
  let at = 1e9;
  const { seen, run } = await joined({ now: () => at, answer: () => ((at += 16 * 60_000), true), task: asks(null) });
  const result = await run({ now: () => at });
  assert.equal(result.ok, true, result.say);
  assert.equal(seen.tasks.length, 1);
  assert.ok(result.resume.spent < 60_000, 'sixteen minutes of waiting, and none of it counted');
});

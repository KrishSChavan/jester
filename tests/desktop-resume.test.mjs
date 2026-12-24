import test from 'node:test';
import assert from 'node:assert/strict';
import { disputed, runPlannedAgent } from '../desktop/src/main/agent/executor.js';
import { createActingLock, HOLD_MOST_MS } from '../desktop/src/main/acting-lock.js';
import { DESKTOP_LIMITS } from '../desktop/src/main/agent/loop.js';
import { PLAN_SCHEMA } from '../desktop/src/main/agent/plan.js';

const MESSAGES = {
  snapshot: 3,
  app: { name: 'Messages', pid: 9 },
  window: { title: 'Trisha Seth' },
  elements: [{ id: 0, role: 'textfield', label: 'Message', focused: true, depth: 5 }, { id: 1, role: 'button', label: 'Send', depth: 5 }]
};
const GOAL = 'text Trisha on my way, then open Notes';
const OUTCOMES = ['text Trisha on my way', 'open Notes'];
const PLAN = {
  task: 'Texting', say: 'Sent, and Notes is open.', outcomes: OUTCOMES, doneWhen: [], blocked: '',
  paths: [{ how: 'by hand', confidence: 0.9, steps: [{ label: 'Send it', action: 'write', text: 'On my way', enter: true, outcome: 1 }, { label: 'Open Notes', action: 'open_app', name: 'Notes', outcome: 2 }] }]
};
/** Messages in front; Notes opens once `opens` says so. */
function mac({ opens = () => true, sends = () => ({ ok: true, landed: true, changed: true }) } = {}) {
  const done = [];
  return {
    done,
    texts: () => done.filter((action) => action.action === 'type').length,
    host: {
      observe: async () => ({ ok: true, snapshot: MESSAGES }),
      execute: async (action) => {
        done.push(action);
        if (action.action === 'open_app') return opens() ? { ok: true } : { ok: false, missing: true, detail: 'No app called “Notes” is installed.' };
        return sends(action);
      }
    }
  };
}
const planner = (plan = PLAN) => {
  const asked = [];
  const model = async ({ schema, prompt }) => {
    if (schema === PLAN_SCHEMA) return asked.push(JSON.parse(prompt)), { json: plan };
    return { json: { action: { action: 'finish', say: 'I can’t.', success: false } } };
  };
  return { asked, model };
};
const run = (options) => runPlannedAgent({ goal: GOAL, platform: 'darwin', ...options });

test('nobody answering isn’t a no: nothing is done, it says what it’s waiting for, and going on asks again', async () => {
  const messages = mac();
  const { model } = planner();
  const waiting = await run({ host: messages.host, model, confirm: async () => null });
  assert.deepEqual([waiting.ok, waiting.unanswered, waiting.declined], [false, true, undefined]);
  assert.match(waiting.say, /^I’m waiting for your OK: .*keep going/);
  assert.equal(messages.texts(), 0);

  const asked = [];
  const { model: next, asked: plans } = planner();
  const on = await run({ host: messages.host, model: next, resume: waiting.resume, confirm: async ({ label }) => (asked.push(label), true) });
  assert.equal(on.ok, true);
  assert.equal(asked.length, 1, 'asked again, as nothing was sent');
  assert.doesNotMatch(asked[0], /may have done this already/);
  assert.equal(messages.texts(), 1);
  assert.match(plans[0].replan.hint, /waiting for your OK/, 'the planner knows where it stands');

  // A no is an answer: it's thought out afresh if they say "keep going", with only what was sent by then still known.
  const no = await run({ host: mac().host, model: planner().model, confirm: async () => false });
  assert.equal(no.declined, true);
  assert.deepEqual(no.resume, { why: no.say, effects: [], refused: [], answers: [], spent: 0 });
});

test('gone on with, what was sent isn’t sent again, whatever the new plan says', async () => {
  let installed = false;
  const messages = mac({ opens: () => installed });
  const stopped = await run({ host: messages.host, model: planner().model, confirm: async () => true });
  assert.equal(stopped.ok, false);
  assert.equal(messages.texts(), 1);
  assert.deepEqual(stopped.resume.finished, [1]);

  installed = true;
  // Reworded, and with its outcomes listed anew: it's still that text.
  const again = { ...PLAN, outcomes: ['open Notes', 'text Trisha on my way'], paths: [{ ...PLAN.paths[0], steps: [{ label: 'Text her', action: 'write', text: 'on my way!', enter: true, into: 'end', outcome: 2 }, { ...PLAN.paths[0].steps[1], outcome: 1 }] }] };
  const on = await run({ host: messages.host, model: planner(again).model, resume: stopped.resume, confirm: async () => assert.fail('it was sent: nothing to ask') });
  assert.equal(on.ok, true, on.say);
  assert.equal(messages.texts(), 1, 'sent once');
});

test('a send that may have gone through is asked about, saying so, before it’s done again', async () => {
  // The driver never answered: nobody knows whether it went.
  let dead = true;
  const messages = mac({ sends: () => { if (dead) throw new Error('the driver stopped answering'); return { ok: true, landed: true, changed: true }; } });
  const first = await run({ host: messages.host, model: planner().model, confirm: async () => true }).catch((err) => err);
  const effects = first.resume?.effects || [];
  assert.equal(effects[0]?.state, 'uncertain', JSON.stringify(first.say ?? String(first)));
  dead = false;
  const asked = [];
  await run({ host: messages.host, model: planner().model, resume: first.resume, confirm: async ({ label }) => (asked.push(label), false) });
  assert.match(asked[0], /^I may have done this already, and can’t tell\./);
});

test('he said done, and they say it didn’t work: nothing counts as finished, and a send is asked about before it’s repeated', async () => {
  const messages = mac();
  const done = await run({ host: messages.host, model: planner().model, confirm: async () => true });
  assert.equal(done.ok, true);
  const { model, asked: plans } = planner();
  const asked = [];
  const on = await run({ host: messages.host, model, resume: disputed(done.resume), confirm: async ({ label }) => (asked.push(label), true) });
  assert.equal(on.ok, true);
  assert.match(asked[0], /^I may have done this already/);
  assert.equal(messages.texts(), 2, 'they said yes to sending it again');
  assert.match(plans[0].replan.hint, /The user says it didn’t work/);
  assert.match(plans[0].replan.tried[0], /Send it, Open Notes/);
});

test('waiting for a yes isn’t the task’s time, and the turn at the computer outlasts any task', async () => {
  let clock = 0;
  const messages = mac();
  const slow = await run({ host: messages.host, model: planner().model, now: () => clock, confirm: async () => ((clock += DESKTOP_LIMITS.runBudgetMs * 2), true) });
  assert.equal(slow.ok, true, slow.say);
  assert.ok(HOLD_MOST_MS >= DESKTOP_LIMITS.runBudgetMs * 1.5);
  assert.ok(createActingLock());
});

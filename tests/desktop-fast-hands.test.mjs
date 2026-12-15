/**
 * Jester's hands made quicker after OpenAI's Skydive (2026-12-14): where a task's time goes (step-clock.js), the screen
 * watched after a step rather than slept on, no idle beats around a plan, steps done as the model writes them, and the
 * user taking over by moving the mouse.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { createStepClock, took } from '../desktop/src/main/agent/step-clock.js';

test('the step clock splits a task into reading, thinking, doing and the user’s answers', () => {
  let at = 1000;
  const clock = createStepClock(() => at);
  const mark = (phase, ms = 0) => {
    at += ms;
    return clock.mark({ phase });
  };
  assert.deepEqual(mark('planning'), {});
  assert.deepEqual(mark('plan', 900), { model: 900 }, 'the planner');
  assert.deepEqual(mark('step', 5), {});
  assert.deepEqual(mark('thinking'), {});
  assert.deepEqual(mark('seen', 40), { read: 40 });
  assert.deepEqual(mark('task', 1100), { model: 1100 }, 'the answer ends at what it led to');
  assert.deepEqual(mark('acting'), {});
  assert.deepEqual(mark('acted', 300), { act: 300 });
  // A sensitive step: asked first, then done. The wait is the user's, not the step's.
  assert.deepEqual(mark('thinking'), {});
  assert.deepEqual(mark('seen', 0), { read: 0 });
  assert.deepEqual(mark('asking', 800), { model: 800 });
  assert.deepEqual(mark('acting', 2000), { you: 2000 });
  assert.deepEqual(mark('acted', 200), { act: 200 });
  // The last answer (a finish) led to no step: it ends with the summary.
  mark('thinking');
  mark('seen', 30);
  at += 700;
  assert.equal(clock.summary(), '6.1 s: thinking 3.5 s, reading 70 ms, doing 500 ms, your answers 2.0 s');
  assert.deepEqual(clock.totals(), { total: 6075, read: 70, model: 3500, act: 500, you: 2000 });
});

test('times read as the log says them', () => {
  assert.equal(took(45.4), '45 ms');
  assert.equal(took(999), '999 ms');
  assert.equal(took(1000), '1.0 s');
  assert.equal(took(12345), '12.3 s');
  assert.equal(took(-5), '0 ms');
});

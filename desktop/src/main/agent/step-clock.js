/**
 * Where a task's time goes, read from the steps it reports (loop.js and executor.js onStep), for the log: reading the
 * screen, the model's answer, a step being done and watched, and the user's answer to a question.
 *
 * OpenAI's Skydive (2026-12-14) is timed by "how quickly the model can see new information and click based on what
 * it sees". This splits Jester's hands the same way, so a change to any one part shows in the log of a real task
 * rather than in a guess. Nothing here changes what a task does: it only listens.
 *
 * The phases come in this order: thinking (a look begins), seen (the screen is read), then whatever the model's
 * answer led to (task, acting, acted, invalid, asking); planning, then what the plan led to; acting, then acted;
 * asking, then whatever came after the answer. ready (a task's first read, got ready ahead of it or not: read-ahead.js)
 * and named (a control a plan named, waited for: executor.js) carry their own times.
 */

/** A length of time as the log says it: "45 ms", "1.2 s". */
export function took(ms) {
  const value = Math.max(0, Math.round(Number(ms) || 0));
  return value < 1000 ? `${value} ms` : `${(value / 1000).toFixed(1)} s`;
}

/**
 * @param {() => number} [now]
 * @returns {{mark:(step:object) => {read?:number, model?:number, act?:number, you?:number}, summary:() => string, totals:() => object}}
 */
export function createStepClock(now = Date.now) {
  const begun = now();
  const totals = { read: 0, model: 0, act: 0, you: 0 };
  /** The first read got ready ahead of the task: whether it was, and the time it saved (read-ahead.js). */
  const ahead = { tried: 0, hits: 0, saved: 0 };
  /** When a look began, until the screen's read. */
  let looking = null;
  /** When the model was asked (the screen read, or the planner called), until whatever its answer led to. */
  let asked = null;
  /** When a step began, until it's done. */
  let acting = null;
  /** When the user was asked, until whatever came after their answer. */
  let waiting = null;

  return {
    /** A step as it's reported: what's known now of how long its part took, in ms. */
    mark(step) {
      const at = now();
      const phase = step?.phase;
      const spent = {};
      // Whatever comes after a question came after its answer.
      if (waiting !== null && phase !== 'asking') {
        spent.you = at - waiting;
        waiting = null;
      }
      // Whatever comes after the model was asked is what its answer led to.
      if (asked !== null && phase !== 'seen' && phase !== 'planning' && phase !== 'ready') {
        spent.model = at - asked;
        asked = null;
      }
      if (phase === 'thinking') looking = at;
      else if (phase === 'seen') {
        if (looking !== null) spent.read = at - looking;
        looking = null;
        asked = at;
      } else if (phase === 'planning') asked = at;
      else if (phase === 'acting') acting = at;
      else if (phase === 'acted') {
        if (acting !== null) spent.act = at - acting;
        acting = null;
      } else if (phase === 'asking') {
        // Asked before a step is done (a confirmation): its wait isn't the step's.
        acting = null;
        if (waiting === null) waiting = at;
      } else if (phase === 'unseen') looking = null;
      else if (phase === 'ready') {
        ahead.tried += 1;
        if (step.hit) {
          ahead.hits += 1;
          ahead.saved += Math.max(0, Number(step.saved) || 0);
        } else if (Number.isFinite(step.read)) spent.read = step.read;
      } else if (phase === 'named' && Number.isFinite(step.waited)) spent.read = step.waited;
      for (const [part, ms] of Object.entries(spent)) totals[part] += Math.max(0, ms);
      return spent;
    },

    /**
     * The task's time so far, and its parts: "6.2 s: thinking 3.3 s, reading 0.4 s, doing 2.1 s". A part still open
     * (the model's last answer, which finished the task and led to no step) ends now.
     */
    summary() {
      const at = now();
      if (asked !== null) totals.model += Math.max(0, at - asked);
      if (acting !== null) totals.act += Math.max(0, at - acting);
      if (waiting !== null) totals.you += Math.max(0, at - waiting);
      asked = acting = waiting = null;
      const parts = [['thinking', totals.model], ['reading', totals.read], ['doing', totals.act], ['your answers', totals.you]].filter(([, ms]) => ms > 0).map(([name, ms]) => `${name} ${took(ms)}`);
      if (ahead.hits) parts.push(`read ahead, ${took(ahead.saved)} saved`);
      else if (ahead.tried) parts.push('read ahead, not used');
      return `${took(at - begun)}${parts.length ? `: ${parts.join(', ')}` : ''}`;
    },

    totals: () => ({ total: Math.max(0, now() - begun), ...totals, ...(ahead.tried ? { ahead: { ...ahead } } : {}) })
  };
}

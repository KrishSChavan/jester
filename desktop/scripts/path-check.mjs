/**
 * Does he finish, and is it the right thing? Twenty-two spoken tasks worked by the assistant's real planner, executor,
 * loop and host on a pretend Mac (pretend-mac.mjs), with the user's saved model for actions: the eight that ended
 * "not done" in the user's log of December 2026, put as they happened, eight ordinary ones, and six held out. What each ended as is
 * judged by the pretend Mac's own state, not by what he said.
 *
 *   npm run path-check                         every task once, eight at a time: about a minute
 *   npm run path-check -- --only spotify       those whose name has the word
 *   npm run path-check -- --runs 3             each three times
 *   npm run path-check -- --steps              every step he took
 *   npm run path-check -- --save before.json   the figures kept, to set beside another run's
 *
 * done: he said so, and it is. FALSE DONE: he said so, and it isn't. One he said he couldn't be sure of is not done. asked: it ended on a question of his. not done:
 * he said it wasn't. Seconds are thinking (real) and doing (what the real waits would have come to).
 *
 * Nothing on this computer is touched. Saved keys are sealed with the Mac's keychain, so this runs in Electron, as
 * Jester (see brain-check.mjs), and are never printed. A run is about 100 short requests to the model for actions.
 */

import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = fileURLToPath(import.meta.url);
const AT_ONCE = 8;
/** A task cut off here is not done: the whole check is to take about a minute. */
const TASK_MS = 75_000;

if (!process.versions.electron) {
  const { default: electron } = await import('electron');
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  const child = spawn(electron, [here, ...process.argv.slice(2)], { stdio: 'inherit', env });
  child.on('exit', (code) => process.exit(code ?? 1));
} else {
  const { app, safeStorage } = await import('electron');
  const { normaliseConnection } = await import('../../jester-extension/src/common/credentials.js');
  const { runPlannedAgent } = await import('../src/main/agent/executor.js');
  const { createDesktopHost } = await import('../src/main/agent/host.js');
  const { createModelJob } = await import('../src/main/model-jobs.js');
  const { pretendMac } = await import('./pretend-mac.mjs');
  const { TASKS } = await import('./path-tasks.mjs');

  // A model asked past its limit is written down to be left alone a while, where the app keeps its models: here, nowhere.
  // Without this, what came of too many runs at once was "chrome is not defined".
  globalThis.chrome ??= { storage: { local: { get: async () => ({}), set: async () => undefined, remove: async () => undefined } } };
  app.setName('Jester');
  app.setPath('userData', fs.mkdtempSync(path.join(os.tmpdir(), 'jester-path-check-')));
  const args = process.argv.slice(2);
  const option = (name, fallback) => (args.includes(name) ? args[args.indexOf(name) + 1] || fallback : fallback);
  const ONLY = option('--only', '').toLowerCase();
  const RUNS = Math.max(1, Number(option('--runs', 1)) || 1);

  function savedModels() {
    const file = path.join(os.homedir(), 'Library/Application Support/Jester/storage-local.json');
    const sealed = JSON.parse(fs.readFileSync(file, 'utf8')).modelConnections?.sealed;
    if (!sealed) return [];
    return JSON.parse(safeStorage.decryptString(Buffer.from(sealed, 'base64'))).flatMap((entry) => {
      try {
        return [{ id: entry.id, ...normaliseConnection(entry) }];
      } catch {
        return [];
      }
    });
  }

  async function attempt(task, saved) {
    const mac = pretendMac(task.mac());
    const host = createDesktopHost({ ...mac.host });
    const model = createModelJob({ job: 'act', local: async () => ({ model: '', uses: [] }), keepAlive: '1m', saved: async () => saved });
    const steps = [];
    const asked = [];
    const controller = new AbortController();
    let cut = false;
    const timer = setTimeout(() => ((cut = true), controller.abort()), TASK_MS);
    const began = performance.now();
    let result;
    try {
      result = await runPlannedAgent({
        goal: task.said,
        ...(task.meant ? { meant: task.meant } : {}),
        ...(task.web
          ? {
              web: async (text, { meant }) => {
                mac.world.said.web = [...(mac.world.said.web || []), meant];
                steps.push(`in Chrome: ${meant}`);
                mac.world.front = mac.world.app('Google Chrome');
                return task.web(meant);
              }
            }
          : {}),
        host,
        model,
        platform: 'darwin',
        signal: controller.signal,
        now: mac.now,
        wait: mac.wait,
        confirm: async ({ label }) => {
          asked.push(`OK? ${label}`);
          return task.allow ? task.allow(label) : true;
        },
        inquire: async ({ question, options }) => {
          asked.push(question);
          return task.answer ? task.answer(question, options || []) : null;
        },
        onStep: (step) => {
          if (step.phase === 'acted') steps.push(`${step.ok ? 'did' : 'couldn’t'}: ${step.label}${step.detail ? ` (${step.detail})` : ''}`);
          else if (step.phase === 'plan') steps.push(`plan: ${step.labels.join(' → ')}`);
          else if (step.phase === 'paths') steps.push(`paths: ${step.paths.join(' | ')}`);
          else if (step.phase === 'ahead') steps.push(`done already: ${step.labels.join(' → ')}`);
          else if (['replanning', 'switching', 'invalid', 'unseen'].includes(step.phase)) steps.push(`${step.phase}: ${step.why || step.detail || ''}`);
        }
      });
    } catch (err) {
      result = { ok: false, say: `broke: ${err.message}`, calls: 0, actions: 0 };
    } finally {
      clearTimeout(timer);
    }
    const right = !!task.right(mac.world) && (!task.says || task.says.test(result.say || ''));
    const ended = cut ? 'cut off' : result.ok ? (right ? 'done' : result.unconfirmed ? 'not done' : 'FALSE DONE') : result.unanswered || result.waiting ? 'asked' : 'not done';
    return { name: task.name, old: !!task.old, held: !!task.held, ended, right, say: result.say, calls: result.calls ?? 0, actions: result.actions ?? 0, thinking: (performance.now() - began) / 1000, doing: mac.waited() / 1000, questions: asked, steps };
  }

  app.whenReady().then(async () => {
    app.dock?.hide();
    const saved = savedModels();
    const used = saved.find((connection) => connection.uses?.includes('act'));
    if (!used) {
      console.log('No saved model for actions (Settings › Models).');
      return app.exit(1);
    }
    const queue = Array.from({ length: RUNS }, () => TASKS.filter((task) => !ONLY || task.name.includes(ONLY))).flat();
    console.log(`${queue.length} tasks · ${used.provider} ${used.model}`);
    const results = [];
    const began = performance.now();
    await Promise.all(
      Array.from({ length: AT_ONCE }, async () => {
        for (let task = queue.shift(); task; task = queue.shift()) results.push(await attempt(task, saved));
      })
    );
    const order = new Map(TASKS.map((task, index) => [task.name, index]));
    results.sort((a, b) => order.get(a.name) - order.get(b.name));
    for (const one of results) {
      console.log(`${one.ended.padEnd(10)} ${one.name.padEnd(20)} ${String(one.calls).padStart(2)} calls ${String(one.actions).padStart(2)} steps  ${one.thinking.toFixed(1).padStart(5)} s thinking ${one.doing.toFixed(1).padStart(5)} s doing  ${JSON.stringify(one.say).slice(0, 150)}`);
      if (args.includes('--steps')) for (const line of [...one.questions.map((question) => `asked: ${question}`), ...one.steps]) console.log(`             ${line.slice(0, 220)}`);
    }
    for (const [name, group] of [['the eight that failed', results.filter((one) => one.old)], ['ordinary', results.filter((one) => !one.old && !one.held)], ['held out', results.filter((one) => one.held)]]) {
      if (!group.length) continue;
      const count = (ended) => group.filter((one) => one.ended === ended).length;
      const mean = (key) => (group.reduce((sum, one) => sum + one[key], 0) / (group.length || 1)).toFixed(1);
      console.log(`${name}: ${count('done')}/${group.length} done · ${count('asked')} asked · ${count('not done') + count('cut off')} not done · ${count('FALSE DONE')} false done · mean ${mean('calls')} calls, ${mean('thinking')} s thinking, ${mean('doing')} s doing`);
    }
    console.log(`in ${((performance.now() - began) / 1000).toFixed(0)} s`);
    const file = option('--save', '');
    if (file) fs.writeFileSync(path.resolve(file), JSON.stringify(results, null, 1));
    app.exit(0);
  });
}

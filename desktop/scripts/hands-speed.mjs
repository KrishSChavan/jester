/**
 * How soon a step's first action is known, against how long its whole reply takes: the desktop assistant's own step
 * prompt (prompt.js, screen.js) on made-up screens, sent to the user's saved Claude key as the app sends it, the reply
 * read as it's written (model-client.js onCall) and each action noted the moment its object is whole
 * (stream-steps.js). After OpenAI's Skydive (2026-12-14), which acts on what it has before the rest has come: what
 * that's worth here is the gap between "first action" and "whole reply" on every step.
 *
 *   npm run hands-speed                                  the saved Claude model(s), three tries of each screen
 *   npm run hands-speed -- --models claude-sonnet-5-5,claude-haiku-5-5   others of the saved key's models
 *   npm run hands-speed -- --trials 5
 *
 * Nothing is done on this computer: the screens are made up and the actions only noted. Saved keys are sealed with
 * the Mac's keychain, so this runs in Electron, as Jester (see brain-check.mjs). Keys are never printed. A run is
 * about 9 short requests to each model, well under a cent on Claude Haiku and a few cents on Sonnet.
 */

import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = fileURLToPath(import.meta.url);

if (!process.versions.electron) {
  const { default: electron } = await import('electron');
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  const child = spawn(electron, [here, ...process.argv.slice(2)], { stdio: 'inherit', env });
  child.on('exit', (code) => process.exit(code ?? 1));
} else {
  const { app, safeStorage } = await import('electron');
  const { normaliseConnection } = await import('../../jester-extension/src/common/credentials.js');
  const { normalizeModelConfig, requestModel } = await import('../../jester-extension/src/background/model-client.js');
  const { createMemory } = await import('../../jester-extension/src/common/task-memory.js');
  const { DESKTOP_SCHEMA, systemPrompt } = await import('../src/main/agent/prompt.js');
  const { SCREEN_LIMITS, screenText } = await import('../src/main/agent/screen.js');
  const { followReply } = await import('../src/main/agent/stream-steps.js');
  const { validateTurn } = await import('../src/main/agent/actions.js');

  app.setName('Jester');
  app.setPath('userData', fs.mkdtempSync(path.join(os.tmpdir(), 'jester-hands-speed-')));
  const args = process.argv.slice(2);
  const option = (name, fallback) => {
    const at = args.indexOf(name);
    return at >= 0 && args[at + 1] ? args[at + 1] : fallback;
  };
  const TRIALS = Math.max(1, Number(option('--trials', 3)) || 3);
  const MODELS = option('--models', '').split(',').map((model) => model.trim()).filter(Boolean);

  const frame = (x, y, w = 80, h = 24) => ({ x, y, w, h });
  /** Made-up screens, shaped as jester-driver reads them. */
  const SCREENS = [
    {
      goal: 'type hello from Jester in the new document',
      snapshot: {
        snapshot: 1,
        app: { name: 'TextEdit', pid: 501 },
        window: { title: 'Untitled', frame: frame(200, 100, 800, 600) },
        elements: [
          { id: 0, role: 'button', label: 'Close', frame: frame(210, 108, 14, 14) },
          { id: 1, role: 'popup', label: 'Paragraph Styles', value: 'Body', frame: frame(220, 140, 120, 22) },
          { id: 2, role: 'popup', label: 'Font Family', value: 'Helvetica', frame: frame(350, 140, 140, 22) },
          { id: 3, role: 'checkbox', label: 'Bold', frame: frame(560, 140, 24, 22) },
          { id: 4, role: 'checkbox', label: 'Italic', frame: frame(590, 140, 24, 22) },
          { id: 5, role: 'textarea', label: '', value: '', focused: true, frame: frame(200, 180, 800, 520) }
        ]
      }
    },
    {
      goal: 'open Calculator and work out 15 percent of 80',
      snapshot: {
        snapshot: 2,
        app: { name: 'Calculator', pid: 502 },
        window: { title: 'Calculator', frame: frame(500, 200, 232, 320) },
        elements: [
          { id: 0, role: 'text', label: '0', frame: frame(510, 230, 210, 50) },
          ...['AC', '±', '%', '÷', '7', '8', '9', '×', '4', '5', '6', '−', '1', '2', '3', '+', '0', '.', '='].map((label, index) => ({ id: index + 1, role: 'button', label, frame: frame(510 + (index % 4) * 56, 290 + Math.floor(index / 4) * 46, 50, 40) }))
        ]
      }
    },
    {
      goal: 'click on the Hermes Agent result',
      snapshot: {
        snapshot: 3,
        app: { name: 'Google Chrome', pid: 503 },
        window: { title: 'Hermes agent - Google Search - Google Chrome', frame: frame(0, 25, 1440, 875) },
        elements: [
          { id: 0, role: 'textfield', label: 'Address and search bar', value: 'google.com/search?q=hermes+agent', frame: frame(200, 60, 900, 28) },
          { id: 1, role: 'combobox', label: 'Search', value: 'hermes agent', frame: frame(180, 120, 600, 40) },
          ...Array.from({ length: 30 }, (_, index) => ({ id: 2 + index, role: 'link', label: index === 17 ? 'Hermes Agent: an open agent by Nous Research' : `Result ${index + 1}: Hermes ${['bags', 'paris', 'scarves', 'perfume', 'belts'][index % 5]} and more`, frame: frame(180, 200 + index * 60, 600, 24) })),
          { id: 40, role: 'link', label: 'Next', frame: frame(500, 2100, 40, 20) }
        ]
      }
    }
  ];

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

  const median = (values) => {
    const sorted = [...values].sort((a, b) => a - b);
    return sorted.length ? sorted[Math.floor(sorted.length / 2)] : NaN;
  };

  /** One step, as loop.js asks it, timed: when the first action was whole, and when the reply had ended. */
  async function step(config, screen) {
    const system = systemPrompt('darwin', { see: false });
    const memory = createMemory(screen.goal);
    const rest = { originalGoal: screen.goal, memory: { subgoal: memory.subgoal, constraints: memory.constraints, facts: memory.facts, completed: [], recent: [] } };
    const prompt = JSON.stringify({ ...rest, screen: screenText(screen.snapshot, { goal: screen.goal, chars: SCREEN_LIMITS.chars }) });
    const started = performance.now();
    let firstPiece = null;
    const firsts = [];
    const follow = followReply((action) => firsts.push({ action, at: performance.now() - started }));
    const reply = await requestModel({
      config,
      system,
      prompt,
      schema: DESKTOP_SCHEMA,
      asCall: true,
      onCall: (name, sofar) => {
        firstPiece ??= performance.now() - started;
        follow.take(name, sofar);
      }
    });
    const total = performance.now() - started;
    const turn = validateTurn(reply.json);
    const same = firsts.length > 0 && JSON.stringify(firsts[0].action) === JSON.stringify(turn.actions[0]);
    return { total, firstPiece, firstAction: firsts[0]?.at ?? null, streamed: firsts.length, actions: turn.actions.length, same, out: reply.usage?.output_tokens ?? null, first: turn.actions[0] };
  }

  app.whenReady().then(async () => {
    const saved = savedModels().filter((connection) => connection.provider === 'anthropic');
    if (!saved.length) {
      console.log('No saved Claude key (Settings › Models): this measures Claude, whose replies stream as tool calls.');
      app.quit();
      return;
    }
    const base = saved.find((connection) => connection.uses?.includes('act')) || saved[0];
    const models = MODELS.length ? MODELS : [...new Set(saved.map((connection) => connection.model))];
    for (const model of models) {
      const config = normalizeModelConfig({ ...base, model });
      console.log(`\nClaude · ${model}`);
      const gaps = [];
      const totals = [];
      const firstActions = [];
      for (const screen of SCREENS) {
        for (let trial = 0; trial < TRIALS; trial += 1) {
          try {
            const seen = await step(config, screen);
            totals.push(seen.total);
            if (seen.firstAction !== null) {
              firstActions.push(seen.firstAction);
              gaps.push(seen.total - seen.firstAction);
            }
            console.log(`  ${screen.snapshot.app.name.padEnd(13)} whole reply ${Math.round(seen.total)} ms · first action ${seen.firstAction === null ? 'not streamed' : `${Math.round(seen.firstAction)} ms`} · ${seen.actions} action${seen.actions === 1 ? '' : 's'}${seen.out ? ` · ${seen.out} tokens out` : ''}${seen.firstAction !== null && !seen.same ? ' · STREAMED ≠ FINAL' : ''} · ${JSON.stringify(seen.first)}`);
          } catch (err) {
            console.log(`  ${screen.snapshot.app.name.padEnd(13)} failed: ${String(err?.message || err).slice(0, 160)}`);
          }
        }
      }
      console.log(`  median: whole reply ${Math.round(median(totals))} ms · first action ${Math.round(median(firstActions))} ms · done sooner by ${Math.round(median(gaps))} ms a step (${firstActions.length}/${totals.length} streamed)`);
    }
    app.quit();
  });
}

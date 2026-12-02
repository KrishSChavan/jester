import { test } from 'node:test';
import assert from 'node:assert/strict';
import { checkInput, agentTools, BATCHABLE } from '../jester-extension/src/common/agent-tools.js';
import { createRealInput, parseCombo, keyForCharacter } from '../jester-extension/src/background/real-input.js';

test('a tool call is held to its shape, with what to fix said plainly', () => {
  assert.deepEqual(checkInput('click', { ref: ' ref_9 ' }), { ref: 'ref_9', button: 'left', clicks: 1 });
  assert.deepEqual(checkInput('click', { coordinate: [10, 20], clicks: 2, modifiers: 'cmd+shift' }, { vision: true }),
    { point: [10, 20], button: 'left', clicks: 2, modifiers: 'cmd+shift' });
  assert.throws(() => checkInput('click', { coordinate: [10, 20] }), /need a screenshot/, 'no coordinates for a model that can’t see');
  assert.throws(() => checkInput('click', { ref: 'ref_1', coordinate: [1, 2] }, { vision: true }), /not both/);
  assert.throws(() => checkInput('click', {}), /Say what to click/);
  assert.throws(() => checkInput('click', { ref: 'ref_1', selector: '#x' }), /“selector” isn't one of them/);
  assert.throws(() => checkInput('click', { ref: 'ref_1', modifiers: 'hyper' }), /modifiers are shift/);
  assert.deepEqual(checkInput('read_page', {}), { filter: 'visible' });
  assert.throws(() => checkInput('screenshot', {}), /can't read pictures/);
  assert.deepEqual(checkInput('type', { text: '  two  spaces ', clear: true }), { text: '  two  spaces ', clear: true }, 'typed text kept exactly');
  assert.deepEqual(checkInput('key', { keys: 'cmd+a  Backspace' }), { keys: 'cmd+a Backspace', repeat: 1 });
  assert.deepEqual(checkInput('scroll', { direction: 'down' }), { direction: 'down', amount: 5 });
  assert.deepEqual(checkInput('set_value', { ref: 'ref_3', value: true }), { ref: 'ref_3', value: 'true' });
  assert.throws(() => checkInput('navigate', { url: 'javascript:alert(1)' }), /HTTP or HTTPS/);
  assert.throws(() => checkInput('navigate', {}), /Give url, or go/);
  assert.deepEqual(checkInput('navigate', { go: 'back' }), { go: 'back' });
  assert.deepEqual(checkInput('tabs', { op: 'switch', tabId: 4 }), { op: 'switch', tabId: 4 });
  assert.throws(() => checkInput('tabs', { op: 'switch' }), /Switch needs a tab ID/);
  assert.deepEqual(checkInput('ask_user', { question: 'Which  profile?', options: ['Krish', 'Krish', 'Sandeep'], about: 'Hulu profile' }),
    { question: 'Which profile?', options: ['Krish', 'Sandeep'], about: 'Hulu profile' });
  assert.throws(() => checkInput('finish', { say: 'Done.' }), /success must be true or false/);
  assert.throws(() => checkInput('run_javascript', { code: 'x' }), /no tool called/);
  assert.throws(() => checkInput('click', { __unreadable: '{' }), /weren't valid JSON/);
});

test('a batch is checked whole before anything runs, and holds only steps on the page', () => {
  const batch = checkInput('batch', { actions: [{ tool: 'click', input: { ref: 'ref_1' } }, { tool: 'key', input: { keys: 'Enter' } }] });
  assert.deepEqual(batch.actions, [{ tool: 'click', input: { ref: 'ref_1', button: 'left', clicks: 1 } }, { tool: 'key', input: { keys: 'Enter', repeat: 1 } }]);
  assert.throws(() => checkInput('batch', { actions: [{ tool: 'click', input: { ref: 'ref_1' } }, { tool: 'click', input: { ref: 'x' } }] }), /Step 2 \(click\): ref must be/);
  assert.throws(() => checkInput('batch', { actions: [{ tool: 'finish', input: { say: 'x', success: true } }] }), /can't be in a batch/);
  assert.throws(() => checkInput('batch', { actions: [{ tool: 'batch', input: { actions: [] } }] }), /can't be in a batch/);
  assert.throws(() => checkInput('batch', { actions: Array(31).fill({ tool: 'wait', input: { seconds: 1 } }) }), /at most 30/);
  assert.ok(!BATCHABLE.includes('ask_user') && !BATCHABLE.includes('tabs'));
});

test('no tool runs script in a page, and a model that can’t see is offered no picture tools', () => {
  const seeing = agentTools({ vision: true }).map((tool) => tool.name);
  assert.ok(seeing.includes('screenshot') && seeing.includes('zoom'));
  assert.ok(!seeing.some((name) => /javascript|script|eval/i.test(name)));
  const blind = agentTools({ vision: false });
  assert.ok(!blind.some((tool) => ['screenshot', 'zoom'].includes(tool.name)));
  assert.ok(!JSON.stringify(blind).includes('"coordinate"'), 'nor coordinates to give');
});

test('keys as a keyboard sends them: letters, shifted punctuation, shortcuts, and the Mac’s editing commands', () => {
  assert.deepEqual(keyForCharacter('w'), { key: 'w', code: 'KeyW', keyCode: 87, text: 'w', shift: false });
  assert.deepEqual(keyForCharacter('W'), { key: 'W', code: 'KeyW', keyCode: 87, text: 'W', shift: true });
  assert.deepEqual(keyForCharacter('?'), { key: '?', code: 'Slash', keyCode: 191, text: '?', shift: true });
  assert.deepEqual(keyForCharacter('!'), { key: '!', code: 'Digit1', keyCode: 49, text: '!', shift: true });
  assert.equal(keyForCharacter('é'), null);
  assert.deepEqual(parseCombo('Enter'), { key: 'Enter', code: 'Enter', keyCode: 13, text: '\r', modifiers: 0, commands: [] });
  const selectAll = parseCombo('cmd+a', { mac: true });
  assert.deepEqual([selectAll.modifiers, selectAll.text, selectAll.commands], [4, '', ['selectAll']], 'a shortcut types nothing');
  assert.deepEqual(parseCombo('shift+Tab').modifiers, 8);
  assert.deepEqual(parseCombo('ctrl++').key, '+');
  assert.equal(parseCombo('F5').keyCode, 116);
  assert.throws(() => parseCombo('cmd+a+b'), /more than one key/);
  assert.throws(() => parseCombo('Hyperspace'), /Unknown key/);
  assert.throws(() => parseCombo('cmd+'), /no key/);
});

function fakeDebugger({ failFirst = null } = {}) {
  const calls = [];
  let failed = false;
  return {
    calls,
    api: {
      attach: async (target) => { calls.push(['attach', target.tabId]); },
      detach: async (target) => { calls.push(['detach', target.tabId]); },
      sendCommand: async (target, method, params) => {
        if (failFirst && !failed && method === failFirst) { failed = true; throw new Error('Debugger is not attached to the tab with id: 1.'); }
        calls.push([method, params]);
        return method === 'Page.captureScreenshot' ? { data: 'JPEG' } : {};
      },
      onDetach: { addListener: () => undefined }
    }
  };
}

test('a press as a mouse makes one, the page told it has the focus, and a double click counts up', async () => {
  const fake = fakeDebugger();
  const input = createRealInput({ api: () => fake.api });
  assert.equal(await input.ensure(1), true);
  await input.click(1, 100, 200, { count: 2, settleMs: 0 });
  assert.deepEqual(fake.calls.find(([method]) => method === 'Emulation.setFocusEmulationEnabled')[1], { enabled: true });
  const mouse = fake.calls.filter(([method]) => method === 'Input.dispatchMouseEvent').map(([, p]) => [p.type, p.button, p.buttons, p.clickCount]);
  assert.deepEqual(mouse, [['mouseMoved', 'none', 0, undefined], ['mousePressed', 'left', 1, 1], ['mouseReleased', 'left', 0, 1],
    ['mousePressed', 'left', 1, 2], ['mouseReleased', 'left', 0, 2]]);
  await input.click(1, 5, 5, { button: 'right', settleMs: 0 });
  assert.equal(fake.calls.filter(([, p]) => p?.type === 'mousePressed').at(-1)[1].buttons, 2);
});

test('typing goes a key at a time with text, shift for capitals, and inserted where no key types it', async () => {
  const fake = fakeDebugger();
  const input = createRealInput({ api: () => fake.api });
  await input.ensure(1);
  await input.type(1, 'Wé!');
  const sent = fake.calls.filter(([method]) => method.startsWith('Input.')).map(([method, p]) => method === 'Input.insertText' ? ['insert', p.text] : [p.type, p.key, p.modifiers, p.text]);
  assert.deepEqual(sent, [['keyDown', 'W', 8, 'W'], ['keyUp', 'W', 8, undefined], ['insert', 'é'], ['keyDown', '!', 8, '!'], ['keyUp', '!', 8, undefined]]);
  await input.combo(1, 'cmd+a', { mac: true });
  const [down] = fake.calls.filter(([method]) => method === 'Input.dispatchKeyEvent').slice(-2);
  assert.deepEqual([down[1].type, down[1].commands, down[1].modifiers], ['rawKeyDown', ['selectAll'], 4]);
});

test('a debugger dropped mid-task is attached again and the command sent once more', async () => {
  const fake = fakeDebugger({ failFirst: 'Input.dispatchMouseEvent' });
  const input = createRealInput({ api: () => fake.api });
  await input.ensure(1);
  await input.hover(1, 3, 4);
  assert.deepEqual(fake.calls.filter(([method]) => method === 'attach').length, 2);
  assert.ok(fake.calls.some(([method, p]) => method === 'Input.dispatchMouseEvent' && p.x === 3));
});

test('a screenshot is the clip asked for, as JPEG', async () => {
  const fake = fakeDebugger();
  const input = createRealInput({ api: () => fake.api });
  await input.ensure(1);
  assert.equal(await input.capture(1, { clip: { x: 0, y: 40, width: 1400, height: 875, scale: 0.5 }, quality: 75 }), 'JPEG');
  const [, params] = fake.calls.find(([method]) => method === 'Page.captureScreenshot');
  assert.deepEqual(params, { format: 'jpeg', quality: 75, captureBeyondViewport: false, fromSurface: true, clip: { x: 0, y: 40, width: 1400, height: 875, scale: 0.5 } });
});

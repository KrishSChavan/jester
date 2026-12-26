import test from 'node:test';
import assert from 'node:assert/strict';
import { GUIDE_ACTIONS, validateGuideTurn } from '../desktop/src/main/agent/actions.js';
import { createDesktopHost, RIPPLE_LEAD_MS } from '../desktop/src/main/agent/host.js';
import { GUIDE_LIMITS, pointHold, POINT_HOLD, runDesktopAgent, runGuide, SHOWN_MS } from '../desktop/src/main/agent/loop.js';
import { GUIDE_SCHEMA, guidePrompt } from '../desktop/src/main/agent/prompt.js';
import { brainPrompt } from '../desktop/src/main/brain.js';
import { createTools, SHOW_OFFER, SHOW_YES, showYes } from '../desktop/src/main/mcp/tools.js';
import { createRemoteHands } from '../desktop/src/main/remote-hands.js';
import { createCloudLink, parseCloudLink } from '../desktop/src/main/cloud-link.js';
import { createWebGateway } from '../desktop/src/main/web-gateway.js';

const frame = (x, y, w = 80, h = 30) => ({ x, y, w, h });
/** Control Center open over System Settings, as jester-driver lists it. */
const SETTINGS = {
  snapshot: 21,
  app: { name: 'System Settings', pid: 70 },
  window: { title: 'Focus', frame: frame(0, 0, 900, 700) },
  elements: [
    { id: 0, role: 'button', label: 'Focus', frame: frame(220, 120) },
    { id: 1, role: 'switch', label: 'Do Not Disturb', checked: false, frame: frame(600, 180, 40, 24) },
    { id: 2, role: 'button', label: 'Send', frame: frame(500, 600) },
    { id: 3, role: 'text', label: 'No place on screen' }
  ]
};

/** Marks as overlay.js draws them, recorded. */
function recordingMarks() {
  const drawn = [];
  let made = 0;
  return {
    drawn,
    marks: {
      ripple: (point) => drawn.push(['ripple', point]),
      mark: (box, options = {}) => {
        const id = options.id || `m${(made += 1)}`;
        drawn.push(['mark', id, box, options]);
        return id;
      },
      unmark: (id) => drawn.push(['unmark', id]),
      clear: () => drawn.push(['clear'])
    }
  };
}

function scriptedDriver(answers = {}) {
  const calls = [];
  return {
    calls,
    driver: {
      call: async (cmd, params) => {
        calls.push([cmd, params]);
        const answer = answers[cmd];
        if (typeof answer === 'function') return answer(params, calls);
        return answer ?? {};
      }
    }
  };
}
const hostOn = (driver, extra = {}) =>
  createDesktopHost({ driver, activate: async () => undefined, openApp: async () => ({ ok: true, text: '' }), openUrl: async () => undefined, dispatch: async () => ({ ok: true }), wait: async () => undefined, platform: 'darwin', ...extra });

test('show mode takes only pointing, bringing its app forward and looking from its model: never a click, a key or text', () => {
  assert.deepEqual(GUIDE_ACTIONS, ['point', 'bring', 'find', 'screenshot', 'finish']);
  assert.deepEqual(validateGuideTurn({ action: { action: 'bring', app: ' Spotify ' } }).actions, [{ action: 'bring', app: 'Spotify' }]);
  assert.throws(() => validateGuideTurn({ action: { action: 'bring', app: 'Spotify', then: 'click' } }), /bring takes app only/);
  assert.deepEqual(validateGuideTurn({ task: 'Showing Focus', action: { action: 'point', id: 0, say: '  Click   Focus.  ' } }).actions, [{ action: 'point', id: 0, say: 'Click Focus.' }]);
  assert.deepEqual(validateGuideTurn({ action: { action: 'find', query: 'do not disturb' } }).actions, [{ action: 'find', query: 'do not disturb' }]);
  assert.equal(validateGuideTurn({ action: { action: 'finish', say: 'That’s it.', success: true } }).actions[0].action, 'finish');
  for (const bad of [
    { action: { action: 'click', id: 0 } },
    { action: { action: 'type', id: 1, text: 'hi' } },
    { action: { action: 'press', keys: 'enter' } },
    { action: { action: 'open_app', name: 'System Settings' } },
    { action: { action: 'menu', path: 'File > New' } },
    { action: { action: 'scroll', direction: 'down' } },
    { actions: [{ action: 'point', id: 0, say: 'Here.' }] },
    { action: { action: 'point', id: 0 } },
    { action: { action: 'point', id: 0, say: 'x'.repeat(161) } },
    { action: { action: 'point', id: 0, say: 'Here.', click: true } },
    { action: { action: 'point', id: -1, say: 'Here.' } }
  ]) {
    assert.throws(() => validateGuideTurn(bad), Error, JSON.stringify(bad));
  }
  const prompt = guidePrompt('darwin', { most: 4 });
  assert.match(prompt, /never click, type or press keys/);
  assert.match(prompt, /no more than 4 controls/);
  assert.doesNotMatch(prompt, /screenshot:/, 'a picture is offered only when one can be taken and read');
  assert.match(guidePrompt('darwin', { see: true }), /screenshot:/);
  assert.deepEqual(GUIDE_SCHEMA.properties.action.anyOf.map((one) => one.properties.action.enum[0]), ['point', 'bring', 'find', 'screenshot', 'finish']);
});

test('how long a point is held grows with its sentence, within bounds', () => {
  assert.equal(pointHold('Here.'), POINT_HOLD.least);
  assert.equal(pointHold('word '.repeat(12)), 12 * POINT_HOLD.perWord);
  assert.equal(pointHold('word '.repeat(80)), POINT_HOLD.most);
});

test('the host ripples where a click lands, before it lands', async () => {
  const { drawn, marks } = recordingMarks();
  const order = [];
  const { driver } = scriptedDriver({ act: (params) => (order.push(['act', params.action]), {}) });
  const host = hostOn(driver, { marks: { ...marks, ripple: (point) => (order.push(['ripple', point]), marks.ripple(point)) } });
  const result = await host.execute({ action: 'click', id: 0 }, SETTINGS);
  assert.equal(result.ok, true);
  assert.deepEqual(order[0], ['ripple', { x: 260, y: 135 }], 'the middle of the control, first');
  assert.ok(order.some(([what, how]) => what === 'act' && how === 'press'), 'then pressed');
  assert.equal(drawn.filter(([what]) => what === 'ripple').length, 1);
  // A host with nothing to draw on still clicks, and one whose drawing throws is no failed step.
  assert.equal((await hostOn(scriptedDriver().driver).execute({ action: 'click', id: 0 }, SETTINGS)).ok, true);
  const broken = { ...marks, ripple: () => { throw new Error('overlay gone'); } };
  assert.equal((await hostOn(scriptedDriver().driver, { marks: broken }).execute({ action: 'click', id: 0 }, SETTINGS)).ok, true);
});

test('a click’s ripple plays before the press that hides the overlays: drawn, then a moment, then the press', async () => {
  const order = [];
  const { driver } = scriptedDriver({ act: (params) => (order.push(['act', params.action]), {}) });
  const marks = { ...recordingMarks().marks, ripple: () => order.push(['ripple']) };
  const host = hostOn(driver, {
    marks,
    wait: async (ms) => order.push(['wait', ms]),
    // As main.js's overlays.whileHidden: the overlays go while an accessibility call runs.
    quietly: async (task) => (order.push(['hidden']), task())
  });
  assert.equal((await host.execute({ action: 'click', id: 0 }, SETTINGS)).ok, true);
  const rippled = order.findIndex(([what]) => what === 'ripple');
  const waited = order.findIndex(([what, ms]) => what === 'wait' && ms === RIPPLE_LEAD_MS);
  const hidden = order.findIndex(([what]) => what === 'hidden');
  assert.ok(rippled >= 0 && waited > rippled && hidden > waited, JSON.stringify(order));
  assert.ok(RIPPLE_LEAD_MS >= 150 && RIPPLE_LEAD_MS < 380, 'most of the 380 ms ring is seen, and the click isn’t held long');
  // Nothing to draw on: no wait before a click.
  const bare = [];
  await hostOn(scriptedDriver().driver, { wait: async (ms) => bare.push(ms) }).execute({ action: 'click', id: 0 }, SETTINGS);
  assert.equal(bare.includes(RIPPLE_LEAD_MS), false);
});

test('an outline is held on what a question is about, and taken down with it; show points are numbered, the earlier dimmed', () => {
  const { drawn, marks } = recordingMarks();
  const host = hostOn(scriptedDriver().driver, { marks });
  const release = host.hold({ action: 'click', id: 2 }, SETTINGS, 'Press “Send” in System Settings');
  assert.deepEqual(drawn.at(-1), ['mark', 'm1', SETTINGS.elements[2].frame, { label: 'Press “Send” in System Settings', tone: 'ask' }]);
  release();
  assert.deepEqual(drawn.at(-1), ['unmark', 'm1']);
  // A key or a menu command has no control of its own to outline.
  const none = host.hold({ action: 'press', keys: 'cmd+return' }, SETTINGS, 'Press ⌘↩');
  none();
  assert.equal(drawn.length, 2);

  assert.deepEqual(host.point(SETTINGS, 0, 'Click Focus.'), { ok: true, name: 'Focus' });
  assert.deepEqual(drawn.at(-1), ['mark', 'm2', SETTINGS.elements[0].frame, { label: 'Click Focus.', step: 1, tone: 'show' }]);
  assert.deepEqual(host.point(SETTINGS, 1, 'Turn on Do Not Disturb.'), { ok: true, name: 'Do Not Disturb' });
  const last = drawn.slice(-2);
  assert.deepEqual(last[0], ['mark', 'm2', SETTINGS.elements[0].frame, { step: 1, tone: 'done', id: 'm2' }], 'the first, dimmed');
  assert.deepEqual(last[1], ['mark', 'm3', SETTINGS.elements[1].frame, { label: 'Turn on Do Not Disturb.', step: 2, tone: 'show' }]);
  assert.match(host.point(SETTINGS, 3, 'Here.').detail, /no place on screen/);
  assert.match(host.point(SETTINGS, 9, 'Here.').detail, /no element 9/);
  // Kept up a while once the show's over, and gone when the next task begins.
  host.unmark(SHOWN_MS);
  assert.deepEqual(drawn.slice(-2).map(([, id, , options]) => [id, options.ms]), [['m2', SHOWN_MS], ['m3', SHOWN_MS]]);
  host.begin();
  assert.deepEqual(drawn.at(-1), ['clear']);
  assert.match(hostOn(scriptedDriver().driver).point(SETTINGS, 0, 'Here.').detail, /Nothing can be drawn/);
});

test('a sensitive step’s question holds the outline on its control until it’s answered', async () => {
  const events = [];
  let read = 0;
  const host = {
    begin() {},
    observe: async () => ((read += 1), { ok: true, snapshot: SETTINGS }),
    hold: (action, snapshot, label) => (events.push(['hold', action.id, label]), () => events.push(['release'])),
    execute: async () => (events.push(['execute']), { ok: true })
  };
  const replies = [{ action: { action: 'click', id: 2 } }];
  const model = async () => ({ json: replies.shift() || { action: { action: 'finish', say: 'Stopped.', success: false } } });
  const result = await runDesktopAgent({ goal: 'send it', host, model, verify: false, platform: 'darwin', wait: async () => undefined, confirm: async ({ label }) => (events.push(['asked', label]), false) });
  assert.equal(result.declined, true);
  assert.deepEqual(events.map(([what]) => what), ['hold', 'asked', 'release'], 'up before the question, down once it’s answered; nothing done on a no');
  assert.match(events[0][2], /Send/);
});

/** A host for show mode: reads, points, and records anything else it's asked to do. */
function guideHost({ points = true } = {}) {
  const did = [];
  return {
    did,
    host: {
      begin: () => did.push(['begin']),
      observe: async () => ({ ok: true, snapshot: SETTINGS }),
      ...(points ? { point: (snapshot, id, say) => (did.push(['point', id, say]), { ok: true, name: snapshot.elements.find((one) => one.id === id)?.label || '' }) } : {}),
      unmark: (ms) => did.push(['unmark', ms]),
      execute: async (action, snapshot) => (did.push(['execute', action.action]), action.action === 'find' ? { ok: true, detail: '1 found', found: ['[1] switch "Do Not Disturb"'], snapshot } : { ok: true })
    }
  };
}

test('show mode points at each control in turn, holds each to be read, and never acts', async () => {
  const { did, host } = guideHost();
  const waits = [];
  const prompts = [];
  const replies = [
    { task: 'Showing Do Not Disturb', action: { action: 'find', query: 'do not disturb' } },
    { action: { action: 'point', id: 0, say: 'Click Focus on the left.' } },
    // A click is refused, and never reaches the host.
    { action: { action: 'click', id: 1 } },
    { action: { action: 'point', id: 0, say: 'Click Focus again.' } },
    { action: { action: 'point', id: 1, say: 'Then turn on this switch for Do Not Disturb.' } },
    { action: { action: 'finish', say: 'Focus, then the Do Not Disturb switch.', success: true } }
  ];
  const steps = [];
  const result = await runGuide({
    goal: 'turn on Do Not Disturb',
    host,
    model: async ({ prompt, schema }) => {
      prompts.push(JSON.parse(prompt));
      assert.equal(schema, GUIDE_SCHEMA);
      return { json: replies.shift() };
    },
    confirm: async () => assert.fail('nothing is asked'),
    platform: 'darwin',
    wait: async (ms) => waits.push(ms),
    onStep: (step) => steps.push(step)
  });
  assert.equal(result.ok, true);
  assert.equal(result.say, 'Focus, then the Do Not Disturb switch.');
  assert.deepEqual(result.shown, [{ name: 'Focus', say: 'Click Focus on the left.' }, { name: 'Do Not Disturb', say: 'Then turn on this switch for Do Not Disturb.' }]);
  assert.deepEqual(did.filter(([what]) => what === 'execute'), [['execute', 'find']], 'only a look reached the host');
  assert.deepEqual(did.filter(([what]) => what === 'point').map(([, id]) => id), [0, 1], 'the same control isn’t pointed at twice');
  assert.deepEqual(waits, [pointHold('Click Focus on the left.'), pointHold('Then turn on this switch for Do Not Disturb.')]);
  assert.deepEqual(did.at(-1), ['unmark', SHOWN_MS], 'kept up while they’re asked about doing it');
  assert.equal(prompts[0].howTo, 'turn on Do Not Disturb');
  assert.deepEqual(prompts[2].shown, ['Click Focus on the left.']);
  assert.match(prompts[3].lastResult.detail, /not usable/, 'told the click was no part of showing');
  assert.match(prompts[4].lastResult.detail, /already pointed at that one/);
  assert.ok(steps.some((step) => step.phase === 'acting' && step.label === 'Click Focus on the left.'), 'the sentence is the pill’s line');
  assert.ok(steps.some((step) => step.phase === 'task' && step.caption === 'Showing Do Not Disturb'));
});

test('show mode stops at its most points, when stopped, and where nothing can be drawn', async () => {
  const most = guideHost();
  let n = 0;
  const many = await runGuide({ goal: 'x', host: most.host, most: 2, model: async () => ({ json: { action: { action: 'point', id: n++ % 2, say: `Step ${n}.` } } }), platform: 'darwin', wait: async () => undefined });
  assert.equal(many.ok, true);
  assert.equal(many.shown.length, 2);
  assert.equal(many.say, 'Step 1. Step 2.', 'its sentences, when it didn’t sum up');

  const controller = new AbortController();
  const stopped = guideHost();
  const cut = await runGuide({ goal: 'x', host: stopped.host, signal: controller.signal, model: async () => ({ json: { action: { action: 'point', id: 0, say: 'Here.' } } }), platform: 'darwin', wait: async () => controller.abort() });
  assert.equal(cut.cancelled, true);
  assert.deepEqual(stopped.did.at(-1), ['unmark', 0], 'taken down at once');

  const blind = guideHost({ points: false });
  const none = await runGuide({ goal: 'x', host: blind.host, model: async () => ({ json: { action: { action: 'point', id: 0, say: 'Here.' } } }), platform: 'darwin', wait: async () => undefined });
  assert.equal(none.ok, false);
  assert.match(none.say, /can’t draw on your screen/);

  const silly = guideHost();
  const nonsense = await runGuide({ goal: 'x', host: silly.host, model: async () => ({ json: { action: { action: 'press', keys: 'enter' } } }), platform: 'darwin', wait: async () => undefined });
  assert.equal(nonsense.ok, false);
  assert.equal(nonsense.calls, GUIDE_LIMITS.invalid + 1);
  assert.equal(silly.did.some(([what]) => what === 'execute'), false);
});

test('show_me shows, then offers, and only a yes does it, as use_computer would', async () => {
  const runs = [];
  const asked = [];
  const shownAs = [];
  const answers = [SHOW_YES, 'No', null, 'yes but not now'];
  const tools = createTools({
    show: async (how, more) => (shownAs.push([how, more]), { ok: true, text: 'Focus, then the switch.', shown: [{ name: 'Focus', say: 'Click Focus.' }, { name: 'Do Not Disturb', say: 'Turn on this switch.' }] }),
    run: async (text, more) => (runs.push([text, more]), { outcome: { ok: true, text: 'Do Not Disturb is on.' } }),
    inquire: async (question) => (asked.push(question), answers.shift())
  });
  assert.ok(tools.defs({}).some((one) => one.name === 'show_me'));
  assert.equal(tools.defs({ computer: false }).some((one) => one.name === 'show_me'), false);
  assert.equal(createTools({ run: async () => ({ outcome: null }) }).defs({}).some((one) => one.name === 'show_me'), false, 'not offered where nothing can point (another app’s MCP)');

  const yes = await tools.call('show_me', { how: 'turn on Do Not Disturb', app: 'System Settings' }, { said: 'how do I turn on do not disturb' });
  assert.deepEqual(shownAs[0], ['In System Settings: turn on Do Not Disturb', { said: 'how do I turn on do not disturb' }]);
  assert.deepEqual(asked[0], { question: SHOW_OFFER, options: [SHOW_YES, 'No'] });
  assert.equal(runs.length, 1);
  assert.equal(runs[0][0], 'In System Settings: turn on Do Not Disturb');
  assert.equal(runs[0][1].where, 'computer');
  assert.equal(runs[0][1].said, '', 'done as the task, not their question');
  assert.equal(yes.ok, true);
  assert.equal(yes.untrusted, true);
  assert.match(yes.text, /1\. Click Focus\. 2\. Turn on this switch\..*said yes.*It worked/);

  for (const why of [/they said: “No”/, /didn’t answer/, /they said: “yes but not now”/]) {
    const left = await tools.call('show_me', { how: 'turn on Do Not Disturb' }, {});
    assert.match(left.text, why);
    assert.equal(runs.length, 1, 'nothing done');
  }

  // Nothing pointed at: no offer from here, his model says it in words.
  const nothing = createTools({ show: async () => ({ ok: false, text: 'It’s in Control Center, at the top right.' }), inquire: async () => assert.fail('not asked'), run: async () => assert.fail('not run') });
  assert.match((await nothing.call('show_me', { how: 'x' }, {})).text, /couldn’t point at it.*Control Center/);
  // An older Mac, and no hands at all.
  const old = createTools({ show: async () => ({ ok: false, off: true, text: 'My app on your Mac is older.' }) });
  assert.match((await old.call('show_me', { how: 'x' }, {})).text, /^My app on your Mac is older\. Tell them how/);
  assert.match((await createTools({}).call('show_me', { how: 'x' }, {})).text, /Nothing can be pointed out/);
  const stopped = createTools({ show: async () => ({ ok: false, stopped: true, text: '' }) });
  assert.equal((await stopped.call('show_me', { how: 'x' }, {})).stopped, true);
});

test('a yes to doing it is a yes in their words, never one with a no in it', () => {
  for (const yes of [SHOW_YES, 'yes', 'Yeah, go ahead', 'sure', 'Sure.', 'please do it', 'okay, do it', 'yes please', 'ok sure', 'Jester, go for it', 'Yes do it please']) assert.equal(showYes(yes), true, yes);
  for (const no of ['No', 'nope', 'not now', 'yes but don’t', 'I’ll do it myself', '', null, 'maybe', 'yes?']) assert.equal(showYes(no), false, String(no));
});

test('thanks or a "got it" after being shown is never a yes to doing it: only the whole of what’s said, a yes', async () => {
  // The reviewer's list (2026-12-17): each of these once ran the task.
  const thanks = ['okay thanks', 'OK, got it.', 'yeah I see it', 'sure, I can manage', 'please show me again', 'yep got it thanks', 'Ok I will', 'yes that helps', 'okay', 'got it'];
  for (const said of thanks) assert.equal(showYes(said), false, said);
  const runs = [];
  const tools = createTools({
    show: async () => ({ ok: true, text: '', shown: [{ name: 'Do Not Disturb', say: 'Turn on this switch.' }] }),
    run: async (text) => (runs.push(text), { outcome: { ok: true, text: 'Done.' } }),
    inquire: async () => 'okay thanks'
  });
  const left = await tools.call('show_me', { how: 'turn on Do Not Disturb' }, {});
  assert.match(left.text, /they said: “okay thanks”, so nothing was done/);
  assert.deepEqual(runs, [], 'nothing done on a thank-you');
});

test('show_me asks nothing once they’ve gone on to something else, and does nothing on an answer that comes after', async () => {
  const runs = [];
  const asked = [];
  let moved = false;
  const tools = createTools({
    show: async () => ((moved = true), { ok: true, text: '', shown: [{ name: 'Do Not Disturb', say: 'Turn on this switch.' }] }),
    run: async (text) => (runs.push(text), { outcome: { ok: true, text: 'Done.' } }),
    inquire: async (question) => (asked.push(question), 'yes')
  });
  // A newer turn ("what's the weather?") came while it was pointing: no "Want me to do it?" out of nowhere.
  const stale = await tools.call('show_me', { how: 'turn on Do Not Disturb' }, { moved: () => moved });
  assert.equal(stale.stopped, true);
  assert.match(stale.text, /gone on to something else.*weren’t asked.*nothing was done/);
  assert.deepEqual(asked, []);
  assert.deepEqual(runs, []);
  // Moved on while the question waited: the yes isn't this question's, and nothing is done.
  let during = false;
  const waiting = createTools({
    show: async () => ({ ok: true, text: '', shown: [{ name: 'Do Not Disturb', say: 'Turn on this switch.' }] }),
    run: async (text) => (runs.push(text), { outcome: { ok: true, text: 'Done.' } }),
    inquire: async () => ((during = true), 'yes')
  });
  assert.equal((await waiting.call('show_me', { how: 'turn on Do Not Disturb' }, { moved: () => during })).stopped, true);
  assert.deepEqual(runs, []);
  // Still the same turn: asked, and a yes does it.
  const still = await waiting.call('show_me', { how: 'turn on Do Not Disturb' }, { moved: () => false });
  assert.equal(still.ok, true);
  assert.equal(runs.length, 1);
});

test('his prompt sends "how do I" on the computer to show_me, and doing it to use_computer', () => {
  const prompt = brainPrompt({ facts: '', known: '', live: '', bracketed: '', abilities: '' });
  assert.match(prompt, /how to do something on their computer.*show_me points it out on their screen/);
  assert.match(prompt, /When they ask you to do it, that's use_computer/);
  assert.match(prompt, /use_computer, show_me, use_browser, search_web, find_videos or find_pictures always begins/);
});

const KEY = 'show-me-test-key-0123456';
const until = async (check, ms = 3000) => {
  const end = Date.now() + ms;
  while (!check()) {
    if (Date.now() > end) throw new Error('timed out');
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
};

test('on a server, show_me is the Mac’s to show: asked over the link, and an older Mac is said plainly', async (t) => {
  const hands = createRemoteHands();
  const gateway = createWebGateway({
    key: KEY,
    port: 0,
    onMessage: async () => null,
    onStorage: async () => null,
    onConnect: (client) => client.role === 'mac' && hands.join(client),
    onClose: (client) => hands.leave(client),
    onOther: (client, frame) => hands.frame(client, frame)
  });
  const port = await gateway.ready;
  let older = false;
  const frames = [];
  const link = createCloudLink({
    link: parseCloudLink(`http://127.0.0.1:${port}/?key=${KEY}`),
    onVoice: () => undefined,
    onPlay: () => undefined,
    handsState: () => ({ running: false, asking: false, abilities: { computer: 'Mac' } }),
    idleSeconds: () => 1,
    onHands: async (frame) => {
      frames.push(frame);
      if (frame.op !== 'show' || older) throw new Error(`Not something the Mac does: ${frame.op}`);
      return { ok: true, text: 'Focus, then the switch.', shown: [{ name: 'Focus', say: 'Click Focus.' }, { say: '' }] };
    }
  });
  t.after(() => {
    link.close();
    gateway.close();
  });
  await until(() => hands.connected);
  const came = await hands.commands.show('turn on Do Not Disturb', { said: 'how do I turn on do not disturb' });
  assert.deepEqual(came, { ok: true, text: 'Focus, then the switch.', shown: [{ name: 'Focus', say: 'Click Focus.' }] });
  assert.equal(frames[0].op, 'show');
  assert.equal(frames[0].text, 'turn on Do Not Disturb');
  older = true;
  const old = await hands.commands.show('turn on Do Not Disturb');
  assert.equal(old.off, true);
  assert.match(old.text, /older/);
  // With no Mac at all, it says so.
  const alone = createRemoteHands();
  assert.match((await alone.commands.show('x')).text, /isn’t connected/);
});

test('how-to in an app behind others: a running one is brought forward without a word, then pointed at', async () => {
  // 2026-12-17: "show me how to make a new playlist in Spotify" with VS Code in front ended "Spotify isn't in front".
  const opened = [];
  const asked = [];
  const host = hostOn(scriptedDriver({ snapshot: SETTINGS }).driver, {
    appState: async (name) => ({ name, running: true }),
    openApp: async (name) => (opened.push(name), { ok: true, text: `Opened ${name}` })
  });
  const brought = await host.bring(SETTINGS, 'Spotify', { ask: async (label) => (asked.push(label), true) });
  assert.equal(brought.ok, true);
  assert.deepEqual(opened, ['Spotify']);
  assert.deepEqual(asked, [], 'running: no question');

  const { did, host: guide } = guideHost();
  guide.bring = async (snapshot, app, { ask }) => (did.push(['bring', app]), { ok: true, detail: `${app} is in front now.`, snapshot });
  const replies = [
    { task: 'Showing a new playlist', action: { action: 'bring', app: 'Spotify' } },
    { action: { action: 'point', id: 0, say: 'Click Create at the top left.' } },
    { action: { action: 'finish', say: 'Create, then Playlist.', success: true } }
  ];
  const prompts = [];
  const result = await runGuide({ goal: 'make a new playlist in Spotify', host: guide, model: async ({ prompt }) => (prompts.push(JSON.parse(prompt)), { json: replies.shift() }), confirm: async () => assert.fail('nothing asked'), platform: 'darwin', wait: async () => undefined });
  assert.equal(result.ok, true);
  assert.deepEqual(did.filter(([what]) => what === 'bring' || what === 'point').map(([what, x]) => [what, x]), [['bring', 'Spotify'], ['point', 0]]);
  assert.match(prompts[1].lastResult.detail, /Spotify is in front now/);
  assert.match(guidePrompt('darwin'), /bring that app first/);
});

test('how-to in an app that isn’t open: asked first; yes opens it, no opens nothing; one not installed isn’t asked about', async () => {
  for (const answer of [true, false]) {
    const opened = [];
    const asked = [];
    const host = hostOn(scriptedDriver({ snapshot: SETTINGS }).driver, {
      appState: async () => ({ name: 'Spotify', running: false }),
      openApp: async (name) => (opened.push(name), { ok: true, text: '' })
    });
    const brought = await host.bring(SETTINGS, 'spotify', { ask: async (label) => (asked.push(label), answer) });
    assert.deepEqual(asked, ['Spotify isn’t open. Want me to open it']);
    assert.equal(brought.ok, answer);
    assert.deepEqual(opened, answer ? ['Spotify'] : []);
    if (!answer) assert.equal(brought.declined, true);
  }
  const asked = [];
  const missing = hostOn(scriptedDriver().driver, { appState: async () => ({ name: 'Spotlfy', running: false, missing: true }), openApp: async () => assert.fail('not opened') });
  const none = await missing.bring(SETTINGS, 'Spotlfy', { ask: async (label) => (asked.push(label), true) });
  assert.equal(none.missing, true);
  assert.deepEqual(asked, []);
  // Not knowing whether it's open (no appState): asked, as one that isn't.
  const unknown = hostOn(scriptedDriver({ snapshot: SETTINGS }).driver, { openApp: async () => ({ ok: true, text: '' }) });
  const said = [];
  await unknown.bring(SETTINGS, 'Spotify', { ask: async (label) => (said.push(label), false) });
  assert.equal(said.length, 1);

  // Through runGuide: the question is the task's own (confirm), and a no ends with where it is.
  const { did, host: guide } = guideHost();
  guide.bring = async (snapshot, app, { ask }) => ((await ask(`${app} isn’t open. Want me to open it`)) ? { ok: true, detail: 'in front', snapshot } : { ok: false, declined: true, detail: `The user didn’t want ${app} opened.` });
  const questions = [];
  const replies = [{ action: { action: 'bring', app: 'Spotify' } }, { action: { action: 'finish', say: 'In Spotify, click Create, then Playlist.', success: false } }];
  const prompts = [];
  const result = await runGuide({ goal: 'make a playlist in Spotify', host: guide, model: async ({ prompt }) => (prompts.push(JSON.parse(prompt)), { json: replies.shift() }), confirm: async ({ label }) => (questions.push(label), false), platform: 'darwin', wait: async () => undefined });
  assert.deepEqual(questions, ['Spotify isn’t open. Want me to open it']);
  assert.match(prompts[1].lastResult.detail, /didn’t want Spotify opened.*Finish/);
  assert.equal(result.say, 'In Spotify, click Create, then Playlist.');
  assert.equal(did.some(([what]) => what === 'point'), false);
});

test('the real voice runner says whether an app is open, and the assistant hands it to its host', async () => {
  const source = (await import('node:fs')).readFileSync(new URL('../desktop/src/main/main.js', import.meta.url), 'utf8');
  assert.match(source, /appState: \(name\) => voiceRunner\.appState\(name\)/);
});

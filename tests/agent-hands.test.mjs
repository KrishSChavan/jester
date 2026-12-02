import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createAgentHands, jpegSize, shotScale, pagePoint } from '../jester-extension/src/background/agent-hands.js';

/** A JPEG's first bytes, enough for its size: start of image, then a baseline frame header. */
function jpeg(width, height) {
  return Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x04, 0x00, 0x00, 0xff, 0xc0, 0x00, 0x11, 0x08, height >> 8, height & 255, width >> 8, width & 255, 3, 0, 0, 0, 0]).toString('base64');
}

function setup({ about = {}, view = {}, approve = true, answer = null, observe = null } = {}) {
  const calls = [];
  const asked = [];
  let url = 'https://anagram.test/solo';
  const page = {
    point: ({ ref }) => ref === 'ref_404' ? { ok: false, gone: true, detail: 'ref_404 is no longer on the page. Read the page again for current refs.' }
      : { ok: true, x: 120.5, y: 300, name: `Letter ${ref === 'ref_5' ? 'E' : 'W'}`, role: 'button' },
    about: (message) => ({ ok: true, category: 'browse', label: 'Letter E', ref: message.where?.ref || 'ref_5', role: 'button', name: 'Letter E', agentId: 'p1.a', chooser: false, field: false,
      ...(typeof about === 'function' ? about(message) : about) }),
    view: () => ({ ok: true, width: 1400, height: 875, scrollX: 0, scrollY: 120, docWidth: 1400, docHeight: 3000, dpr: 2, visible: true, url, masks: [], ...view }),
    layer: () => ({ ok: true }),
    pointForAgent: ({ id }) => ({ ok: true, x: 640, y: 222, name: id === 'p1.k' ? 'Krish' : 'Sandeep', ref: 'ref_77' }),
    read: () => ({ ok: true, text: 'button "Letter E" [ref_5]', url, links: ['https://anagram.test/help'] })
  };
  const chrome = {
    tabs: {
      get: async (id) => ({ id, url, status: 'complete' }),
      query: async () => [{ id: 7 }],
      sendMessage: async (tabId, message) => { calls.push(['page', message.op, message]); return page[message.op]?.(message) ?? { ok: false, detail: 'unknown' }; }
    },
    scripting: { executeScript: async () => [] }
  };
  const realInput = {
    ensure: async () => true,
    click: async (tabId, x, y, options) => { calls.push(['click', x, y, options]); },
    hover: async (tabId, x, y) => { calls.push(['hover', x, y]); },
    type: async (tabId, text) => { calls.push(['type', text]); },
    combo: async (tabId, combo) => { calls.push(['combo', combo]); },
    wheel: async (tabId, x, y, dx, dy) => { calls.push(['wheel', x, y, dx, dy]); },
    drag: async () => { calls.push(['drag']); },
    capture: async (tabId, options) => { calls.push(['capture', options]); return jpeg(Math.round(options.clip.width * options.clip.scale * 2), Math.round(options.clip.height * options.clip.scale * 2)); }
  };
  const seen = [];
  const hands = createAgentHands({ realInput, chrome, pageScripts: ['a.js', 'b.js', 'content.js'], boundary: async () => 'entertainment',
    approve: async (run, label) => { asked.push(label); return approve; },
    question: async (run, question, options) => { asked.push({ question, options }); return answer; },
    execute: async (run, action) => ({ ok: true, detail: `ran ${action.action}` }),
    observe: async () => observe || { ok: false },
    pageAccess: async () => '', cover: async (data, rects, scale) => { calls.push(['cover', rects, scale]); return data; },
    seen: (run, addresses) => seen.push(...addresses), mac: true });
  const run = { tabId: 7, goal: 'play the medium daily jam', signal: new AbortController().signal, abort: () => { run.aborted = true; }, ways: [], chose: [] };
  return { hands, run, calls, asked, seen, setUrl: (next) => { url = next; } };
}

test('a ref is pressed where the page says it can be, the cursor going there first, and said back by name', async () => {
  const { hands, run, calls } = setup();
  const named = [];
  const result = await hands.act(run, 'click', { ref: 'ref_5', button: 'left', clicks: 1 }, { status: (name) => named.push(name) });
  assert.equal(result.ok, true);
  assert.equal(result.text, 'Clicked button “Letter E” [ref_5].');
  assert.deepEqual(named, ['Letter E']);
  const order = calls.filter(([kind, op]) => kind === 'click' || op === 'layer' || op === 'about').map(([kind, op, message]) => kind === 'click' ? 'press' : op === 'layer' ? (message.options.cursor?.press ? 'ripple' : 'glide') : op);
  assert.deepEqual(order, ['about', 'glide', 'ripple', 'press']);
  assert.deepEqual(calls.find(([kind]) => kind === 'click').slice(1, 3), [120.5, 300]);
});

test('a gone ref is said to be gone, and nothing is pressed', async () => {
  const { hands, run, calls } = setup();
  const result = await hands.act(run, 'click', { ref: 'ref_404', button: 'left', clicks: 1 });
  assert.equal(result.ok, false);
  assert.equal(result.gone, true);
  assert.ok(!calls.some(([kind]) => kind === 'click'));
});

test('something sensitive is asked about first; a no stops the task and presses nothing', async () => {
  const { hands, run, calls, asked } = setup({ about: { category: 'sensitive', name: 'Buy now', label: 'Buy now' }, approve: false });
  const result = await hands.act(run, 'click', { ref: 'ref_5', button: 'left', clicks: 1 });
  assert.deepEqual(asked, ['Click “Buy now”']);
  assert.equal(result.refused, true);
  assert.equal(run.aborted, true);
  assert.ok(!calls.some(([kind]) => kind === 'click'));
});

test('a password or payment field is refused for typing, whatever the boundary', async () => {
  const { hands, run, calls } = setup({ about: () => ({ ok: false, sensitive: true, detail: 'Sensitive fields are not available to the agent' }) });
  const result = await hands.act(run, 'type', { text: 'hunter2', clear: false });
  assert.equal(result.ok, false);
  assert.match(result.text, /only the user types there/);
  assert.ok(!calls.some(([kind]) => kind === 'type'));
});

test('a screenshot is fitted to about 1,500 tokens, and a coordinate in it lands on the page in page pixels', async () => {
  const { hands, run, calls } = setup();
  const shot = await hands.act(run, 'screenshot', {});
  const capture = calls.find(([kind]) => kind === 'capture')[1];
  assert.deepEqual(capture.clip, { x: 0, y: 120, width: 1400, height: 875, scale: shotScale(1400, 875, 2) });
  const size = jpegSize(shot.image.data);
  assert.ok(size.width <= 1568 && size.width * size.height <= 1150000 + 2000, JSON.stringify(size));
  assert.match(shot.text, new RegExp(`Screenshot of the page, ${size.width}×${size.height}\\.`));
  // The middle of the picture is the middle of the page.
  await hands.act(run, 'click', { point: [size.width / 2, size.height / 2], button: 'left', clicks: 1 });
  const [, x, y] = calls.find(([kind]) => kind === 'click');
  assert.ok(Math.abs(x - 700) < 1 && Math.abs(y - 437.5) < 1, `${x}, ${y}`);
  const outside = await hands.act(run, 'click', { point: [size.width + 50, 10], button: 'left', clicks: 1 });
  assert.match(outside.text, /outside the latest screenshot/);
});

test('password fields are greyed out of a screenshot before it goes anywhere', async () => {
  const { hands, run, calls } = setup({ view: { masks: [{ x: 10, y: 20, w: 200, h: 30 }] } });
  const shot = await hands.act(run, 'screenshot', {});
  const [, rects, scale] = calls.find(([kind]) => kind === 'cover');
  assert.deepEqual(rects, [{ x: 10, y: 20, w: 200, h: 30 }]);
  assert.ok(Math.abs(scale - jpegSize(shot.image.data).width / 1400) < 1e-9);
  assert.match(shot.text, /greyed out/);
});

test('keys the page listens to, with no field focused, need no say-so; an unknown key presses none of them', async () => {
  const { hands, run, calls, asked } = setup({ about: (message) => ({ category: 'browse', name: '', field: false, kind: message.kind }) });
  const typed = await hands.act(run, 'type', { text: 'western', clear: false });
  assert.equal(typed.ok, true);
  assert.match(typed.text, /no field had the focus: the page got the keys/);
  assert.deepEqual(asked, []);
  assert.deepEqual(calls.filter(([kind]) => kind === 'type'), [['type', 'western']]);
  const bad = await hands.act(run, 'key', { keys: 'Enter Hyperspace', repeat: 1 });
  assert.equal(bad.ok, false);
  assert.ok(!calls.some(([kind]) => kind === 'combo'), 'not even the Enter before it');
});

test('a profile picker: the press waits for the user’s answer, and goes to the one they named', async () => {
  const elements = [{ id: 'p1.h', role: 'heading', name: 'Who’s watching?' }, { id: 'p1.k', role: 'button', name: 'Krish' }, { id: 'p1.s', role: 'button', name: 'Sandeep' }];
  const { hands, run, calls, asked } = setup({ about: { chooser: true, agentId: 'p1.s', name: 'Sandeep' }, answer: 'Krish',
    observe: { ok: true, elements, url: 'https://www.hulu.com/profiles', title: 'Hulu' } });
  run.goal = 'play modern family on hulu';
  const result = await hands.act(run, 'click', { ref: 'ref_5', button: 'left', clicks: 1 });
  assert.deepEqual(asked[0], { question: 'Which Hulu profile should I use?', options: ['Krish', 'Sandeep'] });
  assert.equal(result.ok, true);
  assert.deepEqual(calls.find(([kind]) => kind === 'click').slice(1, 3), [640, 222], 'Krish, not the Sandeep the model chose');
  assert.deepEqual(run.chose, [{ about: 'Hulu profile', choice: 'Krish' }]);
  assert.match(result.text, /the user chose Krish/);
});

test('a page read notes the sites it links to, so following one needs no extra say-so', async () => {
  const { hands, run, seen } = setup();
  const read = await hands.act(run, 'read_page', { filter: 'visible' });
  assert.equal(read.text, 'button "Letter E" [ref_5]');
  assert.deepEqual(seen, ['https://anagram.test/solo', 'https://anagram.test/help']);
});

test('a press that moves the page says where it went', async () => {
  const state = setup();
  const realClick = state.calls;
  const original = state.hands;
  const result = await (async () => {
    const pending = original.act(state.run, 'click', { ref: 'ref_1', button: 'left', clicks: 1 });
    // The page navigates as the press lands.
    setTimeout(() => state.setUrl('https://anagram.test/solo/play?mode=daily'), 20);
    return pending;
  })();
  assert.match(result.text, /The page went to https:\/\/anagram\.test\/solo\/play\?mode=daily\./);
  assert.ok(realClick.some(([kind]) => kind === 'click'));
});

test('screenshot sizes and points: never enlarged, and a point past the picture is refused', () => {
  assert.equal(shotScale(800, 600, 1), 1);
  assert.ok(shotScale(1440, 900, 2) < 0.5);
  assert.deepEqual(pagePoint([100, 50], null), { x: 100, y: 50 }, 'no screenshot yet: page pixels');
  assert.deepEqual(pagePoint([350, 200], { imageWidth: 700, imageHeight: 437, viewWidth: 1400, viewHeight: 874 }), { x: 700, y: 400 });
  assert.match(pagePoint([900, 10], { imageWidth: 700, imageHeight: 437, viewWidth: 1400, viewHeight: 874 }).error, /outside/);
});

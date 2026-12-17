// "Place them all from left to right at the bottom" (the user, 2026-12-17): the task's model said desktop icons can't
// be placed, then sorted them by name. Now the model plans (arrange) and the arranger drags each icon there by rule,
// one at a time, checking every drop: never on a folder, a window or the Dock, only the one icon, the desktop read
// again after each, and the user's hand on the mouse stopping it.
import test from 'node:test';
import assert from 'node:assert/strict';
import { classify, describeAction, validateAction, validateTurn } from '../desktop/src/main/agent/actions.js';
import { ARRANGE_GEOMETRY, ARRANGE_PILL, arrangesDesktop, arrangeWords, gridStep, planArrangement, runArrangement } from '../desktop/src/main/agent/arranger.js';
import { createDesktopHost } from '../desktop/src/main/agent/host.js';
import { desktopContext, runDesktopAgent } from '../desktop/src/main/agent/loop.js';
import { runPlannedAgent } from '../desktop/src/main/agent/executor.js';
import { shouldPlan } from '../desktop/src/main/agent/plan.js';
import { DESKTOP_SCHEMA, systemPrompt } from '../desktop/src/main/agent/prompt.js';

const frame = (x, y, w = 64, h = 64) => ({ x, y, w, h });
const FINDER = { name: 'Finder', pid: 600, bundleId: 'com.apple.finder' };
/** The main screen less the menu bar and the Dock, as the driver read it on the user's Mac (2026-12-17). */
const VISIBLE = { x: 0, y: 33, w: 1512, h: 887 };
/** The user's desktop that day, as the driver read it: nine icons, all on the right. */
const NINE = [
  { role: 'file', label: 'CDM-IRL_STM_with_PBA_Mapping.numbers', frame: frame(1414, 42) },
  { role: 'file', label: 'cigna-rfp-demo-slider (1).html', frame: frame(1150, 474) },
  { role: 'folder', label: 'cursorHopReplica', frame: frame(1414, 714) },
  { role: 'folder', label: 'kern', frame: frame(1428, 176) },
  { role: 'folder', label: 'kiro-workshop', frame: frame(1432, 386) },
  { role: 'file', label: 'medical-billing-business-card.html', frame: frame(1429, 274) },
  { role: 'file', label: 'Screen Recording 2026-04-09 at 3.28.47 PM.mov', frame: frame(1294, 158) },
  { role: 'file', label: 'Screen Recording 2026-04-12 at 8.47.11 AM.mov', frame: frame(1290, 42) },
  { role: 'folder', label: 'spots_story_highlight', frame: frame(1414, 602) }
];
const CODE = { snapshot: 7, app: { name: 'Code', pid: 700 }, window: { title: 'jester-extension', frame: frame(0, 34, 1512, 890), id: 88 }, elements: [{ id: 0, role: 'button', label: 'Run', frame: frame(40, 60, 40, 20) }] };
const inside = (at, f) => at.x >= f.x && at.x <= f.x + f.w && at.y >= f.y && at.y <= f.y + f.h;

/**
 * Finder's desktop, played: reads number its icons afresh; a selection; the pointer; a drag moves what's pressed on,
 * and every selected icon with it when it's one of them (as Finder does); View › Sort By read and chosen.
 */
function fakeDesktop({ icons = NINE, visible = VISIBLE, sortedBy = 'Name', focus = { app: { pid: 600 }, element: { role: 'AXImage' }, desktop: true }, hooks = {} } = {}) {
  const state = { icons: icons.map((icon) => ({ ...icon, frame: { ...icon.frame } })), selected: new Set(), snapshot: 100, pointer: { x: 700, y: 500 }, down: null, sortedBy, calls: [], drops: [] };
  const read = () => ({
    snapshot: ++state.snapshot,
    desktop: true,
    app: FINDER,
    window: { title: 'Desktop', frame: frame(0, 0, 1512, 982), id: null },
    ...(visible ? { visible } : {}),
    elements: state.icons.map((icon, id) => ({ id, role: icon.role, label: icon.label, depth: 1, frame: { ...icon.frame }, ...(state.selected.has(icon.label) ? { selected: true } : {}) })),
    truncated: false
  });
  const hit = (at) => state.icons.find((icon) => inside(at, icon.frame));
  const driver = {
    call: async (cmd, params = {}) => {
      state.calls.push([cmd, params]);
      if (hooks[cmd]) {
        const answer = await hooks[cmd](params, state);
        if (answer !== undefined) return answer;
      }
      switch (cmd) {
        case 'snapshot':
          return params.desktop ? read() : structuredClone(CODE);
        case 'selectMany':
          if (params.snapshot !== state.snapshot) throw new Error('the screen has been read again since; use the newest numbers');
          state.selected = new Set(params.elements.map((id) => state.icons[id]?.label));
          return { selected: params.elements.length, total: state.selected.size };
        case 'click': {
          state.pointer = { x: params.x, y: params.y };
          const on = hit(params);
          state.selected = on ? new Set([on.label]) : new Set();
          return {};
        }
        case 'move':
          state.pointer = { x: params.x, y: params.y };
          return {};
        case 'cursor':
          return { ...state.pointer };
        case 'button': {
          if (params.down) {
            const on = hit(params);
            state.down = { at: { x: params.x, y: params.y }, labels: on ? (state.selected.has(on.label) ? [...state.selected] : [on.label]) : [] };
          } else {
            const { at, labels } = state.down;
            for (const icon of state.icons.filter((one) => labels.includes(one.label))) {
              icon.frame.x += params.x - at.x;
              icon.frame.y += params.y - at.y;
            }
            state.drops.push({ labels, to: { x: params.x, y: params.y } });
            state.down = null;
          }
          return {};
        }
        case 'desktopAt': {
          const on = hit(params);
          return { desktop: true, icon: on?.label ?? null };
        }
        case 'focused':
          return focus;
        case 'menu':
          if (!params.press) return { path: ['View', 'Sort By'], enabled: true, pressed: false, items: ['None', 'Snap to Grid', 'Name', 'Kind'].map((title) => ({ title, marked: title === state.sortedBy, enabled: true })) };
          state.sortedBy = params.path.at(-1);
          return { path: params.path, enabled: true, pressed: true };
        case 'frontmost':
          return { app: { pid: 700, name: 'Code' } };
        default:
          return {};
      }
    }
  };
  return { state, driver, read };
}

const hostOn = (driver, extra = {}) =>
  createDesktopHost({
    driver,
    activate: async () => assert.fail('nothing is brought forward for the desktop: that opens a Finder window over it'),
    openApp: async () => ({ ok: true, text: '' }),
    openUrl: async () => undefined,
    dispatch: async () => ({ ok: true }),
    wait: async () => undefined,
    platform: 'darwin',
    ...extra
  });
/** The desktop as the host reads it (the next step's numbers). */
const lookedAt = async (host) => (await host.execute({ action: 'desktop' }, CODE)).snapshot;
const icon = (label, x, y, role = 'file') => ({ role, label, frame: frame(x, y) });
const at = (snapshot, label) => snapshot.elements.find((item) => item.label === label);
const middleOf = (snapshot, label) => {
  const f = at(snapshot, label).frame;
  return { x: f.x + f.w / 2, y: f.y + f.h / 2 };
};

test('arrange takes the desktop’s numbers, a layout and an edge; a row lies along the top or bottom, a column down a side', () => {
  assert.deepEqual(validateAction({ action: 'arrange', ids: [3, 1, 3], layout: 'row', where: 'bottom' }), { action: 'arrange', ids: [3, 1], layout: 'row', where: 'bottom' });
  assert.deepEqual(validateAction({ action: 'arrange', ids: [0], layout: 'grid', where: 'right', order: 'name' }).order, 'name');
  for (const bad of [
    { action: 'arrange', ids: [], layout: 'row', where: 'bottom' },
    { action: 'arrange', ids: [1], where: 'bottom' },
    { action: 'arrange', ids: [1], layout: 'row' },
    { action: 'arrange', ids: [1], layout: 'row', where: 'left' },
    { action: 'arrange', ids: [1], layout: 'column', where: 'bottom' },
    { action: 'arrange', ids: [1], layout: 'circle', where: 'top' },
    { action: 'arrange', ids: [1], layout: 'row', where: 'top', order: 'by size' },
    { action: 'arrange', ids: [1.5], layout: 'row', where: 'top' },
    { action: 'arrange', ids: [1], layout: 'row', where: 'top', x: 3 }
  ]) {
    assert.throws(() => validateAction(bad), Error, JSON.stringify(bad));
  }
  assert.throws(() => validateTurn({ actions: [{ action: 'arrange', ids: [1], layout: 'row', where: 'top' }, { action: 'press', keys: 'enter' }] }), /Only click, type, press and scroll go in a group/);
  const desktop = { snapshot: 1, desktop: true, app: FINDER, elements: [{ id: 0, role: 'folder', label: 'kern', frame: frame(1, 1) }] };
  assert.deepEqual(classify({ action: 'arrange', ids: [0], layout: 'row', where: 'bottom' }, { screen: desktop }), { category: 'browse' }, 'only where they are changes: never asked about');
  assert.equal(classify({ action: 'arrange', ids: [0], layout: 'row', where: 'bottom' }, { screen: CODE }).category, 'blocked', 'off the desktop it isn’t what it’s for');
  assert.equal(describeAction({ action: 'arrange', ids: [0, 1, 2], layout: 'row', where: 'bottom' }, desktop), 'Move 3 desktop icons in a row along the bottom');
  assert.equal(describeAction({ action: 'arrange', ids: [0], layout: 'column', where: 'left' }, desktop), 'Move 1 desktop icon in a column down the left side');
  assert.equal(arrangeWords('grid', 'top'), 'in a grid at the top');
});

test('the model is told of arrange in one line, on a Mac, when the goal is about the desktop; its shape is in the schema', () => {
  for (const see of [false, true]) {
    const mac = systemPrompt('darwin', { see, desktop: true });
    assert.match(mac, /^arrange: ids, layout row\|column\|grid, where bottom\|top\|left\|right, order\? as given\|name\|left to right as now \(from a desktop look: drags those icons there with the mouse, one by one, checking each drop; never say icons can't be placed\)$/m);
    assert.doesNotMatch(systemPrompt('darwin', { see }), /^arrange:/m, 'paid for on every step: only when it’s about the desktop');
  }
  assert.doesNotMatch(systemPrompt('win32', { desktop: true }), /^arrange:/m);
  const refs = DESKTOP_SCHEMA.$defs.action.anyOf.map((part) => part.$ref);
  assert.ok(refs.includes('#/$defs/arrange'));
  assert.equal(DESKTOP_SCHEMA.$defs.control.anyOf.some((part) => /arrange/.test(part.$ref)), false);
  assert.deepEqual(DESKTOP_SCHEMA.$defs.arrange.required, ['action', 'ids', 'layout', 'where']);
  assert.deepEqual(DESKTOP_SCHEMA.$defs.arrange.properties.order.enum, ['as given', 'name', 'left to right as now']);
  // A plan made without eyes can't say which icons or where: such a goal goes step by step.
  assert.equal(shouldPlan('On the desktop, arrange all the highlighted documents and folders in a row along the bottom of the screen, from left to right.'), false);
  assert.equal(shouldPlan('put the files on my desktop in a column on the left'), false);
  assert.equal(arrangesDesktop('open Notes and write hello'), false);
  assert.equal(shouldPlan('open Notes and write hello'), true);
});

test('where they go: a row along the bottom over the Dock, a column down the right, a grid, a Dock on the left; what doesn’t fit is said', () => {
  const items = NINE.map((item, id) => ({ ...item, id }));
  const row = planArrangement({ items, all: items, visible: VISIBLE, layout: 'row', where: 'bottom' });
  assert.equal(row.ok, true);
  assert.deepEqual(row.cell, { w: 112, h: 112 }, 'a 64-point icon with its name: 112 apart, as Finder had them');
  // Left to right from the margin, their middles above the Dock by the margin and the name under each.
  const bottom = VISIBLE.y + VISIBLE.h - ARRANGE_GEOMETRY.margin - ARRANGE_GEOMETRY.labelBelow - 32;
  assert.equal(bottom, 832);
  assert.deepEqual(row.moves.map((move) => move.to), Array.from({ length: 9 }, (_, i) => ({ x: 72 + 112 * i, y: 832 })));
  assert.deepEqual(row.moves.map((move) => move.label), NINE.map((item) => item.label), 'in the order given');
  assert.ok(row.moves.every((move) => move.to.y + 32 + ARRANGE_GEOMETRY.labelBelow <= VISIBLE.y + VISIBLE.h), 'names and all above the Dock');

  const column = planArrangement({ items: items.slice(0, 3), all: items, visible: VISIBLE, layout: 'column', where: 'left' });
  assert.deepEqual(column.moves.map((move) => move.to), [{ x: 72, y: 81 }, { x: 72, y: 193 }, { x: 72, y: 305 }], 'under the menu bar');
  // Down the right, where the icons are: the spots free of them, in order, and each moved only where nothing is.
  const right = planArrangement({ items: items.slice(0, 2), all: items, visible: VISIBLE, layout: 'column', where: 'right' });
  assert.equal(right.ok, true);
  for (const move of right.moves) assert.equal(move.to.x, 1440);

  // Twenty in a grid at the bottom: thirteen across, the rest on the row above.
  const many = Array.from({ length: 20 }, (_, i) => ({ id: i, role: 'file', label: `f${i}`, frame: frame(300 + (i % 5) * 70, 100 + Math.floor(i / 5) * 70) }));
  const grid = planArrangement({ items: many, all: many, visible: VISIBLE, layout: 'grid', where: 'bottom' });
  assert.equal(grid.ok, true);
  const spots = many.map((item) => grid.spots.get(item.label));
  assert.deepEqual(spots.slice(0, 13).map((spot) => spot.y), Array(13).fill(832));
  assert.deepEqual(spots.slice(13).map((spot) => spot.y), Array(7).fill(720));
  assert.equal(spots[13].x, 72);

  // The Dock on the left: the row starts past it.
  const docked = planArrangement({ items: items.slice(0, 2), all: items, visible: { x: 60, y: 33, w: 1452, h: 949 }, layout: 'row', where: 'bottom' });
  assert.equal(docked.moves[0].to.x, 132);

  // Fourteen don't fit in a row 1,480 points wide: said, and nothing planned.
  const fourteen = Array.from({ length: 14 }, (_, i) => ({ id: i, role: 'file', label: `g${i}`, frame: frame(400, 100 + i * 20) }));
  const tooMany = planArrangement({ items: fourteen, all: fourteen, visible: VISIBLE, layout: 'row', where: 'bottom' });
  assert.deepEqual(tooMany, { ok: false, detail: 'They don’t all fit in a row along the bottom: it has room for 13. I didn’t move anything. A grid would hold more.' });
  // In order of name, or of where they are now.
  const named = planArrangement({ items: items.slice(0, 4), all: items, visible: VISIBLE, layout: 'row', where: 'top', order: 'name' });
  assert.deepEqual(named.moves.map((move) => move.label), ['CDM-IRL_STM_with_PBA_Mapping.numbers', 'cigna-rfp-demo-slider (1).html', 'cursorHopReplica', 'kern']);
  const asNow = planArrangement({ items: items.slice(0, 4), all: items, visible: VISIBLE, layout: 'row', where: 'bottom', order: 'left to right as now' });
  assert.deepEqual(asNow.moves.map((move) => move.label), ['cigna-rfp-demo-slider (1).html', 'CDM-IRL_STM_with_PBA_Mapping.numbers', 'cursorHopReplica', 'kern']);
  // No visible frame (an older driver): nothing is guessed.
  assert.match(planArrangement({ items, all: items, visible: null, layout: 'row', where: 'bottom' }).detail, /Dock and the menu bar/);
});

test('nothing is ever dropped on an icon: one that stays is passed over, one in the way moves first, two in each other’s way take turns', () => {
  // A folder that isn't moving sits in the second spot along the bottom: the row skips it.
  const folder = icon('Projects', 184 - 32, 832 - 32, 'folder');
  const a = { id: 0, ...icon('a.txt', 1400, 100) };
  const b = { id: 1, ...icon('b.txt', 1400, 250) };
  const skipped = planArrangement({ items: [a, b], all: [a, b, folder], visible: VISIBLE, layout: 'row', where: 'bottom' });
  assert.deepEqual(skipped.moves.map((move) => move.to.x), [72, 296], 'the spot under “Projects” is passed over');
  // b sits where a is to go, and is moving too: b goes first.
  const bThere = { id: 1, ...icon('b.txt', 72 - 32, 832 - 32) };
  const first = planArrangement({ items: [a, bThere], all: [a, bThere], visible: VISIBLE, layout: 'row', where: 'bottom' });
  assert.deepEqual(first.moves.map((move) => move.label), ['b.txt', 'a.txt']);
  // Each where the other is to go: one waits elsewhere for a moment.
  const aAt = { id: 0, ...icon('a.txt', 184 - 32, 832 - 32) };
  const bAt = { id: 1, ...icon('b.txt', 72 - 32, 832 - 32) };
  const swap = planArrangement({ items: [aAt, bAt], all: [aAt, bAt], visible: VISIBLE, layout: 'row', where: 'bottom' });
  assert.equal(swap.ok, true);
  assert.deepEqual(swap.moves.map((move) => [move.label, !!move.parking]), [['a.txt', true], ['b.txt', false], ['a.txt', false]]);
  // Already in its spot: not moved.
  const placed = { id: 0, ...icon('a.txt', 72 - 32, 832 - 32) };
  const none = planArrangement({ items: [placed], all: [placed], visible: VISIBLE, layout: 'row', where: 'bottom' });
  assert.deepEqual([none.moves, none.already], [[], ['a.txt']]);
});

test('the nine, along the bottom: Sort by Name turned off first, only one selected before each drag, each checked, the pointer put back', async () => {
  const { state, driver } = fakeDesktop();
  const host = hostOn(driver);
  const desktop = await lookedAt(host);
  state.calls.length = 0;
  const result = await host.execute({ action: 'arrange', ids: [0, 1, 2, 3, 4, 5, 6, 7, 8], layout: 'row', where: 'bottom' }, desktop);
  assert.deepEqual([result.ok, result.detail], [true, 'Moved all 9 in a row along the bottom. I turned off Sort by Name so they’d stay where I put them.']);
  // Sort By read and set to None before any icon is pressed on.
  const order = state.calls.map(([cmd, params]) => (cmd === 'menu' ? `menu ${params.press ? params.path.join(' › ') : 'read'}` : cmd));
  const firstDown = state.calls.findIndex(([cmd, params]) => cmd === 'button' && params.down);
  assert.ok(order.indexOf('menu View › Sort By › None') < firstDown && order.indexOf('menu View › Sort By › None') > order.indexOf('focused'));
  assert.equal(state.sortedBy, 'None');
  // Each dragged alone, just it selected as it was pressed on.
  assert.deepEqual(state.drops.map((drop) => drop.labels), NINE.map((item) => [item.label]));
  for (const [index, call] of state.calls.entries()) {
    if (call[0] !== 'button' || !call[1].down) continue;
    const chosen = state.calls.slice(0, index).findLast(([cmd]) => cmd === 'selectMany');
    assert.equal(chosen[1].elements.length, 1, 'only the one about to be dragged');
  }
  // Left to right, along the bottom, where they now are.
  assert.deepEqual(state.drops.map((drop) => drop.to), Array.from({ length: 9 }, (_, i) => ({ x: 72 + 112 * i, y: 832 })));
  assert.deepEqual(result.snapshot.elements.map((item) => [item.label, item.frame.x, item.frame.y]), NINE.map((item, i) => [item.label, 40 + 112 * i, 800]));
  // One click (the first icon, to give the desktop the keyboard); no keys, no app brought forward or hidden.
  assert.deepEqual(state.calls.filter(([cmd]) => cmd === 'click').map(([, params]) => params), [{ x: 1446, y: 74 }]);
  assert.equal(state.calls.some(([cmd]) => ['key', 'activateApp', 'hideApp', 'shortcut'].includes(cmd)), false);
  // Every spot hit-tested before anything moved, and again before each drop.
  assert.ok(state.calls.filter(([cmd]) => cmd === 'desktopAt').length >= 9 * 4);
  // The pointer back where it was, and it's not the user's for that.
  assert.deepEqual(state.pointer, { x: 700, y: 500 });
  assert.equal((await host.execute({ action: 'wait', ms: 100 }, result.snapshot)).takeover, undefined);
});

test('Sort By already None is left as it is; one that can’t be turned off moves nothing', async () => {
  const two = [icon('a.txt', 1400, 100), icon('b.txt', 1400, 250)];
  const plain = fakeDesktop({ icons: two, sortedBy: 'None' });
  const host = hostOn(plain.driver);
  const done = await host.execute({ action: 'arrange', ids: [0, 1], layout: 'row', where: 'bottom' }, await lookedAt(host));
  assert.deepEqual([done.ok, done.detail], [true, 'Moved both in a row along the bottom.']);
  assert.equal(plain.state.calls.some(([cmd, params]) => cmd === 'menu' && params.press), false);

  const stuck = fakeDesktop({ icons: two, hooks: { menu: (params) => (params.press ? Promise.reject(new Error('“View › Sort By › None” is greyed out right now')) : undefined) } });
  const stuckHost = hostOn(stuck.driver);
  const refused = await stuckHost.execute({ action: 'arrange', ids: [0, 1], layout: 'row', where: 'bottom' }, await lookedAt(stuckHost));
  assert.deepEqual([refused.ok, refused.detail], [false, 'Finder keeps the desktop sorted by Name, and I couldn’t turn that off, so I didn’t move anything: they’d only snap back.']);
  assert.equal(stuck.state.drops.length, 0);

  // The desktop never got the keyboard (a Finder window has it): nothing chosen, nothing moved.
  const windowKey = fakeDesktop({ icons: two, focus: { app: { pid: 600 }, element: { role: 'AXOutline' }, desktop: false } });
  const windowHost = hostOn(windowKey.driver);
  const unfocused = await windowHost.execute({ action: 'arrange', ids: [0, 1], layout: 'row', where: 'bottom' }, await lookedAt(windowHost));
  assert.equal(unfocused.ok, false);
  assert.match(unfocused.detail, /didn’t take the keyboard.*I didn’t move anything\.$/);
  assert.equal(windowKey.state.calls.some(([cmd, params]) => (cmd === 'menu' && params.press) || cmd === 'button'), false);
});

test('a spot under a window, the Dock or a widget: said before anything moves', async () => {
  const two = [icon('a.txt', 1400, 100), icon('b.txt', 1400, 250)];
  const covered = fakeDesktop({ icons: two, hooks: { desktopAt: (params) => (params.y > 700 ? { desktop: false, over: 'Finder', window: 'Recents', icon: null } : undefined) } });
  const host = hostOn(covered.driver);
  const result = await host.execute({ action: 'arrange', ids: [0, 1], layout: 'row', where: 'bottom' }, await lookedAt(host));
  assert.deepEqual([result.ok, result.detail], [false, 'Finder’s window “Recents” covers part of the desktop where they’d go, so I didn’t move anything. Move it out of the way and ask again.']);
  assert.equal(covered.state.calls.some(([cmd]) => ['click', 'button', 'move'].includes(cmd)), false, 'nothing pressed, nothing moved');
  // An icon to pick up that's under a window.
  const hidden = fakeDesktop({ icons: two, hooks: { desktopAt: (params) => (params.x > 1300 && params.y < 200 ? { desktop: false, over: 'Code', window: 'jester-extension', icon: null } : undefined) } });
  const hiddenHost = hostOn(hidden.driver);
  const under = await hiddenHost.execute({ action: 'arrange', ids: [0, 1], layout: 'row', where: 'bottom' }, await lookedAt(hiddenHost));
  assert.equal(under.detail, '“a.txt” is under Code’s window “jester-extension”, so I can’t pick it up. I didn’t move anything.');
  // A driver from before desktopAt: nothing can be checked, so nothing moves.
  const old = fakeDesktop({ icons: two, hooks: { desktopAt: () => Promise.reject(new Error('unknown variant `desktopAt`')) } });
  const oldHost = hostOn(old.driver);
  const refused = await oldHost.execute({ action: 'arrange', ids: [0, 1], layout: 'row', where: 'bottom' }, await lookedAt(oldHost));
  assert.match(refused.detail, /^I can’t tell where the Dock and the menu bar are with this version of my hands, so I didn’t move anything\./);
  assert.equal(old.state.calls.some(([cmd]) => cmd === 'button'), false);
  // Something comes over a spot part way: it stops there, and says how far it got.
  let drops = 0;
  const later = fakeDesktop({ icons: two, hooks: { button: (params) => void (params.down ? undefined : (drops += 1)), desktopAt: (params) => (drops >= 1 && params.x > 150 && params.y > 700 ? { desktop: false, over: 'Dock', icon: null } : undefined) } });
  const laterHost = hostOn(later.driver);
  const partWay = await laterHost.execute({ action: 'arrange', ids: [0, 1], layout: 'row', where: 'bottom' }, await lookedAt(laterHost));
  assert.deepEqual([partWay.ok, partWay.final, partWay.detail], [false, true, 'The Dock is where “b.txt” would go now, so I stopped. I’d moved 1 of 2. I turned off Sort by Name so they’d stay where I put them.']);
  assert.equal(later.state.drops.length, 1);
});

test('one gone from the desktop after its drop stops everything at once', async () => {
  const three = [icon('a.txt', 1400, 100), icon('b.txt', 1400, 250), icon('c.txt', 1400, 400)];
  const { state, driver } = fakeDesktop({
    icons: three,
    hooks: {
      button: (params, desk) => {
        // Dropped "into a folder": gone from the desktop.
        if (!params.down && desk.down?.labels.includes('a.txt')) {
          desk.icons = desk.icons.filter((one) => one.label !== 'a.txt');
          desk.down = null;
          desk.drops.push({ labels: ['a.txt'] });
          return {};
        }
        return undefined;
      }
    }
  });
  const host = hostOn(driver);
  const result = await host.execute({ action: 'arrange', ids: [0, 1, 2], layout: 'row', where: 'bottom' }, await lookedAt(host));
  assert.deepEqual([result.ok, result.final, result.detail], [false, true, '“a.txt” disappeared from the desktop after I dropped it; it may have gone into a folder. I stopped. I turned off Sort by Name so they’d stay where I put them.']);
  assert.equal(state.drops.length, 1, 'no drag after it');
});

test('the user’s hand on the mouse stops it, and the pointer is left to them', async () => {
  const three = [icon('a.txt', 1400, 100), icon('b.txt', 1400, 250), icon('c.txt', 1400, 400)];
  let ups = 0;
  const { state, driver } = fakeDesktop({ icons: three, hooks: { button: (params) => void (params.down ? undefined : (ups += 1)), cursor: () => (ups >= 1 ? { x: 5, y: 5 } : undefined) } });
  const host = hostOn(driver);
  const result = await host.execute({ action: 'arrange', ids: [0, 1, 2], layout: 'row', where: 'bottom' }, await lookedAt(host));
  assert.deepEqual([result.ok, result.takeover, result.detail], [false, true, 'You moved the mouse, so I stopped and left it to you. I’d moved 1 of 3. I turned off Sort by Name so they’d stay where I put them.']);
  assert.equal(state.drops.length, 1);
  assert.equal(state.calls.filter(([cmd]) => cmd === 'move').at(-1)[1].y, 832, 'not taken back to where it started: it’s theirs');

  // Moved part way through a drag: taken back to where it was picked up, and let go there (nothing dropped on the way).
  let steps = 0;
  const mid = fakeDesktop({ icons: three, hooks: { move: () => void (steps += 1), cursor: (params, desk) => (desk.down && steps >= 5 ? { x: 9, y: 9 } : undefined) } });
  const midHost = hostOn(mid.driver);
  const stopped = await midHost.execute({ action: 'arrange', ids: [0, 1, 2], layout: 'row', where: 'bottom' }, await lookedAt(midHost));
  assert.equal(stopped.takeover, true);
  assert.deepEqual(mid.state.drops, [{ labels: ['a.txt'], to: { x: 1432, y: 132 } }], 'let go where it was picked up');

  // Esc twice: stopped between icons.
  const controller = new AbortController();
  const esc = fakeDesktop({ icons: three, hooks: { button: (params) => void (params.down ? undefined : controller.abort()) } });
  const escHost = hostOn(esc.driver);
  const desktop = await lookedAt(escHost);
  const halted = await runArrangement({ snapshot: desktop, action: { ids: [0, 1, 2], layout: 'row', where: 'bottom' }, driver: esc.driver, read: async () => (await esc.driver.call('snapshot', { desktop: true })), focused: async () => ({ pid: 600, desktop: true }), handsOff: async () => false, wait: async () => undefined, signal: controller.signal });
  // Sort by Name was turned off before the first drag, and that's said with the stop (the spec: "and say so").
  assert.deepEqual([halted.ok, halted.final, halted.detail], [false, true, 'Stopped. I’d moved 1 of 3. I turned off Sort by Name so they’d stay where I put them.']);
  assert.deepEqual(esc.state.calls.filter(([cmd]) => cmd === 'button').map(([, params]) => params.down), [true, false], 'the button let go');
  assert.equal(esc.state.drops.length, 1);
});

test('one that won’t move is tried once more, slower, then said by name; the rest still go', async () => {
  const two = [icon('a.txt', 1400, 100), icon('b.txt', 1400, 250)];
  const { state, driver } = fakeDesktop({
    icons: two,
    hooks: {
      button: (params, desk) => {
        if (!params.down && desk.down?.labels.includes('a.txt')) {
          desk.drops.push({ labels: ['a.txt'], stayed: true });
          desk.down = null;
          return {};
        }
        return undefined;
      }
    }
  });
  const host = hostOn(driver);
  const result = await host.execute({ action: 'arrange', ids: [0, 1], layout: 'row', where: 'bottom' }, await lookedAt(host));
  assert.deepEqual([result.ok, result.final, result.detail], [false, true, 'I moved 1 of 2 in a row along the bottom. Not moved: “a.txt” (it didn’t move when I dragged it, twice). I turned off Sort by Name so they’d stay where I put them.']);
  assert.deepEqual(state.drops.map((drop) => drop.labels[0]), ['a.txt', 'a.txt', 'b.txt']);
  const moves = (from, to) => state.calls.slice(from, to).filter(([cmd]) => cmd === 'move').length;
  const downs = state.calls.flatMap(([cmd, params], index) => (cmd === 'button' && params.down ? [index] : []));
  const ups = state.calls.flatMap(([cmd, params], index) => (cmd === 'button' && !params.down ? [index] : []));
  assert.ok(moves(downs[1], ups[1]) > moves(downs[0], ups[0]), 'the second try in smaller steps');
});

test('arrange off the desktop, or on Windows, moves nothing', async () => {
  const { state, driver } = fakeDesktop();
  assert.match((await hostOn(driver).execute({ action: 'arrange', ids: [0], layout: 'row', where: 'bottom' }, CODE)).detail, /^arrange moves the desktop’s icons: look at the desktop first/);
  assert.match((await hostOn(driver, { platform: 'win32' }).execute({ action: 'arrange', ids: [0], layout: 'row', where: 'bottom' }, CODE)).detail, /on a Mac only/);
  assert.equal(state.calls.some(([cmd]) => ['click', 'button'].includes(cmd)), false);
});

test('“place them all from left to right at the bottom”: a look at the desktop, one arrange, nine drags left to right, nothing else clicked', async () => {
  const { state, driver } = fakeDesktop();
  const prompts = [];
  const systems = [];
  const steps = [];
  const replies = [
    { task: 'Arranging desktop items', action: { action: 'desktop' } },
    { action: { action: 'arrange', ids: [0, 1, 2, 3, 4, 5, 6, 7, 8], layout: 'row', where: 'bottom' } },
    { action: { action: 'finish', say: 'All nine are in a row along the bottom, left to right.', success: true } }
  ];
  const model = async ({ system, prompt }) => (systems.push(system), prompts.push(JSON.parse(prompt)), { json: replies.shift() });
  const result = await runDesktopAgent({
    goal: 'On the desktop, arrange all the highlighted documents and folders in a row along the bottom of the screen, from left to right.',
    host: hostOn(driver),
    model,
    confirm: async () => assert.fail('moving desktop icons is never asked about'),
    onStep: (step) => steps.push(step),
    platform: 'darwin',
    wait: async () => undefined,
    verify: async () => true
  });
  assert.equal(result.ok, true, result.say);
  assert.match(systems[0], /^arrange: ids, layout/m, 'told it can arrange, as the goal is about the desktop');
  assert.match(prompts[1].screen, /^App: Finder — "Desktop"$/m);
  assert.equal(prompts[2].lastResult.detail, 'Moved all 9 in a row along the bottom. I turned off Sort by Name so they’d stay where I put them.');
  assert.ok(steps.some((step) => step.phase === 'acting' && step.label === ARRANGE_PILL), 'the pill says the mouse is his for a moment');
  // Nine drags, left to right along the bottom, each of one icon.
  assert.equal(state.drops.length, 9);
  assert.deepEqual(state.drops.map((drop) => drop.to.x), [...state.drops.map((drop) => drop.to.x)].sort((a, b) => a - b));
  assert.ok(state.drops.every((drop) => drop.to.y === 832 && drop.labels.length === 1));
  // Nothing else clicked or pressed: one click to give the desktop the keyboard, Sort By's None, no keys.
  assert.equal(state.calls.filter(([cmd]) => cmd === 'click').length, 1);
  assert.deepEqual(state.calls.filter(([cmd, params]) => cmd === 'menu' && params.press).map(([, params]) => params.path), [['View', 'Sort By', 'None']]);
  assert.equal(state.calls.some(([cmd]) => ['key', 'activateApp', 'hideApp', 'shortcut', 'clickBehind', 'keyBehind'].includes(cmd)), false);
  assert.equal(result.trace, undefined, 'where icons went on today’s screen is no way to learn');
});

test('the live sentence’s own words reach arrange: the follow-up said without “desktop” still has it through meant', () => {
  // The brain passed it as "On the desktop, arrange…": the desktop lines are told then. A plan isn't made for it.
  assert.equal(arrangesDesktop('On the desktop, arrange all the highlighted documents and folders in a row along the bottom of the screen, from left to right.'), true);
  assert.equal(arrangesDesktop('place them all from left to right at the bottom'), false, 'no desktop word: the run’s meant carries it (loop.js DESKTOP_WORDS)');
});

test('Finder’s grid, where the desktop shows it, sets how far apart they go; one pair alone isn’t a grid', () => {
  const takes = { w: 112, h: 112 };
  // The user's nine: no two pairs agree, so it's what an icon and its name take.
  assert.deepEqual(gridStep(NINE, takes), { w: undefined, h: undefined });
  // A column snapped to a 118-point grid, and a row 124 apart.
  const column = [0, 1, 2, 3].map((i) => icon(`c${i}`, 1400, 40 + 118 * i));
  const row = [0, 1, 2].map((i) => icon(`r${i}`, 100 + 124 * i, 500));
  assert.deepEqual(gridStep([...column, ...row], takes), { w: 124, h: 118 });
  const items = row.map((item, id) => ({ ...item, id }));
  const plan = planArrangement({ items, all: [...column, ...row], visible: VISIBLE, layout: 'row', where: 'bottom' });
  assert.deepEqual(plan.cell, { w: 124, h: 118 });
  assert.deepEqual(plan.moves.map((move) => move.to.x), [78, 202, 326]);
  // Too close for an icon and its name, or far apart: not Finder's grid.
  assert.deepEqual(gridStep([0, 1, 2].map((i) => icon(`n${i}`, 100 + 80 * i, 500)), takes), { w: undefined, h: undefined });
});

test('one already in its spot is said as such, never counted as moved; a widget over a spot is called one', async () => {
  const there = icon('a.txt', 72 - 32, 832 - 32);
  const two = [there, icon('b.txt', 1400, 250)];
  const desk = fakeDesktop({ icons: two, sortedBy: 'None' });
  const host = hostOn(desk.driver);
  const done = await host.execute({ action: 'arrange', ids: [0, 1], layout: 'row', where: 'bottom' }, await lookedAt(host));
  assert.deepEqual([done.ok, done.detail], [true, 'Moved 1 in a row along the bottom; “a.txt” was already there.']);
  assert.deepEqual(desk.state.drops.map((drop) => drop.labels), [['b.txt']]);

  const widget = fakeDesktop({ icons: [icon('a.txt', 1400, 100)], hooks: { desktopAt: (params) => (params.y > 700 ? { desktop: false, over: 'Notification Center', window: null, icon: null } : undefined) } });
  const widgetHost = hostOn(widget.driver);
  const refused = await widgetHost.execute({ action: 'arrange', ids: [0], layout: 'row', where: 'bottom' }, await lookedAt(widgetHost));
  assert.equal(refused.detail, 'A desktop widget covers part of the desktop where they’d go, so I didn’t move anything. Move it out of the way and ask again.');
});

test('“place them all from left to right at the bottom” right after the desktop was talked of: planned as a look, which arranges', async () => {
  assert.equal(desktopContext('', [{ said: 'open Notes', result: 'done' }, { said: 'highlight the documents on my desktop', result: 'done' }]), 'highlight the documents on my desktop');
  const { state, driver } = fakeDesktop();
  const systems = [];
  const replies = [
    { task: 'Arrange desktop icons', say: 'They’re in a row along the bottom.', steps: [{ label: 'Arrange the icons', action: 'look', what: 'Put the selected desktop icons in a row along the bottom, left to right' }] },
    { action: { action: 'desktop' } },
    { action: { action: 'arrange', ids: [0, 1, 2, 3, 4, 5, 6, 7, 8], layout: 'row', where: 'bottom' } },
    { action: { action: 'finish', say: 'All nine are in a row along the bottom.', success: true } }
  ];
  const model = async ({ system }) => (systems.push(system), { json: replies.shift() });
  const result = await runPlannedAgent({
    goal: 'place them all from left to right at the bottom',
    previous: [{ said: 'Minimize all my windows and highlight the documents on my desktop', result: 'done' }],
    host: hostOn(driver),
    model,
    confirm: async () => assert.fail('never asked'),
    platform: 'darwin',
    wait: async () => undefined,
    verify: async () => true
  });
  assert.equal(result.ok, true, result.say);
  assert.ok(systems.slice(1).every((system) => /^arrange: ids, layout/m.test(system)), 'the look is told it can arrange');
  assert.equal(state.drops.length, 9);
  assert.ok(state.drops.every((drop) => drop.labels.length === 1 && drop.to.y === 832));
  assert.equal(state.calls.filter(([cmd]) => cmd === 'click').length, 1);
});

test('three that block each other in a ring: one in the way is put aside, and it ends (it used to loop for ever)', () => {
  // A away from the row; C in B's spot; B between the first two spots, over both A's and C's.
  const visible = { x: 0, y: 34, w: 1512, h: 889 };
  const A = { id: 0, ...icon('A', 700 - 32, 300 - 32) };
  const C = { id: 1, ...icon('C', 296 - 32, 835 - 32) };
  const B = { id: 2, ...icon('B', 128 - 32, 835 - 32) };
  const started = Date.now();
  const plan = planArrangement({ items: [A, C, B], all: [A, C, B], visible, layout: 'row', where: 'bottom' });
  assert.ok(Date.now() - started < 1000);
  assert.equal(plan.ok, true, plan.detail);
  assert.ok(plan.moves.length <= 6);
  // Played out: nothing dropped where another is, and each ends in its own spot.
  const footprint = (at) => ({ x: at.x - 52, y: at.y - 32, w: 104, h: 104 });
  const now = new Map([A, C, B].map((item) => [item.label, { x: item.frame.x + 32, y: item.frame.y + 32 }]));
  for (const move of plan.moves) {
    for (const [other, there] of now) {
      if (other === move.label) continue;
      const a = footprint(move.to);
      const b = footprint(there);
      assert.equal(a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h, false, `${move.label} dropped on ${other}`);
    }
    now.set(move.label, move.to);
  }
  for (const item of [A, C, B]) assert.deepEqual(now.get(item.label), plan.spots.get(item.label));
});

test('one a little off its own spot (Snap to Grid’s nudge) is moved onto it, not taken for one in the way', async () => {
  const desk = fakeDesktop({ icons: [icon('A', 668, 268), icon('B', 172, 800)], sortedBy: 'None' });
  const host = hostOn(desk.driver);
  const done = await host.execute({ action: 'arrange', ids: [0, 1], layout: 'row', where: 'bottom' }, await lookedAt(host));
  assert.deepEqual([done.ok, done.detail], [true, 'Moved both in a row along the bottom.']);
  assert.deepEqual(desk.state.drops.map((drop) => [drop.labels, drop.to]), [[['A'], { x: 72, y: 832 }], [['B'], { x: 184, y: 832 }]]);
});

test('a driver call failing mid-drag: let go where it was picked up (never over the folder on the way), and how far it got said as the end', async () => {
  const icons = [icon('A', 668, 800), icon('F', 368, 800, 'folder')];
  const timedOut = () => Object.assign(new Error('driver timed out'), { code: 'timeout' });
  const desk = fakeDesktop({ icons, hooks: { move: (params, state) => (state.down && Math.abs(params.x - 400) < 30 ? Promise.reject(timedOut()) : undefined) } });
  const host = hostOn(desk.driver);
  const result = await host.execute({ action: 'arrange', ids: [0], layout: 'row', where: 'bottom' }, await lookedAt(host));
  assert.deepEqual(desk.state.drops, [{ labels: ['A'], to: { x: 700, y: 832 } }], 'let go where it was picked up');
  assert.deepEqual([result.ok, result.final, result.detail], [false, true, 'My hands failed (driver timed out) while I was moving “A”, so I let go of it where I picked it up and stopped. Nothing had been moved yet. I turned off Sort by Name so they’d stay where I put them.']);
  assert.deepEqual(desk.state.pointer, { x: 700, y: 500 }, 'the pointer put back');

  // The move back fails too: the button is still let go there.
  const worse = fakeDesktop({ icons, hooks: { move: (params, state) => (state.down && params.x < 500 ? Promise.reject(timedOut()) : undefined) } });
  const worseHost = hostOn(worse.driver);
  await worseHost.execute({ action: 'arrange', ids: [0], layout: 'row', where: 'bottom' }, await lookedAt(worseHost));
  assert.deepEqual(worse.state.drops, [{ labels: ['A'], to: { x: 700, y: 832 } }]);

  // The button won't come up, twice: said, so the user can click it free.
  let ups = 0;
  const stuck = fakeDesktop({ icons, hooks: { button: (params) => (params.down ? undefined : (ups += 1, Promise.reject(timedOut()))) } });
  const stuckHost = hostOn(stuck.driver);
  const held = await stuckHost.execute({ action: 'arrange', ids: [0], layout: 'row', where: 'bottom' }, await lookedAt(stuckHost));
  assert.equal(ups, 2, 'tried twice');
  assert.equal(held.final, true);
  assert.match(held.detail, /^My hands failed \(driver timed out\) while I was moving “A”, and I couldn’t let go of the mouse button: click once to let go of it\. I stopped\./);

  // A failure before anything changed: not the task's end, and said so.
  const early = fakeDesktop({ icons, sortedBy: 'None', hooks: { click: () => Promise.reject(timedOut()) } });
  const earlyHost = hostOn(early.driver);
  const refused = await earlyHost.execute({ action: 'arrange', ids: [0], layout: 'row', where: 'bottom' }, await lookedAt(earlyHost));
  assert.deepEqual([refused.ok, refused.final, refused.detail], [false, undefined, 'My hands failed (driver timed out), so I stopped. I didn’t move anything.']);
});

test('a selection Finder adds to rather than replaces: the one to drag is clicked so it’s alone; others that moved with it anyway stop it', async () => {
  const three = [icon('a.txt', 1400, 100), icon('b.txt', 1400, 250), icon('c.txt', 1400, 400)];
  // All selected to start with (the user's nine were), and selectMany adding to the selection.
  const adding = (params, state) => {
    state.selected = new Set([...state.selected, ...params.elements.map((id) => state.icons[id]?.label)]);
    return { selected: params.elements.length, total: state.selected.size };
  };
  const desk = fakeDesktop({ icons: three, hooks: { selectMany: adding } });
  desk.state.selected = new Set(three.map((one) => one.label));
  const host = hostOn(desk.driver);
  const done = await host.execute({ action: 'arrange', ids: [0, 1, 2], layout: 'row', where: 'bottom' }, await lookedAt(host));
  assert.equal(done.ok, true, done.detail);
  assert.deepEqual(desk.state.drops.map((drop) => drop.labels), [['a.txt'], ['b.txt'], ['c.txt']], 'each dragged alone');
  assert.equal(desk.state.calls.filter(([cmd]) => cmd === 'click').length, 3, 'the first to give the desktop the keyboard, then b and c');

  // A driver that says just one is selected when it isn't: the group moves, it's seen on the next read, and it stops.
  const lying = fakeDesktop({ icons: three, hooks: { selectMany: (params, state) => ({ ...adding(params, state), total: 1 }) } });
  const lyingHost = hostOn(lying.driver);
  const stopped = await lyingHost.execute({ action: 'arrange', ids: [0, 1, 2], layout: 'row', where: 'bottom' }, await lookedAt(lyingHost));
  assert.deepEqual([stopped.ok, stopped.final, stopped.detail], [false, true, '“a.txt” moved along with “b.txt” when I dragged it (more than one was selected), so I stopped. I’d moved 1 of 3. I turned off Sort by Name so they’d stay where I put them.']);
  assert.equal(lying.state.drops.length, 2);
});

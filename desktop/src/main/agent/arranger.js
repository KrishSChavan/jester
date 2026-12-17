/**
 * Desktop icons put in a row, a column or a grid, by the mouse (the user, 2026-12-17: "drag each of them one by one on
 * the desktop by taking control of the mouse ... and then order them that way"). The task's model plans (actions.js
 * `arrange`: which icons, what shape, which edge, in what order); this does it, step by step and by rule, with no model
 * in the loop: where each goes (planArrangement, pure), then each dragged there in turn (runArrangement).
 *
 * Until then a model asked to "place them all from left to right at the bottom" said it couldn't ("Finder only lets me
 * sort or clean them up in its grid"), and the Sort by Name it offered instead is what snaps dragged icons back.
 *
 * Every drop is where the desktop itself is, and on no other icon: a file dropped on a folder goes into it, on an app
 * it opens with it, in a Finder window it moves there, on the Dock it may be trashed. So before each drag the spot is
 * hit-tested (the driver's desktopAt: the window a click there would reach), no icon not yet moved may be where it
 * goes, only that one icon is selected (a selection of several is dragged as one), and after each drop the desktop is
 * read again: one gone from it stops everything at once.
 */

import { elementById } from './screen.js';

export const ARRANGE_LAYOUTS = Object.freeze(['row', 'column', 'grid']);
export const ARRANGE_WHERE = Object.freeze(['bottom', 'top', 'left', 'right']);
export const ARRANGE_ORDERS = Object.freeze(['as given', 'name', 'left to right as now']);
/** What the pill says while the mouse is the arranger's. */
export const ARRANGE_PILL = 'Moving your desktop icons — hands off the mouse for a moment';
/**
 * The room an icon takes, in points: its own frame (the image), its name under it (`labelBelow`, two lines) and to
 * either side of it (`labelSide`, a name being wider than its icon), a `gap`, and `margin` from the screen's edges.
 * The user's desktop, 2026-12-17: 64-point icons Finder had put 112 to 124 points apart.
 */
export const ARRANGE_GEOMETRY = Object.freeze({ margin: 16, labelBelow: 40, labelSide: 48, gap: 8, least: 96 });
/** How a drag goes: steps a frame apart, a moment held over the spot before it's let go; the second try slower. */
export const DRAG = Object.freeze({ least: 12, most: 40, per: 40, stepMs: 16, downMs: 60, holdMs: 150, slow: 2, slowStepMs: 24, slowHoldMs: 300 });
/** After a drop: Finder's moment to put it down before the desktop is read again. */
export const SETTLE_MS = 400;
/** Already there: within this many points of its spot. */
const THERE_PT = 4;
/** Still where it was: a drag that didn't take. */
const STAYED_PT = 6;
/** How far the pointer may be from where a drag put it before that's the user's hand (host.js POINTER_SLACK_PX). */
const SLACK_PX = 3;
const NOT_DESKTOP = 'arrange moves the desktop’s icons: look at the desktop first, then arrange with its numbers.';
const OLD_HANDS = 'I can’t tell where the Dock and the menu bar are with this version of my hands, so I didn’t move anything. Restarting Jester should fix that.';

const tidy = (value, max = 80) => String(value ?? '').replace(/\s+/g, ' ').trim().slice(0, max);
const quoted = (value) => `“${tidy(value, 60)}”`;
const centre = (frame) => ({ x: frame.x + frame.w / 2, y: frame.y + frame.h / 2 });
const apart = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
const round = (at) => ({ x: Math.round(at.x), y: Math.round(at.y) });
const overlap = (a, b) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
const list = (names) => (names.length <= 1 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`);

/**
 * Whether a goal is about moving the desktop's icons ("on the desktop, arrange them in a row along the bottom"): a plan
 * made without eyes can't say which icons or where, so it's done step by step from a desktop look (plan.js shouldPlan).
 * One that says the desktop only before ("place them all from left to right at the bottom" after "highlight the
 * documents on my desktop") is planned as a look, which has arrange (loop.js desktopContext).
 */
export const arrangesDesktop = (goal) => /\bdesk ?tops?\b/i.test(String(goal ?? '')) && /\b(?:arrange|move|place|put|line|lay|order|drag|row|column|grid|organi[sz]e|spread)\b/i.test(String(goal ?? ''));

/** How a layout reads: "in a row along the bottom", "in a column down the left side", "in a grid at the top". */
export function arrangeWords(layout, where) {
  if (layout === 'row') return `in a row along the ${where}`;
  if (layout === 'column') return `in a column down the ${where} side`;
  return `in a grid at the ${where}`;
}

/** What one icon takes up, its name under it included, with its image's middle at `at`. */
function footprint(at, size, cell) {
  return { x: at.x - cell.w / 2 + 4, y: at.y - size.h / 2, w: cell.w - 8, h: size.h + ARRANGE_GEOMETRY.labelBelow };
}

/**
 * Where each icon goes, and in what order they're moved. Pure.
 * @param {object} input
 * @param {object[]} input.items  the icons to move (a desktop read's elements), in the order the model gave them
 * @param {object[]} input.all  every icon on the desktop now
 * @param {{x:number, y:number, w:number, h:number}} input.visible  the screen less the menu bar and the Dock
 * @param {'row'|'column'|'grid'} input.layout
 * @param {'bottom'|'top'|'left'|'right'} input.where
 * @param {'as given'|'name'|'left to right as now'} [input.order]
 * @returns {{ok:true, moves:{label:string, from:{x:number,y:number}, to:{x:number,y:number}, parking?:true}[], already:string[], spots:Map<string,{x:number,y:number}>, cell:{w:number,h:number}}
 *   | {ok:false, detail:string}}
 */
export function planArrangement({ items, all, visible, layout, where, order = 'as given' }) {
  const { margin, labelBelow, labelSide, gap, least } = ARRANGE_GEOMETRY;
  const framed = items.filter((item) => item?.frame && item.frame.w > 0 && item.frame.h > 0);
  if (framed.length !== items.length) return { ok: false, detail: `${quoted(items.find((item) => !framed.includes(item))?.label || 'One of them')} has no place on screen to pick it up from, so I didn’t move anything.` };
  if (!(visible?.w > 0 && visible?.h > 0)) return { ok: false, detail: OLD_HANDS };
  const size = { w: Math.max(...framed.map((item) => item.frame.w)), h: Math.max(...framed.map((item) => item.frame.h)) };
  // As far apart as Finder's grid has its icons, when the desktop shows it; else as much as an icon and its name take.
  const takes = { w: Math.max(least, size.w + labelSide), h: Math.max(least, size.h + labelBelow + gap) };
  const step = gridStep(all || framed, takes);
  const cell = { w: step.w ?? takes.w, h: step.h ?? takes.h };
  const sorted = [...framed];
  if (order === 'name') sorted.sort((a, b) => String(a.label).localeCompare(String(b.label), undefined, { numeric: true, sensitivity: 'base' }));
  else if (order === 'left to right as now') sorted.sort((a, b) => centre(a.frame).x - centre(b.frame).x || centre(a.frame).y - centre(b.frame).y);

  // The spots along the edge, in the order they're filled: left to right, top to bottom, or from the edge inwards.
  const left = visible.x + margin + cell.w / 2;
  const right = visible.x + visible.w - margin - cell.w / 2;
  const top = visible.y + margin + size.h / 2;
  const bottom = visible.y + visible.h - margin - labelBelow - size.h / 2;
  const across = Math.floor((visible.w - 2 * margin) / cell.w);
  const down = Math.floor((visible.h - 2 * margin - labelBelow - size.h + cell.h) / cell.h);
  if (across < 1 || down < 1) return { ok: false, detail: 'The screen is too small to put desktop icons in a line, so I didn’t move anything.' };
  const spots = [];
  if (layout === 'row') {
    if (where !== 'top' && where !== 'bottom') return { ok: false, detail: 'A row goes along the top or the bottom: say which, or use a column for a side.' };
    for (let i = 0; i < across; i++) spots.push({ x: left + i * cell.w, y: where === 'top' ? top : bottom });
  } else if (layout === 'column') {
    if (where !== 'left' && where !== 'right') return { ok: false, detail: 'A column goes down the left or the right side: say which, or use a row for the top or bottom.' };
    for (let i = 0; i < down; i++) spots.push({ x: where === 'left' ? left : right, y: top + i * cell.h });
  } else {
    // A grid fills from its edge inwards: rows along the bottom or top, columns down a side.
    if (where === 'top' || where === 'bottom') {
      for (let line = 0; line < down; line++) for (let i = 0; i < across; i++) spots.push({ x: left + i * cell.w, y: where === 'top' ? top + line * cell.h : bottom - line * cell.h });
    } else {
      for (let line = 0; line < across; line++) for (let i = 0; i < down; i++) spots.push({ x: where === 'left' ? left + line * cell.w : right - line * cell.w, y: top + i * cell.h });
    }
  }
  const moving = new Set(sorted.map((item) => item.label));
  // Icons that stay are never dropped on: a spot one of them is in is passed over for the next.
  const staying = (all || []).filter((other) => other?.frame && !moving.has(other.label));
  const free = spots.filter((spot) => !staying.some((other) => overlap(footprint(spot, size, cell), footprint(centre(other.frame), other.frame, cell))));
  const words = arrangeWords(layout, where);
  if (free.length < sorted.length) {
    const taken = spots.length - free.length;
    const room = `${layout === 'grid' ? 'there' : 'it'} has room for ${free.length}${taken ? `, with ${taken} spot${taken === 1 ? '' : 's'} taken by icons that aren’t moving` : ''}`;
    const instead = layout === 'grid' ? '' : ' A grid would hold more.';
    return { ok: false, detail: `They don’t all fit ${words}: ${room}. I didn’t move anything.${instead}` };
  }
  const placed = new Map(sorted.map((item, i) => [item.label, free[i]]));

  // In an order where nothing is ever dropped on an icon not yet moved: one in the way goes first, and where two are
  // each in the other's way, one is put somewhere free for a moment.
  const at = new Map((all || []).filter((other) => other?.frame).map((other) => [other.label, { at: centre(other.frame), size: other.frame }]));
  const already = sorted.filter((item) => apart(centre(item.frame), placed.get(item.label)) <= THERE_PT).map((item) => item.label);
  let pending = sorted.filter((item) => !already.includes(item.label));
  const moves = [];
  const clear = (label, spot) => ![...at].some(([other, { at: there, size: big }]) => other !== label && overlap(footprint(spot, size, cell), footprint(there, big, cell)));
  const NO_WAY = 'I couldn’t find a way to move them without dropping one on another, so I didn’t move anything.';
  const spotsAside = parking(visible, cell, size).filter((spot) => ![...placed.values()].some((meant) => overlap(footprint(spot, size, cell), footprint(meant, size, cell))));
  // Each pass moves one to its spot, or puts aside one that's over another's spot (and once aside it's over none), so
  // this ends; the cap is only a guard, as a loop here would freeze the app.
  for (let passes = 0; pending.length; passes++) {
    if (passes > sorted.length * 3) return { ok: false, detail: NO_WAY };
    const next = pending.find((item) => clear(item.label, placed.get(item.label)));
    if (next) {
      moves.push({ label: next.label, from: at.get(next.label).at, to: placed.get(next.label) });
      at.set(next.label, { at: placed.get(next.label), size: next.frame });
      pending = pending.filter((item) => item !== next);
      continue;
    }
    // Every one left has another in its way: one of those in the way (not just any) put aside, somewhere no icon is
    // and none is going, so the spot it was over is free after.
    const blocking = pending.filter((other) => pending.some((item) => other !== item && overlap(footprint(placed.get(item.label), size, cell), footprint(at.get(other.label).at, other.frame, cell))));
    const aside = blocking.map((item) => [item, spotsAside.find((spot) => clear(item.label, spot))]).find(([, spot]) => spot);
    if (!aside) return { ok: false, detail: NO_WAY };
    const [first, spot] = aside;
    moves.push({ label: first.label, from: at.get(first.label).at, to: spot, parking: true });
    at.set(first.label, { at: spot, size: first.frame });
  }
  return { ok: true, moves, already, spots: placed, cell, words };
}

/**
 * How far apart Finder's grid puts icons, as the desktop shows it: the distance between neighbours lined up in a row
 * (across) or a column (down), when at least two pairs agree on it, and it's at least what an icon and its name take
 * (`least`) and not half as much again. Undefined across or down when the desktop doesn't show it.
 */
export function gridStep(icons, least) {
  const middles = icons.filter((icon) => icon?.frame).map((icon) => centre(icon.frame));
  const most = (gaps) => {
    const counts = new Map();
    for (const gap of gaps) {
      const near = [...counts.keys()].find((seen) => Math.abs(seen - gap) <= 4);
      counts.set(near ?? gap, (counts.get(near ?? gap) || 0) + 1);
    }
    const best = [...counts].filter(([, count]) => count >= 2).sort((a, b) => b[1] - a[1] || a[0] - b[0])[0];
    return best ? Math.round(best[0]) : undefined;
  };
  const neighbours = (along, across, floor) => {
    const gaps = [];
    for (const one of middles) {
      const next = middles.filter((other) => Math.abs(other[across] - one[across]) <= 2 && other[along] > one[along]).map((other) => other[along] - one[along]);
      if (next.length) gaps.push(Math.min(...next));
    }
    return gaps.filter((gap) => gap >= floor && gap <= floor * 1.5);
  };
  return { w: most(neighbours('x', 'y', least.w)), h: most(neighbours('y', 'x', least.h)) };
}

/** Spots anywhere on the screen, a cell apart, from its middle outwards: where an icon can wait while another moves. */
function parking(visible, cell, size) {
  const { margin, labelBelow } = ARRANGE_GEOMETRY;
  const spots = [];
  for (let y = visible.y + margin + size.h / 2; y <= visible.y + visible.h - margin - labelBelow - size.h / 2; y += cell.h) {
    for (let x = visible.x + margin + cell.w / 2; x <= visible.x + visible.w - margin - cell.w / 2; x += cell.w) spots.push({ x, y });
  }
  const middle = { x: visible.x + visible.w / 2, y: visible.y + visible.h / 2 };
  return spots.sort((a, b) => apart(a, middle) - apart(b, middle));
}

/** What covers a spot, in words: "Code’s window “jester-extension”", "the Dock". */
function overWords(reply) {
  const app = tidy(reply?.over, 40);
  const window = tidy(reply?.window, 60);
  if (/^dock$/i.test(app)) return 'the Dock';
  // macOS 26's desktop widgets are Notification Center's.
  if (/^notification cent(?:er|re)$/i.test(app)) return 'a desktop widget';
  if (!app) return 'something';
  return window ? `${app}’s window ${quoted(window)}` : app;
}

/**
 * The icons dragged where planArrangement put them, one at a time, with the real mouse: the "different agent" for the
 * mouse, run by rule. Before anything moves: every spot hit-tested, the desktop given the keyboard by a click on the
 * first icon (which selects only it), and Finder's View › Sort By set to None (any other sort snaps a dragged icon
 * back into its grid). Then for each: the pointer still where the last drag left it (else the user has it, and it
 * stops), the spot still the desktop's and free, only that icon selected, the drag, and the desktop read again.
 *
 * @param {object} deps
 * @param {object} deps.snapshot  the desktop read the model chose from (snapshot.desktop, its elements, `visible`)
 * @param {{ids:number[], layout:string, where:string, order?:string}} deps.action
 * @param {{call:Function}} deps.driver
 * @param {() => Promise<object>} deps.read  the desktop read again, numbered (host.js read({desktop:true}))
 * @param {() => Promise<{pid?:number, desktop?:boolean}>} deps.focused  what has the keyboard (host.js focusedNow)
 * @param {() => Promise<boolean>} deps.handsOff  the user has moved the pointer since this task last put it somewhere
 * @param {(at:{x:number,y:number}) => void} deps.pointerAt  where this task has just left the pointer
 * @param {(task:Function) => Promise} [deps.quietly]  accessibility work with Jester's overlays hidden
 * @param {(ms:number) => Promise<void>} [deps.wait]
 * @param {AbortSignal} [deps.signal]
 * @returns {Promise<{ok:boolean, detail:string, snapshot?:object, takeover?:true, final?:true}>}  `final`: it stopped
 *   part way, and that's the task's end, said as it is
 */
export async function runArrangement({ snapshot, action, driver, read, focused, handsOff, pointerAt = () => undefined, quietly = (task) => task(), wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms)), signal }) {
  if (!snapshot?.desktop) return { ok: false, detail: NOT_DESKTOP };
  const items = action.ids.map((id) => elementById(snapshot, id));
  const missing = action.ids.filter((_, i) => !items[i]);
  if (missing.length) return { ok: false, detail: `There is no element ${missing.join(', ')} on this screen.` };
  const odd = items.find((item) => item.role !== 'file' && item.role !== 'folder');
  if (odd) return { ok: false, detail: `${quoted(odd.label || odd.role)} isn’t a desktop icon, so nothing was moved.` };
  if (!snapshot.visible) return { ok: false, detail: OLD_HANDS };
  const plan = planArrangement({ items, all: snapshot.elements, visible: snapshot.visible, layout: action.layout, where: action.where, order: action.order });
  if (!plan.ok) return plan;
  const { moves, cell, words } = plan;
  const count = items.length;
  if (!moves.length) return { ok: true, detail: `${count === 1 ? 'It’s' : 'They’re'} already ${words}.`, snapshot };
  const finder = snapshot.app?.pid;
  const ask = (x, y) => driver.call('desktopAt', { x: Math.round(x), y: Math.round(y) });

  // Every spot looked at before anything is done: what's in the way is said with nothing moved.
  let before;
  /** Whether the driver names the icon under a point: then one is picked up only where it's named. */
  let named = false;
  try {
    before = await quietly(async () => {
      for (const move of moves) {
        const from = await ask(move.from.x, move.from.y);
        if (from?.icon) named = true;
        if (from?.desktop !== true) return `${quoted(move.label)} is under ${overWords(from)}, so I can’t pick it up. I didn’t move anything.`;
        if (from.icon && from.icon !== move.label) return `${quoted(from.icon)} is over ${quoted(move.label)}, so I can’t pick it up. I didn’t move anything.`;
        const to = await ask(move.to.x, move.to.y);
        if (to?.desktop !== true) return `${overWords(to)} covers part of the desktop where they’d go, so I didn’t move anything. Move it out of the way and ask again.`.replace(/^./, (first) => first.toUpperCase());
      }
      return '';
    });
  } catch (err) {
    // A driver that has no desktopAt (an older one, still running): nothing can be checked, so nothing is moved.
    return { ok: false, detail: /unknown|variant|desktopAt/i.test(String(err?.message)) ? OLD_HANDS : `I couldn’t check where they’d go (${tidy(err?.message, 120)}), so I didn’t move anything.` };
  }
  if (before) return { ok: false, detail: before };

  const start = await driver.call('cursor').catch(() => null);
  let latest = snapshot;
  let done = 0;
  const notMoved = [];
  let sortNote = '';
  let tookOver = false;
  /** The icon whose drag is under way, for a driver call that fails part way. */
  let dragging = '';
  /** Icons put in their spots so far. */
  const moved = new Set(plan.already);
  const byLabel = (read_, label) => (read_?.elements || []).find((item) => item.label === label);
  /** The words for how far it got, for a stop part way, and Sort By turned off if it was. */
  const sofar = () => `${done ? ` I’d moved ${done} of ${count}.` : ' Nothing had been moved yet.'}${sortNote}`;
  const result = (outcome) => ({ ...outcome, snapshot: latest });

  try {
    // The desktop given the keyboard: a click on the first icon, which selects only it (a plain click on the desktop).
    const first = byLabel(latest, moves[0].label);
    const firstAt = round(centre(first.frame));
    // Only it selected first: a click on one of several selected leaves them all selected until it's let go.
    await quietly(() => driver.call('selectMany', { snapshot: latest.snapshot, elements: [first.id] })).catch(() => undefined);
    await driver.call('click', firstAt);
    pointerAt(firstAt);
    await wait(250);
    const keyboard = await focused().catch(() => ({}));
    if (keyboard?.pid !== finder || keyboard?.desktop !== true) {
      return result({ ok: false, detail: `I clicked ${quoted(first.label)}, but the desktop didn’t take the keyboard, so I couldn’t check how Finder sorts it. I didn’t move anything.` });
    }

    // Sort By other than None snaps a dragged icon back into Finder's grid: turned off first, and said.
    const sorting = await quietly(() => driver.call('menu', { pid: finder, path: ['View', 'Sort By'], press: false })).catch(() => null);
    const options = Array.isArray(sorting?.items) ? sorting.items : [];
    const sortedBy = options.find((item) => item?.marked && !/^snap to grid$/i.test(String(item.title)));
    const none = options.find((item) => /^none$/i.test(String(item?.title || '')));
    if (!sortedBy || !/^none$/i.test(String(sortedBy.title))) {
      try {
        await quietly(() => driver.call('menu', { pid: finder, path: [...(sorting?.path || ['View', 'Sort By']), none?.title || 'None'], press: true, exact: true }));
      } catch {
        const by = sortedBy ? ` by ${tidy(sortedBy.title, 30)}` : '';
        return result({ ok: false, detail: `Finder keeps the desktop sorted${by}, and I couldn’t turn that off, so I didn’t move anything: they’d only snap back.` });
      }
      sortNote = sortedBy ? ` I turned off Sort by ${tidy(sortedBy.title, 30)} so they’d stay where I put them.` : ' I set the desktop’s Sort By to None so they’d stay where I put them.';
    }

    for (const move of moves) {
      let slow = false;
      for (;;) {
        if (signal?.aborted) return result({ ok: false, final: true, detail: `Stopped.${sofar()}` });
        if (await handsOff()) {
          tookOver = true;
          return result({ ok: false, final: true, takeover: true, detail: `You moved the mouse, so I stopped and left it to you.${sofar()}` });
        }
        const item = byLabel(latest, move.label);
        if (!item?.frame) return result({ ok: false, final: true, detail: `${quoted(move.label)} isn’t on the desktop any more, so I stopped.${sofar()}` });
        const from = round(centre(item.frame));
        const to = round(move.to);
        // Nothing not yet moved where it goes (dropped on a folder, a file goes into it). One already put in its spot
        // is in a spot of its own, wherever Finder's grid nudged it.
        const inWay = (latest.elements || []).find((other) => other.label !== move.label && !moved.has(other.label) && other.frame && overlap(footprint(to, item.frame, cell), footprint(centre(other.frame), other.frame, cell)));
        if (inWay) return result({ ok: false, final: true, detail: `${quoted(inWay.label)} is where ${quoted(move.label)} would go, so I stopped rather than drop one on the other.${sofar()}` });
        const check = await quietly(async () => ({ from: await ask(from.x, from.y), to: await ask(to.x, to.y) })).catch(() => null);
        // Picked up only where it is: a drag from an empty spot draws a selection box; from another icon, moves that one.
        if (check?.from?.desktop !== true || (check.from.icon && check.from.icon !== move.label) || (named && !check.from.icon)) {
          const why = check?.from?.desktop === true && !check.from.icon ? 'isn’t where I last saw it' : `is covered by ${check?.from?.icon ? quoted(check.from.icon) : overWords(check?.from)} now`;
          return result({ ok: false, final: true, detail: `${quoted(move.label)} ${why}, so I stopped.${sofar()}` });
        }
        // Its own icon there is no matter: one a little off its spot (Snap to Grid's nudge) is moved onto it.
        if (check?.to?.desktop !== true || (check.to.icon && check.to.icon !== move.label)) {
          const what = check?.to?.icon ? quoted(check.to.icon) : overWords(check?.to);
          return result({ ok: false, final: true, detail: `${what} is where ${quoted(move.label)} would go now, so I stopped.${sofar()}`.replace(/^./, (c) => c.toUpperCase()) });
        }
        // Only this one selected: a selection of several is dragged as one. The driver says how many are selected after
        // (`total`): Finder may add to a selection rather than replace it, so anything but just this one is a click on it,
        // which selects only it.
        {
          const chosen = await quietly(() => driver.call('selectMany', { snapshot: latest.snapshot, elements: [item.id] })).then((reply) => reply?.total === 1, () => false);
          if (!chosen) {
            await driver.call('click', from);
            pointerAt(from);
          }
        }
        dragging = move.label;
        const finished = await dragOnce({ driver, from, to, slow, wait, signal, pointerAt });
        dragging = '';
        if (finished === 'took over') {
          tookOver = true;
          return result({ ok: false, final: true, takeover: true, detail: `You moved the mouse, so I stopped and left it to you.${sofar()}` });
        }
        if (finished === 'stopped') return result({ ok: false, final: true, detail: `Stopped.${sofar()}` });
        await wait(SETTLE_MS);
        let seen;
        try {
          seen = await read();
        } catch (err) {
          return result({ ok: false, final: true, detail: `I couldn’t read the desktop again after moving ${quoted(move.label)}, so I stopped.${sofar()}` });
        }
        // One gone from the desktop: it may be in a folder. Nothing more is done.
        const prior = latest;
        const gone = (prior.elements || []).map((other) => other.label).filter((label) => !byLabel(seen, label));
        latest = seen;
        if (gone.length) {
          const name = gone.includes(move.label) ? move.label : gone[0];
          return result({ ok: false, final: true, detail: `${quoted(name)} disappeared from the desktop after I dropped it; it may have gone into a folder. I stopped.${done ? ` I’d moved ${done} of ${count} before that.` : ''}${sortNote}` });
        }
        // Others moved with it: more than it was selected, and dragged as one. Nothing more is done.
        const alsoMoved = (prior.elements || []).filter((other) => other.label !== move.label && other.frame && byLabel(seen, other.label)?.frame && apart(centre(other.frame), centre(byLabel(seen, other.label).frame)) > STAYED_PT).map((other) => quoted(other.label));
        if (alsoMoved.length) {
          return result({ ok: false, final: true, detail: `${list(alsoMoved.slice(0, 3))}${alsoMoved.length > 3 ? ` and ${alsoMoved.length - 3} more` : ''} moved along with ${quoted(move.label)} when I dragged it (more than one was selected), so I stopped.${sofar()}` });
        }
        let after = centre(byLabel(seen, move.label).frame);
        // Where it was still: Finder may not have said where it went yet. Looked at once more before it's tried again.
        if (apart(after, to) > Math.max(cell.w, cell.h) && apart(after, from) <= STAYED_PT) {
          await wait(SETTLE_MS);
          const again = await read().catch(() => null);
          const there = again && byLabel(again, move.label);
          if (there?.frame) {
            latest = again;
            after = centre(there.frame);
          }
        }
        if (apart(after, to) <= Math.max(cell.w, cell.h)) {
          if (!move.parking) {
            done += 1;
            moved.add(move.label);
          }
          break;
        }
        if (apart(after, from) <= STAYED_PT && !slow) {
          slow = true;
          continue;
        }
        notMoved.push(`${quoted(move.label)} (${apart(after, from) <= STAYED_PT ? 'it didn’t move when I dragged it, twice' : 'it landed somewhere else'})`);
        break;
      }
    }
  } catch (err) {
    // A driver call failed (timed out, say). A drag under way was let go where it was picked up (dragOnce); whether
    // it's still on the desktop is looked at, and how far it got is said, as the task's end once anything's changed.
    const why = tidy(err?.message || err?.code || 'an error', 120);
    const changed = Boolean(done || sortNote || dragging);
    let gone = false;
    if (dragging) {
      const seen = await read().catch(() => null);
      if (seen) {
        latest = seen;
        gone = !byLabel(seen, dragging);
      }
    }
    if (gone) return result({ ok: false, final: true, detail: `${quoted(dragging)} disappeared from the desktop while I was moving it (my hands failed: ${why}); it may have gone into a folder. I stopped.${done ? ` I’d moved ${done} of ${count} before that.` : ''}${sortNote}` });
    const where = !dragging ? ', so I stopped' : err?.stuck ? ` while I was moving ${quoted(dragging)}, and I couldn’t let go of the mouse button: click once to let go of it. I stopped` : ` while I was moving ${quoted(dragging)}, so I let go of it where I picked it up and stopped`;
    return result({ ok: false, ...(changed ? { final: true } : {}), detail: `My hands failed (${why})${where}.${changed ? sofar() : ' I didn’t move anything.'}` });
  } finally {
    // The pointer back where it was, unless the user has it.
    if (!tookOver && Number.isFinite(start?.x) && Number.isFinite(start?.y)) {
      await driver.call('move', { x: start.x, y: start.y }).catch(() => undefined);
      pointerAt({ x: start.x, y: start.y });
    }
  }
  const placed = done + plan.already.length;
  if (notMoved.length) return result({ ok: false, final: true, detail: `I moved ${placed} of ${count} ${words}. Not moved: ${list(notMoved)}.${sortNote}` });
  const stayed = plan.already.length;
  if (stayed) return result({ ok: true, detail: `Moved ${done} ${words}; ${stayed === 1 ? `${quoted(plan.already[0])} was` : `the other ${stayed} were`} already there.${sortNote}` });
  return result({ ok: true, detail: `Moved ${count === 1 ? 'it' : count === 2 ? 'both' : `all ${count}`} ${words}.${sortNote}` });
}

/**
 * One drag with the real mouse: down on the icon's middle, moved there in steps a frame apart, held a moment, let go,
 * always let go. Stopped part way (Esc twice), the pointer not where the last step put it (the user's hand), or a
 * driver call failing (it's thrown after), it's taken back to where it was picked up and let go there, so nothing is
 * dropped on the way.
 * @returns {Promise<'done'|'stopped'|'took over'>}
 */
async function dragOnce({ driver, from, to, slow, wait, signal, pointerAt }) {
  const steps = Math.min(DRAG.most, Math.max(DRAG.least, Math.round(apart(from, to) / DRAG.per))) * (slow ? DRAG.slow : 1);
  const stepMs = slow ? DRAG.slowStepMs : DRAG.stepMs;
  await driver.call('move', from);
  pointerAt(from);
  await wait(DRAG.downMs);
  let at = from;
  /** Unset until the drag ends: a driver call that fails part way leaves it unset, and that's let go where it began. */
  let outcome;
  try {
    // Pressed inside the try: whatever happens from here, the button is let go.
    await driver.call('button', { ...from, down: true });
    for (let step = 1; step <= steps; step++) {
      if (signal?.aborted) {
        outcome = 'stopped';
        break;
      }
      await wait(stepMs);
      const now = await driver.call('cursor').catch(() => null);
      if (Number.isFinite(now?.x) && Math.hypot(now.x - at.x, now.y - at.y) > SLACK_PX) {
        outcome = 'took over';
        break;
      }
      at = { x: Math.round(from.x + ((to.x - from.x) * step) / steps), y: Math.round(from.y + ((to.y - from.y) * step) / steps) };
      await driver.call('move', at);
    }
    if (!outcome) {
      await wait(slow ? DRAG.slowHoldMs : DRAG.holdMs);
      outcome = 'done';
    }
  } finally {
    // Anything but a finished drag (stopped, the user's hand, a driver call that failed) is let go where it was picked
    // up: a point on the way may be a folder, an app or a window. The release goes there even if the move back fails.
    if (outcome !== 'done') {
      at = from;
      await driver.call('move', from).catch(() => undefined);
    }
    // Let go, and once more a moment later if that failed: a button left down is a drag the user didn't start.
    const up = () => driver.call('button', { ...at, down: false });
    await up().catch(async () => {
      await wait(DRAG.downMs);
      await up().catch((err) => {
        throw Object.assign(err instanceof Error ? err : new Error(tidy(err?.message || err?.code || err, 120)), { stuck: true });
      });
    });
    pointerAt(at);
  }
  return outcome;
}

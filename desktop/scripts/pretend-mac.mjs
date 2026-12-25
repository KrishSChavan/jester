/**
 * A pretend Mac for path-check.mjs: apps with windows, controls, menus and keys, answering the calls jester-driver
 * answers, so the assistant's real host, planner and loop work it as they would the real one, and nothing on this
 * computer is touched. Time is pretend too: a wait only moves the clock on, so what a run costs is its model's
 * thinking, and what it would have waited is still counted.
 *
 * An app is {name, screen(world, app), keys?, menus?, ...}: `screen` gives {title, elements}, an element being the
 * driver's ({role, label, value, checked, in, …}) with `press` (what pressing it does), `field` (the app.fields key
 * its text is kept in) and `enter` (what Enter in it does). `fails`: how many times opening it doesn't bring it to
 * the front first (a window minimized, or on another Space); `missing`: it isn't installed.
 */

import { kindOf } from '../src/main/agent/landmarks.js';

const same = (a, b) => String(a ?? '').trim().toLowerCase() === String(b ?? '').trim().toLowerCase();
const squash = (text) => String(text ?? '').replace(/\s+/g, ' ').trim();
const AX = { textfield: 'AXTextField', searchfield: 'AXTextField', textarea: 'AXTextArea', combobox: 'AXComboBox' };
/** As voice-runner.js gives up on an app that won't come forward: 33 looks, 150 ms apart. */
const GIVE_UP_MS = 5000;

export function pretendMac({ apps, front }) {
  let skipped = 0;
  const now = () => Date.now() + skipped;
  const wait = async (ms) => {
    skipped += Math.max(0, ms || 0);
    await new Promise((resolve) => setImmediate(resolve));
  };
  const world = { apps: [], front: null, log: [], sent: [], said: {}, places: {}, pointer: { x: 5, y: 5 } };
  world.apps = apps.map((app, index) => ({ pid: 100 + index, fields: {}, running: true, failed: 0, focus: '', screen: () => ({ title: app.name, elements: [] }), ...app }));
  world.app = (name) => world.apps.find((app) => same(app.name, name) || (app.names || []).some((other) => same(other, name)));
  world.front = world.app(front);
  let number = 0;
  let last = { number: 0, elements: [], app: null };

  /** The window of an app now: its elements numbered and laid out down the window, unless they say where they are. */
  function view(app) {
    const { title, elements } = app.screen(world, app);
    return {
      title,
      elements: elements.filter(Boolean).map((element, id) => {
        const value = element.field ? squash(app.fields[element.field]).slice(0, 200) : element.value;
        return { depth: 3, frame: { x: 120 + (id % 4) * 170, y: 90 + Math.floor(id / 4) * 34, w: 160, h: 28 }, ...element, id, ...(value ? { value } : {}), ...(element.field && app.focus === element.field ? { focused: true } : {}) };
      })
    };
  }
  const shown = ({ press, field, enter, slide, ...element }) => element;
  const focusedOf = (app) => view(app).elements.find((element) => element.field && element.field === app.focus);

  function pressed(app, element) {
    if (element.disabled) throw new Error('it is greyed out');
    if (element.field) app.focus = element.field;
    else if (element.press) element.press(world, app);
    else throw new Error('AXPress didn’t work on it');
    world.log.push(`press ${element.label || element.field}`);
  }

  function menuOf(app, path) {
    const titles = Object.keys(app.menus || {});
    const found = titles.find((title) => title.split(' > ').every((part, index) => same(part.replace(/…$/, ''), String(path[index] ?? '').replace(/(?:…|\.\.\.)$/, ''))) && title.split(' > ').length === path.length);
    if (found) return found;
    const tops = [...new Set(titles.map((title) => title.split(' > ')[0]))];
    if (!tops.some((top) => same(top, path[0]))) throw new Error(`no “${path[0]}” in the menu bar; there is: ${tops.join(', ')}`);
    throw new Error(`no “${path[1] ?? ''}” in ${path[0]}; there is: ${titles.filter((title) => same(title.split(' > ')[0], path[0])).map((title) => title.split(' > ')[1]).join(', ')}`);
  }

  function key(app, name, modifiers = []) {
    const chord = [...['cmd', 'ctrl', 'alt', 'shift'].filter((one) => modifiers.includes(one)), name].join('+');
    world.log.push(`key ${chord}`);
    if (app.keys?.[chord]) return app.keys[chord](world, app);
    const field = focusedOf(app);
    if (chord === 'enter' && field?.enter) return field.enter(world, app);
    if (chord === 'enter' && field?.role === 'textarea') app.fields[field.field] = `${app.fields[field.field] || ''}\n`;
    if (chord === 'cmd+a' && field) app.selected = true;
    if (['delete', 'backspace'].includes(chord) && field) app.fields[field.field] = app.selected ? '' : String(app.fields[field.field] || '').slice(0, -1);
    if (chord !== 'cmd+a') app.selected = false;
    return undefined;
  }

  function type(app, text) {
    world.log.push(`type ${text}`);
    if (app.typed) return app.typed(world, app, text);
    const field = focusedOf(app);
    if (!field) return undefined;
    app.fields[field.field] = app.selected ? text : `${app.fields[field.field] || ''}${text}`;
    app.selected = false;
    return undefined;
  }

  /** As jester-driver gives a landmark, for a window that's all one part. */
  const marked = ({ id, role, label, value, frame, focused, selected, checked }) => ({ kind: role === 'text' ? 'text' : kindOf(role), role, region: 'main', id, frame, ...(label ? { label } : {}), ...(value !== undefined ? { value } : {}), ...(focused ? { focused } : {}), ...(selected ? { selected } : {}), ...(checked !== undefined ? { checked } : {}) });
  const info = (app) => ({ pid: app.pid, name: app.name });
  const calls = {
    snapshot({ pid, peek, landmarks }) {
      const app = world.apps.find((one) => one.pid === pid) || world.front;
      const { title, elements } = view(app);
      if (!peek) last = { number: (number += 1), elements, app };
      return { snapshot: peek ? null : number, app: info(app), window: { title, id: app.pid, frame: { x: 100, y: 50, w: 900, h: 700 } }, elements: elements.map(shown), truncated: false, ...(landmarks ? { landmarks: elements.map(shown).map(marked) } : {}) };
    },
    frontmost: () => ({ app: info(world.front), active: info(world.front), top: info(world.front), window: { title: view(world.front).title } }),
    focused() {
      const field = focusedOf(world.front);
      return { element: { role: field ? AX[field.role] || 'AXTextArea' : 'AXWindow', secure: false }, app: { pid: world.front.pid }, secureInput: false };
    },
    act({ snapshot, element: id, action, value, after }) {
      if (snapshot !== last.number) throw new Error('the screen has been read again since; use the newest numbers');
      const { app } = last;
      if (/^scroll/.test(action)) return app.scroll ? { moved: app.scroll(world, app, value) !== false } : { moved: false, atEnd: true };
      const element = view(app).elements[id];
      if (!element) throw new Error('it has gone from the screen');
      if (['point', 'pointBehind'].includes(action)) return { x: element.frame.x + 5, y: element.frame.y + 5 };
      if (action === 'open' && element.open) return element.open(world, app), world.log.push(`open ${element.label}`), {};
      if (['press', 'open'].includes(action)) return pressed(app, element), {};
      if (action === 'focus') return element.field && (app.focus = element.field), {};
      if (element.slide && action === 'setValue') {
        // As jester-driver sets one: a number on its scale (0 to 100 here), or a percent of it.
        const asked = Number(String(value).replace(/\s*(?:%|percent)$/i, ''));
        if (!Number.isFinite(asked) || asked < 0 || asked > 100) throw new Error(`“${value}” isn’t a number from 0 to 100`);
        element.slide(world, app, asked);
        world.log.push(`slide ${element.label} ${asked}`);
        return { value: asked, landed: true, asked, min: 0, max: 100, percent: asked, via: 'value', steps: 0 };
      }
      if (!element.field) throw new Error('it holds no text');
      const text = String(app.fields[element.field] || '');
      if (action === 'read') return { value: text.slice(0, 2000), tail: text.slice(-2000), length: text.length, ...(value !== undefined ? { contains: squash(text).toLowerCase().includes(squash(value).toLowerCase()) } : {}) };
      if (action === 'setValue') app.fields[element.field] = value;
      else if (action === 'appendValue') app.fields[element.field] = `${text}${value}`;
      else if (action === 'insertAfter' && text.split(after).length === 2) app.fields[element.field] = text.replace(after, () => `${after}${value}`);
      else throw new Error(`can’t ${action} here`);
      world.log.push(`${action} ${value}`);
      return { value: app.fields[element.field], landed: true };
    },
    menu({ pid, path, press }) {
      const app = world.apps.find((one) => one.pid === pid) || world.front;
      const found = menuOf(app, path);
      if (press) {
        world.log.push(`menu ${found}`);
        app.menus[found](world, app);
      }
      return { path: found.split(' > '), enabled: true };
    },
    /** The menu command a shortcut stands for, as the real driver finds it: `shortcuts`, a chord to its menu titles. */
    shortcut({ pid, key: name, modifiers = [] }) {
      const app = world.apps.find((one) => one.pid === pid) || world.front;
      const path = app.shortcuts?.[[...['cmd', 'ctrl', 'alt', 'shift'].filter((one) => modifiers.includes(one)), name].join('+')];
      return path ? { found: true, path: path.split(' > ') } : { found: false };
    },
    key: ({ key: name, modifiers }) => (key(world.front, name, modifiers), {}),
    text: ({ text }) => (type(world.front, text), {}),
    cursor: () => ({ ...world.pointer }),
    move: ({ x, y }) => ((world.pointer = { x, y }), {}),
    click({ x, y }) {
      world.pointer = { x, y };
      const hit = view(world.front).elements.find(({ frame }) => x >= frame.x && y >= frame.y && x <= frame.x + frame.w && y <= frame.y + frame.h);
      if (hit) pressed(world.front, hit);
      return {};
    },
    selectMany: () => ({}),
    scroll: () => ({}),
    glance: () => ({ allowed: false }),
    secureInput: () => ({ secureInput: false }),
    elementAt: () => ({}),
    /** Every window, as the driver's `windows` gives them (a driver without it refuses the call). */
    windows: () => ({
      windows: world.apps
        .filter((app) => app.running)
        .map((app) => ({ pid: app.pid, app: app.name, title: view(app).title, screen: { index: (world.places[app.name]?.screen || app.on) === 'laptop' ? 0 : 1, name: world.places[app.name]?.screen || app.on || 'monitor' }, state: app === world.front ? 'front' : app.fails > app.failed ? (/space/i.test(app.state || '') ? 'elsewhere' : 'minimized') : 'covered' })),
      screens: [{ index: 0, name: 'laptop' }, { index: 1, name: 'monitor' }]
    })
  };

  const opened = (app) => {
    if (app.failed < (app.fails || 0)) {
      app.failed += 1;
      skipped += GIVE_UP_MS;
      return false;
    }
    app.running = true;
    world.front = app;
    return true;
  };
  const find = (name) => world.app(name) || world.apps.find((app) => app.name.toLowerCase().includes(String(name).toLowerCase()) || String(name).toLowerCase().includes(app.name.toLowerCase()));

  return {
    world,
    now,
    wait,
    /** What the clock was moved on by: the waiting a real run would have done. */
    waited: () => skipped,
    host: {
      driver: {
        async call(cmd, params = {}) {
          if (!calls[cmd]) throw new Error(`bad request: unknown command ${cmd}`);
          return calls[cmd](params);
        }
      },
      async openApp(name) {
        const app = find(name);
        if (!app || app.missing) return { ok: false, missing: true, text: `No app called “${name}” is installed.` };
        const was = app.running;
        world.log.push(`open ${app.name}`);
        if (!opened(app)) return { ok: false, text: `${app.name} didn’t come to the front.` };
        skipped += was ? 550 : 2000;
        return { ok: true, text: was ? `Switched to ${app.name}` : `Opening ${app.name}` };
      },
      async appState(name) {
        const app = find(name);
        return !app || app.missing ? { name: String(name), running: false, missing: true } : { name: app.name, running: !!app.running };
      },
      async activate({ pid }) {
        const app = world.apps.find((one) => one.pid === pid);
        if (app) opened(app);
      },
      async openUrl(url) {
        const browser = world.app('Google Chrome');
        world.log.push(`url ${url}`);
        browser.go?.(world, browser, url);
        world.front = browser;
      },
      async dispatch(action) {
        world.log.push(`media ${action}`);
        return { ok: true };
      },
      async place({ app: name, pid, where, screen }) {
        const app = name ? find(name) : world.apps.find((one) => one.pid === pid);
        if (!app) return { ok: false, text: `${name} didn’t open, so nothing was moved.` };
        if (name && !opened(app)) return { ok: false, text: `${app.name} didn’t come forward, so nothing was moved.` };
        const refused = app.place?.(world, app, { where, screen });
        if (refused) return { ok: false, text: refused };
        world.places[app.name] = { where, screen };
        world.log.push(`place ${app.name} ${where} ${screen}`);
        return { ok: true, text: `${app.name}: ${where} on the ${screen}` };
      },
      platform: 'darwin',
      features: () => ['landmarks', 'windows', 'setNumber'],
      behind: () => false,
      now,
      wait
    }
  };
}

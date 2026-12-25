/**
 * Working behind your windows, tried for real: jester-driver and the assistant's host (src/main/agent/host.js)
 * against two windows of this check's own, which open in a corner without coming to the front: a web page (Electron,
 * so Chromium) and, where Swift is installed, a small Mac window with a button, a canvas, fields and two menu-bar
 * icons. Nothing of yours is touched: every command that would move the real pointer or press a real key is refused
 * before it reaches the driver, and the host is told another app is in front, so whatever it does it must do to
 * the page where it is.
 *
 * Then what a window says of itself besides its controls (a snapshot's landmarks), a slider set to a number, and where
 * each window is (the driver's `windows`), on windows of its own again: showing (one lies over yours for a moment, and
 * never takes the front), covered, minimized, hidden, its app not answering or stuck while opening and, when the Mac has another desktop to put
 * one on, elsewhere.
 *
 *   node spikes/behind-check.mjs          (from desktop/, with Accessibility allowed for the terminal it runs in)
 *   node spikes/behind-check.mjs --windows    full screen and coming to the front too, which TAKES THE SCREEN OVER for a few seconds
 *
 * It needs the driver built (npm run driver); JESTER_DRIVER_BINARY tries another build. Screen Recording, where allowed,
 * lets it check the glance too.
 */
import { execFileSync, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createDesktopHost, glanceChanged, scrubbedSnapshot } from '../src/main/agent/host.js';
import { landmarkText } from '../src/main/agent/landmarks.js';
import { startDriver } from '../src/main/driver.js';
import { createCodes } from '../src/main/messages/codes.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
let failed = 0;
const check = (name, ok, detail = '') => {
  if (!ok) failed += 1;
  console.log(`${ok ? '  ok  ' : '  FAIL'}  ${name}${detail ? `  (${detail})` : ''}`);
};
const build = process.env.JESTER_DRIVER_BINARY ? { binary: process.env.JESTER_DRIVER_BINARY } : {};
const real = startDriver(build);
const hello = await real.call('hello');
if (hello.platform !== 'macos' || !hello.permissions?.accessibility) {
  console.log('This check is for a Mac, with Accessibility allowed for the app it runs in. Nothing was tried.');
  real.close();
  process.exit(1);
}
const ask = (cmd, params) => real.call(cmd, params).then(({ id, ok, ...rest }) => rest, (err) => ({ error: err.message }));
const started = (child) => new Promise((resolve, reject) => {
  child.stdout.on('data', (data) => { const found = String(data).match(/pid (\d+)/); if (found) resolve(Number(found[1])); });
  child.on('exit', () => reject(new Error('the test window closed before it opened')));
});
const cursor = await ask('cursor');

// --- A web page (Chromium), worked by the real host.
console.log('A web page behind other windows, through the assistant’s own host:');
/** What the made-up windows have in their password fields, new each time: never to be in anything read of them. */
const madeUp = `made-up-${randomUUID()}`;
const env = { ...process.env, JESTER_CHECK_TYPED: madeUp };
delete env.ELECTRON_RUN_AS_NODE;
const electron = path.join(here, '../node_modules/electron/dist/Electron.app/Contents/MacOS/Electron');
const page = spawn(electron, [path.join(here, 'behind/page-window.cjs'), '60'], { stdio: ['ignore', 'pipe', 'ignore'], env });
const pagePid = await started(page);
const REAL_INPUT = new Set(['click', 'move', 'button', 'scroll', 'key', 'text', 'media', 'activateApp', 'quitApp', 'hideApp', 'placeWindow', 'windowAt', 'moveWindow', 'menuBar', 'menu']);
let refused = 0;
const guarded = {
  call: async (cmd, params) => {
    if (REAL_INPUT.has(cmd)) {
      refused += 1;
      throw new Error(`refused in this check: ${cmd}`);
    }
    // Another app is in front, as far as the host knows: it must work the page where it is.
    if (cmd === 'frontmost') return { app: { pid: 1, name: 'Somebody Else' } };
    return real.call(cmd, params);
  }
};
let brought = 0;
const host = createDesktopHost({ driver: guarded, activate: async () => (brought += 1), openApp: async () => ({ ok: false, text: '' }), openUrl: async () => undefined, dispatch: async () => ({ ok: false }), pid: pagePid, platform: 'darwin' });
await pause(1800);
let screen = (await host.observe()).snapshot;
const said = () => String(screen?.window?.title || '');
const id = (label) => screen.elements.find((element) => element.label === label)?.id;
const step = async (action) => {
  const result = await host.execute(action, screen, { verify: true });
  screen = result.snapshot || (await host.observe()).snapshot;
  return result;
};
check('the page is read by its process', id('Go') !== undefined && id('Words') !== undefined, `${screen?.elements?.length ?? 0} controls`);
await step({ action: 'click', id: id('Go') });
check('a button pressed', /go=1 trusted=1 active=1/.test(said()));
const go = screen.elements.find((element) => element.label === 'Go');
const square = { x: go.frame.x + 320, y: go.frame.y + go.frame.h + 70 };
const first = await step({ action: 'click', x: 1, y: 1, what: 'the square', at: square });
check('a spot with no control clicked where it is', /behind the window in front/.test(first.detail || ''), first.detail);
const again = await step({ action: 'click', x: 1, y: 1, what: 'the square', at: square });
if (hello.permissions.screenCapture) check('a click that changed only pixels is seen', /The screen changed where it was clicked/.test(again.changes || ''), again.changes);
else console.log('  --    the glance wasn’t checked: Screen Recording isn’t allowed here');
const canvas = await step({ action: 'click', x: 1, y: 1, what: 'the grey box', at: { x: go.frame.x + 100, y: go.frame.y + go.frame.h + 70 } });
check('a click lands where it was aimed', /canvas=1 at=100,58/.test(said()), said().match(/canvas=\S+ at=\S*/)?.[0]);
const typed = await step({ action: 'type', id: id('Words'), text: 'desk lamp under $30', enter: true });
check('text typed over a field, then Return', typed.ok && /sub=1 .*i=\[desk lamp under \$30\]/.test(said()), typed.detail);
const added = await step({ action: 'type', id: id('Notes'), text: ' gamma', mode: 'append' });
check('text added to the end of a longer one', added.ok && /t=\[alpha beta gamma\]/.test(said()), added.detail);
const after = await step({ action: 'type', id: id('Notes'), text: ' NEW', after: 'alpha' });
check('text put after chosen words', after.ok && /t=\[alpha NEW beta gamma\]/.test(said()), after.detail);
const tab = await step({ action: 'press', keys: 'tab' });
check('a key reaches it', tab.ok && /last=Tab/.test(said()));
check('nothing was brought forward, and no real key or click was asked for', brought === 0 && refused === 0, `${brought} brought forward, ${refused} refused`);
page.kill();

// --- A Mac window of its own, at the driver.
const built = path.join(os.tmpdir(), `jester-behind-${process.pid}`);
let swift = true;
try {
  fs.mkdirSync(built, { recursive: true });
  fs.copyFileSync(path.join(here, 'behind/page.html'), path.join(built, 'page.html'));
  execFileSync('swiftc', ['-O', path.join(here, 'behind/window.swift'), '-o', path.join(built, 'window')], { stdio: 'ignore' });
} catch {
  swift = false;
  console.log('A Mac window of its own: not tried (no Swift compiler here; xcode-select --install has one).');
}
if (swift) {
  console.log('A Mac window behind other windows, at the driver:');
  const app = spawn(path.join(built, 'window'), ['40', '300', '200', 'back', 'icons'], { stdio: ['ignore', 'pipe', 'ignore'] });
  const pid = await started(app);
  await pause(900);
  const read = () => ask('snapshot', { pid });
  const title = async () => (await read()).window?.title || '';
  let snap = await read();
  const frame = snap.window.frame;
  const window = snap.window.id;
  const spot = { x: frame.x + 210, y: frame.y + (frame.h - 300) + 237 };
  await ask('clickBehind', { pid, ...spot, window });
  await pause(200);
  check('a click on a canvas accessibility can’t see', /canvas=1 .*at=190,4[78]/.test(await title()));
  await ask('clickBehind', { pid, ...spot, window, count: 2 });
  await ask('clickBehind', { pid, ...spot, window, button: 'right' });
  await pause(250);
  check('a double click and a right click', /canvas=3 right=1 double=1/.test(await title()));
  snap = await read();
  const notes = snap.elements.find((element) => element.role === 'textarea');
  const field = snap.elements.find((element) => element.role === 'textfield');
  const label = snap.elements.find((element) => /^Presses/.test(element.label || ''));
  const before = await ask('glance', { x: label.frame.x + 30, y: label.frame.y + 10, window });
  await ask('act', { snapshot: snap.snapshot, element: snap.elements.find((element) => element.label === 'Count').id, action: 'press' });
  await pause(300);
  if (hello.permissions.screenCapture) check('its own window is glanced at, whatever lies over it', glanceChanged(before.gray, (await ask('glance', { x: label.frame.x + 30, y: label.frame.y + 10, window })).gray));
  const put = await ask('act', { snapshot: snap.snapshot, element: field.id, action: 'insertAfter', value: ' (oat)', after: 'milk' });
  check('text put after words in a field', put.landed === true && put.value === 'milk (oat), eggs', put.error || put.value);
  await ask('act', { snapshot: snap.snapshot, element: notes.id, action: 'focus' });
  await ask('act', { snapshot: snap.snapshot, element: notes.id, action: 'select', value: 'end' });
  await ask('textBehind', { pid, text: ' Typed behind: café 😀', window });
  await pause(250);
  check('text in any script, typed where the app is', /Typed behind: café 😀$/.test((await ask('act', { snapshot: snap.snapshot, element: notes.id, action: 'read' })).value || ''));
  const found = await ask('shortcut', { pid, key: 'd', modifiers: ['cmd', 'shift'] });
  check('a shortcut known by its command', found.found === true && found.path?.join(' › ') === 'File › Send Stamp', found.path?.join(' › '));
  await ask('shortcut', { pid, key: 't', modifiers: ['cmd'], press: true });
  await pause(250);
  check('its command chosen with the app behind', /stamps=1/.test(await title()));
  const refusedKey = await ask('keyBehind', { pid, key: 'a', modifiers: ['cmd'], window });
  check('a ⌘ shortcut is never sent as keys from behind', /shortcut/.test(refusedKey.error || ''));
  const opened = await ask('menuBar', { press: 'FixPanel', exact: true, exclude: process.pid });
  const panel = await ask('snapshot', { panel: true });
  check('a menu-bar icon opened, and what it opened read', opened.opened === true && (panel.elements || []).some((element) => element.label === 'Ping'), opened.error || panel.error);
  if (panel.elements) await ask('act', { snapshot: panel.snapshot, element: panel.elements.find((element) => element.label === 'Ping').id, action: 'press' });
  await ask('menuBar', { press: 'FixPanel', exact: true, exclude: process.pid });
  await pause(200);
  check('and pressed in', /pings=1/.test(await title()));
  app.kill();
  fs.rmSync(built, { recursive: true, force: true });
}

// --- What a window is, besides its controls; a slider set; and where each window is.
const has = (feature) => (hello.features || []).includes(feature);
if (!has('landmarks') || !has('windows') || !has('setNumber')) {
  check('the driver reads landmarks and windows, and sets sliders', false, 'an older build: npm run driver');
} else {
  const same = (one, other) => JSON.stringify(one.elements) === JSON.stringify(other.elements);
  const set = (seen, label, value) => ask('act', { snapshot: seen.snapshot, element: seen.elements.find((element) => element.label === label && /slider|stepper/.test(element.role))?.id, action: 'setValue', value });

  console.log('A web page’s landmarks and sliders:');
  const web = spawn(electron, [path.join(here, 'behind/page-window.cjs'), '40', 'things.html'], { stdio: ['ignore', 'pipe', 'ignore'], env });
  const webPid = await started(web);
  await pause(1500);
  const bare = await ask('snapshot', { pid: webPid });
  const page = await ask('snapshot', { pid: webPid, landmarks: true });
  const mark = (seen, label, kind) => (seen.landmarks || []).find((one) => one.label === label && (!kind || one.kind === kind)) || {};
  check('its controls are listed the same, with landmarks and without', same(bare, page) && !('landmarks' in bare), `${bare.elements?.length} controls, ${page.landmarks?.length} landmarks`);
  check('a heading’s level, a picture’s words, a table and progress', mark(page, 'Desk lamp').level === 1 && mark(page, 'A brass lamp').kind === 'image' && mark(page, 'Orders').rows === 3 && mark(page, 'Loading').value === 30);
  check('a price in a button named something else', mark(page, 'Buy').text === '$5', mark(page, 'Buy').text);
  check('where a link goes, and nothing after its path', mark(page, 'Lamps').url === 'shop.example/lamps' && !JSON.stringify(page.landmarks).includes('abc123'), mark(page, 'Lamps').url);
  check('a field marked wrong, and a password never read', mark(page, 'Postcode').invalid === true && !JSON.stringify(page).includes(madeUp));
  const bright = await set(page, 'Brightness', '10%');
  check('a page’s slider set to a percent', bright.landed === true && bright.value === 10, bright.error || `${bright.value}, ${bright.via}, ${bright.steps} steps`);
  // It goes 0, 7, 14, 21, 28 of 30: half is 15, and 14 is as near as it goes.
  const coarse = await set(page, 'Volume', '50%');
  check('one with coarse steps, as near as it goes', coarse.landed === true && coarse.value === 14, coarse.error || `${coarse.value}`);
  check('and the page heard of it', /bright=10 coarse=14 fade=0 input=[1-9]/.test((await ask('snapshot', { pid: webPid })).window?.title || ''));
  const fade = await set(await ask('snapshot', { pid: webPid }), 'Fade', '30%');
  await pause(700);
  const faded = Number((await ask('snapshot', { pid: webPid })).window?.title?.match(/fade=(\d+)/)?.[1]);
  check('one whose page is slow to answer each step, and where it ended is where it is', fade.landed === true && fade.value === 30 && faded === 30, fade.error || `said ${fade.value}, is ${faded}, ${fade.steps} steps`);
  // Number fields hold their number as words. The page says what each one holds, whatever the driver says of it.
  const now = async (name) => (await ask('snapshot', { pid: webPid })).window?.title?.match(new RegExp(` ${name}=(\\S*)`))?.[1];
  for (const [label, name, value] of [['Copies', 'copies', 7], ['Year', 'year', 2026], ['Price', 'price', 2500.25], ['Price', 'price', 19.99], ['Year', 'year', 20000001]]) {
    const wrote = await set(await ask('snapshot', { pid: webPid, landmarks: true }), label, value);
    const holds = await now(name);
    check(`a page’s number field set (${label}${label === 'Year' ? ', empty before' : label === 'Price' ? ', in hundredths, far off' : ''})`, wrote.landed === true && wrote.value === value && holds === String(value), wrote.error || `said ${wrote.value}, holds “${holds}”`);
  }
  const total = await set(await ask('snapshot', { pid: webPid }), 'Total', 7);
  check('one that’s read-only is left alone, and it’s said', /read-only/.test(total.error || '') && (await now('total')) === '4', `${total.error || total.value}, holds “${await now('total')}”`);
  const guests = await set(await ask('snapshot', { pid: webPid }), 'Guests', 50);
  check('one that empties itself of a number it won’t have: what it held is put back, and it’s said', /wouldn't take 50.*put back.*at 4/.test(guests.error || '') && (await now('guests')) === '4', `${guests.error || guests.value}, holds “${await now('guests')}”`);
  const nights = await set(await ask('snapshot', { pid: webPid }), 'Nights', 5);
  check('one that’s no field, and takes neither words nor steps, is said to be where it was', nights.landed === false && nights.value === 2 && (await now('nights')) === '2', nights.error || `${nights.value}, landed ${nights.landed}`);
  check('a field with no limits isn’t said to go from 0 to 0', mark(page, 'Price').min === undefined && mark(page, 'Copies').max === 99, `${mark(page, 'Price').min} to ${mark(page, 'Price').max}`);
  const codes = createCodes();
  codes.arrived({ code: '481220', service: 'made up' });
  const hidden = landmarkText(scrubbedSnapshot(page, (text) => codes.scrub(text)));
  codes.clear();
  check('a code drawn in two halves, side by side and in a button, isn’t in what a model reads', /481/.test(landmarkText(page)) && !/481|220/.test(hidden), hidden.match(/.*(?:481|220).*/)?.[0]);
  console.log(landmarkText(page).replace(/^/gm, '        '));
  web.kill();

  if (swift) {
    console.log('Mac windows, wherever they are:');
    const dir = path.join(os.tmpdir(), `jester-things-${process.pid}`);
    fs.mkdirSync(dir, { recursive: true });
    execFileSync('swiftc', ['-O', path.join(here, 'behind/things.swift'), '-o', path.join(dir, 'things')], { stdio: 'ignore' });
    const open = async (name, ...more) => {
      const child = spawn(path.join(dir, 'things'), ['90', '300', '200', name, ...more], { stdio: ['pipe', 'pipe', 'ignore'], env });
      return { child, pid: await started(child) };
    };
    const one = await open('Things one');
    const two = await open('Things two');
    await pause(900);
    const tell = (word, ms = 900, to = one) =>
      new Promise((resolve) => {
        to.child.stdout.once('data', (data) => setTimeout(() => resolve(String(data).trim().split(' ')[1]), ms));
        to.child.stdin.write(`${word}\n`);
      });
    const where = async (pid = one.pid) => (await ask('windows', { pid })).windows?.[0] || {};
    const plain = await ask('snapshot', { pid: one.pid });
    const seen = await ask('snapshot', { pid: one.pid, landmarks: true });
    check('its controls are listed the same, with landmarks and without', same(plain, seen), `${seen.elements?.length} controls, ${seen.landmarks?.length} landmarks`);
    check('a pop-up’s choice, the main button, a slider’s range, a field named by the words beside it', mark(seen, 'Size').value === 'Medium' && mark(seen, 'Buy').main === true && mark(seen, 'Brightness').max === 100 && mark(seen, 'Postcode', 'field').value === '90210');
    check('a password never read', !JSON.stringify(seen).includes(madeUp));
    const told = await set(seen, 'Brightness', '10%');
    check('a slider set to a percent', told.landed === true && told.value === 10, told.error || `${told.value}, ${told.via}`);
    // One up on a scale of a hundred: a hundredth off isn't there.
    const copies = await set(seen, 'Copies', 7);
    const later = await ask('snapshot', { pid: one.pid });
    const kept = later.elements?.find((element) => element.label === 'Copies')?.value;
    check('a stepper set to one more', copies.landed === true && copies.value === 7 && kept === 7, copies.error || `said ${copies.value}, is ${kept}, ${copies.via}`);
    const stock = await set(later, 'Stock', 20_000_001);
    const last = await ask('snapshot', { pid: one.pid });
    const stocked = last.elements?.find((element) => element.label === 'Stock')?.value;
    check('one more on a number so large that one is next to nothing of it', stock.landed === true && stocked === 20_000_001, stock.error || `said ${stock.value}, is ${stocked}, ${stock.via}`);
    const off = await set(last, 'Brightness', '500');
    check('a number it can’t go to is refused, not put at its end', /from 0 to 100/.test(off.error || ''), off.error);
    // Both at the same spot: whichever is on top shows, and it's what covers the other. (With no app active, the window
    // over the rest counts as the one in front.)
    const all = await ask('windows', {});
    const SOMEWHERE = all.active === null ? ['front', 'visible', 'covered'] : ['visible', 'covered'];
    const shows = (window) => (window.state === 'visible' || (all.active === null && window.state === 'front')) && window.shown > 90;
    if (all.overview) console.log('  --    showing and covered weren’t tried: Mission Control is open');
    else {
      await tell('top', 500, two);
      const over = await where(two.pid);
      check('a window with nothing over it is showing', shows(over), `${over.state}, ${over.shown}% shows`);
      await tell('top', 500);
      const [above, below] = [await where(), await where(two.pid)];
      check('one right behind another is covered, and the other shows', below.state === 'covered' && below.shown === 0 && below.title === 'Things two' && shows(above), `${below.state} ${below.shown}%, ${above.state} ${above.shown}%`);
    }
    const under = await where(two.pid);
    check('the Dock isn’t among the windows', !all.windows.some((window) => window.app === 'Dock'));
    check('it says which screen', ['laptop', 'monitor'].includes(under.screen?.name), under.screen?.name);
    await tell('minimize', 1200);
    check('minimized', (await where()).state === 'minimized' && (await where()).title === 'Things one', (await where()).state);
    // Asked of a driver that has asked nothing yet, as Jester's is when he's started: whatever was asked first set how long is waited.
    const stuck = await open('Stuck', 'stuck');
    const fresh = startDriver(build);
    const amid = await fresh.call('windows', {}).catch((err) => ({ error: err.message }));
    const alone = await fresh.call('windows', { pid: one.pid }).catch((err) => ({ error: err.message }));
    fresh.close();
    stuck.child.kill('SIGKILL');
    check('an app stuck while opening is said not to be answering', amid.unanswered?.includes(stuck.pid) === true, amid.error || `${amid.unanswered?.length} not answering, ${amid.unasked?.length} not asked, ${amid.ms} ms`);
    check('and the others are asked all the same', alone.partial === false && alone.windows?.[0]?.state === 'minimized' && amid.windows?.some((window) => window.pid === one.pid && window.state === 'minimized'), alone.error || `${alone.windows?.[0]?.state}, partial ${alone.partial}, ${alone.ms} ms`);
    one.child.kill('SIGSTOP');
    const hung = await ask('windows', { pid: one.pid });
    one.child.kill('SIGCONT');
    check('its app not answering is said, not “no windows”', hung.partial === true && hung.unanswered?.includes(one.pid) && /things/i.test(hung.names?.[one.pid] || ''), JSON.stringify({ windows: hung.windows?.length, unanswered: hung.unanswered?.length, partial: hung.partial }));
    await pause(300);
    await tell('restore', 1200);
    check('and back', SOMEWHERE.includes((await where()).state), (await where()).state);
    await tell('hide');
    check('its app hidden', (await where()).state === 'hidden', (await where()).state);
    await tell('unhide');
    if ((await tell('away', 1200)) === 'done') {
      const gone = await where();
      check('on another desktop', gone.state === 'elsewhere', gone.state);
      await tell('back', 1200);
      check('and back on this one', SOMEWHERE.includes((await where()).state), (await where()).state);
    } else console.log('  --    another desktop wasn’t tried: there’s none but the ones showing (Mission Control makes one)');
    if (process.argv.includes('--windows')) {
      await tell('full', 2500);
      const full = await where();
      check('full screen', full.fullscreen === true && ['fullscreen', 'front'].includes(full.state), JSON.stringify(full));
      await tell('small', 2500);
      check('and out of it', !(await where()).fullscreen, (await where()).state);
      // Brought to the front, as an app that didn't come by itself is (voice-runner.js cameToFront): out of the Dock, and out of hiding.
      await tell('minimize', 1200);
      await ask('activateApp', { pid: one.pid });
      await pause(1200);
      check('brought forward out of the Dock', ['front', 'visible'].includes((await where()).state), (await where()).state);
      await tell('hide');
      await ask('activateApp', { pid: one.pid });
      await pause(800);
      check('and out of hiding', ['front', 'visible'].includes((await where()).state), (await where()).state);
    } else console.log('  --    full screen wasn’t tried: it takes the screen over (--windows)');
    const everything = await ask('windows', {});
    check('every app’s windows are listed in a moment', Array.isArray(everything.windows) && everything.partial === false, `${everything.windows?.length} windows, ${everything.ms} ms`);
    check('those of an app left out aren’t', !(await ask('windows', { exclude: [one.pid] })).windows?.some((window) => window.pid === one.pid));
    one.child.kill();
    two.child.kill();
    fs.rmSync(dir, { recursive: true, force: true });
  }
}
const moved = await ask('cursor');
check('your pointer never moved', Math.abs(moved.x - cursor.x) < 1 && Math.abs(moved.y - cursor.y) < 1);
real.close();
console.log(failed ? `\n${failed} failed.` : '\nAll of it worked here.');
process.exit(failed ? 1 : 0);

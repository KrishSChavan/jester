// A Mac linked to the cloud keeps one window (the user, 2026-11-19: "when I send a chat to jester on my mac electron
// app a new window is opening up"). His window there is his website; the app's own page is only this Mac's settings,
// opened in the website's place, and leaving them puts the website back where they were. Checked end to end in
// Electron by a scratch run (real main.js, a pretend server): Settings in the website's place, back to it, typing
// and Chats each leave one window.
//
// And the website's Settings, in the Mac's window, lists the Mac's own Messages page (the user, 2026-12-04: "I do not
// see a messages setting in jester"): a click opens the Mac's page in its place, and back is the website's Settings.
// Checked end to end on 2026-12-05 by a scratch run of two real Jesters (one as the server on 127.0.0.1, one as the
// Mac linked to it), 16/16: the row "On this Mac", the page opened at the same spot, the website's address back on
// Settings, back to it, the menu bar's way keeping its own back, and no such row in a plain browser.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createScreens } from '../desktop/src/home/screens.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const read = (file) => fs.readFileSync(path.join(here, '../desktop/src', file), 'utf8');

/** A strip of screens with just what createScreens touches. */
function strip(names, shown = names[0]) {
  globalThis.matchMedia ??= () => ({ matches: true });
  globalThis.CSS ??= { escape: (text) => text };
  const screens = names.map((name) => {
    const classes = new Set(name === shown ? ['shown'] : []);
    return { dataset: { screen: name }, inert: false, classList: { toggle: (cls, on) => (on ? classes.add(cls) : classes.delete(cls)), contains: (cls) => classes.has(cls) }, querySelector: () => null };
  });
  return {
    querySelector: (selector) => {
      if (selector === '.screen.shown') return screens.find((el) => el.classList.contains('shown')) || null;
      const name = /data-screen="([^"]+)"/.exec(selector)?.[1];
      return screens.find((el) => el.dataset.screen === name) || null;
    },
    classList: { add() {}, remove() {} }
  };
}

test('a screen this window doesn’t show is gone to elsewhere, and this one stays as it is', () => {
  const handed = [];
  const changed = [];
  const screens = createScreens({
    root: strip(['main', 'chats', 'settings', 'settings/general', 'setup', 'controls'], 'settings'),
    onChange: (screen) => changed.push(screen),
    elsewhere: (screen) => !screen.startsWith('settings') && screen !== 'setup' && (handed.push(screen), true)
  });
  assert.equal(screens.current, 'settings');
  assert.equal(screens.back(), false, 'back from Settings is the website’s window');
  assert.equal(screens.go('chats'), false);
  assert.deepEqual(handed, ['main', 'chats']);
  assert.equal(screens.current, 'settings');
  assert.equal(screens.go('settings/general'), true, 'this Mac’s own settings are shown here');
  assert.equal(screens.go('setup'), true);
  assert.deepEqual(changed, ['settings/general', 'setup']);
});

test('without the hook, every screen is this window’s', () => {
  const screens = createScreens({ root: strip(['main', 'settings'], 'settings') });
  assert.equal(screens.back(), true);
  assert.equal(screens.current, 'main');
});

test('typed in this Mac’s own window while linked, the website takes its place rather than opening over it', () => {
  const main = read('main/main.js');
  const typed = main.slice(main.indexOf("case 'jester/talk-type':"), main.indexOf("case 'jester/sign-in-return':"));
  assert.match(typed, /if \(cloudTarget\) \{\n\s+if \(url\.startsWith\('jester:\/\/app\/home\/'\)\) backToCloud\('main'\);/);
  assert.doesNotMatch(typed, /showTalk\(\)/);
  assert.match(main, /case 'jester\/home-cloud':\n\s+if \(SERVER \|\| !cloudTarget \|\| !url\.startsWith\('jester:\/\/app\/home\/'\)\) return \{ ok: false \};\n\s+backToCloud\(/);
  const home = read('home/home.js');
  assert.match(home, /elsewhere: inCloudWindow,/);
  assert.match(home, /if \(website \|\| !state\(\)\.desktop\?\.cloud\?\.on\) return false;/);
  assert.match(home, /if \(name\.startsWith\('settings'\) \|\| name === 'setup'\) return false;/);
  const windows = read('main/windows.js');
  // This Mac's settings open where the website is, and it steps aside.
  assert.match(windows, /const spot = cloudPage \? cloudSpot\(\) : null;/);
  assert.match(windows, /if \(spot && cloud && !cloud\.isDestroyed\(\)\) cloud\.hide\(\);/);
});

/** A page with every element messages-page.js looks up, as plain objects. */
function messagesPageWorld(web) {
  const elements = new Map();
  const element = (id) => {
    if (!elements.has(id)) elements.set(id, { id, hidden: true, checked: false, disabled: false, textContent: '', addEventListener() {}, replaceChildren() {} });
    return elements.get(id);
  };
  globalThis.document = { getElementById: element };
  globalThis.chrome = { runtime: { sendMessage: async () => null } };
  if (web) globalThis.jesterWeb = web;
  else delete globalThis.jesterWeb;
  const asides = [];
  return { element, asides, aside: (id, text) => asides.push([id, text]) };
}

test('Settings › Messages is listed in the Mac’s own window, his website’s there included, and nowhere else', async () => {
  const { createMessagesPage } = await import('../desktop/src/home/messages-page.js');
  const settings = { messagesEnabled: false };
  // His website, in the Mac's window: the server has no Messages state, and the row leads to the Mac's page.
  let world = messagesPageWorld({ macWindow: true });
  createMessagesPage({ save: async () => undefined }).draw(null, settings, { aside: world.aside });
  assert.equal(world.element('go-messages').hidden, false);
  assert.deepEqual(world.asides, [['sum-messages', 'On this Mac']]);
  // His website in a browser: no Messages.
  world = messagesPageWorld({ macWindow: false });
  createMessagesPage({ save: async () => undefined }).draw(null, settings, { aside: world.aside });
  assert.equal(world.element('go-messages').hidden, true);
  // The Mac's own window: the page itself, drawn from the Mac's state.
  world = messagesPageWorld(null);
  createMessagesPage({ save: async () => undefined }).draw({ supported: true, access: 'unknown', contacts: 'unavailable', automation: 'unknown', muted: [] }, settings, { aside: world.aside });
  assert.equal(world.element('go-messages').hidden, false);
  assert.deepEqual(world.asides, [['sum-messages', 'Off']]);
  delete globalThis.jesterWeb;
});

test('his website in the Mac’s window hands a page of the Mac’s to the Mac, and back from it is the website’s Settings', () => {
  const home = read('home/home.js');
  const windows = read('main/windows.js');
  const pages = (source) => /const MAC_PAGES = new Set\((\[[^\]]*\])\);/.exec(source)?.[1];
  assert.ok(pages(home), 'home.js lists the Mac’s pages');
  assert.equal(pages(windows), pages(home), 'the website asks for the pages the Mac opens');
  assert.match(pages(home), /'settings\/messages'/);
  // The website, in the Mac's window: the page goes in the address, not on its own strip.
  assert.match(home, /if \(inMacWindow\) \{\n\s+if \(!MAC_PAGES\.has\(name\)\) return false;\n\s+location\.replace\(`#\$\{name\}`\);\n\s+return true;/);
  // The Mac sees it there and opens its own, the website's address back on Settings.
  assert.match(windows, /contents\.on\('did-navigate-in-page', \(_event, url, isMainFrame\) => \{\n\s+const page = isMainFrame \? macPageOf\(url\) : null;/);
  assert.match(windows, /history\.replaceState\(null, '', '#settings'\)/);
  assert.match(windows, /showHome\(\{ screen: page, from: 'website' \}\)/);
  assert.match(windows, /home\.loadURL\(`\$\{HOME_PAGE\}\$\{from === 'website' \? '\?from=website' : ''\}#\$\{goTo\}`\);/);
  // Back from it: to the website's Settings, once; opened any other way, its own Settings.
  assert.match(home, /if \(fromWebsite && name === 'settings'\) \{\n\s+fromWebsite = false;\n\s+chrome\.runtime\.sendMessage\(\{ type: 'jester\/home-cloud', screen: 'settings' \}\)/);
  assert.match(home, /case 'jester\/home-go':\n\s+fromWebsite = !website && message\.from === 'website';/);
  // Which window it is, said once, by the website's shim.
  assert.match(read('web/shim.js'), /globalThis\.jesterWeb = \{ claim: \(\) => claim\(\), installPrompt: null, macWindow: inMacWindow \};/);
});

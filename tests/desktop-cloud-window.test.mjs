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
  assert.match(typed, /if \(cloudTarget\) \{\n(?:\s+\/\/[^\n]*\n)?\s+if \(!cloudReachable\(\)\) return \{ ok: false, error: 'Jester’s server can’t be reached right now\. Try again in a moment\.' \};\n\s+if \(url\.startsWith\('jester:\/\/app\/home\/'\)\) backToCloud\('main'\);/, 'out of reach, this window stays: its chats kept here are to read');
  assert.doesNotMatch(typed, /showTalk\(\)/);
  assert.match(main, /case 'jester\/home-cloud':\n\s+if \(SERVER \|\| !cloudTarget \|\| !url\.startsWith\('jester:\/\/app\/home\/'\)\) return \{ ok: false \};\n\s+backToCloud\(/);
  const home = read('home/home.js');
  assert.match(home, /elsewhere: inCloudWindow,/);
  // Linked, this window keeps only what's the Mac's own; the rest goes to the website, back to where it came from.
  assert.match(home, /if \(!linked\(\) \|\| MAC_PAGES\.includes\(name\) \|\| MAC_PARTS\.includes\(name\)\) return false;/);
  assert.match(home, /const to = backTo && name === backOf\(screens\.current\) \? backTo : name;/);
  const windows = read('main/windows.js');
  // This Mac's settings open where the website is, and it steps aside.
  assert.match(windows, /const spot = cloudPage \? cloudSpot\(\) : null;/);
  assert.match(windows, /if \(spot && cloud && !cloud\.isDestroyed\(\)\) cloud\.hide\(\);/);
});

test('linked, Settings is one: the menu bar’s is his website’s, and only what’s the Mac’s own opens on the Mac', () => {
  const windows = read('main/windows.js');
  assert.match(windows, /import \{ MAC_PAGES, macScreenOf \} from '\.\.\/home\/places\.js';/);
  // With his server out of reach a while, this Mac's window instead (chat-sync.js: the chats kept here, to read).
  assert.match(windows, /const viaCloud = !!cloudPage && cloudReachable\(\);\n\s+if \(viaCloud && from !== 'website' && !MAC_PAGES\.includes\(goTo\) && goTo !== 'setup'\) return showCloud\(\{ quiet, screen: goTo \}\);/);
  // The website's own hand-off: what it asks for, put back on the screen it's on, which back returns to.
  assert.match(windows, /contents\.on\('did-navigate-in-page', \(_event, url, isMainFrame\) => \{\n\s+const page = isMainFrame \? macScreenOf\(new URL\(url\)\.hash\.slice\(1\)\) : null;/);
  assert.match(windows, /\.then\(\(on\) => showHome\(\{ screen: page, from: 'website', back: on \}\)\);/);
  assert.match(windows, /home\.loadURL\(`\$\{HOME_PAGE\}\$\{from === 'website' \? `\?from=website&back=\$\{encodeURIComponent\(back\)\}` : ''\}#\$\{goTo\}`\);/);
  // The website in the Mac's window: the Mac's pages go in its address; in a browser, they're nowhere.
  const home = read('home/home.js');
  assert.match(home, /if \(inMacWindow\) \{\n\s+if \(!MAC_PAGES\.includes\(name\)\) return false;\n\s+handToMac\(name\);\n\s+return true;/);
  // The address put back at once to the screen showing, which the Mac reads as where back from it comes to.
  assert.match(home, /location\.replace\(`#mac\/\$\{screen\}`\);\n\s+history\.replaceState\(null, '', `#\$\{screens\.current\}`\);/);
  assert.match(read('main/windows.js'), /\.executeJavaScript\("decodeURIComponent\(location\.hash\.slice\(1\)\) \|\| 'settings'"\)/);
  assert.match(home, /if \(website && !inMacWindow\) for \(const page of MAC_PAGES\) document\.querySelector\(`\.index \[data-go="\$\{page\}"\]`\)\?\.classList\.add\('not-here'\);/);
  assert.match(read('web/web.css'), /\.computer-only,\n\.not-here \{\n\s+display: none !important;/);
  assert.doesNotMatch(read('web/web.css'), /\[data-go='settings\//, 'the website’s list of the Mac’s pages is places.js alone');
  // Which window it is, said once, by the website's shim; how the Mac's pages stand, sent in by the Mac.
  assert.match(read('web/shim.js'), /globalThis\.jesterWeb = \{ claim: \(\) => claim\(\), installPrompt: null, macWindow: inMacWindow[,} ]/);
  assert.match(read('main/main.js'), /if \(cloudTarget && settings\) tellCloudWindow\(\{ \.\.\.macSummaries\(\{ settings, desktop: state, platform: process\.platform \}\), self: thisDevice\?\.id \|\| '' \}\);/);
});

test('the Mac’s own pages and parts are all in Settings, each part with rows that are the Mac’s', async () => {
  const { MAC_PAGES, MAC_PARTS } = await import('../desktop/src/home/places.js');
  const html = read('home/home.html');
  const index = html.slice(html.indexOf('<nav class="cards index"'), html.indexOf('</nav>', html.indexOf('<nav class="cards index"')));
  for (const page of [...MAC_PAGES, ...MAC_PARTS]) {
    assert.match(html, new RegExp(`data-screen="${page}"`), `${page} is a screen`);
    assert.match(index, new RegExp(`data-go="${page}"`), `${page} is in Settings’ list`);
  }
  for (const part of MAC_PARTS.filter((name) => name !== 'setup')) {
    const at = html.indexOf(`data-screen="${part}"`);
    assert.match(html.slice(at, html.indexOf('</section>', at)), /class="[^"]*computer-only/, `${part} has rows that are the Mac’s`);
  }
});

test('where the website asks for a page of the Mac’s, only those are taken', async () => {
  const { macScreenOf } = await import('../desktop/src/home/places.js');
  assert.equal(macScreenOf('mac/settings/messages'), 'settings/messages');
  assert.equal(macScreenOf('#mac/settings/general'), 'settings/general');
  assert.equal(macScreenOf('mac/setup'), 'setup');
  assert.equal(macScreenOf('settings/messages'), null, 'the website’s own page');
  assert.equal(macScreenOf('mac/settings/models'), null, 'not the Mac’s');
  assert.equal(macScreenOf('mac/../../etc'), null);
});

test('how the Mac’s pages stand is worked out once, for this window and the website’s alike', async () => {
  const { macSummaries, messagesSummary } = await import('../desktop/src/home/places.js');
  const lines = macSummaries({
    settings: { enabled: true, gesturesEnabled: true, pointerEnabled: true, watchEnabled: true, messagesEnabled: true },
    desktop: { permissions: [{ id: 'camera' }, { id: 'fullDisk' }], missing: ['fullDisk'], watch: { paired: true }, chrome: { linked: true }, messages: { supported: true, access: 'no-access', contacts: 'allowed' } },
    platform: 'darwin'
  });
  assert.deepEqual(lines['settings/permissions'], { shown: true, text: '1 needed', tone: 'warn' });
  assert.deepEqual(lines['settings/watch'], { shown: true, text: 'Steering', tone: '' });
  assert.equal(lines['settings/chrome'].text, 'Linked');
  assert.deepEqual(lines['settings/messages'], { shown: true, text: 'Needs Full Disk Access', tone: 'warn' });
  assert.equal(lines['settings/general'].text, 'Gestures on, cursor on');
  assert.equal(macSummaries({ platform: 'win32' })['settings/watch'].shown, false);
  assert.equal(messagesSummary(null, {}).shown, false, 'no Messages here (his website, Windows)');
  assert.deepEqual(messagesSummary({ supported: true, access: 'granted', contacts: 'allowed' }, { messagesEnabled: false }), { shown: true, text: 'Off', tone: '' });
  // Settings' list here uses the same.
  assert.match(read('home/settings.js'), /const mac = macSummaries\(\{ settings, desktop, platform: platform\(\) \}\);/);
  assert.match(read('home/messages-page.js'), /const line = messagesSummary\(state, settings\);/);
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

test('Settings › Messages’ line: the Mac’s window draws it; his website leaves it to what the Mac says, or to nothing', async () => {
  const { createMessagesPage } = await import('../desktop/src/home/messages-page.js');
  const settings = { messagesEnabled: false };
  // His website in a browser: no Messages.
  let world = messagesPageWorld({ macWindow: false });
  createMessagesPage({ save: async () => undefined }).draw(null, settings, { aside: world.aside });
  assert.equal(world.element('go-messages').hidden, true);
  // In the Mac's window: untouched here (home.js draws it from the Mac's own line).
  world = messagesPageWorld({ macWindow: true });
  createMessagesPage({ save: async () => undefined }).draw(null, settings, { aside: world.aside });
  assert.deepEqual(world.asides, []);
  // The Mac's own window: the page itself, drawn from the Mac's state.
  world = messagesPageWorld(null);
  createMessagesPage({ save: async () => undefined }).draw({ supported: true, access: 'unknown', contacts: 'unavailable', automation: 'unknown', muted: [] }, settings, { aside: world.aside });
  assert.equal(world.element('go-messages').hidden, false);
  assert.deepEqual(world.asides, [['sum-messages', 'Off']]);
  delete globalThis.jesterWeb;
});

// Round 3 of the phone (2026-12-07): the orb in the middle with the box out of it on a swipe up, a card alone at full
// width, and the fixes a review of rounds 2 and 3 found.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { NOW_PLAYING_JXA } from '../desktop/src/main/now-playing.js';

const read = (file) => readFile(new URL(`../desktop/src/${file}`, import.meta.url), 'utf8');

test('a button on a music card whose app has quit presses nothing else', () => {
  assert.match(NOW_PLAYING_JXA, /if \(op !== 'now' && want && !chosen\) return 'null';/);
});

test('a step from another computer never relabels a task card (or aims its Stop there)', async () => {
  const main = await read('main/main.js');
  assert.match(main, /if \(work\.mac\?\.id && computer\?\.id && computer\.id !== work\.mac\.id\) return;/);
});

test('the box: watched with touch events, a swipe only briefly keeps a tap from talking, focus brings it out', async () => {
  const phone = await read('home/phone.js');
  assert.match(phone, /addEventListener\('touchend'/);
  assert.match(phone, /Date\.now\(\) - swipedAt < 450/);
  assert.match(phone, /box\?\.addEventListener\('focus'/);
  assert.match(phone, /row\.classList\.toggle\('single', elements\.length === 1\)/);
  const css = await read('home/phone.css');
  assert.match(css, /html\.phone \.card-row\.single > \.card \{\s*flex-basis: 100%;/);
  assert.match(css, /html\.phone #main \.bottom:not\(\.typing\) \.type \{\s*opacity: 0;\s*pointer-events: none;/);
});

test('round 4: the box follows the finger, words and arrows under the orb, the opening, the keyboard told by the app', async () => {
  const phone = await read('home/phone.js');
  assert.match(phone, /paint\(flick\.dragging === 'up' \? unit\(-dy \/ DRAG_PX\)/, 'the box drawn out as the finger moves');
  assert.match(phone, /swipeWords\.textContent = 'Swipe up to type'/);
  assert.match(phone, /arrows\.className = 'swipe-arrows'/);
  assert.match(phone, /function intro\(\)/);
  assert.match(phone, /addEventListener\('jester-keyboard'/);
  const home = await read('home/home.js');
  assert.match(home, /if \(first === 'main'\) phone\.intro\(\) \|\| intro\(\);/);
  const css = await read('home/phone.css');
  assert.match(css, /@keyframes swipe-up/);
  assert.match(css, /html\.phone #main \.bottom \.type \{\s*height: 50px;/);
  const swift = await readFile(new URL('../desktop/native/jester-phone/Phone/Browser.swift', import.meta.url), 'utf8');
  assert.match(swift, /keyboardWillChangeFrameNotification/);
  assert.match(swift, /tell\("jester-keyboard"/);
});

test('2026-12-15: the keyboard moves his screen one way, in one height, with nothing swapped mid-move', async () => {
  const phone = await read('home/phone.js');
  // In the app WebKit is kept out of it, and the page reads only the app's word.
  assert.match(phone, /const ownKeyboard = globalThis\.jesterPhone\?\.keyboard === 'own';/);
  assert.match(phone, /if \(!ownKeyboard\) \{\s*view\?\.addEventListener\('resize', fitKeyboard\);/);
  // The screen reaches under the keyboard by the home indicator's room instead of the box's padding changing.
  assert.match(phone, /fitTo\(innerHeight - height \+ tuck\(height\)\)/);
  const css = await read('home/phone.css');
  assert.doesNotMatch(css, /html\.phone\.keyboard #main \.bottom \{\s*padding-bottom/);
  const swift = await readFile(new URL('../desktop/native/jester-phone/Phone/Browser.swift', import.meta.url), 'utf8');
  assert.match(swift, /NotificationCenter\.default\.removeObserver\(web, name: name, object: nil\)/);
  assert.match(swift, /"keyboard": "own"/);
  const page = await readFile(new URL('../desktop/native/jester-phone/Phone/page.js', import.meta.url), 'utf8');
  assert.match(page, /keyboard: told\.keyboard === 'own' \? 'own' : ''/);
});

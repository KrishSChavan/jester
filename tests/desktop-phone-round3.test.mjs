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

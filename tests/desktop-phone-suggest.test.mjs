// What to try saying, on his phone screen with nothing going on (the user, 2026-12-07: more than "say Jester",
// suggestions flipping from one to the next, "think about it").
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { partOfDay, suggestionsFor } from '../desktop/src/home/suggest.js';

const at = (hour, day = 2) => new Date(2026, 11, 6 + day, hour, 0);

test('the part of the day', () => {
  assert.deepEqual([6, 12, 19, 23, 3].map(partOfDay), ['morning', 'day', 'evening', 'night', 'night']);
});

test('only what is set up: no calendar, mail or Mac ones without them', () => {
  const bare = suggestionsFor({ now: at(8) });
  assert.ok(bare.length >= 4);
  assert.ok(!bare.some((one) => /calendar|email|meeting|Spotify|Text Mom|song/i.test(one)), bare.join(' | '));
  const all = suggestionsFor({ now: at(8), has: { calendar: true, mail: true, mac: true } });
  assert.equal(all[0], 'What’s on my calendar today?');
  assert.ok(all.includes('Any important emails?'));
  assert.ok(all.includes('Text Mom that I’m on my way'));
});

test('their own scripts, by what they say to them, and a scene for the hour first', () => {
  const scripts = [{ name: 'Projector', example: 'turn on the projector.' }, { name: 'Good night', example: 'Good night' }, { name: 'Lamp', example: '' }];
  const night = suggestionsFor({ now: at(23), scripts });
  assert.equal(night[0], 'Good night');
  assert.ok(night.includes('Turn on the projector'));
  const evening = suggestionsFor({ now: at(20), scripts });
  assert.equal(evening[0], 'Turn on the projector');
  assert.ok(!evening.includes(''));
});

test('the weekend, at most ten, none twice', () => {
  const friday = suggestionsFor({ now: at(12, 5), has: { calendar: true, mail: true, mac: true }, scripts: [{ example: 'set an alarm for 7 AM' }] });
  assert.ok(friday.includes('What’s the weather this weekend?'));
  assert.ok(friday.length <= 10);
  assert.equal(new Set(friday).size, friday.length);
});

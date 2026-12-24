import assert from 'node:assert/strict';
import test from 'node:test';
import { createEffects, effectKey, nearlySame, rankPaths, sameText, scorePath, theirs } from '../jester-extension/src/common/paths.js';

const steps = (...seen) => seen.map((one) => (typeof one === 'string' ? { seen: one } : one));
const score = (confidence, ...seen) => scorePath({ confidence, steps: steps(...seen) }).score;

test('a sure path of a few steps beats a longer one, one that must ask, and one to be worked out', () => {
  const three = score(0.9, 'now', 'now', 'now');
  const asks = score(0.9, 'now', { seen: 'now', asks: true });
  const unseen = score(0.9, 'now', 'later', 'later');
  const look = score(0.9, 'look');
  assert.ok(three > asks && asks > unseen && unseen > look, `${three} ${asks} ${unseen} ${look}`);
});

test('what the model says of its chances only nudges: a sure word on a vague way never beats a way that is there', () => {
  assert.ok(score(0.3, 'now', 'now', 'now') > score(1, 'look'));
  assert.ok(score(0.9, 'now', 'now') > score(0.5, 'now', 'now'));
  assert.equal(score(undefined, 'now'), score(7, 'now'), 'one that is no chance at all counts as unsaid');
});

test('a path that leaves out what was asked for, that failed already, or that can’t be done isn’t chosen', () => {
  const paths = [
    { name: 'forgets to send', covers: [0], steps: steps('now') },
    { name: 'the menu', covers: [0, 1], confidence: 0.9, steps: steps('now', 'later') },
    { name: 'the button', covers: [0, 1], confidence: 0.9, steps: steps('now', 'now') },
    { name: 'the missing app', covers: [0, 1], steps: steps('gone') },
    { name: 'tried', covers: [0, 1], steps: steps('now') }
  ];
  const { best, dropped } = rankPaths(paths, { needed: [0, 1], check: (step) => step, struck: ({ name }) => name === 'tried' });
  assert.deepEqual(best.map(({ path }) => path.name), ['the button', 'the menu']);
  assert.deepEqual(dropped.map(({ path, why }) => [path.name, why]), [['forgets to send', 'outcome'], ['the missing app', 'gone'], ['tried', 'struck']]);
});

test('a check is kept only when it comes from the user’s words', () => {
  const said = 'text Sam Lee saying I’m running late';
  assert.deepEqual(theirs(['The message to Sam Lee is in the conversation', 'evil-prizes.example is open', 'The page is shown', 7], said), ['The message to Sam Lee is in the conversation']);
});

test('one message is one however its apostrophes, capitals and dashes are typed, and worded a little differently', () => {
  assert.equal(sameText('I’m running  late.'), sameText("i'm running late"));
  assert.ok(nearlySame('I’m running ten minutes late', "I'm running ten minutes late!"));
  assert.ok(!nearlySame('Yes', 'No'));
  assert.ok(!nearlySame('see you at 5', 'see you at 7 tomorrow'));
  assert.ok(!nearlySame('I’m running 10 minutes late', 'I’m running 20 minutes late'), 'another figure is another message');
});

test('a send is written down before it is tried, and is never tried again unless it is known not to have happened', () => {
  const effects = createEffects();
  const key = effectKey({ kind: 'send', where: 'Messages', to: 'Sam Lee', text: 'I’m running late' });
  const again = effectKey({ kind: 'send', where: 'messages', to: 'Sam Lee', text: "I'm running late." });
  assert.equal(effects.state(again), '');
  effects.begin(key, 'Send it');
  assert.equal(effects.state(again), 'uncertain');
  effects.done(again);
  assert.equal(effects.state(key), 'done');
  const later = createEffects(JSON.parse(JSON.stringify(effects.list())));
  assert.equal(later.state(again), 'done');
  assert.equal(later.state(effectKey({ kind: 'send', where: 'Messages', to: 'Mom', text: 'I’m running late' })), '', 'to someone else, it is another');
  later.undone(again);
  assert.equal(later.state(key), '');
});

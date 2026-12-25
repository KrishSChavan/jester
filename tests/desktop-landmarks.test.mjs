import test from 'node:test';
import assert from 'node:assert/strict';
import { findNamed } from '../desktop/src/main/agent/find-named.js';
import { kindOf, landmarkFacts, landmarkText, macNow, MAP_LIMITS, namedElements, scrubbedLandmarks } from '../desktop/src/main/agent/landmarks.js';
import { elementLine, screenText } from '../desktop/src/main/agent/screen.js';
import { scrubbedSnapshot } from '../desktop/src/main/agent/host.js';
import { createCodes } from '../desktop/src/main/messages/codes.js';

/** A snapshot as jester-driver replies with `landmarks: true`: each thing is an element, a landmark or both. */
function read(things, rest = {}) {
  const elements = [];
  const landmarks = [];
  for (const { mark = {}, only = false, ...element } of things) {
    const frame = { x: 100, y: 300, w: 80, h: 20 };
    if (only) {
      landmarks.push({ region: 'main', frame, ...mark });
      continue;
    }
    const id = elements.length;
    elements.push({ id, depth: 3, frame, ...element });
    landmarks.push({ id, kind: kindOf(element.role), role: element.role, region: 'main', frame, ...(element.label ? { label: element.label } : {}), ...(element.value !== undefined ? { value: element.value } : {}), ...mark });
  }
  return { snapshot: 4, app: { name: 'Google Chrome', pid: 7 }, window: { title: 'Desk lamp', frame: { x: 0, y: 0, w: 1000, h: 800 } }, elements, landmarks, truncated: false, ...rest };
}

const shop = (rest) =>
  read(
    [
      { only: true, mark: { kind: 'page', role: 'page', label: 'Desk lamp', url: 'shop.example/lamp' } },
      { role: 'link', label: 'Lamps', in: 'Desk lamp', mark: { region: 'toolbar', url: 'shop.example/lamps' } },
      { role: 'heading', label: 'Desk lamp', mark: { level: 1 } },
      { role: 'button', label: 'Buy', in: 'Desk lamp', mark: { text: '$5', main: true } },
      { only: true, mark: { kind: 'image', role: 'image', label: 'A brass lamp' } },
      { role: 'slider', label: 'Brightness', value: 60, mark: { min: 0, max: 100 } },
      { role: 'popup', label: 'Size', mark: { value: 'Medium', popup: true, expanded: false } },
      { role: 'textfield', value: '90210', mark: { label: 'Postcode', invalid: true } },
      { role: 'switch', label: 'Gift wrap', checked: true, mark: { checked: true } },
      { only: true, mark: { kind: 'progress', role: 'progress', label: 'Loading', value: 30, min: 0, max: 120 } },
      { only: true, mark: { kind: 'table', role: 'table', label: 'Orders', rows: 12, columns: 3 } },
      { role: 'text', label: 'Unsaved changes', mark: { region: 'dialog' } },
      { role: 'button', label: 'Save', in: 'Leaving?', mark: { region: 'dialog' } }
    ],
    rest
  );

test('the map is part by part, what lies over the rest first, each control by its number', () => {
  assert.equal(
    landmarkText(shop()),
    [
      'App: Google Chrome — "Desk lamp"',
      'Page: shop.example/lamp',
      '# Dialog (in front of the rest)',
      '[7] text "Unsaved changes"',
      '[8] button "Save" — in "Leaving?"',
      '# Toolbar',
      '[0] link "Lamps" → shop.example/lamps',
      '# Main part',
      '[1] heading "Desk lamp" (level 1)',
      '[2] button "Buy" — says "$5" (main button)',
      'image "A brass lamp"',
      '[3] slider "Brightness" value: 60 (goes from 0 to 100)',
      '[4] popup "Size" value: "Medium" (closed)',
      '[5] textfield value: "90210" — named "Postcode" (marked wrong)',
      elementLine({ id: 6, role: 'switch', label: 'Gift wrap', checked: true }),
      'progress "Loading" 25%',
      'table "Orders" (12 rows × 3 columns)'
    ].join('\n')
  );
});

test('a control’s line begins exactly as the small screen shows it', () => {
  const seen = shop();
  const map = landmarkText(seen).split('\n');
  for (const element of seen.elements) {
    // The window's own title, which a page gives as the section of everything on it, is said once.
    const line = elementLine(element.in === 'Desk lamp' ? { ...element, in: undefined } : element);
    assert.ok(map.some((one) => one === line || one.startsWith(`${line} `)), line);
  }
});

test('with no landmarks the screen is told as it always was', () => {
  const { landmarks, ...old } = shop();
  assert.ok(landmarks.length);
  assert.equal(landmarkText(old, { goal: 'buy', chars: 500 }), screenText(old, { goal: 'buy', chars: 500 }));
  assert.equal(landmarkText(null), screenText(null, { chars: MAP_LIMITS.chars }));
});

test('a password’s value never shows, whatever is handed over', () => {
  const seen = read([{ role: 'password', label: 'Password', mark: { value: 'hunter2' } }]);
  assert.doesNotMatch(landmarkText(seen), /hunter2/);
});

test('short of room, each part says what it left out, and what the goal names stays', () => {
  const things = [
    ...Array.from({ length: 200 }, (_, i) => ({ role: 'link', label: `Channel number ${i}`, mark: { region: 'sidebar' } })),
    ...Array.from({ length: 60 }, (_, i) => ({ role: 'text', label: `Some running words that nobody asked about, paragraph ${i}` })),
    { role: 'text', label: 'Your refund is on its way' },
    { role: 'link', label: 'Refund policy', mark: { region: 'footer' } },
    { role: 'button', label: 'Continue' },
    { role: 'text', label: '$12.40' }
  ];
  const map = landmarkText(read(things), { goal: 'check my refund with the button', chars: 1500 });
  assert.ok(map.length <= 1500, `${map.length}`);
  for (const wanted of ['Your refund is on its way', 'Refund policy', 'button "Continue"', '"$12.40"']) assert.ok(map.includes(wanted), wanted);
  assert.match(map, /# Sidebar\n(?:.*\n)*\(\d+ more links here not shown: use find\)/);
  assert.match(map, /\(\d+ more texts here not shown: use find\)/);
});

test('a page full of the goal’s words is half as much again at most, the rarest first, and what lies over it stays', () => {
  // Every line of a shop's results has them: 300 of these came to five times the room there was.
  const lamps = Array.from({ length: 300 }, (_, i) => ({ role: i % 2 ? 'text' : 'link', label: `Lamp ${i}, brass and glass, a reading light for the desk or the side of the bed` }));
  const seen = read([{ role: 'button', label: 'Accept cookies', mark: { region: 'dialog' } }, ...lamps, { role: 'link', label: 'Lamp made of brass by Tolomeo' }]);
  const map = landmarkText(seen, { goal: 'find the tolomeo brass desk lamp', chars: 4000 });
  assert.ok(map.length > 4000 && map.length <= 6000, `${map.length}`);
  assert.ok(map.includes('by Tolomeo'), 'one line has that word');
  assert.ok(map.includes('Accept cookies'));
  assert.match(map, /\(\d+ more .* here not shown, \d+ of them with words you were asked about: use find\)/);
});

test('the words of a kind don’t keep every control of that kind', () => {
  const map = landmarkText(read(Array.from({ length: 300 }, (_, i) => ({ role: 'button', label: `Choice ${i}` }))), { goal: 'press the button', chars: 1000 });
  assert.ok(map.length <= 1000, `${map.length}`);
});

test('a row with no name is a line of what’s in it, each part still by its number', () => {
  const seen = read([
    { role: 'row', depth: 3 },
    { role: 'text', label: 'Ana', depth: 5 },
    { role: 'text', label: 'Lunch?', depth: 5 },
    { role: 'button', label: 'Archive', depth: 5 },
    { role: 'row', depth: 3 },
    { role: 'text', label: 'Ben', depth: 5 },
    { role: 'text', label: 'After the table', depth: 3 }
  ]);
  const map = landmarkText(seen).split('\n');
  assert.deepEqual(map.slice(2), ['[0] row: [1] "Ana" · [2] "Lunch?"', '[3] button "Archive"', '[4] row: [5] "Ben"', '[6] text "After the table"']);
});

test('a row says its cells’ own words, and what the goal names in it is never cut off', () => {
  const seen = read([
    { role: 'row', depth: 3 },
    { role: 'text', label: 'Order 1', depth: 5 },
    { only: true, mark: { kind: 'cell', role: 'cell', value: 'Overdue $480' } },
    { role: 'button', label: 'Refund', depth: 5 },
    { only: true, mark: { kind: 'cell', role: 'cell', label: 'Paid by', value: 'card' } },
    { role: 'row', depth: 3 },
    { role: 'text', label: `${'so and so '.repeat(9)}refund approved`, depth: 5 },
    { only: true, mark: { kind: 'image', role: 'image', label: 'After the table' } }
  ]);
  const map = landmarkText(seen, { goal: 'which refund is overdue' }).split('\n');
  assert.deepEqual(map.slice(2), [
    '[0] row: [1] "Order 1" · "Overdue $480" · "Paid by: card"',
    '[2] button "Refund"',
    `[3] row: [4] "${'so and so '.repeat(9)}refund approved"`,
    'image "After the table"'
  ]);
  assert.match(landmarkText(seen), /\[4\] "so and so .*…"/, 'cut, when nobody asked');
});

test('controls the landmarks’ time ran out on are still there, and it’s said', () => {
  const seen = shop({ partial: true, truncated: true });
  seen.landmarks = seen.landmarks.slice(0, 3);
  const map = landmarkText(seen);
  for (const element of seen.elements) assert.ok(map.includes(`[${element.id}] ${element.role}`), element.label);
  assert.match(map, /read in a hurry/);
  assert.match(map, /holds more than was read/);
  // One whose element isn't in this read can't be used, so it isn't offered.
  assert.doesNotMatch(landmarkText({ ...seen, landmarks: [{ kind: 'button', role: 'button', id: 999, label: 'Ghost' }] }), /Ghost/);
});

test('how things look is said only when it’s known', () => {
  const seen = read([{ role: 'button', label: 'Send' }, { role: 'button', label: 'Cancel' }, { role: 'text', label: 'Card declined' }]);
  assert.doesNotMatch(landmarkText(seen), /filled|dimmed|red\b/);
  const looks = [{ id: 0, colour: '#1a73e8', contrast: 5 }, { id: 1, colour: '#dddddd', contrast: 1.6 }, { id: 2, colour: '#d93025', contrast: 4.6, textHeight: 12 }];
  const map = landmarkText(seen, { looks });
  assert.match(map, /button "Send" \(filled with colour\)/);
  assert.match(map, /button "Cancel" \(dimmed\)/);
  assert.match(map, /text "Card declined" \(red\)/);
});

test('an empty window says so', () => {
  assert.match(landmarkText(read([])), /no controls could be read/);
  assert.match(landmarkText(read([], { desktop: true })), /no files or folders on the desktop/);
});

test('a code taken out of the elements is taken out of the landmarks', () => {
  const seen = read([
    { role: 'text', label: 'Your code is 481 220' },
    { role: 'textfield', label: 'Digit', value: '4' },
    { only: true, mark: { kind: 'image', role: 'image', label: 'code 481 220' } }
  ]);
  const scrub = (text) => text.replace(/481 ?220/g, '•••');
  // As host.js masks a code a figure to a box: only the elements side by side show it's one.
  const elements = [{ ...seen.elements[0], label: scrub(seen.elements[0].label) }, { ...seen.elements[1], value: '•' }];
  const landmarks = scrubbedLandmarks(seen.landmarks, elements, scrub);
  assert.doesNotMatch(JSON.stringify(landmarks), /481/);
  assert.equal(landmarks[1].value, '•');
  assert.equal(seen.landmarks[0].label, 'Your code is 481 220', 'a copy');
});

test('a code in pieces goes too: in halves inside a control, and a figure to a cell', () => {
  const codes = createCodes();
  codes.arrived({ code: '481220', service: 'x' });
  const scrub = (text) => codes.scrub(text);
  try {
    const cell = (value) => ({ only: true, mark: { kind: 'cell', role: 'cell', value } });
    const seen = read([
      { role: 'button', label: 'Copy code', mark: { text: '481 · 220' } },
      { role: 'heading', label: 'Your code', mark: { text: 'New · 4 · 8 · 1 · 2 · 2 · 0' } },
      { role: 'button', label: 'Buy', mark: { text: '$5 · 2 left' } },
      cell('Order'),
      ...[...'481220'].map(cell),
      cell('12'),
      { only: true, mark: { kind: 'image', role: 'image', label: '481' } },
      { only: true, mark: { kind: 'image', role: 'image', label: '220' } },
      cell('Sent'),
      cell('77'),
      cell('78')
    ]);
    const cleaned = scrubbedLandmarks(seen.landmarks, seen.elements, scrub);
    const map = landmarkText({ ...seen, landmarks: cleaned });
    assert.doesNotMatch(map, /481|220|"[4820]"/, map);
    assert.match(map, /button "Copy code" — says "\[verification code\]"/);
    assert.match(map, /says "New · \[verification code\]"/, 'the rest of the words stay');
    assert.match(map, /says "\$5 · 2 left"/);
    for (const kept of ['Order', '12', 'Sent', '77', '78']) assert.ok(map.includes(`cell value: "${kept}"`), kept);
  } finally {
    codes.clear();
  }
});

test('a code spread over numbered things goes from the map, whatever they are', () => {
  const codes = createCodes();
  codes.arrived({ code: '481220', service: 'x' });
  const scrub = (text) => codes.scrub(text);
  /** As the model reads it, both ways: with landmarks and without. */
  const shown = (things) => {
    const clean = scrubbedSnapshot(read(things), scrub);
    return `${landmarkText(clean)}\n${landmarkText({ ...clean, landmarks: undefined })}`;
  };
  const only = (label) => ({ only: true, mark: { kind: 'image', role: 'image', label } });
  const boxes = (role, each = {}) => [...'481220'].map((figure, i) => ({ role, label: `Digit ${i + 1}`, value: role === 'stepper' ? Number(figure) : figure, ...each }));
  try {
    for (const [what, things] of Object.entries({
      'halves as two texts': [{ role: 'text', label: '481' }, { role: 'text', label: '220' }],
      'a dash between them': [{ role: 'text', label: '481' }, { role: 'text', label: '–' }, { role: 'text', label: '220' }],
      'half named, half drawn': [{ role: 'text', label: 'Your code: 481' }, { role: 'text', label: '220, good for ten minutes' }],
      'in a button, with a long dash': [{ role: 'button', label: 'Copy code', mark: { text: '481 · – · 220' } }, { role: 'button', label: '481–220' }, { role: 'text', label: 'Code 481\u2212220' }],
      'two buttons, each drawn with its name': [{ role: 'button', label: '481', mark: { text: '481' } }, { role: 'button', label: '220', mark: { text: '220' } }],
      'two links': [{ role: 'link', label: '48' }, { role: 'link', label: '1220' }],
      'pictures, a dash among them': [only('481'), only('-'), only('220')],
      'a picture and a text': [only('481'), { role: 'text', label: '220' }],
      'number fields, a figure to each': boxes('stepper'),
      'one number field': [{ role: 'stepper', label: 'Code', value: 481220 }]
    })) {
      const map = shown(things);
      assert.doesNotMatch(map, /481|220|1220|value: \d/, `${what}\n${map}`);
    }
    assert.match(shown([{ role: 'text', label: 'Your code: 481' }, { role: 'text', label: '220, good for ten minutes' }]), /"Your code: •"[^]*"•, good for ten minutes"/, 'the words around it stay');
    const buttons = shown([...'481220'].map((label) => ({ role: 'button', label })));
    assert.doesNotMatch(buttons, /button "\d"/, buttons);
    // What isn't the code stays as it is: prices, a row's other figures, words between, a number that's another.
    const others = [{ role: 'text', label: '$481.220' }, { role: 'text', label: '481' }, { role: 'button', label: 'Reply' }, { role: 'text', label: '220' }, { role: 'text', label: '12' }, { role: 'text', label: '34' }, { role: 'stepper', label: 'Copies', value: 4 }];
    assert.deepEqual(scrubbedSnapshot(read(others), scrub).elements.map(({ label, value }) => [label, value]), others.map(({ label, value }) => [label, value]));
    // A number has lost the nought its code starts with.
    codes.arrived({ code: '012345', service: 'y' });
    assert.doesNotMatch(shown([{ role: 'stepper', label: 'Code', value: 12345 }]), /12345/);
  } finally {
    codes.clear();
  }
});

const window = (pid, app, title, state, more = {}) => ({ pid, app, title, state, id: pid * 10, screen: { index: 0, name: 'laptop' }, ...more });

test('Mac now: the app in front and its menus, then every other window and how it stands', () => {
  const windows = {
    screens: [{ index: 0, name: 'laptop' }, { index: 1, name: 'monitor' }],
    windows: [
      window(2, 'Code', 'jester-extension', 'visible', { screen: { index: 1, name: 'monitor' } }),
      window(1, 'Google Chrome', 'Inbox', 'front', { fullscreen: true }),
      window(3, 'Spotify', null, 'minimized'),
      window(4, 'Notes', 'Shopping', 'elsewhere')
    ]
  };
  assert.equal(
    macNow({ windows, menus: ['Chrome', 'File', 'Edit'], apps: [{ pid: 3, name: 'Spotify' }, { pid: 9, name: 'Mail' }] }),
    [
      'Mac now:',
      'In front: Google Chrome — "Inbox" (in front, full screen, on the laptop)',
      'Its menus: Chrome, File, Edit',
      'Code: "jester-extension" (showing, on the monitor)',
      'Notes: "Shopping" (on another desktop, on the laptop)',
      'Spotify: a window (minimized, on the laptop)',
      'Running with no window open: Mail'
    ].join('\n')
  );
  // One screen: which one goes without saying. And an app in front with no window is still in front.
  const alone = macNow({ windows: [window(2, 'Code', 'x', 'visible')], front: { pid: 5, name: 'Finder' } });
  assert.match(alone, /In front: Finder, with no window open\nCode: "x" \(showing\)/);
  // Known by its name alone.
  assert.equal(macNow({ windows: [window(2, 'Code', 'x', 'covered')], front: { name: 'Code' } }), 'Mac now:\nIn front: Code — "x" (behind other windows)');
  assert.equal(macNow({}), 'Mac now: nothing is open.');
});

test('Mac now: an app that didn’t answer is said not to have, never to have no window', () => {
  const windows = { windows: [window(2, 'Code', 'x', 'front'), window(4, 'Notes', null, 'visible')], partial: true, unanswered: [3, 4], unasked: [8], names: { 3: 'Word', 4: 'Notes', 8: 'Mail' } };
  const apps = [{ pid: 3, name: 'Word' }, { pid: 8, name: 'Mail' }, { pid: 9, name: 'Music' }];
  assert.equal(
    macNow({ windows, apps }),
    [
      'Mac now:',
      'In front: Code — "x" (in front)',
      'Notes (not answering): a window (showing)',
      'Not answering, so its windows aren’t known: Word',
      'Not asked in time, so its windows aren’t known: Mail',
      'Running with no window open: Music'
    ].join('\n')
  );
  assert.match(macNow({ windows, front: { pid: 3, name: 'Word' } }), /In front: Word, which isn’t answering, its windows not known/);
  assert.match(macNow({ windows: { windows: [], unanswered: [3], names: { 3: 'Word' } } }), /Word/, 'with nothing else to tell');
  assert.match(macNow({ windows: { windows: windows.windows, overview: true } }), /^Mac now:\nMission Control is open/);
});

test('Mac now keeps to its room, whatever is open', () => {
  const long = 'A very long window title that goes on and on, as a web page’s so often does, well past any use';
  const windows = Array.from({ length: 60 }, (_, i) => window(1 + (i % 20), `App ${i % 20}`, long, i ? 'covered' : 'front'));
  const said = macNow({ windows, menus: Array.from({ length: 40 }, (_, i) => `Menu ${i}`) });
  assert.ok(said.length <= MAP_LIMITS.mac, `${said.length}`);
  assert.match(said, /^Mac now:\nIn front: App 0/);
  assert.match(said, /\(and \d+ more apps\)$/);
  assert.ok(!said.includes(long), 'titles are clipped');
});

test('facts: whether the one thing named is there to be used now', () => {
  const seen = read([
    { role: 'button', label: 'Save' },
    { role: 'button', label: 'Reply All' },
    { role: 'button', label: 'Play' },
    { role: 'button', label: 'Play' },
    { role: 'button', label: 'Send', disabled: true },
    { role: 'switch', label: 'Bluetooth', checked: false },
    { role: 'link', label: 'Bluetooth' },
    { role: 'file', label: 'Notes.txt' },
    { only: true, mark: { kind: 'image', role: 'image', label: 'A brass lamp' } }
  ]);
  const facts = landmarkFacts(seen);
  assert.equal(facts.has('Save'), true);
  assert.equal(facts.has('Save button'), true);
  assert.equal(facts.find('Save').id, 0);
  assert.equal(facts.look('Reply'), 'near', 'a longer name is never the one named');
  assert.equal(facts.look('Play'), 'several');
  assert.equal(facts.has('second Play button'), true);
  assert.equal(facts.look('Send'), 'greyed');
  assert.equal(facts.look('Delete'), 'none');
  assert.equal(facts.has('Bluetooth'), false, 'a switch and a link: which?');
  assert.equal(facts.find('Bluetooth', 'toggle').role, 'switch');
  assert.equal(facts.has('Notes.txt', 'file'), true);
  assert.equal(facts.says('brass lamp'), true);
  assert.equal(facts.says('brass la'), false, 'whole words');
  assert.equal(facts.dialog, false);
  assert.equal(facts.complete, true);
  assert.equal(landmarkFacts(shop({ truncated: true })).complete, false);
  assert.equal(landmarkFacts(shop()).dialog, true);
  // Named by the words beside it: the map shows that name, so a plan uses it.
  const named = shop();
  const beside = landmarkFacts(named);
  assert.match(landmarkText(named), /named "Postcode"/);
  for (const [name, kind] of [['Postcode'], ['Postcode', 'field'], ['Postcode field']]) assert.equal(beside.look(name, kind), 'here', name);
  assert.equal(beside.find('Postcode'), named.elements[5], 'the element as it was read');
  const both = read([{ role: 'textfield', placeholder: 'Enter your zip', mark: { label: 'Postcode' } }]);
  for (const name of ['Postcode', 'Enter your zip']) assert.equal(landmarkFacts(both).find(name), both.elements[0], name);
  const none = landmarkFacts(null);
  assert.deepEqual([none.has('Save'), none.look('Save'), none.says('x'), none.complete], [false, 'none', false, false]);
});

test('the elements by the names the map gives them, for finding one a plan names', () => {
  const seen = shop();
  const named = namedElements(seen);
  assert.equal(findNamed({ ...seen, elements: seen.elements }, 'Postcode field').element, undefined);
  assert.equal(findNamed({ ...seen, elements: named }, 'Postcode field').element.id, 5);
  assert.equal(seen.elements[5].label, undefined, 'a copy');
  assert.ok(named.every((element, i) => i === 5 || element === seen.elements[i]), 'its own name is never written over');
  // With no landmarks, or none read of it, as they were.
  assert.deepEqual(namedElements({ elements: seen.elements }), seen.elements);
  assert.deepEqual(namedElements(null), []);
});

test('a code a page says a few off, or with a long dash in it, is still a code; a price is said as it’s written', async () => {
  const { withoutCode } = await import('../desktop/src/main/agent/landmarks.js');
  const { createCodes } = await import('../desktop/src/main/messages/codes.js');
  const { elementLine } = await import('../desktop/src/main/agent/screen.js');
  const codes = createCodes();
  codes.arrived({ code: '48122093', service: 'made up' });
  codes.arrived({ code: '481220', service: 'made up' });
  const clean = (value) => withoutCode(value, (text) => codes.scrub(text));
  assert.notEqual(clean(Math.fround(48122093)), Math.fround(48122093));
  assert.equal(clean(48122193), 48122193);
  assert.doesNotMatch(clean('481–220 group'), /481|220/);
  assert.equal(clean('Mon–Fri'), 'Mon–Fri');
  codes.clear();
  assert.match(elementLine({ id: 1, role: 'stepper', label: 'Price', value: Math.fround(19.99) }), /value: 19\.99(?!\d)/);
});

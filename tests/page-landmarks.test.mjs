/**
 * The page as regions, and what a step changed on it (content/page-refs.js, version 3, 2026-12-24), over the small DOM
 * in tests/fixtures/page-dom.mjs. What needs a real browser (hit testing, computed colours, a page drawn late) is in
 * tests/agent-live.mjs.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { browserWithRefs } from './fixtures/page-dom.mjs';

const at = (node, top, height = 30, left = 10, width = 200) => ((node.rect = { left, top, width, height, right: left + width, bottom: top + height }), node);

/** A shop: banner with a menu in it, an unnamed main with two products, an aside and a footer. */
function shop() {
  const state = browserWithRefs();
  const { el, body } = state;
  const header = at(el('header'), 0, 60, 0, 1200);
  const nav = at(el('nav'), 0, 60, 200, 800);
  nav.append(at(el('a', { href: '/mugs' }, 'Mugs'), 10), at(el('a', { href: '/plates' }, 'Plates'), 10));
  header.append(at(el('a', { href: '/' }, 'Potters'), 10), nav);
  const main = at(el('main'), 80, 500, 0, 900);
  const product = (name, price, top) => {
    const card = at(el('div', { class: 'card' }), top, 100);
    const button = at(el('button', { type: 'button' }, 'Add to cart'), top + 60);
    card.append(at(el('h2', {}, name), top), at(el('p', {}, price), top + 30), button);
    return { card, button };
  };
  const blue = product('Blue mug', '$12.00', 100);
  const red = product('Red mug', '$15.50', 220);
  main.append(at(el('h1', {}, 'Mugs'), 80), blue.card, red.card, at(el('img', { alt: 'A shelf of mugs' }), 360));
  const aside = at(el('aside'), 80, 200, 950, 200);
  aside.append(at(el('p', {}, 'Free delivery'), 90, 30, 960));
  const footer = at(el('footer'), 700, 50, 0, 1200);
  footer.append(at(el('a', { href: '/help' }, 'Help'), 710));
  body.append(header, main, aside, footer);
  return { ...state, header, main, nav, aside, footer, blue, red };
}

test('a page is read by region, unnamed ones too, with what each button is for', () => {
  const { refs } = shop();
  const { text } = refs.read({ filter: 'visible' });
  const order = ['banner', 'navigation', 'main', 'aside', 'footer'].map((name) => text.search(new RegExp(`^${name}\\b.*\\[ref_\\d+\\]`, 'm')));
  assert.ok(order.every((place, index) => place > 0 && (!index || place > order[index - 1])), text);
  assert.match(text, /^navigation \[ref_\d+\] \(in the banner\)\n {2}link "Mugs"/m);
  assert.match(text, /^main \[ref_\d+\]\n {2}heading "Mugs" \[ref_\d+\] level=1/m);
  assert.match(text, /button "Add to cart" \[ref_\d+\] for "Blue mug", \$12\.00/);
  assert.match(text, /button "Add to cart" \[ref_\d+\] for "Red mug", \$15\.50/);
  assert.match(text, /image "A shelf of mugs"/);
  assert.match(text, /^aside \[ref_\d+\]\n {2}text "Free delivery"/m);
});

test('a page with no regions reads as it did: no headings of ours, nothing indented', () => {
  const { refs, body, el } = browserWithRefs();
  body.append(at(el('button', {}, 'Go'), 10), at(el('p', {}, 'Hello'), 50));
  const lines = refs.read({}).text.split('\n');
  assert.ok(lines.includes('button "Go" [ref_1]'));
  assert.ok(lines.includes('text "Hello" [ref_2]'));
});

test('a dialog comes first, wherever it is in the page', () => {
  const { refs, body, el } = shop();
  const dialog = at(el('div', { role: 'dialog', 'aria-label': 'Cookies' }), 300, 200, 300, 400);
  dialog.append(at(el('button', {}, 'Accept'), 400, 30, 320));
  body.append(dialog);
  const { text } = refs.read({});
  assert.ok(text.indexOf('dialog "Cookies"') < text.indexOf('banner ['), text);
  assert.match(text, /dialog "Cookies" \[ref_\d+\]\n {2}button "Accept"/);
});

test('refs stay a thing’s own from one read to the next', () => {
  const { refs, body, el } = shop();
  const refOf = (text) => /button "Add to cart" \[(ref_\d+)\] for "Red mug"/.exec(text)[1];
  const first = refOf(refs.read({}).text);
  body.append(at(el('div', { role: 'dialog', 'aria-label': 'Sale' }), 300));
  assert.equal(refOf(refs.read({}).text), first);
  assert.equal(refOf(refs.read({ filter: 'interactive' }).text), first);
});

test('a long menu never takes the main content’s room, and each region says what it left out', () => {
  const { refs, nav, el } = shop();
  for (let index = 0; index < 400; index++) nav.append(at(el('a', { href: `/category/${index}` }, `Category number ${index}`), 10));
  const { text, left } = refs.read({ maxChars: 3000 });
  // Until 2026-12-24 the lines came in the page's order: 3,000 characters of categories, and no mugs.
  assert.match(text, /button "Add to cart" \[ref_\d+\] for "Red mug"/);
  assert.ok(left > 300, `${left} left out`);
  const ref = /^navigation \[(ref_\d+)\]/m.exec(text)[1];
  assert.match(text, new RegExp(` {2}…\\d+ more here, \\d+ of them to press or type into: read_page with ref ${ref}`));
  assert.match(text, /lines left out to fit 3000 characters/);
  assert.ok(text.length < 3000 + 900, `${text.length} characters in all`);
  assert.match(refs.read({ ref, maxChars: 5000 }).text, /Category number 40/);
});

test('how a thing looks is said in a word or two, only where it says something', () => {
  const { refs, body, el } = browserWithRefs();
  body.style.fontSize = '16px';
  const styled = (node, style) => (Object.assign(node.style, style), node);
  body.append(
    styled(at(el('button', {}, 'Pay'), 10), { backgroundColor: 'rgb(20, 90, 230)' }),
    styled(at(el('button', {}, 'Later'), 50), { backgroundColor: 'rgb(240, 240, 240)' }),
    styled(at(el('p', {}, 'Card declined'), 90), { color: 'rgb(200, 20, 20)', fontWeight: '700', fontSize: '16px' }),
    styled(at(el('p', {}, 'Total 40'), 130), { fontSize: '30px' }),
    styled(at(el('p', {}, 'Plain words'), 170), { color: 'rgb(30, 30, 30)', fontSize: '16px', fontWeight: '400' })
  );
  const { text } = refs.read({});
  assert.match(text, /button "Pay" \[ref_\d+\] \(filled blue\)/);
  assert.match(text, /button "Later" \[ref_\d+\]$/m);
  assert.match(text, /text "Card declined" \[ref_\d+\] \(bold, red\)/);
  assert.match(text, /text "Total 40" \[ref_\d+\] \(large\)/);
  assert.match(text, /text "Plain words" \[ref_\d+\]$/m);
});

test('a control with something on top of it says so; one held in its own label doesn’t', () => {
  const { refs, body, el, doc } = browserWithRefs();
  const buy = at(el('button', {}, 'Buy'), 100);
  const next = at(el('button', {}, 'Next'), 200);
  const banner = at(el('div', {}, 'We use cookies'), 90, 60, 0, 1200);
  body.append(buy, next, banner);
  banner.closest = () => null; // the fixture's selectors don't know [id^=…]
  doc.elementFromPoint = (_x, y) => (y >= 90 && y <= 150 ? banner : y >= 200 && y <= 230 ? next : body);
  const { text } = refs.read({});
  assert.match(text, /button "Buy" \[ref_\d+\] \(covered\)/);
  assert.match(text, /button "Next" \[ref_\d+\]$/m);
});

test('a step says what it changed: what’s new, what’s altered and what has gone, by the refs they have', async () => {
  const { refs, main, blue, header, el, doc } = shop();
  const count = at(el('div', { role: 'status' }, '0 in your cart'), 20, 20, 1000);
  header.append(count);
  refs.read({});
  refs.mark();
  count.textContent = '1 in your cart';
  blue.button.remove();
  const checkout = at(el('button', { type: 'button' }, 'Go to checkout'), 400);
  main.append(checkout);
  const seen = await refs.changes({});
  assert.equal(seen.changed, true);
  assert.match(seen.text, /~ status "1 in your cart" \[ref_\d+\]/);
  assert.match(seen.text, /\+ button "Go to checkout" \[ref_\d+\]/);
  assert.match(seen.text, /− button "Add to cart" \[ref_\d+\]/);
  doc.elementFromPoint = () => checkout;
  assert.equal(refs.point(/Go to checkout" \[(ref_\d+)\]/.exec(seen.text)[1]).name, 'Go to checkout', 'a ref to act on, without reading again');
  assert.equal(seen.text.includes('Red mug'), false, 'what stayed isn’t said again');
});

test('a step that did nothing says so, and a clock ticking isn’t something it did', async () => {
  const { refs, body, el } = shop();
  const video = at(el('video'), 600, 60);
  Object.assign(video, { paused: false, ended: false, currentTime: 61, duration: 600 });
  body.append(video);
  refs.mark();
  video.currentTime = 63;
  const seen = await refs.changes({});
  assert.equal(seen.changed, false);
  assert.match(seen.text, /Nothing on the page seems to have changed/);
});

test('a dead button that took the focus did nothing; a field that took it is said to have it', async () => {
  const { refs, body, el } = browserWithRefs();
  const dead = at(el('button', { type: 'button' }, 'Menu'), 10);
  const box = at(el('input', { type: 'text', 'aria-label': 'Search' }), 60);
  body.append(dead, box);
  refs.mark();
  dead.focus();
  const pressed = await refs.changes({});
  assert.deepEqual([pressed.changed, pressed.focus], [false, 'control']);
  assert.match(pressed.text, /^Nothing on the page seems to have changed\.\nThe focus is on button "Menu" \[ref_\d+\] now\.$/);
  refs.mark();
  box.focus();
  const inBox = await refs.changes({});
  assert.deepEqual([inBox.changed, inBox.focus], [false, 'field']);
});

test('words typed in a field are a change; a password’s never are, nor said', async () => {
  const { refs, body, el } = browserWithRefs();
  const name = at(el('input', { type: 'text', 'aria-label': 'Name' }), 10);
  const secret = at(el('input', { type: 'password', 'aria-label': 'Password' }), 60);
  body.append(name, secret);
  refs.mark();
  name.value = 'Sam';
  secret.value = 'hunter2';
  const seen = await refs.changes({});
  assert.match(seen.text, /~ textbox "Name" \[ref_\d+\] value="Sam"/);
  assert.equal(JSON.stringify(seen).includes('hunter2'), false);
});

test('a page drawn anew is told as the page it is, and a long one no longer than its share', async () => {
  const { refs, body, main, el } = shop();
  refs.mark();
  main.remove();
  const results = at(el('main'), 80, 700, 0, 900);
  for (let index = 0; index < 600; index++) results.append(at(el('button', {}, `Result number ${index}, quite a long name for one`), 100));
  body.append(results);
  const seen = await refs.changes({});
  assert.match(seen.text, /^The page is different now:/);
  assert.match(seen.text, /main \[ref_\d+\]\n {2}button "Result number 0/);
  assert.match(seen.text, /more here, \d+ of them to press/);
  assert.ok(seen.text.length < 7000, `${seen.text.length} characters`);
  assert.ok(seen.news.length <= 4000);
});

test('with no mark, the document is a new one, and says so', async () => {
  const { refs } = shop();
  assert.equal((await refs.changes({})).fresh, true);
  refs.mark();
  assert.equal((await refs.changes({ quick: true })).quick, true);
  assert.equal((await refs.changes({})).fresh, undefined, 'a batch’s mark is kept until its last step');
  assert.equal((await refs.changes({})).fresh, true, 'and then let go');
});

test('the page is waited for until it stops: a late change is in what’s said, and a spinner holds nothing up', async () => {
  const state = shop();
  const { context, refs, main, aside, el } = state;
  let deliver = () => undefined;
  let watching = 0;
  context.MutationObserver = class {
    constructor(told) { this.told = told; }
    observe() { watching++; deliver = this.told; }
    disconnect() { watching--; }
  };
  refs.mark();
  assert.equal(watching, 1);
  // A spinner turning the whole time, and the result 150 ms in.
  const spin = setInterval(() => deliver([{ type: 'attributes', target: aside, addedNodes: [], removedNodes: [] }]), 40);
  setTimeout(() => {
    const late = at(el('p', {}, 'Added to your cart'), 450);
    main.append(late);
    deliver([{ type: 'childList', target: main, addedNodes: [late], removedNodes: [] }]);
  }, 150);
  const from = Date.now();
  const seen = await refs.changes({});
  clearInterval(spin);
  assert.match(seen.text, /\+ text "Added to your cart"/);
  assert.ok(Date.now() - from < 1500, `${Date.now() - from} ms`);
  assert.equal(watching, 0, 'nothing watches once the step is over');
});

test('a page that shows nothing at first is given a moment more before “nothing changed”', async () => {
  const state = shop();
  const { context, refs, main, el } = state;
  let deliver = () => undefined;
  context.MutationObserver = class { constructor(told) { deliver = told; } observe() {} disconnect() {} };
  refs.mark();
  setTimeout(() => {
    const late = at(el('p', {}, 'Added to your cart'), 450);
    main.append(late);
    deliver([{ type: 'childList', target: main, addedNodes: [late], removedNodes: [] }]);
  }, 500);
  assert.match((await refs.changes({})).text, /\+ text "Added to your cart"/);
  refs.mark();
  const from = Date.now();
  assert.equal((await refs.changes({})).changed, false);
  assert.ok(Date.now() - from < 1400, `and no longer than that: ${Date.now() - from} ms`);
});

test('what a send is about comes with the question it needs: the words, who to, the row; never a secret', () => {
  const { refs, body, el, location } = browserWithRefs();
  location.pathname = '/messages';
  const form = at(el('form', { action: '/messages', 'aria-label': 'New message' }), 0, 300);
  const to = at(el('input', { type: 'text', 'aria-label': 'To' }), 10);
  const words = at(el('textarea', { 'aria-label': 'Message' }), 60);
  const pin = at(el('input', { type: 'password', 'aria-label': 'PIN' }), 110);
  const send = at(el('button', { type: 'submit' }, 'Send'), 150);
  to.value = 'Sam Lee';
  words.value = 'Running late';
  pin.value = '99887766';
  form.append(to, words, pin, send);
  body.append(form);
  const ref = /button "Send" \[(ref_\d+)\]/.exec(refs.read({}).text)[1];
  const about = refs.about({ ref }, 'click');
  assert.equal(about.ok, true, about.detail);
  assert.equal(about.category, 'sensitive');
  assert.deepEqual({ ...about.draft, path: '' }, { text: 'Running late', to: 'Sam Lee', row: '', submit: 'Send', path: '' });
  words.focus();
  assert.equal(refs.about({ focused: true }, 'press_key', { key: 'Enter' }).draft.text, 'Running late', 'the same by Return in the box');
  assert.equal(JSON.stringify(about).includes('99887766'), false);
});

/** The fixture's selectors don't know [id^=…], and would take every element for one of Jester's own. */
function noneOfOurs(state) {
  const proto = Object.getPrototypeOf(Object.getPrototypeOf(state.el('input')));
  const closest = proto.closest;
  proto.closest = function (selector) { return /\[id\^=/.test(selector) ? null : closest.call(this, selector); };
  return state;
}

/** The page watched as Chrome would: what `add` puts in an element is told of. */
function observed(state) {
  let told = () => undefined;
  noneOfOurs(state).context.MutationObserver = class { constructor(callback) { told = callback; } observe() {} disconnect() {} };
  return { add: (to, node) => { to.append(node); told([{ type: 'childList', target: to, addedNodes: [node], removedNodes: [] }]); } };
}
const every = (ms, times, run) => { let done = 0; const timer = setInterval(() => { run(++done); if (done >= times) clearInterval(timer); }, ms); return () => clearInterval(timer); };

test('results that come in one after another are waited for to the last, not to the first', async () => {
  const state = shop();
  const { add } = observed(state);
  state.refs.mark();
  // The first after 120 ms and the last near a second in, never quiet for long. The mark counted in a copy of what the
  // observer wrote to, so it never heard of any, and said what was there after 220 ms.
  every(100, 9, (n) => add(state.main, at(state.el('p', {}, `Result ${n}`), 450)));
  const seen = await state.refs.changes({});
  assert.match(seen.text, /\+ text "Result 9"/);
  assert.equal(seen.still, false);
});

test('a batch’s step says whether anything moved, before the page is read', async () => {
  const state = shop();
  const { add } = observed(state);
  state.refs.mark();
  assert.equal((await state.refs.changes({ quick: true })).changed, false);
  add(state.main, at(state.el('p', {}, 'Added'), 450));
  assert.equal((await state.refs.changes({ quick: true })).changed, true);
});

test('a chat that never stops is waited out once, and what goes by in it is nothing the step did', async () => {
  const state = shop();
  const { refs, main, el } = state;
  const { add } = observed(state);
  const chat = at(el('section', { 'aria-label': 'Live chat' }), 500, 200);
  main.append(chat);
  const stop = every(60, 200, (n) => add(chat, at(el('p', {}, `chat ${n}`), 510)));
  refs.mark();
  let seen = await refs.changes({});
  assert.equal(seen.changed, undefined, 'something was added, and it can’t be said that the step did it');
  assert.match(seen.text, /It’s still changing\./);
  refs.mark();
  const from = Date.now();
  seen = await refs.changes({});
  assert.ok(Date.now() - from < 1800, `known by now, and not waited for: ${Date.now() - from} ms`);
  assert.equal(seen.changed, undefined);
  // What the step did beside it is still told as its own.
  refs.mark();
  add(main, at(el('p', {}, 'Liked'), 460));
  seen = await refs.changes({});
  stop();
  assert.equal(seen.changed, true);
  assert.match(seen.text, /\+ text "Liked"/);
});

test('a page out of view is not waited for, and isn’t said to have stayed as it was', async () => {
  const { refs, doc } = shop();
  refs.mark();
  doc.visibilityState = 'hidden';
  const seen = await refs.changes({});
  assert.equal(seen.changed, undefined);
  assert.match(seen.text, /out of view, so it wasn’t waited for/);
});

test('a mark let go of while the user was being asked is no new page, and says nothing of what changed', async () => {
  const { refs, context } = shop();
  let expire = () => undefined;
  const real = context.setTimeout;
  context.setTimeout = (run, ms) => (ms >= 20000 ? ((expire = run), 0) : real(run, ms));
  refs.mark();
  expire();
  const seen = await refs.changes({});
  assert.deepEqual([seen.lapsed, seen.fresh, seen.changed], [true, undefined, undefined]);
  assert.match(seen.text, /can’t be told: read the page/);
  assert.equal((await refs.changes({})).fresh, true, 'said once');
});

test('on a page too big to compare, what changed isn’t known: neither yes nor no', async () => {
  const { refs, main, el } = shop();
  for (let index = 0; index < 13000; index++) main.append(at(el('p', {}, `Line ${index}`), 5000));
  refs.mark();
  const seen = await refs.changes({});
  assert.equal(seen.changed, undefined);
  assert.match(seen.text, /too big to say what changed/);
});

test('a drawer kept off the side isn’t the dialog the page is about; asked for everything, it’s there', () => {
  const { refs, body, el } = shop();
  const drawer = at(el('div', { role: 'dialog', 'aria-label': 'Your basket' }), 0, 800, 1400, 300);
  drawer.append(at(el('button', {}, 'Close basket'), 20, 30, 1420));
  body.append(drawer);
  assert.equal(refs.read({}).text.includes('Your basket'), false);
  assert.match(refs.read({ filter: 'all' }).text, /dialog "Your basket"/);
});

test('what is painted has no elements to change, and is said to be painted', () => {
  const { refs, body, el, doc } = noneOfOurs(browserWithRefs());
  const canvas = at(el('canvas', { tabindex: '0', 'aria-label': 'Board' }), 0, 600, 0, 800);
  const button = at(el('button', { type: 'button' }, 'New game'), 700);
  body.append(canvas, button);
  doc.elementFromPoint = (_x, y) => (y < 600 ? canvas : button);
  doc.elementsFromPoint = (x, y) => [doc.elementFromPoint(x, y), body];
  assert.equal(refs.about({ x: 100, y: 100 }, 'click').drawn, true);
  assert.equal(!!refs.about({ x: 50, y: 710 }, 'click').drawn, false);
  assert.equal(refs.view({ x: 100, y: 100 }).drawn, true);
  assert.equal(!!refs.view({ x: 50, y: 710 }).drawn, false);
});

test('a Delete over a list is about the rows picked in it', () => {
  const { refs, body, el, location } = browserWithRefs();
  location.pathname = '/files';
  const list = at(el('ul'), 60, 300);
  const row = (name, top) => { const li = at(el('li', {}, name), top); const box = at(el('input', { type: 'checkbox', 'aria-label': `Pick ${name}` }), top, 20); li.append(box); list.append(li); return box; };
  const bank = row('Bank statement', 60);
  const shopping = row('Shopping list', 100);
  body.append(at(el('button', { type: 'button' }, 'Delete'), 10), list);
  const ref = /button "Delete" \[(ref_\d+)\]/.exec(refs.read({}).text)[1];
  bank.checked = true;
  assert.match(refs.about({ ref }, 'click').draft.row, /Bank statement/);
  bank.checked = false;
  shopping.checked = true;
  assert.match(refs.about({ ref }, 'click').draft.row, /^Shopping list/);
});

/** A message with a subject and a Send button, asked how it stands before the press and after it. */
function letter() {
  const state = browserWithRefs();
  const { refs, body, el } = state;
  const form = at(el('form', { 'aria-label': 'New message' }), 0, 300);
  const words = at(el('textarea', { 'aria-label': 'Message' }), 60);
  words.value = 'Running late, start without me';
  const send = at(el('button', { type: 'submit' }, 'Send'), 150);
  form.append(words, send);
  body.append(form);
  const ref = /button "Send" \[(ref_\d+)\]/.exec(refs.read({}).text)[1];
  const asked = { ref, text: 'Running late, start without me' };
  assert.equal(refs.stand({ ...asked, before: true }).ok, true);
  return { ...state, form, words, send, ref, after: () => refs.stand(asked) };
}

test('a message stands as sent when its words have left their box, and stand on the page', () => {
  const { words, body, el, after } = letter();
  words.value = '';
  body.append(at(el('p', {}, ' Running late, start without me'), 400));
  const { same, held, box, more, control } = after();
  assert.deepEqual({ same, held, box, more, control }, { same: true, held: false, box: 'clear', more: true, control: 'there' });
});

test('a complaint about the subject, or somebody else’s message, leaves the words where they were', () => {
  const { body, el, after } = letter();
  body.append(at(el('p', { role: 'alert' }, 'Please add a subject line'), 400), at(el('p', {}, 'Sam: are you coming?'), 440));
  const { held, box, more, control } = after();
  assert.deepEqual({ held, box, more, control }, { held: true, box: 'held', more: false, control: 'there' });
});

test('an “are you sure?” is told apart from it being done, with what it asks and what to press', () => {
  const { form, body, el, after } = letter();
  const sure = at(el('div', { role: 'dialog', 'aria-label': 'Discard?' }), 200, 200, 300);
  sure.append(at(el('p', {}, 'Send without a subject?'), 220), at(el('button', {}, 'Send anyway'), 260), at(el('button', {}, 'Cancel'), 260, 30, 500));
  body.append(sure);
  form.append(at(el('button', { type: 'button' }, 'Undo'), 180));
  const { dialog, asks } = after();
  assert.match(dialog.text, /Send without a subject\?/);
  assert.equal(asks.map((one) => `${one.name}${one.dialog ? ' (in it)' : ''}`).join(', '), 'Send anyway (in it), Cancel (in it), Undo', 'only what wasn’t there before, the dialog’s first');
});

test('the button pressed is said to be gone, or to go by another name; and a new page has nothing to go by', () => {
  const first = letter();
  first.send.remove();
  assert.equal(first.after().control, 'gone');
  const second = letter();
  second.send.textContent = 'Unsend';
  assert.equal(second.after().control, 'renamed');
  const { refs } = shop();
  assert.equal(refs.stand({ ref: 'ref_1', text: 'Running late' }).same, false);
});

test('a box is empty again only when it holds nothing, or what it held before the typing', () => {
  // "Hello" typed after a signature, only its first line kept, or cut at the field's limit: each read as gone from it.
  const typed = (had, now, text = 'Hello there\nSam') => {
    const { refs, body, el } = browserWithRefs();
    const box = at(el('textarea', { 'aria-label': 'Message' }), 60);
    box.value = had;
    body.append(box);
    const ref = /"Message" \[(ref_\d+)\]/.exec(refs.read({}).text)[1];
    refs.stand({ ref, text, before: true, typed: true });
    box.value = now;
    return refs.stand({ ref, text }).box;
  };
  assert.equal(typed('Best, Krish', 'Best, Krish Hello there Sam'), 'held', 'added to what was there');
  assert.equal(typed('', 'Hello there'), 'held', 'its first line only');
  assert.equal(typed('', 'Hello th'), 'held', 'cut short');
  assert.equal(typed('', ''), 'clear');
  assert.equal(typed('Best, Krish', 'Best, Krish'), 'clear');
});

test('words count as on the page when they’re its content: not a new dialog’s, not a button’s name', () => {
  const quoted = letter();
  const sure = at(quoted.el('div', { role: 'dialog', 'aria-label': 'Send to 40 people?' }), 200, 200, 300);
  const go = at(quoted.el('button', {}, 'Send'), 260);
  sure.append(at(quoted.el('p', {}, ' Running late, start without me '), 220), go);
  quoted.body.append(sure);
  assert.deepEqual([quoted.after().more, quoted.refs.stand({ text: 'Running late, start without me' }).shown], [false, false]);
  const named = letter();
  named.words.value = '';
  named.body.append(at(named.el('button', {}, 'Running late, start without me'), 400));
  assert.equal(named.after().more, false);
  // The dialog answered and gone, the button pressed with it: what it quoted is on no page.
  const closed = letter();
  const asked = at(closed.el('div', { role: 'dialog', 'aria-label': 'Send to 40 people?' }), 200, 200, 300);
  const yes = at(closed.el('button', {}, 'Send now'), 260);
  asked.append(at(closed.el('p', {}, ' Running late, start without me '), 220), yes);
  closed.body.append(asked);
  const ref = /button "Send now" \[(ref_\d+)\]/.exec(closed.refs.read({}).text)[1];
  const about = { ref, text: 'Running late, start without me' };
  closed.refs.stand({ ...about, before: true, on: true });
  closed.words.value = '';
  asked.remove();
  // As in Chrome: what's out of the page has the top of what it left with for a root.
  yes.getRootNode = () => asked;
  const { shown, more, control } = closed.refs.stand(about);
  assert.deepEqual({ shown, more, control }, { shown: false, more: false, control: 'gone' });
});

/** Two files in a list, each with its own Delete. */
function files() {
  const state = browserWithRefs();
  const { refs, body, el } = state;
  const list = at(el('ul'), 60, 300);
  const row = (name, top) => { const li = at(el('li', {}, name), top); li.append(at(el('button', { type: 'button' }, `Delete ${name}`), top, 20, 300)); list.append(li); return li; };
  const report = row('report.pdf', 60);
  const notes = row('notes.txt', 100);
  const toast = at(el('p', { role: 'status' }, '3 files uploaded'), 400);
  body.append(list, toast);
  const ref = /button "Delete report\.pdf" \[(ref_\d+)\]/.exec(refs.read({}).text)[1];
  return { ...state, list, report, notes, toast, ref };
}

test('a row is gone when it has left its list, not when something else left the page', () => {
  const faded = files();
  faded.refs.stand({ ref: faded.ref, before: true });
  faded.toast.remove();
  faded.notes.remove();
  assert.equal(faded.refs.stand({ ref: faded.ref }).row, 'there');
  const went = files();
  went.refs.stand({ ref: went.ref, before: true });
  went.report.remove();
  assert.equal(went.refs.stand({ ref: went.ref }).row, 'gone');
  // Asked "are you sure?" in between: the button that answers is in no row, and it's still report.pdf that's meant.
  const asked = files();
  asked.refs.stand({ ref: asked.ref, before: true });
  const sure = at(asked.el('div', { role: 'dialog', 'aria-label': 'Delete it?' }), 200, 200, 300);
  sure.append(at(asked.el('button', {}, 'Yes'), 260));
  asked.body.append(sure);
  assert.equal(asked.refs.stand({ ref: asked.ref }).row, 'there');
  const yes = /button "Yes" \[(ref_\d+)\]/.exec(asked.refs.read({}).text)[1];
  asked.refs.stand({ ref: yes, before: true, on: true });
  sure.remove();
  asked.report.remove();
  assert.equal(asked.refs.stand({ ref: yes }).row, 'gone');
});

test('a row with its own question put in its place, or a whole list drawn anew, isn’t a row that has gone', () => {
  // 2026-12-24: "Delete this file? Yes No" where the row was, and a loading picture where the list was, were each a file deleted.
  const inline = files();
  inline.refs.stand({ ref: inline.ref, before: true });
  inline.report.remove();
  const sure = at(inline.el('li', {}, 'Delete this file?'), 60);
  sure.append(at(inline.el('button', {}, 'Yes'), 60, 20, 300), at(inline.el('button', {}, 'No'), 60, 20, 520));
  inline.list.append(sure);
  const { row, asks } = inline.refs.stand({ ref: inline.ref });
  assert.equal(row, '');
  assert.equal(asks.map((one) => `${one.name}${one.row ? ' (in a row)' : ''}`).join(', '), 'Yes (in a row), No (in a row)');
  const loading = files();
  loading.refs.stand({ ref: loading.ref, before: true });
  loading.report.remove();
  loading.notes.remove();
  assert.equal(loading.refs.stand({ ref: loading.ref }).row, '');
});

test('the page’s text goes with how it stands, before and after, a line for each and nothing secret in it', () => {
  const { refs, body, el } = browserWithRefs();
  body.append(at(el('h1', {}, 'Checkout'), 10), at(el('p', {}, '  Your\n basket  '), 50), at(el('p', {}, 'token gsk_abcdefghijklmnop1234'), 90));
  assert.deepEqual([refs.stand({ before: true })].map(({ page, cut }) => [page, cut])[0], ['Checkout\nYour basket\ntoken [redacted]', false]);
  // The whole of a long one, so that nothing is new for having come within a limit; past any page there is, it says so.
  for (let index = 0; index < 1000; index++) body.append(at(el('p', {}, `Item ${index}, of which there is nothing to say`), 90));
  const long = refs.stand({});
  assert.deepEqual([long.page.length > 30000, long.page.endsWith('Item 999, of which there is nothing to say'), long.cut], [true, true, false]);
  body.append(at(el('p', {}, 'word '.repeat(50000)), 90), at(el('p', {}, 'Never reached'), 90));
  assert.deepEqual([refs.stand({}).cut, /Never reached/.test(refs.stand({}).page)], [true, false]);
});

/** Set in the line it's in, as a span is. */
const inline = (node) => { node.style.display = 'inline'; return node; };

test('a mark beside a message is in its line, at any length, whether it’s in words or only a picture’s label', () => {
  // The fourth review of 2026-12-24: a line was cut at 300, and a picture's label was in no text at all.
  const { refs, body, el } = browserWithRefs();
  const long = 'The table is booked for eight, and there is parking behind the church. '.repeat(8).trim();
  const row = (...marks) => { const li = at(el('li', {}, `${long} `), 60); li.append(...marks); body.append(li); return li; };
  const drawing = inline(el('svg'));
  drawing.append(el('title', {}, 'Not sent'));
  const button = inline(el('button', { 'aria-label': 'Try again' }));
  button.append(inline(el('img', { alt: '' })));
  row(inline(el('span', {}, 'Undelivered')));
  row(inline(el('img', { alt: 'Failed to send' })));
  row(inline(el('span', { role: 'img', 'aria-label': 'Failed' })), ' ', drawing, ' ', button);
  row(inline(el('b', { title: 'Tap to retry' }, '!')));
  row(inline(el('span', { title: 'At 10:42' }, 'Today')));
  const lines = refs.stand({ before: true }).page.split('\n');
  assert.deepEqual(lines.map((line) => line.replace(long, 'M')), ['M Undelivered', 'M [Failed to send]', 'M [Failed] [Not sent] [Try again]', 'M ! [Tap to retry]', 'M Today']);
});

test('a page’s text takes in its own frames and web components, says of a frame it can’t read, and leaves boxes out', () => {
  const { refs, body, el, doc } = noneOfOurs(browserWithRefs());
  const other = (...nodes) => { const root = el('div'); root.append(...nodes); return root; };
  const component = at(el('order-status', {}, 'Its fallback'), 60);
  component.shadowRoot = other(el('p', {}, 'Payment declined'));
  const frame = at(el('iframe', { src: '/chat' }), 100, 200);
  const inner = other(el('p', {}, 'Undelivered'));
  frame.contentDocument = { body: inner, querySelectorAll: (selector) => inner.querySelectorAll(selector) };
  const bank = at(el('iframe', { src: 'https://bank.test/pay' }), 320, 200);
  bank.contentDocument = null;
  const tiny = at(el('iframe', { src: 'https://ads.test/x' }), 540, 1, 0, 1);
  tiny.contentDocument = null;
  const box = at(el('div', { contenteditable: 'true' }, 'Not yet sent'), 560);
  const code = at(el('div', { 'data-jester-secret-area': '' }, '123456'), 600);
  body.append(component, frame, bank, tiny, box, code);
  assert.deepEqual(refs.stand({ before: true }).page.split('\n'), ['Payment declined', 'Undelivered', '[a frame from bank.test that can’t be read]', '[verification code, typed by Jester]']);
  // The facts are of the same documents: words in either are on the page, and a press in one that can't be read says so.
  inner.append(el('p', {}, 'Running late'));
  const { shown, more } = refs.stand({ text: 'Running late' });
  assert.deepEqual([shown, more], [true, true]);
  doc.elementsFromPoint = () => [bank];
  const { ref } = refs.about({ x: 100, y: 400 }, 'click');
  refs.stand({ ref, before: true });
  assert.equal(refs.stand({ ref }).unread, 'frame');
});

test('a button that only opened a box to write in is told from one that sent something', () => {
  // 2026-12-24: "Post" was asked about, or stayed unsure and kept the next post back.
  const pressed = ({ name = 'Post', after, had = [], form = [] }) => {
    const { refs, body, el } = browserWithRefs();
    const button = at(el('button', { type: 'submit' }, name), 10);
    const holder = at(el('form'), 0);
    holder.elements = [button, ...form.map(([tag, attributes]) => el(tag, attributes))];
    holder.append(button);
    body.append(holder, ...had.map((attributes) => at(el('textarea', attributes), 60)));
    const ref = new RegExp(`button "${name}" \\[(ref_\\d+)\\]`).exec(refs.read({}).text)[1];
    refs.stand({ ref, before: true });
    after({ body, el, button, holder });
    const { opener, writes } = refs.stand({ ref });
    return [opener, [...writes]];
  };
  const box = (el, label = 'What is happening?') => at(el('textarea', { 'aria-label': label }), 100);
  assert.deepEqual(pressed({ after: ({ body, el }) => body.append(box(el)) }), [true, ['What is happening?']]);
  const inDialog = ({ body, el, button }) => { const dialog = at(el('div', { role: 'dialog' }), 90, 200); dialog.append(box(el)); button.remove(); body.append(dialog); };
  assert.equal(pressed({ after: inDialog })[0], true, 'its button gone, and the box in a dialog that came up');
  assert.equal(pressed({ after: ({ el, button, body }) => { button.remove(); body.append(box(el)); } })[0], false, 'the button gone and a box somewhere: for the look to say');
  assert.equal(pressed({ had: [{ 'aria-label': 'Message' }], after: ({ body, el }) => { body.querySelectorAll('textarea')[0].remove(); body.append(box(el, 'Message')); } })[0], false, 'a chat’s box drawn anew: what was in the old one went');
  assert.equal(pressed({ name: 'Submit', form: [['input', { type: 'radio' }]], after: ({ body, el }) => body.append(box(el, 'Tell us more')) })[0], false, 'a rating handed in');
  assert.deepEqual(pressed({ after: ({ body, el }) => body.append(at(el('input', { type: 'email', 'aria-label': 'Get our news' }), 100)) }), [false, []]);
  assert.equal(pressed({ after: ({ body, el }) => body.append(at(el('input', { type: 'text', 'aria-label': 'Enter the code we sent' }), 100)) })[0], false, 'a code is a step to come');
});

test('a box for the bank’s code is a step to come; one for a promo code isn’t', () => {
  const opened = (attributes) => {
    const { body, el, after } = letter();
    body.append(at(el('input', { type: 'text', ...attributes }), 400));
    return after().code;
  };
  assert.equal(opened({ 'aria-label': 'Enter the code we sent' }), true);
  assert.equal(opened({ 'aria-label': 'Digits', autocomplete: 'one-time-code' }), true);
  assert.equal(opened({ 'aria-label': 'Promo code' }), false);
});

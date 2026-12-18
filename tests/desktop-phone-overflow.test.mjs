// The phone audit (2026-12-17). The user, sending an email by voice: the Send button "was so long it overflowed and covered
// everything". A model-written answer (up to 80 characters) sat on a `white-space: nowrap` button of a fixed height whose
// flex basis was 0 (`.ok-options .act { flex: 1 1 0 }`), so it squeezed to about 56 px and its words ran over the screen.
//
// These read the stylesheets (nothing here renders: the real layout was checked in headless Chromium, see the report),
// and pin what keeps that whole class of bug away: a button's words wrap and its size is a floor, never a fixed height or
// a zero basis; whatever words came from somewhere else break where their box ends; and everything to tap is 44 px.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const read = (name) => readFile(new URL(`../desktop/src/home/${name}`, import.meta.url), 'utf8');

/** Commas between selectors, not those inside :not(…) and :is(…). */
function splitSelectors(list) {
  const parts = [''];
  let depth = 0;
  for (const char of list) {
    depth += char === '(' ? 1 : char === ')' ? -1 : 0;
    if (char === ',' && depth === 0) parts.push('');
    else parts[parts.length - 1] += char;
  }
  return parts.map((part) => part.replace(/\s+/g, ' ').trim()).filter(Boolean);
}

/** A stylesheet as its style rules, in order: {selectors, decl: {property: value}, media}. At-rules are read through. */
function rulesOf(source) {
  const css = source.replace(/\/\*[\s\S]*?\*\//g, '');
  const out = [];
  const walk = (text, media) => {
    let i = 0;
    while (i < text.length) {
      const open = text.indexOf('{', i);
      if (open < 0) break;
      const head = text.slice(i, open).trim();
      let depth = 1;
      let j = open + 1;
      while (j < text.length && depth) {
        depth += text[j] === '{' ? 1 : text[j] === '}' ? -1 : 0;
        j++;
      }
      const body = text.slice(open + 1, j - 1);
      if (head.startsWith('@')) {
        if (/^@media/.test(head)) walk(body, head);
      } else if (!/^(from|to|\d+%)/.test(head)) {
        const decl = {};
        for (const part of body.split(';')) {
          const colon = part.indexOf(':');
          if (colon > 0) decl[part.slice(0, colon).trim()] = part.slice(colon + 1).trim();
        }
        out.push({ selectors: splitSelectors(head), decl, media });
      }
      i = j;
    }
  };
  walk(css, '');
  return out;
}

/** What a property comes to for exactly this selector (the last rule to say), outside any media query. */
function declared(rules, selector, property) {
  let value;
  for (const rule of rules) if (!rule.media && rule.selectors.includes(selector) && property in rule.decl) value = rule.decl[property];
  return value;
}

const px = (value) => Number.parseFloat(String(value));

test('every card button wraps its words and is a floor of a size, never a fixed height (home.css)', async () => {
  const home = rulesOf(await read('home.css'));
  const act = '.card .act';
  assert.equal(declared(home, act, 'white-space'), 'normal', 'the exact bug: a nowrap button runs its words over the screen');
  assert.equal(declared(home, act, 'overflow-wrap'), 'anywhere', 'an address with no break in it still breaks');
  assert.equal(declared(home, act, 'max-width'), '100%', 'never wider than what holds it');
  assert.equal(declared(home, act, 'height'), undefined, 'a height is a floor (min-height), or a wrapped label is cut off');
  assert.ok(px(declared(home, act, 'min-height')) >= 30);
  assert.equal(declared(home, '.card .act.worded', 'height'), undefined);
  assert.equal(declared(home, '.card.compact .act', 'height'), undefined, 'the shelf’s one-line button: a floor too');
  assert.equal(declared(home, '.card .acts', 'flex-wrap'), 'wrap', 'three answers on a narrow card go to a second line');
  assert.equal(declared(home, '.card .acts', 'max-width'), '100%');
});

test('a question’s answers wrap and share lines, on the Mac’s lines and on the phone', async () => {
  const home = rulesOf(await read('home.css'));
  const phone = rulesOf(await read('phone.css'));
  assert.equal(declared(home, '.ok-options', 'flex-wrap'), 'wrap');
  assert.ok(declared(home, '.ok-options', 'gap'), 'the Mac’s lines had answers standing against each other');
  assert.equal(declared(phone, 'html.phone .ok-options', 'flex-wrap'), 'wrap');
  // flex: 1 1 0 was the bug: every answer the same sliver, however long its words.
  const basis = declared(phone, 'html.phone .ok-options .act', 'flex');
  assert.equal(basis, '1 1 auto');
  assert.doesNotMatch(basis, /\b0(px)?$/, 'a zero basis squeezes a long answer to a sliver');
  // In the row the answers take the card's whole width, under the icon and the words.
  assert.equal(declared(phone, 'html.phone .card-row > .card > .words > .ok-options', 'margin-left'), '-42px');
});

test('on the phone every button on a card is 44 px or more, by floor, wherever the card is', async () => {
  const phone = rulesOf(await read('phone.css'));
  const act = 'html.phone .card .act';
  assert.ok(px(declared(phone, act, 'min-height')) >= 44, 'Chats and Tasks had 30 px ones');
  assert.ok(px(declared(phone, act, 'min-width')) >= 44);
  assert.equal(declared(phone, act, 'height'), undefined, 'the row had `height: 44px`: a wrapped answer was cut off by it');
  assert.equal(declared(phone, 'html.phone .card-row .card .act', 'height'), undefined);
  // …and the row's worded and "go" buttons only change their sides' padding.
  for (const selector of ['html.phone .card .act.worded', 'html.phone .card .act.go']) {
    assert.match(declared(phone, selector, 'padding-inline') || '', /px/, selector);
    assert.equal(declared(phone, selector, 'padding'), undefined, `${selector} keeps the up-and-down room a wrapped answer needs`);
  }
  assert.ok(px(declared(phone, 'html.phone .toast-button', 'min-height')) >= 44, 'a note’s button');
  assert.equal(declared(phone, 'html.phone .toast-button', 'overflow-wrap'), 'anywhere');
  assert.equal(declared(phone, 'html.phone .toast-buttons', 'flex-wrap'), 'wrap');
});

test('no button’s label is ever nowrap, and none has a zero flex basis or a fixed height: the exact bug, never again', async () => {
  const buttons = /\.act\b|\.ok-option|\.toast-button|\.banner button|\.worded|\.mail-steps|\.briefing-card|\.offer-card/;
  for (const file of ['home.css', 'phone.css']) {
    for (const { selectors, decl, media } of rulesOf(await read(file))) {
      // A button, not what's drawn in it (its icon's size is fixed, its words are not).
      const mine = selectors.filter((selector) => buttons.test(selector) && !/\.icon-svg|::(before|after)/.test(selector));
      if (!mine.length) continue;
      const where = `${file}${media ? ` ${media}` : ''}: ${mine.join(', ')}`;
      assert.notEqual(decl['white-space'], 'nowrap', `${where}: a label that can't wrap runs over the screen`);
      assert.doesNotMatch(decl.flex || '', /^\d+(\.\d+)? \d+(\.\d+)? 0(px|%)?$/, `${where}: a zero flex basis squeezes a long label to a sliver`);
      // A fixed height on a button that holds words, unless it's the 26px shelf's or an icon-only one, cuts a wrapped label.
      if ('height' in decl && !/compact|\.tick|\.glyph|\.card-close|\.media-button|\.send/.test(where)) assert.fail(`${where}: height is a floor (min-height), not a fixed size`);
    }
  }
});

test('words that came from somewhere (a model, an email, a web page) break where their box ends', async () => {
  const home = rulesOf(await read('home.css'));
  const phone = rulesOf(await read('phone.css'));
  // Everything in a card: title, detail, facts, the mail's "Reply to …", a step's result, an error. (.card .title already did.)
  assert.equal(declared(home, '.card .words', 'overflow-wrap'), 'anywhere');
  assert.equal(declared(home, '.card .title', 'overflow-wrap'), 'anywhere');
  assert.equal(declared(home, '.mail-reply-text', 'overflow-wrap'), 'anywhere');
  assert.equal(declared(home, '.banner span', 'overflow-wrap'), 'anywhere');
  assert.equal(declared(phone, 'html.phone .toast-words span', 'overflow-wrap'), 'anywhere');
  assert.equal(declared(phone, 'html.phone .toast-words strong', 'overflow-wrap'), 'anywhere');
  // Settings: a row's words, its notes and errors, a path or an address a value says.
  assert.equal(declared(home, '.row', 'overflow-wrap'), 'anywhere');
  assert.equal(declared(home, '.permission', 'overflow-wrap'), 'anywhere');
  assert.equal(declared(home, '.page small', 'overflow-wrap'), 'anywhere');
  assert.equal(declared(home, '.value', 'overflow-wrap'), 'anywhere');
  assert.notEqual(declared(home, '.value', 'white-space'), 'nowrap', 'a long path ran off the row');
  assert.equal(declared(home, '#phone-topic', 'overflow-wrap'), 'anywhere');
  assert.notEqual(declared(home, '#phone-topic', 'white-space'), 'nowrap');
  assert.equal(declared(home, '.index .label', 'min-width'), 'min-content', 'Settings’ list gives way on its right (…), not in its words');
});

test('what’s drawn small is hit at 44 px: a pseudo-element reaches out, so nothing grows', async () => {
  const phone = rulesOf(await read('phone.css'));
  const reaches = (selector, whole = true) => {
    const inset = declared(phone, selector, 'inset');
    assert.ok(inset, `${selector} has a hit area`);
    if (whole) {
      assert.equal(declared(phone, selector, 'content'), "''");
      assert.equal(declared(phone, selector, 'position'), 'absolute');
    }
    return inset;
  };
  // 26/30 px ticks (their border's 1.6 px is not in the ::after's box: it reaches 11 and 9 px to make 44 outside it).
  assert.ok(px(reaches('html.phone .card .tick::after')) <= -10);
  assert.ok(px(reaches('html.phone .card-row > .card > .tick::after', false)) <= -8, 'the row’s are 30 px');
  assert.equal(declared(phone, 'html.phone .card .tick', 'position'), 'relative');
  assert.ok(reaches('html.phone .send::after'));
  assert.equal(declared(phone, 'html.phone .send', 'position'), 'relative');
  assert.ok(reaches('html.phone summary:not(.row)::after'), 'a disclosure’s one line; Connections’ summaries are rows already, and a hit area out of those would cover the button under them');
  assert.ok(reaches('html.phone #main .banner button::after'));
  assert.ok(reaches('html.phone .top:not(.main-top) .icon::after'), 'a screen’s back arrow: 36 px to look at');
  assert.ok(reaches('html.phone .others-see::after'));
  assert.ok(reaches('html.phone .page a:not(.button)::after'));
  assert.ok(reaches('html.phone .row > input[type=\'checkbox\']::before'), 'a switch is 40×24 and its ::after is its knob: the hit area is ::before');
  // …the banner stays a slim line: its button looks 32 px, a floor not a fixed height.
  assert.equal(declared(phone, 'html.phone #main .banner button', 'min-height'), '32px');
  assert.equal(declared(phone, 'html.phone #main .banner button', 'height'), undefined);
  // The volume slider and the rest of Settings.
  assert.equal(declared(phone, 'html.phone .media-volume input[type=\'range\']', 'height'), '44px');
  assert.equal(declared(phone, 'html.phone .media-volume', 'min-height'), '44px');
  assert.equal(declared(phone, 'html.phone input[type=\'range\']', 'height'), '44px');
  assert.equal(declared(phone, 'html.phone .row > input[type=\'time\']', 'height'), '44px');
  assert.equal(declared(phone, 'html.phone .use', 'min-height'), '44px');
  assert.equal(declared(phone, 'html.phone .chip', 'min-height'), '44px');
  assert.equal(declared(phone, 'html.phone a.button', 'min-height'), '44px');
});

test('Settings at a phone’s width: buttons and fields are 44 px, wrap their words, and never run past the row', async () => {
  const phone = rulesOf(await read('phone.css'));
  const rule = phone.find((one) => one.selectors.includes('html.phone .page button:not(.icon)'));
  assert.ok(rule, 'Settings’ buttons have a phone rule');
  assert.equal(rule.decl['min-height'], '44px');
  assert.equal(rule.decl['white-space'], 'normal', 'a long label wraps');
  assert.equal(rule.decl['overflow-wrap'], 'anywhere');
  assert.equal(rule.decl.height, undefined);
  const fields = phone.find((one) => one.selectors.some((selector) => /^html\.phone select$/.test(selector)) && 'min-height' in one.decl);
  assert.equal(fields.decl['min-height'], '44px');
  // A percentage max-width can't cap a box as wide as its own content: the select keeps home.css's 230 px.
  assert.equal(declared(phone, 'html.phone select', 'max-width'), undefined);
  assert.equal(declared(phone, 'html.phone .page .controls', 'flex-wrap'), 'wrap');
  assert.equal(declared(phone, 'html.phone select', 'min-width'), '96px', 'a menu not filled yet is no sliver');
});

test('Settings’ model and gesture controls wrap on a narrow window (home.css, max-width 560px)', async () => {
  const home = rulesOf(await read('home.css'));
  const narrow = home.find((rule) => /max-width: 560px/.test(rule.media) && rule.selectors.includes('.row.model .controls'));
  assert.ok(narrow, 'a rule for the model row');
  assert.equal(narrow.decl['flex-wrap'], 'wrap');
  assert.equal(narrow.decl['max-width'], '100%');
});

test('the keyboard up: a field in a card has the whole screen, and the sign-in bar sits over the keys', async () => {
  const phone = rulesOf(await read('phone.css'));
  const hide = phone.find((rule) => rule.selectors.some((selector) => selector.startsWith('html.phone.keyboard #main:has(') && selector.endsWith('.bottom > :is(.orb-dock, .type, .dock-edge)')));
  assert.ok(hide, 'the orb and the box to type in give way while a card’s field is focused');
  assert.equal(hide.decl.display, 'none');
  assert.match(hide.selectors[0], /\.live :is\(input, textarea, select, \[contenteditable='true'\]\):focus/, 'only a field in the reply or its cards; the box to type in keeps its place');
  const unlock = phone.find((rule) => rule.selectors.some((selector) => selector.startsWith('html.phone.keyboard #card-row > .card:has(')));
  assert.ok(unlock, 'the focused card is not a scroll box of its own');
  assert.equal(unlock.decl['max-height'], 'none');
  assert.equal(unlock.decl['overflow-y'], 'visible');
  const landing = declared(phone, 'html.phone.keyboard .jester-landing:not(.jester-hear)', 'inset');
  assert.match(landing, /var\(--vv-height/, 'over the keyboard by where the screen ends, not under it');
});

test('every rule in phone.css is still html.phone’s, and it still comes after home.css', async () => {
  for (const { selectors, media } of rulesOf(await read('phone.css'))) for (const selector of selectors) assert.match(selector, /^html\.phone\b/, `${media} ${selector}`);
  const html = await read('home.html');
  assert.ok(html.indexOf('href="home.css"') < html.indexOf('href="phone.css"'));
});

test('an ok card has room for its answers in the row, and a chat’s cards run the width of the Chats screen', async () => {
  const phone = rulesOf(await read('phone.css'));
  assert.match(declared(phone, 'html.phone .card-row > .card[data-kind=\'ok\']', 'max-height'), /56vh/);
  assert.equal(declared(phone, 'html.phone #chat-lines .line.carded', 'max-width'), '100%');
  assert.equal(declared(phone, 'html.phone #chat-lines .line.carded .card', 'width'), '100%');
});

test('a Settings status keeps its own width: "Off" is never split into "Of" over "f", and only a long value wraps', async () => {
  // 2026-12-17 review: with `overflow-wrap: anywhere` on the row and a shrinkable `.value` beside a long hint, the Mac
  // window's default 600 px width squeezed "Off" to 12 px and "Not linked" to 32 px, each broken mid-word. Measured in
  // headless Chromium: 12x41 and 32x61 before, 20x20 and 65x20 with `flex: none`, a long path wrapping inside the row.
  const home = rulesOf(await read('home.css'));
  assert.equal(declared(home, '.value', 'flex'), 'none', 'not shrunk by a long hint beside it');
  assert.equal(declared(home, '.value', 'max-width'), '60%', 'a long path is capped, and wraps');
  assert.equal(declared(home, '.value', 'overflow-wrap'), 'anywhere');
  assert.equal(declared(home, '.value', 'text-align'), 'right');
  assert.notEqual(declared(home, '.value', 'white-space'), 'nowrap', 'a long one must be able to wrap');
});

test('the email box on a short phone: Send and Cancel share a row, so the fields have room above them', async () => {
  const compose = rulesOf(await read('compose.css'));
  const short = compose.filter((rule) => /max-height: 640px/.test(rule.media));
  const acts = short.find((rule) => rule.selectors.includes('html.phone .cb-acts'));
  assert.equal(acts?.decl['flex-direction'], 'row-reverse');
  assert.equal(short.find((rule) => rule.selectors.includes('html.phone .cb-send'))?.decl['min-height'], '46px', 'still a thumb-sized Send');
  assert.equal(short.find((rule) => rule.selectors.includes('html.phone .cb-cancel'))?.decl['min-width'], '88px', 'and a Cancel that never shrinks past its word');
});

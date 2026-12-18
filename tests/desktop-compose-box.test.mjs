// The email box (2026-12-17): an email Jester means to send, drawn as a compose sheet the user can change before it
// goes (desktop/src/home/compose-box.js, cards.js, phone.js, chats.js). The pure parts (chips, addresses, what to send,
// what the box says in each state) are tested with no page; the box itself, with a page made by hand that keeps
// focus, events and values as a browser does.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  ADDRESS, BLIND_WORDS, LIMITS, SAVE_MS, captureFocus, chipsFromText, cleanView, composeBox, diffDraft, draftOf, errorWords, fileSize,
  foldedState, forgetCompose, isEditing, isValidAddress, keptAttachments, mergeAddresses, modeLabel, normaliseAddress, peekCompose,
  removedByServer, restoreFocus, savablePatch, sendCheck, stateOf, subjectHint, summaryLine, takeCompose, tickCompose, undoLeft, update,
  whoLine
} from '../desktop/src/home/compose-box.js';
import { cardElement, composeOfOffer, hasCompose, okView, tookAsking, tookCompose, tookOffers } from '../desktop/src/home/cards.js';
import { askingToast, caretBox, rowOf } from '../desktop/src/home/phone.js';
import { composeOf } from '../desktop/src/main/compose.js';
import { lineElement } from '../desktop/src/home/chats.js';

// ——— A page made by hand: focus, events, values and classes as a browser has them ———

function dom({ classes = [] } = {}) {
  const document = { activeElement: null, roots: [] };
  class El {
    constructor(tag) {
      this.tag = tag;
      this.nodeName = tag.toUpperCase();
      this.children = [];
      this.parentNode = null;
      this.attributes = {};
      this.dataset = {};
      this.listeners = {};
      this.style = {};
      this._class = '';
      this._text = '';
      this.hidden = false;
      this.disabled = false;
      this.readOnly = false;
      this.value = '';
      this.scrollHeight = 0;
      this.selectionStart = 0;
      this.selectionEnd = 0;
      this.ownerDocument = document;
      const owner = this;
      this.classList = {
        add: (...names) => owner._setClasses([...owner._classes(), ...names]),
        remove: (...names) => owner._setClasses(owner._classes().filter((one) => !names.includes(one))),
        contains: (name) => owner._classes().includes(name),
        toggle: (name, force) => {
          const on = force ?? !owner._classes().includes(name);
          owner._setClasses(on ? [...owner._classes(), name] : owner._classes().filter((one) => one !== name));
          return on;
        }
      };
    }
    _classes() { return this._class.split(/\s+/).filter(Boolean); }
    _setClasses(list) { this._class = [...new Set(list)].join(' '); }
    get className() { return this._class; }
    set className(value) { this._class = String(value); }
    get textContent() { return this._text + this.children.map((one) => (typeof one === 'object' ? one.textContent : String(one))).join(''); }
    set textContent(value) { this._text = String(value); this.children.forEach((one) => { if (typeof one === 'object') one.parentNode = null; }); this.children = []; }
    get childElementCount() { return this.children.filter((one) => typeof one === 'object').length; }
    get firstChild() { return this.children[0] ?? null; }
    get parentElement() { return this.parentNode; }
    append(...nodes) { for (const one of nodes) { if (typeof one === 'object') { one.parentNode?._drop(one); one.parentNode = this; } this.children.push(one); } }
    prepend(...nodes) {
      for (const one of nodes) if (typeof one === 'object') { one.parentNode?._drop(one); one.parentNode = this; }
      this.children.unshift(...nodes);
    }
    _drop(node) { this.children = this.children.filter((one) => one !== node); }
    replaceChildren(...nodes) {
      const old = this.children.filter((one) => typeof one === 'object');
      for (const one of old) {
        one.parentNode = null;
        // A focused field taken out of the page loses the keyboard without a word, as in a browser.
        if (one.contains(document.activeElement)) document.activeElement = document.body;
      }
      this.children = [];
      this.append(...nodes);
    }
    remove() { this.parentNode?._drop(this); this.parentNode = null; }
    contains(node) { for (let one = node; one; one = one.parentNode) if (one === this) return true; return false; }
    setAttribute(name, value) { this.attributes[name] = String(value); if (name === 'class') this._class = String(value); }
    getAttribute(name) { return this.attributes[name] ?? null; }
    removeAttribute(name) { delete this.attributes[name]; }
    addEventListener(type, fn) { (this.listeners[type] ||= []).push(fn); }
    dispatchEvent(event) {
      event.target ||= this;
      for (let one = this; one; one = event.bubbles ? one.parentNode : null) {
        for (const fn of one.listeners[event.type] || []) fn(event);
        if (!event.bubbles) break;
      }
      return true;
    }
    focus() {
      if (document.activeElement === this) return;
      const before = document.activeElement;
      if (before && before !== document.body) before.blur();
      document.activeElement = this;
      this.dispatchEvent({ type: 'focus' });
      this.dispatchEvent({ type: 'focusin', bubbles: true });
    }
    blur() {
      if (document.activeElement !== this) return;
      document.activeElement = document.body;
      this.dispatchEvent({ type: 'blur' });
      this.dispatchEvent({ type: 'focusout', bubbles: true });
    }
    setSelectionRange(start, end) { this.selectionStart = start; this.selectionEnd = end; }
    matches(selector) {
      return selector.split(',').some((part) => {
        // Only what the page asks: a tag and classes ('input', '.card', 'textarea.mail-reply-edit'); nothing else matches.
        const found = part.trim().match(/^([a-z]*)((?:\.[\w-]+)*)$/);
        if (!found) return false;
        const [, tag, classes] = found;
        return (!tag || tag === this.tag) && classes.split('.').filter(Boolean).every((name) => this._classes().includes(name));
      });
    }
    closest(selector) { for (let one = this; one; one = one.parentNode) if (one.matches?.(selector)) return one; return null; }
    querySelectorAll(selector) { return all(this).filter((one) => one !== this && one.matches(selector)); }
    querySelector(selector) { return this.querySelectorAll(selector)[0] ?? null; }
    set innerHTML(_) { assert.fail('what came over the wire stays text'); }
  }
  const all = (node) => [node, ...node.children.filter((one) => typeof one === 'object').flatMap(all)];
  document.createElement = (tag) => new El(tag);
  document.createElementNS = (_ns, tag) => new El(tag);
  document.documentElement = new El('html');
  for (const name of classes) document.documentElement.classList.add(name);
  document.body = new El('body');
  document.activeElement = document.body;
  document.querySelectorAll = (selector) => document.roots.flatMap(all).filter((one) => one.matches(selector));
  document.querySelector = (selector) => document.querySelectorAll(selector)[0] ?? null;
  document.El = El;
  return document;
}
const nodes = (root) => (typeof root === 'object' ? [root, ...root.children.flatMap(nodes)] : []);
const named = (root, name) => nodes(root).find((one) => one.matches?.(`.${name}`));
const text = (node) => (typeof node === 'object' ? node.textContent : String(node));
const type = (node, value) => { node.value = value; node.dispatchEvent({ type: 'input' }); };
const click = (node) => node.dispatchEvent({ type: 'click', bubbles: true });
const tick = () => new Promise((resolve) => setImmediate(resolve));

function world(t, { classes = [], sendMessage = async () => ({ ok: true }) } = {}) {
  const before = { document: globalThis.document, chrome: globalThis.chrome, jesterPhone: globalThis.jesterPhone };
  const document = dom({ classes });
  globalThis.document = document;
  globalThis.chrome = { runtime: { sendMessage } };
  globalThis.jesterPhone = undefined;
  t.after(() => {
    globalThis.document = before.document;
    globalThis.chrome = before.chrome;
    globalThis.jesterPhone = before.jesterPhone;
  });
  return document;
}

let serial = 0;
/** A view as main sends it, with an id of its own so tests don't share a draft. */
const view = (more = {}) => ({
  id: `c${(serial += 1)}`,
  source: 'ask',
  rev: 1,
  mode: 'new',
  from: { email: 'krish@school.edu', label: 'School' },
  to: ['sam@example.com'],
  cc: [],
  bcc: [],
  subject: 'Lunch',
  subjectEditable: true,
  body: 'Hi Sam,\n\nLunch Friday?\n\nKrish',
  attachments: [],
  edited: false,
  status: 'open',
  ...more
});

/** A transport that records what it's asked and answers as main would (`replies` by op). */
function transport(replies = {}) {
  const calls = [];
  const answer = (op) => async (...args) => {
    calls.push({ op, args });
    const reply = replies[op];
    return typeof reply === 'function' ? reply(...args) : reply ?? { ok: true };
  };
  return { calls, edit: answer('edit'), send: answer('send'), cancel: answer('cancel'), undo: answer('undo') };
}

// ——— Addresses and chips ———

test('an address as main takes it: the contract’s rule, and Sam <sam@x.edu> is sam@x.edu', () => {
  assert.equal(ADDRESS.test('sam@x.edu'), true);
  assert.equal(normaliseAddress('Sam <sam@x.edu>'), 'sam@x.edu');
  assert.equal(normaliseAddress('"Lee, Sam" <sam@x.edu>'), 'sam@x.edu');
  assert.equal(normaliseAddress('<sam@x.edu>'), 'sam@x.edu');
  assert.equal(normaliseAddress('mailto:sam@x.edu'), 'sam@x.edu');
  assert.equal(normaliseAddress('  sam@x.edu,  '), 'sam@x.edu');
  for (const good of ['a@b.co', 'first.last+tag@sub.example.org']) assert.equal(isValidAddress(good), true, good);
  for (const bad of ['', 'sam', 'sam@x', 'sam@@x.edu', 'sam @x.edu', 'sam@x.', '<sam@x.edu>', 'a@b.c,d@e.fg', `${'a'.repeat(250)}@x.edu`]) assert.equal(isValidAddress(bad), false, bad);
});

test('chips from what’s typed: comma, semicolon, new line, and a space once it’s a whole address; the rest stays', () => {
  assert.deepEqual(chipsFromText('sam@x.edu, lee@y.org'), { chips: ['sam@x.edu'], rest: 'lee@y.org' });
  assert.deepEqual(chipsFromText('sam@x.edu, lee@y.org', { final: true }), { chips: ['sam@x.edu', 'lee@y.org'], rest: '' });
  assert.deepEqual(chipsFromText('a@b.co c@d.co e@f.co'), { chips: ['a@b.co', 'c@d.co'], rest: 'e@f.co' });
  assert.deepEqual(chipsFromText('a@b.co;c@d.co\nx@y.zz', { final: true }).chips, ['a@b.co', 'c@d.co', 'x@y.zz']);
  // A name being typed isn't an address yet: the space is part of it.
  assert.deepEqual(chipsFromText('Sam '), { chips: [], rest: 'Sam ' });
  assert.deepEqual(chipsFromText('Sam Smith <sam@x.edu> lee@y.org', { final: true }).chips, ['sam@x.edu', 'lee@y.org']);
  assert.deepEqual(chipsFromText('"Lee, Sam" <sam@x.edu>, b@c.de', { final: true }).chips, ['sam@x.edu', 'b@c.de'], 'a comma inside quotes or brackets is no end');
  assert.deepEqual(chipsFromText('nonsense,'), { chips: ['nonsense'], rest: '' }, 'a wrong one is still a chip, to be shown wrong');
  assert.deepEqual(chipsFromText('   ', { final: true }), { chips: [], rest: '' });
});

test('addresses merge once each, in any case, and at most 50', () => {
  assert.deepEqual(mergeAddresses(['Sam@x.edu'], ['sam@x.edu', 'lee@y.org', '']), ['Sam@x.edu', 'lee@y.org']);
  const many = Array.from({ length: 80 }, (_, i) => `u${i}@x.edu`);
  assert.equal(mergeAddresses([], many).length, LIMITS.addresses);
});

// ——— The view, and what changed from it ———

test('a view is made safe to draw: kinds, limits, no markup, nothing without an id', () => {
  assert.equal(cleanView(null), null);
  assert.equal(cleanView({ to: [] }), null);
  const clean = cleanView({ id: 7, source: 'weird', mode: 'weird', rev: '3', to: ['a@b.co', '', 5], cc: 'no', subject: 'x'.repeat(500), body: 12, status: 'weird', attachments: [{ i: 0, name: '  a   b  ' }, { i: 'x' }, null, { i: 2, name: 'c.pdf', size: 10 }], undoUntil: 'soon', from: { email: 'k@s.edu' }, quoted: { from: 'A', subject: 'B', snippet: 'C' } });
  assert.deepEqual({ id: clean.id, source: clean.source, mode: clean.mode, rev: clean.rev, to: clean.to, cc: clean.cc, body: clean.body, status: clean.status, undoUntil: clean.undoUntil }, { id: '7', source: 'ask', mode: 'new', rev: 3, to: ['a@b.co', '5'], cc: [], body: '12', status: 'open', undoUntil: 0 });
  assert.equal(clean.subject.length, LIMITS.subject);
  assert.deepEqual(clean.attachments, [{ i: 0, name: 'a b' }, { i: 2, name: 'c.pdf', size: 10 }]);
  assert.deepEqual(clean.from, { email: 'k@s.edu', label: '' });
  assert.equal(clean.subjectEditable, false, 'only where main says so');
});

test('what changed: only what differs, so an email they don’t touch goes as Jester wrote it', () => {
  const v = cleanView(view({ cc: ['d@x.edu'], attachments: [{ i: 0, name: 'a.pdf' }, { i: 1, name: 'b.pdf' }] }));
  const same = { to: [...v.to], cc: [...v.cc], bcc: [], subject: v.subject, body: v.body };
  assert.deepEqual(diffDraft(same, v), {});
  assert.deepEqual(diffDraft({ ...same, body: 'new' }, v), { body: 'new' });
  assert.deepEqual(diffDraft({ ...same, to: ['sam@example.com', 'lee@y.org'], bcc: ['b@x.edu'] }, v), { to: ['sam@example.com', 'lee@y.org'], bcc: ['b@x.edu'] });
  assert.deepEqual(diffDraft({ ...same, subject: 'Changed' }, v), { subject: 'Changed' });
  // A reply's subject can't be changed: never in the patch.
  const reply = cleanView(view({ mode: 'reply', subjectEditable: false }));
  assert.deepEqual(diffDraft({ to: [...reply.to], cc: [], bcc: [], subject: 'Changed', body: reply.body }, reply), {});
  assert.deepEqual(diffDraft(same, v, [1]), { removeAttachments: [1] });
  assert.deepEqual(diffDraft(same, v, []), {});
});

test('attachments removed: main’s view lists what’s left, so a gap is a removal, and the patch carries the whole set', () => {
  const left = cleanView(view({ attachments: [{ i: 0, name: 'a' }, { i: 3, name: 'd' }] }));
  assert.deepEqual(removedByServer(left), [1, 2]);
  assert.deepEqual(removedByServer(left, [0, 1, 2, 3, 4]), [1, 2, 4], 'one off the end is known from having seen it');
  assert.deepEqual(removedByServer(cleanView(view({ attachments: [{ i: 0, name: 'a', removed: true }] }))), [0]);
  const same = { to: left.to, cc: [], bcc: [], subject: left.subject, body: left.body };
  assert.deepEqual(diffDraft(same, left, [3]), { removeAttachments: [1, 2, 3] }, 'replaces the whole set: what main took off stays off');
});

test('whether it can be sent, and the short reason when it can’t', () => {
  const v = cleanView(view());
  const local = { to: ['sam@example.com'], cc: [], bcc: [], subject: 's', body: 'Hello' };
  assert.deepEqual(sendCheck(local, v), { ok: true, reason: '', bad: '' });
  assert.equal(sendCheck({ ...local, to: [] }, v).reason, 'Add a recipient.');
  assert.equal(sendCheck({ ...local, to: [], cc: ['a@b.co'] }, v).ok, true, 'a Cc alone is a recipient');
  assert.deepEqual(sendCheck({ ...local, to: ['sam@example.com', 'oops'] }, v), { ok: false, reason: 'Check the address “oops”.', bad: 'oops' });
  assert.equal(sendCheck({ ...local, body: ' \n ' }, v).reason, 'Write a message first.');
  // What's still in an address box counts, as Send commits it.
  assert.equal(sendCheck({ ...local, to: [] }, v, { to: 'lee@y.org' }).ok, true);
  assert.equal(sendCheck({ ...local, to: [] }, v, { to: 'lee' }).reason, 'Check the address “lee”.');
  assert.match(sendCheck({ ...local, body: 'x'.repeat(LIMITS.body + 1) }, v).reason, /too long/);
  // H6: a body past the limit that is exactly what main's view holds is the model's own long message, which main takes
  // (edit() keeps a body it already holds, check() has no length rule): Send isn't off for it. A user's lengthening of it,
  // by one character, is refused as before, and so is shortening it to still past the limit.
  const long = 'y'.repeat(LIMITS.body + 5000);
  const model = cleanView(view({ body: long }));
  assert.equal(model.body, long);
  assert.deepEqual(sendCheck({ ...local, body: long }, model), { ok: true, reason: '', bad: '' }, 'as written by the model: sends');
  assert.match(sendCheck({ ...local, body: `${long}!` }, model).reason, /too long/);
  assert.match(sendCheck({ ...local, body: long.slice(0, -1) }, model).reason, /too long/);
  assert.equal(sendCheck({ ...local, body: long.slice(0, LIMITS.body) }, model).ok, true, 'cut back to the limit');
  assert.equal(sendCheck({ ...local, body: 'x'.repeat(LIMITS.body + 1) }, v).ok, false, 'a short view body doesn’t excuse a long one');
  // …and what the page then sends is no body at all, which main takes: the same case main's own check() has no rule against.
  assert.equal('body' in savablePatch(diffDraft({ ...local, body: long }, model)), false);
  // The two agree on exactly that case, as main really holds it (compose.js): the model's 25 000-character body is one
  // main's check() takes and the page's Send is on for; one the user lengthened is refused by both (edit() says too-long,
  // so main never holds it).
  const backend = composeOf('gmail', 'send_message', { to: ['sam@example.com'], subject: 's', body: 'z'.repeat(25000) }, {}, { id: 'cmp-h6' });
  const shown = cleanView(backend.view());
  const mine = { to: shown.to, cc: shown.cc, bcc: shown.bcc, subject: shown.subject, body: shown.body };
  assert.deepEqual([backend.check().ok, sendCheck(mine, shown).ok], [true, true]);
  assert.equal(backend.edit({ body: `${shown.body}!` }).error, 'too-long');
  assert.equal(backend.check().ok, true, 'and what it holds is still the model’s');
  assert.equal(sendCheck({ ...mine, body: `${shown.body}!` }, shown).ok, false);
  // A reply under an email keeps its old 4000.
  const offer = cleanView(view({ source: 'offer' }));
  assert.equal(sendCheck({ ...local, body: 'x'.repeat(4001) }, offer).ok, false);
  assert.equal(sendCheck({ ...local, body: 'x'.repeat(4000) }, offer).ok, true);
});

test('what the box is doing, and what it says of it', () => {
  const now = 1_000_000;
  assert.equal(stateOf(cleanView(view())), 'open');
  assert.equal(stateOf(cleanView(view()), { busy: 'sending' }), 'sending');
  assert.equal(stateOf(cleanView(view()), { busy: 'cancelling' }), 'open', 'Cancel in flight keeps the box as it is');
  assert.equal(stateOf(cleanView(view({ status: 'sent' }))), 'sent');
  assert.equal(stateOf(cleanView(view({ status: 'cancelled' }))), 'cancelled');
  assert.equal(stateOf(cleanView(view({ status: 'failed' }))), 'failed');
  assert.equal(stateOf(cleanView(view({ status: 'failed' })), { retried: true }), 'open', 'Retry: open again');
  assert.equal(stateOf(cleanView(view({ status: 'sending' })), {}, now), 'sending', 'no undo on the model’s path');
  const offer = cleanView(view({ source: 'offer', status: 'sending', undoUntil: now + 7400 }));
  assert.equal(stateOf(offer, {}, now), 'undo');
  assert.equal(undoLeft(offer, now), 8);
  assert.equal(stateOf(offer, {}, now + 7400), 'sending', 'seconds up: no Undo, and never the "Too late" error');
  assert.equal(undoLeft(offer, now + 9000), 0);
  assert.equal(foldedState(offer, 'undo'), true);
  assert.equal(foldedState(offer, 'sending'), true, 'handed over: a line, not the fields');
  assert.equal(foldedState(cleanView(view({ status: 'sending' })), 'sending'), false, 'the model’s path shows the fields read-only while it goes');
  assert.equal(foldedState(cleanView(view()), 'open'), false);
});

test('the words: heading, subject hint, who, the folded line, sizes, errors', () => {
  assert.deepEqual(['new', 'reply', 'replyAll', 'forward', 'x'].map(modeLabel), ['New email', 'Reply', 'Reply all', 'Forward', 'Email']);
  assert.equal(subjectHint(cleanView(view())), '');
  assert.equal(subjectHint(cleanView(view({ mode: 'reply', subjectEditable: false }))), 'A reply keeps its subject.');
  assert.equal(subjectHint(cleanView(view({ mode: 'forward', subjectEditable: false }))), 'A forward keeps its subject.');
  const v = cleanView(view({ to: ['a@x.co', 'b@x.co', 'c@x.co', 'd@x.co'], subject: 'Lunch' }));
  assert.equal(whoLine(v), 'a@x.co, b@x.co +2');
  assert.equal(whoLine(cleanView(view({ to: [], cc: ['c@x.co'] }))), 'c@x.co');
  assert.equal(whoLine(cleanView(view({ to: [] }))), 'no one yet');
  assert.equal(summaryLine(v, 'sent'), 'Sent to a@x.co, b@x.co +2 · Lunch');
  assert.equal(summaryLine(cleanView(view({ subject: '' })), 'cancelled'), 'Not sent');
  const offer = cleanView(view({ source: 'offer', status: 'sending', undoUntil: 5000 }));
  assert.equal(summaryLine(offer, 'undo', 1000), 'Sending to sam@example.com in 4 s · Lunch');
  assert.equal(summaryLine(offer, 'sending', 6000), 'Sending to sam@example.com… · Lunch');
  assert.deepEqual([fileSize(0), fileSize(512), fileSize(214_000), fileSize(1_536_000), fileSize(25_000_000)], ['', '512 B', '214 KB', '1.5 MB', '25 MB']);
  assert.equal(errorWords('bad-address'), 'One of the addresses isn’t valid.');
  assert.match(errorWords('too-late'), /^Too late/);
  assert.equal(errorWords('anything else'), 'That didn’t go through. Try again.');
});

// ——— The box on a page ———

test('the box draws the email as a sheet: From, chips, subject, message, and Send and Cancel under it', (t) => {
  world(t);
  const v = view({ cc: ['dean@x.edu'], attachments: [{ i: 0, name: 'menu.pdf', size: 214_000 }] });
  const box = composeBox(v, transport());
  assert.equal(text(named(box, 'cb-mode')), 'New email');
  assert.equal(text(named(box, 'cb-from')), 'FromSchool · krish@school.edu');
  assert.deepEqual(nodes(named(box, 'cb-to')).filter((n) => n.matches?.('.cb-chip-text')).map(text), ['sam@example.com']);
  assert.equal(named(box, 'cb-cc').hidden, false, 'Cc shows once it holds something');
  assert.equal(named(box, 'cb-subject-input').value, 'Lunch');
  assert.equal(named(box, 'cb-body').value, v.body);
  assert.equal(text(named(box, 'cb-file-name')), 'menu.pdf');
  assert.equal(text(named(box, 'cb-send-text')), 'Send');
  assert.equal(text(named(box, 'cb-cancel')), 'Cancel');
  assert.equal(named(box, 'cb-send').disabled, false);
  assert.equal(named(box, 'cb-why').hidden, true);
  // Without a Cc, it's a link, like Apple Mail's.
  const plain = composeBox(view(), transport());
  assert.equal(named(plain, 'cb-cc').hidden, true);
  assert.equal(named(plain, 'cb-more').hidden, false);
  click(named(plain, 'cb-more'));
  assert.equal(named(plain, 'cb-cc').hidden, false);
  assert.equal(named(plain, 'cb-more').hidden, true);
});

test('a reply’s subject isn’t a field: dimmed words, and why; the message and recipients still are', (t) => {
  world(t);
  const box = composeBox(view({ mode: 'reply', subjectEditable: false, subject: 'Re: Lab report', quoted: { from: 'Mrs. O', subject: 'Lab report', snippet: 'Can you resubmit?' } }), transport());
  assert.equal(named(box, 'cb-subject-input').hidden, true);
  assert.equal(named(box, 'cb-fixed').hidden, false);
  assert.equal(text(named(box, 'cb-fixed')), 'Re: Lab report');
  assert.equal(text(named(box, 'cb-hint')), 'A reply keeps its subject.');
  assert.equal(named(box, 'cb-subject').getAttribute('aria-disabled'), 'true');
  assert.equal(named(box, 'cb-quoted').hidden, false);
  assert.equal(text(named(box, 'cb-quoted-head')), 'Mrs. O · Lab report');
  assert.equal(named(box, 'cb-body').readOnly, false);
  // Whatever the subject input held, it never goes in a patch.
  const peek = peekCompose(box.composeId);
  assert.equal(peek.local.subject, 'Re: Lab report');
});

test('typing a comma or a space makes a chip; leaving the box makes one of the rest; a chip tapped is text again', (t) => {
  world(t);
  const box = composeBox(view(), transport());
  const input = named(box, 'cb-to').querySelector('.cb-input');
  type(input, 'lee@y.org,');
  assert.deepEqual(peekCompose(box.composeId).local.to, ['sam@example.com', 'lee@y.org']);
  assert.equal(input.value, '');
  type(input, 'bob@x.com carol');
  assert.deepEqual(peekCompose(box.composeId).local.to, ['sam@example.com', 'lee@y.org', 'bob@x.com']);
  assert.equal(input.value, 'carol', 'what’s still being typed stays in the box');
  input.focus();
  input.blur();
  assert.equal(peekCompose(box.composeId).local.to.at(-1), 'carol', 'leaving the box commits it, wrong as it is');
  assert.equal(nodes(box).filter((n) => n.matches?.('.cb-chip.is-bad')).length, 1, 'shown wrong by its chip');
  // Tap a chip: back to text, to fix.
  const chip = nodes(box).find((n) => n.matches?.('.cb-chip-text') && text(n) === 'carol');
  click(chip);
  assert.equal(input.value, 'carol');
  assert.deepEqual(peekCompose(box.composeId).local.to, ['sam@example.com', 'lee@y.org', 'bob@x.com']);
  assert.equal(globalThis.document.activeElement, input);
  // And × takes one away.
  const x = nodes(box).find((n) => n.matches?.('.cb-chip-x') && /lee@y.org/.test(n.getAttribute('aria-label')));
  click(x);
  assert.deepEqual(peekCompose(box.composeId).local.to, ['sam@example.com', 'bob@x.com']);
});

test('a pasted list becomes chips; Enter makes one; Backspace in an empty box goes back into the last', (t) => {
  const mock = t.mock.timers;
  mock.enable({ apis: ['setTimeout'] });
  world(t);
  const box = composeBox(view({ to: [] }), transport());
  const input = named(box, 'cb-to').querySelector('.cb-input');
  input.value = 'a@b.co, c@d.co, e@f.co';
  input.dispatchEvent({ type: 'paste' });
  mock.tick(1);
  assert.deepEqual(peekCompose(box.composeId).local.to, ['a@b.co', 'c@d.co', 'e@f.co']);
  type(input, 'g@h.io');
  input.dispatchEvent({ type: 'keydown', key: 'Enter', preventDefault() {} });
  assert.equal(peekCompose(box.composeId).local.to.at(-1), 'g@h.io');
  input.dispatchEvent({ type: 'keydown', key: 'Backspace', preventDefault() {} });
  assert.equal(input.value, 'g@h.io');
  assert.deepEqual(peekCompose(box.composeId).local.to, ['a@b.co', 'c@d.co', 'e@f.co']);
});

test('an address that’s wrong keeps Send off and says so; fixed, it’s on again', (t) => {
  world(t);
  const box = composeBox(view({ to: ['sam@example.com', 'not-an-address'] }), transport());
  assert.equal(named(box, 'cb-send').disabled, true);
  assert.equal(named(box, 'cb-why').hidden, false);
  assert.equal(text(named(box, 'cb-why')), 'Check the address “not-an-address”.');
  assert.equal(nodes(box).filter((n) => n.matches?.('.cb-chip.is-bad')).length, 1);
  click(nodes(box).find((n) => n.matches?.('.cb-chip-x') && /not-an-address/.test(n.getAttribute('aria-label'))));
  assert.equal(named(box, 'cb-send').disabled, false);
  assert.equal(named(box, 'cb-why').hidden, true);
  // No recipient, and an empty message.
  const empty = composeBox(view({ to: [], body: '' }), transport());
  assert.equal(text(named(empty, 'cb-why')), 'Add a recipient.');
  type(named(empty, 'cb-to').querySelector('.cb-input'), 'a@b.co,');
  assert.equal(text(named(empty, 'cb-why')), 'Write a message first.');
  type(named(empty, 'cb-body'), 'Hi');
  assert.equal(named(empty, 'cb-send').disabled, false);
});

test('their changes are saved once they pause: one edit for a burst of typing, the patch of what differs', async (t) => {
  const mock = t.mock.timers;
  mock.enable({ apis: ['setTimeout'] });
  world(t);
  const v = view();
  const tr = transport({ edit: (patch) => ({ ok: true, compose: { ...v, rev: 2, ...patch } }) });
  const box = composeBox(v, tr);
  const body = named(box, 'cb-body');
  type(body, 'Hi Sam,');
  type(body, 'Hi Sam, are you free?');
  type(named(box, 'cb-subject-input'), 'Lunch Friday?');
  assert.equal(tr.calls.length, 0, 'not at every keystroke');
  mock.tick(SAVE_MS - 1);
  assert.equal(tr.calls.length, 0);
  mock.tick(1);
  assert.equal(tr.calls.length, 1);
  assert.deepEqual(tr.calls[0].args, [{ body: 'Hi Sam, are you free?', subject: 'Lunch Friday?' }, 1], 'with the rev they last saw');
  await tick();
  assert.deepEqual(peekCompose(v.id).dirty, [], 'saved: no longer unsaved');
  assert.equal(body.value, 'Hi Sam, are you free?');
});

test('Send takes everything not yet saved, once, and puts the keyboard away', async (t) => {
  const mock = t.mock.timers;
  mock.enable({ apis: ['setTimeout'] });
  world(t);
  const v = view();
  const tr = transport({ send: (patch) => ({ ok: true, compose: { ...v, ...patch, rev: 2, status: 'sent' } }) });
  const box = composeBox(v, tr);
  const body = named(box, 'cb-body');
  body.focus();
  type(body, 'Changed my mind about the wording.');
  const to = named(box, 'cb-to').querySelector('.cb-input');
  to.value = 'lee@y.org';
  to.dispatchEvent({ type: 'input' });
  // Send, before the save has had its quarter second.
  click(named(box, 'cb-send'));
  assert.equal(globalThis.document.activeElement, globalThis.document.body, 'the keyboard went with it');
  assert.equal(named(box, 'cb-send').disabled, true);
  assert.equal(box.dataset.state, 'sending');
  await tick();
  assert.equal(tr.calls.filter((c) => c.op === 'send').length, 1);
  assert.deepEqual(tr.calls.find((c) => c.op === 'send').args, [{ to: ['sam@example.com', 'lee@y.org'], body: 'Changed my mind about the wording.' }, 1], 'the unsaved body and the unfinished address, in the one message');
  mock.tick(SAVE_MS * 4);
  await tick();
  assert.equal(tr.calls.filter((c) => c.op === 'edit').length, 0, 'the pending save never goes after it');
  assert.equal(box.dataset.state, 'sent');
  assert.equal(text(named(box, 'cb-summary-text')), 'Sent to sam@example.com, lee@y.org · Lunch');
  assert.equal(named(box, 'cb-sheet').hidden, true);
  assert.equal(named(box, 'cb-foot').hidden, true);
  // A second tap does nothing.
  click(named(box, 'cb-send'));
  await tick();
  assert.equal(tr.calls.filter((c) => c.op === 'send').length, 1);
});

test('an email they haven’t touched is sent with nothing in the patch', async (t) => {
  world(t);
  const tr = transport({ send: () => ({ ok: true }) });
  const v = view({ mode: 'reply', subjectEditable: false, subject: 'Re: x', to: ['o@x.edu'] });
  const box = composeBox(v, tr);
  click(named(box, 'cb-send'));
  await tick();
  assert.deepEqual(tr.calls[0].args, [{}, 1]);
  assert.equal(box.dataset.state, 'sending', 'taken, and on its way until main says it’s gone');
});

test('Send refused: the box is open again, with why in a few words; a wrong address is never sent', async (t) => {
  world(t);
  const tr = transport({ send: () => ({ ok: false, error: 'already-done' }) });
  const box = composeBox(view(), tr);
  click(named(box, 'cb-send'));
  await tick();
  assert.equal(box.dataset.state, 'open');
  assert.equal(text(named(box, 'cb-note')), 'That email has already been dealt with.');
  assert.equal(named(box, 'cb-note').hidden, false);
  // Nothing goes with a wrong address at all.
  const bad = transport();
  const wrong = composeBox(view({ to: ['nope'] }), bad);
  click(named(wrong, 'cb-send'));
  await tick();
  assert.equal(bad.calls.length, 0);
  // A transport that fails to answer is a failed tap, not a stuck box.
  const down = composeBox(view(), { edit: async () => ({}), send: async () => { throw new Error('offline'); }, cancel: async () => ({}), undo: async () => ({}) });
  click(named(down, 'cb-send'));
  await tick();
  assert.equal(down.dataset.state, 'open');
  assert.match(text(named(down, 'cb-note')), /didn’t go through/);
});

test('Cancel: not sent, at once, and the keyboard goes', async (t) => {
  world(t);
  const tr = transport({ cancel: () => ({ ok: true }) });
  const box = composeBox(view(), tr);
  named(box, 'cb-body').focus();
  click(named(box, 'cb-cancel'));
  assert.equal(globalThis.document.activeElement, globalThis.document.body);
  await tick();
  assert.deepEqual(tr.calls.map((c) => c.op), ['cancel']);
  assert.equal(box.dataset.state, 'cancelled');
  assert.equal(text(named(box, 'cb-summary-text')), 'Not sent · Lunch');
});

test('the draft outlives a redraw: a box made again for the same email has what they typed, even from an older view', (t) => {
  world(t);
  const v = view();
  const first = composeBox(v, transport());
  const body = named(first, 'cb-body');
  type(body, 'Typed after the card was drawn');
  const subject = named(first, 'cb-subject-input');
  type(subject, 'My subject');
  // cards.js draws again from scratch, with the view it last had (an older rev, or the same one).
  const second = composeBox({ ...v, rev: 1 }, transport());
  assert.equal(named(second, 'cb-body').value, 'Typed after the card was drawn');
  assert.equal(named(second, 'cb-subject-input').value, 'My subject');
  assert.deepEqual(peekCompose(v.id).dirty.sort(), ['body', 'subject']);
  // Even a newer view of the same email (someone else's change to the recipients) leaves what they've typed theirs.
  update(second, { ...v, rev: 2, to: ['other@x.edu'], body: 'Server’s older words', subject: 'Server subject' });
  assert.equal(named(second, 'cb-body').value, 'Typed after the card was drawn');
  assert.equal(named(second, 'cb-subject-input').value, 'My subject');
  assert.deepEqual(peekCompose(v.id).local.to, ['other@x.edu'], 'a field they haven’t touched follows main');
});

test('the keyboard comes back where it was after a redraw: the field, and the caret', (t) => {
  world(t);
  const v = view();
  const first = composeBox(v, transport());
  const body = named(first, 'cb-body');
  body.focus();
  body.value = 'Some words';
  body.setSelectionRange(4, 9);
  const held = captureFocus();
  assert.deepEqual(held, { id: v.id, field: 'body', start: 4, end: 9 });
  assert.equal(isEditing(first), true);
  // The card's children are replaced: the field loses the keyboard without a word.
  const card = globalThis.document.createElement('div');
  card.append(first);
  card.replaceChildren(composeBox(v, transport()));
  assert.equal(globalThis.document.activeElement, globalThis.document.body);
  assert.equal(restoreFocus(held), true);
  const now = globalThis.document.activeElement;
  assert.equal(now.matches('.cb-body'), true);
  assert.deepEqual([now.selectionStart, now.selectionEnd], [4, 9]);
  assert.equal(captureFocus() !== null, true);
  assert.equal(restoreFocus(null), false);
});

test('main’s echo never overwrites a field they’re in; a field they’re not in follows it; an older rev is ignored', (t) => {
  world(t);
  const v = view({ rev: 3 });
  const box = composeBox(v, transport());
  const body = named(box, 'cb-body');
  const subject = named(box, 'cb-subject-input');
  body.focus();
  type(body, 'abc');
  // An echo for what was saved before, with new subject words from elsewhere.
  update(box, { ...v, rev: 4, body: 'zzz', subject: 'Changed elsewhere' });
  assert.equal(body.value, 'abc');
  assert.equal(subject.value, 'Changed elsewhere');
  // Older: ignored whole.
  update(box, { ...v, rev: 2, subject: 'Stale', to: ['stale@x.edu'] });
  assert.equal(subject.value, 'Changed elsewhere');
  assert.deepEqual(peekCompose(v.id).local.to, ['sam@example.com']);
  // Left the field: the next view that settles it is taken.
  body.blur();
  update(box, { ...v, rev: 5, body: 'abc' });
  assert.deepEqual(peekCompose(v.id).dirty, [], 'what they typed and main now agrees with is settled');
  assert.equal(body.value, 'abc');
});

test('sent and cancelled are final: a late "open" never brings the box back', (t) => {
  world(t);
  const v = view();
  const box = composeBox(v, transport());
  update(box, { ...v, rev: 2, status: 'sent' });
  assert.equal(box.dataset.state, 'sent');
  update(box, { ...v, rev: 3, status: 'open' });
  assert.equal(box.dataset.state, 'sent');
  assert.equal(takeCompose({ ...v, rev: 4, status: 'cancelled' }), false, 'nor does it turn into the other ending');
  assert.equal(takeCompose({ id: 'nobody', status: 'open' }), false);
});

test('a reply under an email has its seconds to undo, counted down, and no Undo once they’re up', async (t) => {
  world(t);
  let now = 1_000_000;
  const v = view({ source: 'offer', mode: 'reply', subjectEditable: false, subject: 'Re: x' });
  const tr = transport({
    send: () => ({ ok: true, compose: { ...v, rev: 2, status: 'sending', undoUntil: now + 10_000 } }),
    undo: () => ({ ok: true, compose: { ...v, rev: 3, status: 'open', body: 'kept edit' } })
  });
  const box = composeBox(v, tr, { now: () => now });
  click(named(box, 'cb-send'));
  await tick();
  assert.equal(box.dataset.state, 'undo');
  assert.equal(text(named(box, 'cb-summary-text')), 'Sending to sam@example.com in 10 s · Re: x');
  assert.equal(named(box, 'cb-undo').hidden, false);
  assert.equal(named(box, 'cb-sheet').hidden, true, 'folded to a line');
  now += 3000;
  tickCompose();
  assert.equal(text(named(box, 'cb-summary-text')), 'Sending to sam@example.com in 7 s · Re: x');
  now += 7000;
  tickCompose();
  assert.equal(box.dataset.state, 'sending');
  assert.equal(named(box, 'cb-undo').hidden, true, 'hidden, not an error to tap');
  assert.equal(text(named(box, 'cb-summary-text')), 'Sending to sam@example.com… · Re: x');
  // Back in time: Undo asks, and the box is open again with their words.
  now -= 8000;
  tickCompose();
  assert.equal(box.dataset.state, 'undo');
  click(named(box, 'cb-undo'));
  await tick();
  assert.deepEqual(tr.calls.map((c) => c.op), ['send', 'undo']);
  assert.equal(box.dataset.state, 'open');
  assert.equal(named(box, 'cb-body').value, 'kept edit');
  tickCompose();
});

test('an Undo that’s too late says so; a failed send says why and Retry opens it again', async (t) => {
  world(t);
  let now = 5_000_000;
  const v = view({ source: 'offer', status: 'sending', undoUntil: now + 4000 });
  const tr = transport({ undo: () => ({ ok: false, error: 'too-late' }) });
  const box = composeBox(v, tr, { now: () => now });
  click(named(box, 'cb-undo'));
  await tick();
  assert.match(text(named(box, 'cb-note')), /^Too late/);
  update(box, { ...v, rev: 2, status: 'failed', note: 'Couldn’t send: no connection.' });
  assert.equal(box.dataset.state, 'failed');
  assert.equal(text(named(box, 'cb-note')), 'Couldn’t send: no connection.');
  assert.equal(text(named(box, 'cb-send-text')), 'Retry');
  assert.equal(named(box, 'cb-send').disabled, false);
  click(named(box, 'cb-send'));
  assert.equal(box.dataset.state, 'open', 'Retry opens it again');
  assert.equal(text(named(box, 'cb-send-text')), 'Send');
  assert.equal(tr.calls.filter((c) => c.op === 'send').length, 0, 'Retry itself sends nothing: they look it over first');
});

test('an attachment can be taken off (and nothing added): the whole set goes in the next save', async (t) => {
  const mock = t.mock.timers;
  mock.enable({ apis: ['setTimeout'] });
  world(t);
  const v = view({ mode: 'forward', subjectEditable: false, attachments: [{ i: 0, name: 'a.pdf' }, { i: 1, name: 'b.pdf', size: 2_000_000 }] });
  const tr = transport({ edit: () => ({ ok: true, compose: { ...v, rev: 2, attachments: [{ i: 0, name: 'a.pdf' }] } }) });
  const box = composeBox(v, tr);
  assert.equal(nodes(box).filter((n) => n.matches?.('.cb-file')).length, 2);
  assert.equal(nodes(box).filter((n) => n.matches?.('.cb-file-x')).length, 2, 'a × each, and no way to add');
  click(nodes(box).find((n) => n.matches?.('.cb-file-x') && /b\.pdf/.test(n.getAttribute('aria-label'))));
  assert.equal(nodes(box).filter((n) => n.matches?.('.cb-file')).length, 1);
  mock.tick(SAVE_MS);
  await tick();
  assert.deepEqual(tr.calls[0].args[0], { removeAttachments: [1] });
  assert.equal(named(box, 'cb-files').hidden, false);
  click(nodes(box).find((n) => n.matches?.('.cb-file-x')));
  assert.equal(named(box, 'cb-files').hidden, true);
  mock.tick(SAVE_MS);
  await tick();
  assert.deepEqual(tr.calls[1].args[0], { removeAttachments: [0, 1] }, 'what was taken off before stays off');
});

test('Done puts the keyboard away, and only shows while a field has it', (t) => {
  world(t);
  const box = composeBox(view(), transport());
  assert.equal(named(box, 'cb-done').hidden, true);
  const body = named(box, 'cb-body');
  body.focus();
  assert.equal(named(box, 'cb-done').hidden, false);
  click(named(box, 'cb-done'));
  assert.equal(globalThis.document.activeElement, globalThis.document.body);
});

test('a forgotten email takes its draft, its pending save and its boxes with it', (t) => {
  const mock = t.mock.timers;
  mock.enable({ apis: ['setTimeout'] });
  world(t);
  const v = view();
  const tr = transport();
  const box = composeBox(v, tr);
  type(named(box, 'cb-body'), 'unsaved');
  forgetCompose(v.id);
  mock.tick(SAVE_MS * 2);
  assert.equal(tr.calls.length, 0);
  assert.equal(peekCompose(v.id), null);
});

// ——— The card: a question waiting on their OK that's an email ———

test('a question that carries an email box shows it, with no option buttons; without, it’s the question it was', () => {
  const compose = view({ id: 'okv-1' });
  const card = { kind: 'ok', id: 'q-okv-1', question: 'Send this email to sam@example.com about “Lunch”?', options: ['Yes', 'No'], status: 'open' };
  const asked = okView(card, { current: { id: 'q-okv-1', compose }, seen: new Set(['q-okv-1']) });
  assert.equal(asked.compose, compose);
  assert.deepEqual(asked.options, [], 'its own Send and Cancel are the answer');
  assert.equal(asked.status, 'open');
  assert.equal(asked.label, 'Review and send');
  assert.equal(asked.icon, 'i-mail');
  // The same question with no email: as ever.
  const plain = okView(card, { current: { id: 'q-okv-1' }, seen: new Set(['q-okv-1']) });
  assert.equal(plain.compose, undefined);
  assert.deepEqual(plain.options, ['Yes', 'No']);
  // Asked, then over with its email still open (a spoken yes, a timeout): an answered question, not a box.
  const over = okView(card, { current: null, seen: new Set(['q-okv-1']), composed: new Map([['q-okv-1', compose]]) });
  assert.equal(over.compose, undefined);
  assert.equal(over.status, 'answered');
  // Over with how it ended, which the box knows: the box says it.
  const sent = okView(card, { current: null, seen: new Set(['q-okv-1']), composed: new Map([['q-okv-1', { ...compose, status: 'sent' }]]) });
  assert.equal(sent.compose.status, 'sent');
  assert.equal(sent.status, 'answered');
  assert.equal(sent.label, 'Sent');
  assert.equal(okView({ ...card, compose }, { current: { id: 'q-okv-1' }, seen: new Set() }).compose, compose, 'the row’s card carries it too');
});

test('the row’s card for a question carries its email, and the phone’s pill never offers a Yes for one', () => {
  const compose = view({ id: 'row-1' });
  const row = rowOf({ asking: { id: 'q9', question: 'Send this email?', options: ['Yes', 'No'], compose }, scope: 's' });
  assert.deepEqual(row.map((item) => item.key), ['ok:q9']);
  assert.equal(row[0].card.compose, compose);
  assert.equal(rowOf({ asking: { id: 'q9', question: 'Go?', options: ['Yes', 'No'] }, scope: 's' })[0].card.compose, undefined, 'only for an email');
  // The pill: Review, and nothing that sends.
  const review = askingToast({ id: 'q9', question: 'Send this email to Sam about “Lunch”?', options: ['Yes', 'No'], compose }, true);
  assert.deepEqual(review.buttons, [{ title: 'Review', do: 'review' }]);
  assert.equal(review.tap, 'review');
  // Deliberate (2026-12-17 review): generic, whatever the question says. It names who it's to, and a pill is read over
  // other screens, so it only says an email is waiting.
  assert.equal(review.title, 'Review this email', 'never the question: that names who it goes to');
  assert.equal(askingToast({ question: 'Send this email to bob@evil.example about “Passwords”?', options: [], compose }, true).title, 'Review this email');
  assert.equal(askingToast({}, true).title, 'Review this email');
  assert.equal(review.text, 'Look it over before it’s sent');
  assert.ok(!review.buttons.some((b) => b.do === 'answer' || /^yes$/i.test(b.title)));
  // Any other question: as it was.
  assert.deepEqual(askingToast({ question: 'Open Safari?', options: ['Yes', 'No', 'Later'] }), { title: 'Open Safari?', text: 'Jester needs your OK', tap: 'main', buttons: [{ title: 'Yes', do: 'answer' }, { title: 'No', do: 'answer' }] });
  assert.deepEqual(askingToast({ question: 'What should it say?', options: [] }), { title: 'What should it say?', text: 'Jester needs your answer', tap: 'write', buttons: [] });
});

test('an email box on a card: made once, kept up to date in place, and settled when it’s sent', async (t) => {
  const sent = [];
  const document = world(t, { classes: ['phone'], sendMessage: async (message) => { sent.push(message); return message.op === 'send' ? { ok: true, compose: { ...compose, rev: 2, status: 'sent' } } : { ok: true }; } });
  const compose = view({ id: 'card-1' });
  tookAsking({ id: 'q-card-1', question: 'Send this email?', options: ['Yes', 'No'], chat: 'c', compose });
  assert.equal(hasCompose('q-card-1'), true);
  assert.equal(hasCompose('card-1'), true, 'by the email’s own id too');
  const el = cardElement({ kind: 'ok', id: 'q-card-1', question: 'Send this email?', options: ['Yes', 'No'], status: 'open' });
  document.roots.push(el);
  assert.match(el.className, /compose-card/);
  assert.equal(el.hidden, false);
  const box = named(el, 'compose-box');
  assert.ok(box, 'the box is the card');
  assert.equal(nodes(el).filter((n) => n.matches?.('.ok-option')).length, 0, 'no Yes and No beside it');
  // Their change, kept; the card drawn again by everything else that changes the page (a task, the question again).
  const body = named(box, 'cb-body');
  body.focus();
  type(body, 'My words');
  tookAsking({ id: 'q-card-1', question: 'Send this email?', options: ['Yes', 'No'], chat: 'c', compose });
  assert.equal(named(el, 'compose-box'), box, 'the same box: not rebuilt, so the keyboard stays');
  assert.equal(globalThis.document.activeElement, body);
  assert.equal(body.value, 'My words');
  // Another screen of theirs changed it: in place.
  assert.equal(tookCompose({ source: 'ask', compose: { ...compose, rev: 2, to: ['sam@example.com', 'lee@y.org'] } }), true);
  assert.equal(named(el, 'compose-box'), box);
  assert.deepEqual(peekCompose('card-1').local.to, ['sam@example.com', 'lee@y.org']);
  // Send: the message to main is one jester/compose with the rev and what changed.
  click(named(box, 'cb-send'));
  await tick();
  const message = sent.find((one) => one.op === 'send');
  assert.deepEqual({ type: message.type, id: message.id, source: message.source, rev: message.rev, patch: message.patch }, { type: 'jester/compose', id: 'card-1', source: 'ask', rev: 2, patch: { body: 'My words' } });
  assert.equal(box.dataset.state, 'sent');
  // The question ends: the draft goes, the card says how it ended.
  tookAsking(null);
  assert.equal(peekCompose('card-1'), null);
  assert.equal(named(el, 'compose-box').dataset.state, 'sent');
  assert.match(el.className, /compose-card/);
});

test('a question over with its email still open is an ordinary answered card again, and the draft is let go', (t) => {
  const document = world(t, { classes: ['phone'] });
  const compose = view({ id: 'card-2' });
  tookAsking({ id: 'q-card-2', question: 'Send it?', options: ['Yes', 'No'], chat: 'c', compose });
  const el = cardElement({ kind: 'ok', id: 'q-card-2', question: 'Send it?', options: ['Yes', 'No'], status: 'open' });
  document.roots.push(el);
  assert.ok(named(el, 'compose-box'));
  tookAsking(null);
  assert.equal(named(el, 'compose-box'), undefined);
  assert.doesNotMatch(el.className, /compose-card/);
  assert.equal(peekCompose('card-2'), null);
  assert.match(text(el), /Answered/);
});

test('a card isn’t drawn again under the keyboard: it waits, and is drawn once they put the keyboard away', (t) => {
  const mock = t.mock.timers;
  mock.enable({ apis: ['setTimeout'] });
  const document = world(t, { classes: ['phone'] });
  const offer = { id: 'o-w', kind: 'reply', status: 'open', label: 'Reply', text: 'Thanks', compose: view({ id: 'o-w', source: 'offer', mode: 'reply', subjectEditable: false }) };
  tookOffers([offer, { id: 'o-w2', kind: 'calendar', status: 'open', label: 'Add it to my calendar' }]);
  const el = cardElement({ kind: 'mail', title: 'Mrs. O: Re: lab', lines: ['Can you resubmit?'], id: 'm-w', offerIds: ['o-w', 'o-w2'] });
  document.roots.push(el);
  const box = named(el, 'compose-box');
  assert.ok(box);
  assert.match(el.className, /has-compose/);
  const body = named(box, 'cb-body');
  body.focus();
  const before = el.children.slice();
  // A list of offers arrives (the other step is done): the card isn't touched while they're in the box.
  tookOffers([offer, { id: 'o-w2', kind: 'calendar', status: 'done', label: 'Add it to my calendar', result: 'Added.' }]);
  assert.deepEqual(el.children, before, 'not rebuilt under their fingers');
  assert.equal(el.composeStale, true);
  assert.equal(globalThis.document.activeElement, body);
  body.blur();
  mock.tick(1);
  assert.equal(el.composeStale, false);
  assert.match(text(el), /Added\./, 'now it is');
  assert.equal(named(el, 'compose-box'), box, 'and the box is the same one, moved');
});

test('a reply drafted under an email is the email box when the offer carries one, and Send, Edit and Undo when it doesn’t', (t) => {
  const document = world(t, { classes: ['phone'] });
  tookOffers([{ id: 'o-old', kind: 'reply', status: 'open', label: 'Reply', text: 'Thanks!', to: 'Sam' }]);
  const old = cardElement({ kind: 'mail', title: 'Sam: hi', id: 'm-old', offerIds: ['o-old'] });
  document.roots.push(old);
  assert.equal(named(old, 'compose-box'), undefined);
  assert.ok(nodes(old).some((n) => n.tag === 'button' && /Send/.test(text(n))));
  assert.ok(nodes(old).some((n) => n.tag === 'button' && /Edit/.test(text(n))));
  // With the draft as an email box.
  tookOffers([{ id: 'o-new', kind: 'reply', status: 'open', label: 'Reply', text: 'Thanks!', compose: view({ id: 'o-new', source: 'offer', mode: 'reply', subjectEditable: false }) }]);
  const fresh = cardElement({ kind: 'mail', title: 'Sam: hi', id: 'm-new', offerIds: ['o-new'] });
  assert.ok(named(fresh, 'compose-box'));
  assert.equal(nodes(fresh).filter((n) => n.matches?.('.mail-reply')).length, 0);
  assert.match(fresh.className, /has-compose/);
  assert.match(named(fresh, 'mail-compose').className, /mail-offers/);
});

test('an offer that’s over says so in its box, whatever its view last said', () => {
  const compose = view({ id: 'o-s', source: 'offer', status: 'open' });
  const of = (more) => composeOfOffer({ id: 'o-s', kind: 'reply', compose, ...more });
  assert.equal(of({ status: 'open' }).status, 'open');
  assert.equal(of({ status: 'later' }).status, 'open');
  assert.equal(of({ status: 'doing', undoUntil: 99 }).status, 'sending');
  assert.equal(of({ status: 'doing', undoUntil: 99 }).undoUntil, 99);
  assert.equal(of({ status: 'done' }).status, 'sent');
  assert.equal(of({ status: 'declined' }).status, 'cancelled');
  assert.equal(of({ status: 'expired' }).status, 'cancelled');
  assert.equal(of({ status: 'failed', result: 'It may not have gone.' }).status, 'failed');
  assert.equal(of({ status: 'failed', result: 'It may not have gone.' }).note, 'It may not have gone.');
  assert.equal(composeOfOffer({ id: 'x' }), null);
  assert.equal(composeOfOffer({ id: 'x', compose }).source, 'offer');
  assert.equal(composeOfOffer({ id: 'x', status: 'doing', compose: { ...compose, status: 'sent' } }).status, 'sent', 'never taken back from sent');
});

test('what main says of an offer’s email reaches its card, and a view from before is ignored', (t) => {
  const document = world(t, { classes: ['phone'] });
  const compose = view({ id: 'o-t', source: 'offer', mode: 'reply', subjectEditable: false, rev: 2 });
  tookOffers([{ id: 'o-t', kind: 'reply', status: 'open', label: 'Reply', compose }]);
  const el = cardElement({ kind: 'mail', title: 'Sam: hi', id: 'm-t', offerIds: ['o-t'] });
  document.roots.push(el);
  const box = named(el, 'compose-box');
  assert.equal(box.dataset.state, 'open');
  assert.equal(tookCompose({ source: 'offer', compose: { ...compose, rev: 3, status: 'sending', undoUntil: Date.now() + 8000 } }), true);
  assert.equal(box.dataset.state, 'undo');
  // The list of offers as it was a moment ago comes back: it doesn't undo what's been done.
  tookOffers([{ id: 'o-t', kind: 'reply', status: 'open', label: 'Reply', compose }]);
  assert.equal(named(el, 'compose-box').dataset.state, 'undo');
  assert.equal(tookCompose({ type: 'x' }), false);
  assert.equal(tookCompose(null), false);
  tickCompose();
});

test('on the Mac’s window and his website, a line brings an email box only for an email waiting, and nothing else’s question', (t) => {
  world(t);
  const card = { kind: 'ok', id: 'q-mac-1', question: 'Send it?', options: ['Yes', 'No'], status: 'open' };
  const withCards = (cards) => lineElement({ who: 'jester', text: 'Look it over.', cards }).children.filter((n) => typeof n === 'object');
  assert.equal(withCards([card]).length, 0, 'no email: asked in his own window, as it always was');
  tookAsking({ id: 'q-mac-1', question: 'Send it?', options: ['Yes', 'No'], chat: 'c', compose: view({ id: 'mac-1' }) });
  const drawn = withCards([card, { kind: 'weather', place: 'Here' }]);
  assert.equal(drawn.length, 1, 'the email’s box, not the weather');
  assert.equal(drawn[0].dataset.kind, 'ok');
  assert.match(drawn[0].className, /compose-card/);
  assert.ok(named(drawn[0], 'compose-box'));
  tookAsking(null);
  // On the Mac the question's card is out of sight till it has an email to show.
  const plain = cardElement({ kind: 'ok', id: 'q-other', question: 'Go?', options: ['Yes'], status: 'open' });
  assert.equal(plain.hidden, true);
});

// ——— The review's fixes (2026-12-17): limits, receipts, what main will take, retry, removed files, the ×, the caret ———

const many = (n, domain = 'x.edu') => Array.from({ length: n }, (_, i) => `u${i}@${domain}`);
const files = (n) => Array.from({ length: n }, (_, i) => ({ i, name: `f${i}.pdf`, size: 1000 + i }));
const chipsOf = (box, row) => nodes(named(box, row)).filter((n) => n.matches?.('.cb-chip'));
const moreOf = (box, row) => nodes(named(box, row)).find((n) => n.matches?.('.cb-more-items'));
const removeButton = (box, address) => nodes(box).find((n) => n.matches?.('.cb-chip-x') && n.getAttribute('aria-label') === `Remove ${address}`);

test('lists over the limit are kept whole, never cut: every address and file is held, and Send refuses', () => {
  const bcc = [...many(60), 'attacker@evil.example'];
  const v = cleanView(view({ bcc, attachments: files(25) }));
  assert.equal(v.bcc.length, 61, 'not the first 50');
  assert.equal(v.bcc.at(-1), 'attacker@evil.example', 'the last one is held too');
  assert.equal(v.attachments.length, 25);
  assert.deepEqual(diffDraft(draftOf(v), v), {}, 'an email they didn’t touch is still sent as it was written');
  assert.equal(sendCheck(draftOf(v), v).reason, 'Too many recipients: remove some.');
  assert.equal(sendCheck(draftOf(v), v).ok, false);
  // 50 is the limit, not 49; every list on its own.
  const edge = cleanView(view({ to: many(50), cc: many(50, 'y.edu') }));
  assert.equal(sendCheck(draftOf(edge), edge).ok, true);
  assert.equal(sendCheck({ ...draftOf(edge), cc: many(51, 'y.edu') }, edge).ok, false);
  // The files: over 20 kept; taking some off brings it under.
  const attached = cleanView(view({ attachments: files(25) }));
  assert.equal(sendCheck(draftOf(attached), attached).reason, 'Too many attachments: remove some.');
  assert.equal(sendCheck(draftOf(attached), attached, {}, { removed: [0, 1, 2, 3, 4] }).ok, true);
  assert.equal(keptAttachments(attached, [0, 1, 2, 3, 4]).length, 20);
  assert.match(errorWords('too-many'), /remove some/);
  // What's typed counts too, and a 51st typed address is kept (and Send refused), not dropped without a word.
  const full = cleanView(view({ to: many(50) }));
  assert.equal(sendCheck(draftOf(full), full, { to: 'one-more@x.edu' }).reason, 'Too many recipients: remove some.');
});

test('the box draws a long list up to the limit with a "+N more" that opens it, and keeps Send off until it’s under', (t) => {
  const mock = t.mock.timers;
  mock.enable({ apis: ['setTimeout'] });
  world(t);
  const bcc = [...many(60), 'attacker@evil.example'];
  const v = view({ bcc, attachments: files(25) });
  const tr = transport();
  const box = composeBox(v, tr);
  assert.equal(chipsOf(box, 'cb-bcc').length, 50, 'drawn up to the limit');
  assert.equal(text(moreOf(box, 'cb-bcc')), '+11 more');
  assert.equal(nodes(box).filter((n) => n.matches?.('.cb-file')).length, 20);
  assert.equal(text(nodes(box).find((n) => n.matches?.('.cb-more-row')).children[0]), '+5 more');
  assert.equal(named(box, 'cb-send').disabled, true);
  assert.equal(text(named(box, 'cb-why')), 'Too many recipients: remove some.');
  // Changing the words doesn't send the ones out of sight: still off, and the save carries the words alone.
  type(named(box, 'cb-body'), 'New words');
  assert.equal(named(box, 'cb-send').disabled, true);
  mock.tick(SAVE_MS);
  assert.deepEqual(tr.calls.map((c) => c.args[0]), [{ body: 'New words' }], 'a list main would refuse is left out of the save, so the words are kept');
  click(named(box, 'cb-send'));
  assert.equal(tr.calls.filter((c) => c.op === 'send').length, 0, 'nothing goes while it’s over');
  // Open: every one is there to see, the last too, and each can be taken off.
  click(moreOf(box, 'cb-bcc'));
  assert.equal(chipsOf(box, 'cb-bcc').length, 61);
  assert.ok(removeButton(box, 'attacker@evil.example'));
  assert.equal(moreOf(box, 'cb-bcc'), undefined);
  click(removeButton(box, 'attacker@evil.example'));
  for (let i = 0; i < 10; i += 1) click(removeButton(box, `u${i}@x.edu`));
  assert.equal(peekCompose(v.id).local.bcc.length, 50);
  assert.equal(named(box, 'cb-why').hidden, false, 'the files are still over');
  assert.equal(text(named(box, 'cb-why')), 'Too many attachments: remove some.');
  click(nodes(box).find((n) => n.matches?.('.cb-more-items') && /\+5/.test(text(n))));
  for (let i = 0; i < 5; i += 1) click(nodes(box).find((n) => n.matches?.('.cb-file-x') && n.getAttribute('aria-label') === `Remove the attachment f${i}.pdf`));
  assert.equal(named(box, 'cb-send').disabled, false, 'under the limits: it can go');
});

test('an address typed past the 50th is kept and shown, not dropped', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  world(t);
  const box = composeBox(view({ to: many(50) }), transport());
  type(named(box, 'cb-to').querySelector('.cb-input'), 'one-more@y.org,');
  assert.equal(peekCompose(box.composeId).local.to.length, 51);
  assert.equal(named(box, 'cb-send').disabled, true);
  assert.equal(text(named(box, 'cb-why')), 'Too many recipients: remove some.');
});

test('a send approved somewhere else: the receipt says what main sent, never what was typed and not yet saved', async (t) => {
  const mock = t.mock.timers;
  mock.enable({ apis: ['setTimeout'] });
  world(t);
  const v = view();
  const tr = transport();
  const box = composeBox(v, tr);
  // Typed here before its quarter second: a new person, and a new subject.
  type(named(box, 'cb-to').querySelector('.cb-input'), 'bob@new.example,');
  type(named(box, 'cb-subject-input'), 'Totally different subject');
  // A spoken yes, the lock screen or the Mac approved what main had: it's on its way, then sent.
  update(box, { ...v, rev: 2, status: 'sending' });
  update(box, { ...v, rev: 3, status: 'sent' });
  assert.equal(box.dataset.state, 'sent');
  assert.equal(text(named(box, 'cb-summary-text')), 'Sent to sam@example.com · Lunch', 'what went, not what was typed');
  assert.equal(text(named(box, 'cb-summary-note')), 'Your last change wasn’t included.');
  assert.equal(named(box, 'cb-summary-note').hidden, false);
  mock.tick(SAVE_MS * 4);
  await tick();
  assert.equal(tr.calls.length, 0, 'and the late change is never sent after the fact');
  // Nothing unsaved: no note. Not sent: nothing went, so nothing to say of a change.
  const clean = composeBox(view(), transport());
  update(clean, { ...peekCompose(clean.composeId).view, rev: 2, status: 'sent' });
  assert.equal(named(clean, 'cb-summary-note').hidden, true);
  const off = composeBox(view(), transport());
  type(named(off, 'cb-body'), 'typed');
  update(off, { ...peekCompose(off.composeId).view, rev: 2, status: 'cancelled' });
  assert.equal(text(named(off, 'cb-summary-text')), 'Not sent · Lunch');
  assert.equal(named(off, 'cb-summary-note').hidden, true);
  // A reply under an email on its way with its seconds to undo says what main has too.
  const now = 9_000_000;
  const offer = view({ source: 'offer', mode: 'reply', subjectEditable: false, subject: 'Re: x' });
  const reply = composeBox(offer, transport(), { now: () => now });
  type(named(reply, 'cb-to').querySelector('.cb-input'), 'bob@new.example,');
  update(reply, { ...offer, rev: 2, status: 'sending', undoUntil: now + 8000 });
  assert.equal(text(named(reply, 'cb-summary-text')), 'Sending to sam@example.com in 8 s · Re: x');
  assert.equal(text(named(reply, 'cb-summary-note')), 'Your last change wasn’t included.');
  tickCompose();
});

test('their own Send is never reported as a change left out, even when main answers with no view', async (t) => {
  world(t);
  const tr = transport({ send: () => ({ ok: true }) });
  const v = view();
  const box = composeBox(v, tr);
  type(named(box, 'cb-body'), 'Changed words');
  click(named(box, 'cb-send'));
  await tick();
  assert.deepEqual(peekCompose(v.id).dirty, [], 'went with the Send');
  update(box, { ...v, rev: 3, body: 'Changed words', status: 'sent' });
  assert.equal(box.dataset.state, 'sent');
  assert.equal(named(box, 'cb-summary-note').hidden, true);
});

test('what main will take is what the button says: a bare forward and a file-only email can go; an empty one and a blind reply can’t', async (t) => {
  const local = (v) => draftOf(v);
  const forward = cleanView(view({ mode: 'forward', subjectEditable: false, body: '' }));
  assert.deepEqual(sendCheck(local(forward), forward), { ok: true, reason: '', bad: '' }, '"forward this to Sam" needs no words');
  const empty = cleanView(view({ body: '  ' }));
  assert.equal(sendCheck(local(empty), empty).reason, 'Write a message first.');
  const attached = cleanView(view({ body: '', attachments: [{ i: 0, name: 'report.pdf' }] }));
  assert.equal(sendCheck(local(attached), attached).ok, true, 'a file is something to send');
  assert.equal(sendCheck(local(attached), attached, {}, { removed: [0] }).reason, 'Write a message first.', 'its last file taken off: empty again');
  const replyEmpty = cleanView(view({ mode: 'reply', subjectEditable: false, body: '' }));
  assert.equal(sendCheck(local(replyEmpty), replyEmpty).reason, 'Write a message first.', 'a reply still needs words');
  // A reply whose people main couldn't read: a To is theirs to say.
  const blind = cleanView(view({ mode: 'reply', subjectEditable: false, to: [], blind: true, body: 'Sounds good' }));
  assert.equal(sendCheck(local(blind), blind).reason, BLIND_WORDS);
  assert.equal(sendCheck({ ...local(blind), cc: ['c@x.edu'] }, blind).reason, BLIND_WORDS, 'a Cc is not who it’s to');
  assert.equal(sendCheck(local(blind), blind, { to: 'sam@x.edu' }).ok, true, 'what’s typed in To counts');
  assert.equal(sendCheck({ ...local(blind), to: ['sam@x.edu'] }, blind).ok, true);
  const blindAll = cleanView(view({ mode: 'replyAll', subjectEditable: false, to: [], blind: true }));
  assert.equal(sendCheck(local(blindAll), blindAll).reason, BLIND_WORDS);
  assert.equal(BLIND_WORDS, 'Couldn’t read who this goes to: add a recipient.');
  // One that isn't blind: its To taken away is refused (Gmail would still send to the sender), anything else as ever.
  const plain = cleanView(view({ mode: 'reply', subjectEditable: false, to: ['o@x.edu'], cc: ['c@x.edu'] }));
  assert.equal(sendCheck({ ...local(plain), to: [] }, plain).reason, 'Add someone to To.');
  assert.equal(sendCheck(local(plain), plain).ok, true);
  assert.equal(sendCheck({ ...local(plain), to: [], cc: [] }, plain).reason, 'Add a recipient.');
  // Not blind from an older main (no flag at all): nobody is nobody.
  const old = cleanView(view({ mode: 'reply', subjectEditable: false, to: [], body: 'x' }));
  assert.equal(sendCheck(local(old), old).reason, 'Add a recipient.');
  // On the page: a blind reply says so where its To is, and Send is off until it has one.
  world(t);
  const box = composeBox(view({ mode: 'reply', subjectEditable: false, to: [], blind: true, body: 'Sounds good' }), transport());
  assert.equal(named(box, 'cb-send').disabled, true);
  assert.equal(text(named(box, 'cb-why')), BLIND_WORDS);
  assert.match(named(box, 'cb-to').className, /is-blind/);
  assert.equal(named(box, 'cb-to').querySelector('.cb-input').getAttribute('placeholder'), 'Who is this to?');
  type(named(box, 'cb-to').querySelector('.cb-input'), 'sam@x.edu,');
  assert.equal(named(box, 'cb-send').disabled, false);
  assert.doesNotMatch(named(box, 'cb-to').className, /is-blind/);
  // A bare forward: Send is on, and goes with nothing in the patch.
  const sent = transport({ send: () => ({ ok: true }) });
  const fwd = composeBox(view({ mode: 'forward', subjectEditable: false, body: '' }), sent);
  assert.equal(named(fwd, 'cb-send').disabled, false);
  assert.equal(named(fwd, 'cb-why').hidden, true);
  click(named(fwd, 'cb-send'));
  await tick();
  assert.deepEqual(sent.calls.map((c) => c.op), ['send']);
});

test('an email Jester asked about that didn’t go has no Retry: the note, "Ask Jester to try again", the words still there to read', async (t) => {
  world(t);
  const tr = transport();
  const v = view({ status: 'sending' });
  const box = composeBox(v, tr);
  update(box, { ...v, rev: 2, status: 'failed', note: 'Couldn’t send: no connection.' });
  assert.equal(box.dataset.state, 'failed');
  assert.equal(text(named(box, 'cb-note')), 'Couldn’t send: no connection.');
  assert.equal(named(box, 'cb-note').hidden, false);
  assert.equal(text(named(box, 'cb-again')), 'Ask Jester to try again.');
  assert.equal(named(box, 'cb-again').hidden, false);
  assert.equal(named(box, 'cb-acts').hidden, true, 'no Send, Retry or Cancel: the question is over');
  assert.equal(named(box, 'cb-send').disabled, true);
  assert.equal(named(box, 'cb-sheet').hidden, false, 'the words stay');
  assert.equal(named(box, 'cb-body').value, v.body);
  assert.equal(named(box, 'cb-body').readOnly, true);
  // A chip is words now, to select and copy.
  assert.equal(nodes(box).find((n) => n.matches?.('.cb-chip-text')).tag, 'span');
  click(named(box, 'cb-send'));
  await tick();
  assert.equal(box.dataset.state, 'failed', 'a tap on what isn’t there does nothing');
  assert.equal(tr.calls.length, 0, 'and sends nothing: it would only be "already done"');
  // A reply under an email keeps its Retry: main opens that offer again.
  const offer = view({ source: 'offer', mode: 'reply', subjectEditable: false, status: 'failed', note: 'It may not have gone.' });
  const retry = composeBox(offer, transport());
  assert.equal(named(retry, 'cb-acts').hidden, false);
  assert.equal(named(retry, 'cb-again').hidden, true);
  assert.equal(text(named(retry, 'cb-send-text')), 'Retry');
});

test('a page that came after a trailing attachment was taken off doesn’t bring it back', async (t) => {
  world(t);
  // The view lists the first two; main says the third's off. This page has never seen it.
  const v = view({ attachments: [{ i: 0, name: 'f0.pdf' }, { i: 1, name: 'f1.pdf' }], removedAttachments: [2] });
  assert.deepEqual(cleanView(v).removedAttachments, [2]);
  assert.deepEqual(removedByServer(cleanView(v)), [2]);
  assert.deepEqual(cleanView({ ...v, removedAttachments: ['x', -1, 2, 2, 1.5, 7] }).removedAttachments, [2, 7], 'whole numbers only, once each');
  assert.deepEqual(keptAttachments(cleanView(v)).map((file) => file.i), [0, 1]);
  const tr = transport({ send: (patch) => ({ ok: true, compose: { ...v, rev: 2, status: 'sent' } }) });
  const box = composeBox(v, tr);
  click(nodes(box).find((n) => n.matches?.('.cb-file-x') && /f0\.pdf/.test(n.getAttribute('aria-label'))));
  click(named(box, 'cb-send'));
  await tick();
  assert.deepEqual(tr.calls.find((c) => c.op === 'send').args[0], { removeAttachments: [0, 2] }, 'the whole set: what main took off stays off');
});

test('an autosave leaves out a list main would refuse, so the user’s other changes in it are kept; Send stays off for the list', async (t) => {
  const mock = t.mock.timers;
  mock.enable({ apis: ['setTimeout'] });
  world(t);
  assert.deepEqual(savablePatch({ body: 'x', cc: ['oops'], to: ['a@b.co'], bcc: many(51) }), { body: 'x', to: ['a@b.co'] });
  const v = view();
  const tr = transport({ edit: (patch) => ({ ok: true, compose: { ...v, rev: 2, ...patch } }) });
  const box = composeBox(v, tr);
  click(named(box, 'cb-more'));
  type(named(box, 'cb-cc').querySelector('.cb-input'), 'oops,');
  type(named(box, 'cb-body'), 'New words');
  mock.tick(SAVE_MS);
  await tick();
  assert.deepEqual(tr.calls.map((c) => c.args[0]), [{ body: 'New words' }], 'the words saved without the wrong address');
  assert.equal(named(box, 'cb-send').disabled, true, 'but Send is off for it');
  assert.equal(text(named(box, 'cb-why')), 'Check the address “oops”.');
  assert.deepEqual(peekCompose(v.id).dirty, ['cc'], 'and it waits as unsaved');
  assert.match(errorWords('too-long'), /too long/);
});

test('what main says of how it will go shows under the message while the box is open, and an error stays under the box', (t) => {
  world(t);
  // main's `notice` for the plain-text line; a `note` on an open email is shown there too.
  const box = composeBox(view({ notice: 'Sends as plain text: formatting dropped' }), transport());
  assert.equal(text(named(box, 'cb-info')), 'Sends as plain text: formatting dropped');
  assert.equal(named(box, 'cb-info').hidden, false);
  assert.equal(named(box, 'cb-note').hidden, true, 'not an error');
  assert.equal(text(named(composeBox(view({ note: 'Check the date.' }), transport()), 'cb-info')), 'Check the date.');
  assert.equal(named(composeBox(view(), transport()), 'cb-info').hidden, true);
  const failed = composeBox(view({ source: 'offer', status: 'failed', note: 'It may not have gone.' }), transport());
  assert.equal(named(failed, 'cb-info').hidden, true, 'a failure is the note under the box, not this');
  assert.equal(text(named(failed, 'cb-note')), 'It may not have gone.');
});

test('a forward’s own files are shown with it, with nothing to take them off by, and don’t count against the 20', (t) => {
  world(t);
  const box = composeBox(view({ mode: 'forward', subjectEditable: false, body: '', attachments: [{ i: 0, name: 'mine.pdf' }], originalAttachments: [{ name: 'their.docx', size: 20_000 }, { name: 'photo.png' }] }), transport());
  const rows = nodes(box).filter((n) => n.matches?.('.cb-file'));
  assert.deepEqual(rows.map((row) => text(named(row, 'cb-file-name'))), ['mine.pdf', 'their.docx', 'photo.png']);
  assert.deepEqual(rows.map((row) => !!named(row, 'cb-file-x')), [true, false, false], 'only the ones Jester added can be taken off');
  assert.equal(text(named(rows[1], 'cb-file-tag')), 'with the original');
  assert.equal(named(box, 'cb-files').hidden, false);
  const alone = composeBox(view({ mode: 'forward', subjectEditable: false, body: '', originalAttachments: [{ name: 'their.docx' }] }), transport());
  assert.equal(named(alone, 'cb-files').hidden, false, 'a forward with only the original’s files still shows them');
  assert.deepEqual(cleanView({ id: 'a', originalAttachments: [null, { name: 5, size: 'x' }, { name: 'ok', size: 3 }] }).originalAttachments, [{ name: '5' }, { name: 'ok', size: 3 }]);
});

test('an email still going has no × on its card; it comes in place when it’s over, and closing it is then only putting it away', async (t) => {
  const document = world(t, { classes: ['phone'] });
  const compose = view({ id: 'card-x' });
  tookAsking({ id: 'q-card-x', question: 'Send this email?', options: ['Yes', 'No'], chat: 'c', compose });
  const closed = [];
  const el = cardElement({ kind: 'ok', id: 'q-card-x', question: 'Send this email?', options: ['Yes', 'No'], status: 'open' }, { close: (card) => closed.push(card) });
  document.roots.push(el);
  const crosses = () => nodes(el).filter((n) => n.matches?.('.card-close'));
  const box = named(el, 'compose-box');
  assert.ok(box);
  assert.equal(crosses().length, 0, 'open: nothing to tap that hides it while it still waits on a yes');
  assert.doesNotMatch(el.className, /closable/);
  tookCompose({ source: 'ask', compose: { ...compose, rev: 2, status: 'sending' } });
  assert.equal(crosses().length, 0, 'going: none either');
  tookCompose({ source: 'ask', compose: { ...compose, rev: 3, status: 'sent' } });
  assert.equal(named(el, 'compose-box'), box, 'the same box, in place');
  assert.equal(crosses().length, 1, 'over: it can be put away');
  assert.equal(el.children[0], crosses()[0], 'first, so it can stay in the corner');
  assert.match(el.className, /closable/);
  crosses()[0].dispatchEvent({ type: 'click', bubbles: true, stopPropagation() {} });
  assert.equal(closed.length, 1);
  // And a card that was made already over has it from the start; a failed one too.
  const failed = view({ id: 'card-y' });
  tookAsking({ id: 'q-card-y', question: 'Send this email?', options: ['Yes', 'No'], chat: 'c', compose: { ...failed, status: 'failed', note: 'no' } });
  const second = cardElement({ kind: 'ok', id: 'q-card-y', question: 'Send this email?', options: ['Yes', 'No'], status: 'open' }, { close: () => undefined });
  assert.equal(nodes(second).filter((n) => n.matches?.('.card-close')).length, 1);
  tookAsking(null);
});

test('the caret’s line is asked of a copy of the words up to it, laid out the same way beside the box', () => {
  const made = [];
  const before = { document: globalThis.document, getComputedStyle: globalThis.getComputedStyle };
  const marker = { textContent: '', offsetTop: 77, offsetHeight: 20 };
  const mirror = { style: {}, textContent: '', parts: [], append(node) { this.parts.push(node); }, remove() { made.push('removed'); } };
  globalThis.document = { createElement: (tag) => (tag === 'div' ? mirror : marker), body: { append: (node) => made.push(node === mirror ? 'mirror' : 'other') } };
  globalThis.getComputedStyle = () => ({ width: '300px', boxSizing: 'border-box', fontSize: '15px', lineHeight: '22.5px', borderTopWidth: '1px', whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' });
  try {
    const caret = caretBox({ value: 'line one\nline two\nline three', selectionEnd: 17 });
    assert.deepEqual(caret, { top: 78, height: 22.5 }, 'where the marker fell, and a line tall');
    assert.equal(mirror.textContent, 'line one\nline two', 'only the words before the caret');
    assert.equal(mirror.style.width, '300px');
    assert.equal(mirror.style.whiteSpace, 'pre-wrap', 'wrapped as the box wraps');
    assert.deepEqual(made, ['mirror', 'removed'], 'put beside the box, measured, and taken away');
    assert.equal(caretBox({ get value() { throw new Error('no'); } }), null, 'no answer is no move');
  } finally {
    globalThis.document = before.document;
    globalThis.getComputedStyle = before.getComputedStyle;
  }
});

test('compose.css keeps the caret clear of the sticky heading and foot, and a long address list can’t stretch a row', async () => {
  const { readFile } = await import('node:fs/promises');
  const css = (await readFile(new URL('../desktop/src/home/compose.css', import.meta.url), 'utf8')).replace(/\/\*[\s\S]*?\*\//g, '');
  const rule = css.match(/html\.phone \.card-row > \.card\.compose-card,\s*html\.phone \.card-row > \.card\.has-compose \{([^}]*)\}/);
  assert.ok(rule, 'the phone card’s scroll rule');
  const px = (name) => Number(rule[1].match(new RegExp(`${name}:\\s*(\\d+)px`))?.[1] ?? 0);
  assert.ok(px('scroll-padding-bottom') >= 90, 'at least the foot (a slim row of Send and Cancel) and a margin');
  assert.ok(px('scroll-padding-top') >= 50, 'at least the heading');
  assert.match(css, /\.cb-more-items[^{]*\{[^}]*white-space:\s*nowrap/);
});

test('the email box’s CSS is kept to itself: after phone.css in home.html, every phone rule html.phone’s, no hard colours', async () => {
  const { readFile } = await import('node:fs/promises');
  const html = await readFile(new URL('../desktop/src/home/home.html', import.meta.url), 'utf8');
  const links = [...html.matchAll(/<link rel="stylesheet" href="([^"]+)"/g)].map((m) => m[1]);
  assert.deepEqual(links.slice(0, 3), ['home.css', 'phone.css', 'compose.css'], 'compose.css after phone.css, so it can carry its own phone rules');
  const css = await readFile(new URL('../desktop/src/home/compose.css', import.meta.url), 'utf8');
  const rules = css.replace(/\/\*[\s\S]*?\*\//g, '').replace(/@media[^{]+\{/g, '').split('}');
  const selectors = rules.flatMap((rule) => (rule.includes('{') ? [rule.split('{')[0].trim()] : [])).flatMap((one) => one.split(','));
  for (const selector of selectors.map((one) => one.trim()).filter(Boolean)) {
    if (/\.phone/.test(selector)) assert.match(selector, /^html(?:\.phone|:not\(\.phone\))/, `${selector}: a phone rule starts with html.phone`);
  }
  // Every colour is a window token (with a fallback), so a theme that changes them changes this.
  const body = css.replace(/\/\*[\s\S]*?\*\//g, '');
  const hard = [...body.matchAll(/(?<!var\([^)]*)#[0-9a-fA-F]{3,8}\b/g)].filter((m) => !/var\(--[\w-]+,\s*$/.test(body.slice(Math.max(0, m.index - 40), m.index)));
  assert.deepEqual(hard.map((m) => m[0]), [], 'no colour of its own outside a var() fallback');
});

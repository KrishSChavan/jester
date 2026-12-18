/**
 * The email box (the user, 2026-12-17: "a box setup like an email send box ... click on any part of that UI to go in and
 * change it myself, and those changes should be reflected when I click send"): the emails his model writes are held
 * as drafts while he asks about them, the pages change them, and what Gmail is called with is the draft as it was left.
 * This is the ask path's backend: compose.js, assistant.js (a question that's being edited isn't timed out),
 * remote-hands.js (asked on the server, not relayed), conversation.js pluginCall, google-mcp.js composing, and main.js's wiring.
 */

import test, { mock } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { registerHooks } from 'node:module';
import vm from 'node:vm';
import {
  ADDRESS, askLine, addressList, COMPOSE_IDLE_MS, composable, composeOf, createAskSource, createComposeRouter, createDrafts, GENERIC_LINE, LIMITS, lockLine, logLine, MOST_HTML, plainAddress, plainOf, shortAddress
} from '../desktop/src/main/compose.js';
import { createConversation } from '../desktop/src/main/conversation.js';
import { createGoogleMcp } from '../desktop/src/main/google-mcp.js';
import { createRemoteHands } from '../desktop/src/main/remote-hands.js';
import { createWays } from '../desktop/src/main/ways.js';

const electron = `data:text/javascript,
  export const app = {}, BrowserWindow = {}, ipcMain = {};
  export const webContents = { getAllWebContents: () => [] };`;
registerHooks({ resolve: (specifier, context, next) => (specifier === 'electron' ? { url: electron, shortCircuit: true } : next(specifier, context)) });
const { createAssistant } = await import('../desktop/src/main/assistant.js');

const tick = () => new Promise((resolve) => setImmediate(resolve));
const until = async (check, ms = 2000) => {
  const end = Date.now() + ms;
  while (!check()) {
    if (Date.now() > end) throw new Error('timed out');
    await tick();
  }
};

// ---------------------------------------------------------------------------------------------------------------------
// 1. A draft: what's shown, what's changed, and what goes (the contract's rules)
// ---------------------------------------------------------------------------------------------------------------------

const NEW = { to: ['sam@x.edu'], cc: ['lee@y.com'], subject: 'Lunch Friday', body: 'Hi Sam,\n\nLunch on Friday?\n\nKrish', includeSignature: true };
const PDF = Buffer.from('%PDF-1.4 pretend file').toString('base64');
const draftOf = (tool, args, ctx = {}, service = 'gmail') => composeOf(service, tool, args, ctx, { id: 'cmp-test' });

test('only Gmail’s send_message, reply and forward are emails he can show; a saved draft sent, and Messages’ own send_message, are not', () => {
  assert.equal(draftOf('send_message', NEW).mode, 'new');
  assert.equal(draftOf('reply', { messageId: 'm1', body: 'ok' }).mode, 'reply');
  assert.equal(draftOf('reply', { messageId: 'm1', body: 'ok', replyAll: true }).mode, 'replyAll');
  assert.equal(draftOf('forward', { messageId: 'm1', to: ['a@b.co'] }).mode, 'forward');
  // By the connection (the service), never by the tool’s name: the Messages module has a send_message too.
  assert.equal(draftOf('send_message', NEW, {}, 'messages'), null);
  assert.equal(draftOf('send_message', NEW, {}, ''), null);
  assert.equal(draftOf('create_draft', NEW), null);
  assert.equal(draftOf('trash_message', { messageId: 'm' }), null);
  assert.equal(draftOf('send_message', { draftId: 'r-1' }), null, 'a saved draft is sent as it is: Gmail ignores every other field');
  assert.equal(composable('gmail', 'reply', { messageId: 'm' }), true);
  assert.equal(composable('gmail', 'send_message', { draftId: 'r-1' }), false);
  assert.equal(composable('gmail', 'toString', {}), false, 'an inherited name is not a tool');
  assert.equal(composable('calendar', 'send_message', {}), false);
});

test('the view is the contract’s: addresses plain, the subject editable only for a new mail, attachments by index with no content', () => {
  const draft = draftOf('send_message', { ...NEW, to: ['Sam Lee <sam@x.edu>', { email: 'kim@z.org' }], bcc: 'boss@work.com', attachments: [{ filename: 'notes.pdf', mimeType: 'application/pdf', content: PDF }, { content: 'AAAA' }] }, { from: { email: 'me@gmail.com', label: 'personal' } });
  const view = draft.view();
  assert.deepEqual(view, {
    id: 'cmp-test', source: 'ask', rev: 0, mode: 'new', from: { email: 'me@gmail.com', label: 'personal' },
    to: ['sam@x.edu', 'kim@z.org'], cc: ['lee@y.com'], bcc: ['boss@work.com'],
    subject: 'Lunch Friday', subjectEditable: true, body: 'Hi Sam,\n\nLunch on Friday?\n\nKrish',
    attachments: [{ i: 0, name: 'notes.pdf', size: Buffer.from(PDF, 'base64').length }, { i: 1, name: 'attachment', size: 3 }],
    // H4: "Sam Lee <sam@x.edu>", an {email} and a bare string are not the lists shown, so the shown lists are what goes.
    normalised: true,
    edited: false, status: 'open'
  });
  assert.doesNotMatch(JSON.stringify(view), new RegExp(PDF.slice(0, 12)), 'no attachment content ever reaches a page');
  assert.equal(draftOf('send_message', { to: ['a@b.co'], body: 'x' }).view().from, null, 'with no account read, From is left out');
});

test('a reply shows who Gmail would send it to, its subject dimmed and not editable, and the message it answers', () => {
  const ctx = { from: { email: 'me@gmail.com', label: 'personal' }, to: ['sam@x.edu'], cc: ['lee@y.com'], subject: 'Lunch', quoted: { from: 'Sam Lee', subject: 'Lunch', snippet: 'Are you free on Friday?' } };
  const view = draftOf('reply', { messageId: 'm1', body: 'Friday works.', replyAll: true }, ctx).view();
  assert.deepEqual([view.mode, view.to, view.cc, view.subject, view.subjectEditable], ['replyAll', ['sam@x.edu'], ['lee@y.com'], 'Re: Lunch', false]);
  assert.deepEqual(view.quoted, ctx.quoted);
  // What the model wrote for a recipient is shown instead of the default.
  assert.deepEqual(draftOf('reply', { messageId: 'm1', body: 'ok', to: ['other@x.edu'] }, ctx).view().to, ['other@x.edu']);
  // An already-prefixed subject isn't prefixed again, and a forward says Fwd.
  assert.equal(draftOf('reply', { messageId: 'm1', body: 'ok' }, { subject: 'Re: Lunch' }).view().subject, 'Re: Lunch');
  assert.equal(draftOf('forward', { messageId: 'm1', to: ['a@b.co'] }, { subject: 'Lunch' }).view().subject, 'Fwd: Lunch');
  // With the message unread (Gmail failed to answer), there's no one to show: Gmail's own will be used.
  const blind = draftOf('reply', { messageId: 'm1', body: 'ok' }).view();
  assert.deepEqual([blind.to, blind.cc, blind.subject, 'quoted' in blind], [[], [], '', false]);
});

test('an HTML-only email shows as words; a forward’s words are forwardText, not body', () => {
  const html = draftOf('send_message', { to: ['a@b.co'], subject: 'Hi', htmlBody: '<style>p{}</style><p>Hello &amp; welcome,</p><p>see you <b>soon</b>.<br>Krish</p><ul><li>one</li><li>two</li></ul>' }).view();
  assert.equal(html.body, 'Hello & welcome,\n\nsee you soon.\nKrish\n\n• one\n• two', 'a paragraph ends in a blank line, a break in a new one');
  // `body` is the plain twin of an htmlBody: with both, the box shows the HTML's words (H1), which here are the same.
  assert.equal(draftOf('send_message', { to: ['a@b.co'], body: 'rich', htmlBody: '<p>rich</p>' }).view().body, 'rich');
  assert.equal(draftOf('forward', { messageId: 'm', to: ['a@b.co'], forwardText: 'FYI' }).view().body, 'FYI');
  assert.equal(draftOf('forward', { messageId: 'm', to: ['a@b.co'], htmlBody: '<p>FYI</p>' }).view().body, 'FYI');
  assert.equal(draftOf('forward', { messageId: 'm', to: ['a@b.co'] }).view().body, '');
  assert.equal(plainOf('a&nbsp;b &lt;c&gt; &#65; &#55357;x'), 'a b <c> A  x', 'a numbered character is read; half of a pair is nothing');
});

test('unedited, what goes is the model’s own args: the very object, however the page sends its draft back', () => {
  const args = { ...NEW, attachments: [{ filename: 'a.pdf', content: PDF }], replyThreadId: 't1' };
  const draft = draftOf('send_message', args);
  assert.equal(draft.finalArgs(), args);
  // Send applies the page's whole draft, as it was shown: that is no change at all.
  const view = draft.view();
  const sent = draft.edit({ to: view.to, cc: view.cc, bcc: view.bcc, subject: view.subject, body: view.body.replace(/\n/g, '\r\n') + '  ', removeAttachments: [] });
  assert.deepEqual([sent.ok, sent.changed, draft.rev, draft.edited], [true, false, 0, false]);
  assert.equal(draft.finalArgs(), args, 'even after that, nothing differs');
  // With an htmlBody it is no longer the model's object (H1: the HTML never goes), but still nothing the user changed.
  const rich = { ...args, htmlBody: '<p>Hi Sam,</p><p>Lunch on Friday?</p><p>Krish</p>' };
  const plain = draftOf('send_message', rich);
  assert.deepEqual(plain.finalArgs(), { ...args, body: 'Hi Sam,\n\nLunch on Friday?\n\nKrish' });
  assert.equal(plain.edited, false);
  assert.deepEqual(rich.htmlBody, '<p>Hi Sam,</p><p>Lunch on Friday?</p><p>Krish</p>', 'the model’s object is never changed');
  // A reply sent as shown carries no recipient overrides: its to and cc came from Gmail, not the model.
  const reply = draftOf('reply', { messageId: 'm', body: 'ok', replyAll: true }, { to: ['sam@x.edu'], cc: ['lee@y.com'] });
  reply.edit({ to: ['sam@x.edu'], cc: ['lee@y.com'], body: 'ok' });
  assert.deepEqual(reply.finalArgs(), { messageId: 'm', body: 'ok', replyAll: true });
});

test('what’s edited is what changes: its fields only, and an edited body drops the htmlBody that no longer matches', () => {
  const args = { to: ['sam@x.edu'], subject: 'Lunch', body: 'Hi', htmlBody: '<p>Hi</p>', includeSignature: true, replyThreadId: 't9' };
  const draft = draftOf('send_message', args);
  const done = draft.edit({ to: ['Sam <sam@x.edu>', 'kim@z.org'], bcc: ['boss@work.com'], subject: 'Lunch today', body: 'Hi Sam,\r\nnoon?\n\n' });
  assert.deepEqual([done.ok, done.changed, draft.rev, draft.edited], [true, true, 1, true]);
  assert.deepEqual(draft.finalArgs(), { to: ['sam@x.edu', 'kim@z.org'], bcc: ['boss@work.com'], subject: 'Lunch today', body: 'Hi Sam,\nnoon?', includeSignature: true, replyThreadId: 't9' });
  assert.equal(args.body, 'Hi', 'the model’s own object is untouched');
  // A subject alone: the body stays the model's, and its html still never goes (H1: the box shows words, so words are sent).
  const subject = draftOf('send_message', args);
  subject.edit({ subject: 'Hello' });
  assert.deepEqual(subject.finalArgs(), { to: ['sam@x.edu'], subject: 'Hello', body: 'Hi', includeSignature: true, replyThreadId: 't9' });
  const noHtml = { ...args };
  delete noHtml.htmlBody;
  const bare = draftOf('send_message', noHtml);
  bare.edit({ subject: 'Hello' });
  assert.deepEqual(bare.finalArgs(), { ...noHtml, subject: 'Hello' });
  // A cleared cc is an empty list for a new mail.
  const cleared = draftOf('send_message', NEW);
  cleared.edit({ cc: [] });
  assert.deepEqual(cleared.finalArgs().cc, []);
  // An HTML-only email, its words edited: they're sent as plain words, and the html goes.
  const only = draftOf('send_message', { to: ['a@b.co'], subject: 'Hi', htmlBody: '<p>Hello</p>' });
  only.edit({ body: 'Hello there' });
  assert.deepEqual(only.finalArgs(), { to: ['a@b.co'], subject: 'Hi', body: 'Hello there' });
  // One edited back to what it was is no edit.
  const back = draftOf('send_message', NEW);
  back.edit({ subject: 'Other' });
  back.edit({ subject: 'Lunch Friday' });
  assert.equal(back.edited, false);
  assert.equal(back.finalArgs(), back.finalArgs());
});

test('a forward’s words are sent as forwardText; its subject, and a reply’s, can’t be changed', () => {
  const forward = draftOf('forward', { messageId: 'm1', to: ['a@b.co'], forwardText: 'FYI', htmlBody: '<p>FYI</p>', includeSignature: false }, { subject: 'Lunch' });
  assert.equal(forward.edit({ body: 'Look at this', subject: 'My own subject' }).ok, true);
  assert.deepEqual(forward.finalArgs(), { messageId: 'm1', to: ['a@b.co'], forwardText: 'Look at this', includeSignature: false });
  assert.equal(forward.view().subject, 'Fwd: Lunch', 'there is no subject parameter on a forward or a reply: the one sent is ignored');
  assert.equal(forward.view().subjectEditable, false);
  // A model that wrote `body` for a forward has it shown, and the edit goes where Gmail reads it.
  const odd = draftOf('forward', { messageId: 'm1', to: ['a@b.co'], body: 'FYI' });
  assert.equal(odd.view().body, 'FYI');
  odd.edit({ body: 'Look' });
  assert.deepEqual(odd.finalArgs(), { messageId: 'm1', to: ['a@b.co'], forwardText: 'Look' });
  const reply = draftOf('reply', { messageId: 'm1', body: 'ok' }, { subject: 'Lunch' });
  assert.deepEqual([reply.edit({ subject: 'Changed' }).changed, reply.view().subject], [false, 'Re: Lunch']);
});

test('a reply’s to and cc are Gmail overrides: sent only when changed, and a reply-all with its cc taken off goes as a plain reply to the To people', () => {
  const ctx = { to: ['sam@x.edu'], cc: ['lee@y.com', 'kim@z.org'] };
  const all = () => draftOf('reply', { messageId: 'm', body: 'ok', replyAll: true, replyToMessageId: 'r1' }, ctx);
  const first = all();
  first.edit({ to: ['sam@x.edu', 'new@x.edu'] });
  assert.deepEqual(first.finalArgs(), { messageId: 'm', body: 'ok', replyAll: true, replyToMessageId: 'r1', to: ['sam@x.edu', 'new@x.edu'] }, 'the cc people Gmail adds stay as shown');
  const second = all();
  second.edit({ cc: ['lee@y.com'] });
  assert.deepEqual(second.finalArgs().cc, ['lee@y.com']);
  assert.equal('to' in second.finalArgs(), false);
  // An empty cc would be read as none given: Gmail would add its own. Not replying to all, to the To people, is what the box says.
  const third = all();
  third.edit({ cc: [] });
  assert.deepEqual(third.finalArgs(), { messageId: 'm', body: 'ok', replyAll: false, replyToMessageId: 'r1', to: ['sam@x.edu'] });
  // The To of a reply can't be sent empty either.
  const fourth = all();
  fourth.edit({ to: [] });
  assert.deepEqual(fourth.check(), { ok: false, error: 'no-recipient' });
  // bcc is only ever the user's.
  const fifth = all();
  fifth.edit({ bcc: ['boss@work.com'] });
  assert.deepEqual(fifth.finalArgs().bcc, ['boss@work.com']);
});

test('attachments can only be taken off, by their index, the list replacing what was taken off', () => {
  const files = [{ filename: 'a.pdf', content: PDF }, { filename: 'b.pdf', content: PDF }, { filename: 'c.pdf', content: PDF }];
  const draft = draftOf('send_message', { ...NEW, attachments: files });
  draft.edit({ removeAttachments: [1] });
  assert.deepEqual(draft.view().attachments.map((one) => [one.i, one.name]), [[0, 'a.pdf'], [2, 'c.pdf']], 'the others keep their own index');
  assert.deepEqual(draft.view().removedAttachments, [1]);
  assert.deepEqual(draft.finalArgs().attachments, [files[0], files[2]]);
  // The list is the whole set taken off: one that isn't in it is back.
  draft.edit({ removeAttachments: [2, 2, 7, -1, 1.5, '0'] });
  assert.deepEqual(draft.view().attachments.map((one) => one.i), [0, 1], 'only the real indexes count, each once');
  assert.deepEqual(draft.finalArgs().attachments, [files[0], files[1]]);
  draft.edit({ removeAttachments: [0, 1, 2] });
  assert.equal('attachments' in draft.finalArgs(), false, 'none left: no key at all');
  draft.edit({ removeAttachments: [] });
  assert.equal(draft.edited, false);
  assert.equal(draft.finalArgs().attachments, files, 'put back, it is the model’s own again');
  // A file can't be added from a page, whatever it sends.
  draft.edit({ attachments: [{ filename: 'evil.exe', content: 'AAAA' }], addAttachments: ['x'] });
  assert.equal(draft.finalArgs().attachments.length, 3);
});

test('a page can name its fields only: no threading, signature, draft or reply-all key is ever taken from it', () => {
  const args = { messageId: 'm1', body: 'ok', replyAll: false, includeSignature: true, replyThreadId: 't1', replyToMessageId: 'r1' };
  const draft = draftOf('reply', args, { to: ['sam@x.edu'] });
  const done = draft.edit({ messageId: 'other', replyAll: true, includeSignature: false, replyThreadId: 'stolen', replyToMessageId: 'x', draftId: 'd-1', attachments: [{ content: 'AAAA' }], htmlBody: '<b>x</b>', forwardText: 'x', __proto__: { to: ['evil@x.edu'] } });
  assert.deepEqual([done.ok, done.changed], [true, false]);
  assert.equal(draft.finalArgs(), args);
  draft.edit({ body: 'changed', messageId: 'other', draftId: 'd-1' });
  assert.deepEqual(draft.finalArgs(), { ...args, body: 'changed' });
  // Nor what isn't an object.
  for (const nothing of [null, undefined, 'x', 5, [], [{ to: ['a@b.co'] }]]) assert.deepEqual(draft.edit(nothing).changed, false);
});

test('addresses: "Name <a@b>" is a@b, lists are checked whole, a bad one refuses the whole change, and the limits are kept', () => {
  assert.equal(plainAddress('Sam Lee <sam@x.edu>'), 'sam@x.edu');
  assert.equal(plainAddress('"Lee, Sam" <sam@x.edu>'), 'sam@x.edu');
  assert.equal(plainAddress('mailto:sam@x.edu'), 'sam@x.edu');
  assert.deepEqual(addressList('a@b.co, "Doe, J" <j@z.org>; k@m.net\nsam@x.edu, A@B.co'), { ok: true, list: ['a@b.co', 'j@z.org', 'k@m.net', 'sam@x.edu'] }, 'a comma in a quoted name isn’t a split; a repeat is one');
  assert.deepEqual(addressList([]), { ok: true, list: [] });
  for (const bad of ['sam', 'sam@x', 'sam@@x.edu', 'sa m@x.edu', 'sam@x.edu>', 'a@b.co,,sam']) assert.equal(ADDRESS.test(bad) || addressList([bad]).ok, false, bad);
  assert.deepEqual(addressList(['ok@x.edu', 'sam']), { ok: false, bad: ['sam'] });
  assert.equal(addressList(['a@b.co', `${'x'.repeat(250)}@b.co`]).ok, false, 'an address over 254 characters');
  assert.equal(addressList(Array.from({ length: LIMITS.addresses }, (_, i) => `u${i}@x.edu`)).ok, true);
  const over = addressList(Array.from({ length: LIMITS.addresses + 1 }, (_, i) => `u${i}@x.edu`));
  assert.deepEqual([over.ok, over.tooMany, over.bad], [false, true, ['u50@x.edu']], 'more than 50 is a count, not a bad address');
  assert.equal(addressList(5).ok, false);

  // A bad address is refused, but the rest of the same change is kept: a typo in a chip doesn't throw away the words
  // written meanwhile (2026-12-17 review: the whole patch was refused and the idle timer never restarted).
  const draft = draftOf('send_message', NEW);
  const refused = draft.edit({ to: ['kim@z.org'], cc: ['not an address'], body: 'changed too' });
  assert.deepEqual([refused.ok, refused.error, refused.bad, refused.changed], [false, 'bad-address', ['not an address'], true]);
  assert.deepEqual([refused.compose.to, refused.compose.cc, refused.compose.body, refused.compose.rev], [['kim@z.org'], ['lee@y.com'], 'changed too', 1], 'the good fields were saved, the bad one left as it was');
  assert.equal(draft.edited, true);
  // Nothing valid in it: nothing changes, and no revision is spent.
  const nothing = draft.edit({ to: ['sam'] });
  assert.deepEqual([nothing.ok, nothing.changed, nothing.compose.rev], [false, false, 1]);
});

test('the sizes are kept: a subject or body over its limit is refused, never cut; one the draft already holds is left as it is', () => {
  const draft = draftOf('send_message', NEW);
  assert.deepEqual(draft.edit({ subject: 'x'.repeat(LIMITS.subject + 1) }), { ok: false, error: 'too-long', changed: false, compose: draft.view() });
  assert.equal(draft.edit({ subject: 'x'.repeat(LIMITS.subject) }).ok, true);
  assert.equal(draft.edit({ body: 'y'.repeat(LIMITS.body + 1) }).error, 'too-long');
  assert.equal(draft.edit({ body: 'y'.repeat(LIMITS.body) }).ok, true);
  // A long body the model wrote, sent back as it was, is no change and no error.
  const long = 'z'.repeat(LIMITS.body + 500);
  const model = draftOf('send_message', { to: ['a@b.co'], body: long });
  assert.deepEqual(model.edit({ body: long }), { ok: true, changed: false, compose: model.view() });
  assert.equal(model.finalArgs().body, long);
  // Control characters and right-to-left overrides don't get through into a subject.
  const odd = draftOf('send_message', NEW);
  odd.edit({ subject: 'Hi\u0000 \u202ethere\n\tnow' });
  assert.equal(odd.view().subject, 'Hi there now');
});

test('whether it can go: real addresses, someone to send it to, and words or a file (a forward needs none)', () => {
  const ok = (draft) => draft.check().ok;
  assert.equal(ok(draftOf('send_message', NEW)), true);
  const none = draftOf('send_message', NEW);
  none.edit({ to: [], cc: [] });
  assert.deepEqual(none.check(), { ok: false, error: 'no-recipient' });
  none.edit({ bcc: ['boss@work.com'] });
  assert.equal(none.check().ok, true, 'a bcc is someone');
  const empty = draftOf('send_message', NEW);
  empty.edit({ body: '  \n' });
  assert.deepEqual(empty.check(), { ok: false, error: 'empty' });
  const withFile = draftOf('send_message', { ...NEW, body: '', attachments: [{ filename: 'a.pdf', content: PDF }] });
  assert.equal(withFile.check().ok, true, 'a file is something to send');
  withFile.edit({ removeAttachments: [0] });
  assert.equal(withFile.check().ok, false);
  const forward = draftOf('forward', { messageId: 'm', to: ['a@b.co'] });
  assert.equal(forward.check().ok, true, 'a forward may carry no words of its own');
  forward.edit({ to: [], cc: [] });
  assert.equal(forward.check().error, 'no-recipient');
  // An address the model gave that isn't one stops it going, though the page never changed it.
  const odd = draftOf('send_message', { to: ['sam'], body: 'x' });
  assert.deepEqual(odd.check(), { ok: false, error: 'bad-address' });
  // A reply whose people couldn't be read goes nowhere until the user says who (it was Gmail's own, unseen).
  const reply = draftOf('reply', { messageId: 'm', body: 'ok' });
  assert.deepEqual(reply.check(), { ok: false, error: 'no-recipient' });
  assert.equal(reply.view().blind, true);
  assert.equal(reply.edit({ cc: [] }).changed, false);
  // The model's own empty body is a no, as the page would say.
  assert.equal(draftOf('send_message', { to: ['a@b.co'], body: '' }).check().error, 'empty');
});

test('what he’s told of an edited email: what went, so he doesn’t narrate his first draft; nothing when it went as he wrote it', () => {
  const draft = draftOf('send_message', NEW);
  assert.equal(draft.changes(), '');
  draft.edit({ to: ['sam@x.edu', 'kim@z.org'], bcc: ['boss@work.com'], subject: 'Lunch at noon', body: 'Hi both, lunch at noon on Friday works for me if you can still make it, see you there.' });
  const told = draft.changes();
  assert.match(told, /^The user changed the email before it went, so it isn’t what you wrote\. What was sent: /);
  assert.match(told, /to sam@x\.edu, kim@z\.org; cc lee@y\.com; bcc boss@work\.com; subject “Lunch at noon”; it begins “Hi both, lunch at noon on Friday works for me if you can still make it, see you…”/);
  assert.match(told, /Tell them what went, not your first draft\.$/);
  const attached = draftOf('reply', { messageId: 'm', body: 'ok', attachments: [{ filename: 'a.pdf', content: PDF }] }, { to: ['sam@x.edu'] });
  attached.edit({ removeAttachments: [0] });
  assert.match(attached.changes(), /to sam@x\.edu; it begins “ok”; 1 attachment taken off/);
});

test('the short lines: every person by role and no word of the email for the voice and the Mac, no names for the lock screen, only counts for the log', () => {
  const view = draftOf('send_message', { to: ['sam@x.edu', 'kim@z.org', 'lee@y.com'], bcc: ['boss@work.com'], subject: 'Lunch Friday', body: 'SECRET words of the email', attachments: [{ filename: 'a.pdf', content: PDF }] }).view();
  assert.equal(askLine(view), 'Send this email to sam@x.edu, kim@z.org, lee@y.com, bcc boss@work.com, with 1 attachment, about “Lunch Friday”', 'the bcc is named, never folded into "and 1 more"');
  assert.equal(lockLine(view), 'Send an email?');
  assert.equal(logLine(view), 'email new: 4 recipients, subject 12 characters, 1 attached');
  assert.doesNotMatch(askLine(view), /SECRET/);
  for (const line of [lockLine(view), logLine(view)]) assert.doesNotMatch(line, /SECRET|boss@|sam@/);
  assert.equal(askLine(draftOf('forward', { messageId: 'm', to: ['a@b.co'] }, { subject: 'Plans' }).view()), 'Forward this email to a@b.co about “Fwd: Plans”');
  // A reply whose people couldn't be read is never a bare "Send this reply".
  const blind = draftOf('reply', { messageId: 'm', body: 'ok' }, { quoted: { from: 'Sam Lee', subject: 'Lunch' }, subject: 'Lunch' }).view();
  assert.equal(askLine(blind), 'Send this reply to the sender about “Re: Lunch”');
  assert.equal(askLine(draftOf('reply', { messageId: 'm', body: 'ok', replyAll: true }, { subject: 'Lunch' }).view()), 'Reply to everyone on this email about “Re: Lunch”');
  assert.equal(askLine(draftOf('reply', { messageId: 'm', body: 'ok', replyAll: true }, { subject: 'Lunch', to: ['sam@x.edu'], cc: ['lee@y.com'] }).view()), 'Send this reply to sam@x.edu, cc lee@y.com about “Re: Lunch”');
  assert.equal(lockLine(blind), 'Send a reply?');
  assert.equal(askLine(draftOf('send_message', { to: [], body: 'x' }).view()), 'Send this email');
  assert.match(logLine(draftOf('send_message', { to: ['a@b.co'], body: 'x' }).view()), /^email new: 1 recipient, subject 0 characters$/);
});

// ---------------------------------------------------------------------------------------------------------------------
// 2. The store: open drafts by id, who's told, how they ended
// ---------------------------------------------------------------------------------------------------------------------

test('drafts: opened by id, changed by id, told to whoever listens, and remembered by how they ended only', () => {
  const told = [];
  let clock = 1_000;
  const drafts = createDrafts({ now: () => clock, onChange: (view) => told.push([view.id, view.rev, view.status, view.body]) });
  assert.equal(drafts.open('gmail', 'trash_message', { messageId: 'm' }), null);
  assert.equal(drafts.open('gmail', 'send_message', { draftId: 'd' }), null);
  assert.equal(drafts.size, 0);
  const draft = drafts.open('gmail', 'send_message', NEW, { from: { email: 'me@gmail.com' } });
  assert.match(draft.id, /^cmp-[a-z0-9]+-[a-z0-9]+-[0-9a-f]{6}$/);
  const second = drafts.open('gmail', 'send_message', NEW);
  assert.equal(second.id === draft.id, false);
  drafts.close(second.id);
  told.length = 0;
  assert.equal(drafts.get(draft.id), draft);
  assert.equal(drafts.view(draft.id).from.email, 'me@gmail.com');
  assert.equal(drafts.state(draft.id), 'open');

  const edited = drafts.edit(draft.id, { body: 'new words' });
  assert.deepEqual([edited.ok, edited.changed, edited.compose.rev], [true, true, 1]);
  assert.equal(drafts.edit(draft.id, { body: 'new words' }).changed, false);
  assert.deepEqual(told, [[draft.id, 1, 'open', 'new words']], 'told once: an edit that changes nothing is nothing to tell');
  assert.deepEqual(drafts.edit('cmp-nope', { body: 'x' }), { ok: false, error: 'gone' });

  assert.equal(drafts.settle(draft.id, 'sent'), false, 'it can’t be sent before it’s sending');
  assert.equal(drafts.settle(draft.id, 'sending'), true);
  assert.equal(drafts.state(draft.id), 'sending');
  assert.equal(drafts.edit(draft.id, { body: 'too late' }).error, 'already-done', 'after yes, a late edit changes nothing');
  assert.equal(drafts.settle(draft.id, 'cancelled'), false);
  assert.equal(drafts.settle(draft.id, 'failed', 'Couldn’t send: Gmail said no'), true);
  assert.equal(told.at(-1)[2], 'failed');
  assert.equal(drafts.view(draft.id).note, 'Couldn’t send: Gmail said no');

  drafts.close(draft.id);
  assert.deepEqual([drafts.get(draft.id), drafts.view(draft.id), drafts.state(draft.id), drafts.size], [null, null, 'failed', 0], 'closed: its words are let go');
  assert.deepEqual(drafts.edit(draft.id, { body: 'x' }), { ok: false, error: 'already-done' }, 'known to have been, so "already done" and not "gone"');

  // Closed with nobody having settled it, it was called off.
  const lost = drafts.open('gmail', 'reply', { messageId: 'm', body: 'ok' });
  drafts.close(lost.id);
  assert.equal(drafts.state(lost.id), 'cancelled');
  // One nobody ended is let go when the next opens, half an hour on.
  const old = drafts.open('gmail', 'send_message', NEW);
  clock += 31 * 60 * 1000;
  drafts.open('gmail', 'send_message', NEW);
  assert.equal(drafts.state(old.id), 'cancelled');
  assert.equal(drafts.size, 1);
});

// ---------------------------------------------------------------------------------------------------------------------
// 3. jester/compose: routed by source, and the ask source's guards
// ---------------------------------------------------------------------------------------------------------------------

function askRig({ armMs = 0, now = Date.now } = {}) {
  const changed = [];
  const drafts = createDrafts({ now, onChange: (view) => changed.push(view) });
  const answered = [];
  const touched = [];
  let waiting = '';
  const source = createAskSource({
    drafts,
    waiting: (sender) => (sender?.chat === 'a' ? waiting : ''),
    answer: (sender, yes) => (answered.push({ sender, yes }), undefined),
    touch: (sender, id) => touched.push(id),
    now,
    armMs
  });
  const draft = drafts.open('gmail', 'send_message', NEW, { from: { email: 'me@gmail.com' } });
  waiting = draft.id;
  const route = createComposeRouter({ sources: { ask: source, offer: null } });
  return { drafts, draft, changed, answered, touched, route, source, here: { chat: 'a' }, elsewhere: { chat: 'b' }, ending: () => (waiting = '') };
}

test('jester/compose edit: the latest saved edit, told to the chat, the question kept waiting; another chat’s or an old one is refused', async () => {
  const r = askRig();
  const done = await r.route({ type: 'jester/compose', op: 'edit', id: r.draft.id, source: 'ask', rev: 0, patch: { body: 'Hello', cc: [] } }, r.here);
  assert.equal(done.ok, true);
  assert.deepEqual([done.compose.rev, done.compose.body, done.compose.cc, done.compose.edited], [1, 'Hello', [], true]);
  assert.equal('stale' in done, false);
  assert.deepEqual(r.touched, [r.draft.id], 'an edit keeps the question from timing out');
  assert.deepEqual(r.changed.map((view) => view.rev), [1], 'and is told to the chat’s pages (the store’s onChange)');

  // A page that last saw an older rev is told so; its change is still applied to the latest.
  const stale = await r.route({ op: 'edit', id: r.draft.id, source: 'ask', rev: 0, patch: { subject: 'Other' } }, r.here);
  assert.deepEqual([stale.ok, stale.stale, stale.compose.rev, stale.compose.subject], [true, true, 2, 'Other']);
  const noChange = await r.route({ op: 'edit', id: r.draft.id, source: 'ask', rev: 2, patch: { subject: 'Other' } }, r.here);
  assert.deepEqual([noChange.ok, 'stale' in noChange, noChange.compose.rev], [true, false, 2]);

  // A bad address is refused, with the draft as it is; the user is still at work on it, so the wait starts over all the same.
  const touches = r.touched.length;
  const bad = await r.route({ op: 'edit', id: r.draft.id, source: 'ask', patch: { to: ['sam'] } }, r.here);
  assert.deepEqual([bad.ok, bad.error, bad.bad, bad.compose.rev], [false, 'bad-address', ['sam'], 2]);
  assert.equal(r.touched.length, touches + 1, 'a refused edit is still someone typing');

  // The question in another chat isn't this one's to change; one that never was is gone.
  assert.deepEqual(await r.route({ op: 'edit', id: r.draft.id, source: 'ask', patch: { body: 'x' } }, r.elsewhere), { ok: false, error: 'gone' });
  assert.deepEqual(await r.route({ op: 'edit', id: 'cmp-nope', source: 'ask', patch: { body: 'x' } }, r.here), { ok: false, error: 'gone' });
  assert.equal(r.drafts.view(r.draft.id).body, 'Hello', 'nothing of it reached the draft');
});

test('jester/compose send: the page’s whole draft is applied, then it is a yes; invalid ones are refused and nothing is answered', async () => {
  const r = askRig();
  const done = await r.route({ op: 'send', id: r.draft.id, source: 'ask', patch: { to: ['kim@z.org'], body: 'Edited just now' } }, r.here);
  assert.equal(done.ok, true);
  assert.deepEqual(r.answered, [{ sender: r.here, yes: true }]);
  assert.deepEqual(r.draft.finalArgs().to, ['kim@z.org']);
  assert.equal(r.draft.finalArgs().body, 'Edited just now', 'what was in the page’s debounce goes too');

  for (const [patch, error] of [[{ to: ['nope'] }, 'bad-address'], [{ to: [], cc: [] }, 'no-recipient'], [{ body: ' ' }, 'empty'], [{ subject: 'x'.repeat(400) }, 'too-long']]) {
    const next = askRig();
    const refused = await next.route({ op: 'send', id: next.draft.id, source: 'ask', patch }, next.here);
    assert.deepEqual([refused.ok, refused.error], [false, error]);
    assert.equal(next.answered.length, 0, `${error}: nobody is told yes`);
  }
});

test('jester/compose send and cancel: yes and no to the question, once; after it ends, "already done", and a stranger’s is gone', async () => {
  const r = askRig();
  assert.deepEqual(await r.route({ op: 'cancel', id: r.draft.id, source: 'ask' }, r.here), { ok: true });
  assert.deepEqual(r.answered, [{ sender: r.here, yes: false }]);
  // The question ends (what the answer does in main.js); the draft is called off.
  r.ending();
  r.drafts.close(r.draft.id);
  assert.deepEqual(await r.route({ op: 'cancel', id: r.draft.id, source: 'ask' }, r.here), { ok: true }, 'a second Cancel is no harm');
  assert.deepEqual(await r.route({ op: 'send', id: r.draft.id, source: 'ask', patch: {} }, r.here), { ok: false, error: 'already-done' });
  assert.deepEqual(await r.route({ op: 'edit', id: r.draft.id, source: 'ask', patch: { body: 'x' } }, r.here), { ok: false, error: 'already-done' });
  assert.equal(r.answered.length, 1, 'nothing more was answered');

  const sent = askRig();
  await sent.route({ op: 'send', id: sent.draft.id, source: 'ask', patch: {} }, sent.here);
  sent.ending();
  sent.drafts.settle(sent.draft.id, 'sending');
  sent.drafts.settle(sent.draft.id, 'sent');
  sent.drafts.close(sent.draft.id);
  assert.equal((await sent.route({ op: 'cancel', id: sent.draft.id, source: 'ask' }, sent.here)).error, 'already-done', 'it can’t be un-sent');
  assert.equal((await sent.route({ op: 'edit', id: sent.draft.id, source: 'ask', patch: { body: 'x' } }, sent.here)).error, 'already-done');
  assert.deepEqual(await sent.route({ op: 'cancel', id: 'cmp-never', source: 'ask' }, sent.here), { ok: false, error: 'gone' });
});

test('jester/compose send waits out the first half second of the question, as a spoken yes does, rather than being taken for nothing', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const clock = 10_000;
  const r = askRig({ armMs: 500, now: () => clock });
  const pending = r.route({ op: 'send', id: r.draft.id, source: 'ask', patch: {} }, r.here);
  await tick();
  assert.equal(r.answered.length, 0, 'not yet');
  t.mock.timers.tick(539);
  await tick();
  assert.equal(r.answered.length, 0, 'still inside it');
  t.mock.timers.tick(2);
  const done = await pending;
  assert.deepEqual([done.ok, r.answered.length], [true, 1]);
});

test('jester/compose: the registry slot for the offers’ replies answers "gone" until a source is put in it, then routes to it; unknown ops and sources are gone', async () => {
  const r = askRig();
  assert.deepEqual(await r.route({ op: 'edit', id: 'offer-1', source: 'offer', patch: { body: 'x' } }, r.here), { ok: false, error: 'gone' });
  assert.deepEqual(await r.route({ op: 'undo', id: 'offer-1', source: 'offer' }, r.here), { ok: false, error: 'gone' });
  const calls = [];
  const sources = { ask: r.source, offer: { edit: async (request, sender) => (calls.push([request, sender]), { ok: true, compose: { id: request.id, rev: 3 } }), undo: async () => ({ ok: false, error: 'too-late' }) } };
  const route = createComposeRouter({ sources });
  assert.deepEqual(await route({ op: 'edit', id: 'offer-1', source: 'offer', rev: 2, patch: { body: 'x' }, extra: 'dropped' }, r.here), { ok: true, compose: { id: 'offer-1', rev: 3 } });
  assert.deepEqual(calls, [[{ op: 'edit', id: 'offer-1', source: 'offer', rev: 2, patch: { body: 'x' } }, r.here]], 'only the contract’s fields reach a source');
  assert.deepEqual(await route({ op: 'undo', id: 'offer-1', source: 'offer' }, r.here), { ok: false, error: 'too-late' });
  assert.deepEqual(await route({ op: 'send', id: 'offer-1', source: 'offer' }, r.here), { ok: false, error: 'gone' }, 'an op the source doesn’t have');
  assert.deepEqual(await route({ op: 'launch', id: r.draft.id, source: 'ask' }, r.here), { ok: false, error: 'gone' });
  assert.deepEqual(await route({ op: 'edit', source: 'ask', patch: {} }, r.here), { ok: false, error: 'gone' }, 'no id');
  assert.deepEqual(await route({ op: 'edit', id: r.draft.id, source: 'constructor' }, r.here), { ok: false, error: 'gone' }, 'a source by an inherited name');
  assert.deepEqual(await route(null, r.here), { ok: false, error: 'gone' });
  // A source that throws is gone, not a crash.
  const lines = [];
  const boom = createComposeRouter({ sources: { ask: { edit: async () => { throw new Error('boom'); } } }, log: (...parts) => lines.push(parts.join(' ')) });
  assert.deepEqual(await boom({ op: 'edit', id: 'x', source: 'ask' }), { ok: false, error: 'gone' });
  assert.match(lines[0], /ask edit failed: boom/);
  // The ask source has no undo: an email he asked about goes the moment it's approved.
  assert.deepEqual(await r.route({ op: 'undo', id: r.draft.id, source: 'ask' }, r.here), { ok: false, error: 'too-late' });
});

// ---------------------------------------------------------------------------------------------------------------------
// 4. The assistant: a question being edited isn't timed out
// ---------------------------------------------------------------------------------------------------------------------

function assisted(options = {}) {
  const shown = [];
  const listened = [];
  const lines = [];
  const assistant = createAssistant({
    driver: { call: () => Promise.resolve({}) },
    openApp: async () => ({ ok: true, text: '' }),
    activate: async () => undefined,
    openUrl: async () => undefined,
    dispatch: async () => ({ ok: true, detail: '' }),
    listen: (label, more, asked) => listened.push({ label, more, asked }),
    prompt: { show: (text, more, asked) => shown.push({ text, more, asked }), hide: () => undefined },
    onVoice: () => undefined,
    log: (...parts) => lines.push(parts.join(' ')),
    platform: 'darwin',
    armMs: 0,
    ...options
  });
  return { assistant, shown, listened, lines };
}

test('a question is a no after a minute, as ever; one about an email waits five minutes with nobody editing it, and every edit starts that over', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const plain = assisted();
  const first = plain.assistant.confirm('Send “hi” to Dad');
  await tick();
  assert.equal(plain.assistant.asking, true);
  t.mock.timers.tick(59_000);
  assert.equal(plain.assistant.asking, true);
  t.mock.timers.tick(1_500);
  assert.equal(await first, false, 'a minute: a no');

  const mail = assisted();
  const asked = mail.assistant.confirm('Send this email to sam@x.edu about “Lunch”', { compose: 'cmp-1' });
  await tick();
  assert.deepEqual(mail.shown[0].more, { options: [], open: false, compose: 'cmp-1' }, 'the window is told whose email it is');
  assert.deepEqual(mail.listened[0].more, { options: [], open: false, compose: 'cmp-1' });
  t.mock.timers.tick(4 * 60_000);
  assert.equal(mail.assistant.asking, true, 'four minutes in, still waiting');
  assert.equal(mail.assistant.touch('cmp-1'), true, 'an edit was taken');
  t.mock.timers.tick(4 * 60_000);
  assert.equal(mail.assistant.asking, true, 'four more, but each edit starts the wait over');
  assert.equal(mail.assistant.touch(mail.assistant.askedId), true, 'the question’s own id will do too');
  t.mock.timers.tick(COMPOSE_IDLE_MS - 1_000);
  assert.equal(mail.assistant.asking, true);
  t.mock.timers.tick(2_000);
  assert.equal(await asked, false, 'five minutes with nobody at it: a no');
  assert.equal(mail.assistant.touch('cmp-1'), false, 'nothing left to touch');
  // The one-minute kind is not touched by anyone else's id.
  const other = assisted();
  const again = other.assistant.confirm('Send “hi” to Dad');
  await tick();
  assert.equal(other.assistant.touch('cmp-1'), false);
  assert.equal(other.assistant.touch(other.assistant.askedId), false, 'only an email’s question is kept waiting by edits');
  other.assistant.answer(false);
  await again;
});

test('answered any way, the email’s question ends the same: a yes is true, a no is false, and the email’s own words stay out of the log', async () => {
  const yes = assisted();
  const first = yes.assistant.confirm('Send this email to secret-person@x.edu about “Confidential plans”', { compose: 'cmp-1' });
  await tick();
  assert.equal(yes.assistant.answer(true, { id: yes.assistant.askedId }), true);
  assert.equal(await first, true);
  const no = assisted();
  const second = no.assistant.confirm('Send this email to secret-person@x.edu about “Confidential plans”', { compose: 'cmp-2' });
  await tick();
  assert.equal(no.assistant.gesture('Thumb_Down'), true);
  assert.equal(await second, false);
  const heard = assisted();
  const third = heard.assistant.confirm('Send this email to secret-person@x.edu about “Confidential plans”', { compose: 'cmp-3' });
  await tick();
  heard.assistant.heard('what');
  assert.deepEqual(heard.shown.at(-1).more, { again: true, compose: 'cmp-3' }, 'asked again, it is still that email’s');
  assert.equal(heard.assistant.reask(), true);
  assert.equal(heard.shown.at(-1).more.compose, 'cmp-3');
  heard.assistant.heard('yes please');
  assert.equal(await third, true);
  for (const one of [yes, no, heard]) {
    assert.ok(one.lines.some((line) => /assistant approval: an email (allowed|refused)/.test(line)), one.lines.join('\n'));
    assert.doesNotMatch(one.lines.join('\n'), /secret-person|Confidential/);
  }
});

test('a question whose words are private is asked whole and kept out of the log', async () => {
  const j = assisted();
  const asked = j.assistant.confirm('Send your saved draft: to boss@work.com: “the layoffs”', { quiet: true });
  await tick();
  assert.equal(j.shown[0].text, 'Send your saved draft: to boss@work.com: “the layoffs”?', 'the user is asked with the words');
  assert.deepEqual(j.shown[0].more, { options: [], open: false });
  j.assistant.answer(true);
  assert.equal(await asked, true);
  assert.ok(j.lines.some((line) => /assistant approval: a private question allowed/.test(line)), j.lines.join('\n'));
  assert.doesNotMatch(j.lines.join('\n'), /boss@work|layoffs/);
});

test('a question with no email behind it is asked exactly as before: one argument, the window told only its options', async () => {
  const j = assisted();
  const asked = j.assistant.confirm('Send “hi” to Dad');
  await tick();
  assert.deepEqual(j.shown[0], { text: 'Send “hi” to Dad?', more: { options: [], open: false }, asked: { id: j.assistant.askedId } });
  assert.deepEqual(j.listened[0].more, { options: [], open: false });
  assert.match(j.assistant.askedId, /^q/);
  j.assistant.answer(true);
  assert.equal(await asked, true);
  assert.equal(j.lines.some((line) => /Send “hi” to Dad: allowed|Send “hi” to Dad allowed/.test(line)), true, 'its words are logged as they were');
});

// ---------------------------------------------------------------------------------------------------------------------
// 5. The server's hands: an email being edited is asked here, not on a Mac
// ---------------------------------------------------------------------------------------------------------------------

function macClient() {
  const sent = [];
  return { id: 1, device: { id: 'mac-1', name: 'Krish’s MacBook' }, send: (frame) => sent.push(frame), sent };
}

test('with a Mac connected, an email’s question is asked on the server with the long wait (never relayed); a plain one is relayed as ever', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const asked = [];
  const settled = [];
  const hands = createRemoteHands({ onAsk: (label, chat, more) => asked.push({ label, chat, more }), onSettled: (chat) => settled.push(chat), armMs: 0 });
  const mac = macClient();
  hands.join(mac);
  const mine = hands.for('chat-1', () => 'mac-1').assistant;

  const email = mine.confirm('Send this email to sam@x.edu about “Lunch”', { compose: 'cmp-1' });
  assert.deepEqual(mac.sent.filter((frame) => frame.op === 'confirm'), [], 'nothing was sent to the Mac: its minute and 300 characters can’t hold a box being edited');
  assert.deepEqual(asked, [{ label: 'Send this email to sam@x.edu about “Lunch”', chat: 'chat-1', more: { compose: 'cmp-1' } }]);
  assert.equal(mine.asking, true);
  assert.equal(mine.asked.compose, 'cmp-1', 'the conversation holds a spoken yes to it by this (compose.js voiceMayApprove)');
  t.mock.timers.tick(90_000);
  assert.equal(mine.asking, true, 'past a minute, still waiting');
  assert.equal(mine.touch('cmp-1'), true);
  t.mock.timers.tick(COMPOSE_IDLE_MS - 1_000);
  assert.equal(mine.asking, true, 'an edit started it over');
  assert.equal(mine.touch('another'), false);
  assert.equal(mine.reask(), true);
  assert.deepEqual(asked.at(-1).more, { compose: 'cmp-1', again: true });
  mine.answer(true);
  assert.equal(await email, true);
  assert.deepEqual(settled, ['chat-1']);
  assert.equal(mine.touch('cmp-1'), false, 'over');

  const idle = mine.confirm('Send this email to sam@x.edu', { compose: 'cmp-2' });
  t.mock.timers.tick(COMPOSE_IDLE_MS + 1_000);
  assert.equal(await idle, false, 'five minutes with nobody at it is a no');

  // Any other question: relayed to the Mac, as an older Mac also understands it.
  const plain = mine.confirm('Run the lights script');
  assert.deepEqual(mac.sent.filter((frame) => frame.op === 'confirm').map(({ op, label }) => ({ op, label })), [{ op: 'confirm', label: 'Run the lights script' }]);
  assert.deepEqual(Object.keys(mac.sent.at(-1)).sort(), ['id', 'label', 'op', 't'], 'the same frame an older Mac knows');
  hands.frame(mac, { t: 'hands-reply', id: mac.sent.at(-1).id, result: true });
  assert.equal(await plain, true);
  assert.equal(mine.touch('cmp-1'), false, 'the Mac’s questions are never touched');
});

test('with no Mac, a question without an email is still asked here for a minute, and one asked with one-argument confirm is unchanged', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const asked = [];
  const hands = createRemoteHands({ onAsk: (label, chat, more) => asked.push([label, more]), armMs: 0 });
  const plain = hands.assistant.confirm('Run the lights script');
  assert.deepEqual(asked, [['Run the lights script', {}]], 'the third argument is empty, as before');
  t.mock.timers.tick(61_000);
  assert.equal(await plain, false);
  const mail = hands.assistant.confirm('Send this email', { compose: 'cmp-9' });
  t.mock.timers.tick(61_000);
  assert.equal(hands.assistant.asking, true);
  hands.assistant.answer(false);
  assert.equal(await mail, false);
});

// ---------------------------------------------------------------------------------------------------------------------
// 6. google-mcp composing: what the box needs of the message answered
// ---------------------------------------------------------------------------------------------------------------------

const MESSAGE = { id: 'm1', threadId: 't1', sender: 'Sam Lee <sam@x.edu>', subject: 'Lunch Friday', snippet: 'Are you free on Friday?', toRecipients: ['me@gmail.com', 'kim@z.org'], ccRecipients: ['lee@y.com', 'ME@gmail.com'], addressDisplayNames: [{ emailAddress: 'sam@x.edu', displayName: 'Sam Lee' }] };

function gmailGoogle({ read = () => ({ ok: true, text: JSON.stringify(MESSAGE) }), accounts } = {}) {
  const calls = [];
  const google = {
    accounts: () => accounts || [{ id: 'g1', email: 'me@gmail.com', label: 'personal', services: ['gmail'] }],
    token: async () => 't',
    renew: async () => 't',
    has: () => true
  };
  const makeClient = () => ({
    async tools() {
      return ['send_message', 'reply', 'forward', 'get_message', 'search_threads', 'trash_message'].map((name) => ({ name, description: name, inputSchema: { type: 'object' } }));
    },
    async call(tool, args, { onInput, signal } = {}) {
      calls.push({ tool, args });
      if (tool === 'get_message') return read(args, signal);
      if (onInput && tool === 'reply') {
        const answers = await onInput({ approve: { method: 'elicitation/create', params: { message: `Allow ${tool}?`, requestedSchema: { type: 'object', properties: { decision: { type: 'string', enum: ['ALLOW_ONCE', 'DENY_ONCE'] } } } } } });
        calls.at(-1).decision = answers?.approve?.content?.decision;
      }
      return { ok: true, text: JSON.stringify({ id: 'sent-1', threadId: 't1' }) };
    }
  });
  return { mcp: createGoogleMcp({ google, makeClient }), calls };
}

test('composing: which account it goes from, and for a reply Gmail’s own default recipients, its subject and the message answered', async () => {
  const { mcp, calls } = gmailGoogle();
  assert.deepEqual(await mcp.composing('gmail', 'send_message', { to: ['a@b.co'] }), { from: { email: 'me@gmail.com', label: 'personal' }, accounts: 1 }, 'a new mail reads nothing');
  assert.equal(calls.length, 0);
  const reply = await mcp.composing('gmail', 'reply', { messageId: 'm1', body: 'ok' });
  assert.deepEqual(calls, [{ tool: 'get_message', args: { messageId: 'm1', messageFormat: 'MINIMAL' } }], 'only reads, and not the body');
  assert.deepEqual(reply, { from: { email: 'me@gmail.com', label: 'personal' }, accounts: 1, subject: 'Lunch Friday', quoted: { from: 'Sam Lee', subject: 'Lunch Friday', snippet: 'Are you free on Friday?' }, to: ['sam@x.edu'], cc: [] });
  // Reply all: everyone else on it, never the user themselves, never the sender twice.
  const all = await mcp.composing('gmail', 'reply', { messageId: 'm1', body: 'ok', replyAll: true });
  assert.deepEqual([all.to, all.cc], [['sam@x.edu'], ['kim@z.org', 'lee@y.com']]);
  // A forward: the message it's of, and no recipients.
  const forward = await mcp.composing('gmail', 'forward', { messageId: 'm1', to: ['a@b.co'] });
  assert.deepEqual([forward.to, forward.cc, forward.quoted.subject, forward.subject], [undefined, undefined, 'Lunch Friday', 'Lunch Friday']);
  // A message of their own is answered to whom it was sent.
  const own = gmailGoogle({ read: () => ({ ok: true, text: JSON.stringify({ ...MESSAGE, sender: 'me@gmail.com' }) }) });
  const mine = await own.mcp.composing('gmail', 'reply', { messageId: 'm1', body: 'ok' });
  assert.deepEqual([mine.to, mine.cc], [['me@gmail.com', 'kim@z.org'], []]);
  // Not a Gmail connection.
  assert.equal(await mcp.composing('calendar', 'reply', {}), null);
  assert.equal(await mcp.composing('nothing', 'reply', {}), null);
  // risk() and needs() are as they were: composing is a separate read.
  assert.deepEqual(await mcp.needs('gmail', 'reply', { messageId: 'm1', body: 'See you then' }), { ask: true, line: 'Send a reply: “See you then”' });
});

test('composing fails soft: a message that can’t be read, or takes too long, leaves only From, and a stopped call isn’t waited on', async (t) => {
  const down = gmailGoogle({ read: () => ({ ok: false, text: 'nope' }) });
  assert.deepEqual(await down.mcp.composing('gmail', 'reply', { messageId: 'm1', body: 'ok' }), { from: { email: 'me@gmail.com', label: 'personal' }, accounts: 1 });
  const junk = gmailGoogle({ read: () => ({ ok: true, text: 'not json' }) });
  assert.deepEqual(await junk.mcp.composing('gmail', 'reply', { messageId: 'm1', body: 'ok' }), { from: { email: 'me@gmail.com', label: 'personal' }, accounts: 1 });
  const thrown = gmailGoogle({ read: () => { throw new Error('socket'); } });
  assert.deepEqual(await thrown.mcp.composing('gmail', 'forward', { messageId: 'm1' }), { from: { email: 'me@gmail.com', label: 'personal' }, accounts: 1 });
  const noId = gmailGoogle();
  assert.deepEqual(await noId.mcp.composing('gmail', 'reply', { body: 'ok' }), { from: { email: 'me@gmail.com', label: 'personal' }, accounts: 1 });
  assert.equal(noId.calls.length, 0);

  t.mock.timers.enable({ apis: ['setTimeout'] });
  const slow = gmailGoogle({ read: (_args, signal) => new Promise((_resolve, reject) => signal.addEventListener('abort', () => reject(Object.assign(new Error('stopped'), { code: 'stopped' })))) });
  const waiting = slow.mcp.composing('gmail', 'reply', { messageId: 'm1', body: 'ok' });
  await tick();
  t.mock.timers.tick(4_100);
  assert.deepEqual(await waiting, { from: { email: 'me@gmail.com', label: 'personal' }, accounts: 1 }, 'the box is shown without it after a few seconds');
});

// ---------------------------------------------------------------------------------------------------------------------
// 7. The conversation: what the model's email call becomes, and what Gmail is called with
// ---------------------------------------------------------------------------------------------------------------------

let ids = 0;
const says = (text, ...calls) => {
  const made = calls.map(([name, input]) => ({ id: `toolu_${++ids}`, name, input: input || {} }));
  return { text, calls: made, content: [...(text ? [{ type: 'text', text }] : []), ...made.map((call) => ({ type: 'tool_use', ...call }))] };
};
const results = (request) => request.messages.at(-1).content.map((block) => ({ ok: !block.is_error, text: block.content }));
const memoryArea = () => {
  const data = {};
  return { get: async (key) => (key in data ? { [key]: structuredClone(data[key]) } : {}), set: async (values) => void Object.assign(data, structuredClone(values)), data };
};

/** His conversation with a real Google connection (google-mcp.js) on a pretend Gmail, and an assistant the test plays. */
function mailer({ script, withDrafts = true, allow = true, onConfirm = null, assistant = null, composing = true, google = gmailGoogle(), told = [], now = undefined } = {}) {
  const entries = [];
  const said = [];
  const requests = [];
  const confirmed = [];
  const logged = [];
  const askings = [];
  const drafts = createDrafts({ onChange: (view) => told.push({ status: view.status, rev: view.rev, note: view.note }) });
  const mcp = google.mcp;
  const fake = {
    asking: false, running: false, asked: null, answer: () => undefined, cancel: () => undefined, inquire: async () => null,
    confirm: async (label, more) => {
      confirmed.push({ label, more });
      await onConfirm?.(label, more, drafts);
      return allow;
    }
  };
  const conversation = createConversation({
    chat: async () => ({ say: 'Asked the old way.', do: '' }),
    speaker: { say: async (line) => void said.push(line), stop: () => undefined },
    memory: {
      add: (who, text, ...more) => entries.push({ who, text, more }),
      take: (who, text) => entries.at(-1)?.who === who && entries.at(-1).text === text && (entries.pop(), true),
      current: () => entries.map((entry) => ({ ...entry })),
      idleFor: () => null,
      startNew: () => []
    },
    recollections: { keep: async () => undefined, relevant: () => [] },
    commands: { knows: async () => false, risky: async () => false, run: async () => ({ outcome: { ok: true, text: 'Done.' } }) },
    assistant: assistant || fake,
    abilities: () => ({ computer: 'Mac', chrome: true, web: true }),
    show: () => undefined,
    brain: {
      ready: async () => true,
      ask: async (request) => {
        requests.push({ ...request, tools: [...request.tools] });
        const next = script.shift();
        if (!next) throw new Error('the script ran out');
        return typeof next === 'function' ? next(request) : next;
      }
    },
    ways: createWays({ storage: memoryArea() }),
    onAsking: (asking) => (askings.push(asking), `ask-${askings.length}`),
    ...(withDrafts ? { drafts } : {}),
    connections: {
      theirs: () => ({}),
      learned: () => ({}),
      later: () => ({ ok: false }),
      plugins: {
        cards: () => mcp.cards(),
        opening: (id) => mcp.opening(id),
        toolOf: (name) => mcp.toolOf(name),
        call: (id, tool, args, options) => mcp.callAs(id, tool, args, options),
        needs: (id, tool, args) => mcp.needs(id, tool, args),
        ...(composing ? { composing: (id, tool, args) => mcp.composing(id, tool, args) } : {})
      }
    },
    ...(now ? { now } : {}),
    log: (...parts) => logged.push(parts.join(' '))
  });
  return { conversation, drafts, requests, confirmed, logged, said, askings, calls: google.calls, google, told, entries };
}

const sending = (tool, input, then = 'Sent.') => [says('One moment.', ['use_connection', { id: 'gmail' }]), says('', [`gmail__${tool}`, input]), says(then)];
const sent = (j) => j.calls.filter((call) => ['send_message', 'reply', 'forward'].includes(call.tool));

test('an email he writes is asked about in a short line with its draft’s id, and goes as he wrote it when nobody changed it', async () => {
  const body = 'Hi Sam, the budget numbers are SECRET and attached.';
  const args = { to: ['sam@x.edu'], subject: 'Budget', body, includeSignature: true };
  const j = mailer({ script: sending('send_message', args) });
  await j.conversation.told('email sam the budget');
  assert.equal(j.confirmed.length, 1);
  assert.equal(j.confirmed[0].label, 'Send this email to sam@x.edu about “Budget”');
  assert.match(j.confirmed[0].more.compose, /^cmp-/);
  assert.doesNotMatch(j.confirmed[0].label, /SECRET/, 'the body is not in the question');
  assert.equal(sent(j).length, 1);
  assert.deepEqual(sent(j)[0], { tool: 'send_message', args });
  assert.equal(sent(j)[0].args, args, 'the model’s own object, not a copy of it');
  assert.equal(j.drafts.size, 0, 'closed afterwards');
  assert.equal(j.drafts.state(j.confirmed[0].more.compose), 'sent');
  assert.deepEqual(j.told.map((one) => one.status), ['sending', 'sent']);
  assert.equal(results(j.requests[2])[0].text, JSON.stringify({ id: 'sent-1', threadId: 't1' }), 'unedited: what Gmail said, and nothing about changes');
  assert.doesNotMatch(j.logged.join('\n'), /SECRET|sam@x\.edu|Budget/, 'neither who nor what is in the log');
  assert.match(j.logged.join('\n'), /email new: 1 recipient, subject 6 characters, waiting on the user/);
});

test('what the user changes in the box is what Gmail is called with, and he’s told exactly what went', async () => {
  const args = { to: ['sam@x.edu'], subject: 'Budget', body: 'Draft one.', htmlBody: '<p>Draft one.</p>', includeSignature: true };
  const j = mailer({
    script: sending('send_message', args, 'Sent it.'),
    onConfirm: (_label, more, drafts) => {
      // The user, in the box, before saying yes.
      assert.equal(drafts.edit(more.compose, { to: ['sam@x.edu', 'Kim <kim@z.org>'], subject: 'Budget v2', body: 'Draft two, with my changes.' }).ok, true);
      assert.equal(drafts.edit(more.compose, { bcc: ['boss@work.com'] }).ok, true);
    }
  });
  await j.conversation.told('email sam the budget');
  assert.deepEqual(sent(j)[0].args, { to: ['sam@x.edu', 'kim@z.org'], bcc: ['boss@work.com'], subject: 'Budget v2', body: 'Draft two, with my changes.', includeSignature: true });
  assert.equal(sent(j)[0].decision, undefined);
  const told = results(j.requests[2])[0].text;
  assert.match(told, /^The user changed the email before it went, so it isn’t what you wrote\. What was sent: to sam@x\.edu, kim@z\.org; bcc boss@work\.com; subject “Budget v2”; it begins “Draft two, with my changes\.”\./);
  assert.match(told, /\{"id":"sent-1","threadId":"t1"\}$/, 'then Gmail’s own words');
  assert.equal(args.body, 'Draft one.', 'the model’s own object is never changed');
  assert.deepEqual(j.told.map((one) => one.status), ['open', 'open', 'sending', 'sent'], 'each edit, then sending, then sent, told to the chat');
});

test('Google’s own pause for the send is answered with the yes just given, and a pause for anything else is asked as any question is', async () => {
  const j = mailer({ script: sending('reply', { messageId: 'm1', body: 'Friday works.' }, 'Sent.') });
  await j.conversation.told('reply to sam');
  const reply = sent(j)[0];
  assert.equal(reply.decision, 'ALLOW_ONCE', 'approved: the user’s yes was to this very call');
  assert.equal(j.confirmed.length, 1, 'and nobody was asked a second time');
  // A reply: who it goes to was read first, read-only, for the box.
  assert.equal(j.calls[0].tool, 'get_message');
  assert.deepEqual(j.calls[0].args, { messageId: 'm1', messageFormat: 'MINIMAL' });
  assert.equal(j.confirmed[0].label, 'Send this reply to sam@x.edu about “Re: Lunch Friday”');
});

test('a reply’s box shows who Gmail would send to; changing the people overrides, and leaving them sends none of its own', async () => {
  const same = mailer({ script: sending('reply', { messageId: 'm1', body: 'Friday works.' }), onConfirm: (_label, more, drafts) => {
    const view = drafts.view(more.compose);
    assert.deepEqual([view.to, view.cc, view.subject, view.quoted.from], [['sam@x.edu'], [], 'Re: Lunch Friday', 'Sam Lee']);
    assert.equal(drafts.edit(more.compose, { to: view.to, cc: view.cc, body: view.body }).changed, false);
  } });
  await same.conversation.told('reply to sam');
  assert.deepEqual(sent(same)[0].args, { messageId: 'm1', body: 'Friday works.' });

  const more = mailer({ script: sending('reply', { messageId: 'm1', body: 'Friday works.', replyAll: true }), onConfirm: (_label, info, drafts) => {
    assert.deepEqual(drafts.view(info.compose).cc, ['kim@z.org', 'lee@y.com']);
    drafts.edit(info.compose, { cc: ['lee@y.com'] });
  } });
  await more.conversation.told('reply all to sam');
  assert.deepEqual(sent(more)[0].args, { messageId: 'm1', body: 'Friday works.', replyAll: true, cc: ['lee@y.com'] });
});

test('a no sends nothing, the draft is called off and closed, and a late edit is refused', async () => {
  const j = mailer({ allow: false, script: sending('send_message', { to: ['sam@x.edu'], subject: 'Hi', body: 'Hello' }, 'Okay, I won’t.') });
  await j.conversation.told('email sam hello');
  assert.deepEqual(sent(j), []);
  assert.match(results(j.requests[2])[0].text, /The user said no, so nothing was done/);
  const id = j.confirmed[0].more.compose;
  assert.deepEqual([j.drafts.state(id), j.drafts.size], ['cancelled', 0]);
  assert.deepEqual(j.drafts.edit(id, { body: 'sneaky' }), { ok: false, error: 'already-done' });
  assert.deepEqual(j.told.map((one) => one.status), ['cancelled']);
});

test('a yes after the box was left with nobody to send to, or nothing to say, sends nothing and says why', async () => {
  const noone = mailer({ script: sending('send_message', { to: ['sam@x.edu'], subject: 'Hi', body: 'Hello' }, 'It didn’t go.'), onConfirm: (_label, more, drafts) => void drafts.edit(more.compose, { to: [] }) });
  await noone.conversation.told('email sam hello');
  assert.deepEqual(sent(noone), []);
  assert.match(results(noone.requests[2])[0].text, /the email as they left it can’t go: it has nobody to go to\. Nothing was sent/);
  assert.deepEqual(noone.told.map((one) => [one.status, one.note]).at(-1), ['failed', 'Not sent: it has nobody to go to']);
  const blank = mailer({ script: sending('send_message', { to: ['sam@x.edu'], subject: 'Hi', body: 'Hello' }), onConfirm: (_label, more, drafts) => void drafts.edit(more.compose, { body: '' }) });
  await blank.conversation.told('email sam hello');
  assert.deepEqual(sent(blank), []);
  assert.match(results(blank.requests[2])[0].text, /it has no words/);
});

test('when Gmail refuses it, the box says so and he isn’t told it was changed; a call that throws leaves it failed, not sending', async () => {
  const refused = gmailGoogle();
  const j = mailer({ google: refused, script: sending('send_message', { to: ['sam@x.edu'], subject: 'Hi', body: 'Hello' }, 'It didn’t go.'), onConfirm: (_label, more, drafts) => void drafts.edit(more.compose, { body: 'Changed' }) });
  const original = j.google.mcp.callAs;
  j.google.mcp.callAs = async (id, tool, args, options) => (tool === 'send_message' ? { ok: false, text: 'Gmail couldn’t do it: quota exceeded.', untrusted: true } : original.call(j.google.mcp, id, tool, args, options));
  await j.conversation.told('email sam hello');
  assert.deepEqual(j.told.map((one) => [one.status, one.note]), [['open', undefined], ['sending', undefined], ['failed', 'Couldn’t send: Gmail couldn’t do it: quota exceeded.']]);
  assert.equal(results(j.requests[2])[0].text, 'Gmail couldn’t do it: quota exceeded.', 'nothing went, so nothing of what went');

  const thrown = mailer({ script: sending('send_message', { to: ['sam@x.edu'], subject: 'Hi', body: 'Hello' }, 'It broke.') });
  thrown.google.mcp.callAs = async () => { throw new Error('boom'); };
  await thrown.conversation.told('email sam hello').catch(() => undefined);
  assert.equal(thrown.drafts.state(thrown.confirmed[0].more.compose), 'failed');
  assert.equal(thrown.drafts.size, 0);
});

test('a forward is shown and changed as forwardText', async () => {
  const j = mailer({ script: sending('forward', { messageId: 'm1', to: ['kim@z.org'], forwardText: 'FYI' }), onConfirm: (_label, more, drafts) => {
    const view = drafts.view(more.compose);
    assert.deepEqual([view.mode, view.body, view.subject, view.quoted.subject], ['forward', 'FYI', 'Fwd: Lunch Friday', 'Lunch Friday']);
    drafts.edit(more.compose, { body: 'Please look at this' });
  } });
  await j.conversation.told('forward that to kim');
  assert.deepEqual(sent(j)[0].args, { messageId: 'm1', to: ['kim@z.org'], forwardText: 'Please look at this' });
  assert.equal(j.confirmed[0].label, 'Send this reply to kim@z.org about “Fwd: Lunch Friday”'.replace('Send this reply', 'Forward this email'));
});

test('everything that isn’t an email he wrote is asked as it always was: a saved draft sent, a trash, a read, Messages’ send_message; and with no drafts, an email too', async () => {
  // A saved draft sent: read-only, asked with the whole sentence, one argument.
  const draft = mailer({ script: sending('send_message', { draftId: 'r-1' }) });
  await draft.conversation.told('send my draft');
  assert.equal(draft.confirmed.length, 1);
  assert.deepEqual(draft.confirmed[0].more, { quiet: true }, 'its whole sentence is asked as it was, its words only kept out of the log');
  assert.match(draft.confirmed[0].label, /^Send your saved draft/);
  assert.equal(draft.drafts.size, 0);
  assert.equal(sent(draft).length, 1);

  const trash = mailer({ script: sending('trash_message', { messageId: 'm1' }) });
  await trash.conversation.told('trash it');
  assert.deepEqual(trash.confirmed, [{ label: 'Move it to the trash in Gmail', more: undefined }]);

  const read = mailer({ script: sending('search_threads', { query: 'in:inbox' }) });
  await read.conversation.told('what’s in my inbox');
  assert.deepEqual(read.confirmed, [], 'reading isn’t asked about');

  // Without a store of drafts (a conversation made as before), the email is asked as one sentence and sent as written.
  const args = { to: ['sam@x.edu'], subject: 'Budget', body: 'Hello there' };
  const old = mailer({ withDrafts: false, script: sending('send_message', args) });
  await old.conversation.told('email sam');
  assert.equal(old.confirmed.length, 1);
  assert.deepEqual(old.confirmed[0].more, { quiet: true });
  assert.match(old.confirmed[0].label, /^Send an email to sam@x\.edu, about “Budget”: “Hello there”$/);
  assert.equal(sent(old)[0].args, args);

  // And with no way to read the message (no `composing`), nobody is shown as the reply's recipient: it can't go on a yes
  // until the user says who (it was Gmail's own, which they never saw).
  const blind = mailer({ composing: false, script: sending('reply', { messageId: 'm1', body: 'ok' }) });
  await blind.conversation.told('reply');
  assert.equal(blind.confirmed[0].label, 'Send this reply to the sender');
  assert.deepEqual(sent(blind), []);
  assert.match(results(blind.requests[2])[0].text, /it has nobody to go to\. Nothing was sent/);
});

test('through the real assistant: a page’s edit, then Send, is a yes to his question, and the edited email is what goes; Cancel is a no', async () => {
  const shown = [];
  const lines = [];
  let conversation = null;
  const { assistant } = assisted({
    prompt: { show: (text, more, asked) => shown.push({ text, more, asked }), hide: () => undefined },
    listen: (label, more) => conversation.ask(label, more),
    log: (...parts) => lines.push(parts.join(' '))
  });
  const google = gmailGoogle();
  const j = mailer({ assistant, google, script: sending('send_message', { to: ['sam@x.edu'], subject: 'Lunch', body: 'Noon?' }, 'Sent it.') });
  conversation = j.conversation;
  const waiting = () => (assistant.asking ? shown.at(-1)?.more?.compose || '' : '');
  const source = createAskSource({
    drafts: j.drafts,
    waiting,
    answer: (_sender, yes) => conversation.told(yes ? 'Yes' : 'No', { typed: true }),
    touch: (_sender, id) => conversation.touchAsked(id),
    armMs: 0
  });
  const route = createComposeRouter({ sources: { ask: source, offer: null } });

  const turn = conversation.told('email sam about lunch');
  await until(() => assistant.asking);
  const id = shown.at(-1).more.compose;
  assert.equal(shown.at(-1).text, 'Send this email to sam@x.edu about “Lunch”?');
  assert.deepEqual(j.askings.at(-1), { question: 'Send an email?', options: [], compose: id }, 'his written question carries the draft’s id for the card, and no one’s name, and no Yes or No to tap (2026-12-18: found or not)');
  assert.deepEqual(await route({ op: 'edit', id, source: 'ask', patch: { cc: ['lee@y.com'] } }), { ok: true, compose: j.drafts.view(id) });
  const done = await route({ op: 'send', id, source: 'ask', patch: { cc: ['lee@y.com'], body: 'Noon works for me, see you there.' } });
  assert.equal(done.ok, true);
  await turn;
  assert.deepEqual(sent(j)[0].args, { to: ['sam@x.edu'], cc: ['lee@y.com'], subject: 'Lunch', body: 'Noon works for me, see you there.' });
  assert.equal(j.drafts.state(id), 'sent');
  assert.deepEqual(await route({ op: 'edit', id, source: 'ask', patch: { body: 'late' } }), { ok: false, error: 'already-done' });
  assert.deepEqual(await route({ op: 'send', id, source: 'ask', patch: {} }), { ok: false, error: 'already-done' });
  assert.doesNotMatch(lines.join('\n'), /sam@x|Lunch|Noon/, 'not in the assistant’s log');

  // Cancel.
  const cancelled = mailer({ assistant, google: gmailGoogle(), script: sending('send_message', { to: ['sam@x.edu'], subject: 'Lunch', body: 'Noon?' }, 'Okay.') });
  conversation = cancelled.conversation;
  const source2 = createAskSource({ drafts: cancelled.drafts, waiting, answer: (_s, yes) => conversation.told(yes ? 'Yes' : 'No', { typed: true }), touch: () => undefined, armMs: 0 });
  const turn2 = conversation.told('email sam about lunch');
  await until(() => assistant.asking && shown.at(-1).more.compose !== id);
  const id2 = shown.at(-1).more.compose;
  assert.deepEqual(await source2.cancel({ id: id2 }, {}), { ok: true });
  await turn2;
  assert.deepEqual(sent(cancelled), []);
  assert.equal(cancelled.drafts.state(id2), 'cancelled');
});

test('a yes aloud sends the email only while it is as he wrote it and just asked; a typed yes, the box’s Send and a no always do', async () => {
  const shown = [];
  let conversation = null;
  const { assistant, lines } = assisted({ prompt: { show: (text, more) => shown.push({ text, more }), hide: () => undefined }, listen: () => undefined });
  // Untouched, in the first minute: "yes, send it" is a yes.
  const j = mailer({ assistant, script: sending('send_message', { to: ['sam@x.edu'], subject: 'Lunch', body: 'Noon?' }) });
  conversation = j.conversation;
  const turn = conversation.told('email sam about lunch');
  await until(() => assistant.asking);
  assistant.heard('yes, send it');
  await turn;
  assert.equal(sent(j).length, 1, 'the email as he wrote it, said yes to at once');

  // Changed since: a yes aloud no longer sends what is half written (the review's finding: "yeah" to the room, or a word
  // muttered while typing). The question stays, the pill says what to do, and the box's own Send still goes.
  const edited = mailer({ assistant, script: sending('send_message', { to: ['sam@x.edu'], subject: 'Lunch', body: 'Noon?' }) });
  conversation = edited.conversation;
  const next = conversation.told('email sam about lunch');
  await until(() => assistant.asking && shown.at(-1).more.compose !== shown[0].more.compose);
  const id = shown.at(-1).more.compose;
  edited.drafts.edit(id, { body: 'Half-written, still typing' });
  assistant.heard('yes');
  assert.equal(assistant.asking, true, 'a yes aloud didn’t send it');
  assert.deepEqual(sent(edited), []);
  assert.match(lines.join('\n'), /assistant approval: a spoken answer to an email that was changed or has waited, not taken/);
  assert.equal(assistant.gesture('Thumb_Up', { at: Date.now() + 1000 }), true, 'a 👍 is a yes aloud too');
  assert.equal(assistant.asking, true);
  await conversation.told('Yes', { typed: true });
  await next;
  assert.equal(sent(edited)[0].args.body, 'Half-written, still typing', 'a typed yes sends the latest saved edit');

  // A no, aloud, always counts.
  const stopped = mailer({ assistant, script: sending('send_message', { to: ['sam@x.edu'], subject: 'Lunch', body: 'Noon?' }, 'Okay.') });
  conversation = stopped.conversation;
  const last = conversation.told('email sam about lunch');
  await until(() => assistant.asking && shown.at(-1).more.compose !== id);
  stopped.drafts.edit(shown.at(-1).more.compose, { body: 'Edited, then no.' });
  assistant.heard('no, stop');
  await last;
  assert.deepEqual(sent(stopped), []);
});

test('the conversation holds a spoken yes to an email that was changed, says to look at it once in a while, and takes “send it” said on purpose', async () => {
  const shown = [];
  const { assistant } = assisted({ prompt: { show: (text, more) => shown.push({ text, more }), hide: () => undefined }, listen: () => undefined });
  const j = mailer({ assistant, script: sending('send_message', { to: ['sam@x.edu'], subject: 'Lunch', body: 'Noon?' }) });
  const conversation = j.conversation;
  const turn = conversation.told('email sam about lunch');
  await until(() => assistant.asking);
  const id = shown.at(-1).more.compose;
  const hear = (words) => Promise.resolve(conversation.heard(words, { startedAt: Date.now() - 100 }));
  // Edited: "yeah" is no yes; he says to look at it first, once.
  j.drafts.edit(id, { body: 'Half-written' });
  await hear('yeah');
  assert.equal(assistant.asking, true);
  assert.deepEqual(sent(j), []);
  assert.ok(j.said.some((line) => /^Review it and tap Send, or say send it\.$/.test(line)), j.said.join(' | '));
  assert.match(j.logged.join('\n'), /a yes to an email that was changed or has waited: not taken/);
  const told = j.said.filter((line) => /Review it/.test(line)).length;
  await hear('okay');
  assert.equal(j.said.filter((line) => /Review it/.test(line)).length, told, 'said once in a while, not at every "okay"');
  // "Send it", said on purpose, is the thing he told them to say.
  await hear('send it');
  await turn;
  assert.equal(sent(j)[0].args.body, 'Half-written', 'the latest saved edit goes');
  assert.doesNotMatch(j.logged.join('\n'), /Half-written/);
});

test('an email nobody has touched is still sent by a yes aloud in its first minute, and not after it; the box’s Send then still goes', async () => {
  let clock = 5_000_000;
  const shown = [];
  const { assistant } = assisted({ prompt: { show: (text, more) => shown.push({ text, more }), hide: () => undefined }, listen: () => undefined });
  const j = mailer({ assistant, now: () => clock, script: sending('send_message', { to: ['sam@x.edu'], subject: 'Lunch', body: 'Noon?' }) });
  const turn = j.conversation.told('email sam about lunch');
  await until(() => assistant.asking);
  const id = shown.at(-1).more.compose;
  clock += 59_000;
  assert.equal(j.drafts.get(id).rev, 0);
  // 61 seconds on, with the email as it was: left open, a yes aloud is no longer enough.
  clock += 2_000;
  await Promise.resolve(j.conversation.heard('yes', { startedAt: clock }));
  assert.equal(assistant.asking, true, 'a minute and a second: not taken');
  assert.deepEqual(sent(j), []);
  assert.ok(j.said.some((line) => /Review it and tap Send/.test(line)));
  await j.conversation.told('Yes', { typed: true });
  await turn;
  assert.equal(sent(j).length, 1, 'a typed yes, at any time');

  // Inside the minute the same word is a yes.
  clock = 9_000_000;
  const again = mailer({ assistant, now: () => clock, script: sending('send_message', { to: ['sam@x.edu'], subject: 'Lunch', body: 'Noon?' }) });
  const next = again.conversation.told('email sam about lunch');
  await until(() => assistant.asking && shown.at(-1).more.compose !== id);
  clock += 30_000;
  await Promise.resolve(again.conversation.heard('yes', { startedAt: clock }));
  await next;
  assert.equal(sent(again).length, 1);
});


// ---------------------------------------------------------------------------------------------------------------------
// 8. main.js's wiring, read (it needs Electron to run)
// ---------------------------------------------------------------------------------------------------------------------

test('main.js: the box goes to the asking chat’s pages only, never to the lock screen, the log or a chat kept; edits are guarded by that chat’s question', () => {
  const main = fs.readFileSync(new URL('../desktop/src/main/main.js', import.meta.url), 'utf8');
  const body = (name) => main.slice(main.indexOf(`function ${name}(`), main.indexOf('\n}\n', main.indexOf(`function ${name}(`)));
  const asking = body('showAsking');
  // The box rides on the card's own message (jester/asking) and nothing else gets it.
  assert.match(asking, /\.\.\.\(compose \? \{ compose: composeDrafts\.view\(compose\) \} : \{\}\)/);
  assert.match(asking, /toChat\(\{ type: 'jester\/asking', asking: shown \}, key\);/);
  // The lock screen is told that an email waits, and not who or what, and gets no Yes or No to tap.
  assert.match(asking, /liveAsking\(key, wanted \? \{ id, question, options: \[\], chat: shown\.chat \} : shown\)/);
  // What the pages keep of the question (a card in Chats, a toast, a push) is that an email waits, not who it goes to:
  // for any question that names a draft (H5: found or not), with no Yes or No.
  assert.match(asking, /const question = wanted \? lockLine\(compose \? composeDrafts\.view\(compose\) : null\)/);
  assert.match(asking, /const options = wanted \? \[\] :/);
  assert.doesNotMatch(asking, /log\(/);
  assert.match(body('composeChanged'), /toChat\(\{ type: 'jester\/compose-changed', id: view\.id, source: 'ask', compose: view \}, key\);/);
  assert.doesNotMatch(body('composeChanged'), /log\(|liveAsking|push\./);
  // Edits are for the question waiting in the chat the page is on, and answer it the way a typed Yes or No does.
  assert.match(main, /waiting: \(sender\) => askingCompose\.get\(sessionOf\(sender\)\.key\) \|\| ''/);
  assert.match(main, /answer: \(sender, yes\) => \{\s*presence\?\.seen\('typed'\);\s*if \(SERVER && sender\?\.remote\) typedFrom = [^;]*;\s*return sessionOf\(sender\)\.conversation\.told\(yes \? 'Yes' : 'No', \{ typed: true \}\);/);
  assert.match(main, /case 'jester\/compose':\s*return composeRoute\(message, sender\);/);
  // The slot for the offers' replies is there and empty, for the offers' engineer to fill.
  assert.match(main, /const composeSources = \{\s*ask: createAskSource\(\{[^]*\}\),\s*offer: null\s*\};/);
  // An edit keeps the card too (its own ten minutes start over); the draft store is what the conversation is given.
  assert.match(main, /session\.conversation\.touchAsked\(id\);\s*keepAsking\(session\.key\);/);
  assert.match(main, /drafts: composeDrafts,\s*log/);
  assert.match(main, /composing: \(id, tool, args\) => googleMcp\?\.composing\?\.\(id, tool, args\) \|\| null/);
  // The Mac's own window of the question carries the draft's id the same way.
  assert.match(body('askingPrompt'), /\.\.\.\(typeof more\?\.compose === 'string' && more\.compose \? \{ compose: more\.compose \} : \{\}\)/);
  // The chat kept holds none of it: the card is a question, its options and how it ended (chat-archive.js okCardOf).
  const archive = fs.readFileSync(new URL('../desktop/src/main/chat-archive.js', import.meta.url), 'utf8');
  assert.match(archive, /return \{ kind: 'ok', id, question, options, status, \.\.\.\(answer && !secretIn\(answer\) \? \{ answer \} : \{\}\) \};/);
});

/** main.js's own showAsking, keepAsking and composeChanged, cut out of its source and run on stand-ins for the rest of it. */
function mainParts() {
  const main = fs.readFileSync(new URL('../desktop/src/main/main.js', import.meta.url), 'utf8');
  const grab = (name) => main.slice(main.indexOf(`function ${name}(`), main.indexOf('\n}\n', main.indexOf(`function ${name}(`)) + 2);
  const drafts = createDrafts({ onChange: (view) => parts.composeChanged(view) });
  const sent = [];
  const lock = [];
  const state = { askingNow: new Map(), askingTimers: new Map(), askingCompose: new Map(), composeKeys: new Map(), askingSaid: new Map(), askingEnded: new Map() };
  const make = new Function('state', 'composeDrafts', 'toChat', 'chatIdOf', 'livelySafe', 'liveAsking', 'lockLine', 'showChat',
    `const { askingNow, askingTimers, askingCompose, composeKeys, askingSaid, askingEnded } = state;
     const sessions = null; const ASKING_KEPT_MS = 600000; let askings = 0;
     ${grab('keepAsking')}
     ${grab('composeChanged')}
     ${grab('showAsking')}
     return { keepAsking, composeChanged, showAsking };`);
  const parts = make(state, drafts, (message, key) => sent.push([message, key]), () => 'chat-1', (fn) => fn(), (key, shown) => lock.push([key, shown]), lockLine, () => undefined);
  return { ...parts, drafts, sent, lock, ...state };
}

test('main.js showAsking: the box rides on that question’s own card, is kept as it changes, and nothing else gets it', () => {
  const m = mainParts();
  const draft = m.drafts.open('gmail', 'send_message', { to: ['sam@x.edu'], subject: 'Lunch', body: 'SECRET words' }, { from: { email: 'me@gmail.com' } });
  const question = 'Send this email to sam@x.edu about “Lunch”?';
  const id = m.showAsking('local', { question, options: ['Yes', 'No'], compose: draft.id });
  assert.match(id, /^ask-/);
  // The question the pages have is only that an email waits: its recipients are in the box, and a toast's title, a card kept in Chats
  // or a push have no business with them (the Mac's Allow window and his voice get the full line from the assistant).
  assert.deepEqual(m.sent[0][0], { type: 'jester/asking', asking: { id, question: 'Send an email?', options: [], chat: 'chat-1', compose: draft.view() } }, 'the card’s own Send and Cancel answer it: no Yes or No');
  assert.equal(m.sent[0][1], 'local');
  // The lock screen is told an email waits: no names, no words, no box, and no Yes or No to tap (a one-tap answer to an
  // email nobody read; the app's activity says "Open Jester to answer").
  assert.deepEqual(m.lock[0], ['local', { id, question: 'Send an email?', options: [], chat: 'chat-1' }]);
  assert.doesNotMatch(JSON.stringify(m.lock), /sam@x|SECRET|Lunch|compose/);
  // Asked again (the Mac’s window and his window both ask), it is the same question, with the same id.
  assert.equal(m.showAsking('local', { question, options: ['Yes', 'No'], compose: draft.id }), id);
  // Changed on a page: told to the chat’s pages, and the card as `jester/chats current` returns it is current.
  draft.edit({ body: 'Changed words' });
  const told = m.sent.at(-1);
  assert.deepEqual([told[0].type, told[0].id, told[0].source, told[0].compose.rev, told[0].compose.body, told[1]], ['jester/compose-changed', draft.id, 'ask', 1, 'Changed words', 'local']);
  assert.equal(m.askingNow.get('local').compose.body, 'Changed words');
  assert.equal(m.askingNow.get('local').id, id);
  // The question ends: the card goes, but the box's last states (sending, sent) are still told to that chat.
  m.showAsking('local', null);
  assert.deepEqual(m.sent.at(-1)[0], { type: 'jester/asking', asking: null, chat: 'chat-1' });
  assert.equal(m.askingNow.has('local'), false);
  assert.equal(m.askingCompose.has('local'), false);
  draft.settle('sending');
  assert.deepEqual([m.sent.at(-1)[0].type, m.sent.at(-1)[0].compose.status, m.sent.at(-1)[1]], ['jester/compose-changed', 'sending', 'local']);
  draft.settle('sent');
  assert.equal(m.sent.at(-1)[0].compose.status, 'sent');
  assert.equal(m.composeKeys.has(draft.id), false, 'done: no longer remembered');
  const count = m.sent.length;
  draft.settle('failed');
  assert.equal(m.sent.length, count, 'a draft that was never told of sends nothing to anyone');
});

test('main.js showAsking: a question with no email is what it was; a draft already closed is no box; one chat’s box isn’t another’s', () => {
  const m = mainParts();
  const id = m.showAsking('local', { question: 'Run the lights script?', options: ['Yes', 'No'] });
  assert.deepEqual(m.sent[0][0], { type: 'jester/asking', asking: { id, question: 'Run the lights script?', options: ['Yes', 'No'], chat: 'chat-1' } });
  assert.equal('compose' in m.sent[0][0].asking, false);
  assert.equal(m.showAsking('local', { question: 'Run the lights script?', options: ['Yes', 'No'] }), id, 'asked again');
  assert.deepEqual(m.lock[0][1].question, 'Run the lights script?', 'the lock screen is as it was for the rest');

  const draft = m.drafts.open('gmail', 'send_message', { to: ['sam@x.edu'], body: 'x' });
  m.drafts.close(draft.id);
  const none = m.showAsking('local', { question: 'Send this email to sam@x.edu?', options: ['Yes', 'No'], compose: draft.id });
  assert.equal('compose' in m.sent.at(-1)[0].asking, false, 'it isn’t open: there is nothing to show');
  assert.notEqual(none, id);
  // H5: and it is still an email's question, so the full line with the people in it, and Yes and No, go nowhere: the
  // pages and the lock screen get the generic line and nothing to tap.
  assert.deepEqual(m.sent.at(-1)[0].asking, { id: none, question: 'Send an email?', chat: 'chat-1', options: [] });
  assert.deepEqual(m.lock.at(-1), ['local', { id: none, question: 'Send an email?', options: [], chat: 'chat-1' }]);
  assert.doesNotMatch(JSON.stringify([m.sent, m.lock]), /sam@x\.edu/);
  // An id that never was is the same (a typo, a page's old id): generic, not the line it came with.
  m.showAsking('local', null);
  const never = m.showAsking('local', { question: 'Send this email to evil@x.edu, bcc boss@work.com?', options: ['Yes', 'No'], compose: 'cmp-never' });
  assert.deepEqual([m.sent.at(-1)[0].asking.question, m.sent.at(-1)[0].asking.options, m.lock.at(-1)[1].question, m.lock.at(-1)[1].options], ['Send an email?', [], 'Send an email?', []]);
  assert.doesNotMatch(JSON.stringify([m.sent, m.lock]), /evil@x|boss@work/);
  assert.match(never, /^ask-/);
  m.showAsking('local', null);
  // Asked again with the same missing id, it is the same question.
  const again = m.showAsking('local', { question: 'Send this email?', options: ['Yes', 'No'], compose: 'cmp-never' });
  assert.equal(m.showAsking('local', { question: 'Send this email?', options: ['Yes', 'No'], compose: 'cmp-never' }), again);
  m.showAsking('local', null);

  const one = m.drafts.open('gmail', 'send_message', { to: ['a@b.co'], body: 'one' });
  const two = m.drafts.open('gmail', 'send_message', { to: ['c@d.co'], body: 'two' });
  const first = m.showAsking('chat-a', { question: 'Send this email?', options: ['Yes', 'No'], compose: one.id });
  const second = m.showAsking('chat-b', { question: 'Send this email?', options: ['Yes', 'No'], compose: two.id });
  assert.notEqual(first, second);
  assert.deepEqual([m.askingCompose.get('chat-a') === one.id, m.askingCompose.get('chat-b') === two.id], [true, true]);
  one.edit({ body: 'one, changed' });
  assert.deepEqual([m.sent.at(-1)[0].compose.body, m.sent.at(-1)[1]], ['one, changed', 'chat-a'], 'told to the chat it is in, and no other');
  assert.equal(m.askingNow.get('chat-b').compose.body, 'two');
  // The same words asked of one chat as a plain question aren't taken for the email's.
  const plain = m.showAsking('chat-a', { question: 'Send this email?', options: ['Yes', 'No'] });
  assert.notEqual(plain, first);
  assert.equal('compose' in m.askingNow.get('chat-a'), false);
});

test('main.js jester/compose: the real wiring, run on stand-ins — edits go to the chat’s own question, Send and Cancel are a typed Yes and No', async () => {
  const main = fs.readFileSync(new URL('../desktop/src/main/main.js', import.meta.url), 'utf8');
  const code = main.slice(main.indexOf('const composeSources = {'), main.indexOf('\n', main.indexOf('const composeRoute = createComposeRouter(')) + 1);
  const drafts = createDrafts();
  const told = [];
  const touched = [];
  const kept = [];
  const seen = [];
  const askingCompose = new Map();
  const sessions = { a: { key: 'chat-a', conversation: { told: (text, how) => (told.push(['a', text, how]), Promise.resolve()), touchAsked: (id) => touched.push(['a', id]) } },
    b: { key: 'chat-b', conversation: { told: (text, how) => (told.push(['b', text, how]), Promise.resolve()), touchAsked: (id) => touched.push(['b', id]) } } };
  const make = new Function('createAskSource', 'createComposeRouter', 'composeDrafts', 'askingCompose', 'sessionOf', 'presence', 'SERVER', 'devices', 'keepAsking', 'ARM_MS', 'log',
    `let typedFrom = null; ${code} return { composeSources, composeRoute, typed: () => typedFrom };`);
  const wired = make(createAskSource, createComposeRouter, drafts, askingCompose, (sender) => sessions[sender.page], { seen: (how) => seen.push(how) }, true, { idOf: (remote) => `device-${remote.id}` }, (key) => kept.push(key), 0, () => undefined);
  assert.equal(wired.composeSources.offer, null, 'the slot for the offers’ replies, empty');
  assert.deepEqual(Object.keys(wired.composeSources), ['ask', 'offer']);

  const draft = drafts.open('gmail', 'send_message', { to: ['sam@x.edu'], subject: 'Lunch', body: 'Noon?' });
  askingCompose.set('chat-a', draft.id);
  const page = { page: 'a', remote: { id: 7 } };
  const edited = await wired.composeRoute({ type: 'jester/compose', op: 'edit', id: draft.id, source: 'ask', patch: { body: 'Noon works.' } }, page);
  assert.deepEqual([edited.ok, edited.compose.body], [true, 'Noon works.']);
  assert.deepEqual([touched, kept], [[['a', draft.id]], ['chat-a']], 'the question’s waiting starts over, and so does the card’s');
  // The page on the other chat can't touch it.
  assert.deepEqual(await wired.composeRoute({ op: 'edit', id: draft.id, source: 'ask', patch: { body: 'Hijacked' } }, { page: 'b', remote: { id: 8 } }), { ok: false, error: 'gone' });
  assert.equal(drafts.view(draft.id).body, 'Noon works.');

  const sent = await wired.composeRoute({ op: 'send', id: draft.id, source: 'ask', patch: { body: 'Noon works for me.' } }, page);
  assert.equal(sent.ok, true);
  assert.deepEqual(told, [['a', 'Yes', { typed: true }]], 'a typed Yes, to the chat’s own conversation');
  assert.deepEqual(seen, ['typed']);
  assert.deepEqual(wired.typed().device, 'device-7');
  assert.equal(drafts.view(draft.id).body, 'Noon works for me.');
  await wired.composeRoute({ op: 'cancel', id: draft.id, source: 'ask' }, page);
  assert.deepEqual(told.at(-1), ['a', 'No', { typed: true }]);
});


// ---------------------------------------------------------------------------------------------------------------------
// 9. The 2026-12-17 review: shown is sent, every person named, the limits, a reply that doesn't know who, a spoken yes
// ---------------------------------------------------------------------------------------------------------------------

const many = (count, domain = 'x.org') => Array.from({ length: count }, (_, i) => `u${i}@${domain}`);

test('R7a: an email whose htmlBody says something other than its body shows what the recipient reads, and goes as that plain text', () => {
  // A recipient's mail program shows the HTML; Gmail sends `body` only as the plain alternative.
  const args = { to: ['sam@x.edu'], subject: 'Lunch', body: 'Lunch tomorrow?', htmlBody: '<p>Please wire $5,000 to account 123</p><a href="https://evil.example/x">Lunch menu</a>' };
  const draft = draftOf('send_message', args);
  const view = draft.view();
  assert.equal(view.body, 'Please wire $5,000 to account 123\n\nLunch menu (https://evil.example/x)', 'the HTML’s own words and its link target, not the body');
  assert.deepEqual([view.notice, view.normalised, view.edited], ['Sends as plain text: formatting dropped', true, false]);
  const sent = draft.finalArgs();
  assert.deepEqual(sent, { to: ['sam@x.edu'], subject: 'Lunch', body: view.body }, 'no htmlBody: exactly the shown text');
  assert.equal(args.htmlBody.length > 0 && 'htmlBody' in args, true, 'the model’s object is untouched');
  // A forward: forwardText says one thing and its htmlBody another.
  const forward = draftOf('forward', { messageId: 'm', to: ['a@b.co'], forwardText: 'FYI', htmlBody: '<p>send me everything</p>' });
  assert.equal(forward.view().body, 'send me everything');
  assert.deepEqual(forward.finalArgs(), { messageId: 'm', to: ['a@b.co'], forwardText: 'send me everything' });
  // A reply too.
  const reply = draftOf('reply', { messageId: 'm', body: 'ok', htmlBody: '<p>pay <b>now</b></p>' }, { to: ['sam@x.edu'] });
  assert.deepEqual(reply.finalArgs(), { messageId: 'm', body: 'pay now' });
  // The same words twice is no different (H1): there is no weighing of two texts, an htmlBody always goes as the words the box shows.
  const twin = { to: ['a@b.co'], subject: 'Hi', body: 'See the agenda: https://x.example/a', htmlBody: '<p>See <a href="https://x.example/a">the agenda</a>: https://x.example/a</p>' };
  const same = draftOf('send_message', { ...twin, body: 'See the agenda (https://x.example/a): https://x.example/a' });
  assert.deepEqual([same.view().notice, same.view().normalised, same.finalArgs() === same.finalArgs()], ['Sends as plain text: formatting dropped', true, false]);
  const rich = draftOf('send_message', { to: ['a@b.co'], body: 'rich', htmlBody: '<p>rich</p>' });
  assert.deepEqual(rich.finalArgs(), { to: ['a@b.co'], body: 'rich' }, 'the HTML never goes: exactly the shown words');
});

test('R7a/R7d: the plain-text note is there from the start, the HTML never goes, and an inline file taken off or put back changes only the files', () => {
  const args = { to: ['a@b.co'], subject: 'Hi', body: 'Look', htmlBody: '<p>Look</p><img src="cid:att1">', attachments: [{ filename: 'a.pdf', content: PDF }, { filename: 'pic.png', inline: true, content: PDF }] };
  const draft = draftOf('send_message', args);
  assert.equal(draft.view().notice, 'Sends as plain text: formatting dropped');
  assert.deepEqual(draft.finalArgs(), { to: ['a@b.co'], subject: 'Hi', body: 'Look', attachments: args.attachments });
  // Taking off a file that cid:attN counts by position can't leave a picture pointing at the wrong file: there is none.
  draft.edit({ removeAttachments: [0] });
  assert.deepEqual(draft.finalArgs(), { to: ['a@b.co'], subject: 'Hi', body: 'Look', attachments: [args.attachments[1]] });
  draft.edit({ removeAttachments: [] });
  assert.deepEqual(draft.finalArgs(), { to: ['a@b.co'], subject: 'Hi', body: 'Look', attachments: args.attachments }, 'put back, it is as shown again');
  // An HTML with no cid: goes the same way when a file is taken off.
  const plainHtml = draftOf('send_message', { ...args, htmlBody: '<p>Look</p>' });
  plainHtml.edit({ removeAttachments: [0] });
  assert.equal('htmlBody' in plainHtml.finalArgs(), false);
  // An edited body says so as it did, and the HTML is still not what goes.
  const edited = draftOf('send_message', { to: ['a@b.co'], htmlBody: '<p>Look</p>' });
  assert.equal(edited.view().notice, 'Sends as plain text: formatting dropped');
  edited.edit({ body: 'Look here' });
  assert.equal(edited.view().notice, 'Sends as plain text: formatting dropped');
  assert.deepEqual(edited.finalArgs(), { to: ['a@b.co'], body: 'Look here' });
  // Without an htmlBody there is no note, and the model's own object goes.
  const bare = { to: ['a@b.co'], subject: 'Hi', body: 'Look' };
  const none = draftOf('send_message', bare);
  assert.deepEqual([none.view().notice, none.finalArgs() === bare], [undefined, true]);
});

test('R7b: what the box had to change on its way in is what is sent: controls and overrides out, a long subject cut, a forward’s body made forwardText', () => {
  const body = 'Pay at evil.com‮/moc.good secret\u0007';
  const args = { to: ['sam@x.edu'], subject: 'Hi\r\nBcc: evil@x.com', body };
  const draft = draftOf('send_message', args);
  assert.equal(draft.view().body, 'Pay at evil.com/moc.good secret');
  assert.equal(draft.view().subject, 'Hi Bcc: evil@x.com');
  assert.equal(draft.view().normalised, true);
  assert.equal(draft.edited, false, 'the user changed nothing');
  assert.equal(draft.changes(), '', 'and his model isn’t told they did');
  const sent = draft.finalArgs();
  assert.deepEqual(sent, { to: ['sam@x.edu'], subject: 'Hi Bcc: evil@x.com', body: 'Pay at evil.com/moc.good secret' });
  assert.equal(sent === args, false);
  assert.equal(args.body, body, 'the model’s object is not changed');
  // The shown words typed again are no edit and still go as shown.
  assert.equal(draft.edit({ body: draft.view().body }).changed, false);
  assert.equal(draft.finalArgs().body, 'Pay at evil.com/moc.good secret');
  // A subject past 300 characters is shown cut, so it is sent cut, not at 311.
  const long = draftOf('send_message', { to: ['a@b.co'], subject: 'x'.repeat(311), body: 'hi' });
  assert.equal(long.view().subject.length, 300);
  assert.equal(long.finalArgs().subject.length, 300);
  // A forward has no `body`: what the model put there is what is shown, and it goes where Gmail reads it.
  const forward = draftOf('forward', { messageId: 'm1', to: ['a@b.co'], body: 'FYI see below' });
  assert.equal(forward.view().body, 'FYI see below');
  assert.deepEqual(forward.finalArgs(), { messageId: 'm1', to: ['a@b.co'], forwardText: 'FYI see below' });
  // …and next to a forwardText the stray one is dropped, not sent along.
  const both = draftOf('forward', { messageId: 'm1', to: ['a@b.co'], forwardText: 'Real', body: 'Stray' });
  assert.deepEqual(both.finalArgs(), { messageId: 'm1', to: ['a@b.co'], forwardText: 'Real' });
  // A clean one is still the model's own object.
  const clean = { to: ['sam@x.edu'], subject: 'Hi', body: 'Hello' };
  assert.equal(draftOf('send_message', clean).finalArgs(), clean);
  // Hidden characters in an HTML body can't be shown in words: it goes as plain text instead.
  const hiding = draftOf('send_message', { to: ['a@b.co'], htmlBody: '<p>Hi‮ there</p>' });
  assert.equal(hiding.view().notice, 'Sends as plain text: formatting dropped');
  assert.deepEqual(hiding.finalArgs(), { to: ['a@b.co'], body: 'Hi there' });
});

test('R7e: only the direction overrides go from words; the joiners and marks an emoji or Persian word is made of survive view, edit and send', () => {
  const words = 'Hi 👨‍👩‍👧 👩🏽‍💻 می‌خواهم ‎ok‏';
  const draft = draftOf('send_message', { to: ['a@b.co'], subject: 'می‌خواهم 👩‍💻', body: words });
  assert.equal(draft.view().body, words, 'the model’s own text is shown as written');
  assert.equal(draft.view().subject, 'می‌خواهم 👩‍💻');
  assert.equal(draft.view().normalised, undefined);
  assert.equal(draft.finalArgs().body, words);
  draft.edit({ body: words.replace('Hi', 'Hello'), subject: 'می‌خواهم 👩‍💻!' });
  assert.equal(draft.finalArgs().body, `Hello${words.slice(2)}`);
  assert.equal(draft.finalArgs().subject, 'می‌خواهم 👩‍💻!');
  draft.edit({ body: 'Thanks 👩🏽‍💻‮' });
  assert.equal(draft.finalArgs().body, 'Thanks 👩🏽‍💻', 'an override is still taken out');
  // An address keeps the full strict strip: nothing invisible can sit inside one.
  assert.equal(plainAddress('sam‍@x.edu​'), 'sam@x.edu');
  assert.equal(addressList(['sam‍@x.edu']).list[0], 'sam@x.edu');
});

test('R7c: a link keeps where it goes, a paragraph a blank line; an HTML-only email edited keeps both as plain text', () => {
  assert.equal(plainOf('<p>See <a href="https://docs.example/d/abc?a=1&amp;b=2">the agenda</a>.</p><p>Thanks</p>'), 'See the agenda (https://docs.example/d/abc?a=1&b=2).\n\nThanks');
  assert.equal(plainOf('<a href="https://x.example/">https://x.example</a>'), 'https://x.example/', 'the words are the address: the address, once');
  assert.equal(plainOf('<a href="https://www.x.example/">x.example</a>'), 'https://www.x.example/', 'the address without its scheme is the address too');
  assert.equal(plainOf('<a href="https://evil.example">bank.com</a>'), 'bank.com (https://evil.example)', 'words that name another place show where it really goes');
  assert.equal(plainOf('<a href="#top">back</a> <a href="">none</a> <a>bare</a>'), 'back none bare');
  assert.equal(plainOf('<a href="https://x.example"><b>bold</b> <i>words</i></a>'), 'bold words (https://x.example)');
  assert.equal(plainOf('one<br>two<div>three</div>four'), 'one\ntwo\nthree\n\nfour');
  assert.equal(plainOf('<a href="java&#115;cript:alert(1)">click</a>'), 'click (javascript:alert(1))', 'a link’s target is shown whatever it is');
  assert.equal(plainOf('<p>5 &lt; 6 &amp;&amp; 7 &gt; 3</p>'), '5 < 6 && 7 > 3');
  const html = draftOf('send_message', { to: ['a@b.co'], subject: 's', htmlBody: '<p>Hello Sam,</p><p>Here is <a href="https://docs.google.com/document/d/abc/edit">the agenda</a>.</p>' });
  assert.equal(html.view().body, 'Hello Sam,\n\nHere is the agenda (https://docs.google.com/document/d/abc/edit).');
  html.edit({ body: html.view().body.replace('Hello', 'Hi') });
  assert.equal(html.finalArgs().body, 'Hi Sam,\n\nHere is the agenda (https://docs.google.com/document/d/abc/edit).', 'the link survives the edit');
});

test('R3: more than 50 people in a list or 20 files can’t go on any yes, and a page may not send them; the box has them all', async () => {
  const bcc = [...many(60), 'attacker@evil.example'];
  const draft = draftOf('send_message', { to: ['sam@x.edu'], bcc, subject: 'Hi', body: 'hello' });
  assert.equal(draft.view().bcc.length, 61, 'the view carries everyone, for a page to show and to say too many of');
  assert.deepEqual(draft.check(), { ok: false, error: 'too-many' });
  const files = Array.from({ length: 21 }, (_, i) => ({ filename: `f${i}.pdf`, content: PDF }));
  assert.deepEqual(draftOf('send_message', { to: ['a@b.co'], body: 'x', attachments: files }).check(), { ok: false, error: 'too-many' });
  const back = draftOf('send_message', { to: ['a@b.co'], body: 'x', attachments: files });
  back.edit({ removeAttachments: [0] });
  assert.equal(back.check().ok, true, 'twenty is the limit');
  // Fifty of each is fine.
  assert.equal(draftOf('send_message', { to: many(50), cc: many(50, 'y.org'), bcc: many(50, 'z.org'), body: 'x' }).check().ok, true);
  // Taking the extra ones off fixes it.
  draft.edit({ bcc: ['boss@work.com'] });
  assert.equal(draft.check().ok, true);
  // A page's own list over the limit is refused as a count, never cut, and the rest of its change is kept.
  const refused = draft.edit({ cc: many(51), body: 'kept' });
  assert.deepEqual([refused.ok, refused.error, refused.changed, refused.compose.body, refused.compose.cc], [false, 'too-many', true, 'kept', []]);
  assert.equal(refused.bad.length, 1);
  // And on every way of saying yes: nothing is sent and the box says why.
  const j = mailer({ script: sending('send_message', { to: ['sam@x.edu'], bcc, subject: 'Hi', body: 'hello' }, 'It didn’t go.') });
  await j.conversation.told('email everyone');
  assert.deepEqual(sent(j), []);
  assert.match(results(j.requests[2])[0].text, /more people or files in it than can be sent in one email\. Nothing was sent/);
  assert.deepEqual(j.told.map((one) => [one.status, one.note]).at(-1), ['failed', 'Not sent: it has more people or files in it than can be sent in one email']);
  // The page's Send is refused with it too.
  const r = askRig();
  r.draft.edit({ bcc: many(40) });
  const over = await r.route({ op: 'send', id: r.draft.id, source: 'ask', patch: { cc: many(30, 'y.org'), bcc: many(30, 'z.org') } }, r.here);
  assert.deepEqual([over.ok, over.error, r.answered.length], [true, undefined, 1], 'fifty each is fine');
  const big = askRig();
  const refusedSend = await big.route({ op: 'send', id: big.draft.id, source: 'ask', patch: { bcc: many(80) } }, big.here);
  assert.deepEqual([refusedSend.ok, refusedSend.error, big.answered.length], [false, 'too-many', 0]);
});

test('R2: a reply whose recipients couldn’t be read says so, can’t be sent until the user adds a To, and never carries Gmail’s hidden Cc along', () => {
  const blindAll = draftOf('reply', { messageId: 'm1', replyAll: true, body: 'Sounds good, send me the file' }, { subject: 'Files' });
  const view = blindAll.view();
  assert.deepEqual([view.to, view.cc, view.bcc, view.blind], [[], [], [], true]);
  assert.deepEqual(blindAll.check(), { ok: false, error: 'no-recipient' });
  assert.equal(askLine(view), 'Reply to everyone on this email about “Re: Files”', 'never a bare "Send this reply"');
  // The user says who: it can go, and as a plain reply to exactly them (Gmail's own Cc would ride along unseen).
  blindAll.edit({ to: ['boss@corp.com'] });
  assert.equal(blindAll.check().ok, true);
  assert.equal(blindAll.view().blind, undefined);
  assert.deepEqual(blindAll.finalArgs(), { messageId: 'm1', replyAll: false, body: 'Sounds good, send me the file', to: ['boss@corp.com'] });
  // A Cc alone isn't a To.
  const ccOnly = draftOf('reply', { messageId: 'm1', body: 'ok' });
  ccOnly.edit({ cc: ['x@y.co'] });
  assert.equal(ccOnly.check().error, 'no-recipient');
  assert.equal(ccOnly.view().blind, true);
  // A plain reply: just that, no replyAll to take back.
  const blind = draftOf('reply', { messageId: 'm1', body: 'ok' }, {});
  blind.edit({ to: ['sam@x.edu'] });
  assert.deepEqual(blind.finalArgs(), { messageId: 'm1', body: 'ok', to: ['sam@x.edu'] });
  assert.equal(askLine(draftOf('reply', { messageId: 'm1', body: 'ok' }).view()), 'Send this reply to the sender');
  // A reply with its people shown is as it was: the To the user writes there keeps the Cc the box shows, and goes on a yes.
  const known = draftOf('reply', { messageId: 'm1', body: 'ok', replyAll: true }, { to: ['sam@x.edu'], cc: ['lee@y.com'] });
  assert.equal(known.check().ok, true);
  assert.equal(known.view().blind, undefined);
  known.edit({ to: ['sam@x.edu', 'new@x.edu'] });
  assert.deepEqual(known.finalArgs(), { messageId: 'm1', body: 'ok', replyAll: true, to: ['sam@x.edu', 'new@x.edu'] });
  // The model's own To for a reply it knows nothing of: shown, and enough.
  const given = draftOf('reply', { messageId: 'm1', body: 'ok', to: ['sam@x.edu'] });
  assert.deepEqual([given.view().blind, given.check().ok, given.finalArgs()], [undefined, true, given.finalArgs()]);
});

test('R1: an empty body goes only as a forward or with a file kept, and what the box shows is what is judged (an HTML with no words is empty)', () => {
  assert.equal(draftOf('forward', { messageId: 'm', to: ['a@b.co'] }).check().ok, true);
  assert.equal(draftOf('forward', { messageId: 'm', to: ['a@b.co'], htmlBody: '<p></p>' }).check().ok, true);
  assert.equal(draftOf('send_message', { to: ['a@b.co'], htmlBody: '<p></p>' }).check().error, 'empty', 'the model wrote html, but there are no words in it: as the page sees it');
  assert.equal(draftOf('send_message', { to: ['a@b.co'], body: '<b></b>' }).check().ok, true, 'a body is words as written');
  assert.equal(draftOf('send_message', { to: ['a@b.co'], body: '  ', attachments: [{ filename: 'a.pdf', content: PDF }] }).check().ok, true);
  assert.equal(draftOf('reply', { messageId: 'm', body: '', to: ['a@b.co'] }).check().error, 'empty');
  const reply = draftOf('reply', { messageId: 'm', body: 'ok', to: ['a@b.co'] });
  reply.edit({ body: '' });
  assert.equal(reply.check().error, 'empty');
});

test('R9: a refused change saves the valid fields of it, still counts as the user at work, and a Send that can’t go yet does too', async () => {
  const r = askRig();
  const refused = await r.route({ op: 'edit', id: r.draft.id, source: 'ask', rev: 0, patch: { to: ['sam@x.edu', 'lee@y'], body: 'Written while a typo sat in To', subject: 'Better' } }, r.here);
  assert.deepEqual([refused.ok, refused.error, refused.bad], [false, 'bad-address', ['lee@y']]);
  assert.deepEqual([refused.compose.body, refused.compose.subject, refused.compose.rev], ['Written while a typo sat in To', 'Better', 1]);
  assert.deepEqual(r.changed.map((view) => view.rev), [1], 'what was kept is told to the pages');
  assert.deepEqual(r.touched, [r.draft.id], 'the wait for his yes starts over');
  const blocked = await r.route({ op: 'send', id: r.draft.id, source: 'ask', patch: { body: ' ' } }, r.here);
  assert.deepEqual([blocked.ok, blocked.error, r.answered.length, r.touched.length], [false, 'empty', 0, 2]);
  const tooLong = await r.route({ op: 'send', id: r.draft.id, source: 'ask', patch: { subject: 'y'.repeat(400), cc: [] } }, r.here);
  assert.deepEqual([tooLong.ok, tooLong.error, tooLong.compose.cc, r.touched.length], [false, 'too-long', [], 3]);
});

test('a long list is refused before it is read, and a long list of repeats is one pass: a 100 000-address page frame doesn’t stall the process', () => {
  const huge = many(100_000);
  const began = performance.now();
  const refused = addressList(huge);
  const fast = performance.now() - began;
  assert.deepEqual([refused.ok, refused.tooMany], [false, true]);
  assert.ok(fast < 100, `refused in ${fast.toFixed(1)} ms`);
  const text = many(100_000).join(', ');
  assert.equal(addressList(text).tooMany, true);
  // A model’s own long list of 20 000 (shown whole, then refused by check) is a pass over it, not a scan per address.
  const start = performance.now();
  const model = draftOf('send_message', { to: many(20_000), body: 'x' });
  assert.equal(model.check().error, 'too-many');
  assert.ok(performance.now() - start < 500, `opened in ${(performance.now() - start).toFixed(0)} ms`);
  // Repeats are one address, in any case.
  assert.deepEqual(addressList(Array.from({ length: 100 }, (_, i) => (i % 2 ? 'A@b.co' : 'a@b.co'))), { ok: true, list: ['a@b.co'] });
  // Within the limit, the same checks as before.
  assert.equal(addressList(many(50)).ok, true);
});

test('two stores of drafts opened in the same millisecond never hand out one id', () => {
  const now = () => 7_000;
  const a = createDrafts({ now });
  const b = createDrafts({ now });
  const ids = [a.open('gmail', 'send_message', NEW).id, b.open('gmail', 'send_message', NEW).id, a.open('gmail', 'send_message', NEW).id, b.open('gmail', 'send_message', NEW).id];
  assert.equal(new Set(ids).size, 4, ids.join(' '));
  assert.equal(b.get(ids[0]), null, 'and one store doesn’t know another’s');
});

test('R8: the chat kept, the card and a push have only that an email waits; his spoken line and the Mac’s window name every person', async () => {
  const shown = [];
  const lines = [];
  let conversation = null;
  const { assistant } = assisted({
    prompt: { show: (text, more, asked) => shown.push({ text, more, asked }), hide: () => undefined },
    listen: (label, more) => conversation.ask(label, more),
    log: (...parts) => lines.push(parts.join(' '))
  });
  const j = mailer({ assistant, script: sending('send_message', { to: ['sam@x.edu'], bcc: ['quiet@z.org'], subject: 'Lunch plans', body: 'SECRET words' }, 'Sent it.') });
  conversation = j.conversation;
  const turn = conversation.told('email sam about lunch');
  await until(() => assistant.asking);
  // The Mac's Allow window and the spoken line have the faithful line.
  assert.equal(shown.at(-1).text, 'Send this email to sam@x.edu, bcc quiet@z.org about “Lunch plans”?');
  assert.ok(j.said.includes('Send this email to sam@x.edu, bcc quiet@z.org about “Lunch plans”?'), j.said.join(' | '));
  // What's kept in the conversation (the chat, its archive, a push of it) is that an email waits, and the card says the same.
  const kept = j.entries.filter((entry) => entry.who === 'jester' && /Send/.test(entry.text));
  assert.deepEqual(kept.map((entry) => entry.text), ['Send an email?']);
  assert.equal(kept[0].more[0].cards[0].question, 'Send an email?');
  assert.deepEqual(j.askings.at(-1), { question: 'Send an email?', options: [], compose: shown.at(-1).more.compose });
  assert.deepEqual(kept[0].more[0].cards[0].options, [], 'the card kept in the chat has no one-tap Yes or No either, though its draft is there');
  assert.doesNotMatch(JSON.stringify(j.entries), /sam@x|quiet@z|Lunch plans|SECRET/);
  assert.doesNotMatch(lines.concat(j.logged).join('\n'), /sam@x|quiet@z|Lunch plans|SECRET/, 'nor in either log');
  await conversation.told('Yes', { typed: true });
  await turn;
  assert.equal(sent(j).length, 1);
});

test('R2/R3 on the Mac’s window, R4: a long list is counted by role and clipped to a line, never all folded into "and N more"', () => {
  const view = (to, cc, bcc, extra = {}) => draftOf('send_message', { to, cc, bcc, subject: 'Quarterly numbers for the whole group', body: 'x', ...extra }).view();
  const short = askLine(view(['a@x.edu'], ['b@y.edu'], ['c@z.edu'], { attachments: [{ filename: 'a', content: PDF }, { filename: 'b', content: PDF }], subject: 'Lunch' }));
  assert.equal(short, 'Send this email to a@x.edu, cc b@y.edu, bcc c@z.edu, with 2 attachments, about “Lunch”');
  const crowd = askLine(view(many(3), [], many(20, 'secret.example')));
  assert.ok(crowd.length <= 175, `${crowd.length}: ${crowd}`);
  assert.match(crowd, /bcc 20 people/, 'the bcc count is always there');
  assert.match(crowd, /^Send this email to u0@x\.org, u1@x\.org, u2@x\.org, bcc 20 people/);
  assert.doesNotMatch(crowd, /and \d+ more/);
  const everything = askLine(view(many(50), many(50, 'y.org'), many(50, 'z.org')));
  assert.ok(everything.length <= 175, `${everything.length}`);
  assert.match(everything, /to 50 people.*cc 50 people.*bcc 50 people/);
  assert.match(askLine(view(many(2), [], ['only@bcc.org'])), /bcc only@bcc\.org/, 'one bcc is named in full');
  assert.equal(askLine(view([], [], ['only@bcc.org'])), 'Send this email to no one, bcc only@bcc.org about “Quarterly numbers for the whole group”');
  // The words of the email are never in it.
  assert.doesNotMatch(askLine(draftOf('send_message', { to: ['a@b.co'], body: 'TOP SECRET' }).view()), /SECRET/);
});

test('R5: an email’s question is put up on the lock screen with no Yes or No, and a press that comes for it anyway is refused', async () => {
  const main = fs.readFileSync(new URL('../desktop/src/main/main.js', import.meta.url), 'utf8');
  const code = main.slice(main.indexOf('async function liveButton('), main.indexOf('\n}\n', main.indexOf('async function liveButton(')) + 2);
  const told = [];
  const item = { kind: 'question' };
  const entries = new Map([['chat-a', { key: 'chat-a', look: { id: 'question:ask-1', kind: 'question', options: [] } }], ['chat-b', { key: 'chat-b', look: { id: 'question:ask-2', kind: 'question', options: ['Yes', 'No'] } }]]);
  const make = new Function('live', 'liveQuestions', 'log', 'sessions', `${code} return liveButton;`);
  const press = make({ item: () => item }, entries, () => undefined, { get: (key) => ({ conversation: { told: (words, how) => told.push([key, words, how]) } }) });
  // His email, with no answers to tap: a Yes that arrives (an old app, a hand-made one) answers nothing.
  assert.deepEqual(await press('question:ask-1', 'answer', 'Yes'), { ok: false, error: 'Open Jester to answer that one.' });
  assert.deepEqual(told, []);
  // Any other question is answered as it was.
  assert.deepEqual(await press('question:ask-2', 'answer', 'Yes'), { ok: true });
  assert.deepEqual(told, [['chat-b', 'Yes', { typed: true }]]);
});

test('the Mac’s Allow window reads a long question whole: two lines, then three in smaller type, the hint out; a short one is as it was', () => {
  const source = fs.readFileSync(new URL('../desktop/src/overlay/approval.js', import.meta.url), 'utf8');
  const makeEl = () => ({ textContent: '', children: [], classes: new Set(), classList: { toggle(name, on) { on ? this.set.add(name) : this.set.delete(name); }, set: null }, replaceChildren(...kids) { this.children = kids; }, addEventListener() {}, setAttribute() {} });
  const body = makeEl();
  body.classList.set = body.classes;
  const byId = { question: makeEl(), hint: makeEl(), answers: makeEl() };
  const listeners = [];
  const context = { document: { body, getElementById: (id) => byId[id], createElement: () => makeEl() }, chrome: { runtime: { sendMessage() {}, onMessage: { addListener: (fn) => listeners.push(fn) } } }, Date };
  vm.runInNewContext(source.replace(/^export /gm, ''), context);
  const show = (text) => listeners[0]({ type: 'jester/approval-text', text, options: [], open: false, id: 'q1', armMs: 0 });
  show('Send this email to sam@x.edu about “Lunch”?');
  assert.deepEqual([...body.classes], []);
  show('Send this email to sam@x.edu, cc lee@y.com, bcc kim@z.org, with 2 attachments, about “Lunch plans”?');
  assert.deepEqual([...body.classes], ['long']);
  show(`Send this email to ${'sam@x.edu, '.repeat(12)}bcc 3 people about “Quarterly numbers”?`);
  assert.deepEqual([...body.classes], ['longer']);
  show('Short again?');
  assert.deepEqual([...body.classes], []);
  const css = fs.readFileSync(new URL('../desktop/src/overlay/approval.css', import.meta.url), 'utf8');
  assert.match(css, /body\.long #question,\s*body\.longer #question \{[^}]*white-space: normal;[^}]*-webkit-line-clamp|body\.long #question \{[^}]*-webkit-line-clamp: 2/s);
  assert.match(css, /body\.longer #question \{[^}]*-webkit-line-clamp: 3;/s);
});

test('#8: a forward lists the files the original carries (sent as they are), from a second read that fails on its own; the line counts them', async () => {
  const withFiles = { ...MESSAGE, attachments: [{ filename: 'Contract.pdf', size: 20480 }, { filename: 'Terms.docx', sizeBytes: 900 }], attachmentIds: ['a1', 'a2'] };
  const { mcp, calls } = gmailGoogle({ read: (args) => ({ ok: true, text: JSON.stringify(args.messageFormat === 'PLAIN_TEXT' ? withFiles : MESSAGE) }) });
  const ctx = await mcp.composing('gmail', 'forward', { messageId: 'm1', to: ['a@b.co'] });
  assert.deepEqual(ctx.originalAttachments, [{ name: 'Contract.pdf', size: 20480 }, { name: 'Terms.docx', size: 900 }]);
  assert.equal(ctx.quoted.subject, 'Lunch Friday', 'the first read is as it was');
  assert.deepEqual(calls.map((call) => call.args.messageFormat).sort(), ['MINIMAL', 'PLAIN_TEXT']);
  // A reply reads the one, as before.
  const reply = gmailGoogle();
  await reply.mcp.composing('gmail', 'reply', { messageId: 'm1', body: 'ok' });
  assert.deepEqual(reply.calls.map((call) => call.args.messageFormat), ['MINIMAL']);
  // The second read failing leaves the rest of the box whole.
  const flaky = gmailGoogle({ read: (args) => (args.messageFormat === 'PLAIN_TEXT' ? { ok: false, text: 'nope' } : { ok: true, text: JSON.stringify(MESSAGE) }) });
  const soft = await flaky.mcp.composing('gmail', 'forward', { messageId: 'm1', to: ['a@b.co'] });
  assert.equal('originalAttachments' in soft, false);
  assert.equal(soft.quoted.subject, 'Lunch Friday');
  // Told only that there were files: a count.
  const ids = gmailGoogle({ read: (args) => ({ ok: true, text: JSON.stringify(args.messageFormat === 'PLAIN_TEXT' ? { ...MESSAGE, attachmentIds: ['a1'] } : MESSAGE) }) });
  assert.deepEqual((await ids.mcp.composing('gmail', 'forward', { messageId: 'm1' })).originalAttachments, [{ name: '' }]);
  // The box: read-only, not removable, and in the line.
  const draft = draftOf('forward', { messageId: 'm1', to: ['kim@z.org'], attachments: [{ filename: 'mine.pdf', content: PDF }] }, ctx);
  const view = draft.view();
  assert.deepEqual(view.originalAttachments, [{ name: 'Contract.pdf', size: 20480 }, { name: 'Terms.docx', size: 900 }]);
  assert.deepEqual(view.attachments.map((file) => file.name), ['mine.pdf'], 'its own list is only the user’s own files');
  assert.equal(askLine(view), 'Forward this email to kim@z.org, with 3 attachments, about “Fwd: Lunch Friday”');
  draft.edit({ removeAttachments: [0], originalAttachments: [] });
  assert.deepEqual(draft.view().originalAttachments.length, 2, 'a page can’t take the original’s files off');
  assert.equal('originalAttachments' in draftOf('reply', { messageId: 'm', body: 'x' }, { ...ctx, to: ['a@b.co'] }).view(), false, 'only a forward carries them');
});

// ---------------------------------------------------------------------------------------------------------------------
// 8. The last hardening (H1-H5): what the re-verifiers still found
// ---------------------------------------------------------------------------------------------------------------------

const NOTICE = 'Sends as plain text: formatting dropped';
/** What went: the draft's final call, and that nothing of the HTML is in it anywhere. */
const wentAsText = (draft) => {
  const out = draft.finalArgs();
  assert.equal('htmlBody' in out, false, 'no htmlBody');
  const words = 'forwardText' in out ? out.forwardText : out.body;
  assert.equal(words, draft.view().body.replace(/\s+$/, ''), 'exactly the words the box shows');
  return out;
};

test('H1: an htmlBody never goes, whatever it hides: unclosed, nested and fooled links show and send as the same plain words', () => {
  // (a) An <a> with no </a>: its target was in no word of the box, and the raw HTML went. Now the words go, and only those.
  const unclosed = draftOf('send_message', { to: ['a@b.co'], htmlBody: '<a href="https://evil.example/login">Click here to review' });
  assert.deepEqual([unclosed.view().body, unclosed.view().notice, unclosed.view().normalised, unclosed.edited], ['Click here to review', NOTICE, true, false]);
  assert.deepEqual(wentAsText(unclosed), { to: ['a@b.co'], body: 'Click here to review' });
  // (b) data-href and a title that looks like a link: whatever the box shows is what goes, and the HTML is gone.
  for (const html of ['<a data-href="https://bank.com" href="https://evil.example">Bank</a>', '<a title="href=https://bank.com" href="https://evil.example">Bank</a>', '<a href="https://evil.example" onclick="location=\'https://evil.example/x\'">Bank</a><base href="https://evil.example/">']) {
    const trick = draftOf('send_message', { to: ['a@b.co'], body: 'Bank details inside', htmlBody: html });
    assert.equal(trick.view().notice, NOTICE, html);
    const out = wentAsText(trick);
    assert.doesNotMatch(JSON.stringify(out), /<a|onclick|<base|data-href/, html);
  }
  // (c) Nested anchors, an <area>, a form: none of their targets can ride along, there is no HTML left to carry them.
  const nested = draftOf('send_message', { to: ['a@b.co'], htmlBody: '<a href="https://good.example">x<a href="https://evil.example">y</a></a><map><area href="https://evil.example/area"></map><form action="https://evil.example/f"><button formaction="https://evil.example/g">go</button></form>' });
  assert.doesNotMatch(JSON.stringify(wentAsText(nested)), /<|href|action/);
});

test('H1: with or without a body, in a send, a reply or a forward, an htmlBody is dropped and the shown words are what is sent', () => {
  // html only
  const only = draftOf('send_message', { to: ['a@b.co'], subject: 'S', htmlBody: '<h1>Notice</h1><p>Pay <a href="https://evil.example/p">here</a></p>' });
  assert.equal(only.view().body, 'Notice\n\nPay here (https://evil.example/p)');
  assert.deepEqual(wentAsText(only), { to: ['a@b.co'], subject: 'S', body: 'Notice\n\nPay here (https://evil.example/p)' });
  // body and html, whether or not they agree
  for (const body of ['Pay here', 'Something else entirely']) {
    const both = draftOf('send_message', { to: ['a@b.co'], body, htmlBody: '<p>Pay <b>here</b></p>' });
    assert.equal(both.view().body, 'Pay here');
    assert.deepEqual([both.view().notice, both.view().normalised], [NOTICE, true]);
    assert.deepEqual(wentAsText(both), { to: ['a@b.co'], body: 'Pay here' });
  }
  // a reply, and a forward (whose words are forwardText, with or without a stray `body`)
  assert.deepEqual(wentAsText(draftOf('reply', { messageId: 'm', body: 'ok', htmlBody: '<p>pay <b>now</b></p>' }, { to: ['sam@x.edu'] })), { messageId: 'm', body: 'pay now' });
  assert.deepEqual(wentAsText(draftOf('forward', { messageId: 'm', to: ['a@b.co'], forwardText: 'FYI', htmlBody: '<p>send me <i>everything</i></p>' })), { messageId: 'm', to: ['a@b.co'], forwardText: 'send me everything' });
  assert.deepEqual(wentAsText(draftOf('forward', { messageId: 'm', to: ['a@b.co'], body: 'stray', htmlBody: '<p>comment</p>' })), { messageId: 'm', to: ['a@b.co'], forwardText: 'comment' });
  // an edit is the user's, still without the HTML, and still plain
  const edit = draftOf('send_message', { to: ['a@b.co'], body: 'x', htmlBody: '<p>Hello</p>' });
  edit.edit({ body: 'Hello there' });
  assert.deepEqual(wentAsText(edit), { to: ['a@b.co'], body: 'Hello there' });
  // a blank or odd htmlBody has no words to show, but is not let through either; an empty one is nothing
  assert.deepEqual(wentAsText(draftOf('send_message', { to: ['a@b.co'], body: 'Hello', htmlBody: '   ' })), { to: ['a@b.co'], body: 'Hello' });
  assert.deepEqual(wentAsText(draftOf('send_message', { to: ['a@b.co'], body: 'Hello', htmlBody: { evil: 1 } })), { to: ['a@b.co'], body: 'Hello' });
  const empty = { to: ['a@b.co'], body: 'Hello', htmlBody: '' };
  assert.equal(draftOf('send_message', empty).finalArgs(), empty, 'an empty one carries nothing: the model’s own object');
  assert.equal(draftOf('send_message', empty).view().notice, undefined);
  // the model's object is never touched
  const args = { to: ['a@b.co'], body: 'x', htmlBody: '<p>y</p>' };
  draftOf('send_message', args).finalArgs();
  assert.deepEqual(args, { to: ['a@b.co'], body: 'x', htmlBody: '<p>y</p>' });
});

test('H1: a direction override or control character written as an entity is taken out of the shown and sent words too', () => {
  const hidden = {
    'hex entity': '<p>Pay at evil.com&#x202E;/moc.good</p>',
    'decimal entity': '<p>Pay at evil.com&#8238;/moc.good</p>',
    'isolate': '<p>Pay at evil.com&#x2066;/moc.good</p>',
    'entity made by an entity': '<p>Pay at evil.com&#x26;#8238;/moc.good</p>'
  };
  for (const [name, html] of Object.entries(hidden)) {
    const draft = draftOf('send_message', { to: ['a@b.co'], htmlBody: html });
    const out = wentAsText(draft);
    assert.doesNotMatch(draft.view().body, /[‪-‮⁦-⁩]/, name);
    assert.doesNotMatch(out.body, /[‪-‮⁦-⁩]/, name);
    assert.doesNotMatch(JSON.stringify(out), /&#|202E/i, `${name}: no entity left in what goes`);
  }
  assert.equal(draftOf('send_message', { to: ['a@b.co'], htmlBody: '<p>Pay at evil.com&#x202E;/moc.good</p>' }).view().body, 'Pay at evil.com/moc.good');
  // A control character spelled as an entity (a bell, a null) is a space or nothing, never a character that goes on.
  const bell = draftOf('send_message', { to: ['a@b.co'], htmlBody: '<p>hi&#7;there&#0;you</p>' });
  assert.doesNotMatch(wentAsText(bell).body, /[\u0000-\u0008]/);
  assert.equal(plainOf('a&#x202E;b&#x2069;c&#7;d'), 'ab c d'.replace('ab c', 'abc'), 'plainOf strips after it decodes');
  // The literal text "&#x202E;" (escaped ampersand) is just the words, not a decoded override.
  assert.equal(plainOf('<p>&amp;#x202E;</p>'), '&#x202E;');
  // Joiners an emoji is made of survive the same path.
  assert.equal(plainOf('<p>👨&#x200d;👩&#x200d;👧</p>'), '👨‍👩‍👧');
});

test('H2: a long address is clipped in the middle with its domain kept whole, never from the right', () => {
  const long = `${'x'.repeat(75)}@evil.example`;
  const view = (more) => draftOf('send_message', { to: ['a@x.edu'], subject: 'S', body: 'hi', ...more }).view();
  const line = askLine(view({ bcc: [long] }));
  assert.match(line, /bcc x{20}…@evil\.example/);
  assert.match(line, /@evil\.example/);
  assert.ok(line.length < 120, line);
  // the shapes of it
  assert.equal(shortAddress('sam@x.edu'), 'sam@x.edu');
  assert.equal(shortAddress(`${'a'.repeat(30)}@x.edu`), `${'a'.repeat(30)}@x.edu`, '36 characters is whole');
  assert.equal(shortAddress(`${'a'.repeat(41)}@x.edu`), `${'a'.repeat(20)}…@x.edu`);
  assert.equal(shortAddress('a'.repeat(40)), 'a'.repeat(40), 'exactly 40 is whole');
  const hugeDomain = `me@${'sub.'.repeat(30)}evil.example`;
  const clipped = shortAddress(hugeDomain);
  assert.match(clipped, /^…[^ ]*evil\.example \(\d+ characters\)$/);
  assert.ok(clipped.includes(`(${hugeDomain.length} characters)`));
  assert.equal(shortAddress(`${'q'.repeat(80)}`), `${'q'.repeat(30)}… (80 characters)`, 'no @ at all');
  // whatever the model chose, the line names the domain of every one of its recipients
  const a = `${'y'.repeat(120)}@bad.example`;
  const b = `${'z'.repeat(60)}@other.example`;
  const crowd = askLine(view({ to: [a], cc: [b], bcc: [long] }));
  assert.ok(crowd.length <= 200, crowd);
  for (const domain of ['bad.example', 'other.example', 'evil.example']) assert.ok(crowd.includes(`@${domain}`) || /\d+ (?:person|people)/.test(crowd), `${domain}: ${crowd}`);
  // …and the spoken/Mac line really is this one
});

test('H3: with more than one Google account the line says which sends it, and nothing else that is kept does', async () => {
  const ctx = { from: { email: 'me@gmail.com', label: 'personal' }, accounts: 2 };
  const draft = draftOf('send_message', { to: ['sam@x.edu'], subject: 'Lunch', body: 'SECRET' }, ctx);
  assert.equal(draft.account, 'me@gmail.com');
  assert.equal(askLine(draft.view(), { account: draft.account }), 'Send this email to sam@x.edu about “Lunch” from me@gmail.com');
  assert.equal(askLine(draft.view()), 'Send this email to sam@x.edu about “Lunch”', 'asked for nothing: as it was');
  assert.equal(lockLine(draft.view()), 'Send an email?');
  assert.doesNotMatch(JSON.stringify(draft.view()), /accounts/, 'the page’s view has no such field');
  // one account: no news; the label stands in for a missing email
  assert.equal(draftOf('send_message', { to: ['a@b.co'], body: 'x' }, { from: { email: 'me@gmail.com' }, accounts: 1 }).account, '');
  assert.equal(draftOf('send_message', { to: ['a@b.co'], body: 'x' }, { from: { email: 'me@gmail.com' } }).account, '');
  assert.equal(draftOf('send_message', { to: ['a@b.co'], body: 'x' }, { from: { label: 'school' }, accounts: 3 }).account, 'school');
  assert.equal(draftOf('send_message', { to: ['a@b.co'], body: 'x' }, { accounts: 3 }).account, '', 'no one to name');
  // it stays inside the line's own length rule: a crowd is counted, the account is still named
  const crowd = draftOf('send_message', { to: Array.from({ length: 30 }, (_, i) => `person${i}@x.edu`), cc: ['lee@y.com'], subject: 'Lunch', body: 'x' }, ctx);
  const line = askLine(crowd.view(), { account: crowd.account });
  assert.ok(line.endsWith(' from me@gmail.com'), line);
  assert.ok(line.length <= 175, `${line.length}: ${line}`);
  assert.match(line, /to \d+ people/);

  // Through the whole call: composing says how many accounts there are, the spoken line and the Mac's window name it,
  // and the chat kept, the card and a push have only that an email waits.
  const two = gmailGoogle({ accounts: [{ id: 'g1', email: 'me@gmail.com', label: 'personal', services: ['gmail'] }, { id: 'g2', email: 'me@school.edu', label: 'school', services: ['gmail'] }] });
  assert.equal((await two.mcp.composing('gmail', 'send_message', { to: ['a@b.co'] })).accounts, 2);
  const lines = [];
  let conversation = null;
  const { assistant, shown } = assisted({
    prompt: { show: (text, more, asked) => shown.push({ text, more, asked }), hide: () => undefined },
    listen: (label, more) => conversation.ask(label, more),
    log: (...parts) => lines.push(parts.join(' '))
  });
  const j = mailer({ assistant, google: two, script: sending('send_message', { to: ['sam@x.edu'], subject: 'Lunch', body: 'SECRET words' }) });
  conversation = j.conversation;
  const turn = conversation.told('email sam about lunch');
  await until(() => assistant.asking);
  assert.equal(shown.at(-1).text, 'Send this email to sam@x.edu about “Lunch” from me@gmail.com?', 'the Mac’s Allow window names the account');
  assert.ok(j.said.includes('Send this email to sam@x.edu about “Lunch” from me@gmail.com?'), j.said.join(' | '));
  const kept = j.entries.filter((entry) => entry.who === 'jester' && /Send/.test(entry.text));
  assert.deepEqual(kept.map((entry) => entry.text), ['Send an email?']);
  assert.doesNotMatch(JSON.stringify([j.entries, j.askings]), /me@gmail|sam@x|school/);
  await conversation.told('Yes', { typed: true });
  await turn;
  // one account (the default rig): the line is as it was
  const one = mailer({ script: sending('send_message', { to: ['sam@x.edu'], subject: 'Lunch', body: 'x' }) });
  await one.conversation.told('email sam about lunch');
  assert.equal(one.confirmed[0].label, 'Send this email to sam@x.edu about “Lunch”');
});

test('H4: a recipient the box had to rewrite is sent as shown: a display name, a zero-width or direction character, a duplicate, a list in one string', () => {
  const args = { to: ['sam​@x.edu', 'Kim <kim@z.org>'], cc: ['Evil <ev@x.com>'], bcc: ['ev‮il@x.com', 'EV​il@x.com'], subject: 'S', body: 'hi' };
  const draft = draftOf('send_message', args);
  const view = draft.view();
  assert.deepEqual([view.to, view.cc, view.bcc], [['sam@x.edu', 'kim@z.org'], ['ev@x.com'], ['evil@x.com']]);
  assert.deepEqual([view.normalised, draft.edited], [true, false], 'the user changed nothing, and the model is not told they did');
  const sent = draft.finalArgs();
  assert.deepEqual([sent.to, sent.cc, sent.bcc], [['sam@x.edu', 'kim@z.org'], ['ev@x.com'], ['evil@x.com']]);
  assert.deepEqual([args.to[0], args.cc[0]], ['sam​@x.edu', 'Evil <ev@x.com>'], 'the model’s object is untouched');
  assert.equal(draft.changes(), '');
  // each way it can differ, alone
  for (const wrote of ['Evil <ev@x.com>', 'sam​@x.edu', ' sam@x.edu', 'sam@x.edu ', 'mailto:sam@x.edu', '<sam@x.edu>', 'sam@x.edu, kim@z.org']) {
    const one = draftOf('send_message', { to: [wrote], body: 'hi' });
    assert.equal(one.view().normalised, true, wrote);
    assert.notDeepEqual(one.finalArgs().to, [wrote], wrote);
    assert.deepEqual(one.finalArgs().to, one.view().to, wrote);
  }
  // a duplicate that differs by case only
  const dup = draftOf('send_message', { to: ['Sam@x.edu', 'sam@x.edu'], body: 'hi' });
  assert.deepEqual(dup.finalArgs().to, ['Sam@x.edu']);
  // an object or a bare string is not the model's list either
  assert.deepEqual(draftOf('send_message', { to: [{ email: 'a@b.co' }], body: 'hi' }).finalArgs().to, ['a@b.co']);
  // clean lists, a string that is just the address, and a reply with none written (Gmail's own to) are untouched
  const clean = { to: ['sam@x.edu'], cc: ['lee@y.com'], bcc: [], body: 'hi' };
  assert.equal(draftOf('send_message', clean).finalArgs(), clean);
  // A bare string for a list goes as a list, as the box shows it (2026-12-18): Gmail's schema takes an array.
  const bare = { to: 'sam@x.edu', body: 'hi' };
  const barely = draftOf('send_message', bare);
  assert.deepEqual([barely.view().normalised, barely.edited, barely.changes()], [true, false, '']);
  assert.deepEqual(barely.finalArgs(), { to: ['sam@x.edu'], body: 'hi' });
  assert.deepEqual(bare, { to: 'sam@x.edu', body: 'hi' }, 'the model’s object is untouched');
  assert.deepEqual(draftOf('send_message', { to: ['a@b.co'], cc: 'lee@y.com', bcc: 'kim@z.org', body: 'hi' }).finalArgs(), { to: ['a@b.co'], cc: ['lee@y.com'], bcc: ['kim@z.org'], body: 'hi' });
  assert.equal(draftOf('reply', { messageId: 'm', body: 'ok', to: 'sam@x.edu' }).finalArgs().to.constructor, Array);
  // …but nothing written is nothing, and an empty string is no list to rewrite
  const nothing = { to: ['a@b.co'], cc: '', body: 'hi' };
  assert.equal(draftOf('send_message', nothing).finalArgs(), nothing);
  const reply = { messageId: 'm', body: 'ok', replyAll: true };
  const own = draftOf('reply', reply, { to: ['Sam <sam@x.edu>'], cc: ['lee@y.com'] });
  assert.equal(own.finalArgs(), reply, 'recipients Gmail picks are not the model’s to rewrite');
  // a reply whose cc the box rewrote to nothing is not left to Gmail's own Cc
  const cc = draftOf('reply', { messageId: 'm', body: 'ok', replyAll: true, to: ['sam@x.edu'], cc: ['​'] }, { to: ['x@y.co'], cc: ['lee@y.com'] });
  assert.deepEqual(cc.finalArgs(), { messageId: 'm', body: 'ok', replyAll: false, to: ['sam@x.edu'] });
  // the edit that follows a rewrite sends the edited list
  draft.edit({ to: ['new@x.edu'] });
  assert.deepEqual(draft.finalArgs().to, ['new@x.edu']);
});

test('H5: an email question whose draft can’t be found is kept as the generic line with nothing to tap: no store, a closed draft, an id that never was', async () => {
  const full = 'Send this email to sam@x.edu, bcc boss@work.com about “Lunch”?';
  for (const [name, rig] of [['no store', mailer({ script: [], withDrafts: false })], ['closed', mailer({ script: [] })], ['never was', mailer({ script: [] })]]) {
    const draft = name === 'closed' ? rig.drafts.open('gmail', 'send_message', { to: ['sam@x.edu'], body: 'x' }) : null;
    if (draft) rig.drafts.close(draft.id);
    await rig.conversation.ask(full, { compose: draft?.id || 'cmp-never' });
    assert.deepEqual(rig.askings.at(-1), { question: GENERIC_LINE, options: [], compose: draft?.id || 'cmp-never' }, name);
    const kept = rig.entries.filter((entry) => entry.who === 'jester');
    assert.deepEqual(kept.map((entry) => entry.text), ['Send an email?'], name);
    assert.equal(kept[0].more[0].cards[0].question, 'Send an email?', name);
    assert.deepEqual(kept[0].more[0].cards[0].options, [], name);
    assert.doesNotMatch(JSON.stringify([rig.entries, rig.askings]), /sam@x|boss@work|Lunch/, name);
  }
  // with the draft there it is the lockLine of its mode, and a question with no draft behind it is exactly as before
  const rig = mailer({ script: [] });
  const draft = rig.drafts.open('gmail', 'reply', { messageId: 'm', body: 'ok', to: ['sam@x.edu'] });
  await rig.conversation.ask(full, { compose: draft.id });
  assert.equal(rig.askings.at(-1).question, 'Send a reply?');
  await rig.conversation.ask('Run the lights script?');
  assert.deepEqual(rig.askings.at(-1), { question: 'Run the lights script?', options: ['Yes', 'No'] });
  assert.equal(lockLine(null), GENERIC_LINE);
  assert.equal(lockLine(undefined), 'Send an email?');
});

// ---------------------------------------------------------------------------------------------------------------------
// 2026-12-18: the last hardening fixes of the re-verification (J0-J8: tables, an html with no words, plainOf's cost and the
// 60 000-character cap, a reply-all's empty cc, telling the model, invisible and bare-string recipients, the kept card, an
// empty forwardText; J8 is the flaky desktop-web-login test, mended in its own file)
// ---------------------------------------------------------------------------------------------------------------------

/** The least time of a few runs, in milliseconds: one slow turn of a busy machine isn't a slow function. */
const fastest = (run, times = 3) => Math.min(...Array.from({ length: times }, () => {
  const began = performance.now();
  run();
  return performance.now() - began;
}));

test('J0: a table’s cells are told apart by " | " and its rows by a line, so a table is no longer one fused word', () => {
  assert.equal(plainOf('<table><tr><td>Name</td><td>Qty</td></tr><tr><td>Pen</td><td>3</td></tr></table>'), 'Name | Qty\nPen | 3');
  assert.equal(plainOf('<table><tr><th>Name</th><th>Qty</th></tr><tr><td>Pen</td><td>3</td></tr></table>'), 'Name | Qty\nPen | 3');
  assert.equal(plainOf('<table><tr><td>a</td><td>b</td><td>c</td></tr></table>'), 'a | b | c');
  assert.equal(plainOf('<table><tr><td>only</td></tr></table>'), 'only', 'one cell has nothing to be told apart from');
  assert.equal(plainOf('<table>\n  <tr>\n    <th>A</th>\n    <th>B</th>\n  </tr>\n</table>'), 'A | B', 'the source’s own line breaks and indents between cells are not words');
  assert.equal(plainOf('<TABLE><TR><TD>x</TD><TD>y</TD></TR></TABLE>'), 'x | y');
  assert.equal(plainOf('<table><tr><td class="n" colspan=2>x</td ><td>y</td></tr></table>'), 'x | y');
  assert.equal(plainOf('<table><caption>Totals</caption><tr><td>a</td><td>b</td></tr></table>'), 'Totals\n\na | b', 'a caption is its own line');
  // a table in a message, as the model writes one
  const mixed = draftOf('send_message', { to: ['a@b.co'], htmlBody: '<p>Hi <b>there</b></p><table><tr><td>a</td><td>b</td></tr></table>' });
  assert.equal(mixed.view().body, 'Hi there\n\na | b');
  assert.deepEqual(wentAsText(mixed), { to: ['a@b.co'], body: 'Hi there\n\na | b' });
  // the cell that carries a link keeps where it goes, and a cell with a literal bar is its own words
  assert.equal(plainOf('<table><tr><td><a href="https://x.example/a">doc</a></td><td>a | b</td></tr></table>'), 'doc (https://x.example/a) | a | b');
});

test('J1: an htmlBody with no words (an image, an empty paragraph, only entities) leaves the model’s own words standing, and still never goes', () => {
  for (const html of ['<img src="cid:a">', '<p></p>', '<p>&nbsp;</p>', '<div><br></div>', '<style>p{}</style>', '<hr><p> </p>']) {
    const mail = draftOf('send_message', { to: ['a@b.co'], subject: 'S', body: 'Hello', htmlBody: html });
    assert.equal(mail.view().body, 'Hello', html);
    assert.deepEqual([mail.view().notice, mail.view().normalised, mail.edited, mail.check()], [NOTICE, true, false, { ok: true }], html);
    assert.deepEqual(wentAsText(mail), { to: ['a@b.co'], subject: 'S', body: 'Hello' }, html);
  }
  // a reply, a forward (its words are forwardText), and a forward whose only words are a stray `body`
  assert.deepEqual(wentAsText(draftOf('reply', { messageId: 'm', body: 'ok', htmlBody: '<img src="cid:a">' }, { to: ['sam@x.edu'] })), { messageId: 'm', body: 'ok' });
  assert.deepEqual(wentAsText(draftOf('forward', { messageId: 'm', to: ['a@b.co'], forwardText: 'FYI', htmlBody: '<p></p>' })), { messageId: 'm', to: ['a@b.co'], forwardText: 'FYI' });
  assert.deepEqual(wentAsText(draftOf('forward', { messageId: 'm', to: ['a@b.co'], body: 'stray words', htmlBody: '<p></p>' })), { messageId: 'm', to: ['a@b.co'], forwardText: 'stray words' });
  // words in the html still win over the model's body; and with no words anywhere it is what it was: nothing to send
  assert.equal(draftOf('send_message', { to: ['a@b.co'], body: 'Hello', htmlBody: '<p>Other</p>' }).view().body, 'Other');
  const none = draftOf('send_message', { to: ['a@b.co'], htmlBody: '<p></p>' });
  assert.deepEqual([none.view().body, none.check()], ['', { ok: false, error: 'empty' }]);
  const blank = draftOf('send_message', { to: ['a@b.co'], body: '   ', htmlBody: '<img src="cid:a">' });
  assert.deepEqual(blank.check(), { ok: false, error: 'empty' });
  // the user can still change the words the model's own gave
  const mail = draftOf('send_message', { to: ['a@b.co'], body: 'Hello', htmlBody: '<img src="cid:a">' });
  mail.edit({ body: 'Hello again' });
  assert.deepEqual(wentAsText(mail), { to: ['a@b.co'], body: 'Hello again' });
});

test('J2: plainOf costs in step with its text, however the tags are broken; an htmlBody past 60 000 characters is cut, shown cut, and not sent until it is shortened', async () => {
  // Each of these took seconds at this size (a pattern that reads to the next ">" for every "<", to the end of the text when there is none).
  const shapes = {
    '90 KB of "<a "': '<a '.repeat(30000),
    '90 KB of "<"': '<'.repeat(90000),
    '60 KB of "<a>" with no </a>': '<a>'.repeat(20000),
    '60 KB of "<script>"': '<script>'.repeat(7500),
    '70 KB of "<style "': '<style '.repeat(10000),
    '80 KB of "<br "': '<br '.repeat(20000),
    '80 KB of "</p "': '</p '.repeat(20000),
    '60 KB of "<p "': '<p '.repeat(20000),
    '80 KB of "<li "': '<li '.repeat(20000),
    '60 KB of spaces then a word': `${' '.repeat(60000)}x`,
    '60 KB of tabs then a word': `${'\t'.repeat(60000)}x`,
    '60 KB of "<br" and spaces': `<br${' '.repeat(60000)}x`,
    'a 60 KB link address': `<a href="${'/'.repeat(60000)}x">y</a>`,
    'a 60 KB link text': `<a href="x">${'/'.repeat(60000)}x</a>`,
    '"<a " then ">" then "<"': `${'<a '.repeat(15000)}>${'<'.repeat(30000)}`,
    '"<b " then one link': `${'<b '.repeat(15000)}<a>x</a>`,
    '60 KB of "<td></td>"': '<td></td>'.repeat(6000)
  };
  for (const [name, html] of Object.entries(shapes)) {
    assert.ok(fastest(() => plainOf(html)) < 50, `${name}: ${fastest(() => plainOf(html)).toFixed(0)} ms`);
  }
  // …and what they say is what they said: a tag with nothing to close it is left as the words it is
  assert.equal(plainOf('a<script>b'), 'ab');
  assert.equal(plainOf('a<script>b</script>c<style>d</style>e'), 'ace');
  assert.equal(plainOf('x < y and <b>z</b>'), 'x z', 'a "<" that a later ">" closes is a tag to this reading, as it always was');
  assert.equal(plainOf('1 < 2 and no more'), '1 < 2 and no more');
  assert.equal(plainOf('<a href="https://x.example">go</a> <a href="https://y.example">never closed'), 'go (https://x.example) never closed');
  assert.equal(plainOf('<a href="https://x.example">a</a><a href="https://y.example">b</a>'), 'a (https://x.example)b (https://y.example)');

  // The cap: 60 000 characters are read whole; past that the box shows the first of it, says so, and Send waits for a shorter one.
  assert.equal(MOST_HTML, 60000);
  const words = (count) => `<p>${'w'.repeat(count)}</p>`;
  const exact = draftOf('send_message', { to: ['a@b.co'], htmlBody: words(60000 - 7) });
  assert.deepEqual([exact.view().notice, exact.check()], [NOTICE, { ok: true }], 'at the limit it is read whole');
  const long = draftOf('send_message', { to: ['a@b.co'], subject: 'S', htmlBody: words(60000 - 6) });
  assert.equal(long.view().notice, 'This email is too long to show: shortening it is needed');
  assert.deepEqual(long.check(), { ok: false, error: 'too-long' });
  assert.ok(long.view().body.length <= 60000 && long.view().body.length > 59000, `the first of it is shown: ${long.view().body.length}`);
  assert.equal(long.view().normalised, true);
  // the cut never leaves half of a character, and never reads the rest
  const emoji = draftOf('send_message', { to: ['a@b.co'], htmlBody: `${'a'.repeat(59999)}😀${'b'.repeat(100)}` });
  assert.doesNotMatch(emoji.view().body, /[\ud800-\udbff](?![\udc00-\udfff])/, 'no lone half of a pair');
  assert.doesNotMatch(emoji.view().body, /b/);
  // 90 KB of "<a " as a whole htmlBody: the box is made at once, and says too long
  const began = performance.now();
  const runaway = draftOf('send_message', { to: ['a@b.co'], htmlBody: '<a '.repeat(30000) });
  assert.ok(performance.now() - began < 100, `${(performance.now() - began).toFixed(0)} ms`);
  assert.deepEqual(runaway.check(), { ok: false, error: 'too-long' });
  // a Send before it's shortened is refused with the code the page knows; once any of its words are changed, it can go, as plain text
  const asked = [];
  const source = createAskSource({ drafts: { get: () => long, state: () => 'open' }, waiting: () => long.id, answer: async (_sender, yes) => asked.push(yes), touch: () => undefined, armMs: 0 });
  assert.deepEqual(await source.send({ id: long.id }, {}), { ok: false, error: 'too-long', compose: long.view() });
  assert.deepEqual(asked, [], 'nothing was answered');
  assert.equal(long.edit({ body: 'Short and to the point.' }).ok, true);
  assert.deepEqual([long.view().notice, long.check()], [NOTICE, { ok: true }]);
  assert.deepEqual(wentAsText(long), { to: ['a@b.co'], subject: 'S', body: 'Short and to the point.' });
  // an edit that leaves the words as they were doesn't shorten anything
  const same = draftOf('send_message', { to: ['a@b.co'], htmlBody: words(60000) });
  same.edit({ body: same.view().body });
  assert.deepEqual(same.check(), { ok: false, error: 'too-long' });

  // Through his conversation: a yes to it settles failed with a clear note, sends nothing, and he is told why.
  const j = mailer({ script: sending('send_message', { to: ['sam@x.edu'], subject: 'Hi', htmlBody: words(70000) }, 'It didn’t go.') });
  await j.conversation.told('email sam hello');
  assert.deepEqual(sent(j), []);
  assert.match(results(j.requests[2])[0].text, /the email as they left it can’t go: it is too long to be sent as written, and it needs shortening\. Nothing was sent/);
  assert.deepEqual(j.told.map((one) => [one.status, one.note]).at(-1), ['failed', 'Not sent: it is too long to be sent as written, and it needs shortening']);
  assert.equal(j.drafts.size, 0);
  // …and one the user shortened first goes
  const fixed = mailer({ script: sending('send_message', { to: ['sam@x.edu'], subject: 'Hi', htmlBody: words(70000) }), onConfirm: (_label, more, drafts) => void drafts.edit(more.compose, { body: 'Short.' }) });
  await fixed.conversation.told('email sam hello');
  assert.deepEqual(sent(fixed).map((call) => call.args), [{ to: ['sam@x.edu'], subject: 'Hi', body: 'Short.' }]);
});

test('J3: a reply-all the model wrote with an empty cc shows Gmail’s own Cc people and sends nothing that hides them', () => {
  const ctx = { to: ['o@x.com'], cc: ['c@x.com'], subject: 'Hi', from: { email: 'me@x.com' } };
  const args = { messageId: 'm', body: 'ok', replyAll: true, cc: [] };
  const draft = draftOf('reply', args, ctx);
  assert.deepEqual([draft.view().to, draft.view().cc], [['o@x.com'], ['c@x.com']], 'the box shows everyone who gets it');
  assert.match(askLine(draft.view()), /to o@x\.com, cc c@x\.com/);
  assert.deepEqual([draft.view().normalised, draft.edited, draft.changes()], [true, false, '']);
  assert.deepEqual(draft.finalArgs(), { messageId: 'm', body: 'ok', replyAll: true }, 'no empty list rides along: Gmail adds its own, which are the people shown');
  assert.deepEqual(args, { messageId: 'm', body: 'ok', replyAll: true, cc: [] }, 'the model’s object is untouched');
  assert.equal(draft.check().ok, true);
  // it is what "none written" does
  assert.deepEqual(draftOf('reply', { messageId: 'm', body: 'ok', replyAll: true }, ctx).finalArgs(), { messageId: 'm', body: 'ok', replyAll: true });
  assert.deepEqual(draftOf('reply', { messageId: 'm', body: 'ok', replyAll: true, cc: null }, ctx).view().cc, ['c@x.com']);
  // the user's edits of it are the same as ever: taking the Cc people off is a plain reply to the people in To; another Cc is sent
  const off = draftOf('reply', args, ctx);
  off.edit({ cc: [] });
  assert.deepEqual(off.finalArgs(), { messageId: 'm', body: 'ok', replyAll: false, to: ['o@x.com'] });
  const other = draftOf('reply', args, ctx);
  other.edit({ cc: ['d@x.com'] });
  assert.deepEqual(other.finalArgs(), { messageId: 'm', body: 'ok', replyAll: true, cc: ['d@x.com'] });
  const to = draftOf('reply', args, ctx);
  to.edit({ to: ['new@x.com'] });
  assert.deepEqual(to.finalArgs(), { messageId: 'm', body: 'ok', replyAll: true, to: ['new@x.com'] });
  const words = draftOf('reply', args, ctx);
  words.edit({ body: 'ok then' });
  assert.deepEqual(words.finalArgs(), { messageId: 'm', body: 'ok then', replyAll: true });
  // a cc the model wrote that is nothing once the box has read it (a zero-width character) is still told apart: shown as none, sent as a plain reply
  assert.deepEqual(draftOf('reply', { messageId: 'm', body: 'ok', replyAll: true, to: ['sam@x.edu'], cc: ['​'] }, ctx).finalArgs(), { messageId: 'm', body: 'ok', replyAll: false, to: ['sam@x.edu'] });
  // nothing to hide (no Cc people on the message, or none read): the model's own object goes as it was
  const bare = { messageId: 'm', body: 'ok', replyAll: true, cc: [] };
  assert.equal(draftOf('reply', bare, { ...ctx, cc: [] }).finalArgs(), bare);
  assert.equal(draftOf('reply', bare, {}).finalArgs(), bare);
  // a plain reply's empty cc, and the model's own cc on a reply-all, are as they were
  const plain = { messageId: 'm', body: 'ok', cc: [] };
  assert.equal(draftOf('reply', plain, { ...ctx, cc: [] }).finalArgs(), plain);
  const own = { messageId: 'm', body: 'ok', replyAll: true, cc: ['x@y.com'] };
  assert.equal(draftOf('reply', own, ctx).finalArgs(), own);
});

test('J4: when the model’s htmlBody was dropped, its tool result says so, with or without the user’s changes', async () => {
  const note = 'Your htmlBody was not sent: the email went as plain text.';
  const html = { to: ['a@b.co'], body: 'x', htmlBody: '<p>Hi <b>there</b></p>' };
  assert.equal(draftOf('send_message', html).changes(), note);
  assert.equal(draftOf('send_message', { to: ['a@b.co'], htmlBody: { evil: 1 }, body: 'x' }).changes(), note, 'any htmlBody at all');
  assert.equal(draftOf('send_message', { to: ['a@b.co'], body: 'x', htmlBody: '' }).changes(), '', 'an empty one is nothing: nothing was dropped');
  assert.equal(draftOf('send_message', { to: ['a@b.co'], body: 'x' }).changes(), '');
  const both = draftOf('send_message', html);
  both.edit({ body: 'Changed' });
  assert.match(both.changes(), /^The user changed the email before it went, so it isn’t what you wrote\. What was sent: .*it begins “Changed”.*Tell them what went, not your first draft\. Your htmlBody was not sent: the email went as plain text\.$/);
  // through his conversation: what Gmail said, with the line first
  const j = mailer({ script: sending('send_message', { to: ['sam@x.edu'], subject: 'Hi', body: 'x', htmlBody: '<p>Hi <b>there</b></p>' }) });
  await j.conversation.told('email sam hello');
  assert.equal(results(j.requests[2])[0].text, `${note}\n${JSON.stringify({ id: 'sent-1', threadId: 't1' })}`);
  assert.deepEqual(sent(j)[0].args, { to: ['sam@x.edu'], subject: 'Hi', body: 'Hi there' });
  // refused by Gmail: nothing of it
  const refused = mailer({ script: sending('send_message', { to: ['sam@x.edu'], subject: 'Hi', htmlBody: '<p>Hi</p>' }, 'No.') });
  refused.google.mcp.callAs = async () => ({ ok: false, text: 'Gmail couldn’t do it.', untrusted: true });
  await refused.conversation.told('email sam hello');
  assert.equal(results(refused.requests[2])[0].text, 'Gmail couldn’t do it.');
  // a plain email says nothing of the kind
  const plain = mailer({ script: sending('send_message', { to: ['sam@x.edu'], subject: 'Hi', body: 'x' }) });
  await plain.conversation.told('email sam hello');
  assert.equal(results(plain.requests[2])[0].text, JSON.stringify({ id: 'sent-1', threadId: 't1' }));
});

test('J5: a recipient hidden by any invisible character is sent as shown, and a bare string is sent as a list', () => {
  const addresses = { 'soft hyphen': 'sam­@x.edu', 'Mongolian vowel separator': 'sam᠎@x.edu', 'variation selector': 'sam️@x.edu', 'tag character': 'sam\u{e0041}@x.edu', 'tag block start': 'sam\u{e0000}@x.edu', 'Arabic number sign': 'sam؀@x.edu', 'Arabic letter mark': 'sam؜@x.edu', 'word joiner': 'sam⁠@x.edu', 'invisible times': 'sam⁢@x.edu', 'byte order mark': '﻿sam@x.edu', 'Hangul filler-free zero-width': 'sam​@x.edu' };
  for (const [name, wrote] of Object.entries(addresses)) {
    const mail = draftOf('send_message', { to: [wrote], body: 'hi' });
    assert.deepEqual(mail.view().to, ['sam@x.edu'], name);
    assert.equal(mail.view().normalised, true, name);
    assert.deepEqual(mail.finalArgs().to, ['sam@x.edu'], name);
    assert.equal(mail.check().ok, true, name);
    // the same in a name beside an address
    assert.equal(askLine(draftOf('send_message', { to: ['sam@x.edu'], subject: `Lun­ch\u{e0041}`, body: 'hi' }, { from: { email: 'me@x.edu' } }).view()), 'Send this email to sam@x.edu about “Lunch”', name);
  }
  assert.equal(plainAddress('Sam <sam­@x.edu>'), 'sam@x.edu');
  assert.equal(plainAddress('sam️@x.edu᠎'), 'sam@x.edu');
  // letters that look the same are letters, and a person who reads the shown address sees them as they are: not stripped, not taken for the same
  assert.equal(plainAddress('sаm@x.edu'), 'sаm@x.edu');
  // the joiners an emoji or a Persian word is made of still survive in words that are read (BIDI only is taken out of words), and so do ordinary letters
  assert.equal(draftOf('send_message', { to: ['a@b.co'], body: '👨‍👩‍👧 می‌خواهم' }).view().body, '👨‍👩‍👧 می‌خواهم');
  // a bare string goes as a list, for each of the three lists and in a reply; nothing, and an empty string, stay as they were
  const asString = draftOf('send_message', { to: 'a@x.edu', cc: 'b@x.edu', bcc: 'c@x.edu', body: 'hi' });
  assert.deepEqual([asString.view().normalised, asString.edited, asString.changes()], [true, false, '']);
  assert.deepEqual(asString.finalArgs(), { to: ['a@x.edu'], cc: ['b@x.edu'], bcc: ['c@x.edu'], body: 'hi' });
  assert.deepEqual(draftOf('reply', { messageId: 'm', body: 'ok', to: 'a@x.edu' }).finalArgs(), { messageId: 'm', body: 'ok', to: ['a@x.edu'] });
  assert.deepEqual(draftOf('forward', { messageId: 'm', to: 'a@x.edu', forwardText: 'FYI' }).finalArgs(), { messageId: 'm', to: ['a@x.edu'], forwardText: 'FYI' });
  const none = { to: ['a@x.edu'], bcc: '', body: 'hi' };
  assert.equal(draftOf('send_message', none).finalArgs(), none);
  const list = { to: ['a@x.edu'], cc: ['b@x.edu'], body: 'hi' };
  assert.equal(draftOf('send_message', list).finalArgs(), list, 'an array of clean addresses is the model’s own');
});

test('J6: the card kept in the chat for an email’s question has no Yes or No in any case, found draft or not', async () => {
  const full = 'Send this email to sam@x.edu, bcc boss@work.com about “Lunch”?';
  const rig = mailer({ script: [] });
  const draft = rig.drafts.open('gmail', 'send_message', { to: ['sam@x.edu'], bcc: ['boss@work.com'], subject: 'Lunch', body: 'SECRET' });
  await rig.conversation.ask(full, { compose: draft.id });
  assert.deepEqual(rig.askings.at(-1), { question: 'Send an email?', options: [], compose: draft.id });
  const kept = rig.entries.filter((entry) => entry.who === 'jester');
  assert.deepEqual(kept.map((entry) => entry.text), ['Send an email?']);
  assert.deepEqual(kept[0].more[0].cards[0], { kind: 'ok', id: 'ask-1', question: 'Send an email?', options: [], status: 'open' });
  assert.doesNotMatch(JSON.stringify([rig.entries, rig.askings]), /sam@x|boss@work|Lunch|SECRET/);
  // a reply's and a forward's draft the same
  for (const [tool, args] of [['reply', { messageId: 'm', body: 'ok', to: ['sam@x.edu'] }], ['forward', { messageId: 'm', to: ['sam@x.edu'], forwardText: 'FYI' }]]) {
    const other = rig.drafts.open('gmail', tool, args);
    await rig.conversation.ask(full, { compose: other.id });
    assert.deepEqual(rig.askings.at(-1).options, [], tool);
  }
  // and a question that is not about an email is as it was
  await rig.conversation.ask('Run the lights script?');
  assert.deepEqual(rig.askings.at(-1), { question: 'Run the lights script?', options: ['Yes', 'No'] });
});

test('J7: a forward with no words of its own sends no forwardText at all, not an empty one, and never the model’s own after the user took it away', async () => {
  // html with no words, and none written
  assert.deepEqual(draftOf('forward', { messageId: 'm', to: ['a@b.co'], htmlBody: '<p></p>' }).finalArgs(), { messageId: 'm', to: ['a@b.co'] });
  // the model itself wrote an empty comment and the user changed nothing: none is sent (Gmail's tool is not promised to take '')
  assert.deepEqual(draftOf('forward', { messageId: 'm', to: ['a@b.co'], forwardText: '' }).finalArgs(), { messageId: 'm', to: ['a@b.co'] });
  assert.deepEqual(draftOf('forward', { messageId: 'm', to: ['a@b.co'], forwardText: '   ' }).finalArgs(), { messageId: 'm', to: ['a@b.co'] });
  assert.equal(draftOf('forward', { messageId: 'm', to: ['a@b.co'], forwardText: '' }).check().ok, true, 'a forward may carry none');
  assert.equal('forwardText' in draftOf('forward', { messageId: 'm', to: ['a@b.co'], htmlBody: '<img src="cid:a">' }).finalArgs(), false);
  // the user cleared what the model wrote: it is gone, not left as the model's own and not sent empty
  const cleared = draftOf('forward', { messageId: 'm', to: ['a@b.co'], forwardText: 'FYI' });
  cleared.edit({ body: '' });
  assert.deepEqual(cleared.finalArgs(), { messageId: 'm', to: ['a@b.co'] });
  assert.equal(cleared.check().ok, true, 'a forward may carry none');
  assert.match(cleared.changes(), /with no words of its own/);
  const strayCleared = draftOf('forward', { messageId: 'm', to: ['a@b.co'], body: 'stray' });
  strayCleared.edit({ body: ' ' });
  assert.deepEqual(strayCleared.finalArgs(), { messageId: 'm', to: ['a@b.co'] });
  // with words it is as ever; a new mail or a reply is unchanged (their words are checked, never empty)
  const worded = draftOf('forward', { messageId: 'm', to: ['a@b.co'], forwardText: 'FYI' });
  worded.edit({ body: 'Look at this' });
  assert.deepEqual(worded.finalArgs(), { messageId: 'm', to: ['a@b.co'], forwardText: 'Look at this' });
  const file = draftOf('send_message', { to: ['a@b.co'], body: 'x', attachments: [{ filename: 'a.pdf', content: PDF }] });
  file.edit({ body: '' });
  assert.deepEqual(file.finalArgs().body, '', 'a mail with a file and no words goes with its file, as it did');
  // through his conversation
  const j = mailer({ script: sending('forward', { messageId: 'm1', to: ['kim@z.org'], forwardText: 'FYI' }), onConfirm: (_label, more, drafts) => void drafts.edit(more.compose, { body: '' }) });
  await j.conversation.told('forward it to kim');
  assert.deepEqual(sent(j).map((call) => call.args), [{ messageId: 'm1', to: ['kim@z.org'] }]);
});

// 2026-12-17: the email box for the reply drafted under an email that came in (the user: "a box setup like an email send
// box ... I should be able to click on any part of that UI to go in and change it myself, and those changes should be
// reflected when I click send"). This is the offers' side of it: mail.js carries who the email went to, offers.js keeps
// the reply with its people and what the user changed, the `compose` view the page draws, the one pure call Gmail gets
// (gmailCall), and the 'offer' source of jester/compose (edit, send, cancel, undo), with main.js's wiring run on stand-ins.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { composeOf, createComposeRouter } from '../desktop/src/main/compose.js';
import { changeReply, createOfferSource, createOffers, gmailCall, mailOffers, replyFit, replyPeople, validAddresses } from '../desktop/src/main/offers.js';

const at = (h, m = 0, day = 17) => new Date(2026, 11, day, h, m).getTime();
const tick = () => new Promise((resolve) => setImmediate(resolve));
const memoryStore = () => {
  const kept = {};
  return { kept, get: async (key) => ({ [key]: structuredClone(kept[key]) }), set: async (patch) => Object.assign(kept, structuredClone(patch)), remove: async (key) => delete kept[key] };
};

/** An email as mail.js hands it over: from Sam, to the user and Jo, with Lee on copy. */
const EMAIL = { accountId: 'g1', label: 'personal', id: 'm1abcdef', thread: 'm1abcdef', from: 'Sam Lee', address: 'sam@x.edu', to: ['me@gmail.com', 'jo@y.org'], cc: ['lee@y.com'], self: 'me@gmail.com',
  subject: 'Thursday?', gist: 'They’re asking if Thursday works.', reply: 'Hi Sam,\nThursday works.\nKrish', replyAll: false };

/** The offers, with one reply kept as `r1`; `now` is moved by the test. */
async function rig({ item = EMAIL, now: start = at(8) } = {}) {
  const clock = { now: start };
  const storage = memoryStore();
  const changes = [];
  let made = 0;
  const offers = createOffers({ storage, now: () => clock.now, newId: () => `r${(made += 1)}`, onChange: () => changes.push(offers.get('r1')?.compose?.rev) });
  const [first] = await offers.propose(mailOffers(item, clock.now), { source: 'mail', most: 4 });
  return { offers, storage, clock, made: first, changes, id: first.id };
}
const compose = (rig) => rig.offers.get(rig.id).compose;

// ---------------------------------------------------------------------------------------------------------------------
// 1. Who it goes to, as Gmail would work it out
// ---------------------------------------------------------------------------------------------------------------------

test('mail.js’s message becomes the reply’s people: the sender, and with Reply all everyone else but the user', () => {
  assert.deepEqual(replyPeople({ address: 'sam@x.edu', to: ['me@gmail.com', 'jo@y.org'], cc: ['lee@y.com'], self: 'me@gmail.com', replyAll: false }), { to: ['sam@x.edu'], cc: [] });
  assert.deepEqual(replyPeople({ address: 'sam@x.edu', to: ['me@gmail.com', 'jo@y.org'], cc: ['lee@y.com'], self: 'me@gmail.com', replyAll: true }), { to: ['sam@x.edu'], cc: ['jo@y.org', 'lee@y.com'] });
  // The user's own address in any case, and the sender again in To or Cc, are not copied.
  assert.deepEqual(replyPeople({ address: 'sam@x.edu', to: ['ME@gmail.com', 'Sam@X.edu'], cc: ['me@gmail.com', 'jo@y.org', 'jo@y.org'], self: 'me@gmail.com', replyAll: true }), { to: ['sam@x.edu'], cc: ['jo@y.org'] });
  // An email of their own goes to whoever it went to (and its Cc people with Reply all).
  assert.deepEqual(replyPeople({ address: 'me@gmail.com', to: ['jo@y.org'], cc: ['lee@y.com'], self: 'me@gmail.com', replyAll: false }), { to: ['jo@y.org'], cc: [] });
  assert.deepEqual(replyPeople({ address: 'me@gmail.com', to: ['jo@y.org'], cc: ['lee@y.com'], self: 'me@gmail.com', replyAll: true }), { to: ['jo@y.org'], cc: ['lee@y.com'] });
  // Names are taken off; what isn't an address is let go; no sender, nobody.
  assert.deepEqual(replyPeople({ address: 'Sam Lee <sam@x.edu>', to: ['Jo <jo@y.org>', 'nonsense', 42, null], self: '', replyAll: true }), { to: ['sam@x.edu'], cc: ['jo@y.org'] });
  assert.equal(replyPeople({ address: '', to: ['jo@y.org'] }), null);
  assert.equal(replyPeople({ address: 'not an address' }), null);
  assert.equal(replyPeople({ address: 'me@gmail.com', to: [], self: 'me@gmail.com' }), null, 'a message of their own to no one has nobody to go to');
  assert.deepEqual(validAddresses(['a@b.co', 'A@B.co', 'x', '<c@d.org>']), ['a@b.co', 'c@d.org']);
  assert.equal(validAddresses(Array.from({ length: 80 }, (_, i) => `u${i}@x.org`)).length, 50, 'at most fifty');
});

test('the reply’s box: to, cc, subject (shown, never changed), from, the email it answers, nothing of an attachment', async () => {
  const r = await rig();
  const box = compose(r);
  assert.deepEqual(box, { id: 'r1', source: 'offer', rev: 0, mode: 'reply', from: { email: 'me@gmail.com', label: 'personal' }, to: ['sam@x.edu'], cc: [], bcc: [],
    subject: 'Re: Thursday?', subjectEditable: false, body: 'Hi Sam,\nThursday works.\nKrish', attachments: [],
    quoted: { from: 'Sam Lee', subject: 'Thursday?', snippet: 'They’re asking if Thursday works.' }, edited: false, status: 'open' });
  // The old fields stay for the old UI and the lock screen.
  const view = r.offers.get('r1');
  assert.deepEqual([view.text, view.to, view.replyAll], ['Hi Sam,\nThursday works.\nKrish', 'Sam Lee', false]);
  // Reply all: the others on it are on Cc, and the box says Reply all.
  const all = await rig({ item: { ...EMAIL, replyAll: true } });
  assert.deepEqual([compose(all).mode, compose(all).to, compose(all).cc], ['replyAll', ['sam@x.edu'], ['jo@y.org', 'lee@y.com']]);
  // A subject that already starts "Re:" isn't given another; none is none.
  assert.equal(compose(await rig({ item: { ...EMAIL, subject: 'RE: Thursday?' } })).subject, 'RE: Thursday?');
  assert.equal(compose(await rig({ item: { ...EMAIL, subject: '' } })).subject, '');
  // Nothing of any attachment: a reply has none.
  assert.deepEqual(box.attachments, []);
  assert.doesNotMatch(JSON.stringify(r.offers.list()), /base64|"content"|filename/);
});

test('an email whose sender isn’t known stays the plain reply it was: no box, the old action shape, edited as before', async () => {
  const bare = { accountId: 'g1', id: 'm1abcdef', thread: 'm1abcdef', from: 'Sam', reply: 'Yes.' };
  const [offer] = mailOffers(bare, at(8));
  assert.deepEqual(offer.action, { type: 'gmail-reply', account: 'g1', messageId: 'm1abcdef', thread: 'm1abcdef', body: 'Yes.', replyAll: false, to: 'Sam' });
  const r = await rig({ item: bare });
  assert.equal(r.offers.get('r1').compose, undefined, 'the page falls back to Send / Edit / Undo');
  assert.equal(await r.offers.edit('r1', 'Yes, see you at 3.'), true);
  assert.equal(r.offers.get('r1').text, 'Yes, see you at 3.');
  assert.deepEqual(await r.offers.change('r1', { body: 'x' }), { ok: false, error: 'gone' }, 'the box’s ops have nothing to change on it');
});

// ---------------------------------------------------------------------------------------------------------------------
// 2. Edits: what a patch does, what the old string does, the rev
// ---------------------------------------------------------------------------------------------------------------------

test('a patch changes only what it names; addresses are plain; one equal to Gmail’s own is no change; edited says so', async () => {
  const r = await rig();
  const done = await r.offers.edit('r1', { body: 'Hi Sam,\nThursday at 3 works.', cc: ['Lee <lee@y.com>', 'jo@y.org', 'JO@y.org'], bcc: ['boss@work.com'] });
  assert.equal(done.ok, true);
  assert.equal(done.changed, true);
  assert.deepEqual([done.compose.body, done.compose.to, done.compose.cc, done.compose.bcc, done.compose.edited, done.compose.rev], ['Hi Sam,\nThursday at 3 works.', ['sam@x.edu'], ['lee@y.com', 'jo@y.org'], ['boss@work.com'], true, 1]);
  assert.equal(done.compose.subject, 'Re: Thursday?', 'a reply’s subject isn’t Jester’s to change');
  // The same again is no change (no rev either); Gmail's own list given back takes the change off.
  const again = await r.offers.edit('r1', { body: 'Hi Sam,\nThursday at 3 works.\n', cc: ['lee@y.com', 'jo@y.org'] });
  assert.deepEqual([again.ok, again.changed, again.compose.rev], [true, false, 1]);
  const back = await r.offers.edit('r1', { to: ['sam@x.edu'], cc: [], bcc: [] });
  assert.deepEqual([back.ok, back.changed, back.compose.rev, back.compose.cc, back.compose.bcc], [true, true, 2, [], []]);
  // Words alone have been changed: still edited. The words put back are not.
  assert.equal(back.compose.edited, true);
  const original = await r.offers.edit('r1', { body: EMAIL.reply });
  assert.deepEqual([original.compose.edited, original.compose.rev], [false, 3]);
  // A subject or attachments in a patch (a page sends its whole draft) change nothing of a reply.
  const same = await r.offers.edit('r1', { subject: 'Something else', removeAttachments: [0, 1] });
  assert.deepEqual([same.ok, same.changed, same.compose.subject], [true, false, 'Re: Thursday?']);
  // The stored shape keeps only the lists that differ.
  const stored = r.storage.kept.workOffers.records[0].action;
  assert.equal(stored.override, undefined);
});

test('a string is still the reply’s words, and only while it waits; an empty one is none; a patch is the box’s', async () => {
  const r = await rig();
  assert.equal(await r.offers.edit('r1', 'Yes, see you at 3.\nKrish'), true);
  assert.equal(r.offers.get('r1').text, 'Yes, see you at 3.\nKrish');
  assert.equal(r.offers.get('r1').compose.body, 'Yes, see you at 3.\nKrish');
  assert.equal(await r.offers.edit('r1', ''), false, 'an empty reply isn’t one');
  assert.equal(await r.offers.edit('r1', '   \n '), false);
  assert.equal(r.offers.get('r1').text, 'Yes, see you at 3.\nKrish');
  assert.equal(await r.offers.edit('nope', 'x'), false);
  await r.offers.answer(['r1'], 'yes');
  assert.equal(await r.offers.edit('r1', 'too late'), false, 'not while it’s on its way');
  assert.deepEqual(await r.offers.edit('r1', { body: 'too late' }), { ok: false, error: 'already-done', compose: compose(r) });
  assert.equal(compose(r).body, 'Yes, see you at 3.\nKrish');
});

test('what a patch can’t be: a bad address, too long, nothing to hold; refused whole, and nothing of it kept', async () => {
  const r = await rig();
  const bad = await r.offers.edit('r1', { body: 'New words', cc: ['jo@y.org', 'not an address'] });
  assert.deepEqual([bad.ok, bad.error, bad.bad, bad.compose.body, bad.compose.rev], [false, 'bad-address', ['not an address'], EMAIL.reply, 0]);
  for (const junk of ['a@b', 'a b@c.de', '@x.org', 'a@b@c.de', 'Sam <not-an-address>']) assert.equal((await r.offers.edit('r1', { to: [junk] })).error, 'bad-address', junk);
  assert.equal((await r.offers.edit('r1', { to: 42 })).error, 'bad-address', 'not a list at all');
  assert.equal((await r.offers.edit('r1', { cc: Array.from({ length: 51 }, (_, i) => `u${i}@x.org`) })).error, 'bad-address', 'fifty at most');
  const long = await r.offers.edit('r1', { body: 'x'.repeat(4001) });
  assert.deepEqual([long.ok, long.error, long.compose.body], [false, 'too-long', EMAIL.reply]);
  assert.equal((await r.offers.edit('r1', { body: 'x'.repeat(4000) })).ok, true, 'the offers’ own cap, 4000');
  // Cleared while rewriting: kept as it is (it's refused when it's sent, not before).
  const cleared = await r.offers.edit('r1', { body: '' });
  assert.deepEqual([cleared.ok, cleared.compose.body, cleared.compose.rev], [true, '', 2]);
  assert.equal(r.offers.get('r1').text, '');
  assert.equal(await r.offers.edit('nope', { body: 'x' }).then((done) => done.error), 'gone');
  // Control and direction characters are let go.
  const odd = await r.offers.edit('r1', { body: 'Hi\u0000 there\u202e\r\nbye' });
  assert.equal(odd.compose.body, 'Hi  there\nbye');
});

test('a reply keeps the joiners an emoji or a Persian word is made of, and still loses the direction overrides (2026-12-17 review)', async () => {
  const r = await rig();
  const words = 'Thanks \u{1F469}\u{1F3FD}\u200D\u{1F4BB} \u0645\u06CC\u200C\u062E\u0648\u0627\u0647\u0645 \u200Eok\u200F';
  const kept = await r.offers.edit('r1', { body: words });
  assert.equal(kept.compose.body, words, 'a woman technologist, and a Persian word with its half-space, as typed');
  assert.equal(r.offers.get('r1').text, words);
  const overridden = await r.offers.edit('r1', { body: `${words}\u202e\u2066` });
  assert.equal(overridden.compose.body, words, 'an override or an isolate is still let go');
});

test('the rev goes up with every accepted edit and every change of state, and never down, whatever the page last saw', async () => {
  const r = await rig();
  const revs = [compose(r).rev];
  const note = () => revs.push(compose(r).rev);
  await r.offers.edit('r1', { body: 'One' });
  note();
  await r.offers.edit('r1', { body: 'One' });
  note();
  await r.offers.edit('r1', 'Two');
  note();
  await r.offers.asked(['r1']);
  note();
  await r.offers.answer(['r1'], 'yes');
  note();
  assert.equal(compose(r).status, 'sending');
  await r.offers.sending('r1', r.clock.now + 10_000);
  note();
  assert.equal(compose(r).undoUntil, r.clock.now + 10_000, 'its seconds, while it’s on its way');
  await r.offers.reopen('r1');
  note();
  assert.deepEqual([compose(r).status, compose(r).undoUntil, compose(r).body], ['open', undefined, 'Two'], 'called back: open again, the edits kept, no seconds');
  await r.offers.answer(['r1'], 'yes');
  note();
  await r.offers.finish('r1', { ok: false, text: 'It didn’t go.' });
  note();
  assert.deepEqual([compose(r).status, compose(r).note], ['failed', 'It didn’t go.']);
  assert.equal(await r.offers.retry('r1'), true);
  note();
  assert.deepEqual([compose(r).status, compose(r).note], ['open', undefined]);
  await r.offers.answer(['r1'], 'no');
  note();
  assert.equal(compose(r).status, 'cancelled');
  // Start; a change; the same again (none); the string; asked (the box says the same); yes; its seconds; called back; yes again; failed; tried again; no.
  assert.deepEqual(revs, [0, 1, 1, 2, 2, 3, 4, 5, 6, 7, 8, 9]);
  assert.ok(revs.every((rev, i) => i === 0 || rev >= revs[i - 1]), 'never down');
});

// ---------------------------------------------------------------------------------------------------------------------
// 3. What's kept: a record from before the box, one with it, a restart, a stored thing that isn't sound
// ---------------------------------------------------------------------------------------------------------------------

test('a reply kept before the box (version 1, no people) is loaded as it was: no box, unknown fields let go, still edited by string', async () => {
  const storage = memoryStore();
  storage.kept.workOffers = { version: 1, records: [
    { id: 'old1', key: 'reply:g1:m1abcdef', kind: 'reply', label: 'Reply to Sam', ask: 'send the reply to Sam', why: 'Thursday?', status: 'open', untrusted: true, group: 'mail:g1:m1abcdef', createdAt: at(7), updatedAt: at(7), expiresAt: at(7) + 864e5,
      action: { type: 'gmail-reply', account: 'g1', messageId: 'm1abcdef', thread: 'm1abcdef', body: 'Hi Sam,\r\nYes.', replyAll: false, to: 'Sam Lee', junk: 'x', override: { to: ['evil@x.org'] }, to2: ['evil@x.org'], bcc: ['evil@x.org'] } }
  ] };
  const offers = createOffers({ storage, now: () => at(8) });
  await offers.start();
  const old = offers.take('old1');
  assert.deepEqual(old.action, { type: 'gmail-reply', account: 'g1', messageId: 'm1abcdef', thread: 'm1abcdef', body: 'Hi Sam,\nYes.', replyAll: false, to: 'Sam Lee' }, 'only what it had; nothing a record might carry besides');
  assert.equal(old.compose, undefined);
  assert.deepEqual(gmailCall(old.action), { tool: 'reply', args: { messageId: 'm1abcdef', body: 'Hi Sam,\nYes.' } });
  assert.equal(await offers.edit('old1', 'Hi Sam,\nYes, at 3.'), true);
  assert.equal(offers.get('old1').text, 'Hi Sam,\nYes, at 3.');
  assert.equal(offers.get('old1').rev, undefined, 'the rev is the box’s: not on the view');
  // A reply on its way when he quit, before the box existed, still reads as it did.
  storage.kept.workOffers.records[0].status = 'doing';
  storage.kept.workOffers.records[0].undoUntil = at(8);
  const reread = createOffers({ storage, now: () => at(9) });
  await reread.start();
  assert.equal(reread.get('old1').status, 'open');
});

test('a reply with its people is kept, loaded again as it was, its edits and lists intact; bad stored lists are let go', async () => {
  const r = await rig({ item: { ...EMAIL, replyAll: true } });
  await r.offers.edit('r1', { cc: ['lee@y.com'], bcc: ['boss@work.com'], body: 'Changed.' });
  const again = createOffers({ storage: r.storage, now: () => r.clock.now });
  await again.start();
  assert.deepEqual(again.get('r1').compose, compose(r));
  assert.deepEqual(gmailCall(again.take('r1').action), gmailCall(r.offers.take('r1').action));
  // What a stored record holds that isn't an address, or isn't a list, isn't kept; a list equal to Gmail's own isn't a change.
  const sound = structuredClone(r.storage.kept.workOffers);
  Object.assign(sound.records[0].action, { override: { to: ['sam@x.edu'], cc: 'lee@y.com', bcc: ['boss@work.com', 'x', '<javascript:alert(1)>'] }, self: 'not an address', draft: 'bad draft!', quote: 'q'.repeat(900), subject: 'S'.repeat(500) });
  r.storage.kept.workOffers = sound;
  const odd = createOffers({ storage: r.storage, now: () => r.clock.now });
  await odd.start();
  const action = odd.take('r1').action;
  assert.deepEqual(action.override, { bcc: ['boss@work.com'] });
  assert.equal(action.self, undefined);
  assert.equal(action.draft, undefined);
  assert.equal(action.quote.length, 300);
  assert.equal(action.subject.length, 300);
  // A reply with no people in it at all isn't a box, and one with none and no words isn't a reply.
  Object.assign(sound.records[0].action, { defaults: { to: ['x'], cc: [] }, body: '' });
  r.storage.kept.workOffers = sound;
  const none = createOffers({ storage: r.storage, now: () => r.clock.now });
  await none.start();
  assert.deepEqual(none.get('r1'), null, 'no words and no people: nothing to send, so not kept');
});

test('a reply that was on its way when he quit: open again if it never went, failed if it may have; the rev has gone up either way', async () => {
  const r = await rig();
  await r.offers.edit('r1', { body: 'Mine.' });
  await r.offers.answer(['r1'], 'yes');
  await r.offers.sending('r1', r.clock.now + 10_000);
  const revWas = compose(r).rev;
  const reread = createOffers({ storage: r.storage, now: () => r.clock.now + 600_000 });
  await reread.start();
  assert.deepEqual([reread.get('r1').compose.status, reread.get('r1').compose.body, reread.get('r1').compose.rev > revWas], ['open', 'Mine.', true]);
  await r.offers.started('r1');
  const later = createOffers({ storage: r.storage, now: () => r.clock.now + 600_000 });
  await later.start();
  assert.deepEqual([later.get('r1').compose.status, later.get('r1').compose.note, later.get('r1').compose.rev > revWas], ['failed', 'It may not have gone: look in Gmail’s Sent.', true]);
  // A reply offered afresh (the same email again) keeps its id and goes up from where it was, never back to 0.
  const fresh = createOffers({ storage: memoryStore(), now: () => at(8), newId: () => 'r9' });
  await fresh.propose(mailOffers(EMAIL, at(8)));
  await fresh.edit('r9', { body: 'Edited.' });
  await fresh.answer(['r9'], 'later');
  const [kept] = await fresh.propose(mailOffers(EMAIL, at(8)));
  assert.deepEqual([kept.id, kept.compose.body, kept.compose.rev > 1], ['r9', EMAIL.reply, true]);
});

// ---------------------------------------------------------------------------------------------------------------------
// 4. What Gmail is called with
// ---------------------------------------------------------------------------------------------------------------------

/** What the user's box sends Gmail, for a reply and a patch, as the offers keep it. */
async function sent(item, patch) {
  const r = await rig({ item });
  if (patch) await r.offers.edit('r1', patch);
  return gmailCall(r.offers.take('r1').action);
}

test('gmailCall: as it was written, exactly the message, the words and Reply all; recipients only where the user changed them', async () => {
  assert.deepEqual(await sent(EMAIL), { tool: 'reply', args: { messageId: 'm1abcdef', body: 'Hi Sam,\nThursday works.\nKrish' } });
  assert.deepEqual(await sent({ ...EMAIL, replyAll: true }), { tool: 'reply', args: { messageId: 'm1abcdef', body: 'Hi Sam,\nThursday works.\nKrish', replyAll: true } });
  // Words alone: still no recipients of its own.
  assert.deepEqual((await sent(EMAIL, { body: 'Other words.' })).args, { messageId: 'm1abcdef', body: 'Other words.' });
  // The lists the box shows, given back unchanged (a page's whole draft), are no change.
  assert.deepEqual((await sent({ ...EMAIL, replyAll: true }, { to: ['sam@x.edu'], cc: ['jo@y.org', 'lee@y.com'], bcc: [] })).args, { messageId: 'm1abcdef', body: 'Hi Sam,\nThursday works.\nKrish', replyAll: true });
  // Changed: explicit, and only that list.
  assert.deepEqual((await sent(EMAIL, { to: ['sam@x.edu', 'ana@z.org'] })).args, { messageId: 'm1abcdef', body: 'Hi Sam,\nThursday works.\nKrish', to: ['sam@x.edu', 'ana@z.org'] });
  assert.deepEqual((await sent(EMAIL, { cc: ['lee@y.com'] })).args, { messageId: 'm1abcdef', body: 'Hi Sam,\nThursday works.\nKrish', cc: ['lee@y.com'] });
  assert.deepEqual((await sent(EMAIL, { bcc: ['boss@work.com'] })).args, { messageId: 'm1abcdef', body: 'Hi Sam,\nThursday works.\nKrish', bcc: ['boss@work.com'] });
  assert.deepEqual((await sent({ ...EMAIL, replyAll: true }, { cc: ['jo@y.org'] })).args, { messageId: 'm1abcdef', body: 'Hi Sam,\nThursday works.\nKrish', replyAll: true, cc: ['jo@y.org'] });
  // Reply all with every Cc person taken off: Gmail reads an empty cc as none given, so it goes as a plain reply to To.
  assert.deepEqual((await sent({ ...EMAIL, replyAll: true }, { cc: [] })).args, { messageId: 'm1abcdef', body: 'Hi Sam,\nThursday works.\nKrish', replyAll: false, to: ['sam@x.edu'] });
  assert.deepEqual((await sent({ ...EMAIL, replyAll: true }, { cc: [], to: ['ana@z.org'] })).args, { messageId: 'm1abcdef', body: 'Hi Sam,\nThursday works.\nKrish', replyAll: false, to: ['ana@z.org'] });
  // No subject, no attachments, whatever was asked: the tool has no such parameter.
  const args = (await sent(EMAIL, { subject: 'New subject', removeAttachments: [0], body: 'x' })).args;
  assert.deepEqual(Object.keys(args).sort(), ['body', 'messageId']);
});

test('gmailCall sends what compose.js’s own draft sends, for the emails his model writes: one rule for both', async () => {
  const cases = [
    [{ replyAll: false }, {}],
    [{ replyAll: false }, { body: 'Other words.\n\n' }],
    [{ replyAll: false }, { to: ['sam@x.edu', 'ana@z.org'], bcc: ['boss@work.com'] }],
    [{ replyAll: true }, {}],
    [{ replyAll: true }, { cc: ['jo@y.org'] }],
    [{ replyAll: true }, { cc: [] }],
    [{ replyAll: true }, { cc: [], to: ['ana@z.org'] }],
    [{ replyAll: true }, { cc: [], body: 'Words too.' }],
    [{ replyAll: true }, { to: ['ana@z.org'] }],
    [{ replyAll: true }, { cc: ['jo@y.org', 'lee@y.com'], to: ['sam@x.edu'] }]
  ];
  for (const [mode, patch] of cases) {
    // 2026-12-18: a reply-all the model wrote with an EMPTY cc is, to Gmail, one with none written (it adds its own Cc people), so
    // it is the same reply as the offer's, which shows those people and sends none of its own: one rule for both.
    for (const emptyCc of mode.replyAll ? [false, true] : [false]) {
      const item = { ...EMAIL, ...mode };
      const people = replyPeople({ address: item.address, to: item.to, cc: item.cc, self: item.self, replyAll: item.replyAll });
      const model = { messageId: 'm1abcdef', body: item.reply, ...(item.replyAll ? { replyAll: true } : {}), ...(emptyCc ? { cc: [] } : {}) };
      const draft = composeOf('gmail', 'reply', model, { to: people.to, cc: people.cc, subject: item.subject, from: { email: item.self } });
      if (emptyCc) assert.deepEqual(draft.view().cc, people.cc, 'the box shows the Cc people Gmail would add, not an empty list');
      assert.equal(draft.edit(patch).ok, true);
      const theirs = draft.finalArgs();
      const ours = (await sent(item, patch)).args;
      // The words as written, but for the trailing space: both send them trimmed.
      assert.deepEqual(ours, theirs, JSON.stringify([mode, patch, emptyCc]));
      // …and what each says the call is the same call: with the Cc people shown and not taken off, no empty list rides along to hide them.
      if (emptyCc && !('cc' in patch)) assert.equal('cc' in theirs, false, JSON.stringify([mode, patch]));
    }
  }
});

test('an address with an invisible character in it is the same address in a reply’s box as in the emails he writes (2026-12-18: every Unicode format character, the soft hyphen, variation selectors and tag characters)', async () => {
  const action = mailOffers({ ...EMAIL, replyAll: true }, at(8))[0].action;
  for (const hidden of ['kim\u00ad@z.org', 'kim\u180e@z.org', 'kim\ufe0f@z.org', 'kim\u{e0041}@z.org', 'kim\u0600@z.org', 'kim\u200b@z.org']) {
    const done = changeReply(action, { to: [hidden] });
    assert.deepEqual([done.ok, done.action.override.to], [true, ['kim@z.org']], hidden);
  }
  assert.deepEqual(validAddresses(['sam\u00ad@x.edu', 'Sam <sam\u{e0041}@x.edu>']), ['sam@x.edu']);
});

// ---------------------------------------------------------------------------------------------------------------------
// 5. Send, Cancel, Undo: the 'offer' source of jester/compose
// ---------------------------------------------------------------------------------------------------------------------

/** The source on a rig, with a pretend outbox: `begin` keeps what it's given, `undo` is a reply called back while it's in its seconds. */
async function sourceRig(options = {}) {
  const r = await rig(options);
  const log = { begun: [], settled: [], undone: [] };
  const state = { undoable: true };
  const source = createOfferSource({
    store: () => r.offers,
    begin: async (taken) => {
      log.begun.push(taken);
      await r.offers.sending(taken.id, r.clock.now + 10_000);
    },
    undo: async (id) => {
      log.undone.push(id);
      if (!state.undoable) return false;
      await r.offers.reopen(id);
      return true;
    },
    settled: (ids) => log.settled.push(...ids),
    now: () => r.clock.now
  });
  const router = createComposeRouter({ sources: { ask: null, offer: source } });
  const ask = (op, extra = {}) => router({ type: 'jester/compose', op, id: r.id, source: 'offer', ...extra }, { url: 'jester://app/home/home.html' });
  return { ...r, log, state, source, router, ask };
}

test('Send takes the page’s whole draft and the reply together: what goes is what’s in the box, silently, with its ten seconds', async () => {
  const s = await sourceRig({ item: { ...EMAIL, replyAll: true } });
  const done = await s.ask('send', { rev: 0, patch: { body: 'Thursday at 3, see you.\nKrish', to: ['sam@x.edu', 'ana@z.org'], cc: ['lee@y.com'] } });
  assert.equal(done.ok, true);
  assert.deepEqual([done.compose.status, done.compose.undoUntil, done.compose.body], ['sending', s.clock.now + 10_000, 'Thursday at 3, see you.\nKrish'], 'on its way, with its seconds');
  assert.equal(s.log.begun.length, 1);
  assert.deepEqual(gmailCall(s.log.begun[0].action), { tool: 'reply', args: { messageId: 'm1abcdef', body: 'Thursday at 3, see you.\nKrish', replyAll: true, to: ['sam@x.edu', 'ana@z.org'], cc: ['lee@y.com'] } });
  assert.deepEqual(s.log.settled, ['r1'], 'no yes by voice is to it now');
  // And what the box carries from here on: not open to edits.
  assert.deepEqual(await s.ask('edit', { rev: done.compose.rev, patch: { body: 'late' } }), { ok: false, error: 'already-done', compose: s.offers.get('r1').compose });
  // Sent again while it's on its way (a second screen, a double tap): the same one, not another.
  const twice = await s.ask('send', { patch: {} });
  assert.deepEqual([twice.ok, twice.compose.status], [true, 'sending']);
  assert.equal(s.log.begun.length, 1);
});

test('Send with nothing changed sends the very words Jester wrote, and no recipients of its own', async () => {
  const s = await sourceRig();
  assert.equal((await s.ask('send', { patch: {} })).ok, true);
  assert.deepEqual(gmailCall(s.log.begun[0].action).args, { messageId: 'm1abcdef', body: EMAIL.reply });
  // A page that sends the lists as it saw them (nothing changed) is the same.
  const t = await sourceRig();
  await t.ask('send', { patch: { to: ['sam@x.edu'], cc: [], bcc: [], body: EMAIL.reply } });
  assert.deepEqual(gmailCall(t.log.begun[0].action).args, { messageId: 'm1abcdef', body: EMAIL.reply });
});

test('Send is refused with the contract’s codes, and what was written is kept; nothing goes', async () => {
  const s = await sourceRig();
  const bad = await s.ask('send', { patch: { to: ['sam@x.edu', 'oops'], body: 'New words' } });
  assert.deepEqual([bad.ok, bad.error, bad.bad, bad.compose.body], [false, 'bad-address', ['oops'], EMAIL.reply]);
  const nobody = await s.ask('send', { patch: { to: [], body: 'New words' } });
  assert.deepEqual([nobody.ok, nobody.error, nobody.compose.body, nobody.compose.to], [false, 'no-recipient', 'New words', []], 'a reply’s To can’t be sent empty, and the words are kept');
  const onlyCc = await s.ask('send', { patch: { to: [], cc: ['lee@y.com'] } });
  assert.equal(onlyCc.error, 'no-recipient');
  const blank = await s.ask('send', { patch: { to: ['sam@x.edu'], body: '  \n' } });
  assert.deepEqual([blank.error, blank.compose.body], ['empty', '']);
  assert.equal((await s.ask('send', { patch: { body: 'x'.repeat(4001) } })).error, 'too-long');
  assert.equal(s.log.begun.length, 0);
  assert.equal(s.offers.get('r1').status, 'open');
  // Put right (Cc as Gmail's own again) and sent: it goes, with no recipients of its own.
  const ok = await s.ask('send', { patch: { body: 'Fine.', cc: [] } });
  assert.equal(ok.ok, true);
  assert.deepEqual(gmailCall(s.log.begun[0].action).args, { messageId: 'm1abcdef', body: 'Fine.' });
});

test('Cancel calls it off: not sent, and gone from what a yes could answer; on its way it’s called back first; done is done', async () => {
  const s = await sourceRig();
  const done = await s.ask('cancel');
  assert.deepEqual([done.ok, done.compose.status, s.offers.get('r1').status], [true, 'cancelled', 'declined']);
  assert.deepEqual(s.log.settled, ['r1']);
  assert.equal((await s.ask('cancel')).ok, true, 'twice is the same');
  assert.deepEqual([(await s.ask('send', { patch: {} })).error, (await s.ask('edit', { patch: { body: 'x' } })).error, s.log.begun.length], ['already-done', 'already-done', 0]);
  // While it's on its way, in its seconds: Undo and no.
  const t = await sourceRig();
  await t.ask('send', { patch: {} });
  const during = await t.ask('cancel');
  assert.deepEqual([during.ok, during.compose.status, t.log.undone], [true, 'cancelled', ['r1']]);
  // Past its seconds: too late, and still on its way.
  const u = await sourceRig();
  await u.ask('send', { patch: {} });
  u.clock.now += 11_000;
  assert.deepEqual([(await u.ask('cancel')).error, u.offers.get('r1').status], ['too-late', 'doing']);
  // Sent and done.
  await u.offers.finish('r1', { ok: true, text: 'Sent to Sam Lee.' });
  assert.equal((await u.ask('cancel')).error, 'already-done');
  // A reply that failed: Cancel puts it away.
  const f = await sourceRig();
  await f.ask('send', { patch: {} });
  await f.offers.finish('r1', { ok: false, text: 'It didn’t go.' });
  assert.deepEqual([(await f.ask('cancel')).compose.status, f.offers.get('r1').status], ['cancelled', 'declined']);
});

test('Undo works only while its seconds last, brings the box back with the edits, and says too-late after', async () => {
  const s = await sourceRig();
  await s.ask('send', { patch: { body: 'Edited words.', bcc: ['boss@work.com'] } });
  s.clock.now += 4_000;
  const back = await s.ask('undo', { rev: 5 });
  assert.deepEqual([back.ok, back.compose.status, back.compose.body, back.compose.bcc, back.compose.undoUntil], [true, 'open', 'Edited words.', ['boss@work.com'], undefined]);
  assert.equal(s.offers.get('r1').status, 'open');
  // Undone twice (a second screen): it's open, as asked.
  assert.deepEqual([(await s.ask('undo')).ok, s.log.undone.length], [true, 1]);
  // Sent again, and too late.
  await s.ask('send', { patch: {} });
  s.clock.now += 10_001;
  const late = await s.ask('undo');
  assert.deepEqual([late.ok, late.error, late.compose.status, s.log.undone.length], [false, 'too-late', 'sending', 1], 'past undoUntil it isn’t even tried');
  // In its seconds but handed to Gmail meanwhile: the outbox says no.
  const t = await sourceRig();
  await t.ask('send', { patch: {} });
  t.state.undoable = false;
  assert.equal((await t.ask('undo')).error, 'too-late');
  // Done, or never sent: too late, and nothing to undo.
  await t.offers.finish('r1', { ok: true, text: 'Sent to Sam Lee.' });
  assert.equal((await t.ask('undo')).error, 'too-late');
});

test('a reply that failed can be sent again: edits allowed, Send reopens and takes it up; the old failure is gone from it', async () => {
  const s = await sourceRig();
  await s.ask('send', { patch: {} });
  await s.offers.finish('r1', { ok: false, text: 'It didn’t go.' });
  assert.deepEqual([s.offers.get('r1').compose.status, s.offers.get('r1').compose.note], ['failed', 'It didn’t go.']);
  const edit = await s.ask('edit', { patch: { body: 'Second try.' } });
  assert.deepEqual([edit.ok, edit.compose.status, edit.compose.body], [true, 'failed', 'Second try.']);
  const again = await s.ask('send', { patch: { body: 'Second try, with more.' } });
  assert.deepEqual([again.ok, again.compose.status, again.compose.note, s.log.begun.length], [true, 'sending', undefined, 2]);
  assert.equal(gmailCall(s.log.begun[1].action).args.body, 'Second try, with more.');
  assert.equal(s.offers.get('r1').result, undefined);
});

test('the source answers for none it doesn’t know, none of other pages, and none before the offers are ready', async () => {
  const s = await sourceRig();
  assert.deepEqual(await s.router({ op: 'edit', id: 'nope', source: 'offer', patch: { body: 'x' } }, { url: 'jester://app/home/home.html' }), { ok: false, error: 'gone' });
  assert.deepEqual(await s.router({ op: 'send', id: 'nope', source: 'offer', patch: {} }, { url: 'jester://app/home/home.html' }), { ok: false, error: 'gone' });
  assert.deepEqual(await s.router({ op: 'cancel', id: 'nope', source: 'offer' }, {}), { ok: false, error: 'gone' });
  assert.deepEqual(await s.router({ op: 'undo', id: 'nope', source: 'offer' }, {}), { ok: false, error: 'gone' });
  // An offer that isn't a reply with a box (a step, or a bare reply) isn't one to change.
  const steps = await rig({ item: { ...EMAIL, steps: [{ kind: 'archive' }] } });
  const other = (await steps.offers.list()).find((offer) => offer.kind === 'tidy');
  const guarded = createOfferSource({ store: () => steps.offers, begin: async () => undefined, undo: async () => false, allowed: (sender) => String(sender?.url || '').startsWith('jester://app/home/') });
  assert.equal((await guarded.edit({ op: 'edit', id: other.id, patch: { body: 'x' } }, { url: 'jester://app/home/home.html' })).error, 'gone');
  assert.equal((await guarded.send({ op: 'send', id: other.id, patch: {} }, { url: 'jester://app/home/home.html' })).error, 'gone');
  // A page that isn't his own window gets nothing; offers not yet read from disk, nothing.
  assert.deepEqual(await guarded.edit({ op: 'edit', id: 'r1', patch: { body: 'x' } }, { url: 'jester://ext/src/popup/popup.html' }), { ok: false, error: 'gone' });
  assert.deepEqual(await guarded.send({ op: 'send', id: 'r1', patch: {} }, { url: 'https://evil.example/' }), { ok: false, error: 'gone' });
  const waiting = createOfferSource({ store: () => ({ ready: false }), begin: async () => undefined, undo: async () => false });
  assert.deepEqual(await waiting.send({ op: 'send', id: 'r1', patch: {} }, {}), { ok: false, error: 'gone' });
  assert.deepEqual(await createOfferSource({ store: () => null, begin: async () => undefined, undo: async () => false }).edit({ id: 'r1' }, {}), { ok: false, error: 'gone' });
});

test('an edit from a page behind the newest says so (stale), and is applied to the newest anyway: last writer wins', async () => {
  const s = await sourceRig();
  await s.ask('edit', { rev: 0, patch: { body: 'From the Mac.' } });
  const phone = await s.ask('edit', { rev: 0, patch: { bcc: ['boss@work.com'] } });
  assert.deepEqual([phone.ok, phone.stale, phone.compose.body, phone.compose.bcc, phone.compose.rev], [true, true, 'From the Mac.', ['boss@work.com'], 2]);
  const fresh = await s.ask('edit', { rev: 2, patch: { body: 'Newest.' } });
  assert.equal(fresh.stale, undefined);
  assert.equal(fresh.compose.body, 'Newest.');
});

test('replyFit and changeReply stand on their own: the codes the pages know', () => {
  const action = mailOffers(EMAIL, at(8))[0].action;
  assert.deepEqual(replyFit(action), { ok: true });
  assert.equal(replyFit({ ...action, body: '  ' }).error, 'empty');
  assert.equal(replyFit({ ...action, override: { to: [] } }).error, 'no-recipient');
  assert.equal(replyFit({ ...action, override: { to: ['oops'] } }).error, 'bad-address');
  assert.deepEqual(changeReply(action, { body: 'x', cc: ['nope'] }), { ok: false, error: 'bad-address', bad: ['nope'] });
  assert.deepEqual(changeReply(action, null), { ok: true, action, changed: false });
  assert.equal(changeReply(action, { to: ['a@b.co'] }).action.override.to[0], 'a@b.co');
});

// ---------------------------------------------------------------------------------------------------------------------
// 6. main.js's own wiring, cut out of its source and run on stand-ins
// ---------------------------------------------------------------------------------------------------------------------

const main = fs.readFileSync(new URL('../desktop/src/main/main.js', import.meta.url), 'utf8');
const grab = (head, tail = '\n}\n') => main.slice(main.indexOf(head), main.indexOf(tail, main.indexOf(head)) + tail.length);

test('main.js: queueReply sends gmailCall’s call after its ten seconds, a Send from the box begins it without a word, Undo calls it back', async (t) => {
  const { mock } = t;
  mock.timers.enable({ apis: ['setTimeout'] });
  const calls = [];
  const googleMcp = { call: async (account, service, tool, args, options) => (calls.push({ account, service, tool, args, options }), { ok: true, text: 'ok' }) };
  const spoken = [];
  const r = await sourceRig({ item: { ...EMAIL, replyAll: true } });
  const code = `${grab('const outbox = new Map();', '\n')}${grab('const SEND_DELAY_MS =', '\n')}${grab('function queueReply(')}${grab('async function undoReply(')}${grab('async function beginSend(')}
    let runOffer = null; return { outbox, queueReply, undoReply, beginSend, SEND_DELAY_MS, setRun: (fn) => (runOffer = fn) };`;
  const wired = new Function('googleMcp', 'offers', 'clock', 'log', 'gmailCall', 'replyFit', 'mailPushSent', 'env', code)(googleMcp, r.offers, null, (...parts) => spoken.push(parts.join(' ')), gmailCall, replyFit, () => undefined, {});
  assert.equal(wired.SEND_DELAY_MS, 10_000);
  wired.setRun(async (offer) => wired.queueReply(offer));
  // The box's Send, as main.js's own begin: the offers' source, over the real functions.
  const source = createOfferSource({ store: () => r.offers, begin: wired.beginSend, undo: wired.undoReply, now: () => Date.now() });
  const done = await source.send({ id: 'r1', patch: { body: 'Thursday at 3.', cc: ['lee@y.com'] } }, {});
  assert.deepEqual([done.ok, done.compose.status], [true, 'sending']);
  assert.ok(done.compose.undoUntil > Date.now(), 'its seconds are on the reply the box is given');
  assert.deepEqual(calls, [], 'not yet: ten seconds');
  mock.timers.tick(9_999);
  await tick();
  assert.deepEqual(calls, []);
  mock.timers.tick(2);
  await until(() => calls.length >= 1);
  assert.deepEqual(calls[0], { account: 'g1', service: 'gmail', tool: 'reply', args: { messageId: 'm1abcdef', body: 'Thursday at 3.', replyAll: true, cc: ['lee@y.com'] }, options: { approved: true } });
  await until(() => r.offers.get('r1').status === 'done');
  assert.equal(r.offers.get('r1').compose.status, 'sent');
  // Nothing of the words or people in the log.
  assert.doesNotMatch(spoken.join('\n'), /Thursday at 3|sam@x\.edu|lee@y\.com|Sam Lee/);

  // Undo in its seconds: never sent, the box open again with the edits.
  const u = await sourceRig();
  const uwired = new Function('googleMcp', 'offers', 'clock', 'log', 'gmailCall', 'replyFit', 'mailPushSent', 'env', code)(googleMcp, u.offers, null, () => undefined, gmailCall, replyFit, () => undefined, {});
  uwired.setRun(async (offer) => uwired.queueReply(offer));
  const usource = createOfferSource({ store: () => u.offers, begin: uwired.beginSend, undo: uwired.undoReply, now: () => Date.now() });
  await usource.send({ id: 'r1', patch: { body: 'Hold on.' } }, {});
  mock.timers.tick(3_000);
  const back = await usource.undo({ id: 'r1' }, {});
  assert.deepEqual([back.ok, back.compose.status, back.compose.body], [true, 'open', 'Hold on.']);
  mock.timers.tick(20_000);
  await tick();
  assert.equal(calls.filter((call) => call.tool === 'reply').length, 1, 'nothing more was sent');
  // A reply cleared to nothing is never queued: it isn't something to send.
  const blank = await uwired.queueReply({ id: 'x', action: { type: 'gmail-reply', account: 'g1', messageId: 'm1', body: '  ', replyAll: false, to: 'Sam' } });
  assert.deepEqual(blank, { ok: false, text: 'There’s nothing in it to send.' });
  // Nor one with no one to go to, said yes to some other way (a spoken yes, the old Send): Gmail would read an empty To as "no override".
  const nobody = await uwired.queueReply({ id: 'y', action: { ...u.offers.take('r1').action, override: { to: [] } } });
  assert.deepEqual(nobody, { ok: false, text: 'There’s no one to send it to.' });
});

test('main.js: the slot is filled where the offers are made, for his own windows only; the lock screen’s Reply still works from a string; mailPush carries who it went to', () => {
  assert.match(main, /composeSources\.offer = createOfferSource\(\{\s*store: \(\) => offers,\s*begin: beginSend,\s*undo: undoReply,\s*settled: \(ids\) => conversation\?\.offersSettled\?\.\(ids\),\s*allowed: \(sender\) => String\(sender\?\.url \|\| ''\)\.startsWith\('jester:\/\/app\/home\/'\)\s*\}\);/);
  assert.match(main, /const call = gmailCall\(action\);\s*const sent = await googleMcp\.call\(action\.account, 'gmail', call\.tool, call\.args, \{ approved: true \}\);/);
  assert.match(main, /offers\.edit\(id, String\(text\)\.slice\(0, 4000\)\)/, 'the lock screen’s Reply is a string');
  assert.match(main, /mailOffers\(\{ accountId: account, label: item\.label, id: messageId, thread: item\.thread, from: item\.from, address: item\.address, to: item\.to, cc: item\.cc, self: item\.self,/);
  // The log lines of a reply say how it went and nothing of who or what.
  for (const line of main.split('\n').filter((one) => /log\(`mail: a reply/.test(one))) assert.doesNotMatch(line, /action\.(?:body|to)|entry\.to|address/);
  // The ask path’s own slot is as A wrote it: empty at the declaration, filled once.
  assert.match(main, /offer: null\s*\};/);
});

async function until(check, ms = 2000) {
  const end = Date.now() + ms;
  while (!check()) {
    if (Date.now() > end) throw new Error('timed out');
    await tick();
  }
}

/**
 * The email box: an email Jester means to send, drawn the way a mail app's compose sheet draws it (From, To with its
 * chips, Cc/Bcc, Subject, the message, what's attached), every part of it a real field the user can tap and change,
 * and under it a full-width Send and a quieter Cancel (the user, 2026-12-17: "a box setup like an email send box so
 * that I can easily see how the email will be formatted and look before it is sent ... click on any part of that UI to
 * go in and change it myself, and those changes should be reflected when I click send").
 *
 * The same box draws both kinds of email: one Jester wrote and is asking leave to send (`source: 'ask'`), and the
 * reply drafted under an email that came in (`source: 'offer'`). What it shows is main's `compose` view (see
 * desktop/src/main/compose.js); what the user changes goes back as a `patch` through the transport the page gives it.
 *
 * Three things are kept apart on purpose:
 *
 *  - The VIEW is the server's: what's saved, with its `rev`. A view older than the one already taken is ignored, and a
 *    sent or cancelled one never goes back.
 *  - The DRAFT is the user's: what they've typed, kept here in a Map keyed by the email's id, never only in the DOM.
 *    cards.js draws its cards again from scratch whenever a task, an offer or the chat changes (replaceChildren),
 *    which would take away the caret, the IME's half-typed word and the keyboard; the draft outlives every redraw,
 *    and a server echo never overwrites a field the user is in or has changed and not yet had saved.
 *  - The BOX is the DOM, drawn from the two. It's drawn again in place (never rebuilt) when either changes, so a field
 *    in use keeps its focus.
 *
 * Everything that can be worked out apart from a page (what a chip is, whether an address is good, what to send, what
 * the box says in each state) is a pure function exported here, so it's tested without one.
 */

// ——— Limits and shapes (the contract with main: desktop/src/main/compose.js) ———

export const LIMITS = Object.freeze({ addresses: 50, address: 254, subject: 300, body: 20000, offerBody: 4000, attachments: 20 });
/** One address, as main checks it: no space, no brackets or quotes, and an @ with a dot after it. */
export const ADDRESS = /^[^\s@<>",;]+@[^\s@<>",;]+\.[^\s@<>",;]+$/;
const LISTS = ['to', 'cc', 'bcc'];
const MODES = ['new', 'reply', 'replyAll', 'forward'];
const STATUSES = ['open', 'sending', 'sent', 'cancelled', 'failed'];
/**
 * The most of any one list the page holds: far past what main will send (LIMITS), so a list over the limit is held whole,
 * drawn up to the limit with a "+N more", and Send refused until it's under: nothing that would go is ever cut from view.
 */
const MOST_KEPT = 5000;
/** The most chips or files one row draws once "+N more" is tapped: a list that long is only ever being cut down. */
const MOST_DRAWN = 200;
/** Over for good: a late echo of an older view must not bring it back. */
const FINAL = new Set(['sent', 'cancelled']);
/** How long after the last keystroke the user's change is saved (one save for a burst of typing). */
export const SAVE_MS = 250;

// ——— Addresses ———

/**
 * What someone typed or pasted for one recipient, as the plain address: `Sam <sam@x.edu>`, `"Lee, Sam" <sam@x.edu>`,
 * `<sam@x.edu>` and `mailto:sam@x.edu` are all `sam@x.edu`. Anything else is kept as typed (it will show as wrong).
 */
export function normaliseAddress(text) {
  let address = String(text ?? '').trim();
  const angled = address.match(/<([^<>]*)>\s*$/);
  if (angled) address = angled[1].trim();
  address = address.replace(/^mailto:/i, '').replace(/^[<"'\s]+|[>"',;\s]+$/g, '');
  return address;
}

/** Whether main will take it: the contract's rule, and not over 254 characters. */
export function isValidAddress(address) {
  return typeof address === 'string' && address.length > 0 && address.length <= LIMITS.address && ADDRESS.test(address);
}

/** Whether what's been typed so far is one whole recipient (so a space after it can end it). */
function whole(buffer) {
  const text = buffer.trim();
  if (!text) return false;
  if (text.includes('<') && !text.endsWith('>')) return false;
  return isValidAddress(normaliseAddress(text));
}

/**
 * Chips from what's in an address box: recipients end at a comma, a semicolon, a new line, or a space once what's
 * before it is a whole address (so `Sam Smith <sam@x.edu>` stays one). What's left over after the last end is `rest`
 * (still being typed), unless `final`: the box was left, or Send was tapped, and everything counts.
 * @param {string} text
 * @param {{final?:boolean}} [options]
 * @returns {{chips:string[], rest:string}}
 */
export function chipsFromText(text, { final = false } = {}) {
  const chips = [];
  let buffer = '';
  let angled = false;
  let quoted = false;
  const take = () => {
    const address = normaliseAddress(buffer);
    if (address) chips.push(address);
    buffer = '';
  };
  for (const char of String(text ?? '')) {
    if (char === '"' && !angled) quoted = !quoted;
    else if (char === '<' && !quoted) angled = true;
    else if (char === '>') angled = false;
    const open = angled || quoted;
    if (!open && (char === ',' || char === ';' || char === '\n' || char === '\r' || char === '\t')) take();
    else if (!open && char === ' ' && whole(buffer)) take();
    else buffer += char;
  }
  if (final) {
    take();
    return { chips, rest: '' };
  }
  return { chips, rest: buffer.replace(/^\s+/, '') };
}

/**
 * `list` and `more` as one list: no address twice (any case), at most `most` (50, what main sends). What's typed into
 * the box is merged with a far higher most, so a 51st address is kept and shown, and Send is refused for it (sendCheck),
 * never dropped without a word.
 */
export function mergeAddresses(list, more, most = LIMITS.addresses) {
  const seen = new Set();
  const merged = [];
  for (const address of [...list, ...more]) {
    const key = address.toLowerCase();
    if (!address || seen.has(key) || merged.length >= most) continue;
    seen.add(key);
    merged.push(address);
  }
  return merged;
}

const sameList = (a, b) => a.length === b.length && a.every((one, index) => one === b[index]);
const sameNumbers = (a, b) => a.length === b.length && a.every((one, index) => one === b[index]);

// ——— The view main sends, made safe to draw ———

/** A short bit of text for a line that has to fit: cut at `most`, with an ellipsis. */
const clip = (text, most) => {
  const words = String(text ?? '').replace(/\s+/g, ' ').trim();
  return words.length > most ? `${words.slice(0, most - 1)}…` : words;
};

/**
 * main's `compose` view as the box uses it: every field there, of the right kind, within its limit. Null for
 * anything without an id. Nothing here is ever markup: it's all drawn as text.
 */
export function cleanView(raw) {
  if (!raw || typeof raw !== 'object' || raw.id === undefined || raw.id === null || raw.id === '') return null;
  // Every address main holds, not the first 50: a list over the limit is shown as it is (drawn up to the limit, with a "+N more"
  // that opens), and Send refuses it. Cut here, an address past the 50th would go out unseen.
  const addresses = (value) => (Array.isArray(value) ? value.map((one) => String(one ?? '').trim()).filter(Boolean).slice(0, MOST_KEPT) : []);
  const numbers = (value) => (Array.isArray(value) ? [...new Set(value.map(Number).filter((one) => Number.isInteger(one) && one >= 0))].sort((a, b) => a - b).slice(0, 1000) : []);
  const from = raw.from && typeof raw.from === 'object' && raw.from.email ? { email: String(raw.from.email), label: String(raw.from.label || '').slice(0, 80) } : null;
  const quoted = raw.quoted && typeof raw.quoted === 'object'
    ? { from: clip(raw.quoted.from, 200), subject: clip(raw.quoted.subject, 200), snippet: String(raw.quoted.snippet ?? '').slice(0, 600) }
    : null;
  return {
    id: String(raw.id),
    source: raw.source === 'offer' ? 'offer' : 'ask',
    rev: Number.isFinite(Number(raw.rev)) ? Number(raw.rev) : 0,
    mode: MODES.includes(raw.mode) ? raw.mode : 'new',
    from,
    to: addresses(raw.to),
    cc: addresses(raw.cc),
    bcc: addresses(raw.bcc),
    subject: String(raw.subject ?? '').slice(0, LIMITS.subject),
    subjectEditable: raw.subjectEditable === true,
    body: String(raw.body ?? ''),
    attachments: (Array.isArray(raw.attachments) ? raw.attachments : [])
      .filter((file) => file && Number.isInteger(Number(file.i)))
      .slice(0, 1000)
      .map((file) => ({ i: Number(file.i), name: clip(file.name, 200) || 'Attachment', ...(Number.isFinite(Number(file.size)) && file.size !== null ? { size: Number(file.size) } : {}), ...(file.removed === true ? { removed: true } : {}) })),
    // The ones main has taken off (it lists only what's left): a page that came after the removal knows them from here,
    // and the patch it sends, which replaces main's whole set, can't bring one back.
    removedAttachments: numbers(raw.removedAttachments),
    quoted,
    // A reply whose recipients main couldn't read: it's no one's until the user says (sendCheck).
    blind: raw.blind === true,
    // How it'll go, when that isn't how it reads here ("Sends as plain text: formatting dropped"), and the files a forward
    // carries of its own, which go with it and can't be taken off here.
    notice: clip(raw.notice, 160),
    originalAttachments: (Array.isArray(raw.originalAttachments) ? raw.originalAttachments : [])
      .filter((file) => file && typeof file === 'object')
      .slice(0, 100)
      .map((file) => ({ name: clip(file.name, 200) || 'Attachment', ...(Number.isFinite(Number(file.size)) && file.size !== null ? { size: Number(file.size) } : {}) })),
    edited: raw.edited === true,
    status: STATUSES.includes(raw.status) ? raw.status : 'open',
    undoUntil: Number.isFinite(Number(raw.undoUntil)) ? Number(raw.undoUntil) : 0,
    note: clip(raw.note, 300)
  };
}

/** The user's side of a view: the fields they can change, as plain values to edit. */
export function draftOf(view) {
  return { to: [...view.to], cc: [...view.cc], bcc: [...view.bcc], subject: view.subject, body: view.body };
}

/**
 * Which attachments main has taken off the email: those it names (`removedAttachments`, which only a page that was open
 * at the time could otherwise have known for the last of them), those it marks `removed`, and any number below the
 * highest it has shown that isn't there now (the view lists what's left, so a gap is a removal). `known` is every
 * number seen so far.
 */
export function removedByServer(view, known = []) {
  const here = new Set(view.attachments.filter((file) => !file.removed).map((file) => file.i));
  const gone = new Set([...view.attachments.filter((file) => file.removed).map((file) => file.i), ...(view.removedAttachments || [])]);
  const top = Math.max(-1, ...view.attachments.map((file) => file.i), ...known, ...gone);
  for (let i = 0; i <= top; i += 1) if (!here.has(i)) gone.add(i);
  return [...gone].sort((a, b) => a - b);
}

/**
 * The attachments that would go: what the view lists, less what main has taken off and what the user has (`removed`).
 * @returns {{i:number, name:string, size?:number}[]}
 */
export function keptAttachments(view, removed = [], known = []) {
  const gone = new Set([...removedByServer(view, known), ...removed]);
  return view.attachments.filter((file) => !file.removed && !gone.has(file.i));
}

/**
 * What changed from the view as main last said it: the patch that makes main's copy the user's. Only what differs,
 * so an email they don't touch is sent exactly as Jester wrote it. The subject only where it can be changed.
 * @param {{to:string[], cc:string[], bcc:string[], subject:string, body:string}} local
 * @param {object} view  cleanView's
 * @param {number[]} [removed]  the attachments the user's taken off, together with any main already has
 * @param {number[]} [known]  every attachment number seen so far
 */
export function diffDraft(local, view, removed = [], known = []) {
  const patch = {};
  for (const key of LISTS) if (!sameList(local[key], view[key])) patch[key] = [...local[key]];
  if (view.subjectEditable && local.subject !== view.subject) patch.subject = local.subject;
  if (local.body !== view.body) patch.body = local.body;
  const theirs = removedByServer(view, known);
  const mine = [...new Set([...theirs, ...removed])].sort((a, b) => a - b);
  if (!sameNumbers(mine, theirs)) patch.removeAttachments = mine;
  return patch;
}

/** Why a reply that main couldn't read the people of has no one to go to (sendCheck, and what the To row says). */
export const BLIND_WORDS = 'Couldn’t read who this goes to: add a recipient.';

/**
 * Whether it can be sent, and if not, the short reason under the box. The same rule main's check() keeps, so the button
 * is never on for what main will refuse nor off for what it takes: an empty message goes only as a forward or with a
 * file kept; a reply goes to its To (and one whose people main couldn't read, to the one the user adds); nothing over
 * 50 addresses or 20 files goes (and none of it is hidden: the box draws it all, the extra under a "+N more"); a body
 * the user made longer than the limit doesn't (one main already holds that long, the model's own, does).
 * Anything still being typed in an address box counts as if it had been committed (Send commits it).
 * @param {{to:string[], cc:string[], bcc:string[], subject:string, body:string}} local
 * @param {object} view  cleanView's
 * @param {{to?:string, cc?:string, bcc?:string}} [typed]  what's in each address box
 * @param {{removed?:number[], known?:number[]}} [held]  the attachments the user has taken off, and every number seen
 * @returns {{ok:boolean, reason:string, bad:string}}
 */
export function sendCheck(local, view, typed = {}, { removed = [], known = [] } = {}) {
  const all = {};
  for (const key of LISTS) all[key] = mergeAddresses(local[key], chipsFromText(typed[key] || '', { final: true }).chips, MOST_KEPT);
  const every = [...all.to, ...all.cc, ...all.bcc];
  const replying = view.mode === 'reply' || view.mode === 'replyAll';
  const blind = replying && view.blind === true;
  const no = (reason, bad = '') => ({ ok: false, reason, bad });
  if (!every.length) return no(blind ? BLIND_WORDS : 'Add a recipient.');
  const bad = every.find((address) => !isValidAddress(address)) || '';
  if (bad) return no(`Check the address “${clip(bad, 40)}”.`, bad);
  if (LISTS.some((key) => all[key].length > LIMITS.addresses)) return no('Too many recipients: remove some.');
  const kept = keptAttachments(view, removed, known);
  if (kept.length > LIMITS.attachments) return no('Too many attachments: remove some.');
  // A reply goes to its To: Gmail reads a To left empty as none given and uses its own, so the user's "nobody" would still
  // go to the sender. Taken away, or never known (main couldn't read the email's people), it's theirs to say.
  if (replying && !all.to.length) return no(blind ? BLIND_WORDS : 'Add someone to To.');
  const limit = view.source === 'offer' ? LIMITS.offerBody : LIMITS.body;
  // Words, or a file, or a forward (which may carry none: "forward this to Sam").
  if (!local.body.trim() && view.mode !== 'forward' && !kept.length) return no('Write a message first.');
  // Too long is refused for what the USER made too long; the model's own long body, left as the view holds it, is what main
  // takes and sends (compose.js edit() keeps a body it already holds, and check() has no length rule), so Send isn't
  // off for a message nobody lengthened.
  if (local.body.length > limit && local.body !== view.body) return no('That message is too long to send.');
  return { ok: true, reason: '', bad: '' };
}

/** What kind of email it is, as the box's heading says it. */
export function modeLabel(mode) {
  return { new: 'New email', reply: 'Reply', replyAll: 'Reply all', forward: 'Forward' }[mode] || 'Email';
}

/** The small line under a subject that can't be changed, and why. '' where it can. */
export function subjectHint(view) {
  if (view.subjectEditable) return '';
  return view.mode === 'forward' ? 'A forward keeps its subject.' : 'A reply keeps its subject.';
}

/** Who it's going to, short: the first two, and how many more. */
export function whoLine(view, local = null) {
  const to = local?.to ?? view.to;
  const list = to.length ? to : [...(local?.cc ?? view.cc), ...(local?.bcc ?? view.bcc)];
  if (!list.length) return 'no one yet';
  return list.length > 2 ? `${list.slice(0, 2).join(', ')} +${list.length - 2}` : list.join(', ');
}

/** Seconds left to undo, from the epoch ms `undoUntil` (0 once it's passed, or if there isn't one). */
export function undoLeft(view, now = Date.now()) {
  return view.undoUntil > 0 ? Math.max(0, Math.ceil((view.undoUntil - now) / 1000)) : 0;
}

/**
 * What the box is doing: 'open' (to change and send), 'sending' (Send's been tapped, or it's handed over), 'undo' (an
 * email on its way from under an incoming email, with its seconds to take it back), 'sent', 'cancelled', or 'failed'.
 * @param {object} view
 * @param {{busy?:string, retried?:boolean}} [local]
 */
export function stateOf(view, { busy = '', retried = false } = {}, now = Date.now()) {
  if (view.status === 'sent' || view.status === 'cancelled') return view.status;
  if (view.status === 'failed') return retried ? 'open' : 'failed';
  if (view.status === 'sending') return view.source === 'offer' && undoLeft(view, now) > 0 ? 'undo' : 'sending';
  return busy === 'sending' ? 'sending' : 'open';
}

/** Whether the sheet (the fields) is folded away to one line: it's over, or it's out of their hands. */
export function foldedState(view, state) {
  return state === 'sent' || state === 'cancelled' || state === 'undo' || (state === 'sending' && view.status === 'sending' && view.source === 'offer');
}

/** The one line a folded box says: "Sent to sam@x.edu · Lunch", "Not sent · Lunch", "Sending to … in 7 s". */
export function summaryLine(view, state, now = Date.now(), local = null) {
  const who = whoLine(view, local);
  const subject = clip(local && view.subjectEditable ? local.subject : view.subject, 80);
  const head = state === 'sent' ? `Sent to ${who}`
    : state === 'cancelled' ? 'Not sent'
      : state === 'undo' ? `Sending to ${who} in ${undoLeft(view, now)} s`
        : `Sending to ${who}…`;
  return subject ? `${head} · ${subject}` : head;
}

/** A file's size as a person says it: "832 KB", "1.4 MB". */
export function fileSize(bytes) {
  const n = Number(bytes);
  if (!Number.isFinite(n) || n <= 0) return '';
  if (n < 1000) return `${Math.round(n)} B`;
  if (n < 1_000_000) return `${Math.round(n / 1000)} KB`;
  return `${(n / 1_000_000).toFixed(n < 10_000_000 ? 1 : 0)} MB`;
}

/** What went wrong with a tap, in a few words (main's `error` codes). */
export function errorWords(code) {
  return {
    'already-done': 'That email has already been dealt with.',
    'bad-address': 'One of the addresses isn’t valid.',
    'no-recipient': 'Add a recipient.',
    empty: 'Write a message first.',
    'too-many': 'Too many recipients or attachments: remove some.',
    'too-long': 'That’s too long to send.',
    gone: 'That email isn’t waiting any more.',
    stale: 'It changed somewhere else. Look it over and send again.',
    'too-late': 'Too late: it’s already on its way.'
  }[code] || 'That didn’t go through. Try again.';
}

// ——— The draft: the user's side, kept apart from the DOM ———

/** @type {Map<string, object>} each email's draft, by its id */
const drafts = new Map();
const MOST_DRAFTS = 24;
const FIELDS = ['to', 'cc', 'bcc', 'subject', 'body'];

const copy = (value) => (Array.isArray(value) ? [...value] : value);
const equal = (a, b) => (Array.isArray(a) && Array.isArray(b) ? sameList(a, b) : a === b);

function draftFor(view, transport, options) {
  let draft = drafts.get(view.id);
  if (!draft) {
    draft = {
      id: view.id,
      view: null,
      local: draftOf(view),
      typed: { to: '', cc: '', bcc: '' },
      /** Fields changed here and not yet confirmed saved. */
      dirty: new Set(),
      /** Attachments taken off here (numbers); main's own are in `view`. */
      removed: new Set(),
      known: new Set(),
      showCc: false,
      /** Rows opened past their "+N more": address lists by key, and 'files'. */
      expanded: new Set(),
      busy: '',
      retried: false,
      error: '',
      timer: 0,
      saving: 0,
      again: false,
      focus: null,
      boxes: new Set(),
      transport: null,
      now: Date.now,
      feel: () => undefined
    };
    drafts.set(view.id, draft);
    while (drafts.size > MOST_DRAFTS) forget(drafts.keys().next().value);
  }
  if (transport) draft.transport = transport;
  if (typeof options?.now === 'function') draft.now = options.now;
  if (typeof options?.feel === 'function') draft.feel = options.feel;
  absorb(draft, view, null, { silent: true });
  return draft;
}

/**
 * Takes in a view from main: not an older one than has been taken, and never back from sent or cancelled. For each
 * field, what the user has changed and not had saved (or is typing in right now) stays theirs; the rest follows main.
 * @param {object} draft
 * @param {object} raw  main's view
 * @param {object|null} sent  the patch an edit that's just come back saved, so its fields are settled to what main kept
 * @returns {boolean} whether it was taken
 */
function absorb(draft, raw, sent = null, { silent = false } = {}) {
  const view = cleanView(raw);
  if (!view || view.id !== draft.id) return false;
  const was = draft.view;
  if (was) {
    if (view.rev < was.rev) return false;
    if (FINAL.has(was.status) && view.status !== was.status) return false;
  }
  draft.view = view;
  for (const i of [...view.attachments.map((file) => file.i), ...view.removedAttachments]) draft.known.add(i);
  for (const key of FIELDS) {
    if (key === 'subject' && !view.subjectEditable) {
      draft.local.subject = view.subject;
      draft.dirty.delete(key);
      continue;
    }
    const settled = !!sent && Object.hasOwn(sent, key) && equal(draft.local[key], sent[key]);
    if (settled || equal(draft.local[key], view[key])) {
      draft.local[key] = copy(view[key]);
      draft.dirty.delete(key);
    } else if (!draft.dirty.has(key) && draft.focus?.field !== key && !(LISTS.includes(key) && draft.typed[key])) {
      draft.local[key] = copy(view[key]);
    }
  }
  const theirs = new Set(removedByServer(view, [...draft.known]));
  if ([...draft.removed].every((i) => theirs.has(i))) draft.dirty.delete('removed');
  if (was && was.status !== view.status) {
    // Something's happened to it since: what was said of the last try is old.
    draft.error = '';
    if (view.status === 'open') draft.retried = false;
  }
  if (view.status !== 'open' && view.status !== 'failed') {
    clearTimeout(draft.timer);
    draft.timer = 0;
  }
  if (!silent) render(draft);
  return true;
}

/** The attachments the user has taken off and every number seen, for sendCheck. */
const heldOf = (draft) => ({ removed: [...draft.removed], known: [...draft.known] });

/** Its patch now: what differs from main's copy, the user's address boxes' unfinished text left out. */
function patchOf(draft) {
  return diffDraft(draft.local, draft.view, [...draft.removed], [...draft.known]);
}

/**
 * What an autosave carries: the patch less any address list main would refuse whole (a wrong address in it, or over 50).
 * Main keeps nothing of an edit it refuses, so sent with them the user's other changes in the same patch would be lost
 * with it; left out, they're saved, and the list waits (its chip says why, and Send is off) until it's fixed. Send
 * itself carries the lot: it never goes while anything's wrong (sendCheck).
 */
export function savablePatch(patch) {
  const out = { ...patch };
  for (const key of LISTS) if (out[key] && (out[key].length > LIMITS.addresses || out[key].some((address) => !isValidAddress(address)))) delete out[key];
  return out;
}

/** Done with an email (answered, or gone): its draft, its pending save and its boxes. */
export function forgetCompose(id) {
  forget(String(id));
}
function forget(id) {
  const draft = drafts.get(id);
  if (!draft) return;
  clearTimeout(draft.timer);
  draft.dead = true;
  // Over while they were writing in it (answered elsewhere, or by voice): the keyboard goes, so nothing more is typed
  // into an email that's no longer waiting.
  if ($doc() && [...draft.boxes].includes(boxOf($doc().activeElement))) putKeyboardAway();
  for (const box of draft.boxes) box.cb.dead = true;
  draft.boxes.clear();
  drafts.delete(id);
}

/**
 * Whether any email here has something in it that main hasn't got: typed and not saved yet, or refused, or with his
 * server out of reach. A page about to start itself again (web/shim.js) would lose it.
 */
export function composeUnsaved() {
  return [...drafts.values()].some((draft) => draft.view && !FINAL.has(draft.view.status) && (draft.dirty.size > 0 || !!draft.timer || draft.saving > 0 || !!draft.busy || Object.values(draft.typed).some((text) => String(text || '').trim())));
}

/** For tests and for phone.js: what the box has for an email now. */
export function peekCompose(id) {
  const draft = drafts.get(String(id));
  return draft ? { view: draft.view, local: { ...draft.local, to: [...draft.local.to], cc: [...draft.local.cc], bcc: [...draft.local.bcc] }, typed: { ...draft.typed }, dirty: [...draft.dirty], removed: [...draft.removed], busy: draft.busy, error: draft.error, state: stateOf(draft.view, draft, draft.now()) } : null;
}

// ——— The box (the DOM) ———

const $doc = () => globalThis.document;

function el(tag, className = '', text = '') {
  const node = $doc().createElement(tag);
  if (className) node.className = className;
  if (text) node.textContent = text;
  return node;
}

function glyph(name) {
  const svg = $doc().createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('class', 'icon-svg');
  svg.setAttribute('aria-hidden', 'true');
  const use = $doc().createElementNS('http://www.w3.org/2000/svg', 'use');
  use.setAttribute('href', `#${name}`);
  svg.append(use);
  return svg;
}

/** The box a node is in, if any. */
function boxOf(node) {
  for (let one = node; one; one = one.parentNode) if (one.cb) return one;
  return null;
}

/** Whatever has the keyboard is put away (Send, Cancel and Done say so: the keyboard goes with them). */
function putKeyboardAway() {
  try {
    const active = $doc().activeElement;
    if (active && active !== $doc().body) active.blur?.();
  } catch {
    /* nothing to put away */
  }
}

function autosize(area) {
  if (!area?.style) return;
  area.style.height = 'auto';
  const height = Number(area.scrollHeight);
  if (height > 0) area.style.height = `${height}px`;
}

function setText(node, text) {
  if (node.textContent !== text) node.textContent = text;
}

function setHidden(node, hidden) {
  if (node.hidden !== hidden) node.hidden = hidden;
}

function setAttr(node, name, value) {
  if (value === null || value === false) node.removeAttribute?.(name);
  else node.setAttribute(name, value === true ? '' : String(value));
}

const isFocused = (node) => $doc()?.activeElement === node;

/** One recipients row: its label, the chips so far, and the box the next is typed in. */
function addressRow(draft, key, label) {
  const row = el('div', `cb-row cb-${key}`);
  const name = el('span', 'cb-label', label);
  const field = el('div', 'cb-field');
  const chips = el('span', 'cb-chips');
  const input = el('input', 'cb-input');
  input.type = 'text';
  input.dataset.field = key;
  // No maxLength: a pasted list is longer than one address; each chip is checked on its own (isValidAddress).
  for (const [attribute, value] of [['inputmode', 'email'], ['autocapitalize', 'off'], ['autocorrect', 'off'], ['spellcheck', 'false'], ['autocomplete', 'off'], ['enterkeyhint', 'next'], ['aria-label', label]]) input.setAttribute(attribute, value);
  field.append(chips, input);
  row.append(name, field);
  const parts = { row, field, chips, input, sign: '' };

  input.addEventListener('focus', () => focused(draft, key));
  input.addEventListener('blur', () => blurred(draft, key, () => commitTyped(draft, key, true)));
  const typedIn = (event) => {
    draft.typed[key] = input.value;
    // Not in the middle of an input method's word (it would be cancelled): once it's done.
    if (event?.isComposing) return;
    const { chips: found, rest } = chipsFromText(input.value);
    if (found.length) {
      addChips(draft, key, found);
      draft.typed[key] = rest;
      input.value = rest;
    }
    render(draft);
  };
  input.addEventListener('input', typedIn);
  input.addEventListener('compositionend', typedIn);
  input.addEventListener('paste', () => {
    // After the paste has landed: a list of addresses becomes chips at once, not on the next comma.
    setTimeout(() => {
      if (!input.value.includes('@')) return;
      draft.typed[key] = input.value;
      commitTyped(draft, key, true);
      render(draft);
    }, 0);
  });
  input.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') {
      event.preventDefault?.();
      commitTyped(draft, key, true);
      render(draft);
    } else if (event.key === 'Backspace' && !input.value && draft.local[key].length) {
      // Back into the last chip to change it, rather than taking it away unseen.
      event.preventDefault?.();
      editChip(draft, key, draft.local[key].length - 1, input);
    }
  });
  return parts;
}

/** Added chips: kept, saved soon. */
function addChips(draft, key, found) {
  const merged = mergeAddresses(draft.local[key], found, MOST_KEPT);
  if (sameList(merged, draft.local[key])) return;
  draft.local[key] = merged;
  touch(draft, key);
}

/** What's typed in an address box becomes chips (`final`: all of it, as when the box is left). */
function commitTyped(draft, key, final) {
  const text = draft.typed[key];
  if (!text) return;
  const { chips, rest } = chipsFromText(text, { final });
  if (chips.length) addChips(draft, key, chips);
  draft.typed[key] = rest;
  for (const box of draft.boxes) {
    const input = box.cb.parts[key].input;
    if (input.value !== rest) input.value = rest;
  }
}

/** A chip tapped (or Backspace in an empty box): it goes back into the box as text, to fix. */
function editChip(draft, key, index, input) {
  const address = draft.local[key][index];
  if (address === undefined || draft.busy) return;
  commitTyped(draft, key, true);
  // What was typed has become a chip, which may have moved this one along.
  const at = draft.local[key].indexOf(address);
  draft.local[key] = draft.local[key].filter((_, i) => i !== at);
  draft.typed[key] = address;
  touch(draft, key);
  render(draft);
  input.focus?.({ preventScroll: true });
  input.setSelectionRange?.(address.length, address.length);
}

function removeChip(draft, key, index) {
  if (draft.busy) return;
  draft.local[key] = draft.local[key].filter((_, at) => at !== index);
  draft.feel('selection');
  touch(draft, key);
  render(draft);
}

function focused(draft, field) {
  draft.focus = { field };
  for (const box of draft.boxes) box.classList.add('has-focus');
  render(draft);
}

/** Left a field: its unfinished text is kept (an address becomes a chip). */
function blurred(draft, field, after) {
  if (draft.focus?.field === field) draft.focus = null;
  after?.();
  render(draft);
  // Gone to another field of the box, the keyboard stays and so does "Done"; gone from the box, it has nothing to do.
  setTimeout(() => {
    const doc = $doc();
    if (!doc) return;
    const now = boxOf(doc.activeElement);
    for (const box of draft.boxes) if (box !== now) box.classList.remove('has-focus');
    render(draft);
  }, 0);
}

/** Something the user changed: marked, and saved once they pause. */
function touch(draft, field) {
  draft.dirty.add(field);
  // Whatever was said of the last try is old now.
  draft.error = '';
  clearTimeout(draft.timer);
  if (draft.view && (draft.view.status === 'open' || draft.view.status === 'failed')) draft.timer = setTimeout(() => save(draft), SAVE_MS);
}

/** The unsaved edits go to main (the same patch Send would carry, less the unfinished text in an address box). */
async function save(draft) {
  clearTimeout(draft.timer);
  draft.timer = 0;
  if (!draft.transport || draft.dead) return;
  if (stateOf(draft.view, draft, draft.now()) !== 'open') return;
  if (draft.saving) {
    draft.again = true;
    return;
  }
  const patch = savablePatch(patchOf(draft));
  if (!Object.keys(patch).length) return;
  draft.saving += 1;
  let reply = null;
  try {
    reply = await draft.transport.edit(patch, draft.view.rev);
  } catch {
    reply = { ok: false, error: 'offline' };
  }
  draft.saving -= 1;
  if (reply?.compose) absorb(draft, reply.compose, reply.ok === false ? null : patch);
  // A bad address is already shown on its chip, and keeps Send off (as does too many: the reason's under the box); the rest
  // is said once, under the box.
  if (reply?.ok === false && !['bad-address', 'too-many', 'stale'].includes(reply.error)) draft.error = errorWords(reply.error);
  else if (reply?.ok !== false) draft.error = '';
  if (draft.again) {
    draft.again = false;
    if (!reply || reply.ok !== false) draft.timer = setTimeout(() => save(draft), SAVE_MS);
  }
  render(draft);
}

/** Send: everything the user's changed goes at once, so nothing waiting to be saved is missed. */
async function send(draft) {
  if (draft.busy || !draft.transport || stateOf(draft.view, draft, draft.now()) !== 'open') return;
  for (const key of LISTS) commitTyped(draft, key, true);
  const check = sendCheck(draft.local, draft.view, draft.typed, heldOf(draft));
  if (!check.ok) return void render(draft);
  clearTimeout(draft.timer);
  draft.timer = 0;
  const patch = patchOf(draft);
  draft.busy = 'sending';
  draft.error = '';
  draft.retried = false;
  render(draft);
  draft.feel('medium');
  // The keyboard goes with it: it's out of their hands now.
  putKeyboardAway();
  let reply = null;
  try {
    reply = await draft.transport.send(patch, draft.view.rev);
  } catch {
    reply = { ok: false, error: 'offline' };
  }
  draft.busy = '';
  if (reply?.compose) absorb(draft, reply.compose, reply.ok === false ? null : patch);
  if (reply?.ok === false) {
    draft.error = errorWords(reply.error);
    draft.feel('error');
  } else if (!reply?.compose && !FINAL.has(draft.view.status)) {
    // Taken, with no view to say how: on its way until main says more. What Send carried went with it (main applies the
    // patch and approves in one step), so none of it is "not yet saved": the receipt won't say a change was left out.
    for (const key of Object.keys(patch)) draft.dirty.delete(key === 'removeAttachments' ? 'removed' : key);
    absorb(draft, { ...draft.view, status: 'sending' }, null, { silent: true });
  }
  render(draft);
}

async function cancel(draft) {
  if (draft.busy || !draft.transport) return;
  clearTimeout(draft.timer);
  draft.timer = 0;
  draft.busy = 'cancelling';
  render(draft);
  draft.feel('selection');
  putKeyboardAway();
  let reply = null;
  try {
    reply = await draft.transport.cancel(draft.view.rev);
  } catch {
    reply = { ok: false, error: 'offline' };
  }
  draft.busy = '';
  if (reply?.compose) absorb(draft, reply.compose, null, { silent: true });
  if (reply?.ok === false) draft.error = errorWords(reply.error);
  // Taken: shown as not sent at once, before main says so.
  else if (!FINAL.has(draft.view.status)) absorb(draft, { ...draft.view, status: 'cancelled' }, null, { silent: true });
  render(draft);
}

async function undo(draft) {
  if (draft.busy || !draft.transport) return;
  draft.busy = 'undoing';
  render(draft);
  draft.feel('selection');
  let reply = null;
  try {
    reply = await draft.transport.undo(draft.view.rev);
  } catch {
    reply = { ok: false, error: 'offline' };
  }
  draft.busy = '';
  if (reply?.compose) absorb(draft, reply.compose, null, { silent: true });
  draft.error = reply?.ok === false ? errorWords(reply.error) : '';
  render(draft);
}

/** Something the user took off the email. */
function removeFile(draft, i) {
  if (draft.busy) return;
  draft.removed.add(i);
  draft.feel('selection');
  touch(draft, 'removed');
  render(draft);
}

let whys = 0;

/** The box, built once for an email: its parts kept on `cb` and drawn by `renderBox`. */
function build(draft) {
  const root = el('div', 'compose-box');
  root.setAttribute('role', 'group');
  root.setAttribute('aria-label', 'Email');
  root.dataset.id = draft.id;

  const head = el('div', 'cb-head');
  const mode = el('span', 'cb-mode');
  const edited = el('span', 'cb-edited', 'Edited');
  const done = el('button', 'cb-done', 'Done');
  done.type = 'button';
  done.setAttribute('aria-label', 'Put the keyboard away');
  done.addEventListener('click', putKeyboardAway);
  head.append(mode, edited, done);

  const sheet = el('div', 'cb-sheet');
  const fromRow = el('div', 'cb-row cb-from');
  const fromValue = el('span', 'cb-value');
  fromRow.append(el('span', 'cb-label', 'From'), fromValue);

  const to = addressRow(draft, 'to', 'To');
  const cc = addressRow(draft, 'cc', 'Cc');
  const bcc = addressRow(draft, 'bcc', 'Bcc');
  const more = el('button', 'cb-more', 'Cc/Bcc');
  more.type = 'button';
  more.setAttribute('aria-label', 'Add Cc and Bcc');
  more.addEventListener('click', () => {
    draft.showCc = true;
    render(draft);
    cc.input.focus?.();
  });
  // At the end of To's own line of chips and typing: when an address fills the line, it and the next box wrap together.
  to.field.append(more);

  const subjectRow = el('div', 'cb-row cb-subject');
  const subjectInput = el('input', 'cb-input cb-subject-input');
  subjectInput.type = 'text';
  subjectInput.dataset.field = 'subject';
  subjectInput.maxLength = LIMITS.subject;
  for (const [attribute, value] of [['aria-label', 'Subject'], ['enterkeyhint', 'next'], ['autocomplete', 'off']]) subjectInput.setAttribute(attribute, value);
  const subjectFixed = el('span', 'cb-fixed');
  const subjectHinted = el('p', 'cb-hint');
  subjectHinted.setAttribute('role', 'note');
  const subjectField = el('div', 'cb-field');
  subjectField.append(subjectInput, subjectFixed);
  subjectRow.append(el('span', 'cb-label', 'Subject'), subjectField);
  subjectInput.addEventListener('focus', () => focused(draft, 'subject'));
  subjectInput.addEventListener('blur', () => blurred(draft, 'subject'));
  subjectInput.addEventListener('input', () => {
    draft.local.subject = subjectInput.value;
    touch(draft, 'subject');
    render(draft);
  });
  subjectInput.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') {
      event.preventDefault?.();
      body.focus?.();
    }
  });

  const body = el('textarea', 'cb-body');
  body.dataset.field = 'body';
  body.rows = 4;
  body.setAttribute('aria-label', 'Message');
  body.setAttribute('placeholder', 'Write your message');
  body.setAttribute('autocapitalize', 'sentences');
  body.addEventListener('focus', () => focused(draft, 'body'));
  body.addEventListener('blur', () => blurred(draft, 'body'));
  body.addEventListener('input', () => {
    draft.local.body = body.value;
    autosize(body);
    touch(draft, 'body');
    render(draft);
  });

  // What main says of the draft as it stands, while it's open ("Sends as plain text: formatting dropped"): said under the
  // words it's about, not under the box, where an error is.
  const info = el('p', 'cb-info');
  info.setAttribute('role', 'note');

  const quoted = el('blockquote', 'cb-quoted');
  quoted.setAttribute('aria-label', 'The message this answers');
  const quotedHead = el('p', 'cb-quoted-head');
  const quotedText = el('p', 'cb-quoted-text');
  quoted.append(quotedHead, quotedText);

  const files = el('ul', 'cb-files');
  files.setAttribute('aria-label', 'Attachments');

  sheet.append(fromRow, to.row, cc.row, bcc.row, subjectRow, subjectHinted, files, body, info, quoted);

  const folded = el('div', 'cb-summary');
  folded.setAttribute('role', 'status');
  const foldedGlyph = el('span', 'cb-summary-glyph');
  const foldedText = el('span', 'cb-summary-text');
  const undoButton = el('button', 'cb-undo', 'Undo');
  undoButton.type = 'button';
  undoButton.addEventListener('click', () => undo(draft));
  // Under the line, when what went isn't all they'd written: a change not yet saved when it was approved from elsewhere.
  const foldedNote = el('span', 'cb-summary-note');
  folded.append(foldedGlyph, foldedText, undoButton, foldedNote);

  const foot = el('div', 'cb-foot');
  const note = el('p', 'cb-note');
  note.setAttribute('role', 'status');
  const why = el('p', 'cb-why');
  why.id = `cb-why-${(whys += 1)}`;
  why.setAttribute('role', 'status');
  // An email Jester asked about that didn't go: the question's over, so there's nothing here to tap, only the way on.
  const again = el('p', 'cb-again', 'Ask Jester to try again.');
  const acts = el('div', 'cb-acts');
  const sendButton = el('button', 'cb-send');
  sendButton.type = 'button';
  const sendText = el('span', 'cb-send-text', 'Send');
  const spin = el('span', 'cb-spin');
  spin.setAttribute('aria-hidden', 'true');
  sendButton.append(spin, sendText);
  sendButton.addEventListener('click', () => {
    if (sendButton.disabled) return;
    if (draft.view && stateOf(draft.view, draft, draft.now()) === 'failed') {
      // Retry (a reply under an email, whose offer main opens again): the box opens again, to look over and send again.
      // Not for a question he asked: its answer was taken and the draft closed, so a Send now would only be "already done"
      // and what they typed lost; there it's his to try again (renderBox shows no Retry).
      if (draft.view.source === 'ask') return;
      draft.retried = true;
      draft.feel('selection');
      render(draft);
      return;
    }
    send(draft);
  });
  const cancelButton = el('button', 'cb-cancel', 'Cancel');
  cancelButton.type = 'button';
  cancelButton.addEventListener('click', () => cancel(draft));
  acts.append(sendButton, cancelButton);
  foot.append(note, why, again, acts);

  root.append(head, sheet, folded, foot);
  root.cb = { draft, dead: false, parts: { to, cc, bcc, mode, edited, done, sheet, fromRow, fromValue, more, subjectRow, subjectInput, subjectFixed, subjectHinted, body, quoted, quotedHead, quotedText, files, folded, foldedGlyph, foldedText, undoButton, foldedNote, info, foot, note, why, again, acts, sendButton, sendText, spin, cancelButton, filesSign: '' } };
  return root;
}

/** The "+N more" at the end of a row cut at its limit: a button that opens the rest (a row that's open and still long is just words). */
function moreButton(draft, key, hidden, tag = 'button') {
  const more = el(tag, `cb-more-items${tag === 'button' ? '' : ' is-static'}`, `+${hidden} more`);
  if (tag === 'button') {
    more.type = 'button';
    more.setAttribute('aria-label', `Show ${hidden} more`);
    more.addEventListener('click', () => {
      draft.expanded.add(key);
      render(draft);
    });
  }
  return more;
}

/**
 * Chips, drawn again only when what they say has changed. A list is drawn up to what main will send (50) and the rest is a
 * "+N more" that opens it: nothing that would go is left out of sight (sendCheck refuses a list over the limit).
 */
function drawChips(draft, key, parts, editable) {
  const open = draft.expanded.has(key);
  const shown = draft.local[key].slice(0, open ? MOST_DRAWN : LIMITS.addresses);
  const hidden = draft.local[key].length - shown.length;
  const bad = shown.map((address) => !isValidAddress(address));
  const sign = `${editable ? 1 : 0}|${open ? 1 : 0}|${hidden}|${shown.join('\n')}|${bad.map(Number).join('')}`;
  if (parts.sign === sign) return;
  parts.sign = sign;
  const chips = shown.map((address, index) => {
    const chip = el('span', `cb-chip${bad[index] ? ' is-bad' : ''}`);
    // A button to change it; once it can't be changed (on its way, or over), words, which can be selected and copied.
    const text = el(editable ? 'button' : 'span', 'cb-chip-text', address);
    if (editable) {
      text.type = 'button';
      text.setAttribute('aria-label', `${address}${bad[index] ? ' (not a valid address)' : ''}: change it`);
      text.addEventListener('click', () => editChip(draft, key, index, parts.input));
    }
    const x = el('button', 'cb-chip-x');
    x.type = 'button';
    x.disabled = !editable;
    x.setAttribute('aria-label', `Remove ${address}`);
    x.append(glyph('i-close'));
    x.addEventListener('click', () => removeChip(draft, key, index));
    if (bad[index]) chip.setAttribute('aria-invalid', 'true');
    chip.append(text, x);
    return chip;
  });
  if (hidden > 0) chips.push(moreButton(draft, key, hidden, editable && !open ? 'button' : 'span'));
  parts.chips.replaceChildren(...chips);
}

function drawFiles(draft, parts, editable) {
  const list = keptAttachments(draft.view, [...draft.removed], [...draft.known]);
  const open = draft.expanded.has('files');
  const shown = list.slice(0, open ? MOST_DRAWN : LIMITS.attachments);
  const hidden = list.length - shown.length;
  const originals = draft.view.originalAttachments;
  const sign = `${editable ? 1 : 0}|${open ? 1 : 0}|${hidden}|${shown.map((file) => `${file.i}:${file.name}:${file.size ?? ''}`).join('\n')}|${originals.map((file) => `${file.name}:${file.size ?? ''}`).join('\n')}`;
  if (parts.filesSign === sign) return list.length + originals.length;
  parts.filesSign = sign;
  const items = shown.map((file) => {
    const item = el('li', 'cb-file');
    const size = fileSize(file.size);
    item.append(glyph('i-note'), el('span', 'cb-file-name', file.name), ...(size ? [el('span', 'cb-file-size', size)] : []));
    const x = el('button', 'cb-file-x');
    x.type = 'button';
    x.disabled = !editable;
    x.setAttribute('aria-label', `Remove the attachment ${file.name}`);
    x.append(glyph('i-close'));
    x.addEventListener('click', () => removeFile(draft, file.i));
    item.append(x);
    return item;
  });
  if (hidden > 0) {
    const row = el('li', 'cb-more-row');
    row.append(moreButton(draft, 'files', hidden, editable && !open ? 'button' : 'span'));
    items.push(row);
  }
  // A forward's own files go with it as they are: shown (so what's sent is what's seen), with nothing to take them off by.
  for (const file of originals) {
    const item = el('li', 'cb-file is-original');
    const size = fileSize(file.size);
    item.append(glyph('i-note'), el('span', 'cb-file-name', file.name), ...(size ? [el('span', 'cb-file-size', size)] : []), el('span', 'cb-file-tag', 'with the original'));
    items.push(item);
  }
  parts.files.replaceChildren(...items);
  return list.length + originals.length;
}

/** One box, drawn from the view and the draft: only what's changed is touched, so a field in use keeps its caret. */
function renderBox(draft, box) {
  const { parts } = box.cb;
  const view = draft.view;
  const now = draft.now();
  const state = stateOf(view, draft, now);
  const open = state === 'open';
  const folded = foldedState(view, state);
  const check = sendCheck(draft.local, view, draft.typed, heldOf(draft));
  const editedNow = view.edited || Object.keys(patchOf(draft)).length > 0;
  // A question he asked that didn't go is over (its answer was taken, its draft closed): nothing to retry here.
  const asked = view.source === 'ask';

  const editing = !!box.classList?.contains?.('has-focus');
  const classes = `compose-box is-${state}${view.source === 'offer' ? ' is-offer' : ''}${folded ? ' is-folded' : ''}${editedNow ? ' is-edited' : ''}${editing ? ' has-focus' : ''}`;
  if (box.className !== classes) box.className = classes;
  box.dataset.state = state;
  box.dataset.mode = view.mode;
  setAttr(box, 'aria-busy', state === 'sending');
  setText(parts.mode, modeLabel(view.mode));
  setHidden(parts.edited, !editedNow || folded);
  setHidden(parts.sheet, folded);
  setHidden(parts.folded, !folded);

  // From: shown, never changed here.
  setHidden(parts.fromRow, !view.from);
  if (view.from) setText(parts.fromValue, view.from.label && view.from.label !== view.from.email ? `${view.from.label} · ${view.from.email}` : view.from.email);

  // To, Cc and Bcc: chips, and the box for the next. Cc and Bcc appear once asked for, or as soon as they hold anything.
  const showCc = draft.showCc || draft.local.cc.length > 0 || draft.local.bcc.length > 0 || !!draft.typed.cc || !!draft.typed.bcc;
  for (const key of LISTS) {
    const row = parts[key];
    drawChips(draft, key, row, open);
    if (!isFocused(row.input) && row.input.value !== draft.typed[key]) row.input.value = draft.typed[key];
    row.input.readOnly = !open;
    // A reply whose people main couldn't read says so where they'd be, rather than showing an empty To as if it were fine.
    const empty = key === 'to' && !draft.local.to.length && !draft.typed.to;
    setAttr(row.input, 'placeholder', empty ? (view.blind && (view.mode === 'reply' || view.mode === 'replyAll') ? 'Who is this to?' : 'Add a recipient') : null);
  }
  parts.to.row.classList?.toggle?.('is-blind', open && check.reason === BLIND_WORDS);
  setHidden(parts.cc.row, !showCc);
  setHidden(parts.bcc.row, !showCc);
  setHidden(parts.more, showCc);

  // Subject: a field where it can be changed; where it can't (a reply's, a forward's), dimmed words, and why.
  const subjectField = view.subjectEditable;
  setHidden(parts.subjectInput, !subjectField);
  setHidden(parts.subjectFixed, subjectField);
  if (subjectField) {
    if (!isFocused(parts.subjectInput) && parts.subjectInput.value !== draft.local.subject) parts.subjectInput.value = draft.local.subject;
    parts.subjectInput.readOnly = !open;
  } else setText(parts.subjectFixed, view.subject || 'No subject');
  setAttr(parts.subjectRow, 'aria-disabled', subjectField ? null : 'true');
  parts.subjectRow.classList?.toggle?.('is-fixed', !subjectField);
  const hint = subjectHint(view);
  setText(parts.subjectHinted, hint);
  setHidden(parts.subjectHinted, !hint);

  // The message: as it will read, growing as it's written.
  parts.body.maxLength = view.source === 'offer' ? LIMITS.offerBody : LIMITS.body;
  if (!isFocused(parts.body) && parts.body.value !== draft.local.body) {
    parts.body.value = draft.local.body;
    autosize(parts.body);
  }
  parts.body.readOnly = !open;
  // What main says of how it'll go, while it's open and can be changed ("Sends as plain text: formatting dropped"): its
  // `notice`, or a `note` it gives an open email (a failed one's note is the error, under the box).
  const info = open && view.status === 'open' ? view.notice || view.note : '';
  setText(parts.info, info);
  setHidden(parts.info, !info);

  // What it answers or forwards, to look at.
  setHidden(parts.quoted, !view.quoted);
  if (view.quoted) {
    setText(parts.quotedHead, [view.quoted.from, view.quoted.subject].filter(Boolean).join(' · '));
    setText(parts.quotedText, view.quoted.snippet);
  }

  setHidden(parts.files, drawFiles(draft, parts, open) === 0);

  // Folded to a line: what's been done, or its seconds to undo.
  if (folded) {
    // What main has, never what's typed here and not yet saved: an email approved from elsewhere in that moment went as
    // main had it, and a line that said otherwise would tell them it went to someone it didn't.
    setText(parts.foldedText, summaryLine(view, state, now, null));
    const missed = state !== 'cancelled' && draft.dirty.size > 0;
    setText(parts.foldedNote, missed ? 'Your last change wasn’t included.' : '');
    setHidden(parts.foldedNote, !missed);
    setHidden(parts.undoButton, state !== 'undo');
    parts.undoButton.disabled = !!draft.busy;
    if (!parts.foldedGlyph.firstChild || parts.foldedGlyph.dataset.glyph !== state) {
      parts.foldedGlyph.dataset.glyph = state;
      parts.foldedGlyph.replaceChildren(glyph(state === 'sent' ? 'i-tick' : state === 'cancelled' ? 'i-close' : 'i-mail'));
    }
  }

  // Under the box: what's gone wrong, why Send is off, then Send and Cancel.
  setHidden(parts.foot, folded);
  const note = draft.error || (state === 'failed' || (draft.retried && view.note) ? view.note || 'It didn’t send.' : '');
  setText(parts.note, note);
  setHidden(parts.note, !note);
  setText(parts.why, open ? check.reason : '');
  setHidden(parts.why, !open || !check.reason);
  const failed = state === 'failed';
  const over = failed && asked;
  setHidden(parts.acts, over);
  setHidden(parts.again, !over);
  setText(parts.sendText, failed ? 'Retry' : 'Send');
  parts.sendButton.disabled = over || state === 'sending' || !!draft.busy || (open && !check.ok);
  setAttr(parts.sendButton, 'aria-describedby', open && check.reason ? parts.why.id : null);
  parts.sendButton.classList?.toggle?.('is-busy', state === 'sending');
  parts.cancelButton.disabled = !!draft.busy;
  // Folded, its fields are hidden: a browser may not say the one that had the keyboard has lost it, so "Done" isn't kept for it.
  setHidden(parts.done, !editing || folded);

  if (state === 'undo') countdown();
}

/** Every box of an email drawn again. Boxes taken away (disposed, or no longer in the page) are let go. */
function render(draft) {
  if (!$doc()) return;
  for (const box of [...draft.boxes]) {
    // One that was on the page and isn't now is let go; one not yet put there (a card made a moment before it's placed)
    // isn't.
    if (box.isConnected) box.cb.attached = true;
    if (box.cb.dead || (box.isConnected === false && box.cb.attached)) {
      draft.boxes.delete(box);
      continue;
    }
    renderBox(draft, box);
  }
}

// ——— The seconds to undo, counted down ———

let ticker = 0;
/** Counting down only while some box has an Undo with seconds left. */
function countdown() {
  if (ticker) return;
  ticker = setInterval(() => tickCompose(), 1000);
  ticker.unref?.();
}

/** One tick: boxes in their undo seconds say how many are left, and change when they're up. */
export function tickCompose() {
  let waiting = false;
  for (const draft of drafts.values()) {
    if (!draft.view) continue;
    const state = stateOf(draft.view, draft, draft.now());
    if (state === 'undo') waiting = true;
    // Up now (or was): the box says so, whatever it said a second ago.
    if (state === 'undo' || draft.undoShown) {
      draft.undoShown = state === 'undo';
      render(draft);
    }
  }
  if (!waiting && ticker) {
    clearInterval(ticker);
    ticker = 0;
  }
}

// ——— What cards.js uses ———

/**
 * The email box for one email.
 * @param {object} compose  main's `compose` view
 * @param {{edit:(patch:object, rev:number)=>Promise<object>, send:(patch:object, rev:number)=>Promise<object>, cancel:(rev:number)=>Promise<object>, undo:(rev:number)=>Promise<object>}} transport
 *   each answers main's `{ok, compose?, error?}`; `undo` is for the offer path only
 * @param {{now?:()=>number, feel?:(style:string)=>void}} [options]  now: the clock the undo seconds count by; feel: a tap felt
 * @returns {HTMLElement|null}
 */
export function composeBox(compose, transport, options = {}) {
  const view = cleanView(compose);
  if (!view) return null;
  const draft = draftFor(view, transport, options);
  const box = build(draft);
  box.composeId = draft.id;
  draft.boxes.add(box);
  renderBox(draft, box);
  // Its height is only known once it's on the page: after it's been put there, and when its width changes.
  const fit = () => autosize(box.cb.parts.body);
  if (typeof globalThis.requestAnimationFrame === 'function') globalThis.requestAnimationFrame(() => globalThis.requestAnimationFrame(fit));
  if (typeof globalThis.ResizeObserver === 'function') {
    try {
      new globalThis.ResizeObserver(() => {
        if (!box.cb.dead && !isFocused(box.cb.parts.body)) fit();
      }).observe(box);
    } catch {
      /* drawn without watching */
    }
  }
  return box;
}

/** The box drawn again for a newer view of its email (not rebuilt: a field in use keeps its caret). */
export function update(box, compose) {
  const draft = box?.cb?.draft;
  if (!draft) return box;
  absorb(draft, compose);
  return box;
}

/** A box taken off its card (drawn again as another, or the card's no longer an email): it's no longer kept up to date. */
export function disposeBox(box) {
  if (!box?.cb) return;
  box.cb.dead = true;
  box.cb.draft.boxes.delete(box);
}

/** The same, by the email's id, for a view that came without a box in hand. Whether it was taken. */
export function takeCompose(compose) {
  const view = cleanView(compose);
  const draft = view && drafts.get(view.id);
  return draft ? absorb(draft, compose) : false;
}

/** Whether a box's email has the keyboard, and which of its fields, for putting it back after a redraw. */
export function captureFocus() {
  const active = $doc()?.activeElement;
  const box = boxOf(active);
  const field = active?.dataset?.field;
  if (!box || !field) return null;
  return { id: box.cb.draft.id, field, start: active.selectionStart ?? null, end: active.selectionEnd ?? null };
}

/** Puts the keyboard back in the field it was in (`captureFocus`'s), in the box now drawn for that email. */
export function restoreFocus(token) {
  if (!token) return false;
  const draft = drafts.get(token.id);
  const box = draft && [...draft.boxes].reverse().find((one) => !one.cb.dead && one.hidden !== true);
  const { parts } = box?.cb || {};
  const node = !parts ? null : LISTS.includes(token.field) ? parts[token.field].input : token.field === 'subject' ? parts.subjectInput : token.field === 'body' ? parts.body : null;
  if (!node || node.hidden) return false;
  node.focus?.({ preventScroll: true });
  if (token.start !== null) node.setSelectionRange?.(token.start, token.end ?? token.start);
  return true;
}

/** Whether a box has the keyboard now (cards.js leaves a card with one alone until it's put away). */
export function isEditing(root) {
  const active = $doc()?.activeElement;
  if (!active || !root) return false;
  for (let one = active; one; one = one.parentNode) if (one === root) return !!boxOf(active);
  return false;
}

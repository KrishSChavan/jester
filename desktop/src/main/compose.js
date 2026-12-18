/**
 * The email he's about to send, as a box the user can read and change before it goes (the user, 2026-12-17: "a box
 * setup like an email send box ... I should be able to click on any part of that UI to go in and change it myself,
 * and those changes should be reflected when I click send").
 *
 * Until now an email his model wrote (Gmail's send_message, reply or forward) was asked about as one long sentence,
 * and what was sent was exactly what the model wrote. Here the model's call becomes a *draft* held in memory while
 * the question waits: the pages draw it (`view`), the user changes it (`edit`), and when they say yes it's the draft's
 * `finalArgs` that go to Gmail, not the model's original. Every way of saying yes (a spoken yes, the card's Send, a 👍,
 * the Mac's Allow) approves the latest saved edit; every way of saying no throws the draft away.
 *
 * Pure: no Electron, no network, no clock but the one given. conversation.js opens a draft for the call, main.js shows
 * it and takes the pages' edits (the 'ask' source below; offers.js will be the 'offer' source for the reply drafts
 * under incoming mail), assistant.js keeps the question waiting while it's being edited.
 *
 * Privacy: an email's words and recipients live only in this module's memory and in the views sent to the pages on the
 * chat that asked. They are never logged, kept in a chat, or put on the lock screen: what leaves is `askLine` (spoken,
 * and on the Mac's Allow window: every recipient by role and the subject, no word of the body), `lockLine` (no names at
 * all: the chat kept, a push, the lock screen) and `logLine` (counts only).
 */
import { randomBytes } from 'node:crypto';

/** How long a compose approval waits with nobody touching it: every accepted edit starts this over (assistant.js touch). */
export const COMPOSE_IDLE_MS = 5 * 60 * 1000;
/** The most a page may send, as the contract says; past these an edit is refused, never silently cut. */
export const LIMITS = Object.freeze({ addresses: 50, address: 254, subject: 300, body: 20000, attachments: 20 });
/** A plain address, as Gmail's tools take them ("MUST be a valid plain email address"). */
export const ADDRESS = /^[^\s@<>",;]+@[^\s@<>",;]+\.[^\s@<>",;]+$/;
/** The Gmail tools that make an email, and what each is. A draft sent (`draftId`) isn't one: it can't be changed. */
const MODES = Object.freeze({ send_message: 'new', reply: 'reply', forward: 'forward' });
/** A draft nobody ended in this long is thrown away when the next opens (its approval is long over). */
const STALE_MS = 30 * 60 * 1000;
/** How many finished drafts are remembered by id and outcome only (no words), to tell "already sent" from "never was". */
const REMEMBERED = 40;
const STATUSES = ['open', 'sending', 'sent', 'cancelled', 'failed'];
const WHOLE = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f]/g;
/**
 * The direction controls that can make words read in another order than they were written (embeddings, overrides,
 * isolates): the only invisible characters taken out of words a person reads or writes. The zero-width joiners and
 * the direction marks stay: a family or a woman-technologist emoji, and Persian or Indic spelling, are made of them, and
 * until 2026-12-17 an edit of any one word of a body took them out of the whole of it. (offers.js strips the same.)
 */
export const BIDI = /[\u202a-\u202e\u2066-\u2069]/g;
/**
 * Everything invisible that could pass for a letter or hide in a name: out of an address, and of a name or label shown
 * beside one. Every format character (Unicode Cf: the zero-width and direction ones, the soft hyphen, the Arabic and
 * musical marks, the tag characters), and the few that format nothing but still draw nothing: the Mongolian vowel
 * separator, the variation selectors and the unassigned tag-block code points.
 */
const INVISIBLE = /[\p{Cf}\u00ad\u180e\ufe00-\ufe0f\u{e0000}-\u{e007f}]/gu;

/** Prose (a subject): one line, control and direction characters out, at most `most` characters. */
const one = (text, most) => String(text ?? '').replace(WHOLE, ' ').replace(BIDI, '').replace(/\s+/g, ' ').trim().slice(0, most);
/** A name or label (an account's, the message being answered's): the same, with every invisible character out too. */
const nameOf = (text, most) => String(text ?? '').replace(WHOLE, ' ').replace(INVISIBLE, '').replace(/\s+/g, ' ').trim().slice(0, most);

/** The entities an HTML body is read with: the common named ones and numbered characters (half of a surrogate pair is nothing). */
function decoded(text) {
  const character = (code) => (code <= 0x10ffff && !(code >= 0xd800 && code <= 0xdfff) ? String.fromCodePoint(code) : ' ');
  return String(text)
    .replace(/&nbsp;/gi, ' ')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&#x([0-9a-f]{1,6});/gi, (whole, code) => character(parseInt(code, 16)))
    .replace(/&#(\d{1,7});/g, (whole, code) => character(Number(code)))
    .replace(/&amp;/gi, '&');
}

/** A link's address and its words as one: the same address (without its scheme, "www." or a closing slash) reads as the address alone. */
const sameLink = (text, url) => {
  // The closing slashes are counted back from the end: a pattern for them (/\/+$/) tries every slash of a long run in turn.
  const bare = (value) => {
    const plain = value.toLowerCase().replace(/^[a-z][a-z0-9+.-]*:\/\//, '').replace(/^www\./, '');
    let end = plain.length;
    while (end > 0 && plain[end - 1] === '/') end -= 1;
    return plain.slice(0, end);
  };
  return bare(text) === bare(url);
};

/** The most an `htmlBody` is read to (composeOf): longer, and what's shown is the first of it and it can't be sent until it's shortened. */
export const MOST_HTML = 60000;

/**
 * What a tag pattern is run over: the text up to its last ">", the rest left as it is. Every tag ends in ">", so no tag
 * is in what comes after it; and in what comes before it every "<" has a ">" somewhere after, so a pattern that reads
 * to the next ">" never reads to the end of the text and finds nothing there. Without this, a body of 30 000 "<a "
 * or a hundred thousand "<" read to the end for each one: three seconds in the main process (2026-12-17 re-verification).
 */
const tagged = (text, change) => {
  const cut = text.lastIndexOf('>') + 1;
  return cut === text.length ? change(text) : change(text.slice(0, cut)) + text.slice(cut);
};
/** Every tag out of some text, its words kept. */
const withoutTags = (text) => tagged(text, (head) => head.replace(/<[^>]*>/g, ''));

/** <script> and <style>, and what's between them and their closing tag, out. A kind with no closing tag left after the one just read has none after any later one: not searched for again. */
function withoutScripts(text) {
  const open = /<(script|style)[^>]*>/gi;
  const closes = { script: /<\/script\s*>/gi, style: /<\/style\s*>/gi };
  const unclosed = new Set();
  let out = '';
  let at = 0;
  let found;
  while ((found = open.exec(text))) {
    const name = found[1].toLowerCase();
    if (unclosed.has(name)) continue;
    closes[name].lastIndex = open.lastIndex;
    const close = closes[name].exec(text);
    if (!close) {
      unclosed.add(name);
      continue;
    }
    out += text.slice(at, found.index);
    at = closes[name].lastIndex;
    open.lastIndex = at;
  }
  return out + text.slice(at);
}

/** Each <a …>…</a> made `change(attributes, inner)`; one with no </a> after it is left, and so is every one after it. */
function withLinks(text, change) {
  const open = /<a\b([^>]*)>/gi;
  const close = /<\/a\s*>/gi;
  let out = '';
  let at = 0;
  let found;
  while ((found = open.exec(text))) {
    close.lastIndex = open.lastIndex;
    const end = close.exec(text);
    if (!end) break;
    out += text.slice(at, found.index) + change(found[1], text.slice(open.lastIndex, end.index));
    at = close.lastIndex;
    open.lastIndex = at;
  }
  return out + text.slice(at);
}

/** What each kind of tag becomes, in this order (each a pattern for plainOf, run by `tagged`). A table's cells are told apart by " | " and its rows by a line. */
const TAG_WORDS = [
  [/<br\s*\/?>/gi, '\n'],
  [/<\/t[dh]\s*>\s*(?=<t[dh]\b)/gi, ' | '],
  [/<(?:p|div|h[1-6]|blockquote|ul|ol|table|caption)\b[^>]*>/gi, '\n'],
  [/<\/(?:p|div|h[1-6]|blockquote|ul|ol|table|caption)\s*>/gi, '\n\n'],
  [/<\/(?:li|tr)\s*>/gi, '\n'],
  [/<li[^>]*>/gi, '• '],
  [/<[^>]*>/g, '']
];

/**
 * An HTML body as plain words, for showing it and sending it (an email with an `htmlBody` always goes as these words,
 * never as the HTML: see composeOf): tags go; a paragraph ends in a blank line and a line break in a new one; a table's
 * cells are told apart by " | " and its rows by a line; a link keeps where it goes, "the agenda (https://…)", or just
 * the address when its words are the address; common entities are read, and the control and direction characters are
 * taken out AFTER that, so "&#x202E;" is no way to get an override into the words. It is not an HTML parser and doesn't
 * pretend to be: what it makes is what's shown and what's sent, so however the HTML hides a link (an unclosed <a>, a
 * data-href, a title), the recipient reads what the box says. Its cost is in step with the text's length however the
 * tags are broken (an unclosed "<", a hundred thousand "<a "): composeOf also cuts what it reads at MOST_HTML.
 */
export function plainOf(html) {
  let text = tagged(String(html ?? ''), withoutScripts);
  text = tagged(text, (head) => withLinks(head, (attributes, inner) => {
    const href = /\bhref\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/i.exec(attributes);
    const url = decoded(href?.[1] ?? href?.[2] ?? href?.[3] ?? '').trim();
    const words = decoded(withoutTags(inner)).replace(/\s+/g, ' ').trim();
    // Kept as the text it was (entities still encoded), with nothing in it that a later pass would take for a tag.
    const safe = (value) => value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
    if (!url || url.startsWith('#')) return safe(words);
    if (!words || sameLink(words, url)) return safe(url);
    return `${safe(words)} (${safe(url)})`;
  }));
  for (const [pattern, words] of TAG_WORDS) text = tagged(text, (head) => head.replace(pattern, words));
  // Last, and on the decoded text: an entity ("&#x202E;", "&#7;") turns into the character it names only here. A run of
  // spaces before a line's end is told from its start (a lookbehind): the pattern tried every space of a long run in turn.
  return decoded(text).replace(WHOLE, ' ').replace(BIDI, '').replace(/(?<![ \t])[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
}

/** The first `most` characters of some text, without the half of a surrogate pair at its end. */
const cutAt = (text, most) => (/[\ud800-\udbff]/.test(text[most - 1] ?? '') ? text.slice(0, most - 1) : text.slice(0, most));

/** A body as it's kept: line endings made plain and control and direction characters out (the joiners and marks stay: BIDI). */
const bodyOf = (text) => String(text ?? '').replace(/\r\n?/g, '\n').replace(WHOLE, '').replace(BIDI, '');
/** Two bodies, as the same words: trailing space and line endings don't make an edit. */
const sameBody = (a, b) => bodyOf(a).trimEnd() === bodyOf(b).trimEnd();
/** One address as it was typed or written, without its name: "Sam <sam@x.edu>" is "sam@x.edu". Not checked (ADDRESS does). */
export function plainAddress(text) {
  let address = String(text ?? '').replace(WHOLE, ' ').replace(INVISIBLE, '').trim();
  const angle = address.match(/<([^<>]*)>\s*$/);
  if (angle) address = angle[1].trim();
  return address.replace(/^mailto:/i, '').trim();
}

/** The entries of a typed list ("a@x.com, Doe, J <j@y.org>; \"Lee, K\" <k@z.net>"), split where a comma or semicolon is outside quotes and <>. */
function entriesOf(text) {
  const out = [];
  let current = '';
  let quoted = false;
  let angled = false;
  for (const char of String(text)) {
    if (char === '"') quoted = !quoted;
    else if (!quoted && char === '<') angled = true;
    else if (!quoted && char === '>') angled = false;
    if (!quoted && !angled && /[,;\n]/.test(char)) {
      out.push(current);
      current = '';
    } else current += char;
  }
  out.push(current);
  return out;
}

/**
 * A list of people as the model or a page wrote it (an array of strings or {email}, or one typed string), as plain
 * addresses, unchecked, once each. One pass with a Set (it was a scan of the list for every address, so a long list
 * stalled the main process: 10 000 took a second). `most`: stop once there are more than that, for a caller that only
 * needs to know it was too many.
 */
function shownList(value, most = Infinity) {
  const items = Array.isArray(value) ? value : value === undefined || value === null || value === '' ? [] : [value];
  const out = [];
  const seen = new Set();
  for (const item of items) {
    const parts = typeof item === 'string' ? entriesOf(item) : [item?.email ?? item?.emailAddress ?? item?.address ?? ''];
    for (const part of parts) {
      const address = plainAddress(part);
      const key = address.toLowerCase();
      if (address && !seen.has(key)) {
        seen.add(key);
        out.push(address);
        if (out.length > most) return out;
      }
    }
  }
  return out;
}

/**
 * A list a page sent, checked: plain addresses with no repeats, each a real address, at most LIMITS.addresses. A list
 * far past that is refused before anything is read of it (a page's frame can be 8 MB). `tooMany`: it was the count
 * that failed (`bad` then names the extra ones, clipped), not an address.
 * @returns {{ok:true, list:string[]}|{ok:false, bad:string[], tooMany?:true}}
 */
export function addressList(value) {
  if (!Array.isArray(value) && typeof value !== 'string') return { ok: false, bad: [] };
  const room = LIMITS.addresses * (LIMITS.address + 2);
  const items = Array.isArray(value) ? value : [value];
  if (items.length > LIMITS.addresses * 2) return { ok: false, bad: [], tooMany: true };
  let size = 0;
  for (const item of items) size += typeof item === 'string' ? item.length : 40;
  if (size > room) return { ok: false, bad: [], tooMany: true };
  const list = shownList(value, LIMITS.addresses);
  const bad = list.filter((address) => address.length > LIMITS.address || !ADDRESS.test(address));
  if (bad.length) return { ok: false, bad: bad.map((address) => address.slice(0, 80)) };
  if (list.length > LIMITS.addresses) return { ok: false, tooMany: true, bad: list.slice(LIMITS.addresses).map((address) => address.slice(0, 80)) };
  return { ok: true, list };
}

const sameList = (a, b) => a.length === b.length && a.every((address, at) => address === b[at]);

/** An attachment's size in bytes from its base64 text (never from decoding it: files can be 25 MB). */
function bytesOf(content) {
  if (typeof content !== 'string' || !content) return undefined;
  const text = content.startsWith('data:') ? content.slice(content.indexOf(',') + 1) : content;
  const padding = text.endsWith('==') ? 2 : text.endsWith('=') ? 1 : 0;
  return Math.max(0, Math.floor((text.length * 3) / 4) - padding);
}

/** "Re: " or "Fwd: " in front of a subject that doesn't have it, as Gmail puts it. */
const prefixed = (subject, prefix) => (!subject ? '' : new RegExp(`^${prefix}:`, 'i').test(subject) ? subject : `${prefix}: ${subject}`);

/** Whether a Gmail tool call is an email the user can be shown and change: send_message, reply or forward, but not a saved draft sent. */
export const composable = (service, tool, args) => service === 'gmail' && Object.hasOwn(MODES, String(tool)) && !(args && typeof args === 'object' && args.draftId);

/** What the box says when what's sent has no formatting: shown beside the words, so it isn't a surprise. */
const PLAIN_NOTICE = 'Sends as plain text: formatting dropped';
/** What the box says when the `htmlBody` was too long to read all of (MOST_HTML): what's shown is the first of it, and it isn't sent as it stands. */
const LONG_NOTICE = 'This email is too long to show: shortening it is needed';

/**
 * A draft of the email a Gmail tool call is about to send, or null when the call isn't one the user can change (not
 * Gmail's send_message, reply or forward; or a saved draft sent by its `draftId`, which Gmail sends as it is).
 * The service is told by the caller from the Google connection, never from the tool's name: Messages has a
 * `send_message` too (conversation.js pluginCall).
 *
 * What's shown is what's sent (the user's box is only worth anything if it is): with nothing changed the model's own
 * `args` go as they are, unless the box had to show something other than what they say (a control character taken out,
 * a subject cut, a recipient written other than as shown, any `htmlBody` at all, a forward's `body` that Gmail has no
 * parameter for): then what goes is the words as shown (`normalised` in the view). An `htmlBody` is never sent: HTML can
 * hide what it says, so the box shows the plain words made of it and those are all that goes.
 * @param {string} service  the Google service ('gmail')
 * @param {string} tool  Gmail's own name for the tool
 * @param {object} args  what the model wrote, kept as it is: `finalArgs` hands it back unless something was edited
 * @param {{from?:{email?:string, label?:string}, accounts?:number, to?:string[], cc?:string[], subject?:string, quoted?:object, originalAttachments?:{name?:string, size?:number}[]}} [ctx]  what a
 *   read of the message being replied to or forwarded said (google-mcp.js composing): who it's from (and how many
 *   Google accounts are connected: with more than one, the question names it), who a plain reply
 *   goes to, its subject, and for a forward the files it carries. Best effort: with none, a reply's recipients are
 *   unknown (`blind` in the view) and can't be sent until the user says who.
 * @param {{id?:string, now?:() => number, onChange?:Function}} [more]  the store's (createDrafts)
 */
export function composeOf(service, tool, args, ctx = {}, { id = 'cmp-0', now = Date.now, onChange = () => undefined } = {}) {
  if (!composable(service, tool, args)) return null;
  const mode0 = MODES[String(tool)];
  const given = args && typeof args === 'object' && !Array.isArray(args) ? args : {};
  const mode = mode0 === 'reply' && given.replyAll === true ? 'replyAll' : mode0;
  const replying = mode === 'reply' || mode === 'replyAll';
  const forwarding = mode === 'forward';
  const textual = (value) => typeof value === 'string' && value.trim() !== '';

  // A reply-all whose model wrote an empty cc: Gmail reads an empty list as none given and adds its own Cc people, so
  // it is the same as none written, and the box shows those people (it isn't to hide who gets it). Sent without the empty list.
  const defaultedCc = mode === 'replyAll' && given.cc !== undefined && (given.cc === null || given.cc === '' || (Array.isArray(given.cc) && !given.cc.length)) && shownList(ctx.cc).length > 0;

  // What's shown first: the model's own words, and for a reply the recipients Gmail would use if it wrote none.
  const base = {
    to: shownList(replying && given.to === undefined ? ctx.to : given.to),
    cc: shownList(replying && (given.cc === undefined || defaultedCc) ? ctx.cc : given.cc),
    bcc: shownList(given.bcc),
    subject: mode === 'new' ? one(given.subject, LIMITS.subject) : one(prefixed(ctx.subject, forwarding ? 'Fwd' : 'Re'), LIMITS.subject),
    body: ''
  };
  // A reply's text is `body` and a forward's is `forwardText` (the schema's own word: it has no `body`); `htmlBody` is
  // the rich twin of either, and the part a recipient's mail program shows. HTML can hide what it says (a link whose
  // address isn't its words, an unclosed or nested <a>, a data-href, a character spelled as an entity), and no reading
  // of it is to be trusted over the recipient's own mail program. So an email that carries ANY `htmlBody` isn't sent as
  // HTML at all: the box shows the plain words made of it (plainOf: its links as "words (address)", its paragraphs as
  // blank lines), says so ("Sends as plain text: formatting dropped"), and what goes is exactly those words, with the
  // `htmlBody` left out. Then however the HTML was written, the recipient reads what the user did. One with no words at
  // all (an image, an empty paragraph) leaves the model's own words as the box's; one past MOST_HTML characters is read
  // that far, shown so, and can't go until the user has shortened it.
  const typed = forwarding ? given.forwardText : given.body;
  const hasText = textual(typed);
  const hasHtml = textual(given.htmlBody);
  // Any value but nothing: a blank or odd one has no words to show, but isn't let through either.
  const carriesHtml = given.htmlBody !== undefined && given.htmlBody !== null && given.htmlBody !== '';
  // A forward's `body` isn't a parameter of Gmail's tool: if it's all the model wrote, it's what it meant as the comment.
  const stray = forwarding && Object.hasOwn(given, 'body');
  // A forward whose comment the model left empty (`forwardText: ''`, or only spaces) sends none: Gmail's tool is not promised to take an empty string.
  const emptyComment = forwarding && typeof given.forwardText === 'string' && given.forwardText.trim() === '';
  // An `htmlBody` too long to read all of (MOST_HTML) is read as far as that, shown so, and not sent until the user has
  // shortened it (check): the tag patterns are never run over a model's runaway page.
  const tooLong = hasHtml && given.htmlBody.length > MOST_HTML;
  const fromHtml = hasHtml ? bodyOf(plainOf(tooLong ? cutAt(given.htmlBody, MOST_HTML) : given.htmlBody)) : '';
  // The model's own words, for an `htmlBody` that has none (an image, an empty paragraph): its words aren't lost with it.
  const ownWords = hasText ? bodyOf(typed) : stray && typeof given.body === 'string' ? bodyOf(given.body) : '';
  base.body = fromHtml.trim() ? fromHtml : ownWords;
  // Whether anything the model wrote was changed on its way into the box, so what's sent is the box's and not its own.
  const subjectChanged = mode === 'new' && String(given.subject ?? '') !== base.subject;
  const bodyChanged = hasText && bodyOf(typed) !== typed;
  // A recipient the model wrote that isn't as shown (a display name, a zero-width or direction character, angle
  // brackets, a duplicate, extra space, a list as one string or an {email}): what goes is the shown list, never its string.
  const rewritten = {};
  for (const key of ['to', 'cc', 'bcc']) {
    const wrote = given[key];
    const items = wrote === undefined || wrote === null || wrote === '' ? [] : Array.isArray(wrote) ? wrote : [wrote];
    // A list written as one string (even a lone address) goes as a list, as the box shows it, not as a string.
    rewritten[key] = wrote !== undefined && (!Array.isArray(wrote) && items.length > 0 || items.length !== base[key].length || items.some((item, at) => item !== base[key][at]));
  }
  // The model's empty cc on a reply-all is no rewrite of its list: it is dropped, so Gmail's own Cc people go as the box shows them.
  if (defaultedCc) rewritten.cc = false;
  const normalised = subjectChanged || bodyChanged || carriesHtml || stray || emptyComment || defaultedCc || rewritten.to || rewritten.cc || rewritten.bcc;
  const files = Array.isArray(given.attachments) ? given.attachments : [];
  // A reply always goes to someone: Gmail's default, which the box shows only if the read of the message said it. With no
  // one shown, the user hasn't been told who it goes to, so it isn't sent until they say.
  const blind = replying && !base.to.length;
  // The files the original message carries, which a forward sends too ("in addition to any attachments on the original").
  const originals = forwarding && Array.isArray(ctx.originalAttachments)
    ? ctx.originalAttachments.slice(0, LIMITS.attachments).map((file) => ({ name: nameOf(file?.name, 120) || 'attachment', ...(Number.isFinite(file?.size) && file.size >= 0 ? { size: Math.round(file.size) } : {}) }))
    : [];

  /** Where the user's changes are kept: the same fields, changed. */
  const fields = { to: [...base.to], cc: [...base.cc], bcc: [...base.bcc], subject: base.subject, body: base.body, removed: [] };
  let rev = 0;
  let status = 'open';
  let note = '';
  const openedAt = now();

  const edited = {
    to: () => !sameList(fields.to, base.to),
    cc: () => !sameList(fields.cc, base.cc),
    bcc: () => !sameList(fields.bcc, base.bcc),
    subject: () => mode === 'new' && fields.subject !== base.subject,
    body: () => !sameBody(fields.body, base.body),
    attachments: () => fields.removed.length > 0
  };
  const anyEdit = () => Object.values(edited).some((changed) => changed());
  // Too long to show, and still the cut text the box was opened with: shortening it (any change to its words) is what lets it go.
  const stillTooLong = () => tooLong && !edited.body();
  const kept = () => files.map((file, at) => ({ file, at })).filter(({ at }) => !fields.removed.includes(at));
  const quoted = ctx.quoted && typeof ctx.quoted === 'object' && (replying || forwarding)
    ? { from: nameOf(ctx.quoted.from, 120), subject: nameOf(ctx.quoted.subject, 200), snippet: nameOf(ctx.quoted.snippet, 300) }
    : null;
  const from = ctx.from && (ctx.from.email || ctx.from.label) ? { email: nameOf(ctx.from.email, 254), label: nameOf(ctx.from.label, 60) } : null;
  // With more than one Google account signed in, which one sends is part of the question (askLine names it); with one it's no news.
  const account = Number(ctx.accounts) > 1 && from ? from.email || from.label : '';

  const draft = {
    id,
    mode,
    openedAt,
    get rev() {
      return rev;
    },
    get status() {
      return status;
    },
    get edited() {
      return anyEdit();
    },
    /** The Google account it goes from, named in the question ('' unless more than one is connected: askLine). */
    get account() {
      return account;
    },

    /**
     * The compose view the pages draw (the contract's): no attachment content, only names and sizes. Beyond the
     * contract, each there only when it applies: `blind` (a reply whose recipients couldn't be read: nobody is shown
     * and Send waits for a To), `notice` (a line to show beside the words: the formatting is dropped, or the `htmlBody`
     * was too long to show all of and has to be shortened first), `normalised`
     * (what goes isn't the model's own object, but the words shown), `originalAttachments` (a forward's own files,
     * sent as they are: not removable) and `removedAttachments` (see below).
     */
    view() {
      const shown = kept().map(({ file, at }) => {
        const size = bytesOf(file?.content);
        return { i: at, name: nameOf(file?.filename, 120) || 'attachment', ...(size !== undefined ? { size } : {}) };
      });
      return {
        id,
        source: 'ask',
        rev,
        mode,
        from,
        to: [...fields.to],
        cc: [...fields.cc],
        bcc: [...fields.bcc],
        subject: fields.subject,
        subjectEditable: mode === 'new',
        body: fields.body,
        attachments: shown,
        // Beyond the contract, harmless to a page that doesn't read it: which were taken off, so a second window that
        // never saw them doesn't send a "removed" list that brings one back (the list REPLACES the removed set).
        ...(fields.removed.length ? { removedAttachments: [...fields.removed] } : {}),
        ...(originals.length ? { originalAttachments: originals.map((file) => ({ ...file })) } : {}),
        ...(quoted && (quoted.from || quoted.subject || quoted.snippet) ? { quoted } : {}),
        ...(blind && !fields.to.length ? { blind: true } : {}),
        ...(stillTooLong() ? { notice: LONG_NOTICE } : carriesHtml ? { notice: PLAIN_NOTICE } : {}),
        ...(normalised ? { normalised: true } : {}),
        edited: anyEdit(),
        status,
        ...(note ? { note } : {})
      };
    },

    /**
     * A page's change: only the fields it names, each checked. A field that's refused is refused, but the others in the
     * same change are kept (a typo in an address must not throw away a body written meanwhile): the answer then says
     * what was refused, with the box as it now stands. The reply and forward subjects are Gmail's own (it has no
     * parameter for them): a subject sent for one is ignored, as the page sends its whole draft with every Send.
     * @param {{to?:string[], cc?:string[], bcc?:string[], subject?:string, body?:string, removeAttachments?:number[]}} patch
     * @returns {{ok:true, changed:boolean, compose:object}|{ok:false, error:'bad-address'|'too-many'|'too-long'|'already-done', bad?:string[], changed?:boolean, compose:object}}
     */
    edit(patch) {
      if (status !== 'open') return { ok: false, error: 'already-done', compose: this.view() };
      const asked = patch && typeof patch === 'object' && !Array.isArray(patch) ? patch : {};
      const next = { ...fields, removed: [...fields.removed] };
      let error = '';
      const bad = [];
      const refuse = (code, list = []) => {
        if (!error) error = code;
        if (error === code) bad.push(...list);
      };
      for (const key of ['to', 'cc', 'bcc']) {
        if (!Object.hasOwn(asked, key)) continue;
        const list = addressList(asked[key]);
        if (!list.ok) refuse(list.tooMany ? 'too-many' : 'bad-address', list.bad);
        else next[key] = list.list;
      }
      // A field that isn't text, or a list that isn't one, is a page's mistake: left as it was. Too long is refused, not
      // cut (a cut email is worse than one that waits), unless it's what the draft already holds (a model's long one).
      if (Object.hasOwn(asked, 'subject') && mode === 'new' && typeof asked.subject === 'string') {
        const subject = one(asked.subject, LIMITS.subject + 1);
        if (subject.length > LIMITS.subject && subject !== fields.subject) refuse('too-long');
        else next.subject = subject;
      }
      if (Object.hasOwn(asked, 'body') && typeof asked.body === 'string') {
        const body = bodyOf(asked.body);
        if (body.length > LIMITS.body && !sameBody(body, fields.body)) refuse('too-long');
        // The same words again (trailing space, line endings) are no change.
        else next.body = sameBody(body, fields.body) ? fields.body : body;
      }
      if (Object.hasOwn(asked, 'removeAttachments') && Array.isArray(asked.removeAttachments)) {
        // Only the ones there are, once each: an index that isn't one is a page out of date, and it does no harm.
        next.removed = [...new Set(asked.removeAttachments.slice(0, Math.max(files.length, LIMITS.attachments)).filter((at) => Number.isInteger(at) && at >= 0 && at < files.length))].sort((a, b) => a - b);
      }
      const changed = ['to', 'cc', 'bcc'].some((key) => !sameList(next[key], fields[key]))
        || next.subject !== fields.subject || next.body !== fields.body || !sameList(next.removed.map(String), fields.removed.map(String));
      if (changed) {
        Object.assign(fields, next);
        rev += 1;
        onChange(this.view(), this);
      }
      if (error) return { ok: false, error, ...(bad.length ? { bad: bad.slice(0, 20) } : {}), changed, compose: this.view() };
      return { ok: true, changed, compose: this.view() };
    },

    /**
     * Whether it can go as it stands: every address real; not past the limits (more than LIMITS.addresses people in a
     * list, or LIMITS.attachments files: the box shows them all, and a person can't read 60 addresses as a list they
     * approved); someone to send it to (a reply goes to someone: Gmail's own, when the box could say who, else whoever
     * the user adds, and its To can't be sent empty because Gmail takes an empty list as none given and would use its
     * own); and words, or a file, or a forward (which may carry none of its own).
     * The page's Send applies the same rule (compose-box.js sendCheck).
     * An `htmlBody` too long to read all of (MOST_HTML) can't go until the user has changed the words the box shows of it.
     * @returns {{ok:true}|{ok:false, error:'bad-address'|'too-many'|'no-recipient'|'too-long'|'empty'}}
     */
    check() {
      const everyone = [...fields.to, ...fields.cc, ...fields.bcc];
      if (everyone.some((address) => address.length > LIMITS.address || !ADDRESS.test(address))) return { ok: false, error: 'bad-address' };
      if (fields.to.length > LIMITS.addresses || fields.cc.length > LIMITS.addresses || fields.bcc.length > LIMITS.addresses || kept().length > LIMITS.attachments) return { ok: false, error: 'too-many' };
      if (replying ? !fields.to.length : !everyone.length) return { ok: false, error: 'no-recipient' };
      if (stillTooLong()) return { ok: false, error: 'too-long' };
      if (!forwarding && !fields.body.trim() && !kept().length) return { ok: false, error: 'empty' };
      return { ok: true };
    },

    /**
     * What Gmail's tool is called with. With nothing changed and nothing the box had to change, it's the model's own
     * `args`, the very object. Otherwise a copy with the shown fields set: the model's `body` replaced (a forward's
     * `forwardText`) and its `htmlBody` always dropped (an email with one goes as the plain words the box shows, and
     * only those: composeOf); a recipient list the box had to rewrite or the user changed is sent as shown; a reply's
     * `to` or `cc` only then (Gmail takes them as overrides of its own); attachments only ever taken off. Threading and
     * signature keys (messageId, replyThreadId, replyToMessageId, includeSignature, replyAll) are the model's and stay so.
     */
    finalArgs() {
      if (!anyEdit() && !normalised) return given;
      const out = { ...given };
      if (edited.to() || rewritten.to) out.to = [...fields.to];
      if (edited.bcc() || rewritten.bcc) out.bcc = [...fields.bcc];
      if (defaultedCc && !edited.cc()) delete out.cc;
      if (edited.cc() || rewritten.cc) {
        // Gmail reads an empty `cc` as none given and adds its own: a reply-all with its cc people all taken off (or
        // none left that the box could read) is sent as a plain reply to exactly the people in To, which is what the box shows.
        if (replying && mode === 'replyAll' && !fields.cc.length && (base.cc.length || rewritten.cc)) {
          out.replyAll = false;
          out.to = [...fields.to];
          delete out.cc;
        } else out.cc = [...fields.cc];
      }
      // A reply-all whose people the box couldn't read, sent to a To the user wrote: Gmail's own Cc would still go with
      // it, unseen. It goes as a plain reply to just who the box shows.
      if (blind && mode === 'replyAll' && edited.to()) out.replyAll = false;
      if (edited.subject() || subjectChanged) out.subject = fields.subject;
      if (edited.body() || bodyChanged || carriesHtml || emptyComment || (stray && !hasText)) {
        const text = fields.body.trimEnd();
        // A forward with no words of its own sends none (not an empty one, and never the model's: it is replaced).
        if (forwarding) {
          if (text) out.forwardText = text;
          else delete out.forwardText;
        } else out.body = text;
      }
      // The model's rich text is never sent: the box can't show what an HTML says, only what its words come to.
      if (carriesHtml) delete out.htmlBody;
      if (stray) delete out.body;
      if (edited.attachments()) {
        const left = kept().map(({ file }) => file);
        if (left.length) out.attachments = left;
        else delete out.attachments;
      }
      return out;
    },

    /**
     * For his model, when the user changed the email: what went, so he doesn't tell them about his own first draft.
     * And, whenever it had an `htmlBody`, that it went as plain text without it. '' when it went as he wrote it (or as
     * the box had to show it, which the user didn't do).
     */
    changes() {
      // The model's `htmlBody` never goes (composeOf): it's told so even when the user changed nothing, or it would say it sent formatting or a link.
      const dropped = carriesHtml ? 'Your htmlBody was not sent: the email went as plain text.' : '';
      if (!anyEdit()) return dropped;
      const list = (label, people) => (people.length ? `${label} ${people.join(', ')}` : '');
      const sent = this.finalArgs();
      const text = typeof sent.forwardText === 'string' ? sent.forwardText : typeof sent.body === 'string' ? sent.body : fields.body;
      const start = one(text, 80).trimEnd();
      const what = [
        list('to', fields.to), list('cc', fields.cc), list('bcc', fields.bcc),
        mode === 'new' && fields.subject ? `subject “${fields.subject.slice(0, 100)}”` : '',
        start ? `it begins “${start}${one(text, 5000).length > 80 ? '…' : ''}”` : 'with no words of its own',
        fields.removed.length ? `${fields.removed.length} attachment${fields.removed.length === 1 ? '' : 's'} taken off` : ''
      ].filter(Boolean);
      return `The user changed the email before it went, so it isn’t what you wrote. What was sent: ${what.join('; ')}. Tell them what went, not your first draft.${dropped ? ` ${dropped}` : ''}`;
    },

    /** @private the store's: sending, sent, cancelled, failed (each only after what it can follow). */
    settle(next, words = '') {
      const allowed = { open: ['sending', 'cancelled', 'failed'], sending: ['sent', 'failed'] }[status] || [];
      if (!STATUSES.includes(next) || !allowed.includes(next)) return false;
      status = next;
      note = one(words, 160);
      rev += 1;
      onChange(this.view(), this);
      return true;
    }
  };
  return draft;
}

/** The longest line he asks an email with (spoken, and on the Mac's Allow window): past it the lists are counted, not all named. */
const MOST_LINE = 160;

/** The longest an address is read out in full in a line he asks with (askLine). */
const MOST_ADDRESS = 40;

/**
 * An address for a line to be read or glanced at: whole up to MOST_ADDRESS characters; past it, clipped from the MIDDLE
 * with its domain kept whole ("first-twenty-chars…@evil.example"), because the domain is where a person looks to see who
 * it really goes to and a clip from the right would take exactly that. A domain too long for that is shown by its last
 * MOST_ADDRESS characters (the part that says whose it is) and how long the address is.
 */
export function shortAddress(text) {
  const address = String(text ?? '');
  if (address.length <= MOST_ADDRESS) return address;
  const at = address.lastIndexOf('@');
  const domain = at >= 0 ? address.slice(at + 1) : '';
  if (domain && domain.length <= MOST_ADDRESS) return `${address.slice(0, 20)}…@${domain}`;
  return domain ? `…${domain.slice(-MOST_ADDRESS)} (${address.length} characters)` : `${address.slice(0, 30)}… (${address.length} characters)`;
}

/**
 * The words he asks with: who it goes to, by role, and every one of them (the bcc is where a hidden recipient would
 * be: it's named, never folded into "and 2 more"), how many files, and the subject; no word of the email itself.
 * "Send this email to sam@x.edu, cc lee@y.com, bcc kim@z.org, with 2 attachments, about “Lunch”". A line that would pass
 * MOST_LINE counts each role instead, "bcc 3 people", with as many of its names as fit. A long address is clipped in
 * the middle, its domain kept (shortAddress). With more than one Google account connected the line ends with the one it
 * goes from ("… from me@gmail.com"), `account`. (Spoken, and shown on the Mac's Allow window; the chat, the log, the lock
 * screen and a push have only `lockLine`.)
 * @param {object} view  the draft's view
 * @param {{account?:string}} [more]  `account`: the Google account it goes from, to name it (the draft's `account`: only when there's more than one)
 */
export function askLine(view, { account = '' } = {}) {
  const forwarding = view.mode === 'forward';
  const everyone = view.mode === 'replyAll';
  const roles = [['to', view.to], ['cc', view.cc], ['bcc', view.bcc]].filter(([, list]) => list.length).map(([label, list]) => ({ label, list: list.map(shortAddress), count: list.length, named: list.length }));
  // Someone has to be in To: a mailing sent by bcc says so.
  if (roles.length && roles[0].label !== 'to') roles.unshift({ label: 'to', list: ['no one'], count: 1, named: 1 });
  const files = (view.attachments?.length || 0) + (forwarding ? view.originalAttachments?.length || 0 : 0);
  const subject = nameOf(view.subject, 40);
  const verb = forwarding ? 'Forward this email' : view.mode === 'new' ? 'Send this email' : everyone && !roles.length ? 'Reply to everyone on this email' : 'Send this reply';
  const withFiles = files ? `with ${files} attachment${files === 1 ? '' : 's'}` : '';
  const about = subject ? `about “${subject}”` : '';
  const render = (role) => (role.named >= role.count ? `${role.label} ${role.list.join(', ')}` : `${role.label} ${role.count} ${role.count === 1 ? 'person' : 'people'}${role.named ? `: ${role.list.slice(0, role.named).join(', ')}, …` : ''}`);
  const via = nameOf(account, 254) ? ` from ${shortAddress(nameOf(account, 254))}` : '';
  const tail = `${withFiles ? `, ${withFiles}` : ''}${about ? `${withFiles ? ',' : ''} ${about}` : ''}${via}`;
  const room = Math.max(40, MOST_LINE - verb.length - tail.length - 1);
  // Too long: the longest role gives up a name at a time (the first to go turns it into "bcc 3 people: …") until it fits.
  while (roles.map(render).join(', ').length > room) {
    const longest = roles.filter((role) => role.named > 0).sort((a, b) => render(b).length - render(a).length)[0];
    if (!longest) break;
    longest.named -= 1;
  }
  const who = roles.length ? roles.map(render).join(', ') : view.mode === 'new' || forwarding ? '' : everyone ? '' : 'the sender';
  return `${verb}${who ? ` ${/^(?:to|cc|bcc) /.test(who) ? '' : 'to '}${who}` : ''}${tail}`;
}

/**
 * What's said of an email whose draft can't be found (closed already, or no store given): that an email waits, and
 * nothing of who or what, the safe default wherever a line for the lock screen, the chat kept or a push is made.
 */
export const GENERIC_LINE = 'Send an email?';

/** What the lock screen, the chat kept, the log's chat and a push say of it: that an email waits, and nothing of who or what (live-activities.js's own rule). */
export const lockLine = (view) => (view?.mode === 'forward' ? 'Forward an email?' : view?.mode === 'reply' || view?.mode === 'replyAll' ? 'Send a reply?' : GENERIC_LINE);

/** What the log says of it: how many people and how long a subject, never who or what. */
export function logLine(view) {
  const people = view.to.length + view.cc.length + view.bcc.length;
  return `email ${view.mode}: ${people} recipient${people === 1 ? '' : 's'}, subject ${view.subject.length} characters${view.attachments.length ? `, ${view.attachments.length} attached` : ''}`;
}

/** How long after he asks a spoken or gestured yes may approve an email (after, or once it's been changed, only the box's own Send, a typed yes or the Mac's Allow). */
export const VOICE_YES_MS = 60 * 1000;
/** What he says when a spoken yes isn't taken for an email that's been changed or has waited. */
export const REVIEW_FIRST = 'Review it and tap Send, or say send it.';

/**
 * Whether a yes said aloud, or made with 👍, may approve this email: only while it's as the model wrote it (nothing
 * changed, ever: its revision is 0) and in the first VOICE_YES_MS after he asked. A "yeah" to someone in the room, or a
 * word muttered while typing, must not send what's half written, or what has been left open for minutes (the user
 * reviewing it is the point of the box). Tapping Send, a typed yes and the Mac's Allow aren't asked this.
 * @param {{status?:string, rev?:number, edited?:boolean}|null|undefined} draft
 * @param {number} askedAt  when the question was asked
 */
export const voiceMayApprove = (draft, askedAt, at = Date.now()) => !!draft && draft.status === 'open' && draft.rev === 0 && !draft.edited && at - askedAt <= VOICE_YES_MS;

/**
 * The drafts that are open, by id: one per email waiting on its question. The pages' edits find theirs here; when it's
 * over, a draft is remembered by id and how it ended only, so a late edit is "already done" and not "never was".
 * @param {{now?:() => number, onChange?:(view:object, draft:object) => void}} [options]  onChange: a change was
 *   accepted, or the draft was sent, failed or called off: main.js sends it to the chat's pages
 */
export function createDrafts({ now = Date.now, onChange = () => undefined } = {}) {
  /** @type {Map<string, ReturnType<typeof composeOf>>} */
  const open = new Map();
  const over = new Map();
  let made = 0;

  const forget = (id, status) => {
    over.set(id, status);
    if (over.size > REMEMBERED) over.delete(over.keys().next().value);
  };

  const store = {
    /** A draft of a call, held open; null when the call isn't an email he can show (composeOf). */
    open(service, tool, args, ctx = {}) {
      for (const [id, old] of open) if (now() - old.openedAt > STALE_MS) store.close(id);
      // Two stores opened in the same millisecond (a second window, a test) must not hand out one id: a random tail.
      const id = `cmp-${now().toString(36)}-${(made += 1).toString(36)}-${randomBytes(3).toString('hex')}`;
      const draft = composeOf(service, tool, args, ctx, { id, now, onChange: (view, who) => onChange(view, who) });
      if (!draft) return null;
      open.set(id, draft);
      return draft;
    },
    /** The draft with this id while it's open, else null. */
    get: (id) => open.get(String(id)) || null,
    /** Its view now, or null. */
    view: (id) => open.get(String(id))?.view() || null,
    /** A page's change to the draft with this id; 'already-done' when it's over, 'gone' when there was none. */
    edit(id, patch) {
      const draft = open.get(String(id));
      if (!draft) return { ok: false, error: over.has(String(id)) ? 'already-done' : 'gone' };
      return draft.edit(patch);
    },
    /** How it stands: open, sending, or how it ended; null for none by that id. */
    state: (id) => open.get(String(id))?.status || over.get(String(id)) || null,
    /** The draft sending, sent, failed or called off (a no, the end of the wait). */
    settle: (id, status, words) => open.get(String(id))?.settle(status, words) ?? false,
    /** Done with it: called off if nobody settled it, and its words let go. */
    close(id) {
      const draft = open.get(String(id));
      if (!draft) return;
      if (draft.status === 'open') draft.settle('cancelled');
      open.delete(String(id));
      forget(String(id), draft.status);
    },
    /** How many are open (for tests and the log). */
    get size() {
      return open.size;
    }
  };
  return store;
}

/** The ops a page may send (contract: edit, send, cancel; undo is the offers' own). */
const OPS = ['edit', 'send', 'cancel', 'undo'];

/**
 * jester/compose, from either source: checked, and handed to the source it's for (`ask`: an email his model wrote,
 * waiting on his question; `offer`: a reply drafted under incoming mail, offers.js). A source is
 * `{edit, send, cancel, undo}`, each `(request, sender) => Promise<reply>` with `request` = `{op, id, source, rev?, patch?}`;
 * one it doesn't have answers 'gone'. A source that isn't registered yet is `null` and answers 'gone' too.
 * @param {{sources:Record<string, object|null>, log?:Function}} options
 */
export function createComposeRouter({ sources, log = () => undefined }) {
  return async function route(message, sender) {
    const op = String(message?.op ?? '');
    const id = typeof message?.id === 'string' ? message.id.slice(0, 120) : '';
    const source = String(message?.source ?? 'ask');
    const handler = Object.hasOwn(sources, source) ? sources[source] : null;
    if (!OPS.includes(op) || !id || !handler || typeof handler[op] !== 'function') return { ok: false, error: 'gone' };
    const request = {
      op, id, source,
      ...(Number.isFinite(message.rev) ? { rev: message.rev } : {}),
      ...(message.patch && typeof message.patch === 'object' && !Array.isArray(message.patch) ? { patch: message.patch } : {})
    };
    try {
      return (await handler[op](request, sender)) || { ok: false, error: 'gone' };
    } catch (err) {
      log(`compose: ${source} ${op} failed:`, err?.message || err);
      return { ok: false, error: 'gone' };
    }
  };
}

/**
 * The 'ask' source: the email his model wrote, while his question about it waits. An edit is for the question in the
 * chat the page is on, and only while it's waiting; Send is a yes and Cancel a no to that question, so every way of
 * answering it ends the same way (conversation.js told: the same words as a typed "Yes" or "No").
 * @param {object} deps
 * @param {ReturnType<typeof createDrafts>} deps.drafts
 * @param {(sender:object) => string} deps.waiting  the draft id of the compose question waiting in the sender's chat now, or ''
 * @param {(sender:object, yes:boolean) => unknown} deps.answer  answers that question yes or no
 * @param {(sender:object, id:string) => unknown} deps.touch  an edit was taken: the question isn't left to time out
 * @param {() => number} [deps.now]
 * @param {number} [deps.armMs]  how long a question is up before a yes counts (answer-timing.js): a Send sooner waits
 */
export function createAskSource({ drafts, waiting, answer, touch, now = Date.now, armMs = 500 }) {
  /** Why a draft can't be changed or answered: it ended (already-done), or it isn't one waiting in this chat, or never was (gone). */
  const closed = (id) => {
    const state = drafts.state(id);
    return { ok: false, error: state && state !== 'open' ? 'already-done' : 'gone' };
  };
  const here = (request, sender) => waiting(sender) === request.id && !!drafts.get(request.id);
  return {
    async edit(request, sender) {
      if (!here(request, sender)) return closed(request.id);
      const draft = drafts.get(request.id);
      const was = draft.rev;
      const done = draft.edit(request.patch);
      // A refused edit is still someone typing: the question isn't left to time out under them (and what was kept of it is told to the pages).
      touch(sender, request.id);
      if (!done.ok) return { ok: false, error: done.error, ...(done.bad ? { bad: done.bad } : {}), compose: done.compose };
      return { ok: true, compose: done.compose, ...(typeof request.rev === 'number' && request.rev < was ? { stale: true } : {}) };
    },
    async send(request, sender) {
      if (!here(request, sender)) return closed(request.id);
      const draft = drafts.get(request.id);
      // The page's whole draft goes with it, so what's still in its debounce isn't missed.
      if (request.patch) {
        const done = draft.edit(request.patch);
        if (!done.ok) {
          touch(sender, request.id);
          return { ok: false, error: done.error, ...(done.bad ? { bad: done.bad } : {}), compose: done.compose };
        }
      }
      const fit = draft.check();
      if (!fit.ok) {
        // A Send that can't go yet is the user at work on it, too.
        touch(sender, request.id);
        return { ok: false, error: fit.error, compose: draft.view() };
      }
      // A yes begun in the question's first half second isn't taken (answer-timing.js): a Send that soon waits.
      const wait = draft.openedAt + armMs + 40 - now();
      if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait));
      // It may have ended meanwhile (said no aloud, or timed out): nothing is answered then, or the next thing is.
      if (!here(request, sender)) return closed(request.id);
      touch(sender, request.id);
      await answer(sender, true);
      // Once the yes has been taken and the send has begun, so the reply says "sending" rather than the state before it.
      await new Promise((resolve) => setImmediate(resolve));
      return { ok: true, compose: draft.view() };
    },
    async cancel(request, sender) {
      if (!here(request, sender)) {
        // Called off twice, or after it ended that way: nothing more to do.
        return drafts.state(request.id) === 'cancelled' ? { ok: true } : closed(request.id);
      }
      await answer(sender, false);
      return { ok: true };
    },
    // No Undo here: an email he's asked about goes the moment it's approved.
    async undo() {
      return { ok: false, error: 'too-late' };
    }
  };
}

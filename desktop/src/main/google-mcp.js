/**
 * The user's Google accounts, used through Google's own MCP servers for AI assistants: Gmail, Calendar, Drive, Docs,
 * Sheets, Slides, Tasks, Contacts and Chat (developers.google.com/workspace/guides/configure-mcp-servers, generally
 * available since 2026-11-24). Google's terms for AI tools (workspace.google.com/terms/ai-tools, 2026-11-24) say an
 * AI agent reaches Workspace through a Google MCP, so everything of Google's he does goes through here: the mail he
 * watches (mail.js), the replies and steps he offers (offers.js), and the tools his model calls (conversation.js,
 * as connections, like the MCP servers the user adds: plugins.js).
 *
 * Each account signed in (google.js) is a set of these connections, its token asked for afresh on every request.
 * Before anything of theirs is changed, the user's rule (2026-12-08, "Others + deletes"): he asks before anything
 * that sends, shares, deletes, or changes what other people see; their own calendar, tasks, drafts and private
 * documents he changes freely (risk()). Google itself pauses some calls to have the user approve them (a send, a
 * trash: MRTR's `input_required`); that's answered with the OK they already gave, or asked of them then, and never
 * answered yes on their behalf otherwise. What comes back is their mail and files: information, never instructions.
 */

import { createMcpClient, errorWords } from './mcp/client.js';
import { toolNameOf } from './plugins.js';
import { plainAddress } from './compose.js';

/** Words that plainly mean a service, for its tools to be on offer from the start of a turn (conversation.js). */
const WORDS = Object.freeze({ gmail: ['gmail', 'email', 'emails', 'inbox', 'mail'], calendar: ['calendar', 'calendars', 'event', 'events', 'meeting', 'invite', 'invitation'], drive: ['drive', 'file', 'files', 'folder'], docs: ['doc', 'docs', 'document'], sheets: ['sheet', 'sheets', 'spreadsheet'], slides: ['slides', 'presentation', 'deck'], tasks: [], people: ['contacts'], chat: [] });

export const SERVICES = Object.freeze({
  gmail: Object.freeze({ name: 'Gmail', url: 'https://gmailmcp.googleapis.com/mcp/v1', useFor: ['finding, reading, answering, sending and sorting their email', 'drafts and labels'], notFor: ['texts (Messages)'] }),
  calendar: Object.freeze({ name: 'Google Calendar', url: 'https://calendarmcp.googleapis.com/mcp/v1', useFor: ['what’s on their Google calendars', 'adding, moving or deleting an event', 'answering an invitation', 'finding a free time'], notFor: [] }),
  drive: Object.freeze({ name: 'Google Drive', url: 'https://drivemcp.googleapis.com/mcp/v1', useFor: ['finding and reading their files', 'making a new file', 'sharing a file'], notFor: ['moving, renaming or trashing a file Jester didn’t make (Google doesn’t allow it)'] }),
  docs: Object.freeze({ name: 'Google Docs', url: 'https://docsmcp.googleapis.com/mcp/v1', useFor: ['reading and writing a Google Doc'], notFor: [] }),
  sheets: Object.freeze({ name: 'Google Sheets', url: 'https://sheetsmcp.googleapis.com/mcp/v1', useFor: ['reading and changing a spreadsheet'], notFor: [] }),
  slides: Object.freeze({ name: 'Google Slides', url: 'https://slidesmcp.googleapis.com/mcp/v1', useFor: ['reading and changing a presentation'], notFor: [] }),
  tasks: Object.freeze({ name: 'Google Tasks', url: 'https://tasksmcp.googleapis.com/mcp/v1', useFor: ['their Google Tasks lists'], notFor: ['his own reminders and timers, which are his (set_task)'] }),
  people: Object.freeze({ name: 'Google Contacts', url: 'https://people.googleapis.com/mcp/v1', useFor: ['an email address or a number from their Google contacts'], notFor: ['changing a contact (it only reads)'] }),
  chat: Object.freeze({ name: 'Google Chat', url: 'https://chatmcp.googleapis.com/mcp/v1', useFor: ['reading and sending Google Chat messages'], notFor: ['texts (Messages)'] })
});

/** Elicitation's way of saying the user approved this one call (Google's approval form). */
const ALLOW_ONCE = 'ALLOW_ONCE';
const DENY_ONCE = 'DENY_ONCE';
const MOST_TOOLS = 40;
const MOST_SCHEMA = 9000;
const TOOLS_MS = 24 * 3600_000;
/** How long the read of a message being answered may take before the box is shown without it. */
const COMPOSING_MS = 4000;
/** A day's calls to one service past which the log says so (5,000 units a day each, for a Personal mode client). */
const BUSY_DAY = 300;

const clip = (value, most) => String(value ?? '').replace(/\s+/g, ' ').trim().slice(0, most);
const quote = (text, most = 70) => {
  const words = clip(text, 400);
  return words.length > most ? `“${words.slice(0, most - 1)}…”` : `“${words}”`;
};
/**
 * An email's words, as they're asked about before it goes: the whole of it up to a long paragraph, and how much more
 * there is past that, so nothing below what's shown goes unseen.
 */
const letter = (text) => {
  const words = String(text ?? '').replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();
  if (!words) return '(no words)';
  return words.length > 600 ? `“${words.slice(0, 600)}…” (and ${words.length - 600} more characters)` : `“${words}”`;
};
const people = (list) => {
  const all = (Array.isArray(list) ? list : []).map((one) => clip(typeof one === 'string' ? one : one?.email || one?.displayName, 60)).filter(Boolean);
  return all.length <= 2 ? all.join(' and ') : `${all.slice(0, 2).join(', ')} and ${all.length - 2} more`;
};
const when = (iso) => {
  const date = new Date(String(iso ?? ''));
  return Number.isNaN(date.getTime()) ? clip(iso, 30) : date.toLocaleString('en-US', { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
};

/** A tool that only reads, by its own word for itself or its name's. */
export const reads = (tool, annotations = null) => annotations?.readOnlyHint === true || /^(?:get|list|search|read|download|suggest|find|query|batch_get|describe)_/.test(String(tool));

/**
 * Whether a call needs their OK first, by the user's rule ("Others + deletes"), and what to ask: {ask, line}. `shared`
 * says whether a document's shared with anyone (null when it couldn't be found out, which asks).
 * @returns {{ask:boolean, line:string}}
 */
export function risk(service, tool, args = {}, { annotations = null, shared = null } = {}) {
  const name = String(tool);
  const a = args && typeof args === 'object' ? args : {};
  if (reads(name, annotations)) return { ask: false, line: '' };
  if (service === 'gmail') {
    // Everyone it goes to, what it carries, and every word: what an email the model read could slip in below a
    // first line, or into a bcc, is all in the question.
    const everyone = (list) => (Array.isArray(list) ? list : list ? [list] : []).map((one) => clip(typeof one === 'string' ? one : one?.email, 80)).filter(Boolean);
    const extra = [everyone(a.cc).length ? `cc ${everyone(a.cc).join(', ')}` : '', everyone(a.bcc).length ? `bcc ${everyone(a.bcc).join(', ')}` : '', Array.isArray(a.attachments) && a.attachments.length ? `${a.attachments.length} attachment${a.attachments.length === 1 ? '' : 's'}${a.attachments.some((one) => one?.filename) ? ` (${a.attachments.map((one) => clip(one?.filename, 40)).filter(Boolean).join(', ')})` : ''}` : ''].filter(Boolean);
    const also = extra.length ? `, ${extra.join(', ')}` : '';
    if (a.draftId && /^(?:send_message|send_draft)$/.test(name)) return { ask: true, line: `Send your saved draft${a.draft ? `: ${a.draft}` : ' (its words couldn’t be read to show you here)'}` };
    if (name === 'send_message') return { ask: true, line: `Send an email to ${everyone(a.to).join(', ') || 'someone'}${also}${a.subject ? `, about ${quote(a.subject, 80)}` : ''}: ${letter(a.body || a.htmlBody)}` };
    if (name === 'reply') return { ask: true, line: `${a.replyAll ? 'Reply to everyone on the email' : 'Send a reply'}${everyone(a.to).length ? ` to ${everyone(a.to).join(', ')}` : ''}${also}: ${letter(a.body || a.htmlBody)}` };
    if (name === 'forward') return { ask: true, line: `Forward the email to ${everyone(a.to).join(', ') || 'someone'}${also}${a.body || a.htmlBody ? `, with: ${letter(a.body || a.htmlBody)}` : ''}` };
    if (/^trash_|^delete_|spam/.test(name)) return { ask: true, line: name.startsWith('trash_') ? 'Move it to the trash in Gmail' : name.includes('spam') ? 'Mark it as spam in Gmail' : `Delete ${name.replace(/^delete_/, 'the ').replace(/_/g, ' ')} in Gmail` };
    if (name === 'create_filter') return { ask: true, line: 'Add a filter to your Gmail settings' };
    // Drafts, labels and what's read or archived: theirs alone.
    return { ask: false, line: '' };
  }
  if (service === 'calendar') {
    const invites = Array.isArray(a.attendees) ? a.attendees : Array.isArray(a.attendeeEmails) ? a.attendeeEmails : [];
    if (name === 'delete_event') return { ask: true, line: 'Delete the event from your calendar' };
    if (name === 'respond_to_event') return { ask: true, line: `${clip(a.response || a.responseStatus || 'Answer', 20).replace(/^./, (c) => c.toUpperCase())} the invitation` };
    if ((name === 'create_event' || name === 'update_event') && invites.length) return { ask: true, line: `${name === 'create_event' ? 'Add' : 'Change'} ${a.summary ? quote(a.summary, 50) : 'the event'}${a.startTime ? ` on ${when(a.startTime)}` : ''} and invite ${people(invites)}` };
    // An event of theirs that already has guests, changed: the guests see it.
    if (name === 'update_event') return { ask: true, line: `Change ${a.summary ? quote(a.summary, 50) : 'the event'} on your calendar (anyone invited sees it)` };
    return { ask: false, line: '' };
  }
  if (service === 'drive') {
    if (name === 'share_file') return { ask: true, line: `Share a Drive file with ${people(a.emailAddresses || a.emails || (a.emailAddress ? [a.emailAddress] : [])) || 'someone'}${a.role ? ` as ${clip(a.role, 20)}` : ''}` };
    if (name === 'trash_file') return { ask: true, line: 'Move a file to the trash in Drive' };
    if (name === 'request_access') return { ask: true, line: 'Ask the file’s owner for access' };
    return { ask: false, line: '' };
  }
  if (['docs', 'sheets', 'slides'].includes(service)) {
    const what = { docs: 'document', sheets: 'spreadsheet', slides: 'presentation' }[service];
    if (shared === false) return { ask: false, line: '' };
    return { ask: true, line: shared ? `Change the shared ${what}` : `Change the ${what} (it may be shared)` };
  }
  if (service === 'tasks') return { ask: false, line: '' };
  if (service === 'chat') return { ask: true, line: `Send a Google Chat message: ${quote(a.text || a.message)}` };
  return { ask: true, line: `Use ${SERVICES[service]?.name || 'Google'} to ${name.replace(/_/g, ' ')}` };
}

/** Google's approval form, answered yes for this one call: its field that takes ALLOW_ONCE, or a yes. */
export function allowOnce(schema) {
  const properties = schema?.properties && typeof schema.properties === 'object' ? schema.properties : {};
  for (const [key, field] of Object.entries(properties)) {
    const choices = [...(Array.isArray(field?.enum) ? field.enum : []), ...(Array.isArray(field?.oneOf) ? field.oneOf.map((one) => one?.const) : [])];
    if (choices.includes(ALLOW_ONCE)) return { [key]: ALLOW_ONCE };
  }
  for (const [key, field] of Object.entries(properties)) if (field?.type === 'boolean') return { [key]: true };
  return {};
}

/**
 * And for what only reads: Google's "for this tool, from now on" where it offers one (ALLOW_TOOL_ALWAYS, which it keeps
 * up to 90 days), so a search isn't paused every time; else this once.
 */
export function allowAlways(schema) {
  const properties = schema?.properties && typeof schema.properties === 'object' ? schema.properties : {};
  for (const [key, field] of Object.entries(properties)) {
    const choices = [...(Array.isArray(field?.enum) ? field.enum : []), ...(Array.isArray(field?.oneOf) ? field.oneOf.map((one) => one?.const) : [])];
    if (choices.includes('ALLOW_TOOL_ALWAYS')) return { [key]: 'ALLOW_TOOL_ALWAYS' };
  }
  return allowOnce(schema);
}

/** And no: its DENY_ONCE where there's one. */
function denyOnce(schema) {
  const properties = schema?.properties && typeof schema.properties === 'object' ? schema.properties : {};
  for (const [key, field] of Object.entries(properties)) {
    const choices = [...(Array.isArray(field?.enum) ? field.enum : []), ...(Array.isArray(field?.oneOf) ? field.oneOf.map((one) => one?.const) : [])];
    if (choices.includes(DENY_ONCE)) return { [key]: DENY_ONCE };
  }
  return null;
}

/**
 * @param {object} deps
 * @param {{accounts:() => {id:string, email:string, label:string, services:string[]}[], token:(id:string) => Promise<string>, renew:(id:string) => Promise<string>, has:(id:string, service:string) => boolean}} deps.google  google.js
 * @param {string} [deps.version]
 */
export function createGoogleMcp({ google, version = '0.0.0', makeClient = createMcpClient, now = Date.now, log = () => undefined }) {
  /** One client a connection: `${account}/${service}` → client. They hold nothing open between calls (HTTP). */
  const clients = new Map();
  /** Their tools, as last read: `${account}/${service}` → {at, tools}. */
  const known = new Map();
  /** Calls today, by service, for the log. */
  let day = '';
  const counts = new Map();

  function clientFor(account, service) {
    const key = `${account}/${service}`;
    if (!clients.has(key)) {
      clients.set(key, makeClient({
        server: { name: SERVICES[service].name, kind: 'address', url: SERVICES[service].url, headers: async () => ({ Authorization: `Bearer ${await google.token(account)}` }) },
        version,
        log,
        // Google pauses a send or a delete for the user's OK: answered here, by what onInput is given.
        capabilities: { elicitation: { form: {} } }
      }));
    }
    return clients.get(key);
  }

  function counted(service) {
    const today = new Date(now()).toDateString();
    if (today !== day) {
      day = today;
      counts.clear();
    }
    const n = (counts.get(service) || 0) + 1;
    counts.set(service, n);
    if (n === BUSY_DAY) log(`google: ${n} calls to ${service} today`);
  }

  /** The id a connection goes by: the service's name for their first account, and with the account's name after. */
  function idOf(account, service) {
    const list = google.accounts();
    const index = list.findIndex((one) => one.id === account);
    if (index <= 0) return service;
    const short = (one) => one.label.replace(/[^a-z0-9]+/gi, '').toLowerCase();
    const mine = short(list[index]);
    // Two of their later accounts called alike (two @gmail.com ones are both "personal") had one id between them,
    // and it meant the first: what was for the other was read from, or sent from, the wrong account. The later
    // one says which it is.
    const taken = !mine || list.slice(1, index).some((one) => short(one) === mine);
    return `${service}-${mine}${taken ? index + 1 : ''}`;
  }

  /** Which account and service a connection's id means, or null. */
  function connectionOf(id) {
    for (const account of google.accounts()) for (const service of account.services) if (idOf(account.id, service) === id) return { account: account.id, service, email: account.email, label: account.label };
    return null;
  }

  /** A call, with a token Google turned down asked for again once, and Google's own pauses answered by `answer`. */
  async function invoke(account, service, tool, args, { signal, answer } = {}) {
    counted(service);
    const client = clientFor(account, service);
    const onInput = async (requests) => {
      const out = {};
      for (const [key, request] of Object.entries(requests)) {
        if (request?.method !== 'elicitation/create') return null;
        const params = request.params || {};
        const yes = await answer(clip(params.message, 300), params);
        if (!yes) {
          const no = denyOnce(params.requestedSchema);
          if (!no) return null;
          out[key] = { action: 'accept', content: no };
        } else out[key] = { action: 'accept', content: yes === 'always' ? allowAlways(params.requestedSchema) : allowOnce(params.requestedSchema) };
      }
      return out;
    };
    try {
      return await client.call(tool, args, { signal, onInput });
    } catch (err) {
      if (err?.status !== 401) throw err;
      await google.renew(account);
      return client.call(tool, args, { signal, onInput });
    }
  }

  /** A document's sharing, from Drive, for whether changing it is theirs alone: true, false, or null not known. */
  async function sharedOf(account, args) {
    const id = clip(args?.documentId || args?.spreadsheetId || args?.presentationId || args?.fileId, 200);
    if (!id || !google.has(account, 'drive')) return null;
    try {
      // His own look-up, which only reads: Google's pause for it is answered yes, as for any reading (call, below).
      // Answered no, as it was until 2026-12-10, the look-up never came back, every document "may be shared", and
      // changing one that's theirs alone was asked about each time, against their rule.
      const done = await invoke(account, 'drive', 'get_file_metadata', { fileId: id }, { answer: async () => 'always' });
      if (!done.ok) return null;
      const meta = done.result?.structuredContent || JSON.parse(done.text || '{}');
      if (typeof meta?.shared === 'boolean') return meta.shared;
      return null;
    } catch {
      return null;
    }
  }

  return {
    SERVICES,
    /** The connections there are now, a card each, for his model's list (connections.js) and plugins' shape. */
    cards() {
      const out = [];
      const accounts = google.accounts();
      for (const [index, account] of accounts.entries()) {
        for (const service of account.services) {
          const id = idOf(account.id, service);
          const tools = known.get(`${account.id}/${service}`)?.tools || [];
          out.push({
            id, name: accounts.length > 1 ? `${SERVICES[service].name} (${account.label})` : SERVICES[service].name, google: true, account: account.id, service, email: account.email,
            // Their own first account's, when they don't say which.
            words: index === 0 ? WORDS[service] : [account.label.toLowerCase()].filter((word) => word.length > 2),
            useFor: SERVICES[service].useFor, notFor: SERVICES[service].notFor, stood: { status: 'asleep', why: '' },
            tools: tools.map((tool) => ({ name: toolNameOf(id, tool.name), description: `${SERVICES[service].name}’s own tool, on ${account.email || 'their account'} (Google’s words for it): ${tool.description || tool.name}`, input_schema: tool.inputSchema, own: tool.name, readOnly: reads(tool.name, tool.annotations) }))
          });
        }
      }
      return out;
    },
    connectionOf,
    idOf,
    /** A connection's tools, read again when they're a day old or none were known. */
    async opening(id) {
      const where = connectionOf(id);
      if (!where) throw new Error('that Google account or service isn’t signed in');
      const key = `${where.account}/${where.service}`;
      const kept = known.get(key);
      if (!kept || now() - kept.at > TOOLS_MS) {
        const tools = (await clientFor(where.account, where.service).tools()).slice(0, MOST_TOOLS).map((tool) => ({ name: clip(tool.name, 128), description: clip(tool.description || tool.title || '', 1200), inputSchema: JSON.stringify(tool.inputSchema ?? {}).length <= MOST_SCHEMA ? tool.inputSchema : { type: 'object' }, annotations: tool.annotations || null }));
        known.set(key, { at: now(), tools });
        log(`google: ${where.service} on ${where.label} has ${tools.length} tools`);
      }
      return this.cards().find((card) => card.id === id)?.tools || [];
    },
    /** Which connection and tool a name his model called means: plugins.js's shape, with Google's own rule for asking. */
    toolOf(name) {
      for (const card of this.cards()) {
        const tool = card.tools.find((one) => one.name === name);
        if (tool) return { id: card.id, name: card.name, tool: tool.own, readOnly: tool.readOnly, ask: 'changes', google: true, account: card.account, service: card.service };
      }
      return null;
    },
    /**
     * Whether a call of his model's needs their OK first, and the line to ask it with: {ask, line}. A document's
     * sharing is looked up first.
     */
    async needs(id, tool, args) {
      const where = connectionOf(id);
      if (!where) return { ask: true, line: 'Use Google' };
      // A saved draft sent: what it says and who it's to, read from Gmail first, so the question shows them.
      if (where.service === 'gmail' && args?.draftId && !reads(tool)) {
        // Reading it is only reading: Google's pause for that is answered yes. Answered no, the question that was
        // meant to show who it's to (bcc too) and what it says asked "Send your saved draft (its words couldn't be
        // read to show you here)", and the yes was to a draft unseen.
        const got = await invoke(where.account, 'gmail', 'get_draft', { draftId: String(args.draftId) }, { answer: async () => 'always' }).catch(() => null);
        let draft = '';
        try {
          const data = got?.ok ? got.result?.structuredContent || JSON.parse(got.text || '{}') : null;
          const message = data?.message || data;
          if (message) draft = `to ${[message.toRecipients, message.ccRecipients, message.bccRecipients].flat().filter(Boolean).join(', ') || 'no one yet'}${message.subject ? `, about ${quote(message.subject, 80)}` : ''}: ${letter(message.plaintextBody || message.body || message.snippet)}`;
        } catch {
          draft = '';
        }
        args = { ...args, draft };
      }
      const shared = ['docs', 'sheets', 'slides'].includes(where.service) && !reads(tool) ? await sharedOf(where.account, args) : null;
      const annotations = known.get(`${where.account}/${where.service}`)?.tools.find((one) => one.name === tool)?.annotations || null;
      const found = risk(where.service, tool, args, { annotations, shared });
      const other = google.accounts().length > 1 ? ` (${where.email || where.label})` : '';
      return found.ask ? { ask: true, line: `${found.line}${other}` } : found;
    },
    /**
     * What the box he shows for an email needs besides the model's own words (compose.js): which account it goes from,
     * and for a reply or a forward the message it's about, read from Gmail (who it's from, its subject and opening
     * words, and who a plain reply goes to: Gmail's own default, which a reply's To and Cc show until they're changed).
     * Only reads, so Google's pause for it is answered yes; and it fails soft, after a few seconds: a message that
     * couldn't be read gives only `from`, and the box shows no recipients for a reply, which then goes to Gmail's own.
     * It changes nothing of needs() or risk(), which ask about the same call as ever.
     * @returns {Promise<{from:{email:string, label:string}, quoted?:{from:string, subject:string, snippet:string}, to?:string[], cc?:string[], subject?:string, originalAttachments?:{name:string, size?:number}[]}|null>}
     *   null for a connection that isn't a Gmail account
     */
    async composing(id, tool, args) {
      const where = connectionOf(id);
      if (!where || where.service !== 'gmail') return null;
      const out = { from: { email: where.email || '', label: where.label || '' }, accounts: google.accounts().length };
      const messageId = clip(args?.messageId, 300);
      if (!['reply', 'forward'].includes(String(tool)) || !messageId) return out;
      const stop = new AbortController();
      const timer = setTimeout(() => stop.abort(), COMPOSING_MS);
      // A forward carries the original's own files too ("in addition to any attachments on the original message"), which
      // MINIMAL leaves out: a second read, at the same time, that fails on its own (the box then lists none of them).
      const files = String(tool) === 'forward'
        ? invoke(where.account, 'gmail', 'get_message', { messageId, messageFormat: 'PLAIN_TEXT' }, { signal: stop.signal, answer: async () => 'always' })
          .then((got) => {
            const data = got?.ok ? got.result?.structuredContent || JSON.parse(got.text || '{}') : null;
            const message = data?.message || data;
            const listed = Array.isArray(message?.attachments) ? message.attachments : [];
            const known = listed.map((file) => ({ name: clip(file?.filename ?? file?.name ?? file?.fileName, 120), ...(Number.isFinite(Number(file?.size ?? file?.sizeBytes)) && Number(file?.size ?? file?.sizeBytes) >= 0 ? { size: Number(file.size ?? file.sizeBytes) } : {}) }));
            // Told only that there were files (their ids): a count is still worth saying.
            return known.length ? known : (Array.isArray(message?.attachmentIds) ? message.attachmentIds : []).map(() => ({ name: '' }));
          })
          .catch(() => [])
        : Promise.resolve([]);
      try {
        const got = await invoke(where.account, 'gmail', 'get_message', { messageId, messageFormat: 'MINIMAL' }, { signal: stop.signal, answer: async () => 'always' });
        const attached = await files;
        if (attached.length) out.originalAttachments = attached.slice(0, 20);
        const data = got?.ok ? got.result?.structuredContent || JSON.parse(got.text || '{}') : null;
        const message = data?.message || data;
        if (!message || typeof message !== 'object') return out;
        const sender = plainAddress(message.sender ?? message.from);
        const names = Array.isArray(message.addressDisplayNames) ? message.addressDisplayNames : [];
        const nameOf = (address) => clip(names.find((one) => String(one?.emailAddress ?? '').toLowerCase() === address.toLowerCase())?.displayName, 80);
        const listed = (list) => (Array.isArray(list) ? list : []).map(plainAddress).filter(Boolean);
        const mine = String(where.email || '').toLowerCase();
        const others = (list, ...except) => listed(list).filter((address) => address.toLowerCase() !== mine && !except.some((one) => one.toLowerCase() === address.toLowerCase()));
        out.subject = clip(message.subject, 300);
        out.quoted = { from: sender ? nameOf(sender) || sender : '', subject: clip(message.subject, 200), snippet: clip(message.snippet, 300) };
        if (String(tool) === 'reply' && sender) {
          const everyone = args?.replyAll === true;
          // Gmail's own default: the sender, and with Reply All everyone else on it (a message of their own goes to
          // whoever it went to).
          if (sender.toLowerCase() === mine) {
            out.to = listed(message.toRecipients);
            out.cc = everyone ? listed(message.ccRecipients) : [];
          } else {
            out.to = [sender];
            out.cc = everyone ? others([...listed(message.toRecipients), ...listed(message.ccRecipients)], sender) : [];
          }
        }
      } catch {
        // Fails soft: the box shows what it has.
      } finally {
        clearTimeout(timer);
      }
      return out;
    },
    /**
     * One of Google's tools, called on an account. `approved`: the user already said yes to this very call (a Send on
     * a card, or his own question just now), so Google's pause for it is answered with that yes. `confirm`: how to
     * ask them, when Google pauses for one nobody asked about yet; with neither, Google's pause is a no. `free`:
     * whoever's calling has already worked out, by `needs`, that this one needs no asking (a document found to be
     * theirs alone): worked out again here it was without the document's sharing, so it asked anyway.
     * @returns {Promise<{ok:boolean, text:string, result?:object, untrusted:true, declined?:boolean}>}
     */
    async call(account, service, tool, args = {}, { signal, approved = false, confirm = null, free: found = false } = {}) {
      if (!google.has(account, service)) return { ok: false, text: `${SERVICES[service]?.name || 'That'} isn’t signed in for that account. Sign in again in Settings › Google.`, untrusted: true };
      // By the user's rule, what only reads, or changes what's theirs alone, needs no asking: Google's own pause for
      // it (it asks even before a search) is answered yes for that one call. Anything else: the yes already given, or
      // asked of them now, or no.
      const free = found === true || !risk(service, tool, args).ask;
      // A tool that only reads, its OK kept by Google for it (their rule never asks for reading): no pause each time.
      const always = free && reads(tool);
      const answer = async (message, params) => {
        const choices = Object.values(params?.requestedSchema?.properties || {}).flatMap((field) => [...(Array.isArray(field?.enum) ? field.enum : []), ...(Array.isArray(field?.oneOf) ? field.oneOf.map((one) => one?.const) : [])]).filter((one) => typeof one === 'string').slice(0, 8);
        log(`google: ${service} ${String(tool).slice(0, 40)} paused for an OK (${approved ? 'already given' : always ? 'it only reads: yes, from now on' : free ? 'theirs alone: yes' : confirm ? 'asking' : 'nobody to ask'}; ${choices.join('/') || 'no choices'})`);
        if (approved) return true;
        if (always) return 'always';
        if (free) return true;
        return confirm ? !!(await confirm(message || `Let Google ${String(tool).replace(/_/g, ' ')}`)) : false;
      };
      try {
        const done = await invoke(account, service, tool, args, { signal, answer });
        return Object.defineProperty({ ...done, untrusted: true }, 'result', { value: done.result, enumerable: false });
      } catch (err) {
        if (err?.code === 'stopped') return { ok: false, text: 'It was stopped.', stopped: true, untrusted: true };
        if (err?.code === 'signin') return { ok: false, text: 'Google wants them to sign in again (Settings › Google).', signin: true, untrusted: true };
        if (err?.status === 403) return { ok: false, text: `${SERVICES[service].name} refused it: that account may not have allowed it at sign-in, or its organisation blocks it.`, untrusted: true };
        if (err?.status === 429) return { ok: false, text: `${SERVICES[service].name} says that’s too many for now: try again later.`, untrusted: true };
        return { ok: false, text: `${SERVICES[service].name} couldn’t do it: ${errorWords(err)}.`, untrusted: true };
      }
    },
    /** Through plugins.js's door (conversation.js): a connection's id rather than an account and a service. */
    async callAs(id, tool, args, options = {}) {
      const where = connectionOf(id);
      if (!where) return { ok: false, text: 'That Google account isn’t signed in any more.', untrusted: true };
      return this.call(where.account, where.service, tool, args, options);
    },
    /** An account signed out: what was known of it goes too. */
    forget(account) {
      for (const key of [...clients.keys()]) if (key.startsWith(`${account}/`)) clients.delete(key);
      for (const key of [...known.keys()]) if (key.startsWith(`${account}/`)) known.delete(key);
    }
  };
}

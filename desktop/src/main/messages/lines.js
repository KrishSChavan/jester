/**
 * What he says when texts come in, and how texts are written out for his model when the user asks about them.
 *
 * Said aloud: "You have a new message from Trisha. It says, “What time are you coming over?”" — or, with Settings'
 * "Sender only", "You have a new message from Trisha." A person is never called "he" or "she": a name doesn't say
 * which, so it's "it says" of the message, and the name again where a person is meant.
 *
 * A code is said a character at a time ("four, eight, two…") and only by this Mac's own voice (messages/index.js);
 * these lines are where its words are made, and nothing here keeps them.
 *
 * Pure.
 */

import { spokenCode } from './classify.js';

/** The most of a text said aloud: past this it's cut at a word, with "and so on". */
export const SAID_CHARS = 220;
/** Written out for his model: each message's words up to this. */
export const WRITTEN_CHARS = 600;

const clip = (text, most) => {
  const words = String(text ?? '').replace(/\s+/g, ' ').trim();
  if (words.length <= most) return words;
  const cut = words.slice(0, most);
  return `${cut.slice(0, Math.max(cut.lastIndexOf(' '), most - 20)).replace(/[,;:.!?—-]+$/, '')}…`;
};
/** Words as they're quoted aloud: other people's, in quotation marks, never run into his own. */
const quote = (text) => `“${clip(text, SAID_CHARS).replace(/[“”]/g, '"')}”`;

/** "Trisha", "Trisha and Mom", "Trisha, Mom and 2 others". */
export function namesLine(names, most = 3) {
  const unique = [...new Set(names.filter(Boolean))];
  if (unique.length <= 1) return unique[0] || 'someone';
  if (unique.length <= most) return `${unique.slice(0, -1).join(', ')} and ${unique.at(-1)}`;
  const rest = unique.length - (most - 1);
  return `${unique.slice(0, most - 1).join(', ')} and ${rest} others`;
}

/** What a message holds when it isn't words: a photo, a voice message, an attachment. */
export function sentThing(message) {
  if (message.audio) return 'a voice message';
  if (message.attachments) return 'an attachment';
  return 'a message';
}

/** "in Roommates", or "in a group with Mom and Dad", or '' for a one-to-one conversation. */
export function groupPart(message) {
  if (!message.group) return '';
  if (message.groupName) return ` in ${message.groupName}`;
  return message.others?.length ? ` in a group with ${namesLine(message.others, 2)}` : ' in a group';
}

/**
 * What he says of texts that have come in, all at once: one sender's, or several people's.
 * @param {{name:string, text:string, group?:boolean, groupName?:string, others?:string[], attachments?:boolean, audio?:boolean, unknown?:boolean}[]} messages
 * @param {{full?:boolean}} [options]  full: what they say, not only who sent them
 * @returns {{said:string, kept:string}}  said: aloud (or written in his window); kept: what his conversation keeps of
 *   it, who and where only, for "reply to that" to make sense to his model without the words leaving this Mac
 */
export function announceLine(messages, { full = true } = {}) {
  const list = messages.filter(Boolean);
  if (!list.length) return { said: '', kept: '' };
  const senders = [...new Set(list.map((message) => message.name))];
  if (senders.length === 1) {
    const [first] = list;
    const last = list.at(-1);
    const from = `${first.name}${groupPart(first)}`;
    const kept = list.length === 1 ? `You have a new message from ${from}.` : `${first.name} sent you ${list.length} messages${groupPart(first)}.`;
    if (!full) return { said: kept, kept };
    if (!last.text) return { said: list.length === 1 ? `${first.name} sent you ${sentThing(last)}${groupPart(first)}.` : `${kept} The last one is ${sentThing(last)}.`, kept };
    return { said: list.length === 1 ? `${kept} It says, ${quote(last.text)}` : `${kept} The last one says, ${quote(last.text)}`, kept };
  }
  const kept = `You have new messages from ${namesLine(senders)}.`;
  if (!full) return { said: kept, kept };
  // Each person's latest, for the first two: past that it's too much to take in by ear.
  const latest = senders.slice(0, 2).map((name) => list.filter((message) => message.name === name).at(-1));
  const parts = latest.map((message) => (message.text ? `${message.name} says, ${quote(message.text)}` : `${message.name} sent ${sentThing(message)}.`));
  return { said: `${kept} ${parts.join(' ')}`, kept };
}

/** A code, said: "Your Google verification code is four, eight, two, nine, one, three." */
export function codeLine({ code, service = '' }) {
  return `Your ${service ? `${service} ` : ''}verification code is ${spokenCode(code)}.`;
}

/** A code that went to a sign-in he was doing: said instead of the code. */
export function handledLine({ service = '' }) {
  return `A ${service ? `${service} ` : ''}verification code came in by text, and I used it for the sign-in I’m doing for you.`;
}

/** When, as written for his model: "2:31 PM" today, "yesterday 9:10 PM", "Dec 3, 9:10 PM". */
export function whenWritten(ms, nowMs = Date.now()) {
  const date = new Date(ms);
  const today = new Date(nowMs);
  const time = date.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
  const day = (d) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  const days = Math.round((day(today) - day(date)) / 864e5);
  if (days === 0) return time;
  if (days === 1) return `yesterday ${time}`;
  return `${date.toLocaleDateString('en-US', { month: 'short', day: 'numeric' })}, ${time}`;
}

/**
 * Messages written out for his model, oldest first: "Trisha (2:31 PM): What time are you coming over?". A
 * verification code's message is never written out: only whose it was.
 * @param {{name:string, fromMe:boolean, text:string, at:number, kind?:string, code?:{service?:string}, attachments?:boolean, audio?:boolean, group?:string}[]} messages
 */
export function writtenLines(messages, nowMs = Date.now()) {
  return messages
    .map((message) => {
      const who = message.fromMe ? 'You' : message.name;
      const where = message.group ? ` in ${message.group}` : '';
      const words = message.kind === 'verification'
        ? `[a ${message.code?.service ? `${message.code.service} ` : ''}verification code: never read out here]`
        : message.text ? clip(message.text, WRITTEN_CHARS) : `[${sentThing(message)}]`;
      return `${who}${where} (${whenWritten(message.at, nowMs)}): ${words}`;
    })
    .join('\n');
}

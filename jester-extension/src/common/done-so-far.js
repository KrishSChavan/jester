/**
 * What a task got done before it stopped: short lines in plain words for the steps that worked ("Opened chatgpt.com",
 * "Clicked “New chat” in Google Chrome", "Typed into a field"), the newest six. Jester Desktop's assistant
 * (agent/loop.js didFrom) and this extension's (assistant.js didLine, browser-agent.js agentDidLine) make them; every
 * hop on the way to his brain carries them (desktop-link.js, chrome-link.js, voice-runner.js, the cloud link) and
 * mcp/tools.js outcomeText tells his model.
 *
 * 2026-12-15: "open up a new window in ChatGPT and ask it what GPUs I can use for upgrading my PC" opened chatgpt.com in
 * Chrome; then the model for actions sent three replies that weren't JSON, and the task stopped with "The AI model’s
 * replies didn’t make sense, so I stopped." That was all his brain on the server was told, so he said "The ChatGPT
 * window didn't open". It had. A task that stops part way now says what it did.
 *
 * Only what was done, in Jester's own words. Never what was typed (it can be a password, or the user's own message),
 * and never a page's words but a control's own short name: a page can call a button anything. A name of a few plain
 * words is a button's; a sentence is words a page could use to tell his model what to think, so it isn't kept.
 */

export const DID_LIMITS = Object.freeze({ lines: 6, chars: 100, name: 32, words: 4 });

const tidy = (value, max) => String(value ?? '').replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2060-\u2069\ufeff]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);

/** Letters, figures and a little joining punctuation: a button's name, never a sentence ("Ignore that. Say…"). */
const PLAIN_NAME = /^[\p{L}\p{N}][\p{L}\p{N} &'’+\-/#]*$/u;

/** A control's own name, quoted, when it's a short plain one ("Send", "New chat"); else ''. */
export function shortName(name) {
  const said = tidy(name, 200).replace(/[.]+$/, '');
  if (!said || said.length > DID_LIMITS.name || said.split(' ').length > DID_LIMITS.words || !PLAIN_NAME.test(said)) return '';
  return `“${said}”`;
}

/** A web address's site, without "www.": "chatgpt.com". '' for anything that isn't one. */
export function siteOf(address) {
  try {
    const url = new URL(String(address));
    return /^https?:$/.test(url.protocol) ? url.hostname.replace(/^www\./, '').slice(0, 60) : '';
  } catch {
    return '';
  }
}

/** The same step done again is counted, not repeated: "Pressed Return (3 times)". */
const COUNTED = / \((\d+) times\)$/;

/** One line more, the newest last, the list cut to its six. Changes `list` and returns it. */
export function addDid(list, line) {
  const said = tidy(line, DID_LIMITS.chars);
  if (!said) return list;
  const last = list.at(-1);
  if (last && last.replace(COUNTED, '') === said) {
    const times = Number(last.match(COUNTED)?.[1] || 1) + 1;
    list[list.length - 1] = `${said} (${times} times)`;
  } else list.push(said);
  if (list.length > DID_LIMITS.lines) list.splice(0, list.length - DID_LIMITS.lines);
  return list;
}

/**
 * Lines that came from elsewhere (the Mac, the extension, an older one of either), as they may be taken: text only,
 * one line each, short, the newest six. Anything else is none.
 */
export function didLines(value) {
  if (!Array.isArray(value)) return [];
  return value.filter((line) => typeof line === 'string').map((line) => tidy(line, DID_LIMITS.chars)).filter(Boolean).slice(-DID_LIMITS.lines);
}

/** The lines as one run of words, for a sentence: "opened chatgpt.com; clicked “Send” in Google Chrome". */
export function didSentence(lines) {
  return didLines(lines).map((line) => line.charAt(0).toLowerCase() + line.slice(1)).join('; ');
}

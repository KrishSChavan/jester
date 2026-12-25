/**
 * What he says once a task is done, kept to that. On 2026-12-24, asked for two windows side by side, he moved them and
 * then said they hadn't been checked, asked the user to look, and told them their lights and projector hadn't been
 * touched. His model is told to be short (brain.js, mcp/tools.js outcomeText); what it adds all the same is left out here.
 *
 * Only whole sentences go, and only ones that are nothing but that: never words within one, never the last one left,
 * and never one about something they asked for. Nothing is taken from an answer to a question, nor from how something
 * went wrong.
 */

/** A question, or something to be told: what comes back is the answer, however long. */
const ASKED = /^\W*(?:(?:hey|ok(?:ay)?|so|and|jester|please|can you|could you|would you)[\s,]+)*(?:what|which|who|whose|when|where|why|how|is|are|am|was|were|does|did|has|had|any|tell|read|summari[sz]e|list|show|compare|explain|(?:do|have) (?:I|you|we|they|the|my|any)|(?:see|check|find|look|search)\b(?!,|.*\b(?:and|then) (?:then )?(?:fix|make|move|put|play|open|turn|set|change|send)))\b|\b(?:tell me|(?:see|check|find out|look) (?:if|whether|what|who|when|where|which|how))\b/i;

/** That he can't see their screen: not what he couldn't find, open or read in what he was asked to work on. */
const UNSEEN = /^(?=.*\b(?:screen|myself)\b)(?:(?:so|but|and|though) )*I (?:(?:couldn|can|didn)['’]t (?:see|verify|check|confirm)|wasn['’]t able to (?:see|verify|check|confirm)|haven['’]t (?:seen|verified|checked|confirmed))(?: (?:it|that|this|them|the result|(?:the|your) screen))?(?: (?:myself|from here|to (?:confirm|check|be sure)|on (?:the |your )?screen))*$|^(?:but )?(?:it|that|they)(?: hasn| haven)['’]t been (?:checked|verified|confirmed)(?:,? (?:though|yet))?$/i;
/** Asking the user to look for him. "Let me know if Sam should be on it too" asks something of its own, and stays. */
const LOOK = /^(?:(?:so|but|and|just|please) )*(?:(?:(?:take|have) a|give (?:it|them) a) (?:quick )?look|(?:you (?:may|might) want to|can you|please) (?:double-)?check(?: (?:it|them|the screen|(?:(?:that|if|whether) )?(?:it|they)\b.*))?|(?:(?:take|have) a (?:quick )?look and )?(?:let me know|tell me|just say|say so) (?:if|whether) (?:it|they|one|anything|something|any of (?:it|them))\b.*\b(?:wrong|off|right))$/i;
/** What he had no reason to touch, and the scripts he had no reason to run. */
const UNTOUCHED = /^(?:(?:so|but|and) )*(?:(?:nothing|none|no)\b.*\b(?:touched|scripts?)\b.*|I (?:didn['’]t|haven['’]t|never)\b.*\b(?:touch(?:ed)?(?! ID)|scripts?|(?:need|use|run)(?:ed|d)? (?:your|the|any) (?:lights|projector))\b.*|(?:(?:your|the|any|and|or|lights?|projector|scripts?) )+(?:(?:are|is|were|was)(?: still)? untouched|(?:are|is|were|was)n['’]t (?:touched|needed|run))|I left your (?:lights|projector)\b.* alone|(?:this|that) didn['’]t (?:need|involve) your (?:lights|projector)\b.*)$/i;
/** Asking for the next thing, and nothing else. */
const NEXT = /^if you need anything else\b[^.!?]*\.?$|^(?:(?:is|was) there |(?:do you )?(?:need|want) (?:me to do )?|(?:can|should|shall) I (?:do|help (?:you )?with) |would you like (?:me to do )?)?(?:anything|something|what) else\b(?!.*\b(?:before I|in it|on it|to it)\b).*\?$|^(?:do you )?need anything\b.*\?$/i;

/** Said as not certain already: then what he couldn't see needn't be said besides. */
const UNSURE = /\b(?:should|think|looks? like|seems?|as far as|probably|might|may)\b/i;
/** A task's report that it couldn't be seen to be done (agent/loop.js UNSURE_DONE, the executor's, a web page's). */
export const NOT_SEEN = /couldn[’']t (?:see|check|tell|confirm)|can[’']t (?:see|be sure)|doesn[’']t show on screen/i;

/** Ends in what isn't the end of a sentence: "Text Dr.", "It’s No." */
const SHORTENED = /(?:^|\s)(?:Mr|Mrs|Ms|Dr|Prof|St|Sr|Jr|vs|No|e\.g|i\.e|a\.m|p\.m)\.$/i;

/** A line as its sentences: a title ("Dr. Patel"), a version and a file's name aren't where one ends. */
function sentencesOf(text) {
  const pieces = String(text ?? '').trim().match(/[^.!?…]+(?:[.!?…]+["'”’)]*(?=\s|$)|[.!?…]+(?=\S)[^.!?…]*)*(?:[.!?…]+|$)/g)?.filter((one) => one.trim()) || [];
  const whole = [];
  for (const piece of pieces) {
    if (whole.length && (SHORTENED.test(whole.at(-1)) || /^\s*\p{Ll}/u.test(piece))) whole[whole.length - 1] += piece;
    else whole.push(piece);
  }
  return whole;
}

/** Words any two sentences share. */
const PLAIN = new Set(['that', 'this', 'them', 'they', 'then', 'with', 'your', 'yours', 'have', 'from', 'were', 'what', 'when', 'just', 'please', 'jester', 'need', 'needed', 'could', 'would', 'should', 'there', 'here', 'also', 'make', 'sure', 'into', 'only']);
const wordsIn = (text) => (String(text).toLowerCase().match(/[\p{L}\p{N}]{4,}/gu) || []).filter((word) => !PLAIN.has(word));

/**
 * His words after a task that worked, without what nobody asked.
 * @param {string} line  what his model wrote
 * @param {{asked?:string, unseen?:boolean, scripts?:boolean}} [about]  asked: the user's words; unseen: the task said it
 *   couldn't be seen to be done; scripts: their scripts were run, so words about them are how it went
 * @returns {string}
 */
export function briefly(line, { asked = '', unseen = false, scripts = false } = {}) {
  if (ASKED.test(asked)) return line;
  const sentences = sentencesOf(line);
  if (sentences.length < 2) return line;
  const theirs = new Set(wordsIn(asked));
  const clauses = (one) => one.trim().replace(/[.!?…]+$/, '').split(/,\s+(?=(?:so|but|and)\b)|;\s+/);
  const untouched = (clause) => !scripts && UNTOUCHED.test(clause) && !wordsIn(clause).some((word) => theirs.has(word));
  /** Nothing in it but what goes. */
  const filler = (one) => NEXT.test(one.trim()) || clauses(one).every((clause) => untouched(clause) || UNSEEN.test(clause) || LOOK.test(clause));
  let end = sentences.length;
  while (end > 1 && filler(sentences[end - 1])) end -= 1;
  let from = 0;
  while (from < end - 1 && clauses(sentences[from]).every(untouched)) from += 1;
  if (unseen && !sentences.slice(from, end).some((one) => UNSURE.test(one))) {
    const at = sentences.findIndex((one, i) => i >= end && clauses(one).some((clause) => UNSEEN.test(clause)));
    if (at >= 0) end = at + 1;
  }
  return from || end < sentences.length ? sentences.slice(from, end).join('').trim() : line;
}

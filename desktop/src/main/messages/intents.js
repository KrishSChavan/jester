/**
 * What a command about texts asks for, from its words: for a command that didn't come through his tools (a model
 * asked for JSON, which writes "text Trisha that I'm on my way" as a command, or a command said straight to the
 * laptop), so texting goes through Messages itself and never through its window by hand. voice-runner.js reads it.
 *
 * Pure. Null for anything that isn't plainly about texts: "tell me a joke", "message board", "what's the code for
 * the wifi" are none of its business, and go where they always went.
 */

/** Who can't be texted by "tell": the user, Jester, and the room. */
const NOT_PEOPLE = /^(?:me|us|you|yourself|jester|him|her|them|everyone|everybody|someone|somebody|it|that|this|the|a|an|my|our|the (?:time|truth|story|joke))$/i;
/** Words that start what's being said, after a name with no "that": "tell Mom I'll call her later". */
const STARTS_WORDS = /^(?:i|i['’](?:m|ll|ve|d)|im|ill|we|we['’](?:re|ll)|you|you['’](?:re|ll)|it|it['’]s|its|he|she|they|that|this|there|the|a|an|my|our|your|yes|no|ok|okay|sure|thanks|thank|sorry|hey|hi|hello|happy|good|see|call|be|on|running|leaving|coming|almost|just|dinner|lunch|can|could|will|would|what|when|where|why|how|who|do|did|don['’]t|please|love|miss)$/i;
const SERVICE_WORD = /^(?:latest|last|new|newest|recent|verification|security|login|sign[- ]in|2fa|one[- ]time|my|the)$/i;

const tidyText = (text) => {
  const words = String(text ?? '').trim().replace(/^["“'‘]|["”'’]$/g, '').trim();
  return words ? words[0].toUpperCase() + words.slice(1) : '';
};
const tidyName = (name) => String(name ?? '').trim().replace(/^(?:to\s+)/i, '').replace(/[,:]+$/, '').trim();

/** "tell Trisha Patel I'm late": the name ends where what's said begins. */
function splitTell(rest) {
  const that = /^(.+?)\s+that\s+(.+)$/i.exec(rest);
  if (that) return { to: that[1], text: that[2] };
  const words = rest.split(/\s+/);
  if (words.length < 2) return null;
  let at = 1;
  // A second name ("Trisha Patel"), or "my mom": while the next word isn't where what's said starts.
  // "the kids", "my mom": the word after one of those is who, whatever it is. Until 2026-12-11 "the" was taken for
  // the name, and "tell the kids dinner is ready" went to Theresa.
  while (at < words.length - 1 && at < 3 && (/^(?:my|our|the|a|an)$/i.test(words[at - 1]) || (!STARTS_WORDS.test(words[at].replace(/[,.!?]+$/, '')) && /^[A-Z]/.test(words[at])))) at += 1;
  // "Mom and Dad": two people, which one text to one of them isn't. Left to whoever asks next, not guessed.
  if (/^(?:and|&)$/i.test(words[at] || '')) return null;
  return { to: words.slice(0, at).join(' '), text: words.slice(at).join(' ') };
}

/**
 * @param {string} text  a command
 * @returns {null|{op:string, to?:string, text?:string, who?:string, query?:string, service?:string, asking?:boolean, summarize?:boolean, count?:number}}
 */
export function messageIntent(text) {
  // "Open Messages and text Dad saying…", as a model writes it for the laptop: the texting is the command.
  const said = String(text ?? '').trim().replace(/\s+/g, ' ').replace(/[.!]+$/, '')
    .replace(/^(?:please )?(?:open|go to|launch|use) (?:the )?(?:messages|imessage)(?: app)?(?:,)? (?:and |then )?(?=\w)/i, '')
    .replace(/^(?:start|write|compose|begin) (?:a |an )?(?:new )?(?:text|message|imessage)(?: message)? to\s+/i, 'text ');
  if (!said || said.length > 600) return null;
  if (/\b(?:e-?mail|gmail|slack|whatsapp|discord|telegram|teams|on facebook|on instagram|messenger)\b/i.test(said)) return null;

  // A code, read aloud on the Mac: "what's my Google code?", "read me the verification code".
  const code = /^(?:(?:can you |could you |please )?(?:read|say|tell)(?: me)?|what(?:['’]s| is| was))\s+(?:my |the )?(?:(?:latest|last|newest|new) )?(?:([a-z][\w&.'’-]{1,20}) )?(?:verification|security|log ?in|sign[- ]?in|2fa|one[- ]time|confirmation|access|auth(?:entication)?) code\b/i.exec(said)
    || /^(?:(?:can you |please )?(?:read|say|tell)(?: me)?|what(?:['’]s| is| was))\s+(?:my |the )?([a-z][\w&.'’-]{1,20}) code\b(?:.*\b(?:text|sent|got|came))?/i.exec(/\b(?:texted|sent|got|came|received)\b|\bverification|google|apple|microsoft|amazon\b/i.test(said) ? said : '');
  if (code) {
    const service = code[1] && !SERVICE_WORD.test(code[1]) ? code[1] : '';
    return { op: 'say_code', ...(service ? { service } : {}) };
  }
  if (/\b(?:did i get|have i (?:got|gotten|had)|any|were there|show me|list)\b.*\b(?:verification|security|log ?in|sign[- ]?in|2fa|one[- ]time|confirmation) codes?\b/i.test(said)) return { op: 'codes' };

  // Reading.
  if (/\bwho\b.*\b(?:texted|messaged|text(?:ed)? me|messaged me|sent me (?:a )?(?:text|message))\b/i.test(said) && /\baway|gone|out|while|since|earlier|today|lately\b/i.test(said)) return { op: 'away' };
  if (/^who (?:texted|messaged|has texted|has messaged)(?: me)?\??$/i.test(said)) return { op: 'unread' };
  const summary = /\bsummar(?:ize|ise|y of)\b.*\b(?:conversation|chat|texts?|messages?|thread)\s+(?:with|from)\s+(.+)$/i.exec(said);
  if (summary) return { op: 'with', who: tidyName(summary[1]), summarize: true };
  const whatSaid = /^what did (.+?) (?:say|text|send|write|message)(?: me| back)?\??$/i.exec(said);
  if (whatSaid && !NOT_PEOPLE.test(whatSaid[1])) return { op: 'with', who: tidyName(whatSaid[1]), summarize: true, count: 8 };
  if (/\b(?:read|what(?:['’]s| is| was| were)|show|tell me)\b.{0,20}\b(?:latest|last|newest|most recent|new|recent)\s+(?:\w+\s+)?(?:text|message|imessage|sms)(?:es|s)?\b/i.test(said)) {
    const many = /\b(?:last|latest|recent) (two|three|four|five|\d+) (?:texts|messages)\b/i.exec(said)?.[1];
    const count = { two: 2, three: 3, four: 4, five: 5 }[many?.toLowerCase()] || Number(many) || 1;
    return { op: 'latest', count: Math.min(10, count) };
  }
  if (/^(?:do i have|have i got|did i get|are there|any)\b.{0,20}\b(?:new |unread )?(?:texts|messages|imessages|text messages)\b/i.test(said) || /\bunread (?:texts|messages)\b/i.test(said)) return { op: 'unread' };
  const search = /^(?:find|search(?: for)?|look for)\s+(?:the |a |my )?(?:text|message)s?\s+(?:about|with|that says|saying|containing|mentioning)\s+(.+?)(?:\s+from\s+(.+))?$/i.exec(said);
  if (search) return { op: 'search', query: search[1], ...(search[2] ? { who: tidyName(search[2]) } : {}) };

  // Replying.
  const reply = /^(?:reply|respond|answer|write back|text back)(?:\s+to\s+(?:my |the |that |her |his |their )?(?:last |latest )?(?:text|message|one)?(?:\s+from\s+([\w'’ .-]+?))?|\s+to\s+([\w'’ .-]+?))?\s*(?:,|:|saying|with|that says|that)\s+(.+)$/i.exec(said);
  if (reply) {
    const to = tidyName(reply[1] || reply[2] || '');
    return { op: 'reply', text: tidyText(reply[3]), ...(to && !/^(?:my|the|that|her|his|it)$/i.test(to) ? { to } : {}) };
  }

  // Sending.
  const sendTo = /^(?:please )?send\s+(?:a |an )?(?:text|message|imessage|sms)\s+to\s+(.+?)\s*(?:,|:|saying|that says|that|asking)\s+(.+)$/i.exec(said);
  const sendName = /^(?:please )?send\s+(.+?)\s+an?\s+(?:text|message|imessage|sms)\s*(?:,|:|saying|that says|that|asking)\s+(.+)$/i.exec(said);
  const textName = /^(?:please )?(?:text|imessage|message|msg)\s+(.+?)\s*(?:,|:|saying|that says|and say|and tell (?:him|her|them)|to say|that|asking)\s+(.+)$/i.exec(said);
  const found = sendTo || sendName || textName;
  if (found) {
    const to = tidyName(found[1]);
    if (!to || NOT_PEOPLE.test(to) || to.split(' ').length > 5) return null;
    const asking = /\basking\b/i.test(said.slice(found.index, said.length - found[2].length));
    return { op: 'send', to, text: tidyText(found[2]), ...(asking ? { asking: true } : {}) };
  }
  const tell = /^(?:please )?tell\s+(.+)$/i.exec(said);
  if (tell) {
    const split = splitTell(tell[1]);
    if (!split || NOT_PEOPLE.test(split.to) || !split.text || split.to.split(' ').length > 3) return null;
    // "tell Mom about…", "tell Spotify to play jazz" or "tell me…" isn't a text; "tell Mom I'll call her later" is.
    if (/^(?:about|to|how|what|why|when|where|which|a story|me)\b/i.test(split.text)) return null;
    return { op: 'send', to: tidyName(split.to), text: tidyText(split.text) };
  }
  return null;
}

/**
 * Words about the person a text is for, as words to them: "I'll call her later" to Mom is "I'll call you later",
 * "his car is ready" is "your car is ready". For when no model words it (voice-runner.js asks the talking model
 * first); what's sent is always shown to the user for their yes before it goes.
 */
export function directSpeech(text) {
  let out = ` ${String(text ?? '').trim()} `;
  const swaps = [
    [/\b(?:he|she|they)['’]ll\b/gi, 'you’ll'], [/\b(?:he|she)['’]s\b/gi, 'you’re'], [/\bthey['’]re\b/gi, 'you’re'], [/\b(?:he|she)['’]d\b/gi, 'you’d'],
    [/\b(?:he|she) (?:is)\b/gi, 'you are'], [/\b(?:he|she) (?:was)\b/gi, 'you were'], [/\b(?:he|she) (?:has)\b/gi, 'you have'], [/\b(?:he|she) (?:does)\b/gi, 'you do'],
    [/\bthey (?:are)\b/gi, 'you are'], [/\b(?:he|she|they)\b/gi, 'you'],
    [/\b(?:his|their)\b/gi, 'your'], [/\b(?:hers|theirs)\b/gi, 'yours'],
    // "her" before a word that's hers is "your"; at the end, or before a time, it's "you".
    [/\bher(?=\s+(?:later|tomorrow|soon|back|tonight|today|now|again|in|at|on|when|after|before|first|too|and|or|but|if|so|i|i['’]\w+|we|that|to|for|about|with|know|up|out|off|over|is|was|will|would|can|could|should|might|must|has|had|my|your|our|the|a|an|some|this|these|those|all|everything|something|nothing)\b|\s*[,.!?]|\s*$)/gi, 'you'], [/\bher\b/gi, 'your'], [/\b(?:him|them)\b/gi, 'you']
  ];
  for (const [pattern, replacement] of swaps) out = out.replace(pattern, (match) => (match[0] === match[0].toUpperCase() && match[0] !== match[0].toLowerCase() ? replacement[0].toUpperCase() + replacement.slice(1) : replacement));
  out = out.trim().replace(/\byou (?:is)\b/g, 'you are');
  return out ? out[0].toUpperCase() + out.slice(1) : out;
}

/** Whether a text's words are about the person rather than to them, so they're worded again before they're sent. */
export const aboutThem = (intent) => intent?.asking === true || /\b(?:he|she|they|him|her|them|his|hers|their|theirs)\b/i.test(String(intent?.text ?? ''));

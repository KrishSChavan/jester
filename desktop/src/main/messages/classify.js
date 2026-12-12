/**
 * What kind of text has come in, decided on this Mac from its words, who sent it and whether they're a saved
 * contact. Never by a model, unless the user turns that on, and then only for a text that's plainly not sensitive
 * (aiAllowed).
 *
 *   verification   a one-time code: a sign-in, a security check, a two-factor step. First, before anything else, and
 *                  from anyone: these come from numbers nobody saves (short codes, "Google")
 *   spam           marketing, promotions, "reply STOP", prizes, smishing: even from a saved contact, when the words
 *                  leave no doubt (a shop saved in Contacts still sends offers)
 *   personal       a saved contact writing, one to one or in a group
 *   unknown        everything else: a number nobody saved, saying something that isn't plainly either
 *
 * Pure: the message in, a kind (and for a code, the code and whose it is) out.
 */

export const KINDS = Object.freeze({ PERSONAL: 'personal', VERIFICATION: 'verification', SPAM: 'spam', UNKNOWN: 'unknown' });

/** Words that make a number a code for proving who you are, near the number. */
const CODE_PURPOSE = String.raw`verification|verify|verifying|security|secure|log[- ]?in|sign[- ]?in|sign[- ]?on|signin|one[- ]?time|single[- ]use|otp|passcode|pass code|auth(?:entication|enticate|orization|orize)?|2fa|mfa|two[- ]?factor|two[- ]?step|2[- ]?step|confirmation|confirm|access|activation|activate|validation|validate|temporary|identity|account`;
const CODE_PURPOSE_RE = new RegExp(String.raw`\b(?:${CODE_PURPOSE})\b`, 'i');
const CODE_NOUN = /\b(?:code|codes|pin|passcode|otp|token|one[- ]time password)\b/i;
/** What only a code's message says. */
const CODE_HABITS = /\b(?:do not|don['’]t|never) (?:share|give|forward|tell)\b|\bno one (?:from|at) [\w.&'’ -]{1,30} will (?:ever )?ask\b|\bwill never (?:ask|call|text)\b|\b(?:expires?|valid|good) (?:in|for) (?:the next )?\d+\s?(?:min|mins|minute|minutes|hours?|hrs?)\b|\bif you didn['’]t (?:request|ask|try)\b|\bdidn['’]t request this\b/i;
/** Codes that are about money off, not identity: "use code SAVE20 for 20% off". */
const PROMO_CODE = /\b(?:promo(?:tion(?:al)?)?|coupon|discount|voucher|referral|gift) code\b|\bcode\b[^.!?\n]{0,30}\b(?:\d+% off|\$\d+ off|off your|for \d+%|discount|free shipping)\b|\b(?:\d+% off|\$\d+ off)\b[^.!?\n]{0,40}\bcode\b/i;

/** "@example.com #123456": a code bound to the site it's for (WebKit's and Chrome's origin-bound format). */
const ORIGIN_BOUND = /(?:^|\n)[ \t]*@([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+)[ \t]+#([A-Za-z0-9-]{4,12})(?:[ \t]+[%$@][^\s]+)?[ \t]*$/im;
/** Google's: "G-482913 is your Google verification code." */
const GOOGLE_CODE = /\bG-(\d{4,8})\b/;
/** A run of figures that could be a code: 4 to 8, or two halves of 3 or 4 split by a space or a hyphen. */
const DIGITS = /(?<![\w$£€#@.,:/+-])(\d{3,4}[- ]\d{3,4}|\d{4,8})(?![\w%°/:]|[.,]\d|-\d)/g;
/** Letters and figures mixed, in capitals: "Your code is X7K2PQ". Only right after the words that name a code. */
const MIXED_AFTER = /\b(?:code|pin|otp|passcode|password)\s*(?:is|:|-|=|–)\s*([A-Z0-9]{4,10})\b/;
const CODE_AFTER = /\b(?:code|pin|otp|passcode|password)\b(?:\s+(?:is|was))?\s*[:\-=–]?\s*(\d{3,4}[- ]\d{3,4}|\d{4,8})\b/i;
const CODE_BEFORE = /(?<![\w$£€#@.,:/+-])(\d{3,4}[- ]\d{3,4}|\d{4,8})\s+(?:is|as)\s+(?:your|the)\b/i;
/**
 * A code with no word for one: "Use 482913 to verify your Microsoft account", "Enter 739104 to sign in", "Your
 * temporary password is 482913". Until 2026-12-11 these weren't codes, so their figures went to the model whenever
 * the user's texts were read to it.
 */
const USE_TO = /\b(?:use|enter|type|input)\s+(\d{3,4}[- ]\d{3,4}|\d{4,8})\s+(?:to|as|for)\s+(?:verify|confirm|sign[- ]?in|log[- ]?in|complete|finish|authenticate|access|reset)\b/i;
const PASSWORD_IS = /\b(?:temporary|temp|one[- ]time|new)\s+(?:password|passcode)\s*(?:is|:|-)\s*([A-Za-z0-9]{4,10})\b/i;
/**
 * What only a code's message says from a saved contact, who also texts figures and "code" and "confirm" in their
 * own lives ("Can you confirm 7:30? Code for the garage is 4821"): a code for proving who you are, by its words.
 * Until 2026-12-11 any one of the weaker words (confirm, account, access) made a friend's text a code: never said,
 * its question lost, and its figures read out as "your verification code".
 */
const CODE_SHAPED = /\b(?:verification|security|login|log-in|sign-in|signin|one[- ]time|2fa|two[- ]factor|authentication|access|confirmation|activation)\s+(?:code|pin|otp|passcode)\b|\b(?:otp|passcode)\b/i;

/** Services named often enough in codes to be told by name, as people say them. */
const SERVICES = [
  ['Google', /\bgoogle\b|\bgmail\b|\byoutube\b/i], ['Apple', /\bapple(?: account| id)?\b|\bicloud\b/i], ['Microsoft', /\bmicrosoft\b|\boutlook\b|\bxbox\b|\bhotmail\b/i],
  ['Amazon', /\bamazon\b|\baws\b/i], ['Facebook', /\bfacebook\b|\bmeta\b/i], ['Instagram', /\binstagram\b/i], ['WhatsApp', /\bwhats ?app\b/i],
  ['X', /\b(?:twitter|x\.com)\b/i], ['Uber', /\buber\b/i], ['Lyft', /\blyft\b/i], ['PayPal', /\bpaypal\b/i], ['Venmo', /\bvenmo\b/i], ['Cash App', /\bcash ?app\b/i],
  ['Chase', /\bchase\b/i], ['Bank of America', /\bbank of america\b|\bbofa\b/i], ['Wells Fargo', /\bwells fargo\b/i], ['Capital One', /\bcapital ?one\b/i],
  ['Citi', /\bciti(?:bank)?\b/i], ['American Express', /\bamerican express\b|\bamex\b/i], ['Discover', /\bdiscover\b/i], ['Schwab', /\bschwab\b/i], ['Fidelity', /\bfidelity\b/i],
  ['Discord', /\bdiscord\b/i], ['Steam', /\bsteam\b/i], ['GitHub', /\bgithub\b/i], ['Coinbase', /\bcoinbase\b/i], ['Robinhood', /\brobinhood\b/i],
  ['Netflix', /\bnetflix\b/i], ['Hulu', /\bhulu\b/i], ['Disney+', /\bdisney\b/i], ['Spotify', /\bspotify\b/i], ['LinkedIn', /\blinked ?in\b/i],
  ['Snapchat', /\bsnap(?:chat)?\b/i], ['TikTok', /\btik ?tok\b/i], ['Telegram', /\btelegram\b/i], ['Signal', /\bsignal\b/i], ['DoorDash', /\bdoor ?dash\b/i],
  ['Airbnb', /\bairbnb\b/i], ['Dropbox', /\bdropbox\b/i], ['Slack', /\bslack\b/i], ['Zoom', /\bzoom\b/i], ['Okta', /\bokta\b/i], ['Duo', /\bduo\b/i],
  ['Yahoo', /\byahoo\b/i], ['Stripe', /\bstripe\b/i], ['Shopify', /\bshopify\b/i], ['eBay', /\bebay\b/i], ['Walmart', /\bwalmart\b/i], ['Target', /\btarget\b/i],
  ['Verizon', /\bverizon\b/i], ['AT&T', /\bat&t\b|\batt\b/i], ['T-Mobile', /\bt-?mobile\b/i], ['Canvas', /\bcanvas\b|\binstructure\b/i], ['Epic Games', /\bepic games\b/i],
  ['Roblox', /\broblox\b/i], ['Nintendo', /\bnintendo\b/i], ['PlayStation', /\bplaystation\b|\bpsn\b/i], ['Zelle', /\bzelle\b/i], ['OpenAI', /\bopenai\b|\bchatgpt\b/i],
  ['Anthropic', /\banthropic\b|\bclaude\b/i], ['Reddit', /\breddit\b/i], ['Twitch', /\btwitch\b/i], ['Booking.com', /\bbooking\.com\b/i], ['Expedia', /\bexpedia\b/i]
];
/** "Your Acme verification code", "is your Acme code", "Acme: your code is", "[Acme]": the service as it names itself. */
const NAMED = [
  new RegExp(String.raw`\byour ([A-Z][\w&.'’+-]*(?: [A-Z][\w&.'’+-]*){0,2}) (?:(?:${CODE_PURPOSE}) )*(?:code|pin|passcode|otp)\b`),
  new RegExp(String.raw`\bis (?:your|the) ([A-Z][\w&.'’+-]*(?: [A-Z][\w&.'’+-]*){0,2}) (?:(?:${CODE_PURPOSE}) )*(?:code|pin|passcode)\b`),
  /^\s*\[([A-Z][\w&.'’+ -]{1,30})\]/,
  /^\s*<#>\s*([A-Z][\w&.'’+-]*(?: [A-Z][\w&.'’+-]*){0,2})\s*[:\-–]/,
  /^\s*([A-Z][\w&.'’+-]*(?: [A-Z][\w&.'’+-]*){0,2})\s*[:\-–]\s+(?:your|use|enter|here|the|[0-9])/i,
  /\b(?:sign in to|log ?in to|signing in to|logging in to|access to|verify your|for your|to your) ([A-Z][\w&.'’+-]*(?: [A-Z][\w&.'’+-]*){0,2}) (?:account|login|sign-in|ID)\b/
];
/** Words those patterns catch that name no service. */
const NOT_SERVICES = new Set(['your', 'the', 'this', 'a', 'an', 'use', 'enter', 'here', 'one', 'new', 'login', 'log', 'sign', 'security', 'verification', 'account', 'code', 'otp', 'pin', 'my', 'our', 'temporary', 'single', 'access', 'hi', 'hello', 'dear', 'note', 'alert', 'notice', 'reminder', 'do', 'please']);

/** Marketing and spam, in words that leave no doubt: one is enough, saved contact or not. */
const SPAM_SURE = [
  /\b(?:reply|text|txt|send) (?:stop|end|quit|cancel|unsubscribe|unsub)\b/i,
  /\bstop (?:to|2) (?:end|opt[- ]?out|unsubscribe|cancel|quit|stop)\b|\bstop2end\b|\bstop=end\b/i,
  /\bopt[- ]?out\b|\bunsubscribe\b/i,
  /\bmsg (?:&|and) data rates\b|\bmsg ?& ?data\b|\bmessage (?:&|and) data rates\b|\bmsg frequency varies\b/i,
  /\b(?:you(?:['’]ve| have)? (?:won|been (?:selected|chosen))|congratulations[!,.]? you|claim your (?:prize|reward|gift|winnings)|you are (?:a|our) (?:lucky )?winner)\b/i,
  /\b(?:your (?:package|parcel|shipment|delivery)\b[^.!?]{0,60}\b(?:could not|couldn['’]t|cannot|can['’]t|unable to) be delivered|unpaid toll|toll (?:balance|payment) (?:due|overdue)|outstanding toll)\b/i,
  /\bpaid for by\b/i
];
/** Each worth a point; two make it spam, three for a saved contact. */
const SPAM_HINTS = [
  /\b\d{1,2}% off\b|\$\d+ off\b|\bsave (?:up to )?\d+%/i,
  /\b(?:sale|clearance|flash deal|deals?|bogo|doorbuster)\b/i,
  /\b(?:shop|order|buy|book|call|apply|sign up|join|subscribe|act|claim|redeem|download) now\b/i,
  /\b(?:limited[- ]time|today only|ends (?:tonight|today|soon|sunday)|last chance|hurry|don['’]t miss|exclusive (?:offer|deal|access))\b/i,
  /\bfree (?:shipping|gift|trial|delivery|spins?|money|cash|iphone|samsung)\b/i,
  /\b(?:promo(?:tion)?|coupon|voucher|discount|rebate|cashback|loyalty points|rewards? points)\b/i,
  /\b(?:loan|pre-?approved|credit (?:score|line|repair)|debt (?:relief|consolidation)|refinanc\w*|crypto|bitcoin|forex|investment opportunity|guaranteed returns?|casino|sports ?book|bet now)\b/i,
  /\b(?:chip in|donate (?:now|today)|fundraising|campaign|poll(?:ing)? (?:closes|opens)|your vote|ballot)\b/i,
  /\bhttps?:\/\/(?:bit\.ly|tinyurl\.com|t\.co|goo\.gl|ow\.ly|is\.gd|rb\.gy|cutt\.ly|shorturl\.at|tiny\.cc|lnkd\.in)\//i,
  /\b(?:click (?:here|the link|below)|tap (?:here|the link)|visit (?:us|our)|link in bio)\b/i,
  /!!+|\b[A-Z]{5,}\b[^a-z]*\b[A-Z]{5,}\b/
];
const LINK = /\bhttps?:\/\/\S+|\b(?:www\.)?[a-z0-9-]+\.(?:com|net|org|co|io|ly|me|info|biz|xyz|top|click|link|shop|site|online)\/\S*/i;

/** Who sent it, in a word: a phone number, an address, a short code (an automated sender), or a name (alphanumeric). */
export function senderKind(handle) {
  const raw = String(handle ?? '').trim();
  if (!raw) return 'none';
  if (raw.includes('@')) return 'email';
  const digits = raw.replace(/[^\d]/g, '');
  if (/^[+\d\s().-]+$/.test(raw)) return digits.length >= 3 && digits.length <= 6 ? 'short-code' : 'phone';
  return 'name';
}

/** A service's name, tidied: "Google", never "Your" or "the". '' when the words name none. */
function tidyService(name) {
  const words = String(name ?? '').replace(/[[\]<>#:]+/g, ' ').replace(/\s+/g, ' ').trim().split(' ').filter((word) => !NOT_SERVICES.has(word.toLowerCase()));
  const kept = words.join(' ').replace(/['’]s$/i, '').trim();
  return kept.length >= 2 && kept.length <= 40 ? kept : '';
}

/** Whose code it is: a known service named anywhere in the words, else the name it gives itself, else ''. */
export function serviceIn(text) {
  const said = String(text ?? '');
  for (const pattern of NAMED) {
    const named = tidyService(pattern.exec(said)?.[1]);
    if (!named) continue;
    // A known one under another name ("Gmail", "iCloud"): its usual name.
    const known = SERVICES.find(([, words]) => words.test(named));
    return known ? known[0] : named;
  }
  return SERVICES.find(([, words]) => words.test(said))?.[0] || '';
}

/**
 * The code in a verification text: {code, service, domain?, bound?}, or null when there's none to be had.
 * `bound`: the site it's for is in the text itself (origin-bound), the surest match there is.
 */
export function codeIn(text) {
  const said = String(text ?? '');
  if (!said.trim()) return null;
  const bound = ORIGIN_BOUND.exec(said);
  if (bound) return { code: bound[2].replace(/-/g, ''), service: serviceIn(said) || bound[1], domain: bound[1].toLowerCase(), bound: true };
  const google = GOOGLE_CODE.exec(said);
  if (google && /\bgoogle\b/i.test(said)) return { code: google[1], service: 'Google' };
  const used = USE_TO.exec(said) || PASSWORD_IS.exec(said);
  if (used && /\d/.test(used[1])) return { code: used[1].replace(/[- ]/g, ''), service: serviceIn(said) };
  if (!CODE_NOUN.test(said) && !CODE_HABITS.test(said)) return null;
  const tidy = (code) => String(code).replace(/[- ]/g, '');
  const after = CODE_AFTER.exec(said)?.[1];
  const before = CODE_BEFORE.exec(said)?.[1];
  const mixed = MIXED_AFTER.exec(said)?.[1];
  let code = after || before || (mixed && /\d/.test(mixed) && /[A-Z]/.test(mixed) ? mixed : '');
  if (!code) {
    // Otherwise the figures nearest the word "code", if there's only one run of them, or one plainly nearest.
    const runs = [...said.matchAll(DIGITS)].filter((match) => !/^(?:19|20)\d\d$/.test(match[1]) || CODE_AFTER.test(said));
    const noun = said.search(CODE_NOUN);
    if (!runs.length) return null;
    if (runs.length === 1) code = runs[0][1];
    else if (noun >= 0) code = runs.slice().sort((a, b) => Math.abs(a.index - noun) - Math.abs(b.index - noun))[0][1];
    else return null;
  }
  const clean = tidy(code);
  if (!/^[A-Za-z0-9]{4,10}$/.test(clean)) return null;
  return { code: clean, service: serviceIn(said) };
}

/**
 * Whether a text reads as a verification code's: a code in it, words for what it's for, and not money off. `saved`:
 * it's from someone in Contacts, so it must read as a code's message (CODE_SHAPED, a code's habits, a service named),
 * not merely hold figures and a word like "code" or "confirm".
 */
export function isVerification(text, { saved = false } = {}) {
  const said = String(text ?? '');
  if (PROMO_CODE.test(said)) return false;
  const found = codeIn(said);
  if (!found) return false;
  if (found.bound || GOOGLE_CODE.test(said)) return true;
  if (USE_TO.test(said) || PASSWORD_IS.test(said)) return true;
  if (saved) return CODE_SHAPED.test(said) || CODE_HABITS.test(said) || (!!found.service && CODE_PURPOSE_RE.test(said));
  // "Your Uber code is 4829", "Your Lyft code: 4829", "is your Instagram code", "your code is".
  return CODE_PURPOSE_RE.test(said) || CODE_HABITS.test(said) || /\byour (?:[\w&.'’+-]+ ){0,3}(?:code|otp|pin|passcode)(?:\s+is\b|\s*:)/i.test(said) || /\bthe (?:code|otp|pin|passcode) is\b/i.test(said) || /\bis your (?:[\w&.'’+-]+ ){0,3}(?:code|otp|pin|passcode)\b/i.test(said);
}

/** How much a text reads as marketing or spam: `sure` when one sign leaves no doubt, `points` for the rest. */
export function spamSigns(text, { kind = 'phone', saved = false } = {}) {
  const said = String(text ?? '');
  const sure = SPAM_SURE.some((pattern) => pattern.test(said));
  let points = SPAM_HINTS.filter((pattern) => pattern.test(said)).length;
  // A link from someone nobody saved, or an automated sender's offer, counts once more.
  if (!saved && LINK.test(said)) points += 1;
  if ((kind === 'short-code' || kind === 'name') && points > 0) points += 1;
  return { sure, points };
}

/**
 * @param {{text:string, handle?:string, group?:boolean}} message
 * @param {{saved?:boolean, others?:boolean}} [who]  saved: the sender is in Contacts
 * @returns {{kind:string, code?:{code:string, service:string, domain?:string, bound?:boolean}, why:string, sure:boolean}}
 */
export function classify(message, { saved = false } = {}) {
  const text = String(message?.text ?? '');
  const kind = senderKind(message?.handle);
  // A code first, whoever it's from: a saved contact can forward one, and a short code sends most.
  if (isVerification(text, { saved })) return { kind: KINDS.VERIFICATION, code: codeIn(text), why: 'a code, with words for what it’s for', sure: true };
  const spam = spamSigns(text, { kind, saved });
  if (spam.sure) return { kind: KINDS.SPAM, why: 'words only marketing or spam use', sure: true };
  if (spam.points >= (saved ? 3 : 2)) return { kind: KINDS.SPAM, why: `${spam.points} signs of marketing`, sure: spam.points >= 3 };
  if (saved) return { kind: KINDS.PERSONAL, why: 'a saved contact', sure: spam.points === 0 };
  // An automated sender with no code and no offer: a notice (a delivery, an appointment), not a person.
  if (kind === 'short-code' || kind === 'name') return { kind: spam.points ? KINDS.SPAM : KINDS.UNKNOWN, why: 'an automated sender', sure: false };
  return { kind: KINDS.UNKNOWN, why: 'nobody saved, nothing plain', sure: false };
}

/**
 * Whether a model may be shown a text to help decide what it is: only one this Mac couldn't settle (unknown), and
 * only one with nothing that could be a secret in it. Figures of four or more, words for codes or passwords, money
 * and account details never leave the Mac to be judged.
 */
export function aiAllowed(message, decided) {
  if (decided?.kind !== KINDS.UNKNOWN) return false;
  const text = String(message?.text ?? '');
  if (!text.trim() || text.length > 600) return false;
  if (/\d{4,}/.test(text.replace(/[\s-]/g, '')) || CODE_NOUN.test(text) || CODE_PURPOSE_RE.test(text)) return false;
  return !/\b(?:password|passcode|ssn|social security|account (?:number|no)|routing|iban|card (?:number|ending)|balance|\$\s?\d|bank)\b/i.test(text);
}

/** A model's answer, as one of the kinds it may give: personal, spam or unknown. Never "verification". */
export function aiKind(answer) {
  const said = String(answer ?? '').toLowerCase();
  if (/\bspam\b|\bmarketing\b|\bpromotion/.test(said)) return KINDS.SPAM;
  if (/\bpersonal\b|\bperson\b/.test(said)) return KINDS.PERSONAL;
  return KINDS.UNKNOWN;
}

const DIGIT_WORDS = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine'];
/** A code as it's said, a character at a time: "4829" is "four, eight, two, nine"; letters are said as letters. */
export function spokenCode(code) {
  return String(code ?? '')
    .replace(/[^A-Za-z0-9]/g, '')
    .split('')
    .map((char) => (/\d/.test(char) ? DIGIT_WORDS[Number(char)] : char.toUpperCase()))
    .join(', ');
}

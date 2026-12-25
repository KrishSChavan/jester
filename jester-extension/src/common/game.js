/**
 * A game or a puzzle the user asked him to play: his moves in it are what was asked for, and aren't asked about.
 *
 * Why: 2026-12-25, "open up the New York Times connections and solve them" was four guesses and eight questions: "Click
 * “Submit”?" each time, "I've already done this once. Is this a different one?" and "Did it go through?". The user: "This
 * gets repetitive, and obvious that I want him to submit."
 *
 * Two things have to be so, and the page has a say in only one of them. The user's own words ask for a game to be
 * played, and what's in front looks like it. Then a move is a control with one of a move's few names (Submit, Enter,
 * Check, Delete a letter), with nothing of the user's going with it: no box for a name, an address, a message or a
 * password near it, no price, no other site. All else (Share your results, Subscribe, Send, a sign-in) is asked about as
 * ever. Shared by Chrome (agent-hands.js), the Mac (agent/actions.js) and the iPhone (agent/phone-loop.js).
 */

const plain = (text) => String(text ?? '').normalize('NFKD').replace(/\p{M}/gu, '').replace(/['’‘`´]/g, '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

/** What's done with a game and little else; and what may be done with a game's report, or its entry form, as well. */
const PLAYING = 'play|playing|solve|solving|beat|win|crack|guess|tackle|figure out';
const DOING = 'finish|complete|do(?! you)|try|work (?:on|out|through)|help me with|(?:get|find|submit)(?= all)|fill(?= (?:it|them|this|that|in|out))';
const PLAYS = `(?:${PLAYING}|${DOING})`;
/** Games by name that are nothing else. */
const NAMED = ['wordle', 'spelling bee', 'letter boxed', 'mini crossword', 'crosswords?', 'crossclimb', 'pinpoint', 'sudoku', 'quordle', 'octordle', 'dordle', 'worldle', 'globle', 'semantle', 'contexto', 'heardle', 'redactle', 'nerdle', 'squaredle', 'connections puzzle', 'connections game',
  'anagrams?', 'anagram jam', 'daily jam', 'jumble', 'word ?search', 'word games?', 'minesweeper', 'solitaire', '2048', 'chess', 'checkers', 'tetris', 'hangman', 'tic tac toe', 'jigsaw', 'cryptogram', 'cryptic', 'boggle', 'scrabble', 'immaculate grid', 'nonogram', 'kakuro', 'geoguessr'];
/** Names that are words for other things as well ("my LinkedIn connections"): only where the page is plainly of games. */
const SHARED = ['connections', 'strands', '(?:the|nyt|times|todays|daily) mini', 'queens', 'tango', 'zip', 'tiles', 'vertex', 'pips', 'waffle', 'framed', 'bandle', 'snake', 'trivia'];
/** A game with no name to it: one only where it's played, or where it's all there is to be done ("finish the puzzle", never "finish my game report"). */
const BARE = ['puzzles?', 'games?'];
const NAMED_RE = new RegExp(`\\b(?:${NAMED.join('|')})\\b`, 'g');
const SHARED_RE = new RegExp(`\\b(?:${[...SHARED, ...BARE].join('|')})\\b`, 'g');
/** "Solve today's connections"; or the game first, and then what to do with it: "open up the connections and solve them". */
const GAME = `(?:${[...NAMED, ...SHARED].join('|')})`;
/** What may stand between "finish" and the game's name: no other thing to be finished ("complete my leave request at Queen's"). */
const BETWEEN = '(?:the|this|that|these|those|a|an|my|our|todays|yesterdays|daily|weekly|whole|entire|rest|last|first|next|other|one|two|three|four|of|in|on|at|and|with|it|up|out|off|all|groups?|words?|level|round|puzzles?|games?|easy|medium|hard|expert|online|new|nyt|york|times|linkedins?|\\d+)';
/**
 * And what may follow the name, for it to be the game and no part of another: "the Connections puzzle", "chess with
 * me", never "Queens store", "Connections Academy", "the chess club" (the review, 2026-12-25).
 */
const ENDS = '(?= (?:\\||for|on|in|at|from|by|of|and|or|then|to|until|till|without|with|against|before|after|while|as|please|now|again|today|todays|tonight|tomorrow|yesterdays|this|it|them|puzzles?|games?|app|grid|crosswords?|jam|archive|easy|medium|hard|expert|unlimited|online|yourself|quickly|real quick|fast|all|bro|dude|man|using|starting|\\d+)(?: |$)|$)';
const PLAYS_IT = new RegExp(`\\b(?:(?:${PLAYING})(?: [^ ]+){0,7}|(?:${DOING})(?: ${BETWEEN}){0,7}) ${GAME}${ENDS}`);
const PLAYS_ONE = new RegExp(`\\b(?:(?:${PLAYING})(?: [^ ]+){0,7}|(?:${DOING})(?: (?:the|this|that|a|todays|daily|whole|rest|of|nyt|new|york|times)){0,5}) (?:${BARE.join('|')})(?= (?:\\||(?:for|on|in|and|please|now|today|at|from)\\b)|$)`);
const PLAYS_THEM = new RegExp(`\\b(?:${GAME}|${BARE.join('|')})${ENDS}.*\\b${PLAYS}(?: (?:it|them|that|this|one|all|today|todays|for me|the (?:puzzle|game|whole|rest)).*)?$`);
/** Work that's marked, or signed: theirs to hand in, whatever it's called. "Of course", "I bet" and "the final one" aren't it. */
const MARKED = /\b(?:homework|assignments?|coursework|exams?|midterm|finals (?:week|exam)|finals? (?:exam|paper|project|test)|my finals|graded|for a grade|extra credit|canvas|blackboard|(?:my|our|the|for|in) (?:[^ ]+ )?class|(?<!\bof )(?<!golf )courses?|quiz(?:zes)?|survey|worksheet|school|teacher|professor|(?:job|loan|college|visa|my|an|the) application|captcha|contest|sweepstakes|giveaway|tournament|betting|(?:place|make|put) (?:a |my )?bets?|bet (?:on|money|\d)|casino|poker|wager)\b/;
/** A game bought, sold or sent back isn't one played. */
const BOUGHT = /\b(?:buy|buying|purchase|checkout|check out|preorder|pre order|(?:my|the|an|this|your) orders?|order (?:me|the|a|it)|bid|bidding|cart|basket|returns?|refund|shipping|sell|selling)\b/;
/** Nor is a club joined, a prize voted on, or a form filled in. */
const SIGNED = /\b(?:reports?|score ?sheet|picks|pool|league|(?<!daily )(?<!anagram )jam|submission|upload|publish|permission|slip|review(?! mistakes)|listing|regist(?:er|ers|ering|ration)|sign ?ups?|signing up|rsvp|enrol\w*|membership|join (?:the|a|our|my) (?:[^ ]+ )?club|vot(?:e|es|ing)|ballot|nominat\w*|awards?|tickets?|newsletter|forms?(?! (?:groups?|words?)))\b/;
/** What he's to say when he's done is no report handed in: "solve it and report the result". Up to the next clause. */
const TELLS = /(?<=^|\| |\b(?:and|then|to|or) )(?:report|reporting)(?: (?:back|to me|with|on|me))*(?: (?:the|your|its|all|each|any|final|solved|four))*(?: (?:results?|answers?|scores?|groups?|solutions?|outcome|words|time|how|what|whether|which|when|it|them|back)\b|(?= \||$))/g;
/** Nor is when it's done what it is: "while I'm in class", "before my homework". */
const MEANWHILE = /\b(?:while|before|after|until|during|between)(?: (?:i|im|my|the|a|go|going|get|to|in|at|am|do|doing|finish|start|next|first|math|our|we|were)){0,5} (?:class(?:es)?|homework|school|exams?|quiz|midterm|teacher|assignments?|coursework)\b/g;
/** The user wants a say in it themself. */
const HOLDS = [
  /\b(?:dont|do not|never|without|not)\b(?: \p{L}+){0,2} (?:submit|submitting|enter|entering|guess|guessing|press|pressing|send|sending|hand)\b(?! (?:wrong|wrongly|randomly|at random|incorrectly|blindly|badly|poorly|twice|the same|too))/u,
  /\b(?:ask|check with|confirm with|wait for|run it by|run them by) me\b(?: \p{L}+){0,4} (?:before|first|each|every)\b/u,
  /\b(?:tell|show) me\b(?: \p{L}+){0,4} (?:before|(?<!the )first)\b/u,
  /\b(?:wait|stop|pause)\b(?: \p{L}+){0,3} before (?:you|submitting|entering|guessing)\b/u,
  /\b(?:before|until) (?:i|we) (?:say|tell|approve|confirm|ok|okay|check)\b/,
  /\b(?:let me|ill|i will) (?:submit|enter|guess|press|approve|confirm|check|do)\b/,
  /\bi want to (?:submit|enter|guess|press|approve|confirm|check)\b/,
  /\b(?:ask|check with|confirm with)(?: me)? (?:first|before|each|every)\b/
];
/** "Don't ask me before each guess", "stop asking": the other way about. Not "don't stop asking", nor "never submit without asking". */
const UNASKED = /\b(?:(?:dont|do not|never|not|no need|neednt)(?: (?:need|have|want you))?(?: to)?(?: keep| even)? (?:ask|check|confirm)(?:ing)?|(?<!\b(?:dont|not|never) )(?:stop|quit) (?:asking|checking|confirming))\b.*$/;
const WITHOUT = /\bwithout (?:asking|checking|confirming)\b.*$/;
/** Whether the user said that they're to be asked, or that nothing's to be handed in: clause by clause, since "don't" is about its own. */
export function wantsAsking(...words) {
  const clauses = words.filter(Boolean).flatMap((one) => String(one).split(/[.,;:!?\n]+|\b(?:and|but|then|so)\b/i)).map(plain).filter(Boolean);
  return clauses.some((clause) => {
    let said = clause.replace(UNASKED, '');
    // "Submit it without asking me"; but "never submit without asking me" asks for it.
    if (!/\b(?:dont|do not|never|not)\b.*\bwithout\b/.test(said)) said = said.replace(WITHOUT, '');
    return HOLDS.some((hold) => hold.test(said));
  });
}

/**
 * The game the user's words ask to be played, or null.
 * @param {...string} words  the user's own, and what they meant: never a page's
 * @returns {{named:string[], shared:string[], removes:boolean}|null}
 */
export function gameAsked(...words) {
  // "|" where a clause ends, so that a name at the end of one isn't taken with the next one's first word.
  const clauses = words.filter(Boolean).flatMap((one) => String(one).split(/[.,;:!?\n]+/)).map(plain).filter(Boolean).join(' | ');
  const said = clauses.replace(TELLS, ' | ').replace(MEANWHILE, ' | ').replace(/ +/g, ' ').trim();
  if (!said || !(PLAYS_IT.test(said) || PLAYS_ONE.test(said) || PLAYS_THEM.test(said)) || MARKED.test(said) || BOUGHT.test(said) || SIGNED.test(said) || wantsAsking(...words)) return null;
  const named = [...new Set(said.match(NAMED_RE) || [])];
  const shared = [...new Set(said.match(SHARED_RE) || [])];
  // Something's to be deleted, by their own words: then Delete isn't a letter rubbed out.
  return named.length || shared.length ? { named, shared, removes: /\b(?:delet\w*|remov\w*|clear|erase|get rid|throw)\b/.test(said) } : null;
}

/** An address or a title that says it's games: nytimes.com/games/connections, "… | LinkedIn Games", "NYT Games". */
const OF_GAMES = /\b(?:games?|puzzles?|crosswords?|sudoku|wordle|arcade|puzzmo)\b/;
/** Where a game is played for money. */
const STAKES = /\b(?:casinos?|slots?|bet(?:s|ting)?|poker|wagers?|sportsbook|lotter(?:y|ies)|sweepstakes|draftkings|fanduel|roulette|cash (?:games?|prizes?|tournaments?)|real money|entry fee|worldwinner|skillz)\b/;
/** Where work is marked: a quiz that's a crossword puzzle is handed in once. */
const SCHOOL = /\b(?:quiz(?:zes)?|(?<!golf )courses?|assignments?|homework|coursework|exams?|midterm|graded|instructure|moodle|classroom|webassign|blackboard|gradescope|mathlab|pearson|mcgraw|turnitin|edmodo|schoology|worksheets?|docs google com forms|forms (?:gle|office com|cloud microsoft)|surveymonkey|typeform|jotform|mod game)\b/;
/** "BIO101: Week 3 Crossword". */
const COURSE = /\b[A-Z]{2,4}\d{3}[A-Z]?\b/;
/** Where things are bought, an account's kept, or mail's read: a letter from NYT Games is no game. */
const NOT_PLAYED = /\b(?:checkout|cart|basket|shop|store|(?:your|my|review) orders?|order (?:summary|review|total|confirmation|details)|billing|payments?|subscriptions?|gmail|outlook|inbox|mail|webmail|account settings|my account|clubs?|lessons?|academy|attendance|time ?sheets?|time ?cards?|requests?|(?:your|job|my|an?|new|online) application|apply|appointments?|careers|jobs?|payroll|inventory|schedules?)\b/;
/** Titles of games whose names are words for other things, as their makers write them. */
const TITLED = /^(?:connections group words|strands uncover words|the mini(?: crossword| new york| nyt|$)|tiles match|vertex connect|pips place)\b/;
/** Whether where he is looks like the game. `place`: the page's address and title, or the app's name and its window's. */
export function atGame(game, ...place) {
  if (!game) return false;
  const here = plain(place.filter(Boolean).join(' '));
  if (STAKES.test(here) || SCHOOL.test(here) || place.some((one) => COURSE.test(String(one ?? ''))) || NOT_PLAYED.test(here) || SIGNED.test(here)) return false;
  if (OF_GAMES.test(here)) return true;
  if (game.named.some((name) => ` ${here} `.includes(` ${name} `))) return true;
  // A window's title alone, which these begin: "Queens" may be a college, "Zip" a recruiter, "Connections" people.
  return place.some((one) => TITLED.test(plain(one)) && game.shared.some((name) => plain(one).startsWith(name)));
}

/** What a move's control is called. "Share", "Send", "Post", "Subscribe", "Pay" and the rest never are. */
const MOVES = /^(?:(?:submit|enter|guess|check|play|lock in)(?: (?:my|your|the|this))?(?: (?:guess|answers?|words?|move|turn|selection|solution|group|puzzle|row|grid|board|sudoku))?|(?:next|go|end turn|how am i doing))$/;
/** A letter or a square taken out. Not in a dialog: there it may be a game deleted. */
const RUBS = /^(?:delete|del|erase|clear|undo|backspace|remove)(?: (?:the )?(?:last )?(?:letters?|cell|square|number|digit|selection|word|guess|tiles?))?$/;
/** Whether a button's name hands in what's been picked or worked out, and says nothing of sending it to anyone. */
export const handsInName = (name) => MOVES.test(plain(name));
/** Whether, by the names of what's on the screen, there's a move to make there: a Delete beside none is some list's. */
export const hasMoves = (names) => names.some((name) => /^(?:submit|enter|guess|check)\b/.test(plain(name)) && handsInName(name)) || names.filter((name) => /^\p{L}$/u.test(plain(name))).length >= 8;
/** A box, by its name, that's for something of the user's own, or for others to read. */
export const PERSONAL = /\b(?:e ?mail|phone|mobile|password|passcode|pass ?phrase|user ?name|nick ?name|surname|initials|address|street|city|zip|post(?:al)? ?code|card|cvv|cvc|expiry|ssn|birth(?:day|date)?|message|chat|comments?|reply|review|feedback|caption|say (?:something|hi|hello)|talk to|everyone|whats on your mind|example com|note to|promo|coupon|gift|code)\b/i;
/** Of those, words a game asks about as well: "Guess the city", "Street name", "Guess the card". */
const EITHER = /\b(?:street|city|card|code|gift)\b/g;
const THEIRS = /\b(?:your|my|billing|shipping|home|card (?:number|holder|no)|gift card|(?:access|discount|referral|invite|verification|security|login|zip|post|postal) code)\b/;
/** "1A: City in France", "12 Across", "Guess the city": a clue, or what's to be guessed. */
const CLUE = /^(?:\d{1,3} ?(?:a|d|across|down)\b|(?:across|down) \d{1,3}\b|guess\b|clue\b)/;
/** "Country name" is a guess; "player name", and "name" alone, are whose. */
const NAME_OF = /\b(?:country|capital|city|place|street|song|track|movie|film|show|series|animal|pokemon|artist|band|album|book|brand|flag|planet|element)s? name\b/g;
/**
 * Whether a box is one of those, by all it's called: its label, hint, name and id, each by itself.
 * @param {boolean} [inGame]  it's on the page of the game being played, where "Enter a city" is a guess
 */
export const personalBox = (names, inGame = false) => [names].flat().some((name) => {
  const called = plain(name);
  if (/\bname\b/.test(called.replace(NAME_OF, '')) || /^(?:username|nickname|firstname|lastname|fullname|playername|handle|tel|url|website)$/.test(called)) return true;
  if (!inGame || THEIRS.test(called)) return PERSONAL.test(called);
  const rest = called.replace(CLUE, '').trim();
  return PERSONAL.test(rest !== called || !/^\p{L}+$/u.test(called) ? rest.replace(EITHER, '') : called);
});

/** A price, however it's written: "$4.99", "12,99 €", "USD 20", "120 kr". (content/agent-page.js has the same: a page's script can't import.) */
export const PRICED = /\p{Sc}\s?\d|\d\s?\p{Sc}|\b\d+(?:[.,]\d\d)?\s?(?:usd|eur|gbp|chf|sek|nok|dkk|pln|cad|aud|nzd|inr|jpy|brl|mxn|zar|kr|zł|dollars?|euros?|pounds?|credits?|tokens?|coins?|gems?)(?![\p{L}\p{N}])|\b(?:usd|eur|gbp|chf|sek|nok|dkk|pln|cad|aud|nzd|inr|jpy|brl|mxn|zar|kr|rs)\.?\s?\d/iu;
/** Words on a page of work that's marked, a game's own score apart ("(5 points)" is a question's; "120 points" a player's). */
export const MARKED_HERE = /\b(?:graded|(?:your|final) grade|assignments?|exams?|midterm|homework|coursework|worksheet|instructor|extra credit|due:? (?:date|by|on|today|tomorrow|(?:mon|tue|wed|thu|fri|sat|sun)\w*|(?:jan|feb|mar|apr|may|june?|july?|aug|sep|oct|nov|dec)[a-z]*\.? \d{1,2}|\d{1,2}[/.]\d{1,2})|grade: ?\d+|attempts? allowed|points possible|total points|worth \d+ points?|\d+ pts|quiz\b.{0,80}\b(?:points|due|attempts?))\b|\(\d+ points?\)/i;
/** What's asked beside a button that would show others how the game went: "Submit your score to the leaderboard?" */
export const SHOWS_OFF = /\b(?:submit|post|share|save|publish|send|add|upload)\b.{0,30}\b(?:scores?|(?<!york )times?|results?|stats|leader ?boards?|rankings?|facebook|twitter)\b/i;
/** Words that stand where something's paid for. */
export const PAYING = /\b(?:order (?:total|summary|details)|(?:sub)?total (?:due|to pay)|amount due|entry fee|check ?out|place (?:your |my )?order|pay now|payment|purchase|card number|billing)\b/i;

/**
 * Whether pressing this is a move in the game, by all that's known of it.
 * @param {object} control
 * @param {string} control.name  the button's; for Enter in a box, its form's button's, or '' where it has none
 * @param {boolean} [control.enter]  Enter pressed, rather than the button
 * @param {boolean} [control.typing]  letters typed into a box, which hand nothing in by themselves
 * @param {string} [control.box]  the name of the box typed in
 * @param {string} [control.text]  what's typed, or stands in the box
 * @param {boolean} [control.personal]  a box for something of the user's own, or for writing to others, goes with it
 * @param {boolean} [control.money]  a price stands beside it
 * @param {boolean} [control.dialog]  it's in a dialog
 * @param {boolean} [control.row]  it's in a row of a list, with other words: what a Delete there takes away is that
 * @param {boolean} [control.elsewhere]  it leads to another site, or an account's, a shop's or a sign-in's page
 */
export function gameMove({ name = '', enter = false, typing = false, box = '', text = '', personal = false, money = false, dialog = false, row = false, elsewhere = false } = {}) {
  if (personal || money || elsewhere || personalBox(box, true)) return false;
  // A guess is short. A paragraph, an address or a link is something else.
  if (String(text).length > 60 || plain(text).split(' ').length > 6 || /@|https?:|www\./i.test(String(text))) return false;
  if (typing) return true;
  const called = plain(name);
  if (enter && !called) return true;
  // "OK" and "Done" are to whatever was asked, a saved game thrown away for all he knows: never a move. Nor is a dialog's "Next".
  return dialog ? MOVES.test(called) && !/^(?:go|next)$/.test(called) : MOVES.test(called) || (!row && RUBS.test(called));
}

/** The name a site's registered under: "bbc" of news.bbc.co.uk. */
export function registeredName(host) {
  const labels = String(host || '').toLowerCase().split('.').filter(Boolean);
  const name = labels.at(-2) || '';
  return labels.length > 2 && /^(?:co|com|org|net|ac|gov|edu|ne|or)$/.test(name) ? labels.at(-3) : name;
}
/** Short names, and long ones, that sites are asked for by. */
const SHORT = { nyt: 'nytimes', wapo: 'washingtonpost', fb: 'facebook', insta: 'instagram', yt: 'youtube', 'wall street journal': 'wsj', 'financial times': 'ft', twitter: 'x', 'open x': 'x', 'go to x': 'x' };
/** Words that are no part of a site's name when they stand before one: "my Chase", "send PayPal", "check Amazon". */
const NO_NAME = /^(?:my|your|our|his|her|their|this|that|these|those|its|it|a|an|for|and|you|can|get|got|open|please|with|from|then|what|whats|show|find|check|send|sign|log|into|onto|read|book|buy|every|all|any|use|using|visit|browse|search|look|tell|see|pay|play|solve|make|let|via|also|now|today|todays)$/;
/** Words too common to name a site between them: "the page", "new email". */
const COMMON = /^(?:the|new|old|page|site|website|web|email|mail|account|home|link|tab|app|online|news|login|bank|order|orders|one|first|next|last)$/;
/**
 * Whether the user's words name the site registered as `name`. 2026-12-25: asked for the New York Times Connections, he
 * asked whether he might open nytimes.com.
 * @returns {'said'|'joined'|'spoken'|'loose'|''}  'said': the name itself, or with an 's. 'joined': words of theirs run together ("the
 *   verge"). 'spoken': by its first letters and the rest whole ("the New York Times"), or a short name for it. 'loose':
 *   run together from a small word on ("my fitness pal", but "my Chase" too), or two letters. The last three are a guess
 *   at what was meant, so an address that carries something is asked about all the same, and Chrome, where a page's own
 *   words may have put the address there, takes no loose one (its callers).
 */
export function namesSite(name, words) {
  const wanted = String(name || '').toLowerCase();
  if (!wanted) return '';
  // "Target's website", "McDonald's": without the 's, and with it.
  const texts = [...new Set([String(words ?? '').replace(/['’‘`´]s\b/gi, ' '), words].map(plain))];
  let loose = '';
  for (const text of texts) {
    const said = text.split(' ').filter(Boolean);
    if (wanted.length > 2 && said.includes(wanted)) return 'said';
    if (Object.entries(SHORT).some(([short, site]) => site === wanted && ` ${text} `.includes(` ${short} `))) return 'spoken';
    if (wanted.length < 3) { if (wanted.length === 2 && said.includes(wanted)) loose = 'loose'; continue; }
    for (let at = 0; at < said.length; at++) {
      for (let to = at + 2; to <= Math.min(said.length, at + 4); to++) {
        const run = said.slice(at, to);
        if (run.join('') !== wanted || run.every((word) => COMMON.test(word) || NO_NAME.test(word))) continue;
        if (!NO_NAME.test(run[0])) return 'joined';
        loose = 'loose';
      }
      // Two first letters or three, together, and then a whole word: "n", "y", "times". One alone fits too much ("send PayPal" is no spaypal.com).
      for (const many of [2, 3]) {
        const run = said.slice(at, at + many + 1);
        const whole = run[many] || '';
        if (whole.length >= 4 && !run.some((word) => word.length < 3 || word === 'the' || NO_NAME.test(word)) && run.slice(0, many).map((word) => word[0]).join('') + whole === wanted) return 'spoken';
      }
    }
  }
  return loose;
}
/** Whether the address itself was said: "go to x.com", "bbc.co.uk". */
export const saysHost = (host, words) => !!host && ` ${plain(words)} `.includes(` ${plain(String(host).replace(/^www\./, ''))} `);

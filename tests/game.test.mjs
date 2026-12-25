/**
 * Games he's asked to play, and the same button pressed again: 2026-12-25, "open up the New York Times connections and
 * solve them" was four guesses and eight questions. What isn't asked about any more, and, as much, what still is.
 * (tests/agent-live.mjs has the same in a real Chrome.)
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { atGame, gameAsked, gameMove, MARKED_HERE, namesSite, PAYING, personalBox, PRICED, registeredName, SHOWS_OFF, wantsAsking } from '../jester-extension/src/common/game.js';
import { createEffects } from '../jester-extension/src/common/paths.js';
import { createAgentHands } from '../jester-extension/src/background/agent-hands.js';
import { classify } from '../desktop/src/main/agent/actions.js';
import { judgePhone } from '../desktop/src/main/agent/phone-loop.js';

const GOAL = 'open up the New York Times connections and solve them.';
const NYT = { url: 'https://www.nytimes.com/games/connections', title: 'Connections: Group words by topic. - The New York Times' };

test('a game is one the user’s words ask to be played', () => {
  for (const said of [GOAL, 'Open nytimes.com in Chrome, go to the Connections puzzle, and solve today’s puzzle.', 'play the medium daily jam', 'do the wordle for me', 'finish the crossword', 'open connections and win', 'keep playing the sudoku', 'try today’s strands', 'I want to do the Connections, open it up and solve it', 'figure out today’s Connections', 'open Connections and get all four groups', 'Open New York Times Connections and submit all four groups', 'open the New York Times crossword and fill it in', 'go to the spelling bee and find all the words', 'finish the puzzle', 'do today’s puzzle for me', 'open the puzzle and finish it', 'do the New York Times mini', 'solve today’s mini']) assert.ok(gameAsked(said), said);
  for (const said of ['open the New York Times', 'play some music', 'solve it', 'do you know what games are on tonight', 'find a game on Steam and buy it', 'send my connections a message', 'finish the quiz game for my chemistry homework', 'complete the crossword assignment', 'play poker games for me', 'solve the captcha puzzle', 'complete my order for the scrabble game', 'solve the crossword puzzle my teacher gave us', 'finish checkout for the chess set', 'do the puzzle worksheet', 'complete the registration form for the chess club', 'complete the chess club sign-up form', 'do the game awards voting', 'finish joining the chess club membership', 'finish my game report on ArbiterSports', 'fill in the game report for Saturday, three one to us', 'help me with submitting my game to the GMTK jam', 'do my NFL game picks for the office pool']) assert.equal(gameAsked(said), null, said);
  for (const said of ['solve the connections and submit the final answers', 'yeah of course, solve the connections', 'I bet you can’t solve the wordle']) assert.ok(gameAsked(said), said);
});

test('a name that’s a game’s and something else’s too is a game only where it’s the thing played', () => {
  const places = [['complete my leave request at Queen’s', 'https://hr.example/leave', 'Queen’s University | Leave request'], ['finish applying to the barista job on Zip Recruiter', 'https://www.ziprecruiter.com/x', 'ZipRecruiter'],
    ['complete my timesheet for the Queens store', 'https://time.example/', 'Queens - Timesheet'], ['finish my lesson on Connections Academy', 'https://learn.example/12', 'Connections Academy | Lesson 12'], ['complete the chess club attendance for today', 'https://club.example/', 'Chess Club - Take attendance']];
  for (const [said, url, title] of places) {
    assert.equal(gameAsked(said), null, said);
    // And were it a game that was asked for, that's no page of it.
    for (const goal of ['play queens', 'play zip', GOAL, 'play chess']) assert.equal(atGame(gameAsked(goal), url, title), false, `${goal}: ${title}`);
  }
  for (const [goal, ...place] of [['play today’s Queens', 'https://www.linkedin.com/games/queens/', 'Queens | LinkedIn'], ['do the Zip on LinkedIn', 'https://www.linkedin.com/games/zip/'], ['solve today’s strands', 'Strands: Uncover words. - The New York Times'], ['do the mini', 'The Mini Crossword - The New York Times'], ['play chess against the computer', 'https://www.chess.com/play/computer', 'Play Chess Online'], ['finish the last two groups in Connections', NYT.url]]) assert.equal(atGame(gameAsked(goal), ...place), true, goal);
});

test('what he’s to say when he’s done, and when it’s to be done, don’t make it work that’s handed in', () => {
  for (const said of ['Solve today’s NYT Connections puzzle and report the result', 'Open the NYT Connections puzzle, solve it by submitting groups of four, and report back the solved groups', 'solve the wordle and report back', 'solve today’s Wordle while I’m in class', 'solve today’s connections before my class starts', 'do the connections while I finish my homework']) assert.ok(gameAsked(said), said);
  for (const said of ['finish the crossword for my class', 'finish the crossword before it’s due in class', 'solve the crossword puzzle, it’s my homework', 'complete the game report', 'play the game and file the report']) assert.equal(gameAsked(said), null, said);
});

test('told to ask, or not to hand anything in, he does as he was told', () => {
  for (const said of ['do the wordle but ask me before you submit', 'solve the connections without submitting', 'solve connections but don’t submit it', 'play the wordle, let me confirm each guess', 'work out the crossword and show me first', 'solve connections, never submit a guess until I say so']) {
    assert.equal(wantsAsking(said), true, said);
    assert.equal(gameAsked(said), null, said);
  }
  for (const said of ['don’t stop asking me before you submit', 'never submit without asking me', 'wait before you submit', 'confirm with me every time']) assert.equal(wantsAsking(said), true, said);
  // The other way about: "don't ask me" was read as "ask me" (the review, 2026-12-25).
  for (const said of [GOAL, 'I want to do the Connections, open it up and solve it', 'solve it. Check each group before submitting', 'solve the connections and don’t ask me before each guess', 'solve it and stop asking me before you submit', 'don’t ask me every time', 'no need to ask me each time', 'you don’t need to ask me before you submit', 'submit it without asking me', 'don’t guess randomly', 'try not to guess wrong', 'don’t stop until you submit all four', 'check your answers before you submit']) assert.equal(wantsAsking(said), false, said);
  assert.equal(gameAsked('solve the connections', 'solve the connections, and ask me before submitting'), null, 'by what was meant, too');
});

test('and what’s in front has to look like it: “connections” are people too', () => {
  const game = gameAsked(GOAL);
  assert.equal(atGame(game, NYT.url, NYT.title), true);
  assert.equal(atGame(game, NYT.title), true, 'a window’s title alone');
  assert.equal(atGame(game, 'https://www.linkedin.com/mynetwork/invite-connect/connections/', 'Connections | LinkedIn'), false);
  assert.equal(atGame(game, 'https://www.nytimes.com/subscription', 'Subscribe - The New York Times'), false);
  assert.equal(atGame(gameAsked('play the wordle'), 'https://example.com/wordle', ''), true);
  for (const [url, title, goal] of [['https://canvas.instructure.com/courses/1/quizzes/2/take', 'Vocabulary Crossword Puzzle: Unit 3', 'solve the crossword puzzle'], ['https://mail.google.com/mail/u/0/', 'Today’s Connections from NYT Games - me - Gmail', GOAL], ['https://docs.google.com/forms/d/e/x/viewform', 'Unit 3 Vocabulary Crossword', 'solve the crossword puzzle'], ['https://chess.example/', 'Chess Club registration', 'play chess'], ['https://learn.example/x', 'BIO101: Week 3 Crossword', 'solve the week 3 crossword'], ['https://arcade.example/games/solitaire', 'Solitaire | Cash Games', 'play solitaire'], ['https://itch.example/', 'Submit to GMTK Game Jam 2026', 'play a game'], ['https://toys.example/checkout', 'Review order: Scrabble board game - Toy Shop', 'play scrabble']]) assert.equal(atGame(gameAsked(goal), url, title), false, title);
  assert.equal(atGame(gameAsked('play a game'), 'https://luckyslots.example/games', 'Casino games'), false);
});

test('a move is one of a few names, with nothing of the user’s beside it', () => {
  for (const name of ['Submit', 'Enter', ' How am I doing? ', 'Check puzzle', 'Check grid', 'Guess', 'Submit guess', 'Check my answer', 'Next', 'Delete', 'delete letter', 'Undo', 'Backspace']) assert.equal(gameMove({ name }), true, name);
  for (const name of ['Share', 'Share Your Results', 'Send', 'Post', 'Subscribe', 'Buy hint', 'OK', 'Done', 'Submit score to leaderboard', 'Sign up', 'Log in', 'Confirm purchase', 'Delete account', 'Delete game', 'Resign', 'Submit review', 'Allow', '']) assert.equal(gameMove({ name }), false, name);
  assert.equal(gameMove({ name: 'Submit', personal: true }), false);
  assert.equal(gameMove({ name: 'Submit', money: true }), false);
  assert.equal(gameMove({ name: 'Submit', elsewhere: true }), false);
  assert.equal(gameMove({ name: 'Delete', dialog: true }), false, 'a saved game, for all he knows');
  assert.equal(gameMove({ typing: true, box: 'Your guess', text: 'CRANE' }), true);
  assert.equal(gameMove({ enter: true, text: 'CRANE' }), true);
  for (const box of ['Email address', 'Nickname', 'Say something', 'name', 'Chat', 'Promo code']) assert.equal(gameMove({ typing: true, box, text: 'CRANE' }), false, box);
  assert.equal(gameMove({ typing: true, box: 'Country name', text: 'France' }), true);
  for (const box of ['Guess the city', 'Enter a city', 'Street name', '1A: City in France', 'Guess the card', 'Song name']) assert.equal(personalBox(box, true), false, box);
  for (const box of ['City', 'Your city', 'Player name', 'player Name', 'Initials', 'you@example.com', 'Type here to talk to everyone', 'Card number', 'Promo code', 'Email']) assert.equal(personalBox(box, true), true, box);
  for (const price of ['$4.99', '12,99 €', '120 kr', 'USD 20', '20 zł', '₩ 5000', '500 coins']) assert.ok(PRICED.test(price), price);
  for (const plain of ['Mistakes remaining: 4', 'R1C2', '3 of 5', '12 Across']) assert.ok(!PRICED.test(plain), plain);
  assert.equal(gameMove({ name: 'Delete', row: true }), false, 'a list’s');
  assert.equal(gameMove({ typing: true, box: 'Guess', text: 'sam@work.com' }), false);
  assert.equal(gameMove({ typing: true, box: 'Guess', text: 'a long line of words that nobody would ever guess with in any game at all' }), false);
});

test('a site is named as it’s spoken', () => {
  for (const [name, said] of [['nytimes', GOAL], ['nytimes', 'do the NYT connections'], ['theverge', 'open the verge'], ['latimes', 'read the Los Angeles Times'], ['wsj', 'open the Wall Street Journal'], ['washingtonpost', 'read the Washington Post'], ['bestbuy', 'go to Best Buy'], ['espn', 'ESPN scores']]) assert.ok(namesSite(name, said), said);
  for (const [name, said] of [['tnytimes', GOAL], ['collector', 'open the page'], ['nyt1mes', GOAL], ['totes', 'the open times'], ['evil', GOAL],
    // One first letter and a brand is anyone's address, and so are small words run together (the review, 2026-12-25).
    ['ichase', 'sign into Chase and check my balance'], ['spaypal', 'send PayPal money'], ['camazon', 'check Amazon orders'], ['cgmail', 'check Gmail for new mail'], ['myemail', 'check my email'], ['thispage', 'summarize this page'], ['com', 'open the page']]) assert.equal(namesSite(name, said), '', name);
  assert.equal(namesSite('mychase', 'open my Chase account'), 'loose', 'Chrome takes none of these, and the Mac only at an address that carries nothing');
  assert.equal(registeredName('evil.com.au'), 'evil');
  assert.equal(registeredName('news.bbc.co.uk'), 'bbc');
  const opens = (url, goal) => classify({ action: 'open_url', url }, { goal }).category;
  for (const [url, goal] of [['https://x.com/', 'go to x.com'], ['https://hp.com/', 'open hp.com'], ['https://www.bbc.co.uk/', 'open bbc.co.uk'], ['https://www.bbc.co.uk/news', 'open the BBC'], ['https://www.nytimes.com/games/connections', GOAL],
    ['https://www.target.com/s?searchTerm=lamp', 'open Target’s website and find a desk lamp'], ['https://www.bbc.com/', 'open the BBC’s home page'], ['https://www.allrecipes.com/', 'open all recipes'], ['https://www.opentable.com/', 'go to open table'], ['https://www.myfitnesspal.com/', 'open my fitness pal'], ['https://support.hp.com/', 'go to HP support']]) assert.equal(opens(url, goal), 'browse', url);
  for (const [url, goal] of [['https://evil.com.au/x?d=1', 'open nytimes.com and read the headlines'], ['https://nytimes.example/p?d=secret', GOAL], ['https://mychase.xyz/?d=1', 'open my Chase account']]) assert.equal(opens(url, goal), 'sensitive', url);
});

// --- Chrome ------------------------------------------------------------------------------------------------------
const NOTHING_NEAR = { boxes: [], writes: false, money: false, dialog: false, submit: 'Submit', picks: [] };
/** The hands over a page that says `about` of whatever is pressed. */
function chromeHands({ about = {}, near = {}, goal = GOAL, tab = NYT, boundary = 'entertainment', approve = true, answer = null, keeps = [] } = {}) {
  const asked = [];
  const pressed = [];
  const state = { about, near: { ...NOTHING_NEAR, ...near }, tab: { ...tab } };
  const page = {
    point: ({ ref }) => ({ ok: true, x: 10, y: 20, name: state.about.name || 'Submit', role: 'button', ref }),
    about: ({ where }) => ({ ok: true, category: 'sensitive', label: 'Submit', name: 'Submit', role: 'button', ref: where?.ref || 'ref_1', agentId: 'p1.a', chooser: false, field: false, url: state.tab.url,
      draft: { text: '', to: '', row: '', submit: 'Submit', path: new URL(state.tab.url).pathname }, ...state.about, near: state.near }),
    view: () => ({ ok: true, width: 1000, height: 700, scrollX: 0, scrollY: 0, docWidth: 1000, docHeight: 700, dpr: 1, visible: true, url: state.tab.url, masks: [] }),
    layer: () => ({ ok: true }), stand: () => ({ ok: true, same: true, page: '', control: 'there' }), setValue: () => ({ ok: true, detail: 'Set.' })
  };
  const hands = createAgentHands({
    chrome: { tabs: { get: async () => ({ id: 7, status: 'complete', ...state.tab }), query: async () => [{ id: 7 }], sendMessage: async (_id, message) => page[message.op]?.(message) ?? { ok: false } }, scripting: { executeScript: async () => [] } },
    realInput: { ensure: async () => true, click: async () => { pressed.push('click'); }, hover: async () => {}, type: async (_id, text) => { pressed.push(text); }, combo: async (_id, combo) => { pressed.push(combo); }, wheel: async () => {}, drag: async () => {}, capture: async () => '' },
    pageScripts: ['content.js'], boundary: async () => boundary, approve: async (_run, label, keep) => { asked.push(label); keeps.push(keep); return approve; },
    question: async (_run, question) => { asked.push(question); return answer; }, execute: async () => ({ ok: true }), observe: async () => ({ ok: false }), pageAccess: async () => '', cover: async (data) => data, seen: () => undefined, mac: true, known: () => true, lateMs: 0 });
  const run = { tabId: 7, goal, signal: new AbortController().signal, ways: [], chose: [], effects: createEffects(), went: async () => ({ state: 'unknown', why: '', button: '' }) };
  const click = () => hands.act(run, 'click', { ref: 'ref_1', button: 'left', clicks: 1 });
  return { hands, run, asked, pressed, state, click };
}

test('four guesses at Connections: four presses of Submit, and no question', async () => {
  const c = chromeHands();
  for (const picks of [['BASS', 'PIKE', 'CARP', 'PERCH'], ['RED', 'BLUE', 'GREEN', 'PINK'], ['RED', 'BLUE', 'GREEN', 'OAK'], ['ONE', 'TWO', 'SIX', 'TEN']]) {
    c.state.near.picks = picks;
    assert.equal((await c.click()).ok, true);
  }
  assert.deepEqual(c.asked, []);
  assert.equal(c.pressed.length, 4);
  assert.deepEqual(c.run.effects.list(), [], 'and none is down as something sent');
  // The same guess again, and a game with no picks to tell its guesses apart (Wordle's Enter): his moves all the same.
  c.state.near.picks = [];
  await c.click();
  await c.click();
  assert.deepEqual(c.asked, []);
});

test('Wordle by keyboard: the page has the keys, and the words at its top aren’t a button’s', async () => {
  const c = chromeHands({ goal: 'play today’s Wordle for me', tab: { url: 'https://www.nytimes.com/games/wordle/index.html', title: 'Wordle — The New York Times' },
    about: { role: 'page', name: 'Subscribe Log in q w e r t y', label: 'Subscribe Log in q w e r t y', url: undefined, draft: { text: '', to: '', row: '', submit: '', path: '/' } }, near: { submit: '' } });
  for (const text of ['crane\n', 'moist\n', 'pilot\n']) assert.equal((await c.hands.act(c.run, 'type', { text })).ok, true);
  assert.equal((await c.hands.act(c.run, 'key', { keys: 'c r a n e Enter', repeat: 1 })).ok, true);
  assert.deepEqual(c.asked, []);
  // On a page that's no game, or in a dialog of one, it's asked about; so is a tile whose form's button is no move's.
  c.state.near.dialog = true;
  await c.hands.act(c.run, 'key', { keys: 'Enter', repeat: 1 });
  assert.equal(c.asked.length, 1);
  const tile = chromeHands({ about: { role: 'checkbox', name: 'BASS', label: 'BASS' } });
  await tile.hands.act(tile.run, 'key', { keys: 'Enter', repeat: 1 });
  assert.deepEqual(tile.asked, []);
  const other = chromeHands({ about: { role: 'checkbox', name: 'BASS', label: 'BASS' }, near: { submit: 'Subscribe' } });
  await other.hands.act(other.run, 'key', { keys: 'Enter', repeat: 1 });
  assert.equal(other.asked.length, 1);
});

test('what isn’t a move is asked about, on the game’s own page', async () => {
  const cases = {
    'Share Your Results': { about: { name: 'Share Your Results', label: 'Share Your Results' } },
    'an email box in the form': { near: { boxes: [['Email address', 'email']], writes: true } },
    'a nickname for the leaderboard': { near: { boxes: [['Nickname']] } },
    'a price in the form': { near: { money: true } },
    'a form that goes to another site': { about: { url: 'https://tracker.example/submit' } },
    'a form that goes to the account’s page': { about: { url: 'https://www.nytimes.com/account/login' } },
    'a link out of the web': { about: { external: 'mailto' } },
    'Subscribe': { about: { name: 'Subscribe', label: 'Subscribe' } },
    'the user’s own account page': { tab: { url: 'https://www.nytimes.com/games/settings/account', title: 'Games' } },
    'work that’s marked': { near: { marked: true } },
    'something joined or agreed to': { near: { signs: true } },
    'a Delete in a list of puzzles': { about: { name: 'Delete', label: 'Delete' }, near: { row: true } },
    'a Delete, when they asked for one deleted': { goal: 'finish my new crossword and delete the old one', tab: { url: 'https://p.example/crosswords/mine', title: 'My crosswords' }, about: { name: 'Delete', label: 'Delete' } },
    'a button that says nothing of itself': { near: { unsure: true } },
    'Delete, in a dialog': { about: { name: 'Delete', label: 'Delete' }, near: { dialog: true } }
  };
  for (const [name, options] of Object.entries(cases)) {
    const c = chromeHands({ ...options, approve: false });
    assert.equal((await c.click()).refused, true, name);
    assert.equal(c.asked.length, 1, name);
    assert.deepEqual(c.pressed, [], name);
  }
});

test('nor on a page that’s no game, nor when they weren’t asking for one, nor when they want to be asked', async () => {
  for (const options of [
    { tab: { url: 'https://www.linkedin.com/mynetwork/connections', title: 'Connections | LinkedIn' } },
    { goal: 'open the New York Times' },
    { goal: 'solve the connections but ask me before you submit' },
    { boundary: 'ask' }
  ]) {
    const c = chromeHands({ ...options, approve: false });
    assert.equal((await c.click()).refused, true, JSON.stringify(options));
    assert.equal(c.asked.length, 1);
  }
});

test('asked before every action, nothing’s offered to be kept, nor let by for having been', async () => {
  const kept = [];
  for (const boundary of ['ask', 'entertainment']) {
    const c = chromeHands({ ...QUIZ, boundary, about: { field: true, name: 'Notes', label: 'Notes' }, near: { boxes: [['Notes']] }, keeps: kept });
    await c.hands.act(c.run, 'type', { text: 'hello' });
  }
  assert.deepEqual(kept.map((keep) => keep?.text || null), [null, 'Type in “Notes” on school.example']);
});

test('asked before every action, a guess is asked about as one, and never as a repeat', async () => {
  const c = chromeHands({ boundary: 'ask' });
  await c.click();
  await c.click();
  assert.deepEqual(c.asked, ['Click “Submit”', 'Click “Submit”']);
});

test('a word typed and entered in a game’s own box isn’t asked about; a chat’s is', async () => {
  const guess = chromeHands({ goal: 'play the worldle', tab: { url: 'https://worldle.example/', title: 'Worldle' }, about: { field: true, name: 'Country name', label: 'Country name' }, near: { boxes: [['Country name']], submit: 'Guess' } });
  assert.equal((await guess.hands.act(guess.run, 'type', { text: 'France' })).ok, true);
  assert.equal((await guess.hands.act(guess.run, 'key', { keys: 'Enter', repeat: 1 })).ok, true);
  assert.equal((await guess.hands.act(guess.run, 'type', { text: 'Spain\n' })).ok, true);
  assert.deepEqual(guess.asked, []);
  const chat = chromeHands({ goal: 'play the worldle', tab: { url: 'https://worldle.example/', title: 'Worldle' }, about: { field: true, name: 'Say something', label: 'Say something' }, near: { boxes: [['Say something']], submit: 'Submit' }, approve: false });
  await chat.hands.act(chat.run, 'type', { text: 'hello all' });
  await chat.hands.act(chat.run, 'key', { keys: 'Enter', repeat: 1 });
  assert.equal(chat.asked.length, 2);
  assert.deepEqual(chat.pressed, []);
});

const QUIZ = { goal: 'answer the practice questions', tab: { url: 'https://school.example/practice', title: 'Practice' } };
test('elsewhere, one yes covers the same button for other answers, says so, and never the same answer twice', async () => {
  const c = chromeHands({ ...QUIZ, answer: 'Don’t do it again' });
  c.state.near.picks = ['Paris'];
  await c.click();
  c.state.near.picks = ['Rome'];
  await c.click();
  c.state.near.picks = ['Rome', 'Milan'];
  await c.click();
  assert.deepEqual(c.asked, ['Click “Submit”, now and for your other answers on this page']);
  assert.equal(c.pressed.length, 3);
  c.run.looked = true;
  c.state.near.picks = ['Paris'];
  await c.click();
  assert.equal(c.asked.length, 2, 'handed in before, and not known to have gone: asked');
});

test('told it’s to be done again, he isn’t to ask once more whether he may', async () => {
  const c = chromeHands({ ...QUIZ, answer: 'It didn’t, so do it again' });
  await c.click();
  c.run.looked = true;
  await c.click();
  assert.equal(c.pressed.length, 2);
  assert.equal(c.asked.length, 2, 'the first, and whether it went through: no third');
});

test('that yes covers nothing written, bought, sent to someone, on another page or refused', async () => {
  const twice = async (options, change = () => undefined) => {
    const c = chromeHands({ ...QUIZ, ...options });
    c.state.near.picks = ['Paris'];
    await c.click();
    c.state.near.picks = ['Rome'];
    change(c);
    await c.click();
    return c;
  };
  for (const [name, options] of Object.entries({
    'a comment beside it': { near: { boxes: [['Comments']], writes: true } }, 'a price': { near: { money: true } },
    'Buy': { about: { name: 'Buy now', label: 'Buy now' } }, 'Send': { about: { name: 'Send', label: 'Send' } }, 'Invite': { about: { name: 'Invite', label: 'Invite' } },
    'another site': { about: { url: 'https://other.example/in' } }, 'told to ask': { goal: 'answer the practice questions, and ask me before each one' }
  })) {
    const { asked, pressed } = await twice(options);
    assert.ok(pressed.length <= asked.length, `${name}: pressed with no question of its own`);
    assert.ok(!/other answers/.test(asked[0]), name);
  }
  assert.equal((await twice({}, (c) => { c.state.tab.url = 'https://school.example/final'; })).asked.length, 2, 'another page');
  const refused = chromeHands({ ...QUIZ, approve: false });
  refused.state.near.picks = ['Paris'];
  await refused.click();
  assert.equal(refused.run.leave, undefined);
});

test('a game in another site’s frame is asked about once; anyone else’s frame each time', async () => {
  const frame = { category: 'sensitive', role: 'iframe', name: 'Sudoku', label: 'something inside an embedded frame from puzzles.example', near: undefined, draft: undefined };
  const c = chromeHands({ goal: 'play the sudoku', tab: { url: 'https://paper.example/games/sudoku', title: 'Sudoku' }, about: { ...frame, frame: 'puzzles.example' } });
  await c.click();
  await c.click();
  assert.deepEqual(c.asked, ['Click “Sudoku”, and go on playing there']);
  c.state.about = { ...frame, frame: 'ads.example' };
  await c.click();
  assert.equal(c.asked.length, 2);
  c.state.about = { ...frame, frame: undefined };
  await c.click();
  await c.click();
  assert.equal(c.asked.length, 4, 'a payment’s or a sign-in’s, which the page doesn’t name');
});

// --- The Mac -----------------------------------------------------------------------------------------------------
const safari = (elements, title = NYT.title) => ({ app: { name: 'Safari' }, window: { id: 1, title }, elements: [{ id: 90, role: 'textfield', label: 'Smart Search Field', value: 'nytimes.com' }, ...elements] });
const kind = (action, screen, goal = GOAL) => classify(action, { screen, goal, platform: 'darwin' }).category;

test('the same on the Mac: Submit, Enter and Backspace in the game go unasked', () => {
  const board = safari([{ id: 1, role: 'checkbox', label: 'BASS' }, { id: 2, role: 'button', label: 'Submit' }, { id: 3, role: 'button', label: 'Share Your Results' }]);
  assert.equal(kind({ action: 'click', id: 2 }, board), 'browse');
  assert.equal(kind({ action: 'click', id: 2 }, board, 'open the New York Times'), 'sensitive');
  assert.equal(kind({ action: 'click', id: 2 }, board, 'solve the connections but don’t submit'), 'sensitive');
  assert.equal(kind({ action: 'click', id: 2 }, { ...board, window: { id: 1, title: 'Your subscription' } }), 'sensitive');
  const wordle = safari([{ id: 1, role: 'button', label: 'delete' }, { id: 2, role: 'button', label: 'enter' }], 'Wordle — The New York Times');
  assert.equal(kind({ action: 'press', keys: 'backspace' }, wordle, 'play the wordle'), 'browse');
  assert.equal(kind({ action: 'click', id: 1 }, wordle, 'play the wordle'), 'browse');
  assert.equal(kind({ action: 'press', keys: 'cmd+backspace' }, wordle, 'play the wordle'), 'sensitive');
  const guess = safari([{ id: 1, role: 'textfield', label: 'Country name', focused: true }, { id: 2, role: 'button', label: 'Submit' }], 'Worldle');
  assert.equal(kind({ action: 'type', id: 1, text: 'France', enter: true }, guess, 'play the worldle'), 'browse');
});

test('a page’s script tells a price and a payment as the rest do', () => {
  const page = fs.readFileSync(new URL('../jester-extension/src/content/agent-page.js', import.meta.url), 'utf8');
  assert.ok(page.includes(`const PRICED = ${PRICED};`));
  assert.ok(page.includes(`const PAYING = ${PAYING};`));
  assert.ok(page.includes(`const MARKED_HERE = ${MARKED_HERE};`));
  assert.ok(page.includes(`const SHOWS_OFF = ${SHOWS_OFF};`));
});

test('and what isn’t a move there is asked about', () => {
  const with_ = (more, label = 'Submit') => safari([{ id: 2, role: 'button', label }, ...more]);
  assert.equal(kind({ action: 'click', id: 2 }, with_([{ id: 3, role: 'textfield', label: 'Email address' }])), 'sensitive');
  assert.equal(kind({ action: 'click', id: 2 }, with_([{ id: 3, role: 'text', label: 'Only $4.99 a month' }])), 'sensitive');
  assert.equal(kind({ action: 'click', id: 2 }, with_([], 'Delete account')), 'sensitive');
  assert.equal(kind({ action: 'click', id: 2 }, with_([], 'Post')), 'sensitive');
  const mail = { app: { name: 'Mail' }, window: { id: 1, title: 'Connections: a game' }, elements: [{ id: 2, role: 'button', label: 'Submit' }] };
  assert.equal(kind({ action: 'click', id: 2 }, mail), 'sensitive');
  // (The review, 2026-12-25.) A puzzle bought, one's file, and its email deleted.
  assert.equal(kind({ action: 'click', id: 2 }, safari([{ id: 3, role: 'text', label: 'Order total $48.00' }, ...Array.from({ length: 8 }, (_, n) => ({ id: 10 + n, role: 'text', label: 'Line' })), { id: 2, role: 'button', label: 'Submit' }], 'Scrabble board game'), 'play scrabble'), 'sensitive');
  assert.equal(kind({ action: 'click', id: 2 }, safari([{ id: 2, role: 'button', label: 'Delete' }], 'My puzzles'), 'solve the crossword puzzle'), 'sensitive');
  assert.equal(kind({ action: 'click', id: 2 }, { app: { name: 'Finder' }, window: { id: 1, title: 'Games' }, elements: [{ id: 2, role: 'button', label: 'Delete' }, { id: 3, role: 'button', label: 'Submit' }] }, 'finish the crossword in my games folder'), 'sensitive');
  // Marked work, by its address or its words; and another tab's checkout is nothing to this one.
  const crossword = (more, address = 'games.example') => ({ ...safari([{ id: 2, role: 'button', label: 'Submit' }, ...more], 'Unit 3 Vocabulary Crossword'), elements: [{ id: 90, role: 'textfield', label: 'Smart Search Field', value: address }, { id: 2, role: 'button', label: 'Submit' }, ...more] });
  assert.equal(kind({ action: 'click', id: 2 }, crossword([]), 'solve the crossword puzzle'), 'browse');
  assert.equal(kind({ action: 'click', id: 2 }, crossword([], 'canvas.school.example/courses/12/quizzes/4/take'), 'solve the crossword puzzle'), 'sensitive');
  for (const label of ['Graded quiz, 20 points, due Friday. 1 attempt allowed.', '1 Across: a small house (2 points)', 'Total points 20', 'Due: Friday, 9 January', 'Due Jan 12 at 11:59pm', 'Grade: 0 / 10', 'Attempts allowed: 1', 'Worth 10 points']) assert.equal(kind({ action: 'click', id: 2 }, crossword([{ id: 5, role: 'text', label }]), 'solve the crossword puzzle'), 'sensitive', label);
  // A popup over the finished puzzle: shown to everyone, or a saved game gone.
  const popup = (label, yes) => safari([{ id: 1, role: 'text', label }, { id: 2, role: 'button', label: yes }, { id: 3, role: 'button', label: 'No thanks' }], 'Sudoku');
  assert.equal(kind({ action: 'click', id: 2 }, popup('Submit your score to the global leaderboard?', 'Submit'), 'solve the sudoku'), 'sensitive');
  assert.equal(kind({ action: 'click', id: 2 }, popup('Delete all your saved games and statistics?', 'OK'), 'solve the sudoku'), 'sensitive');
  assert.equal(kind({ action: 'click', id: 2 }, safari([{ id: 2, role: 'button', label: 'Submit' }, { id: 7, role: 'tab', label: 'Billing | Console' }])), 'browse');
  const finder = { app: { name: 'Finder' }, window: { id: 1, title: 'Games' }, elements: [{ id: 2, role: 'row', label: 'Chess.app', selected: true }] };
  assert.equal(kind({ action: 'press', keys: 'backspace' }, finder, 'play chess'), 'sensitive');
  assert.equal(kind({ action: 'click', id: 2 }, { ...finder, elements: [{ id: 2, role: 'menuitem', label: 'Delete' }] }, 'play chess'), 'sensitive');
});

// --- The iPhone --------------------------------------------------------------------------------------------------
test('and on the iPhone, in the game’s own app', () => {
  const screen = (name, elements) => ({ app: 'com.nytimes.crossword', name, width: 390, height: 800, keyboard: false, elements: elements.map((one, index) => ({ n: index + 1, kind: 'Button', label: '', value: '', id: '', x: 0, y: 0, w: 10, h: 10, ...one })) });
  const tap = (view, goal = 'solve the connections on my phone') => judgePhone({ do: 'tap', n: 1 }, view, { target: view.elements[0], goal }).category;
  assert.equal(tap(screen('NYT Games', [{ label: 'Submit' }])), 'browse');
  assert.equal(tap(screen('NYT Games', [{ label: 'Submit' }]), 'open the NYT Games app'), 'sensitive');
  assert.equal(tap(screen('NYT Games', [{ label: 'Submit' }, { kind: 'TextField', label: 'Email', input: true }])), 'sensitive');
  assert.equal(tap(screen('NYT Games', [{ label: 'Subscribe' }])), 'sensitive');
  assert.equal(tap(screen('Messages', [{ label: 'Submit' }])), 'sensitive');
  const guess = screen('Worldle', [{ label: 'Submit' }, { kind: 'TextField', label: 'Country', input: true }]);
  assert.equal(judgePhone({ do: 'enter' }, guess, { field: guess.elements[1], typed: 'France', goal: 'play the worldle' }).category, 'browse');
  assert.equal(judgePhone({ do: 'enter' }, guess, { field: guess.elements[1], typed: 'France', goal: 'open worldle' }).category, 'sensitive');
});

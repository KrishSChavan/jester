/**
 * The phone redesign's server side (2026-12-07): what his reply's cards carry (search results with their pictures,
 * what he did, the weather, a question to answer with a tap), the live "Searching the web" while a tool works, the
 * phone's pills for timers and reminders, and the orb tapped to talk with no name.
 */
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pictureAddress, sourcesOf } from '../desktop/src/main/research-sources.js';
import { iconOf, siteOf, createWebSearch, ANTHROPIC_MESSAGES, BRAVE } from '../desktop/src/main/web-search.js';
import { cardOf, cardsOf, checkedChat, createChatArchive, MOST_CARDS } from '../desktop/src/main/chat-archive.js';
import { createConversationLog } from '../desktop/src/main/conversation-log.js';
import { askingOptions, askingQuestion, showsWork, toolCard, toolItem, weatherAsked, workLabel } from '../desktop/src/main/work-cards.js';
import { weatherCard, weatherDayOf } from '../desktop/src/main/weather.js';
import { createTasks } from '../desktop/src/main/tasks.js';
import { createRemoteHands } from '../desktop/src/main/remote-hands.js';
import { createResearchPresentation } from '../desktop/src/main/research-presentation.js';
import { createConversation } from '../desktop/src/main/conversation.js';

const dirs = [];
after(() => { for (const dir of dirs) fs.rmSync(dir, { recursive: true, force: true }); });
function scratch() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jester-phone-server-'));
  dirs.push(dir);
  return dir;
}
const tick = () => new Promise((resolve) => setImmediate(resolve));
const AT = '2026-12-07T15:00:00.000Z';

// --- 1. Search sources: snippet, picture, icon, site ---

test('a source keeps its snippet, picture, icon and site for the card: https only, plain text, cut short', () => {
  const [kept] = sourcesOf([{ url: 'https://en.wikipedia.org/wiki/Moon', title: 'Moon', kind: 'search result', fetchedAt: AT,
    snippet: `The Moon\u0000 is Earth’s‮ only natural satellite. ${'x'.repeat(400)}`, image: 'https://pictures.example.com/images/moon.jpg', icon: 'https://pictures.example.com/icons/w.png', site: 'Wikipedia' }]);
  assert.equal(kept.url, 'https://en.wikipedia.org/wiki/Moon');
  assert.match(kept.snippet, /^The Moon is Earth’s only natural satellite\. x+$/);
  assert.equal(kept.snippet.length, 240);
  assert.equal(kept.image, 'https://pictures.example.com/images/moon.jpg');
  assert.equal(kept.icon, 'https://pictures.example.com/icons/w.png');
  assert.equal(kept.site, 'Wikipedia');
  // A picture that isn't https, is a data: address, has a password, is too long or is on a private host is left out.
  for (const image of ['http://example.com/a.png', 'data:image/png;base64,AAAA', 'javascript:alert(1)', 'https://user:pw@example.com/a.png', `https://example.com/${'a'.repeat(600)}`, 'https://127.0.0.1/a.png', 'https://printer.local/a.png', 'https://exa mple.com/a.png']) {
    assert.equal(pictureAddress(image), null, image);
    assert.equal('image' in sourcesOf([{ url: 'https://example.com/', image }])[0], false, image);
  }
  // A snippet that looks like a secret isn't kept; an old source with none of these stays as it was.
  assert.equal('snippet' in sourcesOf([{ url: 'https://example.com/', snippet: 'my password is hunter2' }])[0], false);
  assert.deepEqual(sourcesOf([{ url: 'https://example.com/', title: 'Example' }]), [{ url: 'https://example.com/', title: 'Example' }]);
});

test('Brave’s results keep their pictures, icons, sites and snippets for the card, and never in his model’s words', async () => {
  const answer = {
    news: { results: [{ title: 'Moon landing anniversary', url: 'https://news.example.com/moon', description: 'Fifty-seven years on.', meta_url: { favicon: 'https://imgs.search.brave.com/icon/news' }, thumbnail: { src: 'data:image/jpeg;base64,AAAA' } }] },
    web: { results: [
      { title: 'Moon - <strong>Wikipedia</strong>', url: 'https://en.wikipedia.org/wiki/Moon', description: 'The Moon is Earth’s only natural satellite.', meta_url: { favicon: 'https://imgs.search.brave.com/icon/wiki' }, thumbnail: { src: 'https://imgs.search.brave.com/thumb/moon' } },
      { title: 'NASA Moon', url: 'https://www.nasa.gov/moon/', description: 'Facts about the Moon.' }
    ] }
  };
  const fetchImpl = async (url) => (String(url).startsWith(BRAVE) ? { ok: true, status: 200, json: async () => answer } : Promise.reject(new TypeError('no')));
  const found = await createWebSearch({ key: () => 'BSA-key', fetchImpl, now: () => Date.parse(AT) }).find('the Moon');
  const [wiki, nasa, story] = found.sources;
  assert.deepEqual([wiki.title, wiki.snippet, wiki.image, wiki.icon, wiki.site], ['Moon - Wikipedia', 'The Moon is Earth’s only natural satellite.', 'https://imgs.search.brave.com/thumb/moon', 'https://imgs.search.brave.com/icon/wiki', 'en.wikipedia.org']);
  assert.equal(nasa.icon, 'https://www.nasa.gov/favicon.ico', 'with no icon given, the site’s own');
  assert.equal('image' in nasa, false);
  assert.equal('image' in story, false, 'a data: picture is dropped');
  assert.equal(story.icon, 'https://imgs.search.brave.com/icon/news');
  assert.doesNotMatch(found.text, /imgs\.search\.brave\.com/, 'his model is never given the pictures');
  // Kept with the line as research-sources.js keeps them.
  assert.equal(sourcesOf(found.sources)[0].image, 'https://imgs.search.brave.com/thumb/moon');
  assert.equal(siteOf('https://www.espn.com/nfl'), 'espn.com');
  assert.equal(iconOf('https://www.espn.com/nfl'), 'https://www.espn.com/favicon.ico');
  assert.equal(iconOf('http://example.com/'), '');
});

test('Claude’s search has no pictures: each page gets its site’s icon, and a cited one the words it cited', async () => {
  const answer = {
    content: [
      { type: 'web_search_tool_result', content: [{ type: 'web_search_result', url: 'https://www.nfl.com/scores/', title: 'NFL scores' }, { type: 'web_search_result', url: 'https://www.cbssports.com/nfl/', title: 'CBS' }] },
      { type: 'text', text: 'The Chiefs lead 14 to 10.', citations: [{ url: 'https://www.nfl.com/scores/', title: 'NFL scores', cited_text: 'Chiefs 14, Bills 10 in the third.' }] }
    ],
    stop_reason: 'end_turn'
  };
  const fetchImpl = async (url) => (String(url).startsWith(ANTHROPIC_MESSAGES) ? { ok: true, status: 200, json: async () => answer } : Promise.reject(new TypeError('no')));
  const search = createWebSearch({ key: () => '', claude: async () => ({ key: 'k' }), claudeReady: () => true, fetchImpl, now: () => Date.parse(AT) });
  const got = await search.find('nfl scores');
  assert.deepEqual(got.sources.map(({ url, icon, site, snippet, cited }) => ({ url, icon, site, snippet, cited: !!cited })), [
    { url: 'https://www.nfl.com/scores/', icon: 'https://www.nfl.com/favicon.ico', site: 'nfl.com', snippet: 'Chiefs 14, Bills 10 in the third.', cited: true },
    { url: 'https://www.cbssports.com/nfl/', icon: 'https://www.cbssports.com/favicon.ico', site: 'cbssports.com', snippet: undefined, cited: false }
  ]);
  assert.ok(got.sources.every((source) => !('image' in source)));
});

// --- 2. Cards: the new kinds, cards[], and old chats ---

test('the new card kinds are kept in their own shapes, bounded, and anything else is dropped', () => {
  const tool = cardOf({ kind: 'tool', items: [
    { tool: 'run_scripts', label: 'Projector on', ok: true, text: 'Done', go: 'controls', extra: 'x' },
    { tool: 'Bad Tool', label: 'x' },
    { tool: 'use_computer', label: 'Open Notes', ok: false, text: 'y'.repeat(300), go: 'nowhere' },
    ...Array.from({ length: 10 }, (_, i) => ({ tool: 'find_files', label: `f${i}` }))
  ] });
  assert.equal(tool.kind, 'tool');
  assert.deepEqual(tool.items[0], { tool: 'run_scripts', label: 'Projector on', ok: true, text: 'Done', go: 'controls' });
  assert.equal(tool.items[1].ok, false);
  assert.equal(tool.items[1].text.length, 140);
  assert.equal('go' in tool.items[1], false);
  assert.ok(tool.items.length <= 6);
  assert.equal(cardOf({ kind: 'tool', items: [] }), null);

  const weather = cardOf({ kind: 'weather', place: 'Westford, MA', day: '2026-12-11', label: 'Friday', now: { temp: 41.6, feels: 'cold', code: 1 }, high: 50.4, low: 31.2, chance: 10, code: 0, summary: 'Sunny, a high of 50°F', units: 'F',
    hours: Array.from({ length: 12 }, (_, i) => ({ t: `${i + 1} PM`, temp: 40 + i / 3, chance: 0, code: 0 })), script: '<b>' });
  assert.deepEqual(weather.now, { temp: 42, code: 1 });
  assert.deepEqual([weather.high, weather.low, weather.units, weather.hours.length, weather.hours[1].temp], [50, 31, 'F', 8, 40]);
  assert.equal('script' in weather, false);
  assert.equal(cardOf({ kind: 'weather', day: 'Friday' }), null);

  const ok = cardOf({ kind: 'ok', id: 'ask-1', question: 'Send it?', options: ['Yes', 'No', 'Maybe', 'Later', 'Never'], status: 'open' });
  assert.deepEqual(ok, { kind: 'ok', id: 'ask-1', question: 'Send it?', options: ['Yes', 'No', 'Maybe', 'Later'], status: 'open' });
  assert.deepEqual(cardOf({ kind: 'ok', id: 'ask-1', question: 'Send it?', status: 'answered', answer: 'Yes' }).answer, 'Yes');
  assert.equal(cardOf({ kind: 'ok', id: 'bad id!', question: 'x' }), null);

  const event = cardOf({ kind: 'event', title: 'Dentist', start: 1765000000000, end: 1764000000000, allDay: 'yes', where: 'Main St', url: 'http://example.com/e' });
  assert.deepEqual(event, { kind: 'event', title: 'Dentist', start: 1765000000000, where: 'Main St' });
  assert.equal(cardOf({ kind: 'event', title: 'x', start: 1765000000000, url: 'https://calendar.example.com/e/1' }).url, 'https://calendar.example.com/e/1');
  assert.equal(cardOf({ kind: 'event', title: 'x' }), null);
  assert.equal(cardOf({ kind: 'search' }), null);

  assert.equal(cardsOf(Array.from({ length: 10 }, (_, i) => ({ kind: 'ok', id: `a${i}`, question: 'q' }))).length, MOST_CARDS);
  assert.deepEqual(cardsOf(null), []);
});

test('a line’s cards survive the log, Chats and another computer’s copy; a question that waited is kept as gone; old chats read as before', () => {
  const dir = scratch();
  const now = () => Date.parse(AT);
  const log = createConversationLog({ file: path.join(dir, 'conversation.json'), now });
  log.add('you', 'turn the projector on');
  const toolCardMade = { kind: 'tool', items: [{ tool: 'run_scripts', label: 'Projector on', ok: true, text: 'Done', go: 'controls' }] };
  log.add('jester', 'It’s on.', { cards: [toolCardMade] });
  log.add('jester', 'Should I send it?', { cards: [{ kind: 'ok', id: 'ask-1', question: 'Should I send it?', options: ['Yes', 'No'], status: 'open' }] });
  assert.deepEqual(log.entries().at(-2).cards, [toolCardMade]);
  // A card come late is put on his newest line, said since the turn began; not on the user's.
  assert.equal(log.attach({ kind: 'weather', day: '2026-12-07' }, { since: AT }), true);
  assert.equal(log.entries().at(-1).cards.length, 2);
  log.add('you', 'yes');
  assert.equal(log.attach({ kind: 'weather', day: '2026-12-07' }), false);

  const archive = createChatArchive({ file: path.join(dir, 'chats.json'), now });
  const id = archive.keep(log.entries());
  const saved = createChatArchive({ file: path.join(dir, 'chats.json'), now }).get(id);
  assert.deepEqual(saved.lines[1].cards, [toolCardMade]);
  assert.equal(saved.lines[2].cards[0].status, 'gone', 'nobody can answer it from Chats');
  assert.equal(saved.lines[2].cards[1].kind, 'weather');
  // Picked up again, they come back with it.
  const again = createConversationLog({ file: path.join(dir, 'again.json'), now });
  again.restore(saved.lines, id);
  assert.deepEqual(again.entries()[1].cards, [toolCardMade]);
  // Another computer's copy is checked the same way; a chat from before cards[] reads as it always did.
  const copy = checkedChat({ id: 'c1', endedAt: Date.parse(AT), lines: [{ who: 'jester', text: 'Hi', at: AT, card: { kind: 'task', id: 't1', type: 'timer', text: 'Tea timer' }, cards: [{ kind: 'nope' }, toolCardMade] }, { who: 'you', text: 'old', at: AT }] });
  assert.deepEqual(copy.lines[0].cards, [toolCardMade]);
  assert.equal(copy.lines[0].card.kind, 'task');
  assert.equal('cards' in copy.lines[1], false);
});

// --- 3. What he did, and is doing ---

test('his work reads in plain words, and a row of his tool card says how it went without anyone else’s words', () => {
  assert.equal(workLabel('search_web'), 'Searching the web');
  assert.equal(workLabel('run_scripts', {}, { scriptLabel: 'Projector on' }), 'Running Projector on');
  assert.equal(workLabel('send_message', { to: 'Mom' }), 'Texting Mom');
  assert.equal(workLabel('use_computer', {}, { computer: 'Mac' }), 'Working on your Mac');
  assert.equal(workLabel('computer_settings', { setting: 'brightness', to: 10 }), 'Changing brightness 10');
  for (const quiet of ['ask_user', 'stay_quiet', 'remember_choice', 'forget_choice']) assert.equal(showsWork(quiet), false, quiet);
  assert.equal(showsWork('use_browser'), true);

  assert.deepEqual(toolItem('run_scripts', {}, { ok: true, text: 'Projector on.', say: 'Projector on.' }, { scriptLabel: 'Projector on' }), { tool: 'run_scripts', label: 'Projector on', ok: true, text: 'Projector on.', go: 'controls' });
  assert.deepEqual(toolItem('use_computer', { task: 'open notes and start a list' }, { ok: true, text: 'It worked. Its report: “Opened Notes.” Now tell the user how it went, in a sentence of your own.', report: 'Opened Notes.' }), { tool: 'use_computer', label: 'Open notes and start a list', ok: true, text: 'Opened Notes.' });
  assert.equal(toolItem('use_computer', { task: 'x' }, { ok: true, text: 'It worked. Its report: “Opened Notes.” Now tell the user how it went.' }).text, 'Done', 'what his model was told is never shown');
  assert.equal(toolItem('send_message', { to: 'Trisha' }, { ok: true, text: 'Sent to Trisha.' }).text, 'Sent to Trisha.');
  // What a tool told his model is never shown: other people's words, file names, instructions to the model.
  assert.equal(toolItem('read_messages', {}, { ok: true, text: 'Mom: the door code is 4471' }).text, 'Done');
  assert.equal(toolItem('find_files', { name: 'taxes' }, { ok: true, text: '/Users/k/Documents/taxes-2025.pdf', untrusted: true }).text, 'Done');
  assert.equal(toolItem('computer_settings', { setting: 'battery' }, { ok: true, text: 'It said: “82%” Answer what they asked…', phrase: true }).text, 'Done');
  assert.equal(toolItem('use_browser', { task: 'x' }, { ok: false, text: 'It didn’t work.' }).ok, false);
  for (const none of ['set_task', 'search_web', 'read_page', 'ask_user', 'say_code']) assert.equal(toolItem(none, {}, { ok: true }), null, none);
  assert.equal(toolCard([]), null);
  assert.equal(toolCard(Array.from({ length: 9 }, (_, i) => ({ tool: 'remember', label: `r${i}`, ok: true, text: 'Done' }))).items.length, 6);

  assert.deepEqual(askingOptions({}), ['Yes', 'No']);
  assert.deepEqual(askingOptions({ open: true }), []);
  assert.deepEqual(askingOptions({ options: ['Krish', 'Sandeep', '', 'A', 'B', 'C'] }), ['Krish', 'Sandeep', 'A', 'B']);
  assert.equal(askingQuestion('Send “hi” to Mom.'), 'Send “hi” to Mom?');
});

/** A conversation whose model takes tools, with a memory that keeps cards: desktop-brain.test.mjs's, smaller. */
let ids = 0;
const says = (text, ...calls) => {
  const made = calls.map(([name, input]) => ({ id: `toolu_${++ids}`, name, input: input || {} }));
  return { text, calls: made, content: [...(text ? [{ type: 'text', text }] : []), ...made.map((call) => ({ type: 'tool_use', ...call }))] };
};
function jester({ script = [], outcomes = [], weather = null, asked = [], knowsYou = false, chat = async () => ({ say: 'Okay.', do: '' }) } = {}) {
  const entries = [];
  const works = [];
  const askings = [];
  const shown = [];
  const assistant = { asking: false, running: false, asked: null, answer: () => undefined, cancel: () => undefined, async confirm() { return true; }, async inquire() { return null; } };
  let clock = Date.parse(AT);
  const conversation = createConversation({
    chat,
    speaker: { say: async () => undefined, stop: () => undefined },
    memory: {
      add: (who, text, more = {}) => entries.push({ who, text, at: new Date(clock++).toISOString(), ...more }),
      attach: (card, { since = '' } = {}) => {
        const last = entries.at(-1);
        if (!last || last.who !== 'jester' || (since && last.at < since)) return false;
        last.cards = [...(last.cards || []), card];
        return true;
      },
      take: () => false,
      current: (count) => entries.slice(-(count || entries.length)).map((entry) => ({ ...entry })),
      idleFor: () => 0,
      startNew: () => []
    },
    recollections: { keep: async () => undefined, relevant: () => [] },
    knowsYou: () => knowsYou,
    commands: { knows: async () => false, risky: async () => false, run: async () => ({ outcome: outcomes.length ? outcomes.shift() : { ok: true, text: 'Done.' } }) },
    assistant,
    abilities: () => ({ computer: 'Mac', chrome: true, web: true }),
    show: (frame) => shown.push(frame),
    brain: { ready: async () => !!script.length, ask: async () => script.shift() },
    onWork: (work) => works.push(work),
    onAsking: (asking) => (askings.push(asking), `ask-${askings.length}`),
    weatherCard: weather,
    now: () => clock
  });
  return { conversation, entries, works, askings, shown, assistant, asked };
}

test('a tool that takes a while is shown at work, then done; the line he says of it carries his tool card', async () => {
  const j = jester({ script: [says('On it.', ['use_computer', { task: 'open Notes' }]), says('Notes is open.')], outcomes: [{ ok: true, text: 'Opened Notes.' }] });
  await j.conversation.told('open notes');
  assert.deepEqual(j.works.map(({ tool, label, state }) => [tool, label, state]), [['use_computer', 'Open Notes', 'doing'], ['use_computer', 'Open Notes', 'done']]);
  assert.equal(j.works[0].id, j.works[1].id);
  assert.equal(j.works[1].text, 'Opened Notes.');
  const last = j.entries.at(-1);
  assert.equal(last.text, 'Notes is open.');
  assert.deepEqual(last.cards, [{ kind: 'tool', items: [{ tool: 'use_computer', label: 'Open Notes', ok: true, text: 'Opened Notes.' }] }]);

  const failing = jester({ script: [says('Texting her.', ['send_message', { to: 'Mom', text: 'hi', in_app: true }]), says('That didn’t go.')], outcomes: [{ ok: false, text: 'Messages wasn’t open.' }] });
  await failing.conversation.told('text mom hi');
  assert.deepEqual(failing.works.map((work) => [work.label, work.state]), [['Texting Mom', 'doing'], ['Texting Mom', 'failed']]);
  assert.equal(failing.entries.at(-1).cards[0].items[0].ok, false);
});

test('a question of the assistant’s is shown to answer with a tap: its id from main, its card on the line he asks it with', async () => {
  const j = jester();
  await j.conversation.ask('Send “hi” to Mom', {});
  assert.deepEqual(j.askings, [{ question: 'Send “hi” to Mom?', options: ['Yes', 'No'] }]);
  assert.deepEqual(j.entries.at(-1).cards, [{ kind: 'ok', id: 'ask-1', question: 'Send “hi” to Mom?', options: ['Yes', 'No'], status: 'open' }]);
  await j.conversation.ask('Which profile', { open: true, options: ['Krish', 'Sandeep'] });
  assert.deepEqual(j.askings.at(-1).options, ['Krish', 'Sandeep']);
  // Asked again, the first card is still the one.
  await j.conversation.ask('Which profile', { open: true, options: ['Krish', 'Sandeep'], again: true });
  assert.equal('cards' in j.entries.at(-1), false);
});

test('asked about the weather, his answer carries the weather card, whenever it comes', async () => {
  const card = { kind: 'weather', place: 'Westford, MA', day: '2026-12-07', label: 'Today', high: 50, low: 31, units: 'F', summary: 'Clear, a high of 50°F' };
  const asked = [];
  const j = jester({ chat: async () => ({ say: 'Clear and fifty today.', do: '' }), weather: async (text) => (asked.push(text), card) });
  await j.conversation.told('what’s the weather like today?');
  await tick();
  await tick();
  assert.deepEqual(asked, ['what’s the weather like today?']);
  assert.deepEqual(j.entries.at(-1).cards, [card]);
  // Not asked about the weather: none is fetched.
  const none = jester({ chat: async () => ({ say: 'Sure.', do: '' }), weather: async (text) => (asked.push(text), card) });
  await none.conversation.told('tell me a joke about hot dogs');
  assert.equal(asked.length, 1);
  assert.equal(weatherAsked('do I need an umbrella tomorrow'), true);
  assert.equal(weatherAsked('is it going to be cold this weekend'), true);
  assert.equal(weatherAsked('order a hot dog'), false);
});

test('the orb tapped: the next thing said is to him with no name, once', async () => {
  let replies = 0;
  const j = jester({ chat: async () => (replies += 1, { say: 'Sure.', do: '' }) });
  // Without his name, and nothing tapped: let pass.
  assert.equal(j.conversation.heard('what time is it'), undefined);
  assert.equal(replies, 0);
  assert.equal(j.conversation.listenNow(), true);
  assert.deepEqual(j.shown.at(-1), { active: true, start: true, hold: 12000, called: true });
  assert.equal(j.conversation.busy, true, 'listening for it');
  await j.conversation.heard('what time is it');
  assert.equal(replies, 1);
  assert.equal(j.entries.filter((entry) => entry.who === 'you').length, 1);
  // Once: the next thing said without his name is let pass again.
  assert.equal(j.conversation.heard('and what about tomorrow'), undefined);
  assert.equal(replies, 1);
});

// --- 4. The weather card ---

test('the weather card is for the day asked about, where they are, with every number whole', () => {
  // Friday 2026-12-11 is four days after Monday 2026-12-07, in New York (UTC−5).
  const now = Date.parse('2026-12-07T15:00:00Z');
  const offset = -5 * 3600;
  const day0 = Date.parse('2026-12-07T05:00:00Z') / 1000;
  const days = Array.from({ length: 8 }, (_, i) => day0 + i * 86400);
  const hours = Array.from({ length: 8 * 24 }, (_, i) => day0 + i * 3600);
  const forecast = {
    units: 'fahrenheit', offset,
    current: { time: now / 1000, temperature: 41.4, feelsLike: 37.8, humidity: 60.2, code: 1, wind: 8.6, gusts: 12 },
    hourly: { time: hours, temperature: hours.map((_, i) => 30 + (i % 24) / 2.2), chance: hours.map(() => 10), code: hours.map(() => 2) },
    daily: { time: days, code: [1, 3, 61, 0, 0, 71, 2, 2], high: [50.4, 45, 44, 47, 52.6, 33, 40, 41], low: [31.2, 30, 35, 30, 28.4, 20, 25, 26], chance: [5, 10, 80, 0, 0, 60, 10, 10] }
  };
  assert.deepEqual(weatherDayOf('weather tomorrow', now, offset), { index: 1, tonight: false });
  assert.deepEqual(weatherDayOf('will it rain friday', now, offset), { index: 4, tonight: false });
  assert.deepEqual(weatherDayOf('next monday', now, offset), { index: 7, tonight: false });
  assert.deepEqual(weatherDayOf('cold tonight?', now, offset), { index: 0, tonight: true });
  assert.deepEqual(weatherDayOf('this weekend', now, offset), { index: 5, tonight: false });

  const friday = weatherCard(forecast, { now, asked: 'what’s the weather friday', place: 'Westford, MA' });
  assert.equal(friday.kind, 'weather');
  assert.equal(friday.day, '2026-12-11');
  assert.equal(friday.label, 'Friday');
  assert.deepEqual([friday.high, friday.low, friday.chance, friday.units], [53, 28, 0, 'F']);
  assert.equal(friday.summary, 'Clear, a high of 53°F');
  assert.equal('now' in friday, false, 'now is today’s alone');
  assert.ok(friday.hours.length > 0 && friday.hours.length <= 8);
  assert.equal(friday.hours[0].t, '7 AM');
  assert.deepEqual(cardOf(friday), friday, 'as the chat keeps it');

  const today = weatherCard(forecast, { now, asked: 'do I need a jacket', place: 'Westford, MA' });
  assert.equal(today.label, 'Today');
  assert.deepEqual(today.now, { temp: 41, feels: 38, code: 1, wind: 9, humidity: 60 });
  const wet = weatherCard(forecast, { now, asked: 'rain wednesday?', place: '' });
  assert.equal(wet.summary, 'Light rain, a high of 44°F, 80% chance of rain');
  assert.equal(weatherCard(forecast, { now, asked: 'in two weeks', place: '' }).label, 'Today');
  assert.equal(weatherCard({ daily: { time: [] } }, { now }), null);
});

// --- 5. Timers and reminders: what happened to which ---

test('the list says what happened to which: set, cancelled, removed, done, snoozed, rang', () => {
  const dir = scratch();
  let at = Date.parse(AT);
  const changes = [];
  const jobs = new Map();
  const clock = { add: (job) => (jobs.set(job.id, job), true), remove: (id) => jobs.delete(id) };
  const tasks = createTasks({ file: path.join(dir, 'tasks.json'), clock, now: () => at, onChange: (change) => changes.push(change) });
  const timer = tasks.add({ text: 'Tea timer', due: at + 60000, timer: 60000 });
  const reminder = tasks.add({ text: 'Call Mom', due: at + 3600000 });
  const todo = tasks.add({ text: 'Buy stamps' });
  tasks.snooze(reminder.id, 10);
  tasks.done(todo.id);
  tasks.remove(timer.id);
  tasks.rang(reminder.id);
  const reminder2 = tasks.add({ text: 'Laundry', due: at + 1000 });
  tasks.remove(reminder2.id);
  assert.deepEqual(changes.map((change) => [change.event, change.task?.type, change.task?.text]), [
    ['set', 'timer', 'Tea timer'], ['set', 'reminder', 'Call Mom'], ['set', 'task', 'Buy stamps'], ['snoozed', 'reminder', 'Call Mom'],
    ['done', 'task', 'Buy stamps'], ['cancelled', 'timer', 'Tea timer'], ['rang', 'reminder', 'Call Mom'], ['set', 'reminder', 'Laundry'], ['removed', 'reminder', 'Laundry']
  ]);
  assert.equal(changes[3].task.due, at + 10 * 60000);
  assert.equal(changes[0].task.id, timer.id);
});

// --- 6. A question on the server: its card goes when it's over ---

test('a question asked on the server, or on a Mac, says when it’s over, for its card to go', async () => {
  const settled = [];
  const asked = [];
  const hands = createRemoteHands({ onAsk: (label, chat, more) => asked.push([label, chat, more]), onSettled: (chat) => settled.push(chat), armMs: 0 });
  // With no Mac, it's asked here, and over when answered.
  const chat = hands.for('phone-1');
  const answer = chat.assistant.confirm('Run Projector on');
  assert.deepEqual(asked.at(-1), ['Run Projector on', 'phone-1', {}]);
  chat.assistant.answer(true);
  assert.equal(await answer, true);
  assert.deepEqual(settled, ['phone-1']);
  // A Mac's: over when its state says it isn't asking any more, or when it goes.
  const sent = [];
  const mac = { id: 1, device: { id: 'mac-1', name: 'Mac' }, send: (frame) => sent.push(frame) };
  hands.join(mac);
  hands.frame(mac, { t: 'hands-state', running: true, asking: true });
  hands.frame(mac, { t: 'hands-ask', label: 'Send it', options: [] });
  hands.frame(mac, { t: 'hands-state', running: true, asking: false });
  assert.equal(settled.length, 2);
  hands.frame(mac, { t: 'hands-state', running: true, asking: true });
  hands.leave(mac);
  assert.equal(settled.length, 3);
});

// --- 7. A search's progress reaches the phone too ---

test('a search’s progress goes to the pages elsewhere as well as the Mac’s window', () => {
  const remote = [];
  const home = [];
  const win = { isDestroyed: () => false, isVisible: () => true, isMinimized: () => false, webContents: {} };
  const presentation = createResearchPresentation({ home: () => win, post: () => undefined, postTo: (_, message) => home.push(message), postRemote: (message) => remote.push(message), stopButton: () => null });
  presentation.update({ active: true, phase: 'searching', label: 'Finding sources', goal: 'moon' });
  assert.equal(home.at(-1).type, 'jester/research-state');
  assert.deepEqual(remote.at(-1), home.at(-1));
  assert.equal(remote.at(-1).research.label, 'Finding sources');
});

// --- 8. main.js's wiring (it needs Electron to run, so it's read) ---

test('main.js sends the phone’s messages the way jester/chat goes, and opens things on the phone that asked', () => {
  const main = fs.readFileSync(new URL('../desktop/src/main/main.js', import.meta.url), 'utf8');
  const body = (name) => main.slice(main.indexOf(`function ${name}(`), main.indexOf('\n}\n', main.indexOf(`function ${name}(`)));
  // jester/work and jester/asking: to the pages on that chat on a server, his window in the app, as showChat does.
  assert.match(body('toChat'), /if \(SERVER\) postRemote\(message, \(remote\) => viewingOf\(remote\) === key\);\s*else toHome\(message\);/);
  assert.match(body('showChat'), /if \(SERVER\) postRemote\(message, \(remote\) => viewingOf\(remote\) === key\);\s*else toHome\(message\);/);
  assert.match(body('showWork'), /type: 'jester\/work', work: \{ id[,:][^]*chat: chatIdOf\(key\), tool[,:][^]*label: [^]*state[,:]/);
  assert.match(body('showAsking'), /type: 'jester\/asking', asking: null/);
  assert.match(body('showAsking'), /type: 'jester\/asking', asking: shown/);
  assert.match(main, /onWork: \(work\) => showWork\(work, key\),\s*onAsking: \(asking\) => showAsking\(key, asking\),\s*onAnswered: \(answer\) => askingAnswered\(key, answer\),\s*weatherCard: \(text\) => weatherCardFor\(text\),\s*eventCards: \(text\) => eventCardsFor\(text\),/);
  assert.match(main, /onSettled: \(chat, answered\) => \{\s*if \(!sessions\) return;[^]*?if \(answered !== undefined\) askingAnswered\(key, answered\);\s*showAsking\(key, null\);/);
  assert.match(main, /prompt: askingPrompt\(createApprovalPrompt\(\)\),/);
  // The orb tapped.
  assert.match(main, /case 'jester\/talk-now':\s*return orbTapped\(sender\);/);
  assert.match(body('updateListening'), /Date\.now\(\) < talkNowUntil/);
  // The pill and overlays get what they always did: showConversation is untouched by any of this.
  assert.doesNotMatch(body('showConversation'), /jester\/work|jester\/asking/);
  // Opening a source, a briefing's item, a mail or a note: the page that asked opens it, on a server.
  assert.match(body('openFor'), /postRemote\(\{ type: 'jester\/open-url', url \}, \(remote\) => remote === sender\.remote\)/);
  // …unless the page opens it itself, in the tap (his website in a browser: web/shim.js `opens`).
  assert.match(body('openFor'), /message\?\.opens !== true/);
  const research = main.slice(main.indexOf("case 'jester/research': {"), main.indexOf("case 'jester/offers': {"));
  assert.match(research, /return await openFor\(sender, address\.href, message\);/);
  assert.doesNotMatch(research, /shell\.openExternal/);
  const notes = main.slice(main.indexOf("case 'jester/notes': {"), main.indexOf("case 'jester/setup':"));
  assert.match(notes, /return openFor\(sender, vault\.openUrl\(rel\), message\);/);
  // Research progress reaches pages elsewhere too.
  assert.match(main, /createResearchPresentation\(\{\s*home: homeWindow, post, postTo, postRemote, viewingOf: \(remote\) => viewingOf\(remote\),/);
  // A timer ringing and quiet again, and the list's own changes, with what happened to which.
  assert.match(main, /event: 'rang', task: \{ id: now\.id, type: 'timer', text: now\.label \}/);
  assert.match(main, /event: 'quiet', task: \{ id: ringWas\.id/);
  assert.match(main, /type: 'jester\/tasks-changed', count: tasks\.count, \.\.\.\(change\?\.event && change\.task \? \{ event: change\.event, task: change\.task \} : \{\}\)/);
});

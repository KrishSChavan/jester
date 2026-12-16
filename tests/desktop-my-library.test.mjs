// "Play my relax playlist from Spotify" (2026-12-15): the matcher searched Spotify for "my relax playlist" and
// played a stranger's "My relax Playlist". "My" is now the user's own: their library is looked through, their kept
// answer settles it, a good fit plays with no question, and none fitting is said in a few words and asked about:
// the closest of theirs, or a search (own-things.js, voice-runner.js playOwnOnSpotify). The same rule goes to the
// planner and the step model for every other app.
import test from 'node:test';
import assert from 'node:assert/strict';
import { decideOwn, keptFor, libraryOwner, libraryRows, ownedIn, ownedPhrase, ownQuestion, rankOwn, readAnswer, SEARCH_CHOICE, searchRows } from '../desktop/src/main/own-things.js';
import { parseCommand } from '../desktop/src/main/voice-commands.js';
import { createVoiceRunner, ownPlaying, pageButton } from '../desktop/src/main/voice-runner.js';
import { plannerInput } from '../desktop/src/main/agent/plan.js';
import { systemPrompt } from '../desktop/src/main/agent/prompt.js';

/** A library like theirs, as Spotify 1.3.10 names its rows (made up, but for the one in the story). */
const LIBRARY = [
  ['Liked Songs', 'Pinned Playlist', 'krish'],
  ['Turn up', 'Pinned Playlist', 'krish'],
  ['Relax / upbeat', 'Playlist', 'krish'],
  ['Chill', 'Playlist', 'krish'],
  ['Gym 2026', 'Playlist', 'krish'],
  ['Your Top Songs 2026', 'Playlist', 'Made for krish'],
  ['Tailgate', 'Playlist', 'a friend'],
  ['Late Night Drive', 'Album', 'Some Artist']
];

/** Its rows as the driver reads them: a row, then a button with the same name, then its words. */
function libraryElements(start = 100) {
  const elements = [];
  let id = start;
  for (const [name, type, by] of LIBRARY) {
    const label = `${name} ${type} • ${by}`;
    elements.push({ id: id++, role: 'row', depth: 21, label }, { id: id++, role: 'button', depth: 24, label }, { id: id++, role: 'text', depth: 24, label: type.replace('Pinned ', '') });
  }
  return elements;
}

/** A search's results: a stranger's "My relax Playlist" first, then one of theirs the library doesn't show. */
function searchElements(query) {
  const row = (id, name, type, by) => [
    { id, role: 'row', depth: 21, label: name },
    { id: id + 1, role: 'button', depth: 26, label: `Play ${name}` },
    { id: id + 2, role: 'link', depth: 24, label: name },
    { id: id + 3, role: 'text', depth: 25, label: type },
    { id: id + 4, role: 'text', depth: 25, label: '•' },
    { id: id + 5, role: 'link', depth: 25, label: by, in: name }
  ];
  return [
    { id: 1, role: 'combobox', depth: 18, label: 'What do you want to play?', value: query },
    ...row(300, 'My relax Playlist', 'Playlist', 'Jayden'),
    ...row(310, 'relax on the porch', 'Playlist', 'krish'),
    ...row(320, 'Relaxing Sleep Sounds', 'Playlist', 'Sleep Co'),
    { id: 330, role: 'text', depth: 21, label: 'Top result' },
    { id: 331, role: 'button', depth: 22, label: 'Play My relax Playlist' }
  ];
}

/** A fake Spotify: its library always down the side; a search, a playlist's page or home in the middle; what plays. */
function spotify({ library = true, onPress = () => undefined } = {}) {
  const state = { view: 'home', playing: '', snapshot: 0, pressed: [], opened: [] };
  const elements = () => {
    const player = [
      { id: 10, role: 'button', depth: 16, label: state.playing ? 'Pause' : 'Play', in: 'Player controls' },
      ...(state.playing ? [{ id: 11, role: 'button', depth: 16, label: `Enable Shuffle for ${state.playing}` }] : [])
    ];
    // A search for a workout finds nothing to press: its result is left to pick.
    const middle = state.view.startsWith('search:') ? (/workout/.test(state.view) ? [{ id: 1, role: 'combobox', depth: 18, label: 'What do you want to play?', value: state.view.slice(7) }] : searchElements(state.view.slice(7)))
      : state.view.startsWith('page:') ? (() => {
        const name = state.view.slice(5);
        return [
          { id: 200, role: 'text', depth: 20, label: 'Public Playlist' },
          { id: 201, role: 'link', depth: 20, label: 'krish', in: `${name} - playlist by krish | Spotify` },
          { id: 202, role: 'button', depth: 25, label: `${state.playing === name ? 'Pause' : 'Play'} ${name}` },
          { id: 203, role: 'button', depth: 24, label: 'Play First Song by Someone' }
        ];
      })() : [];
    return [...player, ...(library ? libraryElements() : []), ...middle];
  };
  const answers = {
    snapshot: () => ({ snapshot: ++state.snapshot, app: { name: 'Spotify', pid: 42 }, elements: elements() }),
    act: ({ element }) => {
      const pressed = elements().find((item) => item.id === element);
      state.pressed.push(pressed?.label);
      onPress(pressed, state);
      const row = pressed && pressed.label.match(/^(.+?) (?:Pinned )?(?:Playlist|Album) • /);
      if (row) state.view = `page:${row[1]}`;
      else if (pressed && /^Play (.+)$/.test(pressed.label) && pressed.id !== 10) state.playing = pressed.label.slice(5);
      return { ok: true };
    },
    activateApp: () => ({ ok: true })
  };
  return { state, answers };
}

/** A runner on that Spotify, with Spotify running, its questions answered by `answer`. */
function rig({ answer = null, library = true, assistant: more = {} } = {}) {
  const fake = spotify({ library });
  const asked = [];
  const runs = [];
  let front = { name: 'Code', pid: 41 };
  const assistant = {
    ready: async () => true,
    run: async (goal, options) => ((asked.push({ ran: goal, options })), { ok: true, text: 'Done by the assistant' }),
    inquire: async (question) => (asked.push(question), typeof answer === 'function' ? answer(question) : answer),
    running: false,
    cancel() {},
    ...more
  };
  const runner = createVoiceRunner({
    driver: {
      call: async (cmd, params) => {
        if (cmd === 'frontmost') return { app: front };
        if (cmd === 'apps') return { apps: [{ name: 'Code', pid: 41, path: '/Applications/Visual Studio Code.app', active: true }, { name: 'Spotify', pid: 42, path: '/Applications/Spotify.app' }] };
        const reply = fake.answers[cmd];
        return typeof reply === 'function' ? reply(params) : reply ?? {};
      }
    },
    dispatch: async () => ({ ok: true, label: '', detail: '' }),
    canPost: () => true,
    onJester: () => undefined,
    run: async (file, args) => {
      runs.push([file, ...args]);
      if (file === 'open' && (args[0] === '-a' || args[0].startsWith('spotify:'))) front = { name: 'Spotify', pid: 42 };
      if (file === 'open' && args[0].startsWith('spotify:search:')) fake.state.view = `search:${decodeURIComponent(args[0].slice(15))}`;
      return '';
    },
    installed: () => [{ name: 'Spotify', path: '/Applications/Spotify.app' }, { name: 'Visual Studio Code', path: '/Applications/Visual Studio Code.app' }],
    platform: 'darwin',
    wait: async () => undefined,
    assistant
  });
  const said = async (text, context = {}) => (await runner.run(text, context)).outcome;
  return { said, fake, asked, runs, searched: () => runs.filter(([, url]) => /^spotify:search:/.test(url || '')).map(([, url]) => decodeURIComponent(url.slice(15))) };
}

test('"my …" is split into what it is and its telling words; "my music" and the like are no thing to find', () => {
  assert.deepEqual(ownedPhrase('my relax playlist'), { phrase: 'my relax playlist', named: 'relax playlist', heard: 'my relax playlist', words: ['relax'], kind: 'playlist' });
  assert.deepEqual(ownedPhrase('my relax and chill playlist').words, ['relax', 'chill']);
  assert.equal(ownedPhrase('my liked songs').kind, 'liked');
  assert.deepEqual(ownedPhrase('my playlist'), { phrase: 'my playlist', named: 'playlist', heard: 'my playlist', words: [], kind: 'playlist' });
  assert.equal(ownedPhrase('my gym mix').kind, '', 'a mix is a word of its name');
  for (const none of ['my music', 'my songs', 'relax playlist', 'my']) assert.equal(ownedPhrase(none), null, none);
  // For the planner: the first "my …" of a goal, but not an app's own name.
  assert.equal(ownedIn('play my relax playlist on Spotify'), 'relax playlist');
  assert.equal(ownedIn('put on my liked songs please'), 'liked songs');
  for (const none of ['open my notes', 'check my downloads', 'open Notes', 'text my mom that I am running late', 'call my dad', 'search my email for the receipt', 'play my way by frank sinatra on youtube', 'open my resume in Pages']) assert.equal(ownedIn(none), '', none);
  // Numbers said are numbers named; "the gym one" is the gym one.
  assert.deepEqual(ownedPhrase('my daily mix five').words, ['daily', 'mix', '5']);
  assert.deepEqual(ownedPhrase('my the gym one').words, ['gym']);
});

test('the matcher keeps "play my relax playlist from Spotify" a play of theirs; its query stays every word, for YouTube and songs', () => {
  const parsed = parseCommand('play my Relax playlist from Spotify.');
  assert.equal(parsed.kind, 'play');
  assert.equal(parsed.service, 'spotify');
  assert.equal(parsed.query, 'my relax playlist', 'only Spotify looks for theirs; elsewhere the words are searched as said');
  assert.equal(parseCommand('play my heart will go on on youtube').query, 'my heart will go on');
  assert.deepEqual(parsed.mine.words, ['relax']);
  assert.equal(parseCommand('play Gunna on Spotify').mine, undefined);
  assert.deepEqual(parseCommand('play my music'), { kind: 'action', action: 'PLAY_PAUSE' }, 'still goes on with what was playing');
});

test('Spotify\'s library is read as theirs: name, kind, whose; a search\'s rows by whose', () => {
  const rows = libraryRows({ elements: libraryElements() });
  assert.equal(rows.length, LIBRARY.length, 'one each, though a row and its button share the name');
  assert.deepEqual(rows.find((row) => row.name === 'Relax / upbeat'), { id: 107, name: 'Relax / upbeat', type: 'playlist', by: 'krish', madeFor: false });
  assert.equal(rows.find((row) => row.name === 'Liked Songs').type, 'playlist', '"Pinned" is no part of it');
  assert.equal(rows.find((row) => row.name === 'Your Top Songs 2026').madeFor, true);
  assert.equal(libraryOwner(rows), 'krish');
  const found = searchRows({ elements: searchElements('relax playlist') });
  assert.deepEqual(found.map((row) => [row.name, row.by, row.play]), [['My relax Playlist', 'Jayden', 301], ['relax on the porch', 'krish', 311], ['Relaxing Sleep Sounds', 'Sleep Co', 321]]);
});

test('their kept answer is found however the question was put, and "(yours)" is no part of the name', () => {
  const own = ownedPhrase('my relax playlist');
  assert.equal(keptFor(['Hulu profile: Krish', 'my relax playlist: Relax / upbeat (yours)'], own), 'Relax / upbeat');
  assert.equal(keptFor(['relax playlist: Relax / upbeat'], own), 'Relax / upbeat');
  assert.equal(keptFor(['which playlist: Relax / upbeat (yours)'], own), '', 'an answer for any playlist says nothing of the relax one');
  assert.equal(keptFor(['my relax album: Something'], own), '', 'nor one for another kind');
  assert.equal(keptFor(['my relax and chill playlist: Chill (yours)'], ownedPhrase('my chill and relax playlist')), 'Chill');
});

test('a good, clear fit is played; several, or none, are asked about, with the closest of theirs and a search', () => {
  const rows = libraryRows({ elements: libraryElements() });
  const owner = libraryOwner(rows);
  const pick = (said, kept = '') => decideOwn(rankOwn(rows, ownedPhrase(said), { owner, kept }));
  assert.equal(pick('my relax playlist').play?.name, 'Relax / upbeat');
  assert.equal(pick('my relaxing playlist').play?.name, 'Relax / upbeat', 'a longer form of the word');
  assert.equal(pick('my gym playlist').play?.name, 'Gym 2026');
  assert.equal(pick('my liked songs').play?.name, 'Liked Songs');
  assert.equal(pick('my late night drive album').play?.name, 'Late Night Drive');
  assert.equal(pick('my late night drive playlist').play, undefined, 'an album isn\'t the playlist asked for');

  const both = pick('my relax and chill playlist');
  assert.equal(both.play, undefined, 'half of it in each is no sure fit');
  assert.deepEqual(both.closest.map((item) => item.name).sort(), ['Chill', 'Relax / upbeat']);
  const question = ownQuestion(ownedPhrase('my relax and chill playlist'), both);
  assert.match(question.question, /^No “relax and chill” playlist in your library\. Play (Chill or Relax \/ upbeat|Relax \/ upbeat or Chill), or search Spotify$/);
  assert.equal(question.options.at(-1), SEARCH_CHOICE);
  assert.equal(pick('my relax and chill playlist', 'Chill').play?.name, 'Chill', 'their answer for it, kept, settles it');

  const nothing = pick('my workout playlist');
  assert.deepEqual(nothing.closest, []);
  assert.deepEqual(ownQuestion(ownedPhrase('my workout playlist'), nothing), { question: 'I don’t see a “workout” playlist in your library. Search Spotify for it', options: [SEARCH_CHOICE, 'No'] });

  const which = pick('my playlist');
  assert.equal(which.play, undefined, '"my playlist" alone, of several, is asked');
});

test('"play my relax playlist from Spotify" plays theirs from the library, with no search and no question', async () => {
  const { said, fake, asked, searched } = rig();
  assert.deepEqual(await said('play my Relax playlist from Spotify.'), { ok: true, text: 'Playing Relax / upbeat on Spotify' });
  assert.deepEqual(fake.state.pressed, ['Relax / upbeat Playlist • krish', 'Play Relax / upbeat'], 'its row opens its page, whose Play is pressed');
  assert.deepEqual(searched(), [], 'never searched');
  assert.deepEqual(asked, []);
});

test('their kept answer plays straight away, though another fits as well', async () => {
  const { said, asked } = rig();
  const outcome = await said('play my relax and chill playlist', { ways: ['my relax and chill playlist: Chill (yours)'] });
  assert.deepEqual(outcome, { ok: true, text: 'Playing Chill on Spotify' });
  assert.deepEqual(asked, []);
});

test('none sure: one of theirs from the search is added, the question is short, and the answer chosen is played and kept', async () => {
  const { said, fake, asked } = rig({ answer: 'Relax / upbeat' });
  const outcome = await said('play my relax and chill playlist');
  assert.equal(asked.length, 1);
  assert.match(asked[0].question, /^No “relax and chill” playlist in your library\. Play .+, or search Spotify$/);
  assert.deepEqual(asked[0].options.at(-1), 'Search Spotify');
  assert.ok(!asked[0].options.includes('My relax Playlist'), 'a stranger\'s is never offered');
  assert.deepEqual(outcome, { ok: true, text: 'Playing Relax / upbeat on Spotify', chose: [{ about: 'my relax and chill playlist', choice: 'Relax / upbeat (yours)' }] });
  assert.equal(fake.state.playing, 'Relax / upbeat');
});

test('"search Spotify" is done as asked, for their words without "my", and never kept', async () => {
  const { said, fake, searched } = rig({ answer: SEARCH_CHOICE });
  const outcome = await said('play my relax and chill playlist');
  assert.deepEqual(searched().at(-1), 'relax and chill playlist');
  assert.equal(outcome.chose, undefined);
  assert.equal(fake.state.playing, 'My relax Playlist', 'the search\'s top result, as they chose to search');
});

test('no answer plays nothing; an answer in their own words naming one of theirs plays it', async () => {
  const quiet = rig({ answer: null });
  assert.deepEqual(await quiet.said('play my workout playlist'), { ok: true, text: 'Left it: nothing played' });
  assert.equal(quiet.fake.state.playing, '');

  const named = rig({ answer: 'the gym one' });
  const outcome = await named.said('play my workout playlist');
  assert.equal(outcome.text, 'Playing Gym 2026 on Spotify');
  assert.deepEqual(outcome.chose, [{ about: 'my workout playlist', choice: 'Gym 2026 (yours)' }]);
});

test('a library that can\'t be read goes to the assistant to look for it, with no search opened first', async () => {
  const { said, asked, searched } = rig({ library: false });
  assert.deepEqual(await said('play my relax playlist'), { ok: true, text: 'Done by the assistant' });
  assert.equal(asked[0].ran, 'play my relax playlist');
  assert.equal(asked[0].options.pick, undefined, 'not picking from a search');
  assert.deepEqual(searched(), []);
});

test('a playlist\'s page and its playing are told by its own name', () => {
  const page = (name, playing = false) => ({ elements: [{ id: 1, role: 'link', label: 'krish', in: `${name} - playlist by krish | Spotify` }, { id: 2, role: 'button', label: `${playing ? 'Pause' : 'Play'} ${name}` }] });
  assert.equal(pageButton(page('Relax / upbeat'), 'Relax / upbeat').id, 2);
  assert.equal(pageButton({ elements: [{ id: 2, role: 'button', label: 'Play Relax / upbeat' }] }, 'Relax / upbeat'), null, 'a search\'s row of that name is no page of it');
  assert.equal(pageButton({ elements: [{ id: 2, role: 'button', label: 'Play Relax / upbeat' }] }, 'Relax / upbeat', true).id, 2);
  assert.equal(ownPlaying(page('Relax / upbeat', true), 'Relax / upbeat'), true);
  assert.equal(ownPlaying({ elements: [{ role: 'button', label: 'Pause' }, { role: 'button', label: 'Enable Shuffle for Relax / upbeat' }] }, 'Relax / upbeat'), true);
  assert.equal(ownPlaying({ elements: [{ role: 'button', label: 'Pause' }, { role: 'button', label: 'Enable Shuffle for My relax Playlist' }] }, 'Relax / upbeat'), false, 'a stranger\'s playing is not theirs');
});

test('the planner and the step model are told "my" is theirs, to be found among their things, never searched', () => {
  const input = plannerInput({ goal: 'play my relax playlist on Spotify', platform: 'darwin', front: 'Code' });
  assert.equal(input.mine, 'relax playlist');
  assert.match(input.aboutMine, /never by a search/);
  for (const see of [false, true]) {
    assert.match(systemPrompt('darwin', { see }), /Look for "my" things among theirs \(a library, their profile or account\), never by a search; none fits well: say so in a few words, and ask: the closest of theirs, or a search\./);
  }
});

test('a song whose name starts with "My", with no playlist said and nothing of theirs near it, is searched and played as before', async () => {
  const { said, asked, searched } = rig({ answer: 'No' });
  await said('play my heart will go on');
  assert.deepEqual(asked, [], 'not asked');
  assert.equal(searched().at(-1), 'my heart will go on', 'its whole name, "my" and all');
});

test('an answer is read for what it means: yes is the first choice, no or none is nothing, never a song called "yes"', () => {
  const offered = ['Chill', 'Relax / upbeat', SEARCH_CHOICE];
  assert.deepEqual(readAnswer('Chill', offered), { choice: 'Chill' });
  assert.deepEqual(readAnswer('yes', offered), { choice: 'Chill' });
  assert.deepEqual(readAnswer('yeah play it', offered), { choice: 'Chill' });
  for (const no of ['nope', 'not now', 'nah', 'neither', 'No', null, '']) assert.deepEqual(readAnswer(no, offered), { none: true }, String(no));
  assert.deepEqual(readAnswer('yes', [SEARCH_CHOICE, 'No']), { choice: SEARCH_CHOICE });
  assert.deepEqual(readAnswer('the gym one', offered), { words: 'the gym one' });
});

test('a spoken "yes" to "search Spotify for it?" searches what they asked for; "nope" plays nothing', async () => {
  const yes = rig({ answer: 'yes' });
  await yes.said('play my workout playlist');
  assert.equal(yes.searched().at(-1), 'workout playlist');
  const nope = rig({ answer: 'nope' });
  assert.deepEqual(await nope.said('play my workout playlist'), { ok: true, text: 'Left it: nothing played' });
  assert.equal(nope.fake.state.playing, '');
  assert.ok(!nope.searched().includes('nope'));
});

test('"play my girl", a song: one of theirs sharing a word isn\'t played, and no question; the song is searched by its name', () => {
  const rows = [{ name: 'Girl Power', type: 'playlist', by: 'krish' }, { name: 'Daylist', type: 'playlist', by: 'Spotify' }];
  assert.equal(decideOwn(rankOwn(rows, ownedPhrase('my girl'), { owner: 'krish' })).play, undefined);
  assert.deepEqual(decideOwn(rankOwn(rows, ownedPhrase('my girl'), { owner: 'krish' })).closest, []);
  assert.equal(decideOwn(rankOwn(rows, ownedPhrase('my daylist'), { owner: 'krish' })).play?.name, 'Daylist', 'a name said whole, Spotify\'s made for them');
  assert.equal(decideOwn(rankOwn(rows, ownedPhrase('my girl power playlist'), { owner: 'krish' })).play?.name, 'Girl Power');
});

test('Spotify\'s own lists in their library count as theirs; an emoji name is itself only', () => {
  const rows = [{ name: 'Your Top Songs 2026', type: 'playlist', by: 'Spotify' }, { name: 'Top Hits', type: 'playlist', by: 'a friend' }];
  const ranked = rankOwn(rows, ownedPhrase('my top songs playlist'), { owner: 'krish' });
  assert.equal(ranked[0].item.name, 'Your Top Songs 2026');
  const emoji = [{ name: '🔥', type: 'playlist', by: 'krish' }, { name: '🍾', type: 'playlist', by: 'krish' }];
  assert.deepEqual(rankOwn(emoji, ownedPhrase('my party playlist'), { owner: 'krish', kept: '🔥' }).map((entry) => entry.score), [1, 0]);
});

test('a "pause" said while it looked: nothing is pressed after, and nothing asked', async () => {
  const { said, fake, asked } = rig();
  let calls = 0;
  const original = fake.answers.snapshot;
  // The next command comes in as the library is read.
  let runner;
  fake.answers.snapshot = () => (++calls === 2 && runner?.(), original());
  const first = said('play my relax playlist');
  runner = () => void said('volume 20');
  assert.equal((await first), null);
  assert.deepEqual(fake.state.pressed, []);
  assert.deepEqual(asked, []);
});

test('after "Search Spotify", a result left to pick goes to the assistant as that search, not as "my …"', async () => {
  const { said, asked } = rig({ answer: SEARCH_CHOICE });
  // A search whose top result can't be pressed: no rows, no Top result.
  await said('play my workout playlist');
  const handed = asked.find((entry) => entry.ran);
  assert.equal(handed.ran, 'Play workout playlist on Spotify');
  assert.equal(handed.options.pick, true);
});

test('one list shown by both the library and a search is one choice, not two', () => {
  const twice = [{ name: 'Relax / upbeat', type: 'playlist', by: 'krish' }, { name: 'Relax / upbeat', type: 'playlist', by: 'krish', from: 'search' }];
  assert.equal(decideOwn(rankOwn(twice, ownedPhrase('my relax playlist'), { owner: 'krish' })).play?.name, 'Relax / upbeat');
});

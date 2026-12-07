/**
 * The phone's cards, round 2 (2026-12-07), the server and Mac side: cards only when asked (their music, their timers
 * and list), the music card (what's playing on the Mac, its buttons, Music's album pictures), and "your Mac is doing
 * X" with its steps and a Stop that reaches the Mac doing it.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { mediaAsked, tasksAsked, taskCards, TASK_CARDS, weatherAsked, workLabel, COMPUTER_TOOLS, calendarAsked } from '../desktop/src/main/work-cards.js';
import { biggerArt, createArtwork, createNowPlaying, mediaOf, NOW_PLAYING_JXA } from '../desktop/src/main/now-playing.js';
import { cardOf, cardsOf, checkedChat } from '../desktop/src/main/chat-archive.js';
import { createConversation } from '../desktop/src/main/conversation.js';
import { createCloudLink, parseCloudLink } from '../desktop/src/main/cloud-link.js';
import { createRemoteHands } from '../desktop/src/main/remote-hands.js';
import { createWebGateway } from '../desktop/src/main/web-gateway.js';

const AT = '2026-12-07T15:00:00.000Z';
const tick = () => new Promise((resolve) => setImmediate(resolve));
const until = async (check, ms = 3000) => {
  const end = Date.now() + ms;
  while (!check()) {
    if (Date.now() > end) throw new Error('timed out');
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
};

// --- 1. Cards only when asked: the words that ask ---

test('music is asked about when the words name it, or are a word to the player with no other app in them', () => {
  const yes = ['play Purple Rain', 'Jester, play some Gunna on Spotify', 'pause', 'resume the music', 'skip this song', 'next song', 'go back a song',
    'what’s playing', "what's playing right now?", 'what song is this', 'who sings this', 'turn the music up', 'turn the music down', 'put on my workout playlist',
    'I want to listen to Drake', 'can you play Snow Patrol', 'stop the music', 'what am I listening to', 'skip', 'louder on Spotify', 'play the next episode of my podcast on Spotify'];
  const no = ['play the next episode on Hulu', 'play chess with me', 'pause the timer', 'play twenty questions', 'what’s the weather', 'play the video',
    'what’s playing on Netflix', 'what’s playing at the movies tonight', 'turn up the brightness', 'resume my download', 'set a timer for 5 minutes',
    'play the alarm sound', 'skip the intro', 'put on a movie', 'open YouTube and play lofi', 'what’s on my calendar', 'how are you', ''];
  for (const words of yes) assert.equal(mediaAsked(words), true, words);
  for (const words of no) assert.equal(mediaAsked(words), false, words);
  // The first round's slip, kept fixed: a song's name isn't the sky.
  assert.equal(weatherAsked('play Purple Rain'), false);
  assert.equal(calendarAsked('play Purple Rain'), false);
});

test('their timers, reminders or list are asked about directly; one set, cancelled or a note’s list isn’t', () => {
  const asked = {
    'what timers do I have': 'timer', 'how long is left on my timer': 'timer', 'how much time is left?': 'timer', 'is my pasta timer done?': 'timer',
    'what are my reminders': 'reminder', 'do I have any reminders?': 'reminder', 'what’s on my to-do list': 'task', 'what do I have to do today': 'task',
    "what's on my list": 'task', 'show me my tasks': 'task'
  };
  for (const [words, type] of Object.entries(asked)) assert.deepEqual(tasksAsked(words), { type }, words);
  for (const words of ['set a timer for 10 minutes', 'cancel my timer', 'remind me to call mom at 5', 'what’s on my shopping list', 'add milk to my list',
    'what’s on my calendar', 'timer', 'stop the timer', 'snooze that reminder', 'what’s the weather']) assert.equal(tasksAsked(words), null, words);
});

test('the task cards asked for: timers soonest first, reminders with a time, the list, at most four', () => {
  const list = {
    timers: [{ id: 't2', text: 'Tea', due: 300 }, { id: 't1', text: 'Pasta', due: 100 }],
    open: [
      { id: 'a', text: 'Call the dentist', due: 1000 },
      { id: 'b', text: 'Buy stamps' },
      { id: 'c', text: 'Pay rent', due: 2000, allDay: true },
      ...Array.from({ length: 6 }, (_, i) => ({ id: `r${i}`, text: `Thing ${i}`, due: 3000 + i }))
    ]
  };
  assert.deepEqual(taskCards(list, { type: 'timer' }), [{ kind: 'task', id: 't1', type: 'timer', text: 'Pasta' }, { kind: 'task', id: 't2', type: 'timer', text: 'Tea' }]);
  assert.deepEqual(taskCards(list, { type: 'reminder' }).map((card) => card.id), ['a', 'r0', 'r1', 'r2']);
  const tasks = taskCards(list, { type: 'task' });
  assert.equal(tasks.length, TASK_CARDS);
  assert.deepEqual(tasks.slice(0, 3).map((card) => [card.id, card.type]), [['a', 'reminder'], ['b', 'task'], ['c', 'task']]);
  assert.deepEqual(taskCards({}, { type: 'timer' }), []);
  // Each passes cardOf as a line's other card, as they're kept.
  assert.deepEqual(cardsOf(tasks), tasks);
});

test('a computer task’s work is named by the task itself; the tools that are one', () => {
  assert.equal(workLabel('use_computer', { task: 'play Gunna on Spotify.' }), 'Play Gunna on Spotify');
  assert.equal(workLabel('use_browser', { task: 'find flights to Boston' }), 'Find flights to Boston');
  assert.equal(workLabel('use_computer', { task: 'Jester, play gunna on spotify' }), 'Play gunna on spotify');
  assert.equal(workLabel('use_computer', {}, { computer: 'Mac' }), 'Working on your Mac');
  assert.equal(workLabel('use_computer', { task: 'x'.repeat(300) }).length, 80);
  assert.deepEqual([...COMPUTER_TOOLS].sort(), ['use_browser', 'use_computer']);
});

// --- 2. The music card: what's playing, as it's read and kept ---

test('what the Mac’s script says is the music card’s: seconds, a state, the volume, an https picture', () => {
  const spotify = mediaOf(JSON.stringify({ app: 'spotify', state: 'playing', title: 'Rodeo Dr', artist: 'Gunna', album: 'One of Wun', duration: 182000, position: 61.234, volume: 72.6, art: 'https://i.scdn.co/image/abc' }));
  assert.deepEqual(spotify, { app: 'spotify', title: 'Rodeo Dr', artist: 'Gunna', album: 'One of Wun', art: 'https://i.scdn.co/image/abc', state: 'playing', position: 61.2, duration: 182, volume: 73 });
  const music = mediaOf({ app: 'music', state: 'paused', title: 'Purple Rain', artist: 'Prince', album: 'Purple Rain', duration: 520.5, position: 600, volume: 40, art: null });
  assert.equal(music.state, 'paused');
  assert.equal(music.duration, 520.5);
  assert.equal(music.position, 520.5);
  assert.equal('art' in music, false);
  assert.equal(mediaOf({ app: 'music', state: 'fast forwarding', title: 'X' }).state, 'playing');
  assert.equal(mediaOf({ app: 'spotify', state: 'playing', title: 'X', art: 'http://i.scdn.co/a.jpg' }).art, undefined);
  for (const none of ['null', '', 'not json', null, { app: 'vlc', title: 'X' }, { app: 'music', title: '' }, { app: 'music', title: null, state: 'stopped' }]) assert.equal(mediaOf(none), null, JSON.stringify(none));
});

test('a music card passes cardOf: https art only, its numbers whole or tenths, its Mac an id; a chat keeps it', () => {
  const card = { kind: 'media', app: 'spotify', title: 'Rodeo Dr‮', artist: 'Gunna', state: 'playing', position: 61.26, duration: 182, volume: 140, art: 'https://i.scdn.co/image/abc', at: 1765119600000.4, mac: 'mac-1234abcd', extra: 'x' };
  assert.deepEqual(cardOf(card), { kind: 'media', app: 'spotify', title: 'Rodeo Dr', artist: 'Gunna', art: 'https://i.scdn.co/image/abc', state: 'playing', position: 61.3, duration: 182, volume: 100, at: 1765119600000, mac: 'mac-1234abcd' });
  assert.equal(cardOf({ ...card, art: 'javascript:alert(1)' }).art, undefined);
  assert.equal(cardOf({ ...card, art: 'https://127.0.0.1/a.png' }).art, undefined);
  assert.equal(cardOf({ ...card, mac: 'bad id!' }).mac, undefined);
  assert.equal(cardOf({ ...card, app: 'youtube' }), null);
  assert.equal(cardOf({ ...card, state: 'buffering' }), null);
  assert.equal(cardOf({ ...card, title: 'my password is hunter2' }), null);
  const chat = checkedChat({ id: 'c1', endedAt: Date.parse(AT), lines: [{ who: 'you', text: 'play gunna', at: AT }, { who: 'jester', text: 'Playing.', at: AT, cards: [card, { kind: 'task', id: 't1', type: 'timer', text: 'Pasta' }] }] });
  assert.deepEqual(chat.lines[1].cards.map((one) => one.kind), ['media', 'task']);
});

test('the Mac reads its music with one osascript, never opening an app, and presses its buttons', async () => {
  const runs = [];
  let printed = JSON.stringify({ app: 'spotify', state: 'playing', title: 'Song', duration: 1000, position: 0.5, volume: 50 });
  const music = createNowPlaying({ platform: 'darwin', run: async (file, args, options) => (runs.push({ file, args, options }), printed) });
  assert.deepEqual(await music.now(), { app: 'spotify', title: 'Song', state: 'playing', position: 0.5, duration: 1, volume: 50 });
  assert.equal(runs[0].file, 'osascript');
  assert.deepEqual(runs[0].args.slice(0, 2), ['-l', 'JavaScript']);
  assert.deepEqual(runs[0].args.slice(4), ['now', '', '']);
  // Asked only of what's open: running() is the system's answer, and nothing's launched.
  assert.match(NOW_PLAYING_JXA, /\.running\(\)/);
  assert.doesNotMatch(NOW_PLAYING_JXA, /\.activate\(\)|\.launch\(\)/);
  assert.deepEqual((await music.do('volume', { value: 30, app: 'spotify' })).ok, true);
  assert.deepEqual(runs.at(-1).args.slice(4), ['volume', 'spotify', '30']);
  await music.do('next', { app: 'nope' });
  assert.deepEqual(runs.at(-1).args.slice(4), ['next', '', '']);
  assert.equal((await music.do('eject')).ok, false);
  assert.equal((await music.do('volume', {})).ok, false);
  printed = 'null';
  assert.equal(await music.now(), null);
  assert.deepEqual(await music.do('toggle'), { ok: false, media: null, text: 'Neither Spotify nor Music is open.' });
  // macOS said no (Automation), or it timed out: no card, and nothing thrown.
  const refused = createNowPlaying({ platform: 'darwin', run: async () => { throw new Error('Not authorized to send Apple events to Spotify. (-1743)'); } });
  assert.equal(await refused.now(), null);
  assert.equal((await refused.do('toggle')).ok, false);
  // Not a Mac: none.
  assert.equal(await createNowPlaying({ platform: 'linux', run: async () => printed }).now(), null);
});

test('Music’s album picture is looked up once an album, within two seconds, big, https only', async () => {
  const asked = [];
  let answer = { results: [{ artworkUrl100: 'https://is1-ssl.mzstatic.com/image/thumb/Music/ab/cd/100x100bb.jpg' }] };
  const artwork = createArtwork({ fetchImpl: async (url, options) => (asked.push({ url, options }), { ok: true, text: async () => JSON.stringify(answer) }) });
  const song = { app: 'music', title: 'Purple Rain', artist: 'Prince', album: 'Purple Rain', state: 'playing' };
  assert.equal((await artwork.of(song)).art, 'https://is1-ssl.mzstatic.com/image/thumb/Music/ab/cd/600x600bb.jpg');
  assert.equal((await artwork.of({ ...song, title: 'Let’s Go Crazy' })).art, 'https://is1-ssl.mzstatic.com/image/thumb/Music/ab/cd/600x600bb.jpg');
  assert.equal(asked.length, 1);
  assert.equal(asked[0].url, 'https://itunes.apple.com/search?term=Prince%20Purple%20Rain&entity=album&limit=1');
  assert.ok(asked[0].options.signal);
  // Spotify's own picture, and a song with neither artist nor album, are left as they are.
  const spotify = { app: 'spotify', title: 'X', artist: 'Y', art: 'https://i.scdn.co/image/abc', state: 'playing' };
  assert.equal(await artwork.of(spotify), spotify);
  assert.deepEqual(await artwork.of({ app: 'music', title: 'Voice memo', state: 'playing' }), { app: 'music', title: 'Voice memo', state: 'playing' });
  assert.equal(asked.length, 1);
  // Not https, nothing found, or Apple out of reach: no picture, kept as none.
  answer = { results: [{ artworkUrl100: 'http://example.com/100x100bb.jpg' }] };
  assert.equal((await artwork.of({ ...song, album: 'Other' })).art, undefined);
  const failing = createArtwork({ fetchImpl: async () => { throw new Error('timeout'); } });
  assert.equal((await failing.of(song)).art, undefined);
  assert.equal(biggerArt('https://a.example/x/100x100bb.png'), 'https://a.example/x/600x600bb.png');
});

// --- 3 and 4. A Mac linked to his server: its music, its task's steps, its Stop ---

const KEY = 'cards2-server-test-key-0123';
async function rig(t, mac = {}) {
  const steps = [];
  const hands = createRemoteHands({ onStep: (chat, step, computer) => steps.push([chat, step, computer]), adopt: () => 'front' });
  const gateway = createWebGateway({
    key: KEY,
    port: 0,
    onMessage: async () => null,
    onStorage: async () => null,
    onConnect: (client) => client.role === 'mac' && hands.join(client),
    onClose: (client) => hands.leave(client),
    onOther: (client, frame) => hands.frame(client, frame)
  });
  const port = await gateway.ready;
  const did = [];
  const link = createCloudLink({
    link: parseCloudLink(`http://127.0.0.1:${port}/?key=${KEY}`),
    device: { id: 'mac-abcdef12', name: 'Krish’s MacBook Pro' },
    onVoice: () => undefined,
    onPlay: () => undefined,
    handsState: () => ({ running: true, asking: false, abilities: {} }),
    idleSeconds: () => 1,
    onHands: async (frame) => {
      did.push(frame);
      if (mac[frame.op]) return mac[frame.op](frame);
      throw new Error(`Not something the Mac does: ${frame.op}`);
    }
  });
  t.after(() => {
    link.close();
    gateway.close();
  });
  await until(() => hands.connected);
  return { hands, link, did, steps };
}

test('the server asks the Mac what’s playing, and presses its buttons there; an older Mac has no card', async (t) => {
  const playing = { app: 'spotify', title: 'Rodeo Dr', artist: 'Gunna', state: 'playing', position: 3, duration: 180, volume: 60 };
  const { hands, did } = await rig(t, {
    'media-now': () => playing,
    'media-do': (frame) => ({ ok: true, media: { ...playing, state: frame.action === 'toggle' ? 'paused' : 'playing', volume: frame.action === 'volume' ? frame.value : 60 } })
  });
  assert.deepEqual(await hands.media('phone-1'), { ok: true, media: playing, mac: { id: 'mac-abcdef12', name: 'Krish’s MacBook Pro' } });
  assert.equal(did.at(-1).op, 'media-now');
  const paused = await hands.media('mac-abcdef12', { op: 'toggle', app: 'spotify', exact: true });
  assert.equal(paused.media.state, 'paused');
  assert.deepEqual([did.at(-1).op, did.at(-1).action, did.at(-1).app], ['media-do', 'toggle', 'spotify']);
  assert.equal((await hands.media('mac-abcdef12', { op: 'volume', value: 25 })).media.volume, 25);
  // The card's own Mac gone: never another's music in its place.
  assert.equal(await hands.media('mac-gone', { op: 'next', exact: true }), null);
  assert.equal(hands.which('', 'phone-1').id, 'mac-abcdef12');
});

test('a Mac from before the music card says it doesn’t know: no card, nothing thrown', async (t) => {
  const { hands } = await rig(t);
  assert.equal(await hands.media(''), null);
  assert.equal(await hands.media('', { op: 'toggle' }), null);
  assert.equal(await createRemoteHands().media(''), null);
});

test('a Mac’s task’s steps go up at most twice a second, the newest never lost, to the chat whose task it is', async (t) => {
  const { link, steps } = await rig(t);
  for (const step of ['Open Spotify', 'Click Search', 'Type “Gunna”', 'Click “Play Gunna”']) link.step({ task: 'Play Gunna on Spotify', step });
  await until(() => steps.length >= 2);
  await new Promise((resolve) => setTimeout(resolve, 650));
  assert.deepEqual(steps.map(([, step]) => step.step), ['Open Spotify', 'Click “Play Gunna”']);
  assert.equal(steps[0][0], 'front');
  assert.equal(steps[0][1].task, 'Play Gunna on Spotify');
  assert.equal(steps[0][2].id, 'mac-abcdef12');
  assert.equal(link.step({ step: '' }), false);
});

test('Stop reaches the Mac named, and only it', async (t) => {
  const { hands, did } = await rig(t, { set: (frame) => ({ ok: frame.change?.stop === true }) });
  assert.deepEqual(await hands.stop('mac-abcdef12'), { ok: true });
  assert.deepEqual(did.at(-1).change, { stop: true });
  const before = did.length;
  const gone = await hands.stop('mac-other');
  assert.equal(gone.ok, false);
  assert.equal(did.length, before);
});

test('steps are taken plain and not in a flood on the server', () => {
  const steps = [];
  let clock = 1000;
  const hands = createRemoteHands({ onStep: (chat, step) => steps.push([chat, step.step]), adopt: () => 'front', now: () => clock });
  const mac = { id: 1, device: { id: 'mac-1', name: 'Mac' }, send: () => undefined };
  hands.join(mac);
  hands.frame(mac, { t: 'hands-step', task: 't', step: 'Click\u0000 “Play”‮' });
  hands.frame(mac, { t: 'hands-step', step: 'too soon' });
  clock += 300;
  hands.frame(mac, { t: 'hands-step', step: '   ' });
  hands.frame(mac, { t: 'hands-step', step: 'x'.repeat(400) });
  assert.deepEqual(steps.map(([chat]) => chat), ['front', 'front']);
  assert.equal(steps[0][1], 'Click “Play”');
  assert.equal(steps[1][1].length, 140);
});

// --- The conversation: the cards a turn asks for go on his line ---

function jester({ chat = async () => ({ say: 'Okay.', do: '' }), list = { timers: [], open: [] }, media = null, run = null } = {}) {
  const entries = [];
  const works = [];
  let clock = Date.parse(AT);
  const asked = [];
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
    commands: { knows: async (text) => !!run && /^play\b/i.test(text), risky: async () => false, run: async () => ({ outcome: run ? await run() : null }) },
    assistant: { asking: false, running: false, asked: null, answer: () => undefined, cancel: () => undefined, async confirm() { return true; }, async inquire() { return null; } },
    tasks: { list: () => list, direct: () => '', touched: () => null, wanted: () => false, asked: () => false },
    show: () => undefined,
    onWork: (work) => works.push(work),
    mediaCard: media ? async (text) => (asked.push(text), media) : null,
    now: () => clock
  });
  return { conversation, entries, works, asked };
}

test('asked what timers are running, his answer carries them as cards', async () => {
  const j = jester({ list: { timers: [{ id: 't1', text: 'Pasta', due: Date.parse(AT) + 60000 }], open: [{ id: 'b', text: 'Buy stamps' }] } });
  await j.conversation.told('what timers do I have?');
  const last = j.entries.at(-1);
  assert.equal(last.who, 'jester');
  assert.deepEqual(last.cards, [{ kind: 'task', id: 't1', type: 'timer', text: 'Pasta' }]);
  // Not asked about them: none.
  await j.conversation.told('how are you');
  assert.equal(j.entries.at(-1).cards, undefined);
});

test('asked what’s playing, the music card goes on his answer; not asked, never', async () => {
  const media = { kind: 'media', app: 'spotify', title: 'Rodeo Dr', state: 'playing', at: 1 };
  const j = jester({ media });
  await j.conversation.told('what song is this?');
  await until(() => j.entries.at(-1).cards);
  assert.deepEqual(j.entries.at(-1).cards, [media]);
  assert.deepEqual(j.asked, ['what song is this?']);
  await j.conversation.told('what’s the capital of France');
  await new Promise((resolve) => setTimeout(resolve, 30));
  assert.equal(j.entries.at(-1).cards, undefined);
  assert.equal(j.asked.length, 1);
});

test('a song asked for is read a moment after his task plays it, and put on what he said of it', async () => {
  const media = { kind: 'media', app: 'spotify', title: 'Rodeo Dr', state: 'playing', at: 1 };
  const j = jester({ media, run: async () => ({ ok: true, text: 'Playing Gunna.' }) });
  const began = Date.now();
  await j.conversation.told('play Gunna on Spotify');
  assert.equal(j.works.at(-1).state, 'done');
  assert.equal(j.works[0].label, 'Play Gunna on Spotify');
  await until(() => j.entries.at(-1).cards?.some((card) => card.kind === 'media'), 4000);
  assert.ok(Date.now() - began >= 1900, 'read after the moment Spotify takes');
  assert.equal(j.entries.at(-1).text, 'Playing Gunna.');
});

// --- main.js's wiring (it needs Electron to run, so it's read) ---

test('main.js routes the phone’s Stop and music to the right Mac, and steps onto the task’s card', () => {
  const main = fs.readFileSync(new URL('../desktop/src/main/main.js', import.meta.url), 'utf8');
  const body = (name) => main.slice(main.indexOf(`function ${name}(`), main.indexOf('\n}\n', main.indexOf(`function ${name}(`)));
  assert.match(main, /case 'jester\/stop':\s*\/\/[^\n]*\n\s*if \(typeof message\.work === 'string' && message\.work\) return stopWork\(/);
  assert.match(main, /case 'jester\/media': \{[^]*?return mediaFor\(asked, SERVER && sender\?\.remote \? viewingOf\(sender\.remote\) : 'local'\)/);
  assert.match(body('stopWork'), /if \(SERVER\) done = remoteHands \? await remoteHands\.stop\(work\.mac\?\.id \|\| ''\)/);
  assert.match(body('stopWork'), /await assistant\.cancel\(\);/);
  assert.match(body('showWork'), /stoppable: true/);
  assert.match(body('showWork'), /if \(stopping && state === 'failed'\) text = 'Stopped';/);
  assert.match(body('mediaFor'), /remoteHands\.media\(mac \|\| key, \{ op, value, app, exact: !!mac \}\)/);
  assert.match(body('mediaFor'), /artwork\.of\(/);
  assert.match(body('mediaFor'), /cardOf\(\{ \.\.\.found, kind: 'media'/);
  assert.match(main, /case 'media-now':\s*return nowPlaying \? nowPlaying\.now\(\) : null;/);
  assert.match(main, /case 'media-do':[^]*?nowPlaying\.do\(String\(frame\.action/);
  assert.match(main, /mediaCard: \(text\) => mediaCardFor\(text, key\),/);
  assert.match(main, /onStep: \(chat, step, computer\) => macStep\(chat, step, computer\),/);
  assert.match(main, /if \(cloudLink\?\.connected && voice\?\.phase === 'thinking' && !voice\.done && voice\.step\) cloudLink\.step\(/);
});

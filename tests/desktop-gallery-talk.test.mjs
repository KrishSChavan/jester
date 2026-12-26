/**
 * Pictures and videos talked about (gallery.js, gallery-screens.js, conversation.js): the real conversation, tools and
 * screens, with a made-up model, search and pages. What a review of 2026-12-26 found is here, each as it happened.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { createConversation } from '../desktop/src/main/conversation.js';
import { createGalleryScreens } from '../desktop/src/main/gallery-screens.js';
import { createGalleries, makeGallery, seenCommand, viewerAsked } from '../desktop/src/main/gallery.js';
import { createTools } from '../desktop/src/main/mcp/tools.js';
import { HERMES_TOOLS } from '../desktop/src/main/hermes-tools.js';

const VIDEOS = [1, 2, 3].map((n) => ({ from: 'youtube', video: `HXJx8j7JpK${n}`, url: `https://www.youtube.com/watch?v=HXJx8j7JpK${n}`, title: `Video ${n}`, channel: 'Howcast', length: '3:01', thumb: `https://i.ytimg.com/vi/HXJx8j7JpK${n}/hqdefault.jpg` }));
const PICTURES = [1, 2, 3].map((n) => ({ url: `https://a.example/${n}`, title: `Picture ${n}`, thumb: `https://a.example/${n}.jpg` }));

let ids = 0;
/** What his model writes, and the tools it calls. */
const says = (text, ...calls) => {
  const made = calls.map(([name, input = {}]) => ({ id: `t${(ids += 1)}`, name, input }));
  return { text, calls: made, content: [...(text ? [{ type: 'text', text }] : []), ...made.map((call) => ({ type: 'tool_use', ...call }))] };
};

/**
 * Him, on a Mac with no server: `window` his window's page, in front of the user or not; `small` the small viewer.
 * `ran`: what reached the computer (the music, an app).
 */
function him({ script = [], chat = null, slow = null, aloud = null, screen = () => ({ ok: true }) } = {}) {
  const lines = [];
  const said = [];
  const ran = [];
  const searched = [];
  const sent = [];
  const requests = [];
  const window = { id: 'window' };
  const state = { front: false, viewer: '' };
  const small = {
    get visible() { return !!state.viewer; },
    async ask({ op, n }) {
      sent.push(['viewer', op, n]);
      if (op === 'show') state.viewer = 'grid';
      else if (op === 'open') state.viewer = 'one';
      else if (!state.viewer) return { ok: false };
      else if (op === 'close') state.viewer = '';
      else if (state.viewer === 'grid') return { ok: false, grid: true };
      return screen(op, n);
    }
  };
  let up = false;
  const screens = createGalleryScreens({
    home: () => (state.front ? window : null),
    viewer: () => small,
    post: (page, { ask, op, n }) => {
      sent.push(['window', op, n]);
      const done = op === 'open' || up;
      if (op === 'open') up = true;
      if (op === 'close') up = false;
      queueMicrotask(() => screens.did({ ask, ...(done ? screen(op, n) : { ok: false }) }, page));
    }
  });
  const galleries = createGalleries({ send: screens.send });
  const viewer = {
    found(card, { few = false, ...more } = {}) {
      const kept = few && galleries.busy;
      galleries.found(card, { aside: few });
      if (kept) return false;
      return screens.found(card, more).then((done) => void (done?.ok && galleries.told({ id: card.id, open: true, large: false })));
    },
    asked: (text, options) => galleries.asked(text, options),
    turned: (about) => galleries.turned(about),
    act: (asked) => galleries.act(asked)
  };
  const search = (of, found) => async (query) => {
    searched.push(query);
    await slow;
    return { ok: true, text: [`Found for “${query}”:`, ...found.map((one, i) => `${i + 1}. ${one.title}`)].join('\n'), [of]: found };
  };
  const conversation = createConversation({
    chat: chat || (async () => ({ say: 'Hm.', do: '' })),
    speaker: { say: async (line) => (said.push(line), aloud?.(line)), stop() {} },
    memory: {
      add: (who, text, more = {}) => void lines.push({ who, text, at: new Date().toISOString(), ...more }),
      attach: (card) => {
        const last = lines.at(-1);
        if (last?.who !== 'jester') return false;
        last.cards = [...(last.cards || []), card];
        return true;
      },
      take: () => true,
      current: (most = Infinity) => lines.slice(-most).map((line) => ({ ...line })),
      idleFor: () => null,
      startNew: () => []
    },
    recollections: { keep: async () => undefined, relevant: () => [], asked: () => [] },
    knowsYou: () => false,
    commands: {
      knows: async (text) => !!galleries.asked(text) || /^(?:pause|next|skip|resume|find the video on my desktop)$/i.test(text),
      risky: async () => false,
      run: async (text, _said, _context, { shows } = {}) => {
        const seen = shows && seenCommand(text);
        if (seen) return { outcome: { ok: true, text: 'Here are some.', gallery: makeGallery(seen.of, seen.query, seen.of === 'videos' ? VIDEOS : PICTURES), untrusted: true } };
        ran.push(text);
        return { outcome: { ok: true, text: 'Done.' } };
      },
      videos: search('videos', VIDEOS),
      pictures: search('pictures', PICTURES),
      viewer
    },
    assistant: { asking: false, running: false, asked: null, answer() {}, cancel() {}, confirm: async () => true, inquire: async () => null },
    abilities: () => ({ computer: 'Mac', chrome: true, web: true }),
    show: () => undefined,
    ...(chat ? {} : { brain: { ready: async () => true, ask: async (request) => {
      requests.push(request);
      const next = script.shift();
      if (!next) throw new Error('nothing more to say');
      if (request.onText && next.text) request.onText(next.text);
      return next;
    } } }),
    ways: { lines: () => [], find: () => '', set: async () => ({ ok: false }) },
    log: () => undefined
  });
  return { hear: (text) => conversation.told(text), lines, said, ran, searched, sent, state, galleries, viewer, requests,
    results: () => requests.flatMap((request) => (Array.isArray(request.messages?.at(-1)?.content) ? request.messages.at(-1).content : [])).map((block) => String(block.content || '')) };
}
const videosUp = () => makeGallery('videos', 'tie a tie', VIDEOS);

// --- Which screen ---

test('a video in his window is paused there with another app in front; one opened in the viewer closes it first', async () => {
  const j = him();
  j.state.front = true;
  await j.viewer.found(videosUp());
  await j.hear('play the first one');
  j.state.front = false;
  await j.hear('pause');
  assert.deepEqual(j.sent, [['window', 'open', 1], ['window', 'pause', undefined]]);
  assert.equal(j.galleries.open, true);
  await j.hear('play the second one');
  assert.deepEqual(j.sent.slice(2), [['viewer', 'open', 2], ['window', 'close', undefined]], 'never two at once');
  await j.hear('close that');
  assert.deepEqual(j.sent.at(-1), ['viewer', 'close', undefined]);
  assert.deepEqual(j.ran, []);
});

test('on the server, it’s asked of the page it’s on; one closed by hand elsewhere says nothing of it; a page gone is let go', async () => {
  const [phone, web] = [{ id: 'phone', role: 'page' }, { id: 'web', role: 'page' }];
  let pages = [phone, web];
  let voice = phone;
  const sent = [];
  const box = createGalleryScreens({ server: true, pages: () => pages, voice: () => voice, deviceOf: (page) => page.id, askMac: async (_mac, { op }) => (sent.push(['mac', op]), { ok: op === 'open' || op === 'show' }), post: (page, message) => {
    sent.push([page.id, message.op]);
    queueMicrotask(() => box.did({ ask: message.ask, ok: true }, page));
  } });
  const card = videosUp();
  await box.send({ op: 'open', card, n: 1 });
  voice = web;
  await box.send({ op: 'pause', card });
  assert.deepEqual(sent, [['phone', 'open'], ['phone', 'pause']]);
  assert.equal(box.told('closed', { page: web }), false);
  assert.equal(box.told('closed', { page: phone }), true);
  // Its own Mac's small viewer: the phone is put away for it, and the viewer's asked from then on.
  await box.send({ op: 'open', card, n: 1 });
  voice = { id: 'mac', role: 'mac' };
  sent.length = 0;
  await box.send({ op: 'open', card, n: 2 });
  await box.send({ op: 'pause', card });
  assert.deepEqual(sent, [['mac', 'open'], ['web', 'close'], ['mac', 'pause']]);
  box.told('opened', { page: phone });
  pages = [web];
  sent.length = 0;
  assert.deepEqual(await box.send({ op: 'pause', card }), { ok: false }, 'nobody says it’s up');
  assert.deepEqual(sent, [['mac', 'pause']], 'never a page that’s gone');
});

// --- The music's ---

test('with only the small viewer’s row up, “pause” and “skip” are the music’s, and “play it” and “close that” are its', async () => {
  const j = him();
  await j.viewer.found(videosUp());
  for (const words of ['pause', 'skip', 'next']) await j.hear(words);
  assert.deepEqual(j.ran, ['pause', 'skip', 'next']);
  assert.deepEqual(j.said, ['Done.', 'Done.', 'Done.']);
  await j.hear('close that');
  assert.deepEqual(j.sent, [['viewer', 'show', undefined], ['viewer', 'close', undefined]]);
  const row = { of: 'videos', count: 3, open: true, large: false };
  assert.deepEqual(viewerAsked('play it', row), { op: 'open', n: 1 });
  for (const said of ['play', 'resume', 'go back', 'full screen']) assert.equal(viewerAsked(said, row), null, said);
});

test('gone back to its row by hand, the first “pause” goes on to the music all the same', async () => {
  const j = him();
  await j.viewer.found(videosUp());
  await j.hear('play the second one');
  j.state.viewer = 'grid';
  await j.hear('pause');
  assert.deepEqual(j.ran, ['pause']);
  assert.equal(j.galleries.asked('pause'), null);
  assert.deepEqual(j.galleries.asked('close that'), { op: 'close' });
});

test('the screen it was on gone, “skip” isn’t used up on finding that out', async () => {
  const j = him();
  await j.viewer.found(videosUp());
  await j.hear('play the second one');
  j.state.viewer = '';
  await j.hear('skip');
  assert.deepEqual(j.ran, ['skip']);
  assert.equal(j.galleries.open, false);
});

// --- What he says ---

test('what was done isn’t said over the video, only written; what the screen has to say of it is said', async () => {
  const j = him();
  await j.viewer.found(videosUp());
  await j.hear('play the second one');
  await j.hear('pause');
  assert.deepEqual(j.said, []);
  assert.deepEqual(j.lines.filter((line) => line.who === 'jester').map((line) => line.text), ['Opened number 2.', 'Paused.']);
  const away = him({ screen: () => ({ ok: true, text: 'That one plays only on news.example, so I opened it there.' }) });
  await away.viewer.found(videosUp());
  await away.hear('play the third one');
  assert.deepEqual(away.said, ['That one plays only on news.example, so I opened it there.']);
});

test('show_found tells his model what the screen said, and never to call what’s refused', async () => {
  const tools = (text) => createTools({ viewer: { found() {}, act: async () => ({ ok: true, text }) } });
  assert.match((await tools('That one plays only on news.example.').call('show_found', { do: 'open', number: 1 })).text, /^That one plays only on news\.example\./);
  assert.doesNotMatch((await tools('').call('show_found', { do: 'open', number: 1 })).text, /stay_quiet/);
});

test('pictures put beside an answer he’d already given are on that line, with nothing more said', async () => {
  const j = him({ script: [says('The red panda lives in the Himalayas.', ['find_pictures', { query: 'red panda', few: true }]), says('')] });
  await j.hear('where do red pandas live?');
  const his = j.lines.filter((line) => line.who === 'jester');
  assert.deepEqual(his.map((line) => [line.text, (line.cards || []).filter((card) => card.kind === 'gallery').length]), [['The red panda lives in the Himalayas.', 1]]);
});

test('pictures nobody asked for don’t put away the video they’re watching; asked for, they do', async () => {
  const j = him({ script: [says('One moment.', ['find_pictures', { query: 'red panda', few: true }]), says('It’s a small bear-like animal.'), says('Let me look.', ['find_pictures', { query: 'red panda' }]), says('There they are.')] });
  await j.viewer.found(videosUp());
  await j.hear('play the first one');
  await j.hear('what’s a red panda?');
  assert.equal(j.state.viewer, 'one');
  assert.deepEqual(j.galleries.asked('pause'), { op: 'pause' }, 'still the one meant');
  await j.hear('show me what they look like');
  assert.equal(j.state.viewer, 'grid');
  assert.equal(j.galleries.current.of, 'pictures');
});

test('called off while he looked, nothing comes up over what they’re doing', async () => {
  let come;
  const slow = new Promise((resolve) => (come = resolve));
  const j = him({ slow, script: [says('Let me look.', ['find_pictures', { query: 'cats' }]), says('Okay.')] });
  const first = j.hear('show me pictures of cats');
  await new Promise((resolve) => setTimeout(resolve, 20));
  const second = j.hear('actually, what’s two plus two?');
  come();
  await Promise.all([first, second]);
  assert.deepEqual(j.sent, []);
  assert.equal(j.galleries.asked('open the first one'), null);
});

test('once other things have been talked of, “it” and “the first one” are his model’s to place; “the second video” is still these', async () => {
  const j = him({ script: [says('All Star, by Smash Mouth.'), says('Playing it now.')] });
  await j.viewer.found(videosUp());
  j.state.viewer = '';
  j.galleries.told({ id: j.galleries.current.id, open: false });
  await j.hear('what’s that song in Shrek?');
  await j.hear('play it');
  assert.equal(j.requests.length, 2, 'his model heard it');
  assert.equal(j.galleries.asked('show me the second one'), null);
  assert.deepEqual(j.galleries.asked('play the second video'), { op: 'open', n: 2 });
  await j.hear('play the second video');
  assert.deepEqual(j.galleries.asked('pause'), { op: 'pause' });
});

// --- A model with no tools ---

test('a model with no tools finds, shows and opens them with words of its own', async () => {
  const j = him({ chat: async ({ text }) => (/find/.test(text) ? { say: 'Let me look.', do: 'find videos of guitar solos' } : { say: '', do: 'play the third one' }) });
  await j.hear('can you find me something on guitar solos?');
  await new Promise((resolve) => setTimeout(resolve, 10));
  assert.deepEqual(j.lines.at(-1).cards?.map((card) => card.kind), ['gallery']);
  assert.deepEqual(j.sent, [['viewer', 'show', undefined]]);
  await j.hear('number two');
  assert.deepEqual(j.sent.at(-1), ['viewer', 'open', 2]);
  await j.hear('hmm, the one at the bottom of the list');
  assert.deepEqual(j.sent.at(-1), ['viewer', 'open', 3]);
  assert.deepEqual(j.ran, []);
});

test('a task for the computer about the user’s own pictures is never a search of the internet', async () => {
  const j = him({ script: [says('Looking.', ['use_computer', { task: 'Find photos of Trisha' }]), says('Found them.')] });
  await j.hear('find the photos of Trisha');
  assert.deepEqual([j.ran, j.searched], [['Find photos of Trisha'], []]);
});

test('what’s searched the internet for, and what’s the user’s own, somewhere of theirs, or a task', () => {
  for (const [said, of, query] of [
    ['find videos of cats', 'videos', 'cats'], ['Show me pictures of golden retrievers.', 'pictures', 'golden retrievers'], ['search the web for pictures of golden retrievers', 'pictures', 'golden retrievers'],
    ['play me a video of a cat', 'videos', 'a cat'], ['find a good video on tying a tie', 'videos', 'tying a tie'], ['find how-to videos on tiling', 'videos', 'how-to tiling'], ['show me some cute pictures of otters', 'pictures', 'cute otters'],
    ['find YouTube videos about black holes', 'videos', 'black holes'], ['show me photos of the Roku projector', 'pictures', 'the Roku projector'], ['find pictures of salt and pepper', 'pictures', 'salt and pepper']
  ]) assert.deepEqual(seenCommand(said), { of, query }, said);
  for (const said of [
    'find photos of Trisha in the Photos app', 'find the photos of Trisha in my Photos app and send them to Mom', 'find photos of the beach trip in Finder', 'find the video on the desktop called demo', 'search for videos of tying a tie on YouTube in Chrome',
    'show pictures on the projector', 'find the video about lab 3 on Canvas', 'find a video on Hulu', 'look for images on this page', 'show the pictures on the desktop', 'show me my pictures of the beach', 'find pictures of my dog', 'find pictures of otters and send one to Mom', 'find a picture of a cat, then set it as the wallpaper',
    'find videos', 'open Notes', 'play Taylor Swift', '', null
  ]) assert.equal(seenCommand(said), null, String(said));
});

// --- As it's said, and as speech writes it down ---

test('said other ways, and as speech is written down', () => {
  const seen = { of: 'videos', count: 6, open: false };
  for (const [said, n] of [['play number to', 2], ['play number too', 2], ['play video won', 1], ['play #2', 2], ['play no. 2', 2], ['play video #2', 2], ['play 2', 2], ['play two', 2], ['yeah, play the third one', 3], ['no, play the third one', 3], ['actually play the last one', 6], ['play the second one again', 2], ['number two', 2], ['the second one', 2], ['the last video', 6]]) assert.deepEqual(viewerAsked(said, seen), { op: 'open', n }, said);
  for (const said of ['play 22', 'play one', 'open one', 'two', 'the first', 'the last']) assert.equal(viewerAsked(said, seen), null, said);
  const playing = { ...seen, open: true };
  for (const [said, op] of [['pause video', 'pause'], ['play video', 'play'], ['resume video', 'play'], ['stop video', 'close'], ['close video', 'close'], ['close the video player', 'close'], ['stop playing', 'close'], ['turn it off', 'close']]) assert.equal(viewerAsked(said, playing)?.op, op, said);
  const later = { ...seen, latest: false };
  for (const said of ['play it', 'play the second one', 'open the first result', 'number two', 'play 2']) assert.equal(viewerAsked(said, later), null, said);
  for (const said of ['play the second video', 'open video 2']) assert.deepEqual(viewerAsked(said, later), { op: 'open', n: 2 }, said);
});

test('with no screen of the user’s, what’s found is said to be found, each with its page; Hermes isn’t offered pictures', async () => {
  const tools = createTools({ pictures: async () => ({ ok: true, text: 'Pictures of “x”:\n1. Picture 1\n2. Picture 2\n3. Picture 3', pictures: PICTURES }) });
  const found = await tools.call('find_pictures', { query: 'x' });
  assert.match(found.text, /^3 were found\./);
  assert.match(found.text, /2\. Picture 2 <https:\/\/a\.example\/2>/);
  assert.equal(HERMES_TOOLS.includes('find_pictures'), false);
});

// --- What the second review found (2026-12-26) ---

test('“turn it down” is always how loud; “play me the second one”, “play option two” and “play next” are these', () => {
  const up = { of: 'videos', count: 3, open: true };
  for (const seen of [up, { ...up, large: false }]) for (const said of ['turn it down', 'turn that down', 'turn this down a bit', 'put it off']) assert.equal(viewerAsked(said, seen), null, said);
  for (const said of ['play me the second one', 'play me the second video', 'play option two', 'show me option 2']) assert.deepEqual(viewerAsked(said, { ...up, open: false }), { op: 'open', n: 2 }, said);
  assert.deepEqual(viewerAsked('play next', up), { op: 'next' });
  for (const said of ['play me a song', 'play me something', 'play me the second Matrix']) assert.equal(viewerAsked(said, up), null, said);
});

test('music asked for since: “skip” and “pause” are its, “pause the video” still the video’s, until the video’s used again', async () => {
  const j = him({ script: [says('Here’s some jazz.'), says('Skipped.'), says('Paused.')] });
  await j.viewer.found(videosUp());
  await j.hear('play the second one');
  await j.hear('play some jazz on Spotify');
  for (const said of ['skip', 'pause', 'play', 'play it', 'next one']) assert.equal(j.galleries.asked(said), null, said);
  await j.hear('skip');
  assert.equal(j.ran.at(-1), 'skip');
  assert.deepEqual(j.galleries.asked('pause the video'), { op: 'pause' });
  await j.hear('pause the video');
  assert.deepEqual(j.galleries.asked('skip'), { op: 'next' });
});

test('a row still up isn’t what “turn it off” means once other things have been talked of; “close that” still is', () => {
  const row = { of: 'pictures', count: 3, open: true, large: false, latest: false };
  for (const said of ['turn it off', 'hide it', 'clear that', 'stop it']) assert.equal(viewerAsked(said, row), null, said);
  for (const said of ['close that', 'put it away', 'hide the pictures', 'close the gallery']) assert.deepEqual(viewerAsked(said, row), { op: 'close' }, said);
  assert.equal(viewerAsked('turn it off', { of: 'videos', count: 3, open: true, latest: false }), null);
  assert.deepEqual(viewerAsked('stop it', { of: 'videos', count: 3, open: true, latest: false }), { op: 'close' });
});

test('its page gone without a word, “turn it off” goes on to whatever else it means', async () => {
  const j = him();
  await j.viewer.found(videosUp());
  await j.hear('play the second one');
  j.state.viewer = '';
  const before = j.lines.length;
  await j.hear('stop it');
  assert.ok(!j.lines.slice(before).some((line) => /no video open/i.test(line.text)), JSON.stringify(j.lines.slice(before)));
});

test('pictures nobody asked for never take “the second one” from what he’s just said', async () => {
  const j = him({ script: [says('', ['find_pictures', { query: 'small laptops', few: true }]), says('The MacBook Air, the XPS 13 and the Framework. Which one?'), says('The XPS 13 is light.')] });
  await j.hear('what are the best small laptops?');
  for (const said of ['the second one', 'number two', 'show me the second one', 'open the first one']) assert.equal(j.galleries.asked(said), null, said);
  assert.deepEqual(j.galleries.asked('show me the second picture'), { op: 'open', n: 2 });
  await j.hear('the second one');
  assert.equal(j.requests.length, 3, 'his model heard it');
});

test('videos asked for, then pictures beside an answer: each is meant by its own name, by them and by his model', async () => {
  const j = him({ script: [says('It’s a small tree bear.', ['find_pictures', { query: 'red panda', few: true }]), says('')] });
  j.state.front = true;
  await j.viewer.found(videosUp());
  await j.hear('play the first one');
  await j.hear('what’s a red panda?');
  assert.match(j.results().join('\n'), /with your answer in the chat, not up on their screen/);
  assert.deepEqual(j.galleries.asked('play the second video'), { op: 'open', n: 2 });
  assert.deepEqual(j.galleries.asked('show me the second picture'), { op: 'open', n: 2, of: 'pictures' });
  await j.hear('show me the second picture');
  assert.equal(j.galleries.current.of, 'pictures');
  await j.viewer.act({ op: 'open', n: 1, of: 'videos' });
  assert.equal(j.galleries.current.of, 'videos');
  // His model has to say which of the two it means.
  const sent = j.sent.length;
  assert.match((await j.viewer.act({ op: 'open', n: 2, of: '' })).text, /say which of the two/);
  assert.equal(j.sent.length, sent);
});

test('his model’s told of both, so “the one by Howcast” is still one of the videos', async () => {
  const j = him({ script: [says('', ['find_videos', { query: 'tie a tie' }]), says('Three of them.'), says('A small tree bear.', ['find_pictures', { query: 'red panda', few: true }]), says(''), says('Playing it.')] });
  j.state.front = true;
  for (const words of ['find me a video on tying a tie', 'what’s a red panda?', 'put the Howcast one on for me']) await j.hear(words);
  const told = JSON.stringify(j.requests.at(-1));
  assert.match(told, /The videos you really found and showed them last, “tie a tie”/);
  assert.match(told, /The pictures you really found and showed them last, “red panda”/);
});

test('found as they said something else, they’re still in the chat, not lost', async () => {
  let free;
  const talking = new Promise((resolve) => (free = resolve));
  // "Let me look." is still being said when the search is back and they speak again.
  const j = him({ aloud: (line) => (line === 'Let me look.' ? talking : null), script: [says('Let me look.', ['find_videos', { query: 'tie a tie' }]), says('The four-in-hand.')] });
  j.state.front = true;
  const first = j.hear('find me a video on tying a tie');
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(j.galleries.current?.query, 'tie a tie', 'found already');
  const second = j.hear('which knot is easiest?');
  free();
  await Promise.all([first, second]);
  const kept = j.lines.flatMap((line) => line.cards || []).filter((card) => card.kind === 'gallery');
  assert.deepEqual(kept.map((card) => card.query), ['tie a tie']);
});

test('a bare “stop”, with nothing of his to stop, pauses the video that’s playing', async () => {
  const j = him();
  await j.viewer.found(videosUp());
  await j.hear('play the second one');
  await j.hear('Jester, stop.');
  assert.deepEqual(j.sent.at(-1), ['viewer', 'pause', undefined]);
  const none = him({ script: [says('Okay.')] });
  await none.viewer.found(videosUp());
  await none.hear('stop');
  assert.deepEqual(none.sent, [['viewer', 'show', undefined]]);
});

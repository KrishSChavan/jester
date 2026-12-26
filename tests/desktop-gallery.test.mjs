/**
 * Pictures and videos as a card (gallery.js): only what's checked is let onto it, each keeps the number it was shown
 * by, and "play the second one" is told from everything else that's said.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { GALLERY_LIVES_MS, GALLERY_MOST, createGalleries, galleryCardOf, makeGallery, viewerAsked } from '../desktop/src/main/gallery.js';

const ID = 'g-abcdef123456';
const picture = (n, more = {}) => ({ n, url: `https://a.example/${n}`, title: `Picture ${n}`, site: 'a.example', thumb: `https://img.example/${n}.jpg`, ...more });
const video = (n, more = {}) => ({ n, url: `https://www.youtube.com/watch?v=aaaaaaaaaa${n}`, title: `Video ${n}`, site: 'YouTube', from: 'youtube', video: `aaaaaaaaaa${n}`, ...more });
const card = (of, items, more = {}) => ({ kind: 'gallery', id: ID, of, query: 'dogs', items, ...more });

// --- The card ---

test('a good card is kept as it is, however many times it’s checked', () => {
  const pictures = card('pictures', [picture(1, { image: 'https://img.example/big.jpg?w=2000&h=1000' }), picture(2)]);
  assert.deepEqual(galleryCardOf(pictures), pictures);
  const videos = card('videos', [video(1, { channel: 'Someone', length: '1:02:03' }), video(2, { live: true }), { n: 3, url: 'https://news.example/v', title: 'Elsewhere', site: 'news.example', thumb: 'https://img.example/3.jpg' }]);
  assert.deepEqual(galleryCardOf(videos), videos);
  assert.deepEqual(galleryCardOf(JSON.parse(JSON.stringify(galleryCardOf(videos)))), videos);
});

test('anything that isn’t a card is nothing', () => {
  for (const odd of [null, undefined, 'x', 7, [], {}, card('songs', [picture(1)]), card('pictures', []), card('pictures', null), card('pictures', 'x'), card('pictures', { length: 3 }), card('pictures', [null, 7, 'x', [], {}]), { ...card('pictures', [picture(1)]), kind: 'sources' }]) assert.equal(galleryCardOf(odd), null, JSON.stringify(odd));
  for (const id of ['', 'x', 'g-', 'g-ABCDEF', 'g-abc', `g-${'a'.repeat(40)}`, 'g-abcdef"><img>', '../g-abcdef', 7, null, ['g-abcdef123456'], { toString: () => ID }]) assert.equal(galleryCardOf(card('pictures', [picture(1)], { id })), null, String(id));
});

test('no address on a card is a script, a data: one, or on this computer or its network', () => {
  const bad = ['javascript:alert(1)', 'JavaScript:alert(1)', 'data:text/html,<script>1</script>', 'data:image/png;base64,AAAA', 'file:///etc/hosts', 'blob:https://a.example/x', 'https://localhost/a', 'https://127.0.0.1/a', 'https://2130706433/a', 'https://[::1]/a', 'https://192.168.1.1/a', 'https://printer.local/a', 'https://db.internal/a', 'https://me:pw@a.example/a', '//a.example/a', '', null, 7, {}, ['https://a.example/a']];
  for (const address of bad) {
    assert.equal(galleryCardOf(card('pictures', [picture(1, { url: address })])), null, `page ${address}`);
    assert.equal(galleryCardOf(card('pictures', [picture(1, { thumb: address })])), null, `small picture ${address}`);
    assert.equal('image' in galleryCardOf(card('pictures', [picture(1, { image: address })])).items[0], false, `picture ${address}`);
    assert.equal('thumb' in galleryCardOf(card('videos', [video(1, { thumb: address })])).items[0], false, `video's picture ${address}`);
  }
  // A picture over plain http would be blocked on his website; its page can be, since it's opened in a browser.
  assert.equal(galleryCardOf(card('pictures', [picture(1, { thumb: 'http://a.example/a.jpg' })])), null);
  assert.equal(galleryCardOf(card('pictures', [picture(1, { url: 'http://a.example/a' })])).items.length, 1);
});

test('a whole picture may have a long address, as sites make them, but not an endless or a broken one', () => {
  const image = (value) => galleryCardOf(card('pictures', [picture(1, { image: value })])).items[0].image;
  const long = `https://img.example/a.jpg?sig=${'a'.repeat(1500)}`;
  assert.equal(image(long), long);
  for (const odd of [`https://img.example/a.jpg?${'a'.repeat(3000)}`, 'https://img.example/a.jpg?a b', 'https://img.example/a.jpg?a\nb', 'https://img.example/a.jpg?a\u0000b', `https://127.0.0.1/a.jpg?${'a'.repeat(900)}`, `https://me:pw@img.example/a.jpg?${'a'.repeat(900)}`]) assert.equal(image(odd), undefined, odd.slice(0, 60));
});

test('a video plays only from a site and an id of the known shape, else it’s opened where it is', () => {
  const kept = (more) => galleryCardOf(card('videos', [video(1, more)])).items[0];
  for (const more of [{ from: 'evil' }, { from: 'constructor' }, { from: '__proto__' }, { from: ['youtube'] }, { from: null }, { video: 'short' }, { video: 'aaaaaaaaaa1?autoplay=1' }, { video: '../../x' }, { video: '' }, { video: ['aaaaaaaaaa1'] }, { video: null }]) {
    assert.ok(!('from' in kept(more)) && !('video' in kept(more)), JSON.stringify(more));
  }
  for (const [from, id] of [['vimeo', '76979871'], ['dailymotion', 'x8abc12'], ['tiktok', '7656539267723758879']]) assert.deepEqual([kept({ from, video: id }).from, kept({ from, video: id }).video], [from, id]);
  for (const length of ['99', '1:2', '1:02:03:04', '<b>1:02</b>', 7, ['1:02'], null]) assert.equal('length' in kept({ length }), false, String(length));
  assert.equal('live' in kept({ live: 'yes' }), false);
});

test('titles are plain, short words; one that holds a secret isn’t kept; nothing else rides along', () => {
  const one = galleryCardOf(card('pictures', [picture(1, { title: ` A \u202egnp.exe\n${'x'.repeat(400)}`, onclick: 'alert(1)', html: '<b>', __proto__: { a: 1 } })])).items[0];
  assert.equal(one.title.length, 160);
  assert.match(one.title, /^A gnp\.exe x+$/);
  assert.deepEqual(Object.keys(one).sort(), ['n', 'site', 'thumb', 'title', 'url']);
  assert.equal(galleryCardOf(card('pictures', [picture(1, { title: 'my password is hunter2' })])).items[0].title, 'a.example');
  assert.equal(galleryCardOf(card('pictures', [picture(1, { title: { a: 1 }, site: 7, url: 'https://www.b.example/x' })])).items[0].title, 'b.example');
  assert.deepEqual(Object.keys(galleryCardOf(card('pictures', [picture(1)], { more: 'x', query: 'q'.repeat(500) }))).sort(), ['id', 'items', 'kind', 'of', 'query']);
});

test('each keeps the number it was shown by when one before it is dropped, and there are twelve at most', () => {
  const kept = galleryCardOf(card('pictures', [picture(1, { thumb: 'data:x' }), picture(2), picture(3)]));
  assert.deepEqual(kept.items.map((item) => item.n), [2, 3]);
  assert.deepEqual(galleryCardOf(kept), kept, 'and still does when it’s checked again');
  const many = galleryCardOf(card('pictures', Array.from({ length: 1000 }, (_, i) => picture(i + 1))));
  assert.equal(many.items.length, GALLERY_MOST);
  const same = galleryCardOf(card('pictures', [picture(1), picture(1), picture(0), picture(99), picture(1.5), picture('2')]));
  assert.equal(new Set(same.items.map((item) => item.n)).size, same.items.length);
  assert.ok(same.items.every((item) => Number.isInteger(item.n) && item.n >= 1 && item.n <= GALLERY_MOST));
});

test('a gallery is made of what a search found, numbered as the search’s words number it', () => {
  const made = makeGallery('videos', 'how to tie a tie', [
    { from: 'youtube', video: 'HXJx8j7JpKY', url: 'https://www.youtube.com/watch?v=HXJx8j7JpKY', title: 'Windsor', channel: 'defragmenteur', length: '3:01', views: 5, thumb: 'https://i.ytimg.com/vi/HXJx8j7JpKY/hqdefault.jpg', live: false },
    { from: '', video: '', url: 'javascript:alert(1)', title: 'No', thumb: '' },
    { from: '', video: '', url: 'https://www.news.example/v', title: 'Elsewhere', channel: '', length: '', thumb: '' }
  ]);
  assert.match(made.id, /^g-[a-z\d]{12}$/);
  assert.deepEqual(made.items, [
    { n: 1, url: 'https://www.youtube.com/watch?v=HXJx8j7JpKY', title: 'Windsor', site: 'YouTube', thumb: 'https://i.ytimg.com/vi/HXJx8j7JpKY/hqdefault.jpg', from: 'youtube', video: 'HXJx8j7JpKY', channel: 'defragmenteur', length: '3:01' },
    { n: 3, url: 'https://www.news.example/v', title: 'Elsewhere', site: 'news.example' }
  ]);
  for (const nothing of [[], null, undefined, 'x', [null], [{ url: 'x' }]]) assert.equal(makeGallery('pictures', 'x', nothing), null);
  assert.notEqual(makeGallery('pictures', 'x', [picture(1)]).id, makeGallery('pictures', 'x', [picture(1)]).id);
});

// --- What's asked of it ---

const VIDEOS = { of: 'videos', count: 6, open: false };
const PLAYING = { of: 'videos', count: 6, open: true };
const PICTURES = { of: 'pictures', count: 6, open: false };
const LOOKING = { of: 'pictures', count: 6, open: true };

test('asked for one of them, whichever way it’s said', () => {
  for (const [said, n] of [
    ['play the second one', 2], ['Play the second one.', 2], ['play the 2nd video', 2], ['play number 3', 3], ['play number three', 3], ['play video 4', 4], ['play video number four', 4], ['watch the last one', 6],
    ['start the first one', 1], ['put on the third one', 3], ['Hey Jester, play the fifth one please', 5], ['okay now play the first video', 1], ['can you play the second one for me', 2], ['could you please play the second one', 2],
    ['play the second one please, Jester', 2], ['play the second one now, please', 2], ['I want to watch the third one', 3], ['let’s watch the first one', 1], ['show me the fourth clip', 4], ['play that second one', 2], ['play the first', 1], ['open result 2', 2], ['can I watch the second one', 2], ['play number 9', 9]
  ]) assert.deepEqual(viewerAsked(said, VIDEOS), { op: 'open', n }, said);
  for (const [said, n] of [['show me the third picture', 3], ['open picture 2', 2], ['see the first photo', 1], ['let me see the second one', 2], ['zoom in on the last image', 6], ['enlarge the third one', 3], ['pull up photo number five', 5], ['can i see the second one', 2]]) assert.deepEqual(viewerAsked(said, PICTURES), { op: 'open', n }, said);
  assert.deepEqual(viewerAsked('play it', VIDEOS), { op: 'open', n: 1 });
  assert.deepEqual(viewerAsked('watch the video', VIDEOS), { op: 'open', n: 1 });
});

test('with one of them up: closed, paused, on to the next, back, bigger', () => {
  for (const [said, op] of [
    ['close it', 'close'], ['close the video', 'close'], ['Close that, please.', 'close'], ['stop the video', 'close'], ['stop playing it', 'close'], ['take it down', 'close'], ['get rid of it', 'close'], ['hide the player', 'close'],
    ['pause', 'pause'], ['pause it', 'pause'], ['pause the video', 'pause'], ['play', 'play'], ['resume', 'play'], ['keep playing', 'play'], ['play the video', 'play'], ['continue', 'play'],
    ['next', 'next'], ['next one', 'next'], ['next video please', 'next'], ['play the next one', 'next'], ['skip this one', 'next'], ['skip', 'next'], ['go back', 'back'], ['previous video', 'back'], ['play the previous one', 'back'],
    ['full screen', 'bigger'], ['make it bigger', 'bigger'], ['make it full screen', 'bigger'], ['play the second one', 'open']
  ]) assert.equal(viewerAsked(said, PLAYING)?.op, op, said);
  for (const [said, op] of [['close the picture', 'close'], ['close the gallery', 'close'], ['put it away', 'close'], ['next picture', 'next'], ['show me the next one', 'next'], ['back', 'back'], ['make that larger', 'bigger']]) assert.equal(viewerAsked(said, LOOKING)?.op, op, said);
});

test('music, tabs, apps, timers, scenes and talk are never taken for it, with one up or not', () => {
  const said = [
    'play some music', 'play the second Matrix', 'play the second song', 'play my relax playlist', 'play the next song', 'next song', 'next track', 'skip this song', 'skip this track', 'pause the music', 'pause Spotify', 'resume the music', 'stop the music', 'play Taylor Swift', 'play the last album', 'play the first song on that album',
    'open the second tab', 'close the tab', 'close this tab', 'close the first tab', 'go back to the last page', 'next tab', 'go to the third tab', 'open the last email', 'open a new tab',
    'close Spotify', 'close the app', 'close the window', 'open Notes', 'open the first app', 'make the window bigger', 'make the text bigger', 'put the window away', 'hide everything', 'quit Safari',
    'start the timer', 'stop the timer', 'pause the timer', 'start a two minute timer', 'start the first timer', 'close the timer', 'cancel the second alarm', 'stop the alarm', 'resume the timer', 'set a timer for three minutes',
    'turn off the lights', 'turn off the projector', 'movie time', 'good night', 'start movie mode', 'play movie night', 'turn it up', 'turn the volume down', 'put on the lights',
    'stop', 'stop it Jester I mean the music', 'wait', 'hold on', 'never mind', 'what’s the second one about', 'who made the first one', 'is the second one any good', 'see you later', 'let me see', 'show me', 'show me more', 'find me another video', 'play the second one on the projector', 'play the second one on the TV', 'send the first one to Mom', 'save the second picture',
    'the next one is on Tuesday', 'I’ll go back to work', 'call me back', 'what’s next', 'next week', 'next Friday', 'play chess', 'let’s play a game', 'play it cool', 'open one', '', '   ', 'x'.repeat(300)
  ];
  assert.ok(said.length >= 60);
  for (const seen of [VIDEOS, PLAYING, PICTURES, LOOKING]) for (const one of said) assert.equal(viewerAsked(one, seen), null, `${one} (${seen.of}${seen.open ? ', one up' : ''})`);
  for (const odd of [null, undefined, 7, {}]) assert.equal(viewerAsked(odd, PLAYING), null);
});

test('with none of them up, only being asked for one is taken; pictures aren’t paused or played', () => {
  for (const said of ['next', 'back', 'go back', 'pause', 'play', 'close it', 'skip', 'full screen', 'make it bigger', 'resume', 'continue']) for (const seen of [VIDEOS, PICTURES]) assert.equal(viewerAsked(said, seen), null, said);
  for (const said of ['pause', 'play', 'resume', 'play it', 'stop it', 'continue']) assert.equal(viewerAsked(said, LOOKING), null, said);
});

// --- Which one's meant, and where it's done ---

function rig(answer = async () => ({ ok: true })) {
  let at = 1000;
  const sent = [];
  const galleries = createGalleries({ send: (asked) => (sent.push(asked), answer(asked)), now: () => at });
  return { galleries, sent, later: (ms) => { at += ms; } };
}
const SIX = galleryCardOf(card('videos', [1, 2, 3, 4, 5, 6].map((n) => video(n))));

test('“the second one” is of the last found, for a while; one up now is up until it’s closed', async () => {
  const { galleries, sent, later } = rig();
  assert.equal(galleries.asked('play the second one'), null, 'nothing found yet');
  assert.equal((await galleries.act({ op: 'open', n: 2 })).ok, false);
  galleries.found(SIX);
  assert.deepEqual(galleries.asked('play the last one'), { op: 'open', n: 6 });
  assert.equal(galleries.asked('pause'), null);
  assert.deepEqual(await galleries.act({ op: 'open', n: 2 }), { ok: true, text: '' });
  assert.deepEqual(sent, [{ op: 'open', card: SIX, n: 2 }]);
  assert.equal(galleries.open, true);
  later(GALLERY_LIVES_MS * 4);
  assert.deepEqual(galleries.asked('pause'), { op: 'pause' }, 'a film’s still up');
  await galleries.act({ op: 'close' });
  assert.equal(galleries.open, false);
  assert.ok(galleries.asked('play the second one'));
  later(GALLERY_LIVES_MS + 1);
  assert.equal(galleries.asked('play the second one'), null);
  assert.equal(galleries.current, null);
});

test('done only when the screen says so; no screen, or one that fails, is said and never thrown', async () => {
  for (const answer of [async () => null, async () => ({ ok: false }), async () => { throw new Error('gone'); }, () => { throw new Error('gone'); }]) {
    const { galleries } = rig(answer);
    galleries.found(SIX);
    assert.deepEqual(await galleries.act({ op: 'open', n: 2 }), { ok: false, gone: true, text: 'I couldn’t get the video up on a screen here.' });
    assert.equal(galleries.open, false);
  }
  const { galleries, sent } = rig(async () => ({ ok: false, text: 'That one won’t play here.' }));
  galleries.found(SIX);
  assert.equal((await galleries.act({ op: 'open', n: 2 })).text, 'That one won’t play here.');
  assert.deepEqual(await galleries.act({ op: 'open', n: 9 }), { ok: false, text: 'There are only 6 of them.' });
  assert.equal(sent.length, 1, 'one that isn’t there is never asked of a screen');
});

test('when the screen it was up on is gone, “pause” isn’t taken for it for ever after', async () => {
  let answer = { ok: true };
  const { galleries } = rig(async () => answer);
  galleries.found(SIX);
  await galleries.act({ op: 'open', n: 1 });
  answer = { ok: false, text: 'I couldn’t pause it from here.' };
  await galleries.act({ op: 'pause' });
  assert.equal(galleries.open, true, 'still there, and said why');
  answer = { ok: false };
  assert.deepEqual(await galleries.act({ op: 'pause' }), { ok: false, gone: true, text: 'There’s no video open on this screen now.' });
  assert.equal(galleries.asked('pause'), null);
});

test('a new one is a few, whole on the screen at once', () => {
  const found = Array.from({ length: 20 }, (_, i) => ({ url: `https://a.example/${i}`, title: `Picture ${i}`, thumb: `https://a.example/${i}.jpg`, image: `https://a.example/${i}.png` }));
  assert.deepEqual(makeGallery('pictures', 'hats', found).items.map((item) => item.n), [1, 2, 3, 4, 5, 6]);
});

test('opened or closed by hand, it’s known; an older one opened again is the one meant', () => {
  const { galleries } = rig();
  galleries.found(SIX);
  galleries.told({ id: ID, open: true });
  assert.equal(galleries.open, true);
  galleries.told({ id: 'g-another1', open: false });
  assert.equal(galleries.open, true, 'another’s being closed says nothing of this one');
  galleries.told({ id: ID, open: false });
  assert.equal(galleries.open, false);
  const older = galleryCardOf(card('pictures', [picture(1), picture(2)], { id: 'g-older12' }));
  galleries.told({ id: 'g-older12', open: true });
  assert.equal(galleries.current.id, ID, 'one it isn’t shown is left');
  galleries.told({ id: 'g-older12', open: true, card: older });
  assert.equal(galleries.current.id, 'g-older12');
  assert.deepEqual(galleries.asked('next picture'), { op: 'next' });
});

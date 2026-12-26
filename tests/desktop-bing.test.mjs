/**
 * What's read off a search page (bing.js): Bing's results, pictures and videos and YouTube's search, from pieces of
 * their real pages (2026-12-25, tests/fixtures/search, trackers taken out), and pages made up to be awkward.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { bingVideos, decoded, pictureResults, resultAddress, videoOf, walled, webResults, words, youtubeResults } from '../desktop/src/main/bing.js';

const fixture = (name) => fs.readFileSync(new URL(`./fixtures/search/${name}`, import.meta.url), 'utf8');
const YOUTUBE = JSON.parse(fixture('youtube-videos.json'));
/** YouTube's search page as it's sent: its data in a script, with what else a search gives round the videos. */
const youtubePage = (videos, more = []) => `<!DOCTYPE html><html><head><script>var ytcfg={"CAPTCHA_LABEL":"captcha"};</script></head><body><script>var ytInitialData = ${JSON.stringify({ contents: { sectionListRenderer: { contents: [...more, ...videos.map((videoRenderer) => ({ videoRenderer }))] } } })};</script></body></html>`;
const link = (to) => `https://www.bing.com/ck/a?!&amp;&amp;p=0&amp;u=a1${Buffer.from(to).toString('base64url')}&amp;ntb=1`;
const result = (to, title, said = '') => `<li class="b_algo" data-id><h2><a href="${link(to)}">${title}</a></h2><div class="b_caption"><p class="b_lineclamp2">${said}</p></div></li>`;

test('Bing’s results: each one’s own address, title and words, its ads and “Read more” left out', () => {
  const got = webResults(fixture('bing-web.html'));
  assert.deepEqual(got.map((one) => one.url), [
    'https://en.wikipedia.org/wiki/2026_FIFA_World_Cup',
    'https://www.usatoday.com/story/sports/soccer/worldcup/2026/07/19/spain-beats-argentina-to-win-2026-world-cup/90976818007/',
    'https://en.wikipedia.org/wiki/2026_FIFA_World_Cup_final',
    'https://worldcupwiki.com/2026-fifa-world-cup-final/'
  ]);
  assert.equal(got[0].title, '2026 FIFA World Cup - Wikipedia');
  assert.match(got[0].snippet, /^The 2026 FIFA World Cup\[A\] was the 23rd .* contested by …$/);
  assert.equal(got[1].snippet, 'Jul 19, 2026 · Spain dashed Lionel Messi and Argentina\'s hopes of defending their title by winning the 2026 World Cup.');
});

test('a result with no address of its own, or one seen already, is left; ten at most', () => {
  const page = [result('https://a.example/1', 'One'), result('https://a.example/1', 'One again'), result('javascript:alert(1)', 'No'), result('file:///etc/hosts', 'No'), result('https://www.bing.com/maps', 'Bing’s own'), '<li class="b_algo"><h2>No link</h2></li>', '<li class="b_algo"><h2><a href="https://b.example/">Plain link</a></h2></li>'].join('\n');
  assert.deepEqual(webResults(page), [{ url: 'https://a.example/1', title: 'One', snippet: '' }, { url: 'https://b.example/', title: 'Plain link', snippet: '' }]);
  assert.equal(webResults(Array.from({ length: 30 }, (_, i) => result(`https://a.example/${i}`, `N${i}`)).join('')).length, 10);
});

test('Bing’s own links are opened up; anything that isn’t the web is nothing', () => {
  assert.equal(resultAddress(link('https://a.example/x?a=1&b=2')), 'https://a.example/x?a=1&b=2');
  assert.equal(resultAddress('https://a.example/x?a=1&amp;b=2'), 'https://a.example/x?a=1&b=2');
  for (const href of ['', 'javascript:alert(1)', '/search?q=x', link('data:text/html,x'), link('not an address'), 'https://www.bing.com/ck/a?u=a1%%%', 'https://www.bing.com/ck/a?u=b2abc']) assert.equal(resultAddress(href), '', href);
  assert.equal(resultAddress('https://notbing.com/x'), 'https://notbing.com/x');
});

test('words come out plain: no tags or scripts, entities read once, nothing invisible', () => {
  assert.equal(words('<b>Fish</b> &amp; <i>chips</i><script>alert("x")</script><style>p{}</style>'), 'Fish & chips');
  assert.equal(words('one<br>two</p><p>three'), 'one two three');
  assert.equal(words('a\u200bb\u202ec\u0000d'), 'a b c d');
  assert.equal(decoded('&amp;lt;b&amp;gt; &#39;x&#x27; &#0;&#xD800;&nosuch;'), '&lt;b&gt; \'x\' &nosuch;');
  assert.equal(words('x'.repeat(900), 20).length, 20);
  assert.equal(words(null), '');
});

test('Bing’s pictures: the page each is from, the picture itself, and Bing’s small copy', () => {
  const got = pictureResults(fixture('bing-pictures.html'));
  assert.equal(got.length, 4);
  assert.deepEqual(got[0], {
    title: '2-Year-Old Golden Retriever – What You Need to Know - Retriever Advice',
    url: 'https://retrieveradvice.com/2-year-old-golden-retriever/',
    image: 'https://retrieveradvice.com/wp-content/uploads/2022/10/2-Year-Old-Golden-Retriever-1-1.jpg',
    thumb: 'https://ts3.mm.bing.net/th?id=OIP.aqf7pCKEtBJ5fr-AMdNeXQHaE8&pid=15.1'
  });
  assert.match(got[3].image, /^https:\/\/media\.istockphoto\.com\/.*&w=0&k=20/, 'its & read as one');
});

test('a picture not on https is left at its small copy; one with none is left out', () => {
  const tag = (one) => `<a class="iusc" m="${JSON.stringify(one).replace(/"/g, '&quot;')}" href="#"></a>`;
  const thumb = 'https://ts1.mm.bing.net/th?id=1';
  const got = pictureResults([
    tag({ purl: 'https://a.example/', murl: 'http://a.example/a.jpg', turl: thumb, t: 'A' }),
    tag({ purl: 'https://a.example/', murl: 'https://a.example/a.jpg', turl: 'http://a.example/t.jpg', t: 'B' }),
    tag({ purl: 'javascript:alert(1)', murl: 'https://a.example/a.jpg', turl: `${thumb}2`, t: 'C' }),
    tag({ purl: 'https://a.example/', murl: 'https://a.example/a.jpg', turl: thumb, t: 'A again' }),
    '<a class="iusc" m="{not json"></a>', '<a class="iusc"></a>'
  ].join(''));
  assert.deepEqual(got, [{ title: 'A', url: 'https://a.example/', image: '', thumb }]);
});

test('Bing’s videos, whichever site they’re on: title, who made it, how long', () => {
  const got = bingVideos(fixture('bing-videos.html'));
  assert.deepEqual(got.map((one) => [one.from, one.video, one.title, one.channel, one.length]), [
    ['youtube', 'z1Zo8c6l8QI', 'How to Tie a Tie Perfectly Every Single Time Quick Tie Knot Tutorial for Men & Women', 'Stylish-Scarf1', '0:16'],
    ['tiktok', '7656539267723758879', 'How to Tie a Tie Like a Gentleman: Step-by-Step Guide', 'treybryantstyle', '0:53'],
    ['youtube', 'C1qzT62xuIA', 'Easiest Way to Tie a Tie Step by Step How to Tie a Tie Perfectly Every Time', 'Stylish-Scarf1', '0:16']
  ]);
  assert.ok(got.every((one) => /^https:\/\/ts\d\.mm\.bing\.net\//.test(one.thumb)));
  const page = `<div mmeta="{&quot;pgurl&quot;:&quot;https://news.example/v/1&quot;}"><a aria-label="A long one from Example News · Duration: 1 hour 2 minutes 3 seconds · uploaded by Someone · Click to play."></a></div>`;
  assert.deepEqual(bingVideos(page), [{ from: '', video: '', url: 'https://news.example/v/1', title: 'A long one', channel: 'Someone', length: '1:02:03', thumb: '' }]);
});

test('YouTube’s videos, in its order: each one once, no shorts shelf, channel, playlist or ad', () => {
  const got = youtubeResults(youtubePage([...YOUTUBE, YOUTUBE[0]], [
    { channelRenderer: { channelId: 'UC1', title: { simpleText: 'A channel' } } },
    { playlistRenderer: { playlistId: 'PL1', title: { simpleText: 'A playlist' } } },
    { promotedVideoRenderer: { videoId: 'adadadadada', title: { simpleText: 'An ad' } } },
    { gridShelfViewModel: { contents: [{ shortsLockupViewModel: { entityId: 'shorts-shelf-item-abcdefghijk' } }] } }
  ]));
  assert.deepEqual(got.map((one) => one.video), ['HXJx8j7JpKY', 'thGMPoX29Vs', '9BMhFmNzw-o']);
  assert.deepEqual(got[0], { from: 'youtube', video: 'HXJx8j7JpKY', url: 'https://www.youtube.com/watch?v=HXJx8j7JpKY', title: 'How to Tie a Tie | Windsor (aka Full Windsor or Double Windsor) | For Beginners', channel: 'defragmenteur', length: '3:01', views: 96938803, when: '11y ago', thumb: 'https://i.ytimg.com/vi/HXJx8j7JpKY/hqdefault.jpg', live: false });
});

test('YouTube live now is marked so; one still to come isn’t; braces and quotes in a title are words', () => {
  const badge = (style, label) => ({ metadataBadgeRenderer: { style, label } });
  const one = (videoId, title, more) => ({ videoId, title: { runs: [{ text: title }] }, ...more });
  const got = youtubeResults(youtubePage([
    one('aaaaaaaaaaa', 'News {live} "now" \\ }', { viewCountText: { runs: [{ text: '1,234' }, { text: ' watching' }] }, badges: [badge('BADGE_STYLE_TYPE_LIVE_NOW', 'LIVE')] }),
    one('bbbbbbbbbbb', 'Also live', { badges: [badge('BADGE_STYLE_TYPE_SIMPLE', '4K')], thumbnailOverlays: [{ thumbnailOverlayTimeStatusRenderer: { style: 'LIVE' } }] }),
    one('ccccccccccc', 'A premiere', { thumbnailOverlays: [{ thumbnailOverlayTimeStatusRenderer: { style: 'UPCOMING' } }] }),
    one('bad id', 'No'), one('ddddddddddd', '')
  ]));
  assert.deepEqual(got.map((video) => [video.title, video.live, video.length, video.views]), [['News {live} "now" \\ }', true, '', null], ['Also live', true, '', null], ['A premiere', false, '', null]]);
});

test('pages of another shape, or cut short, give nothing and never throw', () => {
  for (const read of [webResults, pictureResults, bingVideos, youtubeResults]) for (const page of ['', null, undefined, '<html></html>', '<li class="b_algo', '"videoRenderer":{"videoId":"aaaaaaaaaaa"', 'mmeta="{"', '{'.repeat(5000)]) assert.deepEqual(read(page), []);
});

test('which video an address is, on each site that can be played here', () => {
  for (const [url, from, video] of [
    ['https://www.youtube.com/watch?v=HXJx8j7JpKY&t=5', 'youtube', 'HXJx8j7JpKY'],
    ['https://youtu.be/HXJx8j7JpKY?si=x', 'youtube', 'HXJx8j7JpKY'],
    ['https://m.youtube.com/shorts/HXJx8j7JpKY', 'youtube', 'HXJx8j7JpKY'],
    ['https://www.youtube.com/live/HXJx8j7JpKY', 'youtube', 'HXJx8j7JpKY'],
    ['https://music.youtube.com/watch?v=HXJx8j7JpKY', 'youtube', 'HXJx8j7JpKY'],
    ['https://vimeo.com/76979871', 'vimeo', '76979871'],
    ['https://www.dailymotion.com/video/x8abc12', 'dailymotion', 'x8abc12'],
    ['https://www.tiktok.com/@a.b/video/7656539267723758879', 'tiktok', '7656539267723758879']
  ]) assert.deepEqual(videoOf(url), { from, video }, url);
  for (const url of ['https://www.youtube.com/@channel', 'https://www.youtube.com/playlist?list=x', 'https://www.youtube.com/watch?v=short', 'https://evil.example/watch?v=HXJx8j7JpKY', 'https://youtube.com.evil.example/watch?v=HXJx8j7JpKY', 'https://vimeo.com/channels/staffpicks', 'not one', null]) assert.equal(videoOf(url), null, String(url));
});

test('a page asking for proof of a person is known; one that only has nothing to show isn’t', () => {
  for (const page of ['<h1>One last step</h1> Please solve the challenge below to continue', 'Our systems have detected unusual traffic from your computer network', '<form action="https://consent.youtube.com/save">', 'Please complete the CAPTCHA', 'Access Denied']) assert.equal(walled(page), true, page);
  assert.equal(walled('<p>There are no results for <strong>asdkjh</strong></p>'), false);
  assert.equal(walled(youtubePage([])), false, 'YouTube has “captcha” in every page’s settings');
});

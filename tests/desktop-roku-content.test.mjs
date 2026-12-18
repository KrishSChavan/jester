import test from 'node:test';
import assert from 'node:assert/strict';
import {
  BY_APP_ID, DEFAULT_USER_AGENT, PROVIDERS, cacheKey, deepLink, defaultMediaType, normTitle, parseUrl, profileName,
  providerFor, resolveWatch, splitApp, stripPlace, wikidataLookup,
} from '../desktop/src/main/roku-content.js';

/**
 * Recorded-shape Wikidata answers, written from what rokukit/content/wikidata.py reads (query.search[].title, then
 * entities[qid].labels.en.value and claims[prop][].mainsnak.datavalue.value), with the ids its own tests use.
 * Nothing here reaches the network.
 */
const ENDGAME_DISNEY = 'b39aa962-be56-4b09-a536-98617031717f';
const MODERN_FAMILY_HULU = '883c414c-34a3-4fcc-b50a-0ad5a184c977';
const snak = (value) => [{ mainsnak: { snaktype: 'value', property: 'P', datavalue: { value, type: typeof value === 'string' ? 'string' : 'wikibase-entityid' } }, type: 'statement', rank: 'normal' }];

const ENTITIES = {
  Q23781155: { type: 'item', id: 'Q23781155', labels: { en: { language: 'en', value: 'Avengers: Endgame' } }, claims: {
    P31: snak({ 'entity-type': 'item', 'numeric-id': 11424, id: 'Q11424' }), P577: snak({ time: '+2019-04-22T00:00:00Z', precision: 11 }),
    P13902: snak(`entity-${ENDGAME_DISNEY}`), P345: snak('tt4154796'), P1651: snak('Tdv4l-t90Ag') } },
  Q3001: { type: 'item', id: 'Q3001', labels: { en: { language: 'en', value: 'Trailer Only Film' } }, claims: {
    P31: snak({ id: 'Q11424' }), P1651: snak('abcdefghijk') } },
  Q107000000: { type: 'item', id: 'Q107000000', labels: { en: { language: 'en', value: 'Glass Onion: A Knives Out Mystery' } }, claims: {
    P31: snak({ id: 'Q11424' }), P577: snak({ time: '+2022-09-10T00:00:00Z' }), P1874: snak('81458416') } },
  Q2001: { type: 'item', id: 'Q2001', labels: { en: { language: 'en', value: 'Modern Family' } }, claims: {
    P31: snak({ id: 'Q5398426' }), P577: [...snak({ time: '+2010-01-01T00:00:00Z' }), ...snak({ time: '+2009-09-23T00:00:00Z' })],
    P1874: snak('70143792'), P6467: snak(MODERN_FAMILY_HULU), P13902: snak('not-a-uuid') } },
  Q2002: { type: 'item', id: 'Q2002', labels: { en: { language: 'en', value: 'Modern Love' } }, claims: {
    P31: snak({ id: 'Q5398426' }), P8055: snak('B07D7K4QJX') } },
  Q4001: { type: 'item', id: 'Q4001', labels: { en: { language: 'en', value: 'Plex Film' } }, claims: {
    P31: snak({ id: 'Q11424' }), P11460: snak('5d776b59ad5437001f79c6f8') } },
};
const SEARCH = {
  'avengers: endgame': ['Q23781155'], 'glass onion': ['Q107000000'], 'glass onion: a knives out mystery': ['Q107000000'], 'modern family': ['Q2002', 'Q2001'],
  'trailer only film': ['Q3001'], 'plex film': ['Q4001'],
};

/** A fetch that answers as Wikidata's Action API would, and records what it was asked. */
function fakeWikidata({ search = SEARCH, entities = ENTITIES } = {}) {
  const calls = [];
  const fetch = async (url, init) => {
    calls.push({ url: new URL(url), init });
    const q = new URL(url).searchParams;
    const json = q.get('action') === 'query'
      ? { batchcomplete: '', query: { searchinfo: { totalhits: 1 }, search: (search[q.get('srsearch').split(' haswbstatement')[0].toLowerCase()] || []).map((title, i) => ({ ns: 0, title, pageid: 100 + i })) } }
      : { entities: Object.fromEntries(q.get('ids').split('|').map((id) => [id, entities[id] || { id, missing: '' }])), success: 1 };
    return { ok: true, status: 200, json: async () => json };
  };
  return { fetch, calls };
}

function memoryCache() {
  const kept = new Map();
  return { kept, get: async (key) => kept.get(key), set: async (key, value) => { kept.set(key, value); } };
}

test('words: a trailing app is split off, a place dropped, titles with on/in kept whole (words.py cases)', () => {
  const cases = {
    'Modern Family on Hulu': ['Modern Family', 'hulu'],
    'Modern Family on Hulu on the projector': ['Modern Family', 'hulu'],
    'modern family in hulu': ['modern family', 'hulu'],
    'Murder on the Orient Express on Disney Plus': ['Murder on the Orient Express', 'disney'],
    'The Office on HBO Max': ['The Office', 'max'],
    'Glass Onion on the Netflix app': ['Glass Onion', 'netflix'],
    'Heat on Amazon Prime Video': ['Heat', 'prime'],
  };
  for (const [words, [title, provider]] of Object.entries(cases)) {
    const [got, app] = splitApp(words);
    assert.deepEqual([got, app && app.provider], [title, provider], words);
  }
  for (const words of ['Murder on the Orient Express', 'Lost in Space', 'Shame on You', 'Live on Broadway', 'Sleepless in Seattle', 'Modern Family']) {
    assert.deepEqual(splitApp(words), [words, null], words);
  }
  assert.deepEqual(splitApp('Modern Family on the projector'), ['Modern Family', null]);
  assert.deepEqual(splitApp('Live on Pluto TV'), ['Live', { provider: null, name: 'Pluto TV', app_id: '74519' }]);
  assert.equal(stripPlace('  Modern   Family on my big screen on the roku '), 'Modern Family');
  for (const said of ['Krish', "Krish's profile", 'the Krish profile', 'Krish’s profile']) assert.equal(profileName(said), 'Krish');
});

test('providers: the table names apps, URLs parse as the script parses them, ids are checked', () => {
  assert.deepEqual(['hulu', 'netflix', 'disney'].map((k) => [PROVIDERS[k].name, PROVIDERS[k].app_id]), [['Hulu', '2285'], ['Netflix', '12'], ['Disney+', '291097']]);
  assert.equal(BY_APP_ID['2285'].key, 'hulu');
  assert.equal(providerFor('Disney Plus').key, 'disney');
  assert.equal(providerFor('291097').key, 'disney');
  assert.equal(providerFor('HBO Max').key, 'max');
  assert.equal(providerFor('blockbuster'), null);
  const urls = {
    'https://www.netflix.com/title/81458416': ['netflix', '81458416', null],
    'https://www.netflix.com/gb/title/80057281?s=i': ['netflix', '80057281', null],
    'https://www.netflix.com/watch/80117291': ['netflix', '80117291', 'episode'],
    [`https://www.disneyplus.com/browse/entity-${ENDGAME_DISNEY}`]: ['disney', ENDGAME_DISNEY, null],
    [`https://www.disneyplus.com/en-gb/play/${ENDGAME_DISNEY.toUpperCase()}`]: ['disney', ENDGAME_DISNEY, null],
    [`https://www.hulu.com/series/modern-family-${MODERN_FAMILY_HULU}`]: ['hulu', MODERN_FAMILY_HULU, 'series'],
    'https://www.amazon.com/gp/video/detail/B0B8TP7Y9V/ref=x': ['prime', 'B0B8TP7Y9V', null],
    'https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=1': ['youtube', 'dQw4w9WgXcQ', null],
    'https://youtu.be/dQw4w9WgXcQ': ['youtube', 'dQw4w9WgXcQ', null],
    'https://open.spotify.com/playlist/37i9dQZF1DXcBWIGoYBM5M?si=1': ['spotify', 'spotify:playlist:37i9dQZF1DXcBWIGoYBM5M', 'playlist'],
    'https://www.paramountplus.com/shows/video/abcdefghijABCDEFGHIJ0123456789_x/': ['paramount', 'abcdefghijABCDEFGHIJ0123456789_x', null],
    'https://tubitv.com/movies/100012345/some-film': ['tubi', '100012345', 'movie'],
  };
  for (const [url, want] of Object.entries(urls)) {
    const got = parseUrl(url);
    assert.deepEqual(got && [got.provider, got.content_id, got.media_type], want, url);
  }
  assert.equal(parseUrl('https://example.com/watch?v=dQw4w9WgXcQ'), null);
  assert.equal(deepLink(PROVIDERS.netflix, '81458416', 'movie'), '/launch/12?contentId=81458416&mediaType=movie');
  assert.equal(deepLink(PROVIDERS.disney, '1HqwiEcje6Nj', 'movie'), null, 'a legacy Disney+ id does not work on Roku');
  assert.equal(defaultMediaType(PROVIDERS.hulu, 'series'), 'series');
  assert.equal(defaultMediaType(PROVIDERS.hulu, null), 'movie');
  assert.equal(defaultMediaType(PROVIDERS.paramount, 'show'), 'series');
  assert.equal(defaultMediaType(PROVIDERS.youtube, 'movie'), null);
  assert.equal(defaultMediaType(PROVIDERS.spotify, null), null);
});

test('Wikidata: one type-filtered search, one entity fetch, a generic User-Agent; ids transformed and checked', async () => {
  const { fetch, calls } = fakeWikidata();
  const items = await wikidataLookup('Avengers: Endgame', { fetch });
  assert.equal(calls.length, 2);
  const [search, ents] = calls.map((c) => c.url.searchParams);
  assert.equal(calls[0].url.origin + calls[0].url.pathname, 'https://www.wikidata.org/w/api.php');
  assert.deepEqual([search.get('action'), search.get('list'), search.get('format'), search.get('srlimit')], ['query', 'search', 'json', '5']);
  assert.equal(search.get('srsearch'), 'Avengers: Endgame haswbstatement:P31=Q11424|P31=Q24869|P31=Q506240|P31=Q202866|P31=Q5398426|P31=Q1259759|P31=Q526877|P31=Q63952888|P31=Q117467246');
  assert.deepEqual([ents.get('action'), ents.get('ids'), ents.get('props'), ents.get('languages')], ['wbgetentities', 'Q23781155', 'claims|labels', 'en']);
  assert.equal(calls[0].init.headers['User-Agent'], DEFAULT_USER_AGENT);
  assert.ok(calls[0].init.signal instanceof AbortSignal);
  assert.equal(items[0].ids.disney.content_id, ENDGAME_DISNEY, '"entity-" is stripped');
  assert.equal(items[0].year, 2019);
  assert.equal(items[0].kind, 'movie');
  const plex = await wikidataLookup('Plex Film', { fetch });
  assert.equal(plex[0].ids.plex.content_id, 'vod:/library/metadata/5d776b59ad5437001f79c6f8');
  assert.deepEqual(await wikidataLookup('nothing here', { fetch }), []);
});

test('"Modern Family on Hulu on the projector" → Hulu\'s series id, the show\'s first year, from Wikidata', async () => {
  const { fetch, calls } = fakeWikidata();
  const got = await resolveWatch('Modern Family on Hulu on the projector', { fetch, userAgent: 'Test/1' });
  assert.deepEqual(got, { provider: 'hulu', app_id: '2285', content_id: MODERN_FAMILY_HULU, media_type: 'series', title: 'Modern Family', year: 2009, source: 'wikidata' });
  assert.equal(calls.length, 2, 'one search and one entity fetch');
  assert.equal(calls[0].url.searchParams.get('srsearch').split(' haswbstatement')[0], 'Modern Family');
  assert.equal(calls[0].init.headers['User-Agent'], 'Test/1');
});

test('with no app named, the exact title beats a higher search rank, and the first app in the table wins a tie', async () => {
  const { fetch } = fakeWikidata();
  // "Modern Love" (Prime) is the first hit; "Modern Family" lists Netflix and Hulu, and a bad Disney+ id that is dropped.
  const got = await resolveWatch('modern family', { fetch });
  assert.equal(got.title, 'Modern Family');
  assert.equal(got.provider, 'netflix');
  assert.equal(got.media_type, 'series');
  // With the projector's apps unknown here (a phone's watch), the others found go too, for the phone to pick from
  // as roku.py does: the best it has installed, or the one already open with the same title.
  // Hulu's the same show (the same item, the same title); Prime's "Modern Love" is neither.
  assert.deepEqual(got.alternatives?.map((one) => [one.provider, one.item === got.item, one.matches === true]), [['hulu', true, true], ['prime', false, false]]);
  assert.equal(got.matches, true);
  const hulu = await resolveWatch('modern family', { fetch, installed: ['2285', '837'] });
  assert.equal(hulu.provider, 'hulu', 'an app the projector has beats one it lacks');
  assert.equal(hulu.alternatives, undefined, 'with its apps known, the pick is made here');
  const absent = await resolveWatch('Glass Onion', { fetch, installed: ['2285'] });
  assert.deepEqual(absent, { none: true, provider: 'netflix', app_id: '12', name: 'Netflix', title: 'Glass Onion', why: "Glass Onion is on Netflix, which isn't installed on the projector." });
});

test('a found answer is cached by title and provider; asking again needs no lookup; a broken cache is ignored', async () => {
  const { fetch, calls } = fakeWikidata();
  const cache = memoryCache();
  const first = await resolveWatch('Glass Onion: A Knives Out Mystery', { fetch, cache });
  assert.equal(first.content_id, '81458416');
  assert.equal(cache.kept.get(cacheKey('Glass Onion: A Knives Out Mystery', 'netflix')).content_id, '81458416');
  assert.equal(cacheKey('Law & Order', 'hulu'), 'hulu|law and order');
  assert.equal(normTitle('  Glass Onion: A Knives  Out Mystery '), 'glass onion a knives out mystery');
  const before = calls.length;
  const again = await resolveWatch('glass onion a knives out mystery on netflix', { fetch, cache });
  assert.equal(calls.length, before, 'no network for a cached title');
  assert.deepEqual(again, { provider: 'netflix', app_id: '12', content_id: '81458416', media_type: 'movie', title: 'Glass Onion: A Knives Out Mystery', year: 2022, source: 'cache' });
  // A search that only came close ("Glass Onion" → the full title) isn't kept under the words said.
  const close = memoryCache();
  await resolveWatch('Glass Onion', { fetch, cache: close });
  assert.equal(close.kept.size, 0);
  const broken = { get() { throw new Error('disk'); }, set: async () => { throw new Error('disk'); } };
  assert.equal((await resolveWatch('Glass Onion', { fetch, cache: broken })).content_id, '81458416');
  // A cache hit for another app isn't used when an app is named.
  const other = memoryCache();
  other.kept.set(cacheKey('Modern Family', 'netflix'), { content_id: '70143792', media_type: 'series', title: 'Modern Family' });
  assert.equal((await resolveWatch('Modern Family on Hulu', { fetch, cache: other })).source, 'wikidata');
});

test('a trailer is never the answer, and nothing found says so with the app named when one was', async () => {
  const { fetch } = fakeWikidata();
  assert.deepEqual(await resolveWatch('Trailer Only Film', { fetch }), { none: true, title: 'Trailer Only Film', why: "I couldn't find where Trailer Only Film streams." });
  assert.deepEqual(await resolveWatch('Avengers: Endgame on Hulu', { fetch }), { none: true, provider: 'hulu', app_id: '2285', name: 'Hulu', title: 'Avengers: Endgame', why: "I couldn't find a direct link to Avengers: Endgame on Hulu." });
});

test('no lookup at all for a URL, an app known by name only, YouTube, an app Wikidata has no ids for, or no title', async () => {
  const { fetch, calls } = fakeWikidata();
  assert.deepEqual(await resolveWatch(`https://www.hulu.com/series/modern-family-${MODERN_FAMILY_HULU.toUpperCase()}`, { fetch }),
    { provider: 'hulu', app_id: '2285', content_id: MODERN_FAMILY_HULU, media_type: 'series', title: null, source: 'url' });
  assert.equal((await resolveWatch('https://www.netflix.com/title/81458416', { fetch })).media_type, 'movie');
  assert.deepEqual(await resolveWatch('Live on Pluto TV', { fetch }), { none: true, app_id: '74519', name: 'Pluto TV', title: 'Live', why: "I can't look titles up inside Pluto TV, only open it." });
  const yt = await resolveWatch('lofi beats on YouTube', { fetch });
  assert.equal(yt.none, true);
  assert.equal(yt.provider, 'youtube');
  const max = await resolveWatch('The Last of Us on Max', { fetch });
  assert.deepEqual([max.none, max.provider, max.app_id], [true, 'max', '61322']);
  assert.deepEqual(await resolveWatch('on the projector', { fetch }), { none: true, why: 'Play needs the name of a show or movie.' });
  assert.deepEqual(await resolveWatch('', { fetch }), { none: true, why: 'Play needs the name of a show or movie.' });
  assert.equal(calls.length, 0);
});

test('network trouble never throws: refused, rate-limited, unreachable, unreadable or slow comes back as none', async () => {
  const reply = (status) => async () => ({ ok: status < 400, status, json: async () => ({}) });
  const down = await resolveWatch('Modern Family', { fetch: async () => { throw new TypeError('fetch failed'); } });
  assert.equal(down.none, true);
  assert.equal(down.down, true);
  assert.match(down.why, /couldn't look Modern Family up right now/);
  assert.equal((await resolveWatch('Modern Family', { fetch: reply(429) })).down, true);
  // A 5xx is a plain failure, as the script's content/http.py has it (a RokuError, not retryable): not found, not "down".
  const broken = await resolveWatch('Modern Family', { fetch: reply(503) });
  assert.deepEqual([broken.none, broken.down], [true, undefined]);
  assert.match(broken.why, /Lookup failed \(HTTP 503\)/);
  const refused = await resolveWatch('Modern Family', { fetch: reply(403) });
  assert.equal(refused.down, undefined);
  assert.match(refused.why, /refused the lookup \(HTTP 403\)/);
  const garbled = await resolveWatch('Modern Family', { fetch: async () => ({ ok: true, status: 200, json: async () => { throw new SyntaxError('Unexpected token <'); } }) });
  assert.match(garbled.why, /Unreadable answer/);
  const onHulu = await resolveWatch('Modern Family on Hulu', { fetch: reply(429) });
  assert.deepEqual([onHulu.none, onHulu.provider, onHulu.down], [true, 'hulu', true]);
  assert.match(onHulu.why, /searching inside Hulu/);
  // No fetch at all (null: undefined would fall back to the real one).
  assert.deepEqual(await resolveWatch('Modern Family', { fetch: null }), { none: true, title: 'Modern Family', down: true, why: "I couldn't look Modern Family up right now: the title lookup didn't answer (There is no way to reach Wikidata here.)." });
  // A fetch that never answers (and ignores its abort signal) still gives up at the deadline.
  const started = Date.now();
  let aborted = false;
  const slow = await resolveWatch('Modern Family', { timeoutMs: 60, fetch: (url, init) => { init.signal.addEventListener('abort', () => { aborted = true; }); return new Promise(() => {}); } });
  assert.equal(slow.down, true);
  assert.ok(aborted, 'the request is aborted');
  assert.ok(Date.now() - started < 2000);
  assert.match(slow.why, /didn't answer within/);
});

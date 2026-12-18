/**
 * "Play Modern Family on Hulu" when a phone runs the projector: the server finds the title, because the phone app
 * has no title lookup of its own (phone hands, 2026-12-18). The phone is then sent
 * `['watch', <words>, '--jester', '--resolved', <JSON>]` and only has to deep-link what it's given.
 *
 * This is a JavaScript port of the free path of the user's Roku script (`~/roku projector`, read, never edited):
 * - rokukit/words.py: what Jester's "text" control passes is the words as said, so "... on the projector" is a
 *   place, and an app is split off only when the words after the last "on"/"in" are exactly an app's name
 *   ("Murder on the Orient Express" and "Lost in Space" stay whole; "Shame on You" isn't YouTube).
 * - rokukit/content/providers.py: Roku app ids, what each app's content ids look like, its web URLs, its Wikidata
 *   properties, and the media type a deep link should carry.
 * - rokukit/content/wikidata.py: one search (with a film/series type filter) and one entity fetch, nothing else.
 * - rokukit/content/resolver.py and tools/content_tools.py play_content: how candidates are scored and which one
 *   plays (a URL beats the cache beats Wikidata; an exact title beats a higher search rank; a film's or show's
 *   "YouTube video ID" on Wikidata is its trailer, so it never plays).
 * Roku's own catalog, Watchmode and the YouTube Data API are left out: they need an opt-in or a key the server
 * doesn't have. With no installed-app list (the server can't ask the projector), the best candidate overall wins,
 * where the Mac would prefer an installed or already-open app; `installed`, when known, restores the first of those.
 *
 * Only the title is ever sent to Wikidata, under a generic User-Agent: nothing about the user or their devices.
 * Network trouble never throws: it comes back as `{ none: true, down: true, why }`.
 */

const UUID = '[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}';

const WIKIDATA_API = 'https://www.wikidata.org/w/api.php';
/** One search and one entity fetch share this: a voice command can't wait on Wikidata for long. */
export const LOOKUP_MS = 6000;
export const DEFAULT_USER_AGENT = 'JesterTitleLookup/1 (home-automation; personal use)';

/** Film, feature film, TV film, animated film. */
const FILM_TYPES = ['Q11424', 'Q24869', 'Q506240', 'Q202866'];
/** TV series, miniseries, web series, anime series, animated series. */
const SERIES_TYPES = ['Q5398426', 'Q1259759', 'Q526877', 'Q63952888', 'Q117467246'];
/** Single, song, album, band, human, musical work. */
const MUSIC_TYPES = ['Q134556', 'Q7366', 'Q482994', 'Q215380', 'Q5', 'Q105543609'];

/** resolver.py SOURCE_RANK, for the sources kept here. */
const SOURCE_RANK = { url: 100, cache: 95, wikidata: 70 };

const stripEntity = (value) => (value.startsWith('entity-') ? value.slice('entity-'.length) : value);

function provider(key, app_id, name, aliases, idRegex, urlRules, extra = {}) {
  return Object.freeze({
    key, app_id, name, aliases: Object.freeze(aliases),
    idRe: new RegExp(`^(?:${idRegex})$`),
    urlRules: urlRules.map(([rule, media]) => [new RegExp(rule, 'i'), media]),
    wikidata: extra.wikidata || {},
    mediaTypes: extra.mediaTypes || ['movie', 'episode', 'series'],
    transform: extra.transform || {},
  });
}

/**
 * The streaming apps titles can be looked up in, keyed as the Roku script keys them (providers.py PROVIDERS), in
 * its order: the order breaks ties between apps that score the same.
 */
export const PROVIDERS = Object.freeze(Object.fromEntries([
  provider('netflix', '12', 'Netflix', ['netflix'], '\\d{5,10}',
    [['netflix\\.com/(?:[a-z]{2}(?:-[a-z]{2})?/)?title/(\\d+)', null],
      ['netflix\\.com/(?:[a-z]{2}(?:-[a-z]{2})?/)?watch/(\\d+)', 'episode']],
    { wikidata: { movie: 'P1874', series: 'P1874' } }),
  provider('disney', '291097', 'Disney+', ['disney', 'disneyplus'], UUID,
    [[`disneyplus\\.com/(?:[a-z-]+/)?play/(${UUID})`, null],
      [`disneyplus\\.com/(?:[a-z-]+/)?browse/entity-(${UUID})`, null],
      [`disneyplus\\.com/(?:[a-z-]+/)?video/(${UUID})`, null]],
    { wikidata: { movie: 'P13902', series: 'P13902' }, transform: { P13902: stripEntity } }),
  provider('hulu', '2285', 'Hulu', ['hulu'], `(?:[a-z0-9-]+-)?${UUID}`,
    [[`hulu\\.com/watch/(${UUID})`, 'episode'],
      [`hulu\\.com/movie/(?:[a-z0-9-]+-)?(${UUID})`, 'movie'],
      [`hulu\\.com/series/(?:[a-z0-9-]+-)?(${UUID})`, 'series']],
    { wikidata: { movie: 'P6466', series: 'P6467' } }),
  provider('prime', '13', 'Prime Video', ['prime', 'primevideo', 'amazon', 'amazonprime', 'amazonprimevideo'],
    'B[0-9A-Z]{9}|amzn1\\.dv\\.gti\\.[0-9a-fA-F-]{36}',
    [['amazon\\.[a-z.]+/gp/video/detail/(B[0-9A-Z]{9})', null],
      ['[?&]gti=(amzn1\\.dv\\.gti\\.[0-9a-fA-F-]{36})', null],
      ['primevideo\\.com/(?:[a-z-]+/)?detail/(?:[^/]+/)?(B[0-9A-Z]{9}|amzn1\\.dv\\.gti\\.[0-9a-fA-F-]{36})', null]],
    { wikidata: { movie: 'P8055', series: 'P8055', gti: 'P14462' } }),
  provider('max', '61322', 'Max', ['max', 'hbo', 'hbomax'], UUID,
    [[`(?:play\\.)?(?:hbo)?max\\.com/video/watch/(${UUID})`, null],
      [`(?:play\\.)?(?:hbo)?max\\.com/shows/[^/]+/s\\d+/${UUID}/[^/]+/(${UUID})`, 'episode']]),
  provider('peacock', '593099', 'Peacock', ['peacock', 'peacocktv'], UUID,
    [[`peacocktv\\.com/watch/asset/[^?#]*?/(${UUID})`, null]]),
  provider('paramount', '31440', 'Paramount+', ['paramount', 'paramountplus'], '[A-Za-z0-9_]{32}',
    [['paramountplus\\.com/(?:[a-z]{2}/)?(?:shows|movies)/(?:[^/?#]+/)?video/([A-Za-z0-9_]{32})', null]],
    { wikidata: { movie: 'P13147', series: 'P13147' }, mediaTypes: ['movie', 'episode'] }),
  provider('youtube', '837', 'YouTube', ['youtube', 'yt'], '[-_0-9A-Za-z]{11}',
    [['(?:youtube\\.com/(?:watch\\?(?:.*&)?v=|shorts/|live/|embed/)|youtu\\.be/)([-_0-9A-Za-z]{11})', null]],
    { wikidata: { movie: 'P1651', video: 'P1651' }, mediaTypes: ['shortFormVideo', 'live', 'movie', 'episode'] }),
  provider('appletv', '551012', 'Apple TV', ['appletv', 'apple', 'appletvplus'],
    'https://tv\\.apple\\.com/\\S+|umc\\.cmc\\.[a-z0-9]+',
    [['(https://tv\\.apple\\.com/[a-z]{2}/(?:movie|show|episode)/[^?#\\s]+)', null]]),
  provider('spotify', '22297', 'Spotify', ['spotify'],
    'spotify:(?:track|album|artist|playlist|show|episode):[0-9A-Za-z]{22}',
    [['open\\.spotify\\.com/(?:intl-[a-z-]+/)?(track|album|artist|playlist|show|episode)/([0-9A-Za-z]{22})', null]],
    { wikidata: { track: 'P2207', album: 'P2205', artist: 'P1902', show: 'P5916', episode: 'P9882', playlist: 'P8704' },
      mediaTypes: ['playlist', 'track', 'album', 'artist', 'show', 'episode'] }),
  provider('rokuchannel', '151908', 'The Roku Channel', ['rokuchannel', 'roku'], '[0-9a-f]{32}(?:-\\d+)?',
    [['(?:therokuchannel|app)\\.roku\\.com/details/([0-9a-f]{32})', null]]),
  provider('tubi', '41468', 'Tubi', ['tubi'], '\\d{3,10}',
    [['tubitv\\.com/movies/(\\d+)', 'movie'], ['tubitv\\.com/series/(\\d+)', 'series'],
      ['tubitv\\.com/tv-shows/(\\d+)', 'series']],
    { wikidata: { movie: 'P7760', series: 'P7761' } }),
  provider('plex', '13535', 'Plex', ['plex'], 'vod:/library/metadata/[0-9a-f]{24}|[0-9a-f]{24}',
    [['watch\\.plex\\.tv/[^?]*\\?[^#]*utm_content=([0-9a-f]{24})', 'movie']],
    { wikidata: { movie: 'P11460', series: 'P11460' }, transform: { P11460: (v) => `vod:/library/metadata/${v}` } }),
].map((p) => [p.key, p])));

export const BY_APP_ID = Object.freeze(Object.fromEntries(Object.values(PROVIDERS).map((p) => [p.app_id, p])));

/** Apps the projector knows by name only (apps.py APP_CATALOG): "Live on Pluto TV" names an app, not a title. */
const APP_CATALOG = [
  ['12', 'Netflix', ['netflix']], ['837', 'YouTube', ['youtube', 'yt']], ['2285', 'Hulu', ['hulu']],
  ['13', 'Prime Video', ['prime', 'primevideo', 'amazon', 'amazonprime', 'amazonprimevideo']],
  ['291097', 'Disney+', ['disney', 'disneyplus']], ['61322', 'Max', ['max', 'hbo', 'hbomax']],
  ['551012', 'Apple TV', ['appletv', 'apple', 'appletvplus']], ['31440', 'Paramount+', ['paramount', 'paramountplus']],
  ['593099', 'Peacock', ['peacock', 'peacocktv']], ['151908', 'The Roku Channel', ['rokuchannel', 'roku']],
  ['22297', 'Spotify', ['spotify']], ['28', 'Pandora', ['pandora']], ['13535', 'Plex', ['plex']],
  ['41468', 'Tubi', ['tubi']], ['74519', 'Pluto TV', ['pluto', 'plutotv']], ['195316', 'YouTube TV', ['youtubetv', 'yttv']],
  ['46041', 'Sling TV', ['sling', 'slingtv']], ['34376', 'ESPN', ['espn']], ['2595', 'Crunchyroll', ['crunchyroll']],
  ['43465', 'Fubo', ['fubo', 'fubotv']], ['196460', 'Philo', ['philo']],
  ['13842', 'Fandango at Home (Vudu)', ['vudu', 'fandango', 'fandangoathome']],
];

// ------------------------------------------------------------------ words (words.py)

/** apps.py norm: letters and digits only, lower case ("Disney Plus" → "disneyplus"). */
export const norm = (text) => String(text ?? '').toLowerCase().replace(/[^a-z0-9]/g, '');

/** cache.py norm_title: how a title is keyed, so "Law & Order" and "law and order" are one. */
export function normTitle(title) {
  return String(title ?? '').toLowerCase().replace(/&/g, 'and').replace(/[^a-z0-9]+/g, ' ').replace(/\s+/g, ' ').trim();
}

/** "... on the projector", "... on the roku": where, not which app. */
const PLACE_TAIL = /(?:^|\s+)(?:on|in|to)\s+(?:the\s+|my\s+)?(?:projector|roku|tv|television|screen|big screen)\s*$/i;
const APP_TAIL = /^(?<rest>.*\S)\s+(?:on|in)\s+(?<app>\S.*?)(?:\s+app)?\s*$/i;
const PROFILE_WORDS = /(?:'s|’s|s')?\s+profile\s*$|^(?:the|my)\s+/gi;

export const clean = (words) => String(words ?? '').split(/\s+/).filter(Boolean).join(' ');

/** The streaming provider these words name exactly (key, alias or name; "Disney Plus", "HBO Max"), or null. */
export function providerNamed(text) {
  const n = norm(text);
  if (!n) return null;
  for (const key of [n, norm(String(text).trim().replace(/^the\s+/i, ''))]) {
    for (const p of Object.values(PROVIDERS)) {
      if (key === p.key || p.aliases.includes(key) || key === norm(p.name)) return p;
    }
  }
  return null;
}

/** { app_id, name } of a well-known app these words name exactly, or null. */
export function appNamed(text) {
  const n = norm(text);
  if (!n) return null;
  const hit = APP_CATALOG.find(([, name, aliases]) => n === norm(name) || aliases.includes(n));
  return hit ? { app_id: hit[0], name: hit[1] } : null;
}

/** 'Modern Family on the projector' → 'Modern Family'. */
export function stripPlace(words) {
  let said = clean(words);
  for (;;) {
    const cut = said.replace(PLACE_TAIL, '').trim();
    if (cut === said) return said;
    said = cut;
  }
}

/**
 * 'Modern Family on Hulu' → ['Modern Family', { provider: 'hulu', name: 'Hulu', app_id: '2285' }]. An app known
 * only by name (Pluto TV) comes back with provider null; words that don't end with an app come back whole, with null.
 */
export function splitApp(words) {
  const said = stripPlace(words);
  const m = APP_TAIL.exec(said);
  if (!m) return [said, null];
  const rest = stripPlace(m.groups.rest.trim());
  const tail = m.groups.app.trim();
  const p = providerNamed(tail);
  if (p) return [rest, { provider: p.key, name: p.name, app_id: p.app_id }];
  const known = appNamed(tail);
  if (known) return [rest, { provider: null, name: known.name, app_id: known.app_id }];
  return [said, null];
}

/** "Alex's profile" / "the Alex profile" → the name as said ("Alex"). */
export function profileName(words) {
  let name = clean(words);
  for (let i = 0; i < 3; i += 1) {
    const cut = name.replace(PROFILE_WORDS, '').trim();
    if (cut === name) break;
    name = cut;
  }
  return name;
}

// ------------------------------------------------------------------ providers (providers.py)

/** A provider by key, app id, alias or name, else by an alias it starts (3+ letters); null when none. */
export function providerFor(nameOrId) {
  const q = String(nameOrId ?? '').trim();
  if (BY_APP_ID[q]) return BY_APP_ID[q];
  const n = norm(q);
  if (!n) return null;
  if (PROVIDERS[n]) return PROVIDERS[n];
  const all = Object.values(PROVIDERS);
  return all.find((p) => p.aliases.includes(n) || norm(p.name) === n)
    || (n.length >= 3 ? all.find((p) => p.aliases.some((a) => a.startsWith(n))) : undefined) || null;
}

export const validId = (p, contentId) => p.idRe.test(String(contentId ?? ''));

/** A provider web URL → { provider, app_id, content_id, media_type, source: 'url' }, or null. */
export function parseUrl(url) {
  let u = String(url ?? '').trim();
  try { u = decodeURIComponent(u); } catch { /* a stray % stays as typed, as unquote leaves it */ }
  for (const p of Object.values(PROVIDERS)) {
    for (const [rule, media] of p.urlRules) {
      const m = rule.exec(u);
      if (!m) continue;
      if (p.key === 'spotify') {
        const kind = m[1].toLowerCase();
        return { provider: p.key, app_id: p.app_id, content_id: `spotify:${kind}:${m[2]}`, media_type: kind === 'playlist' ? kind : null, source: 'url' };
      }
      const cid = ['disney', 'max', 'hulu', 'peacock'].includes(p.key) ? m[1].toLowerCase() : m[1];
      return { provider: p.key, app_id: p.app_id, content_id: cid, media_type: media, source: 'url' };
    }
  }
  return null;
}

/** movie/series/episode/... for this provider, from what was asked for (null: nothing said). */
export function defaultMediaType(p, kind = null) {
  if (p.key === 'youtube') return [null, undefined, 'movie', 'video'].includes(kind) ? null : kind;
  if (p.key === 'spotify') return kind === 'playlist' ? 'playlist' : null;
  if (['show', 'tv', 'tv-show', 'tvshow'].includes(kind)) kind = 'series';
  if (kind && p.mediaTypes.includes(kind)) return kind;
  return kind == null ? p.mediaTypes[0] : kind;
}

/** '/launch/2285?contentId=…&mediaType=series': the ECP deep link, or null for an id the app wouldn't take. */
export function deepLink(p, contentId, mediaType) {
  if (!contentId || !validId(p, contentId)) return null;
  const params = new URLSearchParams({ contentId });
  if (mediaType) params.set('mediaType', mediaType);
  return `/launch/${p.app_id}?${params}`;
}

// ------------------------------------------------------------------ Wikidata (wikidata.py)

class LookupFailed extends Error {
  constructor(message, { down = false } = {}) {
    super(message);
    this.down = down;
  }
}

function typesFor(kind) {
  if (kind === 'movie' || kind === 'film') return FILM_TYPES;
  if (['series', 'show', 'tv', 'episode', 'season'].includes(kind)) return SERIES_TYPES;
  if (['track', 'song', 'album', 'artist', 'music', 'playlist'].includes(kind)) return MUSIC_TYPES;
  return [...FILM_TYPES, ...SERIES_TYPES];
}

function claimValues(entity, prop) {
  const out = [];
  const claims = entity?.claims?.[prop];
  for (const claim of Array.isArray(claims) ? claims : []) {
    const value = claim?.mainsnak?.datavalue?.value;
    if (typeof value === 'string') out.push(value);
    else if (value && typeof value === 'object' && 'time' in value) out.push(value.time);
    else if (value && typeof value === 'object' && 'id' in value) out.push(value.id);
  }
  return out;
}

function kindOf(entity) {
  const p31 = new Set(claimValues(entity, 'P31'));
  if (SERIES_TYPES.some((q) => p31.has(q))) return 'series';
  if (FILM_TYPES.some((q) => p31.has(q))) return 'movie';
  if (MUSIC_TYPES.some((q) => p31.has(q))) return 'music';
  return 'other';
}

/** The earliest P577 (publication date) year, or null when there's none or one can't be read (as the script). */
function yearOf(entity) {
  const dates = claimValues(entity, 'P577');
  if (!dates.length) return null;
  const years = dates.map((d) => String(d).replace(/^\++/, '').slice(0, 4)).map((y) => (/^\s*-?\d+\s*$/.test(y) ? Number(y) : NaN));
  return years.some(Number.isNaN) ? null : Math.min(...years);
}

/** A JSON GET that gives up at the shared deadline, even if `fetch` ignores its abort signal. */
async function getJson(fetchImpl, url, { signal, userAgent, expired }) {
  const host = new URL(url).host;
  let response;
  try {
    response = await Promise.race([
      fetchImpl(url, { headers: { 'User-Agent': userAgent, Accept: 'application/json' }, redirect: 'follow', signal }),
      expired,
    ]);
  } catch (error) {
    if (error instanceof LookupFailed) throw error;
    throw new LookupFailed(`Couldn't reach ${host} (${error?.message || error}).`, { down: true });
  }
  if (!response?.ok) {
    const status = response?.status;
    if (status === 429) throw new LookupFailed(`${host} is rate-limiting lookups; try again in a minute.`, { down: true });
    if (status === 401 || status === 403) throw new LookupFailed(`${host} refused the lookup (HTTP ${status}).`);
    // Any other status, a 5xx too, is a plain failure, not "didn't answer": the script's content/http.py raises a
    // RokuError for it (not retryable), so roku.py says it wasn't found, and the phone must say the same.
    throw new LookupFailed(`Lookup failed (HTTP ${status}) at ${host}.`);
  }
  try {
    const data = await Promise.race([response.json(), expired]);
    return data && typeof data === 'object' ? data : {};
  } catch (error) {
    if (error instanceof LookupFailed) throw error;
    throw new LookupFailed(`Unreadable answer from ${host} (${error?.message || error}).`);
  }
}

/**
 * Candidate Wikidata items for a title, best match first, each with the streaming ids it lists per provider:
 * one search (type-filtered to films and series) and one entity fetch, inside one `timeoutMs`.
 */
export async function wikidataLookup(title, { kind = null, year = null, fetch: fetchImpl = globalThis.fetch, userAgent = DEFAULT_USER_AGENT, timeoutMs = LOOKUP_MS } = {}) {
  if (typeof fetchImpl !== 'function') throw new LookupFailed('There is no way to reach Wikidata here.', { down: true });
  const controller = new AbortController();
  let timer;
  const expired = new Promise((_, reject) => {
    timer = setTimeout(() => {
      controller.abort();
      reject(new LookupFailed(`Wikidata didn't answer within ${Math.round(timeoutMs / 1000)} s.`, { down: true }));
    }, timeoutMs);
  });
  expired.catch(() => {});
  const ask = { signal: controller.signal, userAgent: userAgent || DEFAULT_USER_AGENT, expired };
  try {
    const types = typesFor(kind).map((q) => `P31=${q}`).join('|');
    const search = await getJson(fetchImpl, `${WIKIDATA_API}?${new URLSearchParams({ action: 'query', list: 'search', format: 'json', srlimit: '5', srsearch: `${title} haswbstatement:${types}` })}`, ask);
    const hits = Array.isArray(search?.query?.search) ? search.query.search : [];
    const ids = hits.map((hit) => hit?.title).filter((id) => typeof id === 'string' && /^Q\d+$/.test(id));
    if (!ids.length) return [];
    const got = await getJson(fetchImpl, `${WIKIDATA_API}?${new URLSearchParams({ action: 'wbgetentities', ids: ids.slice(0, 20).join('|'), props: 'claims|labels', languages: 'en', format: 'json' })}`, ask);
    const entities = got?.entities && typeof got.entities === 'object' ? got.entities : {};
    const out = [];
    ids.forEach((qid, rank) => {
      const entity = entities[qid];
      if (!entity || typeof entity !== 'object') return;
      const label = (typeof entity.labels?.en?.value === 'string' && entity.labels.en.value) || title;
      const itemYear = yearOf(entity);
      const byProvider = {};
      for (const p of Object.values(PROVIDERS)) {
        for (const [pkind, prop] of Object.entries(p.wikidata)) {
          const values = claimValues(entity, prop);
          if (!values.length || byProvider[p.key]) continue;
          let value = String(values[0]);
          if (p.transform[prop]) value = p.transform[prop](value);
          else if (p.key === 'spotify') value = `spotify:${pkind}:${value}`;
          if (validId(p, value)) byProvider[p.key] = { content_id: value, property: prop, kind: pkind };
        }
      }
      let score = 100 - rank * 10;
      if (label.toLowerCase() === String(title).toLowerCase()) score += 20;
      if (year && itemYear) score += itemYear === year ? 15 : Math.abs(itemYear - year) > 1 ? -25 : 0;
      out.push({ qid, label, year: itemYear, kind: kindOf(entity), ids: byProvider, score });
    });
    // A stable sort, as Python's: equal scores keep the search's order.
    return out.sort((a, b) => b.score - a.score);
  } finally {
    clearTimeout(timer);
  }
}

// ------------------------------------------------------------------ choosing (resolver.py, play_content)

/** cache.py key: one cached answer per provider and title. */
export const cacheKey = (title, providerKey) => `${providerKey}|${normTitle(title)}`;

async function cacheGet(cache, key) {
  if (!cache || typeof cache.get !== 'function') return null;
  try {
    const hit = await cache.get(key);
    return hit && typeof hit === 'object' ? hit : null;
  } catch { return null; }
}

async function cacheSet(cache, key, value) {
  if (!cache || typeof cache.set !== 'function') return;
  try { await cache.set(key, value); } catch { /* a cache that can't keep it only costs a lookup next time */ }
}

function score(c, title, installed) {
  let s = (SOURCE_RANK[c.source] ?? 50) - 5 * (c.rank || 0);
  if (title && String(c.title || '').toLowerCase() === String(title).toLowerCase()) s += 10;
  if (installed) s += installed.has(c.app_id) ? 20 : -30;
  if (c.likely_trailer) s -= 60;
  return s;
}

const answer = (c) => ({
  provider: c.provider, app_id: c.app_id, content_id: c.content_id, media_type: c.media_type ?? null,
  title: c.title ?? null, ...(Number.isInteger(c.year) ? { year: c.year } : {}), source: c.source,
});

function none(why, { app, title, down } = {}) {
  return {
    none: true,
    ...(app?.provider ? { provider: app.provider } : {}),
    ...(app?.app_id ? { app_id: app.app_id, name: app.name } : {}),
    ...(title ? { title } : {}),
    ...(down ? { down: true } : {}),
    why,
  };
}

/**
 * The words of a `watch` step ("Modern Family on Hulu on the projector") → the one thing to deep-link:
 * `{ provider, app_id, content_id, media_type, title, year?, source }`, or `{ none: true, provider?, app_id?, why }`
 * (with `name` and `title` when known, and `down: true` when the lookup couldn't be reached). Never throws.
 *
 * `cache` is the server's `{ get(key), set(key, value) }` (either may be async); an answer whose title is the one
 * asked for is kept there, as the script keeps a played one, so asking again needs no lookup. `installed`, when the
 * projector's app ids are known, keeps the pick to apps it has, as the script does on the Mac.
 */
export async function resolveWatch(words, { fetch: fetchImpl = globalThis.fetch, cache, userAgent, timeoutMs = LOOKUP_MS, installed } = {}) {
  try {
    const said = clean(words);
    const link = parseUrl(said);
    if (link && validId(PROVIDERS[link.provider], link.content_id)) {
      const p = PROVIDERS[link.provider];
      return answer({ ...link, media_type: link.media_type || defaultMediaType(p, null), title: null });
    }

    const [title, app] = splitApp(said);
    if (app && !app.provider) return none(`I can't look titles up inside ${app.name}, only open it.`, { app, title });
    if (!title) return none('Play needs the name of a show or movie.', { app });
    const want = app ? PROVIDERS[app.provider] : null;
    const have = installed ? new Set([...installed].map(String)) : null;

    let cands = [];
    for (const p of want ? [want] : Object.values(PROVIDERS)) {
      const hit = await cacheGet(cache, cacheKey(title, p.key));
      if (hit?.content_id && validId(p, hit.content_id)) {
        cands.push({ provider: p.key, app_id: p.app_id, content_id: hit.content_id, media_type: hit.media_type ?? null, source: 'cache', title: hit.title || title, year: hit.year });
      }
    }

    let failed = null;
    if (!cands.length) {
      if (want && want.key === 'youtube') {
        return none(`I can't look titles up on YouTube without a YouTube key, so it would need searching inside YouTube.`, { app, title });
      }
      // An app with no Wikidata ids (Max, Peacock, Apple TV, The Roku Channel) can't be found there: don't ask.
      if (!want || Object.keys(want.wikidata).length) {
        try {
          const items = await wikidataLookup(title, { fetch: fetchImpl, userAgent, timeoutMs });
          items.slice(0, 3).forEach((item, rank) => {
            for (const [key, info] of Object.entries(item.ids)) {
              const p = PROVIDERS[key];
              const mt = defaultMediaType(p, ['movie', 'series'].includes(item.kind) ? item.kind : null);
              // A film's or show's "YouTube video ID" on Wikidata is nearly always its trailer.
              const trailer = key === 'youtube' && ['movie', 'series'].includes(item.kind);
              cands.push({ provider: key, app_id: p.app_id, content_id: info.content_id, media_type: mt, source: 'wikidata', title: item.label, year: item.year, rank, likely_trailer: trailer });
            }
          });
        } catch (error) {
          failed = error instanceof LookupFailed ? error : new LookupFailed(String(error?.message || error));
        }
      }
    }

    if (want) cands = cands.filter((c) => c.provider === want.key);
    for (const c of cands) c.score = score(c, title, have);
    const seen = new Set();
    const unique = cands.sort((a, b) => b.score - a.score).filter((c) => {
      const k = `${c.provider}|${c.content_id}`;
      if (seen.has(k)) return false;
      seen.add(k);
      return true;
    });
    // A trailer is not the film, and an app the projector doesn't have can't play it.
    const usable = unique.filter((c) => !c.likely_trailer && (!have || have.has(c.app_id)));
    const best = usable[0];
    if (best) {
      if (best.source === 'wikidata' && normTitle(best.title) === normTitle(title)) {
        await cacheSet(cache, cacheKey(title, best.provider), { title: best.title, provider: best.provider, content_id: best.content_id, media_type: best.media_type, year: best.year ?? null, source: best.source, asked_as: title, updated: Date.now() });
      }
      // With the projector's apps unknown here (the phone's lookup), the others found go too, best first: the phone
      // keeps to the apps it has and prefers the one already open (content_tools.py play_content, _prefer_open_app).
      // `item`: which Wikidata item it came from; `matches`: its title is the one asked for, or it was kept from before.
      const marked = (c) => ({ ...answer(c), ...(Number.isInteger(c.rank) ? { item: c.rank } : {}), ...(c.source === 'cache' || normTitle(c.title) === normTitle(title) ? { matches: true } : {}) });
      return have || usable.length < 2 ? answer(best) : { ...marked(best), alternatives: usable.slice(1, 6).map(marked) };
    }

    if (want) {
      const why = failed?.down
        ? `I couldn't look ${title} up right now (${failed.message}), so it would need searching inside ${want.name}.`
        : `I couldn't find a direct link to ${title} on ${want.name}.`;
      return none(why, { app, title, down: failed?.down });
    }
    const elsewhere = have && unique.find((c) => !c.likely_trailer && !have.has(c.app_id));
    if (elsewhere) {
      const p = PROVIDERS[elsewhere.provider];
      return none(`${title} is on ${p.name}, which isn't installed on the projector.`, { app: { provider: p.key, app_id: p.app_id, name: p.name }, title });
    }
    if (failed?.down) return none(`I couldn't look ${title} up right now: the title lookup didn't answer (${failed.message}).`, { title, down: true });
    if (failed) return none(`I couldn't look ${title} up: ${failed.message}`, { title });
    return none(`I couldn't find where ${title} streams.`, { title });
  } catch (error) {
    return none(`The title lookup went wrong (${error?.message || error}).`, {});
  }
}

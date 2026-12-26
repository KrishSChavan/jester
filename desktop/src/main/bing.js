/**
 * What's on a search page, read from the page as its site sends it: Bing's results, pictures and videos, and
 * YouTube's own search. Nothing here fetches (obscura.js) or decides (web-search.js). What a page says is other
 * people's words and other people's markup: each piece is taken by its own shape, and anything else is left.
 *
 * Bing and YouTube change these pages when they like. When nothing of the known shape is there, a list comes back
 * empty, and web-search.js goes to its next way.
 */

const NAMED = { amp: '&', lt: '<', gt: '>', quot: '"', apos: '\'', nbsp: ' ', hellip: '…', ndash: '–', mdash: '—', rsquo: '’', lsquo: '‘', ldquo: '“', rdquo: '”', middot: '·', ensp: ' ', emsp: ' ' };
/** A page's &amp; and &#39; as what they stand for, once: "&amp;lt;" is "&lt;", never "<". */
export function decoded(value) {
  return String(value ?? '').replace(/&(?:#x([0-9a-f]{1,6})|#(\d{1,7})|([a-z]{2,8}));/gi, (whole, hex, dec, name) => {
    if (name) return NAMED[name.toLowerCase()] ?? whole;
    const point = hex ? parseInt(hex, 16) : Number(dec);
    return point > 0 && point <= 0x10ffff && !(point >= 0xd800 && point <= 0xdfff) ? String.fromCodePoint(point) : '';
  });
}

/** Words out of a piece of markup: its tags gone, one line, no control or invisible characters. */
export const words = (markup, most = 400) => plain(decoded(String(markup ?? '').replace(/<(script|style)\b[\s\S]*?<\/\1>/gi, ' ').replace(/<\/?(?:p|div|li|br|h\d|td|tr)\b[^>]*>/gi, ' ').replace(/<[^>]*>/g, '')), most);
const plain = (value, most) => String(value ?? '').replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2060-\u2069\ufeff]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, most);

/** The page a Bing result goes to: Bing's own link holds it in `u`, as "a1" and base64. */
export function resultAddress(href) {
  let url;
  try {
    url = new URL(decoded(href), 'https://www.bing.com');
  } catch {
    return '';
  }
  if (/(?:^|\.)bing\.com$/i.test(url.hostname)) {
    const held = /^a1([\w-]+)$/.exec(url.searchParams.get('u') || '')?.[1];
    if (!held) return '';
    try {
      url = new URL(Buffer.from(held, 'base64url').toString('utf8'));
    } catch {
      return '';
    }
  }
  return ['http:', 'https:'].includes(url.protocol) && !/(?:^|\.)bing\.com$/i.test(url.hostname) ? url.href : '';
}

/**
 * The site wants proof there's a person here (or won't answer): a no, taken as one. Only a page without results is
 * asked this, and never one of YouTube's search with its data in it: its settings hold the word "captcha" regardless.
 */
export function walled(page) {
  if (/\bytInitialData\b/.test(String(page ?? ''))) return false;
  const said = String(page ?? '').slice(0, 200_000);
  return /unusual traffic|are you a robot|not a robot|verify (?:that )?you(?:’|'|&#39;)?(?: a)?re (?:a )?human|solve the challenge|one last step|captcha|consent\.youtube\.com|sign in to confirm|access denied/i.test(said);
}

/** A tag's attribute, still as the page wrote it. */
const attribute = (tag, name) => new RegExp(`\\s${name}="([^"]*)"`, 'i').exec(tag)?.[1] ?? '';
function held(value) {
  try {
    const json = JSON.parse(decoded(value));
    return json && typeof json === 'object' ? json : null;
  } catch {
    return null;
  }
}

/**
 * Bing's results, in its order, ads and its own boxes left out.
 * @returns {{url:string, title:string, snippet:string, icon:string}[]}
 */
export function webResults(page) {
  const out = [];
  const seen = new Set();
  for (const part of String(page ?? '').split(/<li class="b_algo\b/).slice(1)) {
    const heading = /<h2\b[^>]*>([\s\S]*?)<\/h2>/i.exec(part)?.[1] || '';
    const url = resultAddress(/<a\b[^>]*\shref="([^"]+)"/i.exec(heading)?.[1] || '');
    const title = words(heading, 300);
    if (!url || !title || seen.has(url)) continue;
    seen.add(url);
    const said = /<p\b[^>]*class="[^"]*b_(?:lineclamp|algoSlug)[^"]*"[^>]*>([\s\S]*?)<\/p>/i.exec(part)?.[1] || /class="b_caption"[\s\S]*?<p\b[^>]*>([\s\S]*?)<\/p>/i.exec(part)?.[1] || '';
    // "Read more" is a link of Bing's at the end of its words, not the page's own.
    out.push({ url, title, snippet: words(said.replace(/<a\b[^>]*class="b_algoR[\s\S]*?<\/a>/gi, ''), 700) });
    if (out.length >= 10) break;
  }
  return out;
}

const HTTPS = /^https:\/\/[^\s"'<>]+$/i;

/**
 * Bing's pictures: each one's page and title, the picture itself where it's on https, and Bing's small copy of it.
 * @returns {{title:string, url:string, image:string, thumb:string}[]}
 */
export function pictureResults(page) {
  const out = [];
  const seen = new Set();
  for (const [tag] of String(page ?? '').matchAll(/<a\b[^>]*\sclass="iusc"[^>]*>/gi)) {
    const one = held(attribute(tag, 'm'));
    const thumb = String(one?.turl || '');
    const url = String(one?.purl || '');
    if (!one || !HTTPS.test(thumb) || !/^https?:\/\//i.test(url) || seen.has(thumb)) continue;
    seen.add(thumb);
    const image = String(one.murl || '');
    out.push({ title: plain(one.t || one.desc, 160), url, image: HTTPS.test(image) && image.length <= 2048 ? image : '', thumb });
    if (out.length >= 40) break;
  }
  return out;
}

/**
 * Which video an address is, on the sites whose player can be shown here (home/gallery.js playerOf). null: another
 * site's, or not a video.
 * @returns {{from:'youtube'|'vimeo'|'dailymotion'|'tiktok', video:string}|null}
 */
export function videoOf(address) {
  let url;
  try {
    url = new URL(String(address));
  } catch {
    return null;
  }
  const host = url.hostname.replace(/^(?:www|m|music)\./i, '').toLowerCase();
  const found = (from, video, shape) => (shape.test(video || '') ? { from, video } : null);
  if (host === 'youtube.com' || host === 'youtube-nocookie.com') return found('youtube', url.searchParams.get('v') || /^\/(?:shorts|embed|live)\/([^/?]+)/.exec(url.pathname)?.[1], /^[\w-]{11}$/);
  if (host === 'youtu.be') return found('youtube', url.pathname.slice(1), /^[\w-]{11}$/);
  if (host === 'vimeo.com') return found('vimeo', /^\/(\d+)\/?$/.exec(url.pathname)?.[1], /^\d{5,12}$/);
  if (host === 'dailymotion.com') return found('dailymotion', /^\/video\/([a-z\d]+)/i.exec(url.pathname)?.[1], /^[a-z\d]{5,12}$/i);
  if (host === 'tiktok.com') return found('tiktok', /\/video\/(\d+)/.exec(url.pathname)?.[1], /^\d{15,22}$/);
  return null;
}

/** Bing's videos, from any site: its label for one is "How to… from YouTube · Duration: 3 minutes · … · uploaded by …". */
export function bingVideos(page) {
  const out = [];
  const seen = new Set();
  const page_ = String(page ?? '');
  for (const match of page_.matchAll(/\smmeta="([^"]*)"/gi)) {
    const one = held(match[1]);
    const url = String(one?.pgurl || one?.murl || '');
    if (!one || !/^https:\/\//i.test(url) || seen.has(url)) continue;
    const label = words(attribute(/<a\b[^>]*>/i.exec(page_.slice(match.index, match.index + 6000))?.[0] || '', 'aria-label'), 600);
    const title = label.replace(/\s+from\s+[^·]{2,40}\s+·\s+Duration:[\s\S]*$/i, '').trim().slice(0, 200);
    if (!title) continue;
    seen.add(url);
    const channel = /uploaded by\s+([^·]+?)\s+·/i.exec(label)?.[1] || '';
    out.push({ ...(videoOf(url) || { from: '', video: '' }), url, title, channel: plain(channel, 80), length: clock(/Duration:\s*([^·]+)/i.exec(label)?.[1]), thumb: HTTPS.test(String(one.turl || '')) ? String(one.turl) : '' });
    if (out.length >= 20) break;
  }
  return out;
}

/** "3 minutes 1 second" → "3:01". */
function clock(said) {
  const of = (unit) => Number(new RegExp(`(\\d+)\\s+${unit}`, 'i').exec(String(said ?? ''))?.[1] || 0);
  const [h, m, s] = [of('hour'), of('minute'), of('second')];
  if (!h && !m && !s) return '';
  return `${h ? `${h}:${String(m).padStart(2, '0')}` : m}:${String(s).padStart(2, '0')}`;
}

/** The JSON object that begins at `from`: to the brace that closes it, strings read as strings. */
function objectAt(text, from) {
  let depth = 0;
  let quoted = false;
  for (let i = from; i < text.length; i += 1) {
    const char = text[i];
    if (quoted) {
      if (char === '\\') i += 1;
      else if (char === '"') quoted = false;
    } else if (char === '"') quoted = true;
    else if (char === '{') depth += 1;
    else if (char === '}' && (depth -= 1) === 0) {
      try {
        return JSON.parse(text.slice(from, i + 1));
      } catch {
        return null;
      }
    }
  }
  return null;
}

/**
 * YouTube's results, from the data its search page is drawn from: videos only (no ads, shorts shelves, channels or
 * playlists), with one that's live marked so.
 * @returns {{from:'youtube', video:string, url:string, title:string, channel:string, length:string, views:number|null, thumb:string, live:boolean}[]}
 */
export function youtubeResults(page) {
  const text = String(page ?? '');
  const out = [];
  const seen = new Set();
  const said = (value) => plain(value?.simpleText ?? (Array.isArray(value?.runs) ? value.runs.map((run) => run?.text || '').join('') : ''), 200);
  const KEY = '"videoRenderer":{';
  for (let at = text.indexOf(KEY); at >= 0 && out.length < 20; at = text.indexOf(KEY, at + KEY.length)) {
    const one = objectAt(text, at + KEY.length - 1);
    const video = String(one?.videoId || '');
    const title = said(one?.title);
    if (!/^[\w-]{11}$/.test(video) || !title || seen.has(video)) continue;
    seen.add(video);
    // Badges ("4K") and what's laid over its picture are apart, and either may say it.
    const live = !one.lengthText && /LIVE/.test(JSON.stringify([one.badges, one.thumbnailOverlays]));
    // Live, it's how many are watching, not how many have.
    const views = live ? 0 : Number(said(one.viewCountText).replace(/[^\d]/g, ''));
    out.push({ from: 'youtube', video, url: `https://www.youtube.com/watch?v=${video}`, title, channel: said(one.ownerText || one.longBylineText).slice(0, 80), length: said(one.lengthText).slice(0, 12), views: views || null, when: said(one.publishedTimeText).slice(0, 40),
      thumb: `https://i.ytimg.com/vi/${video}/hqdefault.jpg`, live });
  }
  return out;
}

/** Small, safe source records kept with a research answer and its chat history. */
import { webReadAddress } from '../../../jester-extension/src/background/web-reader.js';
import { secretIn } from './vault-memory.js';

const PRIVATE_PARAMETER = /^(?:access[_-]?token|refresh[_-]?token|id[_-]?token|token|api[_-]?key|password|secret|auth|authorization|code|session(?:id)?|csrf(?:token)?|signature|sig|x-amz-signature|x-goog-signature)$/i;
// Control characters, and the invisible ones that turn text round or hide it (a page's title can hold them), go.
const compact = (value, most) => typeof value === 'string' ? value.replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2060-\u2069\ufeff]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, most) : '';

/** Uses the web reader's address rules, including account actions and private hosts. */
export function sourceAddress(value) {
  if (typeof value !== 'string') return null;
  const url = webReadAddress(value);
  if (!url || [...url.searchParams.keys()].some((key) => PRIVATE_PARAMETER.test(key))) return null;
  // Keep Canvas and other hash routes, but never keep authentication fragments.
  const fragment = url.hash.slice(1);
  const fragmentQuery = fragment.includes('?') ? fragment.slice(fragment.indexOf('?') + 1) : fragment;
  if ([...new URLSearchParams(fragmentQuery).keys()].some((key) => PRIVATE_PARAMETER.test(key))) return null;
  return url;
}

/** Longest a search card's words about a result may be, and its site's name. */
export const SNIPPET_CHARS = 240;
const SITE_CHARS = 60;
/** Longest a picture's address may be: a thumbnail's, or a site's icon. */
export const PICTURE_CHARS = 500;

/**
 * A picture for a search card (a result's thumbnail, a site's icon): only an https address, of no more than
 * PICTURE_CHARS, with no name or password in it. The page shows it as an <img> and nothing else: it's never fetched
 * here, and never opened. Null for anything else (data:, http:, javascript:, a private host's).
 */
export function pictureAddress(value) {
  if (typeof value !== 'string' || !value || value.length > PICTURE_CHARS || /[\u0000-\u001f\u007f\s]/.test(value)) return null;
  let url;
  try {
    url = new URL(value);
  } catch {
    return null;
  }
  if (url.protocol !== 'https:' || url.username || url.password || url.href.length > PICTURE_CHARS) return null;
  // Not this computer, nor the network it's on: a picture from there would tell a page where it was looked at.
  if (/^(?:localhost|.*\.local|.*\.internal|\d+\.\d+\.\d+\.\d+|\[.*\])$/i.test(url.hostname)) return null;
  return url.href;
}

/**
 * A search result's record, as it's kept with the line that gives the answer and shown on its card: where it is and
 * its title, and for the phone's card (the user, 2026-12-07) what the result said of itself (`snippet`), its picture
 * (`image`), its site's icon (`icon`) and name (`site`). Other people's words, all of them: plain text, cut short, and
 * never told to his model from here (web-search.js keeps the model's words apart).
 */
export function sourcesOf(value) {
  if (!Array.isArray(value)) return [];
  const sources = new Map();
  for (const item of value.slice(0, 100)) {
    const address = sourceAddress(item?.url);
    if (!address || sources.has(address.href)) continue;
    const title = compact(item?.title, 200);
    const fetchedAt = compact(item?.fetchedAt, 60);
    const kind = ['page', 'search result'].includes(item?.kind) ? item.kind : '';
    const snippet = compact(item?.snippet, SNIPPET_CHARS);
    const site = compact(item?.site, SITE_CHARS);
    const image = pictureAddress(item?.image);
    const icon = pictureAddress(item?.icon);
    sources.set(address.href, {
      url: address.href,
      title: title && !secretIn(title) ? title : address.hostname,
      ...(fetchedAt && Number.isFinite(Date.parse(fetchedAt)) ? { fetchedAt } : {}),
      ...(kind ? { kind } : {}),
      ...(item?.cited === true ? { cited: true } : {}),
      ...(snippet && !secretIn(snippet) ? { snippet } : {}),
      ...(image ? { image } : {}),
      ...(icon ? { icon } : {}),
      ...(site && !secretIn(site) ? { site } : {})
    });
    if (sources.size >= 24) break;
  }
  return [...sources.values()];
}

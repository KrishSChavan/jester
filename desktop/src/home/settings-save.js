/**
 * One change to the settings, kept: read as they stand, changed, written back whole. Apart from settings.js, which
 * draws the page, so that it runs in a test with no page (tests/desktop-pages-review.test.mjs).
 *
 * On his website, a read asked while his server is out of reach comes back with nothing: web/shim.js answers what it
 * couldn't ask with nothing, and still sends what's written after it once he's back. Until 2026-12-10 that nothing
 * was taken for "no settings yet": every setting at its default, with the one change, was written over theirs as
 * soon as the server returned. A switch flipped while he restarted turned Jester off, and his voice, the vault's
 * folder, their location, their mail and the reasons for his connections went with it, with nothing said.
 *
 * @param {{get:(key:string) => Promise<object>, set:(items:object) => Promise<any>}} storage  chrome.storage.local
 * @param {(stored:object|undefined) => object} merge  the settings with every default filled in (mergeSettings)
 * @param {object} patch  what's changed
 * @param {object} [options]
 * @param {boolean} [options.had]  the page has read settings before: so none read now means the read failed, not
 *   that there are none
 * @returns {Promise<object|null>} the settings as kept; null when they couldn't be read, and nothing was written
 */
export async function keepChange(storage, merge, patch, { had = false } = {}) {
  const { settings: stored } = (await storage.get('settings')) || {};
  if (!stored && had) return null;
  const settings = merge({ ...merge(stored), ...patch });
  await storage.set({ settings });
  return settings;
}

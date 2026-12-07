/**
 * What's playing on the Mac, and its buttons: the phone's music card (the user, 2026-12-07, from their Figma's
 * yellow card: "yes make those cards"): the album's picture, the song, who it's by, which app, how far in, and
 * previous / play-pause / next and the volume, live while it's in the row.
 *
 * Read and pressed with one osascript each (JavaScript for Automation, as system-settings.js does), Spotify's if it's
 * open, else Music's; of two open, the one playing. An app that isn't open is never opened to be read:
 * `Application(name).running()` asks the system, not the app. Spotify says where its album's picture is; Music has
 * none to give that's cheap, so his server looks it up by artist and album in Apple's own catalogue (iTunes Search),
 * once an album, kept (createArtwork).
 *
 * macOS asks the user once whether Jester may control Spotify, or Music (Automation): until they say, or if they say
 * no, nothing is read, and there's no card. On Windows there's none yet.
 *
 * On a Mac linked to his server, the server asks (remote-hands.js 'media-now' and 'media-do', main.js handsAsked).
 */

import { pictureAddress } from './research-sources.js';

/** One osascript: a read, or a press and then a read. Music's first answer after a launch can take a few seconds. */
const RUN_MS = 8000;
/** iTunes Search, for an album's picture: never waited on longer than this. */
const ARTWORK_MS = 2000;
/** Albums whose pictures are kept (found or not), at most. */
const ARTWORK_KEPT = 300;
/** The most of Apple's answer read: one album's record is a couple of KB. */
const ARTWORK_BYTES = 200 * 1024;

export const MEDIA_APPS = Object.freeze(['spotify', 'music']);
export const MEDIA_ACTIONS = Object.freeze(['toggle', 'next', 'previous', 'volume']);

/**
 * The script: `argv` is [what to do ('now', 'toggle', 'next', 'previous', 'volume'), which app ('spotify', 'music' or
 * '' for whichever), the volume asked for]. What it prints is JSON: null with neither open, else the app and what it
 * says of its song, each part null that it wouldn't say (Music has no current track when it's stopped).
 */
export const NOW_PLAYING_JXA = `
function run(argv) {
  var op = argv[0] || 'now', want = argv[1] || '', level = Number(argv[2]);
  var open = [];
  [['spotify', 'Spotify'], ['music', 'Music']].forEach(function (pair) {
    try {
      var app = Application(pair[1]);
      if (app.running()) open.push([pair[0], app]);
    } catch (e) {}
  });
  function stateOf(app) { try { return String(app.playerState()); } catch (e) { return 'unknown'; } }
  var chosen = null;
  for (var i = 0; i < open.length; i++) if (want && open[i][0] === want) chosen = open[i];
  // A button on a card of an app that's since quit: not pressed on whichever other one is open.
  if (op !== 'now' && want && !chosen) return 'null';
  for (var j = 0; !chosen && j < open.length; j++) if (stateOf(open[j][1]) === 'playing') chosen = open[j];
  if (!chosen) chosen = open[0];
  if (!chosen) return 'null';
  var key = chosen[0], app = chosen[1];
  if (op === 'toggle') app.playpause();
  else if (op === 'next') app.nextTrack();
  else if (op === 'previous') app.previousTrack();
  else if (op === 'volume' && isFinite(level)) app.soundVolume = Math.max(0, Math.min(100, Math.round(level)));
  if (op !== 'now') delay(0.35);
  function read(get) { try { var value = get(); return value === undefined ? null : value; } catch (e) { return null; } }
  var track = app.currentTrack;
  return JSON.stringify({ app: key, state: stateOf(app), title: read(function () { return track.name(); }), artist: read(function () { return track.artist(); }),
    album: read(function () { return track.album(); }), duration: read(function () { return track.duration(); }), position: read(function () { return app.playerPosition(); }),
    volume: read(function () { return app.soundVolume(); }), art: key === 'spotify' ? read(function () { return track.artworkUrl(); }) : null });
}`;

const plain = (value, most) => (typeof value === 'string' ? value.replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2060-\u2069\ufeff]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, most) : '');
const seconds = (value) => (typeof value === 'number' && Number.isFinite(value) && value >= 0 ? Math.round(value * 10) / 10 : undefined);

/**
 * What the script printed, as the card's music: {app, title, artist?, album?, art?, state, position?, duration?,
 * volume?}, seconds for both times (Spotify gives a song's length in milliseconds, Music in seconds). Null with
 * nothing open, or nothing it would name.
 */
export function mediaOf(raw) {
  let got = raw;
  if (typeof raw === 'string') {
    try {
      got = JSON.parse(raw.trim() || 'null');
    } catch {
      return null;
    }
  }
  if (!got || typeof got !== 'object') return null;
  const app = MEDIA_APPS.includes(got.app) ? got.app : '';
  const title = plain(got.title, 200);
  if (!app || !title) return null;
  const said = String(got.state || '').toLowerCase();
  // Fast-forwarding or rewinding is still playing; a state it wouldn't say, with a song, is taken as paused.
  const state = /^(?:playing|fast forwarding|rewinding)$/.test(said) ? 'playing' : said === 'stopped' ? 'stopped' : 'paused';
  const duration = seconds(app === 'spotify' && typeof got.duration === 'number' ? got.duration / 1000 : got.duration);
  const position = seconds(got.position);
  const volume = typeof got.volume === 'number' && Number.isFinite(got.volume) ? Math.max(0, Math.min(100, Math.round(got.volume))) : undefined;
  const artist = plain(got.artist, 200);
  const album = plain(got.album, 200);
  const art = pictureAddress(got.art);
  return {
    app,
    title,
    ...(artist ? { artist } : {}),
    ...(album ? { album } : {}),
    ...(art ? { art } : {}),
    state,
    ...(position !== undefined ? { position: duration !== undefined ? Math.min(position, duration) : position } : {}),
    ...(duration !== undefined && duration > 0 ? { duration } : {}),
    ...(volume !== undefined ? { volume } : {})
  };
}

/**
 * The Mac's music, read and pressed.
 * @param {object} deps
 * @param {string} [deps.platform]
 * @param {(file:string, args:string[], options?:{timeout?:number}) => Promise<string>} deps.run  a program, run (voice-runner.js runFile)
 * @param {(...parts:any[]) => void} [deps.log]
 */
export function createNowPlaying({ platform = process.platform, run, log = () => undefined }) {
  const mac = platform === 'darwin';
  const script = (op, app = '', level = '') => run('osascript', ['-l', 'JavaScript', '-e', NOW_PLAYING_JXA, op, app, String(level)], { timeout: RUN_MS });
  return {
    /** What's playing, or paused, in Spotify or Music: null with neither open, or with macOS not letting him ask. */
    async now() {
      if (!mac) return null;
      try {
        return mediaOf(await script('now'));
      } catch (err) {
        log('music: couldn’t read what’s playing:', String(err?.message || err).slice(0, 200));
        return null;
      }
    },
    /**
     * A button of the card pressed: play or pause, next, previous, or the volume (0–100). `app`: the one the card
     * shows, so a press goes to what they see. What's playing after it, or why not.
     * @returns {Promise<{ok:boolean, media?:object|null, text?:string}>}
     */
    async do(action, { value, app = '' } = {}) {
      if (!MEDIA_ACTIONS.includes(action)) return { ok: false, text: 'That isn’t a button of the music card.' };
      if (!mac) return { ok: false, text: 'There’s no music to control here.' };
      const level = action === 'volume' ? Number(value) : '';
      if (action === 'volume' && !Number.isFinite(level)) return { ok: false, text: 'No volume was given.' };
      try {
        const media = mediaOf(await script(action, MEDIA_APPS.includes(app) ? app : '', level));
        return media ? { ok: true, media } : { ok: false, media: null, text: 'Neither Spotify nor Music is open.' };
      } catch (err) {
        log('music: couldn’t', action, String(err?.message || err).slice(0, 200));
        return { ok: false, text: 'macOS didn’t let Jester control the music.' };
      }
    }
  };
}

/** A catalogue picture at the size the card draws it: Apple's addresses end in their size, "100x100bb.jpg". */
export const biggerArt = (address) => String(address || '').replace(/\/\d+x\d+(?:bb)?\.(jpg|jpeg|png|webp)$/i, '/600x600bb.$1');

/**
 * Music's album pictures, from Apple's own catalogue (iTunes Search, no key): looked up by artist and album once,
 * within two seconds, and kept, found or not. Spotify's own picture is kept as it is.
 * @param {object} [deps]
 * @param {typeof fetch} [deps.fetchImpl]
 */
export function createArtwork({ fetchImpl = globalThis.fetch, log = () => undefined } = {}) {
  /** By artist and album: the picture's address, '' for none, or the lookup on its way. */
  const kept = new Map();

  async function lookup(term, entity) {
    const url = `https://itunes.apple.com/search?term=${encodeURIComponent(term)}&entity=${entity}&limit=1`;
    try {
      const response = await fetchImpl(url, { signal: AbortSignal.timeout(ARTWORK_MS), redirect: 'error', headers: { Accept: 'application/json' } });
      if (!response?.ok) return '';
      const text = await response.text();
      if (text.length > ARTWORK_BYTES) return '';
      const found = JSON.parse(text)?.results?.[0]?.artworkUrl100;
      return pictureAddress(biggerArt(found)) || '';
    } catch (err) {
      log('music: no album picture:', String(err?.message || err).slice(0, 120));
      return '';
    }
  }

  return {
    /** The music with its picture, if one's to be had: Music's looked up, anyone else's as it came. */
    async of(media) {
      if (!media || typeof media !== 'object' || media.art || media.app !== 'music') return media;
      const artist = plain(media.artist, 100);
      const album = plain(media.album, 100);
      if (!artist && !album) return media;
      const key = `${artist}\u0000${album || plain(media.title, 100)}`.toLowerCase();
      if (!kept.has(key)) {
        if (kept.size >= ARTWORK_KEPT) kept.delete(kept.keys().next().value);
        kept.set(key, album ? lookup(`${artist} ${album}`.trim(), 'album') : lookup(`${artist} ${plain(media.title, 100)}`.trim(), 'song'));
      }
      const art = await kept.get(key);
      return art ? { ...media, art } : media;
    }
  };
}

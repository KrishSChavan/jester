/**
 * Pictures and videos he found, to look at and play (main/gallery.js makes the card and checks it): a row of small
 * ones on the card, and one of them large, over the page. The same drawing in his window, his website, the iPhone
 * app and the Mac's viewer. The user, 2026-12-25: "pull images and find me videos … and show them to me".
 *
 * A video plays in its site's own player, in a frame of its own: the address is made here from which video it is,
 * never taken from the card, and the player is talked to by message, as the page's rules let no other site's script
 * in. The player is never inside the card: a card is drawn again whenever it changes, which would start it over.
 */

// ——— What comes from the web: words as text, pictures from https only, links to the system's browser ———

export const make = (tag, className = '', text = '') => {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text) node.textContent = text;
  return node;
};

/** One of the page's drawn icons (its svg symbols: home.html), by its id. */
export const icon = (name) => {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('class', 'icon-svg');
  const use = document.createElementNS('http://www.w3.org/2000/svg', 'use');
  use.setAttribute('href', `#${name}`);
  svg.append(use);
  return svg;
};

/** An address a picture can come from: https, no one's password in it, not absurdly long. '' for any other. */
export function httpsUrl(value) {
  try {
    const url = new URL(String(value ?? ''));
    return url.protocol === 'https:' && !url.username && !url.password && url.href.length <= 2048 ? url.href : '';
  } catch {
    return '';
  }
}

/** An address a link can go to: a web page, http or https. */
export function pageUrl(value) {
  try {
    const url = new URL(String(value ?? ''));
    return ['https:', 'http:'].includes(url.protocol) && !url.username && !url.password && url.href.length <= 4096 ? url.href : '';
  } catch {
    return '';
  }
}

/** A picture from the web: lazy, sent nowhere it came from, and gone if it doesn't load. */
export function picture(src, className, hide = null) {
  const img = make('img', className);
  // Before its address: one set after could be asked for without it.
  img.referrerPolicy = 'no-referrer';
  img.loading = 'lazy';
  img.decoding = 'async';
  img.alt = '';
  img.addEventListener('error', () => {
    img.hidden = true;
    if (hide) hide.hidden = true;
  });
  img.src = src;
  return img;
}

/** A link out: a page of the web, opened by the system (the iPhone app sends other sites to Safari). */
export function outLink(url, className) {
  const link = make('a', className);
  link.href = url;
  link.target = '_blank';
  link.rel = 'noopener noreferrer';
  return link;
}

// ——— The sites' players ———

const parsed = (data) => {
  try {
    return typeof data === 'string' ? JSON.parse(data) : data;
  } catch {
    return null;
  }
};
const youtube = (func, args = []) => JSON.stringify({ event: 'command', func, args });
const vimeo = (method, value) => JSON.stringify({ method, ...(value === undefined ? {} : { value }) });
const tiktok = (type, value) => ({ 'x-tiktok-player': true, type, value });

/**
 * Each site's player: its address for a video, and how it's talked to. `hello` is said until it answers, `ready` once
 * it has, `begun` once it first plays; `read` makes what it says of itself one thing: {state:'playing'|'paused'|
 * 'ended', volume, error}, or null when it isn't the player talking. Dailymotion has none here: its player answered
 * "Forbidden" to every page that asked (2026-12-25), so its videos open on its own.
 */
const PLAYERS = {
  youtube: {
    id: /^[\w-]{11}$/,
    origin: 'https://www.youtube-nocookie.com',
    path: (id) => `/embed/${id}?autoplay=1&playsinline=1&enablejsapi=1&rel=0`,
    hello: [JSON.stringify({ event: 'listening', id: 1 })],
    ready: [youtube('addEventListener', ['onError'])],
    play: youtube('playVideo'),
    pause: youtube('pauseVideo'),
    volume: (level) => youtube('setVolume', [level]),
    read(data) {
      const said = parsed(data);
      if (typeof said?.event !== 'string') return null;
      if (said.event === 'onError') return { error: true };
      return { state: { 0: 'ended', 1: 'playing', 2: 'paused' }[said.info?.playerState], volume: said.info?.volume };
    }
  },
  vimeo: {
    id: /^\d{5,12}$/,
    origin: 'https://player.vimeo.com',
    path: (id) => `/video/${id}?autoplay=1&playsinline=1`,
    hello: [vimeo('ping')],
    ready: ['play', 'pause', 'ended', 'error'].map((name) => vimeo('addEventListener', name)),
    play: vimeo('play'),
    pause: vimeo('pause'),
    volume: (level) => vimeo('setVolume', level / 100),
    read(data) {
      const said = parsed(data);
      if (typeof said?.event !== 'string' && typeof said?.method !== 'string') return null;
      return { state: { play: 'playing', pause: 'paused', ended: 'ended' }[said.event], error: said.event === 'error' && !said.data?.method };
    }
  },
  tiktok: {
    id: /^\d{15,22}$/,
    origin: 'https://www.tiktok.com',
    path: (id) => `/player/v1/${id}?autoplay=1`,
    // It starts with its sound off, and doesn't hear this before it's playing.
    begun: tiktok('unMute'),
    play: tiktok('play'),
    pause: tiktok('pause'),
    // It has no volume to set, only its sound off and on.
    volume: (level) => tiktok(level < 50 ? 'mute' : 'unMute'),
    read(data) {
      const said = parsed(data);
      if (said?.['x-tiktok-player'] !== true) return null;
      return { state: said.type === 'onStateChange' ? { 0: 'ended', 1: 'playing', 2: 'paused' }[said.value] : undefined, error: said.type === 'onPlayerError' || said.type === 'onError' };
    }
  }
};

/**
 * The player a video plays in here, made from its site and which video it is, and nothing else of the card's.
 * @returns {{src:string, origin:string}|null}  null: it plays only on its own page
 */
export function playerOf(item) {
  const site = Object.hasOwn(PLAYERS, item?.from) ? PLAYERS[item.from] : null;
  const id = String(item?.video || '');
  return site?.id.test(id) ? { src: `${site.origin}${site.path(id)}`, origin: site.origin } : null;
}

/** How loud a video is while they or he talk, of 100. */
const QUIET = 15;
const HELLO_MS = 500;
/** How long a player's given to say it's playing (or can't), before it's taken as up; and to say it did as asked. */
const START_MS = 2500;
const DO_MS = 2000;
const onPhone = () => !!document.documentElement?.classList?.contains?.('phone');

/**
 * One video in its player.
 * @param {{autoplay:boolean, onFail:()=>void}} options  onFail: its site won't have it played here
 */
function createPlayer(item, { autoplay, onFail, fullScreen = true }) {
  const site = PLAYERS[item.from];
  const { src, origin } = playerOf(item);
  const el = make('iframe', 'gallery-player');
  let state = '';
  let heard = false;
  let begun = false;
  /** Asked to pause before it had started, still loading: it's paused as it starts. */
  let unwanted = false;
  let volume = 100;
  let ducked = false;
  /** Paused by the ducking and to be played again after it; and only once for each time he or they talk. */
  let held = false;
  let holds = 0;
  let hello = null;
  const waiting = new Set();

  const say = (message) => message && el.contentWindow?.postMessage(message, origin);
  /** Once `test` is true of it, or `ms` have gone. */
  const until = (test, ms) =>
    new Promise((resolve) => {
      const one = { test, done: (value) => (clearTimeout(one.timer), waiting.delete(one), resolve(value)) };
      one.timer = setTimeout(() => one.done(''), ms);
      waiting.add(one);
    });
  const settle = (what) => [...waiting].forEach((one) => one.test(what) && one.done(what));

  // An iPhone's page can't set how loud a video is, so there it's paused instead, and only if it was playing.
  function hold() {
    if (state !== 'playing' || held || holds) return;
    held = true;
    holds += 1;
    say(site.pause);
  }
  function duck(on) {
    if (on === ducked) return;
    ducked = on;
    if (onPhone()) {
      holds = 0;
      if (on) hold();
      else if (held) {
        held = false;
        say(site.play);
      }
    } else if (heard) say(site.volume?.(on ? QUIET : volume));
  }

  function took(event) {
    if (event.source !== el.contentWindow || event.origin !== origin) return;
    const said = site.read?.(event.data);
    if (!said) return;
    // As loud as they've made it themselves: what it goes back to. A player's first word is of how they left it the
    // last time, before anything here has turned it down.
    if ((!ducked || !heard) && Number.isFinite(said.volume)) volume = said.volume;
    if (!heard) {
      heard = true;
      clearInterval(hello);
      site.ready?.forEach(say);
      if (ducked && !onPhone()) say(site.volume?.(QUIET));
    }
    if (said.error) {
      settle('error');
      return void onFail();
    }
    if (!said.state || said.state === state) return;
    state = said.state;
    settle(state);
    if (state !== 'playing') return;
    if (!begun && !(ducked && !onPhone())) say(site.begun);
    begun = true;
    if (unwanted) {
      unwanted = false;
      return void say(site.pause);
    }
    if (ducked && onPhone()) hold();
  }
  addEventListener('message', took);
  el.addEventListener('load', () => {
    if (!site.hello || heard) return;
    clearInterval(hello);
    const greet = () => site.hello.forEach(say);
    greet();
    hello = setInterval(greet, HELLO_MS);
  });

  el.title = item.title;
  // YouTube won't play (its error 153) unless it's told what site it's on, and his pages tell no one by themselves.
  el.referrerPolicy = 'strict-origin-when-cross-origin';
  el.allow = `autoplay; encrypted-media; picture-in-picture${fullScreen ? '; fullscreen' : ''}`;
  el.setAttribute('sandbox', 'allow-scripts allow-same-origin allow-presentation allow-popups allow-popups-to-escape-sandbox');
  const from = autoplay ? src : src.replace('autoplay=1', 'autoplay=0');
  // No button for what it can't do there (YouTube's word for it).
  el.src = fullScreen || item.from !== 'youtube' ? from : `${from}&fs=0`;

  return {
    el,
    /** Playing, or not to be played here ('error'), or up with nothing said ('') after a moment. */
    started: site.read && autoplay ? until((what) => what === 'playing' || what === 'error', START_MS) : Promise.resolve(''),
    /** @returns {Promise<boolean>} whether it's playing now, or will be once they've done talking */
    async play() {
      if (!site.play) return false;
      unwanted = false;
      if (ducked && onPhone() && (held || state === 'paused' || state === 'ended')) return (held = true);
      if (state === 'playing') return true;
      say(site.play);
      return (await until((what) => what === 'playing', DO_MS)) === 'playing';
    },
    async pause() {
      if (!site.pause) return false;
      // Theirs to play again, not the ducking's.
      held = false;
      // Over already, it's as stopped as it gets: the player would say nothing more of it.
      if (state === 'paused' || state === 'ended') return true;
      say(site.pause);
      if (!begun) return (unwanted = true);
      return (await until((what) => what === 'paused', DO_MS)) === 'paused';
    },
    duck,
    end() {
      clearInterval(hello);
      removeEventListener('message', took);
      [...waiting].forEach((one) => one.done(''));
      el.remove();
    }
  };
}

// ——— The small ones: a row or a grid to choose from ———

/** A gallery's pictures or videos as they can be shown: with somewhere to go, and pictures only from https. */
const itemsOf = (card) =>
  (Array.isArray(card?.items) ? card.items : [])
    .map((item) => ({ ...item, title: String(item?.title || item?.site || ''), url: pageUrl(item?.url), thumb: httpsUrl(item?.thumb), image: httpsUrl(item?.image) }))
    .filter((item) => item.url && Number.isInteger(item.n));

const siteOf = (item) => String(item.site || new URL(item.url).hostname.replace(/^www\./, ''));
/** "in YouTube", "on example.com". */
const there = (item) => `${siteOf(item).includes('.') ? 'on' : 'in'} ${siteOf(item)}`;

/**
 * The pictures or videos small, each with the number it's asked for by ("play the second one"). One that plays only
 * on its own page is a link to it.
 * @param {object} card  main/gallery.js galleryCardOf
 * @param {{onOpen:(n:number)=>void}} options
 */
export function galleryElement(card, { onOpen }) {
  const videos = card.of === 'videos';
  const list = make('ol', `gallery-items ${videos ? 'videos' : 'pictures'}`);
  // Said to be one: Safari takes a list with no numbers of its own for none.
  list.setAttribute('role', 'list');
  for (const item of itemsOf(card)) {
    const away = videos && !playerOf(item);
    const button = away ? outLink(item.url, 'gallery-item') : make('button', 'gallery-item');
    if (!away) {
      button.type = 'button';
      button.addEventListener('click', () => onOpen(item.n));
    }
    const under = videos ? [item.channel, away ? siteOf(item) : ''].filter(Boolean).join(' · ') : '';
    const length = item.live ? 'Live' : item.length || '';
    button.title = item.title;
    button.setAttribute('aria-label', [`${item.n}. ${item.title}`, under, length, away ? `opens ${there(item)}` : ''].filter(Boolean).join(', '));
    const thumb = make('span', 'gallery-thumb');
    if (!videos) thumb.append(icon('i-picture'));
    if (item.thumb) thumb.append(picture(item.thumb, ''));
    if (videos) {
      const over = make('span', 'gallery-over');
      over.append(icon(away ? 'i-open' : 'i-play'));
      thumb.append(over);
    }
    thumb.append(make('span', 'gallery-n', String(item.n)));
    if (length) thumb.append(make('span', `gallery-length${item.live ? ' on-air' : ''}`, length));
    button.append(thumb, make('span', 'gallery-title', item.title));
    if (under) button.append(make('span', 'gallery-under', under));
    const row = make('li');
    row.append(button);
    list.append(row);
  }
  return list;
}

// ——— One of them, large ———

/**
 * One picture large, or one video in its player, inside `host`, with what it is, its page's link, arrows to the ones
 * either side and an ×. Round again past the last.
 * @param {object} options
 * @param {HTMLElement} options.host
 * @param {object} options.card
 * @param {number} options.n  the one to start on
 * @param {(n:number, how:{byHand:boolean})=>void} [options.onShow]  another's shown; byHand: by its arrows
 * @param {()=>void} [options.onClose]  its × was pressed, and it's been closed
 */
export function createStage({ host, card, n, autoplay = true, fullScreen = true, onShow = () => undefined, onClose = () => undefined }) {
  const items = itemsOf(card);
  const videos = card.of === 'videos';
  const what = videos ? 'video' : 'picture';
  let at = -1;
  let player = null;
  let ducked = false;

  const el = make('div', `gallery-stage ${videos ? 'videos' : 'pictures'}`);
  const view = make('div', 'gallery-view');
  const about = make('div', 'gallery-about');
  about.setAttribute('aria-live', 'polite');
  const bar = make('div', 'gallery-bar');
  const button = (className, glyph, label, press) => {
    const made = make('button', className);
    made.type = 'button';
    made.title = label;
    made.setAttribute('aria-label', label);
    made.append(icon(glyph));
    made.addEventListener('click', press);
    return made;
  };
  bar.append(about);
  if (items.length > 1) bar.append(button('gallery-step', 'i-back', `Previous ${what}`, () => move(-1, true)), button('gallery-step', 'i-forward', `Next ${what}`, () => move(1, true)));
  bar.append(button('gallery-close', 'i-close', `Close this ${what}`, () => {
    close();
    onClose();
  }));
  el.append(view, bar);
  el.addEventListener('keydown', (event) => {
    if (items.length < 2 || !['ArrowLeft', 'ArrowRight'].includes(event.key)) return;
    event.preventDefault();
    move(event.key === 'ArrowRight' ? 1 : -1, true);
  });
  host.append(el);

  /** Its page's link: "Open in YouTube". */
  function pageLink(item, className) {
    const link = outLink(item.url, className);
    link.setAttribute('aria-label', `Open ${there(item)}: ${item.title}`);
    link.append(icon('i-open'), make('span', '', `Open ${there(item)}`));
    return link;
  }

  /** What it'd be playing, still, with why it isn't and the link to where it does. */
  function still(item, why) {
    const box = make('div', 'gallery-still');
    if (item.thumb) box.append(picture(item.thumb, ''));
    const words = make('div', 'gallery-why');
    words.append(make('p', '', why), pageLink(item, 'gallery-link wide'));
    box.append(words);
    view.replaceChildren(box);
  }

  /** The small one at once, already here from the card, and the whole one in its place once it's come. */
  function showPicture(item) {
    return new Promise((resolve) => {
      const small = picture(item.thumb || item.image, '');
      const whole = item.thumb && item.image ? picture(item.image, '') : null;
      let left = whole ? 2 : 1;
      for (const img of [small, whole].filter(Boolean)) {
        img.loading = 'eager';
        img.alt = item.title;
        img.addEventListener('load', () => {
          if (img === whole && small.parentNode === view) view.replaceChildren(whole);
          resolve({ ok: true });
        });
        img.addEventListener('error', () => {
          left -= 1;
          if (left) return;
          if (small.parentNode === view) still(item, 'This picture won’t load.');
          resolve({ ok: false, text: 'That picture won’t load. Its page’s link is on the screen.' });
        });
      }
      view.replaceChildren(small);
      setTimeout(() => resolve({ ok: false, text: 'That picture’s slow to load. It’ll be on the screen when it’s here.' }), START_MS);
    });
  }

  async function showVideo(item) {
    if (!playerOf(item)) {
      still(item, `This one plays only ${there(item)}.`);
      return { ok: true, text: `That one plays only ${there(item)}. Its link is on the screen.` };
    }
    const mine = createPlayer(item, { autoplay, fullScreen, onFail: () => {
      if (player !== mine) return;
      player = null;
      mine.end();
      still(item, `${siteOf(item)} won’t let this one play here.`);
    } });
    player = mine;
    mine.duck(ducked);
    view.replaceChildren(mine.el);
    return (await mine.started) === 'error' ? { ok: false, text: `${siteOf(item)} won’t let that one play here. Its link is on the screen.` } : { ok: true };
  }

  /** @returns {Promise<{ok:boolean, text?:string}>} once it's really up, or can't be, with why */
  function go(index, byHand = false) {
    const item = items[index];
    if (!item) return Promise.resolve({ ok: false, text: `I don’t have that ${what}.` });
    // The same video again carries on where it is, rather than from its start.
    if (index === at && player) return player.play().then(() => ({ ok: true }));
    at = index;
    player?.end();
    player = null;
    const words = make('div', 'gallery-words');
    words.append(make('strong', '', item.title), make('span', '', [items.length > 1 ? `${item.n} of ${items.at(-1).n}` : '', item.channel, item.live ? 'Live' : item.length].filter(Boolean).join(' · ')));
    about.replaceChildren(words, pageLink(item, 'gallery-link'));
    const shown = videos ? showVideo(item) : showPicture(item);
    onShow(item.n, { byHand });
    return shown;
  }
  const move = (by, byHand = false) => go((at + by + items.length) % items.length, byHand);
  const show = (number) => go(items.findIndex((item) => item.n === number));

  function close() {
    player?.end();
    player = null;
    at = -1;
    el.remove();
  }

  const ready = show(n);
  return {
    el,
    /** How the one it started on went, as show says. */
    ready,
    show,
    next: () => move(1),
    back: () => move(-1),
    /** @returns {Promise<boolean>} whether it's doing it: false for a picture, or a player that can't be told */
    play: () => player?.play() ?? Promise.resolve(false),
    pause: () => player?.pause() ?? Promise.resolve(false),
    /** The whole window for it. @returns {boolean} false on a phone, where it has the whole screen already */
    bigger() {
      el.classList.add('bigger');
      return !onPhone();
    },
    /** They or he are talking (true), or have done: a video's turned down for it, or on a phone paused for it. */
    duck(on) {
      ducked = !!on;
      player?.duck(ducked);
    },
    close,
    get n() {
      return items[at]?.n ?? null;
    }
  };
}

// ——— Over the page ———

/** The one that's up on this page: {card, stage, end}. */
let up = null;
/** They or he are talking now. */
let talking = false;

const tell = (message) => {
  try {
    return Promise.resolve(chrome.runtime.sendMessage({ type: 'jester/gallery', ...message })).catch(() => null);
  } catch {
    return Promise.resolve(null);
  }
};

/**
 * One of a card's, large, over the page: moved to if the card's already up. In a dialog of the body's own, never in
 * the card, so what's drawn again underneath leaves it be.
 *
 * Not a modal one (showModal): that's above everything there is, and puts the rest of the page out of reach, so a
 * timer ringing over a video on the phone had its Stop where nobody could see or press it (2026-12-25). It's over the
 * page's screens, which are put out of reach by hand, and under the notes at the top (toasts.js, or the island's pill)
 * and the website's own boxes (web/shim.js). Nor is it called modal to VoiceOver, which would leave those out.
 * @param {{byVoice?:boolean}} [options]  asked of him, who knows already; by hand, he's told what's up
 * @returns {Promise<{ok:boolean, text?:string}>} once it's really up
 */
export function openGallery(card, n, { byVoice = false } = {}) {
  if (!itemsOf(card).some((item) => item.n === n)) return Promise.resolve({ ok: false, text: 'I don’t have that one.' });
  if (!byVoice) tell({ op: 'opened', id: card.id, n, card });
  if (up?.card.id === card.id) return up.stage.show(n);
  closeGallery();
  const priorFocus = document.activeElement;
  // One that is modal (cards.js: a briefing's calendar) would be over this one.
  for (const other of document.querySelectorAll('dialog[open]')) other.close?.();
  const under = [...document.querySelectorAll('#screens, #research-progress')];
  for (const one of under) one.inert = true;
  const veil = make('div', 'gallery-veil');
  const dialog = make('dialog', 'gallery-dialog');
  dialog.setAttribute('aria-label', `${card.of === 'videos' ? 'Videos' : 'Pictures'}${card.query ? `: ${card.query}` : ''}`);
  dialog.setAttribute('open', '');
  veil.append(dialog);
  document.body.append(veil);
  const end = (byHand = false) => {
    if (up !== mine) return;
    up = null;
    mine.stage.close();
    veil.remove();
    removeEventListener('keydown', escape, true);
    // Before the focus goes back: nothing in what's out of reach takes it.
    for (const one of under) one.inert = false;
    priorFocus?.focus?.({ preventScroll: true });
    if (byHand) tell({ op: 'closed', id: card.id });
  };
  const stage = createStage({ host: dialog, card, n, onShow: (now, { byHand }) => byHand && tell({ op: 'opened', id: card.id, n: now, card }), onClose: () => end(true) });
  const mine = { card, stage, end };
  up = mine;
  stage.duck(talking);
  // Escape is this one's, wherever the focus is: taken first, or the page's own (home.js) would go back a screen too.
  function escape(event) {
    if (event.key !== 'Escape') return;
    event.preventDefault();
    event.stopPropagation();
    end(true);
  }
  addEventListener('keydown', escape, true);
  veil.addEventListener('click', (event) => event.target === veil && end(true));
  dialog.querySelector('.gallery-close')?.focus?.();
  return stage.ready;
}

/**
 * Closed, if one's up.
 * @param {{byHand?:boolean}} [options]  something they pressed closed it, and he's to be told
 * @returns {boolean} whether one was
 */
export function closeGallery({ byHand = false } = {}) {
  if (!up) return false;
  up.end(byHand);
  return true;
}

/** Whether one's over the page now, with what's on his screen out of sight under it. */
export const galleryUp = () => !!up;

/** What he's asked of it, done here. @returns {Promise<{ok:boolean, text?:string}>} */
async function asked({ op, card, n }) {
  if (op === 'open') {
    const shown = await openGallery(card, n, { byVoice: true });
    const item = card.of === 'videos' && itemsOf(card).find((one) => one.n === n);
    if (!item || playerOf(item)) return shown;
    // It plays only on its own page: opened there, as a source's page is.
    const opened = await chrome.runtime.sendMessage({ type: 'jester/research', op: 'open', url: item.url }).catch(() => null);
    return opened?.ok ? { ok: true, text: `That one plays only ${there(item)}, so I opened it there.` } : shown;
  }
  // With no words: main then knows it isn't up any more, and "pause" is the music's again (main/gallery.js act).
  if (!up) return { ok: false };
  const { stage, card: { of } } = up;
  if (op === 'close') return { ok: closeGallery() };
  if (op === 'next' || op === 'back') return stage[op]();
  if (op === 'bigger') return stage.bigger() ? { ok: true } : { ok: false, text: 'That’s as big as it goes here.' };
  if (op === 'play' || op === 'pause') return (await stage[op]()) ? { ok: true } : { ok: false, text: of === 'videos' ? `I couldn’t ${op} it from here.` : 'That’s a picture.' };
  return { ok: false };
}

/** After this long thinking, a video's back as it was: longer than he takes to answer most things. */
const THINKING_MS = 6000;

/**
 * Listens for what's asked of the gallery by voice (main: `jester/gallery`), and for them or him talking, which the
 * page's own state says (home.js mood, from the same frames as his pill). Called once, by the page.
 */
export function watchGallery() {
  chrome.runtime.onMessage.addListener((message) => {
    if (message?.type !== 'jester/gallery' || !message.ask) return;
    asked(message)
      .catch(() => ({ ok: false }))
      .then(({ ok, text }) => {
        const n = up?.stage.n;
        // Up all the same, with why it isn't playing: he's to know "close it" is about this.
        if (!ok && message.op === 'open' && n) tell({ op: 'opened', id: up.card.id, n, card: up.card });
        return tell({ op: 'did', ask: message.ask, ok: ok === true, ...(n ? { n } : {}), ...(text ? { text } : {}) });
      });
  });
  // This Mac's own settings opened in the website's window's place (main/windows.js): only hidden, it would play on.
  addEventListener('jester-away', () => void up?.stage.pause());
  let timer = null;
  let was = document.body.dataset.state;
  const hush = (on) => {
    talking = on;
    up?.stage.duck(on);
  };
  const heed = () => {
    const { state, waiting } = document.body.dataset;
    // Said again as he goes on (each step of a search): counted from when he began, or it'd never be back.
    if (state === 'thinking' && was === 'thinking') return;
    clearTimeout(timer);
    if (state === 'thinking') {
      // Between their words and his it stays down, or it'd come up for a second and go down again.
      if (was === 'listening') hush(true);
      timer = setTimeout(() => hush(false), THINKING_MS);
      // Not for the mic only being open after he's done (home.js `waiting`), nobody talking yet: until 2026-12-25 a
      // video asked for aloud on the phone was paused as it began, for the 12 seconds they might have said more in.
    } else hush(state === 'speaking' || (state === 'listening' && !waiting));
    was = state;
  };
  new MutationObserver(heed).observe(document.body, { attributes: true, attributeFilter: ['data-state', 'data-waiting'] });
}

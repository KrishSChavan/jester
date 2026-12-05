/**
 * Verification codes that come by text, kept for a few minutes in this process's memory and nowhere else, and
 * handed to a sign-in Jester is doing for the user: the agent that's working the page or the app asks for "the code
 * for here", and gets the figures to type, which no model ever sees. The user, 2026-12-04: "Ensure that the
 * messaging integration and automation agent communicate directly through a secure local interface without
 * requiring the AI model itself to receive the raw verification code."
 *
 * A sign-in that wants a code is registered (expect) with where it's happening: the site (its host) or the app, the
 * service, when it began, and the user's own words for the task. A code is matched to it (match) only when:
 *   - it came after the sign-in began (less a few minutes: the text can beat the agent to the page);
 *   - it's still good (CODE_LIFE_MS) and has never been used: a code is used once;
 *   - it's for that place: bound to the site in its own words ("@accounts.example.com #123456"), or naming the service
 *     whose site or app it is. A code that names another service is never used there;
 *   - the place hasn't changed since the sign-in began;
 *   - the user's words were a sign-in (or the service), else they're asked first.
 * Two codes that fit, one that names no service, or anything else unclear: the user is asked, never told the figures.
 *
 * What's kept is never written down: not to disk, not to a log, not to a model. Logs say only that a code came and
 * whose it was. Its figures are wiped HIDE_MS after it came; until then `scrub` takes them out of anything a model
 * is about to read (a screen's words, a page's outline), and `hiding` keeps pictures of the screen from being sent.
 */

/** Figures as they're said, or heard back: "oh" for zero as often as not. */
const SPOKEN_DIGITS = ['(?:zero|oh|o)', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine'];

/** A code is good this long after it came. Most say five or ten minutes. */
export const CODE_LIFE_MS = 10 * 60_000;
/** Its figures are kept out of what models see, and pictures withheld, this long after it came. Then they're wiped. */
export const HIDE_MS = 15 * 60_000;
/** A code that came this long before a sign-in was registered can still be that sign-in's. */
export const SLACK_MS = 3 * 60_000;
/** How long a sign-in waits for its code to come. */
export const WAIT_MS = 90_000;
/** A sign-in nobody finished is let go after this long. */
const REQUEST_LIFE_MS = 15 * 60_000;
const SWEEP_MS = 60_000;

/**
 * Where a code that names a service may be typed: that service's own sites, and no others. Only the domains here (and
 * their subdomains) count: "attacker.github.io" is no GitHub sign-in, and a code naming a service that isn't listed
 * is asked about, never assumed.
 */
const SITES = {
  google: ['google.com', 'gmail.com', 'youtube.com'],
  apple: ['apple.com', 'icloud.com'],
  microsoft: ['microsoft.com', 'live.com', 'microsoftonline.com', 'outlook.com', 'office.com', 'xbox.com', 'hotmail.com', 'bing.com'],
  amazon: ['amazon.com', 'amazon.co.uk', 'amazon.ca', 'amazon.de', 'amazon.in', 'primevideo.com'],
  facebook: ['facebook.com', 'meta.com', 'messenger.com'],
  instagram: ['instagram.com'],
  whatsapp: ['whatsapp.com'],
  x: ['twitter.com', 'x.com'],
  uber: ['uber.com'],
  lyft: ['lyft.com'],
  paypal: ['paypal.com'],
  venmo: ['venmo.com'],
  cashapp: ['cash.app', 'square.com'],
  chase: ['chase.com'],
  bankofamerica: ['bankofamerica.com'],
  wellsfargo: ['wellsfargo.com'],
  capitalone: ['capitalone.com'],
  citi: ['citi.com', 'citibank.com'],
  americanexpress: ['americanexpress.com'],
  discover: ['discover.com'],
  schwab: ['schwab.com'],
  fidelity: ['fidelity.com'],
  discord: ['discord.com'],
  steam: ['steampowered.com', 'steamcommunity.com'],
  github: ['github.com'],
  coinbase: ['coinbase.com'],
  robinhood: ['robinhood.com'],
  netflix: ['netflix.com'],
  hulu: ['hulu.com'],
  disney: ['disneyplus.com', 'disney.com'],
  spotify: ['spotify.com'],
  linkedin: ['linkedin.com'],
  snapchat: ['snapchat.com'],
  tiktok: ['tiktok.com'],
  telegram: ['telegram.org'],
  signal: ['signal.org'],
  doordash: ['doordash.com'],
  airbnb: ['airbnb.com'],
  dropbox: ['dropbox.com'],
  slack: ['slack.com'],
  zoom: ['zoom.us', 'zoom.com'],
  okta: ['okta.com'],
  duo: ['duosecurity.com', 'duo.com'],
  yahoo: ['yahoo.com'],
  stripe: ['stripe.com'],
  shopify: ['shopify.com'],
  ebay: ['ebay.com'],
  walmart: ['walmart.com'],
  target: ['target.com'],
  verizon: ['verizon.com'],
  att: ['att.com'],
  tmobile: ['t-mobile.com'],
  canvas: ['instructure.com'],
  epicgames: ['epicgames.com'],
  roblox: ['roblox.com'],
  nintendo: ['nintendo.com'],
  playstation: ['playstation.com', 'sonyentertainmentnetwork.com'],
  zelle: ['zellepay.com'],
  openai: ['openai.com', 'chatgpt.com'],
  anthropic: ['anthropic.com', 'claude.ai'],
  reddit: ['reddit.com'],
  twitch: ['twitch.tv'],
  bookingcom: ['booking.com'],
  expedia: ['expedia.com']
};
/** Hosts anyone can have a site under: a name before one of these is the site owner's, not the service's. */
const SHARED_HOSTS = ['github.io', 'gitlab.io', 'herokuapp.com', 'vercel.app', 'netlify.app', 'pages.dev', 'workers.dev', 'web.app', 'firebaseapp.com', 'appspot.com', 'blogspot.com', 'wordpress.com', 'wixsite.com', 'squarespace.com', 'glitch.me', 'repl.co', 'replit.app', 'azurewebsites.net', 'cloudfront.net', 'amazonaws.com', 'googleusercontent.com', 'ngrok.io', 'ngrok-free.app', 'onrender.com', 'fly.dev', 'surge.sh', 'carrd.co', 'notion.site', 'webflow.io', 'sites.google.com', 'framer.website'];
/** Browsers: their name says nothing of the site in them. */
const BROWSERS = /^(?:safari|google chrome|chrome|chromium|arc|firefox|microsoft edge|edge|brave browser|brave|opera|vivaldi|orion|duckduckgo|sigmaos|zen browser|zen)(?: (?:beta|canary|dev|nightly|technology preview))?$/i;

const squash = (text) => String(text ?? '').toLowerCase().replace(/[^a-z0-9]/g, '');
/** A host as compared: lower case, no "www.", no port. */
export const hostOf = (value) => {
  const raw = String(value ?? '').trim().toLowerCase();
  if (!raw) return '';
  try {
    return new URL(/^[a-z]+:\/\//.test(raw) ? raw : `https://${raw}`).hostname.replace(/^www\./, '');
  } catch {
    return '';
  }
};
/** Whether `host` is `domain` or one of its subdomains. */
const within = (host, domain) => !!host && !!domain && (host === domain || host.endsWith(`.${domain}`));
/** The part of a host that names who it is: "accounts.google.com" → "google", "login.chase.co.uk" → "chase". */
export function siteName(host) {
  const parts = hostOf(host).split('.').filter(Boolean);
  if (parts.length < 2) return parts[0] || '';
  // On a host anyone can have a site under, the site is the name before it ("me.github.io" is "me").
  const shared = SHARED_HOSTS.find((suffix) => within(parts.join('.'), suffix));
  if (shared) return parts.length > shared.split('.').length ? parts.at(-shared.split('.').length - 1) : '';
  const short = parts.length >= 3 && parts.at(-1).length === 2 && ['co', 'com', 'org', 'net', 'ac', 'gov'].includes(parts.at(-2));
  return parts.at(short ? -3 : -2) || '';
}
export const isBrowser = (app) => BROWSERS.test(String(app ?? '').trim());

/**
 * How well a code fits a place: 'sure' (bound to that site), 'match' (names its service, and the place is one of
 * that service's own sites or apps), 'maybe' (can't be told: names no service, a service that isn't listed whose name
 * the site carries, or a browser whose site couldn't be read; always asked about), 'other' (another site's or
 * service's: never used there). Where the site is known, it alone decides: an app's name is never taken for it.
 * @param {{service?:string, domain?:string, bound?:boolean}} code
 * @param {{host?:string, app?:string}} place
 */
export function fit(code, place) {
  const host = hostOf(place?.host);
  if (code.bound && code.domain) {
    if (host) return within(host, code.domain) ? 'sure' : 'other';
    return isBrowser(place?.app) ? 'maybe' : 'other';
  }
  const named = squash(code.service);
  if (!named) return 'maybe';
  const sites = SITES[named];
  if (host) {
    // Anyone's site under a host like sites.google.com or github.io is never the service's own sign-in.
    if (SHARED_HOSTS.some((suffix) => within(host, suffix))) return 'other';
    if (sites) return sites.some((domain) => within(host, domain)) ? 'match' : 'other';
    // A service that isn't listed, at a site carrying its name ("Acme" at login.acme.com): likely, so asked about.
    const ownSite = hostOf(code.service);
    if (ownSite && within(host, ownSite)) return 'maybe';
    return named.length >= 3 && squash(siteName(host)) === named ? 'maybe' : 'other';
  }
  // No site: an app's own window. A browser whose site couldn't be read can't be told apart: asked.
  const app = String(place?.app ?? '');
  if (!app || isBrowser(app)) return 'maybe';
  const appName = squash(app);
  return appName && (appName === named || appName.startsWith(named) || named.startsWith(appName)) ? 'match' : 'other';
}

/**
 * Whether the user's words for a task were a sign-in: signing or logging in, two-factor, or a verification code, in
 * so many words. Anything else ("check my Hulu watchlist", a page that happens to ask) has them asked first.
 */
export function signInAsked(said) {
  return /\b(?:sign|log)(?:ging)?\s?(?:me\s|us\s|back\s)?(?:in|into|on|onto)\b|\b(?:log|sign)-?in\b|\blogin\b|\b2fa\b|\btwo[- ](?:factor|step)\b|\bverification code\b|\bone[- ]time (?:code|password)\b|\bauthenticat\w*/i.test(String(said ?? ''));
}

/** A place as it's said to the user: "accounts.google.com", or the app's name. */
const placeWords = (place) => hostOf(place?.host) || String(place?.app || 'there');
const whenWords = (ms) => new Date(ms).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
const codeWords = (code) => (code.service ? `${code.service}` : code.sender ? `a number ending ${String(code.sender).replace(/\D/g, '').slice(-4) || code.sender}` : 'a sender that didn’t say who it was');

/**
 * @param {object} [deps]
 * @param {() => number} [deps.now]
 * @param {(...parts:any[]) => void} [deps.log]  told only whose a code was, never its figures
 */
export function createCodes({ now = Date.now, log = () => undefined, setTimer = setTimeout, clearTimer = clearTimeout } = {}) {
  /** id → {id, code, service, domain, bound, sender, at, used, usedFor} */
  const codes = new Map();
  /** id → {id, place, said, since, by, waiting:Set, done} */
  const requests = new Map();
  let nextCode = 0;
  let nextRequest = 0;
  let sweeper = null;
  /** Called with each new code, to wake whoever's waiting for one. */
  const waiters = new Set();

  function sweep() {
    const time = now();
    for (const [id, code] of codes) if (time - code.at > HIDE_MS) codes.delete(id);
    for (const [id, request] of requests) if (time - request.since > REQUEST_LIFE_MS) requests.delete(id);
    if (!codes.size && sweeper !== null) {
      clearTimer(sweeper);
      sweeper = null;
    }
  }
  const keepSweeping = () => {
    if (sweeper === null) {
      sweeper = setTimer(function again() {
        sweeper = null;
        sweep();
        if (codes.size) keepSweeping();
      }, SWEEP_MS);
      sweeper?.unref?.();
    }
  };

  /** The codes a sign-in could use now: good, unused, and come since it began (less SLACK_MS). */
  const usable = (request) => [...codes.values()].filter((code) => !code.used && now() - code.at < CODE_LIFE_MS && code.at >= request.since - SLACK_MS);

  /**
   * Which code a sign-in gets, asking the user where it isn't plain. Null with a reason when none, or they said no.
   * @returns {Promise<{code?:object, why?:string, wait?:boolean}>}
   */
  async function choose(request, { confirm, pick }) {
    const fitting = usable(request).map((code) => ({ code, how: fit(code, request.place) })).filter((one) => one.how !== 'other');
    const sure = fitting.filter((one) => one.how === 'sure' || one.how === 'match').map((one) => one.code).sort((a, b) => b.at - a.at);
    const maybe = fitting.filter((one) => one.how === 'maybe').map((one) => one.code).sort((a, b) => b.at - a.at);
    const where = placeWords(request.place);
    if (sure.length === 1) return { code: sure[0] };
    if (sure.length > 1) {
      // Sent again: the newest is the one a site takes, but which is theirs to say.
      const services = new Set(sure.map((code) => squash(code.service)));
      if (services.size === 1) {
        const yes = await confirm(`${sure.length} ${codeWords(sure[0])} codes came in for this sign-in. Use the newest one, from ${whenWords(sure[0].at)}`);
        return yes ? { code: sure[0] } : { why: 'The user didn’t want the newest code used.' };
      }
      const options = sure.slice(0, 4).map((code) => `The ${codeWords(code)} code from ${whenWords(code.at)}`);
      const answer = await pick(`More than one verification code came in. Which is for ${where}`, options);
      const at = options.indexOf(answer);
      return at >= 0 ? { code: sure[at] } : { why: 'The user didn’t choose a code.' };
    }
    if (maybe.length === 1) {
      const yes = await confirm(`A verification code just came from ${codeWords(maybe[0])}, and it doesn’t say what it’s for. Use it to sign in at ${where}`);
      return yes ? { code: maybe[0] } : { why: 'The user didn’t want that code used here.' };
    }
    if (maybe.length > 1) {
      const options = maybe.slice(0, 4).map((code) => `The one from ${codeWords(code)} at ${whenWords(code.at)}`);
      const answer = await pick(`Some verification codes came in that don’t say what they’re for. Which is for ${where}`, options);
      const at = options.indexOf(answer);
      return at >= 0 ? { code: maybe[at] } : { why: 'The user didn’t choose a code.' };
    }
    return { wait: true };
  }

  const api = {
    /**
     * A code that's come by text (the watcher, classify.js codeIn). Its figures stay here.
     * @returns {{id:string, waited:boolean}} waited: a sign-in in progress may be waiting for it
     */
    arrived({ code, service = '', domain = '', bound = false, sender = '', at = now() }) {
      const id = `c${++nextCode}`;
      codes.set(id, { id, code: String(code), service: String(service || ''), domain: String(domain || '').toLowerCase(), bound: bound === true, sender: String(sender || ''), at: Math.min(Number(at) || now(), now()), used: false, usedFor: null });
      keepSweeping();
      log(`codes: a verification code came${service ? ` from ${service}` : ''}`);
      for (const wake of [...waiters]) wake();
      const waited = [...requests.values()].some((request) => !request.done && fit(codes.get(id), request.place) !== 'other');
      return { id, waited };
    },

    /**
     * A sign-in that wants a code, registered by whoever's doing it.
     * @param {{place:{host?:string, app?:string, service?:string}, said?:string, by?:'browser'|'computer', since?:number, account?:string}} attempt
     *   place: where the code goes (the tab's site, or the app); said: the user's own words for the task; since: when
     *   the task began, if before now
     */
    expect({ place = {}, said = '', by = 'computer', since = now(), account = '' } = {}) {
      const id = `s${++nextRequest}`;
      requests.set(id, { id, place: { host: hostOf(place.host), app: String(place.app || ''), service: String(place.service || '') }, said: String(said || '').slice(0, 600), by, since: Math.min(Number(since) || now(), now()), account: String(account || '').slice(0, 120), done: false });
      log(`codes: a sign-in at ${placeWords(requests.get(id).place)} is waiting for a code`);
      return { id };
    },

    /**
     * The code for a registered sign-in, waited for up to `waitMs`, and used up: never handed out again.
     * @param {string} id
     * @param {object} options
     * @param {{host?:string, app?:string}} [options.place]  where the code will be typed now: a different place than
     *   the sign-in began at is asked about first
     * @param {(label:string) => Promise<boolean>} options.confirm  a yes or a no from the user
     * @param {(question:string, options:string[]) => Promise<string|null>} options.pick  one of options, or null
     * @param {AbortSignal} [options.signal]
     * @returns {Promise<{ok:true, code:string, service:string}|{ok:false, why:string, reason:string}>}
     */
    async match(id, { place = null, confirm = async () => false, pick = async () => null, signal = null, waitMs = WAIT_MS } = {}) {
      const request = requests.get(id);
      if (!request || request.done) return { ok: false, reason: 'gone', why: 'That sign-in isn’t waiting for a code any more.' };
      const nowAt = place ? { host: hostOf(place.host), app: String(place.app || '') } : null;
      // Somewhere else than it began: a code for one site is never typed into another without the user.
      if (nowAt && ((request.place.host && nowAt.host && siteName(nowAt.host) !== siteName(request.place.host)) || (request.place.app && nowAt.app && squash(nowAt.app) !== squash(request.place.app)))) {
        const yes = await confirm(`The sign-in moved from ${placeWords(request.place)} to ${placeWords(nowAt)}. Use a texted code there`);
        if (!yes) return { ok: false, reason: 'refused', why: 'The page asking for the code isn’t where the sign-in began, and the user didn’t want it used there.' };
        request.place = { ...request.place, ...nowAt };
      }
      const until = now() + Math.max(0, waitMs);
      let asked = signInAsked(request.said) || !!request.allowed;
      for (;;) {
        if (signal?.aborted) return { ok: false, reason: 'stopped', why: 'Stopped.' };
        const fitting = usable(request).filter((code) => fit(code, request.place) !== 'other');
        let chosen = null;
        if (fitting.length && !asked) {
          // Not a sign-in they asked for in so many words: a code is used only with their yes. With one code that
          // fits, that one yes is all that's asked: it says whose code it is.
          const only = fitting.length === 1 ? fitting[0] : null;
          const yes = await confirm(`${placeWords(request.place)} is asking for a verification code. Use the ${only ? `${codeWords(only)} ` : ''}code that came by text`);
          if (signal?.aborted) return { ok: false, reason: 'stopped', why: 'Stopped.' };
          if (!yes) return { ok: false, reason: 'refused', why: 'The user didn’t want a texted code used here.' };
          asked = true;
          request.allowed = true;
          if (only) chosen = { code: only };
        }
        chosen ||= await choose(request, { confirm, pick });
        if (signal?.aborted) return { ok: false, reason: 'stopped', why: 'Stopped.' };
        if (chosen.code) {
          // Used the moment it's handed out: a second sign-in, or this one again, never gets it.
          if (chosen.code.used) continue;
          chosen.code.used = true;
          chosen.code.usedFor = request.id;
          log(`codes: a ${chosen.code.service || 'verification'} code went to the sign-in at ${placeWords(request.place)}`);
          return { ok: true, code: chosen.code.code, service: chosen.code.service };
        }
        if (!chosen.wait) return { ok: false, reason: 'refused', why: chosen.why || 'No code was chosen.' };
        const left = until - now();
        if (left <= 0) return { ok: false, reason: 'none', why: 'No verification code for this came by text.' };
        await new Promise((resolve) => {
          let timer = null;
          const wake = () => {
            waiters.delete(wake);
            if (timer !== null) clearTimer(timer);
            signal?.removeEventListener?.('abort', wake);
            resolve();
          };
          waiters.add(wake);
          timer = setTimer(wake, Math.min(left, 2000));
          signal?.addEventListener?.('abort', wake, { once: true });
        });
      }
    },

    /** The sign-in is over: worked or not. Its code (if it had one) stays used. */
    complete(id, { ok = true } = {}) {
      const request = requests.get(id);
      if (!request) return false;
      request.done = true;
      requests.delete(id);
      log(`codes: the sign-in at ${placeWords(request.place)} ${ok ? 'went through' : 'didn’t go through'}`);
      return true;
    },
    cancel(id) {
      const request = requests.get(id);
      if (!request) return false;
      requests.delete(id);
      log(`codes: the sign-in at ${placeWords(request.place)} was called off`);
      return true;
    },
    /** Whether a sign-in is waiting for a code now: then a code that comes isn't read out. */
    get pending() {
      return [...requests.values()].filter((request) => !request.done).length;
    },
    /** Whether a code was used by, or is held for, a sign-in. */
    used(codeId) {
      return !!codes.get(codeId)?.used;
    },
    /** What a model may be told of the codes lately: whose and when, never the figures. */
    recent(withinMs = 60 * 60_000) {
      return [...codes.values()].filter((code) => now() - code.at <= withinMs).sort((a, b) => b.at - a.at)
        .map((code) => ({ service: code.service, sender: code.sender ? `…${String(code.sender).replace(/\D/g, '').slice(-4) || 'text'}` : '', at: code.at, used: code.used, good: !code.used && now() - code.at < CODE_LIFE_MS }));
    },
    /**
     * The newest code still kept, for saying aloud on this Mac when the user asks for it (never for a model): of a
     * service, when one's named. Null when there's none.
     */
    latest(service = '') {
      const named = squash(service);
      return [...codes.values()].filter((code) => !named || (!!squash(code.service) && (squash(code.service).includes(named) || named.includes(squash(code.service))))).sort((a, b) => b.at - a.at)
        .map((code) => ({ code: code.code, service: code.service, at: code.at, used: code.used }))[0] || null;
    },
    /** Whether a code is recent enough that a picture of the screen could show it: pictures aren't sent while so. */
    get hiding() {
      return [...codes.values()].some((code) => now() - code.at < HIDE_MS);
    },
    /**
     * Words a model is about to read, with every recent code's figures taken out (as typed, or split by a space or a
     * hyphen). Everything a model's shown of a screen or a page goes through this.
     */
    scrub(text) {
      let out = String(text ?? '');
      if (!codes.size || !out) return out;
      for (const code of codes.values()) {
        if (now() - code.at >= HIDE_MS || code.code.length < 3) continue;
        const pattern = code.code.split('').map((char) => char.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('[\\s-]?');
        out = out.replace(new RegExp(`(?<![A-Za-z0-9])${pattern}(?![A-Za-z0-9])`, 'gi'), '[verification code]');
        // And as it's said, or heard back: "four, eight, two…" (a letter as itself).
        const spoken = code.code.split('').map((char) => (/\d/.test(char) ? SPOKEN_DIGITS[Number(char)] : char.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))).join('[\\s,.;-]+');
        out = out.replace(new RegExp(`\\b${spoken}\\b`, 'gi'), '[verification code]');
      }
      return out;
    },
    /** Everything forgotten at once: the switch turned off, or Jester quitting. */
    clear() {
      codes.clear();
      requests.clear();
      for (const wake of [...waiters]) wake();
      if (sweeper !== null) clearTimer(sweeper);
      sweeper = null;
    }
  };
  return api;
}

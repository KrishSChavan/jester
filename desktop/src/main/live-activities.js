/**
 * Live Activities on his iPhone app's lock screen and in its Dynamic Island (the user, 2026-12-08: "widgets … for
 * things such as timers, or running tasks so I can see it on my lockscreen instead of having to open the app on my
 * phone"). Their choices: Live Activities, for timers, tasks he's running (still going after a few seconds),
 * reminders due within the hour and his questions; put up by themselves, for what's asked at the Mac too; buttons to
 * stop a timer or a task, a reminder done or snoozed, and a question answered (Face ID first, on the phone); a
 * question shows what it's about, never the words of it; and his Nightshade look.
 *
 * An activity is started on a phone by Apple's push service, wherever it was asked for: the app gives a token for that
 * each time it opens (push-to-start, iOS 17.2 and on; native/jester-phone LiveLink.swift). iOS then wakes the app to
 * hand over a token of the activity's own, which updates and ends it. Each phone is known by an id the app made, and
 * reaches his server itself (POST /live, web-gateway.js), since iOS wakes it with no page open.
 *
 * Here: which phones there are and their tokens (kept, private), what's on their lock screens (kept, so a restart
 * neither starts them again nor loses them), and the pushes. What an item is, and when, is main.js's to say (show and
 * end); the words and the look are the app's own (Shared/JesterActivity.swift decodes `contentState`).
 */

/** The kinds the app draws, each its own look (Shared/ActivityViews.swift). */
export const KINDS = Object.freeze(['timer', 'task', 'reminder', 'question']);
/** The ActivityAttributes type the app declares (Shared/JesterActivity.swift): Apple's push names it. */
export const ATTRIBUTES_TYPE = 'JesterActivityAttributes';
/** iOS shows only so many of one app's at once: more than this aren't started. */
export const MOST = 4;
/** What's done (a task finished, a timer that rang) stays on the lock screen this long: for a glance, then gone. */
export const DONE_KEPT_S = 10 * 60;
/** Updates as a task goes, step by step, no more often than this: Apple budgets them. */
export const STEP_MS = 4000;
/** An end Apple didn't take (late, out of reach) is tried once more after this. */
export const END_RETRY_MS = 30_000;
/** What's been ended is remembered this long, so a token for it coming late gets the same end, not a blank one. */
const ENDED_KEPT_MS = (DONE_KEPT_S + 5 * 60) * 1000;
/** A start with no token come back from the phone in this long never came to anything there: it may be tried again. */
const PENDING_MS = 2 * 60 * 1000;
/** A phone not heard from in this long is let go: the app was removed, or put away for good. */
const PHONE_KEPT_MS = 30 * 24 * 60 * 60 * 1000;
const STORE = 'liveActivities';
const ID = /^[A-Za-z0-9._:-]{1,80}$/;
const PHONE_ID = /^[A-Za-z0-9-]{8,64}$/;
const TOKEN = /^[0-9a-f]{64,400}$/;

const plain = (value, most) => String(value ?? '').replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2060-\u2069\ufeff]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, most);
const seconds = (ms) => (Number.isFinite(ms) && ms > 0 ? Math.round(ms / 1000) : 0);

/**
 * A text's question: `kind` 'text', as messages/index.js asks it (carried with the question from the Mac to here), or
 * by how it begins, for a Mac from before that says no kind and for the computer's own "Send “…” in Messages"
 * (agent/actions.js askLabel). Only its start is looked at: the words may hold quotes of their own (“no way”, a 12"
 * pizza), and a long one comes here cut short (remote-hands.js keeps 300 characters of a Mac's question), so until
 * 2026-12-19 a pattern of the whole question let both keep their Yes and No, and their words, on the lock screen.
 */
const TEXT_START = /^(?:Send|Reply) [“"]/i;
export const textQuestion = (question, kind = '') => kind === 'text' || TEXT_START.test(plain(question, 300));

/**
 * A text's question as the lock screen says it: who it's for, never a word of it. Who is what follows the text's last
 * closing quote ("… to Mom"), which no name has a quote in. A question long enough to have been cut short names no
 * one: what's at its end may be the text's own words.
 */
function textTitle(question) {
  const asked = plain(question, 300).replace(/\?+$/, '').trimEnd();
  const reply = /^Reply\b/i.test(asked);
  // 280, not 300: a cut one's runs of spaces were made one on the way (main.js showAsking), so it may be a little shorter.
  const whole = asked.length < 280 ? asked : '';
  const to = whole.match(/[”"] to ([^“”"]{1,80})$/)?.[1].trim();
  if (to) return reply ? `Reply to ${to}?` : `Send a text to ${to}?`;
  const app = whole.match(/[”"] in ([^“”"]{1,60})$/)?.[1].trim();
  if (app) return `${reply ? 'Reply' : 'Send a message'} in ${app}?`;
  return reply ? 'Reply to a text?' : 'Send a text?';
}

/**
 * What the lock screen says of a question (the user's choice, 2026-12-08: "What, not the words"): "Send “running late”
 * to Mom?" is "Send a text to Mom?". A quoted name short enough to be a button's or an app's stays ("Press “Send” in
 * Mail?"); longer quoted words go. A text's says none of its words, whatever they hold (textQuestion).
 * @param {{kind?:string}} [more]  `kind` 'text': a text's, as it was asked
 */
export function privateQuestion(question, { kind = '' } = {}) {
  if (textQuestion(question, kind)) return textTitle(question);
  let text = plain(question, 300);
  text = text.replace(/[“"]([^”"]*)[”"]/g, (whole, inside) => (inside.length <= 24 ? whole : '“…”'));
  text = text.replace(/\?*$/, '?');
  return text.length > 140 ? `${text.slice(0, 138).trimEnd()}…?` : text;
}

/**
 * The buttons a question gets on the lock screen. None for a text's (step 3, 2026-12-18), as an email's have none
 * (main.js showAsking): the lock screen hides its words, so a Yes tapped there would send words nobody read. It says
 * "Open Jester to answer", and the app shows the whole text with its Yes and No.
 * @param {{kind?:string}} [more]  `kind` 'text': a text's, as it was asked
 */
export function lockOptions(question, options = [], { kind = '' } = {}) {
  if (textQuestion(question, kind)) return [];
  return Array.isArray(options) ? options : [];
}

/**
 * An item as main.js gives it, checked: {id, kind, title, detail, state, start, end, options, stop}. `start` and
 * `end` are times in ms (a countdown's, or a task's beginning); `options` a question's answers (at most three show as
 * buttons); `stop`: a Stop it can be stopped with. Null when it isn't one.
 */
export function itemIn(given) {
  const id = String(given?.id ?? '');
  const kind = String(given?.kind ?? '');
  if (!ID.test(id) || !KINDS.includes(kind)) return null;
  const title = plain(given.title, 120);
  if (!title) return null;
  return {
    id,
    kind,
    title,
    detail: plain(given.detail, 140),
    state: plain(given.state, 20) || 'running',
    start: Number.isFinite(given.start) ? given.start : 0,
    end: Number.isFinite(given.end) ? given.end : 0,
    options: (Array.isArray(given.options) ? given.options : []).map((option) => plain(option, 40)).filter(Boolean).slice(0, 4),
    stop: given.stop === true
  };
}

/**
 * An item as the app decodes it (Shared/JesterActivity.swift ContentState): times as seconds since 1970, since a
 * Date in ActivityKit's JSON is counted from 2001.
 */
export function contentState(item) {
  return { title: item.title, detail: item.detail, state: item.state, start: seconds(item.start), end: seconds(item.end), options: item.options, stop: item.stop };
}

/** What a start lights the screen with: Apple wants an alert with each start, and this one comes with no sound. */
export function startAlert(item) {
  const body = item.kind === 'question' ? item.title : item.detail ? `${item.title} · ${item.detail}` : item.title;
  return { title: item.kind === 'question' ? 'Jester needs your answer' : 'Jester', body: plain(body, 160) };
}

/**
 * One of Apple's ActivityKit pushes: {aps:{timestamp, event, content-state, …}}. `start` names the type and the
 * attributes and asks for a token for updates (iOS 18 and on); `end` says when it leaves the lock screen.
 * @param {{event:'start'|'update'|'end', item:object, at:number, staleAt?:number, dismissAt?:number}} options
 */
export function activityPayload({ event, item, at, staleAt = 0, dismissAt = NaN }) {
  const aps = { timestamp: Math.floor(at / 1000), event, 'content-state': contentState(item) };
  if (event === 'start') {
    aps['attributes-type'] = ATTRIBUTES_TYPE;
    aps.attributes = { id: item.id, kind: item.kind };
    aps.alert = startAlert(item);
    aps['input-push-token'] = 1;
  }
  if (staleAt > 0) aps['stale-date'] = Math.floor(staleAt / 1000);
  if (event === 'end' && Number.isFinite(dismissAt)) aps['dismissal-date'] = Math.floor(dismissAt / 1000);
  // Questions and what's ringing first in the island and on the lock screen.
  aps['relevance-score'] = item.kind === 'question' || item.state === 'ringing' ? 100 : item.kind === 'timer' ? 60 : item.kind === 'reminder' ? 50 : 40;
  return { aps };
}

/** When an item's countdown is over and it's worth nothing more shown as it is: its end, a little after. */
const staleOf = (item) => (item.end > 0 && item.state !== 'ringing' ? item.end + 60_000 : 0);

/**
 * @param {object} deps
 * @param {{get:Function, set:Function}} deps.storage  storage.local
 * @param {{ready:boolean, activity:Function}|null} deps.apns  apns.js
 */
export function createLiveActivities({ storage, apns, now = Date.now, log = () => undefined }) {
  /**
   * phone id → {start: {token, env, bundle} | null, frequent, enabled, seen, on: {item id → {token, startedAt}},
   * off: {item id → true}}. `on`: what's been started on it, with the activity's own token once the app has handed
   * it over. `off`: what they swiped away there, never started on it again.
   */
  let phones = {};
  /** item id → item: what's on the lock screens now (or being ended). */
  let items = {};
  /** item id → {item, at}: an update waiting out STEP_MS, sent when it's up. */
  const later = new Map();
  /** item id → ms: when an update was last sent, for STEP_MS. */
  const sentAt = new Map();
  let loaded = null;

  async function load() {
    loaded ??= storage.get(STORE).then((got) => {
      const kept = got?.[STORE] || {};
      phones = kept.phones && typeof kept.phones === 'object' ? kept.phones : {};
      items = kept.items && typeof kept.items === 'object' ? kept.items : {};
      // Phones gone quiet for a month: let go.
      for (const [id, phone] of Object.entries(phones)) if (now() - (Number(phone?.seen) || 0) > PHONE_KEPT_MS) delete phones[id];
    }, () => undefined);
    return loaded;
  }
  let saving = Promise.resolve();
  function save() {
    saving = saving.then(() => storage.set({ [STORE]: { phones, items } })).catch((err) => log('live: couldn’t keep them:', err.message));
    return saving;
  }

  /**
   * Apple's device record for a token of a phone's: the env and bundle the app said it has (kept apart from its start
   * token, which Apple may say is gone while its activities' tokens are still good).
   */
  const deviceFor = (phone, token) => ({ token, env: phone.env || phone.start?.env || 'development', bundle: phone.bundle || phone.start?.bundle || '' });
  /** id → {item, dismissAt, at}: ended lately, for a token that comes after (token). */
  const ended = new Map();

  async function push(phoneId, token, payload, { priority = 10 } = {}) {
    const phone = phones[phoneId];
    if (!phone || !apns?.ready) return 'unready';
    const outcome = await apns.activity(deviceFor(phone, token), payload, { priority });
    if (outcome !== 'sent') log(`live: ${payload.aps.event} for a phone: ${outcome}`);
    return outcome;
  }

  /** Started on one phone: by its start token, once, if it can take another. */
  async function startOn(phoneId, item) {
    const phone = phones[phoneId];
    if (!phone?.start?.token || phone.enabled === false || phone.on[item.id] || phone.off?.[item.id]) return;
    const showing = Object.keys(phone.on).filter((id) => items[id]);
    if (showing.length >= MOST) return void log(`live: ${MOST} on a phone already, “${item.kind}” not started`);
    phone.on[item.id] = { token: '', startedAt: now() };
    const outcome = await push(phoneId, phone.start.token, activityPayload({ event: 'start', item, at: now(), staleAt: staleOf(item) }));
    if (outcome === 'sent') return void log(`live: a ${item.kind} started on a phone`);
    // Late or out of reach, it may have got there all the same: left pending, so it isn't started twice. If it
    // never shows, the app's next hello says so after PENDING_MS, and it's started again.
    if (outcome === 'late' || outcome === 'unreached') return;
    if (outcome === 'gone') phone.start = null;
    delete phone.on[item.id];
  }

  /** An update to one phone's activity, if it has its token: else it waits for the token (tokenFor sends it then). */
  async function updateOn(phoneId, item, { priority = 10 } = {}) {
    const started = phones[phoneId]?.on[item.id];
    if (!started?.token) return;
    const token = started.token;
    const outcome = await push(phoneId, token, activityPayload({ event: 'update', item, at: now(), staleAt: staleOf(item) }), { priority });
    // Gone: unless the app handed over a newer token meanwhile.
    if (outcome === 'gone' && phones[phoneId]?.on[item.id]?.token === token) delete phones[phoneId].on[item.id];
  }

  /**
   * Ended on one phone, through its activity's token: false when there's no token yet. One Apple didn't take (late,
   * out of reach) is tried once more after END_RETRY_MS; the app's next hello ends it there in any case.
   */
  async function endOn(phoneId, item, dismissAt, { retry = true } = {}) {
    const started = phones[phoneId]?.on[item.id];
    if (!started?.token) return false;
    const token = started.token;
    const outcome = await push(phoneId, token, activityPayload({ event: 'end', item, at: now(), dismissAt }));
    if (phones[phoneId]?.on[item.id]?.token === token) delete phones[phoneId].on[item.id];
    if (retry && (outcome === 'late' || outcome === 'unreached')) {
      const timer = setTimeout(() => {
        const phone = phones[phoneId];
        if (!phone || phone.on[item.id] || items[item.id]) return;
        phone.on[item.id] = { token, startedAt: now() };
        endOn(phoneId, item, dismissAt, { retry: false }).then(() => save()).catch((err) => log('live: an end, tried again, went wrong:', err?.message || String(err)));
      }, END_RETRY_MS);
      timer.unref?.();
    }
    return true;
  }

  /** Every phone: started where it isn't yet, updated where it is. */
  async function everywhere(item, { priority = 10 } = {}) {
    sentAt.set(item.id, now());
    await Promise.all(Object.keys(phones).map((phoneId) => (phones[phoneId].on[item.id] ? updateOn(phoneId, item, { priority }) : startOn(phoneId, item))));
    await save();
  }

  /** Whether any phone could show one: the key's here and a phone has given a start token. */
  const reachable = () => !!apns?.ready && Object.values(phones).some((phone) => phone?.start?.token && phone.enabled !== false);

  /** Never thrown out of here: the lock screen going wrong mustn't touch what called it. */
  const safely = (name, fn, fallback) => async (...args) => {
    try {
      return await fn(...args);
    } catch (err) {
      log(`live: ${name} went wrong:`, err?.message || String(err));
      return fallback;
    }
  };

  const api = {
    ready: () => load(),
    /** Whether a phone can be shown anything: for main.js to skip the work when not. */
    get on() {
      return reachable();
    },

    /**
     * Shown, or shown as it is now: started on each phone the first time, updated after. `step`: only a task's step
     * changed, sent no more often than STEP_MS and at Apple's low priority (the last one is never lost).
     * @returns {Promise<void>}
     */
    async show(given, { step = false } = {}) {
      await load();
      const item = itemIn(given);
      if (!item) return;
      const known = items[item.id];
      items[item.id] = item;
      if (!reachable()) return void (await save());
      // Shown already, just as it is: only a phone that doesn't have it yet is told (Apple budgets the rest).
      if (known && known.kind === item.kind && JSON.stringify(contentState(known)) === JSON.stringify(contentState(item))) {
        await Promise.all(Object.keys(phones).filter((phoneId) => !phones[phoneId].on[item.id]).map((phoneId) => startOn(phoneId, item)));
        return void (await save());
      }
      if (step && known) {
        const wait = STEP_MS - (now() - (sentAt.get(item.id) || 0));
        if (wait > 0) {
          if (!later.has(item.id)) {
            const timer = setTimeout(() => {
              const waiting = later.get(item.id);
              later.delete(item.id);
              if (waiting && items[item.id]) everywhere(items[item.id], { priority: 5 }).catch((err) => log('live: a step went wrong:', err?.message || String(err)));
            }, wait);
            timer.unref?.();
            later.set(item.id, timer);
          }
          return void (await save());
        }
        return everywhere(item, { priority: 5 });
      }
      clearTimeout(later.get(item.id));
      later.delete(item.id);
      return everywhere(item);
    },

    /**
     * Over: ended on every phone, its last look given (`final`, or as it was), off the lock screen `keepS` seconds
     * from now (0: at once). A phone whose activity's token hasn't come yet is told when it does, or ends it itself
     * the next time the app opens (hello).
     */
    async end(id, { final = null, keepS = 0 } = {}) {
      await load();
      const was = items[id];
      if (!was) return;
      clearTimeout(later.get(id));
      later.delete(id);
      sentAt.delete(id);
      const item = (final && itemIn({ ...was, ...final, id, kind: was.kind })) || was;
      delete items[id];
      const dismissAtEnd = keepS > 0 ? now() + keepS * 1000 : now() - 1000;
      ended.set(id, { item, dismissAt: dismissAtEnd, at: now() });
      for (const [old, record] of ended) if (now() - record.at > ENDED_KEPT_MS) ended.delete(old);
      for (const phone of Object.values(phones)) if (phone.off) delete phone.off[id];
      const dismissAt = dismissAtEnd;
      const pending = [];
      for (const phoneId of Object.keys(phones)) {
        if (!phones[phoneId].on[id]) continue;
        pending.push(endOn(phoneId, item, dismissAt).then((ended) => {
          // No token yet: it's to end as soon as one comes.
          if (!ended && phones[phoneId]?.on[id]) phones[phoneId].on[id].ending = { item, dismissAt };
        }));
      }
      await Promise.all(pending);
      await save();
    },

    /** What's on now, for a test or the log. */
    item: (id) => (items[id] ? { ...items[id] } : null),
    list: () => Object.values(items).map((item) => ({ ...item })),

    /**
     * The app, as it opens or comes to the front (LiveLink.swift hello): its start token (null when iOS gave none),
     * whether Live Activities are on for it, and the activities it has, by item id. Its answer says which of those to
     * end there and then: the ones that are over, or were never this server's to keep.
     * @returns {Promise<{ok:boolean, end?:string[], error?:string}>}
     */
    async hello(phoneId, { start = null, enabled = true, frequent = false, has = [] } = {}) {
      await load();
      if (!PHONE_ID.test(String(phoneId))) return { ok: false, error: 'That isn’t a phone of his.' };
      const startToken = start && TOKEN.test(String(start.token || '')) ? { token: String(start.token), env: start.env === 'production' ? 'production' : 'development', bundle: plain(start.bundle, 120) } : null;
      const phone = (phones[phoneId] ||= { start: null, on: {}, off: {}, seen: 0 });
      phone.off ||= {};
      if (startToken) {
        phone.start = startToken;
        phone.env = startToken.env;
        phone.bundle = startToken.bundle;
      }
      phone.enabled = enabled !== false;
      phone.frequent = frequent === true;
      phone.seen = now();
      const listed = (Array.isArray(has) ? has : []).map(String).filter((id) => ID.test(id));
      const end = listed.filter((id) => !items[id]);
      for (const id of end) delete phone.on[id];
      // What it has that's still on: on it, whatever was lost of that here (its token comes with the app's watch).
      for (const id of listed) if (items[id] && !phone.on[id]) phone.on[id] = { token: '', startedAt: now() };
      // What it no longer has (swiped away, or ended by iOS) is no longer on it, and isn't put back. A start that
      // never came to anything there (no token, not listed, a while on) is tried again below.
      for (const id of Object.keys(phone.on)) {
        if (!listed.includes(id) && !phone.on[id].token && now() - (phone.on[id].startedAt || 0) > PENDING_MS) delete phone.on[id];
        if (listed.includes(id) || !phone.on[id]?.token) continue;
        delete phone.on[id];
        if (items[id]) phone.off[id] = true;
      }
      await save();
      // What's on now and not on this phone (opened after being away, or just installed): started there too.
      if (reachable()) for (const item of Object.values(items)) if (!phone.on[item.id]) await startOn(phoneId, item);
      await save();
      return { ok: true, end };
    },

    /**
     * An activity's own token, from the app (woken by iOS for it): updates and its end go to it from now. If it was
     * ended before the token came, it's ended now; if it changed meanwhile, it's brought up to date.
     */
    async token(phoneId, id, token) {
      await load();
      const phone = phones[phoneId];
      if (!phone || !ID.test(String(id)) || !TOKEN.test(String(token || ''))) return { ok: false };
      const started = (phone.on[id] ||= { token: '', startedAt: now() });
      const ending = started.ending;
      started.token = String(token);
      delete started.ending;
      phone.seen = now();
      const over = ended.get(id);
      if (ending) await endOn(phoneId, ending.item, ending.dismissAt);
      else if (items[id]) await updateOn(phoneId, items[id]);
      // Ended lately: the same end, its last look kept as long as it was to be.
      else if (over) await endOn(phoneId, over.item, over.dismissAt);
      else await endOn(phoneId, { id, kind: 'task', title: 'Done', detail: '', state: 'done', start: 0, end: 0, options: [], stop: false }, now() - 1000);
      await save();
      return { ok: true };
    },

    /** The activity left the phone (swiped away, or ended there): nothing more is sent to it, and it isn't put back. */
    async gone(phoneId, id) {
      await load();
      const phone = phones[phoneId];
      if (!phone?.on[id]) return { ok: true };
      delete phone.on[id];
      if (items[id]) (phone.off ||= {})[id] = true;
      await save();
      return { ok: true };
    },

    /** Phones known, for Settings and the log: how many, and how many can be started on. */
    state: () => ({ phones: Object.keys(phones).length, startable: Object.values(phones).filter((phone) => phone.start?.token && phone.enabled !== false).length, items: Object.keys(items).length })
  };
  api.show = safely('showing one', api.show, undefined);
  api.end = safely('ending one', api.end, undefined);
  api.hello = safely('a hello', api.hello, { ok: false, error: 'Something went wrong.' });
  api.token = safely('a token', api.token, { ok: false });
  api.gone = safely('one gone', api.gone, { ok: false });
  return api;
}

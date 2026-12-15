/**
 * Timers and alarms that ring on his iPhone app as its Clock's do (the user, 2026-12-15: "make alarms on my phone make
 * the phone ring instead of just one buzz from a notification"). A notification can't ring: it sounds once, and not at
 * all with the phone on silent. Apple's AlarmKit can, through silent mode and Focus, full screen, until it's stopped;
 * but only alarms the app itself has set on the phone, ahead of their time. So the phone is told of them as they're
 * set, moved and cancelled (native/jester-phone Shared/Alarms.swift sets them):
 *
 *   - a background push with the whole list, each time it changes (`changed`): it wakes the app for a moment
 *   - the list in the answer to the app's hello, each time it opens or comes to the front (main.js liveAsked)
 *   - the app asking for it when iOS wakes it for a timer's Live Activity (op `alarms`)
 *
 * What rings: every timer, and a reminder asked for as an alarm (tasks.js ALARM_ASKED). Other reminders stay
 * notifications. The phone says which it has set (`reported`): those are told when due with a notification that
 * makes no sound (tell.js `quiet`), so the ring isn't joined by the buzz it replaces.
 *
 * Stopped anywhere, it's stopped everywhere it can be: Stop on the phone comes back as op `alarm` (main.js); a word,
 * click or gesture here goes to the phone in the next push's `stop`, for the alarm ringing there.
 */

/** Apple's limit on a background push is 4 KB: this many fit with room to spare, the soonest first. */
export const MOST_ALARMS = 16;
const MOST_TITLE = 60;
/** One rung here stays on the list a while: the phone's clock may be behind his, and must still ring for it. */
const RANG_KEEP_MS = 2 * 60_000;
/** One past its time this long is listed all the same, for a clock that's behind. */
const GRACE_MS = 30_000;
/** Changes this close together go in one push: Apple holds back an app sent too many. */
const SEND_AFTER_MS = 1500;
/** Stopped on the phone: not sent back there to be stopped again. */
const FROM_PHONE_MS = 60_000;
/** One ringing or about to, when it's done, snoozed or taken off: stopped on the phone too. */
const DUE_NOW_MS = 5000;
const RINGING_FOR_MS = 15 * 60_000;
/** A ring that ended by itself, or with the computer going to sleep, wasn't anyone answering it. */
const NOT_ANSWERED = /\b(?:itself|unanswered|locking|sleeping|phone)\b/i;

const plain = (text, most) => String(text ?? '').replace(/\s+/g, ' ').trim().slice(0, most);

/**
 * What the phone should ring for, from tasks.js `list()`: `{id, kind:'timer'|'alarm', title, at}`, `at` in seconds
 * since 1970 (as the app's ContentState has times).
 */
export function alarmsOf(listed, at = Date.now()) {
  const out = [];
  for (const timer of listed?.timers || []) {
    if (Number.isFinite(timer?.due) && timer.due > at - GRACE_MS) out.push({ id: String(timer.id), kind: 'timer', title: plain(timer.text, MOST_TITLE) || 'Timer', at: Math.round(timer.due / 1000) });
  }
  for (const task of listed?.open || []) {
    if (!task?.alarm || task.timer || task.done || task.told || task.allDay || !Number.isFinite(task.due) || task.due <= at - GRACE_MS) continue;
    out.push({ id: String(task.id), kind: 'alarm', title: plain(task.text, MOST_TITLE) || 'Alarm', at: Math.round(task.due / 1000) });
  }
  return out.sort((a, b) => a.at - b.at).slice(0, MOST_ALARMS);
}

/**
 * @param {object} deps
 * @param {() => object} deps.tasks  tasks.js `list()`
 * @param {() => {token:string, env:string, bundle?:string}[]} deps.tokens  his iPhone app's (push.js appTokens)
 * @param {{ready:boolean, background:Function}|null} deps.apns  apns.js
 */
export function createPhoneAlarms({ tasks, tokens, apns, now = Date.now, setTimer = setTimeout, clearTimer = clearTimeout, log = () => undefined }) {
  /** Rung here, kept listed a while: id → {item, until}. */
  const rang = new Map();
  /** To stop on the phone with the next push. */
  const stops = new Set();
  /** Stopped there: id → when. */
  const fromPhone = new Map();
  /** Each phone's word on what it has set, and whether it may: phone id → {ids:Set, allowed, at}. */
  const phones = new Map();
  /** What was last sent, as the list and as its JSON. */
  let lastList = [];
  let lastSent = '';
  let timer = null;

  function list() {
    const at = now();
    const fresh = alarmsOf(tasks(), at);
    for (const [id, kept] of rang) {
      if (kept.until < at) rang.delete(id);
      else if (!fresh.some((item) => item.id === id)) fresh.push(kept.item);
    }
    return fresh.sort((a, b) => a.at - b.at).slice(0, MOST_ALARMS);
  }

  /** Whether one's ringing there now, or about to: its time come, or within a moment. */
  function dueNow(id) {
    const item = lastList.find((one) => one.id === id) || rang.get(id)?.item;
    if (!item) return false;
    const ms = item.at * 1000 - now();
    return ms <= DUE_NOW_MS && ms > -RINGING_FOR_MS;
  }

  function soon() {
    clearTimer(timer);
    timer = setTimer(() => {
      timer = null;
      void send();
    }, SEND_AFTER_MS);
    timer?.unref?.();
  }

  async function send() {
    const alarms = list();
    const stop = [...stops];
    const json = JSON.stringify(alarms);
    if (!stop.length && json === lastSent) return 'same';
    const to = tokens() || [];
    if (!apns?.ready || !to.length) {
      lastList = alarms;
      return 'nobody';
    }
    stops.clear();
    const outcomes = await Promise.all(to.map((device) => apns.background(device, { alarms, ...(stop.length ? { stop } : {}) }).catch(() => 'unreached')));
    const sent = outcomes.filter((outcome) => outcome === 'sent').length;
    lastList = alarms;
    if (sent) lastSent = json;
    // Not reached: the stops are kept for the next try, which a later change, or the app's hello, makes.
    else for (const id of stop) stops.add(id);
    log(sent ? `phone alarms: ${alarms.length} sent to the phone${stop.length ? `, ${stop.length} to stop` : ''}` : `phone alarms: didn’t reach the phone (${outcomes[0] || 'no answer'})`);
    return sent ? 'sent' : 'unsent';
  }

  return {
    list() {
      const alarms = list();
      lastList = alarms;
      return alarms;
    },
    /**
     * Timers and reminders as they change (tasks.js onChange): the phone told. One rung stays listed a while; one
     * done, snoozed or taken off while it's ringing there is stopped there too.
     */
    changed(change = {}) {
      const { event, task } = change || {};
      const id = task?.id ? String(task.id) : '';
      if (id && event === 'rang') {
        const item = lastList.find((one) => one.id === id);
        if (item) rang.set(id, { item, until: now() + RANG_KEEP_MS });
      }
      if (id && ['done', 'removed', 'cancelled', 'snoozed'].includes(event)) {
        if (dueNow(id) && !(now() - (fromPhone.get(id) || -Infinity) < FROM_PHONE_MS)) stops.add(id);
        rang.delete(id);
      }
      soon();
    },
    /** A timer's ring here ended (ring.js): stopped on the phone too, if someone answered it. */
    ringEnded(id, by = '') {
      if (!id || NOT_ANSWERED.test(String(by))) return;
      if (now() - (fromPhone.get(String(id)) || -Infinity) < FROM_PHONE_MS) return;
      stops.add(String(id));
      rang.delete(String(id));
      soon();
    },
    /** Stop or Snooze pressed on the phone's alarm: it isn't kept listed, or sent back to be stopped. */
    fromPhone(id) {
      fromPhone.set(String(id), now());
      for (const [each, at] of fromPhone) if (now() - at > FROM_PHONE_MS) fromPhone.delete(each);
      rang.delete(String(id));
      stops.delete(String(id));
    },
    /** What a phone says it has set, and whether iOS lets it ring ('authorized', 'denied', 'notDetermined'). */
    reported(phone, { armed = [], allowed = '' } = {}) {
      const key = String(phone || '').slice(0, 80);
      if (!key) return;
      const was = phones.get(key);
      const ids = new Set((Array.isArray(armed) ? armed : []).map((id) => String(id).slice(0, 80)).slice(0, MOST_ALARMS * 2));
      const may = ['authorized', 'denied', 'notDetermined', 'unsupported'].includes(allowed) ? allowed : was?.allowed || '';
      phones.set(key, { ids, allowed: may, at: now() });
      if (may && may !== was?.allowed) {
        const words = { authorized: 'rings for timers and alarms', denied: 'was told no (iPhone Settings › Jester › Alarms & Timers)', notDetermined: 'hasn’t been asked yet', unsupported: 'is older than iOS 26.1' }[may];
        log(`phone alarms: the phone ${words}`);
      }
    },
    /** Whether a phone has said it rings for this one: then its notification is sent with no sound. */
    armed(id) {
      for (const phone of phones.values()) if (phone.allowed === 'authorized' && phone.ids.has(String(id))) return true;
      return false;
    },
    /** Sent now, without waiting: for a test, and as he starts (a list changed while he was down). */
    send,
    close() {
      clearTimer(timer);
      timer = null;
    }
  };
}

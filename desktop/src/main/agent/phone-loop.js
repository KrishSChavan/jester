/**
 * Jester working any app on the user's iPhone by touch (step 4, the user's choices 2026-12-20: his brain on the server
 * decides each tap; the same models and the same approval rules as the Mac's). Modelled on agent/loop.js, phone-sized:
 * read the phone's screen (with its picture, for a model that sees), ask the model for actions, check them, ask the
 * user first before a sensitive one, act, and again until the model finishes, which is believed only as far as a fresh
 * screen bears it out.
 *
 * The phone is reached through a session (phone-tasks.js open): screen, act and say go to Jester's iPhone app, which
 * relays them to the helper (iCTRL's runner) and answers with its result. The phone has guards of its own besides
 * (Stardive's RiskGate: a 3-second countdown, with Cancel, before a send, a payment, a post or a delete, whatever this
 * says; it refuses to type into a password field).
 *
 * Never typed: a password, a passcode, a code or a card number, nor anything into a password field. Asked first (as a
 * person would be asked): a tap that sends, posts, buys or pays, deletes, signs in or out, or calls; Return where it
 * may send; a swipe left or right across a list's row (it may delete or archive it); any change in Settings. Nothing of the screen or of what's typed is logged here: onStep's words are for
 * the user's own work card, and main.js logs only kinds and counts.
 */

import { isRecord } from '../../../../jester-extension/src/common/agent-actions.js';
import { GUARDS, keepOf } from '../../../../jester-extension/src/common/allowed.js';
import { atGame, gameAsked, gameMove, hasMoves, MARKED_HERE, PAYING, personalBox, PRICED, SHOWS_OFF, wantsAsking } from '../../../../jester-extension/src/common/game.js';
import { createMemory, MEMORY_LIMITS, updateMemory } from '../../../../jester-extension/src/common/task-memory.js';
import { addDid, shortName } from '../../../../jester-extension/src/common/done-so-far.js';
import { secretIn } from '../vault-memory.js';
import { ASK_LIMITS, ASKS_SECRET, QUESTIONS_PER_TASK, quoted, readable, SENSITIVE_LABEL, taskCaption, validateAction } from './actions.js';
import { aborted, cheapCheck, CHANGED_WHILE_ASKING, modelTrouble, NOT_SHOWN_YET, NOTHING_CHANGED_FINISH, redoNote, REPEATED_NOTE, SECRETS_ARE_YOURS, tidy, UNREADABLE, unsure, unsureSay, WAY_LIMITS } from './loop.js';
import { PHONE_DOS, PHONE_GROUP, PHONE_SCHEMA, PHONE_SCREEN_CHARS, phonePrompt, phoneScreenText, SWIPES } from './phone-prompt.js';
import { plain } from './screen.js';

/** As DESKTOP_LIMITS (loop.js), less what the phone has no use for; `group`: actions in one reply. */
export const PHONE_LIMITS = Object.freeze({ maxActions: 30, maxModelCalls: 24, runBudgetMs: 5 * 60 * 1000, failures: 3, invalidReplies: 2, invalidTotal: 3, idleSteps: 3, questions: QUESTIONS_PER_TASK, group: PHONE_GROUP });

/** The helper in the way, as the phone says it is (the contract's `helper`), in words for the user. */
export const HELPER_WORDS = Object.freeze({
  'not-installed': 'Jester’s helper isn’t on your iPhone, so I can’t work its apps yet: it’s set up from Jester’s app on the phone.',
  'not-running': 'Open Jester on your phone so I can start its helper.',
  'not-paired': 'Jester’s helper on your iPhone isn’t paired yet: open Jester on your phone to pair it.',
  unreachable: 'I couldn’t reach Jester’s helper on your iPhone: open Jester on your phone and try again.'
});
export const LOCKED_WORDS = 'Your iPhone is locked, so I couldn’t work it. Unlock it and ask me again.';
export const QUIET_SAY = 'Jester on your phone stopped answering, so I stopped.';
export const LATE_SAY = 'Jester on your phone didn’t answer in time, so I stopped.';
export const UNREAD_SAY = 'I couldn’t read your iPhone’s screen, so I stopped.';
/** Said to the model of text that's never typed, and of a field that's never typed into. */
export const NEVER_TYPED = 'Not done: passwords, passcodes, codes and card numbers are never typed, nor anything into a password field. Those are the user’s to type: if the goal needs one, finish with success:false and say they’re needed.';

/** What a screen may hold, at most. */
const MOST_ELEMENTS = 600;
const MOST_JPEG = 3 * 1024 * 1024;
/** The least of the screen a model gets, however tight its tokens-per-minute ceiling. */
const MIN_SCREEN_CHARS = 1500;
const CHECK_CHARS = 4000;
const ANSWER_CHARS = 200;
const SAY_CHARS = 300;

/** Kinds a person types into. */
const INPUT_KINDS = new Set(['TextField', 'SecureTextField', 'SearchField', 'TextView']);
/**
 * Kinds that are what an app shows rather than where the user is in it: they change by themselves (a message comes
 * in, a video plays), so a screen compared across a question leaves them out.
 */
const SHOWN_KINDS = new Set(['StaticText', 'Cell', 'Image', 'Slider', 'ProgressIndicator', 'ActivityIndicator', 'PageIndicator', 'ValueIndicator', 'LevelIndicator', 'RatingIndicator']);
/**
 * Where the phone swipes left or right (RunnerClient+PhoneControl.swift): across the middle row of the screen, over
 * 60 % of its width. A list's row there may be swiped all the way: deleted, or archived (Mail, Notes, Reminders).
 */
export const SIDE_SWIPE = Object.freeze({ row: 0.5, from: 0.2, to: 0.8 });
/** Kinds whose tap changes a state in place (a setting, in Settings). */
const SETTING_KINDS = new Set(['Switch', 'Toggle', 'CheckBox', 'RadioButton', 'Slider', 'Stepper', 'PickerWheel']);
/** Apple's Settings, where any change is a change to the phone's own settings. */
const SETTINGS_APP = /^com\.apple\.(?:Preferences|settings)\b/i;
/** Apps where Return, or a tap that isn't named, may send what's written. */
const SENDING_APPS = new Set(['com.apple.MobileSMS', 'com.apple.mobilemail', 'net.whatsapp.WhatsApp', 'net.whatsapp.WhatsAppSMB', 'com.tinyspeck.chatlyio', 'com.hammerandchisel.discord', 'ph.telegra.Telegraph', 'org.whispersystems.signal', 'com.facebook.Messenger', 'com.burbn.instagram', 'com.atebits.Tweetie2', 'com.google.Gmail', 'com.microsoft.Office.Outlook', 'com.microsoft.skype.teams', 'com.toyopagroup.picaboo', 'com.linkedin.LinkedIn', 'com.burbn.barcelona', 'com.reddit.Reddit', 'com.facebook.Facebook', 'com.zhiliaoapp.musically', 'com.venmo.touch.v2', 'com.squareup.cash', 'com.yourcompany.PPClient']);
const SENDING_NAMES = /^(?:messages|mail|whatsapp|whatsapp business|slack|discord|telegram|signal|messenger|instagram|x|twitter|gmail|outlook|microsoft teams|teams|snapchat|linkedin|threads|reddit|facebook|tiktok|venmo|cash app|paypal)$/i;
/** A field whose Return sends: a message, a reply, a comment, a post. */
const MESSAGE_FIELD = /\b(?:message|imessage|text message|reply|comment|chat|post|tweet|compose|caption|write (?:a|your) )/i;
const SEARCHY = /\bsearch\b/i;
/** What a control's own short name says it does, as the reason it's asked about. */
const DELETES = /\b(?:delete|remove|erase|trash|discard|clear (?:all|history|data)|unsubscribe|deactivate|uninstall|forget (?:this )?(?:device|network))\b/i;
const PAYS = /\b(?:pay|payment|buy|purchase|subscribe|donate|transfer|check ?out|place (?:your |the |my )?order|order now|complete (?:your |the |my )?(?:order|purchase)|confirm (?:your |the |my )?(?:order|purchase|payment)|send money|tip)\b/i;
const SENDS = /\b(?:send|resend|post|repost|publish|tweet|retweet|submit|share (?:post|story)|reply all)\b/i;
const SIGNS = /\b(?:sign (?:in|out|up)|log ?(?:in|out)|create (?:an )?account)\b/i;
const CALLS = /\b(?:call|facetime|video call|audio call|voice call)\b/i;
const CHANGES = /\b(?:turn (?:on|off)|enable|disable|reset|erase|restore|update now|install|download and install|join|disconnect|forget|allow|don[’']?t allow)\b/i;
/** A yes that means whatever the question asking it is about. */
const GENERIC_YES = /^\s*(?:ok|okay|yes|continue|confirm|allow|accept|agree|proceed)\s*$/i;
/** A field that takes a secret, by its name (a zip code, a promo code or an area code is no secret). */
const SECRET_FIELD = /\b(?:pass ?(?:word|code|phrase)|pin|verification|one[- ]time|otp|security code|2fa|two[- ]factor|auth(?:entication)? code|confirmation code|login code|sign[- ]in code|cvv|cvc|card number|credit card|debit card|expiry|expiration|social security|ssn|routing number|account number)\b/i;
const NOT_SECRET_FIELD = /\b(?:zip|postal|promo|coupon|discount|gift card|referral|area|country) ?code\b/i;
/** A screen asking for the passcode: its keypad's keys are the passcode's figures. */
const PASSCODE_SCREEN = /\b(?:enter (?:your )?passcode|passcode|enter pin|face id|touch id)\b/i;

const says = (pattern, text) => pattern.test(String(text ?? '')) || pattern.test(readable(text));
const isInput = (element) => !!element && (element.input === true || element.secure === true || INPUT_KINDS.has(element.kind));
const isSecure = (element) => !!element && (element.secure === true || element.kind === 'SecureTextField');
const isSettings = (screen) => SETTINGS_APP.test(screen?.app || '') || /^settings$/i.test(screen?.name || '');
const sendingApp = (screen) => SENDING_APPS.has(screen?.app || '') || SENDING_NAMES.test(String(screen?.name || '').trim());
const appName = (screen) => tidy(screen?.name, 40) || 'the app';
const camelSplit = (value) => String(value ?? '').replace(/([a-z])([A-Z])/g, '$1 $2');
const clip = (value, most) => (typeof value === 'string' || typeof value === 'number' ? String(value).replace(/\s+/g, ' ').trim().slice(0, most) : '');

/**
 * The phone's screen as the contract's Screen gives it, checked: elements numbered (`n`), each with its kind, label
 * and frame in points; null when it isn't one.
 * @returns {{app:string, name:string, width:number, height:number, keyboard:boolean, elements:object[], jpeg?:string}|null}
 */
export function screenOf(raw) {
  if (!isRecord(raw) || !Array.isArray(raw.elements)) return null;
  const width = Number(raw.width);
  const height = Number(raw.height);
  if (!(width > 0 && height > 0 && width < 10_000 && height < 10_000)) return null;
  const elements = [];
  const taken = new Set();
  for (const item of raw.elements.slice(0, MOST_ELEMENTS)) {
    if (!isRecord(item)) continue;
    const n = Number(item.n);
    const box = ['x', 'y', 'w', 'h'].map((key) => Number(item[key]));
    if (!Number.isSafeInteger(n) || n < 1 || taken.has(n) || box.some((part) => !Number.isFinite(part))) continue;
    taken.add(n);
    elements.push({
      n,
      kind: clip(item.kind, 40),
      label: clip(item.label, 300),
      value: clip(item.value, 300),
      id: clip(item.id, 120),
      x: box[0],
      y: box[1],
      w: Math.max(0, box[2]),
      h: Math.max(0, box[3]),
      ...(item.input === true ? { input: true } : {}),
      ...(item.secure === true ? { secure: true } : {}),
      ...(item.key === true ? { key: true } : {}),
      ...(item.toggle === true ? { toggle: true } : {}),
      // A switch's, a checkbox's or a radio button's state: 0 or 1 from the phone (a boolean taken too).
      ...(item.on === 1 || item.on === true ? { on: true } : item.on === 0 || item.on === false ? { on: false } : {})
    });
  }
  const jpeg = typeof raw.jpeg === 'string' && raw.jpeg.length > 0 && raw.jpeg.length <= MOST_JPEG && /^[A-Za-z0-9+/]+={0,2}$/.test(raw.jpeg) ? raw.jpeg : '';
  return { app: clip(raw.app, 200), name: clip(raw.name, 80), width, height, keyboard: raw.keyboard === true, elements, ...(jpeg ? { jpeg } : {}) };
}

/** A screen as it's compared before and after a step: the app, the keyboard, and what's listed, but not where. */
export const screenSig = (screen) => JSON.stringify([screen?.app, screen?.keyboard, (screen?.elements || []).map((element) => [element.kind, element.label, element.value, element.on])]);

/**
 * A screen as it's compared before and after a question: the app, the keyboard, its fields with what's in them, and
 * its controls; not what it shows, which changes by itself. Another chat, a draft changed or the keyboard gone each
 * change it.
 */
const placeSig = (screen) => JSON.stringify([screen?.app, screen?.keyboard, (screen?.elements || []).filter((element) => isInput(element) || !SHOWN_KINDS.has(element.kind)).map((element) => (isInput(element) ? [element.kind, element.label, element.id, element.value] : [element.kind, element.label, element.id, element.on]))]);

const byN = (screen, n) => screen?.elements.find((element) => element.n === n) || null;
/** The smallest listed element under a point. */
function under(screen, { x, y }) {
  const hits = (screen?.elements || []).filter((element) => x >= element.x && x <= element.x + element.w && y >= element.y && y <= element.y + element.h);
  return hits.sort((a, b) => a.w * a.h - b.w * b.h)[0] || null;
}

/** The list's row a swipe left or right would go across (SIDE_SWIPE), or null: none, or a swipe up or down. */
function rowAcross(screen, dir) {
  if ((dir !== 'left' && dir !== 'right') || !screen) return null;
  const y = screen.height * SIDE_SWIPE.row;
  const [from, to] = [screen.width * SIDE_SWIPE.from, screen.width * SIDE_SWIPE.to];
  const rows = screen.elements.filter((element) => element.kind === 'Cell' && y >= element.y && y <= element.y + element.h && element.x <= to && element.x + element.w >= from);
  return rows.sort((a, b) => a.w * a.h - b.w * b.h)[0] || null;
}

/**
 * One reply of the model's, checked against the screen it was given: `actions` (1 to PHONE_GROUP of the contract's
 * steps), or `ask`, or `finish`; with `task` and `memory` beside it. Throws with words for the model; a question for a
 * secret throws with ASKS_SECRET.
 */
export function validatePhoneTurn(value, screen, { see = false } = {}) {
  if (!isRecord(value)) throw new Error('Reply with one JSON object.');
  const allowed = new Set(['task', 'actions', 'ask', 'finish', 'memory']);
  if (Object.keys(value).some((key) => !allowed.has(key))) throw new Error('Unexpected field: give task, memory, and one of actions, ask or finish.');
  const kinds = ['actions', 'ask', 'finish'].filter((key) => value[key] !== undefined);
  if (kinds.length !== 1) throw new Error('Give exactly one of actions, ask or finish.');
  const turn = { ...(typeof value.task === 'string' && value.task.trim() ? { task: value.task } : {}), ...(value.memory !== undefined ? { memory: value.memory } : {}) };
  if (value.finish !== undefined) {
    const finish = value.finish;
    if (!isRecord(finish) || typeof finish.success !== 'boolean') throw new Error('finish needs success (true or false) and say.');
    const say = tidy(finish.say, SAY_CHARS);
    if (!say) throw new Error('finish needs say: one short sentence for the user.');
    return { ...turn, finish: { success: finish.success, say } };
  }
  if (value.ask !== undefined) {
    if (!isRecord(value.ask)) throw new Error('ask is an object: question, options?, about?.');
    const { action, ...ask } = validateAction({ ...value.ask, action: 'ask' });
    return { ...turn, ask };
  }
  const actions = value.actions;
  if (!Array.isArray(actions) || !actions.length) throw new Error('actions is a list of 1 or more steps.');
  if (actions.length > PHONE_GROUP) throw new Error(`At most ${PHONE_GROUP} steps in one reply.`);
  const checked = actions.map((action, index) => {
    if (!isRecord(action) || !PHONE_DOS.includes(action.do)) throw new Error(`Each step's do is one of: ${PHONE_DOS.filter((name) => see || name !== 'tap_at').join(', ')}.`);
    const fields = { tap: ['n'], tap_at: ['x', 'y', 'what'], type: ['text'], enter: [], swipe: ['dir'], home: [], open: ['app'], wait: ['s'] }[action.do];
    if (Object.keys(action).some((key) => key !== 'do' && !fields.includes(key))) throw new Error(`Unexpected field in a ${action.do} step.`);
    if (index > 0 && (action.do === 'tap' || action.do === 'tap_at')) throw new Error('A tap can only be the first step of a reply: put it in your next one, once you’ve seen the screen the steps before it lead to.');
    // It goes across whatever's in the middle of the screen then, which the steps before it may have changed: judged
    // (a list's row may be deleted by it) only on the screen it's chosen on.
    if (index > 0 && action.do === 'swipe' && (action.dir === 'left' || action.dir === 'right')) throw new Error('A swipe left or right can only be the first step of a reply: put it in your next one, once you’ve seen the screen the steps before it lead to.');
    if (index < actions.length - 1 && (action.do === 'open' || action.do === 'home')) throw new Error(`${action.do} ends a reply: put what comes after it in your next one.`);
    switch (action.do) {
      case 'tap':
        if (!Number.isSafeInteger(action.n) || !byN(screen, action.n)) throw new Error(`There is no [${clip(action.n, 12)}] on this screen: use a number from the latest screen.`);
        return { do: 'tap', n: action.n };
      case 'tap_at': {
        if (!see) throw new Error('Tap by number: there’s no picture to tap a place in.');
        const x = Number(action.x);
        const y = Number(action.y);
        if (!Number.isFinite(x) || !Number.isFinite(y) || x < 0 || y < 0 || x > screen.width || y > screen.height) throw new Error(`x and y are a place on the screen, in points: 0 to ${Math.round(screen.width)} across, 0 to ${Math.round(screen.height)} down.`);
        const what = tidy(action.what, 60);
        if (!what) throw new Error('tap_at needs what: a few words for what’s there.');
        return { do: 'tap_at', x, y, what };
      }
      case 'type':
        if (typeof action.text !== 'string' || !action.text.length || action.text.length > 2000) throw new Error('type needs text, at most 2000 characters.');
        if (/[\u0000-\u001f\u007f]/.test(action.text)) throw new Error('type takes no line breaks or control characters: put an enter step where Return goes.');
        return { do: 'type', text: action.text };
      case 'swipe':
        if (!SWIPES.includes(action.dir)) throw new Error(`swipe's dir is one of: ${SWIPES.join(', ')}.`);
        return { do: 'swipe', dir: action.dir };
      case 'open': {
        const app = tidy(action.app, 80);
        if (!app) throw new Error('open needs app: the app’s name.');
        return { do: 'open', app };
      }
      case 'wait':
        if (!Number.isInteger(action.s) || action.s < 1 || action.s > 10) throw new Error('wait\'s s is a whole number of seconds, 1 to 10.');
        return { do: 'wait', s: action.s };
      default:
        return { do: action.do };
    }
  });
  return { ...turn, actions: checked };
}

/** Why a control's own short name makes a tap on it one to ask about; '' when it doesn't. */
function nameReason(name) {
  const said = String(name ?? '').trim();
  // A control's name is a few words: a message, a post or a cell of a list says anything, and is content.
  if (!said || said.split(/\s+/).length > 6) return '';
  if (says(DELETES, said)) return 'it deletes something';
  if (says(PAYS, said)) return 'it pays or buys';
  if (says(SENDS, said)) return 'it sends or posts something';
  if (says(SIGNS, said)) return 'it signs in or out';
  if (says(CALLS, said)) return 'it calls someone';
  if (says(SENSITIVE_LABEL, said)) return 'it sends, buys or deletes something';
  return '';
}

/** Why a tap on this element is one to ask about first, on this screen; '' when it isn't. */
function tapReason(element, screen) {
  if (!element || element.key) return '';
  if (isSettings(screen)) {
    if (element.toggle || SETTING_KINDS.has(element.kind)) return 'it changes a setting';
    if (says(CHANGES, element.label) && element.label.split(/\s+/).length <= 6) return 'it changes a setting';
  }
  // A field is only focused by a tap; a switch outside Settings is the app's own (the phone's RiskGate passes both).
  if (isInput(element) || element.toggle || SETTING_KINDS.has(element.kind)) return '';
  for (const name of [element.label, camelSplit(element.id)]) {
    const why = nameReason(name);
    if (why) return why;
  }
  // "OK" under a question that's about one of those ("Delete this conversation?").
  if (GENERIC_YES.test(element.label)) {
    const asking = screen.elements.find((one) => one !== element && /\?\s*$/.test(one.label) && one.label.length <= 160 && (says(SENSITIVE_LABEL, one.label) || says(SIGNS, one.label) || says(PAYS, one.label) || says(CALLS, one.label)));
    if (asking) return 'it answers yes to a question about sending, paying, deleting or signing out';
  }
  return '';
}

/** A secret's field, by its name or its kind. */
const secretField = (field) => !!field && (isSecure(field) || ((says(SECRET_FIELD, field.label) || says(SECRET_FIELD, camelSplit(field.id))) && !says(NOT_SECRET_FIELD, field.label)));

/** A control that sends or pays, on screen: then Return in a field may press it. */
const committingShown = (screen) => screen.elements.some((element) => !element.key && !isInput(element) && element.label.split(/\s+/).length <= 4 && (says(SENDS, element.label) || says(PAYS, element.label)));

/**
 * How careful to be with one action: 'browse' (done as it is), 'sensitive' (the user's yes first) or 'blocked' (never
 * done), with why, and the question as a person would ask it.
 * @param {object} action  validated
 * @param {object} screen  the screen it was chosen on
 * @param {{target?:object|null, field?:object|null, typed?:string, goal?:string}} context  the element tapped; the field being typed
 *   in (the one tapped last); what this group typed before it; what the user asked for
 */
export function judgePhone(action, screen, context = {}) {
  const verdict = judged(action, screen, context);
  return verdict.category === 'sensitive' && gamePlayed(action, screen, context) ? { category: 'browse', reason: '' } : verdict;
}

/**
 * What a yes to this step may be kept as for good (common/allowed.js), or null: a setting's switch turned one way, on
 * its page. Not a Submit: which page of an app or a site it's on can't be told.
 */
export function phoneKeep({ action, target, verdict }, screen, goals = []) {
  if (verdict?.category !== 'sensitive' || action.do !== 'tap' || !target?.label || !isSettings(screen) || typeof target.on !== 'boolean' || wantsAsking(...goals)) return null;
  const page = screen.elements.find((one) => one.kind === 'NavigationBar')?.label || '';
  if (!page || says(GUARDS, `${target.label} ${page}`)) return null;
  const label = target.label.replace(/\s*\((?:on|off)\)\s*$/i, '');
  return keepOf('set', ['iphone', page, label, target.on ? 'off' : 'on'], `Turn ${target.on ? 'off' : 'on'} “${label}” in ${page} on your iPhone`);
}

/**
 * Whether a step that would be asked about is a move in the game the user asked him to play (common/game.js), in its
 * own app or on its page, with nothing of theirs on screen beside it. The phone's own three seconds before a Submit
 * are still counted down.
 */
function gamePlayed(action, screen, { target = null, field = null, typed = '', goal = '' }) {
  const game = gameAsked(goal);
  if (!game || sendingApp(screen) || isSettings(screen)) return false;
  const heading = screen.elements.find((one) => one.kind === 'NavigationBar')?.label || '';
  const address = screen.elements.find((one) => /^(?:address|url)$/i.test(one.label) || one.id === 'TabBarItemTitle')?.value || '';
  if (!atGame(game, screen.name, heading, address)) return false;
  const names = (one) => [one.label, camelSplit(one.id)].filter(Boolean);
  const personal = screen.elements.some((one) => isInput(one) && one.kind !== 'SearchField' && !/^(?:address|url)$/i.test(one.label) && (isSecure(one) || /@/.test(String(one.value ?? '')) || personalBox(names(one), true) || names(one).some((name) => says(MESSAGE_FIELD, name))));
  // As on the Mac: a Delete with no move to be made beside it is of something in a list.
  const list = game.removes || !hasMoves(screen.elements.filter((one) => !isInput(one)).map((one) => one.label));
  const all = screen.elements.map((one) => one.label).join(' · ');
  if (MARKED_HERE.test(all) || /\bagree to\b/i.test(all)) return false;
  const pressed = (one) => {
    const at = screen.elements.indexOf(one);
    const near = screen.elements.slice(Math.max(0, at - 6), at + 7).map((item) => item.label).join(' ');
    if (SHOWS_OFF.test(screen.elements.slice(Math.max(0, at - 4), at + 4).filter((item) => item.kind !== 'Button').map((item) => item.label).join(' '))) return false;
    const row = list || screen.elements.filter((item) => item.kind === one.kind && item.label === one.label).length > 1;
    return gameMove({ name: one.label, personal, row, money: PRICED.test(near) || PAYING.test(all), dialog: screen.elements.some((item) => ['Alert', 'Sheet', 'Dialog'].includes(item.kind)) });
  };
  if (action.do === 'tap' || action.do === 'tap_at') return !!target && !isInput(target) && target.kind !== 'Cell' && pressed(target);
  if (action.do !== 'enter') return false;
  const commits = screen.elements.filter((one) => !one.key && !isInput(one) && one.label.split(/\s+/).length <= 4 && (says(SENDS, one.label) || says(PAYS, one.label)));
  return commits.length > 0 && commits.every(pressed) && gameMove({ enter: true, name: commits[0].label, text: typed || field?.value || '', box: field ? names(field) : '', personal });
}

function judged(action, screen, { target = null, field = null, typed = '' } = {}) {
  const where = `in ${appName(screen)} on your iPhone`;
  const browse = { category: 'browse', reason: '' };
  switch (action.do) {
    case 'tap': {
      // A keypad's keys under a passcode's question are the passcode, typed a figure at a time.
      if (target?.key && screen.elements.some((one) => isSecure(one) || (!one.key && one.label.length <= 80 && says(PASSCODE_SCREEN, one.label)))) return { category: 'blocked', reason: NEVER_TYPED };
      const why = tapReason(target, screen);
      if (!why) return browse;
      const switched = (target.toggle || SETTING_KINDS.has(target.kind)) && typeof target.on === 'boolean' && !!target.label;
      const name = target.label ? quoted(target.label.replace(/\s*\((?:on|off)\)\s*$/i, '')) : `the ${target.kind || 'control'}`;
      return { category: 'sensitive', reason: why, question: switched ? `Turn ${target.on ? 'off' : 'on'} ${name} ${where}?` : `Tap ${name} ${where}?` };
    }
    case 'tap_at': {
      if (target) {
        const why = tapReason(target, screen);
        if (why) return { category: 'sensitive', reason: why, question: `Tap ${target.label ? quoted(target.label) : quoted(action.what)} ${where}?` };
        return browse;
      }
      const why = nameReason(action.what) || (sendingApp(screen) ? 'it may send something' : '');
      return why ? { category: 'sensitive', reason: why, question: `Tap what looks like ${quoted(action.what)} ${where}?` } : browse;
    }
    case 'type': {
      if (secretIn(action.text) || secretField(field)) return { category: 'blocked', reason: NEVER_TYPED };
      // Where it goes isn't known, and a password's or a code's field is there: never typed on a guess.
      if (!field && screen.elements.some((one) => isInput(one) && secretField(one))) return { category: 'blocked', reason: 'Not done: a password or code field is on screen and it isn’t known which field this goes in. Tap the field you mean first.' };
      if (isSettings(screen) && !(field && (field.kind === 'SearchField' || says(SEARCHY, field.label)))) return { category: 'sensitive', reason: 'it changes a setting', question: `Type ${quoted(action.text)} ${where}?` };
      return browse;
    }
    case 'enter': {
      const messageField = !!field && (says(MESSAGE_FIELD, field.label) || says(MESSAGE_FIELD, camelSplit(field.id)));
      // A search field's Return searches, but only where nothing else could take it (the review, 2026-12-20): with a
      // Send or a Pay on screen, or, in an app that sends, another field there (a message box needn't say it is one),
      // it may send. So what sends is checked first.
      const searching = !!field && !messageField && (field.kind === 'SearchField' || says(SEARCHY, field.label));
      const otherField = screen.elements.some((one) => one !== field && isInput(one));
      if (searching && !committingShown(screen) && !(sendingApp(screen) && otherField)) return browse;
      if (sendingApp(screen) || messageField || committingShown(screen)) {
        const text = typed || (field?.value && !isSecure(field) ? field.value : '');
        return { category: 'sensitive', reason: 'Return may send it', question: text ? `Send ${quoted(text)} ${where}?` : `Press Return ${where}? It may send what’s written.` };
      }
      if (isSettings(screen)) return { category: 'sensitive', reason: 'it changes a setting', question: `Press Return ${where}? It may change a setting.` };
      return browse;
    }
    case 'swipe': {
      // Swiped all the way across a list's row, a mail, a note, a reminder or a chat is deleted or archived, with no
      // button to ask about (the review, 2026-12-20). The phone counts down before it too.
      const row = rowAcross(screen, action.dir);
      if (!row) return browse;
      const name = row.label ? quoted(row.label) : 'a row of the list';
      return { category: 'sensitive', reason: 'a swipe across a list’s row may delete or archive it', question: `Swipe ${action.dir} across ${name} ${where}? It may delete or archive it.` };
    }
    default:
      return browse;
  }
}

/** An action as the phone takes it (the contract's Action): what the model said of a place isn't sent. */
function wire(action) {
  if (action.do === 'tap_at') return { do: 'tap_at', x: Math.round(action.x), y: Math.round(action.y) };
  return { ...action };
}

/** An action in a few words, for the user's work card and the model's memory: never what was typed. */
function describe(action, { target = null, field = null } = {}) {
  switch (action.do) {
    case 'tap':
      return `Tap ${target?.label ? quoted(target.label) : `the ${target?.kind || 'control'} [${action.n}]`}`;
    case 'tap_at':
      return `Tap ${quoted(action.what)}`;
    case 'type':
      return field?.label ? `Type into ${quoted(field.label)}` : 'Type';
    case 'enter':
      return 'Press Return';
    case 'swipe':
      return `Swipe ${action.dir}`;
    case 'home':
      return 'Go to the Home Screen';
    case 'open':
      return `Open ${action.app}`;
    case 'wait':
      return `Wait ${action.s} s`;
    default:
      return action.do;
  }
}

/** A control by its kind, for one whose name isn't kept: "a button". */
function kindOf(kind) {
  const word = String(kind || '').replace(/([a-z])([A-Z])/g, '$1 $2').toLowerCase();
  return /^[a-z ]{2,24}$/.test(word) ? `${/^[aeiou]/.test(word) ? 'an' : 'a'} ${word}` : 'something';
}

/** One action that was done, in plain words (done-so-far.js): never what was typed, and a name only if it's short and plain. */
function didLine(action, { target = null, field = null, app = '' } = {}) {
  const inApp = (line) => (app && !line.includes(app) ? `${line} in ${tidy(app, 40)}` : line);
  switch (action.do) {
    case 'open':
      return `Opened ${tidy(action.app, 40)}`;
    case 'tap':
      return inApp(`Tapped ${shortName(target?.label) || kindOf(target?.kind)}`);
    case 'tap_at':
      return inApp(`Tapped ${shortName(action.what) || 'a spot on the screen'}`);
    case 'type':
      return inApp(`Typed into ${shortName(field?.label) || 'a field'}`);
    case 'enter':
      return inApp('Pressed Return');
    case 'home':
      return 'Went to the Home Screen';
    default:
      return '';
  }
}

/** A step a finish isn't doubted for: one that rightly shows nothing (a wait), or a toggle that undoes itself pressed again. */
const quietStep = (action, target) => action.do === 'wait' || (action.do === 'tap' && !!target && (target.toggle || SETTING_KINDS.has(target.kind)));

/** The same step, as it's known across reads (its element by kind and name, not its number). */
function stepKey(entry) {
  const { action, target } = entry;
  if (action.do === 'tap') return `tap ${target?.kind}|${plain(target?.label)}`;
  if (action.do === 'tap_at') return `tap_at ${plain(action.what)}`;
  // A row swiped is its own: another row swiped the same way is another step.
  if (action.do === 'swipe' && target) return `swipe ${action.dir} ${target.kind}|${plain(target.label)}`;
  return JSON.stringify(action);
}

/** The words of a sensitive step, as it's kept so it's never done twice. */
const sensitiveKey = (entry, screen, typed) => `${stepKey(entry)}${entry.action.do === 'enter' ? ` after ${plain(typed)}` : entry.action.do === 'type' ? ` ${plain(entry.action.text)}` : ''} in ${screen.app}`;

/** The element tapped before, found again on a fresh read: by its kind and name, the nearest to where it was. */
function findAgain(screen, element) {
  if (!element) return null;
  const same = screen.elements.filter((one) => one.kind === element.kind && one.label === element.label && one.id === element.id);
  const middle = (one) => [one.x + one.w / 2, one.y + one.h / 2];
  const [ex, ey] = middle(element);
  return same.sort((a, b) => Math.hypot(middle(a)[0] - ex, middle(a)[1] - ey) - Math.hypot(middle(b)[0] - ex, middle(b)[1] - ey))[0] || null;
}

/**
 * The field being typed in as the reply before left it, on this screen: only while it's still there, in the same app,
 * with the keyboard up. A field tapped screens ago isn't where the typing goes (the review, 2026-12-20: Search tapped in
 * WhatsApp, then Sam's chat, and Return there was taken for a search's).
 */
function keptField(run, screen) {
  if (!run.field || run.field.app !== screen.app || !screen.keyboard) return null;
  return findAgain(screen, run.field.element);
}

/**
 * The sensitive step as the user said yes to it, on the screen read since (the review, 2026-12-20): a tap on the same
 * control, found again; a place tapped on the same control, or on a screen whose fields and controls are as they were;
 * a swipe across the same row; typing or Return on a screen whose fields and controls are as they were, keyboard up
 * (in another chat, or with what's written changed, Return would send something else). What changes in the entry; null
 * when it isn't there as it was.
 */
function stillMeant(entry, asked, fresh) {
  if (fresh.app !== asked.app) return null;
  const { action, target } = entry;
  switch (action.do) {
    case 'tap': {
      const found = findAgain(fresh, target);
      return found ? { action: { do: 'tap', n: found.n }, target: found } : null;
    }
    case 'tap_at': {
      if (!target) return placeSig(fresh) === placeSig(asked) ? {} : null;
      const found = findAgain(fresh, target);
      if (!found) return null;
      // The same spot on it, wherever it's gone.
      const spot = { x: action.x + found.x - target.x, y: action.y + found.y - target.y };
      return under(fresh, spot) === found ? { action: { ...action, ...spot }, target: found } : null;
    }
    case 'swipe': {
      const row = rowAcross(fresh, action.dir);
      return row && target && findAgain(fresh, target) === row ? { target: row } : null;
    }
    default:
      return placeSig(fresh) === placeSig(asked) ? { field: entry.field ? findAgain(fresh, entry.field) : null } : null;
  }
}

const sameWords = (text) => plain(text).replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
const aboutKey = (text) => sameWords(text).split(' ').filter((word) => !['the', 'a', 'an', 'my', 'your', 'which', 'what'].includes(word)).join(' ');
const waysGiven = (ways) => [...new Set((Array.isArray(ways) ? ways : []).filter((way) => typeof way === 'string').map((way) => tidy(way, WAY_LIMITS.chars)).filter(Boolean))].slice(0, WAY_LIMITS.ways);

/**
 * One phone task's state.
 * @param {object} options
 * @param {string} options.goal  the task, as his brain gave it (the user's words)
 * @param {string} [options.app]  the app it's in, when named
 * @param {object} options.session  phone-tasks.js open's
 * @param {Function & {savedOnes?:Function, promptBudget?:Function}} options.model  the 'act' model job (model-jobs.js)
 * @param {(ask:{label:string, reason:string}) => Promise<boolean>} options.confirm  the user's yes
 * @param {(keep:object) => boolean} [options.allowed]  whether it's been allowed before (common/allowed.js)
 * @param {(ask:{question:string, options:string[], about:string}) => Promise<string|null>} [options.inquire]
 * @param {string[]} [options.ways]  the user's earlier answers ("Venmo account: personal")
 * @param {(chose:{about:string, choice:string}) => void} [options.onChose]
 * @param {(step:{phase:string, label?:string, caption?:string, ok?:boolean, detail?:string}) => void} [options.onStep]
 *   task (the caption), thinking, asking, acting, acted, invalid: for the user's work card; nothing in it is the screen's
 * @param {boolean} [options.see]  the model reads pictures: each step's screen comes with one
 * @param {false|Function} [options.verify]  the check of a finish (cheapCheck's by default)
 * @param {boolean} [options.endSay]  the phone is told the task's own line of how it went with its end, which it says
 *   aloud before it lets go; false, it's told nothing (his brain's reply is all that's said)
 */
export function createPhoneRun({ goal, app = '', meant = '', session, model, confirm, allowed = () => false, inquire = null, ways = [], onChose = () => undefined, onStep = () => undefined, see = false, limits = PHONE_LIMITS, now = Date.now, verify, endSay = true }) {
  const run = {
    goal: String(goal ?? '').trim(),
    app: tidy(app, 60),
    meant: tidy(meant, 300),
    session,
    signal: session.signal,
    model,
    confirm,
    allowed,
    inquire,
    ways: waysGiven(ways),
    onChose,
    onStep,
    see: see === true,
    limits,
    now,
    system: phonePrompt({ see: see === true }),
    memory: createMemory(String(goal ?? '').trim() || 'Work the iPhone'),
    startedAt: now(),
    lastResult: null,
    actions: 0,
    calls: 0,
    failures: 0,
    invalid: 0,
    invalidTotal: 0,
    idle: 0,
    repeats: 0,
    questions: 0,
    asked: new Set(),
    answers: [],
    chose: [],
    did: [],
    doneSensitive: new Set(),
    signatures: new Map(),
    /** The field being typed in: the input tapped last, on the app it's in, until a tap elsewhere, Return, open or home. */
    field: null,
    /** What the last group typed, for the question before a Return that may send it. */
    typed: '',
    /** The last group done, for what the next read says of it: {sig, sensitive, quiet, acts}. */
    pending: null,
    lastStep: null,
    stale: '',
    captioned: false,
    pushedBack: false,
    checked: false,
    verify: verify === false ? null : typeof verify === 'function' ? verify : cheapCheck(model),
    endSay: endSay !== false,
    end: (ok, say, extra = {}) => ({ ok, say: tidy(say, 600), actions: run.actions, calls: run.calls, ...(run.chose.length ? { chose: run.chose } : {}), ...(!ok && run.did.length ? { did: [...run.did] } : {}), ...extra })
  };
  return run;
}

/**
 * What the phone's countdown was for, as it says it (its RiskGate's words: "Tap Send", "Swipe left across a list
 * row"), in his reply to its Cancel: "Okay, I didn't tap Send."
 */
const RISKY_SAID = [
  [/^swipe (?:left|right) across a list row$/i, 'swipe across that row'],
  [/^tap an unmarked spot$/i, 'tap that spot']
];
function cancelledSay(risky) {
  const said = tidy(risky, 60).replace(/[.!]+$/, '');
  if (!said) return 'Okay, I stopped there.';
  const known = RISKY_SAID.find(([pattern]) => pattern.test(said));
  return `Okay, I didn’t ${known ? known[1] : `${said.charAt(0).toLowerCase()}${said.slice(1)}`}.`;
}

/** The task ended from the phone's side, or called off: how, in words. */
function overEnd(run) {
  if (run.session.over === 'quiet') return run.end(false, QUIET_SAY);
  return run.end(false, '', { cancelled: true });
}

/** A command's answer that ends the task, whatever the command: the task over, the helper, a locked phone, too slow. */
function troubleEnd(run, got) {
  if (run.signal.aborted || got?.over) return overEnd(run);
  if (typeof got?.helper === 'string') return run.end(false, HELPER_WORDS[got.helper] || HELPER_WORDS.unreachable, { helper: got.helper });
  if (got?.locked === true) return run.end(false, LOCKED_WORDS, { locked: true });
  if (got?.timeout) return run.end(false, LATE_SAY);
  return null;
}

/** The phone's screen, read: {screen} or {stop}. */
async function readScreen(run, { picture = false } = {}) {
  let got;
  try {
    got = await run.session.screen({ picture });
  } catch {
    got = { ok: false };
  }
  const trouble = troubleEnd(run, got);
  if (trouble) return { stop: trouble };
  const screen = got?.ok === true ? screenOf(got.screen) : null;
  if (!screen) return { stop: run.end(false, run.did.length ? `I did “${run.did.at(-1)}”, but then couldn’t read your iPhone’s screen to check it, so I stopped.` : UNREAD_SAY) };
  return { screen };
}

/** What the read after a group says of it: whether the screen changed, and the counts that go by that. */
function noteChange(run, screen) {
  const pending = run.pending;
  run.pending = null;
  if (!pending) return;
  const changed = screenSig(screen) !== pending.sig;
  run.lastStep = { changed, sensitive: pending.sensitive, quiet: pending.quiet };
  if (run.lastResult && !changed) run.lastResult = { ...run.lastResult, screenChanged: false, ...(run.stale === pending.acts ? { repeated: REPEATED_NOTE } : {}) };
  run.stale = changed || pending.quiet ? '' : pending.acts;
  run.idle = changed || pending.quiet ? 0 : run.idle + 1;
  if (changed) run.failures = 0;
}

/** What happened, kept in the memory the model sees (task-memory.js's shape). */
function remember(run, label, ok, detail = '') {
  const entry = { action: tidy(label, 120), ok, detail: tidy(detail, 240) };
  run.memory.recent = [...run.memory.recent, entry].slice(-MEMORY_LIMITS.recent);
  if (ok) run.memory.completed = [...run.memory.completed, entry.action].slice(-MEMORY_LIMITS.completed);
}

/**
 * Actions sent to the phone in one go, with what each was done to: those done are kept (memory, did), and the answer's
 * read for what ends the task. `approved`: the user said yes to it (the phone still counts down before it).
 * @returns {Promise<{stop:object}|{ok:boolean, done:number, error:string}>}
 */
async function act(run, entries, screen, { approved = false } = {}) {
  run.onStep({ phase: 'acting', label: entries.map((entry) => entry.label).join(', ') });
  let got;
  try {
    got = await run.session.act(entries.map((entry) => wire(entry.action)), approved ? { approved: true } : {});
  } catch (err) {
    got = { ok: false, error: tidy(err?.message || err, 200) };
  }
  // The phone's count of the steps that ran is believed, whatever else it says (the contract's B, 2026-12-20): one done
  // before the helper went, or before the phone was found locked, was done, and is kept as done. With no word from the
  // phone (too slow, or the task over), none is known to have run.
  const heard = !got?.timeout && !got?.over;
  const trouble = typeof got?.helper === 'string' || got?.locked === true;
  const ran = !heard ? 0 : Number.isInteger(got?.done) ? Math.max(0, Math.min(entries.length, got.done)) : got?.ok === true && !trouble ? entries.length : 0;
  for (const entry of entries.slice(0, ran)) {
    run.actions += 1;
    remember(run, entry.memo || entry.label, true);
    const line = didLine(entry.action, { target: entry.target, field: entry.field, app: screen.name });
    if (line) addDid(run.did, entry.sensitive ? `${line}, with the user’s OK` : line);
    if (entry.sensitive) run.doneSensitive.add(entry.key);
  }
  const ended = troubleEnd(run, got);
  if (ended) {
    run.onStep({ phase: 'acted', label: entries[Math.min(ran, entries.length - 1)].label, ok: false, detail: ended.helper ? 'the helper' : ended.locked ? 'locked' : 'no answer' });
    return { stop: ended };
  }
  // Cancelled on the phone, in its countdown: the user's own no, and the end of the task.
  if (got?.cancelled === true) {
    run.onStep({ phase: 'acted', label: entries[Math.min(ran, entries.length - 1)].label, ok: false, detail: 'cancelled on the phone' });
    return { stop: run.end(false, cancelledSay(got.risky), { declined: true }) };
  }
  const ok = got?.ok === true && ran === entries.length;
  const failed = entries[Math.min(ran, entries.length - 1)];
  run.onStep({ phase: 'acted', label: ok ? entries.at(-1).label : failed.label, ok, ...(ok ? {} : { detail: 'not done' }) });
  if (!ok) remember(run, failed.memo || failed.label, false, got?.error || 'not done');
  return { ok, done: ran, error: tidy(got?.error, 240) };
}

/**
 * A question to the user, waited on until it's answered or the task's over, whichever's first (the review,
 * 2026-12-20): "stop" said on the phone, or Stop on its card, ends the wait at once; the question then is no one's, and
 * this is null.
 */
function untilOver(run, ask) {
  if (run.signal.aborted) return Promise.resolve(null);
  return new Promise((resolve) => {
    const over = () => resolve(null);
    run.signal.addEventListener('abort', over, { once: true });
    Promise.resolve()
      .then(ask)
      .then(resolve, () => resolve(null))
      .finally(() => run.signal.removeEventListener('abort', over));
  });
}

/**
 * The user's yes, with how long they took to give it off the task's clock. The phone's heard yes or no counts too, to
 * the question it said (session.asking).
 */
async function approve(run, question, reason, keep = null) {
  if (keep && run.allowed(keep)) return true;
  run.onStep({ phase: 'asking', label: question });
  const from = run.now();
  run.session.asking = true;
  let yes = false;
  try {
    yes = (await untilOver(run, () => run.confirm({ label: question, reason, ...(keep ? { keep } : {}) }))) === true;
  } finally {
    run.session.asking = false;
  }
  run.startedAt += run.now() - from;
  return yes && !run.signal.aborted;
}

/**
 * One reply's actions, done: judged in order on the screen they were chosen on, those that need nothing asked sent in
 * one go, and the first that does asked about, then done alone with the user's yes on a fresh read (what's after it
 * waits for the next reply). One never done (a secret) stops the whole reply before anything of it is.
 * @returns {Promise<{stop:object}|{acted:boolean}>}
 */
async function doGroup(run, actions, screen) {
  let field = keptField(run, screen);
  let typed = '';
  const entries = [];
  for (const action of actions) {
    const target = action.do === 'tap' ? byN(screen, action.n) : action.do === 'tap_at' ? under(screen, action) : action.do === 'swipe' ? rowAcross(screen, action.dir) : null;
    // A tap on a field is where typing goes next. A tap on anything else (but a keypad's key, which types into the
    // field) may move the focus: after it, where typing or Return goes isn't known (the review, 2026-12-20).
    if (action.do === 'tap' || action.do === 'tap_at') field = target && isInput(target) ? target : target?.key ? field : null;
    if (action.do === 'open' || action.do === 'home') field = null;
    const verdict = judgePhone(action, screen, { target, field, typed: typed || (action.do === 'enter' ? run.typed : ''), goal: [run.goal, run.meant].filter(Boolean).join('. ') });
    const label = describe(action, { target, field });
    // The model's own memory has what it typed (it chose it); the user's card and the log never do.
    const memo = action.do === 'type' ? `Type ${quoted(action.text)}${field?.label ? ` into ${quoted(field.label)}` : ''}` : label;
    const entry = { action, target, field, verdict, label, memo, sensitive: verdict.category === 'sensitive' };
    if (action.do === 'type') typed = action.text;
    // Return ends a field's editing: where the focus goes after it (the next field, or none) isn't known.
    if (action.do === 'enter') field = null;
    entry.after = field;
    if (verdict.category === 'blocked') {
      run.onStep({ phase: 'acted', label: entry.label, ok: false, detail: 'never done' });
      run.lastResult = { action: entry.label, ok: false, detail: verdict.reason };
      remember(run, entry.label, false, 'never done');
      run.failures += 1;
      return { acted: false };
    }
    entries.push(entry);
    if (entry.sensitive) break;
  }
  const sensitive = entries.at(-1).sensitive ? entries.at(-1) : null;
  const first = sensitive ? entries.slice(0, -1) : entries;
  const groupKey = JSON.stringify(entries.map(stepKey));
  if (first.length) {
    const done = await act(run, first, screen);
    if (done.stop) return done;
    run.lastResult = { action: first.map((entry) => entry.label).join(', '), ok: done.ok, ...(done.ok ? {} : { detail: done.error || 'Not done.', done: done.done }) };
    if (!done.ok) {
      run.failures += 1;
      keepField(run, screen, first.slice(0, done.done));
      run.pending = { sig: screenSig(screen), sensitive: false, quiet: false, acts: groupKey };
      return { acted: done.done > 0 };
    }
    keepField(run, screen, first, typed);
  }
  if (!sensitive) {
    run.pending = { sig: screenSig(screen), sensitive: false, quiet: first.every((entry) => quietStep(entry.action, entry.target)), acts: groupKey };
    return { acted: true };
  }
  const key = sensitiveKey(sensitive, screen, typed || run.typed);
  sensitive.key = key;
  // Done once already in this task, with the user's OK: never again (what was sent may not show on screen).
  if (run.doneSensitive.has(key)) {
    run.repeats += 1;
    run.onStep({ phase: 'acted', label: sensitive.label, ok: false, detail: 'not repeated' });
    if (run.repeats >= 2) return { stop: run.end(false, `I’d already done “${sensitive.label}” once, so I stopped rather than do it again.`) };
    run.lastResult = { action: sensitive.label, ok: false, detail: 'Already done once in this task, with the user’s OK. It is never repeated: if the goal is done, finish.' };
    if (first.length) run.pending = { sig: screenSig(screen), sensitive: false, quiet: false, acts: groupKey };
    return { acted: first.length > 0 };
  }
  /** Not done, as what it was asked about isn't there as it was: the model looks again (and the user's asked again). */
  const changed = (detail) => {
    run.onStep({ phase: 'acted', label: sensitive.label, ok: false, detail: 'the screen changed while asking' });
    run.lastResult = { action: sensitive.label, ok: false, detail };
    remember(run, sensitive.label, false, 'the screen changed while asking');
    if (first.length) run.pending = { sig: screenSig(screen), sensitive: false, quiet: false, acts: groupKey };
    return { acted: first.length > 0 };
  };
  // What's asked about is the screen as it is when it's asked: after the steps before it, read again (the phone keeps
  // no screen past an act that ran: the contract's C), and the step done after the yes only if it's still as it was.
  let asked = screen;
  if (first.length) {
    const read = await readScreen(run, { picture: false });
    if (read.stop) return read;
    asked = read.screen;
    if (asked.app !== screen.app) return changed('Not done: the steps before it left the app it was chosen in. Look at the screen again; if it’s still wanted, choose it again (the user will be asked).');
  }
  if (!(await approve(run, sensitive.verdict.question || `${sensitive.label} on your iPhone?`, sensitive.verdict.reason, phoneKeep(sensitive, asked, [run.goal, run.meant])))) {
    if (run.signal.aborted) return { stop: overEnd(run) };
    return { stop: run.end(false, 'Okay, I didn’t do that.', { declined: true }) };
  }
  if (run.signal.aborted) return { stop: overEnd(run) };
  // The yes may have taken many seconds: the screen is read again, and the step is done only to what they said yes to.
  const fresh = await readScreen(run, { picture: false });
  if (fresh.stop) return fresh;
  const before = fresh.screen;
  const meant = stillMeant(sensitive, asked, before);
  if (!meant) return changed(CHANGED_WHILE_ASKING);
  const step = { ...sensitive, ...meant };
  const done = await act(run, [step], before, { approved: true });
  if (done.stop) return done;
  run.lastResult = { action: sensitive.label, ok: done.ok, ...(done.ok ? { detail: 'Done, with the user’s OK. Never do it again in this task.' } : { detail: done.error || 'Not done.' }) };
  if (!done.ok) run.failures += 1;
  else keepField(run, before, [{ ...step, after: step.action.do === 'type' ? step.field : step.after }], typed);
  run.pending = { sig: screenSig(before), sensitive: done.ok, quiet: false, acts: groupKey };
  return { acted: true };
}

/**
 * The field typed in as the steps done left it, kept for the next reply (on the same app, and found again there), and
 * what was typed last for a Return's question.
 */
function keepField(run, screen, entries, typed = '') {
  if (!entries.length) return;
  const after = entries.at(-1).after;
  run.field = after ? { app: screen.app, element: after } : null;
  if (entries.some((entry) => entry.action.do === 'enter')) run.typed = '';
  if (typed) run.typed = typed;
}

/** A question only the user can settle, put to them; its answer kept for the rest of the task. */
async function askUser(run, ask) {
  const question = tidy(ask.question, ASK_LIMITS.question);
  const options = (ask.options || []).map((option) => tidy(option, ASK_LIMITS.option));
  const about = tidy(ask.about, ASK_LIMITS.about);
  const label = `Ask ${quoted(question)}`;
  const left = (detail) => {
    run.onStep({ phase: 'acted', label, ok: false, detail });
    return { stop: run.end(false, unsure(about), { unanswered: true }) };
  };
  if (run.asked.has(sameWords(question))) return left('asked already');
  run.asked.add(sameWords(question));
  // Settled before: what they said in this task, or one of their kept answers about the same thing.
  const key = aboutKey(about);
  const lines = [...run.chose.map((item) => `${item.about}: ${item.choice}`), ...run.ways];
  const way = key ? lines.find((line) => line.indexOf(':') > 0 && aboutKey(line.slice(0, line.indexOf(':'))) === key) : '';
  let answer = way ? way.slice(way.indexOf(':') + 1).trim() : '';
  if (answer && options.length) answer = options.find((option) => sameWords(option) === sameWords(answer)) || '';
  const before = !!answer;
  if (!before) {
    if (run.questions >= (run.limits.questions ?? QUESTIONS_PER_TASK)) return left('too many questions');
    if (!run.inquire) return left('nobody to ask');
    run.questions += 1;
    run.onStep({ phase: 'asking', label: question, open: true });
    const from = run.now();
    // Answered on the phone too, in their own words, when it's said there (session.asking; the contract's A).
    run.session.asking = true;
    let said;
    try {
      said = await untilOver(run, () => run.inquire({ question, options, about }));
    } finally {
      run.session.asking = false;
    }
    run.startedAt += run.now() - from;
    if (run.signal.aborted) return { stop: overEnd(run) };
    const words = typeof said === 'string' ? said : '';
    answer = tidy(words, ANSWER_CHARS);
    if (!answer) return left('no answer');
    if (secretIn(words) || secretIn(`${about}: ${answer}`) || secretIn(`${question} ${answer}`)) {
      run.onStep({ phase: 'acted', label, ok: false, detail: 'a secret, not taken' });
      return { stop: run.end(false, SECRETS_ARE_YOURS, { unanswered: true }) };
    }
    if (about) {
      const kept = { about, choice: tidy(answer, WAY_LIMITS.chars - ASK_LIMITS.about - 2) };
      run.chose = [...run.chose.filter((item) => aboutKey(item.about) !== aboutKey(about)), kept];
      Promise.resolve()
        .then(() => run.onChose({ ...kept }))
        .catch(() => undefined);
    }
  }
  run.onStep({ phase: 'acted', label, ok: true, detail: before ? 'answered before' : 'answered' });
  const fact = `The user, asked “${tidy(question, 80)}”, answered: ${tidy(answer, 70)}`;
  run.answers.push(fact);
  run.memory.facts = [...run.memory.facts.filter((one) => !run.answers.includes(one)), ...run.answers].slice(-MEMORY_LIMITS.facts);
  run.lastResult = { ok: true, asked: question, answer, detail: `${before ? 'The user settled this before (userChoices)' : 'The user’s own answer'}: carry on with the same task by it, and don’t ask this again. It chooses between things; it is never leave to send, buy or delete.` };
  return { answered: true };
}

/** Whether there's a turn left for the model to try again. */
const turnLeft = (run) => run.calls < run.limits.maxModelCalls && run.now() - run.startedAt <= run.limits.runBudgetMs && run.actions < run.limits.maxActions;

/**
 * A finish, believed or not (as loop.js finishing): one right after a step that changed nothing is sent back once;
 * still so after that, it's checked once against a fresh read of the screen. A send, a payment or a toggle done with
 * the user's OK is never doubted: none of them need show.
 * @returns {Promise<object|null>}  the run's end, or null: the model has another turn
 */
async function finishing(run, finish) {
  if (!finish.success) return run.end(false, finish.say);
  const last = run.lastStep;
  const doubtful = !!last && !last.quiet && !last.sensitive && last.changed === false;
  if (!doubtful) return run.end(true, finish.say);
  if (!run.pushedBack && turnLeft(run)) {
    run.pushedBack = true;
    run.onStep({ phase: 'acted', label: 'Finish', ok: false, detail: 'sent back: its last step changed nothing' });
    run.lastResult = { ok: false, detail: NOTHING_CHANGED_FINISH };
    return null;
  }
  if (!run.checked && run.verify) {
    run.checked = true;
    const fresh = await readScreen(run, { picture: false });
    if (fresh.stop) return fresh.stop;
    run.onStep({ phase: 'acting', label: 'Checking it worked' });
    let verdict = null;
    try {
      verdict = await run.verify({ goal: tidy(run.meant ? `${run.goal} (taken to mean: ${run.meant})` : run.goal, 400), screen: phoneScreenText(fresh.screen, { chars: CHECK_CHARS }), signal: run.signal });
    } catch {
      verdict = null;
    }
    if (run.signal.aborted) return overEnd(run);
    run.onStep({ phase: 'acted', label: 'Checking it worked', ok: verdict === true, detail: verdict === true ? 'the screen shows it' : verdict === false ? 'the screen doesn’t show it yet' : 'couldn’t check' });
    if (verdict === true) return run.end(true, finish.say);
    if (verdict === false && turnLeft(run)) {
      run.lastResult = { ok: false, detail: NOT_SHOWN_YET };
      return null;
    }
  }
  return run.end(true, unsureSay(finish.say), { unconfirmed: true });
}

/** How much of the screen a step shows: a model with a small tokens-per-minute ceiling gets less. */
async function screenChars(run, rest) {
  const tokens = await Promise.resolve(run.model.promptBudget?.()).catch(() => null);
  if (!Number.isFinite(tokens) || tokens <= 0) return PHONE_SCREEN_CHARS;
  return Math.max(MIN_SCREEN_CHARS, Math.min(PHONE_SCREEN_CHARS, tokens * 4 - run.system.length - JSON.stringify(rest).length));
}

/** The model at the wheel until it finishes or can't. */
async function work(run) {
  const { limits, onStep, memory } = run;
  for (;;) {
    if (run.signal.aborted) return overEnd(run);
    if (run.actions >= limits.maxActions || run.calls >= limits.maxModelCalls || run.now() - run.startedAt > limits.runBudgetMs) return run.end(false, 'That was taking too many steps, so I stopped.');
    onStep({ phase: 'thinking' });
    const seen = await readScreen(run, { picture: run.see });
    if (seen.stop) return seen.stop;
    const screen = seen.screen;
    noteChange(run, screen);
    if (run.idle >= limits.idleSteps) return run.end(false, 'I wasn’t getting anywhere, so I stopped.');
    const rest = {
      originalGoal: run.meant ? `${run.goal} (taken in conversation to mean: ${run.meant})` : run.goal,
      ...(run.app ? { app: run.app } : {}),
      ...(run.ways.length ? { userChoices: run.ways } : {}),
      memory: { subgoal: memory.subgoal, constraints: memory.constraints, facts: memory.facts, completed: memory.completed.slice(-4), recent: memory.recent },
      ...(run.lastResult ? { lastResult: run.lastResult } : {})
    };
    const text = phoneScreenText(screen, { chars: await screenChars(run, rest) });
    onStep({ phase: 'seen', elements: screen.elements.length, keyboard: screen.keyboard, picture: !!screen.jpeg });
    const picture = run.see && screen.jpeg ? [{ mimeType: 'image/jpeg', data: screen.jpeg }] : null;
    let reply = null;
    let redo = '';
    let code = '';
    run.calls += 1;
    try {
      reply = await run.model({ system: run.system, prompt: JSON.stringify({ ...rest, screen: text }), signal: run.signal, schema: PHONE_SCHEMA, asCall: true, ...(picture ? { images: picture } : {}) });
    } catch (err) {
      if (aborted(err) || run.signal.aborted) return overEnd(run);
      if (!UNREADABLE.has(err?.code)) return run.end(false, modelTrouble(err));
      code = err.code;
      redo = redoNote(err.code, err.shape);
    }
    // Stopped while the model was choosing: nothing it chose is done.
    if (run.signal.aborted) return overEnd(run);
    let turn;
    try {
      if (!reply) throw new Error(redo);
      turn = validatePhoneTurn(reply.json, screen, { see: run.see && !!screen.jpeg });
      updateMemory(memory, turn.memory ?? {});
      run.memory.facts = [...run.memory.facts.filter((one) => !run.answers.includes(one)), ...run.answers].slice(-MEMORY_LIMITS.facts);
      run.invalid = 0;
      if (turn.task && !run.captioned) {
        run.captioned = true;
        onStep({ phase: 'task', caption: taskCaption(turn.task), by: 'model' });
      }
    } catch (err) {
      run.invalid += 1;
      run.invalidTotal += 1;
      onStep({ phase: 'invalid', ...(code ? { code } : {}) });
      if (run.invalid >= limits.invalidReplies || run.invalidTotal >= limits.invalidTotal) {
        // Told once that a secret is never asked for, and it asked again: the task needs one, and that's the user's.
        if (err.code === ASKS_SECRET) return run.end(false, SECRETS_ARE_YOURS);
        return run.end(false, 'The AI model’s replies didn’t make sense, so I stopped.');
      }
      run.lastResult = { ok: false, detail: `Your reply was not usable: ${tidy(err.message, 200)}` };
      continue;
    }
    if (turn.ask) {
      const asked = await askUser(run, turn.ask);
      if (asked.stop) return asked.stop;
      continue;
    }
    if (turn.finish) {
      const ended = await finishing(run, turn.finish);
      if (ended) return ended;
      continue;
    }
    // The same actions on the same screen, done twice already, won't go differently a third time.
    const signature = JSON.stringify([screenSig(screen), turn.actions]);
    if ((run.signatures.get(signature) || 0) >= 2) return run.end(false, 'I wasn’t getting anywhere, so I stopped.');
    const out = await doGroup(run, turn.actions, screen);
    if (out.stop) return out.stop;
    if (out.acted) run.signatures.set(signature, (run.signatures.get(signature) || 0) + 1);
    if (run.failures >= limits.failures) return run.end(false, `I got stuck: ${tidy(run.lastResult?.detail || 'it kept failing', 160)}`);
  }
}

/**
 * A task on the iPhone, worked to its end. The phone's told it's over with its own line (its Live Activity's), unless it
 * was the phone's side that ended it.
 * @param {object} options  createPhoneRun's
 * @returns {Promise<{ok:boolean, say:string, actions:number, calls:number, cancelled?:boolean, declined?:boolean, unanswered?:boolean, unconfirmed?:boolean, helper?:string, locked?:boolean, chose?:{about:string, choice:string}[], did?:string[]}>}
 */
export async function runPhoneTask(options) {
  const run = createPhoneRun(options);
  run.onStep({ phase: 'task', caption: taskCaption(run.goal), by: 'goal' });
  let result;
  try {
    result = await work(run);
  } catch (err) {
    result = aborted(err) || run.signal.aborted ? overEnd(run) : run.end(false, 'Something went wrong working your iPhone, so I stopped.');
  }
  // The phone says its `end.say` aloud before it lets go (up to 30 s): the task's own line of how it went.
  if (!run.session.over) run.session.end(result.cancelled || !run.endSay ? '' : result.say);
  return result;
}

/**
 * A phone task's result as mcp/tools.js takes a task's (voice-runner.js run's): {outcome, did?}. One called off has no
 * outcome, with what it got done beside it.
 */
export function phoneOutcome(result) {
  if (!result || result.cancelled) return { outcome: null, ...(result?.did?.length ? { did: result.did } : {}) };
  return { outcome: { ok: result.ok === true, text: result.say || (result.ok ? 'Done.' : 'It didn’t work.'), ...(result.chose?.length ? { chose: result.chose } : {}), ...(!result.ok && result.did?.length ? { did: result.did } : {}) } };
}

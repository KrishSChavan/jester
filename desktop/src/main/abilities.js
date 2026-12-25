/**
 * What Jester can do, for his persona prompt (conversation.js): so that asked
 * "what can you do?" he answers from what's true of this computer right now,
 * and never claims what he can't. The user, 2026-11-13: "let it know all the
 * actions it can do and capabilities it has, and as connectors get created and
 * enabled, such as calendar, append that to its prompt".
 *
 * Each ability is one entry. One with `on` is a connector: while `on(state)`
 * holds, `can` is listed among what he can do; while it doesn't, `off` is
 * listed as what isn't connected, with where in Settings it's turned on (the
 * names are the headings of home.html's pages). One without `on` is always his.
 * A new connector is a new entry here and a new field in the state main.js's
 * `abilities()` gives each turn; nothing else needs to change.
 *
 * Every line is said as fact to the model, so each is only what the code does:
 * the laptop's from voice-commands.js and agent/actions.js, what asks first from
 * agent/actions.js, no secrets typed from agent/prompt.js (qwen3.5:9b, told only
 * that it asks before buying, said it couldn't book a flight or order food, 4 of
 * 4; told it can, short of the card number, it said so, 4 of 4), calendars' reach from calendars.js (7 days back, 90 ahead),
 * remembering, learning about them and forgetting from vault-memory.js (no vault, no remembering), earlier
 * conversations from recollections.js (a week).
 *
 * Pure: the state in, the prompt's lines out. The prompt changes only when a
 * connector does, so Ollama's ready copy of it is lost only then.
 */

/**
 * @typedef {object} AbilityState
 * @property {boolean} [notes]  an Obsidian vault is open (vault.js)
 * @property {boolean} [where]  where the user is is known, and so the weather (whereabouts.js)
 * @property {boolean} [calendars]  at least one calendar is connected (calendars.js)
 * @property {boolean} [chrome]  his Chrome extension is linked (chrome-link.js)
 * @property {boolean} [web]  something to search or read the web with (main.js webReady)
 * @property {boolean} [google]  his own search goes to Google, through the user's SerpApi key (web-search.js)
 * @property {boolean} [read]  pages can be read in the background (main.js readReady): read_page is offered
 * @property {boolean} [pictures]  the laptop may take pictures of a window: Screen Recording allowed, not turned off
 * @property {boolean} [voice]  a voiceprint knows the user's voice (voiceprint.js)
 * @property {boolean} [gestures]  Gestures is on in the menu bar
 * @property {boolean} [watch]  an Apple Watch is paired (watch.js)
 * @property {boolean} [tasks]  he keeps their to-do list, reminders and timers (tasks.js)
 * @property {boolean} [mail]  their Gmail is connected, to read (google.js, mail.js)
 * @property {boolean} [phone]  their phone is set up for what he tells them when they're away (phone.js)
 * @property {boolean} [scripts]  at least one of the user's script folders is in Controls (scripts.js)
 * @property {boolean} [messages]  Messages is turned on for him and its history can be read (messages/index.js)
 * @property {string} [messagesOff]  Messages is turned on, and what's in the way: 'no-access' (Full Disk Access),
 *   'missing' (no Messages here)
 * @property {string} [computer]  'Mac', or 'computer' elsewhere
 * @property {Record<string, string>} [blocked]  permissions something switched on needs and the OS hasn't given, each
 *   with where it's allowed ("System Settings › Privacy & Security › Accessibility"): accessibility, microphone,
 *   camera, screen, files, bluetooth (main.js blockedNow). What needs one isn't claimed, and is listed as not allowed
 *   yet with where it's switched on, so asked for it he says both (the user, 2026-11-19).
 * @property {string} [os]  'macOS' or 'Windows', for saying who hasn't allowed it
 * @property {{name:string, since:number, abilities:object}|null} [macAway]  on a server with no Mac connected, the last
 *   one that was (remote-hands.js away): its work is away, not gone (connections.js)
 * @property {{id:string, name:string, phone:string}[]} [phoneScripts]  on a server, the user's scripts a connected phone
 *   runs itself (phone-hands.js): with the Mac away, those still run now
 * @property {string[]} [phoneDo]  on a server, the iPhone's own features its Jester app can do now (phone-uses.js,
 *   use_phone): empty while no page of it is open; left out on a Mac of its own
 * @property {boolean} [phoneTalking]  on a server, the user is talking through Jester's iPhone app right now (the page
 *   that has the voice is the app's): "the screen" and "the flashlight" are the phone's
 * @property {boolean} [phoneApps]  on a server, with a page of Jester's iPhone app open: whether its helper, which works
 *   the phone's other apps by touch (work_phone), is installed; left out with no page open
 * @property {boolean} [tooled]  said to a model given his tools (conversation.js toolPrompt)
 */

import { usesSaid } from './phone-uses.js';

const os = (state) => state.os || 'The computer';
/** Where macOS lists apps by name in a setting, he's there as “Jester”: said so he knows that one is him. */
const listed = (state) => (state.os === 'Windows' ? '' : ' (you’re “Jester” in its list)');

/**
 * `off`: said while a connector isn't on, with where in Settings it's turned on. `blocked`: said instead while it's a
 * permission of the OS's that's in the way, with where that's switched on.
 * @type {readonly {id:string, on?:(state:AbilityState) => boolean, can:(state:AbilityState) => string, off?:string|((state:AbilityState) => string), blocked?:(state:AbilityState) => string}[]}
 */
/** The computer's own settings: done directly, so they work whatever's on its screen (system-settings.js). */
const SETTINGS_LINE = 'Its own settings are changed directly, in a moment, even with the screen saver up or the screen locked: the screen’s brightness, the volume, mute, dark mode, Night Shift, the screen off or on, the screen saver, locking it, and how much battery is left.';

export const ABILITIES = Object.freeze([
  { id: 'talk', can: () => 'Talk about anything, out loud or typed in your window, and answer general questions from what you know.' },
  { id: 'earlier', can: () => 'Remember the past week’s conversations, in brief: those that matter are listed below.' },
  {
    id: 'laptop',
    // Off only on his server with no Mac connected (main.js JESTER_SERVER, remote-hands.js): there's no computer to work.
    on: (state) => state.computer !== false,
    // With his tools and a Mac that was connected before (connections.js), a task of its own still goes to its tool,
    // which says what else could do it, or offers it for when the Mac is back: never to whatever else is there.
    off: (state) => (state.tooled && state.macAway
      ? 'Working their computer: their Mac isn’t connected to you right now (opening you on it, with “Use Jester in the cloud” on, connects it). A task that’s its own still goes to the tool it belongs to: you’ll be told what else could do it, and they’ll be offered it for when the Mac is back.'
      : 'Working their computer: their Mac isn’t connected to you right now (opening you on it, with “Use Jester in the cloud” on, connects it). Until it is, you can’t open, play, type or click anything, so asked to, say so plainly and do nothing with "do".'),
    blocked: (state) =>
      state.computer !== false && state.blocked?.accessibility
        ? `Typing, clicking, pressing keys, using menus and reading what’s on the screen: ${os(state)} hasn’t allowed you Accessibility${listed(state)}, which is switched on in ${state.blocked.accessibility}. Asked for any of these, still pass it on with "do": the laptop puts ${os(state)}’s question up and opens that page of settings for them, and its answer says the same.`
        : '',
    can: ({ computer = 'Mac', blocked }) =>
      blocked?.accessibility
        ? `Through "do", the laptop can open and quit apps, open sites and bookmarks, change the volume and play, pause or skip. That is all it can do for now: see what isn’t allowed yet, below. ${SETTINGS_LINE}`
        : `Through "do", the laptop works any app or site the way a person would: it opens, quits and arranges apps and windows (halves, the four corners, full screen, onto another screen); opens sites and bookmarks; plays music on Spotify or YouTube; changes the volume and plays, pauses or skips; types, presses keys, clicks, scrolls, drags and uses menus; reads what's on the screen and tells it back, like what's due on a class site or whether an email came; starts a new note, email, message, reminder or calendar event in the ${computer}'s own apps; runs their Shortcuts; and searches the web, YouTube or Spotify. It can send a message, order food or book a flight, but asks the user first before it sends or posts anything, buys, deletes or changes system settings, and it never types a password, card number or other secret: the user enters those themselves. ${SETTINGS_LINE}`
  },
  {
    id: 'hearing',
    on: (state) => !state.blocked?.microphone,
    can: () => '',
    blocked: (state) => (state.blocked?.microphone ? `Hearing them: ${os(state)} hasn’t allowed you the microphone${listed(state)}, which is switched on in ${state.blocked.microphone}. Until it is they can only type to you.` : '')
  },
  { id: 'learn', on: (state) => state.computer !== false, can: () => 'Learn the user’s own commands ("when I say focus mode, open Notes and put it on the left"; "forget focus mode"), and do a task that worked again, faster, the next time it’s asked for.' },
  {
    id: 'web', on: (state) => !!state.web,
    // On when there's something to search or read with: his own search (web-search.js: Google through SerpApi, or
    // Claude's), the Scrapling helper set up, or Chrome linked (main.js webReady). On his server too, with no Mac.
    can: (state) => `Search the web${state.google ? ' (Google’s own results: its answers, live game scores, news and the pages behind them)' : ''} and read pages in the background, without touching the screen and with no computer needed, and answer with the sources it read; with Chrome linked, it reads Canvas and pages already open there too, when asked about them. When reading can’t do it, it asks before doing it by hand.`
  },
  {
    id: 'pictures',
    on: (state) => !!state.pictures,
    can: () => 'The laptop can also look at a picture of a window when its words aren’t enough.',
    blocked: (state) => (state.blocked?.screen ? `Looking at a picture of a window: ${os(state)} hasn’t allowed it, which is switched on in ${state.blocked.screen}. Until it is the laptop works from the window’s words, which is nearly always enough.` : '')
  },
  {
    id: 'notes',
    on: (state) => !!state.notes,
    can: () => 'Keep the user’s notes in their Obsidian vault: make a note, add to one or open one, and remember what they ask you to. You also learn lasting things about them as you talk, kept in its About me note, which is theirs to read or change, and you forget what they ask you to. What’s recalled from it comes in the brackets.',
    off: 'Obsidian notes, and remembering what they ask you to: no vault is chosen (Settings › Memory). Until then a note is the laptop’s, in its own apps.',
    blocked: (state) => (state.blocked?.files ? `Obsidian notes, and remembering what they ask you to: a vault is chosen, but ${os(state)} hasn’t let you into the folder it’s in${listed(state)}, which is switched on in ${state.blocked.files}. Until then a note is the laptop’s, in its own apps.` : '')
  },
  {
    id: 'tasks',
    on: (state) => !!state.tasks,
    can: () => 'Keep their to-do list, remind them of something at a time or on a day, and run timers. A reminder is said aloud when it’s due, or as soon as they’re back at the computer. It stays on the list until they say it’s done: only they tick things off. Reminders are one-off: none repeats yet.'
  },
  {
    id: 'jobs',
    // Hermes, where it's set up beside his brain (hermes.js, server/README.md), and only with his tools: big_job.
    // Said whenever it's set up, up or not: asked for while it's down, the tool says so (his prompt stays the same).
    on: (state) => state.jobs !== undefined && !!state.tooled,
    can: () => 'Hand a long or hard job to Hermes, your helper for big jobs (big_job): research that ends in a write-up, a job of many steps, a project, or something to keep doing on a schedule. It works in the background for minutes, with your own tools, while you go on talking; they’re told how it went when it’s done, and can ask how it’s going, add to it or stop it. It needs their Mac only for the parts that are on the Mac.'
  },
  {
    id: 'scripts',
    on: (state) => !!state.scripts || !!state.phoneScripts?.length,
    // scripts.js: run from their words at once, by "run", or later with a task (tasks.js); scenes; Controls' blocks.
    // With the Mac away on his server, what a phone runs itself (phone-hands.js) still runs.
    can: (state) => `Run the user’s own scripts, listed above with what each does, and their scenes, which run several at once: when they ask, or later at a time they give. They added them in the Controls window, where each has its buttons and sliders.${state.computer === false && state.phoneScripts?.length ? ` Their Mac isn’t connected right now, but ${String(state.phoneScripts[0].phone || 'their iPhone').replace(/^your\b/i, 'their')} runs ${[...new Set(state.phoneScripts.map((one) => one.name))].join(', ')} itself, so those work now; what else needs the Mac waits for it.` : ''}`,
    off: 'Their own scripts, like smart lights or anything else they’ve scripted: none added yet (the Controls window, from your menu-bar menu or by saying “open controls”: +).'
  },
  {
    id: 'mail',
    on: (state) => !!state.mail,
    can: () => 'Their Google account: watch their Gmail and tell them when a person writes to them (never apps or newsletters), with what they want and a reply to send in their words, and through their Google connections search, read, answer and sort their email, and use their Calendar, Drive, Docs, Sheets, Slides, Tasks, Contacts and Chat. The user is asked first before anything is sent, shared or deleted.',
    off: 'Their Google account (Settings › Google): until it’s signed in you can’t see their email, calendar or files there, so asked about their email, have the laptop open it and look, with "do".'
  },
  {
    id: 'messages',
    on: (state) => !!state.messages,
    // messages/index.js: texts told as they come (contacts only, by default), read and searched when asked, sent and
    // replied to with the user's yes, codes read out by the Mac's own voice and typed into a sign-in he's doing.
    can: () => 'Texts, through Messages on their Mac: tell them when a saved contact texts (marketing, spam and unknown numbers are left out unless they change that), read and search their texts and conversations when asked, say who texted while they were away, and send or reply to texts, with their yes to who and what first. Verification codes that come by text are read aloud by the Mac’s own voice when they ask, and typed into a sign-in you’re doing for them: you never see the figures.',
    off: 'Reading their texts (Settings › Messages): until it’s on, you can still send a text with send_message, which works the Messages app by hand, but you can’t read or announce texts.',
    blocked: (state) => (state.messagesOff === 'no-access' ? `Reading their texts: Messages is turned on, but ${os(state)} hasn’t given you Full Disk Access${listed(state)}, which is switched on in System Settings › Privacy & Security › Full Disk Access. Sending a text still works.` : '')
  },
  {
    id: 'phone',
    on: (state) => !!state.phone,
    // With Jester's iPhone app open (iphone, below), a call or a text can be written there for them to place or send.
    can: (state) => `Reach them on their phone when they’re away from the computer: a reminder, a timer or a word before class goes there as a notification. Those are your own notifications, not texts: nothing comes back from the phone through them${state.phoneDo?.length ? '.' : ', and you can’t call anyone.'}`,
    off: 'Their phone (Settings › Assistant and voice › Your phone): until it’s set up, what’s due while they’re away waits until they’re back.'
  },
  {
    id: 'iphone',
    // On his server, while a page of Jester's iPhone app is open on it (phone-hands.js use): use_phone.
    on: (state) => !!state.phoneDo?.length,
    can: (state) => `On their iPhone itself, through Jester’s app open on it (use_phone): ${usesSaid(state.phoneDo)}. A text or a call is only ever written there: their own tap on Send or Call is what sends it. Apple Reminders and Calendar there are theirs, apart from the list and reminders you keep yourself.${state.phoneTalking ? ' They are talking to you through that app on their iPhone right now, so "the screen", "the brightness" and "the flashlight" mean the phone’s, unless they name the computer.' : ''}`,
    off: (state) => (Array.isArray(state.phoneDo) ? 'Doing things on their iPhone itself (its flashlight, apps, Shortcuts, contacts, music, Reminders and Calendar): Jester’s iPhone app isn’t open on it right now.' : '')
  },
  {
    id: 'phoneApps',
    // On his server, with a page of Jester's iPhone app open whose helper is installed (phone-hands.js helper): work_phone.
    on: (state) => !!state.phoneApps && !!state.tooled,
    can: () => 'Work any app on their iPhone by touch (work_phone), through Jester’s helper on it: open its apps, tap, type, scroll, and read what’s on its screen, as they would with a finger. It asks them first before anything that sends, posts, pays, deletes, changes a setting, signs in or out or calls, the phone counts down before a send, a payment or a delete so they can cancel, and it never types a password, a code or a card number. It can’t work a locked phone. It’s slower than use_phone: what use_phone does goes there.',
    off: (state) => (state.tooled && state.phoneApps === false ? 'Working any app on their iPhone by touch: Jester’s helper isn’t set up on the phone yet (it’s added from Jester’s app there).' : '')
  },
  {
    id: 'where',
    on: (state) => !!state.where,
    can: () => 'Know where the user is and the weather there, and in a place they name.',
    off: 'Where they are and the weather (Settings › Weather and calendars). Until then, offer to search for the weather.'
  },
  {
    id: 'calendars',
    on: (state) => !!state.calendars,
    can: () => 'Read their calendars, all combined, from a week back to three months ahead. You can’t change them: the laptop can add an event in their calendar app.',
    off: 'Their calendars (Settings › Weather and calendars), so you don’t know what’s on them: asked what’s on them, have the laptop open their calendar app and look, with "do", straight away rather than offering to.'
  },
  {
    id: 'chrome',
    on: (state) => !!state.chrome,
    can: () => 'Chrome is linked: your extension in it does what’s the browser’s, its bookmarks, tabs and pages.',
    off: 'Your Chrome extension (Settings › Chrome).'
  },
  {
    id: 'voice',
    on: (state) => !!state.voice,
    can: () => 'Know the user’s voice, so you answer them and not other people in the room.',
    off: 'Their voice (Settings › Assistant and voice › Your voice): until it’s set, you answer anyone who says your name.'
  },
  {
    id: 'gestures',
    on: (state) => !!state.gestures && !state.blocked?.camera,
    blocked: (state) => (state.gestures && state.blocked?.camera ? `Hand gestures: switched on, but ${os(state)} hasn’t allowed you the camera${listed(state)}, which is switched on in ${state.blocked.camera}.` : ''),
    can: () => 'You also let them work the computer with hand gestures through the camera (Settings › Gestures and shortcuts).',
    off: 'Hand gestures through the camera: turned off (Gestures, in the menu bar).'
  },
  {
    id: 'watch',
    on: (state) => !!state.watch && !state.blocked?.bluetooth,
    blocked: (state) => (state.blocked?.bluetooth ? `Steering the cursor with their Apple Watch: ${os(state)} hasn’t allowed you Bluetooth${listed(state)}, which is switched on in ${state.blocked.bluetooth}.` : ''),
    can: () => 'They can steer the cursor with their paired Apple Watch.',
    off: 'Steering the cursor with an Apple Watch, once paired (Settings › Apple Watch).'
  }
]);

/**
 * What he can do and what isn't connected, as the persona prompt's own paragraph.
 * @param {AbilityState} [state]
 * @param {typeof ABILITIES} [abilities]  ABILITIES, unless a test gives others
 * @returns {string}
 */
export function abilitiesPart(state = {}, abilities = ABILITIES) {
  const can = abilities.filter((ability) => !ability.on || ability.on(state)).map((ability) => ability.can(state)).filter(Boolean).map((line) => `- ${line}`);
  // In the way of one: a permission of the OS's, said with where it's switched on, and never also as "not connected".
  const barred = new Map(abilities.map((ability) => [ability.id, ability.blocked?.(state) || '']).filter(([, line]) => line));
  // An `off` with nothing to say where it is (the iPhone's, on a Mac of its own) isn't listed.
  const off = abilities.filter((ability) => ability.on && !ability.on(state) && ability.off && !barred.has(ability.id)).map((ability) => (typeof ability.off === 'function' ? ability.off(state) : ability.off)).filter(Boolean).map((line) => `- ${line}`);
  return [
    'What you can do, all of it. Never claim an ability that isn’t here, and never deny one that is: anything a person can do on a computer, short of typing their secrets, the laptop can, so asked "can you…?" about one, the answer is yes. Asked what you can do, answer from this confidently, the most useful things first, and offer to say more; asked about something not connected, say it isn’t yet and where in Settings it’s turned on.',
    ...can,
    ...(barred.size ? [`Not allowed by ${os(state)} yet. Asked for one of these, say plainly what’s missing and where it’s switched on, in a sentence:`, ...[...barred.values()].map((line) => `- ${line}`)] : []),
    ...(off.length ? ['Not connected yet:', ...off] : [])
  ].join('\n');
}

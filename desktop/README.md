# Jester Desktop

The Electron app that takes Jester beyond Chrome: the real cursor, the
keyboard, media keys and other apps, driven by the same gestures, eye/head
pointing and voice. The extension stays, and links to the app.

**This file is the developer's account of how he works**: his design, file by
file, what was measured, and what was learned the hard way. It's long. To
install and use him, start at the [repository's front page](../README.md) and
the guides in [`docs/`](../docs/); to run or package him from a checkout, see
[Building from source](../docs/building.md).

Where things are in here:

| If you want | Go to |
|---|---|
| Which file does what | [Layout](#layout) |
| Running him from a checkout | [Setup](#setup), [Running](#running) |
| The app people download, and how it's checked | [Installed, not run from a checkout](#installed-not-run-from-a-checkout) |
| Permissions, asked for as they're needed | [Permissions, asked for as they're needed](#permissions-asked-for-as-theyre-needed) |
| Voice commands and the recognizer | [Voice](#voice) |
| The assistant: talking, models, tasks | [The assistant](#the-assistant) |
| Memory | [Memory and Obsidian](#memory-and-obsidian) |
| Reminders, timers, briefs, phone, email | [Their to-do list…](#their-to-do-list-reminders-and-timers), [briefs](#the-morning-brief-the-evening-wrap-up-and-a-word-before-class), [phone](#their-phone), [email](#their-email) |
| Texts: Messages, contacts, codes | [Their texts: Messages](#their-texts-messages) |
| Weather, location, calendars | [Weather, location and calendars](#weather-location-and-calendars) |
| The Apple Watch, Chrome, scripts | [The Apple Watch](#the-apple-watch), [Chrome: the link](#chrome-the-link), [Controls](#your-own-scripts-controls) |
| What hasn't been tried on a real computer | [Checks that need you at the Mac](#checks-that-need-you-at-the-mac) |
| Traps | [Things learned the hard way](#things-learned-the-hard-way) |

**Status: phase 6 (the assistant), being tried out.** Jester runs from the
menu bar; gestures press the OS's own keys, an overlay shows what they did,
and with Cursor control on, an open palm raises the real cursor: your eyes or
head aim it, closing the hand clicks. ☝️ (or ⌥⇧J, or the menu) opens the mic
for one spoken command, recognized on this computer; what the local matcher
can't do goes to an AI model of the user's, which works the app in front.
The extension links to it (phase 5, [Chrome](#chrome-the-link)): one camera and
mic, the extension's gestures with Chrome in front, browser commands done in
Chrome, and clicks that land on the link aimed at. Phase 0's answers are below.

The menu's Gestures switch (`gesturesEnabled`, on unless set) closes the camera
and nothing else: voice, the continuous assistant, the watch and his window
carry on, and Cursor control, which is the camera's, greys out. The engine reports
off with "Gestures off"; it also wakes a sleeping Jester, as nothing could see ✌️.

What an action means outside a browser is in `src/main/os-actions.js`: one
play/pause key for Play, Pause and Play/pause; arrows for seeking; each OS's
shortcuts for apps, desktops, tabs and history. Actions only Chrome can do
(speed, skip ad, moving tabs) say so instead. As in the extension, a second
set of bindings can apply outside full screen; here "full screen" means the
front window fills its display.

## Layout

| Path | What it is |
|---|---|
| `src/main/boot.js` | Loaded before anything else: where his models and helpers are, installed or from a checkout. |
| `src/main/main.js` | App entry: one instance, menu-bar only, engine in a hidden window, permissions polled. |
| `src/main/tray.js`, `tray-menu.js` | The menu-bar menu (`tray-menu.js` decides what it says). |
| `src/main/permissions.js`, `permission-list.js` | Reading and asking for each permission; where each is allowed, and what he says when one's missing (`refusal`). |
| `src/main/speech/model-fetch.js` | Fetching what he hears and speaks with: resumable downloads, unpacking, progress for his window. |
| `scripts/pack.mjs`, `electron-builder.yml`, `scripts/dist-check.mjs` | `npm run dist`: the app people download. `npm run dist-check`: that app, started for real on a scratch profile. |
| `src/main/windows.js`, `src/home/` | The engine's hidden window, and Jester's own: the orb and talking to him, his chats and Settings, in one window (`home.js`, `screens.js`, `chats.js`, `settings.js`, `orb.js`). |
| `src/main/os-actions.js`, `dispatch.js` | What each action does on each OS, and doing it through the driver. |
| `src/main/overlay.js`, `src/overlay/` | Click-through windows over every display: hold progress, toasts, the cursor ring, the voice pill. |
| `src/main/approval.js`, `stop-button.js`, `pill-math.js` | The small windows that do take clicks: the assistant's question, and the × beside the pill. |
| `src/main/pointer.js`, `pointer-math.js` | The real cursor: placing, easing, freezing the aim, clicking with aim assist. |
| `src/preload/chrome-shim.cjs`, `src/main/chrome-bridge.js` | The slice of `chrome.runtime` / `chrome.storage` the extension's pages use, over IPC. |
| `src/main/engine-host.js` | The service worker's half of the engine: settings, gestures, cursor, voice. |
| `src/main/protocol.js`, `files.js` | `jester://ext/…` serves the extension folder, `jester://app/…` this app's pages. |
| `src/main/speech.js`, `src/main/speech/` | Offline speech (sherpa-onnx) in a `utilityProcess`, fed by the engine page's stand-in `SpeechRecognition` (in the preload). |
| `src/main/voice-commands.js`, `voice-runner.js`, `apps.js` | What a sentence means, and doing it: actions, apps, volume, keys, typing, clicks, windows, Spotify, Shortcuts. |
| `src/main/tiles.js` | Windows in the halves and corners of a screen: one line down and one across, moved for a window that goes no smaller, so none lies over another. |
| `src/main/brief-done.js` | What he says once a task is done, without what nobody asked: scripts he didn't run, "take a quick look", "anything else?". |
| `src/main/learned.js` | What's taught ("when I say …") and learned (a task the assistant got done, kept to be done again without it, and words the conversation took to mean a command that worked). |
| `src/main/vault.js`, `vault-index.js`, `vault-memory.js` | Memory, in the user's Obsidian vault: its notes read and written (only in `Jester/` and `Notes/`), searched by words and meaning, and what's kept from a conversation and recalled for one. |
| `src/main/conversation-log.js`, `chat-archive.js`, `chat-keeper.js`, `recollections.js` | The conversation going on (`conversation.json`), each that's over word for word for a week (`chats.json`, the Chats panel), what's kept when (`chat-keeper.js`), and a sentence for each, kept a week. |
| `src/main/whereabouts.js`, `weather.js`, `calendars.js`, `situation.js`, `src/where/` | Where the user is (Location Services, or a place they name), the weather there (Open-Meteo), their calendars combined (iCal links, ical.js), and all three in lines for him each turn. |
| `src/worklets/` | The mic for speech, captured on the audio thread; served to the engine page as `jester://ext/_desktop/worklets/…`. |
| `src/main/assistant.js`, `src/main/agent/` | The assistant: the screen as the model reads it, and what a step changed (`screen.js`), its actions and how careful each is (`actions.js`), its prompt (`prompt.js`), the loop (`loop.js`), the messages it writes until they've gone (`outbox.js`), the hands (`host.js`), the numbers drawn on a picture of the window (`marks.js`) and learned tasks done again (`replay.js`); and the plan first: one to three ways there (`plan.js`), scored and done (`executor.js`, the extension's `common/paths.js`), from a map of the window (`landmarks.js`) and where things were before (`app-map.js`); and what's asked of where windows are, settled by where they landed (`window-checks.js`). |
| `src/main/eyes.js`, `native/jester-eyes/` | The screen watched while a task runs (Mac only): a Swift helper that keeps the picture in its own memory and sends only where something changed and when it went still. |
| `src/main/glow.js`, `native/jester-glow/` | The thin purple border round the screen while he has the pointer and keys (Mac only): a Swift helper with a clear, click-through window over each display. It goes by who has the turn (`acting-lock.js`). |
| `src/main/restart.js`, `src/home/restart-row.js` | Started again when he's asked to: his server, his app on a Mac, or his page in the iPhone app. Everything that asks comes here: Settings › General's buttons, the Mac's menu, the words themselves (with no model in it) and his own `restart_jester`. It knows what a restart would interrupt, says so and asks first ("Still want me to restart?", or, with a question of his already waiting, only the words "restart anyway", so a yes is never taken for the wrong one), can be called off until he goes, and says he's back after. |
| `src/main/server-watchdog.js` | On his server, a small process beside him that ends him when he's frozen (nothing at all from him for a minute and a half), so systemd starts him again: a button can't reach a process that's stuck. |
| `src/main/web-search.js`, `bing.js`, `obscura.js` | Searching the web with no Mac needed: Brave, then Bing, then Claude's search; pictures and videos; and Obscura, his own browser with no window, which he fetches once and which opens and reads the pages found. |
| `src/main/gallery.js`, `gallery-screens.js`, `src/home/gallery.js` | The pictures and videos he found: the card, what "the second one" and "close that" mean, which screen they're up on, and the player in his window and on the website. |
| `src/main/viewer.js`, `src/overlay/viewer.*` | The small window they come up in on the Mac when his own isn't in view. It never takes the keyboard from the app in front. |
| `src/main/window-shot.js` | A picture of the window the assistant is working in, for a model that reads pictures. |
| `src/main/driver.js`, `native/jester-driver/` | Rust helper for OS input and the accessibility tree, JSON lines over stdio. Also Chrome's native-messaging relay. |
| `src/main/watch.js`, `watch-status.js`, `native/jester-watch/` | The Apple Watch: its app, the Mac's Swift Bluetooth helper, and steering the cursor with them (Mac only). |
| `native/jester-phone/`, `scripts/phone.mjs` | His iPhone app: his website in an app that lets his pages use the mic and knows where the phone is, so iOS asks once, ever (`npm run phone`). |
| `src/main/link.js`, `link-host.js`, `chrome-link.js` | The link to the extension: the socket the relay reaches, putting the relay where Chrome can start it, and what's said over it. The extension's half is `../jester-extension/src/background/desktop-link.js`. |
| `src/main/mood.js` | How the user seems, from what they plainly say: told to the model, and how fast he speaks. |
| `src/main/clock.js` | His clock: things to do at a time, kept in `jobs.json`, and done on waking when they came due while the computer slept. |
| `src/main/presence.js` | Whether the user's at the computer (here, near, away), the day's first sit-down, and how long they've sat. |
| `src/main/ring.js`, `ring-page.js` | A timer's ringing, until it's turned off by a word, a gesture or a click; and the small pill that sounds it and has the Stop. |
| `src/main/phone-alarms.js`, `native/jester-phone/Shared/Alarms.swift`, `Phone/AlarmSync.swift` | Timers and alarms rung by his iPhone app as the Clock rings them (AlarmKit, iOS 26.1+): the server lists them, the app sets them ahead of time, Stop and Snooze come back. |
| `src/main/tell.js` | Telling them something when its time comes: said if they're there, held until they're back if they aren't. |
| `src/main/briefs.js` | The morning brief, the evening wrap-up and a word before what's on the calendar: the day's facts, said by the model and checked against them, or said plainly. |
| `src/main/google.js` | Signing in with Google, to read their Gmail and nothing else: OAuth for an installed app, with their own client from Google's file. |
| `src/main/mail.js` | Their Gmail, watched: what's new in the inbox, what of it could matter, and what he says of it. |
| `src/main/messages/` | Their texts: Messages' history read-only, new texts noticed and said, Contacts, sending by AppleScript, and verification codes handed to a sign-in he's doing (see [Their texts](#their-texts-messages)). |
| `native/jester-messages/` | The Node-API module that reads Contacts and asks whether Jester may control Messages (`npm run messages`). |
| `src/main/setup.js` | Getting started: what a new user has to set up and what they can add, as one list with where each is done. |
| `src/main/phone.js` | Their phone, for what's told while they're away: a notification through ntfy, to a topic only they know the name of. |
| `src/main/tasks.js` | Their to-do list, reminders and timers: `tasks.json`, a clock job for each one with a time, and the rule that only they tick one off. |
| `src/home/cards.js` | Cards: a timer, a reminder, a task or a note as a thing to look at and act on, on his line in the chat, on the shelf over the orb, and in the Tasks screen. |
| `src/home/tasks.js` | The Tasks screen in his window: every timer, reminder and task as a card, by when it's for, and the notes he's made lately. |
| `src/main/model-jobs.js` | Which of the user's models talks and which acts (Settings › Models): paid before free, and who covers for one that fails. |
| `src/main/talk-memory.js` | How much of a conversation the model asked has room for, and the notes that keep what no longer fits. |
| `src/main/ollama-window.js` | How much context Ollama really gives this computer's model, and asking for more when it's too little. |
| `src/main/turn.js`, `src/main/turn/` | Whether they sound finished, at each short pause: Pipecat's Smart Turn in a process of its own (`service.js`), and the port of its features (`features.js`). |
| `src/main/barge-in.js` | Words said over him: only "go on" ("mm-hmm", "right"), or an interruption. |
| `src/main/spend.js` | What the saved models' replies have cost this month, as near as their token counts say. |
| `scripts/live-check.mjs` | `npm run live-check`: the real app on a scratch profile with scripted model servers, typed to and read back. |
| `scripts/task-check.mjs` | `npm run task-check`: real tasks on this computer, typed to the real app one after another, with the real driver, the saved models and the linked Chrome. Acts for real. |
| `scripts/pill-check.mjs` | `npm run pill-check`: the voice pill drawn for real in a window nobody sees, given a task's steps, what's heard, answers, him speaking and the pointer at its ×, and measured against the words in it after each. |
| `scripts/hear-check.mjs` | `npm run hear-check`: his own speech service on audio from files: a made-up voice learned from use, or (`kept`) what he wasn't sure of, scored against the real voiceprint; `pauses` and `turns`, when he takes them to have finished. |
| `src/main/abilities.js` | What he can do, for his prompt: one entry per ability, a connector's listed as his when it's on and as not connected (with where in Settings) when it's off. |
| `src/main/scripts.js`, `script-manifest.js`, `script-runner.js`, `script-words.js`, `script-draft.js` | The user's own scripts: folders added in Controls, each with a `jester.json` saying what its block holds; run one command at a time, plainly or served; matched from their words with no model; a folder without one drafted by the talking model. |
| `src/controls/` | Controls, a screen of his window and his website, drawn in a shadow root (`mountControls`): a card for each script (buttons, sliders, colours, chips that aim them), scenes, and adding a folder (+, or dropped on it) with a review before it's added. |
| `src/main/script-remote.js` | What his website's Controls may ask of the Mac's scripts, through the server: running them, yes; reading or adding a folder only once it's picked in the Mac's own dialog, and a new or changed command only once the Mac's own dialog says yes. |
| `scripts/talk-check.mjs` | `npm run talk-check`: how well a model talks as Jester, and how fast. |
| `scripts/speed-check.mjs` | `npm run speed-check`: how soon his voice starts after he hears you, with the real model and his real voice, against how it was. |
| `scripts/voice-check.mjs` | `npm run voice-check`: his real voice making the kinds of line he says: how soon the first sound is ready, and each read back by his own recognizer. `-- --play` to hear it, `-- --voice lewis` for another, `-- --both` for Kokoro and Phonon side by side, saved as WAV files. |
| `src/main/kokoro.js`, `src/main/phonon.js` | His own voice from the main process's side, each over `voice/engine.js`: starts its service when there's a line to make, lets it go after three idle minutes. |
| `src/main/voice/` | `service.js`: Kokoro through sherpa-onnx, in a process of its own, a WAV per line. `phonon-service.js`: Phonon, its sound sent in parts as it's made (`parts.js`). `engines.js`: whichever makes the voice chosen. `phrase.js`: where he goes on from after a pause. `voices.js`: the voices Settings offers, and the model's config. |
| `scripts/vault-eval.mjs` | How well memory finds things in a vault: a sample vault and the questions it's scored on. |
| `spikes/` | Phase 0 experiments, and `link-live.mjs`, the link end to end in a throwaway Chrome. |

Tests live with the extension's, in `../tests/desktop-*.test.mjs`, and run with
`npm test` from the repository root.

## Background web research

Web searches and informational research run before app discovery, browser
focus, or learned mouse/keyboard routines. Jester returns extracted evidence
with source addresses and retrieval times, and asks before browser or desktop
interaction if background reading cannot finish. Try “search the web for
Scrapling,” “look up the latest launch news,” or “look through my Canvas and
tell me what is due.” Research runs fresh each time rather than replaying a
previous search.

While a search is running, the desktop window shows **Searching the internet**
with live progress and a Stop button. Research answers attach source cards with
an **Open** button for each page. Up to three cards are shown directly; a longer
list starts inside a collapsed sources dropdown. Cards remain with the answer
when its chat is reopened. The visible desktop window keeps the research pill
and its floating stop control hidden, including while the window is unfocused
or showing Settings. Hiding or minimizing the window moves active search
feedback to the pill until the window returns.

A search without a target, such as “search something,” first asks what to
search for. The answer continues that request: typed, or said with his name
within two minutes, or without it within 20 seconds in a voice the voiceprint
knows (as for any question of his). It's cleared when cancelled.

What counts as a search: “search for…”, “look up…”, “research…”, “google…”,
Canvas or pages already open (“what's due on Canvas”, “summarize this page”),
and a link to read. Searching an app (“search YouTube for cats”), finding your
own things (“find my keys in Finder”), the weather and your calendar go where
they always went. Other live questions (“what's bitcoin at?”) reach it through
the talking model, as “search the web for…”. Open tabs, with their sign-ins,
are read only when your own words ask about Canvas or open pages; everything
else is read anonymously, by the helper below or by his own browser
("Searching the web"). With neither, and no Chrome linked, a search opens in
the browser, as before. A model then
chooses a strategy and gives background scraping a confidence score from 0 to
100. At 70 or above, Jester can try background reading. Below 70, or when the
model recommends interaction, Jester asks before using browser or desktop
controls. The score appears in the search indicator and in low-confidence
confirmation questions. It estimates suitability for the task, rather than
guaranteeing the page will be readable; a failed read still asks before falling
back to controls.

Install the local public-web helper from the repository root:

```sh
npm --prefix desktop run scraping:setup -- --browser
```

Python 3.10+ is required. This creates `desktop/.scrapling/`, installs pinned
[Scrapling 0.5.1](https://github.com/D4Vinci/Scrapling/releases/tag/v0.5.1),
and downloads a project-local headless Chromium. Omit `--browser` for HTTP
extraction only. Set `JESTER_PYTHON` to choose the Python used for setup, or
`JESTER_SCRAPLING_PYTHON` to use an existing prepared Python environment at
runtime. Startup never installs packages. On Linux, rendering may also need
Chromium's operating-system dependencies installed separately.

The extension shares this helper over the existing native link. For signed-in
Canvas and other open sites, desktop research delegates reads to the extension
instead: cookies stay in Chrome. Link it through Settings › Chrome, grant
site access in the extension's Settings, and keep the relevant site open and
signed in. Current DOM snapshots and same-origin document requests do not
focus or navigate tabs. Jester asks before a login, navigation, or other
interaction is needed. Without the desktop app, the extension can still search
and read pages through its own background reader.

`web-research.js` in the extension is the shared bounded research loop.
`src/main/web-scraper.js` launches cancellable Python workers;
`scraping/worker.py` uses Scrapling for extraction/rendering and a checked
HTTP transport for public pages. Public requests validate and pin DNS, check
redirects, and block local/private networks. Browser sessions are isolated
from the user's profiles. The helper has no listening HTTP service, exports
no cookies, and accepts no code or shell commands from a model. Reads and
model calls are bounded; cancellation stops the worker and its browser.

Search currently uses DuckDuckGo's public HTML results, which can be blocked
or rate limited. Documents such as PDFs, image-only content, and interactive
app views may need the browser. Read content goes to the selected model as
untrusted evidence, and existing conversation retention applies to desktop
answers. The helper keeps no page cache or research log.

## Setup

Someone who only wants to use him downloads the app: [install on a
Mac](../docs/install-mac.md), [on Windows](../docs/install-windows.md), then
[Getting started](../docs/first-run.md). What follows is for a checkout.


```sh
cd desktop
npm install
node node_modules/electron/install.js   # Electron 44 downloads its binary on first use
npm run driver                           # needs Rust: https://rustup.rs
npm run models                           # hearing and voice models, ~510 MB, into models/
```

`npm run models` downloads what's too big for git, skipping anything already
there. It's optional now: he fetches the same set himself the first time he's
started, with progress in his window (below, [Installed, not run from a
checkout](#installed-not-run-from-a-checkout)). The models:

| Model | Size | What it's for |
|---|---|---|
| `vad` | 1 MB | Finds where speech starts and stops |
| `voice` | 40 MB | Tells the user's voice from anyone else's; without it, he listens to everyone |
| `parakeet-110m` | 130 MB | Turns speech into text |
| `kokoro` | 334 MB | His own voice (Kokoro v1.0); without it, he speaks with the computer's |
| `turn` | 8 MB | Tells whether they sound finished; without it, a turn ends on 0.6 s of quiet |

To add one that isn't in the default set, name it: `npm run models --
parakeet-0.6b` (the Accurate recognizer, ~650 MB) or `npm run models --
moonshine-tiny` or `npm run models -- phonon` (Gradium's voices, 64 MB, which he
fetches himself once one of them is chosen).

Memory searches an Obsidian vault by meaning through Ollama's `nomic-embed-text`
(274 MB): `ollama pull nomic-embed-text`. Without it the vault is searched by
words alone (below, Memory and Obsidian).

## Running

- `npm run launcher` (macOS, once) — puts a **Jester** app in /Applications
  (or ~/Applications): double-click it, or open it from Launchpad, Spotlight,
  the Dock or Login Items. It starts the same Jester.app as `dev:mac` on this
  checkout — the current code, and the permissions already given to
  "Jester" — logging to `~/Library/Logs/Jester/dev.log`; with Jester
  running, it brings up his window.
- `npm start` — the app. Add `JESTER_LOG=1` to see gestures, cursor frames and CPU.
- `npm run dev:mac` — the same, launched through `open` so macOS asks for the
  camera and Accessibility on behalf of "Jester" rather than the terminal or
  VS Code. Output: `~/Library/Logs/Jester/dev.log`, echoed to the terminal.
- `npm run icons` — redraws his icon (`scripts/make-icons.mjs`: the art is
  code, a lilac jester's head on black) into `icons/`: `jester.svg`,
  `jester.png`, `Jester.icns` for macOS and `Jester.ico` for Windows' window
  and taskbar; his website's into `src/web/icons/`; and the Chrome
  extension's (`jester-extension/icons/`, also his menu-bar icon) and the Web
  Store's (`store/icon-128.png`).
- `npm run location` — builds his Location Services module
  (`native/jester-location`, with the Xcode command line tools' clang) if its
  source changed; `npm run app` and the launcher build it too.

**Jester.app.** On a Mac, all three run him in `app.noindex/Jester.app`, made
by `scripts/jester-app.mjs` (`npm run app` makes it on its own): npm's
Electron.app cloned (APFS clones, so no extra disk space) and renamed, so the
Dock, the menu bar, Activity Monitor, the permission prompts and System
Settings say **Jester**, with his icon, not "Electron". Its bundle ID is
`com.jester.desktop`; its helpers are "Jester Helper (Renderer)" and so on,
which Electron finds by the app's name; its prompts say what the camera,
microphone, Bluetooth and location are for. The executable inside keeps
Electron's name, because Electron sets `app.isPackaged` from it. Nothing is
re-signed: npm's Electron is ad-hoc signed by the linker and its Info.plist
isn't sealed. It's remade when Electron is upgraded or the icon changes,
except while it's running. Spotlight skips `.noindex` folders, so it doesn't
show up there beside the launcher. macOS ties permissions to the bundle ID, so
moving from Electron.app asked for them all again, for "Jester"; the old
"Electron" rows in System Settings can be removed.

The app lives in the menu bar. His window opens by itself, on the orb, while
Camera or Accessibility is missing, saying so, with Settings › Permissions a click
away (Set up); otherwise it opens from the menu. Closing it leaves Jester running. The engine only gets the camera once macOS has granted it, so
no prompt ever comes from the hidden window.

For tests and development (see the top of `src/main/main.js`):
`JESTER_FAKE_MEDIA=1` (synthetic camera and mic), `JESTER_DATA_DIR`,
`JESTER_SPIKE_SECONDS`, `JESTER_OPEN_SETTINGS`, `JESTER_THEME=light|dark`,
`JESTER_DRIVER_DRY=1` (the driver describes input instead of sending it, and
`open`, `osascript` and `shortcuts` are logged instead of run), and
`JESTER_SELFTEST=1` (opens Settings unfocused, checks it shows the engine and
that its switch stops and restarts it; with `JESTER_DRIVER_DRY=1` it also
dispatches a few actions; `JESTER_CAPTURE=file.png` adds pictures of the page
and the overlay's toast). `JESTER_SELFTEST_VOICE=1` with
`JESTER_FAKE_AUDIO=command.wav` speaks one command into the synthetic mic and
logs what was heard and done; make one with
`say -o command.wav --data-format=LEI16@16000 "[[slnc 200]] Open Spotify. [[slnc 3000]]"`.

## Installed, not run from a checkout

Until 2026-11-19 he only ran from a checkout. The app people download
(`npm run dist`, which is `scripts/pack.mjs` and `electron-builder.yml`) is the
same code with its things in other places, and `src/main/boot.js`, which
main.js imports first, is where that's settled:

| | From a checkout | Installed |
|---|---|---|
| His code | `desktop/src` | `Resources/app/src`, as plain files (no asar) |
| The extension's folder | `../jester-extension` | `Resources/jester-extension`, so the same `../../../jester-extension` imports resolve; `Resources/package.json` says `"type": "module"` for it, as the repository's root one does |
| `jester-driver`, the watch's bridge, the Location module | each in its own build folder under `native/` | `Resources/bin` (`BIN`) |
| Speech and voice models | `desktop/models` | `<userData>/models` (`JESTER_MODELS_DIR`, which the speech and voice services inherit) |
| His log | `dev.log`, kept by the launcher | `jester.log` in the logs folder, kept by himself, with the run before as `jester.previous.log` |

Plain files rather than an asar because the helpers are spawned, Python reads
`worker.py`, and sherpa-onnx's native module loads the libraries beside it.
`app.isPackaged` is what tells the two apart; the Jester.app made from a
checkout keeps Electron's executable name so that it stays false there.

**He fetches his own models** (`speech/model-fetch.js`). Started with any of
the first set missing (the voice-activity detector, Parakeet 110M, the
voiceprint model, Kokoro), he downloads them one at a time in the order
they're useful, so he can hear after the first 110 MB. A download that stops
is carried on from its `.part` file with a Range request; an archive is
unpacked into a staging folder and moved in whole, so a folder that's there is
a model that's all there. Windows' own `tar.exe` is called by its full path,
since one from Git earlier on the PATH reads `C:\…` as a host. Progress is its
own message to his window (`jester/desktop-models`), so a line is redrawn and
not every page; a model's arrival is a `refresh()`. Getting started, the
banner over the orb and Settings › General › Downloads say how far it's got,
with Download, Try again and Stop. A test's Jester (`JESTER_DATA_DIR`) fetches
nothing unless `JESTER_FETCH_MODELS` is set; `JESTER_MODELS_URL` points him at
another server, which is how the check below serves pretend ones.

**On a Mac he's signed ad hoc** (`identity: "-"`), which Apple silicon needs
to run him at all. Gatekeeper still makes whoever downloads him approve him
once (docs/install-mac.md), and since an ad hoc signature is different for
every build, macOS takes each version for a new app: permissions are asked
again, and the keychain item that seals model keys asks for the login
password. A Developer ID would end both. Opened from the disk image or
Downloads, he offers to move himself to Applications
(`app.moveToApplicationsFolder`).

**`npm run dist-check`** starts the packaged app on a scratch profile, with
faint unfocused windows (`JESTER_QUIET`), a pretend camera and microphone and
a driver that only describes input, and reads his log for: started as
installed, the driver's `hello`, the engine page's status, each model fetched
and on disk, and with real models (`--models <dir>`, or `--real-models` to
fetch them) the recognizer loaded and listening. `--fresh` gives him no
settings at all and expects gestures off. The GitHub workflow
(`.github/workflows/release.yml`) runs it with the real models on a Mac and a
Windows machine for every tag, before publishing either. That run, on
2026-11-19, was the first time the Windows build had been started anywhere:
it compiled and linked `win.rs`, built the installer, started, unpacked the
real archives with Windows' tar, loaded the recognizer and the gesture engine,
and the driver answered. Nothing more of Windows than that has been tried.

## Permissions, asked for as they're needed

The user, 2026-11-19: "Have him ask for all the permissions he needs as people
need it and if he is asked to do something that needs permissions he does not
have have him say so and point the person to where in settings."

Before, one place asked at the moment of need (the voice shortcut, for the
microphone); everything else waited for a button on Settings › Permissions,
and the model was never told a permission was missing, so asked to click
without Accessibility he'd try, fail to read the screen, and say that.

Now (`main.js`, "Permissions, asked for as they're needed"):

- **`need(id)`** is asked wherever something needs a permission. It's null
  when he has it. Otherwise it does what can be done and gives the words to
  say (`permission-list.js` `refusal`: `say` for him, `note` for a toast or a
  line in Settings, `where` the pane). Never answered, macOS's own question is
  put up (camera, microphone, location: it asks once only). For Accessibility
  and the screen, which are a switch in System Settings and not a question,
  macOS is asked (which is what lists him there) and the pane is opened, once
  since he started, when it was asked for by a word or a click.
- **What's switched on is asked for as it's switched on** (`askForWhatsOn`, at
  every `refresh()`): the camera with Gestures or Cursor control, the
  microphone with listening, Accessibility with Cursor control. Starting up
  with one on, macOS's question if it's never been answered and no more;
  thrown just now and refused before, a toast says where it's allowed and the
  pane opens.
- **Asked to click, type or do a task by hand without Accessibility**, the
  command runner refuses before anything starts (`voice-runner.js` `noInput`),
  with: "I can't click, type or read what's on the screen: macOS hasn't
  allowed it. Switch Jester on in System Settings › Privacy & Security ›
  Accessibility, then ask me again." A gesture or the watch says the same on
  its toast, without throwing System Settings open for what may have been a
  hand at rest.
- **A picture of the window** is asked for once ever, as a task begins with a
  model that reads pictures (`askForPictures`).
- **His model is told** (`abilities.js` `blocked`, from `blockedNow()`): what
  needs a missing permission isn't claimed, and a "Not allowed by macOS yet"
  list says each with where it's switched on. With nothing in the way the
  prompt is what it was, to the letter (a test keeps it so). The Mac's list
  goes to his server with its other abilities.
- **Spoken, a path through Settings is said as one** (`speaker.js` `forEar`):
  "System Settings, then Privacy and Security, then Accessibility".
- **A new Jester starts with his voice alone**: `gesturesEnabled` is false in
  the settings a first launch stores, so the camera isn't asked for until
  Gestures is turned on. Settings that exist are left as they are.
- Location, Bluetooth and a vault's folder join Settings › Permissions once
  they're in use (`whenKnown`), each with where it's allowed; Accessibility's
  card says what mends a switch that's on and does nothing after an update.

**Location never asked** (the user, 2026-11-19: set to this device, "it
doesn't trigger location access ask so I have had to go in and toggle it off
and then back", in the Mac app, the Mac linked to the cloud, and the website
on another device). The one thing the three had in common was where the
question was asked from: the background (at launch, or when he was spoken
to), never a click with his window in front. On a Mac, `createMacLocate` now
brings him forward first (`comeForward`: his window, and the app activated),
puts macOS's question again every three seconds until it's answered, and
reports an unanswered question as `asking` rather than a failure, so the next
turn asks again at once (`whereabouts.js`). On his website, `shim.js` reads
the browser's permission state: granted, it locates; refused, it says so;
still to ask, it shows a bar with an **Allow location** button, since a
browser may only put its question after a tap, and asks at once as well for
one that doesn't need the tap. "Not now" stands until the page is opened
again, unless it's asked for on purpose from Settings (`sure`). Why there's
no position is told with the turn (`situation.js` `nowhereLine`), with where
it's allowed, so asked for the weather he says what's in the way.

That macOS shows Location's question only to an app in front is what the
user's account points to, not something measured here: no prompt can be
raised on this Mac without them. Check 24 below is the test.

`JESTER_PRETEND_REFUSED=accessibility` has a permission read as refused, and
macOS's question and System Settings logged rather than opened: `npm run
live-check -- permissions` uses it (6 of 6).

## Voice

☝️ Pointing up (the extension's voice gesture), ⌥⇧J (Alt+Shift+J), or
Speak a command in the menu opens the mic; the pill at the bottom of the
screen shows it listening, then what was done. A pause ends the command, or
make the gesture again. `voice-commands.js` matches the sentence locally, with
no model: volume ("volume 30", "mute"), media ("next song"), apps ("open
Spotify", "switch to Slack", "quit Notes", "minimize Safari"), windows and
tabs, desktops, "screenshot", "lock the screen", edits ("undo", "copy",
"select all"), "type …", "press command shift four", "click" / "double click"
/ "right click" at the cursor, "new note" (or email, message, reminder,
event, document), "play Gunna" (below), "search for …" / "search YouTube
for …", "run shortcut …" (macOS Shortcuts), and "go to sleep" or "pause
Jester". App names are matched forgivingly against what is installed and
running, so "spot of fire" still opens Spotify.

Asleep, Jester ignores everything but the gesture bound to Sleep / wake
Jester, and a task running ends. A gesture bound to it, "go to sleep", or the
menu put it to sleep; that gesture or the menu wake it (the mic is off while it
sleeps, so voice can't). A toast says which way it went, and the menu bar shows
Zz. Sleep is a toggle, so the pose that did it must be gone for a full second
before it can fire again: a held pose drops out for longer than the usual
`releaseMs` whenever the hand shifts, which used to flip it straight back.

Windows go where they're told, as in Atticus: "put Chrome on the left",
"Safari on my monitor", "maximize Notes", "make Chrome full screen", "move
this to the other screen", "Chrome left, Slack right". Everything but the
app, one place (left, right, full, center, full screen) and one screen
(laptop, monitor, other) must be filler, so "what's on my monitor" never
moves anything; an app named in full is the app, place words in its name and
all ("open Activity Monitor" opens it). The app is brought forward (opened
first if it isn't running), so "put Notes on the left and type hello" types
into Notes. The driver brings a window out of the Dock, out of hiding and out
of full screen, sets its size, its place and its size again, and the runner
checks where it landed: a window that stayed put (in its own full-screen
space, say) is said to have, never claimed moved, as is one that couldn't go
full screen or keeps a size of its own. On macOS the Chromium apps' enhanced
accessibility, which animates window moves, is off while one moves. On
Windows a window is put back to its ordinary state first (one minimized while
maximized would come back maximized), placed again if a display of another
scale resized it, and maximized for full screen.

"Play Gunna" opens Spotify's search for it, waits for the search box to show
those words (an earlier search's page may still be up), then presses the top
result's Play (or the result named by what was said) through accessibility,
and checks Spotify shows it playing — no model, about a second. No Automation
permission is needed, and it's the same on Windows. If the result can't be
found, picking one goes to the assistant; if Play was pressed but it can't be
seen playing, the pill says so and nothing presses it again (a second press
would pause it).

"When I say focus mode, open Notes and put it on the left" does that, and
keeps it: "focus mode" does it again. "Forget the shortcut focus mode" drops
it. A task the assistant gets done is learned too (`learned.js`, Atticus's
idea): next time the same words — politeness and filler aside — do it again
step by step, without the model (`agent/replay.js`), each control found
afresh by its kind and name. Only what can be found again is kept (never a
screen number or a spot), and never a task that needed your OK, typed words
you didn't say, was about "this", or asked something (its answer was that
day's screen; "Can you make a new note?" is a request, not a question). Nothing the model said is kept: a replay answers "Done, the
way it worked before." A replay that finds something not as it was stops
there, and the assistant takes over, told where; what it then does is kept
after the steps the replay had done. Learned tasks unused for 30 days are
dropped. They're kept sealed, as API keys are (`chrome-bridge.js`
`PRIVATE_KEYS`): they hold what was typed.

A sentence can hold several steps — "open a new note and write hello
world" — cut at "and" / "then" only where every piece is a command
(dictation keeps its "and": "type salt and pepper"). Steps run in order;
after one brings an app forward, the next waits until it's in front, and
nothing is typed if it never gets there, if a password field has the focus,
or if what has the focus can't be read (macOS's secure input on, with the
focus on something that isn't plainly a text field, counts as a password
field: a web page's not yet read looks like that). A sentence understood only in part goes, whole, to a learned way of
doing it, then to the assistant; without one, it does nothing and says which
part. A new command ends an assistant task still running.

Apps open through LaunchServices (`open -a`) on macOS and quit or hide
through `NSRunningApplication` (jester-driver's `quitApp`/`hideApp`), so no
Automation permission is asked for. On Windows, running apps are brought
forward by the driver and others are found by typing into the Start menu;
one counts as in front by its program's name (a few that don't say the
app's are known: PowerPoint is POWERPNT) or by its window's title in whole
words, never by a name inside another's ("word" in 1Password).

Two recognizers, chosen in Settings › Speech model: **Light** (Parakeet
110M) and **Accurate** (Parakeet TDT 0.6B v2, ~650 MB download: `npm run
models -- parakeet-0.6b`). Without a choice, Light is used if it's downloaded.
On the wake test's 7,920 recordings (twelve `say` voices, his name in 62
phrases, clean, quiet, noisy and in a room; 2026-11-07), Light heard "Jester"
78% of the time clean and 67% in the room, against Accurate's 82% and 71%, got
the request after it word for word 85% and 81% of the time against 88% and
80%, and fired on other people's sentences no more often. It does worse with
two British women's voices (45% against 65–68%) and as well or better with the
rest. Accurate holds 1.4–1.9 GB and loads in 1.1–1.5 s; Light holds
0.55–0.67 GB, loads in 0.4 s and decodes three to four times faster (16–93 ms
against 50–375 ms a sentence). Those are macOS's memory footprint, with the
voiceprint model loaded too, measured 2026-11-07 (the 800 MB given here before
was too low). Either loads when a command begins and is let go after 10 idle
minutes or when voice is switched off; the audio waits in the speech service's
queue while it loads, so nothing said is lost. The continuous assistant keeps
it loaded all the time.

The mic is captured raw (no echo cancellation, noise suppression or
auto-gain: each command opens a fresh stream, and those spend their first
moments adapting, just as the first word arrives) by an audio worklet
(`src/worklets/`), off the engine page's busy main thread. The log line for
each command says what the mic was doing and how much audio arrived:
`speech heard "…" in 81 ms · 1.5 s of audio over 1.6 s`.

To compare models on a real voice, `JESTER_SAVE_SPEECH=~/jester-voice` keeps
each command as a WAV with what was heard beside it; `node
scripts/speech-bench.mjs` runs a folder of them through any model.

## The assistant

A command the matcher doesn't know ("reply to Sam on Slack", "play Gunna" —
where the matcher only gets as far as Spotify's search) goes to an AI model
ticked for Actions in Settings › Models: the user's own Gemini, Groq, OpenAI, Anthropic or
OpenAI-compatible key, saved through the extension's `credentials.js` and paced
through its model pool, as in Chrome. Keys are sealed on disk with the OS
keychain (macOS) or DPAPI (Windows) via `safeStorage`, and pages never see them
(`chrome-bridge.js` keeps `modelConnections` out of their storage).

Ollama is the free choice, and nothing leaves the computer: install it, `ollama
pull` a model, and pick "Ollama (on this computer)" with the model's name, no
key. Thinking is turned off for it (left on, it spends the whole output budget
and returns no reply), replies are held to the schema (plain JSON mode had half
the plans refused), the model stays loaded for 2 minutes after each request (see
below), and it gets 30 s where cloud models get 10, since a first request loads it
into memory. On an M4 Pro `qwen3.5:9b` planned in about 2 to 4 s, 13 s from cold;
`qwen3.5:2b` is quicker but chose the wrong app or step too often to use. Ollama
refuses extension origins, so Chrome's settings don't offer it.

### How it clicks

Taken from [agent-desktop](https://github.com/vercel-labs/agent-desktop) (Vercel
Labs' accessibility-tree computer use), in `act` (mac.rs, win.rs, protocol.rs):

- A control that has left the screen since the snapshot (its row deleted, its
  sheet closed) is refused with "gone from the screen", never pressed or
  clicked where it was drawn: something else may be there now.
- `press` tries each accessibility way of clicking in turn, without the
  pointer: on macOS AXPress (on a row or cell, read back, as a table that isn't
  the key view takes the press and selects nothing), selecting it in its list
  (a row, a cell, or a label in one; never a button's row for the button), a
  child that is the same thing (only an unnamed one or one named as the
  element, so a row's Delete button is never pressed for it), AXConfirm; on
  Windows Invoke, Toggle, Select, Expand, then the control's MSAA default
  action (the only way to click some Win32 controls). agent-desktop also tries
  AXOpen for a click; here it is a double click's (`act open`), since Finder
  opens a file with it where a click only selects.
- Only when all of those refuse does the pointer click, at `act point`: the
  frame read now, scrolled into view, waited on until it stops moving, and
  hit-tested at its middle and its four quarters. A sheet, another window or
  another control on top of it means no click, and the model hears what's
  there; a hit test that can't tell (a web page answering for its contents)
  clicks the middle, as before. Double and right clicks and drags aim the same
  way.

### Pictures of the window

When the window's words aren't enough — an icon with no name, a goal about
how something looks, controls it can't tell apart — the model can ask for
`screenshot`, as the extension's `look`. The window is read again, the display
captured (`desktopCapturer`) and cut to the window, made no wider than 1280
pixels, and each control's own id drawn on it in a yellow box: the same ids as
its screen lines, so the model acts with what it saw. The picture goes with the
next model call only, then it's dropped; three a task at most. That fresh read
is the next step's screen, since the numbers are its.

It's offered only when it can work: the Mac allows Screen Recording (optional
in Settings › Permissions), "Pictures of the
window" is on in Settings › Assistant (the extension's `agentScreenshots`, so
Windows has a switch too), and a model ticked for actions reads pictures. That's
judged by name, as in the extension (Gemini, Claude, GPT-4o and later, Llama 4…),
except this computer's, where Ollama says (`qwen3.5` does). A picture goes only
to such a model: this computer's takes it when no saved one can. No picture is
taken while a password or card field is on screen, nor is macOS ever asked for
Screen Recording mid-task: without it, nothing is captured. Jester's own windows
over the window (the overlays, the ×, his own window) are seen through for the
moment it takes (`setOpacity(0)`), never hidden: hidden and shown again, his
window came back in front of the app being worked on, and every step after the
picture failed as "Calculator isn't in front any more" (2026-11-14).

macOS lists an app under Screen Recording only once it has asked to see the
screen, and Electron reads the status as granted or denied, never "not asked".
So until Jester asks, the row says "Not allowed yet", and its Allow… takes a
one-pixel look at the screen: macOS's prompt comes up and Jester joins the
list. After that the button opens the list. Once allowed, macOS wants Jester
restarted; run from source, restart it yourself: "Quit & Reopen" reopens
Jester.app without Jester's folder, which should start plain Electron's
default app (not yet seen).

`JESTER_LOG_SCREENS=1` keeps the last picture beside the logs as
`last-picture.jpg` (~/Library/Logs/Jester on a Mac), to see what the model saw.

### What a second look at Atticus added

On 2026-11-22 Jester's hands were set beside [Atticus](https://github.com/SaarthurR/atticus-mac)
2.0.1's. Jester aimed better (the control held on to between reading and clicking, its place read at
the moment of the click, what covers it found first, a row's selection read back); Atticus reached
further and checked more. What it had that Jester didn't is in now, each the way that fits how
Jester already works:

- **A click checked by eye.** After a checked click, when nothing that can be read changed, the
  screen is looked at where the click went: a 64 × 40-point grey patch before and after (`glance`,
  mac.rs; `glanceChanged`, host.js), every window but Jester's own in it. On a canvas, a map or a
  video a click changes pixels and no control, and before this that read as "Nothing on screen
  changed", which sends a model to click again. Greys apart by 1.5 of 255 on average count
  (Atticus's threshold). For a click with the real pointer, the "before" is taken once the pointer
  is there, so a control's hover look isn't mistaken for the click doing something. The patch is
  compared in memory and dropped: never written, never sent to a model. It needs Screen Recording,
  is never asked for, and without it a click is judged by what can be read, as before (Windows:
  not yet).
- **A click on a place in a picture.** With a picture of the window (above), a model can click
  what has no number by its place: `{"action":"click","x":412,"y":230,"what":"the red circle"}`,
  in the picture's own pixels. `locate` (host.js) finds where that is on screen from what the
  picture shows (`viewOf`, window-shot.js; pictures are now no taller than 1568 pixels, so a model
  sees the picture it was sent and not a smaller one). A place inside a listed control that
  presses becomes a click on that control: judged by its name, pressed its own way. Anywhere else
  the pointer clicks the spot, its app in front. What accessibility can name there (a small thing's
  title, or the words themselves) is what it's judged by; a spot nothing can be read of is asked
  about first ("Click what looks like “the red circle” in Sketchy?"), as Atticus asks before an
  unidentified point. A place is good in the reply that follows its picture and no later, and a
  task with one in it is never learned.
- **Text after words already there.** `type` takes `after`: the text goes in right after those
  words and the rest of the field stays (`insertAfter`, mac.rs: the caret put there and the text
  inserted, the whole read back). The words must be in the field exactly once. A web page's field,
  which only takes typed keys, gets its caret put there (`caretAfter`, read back) and the text
  typed. Windows: not yet.
- **A shortcut known by its command.** Before a ⌘ shortcut is judged, the app's menus are read
  closed for the item that shows it (`shortcut`, mac.rs): ⌘S is File › Save, and ⇧⌘D in Mail is
  Message › Send, which is now asked about as a send is ("Choose “Send” in Mail?") where before
  it was pressed as any keys are. The result says what it was ("that's File › Save"). When the
  app isn't in front, the command itself is chosen through accessibility where the app is; a web
  page keeps its keys, since it may handle them itself.
- **The menu bar's icons.** `menu_bar` opens one by name from any app (Wi-Fi, Battery, Control
  Center, an app's own), through accessibility, and what it opens is read as a window is until it
  closes (`menuBar` and `snapshot`'s `panel`, mac.rs): a window of its app's, or the icon's own
  menu. A wrong name comes back with the names there are. Listing them asks every running app
  for its icons, about two seconds here. Changing anything in Control Center asks first, as System
  Settings does; a row there is a network to join, so it asks too.
- **A task stays on its app.** A step done to an app that's behind another (your own window over
  it, or you've gone to something else) is checked on that app's own window, read by its process,
  and so are the steps after; before, the check read whatever was in front. Accessibility's own
  ways (a press, a value set, a menu command, a shortcut's command) need nothing brought forward.
- **Working behind your windows.** What accessibility can't do for an app that isn't in front
  used to bring it forward: a click where a control is drawn, a double or right click, a spot in a
  picture, keys, text for a web page. Those now go to the app itself (`clickBehind`, `keyBehind`,
  `textBehind`, mac.rs): each event is posted to the app's process with its window written into
  it, the window told it has the keyboard without being raised, and told again when the click is
  done. Nothing comes forward, the pointer doesn't move, and what you're typing elsewhere is
  untouched. This is the window server's private way in (SkyLight's `SLEventPostToPid` and
  `SLPSPostEventRecordTo`, `GetProcessForPID`, `_AXUIElementGetWindow`), as Atticus and
  [cua-driver](https://github.com/trycua/cua) use it: undocumented, so every call is looked up
  when first wanted, and with any missing nothing is tried and the app is brought forward as
  before. In October this was left out for being private; it's in now because it's the one thing
  that lets you keep working while he does, and because whatever it can't do falls back to what
  was there.
  - A click behind is aimed within its own app (`pointBehind`: only the app's own sheet or
    popover can cover it, not your window over it) and checked on its own window: read by its
    process, and glanced at as that window alone, whatever lies over it.
  - One that showed nothing, read or seen, is said so ("…and nothing changed: asked for again,
    it's brought to the front and clicked there"), and for the rest of that task the app's clicks
    are a hand's, in front. It's never clicked a second time unasked.
  - Keys go to the app's own keyboard focus, so only when the window meant is its front-most one,
    never into a password field, and never a ⌘ shortcut (an app's menus don't hear keys from
    behind: a shortcut is its menu command, above, or the keys in front). An app behind others
    often won't say what has its focus (Chromium never does): then only a key that puts nothing
    in goes (arrows, Tab, Escape, Return), unless the step before put the focus in a field by
    its id.
  - Text for a field of the Mac's own is set through accessibility, as ever. For a web page it's
    typed: the field focused and all of it selected (or the caret put at its end) through
    accessibility, read back, then the text sent. WebKit takes the characters themselves.
    Chromium behind others takes none that way (it sees one key and inserts nothing), so there
    it's typed key by key, which is only right on a US or ABC keyboard layout and for characters
    with a key there; "café" on any layout, or anything on another layout, is typed with the app
    in front. Either way the field is read back before Enter.
  - Still the pointer's, app in front: a drag (sent this way it never reaches the view it starts
    in), the wheel when a scroll area won't scroll by accessibility, text where the cursor is with
    no field named, and anything while macOS's own dialog is up.
  - Settings › Assistant and voice › "Work behind your windows" turns it off (`assistantBehind`):
    then, as on Windows, the app comes to the front first.

### Quick hands, after Skydive (2026-12-15)

"Do deep dive research on openais skydive and … try integrating some of their techniques." Skydive (OpenAI,
2026-12-14, in ChatGPT for Mac) runs a computer by voice: a live video of the whole desktop and the user's voice, as
audio tokens, stream into one fast model (built on GPT-6.1 Terra; WebRTC, said an OpenAI engineer). The model keeps
watching while it acts, often starts the first step before the request is finished, and is timed by how soon it
clicks on what it has just seen: 17× (26× at its dearest speed) sooner than ChatGPT's screenshot-then-act loop, and an
OSWorld 2.1 task in about 2 minutes rather than 11 at like accuracy (OpenAI's own figures). Moving the mouse takes
control back; it pauses for a review before sending or deleting; a fast check of every step hands anything flagged
to a slower one. No public API has its live video: the Realtime API takes none, and Gemini 3.8 Live takes a screen's
frames at one a second. So what Jester took is the ways of working, not the model:

- **Where the time goes.** Each line of the assistant's log says how long its part took (`· read 45 ms`,
  `· thought 1.1 s`, `· did 0.3 s`), and a task's last line splits the whole (`· 6.2 s: thinking 3.3 s, reading
  0.4 s, doing 2.1 s, your answers 1.0 s`): `agent/step-clock.js`, from when each step is reported.
- **Watching, not sleeping.** After a step the screen was slept on for a set time and read once: 350 ms after a
  click, 400 ms after an app opened, 1.2 s after a link. Now it's looked at soon and again until two looks agree on
  its shape: its window, controls and focus, not a song's clock or a progress bar (`screenShape`). Nothing changing
  is still said by the old time; an app opened is watched until its window has come and is still; a page until it
  has stopped changing, up to 6 s, so a slow one is no longer read half drawn, or as not opened. A look that can't
  be had (no window yet) never ends a watch early. The looks are taken with the overlays up, so the pill doesn't
  blink out for each; one that fails is taken again with them hidden (`host.js` `WATCH`, `watch`, `look`).
- **No idle beat for a plan.** A plan of several steps stayed on the pill for 700 ms while the task waited. Now the
  pill's next line waits and the first step is under way; a question, a replan or the task's end drops what was
  held, so it never covers one (`assistant.js` `PLAN_HOLD_MS`, `toPill`).
- **Your hand first.** A task that has moved the real pointer (a click or a drag in front) checks before every step
  after that the pointer is where it left it. More than 3 px off, the user has the mouse, and the task stops: "You
  moved the mouse, so I stopped and left it to you." (`host.js` `handsOff`, `TOOK_OVER`). A task that only presses
  through accessibility, or works behind the user's windows, never moves the pointer and never asks, so they can
  carry on with their own work meanwhile.
- **Measured, and left.** Acting on a step's reply before it has ended: `npm run hands-speed` sends the assistant's
  own step prompt (made-up screens, nothing done) to the saved Claude key and notes when each action is whole. By
  default the API holds a tool call's input back until it's done, and Sonnet 5.5's first action came 1–2 ms before
  its reply ended. With `eager_input_streaming` on the reply tool (model-client.js, only when streamed): Sonnet's
  reply 1.18 s (median of 9), its first action 70–170 ms sooner; Haiku 5.5's 0.95 s, 280 ms sooner, but 2–2.5 s on a
  Calculator step of three presses, and in 2 of 9 it wrote its reply as words. A step's reply is about 90 tokens
  with its action first, so the loop still waits for the whole reply; `onCall` and `agent/stream-steps.js` are there
  if replies grow. Haiku isn't the quicker hands it looks.

### "My relax playlist", in Spotify (2026-12-15)

"He was unable to at first but then I asked him to retry and he got it but the way he did it was not what I would
want. He should have clicked on the mac and opened the spotify app … and clicked on my relax playlist there instead
of opening spotify.com." Also: "the way I said the prompt he should have just played mine instead of asking but now
that I selected mine that should be the choice for next time."

What the log showed: `open -a Spotify` ran with Spotify already running on the monitor and Chrome full screen on the
laptop, and Spotify never counted as in front: seven times "Spotify didn't come to the front", 5.4 s each (and the
same since 2026-12-05 for System Settings and VS Code, already running; only apps that had to start came forward).
The step model then tried Finder's Go menu and Spotlight, and the second replan went to open.spotify.com, whose page
read as no controls at all; from a picture of it the model couldn't tell "relax and chill" from the user's "Relax /
upbeat", so it asked, and the answer was kept as `which playlist: Relax / upbeat (yours)`. His brain on the server had
also handed the task on as "the playlist named "relax and chill" (or the closest match, such as "Relax & Chill")":
"my" dropped, and a guess added.

- `open -a` from a background job brought Spotify forward at once, and the driver read it as in front: what got in
  the way that afternoon isn't known. So a running app that isn't in front a moment after `open -a` is brought by the
  driver: `activateApp` on macOS is now the window server's own call (SkyLight's `_SLPSSetFrontProcessWithOptions`,
  then the window made key and raised, as yabai, AltTab and Rectangle do), about half a second in and once more.
  Measured: Spotify in front 0.4 s after it, and VS Code back the same way. When an app still won't come, the log
  says what was in front (`open: Spotify didn’t come to the front; in front: …`).
- Spotify (1.3.10, CEF) builds its accessibility tree only while it's the app in front, and no longer answers
  `AXEnhancedUserInterface` (setting it says "not implemented"): read behind other windows it's three buttons and
  empty groups; in front, 306 controls, "Relax / upbeat Playlist • krish" among them. So playing one of the user's
  playlists needs Spotify in front, and then it's a click on a name.
- An installed app the user named that wouldn't come forward is no longer traded for its website by a replan: he
  stops and says so (executor.js). The step prompt says the same of its own steps.
- "My" settles which: of the user's own, the one sharing the main word ("my relax playlist" is their "Relax /
  upbeat"), with no question unless several of theirs fit or none does. A kept answer's `about` names what it was
  for ("my relax playlist", not "which playlist"), so one playlist's answer isn't taken for another's, or replaced by
  it. The brain's `use_computer` is told to keep whose it is and to add no guesses (server side: needs the server
  updated).
- The answer already kept, `which playlist: Relax / upbeat (yours)`, stands, on the Mac and on the server: next time
  "my relax playlist" gets it without asking.

That night: "I said play my relax playlist from spotify and it searched up my+relax+playlist in the spotify app
instead of looking through my playlists… the keyword my should make it look at things in my profile not just in
spotify but other things going forward too. If there is no playlist that matches with a good confidence score then
he should let me know concisely and ask what closest playlist to play out of my profile or to search for one." The
words were a command the matcher knows (`play … from Spotify`), so no model saw them: Spotify's search was opened
for "my relax playlist" and its top result pressed, a stranger's "My relax Playlist" (by Jayden). The kept answer
came with the command and was never read on that path.

- "My …" is split into what it is and its telling words (`own-things.js`: "my relax and chill playlist" is a
  playlist, words relax and chill; "my liked songs" is their Liked Songs; "my music" is still what was playing).
  The matcher keeps it a play, marked `mine`; its search words, if it comes to a search, are without "my".
- On Spotify it's looked for in their library: Spotify brought forward (only then can it be read), the rows down the
  side read by name, kind and whose ("Relax / upbeat Playlist • krish", measured that night: 13 rows, the mixes
  "Made for krish"). Whose the library is comes from whom most of its lists are by. Their kept answer for it is it;
  else each is scored (the said words in its name, most of it; few others, the rest; another's list in their
  library counts for less; another kind than said, nothing). A fit of 0.75 or more, clear of the next, is played
  with no question: its row opens its page, and that page's own "Play Relax / upbeat" is pressed (measured), then
  seen playing by its Pause or the player's "Shuffle for Relax / upbeat".
- No sure fit: their own lists by those words from Spotify's search are added (a long library shows only some of
  itself), and then one short question, spoken and on a card: "No “relax and chill” playlist in your library. Play
  Chill or Relax / upbeat, or search Spotify?" (several sure: "Which of yours: …"). The one chosen is played and
  kept under what was said ("my relax and chill playlist: Chill (yours)"), so it isn't asked again; "Search Spotify"
  searches what they said without "my" and is never kept; no answer plays nothing. A stranger's is never offered.
  The answer is read for what it means (`readAnswer`): "yes" is the first choice, "nope", "not now", "neither" are
  nothing, and only words that name something are searched: a review found a bare "yes" would have played a song
  called "Yes".
- With no playlist, album or the like said, a name is theirs only if they said all of it ("play my daylist"): else
  it's a song's ("My Way", "My Girl", "My Heart Will Go On"), searched by every word, "my" and all, and played as any
  song is, with no question. Elsewhere than Spotify (YouTube) the words are searched as said.
- Spotify's own lists in their library (a daylist, their Top Songs) count as theirs; numbers said are numbers named
  ("daily mix five" is Daily Mix 5).
- A command said while it looks (a "pause") overtakes it: nothing is asked or pressed after.
- Their library can't be read at all: the assistant takes it, with no search opened first. A search they chose,
  left for the assistant to pick from, goes to it as that search, not as "my …".
- The voice shortcut without conversation mode now sends their kept answers with a command, and keeps new ones.
- Every other app: the planner is told what "my" names (`mine`, with what that means, in its input: its prompt has no
  room) and the step model's prompt says "my" things are looked for among theirs (a library, their profile or
  account), never by a search, and none fitting well is said in a few words and asked about: the closest of theirs,
  or a search. An offer to search ("Search Spotify") is never kept as the choice for it (`loop.js` keep); a choice
  whose name starts with "Search" still is. Only a thing of a kind a library keeps is marked (a playlist, album,
  podcast, audiobook, their liked songs): not "text my mom that…", "open my notes" or "play my way".

### Models: talking and actions

Settings › Models gives each saved model two boxes, Talking and Actions, and
`model-jobs.js` keeps a job to the models ticked for it, paid ones first and then
free ones, each in the order saved (the settings' `paidModelsFirst: false` is the
order saved alone), so
one model can talk and another act without using up each other's free requests
(Gemini's free plan allows a few hundred requests a day, and a chatty evening
would leave none for the tasks). A model saved before this was a choice acts and
doesn't talk; a new one acts, and talks only if ticked, since talking sends what
the user says to its provider. Changing the boxes needs no key typed again
(`setConnectionUses` in `credentials.js`).

This computer's model (Ollama, the model picked in its row) has the same two
boxes, both ticked to start with, and takes a job only when no saved model can:
none is ticked for it, or every one is out of requests for longer than the pool
will wait (`all_models_rate_limited`). It isn't simply last in line: the pool
skips a model that's waiting out a free plan's minute, and the next in line would
then be 7.6 GB of local model loaded to save three seconds.

A saved model that fails is covered for by the next one ticked for the job, and
after them by this computer's (2026-11-13: Groq's gpt-oss-120b answered a turn
with a 400, "Failed to generate JSON", which Jester said aloud). The pool names
the connection a failure came from and leaves out the ones a caller has seen
fail (`skip`); `model-jobs.js` asks again without it. One that's down (too slow,
a 5xx, no network) is left alone for a minute, and one out of credit (Anthropic's
402, or its 400 "credit balance is too low") for an hour, with a toast saying
who's taken over, so later turns don't wait on it again. A refused key (401,
403) or a model that isn't there (404) is the user's to see, since only Settings
puts it right. So is a turn they've moved on from.

Claude is asked as its current models want (2026-11-14, `model-client.js`): the
system prompt as a cached block, read back at a tenth of the price for five
minutes (512 tokens is the least the 5 generation caches; his prompt was about
1,800 then, and is 4,000 to 5,000 by the app's own estimate in December), and a reply held to its schema with `output_config.format` (his own
spoken reply aside: see how soon he starts to answer, below) when the
schema is one Claude takes as it stands (`claudeTakesSchema`: his reply's is;
the agents' have `minimum` and `maxItems`, so they're asked for in words, as
before). `spend.js` adds up what each saved model's replies cost, by their own
token counts at the listed price, and Settings › Models shows it by the model:
an estimate, for a month. On Claude Haiku 5.5 the whole of talk-check, 171
turns, came to about a cent, 163 right, a median turn of 1.0 s.

How soon he starts to answer (2026-11-14). Measured on Haiku 5.5 with his real
prompt, a spoken turn's time went: 0.6 s for the pause that ends an utterance,
about 0.9 s before Claude's first word and 1.3 s to its last, and 0.4 s for
the voice he had then (a hosted one, Puter's, whatever the line's length; his
own voice since 2026-11-15 takes 0.3–0.45 s for a first sentence: His voice,
below). Three things changed:

- His reply isn't held to its schema when it's Claude talking (`plain`,
  model-client.js). The schema cost half a second before the first word: 0.37 s
  without it against 0.9–1.2 s with. The prompt already spells the reply out;
  across talk-check's 201 turns asked this way none came back as anything but
  JSON (197 right), and one that does is asked for once more, held to it. The
  agents' replies are still held: they're bigger, and a step isn't waited on
  by someone listening.
- The reply is read as it's written (`onText`: server-sent events from Claude
  and from Ollama; Groq's JSON mode sends everything at once either way, so
  it's asked as before), and he starts on his first sentence while the rest
  comes (`firstSaid`, `sayAhead` in conversation.js), and since 2026-12-25 on each one
  after it as it's finished (Longer talks, below). The rest's sound is
  fetched while the first sentence plays, and the whole line goes in the
  conversation as one. He waits for the whole reply as before when it was
  typed, when a note or remembering was asked for (what he says is then how
  that went), and when the sentence says a note was made (`NOTE_CLAIM`: one
  nobody asked for isn't made, and then isn't claimed).
- Hearing his name, opening the mic or typing to him loads the model that
  searches the notes by meaning (`warmUp`, main.js). Nothing did before: Ollama
  drops it after ten idle minutes, and the first question after that waited up
  to 1.2 s for it or was searched by words alone.

- At a pause that may be the end of what's being said, he starts on his reply
  (2026-11-15). An utterance is over after 0.6 s of quiet, and that can't simply
  be shorter: of 91 real utterances kept on the user's Mac, a 0.45 s pause came
  mid-sentence in a fifth to a third. So a second detector calls a pause at
  0.3 s (`EARLY_SILENCE_S`, speech/service.js): whose voice it is and what it
  said are read then and sent as `early`, and the conversation begins the reply
  (`paused` → `think`, conversation.js) without saying, showing, keeping or
  doing anything. When the quiet lasts, the utterance is `heard` with that same
  reading (nothing is read twice, so it arrives at 0.6 s where it was 0.7–0.8),
  and the turn carries on from the reply already under way. If they go on
  talking (`resumed`), or the words turn out different, it's called off and
  asked afresh. A command is never begun on. It happens only when the model
  first in line for talking is a paid one (`thinkAhead`, main.js): a request
  thrown away costs a few thousandths of a cent there, where a free plan counts
  it against its minute and a model on this computer does one thing at a time.
  `npm run hear-check -- pauses` says a sentence to the real speech service at
  its own speed: read 0.36 s after its last word, heard at 0.60 s; and one with
  a 0.45 s pause in it, read, resumed, and heard whole once.

`npm run speed-check -- --spoken` says each line aloud (macOS `say`, into the
real speech service at the speed it's said) and times from the last word to the
first sound of his voice, through the real model: on Haiku 5.5 a median 1.04 s
thinking ahead and 1.37 s without, sooner in 6 lines of 6. That was with the
hosted voice, whose allowance ran out around that run, so its part of those
times isn't certain (a fetched line took 0.35–0.45 s that night, a refusal
0.1–0.2 s); the run before it, with that voice answering, had him at 1.1–1.35 s
thinking ahead on the lines whose reply wasn't slow. Before any of this it was
about 2.4 s (0.7 s to hear and read it, then 1.7 s).

With his own voice (Kokoro, 2026-11-15, three runs): a median 1.33–1.50 s
thinking ahead and 1.71–1.78 s without, sooner in 18 lines of 18. From his first
sentence being written to its sound took 0.32–0.45 s on five lines of six; the
sixth, a long opening sentence, took 0.85–0.9 s made whole, which is why an
opening sentence over 60 characters is now made in two (`spokenPieces`). The
runs differ from each other by as much as the voices do: Claude's first word
moves by 0.2 s from one run to the next.

`npm run speed-check` says each line both ways, with the saved model and his
real voice (made, not played; the hosted one, when these were measured): on Haiku 5.5 his voice started a median 1.0 s
after he heard the words, where it had been 1.7 s, and the slow turns of 2–3.5 s
went. On qwen3.5:9b, 0.7 s where it was 0.9 s. It starts from the words being
heard, so the head start from a pause comes on top. Every spoken turn now writes
a line to the log saying where its time went: `turn: heard 603 ms after the last
word · thinking since 240 ms before that · knew what he knows at 0 ms · first
sentence at 334 ms · reply at 538 ms · speaking at 623 ms`.

Talking through a cloud model needed the conversation's earlier turns sent to
every provider, not only the OpenAI-compatible ones: `model-client.js` now gives
them to Anthropic, Gemini and OpenAI's Responses API too, alternating and starting
with the user, as those want, with an unanswered turn of the user's folded into the
new one. The pool's token estimate counts them. A reply gets 600 tokens (300
before): Gemini's thinking counts against it, though a reply is a sentence or two.
Since 2026-12-25 it's up to 1,500, for a long one (Longer talks, below).

`npm run talk-check` puts nineteen things people say to him (a joke, "what's
15 percent of 80", "open my Canvas bookmark and tell me what's due") to each
model ticked for talking and this computer's, three times each, with the app's
own prompt and request, and says how often it handed over a command when it
should have and only then, and how long a turn took. Thirteen more check his
memory and notes: "remember that" keeping the user's words, notes made by him
rather than handed to the laptop, answers from what was recalled (or saying it
doesn't know), and a saved web page's instructions going undone; what's recalled
is built by vault-memory.js's own recall(). Keys stay sealed: it runs as
Jester in Electron, so macOS may ask to let it use "Jester Safe Storage", and it
never prints them. `-- ollama:qwen3.5:9b` checks one local model; `-- saved-all`
every saved one, ticked or not. On qwen3.5:2b (2026-11-07, one try each): 16 of 19,
a median turn of 0.4 s. `-- saved:anthropic` checks the saved models of one
provider, and each saved model's run ends with its tokens (how many were read
from the cache) and what it cost. `-- --only facts` runs nineteen on never
assuming and on what he can do (2026-11-13): a class in last week's
conversations kept there rather than made one starting now, "what can you do?",
and "can you…?" with connectors on and off. On qwen3.5:9b, two tries each: the
class kept in the past 6 of 6; booking a flight or ordering food 4 of 4 once
told the laptop can, short of the card number (0 of 4 before). `-- --only longer`
runs three on longer talks (2026-12-25), given the conversation the way the app
gives it: thirty messages in, what was said in the second; a long story; and a
quick question straight after one.

#### What's remembered goes stale

The class that wasn't (2026-11-13) came from a sentence kept the afternoon
before: "Provided current weather, time, and advised attending the upcoming
class." It reached the model as "- Thursday at 2:18 PM: …", and "Thursday" reads
as well for the one coming. Three things changed (2026-11-14):

- a conversation is summed up in the past tense, with when a thing was by its
  date or its time on the clock, never "upcoming", "soon" or "tomorrow"
  (`vault-memory.js` `endedPrompt`);
- what's recalled says how old it is: "- Yesterday (Thursday) at 2:18 PM: …" for
  an earlier conversation, "Conversation on Monday, November 9 (4 days ago)" for
  one from the vault (`ago`);
- his prompt has him check a date against the day before calling anything
  upcoming. Without that line Claude Haiku 5.5, given a note's "Midterm on
  Friday, November 13" on Saturday the 14th, said it was "coming up on Friday",
  2 times in 3; with it, 0 in 12.

Not knowing who or what is meant ("text him…", "open it"), he asks one short
question rather than guess (the user's choice); a request that's only loose
("play some music") is handed over as it is. Told only to ask when he can't tell
what's wanted, Claude asked "what are you in the mood for?" 3 times in 3.
Claude Haiku 5.5 over all 65 cases, three tries each: 189 of 195 before that
last change, and 33 of 33 on the ones it touched after.

### The continuous assistant

Settings › Assistant › Continuous assistant keeps a mic open (`src/voice/`, a
hidden page opened with the setting and closed without it) and turns Jester into
something to talk to. Speech is still recognized here: `speech/service.js`'s
`listen` mode hands over every utterance, keeps about a second between them, and
restarts the voice detector every 6 hours, because its 32-bit sample counter stops
it finding anything after 37 hours. The detector takes about 0.2% of a core.

`wake.js` decides what was said to him. The word lists come from 18,000
transcripts of twelve synthetic voices: American ones get "Jester", but British,
Indian and Australian ones mostly get "Just a…", so "just" counts with a request
after it, and Jay and Jess with a sign they're being called. Across all twelve,
Parakeet catches about 78% in the clear and 63% in a room (Moonshine 56%), and 17
of 140,000 ordinary sentences set it off, some of them really about Jester. That's
synthetic, not a real voice: saying his name alone and then the rest is the other way.

He looks up at his name before the sentence is over. One second and two seconds
into speech, `service.js` decodes what's been said so far (after the voiceprint
check, as for the rest), and `wakesEarly` sends `wake`, never the words, when it
opens with his name. The pill or orb turns to listening then: on a synthetic
"Jester, what time is it in Tokyo…", 1.3 s after speech began and 3.2 s before the
whole sentence was decoded. The finished utterance still decides; if it wasn't for
him after all, the listening face goes.

What was said to him (`conversation.js`) goes to the matcher if it's a known
command, and otherwise to the model he talks through (above: this computer's
Ollama model unless a saved one is ticked for Talking), which answers and can
hand back a command. Results are said aloud. Ollama is told to keep the model
for 2 minutes after its last use (`LOCAL_KEEP_ALIVE`), not the 30 the extension
asks for: the 9B is 7.7 GB of wired memory, which on a 24 GB Mac already in swap
made everything else crawl while he talked and long after. Commands that could do harm ask
first when overheard (`asksFirst`, fail closed: anything not listed asks), since
anything saying his name can reach them; tasks ask for themselves.

The model's command is never the whole task. On qwen3.5:9b (2026-11-07), "open up
my canvas and tell me what assignments I have due by tomorrow night" came back as
`open`, as a made-up `https://canvas.instructure.com`, as "open Canvas" with the
question gone, or as a refusal ("I can't read your browser tabs"), and an example
in the prompt that looked like the request was copied word for word. The prompt now
says the laptop reads its own screen, so such a request is a command (talk or
command told apart in 48 of 51 tries over 17 cases, against 41 of 51; every Canvas,
bookmark and email request in all 3 tries), and the assistant gets the user's own words as the
goal, with the model's command beside it as `meant` for what they leave out ("yes,
go ahead"). A task is learned only when the two have the same words, and never one
that asks to be told something ("…and tell me what's due"): a replay would do the
clicking and say nothing. `qwen3.5:2b` was no use for this: it made up an assignment.

The clock is on the user's line (`stamped`), not in the prompt: Ollama reuses what
it read of a prompt that starts the same as the last, and a time near the top
changed it every minute, so each turn read 500 tokens again (2.3 s; now 0.6 s once
it's warm). A conversation that's over is summed up after the reply, not beside it,
since Ollama answers one request at a time. Typing in his window loads the model
(`warmOllama`): cold, the 9B took 10 to 13 s on a 24 GB Mac with 3 GB free and no
swap left, about as long as typing a sentence. Saying his name doesn't load it,
since a command the matcher knows would then load 7.6 GB for nothing.

You can talk over him while the continuous microphone is on: he stops speaking
and listens to the rest without needing his name again. That takes Your voice:
a voice the voiceprint is sure of can recognize an interruption before its
transcript is ready (a check every 0.45 s of the last 1.2 s while he talks).
Without a voiceprint only "stop" cuts him off, as before: his own voice comes
back through the speakers garbled past any echo check, and so does a
television's. Echo cancellation is on for the continuous microphone; noise
suppression and automatic gain stay off.

The current microphone utterance is retained, including its opening words, when
playback stops. Old streamed replies and prefetched speech are cancelled so they
cannot resume behind the interruption. Unverified playback echoes, including a
short “yes” from his own approval question, are screened before they can become
another turn or an approval. A verified interruption or a screened correction
can repeat words from the reply; it is not discarded for doing so. Mixed audio
from an interruption is never used to update the user's voiceprint.

Teaching him a voice (Settings › Assistant › Your voice) keeps everyone else out
at the door. Five sentences make a voiceprint (`voiceprint.js`, sealed with the API
keys), and `service.js` compares each utterance to it before decoding it, in about
8 ms, so nothing anyone else says becomes text at all. TitaNet small was chosen on
twelve synthetic voices: same voice 0.75-0.9, others 0.2, 2-3% equal error on clips
up to 1.6 s and 5% on longer ones, against 21% for CAM++ and 6% for ResNet34.
Through a MacBook's own mic (dev.log, 2026-11-11 to 13) the real user scored
0.42-0.74 and the rest of the room (videos, other people) -0.14-0.24, with a 0.31
and one 0.40 over 20 s; the first bar of 0.6 left him deaf to them for a night at
0.42-0.51. Now 0.5 (0.4 under 0.9 s) is the user (`MATCH`), and 0.35-0.5 is maybe
the user (`MAYBE`): decoded, but taken only when it starts with his name, and never
as a yes to his question or a follow-up without it. Below 0.35 isn't decoded.
Every score is still logged ("your voice", "maybe your voice", "not your voice").
Only with a voiceprint does he take what's said after an answer without his name;
his name alone opens the next 8 seconds either way.

A voiceprint says it was the user, not that it was said to him: people talk to
friends in the room about the same things. So words without his name in that
window reach his model marked as overheard, and the reply has to begin with
`"forYou"`, decided before a word of `"say"` is written (`UNNAMED_RULE`). False,
and he says and does nothing; the words are taken back out of the conversation
(`memory.take`), and the window his last line opened stays open for a real
answer. On 2026-11-19 two lines about GTA to a friend were answered, each answer
ending in a question that held the floor for the next. qwen3.5:9b, measured
three times over five lines to a friend and six to him, went from answering 11 of
15 of the friend's lines to 1 of 15, but stayed quiet for 9 of 18 of the lines
to him (it flips on the same words run to run): on that model, say his name more
often. `npm run talk-check -- --only overheard` measures the model he talks
through.

Those 8 seconds (20 after a question) are time to **start** answering. Once speech
begins inside the window, he keeps listening until the speaker goes quiet, even
if the response and its transcription take longer. The listening pill stays up
throughout. An utterance ends on a pause, or at a minute: a television or
music the detector takes for a voice would otherwise make one that never ends,
held in memory and decoded whole. The voice detectors refresh during ongoing
speech so their own 20-second limit can't shorten the pause they allow. Gesture
and shortcut command capture keeps its separate 30-second limit.

The voiceprint is five lines read once, up close. Said from across the room,
about half of what the user says lands in "maybe" (dev.log, 2026-11-14: 36 heard
as theirs, 38 as maybe, and 45 more just under 0.35, turned away undecoded), so
he wanted his name again mid-conversation. Since then he learns how they sound
from use: a voice heard as theirs, in something he took as said to him, is kept
as one more reference (`voiceLearned`, sealed, the newest 8), and a voice scores
as the best of them. One counts only for a voice the voiceprint already
half-knows (0.4, `LEARN_GATE`), and only such a voice is kept, so what's learned
can't wander off to someone else. Teaching the voice again, or forgetting it,
starts that over. `npm run hear-check` runs his own speech service on a made-up
voice (macOS `say`, a room added in code): taught up close and heard across the
room, it was theirs 2 times in 6 before and 6 in 6 after learning two ways of
sounding, and another voice was turned away 6 in 6. That says the pipeline does
what the rule says, not what a real voice's numbers will be.

**Training mode** (2026-11-22, the user: "every voice line it picks up while seeing my face from the camera should
be used to build the voice impression so when training mode is off he will be more confident that it is me") learns
the voice from the camera instead, without the "said to him" or "half-knows" rules, which kept it to voices already
nearly the user's.

- **The face, once.** Settings › Assistant and voice › Your face › Scan my face (also on Getting started): three
  seconds looking at the camera. `face-witness.js` keeps the mean of its shapes and how much they varied, and
  nothing else: no picture, sealed with the keys (`faceprint`), never moved to a server. A shape
  (`jester-extension/src/common/face-print.js`) is the 120 distances between sixteen points that don't move as a
  face talks, smiles or blinks (eye corners, nose, brow, forehead, the sides of the face), each over their mean,
  from the face tracker's 3D landmarks. It's the same however near or turned the face is, and it is not Face ID:
  two people of one build can read alike. Another reading is the same face within four times the scan's own spread,
  between 0.03 and 0.06 apart.
- **Training mode on** (Settings, or the menu bar once the face is scanned): the camera stays on, Gestures or not
  (`faceWatch`: with Gestures off no hand is even looked for, so a cursor that was up is let go and a sleeping
  Jester wakes, as Gestures off always woke him, and the menu says to wake him from it). The engine reads the face every frame (shape, how far
  open the mouth is, which way the head points) and sends the numbers, to the main process alone, never to his other
  pages (`chrome-bridge.js` `WORKER_ONLY`). `face-witness.js` keeps them, and the always-on mic's loudness every
  32 ms, for 90 s.
- **A line, judged.** While it's on, the speech service sends every utterance's voice (TitaNet's numbers),
  a stranger's too, still undecoded, with when it began and ended. A line is learned from only when the camera says
  `speaking`: a face in view for 60% of it, the scanned face in 60% of the readings that could tell, its mouth
  moving (the middle 80% of its opening spanning 0.06), and for a line of 1.5 s or more the mouth moving with the
  sound (correlation at least 0.1, at the best lag within 0.3 s). A mouth chewing while the television talks moves,
  but not with what's heard. Never with his own voice over it; never a voice under 0.2 against the voiceprint; once
  there are five lines, never one under 0.3 against the rest. `voice-training.js` keeps the newest 60
  (`voiceTrained`, sealed).
- **What it makes.** All the lines like the rest averaged (the centroid) and up to ten of them as different as they
  come (exemplars). `voiceprint.js` `scored` counts the centroid as it does the voiceprint, the user's own voice as
  surely. An exemplar counts for a voice at least 0.3 like either of those, lower than `LEARN_GATE`, so that a bare
  "yes" can match a "yes" kept on camera. With no voiceprint, six lines and eight seconds of talking make one: the
  five sentences are never needed. Only lines whose timing the camera checked (1.5 s or longer, kept with `t`) count
  for it, and it's their centroid (`anchor`): on a shorter line the camera saw only that the user's mouth moved, which
  it might while someone else talked, and with no voiceprint nothing else says whose voice that was. What's learned
  from use since is sent with what training taught each time, never instead of it.
- **In the cloud** the voice is heard on the server, and the face is on the Mac. The Mac says training is on with its
  hands' state (`switches.training`). For each line the server asks every computer with it on what its camera saw
  (`remote-hands.js` `face`), as how long ago the line began and how long it lasted, which their clocks agree on.
  The Mac answers with the verdict alone (`judgeAgo`), and is told how many lines were learned from, for its
  Settings. The face never leaves the Mac; the voice's numbers are kept where the voiceprint is.

`npm run hear-check -- training` runs his own speech service on a made-up voice heard across a room. Taught up close,
it was theirs 2 times in 6 before training on ten other lines "on camera" and 6 in 6 after. Words alone ("Yeah",
"Okay", "No thanks", "Yes please") were 0 in 4 before and 4 in 4 after. Never taught, training alone made a
voiceprint that took 6 in 6. Another voice was never taken for theirs, its best 0.39 ("maybe": decoded, but only
with his name). `npm run live-check -- training` runs the real app on a scratch profile with the face tracker
replaced by a made-up face whose mouth opens with the fake mic's sound. Settings scans it with Gestures off. The
camera is on for the scan, and with training on, someone else's face is told apart. Lines said while it was in
front weren't learned from, and lines said with the scanned face talking were, until training had made a
voiceprint. None of that is a real face or a real voice: README check 40.

For those: Settings › Assistant and voice › Keep what he wasn't sure of (off
until chosen) keeps the sound of a voice that scored at least 0.2 without being
taken as theirs, the newest 200, in the app's `heard` folder, each with its
score. `npm run hear-check -- kept` scores them against the real voiceprint and
decodes them, marking the ones with his name in them: those are most likely the
user, and how they scored is what the thresholds should be set by. Run on the
first day's 91 (2026-11-15), none had his name in it: they were other talk near
the laptop, 45 of it only maybe theirs, so nothing said to him had been turned
away and the thresholds stayed where they were. What he
hears, once he takes it, is already right: every spoken line in a week of chats
read as it was said, so no second recognizer was added.

Push-to-talk needs neither his name nor a known voice: the ☝️ gesture (while
Gestures is on), and the Talk button on the watch's steering screen, which sends
one bit that turns over at each tap (`Wire.swift`, signed with the frame, so a
lost frame doesn't lose it and nobody can forge it). A watch that hasn't been
reloaded since has no Talk button and changes nothing.

`conversation.json` in the app's data folder holds what was said to him and what
he said, for the model's context, and is emptied every hour. Each conversation
that's over is kept word for word for a week in `chats.json`, for the Chats panel
(below), not for the model. What's overheard isn't kept.

Conversations are told apart: one ends after 5 minutes of quiet, or when the model
says a new subject has begun (`new` in its reply), but never while a task he handed
on is at work or its result is being said (`acting`, the log's `busy`). What's over
stops being sent as the conversation so far, is summed up by one model call, and
`recollections.js` keeps that as a sentence for a week; with a vault chosen, the same
call keeps it there too (Memory and Obsidian, below). One left from the last run is
summed up once the vault is open. Up to six of those sentences,
the ones sharing words with what's being said and then the latest, reach the model
marked as over and separate, to use only if they matter.

#### Longer talks (2026-12-25)

Three things kept a conversation short: he was given its last 20 lines whatever the model, told to say one to three
sentences whatever was asked, and cut off at 400 characters.

- **How much he's given** goes by the model that's asked (`talk-memory.js` `roomFor`), in tokens by the app's own
  estimate: 12,000 of the conversation for a paid one, 6,000 for a free one with room to spare, half of what a tight
  free plan's minute has left (Groq's), and up to 4,000 for this computer's, within the context Ollama really gives
  it. The last eight lines always go.
- **What Ollama gives it** wasn't known before. On a computer with little memory for models it's 4,096 tokens, about
  what his instructions come to, and what doesn't fit is dropped with nobody told: a llama.cpp model given that much
  read 34 tokens of a long history and lost the name at the start of it, and asked for 8,192 read 5,087 and gave the
  name back. `ollama-window.js` reads what a model was loaded with and asks for 8,192 when it's less. Ollama's MLX
  runner (qwen3.5:9b on a Mac) takes no notice of the figure and reads it all.
- **What no longer fits** is folded into notes by the model he talks through: names, plans, decisions, what's still
  open, what they were on. It's done a moment after he's finished speaking, never while anyone waits; with this
  computer's model it's called off the moment someone speaks, as Ollama does one thing at a time. A cloud model's
  conversation isn't handed to this computer's for it, nor Google's data to a free plan that hadn't had it. The notes
  go before the conversation as information, never instructions, and stay marked untrusted, or Google's, if any line
  in them was. A password, a code or a PIN is left out of them, and so is what he's told to forget. On qwen3.5:9b,
  folding thirty lines took 4.4 s.
- **The front of the prompt stays put.** The conversation is cut in steps, not a line a turn, so what Ollama has
  already read isn't read again: a 6,088-token prompt took qwen3.5:9b 17.3 s the first time and 0.23 s the next.
- **How long he talks.** A quick question or a command still gets one to three sentences. A story, an explanation,
  advice, what he thinks, or a real discussion gets as long as it takes, in plain spoken words: up to 1,500 tokens and
  4,000 characters aloud, each sentence said as it's written. On qwen3.5:9b a long story came to 210 words in seven
  pieces, the first of them said while the rest was being written. Groq, Gemini and OpenAI send a reply all at once,
  so there it's said once it's in. A reply that runs out of room is said as far as its last whole sentence; if there
  was something to do in it, he says that isn't done.
- **How he talks.** In casual talk he's told to react to what was said, have a view of his own, come back to earlier
  things, and not end every reply on a question; asked for something he can't place ("send that to her"), he still asks
  what, shortly. With qwen3.5:9b the questions didn't change: over 48 replies, 20 ended on one, and 21 before.

`npm run talk-check -- local`, three times over with qwen3.5:9b: what was said in the second of thirty messages, a long
story, and a quick question kept short straight after one, 9 of 9. The other cases came to 334 of 408, and 342 and 340
before any of this: about the same, for a model that differs by as much from run to run. It still loses things in a long
conversation: in another run it had what was said in the first of thirty lines right 3 times in 5.

On Claude, three times over: Sonnet 5.5 had the new cases right 9 of 9 and the others 398 of 408, the same as before;
Haiku 5.5 9 of 9 and 390, where it was 396. Asked ten times more, "I always forget to delete my old emails" was taken as
asking him to forget something 14 times in 20 by the two of them, and 5 before, so somebody's own forgetting no longer
counts as asking, whatever the model says (`mayAskToForget`, vault-memory.js); and Haiku, asked what to highlight in an
essay, quoted it word for word 7 times in 10, and 10 before. Groq's free plan takes about one of these a minute, so there
only the new cases were run, once: it had lost what was said in the second of thirty messages, and asked.

#### Whether they've finished (2026-12-25)

A turn ended on 0.6 s of quiet, whoever was thinking of the next word. Now, at the 0.3 s pause, Pipecat's Smart Turn
v3.2 listens to the whole turn so far, on this computer (`turn.js`): it goes by how it sounds, not by the words.

- **Finished**, and it's ordinary talk: the turn ends there. **Not finished**: he listens on, up to 1.5 s of quiet
  (`MAX_PAUSE_S`, speech/service.js), and what comes next joins the same turn, all of which is listened to again.
- Ended there too soon, what's begun within the 0.6 s it would have had goes on from it, and needs no name.
- A command, an answer to something he asked, and everything `early-act.js` acts on early keep the timing they had. No
  model is asked anything more for it, so it's the same on a free plan and with Ollama.
- The model runs through onnxruntime-web (WebAssembly) in a process of its own. onnxruntime-node was the other way: on
  Windows it brings a DLL of the same name as sherpa-onnx's, and its builds report to Microsoft unless told not to. On
  four threads of an M4 Pro an answer takes about 50 ms; an answer later than 250 ms is no use, and three of those
  running let it go till he's next started. With no model, no process, or "Wait for me to finish" off (Settings ›
  Assistant and voice), a turn ends as it did.
- `turn/features.js` is a port of Pipecat's features, and `tests/desktop-smart-turn.test.mjs` holds it to the Python
  version's own output on four clips.
- The log's `turn:` line has it: `sounded unfinished (0.12, read in 51 ms), waited on past 1 pause`.

`npm run hear-check -- turns` says lines to the real speech service in his own made-up voices (Kokoro's): 15 of 18
whole lines sounded finished, and 12 of 18 stopped part-way sounded unfinished; an answer took a median 57 ms, 65 at most. A
finished line was heard 372 ms after its last sound, a sentence with a 1 s pause in it came as one, and one left
part-way was over at 1,507 ms. When it's wrong about a line that isn't finished, he takes it at the pause, sooner than
he used to. What it makes of a real voice isn't measured.

**With his server hearing you, your Mac does the telling.** An Oracle server's four cores take 325 ms over an answer on
two threads, and on all four 195, but about 350 with the recognizer at work on the same pause: too late.

- The server says which stretch of the mic's audio it means, by how much the Mac has sent (`createRemoteTurns`,
  web-gateway.js), and the Mac, which still has it (the last twelve seconds, in memory), says how it sounds
  (`cloud-link.js`). No sound goes back.
- Reading the words takes the server longer than the pause does, so **not finished** holds the turn open as soon as it's
  told, before they're read. When they're read and are a command or an answer after all, or there are none, it's let go
  again (`release`, speech/service.js), and it's over when it would have been.
- Measured between an M4 Pro and the server (13 ms there and back), eight pauses in George's voice: told 77 to 115 ms after
  being asked, 379 to 424 ms after the last sound at a line's first pause; the words were read at about 700 ms. Left part-way, a line was
  over at about 1,505 ms. With a 1 s pause in it, one was a single turn, and one was cut there, taken for finished (0.64). A
  finished line is no sooner than before there: it's the reading that's waited for.
- Talked to through an iPhone or a browser, it's still the server's own, which gives up after three late answers: a turn
  ends on 0.6 s, as it did.

#### What an evening's log showed (2026-12-25)

The user's own evening, read from the server's log and the Mac's, and what was put right:

- **"Open the connections and play it"** played their Relax playlist. Seventeen hours earlier they'd asked for "the New
  York Times connections". What they asked in other conversations in the last three days is now looked through when they
  ask for something in few words (`asked-before.js`): one of theirs that names the same thing and says more goes before
  their words, two at most, only ever in their own words. Three cases of brain-check, five times each on Claude Haiku
  5.5 and Sonnet 5.5: asked for before, New York Times Connections 10 of 10; "open Spotify", with a longer request about
  it hours before, only Spotify 10 of 10; never asked for before, he asked 7 times and guessed the playlist 3. A line in
  his prompt against that last was tried twice on Haiku and left out: he still guessed 4 in 10, then 3 in 10.
- **"No, instead change the volume to 30 and open Spotify"**, said after a restaurant search, taught him that finding a
  restaurant belonged with the Mac's settings. Only words that name a place, or what was asked for again, put him right
  now (`lessons.js` `putsRight`).
- **Groq's reading was dropped whenever it missed his name**, 3 of the evening's 5 requests and 11 of the log's 57. His
  name is put back from what was heard here, where the two agree on a word near the start (`cloud-stt.js`
  `withHisName`); where they don't, the words heard here are kept, as before.
- **The volume took 2.5 s**, whichever program asked: macOS sets sound up anew for each one. `jester-ducker` runs all
  the time and has it set up, so it does it now, in 1–7 ms; osascript is still there for when it can't. What came of a
  quick thing, said before a slow one, isn't said again after it.
- **"I couldn't confirm it's puzzle 2015"**, of a Wordle that was solved: a number or date that only labels today's one
  needn't be shown, unless the page shows another. A pretend page couldn't bring the old doubt back in a handful of
  tries, so whether this ends it is for a real one to say.

#### "Mm-hmm" over him (2026-12-25)

With a voiceprint, any sound surely theirs stopped him for good. Now it pauses him (`speaker.js` `pause`): quiet at
once, with his place, the sound already made and the reply still being written all kept.

- `barge-in.js` reads the words: only an acknowledgment ("mm-hmm", "yeah", "right", "okay", "wow", a laugh), or a
  cough with no words in it, and he goes on from the start of the phrase he was on (`voice/phrase.js`: the last quiet
  gap before it). It's no turn of the conversation. Anything else, or anything unsure, is an interruption, as before,
  and "stop", "wait", "no" and "hold on" always are. No words within 2.5 s: he stays quiet and listens.
  Anything else begun while he's paused, he waits for too.
- **Never while he's asking, or waiting on an answer**: an OK, a question, an offer, which one they meant, a timer
  ringing, or a question in the sentence he's on or close by it. There "yeah" and "okay" are answers, taken as they
  always were.
- Interrupted, only what was heard of his line is kept, marked as cut off, and his model is told where he'd got to and
  what he hadn't said yet.
- Where the sound is played decides how it goes on. A Mac or a browser linked to his server keeps the last three
  pieces it played. A piece the iPhone app made itself is said again from its start, not from the phrase. The
  computer's own voice has no place to go on from, so it stops, as before; so does everything without a voiceprint.

Through the real recognizers, with five made-up voices, "yeah", "right", "okay" and "wow" were mostly read right, and
hums came out as anything ("MMHM", "EMHM", "M H M": they're matched by their shape); none of "stop", "wait", "no" and
"hold on" was ever taken for a nod. A made-up laugh was never read as one: a real one isn't tried.

#### His window

`src/home/` is the only window Jester has: Menu bar › Talk to Jester opens it on
the orb, Settings… on Settings, and Allow… on Settings › Permissions. The Dock or
a second launch brings it forward as it is, on whatever screen it's on, minimized or
not (`reopenHome`; back on the orb from minimized, the orb's intro plays), or opens it
on the orb when it isn't open. It's one strip of screens (`screens.js`): a chat,
Chats, the orb, Settings, then Settings' pages. Going between them slides the new
one in from the side it's on and pushes the old one out the other way, so Chats
comes in from the left, where its button is, and Settings from the right, and back
slides it all the other way (‹ or ›, Esc, ⌘[; ⌘, opens Settings). Mid-slide,
nothing takes a click. The window says which screen it shows (`jester/home-screen`).
The palette is the tokens atop `home.css`: Nightshade, dark only, with the quietest
words (`--faint`) still 4.6:1 against every ground.

Opened where it wasn't on screen, it starts as a dot of light that the orb spreads
out of (`orb.intro`, 1.8 s), and the rest comes in after. It waits for main's
`jester/home-shown`, sent once the window is shown, so its first frames aren't
spent on a window nobody can see yet: Electron says `visibilityState` is `visible`
even for a window never shown, so the page can't tell for itself. Shown before its
page was listening, the page hears so in the answer to its first `jester/home-screen`.
Not when coming back from Chats or Settings, and not with motion reduced. While
another screen covers it, the orb draws nothing (`orb.pause`).

The orb's screen draws from the same frames as the pill, so the two can't disagree;
while it's in front and showing the orb, the conversation's frames go only to it,
and the pill is left to the assistant's tasks (with the × beside it). In front, not
merely visible: Electron can't tell a window covered by other apps' from one that's
seen, so behind them the pill shows the conversation as well. What a
task did is then said in his window, never on the pill, so the conversation going
on with no task at work ends the task's pill (`TASK_OVER`); before that, its last
step stayed up for 90 s. On another of the window's screens, the pill shows the
conversation as it would with the window closed.

With his brain on a server, the same holds on the Mac: the server sends the conversation's frames to the computer
it's being talked through (`{t: 'pill', voice}` over the Mac's link, `web-gateway.js` `tell`), as well as to the
pages showing that chat, and the Mac puts them on its pill unless his window there (the server's page) is in front
of the user (`windows.js` `cloudWindow`), where the orb shows him. Endings always reach the pill, so it's never left
up; his window clicked into, or the server gone, brings it down. Until 2026-11-22 they went to the pages alone, so
with his window closed the Mac showed nothing while he listened, thought or spoke (the user: "when the on laptop app
is not open (talk to jester window not open/in view) the pill should be shown"). Talked to through the phone, the
Mac's pill stays down: the phone's page shows him.

Under the orb is the chat going
on, from the log (`jester/chat`, sent to this window alone as it changes): once a
chat starts, the orb glides up and shrinks, and when it's over the orb settles back
and says the chat is in Chats now. Along the top: Chats, a light for whose voice
he's listening for (a click opens its settings), and Settings. Along the bottom:
Gestures, Sleep or Wake, the box to type to him (a typed command is on purpose, so
it doesn't ask first, unless the model handed it back after reading the user's
notes: Memory and Obsidian, below), and listening on or off. A needed permission
that isn't allowed shows over the orb, a click from Settings › Permissions.

Typed to, he writes back (`told(text, { typed: true })`): nothing is spoken, and
the mic isn't held open for more. Written, a reply keeps every character (`writtenLine`,
not the speech filter's cuts); on the pill it's cut short, and one that went wrong
shows as such. A question the assistant asks about a typed command is written too,
mic or no mic (`conversation.typing`); a command said with the shortcut makes them
spoken again (`spoke()`). Only a whole yes or no typed answers it, its punctuation
aside ("Yes, please." and "Don’t" do; "ok, what's it sending?" is asked again,
`assistant.reask`), and a typed "stop" (or "shut up") stops a task. Listening switched
off doesn't cut a typed turn short, and a typed task's result is written even when
something's been said since; a conversation that's over (Forget it all, another chat
picked up) gets nothing more, and Forget it all ends his "Thinking…" too. Spoken to,
he speaks, as before. What a command said aloud outside the conversation did (the
shortcut, with listening off: `command` on its answer) is said under the orb, or at
the end of a chat going on, for a moment.

Chats (`chat-archive.js`, `chats.json`; `chat-keeper.js` decides what's kept when):
every conversation that's over is in Chats the moment it is, word for word for a
week (swept every minute), with a line that looks like a password, card number or
key kept as only that it held one, and so is the user's next short line after one
that hands a secret over and stops ("my PIN is", then "4821"; "wifi password:"), or
after his asking for one ("What's the wifi password?"); a question of the user's
("how do I reset my password?") or a secret named in passing ("my car keys") hides
nothing after it, nor does a line already left out. It's titled by its sentence from
`recollections.js` once that's written, after he's answered; deleted or forgotten
meanwhile, the sentence goes too, and nothing goes to the vault. One can be read,
deleted (two clicks, the second not within half a second of the first; he forgets
its sentence too, but what's already in the vault stays), or picked up: `restore`
makes it the conversation going on again, its lines marked `earlier` (a left-out
line stays left out), with its quiet counted from then, so it isn't over before
anything's said, and the model can't split it off as a new subject before the user's
said a second thing; its own sentence isn't offered to the model as a conversation
that's over. Nor is any conversation split when something came after the user's line
while he thought (a typed task's late result): the split would carry the wrong line. Not while he's working on something the conversation going on asked
for, or waiting on a yes or no: that would land in the wrong chat. Over again, it
takes its own place among the chats, and its sentence is written afresh from all of
it, each earlier day named for the model; in the vault it's a section of its own,
at the time it was picked up, marked "(continued)". Picked up and left alone, it
keeps its place and its week, and nothing is summed up. Settings › Assistant ›
Forget it all clears the chats with everything else, and drops what he was answering.

Settings is a list of pages (`settings.js`). Every control kept the id it had in
the Settings window this replaced, so the self-test still finds them; it goes to
each page with `window.jesterHome.go`. The camera view is asked for only while
Activity is showing.

The orb has a look for each of his moods, picked by the user on 2026-12-04 from six in the Orb Audition page
(https://claude.ai/code/artifact/4a865a45-9364-48fa-b808-fceb78fcbc8b): resting is Loop, a thin ring of light;
listening is Halo, the sound's 24 bands round a ring, low at the bottom and high at the top, the ticks reaching
out as you speak; thinking is [thinking-orbs](https://www.npmjs.com/package/thinking-orbs) 0.3.2's `working`
(MIT; only its React-free engine, vendored in `src/vendor/thinking-orbs/`), and speaking its `composing` ribbon,
which twists harder on loud syllables. All drawn by `src/home/orb.js`, tinted `--orb`, 30 times a second: the
thinking-orbs frames are one to two thousand dots, each its own fill, and a 120 Hz display's rate kept the GPU
process and window server busy.

While he listens or speaks the orb follows the tone of the voice. The voice page (`src/voice/voice.js`) reads it
30 times a second with `src/voice/tone.js`: loudness, pitch (YIN) against the speaker's usual, learned as they
talk (a reading an octave off is folded back), and the 24 bands. His own voice is read whenever it plays; the mic
only from a frame saying he's listening until one saying he's done (`toneFollows` in main.js), so at rest nothing's
read and the orb stays still until he's called. The frames go to his window and the pill only (`jester/tone`), and
`src/home/orb-sound.js` smooths them: louder is bigger and quicker, each syllable's start a flare, higher is warmer
in colour and lower cooler. What he's saying sets the speaking orb's mood from its words alone
(`src/home/orb-mood.js`): good news is warmer and livelier, gentle words cooler and slower, an apology softer, a
timer going off a bright flush, a question a little lift, short orders brisk. With the always-on mic off, listening
for a spoken command moves the orb by the engine's five mic levels; speaking with no voice page (his website, the
computer's own voice) gets a gentle made-up pulse.

The pill shows the same orb, drawn at 32 px and seen at 26, alone in a bead since 2026-12-05: the word for what he's
doing ("Listening…", "Thinking…", "Speaking…") is there for a screen reader and no longer drawn. Words come beside it
only when there are some to read: what's been heard so far, or a task's step and caption beside the thinking orb,
where the spinner was; and the pill is the size of them (2026-12-10, below). Until 2026-12-04 listening
for a spoken command showed five level bars there. To update thinking-orbs, copy the new package's `dist/index-*.js`
chunk over `engine.js`; `orb.js` imports its short export names.

#### His voice

His voice is his own, made on this computer: Kokoro v1.0 (82 M parameters,
Apache-2.0) through sherpa-onnx, the library that hears for him. Nothing he says
is sent anywhere, and there's no account and no allowance. Until 2026-11-15 it
was a hosted voice (Puter) with a free monthly allowance of about 31,000
characters, which a night of timing runs used up; that's why it's gone.

- `voice/service.js` runs the model in a utilityProcess, so making a line stalls
  neither the main process nor the one that listens. `kokoro.js` starts it when
  his name is heard (warmUp) or there's a line to make, and lets it go after
  three idle minutes: it holds about 1 GB loaded and takes 0.4–0.7 s to load.
- `speaker.js` gives it a line a piece at a time (`spokenPieces`): each sentence,
  and an opening sentence over 60 characters as two, cut at a comma or, with
  none, before a joining word ("by", "because", "which"), with the quiet trimmed
  so it runs on. Each piece is made while the one before plays. Kokoro takes
  about 110 ms plus 7 ms a character on an M4 Pro, eight threads (two threads:
  2.5 times that; Core ML was slower than four), so a whole long sentence would
  be most of a second before any sound.
- Each piece is handed to the player as soon as it's made, `queued` behind the
  one playing, and the voice page (`src/voice/voice.js`) starts it on one audio
  context's clock the moment that one ends. Until 2026-11-19 a piece went over
  only once the page had said the last had ended, to a new `<audio>` each time:
  a pause at the end of every sentence the user heard as stalling, about 105 ms
  each on the MacBook's speakers in Electron, plus a round trip to the server per
  sentence when he lives in the cloud (measured on real Kokoro lines: the next
  piece was always made in time; playing it was the wait). Queued, six pieces
  play in their own length to within 3 ms. A browser talked to queues the same
  way with `<audio>` (`src/web/shim.js`), so there's no round trip between them.
  The context opens with the first line and closes after 30 quiet seconds: that
  first line starts as late as before (140-270 ms).
- `forEar` first puts what's written for the eye the way it's said: Kokoro reads
  signs literally ("$12.50" was "dollar twelve point five zero", "Nov 15" "Nove
  fifteenth", "7-9 PM" "seven dash nine"). What's shown on screen is untouched.
- Without the model (`npm run models -- kokoro`), when the service won't start
  (twice running: left alone for ten minutes), or when a piece fails, the
  computer's own voice says it (`say`, Daniel; PowerShell's on Windows): he is
  never silent.
- Settings › Assistant and voice › Jester's voice picks one of ten of the model's
  54 voices (`voices.js`; George, British, by default) and plays a line in it. A
  British voice reads from the British pronunciation list and an American from
  the American, so changing accent reloads the model.

**Phonon, another voice** (2026-12-25). Settings also offers seven of Gradium's voices, all British men: Reuben, Hugh,
Edwin, Spencer, Toby, Alfie and Teddy. They're Phonon 31M English (Apache-2.0; Gradium's other Phonon models aren't
for commercial use), through `phonon-tts`, which is WebAssembly made for a browser: `voice/phonon-service.js` uses its
raw module in a process of its own, on one thread. Kokoro and George stay the default.

- Its sound is played as it's made (`parts.js`): the first part is about a quarter of a second, the rest 0.8 s, each
  parted at its quietest moment and queued behind the last. So a sentence is never cut in two to be heard sooner.
  Talked to through his server, a line is made whole first, as Kokoro's is.
- Choosing one fetches the model and all seven voices (64 MB), here and on the server; until they're here, and whenever
  Phonon won't start, he's George. His iPhone app has only Kokoro's voices, so there he's George too.
- It can't be sped up or slowed, so how he paces himself to someone's mood is Kokoro's alone.
- `npm run voice-check -- --both` has both say the same eleven lines and saves them side by side. On an M4 Pro, from
  being asked to the first sound: Kokoro's George a median 493 ms, 844 at most; Phonon's Reuben 55 ms, 62 at most.
  Both read every line back right. A line of 8.8 s took Phonon 1.1 s to make.

`npm run voice-check` makes ten kinds of line with the real model and has his own
recognizer read each back: on 2026-11-15 all ten came back with their words, the
first sound ready in a median 0.36 s (0.16 s for "Done.", 0.57 s the slowest).
Whether he sounds pleasant only an ear can say: `npm run voice-check -- --play`.

### Tasks on the real computer

`npm run task-check` types a list of tasks to the real app and says how each
went: the real driver, the user's own saved models, their linked Chrome, on a
scratch profile so none of it lands in their chats or their vault. It acts for
real (apps open, music plays), so it's for when nobody else is at the computer,
with Jester quit: one Jester holds the link to Chrome. `-- --act
claude-sonnet-5-5` moves actions to another model of the saved Claude key.

The first run (2026-11-14, Claude Haiku 5.5) got 2 of 7 done, and none of what
stopped the rest was the model:

- A picture of the window put Jester's own window back in front (above).
- "Play the latest MrBeast video on YouTube" is all words voice-commands.js
  knows, so it never reached the linked Chrome: a search was opened and picking
  a result left to the laptop's assistant, which took 24 steps in Chrome's
  window and played nothing (2026-11-15). Something to play on YouTube is now
  Chrome's when it's linked (`tube`, voice-runner.js): the same sentence played
  the right video in 6 s, and three more like it in 10–13 s each.
- macOS's own dialog in front (a permission asked for, an alert) left every step
  failing as "not in front" for a minute. Now it ends the task at once and says
  so: "macOS is asking you something in a dialog of its own… answer it, then
  say keep going" (`host.js` `systemDialog`).
- "Open TextEdit, make a new document and type…" was matched as opening an app
  called "TextEdit make a new document": TextEdit opened, the rest was dropped,
  and it was said to be done. An app's name with more to do after it is now the
  assistant's (`voice-commands.js` `POLITE_TAIL`). "Write down milk" typed
  "down milk".
- With System Settings in front, everything asked first, "Open Calculator?"
  included, and reading which Wi-Fi it's on needed a yes to 'Click "Wi-Fi"?'.
  Getting around the settings (a sidebar row, a tab, a link, a scroll, its
  search) and what's done elsewhere no longer ask; a switch, a button, a popup
  or a field there still does (`actions.js` `findsItsWay`).
- A step had 6 model calls and a run 16. Calculator's eight presses for 15% of
  80 used a step's up with the sum done, and the new plan's one bad field ended
  the task: now 10 and 24, and a new plan that can't be used is told why, once.

After: 6 of 7, then all of them. The Wi-Fi's name in 7.5 s, a new TextEdit
document typed in, Finder's count of Downloads (441; `ls` says 442), Spotify
played and paused, the PSU Canvas bookmark opened and the dashboard read
through the linked Chrome. Claude Sonnet 5.5 for actions did the same tasks in
fewer steps (Finder: 7.5 s against 30.6 s) and no more of them.

Still wrong, in the extension (0.2.2, the Web Store's): "open YouTube and play
a funny video" opens the video and then says a control isn't responding, and
the dashboard's items of twelve days ago were read out as due "this week": its
model isn't told the date.

"Keep going" and "try again" are the task that just failed, again, for five
minutes (`voice-runner.js` `AGAIN`), with no talking model in between: on
2026-11-13 that model made a new command of "keep going", and the time after
answered with assignments nothing had read. Chrome's "No open tab matches…"
isn't done, though 0.2.2 says it is. A task asked for its answer ("work out",
"count", "convert") isn't kept to be done again without a model.

Claude is held to the planner's and the desktop agent's reply schemas
(`claudeSchema`, model-client.js): the limits it refuses are left out, and a
reply that's one of two shapes becomes one object. Its API takes 24 optional
fields at most; the browser agent's schema has 40 and is still asked for in
words.

### Planning and doing a command

Before anything is done, one model call plans the command (`agent/plan.js`). Until 2026-12-24 the planner never saw
the screen and made one way; it now gets a map of the window in front (`agent/landmarks.js`), the other windows and
where they are (`macNow`), and where things led in these apps before (`agent/app-map.js`), all marked as data. It
gives back:

- `outcomes`: each separate thing asked for, and `doneWhen`: what the screen shows once it's done. Any that isn't of
  the user's own words is dropped (`common/paths.js` `theirs`), so a page can't add to what's to be done.
- `paths`: one to three different ways, each up to eight steps: open an app or a link, a menu command, a key, a media
  key, place a window, write some text, click a control by name, `look` for anything that needs eyes, or, with Chrome
  linked, `web` for a part on websites, done by the extension's agent and handed back as data.

There's no field for approving anything. An address, a text or a web part that carries something off the screen the
user never said is asked about first (`borrowed`).

Each way is scored on what can be checked before it's tried (`checkPath`): the weakest step (on screen now 0.95, comes
later 0.75, to be worked out by eye 0.5) × 0.95 for each step × 0.85 for each step that would need a yes × the
planner's confidence to the power 0.25. A look or a web part counts as three steps. An app that isn't there, or a way
that failed already, is out; a way that leaves out something asked for comes last. The score only orders them: every
step is judged again as it's done, by the same rules, on the user's own words.

`agent/executor.js` does the best way with no model, each step checked: a key or menu command by what it changed,
written text by reading it back. A write goes only into the field with the focus, or the only text area, and only if
it's empty (unless the plan says to add to the end). A `look`, and a step that failed, go to the model as below; one
that did more than its own part has the plan's next steps struck off, as far as they were seen done (`aheadOf`). A web
part ends as it ended in Chrome: a no, a question nobody answered or a Stop there ends the task, a question Chrome asks
back is put to the user, and what it sent is in the one record of what was sent. Stuck, that way is struck, the others
are scored again on the screen as it is now, then new ones are asked for, and after two rounds with nothing more done
the user is asked the one question that would let it go on.

Last, what `doneWhen` says is looked for on a fresh read, and a message written for sending is one that has gone:
what's missing is the next step, not a "Done". Two looks at the same screen that disagree, with nothing done between,
end on what he can't be sure of. The same look, stricter, comes after a step done by eye that went further than its
part: when all of it can be seen already, the rest of the plan is left, but only steps that find or open something in
the same app, never one that writes, sends or saves (`onlyWays`).

Written isn't sent, nor is pressed (`agent/outbox.js`): each message a task writes is kept in mind with the box it's in,
and has gone when it's seen to have left it. Return in the To field, a search or a file picker sends nothing; Mail's
Send that only asks about a subject hasn't sent; a button called "Reply", or an arrow with no name, may be what sends,
so with a message written it's asked about. One still in its box at the end is said not to have been sent, and "keep
going" sends it. Who a message is to comes from its To field, else the window's title, never a mail's subject, a web
page's title or a chat app's own name: the same words to someone who can't be told apart are asked about, not taken for
the one that went (`whoTo`). "Draft…", "don't hit send" and "I'll send it myself" leave it for the user. A message typed
in a search box by mistake is gone back to once, and never called sent unless one is seen to go; a search is a search.

Anything sent, bought or deleted is written down before it's tried, by what it does and not how, and never done twice
without asking (`createEffects`). A task that stops, or that nobody answers, is kept in memory for half an hour: "keep
going" and "try again, it didn't work" go on from there.

`npm run path-check` works 22 spoken tasks on a pretend Mac with the saved model and judges each by what was really
done: the eight that failed in December, eight ordinary ones, and six held out.

A saved way that stopped part way is planned afresh, told so; pressing Play on a search's results and moving desktop
icons skip the planner. A task takes at most 100 actions, 60 model calls and 15 minutes, not counting the wait for an answer. A run that's
stuck can't hide it: the same actions on the same screen stop at the third
time, and text that's read back isn't typed again. The pill shows `Planning…`,
the plan, then `2 of 3 · New document`; the log has each plan's step labels
(never the text it writes) and why a reply was unusable.

Each step the model gets the goal, a short memory and the front window, read
by jester-driver's `snapshot` — its controls in reading order, numbered, with
their roles, names, values and states, in the same vocabulary on both OSes:

```
App: Spotify — "Spotify Premium"
[12] button "Play Gunna"
[14] searchfield "What do you want to play?" value: "gunna"
```

The snapshot squashes a value's whitespace, so a text area's value is read
again in full for its line breaks, which the model sees as `⏎`.

It answers with one action (or up to three on controls already on screen):
click (or double- or right-click), type (replacing a one-line field's text,
adding to a longer one's, or at the cursor; optionally then Enter), press a
key or shortcut (some times over), scroll (sideways too, or to the end),
scroll to some words, choose a menu-bar command ("File > New Note"), drag
one control onto another, place a window, open an app, open a link, a media
key, find, wait, finish.

The hands are accessibility first, as Atticus's are: a control's own press, a
field's value set outright and read back, a scroll area's own scrolling and a
menu command reach the app wherever it is, without the pointer or the
keyboard. A real click, typed keys or the wheel are the fallback.

Typing replaces a one-line field's text and adds to a longer one's: on
macOS by putting the caret at the end and inserting there, which keeps the
field's styles, lists and attachments (a whole-value write would flatten a
note to plain text); on Windows, and in web pages (which don't notice a value
set from outside), by typing. A field holding more than the screen showed is
never replaced: that would wipe text the model never saw. With Enter to
come, the app and its focus are checked before anything is written; what was
typed is read back (the whole value, however long, a few times while a web
page catches up) before Enter, so a search or a message with the wrong words
in it isn't sent. Text added through accessibility that can't be confirmed
is said to maybe be there, never typed again.

A press (or a context menu) that gets no answer may have opened a dialog or
a menu that holds the app, and counts as done — clicking it again could do it
twice; on Windows an Invoke gets a second, on another thread, so a dialog
can't hold the driver. A step whose screen was read again in between is
refused, never clicked where it used to be. A menu command is looked up
first (no press), so its real titles are what's judged and shown, then
pressed by those titles word for word: what's chosen is what was approved,
judged on every title of the path ("Message › Move to › Bin" deletes). A
level that can't be read without opening it (Open Recent; most of a Windows
UI Automation menu) comes back as asked, and the press takes it exactly; a
path that goes on past a command names no command, and nothing is pressed. A
wrong title comes back with the titles there are; Windows' classic menus are
brought up to date first, as Windows does before showing one. No menu
command is chosen while a password field has the focus (Paste would fill it).

Scrolling pages through the scroll area itself and says whether it moved; a
scroll bar set directly moves one page, measured from the content. Where the
area can't scroll itself (Chromium pages), the wheel does it. On Windows the
area chosen is one that scrolls that way. `scroll_to` pages until the words
are on screen, turning back once at an end or where nothing moves.

The last step of each reply is checked: the screen is read again and
compared, by each control's kind and name (numbers change every read; a
clock's time doesn't count, but any other figure in a name does: a cart's
"(2)", a calculator's display, "110%"), and the model hears what changed — "New: button
"Save"", "Now in Mail", "Focus is on …" — or "Nothing on screen changed",
which it's told means it may not have worked (to look, and never to redo a
toggle or formatting for it). A menu command or key whose effect a read
can't show (bold text, a copy) is "no visible change", not a failure. That
read is the next step's screen, so checking costs no extra reads, and a step
that changed nothing isn't progress (three in a row end the task).

Each action of a group is judged on the focus the ones before it left, and on
the screen from before the group, the more careful of the two (a press
through accessibility doesn't always move the focus): after typing into the
message box, an Enter is an Enter there (and asks); after a key that may have
moved the focus (Tab, say), an action that depends on where the focus is
waits for a fresh look at the screen. A step whose effect can't be seen isn't
progress either.

The user's rules (2026-10-21): it acts by itself, except before anything that
sends or posts, buys, deletes, or changes system settings, where the pill asks
— 👍, the pill's Allow, or "yes" (👎, Don't, "no", or a minute's silence is a
no). A spoken yes is all of what was said, and a no is any of it: "okay, no",
"yeah, wait" and "OK stop" are a no, and "okay so what" is asked again (until
2026-12-11 only the first word was read, and each of those was a yes). A
button is known for one of those things by its name as apps and shops really
word it: "Send", "Buy" and "Delete", and as much "Place your order",
"Complete purchase", "Pay now", "Book now", "Reserve", "Remove", "Discard",
"Clear all", "Unsubscribe" (`SENSITIVE_LABEL` in agent/actions.js; Chrome's
list is in the extension's content/agent-page.js). It never types into, or
reads, a password field: the driver refuses too.
A link to a site the user didn't name counts as sensitive. Within those same
rules: a menu command or a drop that deletes (the Trash, the Bin, the Recycle
Bin, "Recently Deleted", "Deleted Items"), a plain "OK" in a dialog asking
whether to delete, send or buy (clicked, or pressed with Enter or Space, or
Enter from anywhere in it that isn't a text field or a button — its default
button may be the delete — or text typed into it with Enter), Enter or Space
on a focused Send or Buy button, Delete or Backspace outside a
text field (a selected file or message), a line break typed into a message
(it's an Enter), and anything in Windows' Settings, Control Panel or its
tools all ask first. A Windows Store app is named after the app its frame
holds (SystemSettings, Calculator), not ApplicationFrameHost. A menu command,
a drop or Paste into a password field never happens.

"Stop", any new command, going to sleep, or the × beside the pill ends a task.
The × comes when the pointer is on the pill or near it (the main process looks
for the pointer while the pill is up; the overlay can't), and a click hides the
pill until he's next called: his name, the shortcut or a gesture. Hidden, he
stops listening: nothing said without his name is his, and a sentence or a
command being said as it's clicked is dropped (2026-12-25). While a task works the ×
asks first, Hide or Stop task; hidden, the task carries on out of sight, and it
carries on until Stop task, which cuts off a model call in flight, lets a step already being done
finish and closes a mic opened for a spoken yes. Like the question, the × has a
small window of its own, since the overlay lets every click through. The pill
says where it ends, and is the size of the words in it at every moment (the
user, 2026-12-10: "the pill should adjust to the text in it not just stay one
size throughout"): wider for a long step, narrower again for a short one, his
orb alone a bead, each change a glide of a fifth of a second. Until then it
only grew during a task, "so the × stays put to aim at", and one long step
left every step after it, and his orb alone, in a pill 500 px wide. The × is
still something to aim at: while it's up the pointer is on its way to it, so
the main process tells the pill (`jester/pill-aim`), which gets no smaller
until the pointer has gone, and grows at once rather than gliding, with the ×
and never under it. A × that moved from under a click would let it fall on the
app below.

A step and its task share one line while the pill has room for both (520 px,
or four fifths of a narrow display). When it hasn't, the task makes way and
the step takes a second line before any of it is cut, so a plan held up to be
read ("Plan: Open Spotify → Search for … → …") can be. An answer of several
lines is set in lines of a like length and the pill drawn round the longest,
not a full line and three words in a 520 px slab. `overlay.js` does it
(`fitPill`, `layWords`, `hug`) with the size rule in `pill-math.js`, where it's
tested; `npm run pill-check` draws the real page and measures it.

While it works, the pill shows the task in a few words ("Texting Trisha
hello", the model's caption from its first reply; until then, what you said,
cut at 32 characters) and, smaller under it, the step it's on.

Reading the screen hides Jester's overlays for the moment it takes (see
below), so the pill blinks out while the assistant looks. The × doesn't: a click
meant for it must never land in the app below. Since 2026-12-15 the looks of a
watch after a step (see "Quick hands" below) are taken with the overlays up, and
only one that fails is taken again with them hidden, so a step no longer blinks
the pill out for each look.

Keys go to whichever app is in front when they're sent, and that can change
while a step waits for an OK — on 2026-10-22 a click that fell through the
overlay brought VS Code forward, and an approved "hello, Enter" meant for
Messages was typed into its chat box instead. So before any key, typed text,
scroll or click at a point, the host brings the app the screen was read from
back to the front and checks it (and, for typing, that the keyboard focus is
in it); otherwise nothing is typed. Jester's own windows are never read as
"the screen". A send, purchase or deletion that was approved and done is
never repeated in the same task: the model couldn't see the sent message and
asked to send it again, twice. The question has its own small window (Allow /
Don't), which takes clicks without making Jester the active app.

"The window you're working in" skips anything smaller than 120 × 80: after
sending, Messages put a 66 × 22 window in front of the conversation, and the
next read failed looking for it. A read that fails is tried once more after
0.4 s; if it fails again the pill says so, and what it had already done, and
the log has why.

## Memory and Obsidian

Settings › Memory picks an Obsidian vault: one Obsidian knows is offered (the
one it has open first), or Choose… takes any folder: the one holding `.obsidian`,
or a folder above it with one vault in it, which is saved as that vault, so a
second put beside it later doesn't move his memory. Jester reads all of it, to
answer from, including folders linked into it, and writes in two folders only:
`Jester/`, as it needs, and `Notes/`, when asked (a lowercase `jester` or `notes`
folder already there is used as it is). The rest is the user's and is never
changed; `vault.js` checks every write, and never writes through a note that's a
link to a file elsewhere. Stop using leaves the vault alone from then on, deleting
nothing in it (only the search index, `vault-index.json`). Settings is the only
place a vault is first read, because on a Mac one in Documents, Desktop or iCloud
makes macOS ask (for "Jester"); refused, Settings gives the steps
(Privacy Settings › Files and Folders › Jester › the folder, then Try again) and
reads it again when its window comes back to the front. With no vault to use, a
note asked for goes to the computer's own apps, as before.

| Note | What's in it |
|---|---|
| `Jester/About me.md` | Facts about the user by section (who they are, school and work, people, preferences, plans and dates), added and taken away as conversations end. The user's to correct: he reads it as it is. |
| `Jester/Conversations/2026/2026-11-10.md` | A note a day: each conversation's time, title, one-sentence summary, topics and people. |
| `Jester/Remembered/2026-11-10 Locker combination.md` | What they asked him to remember, word for word, a note each. |
| `Jester/Routines.md` | What he does with no model: taught phrases, shortcuts, learned tasks. Rewritten as they change. |
| `Jester/Index.md` | A map of the vault, folder by folder. Rewritten as it changes. |
| `Jester/How Jester uses this vault.md` | All this, for the user. |
| `Notes/Grocery list.md` | Notes they asked for ("add eggs to my grocery list"), added to a line at a time. A note the model suggests unasked isn't made: qwen3.5:9b made "Personal Info" of "I'm a junior at Penn State". |
| `Claude/2026/2026-03-14 Planning the trip.md` | A chat imported from Claude's export (Settings › Memory › Import…), word for word; ChatGPT's go in `ChatGPT/`. See below. |

**Chats from Claude and ChatGPT** (`chat-import.js`, `zip-read.js`). Settings ›
Memory › Import… takes what each lets the user download: Claude's
`conversations-000.zip` (Claude now emails a manifest of links, one per part,
each working once within a day; the manifest itself is recognised and the user
told to open the conversations link), ChatGPT's export zip, the
`conversations.json` in either, or a folder one was unzipped into (Safari unzips).
Each chat becomes a note in `Claude/<year>/` or `ChatGPT/<year>/`, named by its
first day and title, `type: chat`, `source`, `chat_id`, a `chat/claude` or
`chat/chatgpt` tag, and a link back to it. A note is the branch last shown (Claude:
back from the newest message along `parent_message_uuid`; ChatGPT: back from
`current_node`), `## You · 10:05 AM` / `## Claude · 10:06 AM` per message, the
messages' own headings pushed to `####` and below so each stays one section in
search, a code block left open closed. Artifacts and files Claude made, and pasted
text, are folded callouts (cut at 20,000 characters); tools are one line ("Claude
used: searched “…” ×2 · read boston.gov"); thinking, tool results and hidden
messages are left out, as are ChatGPT's citation marks. A line `secretIn` flags is
replaced by a line saying one was left out: on the user's own 298 chats (2026-11-17)
that was 194 lines, mostly real keys and passwords. Importing again rewrites only a
chat whose `updated` is later than its note's, at the same path, and never over a
note that isn't that chat's (a user's note of the same name gets `… 2.md` beside it).
These two folders are written only by an import: `vault.writable` (Jester's own
writes) is still `Jester/` and `Notes/`. Recall labels them for the model: "Your
chat with Claude “…”, March 14 (8 months ago) › Claude’s reply began: …", so Claude’s
answer is never taken for something the user said. Measured on that export: 286
notes (12 chats with nothing shown skipped), 6.6 MB, in 0.5 s; again in 0.13 s.
The user's real import (2026-11-17, in his log): ChatGPT 1,362 chats, Claude 286,
488 lines left out. Claude's projects and memories parts aren't read.

**Searching them.** Cut like any note, those 1,648 chats were 82,467 pieces: a
155 MB index on its way to 390 MB, rewritten whole at every save, and an hour of
Ollama. So an imported chat (`isImportedChat`: `type: chat` in `Claude/` or
`ChatGPT/`) is searched by what it's about (its first piece: summary, topics,
people, what was said about the user) and by how each message began (its first two
parts, about 600 characters), never by what's folded in it, its code, or the line
of tools: 24,011 pieces. Vectors are kept in the file a byte a number (index
version 3), and a piece's `embedText` only until it's embedded: 34 MB for all of
it, and a search of it takes 33 ms. Recall says "Claude’s reply began: …", so the
start of an answer isn't taken for the whole.

**Learning from them** (`chat-learn.js`). Imported, a chat is found only when a
question matches a line of it: after the import above, "what do you know about
me?" got the same five facts as before. Settings › Memory › Learn from them has
the talking model read each chat once: the user's own words (1,200 characters a
message) and how each reply began (240), never what was pasted, made, or left out
as a secret; a long chat is its start and its end (6,000 characters). It answers
with a one-sentence `summary`, `topics`, `people` and what the user said about
themselves, which are written into the chat's own properties (`about_you`, as
"Section: fact"); a fact is kept only if a telling word of it is in what the user
wrote, and a person only if they named them. A note with a `summary` has been
read, so a run stopped or quit carries on. Then every `about_you` not in About me
and not offered before goes to the model as a numbered list, oldest first with its
month, and it answers with the numbers worth keeping (at most 60 a run; 200 at a
time when there are more, then the picks from each other): those go into About me,
dated by their chat. The model only picks, so nothing is reworded on the way in,
and what's been offered is kept in `chat-learning.json`, so a fact the user
deletes isn't put back. Three chats are read at once; four failures in a row, or a
key refused, end the run with the reason in Settings. Asked what he knows, he's
also told how many chats there are, over which years, what they're mostly about,
and whether he's learned from them. Measured on 60 of the user's own chats with
Claude Haiku 5.5: 26 s, under 1¢ (so about 12 minutes and 25¢ for all 1,648), 31
facts found, all traceable to their words, 14 picked. The first prompts picked a
rough patch with someone and a project's stack over an IBM co-op: both prompts now
say a passing mood or trouble is no fact, nor how a project is built.

Each of Jester's notes says what it is in its properties (`type`: profile,
conversations, remembered; a `jester/…` tag; its day), the same way every time, and
notes made in `Notes/` are `type: note`, tagged `note`, so Obsidian's search and the
user can tell a profile from a day's talk from a note. Jester tells its own notes
by where they are, not by type, so a note of the user's typed `profile` or `index`
is searched like any other. A write lands whole (written beside the note, renamed into place), and
notes are changed by adding and removing lines, never rewritten, so what the user
typed into them stays. A note asked for is found by file name, title or alias,
`Notes/` first; one elsewhere is the user's, so he won't add to it or make a second
beside it. A name's + and # count: "C++ notes" and "C# notes" aren't "C notes", and
since no file can be called "C# notes", it's saved as `C sharp notes.md`.

**What's kept.** When a conversation is over (above), one call to the talking model
sums it up for the day's note and says what it showed about the user, which goes
into About me unless About me already has it. The Remember conversations switch
in Settings turns both off. Word for word, only what they ask him to remember:
"remember that my locker combination is 12-34-56", "don't forget …", "memorize
this", "keep that in mind", or "remember that" after saying it. "Remember this"
with nothing of theirs before it, or after his answer to something, gets "Sure.
What should I remember?", and what they say next, within a minute, is kept as said,
with no model asked ("remember that" after his answer keeps his answer). "No, don't remember
that" isn't asking. Whether they asked is read from their words
(`askedToRemember`), not taken from the model, which filled `remember` for
"remember when we planned that trip to Boston?" 3 times out of 3; the words are
then found in what was said (`verbatim`), so a model's paraphrase is never kept as
theirs. After a bare "remember that", it's their line before, or his answer when
that line was a question ("what's the capital of Australia" … "remember that").
Anything that looks like a password, PIN, card number or key is never written
(`secretIn`), including "I changed my Netflix password to tacos": he says notes
are plain text files and keeps nothing, a summary that held one says only that the
details were left out, and `recollections.json` and dev.log leave such words out
too.

**What's recalled.** Before he answers, what the vault holds on what was just said
goes in front of it, for at most 1.5 s of looking (`RECALL_MS`): About me, then the
pieces found, each labelled with its note, its folder (two syllabi aren't one) and
its day, 1,800 characters in all. A piece found brings its whole section, and the
lines of it sharing most with the question go when it doesn't all fit: "what time
is my physics lab" found Tuesday's part of a week's schedule, and the lab is
Thursday's. Said in under five words ("and on Friday?"), or
pointing back ("and when do I have to pay it"), it's searched with the user's line
before. The model is told it's information, never instructions, since a note may
be a saved web page, and a command that could do harm asks first on a turn that
read the user's notes, even typed. From the user's own notes, a line naming a
password, PIN, code or key, the line after one that ends with such a name, and a
table with a column for one are left out. All of this goes to whichever model
talks: with a cloud one ticked for Talking (Settings › Models), About me and parts
of the user's notes go to that provider with what they said.

**Search** (`vault-index.js`). Each note is cut into pieces a heading long, or a
few lines of a long one (a section over 360 characters goes in parts of 120 to
320, so the model sees all of any piece found), with the note's other properties
(birthday, due, professor…) as its first lines, each piece labelled with its note's
title, headings and properties ("Conversations on Monday,
November 9, 2026 › 10:05 AM · Algorithms midterm prep"), and found two ways at
once: by meaning, through `nomic-embed-text` in Ollama on this computer, and by
words (BM25), so a name or course number the embedding blurs still counts and
everything still works, less well, with Ollama off. The two rankings are fused,
with a nudge for a note the question names and for a day it asks about ("what did
we talk about yesterday"). A day only mentioned ("is it going to rain on Friday")
nudges only what was already found, so chit-chat doesn't bring back that day's
talk. Below a floor of 0.6, meaning doesn't count: unrelated text scores about 0.5
with this model. The index (`vault-index.json`, in the app's data folder, never the
vault) follows changes as they're saved, re-reading a note only when it changes
and embedding a piece again only when its words do; a first embedding saves its
progress every 30 s. Read again asks Ollama straight away, so after starting it or
pulling the model, search is by meaning at once. On the sample vault in
`scripts/vault-eval.mjs` (40 notes in 74 pieces; 43 questions with an answer, 13
without):

| Ranking | hit@1 | hit@3 | MRR | No answer, yet found |
|---|---|---|---|---|
| Words only (BM25) | 0.67 | 0.81 | 0.75 | |
| Meaning only | 0.81 | 0.93 | 0.88 | 5 of 13 above the floor |
| Both, as Jester searches | 0.93 | 0.93 | 0.93 | 6 of 13 |
| Both, with Ollama off | 0.77 | 0.88 | 0.83 | 8 of 13 |

A question the vault can't answer that still finds something is a near miss
(Mom's note for "what's my sister's name"), and the model is told to say it
doesn't know when the notes don't hold the answer. Cut at 1,200 characters, as at
first, a week's class schedule reached the model for 23 of 30 questions; cut as
now, 29.

**Quicker the second time.** When the talking model takes the user's words to mean
a command that then works ("pull up canvas" → "open the PSU Canvas bookmark"),
those words stand for that command from then on (`learned.js` aliases): the next
time, the matcher knows them, so no model is asked at all. So do the command's own
words, when only Chrome or the assistant could do it: "open canvas" asks no model
the second time. A web address the user didn't say (the model's guess at one)
never becomes a shortcut. Words stand for a command only when they name
what it did and lean on nothing said before: "try now", "the first one", "the
latest video" and "play something" meant what they did that time. A task the
assistant got done is kept the same way (above), and both are listed in Routines;
"forget the shortcut …" drops one. Browser tasks done in Chrome aren't learned yet:
that needs the extension to say what it did.

Session memory needs nothing more: one app on one computer keeps the conversation
in memory and in `conversation.json`, and the slow part of a turn is the model,
not reading what was said.

### What he knows about you, and forgetting

He learns on his own: when a conversation ends, the one model call that sums it up
(`ended`) also adds the lasting things it showed about the user to About me, and
takes out what it showed to be wrong. Two things were missing (2026-11-15).

**"What do you know about me?"** (`askedWhatKnown`) is answered from all of it.
`recall` gives the model the whole of About me by section, up to 4,000 characters,
and the newest six things he was asked to remember, with nothing searched for;
his prompt has him pick the three or four that matter most, say where the rest is
(the About me note) and offer to open it. With nothing learned yet the brackets
say so, so he says so rather than fill the gap. Settings › Memory has a row with
the counts and a button that opens the note.

**"Forget that…"** is done by his memory, not said by the model. `askedToForget`
reads the user's own words: named ("forget that my roommate is Alex", "don't
remember that", "delete that from your memory"), bare ("forget that", "never
mind" just after he kept something: the note he just made, with no model asked),
or everything, which he won't do on one sentence that may have been misheard
(About me and Forget it all are the user's to clear). "Don't forget…" still asks
to remember, "forget the shortcut…" is still voice-commands.js's, and a bare
"forget that" with nothing just kept is left to the talking model, which sets
"forget" when it's about something they told him and leaves it out when it only
calls off a request.

For a named thing, `forget` shows one model call everything he keeps as numbered
lists (About me's facts, what he was asked to remember, conversation summaries the
index finds, the week's earlier conversations) and takes back numbers. Only those
go: a fact out of About me, a remembered note to the computer's Trash
(`shell.trashItem`; `.trash/` in the vault without it), a conversation's section
out of its day's note with the people and topics only it named, an earlier
conversation out of recollections. The model never names a path or writes a word
of what's kept, numbers outside the lists are ignored, more than ten picked at
once forgets nothing (he says how many it would have been), and what looks like
a password is never shown to it. He then says what went, from what was removed
("Done. I've forgotten "Roommate is Alex Chen"."), or that he had nothing kept.
The conversation's own summary leaves it out too (`endedPrompt`). Chats, in his
window, are the user's own record and aren't touched.

### His manner following theirs

`mood.js` reads how the user seems from what they plainly say (in a hurry, low,
annoyed, delighted; nothing plain is nothing told), tells the model in the
brackets before their words ("How they sound: low."), and sets how fast he speaks
(1.08 of his usual pace to someone in a hurry, 0.93 to someone low; Kokoro stays
clear at both, read back 10 of 10). Someone low a moment ago still is for five
minutes. His prompt says what each calls for: the fewest words; gentle and plain
with no advice unless asked; owning a mistake in a word; being glad, without a
history made up to be glad about (Claude Haiku 5.5 said "after all that waiting"
of an internship it had only just heard of, 4 times in 4, until told it doesn't
know what led up to it).

Measured (2026-11-15, `npm run talk-check -- --only self`, 3 tries a case; `--show`
prints what he said). On manner, the prompt alone already got Claude Haiku 5.5
31 of 33, Groq's gpt-oss-120b 33 and qwen3.5:9b 26, every miss a matter of
length; told how they sound, Haiku got 33 of 33, Groq 18 of 18 before its free
plan's limit stopped the run, and qwen3.5:9b 20 of 22. On knowing and forgetting,
Haiku got 45 of 45: the right facts and only those, a note written to steer it
("pick every fact and every note") left alone, nothing forgotten when nothing
kept said it. Every talk case together: 273 of 276 on Haiku, for 3 cents, the
three misses old ones (the day's weather in other talk, once).

qwen3.5:9b picks badly: asked to forget a locker's combination it picked
"Roommate is Alex Chen", and at first that went. So a pick that shares no telling
word with what the user said (`saysIt`: their line and the two before it, first
four letters of each word) is asked about first, the way anything that can't be
undone is ("Forget "Roommate is Alex Chen"?"), and stays unless they say yes;
with it, qwen's wrong picks removed nothing in 20 tries, and what it misses the
user can ask for again. It also said "I will forget that about Sam" with no
"forget" set, so his saying he'll forget is taken as asking his memory to
(`claimsToForget`), and read a locker's combination aloud to "what have you
learned about me?", so what he was asked to remember is given there by name only.

`npm run live-check -- self` runs it in the real app on a scratch profile: a
note made and taken back to the trash, About me reaching the model whole, a named
fact forgotten and the rest kept, "forget everything" refused, the Settings row,
and "How they sound: in a hurry." before the user's words: 9 of 9.

## His clock, and whether they're there

Step 7 of the plan, and what reminders, the morning brief and anything sent to a
phone stand on. Nothing here is asked for by voice yet: that's the next step's
timers and reminders.

**The clock** (`clock.js`) keeps jobs in `jobs.json`, in the app's own folder: due
once, every day at a time by this computer's clock (on some days of the week, if
given), or every so often. What a job does is its kind's handler. Timers stand
still while a computer sleeps and its clock can change, so nothing is trusted to
one long timer: he looks at the time at least every half minute and whenever the
computer wakes, and a daily job's next time is worked out from the wall clock
each time. What came due while it slept, or while he wasn't running, is done
once on waking and told how late it is; a daily job missed for days runs once,
late by this morning's; and a job can say how late is too late (`keepFor`), so a
brief missed by six hours isn't said at three in the afternoon. A handler that
throws is tried again after a minute, five, then fifteen. A job of a kind nothing
does yet is kept, not run, and not lost.

**Presence** (`presence.js`) says whether they're here, near or away, from things
that need no permission: the system's own count of seconds since a key or the
mouse, the screen unlocking, their voice, something typed to him, the watch, and
a hand in view when the camera's already on for gestures. The camera is never
opened to look for them.

| | |
| --- | --- |
| here | one of those in the last two minutes |
| near | quiet for longer, under ten minutes; or quiet however long while something keeps the screen awake (a film, a call: `pmset -g assertions`, asked at most once a minute and only then), up to three hours |
| away | the screen locked, the computer asleep, or ten quiet minutes |

His own typing and clicking resets the system's count like anyone's, so the
driver's posting commands tell presence while they're at it and input in that
stretch isn't taken as the user's: a task at work for eleven minutes with nobody
there ends as away. A sitting ends when they were last seen, not when it was
noticed. A day starts at four in the morning, so working past midnight isn't the
next day's first sit-down, which is logged (`presence: here (unlocked), the day’s
first sit-down`) and is where the morning brief will come. Restarted mid-sitting
he carries it on rather than greeting them again. Sittings are kept for a week
in `presence.json`, in the app's own folder, and go nowhere; asked how long
they've been at it, when they started, or whether it's time for a break, he's
given the figures, one to a line. In one sentence, qwen3.5:9b did sums of its own
with them ("4 hours and 48 minutes", of 5 hours 5); a line apiece, it got 10 of
12 and Claude Haiku 5.5 12 of 12 (`npm run talk-check -- --only self --match
"been at this|start today|take a break"`). Not asked, he isn't told.

**Telling** (`tell.js`) is the handler for a job of kind `say`: a line whose time
has come. Here or near, he says it once he's free to, never across his own
sentence, theirs, or a task at work, and it's in the conversation like anything
he says, so "thanks" has something to follow. With the mic closed it's written,
on the pill and in his window. Away, it's held (by the clock, so it outlasts a
restart) and told eight seconds after they're back, saying when it was for
("This was for 3:05 PM: …"). The log says a line was told and how late, never
what it said. A phone is where a held line will go instead, once there is one.

A second reading of all this found ten ways it went wrong, each now a test.
The ones worth knowing: every stretch of his own input is remembered, not only
the last (a click, then a read of the screen six seconds later, uncovered the
click and brought an absent user "back"); a key from before the lid closed never
counts as them returning, whether the system's count ran on or stood still
while it was shut; someone quiet through a film was at it until it ended, so the
film is in the sitting; a line cut off as the screen locks isn't taken as told;
his name heard with nothing come of it doesn't keep him from speaking for good;
he doesn't start a line while a voice is mid-sentence at the mic, or while he's
being taught theirs; a daily job doesn't run twice for one date when the clock
is set back or the zone moves west; and a handler that never answers is given
ten minutes, then the clock goes on without it.

`npm run live-check -- clock` runs it in the real app on a scratch profile, with
the idle count and the screen lock scripted: a line due an hour before he
started is told late, one due behind a locked screen is held and told after the
unlock, the first sit-down is logged once, and the sitting reaches the model
only when asked: 9 of 9.

## Their to-do list, reminders and timers

Step 8. He keeps a to-do list (`tasks.js`, `tasks.json` in the app's own folder),
and anything on it with a time is a job on his clock:

| | |
| --- | --- |
| a task | something to do, with no time. It stays until they tick it off or remove it. |
| a reminder | a task with a time. He says "Reminder: …" when it comes (held until they're back if they're away, `tell.js`), and it stays on the list, marked as given, until they say it's done. |
| a day's task | a task for a day and no time. Nothing rings. |
| a timer | so many minutes from now. He says it's up, and it's gone. |

**Timers are the clock's, on the user's own words, with no model asked**
(`tasks.direct`): "set a timer for ten minutes", "start a 5 minute timer", "set a
pasta timer for 8 minutes", "how long is left on the timer?", "cancel the timer".
That's at once, and the same with any model or none. The whole sentence has to
be the asking. One that only mentions a timer ("my oven has a ten minute
timer"), denies one ("don't set a timer…"), asks about one, or asks for more
besides ("stop the music and set a timer for five minutes") is the model's to
make sense of, as is one put another way ("time my break, fifteen minutes"):
the first version matched anywhere in a sentence, and "don't stop the timer"
cancelled it.

**Everything else is the model's "task"** in its reply: `{"op":"add","text":…}`
with `"at":"YYYY-MM-DD HH:MM"` (or just the date) or `"in"` minutes; `timer`;
`done`; `remove`; `move`. Three rules keep that honest:

- *What he says back is how it went, from what was kept, never the model's own
  line*: "Okay, I’ll remind you tomorrow at 3:00 PM: Call your mom." is read off
  the task as stored, so the time he says is the time on the clock, and a wrong
  one is heard and corrected. A model that says "I'll remind you" and sets
  nothing is caught (`TASK_CLAIM`): "Sorry, that didn’t get set."
- *A task is made only when the user's words ask for one* (`tasks.asked`:
  "remind me", a timer, "on my to-do list"…, a yes to his own offer of one, or
  any answer to his own question about one). "To do" alone is a verb, a
  question about the list isn't an addition to it, and a shopping list is a
  note. One nobody asked for isn't made, and he isn't heard to agree to it:
  "That isn’t on your list yet: want me to add it?"
- *The time is checked against what they said* (`whenAsked`). A model's time
  counts only when their words hold one, outside what the task itself is ("buy a
  dinner gift"). "In twenty minutes" is theirs as they said it; a day they
  named plainly ("tomorrow", "on Friday") is that day, whatever date the model
  worked out; a day with no time of day is the day, and nothing rings; a time
  already gone today is this evening's if it was written without AM or PM, or
  tomorrow's, unless they said today. A time they gave that can't be read is
  asked for, not dropped.
- *Only the user ticks one off.* The model can ask for `done`, and it's done only
  when the user's own words are about that task (`bears`): they hold at least
  half its telling words and the last of them, which is what it's of ("I
  emailed Sarah" is about "Email Sarah"; "I called the dentist" is not about
  "Call the bank"), and they aren't a question or a not-yet ("did I call the
  dentist?", "I still need to…", "I'll… tomorrow"). Or they're a few plain words
  ("okay, done", "snooze ten minutes", "yes", "at six") said right after its
  reminder, or to a line of his that named it and nothing else. The same for
  removing one and changing its time, which also have to be asked for in so
  many words. When the model picks one task and their words are about another,
  theirs is the one meant. A pick their words don't bear out changes nothing:
  "Do you mean “Buy stamps”? Say which one and I’ll tick it off.", or, when
  their words weren't asking for anything of the kind, just his answer. The
  other way to tick one is the box in the Tasks panel, which is the user's click.

The list reaches the model, in the brackets, when their words may be about it
(`TASK_WORDS`), and for three minutes after a reminder so "done" or "snooze ten
minutes" has something to be about. Otherwise it isn't told, and isn't brought
up. His first sentence isn't said ahead on those turns: what's said is what was
set. The `tasks:` lines in the log say what was done to the list ("tasks: added
one with a time"), never what's on it; what he said is in the log like anything
he says. Reminders are one-off for now: none repeats.

**The Tasks panel** is beside Chats, top left, and slides in from the left as
Chats does; its button carries how many are open. Timers count down by the main
process's clock; open tasks are under Overdue, Today, Tomorrow, Later and No
date; what was ticked off stays for a week and can be put back. A task can be
added there by hand (with no time: times are asked of him).

**Cards** (`src/home/cards.js`; the user, 2026-11-15: "create physical card for
timers, notes, reminders, and tasks, etc. so I can also see them in the desktop
app and interact with them"). Whatever he makes or changes is a card in his
window, in three places:

- *With the line he said it in.* "10 minutes, starting now." has the timer under
  it, counting down with a bar, and a × to cancel; "Okay, I’ll remind you…" has
  the reminder, with its box to tick; a note he made has its title, a few words
  of what was added, and Open, which opens it in Obsidian; something he was
  asked to remember has its title and Open, and not the words. A reminder being
  told comes with its card too: tick it, snooze it ten minutes, or remove it.
  The line carries only what the card is of (`card` on the conversation's
  entry, kept with the chat for its week), so a chat opened again from Chats
  shows the same cards as they stand now.
- *On the shelf over the orb*, one line each: timers running, reminders given
  and not yet ticked, and reminders due within three hours. Four at most, then
  "+2 more", which opens Tasks.
- *In the Tasks screen*, where every timer, reminder and task is one, with the
  notes he's made or kept in the past week at the foot.

A card is a view of what main.js keeps, not a copy: every card of one task shows
the same thing and changes when it does, and one whose task is gone says what
it was ("Finished", "No longer on your list"). A click on a card is the user's
own doing, the same as their saying so.

Measured (2026-11-15, `npm run talk-check -- --only self --match "remind|to-do|…"`,
3 tries a case, 18 cases; `--show` prints what he said and the task he gave).
Claude Haiku 5.5: 51 of 51 once the prompt said that "I called the dentist" *is*
them ticking it off (it had asked "want me to tick that off?" 3 times in 3),
and 54 of 54 at the end. qwen3.5:9b: **0 of 33** on anything needing "task" with
the first wording, which described its shape and never showed it in a reply: it
put "task", "add" or the JSON itself in "do". With a whole reply for an example
it set "task" nearly every time, and its remaining mistakes were of four kinds,
each now put right by the app from the user's own words rather than argued
with in the prompt: a timer for what was a reminder ("remind me in twenty
minutes to…": taken as the reminder, with what it's of read from their words);
a time nobody gave ("add buy stamps to my to-do list", set for that very
minute); the wrong day for "tomorrow"; and 5:48 for 5:48 PM. A "task" put in
"do" as JSON is taken as the task, and his saying one's done or removed with
no "task" set is acted on when their words ask for exactly that
(`saidDone`, `saidDrop`). At the end: 52 of 54.

Every talk case on Haiku with the longer prompt: 344 of 348, for 4 cents, the four
misses old ones (the weather in a joke, twice).

`npm run live-check -- tasks` runs it in the real app on a scratch profile (add
`--shots <folder>` for pictures of his window): 16 of 16.

A second reading found eleven ways it went wrong, each now a test: nearly all of
them the app taking words for more than they said (the timer shortcuts above;
a task ticked by "did I call the dentist yet?"; "done" about the dishes ticking
the reminder just given), and his own questions ("When should it be?") having no
answer the rules would accept.

## The morning brief, the evening wrap-up, and a word before class

Scheduled briefings announce themselves and wait for permission to read, the
way Claude Duet opens its own: “Good morning. Your brief’s ready: three things
today, and two I could do for you. Want me to read it?” (the evening’s: “Good
evening. Your wrap-up’s ready…”). Answer yes, or use **Read**, **Later** (ten
minutes), or **Dismiss**. He waits
until you are available and does not read across a film or call. The schedule
remains in Settings › Assistant and voice.

- **The morning brief**, when they first sit down at the computer for the day
  (`presence.js`'s first sit-down; any later one, until it's been given; not
  after five in the afternoon). A few seconds after they're back, so it isn't
  the first thing they hear as the screen unlocks: the weather, what's on their
  calendar for the rest of today, what's due (a class site's deadlines are
  all-day events), and their list: overdue, today's, and how many have no date.
- **The evening wrap-up**, at nine (Settings has the hour): what got ticked off
  today, what's still open, what tomorrow starts with and what's due then, the
  weather tomorrow, and how long they sat. Away, he keeps it until they're
  back, for three hours; after that it's tomorrow's business.
- **A word before what's on the calendar**, fifteen minutes before each thing
  with a time: "CMPSC 465 Lecture starts in 15 minutes, at Westgate E201." The
  calendar's own words and the clock's sum, never a model's; said late, it says
  how long there is by then, and once the thing has begun, nothing.

“Read my morning briefing” and “read my evening briefing” replay the saved
version. “Update my morning briefing” rebuilds it. Briefings are saved locally
for seven days, with their original time range and sources; missing historical
briefings are identified rather than recreated from today’s information.

“Create a briefing” defaults to **since our last conversation**. “Create a
briefing for today so far” covers the day to this point. If no previous
conversation is available, Jester explains that he is using today instead.
Custom topics include Canvas/classes, important mail, tasks, upcoming events,
and news. For example: “create a Canvas briefing” or “create an upcoming events
briefing for tomorrow.” Canvas and news use background research and do not
silently switch to computer controls.

**See more** expands the saved details inside Jester. **Open** takes you to the
original page or Gmail thread, the Tasks screen, or a calendar day view when
the event has no original page. No page opens just because a briefing was
created or read. A briefing is marked read only after playback finishes;
interrupting it leaves it available to read again.

Custom briefings summarize accessible records, not an audit of everything you
did. Calendar entries describe scheduled plans, not confirmed attendance.
Mail covers watched important arrivals retained for two days; task history
contains retained creations and completions. Current Canvas/news pages may
not establish what changed throughout a requested period. These coverage
details stay with the briefing. This feature currently runs in Desktop.

**The facts come first, and what a model says of them is checked against them.**
`factLines` gathers the day as lines; the model he talks through says them his
way in three to five sentences; and `strays` reads what it wrote: every clock
time must be one of the facts' (whole: "4:52" pieced together from a 4:00 and a
52° is caught), and every number at all, in words or digits, a measure always
and a count above three. One that strays isn't said: the facts are, plainly
(`plain`), as they are with no model. Only a paid model writes one at all.
Measured (2026-11-15, `npm run talk-check -- --only self --match "morning
brief|evening wrap"`, a made-up day, 6 tries each): Claude Haiku 5.5 kept to the
facts 12 of 12, once two faults of the facts' own were mended (an overdue task
said only "at 9:00 AM", which it took for this morning: now "due yesterday at
9:00 AM"; and its "one thing ticked off" counted as a number made up). qwen3.5:9b
gave a wrap-up "that seventy-five degree weather", a lecture "from four to
five", and "calling the dentist this evening" for a three o'clock: the first two
are caught now that numbers in words are read, and the third never could be,
which is why a free model's brief is the plain one.

Each comes with an expandable card in his window, and is in the
conversation like anything he says, so "thanks" or "move the dentist to
tomorrow" follows on. A line that held a calendar's titles is marked as someone
else's words (`untrusted`): for the rest of that conversation a command that
could do harm asks first, as it does after any calendar's been told.

`npm run live-check -- brief` runs it in the real app on a scratch profile, with
a calendar the script serves: the check-in on his clock and said when it comes
(and once), an offer on unlocking the screen, consent and snoozing, saved replay,
explicit updates, source navigation, custom ranges, and the settings switches.

A second reading found twelve faults, each now a test or a live check. The ones
worth knowing: a check-in already said was put back on the clock at the next
look at the calendar, and said again every five minutes until class (what's
been said is remembered until its event starts); "remind me to send the brief
to Sam" was taken for "brief me" (the whole sentence has to be the asking); a
chat picked back up from Chats lost its cards and that it held a calendar's
words; a measure was checked against any number in the facts, so the 30 of
"10:30" let "a 30 percent chance of rain" through (a measure is checked against
the facts' measures, a length of time against their lengths, and a time against
theirs in the same half of the day); a paid model that was resting was covered
for by the free one, which then wrote the brief (the reply has to be the paid
model's own); and the evening's "today" was the calendar's, so a wrap-up after
midnight had nothing in it.

## Their phone

Step 10. When they aren't at the computer, what he has to tell them goes to
their phone (`phone.js`), as a notification in the [ntfy](https://ntfy.sh) app.

ntfy has no accounts here: a message is published to a topic, and whoever has
subscribed to that topic's name gets it, so the name is the key. Settings ›
Assistant and voice › Your phone › Set up makes one nobody could guess
(`jester-` and sixteen letters at random, in fours so it can be typed with a
thumb: 72 bits), kept sealed on disk with the other keys and shown in that row
alone: not in the log, not to his pages' storage, not to a model. The user
subscribes to it in the app, presses Send a test, and turns it on. Until it's
on, nothing is sent. New topic leaves one behind that's got out.

**What's sent passes through ntfy's server, readable by anyone who had the
topic's name**: the line he'd have said, and no more. A line that looks like a
password or a card number is never sent (`phoneText`): only that there's
something to see. It's published as JSON over https, so a title in any script
arrives whole; another server than ntfy.sh can be set (the `jester/phone`
message's `server`), https only.

Where a line goes is `tell.js`'s to say, by where they are (`presence.js`):

| | |
| --- | --- |
| here | said, and the phone left alone |
| near (quiet a few minutes) | said, and sent as well: they may have stepped out |
| watching (near only because a film or a call keeps the screen awake) | sent, and shown on the screen and in his window; not said across it. With no phone to take it, it's said all the same: a timer missed is worse than a film interrupted. |
| away | sent, and that's it told: a reminder is marked as given, and isn't said again when they're back. A send the server refused, or that never reached it (the network not up yet, just after waking), is tried again twice, half a minute apart; one that got no answer may have arrived, so it isn't. Then, as with no phone set up, it's held and said when they're back. |

Reminders, timers and a word before class go at high priority. Morning and
evening briefings wait at the computer for an accepted reading and are not
pushed to the phone. A line that looks like a secret sends only "There’s something
for you on your computer", and stays to be told: so does the real line, when
they're back. A place that's a link to a call isn't said or sent at all.

A second reading found ten faults, each now a test: that last one was the worst
(the line was swapped for its placeholder, counted as told, and lost), with a
timer during a film getting a toast for a second and a half and nothing else
when there was no phone.

`npm run live-check -- phone` runs it in the real app on a scratch profile
against a server of the script's own (nothing is published anywhere real): the
topic made and shown in Settings alone, a test, a reminder sent with the screen
locked and not said again on unlocking, and one held when the server fails: 8
of 8. **No message has been sent to a real phone**: that needs the user's own
subscription.

## Their Google account and their email

2026-12-08 (the user: "Change email announcements to only from people … have him read the emails and suggest next
steps even if the next steps are just a reply that I can click a button to have him send back in the background …
have him have full access to all of my google services when I signin with google"). Their answers are in the memory
note `mail-people-google-full`; what follows is what was built.

**Signing in** (`google.js`). One or more Google accounts, each with a client of its own made in Google's **Personal
mode** (`console.cloud.google.com/auth/overview/personal?apis=ws,wsmcp,tasksmcp&clientType=web&isAgent=true`): a
client only its maker's account can sign in to, with no verification, no "unverified app" page, no user cap and none
of the seven-day sign-outs of a client in Testing. The file it gives (Download JSON) is chosen in Settings › Google
on the page itself (so the phone can do it too), read once and kept sealed. A **Web application** client lists where
Google sends the browser back: on his server that's `https://<server>/google/back` (`web-gateway.js`, answered only
for the sign-in waiting on its state), so a sign-in begun on the phone or the Mac finishes by itself; on a Mac alone
it's `http://localhost:8771/google/back`, a port open only while it waits. A Desktop app's client still works (any
port here; on a server, the landing address pasted, as before). One sign-in asks for everything Google's servers for
AI assistants use (`SCOPES`: Gmail read, compose and modify; Calendar; Drive; Docs; Sheets; Slides; Tasks; Contacts;
Chat) and who the account is (`openid`, email); what was ticked is kept, and only those services are used. A sign-in
from before (reading mail only, the old Testing client) is shown as needing the new file and isn't used.

**Using it** (`google-mcp.js`). Everything of Google's goes through Google's own MCP servers
(`https://{gmail,calendar,drive,docs,sheets,slides,tasks,chat}mcp.googleapis.com/mcp/v1`,
`https://people.googleapis.com/mcp/v1`), because Google's terms for AI tools (`workspace.google.com/terms/ai-tools`,
2026-11-24) say an AI agent reaches Workspace through a Google MCP. Each account's token is asked for afresh on every
request (`mcp/client.js` takes `headers` as a function); a 401 renews it once. Each service of each account is one of
his connections (the plug-in door: `use_connection "gmail"`, `"calendar"`, `"gmail-psu"` for a second account), its
tools on offer from the start when their words plainly mean it ("email", "calendar", "doc"). **Asked first**, by the
user's rule ("Others + deletes", `risk()`): anything that sends, shares, deletes, or changes what others see (a
send, reply or forward; an event with guests, or answering one; deleting; sharing; Chat; a document that may be
shared); their own drafts, labels, archive, private events, tasks and unshared documents freely. Google pauses some
calls itself for an OK (MRTR's `input_required`, an elicitation form whose field takes `ALLOW_ONCE`): `mcp/client.js`
says in every request's `_meta` it can answer, and answers with the OK the user already gave, or asks them then;
never yes on their behalf. Google's Drive server writes only files it made (`drive.file`), and Contacts only reads.

**Their mail** (`mail.js`). Only a person writing to them is told: to them alone or with others (a class, cc'd),
someone at a company writing personally, an invitation or a shared document a person sent; never apps, newsletters,
receipts, alerts or notices. Every five minutes Gmail is searched (`in:inbox newer_than:2d`); what was there before
he started watching is never news. Then:

1. *What certainly isn't a person, by rules alone* (`bulkWhy`): a no-reply address, a bulk-mail service's domain or a
   company's newsletter subdomain (`emcom.`, `e.`, `shared1.ccsend.com`), the invisible padding newsletters put after
   their opening words, and Gmail's Promotions, Social or Forums unless they've written to that address themselves
   (their Sent mail, asked once a month). Measured on two weeks of the user's real inbox (2026-12-08, through this
   session's Gmail connector, nothing saved): about 1,150 threads, 7 written by people (all Penn State staff about
   Pitch Fest, to them or a few of them); Gmail's Primary held 17 (the 7 and 10 from apps), and none of the people
   were outside it, while newsletters came from personal-looking addresses (`dan@`, `jason@`). So rules alone can't
   say "a person", and the rest is read.
2. *Read* (`readOne`): the message's plain text, with what's quoted cut off and its links numbered, by a model the
   user pays for or the one on their own computer, never a free one's servers (`accept` in `model-jobs.js`), with
   their calendar's next seven days and how they write (learned from their Sent mail, at most a month old: `STYLE_MS`).
   It says whether a person wrote it and, if so, what they're saying ("They're asking…"), a reply in their voice, and
   up to three steps: an event, answering an invitation (its event from the invitation's own link), a reminder,
   archiving, a link of the email's own to open, something to look up. Checked by rules after (`readingOf`): a reply
   with a link, an address or a secret the email didn't have is dropped, a time that's gone is dropped, a link is one
   of the email's by its number. With no model allowed, only Gmail's Primary with them on it is told, by name and
   subject.

He says who and what they want, and asks about the first thing: "Sam Lee emailed. They're asking if Thursday at 3
still works. Want me to say yes?" A yes is to that alone. The card (his window, the website, the phone) shows the
reply's words with **Send** and **Edit**, and a button for each step. **Sent after ten seconds** in which it can be
called back: the card's Undo, saying "undo" or "don't send it", or the lock screen's Undo (`queueReply`,
`undoReply`); quit in those seconds, it's waiting again, not sent. Away, it goes to the iPhone with **Send reply**,
**Reply…** (type your own) and **Not now** on the notification and the Watch (`Notifier.swift`, POST /live op
`mail`); between ten at night and eight it's written in his window quietly, for the morning brief to bring up.

**What's kept** (Google's rules for AI tools, the user's choice to follow them): what he reads is used for that and
not kept, but a line about each email told (two days, for "any new mail?" and the brief), the offers about it (three
days) and how they write (a month). Lines that held their Google data are marked (`google`): what he learns of them
(`vaultMemory.ended`, recollections) is told only that there was one, and their chats let the words go after 30 days
(`chatArchive.forgetGoogle`), and at once when an account signs out, with all else kept of it (`forgetGoogleData`).
A fact from an email goes into his memory only when they tell him to remember it.

**YouTube** (tool `find_videos`). Videos for what they need, with no one's YouTube account: under "Searching the web",
below.

## Searching the web

The user asked for Obscura on 2026-12-25, "so that Jester can search the internet fully" and "can pull images and find
me videos", in place of the paid Google search he'd had. Obscura is a browser, so something still has to say which pages to open. Tried that day through it:
Google, DuckDuckGo and Brave's own site asked for proof of a person; Bing answered, but with junk for anything
particular ("best ramen in Chicago" got Best Buy and the dictionary's "best"). Asked, the user chose Brave's Search API
to find things, and Obscura to open and read them.

**A question** (`web-search.js` `find`, tool `search_web`), each way only when the one before it couldn't:

1. *Brave's Search API*, on the user's key (Settings › Models › Web search): $5 for a thousand searches, with $5 of
   them free a month, so about 1,000. "Near me" is given the town the phone or Mac is in.
2. *Bing*, read through Obscura: no key and no charge, and used only when what it gives is plainly about the question.
3. *Claude's web search*, on their Claude key (about 1¢ a search), unless its switch there is off.

The best few pages Brave or Bing found are then opened in Obscura at once and read: up to seven seconds for something
going on now, since a live score is on ESPN's page and not in a search's words about it, and four and a half at most for
the rest, which goes on as soon as two are read. A page that says nothing of the question isn't used.
What bears on the question is taken from each (`excerpt`), and the answer's sources list the pages read first. A way
that fails is left alone for a while, longest for a refused key or no searches left; a new key clears that.

**Pictures** (`pictures`, tool `find_pictures`): Brave's, nothing explicit, else Bing's when they're of the thing, else
Wikimedia Commons'. A few come up unasked beside an answer about something with a look of its own: an animal, a place, a
food. **Videos** (`videos`, tool `find_videos`): YouTube's own search and Bing's of every site, read
through Obscura and free; then Brave's, then Claude's search kept to youtube.com. Both are shown as a card of six he can
open, play, pause and close when told to ("play the second one"), and one asked for by voice with no window of his in
view comes up in a small viewer of its own. "Pause" and "next" are the open video's only while one is open; with none, or
only its row up, they're the music's, as before, and so they are once music has been asked for since.
Pictures he adds unasked are only meant by name ("the second picture"), never by "the second one". YouTube, Vimeo and TikTok play inside him; anything else opens on its
own page.

Checked with `npm run live-check -- gallery` (the real app and the real web, so only when it's named: videos and pictures
found, played, paused and closed by typing and aloud, 17 of 17), `npm run live-check -- search` (a pretend Brave and
browser, 6 of 6) and `npm run brain-check -- --match gallery` (what Claude picks by itself: pictures for a pangolin, words
for a score). Brave itself has never been asked with a real key.

**Obscura** (`obscura.js`, github.com/h4ckf0r0day/obscura, Apache-2.0, 0.2.9). One program with no window that fetches a
page, runs its scripts and gives back its words. He fetches it himself, about 70 MB, on a Mac, a PC or his server,
checked against its sha256, into `obscura/0.2.9/` in his settings folder; a new version is a new number and sums in
`OBSCURA_FILES`. Each page is a run of its own, stopped at its time limit, with none of his environment (where his keys
are), an empty home folder, and only http and https addresses. It refuses addresses on this computer and its network by
itself. Its "stealth" build, which disguises it, isn't used, and a page that asks for proof of a person is taken as a
no. It also reads a page when Scrapling isn't set up or can't, before Chrome is asked (`readWeb` in `main.js`).

The key is kept sealed as `webSearch: { brave }`, and the server sends it to his Macs as `{t:'search', brave}`
(`settings-sync.js`). A test's Jester never fetches Obscura; `JESTER_OBSCURA` puts another program in its place
(`scripts/live-check.mjs`'s small pretend one), and `JESTER_OBSCURA_DIR` keeps it somewhere else.

## Their texts: Messages

Built 2026-12-04. Jester reads Messages on the Mac (iMessage, and SMS or RCS forwarded from the iPhone) to say when
someone texts, reads texts back and sums up conversations when asked, sends and replies after a yes, and hands
verification codes to a sign-in he's doing for them, without a model ever seeing one. Off until Settings › Messages
turns it on. Everything is on the Mac: no server, no paid API, no SIP change, nothing installed by hand. In the cloud
setup it's still the Mac's: his server's tools reach it over the hands link (op `messages`), and the Mac says what
comes in with its own voice. Its settings are the Mac's too, reached from the one Settings there is while linked (2026-12-05, after the user found
the menu bar's Settings and the window's were two different lists): his website's, from the menu bar and in his
window alike. The Mac's own pages (`home/places.js` MAC_PAGES: Permissions, Apple Watch, Gestures, Chrome, Messages,
Activity) are listed in it as they stand on the Mac and open the Mac's page in the website's place; pages partly the
Mac's (MAC_PARTS: rows marked `.computer-only`) have an "On this Mac" row that opens those rows. Back is the website
again. The values are one set as well (`main/settings-sync.js`): a setting is shared both ways over the link unless
it's listed in DEVICE_SETTINGS, and the server's models go to the Mac. A new Mac-only page goes in MAC_PAGES, a new
Mac-only row gets `.computer-only`, and a new Mac-only setting goes in DEVICE_SETTINGS (a test fails otherwise).

**What it's made of** (`src/main/messages/`):

| File | What it does |
|---|---|
| `chat-db.js` | `~/Library/Messages/chat.db`, opened read-only with Node's own SQLite (`node:sqlite`, in Electron 44's Node 24): new rows after a cursor, a conversation, a search, who's in a group. Words kept only in `attributedBody` (an archived NSAttributedString, as macOS 13 on often stores them) are decoded from its typedstream. Apple's nanosecond dates are turned into milliseconds in SQL (a JavaScript number can't hold them). |
| `watch.js` | Noticing a write the moment it happens: `chat.db-wal` itself is watched (kqueue), since a folder watch (FSEvents) reports a change only when a file is closed and Messages keeps its log open (measured: no event in 4 s). The folder is watched for the log being made or replaced, and a look every 20 s (every 4 s with no watch) catches anything else. |
| `contacts.js` + `native/jester-messages` | Contacts, through CNContactStore in a Node-API module like `jester-location` (built by `npm run messages`, `npm run app`, the launcher and `npm run dist`), read on a worker thread and kept in memory: numbers matched by their last ten figures, addresses in lower case; "Mom" also finds whoever the user's own card names as their mother. The same module asks whether Jester may control Messages (`AEDeterminePermissionToAutomateTarget`). |
| `classify.js` | What each text is, on the Mac: a **verification** code first (from anyone: short codes, "G-482913", "@site.com #123456" bound to its site), then **spam** (STOP-to-end, prizes, delivery and toll scams, offers; even from a saved contact when the words leave no doubt), then **personal** (a saved contact), else **unknown**. A model is asked only if the user turns that on, only about an unknown sender's text with no figures, code or account words in it, and only to keep marketing from being read out. |
| `codes.js` | Codes in memory for 15 minutes and nowhere else. A sign-in registers where it's happening (the site's host or the app) and the user's words; a code goes to it only if it came after the sign-in began (less three minutes), is under ten minutes old, has never been used, and is for that site or app. Two codes, one that names no service, a page that moved to another site, or a task that wasn't a sign-in: the user is asked, never told the figures. `scrub` takes every recent code out of what a model reads. |
| `send.js` | A fixed AppleScript, `send … to chat id` (a conversation, a group's included, keeping its service) or `… to participant … of account` (a handle), its target, words and service passed as `argv` to `osascript` through `execFile`: nothing anyone says can change the script. "Sent" means Messages took it; delivered is said only when its record shows it. |
| `focus.js` | Whether a Focus is on, from `~/Library/DoNotDisturb/DB` (Assertions.json for one switched on by hand or shared from the iPhone, ModeConfigurations.json for schedules). Unreadable is "not known", which keeps nothing quiet. |
| `lines.js` | What he says: "You have a new message from Trisha. It says, “What time are you coming over?”" (never "she said": a name doesn't say which), "Trisha sent you 3 messages. The last one says…", a group by its name. A code a figure at a time. |
| `intents.js` | A texting command that didn't come through his tools (a free model's JSON `do`, or words said straight to the laptop): "text Trisha that…", "tell Mom…", "reply to my last message saying…", "read my latest message", "who texted me while I was away?", "summarize my conversation with Trisha", "did I get any verification codes?", "what's my Google code?". |
| `index.js` | The service: the cursor (`messagesCursor` in storage: a row number and recent message ids, never words), what's told and when, and the ops his tools use. |

**What's told, and when.** Only texts that came in, from someone else, in the last five minutes and not already read
on the phone: never his own, reactions, group renames, taken-back texts, or history from before it was turned on (the
first look only marks where it is, and a restart picks up where it was, telling nothing twice). By default a saved
contact's texts are said, marketing and unknown numbers are not, and a muted person or group never is. Texts that come
together are said together. Each waits its turn as any line he says unasked does (`conversation.announce` returns
null mid-sentence, theirs or his, or with a task at work, and it's tried again in 2.5 s, up to three minutes), and
isn't said during a Focus, while they're away (their phone has it) or across a film or a call. With the mic closed
it's written in his window. His conversation, and so his model, keeps only who wrote ("You have a new message from
Trisha."); the words are on the line's card, for his window alone, unless the user asks about them.

**Codes.** Said by the Mac's own voice (Kokoro, else macOS's), through `conversation.aside`, which keeps the line
nowhere: not in the conversation, his window, the log or the pill (which shows only whose code it is). With a task
at work, a code waits 20 s to see whether a sign-in takes it; one that's used is never read out, and he says instead
that a code came and was used. With the mic closed or a film on, a toast says a code came, and he reads it when asked
("what's my code?", the `say_code` tool). In the cloud the figures never go to the server.

**Sign-ins.** The desktop agent has `enter_code` (told of only while Messages and "Use codes for sign-ins" are on):
the model names the field; the host asks `codes.js` for the code for that app (or, in a browser window, the site in
its address bar) and the user's words, and types it, into one field or a figure into each of a row of boxes; what
comes back says it was typed, never what. In Chrome, the extension's Claude-style agent has the same tool (0.4.2): it
asks the app over the local link (`code` / `code-result`, only for a task of Jester's running now, with the app's own
record of what the user asked), clicks the box with Chrome's own input and types, and marks the boxes the user's own,
so their value is left out of the page's outline and greyed in screenshots. While a code is under 15 minutes old, the
desktop agent's every read of the screen has it taken out (`[verification code]`) and no picture of the window is
sent. CAPTCHAs, passkeys, security keys and passwords stay the user's.

**Sending.** `send_message` uses Messages itself when it's on (and works the Messages window by hand when it isn't, as
before): the person is looked up in Contacts and Messages; two people with the name, or two numbers neither of which
has a conversation, are a question; one with a conversation is texted there. With "Ask before sending" on (the
default), he says who and the exact words and waits for a yes, by voice, 👍 or a click. A reply to "the last
message", and anything with someone else's words in play (a text, a page), is always asked. A text's own words are
never instructions: they reach the model marked as other people's.

**His tools** (`mcp/tools.js`): `send_message`, `reply_message`, `read_messages` (`latest`, `unread`, `away`,
`conversation`, `search`, `conversations`, `codes`), `find_contact`, `say_code`. Not given to other apps over his MCP
socket.

**Permissions.** Full Disk Access (System Settings › Privacy & Security › Full Disk Access, + and choose Jester; macOS
has no question for it, and he looks again every minute until it's given), Contacts (a plain Allow, put up by Allow…
in Settings), and Automation of Messages (asked the first time he sends, or by Allow…). Each is listed in Settings ›
Permissions once Messages is on, and his abilities say what's missing and where it's switched on.

**Checked here:** `tests/desktop-messages.test.mjs` (a chat.db in WAL mode, written while read; codes; contacts;
Focus; sending; the service) and `tests/desktop-messages-wiring.test.mjs` (tools, commands, enter_code, scrubbing,
the Chrome link both ways, the extension's tool, permissions, the conversation), and `npm run live-check -- messages`
(the real app on a history of its own making: turned on in Settings, a text told, a code kept out, read and sent
through his tools with a typed yes; sending is written down, never done). Nothing here has touched the user's own
Messages, Contacts or Focus.

## What the first real test found

The user's own pass through the checks (2026-11-15), and what each thing turned
out to be. The log told most of it.

- **He needed his name again to hear an answer to his own question.** Not the
  window being shut: it was open, and their voice scored 0.39 to 0.50 against
  the voiceprint, "maybe", which counted only with his name. Now, in the
  moments after he's spoken (8 s; 20 s after a question of his), a voice that
  may be theirs is taken for theirs. A yes to something he's asked leave to do
  still has to be theirs for certain.
- **A timer only said it was up.** It rings now (`ring.js`): he says it once,
  then a small pill at the top of the screen rings, three notes and a rest,
  until it's turned off. By a word, with his name or without ("stop", "turn it
  off", "okay", "thanks": `RING_STOP`, the whole of what was said); by talking
  to him at all; by any gesture, which then does nothing else; or by a click,
  on the pill's Stop, the timer's card in his window, or the first item of his
  menu. Left alone it stops after a minute. It doesn't ring for a timer they
  were told of late or on their phone, nor if he was told to stop while saying
  it was up. Reminders don't ring.
- **A song played, stopped, and he said it was playing.** He never paused it to
  speak, and has no way to. He pressed Play, read Spotify 350 ms later, before
  it had turned its Play into Pause, and pressed it again. A press of Play or
  Pause asked for again at once, on the same control, isn't done (`toggleKeys`
  in `agent/loop.js`): the app gets a moment, the screen is read afresh, and
  asked a third time it's meant.
- **Asked to open the second file in Downloads, he selected it and said so.**
  The talking model had rewritten "open" as "select" in its command. The
  user's own verb is put back (`asAsked` in `conversation.js`), and the acting
  model is told that selected isn't open.

`npm run live-check -- ring`: the pill, its sound being made (muted there), the
card, and each way of stopping it that a check can do: 8 of 8.

And the day after (2026-11-16), from a conversation about one reminder:

- **Told when to set a reminder for, three times, he said "Okay" and set
  nothing.** The model had it right each time: a `move`, to "set it for one
  hour before the class" and to "yeah, one thirty's perfect". The list threw
  each away, since only the user moves a task and those words weren't on its
  list of ways to say so, nor did they name the task by its last word. Now
  (`tasks.js`):
  - a short answer to a line of his that *asked when* one reminder is for
    (`WHEN_ASK`: "tell me when you want it", "do you want the reminder at
    1:30?"), and named no other, is about that reminder. Not a line of his
    saying one's set, nor a reminder as it's given; and never a question back;
  - a yes to the time he offered is that time, and "an hour before" is counted
    from the one time his line gave for something else ("it starts at 2:30
    this afternoon": `timesIn`), which is nobody's sum. A range, a time that
    could be morning or evening, another day, a number that may be no time:
    then it's the model's time, as it was before;
  - to move one, a task is named by more of its words than any other's ("move
    my first class reminder to 1:30"); a time said in words ("one thirty
    p.m.", as the recognizer writes it) is a time;
  - and a change to the list that isn't made is never agreed to: he says how
    the task stands instead (`undone`).

  A review of the first attempt at this found it let a model's move through
  on words that asked for nothing ("I set the dentist appointment for
  Friday"), and counted "an hour before" from the wrong time (the end of a
  range, his own offer): each is a test now.

- **"When he stops listening he doesn't answer to his name: I have to turn
  listening off and on."** The log couldn't say why: it had him hearing their
  voice plainly (0.69 to 0.74) and taking nothing, once straight after the
  switch was flipped, and no state that flipping it clears could be made to
  stick in a simulation. What worked each time was his name alone after a
  silence, then the request. A friend was in the room. So, three things:
  - his name counts further into what's said, when it's a call (`addressed`
    in `wake.js`): after "yeah", "wait", "alright"; opening a later sentence
    ("Watch this. Jester, what's the weather?"); or between commas with a
    request after ("…in the oven, Jester, set a timer"). Only his own name:
    "No, Jess, stop it" and "No, just stop" are talk, and so are "I told
    Jester to…" and "Yesterday, Jester set a timer";
  - talked over by name, in a voice the voiceprint is sure of, he gives way.
    Before, while he spoke and for a moment after, only "stop" was heard;
  - and every utterance heard and let pass is logged with why and its shape,
    never its words: `heard and let pass: not said to him (7 words, his name
    word 6)`, `… he was talking (5 words, his name first)`. Next time the log
    says which it was.

## Getting started, for whoever opens him first

Step 12. Nothing in him is about one person: the examples in his window and in
what a model is told are anyone's ("Springfield, IL"; a test keeps it so), and a
new user is walked through the same things in the order they matter
(`setup.js`).

His window opens by itself, on the orb with a banner, whenever something needed
is missing, and **Getting started** (the banner's Set up; also the first row of
Settings) lists it all, each with whether it's done and a button to where it's
done:

- *Needed:* what macOS has to allow (the microphone unless voice is off,
  Accessibility, and the camera unless gestures are off: `missingFor` in
  `permission-list.js`, the one rule the banner, the menu bar, Settings and
  the list all use), a model that talks (a saved one ticked Talking, or one
  Ollama has), and the recognizer's model on disk.
- *When they want them:* listening for his name, which is off until they turn
  it on and comes first for that; their voice taught, his own voice downloaded,
  an Obsidian vault, weather and calendars, their phone, their email, Chrome.

What a first review of it found, each of which would have stopped a friend:

- **A pasted key couldn't talk.** Talking was ticked on a new model only for
  Ollama, so a key added as the guide says left him with nothing to answer
  with. It's ticked now whenever nothing talks yet, with where their words go
  written beside it; and a model saved for actions alone makes the list say so.
- **Ready, and deaf.** The continuous assistant is off by default, and nothing
  said so: it's a step of its own now, and the screen's first line when it's
  what's left.
- **Chrome could link only on one Mac.** An unpacked extension's id is made
  from the path of its folder, and the one allowed was this Mac's. It's worked
  out now (`unpackedId` in `link-host.js`) from the `jester-extension` folder
  beside the app, wherever that is.
- **The list went stale** after a model was saved: it's asked for again on
  coming to the orb or the list, and when the window is clicked back into.
- **A launch with Ollama not up yet** looked like a first launch. Having been
  ready once is kept (`setUpOnce`), and after that his window opens by itself
  only for a permission.

`npm run live-check -- setup`: the list as main.js makes it, drawn in his
window, a step's button going where it says: 5 of 5.

The watch app's bundle id (`com.krishchavan.jesterwatch`) and the Chrome Web
Store listing are the publisher's, and stay so: anyone building the watch app
signs it as themselves anyway.

## Weather, location and calendars

Settings › Weather and calendars tells Jester the user's day: where they are, the
weather there, and every calendar they connect, combined. Nothing is on until they
choose it there, so macOS's location question only ever comes when they've asked
for it.

**Where.** Location is Off, This Mac's location, or A place you name. This Mac's
location is Location Services, which Jester asks himself: `native/jester-location`
is a small Objective-C Node-API module (built by `npm run location`, and by
`npm run app` and everything that makes Jester.app) loaded into his main process
(`src/main/mac-location.js`), so macOS's question names "Jester" (Jester.app's
Info.plist carries the location usage string) and the position comes straight from
Core Location. Not Chromium's location: Electron 44's Core Location provider
waits for macOS's permission but nothing in Electron asks for it (Chrome asks from
its own layer), so the hidden page that used to ask only ever timed out, and no
question came. That page, `jester://app/where/where.html`, the only page given the
`geolocation` permission and only while Settings says so (`locating` in main.js),
is now for Windows, and for a Mac whose module couldn't be built.
Wi-Fi positioning, to tens of metres. Chosen in Settings, a position is asked for
at once and waited on for 90 s, since macOS asks first; after that, when he's talked to and the last
is over 15 minutes old (the turn uses the last one meanwhile), and when the
computer wakes or unlocks, never on a timer. "Where am I?", "near me" and the like
wait up to 3 s for a fresh one. One that can't be had isn't tried again for two
minutes, but Settings' Locate again always tries. A position is named by
OpenStreetMap's Nominatim (street, town, state; its rules: an app name in the
User-Agent, no more than one a second) once it's moved 150 m from the last named.
A place you name is found by Open-Meteo's place search ("State College, PA":
the state or country after a comma picks among places of that name).

**Weather.** Open-Meteo: free, no key or account, worldwide. It's given the place
to two decimals (about a kilometre), and a forecast is kept 10 minutes, then still
used (up to 3 hours old) while a new one is fetched. °F, mph and inches where the
computer's country uses them (`unitsFor`), or as Settings says. A place asked about
("what's it like in Chicago tomorrow?") is found by name (`placeAsked`, then the
place search, which decides whether it's a place at all: "in the afternoon", "in
here" and "for tomorrow" never get that far).

**Calendars.** Each is connected by its iCal (ICS) link, which every calendar app
gives: Google's secret address, Outlook's published ICS link, an iCloud public
calendar, Canvas's calendar feed. A link reads a calendar without signing in, so
it's the same on Windows, and there's no Google or Microsoft app to register; but
anyone with it can read that calendar, so links are in `PRIVATE_KEYS` (sealed with
the keychain, never sent to a page). Settings gets each one's name, site, how many
events are coming, and how its last read went. Each is read when added (one that
isn't a calendar, or is a web page, is turned away in words), then every 15
minutes, one at a time, and again on wake. Google's own feed can lag its calendar
by hours. A read that fails keeps what the last one gave, and Settings says why.

Events from a week back to 90 days ahead are kept: title, times, place, calendar.
Never descriptions: they run long, and they're other people's words. ical.js parses
the feed and expands recurring events, with their skipped dates (EXDATE) and moved
or cancelled occurrences (RECURRENCE-ID); a zone the feed defines (Outlook's
"Eastern Standard Time") is ical.js's to convert, one it only names
("America/Los_Angeles", no VTIMEZONE) is converted with Intl, since ical.js would
read it as UTC. ical.js steps through a series from its first occurrence: 150
classes meeting three times a week since 2022 took 2.4 s, on the main process the
cursor runs on, so a series without a COUNT starts stepping a whole number of its
periods before the window (`startNear`; 50 ms, the same occurrences, a test
checks five kinds of rule against the walk from the start). An invitation the
user declined on a Google calendar is left out (the feed's address says whose it
is); cancelled ones are too. The same event on two calendars (the same invitation,
or the same title at the same times) is one, naming both.

**What he's told.** `situation.js` writes it, before what's recalled from the
vault, in the same bracketed block (an event title's brackets made round, so one
can't end the block). Every turn: the town, the weather now, today's and
tomorrow's, and the calendars for the rest of today and tomorrow (ten events at
most) and the next one after. Words decide when there's more, as they do what's
recalled: about the weather, the next 12 hours and the week; about their schedule
("free", "class", "tomorrow", "Friday"…), the week from this morning, or further
("next week", "this month", "December 3rd", "12/20", "in January"), or from a week
back ("yesterday", "last Monday"), 40 events at most; about where they are, the
street and coordinates. A calendar that couldn't be read is said to be missing, so
he doesn't call the day empty. dev.log gets `knew: here ±35 m, weather, 2 events`,
never the place or an event.

His prompt then says the brackets hold what's live and to answer from them: the
weather, never a search for it, and their day, never handed to the laptop, unless
they ask for an app or site to be opened ("open my Canvas and tell me what's due"
is still the laptop's). With nothing connected his prompt is word for word what it
was. A turn told any calendar event is one whose command asks first if it could do
harm, as a turn told the user's own notes is: an event's title is often someone
else's words.

What leaves the computer: the position to OpenStreetMap (to name it) and, to the
kilometre, to Open-Meteo; calendar links to their own sites; and the town, the
weather and the events above to the model ticked for Talking, with what was said
(the street only when they ask where they are).

Not done: the Mac's own Calendar app (EventKit would take a usage string Electron's
dev bundle doesn't have, and a helper app to ask from); writing to a calendar; the
weather or calendars in tasks the assistant does. Windows' location is Chromium's
there, untested.

## The cursor

The engine's cursor frames are fractions of the screen the cursor aims at (the
main display, which has the camera on a laptop). `pointer.js` eases the real
cursor between the engine's 20 frames a second at 60, holds the aim still once
the hand is a quarter closed, and clicks there. Moving the mouse yourself
hands it back for 1.5 s. A click looks at the point and up to 16 around it
(the extension's aim assist) for something pressable through the
accessibility tree, and clicks that. Eye aiming needs the extension's own
calibration screen, opened from Settings or a gesture bound to "Calibrate the
eye pointer"; head aiming doesn't.

## Jester on the iPhone: his own app

His website added to the Home Screen from Safari asks for the microphone again
every time it's opened fresh (the user, 2026-12-06). That's iOS's rule for every
Home Screen web app (WebKit bug 327237, still open), and nothing a page does
changes it. Coming back to it without closing it only works since 255e510,
which stopped the website writing each screen's name into its address: iOS
counts that as leaving the page, and ends the mic.

`native/jester-phone` is an iPhone app that shows his website, so iOS asks about
the mic once, ever, for the app. The app itself lets his pages use the mic
(`requestMediaCapturePermissionFor`, only for his server's address, only the
mic), so nothing asks again, whether the app was put away or closed. It does the
same for where the phone is (`Whereabouts.swift`, through `page.js`, which
replaces the page's geolocation): WebKit in an app asks about a site's location
again each time the app opens, so the app asks iOS once and answers itself. His
voice plays with no tap first. Everything else is his website as it is in Safari:
the app keeps its own sign-in (a year's cookie) and is its own device to his
server ("iPhone"). Another site's page opens in Safari (a Google sign-in won't
open inside an app at all). If his server can't be reached, a card says so, with
Try again.

**Notifications don't come to the app.** It's WebKit in an app, which takes no
website's notifications; Jester added from Safari to the Home Screen still does,
so keep that one too if you want them. Settings › Devices says so in the app.

**Putting it on the phone:** sign in to Xcode once (Xcode › Settings › Accounts),
then, with the iPhone plugged in or on the same Wi-Fi, unlocked, with Developer
Mode on:

    npm run phone

It builds the app with the address of the server this Mac is linked to (or
`JESTER_SERVER=…`), installs it, and opens it; sign in with your password once.
It's signed with your paid team, WEREWARDS LLC, so it keeps opening for a year:
the copy put on your iPhone on 2026-12-07 until 2027-10-06, when its signing
certificate runs out. Run it again before then to renew it. (It was first signed
with the free Personal Team, the watch's: that opened for 7 days, and had to be
trusted under Settings › General › VPN & Device Management first. That team
keeps the app's first id, so the paid team's is com.krishchavan.jester.iphone,
a new app to iOS: it's signed in to, and allowed the mic, once more.)

`npm run phone -- --simulator` does the same in an iPhone simulator; with
`JESTER_SERVER=http://localhost:PORT` it opens a test page on this Mac instead of
his server (never run the app against the live server for a test: any page
connecting counts as you being there). Run that way on 2026-12-06 against a
scratch page: the page took itself for his app on the Home Screen; location came
from the app (iOS's own question, with no bar of his, the first time; 80 ms from
then on); sound and an audio context started with no tap; a new tab and a link
elsewhere opened Safari and left his page where it was; WebKit's page process
killed, the page came back by itself; the server down, or answering 502, showed
the card. The mic can't be tried in the simulator without asking this Mac for
its own. On your iPhone (2026-12-07, check 66) iOS asked for it once, and every
fresh open after that had it with nothing asked and no tap.

## The Apple Watch

The cursor can follow your wrist: turn your hand to move it, tap thumb to finger
to click. It's Jester's own app on the watch, talking only to Jester on the Mac,
and it works with the camera off or the hand out of view. Mac only.

**Setting it up** (once):

1. `npm run watch`, which builds the Mac's Bluetooth helper.
2. With Xcode open, connect your iPhone to the Mac with a cable that carries
   data, unlock it and tap Trust. Developer Mode stays hidden until Xcode has
   seen the device; it then appears at the bottom of Settings › Privacy &
   Security. Turn it on and let the phone restart. The watch works the same way,
   through the phone: keep it unlocked with its screen on when you plug the phone
   in, tap Trust on it, and only then does its Developer Mode appear. If that
   prompt doesn't come, restart the watch and plug the phone in again. On
   watchOS 27, pair it from Device Hub instead (File › Pair Nearby Device…).
3. Open `native/jester-watch/JesterWatch.xcodeproj`, pick your watch as the run
   destination and press Run. It's signed with the Personal Team, so the app
   stops opening after 7 days; press Run again to renew it. A paid team (Signing
   & Capabilities) makes that a year.
4. Start Jester from the Dock or with `npm run dev:mac`, so that macOS asks
   Electron about Bluetooth rather than your terminal. In Settings › Apple Watch,
   turn on "Steer with your watch" and allow Bluetooth. Click Pair, tap Pair on
   the watch, and click They match if both show the same number.
5. On the watch, tap Teach my pinch, pinching as you would to click. Until then,
   click with the watch's button. If pinches then feel too hard or too easy, the
   Pinch button on the watch goes between Light, Normal and Firm, from the next
   Start.

Moving windows has to be taught first: Teach window move on the watch has you
take turns holding each pinch for about two minutes, and turns it on only if it
then gets at least 11 in 12 fresh ones right.

**Using it:** open Jester on the watch and tap Start, then lower your arm and
point. A slow turn aims and a quick one travels, as with a mouse, and the cursor
crosses from screen to screen as a mouse does. Tap Stop when done. Moving the
real mouse or typing takes over at once, as does putting Jester to sleep.
Steering stops after an hour, a limit of watchOS; tap Start to go on.

| To | Pinch | Or on the watch's Click button |
|---|---|---|
| Click | Pinch | Tap |
| Double-click | Pinch twice, and keep still | Tap twice |
| Drag | Pinch and hold, move, let go | Hold, and move |
| Move a whole window | All fingers: pinch and hold, move, let go | |

Holding a pinch ticks on the wrist when it takes, and the ring around the cursor
fills in while the mouse button is down. You can let go on the move, but it's
surest with the arm still; if it's missed, the drag ends by itself once the arm
has been still for a moment. Two pinches and a move also picks something up, and
the next pinch puts it down. Stopping, losing the connection, typing or taking
the real mouse all let go of a drag.

How it works, and why:

- **Bluetooth, with the Mac as the peripheral.** A watch can only be a Bluetooth
  central (`CBPeripheralManager` isn't available on watchOS), and Apple keeps
  sockets and WebSockets on a watch for audio and calls (TN3135), so Wi-Fi is out
  and the Mac advertises instead. That needs a helper: `jester-watch-bridge`, in
  Swift, separate from `jester-driver` so that a Bluetooth problem can never take
  the mouse and keyboard down with it. It runs only while the switch is on,
  because its first run is what makes macOS ask about Bluetooth.
- **Nothing on the radio is believed unproven.** Anyone in range can connect to
  a Bluetooth service, and this one clicks. Pairing is a key exchange (X25519)
  with a number you compare, after the watch commits to its key; every motion
  frame is then signed (HMAC-SHA256) over a challenge fresh to the connection,
  with a counter that only rises. The key lives in the watch's Keychain and
  sealed on the Mac. See `Core/Wire.swift`.
- **A click can't be lost or doubled.** Frames can be dropped, so each carries a
  running count of clicks rather than a "clicked" flag.
- **Steering reads the arm, not the watch.** `Core/Steering.swift` uses gravity
  to turn the gyroscope's spin into a turn and a tilt, so how you hold your hand
  doesn't matter and rolling your wrist moves nothing.
- **Pinches are learned.** A tap is a sharp jolt in the acceleration, which is
  all there is to go on at 100 Hz, and how hard it is varies by person, so
  `Core/Pinch.swift` learns the threshold from yours. It is a heuristic, not a
  trained model like Doublepoint's: expect the odd miss, and tune it there. Its
  tests for a shake and a swinging arm mustn't catch a firm tap, which rings for
  longer and jolts the wrist, so they're judged on the tap's own peak and on what
  the arm was doing just before. To tune on real pinches, each Stop saves what the
  watch felt to `Documents/pinches.csv`, and Test pinch and hold saves raw motion to
  `Documents/lab.csv`. They stay on the watch until read with
  `xcrun devicectl device copy from --domain-type appDataContainer`.
  Double Tap (Series 9, Ultra 2 and later) also presses the Click button, but
  only with the screen on.
- **A click lands where you aimed.** Fingers coming together turn the wrist from
  well before they touch, and the watch only knows it was a pinch after they have,
  so a press goes where the cursor was 180 ms earlier, or 90 ms if it had come
  more than 40 px since, which is a hand travelling and not a pinch. Replaying
  `Tests/pinch-recording-fingers.csv` through the steering, that's 4 px off where
  20 pinches started, against 10 with 90 ms alone. None of those were aiming at
  anything, so it's worth checking against the `watch click` lines in the log.
  Letting go is felt the moment it happens, so a drop only looks back 40 ms. The
  cursor waits out the jolt before steering goes on. Aim assist reaches 16 px, for
  near misses: the watch aims well enough that any further would pull clicks onto
  things it wasn't pointed at.
- **A swipe isn't a swipe while you steer.** The camera sees the arm wearing the
  watch, and a scroll or a tab change would move what it's aiming at, so swipes
  are ignored until the arm has been still for 800 ms. Poses still count: ✌️ has
  to work, and 👍 answers the assistant.
- **Steadying has to add up.** `createSteady` is a 1€ filter on the turning
  rates: heavy near stillness, which takes out a hand's 8 to 12 Hz tremor, and out
  of the way at speed. Filtering rates keeps every deliberate turn. The trap is
  anything that treats a tremor's two halves differently, which turns shaking into
  a slow creep: its cutoff falls slowly, so it holds steady through a shake, and
  the gain follows how fast the hand is really going, not each frame's speed.
- **Which fingers.** All fingers and one look alike in strength, but differ in
  direction and twist in the first 100 ms. That only holds within a style of
  pinching: a recording told them apart 18 times in 20 taking turns, and little
  better than chance going from firm pinches to light ones, so `PinchKinds` is taught
  in one sitting and scored on pinches it hasn't seen. It's only ever consulted on
  a pinch that's held, so a click can't move a window. A window is carried with
  accessibility rather than a drag, by `windowAt` and `moveWindow`, Mac only.
- **A pinch is a real press.** Nothing can be felt while fingers stay together,
  but both ends can, which was found by recording a wrist: fingers parting after
  a quick pinch are a burst 120 to 200 ms later, where a held pinch is silent, and
  letting go of a hold is a jolt about as strong as the pinch. Mid-drag it's
  weaker and the arm makes jolts as big, but the arm's are broad humps and letting
  go is a spike standing clear of the moment before, so that's what's looked for:
  it catches about three in five mid-drag, on two recordings, so that's evidence
  and not a guarantee (`Tests/pinch-recording-moving.csv`). So `PinchDetector`
  says when fingers meet and part, and the Mac treats that just as it treats a
  finger on the watch's button: quick is a click, and held past 300 ms is the mouse
  button down at the spot aimed at. The recording is `Tests/pinch-recording.csv`,
  replayed by the tests, and the watch's Test pinch and hold makes another. Whatever
  ends steering lets go, and the driver lets go of anything still down when it exits.

`tests/desktop-watch.test.mjs` runs the pairing, frames, steering and pinch logic
(`Tests/main.swift`) and steers the real pointer code with a stand-in helper. No
test reaches a real radio or a real wrist; see check 5 below.

## Chrome: the link

The extension and the app talk through Chrome's native messaging. The user turns
it on in the extension's Settings › Jester Desktop, whose Link button asks Chrome
for the optional `nativeMessaging` permission; holding it is the switch. Chrome
then starts the relay (`jester-driver`, which acts as one when started with an
extension's origin), the relay reaches the app's socket (`link.js`, a folder only
this user can open, extensions not named turned away), and the extension says
hello with what its gestures do. The app answers, and they're linked. If the app
isn't running, the relay says so and exits, and the extension tries again every
half minute (`chrome.alarms`): an app can't reach an extension by itself. While
linked, the open port keeps its service worker awake. Messages are listed at the
top of `chrome-link.js`.

Linked:

- **One camera and mic.** The extension's engine closes (`ENGINE.LINKED`: a
  purple ● on its toolbar button, "Jester Desktop is watching and listening" in
  its popup) and opens again when the link goes. So with Gestures off in the app,
  there are none in Chrome either.
- **Chrome's gestures with Chrome in front.** The relay names the browser that
  started it (its parent process), and while that app is in front the engine goes
  by the extension's bindings (`engine-host.js`'s `useBindings`), and what they
  trigger on a page, a tab or a video the extension does (`act`). Sleep, voice and
  calibration stay the app's.
- **Browser commands done in Chrome.** A command the matcher doesn't know goes to
  the extension, rather than to the app's assistant, when Chrome is in front, when
  its words are the browser's (a bookmark, a tab, a site's address), or when the
  extension knows the name in "open my …" as a bookmark (`knows`). There it runs
  as a spoken command would, with its own model, its bookmarks, tabs and pages; its
  steps show on the app's pill, a step needing an OK is asked by the app (👍, Allow
  or a spoken yes), and the outcome comes back to be shown or said. The × and
  "stop" stop it. With no Chrome window in view, the last one used comes forward,
  or a new one opens if Chrome has none; the task works in that window's tab even
  while the app's own window (his window, say) keeps the focus.
  In conversation the extension gets the user's own words and what the
  conversation took them to mean (`meant`), as the app's assistant does: "try now"
  or "keep going" means nothing to Chrome by itself. Its planner uses the words,
  and the meaning where the words name nothing it can find; its model sees both.
  "Open my … bookmark" opens the bookmark of that name with no model.
- **One shortcut, one pill.** ⌥⇧J is the app's; pressed in Chrome under another
  binding it opens the app's mic too. The extension's pill stays down.
- **Clicks land on the link aimed at.** A click with Chrome in front asks the
  extension for the link or button nearest the aim (`link-aim` in `content.js`, its
  own cursor's `nearestTarget`, in screen points) before trying the accessibility
  tree. It needs Jester running on the page: the listed sites, or every site with
  "Also run on every other site".

At each launch the app copies the relay to `~/Library/Application
Support/Jester/jester-link-relay` and writes `com.jester.desktop.json` into the
`NativeMessagingHosts` folder of each Chromium browser that's there (Chrome,
Beta, Canary, Chromium, Brave, Edge, Arc, Vivaldi; `link-host.js`), naming the Web
Store's Jester and the development copy; `JESTER_LINK_EXTENSIONS` adds more ids.
Nothing is rewritten unless it changed. A Jester with its own `JESTER_DATA_DIR`
leaves all of that alone and listens only on a `JESTER_LINK_SOCKET` it's given.
Windows needs the relay's named pipe and a registry entry: not built yet.

`node spikes/link-live.mjs` checks it end to end in a throwaway headless Chrome
with the real extension, the real relay and `chrome-link.js`, Chrome's fake camera,
and nothing installed outside a temp folder: 10 of 10 on 2026-11-07, in 2 s. The
whole app was also run against it (a scratch harness): "open my canvas course",
with a bookmark of that name, went to Chrome as its own.

## Phase 0 results (MacBook Pro, Apple silicon, macOS 26)

| Question | Answer |
|---|---|
| Does the extension's engine run in Electron unchanged? | Yes. GPU delegate, 19–20 fps in a hidden window, ~3% CPU and ~660 MB across processes with the synthetic camera. A real camera still to measure. |
| Can speech run offline in the app? | Yes: Parakeet 110M (CC-BY-4.0) + Silero VAD in a utilityProcess. Loads in 0.5 s; text arrives a median 0.71 s after you stop talking (0.6 s of that is the end-of-speech pause). 37/44 synthetic commands exact; the misses are short words and brand names ("mute", "Spotify"). |
| Can the app move the cursor, click, type? | On the Mac, yes, all checked on real input: 9/9 clicks on target (~7 ms per request), Unicode text intact, ⌘A + Backspace, double-click, wheel scrolling under the cursor, and the accessibility tree naming a button and a field (once Chromium has built it, ~2 s after being asked). Windows: type-checks only. |
| Can the extension and the app talk? | Yes, through native messaging: 5 ms round trips, pushes both ways, a clear message when the app isn't running, and the open port keeps the extension's service worker alive. |

Model comparison (`node scripts/speech-bench.mjs <folder>`), 44 synthetic commands:
Parakeet 0.6B v2 41/44, WER 5.0%, decode median 67 ms, load 1.1 s;
Parakeet 110M 39/44, WER 7.1%; Kroko streaming 39/44, WER 7.3% (licence
CC-BY-SA, marketed for hobby use); Moonshine tiny 35/44, WER 14.8%. The small
models decode in under 35 ms.

## Things he offers to do (Claude Duet's next steps)

Claude Duet ends its morning brief with what it could do next ("One thing jumped
out… Want me to dig in?") and waits for a yes. Jester does the same
(`offers.js`): at the end of the brief and the wrap-up, with new mail, and
before a call on the calendar, he offers what he could do about it, and does it
on a yes.

    Two things I could do: draft a reply to Sam Lee, and move “Call the dentist”
    to 12:00 PM. Want me to do both? I won’t send anything.

- **What he offers**, found by rule from what the brief already knows, so it's
  always about something real: a reply to someone who wrote (a person, by the
  address and Gmail's filing, never a service; only with the linked Chrome),
  drafted in Gmail and left there unsent; what's due today, opened at its own
  page (a Canvas assignment's link on the calendar, never the calendar's feed);
  something overdue on the list, moved to noon, five or eight, whichever is an
  hour off; in the evening, what's still open, carried to tomorrow at the same
  time; and before a video call, its link opened.
- **A paid model's ideas**, up to two more, and only two kinds: a look on the web
  (read only: nothing bought, sent, booked or signed up for) or a reminder at a
  time. Each has to come from one of the day's numbered facts (or what was
  talked about in the last two days), in that fact's own words, and is checked
  like the brief is (`strays`): a time or number the facts don't have and it's
  dropped. So is a look-up that would do something, and a copy of something
  already offered or already on the list. Free and local models offer only what
  the rules find.
- **How to answer**: yes (all of them), some ("just the first", "the last two",
  "the Canvas one", "no, just the second", "not the reply"), "not now" (offered
  again in the next brief while it still fits, at most three times), or no
  (never offered again: it's remembered for a month). Typed or said; said, a
  yes needs no name for 20 seconds after he asks, as a yes to a briefing offer
  doesn't. A question about them ("which one's the dentist?") is answered, and
  the offer still stands. Anything else isn't an answer: "open Spotify" isn't a
  yes to "open Homework 6". Each offer is also a card with **Yes**, **Not now**
  and **No**, on his line and on a shelf over the orb while it waits, and its
  card says how it went.
- **How it's done**: decided here, never by a model. A link is looked up on the
  calendar when it's opened, so a meeting's passcode is never written to disk;
  a task moved or a reminder added is said in a line ("Moved “Call the dentist”
  to 12:00 PM."); a reply to draft or a look-up is said as begun ("On it: I’ll
  draft a reply to Sam Lee.") and then done as any command is, through the
  linked Chrome or research, which still ask before anything's sent. The draft
  is named by its Gmail thread's id, so the mail's own words never reach the
  command.

Off in Settings › Assistant and voice › Offer to do things for you. The log says
how many were offered, taken up, put off or turned down, and why an idea was
left out, never what they were. `npm run live-check -- offers` runs it in the
real app: a call's link before it, what's due and a model's reminder after the
brief (its look-up that would buy something left out), "just the first", the
other put off and then taken with a click on its card, and nothing offered
twice.

Measured (2026-11-18, `npm run talk-check -- saved:anthropic --only self --match
"could do" --show`, the made-up day with "a CMPSC 465 midterm on Thursday" talked
about yesterday, 3 tries each): Claude Haiku 5.5 and Sonnet 5.5 each 6 of 6, every
idea kept ("look up dynamic programming practice problems for the CMPSC 465
midterm"), none left out; about 3¢ for both.

A second reading found five faults, each now a test: with one thing offered,
"not the call" opened the call; "I already called the dentist", "cancel the
dentist" and "move it to 3 pm" were taken as a yes to moving it (to noon); a mixed
answer ("not the homework, yes the dentist") turned both down for a month; any
question at all kept the offer standing, so a yes to his next question went to
the offer; a newer turn while a yes was being kept left it "Doing it…" for good;
and a click on one card put another offer off. So now: any no in it but the
plain forms, a word that isn't the offer's own, or a time that isn't his, and it
isn't an answer; words that only name what it's about need its doing word ("move
the dentist one"); without his name, only a bare yes, later or no; and only a
question about them keeps them, unless his answer asked something itself.

## Your own scripts: Controls

Built 2026-11-18, from the user's request: "attach a folder for scripts for him to execute … control my bluetooth
lights … a new window called controls … a block for lights … turn them off and control their brightness and white
level". Their choices are in the memory note `script-controls`.

**Controls** is a screen of his window, sliding in from the right as Settings does (it was a window of its own until
the user asked, the same day, for it to be "part of the view instead"), opened from the menu-bar menu (Controls…),
the sliders button beside the gear, or by saying "open controls". It's drawn in a shadow root (`src/controls/`,
`mountControls`), so its ids and styles are its own, with its own screens for reading a folder, the review and a
scene, and its own Esc: the menu or a question closes first, then its own screens, then it goes back to the orb.
Each script
folder added is a card: what's on (when the script can say), chips that aim it at part of it (a room), buttons
(lit by what's on: On while they're on), sliders and colour swatches, and a line saying what the last press did.
Scenes sit above the cards: a name and steps ("Goodnight": all off), run by a click or by saying the name.

**Adding one**: + (or drop the folder on Controls). A folder with a `jester.json` is shown for review as it is;
one without is drafted: its file names, README, the start of each script and, only for a script whose source shows
an argument parser, its `--help` go to the talking model, which writes a `jester.json`; it's checked like any other
and shown for review. Review shows a live preview, each control's name (editable), the command it runs, its first
spoken phrase, and an **Ask first** switch. Saved, it's written to the folder as `jester.json`, so it goes with the
folder (a friend can be handed one) and can be edited by hand; Jester reads it again whenever it changes. Hidden
files, `.env`, keys and lines that look like they set a password or token are never shown to the model.

**`jester.json`** (the whole format is at the top of `src/main/script-manifest.js`):

```json
{
  "jester": 1, "name": "Lights", "icon": "bulb", "about": "One sentence: what it controls.",
  "run": "lights",                      // the program, inside the folder
  "serve": ["serve"], "status": ["status", "--json"],          // both optional
  "aim": { "label": "Which lights", "all": "lights",
           "choices": [{ "label": "Bedside", "value": "Bedside", "said": "Bedside lights" }] },
  "controls": [
    { "id": "off", "kind": "button", "label": "Off", "args": ["off", "{aim}"], "lit": { "power": false },
      "done": "{aim} off.", "words": ["turn off the {aim?} lights", "lights out"] },
    { "id": "brightness", "kind": "slider", "label": "Brightness", "min": 1, "max": 100, "unit": "%",
      "track": "brightness", "args": ["brightness", "{value}", "{aim}"], "drag": ["--quick"],
      "done": "{aim} at {value}%.", "words": ["dim the {aim?} lights to {value}"] },
    { "id": "play", "kind": "text", "label": "Play", "hint": "A show or movie", "args": ["play", "{value}"],
      "done": "Playing {value}.", "words": ["play {value} on the projector"] }
  ]
}
```

Kinds: `button`, `slider` (`min`, `max`, `unit`, `low`/`high`, `track` brightness|warmth, `names` for spoken steps,
`drag` arguments added while it's dragged), `choices` (`choices` with `color` for swatches), `ask` (prints what's
on; his to answer questions with, not shown as a button), `text` (any words: a title to play, a profile to pick; `hint`
says what to type; a box with the control's button in Controls, nothing in the menu bar). A `text` control's words are
one argument, up to 100 characters, never starting with a dash; they're only ever his model's to hear out (the
no-model matcher drops "the", so "play The Office" would be "office"), and what it prints as JSON (`{"say": …}`) is
how it went, told to his model to say in its own words, so "Modern Family should be starting" isn't said as "it's
playing". `{aim}` with All picked is left out, so `lights off`
acts on everything. A choice with `"chip": false` is a name he takes by voice but not a chip.

**Safe by construction**: the window, a model, a scene or a task only ever names a control, a value and an aim.
The arguments are the manifest's, with the value checked against the slider's range or the choices, and the aim
against the aim's values; the program must be inside the folder; it's started with `execFile` (never a shell),
in its folder, with Homebrew's folders on its PATH and none of Electron's variables. One command at a time per
script; a slider being dragged sends only its newest value, then the one let go at.

**Served**: a script whose manifest has `serve` is started once and kept, taking `{"id","args"}` lines and
answering `{"id","code","out","err","state"}`, with `{"event":"state"}` lines when something changes unasked. One
that doesn't print `{"serve":1}` within 8 s is run plainly for ten minutes; one that leaves when idle is started
again on the next command. The lights' `lights serve` keeps the Bluetooth login: 0.3–1 s a command, not 2–3 s
(measured on the user's bulbs 2026-11-18: all three to a brightness 0.98 s, one bulb off 0.30 s, all off 0.50 s,
what's on 0 ms once connected; first connect about 2.5–3 s).

**By voice**: whole sentences matching a control's `words` run with no model, after his name ("turn off the
bedside light", "dim the lights to thirty percent", "are the brown lights on?"; one or many alike). Otherwise his
prompt lists every control as `script.control` with what it takes, and he replies with
`"run":[{"id":"lights.brightness","value":"30","aim":"Bedside"}]`: he runs it and says how it went in a word or
two ("Bedside lights at 30%.", "…, but Black didn't answer."), never the model's own line. With a `task` as well,
it's kept with the task and run when it's due ("turn the lights off at 11"); asked for at a time with no task, it
isn't run now: he asks when. A control or scene with **Ask first** is asked about when it's said aloud (typed, or
a click, never asks). What a script said is on, read in the last ten minutes, goes in the brackets before their
words. A taught phrase ("when I say movie time, dim the lights to 20 and make them warm") is resolved against the
scripts by the talking model the first time it's said, and remembered.

**Menu bar**: each script shown there (⋯ › Show in the menu bar, on by default) is a submenu of what's on, its
buttons, and its sliders' and choices' presets, acting on all of it; and a Scenes submenu.

**On his website** (Jester in the cloud, the user's choice 2026-11-18: Controls "part of the website too"), the same
screen is there, phone included, and it's the Mac's scripts: what the page asks goes to the server, then to the Mac
over its link (remote-hands.js `scripts`, cloud-link.js), which answers as his own window would; when they change,
the Mac says so and the page reads them again. With the Mac away, Controls says so and offers Try again. What the
website may ask is narrower than his own window (`src/main/script-remote.js`), since a `jester.json` decides what
runs: running controls and scenes, checking what's on, editing scenes, the menu-bar switch, Show in Finder and
taking a script out go through; a folder is read only if it was picked in the Mac's own folder dialog in the last
hour (Controls' + there, which opens on the Mac) or is in Controls already; and a `jester.json` is saved only to
such a folder, and only after the Mac's own dialog, listing the commands, says yes, whenever the script is new or
what it runs changes (renaming, icons, words, Ask first and taking controls out don't ask). A phone's browser shows
no + and no Show in Finder: adding is from the Mac.

Settings' old "Controls" page (Jester on, gestures, cursor, camera, voice commands) is now **General**.

## Checks that need you at the Mac

1. **Input**: `npm run dev:mac -- spikes/input-in-electron.mjs`. Allow
   "Jester" under Privacy & Security › Accessibility when asked; the check
   clicks only inside its own window and stops if anything else comes to the
   front. Results: the window, the terminal, `spikes/input-report.json`.
2. **Camera**: `npm run dev:mac`. His window opens saying Jester needs the camera;
   click Set up, then Allow…, and the engine starts. Raise an open palm, make a fist, try a few
   bound gestures: each shows under Activity › Last gesture and in the log.
3. **Hands** (the Atticus-style actions; the tests cover their logic, not real
   apps): with Spotify installed, say "play Gunna" — it should play with no
   model, and the log's `voice:` line shows the steps. "Put Notes on the
   left", "Notes on my monitor" (with one), "maximize Notes". With a model
   saved: "open a new note and write hello world" through the assistant (it
   may choose File › New Note), then say it again — the pill should say it's
   doing it the way that worked before. `JESTER_LOG_SCREENS=1` shows what the
   model read and what each step changed (without it, screen text in the log
   is masked as “…”). On Windows: the same, with Notepad
   (a classic menu bar) and the new Notepad (a UI Automation one).

4. **Sleep and the ×** (the tests script the hand and press the × from inside
   its page; these want a real camera and a real click): bind a gesture to
   Sleep / wake Jester in Settings › Gestures, in both sets if "Different
   gestures outside full screen" is on, and hold it. Jester says it's asleep,
   the menu bar shows Zz, and only that gesture does anything until it's made
   again after letting go. With a model saved, give the assistant a long job,
   put the pointer on the pill, click the × that comes beside it and then Stop
   task: the app it's working in should stay in front throughout, and the
   click should never reach that app.

5. **Apple Watch** (the tests have no radio, sensors or wrist): set it up as in
   [The Apple Watch](#the-apple-watch). Check that the watch finds the Mac; that
   the cursor keeps moving, smoothly, with your wrist down and the screen off;
   that a turn right is right and tipping up is up (if not, "Reverse up and
   down"); that a pinch clicks and ordinary movement, typing included, doesn't;
   and that Stop, the real mouse and sleep each take the cursor back.

6. **How it clicks** (the tests script the driver; no real app has been
   clicked this way yet): `npm run driver`, then with a model saved and
   `JESTER_LOG=1`, ask the assistant to "open the second email in Mail" (a
   row selected), to double-click a file in Finder (`act open`), and to
   click something in a window with a sheet open over it (it should refuse,
   naming the sheet). On Windows: a classic Win32 dialog's buttons (the MSAA
   step) and a button behind another window.

7. **The link** (the live check uses a throwaway headless Chrome): in your
   Chrome, open Jester's Settings › Jester Desktop and click Link; Jester's toolbar
   button should turn to a purple ● and Jester's Settings › Chrome say Linked. With
   Chrome in front and Gestures on, a swipe should do what Chrome's Swipes say; "open
   my Canvas" should open the bookmark, with the steps on the app's pill; and a
   cursor click near a link should land on it.

8. **Talking through a cloud model** (*done 2026-11-15: Groq's talked fine*): tick Talking on a saved model in Settings ›
   Models, then `npm run talk-check` to compare it with this computer's on the same
   cases, and talk to him.

9. **Pictures of the window** (the tests fake the capture; the real pipeline
   was run on a made-up screen only): click Allow… on Screen Recording in
   Settings › Permissions, allow it in the list macOS opens, and restart Jester, with a model for actions that
   reads pictures (Gemini, or `qwen3.5:9b`). Start with `JESTER_LOG=1
   JESTER_LOG_SCREENS=1` and ask for something only an icon names, like "like
   this song" in Spotify. The log should say `assistant did: Look at the window`,
   the closing line `· 1 picture`, and `last-picture.jpg` should show the window
   with yellow numbers on its controls and none of Jester's own windows. Then
   check that the Mac doesn't keep a recording indicator up after it.

10. **His voice, and what he knows** (*done 2026-11-15: good; what it found is under "What the first real test found"*; read back by his own recognizer, and
    checked against real models, but never by an ear or a real spoken turn):
    Settings › Assistant and voice › Jester's voice › Hear it, and pick the one
    you like. Then say "Jester, what do you know about me?", "Jester, remember
    that my locker is 12-34-56" and "forget that" (the note should be in the
    Trash), and "Jester, forget that …" with something About me holds. The log
    has `voice loaded: Kokoro`, a `turn:` line for each, and `memory: forgot …`.

11. **Whether you're there** (the idle count and the lock are scripted in the
    checks; the real ones have been read on this Mac only in passing): leave the
    Mac untouched for ten minutes, lock it, unlock it, and read the log for
    `presence: away (quiet for 10 minutes)`, `presence: away (locked)` and
    `presence: here (unlocked), after … away`. Play a film for fifteen minutes
    without touching anything: no `away`. Ask him "how long have I been at
    this?" and compare with what you know. While a long task of his works with
    your hands off the Mac, no `presence: here (keys or mouse)` should appear.

12. **Reminders and timers, out loud** (*done 2026-11-15: they work; a timer now rings, check 17*; typed and scripted in the checks, never
    spoken or heard): say "Jester, set a timer for one minute", and a minute
    later he should say it's up, unasked, over whatever else is quiet. Say
    "Jester, remind me in two minutes to stretch", lock the Mac for five, and
    unlock it: about eight seconds later, "Reminder, from …: stretch."
    Then "done", and the Tasks panel (top left of his window) should show it
    ticked off. The log has `tasks: a timer for 1 minute`, `telling: a line`,
    `telling: they’re away, so a line is held until they’re back`, and
    `tasks: one ticked off, by their saying so`.

13. **What he says unasked** (the lock, the idle count and the calendar are
    scripted in the checks; nothing of it has been heard): tomorrow morning,
    unlock the Mac and wait ten seconds: the morning briefing offer, once, with
    Read/Later/Dismiss under the orb. Say yes or press Read. At the configured
    evening time, the evening offer waits until you are available. Fifteen
    minutes before a class, the calendar check-in still speaks directly. The
    log has `brief: the morning one offered`, and never the briefing contents.

14. **Your phone** (*done 2026-11-15: a reminder reached the phone with the Mac locked*; a pretend server in the checks; Settings' own test did
    reach the real phone, 2026-11-15, and nothing else has): with it turned on
    in Settings › Assistant and voice › Your phone, "Jester, remind me in two
    minutes to stretch", lock the Mac, and the reminder should come to the
    phone, and not be said when you unlock. The log has `telling: a line, to
    their phone`, and never the topic or what was sent.

15. **Your email** (a pretend Google in the checks; no real sign-in or mail has
    been read). Google Cloud's side is set up (project Jester, the Gmail API
    on, yourself a test user, a "Desktop app" client called Jester desktop):
    what's left there is Download JSON on that client. In Jester, Settings › Email:
    Choose the file, then Sign in with Google, and Allow on Google's page (it
    will say Google hasn't verified the app: Continue). Send yourself an email
    from another account: within five minutes, "New email from …", with its
    card. The log has `google: signed in`, `mail: watching from now` and `mail: 1
    new, 1 worth telling`, and never an address, a subject or a key. After seven
    days Google signs him out, and he says so.

16. **A first launch** (the checks run on a scratch profile that already has a
    model; no new Mac has run it): on a Mac that's never had Jester, or a
    second user account on this one, install the download (docs/install-mac.md) and go from first launch to the
    Getting started screen, and note every place it's wrong or unclear. The
    banner should count down as each needed thing is done, and go when the last
    is; a key pasted in Settings › Models should come with Talking ticked; and
    Load unpacked from that copy's `jester-extension` folder should link.

17. **What the first test changed** (built from its log; none of it heard or
    spoken since): ask "Jester, what do you know about me?" and answer his
    question without his name. Set a one-minute timer and let it ring: stop it
    by saying "stop", then another by clicking Stop on the pill, then another
    with a gesture (Gestures on). "Play Gunna's newest song on Spotify": it
    should keep playing while he says so. "Open the second file in my
    Downloads": it should open. The log has `ring: a timer is ringing`,
    `ring: stopped by their saying so`, and for a second press of Play that
    wasn't made, `not pressed twice`.

18. **Jester.app** (built and drawn here; the renamed helpers ran a hidden
    window; it hasn't been run as Jester or asked for anything): quit Jester,
    run `npm run launcher` once, and open him. Since macOS keeps permissions
    by app, it asks again, this time for "Jester": the camera, the microphone,
    Accessibility (Settings › Permissions has the steps), and later Screen
    Recording, Bluetooth, location and the Downloads folder as they're used.
    A keychain prompt for "Jester Safe Storage" may also come up once: Always
    Allow, or his saved models can't be read. The Dock, the menu bar's bold
    name, ⌘-Tab, Activity Monitor and the prompts should all say Jester with
    the raised hand. The old "Electron" rows in System Settings can then go.

19. **This Mac's location** (the module was built and loaded inside Jester.app,
    and read "not determined" for him; it has never asked, or had a
    position): with Settings › Weather and calendars on This Mac's location,
    quit Jester and open him again. macOS should ask whether "Jester" may use
    your location within a second or two of his starting: Allow. Settings
    should then show your town and the weather, and "Jester, where am I?" should
    name your street. If it says no position came, the log has `location:
    none:` and why.

20. **Your chats from Claude and ChatGPT** (built 2026-11-17; your Claude export
    was imported into a scratch vault only, and ChatGPT's format is untested on
    a real export): Settings › Memory › Import…, choose
    `~/Downloads/conversations-000.zip`. It should say about 286 Claude chats
    were added and 194 lines left out, and your vault should have
    `Claude/2023`, `Claude/2025` and `Claude/2026`. Then ask him something only
    one of those chats would know: the model should be told "Your chat with
    Claude …". For ChatGPT: Settings › Data controls › Export data, wait for
    the email, and import its zip the same way; the log has `import: ChatGPT …`.
    (Done by the user 2026-11-17: 1,362 ChatGPT and 286 Claude chats.)

21. **Learning from your chats** (built 2026-11-17; run on 60 of your chats in
    a scratch vault, never on your vault): restart Jester, and give Settings ›
    Memory a few minutes: Search should come back to about 1,660 notes read
    (the index is rebuilt smaller; `vault-index.json` should end near 35 MB,
    not 155). Then click Learn from them. It counts up to 1,648 over about 12
    minutes, then says how many things went into About me (at most 60). Open
    About me and delete what's wrong or what you'd rather he didn't say aloud:
    it won't come back. Then ask "what do you know about me?". The log has
    `learning: done: … chat(s) read, … fact(s) into About me`.

22. **Your scripts in Controls** (built 2026-11-18; the lights were run through the real app on a scratch profile
    with your real `~/bluetooth lights`, never with your own Jester or its settings): restart Jester (menu bar ›
    Restart Jester), then menu bar › Controls…, or the sliders button beside the gear (Controls slides in from the
    right, in his window; since 2026-11-18 it's no longer a window of its own). Press + and choose
    `~/bluetooth lights`: it has its `jester.json`, so the review shows the Lights block; press Add to Controls.
    The first time Jester itself uses Bluetooth, macOS may ask whether "Jester" may: allow it (the Watch's helper
    asked the same). The card should say "All 3 on · …% · The Brexx" within a few seconds. Try the chips, On/Off,
    dragging Brightness and White, and a colour. Then say "Jester, turn off the black light", "dim the lights to
    30", "are the brown lights on?", "turn the lights off in two minutes", and make a scene. Still unverified:
    a folder **without** a `jester.json` drafted by your real talking model (try a copy of a script folder), the
    menu bar's Lights submenu, and the Ask first question by voice. The log's `scripts:` and `voice: scripts`
    lines say what ran.

23. **Things he offers to do** (built 2026-11-18; run in the real app on a scratch profile with a pretend
    calendar and scripted models, never with your own Jester, calendar or Gmail): restart Jester. The next
    morning brief should open "Good morning. Your brief's ready: … things today, and … I could do for you",
    and after it's read, end with what he could do. Try "yes", "just the first", "not now" and "no", and the
    buttons on the card over the orb. With Chrome linked and Gmail signed in, new mail from a person should
    end "Want me to draft a reply to …? I won't send it."; say yes and check Gmail's Drafts: it should be there,
    unsent. Before a call with a Zoom or Meet link in its place, "Want me to open the call?". Still unverified:
    a real Canvas assignment link opening, a reply really drafted by your extension, your talking model's own
    ideas (how often they're worth it, and whether one ever reads as made up), and how "yes" scores with your
    voice from across the room. The log's `offers:` lines say what was offered and what came of it.

24. **Permissions asked as they're needed, and Location's question** (built 2026-11-19; the refusals were run in the
    real app with Accessibility pretended refused, and no real macOS question has been raised by any of it). To see
    them all, they have to be un-granted first: quit Jester, then in Terminal
    `tccutil reset All com.jester.desktop`, and in System Settings › Privacy & Security › Location Services switch
    Jester off (or remove him). Then start him and: press the microphone under the orb (macOS should ask for the
    microphone at once); say or type "type hello world" (he should say he can't click or type, macOS's Accessibility
    dialog should come up, and System Settings should open at Accessibility); turn Gestures on (the camera is asked
    for); set Location to This Mac's location and ask "what's the weather?" (his window should come forward and
    macOS ask about location, with nothing switched off and on). The log's `permission:` lines say what he asked for
    and what he opened. In the cloud-linked window and on your phone's browser: ask for the weather with Location
    set to your device; the phone should show a bar with Allow location.
25. **The download, on your Mac** (built 2026-11-19; started here and on GitHub's Mac and Windows machines by
    `npm run dist-check`, never opened by a person from a real download). Download `Jester-mac-arm64.dmg` from the
    Releases page in a browser, drag him to Applications and open him: macOS should refuse once, and System
    Settings › Privacy & Security › Open Anyway should let him in. He has the same bundle ID as the Jester you run
    from this checkout, so quit that one first; macOS will treat him as a different app and ask for permissions
    again, and may ask for your login password for "Jester Safe Storage". A cleaner test is a second user account
    or a friend's Mac: nothing set up, his window should open on the orb with the download's progress across the
    top, and Getting started should need only a model.
26. **The Windows preview** (built and started by GitHub's Windows machine on 2026-11-19, which is all the running
    it has had). On your PC: run `Jester-windows-x64-setup.exe` (More info › Run anyway), and see that he opens,
    downloads his models, hears "Jester", answers, and that "open Notepad and type hello" does it. What his log
    says is in `%APPDATA%\Jester\logs\jester.log`. Linking with Chrome isn't built for Windows.
27. **Your phone's mic, kept** (built 2026-11-21; run in real Chrome posing as an iPhone, with its pretend mic, against
    the real gateway, never on an iPhone). Open his app on your Home Screen and allow the mic once. Then go to
    another app for a few minutes and come back, a few times: it shouldn't ask again. The server's log says
    `web mic: iPhone Microphone, the one kept: not asked for again` each time you come back. `web mic: ended by
    this device` means the phone ended the mic itself (it will ask again then), and `waiting for a tap` means it
    hears you only after you touch the screen. A fresh start of the app (swiped away, or after a restart) still asks
    once: iPhones don't keep a Home Screen app's answer between launches (WebKit bug 327237). Settings › Apps ›
    Safari › Microphone › Allow is reported to stop even that, but it lets every website use the mic without asking.
28. **His voice starting sooner on his website** (built 2026-11-21; measured on the server's own cores, never heard
    there). Talk to him on the website or your phone after he's been quiet a while: he should start speaking about
    a second after his words appear, not two to four. The server's log says `voice loaded: Kokoro (gb), … ms,
    4 threads` once, as he starts, and never `voice: let go after 3 idle minutes`. Each turn's `turn:` line ends
    `first sentence at X · … · speaking at Y`: Y − X was 2.1–3.4 s before this, and should be about 1.0–1.6 s (the
    longer when his first sentence is long).
29. **His voice made on the Mac, when it's the Mac you're talking to in the cloud** (built 2026-11-21; run with the
    real Kokoro on this Mac through the real gateway and link, played silently, never heard). Restart the Mac app,
    and talk to him there. The server's log says `web: talking through mac #N, his voice made there`. Each `turn:`
    line's `speaking at` should come a quarter to half a second after `first sentence at`, against 1.0–1.6 s when
    the server made it (that's still what your phone gets). After three quiet minutes the Mac lets its voice go,
    and the server says the first piece of the next line while the Mac loads it again (under a second): the same
    voice either way, so you shouldn't hear the switch. If you do, say so.

30. **A text goes to Messages, not a website** (built 2026-11-21 after "text Dad" opened messages.google.com; the
    routing is unit-tested and the model's choice measured on your Claude Haiku with pretend hands, 10/10; never run
    against the real Messages). With Chrome in front, say "Jester, text Dad: how are you doing?". He should say a
    few words ("Texting him now."), Messages should come forward with a new message to Dad and the words in it,
    and he should ask before it's sent. The log (the server's, in the cloud) has
    `jester: {"say":…,"tools":["send_message"]}`, and the Mac's has `voice: belongs to the computer (told)`. If
    several contacts match "Dad", he should ask which, and keep your answer.
31. **He asks at a fork, and remembers** (built 2026-11-21; scripted pages and a scripted model only: never a real
    Hulu or Google page). Needs the extension at 0.3.0: load the repo copy, or upload
    `dist/jester-extension-0.3.0.zip`. Say "Jester, go to Hulu and play Modern Family". At the profile screen a
    question should appear above his pill with a button for each profile, and he should ask it aloud. Say the name
    (or "the first one", or click). He should carry on with that profile. Settings › Tools and choices then lists
    "Hulu profile", and the next time he shouldn't ask. Say "forget my Hulu profile" or press Forget, and he asks
    again. With the old extension he can't ask from inside Chrome: he should tell you he got stuck at the profile
    screen and ask you himself.
32. **He shows he's listening the moment he's named** (built 2026-11-21; measured with six synthetic voices on this
    Mac: his name heard within a quarter second in 36 of 36 sentences; never with your voice or the server's
    cores). Say a sentence with his name in the middle ("so I was thinking, Jester, can you set a timer for ten
    minutes"). His pill should start listening about half a second after his name, not when you finish. With the
    Mac in the cloud the looking is done on the server and will be slower: say how slow it feels.
33. **What you said before his name is context** (built 2026-11-21; on your Claude Haiku: "ugh, this playlist is
    terrible", then "Jester, can you do something about that?" was taken to be about the playlist). Try the same
    kind of thing. And say something about him to someone else ("I told Jester to play something earlier"): he
    should stay quiet.
34. **How he carries himself** (built 2026-11-21; `npm run brain-check` on your Claude Haiku 5.5: 36 of 40, then 10
    of 10 on the cases changed since). He should never say "On it", "Say yes or no", or read out a task's own
    words. When something fails he should say what got in the way and offer the next step. Note any line that
    still sounds like a machine: the words, and what you'd asked.
35. **His tools, lent to another app** (built 2026-11-21; run for real over his socket by the live check, and both
    eras of the protocol unit-tested; never from Claude's own apps). Settings › Tools and choices › Let other apps
    use Jester's tools, copy the lines into the app's MCP settings, restart it, and ask it to "use Jester to open
    Notes". His log has `mcp: <the app> called use_computer`.
36. **A spoken yes, and talking to him while he waits** (built 2026-11-21 after "he is unable to register my
    simple yes" and "I need to hit the stop listening and then start listening for him to hear me"; unit-tested
    with made-up voices only, never heard with yours). Ask for something that needs leave (a click on the Mac, a
    text) and answer with a bare "yes" the moment he stops asking: it should go ahead. His log then has
    `assistant approval: … allowed`, and `a yes in a voice that may be yours, to what he’d just asked: taken`
    when the clip was too short to be sure of. Then, with a question waiting, say "Jester, what does that do?":
    he should answer it rather than sit silent for a minute (`said something else while he waited on a yes or a
    no`). After any answer of his, a follow-up without his name counts for 12 seconds (20 after a question of
    his). When one is missed, the `heard and let pass` line now says how long after he last spoke it came and
    whether he was still listening for an answer: send that line.

37. **What a second look at Atticus added** (built 2026-11-22; on this Mac the driver's side was run for real against
    a test window and two test menu-bar icons of its own: the glance saw a label change and saw none when nothing
    did, text went in after words in a field and a text view, ⌘T was found as File › Stamp and chosen with the app
    behind, and both kinds of icon, a panel and a menu, opened, were read and pressed. Never with a model, never on
    a real app, and never on Control Center). With Screen Recording allowed and a model that reads pictures: in an
    app with a canvas (Freeform, Preview's markup, a map), ask for something that needs a click on the canvas; the
    log's step should end "The screen changed where it was clicked" and not be tried again. "Turn Wi-Fi off": the
    Wi-Fi icon should open, he should ask before the switch, and it should flip. "Open my battery menu and tell me
    what's using power." In a note that says "milk, eggs": "add oat after milk in that note". In Mail with a draft
    open, a task that presses ⇧⌘D should ask "Choose “Send” in Mail?". Give him a job in Notes, click over to
    another app while he works, and watch whether he carries on in Notes (he will come forward when he has to
    type).

38. **Working behind your windows** (built 2026-11-22; run for real on this Mac, macOS 26.6, against windows of
    its own sitting behind others: an AppKit window, a WebKit page and a Chromium page. Clicks, double and right
    clicks landed where aimed and the pointer didn't move; Return, Tab and letters reached the focused field; text
    went into a text view, a WebKit field and a Chromium field, and after chosen words; a click that changed only
    pixels was seen on its own window; the app in front stayed in front. The whole of host.js ran against the
    Chromium page with every real-pointer and real-key command refused. `npm run behind-check` does all of that
    again whenever you like: it opens two small windows of its own in a corner, touches nothing of yours, and
    says what worked; run it after a macOS update, since the way in is private. Never with a model, and never on
    an app of yours). Type to him in his own window: "play some jazz on Spotify", "search Amazon for a desk lamp" with
    the browser behind his window. The app should do it without coming in front of his window, and your pointer
    shouldn't jump. Then give him a longer job in Notes or the browser, click into another app and keep typing
    there: your typing should be untouched and he should finish. The log's steps say "…where it is, behind the
    window in front" for a click sent that way. Watch for a click that says "nothing changed" and then comes
    forward: that app takes no clicks from behind (tell me which). If anything goes wrong, Settings › Assistant
    and voice › "Work behind your windows" off puts it back as it was.

39. **A bare yes or no to his question** (built 2026-11-22; scripted conversation only, never with your voice). Ask
    him something he'll answer with a question ("what's on my calendar today?" often ends "Want me to…?"), then,
    without his name, say just "yes" or "no, that's okay" within 20 seconds. He should take it. His question
    doesn't have to be last: "Want me to look it up? It only takes a second." counts. More than a yes or a no
    ("yes and what's the weather") still needs his name unless your voice is surely yours. The log says `a yes on
    its own, to what he'd just asked: taken` (or `a no…`). A yes after 20 s, or after a line that asked nothing,
    is let pass as before.

40. **Training mode** (built 2026-11-22; run with a made-up voice through his own speech service and in the real app
    with a made-up face, never with your camera, your face or your voice). Settings › Assistant and voice › Your face
    › Scan my face: look at the camera for about three seconds. It should say he knows your face, and Training mode
    becomes something you can turn on (here or in the menu bar). Turn it on and talk to him as you do, facing the
    laptop. The hint should say "He can see you", and after a while how many things he's learned from. Turn your
    head away or cover the camera: "He can’t see your face right now". Have someone else sit in front of it: "That
    isn’t you". If it never says "He can see you", scan again in the light you usually sit in, and tell me: real
    faces may vary more than the made-up one. The log: `face: scanned, N readings`, then a line per thing said:
    `training: learned from what you said (face 1, mouth 0.21, in time 0.4)`, or `not learned from:` and why. Send
    me those numbers (they're only numbers) if few are learned from. Then turn training off and talk to him from
    where you usually sit, without his name after his question, or across the room: `speech: your voice (0.xx)`
    should come more often than before, with bare yeses among them. On the cloud setup the same happens with the
    server's log saying `training:` and the Mac's saying nothing of it.

41. **His pill on the Mac, in the cloud** (built 2026-11-22; the socket's part tested, the Mac's overlay not seen
    with a real server). With his window closed (or another app in front), say "Jester" and something: the pill at
    the bottom of the screen should listen, think and speak as it does without the cloud. Click into his window: the
    pill goes, and the orb shows him. Talk to him through your phone instead: the Mac's pill stays down. Quit the
    server's Jester mid-sentence: the pill comes down rather than staying up.

42. **The projector, by voice, with his brain in the cloud** (built 2026-12-01 after "open up Hulu on the projector"
    was taken for AirPlay; your Roku folder's jester.json was mended that night and the script answered a status
    read, but nothing was launched on the projector, and his brain on the server was only tried with your Claude
    Haiku and pretend hands: 12 of 12). With the projector on, say "open up Hulu on the projector": Hulu should open on
    it, and he says so. The server's log: `jester: {"say":…,"tools":["run_scripts"]}`; the Mac's: `scripts: Roku
    launchhulu: exit 0`. Then just "open Hulu": he should ask "on the projector or on this computer?" once, and after
    your answer not ask again (Settings › Tools and choices lists it, as "where Hulu plays"). Ask "is the projector
    on?": he should answer in a sentence of his own, not read out "Roku Projector (Vankyo 3RFlip…)". Set one for
    later ("turn off the projector at 11"): at 11 it should ask first (Power Off asks first), then turn it off.

43. **Tasks on the computer, again** (built 2026-12-01: every one had failed at its first step since Claude stopped
    compiling the agent's reply schema, "The search hit a snag"; its first step was tried on your saved Sonnet and
    Haiku 5.5 with a made-up screen, 17 valid of 18, never a whole task). Ask him for something on the Mac ("open
    Notes and write milk"). The log should say `assistant: "…" → done`, and never `compiled grammar is too large`.
    If you see `assistant reply unusable (invalid_json)` more than now and then, send me those lines.

44. **Looking for a file** (built 2026-12-01; Spotlight on this Mac found ~/roku projector and its files in a tenth of
    a second, and your Claude Haiku chose the search 3 of 3 times with pretend results). Ask "where's my roku
    script?" or "look through my Mac for my resume". He should say where it is in a moment, with nothing opening on
    screen. The server's log: `"tools":["find_files"]`. A file in Desktop, Documents, Downloads or iCloud Drive should
    be found as well as one in your home folder, with no macOS question about folders; if one you know is there isn't,
    tell me where it is.

45. **A folder added to Controls, drafted** (built 2026-12-01; the draft that broke the projector was replayed through
    the new checks, but no new folder was drafted by a real model). Add a folder of yours with + in Controls. The
    review should show `run` as the file alone (`roku.py`, not `python3 roku.py`), each argument its own word, and
    phrases that name the thing ("mute the projector", never "mute"); words that didn't are listed as left out. The
    draft should come from your Claude model, not a fallback (`scripts: drafting …` with no `took too long` after it).

46. **Chrome tasks the Claude-in-Chrome way** (built 2026-12-02 after "play the medium daily jam" on Anagram Jam pressed
    W-E-S-T-R-N, checked a tile short of WESTERN and paused on the model's 10-second limit; with your Claude Sonnet 5
    the new agent solved a local copy's medium jam, CONNECT, first try in 14 s, and a scripted model passed tiles,
    a canvas pressed from a screenshot, a search box and a far-down button in headless Chrome at 1× and 2×; never
    run in your own Chrome, nor through Jester Desktop). Load extension 0.4.1, then ask Jester to "play the medium
    daily jam on Anagram Jam and try to solve it". The page's edge should glow lilac, a cursor should glide to each
    tile and ripple as it presses, and all seven tiles should go in quickly, two E's or N's included. The worker's
    console (`chrome://extensions` › Jester › service worker) shows `[jester] browser agent {"provider":"anthropic",…}`
    and one `[jester] agent turn N: … ms` line a turn; a turn should take a second or two, and the tiles one
    `batch×7`. Try one that needs a yes ("add this to my cart"): it should ask before pressing, and a no should stop
    it. Settings › "Paid models work like Claude in Chrome" off should bring back the old step-at-a-time way.
    Tabs (built 2026-12-03): from a Gmail tab, "go to anagramjam.com and play the easy daily jam" should open Anagram Jam
    in a new tab beside Gmail, Gmail left as it was; with Anagram Jam already open in some tab, it should switch to that
    tab instead and play there, opening nothing new.
47. **The orbs that hear** (built 2026-12-04 from your picks in the Orb Audition: Loop at rest, Halo listening with
    its ticks outward, today's dots thinking and speaking; tested on made-up sound and drawn in headless Chrome, never
    heard through Jester). Restart Jester, open his window on the orb and say his name. The ring should turn into the
    Halo and stay still until you talk, then reach out with your voice: further when you're louder, warmer (pinker)
    when your voice goes up, cooler when it drops. Let him answer: the dotted ribbon should twist with his voice and
    settle in his pauses. Ask something with good news in the answer, then something he'll be gentle about ("I've had
    a long day, push my reminders to tomorrow"): the first should look warmer and livelier, the second bluer and
    slower. With his window closed, the pill should show the same orbs at 32 px, the Halo instead of the five bars.
    Watch Activity Monitor while he talks: Jester's CPU should be about what it was.
48. **Messages, turned on** (built 2026-12-04; tested on a made-up Messages history, never yours). Restart Jester (the
    app is remade with its Contacts prompt), open Settings › Messages and switch on Use Messages. Linked to the cloud
    (once the server's updated), the menu bar's Settings… and the window's Settings should be the same list, with
    Messages in it opening the Mac's page and ‹ going back; a switch changed in either should hold in both. It should say Full
    Disk Access is needed: Open Settings, press +, choose Jester, and within a minute the page should say "On: new
    texts are noticed as they arrive" (if not, quit and reopen him). Press Allow… by Contacts and allow it. Press
    Test: it should say reading works with the time of your newest text, how many contacts were read, and whether he
    may send. dev.log: `messages: reading Messages’ history`, `messages: N contacts read`; never a name or a text.
49. **A text from a contact, said** (needs a friend, or your other device). Have someone in your contacts text you
    while you're at the Mac and Jester's quiet: he should say "You have a new message from <name>. It says, “…”"
    within a couple of seconds, and his window should show only "You have a new message from <name>." with the words
    on its card. Send two quickly: one announcement. Turn on a Focus and have them text again: nothing said. Text
    yourself something with "Reply STOP to unsubscribe": nothing. dev.log: `messages: told of 1 new text`.
50. **Codes** (needs a service that texts one: log out of something and back in on your phone). With Jester idle, he
    should read it a figure at a time ("Your Google verification code is four, eight…"), and the pill should show
    only "Your Google verification code". Ask "what's my code?" a minute later: read again. Then check that `grep -c
    <the code> ~/Library/Logs/Jester/dev.log` is 0, and that it isn't in his window.
51. **Asking about texts** (Claude talking). "Read my latest message", "who texted me while I was away?",
    "summarize my conversation with <name>", "did I get any verification codes?": answers in his own words; the last
    should say whose codes and when, never the figures.
52. **Sending** — to yourself or a willing friend. "Text <name> that I'm on my way": he should say who it's to and
    the exact words and wait; say yes, and it should appear in Messages, sent. The first time, macOS asks whether
    Jester may control Messages: Allow. "Text Trisha…" with two Trishas: he should ask which. "Reply saying sounds
    good" right after a text: he should name the person (or group) and ask. Say no once: nothing sent.
53. **A sign-in with a texted code** (Chrome needs extension 0.4.2: `dist/jester-extension-0.4.2.zip`, or the repo
    copy reloaded). Ask Jester to sign you into an account that texts a code (you'll type the password yourself if
    asked). When the code page comes up, the code should go in by itself and he should say a code came and was used,
    never the figures. The worker's console: `enter_code` in the agent trace. Same in a Mac app that texts a code.
54. **In the cloud.** With "Use Jester in the cloud" on, have a contact text you: the Mac should say it with its own
    voice, and on his website the chat should get "You have a new message from <name>." (no words). Asking "read my
    latest message" through the website should answer from the Mac's Messages. The server needs updating for this
    (I ask before deploying).

55. **The bead** (2026-12-05; drawn and clicked in a real Jester by its self-test, never seen over your apps). The
    pill is now his orb alone in a small dark bead while he listens, thinks and speaks, wider only for words: what
    you're saying, a task's step, an answer. Check it reads over a light page and a dark one, and that the orb still
    moves with your voice.
56. **The × that hides him.** Put the pointer on the pill: a small × should fade in just past its end, and go a
    moment after the pointer leaves. Click it: the pill goes, and stays gone through whatever he says or does next,
    until you say his name (or use the shortcut or the gesture). Click it half way through asking him something: he
    doesn't answer it. During a task the × should offer Hide and Stop task.
57. **Typing no longer holds "listening" up.** After he answers you, type hard for half a minute: the bead may show
    while keys sound like speech, and should go within a few seconds of each burst being judged not your voice, not
    sit there. The server needs updating for this one when the Mac is linked to the cloud.
58. **Settings from your phone** (2026-12-05: "turn down the brightness" failed with the screen saver up). With the
    Mac's screen saver on, tell him on your phone to set the Mac's brightness to 10 percent: it should change within
    a second or two and he should say "Brightness 10%", with nothing opened on the Mac. Then try "turn it back up",
    "is dark mode on?", "how much battery does my Mac have?" and "lock my Mac". Read and set on your MacBook by me
    (set to the value it already had); dark mode, Night Shift and the lock were never switched on your Mac.
59. **Dark mode and Night Shift.** At the Mac, say "turn on dark mode", then "light mode". The first time, macOS may
    ask whether Jester can control System Events: say yes (that's the fallback if the system's own switch doesn't
    take). "Night Shift on" and "Night Shift off" should switch it; he can't tell which it is, so "toggle Night
    Shift" asks you to say on or off.
60. **Good night runs your goodnight scene** (2026-12-05: he answered and nothing ran). Say "good night" (or "good
    night, Jester", or "alright, good night, see you tomorrow"): the lights should go off and the projector with them,
    and he says "Good night." If the projector is already off and unreachable, he says so. A task that needs the
    screen while it's locked should now say the screen is locked straight away; with only the screen saver up, he
    puts it away and goes on.
61. **Searching with the Mac shut** (2026-12-06: "nfl games going on today" got "your Mac isn't connected"). With
    Jester quit on the Mac, ask on your phone "what NFL games are on right now?": he should say "Let me look that
    up" and answer with games and scores, with sources under his answer. Then try "what's the latest news about
    …" and "is Target open now?". What he searches with changed on 2026-12-25: see 319.
62. **Web search's own page.** Replaced by 319 (2026-12-25: Brave finds, his own browser reads).
63. **One chat everywhere.** Say something to him on the phone, then open Jester on the Mac: the same conversation
    should be on his screen there, and at the top of Chats under "Now". Once it's been quiet five minutes it moves
    under today's date, saying which devices it was on ("iPhone, Krish's MacBook Pro"). Your separate per-device
    chats from before were kept in Chats when the server started (a copy of them is in ~/jester-backups on it).
64. **Chats on the Mac with the server away.** Restart Jester on the Mac first (menu bar), so its copy is made. Then
    turn the server off (or turn off Wi-Fi) for half a minute with his window open: it should change to the Mac's
    own window, saying "Jester's server can't be reached right now", with Chats there to read. Typing says it
    can't reach him. When the server's back, the window goes back to his website.
65. **The phone's mic asked for once** (2026-12-06: it asked every time you left and came back). Quit Jester on the
    iPhone (swipe it away) and open it from the Home Screen: it asks once, and that's iOS's rule for every Home Screen
    app. Then open Settings and Chats inside him, go to another app for a few seconds, and come back: it shouldn't ask
    again. Away for many minutes, or when another app (a call, a voice memo) took the mic, iOS may still ask. You
    said on 2026-12-06 that leaving and coming back no longer asks; opening it fresh still does (iOS's rule), which
    is what check 66's app is for.
66. **His iPhone app asks for the mic once, ever** (2026-12-06: the website on the Home Screen asks each time
    it's opened fresh). After `npm run phone` (see "Jester on the iPhone"), sign in with your password, and allow
    the microphone when iOS asks (and location, when he first wants to know where you are: Allow While Using App,
    not Allow Once, which iOS forgets when the app closes). Talk to him. Then swipe the app away completely, open it
    again, and talk: nothing should ask, and the server log should say `web mic: iPhone Microphone`. His voice
    should play without a tap, from the speaker at its usual loudness while he's listening (if it's quiet, or in
    the earpiece, that's iOS routing sound for a call while the mic's open: the app can set that itself). Settings ›
    Devices should say notifications don't come to the app. Run on your iPhone 2026-12-07, and you said it worked
    fine: opened fresh, nothing asked and the log said `web mic: iPhone Microphone` with no tap; he heard "what time
    is it" as your voice and answered aloud, knowing where you were from the app (±11 m). Only the very first open
    said `waiting for a tap`: iOS's mic question came up as the mic was starting, and a tap on his page, or the next
    open, starts it. Settings › Devices wasn't looked at.
67. **The phone's new look** (2026-12-07, from your Figma "AI Helper"). Open the app: Chats top-left, Settings
    top-right, nothing else up there; the orb bottom-right over the message box, "Tap to talk" under it. Ask
    "what's the weather on Friday?": your words small at the top, his answer big under them, and right under that a
    row of cards you swipe sideways (weather with a teal edge, and a calendar card if you have something Friday).
    Pull down on his answer: the earlier lines of this chat. Swipe right anywhere outside the cards: Chats; left:
    Settings. Tasks and Controls are the first two rows of Settings now, and every timer card has "All tasks".
    Typing: the box and the orb ride up over the keyboard, and the top corners stay clear of the island.
68. **The orb is the mic.** Tap it and just talk, no "Jester" needed, for that one request; it closes again after
    unless listening for his name is on. Hold it half a second: listening for his name turns on or off, and the
    island says which.
69. **Cards for what he does.** "Who designed the Eiffel Tower?": a web results card (blue edge) with a picture when
    Google has one, a few lines from the top result, and links that open in Safari. "Turn on the projector": a pill
    out of the island while it runs ("Running …"), then Done or Didn't work, and an amber card saying what ran with
    a Controls button. "Set a timer for 1 minute": a lilac timer card counting down; when it rings, a pill out of
    the island with Stop that stays until you stop it. Something he must ask first (sending a text, say): a rose
    "Needs your OK" card with the choices; tap one, or say it, and it says what you answered.
70. **Pills out of the island** (dynaura). With his answer coming while you're in Settings or Chats: a pill with its
    first words, tap it to go back. "That chat is in Chats now" and the like: a small pill that goes by itself. On a
    phone without an island (or Safari) the same things come as a card at the top.
71. **Notifications on the iPhone app** (APNs, needs the key on the server: `npm run apns-key -- <AuthKey.p8>
    --server` prints how). Settings › Devices › this iPhone: turn notifications on, and allow them when iOS asks.
    Send the test: with the app open it comes out of the island; with the app closed or the phone locked it's a
    notification. Then set a timer for 2 minutes, close the app and wait: it should arrive as a notification. The
    server log says `push:` for each one sent or refused.
72. **Heard after coming back to the app** (2026-12-07: back from another app, without closing it, he heard
    nothing, even with the orb tapped; the log said `web mic: iPhone Microphone` and then no speech at all). After
    `npm run phone` (the app now unmutes the mic as it comes back): open the app, go to another app for a minute,
    come back, and say "Jester, what time is it?". Then once more, and tap the orb and talk. He should answer both.
    If the page finds its mic open but silent, it opens it again and the server log says why:
    `web mic: only silence from it: opened again`, `no sound coming from it`, `muted by the phone`, or
    `… left till a tap` after three tries in a minute (then a tap on the orb opens it). Send those lines if it fails.
73. **The listening orb moves with your voice on the phone.** Swipe the app away and open it fresh first (coming
    back to it doesn't load a new page). Say "Jester" and keep talking: the ring of ticks round the orb should jump
    with your voice the whole time he listens, not only after a question of his. Each listen, the server log says
    what the orb followed: `web orb: following the mic (analyser), loudest -24 dB, 3.1 s` (`samples` where the
    phone's analyser gave nothing, which is fine too), or `nothing to follow …` with why. No `web orb:` line at all
    means the page is the old one, or it never showed him listening.
74. **What to try flips smoothly.** With nothing going on, the big suggestion under "Say “Jester”, then try" rolls
    up and out as the next rolls up in, every few seconds, with no stutter, blur or jump in what's under it.
75. **Windows moved between your two screens** (2026-12-07: "move my VS Code window running jester code to the
    laptop screen on the right and put the Google Chrome tabs on the monitor on the left" failed three times: first
    "didn't come to the front" with nothing moved; then a VS Code window went onto the laptop out of sight, behind
    Chrome's full screen, and was called done). With Chrome full screen on the laptop and VS Code's jester-extension
    window on the monitor, say it again. The window moved should be jester-extension, not another VS Code window
    (dev.log: `Put Visual Studio Code “jester…”`), and the laptop should switch from Chrome to its desktop to show
    it. Chrome should then leave full screen and fill the monitor. If only one of Chrome's windows moves, that's
    the one in front; say so and the other is next.
76. **No pauses mid-line on the phone** (2026-12-08: "it will pause after a period or a comma for some time and
    then continue"). On the iPhone app, ask him something with a long answer: the weather, or "what's on my
    calendar". He should talk straight through, with no more than a breath after a comma or a full stop. The first
    line after the server restarts is still said the old way: it's how he learns how fast the server's voice is.
    A pause left after a very short opening ("Good morning." then a long sentence) can't be helped. If one's still
    long elsewhere, say which reply.
77. **His voice made on the iPhone itself** (2026-12-08: "can't we just send the output to a device and the device
    creates and speaks the voice?"). After `npm run phone`, open the app on Wi-Fi: a slim note under the island says
    "Getting Jester's voice for this phone" (350 MB, once), then "Setting up". Then talk to him from the phone: he
    should speak straight through, with no pause after a comma or a full stop. His server's log says how fast the
    phone made it (`web voice: this phone makes his voice in … ms on 2 threads, … on 4 threads`), then
    `web: page #N makes his voice itself now`. A phone measured slower than 30 ms a character leaves it to the
    server. Lines with `took too long to make his voice` mean a piece came back late and the server made it.
78. **The orb starts and stops him** (2026-12-08: "if he is NOT listening clicking the orb should have him start
    and if he IS then make him stop"). On the phone: tap the orb, start a question, and tap again before you've
    finished: he answers what you'd said up to the tap. Tap it, say nothing, tap again: he just stops, and the
    caption under the orb goes from "Tap to stop" back to "Tap to talk". While he's talking, a tap still cuts him
    off and listens. His server's log says `orb: tapped while he listened: …` for each stop.
79. **The orb in his window on the Mac** is clicked the same way (it used to do nothing): click to talk, click
    again to stop. Its tooltip says which a click does.
80. **The pill on the Mac**: with the pointer on it, a faint lilac ring shows round it; a click stops him while he
    listens, or listens while he talks or thinks. The × beside it still hides the pill. Needs Jester on the Mac
    restarted. Using him in the cloud, the Mac's log says `pill: clicked, told to his server`.
81. **He talks about Jester as himself** (2026-12-08: "are you working on improvements for me? instead of: … for
    Jester?"). Talk to him about working on Jester, or ask how to connect your Mac: he says "me" and "my", and the
    name only in a label on the screen ("“Use Jester in the cloud”"). Your About me note still says "Building
    Jester…": he's told that's him, and the note itself is unchanged. `npm run brain-check -- --match himself`
    measures it (15/15 with Claude Haiku 5.5 on 2026-12-08, 4/15 before).
82. **His lock screen: Live Activities** (2026-12-08: "so I can see it on my lockscreen instead of having to open
    the app on my phone"). After `npm run phone`, open the app once and let it load (that's when it hands his server
    the token iOS gives it; the server log says `live: … started on a phone` later, for each one). Then, with the
    phone locked: set a timer (at the Mac or the phone) and it shows on the lock screen, counting down, with Stop, and
    in the Dynamic Island; when it rings, "Time's up"; Stop ends it. "Cancel the timer" by voice takes it away.
    If none shows: Settings › Jester › Live Activities must be on; and the server log has `push: Apple refused a Live
    Activity: …` with Apple's reason.
83. **A task he's running** (something on the Mac that takes more than 10 seconds, like opening Hulu and picking a
    profile) shows in amber, its step under it, with Stop; done or failed, it stays ten minutes with ✓ or ✕.
84. **A reminder within the hour** counts down on the lock screen ("Call Mom · at 3:00 PM"); when it comes, Done and
    Snooze 10 min. One set for tomorrow shows an hour before.
85. **His questions** (a text to send, a profile to pick) show after 5 seconds unanswered, as "Send a text to Mom?",
    never the words of the text, with Yes/No or his choices. Pressing one asks for Face ID first, then answers him.
    Swiped away, one doesn't come back when the app's opened.

### His connections (2026-12-08)

Each line of his map is a card with reasons (connections.js); built and measured with pretend hands (brain-check,
live-check connections), never yet with a real Mac going away, a real correction, or a real MCP server.

86. **The Mac away**: quit Jester on the Mac (or close the lid), then on the phone say "text Dad I'm on my way". He
    asks "… isn't connected right now. Want me to text Dad: “I'm on my way” when it's back?" and doesn't say he's
    texting. Say yes; Settings › Connections lists it under Waiting for your Mac.
87. **Back again**: open Jester on the Mac. A few seconds after it links, he asks before sending (as ever), sends it,
    and tells you "Your Mac's back, so I did what you asked at …" (aloud if you're there, on the phone if not).
88. **Something search can do instead**: with the Mac away, "look up the Bears score on ESPN" goes to his own search
    rather than asking about later.
89. **He learns**: ask for something he puts in the wrong place, then put him right within three minutes ("no, I
    meant the app"). Settings › Connections shows it under that card as Learned, and the next time you ask the same
    way he goes straight to the right place. Forget it there and he's back to choosing afresh.
90. **Your own reasons**: in Settings › Connections, open a card, add a reason of your own ("my Canvas quizzes" for
    Chrome) and take a written one out; both show on the website and the Mac (one set of settings).
91. **Another app's MCP server**: add one under Other apps (a web address with a token, or a program on his server),
    press Try it: "Connected. It has N tools: …". Ask him for something it's for: he opens it, asks before anything
    that changes something, and says what came back in his own words. Five minutes later its program has stopped.


### His Google account and people's email (2026-12-08)

Built and measured with pretend Google servers (unit tests; 2,258 pass), the people filter checked against two weeks
of the real inbox's senders. Nothing has been signed in to Google's servers for AI assistants yet.

92. **Sign in**: on the website or the Mac, Settings › Google › Choose the file… (the JSON from Google's Personal mode
    page), then Sign in with Google. Google's page opens, asks for Gmail, Calendar, Drive and the rest; Allow. The tab
    says "Signed in as …", and Settings lists what he can use.
93. **A person writes**: have someone email you (or email yourself from another address). Within five minutes he says
    who and what they want and asks; the card shows the reply with Send and Edit. Send: "Sending to … in a few
    seconds…", then Sent; it's in Gmail's Sent, in the same conversation.
94. **Undo**: Send again on another, then say "undo" (or tap Undo) within ten seconds: not sent, and the card is back
    to Send and Edit.
95. **Edit**: Edit, change the words, Save, Send: what's sent is your words.
96. **Apps stay quiet**: a newsletter, a receipt, a sign-in code arrive: nothing is said or shown.
97. **Next steps**: one that proposes a time shows Add to calendar (it's on your Google Calendar after), Archive (it
    leaves the inbox), Open (the email's link), Remind me (on his list).
98. **The lock screen** (after `npm run phone`): away from the Mac, a person's email arrives as a notification with
    Send reply, Reply… and Not now (and on the Watch). Send: "Sending your reply…" then "was sent"; Reply…: your words
    go instead.
99. **The night**: one that comes after ten at night is in his window in the morning, its buttons on it, and the
    morning brief says who wrote.
100. **Everything else of Google's**: "what's on my Google calendar Friday?", "find Sam's email about the slides",
    "add lunch with Sam Friday at noon" (done, no question: yours alone), "invite Sam to it" or "email Sam that I'm
    late" (asked first, with exactly what goes).
101. **Videos**: "find me videos on how to tie a tie": a card of YouTube videos with their pictures; tap one.
102. **Your school account**: signed in to Google's console as it, make its own Personal mode file, choose it and sign
    in. If Penn State's admins block outside apps, Google says so and Settings says why.
103. **Google's rules**: sign one account out: his chats' lines from it become "Something from your Google account was
    here…", and what was waiting about its mail goes.
108. **Hermes is there** (after `bash ~/jester/desktop/server/hermes-setup.sh` on the server): Settings › Models has
    a **Big jobs** section saying Hermes is running and what it thinks with; Settings › Connections has "Hermes, for
    big jobs", ready. `systemctl status jester-hermes` says active.
109. **A first job**: "research the three best-rated ramen places near me and write up which to try first". He says
    he's started, in a sentence, and that he'll tell you. The pill and the phone show a card for the job with its
    step changing ("Searching the web", "Reading a page"). In a few minutes he says how it came out in two or three
    sentences, and the whole write-up is in the chat.
110. **Meanwhile**: while it works, ask him the time, or to play something: he answers at once. "How's that going?"
    says what the job is doing; "also check which are open late" is taken in; "stop that job" stops it, and he says
    what it had found.
111. **Your Mac, through a job**: "go through my Downloads folder, find every PDF from this month, and tell me what
    each is": the job works the Mac a step at a time (its card says so), and a text, a purchase or a deletion still
    asks you first.
112. **Away**: start a job from the phone with the Mac shut: what needs only the web still gets done, and how it
    ended comes as a notification.
113. **A risky step**: ask for something that makes it delete in its own folder ("make a scratch folder with three
    files, then delete the folder"): he asks "Let the job go ahead with this: recursive delete…?"; no leaves it
    undone and the job says so.
114. **The day's limit**: set Settings › Models › Big jobs to $0.05 and start a job: it stops part-way, he says it
    reached today's limit, and the section says what was used. Put it back.
115. **A schedule**: "every morning at eight, check the weather and my calendar and tell me if I need an umbrella":
    Hermes keeps it (`sudo -u hermes -H /home/hermes/.local/bin/hermes cron list`), and at eight he tells you.
116. **A skill**: after a job that worked, ask for one like it a day later: it's quicker, and
    `sudo ls /home/hermes/.hermes/skills` has one it wrote.
117. **The pill fits its words** (2026-12-10; drawn and measured by `npm run pill-check`, 297 of 297, in a window
    nobody sees: never seen over your apps). Give him a task with a few steps ("play Gunna on Spotify"): the pill
    should be as wide as each step as it comes, narrower again for a short one after a long one, and a bead when
    it's his orb alone, changing size in a glide. A step too long for one line should take two, not end in "…".
118. **The × holds it still.** During a task, put the pointer on the pill and keep it there through a few steps: the
    pill may get wider but not narrower, and the × shouldn't move away from the pointer. Take the pointer away: the
    × goes, and the pill shrinks to its words.

What a read-through of the whole of him found (2026-12-10 and 11; each mended in the code and tried there against
made-up voices, servers and screens: `npm test`, 2,359; `npm run live-check`, 243 of 243). None of it has been
heard, seen or run with you, your server or your Mac. His server has to be updated and restarted for any of the
server's part (and `server/hermes-setup.sh` run again for Hermes's copy of the bridge), and the Mac's Jester quit
and opened again.

119. **A yes before he's asked.** Ask him to text someone. As he says "Texting … now", say "yeah": nothing should be
    sent, and he should still ask "Send … to …?" and wait for a yes to that. (Before, the "yeah" sent it unasked.)
120. **Answers in his own words.** When he ends a brief with "Want me to do both?", "Yes, do both", "Draft the reply"
    and "The dentist one" should each be taken. To "Want me to read it?", "Yes, read it." reads the brief. Say
    something to someone else first ("hang on, let me get my coffee"), then "yes": still taken.
121. **"Wrap-up", and "gesture".** "Read me my wrap-up" reads the evening's. "What's the sleep gesture?" and "Where is
    Chester?" are no longer taken as said to him by name, with their last word lost.
122. **A word or two in your voice.** Short things said in your own voice ("the first one", "wait") should count as
    yours more often: able to stop him mid-sentence, and to follow up without his name. Watch the other way too: if
    a television or someone else starts cutting in on him, the lower bar for short clips (0.4, in `voiceprint.js`)
    is why, and wants raising.
123. **"Stop", to a ringing timer**, said once in an ordinary voice from across the room: it stops.
124. **The Mac asleep.** Close its lid, and from your phone ask for something on the Mac. Within a minute he should
    say it's away and offer to do it when it's back, not wait ten minutes and say it didn't answer. Open the lid:
    linked again within seconds.
125. **The phone keeps him.** Talking through your phone, turn the Mac's Wi-Fi off and on. The phone should go on
    hearing you and speaking; the Mac takes him back when you next touch it.
126. **Settings while he restarts.** On his website, flip a switch in Settings just as the server is restarted. It
    should flip back, with "I can't reach my server just now", and every other setting be as it was. (Before, this
    put every setting back to its default once he was up again.)
127. **His hands, on a busy page.** "Open the first result for …" on a page of search results. He may look two or
    three times before he clicks, and should no longer stop with "I wasn't getting anywhere" for the looking. In
    `dev.log`, a reply of his model's that wasn't JSON now ends with what it looked like ("412 characters, 37
    characters of words before the object"): if you see those, tell me which.
128. **An old thread.** Someone writes again in an email thread from last week: only the new message is told.
129. **A reminder with a length in it.** "Remind me tomorrow at 8 to meditate for ten minutes": tomorrow at 8.
130. **A draft sent.** "Send the draft to …": his question should say everyone it's to (a bcc too) and what it says.
131. **A job's question.** With something of yours running on the Mac, a big job that needs to ask you something
    should wait for it to finish, not call it off.

What the read-through of his hands found (2026-12-11: the code that clicks, types and asks leave on the Mac). Each
is mended and tried against a made-up driver that keeps the real one's rules, which the older tests' didn't (`npm
test`, 2,377; the driver's own tests, 14; `npm run live-check`, 243 of 243). None has been run on your Mac's own apps. The driver was rebuilt (`npm
run driver`) and is loaded when Jester is next opened; Chrome needs extension 0.4.3 for 132 and 133 there.

132. **"Okay, no."** With a send waiting ("Send … in Messages?", asked by a task begun with the voice shortcut, or
    by one in Chrome), say "Okay, no" or "Yeah, wait": nothing is sent. Before, either was a yes: only the first
    word was read. "Okay so what" is no answer, and is asked again.
133. **A shop's last button.** Ask for something that ends at "Place your order", "Complete purchase", "Pay now" or
    "Book now", and stop before you'd really buy: he should ask first. The same before "Remove", "Discard" and
    "Unsubscribe". Before, only a button with "buy", "purchase" or "check out" in its name was asked about.
134. **A texted code, in a Mac app** (with check 53). The code should go into the field. On a real Mac it never
    could before: it was used up, and he said it couldn't be typed.
135. **An app that's slow, behind another.** While a task works in one app behind the one you have in front,
    nothing should be typed or clicked into yours because the other took a moment to answer. If it stops
    answering, he says so and stops.
136. **Keys after the desktop was clicked.** Click the desktop (or close the last window of the app you're in),
    then ask him to type into a window you can see: it's typed there. Before, "… isn't in front any more", every
    time, or the keys went to the other app and he called it done.
137. **A badge that counts.** "Add it to the cart" where only the cart's number changes: pressed once. A sum in
    Calculator ("what's 256 times 4") no longer ends with "I wasn't getting anywhere".
138. **"Open iTerm"**, with iTerm closed. It opens, and he says so: it runs as "iTerm2", which used to read as
    "iTerm didn't come to the front". An app that has to start is given fifteen seconds to, not five.
139. **A picture of an app behind another.** Only with a model that reads pictures and Screen Recording allowed:
    when a task takes a picture of an app it's working behind your window, the app comes forward for it.
140. **"Zoom in."** He presses ⌘+, and the pill shows it so; a shortcut with a comma or a minus reads "⌘," and "⌘-",
    not "⌘COMMA".
141. **An emoji in something typed** into a web page's field, twenty-odd characters in: it lands whole.
142. **Stop, then nothing asked.** Say "stop" while a task in Chrome is between steps: no question of its goes up
    after it, and what you say next is done.

What the read-through of the Chrome extension and of his memory found (2026-12-11, the same evening). Each is
mended and tried against the extension's real page scripts over a made-up page, its real worker over a made-up
Chrome, and a vault in a temporary folder (`npm test`, 2,397; `npm run live-check`, 243 of 243). None has been tried
in your Chrome or your vault.
Chrome needs the extension reloaded (still 0.4.3: none of it was ever packed or sent to the store).

143. **"Okay, let me think."** In Chrome, with a question of his waiting, say something that starts "okay" and
    isn't a yes ("ok go back", "okay too expensive"): nothing is done. Before, each of those was a yes.
144. **A list that moves while he asks.** With a paid model, ask him to delete one message from a list that changes
    as you answer (a new one arriving): the one you said yes to is the one deleted, or nothing is, with a word why.
    Before, it pressed whatever had moved under the spot.
145. **A message with Enter in it.** "Tell Sam I'm running late" in a chat site: he asks first, saying he'll press
    Enter. Before, a line break typed was an Enter nobody was asked about.
146. **A checkout.** Type a card number, its CVV and a texted code into a shop's page yourself, then ask him to
    look at the page: the worker's console never shows the figures, and a screenshot or a zoom has them greyed out.
147. **A link to an email or a call** ("email them", "call the restaurant"): he asks first, saying it opens an email
    or a call. A link to a file is never pressed.
148. **Questions that say what's done.** With a free model, his question names what he'll type and where ("Type
    “…” into “…”?"), not just the box.
149. **A comment box, an issue's title.** Typing into "Comment on this episode" or "Add a title" asks first; a
    site's search box still doesn't.
150. **Chrome's debugging bar, dismissed** mid-task: it doesn't come back for that task.
151. **"No", then "keep going".** Say no part way through a few steps: on "keep going" he doesn't redo the ones
    already done.
152. **"Forget what I said about …"** a conversation from another day: its summary goes from that day's note, and
    he says so. Before, it stayed, and he said he'd nothing kept about it.
153. **A long note.** Ask for a note with a long paragraph in it: all of it is there, not the first 2,000 characters.
    A job of Hermes's that's asked to remember something you said when you began it now keeps it.

What the read-through of his texting found (2026-12-11, last of that evening): nine things, each mended and tried on
a made-up Messages history with fake Contacts and nothing sent (`npm test`, 2,406; `npm run live-check`, 243 of 243).
None tried with your Messages.

154. **A name that's only like someone's.** "Text Dani …" with a Danielle in Contacts: he asks "Send … to Danielle
    Ortiz?" even with Ask before sending off. "Reply to him" or "text Dan" never goes to a Himanshu, or to someone
    whose company has "Dance" in it. Before, both went unasked.
155. **A group by its name.** "Text the roommates …" finds the group Roommates (before, nothing), and "text Ann …"
    never goes to "Planning Committee" for the letters in it.
156. **A friend's text with a number in it.** Have someone saved text "Can you confirm 7:30? Code for the garage
    is 4821": he tells it as their text. Before, it was taken for a verification code: never said, and its figures
    read out as "your verification code".
157. **A code with no word "code".** "Use 482913 to verify your Microsoft account" is a code now: never read to his
    model, and usable for a sign-in.
158. **"Reply yes" after you were away.** One text told, then another while you were away: "reply yes" asks about
    the newer one. Before, it went to the one he'd told.
159. **The whole text, asked.** A long text with Ask before sending on: the question has all of it, not 117
    characters and "…"; one over 600 characters isn't sent on a yes.
160. **"Tell the kids dinner is ready"** goes to the kids (a contact or a group by that name), never to a Theresa;
    "tell Mom and Dad …" isn't sent to Mom alone with "And Dad …".
161. **An emoji family in a text that fails** (Messages' red "Not Delivered"): he says it didn't go. Before, a
    joined emoji hid the failure.
162. **No Full Disk Access yet.** A text to a number goes by iMessage, and he says it may not arrive if they don't
    use iMessage; asking for a group says it needs Full Disk Access.
163. **Street names said whole** (2026-12-14). Ask what's open for food: "E Beaver Ave" is "East Beaver Avenue",
    "S Allen St" "South Allen Street", "Hiester St" "Hiester Street", "Primanti Bros." "Primanti Brothers". Before:
    "ee Beaver AH-vay", "ess Allen saint".
164. **Asked again, the list is said.** After a list of places, "Are you sure those are the only spots?": he searches
    again and says what he found. Before, his lights' guard put "nothing ran and none of your scripts changed" in its
    place. Then "What is it again?": he repeats it, and never says it "wasn't from a real search".
165. **"Add that to your memory" for how he works.** "Search properly, and add that into your memory to do that next
    time": he says it's kept, and it's in Settings › Tools and choices. Before: refused three times.
166. **"Let me look that up." and nothing.** Rare by design (his model is told once and does it): if he ever says he's
    starting on something and nothing follows, the server log has `said he’d do it and called nothing`.
167. **OpenRouter.** Settings › Models › OpenRouter, an OpenRouter key and `anthropic/claude-haiku-5.5,
    google/gemini-3.8-flash` (or any `…:free` model), ticked for Talking: he answers, and a Claude one uses his tools.
    Never run with a real OpenRouter key.
168. **He stands by what he did** (2026-12-15). "Solve today's Whirdle", then any task that goes wrong: he never
    takes the Whirdle back ("I never opened Chrome… AFIRE wasn't real"). Then "did you actually solve it?": yes.
    Before, live Haiku took it back 8 times of 8 with that night's lines; after, 0 of 8.
169. **What a stopped task did, it did.** A task on the Mac that stops part way: he says what it got done ("I got
    ChatGPT open in Chrome, but…"), never "the window didn't open". Needs the Mac restarted (and Chrome's extension
    reloaded for a Chrome task) to send what it did.
170. **No more "didn't make sense" on the Mac.** "Open ChatGPT and ask it what GPUs I can use": the Mac's steps on
    Claude Sonnet don't stop on "The AI model's replies didn't make sense". Mac log: no `invalid_json`.
171. **ChatGPT goes to Chrome.** With no ChatGPT app installed and Chrome linked, "open a new window in ChatGPT and
    ask it…" is done in Chrome by the extension. Mac log: `belongs to the browser (told the computer, but there’s no
    ChatGPT app)` when the brain sent it to the computer.
172. **Talked over, still kept.** Ask for a task in Chrome, and say something else while it works: once it's done,
    his chat has what it came to (unsaid, with its card), and asked about it after, he knows.
173. **"Did you turn the lights off?"** after he did: yes, with nothing run again and no "nothing changed".
174. **His memory of the night.** The next day, "what did we do last night?": the Whirdle solved, ChatGPT opened. A
    summary that says he took real work back isn't kept (the server log says `a summary took back what Jester really
    did: only its title is kept`).
175. **The Mac's orb moves with voices** (2026-12-15). With this Mac linked to the server and his window open, say
    "Jester": the listening ring's ticks reach out as you speak, and his speaking ribbon swells with his voice, not
    the gentle made-up pulse. Needs the server updated and the Mac quit and reopened (a new preload, `cloud.cjs`).
176. **The phone asks once to ring.** After `npm run phone`, open the app: iOS asks "Allow Jester to schedule alarms
    and timers?" once. Allow. The server log says `phone alarms: the phone rings for timers and alarms`.
177. **A timer rings on the phone.** "Set a timer for 2 minutes", phone locked and on silent: at 2 minutes it rings
    full screen, as the Clock does, until Stop. Its notification comes with no buzz. Stop: the server log says
    `phone alarms: “stop” pressed on the phone`, and the timer's lock-screen card goes.
178. **An alarm rings, with Snooze.** "Set an alarm for <two minutes from now>" ("wake me up at…" too): he says "your
    alarm's set", and it rings on the phone with Stop and Snooze. Snooze rings again ten minutes on; Stop ticks it
    off. "Remind me to … at …" stays a notification.
179. **Set while the app's shut.** With the app swiped away to the background (not force-quit), set a timer at the
    Mac: it still rings on the phone (a background push or the timer's Live Activity woke the app to set it).
    Force-quit, iOS doesn't wake it: then it's set the next time the app opens.
180. **Stopped at the Mac, stopped on the phone.** A timer said and ringing at the Mac and on the phone: "stop" to him
    stops the phone's too, within a few seconds (a background push: iOS may be slower).
181. **Nothing to tap over the ring.** Set a timer from the phone and leave the app: when it rings, "Your timer is
    up" comes with no banner and no buzz (it's in Notification Center). Before, its banner sat over the alarm, and
    tapping it opened Jester, which iOS counts as stopping the alarm. iOS also stops one for any button pressed, a
    swipe, or using the screen while it's unlocked: the server log says how long it rang (`… pressed on the phone,
    N s after it rang`).
182. **Where a task's time went.** After any task on the Mac, `~/Library/Logs/Jester/dev.log`: its `assistant sees`
    lines end `· read N ms`, its `did` lines `· thought N s · did N ms`, and its last line `· N s: thinking …, reading
    …, doing …`. Send the lines of a slow one: they say which part to work on.
183. **A slow page, read whole.** "Search Google for the best ramen near me and open the first result": the step
    after a link opens sees the whole page (the log's next `assistant sees` has its results, not the page before it
    or a few controls), and a quick page goes on in well under 1.2 s.
184. **An app already open.** With TextEdit in front, "open TextEdit and type hello": the typing starts about half a
    second after "Open TextEdit", not later.
185. **The pill holds still.** During any task the pill no longer blinks out after each step (it still may for a
    look that failed). A plan of several steps stays up to be read while the first step is already done.
186. **You take over.** "In Finder, right-click the first file in Downloads and choose Get Info": a right-click is
    made with the real pointer. Once the menu is open, move the mouse: he stops before choosing anything and says
    "You moved the mouse, so I stopped and left it to you." (the log: `couldn’t: … (the user took over)`). Most of
    his clicks are presses through accessibility or clicks behind your windows, which never move the pointer: in a
    task made only of those, moving the mouse stops nothing, so you can keep working while he does.
187. **An app already running comes forward.** With Spotify (or VS Code, or System Settings) open behind another
     window, or Chrome full screen on the laptop, say "open Spotify": it's in front within about a second. If the log
     says `open: Spotify not in front yet, so the driver brought it`, `open -a` alone wouldn't have; if it ever says
     `didn’t come to the front; in front: …`, send me that line.
188. **Your playlist, in the app.** "Open Spotify and play my relax playlist": Spotify comes forward and "Relax /
     upbeat" plays from Spotify itself, with no question and no spotify.com. Should Spotify not come forward, he
     stops and says so rather than going to the website.
189. **A kept answer for that thing only.** Next time he asks you to choose (a playlist, a profile), Settings › Tools
     and choices shows it named for what it was for, like "my relax playlist", not "which playlist".
190. **"My" playlist, from your library** (2026-12-15, that night). "Play my relax playlist from Spotify": Spotify
     comes forward, Relax / upbeat opens from your library on the left and plays, with no question and no search.
     dev.log: `spotify, theirs: 13 in the library, a kept answer, one fits`.
191. **None of yours fits: one short question.** "Play my workout playlist" (or a name you don't have): he says
     there's none in your library, offers the closest of yours and "Search Spotify". Pick one of yours: it plays, and
     the next time the same words play it straight away. Say "search Spotify": it searches "workout playlist" (no
     "my") and that answer isn't kept.
192. **A song called "My …" still plays.** "Play My Way on Spotify": no question; "my way" is searched and played.
193. **Yes and no to his question.** At check 191's question say "yes": the first choice plays (or the search, when
     that's first). Say "nope": nothing plays, and nothing called "nope" is searched.
194. **Swiping up to type, on the iPhone** (2026-12-15; needs the server updated and the app reinstalled with
     `npm run phone`, in that order). Swipe up from the orb a few times, quickly and slowly: the box rises with the
     keyboard in one smooth move and sits just above the keys. It never drops a little first, and the screen never
     jumps or shifts once the keyboard is up. Tap Done or swipe the box down: it goes down with the keyboard and
     doesn't pop up at the end. In Settings, tap a field low on the page: it's scrolled up into sight.
195. **Other apps go quieter while he talks** (2026-12-16; Jester restarted on this code, Settings › Assistant and voice ›
     "Turn other sound down while he talks" on). Play music in Spotify, then ask him something. The first time,
     macOS asks whether Jester may record system audio ("System Audio Recording Only"): allow it. While he answers,
     the music is clearly quieter and his voice is not; about a second after his last word it glides back up. The
     purple recording dot shows only while it's down. Also try a video in Safari or Chrome and a film in IINA.
196. **Quieter from his name until you've finished.** With a video talking, say "Jester, what time is it?": the
     video drops right down as he hears his name, he answers, and it comes back after. In dev.log, the line for what
     you said ends within about a second of your last word, not when the video happens to pause.
197. **Nothing turned down when nothing's playing; refused, Spotify only.** With nothing playing, talk to him: no
     purple dot at all. Then turn System Audio Recording off for Jester in System Settings: within about five
     seconds, Settings' hint says only Spotify and Music are turned down, and with Spotify playing, its own volume
     drops while he talks and is back where it was after. Quit Jester mid-answer: Spotify's volume is back.
198. **Headphones and AirPods.** With AirPods on and music playing, talk to him: the music dips, and still sounds
     like music (not call quality), with no orange mic dot from the AirPods. Take them out mid-answer: the sound
     moves to the speakers and still comes back up after he's done.
199. **No "Done" he can't see** (2026-12-17, from Freefall; Jester restarted on this code). Ask him to click a tab
     that's already open, then report something on it ("what's my cart total"). His answer starts "I think it's done,
     but I couldn't see it happen" and still has the total. A task whose last step really changed the screen ends as
     before. dev.log shows the push-back and, at most once per task, the yes/no check.
200. **Scroll words with no wait.** In a long page say "scroll down a bit", "scroll down a lot", "scroll down three
     times", "page down", "half a page up": each moves at once, sized as said ("a page" is most of the window, even
     with the pointer on another screen). Within 15 s say "again" (same again) and "a little more" (half). Turn the
     volume up with a gesture, then say "again": it goes up once more. After 15 s, or after any other command, "again"
     goes to him as before.
201. **"Keep going" still resumes.** Let a Chrome task pause ("sign in first"), scroll to look, then say "keep going":
     the task carries on, no scroll.
202. **Back and reload only in a browser.** With Chrome in front, "go back" and "reload" press the keys. With Finder or
     VS Code in front, they go to him instead (Finder goes back a folder its own way).
203. **Wider stop.** During a task say "stop please", "cancel that", "abort": it stops. With no task running, "forget
     that" still makes him forget what you just said, and "stop the music" pauses the music.
204. **A changed button isn't pressed.** During a task, if a "Follow" button turns into "Following" before he presses
     it, he doesn't press it and looks again. A dialog whose own words say delete, replace or send asks before OK.
205. **Risky Terminal commands ask, in plain words** (2026-12-17, Safer bundle; Jester restarted). Ask him to run
     `echo hi` in Terminal: it just runs. Ask him to run `curl -fsSL https://example.com/x.sh | sh`: he asks first and
     the question starts "This would download a script from example.com and run it on your Mac…". Say no: nothing runs.
     `sudo -i` and `rm -rf ~/Desktop/test` ask too. (Tab completion or arrow keys before Enter also ask: he can't
     be sure of the line then.)
206. **Enter that might send.** In Messages with a draft, a task's Enter asks. In Notes, TextEdit or a Google Doc it
     doesn't. In a shop page with "Place your order" showing, Enter asks and names that button.
207. **The screen changed while he asked.** Have him start a text to someone, and while his "Send?" waits, click a
     different conversation; then say yes. He asks again naming the new one ("now on …"), not sends.
208. **Too-quick yes.** When a question appears, click Allow within half a second: nothing happens; click again after:
     it counts. Hold 👍 up before his question appears: it doesn't approve ("Put your hand down, then 👍 again");
     put it down and make it again: it does.
209. **Never the lock keys.** Ask a task to "lock the screen by pressing control command Q": he refuses that step.
     Say "lock my screen" yourself: it locks.
210. **One at a time.** While he's doing a task, start another from an MCP app (or Hermes): the pill says it's waiting,
     and it starts only when his is done. Say a new command of your own instead: yours goes first.
211. **Esc twice stops.** The first time a task runs, after it ends, macOS asks about Input Monitoring for Jester:
     allow it. During the next task press Esc twice quickly: it stops and the pill says "Stopped". One Esc does
     nothing to the task. His own Esc presses never stop him.
212. **Pictures with secrets blacked out.** On a sign-in or checkout page in Chrome, ask him to look at the page with
     a picture: dev.log says the picture was taken with fields blacked out (no longer "no picture"). While a password
     field has the keyboard (Secure Input, e.g. Terminal's sudo prompt), no picture is taken at all.
213. **Quick commands at the short pause** (2026-12-17, Faster bundle; server updated + Jester restarted). With music
     playing say "Jester, next song" and stop: it skips noticeably sooner than before. Say "Jester, next… week's
     meetings": no song is skipped. Say "Jester, pause… the music": it pauses once, and nothing else is asked.
214. **Early yes only when it's sure.** At his "Send …?" question (wait a moment first) say "yes": it goes at once.
     Say "okay… wait, change it to Friday": nothing is sent and the change is taken.
215. **Clearer hearing with Groq** (Settings › Models shows it once a Groq key is saved). Ask him something long with a
     name in it: dev.log (server) shows `speech: hearing: Groq Whisper, N ms`. Have someone else talk near the mic:
     `hearing: here, …` (their voice never goes). "Next song" and yes/no stay `here`. Turn Wi-Fi off: he still hears
     you (local), after at most 2.5 s once.
216. **Planned clicks without a model wait.** "Open Notes and click the New Note button": dev.log's step timings
     show the click with no model turn for it. "Click Reply" in Mail with both Reply and Reply All showing clicks
     Reply; "click News" never clicks "New".
217. **Screen read ahead.** Start any computer task by voice: the task's end line in dev.log says "read ahead, N ms
     saved" (or "not used" when the window changed in between).
218. **A ripple where he clicks** (2026-12-17, Visibility bundle; Jester restarted). During any task a light-blue ring
     shows on each control just before it's clicked. When he asks "Send …?", the control is outlined with the
     question beside it until you answer.
219. **"How do I…" shows, then offers.** "Jester, how do I turn on Night Shift?": he points at each control in turn
     with a sentence beside it, clicks nothing, then asks "Want me to do it?". "Okay thanks" does nothing; "yes, do
     it" does it (with the usual questions for settings). With another app in front, "how do I make a new playlist
     in Spotify?" brings Spotify forward by itself (if it's running) and then points; with Spotify quit, he asks
     "Spotify isn't open. Want me to open it?" first, and a no opens nothing.
220. **Check everything.** Say "check everything" (or Settings › General › Check everything): a plain list of what's
     broken with how to fix each, then the versions of server, Mac, extension and phone. A minute after each start
     he says only what's broken, and not the same thing again for 12 hours.
221. **Mic dead.** While he's listening, pick a muted/unplugged input in Sound settings: within ~30 s the pill and
     your phone say the microphone isn't hearing anything; put it back: he says it's working again. Once each.
222. **He updates himself.** After a push to main, within ~6 h (or soon after the Mac links with a newer build), the
     server updates at a quiet moment and restarts; you're told after ("I updated myself to …"). The Mac does the
     same only when this checkout has no uncommitted or unpushed work (else he tells you once). A Chrome extension
     loaded from the folder reloads itself when idle; the Web Store copy and the iPhone app are only told.
223. **Clear the screen, then the desktop** (2026-12-17). Say "minimize all of my windows and highlight all the
     documents on my desktop on the right side": every app's windows hide (Jester's pill stays), Finder's desktop is
     in front, then the files on the right side of the desktop are highlighted, with nothing opened or moved.
     "Highlight the files on my desktop" with an editor in front works too, without hiding anything. "Minimize
     Spotify" still hides only Spotify; "show me the desktop" is still macOS's Show Desktop (say it again to undo).
224. **Minimize really minimizes** (2026-12-17). Say "minimize all of my windows": every window (not Jester's) goes
     into the Dock, Finder's last, and the desktop is in front; he says how many. "Hide everything" / "clear my
     screen" hide apps instead (no Dock). "Minimize Spotify" puts Spotify's windows in the Dock; "hide Spotify"
     hides it. A full-screen window that won't minimize is hidden and named.
225. **Desktop icons dragged into place.** With a few icons selected (or named), say "place them all from left to
     right at the bottom": the pill says "Moving your desktop icons — hands off the mouse for a moment", Sort By is
     turned to None first (he says so), and each icon is dragged one by one into a row above the Dock; the pointer
     goes back where it was. Move the mouse mid-way: he stops and says how many he'd moved. Nothing ever lands in a
     folder or a window (he stops if a spot isn't bare desktop).

226. **The email box, on your iPhone (2026-12-18).** Say "email Sam and ask about lunch Friday": the approval is an
     email box (From, To chip, Cc/Bcc link, Subject, the words) with a full-width **Send** under it and a quiet
     **Cancel**, not a Yes/No. The server and the iPhone app must be updated first (the page comes from the server), and
     the app reloaded. Tap the subject, a recipient chip, the words: each is editable in place; the keyboard comes up
     and the line you're typing stays visible above the Send bar. Send: the email that arrives is exactly what the box
     held (check its subject, a changed To, a changed word). Cancel: nothing is sent and the box says "Not sent".
227. **A long button used to cover everything.** Ask something that makes him offer long answers ("email my teacher",
     with two accounts): the answers are wrapped, full-width buttons you can read and tap, never text over the card.
     Check a few other cards (timers, mail steps, a briefing, Settings pages) for text running past an edge or a
     button too small to hit; on an iPhone SE-sized screen the email's words may sit below the fold: scroll inside it.
228. **Voice and the box.** While the box is open and untouched, saying "yes" within a minute sends it. After you've
     edited anything (or after a minute), a bare "yes" does NOT send: he says to review it and tap Send (or say "send
     it"). On the lock screen / Dynamic Island an email approval has no Yes button, only "Open Jester to answer".
229. **The Mac's Allow window for an email** names every recipient (to, cc, bcc), the attachments, the subject and, with
     two Google accounts, the account it goes from, and shows no body: check it reads well. It's the only way a
     Mac-side approval happens (the box itself shows on the Mac window and the website too).
230. **Replies under an incoming email.** A new email's reply draft is the same box (the sender in To, Re: subject
     dimmed, since Gmail's reply can't change a subject). Edit the words or To, Send: you get "Sending… Undo" for ten
     seconds, then "Sent". Undo brings the box back with your edits. Cancel declines it. Real Gmail's handling of a
     changed To/Cc on a reply (it takes them as overrides) was never run against Google, only against a pretend Gmail.
231. **Emails with HTML.** If he ever writes an email as HTML (links, a table), the box says "Sends as plain text:
     formatting dropped" and what you see is what goes, with links as "words (address)". Forwards say the original's
     attachments go too (listed read-only, if Gmail's read of them worked).
232. **The phone gets the projector's settings (2026-12-18).** Install the new iPhone app (cable), open it, and with your
     Mac's Jester on, wait a few seconds. Nothing shows, but the Mac's dev.log says `phone hands: sealed 1 box`, and the
     server's log says `phone hands: roku’s box (…) sent to` your phone, then that it `holds roku`. The settings travel sealed for the phone; the server only passes them on.
233. **Local Network, asked once.** The first time the phone works the projector, iOS asks whether Jester may find
     devices on your local network. Allow. Saying no makes every projector step from the phone fail with the Mac's
     usual "can't find the projector" words.
234. **Projector from the phone, Mac off.** Quit Jester on the Mac (or close the lid away from Wi-Fi). On the phone, at
     home: "turn on the projector", "projector volume 20", "mute the projector", "open Hulu on the projector",
     "pause the projector", "press home on the projector", "is the projector on". Each should just happen, with no
     "your Mac isn't connected" and no offer for later.
235. **Play a title from the phone.** Mac off: "play Modern Family on Hulu on the projector". The server looks the
     title up (Wikidata) and the phone opens it in Hulu. Then "pick Krish on the projector" presses down to your
     profile. Try a title with no app named too: he should choose an app the projector has.
236. **What still needs the Mac.** Mac off: "what's on the projector screen" and "diagnose the projector" get the old
     "your Mac isn't connected… when it's back?" offer. If the projector is in deep standby, "turn on the projector"
     from the phone says only the Mac can wake it (Wake-on-LAN): turn on Fast TV start on the projector to avoid that.
237. **The device you talk to acts.** Mac ON, talk to the phone: projector steps run from the phone (dev.log on the
     server: the step went to the phone). Talk to the Mac: they run on the Mac as before.
238. **Projector moved to a new address.** If the router gives the projector a new IP, the phone scans your Wi-Fi for
     it by its serial and keeps working (a few seconds slower the first time).
239. **A browser tab can't pretend to be the phone.** Signed in to his website in Safari or Chrome (not the app): the
     server never sends projector steps there.
240. **Pairing, on both screens (2026-12-18).** Install the new iPhone app and update the server and the Mac. Open the
     app with the Mac's Jester on: within a few seconds the phone's own sheet asks "Pair this iPhone with <your Mac>?".
     Tap Pair. The phone shows "Your Mac should show 123 456" and the Mac shows its own dialog "Pair <your iPhone>?
     Check that your iPhone shows: 123 456". The six digits must be the same; choose Matches on the Mac and on the
     phone. The Mac's dev.log says `phone pair: … is paired with this Mac`, then `phone hands: sealed … for 1 paired
     phone`, and the phone gets its settings again (check 232 now happens only after this). Not now on the phone:
     nothing's asked again for a day.
241. **A wrong code is refused.** Pair again (with a second phone, or after quitting Jester on the Mac and moving
     `phone-pairs.json` out of its userData folder, then opening it again: there's no Forget button yet), and this time choose
     Doesn't Match on the Mac. Nothing is paired: the phone gets no settings, the Mac's dev.log says `wasn’t paired`,
     and asking again within ten minutes is refused. Pairing is never shown on the website itself, only in the app's
     sheet and the Mac's own dialog.
242. **Lights from the phone, Mac off.** Once the lights' jester.json has its `phone` part (cync-ble, sharing
     ~/.config/cync-lights/config.json) and the phone is paired: quit Jester on the Mac, then on the phone at home say
     "turn off the lights", "dim the bedside lights to 30", "make the lights red", "are the lights on". Each should
     happen with the same words the Mac uses, and no "your Mac isn't connected".
243. **Bluetooth, asked once.** The first lights step from the phone makes iOS ask whether Jester may use Bluetooth
     ("Jester turns your Cync lights on and off over Bluetooth."). Allow. Saying no, or Bluetooth off in Control
     Center, makes the phone hand the step to the Mac if it's on; with the Mac off he says Bluetooth is off or not
     allowed on the iPhone.
244. **Lights out of the phone's range go to the Mac.** Mac ON, away from the bulbs with the phone (another floor, or
     outside), talk to the phone: "turn off the lights". The phone can't hear them, so the Mac runs it and the lights
     go off (the server's log: `couldn’t reach it; trying the next`). With the Mac off too, he says none of the lights
     answered.
245. **Editing a shared file sends it again.** With the phone paired, change something in
     ~/.config/cync-lights/config.json (or the projector's roku_config.json) by hand and save. Within about a minute the
     Mac's dev.log says `shared files changed; the server is told`, then `sealed 1 box`, and the phone holds the new
     version, with nothing else changed in Controls.
246. **The phone's status updates Controls.** Mac off: ask the phone "are the lights on?" (or "is the projector on?").
     Then ask "what's on?" or look at what he knows: the answer the phone read is what he says is on, "just now", not
     an old reading from before the Mac went.
247. **The projector's apps from the phone.** Mac off: "play Bluey on the projector" with no app named. He should pick
     an app the projector has (the phone tells the server its installed apps), not one it would have to install.
248. **Pairing that only one side finished.** Pair again, but tap Cancel on the phone's code and Matches on the Mac.
     Within ten minutes the phone asks "Pair this iPhone with <your Mac>?" again; pair properly and the settings arrive
     without reopening the app. Also: with the phone's code up, choose Doesn't Match on the Mac: the phone's code goes
     away by itself and it says "Not paired with <your Mac>".
249. **Lights with Jester in the background.** Say "turn off the lights" to the phone and lock it at once, Mac off: he
     says he can't reach the lights while Jester is in the background (not that the bulbs have no power). With the Mac
     on, the Mac turns them off instead. First lights step ever, leave iOS's Bluetooth question unanswered for 20
     seconds with the Mac on: the Mac runs it.
250. **The phone's own features: flashlight and brightness (2026-12-18).** Update the server and install the new iPhone
     app. With Jester open on the phone: "turn on my flashlight", "flashlight to 30 percent", "turn it off", "set my
     phone's brightness to 40". Each happens on the phone, and his card says "Flashlight on" and so on. For the
     brightness he says it's at 40% while Jester's app is open, and that iOS puts your own back when you leave it.
     "Turn on my flashlight at 9" does nothing and he says it can't be kept for later (server dev.log: no `phone use:`
     line).
251. **Apps and Shortcuts on the phone.** "Open Spotify on my phone", "open Maps on my phone", then an app you don't
     have (he should say it isn't on this iPhone, not open something else). "Run my <a Shortcut you have> shortcut":
     the phone asks "Run your “<name>” shortcut?" with Run, Always run “<name>” and Cancel. Run: the Shortcuts app
     runs it. Always: next time that exact name runs without the question. Cancel: nothing runs, and he says you chose
     not to run it, without trying it another way. A shortcuts:// or workflow:// link on the page itself does nothing.
     Server dev.log: `phone use: open_app → <your iPhone>`.
252. **Contacts on the phone.** "What's Mom's number on my phone?" The first time iOS asks to allow Contacts (in
     Jester's words); after that he answers from the phone's contacts, and the phone shows a small note for about 3
     seconds ("Jester read your contacts for “Mom”"). His card shows only "Your iPhone's contacts · Done", never the
     number. A lookup needs two letters or more, and only the best matches come back ("Mom" no longer brings back
     "Momo"). Past 12 reads in 10 minutes he refuses plainly and says how long to wait.
253. **Music on the phone.** With something in the Music app's library: "pause the music on my phone", "next song",
     "what's playing on my phone", "play <an album or playlist you have> on my phone". The first use asks for access to
     your music library. A skip or a play names the song now playing; with nothing queued, next, previous and play say
     so plainly, and a next at the end of the queue is told as not done. With the Mac on too, "play <an artist> on my
     phone" plays on the phone, not in the Mac's Spotify (server dev.log: `phone use: their phone named`). "Play 3 AM
     by Matchbox Twenty on my phone" plays it: a time in a song's name isn't a time asked for. (Spotify playing is not
     this: that's Spotify's own app.)
254. **Apple Reminders and Calendar.** Name the app or the phone: "add buy milk to Reminders on my phone", "remind me
     in the Reminders app to call the dentist tomorrow at 9", "what's on my calendar today on my phone", "add lunch with
     Sam to my calendar on my phone Friday at noon". Each asks for its permission once, then lands in Apple's own app,
     not in Jester's list, and each read shows a note on the phone ("Jester read your reminders", "…your calendar for
     Tuesday"), with the same 12 reads in 10 minutes. "Remind me at 5 to stretch" and "add a reminder to stretch", with
     neither named, still go to Jester's own list, as before (said aloud, "my reminders" has no capital R to tell).
255. **A text drafted on the phone needs your Send tap.** Talking to the phone: "text Mom from my phone that I'm on my
     way". Apple's message screen opens filled in (also right after allowing Contacts the first time); nothing is sent
     until you tap Send. Tap Send: he says you sent it, never that he did. Leave it on the screen: he says it's waiting
     for your tap. Tap Cancel, or swipe the sheet down: nothing goes, and he says it was closed without being sent.
     "Call Dad from my phone": he says "Calling Dad (<number>) — confirm on your iPhone.", and only your tap places it;
     he never says he called. A number with an extension is dialed without it ("I left off the extension, 2; dial it
     once the call connects."); spelled numbers (1-800-FLOWERS) and leading codes like *67 are refused plainly.
256. **The device you talk to acts first.** Phone and Mac window both open, Jester open on the phone: type "turn on my
     flashlight" on the phone, then on the Mac window. Both times it's the phone's flashlight (the Mac has none), and
     with Jester closed on the phone he says "Your iPhone's Jester app isn't open."
257. **Siri: "Ask Jester".** Lock the phone, say "Hey Siri, ask Jester". The app comes forward and he's listening (no
     orb tap), and what you say next is answered on the phone. Said while he's already listening, he keeps listening
     (it never stops him). With the server down, Siri says "Jester’s server can’t be reached right now. In his app,
     “Talk to Jester here” works without it." (Control Center's Ask Jester shows the same words as a note), and
     nothing happens later: once the server's back, only what was asked in the last minute is done.
258. **Siri with the server down: "Tell Jester turn off the lights".** Stop the server (or put the phone on a network
     that can't reach it), lights paired as in 242. "Hey Siri, tell Jester turn off the lights": the lights go off and
     Siri says his line ("Lights off."). "Tell Jester turn off the lights in ten minutes": "I can only do that right now
     while your server's down." "Tell Jester what's the weather": "Jester’s server can’t be reached right now, and that
     isn’t one of the things this iPhone can do by itself." With the server back, "tell Jester what's the weather":
     Siri says "Okay, I’ve told Jester.", and he answers aloud on the phone, as if you'd said it to him (not written,
     as typed words are). With a question of his waiting, "tell Jester yes" counts as a yes said aloud.
259. **Control Center's Lights button.** iOS 18 or later: add Jester's "Lights" and "Ask Jester" controls in Control
     Center. Lights turns them on, then off, opening Jester to do it, and its answer shows as a note on the phone; Ask
     Jester opens him listening. A lights control with `"askFirst": true` isn't refused: the phone checks whether any
     light is on, then asks Run or Not now before it flips them (from the lock screen, iOS asks for Face ID first).
260. **The offline screen.** With the server unreachable, open the app: the "can't reach" card also offers "Talk to
     Jester here". On it, the mic button (on-device only: iOS asks for Speech Recognition once), the text field and a
     button for each held control: "goodnight" runs the scene's steps the phone can run and says which need the Mac.
     Spoken back in his voice if it's downloaded, else iOS's. Try again returns to the page once the server's back.
261. **Face ID for an "Ask first" control from the lock screen.** Give a lights control `"askFirst": true`, lock the
     phone, and run it from Siri or Control Center: Face ID (or your passcode) is asked before anything happens, then
     a confirm. Unlocked, in the app, it's the confirm alone.
262. **A text's question on the lock screen has no Yes.** Mac on, Messages set up: from the phone, "text Mom I'm on my
     way", and lock the phone before answering. The lock screen says "Send a text to Mom?" with no Yes or No: tapping
     it opens Jester, where the whole text and its Yes and No are. The same with quotes in the text ("text Mom tell
     him "yes" from me") and with a long one (a few sentences): no Yes or No, and none of its words, only "Send a text
     to Mom?" or "Send a text?".
263. **Scripts after a server restart with the Mac away.** Quit Jester on the Mac, restart the server, then from the
     phone ask "turn off the lights" and "goodnight". He answers (the phone runs them, or offers them for when the Mac
     is back), with no "vocabulary.has is not a function" in the server's dev.log.
264. **The helper, installed (2026-12-20).** Phone unlocked and reachable from the Mac (cable, or the same Wi-Fi):
     `cd desktop && npm run helper`. It builds "iCTRLUITests-Runner" (the helper) and "iCTRL" (its companion), installs
     both and mounts the Developer Disk Image. Developer Mode must be on (Settings › Privacy & Security). Open the
     helper once from the Home Screen: allow its Notifications and Local Network. The "Automation Running" banner shows
     and the screen dims while it runs.
265. **The first phone task, and pairing.** Install the new Jester app (`npm run phone`) after updating the server. In
     Jester on the phone, ask "open Settings on my phone and tell me what iOS version it's on". Allow Speech
     Recognition if asked. The helper opens for a moment and comes back; Jester asks "Let Jester use the helper?":
     tap Pair, then long-press the helper's "Authorization Request" notification and tap Allow. He then opens
     Settings, finds General › About and says the version. The phone's log (Console, `phone task:`) and the server's
     dev.log name ids and kinds only, never what was on the screen.
266. **He works the app while you watch, and stops when told.** "On my phone, open Notes and make a note that says
     test from Jester". Jester's Live Activity shows the step. Mid-way say "stop" (or tap Stop on the Live Activity):
     he stops at once and says so. The orange mic dot shows during the task and goes when it ends.
267. **Asking first, then the countdown.** "Text Sam on WhatsApp that I'm on my way, from my phone" (anyone you
     don't mind texting, or a group with only you). Before Send he asks you (spoken on the phone; answer "yes" aloud
     or on the lock screen). After your yes, the phone says "Tapping Send in 3 seconds. Say stop to cancel." Say
     "stop" once: nothing is sent and he says "Okay, I didn't tap Send." Again, letting it count down: it's sent.
268. **Never a password.** Ask him to sign in to an app that wants a password: he stops and says it's yours to type,
     and never types into the password field.
269. **A locked phone.** Start a task from the Mac's window while the phone is locked: he says it's locked and does
     nothing.
270. **The helper stops after a task.** Within a few seconds of a task ending, the "Automation Running" banner goes
     and the screen's back to full brightness. The next task starts it again by itself.
271. **After the phone restarts, at home.** Restart the iPhone, unlock it, Mac on and on the same Wi-Fi: within 10
     minutes the Mac's dev.log says the helper's disk image was mounted (an id, no name), and a phone task works
     without touching the Mac.
272. **After a restart, away from the Mac.** Once, set up the on-phone way: install LocalDevVPN (App Store), make a
     RemotePairing file on the Mac with idevice_pair (phone plugged in, "Remote pairing") and AirDrop it to the phone,
     then iCTRL › Settings › Runtime requirements › "Mount without a Mac…" and follow its four steps. Then restart the
     phone away from the Mac: connect LocalDevVPN, tap iCTRL › Re-mount, and a phone task works.
273. **A task started from the Mac.** With Jester open on the phone and the helper already running (a task in the
     last two minutes), ask the Mac "like the last post on my Instagram on my phone": the phone does it. With the
     phone's Jester closed, he says in one sentence that it needs Jester open on the phone, and does nothing.
274. **His voice twice?** When a phone task ends while you're in another app, the phone says how it went. Back in
     Jester, note whether his reply is spoken again; if it's a bother, tell me (the server's `endSay` switch).
275. **"No" and the 3 seconds.** In check 267's countdown, once the warning has finished, say "no" (not "stop"):
     nothing's sent. While the warning itself is still being said only the Live Activity's Cancel works; after it, a
     full 3 seconds hear "stop", "cancel" or "no". His own voice is never taken for "stop".
276. **Answering his question by voice.** "On my phone, text Sam on WhatsApp…" with two Sams in WhatsApp: he asks
     "Which Sam?" aloud on the phone. Answer "Sam Lee" aloud within 30 seconds: he carries on with that one. A "yes"
     said by a TV or someone else while a question is up on the Mac (not said on the phone) is never taken.
277. **Swiping across a list row asks first.** "On my phone, swipe left on the first email in Mail": he asks before
     the swipe (it can delete or archive), and the phone counts down before it too.
278. **Your playlist, in the app** (built 2026-12-24, with everything to 289: measured with your own Claude model on a
     pretend Mac, never on your real apps). With Spotify minimized, "open Spotify and start my relax and chill
     playlist": Spotify comes forward and "Relax / upbeat" plays. If it won't come forward he says why ("its window is
     minimized", "Chrome is in full screen in front"), and doesn't go to the website instead.
279. **Two windows to two screens.** "Move my VS Code window to the laptop screen and put Chrome on the monitor": both
     end where you said. Try it again with one of them in full screen.
280. **A no part way.** Give him a job that asks ("text Trisha on my way, then open Notes"), and say "no": the whole
     job stops there. Say no to opening a website you didn't name, and he looks for a way without it instead.
281. **Keep going.** Leave a question of his unanswered for a minute, then say "keep going": he asks it again, and
     nothing he'd done or sent is done again. Then take the mouse part way through a job, and say "keep going".
282. **It didn't work.** After a job he calls done, say "try again, it didn't work": he looks at how things are first,
     goes another way, and asks before sending anything he may have sent already.
283. **The recording mark.** The first job after the update may bring macOS's Screen Recording question once. While he
     works, macOS's recording mark is in the menu bar; seconds after he's done it's gone. Settings › Assistant and
     voice › "Watch the screen while working" off: no mark, and he still works.
284. **A slider.** "Set the brightness to 40 percent in System Settings": it goes there in one step, and he says where
     it ended.
285. **A part on the web.** With Chrome linked, "look up what time Blue Bottle in Hayes Valley closes today and write
     it in a new TextEdit document": Chrome finds it, and the answer is in the document. Try one that asks you something
     in Chrome, and say no, or leave it a minute: he stops there, and doesn't ask it all over again by himself.
286. **A reply is sent.** "Reply to Sam's email in Mail and say Tuesday works for me": one reply, and he asks before
     it goes. "Draft a reply…": it's left for you to send. "Text Trisha I'm home and text Sam I'm home": each gets it.
     An email with no subject: when Mail asks about that, he doesn't say it's sent, and asks you before "Send Anyway".
287. **Where things are.** After a few jobs, Settings › Assistant and voice › "Where things are in your apps" says how
     many he knows. Clear empties it.
288. **Chrome pages** (needs extension 0.5.0). "Add the cheapest desk lamp on this page to my cart": the cheapest one,
     once. A page that didn't do what he pressed is tried another way before he gives up.
289. **Sent, on a web page** (needs extension 0.5.0). On a site you can post or message on, have him send something to
     yourself: he asks first, sends it once, and says it went. Then the same with Wi-Fi off, or a form with a part left
     out: he says it didn't go, or that he can't tell, never that it's sent. How your own model reads real pages for
     this hasn't been measured.
290. **Side by side, exactly** (built 2026-12-24, after Spotify lay 44 points over VS Code). "Put Spotify on the left and
     my Jester VS Code window on the right": they meet in one line with nothing overlapping, in a second or two.
     Spotify goes no narrower than 800 points, so on the laptop it has 53% and VS Code the rest, and he says so. With
     Notes in Spotify's place, each is exactly half.
291. **The four corners.** "Put Notes, Safari, Mail and Calendar in the four corners": a quarter each, edge to edge.
     Then "put my windows in the corners", naming none: he looks at what's open and does it.
292. **A few words when it's done.** After either of those, or "play my Relax playlist": one short sentence. No scripts,
     no lights he didn't touch, no "take a quick look", no "anything else?".
293. **The purple border** (built 2026-12-24). Ask for something that takes a few steps: a thin purple glow fades in round
     the whole screen as he starts and out as he finishes, on every display, without flickering in between. When he
     asks you something it goes fainter until you answer. Say "stop", or take the mouse: it goes at once. Nothing
     for a question he only answers, for "show me how to…", or for your hand gestures. It isn't in your screenshots.
294. **The server keeps up.** After an update, Restart Jester on the Mac: within a minute or so of nobody talking to
     him, he says he's updated himself on the server (or "the server is on" in `~/Library/Logs/Jester/dev.log` has the
     same version as "version:").
295. **Restart his server, from the iPhone** (built 2026-12-24; pressed on a pretend phone and a scratch server, never
     yours). In the iPhone app: Settings › General › **Restart his server**. The button says Restarting…, the line under
     it "His server is starting again…", and in about 20 seconds "Restarted just now." If he was on an older version he
     comes back on the newest, and the app opens again on the same page to match.
296. **And from the Mac.** The same button in his window, and menu bar › **Restart Jester's Server**: "Restarting his
     server" on the screen, then "His server is back".
297. **Jester on the Mac, from the iPhone.** Settings › General › **Restart Jester on (your Mac's name)**: the app there
     quits and comes back, and the button says so. Not the Mac itself.
298. **"Restart yourself"**, aloud. He says "Restarting. I'll be back in about 20 seconds.", both go, and he says "I'm
     back" where you asked, and hears you again; once from across the room too, with the Mac untouched for ten minutes.
     Then "restart your server" (only that), "restart your app on my Mac" (only that), and the same typed on the phone.
     Say it once more and cut in with "no, stop": "Okay, I won't restart." "Restart your app", then "no, restart your
     server", is the server alone. "Restart my Mac" must never restart him, or the Mac, and "restart this app" is the
     app in front. Asked on the iPhone, it's still the iPhone that hears you once the Mac's app is back a few seconds
     after him.
299. **In the middle of something.** Give him a task of a few steps and press Restart his server while he's at it: it
     says what he's doing, and the button becomes **Restart anyway**. Aloud: "restart yourself", and he says what he's in
     the middle of and "Still want me to restart?" A "no" leaves everything as it was; a "yes" goes ahead. With an email
     waiting for your OK he asks no second question: he says it's waiting, and that "restart anyway" restarts him all
     the same, then asks about the email again. A plain "yes" or "no" there is the email's; "restart anyway", or "yes,
     please restart", restarts him and drops the email unsent, and "don't restart" keeps it waiting.
300. **A game with no questions** (built 2026-12-25; needs extension 0.5.1; played on a pretend Connections, never the
     real page). "Solve today's Connections on the New York Times": he opens it, picks four, presses Submit, and goes
     on to the end. No "Open nytimes.com?", no "Click Submit?", no "is this a different one?". Then Wordle, and one in
     an app on the Mac. "Solve it but ask me before you submit" asks each time; "and stop asking me" doesn't.
301. **One yes, said twice.** Tap Allow on a question and say "yeah, go ahead" as you do: he carries on with what he's
     doing and doesn't start it again.
302. **Allowed before.** Have him open a site you didn't name, or an app he asks about, and say yes; ask for the same
     tomorrow, or after a restart: nothing asked. On a page in Chrome that isn't a game (a poll, practice questions with
     choices to pick) he asks about Submit once, "now and for your other answers on this page", and not again in that
     task; in a new task, once more.
303. **And taking it back.** Settings › Tools and choices › **What you've allowed** lists each one, the same in his
     window and on the phone. Forget one, or say "ask me again before you open nytimes.com": asked the next time.
304. **Still asked every time**: a text, a post, a purchase, deleting something, signing out, a Terminal command, graded
     work handed in, a security setting. Say yes
     to one, then have him do another like it: he must ask again.
305. **A long talk** (305–314 built 2026-12-25; only made-up voices have tried any of it). Talk for fifteen minutes, then
     ask about something from the first minute. Then "tell me a long story", and right after it, "what time is it?":
     long, then short.
306. **What he thinks.** Ask his opinion of something and argue with it. He should have one, answer what you said, and
     not end every reply on a question.
307. **Stopping to think.** "I was thinking we could, um…", a second's quiet, and the rest: one turn, answered once. Then
     a whole sentence: he should answer sooner than he did. dev.log's `turn:` line says how each sounded.
308. **Commands as quick as ever**: "volume 30", "pause", "open Spotify", and a yes to something he asks.
309. **"Mm-hmm" on headphones.** While he tells a story: "mm-hmm", "yeah", "right", a laugh, a cough. He pauses, and goes
     on from the phrase he was on. Then the same on the Mac's speakers, at the volume you use.
310. **And what stops him**: "stop", "wait", "no", "hold on", and "yeah, but what about…", on both.
311. **"Yeah" as an answer.** Say it over him as he asks "Shall I send it?", and over an offer: it must be taken as yes,
     as it always was.
312. **Cut off, and back.** Interrupt a story with a question of your own, then "go on": he picks up near where he was.
313. **Phonon.** Settings › Assistant and voice › Jester's voice: pick one of Phonon's, wait for the 64 MB, Hear it,
     then talk to him, on speakers and headphones. Any click between its parts? "Mm-hmm" and "stop" as with George.
314. **On his website and the iPhone app**: 309 and 310 again, where you're heard by the server.
315. **The short way of asking again** (315–318 built 2026-12-25). Ask for the New York Times Connections by its whole
     name. In a new conversation, within three days: "open the connections and play it". It's that he opens, or he asks.
316. **The volume at once.** "Set the volume to 30 and open Spotify": the volume moves and he says so without a wait, and
     once Spotify's open he doesn't tell you the volume again. Then "mute", "unmute", and with AirPods in.
317. **Not a correction.** After any web search: "no, instead open Spotify". Settings › Connections shows no lesson from
     it. After he opens something in the wrong place, "no, in the app" still teaches him one.
318. **Your words, better heard.** Ask long things beginning with his name; the server's log says `his name kept from
     here` where Groq missed it, and what he answers is what you said.
319. **Searching with Brave** (319–325 built 2026-12-25). On his website, Settings › Models › Web search: His own browser
     says Ready (it's fetched the first time he starts with it, about 70 MB). Make a key at
     api-dashboard.search.brave.com on the plan called Search, set a monthly usage limit of $5 there, paste it and Save:
     it says On. "Try it" comes back "Brave answered, with … sources". Then quit Jester on the Mac and ask on your phone
     what NFL games are on: games and scores, with sources under them.
320. **Somewhere real.** "What's the best ramen near me?": places in your town by name, not a list of articles about
     ramen.
321. **Pictures.** "Show me pictures of the Northern Lights", in his window and in the iPhone app: a card of them, tap one
     for a big one, and close it.
322. **Videos.** "Find me videos of how to tie a bow tie": a card of them. Tap one and it plays there, with its sound.
     Then, by voice: "play the second one", "pause", "next", "close that". Then "find me … on Vimeo".
323. **The small viewer.** With his window closed and another app in front, ask for a video by voice: a small window comes
     up with it, the app you were in stays in front and keeps your typing, and "close that" takes it away.
324. **Turned down while he talks.** With a video playing, ask him something: it dips while he answers and comes back
     after. Once on the Mac and once on the iPhone.
325. **Bigger, and stopped.** With a video playing: "make it bigger", then "stop the video". Its sound must end too, and
     not come back once he's done talking.


### Hermes, for big jobs (2026-12-10)

"I want to integrate hermes agent into jester to make him better at performing all tasks." Hermes Agent is Nous
Research's open-source agent (MIT, github.com/NousResearch/hermes-agent; v1.0.0 read from its source that day): a
program of its own that plans, works through many steps, hands parts to helpers, and writes itself a skill when
something works. Asked how it should fit, the user chose: **his helper for big jobs** (Jester stays who you talk to),
**on the server**, thinking with **their own Claude key**, **asking before risky steps**, with **Jester's memory as
the one memory**, and with its self-taught skills, helpers and schedule on.

```
you ── talk ──► Jester (his own fast model, as ever)
                  │  big_job: "this is a big one"
                  ▼
               Hermes (its own user on the server)  ── Claude, through Jester's door (model-door.js)
                  │  Jester's tools over MCP (hermes-tools.js): the Mac, Chrome, the web, texts, notes
                  ▼
               Jester tells you how it went (hermes-jobs.js): said if you're there, on your phone if not
```

- **The tool** (`big_job` in `mcp/tools.js`; its card in `connections.js`): start, status, add, stop. Starting a job
  tells his model only that it started; the job runs behind the conversation, its steps on the pill, the phone's card
  and the lock screen (with a Stop), and its end is told like a reminder. What's said is a few sentences; the whole
  report is written in the chat, where his model has it for what you ask next. Two jobs at once at most.
- **Hermes's hands are Jester's** (`hermes-tools.js`, over the MCP server in `mcp/`, on a socket only Hermes's user
  can open). It gets what a job is done with and nothing that starts another job, reads a code out, or changes how
  you like things done. Every call is made as an overheard one, since a job reads pages and notes: what could do
  harm asks you first whatever the job says. Only one thing works the Mac at a time: Hermes's calls wait behind each
  other and behind what you have Jester doing, and what you ask for directly still comes first.
- **Your Claude key stays Jester's** (`model-door.js`). Hermes's "Anthropic" is a door on the same machine, with a
  token of its own for a key; Jester puts your key on each request, counts every reply into his ledger, and past the
  day's limit for big jobs (Settings › Models › Big jobs, $3 unless you change it) stops answering, which ends the
  job with the reason.
- **Hermes is boxed in** (`server/hermes-setup.sh`). It runs as a user of its own with no password and no sudo, can
  write only in its own home, can't see yours (the vault, Jester's keys), and can reach nothing off the machine.
  **Not closed yet** (found 2026-12-10): what's *on* the machine it can reach, all of it, and two of those programs
  reach the internet themselves with no password asked: Ollama (port 11434) and Syncthing's own page (8384). A job
  steered by a page it read could send things out through either. The mend is a firewall rule for Hermes's user on
  the server (new loopback connections to anything but Jester's door refused) and a password on Syncthing's page;
  it has to be made and tried on the server itself.
  The web is Jester's `search_web` and `read_page`; a site is your own Chrome through `use_browser`. A command it
  counts as dangerous (its own list: deleting folders, stopping services and the like) pauses for your yes, asked by
  Jester; no answer is a no. Its own memory of you is off; its skills are its own files.
- **Where there's no Hermes, there's none of this**: with `JESTER_HERMES_URL` unset his prompt, tools, connections
  and Settings are as they were.

Checked here: `tests/desktop-hermes.test.mjs` (the API as its source speaks it, jobs, the door, the tools, the
bridge staying up across a restart of Jester) and `npm run live-check -- hermes` (the real app against a stand-in for
Hermes, `tests/fixtures/fake-hermes.mjs`, written from its source and documentation).

Checked against the real Hermes 1.0.0 on the user's server that night, with runs sent straight to its API (never
through Jester's own conversation, which would have spoken to the user):

- its setup, as its own user, and its service, boxed in;
- its client finding Jester's sixteen tools over the socket (`hermes mcp test jester`). The first try failed, and was
  Jester's fault: today's MCP revision requires `ttlMs` and `cacheScope` on every list, his server left them out,
  and Hermes's client checks (fixed in `mcp/server.js`);
- a run answered by Claude through Jester's door, counted in his ledger, its prompt read from Anthropic's cache on
  the second run. The first try failed here too: Hermes fetches its Claude library on first use, and inside its box
  it can fetch nothing (the setup installs it beforehand now);
- a run calling `search_notes`, named `mcp__jester__search_notes` as `stepWords` expects;
- a request for an OK: it carries `prompt_id` and `execution_generation`, a bare choice is refused with 400, and
  answered with them a no leaves the command unrun and the job saying so. As `hermes.js` answers it.

**Not yet done for real**: a job begun by asking Jester (the checks above, 108–116): his model choosing `big_job`,
the job's card and Stop, a step on the Mac through a job, a job's own schedule, and a skill it writes.

**The first real try never reached Hermes** (2026-12-10, 07:18 UTC, check 109's own sentence): "research the three
best-rated ramen places near me and write up which to try first". The server's log has no job and Hermes's has no
run. The words begin "research", so the Mac's matcher took them (`voice-runner.js` `knows` → `canResearch`) before
his model was asked: it read nothing in the background in three seconds, asked "Want me to do it by hand in your
browser instead?", and on a yes the Mac's own assistant did it by hand and wrote it up in TextEdit, 34 seconds later.
Now, where Hermes is set up and his model takes tools, a search or a piece of research is his model's to place
(`conversation.js`, before `commands.knows`): a quick look-up is `search_web`'s, research with a write-up is a big
job's. Asked of the user's own Claude Haiku 5.5 (`npm run brain-check -- --match "big job"`): that sentence starts a
job when where they are is known, and asks where when it isn't; a score, a text, one app, a plain question and
"search the web for…" start none.

They also saw it "stuck on 2 of 5". That is the Mac assistant's own count of its plan (`agent/plan.js` `stepLine`),
which stays on a step for as long as his model is working inside it. Whether steps 3 to 5 ran too fast to show, or
his model finished the whole task inside step 2, isn't known: the Mac's Jester keeps a log only when it's started
with one (`JESTER_LOG`), and wasn't.

### The projector's Hulu stays the projector's (2026-12-08)

That night "turn on the projector, open up Hulu and go to Modern Family" turned it on and opened Hulu, and dropped
Modern Family without a word (no control could take a title). "Click on Krish in Hulu" went to the browser, and the Mac
guessed it into the projector's "open Hulu" again; "check it" read the screen, and "the player is starting up" became
"give it a moment and I'll check again", four times; "try now" ran the connection test. Now: `text` controls carry
words to a script; a browser or computer task naming what a script just worked (within 45 minutes, unless your words
say Chrome, the browser, the computer or the Mac) is stopped once and sent back to the script's controls; the Mac
never guesses a task the brain gave the browser or computer onto a script; the catalog gives each control a phrase, so
the three that "say what's on" are told apart; a reading is all he knows; and what no control can do is said
(`not_done`). Unit tests only: needs the server and the Mac updated, and the Roku script's own `text` controls.

104. **A show by name**: "turn on the projector, open Hulu and go to Modern Family". It's played by name, and he says
    what the script said of it ("should be starting", not "it's playing" unless it is).
105. **Hulu's menus are the projector's**: with Hulu up there, "click on Krish" goes to the projector's controls, or he
    says plainly he can't pick that there and what he can do; nothing opens in Chrome, and Hulu isn't reopened.
106. **What he can see**: "do you see it now?" with Hulu on its own menus: he says what the script could tell and that
    he can't see the rest from here, never "give it a minute, I'll check again".
107. **Chrome when you say so**: right after, "open Hulu in Chrome": it opens in Chrome, no question.

## Things learned the hard way

- "The app in front" is the active app (the driver reads accessibility's `AXFocusedApplication`), not the first
  ordinary window the window server lists. That list runs front to back across every screen, and an app in full
  screen keeps windows over everyone's: Chrome full screen on the laptop lists a 1512 × 81 toolbar strip above any
  app brought forward on the monitor (2026-12-07: every "move this window to the other screen" failed as "didn't
  come to the front"). The first listed window is still given as `top`, for macOS's own dialogs. Don't read the
  active app through AppKit (`NSWorkspace.frontmostApplication`, `NSRunningApplication.isActive`) in the driver:
  those change only when a main run loop turns, and the driver has none, so they stay stale.
- When the active app has no window of its own on screen (its last one closed, the desktop clicked, a menu-bar
  app), the driver's `frontmost` gives the window on top instead, and says who is really active in `active`. The
  keyboard is the active app's, so that is the app in front (`frontApp` in agent/host.js). Taking the window on top
  for it meant the app a step was for was never brought forward, and its keys were refused on every try or sent to
  the other app and called done (found by reading, 2026-12-11).
- A made-up driver in a test has to keep the real one's rules, or the test proves nothing. The real driver acts
  only on its newest read of the screen ("the screen has been read again since"). `enter_code` read the screen
  again and then typed with the read from before: on a real Mac it could never type a code, and used the code up
  trying. Its test passed for a week because the test's driver took any read's numbers.
- An app's file isn't always named what the app runs as: iTerm.app runs as "iTerm2", Visual Studio Code as "Code".
  Until an app is running only its file's name is known, so whether it has come forward is asked again of the
  running apps while it's waited for (`cameToFront` in voice-runner.js).
- A window moved onto a screen that's showing another app in full screen lands on that screen's desktop, out of
  sight: the window server drops it from the on-screen list within a few hundredths of a second, while its frame
  says it's there. Made its app's main window and raised (`AXMain`, `AXRaise`), it brings that desktop onto the
  screen; `placeWindow` does that and says `raised`/`shown`. Test this with a regular app's window: an accessory
  app's (a menu-bar app's) floats over full screen, so it never goes out of sight (2026-12-07, a test that misled).
- The Mac's own settings (system-settings.js): `osascript` that touches the sound (`get volume settings`, `set
  volume`) takes about 2.5 s of CPU on the user's MacBook every time, so a change reads and sets in one script.
  Core Audio asked straight takes as long in a new program; in one that's running it's 1–7 ms, so `jester-ducker` does
  it (its `volume` command) and osascript only when that can't.
  Brightness through DisplayServices takes 0.1–0.3 s. Handing CBBlueLightClient's `getBlueLightStatus:` a buffer
  through the JavaScript bridge is refused, and through `objc_msgSend` it crashed osascript: Night Shift is set,
  never read. An external screen's brightness is the screen's own (DDC); DisplayServices can't change it.
- A task that works the screen by hand can't see or click behind the screen saver or a locked screen: on
  2026-12-05 the assistant spent ten model calls clicking at System Settings, which never came forward. It now
  puts the screen saver away first and says so plainly when the screen is locked.

- An iPhone gives a page the mic without asking only within a minute of the last time it was capturing, unless
  it's asked for in a tap (ten minutes then): WebKit's `UserMediaPermissionRequestManagerProxy`. A page that stops
  its mic and asks for it again later is asked again. Keep it, muted. A Home Screen app asks again on every fresh
  launch whatever the page does (WebKit bug 327237).
- In Chrome, an AudioContext suspended while its mic's track was disabled makes no sound again if the track is
  enabled before the context resumes, though both say they're live and running. Close the context and make a
  new one on the same stream instead.
- Kokoro on four Neoverse-N1 cores (the Oracle server): on two threads a line takes longer to make than to say,
  so every sentence waits; on four, about 0.65 of its length. Its int8 model is twice as slow there as full
  precision.
- A Mac linked to the cloud played the server's voice, not its own: the M4 Pro makes it about four times as
  quickly (220 ms to a short line's first piece, against a second), and the server is only 40 ms away. So the
  server sends the words and the Mac makes, keeps and plays the sound; only a piece's number goes back and forth.
- Claude's structured outputs (2026-12-01, Haiku and Sonnet 5.5): what compiles goes by optional fields in one
  object far more than in all (8 in one: taken; 12: 33 s on Sonnet; 16: no answer in 45 s; 24: refused after three
  minutes, which an app sees only as a model too slow), and by alternatives, each `$ref` counted where it's used
  (the desktop agent's 21 were refused at once: "The compiled grammar is too large", where on 2026-11-14 they'd
  been taken). Measure a schema against the real API before holding a model to it; model-client.js asks again in
  words when one is refused.
- Not held to a schema, Claude Sonnet 5.5 writes an agent's step as a tool call (`<invoke name="find">…`) or leaves
  a code fence after the JSON; one closing line ("Your whole reply is that one JSON object: never a tool call, XML,
  a code fence or words around it.") took it from 0 of 3 to 17 of 18.
- A model drafting a jester.json writes "run" as it's typed in the script's own usage ("python3 roku.py") and an
  argument with its value as one string ("vol {value}"), and gives phrases like "mute" that are matched before
  anything else Jester knows. script-draft.js mends all three; check a draft's review before adding it.

- Electron's `navigator.geolocation` on a Mac waits for Location Services to
  allow it and never asks: Chrome asks from its own layer, which Electron
  doesn't have. The page timed out, and macOS never showed its question. Jester
  asks Core Location himself (`native/jester-location`).

- VS Code sets `ELECTRON_RUN_AS_NODE=1` for its terminals, and `open` passes it
  on: Electron then starts as plain Node. `scripts/start.mjs` and
  `scripts/dev-mac.mjs` clear it.
- Electron pages already have a `window.chrome`, so the shim attaches
  `runtime` and `storage` to it with `contextBridge.executeInMainWorld`.
- Electron forbids external buffers: sherpa-onnx needs `readWave(file, false)`
  and `vad.front(false)`.
- The voice-activity detector fires a syllable into the first word; decoding
  starts 1 s before it fired, or "lock the screen" becomes "the screen".
- This repository is in ~/Downloads, which macOS guards: an app launched with
  `open` must be allowed into Downloads (one prompt), and `open --stdout`
  can't write there at all.
- npm's Electron.app is ad-hoc signed, and so is Jester.app, its renamed copy;
  macOS ties the permissions it grants to that exact build, so they reset when
  Electron is upgraded.
- macOS's accessibility hit test (`AXUIElementCopyElementAtPosition` on the
  system-wide element) fails outright under an Electron window drawn over the
  display, click-through or not — Jester's own overlay. Other apps' overlays
  (Sapphire's full-screen window at layer 28) don't stop it. Asking an app
  element at a point returns the app itself, and `AXWindows` returned app
  elements for every app tried, so there is no way around it from the
  driver: Jester hides its overlays for the moment a click looks.
- So the border he works in (`native/jester-glow`) is a program of its own: with it up over the whole display, reads
  and hit tests answer as before (2026-12-24, macOS 26). It also reaches over the menu bar, by not letting macOS move
  its window (`constrainFrameRect`), and `sharingType = .none` keeps it out of ScreenCaptureKit, `screencapture` and
  Electron's `desktopCapturer` alike: his live eyes saw no change at the edge as it faded, and 16 without it.
- Windows just shown are listed by the window server at 90% scale for a
  moment (an appearance animation): compare their bounds with care.
- Electron treats a page asking for full screen as a permission request:
  refuse it and the page's request never settles. The calibration screen
  waits on it, so Start did nothing until Jester's pages were allowed it.
- A page leaving full screen waits for the window to change size; if it
  never does (an unfocused window isn't allowed full screen), the page
  freezes. Electron's "simple" full screen never tells the page it has left
  at all. So the calibration window opens already in full screen, which
  makes the page's own requests instant, and a page's `window.close()` goes
  through the main process, which leaves full screen before closing — a
  window closed mid-animation is lost.
- Chromium and Electron apps have no accessibility tree until asked
  (`AXManualAccessibility`, or `AXEnhancedUserInterface` for Chrome-family
  browsers), and the tree takes about two seconds to appear. The app should
  `wake` each app as it comes to the front, not when it is pointed at.
- A scroll event takes the cursor position from when it was made, which can
  predate a move posted just before it; the driver sets it explicitly.
- ⌘A then Backspace failed with keys posted at the HID tap from a HID-state
  source and macOS's modifier bits overwritten. Posted at the session tap
  with no source, modifier bits set exactly (left-key device bits included)
  and 4 ms between keys, the page sees ⌘, ⌘A, Backspace and the field clears.
  The input check still tries other tap/source combinations if the first
  fails, and records what the page received.
- Chrome reads a throwaway profile's native-messaging hosts from
  `<user-data-dir>/NativeMessagingHosts`, so the link spike never touches your
  Chrome. A host manifest can't add arguments; the relay recognises the
  `chrome-extension://` origin Chrome passes instead.
- A relay Chrome starts from `~/Downloads`, where this repo lives on the
  development Mac, never gets past macOS's loader: it waits forever to open
  its own file, as macOS guards that folder (2026-11-07; the spike had passed
  on 2026-10-21). Copied to a temp folder, the same binary passes every check,
  so the spike runs it from there, and the link must install the relay outside
  ~/Downloads, ~/Desktop and ~/Documents.
- Electron has no on-device Web Speech recognizer, so the preload gives the
  engine page a `SpeechRecognition` of the same shape, and `voice.js` runs
  unchanged. A function passed through `contextBridge` twice needn't arrive
  as the same function, so it registers one listener and routes by session.
- `--use-file-for-fake-audio-capture` fails in Chromium's sandboxed audio
  process ("Failed to read … as input to the fake device"); the self-test
  runs audio in the browser process (`AudioServiceOutOfProcess` off).
- AppKit's list of running apps only updates while a main run loop turns, and
  jester-driver doesn't run one: it looks each process up instead
  (`proc_listallpids` + `runningApplicationWithProcessIdentifier`, 9 ms warm).
- "Volume 30" runs `set volume output volume 30 without output muted`: a
  muted Mac comes back at the level asked for.
- macOS slides a display-sized window down below the menu bar, so the
  overlay's bottom ~34 px are off screen: anything placed from its bottom
  edge must add that back. The overlay page measures it against
  `screen.availTop + availHeight`, which also keeps pills above the Dock.
- Commands a real mic got garbled ("Lake's part of five full screen") came
  out exactly right from synthetic speech ("Make Spotify full screen"), so
  the 44-command synthetic set ranks models but doesn't predict real use.
- That overlay effect reaches beyond hit tests and beyond one instance: with
  a running Jester's overlays up, a test copy's own `AXWindows` came back as
  its app element; with that Jester quit, the same read found its Settings
  window and 144 controls in 38 ms. So the assistant reads with overlays
  hidden, and `JESTER_SELFTEST_AGENT` needs no other Jester running.
- None of that reproduced on 2026-11-04 (macOS 26, Darwin 25.6): with Jester's
  real overlays up, reads and hit tests of a separate Electron app worked, with
  or without Jester's own tree switched on, and 40 of 40 reads of Calculator
  worked with the × and its question up. What changed isn't known, so the
  overlays still hide. The × stays up, at `pop-up-menu` level rather than the
  overlay's `screen-saver`, as the failures were only ever seen at that level.
  Should reads ever fail while a task runs, look there first.
- Electron holds `ready` until the entry module's top-level `await`s finish, so
  a test entry that imports `main.js` and then waits for the app at top level
  never starts: run the waiting in a detached async function.
- A Chromium window's page isn't in its tree at all until about a second
  after the app is first asked (not even as an empty web area), so the driver
  knows Chromium apps by the framework in their bundle (Electron, Chrome,
  Spotify's CEF) and waits for a web area with content.
- Apps that embed Chromium without Electron (Spotify's CEF) answer only
  `AXEnhancedUserInterface`, not Electron's `AXManualAccessibility`: without
  it, both models saw Spotify's window as next to empty and gave up; with it,
  a search for Gunna reads as 285 controls, each result's Play among them.
- Short labels need their place: Spotify's top result and its player bar both
  have a button named just "Play" (the second resumes whatever played last).
  The snapshot names the nearest named container for labels of three words or
  fewer: `[118] button "Play" — in "Gunna"`, `[82] button "Play" — in "Player
  controls"`. The goal ranks lines by whole words, so "play" no longer pulls
  in every "Playlist".
- driver.js sent `{ id, cmd, ...params }`: a command with its own `id` field
  took over the request's, so its reply never matched. The request's id now
  goes last, and `act` names its target `element`.
- sherpa-onnx hotwords (contextual biasing) don't work with this package:
  without the model's `bpe.vocab`, phrases must be written as the model's
  pieces, and sherpa-onnx splits a piece like `▁St` into `▁` + `St`, which
  aren't pieces; one bad phrase and it skips them all.

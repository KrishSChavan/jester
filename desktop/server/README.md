# Jester in the cloud

His brain runs on a server: his conversation, memory, tasks, reminders, mail and briefs. You talk to him on his
website from any of your devices, and from the Jester app on your Mac. The Mac is his hands, eyes and ears there.
Gestures, the cursor, Chrome and your apps never leave it.

```
            Your server: his brain (this folder)
   conversation · memory (your vault) · tasks · reminders · mail · briefs · his voice · hearing
                 ▲                                     ▲
      his website, in any browser          Jester on your Mac ("Use Jester in the cloud")
      on your tailnet: type or talk        gestures, cursor, apps, Chrome, Apple Watch, lights
```

It's the same app as on the Mac, started with `JESTER_SERVER=1` (main.js). The server has no camera, cursor,
overlays, menu bar or driver, and his window is a website (`src/main/web-gateway.js`).

## What it costs

Nothing, on Oracle Cloud's Always Free tier: an **Ampere A1** server with 4 cores and 24 GB of memory, 200 GB of
disk and 10 TB of traffic a month.

- **Talking is done by a cloud model.** Use Groq's free `openai/gpt-oss-120b`, ticked for Talking, or Claude.
  The server has no GPU. On its CPU, Ollama's 9b model would take tens of seconds before each answer.
- **Ollama on the server does two cheap jobs.** It searches your notes by meaning with `nomic-embed-text`, and
  `qwen3.5:2b` answers when the cloud model can't (out of free requests, say).
- **Oracle can reclaim Always Free servers it finds idle** (low CPU, network and memory use over a week). To avoid
  that, upgrade the account to Pay As You Go: Always Free resources stay free, and reclaiming doesn't apply. That
  upgrade also helps when creating the server says "Out of capacity". Set a budget alert of $1 if you want to be sure
  nothing's ever charged.

## Setting it up

### 1. The server

In the Oracle Cloud console: **Compute › Instances › Create instance**.

- **Image:** Canonical Ubuntu **24.04** (not "Minimal").
- **Shape:** Ampere › **VM.Standard.A1.Flex**, 4 OCPUs, 24 GB memory.
- **Networking:** the defaults, with a public IP so you can SSH in. Don't open any other ports: Tailscale needs none.
- **SSH keys:** upload your Mac's `~/.ssh/id_ed25519.pub`, or let Oracle make a key and download it.
- **Boot volume:** 100 GB is plenty.

"Out of capacity"? Try another availability domain, or try again later. Pay As You Go (above) helps too.

### 2. Tailscale, on your devices

Install Tailscale (free) on your Mac and phone, and sign in to each with the same account: tailscale.com/download.
In the admin console (login.tailscale.com › DNS), turn on **MagicDNS** and **HTTPS Certificates**. His website
needs HTTPS: browsers only use the microphone on a secure page.

### 3. Run the setup

```sh
ssh ubuntu@<the server's public IP>
curl -fsSL https://raw.githubusercontent.com/KrishSChavan/jester/main/desktop/server/setup.sh | bash
```

It takes 10–15 minutes. It installs everything, signs the server in to Tailscale (open the link it prints), and
starts Jester. At the end it prints **his link**: `https://<server>.<tailnet>.ts.net/?key=…`. Keep it private, since
it's the key to him. If you lose it: `cat ~/.config/Jester/web-key`.

### 4. Your vault (Obsidian, via Syncthing)

Jester doesn't run Obsidian. He reads and writes your vault's Markdown files directly. Syncthing keeps the
server's copy (`~/vault`) the same as your Mac's, both ways. You keep using Obsidian on the Mac.

1. On the Mac: `brew install --cask syncthing-app` (or syncthing.net), and open it.
2. Reach the server's Syncthing from your Mac: `ssh -L 8385:127.0.0.1:8384 ubuntu@<server IP>`, then open
   http://localhost:8385.
3. In the Mac's Syncthing: **Add Remote Device**, using the server's device ID (Actions › Show ID, on the server's
   page). Accept the device on the server's page.
4. In the Mac's Syncthing: **Add Folder**, with the folder path set to your vault
   (`~/Documents/Jester-Obsidian-DB/Jester Desktop`), shared with the server. On the server's page, accept it with
   the folder path set to `/home/ubuntu/vault`.

macOS asks once whether Syncthing may use your Documents folder: allow it. Then restart Jester on the server so he
reads the whole vault: `sudo systemctl restart jester`.

Don't use iCloud for the vault here: it can't sync to a Linux server.

### 5. His website

On each device, open his link once (the one ending in `?key=…`). It's remembered after that, so bookmark
`https://<server>.<tailnet>.ts.net/`. A device that isn't signed in gets a page to paste the link into.

**As an app:** his website installs like one, with his icon, full screen, from the Home Screen. On an iPhone, in
Safari: **Share › Add to Home Screen** (his Settings has a card saying so for the browser you're in; Chrome on
Android or a computer gets an **Install** button there). An iPhone's Home Screen app keeps its own sign-in, apart
from Safari's: added from his signed-in site, it signs itself in the first time it opens, within a day; after that,
or on another device, **Settings › Copy a sign-in link** makes a link that works for a day (never the key itself).
With Tailscale off, the app says it can't reach him instead of showing an error.

**If his icon changes** (or you still see an old one): update the server (the
setup line above), then reload the page for the tab's icon. An app already on a
Home Screen keeps the icon it was added with: on an iPhone, remove it from the
Home Screen and add it again; Chrome on Android or a computer replaces it by
itself within a day or so of the next time it's opened. Each icon's address
carries a stamp that changes with the art (`iconVersion` in
`src/main/web-gateway.js`), which is what makes a browser look again.

Then, in his Settings on the website:

- **Models:** add your Groq key and tick **Talking**; add your Claude key and tick **Actions**. Your Mac's keys stay
  sealed in its keychain, so the server needs its own.
- **Assistant and voice:** his voice, and your voice (teach it again on the website, with your laptop's or phone's
  mic). Notifications are in Settings › Devices.
- **Weather and calendars:** **Where your device is** (the phone or computer you're using says where it is, after
  its browser asks you once), or **a place**. Add your calendars' links again.
- **Memory:** it reads `~/vault`. **Choose** uses that folder; there's no folder picker on a server.

To talk out loud on the website: click anywhere on his page (that browser becomes the one he hears and speaks
through), then turn on listening. Your browser asks for the microphone the first time. The last browser you click
in, or your Mac when you sit back down at it, is the one he uses.

### 6. Your Mac

In Jester on the Mac: **Settings › Jester in the cloud**, paste his link, and **Use it**. He restarts. After that:

- His window (the Dock icon, or Talk in the menu bar) is the server's website.
- Settings stays this Mac's own: gestures, permissions, Chrome, Apple Watch.
- What you ask him to do on the computer, by voice on any device or typed on the website, is done on the Mac.
- **Controls** (the sliders button) is on the website too, phone included, and runs your Mac's scripts (your
  lights) through the Mac's link. Adding a script folder is the Mac's: its + opens a folder dialog on the Mac, and
  a script that's new, or runs something new, is only added once you say yes in a dialog on the Mac. With the Mac
  away, Controls says so.
- The Mac's clock is off: reminders, timers, mail and briefs come from the server, once.

**Stop** on the same page goes back to Jester on the Mac alone.

**The first time a Mac links**, its Jester moves in (`src/main/move-in.js`): the models' keys, the Gmail sign-in,
calendars, tasks and reminders, taught phrases, your voiceprint, recent chats and settings go to the server over the
link, once, and the server starts again with them. Keys are sealed on the server's disk. After that the server's is
the one that counts: a Mac linking again moves nothing. What's the Mac's alone stays there (its scripts and scenes,
the watch's key, the pointer's calibration).

### 6a. A password, and signing out

Settings › Devices on the website has **Password**: set one (10 characters or more) from a device that's signed
in, and a new device signs in with it on his sign-in page, with no link. Only a salted hash is kept, sealed. Wrong
tries lock an address out for a minute, then longer, up to an hour; thirty wrong tries from anywhere in a quarter
hour close password sign-in for that long (signed-in devices and the key link go on working). Changing it needs the
current one. **Sign out here** takes this browser's sign-in back.

### 6b. Every device, linked

- **Devices** (Settings › Devices on the website): every phone, browser and computer he's been opened on, whether
  he's open there now and on what, and when it was last used. He's told the same with what you say, so "where are you
  open?" has an answer. Name this device there.
- **A chat per device.** The phone and the laptop each have their own chat going on, so both can be asked something
  at once. A banner on his screen offers the chat going on on another device (one with a running task first): tap it
  to see that chat and type into it; close it to keep it out of the way. Chats that are over are one list, each
  marked with its device.
- **Notifications from his own app**, in place of ntfy: on the phone, open Jester from the Home Screen, then
  Settings › Devices › **Notifications here › Turn on**. What he has to tell you while you're away from your
  devices, a task finishing, or a yes-or-no he needs, comes as a notification. It's encrypted to the device (Web
  Push): the push service that carries it can't read it.
- **The phone as a remote.** What you ask for on a computer is done on your Mac. The hand and the moon on his screen
  are the Mac's (gestures, sleep), Controls runs its scripts, and Settings › Devices has its Sleep, Gestures and
  Stop its task.
- **More than one computer.** Each Mac that links is listed. What's asked goes to the one you name ("on my
  MacBook", "on the desktop"), else the one the chat is on, else the one you touched last; a task's question comes
  back to the chat that started it.

### 7. Your Google account (Gmail, Calendar, Drive and the rest), optional

Signed in to Google as the account you want him to use, open Google's Personal mode page:
`https://console.cloud.google.com/auth/overview/personal?apis=ws,wsmcp,tasksmcp&clientType=web&isAgent=true`.
Leave "Use this client for an AI-powered agent" ticked, and under **Authorized redirect URIs** add your server's own
address followed by `/google/back` (for example `https://jester.tail1234.ts.net/google/back`; it's shown in Settings ›
Google). Tick the policy, **Continue**, and press **Download JSON** before closing the box (Google won't show the
secret again).

Then, on the website: **Settings › Google › Choose the file…**, pick that JSON, and **Sign in with Google**. Google's
page opens, and comes back to your server by itself: the tab says "Signed in". Each account (a school account, say)
needs its own file, made while signed in to Google as that account.

(A Desktop app's client from before still works: put it on the server as `~/google-client.json`, uncomment
`JESTER_GOOGLE_CLIENT` in `~/jester.env`, and paste the address Google's page lands on, as this step used to say.)

### 8. Hermes, for big jobs (optional)

Hermes Agent (Nous Research's open-source agent) beside him, as his helper for what's long or hard: research that
ends in a write-up, jobs of many steps, things to keep doing on a schedule. Jester stays who you talk to; he hands
Hermes the job, goes on talking, and tells you when it's done. On the server, after the setup above:

```sh
bash ~/jester/desktop/server/hermes-setup.sh
```

It takes a few minutes. It makes a user of its own for Hermes (no password, no sudo), installs Hermes for that user
with Hermes's own installer, and runs it as a service (`jester-hermes`) that can write only in its own home, can't
see yours, and can reach nothing off the server. Then it tells Jester where Hermes is and restarts him.

One gap in that box, not yet closed (2026-12-10): Hermes can reach every program listening on the server itself,
and two of them can reach the internet with no password asked, Ollama (11434) and Syncthing's own page (8384).
Until a firewall rule for Hermes's user closes it, give Syncthing's page a password (its Settings › GUI).

- **Your Claude key stays with Jester.** Hermes asks Claude through a door Jester opens on the server; Jester puts
  your key on each request and counts what's spent. So there must be a Claude model saved in Settings › Models.
- **A limit on what jobs spend**: Settings › Models › Big jobs, $3 a day unless you change it. Each job is also
  capped at 80 turns and 45 minutes (the top of `hermes-setup.sh`).
- **What Hermes can touch**: its own folder on the server, and Jester's tools (your Mac, your Chrome, the web, your
  texts and notes), which ask you before anything is sent, bought or deleted, as ever. A command of its own that it
  counts as dangerous waits for your yes, asked by Jester.
- **Its own commands have no internet.** That's the two `IPAddress` lines in
  `/etc/systemd/system/jester-hermes.service`; the comment there says what taking them out means.

Update Hermes: `sudo -u hermes -H /home/hermes/.local/bin/hermes update`, then `sudo systemctl restart jester-hermes`.
Take it away: the top of `hermes-setup.sh` says how.

## Bringing what's on your Mac along (optional)

Tasks, reminders and the past week's chats are files in `~/Library/Application Support/Jester/` on the Mac:

```sh
cd ~/Library/Application\ Support/Jester
scp tasks.json chats.json recollections.json ubuntu@<server IP>:~/.config/Jester/
ssh ubuntu@<server IP> sudo systemctl restart jester
```

## Looking after it

| | |
|---|---|
| Is he running? | `systemctl status jester` |
| What's he doing? | `tail -f ~/.config/Jester/logs/dev.log` |
| Why didn't he start? | `journalctl -u jester -n 80` |
| Update him | he does it himself (below); by hand: `cd ~/jester && git fetch -q origin main && git checkout -q -B main origin/main && sudo systemctl restart jester` (`npm ci` in `desktop/` too when packages changed), or run the setup line again |
| What did he update? | `cat ~/.config/Jester/self-update.json`, and `grep 'update:' ~/.config/Jester/logs/dev.log` |
| A new key (everyone signs in again) | `rm ~/.config/Jester/web-key && sudo systemctl restart jester` |
| Is Hermes running? (if set up) | `systemctl status jester-hermes` |
| What's Hermes doing? | `journalctl -u jester-hermes -f`, and Jester's side: `grep -i hermes ~/.config/Jester/logs/dev.log \| tail` |

**Restarting him** needs none of that: Settings › General › **Restart his server** (on his website, so in the iPhone
app and the Mac's window), the Mac's menu bar › **Restart Jester's Server**, or tell him "restart your server". A small
update that's waiting is taken as he goes. Frozen altogether he can't be asked, so a process beside him
(`src/main/server-watchdog.js`) ends him after a minute and a half of silence, and systemd starts him again.

**He updates himself** (`src/main/self-update.js`): every few hours, and soon after a linked Mac says it's on
something newer, he fetches `origin main`. Only a fast-forward is ever taken, and only at a calm moment (no task
running or asking, nobody talking to him by voice or touching anything for a few minutes): `npm ci` if
`package-lock.json` changed, into `desktop/.update-packages` and swapped in only once whole (then Electron's sandbox
helper is made root's again, which needs the `sudo` without a password Ubuntu's user has; the old packages wait in
`desktop/node_modules.before-update` until he's started again), then he exits and systemd starts him again. He tells
you what he did as any line of his (said, or sent to your phone). With changes in `~/jester` not committed, commits
there that aren't on GitHub, or another branch checked out, he leaves it and tells you once. An update that changes
how the server and your Mac talk waits until the Mac has it. A step that fails puts the files and packages back,
keeps the old version running, isn't tried again for half a day, and says so. The Mac running him from a checkout
does the same; `JESTER_NO_SELF_UPDATE=1` in `~/jester.env` turns it off.

## Searching the web

He searches on the server itself, so a question from your phone is answered with the Mac shut. Put a Brave Search key in
Settings › Models › Web search and it finds his web pages and pictures: make one at api-dashboard.search.brave.com, on
the plan called Search. About 1,000 searches a month are free, then about half a cent each; it asks for a card, and a
monthly usage limit of $5 there keeps it free. When Brave can't, he tries Bing, then Claude's web search on your Claude
key (about 1¢ a search; the switch is on the same page).

The pages found are opened and read in his own browser, Obscura, a program with no window, which also searches YouTube
and Bing for videos. There's nothing to install: he fetches it himself (about 70 MB, checked against its sha256) the
first time he starts with it, into `obscura/` in his settings folder, and Settings › Models › Web search says how it's
going. It needs glibc 2.35 or newer, which Ubuntu 24.04 has. The setup line also installs his page reader
(`npm run scraping:setup -- --browser`), for reading a whole page.

## What doesn't work on the server (yet)

- **Where you are, from the device.** Pick a place in Settings.
- **Scripts on your home network** (lights): they run on the Mac, so they work when you ask from any device. A
  script set for a time (“lights off at 11”) is the server's, and can't reach your lights.
- **Importing chats from Claude or ChatGPT.** Import them on the Mac before switching: they land in the vault,
  which syncs.
- **Always-on listening streams the microphone to the server** (about 30 KB a second) while it's on. Over Tailscale
  that's encrypted end to end.

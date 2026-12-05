/**
 * A text sent from the Messages app, by AppleScript: the way macOS lets another app send one, with no private API
 * and nothing switched off. The first time, macOS asks whether "Jester" may control Messages (Automation).
 *
 * The script is fixed: who it's to, what it says and which service are handed to it as arguments (`on run argv`),
 * never written into its text, so nothing a person says or a message holds can change what it does. It's run with
 * execFile and its arguments apart: no shell.
 *
 * "Sent" here means Messages took it: the script ran, and the message appears in Messages' own record as going
 * out (chat-db.js sentSince). Whether it was delivered, or read, is only said when Messages' record says so.
 */

import { execFile } from 'node:child_process';

/** How long the script may take: Messages may be starting. */
const SEND_MS = 30_000;
/** How long Messages' record is watched for the message going out, and how often. */
const SEEN_MS = 6000;
const SEEN_EVERY_MS = 500;

/**
 * The script: to a conversation by its id (chat.guid, which keeps its service and its people, a group's included),
 * or to a handle on an account of a service. Its arguments: mode ('chat' | 'handle'), target, text, service.
 */
export const SEND_SCRIPT = `on run argv
  set theMode to item 1 of argv
  set theTarget to item 2 of argv
  set theText to item 3 of argv
  set theService to item 4 of argv
  tell application "Messages"
    if theMode is "chat" then
      send theText to chat id theTarget
    else
      if theService is "SMS" then
        set theAccount to first account whose service type = SMS
      else if theService is "RCS" then
        set theAccount to first account whose service type = RCS
      else
        set theAccount to first account whose service type = iMessage
      end if
      send theText to participant theTarget of theAccount
    end if
  end tell
  return "sent"
end run`;

/** A harmless question for Messages, to see whether Jester may control it (and, the first time, to be asked). */
export const PROBE_SCRIPT = `tell application "Messages" to get name`;

/** What an osascript failure means, in a word: 'automation' (not allowed), 'no-account', 'no-chat', or 'failed'. */
export function failureOf(stderr = '') {
  const said = String(stderr);
  if (/-1743|not authori[sz]ed to send apple events|not allowed to send keystrokes/i.test(said)) return 'automation';
  if (/-1728|can['’]t get (?:account|participant|buddy)|can['’]t get chat id|invalid index/i.test(said)) return /chat/i.test(said) ? 'no-chat' : 'no-account';
  if (/-1712|timed out/i.test(said)) return 'timeout';
  return 'failed';
}

/** What a failure is said as: plain words for the user (through the model), never the script's own error. */
export function failureWords(kind) {
  switch (kind) {
    case 'automation':
      return 'macOS hasn’t let Jester control Messages. It’s switched on in System Settings › Privacy & Security › Automation, under Jester, then Messages.';
    case 'no-account':
      return 'Messages couldn’t send it from that service: it may not be signed in to iMessage, or this Mac may not be set up to send texts from the iPhone.';
    case 'no-chat':
      return 'Messages couldn’t find that conversation any more.';
    case 'timeout':
      return 'Messages didn’t answer in time.';
    default:
      return 'Messages couldn’t send it.';
  }
}

/** osascript with the script and its arguments apart. */
export function runScript(script, args = [], { timeout = SEND_MS, execFileImpl = execFile } = {}) {
  return new Promise((resolve) => {
    execFileImpl('/usr/bin/osascript', ['-e', script, ...args.map((arg) => String(arg))], { timeout, maxBuffer: 64 * 1024 }, (err, stdout, stderr) => {
      resolve({ ok: !err, stdout: String(stdout || '').trim(), stderr: String(stderr || err?.message || '').trim() });
    });
  });
}

/**
 * @param {object} deps
 * @param {{sentSince:(ms:number, words:string) => object[]}|null} [deps.db]  Messages' record, to see it go out
 * @param {(script:string, args:string[]) => Promise<{ok:boolean, stdout:string, stderr:string}>} [deps.run]
 * @param {() => number} [deps.now]
 * @param {(ms:number) => Promise<void>} [deps.wait]
 * @param {(...parts:any[]) => void} [deps.log]  never told what was sent, or to whom
 */
export function createSender({ db = null, run = runScript, now = Date.now, wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms)), log = () => undefined } = {}) {
  return {
    /**
     * Sends `text` to a conversation (`chat`, its guid) or a handle (`handle`, with `service`).
     * @returns {Promise<{ok:boolean, submitted:boolean, seen:boolean, delivered:boolean, failed?:string, why?:string}>}
     *   submitted: Messages took it; seen: its record shows it going out; delivered: and says it was delivered
     */
    async send({ chat = '', handle = '', service = 'iMessage', text }) {
      const words = String(text ?? '').trim();
      if (!words) return { ok: false, submitted: false, seen: false, delivered: false, failed: 'empty', why: 'There was nothing to send.' };
      if (!chat && !handle) return { ok: false, submitted: false, seen: false, delivered: false, failed: 'no-target', why: 'There was nobody to send it to.' };
      const started = now();
      const done = await run(SEND_SCRIPT, chat ? ['chat', chat, words, ''] : ['handle', handle, words, service || 'iMessage']);
      if (!done.ok) {
        const failed = failureOf(done.stderr);
        log(`messages: Messages didn’t take a text (${failed})`);
        return { ok: false, submitted: false, seen: false, delivered: false, failed, why: failureWords(failed) };
      }
      // Messages took it: its record says whether it's going out, and whether it failed there.
      let seen = null;
      if (db) {
        // By the clock and by count both: a clock that stands still (a test's, or a suspended Mac's) never holds it.
        for (let looks = 0, until = started + SEEN_MS; now() < until && looks < SEEN_MS / SEEN_EVERY_MS; looks++) {
          try {
            seen = db.sentSince(started - 2000, words)[0] || null;
          } catch {
            seen = null;
          }
          if (seen && (seen.error || seen.sent || seen.delivered)) break;
          await wait(SEEN_EVERY_MS);
        }
      }
      if (seen?.error) {
        log('messages: Messages took a text, and then said it couldn’t send it');
        return { ok: false, submitted: true, seen: true, delivered: false, failed: 'not-delivered', why: 'Messages took it, but then said it couldn’t send it.' };
      }
      log(`messages: a text went to Messages${seen ? ', and its record shows it going out' : ''}`);
      return { ok: true, submitted: true, seen: !!seen, delivered: !!seen?.delivered };
    },
    /** Whether Jester may control Messages: by asking it something harmless (which, the first time, makes macOS ask). */
    async probe() {
      const done = await run(PROBE_SCRIPT, [], { timeout: 60_000 });
      if (done.ok) return 'granted';
      return failureOf(done.stderr) === 'automation' ? 'denied' : 'unknown';
    }
  };
}

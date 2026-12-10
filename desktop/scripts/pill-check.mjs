/**
 * The voice pill, drawn for real and measured: is it the size of the words in it at every moment (the user,
 * 2026-12-10: "the pill should adjust to the text in it not just stay one size throughout")? Until then it only ever
 * grew during a task, so one long step left every shorter one after it, and his orb alone, in a pill 500 px wide.
 *
 * The overlay's own page (src/overlay/overlay.html) is loaded in a window nobody sees and given the frames the main
 * process sends it: a task's steps long and short, what's been heard, answers of one line and of four, him speaking
 * over a task, the pointer coming to the × and leaving. After each, the pill is measured against what's in it, and
 * what it told the main process about where it ends (for the × beside it) against where it is.
 *
 *   npm run pill-check                     every scene
 *   npm run pill-check -- task             one scene by name
 *   npm run pill-check -- --shots <dir>    a picture of the pill after each frame, to look at
 *   npm run pill-check -- --width 800      on a narrower display (1100 by default)
 *
 * No screen is read, nothing is clicked and no permission is asked for: it's safe to run anywhere Electron starts.
 */

import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = fileURLToPath(import.meta.url);

if (!process.versions.electron) {
  const { default: electron } = await import('electron');
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  const child = spawn(electron, [here, ...process.argv.slice(2)], { stdio: 'inherit', env });
  child.on('exit', (code) => process.exit(code ?? 1));
} else {
  const { app, BrowserWindow, ipcMain } = await import('electron');
  const { registerScheme, serveFiles } = await import('../src/main/protocol.js');
  const { MSG } = await import('../../jester-extension/src/common/constants.js');

  const args = process.argv.slice(2);
  const flag = (name) => (args.includes(name) ? args[args.indexOf(name) + 1] : '');
  const shots = flag('--shots');
  const WIDTH = Number(flag('--width')) || 1100;
  const HEIGHT = 300;
  const only = args.find((arg, i) => !arg.startsWith('--') && !['--shots', '--width'].includes(args[i - 1])) || '';
  const PRELOAD = path.join(path.dirname(here), '../src/preload/chrome-shim.cjs');
  const SENDER = { id: 'jester-desktop', url: 'jester://ext/src/background/service-worker.js' };
  /** The bead: his orb alone. */
  const BEAD = 34;
  const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

  const TASK = 'Playing Gunna on Spotify';
  const LONG_STEP = 'Click “Add to Queue” in the “Late Night Drives and Early Morning Coffee” playlist';
  const PLAN = 'Plan: Open Spotify → Search for “Late Night Drives” → Open the playlist → Click “Add to Queue” → Go back to Now Playing → Turn the volume up';
  const LONG_ANSWER = 'I couldn’t find “Late Night Drives and Early Morning Coffee” in your Spotify library, so nothing was added to the queue. Say the playlist’s name again and I’ll look for it.';
  const thinking = (step, task = TASK) => ({ voice: { phase: 'thinking', task, step } });

  /**
   * Each scene: frames in order. `voice` is a voice frame, `aim` the pointer coming to the × (true) or leaving, `toast`
   * a toast. `mid`: also measured that many ms in, part of the way through a change of size. `expect(box, seen)` gets
   * the pill as it settled and every pill before it in the scene by name, and returns what's wrong, or nothing.
   */
  const SCENES = {
    // The user's complaint: a task whose steps are long, then short.
    task: [
      { name: 'caption', ...thinking('') },
      { name: 'short step', ...thinking('Open Spotify'), mid: 90, expect: (box, seen, mid) => !(mid.w > seen.caption.w && mid.w < box.w) && `it didn’t glide wider: ${mid.w} px part-way, between ${seen.caption.w} and ${box.w}` },
      { name: 'long step', ...thinking(LONG_STEP), expect: (box) => (box.lines.step !== 2 && `a step too long for one line is on ${box.lines.step}, not two`) || (box.taskShown && 'the task is still beside a step that needed its room') },
      { name: 'short again', ...thinking('Click “Play”'), mid: 90, expect: (box, seen, mid) => (box.w >= seen['long step'].w && `after a long step it stayed ${box.w} px wide for a short one`) || (box.h !== BEAD && `one line, but ${box.h} px tall`) || (!(mid.h > box.h) && 'it didn’t glide shorter') },
      { name: 'plan', ...thinking(PLAN), expect: (box) => box.cut.length && `a plan is cut: ${box.cut}` },
      { name: 'counted step', ...thinking('2 of 6 · Search for “Late Night Drives”'), expect: (box) => (box.lines.step !== 1 && 'a step that fits is on two lines') || (!box.taskShown && 'the task was dropped though both fit') },
      { name: 'caption again', ...thinking(''), expect: (box, seen) => box.w !== seen.caption.w && `the same caption is ${box.w} px wide, and was ${seen.caption.w}` },
      { name: 'orb alone', voice: { phase: 'thinking' }, mid: 90, expect: (box, seen, mid) => (box.w !== BEAD && `his orb alone is in a pill ${box.w} px wide`) || (!(mid.w > BEAD) && 'it didn’t glide down to the bead') },
      { name: 'over', voice: { phase: 'thinking', done: true }, gone: true }
    ],
    // What's been heard: more of it widens the pill, a face shown for it or not.
    heard: [
      { name: 'listening', voice: { active: true, start: true, called: true }, expect: (box) => box.w !== BEAD && `listening with nothing heard, it’s ${box.w} px wide` },
      { name: 'a word', voice: { active: true, transcript: { text: 'play' } }, expect: (box) => box.w <= BEAD && 'a word heard, and no wider' },
      // As the engine sends between its level frames: words alone, with no face shown for them.
      { name: 'more, no face', voice: { transcript: { text: 'play the new album by Gunna' } }, wait: 400, expect: (box, seen) => box.w <= seen['a word'].w && 'more was heard and the pill didn’t follow' },
      { name: 'a sentence', voice: { active: true, transcript: { text: 'play the new album by Gunna on Spotify and turn it up a little bit' } }, expect: (box) => (box.h !== BEAD && `one line, but ${box.h} px tall`) || (box.cut.length && `cut: ${box.cut}`) },
      { name: 'gone', voice: { active: false }, gone: true }
    ],
    // What a command did, or what he says to someone he can't speak to.
    answer: [
      { name: 'short', voice: { phase: 'answer', text: 'Done.' }, expect: (box) => box.h !== BEAD && `one line, but ${box.h} px tall` },
      { name: 'long', voice: { phase: 'answer', text: LONG_ANSWER, ok: false }, mid: 90, expect: (box, seen, mid) => (box.lines.say < 2 && 'a long answer is on one line') || (box.cut.length && `cut: ${box.cut}`) || (box.slack > 3 && `its lines stop ${box.slack} px short of the pill’s sides`) || (!(mid.w > seen.short.w && mid.w < box.w) && 'it didn’t glide wider') },
      { name: 'short after long', voice: { phase: 'answer', text: 'Volume 40%' }, expect: (box, seen) => (box.w >= seen.long.w && `after a long answer it stayed ${box.w} px wide`) || (box.h !== BEAD && `one line, but ${box.h} px tall`) },
      { name: 'no spaces', voice: { phase: 'answer', text: 'Supercalifragilisticexpialidocious_and_a_very_long_file_name_with_no_spaces_in_it_at_all_that_goes_on_and_on.pdf wasn’t found.' }, expect: (box) => box.cut.length && `cut: ${box.cut}` },
      { name: 'gone', voice: { active: false }, gone: true }
    ],
    // Him speaking in the middle of a task: his orb alone, then the step that waited.
    speaking: [
      { name: 'step', ...thinking('Type “hello” in “Message”', 'Texting Trisha hello') },
      { name: 'speaking', voice: { phase: 'speaking', text: 'Sent.' }, expect: (box) => box.w !== BEAD && `speaking, his orb alone is in a pill ${box.w} px wide` },
      { name: 'a step behind it', ...thinking('Press Return', 'Texting Trisha hello'), expect: (box) => box.w !== BEAD && 'a step took the pill from him mid-sentence' },
      { name: 'spoken', voice: { phase: 'speaking', done: true }, expect: (box) => !/Press Return/.test(box.text) && 'the step that waited behind his speech isn’t shown' },
      { name: 'over', voice: { phase: 'thinking', done: true }, gone: true }
    ],
    // The pointer at the pill: no smaller until it's gone, so the × stays under a click on its way to it.
    aimed: [
      { name: 'step', ...thinking('Click “Add to Queue” in “Late Night”') },
      { name: 'pointer comes', aim: true },
      { name: 'short step', ...thinking('Click “Play”'), mid: 90, expect: (box, seen) => (box.w !== seen.step.w && `aimed at, it went from ${seen.step.w} to ${box.w} px`) || (box.told.length && 'the × was moved while it was aimed at') },
      { name: 'longer step', ...thinking(PLAN), mid: 30, expect: (box, seen, mid) => (box.w <= seen.step.w && 'aimed at, it didn’t grow for more words') || (mid.w !== box.w && 'aimed at, it glided instead of growing at once') || (box.cut.length && `cut: ${box.cut}`) },
      { name: 'short again', ...thinking('Click “Play”'), expect: (box, seen) => (box.w !== seen['longer step'].w || box.h !== seen['longer step'].h) && 'aimed at, it got smaller' },
      { name: 'pointer gone', aim: false, mid: 90, expect: (box, seen, mid) => (box.w >= seen.step.w && 'the pointer gone, it stayed wide') || (box.h !== BEAD && 'the pointer gone, it stayed tall') || (!(mid.w > box.w) && 'it didn’t glide back') },
      { name: 'over', voice: { phase: 'thinking', done: true }, gone: true },
      { name: 'the next pill', voice: { active: true, start: true, called: true }, expect: (box) => box.w !== BEAD && 'the next pill kept the last one’s size' }
    ],
    // Coming up, it's its size at once: it never glides into it from the last pill's.
    appearing: [
      { name: 'step', ...thinking('Open Spotify'), mid: 30, expect: (box, seen, mid) => mid.w !== box.w && `coming up it was ${mid.w} px on its way to ${box.w}` },
      { name: 'over', voice: { phase: 'thinking', done: true }, gone: true, wait: 300 },
      { name: 'answer', voice: { phase: 'answer', text: 'Sent to Trisha.' }, mid: 30, expect: (box, seen, mid) => mid.w !== box.w && `coming up it was ${mid.w} px on its way to ${box.w}` },
      { name: 'gone', voice: { active: false }, gone: true, wait: 60 },
      // Back up before it has finished fading out.
      { name: 'bead', voice: { active: true, start: true, called: true }, mid: 30, expect: (box, seen, mid) => (mid.w !== BEAD || box.w !== BEAD) && `the bead came up ${mid.w} px wide` }
    ],
    // A toast while a tall pill is up sits above it, not on it.
    toast: [
      { name: 'tall answer', voice: { phase: 'answer', text: LONG_ANSWER, ok: false } },
      { name: 'toast', toast: { text: 'Volume up', tone: 'info' }, wait: 400, expect: (box) => box.dockBottom > box.y - 8 && `the toast ends ${Math.round(box.dockBottom - box.y)} px into the pill` }
    ]
  };

  registerScheme();
  app.dock?.hide();
  app.on('window-all-closed', () => undefined);

  app.whenReady().then(async () => {
    serveFiles();
    const told = [];
    ipcMain.handle('jester:message', (_event, message) => {
      if (message?.type === 'jester/pill') told.push(message.end);
      return { ok: true };
    });
    ipcMain.handle('jester:storage', () => ({}));
    if (shots) fs.mkdirSync(shots, { recursive: true });
    let passed = 0;
    const failed = [];
    const check = (scene, name, wrong) => {
      if (wrong) failed.push(`${scene} › ${name}: ${wrong}`);
      else passed += 1;
    };

    for (const [scene, frames] of Object.entries(SCENES)) {
      if (only && scene !== only) continue;
      const win = new BrowserWindow({ width: WIDTH, height: HEIGHT, show: false, frame: false, webPreferences: { preload: PRELOAD, contextIsolation: true, sandbox: true, backgroundThrottling: false, offscreen: true } });
      win.webContents.on('console-message', (event) => check(scene, 'the page', `it logged: ${event.message}`));
      await win.loadURL('jester://app/overlay/overlay.html?display=1');
      // Something behind the pill, as an app's window would be.
      await win.webContents.insertCSS('html { background: linear-gradient(120deg, #cfd6df 0%, #8f9aa8 40%, #39424e 100%) !important; }');
      const send = (message) => win.webContents.send('jester:message', message, SENDER);
      send({ type: 'jester/overlay-active', display: 1, showHud: true });
      await pause(300);
      const measure = () =>
        win.webContents.executeJavaScript(`(() => {
          const $ = (id) => document.getElementById(id);
          const round = (n) => Math.round(n * 10) / 10;
          const shown = (el) => getComputedStyle(el).display !== 'none';
          const pill = $('voice');
          const [r, b, orb] = [pill, $('voice-body'), $('voice-orb')].map((el) => el.getBoundingClientRect());
          /** How many lines a block's words are on, and how far short of its sides the longest stops. */
          const laid = (el) => {
            if (!shown(el) || !el.textContent) return { lines: 0, slack: 0 };
            const range = document.createRange();
            range.selectNodeContents(el);
            const box = el.getBoundingClientRect();
            const style = getComputedStyle(el);
            const inside = box.width - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
            const rows = new Map();
            for (const piece of range.getClientRects()) if (piece.width && piece.bottom <= box.bottom + 1) rows.set(Math.round(piece.top), Math.max(piece.right, rows.get(Math.round(piece.top)) ?? 0) );
            const lefts = [...range.getClientRects()].filter((piece) => piece.width).map((piece) => piece.left);
            return { lines: rows.size, slack: round(inside - (Math.max(...rows.values()) - Math.min(...lefts))) };
          };
          const words = { step: laid($('voice-step')), task: laid($('voice-task')), say: laid($('voice-say')), heard: laid($('voice-heard')) };
          return {
            hidden: pill.hidden, cls: pill.className.replace('voice ', ''), text: pill.innerText.replace(/\\s+/g, ' ').trim(),
            x: round(r.x), right: round(r.right), y: round(r.y), w: round(r.width), h: round(r.height), bodyW: round(b.width), bodyH: round(b.height),
            orbIn: !shown(orb === null ? pill : $('voice-orb')) || (orb.left >= r.left - 0.5 && orb.right <= r.right + 0.5 && orb.top >= r.top - 0.5 && orb.bottom <= r.bottom + 0.5),
            lines: { step: words.step.lines, task: words.task.lines, say: words.say.lines, heard: words.heard.lines },
            slack: Math.max(words.say.slack, 0),
            taskShown: words.task.lines > 0,
            // Words that run past the box they're in: cut off, or under an ellipsis.
            cut: [...pill.querySelectorAll('.task, .step, .heard, .say')].filter((el) => shown(el) && (el.scrollWidth > el.clientWidth + 1 || el.scrollHeight > el.clientHeight + 1)).map((el) => el.className).join(' '),
            dockBottom: round(document.querySelector('.dock').getBoundingClientRect().bottom)
          };
        })()`);
      const seen = {};
      for (const frame of frames) {
        told.length = 0;
        if (frame.voice) send({ type: MSG.VOICE, voice: { position: 'bottom-center', ...frame.voice } });
        if ('aim' in frame) send({ type: 'jester/pill-aim', on: frame.aim });
        if (frame.toast) send({ type: 'jester/overlay-toast', ...frame.toast });
        let mid = null;
        if (frame.mid) {
          await pause(frame.mid);
          mid = await measure();
        }
        // Long enough for any change of size to finish.
        await pause(frame.wait ?? 600);
        const box = { ...(await measure()), told: told.slice() };
        seen[frame.name] = box;
        if (shots) fs.writeFileSync(path.join(shots, `${scene}-${frame.name.replace(/[^a-z0-9]+/gi, '-')}.png`), (await win.webContents.capturePage({ x: 0, y: HEIGHT - 190, width: WIDTH, height: 190 })).toPNG());
        const held = box.cls.includes('aimed');
        console.log(`  ${scene} › ${frame.name}`.padEnd(34), box.hidden ? 'down' : `${box.w}×${box.h}${mid && !mid.hidden ? ` (${mid.w}×${mid.h} on the way)` : ''}`.padEnd(30), box.hidden ? '' : `[${box.cls}] ${box.text.slice(0, 60)}`);
        if (frame.gone) {
          check(scene, frame.name, !box.hidden && 'the pill is still up');
          check(scene, frame.name, box.told.at(-1) !== null && 'the × wasn’t told the pill went');
          continue;
        }
        // What holds for every pill that's up and settled.
        check(scene, frame.name, box.hidden && 'the pill isn’t up');
        check(scene, frame.name, !held && (box.w < box.bodyW - 0.5 || box.w > box.bodyW + 2.1) && `it’s ${box.w} px wide, and what’s in it ${box.bodyW}`);
        check(scene, frame.name, !held && Math.abs(box.h - box.bodyH) > 1.1 && `it’s ${box.h} px tall, and what’s in it ${box.bodyH}`);
        check(scene, frame.name, box.w > WIDTH * 0.8 + 0.5 && `it’s ${box.w} px wide on a display of ${WIDTH}`);
        check(scene, frame.name, !box.orbIn && 'his orb is outside the pill');
        check(scene, frame.name, mid && !mid.hidden && !mid.orbIn && 'his orb is outside the pill part-way through its change of size');
        const last = box.told.at(-1);
        check(scene, frame.name, last && (Math.abs(last.width - box.w) > 0.6 || Math.abs(last.height - box.h) > 0.6 || Math.abs(last.x - box.right) > 0.6 || Math.abs(last.y - (box.y + box.h / 2)) > 0.6) && `the × was told ${JSON.stringify(last)}, and the pill ends at ${box.right}, ${box.y + box.h / 2}, ${box.w}×${box.h}`);
        check(scene, frame.name, box.told.length > 1 && `the × was told where to be ${box.told.length} times for one change`);
        if (frame.expect) check(scene, frame.name, frame.expect(box, seen, mid) || '');
      }
      win.destroy();
    }
    console.log(failed.length ? `\n${failed.length} wrong, ${passed} right:\n  ${failed.join('\n  ')}` : `\npill-check: ${passed}/${passed}`);
    app.exit(failed.length ? 1 : 0);
  });
}

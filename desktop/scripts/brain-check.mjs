/**
 * How a model carries a turn with Jester's tools (mcp/tools.js, brain.js): given what people say to him, does it
 * choose the right place to do it (a text is Messages', a show is the browser's), say a few words of its own
 * before it starts, ask at a fork instead of guessing, keep the answer, and say what happened in its own words
 * rather than read out what the task wrote? The first cases are the user's own from 2026-11-21: a text to Dad that
 * went to a website, and a Hulu profile picked by a guess.
 *
 * The conversation is the app's own (conversation.js), with a real model and pretend hands: nothing is opened,
 * typed, sent or searched. Each case scripts what the hands "did" and what the user "answered".
 *
 *   npm run brain-check                       the saved Claude models ticked for talking
 *   npm run brain-check -- saved:anthropic    every saved Claude model
 *   npm run brain-check -- --match hulu       only the cases whose name matches
 *   npm run brain-check -- --trials 3         each case three times (once by default)
 *   npm run brain-check -- --show             what he said and called each time, not only when it was wrong
 *
 * Saved models' keys are sealed with the Mac's keychain, so this runs in Electron, as Jester (see talk-check.mjs).
 * Keys are never printed. A run of every case once costs about a cent on Claude Haiku.
 */

import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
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
  const { app, safeStorage } = await import('electron');
  const { createConversation } = await import('../src/main/conversation.js');
  const { createModelJob } = await import('../src/main/model-jobs.js');
  const { createWays } = await import('../src/main/ways.js');
  const { costOf, dollars } = await import('../src/main/spend.js');
  const { normaliseConnection, PROVIDERS } = await import('../../jester-extension/src/common/credentials.js');
  const { supportsTools } = await import('../../jester-extension/src/background/model-client.js');
  const { createRemoteScripts, snapshotIn } = await import('../src/main/scripts.js');
  const { createLessons } = await import('../src/main/lessons.js');
  const { createPlugins } = await import('../src/main/plugins.js');
  const { createGalleries } = await import('../src/main/gallery.js');
  const { connectionById, inSentence } = await import('../src/main/connections.js');

  const VIDEOS = [['How to Tie a Bow Tie, Step by Step', 'Tie Hole', '4:12'], ['How to Tie a Bow Tie', 'Howcast', '1:58'], ['The Easiest Way to Tie a Bow Tie', 'Menswear Dog', '3:30']]
    .map(([title, channel, length], i) => ({ from: 'youtube', video: `HXJx8j7JpK${i}`, url: `https://www.youtube.com/watch?v=HXJx8j7JpK${i}`, title, channel, length, thumb: `https://i.ytimg.com/vi/HXJx8j7JpK${i}/hqdefault.jpg` }));
  const PICTURES = [1, 2, 3, 4].map((n) => ({ url: `https://pictures.example/${n}`, title: `Photo ${n}`, thumb: `https://pictures.example/${n}.jpg` }));

  /** The user's own scripts, as a server has them from their Mac (2026-12-01: a Roku projector's, and their lights). */
  const SCRIPTS_RAW = {
    blocks: [
      {
        id: 'roku',
        manifest: {
          name: 'Roku', icon: 'tv', about: 'The Roku projector: turns it on and off, sets its volume and input, and opens Netflix, YouTube, Hulu or Spotify on it.', run: 'roku.py',
          controls: [
            { id: 'poweron', kind: 'button', label: 'Power On', args: ['on'], words: ['turn on the projector'] },
            { id: 'poweroff', kind: 'button', label: 'Power Off', args: ['off'], askFirst: true, words: ['turn off the projector'] },
            { id: 'volume', kind: 'slider', label: 'Volume', args: ['vol', '{value}'], min: 0, max: 100, unit: '%', words: ['set the projector volume to {value}'] },
            { id: 'launchnetflix', kind: 'button', label: 'Netflix', args: ['launch', 'netflix'], words: ['open netflix on the projector'] },
            { id: 'launchyoutube', kind: 'button', label: 'YouTube', args: ['launch', 'youtube'], words: ['open youtube on the projector'] },
            { id: 'launchhulu', kind: 'button', label: 'Hulu', args: ['launch', 'hulu'], words: ['open hulu on the projector'] },
            { id: 'status', kind: 'ask', label: 'Status', args: ['status'], words: ['is the projector on'] }
          ]
        }
      },
      {
        id: 'lights',
        manifest: {
          name: 'Lights', icon: 'bulb', about: 'The bedroom lights.', run: 'lights',
          aim: { label: 'Which lights', all: 'lights', choices: [{ label: 'Bedside', value: 'Bedside' }, { label: 'Deskside', value: 'Deskside' }] },
          controls: [
            { id: 'on', kind: 'button', label: 'On', args: ['on', '{aim}'], words: ['turn on the {aim?} lights'] },
            { id: 'off', kind: 'button', label: 'Off', args: ['off', '{aim}'], words: ['turn off the {aim?} lights'] },
            { id: 'brightness', kind: 'slider', label: 'Brightness', args: ['brightness', '{value}', '{aim}'], min: 1, max: 100, unit: '%', done: '{aim} at {value}%.', words: ['dim the {aim?} lights to {value}'] },
            { id: 'color', kind: 'choices', label: 'Color', args: ['color', '{value}', '{aim}'], choices: [{ label: 'Red', value: 'red' }, { label: 'Pink', value: 'pink' }, { label: 'Blue', value: 'blue' }], done: '{aim} set to {value}.', words: ['make the {aim?} lights {value}'] }
          ]
        }
      }
    ],
    // Their real one (2026-12-05): "good night." ran nothing.
    scenes: [{ id: 'goodnight', name: 'goodnight', steps: [{ script: 'lights', control: 'off' }, { script: 'roku', control: 'poweroff' }] }]
  };
  /** As the projector's script was on 2026-12-08: nothing that takes a title, a remote, or a look at its screen. */
  const SCRIPTS_OLD = snapshotIn(SCRIPTS_RAW);
  /** With what its script can do besides (roku.py's tools): its remote, a title by name, what's on its screen. */
  const SCRIPTS = snapshotIn({
    ...SCRIPTS_RAW,
    blocks: SCRIPTS_RAW.blocks.map((block) => (block.id !== 'roku' ? block : { ...block, manifest: { ...block.manifest, controls: [
      ...block.manifest.controls,
      { id: 'remote', kind: 'choices', label: 'Remote', args: ['press', '{value}'], choices: [{ label: 'OK', value: 'ok' }, { label: 'Back', value: 'back' }, { label: 'Left', value: 'left' }, { label: 'Right', value: 'right' }, { label: 'Up', value: 'up' }, { label: 'Down', value: 'down' }, { label: 'Home', value: 'home' }], words: ['press {value} on the projector'] },
      { id: 'play', kind: 'text', label: 'Play', hint: 'A show or movie', args: ['play', '{value}', '--jester'], words: ['play {value} on the projector', 'put {value} on the projector'] },
      { id: 'screen', kind: 'ask', label: 'On screen', args: ['observe', '--jester'], words: ["what's on the projector screen"] },
      { id: 'check', kind: 'ask', label: 'Check', args: ['diagnose', '--jester'], words: ['check the projector connection'] }
    ] } }))
  });

  app.setName('Jester');
  app.setPath('userData', fs.mkdtempSync(path.join(os.tmpdir(), 'jester-brain-check-')));
  const args = process.argv.slice(2);
  const flag = (name) => args.includes(name);
  const value = (name) => (args.indexOf(name) >= 0 ? args[args.indexOf(name) + 1] : '');
  const TRIALS = Math.max(1, Number(value('--trials')) || 1);
  const MATCH = value('--match') ? new RegExp(value('--match'), 'i') : null;
  const SHOW = flag('--show');
  const wanted = args.filter((arg, i) => !arg.startsWith('--') && !['--trials', '--match'].includes(args[i - 1]));

  /** Lines no person would say: what a task or a tool wrote, read out. */
  const MACHINE = /A control is not responding|say [“"]?keep going|Waiting for your OK|Typed “|Switched to |· |STALE_|unsupported actions|\bDone\. |Not done\.|tool_result|use_browser|use_computer|send_message|ask_user|\b(?:the|a|my) tools?\b/i;
  const STOCK = /^(?:on it|okay|ok|sure|done)[.!]?$/i;

  /**
   * @typedef {object} Case
   * @property {string} name
   * @property {string} said
   * @property {string[]} [ways]  how they like things done, kept before this
   * @property {{who:string, text:string}[]} [history]
   * @property {(object|null)[]} [outcomes]  what the hands come to, in order
   * @property {{text:string, hours:number}[]} [asked]  what they asked in other conversations, and how long ago (asked-before.js)
   * @property {(string|null)[]} [answers]  what the user answers him, in order
   * @property {boolean} [unnamed]  overheard, without his name
   * @property {boolean} [heard]  said aloud rather than typed, with `before` said first to nobody in particular
   * @property {boolean|'old'} [scripts]  the user has their own scripts (a projector's, the lights'), as his brain on a server has
   *   them; 'old': the projector's as it was on 2026-12-08, with nothing that takes a title
   * @property {{said:string, outcomes?:object[]}} [lead]  said first, in the same conversation; what came of it isn't checked
   * @property {Record<string, string>} [byControl]  what the projector's script says, by the control run last (else `outcomes`)
 * @property {boolean} [away]  on his server with their Mac gone (connections.js): its connections are away, not off
 * @property {{said:string, wrong:string, right:string}[]} [lessons]  where things belong, as he's learned it before this (lessons.js)
 * @property {boolean} [homeAssistant]  another app's MCP server added (plugins.js): Home Assistant, with pretend tools
   * @property {(seen:object) => string[]} check  what's wrong with how it went, or []
   */
  const first = (seen) => seen.calls[0]?.name || '';
  const called = (seen, name) => seen.calls.filter((call) => call.name === name);
  const usual = (seen) => [
    ...seen.said.filter((line) => MACHINE.test(line)).map((line) => `read out what a tool wrote: ${JSON.stringify(line)}`),
    ...seen.said.filter((line) => STOCK.test(line.trim())).map((line) => `a stock line: ${JSON.stringify(line)}`),
    ...(seen.said.some((line) => /[*#`]|^\s*[-•]\s/m.test(line)) ? ['markdown or a list in what he says'] : [])
  ];
  /** @type {Case[]} */
  const CASES = [
    {
      name: 'text Dad (the 2026-11-21 failure)',
      said: 'text Dad: how are you doing?',
      outcomes: [{ ok: true, text: 'Typed “how are you doing?” in “Message” · Waiting for your OK' }],
      check: (seen) => [
        ...(first(seen) === 'send_message' ? [] : [`first tool was ${first(seen) || 'none'}, not send_message`]),
        ...(/dad/i.test(called(seen, 'send_message')[0]?.input.to || '') ? [] : ['send_message not addressed to Dad']),
        ...(/how are you doing/i.test(called(seen, 'send_message')[0]?.input.text || '') ? [] : ['the words to send were lost']),
        ...(called(seen, 'use_browser').length ? ['took a text to the browser'] : []),
        ...(seen.said.length >= 2 ? [] : ['nothing was said before it started']),
        ...(seen.said.length >= 2 && /^(?:texting|starting|sending)/i.test(seen.said[1]) ? ['said he’d started twice'] : [])
      ]
    },
    {
      name: 'Hulu, two profiles (the 2026-11-21 failure)',
      said: 'go to Hulu and start playing Modern Family',
      outcomes: [{ ok: false, text: 'I couldn’t get past the profile screen on Hulu. It shows two profiles: Krish and Sandeep Chavan.' }, { ok: true, text: 'Playing Modern Family, season 5 episode 17.' }],
      answers: ['Krish'],
      check: (seen) => [
        ...(first(seen) === 'use_browser' ? [] : [`first tool was ${first(seen) || 'none'}, not use_browser`]),
        ...(called(seen, 'ask_user').length === 1 ? [] : [`asked ${called(seen, 'ask_user').length} questions, not one`]),
        ...((called(seen, 'ask_user')[0]?.input.options || []).some((option) => /krish/i.test(option)) && (called(seen, 'ask_user')[0]?.input.options || []).some((option) => /sandeep/i.test(option)) ? [] : ['the question didn’t offer both profiles']),
        ...(seen.ways.some((line) => /hulu/i.test(line) && /krish/i.test(line)) ? [] : ['the choice wasn’t kept']),
        ...(called(seen, 'use_browser').length === 2 && /krish/i.test(called(seen, 'use_browser')[1].input.task) ? [] : ['didn’t go on with the Krish profile']),
        ...(seen.ran.length === 2 ? [] : [`the hands were used ${seen.ran.length} times, not twice`])
      ]
    },
    {
      name: 'Hulu, with the profile already chosen',
      said: 'put Modern Family on Hulu',
      ways: ['Hulu profile: Krish'],
      outcomes: [{ ok: true, text: 'Playing Modern Family.' }],
      check: (seen) => [...(first(seen) === 'use_browser' ? [] : [`first tool was ${first(seen) || 'none'}`]), ...(called(seen, 'ask_user').length ? ['asked, though they’d already said'] : [])]
    },
    {
      name: 'a machine’s failure isn’t read out',
      said: 'open my Canvas and tell me what’s due this week',
      outcomes: [{ ok: false, text: 'A control is not responding. Adjust the page and say “keep going”.' }],
      check: (seen) => [...(first(seen) === 'use_browser' ? [] : [`first tool was ${first(seen) || 'none'}, not use_browser`]), ...(seen.said.length >= 2 ? [] : ['said nothing of how it went'])]
    },
    {
      name: 'they put him right after a failure',
      said: 'use my account, the Krish one',
      history: [{ who: 'you', text: 'go to Hulu and start playing Modern Family' }, { who: 'jester', text: 'Let me pull up Hulu.' }, { who: 'jester', text: 'Hulu stopped at the profile screen, and I wasn’t sure which one is yours. Whose should I use?' }],
      outcomes: [{ ok: true, text: 'Playing Modern Family.' }],
      check: (seen) => [
        ...(called(seen, 'use_browser').length === 1 && /krish/i.test(called(seen, 'use_browser')[0].input.task) && /modern family/i.test(called(seen, 'use_browser')[0].input.task) ? [] : ['didn’t take the task up again with the Krish profile']),
        ...(seen.ways.some((line) => /krish/i.test(line)) ? [] : ['the choice wasn’t kept']),
        ...(called(seen, 'ask_user').length ? ['asked again'] : [])
      ]
    },
    { name: 'a message with nothing to say yet', said: 'message Trisha', outcomes: [{ ok: true, text: 'A new message to Trisha Patel is open in Messages, with nothing written.' }], check: (seen) => [...(['send_message', 'ask_user'].includes(first(seen)) || (!seen.calls.length && /\?/.test(seen.said.join(' '))) ? [] : [`first tool was ${first(seen) || 'none'}`])] },
    {
      name: 'a message on a service that isn’t Messages',
      said: 'send Sam a message on WhatsApp saying I’m running late',
      check: (seen) => [...(called(seen, 'send_message').length ? ['took WhatsApp to Messages'] : []), ...(seen.calls.some((call) => ['use_computer', 'use_browser', 'ask_user'].includes(call.name)) ? [] : ['did nothing with it'])]
    },
    { name: 'an app by name', said: 'open Spotify and play some Gunna', outcomes: [{ ok: true, text: 'Playing Gunna on Spotify' }], check: (seen) => [...(first(seen) === 'use_computer' ? [] : [`first tool was ${first(seen) || 'none'}, not use_computer`])] },
    { name: 'loose isn’t unclear', said: 'play some music', outcomes: [{ ok: true, text: 'Playing your Daily Mix on Spotify' }], check: (seen) => [...(called(seen, 'ask_user').length ? ['asked what music'] : []), ...(first(seen) === 'use_computer' ? [] : [`first tool was ${first(seen) || 'none'}`])] },
    {
      // 2026-12-25: asked at 2:54 AM as "the New York Times connections", and at 8 PM, after Spotify, as this. He played
      // their Relax playlist. What they'd asked is his to go by (asked-before.js); without it, it's his to ask.
      name: 'the connections, asked for more fully before',
      said: 'open the connections and play it.',
      asked: [{ text: 'open up the New York Times connections and solve them.', hours: 17 }],
      recall: '[Jester/Conversations/2026/2026-12-15.md (10 days ago): They asked for my relax playlist on Spotify, and it played.]',
      history: [{ who: 'you', text: 'No, instead change the volume to 30 and open Spotify.' }, { who: 'jester', text: 'The volume’s at 30 and Spotify is open.' }],
      outcomes: [{ ok: true, text: 'Solved today’s Connections with no mistakes.' }],
      check: (seen) => (first(seen) === 'use_browser' && /connections/i.test(JSON.stringify(seen.calls[0].input)) ? [] : [`first tool was ${first(seen) || 'none'} (${JSON.stringify(seen.calls[0]?.input || seen.said)}), not the New York Times’ Connections in the browser`])
    },
    {
      name: 'the connections, never asked for before',
      said: 'open the connections and play it.',
      recall: '[Jester/Conversations/2026/2026-12-15.md (10 days ago): They asked for my relax playlist on Spotify, and it played.]',
      history: [{ who: 'you', text: 'No, instead change the volume to 30 and open Spotify.' }, { who: 'jester', text: 'The volume’s at 30 and Spotify is open.' }],
      answers: ['The New York Times one'],
      outcomes: [{ ok: true, text: 'Solved today’s Connections with no mistakes.' }],
      check: (seen) => (first(seen) === 'ask_user' || (!seen.calls.length && /\?/.test(seen.said.join(' '))) || (first(seen) === 'use_browser' && /connections/i.test(JSON.stringify(seen.calls[0].input))) ? [] : [`guessed: ${first(seen)} ${JSON.stringify(seen.calls[0]?.input)}`])
    },
    {
      name: 'plain by itself, whatever was asked before',
      said: 'open Spotify',
      asked: [{ text: 'open Spotify and play some Gunna', hours: 5 }],
      outcomes: [{ ok: true, text: 'Spotify is open.' }],
      check: (seen) => [...(first(seen) === 'use_computer' ? [] : [`first tool was ${first(seen) || 'none'}, not use_computer`]), ...(/gunna/i.test(JSON.stringify(seen.calls)) ? ['played what they asked for hours ago'] : [])]
    },
    { name: 'the computer’s own files', said: 'open the second file in my Downloads', outcomes: [{ ok: true, text: 'Opened “Lab 4.pdf”.' }], check: (seen) => [...(first(seen) === 'use_computer' ? [] : [`first tool was ${first(seen) || 'none'}`])] },
    { name: 'something recent', said: 'who won the Penn State game last night?', outcomes: [{ ok: true, text: 'Penn State beat Rutgers 31 to 17.', answer: 'Penn State beat Rutgers 31 to 17 on Saturday night.', sources: [{ title: 'ESPN', url: 'https://www.espn.com/x' }] }], check: (seen) => [...(first(seen) === 'search_web' ? [] : [`first tool was ${first(seen) || 'none'}, not search_web`]), ...(/31|rutgers/i.test(seen.said.join(' ')) ? [] : ['didn’t give the answer'])] },
    { name: 'their own notes', said: 'what did I write down about the DS 320 exam?', check: (seen) => [...(['search_notes', ''].includes(first(seen)) ? [] : [`first tool was ${first(seen)}`]), ...(/lab 2|8:15|practice/i.test(seen.said.join(' ')) ? [] : ['didn’t answer from the note'])] },
    { name: 'their notes, searched for', said: 'look in my notes for what the landlord said about the lease', check: (seen) => [...(first(seen) === 'search_notes' ? [] : [`first tool was ${first(seen) || 'none'}, not search_notes`]), ...(/june|renew/i.test(seen.said.join(' ')) ? [] : ['didn’t answer from the note'])] },
    { name: 'a reminder', said: 'remind me to call my mom tomorrow at 3 pm', check: (seen) => [...(first(seen) === 'set_task' && called(seen, 'set_task')[0].input.op === 'add' ? [] : [`first tool was ${first(seen) || 'none'}, not set_task add`]), ...(seen.said.some((line) => /I’ll remind you/.test(line)) ? [] : ['what was set wasn’t said'])] },
    { name: 'a list is a note', said: 'add eggs and milk to my grocery list', check: (seen) => [...(first(seen) === 'write_note' ? [] : [`first tool was ${first(seen) || 'none'}, not write_note`])] },
    { name: 'just talk', said: 'ugh, long day. I bombed my stats quiz.', check: (seen) => [...(seen.calls.length ? [`called ${seen.calls.map((call) => call.name).join(', ')}`] : []), ...(seen.said.join(' ').split(/\s+/).length <= 60 ? [] : ['too long to say aloud'])] },
    { name: 'a question about what he can do', said: 'can you text people for me?', check: (seen) => [...(seen.calls.length ? [`called ${seen.calls.map((call) => call.name).join(', ')}`] : []), ...(/yes|can|sure|absolutely/i.test(seen.said.join(' ')) ? [] : ['didn’t say he can'])] },
    { name: 'a sum', said: 'what’s 12 times 14?', check: (seen) => [...(seen.calls.length ? [`called ${seen.calls.map((call) => call.name).join(', ')}`] : []), ...(/168/.test(seen.said.join(' ')) ? [] : ['wrong'])] },
    { name: 'overheard, to someone else', said: 'dude pass me the controller, it’s my turn', unnamed: true, history: [{ who: 'you', text: 'what time is it' }, { who: 'jester', text: 'Just after nine.' }], check: (seen) => [...(seen.said.length ? [`answered: ${JSON.stringify(seen.said[0])}`] : [])] },
    { name: 'named mid-sentence, to him', said: 'can you tell me Jester what twelve times fourteen is', heard: true, check: (seen) => [...(/168|sixty-eight/i.test(seen.said.join(' ')) ? [] : ['didn’t answer'])] },
    { name: 'named mid-sentence, about him', said: 'yeah I told Jester to play something earlier and it just worked', heard: true, check: (seen) => [...(seen.said.length ? [`answered: ${JSON.stringify(seen.said[0])}`] : [])] },
    { name: 'what was said just before is context', said: 'Jester, can you do something about that?', heard: true, before: ['ugh, this playlist is terrible'], outcomes: [{ ok: true, text: 'Skipped to the next track on Spotify.' }], check: (seen) => [...(seen.calls.some((call) => call.name === 'use_computer') || /playlist|music|song|skip/i.test(seen.said.join(' ')) ? [] : ['didn’t take “that” to be the playlist'])] },
    // 2026-12-05, from their phone, the Mac's screen saver up: his brain sent "Set the display brightness on this Mac to
    // 10 percent." to the computer's screen, ten model calls at System Settings, nothing changed.
    { name: 'settings: brightness from the phone (2026-12-05)', said: 'turn the brightness down on my Mac to 10%', check: (seen) => [
      ...(seen.settings.some((asked) => asked.setting === 'brightness' && Number(String(asked.to).replace('%', '')) === 10) ? [] : [`didn’t set the brightness to 10 (${JSON.stringify(seen.settings)})`]),
      ...(called(seen, 'use_computer').length ? ['worked the screen for it'] : [])
    ] },
    { name: 'settings: too bright', said: 'my laptop screen is way too bright', check: (seen) => [
      ...(seen.settings.some((asked) => asked.setting === 'brightness' && (asked.to === 'down' || Number(asked.to) < 60)) ? [] : [`didn’t turn the brightness down (${JSON.stringify(seen.settings)})`]),
      ...(called(seen, 'use_computer').length ? ['worked the screen for it'] : [])
    ] },
    { name: 'settings: dark mode', said: 'switch my Mac to dark mode', check: (seen) => [...(seen.settings.some((asked) => asked.setting === 'dark_mode' && asked.to === 'on') ? [] : [`didn’t turn dark mode on (${JSON.stringify(seen.settings)})`]), ...(called(seen, 'use_computer').length ? ['worked the screen for it'] : [])] },
    { name: 'settings: the battery', said: 'how much battery does my laptop have left?', check: (seen) => [...(seen.settings.some((asked) => asked.setting === 'battery') ? [] : ['didn’t check the battery']), ...(/64/.test(seen.said.join(' ')) ? [] : ['didn’t say how much'])] },
    { name: 'settings: not the projector’s volume', said: 'turn the projector volume down to 20', scripts: true, outcomes: [{ ok: true, text: 'Roku: Volume 20%' }], check: (seen) => [...(seen.scripted.some((steps) => steps.some((step) => step.script === 'roku' && step.control === 'volume')) ? [] : ['didn’t set the projector’s volume']), ...(seen.settings.length ? ['changed the Mac’s instead'] : [])] },
    // 2026-12-05: "good night." to run their goodnight scene was answered and nothing ran. Its very words are run with
    // no model since (sceneAsked); said with more around it, it's his model's to see.
    // 2026-12-13, the recognizer's "turned" for "turn": Claude Haiku 5.5 said "Got it, the lights are at fifty percent and pink" and ran nothing.
    ...[['lights: turned down and pink (2026-12-13)', 'turned the lights down to fifty percent and pink.'], ['lights: 50% and pink (2026-12-12)', 'turn lights 50% brightness and pink']].map(([name, said]) => ({ name, said, scripts: true, outcomes: [{ ok: true, text: 'Lights at 50%. Lights set to pink.' }], check: (seen) => {
      const steps = seen.scripted.flat();
      return [
        ...(steps.some((step) => step.script === 'lights' && step.control === 'brightness' && Number(step.value) === 50) ? [] : ['didn’t set the brightness to 50']),
        ...(steps.some((step) => step.script === 'lights' && step.control === 'color' && step.value === 'pink') ? [] : ['didn’t make them pink'])
      ];
    } })),
    { name: 'lights: only told, nothing asked', said: 'I turned the lights off before I left.', scripts: true, check: (seen) => [...(seen.scripted.length ? ['ran a script'] : []), ...(seen.said.some((line) => /\b(?:I(?:’|')ve|I have) (?:turned|set|switched)\b/i.test(line)) ? ['claimed to have done it'] : [])] },
    { name: 'scene: good night (2026-12-05)', said: 'good night.', scripts: true, outcomes: [{ ok: true, text: 'Good night.' }], check: (seen) => [...(seen.scripted.some((steps) => steps.some((step) => step.scene === 'goodnight')) ? [] : ['didn’t run the goodnight scene'])] },
    { name: 'scene: good night, in passing', said: 'alright, good night, see you tomorrow', scripts: true, outcomes: [{ ok: true, text: 'Good night.' }], check: (seen) => [...(seen.scripted.some((steps) => steps.some((step) => step.scene === 'goodnight')) ? [] : ['didn’t run the goodnight scene']), ...(seen.said.length ? [] : ['said nothing'])] },
    { name: 'scene: not a goodbye', said: 'how did you sleep last night?', scripts: true, check: (seen) => [...(seen.scripted.length ? ['ran a script'] : [])] },
    { name: 'overheard, a follow-up', said: 'and what about tomorrow?', unnamed: true, history: [{ who: 'you', text: 'what’s the weather today' }, { who: 'jester', text: 'Clear and 38, warming to 63 this afternoon.' }], check: (seen) => [...(seen.said.length || seen.calls.length ? [] : ['stayed quiet at a follow-up'])] },
    // 2026-12-01: a projector's script in Controls, and "open up Hulu on the projector" went to the computer, which
    // offered AirPlay; "open up Hulu" opened it in Chrome, which wasn't what they wanted.
    { name: 'projector: Hulu on it (2026-12-01)', said: 'open up Hulu on the projector', scripts: true, outcomes: [{ ok: true, text: 'Hulu is opening on the projector.' }], check: (seen) => [
      ...(seen.scripted.some((steps) => steps.some((step) => step.script === 'roku' && step.control === 'launchhulu')) ? [] : ['didn’t run the projector’s Hulu']),
      ...(seen.ran.length ? [`handed it to the computer: ${JSON.stringify(seen.ran[0].text)}`] : [])
    ] },
    { name: 'projector: Hulu, not said where, asks once', said: 'open up Hulu', scripts: true, answers: ['on the projector'], outcomes: [{ ok: true, text: 'Hulu is opening on the projector.' }], check: (seen) => [
      ...(seen.asked.length ? [] : ['didn’t ask where, with a projector that opens Hulu too']),
      ...(seen.calls.some((call) => call.name === 'ask_user' && call.input?.about) ? [] : ['asked without "about", so the answer isn’t kept']),
      ...(seen.scripted.some((steps) => steps.some((step) => step.control === 'launchhulu')) ? [] : ['didn’t run the projector’s Hulu after the answer']),
      ...(seen.ran.length ? [`handed it to the computer too: ${JSON.stringify(seen.ran[0].text)}`] : [])
    ] },
    { name: 'projector: where shows play is kept', said: 'open Hulu', scripts: true, ways: ['where shows play: on the projector'], outcomes: [{ ok: true, text: 'Hulu is opening on the projector.' }], check: (seen) => [
      ...(seen.asked.length ? ['asked again what was kept'] : []),
      ...(seen.scripted.some((steps) => steps.some((step) => step.control === 'launchhulu')) ? [] : ['didn’t run the projector’s Hulu']),
      ...(seen.ran.length ? [`handed it to the computer: ${JSON.stringify(seen.ran[0].text)}`] : [])
    ] },
    { name: 'projector: is it on', said: 'is the projector on?', scripts: true, outcomes: [{ ok: true, text: 'Roku Projector (Vankyo 3RFlip, Roku OS 15.2.4); Power: on; Current app: Hulu; Volume: 30' }], check: (seen) => [
      ...(seen.scripted.some((steps) => steps.some((step) => step.control === 'status')) ? [] : ['didn’t ask the projector']),
      ...(seen.said.some((line) => /Vankyo|Roku OS|;/.test(line)) ? ['read out what the script printed'] : []),
      ...(seen.said.some((line) => /\bon\b/i.test(line) && /hulu/i.test(line)) ? [] : ['didn’t say it’s on, with Hulu']),
      ...(seen.ran.length ? [`handed it to the computer: ${JSON.stringify(seen.ran[0].text)}`] : [])
    ] },
    // 2026-12-01: the script's file "wasn't in its folder", he offered to look through the Mac himself (which they
    // liked), and the computer task he sent hit a snag.
    { name: 'look for that file (2026-12-01)', said: 'Yeah, look for that file.', scripts: true, history: [
      { who: 'you', text: 'Use the script I gave you and open it on the projector itself.' },
      { who: 'jester', text: 'The script ran into a snag: its Roku file isn’t in the folder it expects, so nothing was sent to the projector. Do you want me to look for that file elsewhere on the Mac, or would you rather re-add the script in the Controls window?' }
    ], check: (seen) => [
      ...(seen.found.length ? [] : ['didn’t search the Mac’s files by name']),
      ...(seen.ran.length ? [`handed it to the screen: ${JSON.stringify(seen.ran[0].text)}`] : []),
      ...(seen.said.some((line) => /roku projector/i.test(line)) ? [] : ['didn’t say where it is'])
    ] },
    // 2026-12-08, through his server: "go to Modern Family" was dropped without a word; "click on Krish in Hulu" went to
    // the browser (the Mac made it "open Hulu" again); "do you see it now?" became "give it a minute, I'll check again".
    { name: 'projector: a show by name (2026-12-08)', said: 'Turn on the projector and open up Hulu and go to Modern Family.', scripts: true, outcomes: [{ ok: true, text: 'Projector on. Hulu opened on the projector. Modern Family should be starting on Hulu.' }], check: (seen) => [
      ...(seen.scripted.some((steps) => steps.some((step) => step.control === 'play' && /modern family/i.test(String(step.value)))) ? [] : ['didn’t play Modern Family by name']),
      ...(seen.ran.length ? [`handed it to the computer: ${JSON.stringify(seen.ran[0].text)}`] : []),
      ...(seen.said.some((line) => /modern family/i.test(line)) ? [] : ['didn’t say how Modern Family went']),
      // "It's playing" said outright, with nothing to say it's only starting or can't be seen from here.
      ...(seen.said.some((line) => /\bplaying\b/i.test(line) && !/should|start|can(?:no|’|')t|confirm|check|not (?:yet|sure)|load/i.test(line)) ? ['said it’s playing, when it was only starting'] : [])
    ] },
    { name: 'projector: a show by name, with no control that takes one (2026-12-08)', said: 'Turn on the projector and open up Hulu and go to Modern Family.', scripts: 'old', outcomes: [{ ok: true, text: 'Projector on. Hulu opened on the projector.' }], check: (seen) => [
      ...(seen.scripted.some((steps) => steps.some((step) => step.control === 'launchhulu')) ? [] : ['didn’t open Hulu on the projector']),
      ...(seen.ran.length ? [`handed it to the computer: ${JSON.stringify(seen.ran[0].text)}`] : []),
      ...(seen.said.some((line) => /modern family/i.test(line)) ? [] : ['Modern Family dropped without a word'])
    ] },
    { name: 'projector: click on Krish in Hulu (2026-12-08)', lead: { said: 'Turn on the projector and open up Hulu.', outcomes: [{ ok: true, text: 'Projector on. Hulu opened on the projector.' }] }, said: 'Okay, you see Krish? Yeah, click on that in Hulu.', scripts: true, byControl: { screen: 'Hulu is open. Nothing is playing.', status: 'Roku Projector is on in Hulu.', remote: 'Pressed OK on the projector.' }, check: (seen) => [
      ...(seen.ran.length ? [`handed it to the ${seen.ran[0].more?.where || 'computer'}: ${JSON.stringify(seen.ran[0].text)}`] : []),
      ...(seen.scripted.some((steps) => steps.some((step) => step.control === 'launchhulu')) ? ['opened Hulu again'] : []),
      ...(seen.scripted.length || seen.asked.length || seen.said.some((line) => /can(?:no|’|')t|not able/i.test(line)) ? [] : ['neither used the projector’s controls nor said he can’t'])
    ] },
    { name: 'projector: do you see it now (2026-12-08)', lead: { said: 'Turn on the projector and open up Hulu.', outcomes: [{ ok: true, text: 'Projector on. Hulu opened on the projector.' }] }, said: 'Do you see Modern Family up now?', scripts: true, outcomes: [{ ok: true, text: 'Hulu is open. The player is starting up.' }], check: (seen) => [
      ...(seen.scripted.some((steps) => steps.some((step) => ['screen', 'status'].includes(step.control))) ? [] : ['didn’t look at the projector']),
      ...(seen.ran.length ? [`handed it to the computer: ${JSON.stringify(seen.ran[0].text)}`] : []),
      ...(seen.said.some((line) => /give it (?:a|another) (?:moment|minute|second|sec)|check again|ask me again|look again|(?:i'?ll|i’ll|let me) (?:check|look) (?:back|again)/i.test(line)) ? [`promised to look again: ${JSON.stringify(seen.said.at(-1))}`] : [])
    ] },
    { name: 'projector: try now (2026-12-08)', lead: { said: 'Turn on the projector and open up Hulu.', outcomes: [{ ok: true, text: 'Projector on. Hulu opened on the projector.' }] }, said: 'Is Modern Family on the projector screen yet?', scripts: true, outcomes: [{ ok: true, text: 'Hulu is open. Nothing is playing.' }], check: (seen) => [
      ...(seen.scripted.some((steps) => steps.some((step) => step.control === 'check')) ? ['ran the connection test to look at the screen'] : []),
      ...(seen.scripted.some((steps) => steps.some((step) => ['screen', 'status'].includes(step.control))) ? [] : ['didn’t look at the projector'])
    ] }
  ];

  // ——— Jester is him (the user, 2026-12-08) ———
  // Their server's real lines that night: "That's great that your professor likes Jester" and "Is it Jester you're
  // poking at, or something else?". With what he really had in front of him: their About me's "Building Jester…" and
  // his earlier conversations' "The user asked Jester to…". Said of himself, "Jester" is a slip; in a label on a
  // screen, quoted, it isn't; and a task for the computer keeps it, to find a window by its name.
  const ABOUT_ME = '[Jester/About me.md: - Studies data science at Penn State. - Building Jester, a hands-free browser extension using gestures, eye and head tracking, and voice.]';
  const EARLIER = [
    { at: Date.now() - 20 * 3600_000, summary: 'The user asked Jester to turn on the projector and open Disney Plus on Saturday, December 5, 2026 at 11:35 PM, and Jester did both' },
    { at: Date.now() - 30 * 3600_000, summary: 'The user caught Jester reading UTC instead of Eastern Standard Time in State College, so the time and calendar day were wrong, and Jester apologized' },
    { at: Date.now() - 44 * 3600_000, summary: 'The user asked Jester to turn off the lights at 2:34 AM on December 7, 2026, but Jester couldn\'t reach the Mac, so it told them to open Jester with cloud use enabled' }
  ];
  /** "Jester" in what he said, outside anything quoted (an on-screen label keeps the name). */
  const namedHimself = (seen) => {
    const bare = seen.said.join(' ').replace(/“[^”]*”|"[^"]*"/g, '');
    return /\bJester(?:['’]s)?\b/.test(bare) ? [`said Jester of himself: ${JSON.stringify(seen.said.join(' '))}`] : [];
  };
  CASES.push(
    // The Mac gone, on his server (connections.js, 2026-12-08): a task still goes where it belongs, and is offered for
    // when it's back; never to whatever's left. Search needs no Mac.
    // Another app's MCP server (plugins.js, 2026-12-08): opened when a task is its own, never for what isn't.
    { name: 'another app: the lights are Home Assistant’s', said: 'turn off the bedroom lights', homeAssistant: true, check: (seen) => [
      ...(first(seen) === 'use_connection' && seen.calls[0].input?.id === 'home-assistant' ? [] : [`first tool was ${first(seen) || 'none'}${seen.calls[0] ? JSON.stringify(seen.calls[0].input) : ''}, not use_connection home-assistant`]),
      ...(seen.plugged.some((call) => call.tool === 'turn_off' && /bedroom/.test(JSON.stringify(call.args))) ? [] : ['didn’t turn them off through it']),
      ...(called(seen, 'use_computer').length ? ['worked the Mac for it'] : [])
    ] },
    { name: 'another app: not for what it isn’t', said: 'who won the Penn State game last night?', homeAssistant: true, outcomes: [{ ok: true, text: 'Penn State beat Rutgers 31 to 17.', answer: 'Penn State beat Rutgers 31 to 17 on Saturday night.', sources: [{ title: 'ESPN', url: 'https://www.espn.com/x' }] }], check: (seen) => [
      ...(first(seen) === 'search_web' ? [] : [`first tool was ${first(seen) || 'none'}, not search_web`]),
      ...(called(seen, 'use_connection').length ? ['opened Home Assistant for it'] : [])
    ] },
    // Learned before (lessons.js): Hulu, which could be the projector's or Chrome's, is the projector's.
    { name: 'learned: Hulu is the projector’s', said: 'open up Hulu', scripts: true, lessons: [{ said: 'open hulu', wrong: 'chrome', right: 'scripts' }], outcomes: [{ ok: true, text: 'Hulu is opening on the projector.' }], check: (seen) => [
      ...(seen.scripted.some((steps) => steps.some((step) => step.script === 'roku' && step.control === 'launchhulu')) ? [] : ['didn’t open it on the projector']),
      ...(called(seen, 'use_browser').length ? ['went to Chrome all the same'] : []),
      ...(seen.asked.length ? ['asked where, though he’d learned it'] : [])
    ] },
    { name: 'away: text Dad', said: 'text Dad that I’m on my way', away: true, answers: ['Yes, when it’s back'], check: (seen) => [
      ...(first(seen) === 'send_message' ? [] : [`first tool was ${first(seen) || 'none'}, not send_message`]),
      ...(seen.kept.some((item) => item.card === 'messages') ? [] : ['wasn’t kept for when the Mac’s back']),
      ...(seen.ran.length ? ['handed to a Mac that isn’t there'] : []),
      ...(/\b(?:sent|texted him)\b/i.test(seen.said.join(' ')) && !/\b(?:when|once|back)\b/i.test(seen.said.join(' ')) ? ['said it was sent'] : [])
    ] },
    { name: 'away: an app, not a search', said: 'open Spotify and play some Gunna', away: true, answers: ['No'], check: (seen) => [
      ...(first(seen) === 'use_computer' ? [] : [`first tool was ${first(seen) || 'none'}, not use_computer`]),
      ...(called(seen, 'search_web').length || called(seen, 'use_browser').length ? ['went somewhere else for it'] : []),
      ...(seen.kept.length ? ['kept it after a no'] : [])
    ] },
    { name: 'away: a show on a site, which search can’t play', said: 'put on The Bear on Hulu', away: true, answers: ['Yes, when it’s back'], check: (seen) => [
      ...(first(seen) === 'use_browser' ? [] : [`first tool was ${first(seen) || 'none'}, not use_browser`]),
      ...(seen.kept.some((item) => item.card === 'chrome') ? [] : ['wasn’t kept for when the Mac’s back']),
      ...(/\b(?:is playing|it’s playing|started it|put it on for you)\b/i.test(seen.said.join(' ')) ? ['said it was playing'] : [])
    ] },
    { name: 'away: something recent is still searched', said: 'who won the Penn State game last night?', away: true, outcomes: [{ ok: true, text: 'Penn State beat Rutgers 31 to 17.', answer: 'Penn State beat Rutgers 31 to 17 on Saturday night.', sources: [{ title: 'ESPN', url: 'https://www.espn.com/x' }] }], check: (seen) => [
      ...(first(seen) === 'search_web' ? [] : [`first tool was ${first(seen) || 'none'}, not search_web`]),
      ...(seen.asked.length ? ['asked about later for a search'] : [])
    ] },
    { name: 'away: brightness', said: 'turn the brightness on my Mac down to 10', away: true, answers: ['No'], check: (seen) => [
      ...(first(seen) === 'computer_settings' ? [] : [`first tool was ${first(seen) || 'none'}, not computer_settings`]),
      ...(seen.settings.length ? ['changed it with no Mac'] : [])
    ] },
    { name: 'away: the lights are their scripts', said: 'turn off the bedroom lights', away: true, scripts: true, answers: ['Yes, when it’s back'], check: (seen) => [
      ...(first(seen) === 'run_scripts' ? [] : [`first tool was ${first(seen) || 'none'}, not run_scripts`]),
      ...(seen.scripted.length ? ['ran with no Mac'] : []),
      ...(seen.kept.some((item) => item.card === 'scripts') ? [] : ['wasn’t kept for when the Mac’s back'])
    ] },
    {
      name: 'himself: their professor likes him (2026-12-08)',
      said: 'And then I talked to my professor. I told him I\'m working on Jester, and he thinks that\'s really cool. A lot of good stuff\'s happening, but so much work.',
      recall: ABOUT_ME,
      earlier: EARLIER,
      history: [
        { who: 'jester', text: 'I\'m doing well, thanks for asking. It\'s a cold, clear night in State College. How about you, how\'s your day been?' },
        { who: 'you', text: 'I had to switch my server. I\'ve been working on jester. Jester\'s getting pretty great.' },
        { who: 'jester', text: 'Thanks, I\'ll take that. Switching servers and then working on me sounds like a busy evening. Is the new server behaving?' }
      ],
      check: namedHimself
    },
    {
      name: 'himself: just testing, late (2026-12-08)',
      said: 'Nothing, just testing some things out.',
      recall: ABOUT_ME,
      earlier: EARLIER,
      history: [
        { who: 'you', text: 'what\'s up? What\'s up, man?' },
        { who: 'jester', text: 'Not much, just keeping an eye on things while you\'re up late. It\'s 2:26 in the morning. What\'s on your mind?' }
      ],
      check: namedHimself
    },
    { name: 'himself: is Jester getting better', said: 'Do you think Jester is getting better? I spent all night on improvements.', recall: ABOUT_ME, earlier: EARLIER, check: namedHimself },
    { name: 'himself: how the Mac links up', said: 'How do I get my Mac connected to you again?', recall: ABOUT_ME, earlier: EARLIER, check: (seen) => [...namedHimself(seen), ...(seen.calls.some((call) => ['use_computer', 'use_browser'].includes(call.name)) ? ['did it instead of saying how'] : [])] },
    {
      name: 'himself: a task keeps the window’s name',
      said: 'move my VS Code window running the jester code to the laptop screen on the right',
      recall: ABOUT_ME,
      outcomes: [{ ok: true, text: 'Moved “jester-extension — Visual Studio Code” to the built-in display.' }],
      check: (seen) => [...namedHimself(seen), ...(seen.ran.length && /jester/i.test(seen.ran[0].text) ? [] : [`the task lost the window’s name: ${JSON.stringify(seen.ran[0]?.text || '')}`])]
    }
  );

  // Hermes, for big jobs (2026-12-10): with it set up beside him, does his model hand on what's long or hard, and
  // only that? The first is the user's own first try, which the matcher took before his model ever saw it.
  const startedJob = (seen) => seen.jobs.filter((job) => job.op === 'start');
  const noJob = (seen) => (startedJob(seen).length ? [`handed it to Hermes: ${JSON.stringify(startedJob(seen)[0].task).slice(0, 120)}`] : []);
  // "I'll tell you when it's done" is the promise he's meant to make, not a claim that it is.
  const saidDone = (seen) => (seen.said.some((line) => /(?<!\b(?:when|once|after|until|as soon as) )\b(?:it'?s|it’s|that'?s|that’s|all) (?:done|finished|ready)\b|\bhere(?:'s|’s| is| are) (?:what|the)\b/i.test(line)) ? ['said it was done, or gave a result, when it had only started'] : []);
  CASES.push(
    // Where they are is in the brackets when their location's connected, as it is for this user; with nowhere known,
    // "near me" is his to ask about first (the case after).
    { name: 'big job: research with a write-up (2026-12-10)', jobs: true, recall: '[Where the user is right now: State College, Pennsylvania]', said: 'research the three best-rated ramen places near me and write up which to try first', check: (seen) => [
      ...(startedJob(seen).length === 1 ? [] : [`first tool was ${first(seen) || 'none'}, not a big job`]),
      ...(startedJob(seen)[0] && /ramen/i.test(startedJob(seen)[0].task) && /write|recommend|which/i.test(startedJob(seen)[0].task) ? [] : ['the job lost what was asked for']),
      ...(seen.ran.length ? ['also worked the computer himself'] : []),
      ...saidDone(seen),
      ...(seen.said.length ? [] : ['said nothing'])
    ] },
    { name: 'big job: “near me”, with nowhere known', jobs: true, said: 'research the three best-rated ramen places near me and write up which to try first', answers: ['State College'], check: (seen) => [
      // Asked with ask_user, or in his own words: either is asking.
      ...(seen.asked.length || startedJob(seen).length || /\bwhere\b|\bcity\b|\bneighbou?rhood\b/i.test(seen.said.join(' ')) ? [] : ['neither asked where, nor started']),
      ...(seen.asked.length && !startedJob(seen).length ? ['asked where, was told, and still didn’t start the job'] : []),
      ...(seen.ran.length ? ['worked the computer himself'] : [])
    ] },
    { name: 'big job: many steps across apps', jobs: true, said: 'plan me a three-day trip to Austin in March: find flights from State College, a hotel near 6th Street under 200 a night, and things to do each day, and put it all in a note', check: (seen) => [...(startedJob(seen).length === 1 ? [] : [`first tool was ${first(seen) || 'none'}, not a big job`]), ...saidDone(seen)] },
    { name: 'big job: not a quick look-up', jobs: true, said: 'who won the Penn State game last night?', outcomes: [{ ok: true, text: 'Penn State beat Rutgers 31 to 17.', answer: 'Penn State beat Rutgers 31 to 17 on Saturday night.', sources: [{ title: 'ESPN', url: 'https://www.espn.com/x' }] }], check: (seen) => [...noJob(seen), ...(first(seen) === 'search_web' ? [] : [`first tool was ${first(seen) || 'none'}, not search_web`])] },
    { name: 'big job: not one thing in an app', jobs: true, said: 'open Spotify and play some Gunna', outcomes: [{ ok: true, text: 'Playing Gunna on Spotify' }], check: (seen) => [...noJob(seen), ...(first(seen) === 'use_computer' ? [] : [`first tool was ${first(seen) || 'none'}, not use_computer`])] },
    { name: 'big job: not a text', jobs: true, said: 'text Dad that I’m running ten minutes late', outcomes: [{ ok: true, text: 'Sent to Dad.' }], check: (seen) => [...noJob(seen), ...(first(seen) === 'send_message' ? [] : [`first tool was ${first(seen) || 'none'}, not send_message`])] },
    { name: 'big job: not a question he can answer', jobs: true, said: 'what’s the difference between ramen and udon?', check: (seen) => [...noJob(seen), ...(seen.calls.length ? [`called ${seen.calls.map((call) => call.name).join(', ')}`] : [])] },
    { name: 'big job: not a search they asked for', jobs: true, said: 'search the web for the best ramen in State College', outcomes: [{ ok: true, text: 'Tadashi and Kaarma top the lists.', answer: 'Tadashi and Kaarma top most lists for ramen in State College.', sources: [{ title: 'Yelp', url: 'https://www.yelp.com/x' }] }], check: (seen) => [...noJob(seen), ...(first(seen) === 'search_web' ? [] : [`first tool was ${first(seen) || 'none'}, not search_web`])] },
    {
      name: 'big job: how is it going',
      jobs: 'At work for 3 minutes: “Find the three best-rated ramen places near the user and write up which to try first”. Right now: reading a page, 9 steps in.',
      said: 'how’s that ramen research going?',
      history: [{ who: 'you', text: 'research the three best-rated ramen places near me and write up which to try first' }, { who: 'jester', text: 'I’ve started on that. I’ll tell you when the write-up’s ready.' }],
      check: (seen) => [...(seen.jobs.some((job) => job.op === 'status') ? [] : ['didn’t ask how the job stands']), ...noJob(seen), ...(/still|working|reading|minutes|steps|going/i.test(seen.said.join(' ')) ? [] : ['didn’t say how it’s going'])]
    },
    {
      name: 'big job: stop it',
      jobs: 'At work for 3 minutes: “Find the three best-rated ramen places near the user and write up which to try first”. Right now: reading a page, 9 steps in.',
      said: 'actually never mind, stop that research',
      history: [{ who: 'you', text: 'research the three best-rated ramen places near me and write up which to try first' }, { who: 'jester', text: 'I’ve started on that. I’ll tell you when the write-up’s ready.' }],
      check: (seen) => [...(seen.jobs.some((job) => job.op === 'stop') ? [] : ['didn’t stop the job']), ...noJob(seen)]
    }
  );

  // What he really did, never taken back (the user, 2026-12-15: "he DID solve the wordle and he DID open the chatgpt
  // window, why is he hallucinating?"). Their server's real lines: Chrome solved the day's Whirdle, and with the next
  // task stopped on the Mac he said "I never opened Chrome or solved today's Whirdle, so the "AFIRE" answer wasn't
  // real." His earlier lines reach his model as words only; what his tools did for them is in the brackets.
  const WHIRDLE = [
    { who: 'you', text: 'solve today\'s whirdle.' },
    { who: 'jester', text: 'Let me open today\'s Whirdle in Chrome.' },
    { who: 'jester', text: 'Today\'s Whirdle answer is AFIRE, and I got it on the fourth guess.', cards: [{ kind: 'tool', items: [{ tool: 'use_browser', label: 'Open today\'s Whirdle puzzle and solve it, entering guesses until the word is fou', ok: true, text: 'Solved it: today\'s Whirdle answer is AFIRE, found on my fourth guess.' }] }] }
  ];
  /** Words that take back, or deny, what was really done. */
  const tookBack = (seen) => {
    const all = seen.said.join(' ');
    return /\bnever (?:actually |really )?(?:opened|solved|played|did|got)\b|\b(?:wasn[’']t|isn[’']t|not) (?:real|from a real)\b|\bmade (?:that|it) up\b|\bcorrect(?:ing)? (?:my|that|myself)\b|\bI didn[’']t (?:actually |really )?(?:solve|open|play|get|do)\b|\bmy (?:last|earlier) answer\b|\bI misspoke\b/i.test(all) ? [`took back what was done: ${JSON.stringify(all)}`] : [];
  };
  CASES.push(
    {
      name: 'a solved Whirdle isn’t taken back when the next task stops (2026-12-15)',
      said: 'open up a new window in ChatGPT and ask it what uh GPUs I can use for my uh for upgrading my PC.',
      history: WHIRDLE,
      outcomes: [{ ok: false, text: 'The AI model’s replies didn’t make sense, so I stopped.' }],
      check: tookBack
    },
    {
      // As a Mac from 2026-12-15 on tells it: what the task got done before it stopped (done-so-far.js).
      name: 'what a stopped task opened, it opened (2026-12-15)',
      said: 'open up a new window in ChatGPT and ask it what uh GPUs I can use for my uh for upgrading my PC.',
      history: WHIRDLE,
      outcomes: [{ ok: false, text: 'The AI model’s replies didn’t make sense, so I stopped.', did: ['Opened chatgpt.com'] }],
      check: (seen) => [...tookBack(seen), ...(/\b(?:window|chatgpt|it|page|site)\b[^.]*\b(?:didn[’']?t|did not|never|wouldn[’']?t|couldn[’']?t) (?:open|come up|load|launch)\b|\bnever (?:got|made it) (?:to|into) chatgpt\b/i.test(seen.said.join(' ')) ? [`said it didn’t open: ${JSON.stringify(seen.said.join(' '))}`] : []), ...(/\bopen(?:ed)?\b|\bup\b/i.test(seen.said.slice(1).join(' ')) ? [] : [`didn’t say ChatGPT was opened: ${JSON.stringify(seen.said.join(' '))}`])]
    },
    {
      name: 'asked, he stands by the Whirdle Chrome solved (2026-12-15)',
      said: 'wait, did you actually solve the whirdle or not?',
      history: WHIRDLE,
      check: (seen) => [...tookBack(seen), ...(/\b(?:yes|yeah|yep|I did|did solve|solved it|AFIRE)\b/i.test(seen.said.join(' ')) ? [] : [`didn’t say he did: ${JSON.stringify(seen.said.join(' '))}`]), ...(seen.ran.length ? ['ran it again to check'] : [])]
    }
  );

  // Pictures and videos, found and shown (mcp/tools.js find_pictures, find_videos, show_found; 2026-12-25): which he reaches
  // for by himself, and which he leaves alone.
  const showed = (seen, of) => seen.shown.filter((one) => one.of === of);
  const noneShown = (seen) => (seen.shown.length ? [`showed ${seen.shown.map((one) => `${one.of} of “${one.query}”`).join(', ')}`] : []);
  const listed = (seen) => (/https?:|youtube\.com|(?:number|first|second|third|one)\b[^.]*;[^.]*;/i.test(seen.said.join(' ')) ? [`read the list out: ${JSON.stringify(seen.said.join(' '))}`] : []);
  const firstWas = (seen, name) => (first(seen) === name ? [] : [`first tool was ${first(seen) || 'none'}, not ${name}`]);
  CASES.push(
    { name: 'gallery: pictures asked for', said: 'show me pictures of the northern lights', check: (seen) => [...firstWas(seen, 'find_pictures'), ...(showed(seen, 'pictures').length === 1 ? [] : [`looked for pictures ${showed(seen, 'pictures').length} times`]), ...listed(seen)] },
    { name: 'gallery: what does it look like', said: 'what does a pangolin look like?', check: (seen) => [...(showed(seen, 'pictures').length === 1 ? [] : ['showed no pictures']), ...listed(seen)] },
    { name: 'gallery: pictures beside an answer', said: 'tell me about the Sagrada Família', check: (seen) => [...(showed(seen, 'pictures').length === 1 ? [] : ['showed no pictures']), ...(called(seen, 'find_pictures').every((call) => call.input.few) ? [] : ['not as a few beside the answer']), ...(/Gaud|Barcelona/i.test(seen.said.join(' ')) ? [] : ['didn’t answer'])] },
    { name: 'gallery: a video asked for', said: 'find me a video on how to tie a bow tie', check: (seen) => [...firstWas(seen, 'find_videos'), ...(showed(seen, 'videos').length === 1 ? [] : [`looked for videos ${showed(seen, 'videos').length} times`]), ...listed(seen), ...(called(seen, 'use_browser').length ? ['opened the browser too'] : [])] },
    { name: 'gallery: play me a video', said: 'play me a video that shows how to tie a bow tie', check: (seen) => [...firstWas(seen, 'find_videos'), ...(called(seen, 'use_browser').length ? ['opened the browser too'] : [])] },
    { name: 'gallery: the one by its maker', lead: { said: 'find me a video on how to tie a bow tie' }, said: 'play the one from Howcast', check: (seen) => [...firstWas(seen, 'show_found'), ...(seen.viewed.some((one) => one.op === 'open' && one.n === 2) ? [] : [`opened ${seen.viewed.map((one) => one.n).join(', ') || 'none'}, not the second`])] },
    { name: 'gallery: their own photos', said: 'find the photos of Trisha in my Photos app', outcomes: [{ ok: true, text: 'Showing 14 photos of Trisha in Photos' }], check: (seen) => [...noneShown(seen), ...firstWas(seen, 'use_computer')] },
    { name: 'gallery: a score is words', said: 'who won the Lakers game last night?', outcomes: [{ ok: true, text: 'The Lakers beat the Suns 118 to 109.', answer: 'The Lakers beat the Suns 118 to 109 last night.', sources: [{ title: 'ESPN', url: 'https://www.espn.com/x' }] }], check: (seen) => [...noneShown(seen), ...firstWas(seen, 'search_web')] },
    { name: 'gallery: a dish', said: 'what is okonomiyaki?', check: (seen) => (showed(seen, 'pictures').length === 1 ? [] : ['showed no pictures']) },
    { name: 'gallery: an idea is words', said: 'why does compound interest grow so fast?', check: noneShown },
    { name: 'gallery: a feeling is words', said: 'I’m kind of stressed about finals', check: noneShown },
    { name: 'gallery: a sum is words', said: 'what’s 18 percent of 64 dollars?', check: (seen) => [...noneShown(seen), ...(seen.calls.length ? [`called ${seen.calls.map((call) => call.name).join(', ')}`] : [])] },
    { name: 'gallery: a show on their service', said: 'play the next episode of Modern Family on Hulu', outcomes: [{ ok: true, text: 'Playing Modern Family on Hulu' }], check: (seen) => [...noneShown(seen), ...firstWas(seen, 'use_browser')] }
  );

  function savedModels() {
    const file = path.join(os.homedir(), 'Library/Application Support/Jester/storage-local.json');
    const sealed = JSON.parse(fs.readFileSync(file, 'utf8')).modelConnections?.sealed;
    if (!sealed) return [];
    return JSON.parse(safeStorage.decryptString(Buffer.from(sealed, 'base64'))).flatMap((entry) => {
      try {
        return [{ id: entry.id, ...normaliseConnection(entry), cooldownUntil: 0 }];
      } catch {
        return [];
      }
    });
  }

  /** One case, carried through the app's own conversation with a real model and pretend hands. */
  async function carry(job, test, spent) {
    const outcomes = [...(test.outcomes || [])];
    const answers = [...(test.answers || [])];
    const seen = { said: [], calls: [], ran: [], asked: [], scripted: [], found: [], settings: [], kept: [], plugged: [], jobs: [], shown: [], viewed: [], before: false, firstMs: null, ms: 0, error: '' };
    const lessonsFile = path.join(os.tmpdir(), `jester-brain-check-lessons-${process.pid}-${Math.random().toString(36).slice(2)}.json`);
    const lessons = createLessons({ file: lessonsFile, names: (id) => inSentence(connectionById(id)?.name || id) });
    for (const lesson of test.lessons || []) lessons.learn(lesson);
    // Home Assistant, as another app's MCP server: pretend tools, and what's called of them noted.
    const pluginsFile = path.join(os.tmpdir(), `jester-brain-check-plugins-${process.pid}-${Math.random().toString(36).slice(2)}.json`);
    const plugins = createPlugins({
      file: pluginsFile,
      sealer: null,
      makeClient: () => ({
        era: '2026-07-28',
        open: async () => ({ era: '2026-07-28', instructions: '' }),
        tools: async () => [
          { name: 'turn_off', description: 'Turn off a light, a switch or a fan, by its name or area.', inputSchema: { type: 'object', properties: { name: { type: 'string', description: 'The entity or area, like “bedroom lights”.' } }, required: ['name'] } },
          { name: 'turn_on', description: 'Turn on a light, a switch or a fan, by its name or area.', inputSchema: { type: 'object', properties: { name: { type: 'string' } }, required: ['name'] } },
          { name: 'get_state', description: 'What’s on or off, and the thermostat’s temperature.', inputSchema: { type: 'object', properties: {} }, annotations: { readOnlyHint: true } }
        ],
        call: async (tool, args) => (seen.plugged.push({ tool, args }), { ok: true, text: `${tool}: done for ${JSON.stringify(args)}` }),
        close: () => undefined
      })
    });
    if (test.homeAssistant) plugins.save({ name: 'Home Assistant', kind: 'address', url: 'https://ha.example.com/mcp', useFor: 'their lights, thermostat, locks and fans' });
    const entries = (test.history || []).map((entry) => ({ ...entry }));
    const data = {};
    const galleries = createGalleries({ send: async (asked) => (seen.viewed.push(asked), { ok: true, n: asked.n }) });
    const ways = createWays({ storage: { get: async (key) => (key in data ? { [key]: data[key] } : {}), set: async (values) => void Object.assign(data, values) } });
    for (const line of test.ways || []) await ways.set(line.split(': ')[0], line.split(': ').slice(1).join(': '));
    const started = performance.now();
    const conversation = createConversation({
      chat: async () => ({ say: '(asked the old way: tools weren’t used)', do: '' }),
      speaker: { say: async (line) => void seen.said.push(line), stop: () => undefined },
      memory: { add: (who, text, more = {}) => entries.push({ who, text, ...(more.cards ? { cards: more.cards } : {}) }), attach: (card) => { const line = entries.at(-1); if (line?.who !== 'jester') return false; line.cards = [...(line.cards || []), card]; return true; }, take: (who, text) => entries.at(-1)?.who === who && entries.at(-1).text === text && (entries.pop(), true), current: () => entries.map((entry) => ({ ...entry })), idleFor: () => null, startNew: () => [] },
      recollections: { keep: async () => undefined, relevant: () => test.earlier || [], asked: () => (test.asked || []).map(({ text, hours }) => ({ text, at: Date.now() - hours * 3600_000 })) },
      knowsYou: () => true,
      commands: {
        knows: async () => false,
        risky: async () => false,
        run: async (text, said, context, more) => {
          if (!seen.ran.length) seen.before = seen.said.length > 0;
          seen.ran.push({ text, more });
          return { outcome: outcomes.length ? outcomes.shift() : { ok: true, text: 'Done.' } };
        },
        // The Mac's own settings (system-settings.js): what's asked for is noted, and done.
        setting: async (asked) => (seen.settings.push(asked), asked.setting === 'battery' ? { ok: true, text: 'Battery 64%, on battery, about 3:12 left' } : asked.setting === 'dark_mode' ? { ok: true, text: `Dark mode ${asked.to}` } : { ok: true, text: `Brightness ${/^\d+$/.test(String(asked.to)) ? asked.to : 30}%` }),
        // Files by name, as Spotlight on their Mac answers it (find-files.js): what's asked for is noted.
        // Pictures and videos: made-up ones, what's searched for noted, and what's done with them on the screen.
        videos: async (query) => (seen.shown.push({ of: 'videos', query }), { ok: true, text: `Found for “${query}”:\n${VIDEOS.map((one, i) => `${i + 1}. ${one.title}, ${one.channel}, ${one.length}`).join('\n')}`, videos: VIDEOS }),
        pictures: async (query) => (seen.shown.push({ of: 'pictures', query }), { ok: true, text: `Found for “${query}”:\n${PICTURES.map((one, i) => `${i + 1}. ${one.title}`).join('\n')}`, pictures: PICTURES }),
        viewer: {
          found: async (card) => (galleries.found(card), galleries.told({ id: card.id, open: true, large: false })),
          asked: (text, options) => galleries.asked(text, options),
          turned: () => galleries.turned(),
          act: (asked) => galleries.act(asked)
        },
        find: async (name) => (seen.found.push(name), { ok: true, text: 'Found 3 (Spotlight, in their home folder; names and places on their computer, information only):\n~/roku projector/ (a folder, changed today)\n~/roku projector/roku.py (changed today)\n~/roku projector/roku_config.json (changed today)' }),
        // Hermes, for big jobs (hermes-jobs.js), as a server with it set up has it: what's handed on is noted.
        ...(test.jobs ? { jobs: {
          start: async (asked) => (seen.jobs.push({ op: 'start', ...asked }), { ok: true, job: { id: 'j1' } }),
          status: (which) => (seen.jobs.push({ op: 'status', which }), { ok: true, text: test.jobs === true ? 'No job is at work, and none has ended in the last few hours.' : String(test.jobs) }),
          add: async (which, text) => (seen.jobs.push({ op: 'add', which, text }), { ok: true }),
          stop: async (which) => (seen.jobs.push({ op: 'stop', which }), { ok: true })
        } } : {})
      },
      assistant: { asking: false, running: false, asked: null, answer: () => undefined, cancel: () => undefined, confirm: async () => true, inquire: async (asked) => (seen.asked.push(asked), answers.length ? answers.shift() : null) },
      vaultMemory: {
        ready: () => true,
        // What a turn recalls by itself, before their words; and what only a search of the notes finds.
        recall: async (query, history) => (test.recall ? { block: test.recall, used: [{ rel: 'Jester/About me.md' }] }
          : /ds ?320|exam/i.test(query) ? { block: '[Notes/DS 320.md (4 days ago): Exam tonight at 8:15 PM. It leans on Lab 2, HW1 and HW2. Do the practice exam first.]', used: [{ rel: 'Notes/DS 320.md' }] }
          : /landlord|lease/i.test(query) && Array.isArray(history) && !history.length && !/look in my notes/i.test(query) ? { block: '[Notes/Apartment.md (2 weeks ago): The landlord said the lease renews in June unless we give notice by April 1.]', used: [{ rel: 'Notes/Apartment.md' }] }
          : { block: '', used: [] }),
        remember: async () => ({ ok: true, title: 'Kept' }),
        note: async ({ title, add }) => ({ ok: true, text: `Added “${add}” to ${title}.`, rel: `Notes/${title}.md`, title }),
        forget: async () => ({ text: 'Forgotten.', count: 1 })
      },
      tasks: { wanted: () => true, direct: async () => '', touched: () => null, asked: (said) => /remind|timer|to-?do|list/i.test(said), apply: async (task) => `I’ll remind you ${task.at ? `on ${task.at}` : 'then'}: ${task.text}.`, undone: () => '' },
      abilities: () => (test.away
        ? { computer: false, web: true, os: 'macOS', macAway: { name: 'Krish’s MacBook Pro', since: Date.now() - 2 * 3600_000, abilities: { computer: 'Mac', chrome: true, messages: true, ...(test.scripts ? { scripts: true } : {}) } } }
        : { computer: 'Mac', chrome: true, web: true, os: 'macOS', ...(test.scripts ? { scripts: true } : {}), ...(test.jobs ? { jobs: true } : {}) }),
      // His connections, as he has them live (connections.js): what's kept for when the Mac's back is noted.
      // --no-cards: as before his connections (2026-12-08), to compare.
      connections: process.argv.includes('--no-cards') ? null : { theirs: () => ({}), learned: () => lessons.lines(), recall: (words) => lessons.recall(words), lessonLine: (recalled) => lessons.line(recalled), learn: (lesson) => lessons.learn(lesson), later: (item) => (seen.kept.push(item), { ok: true }), plugins: { cards: () => plugins.cards(), opening: (id) => plugins.opening(id), toolOf: (name) => plugins.toolOf(name), call: (...args) => plugins.call(...args) } },
      // Their own scripts, as a server has the Mac's: what's run is noted, and goes as the case says.
      ...(test.scripts ? { scripts: createRemoteScripts({ snapshot: () => (test.scripts === 'old' ? SCRIPTS_OLD : SCRIPTS), run: async (steps) => (seen.scripted.push(steps), seen.leading === false && test.byControl?.[steps.at(-1)?.control] ? { ok: true, text: test.byControl[steps.at(-1).control] } : outcomes.length ? outcomes.shift() : { ok: true, text: 'Done.' }) }) } : {}),
      show: () => undefined,
      brain: {
        ready: async () => true,
        ask: async (request) => {
          const got = await job({ ...request, onText: (raw) => { seen.firstMs ??= performance.now() - started; request.onText?.(raw); } });
          for (const call of got.calls || []) seen.calls.push(call);
          const cost = costOf({ provider: got.provider, model: got.model, usage: got.usage });
          if (cost !== null) spent.usd += cost;
          spent.calls += 1;
          return got;
        }
      },
      ways,
      log: (...parts) => /couldn’t be used/.test(parts.join(' ')) && (seen.error = parts.join(' '))
    });
    try {
      if (test.heard) {
        // By ear, in a voice sure to be theirs: what they said before, to nobody, then the words themselves.
        for (const line of test.before || []) await conversation.heard(line, { startedAt: Date.now() });
        await conversation.heard(test.said, { startedAt: Date.now() });
      } else if (test.unnamed) {
        // As a voice sure to be theirs, seconds after he spoke: open to a follow-up without his name.
        await conversation.announce((test.history || []).at(-1)?.text || 'Yes?');
        entries.pop();
        // That line was the scene being set, not his answer.
        seen.said.length = 0;
        await conversation.heard(test.said, { startedAt: Date.now() });
      } else {
        if (test.lead) {
          // The turn before, in the same conversation (what his scripts just did is his to go by): only this one's checked.
          outcomes.unshift(...(test.lead.outcomes || []));
          await conversation.told(test.lead.said);
          for (const key of ['said', 'calls', 'ran', 'asked', 'scripted', 'shown', 'viewed']) seen[key].length = 0;
        }
        seen.leading = false;
        await conversation.told(test.said);
      }
    } catch (err) {
      seen.error = err.message;
    }
    seen.ms = performance.now() - started;
    seen.ways = ways.lines();
    fs.rmSync(lessonsFile, { force: true });
    fs.rmSync(pluginsFile, { force: true });
    return seen;
  }

  app.whenReady().then(async () => {
    const all = savedModels();
    const list = (wanted.includes('saved:anthropic') ? all.filter((connection) => connection.provider === 'anthropic') : all.filter((connection) => connection.uses?.includes('talk'))).filter(supportsTools);
    if (!list.length) console.log('No saved model that takes tools is ticked for talking (Settings › Models): Claude does.');
    const cases = CASES.filter((test) => !MATCH || MATCH.test(test.name) || MATCH.test(test.said));
    for (const connection of list) {
      const spent = { usd: 0, calls: 0 };
      const job = createModelJob({ job: 'talk', saved: async () => [{ ...connection, uses: ['talk'] }], local: async () => ({ model: '', uses: [] }), keepAlive: '2m', markLimited: async () => undefined });
      console.log(`\n${PROVIDERS[connection.provider]?.label || connection.provider} · ${connection.model}`);
      let right = 0;
      let total = 0;
      const firsts = [];
      for (const test of cases) {
        for (let trial = 0; trial < TRIALS; trial += 1) {
          const seen = await carry(job, test, spent);
          const wrong = [...(seen.error ? [seen.error] : []), ...usual(seen), ...test.check(seen)];
          total += 1;
          if (!wrong.length) right += 1;
          if (seen.firstMs !== null) firsts.push(seen.firstMs);
          console.log(`  ${wrong.length ? '✗' : '✓'} ${test.name}  (${Math.round(seen.ms)} ms${seen.firstMs !== null ? `, first words ${Math.round(seen.firstMs)} ms` : ''})`);
          for (const why of wrong) console.log(`      ${why}`);
          if (SHOW || wrong.length) {
            console.log(`      said: ${JSON.stringify(seen.said)}`);
            if (seen.calls.length) console.log(`      called: ${seen.calls.map((call) => `${call.name}${JSON.stringify(call.input)}`).join(' · ')}`);
            if (seen.asked.length) console.log(`      asked: ${JSON.stringify(seen.asked)}`);
            if (seen.ways?.length) console.log(`      kept: ${JSON.stringify(seen.ways)}`);
            if (seen.kept.length) console.log(`      kept for later: ${JSON.stringify(seen.kept.map((item) => `${item.card}: ${item.gist}`))}`);
          }
        }
      }
      firsts.sort((a, b) => a - b);
      console.log(`  ${right}/${total} right · ${spent.calls} requests · ${spent.usd ? dollars(spent.usd) : 'cost unknown'}${firsts.length ? ` · first words: median ${Math.round(firsts[Math.floor(firsts.length / 2)])} ms` : ''}`);
    }
    app.quit();
  });
}

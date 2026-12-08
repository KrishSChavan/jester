// Jester is him (the user, 2026-12-08): talked about as himself, never in the third person. What he's told, what
// he's shown of their notes and memory, and the lines he says himself.
import test from 'node:test';
import assert from 'node:assert/strict';

import { SELF, asYou, personaPrompt, toolPrompt } from '../desktop/src/main/conversation.js';
import { abilitiesPart } from '../desktop/src/main/abilities.js';
import { NO_MAC, NO_MAC_SCRIPTS } from '../desktop/src/main/remote-hands.js';

const date = new Date('2026-12-08T03:00:00');

test('both of his prompts say Jester is him, and how to say so', () => {
  for (const prompt of [personaPrompt(date), toolPrompt(date)]) {
    assert.ok(prompt.includes(SELF), 'SELF is in the prompt');
    // Right after his name, before anything else about him.
    assert.match(prompt, /^Your name is Jester\.[^\n]*\nJester is you\./);
  }
  assert.match(SELF, /your professor likes me/);
  assert.match(SELF, /open me on your Mac/);
  // A label read off a screen, and a command for the computer, keep the name.
  assert.match(SELF, /“Use Jester in the cloud”/);
  assert.match(SELF, /command for the computer or a tool/);
});

test('his earlier conversations and recalled notes mark Jester as him; paths and other words are left alone', () => {
  assert.equal(asYou('[Jester/About me.md: - Building Jester, a hands-free browser extension.]'), '[Jester/About me.md: - Building Jester (you), a hands-free browser extension.]');
  assert.equal(asYou('The user asked Jester to turn off the lights, and Jester did'), 'The user asked Jester (you) to turn off the lights, and Jester (you) did');
  assert.equal(asYou('Opened Jester’s Settings'), 'Opened Jester’s (your) Settings');
  assert.equal(asYou("Jester's helper"), "Jester's (your) helper");
  assert.equal(asYou('jester-extension and Jester-Desktop'), 'jester-extension and Jester-Desktop');
  assert.equal(asYou('Jester (you) already'), 'Jester (you) already');
  assert.equal(asYou(''), '');
  assert.equal(asYou(undefined), '');
  const earlier = [{ at: date.getTime() - 3600_000, summary: 'The user asked Jester to open Hulu, and Jester did' }];
  const prompt = personaPrompt(date, earlier);
  assert.match(prompt, /in your own memory: where one says Jester, that's you/);
  assert.match(prompt, /The user asked Jester \(you\) to open Hulu, and Jester \(you\) did/);
});

test('what he can do is said to him as "you", with macOS’s list naming him only where it does', () => {
  const blocked = abilitiesPart({ os: 'macOS', blocked: { microphone: 'System Settings › Privacy & Security › Microphone', accessibility: 'System Settings › Privacy & Security › Accessibility' } });
  assert.match(blocked, /macOS hasn’t allowed you the microphone \(you’re “Jester” in its list\)/);
  assert.match(blocked, /macOS hasn’t allowed you Accessibility \(you’re “Jester” in its list\)/);
  const windows = abilitiesPart({ os: 'Windows', blocked: { microphone: 'Windows Settings › Privacy & security › Microphone' } });
  assert.match(windows, /Windows hasn’t allowed you the microphone, which/);
  const off = abilitiesPart({ computer: false });
  assert.match(off, /opening you on it, with “Use Jester in the cloud” on, connects it/);
  assert.match(abilitiesPart({ chrome: true }), /your extension in it/);
  assert.match(abilitiesPart({}), /Your Chrome extension \(Settings › Chrome\)/);
  // Nothing he's told calls him Jester but a label in quotes.
  for (const text of [blocked, off, abilitiesPart({ chrome: true, gestures: true })]) assert.doesNotMatch(text.replace(/“[^”]*”/g, ''), /\bJester\b/);
});

test('the lines he says himself when the Mac isn’t there say "me"', () => {
  assert.equal(NO_MAC, 'Your Mac isn’t connected to me right now, so I can’t do that from here. Open me on it, with “Use Jester in the cloud” on, and ask again.');
  assert.match(NO_MAC_SCRIPTS, /Open me on it, with “Use Jester in the cloud” on/);
});

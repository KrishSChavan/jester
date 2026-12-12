/**
 * What a read-through of his memory (vault.js, vault-memory.js, vault-index.js) found on 2026-12-11, on a vault
 * made in a temporary folder: the real index, words only (no Ollama), and a model whose replies are scripted.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createVault } from '../desktop/src/main/vault.js';
import { createVaultIndex } from '../desktop/src/main/vault-index.js';
import { createVaultMemory } from '../desktop/src/main/vault-memory.js';

const NOW = new Date(2026, 10, 14, 13, 5).getTime();

function aVault(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'jester-vault-review-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.mkdirSync(path.join(root, '.obsidian'));
  const vault = createVault({ root, now: () => NOW });
  vault.ensureLayout();
  return { root, vault };
}

test('“forget what I said about Sam” takes the summary the index found out of its day’s note', async (t) => {
  const { root, vault } = aVault(t);
  const day = vault.addConversation({ at: NOW, title: 'Sam and the party', summary: 'The user talked about running into Sam at a party on November 14.', topics: ['party'], people: ['Sam'] });
  vault.addConversation({ at: NOW + 3_600_000, title: 'Opening PSU Canvas', summary: 'The user asked Jester to open their PSU Canvas bookmark.', topics: ['canvas'], people: [] });
  const index = createVaultIndex({ vault: () => vault, file: path.join(root, 'index.json'), fetchImpl: async () => { throw new TypeError('fetch failed'); }, now: () => NOW });
  await index.refresh();
  const logged = [];
  const memory = createVaultMemory({
    vault: () => vault,
    index,
    request: async () => ({ json: { what: 'what you said about Sam and the party', facts: [], notes: [], summaries: [1], earlier: [] } }),
    now: () => NOW,
    log: (...parts) => logged.push(parts.join(' '))
  });
  const said = 'forget what I said about Sam and the party';
  const out = await memory.forget({ said, transcript: [{ who: 'you', text: said }], kind: 'named', confirm: async () => true });
  const note = fs.readFileSync(path.join(root, day), 'utf8');
  // Until 2026-12-11: "I’ve nothing kept about that", and the summary, and Sam, were still there.
  assert.equal(out.count, 1);
  assert.match(out.text, /^Done\. I’ve forgotten what you said about Sam and the party/);
  assert.doesNotMatch(note, /Sam/);
  assert.match(note, /Opening PSU Canvas/, 'the rest of the day stays');

  // Asked to take out a heading that isn't there: said as a failure, never as nothing kept.
  assert.equal(vault.removeConversation({ rel: day, heading: 'Conversations on Saturday, November 14, 2026 › 9:00 AM · Not there' }), false);
});

test('Hermes keeps only the words the user began its job with; an app using his tools keeps what it gives, marked as its', async (t) => {
  const { root, vault } = aVault(t);
  const memory = createVaultMemory({ vault: () => vault, index: { search: async () => [], refresh: async () => undefined }, request: async () => ({ json: {} }), now: () => NOW });
  // Until 2026-12-11 both passed an empty conversation, and every remember failed ("I couldn’t find those exact words").
  const job = await memory.remember({ text: 'the cabin wifi is called Pinecone', transcript: [{ who: 'you', text: 'plan the cabin trip, and remember the cabin wifi is called Pinecone' }] });
  assert.equal(job.ok, true);
  assert.equal((await memory.remember({ text: 'the user loves pineapple pizza', transcript: [{ who: 'you', text: 'plan the cabin trip' }] })).ok, false, 'not words the user said');
  const app = await memory.remember({ text: 'Krish’s flight lands at 6:40 PM on Friday.', by: 'an app using Jester’s tools' });
  assert.equal(app.ok, true);
  const kept = fs.readFileSync(path.join(root, app.rel), 'utf8');
  assert.match(kept, /> Krish’s flight lands at 6:40 PM on Friday\n/);
  assert.match(kept, /Kept for you by an app using Jester’s tools on /);
  assert.match(kept, /\nby: an app using Jester’s tools\n/);
  assert.equal((await memory.remember({ text: 'my password is hunter2-hunter2', by: 'an app using Jester’s tools' })).ok, false, 'a secret is still never kept');
  const main = fs.readFileSync(new URL('../desktop/src/main/main.js', import.meta.url), 'utf8');
  assert.match(main, /remember: \(\{ text \}\) => \(vault \? vaultMemory\.remember\(\{ text, transcript: \[\{ who: 'you', text: bigJobs\.saidNow\(\) \|\| '' \}\] \}\)/);
  assert.match(main, /remember: \(\{ text \}\) => vaultMemory\.remember\(\{ text, by: 'an app using Jester’s tools' \}\),/);
});

test('a long addition on one line goes into the note whole, as a paragraph', async (t) => {
  const { root, vault } = aVault(t);
  const memory = createVaultMemory({ vault: () => vault, index: { search: async () => [], refresh: async () => undefined }, request: async () => ({ json: {} }), now: () => NOW });
  const long = Array.from({ length: 600 }, (_, i) => `word${i}`).join(' ');
  const made = await memory.note({ title: 'Trip plan', add: long });
  assert.equal(made.ok, true);
  // Until 2026-12-11 it was made a list item and cut at 2,000 of its 4,689 characters, with "Made a note" said.
  assert.ok(fs.readFileSync(path.join(root, made.rel), 'utf8').includes(`\n${long}\n`));
  await memory.note({ title: 'Trip plan', add: long });
  assert.equal(fs.readFileSync(path.join(root, made.rel), 'utf8').split(long).length - 1, 2);
  // A short line is still an item of the list.
  await memory.note({ title: 'Groceries', add: 'milk' });
  const groceries = await memory.note({ title: 'Groceries', add: 'eggs' });
  assert.match(fs.readFileSync(path.join(root, groceries.rel), 'utf8'), /- milk\n- eggs\n/);
});

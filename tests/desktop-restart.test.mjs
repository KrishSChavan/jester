/**
 * Jester started again when he's asked to: his server, his app on the Mac, or both (restart.js; the user, 2026-12-24).
 * What counts as asking, what it does and doesn't lose, what he says before and after, the buttons, and the process
 * beside his server that ends him when he's frozen.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import { createCloudLink, parseCloudLink } from '../desktop/src/main/cloud-link.js';
import { createConversation } from '../desktop/src/main/conversation.js';
import { createTools } from '../desktop/src/main/mcp/tools.js';
import { createRemoteHands } from '../desktop/src/main/remote-hands.js';
import { agrees } from '../desktop/src/main/conversation.js';
import { anywayAsked, besidesRestarting, callsRestartOff, createRestarts, MAC_BACK_MS, ofRestarting, putRight, restartAsked, restartWanted, restartWords, stillAnswer } from '../desktop/src/main/restart.js';
import { watchOver } from '../desktop/src/main/server-watchdog.js';
import { trayModel } from '../desktop/src/main/tray-menu.js';
import { createWebGateway } from '../desktop/src/main/web-gateway.js';
import { createRestartRow } from '../desktop/src/home/restart-row.js';
import { showsWork, toolItem } from '../desktop/src/main/work-cards.js';
import { mergeSettings } from '../jester-extension/src/common/constants.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const until = async (check, ms = 4000) => {
  const end = Date.now() + ms;
  while (!check()) {
    if (Date.now() > end) throw new Error('timed out');
    await sleep(5);
  }
};

// ——— The words ———

test('asked in so many words: what of him, and whether anyway', () => {
  const asks = {
    'Restart yourself.': 'all', 'jester, restart yourself': 'all', 'can you restart yourself?': 'all', 'please reboot yourself now': 'all', 'turn yourself off and on again': 'all',
    'restart jester': 'all', 'restart your app and your server': 'all', 'restart your server and app': 'all', 'restart your app and the server': 'all', 'Restart yourself and your server': 'all',
    'restart both your app and server': 'all', 'restart your server and the mac app': 'all',
    'restart your server': 'server', 'Hey, could you restart your server please?': 'server', 'reboot your cloud server': 'server', 'restart jester’s server': 'server', 'turn your server off and back on': 'server',
    'restart your app on this laptop': 'mac', 'restart your mac app': 'mac', 'restart yourself on my macbook': 'mac', 'restart the jester app on my mac': 'mac',
    'restart your iphone app': 'iphone', 'restart your app on my phone': 'iphone', 'restart your app': 'here', 'restart the jester app': 'here'
  };
  for (const [said, what] of Object.entries(asks)) assert.deepEqual(restartAsked(said), { what, anyway: false }, said);
  assert.deepEqual(restartAsked('restart yourself anyway'), { what: 'all', anyway: true });
  assert.deepEqual(restartAsked('restart your server anyways please'), { what: 'server', anyway: true });
});

test('the Mac, a phone, a timer, another app, a question, and a time are none of them him starting again', () => {
  for (const said of ['restart my mac', 'restart the computer', 'reboot my phone', 'restart the timer', 'restart the song', 'restart Spotify', 'restart the app', 'restart', 'restart it',
    'how do I restart your server?', 'did you restart?', 'don’t restart yourself', 'should I restart you', 'restart yourself at 3', 'restart your server when you’re done', 'restart yourself and open Spotify',
    'tell Sam to restart the server', 'why did you restart your server', 'restart my server', 'restart the router',
    // As often another server, the app in front, or the two timers he's just told them of: his model's to place.
    'restart the server', 'restart this app', 'restart both', 'restart both of them', 'restart the app on my mac', 'restart the desktop app', 'restart the phone app', 'restart the app and the server', 'restart the cloud', 'start yourself a timer', 'turn the lights off and on', '', 'restart the movie on the server']) assert.equal(restartAsked(said), null, said);
});

test('“restart anyway” means something only just after he’s said what’s in the way', () => {
  for (const said of ['restart anyway', 'Yes, restart anyway.', 'just restart it anyways', 'restart it anyway please', 'restart yourself anyway']) assert.ok(anywayAsked(said), said);
  for (const said of ['anyway', 'do it', 'do it anyway', 'go ahead anyway', 'restart', 'anyway, what’s the weather?', 'open it anyway']) assert.equal(anywayAsked(said), false, said);
  for (const said of ['you should restart', 'turn yourself off and on', 'start over fresh', 'give the server a reboot', 'try restarting your server', 'your server needs to be restarted', 'would you mind rebooting?']) assert.ok(restartWords(said), said);
  for (const said of ['what’s the weather', 'open my email and read the first one', 'start a timer', 'is the server up?']) assert.equal(restartWords(said), false, said);
});

test('a plain yes or no to “Still want me to restart?”, and nothing longer', () => {
  for (const said of ['yes', 'Yes, please.', 'yeah do it', 'Do it anyway.', 'okay, do it now', 'Go ahead.', 'go ahead and restart', 'Yes, restart.', 'just restart', 'Absolutely', 'sounds good', 'sure', 'Yes, I do.', 'yeah, I still want you to']) assert.equal(stillAnswer(said), 'yes', said);
  for (const said of ['no', 'No, thanks.', 'never mind', 'nah it’s fine', 'don’t', 'no don’t restart', 'not now', 'okay, no', 'wait', 'cancel that']) assert.equal(stillAnswer(said), 'no', said);
  for (const said of ['', 'Stop.', 'Jester, stop.', 'Cancel.', 'No, stop!', 'yes, send it to Sam', 'restart my mac', 'what’s in the way?', 'yes but finish the email first', 'jester', 'just', 'yes Friday', 'no, the other one']) assert.equal(stillAnswer(said), '', said);
});

test('called off, in the words people use for it; and words about something else aren’t that', () => {
  for (const said of ['no, stop', 'Stop!', 'never mind', 'no wait, don’t', 'Cancel that.', 'wait', 'actually don’t restart', 'no, don’t restart yourself', 'I don’t want you to restart', 'stop the restart', 'never mind, don’t do that now']) assert.ok(callsRestartOff(said), said);
  for (const said of ['', 'thanks', 'stop the music', 'no problem', 'what’s the weather', 'wait, what time is it?', 'don’t forget my meeting', 'cancel my 3 pm', 'you don’t mind restarting?']) assert.equal(callsRestartOff(said), false, said);
  assert.equal(callsRestartOff('stop', { named: true }), false, 'put off behind a task, that’s the task’s');
  assert.ok(callsRestartOff('never mind the restart', { named: true }));
  assert.ok(callsRestartOff('no, don’t restart', { named: true }));
});

test('a “don’t” or a “never” that isn’t telling him not to; and something else kept out of it in the same breath', () => {
  const asks = ['Why don’t you restart yourself?', 'You never restarted.', 'You never restart when I ask you to', 'open Spotify, and don’t forget to restart yourself after', 'don’t you want to restart?', 'if you don’t restart you’ll stay slow, so restart',
    'restart your server, but don’t restart my Mac', 'restart your server but don’t restart the app'];
  for (const said of asks) {
    assert.equal(restartWanted(said), 'yes', said);
    assert.equal(callsRestartOff(said), false, said);
  }
  for (const said of ['don’t restart', 'restart yourself. No, don’t restart', 'I said restart your server, actually don’t restart your server', 'don’t you dare restart', 'never restart yourself while I’m working', 'Don’t restart my Mac.', 'please don’t ever restart it']) {
    assert.equal(restartWanted(said), 'no', said);
    assert.equal(callsRestartOff(said), true, said);
  }
});

test('what his tool goes by: their own words for it, or an answer to his line about it; a time only when it’s the restart’s', () => {
  const yes = [['try restarting your server'], ['would you mind restarting?'], ['your server needs to be restarted'], ['You’ve been slow this morning, restart yourself'], ['restart yourself, you’ve been odd since 9 am'], ['open Spotify and restart yourself after'],
    ['The server.', { last: 'My server, or the app on your Mac?', before: 'Jester, restart.' }], ['my mac', { last: 'Which should I restart?' }], ['both', { last: 'Want me to restart my server, or the app too?' }],
    ...['yes', 'Absolutely', 'Alright', 'Sounds good', 'Of course', 'Yes, please.', 'yeah go for it'].map((said) => [said, { last: 'That can’t be kept for later, but I can do it now. Want me to restart now?' }]), ['Yes, please.', { last: 'I can do it now. Want me to?', before: 'restart yourself at 9 pm' }]];
  for (const [said, context] of yes) assert.equal(restartWanted(said, context), 'yes', said);
  for (const said of ['restart yourself at 9 pm', 'restart yourself tomorrow morning', 'In an hour, restart yourself.', 'tonight, restart your server', 'restart later', 'restart your server every night']) assert.equal(restartWanted(said), 'timed', said);
  for (const [said, context] of [['don’t restart'], ['no', { last: 'Want me to restart?' }], ['I don’t want you to restart']]) assert.equal(restartWanted(said, context), 'no', said);
  for (const [said, context] of [['read me that page'], ['yes', { last: 'Want me to read it?' }], ['yes'], ['what’s the weather like in Paris this weekend then', { last: 'Want me to restart?' }], ['the server', { last: 'Which one’s down?' }]]) assert.equal(restartWanted(said, context), '', said);
});

// ——— What it does ———

/** Restarts, with the clock and the waits the test's own. */
function rig(t, given = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jester-restart-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const did = [];
  const said = [];
  const state = { now: 1_000_000, busy: '', talking: 0, macs: [{ id: 'm1', name: 'Krish’s MacBook Pro', line: 1, restarts: true }], there: true, commit: 'aaaaaaa', mac: { ok: true }, phone: true, found: true, updating: false, quiet: true, answering: false, asking: false, saying: false, hearing: 0 };
  const file = given.file || path.join(dir, 'restarted.json');
  const restarts = createRestarts({
    server: true,
    busy: () => state.busy,
    answering: () => state.answering,
    hearing: () => state.hearing-- > 0,
    quiet: () => state.quiet && state.talking-- <= 0,
    macs: () => state.macs,
    restartMac: async (id) => (did.push(`mac ${id}`), state.mac),
    kindOf: (device) => ({ m1: 'mac', p1: 'iphone' })[device] || '',
    phoneOpen: () => state.phone,
    reloadPhone: (device) => (did.push(`phone ${device}`), true),
    asking: () => state.asking,
    saying: () => state.saying,
    look: async () => (did.push('look'), state.found ? async () => (did.push('update'), true) : null),
    regain: (device) => did.push(`regain ${device}`),
    updating: () => state.updating,
    leaving: ({ fresh }) => did.push(fresh ? 'leaving fresh' : 'leaving'),
    go: () => did.push('go'),
    file,
    stamp: () => ({ commit: state.commit }),
    there: () => state.there,
    say: (text, { written }) => (said.push(written ? `(${text})` : text), Promise.resolve(true)),
    now: () => state.now,
    wait: async (ms) => void (state.now += ms),
    ...given
  });
  return { restarts, did, said, state, file };
}
const settled = (r) => until(() => !r.restarts.going);

test('“restart yourself”: he says so, then the update waiting, his app on the Mac, and his server, in that order', async (t) => {
  const r = rig(t);
  assert.deepEqual(r.restarts.ask({ what: 'all', device: 'm1' }), { ok: true, text: 'Restarting. I’ll be back in about 20 seconds.', ends: true });
  assert.deepEqual(r.did, [], 'nothing before he’s said it');
  await settled(r);
  assert.deepEqual(r.did, ['look', 'update', 'mac m1', 'leaving fresh', 'go']);
  // Back, once: told where it was asked.
  const back = rig(t, { file: r.file });
  back.state.now = r.state.now + 15_000;
  assert.equal(await back.restarts.back(), true);
  assert.deepEqual(back.said, ['I’m back.']);
  assert.equal(await back.restarts.back(), false, 'said once');
});

test('he waits for his words to be said, never for ever, and a button waits for none', async (t) => {
  const r = rig(t);
  r.state.talking = 6;
  const from = r.state.now;
  r.restarts.ask({ what: 'server' });
  await settled(r);
  assert.ok(r.state.now - from >= 6 * 250, 'all six looks had him still talking');
  const stuck = rig(t);
  stuck.state.quiet = false;
  const then = stuck.state.now;
  stuck.restarts.ask({ what: 'server' });
  await settled(stuck);
  assert.ok(stuck.did.includes('go'), 'stuck mid-answer is what a restart is for');
  assert.ok(stuck.state.now - then < 17_000);
  const button = rig(t);
  button.state.quiet = false;
  const at = button.state.now;
  button.restarts.ask({ what: 'server', by: 'button' });
  await settled(button);
  assert.ok(button.state.now - at < 1000);
  assert.equal(fs.existsSync(button.file), false, 'a button shows how it went itself: nothing’s said after');
});

test('something under way holds it, once: “restart anyway” goes, and later that means nothing', async (t) => {
  const r = rig(t);
  r.state.busy = 'I’m in the middle of a task on Krish’s MacBook Pro.';
  const held = r.restarts.ask({ what: 'server' });
  assert.deepEqual(held, { ok: false, busy: true, text: 'I’m in the middle of a task on Krish’s MacBook Pro. Still want me to restart?', asks: true });
  assert.equal(r.restarts.going, false);
  assert.deepEqual(r.restarts.read('restart anyway'), { what: 'server', anyway: true });
  r.state.now += 3 * 60_000;
  assert.equal(r.restarts.read('restart anyway'), null);
  assert.equal(rig(t).restarts.read('restart anyway'), null, 'nothing held: not his to take');
  assert.equal(r.restarts.ask({ what: 'server', by: 'button' }).text, r.state.busy, 'a button says it plainly, and offers its own');
  assert.equal(r.restarts.ask({ what: 'server', anyway: true }).ok, true);
  await settled(r);
  assert.deepEqual(r.did, ['look', 'update', 'leaving', 'go']);
});

test('a task begun after he said he would isn’t lost to it: he goes once it’s done', async (t) => {
  const r = rig(t);
  r.state.talking = 3;
  r.restarts.ask({ what: 'all' });
  r.state.busy = 'I’m in the middle of a task on Krish’s MacBook Pro.';
  // As while a task's at work: nothing of his own accord can be said.
  let looks = 0;
  const free = rig(t, { say: () => ((looks += 1), looks === 6 && (free.state.busy = ''), null) });
  free.restarts.ask({ what: 'all' });
  free.state.busy = r.state.busy;
  await until(() => free.did.includes('go'));
  assert.deepEqual(free.did, ['look', 'update', 'mac m1', 'leaving fresh', 'go'], 'and he doesn’t say he’s in the middle of a task that’s done');
  assert.deepEqual(free.said, []);
  // Free to talk, and still kept from it: he says so, and asks.
  await until(() => r.said.length);
  assert.deepEqual(r.said, ['I didn’t restart. I’m in the middle of a task on Krish’s MacBook Pro. Still want me to restart?']);
  assert.deepEqual(r.did, []);
  assert.deepEqual(r.restarts.read('yes', { last: r.said[0] }), { what: 'all', anyway: true, reply: 'yes' });
});

test('“Still want me to restart?” is answered by a plain yes or no only while it’s his last line', (t) => {
  const r = rig(t);
  r.state.busy = 'I’m in the middle of a task.';
  const { text } = r.restarts.ask({ what: 'server' });
  assert.deepEqual(r.restarts.read('Do it anyway.', { last: text }), { what: 'server', anyway: true, reply: 'yes' });
  assert.deepEqual(r.restarts.read('no', { last: text }), { reply: 'no' });
  for (const said of ['Yes, do it anyway.', 'go ahead anyway', 'yes', 'no']) assert.equal(r.restarts.read(said, { last: 'This site isn’t secure. Continue?' }), null, `${said}: he’s asked something since`);
  assert.deepEqual(r.restarts.read('restart anyway', { last: 'This site isn’t secure. Continue?' }), { what: 'server', anyway: true }, 'said outright, it’s still that');
  r.restarts.cancel();
  assert.equal(r.restarts.read('restart anyway', { last: text }), null, 'told no');
  // Held from a button: there's nothing he said to answer.
  r.restarts.ask({ what: 'server', by: 'button' });
  assert.equal(r.restarts.read('yes', { last: '' }), null);
});

test('what’s said to someone else, and an answer to a question of his, aren’t an order to restart', (t) => {
  const { restarts } = rig(t);
  for (const said of ['restart jester', 'you should restart jester', 'you should restart yourself', 'restart your app']) assert.equal(restarts.read(said, { unnamed: true }), null, said);
  for (const said of ['restart yourself', 'can you restart your server?']) assert.ok(restarts.read(said, { unnamed: true }), said);
  assert.equal(restarts.read('restart your server', { asked: 'What should the message to Sam say' }), null);
  assert.equal(restarts.read('restart your server', { last: 'What should I tell him?' }), null);
  assert.deepEqual(restarts.read('restart your iphone app', { last: 'Send the email to Professor Lee?' }), { what: 'iphone', anyway: false }, 'a yes or a no, not words, is what that wants');
  assert.equal(restarts.read('restart yourself', { asked: 'Should I restart the dev server, or leave it' }), null);
  assert.deepEqual(restarts.read('restart yourself', { asked: 'What should the message to Sam say' }), { what: 'all', anyway: false });
  assert.deepEqual(restarts.read('restart your server', { asked: 'Which profile' }), { what: 'server', anyway: false });
});

test('called off before he’s gone, nothing goes; and he waits for what’s being said to him', async (t) => {
  const r = rig(t);
  r.restarts.ask({ what: 'all' });
  assert.equal(r.restarts.callsOff('no, stop'), true);
  assert.equal(r.restarts.callsOff('what’s the weather?'), false);
  assert.equal(r.restarts.cancel(), true);
  assert.equal(r.restarts.going, false);
  await sleep(20);
  assert.deepEqual(r.did, []);
  assert.equal(r.restarts.callsOff('stop'), false, 'nothing to call off now');
  // While the update's being looked for, too.
  let found = null;
  const looking = rig(t, { look: () => new Promise((resolve) => (found = resolve)) });
  looking.restarts.ask({ what: 'server', by: 'button' });
  await until(() => found);
  looking.restarts.cancel();
  found(async () => looking.did.push('update'));
  await sleep(20);
  assert.deepEqual(looking.did, [], 'and no new files are left waiting to restart him later');
  // Asked again straight after, it's done.
  looking.restarts.ask({ what: 'mac', by: 'button' });
  await until(() => looking.did.length);
  assert.deepEqual(looking.did, ['mac m1']);
  // Something being said: not over it, and not for ever (a television).
  const heard = rig(t);
  const from = heard.state.now;
  heard.state.hearing = 8;
  heard.restarts.ask({ what: 'server' });
  await settled(heard);
  assert.ok(heard.state.now - from >= 8 * 250);
  const noise = rig(t);
  const then = noise.state.now;
  noise.state.hearing = Infinity;
  noise.restarts.ask({ what: 'server' });
  await settled(noise);
  assert.ok(noise.did.includes('go') && noise.state.now - then < 10_000);
});

test('a button doesn’t cut off an answer he’s giving, unless it’s pressed again', async (t) => {
  const r = rig(t);
  r.state.answering = true;
  assert.deepEqual(r.restarts.ask({ what: 'server', by: 'button' }), { ok: false, busy: true, text: 'I’m still working on an answer.' });
  assert.equal(r.restarts.ask({ what: 'mac', by: 'button' }).ok, true, 'his app on the Mac isn’t what’s answering');
  assert.equal((await r.restarts.outcome()).ok, true);
  assert.equal(r.restarts.ask({ what: 'server', by: 'button', anyway: true }).ok, true);
  await settled(r);
  assert.ok(r.did.includes('go'));
});

test('a Mac part way through updating itself says so, to a button and aloud', async (t) => {
  const r = rig(t);
  r.state.mac = { ok: false, updating: true };
  r.restarts.ask({ what: 'mac', by: 'button' });
  assert.deepEqual(await r.restarts.outcome(), { ok: false, text: 'The app on Krish’s MacBook Pro is part way through updating itself. It starts again on its own once that’s in.' });
  r.restarts.ask({ what: 'mac' });
  await until(() => r.said.length);
  assert.match(r.said[0], /part way through updating itself/);
});

test('no Mac, an older one, and no iPhone app: what can’t be done is said, and what can is done', async (t) => {
  const r = rig(t);
  r.state.macs = [];
  assert.match(r.restarts.ask({ what: 'mac' }).text, /^Your Mac isn’t connected/);
  const all = r.restarts.ask({ what: 'all' });
  assert.match(all.text, /^Restarting my server\..*Your Mac isn’t connected, so the app there stays as it is\.$/);
  await settled(r);
  assert.deepEqual(r.did, ['look', 'update', 'leaving fresh', 'go']);
  const old = rig(t);
  old.state.macs = [{ id: 'm1', name: 'Mac', line: 1, restarts: false }];
  assert.match(old.restarts.ask({ what: 'mac' }).text, /older version.*Restart Jester from its menu bar/);
  const phone = rig(t);
  assert.equal(phone.restarts.ask({ what: 'here', device: 'p1' }).text, 'Restarting the app on your iPhone.');
  await settled(phone);
  assert.deepEqual(phone.did, ['phone p1'], 'only its page: his server and the Mac are left alone');
  phone.state.phone = false;
  assert.match(phone.restarts.ask({ what: 'iphone' }).text, /isn’t open/);
});

test('half way through an update is no moment to stop, whoever asks', (t) => {
  const r = rig(t);
  r.state.updating = true;
  for (const by of ['voice', 'button']) assert.deepEqual(r.restarts.ask({ what: 'server', by, anyway: true }), { ok: false, text: 'I’m part way through updating myself, and I’ll start again on my own once it’s in.' });
});

test('an update that can’t be looked for never stops the restart', async (t) => {
  const r = rig(t, { look: async () => { throw new Error('no network'); } });
  r.restarts.ask({ what: 'server' });
  await settled(r);
  assert.deepEqual(r.did, ['leaving', 'go']);
});

test('back on something newer, he says so; back too late, or with nobody there, he says nothing', async (t) => {
  const r = rig(t);
  r.restarts.ask({ what: 'server', by: 'typed', device: 'p1' });
  await settled(r);
  const kept = fs.readFileSync(r.file, 'utf8');
  const newer = rig(t, { file: r.file });
  Object.assign(newer.state, { now: r.state.now + 10_000, commit: 'bbbbbbb' });
  await newer.restarts.back();
  assert.deepEqual(newer.said, ['(I’m back, and on the newest version.)'], 'typed, he writes');
  fs.writeFileSync(r.file, kept);
  const late = rig(t, { file: r.file });
  late.state.now = r.state.now + 10 * 60_000;
  assert.equal(await late.restarts.back(), false);
  fs.writeFileSync(r.file, kept);
  const alone = rig(t, { file: r.file });
  Object.assign(alone.state, { now: r.state.now + 5000, there: false });
  await alone.restarts.back();
  assert.deepEqual(alone.said, []);
  fs.writeFileSync(r.file, 'not json');
  assert.equal(await rig(t, { file: r.file }).restarts.back(), false);
});

test('only the Mac’s app: he’s told when it’s back, by its new line even if the old one was never seen to go', async (t) => {
  const r = rig(t);
  assert.equal(r.restarts.ask({ what: 'mac', device: 'm1' }).text, 'Restarting the app on Krish’s MacBook Pro.');
  await settled(r);
  assert.deepEqual(r.did, ['mac m1'], 'his server stays up');
  r.restarts.macsChanged();
  assert.deepEqual(r.said, [], 'still on its line: not gone yet');
  r.state.macs = [{ ...r.state.macs[0], line: 2 }];
  r.restarts.macsChanged();
  await until(() => r.said.length);
  assert.deepEqual(r.said, ['The app on Krish’s MacBook Pro is back.']);
  // One that goes and never comes back.
  const gone = rig(t);
  gone.restarts.ask({ what: 'mac' });
  await settled(gone);
  gone.state.macs = [];
  gone.restarts.macsChanged();
  gone.restarts.tick();
  assert.deepEqual(gone.said, []);
  gone.state.now += MAC_BACK_MS + 1;
  gone.restarts.tick();
  await until(() => gone.said.length);
  assert.match(gone.said[0], /hasn’t come back\. Open Jester there\.$/);
  // One that can't be asked.
  const no = rig(t);
  no.state.mac = { ok: false, text: 'it isn’t connected' };
  no.restarts.ask({ what: 'mac' });
  await settled(no);
  assert.match(no.said[0], /didn’t restart/);
});

test('a Mac on its own restarts his app there, whichever way it’s put, and has no server to', async (t) => {
  const r = rig(t, { server: false, linked: () => false });
  assert.match(r.restarts.ask({ what: 'server' }).text, /^I don’t have a server/);
  r.restarts.ask({ what: 'here' });
  await settled(r);
  assert.deepEqual(r.did, ['go']);
  assert.match(rig(t, { server: false, linked: () => true }).restarts.ask({ what: 'server' }).text, /can’t reach my server/);
});

test('told to all the same, he doesn’t carry on with what he was at for long; nor go with an update half in', async (t) => {
  const slow = (given) => rig(t, { quiet: () => false, ...given });
  const anyway = slow();
  const begun = anyway.state.now;
  anyway.restarts.ask({ what: 'server', anyway: true });
  await settled(anyway);
  // (Twice his patience at most: before the look for an update, and what's left of it after.)
  assert.ok(anyway.did.includes('go') && anyway.state.now - begun < 6000, String(anyway.state.now - begun));
  const patient = slow();
  patient.restarts.ask({ what: 'server' });
  await settled(patient);
  assert.ok(patient.state.now - 1_000_000 > 14_000, 'his own answer’s let finish');
  // An update begun just after he said he would.
  for (const by of ['button', 'voice']) {
    const half = rig(t, { look: async () => ((half.state.updating = true), null) });
    half.restarts.ask({ what: 'server', by });
    const how = await half.restarts.outcome();
    await sleep(5);
    assert.deepEqual([how.ok, half.did, half.said.length], [false, [], by === 'voice' ? 1 : 0]);
    assert.match(how.text, /part way through updating/);
  }
});

test('“restart your Mac app”, and before it’s gone “restart yourself”: the one restart, and nothing untrue said after', async (t) => {
  const r = rig(t);
  r.restarts.ask({ what: 'mac' });
  assert.equal(r.restarts.ask({ what: 'all' }).text, 'Restarting. I’ll be back in about 20 seconds.');
  await settled(r);
  assert.deepEqual(r.did, ['look', 'update', 'mac m1', 'leaving fresh', 'go']);
  // Gone already by then: it isn't asked twice, nor said not to have restarted.
  const gone = rig(t);
  gone.restarts.ask({ what: 'mac' });
  await settled(gone);
  gone.state.mac = { ok: false, text: 'it isn’t connected' };
  gone.restarts.ask({ what: 'all' });
  await settled(gone);
  assert.deepEqual([gone.did.filter((step) => /^mac/.test(step)), JSON.parse(fs.readFileSync(gone.file, 'utf8')).mac.ok], [['mac m1'], true]);
});

test('asked twice, it happens once', async (t) => {
  const r = rig(t);
  r.restarts.ask({ what: 'server' });
  assert.deepEqual(r.restarts.ask({ what: 'server' }), { ok: true, text: 'Restarting my server. I’ll be back in about 20 seconds.', ends: true });
  await settled(r);
  assert.deepEqual(r.did, ['look', 'update', 'leaving', 'go']);
});

test('asked for more of him while he’s on his way, it’s all done; and nothing’s said to be done that isn’t', async (t) => {
  const r = rig(t);
  r.restarts.ask({ what: 'server' });
  assert.equal(r.restarts.ask({ what: 'all' }).text, 'Restarting. I’ll be back in about 20 seconds.');
  await settled(r);
  assert.deepEqual(r.did, ['look', 'update', 'mac m1', 'leaving fresh', 'go']);
  // His app on the Mac first, then his server as well.
  let answered = null;
  const two = rig(t, { restartMac: () => new Promise((resolve) => (answered = resolve)) });
  two.restarts.ask({ what: 'mac', by: 'button' });
  await until(() => answered);
  assert.equal(two.restarts.ask({ what: 'server', by: 'button' }).ok, true);
  await sleep(10);
  assert.deepEqual(two.did, [], 'one at a time');
  answered({ ok: true });
  await until(() => two.did.includes('go'));
  // One that couldn't, being told of: asked for again meanwhile, it's a new one, not the old one's answer.
  const no = rig(t, { there: () => false });
  no.state.mac = { ok: false };
  no.restarts.ask({ what: 'mac' });
  await settled(no);
  no.state.mac = { ok: true };
  no.restarts.ask({ what: 'server', by: 'button' });
  await until(() => no.did.includes('go'));
});

test('what’s begun, or being said, while a new version’s looked for counts as much: nothing’s lost, and nothing’s changed yet', async (t) => {
  // A task begun meanwhile.
  let found = null;
  const task = rig(t, { look: () => new Promise((resolve) => (found = resolve)) });
  task.restarts.ask({ what: 'all' });
  await until(() => found);
  task.state.busy = 'I’m in the middle of a task on Krish’s MacBook Pro.';
  found(async () => task.did.push('update'));
  await until(() => task.said.length);
  assert.deepEqual(task.did, []);
  // "No, st…", begun as he looked: his going waits for its words, which come a moment after it's been said.
  let look = null;
  const said = rig(t, { look: () => new Promise((resolve) => (look = resolve)) });
  said.restarts.ask({ what: 'server' });
  await until(() => look);
  said.state.hearing = 6;
  const from = said.state.now;
  look(null);
  await settled(said);
  assert.ok(said.state.now - from >= 6 * 250 + 1500, `${said.state.now - from} ms`);
});

test('an answer still being said is let finish, however long it was in coming', async (t) => {
  const r = rig(t);
  // Three seconds working it out, then twenty-three saying it.
  Object.assign(r.state, { quiet: false });
  const from = r.state.now;
  let went = 0;
  const long = rig(t, { quiet: () => long.state.now - from > 26_000, saying: () => long.state.now - from > 3000 && long.state.now - from < 26_000, go: () => (went = long.state.now - from) });
  long.restarts.ask({ what: 'server' });
  await settled(long);
  assert.ok(went > 26_000 && went < 30_000, `${went} ms`);
});

test('“no, stop” calls off everything still to go, not only the last asked for', async (t) => {
  const r = rig(t);
  r.restarts.ask({ what: 'mac' });
  r.restarts.ask({ what: 'server' });
  assert.equal(r.restarts.callsOff('no, stop'), true);
  r.restarts.cancel();
  await sleep(20);
  assert.deepEqual(r.did, []);
  // With a question of his waiting, "no" and "cancel" are to that; "don't restart" never is.
  const waiting = rig(t);
  waiting.restarts.ask({ what: 'server', anyway: true });
  for (const said of ['no', 'Cancel', 'never mind']) assert.equal(waiting.restarts.callsOff(said, { asking: true }), false, said);
  assert.equal(waiting.restarts.callsOff('don’t restart', { asking: true }), true);
  await settled(waiting);
});

test('put off for longer than a couple of minutes, he asks when he can: he neither goes unasked nor says nothing', async (t) => {
  // A task that takes four minutes, with nothing to be said over it.
  const end = 1_000_000 + 4 * 60_000;
  let at = false;
  const r = rig(t, { busy: () => (at && r.state.now < end ? 'I’m in the middle of a task.' : ''), say: (text) => (r.state.now < end ? null : (r.said.push(text), Promise.resolve(true))) });
  r.restarts.ask({ what: 'server' });
  at = true;
  await until(() => r.said.length);
  assert.match(r.said[0], /^I didn’t restart.*Still want me to restart\?$/);
  assert.deepEqual(r.did, []);
  assert.deepEqual(r.restarts.read('yes', { last: r.said[0] }), { what: 'server', anyway: true, reply: 'yes' });
  // Kept from it by a question of his: he doesn't ask another over it.
  let saidAt = 0;
  const answeredAt = 1_000_000 + 5 * 60_000;
  let begun = false;
  const waiting = () => begun && asked.state.now < answeredAt;
  const asked = rig(t, { asking: () => waiting(), busy: () => (waiting() ? 'A question of mine is waiting for your answer.' : ''), say: (text) => ((saidAt = asked.state.now), asked.said.push(text), Promise.resolve(true)) });
  asked.restarts.ask({ what: 'server' });
  begun = true;
  await until(() => asked.said.length);
  assert.ok(saidAt >= answeredAt, 'not over it');
  assert.deepEqual(asked.did, []);
  assert.equal(asked.said[0], 'I didn’t restart: something was in the way until now. Still want me to restart?');
});

test('all of him asked for, and his app on the Mac didn’t go: he’s back, and says so', async (t) => {
  for (const [mac, line] of [[{ ok: false }, /^I’m back\. The app on Krish’s MacBook Pro didn’t restart, though\. Choose Restart Jester from its menu bar\.$/], [{ ok: false, updating: true }, /^I’m back\. The app on Krish’s MacBook Pro is part way through updating itself/]]) {
    const r = rig(t);
    r.state.mac = mac;
    r.restarts.ask({ what: 'all', device: 'p1' });
    await settled(r);
    const back = rig(t, { file: r.file });
    back.state.now = r.state.now + 8000;
    await back.restarts.back();
    assert.match(back.said[0], line);
  }
  // It went, and hasn't come back; or has, which is no news.
  const r = rig(t);
  r.restarts.ask({ what: 'all', device: 'p1' });
  await settled(r);
  const kept = fs.readFileSync(r.file, 'utf8');
  const gone = rig(t, { file: r.file });
  Object.assign(gone.state, { now: r.state.now + 8000, macs: [] });
  await gone.restarts.back();
  gone.state.now += MAC_BACK_MS + 1;
  gone.restarts.tick();
  await until(() => gone.said.length > 1);
  assert.deepEqual(gone.said, ['I’m back.', 'The app on Krish’s MacBook Pro hasn’t come back. Open Jester there.']);
  fs.writeFileSync(r.file, kept);
  const here = rig(t, { file: r.file });
  Object.assign(here.state, { now: r.state.now + 8000, macs: [] });
  await here.restarts.back();
  here.state.macs = r.state.macs;
  here.restarts.macsChanged();
  here.state.now += MAC_BACK_MS + 1;
  here.restarts.tick();
  await sleep(10);
  assert.deepEqual(here.said, ['I’m back.']);
});

test('his voice goes back to the device he was asked on only as he says he’s back, never while something’s put off', async (t) => {
  const r = rig(t);
  r.restarts.ask({ what: 'server', device: 'm1' });
  r.state.busy = 'I’m in the middle of a task.';
  await until(() => r.said.length);
  assert.deepEqual(r.did, []);
  r.state.busy = '';
  r.restarts.ask({ what: 'server', device: 'm1' });
  await settled(r);
  const back = rig(t, { file: r.file });
  back.state.now = r.state.now + 8000;
  await back.restarts.back();
  assert.deepEqual(back.did, ['regain m1']);
  // And known from the moment he's back, by when they asked: whichever device's line is there first.
  const took = [];
  fs.writeFileSync(r.file, JSON.stringify({ at: 5000, device: 'm1', typed: false }));
  const again = rig(t, { file: r.file, took: (device, at) => took.push([device, at]) });
  again.state.now = 9000;
  await again.restarts.back();
  again.restarts.ask({ what: 'iphone', device: 'm1' });
  again.restarts.ask({ what: 'iphone', device: 'm1', by: 'typed' });
  assert.deepEqual(took, [['m1', 5000], ['m1', undefined]]);
  // Typed, there's no voice in it.
  const typed = rig(t);
  typed.restarts.ask({ what: 'server', by: 'typed', device: 'p1' });
  await settled(typed);
  const wrote = rig(t, { file: typed.file });
  wrote.state.now = typed.state.now + 8000;
  await wrote.restarts.back();
  assert.deepEqual([wrote.did, wrote.said], [[], ['(I’m back.)']]);
});

// ——— In conversation ———

function talk({ restart, asking = null } = {}) {
  const said = [];
  const answers = [];
  let modelled = 0;
  const assistant = { asking: !!asking, asked: asking, running: false, answer: (value) => answers.push(value), reask: () => answers.push('again'), cancel: () => undefined, confirm: async () => true, inquire: async () => null };
  const entries = [];
  const conversation = createConversation({
    chat: async () => ((modelled += 1), { say: 'Hello.', do: '' }),
    speaker: { say: async (line) => void said.push(line), stop: () => undefined },
    memory: { add: (who, text) => entries.push({ who, text }), take: () => false, current: () => entries.slice(), idleFor: () => null, startNew: () => [] },
    recollections: { keep: async () => undefined, relevant: () => [] },
    knowsYou: () => true,
    commands: { knows: async () => true, risky: async () => false, run: async () => ({ outcome: { ok: true, text: 'Ran.' } }), ...(restart ? { restart } : {}) },
    assistant,
    show: (frame) => frame.phase === 'answer' && said.push(frame.text),
    log: () => undefined
  });
  return { conversation, said, answers, entries, modelled: () => modelled };
}
const fakeRestart = (reply = { ok: true, text: 'Restarting.' }) => {
  const asks = [];
  return { asks, read: restartAsked, ask: (asked) => (asks.push(asked), reply) };
};

test('said or typed, it’s done on their words alone: no model, and nothing else runs it', async () => {
  const restart = fakeRestart();
  const j = talk({ restart });
  await j.conversation.told('restart yourself', { typed: true });
  await j.conversation.told('restart your server');
  assert.deepEqual(restart.asks, [{ what: 'all', anyway: false, by: 'typed' }, { what: 'server', anyway: false, by: 'voice' }]);
  assert.equal(j.modelled(), 0);
  assert.equal(j.said.filter((line) => line === 'Restarting.').length >= 1, true);
  assert.ok(!j.said.includes('Ran.'), 'a matcher that thinks it knows the words never gets them');
});

test('a question of his that’s waiting never takes it for an answer', async () => {
  for (const asking of [{ open: true, label: 'Which profile?' }, { open: false, label: 'Send it?' }]) for (const typed of [true, false]) {
    const restart = fakeRestart({ ok: false, busy: true, text: 'A question of mine is waiting for your answer.' });
    const j = talk({ restart, asking });
    await j.conversation.told('restart yourself', { typed });
    assert.equal(restart.asks.length, 1, `${asking.label} ${typed}`);
    assert.deepEqual(j.answers, ['again'], 'the question stands, and is the last thing said');
    const heard = talk({ restart: fakeRestart({ ok: false, busy: true, text: 'A question of mine is waiting for your answer.' }), asking });
    await heard.conversation.heard('Jester, restart yourself');
    assert.deepEqual(heard.answers, ['again']);
  }
});

/** The real thing: his conversation and restart.js together, with the clock the test's own. */
function whole({ asking = null, running = false, voiceprint = true, phone = false, updating = false, tools = null, model = async () => ({ say: 'Hello.', do: '' }) } = {}) {
  const w = { now: 5_000_000, said: [], did: [], answers: [], modelled: [], entries: [], busy: '', held: null, line: null };
  w.assistant = {
    asking: !!asking, asked: asking, running,
    answer: (value) => (w.answers.push(value), (w.assistant.asking = false)), reask: () => (w.answers.push('asked again'), w.talk.ask(w.assistant.asked.label, { again: true, open: w.assistant.asked.open }), true),
    cancel: () => (w.did.push('task stopped'), (w.assistant.running = false)), confirm: async () => true, inquire: async () => null
  };
  let talk = null;
  w.restarts = createRestarts({
    server: true, busy: () => (w.assistant.asking ? 'A question of mine is waiting for your answer.' : w.busy), asking: () => w.assistant.asking, saying: () => talk.speaking, quiet: () => !talk.replying && !talk.speaking,
    phoneOpen: () => phone, reloadPhone: () => true, updating: () => updating,
    macs: () => [{ id: 'm1', name: 'Desk Mac', line: 1, restarts: true }], restartMac: async () => (w.did.push('mac'), { ok: true }), go: () => w.did.push('server'),
    say: (text, { written }) => talk.announce(text, { written }), now: () => w.now, wait: async (ms) => { await sleep(1); w.now += ms; }
  });
  talk = w.talk = createConversation({
    chat: async ({ text }) => (w.modelled.push(text), model(text)),
    ...(tools ? { brain: { ready: () => true, ask: async (request) => ({ content: [], ...(await tools(request)) }) } } : {}),
    speaker: { say: async (line) => { w.said.push(line); if (w.held) await new Promise((resolve) => (w.line = resolve)); }, stop: () => w.line?.() },
    memory: { add: (who, text) => w.entries.push({ who, text, at: new Date(w.now).toISOString() }), take: () => false, current: (n) => w.entries.slice(n ? -n : 0), idleFor: () => null, startNew: () => [] },
    recollections: { keep: async () => undefined, relevant: () => [] }, knowsYou: () => voiceprint,
    commands: { knows: async () => false, risky: async () => false, run: async () => ({ outcome: { ok: true, text: 'Ran.' } }), restart: { read: (text, context) => w.restarts.read(text, context), callsOff: (text, context) => w.restarts.callsOff(text, context), cancel: () => w.restarts.cancel(), ask: (asked) => w.restarts.ask({ ...asked, device: 'm1' }) } },
    assistant: w.assistant, show: () => undefined, now: () => w.now, log: () => undefined
  });
  /** Said aloud: begun now, heard a second and a half later. */
  w.hear = async (text, more = {}) => {
    const startedAt = w.now;
    w.now += 1500;
    await talk.heard(text, { startedAt, ...more });
    await sleep(2);
  };
  w.settle = async () => { await until(() => !w.restarts.going); await sleep(5); };
  return w;
}

test('with an email waiting for a yes he never asks a second question over it: that one’s asked again, and only “restart anyway” restarts him', async () => {
  const email = { open: false, label: 'Send the email to Professor Lee' };
  const ANYWAY = 'A question of mine is waiting for your answer. Say “restart anyway” to restart all the same.';
  for (const typed of [false, true]) for (const voiceprint of [true, false]) {
    const begun = async () => {
      const w = whole({ asking: email, voiceprint });
      w.say = (text, more) => (typed ? w.talk.told(text, { typed: true }) : w.hear(text, more));
      await w.say(typed ? 'restart yourself' : 'Jester, restart yourself.');
      w.now += 1500;
      return w;
    };
    const how = `${typed ? 'typed' : 'aloud'}, ${voiceprint ? 'a voiceprint' : 'no voiceprint'}`;
    const lines = (w) => w.entries.filter(({ who }) => who === 'jester').map(({ text }) => text);
    const asked = await begun();
    assert.equal(lines(asked).at(-2), ANYWAY, how);
    assert.match(lines(asked).at(-1), /Professor Lee/, 'the last thing said is the question a yes is to');
    // So a yes is the email's, a no too, and neither restarts him.
    await asked.say('Yes.');
    await asked.settle();
    assert.deepEqual([asked.answers, asked.did], [['asked again', true], []], how);
    const no = await begun();
    await no.say('No.');
    await no.settle();
    assert.deepEqual([no.answers, no.did], [['asked again', false], []], how);
    // Said in so many words, he goes, and the email's left there and then: an "okay" to "Restarting…" is nothing to it.
    const anyway = await begun();
    await anyway.say('Restart anyway.', { unsure: true });
    assert.deepEqual(anyway.answers, ['asked again', false], how);
    void anyway.say('Okay.');
    await anyway.settle();
    assert.deepEqual([anyway.answers, anyway.did], [['asked again', false], ['mac', 'server']], how);
  }
  // His own words come back from the room aren't theirs.
  const echo = whole({ asking: email });
  await echo.hear('Jester, restart yourself.');
  await echo.talk.heard('restart anyway', { startedAt: echo.now - 200, unsure: true });
  assert.deepEqual([echo.answers, echo.did], [['asked again'], []]);
});

test('with an email or a purchase waiting, no words about restarting are ever its yes, nor its no', async () => {
  const buy = { open: false, label: 'Buy the ticket for $84' };
  const yeses = ['Yes, please restart.', 'Go ahead and restart.', 'Okay, please restart.', 'Yeah, do it. Restart.', 'Yes, restart it.', 'Yes, restart anyway.', 'Sure, go ahead and restart yourself.', 'Yes, restart yourself.'];
  const noes = ['Don’t restart.', 'Okay, don’t restart then.', 'Never mind the restart.', 'Forget the restart.', 'Cancel the restart.', 'No, don’t restart.'];
  for (const typed of [false, true]) {
    const said = (w, text) => (typed ? w.talk.told(text, { typed: true }) : w.hear(text));
    const how = typed ? 'typed' : 'aloud';
    for (const text of yeses) {
      const w = whole({ asking: buy });
      await said(w, typed ? 'restart yourself' : 'Jester, restart yourself.');
      w.now += 1500;
      await said(w, text);
      await w.settle();
      assert.deepEqual([w.answers.includes(true), w.did], [false, ['mac', 'server']], `${how}: ${text}`);
    }
    for (const text of noes) {
      const w = whole({ asking: buy });
      await said(w, typed ? 'restart yourself' : 'Jester, restart yourself.');
      w.now += 1500;
      await said(w, text);
      await w.settle();
      assert.deepEqual([w.answers, w.did, w.assistant.asking, w.modelled], [['asked again', 'asked again'], [], true, []], `${how}: ${text}`);
    }
    // With nothing said of it before: he says what's in the way, and asks again.
    const first = whole({ asking: buy });
    await said(first, typed ? 'go ahead and restart' : 'Jester, go ahead and restart.');
    await first.settle();
    assert.deepEqual([first.answers, first.did], [['asked again'], []], how);
  }
  assert.equal(agrees('Yes, please restart', 'Send the email to Professor Lee'), false);
  assert.equal(agrees('Yes, please restart it', 'Quit Zoom and open it again'), true, 'that’s Zoom');
  assert.equal(agrees('Yes, go ahead and restart', 'Restart the projector'), true, 'the question’s about it');
  assert.deepEqual([ofRestarting('yes, restart', 'Buy it'), ofRestarting('yes, send it', 'Buy it'), ofRestarting('yes, restart', 'Restart the router')], [true, false, false]);
});

/** An email waiting, "restart yourself" said, and him part-way through what he says to it. */
async function midLine(label = 'Send the email to Professor Lee') {
  const w = whole({ asking: { open: false, label } });
  w.held = true;
  void w.hear('Jester, restart yourself.');
  await until(() => w.line);
  w.now += 2000;
  /** Said over him: heard to be them as it begins, and the words of it after. */
  w.over = async (text) => {
    const startedAt = w.now;
    w.talk.hearing({ startedAt });
    w.now += 500;
    w.talk.hearing({ startedAt, interrupt: true, verified: true, text: text.split(' ').slice(0, 3).join(' ') });
    w.now += 600;
    await sleep(2);
    w.held = null;
    await w.talk.heard(text, { startedAt });
    w.now += 2500;
    await sleep(700);
  };
  return w;
}

test('something else said over what he says of restarting leaves the email, as it would have before: a later “Yes” is no leave to send it', async () => {
  const w = await midLine();
  await w.over('Jester, what’s the weather?');
  assert.deepEqual([w.answers, w.modelled.length], [[false], 1]);
  await w.hear('Yes.');
  assert.deepEqual([w.answers, w.did], [[false], []]);
});

test('“Yes, send it” over what he says of restarting is the email’s; an “okay” or a “no” there is to the line, and the email’s asked about again', async () => {
  const sent = await midLine();
  await sent.over('Yes, send it.');
  assert.deepEqual([sent.answers, sent.did], [[true], []], 'and he doesn’t ask it again over them');
  for (const text of ['Okay.', 'No.', 'Yes.']) {
    const w = await midLine();
    await w.over(text);
    await until(() => w.answers.length);
    assert.deepEqual([w.answers, w.did], [['asked again'], []], text);
    // Asked again, it's the question's.
    w.now += 1500;
    await w.hear('Yes.');
    assert.deepEqual(w.answers, ['asked again', true], text);
  }
});

test('Send tapped while he says how to restart him: the next question can be answered aloud', async () => {
  const w = await midLine();
  // The first of two emails, sent with a tap, and the second asked about.
  w.assistant.answer(true);
  w.held = null;
  w.line();
  await sleep(5);
  w.assistant.asked = { open: false, label: 'Send the email to Sam' };
  w.assistant.asking = true;
  await w.talk.ask('Send the email to Sam');
  await sleep(5);
  w.now += 3000;
  await w.hear('Yes.');
  assert.deepEqual(w.answers, [true, true], 'the first isn’t asked about again, and the second’s yes is heard');
});

test('an email about restarting something isn’t sent by “Yes, please restart”', async () => {
  for (const label of ['Send this email to lee@psu.edu about “Restarting the lab server”', 'Text Sam: can you restart the router?', 'Buy “Restart: A Novel” for $12']) {
    for (const text of ['Yes, please restart.', 'Go ahead and restart.', 'Yes, restart yourself.']) {
      assert.equal(agrees(text, label), false, `${label}: ${text}`);
      for (const typed of [false, true]) {
        const w = whole({ asking: { open: false, label } });
        const said = (words) => (typed ? w.talk.told(words, { typed: true }) : w.hear(words));
        await said('Jester, restart yourself.');
        w.now += 1500;
        await said(text);
        await w.settle();
        assert.deepEqual([w.answers.includes(true), w.did], [false, ['mac', 'server']], `${label}: ${text}`);
      }
    }
    assert.equal(agrees('Yes, go ahead', label), true, label);
  }
  // One that's itself about restarting something is answered so.
  assert.equal(agrees('Yes, please restart', 'Restart the projector'), true);
});

test('his own “restart anyway”, come back late from the room, restarts nothing and leaves the email waiting', async () => {
  const w = whole({ asking: { open: false, label: 'Send the email to Professor Lee' } });
  await w.hear('Jester, restart yourself.');
  await w.talk.heard('restart anyway', { startedAt: w.now - 200, unsure: true });
  await w.settle();
  assert.deepEqual([w.answers, w.did, w.assistant.asking], [['asked again'], [], true]);
});

test('“Yes…” and a breath, just after he’s said how to restart him all the same, isn’t taken for the email’s yes', async () => {
  const w = whole({ asking: { open: false, label: 'Send the email to Professor Lee' } });
  await w.hear('Jester, restart yourself.');
  w.now += 1500;
  const startedAt = w.now;
  w.now += 700;
  await w.talk.paused('Yes.', { startedAt, afterMs: 300 });
  await sleep(5);
  assert.deepEqual(w.answers, ['asked again']);
  // With nothing said of restarting, it is.
  const plain = whole({ asking: { open: false, label: 'Send the email to Professor Lee' } });
  void plain.talk.ask('Send the email to Professor Lee');
  await sleep(5);
  plain.now += 1500;
  await plain.talk.paused('Yes.', { startedAt: plain.now, afterMs: 300 });
  await sleep(5);
  assert.deepEqual(plain.answers, [true]);
  w.now += 900;
  await w.talk.heard('Yes, restart anyway.', { startedAt });
  await w.settle();
  assert.deepEqual([w.answers, w.did], [['asked again', false], ['mac', 'server']]);
});

test('a question he asks again after “restart yourself” is still its turn’s own: answered, that goes on', async () => {
  for (const typed of [false, true]) for (const between of ['restart yourself', 'restart your iPhone app', 'don’t restart']) {
    let answered = null;
    let round = 0;
    const w = whole({ phone: true, tools: async () => ((round += 1) === 1 ? { text: '', calls: [{ id: 'q1', name: 'ask_user', input: { question: 'Which Lee: Professor Lee or Sam Lee?' } }] } : { text: 'Okay, writing to Professor Lee.', calls: [] }) });
    w.assistant.inquire = ({ question }) => {
      Object.assign(w.assistant, { asking: true, asked: { open: true, label: question.replace(/\?$/, '') } });
      void w.talk.ask(w.assistant.asked.label, { open: true });
      return new Promise((resolve) => (answered = resolve));
    };
    w.assistant.answer = (value) => ((w.assistant.asking = false), (w.assistant.asked = null), answered(value));
    const said = (text) => (typed ? w.talk.told(text, { typed: true }) : w.hear(text));
    void said(typed ? 'email Lee for an extension' : 'Jester, email Lee for an extension.');
    await until(() => w.assistant.asking);
    await sleep(5);
    w.now += 1500;
    if (between === 'don’t restart') {
      await said(typed ? 'restart yourself' : 'Jester, restart yourself.');
      w.now += 1500;
    }
    await said(typed ? between : `Jester, ${between}.`);
    assert.match(w.entries.at(-1).text, /Which Lee/, `${between}: asked again`);
    w.now += 1500;
    void said('Professor Lee.');
    await until(() => w.entries.at(-1).text === 'Okay, writing to Professor Lee.', 1500).catch(() => assert.fail(`${typed ? 'typed' : 'aloud'}, ${between}: ${JSON.stringify(w.entries.map(({ text }) => text))}`));
  }
});

test('“Yes, restart yourself” to “Still want me to restart?” is a yes, however it’s put', async () => {
  for (const said of ['Yes, restart yourself.', 'Yes, please restart yourself.', 'Go ahead and restart yourself.', 'Restart yourself.', 'Yes. Restart Jester.']) {
    const w = whole({ running: true });
    w.busy = 'I’m in the middle of a task on Desk Mac.';
    await w.hear('Jester, restart yourself.');
    w.now += 1500;
    await w.hear(said);
    await w.settle();
    assert.deepEqual(w.did, ['mac', 'server'], said);
  }
});

test('“No, restart your server” puts right what he’s just said he’d do; a plain “no” calls it off', async () => {
  for (const [first, then, did] of [['restart your app', 'No, restart your server.', ['server']], ['restart your app', 'No, your server.', ['server']], ['restart your server', 'Wait, restart yourself.', ['mac', 'server']], ['restart your app', 'No, don’t restart.', []], ['restart your server', 'No, wait.', []]]) {
    const w = whole();
    void w.hear(`Jester, ${first}.`);
    await until(() => w.restarts.going);
    void w.talk.heard(then, { startedAt: w.now });
    await w.settle();
    assert.deepEqual(w.did, did, `${first} … ${then}`);
  }
  assert.deepEqual([putRight('no, restart your server'), putRight('no, your server'), putRight('no, your server', { short: true }), putRight('no'), putRight('no, don’t restart your server')], [{ what: 'server', anyway: false }, null, { what: 'server', anyway: false }, null, null]);
});

test('a tap on Send, or on a card’s Yes or No, is always that question’s, whatever he’s just said', async () => {
  // He asked about restarting; then the task he's at asked something of its own, with buttons.
  for (const [tap, value] of [['Yes', true], ['No', false]]) {
    const w = whole({ running: true });
    w.busy = 'I’m in the middle of a task on Desk Mac.';
    await w.hear('Jester, restart yourself.');
    assert.match(w.said.at(-1), /Still want me to restart\?$/);
    Object.assign(w.assistant, { asking: true, asked: { open: false, label: 'Submit Homework 6 on Canvas' } });
    await w.talk.told(tap, { typed: true });
    await w.settle();
    assert.deepEqual([w.answers, w.did], [[value], []], tap);
  }
  // A restart on its way, asked for by a button: "No" to the question is no word to him about that.
  const going = whole({ asking: { open: false, label: 'Buy the ticket for $84' } });
  going.restarts.ask({ what: 'server', by: 'button', anyway: true });
  await going.talk.told('No', { typed: true });
  await going.settle();
  assert.deepEqual([going.answers, going.did], [[false], ['server']]);
});

test('whatever he answers a restart with, a question that’s waiting is asked again after it: an “okay” is never to the wrong one', async () => {
  const buy = { open: false, label: 'Buy the ticket for $84' };
  // Nothing's lost by the iPhone's page starting again, so it's done; and the question's still there.
  const phone = whole({ asking: buy, phone: true });
  await phone.hear('Jester, restart your iPhone app.');
  assert.deepEqual([phone.said.at(-2), phone.answers], ['Restarting the app on your iPhone.', ['asked again']]);
  assert.match(phone.said.at(-1), /ticket/);
  // Half way through an update he won't.
  const updating = whole({ asking: buy, updating: true });
  await updating.hear('Jester, restart yourself.');
  assert.match(updating.said.at(-2), /part way through updating/);
  assert.deepEqual(updating.answers, ['asked again']);
  // An "okay" begun before it's been asked again is to what he'd just said.
  const early = whole({ asking: buy, updating: true });
  early.held = true;
  const turn = early.talk.heard('Jester, restart yourself.', { startedAt: early.now });
  await until(() => early.said.length);
  const startedAt = (early.now += 400);
  early.held = null;
  early.line();
  await early.talk.heard('Okay.', { startedAt, unsure: true });
  await turn;
  assert.ok(!early.answers.includes(true), 'nothing bought');
});

test('“stop” while he’s in the middle of something is to that; “never mind” is only to the restart', async () => {
  for (const said of ['Stop.', 'Jester, stop.', 'Stop it.', 'Cancel.', 'No, stop!', 'Just stop.']) {
    const w = whole({ running: true });
    w.busy = 'I’m in the middle of a task on Desk Mac.';
    await w.hear('Jester, restart yourself.');
    w.now += 1500;
    await w.hear(said);
    assert.deepEqual(w.did, ['task stopped'], said);
  }
  const no = whole({ running: true });
  no.busy = 'I’m in the middle of a task on Desk Mac.';
  await no.hear('Jester, restart yourself.');
  no.now += 1500;
  await no.hear('Never mind.');
  assert.deepEqual([no.did, no.said.at(-1)], [[], 'Okay, I won’t.']);
  // On his way out of the middle of it.
  for (const [said, did, line] of [['Never mind.', [], 'Okay, I won’t restart.'], ['No, stop.', ['task stopped'], 'Okay, I’ve stopped that, and I won’t restart.']]) {
    const w = whole({ running: true });
    w.busy = 'I’m in the middle of a task on Desk Mac.';
    await w.hear('Jester, restart yourself.');
    w.now += 1500;
    await w.hear('Yes.');
    void w.talk.heard(said, { startedAt: w.now });
    await w.settle();
    assert.deepEqual([w.did, w.said.at(-1)], [did, line], said);
  }
});

test('an answer asked for in the same breath is given before he goes, and all of it', async () => {
  assert.equal(besidesRestarting('You have four things this week. The first is chemistry at 9. Sure! Restarting now, be right back.'), 'You have four things this week. The first is chemistry at 9.');
  for (const only of ['Sure.', 'Okay, restarting.', 'On it! I’ll be back in a moment.', '']) assert.equal(besidesRestarting(only), '', only);
  for (const typed of [false, true]) {
    const w = whole({ tools: async () => ({ text: 'You have four things this week. The last is the lab on Friday.', calls: [{ id: 'c1', name: 'restart_jester', input: { what: 'server' } }] }) });
    if (typed) await w.talk.told('What’s on this week? And then restart yourself.', { typed: true });
    else await w.hear('Jester, what’s on this week? And then restart yourself.');
    await w.settle();
    assert.equal(w.entries.at(-1).text, 'You have four things this week. The last is the lab on Friday. Restarting my server. I’ll be back in about 20 seconds.');
    assert.deepEqual(w.did, ['server']);
  }
});

test('“do it anyway” to what he asks later is the answer to that', async () => {
  const w = whole({ running: true });
  w.busy = 'I’m in the middle of a task on Desk Mac.';
  await w.hear('Jester, restart yourself.');
  w.now += 30_000;
  Object.assign(w.assistant, { asking: true, asked: { open: false, label: 'This site isn’t secure. Continue' } });
  w.talk.ask('This site isn’t secure. Continue', {});
  await sleep(2);
  w.now += 3000;
  await w.hear('Yes, do it anyway.');
  assert.deepEqual([w.answers, w.did], [[true], []]);
});

test('an answer that only sounds like him is still heard: “Yes, restart anyway.” in a voice he’s unsure of', async () => {
  for (const said of ['Yes, restart anyway.', 'Restart anyway.', 'Yes, I still want you to.', 'Just restart it anyway.']) {
    const w = whole({ running: true });
    w.busy = 'I’m in the middle of a task on Desk Mac.';
    await w.hear('Jester, restart yourself.');
    w.now += 300;
    await w.hear(said, { unsure: true });
    await w.settle();
    assert.deepEqual(w.did, ['mac', 'server'], said);
  }
});

test('“Restarting…”, “no, stop”: he doesn’t, and says so, said over him or after, or typed', async () => {
  for (const said of ['No, stop.', 'Never mind.', 'No wait, don’t.', 'Jester, don’t restart.']) {
    const w = whole();
    await w.hear('Jester, restart yourself.');
    assert.equal(w.restarts.going, true);
    void w.talk.heard(said, { startedAt: w.now });
    await w.settle();
    assert.deepEqual([w.did, w.said.at(-1)], [[], 'Okay, I won’t restart.'], said);
  }
  const over = whole();
  over.held = true;
  const asked = over.talk.heard('Jester, restart yourself.', { startedAt: over.now });
  await until(() => over.said.length);
  over.held = null;
  over.now += 600;
  over.talk.hearing({ startedAt: over.now, interrupt: true, verified: true, text: 'No stop' });
  await over.talk.heard('No, stop.', { startedAt: over.now });
  await asked;
  await over.settle();
  assert.deepEqual([over.did, over.said.at(-1)], [[], 'Okay, I won’t restart.']);
  const typed = whole();
  await typed.talk.told('restart your server', { typed: true });
  await typed.talk.told('never mind', { typed: true });
  await typed.settle();
  assert.deepEqual(typed.did, []);
});

test('about him, to somebody else; another server, this app, both timers: his model has those', async () => {
  for (const said of ['You should restart Jester.', 'Jester, restart this app.', 'Jester, restart both.', 'Jester, restart the server.']) {
    const w = whole();
    await w.hear(said);
    await w.settle();
    assert.deepEqual([w.did, w.modelled.length], [[], 1], said);
  }
  // Just after he's spoken, with no name: his, or whoever else is in the room's.
  const w = whole();
  await w.hear('Jester, hello.');
  w.now += 2000;
  await w.hear('You should restart your app.');
  assert.deepEqual(w.did, []);
  w.now += 2000;
  await w.hear('Restart yourself.');
  await w.settle();
  assert.deepEqual(w.did, ['mac', 'server']);
});

test('his own tool: only on the user’s own words, never for a time, and only in their conversation', async () => {
  const asks = [];
  const kit = createTools({ restart: (asked) => (asks.push(asked), { ok: true, text: 'Restarting my server.' }) });
  assert.ok(kit.defs({}, { internal: true }).some(({ name }) => name === 'restart_jester'));
  assert.ok(!createTools({}).defs({}, { internal: true }).some(({ name }) => name === 'restart_jester'), 'another app’s, or Hermes’s, hasn’t got it');
  assert.deepEqual(await kit.call('restart_jester', { what: 'server' }, { said: 'your server feels slow, give it a reboot would you' }), { ok: true, text: 'Restarting my server.', say: 'Restarting my server.' });
  assert.match((await kit.call('restart_jester', { what: 'all' }, { said: 'read me that page' })).text, /didn’t ask for it/);
  assert.match((await kit.call('restart_jester', { what: 'all' }, { said: 'yes', last: 'Want me to read it?' })).text, /didn’t ask for it/, 'a yes to something else');
  assert.equal((await kit.call('restart_jester', { what: 'all' }, { said: 'yes please', last: 'Things are slow. Want me to restart?' })).ok, true);
  assert.match((await kit.call('restart_jester', { what: 'all' }, { said: 'no, don’t restart' })).text, /said not to/);
  assert.equal(showsWork('restart_jester'), false, 'no card for it: he says how it went');
  assert.equal(toolItem('restart_jester', { what: 'all' }, { ok: false, text: 'No.' }) || null, null);
  assert.match((await kit.call('restart_jester', { what: 'all' }, { said: 'restart yourself at 9 pm' })).text, /at a time/);
  assert.match((await kit.call('restart_jester', { what: 'mac mini' }, { said: 'restart' })).text, /must be one of/);
  assert.deepEqual(asks, [{ what: 'server', anyway: false }, { what: 'all', anyway: false }]);
});

// ——— The Mac and his server, over a real socket ———

test('from the Mac’s menu bar his server is asked, and says whether it will; and it asks the Mac’s app the same way', async (t) => {
  const KEY = 'restart-link-test-key-0123';
  const asked = [];
  const got = [];
  let busy = true;
  const hands = createRemoteHands({ onRestart: ({ anyway }, computer) => (asked.push([anyway, computer.name]), busy && !anyway ? { ok: false, busy: true, text: 'I’m in the middle of a task.' } : { ok: true, text: 'Restarting my server.' }) });
  const gateway = createWebGateway({
    key: KEY, port: 0, onMessage: async () => null, onStorage: async () => null,
    onConnect: (client) => client.role === 'mac' && hands.join(client), onClose: (client) => hands.leave(client), onOther: (client, frame) => hands.frame(client, frame)
  });
  const port = await gateway.ready;
  let knows = true;
  const link = createCloudLink({
    link: parseCloudLink(`http://127.0.0.1:${port}/?key=${KEY}`), device: { id: 'mac-one', name: 'Desk Mac' }, onVoice: () => undefined, onPlay: () => undefined, handsState: () => ({ running: false, asking: false, abilities: { restarts: true } }), idleSeconds: () => 1,
    onHands: async (frame) => {
      if (frame.op === 'restart' && knows) return { ok: true };
      throw new Error(`Not something the Mac does: ${frame.op}`);
    },
    onFrame: (frame) => got.push(frame)
  });
  t.after(() => (link.close(), gateway.close()));
  await until(() => hands.connected && hands.list()[0].abilities.restarts);
  link.send({ t: 'restart' });
  await until(() => got.length === 1);
  assert.deepEqual(got[0], { t: 'restart-reply', ok: false, busy: true, text: 'I’m in the middle of a task.' });
  link.send({ t: 'restart', anyway: true });
  await until(() => got.length === 2);
  assert.equal(got[1].ok, true);
  assert.deepEqual(asked, [[false, 'Desk Mac'], [true, 'Desk Mac']]);
  gateway.broadcast({ t: 'restarting' });
  await until(() => got.length === 3);
  assert.deepEqual(got[2], { t: 'restarting' });
  assert.deepEqual(await hands.restart('mac-one'), { ok: true, text: '' });
  knows = false;
  assert.match((await hands.restart('mac-one')).text, /older version/);
  assert.match((await hands.restart('nobody')).text, /isn’t connected/);
});

test('the menu bar has his server’s only when there is one, and says when it can’t be reached', () => {
  const settings = mergeSettings({ enabled: true });
  const ids = (server) => trayModel({ engine: { state: 'running' }, settings, server }).items.filter(({ id }) => /^restart/.test(id || '')).map(({ id, label, enabled }) => [id, label, enabled !== false]);
  assert.deepEqual(ids(null), [['restart', 'Restart Jester', true]]);
  assert.deepEqual(ids({ connected: true }), [['restart', 'Restart Jester', true], ['restart-server', 'Restart Jester’s Server', true]]);
  assert.deepEqual(ids({ connected: false })[1], ['restart-server', 'Restart Jester’s Server — can’t reach it', false]);
});

// ——— Settings’ buttons ———

function row(answers, { up = true, reached = null, boot = '', askMs } = {}) {
  const state = { now: 0, up, reached, boot, asks: [], look: null };
  const button = { disabled: false, textContent: '' };
  const words = { textContent: '' };
  const made = createRestartRow({
    button, words, idle: () => 'About 20 seconds.', ask: async (more) => (state.asks.push(more), answers.shift()), up: () => state.up, ...(reached === null ? {} : { reached: () => state.reached }), who: () => 'His server', which: () => state.boot, askMs, after: (fn, ms) => (ms === askMs ? setTimeout(fn, ms) : null),
    now: () => state.now, every: (fn) => ((state.look = fn), 1), stop: () => (state.look = null)
  });
  made.draw();
  /** Time goes by with the page looking as it does, or all at once: the phone was locked. */
  const pass = (ms) => {
    for (let left = ms; left > 0; left -= 1000) (state.now += Math.min(left, 1000)), state.look?.();
  };
  return { made, button, words, state, pass, asleep: (ms) => ((state.now += ms), state.look?.()) };
}

test('the button: restarting, gone, back; and it can be pressed again', async () => {
  const r = row([{ ok: true }]);
  assert.deepEqual([r.button.textContent, r.words.textContent], ['Restart', 'About 20 seconds.']);
  await r.made.click();
  assert.deepEqual([r.button.textContent, r.button.disabled], ['Restarting…', true]);
  r.state.up = false;
  r.pass(1000);
  assert.equal(r.words.textContent, 'His server is starting again…');
  r.pass(80_000);
  assert.match(r.words.textContent, /hasn’t come back yet/);
  r.state.up = true;
  r.pass(1000);
  assert.deepEqual([r.words.textContent, r.button.textContent, r.button.disabled], ['Restarted just now.', 'Restart', false]);
  r.made.draw();
  assert.equal(r.words.textContent, 'Restarted just now.', 'drawn again, what it came to stays');
  r.state.now += 95_000;
  r.made.draw();
  assert.equal(r.words.textContent, 'About 20 seconds.', 'but not for ever');
});

test('the button: busy, it offers to go anyway; never going is said', async () => {
  const r = row([{ ok: false, busy: true, text: 'I’m in the middle of a task.' }, { ok: true }]);
  await r.made.click();
  assert.deepEqual([r.button.textContent, r.words.textContent, r.button.disabled], ['Restart anyway', 'I’m in the middle of a task.', false]);
  await r.made.click();
  assert.deepEqual(r.state.asks, [{ anyway: false }, { anyway: true }]);
  assert.equal(r.made.state, 'going');
  r.pass(46_000);
  assert.equal(r.words.textContent, 'His server didn’t restart. Try it again.');
  const later = row([{ ok: false, busy: true, text: 'Busy.' }, { ok: false, text: 'No.' }]);
  await later.made.click();
  later.state.now += 61_000;
  await later.made.click();
  assert.deepEqual(later.state.asks.at(-1), { anyway: false }, 'a minute on, it’s asked as new');
  assert.equal(later.words.textContent, 'No.');
  const down = row([], { up: false });
  await down.made.click();
  assert.deepEqual([down.state.asks.length, down.words.textContent], [0, 'His server can’t be reached right now.']);
  down.state.up = true;
  down.made.draw();
  assert.equal(down.words.textContent, 'About 20 seconds.', 'reached again, it isn’t so');
});

test('the button: with no answer back, it’s “restarted” only if another start of him is what came back', async () => {
  // The line was dead, and the ask never left the phone.
  const lost = row([undefined], { boot: 'one' });
  await lost.made.click();
  lost.state.up = false;
  lost.pass(1000);
  lost.state.up = true;
  for (let i = 0; i < 5; i += 1) lost.pass(400);
  assert.deepEqual([lost.words.textContent, lost.button.disabled], ['That didn’t reach him. Try it again.', false]);
  // It got there, and the answer was lost with the line.
  const went = row([undefined], { boot: 'one' });
  await went.made.click();
  went.state.up = false;
  went.pass(1000);
  Object.assign(went.state, { up: true, boot: 'two' });
  went.pass(400);
  assert.equal(went.words.textContent, 'Restarted just now.');
  // Nothing to tell one start from the next by (the Mac's): it isn't claimed.
  const mac = row([undefined]);
  await mac.made.click();
  assert.equal(mac.words.textContent, 'That didn’t reach him. Try it again.');
  // His line dropping and coming back, he having said he would and not gone, isn't a restart either.
  const blip = row([{ ok: true }], { boot: 'one' });
  await blip.made.click();
  blip.state.up = false;
  blip.pass(1000);
  blip.state.up = true;
  blip.pass(1000);
  assert.equal(blip.made.state, 'going');
  blip.pass(46_000);
  assert.equal(blip.words.textContent, 'His server didn’t restart. Try it again.');
  // No answer at all, on a line that looks open: not waited for for ever.
  const silent = row([new Promise(() => undefined)], { boot: 'one', askMs: 20 });
  await silent.made.click();
  silent.pass(46_000);
  assert.equal(silent.words.textContent, 'That didn’t reach him. Try it again.');
});

test('the button: back, and which start of him it is not said yet, it waits to be told', async () => {
  const r = row([{ ok: true }], { boot: 'one' });
  await r.made.click();
  r.state.up = false;
  r.pass(47_000);
  // His line's open again, its welcome a moment behind.
  Object.assign(r.state, { up: true, boot: '' });
  r.pass(400);
  assert.equal(r.made.state, 'going');
  r.state.boot = 'two';
  r.pass(400);
  assert.equal(r.words.textContent, 'Restarted just now.');
  // Gone and back between two looks, it's still another start of him.
  const quick = row([{ ok: true }], { boot: 'one' });
  await quick.made.click();
  quick.state.boot = 'two';
  quick.pass(400);
  assert.equal(quick.words.textContent, 'Restarted just now.');
});

test('the button: the phone locked while he restarts isn’t time he took, and what came back meanwhile counts', async () => {
  // Picked up again a minute later, before its line's even noticed to have dropped.
  const r = row([{ ok: true }], { boot: 'one' });
  await r.made.click();
  r.asleep(70_000);
  assert.equal(r.button.textContent, 'Restarting…');
  r.state.boot = 'two';
  r.pass(1000);
  assert.equal(r.words.textContent, 'Restarted just now.', 'another start of him, though he was never seen to go');
  // And one that really never went is still said not to have, once it's had its time awake.
  const never = row([{ ok: true }], { boot: 'one' });
  await never.made.click();
  never.asleep(70_000);
  never.pass(46_000);
  assert.match(never.words.textContent, /didn’t restart/);
});

test('the Mac’s button isn’t asked with his server out of reach, which is how it’s asked', async () => {
  const r = row([], { reached: false });
  await r.made.click();
  assert.deepEqual([r.state.asks.length, r.words.textContent], [0, 'His server can’t be reached right now.']);
  r.state.reached = true;
  r.made.draw();
  assert.equal(r.words.textContent, 'About 20 seconds.');
});

// ——— His page, in the iPhone app and the Mac's window ———

const SHIM = fs.readFileSync(path.join(here, '../desktop/src/web/shim.js'), 'utf8');
function page({ agent = 'Mozilla/5.0 (iPhone) JesterPhone/1.4', typed = '', kept = null } = {}) {
  const sockets = [];
  const store = new Map(kept ? [['jesterRestarted', kept]] : []);
  const storage = { getItem: (key) => store.get(key) ?? null, setItem: (key, value) => void store.set(key, String(value)), removeItem: (key) => void store.delete(key) };
  const seen = { reloads: 0 };
  const text = { tagName: 'TEXTAREA', value: typed };
  const heard = { input: [], change: [], submit: [] };
  const timers = [];
  const slow = [];
  const events = [];
  const clock = { ahead: 0 };
  const html = { dataset: {}, classList: { add() {}, contains: () => false } };
  const world = {
    WebSocket: class { constructor() { this.sent = []; sockets.push(this); } send(text) { this.sent.push(JSON.parse(text)); } close() {} },
    CustomEvent: class { constructor(type, more) { Object.assign(this, { type, ...more }); } },
    navigator: { userAgent: agent, mediaDevices: {} }, location: { protocol: 'https:', host: 'x', reload: () => (seen.reloads += 1) },
    document: { documentElement: html, visibilityState: 'visible', activeElement: null, addEventListener: (type, fn) => heard[type]?.push(fn), dispatchEvent: (event) => events.push(event), getElementById: (id) => (id === 'text' ? text : null), querySelector: () => null, querySelectorAll: () => [], hasFocus: () => true, body: { append() {} } },
    localStorage: storage, sessionStorage: storage, addEventListener() {}, removeEventListener() {}, dispatchEvent() {}, matchMedia: () => ({ matches: false, addEventListener() {} }), screen: { width: 390, height: 844 },
    crypto: globalThis.crypto, btoa, Intl, setTimeout: (fn, ms) => (ms === 2000 ? timers.push(fn) : ms === 10_000 ? slow.push(fn) : (fn(), 0)), clearTimeout() {}, setInterval: () => 0, clearInterval() {}, console, Event, URL, Blob, Audio: class { play() { return Promise.resolve(); } pause() {} addEventListener() {} setAttribute() {} }, Date: class extends Date { static now() { return Date.now() + clock.ahead; } }, JSON
  };
  world.globalThis = world.window = world.self = world;
  world.jesterHome = { current: 'settings/general', chat: null };
  vm.runInNewContext(SHIM, world);
  const say = (frame) => sockets.at(-1).onmessage({ data: JSON.stringify(frame) });
  sockets[0].onopen();
  say({ t: 'welcome', build: { commit: 'aaaaaaa' } });
  return { world, say, sockets, seen, store, html, text, events, clock, typeIn: (field) => heard.input.forEach((fn) => fn({ target: field })), leave: (field) => heard.change.forEach((fn) => fn({ target: field })), submit: (form) => (heard.submit.forEach((fn) => fn({ target: form })), slow.splice(0).forEach((fn) => fn())), later: () => timers.splice(0).forEach((fn) => fn()), gone: () => sockets.at(-1).onclose(), here: () => sockets.at(-1).onopen(), drop() { sockets.at(-1).onclose(); sockets.at(-1).onopen(); } };
}

test('back from a restart on a newer version, his page in the app starts again too, on the screen it was on', () => {
  const p = page();
  p.say({ t: 'restarting' });
  assert.equal(p.html.dataset.restarting, 'yes');
  p.drop();
  p.say({ t: 'welcome', build: { commit: 'bbbbbbb' } });
  assert.equal(p.seen.reloads, 1);
  assert.equal(p.html.dataset.restarting, undefined);
  const kept = JSON.parse(p.store.get('jesterRestarted'));
  assert.deepEqual([kept.newer, kept.server, kept.screen], [true, true, 'settings/general']);
  const next = page({ kept: p.store.get('jesterRestarted') });
  assert.deepEqual({ ...next.world.jesterWeb.restarted }, { newer: true, server: true, screen: 'settings/general', chat: null });
  assert.equal(next.store.has('jesterRestarted'), false, 'once');
});

test('it stays as it is on the same version, in a browser, with something typed, or when nobody asked', () => {
  const back = (p, commit, fresh) => (p.say({ t: 'restarting', ...(fresh ? { fresh } : {}) }), p.drop(), p.say({ t: 'welcome', build: { commit } }), p.seen.reloads);
  assert.equal(back(page(), 'aaaaaaa'), 0, 'the same version');
  assert.equal(back(page(), 'aaaaaaa', true), 1, 'all of him was asked for');
  assert.equal(back(page({ agent: 'Mozilla/5.0 (Macintosh) Safari/605' }), 'bbbbbbb', true), 0, 'a browser would ask for the mic again');
  assert.equal(back(page({ typed: 'half a message' }), 'bbbbbbb', true), 0, 'nothing typed is lost');
  const unasked = page();
  unasked.drop();
  unasked.say({ t: 'welcome', build: { commit: 'bbbbbbb' } });
  assert.equal(unasked.seen.reloads, 0, 'an update of his own isn’t theirs to notice');
  const told = page();
  told.say({ t: 'restart-page' });
  assert.equal(told.seen.reloads, 1);
  assert.equal(JSON.parse(told.store.get('jesterRestarted')).server, false, 'only this page: his server never stopped');
});

test('nothing half written is lost to it, wherever it is: the page waits for it to be sent or saved', () => {
  const back = (p) => (p.say({ t: 'restarting', fresh: true }), p.drop(), p.say({ t: 'welcome', build: { commit: 'bbbbbbb' } }), p.seen.reloads);
  // A form in Settings, typed in and left.
  const form = page();
  const field = { tagName: 'TEXTAREA', value: 'TOKEN=half' };
  form.typeIn(field);
  assert.equal(back(form), 0);
  form.later();
  assert.equal(form.seen.reloads, 0);
  field.value = '';
  form.later();
  assert.equal(form.seen.reloads, 1, 'added, it’s emptied, and then the page starts again');
  // An email's box says for itself: saved, what's in it is his server's too.
  const mail = page();
  mail.typeIn({ tagName: 'TEXTAREA', value: 'Hi Sam, Friday works.', closest: () => ({}) });
  mail.world.jesterHome.unsaved = true;
  assert.equal(back(mail), 0);
  mail.world.jesterHome.unsaved = false;
  mail.later();
  assert.equal(mail.seen.reloads, 1);
});

test('a box that’s saved keeps its words, and holds nothing up: this device’s name, a form that’s been sent, one left half an hour ago', () => {
  const named = page();
  const name = { tagName: 'INPUT', type: 'text', value: 'Krish’s iPhone' };
  named.typeIn(name);
  named.say({ t: 'restart-page' });
  assert.equal(named.seen.reloads, 0, 'being typed');
  named.leave(name);
  named.later();
  assert.equal(named.seen.reloads, 1, 'saved as it was left');
  const sent = page();
  const form = {};
  const place = { tagName: 'INPUT', type: 'text', value: 'State College', form };
  sent.typeIn(place);
  sent.leave(place);
  sent.say({ t: 'restart-page' });
  assert.equal(sent.seen.reloads, 0, 'in a form, it isn’t kept until that’s sent');
  sent.submit(form);
  sent.later();
  assert.equal(sent.seen.reloads, 0, 'its answer’s still to come');
  sent.clock.ahead = 11_000;
  sent.later();
  assert.equal(sent.seen.reloads, 1);
  // Refused, it says why, with what was typed left to be put right: that's still to be sent.
  const refused = page();
  const alert = { textContent: 'It wasn’t added.' };
  const plugin = { querySelectorAll: () => [alert] };
  refused.typeIn({ tagName: 'INPUT', type: 'text', value: 'Home Assistant', form: plugin });
  refused.submit(plugin);
  refused.clock.ahead = 60_000;
  refused.say({ t: 'restart-page' });
  assert.equal(refused.seen.reloads, 0);
  alert.textContent = '';
  refused.later();
  assert.equal(refused.seen.reloads, 1);
  const old = page();
  old.typeIn({ tagName: 'INPUT', type: 'text', value: 'half a key', form });
  old.clock.ahead = 31 * 60_000;
  old.say({ t: 'restart-page' });
  assert.equal(old.seen.reloads, 1);
  // Asked for, and not done: why.
  const kept = page({ typed: 'half a message' });
  kept.say({ t: 'restart-page' });
  for (let i = 0; i < 70; i += 1) kept.later();
  assert.deepEqual([kept.seen.reloads, kept.events.map(({ type, detail }) => [type, detail])], [0, [['jester/page-kept', 'typed']]]);
});

test('it never starts again with his server out of reach, nor with anything still to go to him', () => {
  const p = page({ typed: 'Remind me to email Professor Lee at 6' });
  p.say({ t: 'restarting', fresh: true });
  p.drop();
  p.say({ t: 'welcome', build: { commit: 'aaaaaaa' }, boot: 'two' });
  p.gone();
  // Sent while the line’s down: kept for when it’s back.
  void p.world.chrome.runtime.sendMessage({ type: 'jester/talk-type', text: p.text.value });
  p.text.value = '';
  for (let i = 0; i < 100; i += 1) p.later();
  assert.equal(p.seen.reloads, 0);
  p.here();
  assert.ok(p.sockets.at(-1).sent.some((frame) => frame.message?.type === 'jester/talk-type'));
  p.later();
  assert.equal(p.seen.reloads, 1);
});

test('asked to restart him with his server out of reach, it isn’t kept to be done minutes later', async () => {
  const p = page();
  p.gone();
  assert.equal(await p.world.chrome.runtime.sendMessage({ type: 'jester/desktop-restart', what: 'mac' }), undefined);
  p.here();
  assert.ok(!p.sockets.at(-1).sent.some((frame) => frame.message?.type === 'jester/desktop-restart'));
});

test('a chat being read is opened again where it was', () => {
  const p = page();
  Object.assign(p.world.jesterHome, { current: 'chat', chat: { id: 'c7', at: 420 } });
  p.say({ t: 'restart-page' });
  const next = page({ kept: p.store.get('jesterRestarted') });
  assert.deepEqual({ ...next.world.jesterWeb.restarted, chat: { ...next.world.jesterWeb.restarted.chat } }, { newer: false, server: false, screen: 'chat', chat: { id: 'c7', at: 420 } });
});

test('his page says whether they took it up, or only its line came back', () => {
  const p = page();
  const claims = () => p.sockets.flatMap(({ sent }) => sent).filter(({ t }) => t === 'voice-claim');
  p.world.jesterWeb.claim();
  p.drop();
  p.gone();
  p.world.jesterWeb.claim();
  p.here();
  // Said again with how long ago: tapped with his server out of reach, or down a line nobody knew was dead, it still counts.
  assert.deepEqual(claims().map(({ ago, ...claim }) => [claim, ago === undefined ? ago : ago < 1000]), [[{ t: 'voice-claim' }, undefined], [{ t: 'voice-claim', again: true }, true], [{ t: 'voice-claim', again: true }, true]]);
});

test('his page knows one start of him from the next', () => {
  const p = page();
  p.say({ t: 'welcome', build: { commit: 'aaaaaaa' }, boot: 'one' });
  assert.equal(p.world.jesterWeb.boot, 'one');
  p.drop();
  assert.equal(p.world.jesterWeb.boot, '', 'not known until he says');
  p.say({ t: 'welcome', build: { commit: 'aaaaaaa' }, boot: 'two' });
  assert.equal(p.world.jesterWeb.boot, 'two');
});

// ——— Frozen ———

test('the process beside him: heard from, it leaves him alone; silent long enough, he’s ended; and it goes with him', async () => {
  const { PassThrough } = await import('node:stream');
  const input = new PassThrough();
  let ended = 0;
  let left = 0;
  watchOver({ input, beatMs: 20, misses: 4, end: () => (ended += 1), exit: () => (left += 1) });
  for (let i = 0; i < 12; i += 1) {
    input.write('.');
    await sleep(15);
  }
  assert.equal(ended, 0);
  await until(() => ended);
  assert.deepEqual([ended, left], [1, 1]);
  const other = new PassThrough();
  let gone = 0;
  watchOver({ input: other, beatMs: 20, misses: 4, end: () => assert.fail('he only quit'), exit: () => (gone += 1) });
  other.end();
  await until(() => gone);
});

test('for real: a process that stops answering is ended by it, and one that’s only busy for a moment isn’t', async () => {
  const module = path.join(here, '../desktop/src/main/server-watchdog.js');
  const run = (body) => spawn(process.execPath, ['--input-type=module', '-e', `import { startWatchdog } from ${JSON.stringify(`file://${module}`)}; startWatchdog({ beatMs: 100, misses: 12 }); ${body}`], { stdio: ['ignore', 'pipe', 'ignore'] });
  const frozen = run('setTimeout(() => { for (;;); }, 700);');
  const killed = new Promise((resolve) => frozen.on('exit', (code, signal) => resolve(signal)));
  const busy = run('setTimeout(() => { const until = Date.now() + 400; while (Date.now() < until); }, 500); setTimeout(() => process.exit(7), 3500);');
  const exited = new Promise((resolve) => busy.on('exit', (code) => resolve(code)));
  assert.deepEqual(await Promise.all([killed, exited]), ['SIGKILL', 7]);
});

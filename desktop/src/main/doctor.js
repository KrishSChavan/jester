/**
 * His checkup (the user, 2026-12-17, after Freefall's `doctor`): "check everything" across his server, the Mac, the
 * iPhone and Chrome, in plain words, with exactly how to fix what's wrong: the System Settings pane to open, the
 * setting to change.
 *
 * Run three ways:
 *   - asked aloud ("check everything", "run a checkup", "is everything working": voice-commands.js CHECKUP), or with
 *     Settings › General › Check everything: everything, each saved model asked the tiniest thing (PING_TOKENS, a short
 *     timeout, once a run);
 *   - silently, a minute after every start: only what costs nothing (a key there, a provider's front door reachable,
 *     as model-client.js preconnect opens it), and only what's broken is told;
 *   - on his server, a Mac's own part (permissions, the input helper, the mic, Chrome, its voice) is asked of it over
 *     the link (remote-hands.js op 'checkup', main.js handsAsked), as soon as it links and with every checkup.
 *
 * Never a key's value: a model is named by its provider and model, and a key is "saved" or "missing".
 *
 * A finding: { area: 'server'|'mac'|'phone'|'chrome'|'here', id, name, ok, text, fix?, minor? }. `minor`: worth
 * knowing, not broken (no Mac linked right now, Chrome not open): in the full checkup, never in the silent one.
 */

import { parseCommand } from './voice-commands.js';
import { allowedIn, missingFor, PERMISSIONS } from './permission-list.js';
import { normalizeModelConfig, preconnect, requestModel } from '../../../jester-extension/src/background/model-client.js';

/** A model's tiny question is given this long. */
export const PING_MS = 8000;
/**
 * The most a model's tiny question may write: OpenAI's Responses API turns away anything under 16 (a 400), and
 * `{"ok":true}` fits in it. A Claude that thinks by default gets its thinking's own allowance on top
 * (model-client.js CLAUDE_THINKING_TOKENS), at low effort; only what's written is paid for.
 */
export const PING_TOKENS = 16;
/**
 * A 400 that means the model was reached with a key it took and began to answer: its output cap too small for it
 * (OpenAI's max_output_tokens minimum, a reasoning model's budget used up) or its JSON cut short (Groq's
 * json_validate_failed, "Failed to generate JSON"). An answer, as far as the checkup asks.
 */
export const ANSWERED_400 = /max_(?:output_|completion_)?tokens|output token|json_validate_failed|failed to generate json|max(?:imum)? tokens|token limit|reasoning.*budget/i;
/** A provider's front door, this long (preconnect's own). */
export const REACH_MS = 3000;
/** The silent checkup comes this long after a start: the network and the Mac's link are up by then. */
export const START_AFTER_MS = 60_000;
/** A Mac's own part is waited on this long (its input helper and a model's ping are the slow ones). */
export const MAC_PART_MS = 20_000;
/** What the silent checkup told isn't told again for this long. */
export const TOLD_AGAIN_MS = 12 * 60 * 60 * 1000;
/** At most this many fixes are said aloud; the rest are in Settings. */
const SAID_MOST = 5;

/** Whether these words ask for his checkup (voice-commands.js CHECKUP). */
export function checkupAsked(text) {
  const command = parseCommand(String(text ?? ''));
  return command.kind === 'jester' && command.op === 'checkup';
}

const SHORT_NAMES = { anthropic: 'Claude', google: 'Gemini', openai: 'OpenAI', groq: 'Groq', openrouter: 'OpenRouter', ollama: 'Ollama', custom: 'Your own model' };
/** A saved model as the user knows it: "Claude (claude-haiku-5.5)". Never its key. */
export const modelName = (connection) => `${SHORT_NAMES[connection?.provider] || 'A model'}${connection?.model ? ` (${String(connection.model).slice(0, 60)})` : ''}`;

export const fine = (area, id, name, text) => ({ area, id, name, ok: true, text });
export const wrong = (area, id, name, text, fix = '', { minor = false } = {}) => ({ area, id, name, ok: false, text, ...(fix ? { fix } : {}), ...(minor ? { minor: true } : {}) });

/** Plain text, one line, short: what a Mac sent is checked here as anything from the wire is. */
const line = (text, most = 300) => String(text ?? '').replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, most);
const AREAS = new Set(['server', 'mac', 'phone', 'chrome', 'here']);

/** A finding as it came from elsewhere (a Mac's part), made safe; null if it isn't one. */
export function findingIn(raw, { area = '' } = {}) {
  if (!raw || typeof raw !== 'object') return null;
  const text = line(raw.text);
  if (!text) return null;
  const where = AREAS.has(area) ? area : AREAS.has(raw.area) ? raw.area : 'mac';
  return { area: where, id: line(raw.id, 60) || 'check', name: line(raw.name, 80) || 'Check', ok: raw.ok === true, text, ...(raw.fix ? { fix: line(raw.fix) } : {}), ...(raw.minor === true ? { minor: true } : {}) };
}

// --- the checks: each pure, given what was read ---------------------------------------------------------------

/**
 * What macOS hasn't allowed that he needs as he's set up (permission-list.js missingFor).
 * @param {{id:string, label:string, tier:string, granted:boolean, where:string, status:string}[]} items
 */
export function permissionFindings(items, settings, { area = 'here', platform = 'darwin', listedAs = '' } = {}) {
  if (!Array.isArray(items) || !items.length) return [];
  const missing = missingFor(items, settings);
  const name = listedAs || 'Jester';
  if (!missing.length) return [fine(area, 'permissions', 'Permissions', `Everything Jester needs from ${platform === 'win32' ? 'Windows' : 'macOS'} is allowed.`)];
  return missing.map((item) => {
    const cant = PERMISSIONS[item.id]?.cant || 'do some things';
    const fix = !item.where ? 'Allow it in this computer’s settings.'
      : platform === 'darwin' ? `Open ${item.where} and switch “${name}” on.${item.id === 'accessibility' || item.id === 'screen' ? ' If it’s on already, switch it off and on again.' : ''}`
        : `Open ${item.where} and let desktop apps use it.`;
    return wrong(area, `permission-${item.id}`, item.label, `${item.label} isn’t allowed, so I can’t ${cant}.`, fix);
  });
}

/** The input helper (jester-driver), which clicks and types: there, and answering. */
export function driverFindings({ present = true, answered = null, error = '', packaged = false } = {}, { area = 'here' } = {}) {
  const rebuild = packaged ? 'Install Jester again from its download.' : 'In Terminal, from Jester’s folder, run “npm run driver” in desktop, then restart Jester.';
  if (!present) return [wrong(area, 'driver', 'Input helper', 'My input helper is missing, so I can’t click or type for you.', rebuild)];
  if (!answered) return [wrong(area, 'driver', 'Input helper', `My input helper isn’t answering${error ? ` (${line(error, 80)})` : ''}, so I can’t click or type for you.`, `Restart Jester (Settings › General › Restart). If it happens again: ${rebuild}`)];
  return [fine(area, 'driver', 'Input helper', `My input helper is answering${answered.version ? ` (${line(answered.version, 30)})` : ''}.`)];
}

/**
 * His live eyes (eyes.js): the helper that watches the screen while he works. Never more than minor: without it he
 * reads the window again after each step, as he always could. Nothing's said of it with its switch off.
 * @param {{state:string, packaged?:boolean}|null} eyes  state: eyes.js's own
 * @param {{area?:string, listedAs?:string}} [options]  listedAs: as in permissionFindings
 */
export function eyesFindings(eyes, { area = 'here', listedAs = '' } = {}) {
  if (!eyes?.state || eyes.state === 'off') return [];
  if (eyes.state === 'missing') return [wrong(area, 'eyes', 'Live eyes', 'The helper I watch the screen with while I work is missing, so I read the window again after each step, which is slower.', eyes.packaged ? 'Install Jester again from its download.' : 'In Terminal, from Jester’s folder, run “npm run eyes” in desktop.', { minor: true })];
  if (eyes.state === 'not-allowed') return [wrong(area, 'eyes', 'Live eyes', 'macOS hasn’t allowed me to see the screen, so I can’t watch it while I work.', `Open ${allowedIn('screen', 'darwin')} and switch “${listedAs || 'Jester'}” on, then restart me. Or turn off “Watch the screen while working” in Settings.`, { minor: true })];
  if (eyes.state === 'stopped-by-you') return [wrong(area, 'eyes', 'Live eyes', 'You stopped me watching the screen from the menu bar, so I’ve left it off.', 'To have it back, turn “Watch the screen while working” off and on again in Settings.', { minor: true })];
  return [fine(area, 'eyes', 'Live eyes', 'I can watch the screen while I work on it.')];
}

/**
 * The always-on mic (mic-watch.js state): dead, as it was told, or hearing.
 * @param {{open:boolean, device:string, dead:{text:string}|null}|null} state
 */
export function micFindings(state, { voiceOn = true, area = 'here' } = {}) {
  if (!voiceOn) return [fine(area, 'mic', 'Microphone', 'Not listening: voice is off in Settings.')];
  if (!state) return [];
  // Kept while the mic is closed (mic-watch.js): not heard back since.
  if (state.dead) return [wrong(area, 'mic', 'Microphone', state.open ? line(state.dead.text, 400) : `The last time I listened, ${line(state.dead.text, 400).replace(/^Your\b/, 'your')}`)];
  if (!state.open) return [fine(area, 'mic', 'Microphone', 'Not open right now: it opens while I’m listening.')];
  return [fine(area, 'mic', 'Microphone', `Hearing you${state.device && !/^open$/i.test(state.device) ? ` through “${line(state.device, 60)}”` : ''}.`)];
}

/** Understanding what's said: a speech model downloaded (speech.js state). */
export function hearingFindings(speechState, { voiceOn = true, area = 'here' } = {}) {
  if (!voiceOn || !speechState) return [];
  if (speechState === 'missing') return [wrong(area, 'speech', 'Speech model', 'No speech model is downloaded, so I can’t understand what you say.', 'Download one in Settings › General › Downloads.')];
  return [fine(area, 'speech', 'Speech model', 'Ready to understand you.')];
}

/** His own voice (kokoro.js state). `backup`: another piece makes it (a server whose Mac has its own). */
export function voiceFindings(kokoroState, { area = 'here', backup = false } = {}) {
  if (!kokoroState) return [];
  if (kokoroState === 'missing') return [wrong(area, 'kokoro', 'His voice', backup ? 'My own voice (Kokoro) isn’t here, so your Mac makes it.' : 'My own voice (Kokoro) isn’t downloaded, so I talk in the computer’s voice.', 'Download it in Settings › General › Downloads.', { minor: backup })];
  if (kokoroState === 'resting') return [wrong(area, 'kokoro', 'His voice', 'My own voice (Kokoro) wouldn’t start, so I talk in the computer’s voice for now.', 'Restart Jester (Settings › General › Restart).', { minor: backup })];
  return [fine(area, 'kokoro', 'His voice', 'Kokoro is ready.')];
}

/** The Chrome extension, linked, and on the version this Jester came with. Optional, so never more than minor. */
export function chromeFindings({ linked = false, version = '', built = '' } = {}) {
  if (!linked) return [wrong('chrome', 'chrome', 'Chrome', 'Chrome isn’t linked to me, so I can’t work in it directly.', 'Open Chrome with the Jester extension on: it links by itself. Settings › Chrome says more.', { minor: true })];
  if (built && version && newer(built, version)) return [wrong('chrome', 'chrome', 'Chrome', `Jester in Chrome is ${line(version, 20)}, older than this Jester’s ${line(built, 20)}.`, 'In Chrome, open chrome://extensions, turn on Developer mode and click Update (or reload Jester there).', { minor: true })];
  return [fine('chrome', 'chrome', 'Chrome', `Linked${version ? ` (${line(version, 20)})` : ''}.`)];
}

/** Whether version `a` is newer than `b`: "0.4.3" > "0.4.2". */
function newer(a, b) {
  const parts = (text) => String(text).split('.').map((part) => Number.parseInt(part, 10) || 0);
  const [x, y] = [parts(a), parts(b)];
  for (let i = 0; i < Math.max(x.length, y.length); i += 1) if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) > (y[i] || 0);
  return false;
}

/** A Mac linked to his server, from its side. */
export function serverLinkFindings({ linked = false, address = '' } = {}) {
  if (linked) return [fine('server', 'server-link', 'Server', `Linked to your server${address ? ` at ${line(address, 80)}` : ''}.`)];
  return [wrong('server', 'server-link', 'Server', 'I can’t reach your server, so I can’t think or remember from this Mac.', 'Check this Mac is online. If it is, the server may be down: on it, run “sudo systemctl restart jester”.')];
}

/** The Macs linked to his server, from its side. None is minor: a Mac may just be shut. */
export function macsFindings(macs) {
  if (!Array.isArray(macs)) return [];
  if (!macs.length) return [wrong('mac', 'macs', 'Mac', 'No Mac is linked to me right now, so I can’t do things on one.', 'Open Jester on your Mac with “Use Jester in the cloud” on (Settings › Jester in the cloud).', { minor: true })];
  return [fine('mac', 'macs', 'Mac', `Linked: ${macs.map((mac) => line(mac.name, 60)).join(', ')}.`)];
}

/**
 * His phones, from his server: which take his notifications, and whether the server can send to his iPhone app.
 * @param {{phones:{name:string, app:boolean, notifies:boolean}[], appleReady:boolean}|null} state
 */
export function phoneFindings(state) {
  if (!state) return [];
  const phones = Array.isArray(state.phones) ? state.phones : [];
  if (!phones.length) return [wrong('phone', 'phone', 'iPhone', 'No phone has linked to me yet, so I can’t reach you when you’re away.', 'Open Jester’s iPhone app and sign in to your server.', { minor: true })];
  const found = [];
  if (phones.some((phone) => phone.app) && !state.appleReady) found.push(wrong('phone', 'apns', 'iPhone notifications', 'My server has no Apple key, so the iPhone app gets no notifications from me.', 'From Jester’s folder on your Mac, run “npm run apns-key” in desktop to put the key on the server, then restart it.'));
  const taking = phones.filter((phone) => phone.notifies);
  if (!taking.length) found.push(wrong('phone', 'phone-alerts', 'iPhone', 'None of your phones takes my notifications, so what I tell you while you’re away waits.', 'On your iPhone, open Jester › Settings › Devices and turn on Alerts on this phone.', { minor: true }));
  else found.push(fine('phone', 'phone-alerts', 'iPhone', `Notifications on: ${taking.map((phone) => line(phone.name, 40)).join(', ')}.`));
  return found;
}

/** Ollama, when a job leans on it: running, with a model. */
export function ollamaFindings({ wanted = [], running = false, models = [] } = {}, { area = 'here' } = {}) {
  if (!wanted.length) return running ? [fine(area, 'ollama', 'Ollama', `Running${models.length ? `, with ${models.length} model${models.length === 1 ? '' : 's'}` : ''}.`)] : [];
  const jobs = wanted.map((job) => (job === 'talk' ? 'talking' : 'actions')).join(' and ');
  if (!running) return [wrong(area, 'ollama', 'Ollama', `Ollama isn’t running, and it’s my only model for ${jobs}.`, 'Open the Ollama app, or choose another model in Settings › Models.')];
  if (!models.length) return [wrong(area, 'ollama', 'Ollama', `Ollama has no model, and it’s my only one for ${jobs}.`, 'In Terminal, run “ollama pull qwen3.5:9b”, or choose another model in Settings › Models.')];
  return [fine(area, 'ollama', 'Ollama', `Running, with ${models.length} model${models.length === 1 ? '' : 's'}.`)];
}

/** Each job with a model to do it: a saved one ticked for it, or this computer's (Ollama) where that's allowed. */
export function jobFindings(connections, { localUses = [], area = 'here' } = {}) {
  const found = [];
  for (const job of ['talk', 'act']) {
    const saved = connections.some((connection) => connection?.uses?.includes(job));
    if (saved || localUses.includes(job)) continue;
    found.push(wrong(area, `job-${job}`, 'Models', `No model is set for ${job === 'talk' ? 'talking' : 'actions'}.`, `In Settings › Models, tick “${job === 'talk' ? 'Talking' : 'Actions'}” for one of your models.`));
  }
  return found;
}

const PING_SCHEMA = { type: 'object', properties: { ok: { type: 'boolean' } }, required: ['ok'], additionalProperties: false };

/** What a failed ping means, in words: why, how to fix it, and whether it's only for now. */
export function pingFailure(name, err) {
  const status = err?.status;
  const message = String(err?.message || '');
  if (err?.code === 'http_error' && (status === 401 || status === 403)) return { text: `${name} refused its key.`, fix: 'Paste the key again in Settings › Models: check it’s the whole key, on the provider’s own site.' };
  if (err?.code === 'http_error' && status === 404) return { text: `${name}: the provider couldn’t find that model.`, fix: 'Check the model’s exact name in Settings › Models.' };
  if (err?.code === 'http_error' && status === 400 && ANSWERED_400.test(message)) return { ok: true, text: `${name}: the key works, and it began to answer.` };
  if (err?.code === 'http_error' && (status === 402 || err.type === 'billing_error' || (status === 400 && /credit balance|billing/i.test(message)))) return { text: `${name} is out of credit.`, fix: 'Add credit on the provider’s site, or tick another model for its jobs in Settings › Models.' };
  if (err?.code === 'rate_limit') return { ok: true, text: `${name}: the key works, but it’s at its limit for now.` };
  if (err?.code === 'model_timeout') return { minor: true, text: `${name} didn’t answer within ${Math.round(PING_MS / 1000)} seconds.`, fix: 'It may be busy: try again in a minute.' };
  if (err?.code === 'provider_busy' || (err?.code === 'http_error' && status >= 500)) return { minor: true, text: `${name} is busy or down right now.`, fix: 'Nothing to change: try again later.' };
  if (err instanceof TypeError || /fetch failed|ENOTFOUND|ECONN|network/i.test(message)) return { text: `I couldn’t reach ${name}.`, fix: 'Check this computer is online.' };
  if (err?.code === 'http_error') return { text: `${name} turned my test away (${status}).`, fix: 'Check its settings in Settings › Models.' };
  return { minor: true, text: `${name} didn’t answer my test.`, fix: 'Try again in a minute.' };
}

/**
 * Each saved model: its key there, its provider reachable (free), and with `ping`, the tiniest request (PING_TOKENS
 * at most, once, PING_MS at most). A model on this computer (Ollama) is ollamaFindings'.
 */
export async function modelFindings(connections, { ping = false, area = 'here', request = requestModel, connect = preconnect, onUsed = () => undefined, timeoutMs = PING_MS } = {}) {
  const seen = new Set();
  const mine = (Array.isArray(connections) ? connections : []).filter((connection) => {
    if (!connection || connection.provider === 'ollama') return false;
    const key = `${connection.provider}|${connection.model}|${connection.baseUrl || ''}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  return Promise.all(mine.map(async (connection) => {
    const name = modelName(connection);
    const id = `model-${connection.provider}-${String(connection.model || '').slice(0, 40)}`;
    if (!String(connection.key || '').trim() && connection.provider !== 'custom') return wrong(area, id, name, `No key is saved for ${name}.`, 'Paste its key in Settings › Models.');
    let config;
    try {
      config = normalizeModelConfig(connection);
    } catch (err) {
      return wrong(area, id, name, `${name} isn’t set up right: ${line(err.message, 120)}`, 'Fix it in Settings › Models.');
    }
    if (!ping) {
      const reached = await Promise.resolve(connect(config, { timeoutMs: REACH_MS })).catch(() => ({ ok: false }));
      if (reached && reached.ok === false) return wrong(area, id, name, `I couldn’t reach ${name}’s servers.`, 'Check this computer is online. If it is, they may be down for a while.');
      return fine(area, id, name, 'Key saved, and its servers are reachable.');
    }
    const started = Date.now();
    try {
      const reply = await request({ config, system: 'You are being checked. Answer only with JSON.', prompt: 'Reply with the JSON {"ok":true}.', schema: PING_SCHEMA, maxOutputTokens: PING_TOKENS, maxRetries: 0, timeoutMs, maxElapsedMs: timeoutMs });
      onUsed({ provider: connection.provider, model: connection.model, usage: reply?.usage || null });
      return fine(area, id, name, `Answered in ${((Date.now() - started) / 1000).toFixed(1)} s.`);
    } catch (err) {
      // Cut off at its few tokens, or a word that isn't JSON: it answered, which is all that's asked.
      if (['model_output_truncated', 'invalid_json', 'model_refusal'].includes(err?.code) || /invalid JSON/i.test(String(err?.message))) {
        return fine(area, id, name, `Answered in ${((Date.now() - started) / 1000).toFixed(1)} s.`);
      }
      const said = pingFailure(name, err);
      return said.ok ? fine(area, id, name, said.text) : wrong(area, id, name, said.text, said.fix, { minor: said.minor === true });
    }
  }));
}

export const GROQ_MODELS_URL = 'https://api.groq.com/openai/v1/models';

/**
 * Clearer hearing (speech/cloud-stt.js): its Groq key there and reachable; with `ping`, Groq's list of models asked
 * with it, which costs nothing and says whether the key is taken.
 * @param {{key:string}|null} config  cloudHearingConfig's, or null when it's off or has no key
 */
export async function groqHearingFindings(config, { ping = false, area = 'here', fetchImpl = globalThis.fetch, connect = preconnect, timeoutMs = REACH_MS * 2 } = {}) {
  if (!config?.key) return [];
  const name = 'Clearer hearing (Groq)';
  if (!ping) {
    const reached = await Promise.resolve(connect({ baseUrl: GROQ_MODELS_URL }, { timeoutMs: REACH_MS })).catch(() => ({ ok: false }));
    return [reached && reached.ok === false ? wrong(area, 'groq-hearing', name, 'I couldn’t reach Groq, so I hear you on this computer alone.', 'Check this computer is online.', { minor: true }) : fine(area, 'groq-hearing', name, 'Key saved, and Groq is reachable.')];
  }
  try {
    const response = await fetchImpl(GROQ_MODELS_URL, { headers: { authorization: `Bearer ${config.key}` }, redirect: 'error', signal: AbortSignal.timeout(timeoutMs) });
    await response.body?.cancel?.().catch(() => undefined);
    if (response.ok) return [fine(area, 'groq-hearing', name, 'Groq takes the key.')];
    if (response.status === 401 || response.status === 403) return [wrong(area, 'groq-hearing', name, 'Groq refused the key I hear you with, so I hear you on this computer alone.', 'Paste your Groq key again in Settings › Models.')];
    return [wrong(area, 'groq-hearing', name, `Groq answered ${response.status}, so I hear you on this computer alone for now.`, 'Nothing to change: try again later.', { minor: true })];
  } catch {
    return [wrong(area, 'groq-hearing', name, 'I couldn’t reach Groq, so I hear you on this computer alone.', 'Check this computer is online.', { minor: true })];
  }
}

// --- what's said -------------------------------------------------------------------------------------------------

const AREA_WORDS = { server: 'your server', mac: 'your Mac', phone: 'your iPhone', chrome: 'Chrome', here: 'this computer' };
const listOf = (words) => (words.length < 2 ? words.join('') : `${words.slice(0, -1).join(', ')} and ${words.at(-1)}`);
const said = (finding) => `${finding.text.replace(/[.!]+$/, '')}.${finding.fix ? ` ${finding.fix}` : ''}`;
const numbered = (findings) => findings.map((finding, index) => `${index + 1}. ${said(finding)}`).join(' ');

/** A checkup as it's kept and shown: what was found, what's broken, and what's said of it. */
export function reportOf(findings, { at = Date.now(), pinged = false } = {}) {
  const all = findings.filter(Boolean);
  const broken = all.filter((finding) => !finding.ok && !finding.minor);
  const minor = all.filter((finding) => !finding.ok && finding.minor);
  return { at, pinged, ok: broken.length === 0, findings: all, broken, minor, summary: summaryOf({ findings: all, broken, minor }) };
}

/** The checkup, said: how it went, then what needs them, numbered, with how to fix each. */
export function summaryOf({ findings, broken, minor }) {
  const areas = [...new Set(findings.map((finding) => finding.area))].map((area) => AREA_WORDS[area]).filter(Boolean);
  const where = areas.length ? ` on ${listOf(areas)}` : '';
  if (!broken.length && !minor.length) return `Everything checks out: I looked at ${findings.length} thing${findings.length === 1 ? '' : 's'}${where}.`;
  if (!broken.length) {
    return `Everything that matters works${where}. ${minor.length === 1 ? 'One thing is' : `${minor.length} things are`} worth a look: ${numbered(minor.slice(0, SAID_MOST))}${minor.length > SAID_MOST ? ` The rest are in Settings › General › Check everything.` : ''}`;
  }
  const head = broken.length === 1 ? 'One thing needs you' : `${broken.length} things need you`;
  const more = broken.length > SAID_MOST ? ` And ${broken.length - SAID_MOST} more, in Settings › General › Check everything.` : '';
  const aside = minor.length ? ` ${minor.length === 1 ? 'One smaller thing is' : `${minor.length} smaller things are`} in Settings › General › Check everything.` : '';
  return `${head}: ${numbered(broken.slice(0, SAID_MOST))}${more}${aside}`;
}

/**
 * The silent checkup's line: only what's broken, and of that only what hasn't been told lately (`told`: id → when).
 * '' when there's nothing to tell.
 */
export function startLine(report, { told = new Map(), now = Date.now() } = {}) {
  const fresh = report.broken.filter((finding) => !(now - (told.get(`${finding.area}/${finding.id}`) || -Infinity) < TOLD_AGAIN_MS));
  if (!fresh.length) return '';
  for (const finding of fresh) told.set(`${finding.area}/${finding.id}`, now);
  return fresh.length === 1 ? `Something needs you: ${said(fresh[0])}` : `${fresh.length} things need you: ${numbered(fresh.slice(0, SAID_MOST))}${fresh.length > SAID_MOST ? ' The rest are in Settings › General › Check everything.' : ''}`;
}

/** For the log: never what a finding says, only which. */
export const logLine = (report) => `checkup${report.pinged ? ' (models asked)' : ''}: ${report.findings.length} checked, ${report.broken.length ? `${report.broken.length} need you (${report.broken.map((finding) => `${finding.area}/${finding.id}`).join(', ')})` : 'nothing broken'}${report.minor.length ? `, ${report.minor.length} minor (${report.minor.map((finding) => `${finding.area}/${finding.id}`).join(', ')})` : ''}`;

// --- the doctor ----------------------------------------------------------------------------------------------

/**
 * @param {object} deps  each optional: what isn't given isn't checked
 * @param {boolean} [deps.server]  this is his server: the Macs' parts are asked of them
 * @param {string} [deps.platform]
 * @param {() => object[]} [deps.permissions]  permission-list.js items
 * @param {() => object} [deps.settings]
 * @param {string} [deps.listedAs]
 * @param {() => Promise<{present:boolean, answered:object|null, error?:string, packaged?:boolean}>} [deps.driver]
 * @param {() => {state:string, packaged?:boolean}|null} [deps.eyes]  eyes.js state: a Mac's own
 * @param {() => object|null} [deps.mic]  mic-watch.js state
 * @param {() => boolean} [deps.voiceOn]
 * @param {() => string} [deps.speechState]
 * @param {() => string} [deps.kokoroState]
 * @param {() => boolean} [deps.voiceElsewhere]  his voice is made by another piece (a server's linked Mac)
 * @param {() => Promise<object[]>} [deps.connections]  saved models, keys and all (never put in a finding)
 * @param {() => string[]} [deps.localUses]
 * @param {() => Promise<{running:boolean, models:object[]}>} [deps.ollama]
 * @param {() => Promise<object|null>|object|null} [deps.hearing]  cloudHearingConfig's, from the saved models
 * @param {() => object|null} [deps.chrome]  {linked, version, built}
 * @param {() => object|null} [deps.serverLink]  a Mac's: {linked, address}, or null with none set
 * @param {() => object[]|null} [deps.macs]  a server's: those linked
 * @param {(options:{ping:boolean}) => Promise<{name:string, findings?:object[], error?:string}[]>} [deps.askMacs]
 * @param {() => object|null} [deps.phones]  a server's: {phones, appleReady}
 * @param {() => Promise<object[]>} [deps.more]  anything else (what each piece is on: build-stamp.js)
 * @param {{load:() => Promise<object|null>, save:(told:object) => Promise<void>}} [deps.keep]  where what the silent
 *   checkups told is kept (id → when), so a restart (a self-update's, several a day) doesn't tell it all again
 */
export function createDoctor({ server = false, platform = process.platform, permissions = null, settings = () => ({}), listedAs = '', driver = null, eyes = null, mic = null, voiceOn = () => true, speechState = null, kokoroState = null, voiceElsewhere = () => false, connections = null, localUses = () => [], ollama = null, hearing = null, chrome = null, serverLink = null, macs = null, askMacs = null, phones = null, more = null, keep = null, request = requestModel, connect = preconnect, fetchImpl = globalThis.fetch, onUsed = () => undefined, log = () => undefined, now = Date.now } = {}) {
  let running = null;
  let last = null;
  /** What the silent checkups have told, by finding: not told again for a while. */
  const told = new Map();
  let toldRead = null;
  const area = server ? 'server' : 'here';

  /** What was told before this start, read once (keep). */
  function toldReady() {
    if (!keep) return Promise.resolve();
    toldRead ||= Promise.resolve().then(() => keep.load()).then((saved) => {
      for (const [id, at] of Object.entries(saved && typeof saved === 'object' ? saved : {})) {
        if (Number.isFinite(at) && !told.has(id)) told.set(id, at);
      }
    }).catch((err) => log('checkup: what was told before couldn’t be read:', err.message));
    return toldRead;
  }

  /** What's been told, kept: only what's still within its while. */
  async function toldKept() {
    if (!keep) return;
    const at = now();
    for (const [id, when] of told) if (!(at - when < TOLD_AGAIN_MS)) told.delete(id);
    await Promise.resolve().then(() => keep.save(Object.fromEntries(told))).catch((err) => log('checkup: what was told couldn’t be kept:', err.message));
  }

  /** startLine, with what was told before this start, and what it tells kept. */
  async function tellFresh(report) {
    await toldReady();
    const said = startLine(report, { told, now: now() });
    if (said) await toldKept();
    return said;
  }

  /** This computer's own part as the Mac it is: what only it can say. */
  async function machinePart({ as = area } = {}) {
    const found = [];
    const on = voiceOn();
    if (permissions) found.push(...permissionFindings(permissions(), settings(), { area: as, platform, listedAs }));
    if (driver) found.push(...driverFindings(await driver().catch((err) => ({ present: true, answered: null, error: err.message })), { area: as }));
    if (eyes && platform === 'darwin') found.push(...eyesFindings(eyes(), { area: as, listedAs }));
    if (mic) found.push(...micFindings(mic(), { voiceOn: on, area: as }));
    if (chrome) found.push(...chromeFindings(chrome() || {}));
    return found;
  }

  /** A Mac's part, asked by his server (remote-hands.js op 'checkup'): its findings, plain data. Nothing in it costs. */
  async function macPart() {
    const found = await machinePart({ as: 'mac' });
    // Its own voice, made here for the server (cloud-link.js makeVoice).
    if (kokoroState) found.push(...voiceFindings(kokoroState(), { area: 'mac' }));
    return found;
  }

  async function gather({ ping }) {
    const groups = [];
    const settled = (promise) => Promise.resolve().then(promise).catch((err) => {
      log('checkup: a part couldn’t run:', err.message);
      return [wrong(area, 'checkup', 'Checkup', 'Part of the checkup couldn’t run.', 'Try again in a minute.', { minor: true })];
    });
    const linkedServer = serverLink ? serverLink() : null;
    // Linked to a server, the thinking is the server's: a Mac checks its own part and its line to it.
    const thinksHere = server || !linkedServer;
    if (!server) groups.push(settled(() => machinePart()));
    if (linkedServer) groups.push(settled(() => serverLinkFindings(linkedServer)));
    if (thinksHere) {
      const on = voiceOn();
      if (speechState) groups.push(settled(() => hearingFindings(speechState(), { voiceOn: on, area })));
      if (kokoroState) groups.push(settled(() => voiceFindings(kokoroState(), { area, backup: voiceElsewhere() })));
      if (connections) {
        groups.push(settled(async () => {
          const saved = (await connections()) || [];
          const uses = localUses() || [];
          const found = [...jobFindings(saved, { localUses: uses, area }), ...(await modelFindings(saved, { ping, area, request, connect, onUsed }))];
          if (ollama) {
            const wanted = ['talk', 'act'].filter((job) => uses.includes(job) && !saved.some((connection) => connection?.uses?.includes(job) && connection.provider !== 'ollama'));
            found.push(...ollamaFindings({ wanted, ...(await ollama()) }, { area }));
          }
          return found;
        }));
      }
      if (hearing) groups.push(settled(async () => groqHearingFindings(await hearing(), { ping, area, fetchImpl, connect })));
    }
    if (macs) groups.push(settled(() => macsFindings(macs())));
    if (askMacs) {
      groups.push(settled(async () => {
        const answers = await askMacs({ ping });
        return answers.flatMap((answer) => {
          if (answer.error) return [wrong('mac', 'mac-part', line(answer.name, 60) || 'Mac', `${line(answer.name, 60) || 'Your Mac'} didn’t answer my checkup${/Not something the Mac does/.test(answer.error) ? ': its Jester is older than this one' : ''}.`, /Not something the Mac does/.test(answer.error) ? 'Update Jester on it: it does so by itself at a quiet moment, or restart it.' : 'Check it’s awake and online, then ask again.', { minor: true })];
          return (answer.findings || []).map((raw) => findingIn(raw)).filter(Boolean);
        });
      }));
    }
    if (phones) groups.push(settled(() => phoneFindings(phones())));
    if (more) groups.push(settled(async () => ((await more({ ping })) || []).map((raw) => findingIn(raw, { area: raw?.area })).filter(Boolean)));
    return (await Promise.all(groups)).flat();
  }

  /**
   * One checkup. Asked for while one's going, that one is had (pinging if either asked to).
   * @param {{ping?:boolean}} [options]  ping: each saved model asked a few tokens' worth (PING_TOKENS)
   */
  async function run({ ping = false } = {}) {
    if (running && (running.ping || !ping)) return running.promise;
    const promise = (async () => {
      const findings = await gather({ ping });
      const report = reportOf(findings, { at: now(), pinged: ping });
      last = report;
      log(logLine(report));
      return report;
    })();
    const mine = { ping, promise };
    running = mine;
    promise.finally(() => {
      if (running === mine) running = null;
    }).catch(() => undefined);
    return promise;
  }

  return {
    run,
    macPart,
    /** The silent one, at a start: only what's free; the line to tell, or '' (only what's broken and not told lately). */
    async quiet() {
      const report = await run({ ping: false });
      return { report, line: await tellFresh(report) };
    },
    /**
     * A Mac's part, now it's linked (his server): what's broken there and not told lately, or ''. `answer`: its
     * findings as askMacs gives one.
     */
    async toldOf(findings) {
      return tellFresh(reportOf((findings || []).map((raw) => findingIn(raw)).filter(Boolean), { at: now() }));
    },
    get last() {
      return last;
    }
  };
}

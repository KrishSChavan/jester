/** Provider adapters. Each request uses exactly the model selected in Settings. */
import { DEFAULT_AI_MODEL } from '../common/env.js';
import { AGENT_RESPONSE_SCHEMA } from '../common/agent-response-schema.js';
import { bareModel, OPENROUTER_BACKUPS, OPENROUTER_URL, openRouterProtocol, routedModels } from '../common/openrouter.js';

const DEFAULTS = {
  openai: ['openai-responses', 'https://api.openai.com/v1'],
  anthropic: ['anthropic', 'https://api.anthropic.com/v1'],
  google: ['gemini', 'https://generativelanguage.googleapis.com/v1beta'],
  groq: ['openai-compatible', 'https://api.groq.com/openai/v1'],
  ollama: ['openai-compatible', 'http://localhost:11434/v1'],
  // Its protocol is the model's: Claude through its Messages API, the rest through chat completions (openrouter.js).
  openrouter: ['openai-compatible', OPENROUTER_URL],
  custom: ['openai-compatible', '']
};
const ALIASES = { claude: 'anthropic', gemini: 'google', chatgpt: 'openai' };
const PROTOCOL_ALIASES = { responses: 'openai-responses', 'chat-completions': 'openai-compatible',
  'openai-chat': 'openai-compatible', messages: 'anthropic', generateContent: 'gemini' };
const MAX_BODY_CHARS = 65536;
export const MODEL_REQUEST_LIMITS = Object.freeze({ maxElapsedMs: 10000, maxRetryWaitMs: 1000,
  maxRetries: 1, maxOutputTokens: 600, localElapsedMs: 30000 });
const GROQ_GPT_OSS_MODELS = new Set(['openai/gpt-oss-20b', 'openai/gpt-oss-120b']);
/** Room for a Claude model's thinking, on top of the reply's own output budget. */
const CLAUDE_THINKING_TOKENS = 1500;
/** How hard a Claude model may be asked to think about one request: `low` unless the caller says. */
const EFFORTS = new Set(['low', 'medium', 'high']);
/** How long Ollama keeps a model in memory after a request: a reload costs 5 s or more. */
const OLLAMA_KEEP_ALIVE = '30m';
/** A caller's own keep_alive, as Ollama writes durations. */
const KEEP_ALIVE = /^\d{1,4}[smh]$/;
const PROVIDER_NAMES = { google: 'Gemini', anthropic: 'Claude', openai: 'OpenAI', groq: 'Groq', ollama: 'Ollama', openrouter: 'OpenRouter' };
const limits = { tokens: 0, remaining: 0 };
export const rateLimits = () => ({ ...limits });
// Kept for older worker diagnostics. There is deliberately no fallback model ladder.
export const spentModels = () => [];

export function normalizeModelConfig(env = {}) {
  const requestedProvider = String(env.provider || 'groq').toLowerCase();
  const provider = ALIASES[requestedProvider] || requestedProvider;
  const defaults = DEFAULTS[provider];
  if (!defaults) throw new Error('Choose a supported provider or a custom API endpoint in Settings.');
  const requestedProtocol = provider === 'openrouter' ? openRouterProtocol(env.model || env.aiModel) : env.protocol || defaults[0];
  const protocol = PROTOCOL_ALIASES[requestedProtocol] || requestedProtocol;
  if (!['openai-responses', 'openai-compatible', 'anthropic', 'gemini'].includes(protocol)) {
    throw new Error('Unsupported model API protocol.');
  }
  const model = String(env.model || env.aiModel || (provider === 'groq' ? DEFAULT_AI_MODEL : '')).trim();
  if (!model || model.length > 200 || /[\r\n]/.test(model)) throw new Error('Enter the exact model ID in Settings.');
  const key = String(env.key ?? env.aiKey ?? '').trim();
  let url;
  try { url = new URL(env.baseUrl || defaults[1]); } catch { throw new Error('Enter a valid model API URL in Settings.'); }
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  if ((url.protocol !== 'https:' && !(local && url.protocol === 'http:')) || url.username || url.password || url.search || url.hash) {
    throw new Error('Use an HTTPS API URL, or HTTP for a model on localhost.');
  }
  if (!key && !(['custom', 'ollama'].includes(provider) && local)) throw new Error('Add your model API key in Settings.');
  if (/[\r\n]/.test(key)) throw new Error('The API key contains a line break.');
  // OpenRouter's: the model asked, and the backups it routes to after it.
  const [first, ...backups] = provider === 'openrouter' ? routedModels(model) : [model];
  return { provider, protocol, model: first, key, baseUrl: url.href.replace(/\/$/, ''),
    ...(backups.length ? { backups: backups.slice(0, OPENROUTER_BACKUPS) } : {}),
    ...(provider === 'ollama' && KEEP_ALIVE.test(env.keepAlive) ? { keepAlive: env.keepAlive } : {}),
    ...(provider === 'ollama' && Number.isInteger(env.numCtx) && env.numCtx > 0 ? { numCtx: env.numCtx } : {}) };
}

/**
 * How Claude's Messages API is signed into: Anthropic's own key header, or OpenRouter's Bearer key (its
 * Anthropic-compatible /messages takes no x-api-key).
 */
function claudeAuth(config, headers) {
  if (config.provider === 'openrouter') {
    headers.authorization = `Bearer ${config.key}`;
    return;
  }
  headers['x-api-key'] = config.key;
  headers['anthropic-version'] = '2023-06-01';
  // Required by Anthropic for intentional direct browser use with the user's key.
  headers['anthropic-dangerous-direct-browser-access'] = 'true';
}

/**
 * What OpenRouter's asked besides: its routing to the backups, as each of its APIs takes it, and on chat completions
 * what the reply cost (usage.cost, which its Messages API gives anyway) for Settings' spend. Nothing for another provider.
 */
function routing(config) {
  if (config.provider !== 'openrouter') return {};
  const backups = config.backups?.length ? config.backups : [];
  if (config.protocol === 'anthropic') return backups.length ? { fallbacks: backups.map((model) => ({ model })) } : {};
  return { usage: { include: true }, ...(backups.length ? { models: [config.model, ...backups] } : {}) };
}

/**
 * Asked over Ollama's own API rather than its OpenAI-like one, which has no way to say how much context a model is to
 * be loaded with: for one Ollama would otherwise load with less than the conversation needs (`numCtx`).
 */
const ownOllama = (config) => config.provider === 'ollama' && config.numCtx > 0;

function endpoint(config) {
  const base = config.baseUrl.replace(/\/$/, '');
  if (ownOllama(config)) return `${base.replace(/\/v1$/, '')}/api/chat`;
  if (config.protocol === 'gemini') {
    return `${base}/models/${encodeURIComponent(config.model.replace(/^models\//, ''))}:generateContent`;
  }
  const suffix = config.protocol === 'anthropic' ? '/messages'
    : config.protocol === 'openai-responses' ? '/responses' : '/chat/completions';
  return base.endsWith(suffix) ? base : `${base}${suffix}`;
}

/**
 * Whether a saved model can read a screenshot. Model IDs are the only signal
 * every provider shares; an unknown one is assumed text-only, so no image is
 * ever sent where it would be refused. A connection that knows (`vision`, as
 * Ollama lists it for Jester Desktop's own model) is taken at its word.
 */
export function supportsImages(connection) {
  if (typeof connection?.vision === 'boolean') return connection.vision;
  const model = String(connection?.model || '').toLowerCase();
  if (/embed|tts|whisper|guard|imagen|veo/.test(model)) return false;
  if (connection?.provider === 'google') return /gemini|gemma-3/.test(model);
  if (connection?.provider === 'anthropic') return /claude/.test(model);
  if (connection?.provider === 'openai') return /gpt-4o|gpt-4\.1|gpt-5|\bo[34]\b|o[34]-|omni/.test(model);
  if (connection?.provider === 'groq') return /llama-4|scout|maverick|vision/.test(model);
  // OpenRouter's first model is the one asked: by its maker's name for it.
  if (connection?.provider === 'openrouter') return /^~?(?:anthropic\/claude|google\/gemini|openai\/(?:gpt-4o|gpt-4\.1|gpt-5))|vision|-vl\b|\bvl\b|omni|llama-4|pixtral|gemma-[34]/.test(routedModels(model)[0] || '');
  return /vision|\bvl\b|-vl|llava|gemma-3|llama-4|pixtral|qwen.*vl/.test(model);
}

/**
 * Claude 5-generation models think before answering unless told otherwise, and
 * the thinking counts toward max_tokens: at a small cap it can use the whole
 * budget and cut the JSON reply off. Earlier models think only when asked.
 */
export function claudeThinksByDefault(model) {
  // "anthropic/claude-haiku-5.5" (OpenRouter's) is "claude-haiku-5.5".
  const match = /^claude-(opus|sonnet|haiku|fable|mythos)-(\d+)/.exec(bareModel(model).toLowerCase());
  return Boolean(match) && (['fable', 'mythos'].includes(match[1]) || Number(match[2]) >= 5);
}

const dataUrl = (image) => `data:${image.mimeType};base64,${image.data}`;

/** What Claude's JSON outputs take of JSON Schema: no number, length or count limits, and every object closed. */
const CLAUDE_SCHEMA_KEYS = new Set(['type', 'properties', 'required', 'additionalProperties', 'items', 'enum', 'const', 'anyOf', 'allOf', 'description', 'title', '$ref', '$defs']);
/** Limits Claude's JSON outputs refuse outright (a 400). The hosts check them all anyway: these are left out for it. */
const CLAUDE_LEFT_OUT = new Set(['minimum', 'maximum', 'exclusiveMinimum', 'exclusiveMaximum', 'multipleOf', 'minLength', 'maxLength', 'pattern', 'minItems', 'maxItems', 'uniqueItems']);

/**
 * Whether Claude can be held to a schema as it stands (`output_config.format`): then its reply is that JSON and
 * nothing else, as Ollama's and Gemini's are.
 */
export function claudeTakesSchema(schema, depth = 0) {
  if (!schema || typeof schema !== 'object' || Array.isArray(schema) || depth > 12) return false;
  if (Object.keys(schema).some((key) => !CLAUDE_SCHEMA_KEYS.has(key))) return false;
  if (Object.hasOwn(schema, '$ref')) return typeof schema.$ref === 'string';
  if (schema.type === 'object' || schema.properties) {
    if (schema.additionalProperties !== false) return false;
    if (Object.values(schema.properties || {}).some((property) => !claudeTakesSchema(property, depth + 1))) return false;
  } else if (Object.hasOwn(schema, 'additionalProperties')) return false;
  if (Object.hasOwn(schema, 'items') && !claudeTakesSchema(schema.items, depth + 1)) return false;
  for (const key of ['anyOf', 'allOf']) {
    if (Object.hasOwn(schema, key) && !(Array.isArray(schema[key]) && schema[key].every((part) => claudeTakesSchema(part, depth + 1)))) return false;
  }
  if (Object.hasOwn(schema, '$defs') && !Object.values(schema.$defs || {}).every((part) => claudeTakesSchema(part, depth + 1))) return false;
  return depth > 0 || schema.type === 'object';
}

/**
 * A schema as Claude takes it, or null when it can't be made into one. The limits Claude refuses are left out (the
 * agents' "at most 3 actions", "ms from 100 to 3000": their hosts check those on every reply, whoever wrote it), and
 * a reply that may be one of several objects (the agents' {action} or {actions}) becomes one object that may have
 * the fields of any of them: Claude's wants an object at its root. Held to it, Claude's reply can't be prose, a
 * fenced block or an action that doesn't exist, which is what "The model returned unsupported actions" was
 * (2026-11-13, in Chrome, twice in one task).
 */
export function claudeSchema(schema) {
  const plain = oneObject(schema);
  return plain && claudeCompiles(plain) ? plain : null;
}

/** A schema as one object Claude's JSON outputs could take, however big: claudeSchema before its size is weighed. */
function oneObject(schema) {
  const without = (value) => {
    if (Array.isArray(value)) return value.map(without);
    if (!value || typeof value !== 'object') return value;
    return Object.fromEntries(Object.entries(value).filter(([key]) => !CLAUDE_LEFT_OUT.has(key)).map(([key, inner]) => [key, without(inner)]));
  };
  let plain;
  try {
    plain = without(schema);
  } catch {
    return null;
  }
  if (plain && typeof plain === 'object' && !plain.type && Array.isArray(plain.anyOf) && plain.anyOf.length && plain.anyOf.every((part) => part?.type === 'object' && part.additionalProperties === false)) {
    const { anyOf, ...rest } = plain;
    // Required only where every shape requires it: the host tells which shape a reply is.
    const required = anyOf.map((part) => part.required || []).reduce((all, mine) => all.filter((name) => mine.includes(name)));
    plain = { type: 'object', properties: Object.assign({}, ...anyOf.map((part) => part.properties || {})), required, additionalProperties: false, ...rest };
  }
  return claudeTakesSchema(plain) ? plain : null;
}

/** The tool Claude gives its reply by when it's too big a schema to be held to (`asCall`). */
export const REPLY_TOOL = 'reply';

/**
 * A reply Claude can't be held to as a schema (the desktop agent's: CLAUDE_COMPILES), as a tool for it to call with
 * the reply as its input, or null when the schema can't be one object. Not `strict`: a strict tool's schema is
 * compiled as the JSON outputs' is, and refused alike ("The compiled grammar is too large… reduce the number of strict
 * tools"). Nor forced: tool_choice "tool" and "any" are a 400 on Claude Sonnet 5.5 ("not supported for this model"),
 * and so is prefilling the reply's first "{" ("does not support assistant message prefill"). All three measured
 * 2026-12-15. So `auto`, one call at most, and a reply written as the object alone is still read as it was.
 *
 * Why a call: asked for the JSON in words alone, Sonnet 5.5 put a sentence before it in 6 replies of 9 ("ChatGPT
 * isn't installed as an app, so I'll use the website…"), or wrote its step as a tool call in words ("<invoke…>"):
 * each reply unusable, and three of them lost "ask ChatGPT what GPUs I can use" (2026-12-15). Given the tool, it
 * called it 27 times of 27; Haiku 5.5 called it 25 of 33 and wrote the object alone the other 8. A call's input is
 * an object the API hands over apart from any words, so the words are never read for one: an object is still never
 * fished out of words around it (parseModelJson), where it may be one the model went on to say it got wrong
 * ("I mistakenly emitted multiple things; here is the proper single reply: {…}", Sonnet 5.5, the same day).
 */
export function replyTool(schema) {
  const input = oneObject(schema);
  return input ? { name: REPLY_TOOL, description: 'Your reply: the one object your instructions describe, as this call’s input.', input_schema: input } : null;
}

/**
 * How big a schema Claude compiles quickly, by its shape as its grammar has it (each $ref counted where it's used):
 * past these the API answers 400 ("too many optional parameters… limit: 24", "The compiled grammar is too large",
 * "Schema is too complex"), or takes minutes to.
 *
 * Measured 2026-12-01 on claude-haiku-5-5 and claude-sonnet-5-5, held to each schema the app uses:
 *   desktop agent  21 alternatives, 6 optional in one object, 37 in all   refused at once ("grammar is too large"),
 *                  and so was its shape from before 2026-11-22: every task on the computer failed at its first step
 *   planner         8 alternatives, 2 in one, 6 in all                     taken
 *   a reply         0 alternatives, 5 in one, 12 in all                    taken
 *   flat objects    8 optional in one: taken; 12: 33 s on Sonnet; 16: no answer in 45 s; 24: refused after 3 minutes
 * (On 2026-11-14 the desktop agent's had been taken, counted once per definition: 17.) A slow refusal is the worst
 * kind, seen by the app only as a model too slow to answer, so these keep well inside it; a quick one is mended by
 * asking again in words (SCHEMA_REFUSED).
 */
const CLAUDE_COMPILES = Object.freeze({ optional: 24, optionalInOne: 8, alternatives: 12 });

/** A schema's shape as Claude's grammar has it: alternatives, and optional fields in all and in the fullest object. */
export function grammarShape(schema) {
  const defs = schema && typeof schema === 'object' && schema.$defs && typeof schema.$defs === 'object' ? schema.$defs : {};
  const shape = { alternatives: 0, optional: 0, optionalInOne: 0, deep: false };
  const walk = (node, depth) => {
    if (!node || typeof node !== 'object') return;
    // A definition that uses itself, or one nested past reason, is past compiling quickly.
    if (depth > 24) {
      shape.deep = true;
      return;
    }
    if (Array.isArray(node)) return node.forEach((inner) => walk(inner, depth + 1));
    if (typeof node.$ref === 'string') return walk(defs[node.$ref.split('/').at(-1)], depth + 1);
    if (Array.isArray(node.anyOf)) shape.alternatives += node.anyOf.length;
    if (node.properties && typeof node.properties === 'object') {
      const own = Object.keys(node.properties).filter((name) => !(node.required || []).includes(name)).length;
      shape.optional += own;
      shape.optionalInOne = Math.max(shape.optionalInOne, own);
    }
    for (const [key, inner] of Object.entries(node)) if (key !== '$defs') walk(inner, depth + 1);
  };
  walk(schema, 0);
  return shape;
}

/** Whether Claude compiles a schema quickly enough to be held to it. */
function claudeCompiles(schema) {
  const shape = grammarShape(schema);
  return !shape.deep && shape.optional <= CLAUDE_COMPILES.optional && shape.optionalInOne <= CLAUDE_COMPILES.optionalInOne && shape.alternatives <= CLAUDE_COMPILES.alternatives;
}

/**
 * Claude saying a schema it was held to is too big to compile: the same request goes again at once in the prompt's
 * words alone, and that schema isn't held for that model again while this runs (UNHELD). A wrong guess at what
 * compiles costs one quick refusal, not the task.
 */
const SCHEMA_REFUSED = /compiled grammar is too large|schema is too complex|too many optional|grammar .*too large/i;
/** Schemas Claude refused, by model: `${model}\n${schema}`. */
const UNHELD = new Set();
const heldKey = (model, schema) => `${model}\n${JSON.stringify(schema)}`;
/** Forgets which schemas Claude refused: for tests. */
export function forgetRefusedSchemas() {
  UNHELD.clear();
}

/**
 * Earlier turns of a conversation ({role: 'user'|'assistant', content}), as
 * the APIs that want them to alternate and start with the user take them: two
 * in a row from one side are one, anything before the user's first is
 * dropped, and the user's last, if nobody answered it, goes before the prompt.
 * @returns {{turns:{role:string, content:string}[], prompt:string}}
 */
function alternating(history, prompt) {
  const turns = [];
  for (const { role, content } of Array.isArray(history) ? history : []) {
    const side = role === 'assistant' ? 'assistant' : 'user';
    const text = String(content ?? '').trim();
    if (!text || (!turns.length && side !== 'user')) continue;
    if (turns.at(-1)?.role === side) turns.at(-1).content += `\n${text}`;
    else turns.push({ role: side, content: text });
  }
  const unanswered = turns.at(-1)?.role === 'user' ? turns.pop().content : '';
  return { turns, prompt: unanswered ? `${unanswered}\n${prompt}` : prompt };
}

/** Shorter than this (in characters), what's been said isn't worth a place of its own in Claude's cache. */
const CACHED_CHARS = 4000;
/**
 * A long conversation is cached to its end, as the system prompt before it is: the next turn has the same start and
 * reads it back at a tenth of the price, rather than paying for an hour's talk again with every sentence.
 */
function cachedTo(turns) {
  if (turns.reduce((sum, turn) => sum + turn.content.length, 0) < CACHED_CHARS) return turns;
  const last = turns.at(-1);
  return [...turns.slice(0, -1), { ...last, content: [{ type: 'text', text: last.content, cache_control: { type: 'ephemeral' } }] }];
}

/**
 * Whether a model can be given tools to call (requestModel's `tools`): Claude, whose Messages API this client
 * speaks tool use for. The others are asked for JSON as they always were.
 */
export function supportsTools(connection) {
  return (connection?.protocol || (connection?.provider === 'anthropic' ? 'anthropic' : '')) === 'anthropic' && /claude/i.test(String(connection?.model || ''));
}

/** A model asked to use tools it can't be given: the caller asks it the old way, or asks another. */
export class ToolsUnsupportedError extends Error {
  constructor(provider = '') {
    super(`${PROVIDER_NAMES[provider] || 'This model'} can’t be given tools.`);
    this.name = 'ToolsUnsupportedError';
    this.code = 'tools_unsupported';
    this.retryable = false;
  }
}

/**
 * Whether a saved model can run the browser agent's conversation (browser-agent.js): tools called by name, their
 * results and pictures given back, turn after turn. Claude, OpenAI's Responses API, any OpenAI-compatible
 * endpoint and Gemini can. Kept apart from supportsTools, which is Jester Desktop's Claude-only tool mode.
 */
export function agentToolsSupported(connection) {
  if (!connection || connection.provider === 'ollama') return false;
  const protocol = connection.protocol || DEFAULTS[ALIASES[connection.provider] || connection.provider]?.[0] || '';
  if (protocol === 'anthropic') return /claude/i.test(String(connection.model || ''));
  return ['openai-responses', 'openai-compatible', 'gemini'].includes(protocol);
}

const agentText = (blocks) => (Array.isArray(blocks) ? blocks : []).filter((block) => block?.type === 'text').map((block) => block.text).join('\n');
const agentImages = (blocks) => (Array.isArray(blocks) ? blocks : []).filter((block) => block?.type === 'image' && block.image?.data);
const claudeBlock = (block) => block.type === 'image'
  ? { type: 'image', source: { type: 'base64', media_type: block.image.mimeType, data: block.image.data } }
  : { type: 'text', text: String(block.text ?? '') };

/**
 * The browser agent's conversation as this provider takes it. Turns are {role:'user', content:[blocks]},
 * {role:'assistant', text, calls:[{id,name,input}], native?}, {role:'tool', results:[{id, name, content:[blocks],
 * isError?}]}; a block is {type:'text', text} or {type:'image', image:{mimeType, data}}. An assistant turn's
 * `native` (the provider's own reply) goes back unchanged to the model that wrote it: Claude's thinking and
 * Gemini's thought signatures must come back as they were.
 */
function agentRequest(config, { system, tools, conversation, maxOutputTokens, effort = 'low' }) {
  const headers = { 'content-type': 'application/json' };
  const turns = conversation.filter((turn) => turn && typeof turn === 'object');
  const replay = (turn) => turn.native?.protocol === config.protocol && turn.native?.model === config.model ? structuredClone(turn.native.value) : null;
  const calls = (turn) => Array.isArray(turn.calls) ? turn.calls : [];
  let body;
  if (config.protocol === 'anthropic') {
    claudeAuth(config, headers);
    const thinks = claudeThinksByDefault(config.model);
    const messages = [];
    const push = (role, content) => {
      const last = messages.at(-1);
      if (last?.role === role) last.content.push(...content); else messages.push({ role, content: [...content] });
    };
    for (const turn of turns) {
      if (turn.role === 'user') push('user', (turn.content || []).map(claudeBlock));
      else if (turn.role === 'assistant') {
        push('assistant', replay(turn) || [...(turn.text ? [{ type: 'text', text: turn.text }] : []),
          ...calls(turn).map((call) => ({ type: 'tool_use', id: call.id, name: call.name, input: call.input || {} }))]);
      } else if (turn.role === 'tool') {
        push('user', (turn.results || []).map((result) => ({ type: 'tool_result', tool_use_id: result.id,
          content: (result.content || []).length ? result.content.map(claudeBlock) : [{ type: 'text', text: '(done)' }],
          ...(result.isError ? { is_error: true } : {}) })));
      }
    }
    // Read back next turn at a tenth of the price: everything up to here, the tools and the rules.
    const last = messages.at(-1)?.content?.at(-1);
    if (last) last.cache_control = { type: 'ephemeral' };
    const described = tools.map(({ name, description, input_schema: input }) => ({ name, description, input_schema: input }));
    if (described.length) described[described.length - 1].cache_control = { type: 'ephemeral' };
    body = { model: config.model, max_tokens: maxOutputTokens + (thinks ? CLAUDE_THINKING_TOKENS : 0), tools: described,
      system: [{ type: 'text', text: system, cache_control: { type: 'ephemeral' } }], messages,
      // Low effort keeps each turn quick: most turns pick the next few presses, not a plan. Working out the ways to do
      // a task is one, and asks for more (agent-ways.js).
      ...(thinks ? { output_config: { effort: EFFORTS.has(effort) ? effort : 'low' } } : {}) };
  } else if (config.protocol === 'openai-responses') {
    if (config.key) headers.authorization = `Bearer ${config.key}`;
    const reasons = /^(?:o\d|gpt-5)/i.test(config.model);
    const input = [];
    for (const turn of turns) {
      if (turn.role === 'user') {
        input.push({ role: 'user', content: (turn.content || []).map((block) => block.type === 'image'
          ? { type: 'input_image', image_url: dataUrl(block.image) } : { type: 'input_text', text: String(block.text ?? '') }) });
      } else if (turn.role === 'assistant') {
        const native = replay(turn);
        if (native) input.push(...native);
        else {
          if (turn.text) input.push({ role: 'assistant', content: turn.text });
          for (const call of calls(turn)) input.push({ type: 'function_call', call_id: call.id, name: call.name, arguments: JSON.stringify(call.input || {}) });
        }
      } else if (turn.role === 'tool') {
        const pictures = [];
        for (const result of turn.results || []) {
          input.push({ type: 'function_call_output', call_id: result.id, output: agentText(result.content) || '(done)' });
          pictures.push(...agentImages(result.content));
        }
        // A call's output is words: its pictures come after it, as the user's.
        if (pictures.length) input.push({ role: 'user', content: [{ type: 'input_text', text: 'What the calls above showed:' },
          ...pictures.map((block) => ({ type: 'input_image', image_url: dataUrl(block.image) }))] });
      }
    }
    body = { model: config.model, instructions: system, input, store: false,
      tools: tools.map(({ name, description, input_schema: input }) => ({ type: 'function', name, description, parameters: input, strict: false })),
      max_output_tokens: maxOutputTokens + (reasons ? 2000 : 0),
      // Without storage its reasoning comes back sealed, to be handed back with the rest.
      ...(reasons ? { reasoning: { effort: EFFORTS.has(effort) ? effort : 'low' }, include: ['reasoning.encrypted_content'] } : {}) };
  } else if (config.protocol === 'gemini') {
    headers['x-goog-api-key'] = config.key;
    const contents = [];
    for (const turn of turns) {
      if (turn.role === 'user') {
        contents.push({ role: 'user', parts: (turn.content || []).map((block) => block.type === 'image'
          ? { inlineData: { mimeType: block.image.mimeType, data: block.image.data } } : { text: String(block.text ?? '') }) });
      } else if (turn.role === 'assistant') {
        contents.push({ role: 'model', parts: replay(turn) || [...(turn.text ? [{ text: turn.text }] : []),
          ...calls(turn).map((call) => ({ functionCall: { name: call.name, args: call.input || {}, ...(call.id && !call.id.startsWith('call_') ? { id: call.id } : {}) } }))] });
      } else if (turn.role === 'tool') {
        const parts = [];
        const pictures = [];
        for (const result of turn.results || []) {
          parts.push({ functionResponse: { name: result.name, ...(result.id && !result.id.startsWith('call_') ? { id: result.id } : {}),
            response: { result: agentText(result.content) || '(done)', ...(result.isError ? { error: true } : {}) } } });
          pictures.push(...agentImages(result.content));
        }
        contents.push({ role: 'user', parts: [...parts, ...pictures.map((block) => ({ inlineData: { mimeType: block.image.mimeType, data: block.image.data } }))] });
      }
    }
    const pictured = turns.some((turn) => (turn.content || []).some((block) => block?.type === 'image') ||
      (turn.results || []).some((result) => agentImages(result.content).length));
    body = { systemInstruction: { parts: [{ text: system }] }, contents,
      tools: [{ functionDeclarations: tools.map(({ name, description, input_schema: input }) => ({ name, description, parametersJsonSchema: input })) }],
      toolConfig: { functionCallingConfig: { mode: 'AUTO' } },
      generationConfig: { maxOutputTokens: 8192, ...(pictured ? { mediaResolution: 'MEDIA_RESOLUTION_MEDIUM' } : {}) } };
  } else {
    if (config.key) headers.authorization = `Bearer ${config.key}`;
    const messages = [{ role: 'system', content: system }];
    for (const turn of turns) {
      if (turn.role === 'user') {
        const blocks = turn.content || [];
        messages.push({ role: 'user', content: blocks.some((block) => block.type === 'image')
          ? blocks.map((block) => block.type === 'image' ? { type: 'image_url', image_url: { url: dataUrl(block.image) } } : { type: 'text', text: String(block.text ?? '') })
          : agentText(blocks) });
      } else if (turn.role === 'assistant') {
        // Rebuilt rather than replayed: providers add fields of their own they won't take back.
        const made = calls(turn);
        messages.push({ role: 'assistant', content: turn.text || (made.length ? null : ''),
          ...(made.length ? { tool_calls: made.map((call) => ({ id: call.id, type: 'function', function: { name: call.name, arguments: JSON.stringify(call.input || {}) } })) } : {}) });
      } else if (turn.role === 'tool') {
        const pictures = [];
        for (const result of turn.results || []) {
          messages.push({ role: 'tool', tool_call_id: result.id, content: agentText(result.content) || '(done)' });
          pictures.push(...agentImages(result.content));
        }
        if (pictures.length) messages.push({ role: 'user', content: [{ type: 'text', text: 'What the calls above showed:' },
          ...pictures.map((block) => ({ type: 'image_url', image_url: { url: dataUrl(block.image) } }))] });
      }
    }
    body = { model: config.model, messages, tool_choice: 'auto',
      tools: tools.map(({ name, description, input_schema: input }) => ({ type: 'function', function: { name, description, parameters: input } })),
      ...(config.provider === 'groq' ? { max_completion_tokens: maxOutputTokens } : { max_tokens: maxOutputTokens }) };
    if (config.provider === 'groq' && GROQ_GPT_OSS_MODELS.has(config.model)) Object.assign(body, { reasoning_effort: 'low', include_reasoning: false });
  }
  Object.assign(body, routing(config));
  return { url: endpoint(config), init: { method: 'POST', headers, body: JSON.stringify(body), redirect: 'error' } };
}

/** A tool-using reply in one shape whatever wrote it: {text, calls:[{id, name, input}], native, stopReason}. */
export function readAgentReply(config, data) {
  const made = () => `call_${Math.random().toString(36).slice(2, 12)}`;
  const parse = (raw) => {
    if (raw && typeof raw === 'object' && !Array.isArray(raw)) return raw;
    try {
      const value = JSON.parse(raw || '{}');
      return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
    } catch { return { __unreadable: String(raw).slice(0, 300) }; }
  };
  let calls = [];
  let native = null;
  let stopReason = '';
  if (config.protocol === 'anthropic') {
    const content = Array.isArray(data.content) ? data.content : [];
    calls = content.filter((block) => block?.type === 'tool_use' && typeof block.name === 'string')
      .map((block) => ({ id: String(block.id), name: block.name, input: parse(block.input) }));
    native = content;
    stopReason = data.stop_reason || '';
  } else if (config.protocol === 'openai-responses') {
    const output = Array.isArray(data.output) ? data.output : [];
    calls = output.filter((item) => item?.type === 'function_call' && typeof item.name === 'string')
      .map((item) => ({ id: String(item.call_id || item.id || made()), name: item.name, input: parse(item.arguments) }));
    native = output;
    stopReason = data.status || '';
  } else if (config.protocol === 'gemini') {
    const parts = data.candidates?.[0]?.content?.parts || [];
    calls = parts.filter((part) => part?.functionCall?.name).map((part) => ({ id: String(part.functionCall.id || made()), name: part.functionCall.name, input: parse(part.functionCall.args) }));
    native = parts;
    stopReason = data.candidates?.[0]?.finishReason || '';
  } else {
    const message = data.choices?.[0]?.message || {};
    calls = (Array.isArray(message.tool_calls) ? message.tool_calls : []).filter((call) => call?.function?.name)
      .map((call) => ({ id: String(call.id || made()), name: call.function.name, input: parse(call.function.arguments) }));
    stopReason = data.choices?.[0]?.finish_reason || '';
  }
  return { text: extractText(config, data), calls, stopReason,
    native: native ? { protocol: config.protocol, model: config.model, value: native } : null };
}

/** `schema`: the reply's shape for Gemini's structured output — the browser agent's unless
 * a caller with other actions (Jester Desktop) passes its own.
 * `tools` ({name, description, input_schema}[]): what the model may call instead of only answering; then its reply
 * isn't JSON but words and calls, and `messages` carries what's been called and found so far this turn, in the
 * provider's own blocks, after the prompt. */
export function buildModelRequest(config, { system, prompt, images = [], maxOutputTokens = MODEL_REQUEST_LIMITS.maxOutputTokens,
  schema = AGENT_RESPONSE_SCHEMA, history = [], stream = false, plain = false, tools = null, messages = null, conversation = null, asCall = false, effort = 'low' }) {
  const tooled = Array.isArray(tools) && tools.length > 0;
  if (!Number.isInteger(maxOutputTokens) || maxOutputTokens < 1 || maxOutputTokens > 8192) {
    throw new Error('Output token limit must be between 1 and 8192.');
  }
  // The browser agent's own conversation, for any provider that can run it.
  if (tooled && Array.isArray(conversation)) {
    if (!agentToolsSupported(config)) throw new ToolsUnsupportedError(config.provider);
    return agentRequest(config, { system, tools, conversation, maxOutputTokens, effort });
  }
  if (tooled && config.protocol !== 'anthropic') throw new ToolsUnsupportedError(config.provider);
  const pictures = (Array.isArray(images) ? images : []).filter((image) =>
    /^image\/(?:jpeg|png|webp)$/.test(image?.mimeType) && typeof image.data === 'string' && image.data.length > 0);
  const headers = { 'content-type': 'application/json' };
  let body;
  /** The schema Claude is held to, as UNHELD would know it: '' when it isn't held to one. */
  let heldAs = '';
  /** The reply tool Claude is given to answer by, when it is (asCall). */
  let called = null;
  if (config.protocol === 'anthropic') {
    claudeAuth(config, headers);
    const thinks = claudeThinksByDefault(config.model);
    const earlier = alternating(history, prompt);
    // The 5 generation can be held to a schema; the ones before it that can are told apart by no rule worth keeping.
    // `plain`: not for a reply the prompt already spells out, and that's waited on: held to a schema, Haiku 5.5's
    // first word came at 0.9–1.2 s rather than 0.37 s (measured 2026-11-14, the same prompt, cached).
    const fits = thinks && !plain && !tooled ? claudeSchema(schema) : null;
    // One Claude has already refused as too big to compile is asked for in the prompt alone.
    const takes = fits && !UNHELD.has(heldKey(config.model, fits)) ? fits : null;
    heldAs = takes ? heldKey(config.model, takes) : '';
    const held = takes ? { format: { type: 'json_schema', schema: takes } } : {};
    // `asCall`: whoever asked wants a reply it can't be held to given as one call of the reply tool (replyTool), not
    // in words alone, where Claude may write a sentence before it (the desktop agent's, 2026-12-15).
    called = asCall && !plain && !tooled && !takes ? replyTool(schema) : null;
    body = { model: config.model, max_tokens: maxOutputTokens + (thinks ? CLAUDE_THINKING_TOKENS : 0),
      // Before the system prompt in what Claude reads, so cached with it. Not `strict`: held to a grammar, its first
      // word comes later (the schema's half second, above), and a call's input is checked by whoever runs it.
      ...(tooled ? { tools: tools.map(({ name, description, input_schema: input }) => ({ name, description, input_schema: input })) }
        // Streamed (onCall), its input is sent as it's written (`eager_input_streaming`): by default the API holds a
        // call's input back until it's whole, and the desktop agent's first action came 1–2 ms before the reply had
        // ended (2026-12-15, hands-speed). Unheld, the API doesn't check the input: what's acted on is whole JSON
        // only (stream-steps.js), and every action is checked by actions.js before it's done.
        : called ? { tools: [stream ? { ...called, eager_input_streaming: true } : called], tool_choice: { type: 'auto', disable_parallel_tool_use: true } } : {}),
      // The same from one request to the next (a persona, an agent's rules), so it's cached: read back at a tenth
      // of the price for the next five minutes. One too short to cache (512 tokens on the 5 generation) just isn't.
      system: typeof system === 'string' && system.trim() ? [{ type: 'text', text: system, cache_control: { type: 'ephemeral' } }] : system,
      messages: [...cachedTo(earlier.turns), { role: 'user', content: pictures.length ? [...pictures.map((image) =>
        ({ type: 'image', source: { type: 'base64', media_type: image.mimeType, data: image.data } })),
      { type: 'text', text: earlier.prompt }] : earlier.prompt },
      // This turn's calls and their results, as Claude wrote and was told them: its own blocks, unchanged.
      ...(tooled && Array.isArray(messages) ? messages : [])],
      // Low effort keeps each step quick and cheap: a step picks one control. A plan, made once, may ask for more.
      ...(thinks ? { output_config: { effort: EFFORTS.has(effort) ? effort : 'low', ...held } } : {}) };
  } else if (config.protocol === 'gemini') {
    headers['x-goog-api-key'] = config.key;
    const earlier = alternating(history, prompt);
    body = { systemInstruction: { parts: [{ text: system }] },
      contents: [...earlier.turns.map(({ role, content }) => ({ role: role === 'assistant' ? 'model' : 'user', parts: [{ text: content }] })),
        { role: 'user', parts: [{ text: earlier.prompt },
        ...pictures.map((image) => ({ inlineData: { mimeType: image.mimeType, data: image.data } }))] }],
      generationConfig: { responseMimeType: 'application/json', maxOutputTokens,
        // Medium keeps numbered labels legible at a fraction of the default image cost.
        ...(pictures.length ? { mediaResolution: 'MEDIA_RESOLUTION_MEDIUM' } : {}),
        ...(config.provider === 'google' && schema ? { responseJsonSchema: schema } : {}) } };
  } else if (config.protocol === 'openai-responses') {
    if (config.key) headers.authorization = `Bearer ${config.key}`;
    const earlier = alternating(history, prompt);
    body = { model: config.model, instructions: system,
      input: pictures.length ? [...earlier.turns, { role: 'user', content: [{ type: 'input_text', text: earlier.prompt },
        ...pictures.map((image) => ({ type: 'input_image', image_url: dataUrl(image) }))] }]
        : earlier.turns.length ? [...earlier.turns, { role: 'user', content: earlier.prompt }] : earlier.prompt,
      max_output_tokens: maxOutputTokens, store: false, text: { format: { type: 'json_object' } } };
  } else if (ownOllama(config)) {
    body = { model: config.model, messages: [{ role: 'system', content: system }, ...history, { role: 'user', content: prompt,
      ...(pictures.length ? { images: pictures.map((image) => image.data) } : {}) }],
      think: false, format: schema, stream, keep_alive: config.keepAlive || OLLAMA_KEEP_ALIVE,
      options: { num_ctx: config.numCtx, num_predict: maxOutputTokens } };
  } else {
    if (config.key) headers.authorization = `Bearer ${config.key}`;
    body = { model: config.model, messages: [{ role: 'system', content: system }, ...history, { role: 'user',
      content: pictures.length ? [{ type: 'text', text: prompt },
        ...pictures.map((image) => ({ type: 'image_url', image_url: { url: dataUrl(image) } }))] : prompt }],
      ...(config.provider === 'groq' ? { max_completion_tokens: maxOutputTokens } : { max_tokens: maxOutputTokens }),
      response_format: { type: 'json_object' } };
    if (config.provider === 'groq' && GROQ_GPT_OSS_MODELS.has(config.model)) {
      // Groq GPT-OSS supports low effort + include_reasoning, not reasoning_format:
      // https://console.groq.com/docs/reasoning#options-for-reasoning-effort-gpt-oss
      // https://console.groq.com/docs/reasoning#gpt-oss-models
      body.reasoning_effort = 'low';
      body.include_reasoning = false;
    }
    // Thinking counts toward max_tokens: left on, a local model spends the whole
    // budget on it and returns no reply. Plain JSON mode gets half of a small
    // model's plans refused, so it's held to the schema as Gemini is.
    if (config.provider === 'ollama') Object.assign(body, { reasoning_effort: 'none', keep_alive: config.keepAlive || OLLAMA_KEEP_ALIVE,
      response_format: { type: 'json_schema', json_schema: { name: 'reply', schema } } });
  }
  // Sent as it's written, where that's worth having: see streams().
  if (stream && streams(config) && !ownOllama(config)) Object.assign(body, { stream: true }, config.protocol === 'anthropic' ? {} : { stream_options: { include_usage: true } });
  Object.assign(body, routing(config));
  return { url: endpoint(config), init: { method: 'POST', headers, body: JSON.stringify(body), redirect: 'error' }, ...(heldAs ? { held: heldAs } : {}), ...(called ? { called: true } : {}) };
}

/**
 * Whether a reply from this model can be read as it's written (requestModel's onText). Claude takes about a second
 * to answer in three sentences and has the first written a third of a second sooner; a model on this computer writes
 * slower still. Groq's JSON mode sends the whole reply at once either way (measured 2026-11-14), and the others'
 * streams aren't ones this reads, so they're asked as they always were.
 */
export function streams(config) {
  return config?.protocol === 'anthropic' || config?.provider === 'ollama';
}

/** The model answered, but not with a JSON object the host can read. */
export class ModelReplyError extends Error {
  constructor(message = 'The model did not return valid JSON.') {
    super(message);
    this.name = 'ModelReplyError';
    this.code = 'invalid_json';
    this.retryable = false;
  }
}

/**
 * What a reply that wasn't JSON looked like, with none of its words: how long it was, whether there were words before
 * or after an object, how many objects, whether the last was cut short. For the log, beside "did not return valid
 * JSON", which alone says nothing to mend it by. (2026-12-10, the user's own log: Claude Sonnet 5.5, which is too
 * big a schema to be held to for the desktop agent, 4 such replies in one task's 40, each a call wasted.)
 */
export function replyShape(raw) {
  const text = String(raw ?? '').trim();
  const said = [`${text.length} characters`];
  /** Where each outermost object or list starts and ends, strings read as strings. */
  const objects = [];
  let depth = 0;
  let quoted = false;
  let from = -1;
  for (let at = 0; at < text.length; at += 1) {
    const char = text[at];
    if (quoted) {
      if (char === '\\') at += 1;
      else if (char === '"') quoted = false;
    } else if (char === '"' && depth > 0) quoted = true;
    else if (char === '{' || char === '[') {
      if (depth === 0) from = at;
      depth += 1;
    } else if ((char === '}' || char === ']') && depth > 0) {
      depth -= 1;
      if (depth === 0) objects.push([from, at]);
    }
  }
  if (depth > 0) said.push(`${objects.length ? 'its last object' : 'its object'} cut short, ${depth} deep`);
  if (!objects.length && depth === 0) said.push('no object in it');
  if (objects.length > 1) said.push(`${objects.length} objects, one after another`);
  const first = objects[0]?.[0] ?? (depth > 0 ? from : -1);
  if (first > 0) said.push(`${first} characters of words before ${objects.length > 1 ? 'the first' : 'the object'}`);
  const last = objects.at(-1)?.[1] ?? -1;
  if (depth === 0 && last >= 0 && last < text.length - 1) said.push(`${text.length - 1 - last} characters of words after ${objects.length > 1 ? 'the last' : 'it'}`);
  if (objects.length === 1 && depth === 0 && first === 0 && last === text.length - 1) said.push('one object, written wrongly');
  return said.join(', ');
}

export function parseModelJson(raw) {
  if (typeof raw !== 'string' || !raw.trim()) throw new ModelReplyError('The model returned no text.');
  // A fenced block, or a fence left on one side of it ("{…}\n```": Claude Sonnet 5.5, 2026-12-01). Never an object
  // fished out of words around it.
  const text = raw.trim().replace(/^```(?:json)?\s*([\s\S]*?)\s*```$/i, '$1').replace(/^```(?:json)?\s*(?=[{[])/i, '').replace(/(?<=[}\]])\s*```$/, '');
  try { return JSON.parse(text); } catch {
    // Its shape goes with it for whoever logs the failure: never its words, which may be the screen's.
    throw Object.assign(new ModelReplyError(), { shape: replyShape(text) });
  }
}

/**
 * The reply Claude gave by calling the reply tool (asCall): the call's input, and any words beside it left unread.
 * With no call, what it wrote is read as any reply is (parseModelJson): the object alone, or nothing.
 */
export function calledReply(data, raw) {
  const calls = (Array.isArray(data?.content) ? data.content : []).filter((block) => block?.type === 'tool_use' && block.name === REPLY_TOOL);
  if (!calls.length) return parseModelJson(raw);
  // One call at most is asked for (disable_parallel_tool_use); two would be two replies, and neither is guessed at.
  if (calls.length > 1) throw Object.assign(new ModelReplyError(), { shape: `${calls.length} calls of the reply tool` });
  const { input } = calls[0];
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw Object.assign(new ModelReplyError(), { shape: 'a call of the reply tool with no object' });
  return input;
}

/** Whether the provider stopped the reply at its output limit, leaving it incomplete. */
function truncated(config, data) {
  if (config.protocol === 'anthropic') return data.stop_reason === 'max_tokens';
  if (config.protocol === 'gemini') return data.candidates?.[0]?.finishReason === 'MAX_TOKENS';
  if (config.protocol === 'openai-responses') {
    return data.status === 'incomplete' && data.incomplete_details?.reason === 'max_output_tokens';
  }
  return data.choices?.[0]?.finish_reason === 'length';
}

function extractText(config, data) {
  if (config.protocol === 'anthropic') return (data.content || []).filter((part) => part.type === 'text').map((part) => part.text).join('');
  if (config.protocol === 'gemini') return (data.candidates?.[0]?.content?.parts || []).filter((part) => !part.thought).map((part) => part.text || '').join('');
  if (config.protocol === 'openai-responses') {
    return (data.output || []).filter((item) => item.type === 'message').flatMap((item) => item.content || [])
      .filter((part) => part.type === 'output_text').map((part) => part.text).join('') || data.output_text || '';
  }
  const content = data.choices?.[0]?.message?.content;
  return typeof content === 'string' ? content
    : Array.isArray(content) ? content.filter((part) => part.type === 'text').map((part) => part.text).join('') : '';
}

export class ModelTimeoutError extends Error {
  constructor() {
    super('The model took too long to answer. The task is paused.');
    this.name = 'ModelTimeoutError';
    this.code = 'model_timeout';
    this.retryable = false;
  }
}

export class ModelTruncatedError extends Error {
  /**
   * @param {string} [partial]  what it had written, for a caller that can use part of a reply (`keepPartial`)
   * @param {boolean} [calling]  and it had begun to call a tool
   */
  constructor(provider, partial = '', calling = false) {
    super(`${PROVIDER_NAMES[provider] || 'The model'} reached its response limit before completing an action. The task is paused.`);
    Object.defineProperty(this, 'partial', { value: partial, enumerable: false });
    Object.defineProperty(this, 'calling', { value: calling, enumerable: false });
    this.name = 'ModelTruncatedError';
    this.code = 'model_output_truncated';
    this.provider = provider;
    this.retryable = false;
  }
}

export class RateLimitError extends Error {
  constructor({ provider, retryAfterMs = null, daily = false }) {
    const delay = retryAfterMs === null ? '' : ` Try again in ${Math.max(1, Math.ceil(retryAfterMs / 1000))} seconds.`;
    super(daily ? `${provider} has reached its daily allowance. Resume after the allowance resets.`
      : `${provider} is rate limited.${delay}`);
    this.name = 'RateLimitError';
    this.code = 'rate_limit';
    this.status = 429;
    this.provider = provider;
    this.retryAfterMs = retryAfterMs;
    this.retryable = !daily;
  }
}

export class ProviderBusyError extends Error {
  constructor({ provider, status, retryAfterMs = null }) {
    super(`${provider} is temporarily busy. The task is paused.`);
    this.name = 'ProviderBusyError';
    this.code = 'provider_busy';
    this.status = status;
    this.provider = provider;
    this.retryAfterMs = retryAfterMs;
    this.retryable = true;
  }
}

function abortError() { return Object.assign(new Error('cancelled'), { name: 'AbortError' }); }
function abortReason(signal) { return signal?.reason?.code === 'model_timeout' ? signal.reason : abortError(); }
function checkAbort(signal) { if (signal?.aborted) throw abortReason(signal); }

export function abortableDelay(ms, signal) {
  checkAbort(signal);
  return new Promise((resolve, reject) => {
    const onAbort = () => { clearTimeout(timer); signal?.removeEventListener('abort', onAbort); reject(abortReason(signal)); };
    const timer = setTimeout(() => { signal?.removeEventListener('abort', onAbort); resolve(); }, ms);
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

async function readBody(response, signal) {
  if (!response.body?.getReader) {
    const text = await response.text();
    checkAbort(signal);
    if (text.length > MAX_BODY_CHARS) throw new Error('The model response exceeded the size limit.');
    return text;
  }
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  const onAbort = () => { reader.cancel().catch(() => {}); };
  signal?.addEventListener('abort', onAbort, { once: true });
  let text = '';
  try {
    for (;;) {
      checkAbort(signal);
      const { value, done } = await reader.read();
      if (done) break;
      text += decoder.decode(value, { stream: true });
      if (text.length > MAX_BODY_CHARS) throw new Error('The model response exceeded the size limit.');
    }
    return text + decoder.decode();
  } finally {
    signal?.removeEventListener('abort', onAbort);
    // Do not await cancellation: a broken stream must not hold up the timeout.
    reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

/** How a reply over Ollama's own API ended, said as its OpenAI-like one says it. */
const ownEnd = (reply) => ({ stopped: reply.done_reason || 'stop', usage: { prompt_tokens: reply.prompt_eval_count, completion_tokens: reply.eval_count } });
/** A whole reply from it, as the other's body. */
function ownBody(body) {
  let reply;
  try { reply = JSON.parse(body); } catch { return body; }
  if (!reply?.message) return body;
  const { stopped, usage } = ownEnd(reply);
  return JSON.stringify({ choices: [{ message: { content: reply.message.content }, finish_reason: stopped }], usage });
}

/**
 * A reply sent as it's written (server-sent events), read to its end. `onText` is told the reply's text so far each
 * time it grows. What comes back is the body the provider would have sent unstreamed, so everything after reads it
 * the same way. A stream that stops short of its end is the provider failing, not a reply.
 */
async function readEvents(response, signal, { config, onText = null, onCall = null }) {
  const claude = config.protocol === 'anthropic';
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  const onAbort = () => { reader.cancel().catch(() => {}); };
  signal?.addEventListener('abort', onAbort, { once: true });
  let pending = '';
  let read = 0;
  let text = '';
  let usage = null;
  let stopped = null;
  /** Claude's reply as its blocks, put back together: its words, its tool calls, and its thinking, kept as sent. */
  const blocks = [];
  /** A tool call's input, as much of it as has been written, by its block. */
  const partial = new Map();
  const own = ownOllama(config);
  const take = (line) => {
    // Ollama's own API sends a line of JSON at a time, with no "data:" before it.
    if (!own && !line.startsWith('data:')) return;
    const data = (own ? line : line.slice(5)).trim();
    if (!data || data === '[DONE]') return;
    let event;
    try { event = JSON.parse(data); } catch { return; }
    if (event.type === 'error' || (event.error && !event.choices)) {
      const told = typeof event.error === 'string' ? { message: event.error } : event.error || {};
      if (/overloaded|rate_limit/i.test(told.type || '')) throw new ProviderBusyError({ provider: config.provider, status: 529 });
      throw httpError(config, 500, JSON.stringify({ error: told }));
    }
    let more = '';
    if (claude) {
      if (event.type === 'message_start') usage = event.message?.usage || usage;
      else if (event.type === 'content_block_start' && Number.isInteger(event.index)) {
        blocks[event.index] = { ...(event.content_block || {}) };
        if (blocks[event.index].type === 'tool_use') partial.set(event.index, '');
      } else if (event.type === 'content_block_delta') {
        const block = blocks[event.index];
        const delta = event.delta || {};
        if (delta.type === 'text_delta') {
          more = delta.text || '';
          if (block) block.text = `${block.text || ''}${more}`;
        } else if (delta.type === 'input_json_delta') {
          const sofar = `${partial.get(event.index) || ''}${delta.partial_json || ''}`;
          partial.set(event.index, sofar);
          // onCall(name, input so far): a call's input as it's written, for a caller that acts on each part of it as
          // soon as it's whole (the desktop assistant's steps, loop.js) rather than when the reply has ended.
          if (onCall && block?.type === 'tool_use') {
            try { onCall(block.name || '', sofar); } catch { /* a listener's trouble isn't the reply's */ }
          }
        }
        else if (delta.type === 'thinking_delta' && block) block.thinking = `${block.thinking || ''}${delta.thinking || ''}`;
        else if (delta.type === 'signature_delta' && block) block.signature = `${block.signature || ''}${delta.signature || ''}`;
      } else if (event.type === 'content_block_stop' && partial.has(event.index)) {
        // A call's input comes as pieces of JSON: read once it's whole. One that isn't JSON is a call with no
        // input, which whoever runs it refuses, and says so to the model.
        const written = partial.get(event.index);
        partial.delete(event.index);
        try { blocks[event.index].input = written.trim() ? JSON.parse(written) : (blocks[event.index].input || {}); } catch { blocks[event.index].input = {}; }
      } else if (event.type === 'message_delta') {
        stopped = event.delta?.stop_reason ?? stopped;
        if (event.usage) usage = { ...usage, ...event.usage };
      }
    } else if (own) {
      more = typeof event.message?.content === 'string' ? event.message.content : '';
      if (event.done) ({ stopped, usage } = ownEnd(event));
    } else {
      const choice = event.choices?.[0];
      more = typeof choice?.delta?.content === 'string' ? choice.delta.content : '';
      stopped = choice?.finish_reason ?? stopped;
      if (event.usage) usage = event.usage;
    }
    if (!more) return;
    text += more;
    if (!onText) return;
    try { onText(text); } catch { /* a listener's trouble isn't the reply's */ }
  };
  try {
    for (;;) {
      checkAbort(signal);
      const { value, done } = await reader.read();
      if (done) break;
      read += value.length;
      if (read > MAX_BODY_CHARS * 4) throw new Error('The model response exceeded the size limit.');
      pending += decoder.decode(value, { stream: true });
      const lines = pending.split('\n');
      pending = lines.pop();
      for (const line of lines) take(line.replace(/\r$/, ''));
    }
    take((pending + decoder.decode()).trim());
  } finally {
    signal?.removeEventListener('abort', onAbort);
    reader.cancel().catch(() => {});
    reader.releaseLock();
  }
  if (!stopped) throw new ProviderBusyError({ provider: config.provider, status: 502 });
  const content = blocks.filter(Boolean);
  return JSON.stringify(claude ? { content: content.length ? content : [{ type: 'text', text }], stop_reason: stopped, usage }
    : { choices: [{ message: { content: text }, finish_reason: stopped }], usage });
}

/** Timeout covers both fetch headers and the entire response body. `stream`: read it as it's written (readEvents). */
async function fetchBounded(request, { signal, fetchImpl, timeoutMs, stream = null }) {
  checkAbort(signal);
  const controller = new AbortController();
  const onAbort = () => controller.abort(abortReason(signal));
  signal?.addEventListener('abort', onAbort, { once: true });
  const timer = setTimeout(() => controller.abort(new ModelTimeoutError()), timeoutMs);
  let rejectAbort;
  const aborted = new Promise((_, reject) => {
    rejectAbort = () => reject(controller.signal.reason || abortError());
    controller.signal.addEventListener('abort', rejectAbort, { once: true });
  });
  try {
    return await Promise.race([(async () => {
      const response = await fetchImpl(request.url, { ...request.init, signal: controller.signal });
      const events = stream && response.ok && response.body?.getReader && /text\/event-stream|ndjson/i.test(response.headers?.get?.('content-type') || '');
      const body = events ? await readEvents(response, controller.signal, stream) : await readBody(response, controller.signal);
      return { response, body };
    })(), aborted]);
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', onAbort);
    controller.signal.removeEventListener('abort', rejectAbort);
  }
}

function readLimits(headers) {
  const tokens = Number(headers?.get?.('x-ratelimit-limit-tokens'));
  const remaining = Number(headers?.get?.('x-ratelimit-remaining-tokens'));
  if (tokens > 0) limits.tokens = tokens;
  if (remaining >= 0 && headers?.get?.('x-ratelimit-remaining-tokens') !== null) limits.remaining = remaining;
}

function durationMs(text) {
  if (typeof text !== 'string') return null;
  const value = text.trim();
  if (/^\d+(?:\.\d+)?$/.test(value)) return Number(value) * 1000;
  let total = 0;
  let end = 0;
  for (const match of value.matchAll(/(\d+(?:\.\d+)?)\s*(ms|s|m|h|d)/gi)) {
    if (value.slice(end, match.index).trim()) return null;
    total += Number(match[1]) * ({ ms: 1, s: 1000, m: 60000, h: 3600000, d: 86400000 })[match[2].toLowerCase()];
    end = match.index + match[0].length;
  }
  return end && !value.slice(end).trim() && Number.isFinite(total) ? total : null;
}

/**
 * What a provider reports about its own limits: remaining requests and input
 * tokens with their refill times (Groq/OpenAI `x-ratelimit-*`, Anthropic
 * `anthropic-ratelimit-*`), and the quota a Gemini 429 names in its body. A
 * missing field means "not reported", never zero.
 */
export function readRateLimits(headers, body = '', now = Date.now()) {
  const out = {};
  const number = (name) => {
    const raw = headers?.get?.(name);
    const value = raw === null || raw === undefined || String(raw).trim() === '' ? NaN : Number(raw);
    return Number.isFinite(value) && value >= 0 ? value : null;
  };
  const resetAt = (name) => {
    const raw = headers?.get?.(name)?.trim();
    if (!raw) return null;
    const relative = durationMs(raw);
    if (relative !== null) return now + relative;
    const absolute = Date.parse(raw);
    return Number.isFinite(absolute) ? absolute : null;
  };
  // Groq/OpenAI name the field first (x-ratelimit-remaining-tokens); Anthropic names the kind first.
  for (const [header, kind, as] of [[(field, kind) => `x-ratelimit-${field}-${kind}`, 'requests', 'requests'],
    [(field, kind) => `x-ratelimit-${field}-${kind}`, 'tokens', 'tokens'],
    [(field, kind) => `anthropic-ratelimit-${kind}-${field}`, 'requests', 'requests'],
    [(field, kind) => `anthropic-ratelimit-${kind}-${field}`, 'input-tokens', 'tokens']]) {
    const remaining = number(header('remaining', kind));
    if (remaining === null) continue;
    const limit = number(header('limit', kind)), reset = resetAt(header('reset', kind));
    out[as] = { remaining, ...(limit !== null ? { limit } : {}), ...(reset !== null ? { resetAt: reset } : {}) };
  }
  try {
    for (const detail of JSON.parse(body || 'null')?.error?.details || []) {
      if (!/QuotaFailure$/.test(String(detail?.['@type'] || ''))) continue;
      for (const violation of Array.isArray(detail.violations) ? detail.violations : []) {
        const id = String(violation?.quotaId || violation?.quotaMetric || '');
        const limit = Number(violation?.quotaValue);
        const window = /PerMinute/i.test(id) ? 'minute' : /PerDay/i.test(id) ? 'day' : null;
        if (!window || !(limit > 0)) continue;
        (out.quotas ||= []).push({ window, unit: /Tokens/i.test(id) ? 'tokens' : 'requests', limit });
      }
    }
  } catch { /* A body without structured quota details reports nothing. */ }
  return out;
}

/** Preserve the server's minimum delay; never clamp it down to a retry budget. */
export function parseRetryAfterMs(headers, body, now = Date.now()) {
  const candidates = [];
  const header = headers?.get?.('retry-after')?.trim();
  if (header && /^\d+(?:\.\d+)?$/.test(header)) candidates.push(Number(header) * 1000);
  else if (header && /[A-Za-z]{3}/.test(header)) {
    const at = Date.parse(header);
    if (Number.isFinite(at)) {
      candidates.push(Math.max(0, at - now));
      const serverDate = Date.parse(headers?.get?.('date'));
      const age = Number(headers?.get?.('age') || 0);
      if (Number.isFinite(serverDate) && Number.isFinite(age) && age >= 0) {
        candidates.push(Math.max(0, at - serverDate - age * 1000));
      }
    }
  }
  const millis = headers?.get?.('retry-after-ms')?.trim();
  if (millis && /^\d+(?:\.\d+)?$/.test(millis)) candidates.push(Number(millis));
  const inBody = /try again in\s+((?:\d+(?:\.\d+)?\s*(?:ms|s|m|h|d)\s*)+|\d+(?:\.\d+)?)/i.exec(body || '');
  const structured = /"retryDelay"\s*:\s*"([^"]+)"/i.exec(body || '');
  for (const text of [inBody?.[1], structured?.[1]]) {
    const parsed = durationMs(text);
    if (parsed !== null) candidates.push(parsed);
  }
  const usable = candidates.filter((ms) => Number.isFinite(ms) && ms >= 0);
  return usable.length ? Math.ceil(Math.max(...usable)) : null;
}

function httpError(config, status, body) {
  let detail = '';
  let type = '';
  try {
    const told = JSON.parse(body)?.error;
    detail = told?.message || '';
    type = typeof told?.type === 'string' ? told.type.slice(0, 60) : '';
  } catch { /* no provider detail */ }
  if (config.key) detail = String(detail).split(config.key).join('[redacted]');
  detail = String(detail).replace(/\s+/g, ' ').slice(0, 220);
  const message = status === 402 ? `${PROVIDER_NAMES[config.provider] || config.provider} is out of credits for this key. Add credits there, or use another model.`
    : status === 401 || status === 403 ? `${config.provider} rejected the API key. Check Settings.`
    : status === 404 ? `The provider could not find model "${config.model}" or its API endpoint. Check Settings.`
      : `${config.provider} returned ${status}${detail ? `: ${detail}` : ''}`;
  // `type`: the provider's own name for it ("billing_error"), for a caller that covers for some failures and not others.
  return Object.assign(new Error(message), { code: 'http_error', status, retryable: false, ...(type ? { type } : {}) });
}

/** How long the way to a provider is given to open (preconnect): past this, the request itself will open it. */
const PRECONNECT_MS = 3000;

/**
 * Opens the way to a model's provider before it's asked anything (the user, 2026-12-17: "warm the model when his name
 * is heard… open the connection early"): the name lookup, the connection and its encryption, which a request after
 * a few idle seconds otherwise waits on first. A HEAD of the provider's front door, with no key and nothing asked of
 * any model, so it costs nothing and counts against no plan's requests; whatever it answers (most say 404), the
 * connection it came over is kept for the request that follows, if one does soon. Nothing for a model on this
 * computer, which has none of that to wait on.
 * @returns {Promise<{ok:boolean, ms:number, origin:string, status?:number}|null>} null: nothing to open
 */
export async function preconnect(config, { fetchImpl = globalThis.fetch, timeoutMs = PRECONNECT_MS } = {}) {
  let origin;
  try {
    const url = new URL(config?.baseUrl);
    if (url.protocol !== 'https:') return null;
    origin = url.origin;
  } catch {
    return null;
  }
  const started = Date.now();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetchImpl(`${origin}/`, { method: 'HEAD', redirect: 'manual', credentials: 'omit', cache: 'no-store', signal: controller.signal });
    // Nothing to read: let it go, so the connection's free for the request.
    await response?.body?.cancel?.().catch(() => undefined);
    return { ok: true, ms: Date.now() - started, origin, status: response?.status };
  } catch {
    return { ok: false, ms: Date.now() - started, origin };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Asks a model and reads its reply as JSON. `onText(text so far)`: the reply is read as it's written, from the models
 * that send it so (streams()). `plain`: Claude isn't held to the schema, which costs it half a second before its
 * first word; should what it writes then not be JSON, it's asked once more, held to it. `asCall`: Claude, when the
 * schema is too big to be held to, gives its reply as a call of the reply tool (replyTool); other models as ever.
 */
export async function requestModel(options = {}) {
  if (!options.plain || options.tools?.length) return requestOnce(options);
  try {
    return await requestOnce(options);
  } catch (error) {
    if (error?.code !== 'invalid_json' || options.signal?.aborted) throw error;
    return requestOnce({ ...options, plain: false, onText: null, onCall: null });
  }
}

async function requestOnce({ env, config = normalizeModelConfig(env), system, prompt, signal,
  fetchImpl = globalThis.fetch, timeoutMs = MODEL_REQUEST_LIMITS.maxElapsedMs,
  maxElapsedMs = MODEL_REQUEST_LIMITS.maxElapsedMs, maxRetryWaitMs = MODEL_REQUEST_LIMITS.maxRetryWaitMs,
  maxRetries = MODEL_REQUEST_LIMITS.maxRetries, maxOutputTokens = MODEL_REQUEST_LIMITS.maxOutputTokens, onRetry, images = [], schema, history,
  onText = null, onCall = null, plain = false, tools = null, messages = null, conversation = null, asCall = false, effort = 'low' }) {
  checkAbort(signal);
  const tooled = Array.isArray(tools) && tools.length > 0;
  const conversing = tooled && Array.isArray(conversation);
  // onText(text so far): the reply is read as it's written, from the models that send it so (streams()). onCall(name,
  // input so far): Claude's tool call's input, likewise (readEvents).
  const listens = typeof onText === 'function' || (typeof onCall === 'function' && config.protocol === 'anthropic');
  const stream = !conversing && listens && streams(config) ? { config, onText: typeof onText === 'function' ? onText : null, onCall: typeof onCall === 'function' ? onCall : null } : null;
  const build = () => buildModelRequest(config, { system, prompt, images, maxOutputTokens, schema, history, stream: !!stream, plain, tools, messages, conversation, asCall, effort });
  let request = build();
  const bounded = (value, fallback, min, max) => Number.isFinite(value) ? Math.min(max, Math.max(min, value)) : fallback;
  const elapsedLimit = bounded(maxElapsedMs, MODEL_REQUEST_LIMITS.maxElapsedMs, 1, 60000);
  const attemptLimit = bounded(timeoutMs, elapsedLimit, 1, 60000);
  const waitLimit = bounded(maxRetryWaitMs, MODEL_REQUEST_LIMITS.maxRetryWaitMs, 0, 1000);
  const retries = Math.min(1, Math.max(0, Number.isInteger(maxRetries) ? maxRetries : 1));
  const clock = () => globalThis.performance?.now?.() ?? Date.now();
  const startedAt = clock();
  const operation = new AbortController();
  const onAbort = () => operation.abort(abortError());
  signal?.addEventListener('abort', onAbort, { once: true });
  const timer = setTimeout(() => operation.abort(new ModelTimeoutError()), elapsedLimit);
  let attempts = 0;
  let requestMs = 0;
  let retryWaitMs = 0;
  let reservedWaitMs = 0;
  let requestStartedAt = null;
  let waitStartedAt = null;
  const timings = (usage = null) => {
    const metrics = { requestMs: Math.round(requestMs + (requestStartedAt === null ? 0 : clock() - requestStartedAt)),
      retryWaitMs: Math.round(retryWaitMs + (waitStartedAt === null ? 0 : clock() - waitStartedAt)),
      attempts, totalMs: Math.round(clock() - startedAt) };
    const inputTokens = usage?.input_tokens ?? usage?.prompt_tokens ?? usage?.promptTokenCount;
    const outputTokens = usage?.output_tokens ?? usage?.completion_tokens ?? usage?.candidatesTokenCount;
    if (Number.isFinite(inputTokens) && inputTokens >= 0) metrics.inputTokens = inputTokens;
    if (Number.isFinite(outputTokens) && outputTokens >= 0) metrics.outputTokens = outputTokens;
    return metrics;
  };
  let rejectAbort;
  const interrupted = new Promise((_, reject) => {
    rejectAbort = () => reject(operation.signal.reason || abortError());
    operation.signal.addEventListener('abort', rejectAbort, { once: true });
  });
  const run = async () => {
    for (let attempt = 0; attempt <= retries; attempt += 1) {
      checkAbort(operation.signal);
      const remainingMs = elapsedLimit - (clock() - startedAt);
      if (remainingMs <= 0) throw new ModelTimeoutError();
      let response;
      let body;
      attempts += 1;
      requestStartedAt = clock();
      try {
        ({ response, body } = await fetchBounded(request, { signal: operation.signal, fetchImpl,
          timeoutMs: Math.min(attemptLimit, remainingMs), stream }));
      } finally {
        requestMs += clock() - requestStartedAt;
        requestStartedAt = null;
      }
      checkAbort(operation.signal);
      readLimits(response.headers);
      if (ownOllama(config) && !stream) body = ownBody(body);
      if (!response.ok) {
        // Held to a schema Claude can't compile: asked again at once in words alone, which isn't one of its tries.
        if (request.held && response.status === 400 && SCHEMA_REFUSED.test(body)) {
          UNHELD.add(request.held);
          request = build();
          attempt -= 1;
          continue;
        }
        if (![429, 502, 503].includes(response.status)) throw httpError(config, response.status, body);
        // OpenRouter's free models: "Rate limit exceeded: free-models-per-day".
        const daily = response.status === 429 && /per[- ]day|\bRPD\b|\bTPD\b/i.test(body);
        const retryAfterMs = parseRetryAfterMs(response.headers, body);
        const error = response.status === 429 ? new RateLimitError({ provider: config.provider, retryAfterMs, daily })
          : new ProviderBusyError({ provider: config.provider, status: response.status, retryAfterMs });
        error.rateLimits = readRateLimits(response.headers, body);
        const delayMs = Math.max(25, retryAfterMs ?? 250);
        const remaining = elapsedLimit - (clock() - startedAt);
        // A short interactive retry is useful. Longer cooldowns pause once,
        // preserving the actual delay for the UI instead of polling too early.
        if (daily || attempt >= retries || reservedWaitMs + delayMs > waitLimit || delayMs >= remaining) throw error;
        await onRetry?.({ attempt: attempt + 1, nextAttempt: attempt + 2, delayMs, status: response.status,
          provider: config.provider, reason: response.status === 429 ? 'rate_limited' : 'provider_busy' });
        checkAbort(operation.signal);
        if (delayMs >= elapsedLimit - (clock() - startedAt)) throw error;
        reservedWaitMs += delayMs;
        waitStartedAt = clock();
        try { await abortableDelay(delayMs, operation.signal); }
        finally { retryWaitMs += clock() - waitStartedAt; waitStartedAt = null; }
        continue;
      }
      let data;
      try { data = JSON.parse(body); } catch { throw new Error('The provider returned an invalid JSON response.'); }
      if (truncated(config, data)) throw new ModelTruncatedError(config.provider, extractText(config, data), Array.isArray(data?.content) && data.content.some((block) => block?.type === 'tool_use'));
      if (config.protocol === 'anthropic' && data.stop_reason === 'refusal') {
        throw Object.assign(new Error('Claude declined this step. The task is paused.'),
          { code: 'model_refusal', retryable: false });
      }
      const raw = extractText(config, data);
      const usage = data.usage || data.usageMetadata || null;
      if (conversing) {
        return { json: null, ...readAgentReply(config, data), model: config.model, usage, responseChars: raw.length,
          timings: timings(usage), rateLimits: readRateLimits(response.headers) };
      }
      if (tooled) {
        // Given tools, its reply is words and calls, not JSON: `content` is what goes back to it, unchanged, with
        // the calls' results after (thinking blocks included: it reads its own).
        const content = Array.isArray(data.content) ? data.content : [];
        const calls = content.filter((block) => block?.type === 'tool_use' && typeof block.name === 'string')
          .map(({ id, name, input }) => ({ id: String(id), name, input: input && typeof input === 'object' && !Array.isArray(input) ? input : {} }));
        return { json: null, text: raw, content, calls, stopReason: data.stop_reason || '', model: config.model, usage, responseChars: raw.length,
          timings: timings(usage), rateLimits: readRateLimits(response.headers) };
      }
      return { json: request.called ? calledReply(data, raw) : parseModelJson(raw), model: config.model, usage, responseChars: raw.length, timings: timings(usage),
        rateLimits: readRateLimits(response.headers) };
    }
    throw new Error('The model request could not be completed.');
  };
  try {
    return await Promise.race([run(), interrupted]);
  } catch (error) {
    const failure = signal?.aborted ? abortError()
      : config.provider === 'ollama' && error instanceof TypeError ? new Error('Ollama isn’t running. Open it and try again.')
        : error instanceof Error ? error : new Error(String(error));
    failure.timings = timings();
    throw failure;
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', onAbort);
    operation.signal.removeEventListener('abort', rejectAbort);
  }
}

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildModelRequest, readAgentReply, agentToolsSupported, supportsTools, requestModel } from '../jester-extension/src/background/model-client.js';
import { createPooledModelClient } from '../jester-extension/src/background/model-pool.js';
import { agentTools } from '../jester-extension/src/common/agent-tools.js';

const PICTURE = { mimeType: 'image/jpeg', data: 'AAAA' };
const tools = agentTools({ vision: true }).filter((tool) => ['click', 'screenshot', 'finish'].includes(tool.name));
const conversation = (native = null) => [
  { role: 'user', content: [{ type: 'text', text: 'Goal: solve it' }, { type: 'image', image: PICTURE }] },
  { role: 'assistant', text: 'Pressing W.', calls: [{ id: 'call_a', name: 'click', input: { ref: 'ref_1' } }, { id: 'toolu_b', name: 'screenshot', input: {} }], ...(native ? { native } : {}) },
  { role: 'tool', results: [{ id: 'call_a', name: 'click', content: [{ type: 'text', text: 'Clicked button "Letter W" [ref_1].' }] },
    { id: 'toolu_b', name: 'screenshot', content: [{ type: 'text', text: 'Screenshot.' }, { type: 'image', image: PICTURE }] }] },
  { role: 'user', content: [{ type: 'text', text: 'The user said to keep going.' }] }
];
const body = (request) => JSON.parse(request.init.body);
const config = (protocol, extra = {}) => ({ provider: { anthropic: 'anthropic', gemini: 'google', 'openai-responses': 'openai', 'openai-compatible': 'groq' }[protocol],
  protocol, baseUrl: 'https://api.example.test/v1', model: 'test-model', key: 'secret-key', ...extra });

test('which saved models can run the agent: every protocol but this computer’s Ollama; Desktop’s tool mode stays Claude’s', () => {
  assert.equal(agentToolsSupported({ provider: 'anthropic', protocol: 'anthropic', model: 'claude-sonnet-5' }), true);
  assert.equal(agentToolsSupported({ provider: 'openai', protocol: 'openai-responses', model: 'gpt-5.1' }), true);
  assert.equal(agentToolsSupported({ provider: 'google', protocol: 'gemini', model: 'gemini-3-pro' }), true);
  assert.equal(agentToolsSupported({ provider: 'groq', protocol: 'openai-compatible', model: 'openai/gpt-oss-120b' }), true);
  assert.equal(agentToolsSupported({ provider: 'ollama', protocol: 'openai-compatible', model: 'qwen3.5:9b' }), false);
  assert.equal(supportsTools({ provider: 'google', protocol: 'gemini', model: 'gemini-3-pro' }), false, 'Jester Desktop’s tool turns are unchanged');
});

test('Claude: tool results with their pictures in the next user turn, everything cached, its own blocks replayed to the same model', () => {
  const thinking = [{ type: 'thinking', thinking: 'W first.', signature: 'sig' }, { type: 'text', text: 'Pressing W.' },
    { type: 'tool_use', id: 'call_a', name: 'click', input: { ref: 'ref_1' } }, { type: 'tool_use', id: 'toolu_b', name: 'screenshot', input: {} }];
  const sent = body(buildModelRequest(config('anthropic', { model: 'claude-sonnet-5' }), { system: 'Rules.', tools, maxOutputTokens: 2048,
    conversation: conversation({ protocol: 'anthropic', model: 'claude-sonnet-5', value: thinking }) }));
  assert.deepEqual(sent.messages.map((message) => message.role), ['user', 'assistant', 'user']);
  assert.deepEqual(sent.messages[1].content, thinking, 'thinking blocks go back as they were');
  const [click, shot, note] = sent.messages[2].content;
  assert.deepEqual([click.type, click.tool_use_id, shot.type, shot.tool_use_id], ['tool_result', 'call_a', 'tool_result', 'toolu_b']);
  assert.deepEqual(shot.content[1], { type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: 'AAAA' } });
  assert.deepEqual(note, { type: 'text', text: 'The user said to keep going.', cache_control: { type: 'ephemeral' } }, 'the newest block caches all before it');
  assert.deepEqual(sent.tools.at(-1).cache_control, { type: 'ephemeral' });
  assert.deepEqual(sent.system, [{ type: 'text', text: 'Rules.', cache_control: { type: 'ephemeral' } }]);
  assert.equal(sent.max_tokens, 2048 + 1500, 'room for its thinking');
  assert.deepEqual(sent.output_config, { effort: 'low' });
  // Another model, or none recorded: its words and calls, rebuilt.
  const rebuilt = body(buildModelRequest(config('anthropic', { model: 'claude-haiku-5-5' }), { system: 'Rules.', tools, maxOutputTokens: 2048,
    conversation: conversation({ protocol: 'anthropic', model: 'claude-sonnet-5', value: thinking }) }));
  assert.deepEqual(rebuilt.messages[1].content.map((block) => block.type), ['text', 'tool_use', 'tool_use']);
});

test('OpenAI Responses: calls and their outputs by call_id, pictures after them as the user’s, reasoning handed back sealed', () => {
  const sent = body(buildModelRequest(config('openai-responses', { model: 'gpt-5.1' }), { system: 'Rules.', tools, maxOutputTokens: 2048, conversation: conversation() }));
  assert.equal(sent.instructions, 'Rules.');
  assert.deepEqual(sent.include, ['reasoning.encrypted_content']);
  assert.equal(sent.store, false);
  const click = tools.find((tool) => tool.name === 'click');
  assert.deepEqual(sent.tools.find((tool) => tool.name === 'click'), { type: 'function', name: 'click', description: click.description, parameters: click.input_schema, strict: false });
  const kinds = sent.input.map((item) => item.type || item.role);
  assert.deepEqual(kinds, ['user', 'assistant', 'function_call', 'function_call', 'function_call_output', 'function_call_output', 'user', 'user']);
  assert.deepEqual(sent.input[2], { type: 'function_call', call_id: 'call_a', name: 'click', arguments: '{"ref":"ref_1"}' });
  assert.equal(sent.input[5].output, 'Screenshot.');
  assert.deepEqual(sent.input[6].content[1], { type: 'input_image', image_url: 'data:image/jpeg;base64,AAAA' });
  const native = [{ type: 'reasoning', id: 'rs_1', encrypted_content: 'sealed' }, { type: 'function_call', call_id: 'call_a', name: 'click', arguments: '{}' }];
  const replayed = body(buildModelRequest(config('openai-responses', { model: 'gpt-5.1' }), { system: 'Rules.', tools, maxOutputTokens: 2048,
    conversation: conversation({ protocol: 'openai-responses', model: 'gpt-5.1', value: native }) }));
  assert.deepEqual(replayed.input.slice(1, 3), native);
});

test('OpenAI-compatible (Groq paid, OpenRouter): tool_calls and tool messages, pictures in a user message after', () => {
  const sent = body(buildModelRequest(config('openai-compatible', { model: 'meta-llama/llama-4-scout' }), { system: 'Rules.', tools, maxOutputTokens: 2048, conversation: conversation() }));
  assert.equal(sent.tool_choice, 'auto');
  assert.deepEqual(sent.messages.map((message) => message.role), ['system', 'user', 'assistant', 'tool', 'tool', 'user', 'user']);
  assert.deepEqual(sent.messages[2].tool_calls[0], { id: 'call_a', type: 'function', function: { name: 'click', arguments: '{"ref":"ref_1"}' } });
  assert.deepEqual(sent.messages[3], { role: 'tool', tool_call_id: 'call_a', content: 'Clicked button "Letter W" [ref_1].' });
  assert.deepEqual(sent.messages[5].content[1], { type: 'image_url', image_url: { url: 'data:image/jpeg;base64,AAAA' } });
  assert.deepEqual(sent.tools[0].function.parameters, tools[0].input_schema);
  assert.equal(sent.max_completion_tokens, 2048);
});

test('Gemini: functionCall and functionResponse parts, pictures inline, schemas as JSON Schema, its parts replayed', () => {
  const sent = body(buildModelRequest(config('gemini', { model: 'gemini-3-pro' }), { system: 'Rules.', tools, maxOutputTokens: 2048, conversation: conversation() }));
  assert.deepEqual(sent.systemInstruction, { parts: [{ text: 'Rules.' }] });
  assert.deepEqual(sent.contents.map((content) => content.role), ['user', 'model', 'user', 'user']);
  assert.deepEqual(sent.contents[1].parts[1], { functionCall: { name: 'click', args: { ref: 'ref_1' } } }, 'an id Jester made up stays out');
  assert.deepEqual(sent.contents[1].parts[2], { functionCall: { name: 'screenshot', args: {}, id: 'toolu_b' } });
  assert.deepEqual(sent.contents[2].parts[0], { functionResponse: { name: 'click', response: { result: 'Clicked button "Letter W" [ref_1].' } } });
  assert.deepEqual(sent.contents[2].parts.at(-1), { inlineData: { mimeType: 'image/jpeg', data: 'AAAA' } });
  assert.deepEqual(sent.tools[0].functionDeclarations[0].parametersJsonSchema, tools[0].input_schema);
  const parts = [{ functionCall: { name: 'click', args: { ref: 'ref_1' } }, thoughtSignature: 'sig' }];
  const replayed = body(buildModelRequest(config('gemini', { model: 'gemini-3-pro' }), { system: 'Rules.', tools, maxOutputTokens: 2048,
    conversation: conversation({ protocol: 'gemini', model: 'gemini-3-pro', value: parts }) }));
  assert.deepEqual(replayed.contents[1].parts, parts, 'its thought signature goes back');
});

test('a tool-using reply reads the same whatever wrote it', () => {
  const claude = readAgentReply(config('anthropic'), { stop_reason: 'tool_use', content: [{ type: 'text', text: 'On it.' }, { type: 'tool_use', id: 'toolu_1', name: 'click', input: { ref: 'ref_2' } }] });
  assert.deepEqual([claude.text, claude.calls], ['On it.', [{ id: 'toolu_1', name: 'click', input: { ref: 'ref_2' } }]]);
  assert.equal(claude.native.protocol, 'anthropic');
  const responses = readAgentReply(config('openai-responses'), { status: 'completed', output: [
    { type: 'reasoning', id: 'rs_1' }, { type: 'function_call', call_id: 'call_9', name: 'click', arguments: '{"ref":"ref_2"}' }] });
  assert.deepEqual(responses.calls, [{ id: 'call_9', name: 'click', input: { ref: 'ref_2' } }]);
  const compatible = readAgentReply(config('openai-compatible'), { choices: [{ finish_reason: 'tool_calls', message: { content: null,
    tool_calls: [{ id: 'c1', type: 'function', function: { name: 'type', arguments: '{"text":"western"}' } }, { id: 'c2', type: 'function', function: { name: 'key', arguments: 'not json' } }] } }] });
  assert.deepEqual(compatible.calls[0], { id: 'c1', name: 'type', input: { text: 'western' } });
  assert.deepEqual(compatible.calls[1].input, { __unreadable: 'not json' });
  assert.equal(compatible.native, null, 'rebuilt, never replayed');
  const gemini = readAgentReply(config('gemini'), { candidates: [{ finishReason: 'STOP', content: { parts: [{ text: 'Done', thought: true }, { functionCall: { name: 'finish', args: { say: 'Done.', success: true } } }] } }] });
  assert.equal(gemini.calls[0].name, 'finish');
  assert.match(gemini.calls[0].id, /^call_/);
  assert.equal(gemini.text, '');
});

test('requestModel takes a conversation to any provider and hands back the calls, its key out of the reply', async () => {
  let seen;
  const fetchImpl = async (url, init) => {
    seen = { url, body: JSON.parse(init.body), headers: init.headers };
    return new Response(JSON.stringify({ choices: [{ finish_reason: 'tool_calls', message: { content: '', tool_calls: [{ id: 'c1', type: 'function', function: { name: 'finish', arguments: '{"say":"Done.","success":true}' } }] } }],
      usage: { prompt_tokens: 900, completion_tokens: 20 } }), { status: 200, headers: { 'content-type': 'application/json' } });
  };
  const reply = await requestModel({ config: config('openai-compatible', { provider: 'custom' }), system: 'Rules.', tools, conversation: conversation(), maxOutputTokens: 2048, fetchImpl, maxElapsedMs: 60000 });
  assert.equal(seen.url, 'https://api.example.test/v1/chat/completions');
  assert.equal(seen.headers.authorization, 'Bearer secret-key');
  assert.deepEqual(reply.calls, [{ id: 'c1', name: 'finish', input: { say: 'Done.', success: true } }]);
  assert.equal(reply.json, null);
});

test('the pool keeps the agent to the paid model it chose, and pictures to models that read them', async () => {
  const saved = [
    { id: 'free', provider: 'groq', protocol: 'openai-compatible', model: 'openai/gpt-oss-120b', key: 'k1', plan: 'free', baseUrl: 'https://api.groq.com/openai/v1' },
    { id: 'paid', provider: 'anthropic', protocol: 'anthropic', model: 'claude-sonnet-5', key: 'k2', plan: 'paid', baseUrl: 'https://api.anthropic.com/v1' }
  ];
  const used = [];
  const pool = createPooledModelClient({ load: async () => saved, markLimited: async () => undefined,
    governor: { waitMs: async () => 0, record: async () => undefined, tokensPerMinute: async () => null },
    request: async (options) => { used.push(options.config.model); return { calls: [], text: 'ok', timings: {} }; } });
  await pool({ system: 'Rules.', tools, conversation: conversation(), accept: (connection) => connection.id === 'paid' });
  assert.deepEqual(used, ['claude-sonnet-5']);
  await assert.rejects(pool({ system: 'Rules.', tools, conversation: conversation(), accept: (connection) => connection.id === 'free' }), /read screenshots/,
    'a conversation with pictures in it never goes to a model that can’t read them');
});

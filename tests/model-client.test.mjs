import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeModelConfig, buildModelRequest, requestModel, parseModelJson, parseRetryAfterMs,
  RateLimitError, ProviderBusyError, ModelTimeoutError, ModelTruncatedError, ModelReplyError, MODEL_REQUEST_LIMITS,
  claudeThinksByDefault, claudeTakesSchema, claudeSchema, forgetRefusedSchemas, grammarShape, REPLY_TOOL, replyTool, calledReply } from '../jester-extension/src/background/model-client.js';
import { AGENT_RESPONSE_SCHEMA } from '../jester-extension/src/common/agent-response-schema.js';

const key = 'user-secret-api-key';
const reply = JSON.stringify({ action: { action: 'finish', say: 'Playing.', success: true } });
const jsonResponse = (value, status = 200, headers = {}) => new Response(JSON.stringify(value), {
  status, headers: { 'content-type': 'application/json', ...headers }
});
const chat = (content = reply) => jsonResponse({ choices: [{ message: { content } }] });
const config = (extra = {}) => normalizeModelConfig({ provider: 'groq', key, model: 'my-exact-model', ...extra });

test('provider adapters send the selected model and parse native response formats', async () => {
  const cases = [
    { provider: 'openai', protocol: 'openai-responses', endpoint: 'https://api.openai.com/v1/responses',
      result: { output: [{ type: 'reasoning', content: [] }, { type: 'message', content: [{ type: 'output_text', text: reply }] }] } },
    { provider: 'anthropic', protocol: 'anthropic', endpoint: 'https://api.anthropic.com/v1/messages',
      result: { content: [{ type: 'thinking', thinking: 'hidden' }, { type: 'text', text: reply }] } },
    { provider: 'google', protocol: 'gemini', endpoint: 'https://generativelanguage.googleapis.com/v1beta/models/my-exact-model:generateContent',
      result: { candidates: [{ content: { parts: [{ text: 'hidden', thought: true }, { text: reply }] } }] } },
    { provider: 'groq', protocol: 'openai-compatible', endpoint: 'https://api.groq.com/openai/v1/chat/completions',
      result: { choices: [{ message: { content: reply } }] } },
    { provider: 'custom', protocol: 'openai-compatible', baseUrl: 'https://model.example/v1',
      endpoint: 'https://model.example/v1/chat/completions', result: { choices: [{ message: { content: reply } }] } }
  ];
  for (const item of cases) {
    let sent;
    const result = await requestModel({ env: { ...item, model: 'my-exact-model', key }, system: 'Return JSON.', prompt: 'Play episode 1.',
      fetchImpl: async (url, init) => { sent = { url, init, body: JSON.parse(init.body) }; return jsonResponse(item.result); } });
    assert.equal(sent.url, item.endpoint);
    assert.equal(sent.init.redirect, 'error');
    assert.equal(result.model, 'my-exact-model');
    assert.deepEqual(result.json, JSON.parse(reply));
    assert.equal(sent.url.includes(key), false);
    if (item.provider !== 'google') assert.equal(sent.body.model, 'my-exact-model');
    if (item.provider === 'openai') {
      assert.equal(sent.body.store, false);
      assert.deepEqual(sent.body.text.format, { type: 'json_object' });
    } else if (item.provider === 'anthropic') {
      assert.equal(sent.init.headers['x-api-key'], key);
      assert.equal(sent.init.headers['anthropic-version'], '2023-06-01');
      // Cached: the same from one request to the next, read back at a tenth of the price.
      assert.deepEqual(sent.body.system, [{ type: 'text', text: 'Return JSON.', cache_control: { type: 'ephemeral' } }]);
    } else if (item.provider === 'google') {
      assert.equal(sent.init.headers['x-goog-api-key'], key);
      assert.equal(sent.body.generationConfig.responseMimeType, 'application/json');
    } else assert.equal(sent.init.headers.authorization, `Bearer ${key}`);
  }
});

test('Claude is held to a schema it can take, and asked in words alone for one it can’t', () => {
  const reply = { type: 'object', properties: { say: { type: 'string' }, do: { type: 'string' }, new: { type: 'boolean' },
    note: { type: 'object', properties: { title: { type: 'string' }, open: { type: 'boolean' } }, required: ['title'], additionalProperties: false } },
    required: ['say', 'do', 'new'], additionalProperties: false };
  assert.equal(claudeTakesSchema(reply), true);
  // Limits on numbers, lengths and counts aren't taken, nor an object left open, nor anything unknown.
  for (const not of [
    { type: 'object', properties: { n: { type: 'integer', minimum: 1 } }, required: ['n'], additionalProperties: false },
    { type: 'object', properties: { list: { type: 'array', items: { type: 'string' }, maxItems: 3 } }, additionalProperties: false },
    { type: 'object', properties: { inner: { type: 'object', properties: { a: { type: 'string' } } } }, additionalProperties: false },
    { type: 'object', properties: { a: { type: 'string' } } },
    { type: 'object', properties: { a: { oneOf: [{ type: 'string' }] } }, additionalProperties: false },
    { type: 'string' }, null, [], 'object'
  ]) assert.equal(claudeTakesSchema(not), false, JSON.stringify(not));
  const sent = (model, schema) => JSON.parse(buildModelRequest(config({ provider: 'anthropic', model }), { system: 'JSON', prompt: 'Hi.', schema }).init.body);
  assert.deepEqual(sent('claude-haiku-5-5', reply).output_config, { effort: 'low', format: { type: 'json_schema', schema: reply } });
  // The limits Claude refuses are left out for it (the host checks them on every reply), and a reply that's one of
  // several objects becomes one object with the fields of any: Claude's wants an object at its root.
  const agent = { anyOf: [
    { type: 'object', properties: { task: { type: 'string' }, action: { $ref: '#/$defs/wait' } }, required: ['action'], additionalProperties: false },
    { type: 'object', properties: { task: { type: 'string' }, actions: { type: 'array', items: { $ref: '#/$defs/wait' }, minItems: 1, maxItems: 3 } }, required: ['actions'], additionalProperties: false }
  ], $defs: { wait: { type: 'object', properties: { action: { type: 'string', enum: ['wait'] }, ms: { type: 'integer', minimum: 100, maximum: 3000 } }, required: ['action', 'ms'], additionalProperties: false } } };
  assert.deepEqual(claudeSchema(agent), {
    type: 'object',
    properties: { task: { type: 'string' }, action: { $ref: '#/$defs/wait' }, actions: { type: 'array', items: { $ref: '#/$defs/wait' } } },
    required: [],
    additionalProperties: false,
    $defs: { wait: { type: 'object', properties: { action: { type: 'string', enum: ['wait'] }, ms: { type: 'integer' } }, required: ['action', 'ms'], additionalProperties: false } }
  });
  assert.equal(JSON.stringify(agent).includes('minimum'), true, 'the schema given isn’t changed');
  assert.deepEqual(sent('claude-haiku-5-5', agent).output_config.format.schema, claudeSchema(agent));
  // One it can't be made to take is asked for in words: an object left open, or a shape bigger than Claude compiles
  // quickly (measured 2026-12-01: 8 optional fields in one object were taken, 12 took 33 s, 16 didn't come back).
  assert.equal(claudeSchema({ type: 'object', properties: { a: { type: 'string' } } }), null);
  const wide = (count, prefix = 'f') => ({ type: 'object', properties: Object.fromEntries(Array.from({ length: count }, (_, i) => [`${prefix}${i}`, { type: 'string' }])), required: [], additionalProperties: false });
  assert.notEqual(claudeSchema(wide(8)), null);
  assert.equal(claudeSchema(wide(9)), null);
  // 24 optional in all, over objects of 8, is taken; one more isn't.
  const spread = (last) => ({ type: 'object', properties: { a: wide(8, 'a'), b: wide(8, 'b'), c: wide(last, 'c') }, required: ['a', 'b', 'c'], additionalProperties: false });
  assert.notEqual(claudeSchema(spread(8)), null);
  assert.equal(claudeSchema(spread(9)), null);
  assert.equal(claudeSchema(AGENT_RESPONSE_SCHEMA), null);
  // A definition counts wherever it's used, as Claude's grammar has it: two uses of one with 5 optional fields are 10.
  const twice = { type: 'object', properties: { one: { $ref: '#/$defs/five' }, two: { $ref: '#/$defs/five' } }, required: ['one', 'two'], additionalProperties: false, $defs: { five: wide(5) } };
  assert.deepEqual(grammarShape(twice), { alternatives: 0, optional: 10, optionalInOne: 5, deep: false });
  // One that uses itself has no end: never held.
  assert.equal(claudeSchema({ type: 'object', properties: { next: { $ref: '#/$defs/node' } }, required: [], additionalProperties: false, $defs: { node: { type: 'object', properties: { next: { $ref: '#/$defs/node' } }, required: [], additionalProperties: false } } }), null);
  assert.deepEqual(sent('claude-haiku-5-5', undefined).output_config, { effort: 'low' });
  assert.equal(Object.hasOwn(sent('claude-sonnet-4-6', reply), 'output_config'), false);
  // An empty system prompt can't carry a cache marker.
  assert.equal(JSON.parse(buildModelRequest(config({ provider: 'anthropic', model: 'claude-haiku-5-5' }), { system: '', prompt: 'Hi.' }).init.body).system, '');
});

test('a provider’s own name for a failure comes with it, and never its key', async () => {
  const failing = (status, body) => requestModel({ env: { provider: 'anthropic', model: 'claude-haiku-5-5', key }, system: 'S', prompt: 'P',
    fetchImpl: async () => (typeof body === 'string' ? new Response(body, { status }) : jsonResponse(body, status)) });
  await assert.rejects(failing(400, { type: 'error', error: { type: 'invalid_request_error', message: `Your credit balance is too low to access the Anthropic API. ${key}` } }),
    (err) => err.code === 'http_error' && err.status === 400 && err.type === 'invalid_request_error' && /credit balance is too low/.test(err.message) && !err.message.includes(key));
  await assert.rejects(failing(402, { type: 'error', error: { type: 'billing_error', message: 'Billing problem.' } }), (err) => err.status === 402 && err.type === 'billing_error');
  await assert.rejects(failing(500, 'not json'), (err) => err.status === 500 && !Object.hasOwn(err, 'type'));
});

test('a schema Claude can’t compile is asked for again at once in words, and isn’t held again (2026-12-01)', async () => {
  forgetRefusedSchemas();
  const refusal = 'The compiled grammar is too large, which would cause performance issues. Simplify your tool schemas or reduce the number of strict tools.';
  const bodies = [];
  const fetchImpl = async (_url, init) => {
    const body = JSON.parse(init.body);
    bodies.push(body);
    if (body.output_config?.format) return jsonResponse({ type: 'error', error: { type: 'invalid_request_error', message: refusal } }, 400);
    return jsonResponse({ content: [{ type: 'text', text: reply }], stop_reason: 'end_turn', usage: { input_tokens: 10, output_tokens: 5 } });
  };
  const schema = { type: 'object', properties: { action: { type: 'string' } }, required: ['action'], additionalProperties: false };
  const ask = (model = 'claude-sonnet-5-5', more = {}) => requestModel({ config: config({ provider: 'anthropic', model }), system: 'JSON', prompt: 'Go.', schema, fetchImpl, ...more });
  // The pool asks with no retries of its own (model-pool.js): the second asking isn't one.
  const first = await ask('claude-sonnet-5-5', { maxRetries: 0 });
  assert.deepEqual(first.json, JSON.parse(reply));
  assert.equal(bodies.length, 2);
  assert.deepEqual(bodies[0].output_config.format.schema, schema);
  assert.deepEqual(bodies[1].output_config, { effort: 'low' });
  // From then on that model isn't held to it: no refusal to wait for. Another model still is, until it refuses too.
  await ask();
  assert.equal(bodies.length, 3);
  assert.equal(bodies[2].output_config.format, undefined);
  await ask('claude-haiku-5-5');
  assert.equal(bodies.length, 5);
  assert.ok(bodies[3].output_config.format);
  assert.equal(bodies[4].output_config.format, undefined);
  // "Schema is too complex" is the same refusal, in other words.
  forgetRefusedSchemas();
  const complex = await requestModel({ config: config({ provider: 'anthropic', model: 'claude-haiku-5-5' }), system: 'JSON', prompt: 'Go.', schema, maxRetries: 0,
    fetchImpl: async (_url, init) => (JSON.parse(init.body).output_config?.format ? jsonResponse({ type: 'error', error: { type: 'invalid_request_error', message: 'Schema is too complex.' } }, 400) : jsonResponse({ content: [{ type: 'text', text: reply }], stop_reason: 'end_turn' })) });
  assert.deepEqual(complex.json, JSON.parse(reply));
  // A 400 about anything else is the failure it was, and a request held to no schema isn't asked twice.
  forgetRefusedSchemas();
  let calls = 0;
  await assert.rejects(requestModel({ config: config({ provider: 'anthropic', model: 'claude-haiku-5-5' }), system: 'JSON', prompt: 'Go.', schema, maxRetries: 0,
    fetchImpl: async () => (calls++, jsonResponse({ type: 'error', error: { type: 'invalid_request_error', message: 'messages: text content blocks must be non-empty' } }, 400)) }),
  (err) => err.status === 400 && /non-empty/.test(err.message));
  assert.equal(calls, 1);
  calls = 0;
  await assert.rejects(requestModel({ config: config({ provider: 'anthropic', model: 'claude-haiku-5-5' }), system: 'JSON', prompt: 'Go.', maxRetries: 0,
    fetchImpl: async () => (calls++, jsonResponse({ type: 'error', error: { type: 'invalid_request_error', message: refusal } }, 400)) }),
  (err) => err.status === 400);
  assert.equal(calls, 1);
  forgetRefusedSchemas();
});

test('legacy Groq configuration remains usable without replacing an explicit model', () => {
  const result = normalizeModelConfig({ aiKey: key, aiModel: 'user/model-2026' });
  assert.equal(result.provider, 'groq');
  assert.equal(result.model, 'user/model-2026');
  assert.equal(result.key, key);
});

test('native Gemini requests constrain action output without changing the selected model or other providers', () => {
  const google = config({provider:'google',model:'gemini-3.5-flash-lite'});
  const request = buildModelRequest(google,{system:'Return an action',prompt:'Choose season 3'});
  const body = JSON.parse(request.init.body);
  assert.deepEqual(body.generationConfig.responseJsonSchema,AGENT_RESPONSE_SCHEMA);
  assert.equal(body.generationConfig.responseSchema,undefined);
  assert.equal(body.generationConfig.responseMimeType,'application/json');
  assert.match(request.url,/gemini-3\.5-flash-lite:generateContent$/);
  for (const provider of ['groq','openai','anthropic']) {
    const other = JSON.parse(buildModelRequest(config({provider}),{system:'JSON',prompt:'Task'}).init.body);
    assert.equal(JSON.stringify(other).includes('responseJsonSchema'),false);
  }
});

test('a truncated Gemini action pauses once and is never parsed or retried as executable JSON', async () => {
  let calls=0;
  await assert.rejects(requestModel({config:config({provider:'google'}),system:'JSON',prompt:'Task',
    fetchImpl:async()=>{calls++;return jsonResponse({candidates:[{finishReason:'MAX_TOKENS',
      content:{parts:[{text:'{"action":{"action":"click"'}]}}]});}
  }),error=>{
    assert.ok(error instanceof ModelTruncatedError);
    assert.equal(error.code,'model_output_truncated');
    assert.equal(error.retryable,false);
    assert.equal(error.timings.attempts,1);
    return true;
  });
  assert.equal(calls,1);
});

test('Claude models that think by default get low effort and room to think before the reply', () => {
  for (const model of ['claude-haiku-5-5', 'claude-sonnet-5-5', 'claude-opus-5-5', 'claude-sonnet-5', 'claude-fable-5-1']) {
    assert.equal(claudeThinksByDefault(model), true, model);
    const body = JSON.parse(buildModelRequest(config({ provider: 'anthropic', model }), { system: 'JSON', prompt: 'Play.' }).init.body);
    assert.deepEqual(body.output_config, { effort: 'low' });
    assert.equal(body.max_tokens, MODEL_REQUEST_LIMITS.maxOutputTokens + 1500);
    assert.equal(Object.hasOwn(body, 'thinking'), false);
  }
  // Older models think only when asked, and some reject effort outright.
  for (const model of ['claude-haiku-4-5', 'claude-sonnet-4-6', 'claude-opus-4-8', 'claude-3-5-sonnet-latest']) {
    assert.equal(claudeThinksByDefault(model), false, model);
    const body = JSON.parse(buildModelRequest(config({ provider: 'anthropic', model }), { system: 'JSON', prompt: 'Play.' }).init.body);
    assert.equal(Object.hasOwn(body, 'output_config'), false);
    assert.equal(body.max_tokens, MODEL_REQUEST_LIMITS.maxOutputTokens);
  }
});

test('a reply cut off at the output limit is typed for every provider and never parsed', async () => {
  const partial = '{"action":{"action":"click"';
  const cases = [
    ['anthropic', { content: [{ type: 'thinking', thinking: '' }, { type: 'text', text: partial }], stop_reason: 'max_tokens' }],
    ['anthropic', { content: [{ type: 'thinking', thinking: '' }], stop_reason: 'max_tokens' }],
    ['groq', { choices: [{ message: { content: partial }, finish_reason: 'length' }] }],
    ['openai', { status: 'incomplete', incomplete_details: { reason: 'max_output_tokens' }, output_text: partial }]
  ];
  for (const [provider, result] of cases) {
    await assert.rejects(requestModel({ config: config({ provider }), system: 'JSON', prompt: 'Task',
      fetchImpl: async () => jsonResponse(result) }), (error) => {
      assert.ok(error instanceof ModelTruncatedError, provider);
      assert.equal(error.code, 'model_output_truncated');
      return true;
    });
  }
  await assert.rejects(requestModel({ config: config({ provider: 'anthropic', model: 'claude-haiku-5-5' }), system: 'JSON',
    prompt: 'Task', fetchImpl: async () => jsonResponse({ content: [], stop_reason: 'refusal' }) }),
  { code: 'model_refusal' });
});

test('unreadable replies are typed so the assistant can ask again', () => {
  for (const raw of ['', '   ', '{"action":', 'Sure, clicking it now.']) {
    assert.throws(() => parseModelJson(raw), (error) => {
      assert.ok(error instanceof ModelReplyError);
      assert.equal(error.code, 'invalid_json');
      return true;
    });
  }
});

test('endpoint configuration rejects insecure remote URLs and credentials, permits local models', () => {
  assert.throws(() => config({ provider: 'custom', baseUrl: 'http://remote.example/v1' }), /HTTPS/);
  assert.throws(() => config({ provider: 'custom', baseUrl: 'https://u:p@remote.example/v1' }), /HTTPS/);
  assert.throws(() => config({ provider: 'custom', baseUrl: 'https://remote.example/v1?key=secret' }), /HTTPS/);
  assert.throws(() => normalizeModelConfig({ provider: 'openai', key }), /model ID/);
  const local = normalizeModelConfig({ provider: 'custom', baseUrl: 'http://localhost:11434/v1', model: 'local-model' });
  const request = buildModelRequest(local, { system: 'JSON', prompt: 'Play.' });
  assert.equal(request.init.headers.authorization, undefined);
  assert.equal(request.url, 'http://localhost:11434/v1/chat/completions');
});

test('interactive retry makes at most two attempts and keeps exactly the selected model', async () => {
  const sent = [];
  const result = await requestModel({ config: config(), system: 'JSON', prompt: 'Play.',
    fetchImpl: async (_, init) => {
      sent.push(JSON.parse(init.body).model);
      return sent.length < 2 ? jsonResponse({ error: { message: 'Rate limit' } }, 429, { 'retry-after': '0' }) : chat();
    } });
  assert.equal(result.model, 'my-exact-model');
  assert.deepEqual(sent, ['my-exact-model', 'my-exact-model']);
  assert.equal(result.timings.attempts, 2);
  assert.ok(result.timings.retryWaitMs >= 20);
});

test('retired model and daily quota errors do not switch to another model', async () => {
  for (const [status, message] of [[404, 'model retired'], [429, 'tokens per day exceeded']]) {
    let calls = 0;
    await assert.rejects(requestModel({ config: config(), system: 'JSON', prompt: 'Play.',
      fetchImpl: async () => { calls += 1; return jsonResponse({ error: { message } }, status); } }));
    assert.equal(calls, 1);
  }
});

test('API errors redact the configured key', async () => {
  await assert.rejects(requestModel({ config: config(), system: 'JSON', prompt: 'Play.',
    fetchImpl: async () => jsonResponse({ error: { message: `invalid parameter ${key}` } }, 400) }), (error) => {
    assert.equal(error.message.includes(key), false);
    assert.match(error.message, /redacted/);
    return true;
  });
});

test('timeout includes a stalled fetch even if the transport ignores AbortSignal', async () => {
  await assert.rejects(requestModel({ config: config(), system: 'JSON', prompt: 'Play.', timeoutMs: 15,
    fetchImpl: async () => new Promise(() => {}) }), /too long/);
});

test('timeout remains active while reading the response body', async () => {
  let cancelled = false;
  const body = new ReadableStream({ start(controller) { controller.enqueue(new TextEncoder().encode('{')); },
    cancel() { cancelled = true; } });
  await assert.rejects(requestModel({ config: config(), system: 'JSON', prompt: 'Play.', timeoutMs: 15,
    fetchImpl: async () => new Response(body) }), /too long/);
  assert.equal(cancelled, true);
});

test('AbortSignal cancels rate limit backoff before another request', async () => {
  const controller = new AbortController();
  let calls = 0;
  await assert.rejects(requestModel({ config: config(), system: 'JSON', prompt: 'Play.', signal: controller.signal,
    onRetry: () => controller.abort(), fetchImpl: async () => {
      calls += 1;
      return jsonResponse({ error: { message: 'Try again in 100ms' } }, 429);
    } }), { name: 'AbortError' });
  assert.equal(calls, 1);
});

test('a pre-aborted signal prevents the request', async () => {
  const controller = new AbortController();
  controller.abort();
  let calls = 0;
  await assert.rejects(requestModel({ config: config(), system: 'JSON', prompt: 'Play.', signal: controller.signal,
    fetchImpl: async () => { calls += 1; return chat(); } }), { name: 'AbortError' });
  assert.equal(calls, 0);
});

test('responses are bounded and JSON parsing does not fish an action out of prose', async () => {
  await assert.rejects(requestModel({ config: config(), system: 'JSON', prompt: 'Play.',
    fetchImpl: async () => chat('x'.repeat(70000)) }), /size limit/);
  assert.throws(() => parseModelJson(`Here is the answer: ${reply}`), /valid JSON/);
  assert.deepEqual(parseModelJson(`\`\`\`json\n${reply}\n\`\`\``), JSON.parse(reply));
  // A fence left on one side of it (Claude Sonnet 5.5, 2026-12-01) is still the object; a tool call written out isn't.
  assert.deepEqual(parseModelJson(`${reply}\n\`\`\``), JSON.parse(reply));
  assert.deepEqual(parseModelJson(`\`\`\`json\n${reply}`), JSON.parse(reply));
  assert.throws(() => parseModelJson(`<invoke name="find">\n<parameter name="query">Controls</parameter>\n</invoke>\n\n${reply}`), /valid JSON/);
});

test('a reply too big to hold Claude to comes as a call of the reply tool, its words beside it never read (2026-12-15)', async () => {
  // Past what Claude compiles: 13 alternatives.
  const big = { anyOf: Array.from({ length: 13 }, (_, i) => ({ type: 'object', properties: { [`f${i}`]: { type: 'string', maxLength: 9 } }, required: [`f${i}`], additionalProperties: false })) };
  assert.equal(claudeSchema(big), null);
  const tool = replyTool(big);
  assert.equal(tool.name, REPLY_TOOL);
  assert.equal(tool.input_schema.type, 'object');
  assert.equal(Object.keys(tool.input_schema.properties).length, 13);
  assert.doesNotMatch(JSON.stringify(tool.input_schema), /maxLength/);
  assert.equal(replyTool({ type: 'string' }), null, 'only an object can be a call’s input');
  const step = { f0: 'go' };
  const bodies = [];
  const answer = (content) => async (_url, init) => {
    bodies.push(JSON.parse(init.body));
    return jsonResponse({ content, stop_reason: content.some((block) => block.type === 'tool_use') ? 'tool_use' : 'end_turn', usage: { input_tokens: 9, output_tokens: 9 } });
  };
  const ask = (content, more = {}) => requestModel({ config: config({ provider: 'anthropic', model: 'claude-sonnet-5-5' }), system: 'JSON', prompt: 'Go.', schema: big, asCall: true, maxRetries: 0, fetchImpl: answer(content), ...more });
  // Sonnet 5.5's sentence before its step, the reply that was lost, now beside the call.
  const sentence = { type: 'text', text: 'ChatGPT isn’t installed as an app, so I’ll use the website in Chrome.' };
  const called = await ask([{ type: 'thinking', thinking: '' }, sentence, { type: 'tool_use', id: 't1', name: REPLY_TOOL, input: step }]);
  assert.deepEqual(called.json, step);
  assert.deepEqual(bodies.at(-1).tools, [tool]);
  assert.deepEqual(bodies.at(-1).tool_choice, { type: 'auto', disable_parallel_tool_use: true });
  // No call: the object written alone is read as ever (Haiku 5.5, 8 times of 33); with words around it, still never.
  assert.deepEqual((await ask([{ type: 'text', text: JSON.stringify(step) }])).json, step);
  await assert.rejects(ask([{ type: 'text', text: `${sentence.text}\n\n${JSON.stringify(step)}` }]),
    (err) => err.code === 'invalid_json' && /words before the object/.test(err.shape));
  await assert.rejects(ask([{ type: 'text', text: `<invoke name="find">${JSON.stringify(step)}</invoke>` }]), { code: 'invalid_json' });
  // Two calls are two replies: neither is guessed at. A call of some other tool is no reply.
  await assert.rejects(ask([{ type: 'tool_use', id: 'a', name: REPLY_TOOL, input: step }, { type: 'tool_use', id: 'b', name: REPLY_TOOL, input: { f1: 'x' } }]),
    (err) => err.code === 'invalid_json' && err.shape === '2 calls of the reply tool');
  await assert.rejects(ask([{ type: 'tool_use', id: 'a', name: 'find', input: step }]), { code: 'invalid_json' });
  assert.throws(() => calledReply({ content: [{ type: 'tool_use', name: REPLY_TOOL, input: [] }] }, ''), (err) => err.code === 'invalid_json');
  // Without asCall, a held schema, or another model: as before.
  bodies.length = 0;
  await ask([{ type: 'text', text: JSON.stringify(step) }], { asCall: false });
  assert.equal(bodies[0].tools, undefined);
  const small = { type: 'object', properties: { f0: { type: 'string' } }, required: ['f0'], additionalProperties: false };
  await ask([{ type: 'text', text: JSON.stringify(step) }], { schema: small });
  assert.equal(bodies[1].tools, undefined);
  assert.ok(bodies[1].output_config.format);
  let groq;
  await requestModel({ config: config(), system: 'JSON', prompt: 'Go.', schema: big, asCall: true, fetchImpl: async (_url, init) => { groq = JSON.parse(init.body); return chat(JSON.stringify(step)); } });
  assert.equal(groq.tools, undefined);
});

test('a schema Claude refuses to compile is asked for again as a call, when the reply is wanted as one', async () => {
  forgetRefusedSchemas();
  const schema = { type: 'object', properties: { f0: { type: 'string' } }, required: ['f0'], additionalProperties: false };
  const bodies = [];
  const result = await requestModel({ config: config({ provider: 'anthropic', model: 'claude-haiku-5-5' }), system: 'JSON', prompt: 'Go.', schema, asCall: true, maxRetries: 0,
    fetchImpl: async (_url, init) => {
      const body = JSON.parse(init.body);
      bodies.push(body);
      if (body.output_config?.format) return jsonResponse({ type: 'error', error: { type: 'invalid_request_error', message: 'The compiled grammar is too large, which would cause performance issues.' } }, 400);
      return jsonResponse({ content: [{ type: 'tool_use', id: 't', name: REPLY_TOOL, input: { f0: 'go' } }], stop_reason: 'tool_use' });
    } });
  assert.deepEqual(result.json, { f0: 'go' });
  assert.equal(bodies.length, 2);
  assert.equal(bodies[0].tools, undefined);
  assert.deepEqual(bodies[1].tools.map((tool) => tool.name), [REPLY_TOOL]);
  forgetRefusedSchemas();
});

test('known Groq GPT-OSS models use documented low effort and suppress returned reasoning', () => {
  for (const model of ['openai/gpt-oss-20b', 'openai/gpt-oss-120b']) {
    const request = buildModelRequest(config({ model }), { system: 'JSON', prompt: 'Play.' });
    const body = JSON.parse(request.init.body);
    assert.equal(body.model, model);
    assert.equal(body.reasoning_effort, 'low');
    assert.equal(body.include_reasoning, false);
    assert.equal(Object.hasOwn(body, 'reasoning_format'), false);
    assert.equal(body.max_completion_tokens, 600);
    assert.equal(Object.hasOwn(body, 'max_tokens'), false);
  }
  for (const selected of [config({ model: 'a-different-model' }),
    config({ provider: 'custom', baseUrl: 'https://model.example/v1', model: 'openai/gpt-oss-120b' })]) {
    const body = JSON.parse(buildModelRequest(selected, { system: 'JSON', prompt: 'Play.' }).init.body);
    assert.equal(Object.hasOwn(body, 'reasoning_effort'), false);
    assert.equal(Object.hasOwn(body, 'include_reasoning'), false);
  }
  assert.equal(MODEL_REQUEST_LIMITS.maxElapsedMs, 10000);
  assert.equal(MODEL_REQUEST_LIMITS.maxRetryWaitMs, 1000);
  assert.equal(MODEL_REQUEST_LIMITS.maxRetries, 1);
});

test('an explicit output budget reaches the provider without selecting another model', async () => {
  let sent;
  await requestModel({ config: config({ model: 'openai/gpt-oss-120b' }), system: 'JSON', prompt: 'Play.', maxOutputTokens: 480,
    fetchImpl: async (_, init) => { sent = JSON.parse(init.body); return chat(); } });
  assert.equal(sent.max_completion_tokens, 480);
  assert.equal(sent.model, 'openai/gpt-oss-120b');
});

test('Retry-After preserves actual seconds, dates, milliseconds, and longer body hints', () => {
  const now = Date.parse('2026-10-19T12:00:00Z');
  const cases = [
    [{ 'retry-after': '60' }, '', 60000],
    [{ 'retry-after': 'Mon, 19 Oct 2026 12:00:30 GMT' }, '', 30000],
    [{ 'retry-after': 'Mon, 19 Oct 2026 11:59:59 GMT' }, '', 0],
    [{ 'retry-after-ms': '75' }, '', 75],
    [{ 'retry-after': '1' }, 'Please try again in 1.5s.', 1500],
    [{}, 'Please try again in 1m2.5s.', 62500],
    [{}, '{"retryDelay":"2s"}', 2000],
    [{ 'retry-after': '-3' }, '', null],
    [{ 'retry-after': 'invalid' }, 'Please try again in 80ms.', 80]
  ];
  for (const [headers, body, expected] of cases) assert.equal(parseRetryAfterMs(new Headers(headers), body, now), expected);
  // A client clock ahead of the provider must not cause an early retry.
  assert.equal(parseRetryAfterMs(new Headers({ 'retry-after': 'Mon, 19 Oct 2026 12:00:30 GMT',
    date: 'Mon, 19 Oct 2026 12:00:00 GMT' }), '', now + 60000), 30000);
});

test('long rate limits pause immediately with actual cooldown and no misleading wait banner', async () => {
  let calls = 0;
  let banners = 0;
  await assert.rejects(requestModel({ config: config(), system: 'JSON', prompt: 'Play.', onRetry: () => { banners += 1; },
    fetchImpl: async () => { calls += 1; return jsonResponse({ error: { message: `Try again in 90s. ${key}` } }, 429,
      { 'retry-after': '60' }); } }), (error) => {
    assert.ok(error instanceof RateLimitError);
    assert.equal(error.code, 'rate_limit');
    assert.equal(error.status, 429);
    assert.equal(error.retryAfterMs, 90000);
    assert.equal(error.retryable, true);
    assert.equal(error.timings.attempts, 1);
    assert.equal(error.timings.retryWaitMs, 0);
    assert.equal(error.message.includes(key), false);
    return true;
  });
  assert.equal(calls, 1);
  assert.equal(banners, 0);
});

test('a short retry waits at least the provider delay and reports the precise reason', async () => {
  for (const [status, reason] of [[429, 'rate_limited'], [503, 'provider_busy']]) {
    const starts = [];
    const banners = [];
    const result = await requestModel({ config: config(), system: 'JSON', prompt: 'Play.',
      onRetry: (info) => banners.push(info), fetchImpl: async () => {
        starts.push(performance.now());
        return starts.length === 1 ? jsonResponse({ error: { message: 'Temporarily unavailable' } }, status,
          { 'retry-after': '0.06' }) : chat();
      } });
    assert.ok(starts[1] - starts[0] >= 59, 'Must not retry before the required 60 ms');
    assert.equal(banners.length, 1);
    assert.equal(banners[0].reason, reason);
    assert.equal(banners[0].provider, 'groq');
    assert.equal(banners[0].delayMs, 60);
    assert.equal(banners[0].status, status);
    assert.equal(result.timings.attempts, 2);
  }
});

test('busy and daily quota failures are typed and never multiply automatic retries', async () => {
  for (const status of [502, 503]) {
    let calls = 0;
    await assert.rejects(requestModel({ config: config(), system: 'JSON', prompt: 'Play.', fetchImpl: async () => {
      calls += 1;
      return jsonResponse({ error: { message: 'Busy' } }, status, { 'retry-after': '12' });
    } }), (error) => {
      assert.ok(error instanceof ProviderBusyError);
      assert.equal(error.code, 'provider_busy');
      assert.equal(error.status, status);
      assert.equal(error.retryAfterMs, 12000);
      return true;
    });
    assert.equal(calls, 1);
  }
  await assert.rejects(requestModel({ config: config(), system: 'JSON', prompt: 'Play.',
    fetchImpl: async () => jsonResponse({ error: { message: 'Tokens per day exceeded' } }, 429) }), (error) => {
    assert.ok(error instanceof RateLimitError);
    assert.equal(error.retryable, false);
    assert.equal(error.timings.attempts, 1);
    return true;
  });
  let calls = 0;
  await assert.rejects(requestModel({ config: config(), system: 'JSON', prompt: 'Play.', maxRetries: 99,
    fetchImpl: async () => { calls += 1; return jsonResponse({ error: { message: 'Rate limit' } }, 429, { 'retry-after': '0' }); }
  }), RateLimitError);
  assert.equal(calls, 2);
});

test('the overall deadline includes the first request, retry wait, and a stalled second request', async () => {
  let calls = 0;
  const startedAt = performance.now();
  await assert.rejects(requestModel({ config: config(), system: 'JSON', prompt: 'Play.', maxElapsedMs: 80, timeoutMs: 1000,
    fetchImpl: async () => {
      calls += 1;
      if (calls > 1) return new Promise(() => {});
      await new Promise((resolve) => setTimeout(resolve, 15));
      return jsonResponse({ error: { message: 'Busy' } }, 503, { 'retry-after': '0.03' });
    } }), (error) => {
    assert.ok(error instanceof ModelTimeoutError);
    assert.equal(error.code, 'model_timeout');
    assert.equal(error.timings.attempts, 2);
    assert.ok(error.timings.retryWaitMs >= 25);
    assert.ok(error.timings.requestMs >= 15);
    return true;
  });
  assert.equal(calls, 2);
  assert.ok(performance.now() - startedAt < 400, 'Retry must not receive a fresh 1000 ms timeout');
});

test('a stalled retry callback is covered by the overall deadline', async () => {
  let calls = 0;
  await assert.rejects(requestModel({ config: config(), system: 'JSON', prompt: 'Play.', maxElapsedMs: 60,
    onRetry: async () => new Promise(() => {}), fetchImpl: async () => {
      calls += 1;
      return jsonResponse({ error: { message: 'Busy' } }, 503, { 'retry-after': '0' });
    } }), ModelTimeoutError);
  assert.equal(calls, 1);
});

test('the interactive wait budget never truncates a provider delay to retry early', async () => {
  let calls = 0;
  await assert.rejects(requestModel({ config: config(), system: 'JSON', prompt: 'Play.', maxRetryWaitMs: 20,
    fetchImpl: async () => { calls += 1; return jsonResponse({ error: { message: 'Rate limit' } }, 429,
      { 'retry-after': '0.05' }); } }), (error) => {
    assert.equal(error.retryAfterMs, 50);
    assert.equal(error.timings.retryWaitMs, 0);
    return true;
  });
  assert.equal(calls, 1);
});

test('timings include actual requests, retries, and provider token counts without prompt/key content', async () => {
  const cases = [
    { config: config(), result: { choices: [{ message: { content: reply } }], usage: { prompt_tokens: 42, completion_tokens: 18 } } },
    { config: config({ provider: 'openai' }), result: { output_text: reply, usage: { input_tokens: 42, output_tokens: 18 } } },
    { config: config({ provider: 'anthropic' }), result: { content: [{ type: 'text', text: reply }], usage: { input_tokens: 42, output_tokens: 18 } } },
    { config: config({ provider: 'google' }), result: { candidates: [{ content: { parts: [{ text: reply }] } }], usageMetadata: { promptTokenCount: 42, candidatesTokenCount: 18 } } }
  ];
  for (const item of cases) {
    const result = await requestModel({ config: item.config, system: 'Private prompt', prompt: 'Private command',
      fetchImpl: async () => jsonResponse(item.result) });
    assert.equal(result.timings.inputTokens, 42);
    assert.equal(result.timings.outputTokens, 18);
    assert.equal(result.timings.attempts, 1);
    assert.equal(result.timings.retryWaitMs, 0);
    assert.ok(result.timings.totalMs >= result.timings.requestMs);
    assert.equal(JSON.stringify(result.timings).includes(key), false);
    assert.equal(JSON.stringify(result.timings).includes('Private'), false);
  }
});

test('Ollama needs no key, turns thinking off and keeps its model loaded', () => {
  const selected = normalizeModelConfig({ provider: 'ollama', model: 'qwen3.5:9b' });
  assert.equal(selected.baseUrl, 'http://localhost:11434/v1');
  const request = buildModelRequest(selected, { system: 'JSON', prompt: 'Play.' });
  const body = JSON.parse(request.init.body);
  assert.equal(request.url, 'http://localhost:11434/v1/chat/completions');
  assert.equal(body.reasoning_effort, 'none');
  assert.equal(body.keep_alive, '30m');
  assert.equal(body.max_tokens, 600);
  assert.equal(body.response_format.type, 'json_schema');
  assert.deepEqual(body.response_format.json_schema.schema, AGENT_RESPONSE_SCHEMA);
  assert.equal(Object.hasOwn(request.init.headers, 'authorization'), false);
  const custom = normalizeModelConfig({ provider: 'custom', baseUrl: 'http://localhost:11434/v1', model: 'local' });
  assert.equal(Object.hasOwn(JSON.parse(buildModelRequest(custom, { system: 'JSON', prompt: 'Play.' }).init.body), 'keep_alive'), false);
});

test('a caller can let Ollama free its model sooner, in Ollama\'s own durations only', () => {
  const body = (env) => JSON.parse(buildModelRequest(normalizeModelConfig({ provider: 'ollama', model: 'qwen3.5:9b', ...env }), { system: 'JSON', prompt: 'Hi.' }).init.body);
  assert.equal(body({ keepAlive: '2m' }).keep_alive, '2m');
  assert.equal(body({ keepAlive: '-1' }).keep_alive, '30m');
  assert.equal(body({ keepAlive: '2m; rm' }).keep_alive, '30m');
  assert.equal(Object.hasOwn(normalizeModelConfig({ provider: 'groq', model: 'x', key: 'k', keepAlive: '2m' }), 'keepAlive'), false);
});

test('Ollama not running says so', async () => {
  await assert.rejects(requestModel({ env: { provider: 'ollama', model: 'qwen3.5:9b' }, system: 'JSON', prompt: 'Play.',
    fetchImpl: async () => { throw new TypeError('fetch failed'); } }), /Ollama isn’t running/);
});

test('a conversation’s earlier turns reach every provider, alternating and starting with the user', () => {
  const history = [{ role: 'assistant', content: 'Hello.' }, { role: 'user', content: 'hi' }, { role: 'assistant', content: 'hey' },
    { role: 'assistant', content: 'how can I help?' }, { role: 'user', content: 'wait' }];
  const anthropic = JSON.parse(buildModelRequest(config({ provider: 'anthropic', model: 'claude-haiku-5-5' }), { system: 'JSON', prompt: 'and you?', history }).init.body);
  assert.deepEqual(anthropic.messages, [{ role: 'user', content: 'hi' }, { role: 'assistant', content: 'hey\nhow can I help?' }, { role: 'user', content: 'wait\nand you?' }]);
  const gemini = JSON.parse(buildModelRequest(config({ provider: 'google' }), { system: 'JSON', prompt: 'and you?', history }).init.body);
  assert.deepEqual(gemini.contents.map((turn) => [turn.role, turn.parts[0].text]), [['user', 'hi'], ['model', 'hey\nhow can I help?'], ['user', 'wait\nand you?']]);
  const openai = JSON.parse(buildModelRequest(config({ provider: 'openai' }), { system: 'JSON', prompt: 'and you?', history }).init.body);
  assert.deepEqual(openai.input, [{ role: 'user', content: 'hi' }, { role: 'assistant', content: 'hey\nhow can I help?' }, { role: 'user', content: 'wait\nand you?' }]);
  // Without any, the request is as it always was.
  assert.equal(JSON.parse(buildModelRequest(config({ provider: 'openai' }), { system: 'JSON', prompt: 'Task' }).init.body).input, 'Task');
  assert.equal(JSON.parse(buildModelRequest(config({ provider: 'anthropic', model: 'claude-haiku-5-5' }), { system: 'JSON', prompt: 'Task' }).init.body).messages.length, 1);
});

// 2026-12-10, from the user's own log: "actions: anthropic claude-sonnet-5-5 failed (The model did not return valid
// JSON.)", four times in one task, and nothing to say what the reply had been. Its shape is logged now, never its words.
test('a reply that isn’t JSON is described by its shape, with none of its words', async () => {
  const { parseModelJson, replyShape } = await import('../jester-extension/src/background/model-client.js');
  const shapeOf = (raw) => {
    try {
      parseModelJson(raw);
      return 'parsed';
    } catch (error) {
      assert.equal(error.code, 'invalid_json');
      assert.equal(error.message, 'The model did not return valid JSON.', 'what’s said of it is as it was');
      return error.shape;
    }
  };
  assert.equal(shapeOf('I will click the first result.\n{"action":{"type":"click","id":4}}'), '65 characters, 31 characters of words before the object');
  assert.equal(shapeOf('{"action":{"type":"click","id":4}}\n{"done":true}'), '48 characters, 2 objects, one after another');
  assert.equal(shapeOf('{"a":"x"} Done.'), '15 characters, 6 characters of words after it');
  assert.equal(shapeOf('{"a":1,}'), '8 characters, one object, written wrongly');
  assert.equal(shapeOf('Sorry, I can’t do that.'), '23 characters, no object in it');
  // Brackets inside a string are the string's: this one stops mid-way through its second level.
  assert.equal(shapeOf('{"action":{"type":"type","text":"a } b { c"'), '43 characters, its object cut short, 2 deep');
  assert.equal(shapeOf('{"a":"he said \\"{\\" ok"} so'), '27 characters, 3 characters of words after it');
  // What reads as JSON is read, fenced or not, as before.
  assert.equal(shapeOf('```json\n{"a":1}\n```'), 'parsed');
  // Nothing of what was written is in it: a reply may quote the screen.
  const shape = replyShape('My password is hunter2 {"note":"hunter2"} hunter2');
  assert.doesNotMatch(shape, /hunter2|password|note/);
  assert.match(shape, /^\d+ characters, \d+ characters of words before the object, \d+ characters of words after it$/);
});

// ——— OpenRouter (the user, 2026-12-14: "use openrouter to route the different models that people plug in") ———

test('OpenRouter: Claude through its Messages API with a Bearer key and his tools; the rest through chat completions; backups routed to', async () => {
  const { supportsTools, supportsImages } = await import('../jester-extension/src/background/model-client.js');
  const claude = normalizeModelConfig({ provider: 'openrouter', model: 'anthropic/claude-haiku-5.5, google/gemini-3.8-flash', key });
  assert.equal(claude.protocol, 'anthropic');
  assert.equal(claude.model, 'anthropic/claude-haiku-5.5');
  assert.deepEqual(claude.backups, ['google/gemini-3.8-flash']);
  assert.equal(claude.baseUrl, 'https://openrouter.ai/api/v1');
  assert.equal(supportsTools(claude), true, 'his tool brain, unchanged');
  assert.equal(supportsImages({ provider: 'openrouter', model: 'anthropic/claude-haiku-5.5, z-ai/glm-5.3:free' }), true);
  assert.equal(supportsImages({ provider: 'openrouter', model: 'z-ai/glm-5.3:free' }), false);
  assert.equal(claudeThinksByDefault('anthropic/claude-haiku-5.5'), true, 'a 5-generation Claude, by OpenRouter’s name for it');
  const tools = [{ name: 'search_web', description: 'Look it up.', input_schema: { type: 'object', properties: { question: { type: 'string' } }, required: ['question'] } }];
  const asked = buildModelRequest(claude, { system: 'S', prompt: 'P', plain: true, tools, messages: [] });
  assert.equal(asked.url, 'https://openrouter.ai/api/v1/messages');
  assert.equal(asked.init.headers.authorization, `Bearer ${key}`);
  assert.equal(asked.init.headers['x-api-key'], undefined, 'OpenRouter takes no x-api-key');
  assert.equal(asked.init.headers['anthropic-dangerous-direct-browser-access'], undefined);
  assert.equal(Object.keys(asked.init.headers).some((name) => /referer|title/i.test(name)), false, 'nothing that names the app or the user');
  const body = JSON.parse(asked.init.body);
  assert.equal(body.model, 'anthropic/claude-haiku-5.5');
  assert.deepEqual(body.fallbacks, [{ model: 'google/gemini-3.8-flash' }]);
  assert.equal(body.models, undefined, 'its Messages API takes fallbacks, never with models');
  assert.equal(body.tools[0].name, 'search_web');
  // Any other model: asked for JSON over chat completions, with its backups as OpenRouter's models list.
  const other = normalizeModelConfig({ provider: 'openrouter', model: 'google/gemini-3.8-flash, z-ai/glm-5.3:free, ~recursive/flint-latest:free', key });
  assert.equal(other.protocol, 'openai-compatible');
  assert.equal(supportsTools(other), false);
  const plain = buildModelRequest(other, { system: 'S', prompt: 'P' });
  assert.equal(plain.url, 'https://openrouter.ai/api/v1/chat/completions');
  assert.equal(plain.init.headers.authorization, `Bearer ${key}`);
  const sent = JSON.parse(plain.init.body);
  assert.equal(sent.model, 'google/gemini-3.8-flash');
  assert.deepEqual(sent.models, ['google/gemini-3.8-flash', 'z-ai/glm-5.3:free', '~recursive/flint-latest:free']);
  assert.deepEqual(sent.usage, { include: true }, 'what it cost, for spend');
  assert.equal(sent.max_tokens > 0, true);
  assert.throws(() => buildModelRequest(other, { system: 'S', prompt: 'P', tools, messages: [] }), /can’t be given tools/);
  // A "~anthropic/…-latest" alias is Claude too.
  assert.equal(normalizeModelConfig({ provider: 'openrouter', model: '~anthropic/claude-fable-latest', key }).protocol, 'anthropic');
});

test('OpenRouter: out of credits (402) is said so, and a free model’s day limit is a day’s wait', async () => {
  const ask = (status, body) => requestModel({ env: { provider: 'openrouter', model: 'z-ai/glm-5.3:free', key }, system: 'S', prompt: 'P', maxRetries: 0,
    fetchImpl: async () => jsonResponse(body, status) });
  await assert.rejects(ask(402, { error: { code: 402, message: 'Insufficient credits' } }), /OpenRouter is out of credits for this key/);
  await assert.rejects(ask(429, { error: { code: 429, message: 'Rate limit exceeded: free-models-per-day' } }), (err) => err instanceof RateLimitError && err.retryable === false && /daily allowance/.test(err.message));
});

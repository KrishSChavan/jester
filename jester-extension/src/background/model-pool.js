/** Rotate saved connections only after a provider rate limit; never replay page actions. */
import { loadConnections, coolDownConnection, PROVIDERS } from '../common/credentials.js';
import { requestModel, normalizeModelConfig, MODEL_REQUEST_LIMITS, ModelTimeoutError, abortableDelay, supportsImages, supportsTools, agentToolsSupported } from './model-client.js';
import { createRateGovernor, estimateTokens, usageInputTokens } from './rate-governor.js';

/** Longest a request waits for a per-minute window; past this the task pauses with a countdown. */
export const MAX_PACE_MS = 20000;
/** A request may use this share of a tokens-per-minute ceiling, so a task keeps moving within one. */
const REQUESTS_PER_MINUTE_TARGET = 4;
const providerLabel = (connection) => PROVIDERS[connection.provider]?.label || connection.provider;

export function nextModelCooldown(connections, now = Date.now()) {
  if (!connections.length || connections.some(connection => !(connection.cooldownUntil > now))) return null;
  const next = connections.reduce((first, connection) => connection.cooldownUntil < first.cooldownUntil ? connection : first);
  return { allLimited: true, readyAt: next.cooldownUntil, model: next.model,
    provider: PROVIDERS[next.provider]?.label || next.provider };
}

export class AllModelsRateLimitedError extends Error {
  constructor(cooldown, now = Date.now()) {
    const seconds = Math.max(1, Math.ceil((cooldown.readyAt - now) / 1000));
    super(`All saved models are rate-limited. Next retry: ${cooldown.provider} · ${cooldown.model} in ${seconds} seconds.`);
    this.name = 'AllModelsRateLimitedError';
    this.code = 'all_models_rate_limited';
    this.cooldown = cooldown;
    this.retryAfterMs = Math.max(0, cooldown.readyAt - now);
    this.retryable = true;
  }
}

const abortError = () => Object.assign(new Error('cancelled'), {name:'AbortError'});
const aborted = (signal) => {
  if (signal?.aborted) throw signal.reason?.code === 'model_timeout' ? signal.reason : abortError();
};
/** Settles with `promise`, or rejects the moment `signal` aborts — a stalled storage read included. */
function untilAborted(promise, signal) {
  if (!signal) return promise;
  let onAbort;
  const stop = new Promise((_, reject) => {
    onAbort = () => reject(abortError());
    if (signal.aborted) onAbort(); else signal.addEventListener('abort', onAbort, { once: true });
  });
  return Promise.race([promise, stop]).finally(() => signal.removeEventListener('abort', onAbort));
}

export function createPooledModelClient({
  load = loadConnections, markLimited = coolDownConnection, request = requestModel,
  now = Date.now, clock = () => performance.now(), onSelected, onLimited, onUnavailable,
  governor = createRateGovernor({ now }), onPacing, maxPaceMs = MAX_PACE_MS, delay = abortableDelay
} = {}) {
  // A screenshot goes only to a model that can read one, and tools only to one that can be given them: the browser
  // agent's conversation to any that can run it, Jester Desktop's tool turns to Claude. `accept`: the caller's own
  // limit on which (the browser agent keeps to the paid model it started with).
  const pictured = (options) => options?.images?.length || (Array.isArray(options?.conversation) && options.conversation.some((turn) =>
    (turn?.content || []).some((block) => block?.type === 'image') || (turn?.results || []).some((result) => (result?.content || []).some((block) => block?.type === 'image'))));
  const fits = (options) => (connection) => (!pictured(options) || supportsImages(connection))
    && (!options?.tools?.length || (Array.isArray(options.conversation) ? agentToolsSupported(connection) : supportsTools(connection)))
    && (typeof options?.accept !== 'function' || options.accept(connection));
  const open = async (options) => (await load()).filter(connection => !(connection.cooldownUntil > now()) && fits(options)(connection));
  /** The soonest a pacing wait ends among these connections, as a cooldown. */
  async function pacedCooldown(connections, estimate) {
    if (!connections.length) return null;
    const waits = await Promise.all(connections.map(connection => governor.waitMs(connection, estimate)));
    const shortest = Math.min(...waits);
    const next = connections[waits.indexOf(shortest)];
    return { allLimited: true, readyAt: now()+shortest, model: next.model, provider: providerLabel(next), waitMs: shortest };
  }
  /**
   * Waits out a per-minute window before the request's own time budget starts:
   * a few seconds now costs less than a provider rate-limit error and a paused task.
   */
  async function pace(estimate, options) {
    const signal = options.signal;
    const cooldown = await pacedCooldown(await open(options), estimate);
    if (!(cooldown?.waitMs > 0)) return;
    // `noWait`: whoever asked would rather do without than have the next request wait as well.
    if (options.noWait) throw new AllModelsRateLimitedError(cooldown, now());
    if (cooldown.waitMs > maxPaceMs) {
      await onUnavailable?.(cooldown, signal);
      throw new AllModelsRateLimitedError(cooldown, now());
    }
    await onPacing?.(cooldown, signal);
    await delay(cooldown.waitMs, signal);
  }

  async function pooledModelRequest(options) {
    aborted(options.signal);
    const estimate = estimateTokens(options);
    await untilAborted(pace(estimate, options), options.signal);
    aborted(options.signal);
    const startedAt = clock();
    // A caller may give longer than a reply's ten seconds (Jester Desktop's draft of a script folder, a model reading
    // whole scripts), up to the minute requestModel allows: capped at ten, Claude Haiku ran out of time on one.
    let budget = Number.isFinite(options.maxElapsedMs) ? Math.min(60000, Math.max(1, options.maxElapsedMs)) : MODEL_REQUEST_LIMITS.maxElapsedMs;
    // `longMs`: a reply being read as it's written (onText) has its ten seconds to begin, and then this long in all.
    const longMs = typeof options.onText === 'function' && Number.isFinite(options.longMs) ? Math.min(60000, options.longMs) : 0;
    const tried = new Set();
    const operation = new AbortController();
    const signal = operation.signal;
    const onAbort = () => operation.abort(abortError());
    options.signal?.addEventListener('abort',onAbort,{once:true});
    const expire = (ms) => setTimeout(()=>operation.abort(new ModelTimeoutError()),ms);
    let timer = expire(budget);
    let writing = false;
    const onText = longMs ? (text) => {
      if (!writing) {
        writing = true;
        budget = Math.max(budget, longMs);
        clearTimeout(timer);
        timer = expire(budget-(clock()-startedAt));
      }
      options.onText(text);
    } : options.onText;
    let rejectInterrupted;
    const interrupted = new Promise((_,reject)=>{
      rejectInterrupted = () => reject(signal.reason || abortError());
      signal.addEventListener('abort',rejectInterrupted,{once:true});
    });
    const totals = {requestMs:0,retryWaitMs:0,attempts:0};
    let requestStartedAt = null;
    /** The connection a request is out to: the one that was too slow, if time runs out. */
    let inFlight = null;
    const aggregate = (timings) => {
      totals.requestMs += Number.isFinite(timings?.requestMs) && timings.requestMs >= 0
        ? timings.requestMs : clock()-requestStartedAt;
      if (Number.isFinite(timings?.retryWaitMs) && timings.retryWaitMs >= 0) totals.retryWaitMs += timings.retryWaitMs;
      requestStartedAt = null;
    };
    const timings = (last = {}) => ({...last,...totals,
      requestMs:Math.round(totals.requestMs+(requestStartedAt === null ? 0 : clock()-requestStartedAt)),
      totalMs:Math.round(clock()-startedAt)});
    const run = async () => {
      while (true) {
        aborted(signal);
        const connections = await load();
        aborted(signal);
        if (!connections.length) throw Object.assign(new Error('Connect a model in Settings before continuing.'), {code:'model_pool_empty'});
        if (!connections.some(fits(options))) throw options?.tools?.length && !pictured(options)
          ? Object.assign(new Error('None of your saved models can be given tools.'), {code:'no_tool_model'})
          : Object.assign(new Error(
          'None of your saved models can read screenshots. Add one that can, such as Gemini, in Settings.'), {code:'no_vision_model'});
        // `skip`: connections the caller has seen fail and is covering for (Jester Desktop's model-jobs.js).
        const candidates = connections.filter(connection => !tried.has(connection.id) && !options.skip?.has?.(connection.id)
          && !(connection.cooldownUntil > now()) && fits(options)(connection));
        let selected = null;
        for (const connection of candidates) {
          if (!(await governor.waitMs(connection, estimate))) { selected = connection; break; }
        }
        if (!selected) {
          // Every attempted connection is visited at most once in this request.
          // A very short cooldown may already have expired while another ran.
          const cooldown = nextModelCooldown(connections.filter(fits(options)), now()) || await pacedCooldown(candidates, estimate);
          await onUnavailable?.(cooldown,signal);
          aborted(signal);
          if (!cooldown) throw Object.assign(new Error(
            'Every model tried in this turn was rate-limited. A saved model can be retried now.'
          ), {code:'model_pool_retry_ready',retryAfterMs:0,retryable:true});
          throw new AllModelsRateLimitedError(cooldown, now());
        }
        // A local model may have to load into memory first, on this request's time.
        if (selected.provider === 'ollama' && !Number.isFinite(options.maxElapsedMs)) {
          budget = MODEL_REQUEST_LIMITS.localElapsedMs;
          clearTimeout(timer);
          timer = expire(budget-(clock()-startedAt));
        }
        const remaining = budget-(clock()-startedAt);
        if (remaining <= 0) throw new ModelTimeoutError();
        tried.add(selected.id);
        const config = normalizeModelConfig(selected);
        await onSelected?.({id:selected.id,provider:selected.provider,model:selected.model},signal);
        aborted(signal);
        const requestBudget = budget-(clock()-startedAt);
        if (requestBudget <= 0) throw new ModelTimeoutError();
        totals.attempts++;
        requestStartedAt = clock();
        inFlight = selected;
        try {
          // Its own time is the longest it may come to: the ten seconds it has to begin are held to here (timer).
          const longest = longMs ? Math.max(requestBudget,longMs-(clock()-startedAt)) : requestBudget;
          const result = await request({...options,...(longMs ? {onText} : {}),signal,config,maxElapsedMs:longest,
            timeoutMs:Math.min(longest,options.timeoutMs || longest),maxRetries:0,maxRetryWaitMs:0});
          aggregate(result.timings);
          aborted(signal);
          await governor.record(selected, { inputTokens: usageInputTokens(result.usage) ?? estimate, rateLimits: result.rateLimits });
          return {...result,connectionId:selected.id,provider:selected.provider,timings:timings(result.timings)};
        } catch (error) {
          if (requestStartedAt !== null) aggregate(error.timings);
          aborted(signal);
          // Which connection failed, for a caller that covers for it with the next.
          if (error?.code !== 'rate_limit' || error?.status !== 429) {
            throw error instanceof Error ? Object.assign(error, { connectionId: selected.id, provider: error.provider || selected.provider, model: selected.model }) : error;
          }
          await governor.record(selected, { inputTokens: estimate, rateLimits: error.rateLimits });
          const providerDelay = Number.isFinite(error.retryAfterMs) && error.retryAfterMs >= 0
            ? error.retryAfterMs : error.retryable === false ? 24*60*60*1000 : 60000;
          const readyAt = now()+Math.max(1000,providerDelay);
          await markLimited(selected.id,readyAt);
          aborted(signal);
          await onLimited?.({id:selected.id,provider:selected.provider,model:selected.model,readyAt});
        }
      }
    };
    try {
      return await Promise.race([run(),interrupted]);
    } catch (error) {
      const failure = error instanceof Error ? error : new Error(String(error));
      failure.timings = timings();
      if (failure.code === 'model_timeout' && inFlight && !failure.connectionId) {
        Object.assign(failure, { connectionId: inFlight.id, provider: inFlight.provider, model: inFlight.model });
      }
      throw failure;
    } finally {
      clearTimeout(timer);
      options.signal?.removeEventListener('abort',onAbort);
      signal.removeEventListener('abort',rejectInterrupted);
    }
  }
  /** A connection's tokens a minute, when it has a ceiling that's known. */
  pooledModelRequest.tokensPerMinute = (connection) => governor.tokensPerMinute(connection);
  /** Input tokens the next request should stay under, or null when no ceiling is known. */
  pooledModelRequest.promptBudget = async () => {
    const [first] = await open();
    const tpm = first ? await governor.tokensPerMinute(first) : null;
    return tpm ? Math.floor(tpm / REQUESTS_PER_MINUTE_TARGET) : null;
  };
  return pooledModelRequest;
}

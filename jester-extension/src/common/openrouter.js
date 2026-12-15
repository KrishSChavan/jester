/**
 * OpenRouter (openrouter.ai): one key for hundreds of models from every maker, and its own routing between them. The
 * user, 2026-12-14: "use openrouter to route the different models that people plug in".
 *
 * A saved OpenRouter model is its ID as OpenRouter lists it ("anthropic/claude-haiku-5.5", "google/gemini-3.8-flash",
 * "z-ai/glm-5.3:free"), with up to three backups after it, comma-separated: OpenRouter goes to the next when one is
 * down, rate-limited or refuses (its `models` list on chat completions, `fallbacks` on its Messages API).
 *
 * Claude is asked through OpenRouter's Anthropic-compatible Messages API (POST /api/v1/messages, Bearer key), the
 * same blocks Jester speaks to Anthropic, so his tool calling works unchanged; every other model through its
 * OpenAI-compatible chat completions, asked for JSON as Groq is. Nothing that names the app or the user is sent: the
 * attribution headers OpenRouter takes (HTTP-Referer, X-OpenRouter-Title) are optional and left out.
 */

export const OPENROUTER_URL = 'https://openrouter.ai/api/v1';
/** Backups after the model itself: OpenRouter's Messages API takes three at most. */
export const OPENROUTER_BACKUPS = 3;
/** An OpenRouter model ID: "maker/model", maybe "~" for a latest alias and ":free", ":nitro" or the like after it. */
const MODEL_ID = /^~?[a-z0-9][\w.-]*\/[\w.:@+-]+$/i;

/** The model, then its backups, as written: "anthropic/claude-haiku-5.5, google/gemini-3.8-flash". */
export function routedModels(model) {
  return String(model ?? '').split(',').map((one) => one.trim()).filter(Boolean);
}

/** Why a model field can't be used for OpenRouter, or ''. */
export function openRouterProblem(model) {
  const all = routedModels(model);
  if (!all.length) return 'Enter the model’s ID as OpenRouter lists it, like anthropic/claude-haiku-5.5.';
  if (all.length > 1 + OPENROUTER_BACKUPS) return `Give OpenRouter ${OPENROUTER_BACKUPS} backup models at most, after the first.`;
  const bad = all.find((one) => !MODEL_ID.test(one) || one.length > 120);
  return bad ? `“${bad.slice(0, 60)}” isn’t an OpenRouter model ID: they look like anthropic/claude-haiku-5.5.` : '';
}

/** Claude, by OpenRouter's name for it: asked through its Messages API, tools and all. */
export const openRouterClaude = (model) => /^~?anthropic\/[^,]*claude/i.test(routedModels(model)[0] || '');

/** How a model is asked on OpenRouter. */
export const openRouterProtocol = (model) => (openRouterClaude(model) ? 'anthropic' : 'openai-compatible');

/** Every one of them free (":free"): paced to OpenRouter's free limits (20 a minute). */
export function openRouterFree(model) {
  const all = routedModels(model);
  return all.length > 0 && all.every((one) => /:free$/i.test(one));
}

/** The model without its maker: "anthropic/claude-haiku-5.5" is "claude-haiku-5.5", for what's read from the name. */
export const bareModel = (model) => String(model ?? '').trim().replace(/^~?[a-z0-9][\w.-]*\//i, '');

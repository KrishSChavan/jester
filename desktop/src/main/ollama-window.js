/**
 * How much context this computer's model really has (Ollama's), which nothing Jester was told until 2026-12-25: he
 * sent what he had, and a model with less read only the end of it, his instructions gone and nobody told.
 *
 * What Ollama says it loaded a model with (/api/ps context_length) is what it has, on llama.cpp. Its MLX runner, which
 * runs the safetensors models on a Mac, takes no notice of that figure: qwen3.5:9b, "context_length 4096", was sent
 * 6,088 tokens with a name at the start of them and gave the name back (0.40.14, 2026-12-25). So there it's the
 * model's own.
 *
 * Ollama gives a computer with under 23 GB for models 4,096, and his instructions alone are about that. One on
 * llama.cpp with less than ENOUGH is asked for that much (`numCtx`), and goes on being: a request that doesn't say
 * would have Ollama load it over again with its own default.
 */

const OLLAMA = 'http://127.0.0.1:11434';
const CHECK_MS = 1500;
/** His instructions, a long reply, the notes, and the last twenty-odd lines. */
export const ENOUGH = 8192;

export function createOllamaWindow({ fetchImpl = globalThis.fetch, log = () => undefined } = {}) {
  /** What a model was last found with, by name: known while it isn't loaded. */
  const found = new Map();
  /** The most a model takes, by name. */
  const most = new Map();

  const ask = async (path, body) => {
    const response = await fetchImpl(`${OLLAMA}${path}`, { ...(body ? { method: 'POST', body: JSON.stringify(body) } : {}), signal: AbortSignal.timeout(CHECK_MS) });
    return response.json();
  };

  async function mostOf(model) {
    if (!most.has(model)) {
      const { model_info: info = {} } = await ask('/api/show', { model });
      const [, length] = Object.entries(info).find(([key]) => key.endsWith('.context_length')) || [];
      most.set(model, Number(length) || null);
    }
    return most.get(model);
  }

  /** @returns {Promise<{window?:number, numCtx?:number}>}  nothing of what isn't known */
  return async function windowOf(model) {
    if (!model) return {};
    try {
      const { models = [] } = await ask('/api/ps');
      const loaded = models.find((item) => item.name === model || item.model === model);
      if (!loaded) return found.get(model) || {};
      const has = Number(loaded.context_length) || 0;
      if (loaded.runner === 'mlx') found.set(model, { window: (await mostOf(model)) || has || undefined });
      else if (found.get(model)?.numCtx) return found.get(model);
      else if (has && has < ENOUGH && ((await mostOf(model)) || 0) >= ENOUGH) {
        log(`${model}: Ollama gave it ${has} tokens of context, less than a conversation takes; asked for ${ENOUGH}`);
        found.set(model, { window: ENOUGH, numCtx: ENOUGH });
      } else if (has) found.set(model, { window: has });
    } catch {
      /* not running, or an Ollama that doesn't say: what was known, if anything */
    }
    return found.get(model) || {};
  };
}

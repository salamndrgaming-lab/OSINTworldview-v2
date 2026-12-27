// Groq model defaults for server handlers.
// Keep in sync with scripts/lib/groq-models.mjs and api/_groq.js
// (enforced by tests/groq-models.test.mjs). Override with env vars when a
// model is retired: https://console.groq.com/docs/deprecations
export const GROQ_MODEL = process.env.GROQ_MODEL || 'openai/gpt-oss-120b';
export const GROQ_FAST_MODEL = process.env.GROQ_FAST_MODEL || 'openai/gpt-oss-20b';

// gpt-oss models spend output tokens on hidden reasoning before answering.
const REASONING_HEADROOM = 512;

/** Model-specific request fields for a chat completions body. */
export function modelParams(model: string, maxTokens: number): Record<string, unknown> {
  if (!/gpt-oss/i.test(model)) return { model, max_tokens: maxTokens };
  return {
    model,
    max_tokens: maxTokens + REASONING_HEADROOM,
    reasoning_effort: 'low',
    include_reasoning: false,
  };
}

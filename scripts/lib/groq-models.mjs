/**
 * Single source of truth for Groq models used by seed scripts.
 *
 * Keep the defaults in sync with api/_groq.js and server/_shared/groq.ts.
 * (Edge functions cannot import from scripts/ or server/, hence three copies.
 * tests/groq-models.test.mjs fails if they drift.)
 *
 * When Groq retires a model again, set the GROQ_MODEL / GROQ_FAST_MODEL env
 * vars for an immediate fix, then update the defaults here.
 * Retirement schedule: https://console.groq.com/docs/deprecations
 */
export const GROQ_MODEL = process.env.GROQ_MODEL || 'openai/gpt-oss-120b';
export const GROQ_FAST_MODEL = process.env.GROQ_FAST_MODEL || 'openai/gpt-oss-20b';

/** gpt-oss models spend output tokens on hidden reasoning before answering. */
const REASONING_HEADROOM = 512;

/**
 * Model-specific request fields. Spread into the request body AFTER max_tokens.
 * For gpt-oss: low reasoning effort plus token headroom, otherwise small
 * max_tokens budgets are used up by reasoning and `content` comes back empty.
 */
export function modelParams(model, maxTokens) {
  if (!/gpt-oss/i.test(model)) return { model, max_tokens: maxTokens };
  return {
    model,
    max_tokens: maxTokens + REASONING_HEADROOM,
    reasoning_effort: 'low',
    include_reasoning: false,
  };
}

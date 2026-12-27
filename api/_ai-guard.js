// Protects the shared Groq quota: every on-demand AI call must pass here first.
import { validateApiKey } from './_api-key.js';

const PER_MINUTE = 4;
const DEFAULT_DAILY = 30;

function clientIp(req) {
  return req.headers.get('x-real-ip') || req.headers.get('x-forwarded-for')?.split(',')[0]?.trim() || 'unknown';
}

/**
 * Returns null when the call may proceed, else { status, error }.
 * Fails closed: without Redis there is no way to count, so no AI call is made.
 */
export async function guardAi(req) {
  const auth = validateApiKey(req);
  if (!auth.valid) return { status: 401, error: auth.error };

  const url = process.env.UPSTASH_REDIS_REST_URL;
  const token = process.env.UPSTASH_REDIS_REST_TOKEN;
  if (!url || !token) return { status: 503, error: 'AI is unavailable' };

  const now = new Date();
  const daily = Number(process.env.AI_DAILY_LIMIT) || DEFAULT_DAILY;
  const minuteKey = `ai:min:${clientIp(req)}:${now.toISOString().slice(0, 16)}`;
  const dayKey = `ai:day:${now.toISOString().slice(0, 10)}`;
  const run = async (commands) => {
    const resp = await fetch(`${url}/pipeline`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(commands),
      signal: AbortSignal.timeout(3_000),
    });
    if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
    const rows = await resp.json();
    if (!Number.isInteger(rows?.[0]?.result)) throw new Error('unexpected reply');
    return rows[0].result;
  };
  try {
    // Per-visitor first, so one visitor being limited does not use up the day.
    if (await run([['INCR', minuteKey], ['EXPIRE', minuteKey, 120]]) > PER_MINUTE) return { status: 429, error: 'Too many AI requests. Try again in a minute.' };
    if (await run([['INCR', dayKey], ['EXPIRE', dayKey, 172800]]) > daily) return { status: 429, error: 'The daily AI limit has been reached.' };
    return null;
  } catch {
    return { status: 503, error: 'AI is unavailable' };
  }
}

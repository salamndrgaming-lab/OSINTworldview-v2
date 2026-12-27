#!/usr/bin/env node
/**
 * Decides whether the expensive AI seeds may run this cycle.
 * Exit 0 = run them, exit 1 = not yet. Prints the reason.
 *
 * A full AI cycle makes about 35 Groq calls and the free tier allows 100 per
 * model per day, so the default is one cycle every 11h (twice a day).
 * AI_MIN_HOURS=0 runs them every time (paid tier).
 */
import { getRedisCredentials, loadEnvFile } from './_seed-utils.mjs';

loadEnvFile(import.meta.url);
const hours = process.env.AI_MIN_HOURS ? Number(process.env.AI_MIN_HOURS) : 11;
if (!process.env.GROQ_API_KEY) { console.log('AI seeds: skipped, GROQ_API_KEY is not set'); process.exit(1); }
if (!(hours > 0)) { console.log('AI seeds: running (no minimum interval)'); process.exit(0); }

const { url, token } = getRedisCredentials();
try {
  const resp = await fetch(url, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(['SET', 'pilot:ai-cycle', new Date().toISOString(), 'NX', 'EX', Math.round(hours * 3600)]),
    signal: AbortSignal.timeout(10_000),
  });
  if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
  const due = (await resp.json()).result === 'OK';
  console.log(due ? `AI seeds: running (next in ${hours}h)` : `AI seeds: skipped, last ran under ${hours}h ago`);
  process.exit(due ? 0 : 1);
} catch (err) {
  console.log(`AI seeds: skipped, could not check the budget (${err.message})`);
  process.exit(1);
}

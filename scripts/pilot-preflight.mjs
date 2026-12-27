#!/usr/bin/env node
/**
 * Checks every service the platform depends on, without printing secrets.
 *   npm run pilot:check            all services
 *   ... --redis-only               just the one nothing works without
 * Exit 1 only if a required service is down.
 */
import { loadEnvFile } from './_seed-utils.mjs';
import { GROQ_FAST_MODEL, GROQ_MODEL } from './lib/groq-models.mjs';

loadEnvFile(import.meta.url);
const env = process.env;
const get = (url, headers = {}, init = {}) => fetch(url, { ...init, headers, signal: AbortSignal.timeout(12_000) });
const explain = (err) => {
  const code = err.cause?.code || '';
  if (code === 'ENOTFOUND') return 'the address no longer exists (deleted or wrong URL?)';
  return err.name === 'TimeoutError' ? 'timed out' : code || err.message;
};

const CHECKS = [
  {
    name: 'Redis (Upstash)', required: true, needs: ['UPSTASH_REDIS_REST_URL', 'UPSTASH_REDIS_REST_TOKEN'],
    fix: 'Create or restore the database at console.upstash.com, then update the URL and token.',
    async run() {
      const cmd = async (...c) => {
        const r = await get(env.UPSTASH_REDIS_REST_URL, { Authorization: `Bearer ${env.UPSTASH_REDIS_REST_TOKEN}`, 'Content-Type': 'application/json' }, { method: 'POST', body: JSON.stringify(c) });
        if (r.status === 401) throw new Error('the token was rejected');
        const body = await r.json().catch(() => ({}));
        if (!r.ok || body.error) throw new Error(body.error || `HTTP ${r.status}`);
        return body.result;
      };
      const stamp = String(Date.now());
      await cmd('SET', 'pilot:preflight', stamp, 'EX', '60');
      if (await cmd('GET', 'pilot:preflight') !== stamp) throw new Error('a written value could not be read back');
      return 'read and write work';
    },
  },
  {
    name: 'Groq AI', needs: ['GROQ_API_KEY'], fix: 'Check the key at console.groq.com. If a model is missing, set GROQ_MODEL / GROQ_FAST_MODEL.',
    async run() {
      const r = await get('https://api.groq.com/openai/v1/models', { Authorization: `Bearer ${env.GROQ_API_KEY}` });
      if (!r.ok) throw new Error(r.status === 401 ? 'the key was rejected' : `HTTP ${r.status}`);
      const ids = (await r.json()).data.map((m) => m.id);
      const missing = [GROQ_MODEL, GROQ_FAST_MODEL].filter((m) => !ids.includes(m));
      if (missing.length) throw new Error(`model not available: ${missing.join(', ')}`);
      return `${GROQ_MODEL} and ${GROQ_FAST_MODEL} are available`;
    },
  },
  {
    name: 'Vector search (Upstash)', needs: ['UPSTASH_VECTOR_REST_URL', 'UPSTASH_VECTOR_REST_TOKEN'], fix: 'Recreate the index at console.upstash.com. Search stays off until then.',
    async run() {
      const r = await get(`${env.UPSTASH_VECTOR_REST_URL}/info`, { Authorization: `Bearer ${env.UPSTASH_VECTOR_REST_TOKEN}` });
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      return 'reachable';
    },
  },
  {
    name: 'Neo4j', needs: ['NEO4J_URI', 'NEO4J_PASSWORD'], fix: 'Resume it at console.neo4j.io. The link graph works without it.',
    async run() {
      const host = env.NEO4J_URI.replace(/^[a-z0-9+]+:\/\//, '').replace(/[/:].*$/, '');
      const auth = Buffer.from(`${env.NEO4J_USERNAME || 'neo4j'}:${env.NEO4J_PASSWORD}`).toString('base64');
      const r = await get(`https://${host}/db/${env.NEO4J_DATABASE || 'neo4j'}/query/v2`, { Authorization: `Basic ${auth}`, 'Content-Type': 'application/json' }, { method: 'POST', body: '{"statement":"RETURN 1"}' });
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      return 'awake';
    },
  },
  {
    name: 'Telegram bot', needs: ['TELEGRAM_BOT_TOKEN', 'TELEGRAM_CHAT_ID'], fix: 'Create a new token with @BotFather.',
    async run() {
      const r = await get(`https://api.telegram.org/bot${env.TELEGRAM_BOT_TOKEN}/getMe`);
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      return `@${(await r.json()).result.username}`;
    },
  },
];

const FEED_KEYS = { ACLED_EMAIL: 'ACLED conflicts', NASA_FIRMS_API_KEY: 'fires and thermal spikes', FINNHUB_API_KEY: 'stock quotes', CLOUDFLARE_API_TOKEN: 'internet outages', AISSTREAM_API_KEY: 'ship positions', OTX_API_KEY: 'OTX cyber threats', ABUSEIPDB_API_KEY: 'AbuseIPDB', WINDY_API_KEY: 'webcams' };

let blocked = false;
for (const c of CHECKS.filter((x) => x.required || !process.argv.includes('--redis-only'))) {
  const missing = c.needs.filter((k) => !env[k]);
  let error = missing.length ? `not configured (${missing.join(', ')})` : null;
  if (!error) {
    try { console.log(`  OK    ${c.name}: ${await c.run()}`); } catch (err) { error = explain(err); }
  }
  if (error) {
    // Never let a secret reach the log, even through an error message.
    for (const k of c.needs) if (env[k]) error = error.replaceAll(env[k], '***');
    console.log(`  ${c.required ? 'FAIL ' : 'WARN '} ${c.name}: ${error}\n        ${c.fix}`);
    if (c.required) blocked = true;
  }
}
if (!process.argv.includes('--redis-only')) {
  const off = Object.entries(FEED_KEYS).filter(([k]) => !env[k]).map(([, v]) => v);
  if (off.length) console.log(`  INFO  Feeds without a key (they will be skipped): ${off.join(', ')}`);
}
console.log(blocked ? '\nNot ready: fix the FAIL lines first.' : '\nReady.');
process.exitCode = blocked ? 1 : 0;

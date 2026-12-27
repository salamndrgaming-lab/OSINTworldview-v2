#!/usr/bin/env node
/**
 * Registers the bot's webhook with a secret, so /api/telegram-webhook can prove
 * requests come from Telegram. Re-uses the current URL unless one is given:
 *   node scripts/register-telegram-webhook.mjs [https://your-site/api/telegram-webhook]
 */
import { createHash } from 'node:crypto';
import { loadEnvFile } from './_seed-utils.mjs';

loadEnvFile(import.meta.url);
const token = process.env.TELEGRAM_BOT_TOKEN;
if (!token) { console.log('Telegram: TELEGRAM_BOT_TOKEN is not set, nothing to do'); process.exit(0); }

const call = async (method, body = {}) => {
  const resp = await fetch(`https://api.telegram.org/bot${token}/${method}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(15_000),
  });
  const data = await resp.json();
  if (!data.ok) throw new Error(data.description || `HTTP ${resp.status}`);
  return data.result;
};
try {
  const url = process.argv[2] || (await call('getWebhookInfo')).url;
  if (!url) { console.log('Telegram: no webhook is registered, nothing to secure'); process.exit(0); }
  // Must match webhookSecret() in api/telegram-webhook.js
  const secret = createHash('sha256').update(`webhook:${token}`).digest('hex');
  await call('setWebhook', { url, secret_token: secret, allowed_updates: ['message'] });
  console.log(`Telegram: webhook secured (${new URL(url).host})`);
} catch (err) {
  console.error(`Telegram: could not secure the webhook: ${err.message.replaceAll(token, '***')}`);
  process.exit(1);
}

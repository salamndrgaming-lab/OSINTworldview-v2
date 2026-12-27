import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { LocalStore, startLocalStore } from '../scripts/pilot/local-store.mjs';
import { buildRoutes } from '../scripts/pilot/api-plugin.mjs';
import { classifySeed } from '../scripts/lib/seed-outcome.mjs';
import { buildEntityGraph, countriesIn } from '../scripts/lib/entity-graph.mjs';

const NOW = Date.UTC(2026, 11, 26, 12);

describe('local store', () => {
  it('supports the commands the app uses', () => {
    const s = new LocalStore();
    assert.equal(s.exec(['SET', 'a', '1', 'EX', '60']), 'OK');
    assert.equal(s.exec(['SET', 'a', '2', 'NX']), null);
    assert.equal(s.exec(['GET', 'a']), '1');
    assert.ok(s.exec(['TTL', 'a']) > 50);
    assert.equal(s.exec(['INCR', 'n']), 1);
    s.exec(['LPUSH', 'l', 'x', 'y']);
    assert.deepEqual(s.exec(['LRANGE', 'l', '0', '-1']), ['y', 'x']);
    s.exec(['LTRIM', 'l', '0', '0']);
    assert.equal(s.exec(['LLEN', 'l']), 1);
    assert.deepEqual(s.exec(['SCAN', '0', 'MATCH', 'a*', 'COUNT', '10']), ['0', ['a']]);
    assert.throws(() => s.exec(['GET', 'l']), /WRONGTYPE/);
    assert.throws(() => s.exec(['FLUSHALL']), /unknown command/);
  });
  it('expires keys', async () => {
    const s = new LocalStore();
    s.exec(['SET', 'a', '1', 'PX', '5']);
    await new Promise((r) => setTimeout(r, 15));
    assert.equal(s.exec(['GET', 'a']), null);
  });
  it('only the lock owner can release a lock', () => {
    const s = new LocalStore();
    const script = 'if redis.call("get",KEYS[1]) == ARGV[1] then return redis.call("del",KEYS[1]) else return 0 end';
    s.exec(['SET', 'lock', 'me']);
    assert.equal(s.exec(['EVAL', script, 1, 'lock', 'other']), 0);
    assert.equal(s.exec(['EVAL', script, 1, 'lock', 'me']), 1);
  });
  it('requires the token and accepts large values in the URL', async () => {
    const srv = await startLocalStore({ token: 't' });
    try {
      assert.equal((await fetch(`${srv.url}/get/a`)).status, 401);
      const headers = { Authorization: 'Bearer t' };
      const big = 'x'.repeat(200_000);
      assert.equal((await fetch(`${srv.url}/set/big/${big}/EX/60`, { method: 'POST', headers })).status, 200);
      const r = await (await fetch(`${srv.url}/pipeline`, { method: 'POST', headers, body: JSON.stringify([['GET', 'big'], ['NOPE']]) })).json();
      assert.equal(r[0].result.length, big.length);
      assert.match(r[1].error, /unknown command/);
    } finally { await srv.close(); }
  });
});

describe('api routes', () => {
  const routes = buildRoutes(['api/health.js', 'api/_cors.js', 'api/_cors.test.mjs', 'api/market/v1/[rpc].ts', 'api/market/commodity-quotes.js', 'api/eia/[[...path]].js']);
  const match = (p) => routes.find((r) => r.re.test(p))?.file;
  it('matches static, dynamic and catch-all routes, never helpers', () => {
    assert.equal(match('/api/health'), 'api/health.js');
    assert.equal(match('/api/market/v1/list-quotes'), 'api/market/v1/[rpc].ts');
    assert.equal(match('/api/market/commodity-quotes'), 'api/market/commodity-quotes.js');
    assert.equal(match('/api/eia'), 'api/eia/[[...path]].js');
    assert.equal(match('/api/eia/a/b'), 'api/eia/[[...path]].js');
    assert.equal(match('/api/_cors'), undefined);
  });
});

describe('seed outcomes', () => {
  it('does not trust exit code 0', () => {
    assert.equal(classifySeed(0, '  FETCH FAILED: HTTP 500\n=== Failed gracefully (3ms) ==='), 'failed');
    assert.equal(classifySeed(0, '{"event":"seed_complete"}'), 'ok');
    assert.equal(classifySeed(0, 'NASA_FIRMS_API_KEY not set — skipping fire detections seed'), 'skipped');
    assert.equal(classifySeed(1, 'WINGBITS_API_KEY not set — cannot fetch data'), 'skipped');
    assert.equal(classifySeed(1, 'Missing UPSTASH_REDIS_REST_URL'), 'failed');
    assert.equal(classifySeed(137, ''), 'timeout');
    // one optional source missing does not make a finished seed "skipped"
    assert.equal(classifySeed(0, 'ACLED: no credentials configured, skipping\n{"event":"seed_complete"}'), 'ok');
  });
});

describe('entity graph', () => {
  const data = {
    poi: { persons: [
      { name: 'Vladimir Putin', role: 'President of Russia', lastKnownLocation: 'Moscow, Russia', locationSource: 'capital-fallback' },
      { name: 'Joe Biden', role: 'Former President of the United States' },
      { name: 'Hassan Nasrallah', role: 'Hezbollah Secretary-General (deceased)', lastKnownLocation: 'Beirut, Lebanon', locationSource: 'capital-fallback' },
    ] },
    missiles: { events: [
      { id: 'missile-1', title: 'Putin orders missile strike on Kyiv', eventType: 'missile_strike', severity: 'high', locationName: 'Kyiv', timestamp: NOW - 3600_000, sources: ['reuters.com'], sourceUrl: 'https://r/1' },
      { id: 'missile-2', title: 'Putin orders missile strike on Kyiv', locationName: 'Kyiv', timestamp: NOW - 7200_000, sources: ['x.com'] },
      { id: 'missile-3', title: 'Old strike on Odesa', locationName: 'Odesa', timestamp: NOW - 40 * 86400_000 },
    ] },
    unrest: { events: [{ id: 'gdelt-1', title: 'Kyiv, Ukraine (44 reports)', city: 'Kyiv', country: 'Ukraine', occurredAt: NOW, sources: ['GDELT'], eventType: 'UNREST_EVENT_TYPE_PROTEST' }] },
  };
  const g = buildEntityGraph(data, NOW);
  const find = (type) => g.links.filter((l) => l.type === type);

  it('links every event to its country, with evidence', () => {
    const l = find('OCCURRED_IN').find((x) => /missile strike/i.test(x.context));
    assert.equal(l.target, 'country-ua');
    for (const part of [/Where: Kyiv/, /When: 2026-12-26/, /Source: reuters\.com/]) assert.match(l.context, part);
  });
  it('connects people named in a report', () => { assert.equal(find('NAMED_IN')[0].source, 'person-vladimir-putin'); });
  it('merges duplicates and drops old events', () => { assert.equal(g.nodes.filter((n) => n.type === 'Event').length, 2); });
  it('has one node per country and no unlinked nodes', () => {
    assert.equal(g.nodes.filter((n) => n.label === 'Ukraine').length, 1);
    const linked = new Set(g.links.flatMap((l) => [l.source, l.target]));
    assert.ok(g.nodes.every((n) => linked.has(n.id)));
  });
  it('is accurate about former leaders, the dead and guessed locations', () => {
    assert.deepEqual(find('LEADS').map((l) => l.source), ['person-vladimir-putin']);
    assert.equal(find('FORMERLY_LED').length, 1);
    assert.ok(!g.nodes.some((n) => /Nasrallah/.test(n.label)));
    assert.equal(find('LOCATED_IN').length, 0);
  });
  it('does not call media mentions a confirmed protest', () => { assert.ok(find('OCCURRED_IN').some((l) => /^News coverage of unrest/.test(l.context))); });
  it('reads places inside sentences', () => {
    assert.deepEqual(countriesIn('South Sudan talks'), ['SS']);
    assert.deepEqual(countriesIn('Houthis fire at Tel Aviv').sort(), ['IL', 'YE']);
    assert.deepEqual(countriesIn('nothing here'), []);
  });
});

describe('protected endpoints', () => {
  let srv;
  const saved = { ...process.env };
  before(async () => {
    srv = await startLocalStore({ token: 't' });
    Object.assign(process.env, { UPSTASH_REDIS_REST_URL: srv.url, UPSTASH_REDIS_REST_TOKEN: 't', AI_DAILY_LIMIT: '5', TELEGRAM_BOT_TOKEN: 'bot', TELEGRAM_CHAT_ID: '42', DISCORD_APP_ID: 'a', DISCORD_BOT_TOKEN: 'd' });
  });
  after(async () => { process.env = saved; await srv.close(); });
  const req = (ip, origin = 'https://osintworldview.vercel.app') => new Request('https://x/api/insights', { headers: { 'x-real-ip': ip, ...(origin && { origin }) } });

  it('AI: limits each visitor, then the day, and rejects strangers', async () => {
    const { guardAi } = await import('../api/_ai-guard.js');
    assert.equal((await guardAi(req('1', null))).status, 401);
    assert.equal((await guardAi(req('1', 'https://evil.vercel.app'))).status, 401);
    for (let i = 0; i < 4; i++) assert.equal(await guardAi(req('1')), null);
    assert.equal((await guardAi(req('1'))).status, 429);
    assert.equal(await guardAi(req('2')), null); // 5th of the day
    assert.match((await guardAi(req('3'))).error, /daily/);
  });
  it('AI: fails closed without Redis', async () => {
    const { guardAi } = await import('../api/_ai-guard.js');
    const url = process.env.UPSTASH_REDIS_REST_URL;
    process.env.UPSTASH_REDIS_REST_URL = 'http://127.0.0.1:1';
    assert.equal((await guardAi(req('9'))).status, 503);
    process.env.UPSTASH_REDIS_REST_URL = url;
  });
  it('Telegram: only accepts requests carrying the registered secret', async () => {
    const { createHash } = await import('node:crypto');
    const { default: handler } = await import('../api/telegram-webhook.js');
    const send = (secret) => handler(new Request('https://x', { method: 'POST', body: '{}', headers: secret ? { 'x-telegram-bot-api-secret-token': secret } : {} }));
    assert.equal((await send()).status, 401);
    assert.equal((await send(createHash('sha256').update('webhook:bot').digest('hex'))).status, 200);
  });
  it('Discord: command registration needs the bot token', async () => {
    const { default: handler } = await import('../api/discord-webhook.js');
    assert.equal((await handler(new Request('https://x/api/discord-webhook?register=true'))).status, 401);
  });
});

#!/usr/bin/env node
/**
 * Local pilot: the whole platform on one computer, no cloud accounts needed.
 *
 *   npm run pilot                 start, load live data, open http://localhost:3000
 *   npm run pilot -- --no-seed    start with the data from last time
 *   npm run pilot -- --reset      forget stored data first
 *   npm run pilot -- --port 4000
 *
 * Data comes from the same public sources as production and is stored in
 * .pilot/. Sources that need an API key are used if the key is in .env.local.
 */
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { startLocalStore } from './pilot/local-store.mjs';
import { pilotApiPlugin } from './pilot/api-plugin.mjs';
import { classifySeed } from './lib/seed-outcome.mjs';
import { loadEnvFile } from './_seed-utils.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const flag = (name) => args.includes(name);
const value = (name, fallback) => { const i = args.indexOf(name); return i >= 0 && args[i + 1] ? args[i + 1] : fallback; };
const port = Number(value('--port', 3000));
const refreshMin = Number(value('--refresh', 30));
const storeFile = join(root, '.pilot', 'store.json');

if (Number(process.versions.node.split('.')[0]) < 20) {
  console.error(`The pilot needs Node 20 or newer. You have ${process.version}. Get it at https://nodejs.org`);
  process.exit(1);
}
if (flag('--reset')) rmSync(storeFile, { force: true });

// Sources first, then everything computed from them.
const SOURCES = [
  'seed-earthquakes', 'seed-unrest-events', 'seed-security-advisories', 'seed-weather-alerts', 'seed-natural-events',
  'seed-cyber-threats', 'seed-disease-outbreaks', 'seed-conflict-forecast', 'seed-military-flights', 'fetch-gpsjam',
  'seed-commodity-quotes', 'seed-market-quotes', 'seed-crypto-quotes', 'seed-gulf-quotes', 'seed-etf-flows', 'seed-stablecoin-markets', 'seed-prediction-markets',
  'seed-service-statuses', 'seed-climate-anomalies', 'seed-radiation', 'seed-orbital', 'seed-submarine-cables', 'seed-displacement-summary',
  'seed-fire-detections', 'seed-internet-outages', 'seed-ucdp-events', 'seed-airport-delays', 'seed-ais-vessels', 'seed-webcams-fallback', 'seed-telegram-osint',
];
const NEWS_CRAWL = ['seed-gdelt-raw'];
const NEWS = ['seed-gdelt-intel', 'seed-missile-events', 'seed-warcam', 'seed-telegram-narratives', 'seed-narrative-drift'];
const DERIVED = ['seed-thermal-escalation', 'seed-correlation', 'seed-cross-source-signals', 'seed-alerts'];
const PEOPLE = ['seed-persons-of-interest'];
const AI = ['agent-sitrep', 'seed-hypothesis-generator'];

const store = await startLocalStore({ file: storeFile, token: randomBytes(24).toString('hex') });
Object.assign(process.env, {
  UPSTASH_REDIS_REST_URL: store.url,
  UPSTASH_REDIS_REST_TOKEN: store.token,
  KV_REST_API_URL: store.url,
  KV_REST_API_TOKEN: store.token,
});
// Optional API keys. Values set above win, so .env.local cannot point the pilot at the cloud Redis.
loadEnvFile(import.meta.url);
// Pilot data must never reach your real cloud databases or chats.
for (const k of Object.keys(process.env)) if (/^(NEO4J_|UPSTASH_VECTOR_|TELEGRAM_BOT_|TELEGRAM_CHAT_|DISCORD_|WS_RELAY_URL)/.test(k)) delete process.env[k];
const seedEnv = { ...process.env, SKIP_ENV_FILE: '1' };

let stopping = false;
const children = new Set();
function runSeed(name, timeoutMs) {
  return new Promise((resolve) => {
    if (stopping) return resolve('skipped');
    let log = '';
    let timedOut = false;
    const child = spawn(process.execPath, [join(root, 'scripts', `${name}.mjs`)], { cwd: root, env: seedEnv, windowsHide: true });
    children.add(child);
    const timer = setTimeout(() => { timedOut = true; child.kill('SIGKILL'); }, timeoutMs);
    const collect = (d) => { log = (log + d).slice(-200_000); };
    child.stdout.on('data', collect);
    child.stderr.on('data', collect);
    child.on('error', (err) => { log += err.message; });
    child.on('close', (code) => {
      clearTimeout(timer);
      children.delete(child);
      if (stopping) return resolve('skipped');
      const outcome = timedOut ? 'timeout' : classifySeed(code ?? 1, log);
      const why = outcome === 'ok' ? '' : (log.match(/^.*(FETCH FAILED|not set|SKIP|failed|Error|No data).*$/m)?.[0] || '').trim().slice(0, 110);
      console.log(`  ${{ ok: '✓', skipped: '–', failed: '✗', timeout: '✗' }[outcome]} ${name.replace(/^seed-/, '')}${why ? `  ${why}` : ''}`);
      resolve(outcome);
    });
  });
}
async function runAll(title, names, { parallel = 5, timeoutMs = 150_000 } = {}) {
  console.log(`\n${title}`);
  const queue = [...names];
  const tally = { ok: 0, skipped: 0, failed: 0, timeout: 0 };
  await Promise.all(Array.from({ length: parallel }, async () => {
    while (queue.length) tally[await runSeed(queue.shift(), timeoutMs)]++;
  }));
  return tally;
}

const { createServer } = await import('vite');
const server = await createServer({
  root,
  plugins: [pilotApiPlugin(root)],
  server: { port, strictPort: false, open: false, hmr: false, watch: null },
  logLevel: 'warn',
});
await server.listen();
const site = `http://localhost:${server.httpServer.address().port}`; // may differ if the port was taken
console.log(`\n  OSINTview pilot is running:  ${site}\n  Stop with Ctrl+C. Data is kept in .pilot/\n`);

async function stop() {
  if (stopping) return;
  stopping = true;
  console.log('\nStopping…');
  for (const c of children) c.kill('SIGKILL');
  await server.close().catch(() => {});
  await store.close();
  process.exit(0);
}
process.on('SIGINT', stop);
process.on('SIGTERM', stop);

let firstCycle = true;
async function cycle() {
  const sources = await runAll('Loading live data (reload the page when this finishes)…', SOURCES);
  await runAll('Connecting the dots…', DERIVED, { parallel: 1 });
  // On the first pass this only places the tracked people; news coverage is added after the crawl.
  await runAll('Building the link graph…', firstCycle ? [...PEOPLE, 'seed-entity-graph'] : ['seed-entity-graph'], { parallel: 1 });
  store.save();
  console.log(`\n  ${sources.ok} sources loaded, ${sources.skipped} skipped, ${sources.failed + sources.timeout} failed.  ${site}`);
  if (sources.ok === 0) console.log('  Nothing loaded: check your internet connection or firewall.');

  if (firstCycle) {
    firstCycle = false;
    // The GDELT crawl is rate-limited by GDELT and can take up to 28 minutes.
    await runAll('Crawling world news in the background (up to 28 min, keep using the site)…', NEWS_CRAWL, { parallel: 1, timeoutMs: 30 * 60_000 });
    await runAll('Processing news…', NEWS, { parallel: 3, timeoutMs: 200_000 });
    await runAll('Profiling tracked people…', PEOPLE, { parallel: 1, timeoutMs: 260_000 });
    if (process.env.GROQ_API_KEY) await runAll('Running AI analysis…', AI, { parallel: 1, timeoutMs: 260_000 });
    await runAll('Refreshing signals and the link graph…', [...DERIVED, 'seed-entity-graph'], { parallel: 1 });
    store.save();
    console.log(`\n  All data loaded. Refreshing every ${refreshMin} minutes.`);
  }
}
if (!flag('--no-seed')) {
  while (!stopping) {
    await cycle();
    if (flag('--once')) break;
    await new Promise((r) => setTimeout(r, refreshMin * 60_000));
  }
}

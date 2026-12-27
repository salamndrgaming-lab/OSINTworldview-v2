#!/usr/bin/env node
/**
 * Checks a running site from the outside, like a visitor would.
 *   npm run pilot:smoke -- https://osintworldview.vercel.app
 */
const base = (process.argv[2] || 'https://osintworldview.vercel.app').replace(/\/$/, '');
const headers = { 'User-Agent': 'Mozilla/5.0 (OSINTview smoke test)', Referer: `${base}/`, Accept: '*/*' };
const get = async (path) => {
  const r = await fetch(base + path, { headers, signal: AbortSignal.timeout(30_000) });
  const text = await r.text();
  let json = null;
  try { json = JSON.parse(text); } catch { /* not JSON */ }
  return { status: r.status, text, json };
};

const CHECKS = [
  ['Page loads', true, async () => { const r = await get('/'); return [r.status === 200 && /<div id="app"/.test(r.text), `HTTP ${r.status}`]; }],
  ['Database is up', true, async () => {
    const { json } = await get('/api/health?compact=1');
    if (!json || json.status === 'REDIS_DOWN') return [false, json?.status || 'no answer'];
    return [true, `${json.summary.ok} of ${json.summary.total} feeds OK, ${json.summary.crit} empty`];
  }],
  ['Data reaches the browser', true, async () => {
    const { status, json } = await get('/api/bootstrap');
    const n = Object.keys(json?.data ?? {}).length;
    return [status === 200 && n > 0, `HTTP ${status}, ${n} datasets`];
  }],
  ['Link graph has data', true, async () => { const { json } = await get('/api/intelligence/entity-graph'); return [(json?.links?.length ?? 0) > 0, `${json?.nodes?.length ?? 0} entities, ${json?.links?.length ?? 0} links`]; }],
  ['Cross-source signals ran', false, async () => { const { json } = await get('/api/bootstrap?keys=crossSourceSignals'); const s = json?.data?.crossSourceSignals; return [Array.isArray(s?.signals), s ? `${s.signals?.length} active` : 'not seeded yet']; }],
  ['AI brief', false, async () => { const { status, json } = await get('/api/insights'); return [status === 200 && !!json?.brief, json?.error || `threat level ${json?.threatLevel}`]; }],
];

let failed = 0;
console.log(`Smoke test: ${base}\n`);
for (const [name, required, run] of CHECKS) {
  let ok = false;
  let detail = '';
  try { [ok, detail] = await run(); } catch (err) { detail = err.message; }
  if (!ok && required) failed++;
  console.log(`  ${ok ? 'PASS' : required ? 'FAIL' : 'WARN'}  ${name}: ${detail}`);
}
console.log(failed ? `\n${failed} required check(s) failed.` : '\nReady for pilot users.');
process.exitCode = failed ? 1 : 0;

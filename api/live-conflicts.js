// Reported conflict events, refreshed from GDELT's 15-minute files as visitors ask for them.
import { getCorsHeaders, isDisallowedOrigin } from './_cors.js';
import { mergeEvents, missingFiles, parseRow } from './_conflict-events.js';

export const config = { runtime: 'edge' };

const KEY = 'conflict:live-events:v1';
const BASE = 'https://storage.googleapis.com/data.gdeltproject.org/gdeltv2';
const RULES = 3; // raise when the parsing rules change, so stored events are read again
const FILES_PER_CALL = 16; // four hours of news; a cold start fills 24 hours over about six calls

async function redis(...command) {
  const { UPSTASH_REDIS_REST_URL: url, UPSTASH_REDIS_REST_TOKEN: token } = process.env;
  if (!url || !token) return null;
  const resp = await fetch(url, {
    method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(command), signal: AbortSignal.timeout(5_000),
  });
  return resp.ok ? (await resp.json()).result : null;
}

/** GDELT files are zips holding one deflated member. */
export async function unzipFirst(buffer) {
  const v = new DataView(buffer);
  if (v.getUint32(0, true) !== 0x04034b50) throw new Error('not a zip');
  const start = 30 + v.getUint16(26, true) + v.getUint16(28, true);
  // Sizes live in the central directory: the local header may leave them blank.
  let end = buffer.byteLength - 22;
  while (end > 0 && v.getUint32(end, true) !== 0x06054b50) end--;
  const size = v.getUint32(v.getUint32(end + 16, true) + 20, true);
  const body = new Uint8Array(buffer, start, size);
  if (v.getUint16(8, true) === 0) return new TextDecoder().decode(body);
  return new Response(new Blob([body]).stream().pipeThrough(new DecompressionStream('deflate-raw'))).text();
}

async function readFile(name) {
  const resp = await fetch(`${BASE}/${name}.export.CSV.zip`, { signal: AbortSignal.timeout(10_000) });
  if (resp.status === 404) return []; // GDELT skips a slot now and then
  if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
  return (await unzipFirst(await resp.arrayBuffer())).split('\n').map(parseRow).filter(Boolean);
}

async function refresh(state) {
  const latestResp = await fetch(`${BASE}/lastupdate.txt`, { signal: AbortSignal.timeout(8_000), cache: 'no-store' });
  if (!latestResp.ok) throw new Error(`GDELT HTTP ${latestResp.status}`);
  const latest = /(\d{14})\.export/.exec(await latestResp.text())?.[1];
  if (!latest) throw new Error('GDELT list not understood');
  const wanted = missingFiles(latest, new Set(state.files)).slice(0, FILES_PER_CALL);
  if (!wanted.length) return { ...state, checkedAt: Date.now() };
  const results = await Promise.allSettled(wanted.map(readFile));
  const done = wanted.filter((_, i) => results[i].status === 'fulfilled');
  if (!done.length) throw new Error('No GDELT file could be read');
  const events = results.flatMap((r) => (r.status === 'fulfilled' ? r.value : []));
  return {
    rules: RULES,
    files: [...new Set([...done, ...state.files])].sort().reverse().slice(0, 200),
    events: mergeEvents([...state.events, ...events], Date.now()),
    checkedAt: Date.now(),
  };
}

export default async function handler(req) {
  const cors = getCorsHeaders(req, 'GET, OPTIONS');
  const send = (status, body, cache = 'no-store') => new Response(JSON.stringify(body), {
    status, headers: { 'Content-Type': 'application/json', 'Cache-Control': cache, ...cors },
  });
  if (isDisallowedOrigin(req)) return send(403, { error: 'Origin not allowed' });
  if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors });

  let state = { rules: RULES, files: [], events: [], checkedAt: 0 };
  let problem;
  try {
    const stored = JSON.parse((await redis('GET', KEY)) ?? 'null');
    if (stored?.rules === RULES) state = stored;
  } catch { /* start fresh */ }
  const filling = state.files.length < 90;
  if (filling || Date.now() - state.checkedAt > 10 * 60_000) {
    try {
      // One visitor refreshes; the rest get what is stored.
      if (!state.events.length || (await redis('SET', `${KEY}:lock`, '1', 'NX', 'EX', '30')) === 'OK') {
        state = await refresh(state);
        await redis('SET', KEY, JSON.stringify(state), 'EX', String(3 * 86400)).catch(() => null);
      }
    } catch (err) { problem = err.message; }
  }
  if (!state.events.length && problem) return send(502, { error: `Conflict source unavailable (${problem})` }, 'public, s-maxage=30');
  return send(200, {
    events: state.events, updatedAt: state.checkedAt, hoursCovered: Math.round(state.files.length / 4), source: 'GDELT Project',
    ...(problem && { problem }),
  }, `public, s-maxage=${filling ? 35 : 600}, stale-while-revalidate=60`);
}

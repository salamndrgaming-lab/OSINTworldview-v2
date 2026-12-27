#!/usr/bin/env node

// seed-hypothesis-generator.mjs — Autonomous Hypothesis Generator
//
// Reads live intelligence signals from Redis (GDELT, SITREP, chokepoints,
// conflict, insights) and sends them to Groq (see lib/groq-models.mjs) to
// generate 6–10 structured hypotheses about future geopolitical events.
//
// Each hypothesis: title, probability (0–100), timeframe, category,
// supporting signals array, confidence reasoning.
//
// Output: intelligence:hypotheses:v1  TTL: 3h
//
// If the AI call fails this seed publishes NOTHING: the previous hypotheses
// stay in Redis with their original generatedAt. Never substitute canned
// predictions here; readers cannot tell them from real analysis.
// Seed ordering: after agent-sitrep, before vector-index

import { loadEnvFile, CHROME_UA, getRedisCredentials, runSeed } from './_seed-utils.mjs';
import { GROQ_MODEL, modelParams } from './lib/groq-models.mjs';

loadEnvFile(import.meta.url);

const CANONICAL_KEY = 'intelligence:hypotheses:v1';
const CACHE_TTL = 10800; // 3 hours
const MAX_PROMPT_CHARS = 12000;

// ---------- Redis Helpers ----------

async function redisGet(url, token, key) {
  const resp = await fetch(`${url}/get/${encodeURIComponent(key)}`, {
    headers: { Authorization: `Bearer ${token}` },
    signal: AbortSignal.timeout(5_000),
  });
  if (!resp.ok) return null;
  const data = await resp.json();
  if (!data.result) return null;
  try { return JSON.parse(data.result); } catch { return null; }
}

// ---------- Signal Collection ----------

async function collectSignals() {
  const { url, token } = getRedisCredentials();

  const [gdeltRaw, sitrepRaw, chokepointsRaw, iranRaw, insightsRaw, unrestRaw] =
    await Promise.all([
      redisGet(url, token, 'intelligence:gdelt-intel:v1'),
      redisGet(url, token, 'intelligence:agent-sitrep:v1'),
      redisGet(url, token, 'supply_chain:chokepoints:v4'),
      redisGet(url, token, 'conflict:iran-events:v1'),
      redisGet(url, token, 'news:insights:v1'),
      redisGet(url, token, 'unrest:events:v1'),
    ]);

  const signals = [];

  // GDELT intel headlines
  if (gdeltRaw?.topics) {
    for (const topic of gdeltRaw.topics.slice(0, 6)) {
      const headlines = (topic.articles || []).slice(0, 3).map(a => a.title).filter(Boolean);
      if (headlines.length > 0) {
        signals.push(`[GDELT/${topic.id}] ${headlines.join(' | ')}`);
      }
    }
  }

  // Agent SITREP executive summary
  if (sitrepRaw?.executive_summary) {
    signals.push(`[SITREP] ${String(sitrepRaw.executive_summary).slice(0, 600)}`);
  }
  if (Array.isArray(sitrepRaw?.watch_list)) {
    signals.push(`[WATCH_LIST] ${sitrepRaw.watch_list.slice(0, 8).join(', ')}`);
  }

  // Chokepoint stress
  if (Array.isArray(chokepointsRaw?.chokepoints)) {
    const stressed = chokepointsRaw.chokepoints
      .filter(c => c.riskLevel === 'high' || c.riskLevel === 'critical' || c.congestionIndex > 70)
      .slice(0, 5)
      .map(c => `${c.name} (risk:${c.riskLevel || 'unknown'}, congestion:${c.congestionIndex ?? '?'}%)`);
    if (stressed.length > 0) {
      signals.push(`[CHOKEPOINTS_STRESSED] ${stressed.join('; ')}`);
    }
  }

  // Iran events
  if (Array.isArray(iranRaw?.events)) {
    const recent = iranRaw.events.slice(0, 5).map(e => e.title || '').filter(Boolean);
    if (recent.length > 0) {
      signals.push(`[IRAN_EVENTS] ${recent.join(' | ')}`);
    }
  }

  // Insights world brief
  if (insightsRaw?.worldBrief) {
    signals.push(`[INSIGHTS] ${String(insightsRaw.worldBrief).slice(0, 400)}`);
  }

  // Unrest events
  if (Array.isArray(unrestRaw?.events)) {
    const active = unrestRaw.events
      .filter(e => e.severity === 'high' || e.severity === 'critical')
      .slice(0, 4)
      .map(e => `${e.country || 'Unknown'}: ${e.title || ''}`)
      .filter(Boolean);
    if (active.length > 0) {
      signals.push(`[UNREST_HIGH] ${active.join(' | ')}`);
    }
  }

  return signals;
}

// ---------- Groq Hypothesis Generation ----------

async function generateHypotheses(signals) {
  const groqKey = process.env.GROQ_API_KEY;
  if (!groqKey) throw new Error('GROQ_API_KEY not set');

  const signalText = signals.join('\n').slice(0, MAX_PROMPT_CHARS);

  const systemPrompt = `You are a senior geopolitical intelligence analyst. Based on live signal data, generate 6–8 specific, falsifiable hypotheses about events likely to occur in the next 7–90 days. Each hypothesis must be grounded in the signals provided.

Respond ONLY with a valid JSON array. No preamble, no markdown fences, no explanation. The array must contain objects with exactly these fields:
- title: string (concise event prediction, max 100 chars)
- probability: number (0–100 integer, your estimated probability)
- timeframe: string (e.g. "7 days", "14–30 days", "30–60 days", "60–90 days")
- category: string (one of: "military", "economic", "political", "energy", "cyber", "humanitarian", "maritime", "nuclear")
- signals: array of 2–4 short strings citing specific evidence from the input
- reasoning: string (1–2 sentences on why this hypothesis is likely, max 200 chars)

Order by probability descending. Be specific — name countries, regions, actors.`;

  const userPrompt = `Current intelligence signals (${new Date().toISOString()}):\n\n${signalText}\n\nGenerate hypotheses now.`;

  const resp = await fetch('https://api.groq.com/openai/v1/chat/completions', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${groqKey}`,
      'Content-Type': 'application/json',
      'User-Agent': CHROME_UA,
    },
    body: JSON.stringify({
      ...modelParams(GROQ_MODEL, 2000),
      temperature: 0.4,
      messages: [
        { role: 'system', content: systemPrompt },
        { role: 'user', content: userPrompt },
      ],
    }),
    signal: AbortSignal.timeout(30_000),
  });

  if (!resp.ok) {
    const errText = await resp.text().catch(() => '');
    throw new Error(`Groq API error: ${resp.status} — ${errText.slice(0, 200)}`);
  }

  const data = await resp.json();
  const raw = data.choices?.[0]?.message?.content || '';
  const jsonText = raw.match(/\[[\s\S]*\]/)?.[0]; // tolerate fences or stray prose
  if (!jsonText) throw new Error('Groq returned no JSON array');
  const parsed = JSON.parse(jsonText);

  const hypotheses = parsed
    .filter(h => h?.title && Number.isFinite(Number(h.probability)))
    .map(h => ({
      title: String(h.title).slice(0, 120),
      probability: Math.min(100, Math.max(0, Math.round(Number(h.probability)))),
      timeframe: String(h.timeframe || 'unspecified').slice(0, 40),
      category: String(h.category || 'political').toLowerCase().slice(0, 30),
      signals: Array.isArray(h.signals) ? h.signals.slice(0, 4).map(x => String(x).slice(0, 120)) : [],
      reasoning: String(h.reasoning || '').slice(0, 250),
    }))
    .slice(0, 10);
  if (hypotheses.length === 0) throw new Error('Groq returned no usable hypotheses');

  return { hypotheses, model: data.model || GROQ_MODEL };
}

// ---------- Main Fetcher ----------

async function fetchHypotheses() {
  console.log('[info] Collecting intelligence signals...');
  const signals = await collectSignals();
  console.log(`[info] Collected ${signals.length} signal blocks`);

  if (signals.length === 0) {
    console.warn('[warn] No signals collected — aborting to preserve existing cache');
    return null;
  }

  console.log('[info] Generating hypotheses via Groq...');
  const { hypotheses, model } = await generateHypotheses(signals);
  console.log(`[info] Generated ${hypotheses.length} hypotheses`);

  return {
    hypotheses,
    signalCount: signals.length,
    generatedAt: new Date().toISOString(),
    model,
    version: 2, // v1 payloads could contain canned fallback predictions
  };
}

function validate(data) {
  return Array.isArray(data?.hypotheses) && data.hypotheses.length >= 1;
}

runSeed('intelligence', 'hypotheses', CANONICAL_KEY, fetchHypotheses, {
  validateFn: validate,
  ttlSeconds: CACHE_TTL,
  sourceVersion: 'groq-hypothesis-v2',
  recordCount: (data) => data?.hypotheses?.length ?? 0,
}).catch((err) => {
  console.error('FATAL:', err.message || err);
  process.exit(0);
});
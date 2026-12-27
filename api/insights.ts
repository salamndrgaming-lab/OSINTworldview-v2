// @ts-expect-error — JS module, no declaration file
import { GROQ_MODEL, modelParams } from './_groq.js';
// @ts-expect-error — JS module, no declaration file
import { guardAi } from './_ai-guard.js';

export const config = {
  runtime: 'edge',
};

interface GroqMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

interface GroqResponse {
  choices: Array<{ message: { content: string } }>;
  model: string;
}

async function redisGet(key: string, url: string, token: string): Promise<unknown | null> {
  try {
    const res = await fetch(`${url}/get/${key}`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    if (!res.ok) return null;
    const data = await res.json();
    if (data.result && typeof data.result === 'string') {
      try { return JSON.parse(data.result); } catch { return data.result; }
    }
    return data.result;
  } catch { return null; }
}

/** Read an array field from an untyped payload. */
function rows(payload: unknown, field: string): Array<Record<string, unknown>> {
  const value = (payload as Record<string, unknown> | null)?.[field];
  return Array.isArray(value) ? value : [];
}
const str = (v: unknown): string => (v == null ? '?' : String(v).slice(0, 160));
const when = (v: unknown): string => {
  const d = new Date(Number(v));
  return Number.isNaN(d.getTime()) ? 'time unknown' : `${d.toISOString().slice(0, 16)}Z`;
};

async function callGroq(messages: GroqMessage[], apiKey: string): Promise<{ content: string; model: string }> {
  const res = await fetch('https://api.groq.com/openai/v1/chat/completions', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${apiKey}` },
    body: JSON.stringify({
      messages,
      temperature: 0.3,
      ...modelParams(GROQ_MODEL, 3000),
      response_format: { type: 'json_object' },
    }),
  });
  if (!res.ok) {
    const err = await res.text();
    throw new Error(`Groq API error ${res.status}: ${err}`);
  }
  const data: GroqResponse = await res.json();
  return {
    content: data.choices[0]?.message?.content || '{}',
    model: data.model || GROQ_MODEL,
  };
}

/**
 * "No assessment" must never look like "all calm": respond 503 with
 * threatLevel 'unknown' so callers that check resp.ok fall back properly.
 */
function unavailable(reason: string, status = 503): Response {
  return new Response(
    JSON.stringify({ brief: '', error: reason, generatedAt: new Date().toISOString(), model: null, insights: [], threatLevel: 'unknown', topTrends: [] }),
    { status, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' } }
  );
}

const RESULT_KEY = 'intelligence:api-insights:v1';

function ok(body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { 'Content-Type': 'application/json', 'Cache-Control': 's-maxage=120, stale-while-revalidate=300' },
  });
}

export default async function handler(req: Request): Promise<Response> {
  const GROQ_API_KEY = process.env.GROQ_API_KEY || '';
  const KV_REST_API_URL = process.env.KV_REST_API_URL || process.env.UPSTASH_REDIS_REST_URL || '';
  const KV_REST_API_TOKEN = process.env.KV_REST_API_TOKEN || process.env.UPSTASH_REDIS_REST_TOKEN || '';

  if (!GROQ_API_KEY || !KV_REST_API_URL) {
    return unavailable('AI analysis is not configured');
  }

  try {
    const [poiData, strikesData, signalsData, marketsData, newsData, quakesData] = await Promise.all([
      redisGet('intelligence:poi:v1', KV_REST_API_URL, KV_REST_API_TOKEN),
      redisGet('intelligence:missile-events:v1', KV_REST_API_URL, KV_REST_API_TOKEN),
      redisGet('intelligence:cross-source-signals:v1', KV_REST_API_URL, KV_REST_API_TOKEN),
      redisGet('market:stocks-bootstrap:v1', KV_REST_API_URL, KV_REST_API_TOKEN),
      redisGet('intelligence:gdelt-intel:v1', KV_REST_API_URL, KV_REST_API_TOKEN),
      redisGet('seismology:earthquakes:v1', KV_REST_API_URL, KV_REST_API_TOKEN),
    ]);

    const contextParts: string[] = [];

    if (poiData && typeof poiData === 'object' && 'persons' in (poiData as Record<string, unknown>)) {
      const persons = (poiData as { persons: Array<Record<string, unknown>> }).persons;
      const poiSummary = persons.slice(0, 15).map((p) =>
        `${String(p.name)} (${String(p.role)}): risk=${String(p.riskLevel)}, activity=${String(p.activityScore)}, tone=${String(p.averageTone)}, location=${String(p.lastKnownLocation)}`
      ).join('\n');
      contextParts.push(`## Tracked Persons of Interest (${persons.length} total)\n${poiSummary}`);
    }

    const strikes = rows(strikesData, 'events').slice(0, 12)
      .map((e) => `${str(e.title)} [${str(e.locationName)}, ${str(e.severity)}, ${when(e.timestamp)}]`);
    if (strikes.length) contextParts.push(`## Reported Strikes\n${strikes.join('\n')}`);

    const signals = rows(signalsData, 'signals').slice(0, 10)
      .map((x) => `${str(x.summary)} [${str(x.severity).replace('CROSS_SOURCE_SIGNAL_SEVERITY_', '')}]`);
    if (signals.length) contextParts.push(`## Cross-Source Signals\n${signals.join('\n')}`);

    const quotes = rows(marketsData, 'quotes').slice(0, 12)
      .map((q) => `${str(q.display || q.symbol)}: ${str(q.price)} (${str(q.change)}%)`);
    if (quotes.length) contextParts.push(`## Market Data\n${quotes.join(', ')}`);

    const headlines = rows(newsData, 'topics')
      .flatMap((t) => rows(t, 'articles').slice(0, 3).map((a) => `[${str(t.id)}] ${str(a.title)}`)).slice(0, 18);
    if (headlines.length) contextParts.push(`## Recent News Headlines\n${headlines.join('\n')}`);

    const quakes = rows(quakesData, 'earthquakes').filter((q) => Number(q.magnitude) >= 5).slice(0, 6)
      .map((q) => `M${str(q.magnitude)} ${str(q.place)} (${when(q.occurredAt)})`);
    if (quakes.length) contextParts.push(`## Seismic Activity\n${quakes.join('\n')}`);

    // Do not ask a model to assess the world from nothing.
    if (contextParts.length === 0) return unavailable('No intelligence data is available right now');

    const cached = await redisGet(RESULT_KEY, KV_REST_API_URL, KV_REST_API_TOKEN);
    if (cached) return ok(cached);
    const refused = await guardAi(req);
    if (refused) return unavailable(refused.error, refused.status);

    const context = contextParts.join('\n\n');

    const systemPrompt = `You are an elite OSINT intelligence analyst for the OSINTview platform.
Analyze the provided intelligence data and produce a structured JSON assessment.

Respond with ONLY valid JSON matching this exact schema:
{
  "brief": "2-4 sentence executive summary of the current global intelligence picture",
  "threatLevel": "stable" | "elevated" | "high" | "critical",
  "topTrends": ["trend1", "trend2", "trend3"],
  "insights": [
    {
      "id": "unique-id",
      "type": "brief" | "threat" | "poi_highlight" | "trend" | "entity_link" | "market" | "geopolitical",
      "title": "Short insight title",
      "content": "Detailed analysis (2-3 sentences)",
      "severity": "info" | "watch" | "warning" | "critical",
      "confidence": 0.0-1.0,
      "timestamp": "ISO date string",
      "sources": ["source names"],
      "relatedPOIs": ["person names from POI data"],
      "tags": ["relevant tags"],
      "region": "optional region name"
    }
  ]
}

Generate 5-12 insights. Be specific, analytical, and actionable.
Current timestamp: ${new Date().toISOString()}`;

    const userMessage = `Analyze this intelligence data and produce your assessment:\n\n${context}`;

    const { content, model } = await callGroq(
      [{ role: 'system', content: systemPrompt }, { role: 'user', content: userMessage }],
      GROQ_API_KEY
    );

    let parsed: Record<string, unknown>;
    try {
      parsed = JSON.parse(content);
    } catch {
      const jsonMatch = content.match(/\{[\s\S]*\}/);
      if (jsonMatch) {
        parsed = JSON.parse(jsonMatch[0]);
      } else {
        throw new Error('Invalid JSON from Groq');
      }
    }

    if (!parsed.brief) return unavailable('AI analysis is temporarily unavailable');
    const response = {
      brief: String(parsed.brief),
      worldBrief: String(parsed.brief), // name used by AutoBrief and the what-if simulator
      generatedAt: new Date().toISOString(),
      model,
      insights: Array.isArray(parsed.insights) ? parsed.insights : [],
      threatLevel: ['stable', 'elevated', 'high', 'critical'].includes(parsed.threatLevel as string)
        ? parsed.threatLevel as string
        : 'unknown',
      topTrends: Array.isArray(parsed.topTrends) ? (parsed.topTrends as string[]).slice(0, 5) : [],
    };

    response.insights = response.insights.map((insight: Record<string, unknown>, i: number) => ({
      id: insight.id || `insight-${i}`,
      type: insight.type || 'brief',
      title: insight.title || 'Untitled Insight',
      content: insight.content || '',
      severity: ['info', 'watch', 'warning', 'critical'].includes(insight.severity as string) ? insight.severity : 'info',
      confidence: typeof insight.confidence === 'number' ? insight.confidence : 0.5,
      timestamp: insight.timestamp || new Date().toISOString(),
      sources: Array.isArray(insight.sources) ? insight.sources : [],
      relatedPOIs: Array.isArray(insight.relatedPOIs) ? insight.relatedPOIs : [],
      tags: Array.isArray(insight.tags) ? insight.tags : [],
      region: insight.region || undefined,
    }));

    // One AI call serves everyone for half an hour.
    await fetch(KV_REST_API_URL, {
      method: 'POST',
      headers: { Authorization: `Bearer ${KV_REST_API_TOKEN}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(['SET', RESULT_KEY, JSON.stringify(response), 'EX', 1800]),
      signal: AbortSignal.timeout(3_000),
    }).catch(() => undefined);
    return ok(response);
  } catch (err) {
    console.error('[/api/insights] Error:', err);
    return unavailable('AI analysis is temporarily unavailable');
  }
}

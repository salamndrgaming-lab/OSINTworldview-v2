# Deploy manifest: Pilot build

This zip replaces `World-Monitor-Integrity-Fix.zip`. It contains everything from it.

## Install

1. Extract into `C:\Users\salam\Downloads\OSINTworldview-v2` and replace files when asked. Your copy should match `main` at `52f59bb`.
2. Open a terminal in that folder and run `npm install`. You need Node 20 or newer.

## Part 1: run the pilot on your computer

```
npm run pilot
```

Open http://localhost:3000. Panels fill in over the first few minutes. The news crawl can take up to 28 minutes. Press Ctrl+C to stop.

- `npm run pilot -- --no-seed` starts with the data from last time.
- `npm run pilot -- --reset` starts empty.
- For AI features, put a new `GROQ_API_KEY` in `.env.local`.

## Part 2: launch it online

1. **Rotate every key in `.env.local`. It is public.** Update Vercel and GitHub Secrets.
2. In Upstash, restore or recreate the Redis database. Vector and Neo4j are optional.
3. Run `npm run pilot:check` with the new keys in `.env.local`. Fix any FAIL line.
4. Run `git rm --cached .env.local`, then commit and push to `main`.
5. GitHub > Actions > **Seed Data**: click **Enable workflow** if shown, then **Run workflow**.
6. Run `npm run pilot:smoke -- https://osintworldview.vercel.app`.

Notes:

- The Telegram bot ignores messages until the Seed Data workflow has registered its new secret. Step 5 does this.
- To register Discord commands, call `/api/discord-webhook?register=true` with the header `Authorization: Bearer <DISCORD_BOT_TOKEN>`.
- Surge signals start after about a day of runs.

## Optional settings

| Name | Where | Default |
|---|---|---|
| `AI_DAILY_LIMIT` | Vercel | 30 visitor AI calls a day |
| `AI_MIN_HOURS` | GitHub Actions variable | 11 hours between AI runs |
| `GROQ_MODEL`, `GROQ_FAST_MODEL` | Vercel, GitHub | `openai/gpt-oss-120b`, `openai/gpt-oss-20b` |

## Files

Paths match the repo. Nothing is deleted.

### New

- `DEPLOY-MANIFEST.md`
- `SESSION-HANDOFF-2026-12-26.md`
- `api/_ai-guard.js`
- `api/_groq.js`
- `scripts/ai-budget-gate.mjs`
- `scripts/lib/alert-rules.mjs`
- `scripts/lib/cross-source-signals.mjs`
- `scripts/lib/entity-graph.mjs`
- `scripts/lib/groq-models.mjs`
- `scripts/lib/seed-outcome.mjs`
- `scripts/lib/signal-baseline.mjs`
- `scripts/lib/theaters.mjs`
- `scripts/pilot-preflight.mjs`
- `scripts/pilot-smoke.mjs`
- `scripts/pilot.mjs`
- `scripts/pilot/api-plugin.mjs`
- `scripts/pilot/local-store.mjs`
- `scripts/register-telegram-webhook.mjs`
- `scripts/seed-outcome.mjs`
- `server/_shared/groq.ts`
- `src/app/backend-status.ts`
- `src/utils/graph-merge.ts`
- `tests/cross-source-signals.test.mjs`
- `tests/graph-merge.test.mts`
- `tests/groq-models.test.mjs`
- `tests/pilot.test.mjs`

### Replaced

- `.env.example`
- `.github/workflows/seed.yml`
- `.gitignore`
- `CHANGELOG.md`
- `api/_api-key.js`
- `api/_cors.js`
- `api/discord-webhook.js`
- `api/graph-analyze.js`
- `api/health.js`
- `api/insights.ts`
- `api/intelligence/hypotheses.js`
- `api/llm-health.js`
- `api/sitrep.js`
- `api/telegram-webhook.js`
- `package-lock.json`
- `package.json`
- `scripts/_seed-utils.mjs`
- `scripts/agent-sitrep.mjs`
- `scripts/ais-relay.cjs`
- `scripts/run-seeds.sh`
- `scripts/seed-agent-council.mjs`
- `scripts/seed-alerts.mjs`
- `scripts/seed-climate-anomalies.mjs`
- `scripts/seed-cross-source-signals.mjs`
- `scripts/seed-entity-graph.mjs`
- `scripts/seed-gdelt-raw.mjs`
- `scripts/seed-hypothesis-generator.mjs`
- `scripts/seed-insights-from-cache.mjs`
- `scripts/seed-insights.mjs`
- `scripts/seed-persons-of-interest.mjs`
- `scripts/seed-poi-discovery.mjs`
- `scripts/shared/tracked-persons.json`
- `server/_shared/cache-keys.ts`
- `server/_shared/llm.ts`
- `server/cors.ts`
- `server/osintview/aviation/v1/get-airport-ops-summary.ts`
- `server/osintview/aviation/v1/list-airport-flights.ts`
- `server/osintview/aviation/v1/track-aircraft.ts`
- `server/osintview/intelligence/v1/_batch-classify.ts`
- `server/osintview/intelligence/v1/_shared.ts`
- `server/osintview/intelligence/v1/classify-event.ts`
- `server/osintview/intelligence/v1/deduct-situation.ts`
- `server/osintview/intelligence/v1/get-country-intel-brief.ts`
- `server/osintview/news/v1/_shared.ts`
- `server/osintview/news/v1/summarize-article.ts`
- `src/App.ts`
- `src/app/data-loader.ts`
- `src/components/ClimateAnomalyPanel.ts`
- `src/components/CrossSourceSignalsPanel.ts`
- `src/components/HypothesisGeneratorPanel.ts`
- `src/components/IntelGraphPanel.ts`
- `src/components/StrategicRiskPanel.ts`
- `src/services/climate/index.ts`
- `tests/bootstrap.test.mjs`

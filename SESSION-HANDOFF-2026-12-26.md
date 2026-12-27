# Session handoff: Pilot build (2026-12-26)

For any AI agent or developer picking this up. Base commit: `52f59bb` on `main`.

## Project in one minute

- OSINTworldview-v2 ("World Monitor"), forked from koala73/worldmonitor. Live: osintworldview.vercel.app.
- **Vanilla TypeScript + Vite.** No React, no `.tsx`, no axios. Panels extend `Panel` and are registered in `src/config/panels.ts` and `lazyPanel()` in `src/app/panel-layout.ts`.
- Data flow: GitHub Actions (`seed.yml`, every 3h) -> `scripts/run-seeds.sh` -> Upstash Redis -> `api/` edge functions -> browser.
- `api/*.js` may import only `./_*.js` helpers and npm packages. That is why the Groq defaults exist in three copies.
- No simulated data in intelligence panels.

## State of production when this was written

Checked 2026-12-26: Redis unreachable, Upstash Vector 404, Neo4j error, Groq model 404. **This code does not bring those services back.** See the deploy steps.

## What changed

| Area | Files | Notes |
|---|---|---|
| Groq models | `scripts/lib/groq-models.mjs`, `api/_groq.js`, `server/_shared/groq.ts` | Three copies, kept equal by `tests/groq-models.test.mjs`. `ais-relay.cjs` has an inline version. Always use `modelParams()`: gpt-oss needs token headroom for hidden reasoning. |
| Geography | `scripts/lib/theaters.mjs` | Use `normalizeTheater()` and `theaterFromPoint()` for every new signal. |
| Baselines | `scripts/lib/signal-baseline.mjs` | New Redis key `intelligence:cross-source-signals:history:v1` (21 days). |
| Signals | `scripts/lib/cross-source-signals.mjs` | Pure logic. The seed script only does I/O. |
| Alerts | `scripts/lib/alert-rules.mjs` | Pure logic. |
| Link graph | `src/utils/graph-merge.ts` | `origin: 'user' or 'live'` on nodes. User nodes are never removed by a refresh. |
| Insights | `api/insights.ts` | 503 and `unknown` on failure. |

New signal type: `CROSS_SOURCE_SIGNAL_TYPE_TRAVEL_ADVISORY` (replaces the mislabelled `OREF_ALERT_CLUSTER`).

## Expected behaviour that may look like a bug

- **Surge signals stay silent for about a day** after the first run. They need 8 runs of history per theater.
- Link graphs saved by older versions: live nodes are recognised by "Source:" in their notes. Anything else is treated as the user's.
- The first seed run after deploy hides old hypotheses (version 1) until the AI produces new ones.

## Local pilot: how it works

`npm run pilot` (`scripts/pilot.mjs`) starts three things in one process, then runs the seed scripts as children:

- `scripts/pilot/local-store.mjs`: speaks the Upstash REST protocol on 127.0.0.1 and saves to `.pilot/store.json` (git-ignored). It supports only the commands the app uses, so **a new Redis command must be added there**.
- `scripts/pilot/api-plugin.mjs`: a Vite plugin that serves `api/**` with Vercel-style routing.
- Vite itself.

It reads API keys from `.env.local`, but never uses the cloud Redis, Vector, Neo4j, Telegram bot or Discord. Seeds get `SKIP_ENV_FILE=1`, or `_seed-utils.mjs` would load those settings again.

## Launch and safety pieces

| Piece | Files | Notes |
|---|---|---|
| Seed result | `scripts/lib/seed-outcome.mjs` | Classifies each run from exit code and log text. New seeds should log "not set" when a key is missing. |
| AI budget | `scripts/ai-budget-gate.mjs`, `api/_ai-guard.js` | First is for scheduled runs, second for visitors. The second refuses calls if Redis is down. |
| Entity graph | `scripts/lib/entity-graph.mjs` | Pure builder. Redis first, Neo4j optional. |
| Outage banner | `src/app/backend-status.ts` | Starts right after layout, not after data loading. |
| Webhooks | `api/telegram-webhook.js`, `scripts/register-telegram-webhook.mjs` | Secret is sha256 of `webhook:<bot token>`. Both files must agree. |

Office holders live in `scripts/shared/tracked-persons.json` and `CONNECTION_TEMPLATES` in `IntelGraphPanel.ts`. They go stale: check them by search. Use `status: "deceased"` rather than deleting an entry.

## What was and was not tested

- Tested: full test suites, both type checks, production build, the local pilot in a real browser, the seed runner, the outage banner.
- The pilot was tested with **stand-in feeds** (USGS, GDELT, WHO), because the build environment could not reach the real ones.
- **Not tested**: real Groq calls, real feeds, the Telegram and Discord services, a live GitHub Actions run, Windows.

## Known issues

1. **`.env.local` with 20 credentials is tracked in this public repo.** Rotate, then `git rm --cached .env.local`.
2. 33 package vulnerabilities remain (19 high, 0 critical). They need major upgrades of deck.gl, `@xenova/transformers`, `telegram` and others.
3. Signals with no working source: sanctions, forecast, shipping disruption, displacement surge. Their extractors expect keys or fields nothing writes.
4. GPS jamming has no baseline, so constant jamming near conflict zones always counts as one category.
5. At its default height the link graph is cramped. Enlarge the panel.
6. The home header overlaps slightly at 1440px wide.
7. One sidecar test fails on `main` too: it expects the Origin header to be stripped, but the sidecar sets it.
8. Lint reports 160 errors, the same number as before this work.

ash
npm run typecheck:all
npm run test:data        # 1283 pass
npm run test:sidecar     # 54 of 55 (see known issue 7)
npx vite build
```

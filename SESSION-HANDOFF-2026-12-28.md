# Session handoff: Live map (2026-12-28)

For any AI agent or developer picking this up. Base commit: `52f59bb` on `main`.

## Project in one minute

- OSINTworldview-v2 ("World Monitor"), forked from koala73/worldmonitor. Live: osintworldview.vercel.app.
- **Vanilla TypeScript + Vite.** No React, no `.tsx`, no axios. Panels extend `Panel` and are registered in `src/config/panels.ts` and `lazyPanel()` in `src/app/panel-layout.ts`.
- Data flow: GitHub Actions (`seed.yml`, every 3h) -> `scripts/run-seeds.sh` -> Upstash Redis -> `api/` edge functions -> browser.
- `api/*.js` may import only `./_*.js` helpers and npm packages. That is why the Groq defaults exist in three copies.
- No simulated data in intelligence panels.

## State of production

Checked 2026-12-28: pull request 58 is merged and live. Redis works, Groq works, the Seed Data workflow runs. Neo4j and Upstash Vector are gone and optional. Telegram is not set up in GitHub. GitHub runs the 3-hourly schedule only every 6 to 8 hours.

## Live map

`src/components/map/LiveOverlay.ts` is a second deck.gl overlay above the main map, with its own legend and details card. It is separate so that moving icons do not rebuild the other 60 layers in `DeckGLMap.ts`. `DeckGLMap.handleClick` asks it first whether a live icon was hit.

| Data | Endpoint | Source | Refresh |
|---|---|---|---|
| Aircraft by area | `api/adsb.js?tile=ROW_COL` | adsb.lol | 30 s, zoom 3.8+ |
| Aircraft worldwide | `api/adsb.js` | OpenSky if `OPENSKY_CLIENT_ID` and `_SECRET` are set, else adsb.lol military | 60 to 120 s |
| Ships by area | `api/live-ships.js?tile=ROW_COL` | Open Waters AIS | 2 min, zoom 4+ |
| Ship overview | `scripts/seed-ais-vessels.mjs` | Open Waters AIS | each seed run |
| Satellites | `api/satellites.js` | CelesTrak through `seed-orbital.mjs` | positions calculated in the browser |
| Conflict events | `api/live-conflicts.js` | GDELT 15-minute event files | 10 min |

- **Tiles**: `api/_tiles.js` and `src/services/live/tiles.ts` must hold the same maths. A test checks it. Tiles let visitors share cached answers, which keeps within the sources' limits.
- **Movement**: positions are carried forward from the last report using speed and course, up to 150 s for aircraft and 15 min for ships.
- **Conflict events**: `api/_conflict-events.js` holds the rules. **Raise `RULES` in `api/live-conflicts.js` when you change them**, so stored events are read again. The endpoint fills its own 24-hour history over about six requests after a reset. It stores one Redis key, `conflict:live-events:v1`, shared by previews and production.
- **Icons**: `src/config/live-icons.ts`. Every type the server can send needs an icon there. A test checks it.
- `live-conflicts.js` and `live-ships.js` are on the exempt list in `tests/edge-functions.test.mjs`, although new data endpoints should normally use protobuf. Reason: thousands of compact rows cached by tile, like `adsb.js`.

### Limits to know

- Conflict events are read from news by software. In a review of 73 real events, roughly one in ten that remained had a doubtful type or place. The map says so.
- Open Waters gets much of its worldwide coverage from aisstream.io and AISHub, and its own page says both end around January 1, 2027. **Ship coverage may shrink** to mostly Norway, Finland and volunteer receivers.
- Open Waters is free for personal use only. OpenSky needs a licence for live or commercial products.
- The 3D globe shows up to 150 notable satellites, but not the live aircraft, ships or conflict events. Phones use the simpler map without them.
- Not tested on the live site: the carrier report. The seed log prints a "Fleet report" line.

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
8. Lint reports 157 errors, all in older code.

ash
npm run typecheck:all
npm run test:data        # 1316 pass
npm run test:sidecar     # 54 of 55 (see known issue 7)
npx vite build
```

# Deploy manifest: Live map

## Install

**Easiest:** merge the pull request for the `live-map` branch on GitHub. Vercel then updates the live site.

**From the zip instead:** extract it over `C:\Users\salam\Downloads\OSINTworldview-v2` (matching `main` at `c2868e4`), delete the files listed under Removed, then commit and push.

No new keys are needed.

## After it is live

1. Open the site and press Ctrl+F5.
2. In the map's layer list, tick **Live Aircraft**, **Ship Traffic**, **Orbital Surveillance**, **Live Conflict Events** and **Military Activity**. Browsers that used the site before keep their old layer choices.
3. Zoom in to load every aircraft and ship in view.
4. On GitHub, run **Seed Data** once so the ship overview and the fixed feeds fill in.

## Optional settings

| Name | Where | What it does |
|---|---|---|
| `OPENSKY_CLIENT_ID`, `OPENSKY_CLIENT_SECRET` | Vercel | Every aircraft worldwide when zoomed out. Needs a licence for commercial or live products. |
| `OPENWATERS_AIS_TOKEN` | Vercel, GitHub | More ship requests per minute. Free for personal use. |
| `ADSBLOL_API_KEY` | Vercel | Higher aircraft limits. |
| `SITE_URL` | GitHub Actions variable | Only if the site moves to another address. |

`AISSTREAM_API_KEY` is no longer used and can be deleted.

## Files

### New

- `api/_conflict-events.js`
- `api/_tiles.js`
- `api/live-conflicts.js`
- `api/live-ships.js`
- `src/components/map/LiveOverlay.ts`
- `src/config/live-icons.ts`
- `src/services/live/classify.ts`
- `src/services/live/feeds.ts`
- `src/services/live/tiles.ts`
- `src/styles/live-map.css`
- `tests/live-map.test.mts`

### Replaced

- `.env.example`
- `.github/workflows/seed.yml`
- `CHANGELOG.md`
- `DEPLOY-MANIFEST.md`
- `SESSION-HANDOFF-2026-12-28.md`
- `api/adsb.js`
- `api/satellites.js`
- `scripts/lib/alert-rules.mjs`
- `scripts/pilot-preflight.mjs`
- `scripts/run-seeds.sh`
- `scripts/seed-ais-vessels.mjs`
- `scripts/seed-gdelt-intel.mjs`
- `scripts/seed-missile-events.mjs`
- `scripts/seed-orbital.mjs`
- `scripts/seed-persons-of-interest.mjs`
- `scripts/seed-security-advisories.mjs`
- `scripts/seed-service-statuses.mjs`
- `src/app/data-loader.ts`
- `src/components/DeckGLMap.ts`
- `src/components/MapContainer.ts`
- `src/components/POIPanel.ts`
- `src/config/map-layer-definitions.ts`
- `src/config/panels.ts`
- `src/config/variants/full.ts`
- `src/locales/en.json`
- `src/main.ts`
- `src/services/satellites.ts`
- `tests/edge-functions.test.mjs`

### Removed

- `src/workers/flight-worker.ts`

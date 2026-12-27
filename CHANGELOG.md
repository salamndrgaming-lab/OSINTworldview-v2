# Changelog: Pilot build

## December 26, 2026 (includes the Intelligence Integrity Fix below)

### New: local pilot

- `npm run pilot` runs the whole platform on one computer with no cloud accounts. It includes a local data store, the API and the seed scripts, and refreshes every 30 minutes.
- `npm run pilot:check` tests the cloud services before launch. `npm run pilot:smoke -- <url>` tests a running site.

### Fixed: launch blockers

- Seed runs report the truth. A script that fails but exits normally counts as failed, the workflow fails if more than half fail, and the Telegram message says so.
- The seed workflow stops early with a clear message if Redis is unreachable.
- Scheduled AI scripts run at most every 11 hours (`AI_MIN_HOURS`) to fit Groq's free tier.
- `/api/insights`, `/api/sitrep` and `/api/graph-analyze` now limit AI calls per visitor (4 a minute) and per day (`AI_DAILY_LIMIT`, default 30).
- The Telegram webhook only accepts requests carrying its secret. Discord command registration needs the bot token.
- The API trusts only this project's own Vercel addresses, not every `vercel.app` site.
- `/api/llm-health` checks that the models exist, not only that Groq answers.
- The link graph no longer needs Neo4j. A snapshot in Redis is served first.

### Fixed: honest output

- Simulated flights are gone from the aviation endpoints. With no source they return nothing, marked `unavailable`.
- A banner appears when the data backend is down.
- Strategic Risk shows no score without a risk source, and a notice when only some are reporting.
- The analyst tab's conflict feed loads. It called an address that does not exist.
- Climate says "unavailable" instead of "no anomalies" when nothing was measured.

### Fixed: people and link graph content

- Office holders updated: Mojtaba Khamenei (Iran), Gadi Eisenkot (Israel), Andy Burnham (UK), Ahmed al-Sharaa (Syria).
- Former leaders are no longer shown as leading a country. People who have died are no longer tracked.
- A person's default capital is no longer presented as a sighting.
- GDELT items are labelled as news coverage, not confirmed protests.
- Each event link shows what, where, when and source.

### Security updates

- Known package vulnerabilities went from 67 (4 critical) to 33 (0 critical). The rest need major version upgrades.

### Tests

- 17 new tests in `tests/pilot.test.mjs`.

---

# Changelog: Intelligence Integrity Fix

## December 26, 2026

### Fixed: AI models

- Groq retired every Llama model the code used, so AI features returned 404. Defaults are now `openai/gpt-oss-120b` and `openai/gpt-oss-20b`, overridable with `GROQ_MODEL` and `GROQ_FAST_MODEL`.
- Added token headroom and low reasoning effort for gpt-oss, which otherwise returns empty answers on small token budgets.
- Slowed the SITREP, agent council and persons-of-interest seeds to fit Groq's free-tier limits.

### Fixed: alerts and correlation

- Earthquake alerts never fired (wrong Redis key, field names and time window). `/api/sitrep` had the same wrong key.
- Cross-source signals now read the fields and severity values the seeds write. Previously cyber, outage, thermal, wildfire, weather, radiation and advisory signals could never fire.
- "UA", "Ukraine" and "ukraine-russia" now resolve to one theater, so composite escalation can join feeds.
- Surges (flights, unrest, cyber, wildfire) now need activity well above that theater's own 14-day baseline.
- Unrest older than 24 hours no longer counts as "past 24h". Flight data older than 4 hours is ignored.
- Composite escalation ignores "Global" and "Other", and counts fires and thermal spikes as one source.
- Travel advisories are no longer labelled as Israeli siren alerts. Only new ones count.
- Cyber signals say "hosted in", not "targeting": the feed gives the malicious host's country.

### Fixed: honest output

- Canned hypotheses with fixed probabilities are gone. If the AI fails, nothing new is published. Old payloads are hidden.
- `/api/insights` returns 503 with `threatLevel: "unknown"` on failure instead of 200 with "stable". It also reads keys that exist.

### Fixed: Intelligence Link Graph

- Loading live data no longer erases user-added entities.
- Live links now appear. They were all dropped because of an ID mismatch.
- Name variants ("USA", "United States") are one node. Regions are locations, not organizations.
- "Template" adds to the graph instead of replacing it.

### Tests

- 28 new tests. Fixed 2 failing bootstrap tests (`missileEvents` and `aisSnapshot` were missing from the registry).

---

# Changelog — Patch 9 Addendum

## Patch 9 — April 4, 2026

### Summary

Feature patch. Ports two koala seeds (thermal-escalation, security-advisories) that feed the cross-source-signals correlation engine. Adds a new CrossSourceSignalsPanel to display multi-domain intelligence fusion results. Before this patch, 2 of the 20 cross-source extractors returned empty because their source keys weren't populated. Now they produce real signals.

### New Files

**`scripts/seed-thermal-escalation.mjs`** (NEW — ported from koala)

- 62 lines. Reads `wildfire:fires:v1` (already seeded by seed-fire-detections). Computes thermal anomaly clusters using the lib below. Writes `thermal:escalation:v1` (6h TTL) + `thermal:escalation:history:v1`.
- Feeds cross-source-signals `extractThermalSpike()` extractor.

**`scripts/lib/thermal-escalation.mjs`** (NEW — ported from koala)

- 387 lines. Pure JavaScript, zero external dependencies.
- Clusters fire detections by proximity (20km radius), computes anomaly scores by comparing current activity to 7-day baseline, classifies conflict regions (Ukraine, Gaza, Syria, etc) for elevated alerting, maintains rolling history for trend detection.

**`scripts/seed-security-advisories.mjs`** (NEW — ported from koala)

- 225 lines. Scrapes travel advisory RSS feeds: US State Dept, UK FCDO, 12 US Embassy alert feeds, CDC Travel Notices, ECDC Epidemiological Updates.
- Writes `intelligence:advisories:v1` + `intelligence:advisories-bootstrap:v1` (3h TTL).
- Feeds cross-source-signals `extractOrefAlertCluster()` extractor.

**`src/components/CrossSourceSignalsPanel.ts`** (NEW)

- Reads `/api/bootstrap` → `crossSourceSignals`.
- Displays composite escalation zones as red banner cards (theater name, contributing categories, signal count, severity score).
- Individual signals listed by severity: icon, summary, theater, type label, age.
- Severity color coding: CRITICAL red, HIGH orange, MEDIUM amber, LOW green.
- Auto-refreshes every 5 minutes. Shows CRIT/HIGH counts in header.

### Modified Files

**`src/config/variants/full.ts`** — added `'cross-source-signals'` to DEFAULT_PANELS (priority 1)
**`src/components/index.ts`** — added `CrossSourceSignalsPanel` export
**`src/config/panels.ts`** — added to intelligence panelKeys array
**`src/app/panel-layout.ts`** — added lazy panel import
**`.github/workflows/seed.yml`** — added seed-thermal-escalation + seed-security-advisories before cross-source-signals in Job 2

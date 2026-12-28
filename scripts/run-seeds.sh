#!/usr/bin/env bash
# ─────────────────────────────────────────────────────────────────────────────
# run-seeds.sh — Parallel seed runner with per-seed timeouts
#
# Runs seeds in dependency-ordered waves. Within each wave, seeds execute in
# parallel (background processes). Each seed gets a hard timeout so one stuck
# seed never blocks the rest. Failures are logged but don't abort the run.
#
# Usage:
#   ./scripts/run-seeds.sh           # run all waves
#   ./scripts/run-seeds.sh --wave 1  # run only wave 1 (free sources)
#
# Designed for GitHub Actions cron. Replaces the sequential step-per-seed
# approach that caused 30-minute timeouts and cascading cancellations.
# ─────────────────────────────────────────────────────────────────────────────
set -euo pipefail

SEED_DIR="$(cd "$(dirname "$0")" && pwd)"
TIMEOUT_DEFAULT=120   # 2 min per seed (most finish in 5-20s)
TIMEOUT_LONG=240      # 4 min for AIS, AI seeds
TIMEOUT_FIRES=420     # 27 calls, at least 6 s apart
TIMEOUT_GDELT=180     # 3 min for GDELT consumers
LOG_DIR="/tmp/seed-logs"
mkdir -p "$LOG_DIR"

# Counters — use files because run_seed executes in background subshells
COUNT_DIR=$(mktemp -d)
echo 0 > "$COUNT_DIR/total"
echo 0 > "$COUNT_DIR/passed"
echo 0 > "$COUNT_DIR/failed"
echo 0 > "$COUNT_DIR/skipped"
: > "$COUNT_DIR/failed_seeds"
START_TIME=$(date +%s)

inc() { flock "$COUNT_DIR/$1" bash -c "echo \$(( \$(cat \"$COUNT_DIR/$1\") + 1 )) > \"$COUNT_DIR/$1\""; }

# ── Helpers ──────────────────────────────────────────────────────────────────

run_seed() {
  local script="$1"
  local timeout="${2:-$TIMEOUT_DEFAULT}"
  local name
  name=$(basename "$script" .mjs)
  local logfile="$LOG_DIR/$name.log"

  inc total

  if [ ! -f "$SEED_DIR/$script" ]; then
    echo "  SKIP  $name (file not found)"
    inc skipped
    return 0
  fi

  # Run with timeout; capture exit code
  local exit_code=0
  timeout --signal=KILL "$timeout" node "$SEED_DIR/$script" > "$logfile" 2>&1 || exit_code=$?

  # Seeds exit 0 on "graceful" failures to protect old data, so read the log too
  local outcome
  outcome=$(node "$SEED_DIR/seed-outcome.mjs" "$exit_code" "$logfile")

  if [ "$outcome" = "ok" ]; then
    echo "  OK    $name"
    inc passed
  elif [ "$outcome" = "skipped" ]; then
    echo "  SKIP  $name ($(grep -iE 'skip|not set|No data' "$logfile" | head -1 | cut -c1-100 | sed 's/^ *//'))"
    inc skipped
  elif [ "$outcome" = "timeout" ]; then
    echo "  KILL  $name (timeout ${timeout}s)"
    inc failed
    flock "$COUNT_DIR/failed_seeds" bash -c "echo -n ' ${name}(timeout)' >> \"$COUNT_DIR/failed_seeds\""
  else
    echo "  FAIL  $name (exit $exit_code)"
    inc failed
    flock "$COUNT_DIR/failed_seeds" bash -c "echo -n ' ${name}(${exit_code})' >> \"$COUNT_DIR/failed_seeds\""
    # Print last 5 lines of log for diagnosis
    tail -5 "$logfile" 2>/dev/null | sed 's/^/        /'
  fi
}

# Run seeds in parallel within a wave. Wait for all to finish before next wave.
run_wave() {
  local wave_name="$1"
  shift
  echo ""
  echo "━━━ Wave: $wave_name ━━━"
  local pids=()

  for entry in "$@"; do
    # Format: "script.mjs" or "script.mjs:timeout"
    local script timeout
    script="${entry%%:*}"
    timeout="${entry#*:}"
    [ "$timeout" = "$script" ] && timeout="$TIMEOUT_DEFAULT"

    run_seed "$script" "$timeout" &
    pids+=($!)
  done

  # Wait for all background seeds in this wave
  for pid in "${pids[@]}"; do
    wait "$pid" 2>/dev/null || true
  done
}

# ── Wave Definitions ─────────────────────────────────────────────────────────
# Seeds in the same wave run in parallel. Waves run sequentially.
# Later waves may depend on keys written by earlier waves.

wave_1_free_sources() {
  run_wave "Free Data Sources (no API keys)" \
    "seed-earthquakes.mjs" \
    "seed-natural-events.mjs" \
    "seed-weather-alerts.mjs" \
    "seed-commodity-quotes.mjs" \
    "seed-unrest-events.mjs" \
    "seed-prediction-markets.mjs" \
    "seed-service-statuses.mjs" \
    "seed-climate-anomalies.mjs" \
    "seed-gulf-quotes.mjs" \
    "seed-etf-flows.mjs" \
    "seed-bis-data.mjs" \
    "seed-displacement-summary.mjs" \
    "seed-iran-events.mjs" \
    "seed-submarine-cables.mjs" \
    "seed-usa-spending.mjs" \
    "seed-wb-indicators.mjs"
}

wave_2_api_key_sources() {
  run_wave "API-Key Sources" \
    "seed-market-quotes.mjs" \
    "seed-cyber-threats.mjs" \
    "seed-crypto-quotes.mjs" \
    "seed-fire-detections.mjs:$TIMEOUT_FIRES" \
    "seed-ucdp-events.mjs" \
    "seed-internet-outages.mjs" \
    "seed-military-flights.mjs" \
    "seed-airport-delays.mjs" \
    "seed-stablecoin-markets.mjs" \
    "seed-webcams.mjs" \
    "seed-webcams-fallback.mjs" \
    "fetch-gpsjam.mjs" \
    "seed-ais-vessels.mjs:$TIMEOUT_LONG"
}

wave_3_gdelt_consumers() {
  run_wave "GDELT Consumers (read gdelt:raw:v1)" \
    "seed-gdelt-intel.mjs:$TIMEOUT_GDELT" \
    "seed-missile-events.mjs:$TIMEOUT_GDELT" \
    "seed-warcam.mjs:$TIMEOUT_GDELT" \
    "seed-telegram-narratives.mjs:$TIMEOUT_GDELT" \
    "seed-narrative-drift.mjs:$TIMEOUT_GDELT"
}

wave_4_aggregators() {
  run_wave "Aggregators + Non-GDELT Intel" \
    "seed-correlation.mjs" \
    "seed-chokepoint-flow.mjs" \
    "seed-telegram-osint.mjs" \
    "seed-orbital.mjs" \
    "seed-conflict-forecast.mjs" \
    "seed-disease-outbreaks.mjs" \
    "seed-radiation.mjs" \
    "seed-thermal-escalation.mjs" \
    "seed-security-advisories.mjs"
}

# Heavy AI seeds only run when the Groq budget allows (see ai-budget-gate.mjs).
AI_DUE=no
check_ai_budget() {
  if node "$SEED_DIR/ai-budget-gate.mjs"; then AI_DUE=yes; fi
}

wave_5_ai_powered() {
  local seeds=("seed-insights-from-cache.mjs:$TIMEOUT_LONG")
  if [ "$AI_DUE" = "yes" ]; then
    seeds+=("seed-persons-of-interest.mjs:$TIMEOUT_LONG" "seed-poi-discovery.mjs:$TIMEOUT_LONG")
  fi
  run_wave "AI-Powered Seeds (Groq)" "${seeds[@]}"
}

TIMEOUT_COUNCIL=240   # 4 min for agent council (6 agents batched + chair; ~60s typical, 4 min safety)

# WAVE 6 — Primary derivatives. All read ONLY from waves 1-5 keys.
# hypothesis-generator and agent-council MOVED to wave 7 because they read
# intelligence:agent-sitrep:v1 which is written by agent-sitrep.mjs in this wave.
wave_6_derivatives() {
  local seeds=("seed-alerts.mjs" "seed-cross-source-signals.mjs")
  [ "$AI_DUE" = "yes" ] && seeds+=("agent-sitrep.mjs:$TIMEOUT_LONG")
  run_wave "Derivative Seeds (read upstream keys)" "${seeds[@]}"
}

# WAVE 7 — Secondary derivatives + archival. Reads wave 6 agent-sitrep output.
# Merged with archival so agent-council/hypothesis-generator run in parallel
# with vector-index/snapshot/entity-graph instead of serialising after them.
wave_7_archival() {
  local seeds=("seed-vector-index.mjs:$TIMEOUT_LONG" "seed-snapshot.mjs" "seed-entity-graph.mjs:$TIMEOUT_LONG")
  [ "$AI_DUE" = "yes" ] && seeds+=("seed-hypothesis-generator.mjs:$TIMEOUT_LONG" "seed-agent-council.mjs:$TIMEOUT_COUNCIL")
  run_wave "Final: archival + agent council (parallel)" "${seeds[@]}"
}

# ── Main ─────────────────────────────────────────────────────────────────────

echo "╔══════════════════════════════════════════════════════════╗"
echo "║  OSINTview — Seed Pipeline Runner                   ║"
echo "║  $(date -u '+%Y-%m-%d %H:%M UTC')                                    ║"
echo "╚══════════════════════════════════════════════════════════╝"

WAVE_FILTER="${1:-all}"
case "$WAVE_FILTER ${2:-}" in
  all*|"--wave 5"|"--wave 6"|"--wave 7") check_ai_budget ;;
esac

if [ "$WAVE_FILTER" = "--wave" ]; then
  WAVE_NUM="${2:-all}"
  case "$WAVE_NUM" in
    1) wave_1_free_sources ;;
    2) wave_2_api_key_sources ;;
    3) wave_3_gdelt_consumers ;;
    4) wave_4_aggregators ;;
    5) wave_5_ai_powered ;;
    6) wave_6_derivatives ;;
    7) wave_7_archival ;;
    *) echo "Unknown wave: $WAVE_NUM"; exit 1 ;;
  esac
else
  wave_1_free_sources
  wave_2_api_key_sources
  wave_3_gdelt_consumers
  wave_4_aggregators
  wave_5_ai_powered
  wave_6_derivatives
  wave_7_archival
fi

# ── Summary ──────────────────────────────────────────────────────────────────

END_TIME=$(date +%s)
ELAPSED=$(( END_TIME - START_TIME ))

TOTAL=$(cat "$COUNT_DIR/total")
PASSED=$(cat "$COUNT_DIR/passed")
FAILED=$(cat "$COUNT_DIR/failed")
SKIPPED=$(cat "$COUNT_DIR/skipped")
FAILED_SEEDS=$(cat "$COUNT_DIR/failed_seeds")

echo ""
echo "═══════════════════════════════════════════════════════════"
echo "  SEED RUN COMPLETE in ${ELAPSED}s"
echo "  Total: $TOTAL | Passed: $PASSED | Failed: $FAILED | Skipped: $SKIPPED"
if [ -n "$FAILED_SEEDS" ]; then
  echo "  Failed:$FAILED_SEEDS"
fi
echo "═══════════════════════════════════════════════════════════"

# Cleanup temp files
rm -rf "$COUNT_DIR"

# Hand the real result to the workflow so notifications can tell the truth
if [ -n "${GITHUB_OUTPUT:-}" ]; then
  {
    echo "total=$TOTAL"
    echo "passed=$PASSED"
    echo "failed=$FAILED"
    echo "skipped=$SKIPPED"
    echo "failed_seeds=$FAILED_SEEDS"
  } >> "$GITHUB_OUTPUT"
fi

# A few failing sources are normal. Most of them failing means something is
# broken (Redis, network, secrets), so mark the run as failed.
RAN=$(( PASSED + FAILED ))
if [ "$RAN" -eq 0 ] || [ $(( FAILED * 2 )) -gt "$RAN" ]; then
  echo "  RESULT: FAILED (more than half of the seeds failed)"
  exit 1
fi
exit 0

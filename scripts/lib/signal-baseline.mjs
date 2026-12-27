/**
 * Rolling baselines for count-based signals. A "surge" means "well above this
 * theater's own recent normal", not "some activity exists".
 *
 * History shape: { series: { "<metric>|<theater>": [[timestampMs, count], ...] } }
 */
export const BASELINE_WINDOW_MS = 14 * 86400_000;
/** One day of 3-hourly runs before a metric may raise a surge. */
export const MIN_SAMPLES = 8;
export const MIN_Z = 2;
const MIN_GAP_MS = 60 * 60_000; // ignore re-runs so they can't fill the baseline

/**
 * Compare current counts with history and record them.
 * @returns {{surges: Array<{theater,count,mean,z}>, learning: string[]}}
 */
export function detectSurges(metric, counts, history, { nowMs = Date.now(), minCount = 5 } = {}) {
  history.series ??= {};
  const prefix = `${metric}|`;
  // Theaters seen before but silent now count as zero.
  const theaters = new Set([
    ...counts.keys(),
    ...Object.keys(history.series).filter((k) => k.startsWith(prefix)).map((k) => k.slice(prefix.length)),
  ]);
  const surges = [];
  const learning = [];

  for (const theater of theaters) {
    const key = prefix + theater;
    const count = counts.get(theater) || 0;
    const past = (history.series[key] || []).filter(([t]) => nowMs - t <= BASELINE_WINDOW_MS && t <= nowMs);

    if (past.length >= MIN_SAMPLES) {
      const mean = past.reduce((s, [, c]) => s + c, 0) / past.length;
      const variance = past.reduce((s, [, c]) => s + (c - mean) ** 2, 0) / (past.length - 1);
      // Poisson floor: small counts are noisy even if history looks flat.
      const sd = Math.max(1, Math.sqrt(variance), Math.sqrt(mean));
      const z = (count - mean) / sd;
      if (count >= minCount && z >= MIN_Z) surges.push({ theater, count, mean, z });
    } else if (count > 0) {
      learning.push(theater);
    }

    const last = past[past.length - 1];
    if (!last || nowMs - last[0] >= MIN_GAP_MS) past.push([nowMs, count]);
    if (past.some(([, c]) => c > 0)) history.series[key] = past;
    else delete history.series[key];
  }

  surges.sort((a, b) => b.z - a.z);
  return { surges, learning };
}

/** z=2 is about MEDIUM, z=3 HIGH, z>=5 CRITICAL for a base weight of 2.5-3. */
export function surgeFactor(z) {
  return Math.min(1.5, z / 3.5);
}

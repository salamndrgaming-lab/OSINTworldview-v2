/**
 * What actually happened in a seed run. Seeds exit 0 on "graceful" failures to
 * protect old data, so the exit code alone cannot be trusted.
 */
export function classifySeed(exitCode, log) {
  if (exitCode === 137 || exitCode === 124) return 'timeout';
  if (/Missing UPSTASH/.test(log)) return 'failed';
  if (/\b[A-Z_]+_(KEY|TOKEN) not set/.test(log) && !/"event":"seed_complete"/.test(log)) return 'skipped'; // optional feed
  if (exitCode !== 0) return 'failed';
  if (/FETCH FAILED|Failed gracefully/.test(log)) return 'failed';
  if (/"event":"seed_complete"/.test(log)) return 'ok';
  if (/^\s*SKIP(PED)?:|(not set|required).*(skipping|get a free key)|API_KEY required|— skipping( write)?\.?$|No data to graph/im.test(log)) return 'skipped';
  return 'ok';
}

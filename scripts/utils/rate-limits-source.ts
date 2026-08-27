/**
 * Decide where the rendered rate limits come from: stdin vs the usage API.
 *
 * Claude Code passes rate_limits on statusline stdin, but those are whatever
 * the running session last learned — right after a `cswap switch` they still
 * describe the PREVIOUS account. During a short window after a detected
 * switch, stdin is distrusted entirely and the API path is used instead
 * (which itself falls back to cswap's last-known-good on failure). If both
 * fail, null beats old-account numbers presented as current.
 *
 * @tested scripts/__tests__/rate-limits-source.test.ts
 */
import type { UsageLimits, Config } from '../types.js';
import { fetchUsageLimits } from './api-client.js';
import { wasRecentSwitch } from './cswap.js';
import { debugLog } from './debug.js';

/** How long after a cswap switch stdin rate limits are considered stale. */
export const SWITCH_DISTRUST_SECONDS = 60;

/**
 * Resolve the rate limits to render.
 * Mirrors the pre-cswap behavior exactly when no switch happened:
 * stdin missing → full API fallback; plan 'max' → hybrid (stdin 5h/7d +
 * API model-scoped weeklies); otherwise stdin as-is.
 */
export async function resolveRateLimits(
  stdinLimits: UsageLimits | null,
  config: Config
): Promise<UsageLimits | null> {
  const ttl = config.cache.ttlSeconds;

  if (stdinLimits && (await wasRecentSwitch(SWITCH_DISTRUST_SECONDS))) {
    debugLog('rate-limits', 'recent cswap switch: distrusting stdin rate limits');
    return fetchUsageLimits(ttl);
  }

  if (!stdinLimits) {
    return fetchUsageLimits(ttl);
  }

  if (config.plan === 'max') {
    const apiLimits = await fetchUsageLimits(ttl);
    return {
      ...stdinLimits,
      seven_day_sonnet: apiLimits?.seven_day_sonnet ?? null,
      seven_day_fable: apiLimits?.seven_day_fable ?? null,
    };
  }

  return stdinLimits;
}

/**
 * @handbook 8.1-test-structure
 * @covers scripts/utils/rate-limits-source.ts
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { UsageLimits, Config } from '../types.js';
import { DEFAULT_CONFIG } from '../types.js';

vi.mock('../utils/api-client.js', () => ({
  fetchUsageLimits: vi.fn(),
}));

vi.mock('../utils/cswap.js', () => ({
  wasRecentSwitch: vi.fn(),
}));

const STDIN_LIMITS: UsageLimits = {
  five_hour: { utilization: 80, resets_at: null },
  seven_day: { utilization: 40, resets_at: null },
  seven_day_sonnet: null,
  seven_day_fable: null,
};

const API_LIMITS: UsageLimits = {
  five_hour: { utilization: 5, resets_at: null },
  seven_day: { utilization: 10, resets_at: null },
  seven_day_sonnet: { utilization: 15, resets_at: null },
  seven_day_fable: { utilization: 20, resets_at: null },
};

function config(plan: 'pro' | 'max'): Config {
  return { ...DEFAULT_CONFIG, plan };
}

describe('resolveRateLimits', () => {
  beforeEach(() => {
    vi.resetModules();
    vi.clearAllMocks();
  });

  async function arrange(recentSwitch: boolean, apiResult: UsageLimits | null) {
    const cswap = await import('../utils/cswap.js');
    const api = await import('../utils/api-client.js');
    vi.mocked(cswap.wasRecentSwitch).mockResolvedValue(recentSwitch);
    vi.mocked(api.fetchUsageLimits).mockResolvedValue(apiResult);
    return { cswap, api };
  }

  it('uses the API when stdin has no rate limits', async () => {
    await arrange(false, API_LIMITS);
    const { resolveRateLimits } = await import('../utils/rate-limits-source.js');
    expect(await resolveRateLimits(null, config('max'))).toEqual(API_LIMITS);
  });

  it('merges API model-scoped weeklies into stdin limits on the max plan', async () => {
    await arrange(false, API_LIMITS);
    const { resolveRateLimits } = await import('../utils/rate-limits-source.js');
    expect(await resolveRateLimits(STDIN_LIMITS, config('max'))).toEqual({
      ...STDIN_LIMITS,
      seven_day_sonnet: API_LIMITS.seven_day_sonnet,
      seven_day_fable: API_LIMITS.seven_day_fable,
    });
  });

  it('returns stdin limits as-is on the pro plan', async () => {
    const { api } = await arrange(false, API_LIMITS);
    const { resolveRateLimits } = await import('../utils/rate-limits-source.js');
    expect(await resolveRateLimits(STDIN_LIMITS, config('pro'))).toEqual(STDIN_LIMITS);
    expect(api.fetchUsageLimits).not.toHaveBeenCalled();
  });

  it('distrusts stdin entirely right after a cswap switch', async () => {
    await arrange(true, API_LIMITS);
    const { resolveRateLimits } = await import('../utils/rate-limits-source.js');
    // stdin says 80% (old account); the API answer (new account) must win whole
    expect(await resolveRateLimits(STDIN_LIMITS, config('max'))).toEqual(API_LIMITS);
  });

  it('does not fall back to stale stdin when the API fails during the switch window', async () => {
    await arrange(true, null);
    const { resolveRateLimits } = await import('../utils/rate-limits-source.js');
    // Old-account numbers presented as current are worse than a brief blank
    expect(await resolveRateLimits(STDIN_LIMITS, config('pro'))).toBeNull();
  });
});

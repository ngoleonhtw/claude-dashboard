/**
 * @handbook 8.1-test-structure
 * @covers scripts/utils/api-client.ts (cswap last-good fallback)
 *
 * Right after `cswap switch`, the swapped-in token can be expired (401) or
 * `.credentials.json` can be briefly unreadable, and no file cache exists for
 * the new token's hash. The api client must then fall back to cswap's
 * last-known-good measurement for the active account instead of rendering
 * blank widgets.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import path from 'path';
import os from 'os';
import { rm } from 'fs/promises';
import type { UsageLimits } from '../types.js';

const TEST_DIR = path.join(os.tmpdir(), 'claude-dashboard-apicswap-test-' + process.pid);

vi.mock('os', async (importOriginal) => {
  const actual = await importOriginal<typeof import('os')>();
  return { ...actual, homedir: () => TEST_DIR };
});

vi.mock('../utils/credentials.js', () => ({
  getCredentials: vi.fn(),
}));

vi.mock('../utils/cswap.js', () => ({
  getActiveCswapAccount: vi.fn(),
  getCswapUsageFallback: vi.fn(),
}));

const CSWAP_LIMITS: UsageLimits = {
  five_hour: { utilization: 62.5, resets_at: null },
  seven_day: { utilization: 31.0, resets_at: null },
  seven_day_sonnet: null,
  seven_day_fable: { utilization: 12.0, resets_at: null },
};

describe('api-client cswap fallback', () => {
  beforeEach(() => {
    vi.resetModules();
    vi.clearAllMocks();
    vi.stubGlobal('fetch', vi.fn());
  });

  afterEach(async () => {
    vi.unstubAllGlobals();
    try {
      await rm(TEST_DIR, { recursive: true, force: true });
    } catch {
      /* ignore */
    }
  });

  async function arrangeCswap(present: boolean): Promise<void> {
    const cswap = await import('../utils/cswap.js');
    if (present) {
      vi.mocked(cswap.getActiveCswapAccount).mockResolvedValue({
        slot: 1,
        email: 'work@example.com',
        alias: 'work',
        organizationName: null,
      });
      vi.mocked(cswap.getCswapUsageFallback).mockResolvedValue({
        limits: CSWAP_LIMITS,
        fetchedAtMs: Date.now() - 60_000,
      });
    } else {
      vi.mocked(cswap.getActiveCswapAccount).mockResolvedValue(null);
      vi.mocked(cswap.getCswapUsageFallback).mockResolvedValue(null);
    }
  }

  it('falls back to cswap last-good when the API rejects the fresh token', async () => {
    const { getCredentials } = await import('../utils/credentials.js');
    vi.mocked(getCredentials).mockResolvedValue('fresh-swapped-token');
    vi.mocked(fetch).mockResolvedValue(new Response('{}', { status: 401 }));
    await arrangeCswap(true);

    const { fetchUsageLimits } = await import('../utils/api-client.js');
    expect(await fetchUsageLimits(300)).toEqual(CSWAP_LIMITS);
  });

  it('falls back to cswap last-good when credentials are unreadable mid-swap', async () => {
    const { getCredentials } = await import('../utils/credentials.js');
    vi.mocked(getCredentials).mockResolvedValue(null);
    await arrangeCswap(true);

    const { fetchUsageLimits } = await import('../utils/api-client.js');
    expect(await fetchUsageLimits(300)).toEqual(CSWAP_LIMITS);
  });

  it('still returns null on API failure when cswap is not installed', async () => {
    const { getCredentials } = await import('../utils/credentials.js');
    vi.mocked(getCredentials).mockResolvedValue('some-token');
    vi.mocked(fetch).mockResolvedValue(new Response('{}', { status: 401 }));
    await arrangeCswap(false);

    const { fetchUsageLimits } = await import('../utils/api-client.js');
    expect(await fetchUsageLimits(300)).toBeNull();
  });

  it('prefers a successful API response over the cswap fallback', async () => {
    const { getCredentials } = await import('../utils/credentials.js');
    vi.mocked(getCredentials).mockResolvedValue('good-token');
    vi.mocked(fetch).mockResolvedValue(
      new Response(
        JSON.stringify({
          five_hour: { utilization: 10, resets_at: null },
          seven_day: { utilization: 20, resets_at: null },
          seven_day_sonnet: null,
        }),
        { status: 200 }
      )
    );
    await arrangeCswap(true);

    const { fetchUsageLimits } = await import('../utils/api-client.js');
    const result = await fetchUsageLimits(300);
    expect(result?.five_hour?.utilization).toBe(10);
  });
});

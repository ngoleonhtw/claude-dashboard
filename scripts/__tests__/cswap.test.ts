/**
 * @handbook 8.1-test-structure
 * @covers scripts/utils/cswap.ts
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { mkdir, writeFile, rm } from 'fs/promises';
import path from 'path';
import os from 'os';

const TEST_DIR = path.join(os.tmpdir(), 'claude-dashboard-cswap-test-' + process.pid);
const XDG_SWAP_DIR = path.join(TEST_DIR, '.local', 'share', 'claude-swap');
const LEGACY_SWAP_DIR = path.join(TEST_DIR, '.claude-swap-backup');
const CLAUDE_JSON = path.join(TEST_DIR, '.claude.json');

// Mock homedir to use test directory
vi.mock('os', async (importOriginal) => {
  const actual = await importOriginal<typeof import('os')>();
  return { ...actual, homedir: () => TEST_DIR };
});

const SEQUENCE = {
  activeAccountNumber: 2,
  lastUpdated: '2026-08-26T01:01:20Z',
  sequence: [1, 2],
  accounts: {
    '1': {
      email: 'work@example.com',
      uuid: 'uuid-1',
      organizationUuid: 'org-uuid',
      organizationName: 'Work Org',
      alias: 'work',
    },
    '2': {
      email: 'personal@example.com',
      uuid: 'uuid-2',
      organizationUuid: 'org-uuid-2',
      organizationName: 'Personal Org',
    },
  },
};

const USAGE_STORE = {
  schemaVersion: 2,
  accounts: {
    '1': {
      email: 'work@example.com',
      lastGood: {
        five_hour: { pct: 62.5 },
        seven_day: { pct: 31.0 },
        scoped: [
          { name: 'Fable', pct: 12.0 },
          { name: 'Sonnet', pct: 5.5 },
        ],
      },
      fetchedAt: 1787804617.5,
    },
    '2': {
      email: 'personal@example.com',
      lastGood: null,
      fetchedAt: null,
    },
  },
};

async function writeSwapFiles(
  dir: string,
  { sequence = SEQUENCE, usage = USAGE_STORE }: { sequence?: unknown; usage?: unknown } = {}
): Promise<void> {
  await mkdir(path.join(dir, 'cache'), { recursive: true });
  await writeFile(path.join(dir, 'sequence.json'), JSON.stringify(sequence));
  await writeFile(path.join(dir, 'cache', 'usage.json'), JSON.stringify(usage));
}

async function writeClaudeJson(email: string): Promise<void> {
  await writeFile(CLAUDE_JSON, JSON.stringify({ oauthAccount: { emailAddress: email } }));
}

describe('cswap', () => {
  const originalXdg = process.env.XDG_DATA_HOME;
  const originalConfigDir = process.env.CLAUDE_CONFIG_DIR;

  beforeEach(async () => {
    vi.resetModules();
    delete process.env.XDG_DATA_HOME;
    delete process.env.CLAUDE_CONFIG_DIR;
    await mkdir(TEST_DIR, { recursive: true });
  });

  afterEach(async () => {
    if (originalXdg === undefined) delete process.env.XDG_DATA_HOME;
    else process.env.XDG_DATA_HOME = originalXdg;
    if (originalConfigDir === undefined) delete process.env.CLAUDE_CONFIG_DIR;
    else process.env.CLAUDE_CONFIG_DIR = originalConfigDir;
    try {
      await rm(TEST_DIR, { recursive: true, force: true });
    } catch {
      /* ignore */
    }
  });

  describe('getCswapDataDir', () => {
    it('returns null when cswap is not installed', async () => {
      const { getCswapDataDir } = await import('../utils/cswap.js');
      expect(await getCswapDataDir()).toBeNull();
    });

    it('finds the default XDG data dir', async () => {
      await writeSwapFiles(XDG_SWAP_DIR);
      const { getCswapDataDir } = await import('../utils/cswap.js');
      expect(await getCswapDataDir()).toBe(XDG_SWAP_DIR);
    });

    it('honors XDG_DATA_HOME', async () => {
      const custom = path.join(TEST_DIR, 'xdg-custom');
      await writeSwapFiles(path.join(custom, 'claude-swap'));
      process.env.XDG_DATA_HOME = custom;
      const { getCswapDataDir } = await import('../utils/cswap.js');
      expect(await getCswapDataDir()).toBe(path.join(custom, 'claude-swap'));
    });

    it('falls back to the legacy backup dir', async () => {
      await writeSwapFiles(LEGACY_SWAP_DIR);
      const { getCswapDataDir } = await import('../utils/cswap.js');
      expect(await getCswapDataDir()).toBe(LEGACY_SWAP_DIR);
    });
  });

  describe('getActiveCswapAccount', () => {
    it('returns null when cswap is not installed', async () => {
      await writeClaudeJson('work@example.com');
      const { getActiveCswapAccount } = await import('../utils/cswap.js');
      expect(await getActiveCswapAccount()).toBeNull();
    });

    it('resolves the live oauthAccount email to its cswap slot and alias', async () => {
      await writeSwapFiles(XDG_SWAP_DIR);
      await writeClaudeJson('work@example.com');
      const { getActiveCswapAccount } = await import('../utils/cswap.js');
      expect(await getActiveCswapAccount()).toEqual({
        slot: 1,
        email: 'work@example.com',
        alias: 'work',
        organizationName: 'Work Org',
      });
    });

    it('reports a missing alias as null', async () => {
      await writeSwapFiles(XDG_SWAP_DIR);
      await writeClaudeJson('personal@example.com');
      const { getActiveCswapAccount } = await import('../utils/cswap.js');
      const account = await getActiveCswapAccount();
      expect(account?.slot).toBe(2);
      expect(account?.alias).toBeNull();
    });

    it('falls back to activeAccountNumber when .claude.json has no oauthAccount', async () => {
      await writeSwapFiles(XDG_SWAP_DIR);
      await writeFile(CLAUDE_JSON, JSON.stringify({}));
      const { getActiveCswapAccount } = await import('../utils/cswap.js');
      const account = await getActiveCswapAccount();
      expect(account?.slot).toBe(2);
      expect(account?.email).toBe('personal@example.com');
    });

    it('returns the live email with no slot when cswap does not know it', async () => {
      await writeSwapFiles(XDG_SWAP_DIR);
      await writeClaudeJson('stranger@example.com');
      const { getActiveCswapAccount } = await import('../utils/cswap.js');
      expect(await getActiveCswapAccount()).toEqual({
        slot: null,
        email: 'stranger@example.com',
        alias: null,
        organizationName: null,
      });
    });
  });

  describe('getCswapUsageFallback', () => {
    it('maps a lastGood measurement to UsageLimits', async () => {
      await writeSwapFiles(XDG_SWAP_DIR);
      const { getCswapUsageFallback } = await import('../utils/cswap.js');
      const result = await getCswapUsageFallback('work@example.com');
      expect(result).toEqual({
        limits: {
          five_hour: { utilization: 62.5, resets_at: null },
          seven_day: { utilization: 31.0, resets_at: null },
          seven_day_sonnet: { utilization: 5.5, resets_at: null },
          seven_day_fable: { utilization: 12.0, resets_at: null },
        },
        fetchedAtMs: 1787804617500,
      });
    });

    it('returns null when the account has no lastGood measurement', async () => {
      await writeSwapFiles(XDG_SWAP_DIR);
      const { getCswapUsageFallback } = await import('../utils/cswap.js');
      expect(await getCswapUsageFallback('personal@example.com')).toBeNull();
    });

    it('returns null for an unknown account', async () => {
      await writeSwapFiles(XDG_SWAP_DIR);
      const { getCswapUsageFallback } = await import('../utils/cswap.js');
      expect(await getCswapUsageFallback('stranger@example.com')).toBeNull();
    });

    it('rejects a usage store with an unexpected schemaVersion', async () => {
      await writeSwapFiles(XDG_SWAP_DIR, { usage: { accounts: USAGE_STORE.accounts } });
      const { getCswapUsageFallback } = await import('../utils/cswap.js');
      expect(await getCswapUsageFallback('work@example.com')).toBeNull();
    });
  });

  describe('getRecentSwitchInfo', () => {
    it('reports a recent manual switch from sequence.json', async () => {
      const recent = { ...SEQUENCE, lastUpdated: new Date(Date.now() - 10_000).toISOString() };
      await writeSwapFiles(XDG_SWAP_DIR, { sequence: recent });
      const { getRecentSwitchInfo } = await import('../utils/cswap.js');
      expect(await getRecentSwitchInfo(60)).toEqual({ switched: true, viaAuto: false });
    });

    it('reports a recent auto-switch from autoswitch_state.json', async () => {
      const old = { ...SEQUENCE, lastUpdated: new Date(Date.now() - 300_000).toISOString() };
      await writeSwapFiles(XDG_SWAP_DIR, { sequence: old });
      await writeFile(
        path.join(XDG_SWAP_DIR, 'autoswitch_state.json'),
        JSON.stringify({ schemaVersion: 1, lastSwitchAt: (Date.now() - 10_000) / 1000 })
      );
      const { getRecentSwitchInfo } = await import('../utils/cswap.js');
      expect(await getRecentSwitchInfo(60)).toEqual({ switched: true, viaAuto: true });
    });

    it('reports no switch when both signals are old', async () => {
      const old = { ...SEQUENCE, lastUpdated: new Date(Date.now() - 300_000).toISOString() };
      await writeSwapFiles(XDG_SWAP_DIR, { sequence: old });
      await writeFile(
        path.join(XDG_SWAP_DIR, 'autoswitch_state.json'),
        JSON.stringify({ schemaVersion: 1, lastSwitchAt: (Date.now() - 300_000) / 1000 })
      );
      const { getRecentSwitchInfo } = await import('../utils/cswap.js');
      expect(await getRecentSwitchInfo(60)).toEqual({ switched: false, viaAuto: false });
    });

    it('reports no switch when cswap is not installed', async () => {
      const { getRecentSwitchInfo } = await import('../utils/cswap.js');
      expect(await getRecentSwitchInfo(60)).toEqual({ switched: false, viaAuto: false });
    });
  });

  describe('wasRecentSwitch', () => {
    it('is true when the sequence was updated within the window', async () => {
      const recent = { ...SEQUENCE, lastUpdated: new Date(Date.now() - 10_000).toISOString() };
      await writeSwapFiles(XDG_SWAP_DIR, { sequence: recent });
      const { wasRecentSwitch } = await import('../utils/cswap.js');
      expect(await wasRecentSwitch(60)).toBe(true);
    });

    it('is false when the last switch is older than the window', async () => {
      const old = { ...SEQUENCE, lastUpdated: new Date(Date.now() - 300_000).toISOString() };
      await writeSwapFiles(XDG_SWAP_DIR, { sequence: old });
      const { wasRecentSwitch } = await import('../utils/cswap.js');
      expect(await wasRecentSwitch(60)).toBe(false);
    });

    it('is false when cswap is not installed', async () => {
      const { wasRecentSwitch } = await import('../utils/cswap.js');
      expect(await wasRecentSwitch(60)).toBe(false);
    });
  });
});

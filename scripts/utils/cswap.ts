/**
 * claude-swap (cswap) state reader
 *
 * Reads the on-disk state of https://github.com/realiti4/claude-swap so the
 * statusline can name the active account and survive account switches.
 * cswap swaps `.credentials.json` atomically; its own state lives in a data
 * dir that is never swapped, so these reads are safe at any moment:
 * - `sequence.json` — slot order, aliases, and the active account number
 * - `cache/usage.json` (schemaVersion 2) — last-known-good usage per account
 *
 * Everything here degrades to null when cswap is absent or a file is
 * unreadable; callers treat null as "no cswap" and change nothing.
 *
 * @tested scripts/__tests__/cswap.test.ts
 */
import { readFile } from 'fs/promises';
import { existsSync } from 'fs';
import { join } from 'path';
import { homedir } from 'os';
import type { UsageLimits } from '../types.js';
import { getClaudeJsonPath } from './config-dir.js';
import { debugLog } from './debug.js';

/** The active (or requested) cswap account's identity. */
export interface CswapAccount {
  /** cswap slot number, or null when cswap doesn't manage the live account */
  slot: number | null;
  email: string;
  alias: string | null;
  organizationName: string | null;
}

interface SequenceAccount {
  email?: string;
  alias?: string;
  organizationName?: string;
}

interface SequenceFile {
  activeAccountNumber?: number;
  lastUpdated?: string;
  accounts?: Record<string, SequenceAccount>;
}

/**
 * Locate cswap's data dir, mirroring claude_swap/paths.py: XDG data home on
 * Linux/WSL, legacy `~/.claude-swap-backup` on macOS/Windows. A dir counts
 * only if it holds a `sequence.json` — an empty dir means cswap never ran.
 */
export async function getCswapDataDir(): Promise<string | null> {
  const xdgBase = process.env.XDG_DATA_HOME || join(homedir(), '.local', 'share');
  const candidates = [join(xdgBase, 'claude-swap'), join(homedir(), '.claude-swap-backup')];
  for (const dir of candidates) {
    if (existsSync(join(dir, 'sequence.json'))) return dir;
  }
  return null;
}

async function readJson<T>(path: string): Promise<T | null> {
  try {
    return JSON.parse(await readFile(path, 'utf-8')) as T;
  } catch (err) {
    debugLog('cswap', `failed to read ${path}`, err);
    return null;
  }
}

async function readSequence(dir: string): Promise<SequenceFile | null> {
  return readJson<SequenceFile>(join(dir, 'sequence.json'));
}

/**
 * Read the live account's email from `.claude.json` (`oauthAccount`).
 * This is the source of truth for "who is signed in right now" — cswap's
 * `activeAccountNumber` can lag a login made outside cswap.
 */
async function getLiveAccountEmail(): Promise<string | null> {
  const claudeJson = await readJson<{ oauthAccount?: { emailAddress?: string } }>(
    getClaudeJsonPath()
  );
  const email = claudeJson?.oauthAccount?.emailAddress;
  return typeof email === 'string' && email.length > 0 ? email : null;
}

function toAccount(slot: number, entry: SequenceAccount): CswapAccount {
  return {
    slot,
    email: entry.email ?? '',
    alias: entry.alias || null,
    organizationName: entry.organizationName || null,
  };
}

/**
 * Resolve the active account: the live oauthAccount email matched against
 * cswap's slots. Falls back to cswap's activeAccountNumber when the live
 * email is unavailable; returns an unslotted entry when cswap doesn't know
 * the live email at all. Null when cswap isn't installed.
 */
export async function getActiveCswapAccount(): Promise<CswapAccount | null> {
  const dir = await getCswapDataDir();
  if (!dir) return null;
  const sequence = await readSequence(dir);
  if (!sequence?.accounts) return null;

  const liveEmail = await getLiveAccountEmail();
  if (liveEmail) {
    for (const [slot, entry] of Object.entries(sequence.accounts)) {
      if (entry.email === liveEmail) return toAccount(Number(slot), entry);
    }
    return { slot: null, email: liveEmail, alias: null, organizationName: null };
  }

  const active = sequence.activeAccountNumber;
  const entry = active !== undefined ? sequence.accounts[String(active)] : undefined;
  if (active === undefined || !entry) return null;
  return toAccount(active, entry);
}

interface UsageStoreWindow {
  pct?: number;
}

interface UsageStoreAccount {
  email?: string;
  lastGood?: {
    five_hour?: UsageStoreWindow | null;
    seven_day?: UsageStoreWindow | null;
    scoped?: Array<{ name?: string; pct?: number }> | null;
  } | null;
  fetchedAt?: number | null;
}

const USAGE_SCHEMA_VERSION = 2;

function toWindow(w: UsageStoreWindow | null | undefined): UsageLimits['five_hour'] {
  if (!w || typeof w.pct !== 'number') return null;
  return { utilization: w.pct, resets_at: null };
}

/**
 * cswap's last-known-good usage for one account, mapped to UsageLimits.
 * Used as a fallback right after a switch, when the freshly swapped-in
 * token can't be used yet (expired, mid-refresh) and no file cache exists
 * for its hash. `resets_at` is unknown to cswap's store — always null.
 */
export async function getCswapUsageFallback(
  email: string
): Promise<{ limits: UsageLimits; fetchedAtMs: number } | null> {
  const dir = await getCswapDataDir();
  if (!dir) return null;
  const store = await readJson<{
    schemaVersion?: number;
    accounts?: Record<string, UsageStoreAccount>;
  }>(join(dir, 'cache', 'usage.json'));
  if (store?.schemaVersion !== USAGE_SCHEMA_VERSION || !store.accounts) return null;

  const account = Object.values(store.accounts).find((a) => a.email === email);
  const lastGood = account?.lastGood;
  if (!lastGood || typeof account.fetchedAt !== 'number') return null;

  const scoped = Array.isArray(lastGood.scoped) ? lastGood.scoped : [];
  const scopedWindow = (name: string): UsageLimits['five_hour'] =>
    toWindow(scoped.find((s) => s.name === name));

  return {
    limits: {
      five_hour: toWindow(lastGood.five_hour),
      seven_day: toWindow(lastGood.seven_day),
      seven_day_sonnet: scopedWindow('Sonnet'),
      seven_day_fable: scopedWindow('Fable'),
    },
    fetchedAtMs: account.fetchedAt * 1000,
  };
}

/** Whether an account switch just happened, and whether `cswap auto` made it. */
export interface RecentSwitchInfo {
  switched: boolean;
  viaAuto: boolean;
}

const NO_SWITCH: RecentSwitchInfo = { switched: false, viaAuto: false };

/**
 * Detect an account switch within the last `windowSeconds`, during which
 * stdin-provided rate limits (still the old account's) must be distrusted.
 * Manual switches rewrite `sequence.json` (`lastUpdated`); `cswap auto`
 * additionally stamps `lastSwitchAt` (epoch seconds) in
 * `autoswitch_state.json` — a recent stamp there marks the switch as auto's.
 */
export async function getRecentSwitchInfo(windowSeconds: number): Promise<RecentSwitchInfo> {
  const dir = await getCswapDataDir();
  if (!dir) return NO_SWITCH;
  const windowMs = windowSeconds * 1000;

  const autoState = await readJson<{ lastSwitchAt?: number }>(
    join(dir, 'autoswitch_state.json')
  );
  if (
    typeof autoState?.lastSwitchAt === 'number' &&
    Date.now() - autoState.lastSwitchAt * 1000 < windowMs
  ) {
    return { switched: true, viaAuto: true };
  }

  const sequence = await readSequence(dir);
  const updatedAt = sequence?.lastUpdated ? Date.parse(sequence.lastUpdated) : NaN;
  if (!Number.isNaN(updatedAt) && Date.now() - updatedAt < windowMs) {
    return { switched: true, viaAuto: false };
  }
  return NO_SWITCH;
}

/** True when any account switch happened within the last `windowSeconds`. */
export async function wasRecentSwitch(windowSeconds: number): Promise<boolean> {
  return (await getRecentSwitchInfo(windowSeconds)).switched;
}

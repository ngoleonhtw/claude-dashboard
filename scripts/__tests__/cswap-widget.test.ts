/**
 * @handbook 8.1-test-structure
 * @covers scripts/widgets/cswap-account.ts
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { cswapAccountWidget } from '../widgets/cswap-account.js';
import * as cswap from '../utils/cswap.js';
import type { WidgetContext, StdinInput, Config } from '../types.js';
import { DEFAULT_CONFIG } from '../types.js';
import { getTranslations } from '../utils/i18n.js';

/** Strip ANSI color codes so assertions target content, not theme colors. */
// eslint-disable-next-line no-control-regex
const stripAnsi = (s: string): string => s.replace(/\x1b\[[0-9;]*m/g, '');

function createContext(): WidgetContext {
  const config: Config = { ...DEFAULT_CONFIG, language: 'en' };
  return {
    stdin: {} as StdinInput,
    config,
    translations: getTranslations(config),
  };
}

describe('cswapAccountWidget', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it('has correct id and name', () => {
    expect(cswapAccountWidget.id).toBe('cswapAccount');
    expect(cswapAccountWidget.name).toBe('Claude Swap Account');
  });

  it('returns null when cswap is not installed', async () => {
    vi.spyOn(cswap, 'getActiveCswapAccount').mockResolvedValue(null);
    expect(await cswapAccountWidget.getData(createContext())).toBeNull();
  });

  it('labels the account by alias when one is set', async () => {
    vi.spyOn(cswap, 'getActiveCswapAccount').mockResolvedValue({
      slot: 1,
      email: 'work@example.com',
      alias: 'work',
      organizationName: 'Work Org',
    });
    vi.spyOn(cswap, 'getRecentSwitchInfo').mockResolvedValue({ switched: false, viaAuto: false });

    const data = await cswapAccountWidget.getData(createContext());
    expect(data).toEqual({ label: 'work', slot: 1, switched: false, viaAuto: false });
  });

  it('falls back to the email localpart when there is no alias', async () => {
    vi.spyOn(cswap, 'getActiveCswapAccount').mockResolvedValue({
      slot: 2,
      email: 'personal@example.com',
      alias: null,
      organizationName: null,
    });
    vi.spyOn(cswap, 'getRecentSwitchInfo').mockResolvedValue({ switched: false, viaAuto: false });

    const data = await cswapAccountWidget.getData(createContext());
    expect(data?.label).toBe('personal');
  });

  it('renders slot and label', () => {
    const out = stripAnsi(
      cswapAccountWidget.render(
        { label: 'work', slot: 1, switched: false, viaAuto: false },
        createContext()
      )
    );
    expect(out).toBe('⇄ 1:work');
  });

  it('renders without a slot when cswap does not manage the account', () => {
    const out = stripAnsi(
      cswapAccountWidget.render(
        { label: 'stranger', slot: null, switched: false, viaAuto: false },
        createContext()
      )
    );
    expect(out).toBe('⇄ stranger');
  });

  it('marks a recent manual switch', () => {
    const out = stripAnsi(
      cswapAccountWidget.render(
        { label: 'work', slot: 1, switched: true, viaAuto: false },
        createContext()
      )
    );
    expect(out).toBe('⇄! 1:work');
  });

  it('marks a recent auto-switch', () => {
    const out = stripAnsi(
      cswapAccountWidget.render(
        { label: 'work', slot: 1, switched: true, viaAuto: true },
        createContext()
      )
    );
    expect(out).toBe('⇄!a 1:work');
  });
});

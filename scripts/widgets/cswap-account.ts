/**
 * claude-swap account widget - shows which cswap-managed account is live
 *
 * Renders nothing when claude-swap (https://github.com/realiti4/claude-swap)
 * is not installed. A switch within the last SWITCH_FLASH_SECONDS is flagged
 * (`⇄!`, `⇄!a` when `cswap auto` made it) and highlighted, so a swap is
 * visible in the statusline the moment it happens.
 *
 * @tested scripts/__tests__/cswap-widget.test.ts
 */

import type { Widget } from './base.js';
import type { WidgetContext, CswapAccountData } from '../types.js';
import { colorize, getTheme } from '../utils/colors.js';
import { getActiveCswapAccount, getRecentSwitchInfo } from '../utils/cswap.js';

/** How long after a switch the highlight marker stays visible. */
const SWITCH_FLASH_SECONDS = 60;

export const cswapAccountWidget: Widget<CswapAccountData> = {
  id: 'cswapAccount',
  name: 'Claude Swap Account',

  async getData(_ctx: WidgetContext): Promise<CswapAccountData | null> {
    const account = await getActiveCswapAccount();
    if (!account) return null;

    const { switched, viaAuto } = await getRecentSwitchInfo(SWITCH_FLASH_SECONDS);
    return {
      label: account.alias ?? account.email.split('@')[0],
      slot: account.slot,
      switched,
      viaAuto,
    };
  },

  render(data: CswapAccountData, _ctx: WidgetContext): string {
    const marker = data.switched ? (data.viaAuto ? '⇄!a' : '⇄!') : '⇄';
    const label = data.slot !== null ? `${data.slot}:${data.label}` : data.label;
    const theme = getTheme();
    return colorize(`${marker} ${label}`, data.switched ? theme.yellow : theme.secondary);
  },
};

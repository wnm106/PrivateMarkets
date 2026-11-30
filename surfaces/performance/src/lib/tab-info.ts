/**
 * The surface's tabs: their keys, labels and what each is for. Server-safe (no React), so the
 * page and read_surface describe the tabs from one place (docs/SURFACE_TABS.md).
 */

export type TabKey = 'funds' | 'positions' | 'deals' | 'investors' | 'adhoc';
export const TABS: TabKey[] = ['funds', 'positions', 'deals', 'investors', 'adhoc'];

export const FUNDS_TAB = {
  label: 'Funds',
  purpose: 'How each fund family and each of its vehicles has performed, gross from its positions and net to its investors, over the chosen period.',
};

export const POSITIONS_TAB = {
  label: 'Positions',
  purpose: 'How each measured position has performed over the chosen period: what was put in, what came back, what it is worth and its IRR and multiple.',
};

export const DEALS_TAB = {
  label: 'Deals',
  purpose: 'How each deal has performed across every fund that holds it, and in each fund, over the chosen period.',
};

export const INVESTORS_TAB = {
  label: 'Investors',
  purpose: 'How each investor has done in each fund and across all of them, net of fees and carry, from their capital account statements over the chosen period.',
};

export const ADHOC_TAB = {
  label: 'Ad hoc',
  purpose: 'Performance of any slice of the firm: the funds, deals and sectors you include or leave out, grouped as you choose and compared across the periods you pick.',
};

export const TAB_INFO: Record<TabKey, { label: string; purpose: string }> = {
  funds: FUNDS_TAB, positions: POSITIONS_TAB, deals: DEALS_TAB, investors: INVESTORS_TAB, adhoc: ADHOC_TAB,
};

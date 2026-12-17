/**
 * The surface's tabs: their keys, labels and what each is for. Server-safe (no React), so the
 * page and read_surface describe the tabs from one place (docs/SURFACE_TABS.md).
 */

export type TabKey = 'overview' | 'portfolio' | 'funds' | 'investors' | 'income' | 'explore';
export const TABS: TabKey[] = ['overview', 'portfolio', 'funds', 'investors', 'income', 'explore'];

/** Old tab keys in links, mapped to the tab that now shows what they showed. */
export const TAB_MOVED: Record<string, TabKey> = { positions: 'portfolio', deals: 'portfolio', adhoc: 'explore' };

export const TAB_INFO: Record<TabKey, { label: string; purpose: string }> = {
  overview: {
    label: 'Overview',
    purpose: 'How the firm, one fund family or one fund (picked in the tree) has done over the chosen period, gross and net; where its gain came from (by family for the firm, by deal for a family or fund); how concentrated it is; and what in the data could mislead a reader.',
  },
  portfolio: {
    label: 'Portfolio',
    purpose: 'How each deal in the funds picked in the tree (All funds, one fund family or one fund, the same pick as Overview) has done over the chosen period, three ways: by deal then each security (pooled across every vehicle that holds it), by vehicle then deal then security, and by sector then deal then security. Every security is measured on its own, not folded into its deal. With a deal chosen, how its tranches and the funds holding them consolidate.',
  },
  funds: {
    label: 'Funds',
    purpose: 'How each fund family and vehicle has done gross and net, which need attention before their figures can be trusted, and, with a vehicle chosen, which deals drove it.',
  },
  investors: {
    label: 'Investors',
    purpose: 'How each investor has done net in each fund, from their capital account statements, where the same fund reads differently by investor, and how fresh the statements are.',
  },
  income: {
    label: 'Income',
    purpose: 'What the books recognized as income and gain over the chosen period on each accounting basis (Cash, GAAP), by line (interest, PIK, OID and discount accretion, fees, realized, unrealized) for each deal, fund or sector, with the other basis total and the difference beside it, chiefly when a discount is recognized.',
  },
  explore: {
    label: 'Explore',
    purpose: 'Performance of any slice of the firm: the funds, deals and sectors you include or leave out, grouped as you choose, with the measures you pick compared across periods.',
  },
};

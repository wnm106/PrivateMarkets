import { SURFACE_SDK_VERSION, type SurfaceManifest } from '@tapestrai/surface-sdk';

/** Server-safe: no React, so the host can read it without loading the surface. */
export const manifest: SurfaceManifest = {
  code: 'bdc',
  title: 'BDC',
  description: 'One business development company as it reports to the street: net investment income before and after the adviser\'s fees, the dividend and its coverage, NAV per share, total return, portfolio exposure against limits, liquidity, RIC tax status and distributions, the capital structure with asset coverage, and every compliance test.',
  sdkVersion: SURFACE_SDK_VERSION,
  version: '1.2.0',
  // Opened from a BDC's fund page, which the fund surface rules hand to this surface.
  listed: false,
  domains: ['FUND', 'BDC_QUARTER', 'BDC_FINANCING', 'CREDIT_FACILITY'],
  guide: {
    summary: 'The landing page of a fund whose structure is Public BDC. It tells the BDC\'s story the way it reports to the street each quarter: what it earned (NII) before and after the adviser\'s fees, whether that covers the dividend, how NAV per share moved, whether it keeps its RIC tax status, and how it is financed.',
    tasks: [
      { title: 'Read the latest quarter', steps: ['Open a Public BDC from the fund list; its page opens here on the Quarter tab.', 'Read the flags at the top, most serious first.', 'Compare the earnings release figures with the quarters before, and follow NAV per share from the start of the quarter to the end.', 'Right-click any figure for its sources, or for how it is worked out.'] },
      { title: 'See what the adviser\'s fees cost', steps: ['Open NII & fees.', 'Follow income down to NII: the expenses, the base management fee, then the income incentive fee.', 'Check the fee checks: each fee the BDC charged against what the adviser\'s terms give, and where the quarter fell against the hurdle and catch-up.'] },
      { title: 'Check whether the dividend is earned', steps: ['Open Dividends.', 'Read coverage: NII per share over the base dividend. Under 100% the BDC paid more than it earned.', 'Read the spillover: income earned and not yet paid out, in quarters of the base dividend.'] },
      { title: 'See what shareholders earned', steps: ['Open Returns.', 'Read NAV total return (economic return) and market total return for the quarter, the last four quarters and every quarter shown.', 'Read each position\'s return against its cost further down.'] },
      { title: 'See where the portfolio is concentrated', steps: ['Open Exposure.', 'Choose Sector, Issuer or Strategy above the bars; the marker on each bar is its compliance limit.', 'Open a position by its name to change its mark or terms.'] },
      { title: 'Check liquidity for the next year', steps: ['Open Liquidity.', 'Compare sources (cash and undrawn facilities) with uses (unfunded commitments, borrowings due within a year and the next dividend); the coverage is sources over uses.', 'Read each credit facility\'s headroom.'] },
      { title: 'Check RIC status and the distribution requirement', steps: ['Open Tax & RIC.', 'Read the quarter-end tests. Each is a compliance rule scored against this fund\'s own target; Quarter says which filed quarter the result read.', 'Then read each tax year: paid out against 90% of taxable income, and the 4% excise tax test.'] },
      { title: 'Change a RIC or BDC test limit', steps: ['Open Tax & RIC and choose the test\'s name: it opens the compliance rule.', 'Change the fund\'s target there. The next run scores the test against it.'] },
      { title: 'See every compliance test on the BDC', steps: ['Open Compliance.', 'Read each rule the fund and its sleeves are scored for: the RIC and BDC tests, concentration limits and any other, with its warning, limit, result, status and capacity.', 'Right-click a result for how it is worked out, or open the rule from its name.'] },
      { title: 'Read the capital structure', steps: ['Open Capital structure.', 'Read leverage and asset coverage against the minimum, the room left, and what falls due within a year.', 'Each instrument links to its own record.'] },
      { title: 'See an earlier quarter', steps: ['Set the As Of date to that quarter end; the page reads the quarters filed by then.', 'Set the Knowledge date to read the quarters as they were known on a day.'] },
      { title: 'Open the fund page itself', steps: ['Choose Open fund page in the header.'] },
    ],
    terms: [
      { term: 'NII', meaning: 'Net investment income: interest, dividend and fee income less expenses and the adviser\'s fees. What a BDC earns to pay its dividend, before gains and losses.' },
      { term: 'Pre-incentive fee NII', meaning: 'NII before the income incentive fee and after the base fee. The hurdle is tested on it.' },
      { term: 'Hurdle and catch-up', meaning: 'The adviser earns no income incentive fee until pre-incentive fee NII passes the hurdle (a quarterly return on net assets); then all of the excess until it has its full share (the catch-up); then its rate on all of it.' },
      { term: 'NAV total return', meaning: 'The change in NAV per share plus dividends declared, over NAV per share at the start. Also called economic return. Market total return does the same with the share price.' },
      { term: 'Liquidity coverage', meaning: 'Cash and undrawn facilities over unfunded commitments, borrowings due within a year and the next dividend.' },
      { term: 'Coverage', meaning: 'NII per share over the dividend per share.' },
      { term: 'Spillover', meaning: 'Taxable income earned and not yet distributed, which a RIC may pay in the next tax year.' },
      { term: 'Asset coverage', meaning: 'Total assets less liabilities that are not senior securities, over senior securities. The 1940 Act requires 150% (or 200%) after any borrowing. SBA debentures are left out.' },
      { term: 'RIC', meaning: 'Regulated investment company: a fund that pays no corporate tax on what it distributes, if it distributes at least 90% of taxable income and passes the income and diversification tests.' },
    ],
  },
};

import { SURFACE_SDK_VERSION, type SurfaceManifest, type SurfaceGuide } from '@tapestrai/surface-sdk';

/**
 * Server-safe: no React, so the host can read these without loading the surface. One package
 * mounts four surfaces, one per asset class. Which one a security opens on is decided by the
 * SECURITY_SURFACE handoffs in the database (supabase/seed/security_handoff.sql), not here.
 */

const DOMAINS = ['SECURITY', 'POSITION', 'CASH_FLOW', 'ISSUER', 'FUND'] as const;

const SHARED_TASKS: SurfaceGuide['tasks'] = [
  { title: 'Open a security on its surface', steps: ['Open the security from Securities, a fund\'s positions or a search. Its address opens this surface when the security\'s asset class has one.', 'Record in the top bar, or Open record in the header, opens the security\'s record page with every source and conflict.'] },
  { title: 'Read a figure', steps: ['Right-click a value to see its sources, or a worked-out figure to see how it is worked out and the records behind it.', 'Each tab\'s explanation is in this guide under On this page.'] },
  { title: 'See every attribute', steps: ['Open the Terms tab.', 'Pick a section of the template in the list on the left, or type in Find an attribute to search them all.'] },
  { title: 'See which funds hold it', steps: ['Open Positions.', 'Each fund\'s position links to the position record; Accounting opens it on the fund\'s accounting book when it is booked.', 'Holdings over time shows each quarter end and the As Of date.'] },
  { title: 'See it at an earlier date', steps: ['Set the As Of date; every figure is read as it stood then.', 'Set the Knowledge date to read it as it was known on a day.'] },
];

export const loanManifest: SurfaceManifest = {
  code: 'security-loan',
  title: 'Loan',
  description: 'One loan: terms, every fund\'s position, yield, spread and rate sensitivity, the credit picture, returns and cash flows.',
  sdkVersion: SURFACE_SDK_VERSION,
  version: '1.0.0',
  listed: false,
  domains: DOMAINS,
  guide: {
    summary: 'The page a loan opens on. It answers what the loan is, who holds it, what it is worth, what it yields, how risky it is and what it has returned.',
    tasks: [
      ...SHARED_TASKS,
      { title: 'Check the loan\'s credit', steps: ['Open Risk.', 'Read Credit: lien, ratings, PIK, covenant-lite, defaulted or deferring, non-accrual positions and issuer leverage.', 'Issuer exposure lists everything else the funds hold of the same borrower.'] },
      { title: 'See what the loan has returned', steps: ['Open Performance.', 'Read IRR and MOIC across every fund, then each fund\'s, then the cash flows by quarter.'] },
    ],
    terms: [
      { term: 'Spread to maturity', meaning: 'For a floating-rate loan: the spread plus the discount to par spread evenly over the years left.' },
      { term: 'Worked out / On file', meaning: 'A risk measure on file is kept on the record and wins; one worked out is calculated from the coupon, price and maturity.' },
      { term: 'Non-accrual', meaning: 'A position whose interest is no longer accrued as income because payment is in doubt.' },
    ],
  },
};

export const bondManifest: SurfaceManifest = {
  code: 'security-bond',
  title: 'Bond',
  description: 'One bond: terms, every fund\'s position, yield to maturity, duration, convexity and DV01, ratings, returns and cash flows.',
  sdkVersion: SURFACE_SDK_VERSION,
  version: '1.0.0',
  listed: false,
  domains: DOMAINS,
  guide: {
    summary: 'The page a bond opens on. It answers what the bond is, who holds it, what it is worth and yields, how its value moves with rates, and what it has returned.',
    tasks: [
      ...SHARED_TASKS,
      { title: 'See how the bond moves with rates', steps: ['Open Risk.', 'Read Yield and Rate sensitivity: yield to maturity, modified duration, convexity and DV01, and the DV01 of every fund\'s holding.'] },
      { title: 'See what the bond has returned', steps: ['Open Performance.', 'Read IRR and MOIC across every fund, then each fund\'s, then the coupons and principal by quarter.'] },
    ],
    terms: [
      { term: 'Yield to maturity', meaning: 'The rate that discounts every coupon and the return of par to the price plus accrued interest.' },
      { term: 'Modified duration', meaning: 'The percent change in price for a one point move in yield.' },
      { term: 'DV01', meaning: 'The dollar change in value for a one basis point move in yield, per 100 of par.' },
    ],
  },
};

export const equityManifest: SurfaceManifest = {
  code: 'security-equity',
  title: 'Equity',
  description: 'One equity holding: terms, every fund\'s shares, price history, volatility and drawdown, ownership of the company, returns and dividends.',
  sdkVersion: SURFACE_SDK_VERSION,
  version: '1.0.0',
  listed: false,
  domains: DOMAINS,
  guide: {
    summary: 'The page an equity, warrant or preferred share opens on. It answers who holds it, what it is worth against cost, how much it moves and how much of the company the funds own.',
    tasks: [
      ...SHARED_TASKS,
      { title: 'See how risky the equity is', steps: ['Open Risk.', 'Read Price risk: volatility and the largest drawdown in the price history, and beta and multiples kept on the record.', 'Ownership shows shares held against the company\'s shares outstanding.'] },
      { title: 'See what the equity has returned', steps: ['Open Performance.', 'Read IRR and MOIC across every fund, then each fund\'s, then purchases and dividends by quarter.'] },
    ],
    terms: [
      { term: 'Return on cost', meaning: 'The price now over the cost per share, less one.' },
      { term: 'Max drawdown', meaning: 'The largest fall from a peak to a later low in the price history shown.' },
    ],
  },
};

export const fundManifest: SurfaceManifest = {
  code: 'security-fund',
  title: 'Fund interest',
  description: 'One interest in another fund (fund of funds): NAV statements and their roll-forward, look-through to the underlying holdings, commitment, calls and distributions, returns and terms.',
  sdkVersion: SURFACE_SDK_VERSION,
  version: '1.0.0',
  listed: false,
  domains: [...DOMAINS, 'FUND_INTEREST_STATEMENT', 'LOOK_THROUGH_HOLDING'],
  guide: {
    summary: 'The page an interest in another fund opens on. It answers what the interest is worth today, whether the fund\'s statements add up, what the fund owns underneath, how much is still to be called and what it has returned.',
    tasks: [
      ...SHARED_TASKS,
      { title: 'Check the fund\'s statements', steps: ['Open NAV statements.', 'Read the latest statement\'s roll-forward from beginning to ending NAV, and Not explained: anything but zero means the statement does not add up.', 'Each statement is a row in Statements; open one to see its record.'] },
      { title: 'See what the fund owns underneath', steps: ['Open Look-through.', 'Choose Sector, Geography or Asset type above the bars.', 'Underlying holdings lists each holding with our share of it.'] },
      { title: 'See what is still to be called', steps: ['Open Commitment & flows.', 'Read commitment, called and unfunded, then NAV to today: the latest NAV plus calls and less distributions since.'] },
    ],
    terms: [
      { term: 'NAV carried to today', meaning: 'The latest statement\'s ending NAV plus capital called and less distributions received after it.' },
      { term: 'DPI / RVPI / TVPI', meaning: 'Distributions, remaining value, and both together, each over capital called.' },
      { term: 'Look-through', meaning: 'The fund\'s own holdings, from its statement, scaled to our share of the fund.' },
    ],
  },
};

export const SECURITY_MANIFESTS = [loanManifest, bondManifest, equityManifest, fundManifest] as const;

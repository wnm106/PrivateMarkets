import { SURFACE_SDK_VERSION, type SurfaceManifest, type SurfaceGuide } from '@tapestrai/surface-sdk';

/**
 * Server-safe: no React, so the host can read these without loading the surface. One package
 * mounts six surfaces, one per asset class. Which one a security opens on is decided by the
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
  description: 'One loan: terms, every fund\'s position, yield, spread and rate sensitivity, the credit picture, a DCF valuation, returns and cash flows.',
  sdkVersion: SURFACE_SDK_VERSION,
  version: '1.3.0',
  listed: false,
  domains: DOMAINS,
  guide: {
    summary: 'The page a loan opens on. It answers what the loan is, who holds it, what it is worth, what it yields, how risky it is and what it has returned.',
    tasks: [
      ...SHARED_TASKS,
      { title: 'Check the loan\'s credit', steps: ['Open Risk.', 'Read Credit: lien, ratings, PIK, covenant-lite, defaulted or deferring, non-accrual positions and issuer leverage.', 'Issuer exposure lists everything else the funds hold of the same borrower.'] },
      { title: 'Value the loan on a DCF', steps: ['Open Valuation.', 'Pick Discount spread from: Calibrated to purchase (the default: the spread that prices it at what the funds paid on the trade date), Loan\'s own spread, Implied by the mark, or Entered.', 'A loan is taken as repaid at par after Expected life (yrs), 3.5 years from the As Of date by default, or at maturity if that comes first: loans are refinanced well before maturity. Enter 0 to run to maturity, another number of years, or a date in Repaid early on, which wins. Taken as repaid shows the date used.', 'Change Market move, Base rate, Default rate a year or Recovery if you want, then Run valuation (or press Enter). Reset inputs goes back to the defaults.', 'Read DCF value against Mark and Holdings at DCF against fair value; Value as the spread moves shows the value 50 and 100 bp either side.', 'To keep the run as a mark, press Save as mark, read what it will write, then Confirm save. It writes the DCF value as the Valuation Model source on the security (Price) and on each fund\'s position (price and fair value), dated As Of. No other source\'s value is changed, and the source preference decides which shows as the mark: right-click Mark, open Data Source Sequence and pin Valuation Model to have it win on that record.', 'The inputs stay in the page address, so a link opens the same run.'] },
      { title: 'See what the loan has returned', steps: ['Open Performance.', 'Read IRR and MOIC across every fund, then each fund\'s, then the cash flows by quarter.'] },
    ],
    terms: [
      { term: 'Spread to maturity', meaning: 'For a floating-rate loan: the spread plus the discount to par spread evenly over the years left.' },
      { term: 'Worked out / On file', meaning: 'A risk measure on file is kept on the record and wins; one worked out is calculated from the coupon, price and maturity.' },
      { term: 'DCF value', meaning: 'The present value of the projected cash flows per 100 of par, after expected defaults, discounted at the base rate plus the discount spread. Clean: no accrued interest.' },
      { term: 'Calibrated to purchase', meaning: 'The discount spread at which the cash flows from the trade date are worth what the funds paid (cost over par). Valuing today at that spread, plus any market move, is calibration.' },
      { term: 'Spread duration', meaning: 'The percent change in the DCF value for a 100 bp move in the discount spread.' },
      { term: 'Non-accrual', meaning: 'A position whose interest is no longer accrued as income because payment is in doubt.' },
    ],
  },
};

export const bondManifest: SurfaceManifest = {
  code: 'security-bond',
  title: 'Bond',
  description: 'One bond: terms, every fund\'s position, yield to maturity, duration, convexity and DV01, ratings, a DCF valuation, returns and cash flows.',
  sdkVersion: SURFACE_SDK_VERSION,
  version: '1.3.0',
  listed: false,
  domains: DOMAINS,
  guide: {
    summary: 'The page a bond opens on. It answers what the bond is, who holds it, what it is worth and yields, how its value moves with rates, and what it has returned.',
    tasks: [
      ...SHARED_TASKS,
      { title: 'See how the bond moves with rates', steps: ['Open Risk.', 'Read Yield and Rate sensitivity: yield to maturity, modified duration, convexity and DV01, and the DV01 of every fund\'s holding.'] },
      { title: 'Value the bond on a DCF', steps: ['Open Valuation.', 'Pick Discount spread from: Calibrated to purchase (the default: the spread that prices it at what the funds paid on the trade date), Loan\'s own spread (the coupon less the base, for a fixed bond), Implied by the mark, or Entered.', 'A bond runs to maturity. To value it to an earlier date, enter Expected life (yrs) from the As Of date, or a date in Repaid early on, which wins. Taken as repaid shows the date used.', 'Change Market move, Base rate, Default rate a year or Recovery if you want, then Run valuation (or press Enter). Reset inputs goes back to the defaults.', 'Read DCF value against Mark and Holdings at DCF against fair value; Value as the spread moves shows the value 50 and 100 bp either side.', 'To keep the run as a mark, press Save as mark, read what it will write, then Confirm save. It writes the DCF value as the Valuation Model source on the security (Price) and on each fund\'s position (price and fair value), dated As Of. No other source\'s value is changed, and the source preference decides which shows as the mark: right-click Mark, open Data Source Sequence and pin Valuation Model to have it win on that record.', 'The inputs stay in the page address, so a link opens the same run.'] },
      { title: 'See what the bond has returned', steps: ['Open Performance.', 'Read IRR and MOIC across every fund, then each fund\'s, then the coupons and principal by quarter.'] },
    ],
    terms: [
      { term: 'Yield to maturity', meaning: 'The rate that discounts every coupon and the return of par to the price plus accrued interest.' },
      { term: 'Modified duration', meaning: 'The percent change in price for a one point move in yield.' },
      { term: 'DCF value', meaning: 'The present value of the projected cash flows per 100 of par, after expected defaults, discounted at the base rate plus the discount spread. Clean: no accrued interest.' },
      { term: 'Calibrated to purchase', meaning: 'The discount spread at which the cash flows from the trade date are worth what the funds paid (cost over par). Valuing today at that spread, plus any market move, is calibration.' },
      { term: 'Spread duration', meaning: 'The percent change in the DCF value for a 100 bp move in the discount spread.' },
      { term: 'DV01', meaning: 'The dollar change in value for a one basis point move in yield, per 100 of par.' },
    ],
  },
};

export const equityManifest: SurfaceManifest = {
  code: 'security-equity',
  title: 'Equity',
  description: 'One equity holding: terms, every fund\'s shares, price history, volatility and drawdown, ownership of the company, returns and dividends.',
  sdkVersion: SURFACE_SDK_VERSION,
  version: '1.3.0',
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
  description: 'One interest in another fund (fund of funds): NAV statements and their roll-forward, look-through to the underlying holdings, commitment, calls and distributions, a Takahashi-Alexander valuation, returns and terms.',
  sdkVersion: SURFACE_SDK_VERSION,
  version: '1.3.0',
  listed: false,
  domains: [...DOMAINS, 'FUND_INTEREST_STATEMENT', 'LOOK_THROUGH_HOLDING'],
  guide: {
    summary: 'The page an interest in another fund opens on. It answers what the interest is worth today, whether the fund\'s statements add up, what the fund owns underneath, how much is still to be called and what it has returned.',
    tasks: [
      ...SHARED_TASKS,
      { title: 'Check the fund\'s statements', steps: ['Open NAV statements.', 'Read the latest statement\'s roll-forward from beginning to ending NAV, and Not explained: anything but zero means the statement does not add up.', 'Each statement is a row in Statements; open one to see its record.'] },
      { title: 'See what the fund owns underneath', steps: ['Open Look-through.', 'Choose Sector, Geography or Asset type above the bars.', 'Underlying holdings lists each holding with our share of it.'] },
      { title: 'Value the interest (Takahashi-Alexander)', steps: ['Open Valuation.', 'Check Fund life, Vintage, Contribution rates, Bow, Growth, Yield and Discount rate; change any, then Run valuation (or press Enter). Reset inputs goes back to the defaults.', 'Read Value of our interest against NAV carried to today; Against NAV is the premium or discount.', 'Cash flows by year shows each projected call, distribution and NAV; Value as growth and discount move shows the value two points either side.', 'To keep the run as a mark, press Save as mark, read what it will write, then Confirm save. It writes the value as the Valuation Model source on the fair value of each fund\'s position (shared by the fair value on file when more than one fund holds it), dated As Of. No other source\'s value is changed, and the source preference decides which shows as fair value: pin Valuation Model on a position to have it win there.'] },
      { title: 'See what is still to be called', steps: ['Open Commitment & flows.', 'Read commitment, called and unfunded, then NAV to today: the latest NAV plus calls and less distributions since.'] },
    ],
    terms: [
      { term: 'Takahashi-Alexander', meaning: 'The Yale model of a fund\'s cash flows: each year calls a share of the unfunded commitment, grows NAV, and distributes (age / life) ^ bow of it.' },
      { term: 'Bow', meaning: 'How late a fund distributes: the higher, the longer NAV is held before it is paid out.' },
      { term: 'Against NAV', meaning: 'The model\'s value over NAV carried to today, less one: below zero is a discount to NAV.' },
      { term: 'NAV carried to today', meaning: 'The latest statement\'s ending NAV plus capital called and less distributions received after it.' },
      { term: 'DPI / RVPI / TVPI', meaning: 'Distributions, remaining value, and both together, each over capital called.' },
      { term: 'Look-through', meaning: 'The fund\'s own holdings, from its statement, scaled to our share of the fund.' },
    ],
  },
};

export const absManifest: SurfaceManifest = {
  code: 'security-abs',
  title: 'Asset-backed',
  description: 'One class of notes or equity in an asset-backed vehicle (RMBS, CMBS, CRE CLO, whole-loan SPV): its mortgage collateral projected month by month, the capital stack and the waterfall each payment date steps down, the next payment and every payment to maturity for the class and each fund\'s position, returns and terms.',
  sdkVersion: SURFACE_SDK_VERSION,
  version: '1.0.0',
  listed: false,
  domains: [...DOMAINS, 'ABS_COLLATERAL_POOL'],
  guide: {
    summary: 'The page a note or equity class of a securitization or SPV opens on. It answers what the collateral is projected to pay, how that steps down the notes, what this class and each fund\'s position are projected to receive next and to maturity, and what it has returned so far.',
    tasks: [
      ...SHARED_TASKS,
      { title: 'See the next payment to us', steps: ['Open Overview, or Cashflows for every payment.', 'Next payment to us shows the date, interest and principal for every fund\'s par together; By fund splits it by position.', 'Our share is par held over the class\'s current balance: each projected payment to the class is shared the same way.'] },
      { title: 'See what the collateral holds and will pay', steps: ['Open Collateral.', 'Pool lines lists each group of residential or commercial mortgages with its balance, rate, term, interest-only and lockout months, LTV, FICO or DSCR and delinquency, and the CPR, CDR, Severity and Recovery lag it runs at, with where each comes from.', 'Projected collections shows interest, scheduled, prepaid and recovered principal, defaults and losses by year; open a year for its months.'] },
      { title: 'See how cash steps down the notes', steps: ['Open Structure.', 'Capital stack shows each class from the most senior note to the equity with its rate, balance, credit enhancement, next payment, average life and yield at the mark; this class is highlighted.', 'Payment rules lists the order of payments, fees, sequential or pro rata, the OC trigger and the clean-up call.', 'Waterfall by payment date shows what each class gets on each date, the OC ratio and whether the test passes.'] },
      { title: 'Run the collateral at other assumptions', steps: ['On Overview, Collateral, Structure or Cashflows, type CPR (%), CDR (%), Severity (%), Recovery lag (months) or SOFR move (bp) and pick Clean-up call Exercised or Not exercised.', 'Press Run projection (or Enter). Every tab reruns at those inputs; Reset inputs goes back to each line\'s own assumptions.', 'The inputs stay in the page address, so a link opens the same run. Nothing is saved.'] },
      { title: 'See what the class has returned', steps: ['Open Performance.', 'Read IRR and MOIC from the purchase and every payment received, then each fund\'s, then the payments by quarter.'] },
    ],
    terms: [
      { term: 'CPR', meaning: 'Conditional prepayment rate: the share of the performing balance prepaid in a year, applied monthly.' },
      { term: 'CDR', meaning: 'Conditional default rate: the share of the performing balance that defaults in a year, applied monthly.' },
      { term: 'Severity', meaning: 'The share of a defaulted balance lost; the rest is recovered after the recovery lag.' },
      { term: 'Waterfall', meaning: 'The order in which each payment date\'s collections pay fees, each class\'s interest, then principal, from the most senior class down, with what is left going to the equity.' },
      { term: 'Credit enhancement', meaning: 'The collateral below a class (the pool less this class and every class senior to it), over the pool: losses up to it fall on junior classes first.' },
      { term: 'OC test', meaning: 'Overcollateralization: collateral over the notes. Below the trigger, interest that would go to the equity pays down the senior notes until it passes.' },
      { term: 'Factor', meaning: 'Balance now over original balance.' },
      { term: 'WAL', meaning: 'Weighted average life: the average time to each projected principal payment, weighted by its size, from the As Of date.' },
      { term: 'Clean-up call', meaning: 'The right to buy the collateral back once the pool falls below a share of its original balance; all classes are then paid off.' },
    ],
  },
};

export const peManifest: SurfaceManifest = {
  code: 'security-pe',
  title: 'Private equity',
  description: 'One class of a private equity portfolio company (preferred, common or incentive units): the company\'s full cap table from the senior debt down with every holder, each class valued through the waterfall, our funds\' and vehicles\' equity cash flows made and planned (infusions, bridge draws and takeouts, recaps, partial and full realizations), the exit and its sensitivity, returns and terms.',
  sdkVersion: SURFACE_SDK_VERSION,
  version: '1.0.0',
  listed: false,
  domains: [...DOMAINS, 'CAP_TABLE_HOLDING', 'PE_PLAN_LINE', 'DEAL'],
  guide: {
    summary: 'The page a class of a private equity portfolio company opens on. It answers who owns the company and on what terms, what each class and each of our funds\' holdings is worth through the waterfall, what our funds have put in and taken out, what the plan expects them to put in and get back, and what the exit pays at other multiples.',
    tasks: [
      ...SHARED_TASKS,
      { title: 'See the whole cap table', steps: ['Open Cap table.', 'Capitalization shows where each class attaches in the enterprise value, then each class from the term loan down to the incentive units with its terms, units or balance, fully diluted share, claim and value now; open a class for every holder, ours and everyone else\'s.', 'Ownership by holder adds up our funds, the co-invest and employee vehicles, the co-sponsor, management and the lenders.', 'Waterfall at the mark shows what each class is paid at the enterprise value on file.'] },
      { title: 'See the equity cash flows by fund', steps: ['Open Equity cashflows.', 'Our equity flows shows what every fund and vehicle together has put in and taken out, what the plan calls and pays back, and the next flow; the chart shows each year.', 'By fund and vehicle lists each fund; open one for each of its flows, made and planned.', 'The plan lists each planned line (follow-on, bridge takeout, recap, partial sale, exit) with what it moves and what it pays or calls from our funds.'] },
      { title: 'Change the exit', steps: ['Open Exit.', 'Type Exit multiple (x), Exit EBITDA, Exit date or Partial sale (%) and press Run the plan (or Enter). Every tab reruns at those inputs; Reset inputs goes back to the plan on file.', 'At the exit shows what our funds and everyone else get; Waterfall at the exit shows it class by class; Exit multiple sensitivity shows the plan run again at multiples around it.', 'The inputs stay in the page address, so a link opens the same run. Nothing is saved.'] },
      { title: 'Plan an infusion, a bridge or a realization', steps: ['Add a PE plan line record (its kind, date, amount, and for a realization its EBITDA and multiple) linked to the company, and to the class it funds or repays.', 'Reload the page: the plan is stepped in date order from the As Of date.'] },
      { title: 'See a deal before it closes', steps: ['Open the deal from the pipeline: its Cap table and Equity cashflows tabs show the same story.', 'Until the deal closes our proposed positions are shown pro forma, as if they closed on the target close date.'] },
    ],
    terms: [
      { term: 'Fully diluted', meaning: 'Common and incentive units as they are, preferred as converted (units x conversion ratio). Debt counts none.' },
      { term: 'Preference', meaning: 'What a preferred class takes before common: paid in x the liquidation multiple, plus dividends accrued at its rate. A non-participating class takes the preference or converts, whichever pays more.' },
      { term: 'Waterfall', meaning: 'Enterprise value plus cash paid down the cap table: debt by rank, then each preferred its preference, then common, converted preferred and vested incentive units over their strike at one value per common unit.' },
      { term: 'Value through the waterfall', meaning: 'What a holding is paid in the waterfall at the enterprise value on file. Fair value on file is the mark kept on each position and may differ.' },
      { term: 'Attachment', meaning: 'Where a class starts and stops taking value, as a share of the enterprise value: the claims of the classes above it, to that plus its own.' },
      { term: 'Pro forma', meaning: 'A deal not yet closed: our proposed positions are shown as if they closed on the target close date, each paid in then.' },
      { term: 'Residual', meaning: 'What is left after the last plan line when the plan has no exit, valued at the mark: a value, not cash.' },
    ],
  },
};

export const SECURITY_MANIFESTS = [loanManifest, bondManifest, equityManifest, fundManifest, absManifest, peManifest] as const;

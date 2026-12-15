import { SURFACE_SDK_VERSION, type SurfaceManifest } from '@tapestrai/surface-sdk';

/** Server-safe: no React, so the host can read it without loading the surface. */
export const manifest: SurfaceManifest = {
  code: 'performance',
  title: 'Performance',
  description: 'Firm-wide performance: an overview with data confidence, the portfolio by deal, fund or sector down to each security, funds gross and net, investors net, income by accounting basis (Cash and GAAP), and an explorer across any funds, deals, sectors and periods.',
  sdkVersion: SURFACE_SDK_VERSION,
  version: '2.2.0',
  domains: ['FUND', 'POSITION', 'CASH_FLOW', 'DEAL', 'DEAL_TRANCHE', 'SECURITY', 'ISSUER', 'INVESTOR', 'CAPITAL_ACCOUNT'],
  guide: {
    summary: 'Firm-wide performance in six tabs at the top: Overview, Portfolio, Funds, Investors, Income and Explore. The period control (Inception, LTM, YTD, QTD) applies to the first five. Overview is measured over what you pick in its Measure over tree: All funds (a firm aggregate, shown as ranges across families), one fund family or one fund.',
    tasks: [
      { title: 'Look at one fund family or one fund', steps: ['Open Overview. The Measure over tree on the left lists All funds, each fund family and, under a family, its vehicles. Type in Find a fund to narrow it.', 'Select a family or a vehicle. The tiles, Gross to net, Where the gain came from, the periods table and Concentration then show that family or fund alone; each deal\'s share is of its own gain.', 'Select All funds to go back to the firm. There the tiles give the range across families, not one blended return, and Where the gain came from lists each family\'s share of firm gain with its largest deal.'] },
      { title: 'Check what could mislead the figures', steps: ['Open Overview. The Data confidence box lists what affects the page, such as a family held out of pooled net or LP statements that stop before the As Of date.', 'Select the tab named after an issue to see it in full.'] },
      { title: 'Compare periods', steps: ['Pick Inception, LTM, YTD or QTD at the top right.', 'For every period side by side, open Overview and read Fund families across periods, or open Explore.'] },
      { title: 'See how a deal consolidates across funds', steps: ['Open Portfolio and select a deal name.', 'Pick Tranche → fund, Fund → tranche or Matrix. The Check column says whether each fund matches its tranche.'] },
      { title: 'Group the portfolio', steps: ['Open Portfolio and pick Deal, Fund or Sector under Group by.', 'Deal lists each deal; its caret opens the deal\'s securities, each pooled across every vehicle that holds it. Fund lists each vehicle; its caret opens its deals, and a deal\'s caret opens the securities that vehicle holds. Sector lists each industry, then its deals, then their securities.', 'Every security row has its own Paid in, Distributed, Value, Gain, Gross IRR, MOIC, DPI and % of firm. Type in Find to narrow the rows by any name.'] },
      { title: 'Find the funds that need attention', steps: ['Open Funds. Needs attention counts vehicles by flag; select a flag, or Needs attention, to show only those rows.', 'Select a family or vehicle name to see its deals and tranches, and what this tells the PM.'] },
      { title: 'See an investor\'s funds', steps: ['Open Investors. Every investor is listed, collapsed to one line.', 'Select the caret beside an investor to show its funds, or Expand all to open every investor; Collapse all closes them.'] },
      { title: 'Leave a held-out family out of investor figures', steps: ['Open Investors and pick Excluding <family>.'] },
      { title: 'See income on Cash and GAAP', steps: ['Open Income. Each row shows Interest, PIK, Accretion, Fees, Realized and Unrealized on the chosen basis, its total, the other basis\'s total and the Difference; the last row adds them all up.', 'Pick Cash or GAAP under Basis to choose the basis the rows are shown on; the other basis is the comparison column.', 'Pick Deal, Fund or Sector under Group by to choose what each row is.', 'Select a row\'s caret to see the positions in it. Right-click any amount to see the positions behind it, and the Difference to see why the bases differ: GAAP accretes a discount into income over the life, Cash realizes it when principal is repaid.', 'Only funds Accounting keeps books for have figures here; the count beside the heading says how many.'] },
      { title: 'Build a view', steps: ['Open Explore. Choose Funds, Deals and Sectors, the Rows, the Periods (add a + Custom range) and the Measures. Figures update as you change the view.', 'Funds, Deals and Sectors each open on a tree with every item ticked: fund families with their vehicles, deals under their industry. Untick what to leave out, or tick a family or industry to take everything under it. Type in Search to narrow the tree; Select all and Unselect all act on what the tree shows, so search then Unselect all leaves out every match. The chips under the control list what is chosen or left out; × undoes one.', 'Select Exclude from total to leave out a held-out family; Reset clears the view; Export downloads the table as CSV.'] },
      { title: 'Check an IRR in Excel', steps: ['Right-click any Gross IRR or Net IRR. The panel lists every cash flow it is solved from, in date order, with opening and closing values.', 'Select Copy for Excel and paste into cell A1.', 'Enter the =XIRR formula the panel shows.'] },
      { title: 'See a MOIC deal by deal', steps: ['Right-click any Gross MOIC, DPI or RVPI, or a TVPI. The panel sets In, Distributed and Value side by side (Contributed, Distributed and NAV for net), each deal with its securities under it (each vehicle with its investors for net), and a Total row that ties to the figure.', 'Right-click any amount in the table for its sources or how it is worked out.', 'Select Copy table for Excel for the table with unrounded amounts, or Copy for Excel under it for every dated cash flow, with the formula that redoes the MOIC.'] },
    ],
    terms: [
      { term: 'Gross / net', meaning: 'Gross is from position cash flows and market values to the As Of date. Net is from LP capital statements, to the last statement.' },
      { term: 'Gross → net', meaning: 'Net IRR less gross IRR over the same dates: where net stops at an earlier LP statement, gross is measured to that statement. Negative is the drag of fees, expenses and carry; positive (⚑) means net is above gross, which fees cannot explain.' },
      { term: 'MOIC / TVPI', meaning: 'Distributions plus value, over paid in.' },
      { term: 'Firm aggregate', meaning: 'Every fund pooled as one book. It sizes the money at work; no investor earned its IRR, so Overview shows the range across families instead.' },
      { term: 'Pooled', meaning: 'Cash flows of the selected items combined as if they were one investment.' },
      { term: 'Held out', meaning: 'A family whose net TVPI reads above 3x is left out of pooled net figures until its contributions are checked (⚠).' },
      { term: 'Start + in', meaning: 'Value at the start of a period plus money paid in during it.' },
      { term: 'Basis (Income tab)', meaning: 'The accounting basis the ledger is kept on. GAAP accrues interest, accretes discount (OID, origination fees, a price below par) into income at the effective yield and carries marks; Cash recognizes income when cash is received and realizes a discount as gain when principal is repaid. Returns on the other tabs do not depend on the basis.' },
      { term: 'OID and discount accretion', meaning: 'Discount taken into income on GAAP as a loan\'s amortized cost moves to face. Over the life it equals the gain Cash realizes on repayment.' },
      { term: 'Matches tranche', meaning: "A fund's IRR on a tranche within 5bps of the tranche's pooled IRR." },
    ],
  },
};

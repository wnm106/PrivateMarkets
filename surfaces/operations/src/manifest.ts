import { SURFACE_SDK_VERSION, type SurfaceManifest } from '@tapestrai/surface-sdk';

/** Server-safe: no React, so the host can read it without loading the surface. */
export const manifest: SurfaceManifest = {
  code: 'operations',
  title: 'Operations',
  description: 'Cash, positions, funding, the 13-week liquidity forecast, investor capital, financing, payments and cash reconciliation across every fund, with borrowing base oversight for each credit facility.',
  sdkVersion: SURFACE_SDK_VERSION,
  version: '1.0.0',
  domains: [
    'FUND', 'BANK_ACCOUNT', 'BANK_TRANSACTION', 'CREDIT_FACILITY', 'FACILITY_DRAW', 'BB_CERTIFICATE', 'FUND_AFFILIATION', 'FUND_TRANSFER', 'PAYMENT',
    'POSITION', 'SECURITY', 'ISSUER', 'DEAL', 'DEAL_FUNDING_PLAN', 'EXPECTED_DRAW', 'CAPITAL_ACTIVITY', 'CASH_FORECAST',
  ],
  guide: {
    summary: 'The operations hub: pick the whole firm, a fund, a credit facility or a bank account in the tree, then pick a view of it in the tabs. Due today, beside every tab, lists what must be done before the cut-offs.',
    tasks: [
      { title: 'See where the cash is', steps: ['Choose All funds or a fund in the tree.', 'Open Cash. Free cash is unrestricted available cash less the funds’ minimum buffers; a stale balance is marked.'] },
      { title: 'Check a funding is ready', steps: ['Open Funding.', 'Each row shows Ready or how many checks are left; right-click it for the checks: Approved, Cash covers, Line notice, Call notice and Payment instructed.'] },
      { title: 'Find a cash shortfall and cover it', steps: ['Open Liquidity forecast.', 'Select a week in the chart to see its flows. A red week is below the buffer.', 'Under To cover the shortfalls, choose Propose it, or choose New transfer and fill in Kind, From, To, Amount, Value date and Reason.', 'Choose Propose transfer. It saves only when an affiliation allows it and the sender keeps its buffer.'] },
      { title: 'Check a facility’s borrowing base', steps: ['Open the fund in the tree and choose the facility under it, or choose it on the Financing tab.', 'Open Borrowing base for eligible collateral, excess, the weighted advance rate, the borrowing base, headroom and what is available to draw. Choose Score again to score its rules at the As Of date.', 'Open Eligibility for the loans the engine counted, Concentration limits for each limit and its excess, Covenants for the covenants and pool tests, Draws and repayments, and Certificates for the reports to the lender.'] },
      { title: 'Chase a payment', steps: ['Open Payments. Rows with an issue come first: failed, returned, past their value date, due today or not linked to what they pay for.'] },
      { title: 'Clear cash reconciliation breaks', steps: ['Open Cash reconciliation and choose the fund. Its Cash reconciliation tab in fund reconciliation opens, where pairs are approved and adjustments posted.'] },
      { title: 'Hide or show the due today list', steps: ['Choose Hide on Due today, or Show due today in the header.'] },
    ],
    terms: [
      { term: 'Free cash', meaning: 'Unrestricted available bank cash less the minimum cash buffer.' },
      { term: 'Restricted', meaning: 'Cash in lender-controlled collection or reserve accounts, or escrow.' },
      { term: 'Assigned value', meaning: 'The facility agent’s value of a pledged loan, the amount the advance rate applies to.' },
      { term: 'Net eligible collateral', meaning: 'Assigned value of eligible loans less the excess above each concentration limit.' },
      { term: 'Weighted advance rate', meaning: 'Each eligible loan’s applicable advance rate weighted by its assigned value.' },
      { term: 'Headroom', meaning: 'What the collateral supports less net advances. Negative is a borrowing base deficiency.' },
      { term: 'Equity transfer', meaning: 'A contribution, distribution or return of capital between affiliated fund entities, such as a fund and its financing vehicle.' },
    ],
  },
};

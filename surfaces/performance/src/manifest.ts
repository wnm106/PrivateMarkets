import { SURFACE_SDK_VERSION, type SurfaceManifest } from '@tapestrai/surface-sdk';

/** Server-safe: no React, so the host can read it without loading the surface. */
export const manifest: SurfaceManifest = {
  code: 'performance',
  title: 'Performance',
  description: 'Firm-wide performance by fund, position, deal and investor, and ad hoc across any funds, deals, sectors and periods.',
  sdkVersion: SURFACE_SDK_VERSION,
  version: '1.0.0',
  domains: ['FUND', 'POSITION', 'CASH_FLOW', 'DEAL', 'DEAL_TRANCHE', 'SECURITY', 'ISSUER', 'INVESTOR', 'CAPITAL_ACCOUNT'],
  guide: {
    summary: "Firm-wide performance by fund, position, deal and investor, and ad hoc across any funds, deals, sectors and periods.",
    tasks: [
      { title: "Compare periods", steps: ["Tick the Periods to show: Quarter to date, Year to date, Last 12 months or Inception to date. Pick at least one."] },
      { title: "Build an ad hoc view", steps: ["Open Ad hoc and pick the funds, deals or sectors. The Selection total adds them up; Reset clears the selection."] },
      { title: "Find a position", steps: ["Type in Position, issuer or deal."] },
      { title: "Check an IRR in Excel", steps: ["Right-click any Gross IRR or Net IRR. The panel lists every cash flow it is solved from, in date order, with opening and closing values.", "Select Copy for Excel and paste into cell A1.", "Enter the =XIRR formula the panel shows."] },
    ],
    terms: [
      { term: "Gross / net", meaning: "Before / after fees and carry." },
      { term: "MOIC", meaning: "Multiple on invested capital." },
      { term: "RVPI", meaning: "Remaining value over paid in." },
      { term: "Pooled", meaning: "Cash flows of the selected items combined as if they were one investment." },
    ],
  },
};

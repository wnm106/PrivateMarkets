import { SURFACE_SDK_VERSION, type SurfaceManifest } from '@tapestrai/surface-sdk';

/** Server-safe: no React, so the host can read it without loading the surface. */
export const manifest: SurfaceManifest = {
  code: 'investors',
  title: 'Investor surface',
  description: 'Each investor across every fund it is in: commitments, capital called and returned, returns by strategy, look-through and capital account statements.',
  sdkVersion: SURFACE_SDK_VERSION,
  version: '1.0.0',
  domains: ['INVESTOR', 'INVESTOR_COMMITMENT', 'CAPITAL_ACCOUNT', 'FUND', 'CAPITAL_ACTIVITY', 'POSITION', 'SECURITY', 'ISSUER'],
  guide: {
    summary: "Each investor across every fund it is in: commitments, capital called and returned, returns by strategy, what it holds looked through, and its capital account statements.",
    tasks: [
      { title: "Look at one investor", steps: ["Choose the investor.", "Narrow to one strategy or fund with All strategies and All funds.", "Choose Undo beside the tabs to take back the last profile change, or Open the record for its full record.", "Choose Investor pipeline in the breadcrumb at the top to go back to every investor."] },
      { title: "See what an investor holds underneath", steps: ["Open the holdings. Looked through shows the investor's share of each fund's positions."] },
      { title: "Check a net IRR in Excel", steps: ["Right-click any Net IRR. The panel lists every cash flow it is solved from, in date order, ending with the NAV left.", "Select Copy for Excel and paste into cell A1.", "Enter the =XIRR formula the panel shows."] },
      { title: "Add a prospective investor", steps: ["Open the Investor pipeline, enter the Firm name and size, and save."] },
    ],
    terms: [
      { term: "Unfunded", meaning: "Commitment not yet called." },
      { term: "TVPI", meaning: "Total value (distributed plus remaining) over paid in." },
      { term: "Net IRR", meaning: "The investor's annual return after fees and carry." },
    ],
  },
};

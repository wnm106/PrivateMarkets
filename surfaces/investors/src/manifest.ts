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
      { title: "Look at one investor", steps: ["Choose the investor.", "Narrow to one strategy or fund with All strategies and All funds."] },
      { title: "See what an investor holds underneath", steps: ["Open the holdings. Looked through shows the investor's share of each fund's positions."] },
      { title: "Check a net IRR in Excel", steps: ["Right-click any Net IRR. The panel lists every cash flow it is solved from, in date order, ending with the NAV left.", "Select Copy for Excel and paste into cell A1.", "Enter the =XIRR formula the panel shows."] },
      { title: "Add a prospective investor", steps: ["Open the Investor pipeline, enter the Firm name and size, and save."] },
      { title: "See where an investor stands on KYC", steps: ["Choose the investor. The ribbon shows KYC, Risk and Next review; a red line under it says why the investor is on hold.", "Open the KYC tab and pick a case under Cases to see its requirements and decision.", "Right-click KYC or a risk score to see how it is worked out."] },
      { title: "Check who owns and controls an investor", steps: ["Choose the investor and open the Parties tab.", "Pick a party under Ownership and control to see its identity, roles and screening. ★ marks a beneficial owner."] },
    ],
    terms: [
      { term: "Unfunded", meaning: "Commitment not yet called." },
      { term: "TVPI", meaning: "Total value (distributed plus remaining) over paid in." },
      { term: "Net IRR", meaning: "The investor's annual return after fees and carry." },
      { term: "KYC standing", meaning: "Worked out from the investor's cases and screening: Cleared, In review, Refresh due, On hold or Not started. On hold stops calls and distributions." },
      { term: "Beneficial owner", meaning: "A person who owns at least the policy threshold of the investor through every chain, or who controls it." },
      { term: "Effective ownership", meaning: "The shares along each ownership chain multiplied together, added across chains." },
    ],
  },
};

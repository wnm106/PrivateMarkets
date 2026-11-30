import { SURFACE_SDK_VERSION, type SurfaceManifest } from '@tapestrai/surface-sdk';

/** Server-safe: no React, so the host can read it without loading the surface. */
export const manifest: SurfaceManifest = {
  code: 'clo',
  title: 'CLO Manager',
  description: 'Every CLO vehicle: indenture terms and tests with drill-down, collateral, the headline quality and coverage measures, how they have drifted, the liabilities and payment-date waterfall, and the offered loans that would improve each CLO.',
  sdkVersion: SURFACE_SDK_VERSION,
  version: '2.0.0',
  // Opened from a CLO fund's page, which the fund surface rules hand to this surface.
  listed: false,
  domains: ['FUND', 'CLO_TRANSACTION', 'CLO_NOTE_CLASS', 'CLO_ACCOUNT', 'POSITION', 'SECURITY', 'ISSUER'],
  guide: {
    summary: "Every CLO vehicle in one place: whether it passes its indenture tests and by how much, its collateral and quality measures, how they have drifted, its liabilities and payment-date waterfall, and offered loans that would improve it.",
    tasks: [
      { title: "Check a CLO's tests", steps: ["Choose the CLO.", "Open its tests. Each shows its value, the limit, the cushion left and whether it is Passing, a Warning or In breach.", "Choose a test to see what it is made of; right-click any figure for its sources."] },
      { title: "Find a loan in the collateral", steps: ["Open the holdings and type in Loan, obligor or group."] },
      { title: "See what an offered loan would do", steps: ["Open the offered loans. Each shows the tests Before and After buying it, and its gain as a share of the cushion."] },
    ],
    terms: [
      { term: "Cushion", meaning: "How far a test is from failing." },
      { term: "WARF", meaning: "Weighted average rating factor: the collateral's average credit quality. Higher is riskier." },
      { term: "Diversity", meaning: "How many independent obligors the collateral behaves like." },
    ],
  },
};

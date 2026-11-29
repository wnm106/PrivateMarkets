import { SURFACE_SDK_VERSION, type SurfaceManifest } from '@tapestrai/surface-sdk';

/** Server-safe: no React, so the host can read it without loading the surface. */
export const manifest: SurfaceManifest = {
  code: 'ocio',
  title: 'Mandate Target Manager',
  description: 'Targets, pacing, compliance and deal allocation across client programs and mandate sleeves.',
  sdkVersion: SURFACE_SDK_VERSION,
  version: '1.1.0',
  domains: ['FUND', 'OCIO_TARGET', 'POSITION', 'SECURITY', 'DEAL', 'DEAL_TRANCHE', 'DEAL_FUNDING_PLAN'],
  // Built for one client. The module grant (supabase/seed/ocio_harbor_lite.sql) turns it on for that client too.
  clients: ['HARBOR_LITE'],
  guide: {
    summary: "Targets, pacing, compliance and deal allocation across client programs and their mandate sleeves: whether each program is on target and what a new investment would do to it.",
    tasks: [
      { title: "Check a program against its targets", steps: ["Choose the program, then the level in the tree (Find a level, e.g. Mid Cap).", "Compare Target with Deployed and Allocated at each level."] },
      { title: "Test an investment before committing", steps: ["Open the deal and run the Pre-trade check. It scores the investment against the program's compliance requirements."] },
      { title: "Find a deal or document", steps: ["Search deal, manager or sector, or Search documents by title or type."] },
    ],
    terms: [
      { term: "Sleeve", meaning: "A part of a client program with its own target and rules." },
      { term: "Not scored", meaning: "No compliance result is available for that line yet." },
    ],
  },
};

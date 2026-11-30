import { SURFACE_SDK_VERSION, type SurfaceManifest } from '@tapestrai/surface-sdk';

/** Server-safe: no React, so the host can read it without loading the surface. */
export const manifest: SurfaceManifest = {
  code: 'deal-pipeline',
  title: 'Deal Pipeline',
  description: 'Where every deal sits in its life cycle, across strategies.',
  sdkVersion: SURFACE_SDK_VERSION,
  version: '1.0.0',
  domains: ['DEAL'],
  guide: {
    summary: "Where every deal sits in its life cycle, across strategies: its stage, size, our target hold, what is allocated and when it is due to close.",
    tasks: [
      { title: "Open a deal", steps: ["Choose the deal to open its allocation and its other tabs."] },
      { title: "Focus on what needs attention", steps: ["Filter by stage, or to Needs attention, and use Group by.", "Switch between List and Timeline. Expand all and Collapse all open or close the groups."] },
    ],
    terms: [
      { term: "Our target hold", meaning: "How much of the facility we mean to keep across our funds." },
      { term: "Allocated", meaning: "How much of the hold is placed in our funds so far." },
    ],
  },
};

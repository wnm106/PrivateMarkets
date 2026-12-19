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
      { title: "See asset-based finance by sub type", steps: ["Asset-Based Finance deals are split by their ABF Sub Type (residential mortgages, commercial mortgages, auto, consumer, equipment and so on). In the strategy and stage grid the sub types sit under Asset-Based Finance, collapsed into one line until you choose its arrow to show them; in the list they are a group under it.", "Choose a sub type's row or cell to list only those deals. Expand all and Collapse all open or close the list groups and the grid's sub types. Set a deal's sub type in its ABF Sub Type field."] },
    ],
    terms: [
      { term: "Our target hold", meaning: "How much of the facility we mean to keep across our funds." },
      { term: "Allocated", meaning: "How much of the hold is placed in our funds so far." },
      { term: "ABF Sub Type", meaning: "For an Asset-Based Finance deal, the kind of asset that backs it. Deals with none are listed as No sub type." },
    ],
  },
};

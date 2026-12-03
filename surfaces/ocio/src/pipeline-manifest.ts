import { SURFACE_SDK_VERSION, type SurfaceManifest } from '@tapestrai/surface-sdk';

/**
 * Commitment Pipeline (/s/ocio-pipeline): the deal pipeline and each deal's allocation across
 * mandate sleeves. It shares this package's records, rules and allocation engine with Client
 * Management (/s/ocio, ./manifest.ts), where each client's targets are kept.
 *
 * Server-safe: no React, so the host can read it without loading the surface.
 */
export const pipelineManifest: SurfaceManifest = {
  code: 'ocio-pipeline',
  title: 'Commitment Pipeline',
  description: 'Every deal in the pipeline and its allocation across client programs and mandate sleeves.',
  sdkVersion: SURFACE_SDK_VERSION,
  version: '1.0.0',
  domains: ['DEAL', 'DEAL_TRANCHE', 'DEAL_FUNDING_PLAN', 'FUND', 'OCIO_TARGET', 'POSITION', 'SECURITY'],
  // Built for one client. The module grant (supabase/seed/ocio_harbor_lite.sql) turns it on for that client too.
  clients: ['HARBOR_LITE'],
  guide: {
    summary: "Every deal in the pipeline by category and stage, and for each deal which mandate sleeves are eligible, what each would take, and what the investment does to its compliance. Client targets are kept on Client Management.",
    tasks: [
      { title: "Find a deal", steps: ["Search deal, manager or sector in the list."] },
      { title: "Allocate a deal across sleeves", steps: ["Select a deal in the list. It opens on its own page, with its own link.", "In the Allocation grid, select a sleeve. The panel beside it shows its Tranche allocations, the Bridge to pacing capital (program to annual pace to what it takes), its Attestations and Compliance with this allocation.", "Answer the three attestations in the panel; each saves at once.", "Choose Stage funding plans. Back to pipeline returns to the list."] },
      { title: "Test an investment before committing", steps: ["Open the deal and select a sleeve. Compliance with this allocation shows the tightest headroom and each rule now and with the deal.", "Choose Run the pre-trade check in the panel for that sleeve, or Pre-trade check above the grid for every sleeve. It scores the investment against the program's compliance requirements."] },
      { title: "Withdraw a funding plan and resubmit it", steps: ["Open the deal and select the sleeve. Choose Withdraw in its panel to drop a draft or approved plan; nothing was traded.", "The panel then shows the plan as withdrawn, with what it was staged at. Its attestations stay and carry onto the next plan.", "Change the allocation if you need to, then choose Stage again in the panel. It makes a new draft plan at the sleeve's allocation now. Stage funding plans above the grid does the same for every sleeve.", "Approve the new plan once its attestations are cleared, then Commit it."] },
      { title: "Commit a funding plan into the sleeve's position", steps: ["Open the deal, select the sleeve and choose Commit in its panel once the plan is approved. The plan's amount is traded into the sleeve's position in the deal's investment: the position is opened when the sleeve holds none, and the amount is added to it when it does.", "Capacity and the pre-trade check then count only what is not traded yet: the traded amount is already in the position, so it is backed out of the deal's own capacity rather than counted twice."] },
      { title: "Back a trade out of the position", steps: ["To undo one sleeve's trade, select the sleeve and choose Cancel trade. The position goes back to its amount before the trade, from the trade date.", "To undo the whole deal, choose Cancel deal at the top of the page, then Cancel the deal. Pending plans are withdrawn and every trade the books have not taken is cancelled and taken back out of its position. A trade the books have taken is kept and named; reverse it with a sale or decrease."] },
    ],
    terms: [
      { term: "Sleeve", meaning: "A part of a client program with its own target and rules." },
      { term: "Our hold", meaning: "The part of a deal offered to our sleeves." },
      { term: "Staged", meaning: "What has been written as draft funding plans for review. Nothing is booked until a person approves it." },
      { term: "Over capacity", meaning: "A red cell and an Over by tag in the Allocation grid: the sleeve takes more than its capacity (the engine's room under the hard limits, or a target maximum), usually from an amount typed in." },
      { term: "Allocation engine running", meaning: "Shown above the Allocation grid while the engine sizes each sleeve, stages plans or runs a check. The grid dims and its amounts wait for the result." },
    ],
  },
};

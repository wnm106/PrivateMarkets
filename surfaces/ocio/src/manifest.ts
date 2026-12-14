import { SURFACE_SDK_VERSION, type SurfaceManifest } from '@tapestrai/surface-sdk';

/**
 * Client Management (/s/ocio): each client program and mandate sleeve, its targets, pacing,
 * commitments and compliance. Its deals are allocated on Commitment Pipeline
 * (/s/ocio-pipeline, ./pipeline-manifest.ts), which this package also mounts.
 *
 * Server-safe: no React, so the host can read it without loading the surface.
 */
export const manifest: SurfaceManifest = {
  code: 'ocio',
  title: 'Client Management',
  description: 'Each client program and mandate sleeve: its targets, pacing, commitments and compliance.',
  sdkVersion: SURFACE_SDK_VERSION,
  version: '2.0.0',
  domains: ['FUND', 'OCIO_TARGET', 'POSITION', 'SECURITY', 'DEAL', 'DEAL_TRANCHE', 'DEAL_FUNDING_PLAN'],
  // Built for one client. The module grant (supabase/seed/ocio_harbor_lite.sql) turns it on for that client too.
  clients: ['HARBOR_LITE'],
  guide: {
    summary: "Each client program and its mandate sleeves: targets by strategy, region and structure, deployment pacing, commitments and compliance, and whether each program is on target. Deals are allocated on Commitment Pipeline.",
    tasks: [
      { title: "Check a program against its targets", steps: ["Choose the client or sleeve in Clients and mandates on the left.", "Open Strategy, Region or Structure and find the level (Find a level, e.g. Mid Cap).", "Compare Target with Deployed and Allocated at each level. Assigned targets beside the grid lists every level with a target."] },
      { title: "Set or change a target", steps: ["Open Strategy, Region or Structure and type the Min, Target or Max in dollars, investments or percent. It saves when you leave the cell.", "Choose Undo, or press Ctrl+Z, to take the last change back.", "Choose Copy targets from… to start from another client's or sleeve's targets, and Copy CSV to copy every target."] },
      { title: "Check deployment pace", steps: ["Open Pacing. It shows each year's deployment against the annual deployment target and the velocity so far this year.", "Type a year's own target to override the annual target for that year."] },
      { title: "Add a mandate sleeve", steps: ["Choose + Add mandate sleeve under Clients and mandates, pick the client, and give it a name, Program $, start date and annual deployment target."] },
      { title: "Review commitments and their attestations", steps: ["Open Commitments. Pending commitments are funding plans not yet funded; booked ones are on the position.", "Select a commitment to see its classification and answer its three attestations; each saves at once.", "Choose Open the allocation to go to the deal on Commitment Pipeline."] },
      { title: "See compliance", steps: ["Open Compliance. It is the Results grid from Tools > Compliance, showing only the open client's sleeves or the open sleeve, at your As Of and Knowledge dates.", "Select a test, or right-click any value on it, to open its working under the row. Edit Test, Warning or Limit in the grid.", "Target bands under the grid lists the levels whose typed band on Strategy, Region or Structure is breached."] },
    ],
    terms: [
      { term: "Sleeve", meaning: "A part of a client program with its own target and rules." },
      { term: "Percent basis", meaning: "What a percent target is a share of: the whole Program, or the Parent level above it." },
      { term: "Not scored", meaning: "No compliance result is available for that line yet." },
    ],
  },
};

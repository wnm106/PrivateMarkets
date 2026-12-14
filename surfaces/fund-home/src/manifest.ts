import { SURFACE_SDK_VERSION, type SurfaceManifest } from '@tapestrai/surface-sdk';

/** Server-safe: no React, so the host can read it without loading the surface. */
export const manifest: SurfaceManifest = {
  code: 'fund-home',
  title: 'Fund home',
  description: 'One fund\'s book as a tree, fund > strategy > deal > position, with each level\'s market value, cost, unrealized, income, gross IRR and share of NAV, and each strategy\'s and deal\'s own figures for its kind of lending. A fund with one strategy has no strategy level.',
  sdkVersion: SURFACE_SDK_VERSION,
  version: '1.0.0',
  // Opened from a fund's page, which the fund surface rules hand to this surface when the fund holds positions.
  listed: false,
  domains: ['FUND'],
  guide: {
    summary: 'The landing page of a fund that holds positions. Pick a level in the tree on the left (the fund, a strategy, a deal or a position) and read it in the tabs. The page follows what the fund holds: a fund whose deals are all one strategy has no strategy level, and each strategy shows only the figures of its kind of lending.',
    tasks: [
      { title: 'See how the fund is spread across strategies', steps: ['Open the fund from the fund list; its page opens here on the fund.', 'Read Overview: each strategy\'s market value, share of NAV and its own figures.', 'Choose a strategy, in the tree or on its card, to read its deals.'] },
      { title: 'Read one deal or position', steps: ['Choose it in the tree.', 'Overview shows its figures; Holdings lists its positions.', 'Choose Open record to open the deal or position page itself.'] },
      { title: 'List every position under a level', steps: ['Choose the level in the tree.', 'Open Holdings. Search, sort and filter the grid; the totals cover the rows left.'] },
      { title: 'See how a figure is worked out', steps: ['Right-click it. A stored value opens its sources; a total or a weighted figure opens how it is worked out, with the records behind it.'] },
      { title: 'See the fund as it was', steps: ['Set the As Of date to read the book on that day, or the Knowledge date to read it as it was known then.'] },
      { title: 'Check the fund\'s compliance', steps: ['Open Compliance. It is the Results grid from Tools > Compliance, showing only this fund and the funds under it, at your As Of and Knowledge dates, whichever level is chosen in the tree.', 'Select a test, or right-click any value on it, to open its working under the row. Edit Test, Warning or Limit in the grid; Recalculate in the working scores the fund again.'] },
            { title: 'Open the fund page itself', steps: ['Choose Open fund page in the header.'] },
    ],
    terms: [
      { term: 'Strategy', meaning: 'The strategy of the deal a position finances (Deal strategy), such as direct lending or real estate credit. A position with no deal on file is listed under Not linked to a deal.' },
      { term: 'Own figures', meaning: 'Each strategy\'s figures for its kind of lending: net leverage, interest cover and borrower EBITDA for corporate lending; advance rate for asset-based lending; loan to value and debt service cover for real estate lending. A figure no deal has a value for is left out.' },
      { term: 'MV-weighted', meaning: 'Each deal\'s value weighted by the market value the fund holds in it.' },
      { term: 'Share of NAV', meaning: 'Market value over the fund\'s NAV as of the As Of date.' },
    ],
  },
};

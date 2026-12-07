import { SURFACE_SDK_VERSION, type SurfaceManifest } from '@tapestrai/surface-sdk';

/** Server-safe: no React, so the host can read it without loading the surface. */
export const manifest: SurfaceManifest = {
  code: 'fund-index',
  title: 'Fund surface',
  description: 'Every fund with the same headline figures for every fund type (NAV, market value, positions, cash, commitments, called, dry powder, breaches), grouped by fund type with totals, each child fund nested under its parent. Opens each fund.',
  sdkVersion: SURFACE_SDK_VERSION,
  version: '2.1.0',
  domains: ['FUND'],
  guide: {
    summary: "Every fund with the same headline figures whatever its type (NAV, market value, positions, cash, commitments, called, dry powder, breaches), grouped by fund type with totals. A sleeve, feeder or financing vehicle is listed under its parent fund, in the parent's group.",
    tasks: [
      { title: "Open a fund", steps: ["Choose the fund. It opens on its fund surface."] },
      { title: "Compare funds of one type", steps: ["Read the group's totals row. Right-click a total to see how it is worked out."] },
    ],
    terms: [
      { term: "Dry powder", meaning: "Commitments not yet called plus facility availability: what the fund can still invest." },
      { term: "Breaches", meaning: "Compliance rules the fund is over its limit on today." },
    ],
  },
};

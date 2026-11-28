import { SURFACE_SDK_VERSION, type SurfaceManifest } from '@tapestrai/surface-sdk';

/** Server-safe: no React, so the host can read it without loading the surface. */
export const manifest: SurfaceManifest = {
  code: 'fund-index',
  title: 'Fund surface',
  description: 'Every fund with the same headline figures for every fund type (NAV, market value, positions, cash, commitments, called, dry powder, breaches), grouped by fund type with totals. Opens each fund.',
  sdkVersion: SURFACE_SDK_VERSION,
  version: '2.0.0',
  domains: ['FUND'],
};

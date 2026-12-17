/**
 * Registry of mounted surfaces. Adding a client surface = its manifest in
 * surface-manifests.ts and one entry here.
 *
 * Server-safe: it holds manifests (plain data) and lazy loaders. The loader is
 * only called from the client mount, so the host can gate access on the
 * server without importing any surface UI.
 */
import type { SurfaceManifest, SurfaceModule } from '@tapestrai/surface-sdk';
import { SURFACE_MANIFESTS } from './surface-manifests';

const { bdc, clo, crm, dealPipeline, fundHome, fundIndex, fundRec, investors, ocio, ocioPipeline, operations, performance, securityAbs, securityBond, securityEquity, securityFund, securityLoan, securityPe } = SURFACE_MANIFESTS;

export interface SurfaceRegistration {
  manifest: SurfaceManifest;
  load: () => Promise<{ default: SurfaceModule }>;
}

export const SURFACES: readonly SurfaceRegistration[] = [
  { manifest: bdc, load: () => import('@surfaces/bdc/src') },
  { manifest: clo, load: () => import('@surfaces/clo/src') },
  { manifest: dealPipeline, load: () => import('@surfaces/deal-pipeline/src') },
  { manifest: fundHome, load: () => import('@surfaces/fund-home/src') },
  { manifest: fundIndex, load: () => import('@surfaces/fund-index/src') },
  { manifest: fundRec, load: () => import('@surfaces/fund-rec/src') },
  { manifest: investors, load: () => import('@surfaces/investors/src') },
  { manifest: ocio, load: () => import('@surfaces/ocio/src') },
  // The same package mounts Commitment Pipeline; it shares Client Management's records and engine.
  { manifest: ocioPipeline, load: () => import('@surfaces/ocio/src/pipeline') },
  { manifest: operations, load: () => import('@surfaces/operations/src') },
  { manifest: crm, load: () => import('@surfaces/crm/src') },
  { manifest: performance, load: () => import('@surfaces/performance/src') },
  // One package mounts a surface per asset class; a security's handoff picks which (supabase/seed/security_handoff.sql).
  { manifest: securityLoan, load: () => import('@surfaces/security/src/loan') },
  { manifest: securityBond, load: () => import('@surfaces/security/src/bond') },
  { manifest: securityEquity, load: () => import('@surfaces/security/src/equity') },
  { manifest: securityFund, load: () => import('@surfaces/security/src/fund') },
  { manifest: securityAbs, load: () => import('@surfaces/security/src/abs') },
  { manifest: securityPe, load: () => import('@surfaces/security/src/pe') },
];

export function findSurface(code: string): SurfaceRegistration | undefined {
  return SURFACES.find((entry) => entry.manifest.code === code);
}

/**
 * The mounted surfaces' manifests: plain data, safe to import on the server and in the
 * browser without loading any surface UI. The registry adds each one's loader; the guide
 * registration reads each one's guide.
 */
import type { SurfaceManifest } from '@tapestrai/surface-sdk';
import { manifest as bdc } from '@surfaces/bdc/src/manifest';
import { manifest as fundHome } from '@surfaces/fund-home/src/manifest';
import { manifest as clo } from '@surfaces/clo/src/manifest';
import { manifest as dealPipeline } from '@surfaces/deal-pipeline/src/manifest';
import { manifest as fundIndex } from '@surfaces/fund-index/src/manifest';
import { manifest as fundRec } from '@surfaces/fund-rec/src/manifest';
import { manifest as investors } from '@surfaces/investors/src/manifest';
import { manifest as ocio } from '@surfaces/ocio/src/manifest';
import { pipelineManifest as ocioPipeline } from '@surfaces/ocio/src/pipeline-manifest';
import { manifest as operations } from '@surfaces/operations/src/manifest';
import { manifest as crm } from '@surfaces/crm/src/manifest';
import { manifest as performance } from '@surfaces/performance/src/manifest';
import { absManifest as securityAbs, bondManifest as securityBond, equityManifest as securityEquity, fundManifest as securityFund, loanManifest as securityLoan, peManifest as securityPe } from '@surfaces/security/src/manifest';

export const SURFACE_MANIFESTS = { bdc, clo, crm, dealPipeline, fundHome, fundIndex, fundRec, investors, ocio, ocioPipeline, operations, performance, securityAbs, securityBond, securityEquity, securityFund, securityLoan, securityPe } as const satisfies Record<string, SurfaceManifest>;

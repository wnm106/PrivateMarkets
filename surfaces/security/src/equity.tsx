'use client';

import { defineSurface } from '@tapestrai/surface-sdk';
import { equityManifest } from './manifest';
import { SecuritySurface } from './surface';

function Surface() {
  return <SecuritySurface assetClass="EQUITY" />;
}

export default defineSurface({ manifest: equityManifest, Component: Surface });

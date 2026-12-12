'use client';

import { defineSurface } from '@tapestrai/surface-sdk';
import { loanManifest } from './manifest';
import { SecuritySurface } from './surface';

function Surface() {
  return <SecuritySurface assetClass="LOAN" />;
}

export default defineSurface({ manifest: loanManifest, Component: Surface });

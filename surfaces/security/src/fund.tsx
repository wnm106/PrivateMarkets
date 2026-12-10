'use client';

import { defineSurface } from '@tapestrai/surface-sdk';
import { fundManifest } from './manifest';
import { SecuritySurface } from './surface';

function Surface() {
  return <SecuritySurface assetClass="FUND" />;
}

export default defineSurface({ manifest: fundManifest, Component: Surface });

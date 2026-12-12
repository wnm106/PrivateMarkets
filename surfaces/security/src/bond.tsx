'use client';

import { defineSurface } from '@tapestrai/surface-sdk';
import { bondManifest } from './manifest';
import { SecuritySurface } from './surface';

function Surface() {
  return <SecuritySurface assetClass="BOND" />;
}

export default defineSurface({ manifest: bondManifest, Component: Surface });

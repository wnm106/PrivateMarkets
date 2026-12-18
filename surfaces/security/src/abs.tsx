'use client';

import { defineSurface } from '@tapestrai/surface-sdk';
import { absManifest } from './manifest';
import { SecuritySurface } from './surface';

function Surface() {
  return <SecuritySurface assetClass="ABS" />;
}

export default defineSurface({ manifest: absManifest, Component: Surface });

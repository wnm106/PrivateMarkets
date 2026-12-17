'use client';

import { defineSurface } from '@tapestrai/surface-sdk';
import { peManifest } from './manifest';
import { SecuritySurface } from './surface';

function Surface() {
  return <SecuritySurface assetClass="PE" />;
}

export default defineSurface({ manifest: peManifest, Component: Surface });

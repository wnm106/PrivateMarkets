'use client';

import { defineSurface } from '@tapestrai/surface-sdk';
import { useSurfaceHost } from '@tapestrai/surface-sdk/react';
import { manifest } from './manifest';
import { FundRecBoard } from './components/Board';
import { FundRecWorkspace } from './components/Workspace';

/** The close board, or one fund's close when the address names it (?fund=). */
function FundRec() {
  const host = useSurfaceHost();
  const [fundParam] = host.useQueryParam('fund');
  // Mounted for a fund's own page, the fund is the subject; at /s/fund-rec it is ?fund=.
  const fundId = fundParam || (host.subject?.domainCode === 'FUND' ? host.subject.entityId : null);
  return fundId ? <FundRecWorkspace key={fundId} fundId={fundId} /> : <FundRecBoard />;
}

export default defineSurface({ manifest, Component: FundRec });

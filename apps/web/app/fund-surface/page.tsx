import { redirect } from 'next/navigation';
import { checkSurfaceAccess } from '@tapestrai/surface-sdk';
import { FundListFallback } from '@/components/funds/FundListFallback';
import { moduleAllowsSurface } from '@/lib/client-modules';
import { loadModuleScope, loadSurfaceUser } from '@/lib/surface-access-server';
import { findSurface } from '@/lib/surface-registry';

const FUND_INDEX = 'fund-index';

/**
 * The fund list. Every "Fund surface" link (the fund page's breadcrumb, the home pin, the CLO
 * surface) lands here, so it opens the same grid the sidebar opens at /s/fund-index. Only a caller
 * who may not open that surface sees the older list.
 */
export default async function FundSurfaceIndexPage() {
  const [user, scope] = await Promise.all([loadSurfaceUser(), loadModuleScope()]);
  if (!user) redirect(`/login?redirectedFrom=${encodeURIComponent('/fund-surface')}`);
  const entry = findSurface(FUND_INDEX);
  if (entry && checkSurfaceAccess(entry.manifest, user).allowed && moduleAllowsSurface(scope, FUND_INDEX)) {
    redirect(`/s/${FUND_INDEX}`);
  }
  return <FundListFallback />;
}

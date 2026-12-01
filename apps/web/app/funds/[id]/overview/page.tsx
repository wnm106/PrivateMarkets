import { FundRoute } from '@/components/funds/FundRoute';
import { moduleAllowsSurface } from '@/lib/client-modules';
import { loadModuleScope, loadSurfaceUser } from '@/lib/surface-access-server';
import { eligibleManifests } from '@/lib/surface-links';
import { SURFACES } from '@/lib/surface-registry';

export default async function FundOverviewPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const [{ id }, query, user, scope] = await Promise.all([params, searchParams, loadSurfaceUser(), loadModuleScope()]);
  // A surface the fund may be handed to is mounted only when the caller could open it at /s/<code>.
  const openable = user
    ? eligibleManifests(SURFACES.map((entry) => entry.manifest).filter((manifest) => moduleAllowsSurface(scope, manifest.code)), user)
      .map((manifest) => manifest.code)
    : [];
  const view = typeof query.view === 'string' ? query.view : null;

  return (
    <div className="view-fade">
      <FundRoute
        fundId={id}
        openable={openable}
        clientCode={user?.clientCode ?? null}
        permissions={user?.permissions ?? []}
        view={view}
      />
    </div>
  );
}

import { SecurityRoute } from '@/components/securities/SecurityRoute';
import { moduleAllowsSurface } from '@/lib/client-modules';
import { loadModuleScope, loadSurfaceUser } from '@/lib/surface-access-server';
import { eligibleManifests } from '@/lib/surface-links';
import { SURFACES } from '@/lib/surface-registry';

export default async function SecuritySurfacePage({ params }: { params: Promise<{ id: string }> }) {
  const [{ id }, user, scope] = await Promise.all([params, loadSurfaceUser(), loadModuleScope()]);
  // A surface the security may be handed to is mounted only when the caller could open it at /s/<code>.
  const openable = user
    ? eligibleManifests(SURFACES.map((entry) => entry.manifest).filter((manifest) => moduleAllowsSurface(scope, manifest.code)), user)
      .map((manifest) => manifest.code)
    : [];

  return (
    <div className="view-fade">
      <SecurityRoute securityId={id} openable={openable} clientCode={user?.clientCode ?? null} permissions={user?.permissions ?? []} />
    </div>
  );
}

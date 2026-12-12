/**
 * Grouping for role profiles and rights on Admin > Security (docs/ROLES.md). The kind and the area are
 * data on each role and right; nothing here names a role by its code.
 */

export interface RoleLike {
  id: string;
  clientId: string | null;
  roleCode: string;
  roleName: string;
  description?: string | null;
  profileKind?: string | null;
  sortOrder?: number | null;
  permissionCodes: string[];
}

export interface RightLike {
  code: string;
  label: string;
  area: string;
  description?: string | null;
  sortOrder: number;
}

export interface RoleGroup<R extends RoleLike> {
  key: 'profiles' | 'add-ons' | 'client' | 'service';
  label: string;
  roles: R[];
}

const byOrder = <R extends RoleLike>(a: R, b: R) =>
  (a.sortOrder ?? 1000) - (b.sortOrder ?? 1000) || a.roleName.localeCompare(b.roleName);

/**
 * Roles in the groups the admin page shows: shared job profiles, shared add-ons, the client's own roles,
 * and (only when asked) service account roles, which are never offered for a person.
 */
export function roleGroups<R extends RoleLike>(roles: R[], options: { withService?: boolean } = {}): RoleGroup<R>[] {
  const kind = (role: R) => role.profileKind || 'PROFILE';
  const groups: RoleGroup<R>[] = [
    { key: 'profiles', label: 'Job profiles', roles: roles.filter((r) => !r.clientId && kind(r) === 'PROFILE') },
    { key: 'add-ons', label: 'Add-ons', roles: roles.filter((r) => !r.clientId && kind(r) === 'ADD_ON') },
    { key: 'client', label: "This client's own roles", roles: roles.filter((r) => !!r.clientId && kind(r) !== 'SERVICE') },
  ];
  if (options.withService) {
    groups.push({ key: 'service', label: 'Service accounts', roles: roles.filter((r) => kind(r) === 'SERVICE') });
  }
  return groups.map((g) => ({ ...g, roles: [...g.roles].sort(byOrder) })).filter((g) => g.roles.length > 0);
}

/** Whether a role may be given to a person (every role but a service account's). */
export function assignableToPeople(role: RoleLike): boolean {
  return (role.profileKind || 'PROFILE') !== 'SERVICE';
}

/** Rights grouped by area, areas and rights in catalog order. */
export function rightsByArea<T extends RightLike>(rights: T[]): { area: string; rights: T[] }[] {
  const sorted = [...rights].sort((a, b) => a.sortOrder - b.sortOrder || a.code.localeCompare(b.code));
  const areas: { area: string; rights: T[] }[] = [];
  for (const right of sorted) {
    let group = areas.find((g) => g.area === right.area);
    if (!group) { group = { area: right.area, rights: [] }; areas.push(group); }
    group.rights.push(right);
  }
  return areas;
}

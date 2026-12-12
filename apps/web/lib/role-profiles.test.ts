import { describe, expect, it } from 'vitest';
import { assignableToPeople, rightsByArea, roleGroups, type RoleLike } from './role-profiles';

const role = (over: Partial<RoleLike>): RoleLike => ({ id: over.roleCode ?? 'x', clientId: null, roleCode: 'X', roleName: 'X', permissionCodes: [], ...over });

describe('role profiles', () => {
  const roles = [
    role({ roleCode: 'B', roleName: 'Beta', profileKind: 'PROFILE', sortOrder: 20 }),
    role({ roleCode: 'A', roleName: 'Alpha', profileKind: 'PROFILE', sortOrder: 10 }),
    role({ roleCode: 'ADD', roleName: 'Add', profileKind: 'ADD_ON', sortOrder: 5 }),
    role({ roleCode: 'SVC', roleName: 'Service', profileKind: 'SERVICE' }),
    role({ roleCode: 'OWN', roleName: 'Own', clientId: 'c1' }),
  ];

  it('groups shared profiles, add-ons and the client\'s own roles in order, leaving service roles out', () => {
    const groups = roleGroups(roles);
    expect(groups.map((g) => g.key)).toEqual(['profiles', 'add-ons', 'client']);
    expect(groups[0].roles.map((r) => r.roleCode)).toEqual(['A', 'B']);
    expect(groups.flatMap((g) => g.roles).some((r) => r.roleCode === 'SVC')).toBe(false);
  });

  it('shows service roles only when asked', () => {
    expect(roleGroups(roles, { withService: true }).at(-1)?.roles.map((r) => r.roleCode)).toEqual(['SVC']);
    expect(assignableToPeople(roles[3])).toBe(false);
    expect(assignableToPeople(roles[4])).toBe(true);
  });

  it('groups rights by area in catalog order', () => {
    const areas = rightsByArea([
      { code: 'b.two', label: 'Two', area: 'B', sortOrder: 20 },
      { code: 'a.one', label: 'One', area: 'A', sortOrder: 10 },
      { code: 'b.one', label: 'One', area: 'B', sortOrder: 15 },
    ]);
    expect(areas.map((a) => a.area)).toEqual(['A', 'B']);
    expect(areas[1].rights.map((r) => r.code)).toEqual(['b.one', 'b.two']);
  });
});

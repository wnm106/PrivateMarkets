import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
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
    assert.deepEqual(groups.map((g) => g.key), ['profiles', 'add-ons', 'client']);
    assert.deepEqual(groups[0].roles.map((r) => r.roleCode), ['A', 'B']);
    assert.equal(groups.flatMap((g) => g.roles).some((r) => r.roleCode === 'SVC'), false);
  });

  it('shows service roles only when asked', () => {
    assert.deepEqual(roleGroups(roles, { withService: true }).at(-1)?.roles.map((r) => r.roleCode), ['SVC']);
    assert.equal(assignableToPeople(roles[3]), false);
    assert.equal(assignableToPeople(roles[4]), true);
  });

  it('groups rights by area in catalog order', () => {
    const areas = rightsByArea([
      { code: 'b.two', label: 'Two', area: 'B', sortOrder: 20 },
      { code: 'a.one', label: 'One', area: 'A', sortOrder: 10 },
      { code: 'b.one', label: 'One', area: 'B', sortOrder: 15 },
    ]);
    assert.deepEqual(areas.map((a) => a.area), ['A', 'B']);
    assert.deepEqual(areas[1].rights.map((r) => r.code), ['b.one', 'b.two']);
  });
});

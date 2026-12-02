/**
 * View scopes: which records a person's lists show by default.
 *
 * A scope is a named set of certified population filters, one per entity type,
 * defined on Filters, View Scopes. A role can open with a scope, and a
 * person can pick another (or every record) in the top bar. The API narrows
 * record lists and grids of the types a scope covers; a record's own page and
 * everything that is computed read every record (packages/graphql/src/lib/view-scope.ts).
 */

export interface ViewScopePopulation {
  domainCode: string;
  filterId: string;
  filterName: string | null;
  populationCode: string | null;
  certified: boolean;
}

export interface ViewScope {
  id: string;
  clientId: string;
  scopeCode: string;
  scopeName: string;
  description: string | null;
  displayOrder: number;
  isActive: boolean;
  populations: ViewScopePopulation[];
}

export interface MyViewScope {
  clientId: string | null;
  source: 'CHOICE' | 'ROLE' | 'NONE';
  everyRecord: boolean;
  inForce: Array<{ id: string; scopeCode: string; scopeName: string; domainCodes: string[] }>;
  gaps: Array<{ scopeName: string; domainCode: string; filterName: string }>;
  options: ViewScope[];
}

const SCOPE_FIELDS = `id clientId scopeCode scopeName description displayOrder isActive
  populations { domainCode filterId filterName populationCode certified }`;

const MY_FIELDS = `clientId source everyRecord
  inForce { id scopeCode scopeName domainCodes }
  gaps { scopeName domainCode filterName }
  options { ${SCOPE_FIELDS} }`;

export const MY_VIEW_SCOPE_QUERY = `query MyViewScope { myViewScope { ${MY_FIELDS} } }`;

export const CHOOSE_VIEW_SCOPE_MUTATION = `
  mutation ChooseViewScope($scopeId: ID, $everyRecord: Boolean) {
    chooseViewScope(scopeId: $scopeId, everyRecord: $everyRecord) { ${MY_FIELDS} }
  }
`;

export const VIEW_SCOPES_QUERY = `
  query ViewScopes($clientId: ID) { viewScopes(clientId: $clientId) { ${SCOPE_FIELDS} } }
`;

export const VIEW_SCOPE_ROLE_DEFAULTS_QUERY = `
  query ViewScopeRoleDefaults($clientId: ID!) { viewScopeRoleDefaults(clientId: $clientId) { clientId roleId scopeId } }
`;

export const SAVE_VIEW_SCOPE_MUTATION = `
  mutation SaveViewScope($id: ID, $input: ViewScopeInput!) {
    saveViewScope(id: $id, input: $input) { scope { ${SCOPE_FIELDS} } errors { field message code } }
  }
`;

export const DELETE_VIEW_SCOPE_MUTATION = `
  mutation DeleteViewScope($id: ID!) { deleteViewScope(id: $id) { success errors { field message code } } }
`;

export const SET_VIEW_SCOPE_ROLE_DEFAULT_MUTATION = `
  mutation SetViewScopeRoleDefault($clientId: ID!, $roleId: ID!, $scopeId: ID, $everyRecord: Boolean) {
    setViewScopeRoleDefault(clientId: $clientId, roleId: $roleId, scopeId: $scopeId, everyRecord: $everyRecord) {
      success errors { field message code }
    }
  }
`;

/** The picker's value: the person's own scope, every record, or their roles' default. */
export function pickerValue(my: MyViewScope | null): string {
  if (!my || my.source !== 'CHOICE') return 'default';
  return my.everyRecord ? 'all' : my.inForce[0]?.id ?? 'default';
}

/** What the top bar shows: the scopes in force, or every record. */
export function scopeLabel(my: MyViewScope | null): string {
  if (!my || my.everyRecord || !my.inForce.length) return 'Every record';
  return my.inForce.map((s) => s.scopeName).join(' + ');
}

/**
 * What the assistant is told about the person's scope (public.view_scope_for_caller's
 * answer), or '' when nothing narrows their lists.
 */
export function viewScopePromptBlock(raw: any): string {
  if (!raw || raw.everyRecord !== false || !Array.isArray(raw.scopes) || !raw.scopes.length) return '';
  const names = raw.scopes.map((s: any) => String(s.scopeName || s.scopeCode)).join(' + ');
  const types = [...new Set(raw.scopes.flatMap((s: any) => (s.populations || [])
    .filter((p: any) => p.certified)
    .map((p: any) => String(p.domainCode))))];
  if (!types.length) return '';
  return `\n\n## This person's view scope\n`
    + `Their lists of ${types.join(', ')} show ${names} only (Scope in the top bar). `
    + 'A surface you read for them (read_surface) is narrowed the same way, so what it lists is within that scope. '
    + 'Other data tools, a record\'s own page, totals and compliance count every record. '
    + `When you answer from a narrowed list, say it is within ${names}. Records outside it still exist: they can pick Every record under Scope.`;
}

/** Why some entity types are not narrowed, in one sentence, or null. */
export function gapNotice(my: MyViewScope | null): string | null {
  if (!my?.gaps.length) return null;
  const parts = my.gaps.map((g) => `${g.domainCode} (${g.filterName})`);
  return `Not narrowing ${parts.join(', ')}: the population changed since it was certified. Certify it again on Filters, Population filters, to narrow these lists.`;
}

/**
 * What the View Scopes tab on Filters tells the assistant: each scope, whether it
 * is in use, the population per entity type and whether each is certified (an
 * uncertified one does not narrow), and which scope each role opens with.
 */
export function viewScopesStory(
  scopes: readonly ViewScope[],
  roles: ReadonlyArray<{ id: string; roleName: string }>,
  defaults: Record<string, string | null>,
) {
  const nameOf = (value: string | null | undefined) =>
    !value ? 'No default' : value === 'all' ? 'Every record' : scopes.find((scope) => scope.id === value)?.scopeName ?? 'A scope that no longer exists';
  return {
    totals: {
      scopes: scopes.length,
      inUse: scopes.filter((scope) => scope.isActive).length,
      needingCertification: scopes.filter((scope) => scope.populations.some((p) => !p.certified)).length,
    },
    scopes: scopes.slice(0, 60).map((scope) => ({
      name: scope.scopeName,
      code: scope.scopeCode,
      inUse: scope.isActive,
      description: scope.description,
      populations: scope.populations.map((p) => ({ entityType: p.domainCode, population: p.filterName, certified: p.certified })),
    })),
    roleDefaults: roles.slice(0, 80).map((role) => ({ role: role.roleName, opensWith: nameOf(defaults[role.id]) })),
  };
}

/**
 * View scopes: which records a person's lists show by default.
 *
 * A scope is a named set of certified population filters, one per entity type,
 * defined on Admin, Security, View Scopes. A role can open with a scope, and a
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
  /** PICK: this visit's pick. FAVORITE: their starred scope. ROLE: their roles' defaults. */
  source: 'PICK' | 'FAVORITE' | 'ROLE' | 'NONE';
  everyRecord: boolean;
  /** What they starred (a scope, or every record), whatever is in force now. */
  favorite: { scopeId: string | null; everyRecord: boolean } | null;
  inForce: Array<{ id: string; scopeCode: string; scopeName: string; domainCodes: string[] }>;
  gaps: Array<{ scopeName: string; domainCode: string; filterName: string }>;
  options: ViewScope[];
}

const SCOPE_FIELDS = `id clientId scopeCode scopeName description displayOrder isActive
  populations { domainCode filterId filterName populationCode certified }`;

const MY_FIELDS = `clientId source everyRecord
  favorite { scopeId everyRecord }
  inForce { id scopeCode scopeName domainCodes }
  gaps { scopeName domainCode filterName }
  options { ${SCOPE_FIELDS} }`;

export const MY_VIEW_SCOPE_QUERY = `query MyViewScope { myViewScope { ${MY_FIELDS} } }`;

export const SET_FAVORITE_VIEW_SCOPE_MUTATION = `
  mutation SetFavoriteViewScope($scopeId: ID, $everyRecord: Boolean) {
    setFavoriteViewScope(scopeId: $scopeId, everyRecord: $everyRecord) { ${MY_FIELDS} }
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

/**
 * The row the picker marks as in force: ALL, one scope's id, or null when
 * the roles' defaults put several scopes in force at once (no single row).
 */
export function pickerValue(my: MyViewScope | null): string | null {
  if (!my || my.everyRecord) return 'ALL';
  return my.inForce.length === 1 ? my.inForce[0].id : null;
}

/** The row the person starred: ALL, a scope's id, or null for no favorite. */
export function favoriteValue(my: MyViewScope | null): string | null {
  if (!my?.favorite) return null;
  return my.favorite.everyRecord || !my.favorite.scopeId ? 'ALL' : my.favorite.scopeId;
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
  return `Not narrowing ${parts.join(', ')}: the population changed since it was certified. Certify it again to narrow these lists.`;
}

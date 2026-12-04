/**
 * View scopes: which records a person's lists show by default.
 *
 * A scope is a named set of certified population filters, one per entity type,
 * defined on Admin, Security, View Scopes. A role can open with a scope, and a
 * person can pick another (or every record) in the top bar. The API narrows
 * record lists and grids of the types a scope covers; a record's own page and
 * everything that is computed read every record (packages/graphql/src/lib/view-scope.ts).
 *
 * Every person also has My Follows, a system scope nobody defines: it narrows
 * each entity type to the records they follow, worked out again on each read.
 */

/** The system scope's code, sent as the pick and starred as the favorite. */
export const MY_FOLLOWS = 'MY_FOLLOWS';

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
  /** What they starred (a scope, My Follows, or every record), whatever is in force now. */
  favorite: { scopeId: string | null; systemScope?: string | null; everyRecord: boolean } | null;
  inForce: Array<{
    id: string;
    scopeCode: string;
    scopeName: string;
    system?: boolean;
    domainCodes: string[];
    /** A system scope's records kept, by entity type. */
    recordCounts?: Array<{ domainCode: string; count: number }>;
  }>;
  gaps: Array<{ scopeName: string; domainCode: string; filterName: string }>;
  options: ViewScope[];
  /** Scopes every person has: My Follows. */
  systemScopes?: Array<{ code: string; name: string; description: string }>;
}

const SCOPE_FIELDS = `id clientId scopeCode scopeName description displayOrder isActive
  populations { domainCode filterId filterName populationCode certified }`;

const MY_FIELDS = `clientId source everyRecord
  favorite { scopeId systemScope everyRecord }
  inForce { id scopeCode scopeName system domainCodes recordCounts { domainCode count } }
  gaps { scopeName domainCode filterName }
  options { ${SCOPE_FIELDS} }
  systemScopes { code name description }`;

export const MY_VIEW_SCOPE_QUERY = `query MyViewScope { myViewScope { ${MY_FIELDS} } }`;

export const SET_FAVORITE_VIEW_SCOPE_MUTATION = `
  mutation SetFavoriteViewScope($scopeId: ID, $systemScope: String, $everyRecord: Boolean) {
    setFavoriteViewScope(scopeId: $scopeId, systemScope: $systemScope, everyRecord: $everyRecord) { ${MY_FIELDS} }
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
 * The row the picker marks as in force: ALL, MY_FOLLOWS, one scope's id, or
 * null when the roles' defaults put several scopes in force at once (no single row).
 */
export function pickerValue(my: MyViewScope | null): string | null {
  if (!my || my.everyRecord) return 'ALL';
  return my.inForce.length === 1 ? my.inForce[0].id : null;
}

/** The row the person starred: ALL, MY_FOLLOWS, a scope's id, or null for no favorite. */
export function favoriteValue(my: MyViewScope | null): string | null {
  if (!my?.favorite) return null;
  if (my.favorite.systemScope) return my.favorite.systemScope;
  return my.favorite.everyRecord || !my.favorite.scopeId ? 'ALL' : my.favorite.scopeId;
}

/** What the favorite mutation is sent to star a picker row. */
export function favoriteVariables(value: string): { everyRecord?: boolean; systemScope?: string; scopeId?: string } {
  if (value === 'ALL') return { everyRecord: true };
  if (value === MY_FOLLOWS) return { systemScope: MY_FOLLOWS };
  return { scopeId: value };
}

/**
 * What My Follows keeps, in words, such as "1 deal, 4 funds and 23 positions",
 * from the counts of the scope in force. Null when it is not in force.
 */
export function followedSummary(my: MyViewScope | null, typeName: (domainCode: string, count: number) => string = defaultTypeName): string | null {
  const follows = my?.inForce.find((s) => s.id === MY_FOLLOWS);
  if (!follows) return null;
  const parts = (follows.recordCounts ?? []).filter((c) => c.count > 0).map((c) => `${c.count} ${typeName(c.domainCode, c.count)}`);
  if (!parts.length) return 'You follow no records yet, so My Follows narrows no list.';
  const listed = parts.length === 1 ? parts[0] : `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}`;
  return `My Follows keeps ${listed}. Lists of other types show every record.`;
}

/** Short names written in capitals, kept so in a type's name: NAV statement, CLO tranche. */
const ACRONYMS = new Set(['NAV', 'CLO', 'ABF', 'LP', 'GP', 'FX', 'SPV']);

function defaultTypeName(domainCode: string, count: number): string {
  const name = domainCode.split('_').map((word) => (ACRONYMS.has(word) ? word : word.toLowerCase())).join(' ');
  return count === 1 ? name : `${name}s`;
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
  const follows = raw.scopes.some((s: any) => s.id === MY_FOLLOWS)
    ? 'My Follows keeps the records they follow, and the records under one they follow with the records under it. '
    : '';
  return `\n\n## This person's view scope\n`
    + `Their lists of ${types.join(', ')} show ${names} only (Scope in the top bar). `
    + follows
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

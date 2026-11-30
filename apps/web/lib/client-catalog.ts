/**
 * One client's catalog as the Clients, Users & Roles screen shows it: a tree
 * of entity types, their sections and their fields, with what the client calls
 * each and what it turned off. The database holds and applies all of it
 * (docs/ALIASES.md, "Per client"); this is how the screen reads it.
 */

export interface ClientTypeAlias {
  id: string;
  label: string;
  /** True for a shared alias every client reads; false for this client's own. */
  shared: boolean;
}

export interface TreeField {
  attributeId: string;
  attributeCode: string;
  catalogName: string;
  /** What the client calls the field, when it has its own name. */
  displayName: string | null;
  sectionName: string;
  sortOrder: number;
  isRequired: boolean;
  isDerived: boolean;
  /** False when the catalog hides the field for every client. */
  catalogIsVisible: boolean;
  /** True when this client hides it. */
  hidden: boolean;
}

export interface TreeType {
  domainCode: string;
  catalogName: string;
  displayName: string | null;
  /** The client turned the whole type off. */
  hidden: boolean;
  catalogIsActive: boolean;
  clientOwned: boolean;
  /** False when a curated client's modules do not include the type. */
  inModules: boolean;
  groupCode: string | null;
  groupName: string | null;
  groupOrder: number;
  displayOrder: number;
  parentDomainCode: string | null;
  fieldCount: number;
  hiddenFieldCount: number;
  renamedFieldCount: number;
  /** False until the type is opened: the whole tree leaves sections and fields out. */
  fieldsLoaded: boolean;
  aliases: ClientTypeAlias[];
  sections: Array<{ sectionName: string; displayOrder: number }>;
  fields: TreeField[];
}

export interface CatalogTree {
  clientId: string;
  clientName: string | null;
  canEdit: boolean;
  /** True when the signed-in person's own session is working in this client. */
  sessionClient: boolean;
  types: TreeType[];
}

/** A box that is ticked, clear, or ticked for only part of what is under it. */
export type CheckState = 'on' | 'off' | 'some';

/** The name the client's people see: its own name where it has one. */
export function shownName(item: { displayName: string | null; catalogName: string }): string {
  return item.displayName || item.catalogName;
}

/** Why a field's box cannot be changed, or null when it can. */
export function fieldLock(field: TreeField): string | null {
  if (!field.catalogIsVisible) return 'Hidden for every client';
  if (field.isRequired) return 'Required on every record';
  return null;
}

/** Whether the client's people see the field. */
export function fieldOn(field: TreeField): boolean {
  return field.catalogIsVisible && !field.hidden;
}

/**
 * A type's fields under its sections, in the order the record page shows them:
 * the type's named sections first, then any section a field names that the
 * type has not ordered. A section with no field is left out.
 */
export function sectionsOf(type: Pick<TreeType, 'sections' | 'fields'>): Array<{ sectionName: string; fields: TreeField[] }> {
  const key = (name: string) => name.trim().toLowerCase();
  const order = new Map<string, number>();
  [...type.sections]
    .sort((a, b) => a.displayOrder - b.displayOrder || a.sectionName.localeCompare(b.sectionName))
    .forEach((section, index) => { if (!order.has(key(section.sectionName))) order.set(key(section.sectionName), index); });

  const groups = new Map<string, { sectionName: string; fields: TreeField[] }>();
  for (const field of type.fields) {
    const id = key(field.sectionName);
    const group = groups.get(id) || { sectionName: field.sectionName, fields: [] };
    group.fields.push(field);
    groups.set(id, group);
  }
  return [...groups.entries()]
    .sort(([a, groupA], [b, groupB]) => {
      const first = order.has(a) ? (order.get(a) as number) : Number.MAX_SAFE_INTEGER;
      const second = order.has(b) ? (order.get(b) as number) : Number.MAX_SAFE_INTEGER;
      return first - second || groupA.sectionName.localeCompare(groupB.sectionName);
    })
    .map(([, group]) => ({
      sectionName: group.sectionName,
      fields: [...group.fields].sort((a, b) => a.sortOrder - b.sortOrder || shownName(a).localeCompare(shownName(b))),
    }));
}

/** The box of a section or of a list of fields: over the fields a person can change. */
export function fieldsState(fields: readonly TreeField[]): CheckState {
  const free = fields.filter((field) => !fieldLock(field));
  const pool = free.length > 0 ? free : fields;
  const on = pool.filter(fieldOn).length;
  if (on === 0) return 'off';
  return on === pool.length ? 'on' : 'some';
}

/** The box of an entity type: off when turned off, partly ticked when some of its fields are hidden. */
export function typeState(type: Pick<TreeType, 'hidden' | 'hiddenFieldCount' | 'fieldsLoaded' | 'fields'>): CheckState {
  if (type.hidden) return 'off';
  const hiddenFields = type.fieldsLoaded ? type.fields.filter((field) => field.hidden).length : type.hiddenFieldCount;
  return hiddenFields > 0 ? 'some' : 'on';
}

/** The fields to change so every changeable field in the list is on, or off. */
export function fieldsToSet(fields: readonly TreeField[], on: boolean): string[] {
  return fields
    .filter((field) => !fieldLock(field) && fieldOn(field) !== on)
    .map((field) => field.attributeId);
}

/** What ticking a partly ticked or clear box does: turn everything on, unless everything already is. */
export function nextOn(state: CheckState): boolean {
  return state !== 'on';
}

/** Entity types under their catalog groups, in catalog order, a child type after its parent. */
export function groupsOf(types: readonly TreeType[]): Array<{ groupCode: string; groupName: string; types: Array<TreeType & { depth: number }> }> {
  const groups = new Map<string, { groupCode: string; groupName: string; order: number; types: TreeType[] }>();
  for (const type of types) {
    const code = type.groupCode || '';
    const group = groups.get(code) || { groupCode: code, groupName: type.groupName || 'Other entity types', order: type.groupOrder, types: [] };
    group.types.push(type);
    groups.set(code, group);
  }
  const inOrder = (a: TreeType, b: TreeType) => a.displayOrder - b.displayOrder || shownName(a).localeCompare(shownName(b));
  return [...groups.values()]
    .sort((a, b) => a.order - b.order || a.groupName.localeCompare(b.groupName))
    .map((group) => {
      const codes = new Set(group.types.map((type) => type.domainCode));
      const children = new Map<string, TreeType[]>();
      const roots: TreeType[] = [];
      for (const type of group.types) {
        if (type.parentDomainCode && codes.has(type.parentDomainCode) && type.parentDomainCode !== type.domainCode) {
          children.set(type.parentDomainCode, [...(children.get(type.parentDomainCode) || []), type]);
        } else {
          roots.push(type);
        }
      }
      const ordered: Array<TreeType & { depth: number }> = [];
      const seen = new Set<string>();
      const walk = (type: TreeType, depth: number) => {
        if (seen.has(type.domainCode)) return;
        seen.add(type.domainCode);
        ordered.push({ ...type, depth });
        for (const child of (children.get(type.domainCode) || []).sort(inOrder)) walk(child, depth + 1);
      };
      for (const root of roots.sort(inOrder)) walk(root, 0);
      // A loop of parents has no root; list what is left so no type goes missing.
      for (const type of group.types.sort(inOrder)) walk(type, 0);
      return { groupCode: group.groupCode, groupName: group.groupName, types: ordered };
    });
}

/** Entity types whose name, code, client name or words contain the search. */
export function filterTypes(types: readonly TreeType[], search: string): TreeType[] {
  const words = search.trim().toLowerCase();
  if (!words) return [...types];
  return types.filter((type) =>
    type.catalogName.toLowerCase().includes(words)
    || type.domainCode.toLowerCase().includes(words)
    || (type.displayName || '').toLowerCase().includes(words)
    || type.aliases.some((alias) => alias.label.toLowerCase().includes(words)));
}

/** The tree with one entity type replaced by its newer copy. */
export function withType(tree: CatalogTree, type: TreeType): CatalogTree {
  return { ...tree, types: tree.types.map((item) => (item.domainCode === type.domainCode ? type : item)) };
}

/**
 * Every word import mapping and search match to this type for the client: the
 * name the client gives it, the catalog name, its own words, then the shared
 * ones. The first two are not aliases and cannot be removed.
 */
export function matchedWords(type: Pick<TreeType, 'displayName' | 'catalogName' | 'aliases'>): Array<{ key: string; label: string; kind: 'name' | 'catalog' | 'own' | 'shared'; id?: string }> {
  const words: Array<{ key: string; label: string; kind: 'name' | 'catalog' | 'own' | 'shared'; id?: string }> = [];
  if (type.displayName) words.push({ key: 'name', label: type.displayName, kind: 'name' });
  words.push({ key: 'catalog', label: type.catalogName, kind: 'catalog' });
  // A shared word the client already uses as the type's name is listed once, as the name.
  const named = new Set(words.map((word) => word.label.trim().toLowerCase()));
  for (const alias of type.aliases) {
    if (alias.shared && named.has(alias.label.trim().toLowerCase())) continue;
    words.push({ key: alias.id, label: alias.label, kind: alias.shared ? 'shared' : 'own', id: alias.id });
  }
  return words;
}

/** One line after an entity type's name: how many fields, and how many the client changed. */
export function typeSummary(type: Pick<TreeType, 'fieldCount' | 'hiddenFieldCount' | 'renamedFieldCount' | 'fieldsLoaded' | 'fields'>): string {
  const count = type.fieldsLoaded ? type.fields.length : type.fieldCount;
  const hidden = type.fieldsLoaded ? type.fields.filter((field) => field.hidden).length : type.hiddenFieldCount;
  const renamed = type.fieldsLoaded ? type.fields.filter((field) => field.displayName).length : type.renamedFieldCount;
  const parts = [`${count} field${count === 1 ? '' : 's'}`];
  if (hidden > 0) parts.push(`${hidden} off`);
  if (renamed > 0) parts.push(`${renamed} renamed`);
  return parts.join(' \u00b7 ');
}

/** "12 of 113", "None", or a dash when usage was not counted. */
export function usageLabel(recordsWithValue: number | null | undefined, recordCount: number | null): string {
  if (recordsWithValue === null || recordsWithValue === undefined) return '\u2014';
  if (recordsWithValue === 0) return 'None';
  const count = recordsWithValue.toLocaleString('en-US');
  return recordCount && recordCount > 0 ? `${count} of ${recordCount.toLocaleString('en-US')}` : count;
}

/** The fields that are on, can be turned off, and that no record holds a value in. */
export function unusedFieldIds(fields: readonly TreeField[], usage: ReadonlyMap<string, number> | null): string[] {
  if (!usage) return [];
  return fields
    .filter((field) => fieldOn(field) && !fieldLock(field) && usage.get(field.attributeId) === 0)
    .map((field) => field.attributeId);
}

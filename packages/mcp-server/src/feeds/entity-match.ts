import { compactIdentifier, normalizeName } from '../../../graphql/src/lib/entity-resolution/similarity';
import type { MatchRule } from '../../../graphql/src/lib/entity-resolution/match';
import { describeSuggestion, resolveRecord, type MatchSuggestion } from '../../../graphql/src/lib/entity-resolution/resolve';

/**
 * Match a file row to an existing entity before inserting another one.
 * A row matches an entity in the same domain when any of these agree:
 * the entity code, the entity name, a single-attribute identifier, or a
 * full composite identifier. Codes and identifier values ignore punctuation.
 * Names ignore case, punctuation, and legal suffixes.
 *
 * Pass the file's as-of date and identifier values are taken from the slice
 * that was current on that date. A dated identifier wins over the entity code,
 * so a historical file whose only key was later reused lands on the entity
 * that held the key on the file date.
 *
 * An index belongs to one client. Only that client's records are matched
 * against, offered as choices, or handed back to be written to. Another
 * client's record never enters the index, even if a caller adds it.
 *
 * Record codes are unique within a client, so another client's codes mean
 * nothing here: a new record may take a code another client also uses. A code
 * the caller says is unavailable (reserveCode) is refused with a message that
 * gives no reason.
 *
 * When nothing matches exactly and a match rule names this record type, the
 * row's name is scored against the stored records' names and aliases
 * (resolve.ts). A score at the rule's auto score, well ahead of the next,
 * matches; closer calls come back as ambiguous, with each record's score, for
 * a person to decide.
 *
 * A composite identifier can name a parent as one of its parts
 * (entity_identifier_definitions.parent_domain_codes): the code of the record
 * this one is linked to in that record type. A statement period is its
 * issuer, period end, period type and basis. The part is written
 * parentPart('ISSUER'); a row gives it through its parents, a stored record
 * through its links. A row that gives every part of a required identifier
 * (is_required) and matches no record by it is a new record: it is not matched
 * by its name, which would put a forecast onto the quarter it forecasts.
 */

export interface IdentifierCatalog {
  singles: string[];
  composites: string[][];
  /** Identifiers a new record must give in full. Each is also in singles or composites. */
  required?: string[][];
}

const PARENT_PART = '^';

/** The part of an identifier that is a record's parent of this type, by its code. */
export function parentPart(domainCode: string): string {
  return `${PARENT_PART}${domainCode.trim().toUpperCase()}`;
}

/** The record type a part names when it is a parent; null for a field. */
export function parentDomainOfPart(part: string): string | null {
  return part.startsWith(PARENT_PART) ? part.slice(PARENT_PART.length) : null;
}

export interface IdentifierTerm {
  value: string;
  validFrom: string;
  validTo: string;
}

export interface MatchEntity {
  id: string;
  code: string;
  name: string;
  domainCode: string;
  clientId: string | null;
  active: boolean;
  provisional: boolean;
  identifiers: Map<string, string[]>;
  identifierTerms?: Map<string, IdentifierTerm[]>;
  /** Other names of this record, such as a project name. */
  aliases?: string[];
}

export interface IncomingEntity {
  code: string;
  name: string;
  attributes: Map<string, string>;
  aliases?: string[];
  /** The code of each parent the row names, by the parent's record type. */
  parents?: Map<string, string>;
}

export type MatchVia = 'code' | 'identifier' | 'name' | 'fuzzy';

export type ResolveHit =
  | { kind: 'match'; entity: MatchEntity; via: MatchVia; confidence?: number; matchedOn?: string }
  | { kind: 'ambiguous'; via: MatchVia; entities: MatchEntity[]; message: string; scores?: MatchSuggestion[] }
  | { kind: 'rejected'; message: string }
  | { kind: 'none' };

/** Why a new record cannot take a code. The same words for every cause, so they confirm nothing about records the caller cannot see. */
export function codeUnavailableMessage(code: string): string {
  return `${code} is not available as a record code. Use a different code.`;
}

/**
 * The identifiers of a record type. Each definition lists its parts: field
 * codes, and parentPart(type) for a parent. Pass the required ones as well to
 * have a new record held to them.
 */
export function identifierCatalog(definitions: readonly (readonly string[])[], required: readonly (readonly string[])[] = []): IdentifierCatalog {
  const singles: string[] = [];
  const composites: string[][] = [];
  const seen = new Set<string>();
  const partsOf = (definition: readonly string[]) => [...new Set(definition.map((code) => code.trim().toUpperCase()).filter(Boolean))];
  for (const definition of definitions) {
    const codes = partsOf(definition);
    if (codes.length === 1) {
      // A parent alone identifies nothing: many records share one.
      if (parentDomainOfPart(codes[0]) || seen.has(codes[0])) continue;
      seen.add(codes[0]);
      singles.push(codes[0]);
      continue;
    }
    if (codes.length > 1) composites.push(codes);
  }
  const requiredParts = required.map(partsOf).filter((codes) => codes.length > 0);
  return { singles, composites, ...(requiredParts.length ? { required: requiredParts } : {}) };
}

/** The parts of a record type's identifiers that are fields, not parents. */
export function identifierFields(catalog: IdentifierCatalog): string[] {
  return [...new Set([...catalog.singles, ...catalog.composites.flat()])].filter((code) => !parentDomainOfPart(code));
}

/** The parent record types a record type's identifiers name. */
export function identifierParents(catalog: IdentifierCatalog): string[] {
  return [...new Set(catalog.composites.flat().map(parentDomainOfPart).filter((domain): domain is string => Boolean(domain)))];
}

function attributeValues(attributes: Map<string, string>): Map<string, string[]> {
  const values = new Map<string, string[]>();
  for (const [code, raw] of attributes) {
    const key = code.trim().toUpperCase();
    if (!key || !raw?.trim()) continue;
    const list = values.get(key) || [];
    list.push(raw);
    values.set(key, list);
  }
  return values;
}

/** A row's identifier values: its fields, and the code of each parent it names as that parent's part. */
function keyValues(incoming: IncomingEntity): Map<string, string[]> {
  const values = attributeValues(incoming.attributes);
  for (const [domainCode, raw] of incoming.parents || []) {
    if (!domainCode.trim() || !raw?.trim()) continue;
    values.set(parentPart(domainCode), [raw]);
  }
  return values;
}

/**
 * The parts of each required identifier this row leaves blank. Empty when it
 * gives them all, or when the record type requires none.
 */
export function missingKeyParts(catalog: IdentifierCatalog, incoming: IncomingEntity): string[] {
  if (!catalog.required?.length) return [];
  const values = keyValues(incoming);
  const missing = new Set<string>();
  for (const parts of catalog.required) {
    for (const part of parts) if (!compactValues(values.get(part) || []).length) missing.add(part);
  }
  return [...missing];
}

function compactValues(rawValues: readonly string[]): string[] {
  return [...new Set(rawValues.map((value) => compactIdentifier(value)).filter((value) => value.length >= 2))];
}

function nameKey(value: string): string {
  const key = normalizeName(value);
  return key.length >= 2 ? key : '';
}

function sameLabel(left: string, right: string): boolean {
  const leftName = nameKey(left);
  const rightName = nameKey(right);
  if (leftName && leftName === rightName) return true;
  const leftCode = compactIdentifier(left);
  const rightCode = compactIdentifier(right);
  return leftCode.length >= 2 && leftCode === rightCode;
}

/** When a prior load stored the name as the code, keep the entity that has its own code. */
function soleCodedEntity(entities: MatchEntity[]): MatchEntity | null {
  const coded = entities.filter((entity) => !sameLabel(entity.code, entity.name));
  return coded.length === 1 ? coded[0] : null;
}

function compositeKeys(values: Map<string, string[]>, composite: readonly string[]): string[] {
  let keys = [''];
  for (const code of composite) {
    const parts = compactValues(values.get(code) || []);
    if (!parts.length) return [];
    const next: string[] = [];
    for (const prefix of keys) {
      for (const part of parts) next.push(prefix ? `${prefix}|${part}` : part);
    }
    keys = next.slice(0, 24);
  }
  return keys;
}

/**
 * What the database filters by to find the stored records these rows could
 * match: codes and identifier values as compactIdentifier gives them, and each
 * name, code and alias as the words of its nameKey. The columns that serve them
 * are in supabase/migrations/20261124160000_match_candidate_keys.sql. They only
 * narrow the records read; EntityMatchIndex decides every match.
 */
export function candidateKeys(items: readonly IncomingEntity[], catalog: IdentifierCatalog): { codes: string[]; names: string[][] } {
  // A parent's code names another record; the records linked to it are found through their links.
  const tracked = new Set(identifierFields(catalog));
  const codes = new Set<string>();
  const names = new Map<string, string[]>();
  const addName = (label: string) => {
    const key = nameKey(label);
    if (key) names.set(key, key.split(' '));
  };
  for (const item of items) {
    const code = compactIdentifier(item.code);
    if (code.length >= 2) codes.add(code);
    for (const [attributeCode, rawValues] of attributeValues(item.attributes)) {
      if (!tracked.has(attributeCode)) continue;
      for (const value of compactValues(rawValues)) codes.add(value);
    }
    addName(item.name);
    addName(item.code);
    for (const alias of item.aliases || []) addName(alias);
  }
  return { codes: [...codes], names: [...names.values()] };
}

/**
 * A record whose name is its code is matched through the records of that name
 * (resolveCode prefers the one with a code of its own). These are the names to
 * look those up by, as word lists.
 */
export function twinNameKeys(entities: readonly { code: string; name: string }[]): string[][] {
  const names = new Map<string, string[]>();
  for (const entity of entities) {
    if (!sameLabel(entity.code, entity.name)) continue;
    const key = nameKey(entity.name);
    if (key) names.set(key, key.split(' '));
  }
  return [...names.values()];
}

export class EntityMatchIndex {
  private readonly byId = new Map<string, MatchEntity>();
  private readonly byCode = new Map<string, MatchEntity[]>();
  private readonly byName = new Map<string, MatchEntity[]>();
  private readonly byCodeName = new Map<string, MatchEntity[]>();
  private readonly byIdentifier = new Map<string, MatchEntity[]>();
  private readonly byComposite = new Map<string, MatchEntity[]>();
  /** Codes a new record here may not take. The code is all that is kept. */
  private readonly reservedCodes = new Set<string>();

  constructor(
    private readonly catalog: IdentifierCatalog,
    private readonly domainCode: string,
    private readonly clientId: string,
    /** The match rules that score names of this record type. None: exact matches only. */
    private readonly rules: readonly MatchRule[] = [],
  ) {}

  /** A code a new record here cannot take. */
  reserveCode(code: string): void {
    const key = code.trim();
    if (key) this.reservedCodes.add(key);
  }

  codeReserved(code: string): boolean {
    return this.reservedCodes.has(code.trim());
  }

  add(entity: MatchEntity): void {
    // A record of another client is never matched, offered or written to, and its code does not count here.
    if (entity.clientId !== this.clientId) return;
    if (this.byId.has(entity.id)) return;
    this.byId.set(entity.id, entity);
    this.indexCode(entity, entity.code);
    this.indexName(entity, entity.name);
    for (const alias of entity.aliases || []) this.indexName(entity, alias);
    this.indexIdentifiers(entity, entity.identifiers);
    this.indexIdentifiers(entity, this.termValues(entity));
  }

  absorb(id: string, incoming: IncomingEntity): void {
    const entity = this.byId.get(id);
    if (!entity) return;
    this.indexCode(entity, incoming.code);
    this.indexName(entity, incoming.name);
    for (const alias of incoming.aliases || []) this.indexName(entity, alias);
    const incomingValues = keyValues(incoming);
    for (const [code, rawValues] of incomingValues) {
      if (!this.tracks(code)) continue;
      const list = entity.identifiers.get(code) || [];
      list.push(...rawValues);
      entity.identifiers.set(code, list);
    }
    this.indexIdentifiers(entity, incomingValues);
  }

  resolve(incoming: IncomingEntity, asOf?: string): ResolveHit {
    const hit = this.resolveOwn(incoming, asOf);
    // Nothing of this client's matches, so the row would become a new record. Its code has to be free.
    if (hit.kind === 'none' && this.codeReserved(incoming.code)) {
      return { kind: 'rejected', message: codeUnavailableMessage(incoming.code) };
    }
    return hit;
  }

  private resolveOwn(incoming: IncomingEntity, asOf?: string): ResolveHit {
    const values = keyValues(incoming);
    if (asOf) {
      const dated = this.collectIdentifiers(incoming.code, values, asOf, true);
      if (dated.length) {
        const chosen = this.choose(dated, 'identifier', incoming.code);
        if (chosen) return chosen;
      }
    }

    const codeHit = this.resolveCode(incoming.code);
    if (codeHit) return codeHit;

    const identified = this.collectIdentifiers(incoming.code, values, asOf, false);
    if (identified.length) {
      const chosen = this.choose(identified, 'identifier', incoming.code);
      if (chosen) return chosen;
    }

    // The row gives the whole of a key its type requires, and no record has that key: it is a new record.
    if (this.catalog.required?.length && !missingKeyParts(this.catalog, incoming).length) return { kind: 'none' };

    const named = this.collectNames(incoming);
    if (named.length) return this.choose(named, 'name', incoming.code) || { kind: 'none' };
    return this.resolveScored(incoming, values);
  }

  /** Nothing matched exactly: the row's name scored against the stored records of this type. */
  private resolveScored(incoming: IncomingEntity, values: Map<string, string[]>): ResolveHit {
    if (!this.rules.length) return { kind: 'none' };
    const name = nameKey(incoming.name);
    // A row with only a code has no name to score.
    if (!name || name === nameKey(incoming.code)) return { kind: 'none' };
    const stored = [...this.byId.values()].filter((entity) => this.matchable(entity) && !entity.provisional);
    if (!stored.length) return { kind: 'none' };
    const identifiers: Record<string, string> = {};
    for (const code of this.catalog.singles) {
      const value = (values.get(code) || [])[0];
      if (value) identifiers[code] = value;
    }
    const result = resolveRecord(
      { text: incoming.name, identifiers, identifierCodes: this.catalog.singles },
      stored.map((entity) => ({
        id: entity.id,
        code: entity.code,
        name: entity.name,
        aliases: entity.aliases || [],
        identifiers: Object.fromEntries(this.catalog.singles.flatMap((code) => {
          const value = (entity.identifiers.get(code) || [])[0] ?? (entity.identifierTerms?.get(code) || [])[0]?.value;
          return value ? [[code, value]] : [];
        })),
      })),
      this.rules,
    );
    const byId = new Map(stored.map((entity) => [entity.id, entity]));
    if (result.kind === 'match' && result.matchedBy === 'fuzzy') {
      const entity = byId.get(result.id);
      if (entity) return { kind: 'match', entity, via: 'fuzzy', confidence: result.confidence, matchedOn: result.matchedOn };
    }
    if (result.kind === 'suggest' && result.suggestions.length) {
      const entities = result.suggestions.map((suggestion) => byId.get(suggestion.id)).filter((entity): entity is MatchEntity => Boolean(entity));
      if (entities.length) {
        return {
          kind: 'ambiguous',
          via: 'fuzzy',
          entities,
          scores: result.suggestions,
          message: `${incoming.name || incoming.code} is close to ${result.suggestions.map(describeSuggestion).join('; ')}. Use one of them or create a new record.`,
        };
      }
    }
    return { kind: 'none' };
  }

  private tracks(code: string): boolean {
    if (this.catalog.singles.includes(code)) return true;
    return this.catalog.composites.some((composite) => composite.includes(code));
  }

  private matchable(entity: MatchEntity): boolean {
    return entity.active
      && entity.domainCode === this.domainCode
      && entity.clientId === this.clientId;
  }

  private push(index: Map<string, MatchEntity[]>, key: string, entity: MatchEntity): void {
    if (!key) return;
    const list = index.get(key) || [];
    if (!list.some((item) => item.id === entity.id)) list.push(entity);
    index.set(key, list);
  }

  private indexCode(entity: MatchEntity, code: string): void {
    this.push(this.byCode, compactIdentifier(code), entity);
    this.push(this.byCodeName, nameKey(code), entity);
  }

  private indexName(entity: MatchEntity, name: string): void {
    this.push(this.byName, nameKey(name), entity);
  }

  private termValues(entity: MatchEntity): Map<string, string[]> {
    const values = new Map<string, string[]>();
    for (const [code, terms] of entity.identifierTerms || []) {
      values.set(code, terms.map((term) => term.value));
    }
    return values;
  }

  /** True when a dated slice covers the value. Null when this entity has no slices for the attribute. */
  private termCovers(entity: MatchEntity, code: string, compactValue: string, asOf?: string): boolean | null {
    const terms = entity.identifierTerms?.get(code);
    if (!terms?.length) return null;
    if (!asOf) return true;
    return terms.some((term) => compactIdentifier(term.value) === compactValue && term.validFrom <= asOf && term.validTo >= asOf);
  }

  private hasTerm(code: string, compactValue: string): boolean {
    const entities = this.byIdentifier.get(`${code}|${compactValue}`) || [];
    return entities.some((entity) => (entity.identifierTerms?.get(code) || []).some((term) => compactIdentifier(term.value) === compactValue));
  }

  private identifierActive(entity: MatchEntity, code: string, compactValue: string, asOf: string | undefined, datedOnly: boolean): boolean {
    const covered = this.termCovers(entity, code, compactValue, asOf);
    if (datedOnly) return covered === true;
    return covered !== false;
  }

  private indexIdentifiers(entity: MatchEntity, values: Map<string, string[]>): void {
    for (const code of this.catalog.singles) {
      for (const value of compactValues(values.get(code) || [])) {
        this.push(this.byIdentifier, `${code}|${value}`, entity);
      }
    }
    this.catalog.composites.forEach((composite, index) => {
      for (const key of compositeKeys(values, composite)) {
        this.push(this.byComposite, `${index}|${key}`, entity);
      }
    });
  }

  private resolveCode(code: string): ResolveHit | null {
    const key = compactIdentifier(code);
    if (key.length < 2) return null;
    const hits = this.byCode.get(key) || [];
    if (!hits.length) return null;
    const exact = hits.filter((entity) => entity.code.trim().toLowerCase() === code.trim().toLowerCase());
    const pool = exact.length ? exact : hits;
    if (pool.length > 1) {
      return {
        kind: 'ambiguous',
        via: 'code',
        entities: pool,
        message: `${code} matches ${pool.length} entity codes.`,
      };
    }
    const entity = pool[0];
    if (!entity.active) return { kind: 'rejected', message: `${code} matches inactive ${entity.code}` };
    if (entity.domainCode !== this.domainCode) {
      return { kind: 'rejected', message: `${code} already exists as ${entity.domainCode}, not ${this.domainCode}` };
    }
    // A previous load stored the name in the code column. Prefer the entity that already had its own code.
    if (sameLabel(entity.code, entity.name)) {
      const named = this.collectNames({ code: entity.name, name: entity.name, attributes: new Map() });
      const preferred = soleCodedEntity(named);
      if (preferred) return { kind: 'match', entity: preferred, via: 'name' };
    }
    return { kind: 'match', entity, via: 'code' };
  }

  private collectIdentifiers(code: string, values: Map<string, string[]>, asOf?: string, datedOnly = false): MatchEntity[] {
    const found: MatchEntity[] = [];
    const add = (entities: readonly MatchEntity[] | undefined) => {
      for (const entity of entities || []) {
        if (this.matchable(entity) && !found.some((item) => item.id === entity.id)) found.push(entity);
      }
    };
    const holdersFor = (attributeCode: string, value: string) => (this.byIdentifier.get(`${attributeCode}|${value}`) || [])
      .filter((entity) => this.matchable(entity) && this.identifierActive(entity, attributeCode, value, asOf, datedOnly));
    const codeKey = compactIdentifier(code);
    for (const attributeCode of this.catalog.singles) {
      for (const value of compactValues(values.get(attributeCode) || [])) {
        const holders = holdersFor(attributeCode, value);
        if (holders.length) add(holders);
        if (!datedOnly && holders.length === 0 && (!asOf || !this.hasTerm(attributeCode, value))) {
          add((this.byCode.get(value) || []).filter((entity) => this.matchable(entity)));
        }
      }
      if (codeKey.length >= 2) add(holdersFor(attributeCode, codeKey));
    }
    this.catalog.composites.forEach((composite, index) => {
      for (const key of compositeKeys(values, composite)) {
        const parts = key.split('|');
        add((this.byComposite.get(`${index}|${key}`) || []).filter((entity) => (
          this.matchable(entity)
          && composite.every((attributeCode, partIndex) => this.identifierActive(entity, attributeCode, parts[partIndex], asOf, datedOnly))
        )));
      }
    });
    return found;
  }

  private collectNames(incoming: IncomingEntity): MatchEntity[] {
    const found: MatchEntity[] = [];
    const add = (entities: readonly MatchEntity[] | undefined) => {
      for (const entity of entities || []) {
        if (this.matchable(entity) && !found.some((item) => item.id === entity.id)) found.push(entity);
      }
    };
    const name = nameKey(incoming.name);
    const code = nameKey(incoming.code);
    if (name) {
      add(this.byName.get(name));
      add(this.byCodeName.get(name));
    }
    if (code && code !== name) add(this.byName.get(code));
    for (const alias of incoming.aliases || []) {
      const key = nameKey(alias);
      if (key && key !== name) add(this.byName.get(key));
    }
    return found;
  }

  private choose(entities: MatchEntity[], via: 'identifier' | 'name', code: string): ResolveHit | null {
    if (entities.length === 1) return { kind: 'match', entity: entities[0], via };
    const preferred = soleCodedEntity(entities);
    if (preferred) return { kind: 'match', entity: preferred, via };
    const labels = entities.slice(0, 5).map((entity) => entity.code).join(', ');
    return {
      kind: 'ambiguous',
      via,
      entities,
      message: `${code} matches ${entities.length} ${this.domainCode} records (${labels}).`,
    };
  }
}

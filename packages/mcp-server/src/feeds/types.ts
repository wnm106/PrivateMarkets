import type { MatchSuggestion } from '../../../graphql/src/lib/entity-resolution/resolve';

import type { ValueFormat } from '@tapestrai/graphql/src/lib/attribute-values';
import type { AbsenceScope } from './absence';
export type FeedColumnRole = 'identity' | 'name' | 'alias' | 'attribute' | 'parent_key';

export interface FeedAttributeColumn {
  column: string;
  attributeCode: string;
  /**
   * Store only a value on the attribute's reference list (by code, label or synonym). Off-list text is
   * refused, not stored as typed. For a classification such as a borrower's industry.
   */
  onlyListed?: boolean;
}

export interface FeedParentColumn {
  /** Column on this row whose value is the parent domain's identity code. */
  column: string;
  parentDomainCode: string;
  /**
   * The parent is already in the system. Load order does not wait for it,
   * and the loader resolves the code from stored entities.
   */
  existing?: boolean;
  /**
   * The relationship type that stores the link, when more than one connects the two entity types.
   * Absent means the loader chooses: the type that makes the parent required, if there is one.
   */
  relationshipCode?: string;
}

export interface FeedAliasColumn {
  column: string;
  aliasCode: string;
}

export interface FeedDomainSpec {
  domainCode: string;
  templateCode: string;
  identityColumn: string;
  nameColumn: string;
  attributes: FeedAttributeColumn[];
  parents: FeedParentColumn[];
  /** Other names of the same record, such as a project name for a borrower. */
  aliasColumns?: FeedAliasColumn[];
}

/**
 * A column map for one source. Parent dependencies live on each domain's
 * `parents` list. Load order is derived from those edges; relationship
 * catalog direction is only used when writing the relationship row.
 */
export type TransformKind = 'none' | 'trim' | 'number' | 'percent' | 'date' | 'uppercase' | 'lowercase' | 'list' | 'replace';

export interface ColumnTransform {
  kind: TransformKind;
  find?: string;
  replaceWith?: string;
  /** Source text replaced before the transform runs. `to` is the value that gets stored. */
  values?: { from: string; to: string }[];
}

export interface FeedMap {
  mapCode: string;
  sourceCode: string;
  name: string;
  description: string;
  asOfHintColumn?: string;
  /** Column whose values are source codes. A blank cell uses the file source. */
  sourceHintColumn?: string;
  rowFilter?: { column: string; equals: string };
  domains: FeedDomainSpec[];
  /** Per source column. Absent means the loader applies its built-in coercions. */
  transforms?: Record<string, ColumnTransform>;
  /**
   * How the file writes numbers and dates (decimal mark, date order). Absent means US style,
   * with any value that could be read both ways reported for review.
   */
  valueFormat?: ValueFormat;
  /**
   * What this map's files are complete for (docs/LOAD_ABSENCE.md). Left out, the loader reads the
   * saved map's absence_scope; a map with neither is complete for nothing.
   */
  absence?: AbsenceScope;
}

/**
 * Where a value sits on a page of the original document. Points, measured from
 * the top left of the page. `precision` says how tight the box is: the value
 * itself, the row it is in, or only the table that holds it.
 */
export interface CellLocation {
  page: number;
  x: number;
  y: number;
  w: number;
  h: number;
  precision: 'cell' | 'row' | 'table';
}

export interface PageSize {
  page: number;
  width: number;
  height: number;
}

export interface ParsedTable {
  headers: string[];
  rows: Record<string, string>[];
  /** 1-based row of the file that held the headers, when it was not the first. */
  headerRow?: number;
  /** Text rows found above the header (title, period, account), one line per row. */
  preamble?: string[];
  /** Same shape as `rows` by `headers`. Present for tables read from a document. */
  locations?: (CellLocation | null)[][];
  pages?: PageSize[];
}

export interface NormalizationHit {
  attributeCode: string;
  listCode: string;
  input: string;
  canonicalCode: string | null;
  canonicalLabel: string | null;
  matchType: 'exact_code' | 'exact_label' | 'synonym' | 'unmapped';
  /** For a value not on the list: the closest values on it, for a person to accept. Never stored on their own. */
  suggestions?: MatchSuggestion[];
}

export interface DomainPreview {
  domainCode: string;
  templateCode: string;
  identityColumn: string;
  nameColumn: string;
  distinctEntities: number;
  attributeColumns: { column: string; attributeCode: string }[];
  parentColumns: { column: string; parentDomainCode: string; relationshipCode: string | null }[];
}

export interface FeedPreview {
  mapCode: string;
  sourceCode: string;
  fileName: string;
  rowCount: number;
  headers: string[];
  loadWaves: string[][];
  domains: DomainPreview[];
  unmappedColumns: string[];
  contextColumns: { column: string; purpose: string }[];
  suggestedAsOfDate: string | null;
  normalizations: NormalizationHit[];
  warnings: string[];
}

export interface DomainLoadStats {
  domainCode: string;
  distinctEntities: number;
  created: number;
  matched: number;
  failed: number;
  errors: string[];
}

export interface LoadReject {
  kind: 'record' | 'value' | 'link';
  domainCode: string;
  entityCode: string;
  attributeCode?: string;
  value?: string;
  message: string;
  /** Row in the source table, starting at 0, and the column it came from. */
  row?: number;
  column?: string;
  /**
   * For a value off its list or naming no record: what it is closest to, best first. Accepting one stores the
   * value as a synonym of the list value, or as an alias of the record, so the next file matches it exactly.
   */
  suggestions?: MatchSuggestion[];
  /** What the suggestions are: values on a list, or records of a type. */
  suggestionTarget?: { kind: 'list'; listCode: string } | { kind: 'record'; domainCode: string };
}

/** A value or row matched on something other than its id, code or exact name: an alias, an identifier, or a scored name. */
export interface LoadMatchNote {
  kind: 'record' | 'reference';
  domainCode: string;
  entityCode: string;
  attributeCode?: string;
  value: string;
  matchedBy: 'alias' | 'identifier' | 'fuzzy';
  targetId: string;
  targetName: string;
  /** 0 to 100. 100 for an alias or identifier. */
  confidence: number;
  matchedOn: string;
}

export interface ResolutionCandidate {
  id: string;
  code: string;
  name: string;
  /** When the row was matched on a scored name: how close this record is, 0 to 100, and the wording scored. */
  confidence?: number;
  matchedOn?: string;
}

/** A file row that matches more than one stored entity. The load waits for a decision. */
export interface EntityResolution {
  domainCode: string;
  fileCode: string;
  fileName: string;
  asOf: string;
  via: 'code' | 'identifier' | 'name' | 'fuzzy';
  message: string;
  candidates: ResolutionCandidate[];
  identifiers: { attributeCode: string; value: string }[];
}

export interface EntityResolutionDecision {
  domainCode: string;
  fileCode: string;
  action: 'map' | 'create' | 'ignore';
  /** Required when action is map. One of the candidate ids. */
  entityId?: string;
}

export interface FeedLoadResult {
  mapCode: string;
  sourceCode: string;
  asOfDate: string;
  fileName: string;
  rowCount: number;
  loadWaves: string[][];
  domains: DomainLoadStats[];
  relationships: { created: number; matched: number; failed: number };
  attributes: { created: number; updated: number; unchanged: number };
  normalizations: NormalizationHit[];
  warnings: string[];
  errors: string[];
  /** True when nothing was written. The counts say what a real load would do. */
  dryRun?: boolean;
  /** Rows or values that were skipped or refused, capped at 500. */
  rejects?: LoadReject[];
  rejectCount?: number;
  resolutions: EntityResolution[];
  /** Values and rows matched on an alias, an identifier or a scored name rather than exactly, capped at 500. */
  matched?: LoadMatchNote[];
  /**
   * Records in the map's scope that the file leaves out. closed: closed by this load (or, on a dry
   * run, that it would close); held: left open because a guardrail tripped; kept: a person kept open.
   */
  absence?: { absent: number; closed: number; kept: number; held: number; reopened: number; guardrails: string[] };
}

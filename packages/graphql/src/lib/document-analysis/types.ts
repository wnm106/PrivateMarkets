/**
 * Document analysis: a document type's framework (the canonical fields its
 * documents are read into, and the rubric they are scored on), a client's
 * playbook (its house targets and risk appetite), the fields read from one
 * document, and what is worked out from them. See docs/DOCUMENT_ANALYSIS.md.
 *
 * Everything here is data: the credit agreement framework is a seeded row in
 * docs.frameworks, the house playbook a seeded row in docs.playbooks that a
 * client's own row wins over. The engine below reads any framework the same way.
 */

export type FieldType =
  | 'boolean'
  | 'number'
  | 'usd'
  | 'bps'
  | 'pct'
  | 'multiple'
  | 'months'
  | 'days'
  | 'date'
  | 'enum'
  | 'list'
  | 'text'
  | 'basket'
  | 'schedule';

export interface FieldOption {
  code: string;
  label: string;
  /** What the option means, for the model reading the document and for a person. */
  description?: string;
}

export interface FrameworkField {
  code: string;
  domain: string;
  label: string;
  type: FieldType;
  /** What to look for and how to normalize it. Given to the model as is. */
  guidance: string;
  /** For enum and list. */
  options?: FieldOption[];
  /** Which way is better for the lender: a higher number, a lower one, or neither. */
  better?: 'higher' | 'lower' | null;
  /** A change this large, as a share of the old value, is material when the rubric does not decide. */
  materialChange?: number | null;
  /** Words that find the clauses holding this field. */
  keywords?: string[];
}

export interface FrameworkDomain {
  code: string;
  label: string;
  description: string;
  /** Template topic codes whose passages hold this domain's fields. */
  topics?: string[];
  /** Words that find this domain's clauses, beyond its fields' own. */
  keywords?: string[];
}

/** A test on the fields. The one interpreter is evaluateCondition in conditions.ts. */
export type Condition =
  | { all: Condition[] }
  | { any: Condition[] }
  | { not: Condition }
  | FieldTest;

export type FieldOp = 'eq' | 'ne' | 'in' | 'notIn' | 'lt' | 'lte' | 'gt' | 'gte' | 'present' | 'missing' | 'isTrue' | 'isFalse';

export interface FieldTest {
  /** A field code, with a dotted path into a basket (incremental_free_clear.growerPctEbitda). */
  field: string;
  /** A figure worked out from the field rather than the field itself. */
  measure?: 'xEbitda' | 'capacityUsd';
  op: FieldOp;
  value?: string | number | boolean | Array<string | number>;
}

export type Tier = 'STRONG' | 'MARKET' | 'WEAK' | 'ABSENT';

export interface CriterionTier {
  tier: Exclude<Tier, 'ABSENT'>;
  /** What this tier means, in the rubric's words. */
  label: string;
  /** Left out on the last tier: it is what is left. */
  when?: Condition;
}

export interface Criterion {
  code: string;
  pillar: string;
  label: string;
  maxPoints: number;
  /** The fields the criterion reads. When none of them was found, the criterion is ABSENT. */
  fields: string[];
  /** Tried in order; the first whose test passes is the tier. */
  tiers: CriterionTier[];
}

export interface Pillar {
  code: string;
  label: string;
  description: string;
}

export interface HardCap {
  code: string;
  label: string;
  /** The total cannot be above this when the cap applies. */
  cap: number;
  when: Condition;
}

export interface LeakageConfig {
  /** Basket fields whose day-one capacity adds up to the leakage. */
  baskets: Array<{ field: string; label: string }>;
  /** A field holding EBITDA as the agreement states it at closing. */
  closingEbitdaField?: string | null;
  /** The statement line read from the borrower's financials for LTM EBITDA. */
  statementLine?: string | null;
}

export interface FrameworkDefinition {
  domains: FrameworkDomain[];
  fields: FrameworkField[];
  pillars: Pillar[];
  criteria: Criterion[];
  hardCaps: HardCap[];
  leakage: LeakageConfig;
  /** Read every new document of the type as soon as it has been read into passages. */
  autoAnalyze?: boolean;
  /** Said to the model before anything else. */
  instructions?: string;
}

export interface Band {
  /** Up to and including this figure. Null for the last band. */
  max: number | null;
  code: string;
  label: string;
}

export interface PlaybookSettings {
  /** Share of a criterion's points each tier earns. */
  tierShares: Record<Tier, number>;
  /** Downside variance bands: none, minor, material, severe. */
  riskBands: Band[];
  /** Day-one leakage bands, in turns of EBITDA. */
  leakageBands: Band[];
  /** A clause whose shortfall against the house, as a share of its points, is at least this is a Material Drift. */
  materialShortfall: number;
  /** A changed figure the rubric scores the same is material when it moved by this share of the old value. */
  materialChange: number;
}

export interface PlaybookDefinition {
  /** The tier the house expects, by criterion code. */
  targets: Record<string, Exclude<Tier, 'ABSENT'>>;
  settings: PlaybookSettings;
}

export interface Framework {
  id: string;
  clientId: string | null;
  typeId: string;
  typeCode: string | null;
  code: string;
  name: string;
  version: number;
  status: string;
  definition: FrameworkDefinition;
  publishedAt: string | null;
}

export interface Playbook {
  id: string;
  clientId: string | null;
  typeId: string;
  name: string;
  version: number;
  status: string;
  definition: PlaybookDefinition;
  publishedAt: string | null;
}

// ---------------------------------------------------------------------------
// Fields read from a document
// ---------------------------------------------------------------------------

export interface Basket {
  fixedUsd: number | null;
  growerPctEbitda: number | null;
  /** How the fixed and grower amounts combine. */
  testType: 'GREATER_OF' | 'LESSER_OF' | 'FIXED' | 'GROWER' | 'RATIO' | 'UNLIMITED' | null;
  /** A leverage level the basket may be used at or below, in turns. */
  leverageCondition: number | null;
  reclassificationAllowed: boolean | null;
}

export interface ScheduleStep {
  period: string;
  value: number;
}

export type FieldValue = string | number | boolean | string[] | Basket | ScheduleStep[] | null;

/**
 * FOUND: the document says. ABSENT: the document has no such provision.
 * NOT_ADDRESSED: an amendment or side letter that does not touch the field.
 * UNCLEAR: the words are there but do not settle it.
 */
export type FieldStatus = 'FOUND' | 'ABSENT' | 'NOT_ADDRESSED' | 'UNCLEAR';

export interface Citation {
  chunkId: string | null;
  charStart: number | null;
  charEnd: number | null;
  page: number | null;
  section: string | null;
  quote: string;
  /** The quote was found word for word in the passage it names. */
  verified: boolean;
}

export interface ExtractedField {
  id?: string;
  fieldCode: string;
  status: FieldStatus;
  value: FieldValue;
  note: string | null;
  confidence: number | null;
  citations: Citation[];
  /** Defined terms the clause leans on, followed to their own definitions: "Consolidated EBITDA > Permitted Acquisition". */
  definitions: string[];
  source: 'MODEL' | 'PERSON';
  recordedAt?: string | null;
  recordedBy?: string | null;
}

/** A field as the state of the agreement has it, with the document it comes from. */
export interface EffectiveField extends ExtractedField {
  documentId: string;
  documentTitle: string;
  memberRole: string | null;
  effectiveDate: string | null;
}

export type FieldMap = Record<string, ExtractedField | EffectiveField>;

// ---------------------------------------------------------------------------
// Scores
// ---------------------------------------------------------------------------

export interface EbitdaReference {
  value: number | null;
  source: 'FINANCIALS' | 'AGREEMENT' | 'IMPLIED' | 'NONE';
  /** Where it came from, in words. */
  detail: string;
}

export interface CriterionScore {
  code: string;
  pillar: string;
  label: string;
  tier: Tier;
  tierLabel: string;
  points: number;
  maxPoints: number;
  houseTier: Exclude<Tier, 'ABSENT'> | null;
  housePoints: number | null;
  /** (deal - house) / max: below zero is short of the house. */
  variance: number | null;
  /** (house - deal) / max when above zero. */
  shortfall: number;
  materialDrift: boolean;
  /** Each tier's test, and whether it passed, in order: why this tier and not the one above. */
  reasons: string[];
  fields: string[];
}

export interface PillarScore {
  code: string;
  label: string;
  points: number;
  maxPoints: number;
  housePoints: number;
}

export interface CapApplied {
  code: string;
  label: string;
  cap: number;
  /** Lowered the total. A cap can apply and still be above the score. */
  binding: boolean;
  reasons: string[];
}

export interface LeakageLine {
  field: string;
  label: string;
  /** Null when it is unlimited or cannot be sized. */
  capacityUsd: number | null;
  unlimited: boolean;
  /** The agreement's words did not size it, so it is left out of the total. */
  unknown: boolean;
  how: string;
}

export interface Leakage {
  lines: LeakageLine[];
  /** The lines that could be sized. */
  totalUsd: number | null;
  ebitda: EbitdaReference;
  multiple: number | null;
  /** A line is unlimited: the multiple has no ceiling. */
  unlimited: boolean;
  /** A line could not be sized, so the total is a floor. */
  incomplete: boolean;
  band: Band | null;
}

export interface Scorecard {
  frameworkId: string;
  frameworkVersion: number;
  playbookId: string | null;
  playbookVersion: number | null;
  rawScore: number;
  score: number;
  maxScore: number;
  caps: CapApplied[];
  pillars: PillarScore[];
  criteria: CriterionScore[];
  houseScore: number;
  /** Signed: deal less house, over every criterion. */
  netVariance: number;
  /** Only where the deal is short of the house. */
  riskVariance: number;
  riskBand: Band | null;
  materialDrifts: number;
  leakage: Leakage;
  fieldsFound: number;
  fieldsTotal: number;
}

export type VarianceClass = 'EXACT_MATCH' | 'FAVORABLE' | 'MINOR_DEVIATION' | 'MATERIAL_DRIFT';

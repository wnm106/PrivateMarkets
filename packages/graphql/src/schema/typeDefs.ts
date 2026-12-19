// Auto-generated inlined schema for edge runtime compatibility
export const typeDefs = `

# File: common.graphql
# Scalar Types
scalar Date
scalar DateTime
scalar JSON
scalar UUID

# Enums
enum SourceType {
  VENDOR
  INTERNAL
  MANUAL
  CALCULATED
}

enum DQRuleType {
  COMPLETENESS
  VALIDITY
  CONSISTENCY
  TIMELINESS
  UNIQUENESS
}

enum DQSeverity {
  CRITICAL
  HIGH
  MEDIUM
  LOW
}

enum DQExceptionStatus {
  OPEN
  IN_REVIEW
  RESOLVED
  WAIVED
  FALSE_POSITIVE
}

# Common Types
type PageInfo {
  hasNextPage: Boolean!
  hasPreviousPage: Boolean!
  startCursor: String
  endCursor: String
}

input PaginationInput {
  first: Int
  after: String
  last: Int
  before: String
}

type MutationError {
  field: String
  message: String!
  code: String!
}

# A report template: a definition the report engine interprets (docs/REPORT_BUILDER.md).
type ReportTemplate {
  id: ID!
  code: String!
  name: String!
  description: String
  domainCode: String!
  exposedDomains: [String!]!
  canvas: String!
  version: Int!
  definition: JSON!
  draft: JSON
  draftUpdatedAt: DateTime
  isActive: Boolean!
  isShared: Boolean!
  canDesign: Boolean!
  updatedAt: DateTime
}

type ReportTemplateResult {
  template: ReportTemplate
  errors: [MutationError!]!
}

# One run of a report template for one record, kept with the dates it read at.
type ReportRun {
  id: ID!
  templateId: ID!
  templateVersion: Int!
  engineVersion: String!
  entityId: ID!
  asOfDate: Date!
  knowledgeAt: DateTime!
  status: String!
  pageCount: Int
  figureCount: Int
  checks: JSON!
  problems: JSON!
  hasFile: Boolean!
  "The files the run kept: pdf, and pptx for a deck."
  formats: [String!]!
  fileBytes: Int
  errorMessage: String
  createdAt: DateTime!
  createdByLabel: String
}

input CreateReportTemplateInput {
  name: String!
  "Capital letters, digits and _, starting with a letter. Unique for the client."
  code: String!
  "The record type: taken from the example when copying one."
  domainCode: String
  "BLANK_DOCUMENT, BLANK_DECK, or a shipped template's code (lib/report-engine/starters.ts)."
  starter: String!
}

# Temporal Types
type TemporalValue {
  value: String
  validFrom: Date!
  validTo: Date!
  systemFrom: DateTime!
  systemTo: DateTime!
  source: String!
  isOverride: Boolean!
}

type SourceValue {
  source: String!
  sourceName: String!
  value: String
  precedenceRank: Int!
  validFrom: Date!
  validTo: Date!
  confidenceScore: Float
  receivedAt: DateTime
  # Where in an uploaded document this value was read from. Null when it was not read from a file.
  document: SourceDocument
  # The gating data quality rule that keeps this value out of the golden record. Null when it is not held.
  heldBy: GateHoldNote
}

# A source value a gating data quality rule holds out of the golden record (docs/DATA_QUALITY_RULES.md).
type GateHoldNote {
  ruleCode: String!
  ruleName: String!
  message: String
  # OPEN, or RAISED once someone took it up with the source.
  status: String!
  heldAt: DateTime
}

# A value's place in the file it was loaded from: the upload, the cell read, and its box on the page.
type SourceDocument {
  instanceId: ID!
  # Null when the caller may not read the upload and the load did not store its name.
  fileName: String
  tableId: String
  row: Int
  column: String
  # 1-based page. Null when the reader gave no position, as for a spreadsheet.
  page: Int
  x: Float
  y: Float
  w: Float
  h: Float
  # cell, row or table: how tight the box is.
  precision: String
}

type FieldLineage {
  attributeCode: String!
  attributeName: String!
  currentValue: String
  competingValues: [SourceValue!]!
  resolutionRule: String
  lastUpdated: DateTime
  # True while a materialized calc that owns this attribute is waiting to be recomputed.
  calcDirty: Boolean!
  # The source pinned for this attribute on the record, as known at the Knowledge date.
  pinnedSource: SourcePin
}

# One recorded write of an attribute value, newest first in entityActivity.
type AttributeActivity {
  # The stored version this write made. Pass it to deleteAttributeVersion.
  id: ID
  attributeCode: String!
  attributeName: String!
  value: String
  updatedAt: DateTime!
  updatedBy: String!
  sourceName: String
  sourceCode: String
  validFrom: Date!
  validTo: Date!
  # Still believed at the knowledge date. False when a later write replaced or deleted it.
  current: Boolean!
}

# One field on one version of the record in entityTimeline.
type EntityTimelineValue {
  attributeCode: String!
  value: String
  sourceName: String
}

# The record as it stood over one effective span. A new version starts each day a field's winning value changes.
type EntityTimelineVersion {
  effectiveFrom: Date!
  # Last day in force. Null while the version still is.
  effectiveTo: Date
  values: [EntityTimelineValue!]!
  # Attribute codes whose value differs from the version before. On the first version, every field with a value.
  changed: [String!]!
}

type EntityTimelineAttribute {
  attributeCode: String!
  attributeName: String!
}

# The full record over effective time, as believed at the knowledge date. Versions are newest first.
type EntityTimeline {
  attributes: [EntityTimelineAttribute!]!
  versions: [EntityTimelineVersion!]!
  # True when older versions were left out to keep the list to the limit.
  truncated: Boolean!
}

# Attribute Definition with Derived Attribute Support
type AttributeDefinition {
  id: ID!
  attributeCode: String!
  attributeName: String!
  dataType: String!
  description: String
  unitOfMeasure: String
  isRequired: Boolean!
  isMultiValued: Boolean!
  referenceDomainCode: String
  domainCode: String
  clientId: ID
  clientName: String
  defaultPrecedenceRank: Int!
  
  # Derived attribute fields
  isDerived: Boolean!
  derivationType: String
  derivationFormula: String
  derivationDependencies: [String!]
  formulaLanguage: String

  # Time dimension fields
  isTimeVarying: Boolean!
  timeDimension: String

  # Display and validation metadata
  displayFormat: String
  listValues: [String!]
  validationRules: JSON
  defaultValue: String
  displaySection: String
  displayGroup: Int
  # Width and height on the 4-column attribute display. Both default to 1.
  displaySpanColumns: Int
  displaySpanRows: Int
  isEditable: Boolean!
  # False when the catalog hides the field, or the client this session is working in does.
  isVisible: Boolean!
  # The catalog's own flag, whatever a client hides. Edit screens write this one.
  catalogIsVisible: Boolean!
  # True when the client this session is working in hides the field.
  hiddenForClient: Boolean!
  # The catalog's own name. attributeName is what the client this session is working in calls the field.
  catalogName: String!
  
  # Aggregation and precision
  aggregationType: String
  weightAttributeCode: String
  numericPrecision: Int

  # Reference list linkage
  referenceListCode: String
  referenceList: ReferenceListSummary
  # For fields on a tree list: the level this field takes, and the field whose value narrows it
  referenceListLevel: Int
  controllingAttributeCode: String

  # Global source sequence. Templates override this only when they set their own chain.
  defaultPrecedenceChain: [String!]!
}

# An attribute whose values need a permission to read and write.
type RestrictedAttribute {
  attributeCode: String!
  attributeName: String!
  domainCode: String
  # The permission a person needs in the record's client.
  permissionCode: String!
  permissionDescription: String
  # True when this session holds it. Always false for the assistant.
  readable: Boolean!
}

# A restricted value on file that this session may not read.
type RestrictedValue {
  entityId: ID!
  attributeCode: String!
  # The last four characters of a text value of eight or more, else null.
  hint: String
}

# Derivation evaluation result
type DerivationResult {
  attributeCode: String!
  value: JSON
  derivationType: String!
  dependencies: [String!]!
  evaluatedAt: DateTime!
}

type CalcInput {
  inputRole: String!
  attributeCode: String!
  traversal: String!
  relationshipCodes: [String!]!
}

type CalcDefinition {
  id: ID!
  attributeCode: String!
  domainCode: String!
  calcKind: String!
  evaluationMode: String!
  timeImpact: String!
  outputGrain: String!
  expression: JSON
  aggregateFn: String
  seriesFn: String
  derivationDependencies: [String!]!
  inputs: [CalcInput!]!
}

type CalcComponent {
  attributeCode: String!
  attributeName: String!
  role: String!
  traversal: String!
  relationshipCodes: [String!]!
  relationshipNames: [String!]!
  domainCode: String
  domainName: String
  homeDomainCode: String
  homeDomainName: String
  entityId: ID
  entityCode: String
  entityName: String
  value: String
  detail: String
  calculated: Boolean!
}

type CalcBreakdown {
  attributeCode: String!
  calcKind: String!
  domainCode: String!
  expression: JSON
  value: String
  truncated: Boolean!
  components: [CalcComponent!]!
}

# The dated amounts one record's XIRR or MOIC attribute is solved from.
type CalcCashFlows {
  # XIRR or MOIC.
  function: String!
  flows: [CalcCashFlow!]!
}

type CalcCashFlow {
  date: String!
  # Signed as stored: money in negative. An opening value is negative.
  amount: Float!
  # OPENING and CLOSING are the period's values; FLOW is cash that moved.
  kind: String!
  recordId: ID!
  recordName: String!
  recordDomainCode: String!
  attributeCode: String!
  attributeName: String!
  dateAttributeCode: String
  dateAttributeName: String
}

input CalcOperandInput {
  attributeCode: String!
  traversal: String!
  relationshipCodes: [String!]!
}

type CalculatedAttributeState {
  entityId: ID!
  attributeCode: String!
  dirty: Boolean!
  status: String
  windowStart: Date
  windowEnd: Date
}

type ProcessCalculatedAttributesResult {
  processed: Int!
  failed: Int!
  pending: Int!
}

type UpdateCalcExpressionResult {
  definition: CalcDefinition
  errors: [MutationError!]!
}

type ExpressionFunction {
  id: ID!
  code: String!
  name: String!
  category: String!
  returnType: String!
  description: String!
  signature: String!
  example: JSON!
  callable: Boolean!
}

# File: dataquality.graphql
# Data Quality Types

input DQRulePreviewInput {
  domainCode: String
  ruleExpression: String!
  attributeCode: String
  "Attributes whose values are returned with each record."
  columns: [String!]
  asOfDate: Date
  "FAIL, PASS or ALL. FAIL when blank."
  outcome: String
  offset: Int
  limit: Int
}

type DQRulePreviewRow {
  entityId: ID!
  entityCode: String!
  entityName: String
  passed: Boolean!
  message: String
  actualValue: String
  values: JSON
}

type DQRulePreview {
  total: Int!
  passed: Int!
  failed: Int!
  rows: [DQRulePreviewRow!]!
}

type DQRule {
  id: ID!
  ruleCode: String!
  ruleName: String!
  domainCode: String
  attributeCode: String
  ruleType: DQRuleType!
  severity: DQSeverity!
  "SQL predicate that is true when a record fails this rule."
  ruleExpression: String!
  ruleDescription: String
  thresholdValue: Float
  isActive: Boolean!
  autoRemediate: Boolean!
  metadata: JSON
  createdAt: DateTime!
  updatedAt: DateTime!
  """SHARED (checks every client's records; tenant admins change it) or CLIENT (one client's own)."""
  scope: String!
  """The client a CLIENT rule belongs to."""
  clientId: ID
  """A SHARED rule the caller's client has switched off for its own records."""
  offForClient: Boolean!
  """Whether the caller may change the rule."""
  canChange: Boolean!
  """Whether the caller may switch this shared rule off (or back on) for their client."""
  canSwitch: Boolean!
  """Why the client switched this shared rule off."""
  offReason: String
  """Whether the caller may make their client's own copy of this shared rule (forkDQRule)."""
  canFork: Boolean!
  """For a shared rule: the code of the client's own copy of it, if it has one."""
  ownCopyCode: String
  """For a client's copy: the code of the shared rule it was copied from."""
  forkedFromCode: String
  """For a client's copy: the name of the shared rule it was copied from."""
  forkedFromName: String
  """For a client's copy: when it was copied."""
  forkedAt: DateTime
  """For a client's copy: the shared rule has been changed since the copy was made. The copy does not follow it."""
  sharedChangedSinceFork: Boolean!
  """Gates the golden source: a source value of the rule's attribute that fails it is held, and the next source wins (setDQRuleGating)."""
  gatesGolden: Boolean!
}

"""What gating rules held out of the golden record: open holds at the Knowledge date, and holds opened or cleared in the period."""
type DQGateSummary {
  """Source values held at the gate now."""
  held: Int!
  records: Int!
  sources: Int!
  """Held values someone has raised with their source."""
  raised: Int!
  """Holds opened in the period."""
  opened: Int!
  """Holds closed in the period: the source sent a passing value, a person kept the golden value or accepted the held one."""
  cleared: Int!
  gatingRules: Int!
  rules: [DQGateRule!]!
}

type DQGateRule {
  ruleId: ID!
  ruleCode: String!
  ruleName: String!
  ruleDescription: String
  severity: String!
  domainCode: String
  attributeCode: String
  attributeName: String
  shared: Boolean!
  held: Int!
  raised: Int!
  records: Int!
  opened: Int!
  cleared: Int!
  """The sources whose values are held, most held first."""
  sources: [DQGateSource!]!
  """The sources that won instead, with how many records each. A null source means the field was left blank."""
  wonInstead: [DQGateWinner!]!
}

type DQGateSource {
  sourceCode: String!
  sourceName: String!
  """The source's registry rank."""
  priority: Int
  held: Int!
}

type DQGateWinner {
  sourceCode: String
  sourceName: String!
  records: Int!
}

type DQGateHoldPage {
  total: Int!
  holds: [DQGateHold!]!
}

"""One value held at the gate on one record, beside the value that won instead."""
type DQGateHold {
  id: ID!
  entityId: ID!
  entityCode: String!
  entityName: String!
  domainCode: String!
  attributeCode: String!
  attributeName: String!
  sourceCode: String!
  sourceName: String!
  priority: Int
  """The held source is pinned for this record."""
  pinned: Boolean!
  heldValue: String
  message: String
  wonSourceCode: String
  wonSourceName: String
  wonValue: String
  """OPEN or RAISED while held; CLEARED, ACCEPTED or KEPT once closed."""
  status: String!
  open: Boolean!
  openedAt: DateTime!
  closedAt: DateTime
  raisedAt: DateTime
  note: String
  openedInPeriod: Boolean!
  closedInPeriod: Boolean!
}

type DecideGateHoldResult {
  success: Boolean!
  status: String
  errors: [MutationError!]!
}

"""What rules the caller may create."""
type DQRuleWriteAccess {
  """Rules of their one client (dq.manage there)."""
  client: Boolean!
  """Shared rules (tenant admins)."""
  shared: Boolean!
  clientId: ID
}

type DQException {
  id: ID!
  ruleId: ID!
  rule: DQRule!
  entityId: ID!
  entityCode: String!
  entityName: String!
  domainCode: String!
  attributeId: ID
  attributeCode: String
  attributeName: String
  
  # Exception Details
  exceptionType: String!
  exceptionMessage: String!
  expectedValue: String
  actualValue: String
  severity: DQSeverity!
  
  # Status
  status: DQExceptionStatus!
  assignedTo: String
  assignedToUser: String
  resolvedAt: DateTime
  resolvedBy: String
  resolutionNotes: String
  
  # Temporal
  detectedAt: DateTime!
  validFrom: Date!
  validTo: Date!
  
  # Metadata
  metadata: JSON
  createdAt: DateTime!
  updatedAt: DateTime!
}

type DQExceptionConnection {
  edges: [DQExceptionEdge!]!
  pageInfo: PageInfo!
  totalCount: Int!
}

type DQExceptionEdge {
  node: DQException!
  cursor: String!
}

input DQRuleFilter {
  ruleCode: StringFilter
  ruleName: StringFilter
  domainCode: String
  ruleType: DQRuleType
  severity: DQSeverity
  isActive: Boolean
}

input DQExceptionFilter {
  ruleId: IDFilter
  entityId: IDFilter
  entityCode: StringFilter
  domainCode: String
  attributeCode: StringFilter
  exceptionType: StringFilter
  severity: DQSeverity
  status: DQExceptionStatus
  assignedTo: StringFilter
  detectedAtRange: DateRangeFilter
}

input CreateDQRuleInput {
  ruleCode: String!
  ruleName: String!
  domainCode: String
  attributeCode: String
  ruleType: DQRuleType!
  severity: DQSeverity!
  "SQL predicate that is true when a record fails this rule."
  ruleExpression: String!
  ruleDescription: String
  thresholdValue: Float
  autoRemediate: Boolean
  """CLIENT (default: the caller's client, or clientId) or SHARED (tenant admins only)."""
  scope: String
  clientId: ID
}

input UpdateDQRuleInput {
  id: ID!
  ruleName: String
  domainCode: String
  attributeCode: String
  ruleType: DQRuleType
  severity: DQSeverity
  "SQL predicate that is true when a record fails this rule."
  ruleExpression: String
  ruleDescription: String
  thresholdValue: Float
  isActive: Boolean
  autoRemediate: Boolean
}

input ResolveDQExceptionInput {
  exceptionId: ID!
  status: DQExceptionStatus!
  resolutionNotes: String
}

type CreateDQRuleResult {
  rule: DQRule
  errors: [MutationError!]!
}

type UpdateDQRuleResult {
  rule: DQRule
  errors: [MutationError!]!
}

type ConfirmAttributeReceiptResult {
  success: Boolean!
  receivedAt: DateTime
  errors: [MutationError!]!
}

type ResolveDQExceptionResult {
  success: Boolean!
  errors: [MutationError!]!
}

type StaleAttribute {
  entityId: ID!
  entityCode: String!
  entityName: String!
  domainCode: String!
  attributeCode: String!
  attributeName: String!
  sourceCode: String!
  sourceName: String!
  value: String
  receivedAt: DateTime!
  ageDays: Int!
}

type StaleAttributeReport {
  olderThanDays: Int!
  asOfDate: Date!
  count: Int!
  attributes: [StaleAttribute!]!
}

"Check weights behind one data quality score. A zero applicable count means that dimension does not apply."
type QualityScoreWeights {
  availabilityPassing: Int!
  availabilityApplicable: Int!
  qualityPassing: Int!
  qualityApplicable: Int!
  freshnessPassing: Int!
  freshnessApplicable: Int!
  consensusPassing: Int!
  consensusApplicable: Int!
  "Rule failures a person has accepted. They are left out of the quality weights."
  waivedChecks: Int!
}

type EntityTypeQualityScore {
  domainCode: String
  entityCount: Int!
  availabilityPassing: Int!
  availabilityApplicable: Int!
  qualityPassing: Int!
  qualityApplicable: Int!
  freshnessPassing: Int!
  freshnessApplicable: Int!
  consensusPassing: Int!
  consensusApplicable: Int!
  waivedChecks: Int!
}

"One record above another in its chain of parents."
type RecordContextStep {
  id: ID!
  entityCode: String!
  entityName: String!
  domainCode: String!
}

"""
Where a record sits: the records above it, outermost first, followed by the
catalog's parent type for each type (a covenant's deal, a tranche's capital
structure, period and issuer). Tells apart records whose names repeat.
"""
type RecordContext {
  entityId: ID!
  domainCode: String!
  "The type this record's type sits under. Null for a top-level type."
  parentDomainCode: String
  path: [RecordContextStep!]!
  "Other records of the parent type this record is also linked to."
  otherParents: Int!
  "The fields of the type's identifier that tell apart records sharing a name and parent (a due date), with their values."
  key: [RecordKeyPart!]!
}

"One field of a record's identifier and its value."
type RecordKeyPart {
  attributeCode: String!
  attributeName: String!
  value: String!
}

"An active source value that disagrees with the golden source for the same attribute."
type ConsensusConflict {
  id: ID!
  entityCode: String!
  entityName: String!
  domainCode: String!
  attributeCode: String!
  attributeName: String!
  goldenSourceCode: String!
  goldenSourceName: String!
  goldenValue: String
  sourceCode: String!
  sourceName: String!
  value: String
  # Set when the field had an accepted variance that no longer holds.
  resolvedAt: DateTime
  resolvedValue: String
  resolutionNote: String
  # This source's value differs from the one accepted, so it reopened the field.
  newSinceResolved: Boolean
}

type DataQualityDashboard {
  fromDate: Date!
  toDate: Date!
  domains: [String!]!
  summary: DataQualitySummary!
  "Check weights for the current scope: the firm, one entity type, or one record."
  scores: QualityScoreWeights
  entityTypeScores: [EntityTypeQualityScore!]
  "Active values that disagree with the golden source."
  consensusConflicts: [ConsensusConflict!]!
  availability: [AttributeAvailability!]!
  quality: [RuleQuality!]!
  trajectory: [AttributeTrajectory!]!
  overrideMatches: [OverrideMatch!]!
  entities: [EntityQualityResult!]!
}

type DataQualitySummary {
  entityCount: Int!
  requiredSlots: Int!
  populatedSlots: Int!
  missingSlots: Int!
  entitiesMissingRequired: Int!
  availabilityPercent: Float
  rulesEvaluated: Int!
  passingChecks: Int!
  failingChecks: Int!
  entitiesFailingRules: Int!
  qualityPercent: Float
  changedAttributeCount: Int!
  changedEntityCount: Int!
  attributeChangeCount: Int!
  clearEntityCount: Int!
  availabilityResolvedCount: Int!
  availabilityIntroducedCount: Int!
  qualityResolvedCount: Int!
  qualityIntroducedCount: Int!
  overrideMatchCount: Int!
}

type MeasureShift {
  id: ID!
  entityCode: String!
  entityName: String!
  domainCode: String!
  previousValue: String
  currentValue: String
}

type OverrideMatch {
  id: ID!
  entityCode: String!
  entityName: String!
  domainCode: String!
  attributeCode: String!
  attributeName: String!
  overrideValue: String!
  overrideReason: String
  prioritySourceCode: String
  prioritySourceName: String
  priorityValue: String
  ready: Boolean!
}

type QualityEntityRef {
  id: ID!
  entityCode: String!
  entityName: String!
  domainCode: String!
}

type AttributeAvailability {
  attributeCode: String!
  attributeName: String!
  domainCode: String
  requiredCount: Int!
  missingCount: Int!
  availabilityPercent: Float
  resolvedCount: Int!
  introducedCount: Int!
  missingEntities: [QualityEntityRef!]!
  resolvedEntities: [MeasureShift!]!
  introducedEntities: [MeasureShift!]!
}

"Records behind one required-attribute row: missing a value now, or filled in or lost since the from date."
type AvailabilityDetail {
  missingEntities: [QualityEntityRef!]!
  resolvedEntities: [MeasureShift!]!
  introducedEntities: [MeasureShift!]!
}

type RuleFailure {
  id: ID!
  entityCode: String!
  entityName: String!
  domainCode: String!
  attributeCode: String
  attributeName: String
  message: String
  actualValue: String
}

type AcceptedException {
  id: ID!
  entityCode: String!
  entityName: String!
  domainCode: String!
  status: String!
  notes: String
}

type RuleQuality {
  ruleId: ID!
  ruleCode: String!
  ruleName: String!
  ruleType: String!
  severity: String!
  domainCode: String
  ruleExpression: String!
  ruleDescription: String
  attributeCode: String
  attributeName: String
  evaluated: Boolean!
  evaluationMessage: String
  entityCount: Int!
  failingCount: Int!
  passingCount: Int!
  acceptedCount: Int!
  failingEntities: [RuleFailure!]!
  acceptedEntities: [AcceptedException!]!
  resolvedCount: Int!
  introducedCount: Int!
  resolvedEntities: [MeasureShift!]!
  introducedEntities: [MeasureShift!]!
}

type AttributeChange {
  id: ID!
  entityCode: String!
  entityName: String!
  domainCode: String!
  previousValue: String
  currentValue: String
}

type AttributeTrajectory {
  attributeCode: String!
  attributeName: String!
  domainCode: String
  changeCount: Int!
  changes: [AttributeChange!]!
}

type MissingAttribute {
  attributeCode: String!
  attributeName: String!
}

type EntityAcceptedRule {
  ruleId: ID!
  ruleCode: String!
  ruleName: String!
  severity: String!
  attributeCode: String
  attributeName: String
  status: String!
  notes: String
}

type EntityRuleFailure {
  ruleId: ID!
  ruleCode: String!
  ruleName: String!
  severity: String!
  attributeCode: String
  attributeName: String
  message: String
  actualValue: String
}

input RecordDQDispositionInput {
  ruleId: ID!
  entityId: ID!
  status: DQExceptionStatus!
  resolutionNotes: String
  asOf: Date
}

type RecordDQDispositionResult {
  success: Boolean!
  exceptionId: ID
  errors: [MutationError!]!
}

# Accept a consensus variance: the golden value stands and the disagreeing
# source values are acknowledged until one of them, or the golden value, changes.
input ResolveConsensusInput {
  entityId: ID!
  attributeCode: String!
  asOf: Date
  keptValue: String!
  reason: String
  note: String!
}

type ResolveConsensusResult {
  success: Boolean!
  resolutionId: ID
  acceptedCount: Int!
  errors: [MutationError!]!
}

input ReopenConsensusInput {
  entityId: ID!
  attributeCode: String!
  asOf: Date
}

type ReopenConsensusResult {
  success: Boolean!
  reopenedCount: Int!
  errors: [MutationError!]!
}

type EntityAttributeChange {
  attributeCode: String!
  attributeName: String!
  previousValue: String
  currentValue: String
}

type EntityQualityResult {
  id: ID!
  entityCode: String!
  entityName: String!
  domainCode: String!
  requiredCount: Int!
  missingCount: Int!
  availabilityPercent: Float
  missingAttributes: [MissingAttribute!]!
  ruleCount: Int!
  failingRuleCount: Int!
  qualityPercent: Float
  failingRules: [EntityRuleFailure!]!
  acceptedRules: [EntityAcceptedRule!]!
  changeCount: Int!
  changes: [EntityAttributeChange!]!
  availabilityResolvedCount: Int!
  availabilityIntroducedCount: Int!
  qualityResolvedCount: Int!
  qualityIntroducedCount: Int!
  overrideMatchCount: Int!
  overrideCount: Int!
  availabilityPassing: Int!
  availabilityApplicable: Int!
  qualityPassing: Int!
  qualityApplicable: Int!
  freshnessPassing: Int!
  freshnessApplicable: Int!
  consensusPassing: Int!
  consensusApplicable: Int!
  waivedChecks: Int!
}

# File: compliance.graphql
# Compliance Rules Engine Types
# Bi-temporal, entity-level-agnostic investment/regulatory limit rules.
# Distinct from DQRule (data_quality): compliance rules express concentration,
# exposure, diversification, eligibility, leverage, and liquidity tests with
# numerator/denominator calculations, hard/soft limits, and aggregate rollups.

enum ComplianceRuleCategory {
  CONCENTRATION
  EXPOSURE
  DIVERSIFICATION
  ELIGIBILITY
  LEVERAGE
  LIQUIDITY
  FORTY_ACT
  COVERAGE
  COLLATERAL_QUALITY
  OTHER
}

enum ComplianceAggregation {
  SUM
  AVG
  COUNT
  MIN
  MAX
  VALUE
  CONSTANT
}

enum ComplianceDenominatorScope {
  SAME_GROUP
  ANCHOR_TOTAL
  CONSTANT
}

enum ComplianceResultUnit {
  RATIO
  PERCENTAGE
  CURRENCY
  COUNT
}

enum ComplianceLimitDirection {
  MAX
  MIN
}

enum ComplianceResultStatus {
  PASS
  SOFT_BREACH
  HARD_BREACH
  NO_DATA
  ERROR
}

enum ComplianceRunStatus {
  RUNNING
  COMPLETED
  FAILED
}

enum ComplianceOffsetUnit {
  DAY
  WEEK
  MONTH
  QUARTER
  YEAR
}

enum CompliancePeriodSnap {
  MONTH_END
  QUARTER_END
  YEAR_END
}

enum ComplianceKnowledgeMode {
  RUN
  AT_OFFSET_DATE
}

enum ComplianceResultTransform {
  NONE
  DIFFERENCE
  ABS_DIFFERENCE
  PCT_CHANGE
  ABS_PCT_CHANGE
}

enum ComplianceConditionScope {
  BASE
  ANCHOR
  LINE
}

enum ComplianceMeasureSide {
  NUMERATOR
  DENOMINATOR
  LIMIT
}

enum ComplianceMeasureKind {
  SUM
  COUNT
  MIN
  MAX
  AVG
  VALUE
  WAVG
  EXCESS_OVER_PCT
}

enum ComplianceScopeType {
  INCLUDE
  EXCLUDE
}

type ComplianceRule {
  id: ID!
  ruleCode: String!
  ruleName: String!
  ruleCategory: ComplianceRuleCategory!
  anchorDomainCode: String!
  appliesToAll: Boolean!
  isActive: Boolean!
  description: String
  scopeAssignments: [ComplianceScopeAssignment!]!
  versions: [ComplianceRuleVersion!]!
  currentVersion(asOfDate: Date, knowledgeDate: DateTime): ComplianceRuleVersion
  metadata: JSON
  createdAt: DateTime!
  updatedAt: DateTime!
  createdBy: String
}

# Source / time dimension of an attribute reference. All fields optional;
# empty = the run's source scope (GOLDEN) at the run's as-of date.
type ComplianceAttributeDimension {
  sourceScope: String
  offsetUnit: ComplianceOffsetUnit
  offsetAmount: Int
  snapTo: CompliancePeriodSnap
  knowledgeMode: ComplianceKnowledgeMode
  # Hops from the entity being tested to the entity that holds the attribute.
  # Empty = read the attribute on the entity itself.
  relationshipPath: [ComplianceRollupHop!]!
}

input ComplianceAttributeDimensionInput {
  sourceScope: String
  offsetUnit: ComplianceOffsetUnit
  offsetAmount: Int
  snapTo: CompliancePeriodSnap
  knowledgeMode: ComplianceKnowledgeMode
  relationshipPath: [ComplianceRollupHopInput!]
}

type ComplianceRollupHop {
  relationshipCode: String!
  direction: String! # UP | DOWN
  recursive: Boolean!
}

type ComplianceRuleVersion {
  id: ID!
  ruleId: ID!
  versionNumber: Int!
  # Bi-temporal
  validFrom: Date!
  validTo: Date!
  systemFrom: DateTime!
  systemTo: DateTime!
  # Descriptive
  ruleName: String!
  description: String
  changeReason: String
  # Rollup definition
  baseDomainCode: String!
  baseRollupPath: [ComplianceRollupHop!]!
  groupByPath: [ComplianceRollupHop!]!
  groupByAttributeCode: String
  # Numerator / denominator
  numeratorAttributeCode: String!
  numeratorAggregation: ComplianceAggregation!
  numeratorDimension: ComplianceAttributeDimension
  denominatorDimension: ComplianceAttributeDimension
  groupByDimension: ComplianceAttributeDimension
  resultTransform: ComplianceResultTransform!
  denominatorAttributeCode: String
  denominatorAggregation: ComplianceAggregation
  denominatorScope: ComplianceDenominatorScope!
  # BASE aggregates the denominator over positions. ANCHOR reads it on the fund.
  denominatorSource: String!
  denominatorConstantValue: Float
  resultUnit: ComplianceResultUnit!
  # Legacy fallback. The direction that is enforced lives on the fund limit.
  limitDirection: ComplianceLimitDirection
  softLimitValue: Float
  hardLimitValue: Float
  hardLimitAttributeCode: String
  softLimitFactor: Float
  defaultSourceScope: String!
  consolidateDescendants: Boolean!
  isActive: Boolean!
  conditions: [ComplianceRuleCondition!]!
  measureLines: [ComplianceMeasureLine!]!
  metadata: JSON
  createdAt: DateTime!
  createdBy: String
}

# One amount in the formula. Filters on the line count only that amount's records.
type ComplianceMeasureLine {
  id: ID!
  side: ComplianceMeasureSide!
  lineOrder: Int!
  label: String
  kind: ComplianceMeasureKind!
  sign: Int!
  attributeCode: String
  # Where and when this line reads its attribute. Empty reads the run source at the as-of date.
  dimension: ComplianceAttributeDimension
  # Formula evaluated on each record. The line kind aggregates those results.
  expression: JSON
  path: [ComplianceRollupHop!]!
  weightAttributeCode: String
  valuePath: [ComplianceRollupHop!]!
  transform: String
  priceAttributeCode: String
  pct: Float
  pctAttributeCode: String
  pctPath: [ComplianceRollupHop!]!
  totalPath: [ComplianceRollupHop!]!
  required: Boolean!
  conditions: [ComplianceRuleCondition!]!
  totalConditions: [ComplianceRuleCondition!]!
}

type ComplianceRuleCondition {
  id: ID!
  ruleVersionId: ID!
  appliesTo: ComplianceConditionScope!
  conditionGroup: Int!
  conditionOrder: Int!
  attributeCode: String!
  attributeDimension: ComplianceAttributeDimension
  operator: String!
  value: String
  compareAttributeCode: String
  compareDimension: ComplianceAttributeDimension
  leftExpression: JSON
  rightExpression: JSON
  logicOperator: String!
  createdAt: DateTime!
}

type ComplianceScopeAssignment {
  id: ID!
  ruleId: ID!
  scopeType: ComplianceScopeType!
  entityId: ID!
  entityCode: String
  entityName: String
  includeChildren: Boolean!
  notes: String
  createdAt: DateTime!
  createdBy: String
}

type ComplianceEvaluationRun {
  id: ID!
  ruleId: ID!
  rule: ComplianceRule
  ruleVersionId: ID!
  asOfDate: Date!
  knowledgeDate: DateTime!
  sourceScope: String!
  runStatus: ComplianceRunStatus!
  errorMessage: String
  resultCount: Int
  breachCount: Int
  triggeredBy: String
  startedAt: DateTime!
  completedAt: DateTime
  results: [ComplianceEvaluationResult!]!
}

type ComplianceEvaluationResult {
  id: ID!
  runId: ID!
  ruleId: ID!
  ruleVersionId: ID!
  anchorEntityId: ID!
  anchorEntityCode: String
  anchorEntityName: String
  groupByValue: String
  asOfDate: Date!
  knowledgeDate: DateTime!
  sourceScope: String!
  numeratorValue: Float
  denominatorValue: Float
  computedValue: Float
  limitDirection: ComplianceLimitDirection
  softLimitValue: Float
  hardLimitValue: Float
  status: ComplianceResultStatus!
  breachAmount: Float
  contributingEntityIds: [ID!]
  contributingCount: Int
  rankPosition: Int
  detail: JSON
  evaluatedAt: DateTime!
  # True when a field this rule reads (its group, numerator, denominator or condition
  # attributes) was written after the run that produced this result.
  stale: Boolean!
}

type ComplianceThreshold {
  id: ID!
  ruleId: ID!
  ruleCode: String
  ruleName: String
  entityId: ID
  entityCode: String
  entityName: String
  groupValue: String
  rankFrom: Int
  rankTo: Int
  # MAX breaches when the result is above the limit. MIN breaches when it is below.
  limitDirection: ComplianceLimitDirection
  softLimitValue: Float
  hardLimitValue: Float
  applies: Boolean!
  notes: String
}

type ComplianceFundNode {
  entityId: ID!
  entityCode: String!
  entityName: String
  parentEntityId: ID
}

type ComplianceFundRule {
  id: ID!
  ruleCode: String!
  ruleName: String!
  ruleCategory: String!
  resultUnit: String
  limitDirection: String
  groupByAttributeCode: String
  # What one group of the result is called (Issuer, Sector), from the rule.
  groupLabel: String
  # How limits are set on a record: UNIFORM (one limit), RANK (by rank band) or NAMED (by group).
  limitMode: String
  consolidateDescendants: Boolean!
  isActive: Boolean!
}

# An entity type an active rule is anchored on, for the Compliance page.
type ComplianceTargetType {
  domainCode: String!
  domainName: String!
  ruleCount: Int!
  # Entities of the type with a threshold of their own on any of its rules.
  targetedCount: Int!
}

# The Compliance page's board: the types, and for the chosen type its entities, rules,
# open thresholds and which entities each rule is scored for today.
type ComplianceTargetBoard {
  types: [ComplianceTargetType!]!
  domainCode: String
  # Nested by the relationship types that link the type to itself.
  entities: [ComplianceFundNode!]!
  entityCount: Int!
  # True when the type has more entities than the tree lists.
  entitiesCapped: Boolean!
  rules: [ComplianceFundRule!]!
  thresholds: [ComplianceThreshold!]!
  # The entities each rule is scored for today, as compliance.deal_score_plans decides.
  enrollments: [ComplianceTargetEnrollment!]!
}

type ComplianceTargetEnrollment {
  ruleId: ID!
  entityIds: [ID!]!
}

# One entity type that has compliance results at the dashboard's dates.
type ComplianceDashboardDomain {
  domainCode: String!
  domainName: String!
  ruleCount: Int!
  entityCount: Int!
  resultCount: Int!
  passCount: Int!
  softBreachCount: Int!
  hardBreachCount: Int!
  noDataCount: Int!
}

# An active rule with the settings of its current version.
type ComplianceDashboardRule {
  id: ID!
  ruleCode: String!
  ruleName: String!
  ruleCategory: String!
  anchorDomainCode: String!
  resultUnit: String
  limitDirection: String
  groupByAttributeCode: String
  # The version's own limits, used when no fund or group threshold is set.
  softLimitValue: Float
  hardLimitValue: Float
}

# Every entity type with results, every active rule, current thresholds, and
# the newest result per rule, entity, group and rank at the given dates.
type ComplianceDashboard {
  asOfDate: Date
  knowledgeDate: DateTime
  domains: [ComplianceDashboardDomain!]!
  rules: [ComplianceDashboardRule!]!
  thresholds: [ComplianceThreshold!]!
  results: [ComplianceEvaluationResult!]!
}

input UpsertComplianceThresholdInput {
  id: ID
  ruleId: ID!
  entityId: ID
  groupValue: String
  rankFrom: Int
  rankTo: Int
  # MAX is a ceiling. MIN is a floor. Omitted on update leaves the stored direction.
  limitDirection: ComplianceLimitDirection
  softLimitValue: Float
  hardLimitValue: Float
  applies: Boolean
  notes: String
}

type UpsertComplianceThresholdResult {
  threshold: ComplianceThreshold
  errors: [MutationError!]!
}

type DeleteComplianceThresholdResult {
  success: Boolean!
  errors: [MutationError!]!
}

# Booked positions plus one deal's proposed allocation.
type DealComplianceScore {
  rules: [ComplianceFundRule!]!
  results: [ComplianceEvaluationResult!]!
  # The results that count one of this deal's positions: the rules the deal moves.
  # The other results are the fund as it stands, which the deal does not change.
  dealResultIds: [ID!]!
  # True when nothing is saved on the deal yet: the funds the allocation offers it to
  # are scored on their books as they stand, without the deal.
  nothingSaved: Boolean!
  errors: [MutationError!]!
}

# The amount a Hypo run placed with one fund, as the allocation grid showed it.
type DealHypoAllocation {
  fundId: ID!
  fundName: String!
  parentFundId: ID
  # PORTFOLIO | SLEEVE
  level: String!
  amount: Float!
}

# A Hypo run: the allocation is written as positions under scenarioCode
# ('<deal code>#HYPO') and every rule on the deal's funds is scored twice.
# before is the book without this deal; after is the book with the Hypo
# allocation. The deal's saved allocation is not written.
type DealHypoRun {
  scenarioCode: String
  asOfDate: Date
  ranAt: DateTime!
  rules: [ComplianceFundRule!]!
  before: [ComplianceEvaluationResult!]!
  after: [ComplianceEvaluationResult!]!
  allocations: [DealHypoAllocation!]!
  errors: [MutationError!]!
}

# One record that fed a fund's result, with the values the rule read from it.
type ComplianceContributorColumn {
  code: String!
  label: String!
  # NUMERATOR | DENOMINATOR | GROUP
  role: String!
}

type ComplianceContributor {
  entityId: ID!
  entityCode: String!
  entityName: String
  # What this record added to the numerator (1 per record when counting).
  numeratorValue: Float
  # Share of the numerator total, 0 to 100.
  sharePercent: Float
  values: JSON!
}

# The records behind one amount of a compliance result (compliance.result_line_records).
type ComplianceLineRecord {
  entityId: ID!
  entityCode: String!
  entityName: String
  domainCode: String
  # The record the value is read from, when it is not the record itself
  # (a weighted average reads a position's security). Null when the same.
  subjectId: ID
  subjectCode: String
  subjectName: String
  subjectDomainCode: String
  attributeCode: String
  value: Float
  # The weight of a weighted average.
  weight: Float
  # What the record adds to the amount, signed. Null for a highest, lowest or
  # an excess over a cap, which no one record makes up.
  contribution: Float
  # Share of the amount, 0 to 100.
  sharePercent: Float
}

type ComplianceLineRecords {
  resultId: ID!
  side: String!
  lineOrder: Int!
  total: Int!
  # Sum of the records' contributions.
  contributionTotal: Float
  rows: [ComplianceLineRecord!]!
}

type ComplianceResultContributors {
  resultId: ID!
  baseDomainCode: String
  numeratorAggregation: String
  columns: [ComplianceContributorColumn!]!
  rows: [ComplianceContributor!]!
  total: Int!
}

# One buy or sell in a proforma package. Positive par buys the security.
# Negative par sells it. Every leg in one call is applied together.
input ComplianceProformaLegInput {
  securityId: ID
  securityCode: String
  par: Float!
  attributes: JSON
}

type ComplianceProformaLine {
  ruleCode: String!
  ruleName: String!
  groupByValue: String
  limitDirection: ComplianceLimitDirection
  baselineValue: Float
  scenarioValue: Float
  baselineStatus: ComplianceResultStatus
  scenarioStatus: ComplianceResultStatus
  hardLimitValue: Float
  softLimitValue: Float
  verdict: String!
  approved: Boolean!
}

type ComplianceSnapshotLine {
  ruleCode: String!
  ruleName: String!
  groupByValue: String
  limitDirection: ComplianceLimitDirection
  numeratorValue: Float
  denominatorValue: Float
  computedValue: Float
  softLimitValue: Float
  hardLimitValue: Float
  status: ComplianceResultStatus
  resultUnit: String
}

type ComplianceSnapshot {
  lines: [ComplianceSnapshotLine!]!
  errors: [MutationError!]!
}

type ComplianceProformaScore {
  approved: Boolean!
  lines: [ComplianceProformaLine!]!
  errors: [MutationError!]!
}

# Headroom, in par of one security, on the rules that security would worsen.
# capacityPar null means no rule caps the buy. Zero means a rule blocks it.
# baseNumerator and baseDenominator are the rule's figures on the booked book;
# the figure with an amount added is (baseNumerator + amount) / (baseDenominator
# + amount x denominatorSlope), or baseNumerator + amount for an amount rule.
type ComplianceCapacityLine {
  ruleCode: String!
  ruleName: String!
  groupByValue: String
  limitDirection: ComplianceLimitDirection
  impact: String!
  baselineValue: Float
  limitValue: Float
  nativeHeadroom: Float
  capacityPar: Float
  binding: Boolean!
  baseNumerator: Float
  baseDenominator: Float
  denominatorSlope: Float
  hardLimitValue: Float
  softLimitValue: Float
  resultUnit: String
}

type ComplianceCapacity {
  capacityPar: Float
  bindingRuleCode: String
  bindingGroup: String
  lines: [ComplianceCapacityLine!]!
  errors: [MutationError!]!
}

# A security an API caller named, as found.
type SecurityCapacitySecurity {
  id: ID!
  entityCode: String!
  entityName: String!
  domainCode: String!
}

# One fund's capacity for the security. scored is false when no rule is
# scored for the fund (compliance.deal_score_plans); such a fund is not run.
# capacityPar null on a scored fund means no rule caps the buy.
type SecurityCapacityFund {
  fundId: ID!
  fundCode: String!
  fundName: String!
  parentFundId: ID
  scored: Boolean!
  ruleCodes: [String!]!
  capacityPar: Float
  bindingRuleCode: String
  bindingGroup: String
  lines: [ComplianceCapacityLine!]!
  # Null when every fund was read in one batched call.
  elapsedMs: Int
  errors: [MutationError!]!
}

type SecurityCapacityReport {
  query: String!
  security: SecurityCapacitySecurity
  otherMatches: [SecurityCapacitySecurity!]!
  asOfDate: Date!
  knowledgeDate: DateTime!
  limitKind: String!
  # BATCHED (hard limit: every fund read together, as the deal page reads it)
  # or PER_FUND (soft limit: investmentCapacity for each fund).
  method: String!
  funds: [SecurityCapacityFund!]!
  elapsedMs: Int!
  errors: [MutationError!]!
}

type ComplianceEvaluationResultConnection {
  edges: [ComplianceEvaluationResultEdge!]!
  pageInfo: PageInfo!
  totalCount: Int!
}

type ComplianceEvaluationResultEdge {
  node: ComplianceEvaluationResult!
  cursor: String!
}

# -------------------- Filters --------------------

input ComplianceRuleFilter {
  ruleCode: StringFilter
  ruleCategory: ComplianceRuleCategory
  anchorDomainCode: String
  isActive: Boolean
}

input ComplianceResultFilter {
  ruleId: IDFilter
  anchorEntityId: IDFilter
  status: ComplianceResultStatus
  runId: IDFilter
  asOfDateRange: DateRangeFilter
}

# -------------------- Inputs --------------------

input ComplianceRollupHopInput {
  relationshipCode: String!
  direction: String!
  recursive: Boolean
}

input CreateComplianceRuleInput {
  ruleCode: String!
  ruleName: String!
  ruleCategory: ComplianceRuleCategory!
  anchorDomainCode: String!
  appliesToAll: Boolean
  description: String
  metadata: JSON
}

input UpdateComplianceRuleInput {
  ruleName: String
  ruleCategory: ComplianceRuleCategory
  appliesToAll: Boolean
  isActive: Boolean
  description: String
  metadata: JSON
}

input CreateComplianceRuleVersionInput {
  ruleId: ID!
  validFrom: Date!
  validTo: Date
  ruleName: String!
  description: String
  changeReason: String
  baseDomainCode: String!
  baseRollupPath: [ComplianceRollupHopInput!]
  groupByPath: [ComplianceRollupHopInput!]
  groupByAttributeCode: String
  numeratorAttributeCode: String!
  numeratorAggregation: ComplianceAggregation!
  numeratorDimension: ComplianceAttributeDimensionInput
  denominatorDimension: ComplianceAttributeDimensionInput
  groupByDimension: ComplianceAttributeDimensionInput
  resultTransform: ComplianceResultTransform
  denominatorAttributeCode: String
  denominatorAggregation: ComplianceAggregation
  denominatorScope: ComplianceDenominatorScope
  denominatorSource: String
  denominatorConstantValue: Float
  resultUnit: ComplianceResultUnit
  limitDirection: ComplianceLimitDirection
  softLimitValue: Float
  hardLimitValue: Float
  hardLimitAttributeCode: String
  softLimitFactor: Float
  defaultSourceScope: String
  conditions: [ComplianceRuleConditionInput!]
  measureLines: [ComplianceMeasureLineInput!]
  metadata: JSON
}

input ComplianceMeasureLineInput {
  side: ComplianceMeasureSide!
  lineOrder: Int
  label: String
  kind: ComplianceMeasureKind!
  sign: Int
  attributeCode: String
  dimension: ComplianceAttributeDimensionInput
  expression: JSON
  path: [ComplianceRollupHopInput!]
  weightAttributeCode: String
  valuePath: [ComplianceRollupHopInput!]
  transform: String
  priceAttributeCode: String
  pct: Float
  pctAttributeCode: String
  pctPath: [ComplianceRollupHopInput!]
  totalPath: [ComplianceRollupHopInput!]
  required: Boolean
  conditions: [ComplianceRuleConditionInput!]
  totalConditions: [ComplianceRuleConditionInput!]
}

input ComplianceRuleConditionInput {
  appliesTo: ComplianceConditionScope!
  conditionGroup: Int
  conditionOrder: Int
  attributeCode: String!
  attributeDimension: ComplianceAttributeDimensionInput
  operator: String!
  value: String
  compareAttributeCode: String
  compareDimension: ComplianceAttributeDimensionInput
  leftExpression: JSON
  rightExpression: JSON
  logicOperator: String
}

input CreateComplianceScopeAssignmentInput {
  ruleId: ID!
  scopeType: ComplianceScopeType!
  entityId: ID!
  includeChildren: Boolean
  notes: String
}

input EvaluateComplianceRuleInput {
  ruleCode: String!
  asOfDate: Date!
  knowledgeDate: DateTime
  sourceScope: String
  entityId: ID
  # Proforma: add this deal's proposed positions to the booked book.
  scenarioCode: String
  # Score every fund, whether or not it has a threshold yet (the rule page's test).
  allFunds: Boolean
}

# One entity type a compliance run may score, and optionally the records of it.
# Leave entityIds out to score every record of the type. With targets, only rules
# anchored on these types run.
input ComplianceRunTargetInput {
  domainCode: String!
  entityIds: [ID!]
}

# Queue an asynchronous compliance.evaluate run. The worker scores the given
# ruleCodes (or every active rule the client can use) as of these dates; the page
# reads the result when the run lands. A client job: it scores one client's rules.
# targets narrows it to some entity types, and to some of their records.
input EnqueueComplianceRunInput {
  ruleCodes: [String!]
  asOfDate: Date!
  knowledgeDate: DateTime
  targets: [ComplianceRunTargetInput!]
}

# Draft filter drill-down: which records of a domain qualify before the rule is saved.
input CompliancePopulationPreviewInput {
  domainCode: String!
  conditions: [ComplianceRuleConditionInput!]!
  offset: Int
  limit: Int
  # Read the records as of these dates. Default today and now.
  asOfDate: Date
  knowledgeDate: DateTime
}

type CompliancePopulationRow {
  entityId: ID!
  entityCode: String!
  entityName: String
  values: JSON!
  # The record's parents, and for a composite the members it is made of.
  parents: [CompliancePopulationParent!]!
}

type CompliancePopulationParent {
  domainCode: String!
  entityId: ID!
  entityCode: String
  entityName: String
  relationshipCode: String
  isCompositeMember: Boolean!
}

type CompliancePopulationPreview {
  total: Int!
  scanned: Int!
  truncated: Boolean!
  rows: [CompliancePopulationRow!]!
}

# -------------------- Results --------------------

type CreateComplianceRuleResult {
  rule: ComplianceRule
  errors: [MutationError!]!
}

type UpdateComplianceRuleResult {
  rule: ComplianceRule
  errors: [MutationError!]!
}

type DeleteComplianceRuleResult {
  success: Boolean!
  errors: [MutationError!]!
}

type CreateComplianceRuleVersionResult {
  version: ComplianceRuleVersion
  errors: [MutationError!]!
}

type CreateComplianceScopeAssignmentResult {
  scopeAssignment: ComplianceScopeAssignment
  errors: [MutationError!]!
}

type DeleteComplianceScopeAssignmentResult {
  success: Boolean!
  errors: [MutationError!]!
}

type EvaluateComplianceRuleResult {
  run: ComplianceEvaluationRun
  errors: [MutationError!]!
}

type EnqueueComplianceRunResult {
  runId: ID
  errors: [MutationError!]!
}

# File: entity.graphql
# Generic Entity Type
type Entity {
  id: ID!
  entityCode: String!
  entityName: String!
  domainCode: String!
  domainName: String!
  templateCode: String
  templateName: String
  description: String
  isActive: Boolean!
  
  # Dynamic attributes from template
  attributes: JSONObject!

  # The template in force for this record, after overrides and inheritance.
  effectiveTemplate(asOfDate: Date): EffectiveTemplate
  
  # Relationships
  parentRelationships: [EntityRelationship!]!
  childRelationships: [EntityRelationship!]!
  
  # Lineage
  lineage: [FieldLineage!]

  # Materialized calculations for this entity, including whether a recalc is pending.
  calculatedAttributes: [CalculatedAttributeState!]!
  
  # Metadata
  metadata: JSONObject
  createdAt: DateTime!
  updatedAt: DateTime!
}

type EntityRelationship {
  parentEntityId: ID!
  parentEntityCode: String!
  parentEntityName: String!
  parentDomainCode: String!
  childEntityId: ID!
  childEntityCode: String!
  childEntityName: String!
  childDomainCode: String!
  relationshipType: String!
  relationshipCode: String!
  isPrimary: Boolean!
  # The link type's cardinality from relationship metadata (ONE_TO_MANY, MANY_TO_ONE, ONE_TO_ONE).
  # Read on a single record only; the record page uses it to place the link as parent or child.
  cardinality: String
  # Constituents of a composite related entity, such as a position's fund and security.
  members: [RelationshipMember!]!
}

type RelationshipMember {
  entityId: ID!
  entityCode: String!
  entityName: String!
  domainCode: String!
}

type EntityConnection {
  edges: [EntityEdge!]!
  pageInfo: PageInfo!
  totalCount: Int!
}

type EntityEdge {
  node: Entity!
  cursor: String!
}

enum EntitySearchMatch {
  NAME
  ALIAS
  PARENT
  RELATED
}

"""One entity hit from global search. Parent domains have depth 0."""
type EntitySearchHit {
  id: ID!
  entityCode: String!
  entityName: String!
  domainCode: String!
  domainName: String!
  depth: Int!
  match: EntitySearchMatch!
  matchedName: String
  matchedDomainName: String
  "True when the record is outside the caller's view scope. Search is not narrowed; these come after the others."
  outsideScope: Boolean
}

"""A field found from the words a person used: its code, name, description, or a stored alias."""
type AttributeSearchHit {
  attributeCode: String!
  attributeName: String
  description: String
  dataType: String
  """The entity type the field is on. For an alias match, the alias's entity type."""
  domainCode: String
  referenceDomainCode: String
  """The stored alias that matched, such as Ending NAV for NAV."""
  matchedAlias: String
  """ATTRIBUTE, ATTRIBUTE_ALIAS, or ENTITY_NAME. ENTITY_NAME means the words are a record's name, attributeCode entity_name."""
  match: String!
}

"""An entity type found from a word for it, such as Borrower for ISSUER."""
type EntityTypeSearchHit {
  domainCode: String!
  domainName: String
  matchedAlias: String
}

type AttributeSearchResult {
  attributes: [AttributeSearchHit!]!
  entityNames: [AttributeSearchHit!]!
  entityTypes: [EntityTypeSearchHit!]!
}

"""One table function from Excel: a query of a published report template, run for a record, as of a date."""
input TapRowsRequestInput {
  """The report template's id (the Template id row on a report workbook's Live settings)."""
  templateId: String!
  """The template query's key, such as tranches."""
  query: String!
  """Record code or name, of the template's record type."""
  record: String!
  """YYYY-MM-DD. Blank means today."""
  asOfDate: String
}

"""The rows of one table request. When it cannot be answered, error ('value' or 'na') and message say why."""
type TapRowsResult {
  ok: Boolean!
  error: String
  message: String
  """Each row's fields: numbers and ISO dates raw, coded values the template prints as words as those words."""
  rows: JSON
  """How many rows the query matched; more than rows holds when it was cut to 500."""
  total: Int!
  """The fields each row can have: the query's select."""
  fields: [String!]
  recordName: String
}

"""One TAP formula from Excel: an attribute of one record, as of a date."""
input TapRequestInput {
  """Attribute code, stored alias, or name. ENTITY_CODE and ENTITY_NAME are the record's own code and name."""
  attribute: String!
  """Record code, name, or another stored name."""
  entity: String!
  """YYYY-MM-DD. Blank means today."""
  asOfDate: String
}

"""The answer to one TAP request. When the cell cannot be answered, error and message say why and value is null."""
type TapValue {
  attribute: String!
  entity: String!
  asOfDate: String
  attributeCode: String
  attributeName: String
  dataType: String
  entityId: ID
  entityCode: String
  entityName: String
  domainCode: String
  """A number, text, or true/false. A date is text, YYYY-MM-DD."""
  value: JSON
  """NUMBER, TEXT, BOOLEAN, or DATE."""
  valueType: String
  """The day the winning stored value took effect. Null for a calculated or built-in value."""
  validFrom: String
  """INVALID_REQUEST, UNKNOWN_ATTRIBUTE, AMBIGUOUS_ATTRIBUTE, UNKNOWN_ENTITY, AMBIGUOUS_ENTITY, or NO_VALUE."""
  error: String
  message: String
  """For an ambiguous reference, the records or attributes that match, by code."""
  candidates: [String!]!
}

"""One manual entry asked for from Excel: an attribute of one record, from a date."""
input TapOverrideInput {
  """Attribute code, stored alias, or name, as in =TAP."""
  attribute: String!
  """Record code, name, or another stored name, as in =TAP."""
  entity: String!
  """First day the value holds, YYYY-MM-DD. Blank means today. It holds until it is cleared or a later manual entry replaces it."""
  validFrom: String
  """The new value as text. It is read the way a file load reads it: 1,250,000.50, 7.5%, 9/30/2026."""
  value: String!
  """currentText from the preview. When the record's value has changed since, the row is not written."""
  expected: String
  """This row's reason. The submission's reason is used when blank."""
  reason: String
}

"""What a manual entry from Excel would do, or did."""
type TapOverridePlan {
  attribute: String!
  entity: String!
  validFrom: String
  attributeCode: String
  attributeName: String
  dataType: String
  entityId: ID
  entityCode: String
  entityName: String
  domainCode: String
  """The value in force on validFrom today."""
  currentValue: JSON
  """currentValue as text. Send it back as expected."""
  currentText: String!
  """The value as it will be stored, typed like a TAP result."""
  newValue: JSON
  newText: String
  """READY, SAVED, UNCHANGED, STALE, DUPLICATE, INVALID_REQUEST, INVALID_VALUE, NOT_EDITABLE, NO_ACCESS, UNKNOWN_ATTRIBUTE, AMBIGUOUS_ATTRIBUTE, UNKNOWN_ENTITY, AMBIGUOUS_ENTITY, or FAILED."""
  status: String!
  message: String
  candidates: [String!]!
}

"""Another name of one record."""
type EntityAlias {
  id: ID!
  aliasLabel: String!
  aliasCode: String!
  aliasKind: String!
}

"""A word this entity type uses for the record name."""
type EntityNameAlias {
  aliasLabel: String!
  aliasCode: String!
}

input SaveEntityAliasInput {
  id: ID
  entityId: ID!
  aliasLabel: String!
  """A catalog code such as PROJECT_NAME. Omitted when the words themselves are the name."""
  aliasCode: String
}

type SaveEntityAliasResult {
  alias: EntityAlias
  errors: [MutationError!]!
}

input EntityFilter {
  domainCode: String
  templateCode: String
  entityCode: String
  entityName: String
  isActive: Boolean
  # Attribute-based filters
  attributes: JSONObject
  # Relationship filters
  hasParent: EntityRelationshipFilter
  hasChild: EntityRelationshipFilter
  # A list of one entity type is narrowed by the caller's view scope. True reads every record.
  ignoreViewScope: Boolean
}

input EntityRelationshipFilter {
  # The related record: one id, several ids, or a code.
  entityId: ID
  entityIds: [ID!]
  entityCode: String
  # The related record's entity type.
  domainCode: String
  # The link's code, such as STATEMENT_ISSUER.
  relationshipCode: String
  relationshipType: String
}

input CreateEntityInput {
  entityCode: String!
  entityName: String!
  domainCode: String!
  templateCode: String
  description: String
  clientId: ID
  attributes: JSONObject!
  """Day the attribute values hold from. Defaults to today; use the record's effective day, or the date on screen, so the values are visible there."""
  asOfDate: Date
  parentRelationships: [EntityRelationshipInput!]
  childRelationships: [EntityRelationshipInput!]
}

input UpdateEntityInput {
  id: ID!
  entityName: String
  description: String
  isActive: Boolean
  attributes: JSONObject
  """Date the attribute edit is effective. Use the date on screen so the new value is visible there."""
  asOfDate: Date
  parentRelationships: [EntityRelationshipInput!]
  childRelationships: [EntityRelationshipInput!]
}

input EntityRelationshipInput {
  parentEntityId: ID!
  childEntityId: ID!
  relationshipType: String!
  relationshipCode: String!
  isPrimary: Boolean
  validFrom: Date!
}

type CreateEntityResult {
  entity: Entity
  errors: [MutationError!]!
}

type UpdateEntityResult {
  entity: Entity
  errors: [MutationError!]!
}

# Relationship Type Metadata
type RelationshipType {
  id: ID!
  relationshipCode: String!
  relationshipName: String!
  parentDomainCode: String
  childDomainCode: String
  description: String
  isActive: Boolean!
  isRequired: Boolean!
  cardinality: String!
  compositeKey: [String!]!
  # Stored side (PARENT or CHILD) whose record chooses the template for the other side.
  templateFromSide: String
  # Side (PARENT or CHILD) whose record's responsibility or follow reaches the record on the other side.
  # When the two entity types differ it names the entity type, whichever way a link is stored. Null: coverage stops here.
  coverageFromSide: String
  clientId: ID
  clientName: String
}

# Which template a record uses, and where it came from.
# source: OVERRIDE (set on the record), INHERITED (chosen on a linked record),
# OWN (the record's own template), NONE.
type EffectiveTemplate {
  entityId: ID!
  templateId: ID
  templateCode: String
  templateName: String
  source: String!
  fromEntityId: ID
  fromEntityName: String
  relationshipCode: String
  onDate: Date
}

type TemplateOption {
  id: ID!
  templateCode: String!
  templateName: String!
}

type EntityTemplateChoice {
  id: ID!
  entityId: ID!
  relationshipCode: String
  templateId: ID!
  templateCode: String!
  templateName: String!
  validFrom: Date
  validTo: Date
}

# One thing a record can choose a template for: the records linked to it
# through a relationship, or itself when relationshipCode is null.
type TemplateChoiceSlot {
  entityId: ID!
  relationshipCode: String
  relationshipName: String
  domainCode: String!
  domainName: String!
  templates: [TemplateOption!]!
  choices: [EntityTemplateChoice!]!
}

input SetEntityTemplateChoiceInput {
  entityId: ID!
  relationshipCode: String
  templateId: ID
  effectiveFrom: Date
}

type SetEntityTemplateChoiceResult {
  success: Boolean!
  choices: [EntityTemplateChoice!]!
  errors: [MutationError!]!
}

type CreateRelationshipResult {
  relationship: EntityRelationship
  errors: [MutationError!]!
}

type UpdateRelationshipResult {
  relationship: EntityRelationship
  errors: [MutationError!]!
}

type DeleteRelationshipResult {
  success: Boolean!
  errors: [MutationError!]!
}

input UpdateRelationshipInput {
  id: ID!
  isPrimary: Boolean
  validFrom: Date
  validTo: Date
}

# Metadata creation inputs
input CreateDomainTypeInput {
  domainCode: String!
  domainName: String!
  description: String
  clientId: ID
  groupCode: String
  parentDomainCode: String
  isCore: Boolean
  enabledForSearch: Boolean
}

type CreateDomainTypeResult {
  domainType: DomainTypeRecord
  errors: [MutationError!]!
}

input CreateAttributeInput {
  attributeCode: String!
  attributeName: String!
  dataType: String!
  description: String
  unitOfMeasure: String
  validationRegex: String
  isRequired: Boolean
  isMultiValued: Boolean
  referenceDomainCode: String
  domainCode: String
  displaySection: String
  displayGroup: Int
  clientId: ID
  """Why this is a different field when the duplicate check finds it is most likely an existing one."""
  notSameReason: String
}

type CreateAttributeResult {
  attribute: AttributeDefinition
  errors: [MutationError!]!
}

input CreateTemplateInput {
  templateCode: String!
  domainCode: String!
  templateName: String!
  description: String
  clientId: ID
}

type CreateTemplateResult {
  template: Template
  errors: [MutationError!]!
}

input UpdateTemplateInput {
  templateName: String
  description: String
  isActive: Boolean
  applicabilityRules: JSON
}

type UpdateTemplateResult {
  template: Template
  errors: [MutationError!]!
}

input AssignAttributeInput {
  templateId: ID!
  attributeId: ID!
  isRequired: Boolean
  precedenceRank: Int
  displayOrder: Int
  displayLabel: String
  defaultPrecedenceChain: [String!]
}

type AssignAttributeResult {
  assignment: TemplateAttribute
  errors: [MutationError!]!
}

input UpdateTemplateAttributeInput {
  templateId: ID!
  attributeId: ID!
  isRequired: Boolean
  precedenceRank: Int
  displayOrder: Int
  displayLabel: String
}

type UpdateTemplateAttributeResult {
  assignment: TemplateAttribute
  errors: [MutationError!]!
}

input UpdateTemplateSourcePreferenceInput {
  templateId: ID!
  attributeId: ID!
  defaultPrecedenceChain: [String!]!
}

type UpdateTemplateSourcePreferenceResult {
  assignment: TemplateAttribute
  errors: [MutationError!]!
}

input ReorderTemplateAttributesInput {
  templateId: ID!
  attributeIds: [ID!]!
}

type ReorderTemplateAttributesResult {
  success: Boolean!
  errors: [MutationError!]!
}

# Scalar for JSON objects
scalar JSONObject

# Domain Type Record (used for managing domain types)
type DomainGroup {
  id: ID!
  groupCode: String!
  groupName: String!
  description: String
  color: String!
  displayOrder: Int!
}

input CreateDomainGroupInput {
  groupName: String!
  description: String
}

type CreateDomainGroupResult {
  group: DomainGroup
  errors: [MutationError!]!
}

type DomainTypeRecord {
  id: ID!
  domainCode: String!
  # What the client this session is working in calls the type; the catalog's name otherwise.
  domainName: String!
  # The catalog's own name. Edit screens write this one.
  catalogName: String!
  # The catalog's own flag. isActive is also false when the client this session is working in turned the type off.
  catalogIsActive: Boolean!
  # True when the client this session is working in turned the type off.
  hiddenForClient: Boolean!
  description: String
  isActive: Boolean!
  createdAt: DateTime!
  updatedAt: DateTime!
  clientId: ID
  clientName: String
  isCore: Boolean!
  displayOrder: Int!
  enabledForSearch: Boolean!
  parentDomainCode: String
  group: DomainGroup
  ownedAttributeCount: Int!
  sharedAttributeCount: Int!
  templateCount: Int!
}

# One field of an entity type, as the client settings screen lists it.
type ClientCatalogField {
  attributeId: ID!
  attributeCode: String!
  attributeName: String!
  displaySection: String!
  isRequired: Boolean!
  isDerived: Boolean!
  # False when the catalog hides the field for every client.
  catalogIsVisible: Boolean!
  # True when this client hides it.
  hidden: Boolean!
  # Records of this type holding a value today. Null when it could not be counted.
  recordsWithValue: Int
}

# What one client calls an entity type, and which of its fields it hides.
# The client is the one the session is working in: the client being simulated,
# or the person's only client. clientId is null when there is no single client.
# Another word for an entity type. A shared one is read by every client;
# the client's own wins over a shared alias that uses the same words.
type ClientTypeAlias {
  id: ID!
  label: String!
  shared: Boolean!
}

type ClientCatalogSettings {
  clientId: ID
  clientName: String
  canEdit: Boolean!
  domainCode: String!
  catalogName: String!
  displayName: String
  recordCount: Int
  aliases: [ClientTypeAlias!]!
  fields: [ClientCatalogField!]!
}

# One field in a client's catalog tree.
type ClientCatalogTreeField {
  attributeId: ID!
  attributeCode: String!
  catalogName: String!
  # What the client calls the field, when it has its own name.
  displayName: String
  sectionName: String!
  sortOrder: Int!
  isRequired: Boolean!
  isDerived: Boolean!
  # False when the catalog hides the field for every client.
  catalogIsVisible: Boolean!
  # True when this client hides it.
  hidden: Boolean!
}

type ClientCatalogTreeSection {
  sectionName: String!
  displayOrder: Int!
}

# One entity type in a client's catalog tree. The whole-tree list leaves
# sections and fields out (fieldsLoaded false); clientCatalogType returns them.
type ClientCatalogTreeType {
  domainCode: String!
  catalogName: String!
  displayName: String
  # The client turned the whole type off.
  hidden: Boolean!
  catalogIsActive: Boolean!
  clientOwned: Boolean!
  # False when a curated client's modules do not include the type.
  inModules: Boolean!
  groupCode: String
  groupName: String
  groupOrder: Int!
  displayOrder: Int!
  parentDomainCode: String
  fieldCount: Int!
  hiddenFieldCount: Int!
  renamedFieldCount: Int!
  fieldsLoaded: Boolean!
  aliases: [ClientTypeAlias!]!
  sections: [ClientCatalogTreeSection!]!
  fields: [ClientCatalogTreeField!]!
}

# One client's catalog: every entity type it can have, what it calls each,
# and what it turned off.
type ClientCatalogTree {
  clientId: ID!
  clientName: String
  canEdit: Boolean!
  # True when the caller's own session is working in this client.
  sessionClient: Boolean!
  types: [ClientCatalogTreeType!]!
}

type ClientCatalogTypeResult {
  success: Boolean!
  errors: [MutationError!]!
  type: ClientCatalogTreeType
}

# The one client this session is working in. clientId is null when there is none or several.
type SessionCatalogClient {
  clientId: ID
  clientName: String
  canEdit: Boolean!
}

# Active-record count for one entity type. Counted from master entities,
# not the aggregated read projection, so large domains stay fast.
type DomainRecordCount {
  domainCode: String!
  totalCount: Int!
  # Active records within the caller's view scope. Null when the scope does not narrow this type.
  scopedCount: Int
}

# Domain Type mutation inputs and results
input UpdateDomainTypeInput {
  id: ID!
  domainName: String
  description: String
  isActive: Boolean
  groupCode: String
  parentDomainCode: String
  isCore: Boolean
  displayOrder: Int
  enabledForSearch: Boolean
}

type UpdateDomainTypeResult {
  domainType: DomainTypeRecord
  errors: [MutationError!]!
}

type DeleteDomainTypeResult {
  success: Boolean!
  errors: [MutationError!]!
}

# File: filters.graphql
# Filter Input Types

input StringFilter {
  equals: String
  contains: String
  startsWith: String
  endsWith: String
  in: [String!]
  notIn: [String!]
}

input FloatRangeFilter {
  equals: Float
  gt: Float
  gte: Float
  lt: Float
  lte: Float
  between: [Float!]
}

input IntRangeFilter {
  equals: Int
  gt: Int
  gte: Int
  lt: Int
  lte: Int
  between: [Int!]
}

input DateRangeFilter {
  equals: Date
  gt: Date
  gte: Date
  lt: Date
  lte: Date
  between: [Date!]
}

input DateTimeRangeFilter {
  equals: DateTime
  gt: DateTime
  gte: DateTime
  lt: DateTime
  lte: DateTime
  between: [DateTime!]
}

input IDFilter {
  equals: ID
  in: [ID!]
  notIn: [ID!]
}

input BooleanFilter {
  equals: Boolean
}

# Common Attribute Input
input AttributeInput {
  attributeCode: String!
  value: String
  valueNumeric: Float
  valueDate: Date
  valueTimestamp: DateTime
  valueBoolean: Boolean
  validFrom: Date
  sourceId: ID
  confidenceScore: Float
}

# File: intersection.graphql
# Intersection Types: Generic composite entity framework

# Intersection Type Definition (metadata)
type IntersectionType {
  id: ID!
  intersectionCode: String!
  intersectionName: String!
  description: String
  isActive: Boolean!
  members: [IntersectionTypeMember!]!
  createdAt: DateTime!
  updatedAt: DateTime!
}

# Intersection Type Member (defines which entity domains compose this intersection)
type IntersectionTypeMember {
  id: ID!
  intersectionTypeId: ID!
  domainCode: String!
  memberRole: String!
  isRequired: Boolean!
  displayOrder: Int!
}

# Intersection Instance (actual intersection record)
type Intersection {
  id: ID!
  intersectionCode: String!
  intersectionTypeCode: String!
  intersectionTypeName: String!
  
  # Members (constituent entities)
  members: [IntersectionMember!]!
  
  # Attributes (intersection-specific data)
  attributes: JSONObject!
  
  # Temporal
  validFrom: Date!
  validTo: Date!
  
  # Metadata
  metadata: JSONObject
  createdAt: DateTime!
  updatedAt: DateTime!
}

# Intersection Member (links intersection to constituent entity)
type IntersectionMember {
  memberRole: String!
  entityId: ID!
  entityCode: String!
  entityName: String!
  domainCode: String!
}

type IntersectionConnection {
  edges: [IntersectionEdge!]!
  pageInfo: PageInfo!
  totalCount: Int!
}

type IntersectionEdge {
  node: Intersection!
  cursor: String!
}

input IntersectionFilter {
  intersectionTypeCode: String
  intersectionCode: String
  memberEntityId: ID
  memberRole: String
  isActive: Boolean
}

input CreateIntersectionTypeInput {
  intersectionCode: String!
  intersectionName: String!
  description: String
  members: [IntersectionTypeMemberInput!]!
}

input IntersectionTypeMemberInput {
  domainCode: String!
  memberRole: String!
  isRequired: Boolean
  displayOrder: Int
}

type CreateIntersectionTypeResult {
  intersectionType: IntersectionType
  errors: [MutationError!]!
}

input UpdateIntersectionTypeInput {
  id: ID!
  intersectionName: String
  description: String
  isActive: Boolean
}

type UpdateIntersectionTypeResult {
  intersectionType: IntersectionType
  errors: [MutationError!]!
}

type DeleteIntersectionTypeResult {
  success: Boolean!
  errors: [MutationError!]!
}

input CreateIntersectionInput {
  intersectionCode: String!
  intersectionTypeCode: String!
  members: [IntersectionMemberInput!]!
  attributes: JSONObject
  validFrom: Date!
  metadata: JSONObject
}

input IntersectionMemberInput {
  entityId: ID!
  memberRole: String!
}

type CreateIntersectionResult {
  intersection: Intersection
  errors: [MutationError!]!
}

input UpdateIntersectionInput {
  id: ID!
  members: [IntersectionMemberInput!]
  attributes: JSONObject
  metadata: JSONObject
}

type UpdateIntersectionResult {
  intersection: Intersection
  errors: [MutationError!]!
}

type DeleteIntersectionResult {
  success: Boolean!
  errors: [MutationError!]!
}

# File: tenancy.graphql
# Multi-tenant client/user management: tenants, membership, RBAC, entity ACLs, entering a client

type Client {
  id: ID!
  clientCode: String!
  clientName: String!
  isActive: Boolean!
  isInternal: Boolean!
  createdAt: DateTime!
  # When true, this client sees only the modules last saved for it.
  curatedModules: Boolean!
  moduleCodes: [String!]!
}

# A product area a tenant admin can turn on for a curated client.
type ClientModule {
  code: String!
  name: String!
  description: String!
  domainCodes: [String!]!
  surfaceCodes: [String!]!
  workflowCodes: [String!]!
  toolHrefs: [String!]!
}

# One item switched on or off for a curated client, apart from its modules.
type ClientFeatureChoice {
  kind: String!
  code: String!
  on: Boolean!
}

# An item a curated client has: kind is domain, surface, workflow or tool.
type ClientFeatureGrant {
  kind: String!
  code: String!
}

type ClientFeatureWorkflow {
  code: String!
  name: String!
}

# What a client has on. A full-catalog client (curated false) has everything.
type ClientFeatures {
  clientId: ID!
  curated: Boolean!
  canEdit: Boolean!
  grants: [ClientFeatureGrant!]!
  choices: [ClientFeatureChoice!]!
  workflows: [ClientFeatureWorkflow!]!
}

type Role {
  id: ID!
  clientId: ID
  roleCode: String!
  roleName: String!
  description: String
  isSystemRole: Boolean!
  permissionCodes: [String!]!
  """PROFILE (a job a person is set up as), ADD_ON (stacked on a profile) or SERVICE (a service account, never offered for a person)."""
  profileKind: String!
  sortOrder: Int!
}

"""A right a role can hold, with the area it belongs to (docs/ROLES.md)."""
type Right {
  code: String!
  label: String!
  area: String!
  description: String
  sortOrder: Int!
}

type Profile {
  id: ID!
  email: String
  displayName: String
  isTenantAdmin: Boolean!
  isActive: Boolean!
}

type ClientUser {
  id: ID!
  clientId: ID!
  userId: ID!
  isActive: Boolean!
  profile: Profile
  roles: [Role!]!
}

type EntityGrant {
  id: ID!
  clientId: ID!
  entityId: ID!
  granteeType: String!
  userId: ID
  roleId: ID
  granteeLabel: String
  accessLevel: String!
  includeChildren: Boolean!
  createdAt: DateTime!
}

# A client the signed-in person has their own account in (tenancy.my_clients).
type ClientMembership {
  clientId: ID!
  clientCode: String!
  clientName: String!
  # True for the client this sign-in is in.
  isCurrent: Boolean!
  lastEnteredAt: DateTime
}

type WorkingClient {
  clientId: ID!
  clientCode: String!
  clientName: String!
}

type EnterClientResult {
  success: Boolean!
  clientId: ID
  errors: [MutationError!]!
}

type Me {
  id: ID!
  email: String
  displayName: String
  # How the assistant words answers: business, steward or technical.
  chatVoice: String!
  # The person's own notes to the assistant.
  chatInstructions: String
  isTenantAdmin: Boolean!
  # True for tenant admins and for client members who manage users, roles, or entity access.
  canAccessAdmin: Boolean!
  # True when the caller may assign which roles can open an entity.
  canManageEntityAccess: Boolean!
  clients: [Client!]!
  # Every active client the person has their own account in. A client is entered only through one of these.
  memberships: [ClientMembership!]!
  # The client this sign-in is in, or null when it has entered none.
  workingClient: WorkingClient
}

"A record's code, name and type."
type EntityIdentity {
  entityId: ID!
  entityCode: String!
  entityName: String!
  domainCode: String!
}

type EntityAccessRecord {
  entityId: ID!
  clientId: ID!
  entityCode: String!
  entityName: String!
  domainCode: String!
  restricted: Boolean!
  grants: [EntityGrant!]!
}

input EntityRoleGrantInput {
  roleId: ID!
  accessLevel: String!
}

type UpdateProfileResult {
  success: Boolean!
  profile: Me
  errors: [MutationError!]!
}

input UpdateProfileInput {
  displayName: String
  chatVoice: String
  chatInstructions: String
}

type ClientWarmRow {
  question: String!
  label: String!
  shownOn: String
  note: String
  "False when the answer is worked out in the app: kept when opened, not ready in the background."
  canWarm: Boolean!
  sharedWarm: Boolean!
  "This client's own choice; null follows the shared default."
  clientWarm: Boolean
  "What is in force for this client."
  warm: Boolean!
  chosenAt: DateTime
  "Distinct asks by this client's people in the last 7 days."
  askedLastWeek: Int!
}

type MutationResult {
  success: Boolean!
  errors: [MutationError!]!
}

input CreateClientInput {
  clientCode: String!
  clientName: String!
  adminEmail: String
  # Opt in to a curated experience. Omitted or false keeps the full catalog.
  curatedModules: Boolean
  moduleCodes: [String!]
}

input CreateRoleInput {
  clientId: ID!
  roleCode: String!
  roleName: String!
  description: String
  permissionCodes: [String!]!
}

input InviteUserInput {
  clientId: ID!
  email: String!
  roleIds: [ID!]!
}

input AssignRoleInput {
  clientId: ID!
  userId: ID!
  roleId: ID!
}

input GrantEntityAccessInput {
  clientId: ID!
  entityId: ID!
  granteeType: String!
  userId: ID
  roleId: ID
  accessLevel: String!
  includeChildren: Boolean!
}

# Per-client sign-in rules. A tenant admin chooses password, Microsoft Entra ID,
# SAML 2.0, and OpenID Connect for each client. Email domains select the rules.
type ClientAuthRequirements {
  clientId: ID!
  passwordEnabled: Boolean!
  mfaRequired: Boolean!
  emailDomains: [String!]!
}

type ClientIdentityProvider {
  id: ID!
  clientId: ID!
  provider: String!
  displayName: String
  emailDomain: String
  azureTenantId: String
  samlMetadataUrl: String
  oidcIssuer: String
  oidcClientId: String
  oidcIdentifier: String
  ssoProviderId: String
  registrationStatus: String!
  registrationError: String
  isEnabled: Boolean!
}

input UpdateClientAuthRequirementsInput {
  clientId: ID!
  passwordEnabled: Boolean!
  mfaRequired: Boolean!
  emailDomains: [String!]!
}

input UpsertClientIdentityProviderInput {
  id: ID
  clientId: ID!
  provider: String!
  displayName: String
  emailDomain: String
  azureTenantId: String
  samlMetadataUrl: String
  samlMetadataXml: String
  oidcIssuer: String
  oidcClientId: String
  oidcClientSecret: String
  isEnabled: Boolean
}

# File: referencelist.graphql
# Reference List Types

type ReferenceListSummary {
  id: ID!
  listCode: String!
  listName: String!
  domainCode: String
  description: String
  isActive: Boolean!
  activeValueCount: Int!
  totalValueCount: Int!
  totalSynonymCount: Int!
  linkedAttributeCount: Int!
  createdAt: DateTime!
  updatedAt: DateTime!
}

type ReferenceListDetail {
  id: ID!
  listCode: String!
  listName: String!
  domainCode: String
  description: String
  isActive: Boolean!
  activeValueCount: Int!
  totalValueCount: Int!
  totalSynonymCount: Int!
  linkedAttributeCount: Int!
  createdAt: DateTime!
  updatedAt: DateTime!
  values: [ReferenceListValue!]!
}

type ReferenceListValue {
  id: ID!
  listId: ID!
  valueCode: String!
  valueLabel: String!
  displayOrder: Int!
  synonyms: [String!]
  isActive: Boolean!
  # The value this one sits under, for lists that form a tree
  parentValueId: ID
  parentValueCode: String
  level: Int
  createdAt: DateTime!
  updatedAt: DateTime!
}

type NormalizationResult {
  normalized: Boolean!
  input: String!
  canonicalCode: String
  canonicalLabel: String
  matchType: String
  confidence: String
  message: String
}

input CreateReferenceListInput {
  listCode: String!
  listName: String!
  domainCode: String
  description: String
}

input UpdateReferenceListInput {
  id: ID!
  listName: String
  description: String
  isActive: Boolean
}

input AddReferenceListValueInput {
  listCode: String!
  valueCode: String!
  valueLabel: String!
  displayOrder: Int
  synonyms: [String!]
}

input UpdateReferenceListValueInput {
  id: ID!
  valueCode: String
  valueLabel: String
  displayOrder: Int
  synonyms: [String!]
  isActive: Boolean
}

input AddSynonymsInput {
  valueId: ID!
  synonyms: [String!]!
}

type CreateReferenceListResult {
  referenceList: ReferenceListDetail
  errors: [MutationError!]!
}

type UpdateReferenceListResult {
  referenceList: ReferenceListSummary
  errors: [MutationError!]!
}

type DeleteReferenceListResult {
  success: Boolean!
  errors: [MutationError!]!
}

type ReferenceListValueResult {
  value: ReferenceListValue
  errors: [MutationError!]!
}

type DeleteReferenceListValueResult {
  success: Boolean!
  errors: [MutationError!]!
}

type LinkAttributeToListResult {
  attribute: AttributeDefinition
  errors: [MutationError!]!
}

type MatchRuleClause {
  id: ID!
  clauseCode: String!
  attributeCodes: [String!]!
  useEntityName: Boolean!
  algorithm: String!
  threshold: Float!
  weight: Float!
  deterministic: Boolean!
  isActive: Boolean!
}

type MatchRule {
  id: ID!
  ruleCode: String!
  ruleName: String!
  description: String
  minScore: Float!
  """A file's value matches a record on its own at this score or above. Null: 97."""
  autoScore: Float
  """Record types whose names a file load scores with this rule. Empty: none."""
  domainCodes: [String!]!
  isActive: Boolean!
  clauses: [MatchRuleClause!]!
}

type MergeReason {
  clauseCode: String!
  algorithm: String!
  label: String!
  leftValue: String!
  rightValue: String!
  leftAttribute: String!
  rightAttribute: String!
  similarity: Float!
  deterministic: Boolean!
}

type MergeEntityRef {
  id: ID!
  entityCode: String!
  entityName: String!
  domainCode: String!
  # When the record was created. The older record of a pair is kept.
  createdAt: DateTime
  # Relationships that move onto the kept record if this one is retired.
  relationshipCount: Int!
  # The record's direct children, used to plan which children move and which collide.
  children: [MergeChildRecord!]!
  "Where the record sits: its parent chain and identifier. Null where it was not read (a merge preview)."
  context: RecordContext
}

# A direct child of a merge candidate.
type MergeChildRecord {
  id: ID!
  entityCode: String!
  entityName: String!
  domainCode: String!
  createdAt: DateTime
  # Records below this child, grandchildren included.
  descendantCount: Int!
}

type MergeCandidate {
  score: Int!
  ruleCode: String!
  ruleName: String!
  reasons: [MergeReason!]!
  "The two records' identifier and matched fields side by side, differences first. survivorValue is left's, retiredValue right's."
  fields: [MergeFieldComparison!]!
  left: MergeEntityRef!
  right: MergeEntityRef!
}

type MergeCandidateResult {
  candidates: [MergeCandidate!]!
  scannedCount: Int!
  truncated: Boolean!
}

type MergeFieldComparison {
  attributeCode: String!
  "The field's name where it was read with the record's identifier."
  attributeName: String
  survivorValue: String
  retiredValue: String
  status: String!
}

type MergePreview {
  survivor: MergeEntityRef!
  retired: MergeEntityRef!
  score: Int!
  ruleName: String
  reasons: [MergeReason!]!
  fields: [MergeFieldComparison!]!
  relationshipsToMove: Int!
}

type MergeEntitiesResult {
  success: Boolean!
  survivorId: ID
  retiredId: ID
  attributesCopied: Int
  relationshipsMoved: Int
  intersectionsMoved: Int
  positionsMoved: Int
  errors: [MutationError!]!
}

type EntityGraphNode {
  id: ID!
  entityCode: String!
  entityName: String!
  domainCode: String!
  depth: Int!
  direction: String!
}

type EntityGraphEdge {
  id: ID!
  parentEntityId: ID!
  childEntityId: ID!
  relationshipCode: String!
  relationshipType: String!
  isPrimary: Boolean!
  metadata: JSON
}

type EntityGraph {
  rootId: ID!
  nodes: [EntityGraphNode!]!
  edges: [EntityGraphEdge!]!
}

# The client's entity model as one graph, for the data fabric pop-out:
# records, the links between them, the sources behind their values and the dates on each.
type DataFabricSourceUse {
  sourceCode: String!
  values: Int!
}

type DataFabricNode {
  id: ID!
  code: String!
  name: String!
  domainCode: String!
  since: String!
  degree: Int!
  valueCount: Int!
  sources: [DataFabricSourceUse!]!
  records: Int
}

type DataFabricEdge {
  id: ID!
  parentId: ID!
  childId: ID!
  code: String!
  validFrom: String!
  validTo: String!
  knownFrom: String!
  knownTo: String!
  links: Int
  counts: [Int!]
}

type DataFabricSource {
  code: String!
  name: String!
  type: String!
  rank: Int
  values: Int!
  entities: Int!
}

type DataFabricAttribute {
  code: String!
  name: String!
  dataType: String!
  timeVarying: Boolean!
  refDomain: String
  values: Int!
}

type DataFabricDomain {
  code: String!
  name: String!
  groupName: String!
  parentDomainCode: String
  color: String!
  entities: Int!
  attributes: [DataFabricAttribute!]!
  attributeCount: Int!
  timeVaryingCount: Int!
  referenceCount: Int!
}

type DataFabricLinkType {
  code: String!
  name: String!
  parentDomain: String
  childDomain: String
  cardinality: String!
  declared: Boolean!
  links: Int!
}

type DataFabricTotals {
  linksRead: Int!
  entitiesLinked: Int!
  truncated: Boolean!
  valuesRead: Int!
  sampledRecords: Int!
}

type DataFabric {
  level: String!
  asOfDate: String!
  knowledgeDate: String
  focusId: ID
  nodes: [DataFabricNode!]!
  edges: [DataFabricEdge!]!
  sources: [DataFabricSource!]!
  domains: [DataFabricDomain!]!
  linkTypes: [DataFabricLinkType!]!
  totals: DataFabricTotals!
}

input MergeCandidateFilter {
  entityId: ID
  query: String
  ruleCode: String
  limit: Int
}

input MergeFieldChoiceInput {
  attributeCode: String!
  takeFrom: String!
}

input MatchClauseInput {
  id: ID
  clauseCode: String!
  attributeCodes: [String!]!
  useEntityName: Boolean!
  algorithm: String!
  threshold: Float!
  weight: Float!
  deterministic: Boolean!
  isActive: Boolean!
}

input UpdateMatchRuleInput {
  id: ID!
  ruleName: String
  description: String
  minScore: Float
  autoScore: Float
  domainCodes: [String!]
  isActive: Boolean
  clauses: [MatchClauseInput!]
}

input CreateMatchRuleInput {
  ruleCode: String!
  ruleName: String!
  description: String
  minScore: Float!
  autoScore: Float
  domainCodes: [String!]
  clauses: [MatchClauseInput!]!
}

type UpdateMatchRuleResult {
  rule: MatchRule
  errors: [MutationError!]!
}

# File: allocation.graphql

input AllocationAdjustmentInput {
  fundId: ID!
  trancheId: String!
  type: String!
  amount: Float
  reasonCode: String
  note: String
  "A position already on the books. The preview keeps it until the allocation is cleared."
  saved: Boolean
}

input AllocationHoldInput {
  trancheId: ID!
  holdPct: Float!
}

type AllocationCell {
  trancheId: ID!
  eligible: Boolean!
  amount: Float!
  systemAmount: Float!
  capReason: String
  exclusionKind: String
  exclusionCode: String
  exclusionText: String
  overridden: Boolean!
  reasonCode: String
  imbalance: Boolean!
}

type AllocationRow {
  fundId: ID!
  fundName: String!
  parentFundId: ID
  level: String!
  availableCapital: Float!
  nav: Float!
  total: Float!
  cash: Float
  undrawn: Float
  line: Float
  reserve: Float
  issuerLimit: Float
  sponsorLimit: Float
  unfundedLimit: Float
  cells: [AllocationCell!]!
}

type AllocationTrancheResult {
  id: ID!
  name: String!
  size: Float!
  holdPct: Float!
  unfunded: Boolean!
  instrumentType: String!
  targetAmount: Float!
  allocated: Float!
  rank: Int
  label: String
  pricing: String
  callProtection: String
  equityLinked: Boolean
  coverage: String
  tickingFee: String
  status: String
  securityId: ID
}

# Firm-wide performance (lib/performance.ts). Rates and multiples are decimals: 0.12 is 12 percent.
input PerformanceWindowInput {
  key: String!
  label: String
  # Null for inception to date. The opening value is read on this day.
  startDate: Date
  # Defaults to the As Of date and never passes it.
  endDate: Date
}

input PerformanceFilterInput {
  includeFundIds: [ID!]
  excludeFundIds: [ID!]
  includeDealIds: [ID!]
  excludeDealIds: [ID!]
  includeSectors: [String!]
  excludeSectors: [String!]
}

type PerformanceMetrics {
  irr: Float
  moic: Float
  dpi: Float
  rvpi: Float
  paidIn: Float!
  distributed: Float!
  opening: Float!
  closing: Float!
  gain: Float!
  legs: Int!
  # Positions or accounts left out: a value but nothing put in during the window.
  excluded: Int!
}

type PerformanceGroup {
  # TOTAL, FAMILY, FUND, DEAL, DEAL_FUND, TRANCHE, TRANCHE_FUND, SECTOR, SECTOR_DEAL, SECTOR_TRANCHE, POSITION, INVESTOR or INVESTOR_FUND.
  # A TRANCHE pools every fund that holds the deal tranche; a TRANCHE_FUND is one fund's share of it.
  # A SECTOR_DEAL is a deal's positions in one sector; a SECTOR_TRANCHE is a tranche's, under its SECTOR_DEAL.
  dimension: String!
  key: String!
  label: String!
  entityId: ID
  parentKey: String
  # Asset level, from position cash flows and market values.
  gross: PerformanceMetrics
  # LP level, from capital account statements.
  net: PerformanceMetrics
  # The last capital account statement date net runs to, when it is before the window's end.
  netEndDate: String
  # Gross over the same dates as net (window start to netEndDate). Gross to net compares net with this.
  grossAtNetEnd: PerformanceMetrics
  positionIds: [ID!]!
  accountIds: [String!]!
}

type PerformanceWindowResult {
  key: String!
  label: String!
  startDate: String
  endDate: String!
  # True when a deal or sector filter is set: capital accounts are not held by deal or sector.
  netExcluded: Boolean!
  total: PerformanceGroup!
  groups: [PerformanceGroup!]!
  # The cash flows each measured position and capital account puts into this window's returns.
  # A group's IRR is the XIRR of its positionIds' (gross) or accountIds' (net) legs together.
  # Large: ask for it when a drill-down opens, with ids set to that group's members.
  legs(ids: [String!]): [PerformanceLeg!]!
}

type PerformanceLeg {
  # GROSS: a position. NET: a capital account series.
  basis: String!
  id: String!
  flows: [PerformanceSolvedFlow!]!
}

type PerformanceSolvedFlow {
  date: String!
  # Signed from the investor's side: money in negative.
  amount: Float!
  # OPENING and CLOSING are the window's values; FLOW is cash that moved.
  kind: String!
  # The cash flow or statement record. Null for a position's market value.
  recordId: ID
}

type PerformanceFund {
  id: ID!
  code: String!
  name: String!
  familyId: ID!
  isFamily: Boolean!
  vintage: String
  strategy: String
  reportedNetIrr: Float
  reportedGrossIrr: Float
  nav: Float
}

type PerformanceFlow {
  id: ID!
  date: String!
  amount: Float!
  type: String
}

type PerformanceMark {
  date: String!
  value: Float
}

type PerformancePosition {
  id: ID!
  name: String!
  fundId: ID!
  dealId: ID
  trancheId: ID
  securityId: ID
  issuerId: ID
  issuerName: String
  sector: String
  # ISSUER when the sector is the issuer's SECTOR, DEAL when it falls back to DEAL_SECTOR.
  sectorFrom: String
  flows: [PerformanceFlow!]!
  marks: [PerformanceMark!]!
}

type PerformanceDeal {
  id: ID!
  name: String!
  sector: String
}

type PerformanceTranche {
  id: ID!
  name: String!
  dealId: ID!
}

type PerformanceInvestor {
  id: ID!
  name: String!
  type: String
}

type PerformanceStatement {
  recordId: ID
  recordName: String!
  periodEnd: String!
  contributions: Float!
  distributions: Float!
  closing: Float!
  # The balance the statement opens with (CAPACCT_OPENING).
  opening: Float
  commitment: Float
  contributedItd: Float
  distributedItd: Float
  unfunded: Float
}

type PerformanceAccount {
  id: String!
  investorId: ID!
  fundId: ID!
  statements: [PerformanceStatement!]!
}

type PerformanceBook {
  asOfDate: String!
  knowledgeDate: String!
  windows: [PerformanceWindowResult!]!
  funds: [PerformanceFund!]!
  positions: [PerformancePosition!]!
  deals: [PerformanceDeal!]!
  tranches: [PerformanceTranche!]!
  investors: [PerformanceInvestor!]!
  accounts: [PerformanceAccount!]!
  sectors: [String!]!
  # Positions of these funds with no cash flow and no deal tranche: nothing to measure.
  unmeasuredPositions: Int!
}

# IRR or MOIC for one entity over a period, solved from position cash flows and market values.
type PeriodReturn {
  entityId: ID!
  attributeCode: String!
  startDate: String
  endDate: String!
  value: Float
}

type DealPerformanceRefresh {
  dealId: ID!
  asOfDate: String
  written: Int!
  closed: Int!
  unchanged: Int!
  errors: [MutationError!]!
}

type AllocationPreview {
  dealId: ID!
  dealCode: String!
  dealName: String!
  description: String
  stage: String
  strategy: String
  borrower: String
  borrowerId: ID
  sponsor: String
  sponsorId: ID
  pricing: String
  oid: String
  leverage: String
  maturity: String
  closeDate: String
  facilitySize: Float!
  targetHold: Float!
  allocated: Float!
  unallocated: Float!
  tranches: [AllocationTrancheResult!]!
  rows: [AllocationRow!]!
  adjustments: [AllocationAdjustmentView!]!
  # Where each fund stands on each compliance rule this deal would worsen.
  capacities: [AllocationCapacity!]!
  # The deal is at Closing or Funded: its allocation is booked into its funds' positions.
  confirmed: Boolean!
  # What each proposal has booked into its fund's real position. The capacity this deal
  # reads backs these amounts out, since the allocation counts them.
  bookings: [AllocationBooking!]!
  # What a save booked into positions or took back out, for the user.
  bookingMessage: String
  errors: [MutationError!]!
}

# One allocation proposal's amount booked into its fund's real position in the
# tranche's security (POSITION_BOOKED_AMOUNT on the proposal), from since.
type AllocationBooking {
  proposalId: ID!
  fundId: ID!
  trancheId: ID!
  amount: Float!
  since: String
}

# What confirming a deal's allocation, or stepping it back, did to its funds'
# positions: each position booked into (created when the fund held none) or taken
# back out of, from asOfDate.
type DealBookingResult {
  dealId: ID!
  stage: String
  confirmed: Boolean!
  asOfDate: String
  summary: String
  changes: [DealBookingChange!]!
  notes: [String!]!
  errors: [MutationError!]!
}

type DealBookingChange {
  fundId: ID!
  fundName: String!
  securityId: ID!
  positionId: ID!
  positionCode: String!
  created: Boolean!
  delta: Float!
  amountBefore: Float!
  amountAfter: Float!
}

# One fund's standing on one compliance rule and group that the deal's
# securities would worsen, read by the rule evaluator from the fund's book
# without this deal (other deals' proposals count, as in the pro forma panel).
# current is numerator / denominator, or numerator for an amount rule. room is
# what the fund can add before the hard limit; when denominatorGrows the new
# position counts in the denominator too. groupLabel names what a group is
# (Issuer, Sector), from the rule. limitDirection is MAX or MIN.
type AllocationCapacity {
  fundId: ID!
  ruleCode: String!
  ruleName: String!
  groupValue: String
  groupLabel: String
  limitDirection: String!
  trancheIds: [ID!]!
  room: Float!
  numerator: Float
  denominator: Float
  hardLimit: Float
  softLimit: Float
  resultUnit: String
  denominatorGrows: Boolean!
}

type AllocationAdjustmentView {
  fundId: ID!
  trancheId: String!
  type: String!
  amount: Float
  reason: String
  note: String
  "A position already on the books. Shown as saved, and left in place until the allocation is cleared."
  saved: Boolean
}

type IcMemoPoint {
  id: ID!
  kind: String!
  title: String
  body: String
  sortOrder: Int!
}

type IcCapitalItem {
  id: ID!
  side: String!
  label: String!
  amount: Float!
  sortOrder: Int!
}

type IcFinancialPeriod {
  id: ID!
  label: String!
  basis: String
  sortOrder: Int!
  revenue: Float
  ebitda: Float
  ebitdaMargin: Float
  freeCashFlow: Float
  fundedDebtToEbitda: Float
  ebitdaToCashInterest: Float
}

type IcApproval {
  id: ID!
  member: String!
  role: String!
  decision: String!
  decidedOn: String
  sortOrder: Int!
}

type IcOpenItem {
  id: ID!
  title: String!
  status: String!
  sortOrder: Int!
}

type IcTrancheYield {
  trancheId: ID!
  grossYield: Float
  seniority: String
}

# One stage a deal can be at, in pipeline order.
type DealStageOption {
  code: String!
  label: String!
  order: Int!
  # At this stage the deal's allocation is booked into its funds' positions.
  books: Boolean!
  # IC approved or a later stage on the forward path: moving here is checked against the IC memo.
  needsIc: Boolean!
}

# A span the deal held one stage, as known at the knowledge date.
type DealStageStep {
  stage: String!
  label: String!
  from: Date!
  # Last day at this stage. Null while it still is.
  to: Date
  source: String
  setBy: String
  # When the value was first recorded.
  recordedAt: DateTime
  reason: String
}

type IcVote {
  id: ID!
  member: String!
  decision: String!
  decidedOn: String
}

# The committee's standing on a deal: the memo status and each vote.
type IcStanding {
  memoStatus: String!
  votes: [IcVote!]!
  approved: Int!
  declined: Int!
  pending: Int!
  abstained: Int!
  # The memo is Approved, or every vote is in with at least one approval and none declined.
  clear: Boolean!
  summary: String!
}

# A deal's stage at As Of, its stage list, and the stages it went through (newest first) as known at Known.
type DealStage {
  dealId: ID!
  asOfDate: Date!
  stage: String
  stageLabel: String
  stages: [DealStageOption!]!
  history: [DealStageStep!]!
  ic: IcStanding!
}

type DealStageResult {
  dealId: ID!
  stage: String
  asOfDate: Date
  # What the move booked into or took out of the funds' positions, when it moved into or out of a booked stage.
  summary: String
  errors: [MutationError!]!
}

type IcMemo {
  dealId: ID!
  clientId: ID
  issuerId: ID
  memoStatus: String
  team: String
  icDate: String
  sector: String
  baseRate: Float
  holdYears: Float
  expectedMoic: Float
  blendedIrr: Float
  recommendation: String
  points: [IcMemoPoint!]!
  capitalItems: [IcCapitalItem!]!
  periods: [IcFinancialPeriod!]!
  approvals: [IcApproval!]!
  openItems: [IcOpenItem!]!
  trancheYields: [IcTrancheYield!]!
  errors: [MutationError!]!
}

type FundAmountCell {
  amount: Float
  entityId: ID
  attributeCode: String
}

type FundLine {
  id: ID!
  label: String!
  role: String!
  indent: Int!
  administrator: Float
  shadow: Float
  variance: Float
  variancePct: Float
  status: String
  reviewable: Boolean!
  statement: String!
  signed: Float
}

type FundFacilityView {
  id: ID!
  name: String!
  commitment: Float!
  drawn: Float!
  borrowingBase: Float!
  availability: Float!
  utilization: Float
  maturity: String
}

type FundSeries {
  labels: [String!]!
  values: [Float]!
}

type FundPacingChart {
  labels: [String!]!
  plan: [Float]!
  actual: [Float]!
  projected: [Float]!
}

type FundActivityChart {
  labels: [String!]!
  calls: [Float!]!
  distributions: [Float!]!
}

type FundPlanRow {
  id: ID!
  label: String!
  quarterEnd: String
  callAmount: Float
  cumulative: Float
  calledPct: Float
  unfunded: Float
  planPct: Float
  versusPts: Float
  future: Boolean!
}

type FundActivityRow {
  id: ID!
  date: String
  label: String!
  kind: String!
  amount: Float!
  signed: Float!
  status: String!
  statusLabel: String!
  outstanding: Float
  notice: String
  pctOfCommitments: Float
}

type FundStatement {
  kind: String!
  title: String!
  period: String!
  comparable: Boolean!
  rows: [FundLine!]!
}

type FundMark {
  id: ID!
  name: String!
  mark: Float
  agent: Float
  difference: Float
  impact: Float
  status: String
}

type FundPositionRow {
  id: ID!
  name: String!
  strategyCode: String
  strategy: String!
  sector: String!
  issuer: String!
  issuerId: ID
  cost: Float!
  fairValue: Float!
  income: Float!
  realized: Float!
  gain: Float!
  moic: Float
  grossIrr: Float
  mark: Float
  coupon: String
  leverage: Float
  floating: Boolean!
  active: Boolean!
}

type FundForecastRow {
  label: String!
  emphasize: Boolean!
  cells: [FundAmountCell!]!
}

type FundInvestorRow {
  id: ID!
  investorId: ID
  name: String!
  typeCode: String
  typeLabel: String!
  commitment: Float!
  sharePct: Float
  called: Float!
  unfunded: Float!
  distributions: Float!
  nav: Float!
  status: String!
  pastDue: Float!
  """STATEMENT: called, unfunded, distributions and nav are from the investor's latest capital account statement. ESTIMATE: its commitment share of the fund."""
  source: String!
  statementDate: String
  statementId: ID
}

type FundShare {
  label: String!
  amount: Float!
  sharePct: Float
}

type FundExposureBar {
  key: String!
  label: String!
  amount: Float!
  sharePct: Float
  """Hard limit from the compliance rule for this strategy, sector, or issuer, as a percent of fair value."""
  limitPct: Float
  status: String!
  """The compliance rule that holds this limit."""
  ruleId: ID
  ruleCode: String
  """The fund's own threshold for this name. Blank when the shown limit is inherited."""
  thresholdId: ID
}

type FundExposure {
  strategy: [FundExposureBar!]!
  sector: [FundExposureBar!]!
  issuer: [FundExposureBar!]!
}

type FundPacing {
  calledPct: Float
  planPct: Float
  planLabel: String
  behindPts: Float
  behindAmount: Float
  requiredCall: Float
  trailingCall: Float
  quartersRemaining: Int!
  callToTarget: Float
}

type FundNextCall {
  id: ID!
  amount: Float!
  notice: String
  date: String
}

type FundNamedAmount {
  name: String!
  sharePct: Float
  amount: Float
}

"""Headline figures shared by every fund type: one fund, a group of funds, or the firm."""
type FundSummaryFigures {
  funds: Int!
  nav: Float
  marketValue: Float!
  positions: Int!
  cash: Float
  commitments: Float
  called: Float!
  uncalled: Float
  calledPct: Float
  facilityAvailability: Float
  """Cash, plus commitments not yet called, plus what the credit facility can still lend."""
  dryPowder: Float!
  breaches: Int!
  warnings: Int!
  testsScored: Int!
}

type FundSummaryPosition {
  id: ID!
  name: String!
  marketValue: Float!
}

type FundSummaryBreach {
  ruleCode: String!
  ruleName: String!
  status: String!
  group: String
  evaluatedAt: String
}

type FundSummaryRow {
  fundId: ID!
  fundCode: String!
  fundName: String!
  description: String
  """The fund this one rolls up to (FUND_PARENT), when that fund is in the list. A child sits in its family's group."""
  parentFundId: ID
  groupKey: String!
  groupLabel: String!
  """STRUCTURE, HANDOFF or NONE."""
  groupSource: String!
  """FUND, CLO_ACCOUNTS or NONE."""
  cashSource: String!
  funds: Int!
  nav: Float
  marketValue: Float!
  positions: Int!
  cash: Float
  commitments: Float
  called: Float!
  uncalled: Float
  calledPct: Float
  facilityAvailability: Float
  dryPowder: Float!
  breaches: Int!
  warnings: Int!
  testsScored: Int!
  livePositions: [FundSummaryPosition!]!
  breachTests: [FundSummaryBreach!]!
}

type FundSummaryGroup {
  key: String!
  label: String!
  source: String!
  funds: Int!
  nav: Float
  marketValue: Float!
  positions: Int!
  cash: Float
  commitments: Float
  called: Float!
  uncalled: Float
  calledPct: Float
  facilityAvailability: Float
  dryPowder: Float!
  breaches: Int!
  warnings: Int!
  testsScored: Int!
}

type FundSummaryBook {
  asOfDate: String!
  knowledgeDate: String!
  funds: [FundSummaryRow!]!
  groups: [FundSummaryGroup!]!
  totals: FundSummaryFigures!
  resultsAsOf: String
  """The view scope that narrowed the list and its totals; null when every fund is listed."""
  scope: FundSummaryScope
  errors: [String!]!
}

type FundSummaryScope {
  """The scope's name as the top bar shows it."""
  name: String!
  """Funds the scope leaves out of the list and the totals."""
  outside: Int!
}

type FundSurface {
  fundId: ID!
  fundCode: String!
  fundName: String!
  strategyCode: String
  strategyLabel: String!
  vintage: String
  reportingDate: String
  commitmentsClosed: String
  investmentPeriodEnd: String
  monthsRemaining: Int
  nav: Float!
  commitments: Float!
  called: Float!
  distributed: Float!
  unfunded: Float!
  netPaidIn: Float!
  grossIrr: Float
  feeDrag: Float
  expenseDrag: Float
  carryDrag: Float
  netIrr: Float
  tvpi: Float
  dpi: Float
  rvpi: Float
  cash: Float!
  unfundedBorrower: Float!
  liquidityMin: Float!
  targetCalledPct: Float!
  facilityAvailability: Float!
  availableLiquidity: Float!
  liquidityCoverage: Float
  investmentsFairValue: Float!
  activePositions: Int!
  sectorCount: Int!
  floatingRatePct: Float
  weightedLeverage: Float
  weightedMark: Float
  marksBelow: Int!
  reviewOpen: Int!
  reviewFlagged: Int!
  certified: Boolean!
  tolerancePct: Float!
  statementId: ID
  periodLabel: String
  facility: FundFacilityView
  navChart: FundSeries!
  pacingChart: FundPacingChart!
  activityChart: FundActivityChart!
  rollforward: [FundLine!]!
  composition: [FundLine!]!
  plans: [FundPlanRow!]!
  activities: [FundActivityRow!]!
  statements: [FundStatement!]!
  marks: [FundMark!]!
  positions: [FundPositionRow!]!
  forecastLabels: [String!]!
  forecastRows: [FundForecastRow!]!
  investors: [FundInvestorRow!]!
  investorTypes: [FundShare!]!
  exposure: FundExposure!
  pacing: FundPacing!
  nextCall: FundNextCall
  largestInvestor: FundNamedAmount
  pastDue: FundNamedAmount
  investorCount: Int!
  errors: [MutationError!]!
}

# The investor surface: one investor read across every fund it is in.

type InvestorProfile {
  id: ID!
  code: String!
  name: String!
  typeCode: String
  typeLabel: String
  domicileCode: String
  domicileLabel: String
  taxStatusCode: String
  taxStatusLabel: String
  aum: Float
  pmTargetPct: Float
  since: String
  kycStatusCode: String
  kycStatusLabel: String
  consultant: String
  """Commitment as a percent of the investor's assets."""
  commitmentPctOfAum: Float
  """Profile fields with nothing recorded."""
  gaps: [String!]!
}

type InvestorTotals {
  investments: Int!
  funds: Int!
  commitment: Float!
  called: Float!
  distributed: Float!
  nav: Float!
  unfunded: Float!
  gain: Float!
  dpi: Float
  rvpi: Float
  tvpi: Float
  netIrr: Float
  """Why there is no IRR, when there is none."""
  irrNote: String
  """Every dated amount the pooled IRR is solved from, in date order. Empty when there is no IRR."""
  irrFlows: [InvestorIrrFlow!]!
  calledPct: Float
  """Commitment whose figures are an estimate, as a percent of all commitment."""
  estimatedPct: Float
  estimatedInvestments: Int!
  pastDue: Float!
  lastStatementDate: String
  missingStatements: Int!
  coInvestCommitment: Float!
}

type InvestorGroup {
  code: String!
  label: String!
  investments: Int!
  commitment: Float!
  called: Float!
  distributed: Float!
  nav: Float!
  unfunded: Float!
  sharePct: Float
  dpi: Float
  tvpi: Float
}

"""One dated amount a net IRR is solved from."""
type InvestorIrrFlow {
  date: String!
  """Money in negative, money back and the value left positive."""
  amount: Float!
  """CONTRIBUTION, DISTRIBUTION or NAV (the value left)."""
  kind: String!
  fundId: ID!
  """The statement or capital activity the amount is read from. Null for a share of the fund's NAV."""
  recordId: ID
  """True when the amount is the investor's commitment share of the fund's."""
  estimated: Boolean!
}

"""One commitment of the investor to one fund vehicle."""
type InvestorHolding {
  commitmentId: ID!
  commitmentName: String!
  fundId: ID!
  fundCode: String
  fundName: String!
  programId: ID
  programName: String
  roleCode: String
  roleLabel: String
  strategyCode: String
  strategyLabel: String
  vintage: String
  commitmentDate: String
  status: String
  statusLabel: String
  pastDue: Float
  commitment: Float
  called: Float
  distributed: Float
  nav: Float
  unfunded: Float
  gain: Float
  dpi: Float
  rvpi: Float
  tvpi: Float
  netIrr: Float
  irrNote: String
  """Every dated amount the IRR is solved from, in date order. Empty when there is no IRR."""
  irrFlows: [InvestorIrrFlow!]!
  """STATEMENT: from the capital account statement. ESTIMATE: the commitment share of the fund. NONE: no figures."""
  source: String!
  statementDate: String
  statementId: ID
  statementCount: Int!
  missingPeriods: [String!]!
  fundCommitments: Float
  """Commitment over the fund's total commitments, in percent. Look-through uses it."""
  sharePct: Float
  ownershipPct: Float
  fundCalled: Float
  fundDistributed: Float
  fundNav: Float
  gaps: [String!]!
}

"""One capital account statement (PCAP): one investor, one fund, one period."""
type InvestorStatement {
  id: ID!
  name: String!
  fundId: ID!
  fundName: String!
  periodEnd: String!
  periodLabel: String!
  opening: Float
  contributions: Float
  distributions: Float
  pnl: Float
  mgmtFee: Float
  carry: Float
  other: Float
  closing: Float
  commitment: Float
  contributedItd: Float
  distributedItd: Float
  unfunded: Float
  ownershipPct: Float
  rolls: Boolean
  difference: Float
}

type InvestorQuarterFund {
  fundId: ID!
  fundName: String!
  contributions: Float!
  distributions: Float!
  statementNav: Float
  statements: Int!
  estimated: Boolean!
}

type InvestorQuarter {
  periodEnd: String!
  label: String!
  contributions: Float!
  distributions: Float!
  net: Float!
  cumulativeCalled: Float!
  cumulativeDistributed: Float!
  statementNav: Float
  statements: Int!
  funds: [InvestorQuarterFund!]!
  estimated: Boolean!
}

type InvestorLookthroughRow {
  positionId: ID!
  positionName: String!
  fundId: ID!
  fundName: String!
  issuerId: ID
  issuerName: String!
  sector: String!
  instrument: String!
  sharePct: Float!
  fundFairValue: Float!
  amount: Float!
  pctOfTotal: Float
}

type InvestorLookthroughBar {
  key: String!
  label: String!
  entityId: ID
  amount: Float!
  pctOfTotal: Float
  holdings: Int!
  funds: Int!
}

type InvestorLookthroughFund {
  fundId: ID!
  fundName: String!
  roleLabel: String
  commitment: Float
  fundCommitments: Float
  sharePct: Float
  positions: Int!
  fundFairValue: Float!
  amount: Float!
  fundNav: Float
  """Holdings on file as a percent of the fund's NAV."""
  coveragePct: Float
  note: String
}

type InvestorLookthrough {
  total: Float!
  positions: Int!
  issuers: Int!
  funds: [InvestorLookthroughFund!]!
  byIssuer: [InvestorLookthroughBar!]!
  bySector: [InvestorLookthroughBar!]!
  byInstrument: [InvestorLookthroughBar!]!
  rows: [InvestorLookthroughRow!]!
  """Rows left off the list because it is capped. They are in the totals."""
  more: Int!
}

type InvestorSurface {
  asOf: String!
  profile: InvestorProfile!
  totals: InvestorTotals!
  holdings: [InvestorHolding!]!
  byStrategy: [InvestorGroup!]!
  byRole: [InvestorGroup!]!
  statements: [InvestorStatement!]!
  quarters: [InvestorQuarter!]!
  lookthrough: InvestorLookthrough!
}

type InvestorSurfaceResult {
  investor: InvestorSurface
  errors: [MutationError!]!
}

"""A coded value and its list label."""
type KycLabel {
  code: String
  label: String
}

type KycRiskFactor {
  factor: String!
  label: String!
  """An investor attribute code, or a measure: COUNTRY_RISK, PEP_AMONG_PARTIES, OWNERSHIP_LAYERS, BEARER_SHARES, CONFIRMED_ADVERSE_MEDIA, CONFIRMED_SANCTIONS."""
  reads: String!
  value: String
  valueLabel: String
  points: Float!
  """The band of the client's risk factor the value fell in."""
  band: JSON
  """What the measure read: countries, parties, hits."""
  readFrom: JSON
  prohibits: Boolean!
}

"""An investor's AML risk from kyc.assess_risk, the one interpreter."""
type KycRisk {
  score: Float!
  rating: String!
  ratingLabel: String
  prohibitedBy: [String!]!
  factors: [KycRiskFactor!]!
  bands: JSON
  hasPolicy: Boolean!
}

type KycStanding {
  """Cleared, In review, Refresh due, Not started, Rejected or On hold, from kyc.investor_standing."""
  standing: KycLabel!
  """The status the last decision wrote."""
  stored: KycLabel!
  """What overrode it: SANCTIONS_HIT or REVIEW_PAST."""
  because: String
  reason: String
  nextReview: Date
  """OK, SOON (within the policy's notice days), PAST or NONE."""
  reviewState: String!
  holdHitId: ID
  holdSubject: String
  holdList: String
  caseId: ID
  fundId: ID
  fundName: String
  byAdministrator: Boolean!
}

type KycPolicyView {
  uboThresholdPct: Float!
  highRiskUboThresholdPct: Float!
  reviewNoticeDays: Int!
  refreshMonths: JSON
  approvalsByRating: JSON
  approvalsByHitList: JSON
  dueLevelByRating: JSON
}

type KycProfile {
  rating: KycLabel!
  approvedOn: Date
  nextReview: Date
  legalForm: KycLabel!
  fatca: KycLabel!
  crs: KycLabel!
  giin: String
  lei: String
  registrationNo: String
  eligibility: [KycLabel!]!
  ongoingMonitoring: Boolean
  sourceOfWealth: String
}

type KycRequirement {
  id: ID!
  name: String!
  type: KycLabel!
  """As stored, except Expired once the evidence has expired by the As Of date."""
  status: KycLabel!
  storedStatus: String
  rule: String
  partyId: ID
  partyName: String
  requestedOn: Date
  receivedOn: Date
  verifiedOn: Date
  verifiedBy: String
  expiresOn: Date
  expiringSoon: Boolean!
  waiverReason: String
}

type KycCoverage {
  total: Int!
  met: Int!
  outstanding: Int!
  received: Int!
  expired: Int!
  blocked: Int!
}

type KycCase {
  id: ID!
  code: String!
  name: String!
  type: KycLabel!
  trigger: KycLabel!
  status: KycLabel!
  open: Boolean!
  level: KycLabel!
  openedOn: Date
  dueOn: Date
  overdue: Boolean!
  decidedOn: Date
  decidedBy: String
  score: Float
  proposedRating: KycLabel!
  approvedRating: KycLabel!
  overrideReason: String
  decisionNote: String
  conditions: String
  sourceOfFunds: String
  runId: String
  fundId: ID
  fundName: String
  approvalsNeeded: Int
  requirements: [KycRequirement!]!
  coverage: KycCoverage!
}

type KycHit {
  id: ID!
  name: String!
  matchedName: String
  listType: KycLabel!
  listSource: String
  score: Float
  matchedOn: [String!]!
  details: String
  disposition: KycLabel!
  reason: String
  decidedBy: String
  decidedOn: Date
  listBorn: String
  listNationalities: [KycLabel!]!
  listResidence: KycLabel!
  listOtherNames: [String!]!
  programme: String
}

type KycScreening {
  id: ID!
  name: String!
  subjectId: ID!
  subjectName: String!
  provider: KycLabel!
  providerRef: String
  kind: KycLabel!
  runAt: String
  lists: [String!]!
  outcome: KycLabel!
  hitCount: Int
  caseId: ID
  hits: [KycHit!]!
}

type KycRole {
  id: ID!
  name: String!
  type: KycLabel!
  ownershipPct: Float
  throughId: ID
  throughName: String
  controlBasis: String
  start: Date
  end: Date
}

type KycMasked {
  code: String!
  hint: String
}

type KycChain {
  """The parties the share passes through, from the investor down."""
  via: [String!]!
  pct: Float!
}

type KycLatestScreening {
  id: ID!
  runAt: String
  outcome: KycLabel!
  provider: KycLabel!
}

type KycParty {
  id: ID!
  code: String!
  name: String!
  kind: KycLabel!
  naturalPerson: Boolean!
  legalName: String
  otherNames: [String!]!
  country: KycLabel!
  nationalities: [KycLabel!]!
  pep: KycLabel!
  pepPosition: String
  bearerShares: Boolean
  verified: KycLabel!
  idType: KycLabel!
  idExpiresOn: Date
  """Restricted to kyc.pii.read: null when the caller may not read it (see masked)."""
  birthDate: Date
  address: String
  idNumber: String
  taxId: String
  masked: [KycMasked!]!
  effectivePct: Float
  chains: [KycChain!]!
  beneficialOwner: Boolean!
  """OWNERSHIP, CONTROL or SENIOR_MANAGING_OFFICIAL."""
  beneficialBecause: String
  roles: [KycRole!]!
  latestScreening: KycLatestScreening
  openHits: Int!
}

type KycTreeRow {
  key: String!
  """OWNERSHIP, CONTROL or SIGNATORIES."""
  section: String!
  parentKey: String
  depth: Int!
  partyId: ID
  roleId: ID
  label: String!
  role: KycLabel!
  directPct: Float
  effectivePct: Float
  gap: Boolean!
}

type KycGap {
  ofId: ID
  ofName: String!
  missingPct: Float!
}

type KycOwnership {
  identifiedPct: Float
  gaps: [KycGap!]!
  layers: Int!
  thresholdPct: Float!
  seniorOfficialNamed: Boolean!
  beneficialOwners: Int!
  beneficialOwnersVerified: Int!
  tree: [KycTreeRow!]!
}

type KycOpenItems {
  hits: Int!
  cases: Int!
  requirements: Int!
  alerts: Int!
}

"""One investor's KYC: standing, risk, cases and requirements, parties and ownership, screenings. docs/INVESTOR_KYC_AML.md."""
type InvestorKyc {
  asOf: Date!
  investorId: ID!
  investorName: String!
  profile: KycProfile!
  standing: KycStanding
  risk: KycRisk
  policy: KycPolicyView
  cases: [KycCase!]!
  parties: [KycParty!]!
  ownership: KycOwnership!
  screenings: [KycScreening!]!
  """AML alerts on the investor. SAR fields are never returned here."""
  alerts: [KycAlert!]!
  openItems: KycOpenItems!
}

"""One investor's row on the KYC register. Every figure is read off the investor's KYC book, as its KYC tab draws it."""
type KycRegisterRow {
  investorId: ID!
  investor: String!
  standing: KycLabel!
  """Why the standing differs from the stored status (a sanctions hold, a review date passed)."""
  standingReason: String
  byAdministrator: Boolean!
  """The approved rating; the rating the score proposes when none is approved yet (ratingApproved false)."""
  rating: KycLabel!
  ratingApproved: Boolean!
  score: Float
  approvedOn: Date
  nextReview: Date
  """OK, SOON (within the policy's notice days), PAST or NONE."""
  reviewState: String!
  identifiedPct: Float
  ownershipGaps: Int!
  beneficialOwners: Int!
  beneficialOwnersVerified: Int!
  """The newest screening of the investor or one of its beneficial owners."""
  lastScreened: String
  """The investor and beneficial owners with no screening on file."""
  unscreened: Int!
  openHits: Int!
  openCases: Int!
  openRequirements: Int!
  openAlerts: Int!
  openItems: Int!
  fatca: KycLabel!
  crs: KycLabel!
  eligibility: [KycLabel!]!
}

type KycCount {
  code: String!
  label: String!
  count: Int!
}

type KycRegister {
  asOf: Date!
  investors: Int!
  standings: [KycCount!]!
  ratings: [KycCount!]!
  rows: [KycRegisterRow!]!
}

type KycRegisterResult {
  register: KycRegister
  errors: [MutationError!]!
}

"""One transaction-monitoring alert on an investor (docs/INVESTOR_KYC_AML.md 4.5)."""
type KycAlert {
  id: ID!
  name: String!
  type: KycLabel!
  raisedOn: Date
  amount: Float
  """What the rule that raised it saw."""
  detail: String
  """Open, cleared, escalated or reported."""
  status: KycLabel!
  reason: String
  open: Boolean!
}

type InvestorKycResult {
  kyc: InvestorKyc
  errors: [MutationError!]!
}

"""One item waiting on a compliance decision (docs/INVESTOR_KYC_AML.md 5.3)."""
type KycQueueItem {
  """HIT, AML, CASE, REFRESH or EVIDENCE."""
  kind: String!
  investorId: ID!
  investor: String!
  """The hit, alert, case or requirement; for a refresh, the investor."""
  itemId: ID!
  """The party a hit or evidence is about, when it is a party."""
  aboutId: ID
  about: String
  """The list type, alert type, case type or requirement type."""
  detailCode: String
  """detailCode's label."""
  detail: String
  raisedOn: Date
  dueOn: Date
  """The investor's approved risk rating."""
  rating: String
  ratingLabel: String
  """Kind-specific: a hit's list, score, matched name and approvals; an alert's amount and what was seen; a case's status and requirements met."""
  extra: JSON!
}

type KycQueue {
  asOf: Date!
  items: [KycQueueItem!]!
  onHold: Int!
  investors: Int!
}

type KycQueueResult {
  queue: KycQueue
  errors: [MutationError!]!
}

type KycHitField {
  """NAME, BORN, NATIONALITY or RESIDENCE."""
  field: String!
  label: String!
  """AGREES, PARTLY, DIFFERS or UNKNOWN."""
  verdict: String!
  """The list record's value (text or a list of country codes)."""
  list: JSON
}

type KycHitPlan {
  hitId: ID!
  hit: String!
  resultId: ID!
  subjectId: ID!
  subject: String!
  subjectIsParty: Boolean!
  investors: [KycNamed!]!
  matchedName: String
  listType: String
  listSource: String
  score: Float
  matchedOn: [String!]!
  details: String
  programme: String
  disposition: String!
  fields: [KycHitField!]!
  agrees: Int!
  differs: Int!
  approvals: Int!
}

type KycNamed {
  id: ID!
  name: String!
}

type KycHitReviewState {
  reviewId: ID
  runId: ID
  status: String
  itemId: String
  proposedDisposition: String
  proposedReason: String
  confidence: String
  approvalsRequired: Int!
  approvals: JSON!
  canReview: Boolean!
  blocker: String
}

type KycHitReview {
  plan: KycHitPlan
  review: KycHitReviewState
  """The client has a Screening alert review set up."""
  workflowReady: Boolean!
}

type KycHitReviewResult {
  hitReview: KycHitReview
  errors: [MutationError!]!
}

type ScreeningFeedMap {
  provider: String!
  label: String!
  """False until a real result from the provider has been read through the map."""
  confirmed: Boolean!
  reads: String!
}

type InvestorPipelineRow {
  profile: InvestorProfile!
  totals: InvestorTotals!
  strategies: [InvestorGroup!]!
  roles: [InvestorGroup!]!
  gaps: [String!]!
}

type InvestorStrategyOption {
  code: String!
  label: String!
}

type InvestorPipelineTotals {
  investors: Int!
  commitment: Float!
  called: Float!
  distributed: Float!
  nav: Float!
  unfunded: Float!
  tvpi: Float
  dpi: Float
  estimatedPct: Float
  missingStatements: Int!
}

type InvestorPipeline {
  asOf: String!
  investors: [InvestorPipelineRow!]!
  strategies: [InvestorStrategyOption!]!
  totals: InvestorPipelineTotals!
}

type InvestorPipelineResult {
  pipeline: InvestorPipeline
  errors: [MutationError!]!
}

# File: root.graphql
# Root Query Type

"""A covenant tested on one date: its value from the deal's own definition, the house standard, and the borrower's certificate."""
type CovenantTest {
  covenantId: ID!
  code: String!
  name: String!
  dealId: ID
  dealName: String
  """NET_LEVERAGE, TOTAL_LEVERAGE, INTEREST_COVERAGE, FIXED_CHARGE_COVERAGE, or LIQUIDITY."""
  metric: String
  """MAX or MIN."""
  direction: String
  """MULTIPLE or CURRENCY."""
  unit: String
  level: Float
  firstTest: Date
  """The test date is before the covenant's first test. The value is shown for monitoring."""
  beforeFirstTest: Boolean!
  asOf: Date!
  """End of the borrower quarter tested: the latest on or before the as-of date."""
  testDate: Date
  """This deal's definition on the quarter, with the statement figures on file on the as-of date."""
  value: Float
  numerator: Float
  denominator: Float
  """The calculated value stored for the as-of date."""
  stored: Float
  """What Recalculate would store for the as-of date."""
  recalculated: Float
  """A manual entry is overriding the calculation."""
  manualOverride: Boolean!
  """Recalculate would change the stored value."""
  stale: Boolean!
  """PASS, WATCH, BREACH, or NO_DATA."""
  status: String!
  cushion: Float
  """The same borrower under the house standard for this metric."""
  house: Float
  houseId: ID
  houseName: String
  """Values from other sources, such as the borrower's compliance certificate."""
  reported: [CovenantReading!]!
  """Certificate value less the calculated value."""
  reportedDifference: Float
  isLibrary: Boolean!
  isHouse: Boolean!
  components: [CovenantComponentResult!]!
  """Why the value could not be calculated."""
  missing: [String!]!
  """Quarter ends, oldest first."""
  history: [CovenantHistoryPoint!]!
}

"""One line of a covenant definition and what it contributed on the test date."""
type CovenantComponentResult {
  id: ID!
  name: String!
  side: String!
  line: String
  lineName: String
  sign: String!
  measure: String!
  capType: String!
  capValue: Float
  effectiveFrom: Date
  effectiveTo: Date
  clause: String
  """In force on the test date."""
  active: Boolean!
  """The statement value for the period, before any cap."""
  raw: Float
  capLimit: Float
  allowed: Float
  """What it added to its side, after the cap and the sign."""
  applied: Float
  capped: Boolean!
}

type CovenantReading {
  sourceCode: String!
  sourceName: String!
  value: Float
  validFrom: Date
}

type CovenantHistoryPoint {
  testDate: Date!
  value: Float
  house: Float
  """The level in force on this quarter end."""
  level: Float
  """On or after the first test. Earlier quarters are for monitoring."""
  tested: Boolean!
}

"""A definition in the library that a covenant can copy."""
type CovenantDefinitionChoice {
  id: ID!
  name: String!
  description: String
  metric: String
  isHouse: Boolean!
  componentCount: Int!
}

"""A certification: what a person certified, and the As Of date and knowledge instant its page reads at from then on."""
type Certification {
  id: ID!
  """What was certified, such as FUND_CLOSE or DEAL_ALLOCATION."""
  processCode: String!
  """The record it was certified on: a fund close, a deal."""
  subjectEntityId: ID!
  periodEnd: Date
  """The As Of date a certified page reads at."""
  asOfDate: Date!
  """The knowledge instant a certified page reads at. Stamped by the database when certified."""
  knowledgeAt: DateTime!
  """The key figures the person saw: { key: { label, value } }."""
  figures: JSON!
  fingerprint: String!
  note: String
  certifiedBy: String
  certifiedAt: DateTime!
  """1 for the first certification of a record and period, then one more for each re-certification."""
  version: Int!
  """The reopened certification this one replaces."""
  supersedesId: ID
  """Certifications this one was read against, such as the prior period's close."""
  dependsOn: [ID!]!
  """Those certifications as they stand now. One that is revoked has been replaced since this was certified."""
  dependencies: [Certification!]!
  """Set when the certification was reopened. A revoked certification no longer pins its page."""
  revokedAt: DateTime
  revokedBy: String
  revokeReason: String
}

"""A client's certification rule for a process on a record, with who last changed what it certifies."""
type CertificationRule {
  processCode: String!
  subjectEntityId: ID!
  """The person who made the last change cannot certify it. Someone else must."""
  secondPerson: Boolean!
  """The step after needs a certification in force. For a deal's allocation that step is confirming it."""
  requiredToProceed: Boolean!
  setBy: String
  setAt: DateTime
  """Whether the caller may change the rule (compliance.manage in the record's client)."""
  canSet: Boolean!
  lastChangedBy: String
  lastChangedAt: DateTime
  lastChangedByCaller: Boolean!
}

"""One saved change to what a process certifies, with its key figures as saved: { key: { label, value } }."""
type CertificationChange {
  id: ID!
  figures: JSON!
  changedBy: String
  changedAt: DateTime!
}

input CertifyInput {
  processCode: String!
  subjectEntityId: ID!
  """Leave out on a re-certification to keep the As Of date of the one it replaces. A different date is refused."""
  asOfDate: Date
  periodEnd: Date
  """Certifications the page was read against, such as the prior period's close."""
  dependsOn: [ID!]
  """The key figures shown when certifying: { key: { label, value } }."""
  figures: JSON
  note: String
}

type Query {
  # Attributes whose values need a permission to read (a date of birth, an ID
  # number), with whether this session holds it. A value a session may not read
  # is not returned by any other query; show it as Restricted, not as a blank.
  restrictedAttributes: [RestrictedAttribute!]!
  # Which restricted values this session may not read are on file for the records
  # (at most 500), with the last four characters of a long text value.
  restrictedValues(entityIds: [ID!]!, asOfDate: Date, knowledgeDate: DateTime): [RestrictedValue!]!

  # Generic entity queries
  entities(
    filter: EntityFilter
    pagination: PaginationInput
    asOfDate: Date
    knowledgeDate: DateTime
  ): EntityConnection!
  
  entity(id: ID, entityCode: String, asOfDate: Date, knowledgeDate: DateTime): Entity
  "A record's code, name and type, without its attributes. For labels and =TAP formulas."
  entityIdentity(entityId: ID!): EntityIdentity

  """Match a record by its name, another stored name, a related name, or a parent name. ALIAS means the other name matched. Parent domains rank before child domains."""
  searchEntities(query: String!, limit: Int, domainCode: String): [EntitySearchHit!]!

  """Find a field from the words a person used: code, name, description, or a stored alias (Ending NAV is NAV). Chat's search_attributes reads the same search."""
  searchAttributes(
    query: String!
    limit: Int
    """Leave out fields on entity types turned off for search, as record search does. A field on no entity type stays in."""
    searchableOnly: Boolean
  ): AttributeSearchResult!

  """What saving these manual entries from Excel would do. Writes nothing."""
  tapOverridePreview(overrides: [TapOverrideInput!]!): [TapOverridePlan!]!

  """Answer TAP formulas from Excel, in request order: one attribute of one record, as of a date. References match exactly, ignoring case. At most 500 at once."""
  tapValues(requests: [TapRequestInput!]!, knowledgeDate: DateTime): [TapValue!]!
  """Rows of report template queries for the Excel table functions (TAPESTRAI.ALLROWS, TAPESTRAI.ROWFIELD, TAPESTRAI.ROWCOUNT)."""
  tapRows(requests: [TapRowsRequestInput!]!, knowledgeDate: DateTime): [TapRowsResult!]!

  """Other names stored for one record, such as a project name for a borrower."""
  entityAliases(entityId: ID!): [EntityAlias!]!
  """Words this entity type uses for a record's name, such as Project name for an issuer."""
  entityNameAliases(domainCode: String!): [EntityNameAlias!]!
  
  # Domain-specific queries (for convenience, but use generic entity under the hood)
  funds(filter: EntityFilter, pagination: PaginationInput, asOfDate: Date): EntityConnection!
  issuers(filter: EntityFilter, pagination: PaginationInput, asOfDate: Date): EntityConnection!
  securities(filter: EntityFilter, pagination: PaginationInput, asOfDate: Date): EntityConnection!
  deals(filter: EntityFilter, pagination: PaginationInput, asOfDate: Date): EntityConnection!
  investors(filter: EntityFilter, pagination: PaginationInput, asOfDate: Date): EntityConnection!
  positions(filter: EntityFilter, pagination: PaginationInput, asOfDate: Date): EntityConnection!
  
  # Metadata queries
  domainTypes: [DomainTypeRecord!]!
  # One client's catalog as a tree, without each type's fields.
  clientCatalogTree(clientId: ID!): ClientCatalogTree!
  # One entity type of a client's tree, with its sections and fields.
  clientCatalogType(clientId: ID!, domainCode: String!): ClientCatalogTreeType
  # For the client this session is working in: one entity type's fields with how many records hold a value.
  clientCatalogSettings(domainCode: String!): ClientCatalogSettings!
  # The one client this session is working in, for a screen that edits that client's own names.
  sessionCatalogClient: SessionCatalogClient!
  domainGroups: [DomainGroup!]!
  domainRecordCounts: [DomainRecordCount!]!
  """
  Attributes, optionally for one entity type. With attributeCodes, only those attributes.
  """
  attributeRegister(domainCode: String, attributeCodes: [String!]): [AttributeDefinition!]!
  attributeSections(domainCode: String!): [AttributeSection!]!
  domainTemplates(domainCode: String): [Template!]!
  previewStatementTemplate(input: PreviewStatementTemplateInput!): PreviewStatementTemplateResult!
  calcDefinitions: [CalcDefinition!]!
  calcBreakdown(entityId: ID!, attributeCode: String!, asOfDate: Date, knowledgeDate: DateTime): CalcBreakdown
  # Null when the attribute is not an XIRR or MOIC formula. A start date asks for that period.
  calcCashFlows(entityId: ID!, attributeCode: String!, startDate: Date, asOfDate: Date, knowledgeDate: DateTime): CalcCashFlows
  calculatedAttributeStates(entityId: ID!): [CalculatedAttributeState!]!
  expressionFunctions(category: String): [ExpressionFunction!]!
  matchRules: [MatchRule!]!
  mergeCandidates(filter: MergeCandidateFilter): MergeCandidateResult!
  mergePreview(survivorId: ID!, retiredId: ID!, ruleCode: String): MergePreview!
  entityGraph(entityId: ID!, depth: Int, relationshipCodes: [String!]): EntityGraph!
  dataFabric(asOfDate: Date, knowledgeDate: DateTime, focusEntityId: ID, maxNodes: Int): DataFabric!
  entityTypeGraph(asOfDate: Date, knowledgeDate: DateTime): DataFabric!
  previewAllocation(dealId: ID!, asOfDate: Date, knowledgeDate: DateTime, holds: [AllocationHoldInput!], adjustments: [AllocationAdjustmentInput!]): AllocationPreview!
  # Returns over any period. No start date is inception to date. The codes are series calcs such as DEAL_IRR_ITD.
  periodReturns(entityIds: [ID!]!, attributeCodes: [String!]!, startDate: Date, endDate: Date): [PeriodReturn!]!
  # Returns pooled across funds, families, deals, sectors, positions and investors, for each window.
  performanceBook(fundIds: [ID!]!, windows: [PerformanceWindowInput!], filter: PerformanceFilterInput, asOfDate: Date, knowledgeDate: DateTime): PerformanceBook!
  # Income by accounting basis (Cash, GAAP) for the funds' positions over a window, from the ledger: P&L by line (interest, PIK, accretion, fees, realized, unrealized). No from is inception. to defaults to asOfDate, else today. knowledgeDate before now reads each book as known then.
  performanceIncome(fundIds: [ID!]!, from: Date, to: Date, asOfDate: Date, knowledgeDate: DateTime): JSON!
  icMemo(dealId: ID!, asOfDate: Date, knowledgeDate: DateTime): IcMemo!
  """A deal's pipeline stage at As Of, the stages it went through as known at Known, and the committee's standing."""
  dealStage(dealId: ID!, asOfDate: Date, knowledgeDate: DateTime): DealStage!
  fundSurface(fundId: ID!, asOfDate: Date, knowledgeDate: DateTime): FundSurface!
  """Every fund the caller may see with the same headline figures, grouped by fund type, with group and firm totals."""
  fundSummaries(asOfDate: Date, knowledgeDate: DateTime): FundSummaryBook!
  """Every investor with its headline capital, the strategies it is in and what is missing on it."""
  investorPipeline(asOfDate: Date, knowledgeDate: DateTime): InvestorPipelineResult!
  """One investor across every fund it is in: investments, capital, returns, statements and look-through."""
  investorSurface(investorId: ID!, asOfDate: Date, knowledgeDate: DateTime): InvestorSurfaceResult!
  """The fundraising campaigns (the CRM's raises) one investor is in: each campaign's terms, the investor's stage, the target we set for it and what it has indicated or committed, where the campaign stands, and a timeline of activity tagged to the campaign and with the investor, with each recorded change of its stage, target and amount."""
  investorCampaigns(investorId: ID!, asOfDate: Date, knowledgeDate: DateTime): JSON!
  """How one investor gets its capital back in each fund it is in: the fund's European waterfall told for this investor (capital, preferred return, catch-up, split, its carry and what it would receive on a liquidation at net assets), or why a fund is not run."""
  investorWaterfall(investorId: ID!, asOfDate: Date, knowledgeDate: DateTime): JSON!
  """One investor's KYC and AML: where it stands, its risk score, its cases and their requirements, who owns and controls it, and its screenings. Needs kyc.read; identity fields need kyc.pii.read."""
  investorKyc(investorId: ID!, asOfDate: Date, knowledgeDate: DateTime): InvestorKycResult!
  """Every investor's KYC standing for an audit or a regulator: standing, rating, approval and next review, ownership identified, beneficial owners verified and screened, open items, tax and eligibility classifications. Needs kyc.read."""
  kycRegister(asOfDate: Date, knowledgeDate: DateTime): KycRegisterResult!
  """Everything across the investors waiting on a compliance decision: open hits, AML alerts, open cases, refreshes due, expiring evidence."""
  kycReviewQueue(asOfDate: Date, knowledgeDate: DateTime): KycQueueResult!
  """One screening hit compared with our record, and the open review that decides it."""
  kycHitReview(hitId: ID!, asOfDate: Date, knowledgeDate: DateTime): KycHitReviewResult!
  """Whether the caller's client has every KYC workflow published and every KYC agent: { ready, missing, screeningReady, amlReady }."""
  kycWorkflowSetup: JSON!
  """The screening providers' feed maps, and whether each is confirmed against the provider."""
  screeningFeedMaps: [ScreeningFeedMap!]!
  """Close work queue: every fund with a close calendar, where its close stands at the four sign-off points (pack in, agent review, controller review, certify), who has it now, what needs a person, and which funds name the signed-in person as controller or approver."""
  fundRecBoard(asOfDate: Date, knowledgeDate: DateTime): JSON!
  """One fund close: statement integrity, roll-forward, fees, marks, drift, review items, and close steps."""
  fundRec(fundId: ID!, periodEnd: Date, asOfDate: Date, knowledgeDate: DateTime, driftThresholdPct: Float): JSON!
  """One fund close as the reconciliation surface reads it: the close (fundRec), the four sign-off points, the point to open on and the break summary with its lanes (needs you, confirm in a batch, waiting on the administrator) and agent findings."""
  fundRecClose(fundId: ID!, periodEnd: Date, asOfDate: Date, knowledgeDate: DateTime, driftThresholdPct: Float): JSON!
  """What a pack submitted on a fund's reconciliation would start (the client's published workflow that takes a stored report), and how that fund's review runs stand. fileIds: packs just submitted here, so a run a trigger starts on one is found."""
  fundRecPackIntake(fundId: ID!, fileIds: [ID!]): JSON!
  """Every CLO among the funds given (a fund with a CLO transaction): indenture terms, notes, trustee accounts, holdings, the compliance engine's tests, the diversity score and the payment-date waterfall."""
  cloBook(fundIds: [ID!]!, asOfDate: Date, knowledgeDate: DateTime): JSON!
  """One business development company (a fund whose structure is PUBLIC_BDC) as it reports to the street: its last eight filed quarters with NII before and after the adviser's fees, dividends and coverage, NAV per share and its bridge, the fee terms checked against the fees charged, the capital structure with asset coverage, the RIC tax years and tests, and what to look at first."""
  bdcBook(fundId: ID!, asOfDate: Date, knowledgeDate: DateTime): JSON!
  """One fund's book as a tree, fund > strategy > deal > position, for the fund home: each level's market value, cost, unrealized, income and gross IRR, each strategy's and deal's own figures (leverage and interest cover for corporate lending, advance rate for asset-based, loan to value and debt service cover for real estate), the fund's shape facts, and which levels the fund has (no strategy level when every deal is one strategy)."""
  fundHome(fundId: ID!, asOfDate: Date, knowledgeDate: DateTime): JSON!
  """One security as its surface shows it: terms, positions, history, cash flows, returns and risk. assetClass is LOAN, BOND, EQUITY, FUND (an interest in another fund), ABS (a class of an asset-backed vehicle) or PE (a class of a private equity portfolio company), the surface it opens on."""
  securityBook(securityId: ID!, assetClass: String, asOfDate: Date, knowledgeDate: DateTime): JSON!
  """A valuation of one security, run on its surface's Valuation tab and never saved: a DCF of a loan's or bond's projected cash flows (assetClass LOAN or BOND), or a Takahashi-Alexander projection of an interest in another fund (FUND). assumptions overrides the model's inputs (spreadFrom, spreadBps, moveBps, baseRatePct, defaultRatePct, recoveryPct, exitDate for debt; lifeYears, bow, growthPct, yieldPct, contributionPcts, discountPct, vintageYear for a fund)."""
  securityValuation(securityId: ID!, assetClass: String, asOfDate: Date, knowledgeDate: DateTime, assumptions: JSON): JSON!
  """One class of an asset-backed vehicle (an SPV or securitization trust) as the ABS surface shows it: the vehicle's collateral pool lines projected month by month (residential and commercial mortgages: amortization, interest-only, balloons, lockout, prepayment at a CPR, defaults at a CDR, severity and recovery lag), stepped down the note stack each payment date (fees, note interest by priority, OC test and turbo, loss cure, sequential or pro rata principal, write-downs, clean-up call, equity), every class's next payment, payments to maturity, average life and yield at the mark, and every fund's share of this class's payments. assumptions overrides cprPct, cdrPct, severityPct, recoveryLagMonths, rateShiftBps and exerciseCall."""
  absStructure(securityId: ID!, asOfDate: Date, knowledgeDate: DateTime, assumptions: JSON): JSON!
  """A deal's collateral pool as its Collateral tab adds it up: the collateral type the deal names (DEAL_COLLATERAL_TYPE), that type's visible fields (with how each adds up: aggregationType SUM or WEIGHTED_AVG by weightAttributeCode, and listValues for a stratum), and every record of the type linked to the deal (an equipment lease, a receivable pool, a mortgage loan on a tape), each with its values as one string per field in the fields' order, as of the dates. noType is true when the deal names none."""
  collateralPool(dealId: ID!, asOfDate: Date, knowledgeDate: DateTime): JSON!
  """One private equity investment as the private equity surface and the deal page's PE tabs show it: the portfolio company's whole capitalization (term loans, bonds, bridge financing, preferred, common and incentive units) with every holder (our funds and vehicles through positions, everyone else through capital stack holders) and their fully diluted share; what each class and holder is worth at the enterprise value on file through the waterfall (debt by rank, preferred preference or conversion, common and incentive units over their strike); the company's plan (infusions, follow-ons, bridge draws and takeouts, dividend recaps, partial realizations, the exit) stepped into each holder's cash flows; each of our funds' actual and projected flows, IRR and multiple; and the exit with a multiple sensitivity. Give securityId (a class of the company) or dealId. scenario overrides exitMultiple, exitEbitda, exitDate and partialSoldPct. Nothing is saved."""
  peInvestment(securityId: ID, dealId: ID, asOfDate: Date, knowledgeDate: DateTime, scenario: JSON): JSON!
  """The Operations hub's facts across every fund the caller can read, or the funds given: bank accounts and balances, credit facilities and their stored facility tests, positions, fundings, delayed draws, capital activity, forecast quarters, facility movements, borrowing base reports, affiliations, transfers, payments and each fund's cash reconciliation summary."""
  operationsBook(fundIds: [ID!], asOfDate: Date, knowledgeDate: DateTime): JSON!
  """The cache token of each kept question named (OPERATIONS_BOOK, FUND_REC_BOARD, DATA_QUALITY_DASHBOARD, ...) for the caller: it moves when anything the question reads changes for the caller's clients. A page keeps a copy of a kept answer in the browser with the token it was read under and uses it while the token is the same, for at most ten minutes. Unknown questions are left out."""
  keptTokens(questions: [String!]!): JSON!
  "GraphQL operation name -> kept question: the reads whose whole answer the server keeps, so the browser keeps a copy."
  keptOperations: JSON!
  "The kept answers and whether this client keeps each ready in the background (Client Management > Kept ready)."
  clientWarmList(clientId: ID!): [ClientWarmRow!]!
  """The CRM's facts at the As Of and Knowledge dates: every company, contact and affiliation with their values, the role records linked to each company (and those with no company yet), the CRM lists with their metadata (a role's link, a tier's cadence), the last 400 days of emails, meetings, calls, notes and tasks without their bodies, the last touch of every record over all time, staged addresses and the client's own email domains. The CRM surface works out staleness and its KPIs from this."""
  crmBook(asOfDate: Date, knowledgeDate: DateTime): JSON!
  """One CRM interaction in full: body, parties and attached files. Nothing when it is private to someone else."""
  crmInteraction(id: ID!): JSON
  """CRM interactions whose subject or body has the words, newest first, with a highlighted extract."""
  crmSearch(query: String!, limit: Int): JSON!
  """Who each email address is in the CRM: the contact holding it, else the company whose Email Domains has its domain, and whether it is our own, staged or dismissed."""
  crmMatchAddresses(addresses: [String!]!): JSON!
  """One CLO at each quarter end up to the As Of date, and at the As Of date: its headline tests, collateral and notes, each scored by the compliance engine at that date."""
  cloDrift(fundId: ID!, quarters: Int, asOfDate: Date, knowledgeDate: DateTime): JSON!
  """Loans offered in the market that one CLO does not hold, each scored as a buy by the compliance engine's pro forma, ranked by how much it improves the CLO."""
  cloOpportunities(fundId: ID!, limit: Int, asOfDate: Date, knowledgeDate: DateTime): JSON!
  """A hypothetical set of trades for one CLO, scored together by the compliance engine's pro forma. Each trade is {key, securityId or query (a name as typed after an @), par (signed: positive buys, negative sells) or max (the most the tests allow given the other trades), price}. Returns the legs resolved to securities, the tracked measures before and after, every test that moves or is not passing, cash, collateral and the industry and rating split before and after. Writes nothing."""
  cloHypo(fundId: ID!, trades: JSON!, asOfDate: Date, knowledgeDate: DateTime): JSON!
  """The securities whose name, or whose issuer's name, fits what is typed after an @ in the Hypo chat, the CLO's own holdings first: a list of {securityId, name, issuer, held}."""
  cloHypoSecurities(fundId: ID!, query: String!, asOfDate: Date, knowledgeDate: DateTime): JSON!
  """The hypos kept for one CLO, most recently changed first: each a name and its trades as typed ({key, query, securityId, par, max, price, from}). The pro forma is not kept; cloHypo scores the trades again."""
  cloHypos(fundId: ID!): JSON!
  """The attributes a manager may override per portfolio, and the overrides in force for one CLO at the As Of and Knowledge dates."""
  cloOverrides(fundId: ID!, asOfDate: Date, knowledgeDate: DateTime): JSON!
  """One CLO's model portfolio while it warehouses: each target against its fills (open, partial, filled, over, unplanned, dropped) with cost and price drift, and three sets scored by the compliance engine: Filled (the booked book and the warehouse fund's fills), Blended (Filled plus each target's remaining par at today's price) and Model (the targets alone). Each test, KPI and split is lined up across the three. baselineId reads the targets as they were known at that baseline."""
  cloModel(fundId: ID!, baselineId: ID, asOfDate: Date, knowledgeDate: DateTime): JSON!
  """The certification in force for a record (and period): the As Of date and knowledge instant its page is pinned to. Null when it is not certified."""
  certification(processCode: String!, subjectEntityId: ID!, periodEnd: Date): Certification
  """Every certification of a record, reopened ones included, newest first."""
  certificationHistory(subjectEntityId: ID!, processCode: String): [Certification!]!
  """The certification rule in force for a process on a record: whether a second person must certify and whether the step after needs a certification. Both are off until the record's client sets them."""
  certificationRule(processCode: String!, subjectEntityId: ID!): CertificationRule!
  """Every saved change to what a process certifies on a record (each committed allocation of a deal), newest first, with the key figures as saved."""
  certificationChanges(processCode: String!, subjectEntityId: ID!): [CertificationChange!]!
  """One borrower's quarter: statement lines by quarter, how the key lines moved, each covenant with its limit, our calculation and the borrower's certificate, and what is open."""
  borrowerFinancials(borrowerId: ID!, periodEnd: Date, asOfDate: Date, knowledgeDate: DateTime): JSON!
  """Positional cash flows matched to the fund's bank transactions, with the tie-out."""
  cashRec(fundId: ID!, periodEnd: Date, asOfDate: Date, knowledgeDate: DateTime): JSON!
  """The cash match rules one fund runs, in order: state (Proposed, Shadow, On, Off, Retired), the rule in plain words, a pending change, this period's counts, and rules turned down with why."""
  cashRules(fundId: ID!, asOfDate: Date, knowledgeDate: DateTime): JSON!
  """Where cash goes unmatched across funds' last few periods, grouped by what the lines share, each group with a draft rule where one fits. Earlier periods are read as certified."""
  cashBreakPlan(fundIds: [ID!], periods: Int, limit: Int, asOfDate: Date, knowledgeDate: DateTime): JSON!
  """Replay a candidate cash match rule over funds' last few periods and score it against what people approved and unmatched."""
  backtestCashRule(rule: JSON!, fundIds: [ID!], periods: Int, asOfDate: Date, knowledgeDate: DateTime): JSON!
  """Whether the client's cash rule finder is set up, and its latest runs."""
  cashRuleFinder: JSON!
  """Job types the worker can run."""
  jobTypes: [JobType!]!
  """Schedules for the caller's clients. Tenant admins also see platform schedules."""
  jobSchedules: [JobSchedule!]!
  """Recent job runs, newest first."""
  jobRuns(status: String, scheduleId: ID, first: Int): [JobRun!]!
  """Workflows the caller can see: their clients' own, and the shared ones."""
  workflows: [Workflow!]!
  """One workflow with the graph of a version. Leave version out for the latest save."""
  workflow(id: ID!, version: Int): Workflow
  """Starting points for a new workflow."""
  workflowTemplates: [WorkflowTemplate!]!
  """Records to choose from when starting a run: the first few of a type, or those matching the search."""
  workflowRecordChoices(domainCode: String, search: String, first: Int): [WorkflowRecordChoice!]!
  """The kinds of step a workflow can have."""
  workflowNodeTypes: JSON!
  """Recent workflow runs, newest first."""
  workflowRuns(workflowId: ID, status: String, first: Int): [WorkflowRun!]!
  """One run with the graph it ran, each step, its audit log, and its reviews."""
  workflowRun(id: ID!): WorkflowRun
  """Reviews waiting for a person, the ones due soonest first. status defaults to OPEN. mine keeps those the caller can decide now."""
  workflowReviews(status: String, mine: Boolean): [WorkflowReview!]!
  """One review with its proposal, for deciding it where it is shown. Null when it is not found or not visible."""
  workflowReview(id: ID!): WorkflowReview
  """Who a review step can be assigned to: people holding workflow.review in the client, and the roles that grant it. Leave out clientId for a shared workflow."""
  workflowReviewerChoices(clientId: ID): WorkflowReviewerChoices!
  """Who is responsible for a record or a domain. Filter by record, by domain, to the caller's own, or to what one person holds by name or through a role."""
  responsibilities(entityId: ID, domainCode: String, mine: Boolean, userId: ID): [Responsibility!]!
  """Who is responsible for one record right now, after the nearest assignment wins."""
  responsibleForEntity(entityId: ID!, activity: String): [ResponsiblePerson!]!
  """Support requests the caller can see, newest activity first: their own, every one in their client with support.manage, or every client's for platform staff. Staff may narrow to one client."""
  supportRequests(clientId: ID): [SupportRequestSummary!]!
  """One support request with its conversation and files, or null when the caller cannot see it."""
  supportRequest(id: ID!): SupportRequest
  """How many open support requests have a message the caller has not read."""
  supportUnreadCount: Int!
  """Books set up in Accounting that the caller can see, narrowed by their view scope (matched as of asOfDate and knowledgeDate): basis, coverage, locked through and the last run, and how many books the scope leaves out. See docs/INVESTMENT_ACCOUNTING.md."""
  accountingBooks(asOfDate: Date, knowledgeDate: DateTime): JSON!
  """The administrator's balance on each of its own accounts to a day, from the journals loaded on a book (debit positive), optionally leaving out the journal with one reference, and how many loaded journals are dated later. A trial balance file is turned into a journal of movements against these."""
  accountingAdminBalances(bookId: ID!, to: Date!, excludingRef: String): JSON!
  accountingGlBatch(batchId: ID!): JSON!
  """One book's ledger on one basis for a period (default: the month to asOfDate, else to today): setup, coverage, locks, runs, journal lines, lots, and the tabs the Accounting page shows. knowledgeDate before now reads the books as known then."""
  accountingBook(bookId: ID!, basis: String!, from: Date, to: Date, asOfDate: Date, knowledgeDate: DateTime): JSON
  """The fund's full NAV statement for a book on Accounting: the Reconciliation page's NAV statement for the close period the As Of falls in, the administrator's figure against ours line by line. A book is its fund."""
  accountingNavStatement(bookId: ID!, asOfDate: Date, knowledgeDate: DateTime): JSON
  """One position in one book on a basis, for a period (default: the month to date): its P&L build (roll-forward), accrual terms, accrual and cash activity, and lots, with the tabs the Accounting page shows."""
  accountingPosition(bookId: ID!, positionId: ID!, basis: String!, from: Date, to: Date, asOfDate: Date, knowledgeDate: DateTime): JSON
  """The facilities (securities) the Accounting engine's positions hang off, each with its holders by book and basis, narrowed by the caller's view scope."""
  accountingFacilities(asOf: Date, asOfDate: Date, knowledgeDate: DateTime): JSON!
  """One facility across the books that hold it, for a period (default: the month to date): total accrual by holder and contract, its interest contracts, and assets and liabilities tied out against what is on file."""
  accountingFacility(securityId: ID!, basis: String, from: Date, to: Date, asOfDate: Date, knowledgeDate: DateTime): JSON
  """The caller's client's accounting setup: the chart of accounts, posting rules and policies (lot relief, amortization, trade recognition), with the tabs the Accounting page's Setup shows."""
  accountingSetup: JSON
  """The client's accounting engine: on or off, from which day cash waits for the bank, its history and its accounting jobs, as known at knowledge (now when none)."""
  accountingEngine(knowledge: String): JSON
  """The Accounting page's Workflows branch on the As Of day: the funds, facilities and the contracts up for roll in the window (default 45 days either side of As Of), and every booking with its rollback. See docs/INVESTMENT_ACCOUNTING.md, "Workflows"."""
  accountingWorkflows(asOfDate: Date, knowledgeDate: DateTime, rollFrom: Date, rollTo: Date): JSON
  """Accounting > Journals on the As Of day as known at Known: every book the caller reads with its rights, bases, lock and positions; manual journals, reversals, adjustments, recurring periods and files; drafts, templates, schedules, fund postings waiting for approval, maker-checker settings; and every tab the page draws (tabs). See docs/JOURNALS.md."""
  accountingJournals(asOfDate: Date, knowledgeDate: DateTime): JSON
  """Accounting > Agent notices on the As Of day as known at Known: every agent notice received (no body), the drafts made from them, the facilities they can be matched to, and every tab the page draws (tabs). See docs/AGENT_NOTICES.md."""
  accountingAgentNotices(asOfDate: Date, knowledgeDate: DateTime): JSON
  """One agent notice with its text, what was read from it, the facility it is matched to (holdings, contracts and global figures on its effective day as known at Known), the checks, the workflow it proposes with that workflow's preview, and its tabs (tabs)."""
  accountingAgentNotice(id: ID!, asOfDate: Date, knowledgeDate: DateTime): JSON
  """Works out what a workflow would write, writing nothing: kind NEW_LOAN, GLOBAL_PAYDOWN, CONTRACT_ROLL, CROSS_TRANSFER or RESTRUCTURING with its input. Returns the plan: legs, each basis's effect, warnings and what blocks booking."""
  accountingWorkflowPreview(kind: String!, input: JSON!, asOfDate: Date): JSON
  """The New records page's catalog for one flow (SECURITY, DEAL, FUND or INVESTOR): each entity type's templates, their fields (required ones marked; worked-out ones left out) and the links a record of the type must have. See docs/ONBOARDING.md."""
  onboardingCatalog(flow: String!): JSON!
  """Checks an onboarding, writing nothing: the records it makes or fills in, those it links to on file, the links, the fund's books, what stops it (blocking) and what can be left to finish later (gaps). Records it made earlier (input record id) are read at asOfDate and knowledgeDate."""
  onboardingPreview(flow: String!, input: JSON!, asOfDate: Date, knowledgeDate: DateTime): JSON!
  """The client's unfinished onboardings: drafts, and runs whose records were created with gaps, each with what is left worked out again from its records at asOfDate and knowledgeDate. See docs/ONBOARDING.md, "Save and finish later"."""
  onboardingRuns(asOfDate: Date, knowledgeDate: DateTime): JSON!
  """One onboarding run, ready to reopen: its flow, status, input (each record it made with its values on file at asOfDate and knowledgeDate), records and what is left, with the flow's catalog. Null when not on file."""
  onboardingRun(id: ID!, asOfDate: Date, knowledgeDate: DateTime): JSON
  """The open onboarding runs that made a record, for Finish onboarding on its page."""
  onboardingRunsForRecord(entityId: ID!, asOfDate: Date, knowledgeDate: DateTime): JSON!
  """What a book's positions (or a facility's holders) carry on the As Of day, each basis's face, cost, amortization, unrealized and accrued interest from its roll-forward: what a cross transfer or restructuring picks from."""
  accountingWorkflowHoldings(bookId: ID, securityId: ID, asOfDate: Date, knowledgeDate: DateTime): JSON
  """The named agents a workflow agent step can run as: the shared ones and this session's clients' own."""
  agents(clientId: ID): [Agent!]!
  """How an agent's proposed changes were decided by people in one client, per tool, and its autonomy grant."""
  agentTrackRecord(clientId: ID!, agentCode: String!, days: Int): AgentTrackRecord!
  """The data quality reviewer for the open client: whether it is set up, its recent runs, and the rule suggestions it filed."""
  dqReviewer: DqReviewer!
  """The data quality failures in scope as groups (one per rule and type, one per missing required attribute and type), ranked by impact, for choosing what a reviewer run covers."""
  dqReviewPlan(domainCode: String, entityId: ID, mine: Boolean): DqReviewPlan!
  """What a full pass would send now: groups no open review holds, narrowed to records the reviewer has not seen with their current value (every record when fresh), and roughly what it costs. Reads every group's records, so ask for it on demand."""
  dqFullReviewPreview(domainCode: String, entityId: ID, fresh: Boolean): DqFullReviewPreview!
  dqRuleWriteAccess: DQRuleWriteAccess!
  """The latest data profile of the open client and what it found in data no rule measures (docs/DATA_PATTERNS.md). status is OPEN (default), NORMAL, GONE or ALL."""
  dataPatterns(status: String): DataPatterns!
  """The workflow runs in flight, which agent is behind each, and the standing of every agent. With mine, only runs the caller started or that touch their universe."""
  agentsAtWork(mine: Boolean): AgentsAtWork!
  """One covenant tested on a date, with its definition line by line and quarter-end history."""
  covenantTest(covenantId: ID!, asOfDate: Date, history: Int): CovenantTest
  """Every covenant on a deal, tested on a date, without history."""
  dealCovenantTests(dealId: ID!, asOfDate: Date): [CovenantTest!]!
  """Covenant definitions to copy from, house standards included."""
  covenantLibrary(asOfDate: Date): [CovenantDefinitionChoice!]!
  """The records that are the caller's to care about: what they follow and what they are responsible for."""
  myUniverse: MyUniverse!
  """The people, roles, and activities a responsibility can be set to."""
  responsibilityChoices(clientId: ID): ResponsibilityChoices!
  """What starts this workflow when something happens: feed events or new data quality failures."""
  workflowTriggers(workflowId: ID!): [WorkflowTrigger!]!
  """Where this client's review notices are sent besides the assistant: email and Slack."""
  notificationSettings: NotificationSettings!
  """How each workflow did over the last days (default 30): runs, durations, review times, overdue reviews, approvals, slowest steps, commonest failure."""
  workflowAnalytics(days: Int): JSON!
  """Token use and cost of model calls this session can see. days is a rolling window (default 30, at most a year). from and to are ISO timestamps and override days. Filters match one feature, agent, user, or model."""
  agentUsage(days: Int, from: String, to: String, feature: String, agent: String, userId: ID, model: String, turnId: String, conversationId: String, subjectType: String, subjectId: String): JSON!
  """One model call, including its thinking, when this session can see that client."""
  agentCall(id: ID!): JSON
  """Forms workflow steps are waiting on. status defaults to OPEN; runId keeps one run's."""
  workflowForms(status: String, runId: ID): [WorkflowForm!]!
  workflowStages(status: String, runId: ID): [WorkflowStage!]!
  """
  Every open decision in a workflow run that you can act on now (a review to decide, a form to answer, a screen to work),
  overdue first, with the counts. withPlace adds each one's number on its run's checklist.
  """
  myTasks(withPlace: Boolean): WorkflowTaskList!
  workflowStageScreens: [WorkflowStageScreen!]!
  """The runs a run was split into, one per record: [{ id, status, input, createdAt, finishedAt, openReviews }]."""
  workflowRunChildren(runId: ID!): JSON!
  """
  A form by its private link, for someone outside the firm. Null when the link is wrong, used, or expired. Needs no sign-in.
  A form that requires sign-in shows only its title, sender, due date and the masked mailbox the code goes to
  until session (from verifyWorkflowPortalCode) is given: { title, from, dueAt, signInRequired, signedIn, codeTo, codeSent }
  then { …, instructions, fields, files }.
  """
  workflowPortalForm(token: String!, session: String): JSON
  """Places files arrive from, for the caller's clients. Stored credentials are never returned."""
  feedConnections: [FeedConnection!]!
  feeds: [Feed!]!
  """Files the feeds have seen, newest first."""
  receivedFiles(feedId: ID, first: Int): [ReceivedFile!]!
  """Saved maps a feed can load through."""
  feedMaps: [FeedMapOption!]!
  """Emails sent to EMAIL connections, newest first."""
  inboundMessages(connectionId: ID, first: Int): [InboundMessage!]!
  # Document content: types, templates, documents and search (see docs/DOCUMENTS.md)
  documentTypes: [DocumentType!]!
  documentTemplates(typeId: ID): [DocumentTemplate!]!
  documents(typeId: ID, entityId: ID, first: Int): [Document!]!
  document(id: ID!): Document
  documentChunks(documentId: ID!, sectionId: ID, first: Int, offset: Int): [DocumentChunk!]!
  documentText(id: ID!, start: Int!, end: Int!): DocumentText
  documentTags: [DocumentTag!]!
  searchDocuments(query: String!, tags: [String!], entityIds: [ID!], typeCodes: [String!], documentIds: [ID!], first: Int): DocumentSearchResult!
  documentFileUrl(id: ID!): String
  # Document analysis: frameworks, playbooks, families, scorecards (see docs/DOCUMENT_ANALYSIS.md)
  """Frameworks a document type is read into and scored on, shared and the caller's client's own, newest version first."""
  documentFrameworks(typeId: ID): [DocumentFramework!]!
  """House playbooks a document type is held to, shared and the caller's client's own."""
  documentPlaybooks(typeId: ID): [DocumentPlaybook!]!
  """The framework and playbook (shared, with the client's own laid over it) the caller's documents of a type are scored with at the Known date."""
  documentAnalysisConfig(typeId: ID!, knowledgeDate: DateTime): JSON
  """Document families (an agreement with its amendments, side letters and drafts) known at the Known date."""
  documentFamilies(typeId: ID, knowledgeDate: DateTime): [DocumentFamily!]!
  """One document's analysis: its fields with citations, scorecard, family, score drift across versions and across readings. Shape: DocumentAnalysisView in lib/document-analysis-store.ts."""
  documentAnalysis(documentId: ID!, asOfDate: Date, knowledgeDate: DateTime): JSON
  """Two versions of one deal, each field and criterion classed Exact match, Favorable, Minor deviation or Material drift. Shape: VersionDiffView."""
  documentVersionDiff(beforeId: ID!, afterId: ID!, asOfDate: Date, knowledgeDate: DateTime): JSON
  """Deals side by side, one row per criterion and per field; a family as its agreement in force at the As Of date. Shape: { matrix, problems, leftOut }."""
  documentComparison(documentIds: [ID!]!, asOfDate: Date, knowledgeDate: DateTime): JSON
  """Documents with a reading on file at the Known date, for choosing what to compare."""
  documentAnalysisIndex(typeId: ID, knowledgeDate: DateTime): JSON
  """What would strengthen a document: each change the rubric needs to lift a criterion, scored on the whole agreement, best first; precedent clauses from the client's other deals and the clause library; drafts so far. Shape: ImprovementsView in lib/document-improvement-store.ts."""
  documentImprovements(documentId: ID!, asOfDate: Date, knowledgeDate: DateTime): JSON
  """Reference clauses for a document type, shared (public filings) and the client's own model clauses, offered at the Known date."""
  clauseLibrary(typeId: ID!, criterion: String, knowledgeDate: DateTime): JSON
  """When the caller wants a summary, and whether delivery is on."""
  assistantSettings: AssistantSettings!
  """The focus areas of the caller's brief, their persona's overlaid with their own choices."""
  briefFocus: [BriefFocusArea!]!
  """The brief personas the caller's client offers: the shipped ones, less any it hid, with its own replacements and additions."""
  briefPersonas: [BriefPersonaOption!]!
  """What the caller has asked the assistant to follow."""
  assistantFollows: [AssistantFollow!]!
  """Where the caller's home page differs from their role default, for the client in this session."""
  homeLayout: HomeLayout!
  """Every role profile in the caller's client with its home template (role.manage)."""
  homeWidgetTemplates: [HomeWidgetTemplate!]!
  """The home widgets the caller designed, their client's widget templates, then the built-in ones."""
  homeWidgetDesigns: [HomeWidgetDesign!]!
  """Recent changes to what the caller follows, newest first."""
  homeActivity(days: Int, first: Int): [HomeActivityItem!]!
  """The caller's latest assistant brief, and whether the assistant is on."""
  homeBrief: HomeBrief!
  """What the caller follows, each with its latest change."""
  homeFollows: [HomeFollow!]!
  # Entity Management queries
  entityIdentifierDefinitions(domainCode: String): [EntityIdentifierDefinition!]!
  relationshipTypes: [RelationshipType!]!
  effectiveTemplates(entityIds: [ID!]!, asOfDate: Date): [EffectiveTemplate!]!
  templateChoiceSlots(entityId: ID!): [TemplateChoiceSlot!]!
  
  # Lineage and temporal queries
  fieldLineage(entityId: ID!, asOfDate: Date, knowledgeDate: DateTime): [FieldLineage!]!
  entityActivity(entityId: ID!, knowledgeDate: DateTime, attributeCode: String, limit: Int): [AttributeActivity!]!
  entityTimeline(entityId: ID!, knowledgeDate: DateTime, limit: Int): EntityTimeline!
  temporalHistory(entityId: ID!, attributeCode: String!, fromDate: Date!, toDate: Date!): [TemporalValue!]!
  
  # DQ queries
  dqRule(id: ID!): DQRule
  "Applies a rule expression to current records without saving it."
  dqRulePreview(input: DQRulePreviewInput!): DQRulePreview!
  dqRules(filter: DQRuleFilter, pagination: PaginationInput): [DQRule!]!
  dqExceptions(filter: DQExceptionFilter, pagination: PaginationInput): DQExceptionConnection!
  """With mine, only the records the caller is accountable for under Data quality: the nearest assignment names them."""
  dataQualityDashboard(domainCode: String, fromDate: Date, toDate: Date, knowledgeDate: DateTime, entityId: ID, mine: Boolean): DataQualityDashboard!
  """What gating data quality rules hold out of the golden record, by rule, at the Knowledge date and over the period."""
  dqGateSummary(domainCode: String, fromDate: Date, toDate: Date, knowledgeDate: DateTime, entityId: ID, mine: Boolean): DQGateSummary!
  """One gating rule's held values, record by record, open ones first."""
  dqGateHolds(ruleId: ID!, domainCode: String, fromDate: Date, toDate: Date, knowledgeDate: DateTime, entityId: ID, mine: Boolean, limit: Int, offset: Int): DQGateHoldPage!
  dqAvailabilityDetail(attributeCode: String!, domainCode: String, fromDate: Date, toDate: Date, knowledgeDate: DateTime, entityId: ID, mine: Boolean): AvailabilityDetail!
  staleAttributes(domainCode: String, olderThanDays: Int, asOfDate: Date, knowledgeDate: DateTime, entityId: ID, mine: Boolean): StaleAttributeReport!
  "The parent chain of each record, so lists can tell apart records whose names repeat. At most 2,000 records."
  recordContexts(entityIds: [ID!]!, asOfDate: Date, knowledgeDate: DateTime): [RecordContext!]!
  
  # Source queries
  dataSources(type: String, isActive: Boolean): [DataSource!]!
  dataSource(id: ID, code: String): DataSource
  dataSourceStats(sourceId: ID): DataSourceStats
  
  # Data Connection queries
  dataConnections(type: String, isActive: Boolean): [DataConnection!]!
  dataConnection(id: ID, code: String): DataConnection
  dataLoaders(connectionId: ID, isActive: Boolean): [DataLoader!]!
  dataLoader(id: ID, code: String): DataLoader
  
  # Import Map queries
  importMaps: [ImportMap!]!
  importMap(id: ID!): ImportMap
  identifierSuggestions(domainCode: String!): IdentifierSuggestionsResult!

  # Intersection queries
  intersectionTypes: [IntersectionType!]!
  intersectionType(id: ID, intersectionCode: String): IntersectionType
  intersections(filter: IntersectionFilter, pagination: PaginationInput, asOfDate: Date): IntersectionConnection!
  intersection(id: ID, intersectionCode: String, asOfDate: Date): Intersection

  # Precedence Rules queries
  precedenceRules(domainCode: String, attributeCode: String, isActive: Boolean): [PrecedenceRule!]!
  precedenceRule(id: ID!): PrecedenceRule

  # Golden Source queries
  goldenSource(entityId: ID!, attributeCode: String!): GoldenSource
  goldenSourcesForEntity(entityId: ID!): [GoldenSource!]!
  templatePrecedenceChain(templateId: ID!, attributeCode: String!): TemplatePrecedenceChain
  qualifyEntityTemplate(entityId: ID!, domainCode: String!): TemplateQualificationResult!
  evaluateGoldenSource(entityId: ID!, attributeCode: String!, domainCode: String!, templateId: ID): EvaluateGoldenSourceResult!

  # Tenancy queries
  me: Me!
  clients: [Client!]!
  client(id: ID!): Client
  clientModuleCatalog: [ClientModule!]!
  clientFeatures(clientId: ID!): ClientFeatures!
  clientUsers(clientId: ID!): [ClientUser!]!
  roles(clientId: ID): [Role!]!
  permissionsCatalog: [String!]!
  """Every right, with its area and label, in the order the admin page shows them."""
  rights: [Right!]!
  entityGrants(entityId: ID!): [EntityGrant!]!
  entityAccess(entityId: ID!): EntityAccessRecord
  entityAccessRoster(clientId: ID!, search: String): [EntityAccessRecord!]!
  myPermissions(clientId: ID!): [String!]!
  clientAuthRequirements(clientId: ID!): ClientAuthRequirements
  clientIdentityProviders(clientId: ID!): [ClientIdentityProvider!]!

  # Compliance Rules queries
  complianceRules(filter: ComplianceRuleFilter): [ComplianceRule!]!
  complianceRule(id: ID, ruleCode: String): ComplianceRule
  complianceEvaluationRuns(ruleId: ID, first: Int): [ComplianceEvaluationRun!]!
  complianceEvaluationRun(id: ID!): ComplianceEvaluationRun
  complianceResults(filter: ComplianceResultFilter, pagination: PaginationInput): ComplianceEvaluationResultConnection!
  complianceResultContributors(resultId: ID!): ComplianceResultContributors!
  # What a stored result is made of: each amount as scored, the limit, the
  # cushion and how to lay the drill out (compliance.explain_result).
  complianceResultExplanation(resultId: ID!): JSON!
  # The records behind one amount of a result. side is NUMERATOR, DENOMINATOR or LIMIT.
  complianceResultLineRecords(resultId: ID!, side: String!, lineOrder: Int!): ComplianceLineRecords!
  compliancePopulationPreview(input: CompliancePopulationPreviewInput!): CompliancePopulationPreview!
  # The Compliance page's board (Results tab). Without domainCode only the types are filled in.
  # entityIds limits it to those records (a surface's own panel); includeDescendants adds the
  # records under them by the type's own links (a fund's sleeves).
  complianceTargetBoard(domainCode: String, entityIds: [ID!], includeDescendants: Boolean): ComplianceTargetBoard!
  # domainCode limits it to the rules anchored on one entity type; entityIds to those records' results.
  complianceDashboard(asOfDate: Date, knowledgeDate: DateTime, domainCode: String, entityIds: [ID!]): ComplianceDashboard!
  # Booked book plus any number of buys and sells, scored together.
  evaluateComplianceProforma(
    anchorEntityId: ID!
    legs: [ComplianceProformaLegInput!]!
    asOfDate: Date!
    knowledgeDate: DateTime
    sourceScope: String
    ruleCodes: [String!]
  ): ComplianceProformaScore!
  # The booked book of one fund, scored on every rule it is enrolled in, as of a date.
  # The same evaluator the pro forma uses, with no buys or sells. One line per rule and group.
  complianceSnapshot(
    anchorEntityId: ID!
    asOfDate: Date!
    knowledgeDate: DateTime
    sourceScope: String
    ruleCodes: [String!]
  ): ComplianceSnapshot!
  # Largest additional par of one security. legs are the rest of the package.
  investmentCapacity(
    anchorEntityId: ID!
    securityId: ID
    securityCode: String
    asOfDate: Date!
    knowledgeDate: DateTime
    sourceScope: String
    ruleCodes: [String!]
    limitKind: String
    legs: [ComplianceProformaLegInput!]
    # Attributes the probed buy carries, and attributes that take the probed par as their value.
    probeAttributes: JSON
    probeParAttributes: [String!]
    # Par of the security the anchor already holds from the commitment being sized (an OCIO
    # sleeve's traded plan). The book counts it, so each room gains it back.
    bookedPar: Float
  ): ComplianceCapacity!
  # One security's capacity in every fund: the security found, each fund's
  # capacity and the rules the buy would worsen. security is an id, code or name.
  securityCapacity(
    security: String!
    asOfDate: Date!
    knowledgeDate: DateTime
    limitKind: String
  ): SecurityCapacityReport!

  # Reference List queries
  referenceLists(domainCode: String, isActive: Boolean): [ReferenceListSummary!]!
  referenceList(id: ID, listCode: String): ReferenceListDetail
  """The properties a reference list's values carry (a rating's Moody's rating factor, ordinal, CCC bucket) and each value's property values in force at the As Of date, as on file at the Knowledge date: { properties: [{ id, code, name, dataType, description }], values: { valueId: { propertyCode: { value, validFrom, validTo, knownSince, reason } } } }."""
  referenceListProperties(listCode: String!, asOfDate: Date, knowledgeDate: DateTime): JSON!
  """Every dated version of one list value's properties, newest first, with when each was on file and why it changed."""
  listValuePropertyHistory(valueId: ID!): JSON!
  normalizeValue(listCode: String!, values: [String!]!): [NormalizationResult!]!

  # Record experiences: editable multi-entity working screens
  recordExperiences(anchorDomainCode: String, isActive: Boolean): [RecordExperience!]!
  recordExperience(experienceCode: String!): RecordExperience
  # What a section of each kind shows and needs, for the experience designer.
  experienceSectionKinds: [ExperienceSectionKind!]!
  # Checks a draft experience against the caller's data model without saving it.
  checkRecordExperience(input: JSON!): ExperienceCheck!

  # Reporting (dashboards & narratives)
  dashboards(domainCode: String, isActive: Boolean): [Dashboard!]!
  dashboard(id: ID, dashboardCode: String): Dashboard
  "The active dashboard that qualifies for one record in a family, chosen by its facts at the As Of and Known dates."
  dashboardForEntity(domainCode: String!, entityId: ID!, family: String, dashboardCode: String, asOfDate: String, knowledgeDate: String): DashboardResolution!
  narratives(domainCode: String, isActive: Boolean): [Narrative!]!
  narrative(id: ID, narrativeCode: String): Narrative
  narrativeRuns(narrativeId: ID!, entityId: ID, first: Int, statuses: [String!]): [NarrativeRun!]!
  narrativeRun(id: ID!): NarrativeRun
  "Every narrative schedule on one record the caller can read (docs/NARRATIVES.md, Schedules)."
  narrativeSchedules(entityId: ID!): [NarrativeSchedule!]!
  runDataQueries(queries: JSON!, entityId: ID, entityCode: String, params: JSON, asOfDate: String, knowledgeDate: String): DataQueryResponse!
  # Report templates (docs/REPORT_BUILDER.md). Previews and runs are laid out by the app's /api/reports route.
  reportTemplates(domainCode: String, includeInactive: Boolean): [ReportTemplate!]!
  reportTemplate(id: ID, code: String): ReportTemplate
  reportRuns(templateId: ID, entityId: ID, first: Int): [ReportRun!]!
  "A signed link to a run's file for five minutes: format pdf (default), or pptx for a deck."
  reportRunFileUrl(runId: ID!, format: String): String
  gridQuery(input: GridQueryInput!): GridResult!
  # Views: saved data tables for an entity type
  entityViews(domainCode: String): [EntityView!]!
  entityView(id: ID!): EntityView
  "The client's saved population filters: of one entity type, or of every type when domainCode is left out."
  populationFilters(domainCode: String): [PopulationFilter!]!
  "What reads one population filter: the views that open with it and the view scopes that narrow by it."
  populationFilterUses(id: ID!): PopulationFilterUses!
  # View scopes: which records each person's lists show by default (lib/view-scope.ts)
  viewScopes(clientId: ID): [ViewScope!]!
  viewScopeRoleDefaults(clientId: ID!): [ViewScopeRoleDefault!]!
  # The caller's view scope in the client they work in, and the scopes they may pick.
  myViewScope: MyViewScope!
  "A draft of related records (docs/RECORD_BUNDLES.md): its records, links and values. Null when it is not found or not the caller's to use."
  bundle(id: ID!): BundleDraft
  "The caller's drafts in the clients they work in: those not yet promoted, or with all every draft they started."
  myBundles(all: Boolean): [BundleSummary!]!

  # Surface composition
  surfaces: [SurfaceDefinition!]!
  surfaceCatalog(surfaceCode: String!): SurfaceCatalog
  resolveSurface(surfaceCode: String!, profileCode: String, entityId: ID, entityCode: String, facts: JSON): SurfaceResolution
  entitySurface(entityId: ID, entityCode: String): SurfaceResolution
  "The surface each entity type's records open on: the default and each client's own rows."
  recordSurfaces: [RecordSurface!]!
  reconciliationDefinitions(domainCode: String): [ReconciliationDefinition!]!
  reconciliationRuns(status: String, first: Int): [ReconciliationRun!]!
  reconciliationRun(id: ID!): ReconciliationRun
}

type Mutation {
  """Save a CRM email, meeting, call, note or task. input: {id, kind, subject, occurredAt, endsAt, direction, bodyText, location, private, dueOn, done, parties: [{entityId, address, name, role}]}. Addresses are matched to contacts; an unknown one is staged."""
  crmSaveInteraction(input: JSON!): JSON!
  """Take a CRM interaction off the record. It stays known as it was before now."""
  crmRemoveInteraction(id: ID!): Boolean!
  """Publish an email from Outlook to the CRM: its subject, body, people and attachments, tagged to every contact and company it involves and any further records given. Publishing the same email again updates it. Unknown addresses are staged."""
  crmPublishEmail(input: JSON!): JSON!
  """Tag a saved interaction to more records (add) or untag them (remove), by entity id. The people on it stay. Returns the interaction."""
  crmTagInteraction(id: ID!, add: [ID!], remove: [ID!]): JSON!
  """Decide a staged address: APPROVE (a new contact, with contact: {firstName, lastName, companyId, role, title}), MERGE (into contactId), DISMISS, INTERNAL (one of our own people) or REOPEN (undo any decision)."""
  crmDecideStaged(id: ID!, action: String!, contactId: ID, note: String, contact: JSON): JSON!
  """Add a contact, with their affiliation when a company is given. input: {firstName, lastName, email, phoneWork, phoneMobile, companyId, role, title}."""
  crmCreateContact(input: JSON!): JSON!
  """Add a person's affiliation with a company. input: {contactId, companyId, role, title, primary, start}."""
  crmCreateAffiliation(input: JSON!): ID!
  """Add a company, optionally linking role records (an Issuer, a Sponsor...) to it. input: {name, values: {ATTRIBUTE_CODE: value}, roleRecordIds}."""
  crmCreateCompany(input: JSON!): ID!
  """Point role records (an Issuer, a Sponsor, an Investor...) at a company."""
  crmLinkRoleRecords(companyId: ID!, recordIds: [ID!]!): Int!
  """One company per firm for role records with none: records with the same firm name share one, and a company of that name already there is used."""
  crmMakeCompanies(recordIds: [ID!]!): JSON!
  """Replace the client's own email domains. People writing from them are our side and never staged."""
  crmSaveInternalDomains(domains: [String!]!): [String!]!
  """Change a company's coverage in the CRM: values {COMPANY_COVERAGE_TIER, COMPANY_COVERAGE_OWNER, COMPANY_LENSES, COMPANY_EXPOSURE, COMPANY_STATUS: value}. Each is a manual entry with the reason."""
  crmSetCompany(companyId: ID!, values: JSON!, reason: String): JSON!
  """Act on a signal found in a CRM interaction: action TASK (makes a task, task: {subject, dueOn, companyId, teamMember}), DISMISS, or CLEAR to take either back."""
  crmDecideSignal(interactionId: ID!, signalType: String!, action: String!, task: JSON): JSON!
  """Keep role records (placeholders) out of CRM company mapping, or bring them back with exclude false. Returns how many changed."""
  crmExcludeRecords(recordIds: [ID!]!, exclude: Boolean!, reason: String): Int!
  """Add a fundraise. input: {name, target, hardCap, firstClose, owner, fundId}."""
  crmCreateRaise(input: JSON!): ID!
  """Add an investor company to a fundraise. input: {raiseId, companyId, stage, ask, note}. A company already in the raise is not added twice."""
  crmAddRaiseInvestor(input: JSON!): ID!
  """Change an investor's stage, ask or amount in a fundraise, with the stage rules applied: a stage that holds an amount takes the ask when the amount is zero, an earlier stage sets it to zero, and an amount on an earlier stage moves it to soft circle. input: {id, stage, ask, amount, note, reason}."""
  crmSetRaiseInvestor(input: JSON!): JSON!
  saveSurfaceCatalog(surfaceCode: String!, tabs: JSON!): SurfaceCatalog!
  "Set the surface an entity type's records open on. A client row with no surfaceUrl keeps that client on the record page."
  saveRecordSurface(input: SaveRecordSurfaceInput!): RecordSurface!
  "Remove a row, so the client follows the default again, or the type opens on the record."
  removeRecordSurface(clientId: ID, domainCode: String!): Boolean!
  """Replace a covenant's definition from a first test date with a copy of a library definition. Earlier quarters keep the definition they were tested under."""
  copyCovenantDefinition(covenantId: ID!, fromCovenantId: ID!, effectiveFrom: Date!): CovenantTest!
  """Store the covenant's calculated value again for every quarter end."""
  recalculateCovenant(covenantId: ID!): CovenantTest!

  # Generic entity mutations
  createEntity(input: CreateEntityInput!): CreateEntityResult!
  updateEntity(input: UpdateEntityInput!): UpdateEntityResult!
  saveEntityAlias(input: SaveEntityAliasInput!): SaveEntityAliasResult!
  deleteEntityAlias(id: ID!): MutationResult!
  
  # Relationship mutations
  createRelationship(input: EntityRelationshipInput!): CreateRelationshipResult!
  updateRelationship(input: UpdateRelationshipInput!): UpdateRelationshipResult!
  deleteRelationship(id: ID!): DeleteRelationshipResult!
  
  # Attribute mutations
  updateAttribute(input: UpdateAttributeInput!): UpdateAttributeResult!
  splitValidTime(input: SplitValidTimeInput!): SplitValidTimeResult!
  submitManualOverride(input: ManualOverrideInput!): ManualOverrideResult!
  clearManualOverride(input: ClearManualOverrideInput!): ClearManualOverrideResult!
  """Save manual entries from Excel through the same writer as submitManualOverride. Only rows a preview finds READY are written; unchanged values are skipped. At most 200."""
  submitTapOverrides(overrides: [TapOverrideInput!]!, reason: String!): [TapOverridePlan!]!
  addCompetingSource(input: AddCompetingSourceInput!): AddCompetingSourceResult!
  deleteCompetingSource(input: DeleteCompetingSourceInput!): DeleteCompetingSourceResult!
  # Removes one stored version of a value. The same source's version just before it runs on to cover the gap.
  deleteAttributeVersion(input: DeleteAttributeVersionInput!): DeleteCompetingSourceResult!
  
  # Metadata mutations
  createDomainType(input: CreateDomainTypeInput!): CreateDomainTypeResult!
  createDomainGroup(input: CreateDomainGroupInput!): CreateDomainGroupResult!
  updateDomainType(input: UpdateDomainTypeInput!): UpdateDomainTypeResult!
  # Turn a whole entity type off or on for a client. Its records stay stored.
  setClientTypeHidden(clientId: ID!, domainCode: String!, hidden: Boolean!): ClientCatalogTypeResult!
  # Hide or show fields of one entity type for a client. A required field cannot be hidden.
  setClientFieldsHidden(clientId: ID!, domainCode: String!, attributeIds: [ID!]!, hidden: Boolean!): ClientCatalogTypeResult!
  # Set what a client calls an entity type. A blank name clears it.
  setClientTypeName(clientId: ID!, domainCode: String!, displayName: String): ClientCatalogTypeResult!
  # Add a word a client uses for an entity type. Import mapping and search match on it.
  addClientTypeWord(clientId: ID!, domainCode: String!, label: String!): ClientCatalogTypeResult!
  # Remove one of a client's own words. A shared alias is not touched.
  removeClientTypeWord(clientId: ID!, domainCode: String!, aliasId: ID!): ClientCatalogTypeResult!
  # Set what the client this session is working in calls a field. A blank name clears it.
  setClientFieldName(attributeId: ID!, displayName: String): MutationResult!
  deleteDomainType(id: ID!): DeleteDomainTypeResult!
  createAttribute(input: CreateAttributeInput!): CreateAttributeResult!
  updateAttributeDefinition(input: UpdateAttributeDefinitionInput!): UpdateAttributeDefinitionResult!
  createAttributeSection(domainCode: String!, sectionName: String!): AttributeSectionResult!
  renameAttributeSection(id: ID!, sectionName: String!): AttributeSectionResult!
  reorderAttributeSections(domainCode: String!, orderedIds: [ID!]!): AttributeSectionResult!
  updateAttributeSection(id: ID!, columnCount: Int!): AttributeSectionResult!
  deleteAttributeSection(id: ID!): AttributeSectionResult!
  reorderSectionAttributes(domainCode: String!, sectionName: String!, attributeIds: [ID!]!): AttributeSectionResult!
  processCalculatedAttributes(limit: Int): ProcessCalculatedAttributesResult!
  updateCalcExpression(id: ID!, expression: JSON!, operands: [CalcOperandInput!]): UpdateCalcExpressionResult!
  updateCalcAggregate(id: ID!, aggregateFn: String!, measure: CalcOperandInput!, weightAttributeCode: String): UpdateCalcExpressionResult!
  deleteAttribute(id: ID!): MutationResult!
  createTemplate(input: CreateTemplateInput!): CreateTemplateResult!
  updateTemplate(id: ID!, input: UpdateTemplateInput!): UpdateTemplateResult!
  assignAttributeToTemplate(input: AssignAttributeInput!): AssignAttributeResult!
  updateTemplateAttribute(input: UpdateTemplateAttributeInput!): UpdateTemplateAttributeResult!
  reorderTemplateAttributes(input: ReorderTemplateAttributesInput!): ReorderTemplateAttributesResult!
  unassignAttributeFromTemplate(templateId: ID!, attributeId: ID!): MutationResult!
  applyStatementTemplate(input: ApplyStatementTemplateInput!): ApplyStatementTemplateResult!
  """
  Enter a borrower's twelve-month figures (an LTM, or a full year) by hand, from the CIM, the model or a lender
  presentation. They go onto the borrower's statement record for that period end, period type and basis (made when
  there is none) as Manual Entry values, valid from the period end, with the reason. With fewer than four quarters on
  file the deal's Financials roll them forward as a pro forma twelve months. figures maps a statement line code to an
  amount in the stored sign (costs positive), whole units. Returns entityId, entityCode, entityName, created, written.
  """
  enterStatementFigures(issuerId: ID!, periodEnd: Date!, periodType: String!, basis: String, figures: JSON!, reason: String!): JSON!
  updateTemplateSourcePreference(input: UpdateTemplateSourcePreferenceInput!): UpdateTemplateSourcePreferenceResult!
  mergeEntities(survivorId: ID!, retiredId: ID!, fieldChoices: [MergeFieldChoiceInput!], matchScore: Int, matchReasons: JSON): MergeEntitiesResult!
  updateMatchRule(input: UpdateMatchRuleInput!): UpdateMatchRuleResult!
  createMatchRule(input: CreateMatchRuleInput!): UpdateMatchRuleResult!
  commitAllocation(dealId: ID!, asOfDate: Date, holds: [AllocationHoldInput!], adjustments: [AllocationAdjustmentInput!]): AllocationPreview!
  """Confirm a deal's saved allocation (its stage becomes Closing) or step it back (Allocation). Either way its funds' positions are brought in line: confirmed amounts are booked into them, a step back takes them back out."""
  confirmDealAllocation(dealId: ID!, confirm: Boolean!, asOfDate: Date): DealBookingResult!
  """Move a deal to a stage from asOfDate. Moving to IC approved or later while the IC memo does not show approval needs a reason. Moving to or from Closing or Funded books or takes back the allocation."""
  setDealStage(dealId: ID!, stage: String!, asOfDate: Date, reason: String): DealStageResult!
  """Certify a process on a record. The database stamps the knowledge instant; from then on the record's page reads at that instant and the given As Of date."""
  certify(input: CertifyInput!): Certification!
  """Reopen: the certification stops pinning its page. It is kept, with who reopened it and why. The reason is required."""
  revokeCertification(id: ID!, reason: String!): Certification!
  """Set, for the record's client, whether a second person must certify the process and whether the step after needs a certification in force. Needs compliance.manage. Every setting is kept."""
  setCertificationRule(processCode: String!, subjectEntityId: ID!, secondPerson: Boolean!, requiredToProceed: Boolean!): CertificationRule!
  # Run the deal performance model on the committed allocation and store its outputs as attribute values.
  refreshDealPerformance(dealId: ID!, asOfDate: Date): DealPerformanceRefresh!
  
  # DQ mutations
  """Switches a shared data quality rule off (or back on) for the caller's client. Switching it off needs a reason."""
  setDQRuleForClient(ruleId: ID!, active: Boolean!, reason: String, clientId: ID): CreateDQRuleResult!
  """Makes the caller's client's own copy of a shared data quality rule (code <CODE>_OWN) and switches the shared rule off for that client, with the reason. Needs dq.manage."""
  forkDQRule(ruleId: ID!, reason: String!, clientId: ID): CreateDQRuleResult!
  """Makes a rule gate the golden source, or stops it: a failing source value is held and the next source wins. Re-decides every record the rule checks. Needs an attribute on the rule, and the rights to change it."""
  setDQRuleGating(ruleId: ID!, gates: Boolean!): CreateDQRuleResult!
  """Keep golden (KEEP, needs a note) or Raise with source (RAISE) on a held value. To accept the held value, save it as a manual value."""
  decideGateHold(holdId: ID!, action: String!, note: String): DecideGateHoldResult!
  createDQRule(input: CreateDQRuleInput!): CreateDQRuleResult!
  updateDQRule(input: UpdateDQRuleInput!): UpdateDQRuleResult!
  resolveDQException(input: ResolveDQExceptionInput!): ResolveDQExceptionResult!
  recordDQDisposition(input: RecordDQDispositionInput!): RecordDQDispositionResult!
  resolveConsensus(input: ResolveConsensusInput!): ResolveConsensusResult!
  reopenConsensus(input: ReopenConsensusInput!): ReopenConsensusResult!
  confirmAttributeReceipt(entityId: ID!, attributeCode: String!): ConfirmAttributeReceiptResult!
  
  # Intersection mutations
  createIntersectionType(input: CreateIntersectionTypeInput!): CreateIntersectionTypeResult!
  updateIntersectionType(input: UpdateIntersectionTypeInput!): UpdateIntersectionTypeResult!
  deleteIntersectionType(id: ID!): DeleteIntersectionTypeResult!
  createIntersection(input: CreateIntersectionInput!): CreateIntersectionResult!
  updateIntersection(input: UpdateIntersectionInput!): UpdateIntersectionResult!
  deleteIntersection(id: ID!): DeleteIntersectionResult!
  
  # Source Registry mutations
  createDataSource(input: CreateDataSourceInput!): CreateDataSourceResult!
  updateDataSource(input: UpdateDataSourceInput!): UpdateDataSourceResult!
  deleteDataSource(id: ID!): DeleteDataSourceResult!
  testDataSourceConnection(id: ID!): TestDataSourceConnectionResult!
  toggleDataSourceActive(id: ID!, active: Boolean!): ToggleDataSourceActiveResult!
  reorderSources(order: [SourceReorderInput!]!): ReorderSourcesResult!
  
  # Data Connection mutations
  createDataConnection(input: CreateDataConnectionInput!): CreateDataConnectionResult!
  updateDataConnection(id: ID!, input: UpdateDataConnectionInput!): UpdateDataConnectionResult!
  deleteDataConnection(id: ID!): DeleteDataConnectionResult!
  testDataConnection(id: ID!): TestDataConnectionResult!
  
  # Data Loader mutations
  createDataLoader(input: CreateDataLoaderInput!): CreateDataLoaderResult!
  updateDataLoader(id: ID!, input: UpdateDataLoaderInput!): UpdateDataLoaderResult!
  deleteDataLoader(id: ID!): DeleteDataLoaderResult!
  triggerDataLoader(id: ID!): TriggerDataLoaderResult!
  
  # Import Map mutations
  createImportMap(input: CreateImportMapInput!): CreateImportMapResult!
  updateImportMap(input: UpdateImportMapInput!): UpdateImportMapResult!
  deleteImportMap(id: ID!): DeleteImportMapResult!
  analyzeImportMap(input: AnalyzeImportMapInput!): AnalyzeImportMapResult!
  executeImportMap(input: ExecuteImportMapInput!): ExecuteImportMapResult!

  # Relationship type (dimension) mutations
  createRelationshipType(input: CreateRelationshipTypeInput!): CreateRelationshipTypeResult!
  updateRelationshipType(input: UpdateRelationshipTypeInput!): UpdateRelationshipTypeResult!
  deleteRelationshipType(id: ID!): DeleteRelationshipTypeResult!
  setEntityTemplateChoice(input: SetEntityTemplateChoiceInput!): SetEntityTemplateChoiceResult!

  # Entity identifier (match key) mutations
  createEntityIdentifier(input: CreateEntityIdentifierInput!): CreateEntityIdentifierResult!
  updateEntityIdentifier(input: UpdateEntityIdentifierInput!): UpdateEntityIdentifierResult!
  deleteEntityIdentifier(id: ID!): DeleteEntityIdentifierResult!

  # Precedence Rules mutations
  createPrecedenceRule(input: CreatePrecedenceRuleInput!): CreatePrecedenceRuleResult!
  updatePrecedenceRule(id: ID!, input: UpdatePrecedenceRuleInput!): UpdatePrecedenceRuleResult!
  deletePrecedenceRule(id: ID!): DeletePrecedenceRuleResult!
  updateAttributeDefaultPrecedence(attributeCode: String!, chain: [String!]!): UpdateDefaultPrecedenceResult!
  reorderPrecedenceChain(ruleId: String!, chain: [PrecedenceChainInput!]!): ReorderPrecedenceChainResult!

  # Golden Source mutations
  resolveGoldenSource(entityId: ID!, attributeCode: String!, domainCode: String!, templateId: ID, validFrom: Date): ResolveGoldenSourceResult!
  batchResolveGoldenSources(domainCode: String!, attributeCode: String!, templateCode: String): BatchResolveGoldenSourcesResult!
  updateTemplatePrecedenceChain(templateId: ID!, attributeCode: String!, chain: [String!]!): UpdateTemplatePrecedenceChainResult!
  # Pin one source for a record's attribute, so it wins whatever the source sequence says. Needs a reason.
  pinGoldenSource(entityId: ID!, attributeCode: String!, sourceCode: String!, reason: String!): SourcePinResult!
  # Remove the pin; the sequence decides again.
  unpinGoldenSource(entityId: ID!, attributeCode: String!, reason: String): SourcePinResult!

  # Tenancy mutations
  createClient(input: CreateClientInput!): MutationResult!
  setClientModules(clientId: ID!, curated: Boolean!, moduleCodes: [String!]!): MutationResult!
  # Switch one entity type, surface, workflow or tool on or off for a curated client.
  setClientFeature(clientId: ID!, kind: String!, code: String!, on: Boolean!): MutationResult!
  "Tenant admin: keep one answer ready in the background for a client (true), not (false), or follow the shared default (null)."
  setClientWarm(clientId: ID!, question: String!, warm: Boolean): MutationResult!
  createRole(input: CreateRoleInput!): MutationResult!
  inviteUser(input: InviteUserInput!): MutationResult!
  assignRole(input: AssignRoleInput!): MutationResult!
  revokeRole(clientId: ID!, userId: ID!, roleId: ID!): MutationResult!
  deactivateClientUser(clientId: ID!, userId: ID!): MutationResult!
  grantEntityAccess(input: GrantEntityAccessInput!): MutationResult!
  revokeEntityAccess(id: ID!): MutationResult!
  setEntityRoleAccess(clientId: ID!, entityId: ID!, roles: [EntityRoleGrantInput!]!): MutationResult!
  # Enter one of your own clients, as a fresh sign-in into it (tenancy.enter_client).
  enterClient(clientId: ID!): EnterClientResult!
  updateProfile(input: UpdateProfileInput!): UpdateProfileResult!
  updateClientAuthRequirements(input: UpdateClientAuthRequirementsInput!): MutationResult!
  upsertClientIdentityProvider(input: UpsertClientIdentityProviderInput!): MutationResult!
  deleteClientIdentityProvider(id: ID!): MutationResult!

  # Compliance Rules mutations
  createComplianceRule(input: CreateComplianceRuleInput!): CreateComplianceRuleResult!
  updateComplianceRule(id: ID!, input: UpdateComplianceRuleInput!): UpdateComplianceRuleResult!
  deleteComplianceRule(id: ID!): DeleteComplianceRuleResult!
  createComplianceRuleVersion(input: CreateComplianceRuleVersionInput!): CreateComplianceRuleVersionResult!
  createComplianceScopeAssignment(input: CreateComplianceScopeAssignmentInput!): CreateComplianceScopeAssignmentResult!
  deleteComplianceScopeAssignment(id: ID!): DeleteComplianceScopeAssignmentResult!
  evaluateComplianceRule(input: EvaluateComplianceRuleInput!): EvaluateComplianceRuleResult!
  enqueueComplianceRun(input: EnqueueComplianceRunInput!): EnqueueComplianceRunResult!
  # Read as of the user's dates. Unsaved holds or adjustments can only be scored against what is known now.
  scoreDealCompliance(dealId: ID!, asOfDate: Date, knowledgeDate: DateTime, holds: [AllocationHoldInput!], adjustments: [AllocationAdjustmentInput!]): DealComplianceScore!
  runDealHypo(dealId: ID!, asOfDate: Date, knowledgeDate: DateTime, holds: [AllocationHoldInput!], adjustments: [AllocationAdjustmentInput!]): DealHypoRun!
  upsertComplianceThreshold(input: UpsertComplianceThresholdInput!): UpsertComplianceThresholdResult!
  deleteComplianceThreshold(id: ID!): DeleteComplianceThresholdResult!

  # Reference List mutations
  createReferenceList(input: CreateReferenceListInput!): CreateReferenceListResult!
  updateReferenceList(input: UpdateReferenceListInput!): UpdateReferenceListResult!
  deleteReferenceList(id: ID!): DeleteReferenceListResult!
  addReferenceListValue(input: AddReferenceListValueInput!): ReferenceListValueResult!
  updateReferenceListValue(input: UpdateReferenceListValueInput!): ReferenceListValueResult!
  deleteReferenceListValue(id: ID!): DeleteReferenceListValueResult!
  addValueSynonyms(input: AddSynonymsInput!): ReferenceListValueResult!
  removeValueSynonyms(input: AddSynonymsInput!): ReferenceListValueResult!
  """Sets one property of one list value from validFrom on (omitted: for all time). An empty value ends it from that date. What was on file before is kept for Known reads. A reason is required. Calculations that read the property (rating factor, CCC flag) are queued again."""
  setListValueProperty(valueId: ID!, propertyCode: String!, value: String, validFrom: Date, reason: String!): JSON!
  """Declares a property on a reference list (code: lower case; dataType: NUMBER, BOOLEAN or STRING), or renames and re-describes one already declared."""
  saveListProperty(listId: ID!, propertyCode: String!, propertyName: String!, dataType: String!, description: String, displayOrder: Int): JSON!
  linkAttributeToList(attributeId: ID!, listCode: String!): LinkAttributeToListResult!

  # Reporting (dashboards & narratives)
  createDashboard(input: CreateDashboardInput!): CreateDashboardResult!
  updateDashboard(id: ID!, input: UpdateDashboardInput!): UpdateDashboardResult!
  deleteDashboard(id: ID!): DeleteDashboardResult!
  # Record experiences: working screens designed in the app, saved for the caller's client.
  createRecordExperience(input: RecordExperienceInput!): RecordExperienceResult!
  updateRecordExperience(id: ID!, input: RecordExperienceInput!): RecordExperienceResult!
  deleteRecordExperience(id: ID!): DeleteRecordExperienceResult!
  saveEntityView(id: ID, input: EntityViewInput!): SaveEntityViewResult!
  deleteEntityView(id: ID!): DeleteEntityViewResult!
  savePopulationFilter(id: ID, input: PopulationFilterInput!): SavePopulationFilterResult!
  deletePopulationFilter(id: ID!): DeletePopulationFilterResult!
  # Administrators only. Needs a code and a description. Withdrawn when the definition changes.
  certifyPopulationFilter(id: ID!, note: String): SavePopulationFilterResult!
  withdrawPopulationCertification(id: ID!): SavePopulationFilterResult!
  # Record bundles (docs/RECORD_BUNDLES.md): a draft of related records, written at once by promoteBundle.
  "Start a draft. anchorEntityId adds a live record to work from, such as the deal or fund new records hang off."
  startBundle(input: StartBundleInput!): BundleResult!
  "Add a new record to a draft, or change a new record's name, code or template (input.recordId). Answers the record's id."
  bundleAddRecord(bundleId: ID!, input: BundleRecordInput!): BundleResult!
  "Bring a live record into a draft, to change its values or link new records to it."
  bundleUseRecord(bundleId: ID!, entityId: ID!): BundleResult!
  "Take a record out of a draft, with its values and links."
  bundleRemoveRecord(bundleId: ID!, recordId: ID!): BundleResult!
  "Set a value in a draft. An empty value ends a live record's value from validFrom."
  bundleSetValue(bundleId: ID!, input: BundleValueInput!): BundleResult!
  bundleRemoveValue(bundleId: ID!, recordId: ID!, attributeCode: String!): BundleResult!
  "Link two records in a draft. One end must be in the draft; the types must be the ones the relationship joins."
  bundleLink(bundleId: ID!, input: BundleLinkInput!): BundleResult!
  bundleUnlink(bundleId: ID!, input: BundleLinkInput!): BundleResult!
  renameBundle(bundleId: ID!, title: String, asOfDate: Date): BundleResult!
  discardBundle(bundleId: ID!): MutationResult!
  "Write a draft: every record, link and value at once, or nothing. Refused while BundleDraft.check names a blocker; overrideReason lifts a data quality block."
  promoteBundle(bundleId: ID!, overrideReason: String): PromoteBundleResult!
  saveViewScope(id: ID, input: ViewScopeInput!): SaveViewScopeResult!
  deleteViewScope(id: ID!): ViewScopeMutationResult!
  # A role's default scope: scopeId, or everyRecord, or neither to remove it.
  setViewScopeRoleDefault(clientId: ID!, roleId: ID!, scopeId: ID, everyRecord: Boolean): ViewScopeMutationResult!
  # The caller's own pick: scopeId, or everyRecord, or neither to go back to their roles' defaults.
  "Star a view scope (scopeId), a system scope (systemScope: MY_FOLLOWS) or Every record (everyRecord) as the caller's favorite; none unstars it. The answer is read with this request's pick."
  setFavoriteViewScope(scopeId: ID, systemScope: String, everyRecord: Boolean): MyViewScope!
  createNarrative(input: CreateNarrativeInput!): CreateNarrativeResult!
  updateNarrative(id: ID!, input: UpdateNarrativeInput!): UpdateNarrativeResult!
  deleteNarrative(id: ID!): DeleteNarrativeResult!
  publishNarrativeRun(id: ID!, label: String): NarrativeRun!
  saveReportDraft(templateId: ID!, definition: JSON!): ReportTemplateResult!
  discardReportDraft(templateId: ID!): ReportTemplateResult!
  "A new report template for the caller's client, from a blank document or deck or a copy of a shipped example."
  createReportTemplate(input: CreateReportTemplateInput!): ReportTemplateResult!
  publishReportTemplate(templateId: ID!, definition: JSON, note: String): ReportTemplateResult!
  unpublishNarrativeRun(id: ID!): NarrativeRun!
  "Puts a narrative on a schedule for one record, or changes that schedule. Anyone who can read the record may add one."
  saveNarrativeSchedule(input: SaveNarrativeScheduleInput!): NarrativeScheduleResult!
  deleteNarrativeSchedule(id: ID!): MutationResult!

  openReconciliationRun(input: OpenReconciliationRunInput!): ReconciliationRunResult!
  resolveReconciliationLine(input: ResolveReconciliationLineInput!): ReconciliationRunResult!
  decideReconciliationRun(input: DecideReconciliationRunInput!): ReconciliationRunResult!
  """Record a decision on one review item or break of a fund close: ACCEPT, ADJUST or QUERY on an item, EXPLAIN with a note on check:<check id>, or an empty decision to clear the one on file. The same action as the assistant's record_rec_decision."""
  recordRecDecision(fundId: ID!, periodEnd: Date!, itemId: String!, decision: String!, note: String, asOfDate: Date): JSON!
  """Submit a fund close's review for certification: the reviewer's sign-off, kept with who and when. Refused while a break, item, query or agent finding is left to settle."""
  submitRecReview(fundId: ID!, periodEnd: Date!, asOfDate: Date): JSON!
  """Moves a CLO fund to a point on its Moody's test matrix from effectiveDate: writes the point and the limits it gives (maximum WARF, minimum spread, minimum diversity) on the CLO transaction, and moves the fund's WARF, WAS and diversity targets from that date (the old ones end the day before). Returns the cell's WARF, the targets moved and any matrix rule the fund is not enrolled in. A reason is required."""
  cloChooseMatrixPoint(fundId: ID!, diversity: Float!, spreadBps: Float!, effectiveDate: Date!, reason: String!): JSON!
  """Reshapes a CLO's model portfolio from a date, with a reason: each change resizes, reprices, sets the max price, drops or restores a target (targetId), or adds a security as a new target (securityId, name, par). reasonCode is one of the CLO_TARGET_CHANGE_REASON list (INITIAL, FILLED, PRICE_MOVED, SUBSTITUTION, RATING_CHANGE, RISK_VIEW, REBALANCE, OTHER). Written as new values: the model as it stood stays readable at an earlier Knowledge date."""
  cloReshapeModel(fundId: ID!, changes: JSON!, effectiveDate: Date!, reason: String!, reasonCode: String): JSON!
  """Labels a CLO's model portfolio as known now (a baseline), so the Model tab can later compare against the targets as they stand today."""
  cloSaveModelBaseline(fundId: ID!, label: String!, asOfDate: Date!): JSON!
  """Keeps a CLO hypo: a new one when hypoId is omitted (named Hypo N unless a name is given), else the name and trades of the one given. Nothing is booked. Returns the kept hypo."""
  cloSaveHypo(fundId: ID!, hypoId: ID, name: String, trades: JSON): JSON!
  """Deletes a CLO hypo. Returns whether one was deleted."""
  cloDeleteHypo(hypoId: ID!): Boolean!
  """Set a CLO's own value for a record's attribute (an issuer's industry) from a date, with a reason. The compliance engine reads it in place of the global value for that CLO only. Returns cloOverrides."""
  cloSetOverride(fundId: ID!, entityId: ID!, attributeCode: String!, value: String!, reason: String!, validFrom: Date!, asOfDate: Date, knowledgeDate: DateTime): JSON!
  """End a CLO's override from a date: the global value reads again from then. Returns cloOverrides."""
  cloClearOverride(fundId: ID!, entityId: ID!, attributeCode: String!, from: Date!, asOfDate: Date, knowledgeDate: DateTime): JSON!
  """Take a submitted review back so it can be changed. The decisions stay as they are."""
  withdrawRecReview(fundId: ID!, periodEnd: Date!, asOfDate: Date): JSON!
  """Mark a fund close certified on its records. The reconciliation is read again first: refused unless the review is submitted and nothing has reopened, and, where the fund asks for a second person, unless someone other than the submitter certifies."""
  certifyRecClose(fundId: ID!, periodEnd: Date!, asOfDate: Date): JSON!
  """Start the review of a stored administrator pack on a fund: the run is pinned to that fund. Starts nothing more when the file already has an open run, and leaves it to a report trigger where one starts the workflow, unless startNow."""
  submitNavPack(fundId: ID!, fileId: ID!, periodEnd: Date, fileName: String, startNow: Boolean): JSON!
  """Write the model valuation as Valuation Model values on the security and its positions, dated As Of. The server runs the valuation again from the inputs."""
  saveSecurityValuationMark(securityId: ID!, assetClass: String, asOfDate: Date, knowledgeDate: DateTime, assumptions: JSON): JSON!
  """Enters by hand a value a NAV close's input is missing (inputKey marks: POSITION_MARK or POSITION_AGENT_MARK on a position; terms: a fund fee or waterfall term on the fund). Written as a Manual Entry value dated at periodEnd, with the reason, who and when. The close uses the file's own value once one arrives. data: valueId."""
  fillRecInput(fundId: ID!, periodEnd: Date!, inputKey: String!, entityId: ID!, attributeCode: String!, value: String!, reason: String!): JSON!
  """Withdraws a value entered by hand on a NAV close: it is no longer known from now, and the gap shows again. Earlier Known dates still see it."""
  withdrawRecFill(valueId: ID!): JSON!
  "Pair a bank transaction with the positional cash flows it settled, in the fund's cash reconciliation for the period. A pair the rules proposed keeps its rule."
  approveCashMatch(fundId: ID!, periodEnd: Date!, bankTxnId: ID!, flowIds: [ID!]!, bankTxnIds: [ID!], asOfDate: Date): JSON!
  "Undo an approved cash pair from the As Of date."
  unmatchCash(fundId: ID!, periodEnd: Date!, matchId: ID!, asOfDate: Date): JSON!
  "Post a reconciling entry to the position book or the bank side of a fund's cash reconciliation."
  postCashAdjustment(fundId: ID!, periodEnd: Date!, amount: Float!, side: String!, reason: String!, asOfDate: Date): JSON!
  "Save a fund's cash match rules: every rule in the order it runs, with whether it is on."
  saveCashRules(fundId: ID!, periodEnd: Date!, rules: JSON!, asOfDate: Date): JSON!
  "Propose a new client cash match rule, or a change to one of the fund's rules. Backtested here and kept as Proposed (or as the rule's pending change) until a controller who did not propose it approves."
  proposeCashRule(fundId: ID!, ruleId: ID, rule: JSON!, backtestFundIds: [ID!], periods: Int, reason: String, asOfDate: Date): JSON!
  "Decide a cash match rule: APPROVE (to Shadow, or a pending change), REJECT, TURN_ON (from Shadow or Off), TURN_OFF or RETIRE. Approving needs accounting.approve and someone other than the proposer."
  decideCashRule(fundId: ID!, ruleId: ID!, action: String!, note: String, firstPeriod: Date, asOfDate: Date): JSON!
  "Create the cash rule finder agent and publish the Cash rule review workflow for the caller's client."
  setUpCashRuleFinder: JSON!
  """Creates every KYC agent the client lacks, and saves and publishes the five KYC workflows (Screening alert review, Investor KYC review, KYC refresh, AML alert review, Administrator KYC report) from their templates."""
  setUpScreeningReview: JSON!
  """Starts an AML alert review on the alerts named, as the signed-in person."""
  startAmlAlertReview(alertIds: [ID!]!): JSON!
  """Starts a Screening alert review on screening results or hits, as the signed-in person."""
  startScreeningReview(resultIds: [ID!], hitIds: [ID!]): JSON!
  "Start a Cash rule review on the funds named, or every fund with a bank account."
  askCashRuleFinder(fundIds: [ID!], periods: Int, focus: String): JSON!

  # Job schedules and runs
  saveJobSchedule(input: SaveJobScheduleInput!): JobScheduleResult!
  deleteJobSchedule(id: ID!): MutationResult!
  """Queues the schedule's job now. Returns the run already open for it when there is one."""
  runJobScheduleNow(id: ID!): JobRunResult!
  """Puts a failed or cancelled run back in the queue."""
  retryJobRun(id: ID!): JobRunResult!
  """Cancels a queued run. A running job is not interrupted."""
  cancelJobRun(id: ID!): JobRunResult!

  # Workflows: definitions, runs, and reviews
  """Saves a new version of a workflow. It is not published."""
  saveWorkflow(input: SaveWorkflowInput!): WorkflowResult!
  """Makes a version the one new runs use. Refused while the graph has problems."""
  publishWorkflow(id: ID!, version: Int!): WorkflowResult!
  archiveWorkflow(id: ID!): MutationResult!
  """Starts a run on the published version, or on a version to try a draft."""
  startWorkflowRun(workflowId: ID!, input: JSON, version: Int): WorkflowRunResult!
  cancelWorkflowRun(id: ID!): WorkflowRunResult!
  """Puts a failed run back in the queue. It continues from the step that failed."""
  retryWorkflowRun(id: ID!): WorkflowRunResult!
  """Approves or rejects the changes a run proposed, and lets the run continue."""
  decideWorkflowReview(input: DecideWorkflowReviewInput!): WorkflowReviewResult!
  """Saves choices on an open review without deciding it. items is { <change id>: { decision: APPROVE | REJECT, answers, args, note } | null }; null clears a choice."""
  chooseWorkflowReviewItems(reviewId: ID!, items: JSON!): WorkflowReviewResult!
  """Hands an open review to other people or roles. Empty lists open it to anyone who can review."""
  reassignWorkflowReview(input: ReassignWorkflowReviewInput!): WorkflowReviewResult!
  """Creates (no id) or changes a trigger. It starts runs as the caller."""
  saveWorkflowTrigger(input: SaveWorkflowTriggerInput!): WorkflowTriggerResult!
  deleteWorkflowTrigger(id: ID!): MutationResult!
  """Turns email on or off, and sets the Slack address. Leave slackWebhookUrl out to keep the saved one; an empty string removes it."""
  saveNotificationSettings(emailEnabled: Boolean!, slackWebhookUrl: String): NotificationSettingsResult!
  """Answers a form, or declines it. The run goes on down the submitted or declined path."""
  submitWorkflowForm(id: ID!, outcome: String!, answers: JSON, note: String): WorkflowFormResult!
  completeWorkflowStage(id: ID!, outcome: String!, result: JSON): WorkflowStageResult!
  """Answers a form by its private link. Needs no account; a form that requires sign-in needs the session from verifyWorkflowPortalCode. The link stops working once used."""
  submitWorkflowPortalForm(token: String!, outcome: String!, answers: JSON, note: String, session: String): MutationResult!
  """Asks for a sign-in code for a form that requires one. The worker emails it to the form's address. At most one a minute."""
  requestWorkflowPortalCode(token: String!): WorkflowPortalCodeResult!
  """Checks a sign-in code. A right one returns a session for the form, good for two hours."""
  verifyWorkflowPortalCode(token: String!, code: String!): WorkflowPortalSignInResult!

  # Feeds: files that arrive on their own
  saveFeedConnection(input: SaveFeedConnectionInput!): FeedConnectionResult!
  deleteFeedConnection(id: ID!): MutationResult!
  """Queues a check that the connection can be reached. The result shows on the connection."""
  checkFeedConnection(id: ID!): JobRunResult!
  saveFeed(input: SaveFeedInput!): FeedResult!
  """Deletes the feed, its poll schedule and its file history."""
  deleteFeed(id: ID!): MutationResult!
  """Queues a poll of the feed now."""
  pollFeedNow(id: ID!): JobRunResult!
  """Gives an EMAIL connection a new address. Mail to the old one is refused from then on."""
  rotateFeedConnectionAddress(id: ID!): FeedConnectionResult!
  """Screens a quarantined email again without the sender and authentication checks. File type and malware checks still apply."""
  releaseInboundMessage(id: ID!): MutationResult!
  """Sets a quarantined email aside for good."""
  discardInboundMessage(id: ID!): MutationResult!
  # Document content
  saveDocumentType(input: SaveDocumentTypeInput!): DocumentTypeResult!
  saveDocumentTemplate(input: SaveDocumentTemplateInput!): DocumentTemplateResult!
  generateDocumentTemplate(typeId: ID!, documentIds: [ID!]!, baseTemplateId: ID): DocumentTemplateResult!
  publishDocumentTemplate(id: ID!): PublishDocumentTemplateResult!
  deleteDocumentTemplate(id: ID!): MutationResult!
  updateDocument(input: UpdateDocumentInput!): DocumentResult!
  deleteDocument(id: ID!): MutationResult!
  reprocessDocument(id: ID!): DocumentResult!
  retagDocument(id: ID!): DocumentResult!
  assignDocumentSection(sectionId: ID!, templateSectionCode: String): DocumentResult!
  refineDocumentChunk(chunkId: ID!, summary: String, topics: [String!]): MutationResult!
  # Document analysis
  """Saves a framework draft, or starts a new draft for the caller's client (or a shared one, tenant admins only) when no id is given."""
  saveDocumentFramework(input: SaveDocumentFrameworkInput!): DocumentFrameworkResult!
  """Publishes a framework draft that has no problems. The version it replaces is retired and kept."""
  publishDocumentFramework(id: ID!): DocumentFrameworkResult!
  deleteDocumentFramework(id: ID!): MutationResult!
  saveDocumentPlaybook(input: SaveDocumentPlaybookInput!): DocumentPlaybookResult!
  publishDocumentPlaybook(id: ID!): DocumentPlaybookResult!
  deleteDocumentPlaybook(id: ID!): MutationResult!
  saveDocumentFamily(input: SaveDocumentFamilyInput!): DocumentFamilyResult!
  deleteDocumentFamily(id: ID!): MutationResult!
  """Puts a document in a family, or changes its role, place or effective date there."""
  setDocumentFamilyMember(input: SetDocumentFamilyMemberInput!): DocumentFamilyResult!
  removeDocumentFamilyMember(documentId: ID!): MutationResult!
  """Queues a reading of the document into its framework's fields. Each reading is kept; the newest is current."""
  analyzeDocument(documentId: ID!): AnalyzeDocumentResult!
  """A person's answer for one field. The model's answer is kept, superseded, and the person's is kept over later readings."""
  correctDocumentField(fieldId: ID!, status: String!, value: JSON, note: String): MutationResult!
  """Queues a model draft of language that lifts one criterion of a document to a tier. The draft is read back and scored before it is shown as reaching the tier."""
  draftClauseLanguage(documentId: ID!, criterion: String!, targetTier: String!, asOfDate: Date, knowledgeDate: DateTime): DraftClauseResult!
  """Adds or changes a clause in the clause library: the caller's client's own, or a shared one (tenant admins only)."""
  saveClauseLibraryEntry(input: SaveClauseLibraryEntryInput!): ClauseLibraryResult!
  """Retires a clause from the library. It stays readable at earlier Known dates."""
  retireClauseLibraryEntry(id: ID!): MutationResult!

  saveAssistantSettings(input: SaveAssistantSettingsInput!): SaveAssistantSettingsResult!
  """Who the caller's brief is written for and how far back it looks. Null returns either to the default."""
  saveBriefPersona(persona: String, windowDays: Int): SaveAssistantSettingsResult!
  """Replaces the caller's focus choices. An empty list returns every area to the persona's default."""
  saveBriefFocus(areas: [BriefFocusInput!]!): SaveBriefFocusResult!
  saveAssistantFollow(input: SaveAssistantFollowInput!): SaveAssistantFollowResult!
  deleteAssistantFollow(id: ID!): MutationResult!
  """Says whether one of the caller's follows also covers the records under it. Only a followed record can."""
  setAssistantFollowChildren(id: ID!, includeChildren: Boolean!): SaveAssistantFollowResult!
  """Names a person or a role as responsible for a record or a domain. Needs responsibility.manage."""
  saveResponsibility(input: SaveResponsibilityInput!): SaveResponsibilityResult!
  deleteResponsibility(id: ID!): MutationResult!
  """Sets whether a book (or one position in it) is accounted for on a basis, and from which day. Needs accounting.manage."""
  setAccountingCoverage(bookId: ID!, basis: String!, mode: String!, startsOn: Date!, positionId: ID, note: String): AccountingResult!
  """Turns the accounting engine on or off for the caller's client, with a reason. Off stops the client's watch and daily runs and refuses runs, postings, locks and closes; on queues a run of every book. cashWaitsForBankFrom: from that day a cash flow's cash waits in Cash awaiting bank until a cash rec pair is approved; leave it out to post cash on the cash flow. Needs accounting.manage."""
  setAccountingEngine(on: Boolean!, note: String!, cashWaitsForBankFrom: Date): AccountingResult!
  """Queues a run of a book's ledger, every basis it keeps or one. Needs accounting.manage."""
  runAccounting(bookId: ID!, basis: String): AccountingResult!
  """Locks a book's basis through a day: its computed journals are posted and never change. Needs accounting.manage."""
  lockAccountingDay(bookId: ID!, basis: String!, through: Date!, note: String): AccountingResult!
  """One step of a book's month-end close on a basis. action is SUBMIT (for review), RETURN (send back to the preparer, with a note), CLOSE (lock the month's days if they are not locked, and certify the book for the month end) or REOPEN (withdraw the certification, with a note). Months close in order. With maker-checker on, a month is submitted first and the person who submitted it cannot close it. Needs accounting.manage."""
  closeAccountingPeriod(bookId: ID!, basis: String!, periodEnd: Date!, action: String!, note: String): AccountingResult!
  """Sets the facility an agent notice is for (null clears it). A person's match is remembered for later notices with the same names. Needs accounting.manage."""
  confirmAgentNoticeFacility(id: ID!, securityId: ID): AccountingResult!
  """Corrects what was read from an agent notice: corrections { kind, fields { name: value } }, a null value clears a correction. Needs accounting.manage."""
  correctAgentNotice(id: ID!, corrections: JSON!, note: String): AccountingResult!
  """Files an agent notice (nothing to book), rejects it with a reason, or reopens it (RECEIVED). Needs accounting.manage."""
  decideAgentNotice(id: ID!, status: String!, note: String): AccountingResult!
  """Makes the draft an agent notice proposes in its workflow (paydown, contract roll or restructuring), refused while a check stops it. The draft is approved and booked on Workflows. Needs accounting.manage."""
  draftFromAgentNotice(id: ID!, asOfDate: Date, knowledgeDate: DateTime): AccountingResult!
  """Books a manual journal on a book: lines of { account, amount } with debits positive and credits negative that add to zero, on accounts that take postings. With maker-checker on it waits for a second person; otherwise the next run posts it. Needs accounting.manage."""
  postManualJournal(bookId: ID!, date: Date!, description: String!, lines: JSON!, positionId: ID, options: JSON): AccountingResult!
  """Books many manual journals on a book from one file, all or none. journals: [{ ref, date, description, lines, options }]. file: { name }. A refusal names the journal (Journal N (ref): ...). Needs accounting.manage."""
  postManualJournals(bookId: ID!, journals: JSON!, file: JSON): AccountingResult!
  """Reverses a booked manual journal on a day (its lines turned round), with a reason. A journal is reversed once. Needs accounting.manage."""
  reverseManualJournal(bookId: ID!, key: String!, date: Date!, reason: String!): AccountingResult!
  """Saves a journal the person has not booked yet (id to change one already saved). Needs accounting.manage."""
  saveJournalDraft(id: ID, bookId: ID!, date: Date, description: String, lines: JSON!, options: JSON): AccountingResult!
  discardJournalDraft(id: ID!): AccountingResult!
  """Saves a journal template for a client, for one book (bookId) or every book; a template of the same name is replaced. Needs accounting.manage."""
  saveJournalTemplate(clientId: ID!, bookId: ID, name: String!, description: String, lines: JSON!, options: JSON): AccountingResult!
  retireJournalTemplate(id: ID!): AccountingResult!
  """Records a supporting document uploaded to the accounting-support bucket (path <client>/<book>/...) against a journal (key) or a draft (draftId). Needs accounting.manage."""
  addJournalDocument(bookId: ID!, key: String, draftId: ID, storagePath: String!, fileName: String!, contentType: String, sizeBytes: Float): AccountingResult!
  """With maker-checker on, a manual journal whose debits are at or under amount books without a second person; null sends every journal for approval. Needs accounting.approve."""
  setJournalApprovalOver(clientId: ID!, amount: Float): AccountingResult!
  """Sets up a recurring journal on a book: kind FIXED (amount each period) or AMORTIZE (amount spread over the periods from startsOn to endsOn), frequency MONTHLY or QUARTERLY, booked at each period end. options: { basis, cap, currency, note }. With maker-checker on it waits for approval. Needs accounting.manage."""
  setJournalSchedule(bookId: ID!, name: String!, kind: String!, debitAccount: String!, creditAccount: String!, amount: Float!, frequency: String!, startsOn: Date!, endsOn: Date, options: JSON): AccountingResult!
  decideJournalSchedule(id: ID!, approve: Boolean!, note: String): AccountingResult!
  """Ends a recurring journal after a day: periods after it are not booked. Needs accounting.manage."""
  endJournalSchedule(id: ID!, endsOn: Date!, reason: String!): AccountingResult!
  """Books every recurring period that has ended and is not booked yet, on one book or every book the caller manages. The daily run does the same."""
  bookDueSchedules(bookId: ID, through: Date): AccountingResult!
  """Approves, rejects or withdraws a fund posting (capital event, investor close, fee or carry accrual, pickup, administrator file) that maker-checker kept for a second person. action: APPROVE, REJECT or WITHDRAW. Approving books it as entered. Needs accounting.approve to approve."""
  decidePendingPosting(id: ID!, action: String!, note: String): AccountingResult!
  """Approves (approve true) or rejects (approve false, with a note) a manual journal waiting for approval. The person who entered it cannot approve it. Needs accounting.manage."""
  decideManualJournal(bookId: ID!, key: String!, approve: Boolean!, note: String): AccountingResult!
  """Voids a manual journal, with a reason. A booked journal leaves the books at the next run; on a locked day its reversal is booked in the first open day. Needs accounting.manage."""
  voidManualJournal(bookId: ID!, key: String!, reason: String!): AccountingResult!
  """Sets who keeps each part of a book's fund accounting from a day. parts: { CASH, CAPITAL, FEES, ALLOCATION, CARRY: OURS | ADMINISTRATOR | OFF }. Investments are always kept here. Needs accounting.manage."""
  setFundBook(bookId: ID!, parts: JSON!, startsOn: Date!, note: String): AccountingResult!
  """Maps an administrator's account to one of our accounts, for every book of the client (everyBook, the default) or this book only. Needs accounting.manage."""
  mapAdminAccount(bookId: ID!, adminAccount: String!, account: String!, everyBook: Boolean): AccountingResult!
  setExternalLedger(bookId: ID!, code: String!, name: String!, grain: String): AccountingResult!
  loadExternalAccounts(bookId: ID!, ledgerId: ID!, accounts: JSON!): AccountingResult!
  setGlEntity(bookId: ID!, ledgerId: ID!, entity: String!): AccountingResult!
  setGlMapping(bookId: ID!, ledgerId: ID!, account: String!, theirAccount: String!, validFrom: Date, everyBook: Boolean): AccountingResult!
  buildGlBatch(bookId: ID!, basis: String!, ledgerId: ID!, through: Date!): AccountingResult!
  markGlBatch(batchId: ID!, status: String!, note: String): AccountingResult!
  """Loads an administrator's journals onto a book. file: { name, hash }. entries: [{ ref, date, description, lines: [{ account, amount }] }], the administrator's account names, debit positive. data says whether it loaded, and lists unmapped accounts and problems: while there are any, nothing is written. checkOnly reads the file and writes nothing. Needs accounting.manage."""
  loadAdminEntries(bookId: ID!, file: JSON!, entries: JSON!, checkOnly: Boolean): AccountingResult!
  """Records or changes one entity's holding in another: share is the fraction held (0 to 1), method is FAIR_VALUE, EQUITY_PICKUP, PASS_THROUGH or COST (ENDED closes it). Refused when it would make a loop. Needs accounting.manage on the holder."""
  setEntityHolding(bookId: ID!, investeeId: ID!, method: String!, share: Float!, startsOn: Date!, note: String): AccountingResult!
  """Records or changes the plan to sell part of one owner's interest in a book on, for the cap table: fraction is the part of the interest still to sell (0 ends the plan), dueOn the day it is due, toName who it is meant for, and bridge marks an interest held only until it is sold. It books nothing; the sale is a TRANSFER capital event. Needs accounting.manage."""
  setSellDownPlan(bookId: ID!, interestCode: String!, fraction: Float!, dueOn: Date, toName: String, bridge: Boolean, note: String): AccountingResult!
  """Books the period's pickup from an entity the book holds, worked out on the server from the investee's locked figures by the holding's method. capital is what the holder itself put in less took out in the period; left out, its share of the investee's capital movement is used. Needs accounting.manage on the holder."""
  postEntityPickup(bookId: ID!, investeeId: ID!, basis: String!, from: Date!, to: Date!, capital: Float): AccountingResult!
  """Books every pickup that is ready across the family of entities joined to a book by holdings, for the period: each holding whose investee is locked through the end day and whose holder has not booked the period's pickup, worked out on the server as postEntityPickup does. data.booked lists the pickups booked and data.refused the ones refused with the reason (for example a holder the caller cannot manage); one refusal does not stop the rest. Needs accounting.manage on each holder."""
  postReadyPickups(bookId: ID!, basis: String!, from: Date!, to: Date!): AccountingResult!
  """Records or changes a class of a fund's owners. input: { code, name, measure (CAPITAL or UNITS), feeRate (a yearly fraction, or null for a class that pays no management fee), feeBase (COMMITMENT or CAPITAL), carry (PAYS, NONE, RECEIVES), investments (ids for a tracking class, or null), status }. Needs accounting.manage."""
  setFundClass(bookId: ID!, input: JSON!): AccountingResult!
  """Records or changes one owner's interest in a class of a fund. input: { code, ownerName, ownerId, ownerKind (INVESTOR, FEEDER, GENERAL_PARTNER, AFFILIATE, OTHER), classCode, feeOverride with feeRate (a side letter rate; null for no fee), excused (investment ids), admittedOn, note, status }. Needs accounting.manage."""
  setFundInterest(bookId: ID!, input: JSON!): AccountingResult!
  """Records a capital event on a fund: kind COMMITMENT (lines are signed changes), CALL, RECEIPT, DISTRIBUTION, PAYMENT (lines [{ interest, amount }]) or TRANSFER (detail from, to, fraction). A CALL or DISTRIBUTION given as one amount with no lines is shared among the owners by commitment on the server (detail.classCodes keeps it to some classes). It is checked against the owners' records: a call inside commitment cannot pass the unfunded commitment unless detail.outsideCommitment, a receipt cannot pass what is owed, a payment what is payable. Where capital is kept here it books the ledger event. For an owner in a class measured by units, detail.unitPrice is the price a unit on the dealing day: a CALL issues amount / unitPrice units (required), a DISTRIBUTION redeems them (leave it out for a distribution that redeems none); the units are worked out on the server and a redemption cannot pass the units held. key replaces an event. Needs accounting.manage."""
  postCapitalEvent(bookId: ID!, kind: String!, date: Date!, amount: Float, lines: JSON, detail: JSON, key: String): AccountingResult!
  """Books an investor close after the first, worked out on the server from the owners' records: admissions [{ interest, amount }] are the commitments admitted or added. Every owner's called capital is reset to its new share of commitments (later owners are called, earlier ones get a recallable return of capital), equalisation interest at rate (a yearly fraction) on what each later owner would have paid at each earlier call goes to the earlier owners or, with interestTo FUND, to the fund, and with feeCatchUp the management fee from the first close is called on top of commitment. Booked as capital events, all or none. Needs accounting.manage."""
  postInvestorClose(bookId: ID!, date: Date!, admissions: JSON!, rate: Float, interestTo: String, feeCatchUp: Boolean): AccountingResult!
  """Records or changes a fund's waterfall terms. input: { carryRate, preferredRate, compounding (SIMPLE or COMPOUND), catchUpShare (1 full, 0 none), note }, rates as fractions. Needs accounting.manage."""
  setCarryTerms(bookId: ID!, input: JSON!): AccountingResult!
  """Books the period's accrual on a fund, worked out on the server: kind MANAGEMENT_FEE (each owner's own rate on its base for the period) or CARRY (the change in what a liquidation at net assets would give the carry receiver on the fund's waterfall terms). Books an expense and a payable, only where that part of the fund's books is kept here. Booking a period again replaces it. Needs accounting.manage."""
  postFundAccrual(bookId: ID!, kind: String!, basis: String!, from: Date!, to: Date!): AccountingResult!
  """Keeps the result of the days from the last kept allocation to the end day as shared among the fund's owners, worked out on the server: the management fee in the ledger to the owners who bear one, carried interest to the owners whose class pays it, every other account's result by capital weighted for days. The book must be locked through the end day, and every cent of the ledger's result must reach an owner. Books nothing. Needs accounting.manage."""
  keepOwnerAllocation(bookId: ID!, basis: String!, from: Date!, to: Date!): AccountingResult!
  """Takes back the newest kept allocation of a fund on a basis, with a reason; the record is kept as cancelled. Needs accounting.manage."""
  cancelOwnerAllocation(bookId: ID!, basis: String!, periodEnd: Date!, reason: String!): AccountingResult!
  """Cancels a capital event with a reason; every version is kept. Needs accounting.manage."""
  cancelCapitalEvent(bookId: ID!, key: String!, reason: String!): AccountingResult!
  """Sets an accounting policy on a basis from a day, for the client, one book or one position: LOT_RELIEF, PAYDOWN_RELIEF (FIFO, LIFO, HIGHEST_COST, LOWEST_COST, AVERAGE, PRO_RATA, SPECIFIC, LOWEST_TAX), AMORTIZATION_METHOD (EFFECTIVE_INTEREST, STRAIGHT_LINE, NONE), AMORTIZATION_RECAST (PROSPECTIVE, RETROSPECTIVE), TRADE_RECOGNITION (TRADE_DATE, SETTLE_DATE) or VALUATION (FAIR_VALUE, LOWER_OF_COST, NONE: what a mark does on the basis). Applies at each book's next run. Needs accounting.manage."""
  setAccountingPolicy(basis: String!, key: String!, value: String!, bookId: ID, positionId: ID, validFrom: Date, securityId: ID): AccountingResult!
  """Books a workflow (kind NEW_LOAN, GLOBAL_PAYDOWN, CONTRACT_ROLL, CROSS_TRANSFER or RESTRUCTURING): works it out again from what is on file, writes its cash flows, positions, tranches, issuers and contracts as one batch, and asks every book it touches to run. Needs accounting.manage on every book. data: the batch and the plan."""
  bookAccountingWorkflow(kind: String!, input: JSON!): AccountingResult!
  """Makes an onboarding (flow SECURITY, DEAL, FUND or INVESTOR), or saves one reopened (runId): checks it again, then writes its new records, their values (MANUAL source), the changed values of records it made earlier, their links and the fund's books. With gaps (required fields, related records or links not given) it writes only with allowGaps, and the run stays open to finish later. If any step fails, the records it made are removed. data: the plan, the records created and the run."""
  createOnboarding(flow: String!, input: JSON!, runId: ID, allowGaps: Boolean, asOfDate: Date, knowledgeDate: DateTime): AccountingResult!
  """Keeps a New records flow as a draft, nothing created (new, or runId to save the draft again). Anyone in the client can open it from Unfinished. data: the run."""
  saveOnboardingDraft(flow: String!, input: JSON!, runId: ID): AccountingResult!
  """Lets a draft onboarding go. A run that made records cannot be discarded. data: the run."""
  discardOnboardingDraft(runId: ID!): AccountingResult!
  """Keeps a workflow as a draft with what was filled in (new, or batchId to save one of the caller's drafts again). Only its maker sees a draft. data: the batch."""
  saveAccountingWorkflowDraft(kind: String!, input: JSON!, batchId: ID): AccountingResult!
  """Sends a workflow for approval by a second person: saved as a draft (refused while a check stops it), then asked of approverId, or of anyone who can approve when blank. data: the batch."""
  requestAccountingWorkflowApproval(kind: String!, input: JSON!, batchId: ID, approverId: ID, note: String): AccountingResult!
  """Approves a booking awaiting approval: works it out again from its inputs and what is on file, and books it under the approver. The maker cannot approve their own. data: the batch and the plan."""
  approveAccountingWorkflow(batchId: ID!): AccountingResult!
  """Sends a booking awaiting approval back to a draft: its approver gives a reason; its maker can take it back with none."""
  sendBackAccountingWorkflow(batchId: ID!, note: String): AccountingResult!
  """Lets one of the caller's drafts go."""
  discardAccountingWorkflowDraft(batchId: ID!): AccountingResult!
  """Reopens a rolled back workflow booking as a new draft of the caller's, with its inputs. data: the new draft."""
  reopenAccountingWorkflow(batchId: ID!): AccountingResult!
  """Turns maker-checker on or off for a client's workflow bookings. Needs accounting.manage in the client."""
  setAccountingWorkflowApproval(clientId: ID!, required: Boolean!): AccountingResult!
  """Rolls a booked workflow back, with the reason: its cash flows are marked Rolled back, its contracts cancelled and what it changed put back, as current knowledge. Needs accounting.manage on every book it touched."""
  rollBackAccountingWorkflow(batchId: ID!, reason: String!): AccountingResult!
  """Rolls back one cash flow on a position, with the reason. One a workflow wrote is not rolled back alone: data.bookedBy names its booking to roll back instead."""
  rollBackAccountingTransaction(cashFlowId: ID!, reason: String!): AccountingResult!
  """Files a support request in one of the caller's clients, with the page and dates they were on."""
  createSupportRequest(input: CreateSupportRequestInput!): CreateSupportRequestResult!
  """Adds a message to a support request. A staff reply marks it answered; a client reply reopens it."""
  addSupportMessage(requestId: ID!, body: String!): SupportWriteResult!
  """Changes a support request's status, priority or linked pull request. Staff change anything; the filer or a support manager may mark it resolved or reopen it."""
  updateSupportRequest(id: ID!, status: String, priority: String, prUrl: String): MutationResult!
  """Records a file already uploaded to the support bucket under the request's folder."""
  addSupportAttachment(requestId: ID!, storagePath: String!, fileName: String!, contentType: String, sizeBytes: Float, messageId: ID): SupportWriteResult!
  """Marks a support request read by the caller."""
  markSupportRequestRead(id: ID!): MutationResult!
  """Creates or changes a named agent. A shared agent (no client) needs a tenant admin; a client's needs agent.manage."""
  saveAgent(input: SaveAgentInput!): SaveAgentResult!
  deleteAgent(id: ID!): MutationResult!
  """Lets an agent's changes skip review in one client when it has earned them. Approvals are made in the caller's name."""
  grantAgentAutonomy(input: GrantAgentAutonomyInput!): AgentAutonomyResult!
  """Ends an agent's autonomy in one client. Any reviewer can."""
  revokeAgentAutonomy(clientId: ID!, agentCode: String!, reason: String): AgentAutonomyResult!
  """Creates the data quality reviewer agent if the open client has none, and saves and publishes the reviewer workflow."""
  setUpDqReviewer: DqReviewerResult!
  """Starts a data quality review of the records given. When an open review already covers them it is returned as existing and nothing starts, unless force is true."""
  askDqReviewer(filters: JSON!, groups: [String!], focus: String, force: Boolean): DqAskResult!
  """Starts a full pass: every group in scope with records the reviewer has not seen with their current value (all records when fresh), most valuable first, in runs of at most maxGroups, all done in the background. Groups an open run already holds are left out. Each run is given only its groups' new and changed records."""
  startDqFullReview(domainCode: String, entityId: ID, focus: String, fresh: Boolean): DqFullReviewResult!
  """Turns reviewing new data quality failures automatically on or off. Runs start as the caller."""
  setDqAutoReview(on: Boolean!): DqReviewerResult!
  """A tenant admin accepts (and so makes) or declines a suggestion for a shared data quality rule. scope SHARED (default) changes it for every client; CLIENT only for the client that suggested it."""
  decideDqRuleSuggestion(id: ID!, outcome: String!, note: String, scope: String): DqRuleSuggestionResult!
  """Queues a data profile of the open client as of a date and as known at an instant (the dates on screen). One at a time: a second request while one runs returns it."""
  requestDataProfile(asOfDate: Date, knowledgeDate: String): DataProfileRequestResult!
  """Marks a data pattern NORMAL for this data (with the reason; it comes back if it grows) or OPEN again. Needs data quality management in the client."""
  setDataPatternStatus(key: String!, status: String!, reason: String): DataPatternResult!
  deliverAssistantBrief: MutationResult!
  """Saves the caller's home page choices. Null for a list returns it to the default."""
  saveHomeLayout(input: SaveHomeLayoutInput!): SaveHomeLayoutResult!
  """Saves the caller's home widgets. Null returns them to the role profile template, else the default."""
  saveHomeWidgets(widgets: [HomeWidgetInput!]): SaveHomeLayoutResult!
  """Sets the home widgets a role profile opens with (role.manage). Null removes the template."""
  saveHomeWidgetTemplate(roleId: ID!, widgets: [HomeWidgetInput!]): SaveHomeWidgetTemplateResult!
  """Creates (no id) or changes a home widget design. allowedSources records the caller's say-so for what it reads from outside Tapestrai; null keeps the say-so on the design."""
  saveHomeWidgetDesign(input: SaveHomeWidgetDesignInput!): SaveHomeWidgetDesignResult!
  """Deletes one of the caller's widget designs, or a client widget template (role.manage)."""
  deleteHomeWidgetDesign(id: ID!): MutationResult!
}

# Root Subscription Type

type Subscription {
  # Entity Updates
  entityUpdated(entityId: ID): Entity!
  
  # DQ Events
  dqExceptionCreated: DQException!
  dqExceptionUpdated(exceptionId: ID): DQException!
}

# Additional Types for Attribute Mutations

input UpdateAttributeInput {
  entityId: ID!
  attributeCode: String!
  value: String!
  validFrom: Date!
  sourceId: ID!
  isOverride: Boolean
  overrideReason: String
}

input SplitValidTimeInput {
  eavId: ID!
  splitDate: Date!
  newValue: String!
  sourceId: ID!
  overrideReason: String
}

input ManualOverrideInput {
  entityId: ID!
  attributeCode: String!
  value: String!
  validFrom: Date!
  overrideReason: String!
}

input ClearManualOverrideInput {
  entityId: ID!
  attributeCode: String!
  asOf: Date
}

type ClearManualOverrideResult {
  success: Boolean!
  errors: [MutationError!]!
}

type UpdateAttributeResult {
  success: Boolean!
  goldenValueId: ID
  errors: [MutationError!]!
}

type SplitValidTimeResult {
  success: Boolean!
  newEavId: ID
  errors: [MutationError!]!
}

type ManualOverrideResult {
  success: Boolean!
  goldenValueId: ID
  errors: [MutationError!]!
}

input AddCompetingSourceInput {
  entityId: ID!
  attributeCode: String!
  sourceId: ID!
  value: String!
  validFrom: Date
}

type AddCompetingSourceResult {
  success: Boolean!
  attributeValueId: ID
  errors: [MutationError!]!
}

input DeleteCompetingSourceInput {
  entityId: ID!
  attributeCode: String!
  sourceId: ID!
  asOfDate: Date
}

input DeleteAttributeVersionInput {
  entityId: ID!
  versionId: ID!
}

type DeleteCompetingSourceResult {
  success: Boolean!
  errors: [MutationError!]!
}

# Metadata Types
input UpdateAttributeDefinitionInput {
  id: ID!
  attributeName: String
  dataType: String
  description: String
  unitOfMeasure: String
  isMultiValued: Boolean
  displayFormat: String
  listValues: [String!]
  validationRules: JSON
  defaultValue: String
  displaySection: String
  displayGroup: Int
  displaySpanColumns: Int
  displaySpanRows: Int
  isEditable: Boolean
  isVisible: Boolean
  aggregationType: String
  weightAttributeCode: String
  numericPrecision: Int
  referenceListCode: String
}

type UpdateAttributeDefinitionResult {
  success: Boolean!
  attribute: AttributeDefinition
  errors: [MutationError!]!
}

type AttributeSection {
  id: ID!
  domainCode: String!
  sectionName: String!
  displayOrder: Int!
  columnCount: Int!
}

type AttributeSectionResult {
  success: Boolean!
  section: AttributeSection
  sections: [AttributeSection!]
  errors: [MutationError!]!
}

type Template {
  id: ID!
  templateCode: String!
  domainCode: String!
  templateName: String!
  description: String
  isActive: Boolean!
  applicabilityRules: JSON
  clientId: ID
  clientName: String
  attributes: [TemplateAttribute!]!
  sections: [TemplateSection!]
  aliases: [AttributeAlias!]
}

type TemplateAttribute {
  attributeId: ID!
  attribute: AttributeDefinition!
  isRequired: Boolean!
  precedenceRank: Int!
  displayOrder: Int!
  displayLabel: String
  sectionCode: String
  sectionName: String
  defaultPrecedenceChain: [String!]!
  chainVersion: Int!
}

type TemplateSection {
  id: ID!
  sectionCode: String!
  sectionName: String!
  displayOrder: Int!
  description: String
}

type AttributeAlias {
  id: ID!
  aliasLabel: String!
  aliasCode: String!
  matchKind: String!
  confidence: Float!
  domainCode: String
  attributeCode: String!
  attributeName: String!
}

input StatementSourceInput {
  sourceName: String!
  sourceKind: String!
  text: String!
}

input PreviewStatementTemplateInput {
  domainCode: String!
  statementKind: String
  sources: [StatementSourceInput!]!
}

type StatementLineDraft {
  attributeCode: String!
  attributeName: String!
  dataType: String!
  displayOrder: Int!
  displayLabel: String!
  matchKind: String!
  confidence: Float!
  isNew: Boolean!
  required: Boolean!
  aliases: [String!]!
  sampleValue: String
  sources: [String!]!
}

type StatementSectionDraft {
  sectionCode: String!
  sectionName: String!
  displayOrder: Int!
  lines: [StatementLineDraft!]!
}

type StatementCatalogAttribute {
  attributeCode: String!
  attributeName: String!
  dataType: String!
}

type PreviewStatementTemplateResult {
  sections: [StatementSectionDraft!]!
  warnings: [String!]!
  catalog: [StatementCatalogAttribute!]!
}

input ApplyStatementLineInput {
  attributeCode: String!
  attributeName: String!
  dataType: String!
  displayOrder: Int!
  displayLabel: String!
  matchKind: String!
  isNew: Boolean!
  required: Boolean!
  aliases: [String!]
}

input ApplyStatementSectionInput {
  sectionCode: String!
  sectionName: String!
  displayOrder: Int!
  lines: [ApplyStatementLineInput!]!
}

input ApplyStatementSourceInput {
  sourceName: String!
  sourceKind: String!
  excerpt: String
}

input ApplyStatementTemplateInput {
  templateCode: String!
  templateName: String!
  domainCode: String!
  description: String
  statementKind: String!
  entityCode: String
  existingTemplateId: ID
  sections: [ApplyStatementSectionInput!]!
  sources: [ApplyStatementSourceInput!]
}

type ApplyStatementTemplateResult {
  template: Template
  aliasCount: Int!
  sectionCount: Int!
  errors: [MutationError!]!
}

# Entity Identifier Definition Type
type EntityIdentifierDefinition {
  id: ID!
  identifierCode: String!
  identifierName: String!
  domainCode: String!
  domainName: String!
  attributeCodes: [String!]!
  "Parents that are part of the identifier, by record type: the record this one is linked to in that type."
  parentDomainCodes: [String!]!
  isPrimary: Boolean!
  "A new record of this type is not created without every part of this identifier."
  isRequired: Boolean!
  description: String
  isActive: Boolean!
  createdAt: DateTime!
  updatedAt: DateTime!
}

# Entity Identifier Input Types
input CreateEntityIdentifierInput {
  identifierCode: String!
  identifierName: String!
  domainCode: String!
  attributeCodes: [String!]!
  isPrimary: Boolean
  description: String
  isActive: Boolean
}

input UpdateEntityIdentifierInput {
  identifierName: String
  attributeCodes: [String!]
  isPrimary: Boolean
  description: String
  isActive: Boolean
}

# Entity Identifier Mutation Result Types
type CreateEntityIdentifierResult {
  identifier: EntityIdentifierDefinition
  errors: [MutationError!]!
}

type UpdateEntityIdentifierResult {
  identifier: EntityIdentifierDefinition
  errors: [MutationError!]!
}

type DeleteEntityIdentifierResult {
  success: Boolean!
  errors: [MutationError!]!
}

# Data Source Types
type DataSource {
  id: ID!
  sourceCode: String!
  sourceName: String!
  sourceType: String!
  vendorName: String
  feedFormat: String
  feedFrequency: String
  connectionConfig: JSON
  precedenceRank: Int!
  isActive: Boolean!
  isProtected: Boolean!
  color: String
  metadata: JSON
  createdAt: DateTime!
  updatedAt: DateTime!
}

type DataSourceStats {
  totalSources: Int!
  sourceBreakdown: [SourceBreakdown!]!
}

type SourceBreakdown {
  sourceId: ID!
  recordCount: Int!
}

# Source Registry Input/Result Types
input CreateDataSourceInput {
  sourceCode: String!
  sourceName: String!
  sourceType: String!
  vendorName: String
  feedFormat: String
  feedFrequency: String
  precedenceRank: Int
  color: String
  metadata: JSON
}

input UpdateDataSourceInput {
  id: ID!
  sourceName: String
  sourceType: String
  vendorName: String
  feedFormat: String
  feedFrequency: String
  precedenceRank: Int
  color: String
  isActive: Boolean
  metadata: JSON
}

input SourceReorderInput {
  id: ID!
  precedenceRank: Int!
}

type CreateDataSourceResult {
  dataSource: DataSource
  errors: [MutationError!]!
}

type UpdateDataSourceResult {
  dataSource: DataSource
  errors: [MutationError!]!
}

type DeleteDataSourceResult {
  success: Boolean!
  errors: [MutationError!]!
}

type TestDataSourceConnectionResult {
  success: Boolean!
  message: String
  errors: [MutationError!]!
}

type ToggleDataSourceActiveResult {
  dataSource: DataSource
  errors: [MutationError!]!
}

type ReorderSourcesResult {
  sources: [DataSource!]!
  errors: [MutationError!]!
}

# Data Connection Types
type DataConnection {
  id: ID!
  connectionCode: String!
  connectionName: String!
  sourceType: String!
  vendorName: String
  endpointUrl: String
  endpointMethod: String
  endpointHeaders: JSON
  requestTimeout: Int
  authType: String
  authConfig: JSON
  connectionStatus: String
  lastTestedAt: DateTime
  lastTestResult: JSON
  precedenceRank: Int!
  isActive: Boolean!
  metadata: JSON
  createdAt: DateTime!
  updatedAt: DateTime!
  # Related loaders
  loaders: [DataLoader!]
}

type DataLoader {
  id: ID!
  loaderCode: String!
  loaderName: String!
  connectionId: ID!
  connection: DataConnection
  domainCode: String!
  attributeCodes: [String!]!
  loadFrequency: String
  cronExpression: String
  loadWindow: String
  batchSize: Int
  transformMapping: JSON
  fieldMapping: JSON
  loaderStatus: String
  lastRunAt: DateTime
  lastRunResult: JSON
  nextRunAt: DateTime
  isActive: Boolean!
  metadata: JSON
  createdAt: DateTime!
  updatedAt: DateTime!
}

# Precedence Rules Types
type PrecedenceRule {
  id: ID!
  ruleCode: String
  ruleName: String!
  domainCode: String!
  templateCode: String
  attributeCode: String!
  priorityTier: String!
  isActive: Boolean!
  conditions: [PrecedenceCondition!]!
  chain: [PrecedenceChainItem!]!
  createdAt: DateTime!
  updatedAt: DateTime!
  createdBy: String
  metadata: JSON
}

type PrecedenceCondition {
  id: ID!
  ruleId: ID!
  conditionGroup: Int!
  conditionOrder: Int!
  attributeCode: String!
  operator: String!
  value: String
  logicOperator: String!
  createdAt: DateTime!
}

type PrecedenceChainItem {
  id: ID!
  ruleId: ID!
  chainOrder: Int!
  sourceCode: String!
  conditionType: String!
  createdAt: DateTime!
}

input CreatePrecedenceRuleInput {
  ruleCode: String
  ruleName: String!
  domainCode: String!
  templateCode: String
  attributeCode: String!
  priorityTier: String
  isActive: Boolean
  conditions: [PrecedenceConditionInput!]
  chain: [PrecedenceChainInput!]
  metadata: JSON
}

input UpdatePrecedenceRuleInput {
  ruleCode: String
  ruleName: String
  domainCode: String
  templateCode: String
  attributeCode: String
  priorityTier: String
  isActive: Boolean
  conditions: [PrecedenceConditionInput!]
  chain: [PrecedenceChainInput!]
  metadata: JSON
}

input PrecedenceConditionInput {
  conditionGroup: Int
  conditionOrder: Int
  attributeCode: String!
  operator: String!
  value: String
  logicOperator: String
}

input PrecedenceChainInput {
  chainOrder: Int
  sourceCode: String!
  conditionType: String
}

type CreatePrecedenceRuleResult {
  precedenceRule: PrecedenceRule
  errors: [MutationError!]!
}

type UpdatePrecedenceRuleResult {
  precedenceRule: PrecedenceRule
  errors: [MutationError!]!
}

type DeletePrecedenceRuleResult {
  success: Boolean!
  errors: [MutationError!]!
}

type UpdateDefaultPrecedenceResult {
  success: Boolean!
  errors: [MutationError!]!
}

type ReorderPrecedenceChainResult {
  success: Boolean!
  errors: [MutationError!]!
}

# Golden Source Types
type GoldenSource {
  entityId: ID!
  attributeCode: String
  attributeName: String
  goldenValue: String
  goldenSourceCode: String
  goldenSourceName: String
  goldenSourceId: ID
  precedenceRank: Int
  isManualOverride: Boolean!
  resolutionRuleApplied: String
  resolutionVersion: Int
  resolvedAt: DateTime
  competingValues: JSON
  isStale: Boolean!
}

type TemplatePrecedenceChain {
  templateId: ID!
  attributeCode: String!
  chain: [String!]!
  chainVersion: Int!
}

type TemplateQualificationResult {
  templateId: ID
  templateCode: String
  matched: Boolean!
}

# The winner as golden_master.preference_decision decides it (golden_master.explain_golden_source).
type EvaluateGoldenSourceResult {
  winningSource: String!
  winningSourceId: ID
  # MANUAL_OVERRIDE, PINNED_SOURCE, CALCULATED, TEMPLATE_SEQUENCE, ATTRIBUTE_SEQUENCE or DATA_SOURCE_SEQUENCE.
  tier: String
  # The tier's place in that order, 1 to 6. 0 when nothing holds a value.
  tierUsed: Int!
  isDefault: Boolean!
  resolutionVersion: Int!
  appliedRuleCode: String
  appliedRuleName: String
  allCandidates: JSON
  # The source pinned for this record and attribute, whether or not it decided the winner.
  pin: SourcePin
  # The values a gating data quality rule held, in the order the waterfall reached them: source, value, ruleCode, message, pinned.
  held: JSON
}

# A source pinned for one record's attribute. It wins after an open manual value
# while it holds a value; with no value from it the sequence decides (inForce false).
type SourcePin {
  sourceCode: String!
  reason: String!
  pinnedBy: String
  pinnedAt: DateTime
  inForce: Boolean
  # The gating rule holding the pinned source's value, when it is held.
  heldBy: String
}

type SourcePinResult {
  success: Boolean!
  winningSource: String
  tier: String
  pin: SourcePin
  errors: [MutationError!]!
}

type ResolveGoldenSourceResult {
  success: Boolean!
  winningSource: String
  goldenValueId: ID
  goldenValue: String
  errors: [MutationError!]!
}

type BatchResolveGoldenSourcesResult {
  success: Boolean!
  entitiesResolved: Int!
  errors: [MutationError!]!
}

type UpdateTemplatePrecedenceChainResult {
  success: Boolean!
  chainVersion: Int!
  entitiesResolved: Int!
  errors: [MutationError!]!
}

# Data Connection Result Types
type CreateDataConnectionResult {
  connection: DataConnection
  errors: [MutationError!]!
}

type UpdateDataConnectionResult {
  connection: DataConnection
  errors: [MutationError!]!
}

type DeleteDataConnectionResult {
  success: Boolean!
  errors: [MutationError!]!
}

type TestDataConnectionResult {
  testResult: Boolean
  errors: [MutationError!]!
}

# Data Loader Result Types
type CreateDataLoaderResult {
  loader: DataLoader
  errors: [MutationError!]!
}

type UpdateDataLoaderResult {
  loader: DataLoader
  errors: [MutationError!]!
}

type DeleteDataLoaderResult {
  success: Boolean!
  errors: [MutationError!]!
}

type TriggerDataLoaderResult {
  success: Boolean!
  runId: String
  errors: [MutationError!]!
}

# Input Types for Data Connection Mutations
input CreateDataConnectionInput {
  connectionCode: String!
  connectionName: String!
  sourceType: String!
  vendorName: String
  endpointUrl: String
  endpointMethod: String
  endpointHeaders: JSON
  requestTimeout: Int
  authType: String!
  authConfig: JSON
  precedenceRank: Int
  isActive: Boolean
}

input UpdateDataConnectionInput {
  connectionName: String
  sourceType: String
  vendorName: String
  endpointUrl: String
  endpointMethod: String
  endpointHeaders: JSON
  requestTimeout: Int
  authConfig: JSON
  precedenceRank: Int
  isActive: Boolean
}

# Input Types for Data Loader Mutations
input CreateDataLoaderInput {
  loaderCode: String!
  loaderName: String!
  connectionId: ID!
  domainCode: String
  attributeCodes: [String!]
  loadFrequency: String!
  cronExpression: String
  loadWindow: String
  batchSize: Int
}

input UpdateDataLoaderInput {
  loaderName: String
  domainCode: String
  attributeCodes: [String!]
  loadFrequency: String
  cronExpression: String
  loadWindow: String
  batchSize: Int
}

# Import Map Types
type ImportMap {
  id: ID!
  name: String!
  description: String
  sourceFormat: String!
  domainMappings: [DomainImportMapping!]!
  status: String!
  options: JSON
  lastAnalysis: JSON
  lastAnalysisAt: DateTime
  lastExecution: JSON
  lastExecutionAt: DateTime
  createdAt: DateTime!
  updatedAt: DateTime!
  createdBy: String
}

type DomainImportMapping {
  domainCode: String!
  sourceColumn: String!
  targetField: String!
  mappingType: String
  isRequired: Boolean
}

type IdentifierSuggestionsResult {
  identifiers: [IdentifierDefinition!]!
  recommendations: [String!]!
}

type IdentifierDefinition {
  identifierCode: String!
  identifierName: String!
  domainCode: String!
  attributeCodes: [String!]!
  isPrimary: Boolean!
  description: String
  isActive: Boolean!
}

# Import Map Result Types
type CreateImportMapResult {
  importMap: ImportMap
  errors: [MutationError!]!
}

type UpdateImportMapResult {
  importMap: ImportMap
  errors: [MutationError!]!
}

type DeleteImportMapResult {
  success: Boolean!
  errors: [MutationError!]!
}

type AnalyzeImportMapResult {
  analysis: ImportMapAnalysis
  errors: [MutationError!]!
}

type ImportMapAnalysis {
  summary: ImportMapSummary
  mappings: [MappingSuggestion!]!
  identifiers: [IdentifierCandidate!]!
}

type ImportMapSummary {
  columns: Int!
  rows: Int!
  domains: Int!
  matches: Int!
  unmatched: Int!
}

type MappingSuggestion {
  column: String!
  domain: String
  field: String
  confidence: Float!
}

type IdentifierCandidate {
  domain: String!
  identifier: String!
  format: String!
  confidence: Float!
}

type ExecuteImportMapResult {
  executionId: String!
  success: Boolean!
  results: ImportMapExecutionResults
  summary: ImportMapSummary
  errors: [String!]!
}

type ImportMapExecutionResults {
  imported: Int!
  skipped: Int!
  errors: [ImportMapError!]!
}

type ImportMapError {
  row: Int!
  column: String!
  message: String!
}

# Input Types for Import Map Mutations
input CreateImportMapInput {
  name: String!
  description: String
  sourceFormat: String!
  sourceData: String!
  domainMappings: [DomainImportMappingInput!]
  options: JSON
}

input DomainImportMappingInput {
  domainCode: String!
  sourceColumn: String!
  targetField: String!
  mappingType: String
  isRequired: Boolean
}

input UpdateImportMapInput {
  name: String
  description: String
  domainMappings: [DomainImportMappingInput!]
  options: JSON
}

input AnalyzeImportMapInput {
  importMapId: ID!
  """The client the records are for. Defaults to the client being simulated, or the caller's only client."""
  clientId: ID
}

input ExecuteImportMapInput {
  importMapId: ID!
  """The client the records are for. Defaults to the client being simulated, or the caller's only client."""
  clientId: ID
  dryRun: Boolean
  skipValidation: Boolean
  continueOnError: Boolean
  batchSize: Int
}

# Relationship Type Types
type RelationshipTypeConnection {
  edges: [RelationshipTypeEdge!]!
  pageInfo: PageInfo!
  totalCount: Int!
}

type RelationshipTypeEdge {
  node: RelationshipType!
  cursor: String!
}

# Relationship Type Mutation Results
type CreateRelationshipTypeResult {
  relationshipType: RelationshipType
  errors: [MutationError!]!
}

type UpdateRelationshipTypeResult {
  relationshipType: RelationshipType
  errors: [MutationError!]!
}

type DeleteRelationshipTypeResult {
  success: Boolean!
  errors: [MutationError!]!
}

# Input Types for Relationship Type Mutations
input CreateRelationshipTypeInput {
  relationshipCode: String!
  relationshipName: String!
  parentDomainCode: String
  childDomainCode: String
  description: String
  isActive: Boolean
  cardinality: String
  compositeKey: [String!]
  templateFromSide: String
  coverageFromSide: String
  clientId: ID
}

input UpdateRelationshipTypeInput {
  id: ID!
  relationshipCode: String
  relationshipName: String
  parentDomainCode: String
  childDomainCode: String
  description: String
  isActive: Boolean
  cardinality: String
  compositeKey: [String!]
  templateFromSide: String
  coverageFromSide: String
}


# Record experiences compose one anchor entity with related forms, grids, and dashboards.

type ExperienceSection {
  key: String!
  title: String!
  kind: String!
  placement: String!
  domainCode: String
  relationshipCode: String
  direction: String
  columns: [String!]!
  dashboardCode: String
  templateCode: String
}

type ExperiencePipelineStage {
  code: String!
  label: String!
}

type ExperiencePipeline {
  stageAttribute: String!
  stages: [ExperiencePipelineStage!]!
  cardAttributes: [String!]!
}

type RecordExperience {
  id: ID!
  experienceCode: String!
  experienceName: String!
  description: String
  anchorDomainCode: String!
  sections: [ExperienceSection!]!
  pipeline: ExperiencePipeline
  isDefault: Boolean!
  isActive: Boolean!
  # The client the experience belongs to. Null for a shared experience.
  clientId: ID
  clientName: String
  updatedAt: DateTime
}

type ExperienceSectionKind {
  kind: String!
  label: String!
  purpose: String!
  needs: String!
}

type ExperienceCheck {
  valid: Boolean!
  problems: [MutationError!]!
}

input RecordExperienceInput {
  experienceName: String!
  description: String
  anchorDomainCode: String!
  # Ordered sections: key, title, kind, placement, domainCode, relationshipCode, direction, columns, dashboardCode, templateCode.
  sections: JSON!
  pipeline: JSON
  isDefault: Boolean
  isActive: Boolean
  # Set on create only. Defaults to the client the caller is working in.
  clientId: ID
}

type RecordExperienceResult {
  experience: RecordExperience
  errors: [MutationError!]!
}

type DeleteRecordExperienceResult {
  success: Boolean!
  errors: [MutationError!]!
}

# Reporting: Custom Dashboards & Narratives
#
# Dashboards and narratives are templates attached to an entity type (domainCode).
# dataQueries is an array of DataQuerySpec (see src/lib/data-query-engine.ts) that is
# executed at view time against the entity being viewed + user filter inputs.

type Dashboard {
  id: ID!
  dashboardCode: String!
  dashboardName: String!
  description: String
  domainCode: String!
  "The dashboard family this variant competes in, such as POSITION_DETAIL. Null for a standalone dashboard."
  familyCode: String
  "Conditions over the subject record's facts; an empty list is the family fallback."
  applicabilityRules: JSON!
  qualificationPriority: Int!
  htmlTemplate: String!
  dataQueries: JSON!
  parameters: JSON!
  isActive: Boolean!
  metadata: JSON
  createdAt: DateTime!
  updatedAt: DateTime!
}

type DashboardCandidate {
  dashboardCode: String!
  dashboardName: String!
  familyCode: String
  status: String!
  ruleTrace: String!
  qualificationPriority: Int!
}

type DashboardResolution {
  dashboard: Dashboard
  ruleTrace: String!
  candidates: [DashboardCandidate!]!
}

type Narrative {
  id: ID!
  narrativeCode: String!
  narrativeName: String!
  description: String
  domainCode: String!
  instructions: String!
  dataQueries: JSON!
  parameters: JSON!
  outputBlocks: JSON!
  sections: JSON!
  persona: String
  audience: String
  rules: JSON!
  exposedDomains: [String!]!
  allowExternalSearch: Boolean!
  model: String
  isActive: Boolean!
  metadata: JSON
  createdAt: DateTime!
  updatedAt: DateTime!
}

type NarrativeRun {
  id: ID!
  narrativeId: ID!
  entityId: ID
  parameters: JSON!
  blocks: JSON!
  status: String!
  errorMessage: String
  model: String
  createdAt: DateTime!
  createdBy: ID
  asOfDate: String
  sources: JSON!
  verification: JSON!
  plan: JSON!
  origin: String!
  createdByLabel: String
  publishedAt: DateTime
  publishedBy: ID
  publishedByLabel: String
  publishedLabel: String
  "The schedule that wrote this run, when origin is SCHEDULE."
  scheduleId: ID
  "The person a scheduled run was written for."
  requestedBy: ID
  sections: [NarrativeRunSection!]!
}

"A narrative on a schedule for one record. The worker writes a run each time it is due (job type narrative.run)."
type NarrativeSchedule {
  id: ID!
  narrativeId: ID!
  entityId: ID!
  "today, month_end or quarter_end: the As Of date each run is written for."
  asOf: String!
  cronExpression: String!
  timezone: String!
  isActive: Boolean!
  nextRunAt: DateTime
  lastRunAt: DateTime
  lastRunStatus: String
  lastRunError: String
  createdByLabel: String
  mine: Boolean!
  canChange: Boolean!
}

input SaveNarrativeScheduleInput {
  id: ID
  narrativeId: ID!
  entityId: ID!
  cronExpression: String!
  timezone: String
  asOf: String
  isActive: Boolean
}

type NarrativeScheduleResult {
  schedule: NarrativeSchedule
  errors: [MutationError!]!
}

type NarrativeRunSection {
  id: ID!
  runId: ID!
  sectionKey: String!
  ord: Int!
  title: String
  status: String!
  blocks: JSON!
  research: JSON!
  verification: JSON!
  notes: JSON!
  errorMessage: String
  model: String
  updatedAt: DateTime!
}

type DataQueryResponse {
  anchor: JSON
  results: JSON!
  warnings: [String!]!
  validationErrors: [String!]!
  asOfDate: String
}

# A saved data table for an entity type. Each column is an attribute of the
# type or of a related record (a lookup), read as golden unless it names a source.
type EntityView {
  id: ID!
  clientId: ID
  domainCode: String!
  viewName: String!
  description: String
  # [{ field: "PRICE" | "<alias>.PRICE", source?: "BLOOMBERG", label?, pinned?, group?, aggregate?, when?, set?, section? }]
  # A column with group or aggregate makes the view a summary. Columns with the same section show under one heading.
  columns: JSON!
  # [{ alias, direction: UP|DOWN, relationshipCode?, domainCode?, from?, label? }]
  lookups: JSON!
  sort: JSON!
  # The saved population filter the view opens with, if any.
  filterId: ID
  # Filter tree fields shown beside the grid: [{ field, label? }]
  facets: JSON!
  # KPI cards above the grid: [{ label, field?, aggregate, where?, weightField?, format? }]
  kpis: JSON!
  # Cell highlight rules: [{ id?, field, when: [{ field, operator, value? }], tone, badge? }]
  highlights: JSON!
  # Row detail sections: [{ id?, title, kind: dashboard|fields|compare|related|peers, when?, dashboardFamily?, dashboardCode?, subjectLookup?, fields?, rows?, lookup?, matchField?, fromLabel?, toLabel? }]
  detail: JSON!
  # Records view row grouping, in order: column grid fields such as ["fund.entity_name"].
  rowGroup: JSON!
  displayOrder: Int!
  createdAt: DateTime
  updatedAt: DateTime
}

# Reusable conditions that narrow the records a view reads. Same condition rows as a rule.
type PopulationFilter {
  id: ID!
  clientId: ID
  domainCode: String!
  filterName: String!
  # What an agent passes to ask for this population. Unique per client.
  populationCode: String
  description: String
  conditions: JSON!
  # Set when an administrator certified the definition. Cleared when it changes.
  certifiedAt: DateTime
  certifiedBy: ID
  certificationNote: String
  createdAt: DateTime
  updatedAt: DateTime
}

input PopulationFilterInput {
  domainCode: String!
  filterName: String!
  populationCode: String
  description: String
  conditions: JSON!
  clientId: ID
}

type SavePopulationFilterResult {
  filter: PopulationFilter
  errors: [MutationError!]!
}

# A saved view that opens with a population filter.
type PopulationFilterViewUse {
  id: ID!
  viewName: String!
  domainCode: String!
}

# A view scope that narrows one entity type by a population filter.
type PopulationFilterScopeUse {
  id: ID!
  scopeName: String!
  scopeCode: String!
  isActive: Boolean!
}

type PopulationFilterUses {
  views: [PopulationFilterViewUse!]!
  scopes: [PopulationFilterScopeUse!]!
}

type DeletePopulationFilterResult {
  success: Boolean!
  errors: [MutationError!]!
}

# A named lens over the records a person's lists show: one certified population per entity type.
type ViewScope {
  id: ID!
  clientId: ID!
  scopeCode: String!
  scopeName: String!
  description: String
  displayOrder: Int!
  isActive: Boolean!
  populations: [ViewScopePopulation!]!
}

type ViewScopePopulation {
  domainCode: String!
  filterId: ID!
  filterName: String
  populationCode: String
  # False once the population changed since it was certified. The scope does not narrow this type until it is certified again.
  certified: Boolean!
}

# A role's default scope in a client. No scopeId: the role sees every record.
type ViewScopeRoleDefault {
  clientId: ID!
  roleId: ID!
  scopeId: ID
}

type ViewScopeInForce {
  # A defined scope's id, or MY_FOLLOWS for the system scope.
  id: ID!
  scopeCode: String!
  scopeName: String!
  # True for a scope the app provides (My Follows) rather than one the client defines.
  system: Boolean!
  domainCodes: [String!]!
  # How many records of each type a system scope keeps. Empty for a defined scope.
  recordCounts: [ViewScopeRecordCount!]!
}

type ViewScopeRecordCount {
  domainCode: String!
  count: Int!
}

# A scope every person has without anyone defining it. Picked with its code.
type ViewScopeSystemOption {
  code: String!
  name: String!
  description: String!
}

type ViewScopeGap {
  scopeName: String!
  domainCode: String!
  filterName: String!
}

# The scope a person starred: one scope (scopeId), a system scope (systemScope, such as MY_FOLLOWS), or every record.
type ViewScopeFavorite {
  scopeId: ID
  systemScope: String
  everyRecord: Boolean!
}

type MyViewScope {
  clientId: ID
  # PICK (this visit's pick, the X-View-Scope header), FAVORITE (their starred
  # scope), ROLE (their roles' defaults) or NONE.
  source: String!
  everyRecord: Boolean!
  # What they starred, whatever is in force now. Null: no favorite.
  favorite: ViewScopeFavorite
  inForce: [ViewScopeInForce!]!
  # Populations in force that are not certified: those entity types are not narrowed.
  gaps: [ViewScopeGap!]!
  # The client's active scopes, to pick from.
  options: [ViewScope!]!
  # The scopes every person has (My Follows), to pick from.
  systemScopes: [ViewScopeSystemOption!]!
}

input ViewScopePopulationInput {
  domainCode: String!
  filterId: ID!
}

input ViewScopeInput {
  clientId: ID!
  scopeCode: String!
  scopeName: String!
  description: String
  displayOrder: Int
  isActive: Boolean
  populations: [ViewScopePopulationInput!]!
}

type SaveViewScopeResult {
  scope: ViewScope
  errors: [MutationError!]!
}

type ViewScopeMutationResult {
  success: Boolean!
  errors: [MutationError!]!
}

"A draft of related records. Ids of new records are the ids they are created with."
type BundleDraft {
  id: ID!
  clientId: ID!
  title: String!
  asOfDate: Date!
  "STAGED while it is a draft; PROMOTED, DISCARDED or REVERTED after."
  status: String!
  stagedBy: ID
  expired: Boolean!
  records: [BundleRecord!]!
  links: [BundleLink!]!
  values: [BundleValue!]!
  "What a promote would check, without promoting. The data quality part reads every record the draft changes."
  check(overrideReason: String): BundleCheck!
}

type BundleRecord {
  id: ID!
  rowId: ID!
  "True for a record the draft creates; false for a live record it changes or links to."
  isNew: Boolean!
  domainCode: String!
  entityCode: String!
  entityName: String!
  templateId: ID
}

type BundleLink {
  rowId: ID!
  relationshipCode: String!
  parentId: ID!
  childId: ID!
  isPrimary: Boolean!
  validFrom: Date!
  validTo: Date!
}

type BundleValue {
  rowId: ID!
  recordId: ID!
  attributeId: ID!
  attributeCode: String!
  sourceId: ID
  validFrom: Date!
  validTo: Date
  text: String
  "True when the draft ends the value from validFrom."
  ends: Boolean!
  "True when it changes a live record's current value."
  isChange: Boolean!
  "The value the person saw when they set this one; a promote is refused if it has changed since."
  seenSourceId: ID
  seenValidFrom: Date
  seenText: String
}

"A live value that changed after it was set in the draft."
type BundleConflict {
  recordId: ID!
  attributeCode: String!
  validFrom: Date!
  seenText: String
  seenSourceId: ID
  nowText: String
  nowSourceId: ID
  nowValidFrom: Date
  draftText: String
}

type BundleCheck {
  conflicts: [BundleConflict!]!
  "New records missing a parent their type requires, as sentences."
  requiredParents: [String!]!
  "The data quality checks on the records the draft adds or changes, as a staged load reports them."
  quality: JSON
  "Every reason a promote is refused now, in the order to fix them."
  blockedBy: [String!]!
  ready: Boolean!
}

type BundleSummary {
  id: ID!
  clientId: ID!
  title: String!
  asOfDate: Date!
  status: String!
  stagedAt: DateTime!
  promotedAt: DateTime
  records: Int!
  newRecords: Int!
  values: Int!
}

type BundleResult {
  draft: BundleDraft
  "The record the change was about: a new record's id, or the live record brought in."
  recordId: ID
  errors: [MutationError!]!
}

type BundleOutcome {
  recordsCreated: Int!
  linksAdded: Int!
  valuesWritten: Int!
  valuesEnded: Int!
  "What followed from the write, such as a deal's positions booked."
  notes: [String!]!
}

type PromoteBundleResult {
  draft: BundleDraft
  outcome: BundleOutcome
  errors: [MutationError!]!
}

input StartBundleInput {
  "The client the records belong to; the one the caller works in when left out."
  clientId: ID
  title: String
  "The date new values hold from, unless a value says otherwise. Today when left out."
  asOfDate: Date
  anchorEntityId: ID
}

input BundleRecordInput {
  domainCode: String!
  entityName: String!
  "Made from the entity type when left out."
  entityCode: String
  templateCode: String
  "A new record already in the draft, to change it."
  recordId: ID
}

input BundleValueInput {
  recordId: ID!
  attributeCode: String!
  value: String
  "The draft's date when left out."
  validFrom: Date
  "MANUAL when left out."
  sourceCode: String
}

input BundleLinkInput {
  relationshipCode: String!
  parentId: ID!
  childId: ID!
  isPrimary: Boolean
  validFrom: Date
}

input EntityViewInput {
  domainCode: String!
  viewName: String!
  description: String
  columns: JSON!
  lookups: JSON
  sort: JSON
  filterId: ID
  facets: JSON
  kpis: JSON
  highlights: JSON
  detail: JSON
  rowGroup: JSON
  displayOrder: Int
  clientId: ID
}

type SaveEntityViewResult {
  view: EntityView
  errors: [MutationError!]!
}

type DeleteEntityViewResult {
  success: Boolean!
  errors: [MutationError!]!
}

input GridQueryInput {
  start: String!
  domainCode: String
  entityId: ID
  entityCode: String
  path: JSON
  includeAnchor: Boolean
  lookups: JSON
  asOfDate: String
  knowledgeDate: String
  filters: JSON
  # Population filter: condition rows as the condition builder sends them. Only records they select are read.
  populationConditions: JSON
  # Further sets of condition rows; a record must match every set.
  alsoPopulations: JSON
  # A DOMAIN grid is narrowed by the caller's view scope. True reads every record.
  ignoreViewScope: Boolean
  # [{ fields, keys }]: a record must match one key of every entry. Null matches blank.
  keyFilters: JSON
  # Totals count each record's values once and carry record counts, group keys and a grand total.
  recordTotals: Boolean
  columns: [String!]
  sort: JSON
  groupBy: [String!]
  groupKeys: JSON
  metrics: JSON
  flat: Boolean
  offset: Int
  limit: Int
  export: Boolean
  params: JSON
}

type GridColumn {
  code: String!
  name: String
  kind: String
  aggregation: String
  weight: String
  unit: String
  precision: Int
}

type GridResult {
  mode: String!
  level: Int
  groupField: String
  total: Int!
  matched: Int!
  rows: JSON!
  summary: JSON
  columns: [GridColumn!]!
  groupBy: [String!]!
  asOfDate: String
  knowledgeDate: String
  entityCount: Int
}

input CreateDashboardInput {
  dashboardCode: String!
  dashboardName: String!
  description: String
  domainCode: String!
  familyCode: String
  applicabilityRules: JSON
  qualificationPriority: Int
  htmlTemplate: String
  dataQueries: JSON
  parameters: JSON
  isActive: Boolean
  metadata: JSON
}

input UpdateDashboardInput {
  dashboardName: String
  description: String
  domainCode: String
  familyCode: String
  applicabilityRules: JSON
  qualificationPriority: Int
  htmlTemplate: String
  dataQueries: JSON
  parameters: JSON
  isActive: Boolean
  metadata: JSON
}

input CreateNarrativeInput {
  narrativeCode: String!
  narrativeName: String!
  description: String
  domainCode: String!
  instructions: String
  dataQueries: JSON
  parameters: JSON
  outputBlocks: JSON
  sections: JSON
  persona: String
  audience: String
  rules: JSON
  exposedDomains: [String!]
  allowExternalSearch: Boolean
  model: String
  isActive: Boolean
  metadata: JSON
}

input UpdateNarrativeInput {
  narrativeName: String
  description: String
  domainCode: String
  instructions: String
  dataQueries: JSON
  parameters: JSON
  outputBlocks: JSON
  sections: JSON
  persona: String
  audience: String
  rules: JSON
  exposedDomains: [String!]
  allowExternalSearch: Boolean
  model: String
  isActive: Boolean
  metadata: JSON
}

type CreateDashboardResult {
  dashboard: Dashboard
  errors: [MutationError!]!
}

type UpdateDashboardResult {
  dashboard: Dashboard
  errors: [MutationError!]!
}

type DeleteDashboardResult {
  success: Boolean!
  errors: [MutationError!]!
}

type CreateNarrativeResult {
  narrative: Narrative
  errors: [MutationError!]!
}

type UpdateNarrativeResult {
  narrative: Narrative
  errors: [MutationError!]!
}

type DeleteNarrativeResult {
  success: Boolean!
  errors: [MutationError!]!
}

# Query fields (add to type Query):
#   dashboards(domainCode: String, isActive: Boolean): [Dashboard!]!
#   dashboard(id: ID, dashboardCode: String): Dashboard
#   narratives(domainCode: String, isActive: Boolean): [Narrative!]!
#   narrative(id: ID, narrativeCode: String): Narrative
#   narrativeRuns(narrativeId: ID!, entityId: ID, first: Int, statuses: [String!]): [NarrativeRun!]!
#   runDataQueries(queries: JSON!, entityId: ID, entityCode: String, params: JSON): DataQueryResponse!
#
# Mutation fields (add to type Mutation):
#   createDashboard(input: CreateDashboardInput!): CreateDashboardResult!
#   updateDashboard(id: ID!, input: UpdateDashboardInput!): UpdateDashboardResult!
#   deleteDashboard(id: ID!): DeleteDashboardResult!
#   createNarrative(input: CreateNarrativeInput!): CreateNarrativeResult!
#   updateNarrative(id: ID!, input: UpdateNarrativeInput!): UpdateNarrativeResult!
#   deleteNarrative(id: ID!): DeleteNarrativeResult!
#   publishNarrativeRun(id: ID!, label: String): NarrativeRun!
#   unpublishNarrativeRun(id: ID!): NarrativeRun!


# File: record-surface.graphql
# The surface an entity type's records open on, per client.
type RecordSurface {
  id: ID!
  "Null is the default for every client."
  clientId: ID
  domainCode: String!
  surfaceName: String
  "Address in the app with {id} where the record's id goes. Null opens the record page."
  surfaceUrl: String
}

input SaveRecordSurfaceInput {
  clientId: ID
  domainCode: String!
  surfaceName: String
  surfaceUrl: String
}


# File: surface.graphql
# Surface composition
#
# A surface is the stable shell for a domain. Experiences qualify from the
# profile. Page slots pick one variant. The resolution carries the rule
# trace for every component so the management view can show why it rendered,
# lost a priority contest, or stayed hidden.

type SurfaceDefinition {
  id: ID!
  surfaceCode: String!
  surfaceName: String!
  domainCode: String!
  description: String
  isActive: Boolean!
  isPrimary: Boolean!
  clientId: ID
}

type SurfaceExperience {
  id: ID!
  experienceCode: String!
  experienceName: String!
  description: String
  isBaseline: Boolean!
  qualificationPriority: Int!
  displayOrder: Int!
  applicabilityRules: JSON!
  ruleSummary: String!
}

type SurfacePageVariant {
  id: ID!
  variantCode: String!
  variantName: String!
  description: String
  qualificationPriority: Int!
  requiredExperienceCodes: [String!]!
}

type SurfacePageSlot {
  id: ID!
  slotCode: String!
  slotName: String!
  description: String
  displayOrder: Int!
  optionality: String!
  variants: [SurfacePageVariant!]!
}

type SurfaceComponentDefinition {
  id: ID!
  componentCode: String!
  componentName: String!
  description: String
  slotCode: String
  variantCode: String
  experienceCode: String
  displayOrder: Int!
  clientId: ID
  panelKey: String
}

type SurfaceSampleProfile {
  id: ID!
  profileCode: String!
  profileName: String!
  description: String
  templateCode: String
  facts: JSON!
}

type SurfaceCatalog {
  surface: SurfaceDefinition!
  experiences: [SurfaceExperience!]!
  slots: [SurfacePageSlot!]!
  components: [SurfaceComponentDefinition!]!
  sampleProfiles: [SurfaceSampleProfile!]!
}

type SurfaceFact {
  key: String!
  value: String!
  source: String!
}

type ExperienceQualification {
  experienceCode: String!
  experienceName: String!
  status: String!
  ruleTrace: String!
}

type PageResolution {
  slotCode: String!
  slotName: String!
  optionality: String!
  status: String!
  variantCode: String
  variantName: String
  decision: String!
  panelKey: String
}

type ComponentResolution {
  componentCode: String!
  componentName: String!
  pageName: String!
  experienceName: String!
  status: String!
  ruleTrace: String!
  clientId: ID
  panelKey: String
}

type SurfaceResolution {
  surfaceCode: String!
  surfaceName: String!
  domainCode: String!
  subjectName: String!
  subjectKind: String!
  templateCode: String
  note: String
  facts: [SurfaceFact!]!
  """Mounted surface (surfaces/<code>) the record opens on instead of this page, from the first handoff that qualified. Null when none did."""
  mountSurfaceCode: String
  """Every handoff on the surface, with why it did or did not qualify."""
  handoffs: [HandoffQualification!]!
  experiences: [ExperienceQualification!]!
  pages: [PageResolution!]!
  components: [ComponentResolution!]!
}

type HandoffQualification {
  code: String!
  name: String!
  targetSurfaceCode: String!
  """QUALIFIED, SUPERSEDED or NOT_QUALIFIED."""
  status: String!
  ruleTrace: String!
}
type ReconciliationCell {
  key: String!
  label: String!
  value: String
  numeric: Float
}

type ReconciliationIdentity {
  code: String!
  name: String!
  calculated: Float
  compareValue: Float
  variance: Float
  passed: Boolean!
  message: String
}

type ReconciliationDefinition {
  id: ID!
  definitionCode: String!
  definitionName: String!
  description: String
  domainCode: String!
  compareMode: String!
  grain: String!
  relationshipCode: String
  relationshipDirection: String!
  measures: JSON!
  identityChecks: JSON!
  stages: [String!]!
  isActive: Boolean!
}

type ReconciliationLine {
  id: ID!
  lineEntityId: ID!
  lineCode: String!
  lineName: String!
  attributeCode: String!
  attributeName: String!
  breakKind: String!
  cells: [ReconciliationCell!]!
  goldenValue: String
  variance: Float
  isBreak: Boolean!
  status: String!
  resolutionSourceCode: String
  resolutionValue: String
  resolutionNotes: String
}

type ReconciliationRun {
  id: ID!
  definition: ReconciliationDefinition!
  anchorEntityId: ID!
  anchorEntityCode: String!
  anchorEntityName: String!
  domainCode: String!
  asOfDate: Date!
  compareAsOfDate: Date
  status: String!
  stageIndex: Int!
  assignedTo: String
  identities: [ReconciliationIdentity!]!
  lines: [ReconciliationLine!]!
  openBreakCount: Int!
  decidedAt: DateTime
  decisionNotes: String
  createdAt: DateTime!
}

input OpenReconciliationRunInput {
  definitionCode: String!
  entityId: ID!
  asOfDate: Date!
  compareAsOfDate: Date
}

input ResolveReconciliationLineInput {
  lineId: ID!
  status: String!
  sourceCode: String
  notes: String
}

input DecideReconciliationRunInput {
  runId: ID!
  decision: String!
  notes: String
}

type ReconciliationRunResult {
  run: ReconciliationRun
  errors: [MutationError!]!
}

# Jobs: schedules and the run queue (see src/lib/job-types.ts and packages/worker)

type JobType {
  code: String!
  label: String!
  description: String!
  """PLATFORM (no client), CLIENT (one client), or ANY."""
  scope: String!
  payloadExample: JSON!
}

type JobSchedule {
  id: ID!
  """Null for a platform schedule."""
  clientId: ID
  scheduleCode: String!
  scheduleName: String!
  jobType: String!
  jobTypeLabel: String!
  payload: JSON!
  cronExpression: String!
  timezone: String!
  isActive: Boolean!
  maxAttempts: Int!
  nextRunAt: DateTime
  lastRunAt: DateTime
  lastRunId: ID
  lastRunStatus: String
  createdAt: DateTime!
  updatedAt: DateTime!
}

type JobRun {
  id: ID!
  clientId: ID
  scheduleId: ID
  scheduleName: String
  jobType: String!
  jobTypeLabel: String!
  payload: JSON!
  """QUEUED, RUNNING, SUCCEEDED, FAILED, or CANCELLED."""
  status: String!
  attempts: Int!
  maxAttempts: Int!
  runAfter: DateTime!
  startedAt: DateTime
  finishedAt: DateTime
  result: JSON
  errorMessage: String
  createdAt: DateTime!
}

input SaveJobScheduleInput {
  """Leave out to create a schedule."""
  id: ID
  """True for a platform schedule (tenant admins only). Otherwise the schedule belongs to the caller's client."""
  platform: Boolean
  scheduleCode: String!
  scheduleName: String!
  jobType: String!
  payload: JSON
  """Five fields: minute hour day-of-month month day-of-week."""
  cronExpression: String!
  """IANA zone such as America/New_York. Defaults to UTC."""
  timezone: String
  isActive: Boolean
  maxAttempts: Int
}

type JobScheduleResult {
  schedule: JobSchedule
  errors: [MutationError!]!
}

type JobRunResult {
  run: JobRun
  errors: [MutationError!]!
}

# Workflows: multi-step automations with fixed, agent, and human steps (see docs/WORKFLOWS.md)

type WorkflowProblem {
  """The step with the problem. Null when it is about the workflow as a whole."""
  nodeId: String
  message: String!
}

type WorkflowVersion {
  version: Int!
  changeNote: String
  createdBy: ID
  createdAt: DateTime!
}

type Workflow {
  id: ID!
  """Null for a shared workflow."""
  clientId: ID
  code: String!
  name: String!
  description: String
  """The version new runs use. Null until one is published."""
  publishedVersion: Int
  latestVersion: Int!
  """The version whose graph is returned."""
  version: Int
  """{ nodes, edges }. Null in a list."""
  graph: JSON
  """What a run is asked for when it starts: { appliesTo, requiresRecords, inputs }. For a list, that of the published version."""
  runSetup: JSON
  """What stops this graph being published."""
  problems: [WorkflowProblem!]!
  versions: [WorkflowVersion!]!
  canManage: Boolean!
  runCount: Int!
  lastRunAt: DateTime
  createdAt: DateTime!
  updatedAt: DateTime!
}

type WorkflowRecordChoice {
  id: ID!
  entityCode: String!
  entityName: String!
  domainCode: String!
}

type WorkflowTemplate {
  code: String!
  name: String!
  description: String!
  inputExample: JSON!
  graph: JSON!
}

type WorkflowReview {
  id: ID!
  runId: ID!
  clientId: ID!
  nodeId: String!
  workflowName: String
  title: String!
  instructions: String
  """The agent's own summary of what it did and proposed."""
  summary: String
  """{ items }: each proposed change with its tool call, confidence, and open questions. Null in a list."""
  proposal: JSON
  counts: JSON
  """The named agent that proposed it, when the step ran as one. Null in a list."""
  agentCode: String
  agentName: String
  itemCount: Int!
  """OPEN, APPROVED, REJECTED, or CANCELLED."""
  status: String!
  decision: JSON
  decidedBy: ID
  decidedByName: String
  decidedAt: DateTime
  createdAt: DateTime!
  """Whether the caller can decide it now."""
  canReview: Boolean!
  """Why the caller cannot decide it: no permission, they started the run, or it is assigned to someone else."""
  blocker: String
  """Who it is for: [{ kind: person | role, id, name }]. Empty means anyone who holds workflow.review."""
  assignees: JSON!
  assignedToMe: Boolean!
  """True when the person who started the run may not decide it."""
  separateReviewer: Boolean!
  startedBy: ID
  startedByName: String
  dueAt: DateTime
  overdue: Boolean!
  """How many different people must approve."""
  approvalsRequired: Int!
  """[{ id, name, at }] of each approval so far."""
  approvals: JSON!
  """Choices made so far on an open review, by change id: { decision: APPROVE | REJECT, answers, args, note, by, at }. Saved as they are made, from the run page or the data quality screen; nothing is applied until the review is decided."""
  draft: JSON!
}

type WorkflowTrigger {
  id: ID!
  clientId: ID!
  workflowId: ID!
  name: String!
  """FEED, DQ_FAILURES, BREACH, VALUE_CHANGE, or REPORT."""
  source: String!
  """FEED: { kinds, feedCodes }. DQ_FAILURES: { severities, ruleCodes, domainCodes }. BREACH: { ruleCodes, statuses }. VALUE_CHANGE: { attributeCodes, domainCodes }. REPORT: { entityNames }. An empty list matches everything, except attributeCodes."""
  match: JSON!
  """What each run starts with, as for a schedule. For every source but FEED, the records that started the run are added to filters.entityIds."""
  input: JSON!
  isActive: Boolean!
  """The person runs are started as."""
  createdBy: ID!
  createdByName: String
  """A run it started is still going, so new events wait for the next one."""
  busy: Boolean!
  lastFiredAt: DateTime
  """How many events or exceptions the last run was started with."""
  lastCount: Int
  """{ status, error, workflowRunId, finishedAt } of the job that started the last run."""
  lastJob: JSON
  canManage: Boolean!
  createdAt: DateTime!
}

input SaveWorkflowTriggerInput {
  id: ID
  workflowId: ID!
  name: String!
  source: String!
  match: JSON
  input: JSON
  isActive: Boolean
}

type WorkflowTriggerResult {
  trigger: WorkflowTrigger
  errors: [MutationError!]!
}

type WorkflowForm {
  id: ID!
  runId: ID!
  nodeId: String!
  workflowName: String
  title: String!
  instructions: String
  """[{ key, label, type: text|longtext|number|date|choice|yesno|file, required, options, documentType, links }]. A file field's answer is the list of document ids uploaded for it."""
  fields: JSON!
  """OPEN, SUBMITTED, DECLINED, or CANCELLED."""
  status: String!
  answers: JSON
  note: String
  """Set when the form went to someone outside the firm."""
  externalEmail: String
  """The private link still works."""
  linkActive: Boolean!
  """The person outside the firm must type a code emailed to them before the form opens."""
  signInRequired: Boolean!
  """When they last signed in with a code."""
  signedInAt: DateTime
  """Files uploaded for the form's file fields: [{ field, documentId, fileName, uploadedAt }]."""
  files: JSON!
  assignees: JSON!
  canAnswer: Boolean!
  blocker: String
  submittedByName: String
  submittedAt: DateTime
  dueAt: DateTime
  createdAt: DateTime!
}

type WorkflowFormResult {
  form: WorkflowForm
  errors: [MutationError!]!
}

type WorkflowPortalCodeResult {
  """Where the code was sent, masked, such as a***@example.com."""
  codeTo: String
  errors: [MutationError!]!
}

type WorkflowPortalSignInResult {
  signedIn: Boolean!
  """Kept by the page for this form; give it to workflowPortalForm and submitWorkflowPortalForm."""
  session: String
  """Why the code was not taken."""
  problem: String
  errors: [MutationError!]!
}

type WorkflowStage {
  id: ID!
  runId: ID!
  nodeId: String!
  workflowName: String
  screen: String!
  title: String!
  instructions: String
  args: JSON!
  outcomes: [String!]!
  allowedOutcomes: [String!]!
  status: String!
  outcome: String
  result: JSON
  returnedReason: String
  assignees: JSON!
  canAct: Boolean!
  blocker: String
  completedByName: String
  completedAt: DateTime
  dueAt: DateTime
  createdAt: DateTime!
}

"""One open decision in a workflow run."""
type WorkflowTask {
  id: ID!
  """review, form, or stage."""
  kind: String!
  runId: ID!
  nodeId: String!
  title: String!
  workflowName: String
  about: String
  detail: String!
  createdAt: DateTime!
  dueAt: DateTime
  overdue: Boolean!
  canAct: Boolean!
  blocker: String
  waitingOn: String
  """Its number on the run's checklist, and the run's total. Null unless asked for with withPlace."""
  place: Int
  placeOf: Int
  """The decision that approves a review as proposed, when every change is ready. Null otherwise."""
  approveAll: JSON
  approvalsLeft: Int!
}

type WorkflowTaskList {
  total: Int!
  overdue: Int!
  dueSoon: Int!
  waitingOnOthers: Int!
  tasks: [WorkflowTask!]!
  waiting: [WorkflowTask!]!
}

type WorkflowStageResult {
  stage: WorkflowStage
  errors: [MutationError!]!
}

type WorkflowStageScreen {
  code: String!
  label: String!
  description: String!
  outcomes: [String!]!
  args: JSON!
}

type NotificationSettings {
  emailEnabled: Boolean!
  """Whether a Slack address is saved. The address itself is never returned."""
  slackConfigured: Boolean!
  canManage: Boolean!
  sentLast7Days: Int!
  failedLast7Days: Int!
  updatedAt: DateTime
}

type NotificationSettingsResult {
  settings: NotificationSettings
  errors: [MutationError!]!
}

type WorkflowReviewerChoices {
  """[{ id, name }]"""
  people: JSON!
  """[{ code, name }]"""
  roles: JSON!
}

"""Who must act on a record or a domain. It grants no access."""
type Responsibility {
  id: ID!
  clientId: ID!
  """ENTITY or DOMAIN."""
  subjectType: String!
  entityId: ID
  entityName: String
  """The domain named, or the domain of the record."""
  domainCode: String
  """For a record: also covers the records under it."""
  includeChildren: Boolean!
  """Null covers every activity."""
  activityCode: String
  activityName: String
  userId: ID
  userName: String
  roleCode: String
  roleName: String
  """Used only when nobody else named at the same level can act."""
  isBackup: Boolean!
  note: String
  """The caller is the person named, or holds the role named."""
  isMine: Boolean!
  canManage: Boolean!
  createdAt: DateTime
}

type ResponsiblePerson {
  userId: ID!
  name: String!
  isBackup: Boolean!
}

type ResponsibilityChoices {
  clientId: ID
  canManage: Boolean!
  """[{ id, name }]"""
  people: JSON!
  """[{ code, name }]"""
  roles: JSON!
  """[{ code, name, description }]"""
  activities: JSON!
}

input SaveResponsibilityInput {
  """ENTITY or DOMAIN."""
  subjectType: String!
  entityId: ID
  domainCode: String
  activityCode: String
  userId: ID
  roleCode: String
  isBackup: Boolean
  includeChildren: Boolean
  note: String
  """For a domain, when the session can see more than one client."""
  clientId: ID
}

type SaveResponsibilityResult {
  responsibility: Responsibility
  errors: [MutationError!]!
}

"""One run of the data quality reviewer: what it covered, found and proposed."""
type DqReviewerRun {
  id: ID!
  status: String!
  createdAt: DateTime!
  finishedAt: DateTime
  """What the person asked it to look at."""
  focus: String
  """How many records the run covered. Null when it was not limited to chosen records."""
  recordCount: Int
  """The agent's summary for the reviewer."""
  summary: String
  """Proposed changes to records."""
  remediations: Int!
  """Proposed rule changes: the client's own rules, switching a shared rule off, and suggestions for shared rules."""
  ruleSuggestions: Int!
  """Proposed changes the agent rated HIGH and did not flag."""
  confident: Int!
  waitingForReview: Boolean!
  """Approved without waiting, by the agent's autonomy grant."""
  approvedByGrant: Boolean!
  errorMessage: String
  """The records the run covers, when it was limited to chosen ones."""
  entityIds: [ID!]!
  """What it proposed, at most 40."""
  items: [DqReviewerItem!]!
}

type DqRuleCurrent {
  ruleName: String
  severity: String
  ruleExpression: String
  active: Boolean!
}

"""A data quality rule change a client's reviewer asked for. A tenant admin accepts or declines it."""
type DqRuleSuggestion {
  id: ID!
  clientName: String
  """NEW_RULE, CHANGE_RULE or RETIRE_RULE."""
  kind: String!
  ruleCode: String!
  ruleName: String
  domainCode: String
  attributeCode: String
  ruleType: String
  severity: String
  """TRUE for records that fail."""
  ruleExpression: String
  ruleDescription: String
  rationale: String!
  evidence: [String!]!
  """How many records the agent tried the expression on, and how many would fail."""
  sampled: Int
  wouldFail: Int
  """OPEN, ACCEPTED or DECLINED."""
  status: String!
  sourceRunId: ID
  decidedByName: String
  decidedAt: DateTime
  decisionNote: String
  updatedAt: DateTime!
  """The rule as it is today. Null for a new rule."""
  current: DqRuleCurrent
  """Whether the caller may accept or decline it: tenant admins only, since rules are shared by every client."""
  canDecide: Boolean!
}

type DqReviewer {
  clientId: ID
  """Whether the reviewer workflow is published for the open client."""
  ready: Boolean!
  workflowId: ID
  publishedVersion: Int
  canManage: Boolean
  """Whether the DQ_REVIEWER agent exists for the client."""
  hasAgent: Boolean!
  """The trigger that reviews new failures automatically, when there is one."""
  autoReview: WorkflowTrigger
  runs: [DqReviewerRun!]!
  """The latest full pass, and how far its runs have got. Null when none was started."""
  fullPass: DqFullPass
  suggestions: [DqRuleSuggestion!]!
  """Every reviewer review still waiting for a person (the latest runs' and a full pass's), with how far the choices have got."""
  openReviews: [DqOpenReview!]!
  """Every change in those reviews, keyed to the record and attribute, or the rule, it touches. The data quality screen marks its rows with them."""
  openItems: [DqSuggestion!]!
}

type DqOpenReview {
  id: ID!
  runId: ID!
  createdAt: DateTime!
  """Whether the caller may choose and decide it now."""
  canReview: Boolean!
  """Why not: no permission, they started the run, or it is assigned to someone else."""
  blocker: String
  total: Int!
  approved: Int!
  rejected: Int!
}

"""One change an open reviewer review proposed, keyed to where it belongs on the data quality screen."""
type DqSuggestion {
  reviewId: ID!
  runId: ID!
  """The change's id within its review."""
  itemId: String!
  tool: String!
  """FIX (a record) or RULE."""
  kind: String!
  """HIGH, MEDIUM or LOW."""
  confidence: String!
  needsReview: Boolean!
  summary: String!
  rationale: String
  """Why, in the reviewer's short words, reused word for word for every change made on the same grounds. Changes with the same value and reason are decided together. Null for runs from before reasons."""
  reason: String
  evidence: [String!]!
  entityId: ID
  entityName: String
  domainCode: String
  attributeCode: String
  """The value a fix would set."""
  value: String
  ruleCode: String
  ruleName: String
  """NEW_RULE, CHANGE_RULE, RETIRE_RULE, CLIENT_RULE or SWITCH_OFF."""
  ruleKind: String
  ruleExpression: String
  sampled: Int
  wouldFail: Int
  """APPROVE or REJECT once chosen; null while undecided."""
  choice: String
  """When one decision about a group of records made this change and others: the decision, in words, and how many records it covers."""
  groupKey: String
  groupLabel: String
  groupSize: Int
}

"""One change a reviewer run proposed."""
type DqReviewerItem {
  summary: String!
  tool: String!
  """FIX (a record) or RULE (a rule of this client, switching a shared one off, or a suggestion)."""
  kind: String!
  confidence: String!
  needsReview: Boolean!
  target: String!
  entityId: ID
  attributeCode: String
  value: String
}

type DqAskRun {
  id: ID!
}

type DqReviewPlan {
  """The 40 groups worth most, ranked."""
  groups: [DqPlanGroup!]!
  totalGroups: Int!
  totalRecords: Int!
  """How many groups a run takes by default, and at most."""
  defaultGroups: Int!
  maxGroups: Int!
  """A rough cost in dollars of a run over 1, 2, ... groups."""
  costPerRun: [Float!]!
  """What a full pass over every group in scope takes."""
  fullPass: DqPassPlan!
}

type DqPassPlan {
  groups: Int!
  records: Int!
  """Runs of at most maxGroups each."""
  runs: Int!
  """Rough cost in dollars, summed run by run."""
  cost: Float!
}

"""A full pass of the data quality reviewer: every group in scope, split into runs done in the background."""
type DqFullPass {
  id: ID!
  startedAt: DateTime!
  plannedRuns: Int!
  runs: [DqPassRun!]!
  groups: Int!
  queued: Int!
  running: Int!
  """Runs whose proposals wait for a person's review."""
  waiting: Int!
  done: Int!
  """Runs that failed or were cancelled."""
  stopped: Int!
  """Groups in runs the agent has finished."""
  groupsReviewed: Int!
  """No run is queued or running."""
  finished: Boolean!
}

type DqFullReviewPreview {
  """Groups and records a pass would send."""
  groups: Int!
  records: Int!
  runs: Int!
  """Rough cost in dollars, summed run by run."""
  cost: Float!
  inScopeGroups: Int!
  inScopeRecords: Int!
  """Groups left out because a review under way or waiting for you holds them."""
  heldGroups: Int!
  """Groups, and records, left out because the reviewer has seen them with their current value."""
  seenGroups: Int!
  seenRecords: Int!
  """Of the groups sent, those that are data patterns rather than rule failures or missing values."""
  patternGroups: Int!
  """Whether the reviewer's memory is kept (false until the database has it: every record then counts as new)."""
  remembers: Boolean!
  fresh: Boolean!
  """The first 20 groups it would send, most valuable first."""
  top: [DqPreviewGroup!]!
}

type DqPreviewGroup {
  key: String!
  label: String!
  domainCode: String
  """Records sent: new or changed since the reviewer last saw them."""
  records: Int!
  """Records in the group now."""
  inGroup: Int!
}

type DqPassRun {
  id: ID!
  run: Int!
  groups: Int!
  """QUEUED, RUNNING, WAITING, DONE or STOPPED."""
  state: String!
}

type DqFullReviewStart {
  id: ID!
  """Runs started, of those planned."""
  runs: Int!
  plannedRuns: Int!
  groups: Int!
  records: Int!
  """Rough cost in dollars; null when not every run started."""
  cost: Float
}

type DqFullReviewResult {
  pass: DqFullReviewStart
  errors: [MutationError!]!
}

"""One failure on one kind of record: a rule failing on a type, or a required attribute missing on a type."""
type DqPlanGroup {
  key: String!
  """RULE, MISSING or PATTERN (what the latest data profile found in data no rule measures)."""
  kind: String!
  domainCode: String
  label: String!
  """A PATTERN group's finding in words, and the rule expression that would catch it when one can be written."""
  patternSummary: String
  patternExpression: String
  ruleCode: String
  ruleName: String
  severity: String
  attributeCode: String
  attributeName: String
  records: Int!
  checked: Int!
  values: [DqPlanValue!]!
  usedBy: Int!
  readBy: [String!]!
  impact: Float!
  why: String!
}

"""The latest data profile of a client and its findings (docs/DATA_PATTERNS.md)."""
type DataPatterns {
  """False until the database keeps data profiles."""
  available: Boolean!
  run: DataProfileRun
  """The job making the latest or next profile."""
  job: DataProfileJob
  findings: [DataPattern!]!
}

type DataProfileRun {
  id: ID!
  asOf: String!
  knowledge: String!
  compareTo: String
  finishedAt: String!
  recordTypes: Int!
  attributes: Int!
  records: Int!
  valuesRead: Int!
  findings: Int!
  coverage: [DataProfileCoverage!]!
  notes: [String!]!
}

type DataProfileCoverage {
  domainCode: String!
  records: Int!
  """Attributes with at least one value."""
  attributes: Int!
  """Of those, with an active rule or a required flag."""
  measured: Int!
  unmeasured: Int!
  findings: Int!
  unmeasuredAttributes: [DataProfileAttribute!]!
}

type DataProfileAttribute {
  code: String!
  name: String!
  populated: Int!
  usedBy: Int!
}

type DataProfileJob {
  id: ID!
  """QUEUED, RUNNING, SUCCEEDED, FAILED or CANCELLED."""
  status: String!
  createdAt: String
  startedAt: String
  finishedAt: String
  error: String
}

"""One finding of a data profile: something that looks wrong in data no rule measures."""
type DataPattern {
  id: ID!
  key: String!
  """OUTLIER, NEGATIVE, OFF_SHAPE, RARE_VALUE, DATE_RANGE, JUMP, GOES_WITH, MISSING_WITH, NORM or UNMEASURED."""
  kind: String!
  domainCode: String!
  attributeCode: String
  otherAttributeCode: String
  label: String!
  summary: String!
  """The figures behind it, as JSON."""
  evidence: JSON
  """A rule expression (TRUE for a failing record) that would catch it, when one can be written today."""
  expression: String
  records: Int!
  population: Int!
  strength: Float!
  """OPEN, NORMAL or GONE."""
  status: String!
  decidedReason: String
  decidedAt: String
  firstSeenAt: String
  lastSeenAt: String
  """The records involved, the first few."""
  members: [DataPatternMember!]!
}

type DataPatternMember {
  id: ID!
  code: String
  name: String
  value: String
  """The value it is read with: the kind of record, or the earlier value."""
  with: String
}

type DataProfileRequestResult {
  """QUEUED or ALREADY_RUNNING."""
  status: String
  jobRunId: ID
  errors: [MutationError!]!
}

type DataPatternResult {
  key: String
  status: String
  errors: [MutationError!]!
}

type DqPlanValue {
  value: String!
  count: Int!
}

type DqAskResult {
  """The run started, when one was."""
  run: DqAskRun
  """An open review that already covers the records, when that is why nothing started."""
  existing: DqReviewerRun
  errors: [MutationError!]!
}

type DqReviewerResult {
  reviewer: DqReviewer
  errors: [MutationError!]!
}

type DqRuleSuggestionResult {
  suggestion: DqRuleSuggestion
  errors: [MutationError!]!
}

"""A standing definition a workflow agent step can run as. It narrows the step and never widens it."""
type Agent {
  id: ID!
  """Null for a shared agent, offered to every client."""
  clientId: ID
  code: String!
  name: String!
  description: String
  """Who the agent is and how it should judge. Added to the step's instructions."""
  charter: String!
  """The kinds of work it does."""
  activityCodes: [String!]!
  activityNames: [String!]!
  """The domains it may propose changes in. Empty means any."""
  domainCodes: [String!]!
  """The tools it may use, reading and proposing. Empty means whatever the step allows."""
  toolNames: [String!]!
  isActive: Boolean!
  isShared: Boolean!
  canManage: Boolean!
  updatedAt: DateTime
}

input SaveAgentInput {
  """Leave out to create."""
  id: ID
  """Leave out for a shared agent."""
  clientId: ID
  code: String!
  name: String!
  description: String
  charter: String
  activityCodes: [String!]
  domainCodes: [String!]
  toolNames: [String!]
  isActive: Boolean
}

type SaveAgentResult {
  agent: Agent
  errors: [MutationError!]!
}

"""How people decided one agent's changes made with one tool."""
type AgentToolRecord {
  tool: String!
  """Changes people decided. Changes a grant approved are not counted."""
  decided: Int!
  """Approved as the agent proposed them."""
  approved: Int!
  """Approved after the reviewer changed what they set."""
  edited: Int!
  rejected: Int!
  """Approved by the agent's autonomy grant, without a person."""
  byGrant: Int!
  """approved / decided, from 0 to 1. Null when nothing was decided."""
  approvalRate: Float
  lastRejectedAt: DateTime
  """Whether a confident change with this tool meets the grant's thresholds (or the defaults: 20 decided, 95% approved as proposed, 90 days)."""
  earned: Boolean!
  """Why it is or is not earned, in a sentence."""
  earnedReason: String
}

type AgentTrackTotals {
  decided: Int!
  approved: Int!
  edited: Int!
  rejected: Int!
  byGrant: Int!
  reviews: Int!
}

"""A change people rejected or corrected. The agent is told about these before its next run."""
type AgentCorrection {
  reviewId: ID!
  runId: ID!
  decidedAt: DateTime
  tool: String!
  target: String!
  summary: String!
  """EDITED or REJECTED."""
  outcome: String!
  note: String
  decidedByName: String
}

type AgentAutonomyGrant {
  id: ID!
  clientId: ID!
  agentCode: String!
  """The kinds of change the agent may make without a person, by tool."""
  toolNames: [String!]!
  minDecisions: Int!
  minApprovalRate: Float!
  windowDays: Int!
  """The most changes one review may hold and still be approved by the grant."""
  maxChanges: Int!
  note: String
  grantedBy: ID!
  grantedByName: String
  grantedAt: DateTime!
  revokedAt: DateTime
  revokeReason: String
  """Why the grant approves nothing right now, such as its maker losing a permission. Null when it can."""
  blocker: String
}

type AgentTrackRecord {
  clientId: ID!
  agentCode: String!
  days: Int!
  tools: [AgentToolRecord!]!
  totals: AgentTrackTotals!
  recentCorrections: [AgentCorrection!]!
  grant: AgentAutonomyGrant
  """Whether the caller may grant autonomy here: they manage agents, review, and change records."""
  canGrant: Boolean!
}

input GrantAgentAutonomyInput {
  clientId: ID!
  agentCode: String!
  toolNames: [String!]!
  """Default 20."""
  minDecisions: Int
  """From 0.5 to 1. Default 0.95."""
  minApprovalRate: Float
  """Default 90."""
  windowDays: Int
  """Default 25."""
  maxChanges: Int
  note: String
}

type AgentAutonomyResult {
  grant: AgentAutonomyGrant
  errors: [MutationError!]!
}

"""
A person's universe: the records they follow, the records and domains they are
responsible for, and the records under those. It narrows what they are shown.
It grants nothing and routes nothing.
"""
type MyUniverse {
  """False when the caller follows no record and is responsible for nothing. There is then nothing to narrow to."""
  hasAny: Boolean!
  """Records followed."""
  followed: Int!
  """Records the caller is responsible for, as themselves or through a role."""
  responsibleRecords: Int!
  """Domains the caller is responsible for."""
  responsibleDomains: [String!]!
  """The open reviews that are the caller's business: assigned to them, or changing something in their universe."""
  reviewIds: [ID!]!
}

type AgentsAtWork {
  agents: [AgentStatus!]!
  work: [AgentWork!]!
  """Runs that finished in the last day, newest first, with what each produced."""
  finished: [FinishedWork!]!
  """Runs with a step running or queued."""
  running: Int!
  """Runs waiting on a person."""
  waiting: Int!
}

type AgentStatus {
  code: String!
  name: String!
  description: String
  """working, queued, waiting (its proposals are with a person), or idle."""
  state: String!
  runs: Int!
}

"""A workflow run that has finished, with what it produced."""
type FinishedWork {
  runId: ID!
  workflowName: String!
  """done or failed."""
  outcome: String!
  """What the person asked for, when the run was handed a typed request."""
  request: String
  agentName: String
  """The agent's own account of what it found and did. For a failed run, why it failed."""
  result: String!
  """What came of any changes it proposed. Null when it proposed none."""
  changes: String
  finishedAt: DateTime
}

"""One workflow run in flight."""
type AgentWork {
  runId: ID!
  workflowName: String!
  """working, queued, or waiting (on a person)."""
  state: String!
  agentCode: String
  """The named agent, or the agent step's label. Null when no agent step is involved."""
  agentName: String
  stepLabel: String!
  detail: String!
  """0 to 100: steps finished, plus how far through its rounds a running agent is."""
  percent: Int!
  stepsDone: Int!
  stepsTotal: Int!
  startedAt: DateTime
}

input ReassignWorkflowReviewInput {
  reviewId: ID!
  """User ids."""
  people: [ID!]
  """Role codes."""
  roles: [String!]
  note: String
}

type WorkflowRun {
  id: ID!
  clientId: ID!
  workflowId: ID!
  workflowName: String
  version: Int!
  """QUEUED, RUNNING, WAITING (for a person), SUCCEEDED, FAILED, or CANCELLED."""
  status: String!
  input: JSON!
  """Each finished step's output, by step id."""
  context: JSON!
  currentNode: String
  errorMessage: String
  startedBy: ID
  openReviews: Int!
  canRun: Boolean!
  canReview: Boolean!
  """Whether the caller manages this client's workflows, and so can reassign any of its reviews."""
  canManage: Boolean!
  createdAt: DateTime!
  startedAt: DateTime
  finishedAt: DateTime
  """The graph of the version this run is on. Null in a list."""
  graph: JSON
  steps: JSON!
  """The audit log, oldest first."""
  events: JSON!
  reviews: [WorkflowReview!]!
}

input SaveWorkflowInput {
  """Leave out to create a workflow."""
  id: ID
  """True for a shared workflow (tenant admins only). Otherwise it belongs to the caller's client."""
  shared: Boolean
  code: String
  name: String!
  description: String
  graph: JSON!
  changeNote: String
}

input DecideWorkflowReviewInput {
  reviewId: ID!
  """APPROVED or REJECTED."""
  outcome: String!
  """{ items: { <change id>: { decision: APPROVE | REJECT, answers, args, note } }, note }"""
  decision: JSON
}

type WorkflowResult {
  workflow: Workflow
  errors: [MutationError!]!
}

type WorkflowRunResult {
  run: WorkflowRun
  errors: [MutationError!]!
}

type WorkflowReviewResult {
  review: WorkflowReview
  errors: [MutationError!]!
}

# Feeds: connections, feeds and the received-file ledger (see packages/worker/src/feeds.ts)

type FeedConnection {
  id: ID!
  clientId: ID!
  connectionCode: String!
  connectionName: String!
  """STORAGE (a folder in the feed inbox), HTTP (an https address), SFTP (a folder on an SFTP server), or EMAIL (attachments sent to the connection's own address)."""
  kind: String!
  """Settings that are safe to show. Never a credential."""
  config: JSON!
  hasSecret: Boolean!
  isActive: Boolean!
  lastCheckedAt: DateTime
  lastCheckOk: Boolean
  lastCheckMessage: String
  """STORAGE only: where to put files, as bucket/folder."""
  inboxPath: String
  """EMAIL only, and only for people who manage feeds: the address to send files to. Null when INBOUND_EMAIL_DOMAIN is not set, or for anyone else."""
  inboundAddress: String
}

"""An email sent to an EMAIL connection, and what screening decided."""
type InboundMessage {
  id: ID!
  connectionId: ID!
  connectionName: String
  envelopeFrom: String
  headerFrom: String
  subject: String
  sizeBytes: Float
  """RECEIVING, RECEIVED (waiting to be screened), ACCEPTED, QUARANTINED (a person can release or discard it), REJECTED, or DISCARDED."""
  status: String!
  """Why it was quarantined or rejected, or what was set aside."""
  reason: String
  """What the authentication check found: { dkim, dkimAligned, dmarc, spf }."""
  auth: JSON
  """One entry per attachment: { name, size, mediaType, taken, reason }."""
  attachments: JSON!
  receivedAt: DateTime!
  screenedAt: DateTime
  releasedAt: DateTime
  discardedAt: DateTime
}

type Feed {
  id: ID!
  clientId: ID!
  connectionId: ID!
  connectionName: String!
  connectionKind: String!
  feedCode: String!
  feedName: String!
  path: String!
  filePattern: String!
  mapCode: String!
  sourceCode: String
  isActive: Boolean!
  """When the feed is polled. Null when it is only polled on request."""
  pollCron: String
  pollTimezone: String
  nextPollAt: DateTime
  """When a file is expected. Null when the feed has no deadline."""
  expectedCron: String
  expectedTimezone: String!
  graceMinutes: Int!
  lastPolledAt: DateTime
  lastReceivedAt: DateTime
  lastFileName: String
  lastFileStatus: String
  lastFileMessage: String
}

type ReceivedFile {
  id: ID!
  feedId: ID!
  feedName: String
  fileName: String!
  remoteRef: String
  sizeBytes: Float
  sha256: String!
  """LOADING, LOADED, NEEDS_REVIEW, or FAILED."""
  status: String!
  attempts: Int!
  """The file in Load data, when it was stored there."""
  importInstanceId: ID
  rowsCreated: Int
  rowsMatched: Int
  message: String
  receivedAt: DateTime!
  lastSeenAt: DateTime!
  finishedAt: DateTime
}

type FeedMapOption {
  mapCode: String!
  mapName: String!
}

input SaveFeedConnectionInput {
  id: ID
  connectionCode: String
  connectionName: String!
  kind: String!
  config: JSON
  """Leave out to keep the stored credential. An empty string removes it."""
  secret: String
  isActive: Boolean
}

input SaveFeedInput {
  id: ID
  connectionId: ID!
  feedCode: String
  feedName: String!
  path: String
  filePattern: String
  mapCode: String!
  sourceCode: String
  isActive: Boolean
  """Five-field cron for polling. Leave out to poll only on request."""
  pollCron: String
  pollTimezone: String
  """Five-field cron for when a file is expected. Leave out for no deadline."""
  expectedCron: String
  expectedTimezone: String
  graceMinutes: Int
}

type FeedConnectionResult {
  connection: FeedConnection
  errors: [MutationError!]!
}

type FeedResult {
  feed: Feed
  errors: [MutationError!]!
}

type AssistantSettings {
  enabled: Boolean!
  preset: String!
  timezone: String!
  morningHour: Int!
  nextDeliveryAt: DateTime
  followCount: Int!
  """Who the brief is written for: a code from briefPersonas."""
  briefPersona: String!
  """Where the persona came from: PERSON (chosen), ROLE, CLIENT or DEFAULT."""
  briefPersonaSource: String!
  """The role whose default applies, when the source is ROLE."""
  briefPersonaRole: String
  """How far back the brief looks, in days, when the person chose; null is the persona's default."""
  briefWindowDays: Int
}

"""A persona the caller's client offers for the brief."""
type BriefPersonaOption {
  code: String!
  name: String!
  """Who it is for, in a phrase."""
  audience: String!
  description: String!
  """How far back it looks by default, in days."""
  windowDays: Int!
  """SHIPPED (the platform's), REPLACED (the client's version of a shipped one) or ADDED (the client's own)."""
  origin: String!
}

"""A focus area of the caller's brief: what it compares, and when a move counts."""
type BriefFocusArea {
  code: String!
  name: String!
  description: String!
  enabled: Boolean!
  """Always a card, even when nothing material moved."""
  pinned: Boolean!
  """A move this large, in percent, is material."""
  minChangePct: Float!
  """For rates, shares and multiples: a move of this many points is material."""
  minChangePoints: Float!
  defaultMinChangePct: Float!
  defaultMinChangePoints: Float!
  """Surface tabs compared: fund surface and CLO surface keys."""
  surfaceTabs: [String!]!
  """Field sections whose changes count."""
  sections: [String!]!
  """Whether the persona turns it on, rather than the caller."""
  fromPersona: Boolean!
}

input BriefFocusInput {
  code: String!
  enabled: Boolean!
  pinned: Boolean!
  minChangePct: Float
  minChangePoints: Float
}

type SaveBriefFocusResult {
  areas: [BriefFocusArea!]
  errors: [MutationError!]!
}

type AssistantFollow {
  id: ID!
  subjectType: String!
  subjectId: ID
  subjectCode: String
  label: String!
  delivery: String!
  """For a record: also the records under it, such as a fund's positions."""
  includeChildren: Boolean!
  createdAt: DateTime
}

input SaveAssistantSettingsInput {
  enabled: Boolean!
  preset: String!
  timezone: String!
  morningHour: Int!
}

input SaveAssistantFollowInput {
  subjectType: String!
  subjectId: ID
  subjectCode: String
  delivery: String!
}

type SaveAssistantSettingsResult {
  settings: AssistantSettings
  errors: [MutationError!]!
}

type SaveAssistantFollowResult {
  follow: AssistantFollow
  errors: [MutationError!]!
}

type HomeLayout {
  """Null when the session sees no client or several; the page then shows defaults and cannot save."""
  clientId: ID
  canSave: Boolean!
  """Module codes the caller hid. Null means the default for their role."""
  hiddenModules: [String!]
  """Place keys the caller pinned, in order. Null means every place they can open."""
  pinnedPlaces: [String!]
  """The caller's own widgets, in order. Null means their role profile's template, else the built-in default."""
  widgets: [HomeWidget!]
  """The template set for one of the caller's role profiles, when one is."""
  template: HomeWidgetTemplate
  """Whether the caller may set role profile templates (role.manage)."""
  canEditTemplates: Boolean!
  updatedAt: DateTime
}

"""One widget on the home page."""
type HomeWidget {
  """Unique within the list, so the same kind can be added twice with different scopes."""
  id: String!
  """The kind of widget, such as brief, needs-you or funds."""
  widget: String!
  """S, M or L."""
  size: String!
  """A view scope pinned to this widget (a scope id, ALL or MY_FOLLOWS). Null follows the top bar's scope."""
  scope: String
  """For a widget of kind custom: the id of the design it draws."""
  design: ID
}

input HomeWidgetInput {
  id: String!
  widget: String!
  size: String!
  scope: String
  design: ID
}

"""A home widget designed in words: what it shows, how it looks and where its figures come from. Data, never code."""
type HomeWidgetDesign {
  id: ID!
  """MINE, CLIENT_TEMPLATE or SHARED_TEMPLATE."""
  kind: String!
  code: String
  name: String!
  description: String
  """The design (packages/graphql/src/lib/home-widget-designs.ts)."""
  spec: JSON!
  """The connector tools and website hosts the person allowed it to read."""
  allowedSources: JSON!
  allowedAt: DateTime
  """Set when the person asked for it on their home: the page adds it there, at this size, when Home next opens."""
  homeSize: String
  canEdit: Boolean!
  updatedAt: DateTime
}

input SaveHomeWidgetDesignInput {
  id: ID
  name: String!
  description: String
  spec: JSON!
  allowedSources: JSON
  asTemplate: Boolean
  """S, M or L: put the caller's own design on their home at this size."""
  homeSize: String
}

type SaveHomeWidgetDesignResult {
  design: HomeWidgetDesign
  errors: [MutationError!]!
}

"""The home widgets one role profile opens with in the client."""
type HomeWidgetTemplate {
  roleId: ID!
  roleCode: String
  roleName: String!
  """Null when no template is set for the profile."""
  widgets: [HomeWidget!]
  updatedAt: DateTime
}

type SaveHomeWidgetTemplateResult {
  template: HomeWidgetTemplate
  errors: [MutationError!]!
}

input SaveHomeLayoutInput {
  hiddenModules: [String!]
  pinnedPlaces: [String!]
}

type SaveHomeLayoutResult {
  layout: HomeLayout
  errors: [MutationError!]!
}

type HomeActivityItem {
  id: ID!
  kind: String!
  subjectType: String!
  subjectId: ID
  subjectCode: String
  summary: String!
  occurredAt: DateTime!
  """The follow that matched this change."""
  followLabel: String!
  """DIGEST or IMMEDIATE."""
  delivery: String!
}

type HomeFollow {
  id: ID!
  """KIND, ENTITY, or FEED."""
  subjectType: String!
  subjectId: ID
  subjectCode: String
  label: String!
  delivery: String!
  """The record's domain, when it is a record the caller can read."""
  domainCode: String
  lastSummary: String
  lastAt: DateTime
}

type HomeBrief {
  """False when the session sees no single client."""
  available: Boolean!
  enabled: Boolean!
  preset: String!
  nextDeliveryAt: DateTime
  conversationId: ID
  """The latest brief the assistant wrote, as markdown. Alerts written after it do not replace it."""
  content: String
  deliveredAt: DateTime
  followCount: Int!
}

# Document content: the words of a document in tagged, searchable sections (see docs/DOCUMENTS.md)

type DocumentType {
  id: ID!
  """Null for a type every client can use."""
  clientId: ID
  typeCode: String!
  typeName: String!
  description: String
  isActive: Boolean!
  documentCount: Int!
  publishedTemplateId: ID
  publishedTemplateVersion: Int
}

type DocumentTemplateSection {
  code: String!
  title: String!
  """Null for a top section. A template has two levels."""
  parentCode: String
  """Other headings that mean this section."""
  aliases: [String!]!
  """Tags every chunk under this section carries."""
  tags: [String!]!
  guidance: String!
  required: Boolean!
  order: Int!
  """How many of the source documents had this section."""
  seenIn: Int!
}

type DocumentTemplateTopic {
  code: String!
  title: String!
  """What belongs under the topic. A search question is compared with it."""
  description: String!
}

type DocumentTemplate {
  id: ID!
  clientId: ID
  typeId: ID!
  typeCode: String
  typeName: String
  version: Int!
  """DRAFT, PUBLISHED or RETIRED. Only a draft can be changed."""
  status: String!
  sections: [DocumentTemplateSection!]!
  """The subjects documents of this type cover, such as lenders or pricing."""
  topics: [DocumentTemplateTopic!]!
  sourceDocumentIds: [ID!]!
  notes: String
  createdAt: DateTime!
  updatedAt: DateTime!
  publishedAt: DateTime
}

type DocumentEntityLink {
  entityId: ID!
  entityName: String!
  entityCode: String
  domainCode: String
  """What the record is to the document: BORROWER, LENDER, FUND, SUBJECT."""
  role: String!
}

type DocumentSection {
  id: ID!
  seq: Int!
  parentSeq: Int
  level: Int!
  number: String
  heading: String!
  charStart: Int!
  charEnd: Int!
  templateSectionCode: String
  """EXACT, ALIAS, SIMILAR, EMBEDDING or MANUAL. MANUAL is a choice made by a person and survives tagging again."""
  matchMethod: String
  matchScore: Float
  chunkCount: Int!
}

type Document {
  id: ID!
  clientId: ID!
  typeId: ID!
  typeCode: String!
  typeName: String!
  templateId: ID
  templateVersion: Int
  title: String!
  fileName: String!
  mediaType: String
  sizeBytes: Float
  """RECEIVED, PROCESSING, READY or FAILED."""
  status: String!
  """While processing: READING, TAGGING or EMBEDDING."""
  stage: String
  message: String
  documentDate: Date
  tags: [String!]!
  format: String
  pageCount: Int
  charCount: Int!
  chunkCount: Int!
  embeddedCount: Int!
  embeddingModel: String
  createdAt: DateTime!
  processedAt: DateTime
  entities: [DocumentEntityLink!]!
  """Only on a single document, not in a list."""
  sections: [DocumentSection!]!
}

type DocumentChunk {
  id: ID!
  documentId: ID!
  sectionId: ID
  seq: Int!
  """CLAUSE, DEFINITION, TABLE or FRONT."""
  kind: String!
  """The exact words of the document."""
  text: String!
  charStart: Int!
  charEnd: Int!
  page: Int
  clause: String
  locator: JSON!
  tags: [String!]!
  embedded: Boolean!
  """Mostly names and numbers: a table, a signature block, a list."""
  thin: Boolean!
  """What the passage holds. Written by a model or a person, never the words of the document."""
  summary: String
  """Topic codes from the template."""
  topics: [String!]!
  """MODEL or MANUAL. Null when nobody has described the passage."""
  refinedBy: String
}

type DocumentText {
  start: Int!
  """The length of the whole document."""
  length: Int!
  text: String!
}

type DocumentTag {
  tag: String!
  chunks: Int!
}

type DocumentSearchEntity {
  entityId: ID!
  entityName: String!
  role: String!
}

type DocumentSearchHit {
  chunkId: ID!
  documentId: ID!
  documentTitle: String!
  documentDate: Date
  typeCode: String!
  typeName: String!
  sectionId: ID
  sectionNumber: String
  sectionHeading: String
  parentHeading: String
  templateSectionCode: String
  kind: String!
  """The exact words of the document, to quote as the citation."""
  text: String!
  """What the passage holds, where its own words say little. Not the words of the document."""
  summary: String
  """The topic or section that brought the passage forward: topic:LENDERS, section:NEGATIVE_COVENANTS."""
  routedBy: String
  charStart: Int!
  charEnd: Int!
  page: Int
  clause: String
  locator: JSON!
  tags: [String!]!
  score: Float!
  similarity: Float
  """How well the passage answers the question, from 0 to 1, when the second ranking pass ran."""
  relevance: Float
  """MEANING, WORDS, BOTH, or TOPIC when only the routing found it."""
  foundBy: String!
  entities: [DocumentSearchEntity!]!
}

type DocumentSearchResult {
  hits: [DocumentSearchHit!]!
  """False when only the words were searched."""
  byMeaning: Boolean!
  """True when the candidates were ranked again by a model that reads each against the question."""
  reranked: Boolean!
  note: String
}

input SaveDocumentTypeInput {
  id: ID
  typeCode: String
  typeName: String!
  description: String
  isActive: Boolean
}

input DocumentTemplateSectionInput {
  code: String!
  title: String!
  parentCode: String
  aliases: [String!]
  tags: [String!]
  guidance: String
  required: Boolean
  order: Int
  seenIn: Int
}

input DocumentTemplateTopicInput {
  code: String
  title: String!
  description: String
}

input SaveDocumentTemplateInput {
  """Omit to start a new draft for typeId."""
  id: ID
  typeId: ID
  sections: [DocumentTemplateSectionInput!]!
  """Omit to leave the topics as they are."""
  topics: [DocumentTemplateTopicInput!]
  notes: String
  sourceDocumentIds: [ID!]
}

input DocumentEntityLinkInput {
  entityId: ID!
  role: String
}

input UpdateDocumentInput {
  id: ID!
  title: String
  typeId: ID
  """An empty string clears the date."""
  documentDate: String
  tags: [String!]
  """Replaces every link. Omit to leave them."""
  entities: [DocumentEntityLinkInput!]
}

type DocumentTypeResult {
  type: DocumentType
  errors: [MutationError!]!
}

type DocumentTemplateResult {
  template: DocumentTemplate
  errors: [MutationError!]!
}

type PublishDocumentTemplateResult {
  template: DocumentTemplate
  """Documents of the type tagged against the new version."""
  tagged: Int!
  failed: Int!
  """Topics and sections a search can now be routed by. Zero when no embedding key is set."""
  routes: Int!
  errors: [MutationError!]!
}

type DocumentResult {
  document: Document
  errors: [MutationError!]!
}

"""What a type of document is read into and scored on. definition: { domains, fields, pillars, criteria, hardCaps, leakage, autoAnalyze, instructions }."""
type DocumentFramework {
  id: ID!
  clientId: ID
  typeId: ID!
  typeCode: String
  typeName: String
  code: String!
  name: String!
  version: Int!
  """DRAFT, PUBLISHED or RETIRED."""
  status: String!
  definition: JSON!
  notes: String
  """What stops the framework from being published. Empty when it is sound."""
  problems: [String!]!
  createdAt: DateTime!
  publishedAt: DateTime
  retiredAt: DateTime
}

"""The house standard a type's documents are held to. definition: { targets: { criterion: tier }, settings: { tierShares, riskBands, leakageBands, materialShortfall, materialChange } }."""
type DocumentPlaybook {
  id: ID!
  clientId: ID
  typeId: ID!
  typeCode: String
  typeName: String
  name: String!
  version: Int!
  status: String!
  definition: JSON!
  notes: String
  problems: [String!]!
  createdAt: DateTime!
  publishedAt: DateTime
  retiredAt: DateTime
}

type DocumentFamilyMember {
  documentId: ID!
  title: String!
  documentDate: Date
  """ORIGINAL, AMENDED_AND_RESTATED, AMENDMENT, SIDE_LETTER, FEE_LETTER, COMMITMENT_LETTER, INTERCREDITOR, TERM_SHEET, DRAFT or OTHER."""
  role: String!
  roleLabel: String!
  """FULL (a whole text in force), OVERLAY (changes what it addresses) or VERSION (a draft, not in force)."""
  effect: String!
  label: String
  seq: Int!
  effectiveDate: Date
  addedAt: DateTime!
  """The current reading at the Known date, if any."""
  readAt: DateTime
  """QUEUED, RUNNING, READY or FAILED: the latest reading, whatever the Known date."""
  readingStatus: String
  readingMessage: String
}

type DocumentFamily {
  id: ID!
  clientId: ID!
  typeId: ID!
  typeCode: String
  title: String!
  notes: String
  createdAt: DateTime!
  members: [DocumentFamilyMember!]!
}

input SaveDocumentFrameworkInput {
  id: ID
  typeId: ID
  """True for a shared draft (tenant admins only)."""
  shared: Boolean
  name: String
  definition: JSON!
  notes: String
}

input SaveDocumentPlaybookInput {
  id: ID
  typeId: ID
  shared: Boolean
  name: String
  definition: JSON!
  notes: String
}

input SaveDocumentFamilyInput {
  id: ID
  typeId: ID
  title: String!
  notes: String
}

input SetDocumentFamilyMemberInput {
  familyId: ID!
  documentId: ID!
  role: String!
  label: String
  seq: Int
  effectiveDate: Date
}

type DocumentFrameworkResult {
  framework: DocumentFramework
  errors: [MutationError!]!
}

type DocumentPlaybookResult {
  playbook: DocumentPlaybook
  errors: [MutationError!]!
}

type DocumentFamilyResult {
  family: DocumentFamily
  errors: [MutationError!]!
}

type DraftClauseResult {
  """The draft queued: { id, criterion, targetTier, status, precedents }."""
  draft: JSON
  errors: [MutationError!]!
}

input SaveClauseLibraryEntryInput {
  id: ID
  typeId: ID!
  """True for a shared clause (tenant admins only)."""
  shared: Boolean
  criterion: String!
  """STRONG, MARKET or WEAK."""
  tier: String!
  title: String!
  text: String!
  """What the clause sets in the framework's fields, e.g. { "serta_blocker": "ALL_LENDERS_FULL" }."""
  fields: JSON
  """MODEL_CLAUSE or PUBLIC_FILING."""
  sourceKind: String
  sourceName: String
  sourceUrl: String
  sourceDate: Date
  section: String
  notes: String
}

type ClauseLibraryResult {
  clause: JSON
  errors: [MutationError!]!
}

type AnalyzeDocumentResult {
  """The reading queued, or the one already open: { id, status, mode, framework_version }."""
  extraction: JSON
  errors: [MutationError!]!
}


"""A support request as listed: what it is about and where it stands."""
type SupportRequestSummary {
  id: ID!
  ref: String!
  clientId: ID!
  clientName: String!
  title: String!
  """QUESTION, PROBLEM, DATA or REQUEST."""
  kind: String!
  """OPEN, IN_PROGRESS, ANSWERED, WAITING_ON_CLIENT, FIX_IN_PROGRESS, RESOLVED or CLOSED."""
  status: String!
  """LOW, NORMAL, HIGH or URGENT."""
  priority: String!
  requestedBy: String
  mine: Boolean!
  createdAt: DateTime
  lastMessageAt: DateTime
  messageCount: Int!
  unread: Boolean!
  prUrl: String
}

"""One support request with its conversation and files."""
type SupportRequest {
  id: ID!
  ref: String!
  clientId: ID!
  clientName: String!
  title: String!
  body: String!
  kind: String!
  status: String!
  priority: String!
  requestedBy: String
  mine: Boolean!
  """The page, tab and dates the person was on when they asked."""
  pagePath: String
  pageTab: String
  asOfDate: Date
  knowledgeDate: DateTime
  prUrl: String
  createdAt: DateTime
  lastMessageAt: DateTime
  messageCount: Int!
  unread: Boolean!
  """True when the caller is platform staff for this request's client."""
  isStaff: Boolean!
  canReply: Boolean!
  messages: [SupportMessage!]!
  attachments: [SupportAttachment!]!
}

type SupportMessage {
  id: ID!
  """PERSON (someone in the client), STAFF (platform support) or AGENT."""
  authorKind: String!
  authorName: String
  mine: Boolean!
  body: String!
  createdAt: DateTime
}

type SupportAttachment {
  id: ID!
  messageId: ID
  """Where the file is in the support bucket: <client id>/<request id>/<file>."""
  storagePath: String!
  fileName: String!
  contentType: String
  sizeBytes: Float
  uploadedBy: String
  createdAt: DateTime
}

input CreateSupportRequestInput {
  title: String!
  body: String
  kind: String
  priority: String
  """Needed only for a person in more than one client."""
  clientId: ID
  pagePath: String
  pageTab: String
  asOfDate: Date
  knowledgeDate: DateTime
}

"""The outcome of an Accounting change. data carries what the database returned (a run id, the lock)."""
type AccountingResult {
  ok: Boolean!
  data: JSON
  errors: [MutationError!]!
}

type CreateSupportRequestResult {
  id: ID
  ref: String
  errors: [MutationError!]!
}

type SupportWriteResult {
  id: ID
  errors: [MutationError!]!
}
`;

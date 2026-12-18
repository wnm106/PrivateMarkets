/**
 * Data patterns: the findings of the latest data profile (docs/DATA_PATTERNS.md), read once
 * and shared by the review plan, the Patterns tab on Data quality, and the assistant.
 * The tab builder here has no React, so the page and the assistant tell the same story.
 */

type Row = Record<string, any>;

export interface PatternFinding {
  id: string;
  key: string;
  kind: string;
  domainCode: string;
  attributeCode: string | null;
  otherAttributeCode: string | null;
  label: string;
  summary: string;
  evidence: Record<string, any>;
  expression: string | null;
  records: number;
  population: number;
  strength: number;
  fingerprint: string;
  status: 'OPEN' | 'NORMAL' | 'GONE';
  decidedReason: string | null;
  decidedAt: string | null;
  firstSeenAt: string | null;
  lastSeenAt: string | null;
  members: Array<{ id: string; code: string | null; name: string | null; value: string | null; with?: string | null }>;
}

export interface PatternCoverage {
  domainCode: string;
  records: number;
  attributes: number;
  measured: number;
  unmeasured: number;
  findings: number;
  unmeasuredAttributes: Array<{ code: string; name: string; populated: number; usedBy: number }>;
}

export interface PatternRun {
  id: string;
  asOf: string;
  knowledge: string;
  compareTo: string | null;
  finishedAt: string;
  recordTypes: number;
  attributes: number;
  records: number;
  valuesRead: number;
  findings: number;
  coverage: PatternCoverage[];
  notes: string[];
}

export interface PatternJob {
  id: string;
  status: string;
  createdAt: string | null;
  startedAt: string | null;
  finishedAt: string | null;
  error: string | null;
}

export interface PatternState {
  /** False when the database has no data profile yet (the migration is not applied). */
  available: boolean;
  run: PatternRun | null;
  job: PatternJob | null;
  findings: PatternFinding[];
}

function isMissingFunction(error: { code?: string } | null | undefined): boolean {
  return error?.code === 'PGRST202' || error?.code === '42883';
}

function mapFinding(row: Row): PatternFinding {
  return {
    id: String(row.id || ''),
    key: String(row.key || '').toUpperCase(),
    kind: String(row.kind || '').toUpperCase(),
    domainCode: String(row.domainCode || '').toUpperCase(),
    attributeCode: row.attributeCode ? String(row.attributeCode) : null,
    otherAttributeCode: row.otherAttributeCode ? String(row.otherAttributeCode) : null,
    label: String(row.label || row.key || ''),
    summary: String(row.summary || ''),
    evidence: row.evidence && typeof row.evidence === 'object' ? row.evidence : {},
    expression: row.expression ? String(row.expression) : null,
    records: Number(row.records) || 0,
    population: Number(row.population) || 0,
    strength: Number(row.strength) || 0,
    fingerprint: String(row.fingerprint || ''),
    status: (['OPEN', 'NORMAL', 'GONE'].includes(String(row.status)) ? row.status : 'OPEN') as PatternFinding['status'],
    decidedReason: row.decidedReason ?? null,
    decidedAt: row.decidedAt ?? null,
    firstSeenAt: row.firstSeenAt ?? null,
    lastSeenAt: row.lastSeenAt ?? null,
    members: (Array.isArray(row.members) ? row.members : []).map((member: Row) => ({
      id: String(member.id || ''),
      code: member.code ?? null,
      name: member.name ?? null,
      value: member.value === null || member.value === undefined ? null : String(member.value),
      ...(member.with !== undefined ? { with: member.with === null ? null : String(member.with) } : {}),
    })),
  };
}

function mapRun(row: Row | null | undefined): PatternRun | null {
  if (!row || !row.id) return null;
  return {
    id: String(row.id),
    asOf: String(row.asOf || ''),
    knowledge: String(row.knowledge || ''),
    compareTo: row.compareTo ?? null,
    finishedAt: String(row.finishedAt || ''),
    recordTypes: Number(row.recordTypes) || 0,
    attributes: Number(row.attributes) || 0,
    records: Number(row.records) || 0,
    valuesRead: Number(row.valuesRead) || 0,
    findings: Number(row.findings) || 0,
    coverage: Array.isArray(row.coverage) ? (row.coverage as PatternCoverage[]) : [],
    notes: Array.isArray(row.notes) ? row.notes.map(String) : [],
  };
}

/** The latest profile and its findings with the given status (OPEN by default; ALL for every one). */
export async function readPatterns(supabase: any, options: { status?: string; withMembers?: boolean } = {}): Promise<PatternState> {
  const { data, error } = await supabase.rpc('dq_profile_findings', {
    p_status: options.status || 'OPEN',
    p_client_id: null,
    p_with_members: options.withMembers === true,
  });
  if (error) {
    if (isMissingFunction(error)) return { available: false, run: null, job: null, findings: [] };
    // No single client open (an admin across clients): no profile to show.
    if (error.code === '22023') return { available: true, run: null, job: null, findings: [] };
    throw error;
  }
  const body = (data || {}) as Row;
  const job = body.job && body.job.id ? {
    id: String(body.job.id), status: String(body.job.status || ''), createdAt: body.job.createdAt ?? null, startedAt: body.job.startedAt ?? null, finishedAt: body.job.finishedAt ?? null, error: body.job.error ?? null,
  } : null;
  return { available: true, run: mapRun(body.run), job, findings: (Array.isArray(body.findings) ? body.findings : []).map(mapFinding) };
}

/** What each kind of finding means, in a reader's words. The tab and the guide say it the same way. */
export const PATTERN_KIND_WORDS: Record<string, string> = {
  OUTLIER: 'Far outside the usual range',
  NEGATIVE: 'Negative where values are not',
  OFF_SHAPE: 'Off the usual format',
  RARE_VALUE: 'A value seen only once',
  DATE_RANGE: 'Dates out of range',
  JUMP: 'Moved far more than usual',
  GOES_WITH: 'A value that belongs to another kind',
  MISSING_WITH: 'Missing where its kind has it',
  NORM: 'Breaks an industry norm',
  UNMEASURED: 'No rule, and something reads it',
};

export function kindWords(kind: string): string {
  return PATTERN_KIND_WORDS[String(kind || '').toUpperCase()] || kind;
}

/** The tree beside the panel: record type, then attribute (or norm), with the findings under each. */
export interface PatternTreeNode {
  id: string;
  label: string;
  /** For a type: its findings. For an attribute: its findings. */
  findings: PatternFinding[];
  children: PatternTreeNode[];
}

export function patternTree(findings: readonly PatternFinding[], coverage: readonly PatternCoverage[] = []): PatternTreeNode[] {
  const byType = new Map<string, PatternFinding[]>();
  for (const finding of findings) byType.set(finding.domainCode, [...(byType.get(finding.domainCode) || []), finding]);
  // Types with unmeasured attributes but no finding still appear: coverage is part of the story.
  for (const row of coverage) if (!byType.has(row.domainCode) && row.unmeasured > 0) byType.set(row.domainCode, []);
  return [...byType.entries()]
    .sort((a, b) => b[1].length - a[1].length || a[0].localeCompare(b[0]))
    .map(([domainCode, list]) => {
      const byAttribute = new Map<string, PatternFinding[]>();
      for (const finding of list) {
        const key = finding.kind === 'NORM' ? `NORM:${finding.key}` : finding.attributeCode || finding.key;
        byAttribute.set(key, [...(byAttribute.get(key) || []), finding]);
      }
      return {
        id: domainCode,
        label: domainCode,
        findings: list,
        children: [...byAttribute.entries()]
          .sort((a, b) => Math.max(...b[1].map((f) => f.strength)) - Math.max(...a[1].map((f) => f.strength)) || a[0].localeCompare(b[0]))
          .map(([key, items]) => ({ id: `${domainCode}/${key}`, label: items[0].kind === 'NORM' ? items[0].label : items[0].attributeCode || key, findings: items, children: [] })),
      };
    });
}

/** The figures the tab heads with. */
export function patternCounts(state: PatternState) {
  const coverage = state.run?.coverage || [];
  const attributes = coverage.reduce((sum, row) => sum + row.attributes, 0);
  const measured = coverage.reduce((sum, row) => sum + row.measured, 0);
  const open = state.findings.filter((finding) => finding.status === 'OPEN');
  return {
    open: open.length,
    records: open.reduce((sum, finding) => sum + (finding.kind === 'UNMEASURED' ? 0 : finding.records), 0),
    withRule: open.filter((finding) => finding.expression).length,
    attributes,
    measured,
    unmeasured: attributes - measured,
    measuredShare: attributes > 0 ? measured / attributes : null,
  };
}

export const PATTERNS_TAB_INFO = {
  label: 'Patterns',
  purpose: "What looks wrong in data no rule measures yet: every attribute of every record type is profiled as of the person's dates, and each finding is a pattern the reviewer can turn into a rule, fix, or mark normal for this data.",
  howToRead:
    'A finding is not a rule failure: no rule checks the values yet. Kinds: far outside the usual range (beyond three interquartile ranges, on a log scale for amounts), negative where values are not, off the usual format, a value seen only once that reads like a usual one, dates out of range, moved far more than usual since the quarter before, a value that belongs to another kind of record (a fixed-rate security with a floating spread), missing where its kind has it, breaks an industry norm (shared norms by asset class), and no rule while a compliance test, calculation or report reads it. strength (0 to 100) is how sure the pattern is, weighted by what reads the attribute. candidateRule is a rule expression, TRUE for a failing record, that would catch it; none means one cannot be written today (a move between dates). Coverage counts attributes with data per record type: measured means an active rule or a required flag. The profile reads values as of its own As Of and Known dates, given in profiledAs; when they differ from the dates on screen, say so. Status NORMAL means a person or an approved review said it is normal for this data; it comes back only if it grows.',
} as const;

/** The Patterns tab's story: the same figures and list the tab draws. */
export function patternsTab(state: PatternState | null, selected?: string | null) {
  if (!state) return { ...PATTERNS_TAB_INFO, data: null };
  if (!state.available) return { ...PATTERNS_TAB_INFO, data: { note: 'Data profiles are not set up in this database yet.' } };
  const counts = patternCounts(state);
  const open = state.findings.filter((finding) => finding.status === 'OPEN');
  const shown = selected ? open.filter((finding) => finding.domainCode === selected.split('/')[0] && (!selected.includes('/') || `${finding.domainCode}/${finding.kind === 'NORM' ? `NORM:${finding.key}` : finding.attributeCode || finding.key}` === selected)) : open;
  return {
    ...PATTERNS_TAB_INFO,
    data: {
      profiledAs: state.run ? { asOf: state.run.asOf, knownAt: state.run.knowledge, comparedWith: state.run.compareTo, finishedAt: state.run.finishedAt } : null,
      profile: state.job && ['QUEUED', 'RUNNING'].includes(state.job.status) ? `A profile is ${state.job.status === 'QUEUED' ? 'waiting to start' : 'running'}.` : state.job?.status === 'FAILED' ? `The last profile failed: ${state.job.error || 'no reason given'}.` : null,
      openFindings: counts.open,
      recordsInvolved: counts.records,
      findingsWithACandidateRule: counts.withRule,
      coverage: state.run ? {
        attributesWithData: counts.attributes,
        measured: counts.measured,
        unmeasured: counts.unmeasured,
        byType: state.run.coverage.slice().sort((a, b) => b.unmeasured - a.unmeasured).slice(0, 40).map((row) => ({ type: row.domainCode, records: row.records, attributes: row.attributes, measured: row.measured, unmeasured: row.unmeasured, findings: row.findings })),
      } : null,
      ...(selected ? { selected, shown: shown.length } : {}),
      findings: shown.slice(0, 80).map((finding) => ({
        type: finding.domainCode,
        kind: kindWords(finding.kind),
        finding: finding.label,
        summary: finding.summary,
        records: finding.kind === 'UNMEASURED' ? null : finding.records,
        of: finding.population,
        strength: Math.round(finding.strength),
        candidateRule: finding.expression,
        examples: finding.members.slice(0, 3).map((member) => ({ record: member.name || member.code, value: member.value, ...(member.with !== undefined ? { with: member.with } : {}) })),
      })),
      markedNormal: state.findings.filter((finding) => finding.status === 'NORMAL').slice(0, 30).map((finding) => ({ type: finding.domainCode, finding: finding.label, reason: finding.decidedReason })),
    },
  };
}

/**
 * Records a load does not name (docs/LOAD_ABSENCE.md).
 *
 * A saved map can say its files are complete for a record type within each
 * partition the file names (for example: every position of each fund in the
 * file). A record of that type, under a partition the file names, that holds a
 * value from the file's source and that the file leaves out, is absent. What
 * absence changes comes from the record type's policy: amounts set to zero,
 * figures ended, links to a facility ended, a dated status set to closed.
 *
 * This file is the pure part: which records are absent, what closing each one
 * changes, and whether the closures are held for a person. Reading and writing
 * are in absence-store.ts. Stage, promote, feeds and applying held closures all
 * call these, so the review and the write never disagree.
 */

export interface AbsenceScopeDomain {
  /** The record type the file is complete for. */
  domainCode: string;
  /** The parent record type that partitions it: the file is complete for each one of these it names. */
  partitionDomain: string;
}

/** On a saved map (feed_maps.absence_scope). Absent: a file is complete for nothing. */
export interface AbsenceScope {
  domains: AbsenceScopeDomain[];
  /** Hold closures when more than this share of a partition's records would close (partitions of at least MIN_RECORDS_FOR_SHARE). */
  maxShare?: number;
  /** Hold closures when more than this many records in one partition would close. */
  maxCount?: number;
  /** Hold closures when the file has this share fewer rows than the last load of the same map. */
  maxRowDrop?: number;
}

export const ABSENCE_LIMITS = { maxShare: 0.1, maxCount: 25, maxRowDrop: 0.2 } as const;
/** Below this many records a partition is too small for a share to mean much: one sale in four is 25%. */
export const MIN_RECORDS_FOR_SHARE = 10;

/** What absence means for a record type (entity_instances.load_absence_policies). */
export interface AbsencePolicy {
  domainCode: string;
  clientId: string | null;
  zeroAttributes: string[];
  endAttributes: string[];
  endLinks: string[];
  status: { attributeCode: string; closedValue: string; openValue: string | null } | null;
  description?: string | null;
}

export function policyDoesSomething(policy: AbsencePolicy | null | undefined): policy is AbsencePolicy {
  return Boolean(policy && (policy.zeroAttributes.length || policy.endAttributes.length || policy.endLinks.length || policy.status));
}

/** The client's own policy for a type wins over the shared one. */
export function choosePolicy(rows: AbsencePolicy[], clientId: string, domainCode: string): AbsencePolicy | null {
  const forType = rows.filter((row) => row.domainCode === domainCode);
  return forType.find((row) => row.clientId === clientId) || forType.find((row) => !row.clientId) || null;
}

/** Read a stored scope, keeping only what the loader understands. */
export function readScope(raw: unknown): AbsenceScope | null {
  if (!raw || typeof raw !== 'object') return null;
  const value = raw as Record<string, unknown>;
  const domains = Array.isArray(value.domains)
    ? (value.domains as unknown[]).flatMap((item) => {
      if (!item || typeof item !== 'object') return [];
      const domainCode = String((item as any).domainCode || '').trim().toUpperCase();
      const partitionDomain = String((item as any).partitionDomain || '').trim().toUpperCase();
      return domainCode && partitionDomain ? [{ domainCode, partitionDomain }] : [];
    })
    : [];
  if (domains.length === 0) return null;
  const share = (key: 'maxShare' | 'maxRowDrop') => {
    const number = Number(value[key]);
    return Number.isFinite(number) && number > 0 && number <= 1 ? number : undefined;
  };
  const count = Number(value.maxCount);
  return {
    domains,
    maxShare: share('maxShare'),
    maxCount: Number.isInteger(count) && count > 0 ? count : undefined,
    maxRowDrop: share('maxRowDrop'),
  };
}

export function limitsOf(scope: AbsenceScope): { maxShare: number; maxCount: number; maxRowDrop: number } {
  return {
    maxShare: scope.maxShare ?? ABSENCE_LIMITS.maxShare,
    maxCount: scope.maxCount ?? ABSENCE_LIMITS.maxCount,
    maxRowDrop: scope.maxRowDrop ?? ABSENCE_LIMITS.maxRowDrop,
  };
}

/** A value row from the load's source that holds on the As Of date. */
export interface HeldValue {
  id: string;
  attributeCode: string;
  validFrom: string;
  validTo: string;
  value: string | null;
  numeric: number | null;
}

/** A link that holds on the As Of date. */
export interface HeldLink {
  id: string;
  relationshipCode: string;
  validFrom: string;
  validTo: string;
  /** The map that wrote it, when a load did. */
  feedMap: string | null;
}

export interface AbsenceCandidate {
  entityId: string;
  code: string;
  name: string;
  partitionId: string;
  partitionCode: string;
  /** Every value from the load's source holding on the As Of date, any attribute. */
  values: HeldValue[];
  links: HeldLink[];
}

export type AbsenceChange =
  | { kind: 'ZERO'; attributeCode: string; valueId: string; from: string | null; validFrom: string; validTo: string }
  | { kind: 'END'; attributeCode: string; valueId: string; from: string | null; validFrom: string; validTo: string }
  | { kind: 'STATUS'; attributeCode: string; valueId: string | null; from: string | null; to: string; validFrom: string | null; validTo: string | null }
  | { kind: 'END_LINK'; relationshipCode: string; linkId: string; validFrom: string };

export interface AbsentRecord {
  domainCode: string;
  entityId: string;
  code: string;
  name: string;
  partitionId: string;
  partitionCode: string;
  changes: AbsenceChange[];
}

function isZero(value: HeldValue): boolean {
  if (value.numeric !== null && value.numeric !== undefined) return Number(value.numeric) === 0;
  const text = (value.value ?? '').trim();
  return text !== '' && Number(text) === 0;
}

/**
 * What closing one record changes, as of the file's As Of. Empty when it is
 * already closed (its amounts are zero, its figures ended, its links ended), so
 * a later file that also leaves it out changes nothing.
 *
 * Only values from the load's own source are touched: another source's value
 * keeps its place in the golden record's precedence. A record that holds no
 * value from this source, and no link this map wrote, is not this load's to close.
 */
export function changesFor(candidate: AbsenceCandidate, policy: AbsencePolicy, asOf: string, mapCode: string): AbsenceChange[] {
  const ownLink = candidate.links.some((link) => link.feedMap === mapCode);
  if (candidate.values.length === 0 && !ownLink) return [];
  const changes: AbsenceChange[] = [];
  const holding = (attributeCode: string) => candidate.values.filter((value) => value.attributeCode === attributeCode && value.validFrom <= asOf && value.validTo >= asOf);
  for (const attributeCode of policy.zeroAttributes) {
    for (const value of holding(attributeCode)) {
      if (isZero(value)) continue;
      changes.push({ kind: 'ZERO', attributeCode, valueId: value.id, from: value.value, validFrom: value.validFrom, validTo: value.validTo });
    }
  }
  for (const attributeCode of policy.endAttributes) {
    if (policy.zeroAttributes.includes(attributeCode)) continue;
    for (const value of holding(attributeCode)) {
      // A value that starts on the As Of date came from a file of that date: it cannot end before it began.
      if (value.validFrom >= asOf) continue;
      changes.push({ kind: 'END', attributeCode, valueId: value.id, from: value.value, validFrom: value.validFrom, validTo: value.validTo });
    }
  }
  for (const relationshipCode of policy.endLinks) {
    for (const link of candidate.links) {
      if (link.relationshipCode !== relationshipCode || link.validFrom >= asOf || link.validTo < asOf) continue;
      changes.push({ kind: 'END_LINK', relationshipCode, linkId: link.id, validFrom: link.validFrom });
    }
  }
  if (policy.status && changes.length > 0) {
    const current = holding(policy.status.attributeCode)[0] || null;
    if ((current?.value ?? null) !== policy.status.closedValue) {
      changes.push({
        kind: 'STATUS',
        attributeCode: policy.status.attributeCode,
        valueId: current?.id ?? null,
        from: current?.value ?? null,
        to: policy.status.closedValue,
        validFrom: current?.validFrom ?? null,
        validTo: current?.validTo ?? null,
      });
    }
  }
  return changes;
}

export interface PartitionCount {
  domainCode: string;
  partitionId: string;
  partitionCode: string;
  /** Records of the type under this partition that hold a value from this source. */
  inScope: number;
  /** Of those, how many the file names. */
  named: number;
  absent: number;
}

export interface AbsencePlan {
  absent: AbsentRecord[];
  partitions: PartitionCount[];
  /** Why the closures wait for a person. Empty: they are applied with the load. */
  held: string[];
  warnings: string[];
}

export interface PlanInput {
  domainCode: string;
  policy: AbsencePolicy;
  asOf: string;
  mapCode: string;
  candidates: AbsenceCandidate[];
  /** Records the file names, by id. */
  named: Set<string>;
  /** Partitions the file names, by id, with their codes. */
  partitions: Map<string, string>;
}

export function planDomain(input: PlanInput): { absent: AbsentRecord[]; partitions: PartitionCount[] } {
  const counts = new Map<string, PartitionCount>();
  for (const [partitionId, partitionCode] of input.partitions) {
    counts.set(partitionId, { domainCode: input.domainCode, partitionId, partitionCode, inScope: 0, named: 0, absent: 0 });
  }
  const absent: AbsentRecord[] = [];
  const seen = new Set<string>();
  for (const candidate of input.candidates) {
    if (seen.has(candidate.entityId)) continue;
    seen.add(candidate.entityId);
    const count = counts.get(candidate.partitionId);
    if (!count) continue;
    count.inScope += 1;
    if (input.named.has(candidate.entityId)) {
      count.named += 1;
      continue;
    }
    const changes = changesFor(candidate, input.policy, input.asOf, input.mapCode);
    if (changes.length === 0) continue;
    count.absent += 1;
    absent.push({
      domainCode: input.domainCode,
      entityId: candidate.entityId,
      code: candidate.code,
      name: candidate.name,
      partitionId: candidate.partitionId,
      partitionCode: candidate.partitionCode,
      changes,
    });
  }
  return { absent, partitions: [...counts.values()] };
}

export interface GuardInput {
  scope: AbsenceScope;
  partitions: PartitionCount[];
  rowCount: number;
  /** Rows in the last load of the same map, when there was one. */
  previousRowCount: number | null;
  /** The partitions the last load of the same map named, by code. */
  previousPartitions: string[] | null;
  /** The latest As Of a load of the same map was promoted at, when later than this file's. */
  newerAsOf: string | null;
}

const percent = (share: number) => `${Math.round(share * 100)}%`;

/**
 * Whether the closures wait for a person. A short file is the usual way this
 * goes wrong: a missing tab would close a whole fund. Only the closures wait;
 * the rows in the file still load.
 */
export function guard(input: GuardInput): { held: string[]; warnings: string[] } {
  const limits = limitsOf(input.scope);
  const held: string[] = [];
  const warnings: string[] = [];
  if (input.newerAsOf) {
    held.push(`A file of this map as of ${input.newerAsOf} is already loaded. An older file does not close records on its own.`);
  }
  if (input.previousRowCount && input.previousRowCount > 0) {
    const drop = (input.previousRowCount - input.rowCount) / input.previousRowCount;
    if (drop > limits.maxRowDrop) {
      held.push(`The file has ${input.rowCount} rows against ${input.previousRowCount} in the last load of this map, ${percent(drop)} fewer (the limit is ${percent(limits.maxRowDrop)}).`);
    }
  }
  for (const count of input.partitions) {
    if (count.absent === 0) continue;
    if (count.absent > limits.maxCount) {
      held.push(`${count.absent} records under ${count.partitionCode} would close (the limit is ${limits.maxCount}).`);
      continue;
    }
    const share = count.inScope > 0 ? count.absent / count.inScope : 0;
    if (count.inScope >= MIN_RECORDS_FOR_SHARE && share > limits.maxShare) {
      held.push(`${count.absent} of ${count.inScope} records under ${count.partitionCode} would close, ${percent(share)} (the limit is ${percent(limits.maxShare)}).`);
    }
  }
  if (input.previousPartitions) {
    const named = new Set(input.partitions.map((count) => count.partitionCode));
    const missing = [...new Set(input.previousPartitions)].filter((code) => !named.has(code));
    if (missing.length > 0) {
      const list = missing.slice(0, 6).join(', ') + (missing.length > 6 ? ` and ${missing.length - 6} more` : '');
      warnings.push(`${list} ${missing.length === 1 ? 'was' : 'were'} in the last file of this map and ${missing.length === 1 ? 'is' : 'are'} not in this one. Nothing under ${missing.length === 1 ? 'it' : 'them'} was closed.`);
    }
  }
  return { held, warnings };
}

/** One line for each record: what closing it changes. */
export function describeChanges(changes: AbsenceChange[]): string {
  const parts = changes.map((change) => {
    if (change.kind === 'ZERO') return `${change.attributeCode} ${change.from ?? ''} to 0`.replace('  ', ' ');
    if (change.kind === 'END') return `${change.attributeCode} ended`;
    if (change.kind === 'END_LINK') return `${change.relationshipCode} link ended`;
    return `${change.attributeCode} to ${change.to}`;
  });
  return parts.join('; ');
}

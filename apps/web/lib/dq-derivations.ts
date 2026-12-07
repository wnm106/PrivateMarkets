/**
 * How each figure on the data quality dashboard is worked out, and the records behind it.
 * Every function reads what the dashboard already drew, so a panel agrees with the figure
 * that opened it. A record's value is bound to its attribute; a count is explained in turn.
 */
import type { Derivation, DerivationRow } from '@/components/detail/DerivedValue';
import type { AttrBind } from '@/components/detail/InspectValue';
import { displayValue, domainLabel, formatDay, formatPercent, type AvailabilityDetailData, type ConsensusConflict, type Dashboard, type OverrideMatch, type QualityEntity, type StaleAttribute, type StaleReport } from './dq-model';
import { scoreFromWeights, type ScoreWeights } from './dq-scores';

export const DERIVATION_ROWS = 25;
/** A pillar reads Success at or above these. */
export const AVAILABILITY_TARGET = 99.5;
export const QUALITY_TARGET = 99;

export type Dimension = 'availability' | 'quality' | 'freshness' | 'consensus';
export interface FigureScope { domain?: string; entity?: QualityEntity }

type Rule = Dashboard['quality'][number];
type AvailabilityRow = Dashboard['availability'][number];
interface Change { previousValue: string | null; currentValue: string | null }
interface Record_ { id: string; entityName: string; domainCode: string }

const DIMENSION_NAME: Record<Dimension, string> = { availability: 'Availability', quality: 'Quality', freshness: 'Freshness', consensus: 'Consensus' };

const PASSING: Record<Dimension, string> = {
  availability: 'Required values that have a value.',
  quality: 'Rule checks that pass, each weighted by severity: critical 8, high 4, medium 2, low 1.',
  freshness: 'Sourced values received within 30 days of the end date.',
  consensus: 'Attributes where every other active value agrees with the golden source, or a person accepted the difference.',
};

const CHECKED: Record<Dimension, string> = {
  availability: 'Every required value of the records covered here.',
  quality: 'Every rule check that applies, weighted by severity. A failure a person accepted is left out.',
  freshness: 'Every prevailing sourced value. Derived and calculated values are left out.',
  consensus: 'Every attribute with a golden source and at least one other active value.',
};

export function n(value: number) {
  return value.toLocaleString();
}

export function valueBind(record: Record_, attributeCode: string, attributeName: string, asOfDate?: string): AttrBind {
  return { entityId: record.id, entityName: record.entityName, domainCode: record.domainCode, code: attributeCode, name: attributeName, asOfDate };
}

export function staleBind(row: StaleAttribute, asOfDate?: string): AttrBind {
  return valueBind({ id: row.entityId, entityName: row.entityName, domainCode: row.domainCode }, row.attributeCode, row.attributeName, asOfDate);
}

/** A figure with the records behind it, cut to what fits in the panel. */
function listed<T>(title: string, value: string, formula: string, items: readonly T[], row: (item: T) => DerivationRow, total = items.length): Derivation {
  const rows = items.slice(0, DERIVATION_ROWS).map(row);
  return { title, value, formula, rows, more: Math.max(0, total - rows.length) };
}

/** A figure that needs no list. */
function stated(title: string, value: string, formula: string): () => Derivation {
  return () => ({ title, value, formula });
}

function direction(changes: readonly Change[]) {
  let up = 0;
  let down = 0;
  let other = 0;
  for (const change of changes) {
    const previous = Number(String(change.previousValue ?? '').replace(/,/g, ''));
    const current = Number(String(change.currentValue ?? '').replace(/,/g, ''));
    if (Number.isFinite(previous) && Number.isFinite(current) && previous !== current) {
      if (current > previous) up += 1;
      else down += 1;
    } else if ((change.previousValue || '') !== (change.currentValue || '')) {
      other += 1;
    }
  }
  return { up, down, other };
}

/** Which way a set of changed values moved, and the words for it. */
export function valueMovement(changes: readonly Change[]): { direction: 'up' | 'down' | 'flat'; label: string } {
  const { up, down, other } = direction(changes);
  if (up > down) return { direction: 'up', label: `${n(up)} increased, ${n(down)} decreased` };
  if (down > up) return { direction: 'down', label: `${n(down)} decreased, ${n(up)} increased` };
  if (up || down) return { direction: 'flat', label: `${n(up)} increased, ${n(down)} decreased` };
  if (other) return { direction: 'flat', label: `${n(other)} values changed` };
  return { direction: 'flat', label: 'No change' };
}

export interface DqFigureInput {
  dashboard: Dashboard | null;
  stale: StaleReport | null;
  fromDate: string;
  toDate: string;
  /** The records behind one required attribute, which the dashboard load does not carry. */
  readAvailability: (attributeCode: string, domainCode: string | null) => Promise<AvailabilityDetailData>;
  /** Writes a stored value by its attribute's format, as the tabs do. */
  valueText?: (attributeCode: string, value: string | null) => string;
  /** The client's name for each entity type, so a renamed type reads its name here too. */
  typeNames?: Record<string, string>;
}

export function dqFigures({ dashboard, stale, fromDate, toDate, readAvailability, valueText, typeNames }: DqFigureInput) {
  const written = (attributeCode: string, value: string | null) => (valueText ? valueText(attributeCode, value) : displayValue(value));
  const summary = dashboard?.summary;
  const from = formatDay(fromDate);
  const to = formatDay(toDate);
  const availability = dashboard?.availability ?? [];
  const quality = dashboard?.quality ?? [];
  const trajectory = dashboard?.trajectory ?? [];
  const matches = dashboard?.overrideMatches ?? [];
  const conflicts = dashboard?.consensusConflicts ?? [];
  const staleRows = stale?.attributes ?? [];
  const inDomain = (domain: string | null | undefined, scope: FigureScope) => !scope.domain || domain === scope.domain;
  const staleCut = stale && stale.count > staleRows.length ? ` Only the ${n(staleRows.length)} oldest of ${n(stale.count)} are read, so the list may be short.` : '';

  /* ---- rows shared by several figures ---- */

  const changeRows = (record: Record_, attributeCode: string, attributeName: string, change: Change, label = record.entityName): DerivationRow[] => [
    { label, sub: `on ${from}`, value: written(attributeCode, change.previousValue), bind: valueBind(record, attributeCode, attributeName, fromDate) },
    { label, sub: `on ${to}`, value: written(attributeCode, change.currentValue), bind: valueBind(record, attributeCode, attributeName, toDate) },
  ];

  const failingRow = (rule: Rule, row: Rule['failingEntities'][number]): DerivationRow => {
    const code = row.attributeCode || rule.attributeCode;
    const name = row.attributeName || rule.attributeName || code || rule.ruleName;
    const value = code ? written(code, row.actualValue) : displayValue(row.actualValue);
    return code
      ? { label: row.entityName, sub: name, value, bind: valueBind(row, code, name, toDate) }
      : { label: row.entityName, value, how: actualValue(rule.ruleName, value, row.message) };
  };

  const actualValue = (ruleName: string, value: string, message: string | null) => stated(
    ruleName, value, message || 'This rule reads more than one attribute, so the value shown comes from the rule check itself.',
  );

  const staleRow = (row: StaleAttribute): DerivationRow => ({
    label: `${row.entityName} · ${row.attributeName}`, sub: `${row.sourceName}, received ${n(row.ageDays)} days ago`, value: written(row.attributeCode, row.value), bind: staleBind(row, toDate),
  });

  const conflictRows = (row: ConsensusConflict): DerivationRow[] => [
    { label: `${row.entityName} · ${row.attributeName}`, sub: `${row.goldenSourceName} (golden)`, value: written(row.attributeCode, row.goldenValue), bind: valueBind(row, row.attributeCode, row.attributeName, toDate) },
    { label: `${row.entityName} · ${row.attributeName}`, sub: `${row.sourceName} disagrees`, value: written(row.attributeCode, row.value), bind: valueBind(row, row.attributeCode, row.attributeName, toDate) },
  ];

  const matchRow = (match: OverrideMatch): DerivationRow => ({
    label: `${match.entityName} · ${match.attributeName}`,
    sub: match.prioritySourceName ? `${match.prioritySourceName} has ${written(match.attributeCode, match.priorityValue)}` : 'No other source',
    value: written(match.attributeCode, match.overrideValue),
    bind: valueBind(match, match.attributeCode, match.attributeName, toDate),
  });

  /* ---- availability ---- */

  const attributeLine = (row: AvailabilityRow, count: number, word: string, how: () => Derivation): DerivationRow => ({
    label: row.attributeName, sub: row.domainCode ? domainLabel(row.domainCode, typeNames) : undefined, value: `${n(count)} ${word}`, how,
  });

  const attributeMissing = (row: AvailabilityRow) => (): Derivation => ({
    title: `${row.attributeName}: missing`,
    value: n(row.missingCount),
    formula: `Records that require ${row.attributeName} and have no value on ${to}.`,
    load: async () => {
      const detail = await readAvailability(row.attributeCode, row.domainCode);
      const rows = detail.missingEntities.slice(0, DERIVATION_ROWS).map((record) => ({ label: record.entityName, sub: 'Required and blank', value: 'Blank', bind: valueBind(record, row.attributeCode, row.attributeName, toDate) }));
      return { rows, more: Math.max(0, detail.missingEntities.length - rows.length) };
    },
  });

  const attributeRequired = (row: AvailabilityRow) => (): Derivation => ({
    title: `${row.attributeName}: required`,
    value: n(row.requiredCount),
    formula: `Records whose template marks ${row.attributeName} required. Those with a value are counted here; the ones with a gap are listed under Missing.`,
    rows: [
      { label: 'With a value', value: n(row.requiredCount - row.missingCount), how: stated(`${row.attributeName}: with a value`, n(row.requiredCount - row.missingCount), `Required records that have a value for ${row.attributeName} on ${to}: ${n(row.requiredCount)} required less ${n(row.missingCount)} missing.`) },
      { label: 'Missing', value: n(row.missingCount), how: attributeMissing(row) },
    ],
  });

  const attributePercent = (row: AvailabilityRow) => (): Derivation => ({
    title: `${row.attributeName}: availability`,
    value: formatPercent(row.availabilityPercent),
    formula: 'Required records with a value, as a share of all required records.',
    rows: [
      { label: 'Required', value: n(row.requiredCount), how: attributeRequired(row) },
      { label: 'Missing', value: n(row.missingCount), how: attributeMissing(row) },
    ],
  });

  const attributeChange = (row: AvailabilityRow) => (): Derivation => ({
    title: `${row.attributeName}: change`,
    value: `${n(row.resolvedCount)} filled in, ${n(row.introducedCount)} now missing`,
    formula: `Filled in: blank on ${from} and valued on ${to}. Now missing: valued on ${from} and blank on ${to}. The arrow points the way most went.`,
    load: async () => {
      const detail = await readAvailability(row.attributeCode, row.domainCode);
      const moved = [...detail.resolvedEntities, ...detail.introducedEntities];
      const shown = moved.slice(0, DERIVATION_ROWS);
      return { rows: shown.flatMap((record) => changeRows(record, row.attributeCode, row.attributeName, record)), more: moved.length - shown.length };
    },
  });

  const availabilityList = (title: string, value: string, formula: string, count: (row: AvailabilityRow) => number, word: string, how: (row: AvailabilityRow) => () => Derivation) => (): Derivation =>
    listed(title, value, formula, availability.filter((row) => count(row) > 0), (row) => attributeLine(row, count(row), word, how(row)));

  const populated = availabilityList('Required values populated', n(summary?.populatedSlots ?? 0), `Required values that have a value on ${to}, by attribute.`, (row) => row.requiredCount - row.missingCount, 'populated', attributeRequired);
  const required = availabilityList('Required values', n(summary?.requiredSlots ?? 0), 'One for each record and each attribute its template marks required, by attribute.', (row) => row.requiredCount, 'required', attributeRequired);
  const missing = availabilityList('Required values missing', n(summary?.missingSlots ?? 0), `Required values with no value on ${to}, by attribute.`, (row) => row.missingCount, 'missing', attributeMissing);
  const filledIn = availabilityList('Filled in', n(summary?.availabilityResolvedCount ?? 0), `Required values that were blank on ${from} and have a value on ${to}.`, (row) => row.resolvedCount, 'filled in', attributeChange);
  const nowMissing = availabilityList('Now missing', n(summary?.availabilityIntroducedCount ?? 0), `Required values that were present on ${from} and are blank on ${to}.`, (row) => row.introducedCount, 'now missing', attributeChange);

  const availabilityPercent = (): Derivation => ({
    title: 'Availability',
    value: formatPercent(summary?.availabilityPercent),
    formula: `Required values populated, as a share of required values on ${to}.`,
    rows: [
      { label: 'Populated', value: n(summary?.populatedSlots ?? 0), how: populated },
      { label: 'Required', value: n(summary?.requiredSlots ?? 0), how: required },
      { label: 'Missing', value: n(summary?.missingSlots ?? 0), how: missing },
    ],
  });

  /* ---- quality ---- */

  const ruleFailing = (rule: Rule) => (): Derivation => listed(
    `${rule.ruleName}: failing`, n(rule.failingCount), `Records that fail this rule on ${to}, with the value that failed. Accepted failures are left out.`,
    rule.failingEntities, (row) => failingRow(rule, row), rule.failingCount,
  );

  const ruleAccepted = (rule: Rule) => (): Derivation => listed(
    `${rule.ruleName}: accepted`, n(rule.acceptedCount), 'Failures a person waived or marked as not an issue.',
    rule.acceptedEntities, (row) => {
      const status = row.status === 'FALSE_POSITIVE' ? 'Not an issue' : 'Waived';
      return { label: row.entityName, sub: row.notes || undefined, value: status, how: stated(`${row.entityName}: ${rule.ruleName}`, status, row.notes || 'No reason was recorded.') };
    }, rule.acceptedCount,
  );

  const ruleChecked = (rule: Rule & { checkedKnown?: boolean }) => (): Derivation => {
    if (rule.checkedKnown === false) {
      return { title: `${rule.ruleName}: checked`, value: '—', formula: 'This rule covers more than one entity type, so the checked total stays with the whole book.' };
    }
    return {
      title: `${rule.ruleName}: checked`,
      value: n(rule.entityCount),
      formula: `Records this rule was run on as of ${to}. Passing records are counted, not listed.`,
      rows: [
        { label: 'Failing', value: n(rule.failingCount), how: ruleFailing(rule) },
        { label: 'Passing', value: n(rule.passingCount), how: stated(`${rule.ruleName}: passing`, n(rule.passingCount), `Records that pass this rule on ${to}.`) },
        { label: 'Accepted', value: n(rule.acceptedCount), how: ruleAccepted(rule) },
      ],
    };
  };

  const ruleChange = (rule: Rule) => (): Derivation => {
    const moved = [
      ...rule.resolvedEntities.map((row) => ({ row, word: 'now passing' })),
      ...rule.introducedEntities.map((row) => ({ row, word: 'now failing' })),
    ];
    const shown = moved.slice(0, DERIVATION_ROWS);
    const code = rule.attributeCode;
    return {
      title: `${rule.ruleName}: change`,
      value: `${n(rule.resolvedCount)} now passing, ${n(rule.introducedCount)} now failing`,
      formula: `Now passing: failed on ${from} and passes on ${to}. Now failing: the reverse. The arrow points the way most went.`,
      rows: shown.flatMap(({ row, word }) => (code
        ? changeRows(row, code, rule.attributeName || code, row, `${row.entityName} (${word})`)
        : [{ label: row.entityName, value: word, how: stated(`${row.entityName}: ${rule.ruleName}`, word, 'The rule reads more than one attribute.') }])),
      more: moved.length - shown.length,
    };
  };

  const ruleSeverity = (rule: { ruleName: string; severity: string }) => stated(
    `${rule.ruleName}: severity`, rule.severity, 'Set on the rule, under Rules. In the score a critical check weighs 8, high 4, medium 2 and low 1.',
  );

  const ruleList = (title: string, value: string, formula: string, count: (rule: Rule) => number, word: string, how: (rule: Rule) => () => Derivation) => (): Derivation =>
    listed(title, value, formula, quality.filter((rule) => count(rule) > 0), (rule) => ({ label: rule.ruleName, sub: rule.severity, value: `${n(count(rule))} ${word}`, how: how(rule) }));

  const passingChecks = ruleList('Passing checks', n(summary?.passingChecks ?? 0), `One check for each record and active rule that applies, passing on ${to}.`, (rule) => rule.passingCount, 'passing', ruleChecked);
  const failingChecks = ruleList('Failing checks', n(summary?.failingChecks ?? 0), `One check for each record and active rule that applies, failing on ${to}. Accepted failures are left out.`, (rule) => rule.failingCount, 'failing', ruleFailing);
  const nowPassing = ruleList('Now passing', n(summary?.qualityResolvedCount ?? 0), `Checks that failed on ${from} and pass on ${to}.`, (rule) => rule.resolvedCount, 'now passing', ruleChange);
  const nowFailing = ruleList('Now failing', n(summary?.qualityIntroducedCount ?? 0), `Checks that passed on ${from} and fail on ${to}.`, (rule) => rule.introducedCount, 'now failing', ruleChange);

  const qualityPercent = (): Derivation => ({
    title: 'Quality',
    value: formatPercent(summary?.qualityPercent),
    formula: 'Passing checks, as a share of passing and failing checks. Each check counts once. With any failure it reads at most 99.9%.',
    rows: [
      { label: 'Passing', value: n(summary?.passingChecks ?? 0), how: passingChecks },
      { label: 'Failing', value: n(summary?.failingChecks ?? 0), how: failingChecks },
    ],
  });

  /* ---- trajectory ---- */

  const attributeChanged = (row: { attributeCode: string; attributeName: string; changeCount: number; changes: Dashboard['trajectory'][number]['changes'] }) => (): Derivation => {
    const shown = row.changes.slice(0, DERIVATION_ROWS);
    return {
      title: `${row.attributeName}: records changed`,
      value: n(row.changeCount),
      formula: `Records whose value on ${to} differs from the value on ${from}.`,
      rows: shown.flatMap((change) => changeRows(change, row.attributeCode, row.attributeName, change)),
      more: Math.max(0, row.changeCount - shown.length),
    };
  };

  const trajectoryList = (title: string, value: string, formula: string) => (): Derivation =>
    listed(title, value, formula, trajectory, (row) => ({ label: row.attributeName, sub: row.domainCode ? domainLabel(row.domainCode, typeNames) : undefined, value: `${n(row.changeCount)} changed`, how: attributeChanged(row) }));

  const valuesChanged = trajectoryList('Attribute values changed', n(summary?.attributeChangeCount ?? 0), `One for each record and attribute whose value on ${to} differs from ${from}.`);
  const attributesChanged = trajectoryList('Attributes changed', n(summary?.changedAttributeCount ?? 0), `Attributes with at least one record changed between ${from} and ${to}.`);

  const recordsChanged = (): Derivation => {
    const byRecord = new Map<string, { name: string; changes: Array<{ attributeCode: string; attributeName: string; change: Dashboard['trajectory'][number]['changes'][number] }> }>();
    for (const row of trajectory) {
      for (const change of row.changes) {
        const existing = byRecord.get(change.id) ?? { name: change.entityName, changes: [] };
        existing.changes.push({ attributeCode: row.attributeCode, attributeName: row.attributeName, change });
        byRecord.set(change.id, existing);
      }
    }
    return listed('Records changed', n(summary?.changedEntityCount ?? 0), `Records with at least one value that differs between ${from} and ${to}.`,
      [...byRecord.values()].sort((a, b) => b.changes.length - a.changes.length || a.name.localeCompare(b.name)),
      (record) => ({
        label: record.name,
        value: `${n(record.changes.length)} changed`,
        how: () => ({
          title: `${record.name}: values changed`,
          value: n(record.changes.length),
          formula: `This record's values that differ between ${from} and ${to}.`,
          rows: record.changes.slice(0, DERIVATION_ROWS).flatMap((item) => changeRows(item.change, item.attributeCode, item.attributeName, item.change, item.attributeName)),
          more: Math.max(0, record.changes.length - DERIVATION_ROWS),
        }),
      }), summary?.changedEntityCount ?? byRecord.size);
  };

  /** The arrow beside changed values: which way the numbers moved. */
  const movement = (title: string, changes: Array<{ attributeCode: string; attributeName: string; record: Record_; change: Change }>) => (): Derivation => {
    const shown = changes.slice(0, DERIVATION_ROWS);
    return {
      title,
      value: valueMovement(changes.map((item) => item.change)).label,
      formula: `Numbers that rose are counted against numbers that fell between ${from} and ${to}. Other changes count as changed, with no direction.`,
      rows: shown.flatMap((item) => changeRows(item.record, item.attributeCode, item.attributeName, item.change, `${item.record.entityName} · ${item.attributeName}`)),
      more: changes.length - shown.length,
    };
  };

  /* ---- handoff ---- */

  const overrides = (title: string, rows: readonly OverrideMatch[], formula: string) => (): Derivation =>
    listed(title, n(rows.length), formula, rows, matchRow);

  const readyOverrides = overrides('Overrides ready to release', matches.filter((match) => match.ready),
    `Manual overrides in effect on ${to} whose value matches the highest-ranked system source. The override value is listed.`);

  const matchStatus = (match: OverrideMatch) => {
    const status = match.ready ? 'Ready' : match.prioritySourceCode ? 'Differs' : 'No source';
    return (): Derivation => ({
      title: `${match.entityName}: ${match.attributeName}`,
      value: status,
      formula: 'Ready when the highest-ranked system source has the same value as the manual override. Differs when it has another value. No source when only the override exists.',
      rows: [
        { label: 'Manual override', sub: match.overrideReason || undefined, value: written(match.attributeCode, match.overrideValue), bind: valueBind(match, match.attributeCode, match.attributeName, toDate) },
        { label: match.prioritySourceName || 'No other source', value: written(match.attributeCode, match.priorityValue), bind: valueBind(match, match.attributeCode, match.attributeName, toDate) },
      ],
    });
  };

  /* ---- freshness ---- */

  const olderThan = stale?.olderThanDays ?? 30;
  const staleList = (title: string, rows: readonly StaleAttribute[], total = rows.length) => (): Derivation =>
    listed(title, n(total), `Prevailing values the winning source last sent more than ${olderThan} days before ${to}. Derived and calculated values are left out.${staleCut}`, rows, staleRow, total);

  const staleCount = staleList('Stale values', staleRows, stale?.count ?? 0);

  const oldest = (title: string, rows: readonly StaleAttribute[]) => (): Derivation => {
    const ordered = [...rows].sort((a, b) => b.ageDays - a.ageDays);
    return listed(title, `${ordered[0]?.ageDays ?? 0}d`, `The longest time since any of these values was received, in whole days to today.${staleCut}`, ordered, staleRow);
  };

  const staleAge = (row: StaleAttribute) => (): Derivation => ({
    title: `${row.entityName}: ${row.attributeName} age`,
    value: `${n(row.ageDays)}d`,
    formula: 'Whole days from the time the winning source last sent this value to today.',
    rows: [staleRow(row)],
  });

  /* ---- consensus ---- */

  const conflictList = (title: string, rows: readonly ConsensusConflict[]) => (): Derivation => {
    const shown = rows.slice(0, DERIVATION_ROWS);
    return {
      title,
      value: n(rows.length),
      formula: `Active source values that disagree with the golden source on ${to}, on fields where the difference has not been accepted. Each is listed with the golden value.`,
      rows: shown.flatMap(conflictRows),
      more: rows.length - shown.length,
    };
  };

  const conflictCount = conflictList('Values that disagree with the golden source', conflicts);

  /* ---- scores ---- */

  const dimensionRecords = (dimension: Dimension, scope: FigureScope): DerivationRow[] => {
    const entity = scope.entity;
    if (dimension === 'availability') {
      if (entity) {
        return entity.missingAttributes.map((row) => ({ label: row.attributeName, sub: 'Required and blank', value: 'Blank', bind: valueBind(entity, row.attributeCode, row.attributeName, toDate) }));
      }
      return availability.filter((row) => row.missingCount > 0 && inDomain(row.domainCode, scope))
        .map((row) => attributeLine(row, row.missingCount, 'missing', attributeMissing(row)));
    }
    if (dimension === 'quality') {
      if (entity) {
        return entity.failingRules.map((row) => {
          const value = row.attributeCode ? written(row.attributeCode, row.actualValue) : displayValue(row.actualValue);
          return row.attributeCode
            ? { label: row.ruleName, sub: row.severity, value, bind: valueBind(entity, row.attributeCode, row.attributeName || row.attributeCode, toDate) }
            : { label: row.ruleName, sub: row.severity, value, how: actualValue(row.ruleName, value, row.message) };
        });
      }
      return quality.flatMap((rule) => {
        const failing = rule.failingEntities.filter((row) => inDomain(row.domainCode, scope));
        if (failing.length === 0) return [];
        const scoped = { ...rule, failingEntities: failing, failingCount: scope.domain ? failing.length : rule.failingCount };
        return [{ label: rule.ruleName, sub: rule.severity, value: `${n(scoped.failingCount)} failing`, how: ruleFailing(scoped) }];
      });
    }
    if (dimension === 'freshness') {
      // The score is fixed at 30 days; the panel's list follows its own older-than choice.
      return staleRows.filter((row) => inDomain(row.domainCode, scope) && (!entity || row.entityId === entity.id) && row.ageDays > 30).map(staleRow);
    }
    return conflicts.filter((row) => inDomain(row.domainCode, scope) && (!entity || row.id === entity.id)).flatMap(conflictRows);
  };

  const dimension = (weights: ScoreWeights, key: Dimension, title: string, scope: FigureScope = {}) => (): Derivation => {
    const score = scoreFromWeights(weights);
    const passing = score.weights[`${key}Passing`];
    const applicable = score.weights[`${key}Applicable`];
    const records = dimensionRecords(key, scope);
    const shown = records.slice(0, DERIVATION_ROWS);
    const note = key === 'freshness' && olderThan > 30 ? ` The values listed are those older than ${olderThan} days; the score counts everything older than 30.` : key === 'freshness' ? staleCut : '';
    return {
      title: `${title}: ${DIMENSION_NAME[key].toLowerCase()}`,
      value: formatPercent(score[key]),
      formula: applicable > 0 ? `Passing as a share of checked, to one decimal. What does not pass is listed below.${note}` : 'Nothing to check, so this dimension is left out of the score.',
      rows: [
        { label: 'Passing', value: n(passing), how: stated(`${DIMENSION_NAME[key]}: passing`, n(passing), PASSING[key]) },
        { label: 'Checked', value: n(applicable), how: stated(`${DIMENSION_NAME[key]}: checked`, n(applicable), CHECKED[key]) },
        ...shown,
      ],
      more: records.length - shown.length,
    };
  };

  const score = (weights: ScoreWeights | null | undefined, title: string, scope: FigureScope = {}) => (): Derivation => {
    const scored = scoreFromWeights(weights);
    return {
      title,
      value: formatPercent(scored.score),
      formula: `The average of availability, quality, freshness and consensus, to one decimal. A dimension with nothing to check is left out.${scored.waivedChecks ? ` ${n(scored.waivedChecks)} accepted failures are left out.` : ''}`,
      rows: (['availability', 'quality', 'freshness', 'consensus'] as Dimension[]).map((key) => ({
        label: DIMENSION_NAME[key],
        value: formatPercent(scored[key]),
        how: dimension(scored.weights, key, title, scope),
      })),
    };
  };

  const consensusShare = (): Derivation => dimension(scoreFromWeights(dashboard?.scores).weights, 'consensus', 'All records covered')();

  return {
    score,
    dimension,
    populated,
    required,
    missing,
    filledIn,
    nowMissing,
    availabilityPercent,
    attributeRequired,
    attributeMissing,
    attributePercent,
    attributeChange,
    passingChecks,
    failingChecks,
    nowPassing,
    nowFailing,
    qualityPercent,
    ruleChecked,
    ruleFailing,
    ruleChange,
    ruleSeverity,
    actualValue,
    valuesChanged,
    recordsChanged,
    attributesChanged,
    attributeChanged,
    movement,
    readyOverrides,
    overrides,
    matchStatus,
    staleCount,
    staleList,
    oldest,
    staleAge,
    conflictCount,
    conflictList,
    consensusShare,
    stated,
    listed,
  };
}

export type DqFigures = ReturnType<typeof dqFigures>;

/**
 * Reading a framework or a playbook from its stored JSON, and saying what is
 * wrong with one before it is saved or published.
 */
import { conditionFields } from './conditions';
import type {
  Band, Condition, FieldType, FrameworkDefinition, PlaybookDefinition, Tier,
} from './types';

export const FIELD_TYPES: FieldType[] = ['boolean', 'number', 'usd', 'bps', 'pct', 'multiple', 'months', 'days', 'date', 'enum', 'list', 'text', 'basket', 'schedule'];
export const TIERS: Tier[] = ['STRONG', 'MARKET', 'WEAK', 'ABSENT'];
const OPS = new Set(['eq', 'ne', 'in', 'notIn', 'lt', 'lte', 'gt', 'gte', 'present', 'missing', 'isTrue', 'isFalse']);

type Row = Record<string, any>;
const list = (value: unknown): Row[] => (Array.isArray(value) ? value.filter((item) => item && typeof item === 'object') : []);
const strings = (value: unknown): string[] => (Array.isArray(value) ? value.map(String).filter(Boolean) : []);
const text = (value: unknown): string => (typeof value === 'string' ? value.trim() : '');
const num = (value: unknown): number | null => (typeof value === 'number' && Number.isFinite(value) ? value : null);

function cleanCondition(value: unknown): Condition | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const row = value as Row;
  if (Array.isArray(row.all)) return { all: row.all.map(cleanCondition).filter(Boolean) as Condition[] };
  if (Array.isArray(row.any)) return { any: row.any.map(cleanCondition).filter(Boolean) as Condition[] };
  if (row.not) {
    const inner = cleanCondition(row.not);
    return inner ? { not: inner } : undefined;
  }
  if (typeof row.field === 'string') {
    return {
      field: row.field,
      op: row.op,
      ...(row.measure === 'xEbitda' || row.measure === 'capacityUsd' ? { measure: row.measure } : {}),
      ...(row.value !== undefined ? { value: row.value } : {}),
    };
  }
  return undefined;
}

/** A stored definition as the engine reads it. Unknown keys are dropped. */
export function cleanFramework(value: unknown): FrameworkDefinition {
  const row = (value && typeof value === 'object' ? value : {}) as Row;
  const leakage = (row.leakage && typeof row.leakage === 'object' ? row.leakage : {}) as Row;
  return {
    instructions: text(row.instructions) || undefined,
    autoAnalyze: row.autoAnalyze === true,
    domains: list(row.domains).map((domain) => ({
      code: text(domain.code), label: text(domain.label), description: text(domain.description),
      topics: strings(domain.topics), keywords: strings(domain.keywords),
    })),
    fields: list(row.fields).map((field) => ({
      code: text(field.code), domain: text(field.domain), label: text(field.label), type: field.type as FieldType,
      guidance: text(field.guidance),
      ...(Array.isArray(field.options) ? { options: list(field.options).map((option) => ({ code: text(option.code), label: text(option.label), ...(text(option.description) ? { description: text(option.description) } : {}) })) } : {}),
      better: field.better === 'higher' || field.better === 'lower' ? field.better : null,
      materialChange: num(field.materialChange),
      keywords: strings(field.keywords),
    })),
    pillars: list(row.pillars).map((pillar) => ({ code: text(pillar.code), label: text(pillar.label), description: text(pillar.description) })),
    criteria: list(row.criteria).map((criterion) => ({
      code: text(criterion.code), pillar: text(criterion.pillar), label: text(criterion.label),
      maxPoints: num(criterion.maxPoints) ?? 0, fields: strings(criterion.fields),
      tiers: list(criterion.tiers).map((tier) => ({ tier: tier.tier, label: text(tier.label), ...(tier.when ? { when: cleanCondition(tier.when) } : {}) })),
    })),
    hardCaps: list(row.hardCaps).map((cap) => ({ code: text(cap.code), label: text(cap.label), cap: num(cap.cap) ?? 100, when: cleanCondition(cap.when) as Condition })),
    leakage: {
      baskets: list(leakage.baskets).map((basket) => ({ field: text(basket.field), label: text(basket.label) })),
      closingEbitdaField: text(leakage.closingEbitdaField) || null,
      statementLine: text(leakage.statementLine) || null,
    },
  };
}

function conditionProblems(condition: Condition | undefined, where: string, codes: Set<string>): string[] {
  if (!condition) return [];
  const problems: string[] = [];
  const walk = (node: Condition) => {
    if ('all' in node) node.all.forEach(walk);
    else if ('any' in node) node.any.forEach(walk);
    else if ('not' in node) walk(node.not);
    else if (!OPS.has(node.op)) problems.push(`${where}: "${node.op}" is not a test.`);
  };
  walk(condition);
  for (const code of conditionFields(condition)) {
    if (!codes.has(code)) problems.push(`${where} reads the field ${code}, which the framework does not have.`);
  }
  return problems;
}

/** What stops a framework from being used. Empty when it is sound. */
export function frameworkProblems(definition: FrameworkDefinition): string[] {
  const problems: string[] = [];
  const domains = new Set(definition.domains.map((domain) => domain.code));
  const pillars = new Set(definition.pillars.map((pillar) => pillar.code));
  const codes = new Set<string>();
  if (definition.domains.length === 0) problems.push('A framework needs at least one domain.');
  if (definition.fields.length === 0) problems.push('A framework needs at least one field.');
  for (const field of definition.fields) {
    if (!field.code) problems.push('Every field needs a code.');
    if (codes.has(field.code)) problems.push(`Two fields share the code ${field.code}.`);
    codes.add(field.code);
    if (!domains.has(field.domain)) problems.push(`The field ${field.code} is in the domain ${field.domain || '(none)'}, which the framework does not have.`);
    if (!FIELD_TYPES.includes(field.type)) problems.push(`The field ${field.code} has the type ${field.type}, which is not one of ${FIELD_TYPES.join(', ')}.`);
    if ((field.type === 'enum' || field.type === 'list') && !(field.options && field.options.length)) problems.push(`The field ${field.code} is a choice and needs options.`);
    if (!field.guidance) problems.push(`The field ${field.code} needs guidance for the reader.`);
  }
  const criterionCodes = new Set<string>();
  for (const criterion of definition.criteria) {
    if (criterionCodes.has(criterion.code)) problems.push(`Two criteria share the code ${criterion.code}.`);
    criterionCodes.add(criterion.code);
    if (!pillars.has(criterion.pillar)) problems.push(`The criterion ${criterion.code} is in the pillar ${criterion.pillar}, which the framework does not have.`);
    if (!(criterion.maxPoints > 0)) problems.push(`The criterion ${criterion.code} needs points above zero.`);
    if (criterion.fields.length === 0) problems.push(`The criterion ${criterion.code} reads no field.`);
    for (const code of criterion.fields) if (!codes.has(code)) problems.push(`The criterion ${criterion.code} reads the field ${code}, which the framework does not have.`);
    if (criterion.tiers.length === 0) problems.push(`The criterion ${criterion.code} has no tiers.`);
    criterion.tiers.forEach((tier, index) => {
      if (!['STRONG', 'MARKET', 'WEAK'].includes(tier.tier)) problems.push(`The criterion ${criterion.code} has a tier ${tier.tier}; tiers are STRONG, MARKET and WEAK.`);
      if (index < criterion.tiers.length - 1 && !tier.when) problems.push(`The criterion ${criterion.code}'s ${tier.tier} tier has no test, so the tiers after it are never reached.`);
      problems.push(...conditionProblems(tier.when, `The criterion ${criterion.code}'s ${tier.tier} tier`, codes));
    });
  }
  const total = definition.criteria.reduce((sum, criterion) => sum + criterion.maxPoints, 0);
  if (definition.criteria.length > 0 && Math.abs(total - 100) > 1e-6) problems.push(`The criteria add up to ${total} points, not 100.`);
  for (const cap of definition.hardCaps) {
    if (!cap.when) problems.push(`The cap ${cap.code} has no test.`);
    if (!(cap.cap >= 0 && cap.cap <= 100)) problems.push(`The cap ${cap.code} must be between 0 and 100.`);
    problems.push(...conditionProblems(cap.when, `The cap ${cap.code}`, codes));
  }
  for (const basket of definition.leakage.baskets) {
    const field = definition.fields.find((candidate) => candidate.code === basket.field);
    if (!field) problems.push(`Leakage counts the field ${basket.field}, which the framework does not have.`);
    else if (field.type !== 'basket') problems.push(`Leakage counts the field ${basket.field}, which is not a basket.`);
  }
  if (definition.leakage.closingEbitdaField && !codes.has(definition.leakage.closingEbitdaField)) {
    problems.push(`Leakage reads closing EBITDA from ${definition.leakage.closingEbitdaField}, which the framework does not have.`);
  }
  return problems;
}

function cleanBands(value: unknown): Band[] {
  return list(value).map((band) => ({ max: num(band.max), code: text(band.code), label: text(band.label) })).filter((band) => band.code);
}

/**
 * A stored playbook as the engine reads it. Nothing is filled in here: the shared playbook row in
 * supabase/seed carries every setting, and docs.current_playbook lays a client's own settings over it,
 * so a setting missing here is a problem playbookProblems reports, not a default.
 */
export function cleanPlaybook(value: unknown): PlaybookDefinition {
  const row = (value && typeof value === 'object' ? value : {}) as Row;
  const settings = (row.settings && typeof row.settings === 'object' ? row.settings : {}) as Row;
  const shares = (settings.tierShares && typeof settings.tierShares === 'object' ? settings.tierShares : {}) as Row;
  const targets: PlaybookDefinition['targets'] = {};
  for (const [code, tier] of Object.entries((row.targets && typeof row.targets === 'object' ? row.targets : {}) as Row)) {
    if (tier === 'STRONG' || tier === 'MARKET' || tier === 'WEAK') targets[code] = tier;
  }
  const share = (tier: Tier) => num(shares[tier]) ?? Number.NaN;
  return {
    targets,
    settings: {
      tierShares: { STRONG: share('STRONG'), MARKET: share('MARKET'), WEAK: share('WEAK'), ABSENT: share('ABSENT') },
      riskBands: cleanBands(settings.riskBands),
      leakageBands: cleanBands(settings.leakageBands),
      materialShortfall: num(settings.materialShortfall) ?? Number.NaN,
      materialChange: num(settings.materialChange) ?? Number.NaN,
    },
  };
}

export function playbookProblems(playbook: PlaybookDefinition, framework: FrameworkDefinition | null): string[] {
  const problems: string[] = [];
  const { tierShares } = playbook.settings;
  for (const tier of TIERS) {
    const share = tierShares[tier];
    if (!(share >= 0 && share <= 1)) problems.push(`The ${tier} share must be between 0 and 1.`);
  }
  if (!(playbook.settings.materialShortfall > 0 && playbook.settings.materialShortfall <= 1)) problems.push('The material shortfall must be above 0 and at most 1.');
  if (!(playbook.settings.materialChange > 0)) problems.push('The material change must be above 0.');
  if (playbook.settings.riskBands.length === 0) problems.push('The playbook needs risk bands.');
  if (playbook.settings.leakageBands.length === 0) problems.push('The playbook needs leakage bands.');
  if (!(tierShares.STRONG >= tierShares.MARKET && tierShares.MARKET >= tierShares.WEAK && tierShares.WEAK >= tierShares.ABSENT)) {
    problems.push('Tier shares must not rise from Strong to Market to Weak to Absent.');
  }
  for (const [name, bands] of [['risk', playbook.settings.riskBands], ['leakage', playbook.settings.leakageBands]] as const) {
    if (bands[bands.length - 1]?.max !== null) problems.push(`The last ${name} band must have no upper limit.`);
    for (let index = 1; index < bands.length; index += 1) {
      const before = bands[index - 1].max;
      const after = bands[index].max;
      if (before === null || (after !== null && after <= before)) problems.push(`The ${name} bands must rise.`);
    }
  }
  if (framework) {
    const known = new Set(framework.criteria.map((criterion) => criterion.code));
    for (const code of Object.keys(playbook.targets)) if (!known.has(code)) problems.push(`The target ${code} is not a criterion of the framework.`);
  }
  return problems;
}

export function bandFor(value: number | null, bands: Band[]): Band | null {
  if (value === null || Number.isNaN(value)) return null;
  return bands.find((band) => band.max === null || value <= band.max + 1e-9) ?? null;
}

/**
 * Setting up covenants on a deal: what a request must say, and how it reads to
 * the person who confirms it.
 *
 * A covenant is only useful when it can be tested, so a setup always carries
 * its calculation: a library definition to copy, or the lines of the deal's own
 * definition. The calculation itself stays in Postgres
 * (golden_master.covenant_evaluate). This file reads and words the request; it
 * calculates nothing.
 */

export type CovenantDirection = 'MAX' | 'MIN';
export type CovenantSide = 'NUMERATOR' | 'DENOMINATOR';
export type CovenantPeriod = 'LTM' | 'QUARTER' | 'ANNUALIZED' | 'POINT';
export type CovenantCap = 'NONE' | 'AMOUNT' | 'PCT_OF_BASE';

export const COVENANT_METRICS: Record<string, { label: string; direction: CovenantDirection; unit: 'MULTIPLE' | 'CURRENCY' }> = {
  NET_LEVERAGE: { label: 'Net leverage', direction: 'MAX', unit: 'MULTIPLE' },
  TOTAL_LEVERAGE: { label: 'Total leverage', direction: 'MAX', unit: 'MULTIPLE' },
  INTEREST_COVERAGE: { label: 'Interest coverage', direction: 'MIN', unit: 'MULTIPLE' },
  FIXED_CHARGE_COVERAGE: { label: 'Fixed charge coverage', direction: 'MIN', unit: 'MULTIPLE' },
  LIQUIDITY: { label: 'Liquidity', direction: 'MIN', unit: 'CURRENCY' },
};

const PERIOD_WORDS: Record<CovenantPeriod, string> = {
  LTM: 'last four quarters',
  QUARTER: 'test quarter',
  ANNUALIZED: 'test quarter × 4',
  POINT: 'balance at the test date',
};

export interface CovenantLinePlan {
  name: string;
  side: CovenantSide;
  statementLine: string;
  subtract: boolean;
  period: CovenantPeriod;
  capType: CovenantCap;
  capValue: number | null;
  clause: string | null;
}

export interface CovenantPlan {
  name: string;
  metric: string;
  direction: CovenantDirection;
  unit: 'MULTIPLE' | 'CURRENCY';
  level: number;
  /** Later levels, oldest first. */
  stepDowns: Array<{ from: string; level: number }>;
  firstTest: string;
  /** A library definition to copy. Empty when the lines are given. */
  definitionId: string | null;
  lines: CovenantLinePlan[];
  /** Where the definition or the level comes from, such as a clause of the credit agreement. */
  source: string | null;
  certificate: { testDate: string; value: number } | null;
  /**
   * A covenant on the deal this one restates, active or not. It is set up anew
   * and the old one is made inactive, so its history stays where it was.
   */
  replaces: string | null;
}

type Row = Record<string, unknown>;

const isRow = (value: unknown): value is Row => Boolean(value) && typeof value === 'object' && !Array.isArray(value);
const text = (value: unknown): string => (value === null || value === undefined ? '' : String(value).trim());
const code = (value: unknown): string => text(value).toUpperCase().replace(/[\s-]+/g, '_');

/** A number as a person or a document writes it: 3.5, "3.50x", "$10,000,000". */
export function covenantFigure(value: unknown): number | null {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  const cleaned = text(value).replace(/[$,\s]/g, '').replace(/x$/i, '');
  if (!/^-?\d+(\.\d+)?$/.test(cleaned)) return null;
  return Number(cleaned);
}

function day(value: unknown): string | null {
  const raw = text(value);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(raw)) return null;
  const parsed = new Date(`${raw}T00:00:00Z`);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === raw ? raw : null;
}

function linePlan(raw: unknown, where: string, statementLines: ReadonlyMap<string, string>, problems: string[]): CovenantLinePlan | null {
  if (!isRow(raw)) {
    problems.push(`${where} is not a line.`);
    return null;
  }
  const statementLine = code(raw.statementLine);
  const side = code(raw.side) as CovenantSide;
  const period = code(raw.period) as CovenantPeriod;
  const capType = (code(raw.capType) || 'NONE') as CovenantCap;
  const capValue = covenantFigure(raw.capValue);
  const name = text(raw.name) || statementLines.get(statementLine) || statementLine;
  const before = problems.length;
  if (!statementLines.has(statementLine)) problems.push(`${where} (${name || 'unnamed'}) reads "${text(raw.statementLine)}", which is not a statement line. Use one of: ${[...statementLines.keys()].join(', ')}.`);
  if (side !== 'NUMERATOR' && side !== 'DENOMINATOR') problems.push(`${where} (${name}) needs side NUMERATOR or DENOMINATOR.`);
  if (!(period in PERIOD_WORDS)) problems.push(`${where} (${name}) needs period LTM, QUARTER, ANNUALIZED or POINT.`);
  if (capType !== 'NONE' && capType !== 'AMOUNT' && capType !== 'PCT_OF_BASE') problems.push(`${where} (${name}) has cap type "${capType}". Use NONE, AMOUNT or PCT_OF_BASE.`);
  if (capType !== 'NONE' && (capValue === null || capValue < 0)) problems.push(`${where} (${name}) is capped but has no cap value.`);
  if (problems.length > before) return null;
  return {
    name,
    side,
    statementLine,
    subtract: code(raw.sign) === 'SUBTRACT',
    period,
    capType,
    capValue: capType === 'NONE' ? null : capValue,
    clause: text(raw.clause) || null,
  };
}

/**
 * The covenants a request asks for, checked together so every problem is
 * reported at once. Throws when any of them cannot be set up as asked.
 */
export function parseCovenantPlans(raw: unknown, statementLines: ReadonlyMap<string, string>): CovenantPlan[] {
  if (!Array.isArray(raw) || raw.length === 0) throw new Error('covenants is required: one entry for every covenant to set up.');
  if (raw.length > 12) throw new Error('Set up at most 12 covenants at a time.');
  const problems: string[] = [];
  const plans: CovenantPlan[] = [];
  const metrics = new Set<string>();

  raw.forEach((entry, index) => {
    if (!isRow(entry)) {
      problems.push(`Covenant ${index + 1} is not a covenant.`);
      return;
    }
    const metric = code(entry.metric);
    const known = COVENANT_METRICS[metric];
    const name = text(entry.name);
    const label = name || `Covenant ${index + 1}`;
    const before = problems.length;
    if (!name) problems.push(`${label} needs a name.`);
    if (!known) {
      problems.push(`${label} needs metric ${Object.keys(COVENANT_METRICS).join(', ')}.`);
      return;
    }
    if (metrics.has(metric)) problems.push(`${label} repeats the metric ${known.label}. A deal has one covenant per metric; give a later level as a step-down.`);
    metrics.add(metric);

    const direction = (code(entry.direction) || known.direction) as CovenantDirection;
    if (direction !== 'MAX' && direction !== 'MIN') problems.push(`${label} needs direction MAX or MIN.`);
    const level = covenantFigure(entry.level);
    if (level === null || level < 0) problems.push(`${label} needs its level as a number.`);
    const firstTest = day(entry.firstTest);
    if (!firstTest) problems.push(`${label} needs firstTest, the quarter end of the first test, as YYYY-MM-DD.`);

    const stepDowns: CovenantPlan['stepDowns'] = [];
    for (const step of Array.isArray(entry.stepDowns) ? entry.stepDowns : []) {
      const from = day(isRow(step) ? step.from : null);
      const next = covenantFigure(isRow(step) ? step.level : null);
      if (!from || next === null || next < 0) problems.push(`${label} has a step-down without a date (YYYY-MM-DD) and a level.`);
      else stepDowns.push({ from, level: next });
    }
    stepDowns.sort((a, b) => a.from.localeCompare(b.from));

    const definitionId = text(entry.definitionId) || null;
    const rawLines = Array.isArray(entry.lines) ? entry.lines : [];
    const lines = rawLines
      .map((line, at) => linePlan(line, `${label}, line ${at + 1}`, statementLines, problems))
      .filter((line): line is CovenantLinePlan => line !== null);
    if (definitionId && rawLines.length > 0) problems.push(`${label} has both a library definition and its own lines. Give one.`);
    if (!definitionId && rawLines.length === 0) {
      problems.push(`${label} has no calculation. Give the lines of the credit agreement's definition, or the definitionId of a library definition (get_covenant_options). If the definition is not known, ask the person which to use.`);
    }
    if (!definitionId && lines.length === rawLines.length && lines.length > 0) {
      if (!lines.some((line) => line.side === 'NUMERATOR')) problems.push(`${label} has no numerator line.`);
      const hasDenominator = lines.some((line) => line.side === 'DENOMINATOR');
      if (known.unit === 'MULTIPLE' && !hasDenominator) problems.push(`${label} is a ratio and has no denominator line.`);
      if (known.unit === 'CURRENCY' && hasDenominator) problems.push(`${label} is an amount, so it has no denominator line.`);
    }

    let certificate: CovenantPlan['certificate'] = null;
    if (isRow(entry.certificate)) {
      const testDate = day(entry.certificate.testDate);
      const value = covenantFigure(entry.certificate.value);
      if (!testDate || value === null) problems.push(`${label} has a certificate reading without its quarter end (YYYY-MM-DD) and figure.`);
      else certificate = { testDate, value };
    }

    if (problems.length === before) {
      plans.push({ name, metric, direction, unit: known.unit, level: level as number, stepDowns, firstTest: firstTest as string, definitionId, lines, source: text(entry.source) || null, certificate, replaces: text(entry.replaces) || null });
    }
  });

  if (problems.length > 0) throw new Error(problems.join(' '));
  return plans;
}

export function dayWords(value: string): string {
  const parsed = new Date(`${value.slice(0, 10)}T00:00:00Z`);
  if (Number.isNaN(parsed.getTime())) return value;
  return parsed.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' });
}

export function covenantFigureWords(unit: string | null, value: number | null): string {
  if (value === null || !Number.isFinite(value)) return 'not available';
  if (unit === 'CURRENCY') return `$${Math.round(value).toLocaleString('en-US')}`;
  return `${value.toFixed(2)}x`;
}

/** One line of a definition, as the person reads it. */
export function covenantLineWords(line: CovenantLinePlan, statementLines: ReadonlyMap<string, string>): string {
  const label = statementLines.get(line.statementLine) || line.statementLine;
  const named = line.name && line.name.toLowerCase() !== label.toLowerCase() ? `${line.name} (${label}, ${PERIOD_WORDS[line.period]})` : `${label} (${PERIOD_WORDS[line.period]})`;
  const cap = line.capType === 'AMOUNT'
    ? `, counted up to ${covenantFigureWords('CURRENCY', line.capValue)}`
    : line.capType === 'PCT_OF_BASE'
      ? `, counted up to ${line.capValue}% of the uncapped lines`
      : '';
  return `${line.subtract ? 'less ' : 'plus '}${named}${cap}${line.clause ? ` [${line.clause}]` : ''}`;
}

/** The lines of one side, one per row. The first added line drops its "plus". */
export function sideWords(lines: readonly CovenantLinePlan[], side: CovenantSide, statementLines: ReadonlyMap<string, string>): string {
  return lines
    .filter((line) => line.side === side)
    .sort((a, b) => Number(a.subtract) - Number(b.subtract))
    .map((line, index) => {
      const words = covenantLineWords(line, statementLines);
      return index === 0 ? words.replace(/^plus /, '') : words;
    })
    .join('\n');
}

export function limitWords(plan: Pick<CovenantPlan, 'metric' | 'direction' | 'unit' | 'level'>): string {
  const label = COVENANT_METRICS[plan.metric]?.label || plan.metric;
  return `${label} must be ${plan.direction === 'MAX' ? 'no higher than' : 'at least'} ${covenantFigureWords(plan.unit, plan.level)}`;
}

export interface CovenantFacts {
  heading: string;
  facts: Array<{ label: string; value: string }>;
}

/** What the person is asked to confirm for one covenant. */
export function covenantFacts(
  plan: CovenantPlan,
  definition: { name: string | null; lines: readonly CovenantLinePlan[] },
  statementLines: ReadonlyMap<string, string>,
): CovenantFacts {
  const facts: CovenantFacts['facts'] = [{ label: 'Test', value: limitWords(plan) }];
  if (plan.stepDowns.length > 0) {
    facts.push({ label: 'Later levels', value: plan.stepDowns.map((step) => `${covenantFigureWords(plan.unit, step.level)} from ${dayWords(step.from)}`).join('\n') });
  }
  facts.push({ label: 'First tested', value: `Quarter ended ${dayWords(plan.firstTest)}, then every quarter` });
  const top = sideWords(definition.lines, 'NUMERATOR', statementLines);
  const bottom = sideWords(definition.lines, 'DENOMINATOR', statementLines);
  facts.push({ label: bottom ? 'Calculation: top' : 'Calculation', value: top });
  if (bottom) facts.push({ label: 'divided by', value: bottom });
  facts.push({
    label: 'Calculation from',
    value: definition.name
      ? `Library definition "${definition.name}"${plan.source ? `. ${plan.source}` : ''}`
      : plan.source || 'Entered for this deal. No document clause was given.',
  });
  if (plan.replaces) {
    facts.push({ label: 'Restates', value: 'The covenant of this metric on the deal. It is made inactive and keeps its history.' });
  }
  if (plan.certificate) {
    facts.push({ label: "Borrower's certificate", value: `${covenantFigureWords(plan.unit, plan.certificate.value)} for ${dayWords(plan.certificate.testDate)}, kept beside the calculation for comparison` });
  }
  return { heading: plan.name, facts };
}

export interface CovenantOutcome {
  name: string;
  id: string | null;
  unit: string | null;
  direction: string | null;
  level: number | null;
  value: number | null;
  testDate: string | null;
  status: string;
  missing: string[];
  /** Set when the covenant, or part of its setup, did not go through. */
  problem: string | null;
}

const STATUS_WORDS: Record<string, string> = { PASS: 'passes', WATCH: 'passes, close to the limit', BREACH: 'past the limit' };

/** What was set up and what each covenant calculates to now. Markdown, as the chat shows it. */
export function setupHeadline(deal: { id: string; name: string }, outcomes: readonly CovenantOutcome[]): string {
  const made = outcomes.filter((outcome) => outcome.id);
  const rows = outcomes.map((outcome) => {
    if (!outcome.id) return `- ${outcome.name}: not set up. ${outcome.problem || ''}`.trim();
    const link = `[${outcome.name}](entity:DEAL_COVENANT/${outcome.id})`;
    const limit = `${outcome.direction === 'MIN' ? 'minimum' : 'maximum'} ${covenantFigureWords(outcome.unit, outcome.level)}`;
    const reading = outcome.value !== null && outcome.testDate
      ? `calculated ${covenantFigureWords(outcome.unit, outcome.value)} for the quarter ended ${dayWords(outcome.testDate)} against a ${limit}${STATUS_WORDS[outcome.status] ? `: ${STATUS_WORDS[outcome.status]}` : ''}.`
      : `set up with a ${limit}, but it cannot be calculated yet${outcome.missing.length > 0 ? `: ${outcome.missing.join('; ')}` : ''}.`;
    return `- ${link}: ${reading}${outcome.problem ? ` ${outcome.problem}` : ''}`;
  });
  return [`Set up ${made.length} of ${outcomes.length} covenant${outcomes.length === 1 ? '' : 's'} on [${deal.name}](entity:DEAL/${deal.id}).`, ...rows].join('\n');
}

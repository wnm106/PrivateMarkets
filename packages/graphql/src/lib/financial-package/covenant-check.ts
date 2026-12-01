/**
 * The covenants a certificate certifies, set against the covenants on file.
 *
 * For each certified covenant: is there one on file for the metric, is it
 * active, does it have the certified level and direction, and does its
 * definition read the lines the certificate's calculation reads. The
 * certificate's definition is the lines its schedule comes down to
 * (certificate-reading.ts), each valued from the statements on file, so the
 * difference between the certificate and the platform is shown line by line.
 *
 * When the two differ, or the covenant is missing, a set_up_covenants entry is
 * proposed that restates it from the certificate, replacing the covenant on
 * file. Nothing is calculated here that the platform calculates: the covenant
 * value on file is the platform's, and the lines are read from the statements.
 *
 * Pure.
 */

import { COVENANT_METRICS } from '../covenant-setup';
import { WATCH_CUSHION, covenantCushion, covenantStatus } from '../covenant-test';
import { definitionOf, type CertificateReading, type CertifiedCovenant, type DefinitionLine, type Measure } from './certificate-reading';

export interface OnFileLine {
  code: string;
  name: string | null;
  side: 'NUMERATOR' | 'DENOMINATOR';
  sign: 'ADD' | 'SUBTRACT';
  measure: string;
  capType: string | null;
  capValue: number | null;
  active: boolean;
}

export interface OnFileCovenant {
  id: string;
  name: string;
  metric: string | null;
  direction: string | null;
  level: number | null;
  firstTest: string | null;
  active: boolean;
  lines: OnFileLine[];
  /** The platform's value at the test date, when it can calculate one. */
  calculated: number | null;
  numerator: number | null;
  denominator: number | null;
}

/** A statement line's value at the test date: the balance, the quarter, or the last four quarters. */
export type LineValue = (code: string, measure: Measure) => number | null;

export interface ProposedLine {
  name: string;
  side: 'NUMERATOR' | 'DENOMINATOR';
  statementLine: string;
  sign: 'ADD' | 'SUBTRACT';
  period: Measure;
  capType: 'NONE' | 'AMOUNT' | 'PCT_OF_BASE';
  capValue: number | null;
  clause: string | null;
}

export interface ProposedCovenant {
  name: string;
  metric: string;
  direction: 'MAX' | 'MIN';
  level: number;
  firstTest: string;
  lines: ProposedLine[];
  source: string;
  certificate: { testDate: string; value: number } | null;
  /** The covenant on file this one restates. */
  replaces: string | null;
}

export interface LineComparison {
  code: string;
  name: string;
  label: string;
  side: 'NUMERATOR' | 'DENOMINATOR';
  measure: Measure;
  /** The certificate's figure for the line. */
  certificate: number | null;
  /** The statements' figure for the line at the test date. */
  statements: number | null;
  /** Whether the definition on file reads this line on this side. */
  onFile: boolean;
}

export interface CovenantComparison {
  metric: string | null;
  name: string;
  certified: number | null;
  level: number | null;
  direction: string | null;
  compliant: boolean | null;
  onFile: { id: string; name: string; active: boolean; level: number | null; direction: string | null; calculated: number | null } | null;
  /** What the platform would calculate with the certificate's definition, from the statements on file. */
  asDefined: number | null;
  /** How far inside its limit it runs (covenant-test.ts covenantCushion), and PASS, WATCH or BREACH. */
  cushion?: number | null;
  status?: string;
  lines: LineComparison[];
  /** Lines the definition on file reads that the certificate does not. */
  extraOnFile: Array<{ code: string; name: string | null; side: string }>;
  unmatched: Array<{ label: string; amount: number | null; side: string }>;
  differences: string[];
  proposal: ProposedCovenant | null;
}

export interface CheckFinding {
  kind: 'covenant_missing' | 'covenant_inactive' | 'level_differs' | 'definition_differs' | 'line_differs' | 'value_differs' | 'cannot_define' | 'cap_base_differs' | 'on_watch' | 'breach';
  severity: 'info' | 'review' | 'problem';
  metric: string | null;
  title: string;
  detail: string;
}

export interface CovenantCheck {
  testDate: string | null;
  comparisons: CovenantComparison[];
  findings: CheckFinding[];
  /** The set_up_covenants input that restates every covenant that differs, for a person to approve. */
  proposal: { dealId: string; covenants: ProposedCovenant[] } | null;
}

/** Within this share of each other a certified figure and a calculated one agree. */
export const AGREE_WITHIN = 0.02;

function close(a: number, b: number, share: number, floor = 0): boolean {
  return Math.abs(a - b) <= Math.max(floor, Math.abs(b) * share);
}

function fmt(value: number | null, unit: 'MULTIPLE' | 'CURRENCY' | null): string {
  if (value == null) return 'nothing';
  if (unit === 'MULTIPLE') return `${value.toFixed(2)}x`;
  const rounded = Math.round(value);
  return rounded < 0 ? `(${Math.abs(rounded).toLocaleString('en-US')})` : rounded.toLocaleString('en-US');
}

/** The value the platform's engine gives a side: uncapped lines add up to the base, each capped line is limited by it. */
function sideValue(lines: Array<{ value: number; cap: ProposedLine['capType']; capValue: number | null }>): number {
  const base = lines.filter((line) => line.cap === 'NONE').reduce((total, line) => total + line.value, 0);
  let total = base;
  for (const line of lines.filter((one) => one.cap !== 'NONE')) {
    const limit = line.cap === 'AMOUNT' ? line.capValue ?? Infinity : Math.abs(base) * ((line.capValue ?? 100) / 100);
    total += Math.sign(line.value) * Math.min(Math.abs(line.value), limit);
  }
  return total;
}

export function checkCovenants(input: {
  dealId: string;
  certificate: CertificateReading;
  onFile: OnFileCovenant[];
  value: LineValue;
  testDate?: string | null;
  source?: string;
}): CovenantCheck {
  const testDate = input.certificate.testDate || input.testDate || null;
  const comparisons: CovenantComparison[] = [];
  const findings: CheckFinding[] = [];

  for (const certified of input.certificate.covenants) {
    const metric = certified.metric;
    const known = metric ? COVENANT_METRICS[metric] : null;
    const unit = known?.unit ?? (certified.unit === 'CURRENCY' ? 'CURRENCY' : 'MULTIPLE');
    const candidates = input.onFile.filter((covenant) => covenant.metric === metric);
    const onFile = candidates.find((covenant) => covenant.active) || candidates[0] || null;
    const definition = definitionOf(certified, input.certificate);
    const differences: string[] = [];

    // Each certificate line, valued from the statements, with the sign that makes it add up the way the certificate does.
    const proposedLines: ProposedLine[] = [];
    const lines: LineComparison[] = [];
    const engineInputs: Record<'NUMERATOR' | 'DENOMINATOR', Array<{ value: number; cap: ProposedLine['capType']; capValue: number | null }>> = { NUMERATOR: [], DENOMINATOR: [] };
    let valued = true;
    for (const line of definition.lines) {
      const statements = input.value(line.code, line.measure);
      const certificateSigned = line.amount == null ? null : (line.sign === 'SUBTRACT' ? -1 : 1) * line.amount;
      let sign: 'ADD' | 'SUBTRACT' = line.sign;
      // A line the statements keep with the opposite sign (capex as a negative) is added where the certificate subtracts it.
      if (statements != null && certificateSigned != null && statements !== 0 && certificateSigned !== 0) {
        sign = Math.sign(statements) === Math.sign(certificateSigned) ? 'ADD' : 'SUBTRACT';
      }
      const capType: ProposedLine['capType'] = line.cap ? (line.cap.percent != null ? 'PCT_OF_BASE' : 'AMOUNT') : 'NONE';
      const capValue = line.cap ? line.cap.percent ?? line.cap.amount : null;
      proposedLines.push({ name: line.label, side: line.side, statementLine: line.code, sign, period: line.measure, capType, capValue, clause: line.clause });
      // An inactive covenant's lines were switched off with it; they are still its definition.
      const onFileLine = onFile?.lines.find((one) => one.code === line.code && one.side === line.side && (one.active !== false || !onFile.active)) || null;
      lines.push({ code: line.code, name: line.name, label: line.label, side: line.side, measure: line.measure, certificate: line.amount, statements: statements == null ? null : Math.abs(statements), onFile: Boolean(onFileLine) });
      if (statements == null) valued = false;
      else engineInputs[line.side].push({ value: (sign === 'SUBTRACT' ? -1 : 1) * statements, cap: capType, capValue });
      if (statements != null && line.amount != null && !close(Math.abs(statements), line.amount, 0.0005, 1000)) {
        findings.push({
          kind: 'line_differs',
          severity: 'problem',
          metric,
          title: `${certified.name}: ${line.label} is ${fmt(line.amount, 'CURRENCY')} on the certificate and ${fmt(Math.abs(statements), 'CURRENCY')} in the statements on file`,
          detail: `The certificate's ${line.measure === 'POINT' ? 'balance' : line.measure === 'LTM' ? 'four-quarter figure' : 'quarter'} for ${line.name} differs from the statements by ${fmt(line.amount - Math.abs(statements), 'CURRENCY')}. Either a statement line on file is out of date or the certificate counts something else.`,
        });
      }
      if (line.cap?.percent != null && /before|ebitda/i.test(line.cap.base)) {
        findings.push({
          kind: 'cap_base_differs',
          severity: 'info',
          metric,
          title: `${certified.name}: the ${line.cap.percent}% cap on ${line.label} is measured on ${line.cap.base}`,
          detail: `The platform measures a percent cap on the other uncapped lines of its side, add-backs included. ${line.amount != null ? `The cap does not bind at ${fmt(line.amount, 'CURRENCY')}, but` : 'So'} the two can differ when it does.`,
        });
      }
    }

    let asDefined: number | null = null;
    if (valued && definition.lines.length) {
      const numerator = sideValue(engineInputs.NUMERATOR);
      const hasDenominator = engineInputs.DENOMINATOR.length > 0;
      const denominator = hasDenominator ? sideValue(engineInputs.DENOMINATOR) : null;
      asDefined = denominator == null ? numerator : denominator === 0 ? null : numerator / denominator;
    }

    const extraOnFile = (onFile?.lines || [])
      .filter((line) => (line.active !== false || !onFile?.active) && !definition.lines.some((one) => one.code === line.code && one.side === line.side))
      .map((line) => ({ code: line.code, name: line.name, side: line.side }));

    if (!metric) {
      comparisons.push({ metric, name: certified.name, certified: certified.certified, level: certified.level, direction: certified.direction, compliant: certified.compliant, onFile: null, asDefined: null, lines, extraOnFile: [], unmatched: definition.unmatched, differences: ['The platform has no covenant metric for it.'], proposal: null });
      continue;
    }

    if (!onFile) {
      differences.push('No covenant for it is on file.');
      findings.push({ kind: 'covenant_missing', severity: 'problem', metric, title: `${certified.name} is certified, and no ${known?.label.toLowerCase() || metric} covenant is on file`, detail: 'It cannot be tested or compared until it is set up.' });
    } else {
      if (!onFile.active) {
        differences.push('The covenant on file is inactive, so it is not tested.');
        findings.push({ kind: 'covenant_inactive', severity: 'problem', metric, title: `${onFile.name} is on file but inactive`, detail: 'An inactive covenant is not tested and not listed on the deal. The certificate restates it.' });
      }
      if (certified.level != null && (onFile.level == null || !close(onFile.level, certified.level, 0.001, 0.001))) {
        differences.push(`Level ${fmt(onFile.level, unit)} on file, ${fmt(certified.level, unit)} on the certificate.`);
        findings.push({ kind: 'level_differs', severity: 'problem', metric, title: `${certified.name}: the limit on file is ${fmt(onFile.level, unit)}; the certificate tests against ${fmt(certified.level, unit)}`, detail: 'A covenant scored against the wrong limit can show a breach that is not one, or miss one that is.' });
      }
      if (certified.direction && onFile.direction && certified.direction !== onFile.direction) differences.push(`It is a ${onFile.direction === 'MAX' ? 'maximum' : 'minimum'} on file and a ${certified.direction === 'MAX' ? 'maximum' : 'minimum'} on the certificate.`);
      const missingLines = lines.filter((line) => !line.onFile);
      if (missingLines.length || extraOnFile.length) {
        const parts: string[] = [];
        if (missingLines.length) parts.push(`the certificate counts ${missingLines.map((line) => line.name).join(', ')}, which the definition on file leaves out`);
        if (extraOnFile.length) parts.push(`the definition on file counts ${extraOnFile.map((line) => line.name || line.code).join(', ')}, which the certificate does not`);
        differences.push(parts.join('; ') + '.');
        findings.push({ kind: 'definition_differs', severity: 'problem', metric, title: `${certified.name}: the definition on file is not the certificate's`, detail: parts.join('; ').replace(/^./, (letter) => letter.toUpperCase()) + '.' });
      }
      const calculated = onFile.calculated;
      if (calculated != null && certified.certified != null && !close(calculated, certified.certified, AGREE_WITHIN)) {
        differences.push(`The platform calculates ${fmt(calculated, unit)}; the certificate says ${fmt(certified.certified, unit)}.`);
        findings.push({ kind: 'value_differs', severity: 'problem', metric, title: `${certified.name}: ${fmt(calculated, unit)} calculated, ${fmt(certified.certified, unit)} certified`, detail: `${Math.abs(((calculated - certified.certified) / certified.certified) * 100).toFixed(1)}% apart, more than the ${AGREE_WITHIN * 100}% the two are allowed to differ.` });
      }
    }

    // How close it runs to its limit, by the rule the Servicing tab uses (covenant-test.ts): the platform's
    // figure where it has one, else the certificate's, against the limit on file, else the certificate's.
    const tested = onFile?.calculated ?? certified.certified;
    const limit = onFile?.level ?? certified.level;
    const direction = onFile?.direction ?? certified.direction;
    const cushion = covenantCushion(direction, limit, tested);
    const status = covenantStatus(direction, limit, tested);
    if (status === 'WATCH' && cushion != null) {
      findings.push({
        kind: 'on_watch',
        severity: 'review',
        metric,
        title: `${certified.name} passes with ${(cushion * 100).toFixed(1)}% headroom: ${fmt(tested, unit)} against a ${direction === 'MIN' ? 'minimum' : 'maximum'} of ${fmt(limit, unit)}`,
        detail: `Inside the ${WATCH_CUSHION * 100}% cushion the platform watches, so it is on watch. ${direction === 'MIN' ? `A ${(cushion * 100).toFixed(1)}% fall` : `A rise of ${((limit! / tested! - 1) * 100).toFixed(1)}%`} in the figure would breach it.`,
      });
    } else if (status === 'BREACH') {
      findings.push({
        kind: 'breach',
        severity: 'problem',
        metric,
        title: `${certified.name} is in breach: ${fmt(tested, unit)} against a ${direction === 'MIN' ? 'minimum' : 'maximum'} of ${fmt(limit, unit)}`,
        detail: certified.compliant ? 'The certificate says it complies.' : 'The certificate says so too.',
      });
    }

    let proposal: ProposedCovenant | null = null;
    const needsSetUp = !onFile || differences.length > 0;
    if (needsSetUp) {
      if (definition.unmatched.length || !definition.lines.length || certified.level == null) {
        const why = !definition.lines.length
          ? 'the certificate does not show how it is calculated line by line'
          : definition.unmatched.length
            ? `the certificate counts ${definition.unmatched.map((line) => `"${line.label}"`).join(', ')}, which no statement line holds`
            : 'the certificate gives no limit';
        findings.push({ kind: 'cannot_define', severity: 'review', metric, title: `${certified.name} cannot be restated from the certificate on its own`, detail: `It was not proposed, because ${why}. Set it up from the credit agreement.` });
      } else {
        const firstTest = onFile?.firstTest && testDate && onFile.firstTest <= testDate ? onFile.firstTest : testDate || '';
        proposal = {
          name: certified.name,
          metric,
          direction: (certified.direction || known?.direction || 'MAX') as 'MAX' | 'MIN',
          level: certified.level,
          firstTest,
          lines: proposedLines,
          source: input.source || `Compliance certificate${input.certificate.agreement ? ` under the ${input.certificate.agreement.name}${input.certificate.agreement.date ? ` dated ${input.certificate.agreement.date}` : ''}` : ''}${certified.clause ? `, section ${certified.clause}` : ''}`,
          certificate: testDate && certified.certified != null ? { testDate, value: certified.certified } : null,
          replaces: onFile?.id ?? null,
        };
      }
    }

    comparisons.push({
      metric,
      name: certified.name,
      certified: certified.certified,
      level: certified.level,
      direction: certified.direction,
      compliant: certified.compliant,
      onFile: onFile ? { id: onFile.id, name: onFile.name, active: onFile.active, level: onFile.level, direction: onFile.direction, calculated: onFile.calculated } : null,
      asDefined,
      cushion,
      status,
      lines,
      extraOnFile,
      unmatched: definition.unmatched,
      differences,
      proposal,
    });
  }

  const proposed = comparisons.map((comparison) => comparison.proposal).filter((one): one is ProposedCovenant => Boolean(one));
  return { testDate, comparisons, findings, proposal: proposed.length ? { dealId: input.dealId, covenants: proposed } : null };
}

/** For readers: the covenant's lines in words. */
export function definitionWords(lines: Array<Pick<DefinitionLine, 'name' | 'side' | 'sign'>>): string {
  const side = (which: string) => lines.filter((line) => line.side === which).map((line, index) => `${index === 0 && line.sign === 'ADD' ? '' : line.sign === 'ADD' ? '+ ' : '− '}${line.name}`).join(' ');
  const denominator = side('DENOMINATOR');
  return denominator ? `(${side('NUMERATOR')}) ÷ (${denominator})` : side('NUMERATOR');
}

export type { CertifiedCovenant };

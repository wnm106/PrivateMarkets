/**
 * The parts of the control around a certification that need neither React nor a browser: the rule's
 * shape, why it holds a person back, the saved versions with what each changed, the rule in words and
 * the query that reads them. The bar is the web app's components/certification/CertificationControl.tsx;
 * a surface reader uses the same functions to read the control off its page. docs/CERTIFICATION.md.
 */

import type { Certification, FigureValue, Figures } from './certification-core';

const RULE_FIELDS = 'secondPerson requiredToProceed setBy setAt canSet lastChangedBy lastChangedAt lastChangedByCaller';
/** The rule, every saved change and (through certificationHistory) the certifications made on them. */
export const CERTIFICATION_CONTROL_QUERY = `
  query CertificationControl($processCode: String!, $subjectEntityId: ID!) {
    certificationRule(processCode: $processCode, subjectEntityId: $subjectEntityId) { ${RULE_FIELDS} }
    certificationChanges(processCode: $processCode, subjectEntityId: $subjectEntityId) { id figures changedBy changedAt }
  }
`;
export const SET_CERTIFICATION_RULE_MUTATION = `
  mutation SetCertificationRule($processCode: String!, $subjectEntityId: ID!, $secondPerson: Boolean!, $requiredToProceed: Boolean!) {
    setCertificationRule(processCode: $processCode, subjectEntityId: $subjectEntityId, secondPerson: $secondPerson, requiredToProceed: $requiredToProceed) { ${RULE_FIELDS} }
  }
`;

// Figures are money and counts. Below a hundredth is rounding, not a change (as on a certification).
function same(left: FigureValue, right: FigureValue): boolean {
  if (typeof left === 'number' && typeof right === 'number') return Math.abs(left - right) < 0.005;
  return (left ?? null) === (right ?? null);
}

export interface CertificationRule {
  secondPerson: boolean;
  requiredToProceed: boolean;
  setBy: string | null;
  setAt: string | null;
  canSet: boolean;
  lastChangedBy: string | null;
  lastChangedAt: string | null;
  lastChangedByCaller: boolean;
}

export interface CertificationChange {
  id: string;
  figures: Figures;
  changedBy: string | null;
  changedAt: string;
}

/** Why the rule holds the caller back from certifying, or null. The database refuses it too. */
export function certifyHeldBy(rule: Pick<CertificationRule, 'secondPerson' | 'lastChangedByCaller'> | null | undefined): string | null {
  return rule?.secondPerson && rule.lastChangedByCaller
    ? 'A second person must certify this. You made the last change to it.'
    : null;
}

export function instant(value: string | null | undefined): string {
  if (!value) return '';
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime())
    ? value
    : `${parsed.toLocaleString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', timeZone: 'UTC' })} UTC`;
}

export function shown(value: unknown): string {
  if (value == null) return 'none';
  if (typeof value === 'number') return value.toLocaleString('en-US', { maximumFractionDigits: 2 });
  return String(value);
}

export interface SavedVersion {
  id: string;
  /** 1 for the first saved version, counting up. */
  number: number;
  changedBy: string | null;
  changedAt: string;
  /** What this version changed from the one saved before it. Empty for the first, and for a save that changed no key figure. */
  moved: Array<{ key: string; label: string; before: unknown; after: unknown }>;
  first: boolean;
  /** The certification made on this version, when one was: the last save before it. */
  certifiedAs: number | null;
}

/** Saved versions newest first, each with what it changed from the one before and the certification made on it. */
export function savedVersions(changes: CertificationChange[], certifications: Certification[]): SavedVersion[] {
  const oldestFirst = [...changes].sort((a, b) => a.changedAt.localeCompare(b.changedAt));
  const versions = oldestFirst.map((change, index): SavedVersion => {
    const before = index > 0 ? oldestFirst[index - 1].figures : null;
    const next = oldestFirst[index + 1]?.changedAt;
    const certified = certifications
      .filter((item) => item.certifiedAt >= change.changedAt && (!next || item.certifiedAt < next))
      .sort((a, b) => a.version - b.version)[0];
    return {
      id: change.id,
      number: index + 1,
      changedBy: change.changedBy,
      changedAt: change.changedAt,
      first: index === 0,
      moved: before
        ? [
          // A figure the later version dropped reads as changed to none.
          ...Object.entries(before)
            .filter(([key, entry]) => !same(entry.value, change.figures[key]?.value ?? null))
            .map(([key, entry]) => ({ key, label: entry.label || change.figures[key]?.label || key, before: entry.value as unknown, after: (change.figures[key]?.value ?? null) as unknown })),
          // A figure the earlier version did not hold: a fund or tranche that came in.
          ...Object.entries(change.figures).filter(([key]) => !(key in before)).map(([key, entry]) => ({ key, label: entry.label || key, before: null as unknown, after: entry.value as unknown })),
        ]
        : [],
      certifiedAs: certified ? certified.version : null,
    };
  });
  return versions.reverse();
}

/** One line saying what the rule asks, for the bar and for the assistant. */
export function ruleSummary(rule: CertificationRule | null, proceedLabel: string): string {
  if (!rule) return '';
  const parts = [
    rule.secondPerson ? 'A second person must certify.' : 'The person who saved it may certify.',
    rule.requiredToProceed ? `A certification is needed before ${proceedLabel}.` : `No certification is needed before ${proceedLabel}.`,
  ];
  if (rule.lastChangedAt) parts.push(`Last saved ${instant(rule.lastChangedAt)}${rule.lastChangedBy ? ` by ${rule.lastChangedBy}` : ''}.`);
  return parts.join(' ');
}


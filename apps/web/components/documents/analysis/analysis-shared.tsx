'use client';

import type { DocumentAnalysisView } from '@tapestrai/graphql/src/lib/document-analysis-store';
import {
  STATUS_WORDS, VARIANCE_WORDS, fieldWords, roleLabel,
  type EffectiveField, type ExtractedField, type FrameworkField, type Scorecard, type VarianceClass,
} from '@tapestrai/graphql/src/lib/document-analysis';
import type { Derivation, DerivationRow } from '@/components/detail/DerivedValue';
import { shortDate } from '@/components/documents/shared';

/** Points as read: at most two places, no trailing zeros. */
export function pts(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return '–';
  return String(Math.round(value * 100) / 100);
}

/** A signed figure: +2.5, −1, 0. */
export function signed(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return '–';
  const text = pts(Math.abs(value));
  return value > 0 ? `+${text}` : value < 0 ? `−${text}` : '0';
}

export function multipleWords(value: number | null | undefined): string {
  return value === null || value === undefined || !Number.isFinite(value) ? '–' : `${(Math.round(value * 100) / 100).toFixed(2)}x`;
}

/** The field came from another member of the family. */
export function fromOther(view: DocumentAnalysisView, read: ExtractedField | EffectiveField | undefined): read is EffectiveField {
  return !!read && 'documentId' in read && read.documentId !== view.document.id;
}

const CLASS_TONE: Record<VarianceClass, string> = {
  EXACT_MATCH: 'exact', FAVORABLE: 'fav', MINOR_DEVIATION: 'minor', MATERIAL_DRIFT: 'mat',
};

export function VarianceBadge({ value }: { value: VarianceClass }) {
  return <span className={`da-an-badge ${CLASS_TONE[value]}`}>{VARIANCE_WORDS[value]}</span>;
}

export function DriftBadge() {
  return <span className="da-an-badge mat">Material drift</span>;
}

/** How a field's value was read: its quotes, where they are, whether they were found word for word, who set it and from which document. */
export function fieldDerivation(view: DocumentAnalysisView, field: FrameworkField, read: ExtractedField | EffectiveField | undefined): Derivation {
  const words = fieldWords(read, field);
  if (!read) {
    return {
      title: field.label, value: words,
      formula: view.reading ? 'The reading on file has no answer for this field.' : 'The document has not been analyzed yet. Analyze on the Scorecard tab reads it.',
      rows: [{ label: 'What is looked for', value: field.guidance }],
    };
  }
  const rows: DerivationRow[] = [{ label: 'Status', value: STATUS_WORDS[read.status] ?? read.status }];
  read.citations.forEach((citation, index) => {
    rows.push({
      label: read.citations.length > 1 ? `Quote ${index + 1}` : 'Quote',
      sub: [
        citation.page ? `Page ${citation.page}` : null,
        citation.section ? `Section ${citation.section}` : null,
        citation.verified ? 'Verified: found word for word in the passage cited' : 'Not verified: not found word for word in the passage cited',
      ].filter(Boolean).join(' · '),
      value: `“${citation.quote}”`,
    });
  });
  if (read.citations.length === 0) rows.push({ label: 'Quote', value: 'None: no passage was cited' });
  if (read.note) rows.push({ label: 'Note', value: read.note });
  read.definitions.forEach((chain, index) => rows.push({ label: index === 0 ? 'Definitions' : '', value: chain }));
  rows.push({
    label: 'Source',
    value: read.source === 'PERSON'
      ? 'Corrected by a person'
      : `Read by the model${view.reading?.model && !fromOther(view, read) ? ` (${view.reading.model})` : ''}`,
  });
  if (read.recordedAt) rows.push({ label: 'Recorded', value: shortDate(read.recordedAt) });
  if (read.confidence !== null && read.confidence !== undefined) rows.push({ label: 'Confidence', value: `${Math.round(read.confidence * 100)}%` });
  rows.push({
    label: 'From',
    value: fromOther(view, read)
      ? `${read.documentTitle}${read.memberRole ? ` (${roleLabel(read.memberRole)})` : ''}${read.effectiveDate ? `, effective ${shortDate(read.effectiveDate)}` : ''}`
      : view.document.title,
  });
  const formula = read.status === 'FOUND'
    ? `${field.label} as the document's words settle it, put into the framework's terms. The quotes below are the words it was read from.`
    : read.status === 'ABSENT'
    ? 'The document has no such provision.'
    : read.status === 'NOT_ADDRESSED'
    ? 'This document does not touch the field, so an earlier member of the family sets it.'
    : 'The words are there but do not settle it.';
  return { title: field.label, value: words, formula, rows };
}

/** How the score is worked out: pillar points add to the raw score, then hard caps hold it down. */
export function scoreDerivation(card: Scorecard): Derivation {
  const rows: DerivationRow[] = card.pillars.map((pillar) => ({ label: pillar.label, sub: `of ${pts(pillar.maxPoints)}`, value: pts(pillar.points) }));
  rows.push({ label: 'Raw score', sub: 'before caps', value: pts(card.rawScore) });
  card.caps.forEach((cap) => rows.push({
    label: cap.label,
    sub: cap.binding ? 'Binding: it lowers the score' : 'Applies, but the score is already at or below it',
    value: `at most ${pts(cap.cap)}`,
  }));
  if (card.caps.length === 0) rows.push({ label: 'Hard caps', value: 'None apply' });
  rows.push({ label: 'Score', value: `${pts(card.score)} of ${pts(card.maxScore)}` });
  return {
    title: 'Score',
    value: `${pts(card.score)} of ${pts(card.maxScore)}`,
    formula: 'Each criterion earns its tier\'s share of its points under the playbook; the criteria add up by pillar to the raw score. Each hard cap whose test passes holds the score at or below its ceiling; the lowest one binds.',
    rows,
  };
}

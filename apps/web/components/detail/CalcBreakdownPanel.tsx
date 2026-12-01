'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { formatAttributeDisplay, type AttributeDisplay } from '@/lib/attribute-display';
import { listDisplayLabel, peekAttributeDisplay, useAttributeDisplay, useAttributeListOptions, useAttributesLoaded } from '@/components/forms/AttributeValueInput';
import { cashFlowFunction, formatReturn } from '@/lib/calc-cash-flows';
import { decompileCalcExpression } from '@/lib/calc-expression';
import { isCalculationUnused, unusedCalculationReason } from '@/lib/calc-outcome';
import { domainHref } from '@/lib/domain-routes';
import { graphqlQuery } from '@/lib/graphql';
import { formatReceipt, isStaleReceipt, receiptAgeDays } from '@/lib/receipt-freshness';
import { CalcCashFlows } from './CalcCashFlows';

export interface DisplayedSource {
  code: string;
  name: string;
  hex: string;
  receivedAt?: string | null;
}

/** A value a source reported for a field the platform calculates, kept beside the calculation. */
export interface ReportedValue {
  sourceName: string;
  value: string;
}

/** How far a reported figure is from the calculation, in the field's own format. Blank when either is not a number. */
function apartFrom(reported: string, calculated: string, display?: AttributeDisplay | null): string {
  const a = Number(String(reported).replace(/[$,%\s]/g, ''));
  const b = Number(String(calculated).replace(/[$,%\s]/g, ''));
  if (!Number.isFinite(a) || !Number.isFinite(b) || reported === '' || calculated === '') return '';
  if (Math.abs(a - b) < 1e-9) return 'Same as the calculation';
  const gap = formatPart(String(Math.abs(a - b)), display);
  return `${gap} ${a > b ? 'above' : 'below'} the calculation`;
}

function formatPart(value: string, meta?: AttributeDisplay | null): string {
  if (!meta?.dataType) return value;
  return formatAttributeDisplay(value, meta) || value;
}

const FORMULA_WORDS: Record<string, string> = { add: '+', sub: '−', mul: '×', div: '÷' };

function operandText(code: string, components: CalcComponent[], kind: 'name' | 'value'): string {
  const match = components.find((component) => component.attributeCode === code && component.role === 'OPERAND')
    || components.find((component) => component.attributeCode === code);
  if (kind === 'name') return match?.attributeName || code.replace(/_/g, ' ').toLowerCase().replace(/\b\w/g, (letter) => letter.toUpperCase());
  if (!match || match.value == null || match.value === '') return '—';
  return formatPart(match.value, peekAttributeDisplay(code));
}

function describeExpression(expr: unknown, components: CalcComponent[], kind: 'name' | 'value'): string {
  if (expr == null) return '';
  if (typeof expr === 'string' || typeof expr === 'number') return String(expr);
  if (typeof expr !== 'object') return String(expr);
  const node = expr as Record<string, unknown>;
  if (typeof node.ref === 'string') return operandText(node.ref, components, kind);
  if ('const' in node) {
    if (kind !== 'value') return String(node.const);
    const literal = String(node.const);
    const typed = literal.includes('.') ? { dataType: 'FLOAT' } : { dataType: 'INTEGER' };
    return formatPart(literal, typed);
  }
  if (node.op === 'neg' && Array.isArray(node.args)) return `−${describeExpression(node.args[0], components, kind)}`;
  if (typeof node.op === 'string' && Array.isArray(node.args) && node.args.length === 2) {
    const symbol = FORMULA_WORDS[node.op] || node.op;
    return `${describeExpression(node.args[0], components, kind)} ${symbol} ${describeExpression(node.args[1], components, kind)}`;
  }
  if (typeof node.fn === 'string' && Array.isArray(node.args)) {
    const args = node.args.map((arg) => describeExpression(arg, components, kind)).filter(Boolean).join(', ');
    return `${node.fn}(${args})`;
  }
  return '';
}

export interface CalcComponent {
  attributeCode: string;
  attributeName: string;
  role: string;
  traversal: string;
  relationshipCodes: string[];
  relationshipNames: string[];
  domainCode: string | null;
  domainName: string | null;
  homeDomainCode: string | null;
  homeDomainName: string | null;
  entityId: string | null;
  entityCode: string | null;
  entityName: string | null;
  value: string | null;
  detail: string | null;
  calculated: boolean;
}

interface CalcBreakdown {
  attributeCode: string;
  calcKind: string;
  domainCode: string;
  expression: unknown;
  value: string | null;
  truncated: boolean;
  components: CalcComponent[];
}

const BREAKDOWN_QUERY = `
  query CalcBreakdown($entityId: ID!, $attributeCode: String!, $asOfDate: Date, $knowledgeDate: DateTime) {
    calcBreakdown(entityId: $entityId, attributeCode: $attributeCode, asOfDate: $asOfDate, knowledgeDate: $knowledgeDate) {
      attributeCode
      calcKind
      domainCode
      expression
      value
      truncated
      components {
        attributeCode
        attributeName
        role
        traversal
        relationshipCodes
        relationshipNames
        domainCode
        domainName
        homeDomainCode
        homeDomainName
        entityId
        entityCode
        entityName
        value
        detail
        calculated
      }
    }
  }
`;

export function CalcBreakdownPanel({
  entityId,
  attributeCode,
  asOfDate,
  knowledgeDate,
  formula,
  displayedValue,
  displayedSource,
  onShowSources,
  reported = [],
  refreshKey = '',
  depth = 0,
}: {
  entityId: string;
  attributeCode: string;
  asOfDate?: string;
  knowledgeDate?: string;
  formula?: string;
  /** The value on the record, and the source the Data Source Sequence took it from. */
  displayedValue?: string;
  displayedSource?: DisplayedSource;
  onShowSources?: () => void;
  /** Values sources reported for this field. Shown beside the calculation when it is the value in use. */
  reported?: ReportedValue[];
  refreshKey?: string;
  depth?: number;
}) {
  const display = useAttributeDisplay(attributeCode);
  const options = useAttributeListOptions(attributeCode);
  const [breakdown, setBreakdown] = useState<CalcBreakdown | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [openCode, setOpenCode] = useState('');

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError('');
    graphqlQuery<{ calcBreakdown: CalcBreakdown | null }, { entityId: string; attributeCode: string; asOfDate: string | null; knowledgeDate: string | null }>(
      BREAKDOWN_QUERY,
      { entityId, attributeCode, asOfDate: asOfDate || null, knowledgeDate: knowledgeDate || null },
      'network-only',
    ).then((result) => {
      if (cancelled) return;
      if (result.error) setError(result.error.message || 'Could not load the calculation');
      setBreakdown(result.data?.calcBreakdown || null);
      setLoading(false);
    });
    return () => { cancelled = true; };
  }, [entityId, attributeCode, asOfDate, knowledgeDate, refreshKey]);
  // The inputs' formats, so each value reads as its attribute shows it.
  useAttributesLoaded((breakdown?.components || []).map((component) => component.attributeCode));

  const shownValue = displayedValue && displayedValue !== '—'
    ? listDisplayLabel(displayedValue, options) || formatPart(displayedValue, display)
    : '';
  // Another source won: that value leads, and the calculation sits under it marked as not used.
  const winner = depth === 0 && displayedSource && isCalculationUnused(displayedValue, displayedSource.code) ? displayedSource : null;
  const framed = (body: React.ReactNode, reason?: string) => (winner ? (
    <div className="calc-break">
      <WinningValue value={shownValue} source={winner} onShowSources={onShowSources} />
      <section className="calc-unused" aria-label="Calculation, not used">
        <div className="calc-unused-head">
          <span>Calculation</span>
          <span className="sa-status-badge not-used">NOT USED</span>
        </div>
        {reason && <p className="calc-unused-reason">{reason}</p>}
        {body}
      </section>
    </div>
  ) : (
    <div className="calc-break">{body}</div>
  ));

  if (loading) return framed(<div className="calc-break-note">Loading the values used in this calculation…</div>);
  if (error) return framed(<div className="calc-break-note">{error}</div>);
  if (!breakdown) return framed(<div className="calc-break-note">{formula || 'This value is calculated.'}</div>);

  const expression = decompileCalcExpression(breakdown.expression) || formula;
  const english = describeExpression(breakdown.expression, breakdown.components, 'name') || expression;
  const substituted = describeExpression(breakdown.expression, breakdown.components, 'value');
  const result = breakdown.value != null && breakdown.value !== '' ? breakdown.value : '';
  // A return is solved as a fraction or a multiple, so it is written as one: 0.113 is 11.3%.
  const formulaValue = result && (formatReturn(result, cashFlowFunction(breakdown.expression)) || formatPart(result, display));
  const missingInputs = breakdown.components.filter((component) => component.value == null || component.value === '');
  const unusedReason = winner
    ? unusedCalculationReason({ components: breakdown.components, formulaValue, sourceCode: winner.code, sourceName: winner.name })
    : undefined;

  // A return is solved from every related record, which one record per input cannot show.
  const solve = cashFlowFunction(breakdown.expression);
  const orCashFlows = (inputs: React.ReactNode) => (solve
    ? <CalcCashFlows entityId={entityId} attributeCode={attributeCode} asOfDate={asOfDate} knowledgeDate={knowledgeDate} refreshKey={refreshKey} fallback={inputs} />
    : inputs);

  return framed(
    <>
      <div className="calc-break-formula">
        {english && <div className="calc-break-english">{english}</div>}
        {((substituted && !solve) || formulaValue) && (
          <div className="calc-break-worked">
            {substituted && !solve && <span>{substituted}</span>}
            {formulaValue && <span className="calc-break-equals">= {formulaValue}</span>}
          </div>
        )}
      </div>
      {!winner && formulaValue && reported.length > 0 && (
        <section className="calc-reported" aria-label="Also reported">
          <div className="calc-reported-head">Also reported</div>
          <p className="calc-reported-note">The calculation is the value in use. What sources reported is kept for comparison.</p>
          {reported.map((item, index) => (
            <div key={`${item.sourceName}-${index}`} className="calc-reported-row">
              <span className="calc-reported-source">{item.sourceName}</span>
              <span className="calc-reported-value">{formatPart(item.value, display)}</span>
              <span className="calc-reported-gap">{apartFrom(item.value, result, display)}</span>
            </div>
          ))}
        </section>
      )}
      {!winner && !formulaValue && missingInputs.length > 0 && (
        <div className="calc-break-note">
          {missingInputs.map((component) => component.attributeName).join(' and ')} {missingInputs.length === 1 ? 'has' : 'have'} no stored value, so this formula did not produce a result.
          {shownValue ? ` The ${shownValue} on this record is from ${displayedSource?.name || 'a source'}.` : ''}
        </div>
      )}
      {orCashFlows(<>
        <div className="sa-drill-table calc-break-table">
          <div className="sa-drill-thead calc-break-head">
            <div className="sa-drill-th">Attribute</div>
            <div className="sa-drill-th">Entity</div>
            <div className="sa-drill-th">Record</div>
            <div className="sa-drill-th">Value</div>
          </div>
          {breakdown.components.length === 0 && (
            <div className="calc-break-note">No component values were found for this date.</div>
          )}
          {breakdown.components.map((component, index) => {
            const key = `${component.attributeCode}-${component.entityId || index}-${component.role}`;
            const opened = openCode === key;
            const sameRecord = component.entityId === entityId;
            const via = (component.relationshipNames || []).filter(Boolean).join(' → ');
            const entityName = component.domainName || component.homeDomainName || component.domainCode || 'Record';
            return (
              <div key={key} className={`calc-break-item${opened ? ' open' : ''}`}>
                <div className="sa-drill-trow calc-break-row">
                  <div className="sa-drill-td">
                    <div>{component.attributeName}</div>
                    <div className="calc-break-meta">{component.attributeCode}{component.role !== 'OPERAND' ? ` · ${component.role.toLowerCase()}` : ''}</div>
                  </div>
                  <div className="sa-drill-td">
                    <div>{entityName}</div>
                    {via && <div className="calc-break-meta">via {via}</div>}
                    {!via && component.traversal === 'SELF' && <div className="calc-break-meta">this record</div>}
                  </div>
                  <div className="sa-drill-td">
                    {component.entityId && component.domainCode ? (
                      <Link href={`${domainHref(component.domainCode)}/${component.entityId}`} className="entity-link" onClick={(event) => event.stopPropagation()}>
                        {component.entityName || component.entityCode}
                      </Link>
                    ) : (
                      <span className="calc-break-meta">No related record</span>
                    )}
                    {sameRecord && <div className="calc-break-meta">this record</div>}
                    {component.detail && <div className="calc-break-meta">{component.detail}</div>}
                  </div>
                  <div className="sa-drill-td sa-drill-value">
                    {component.value == null || component.value === '' ? 'No value stored' : formatPart(component.value, peekAttributeDisplay(component.attributeCode))}
                    {component.calculated && component.entityId && depth < 3 && (
                      <button
                        type="button"
                        className="btn btn-sm"
                        style={{ marginLeft: '8px' }}
                        onClick={(event) => {
                          event.stopPropagation();
                          setOpenCode(opened ? '' : key);
                        }}
                      >
                        {opened ? 'Hide parts' : 'Show parts'}
                      </button>
                    )}
                  </div>
                </div>
                {opened && component.entityId && (
                  <div className="calc-break-nested">
                    <CalcBreakdownPanel
                      entityId={component.entityId}
                      attributeCode={component.attributeCode}
                      asOfDate={asOfDate}
                      knowledgeDate={knowledgeDate}
                      refreshKey={refreshKey}
                      depth={depth + 1}
                    />
                  </div>
                )}
              </div>
            );
          })}
        </div>
        {breakdown.truncated && <div className="calc-break-note">Showing the first 40 records used in this calculation.</div>}
      </>)}
    </>,
    unusedReason,
  );
}

/** The value the record shows, from the source that won the Data Source Sequence. */
function WinningValue({ value, source, onShowSources }: { value: string; source: DisplayedSource; onShowSources?: () => void }) {
  const age = receiptAgeDays(source.receivedAt);
  const stale = isStaleReceipt(source.receivedAt, source.code);
  return (
    <section className="calc-winner" style={{ '--winner-color': source.hex } as React.CSSProperties} aria-label="Value on this record">
      <div className="calc-winner-head">
        <span>Value on this record</span>
        <span className="sa-status-badge winner">WINNER</span>
      </div>
      <div
        className="calc-winner-value attr-inspectable"
        title={onShowSources ? 'Right-click to view sources' : undefined}
        onContextMenu={onShowSources ? (event) => {
          event.preventDefault();
          event.stopPropagation();
          onShowSources();
        } : undefined}
      >
        {value}
      </div>
      <div className="calc-winner-from">
        <span>From</span>
        <span
          className="src-pill-sm"
          style={{ color: `color-mix(in srgb, ${source.hex} 70%, #000)`, background: `color-mix(in srgb, ${source.hex} 14%, #fff)` }}
        >
          {source.name}
        </span>
        {source.receivedAt && (
          <span className="calc-break-meta">Last received {formatReceipt(source.receivedAt)}</span>
        )}
        {stale && <span className="sa-drill-rel-time stale">Stale {age}d</span>}
      </div>
    </section>
  );
}

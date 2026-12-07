'use client';

import { Fragment, useCallback, useEffect, useMemo, useState } from 'react';
import { graphqlQuery, COMPLIANCE_RESULT_EXPLANATION_QUERY, COMPLIANCE_RESULT_LINE_RECORDS_QUERY } from '@/lib/graphql';
import { attrBind } from '@/components/detail/InspectValue';
import { Bound, Derived, type Derivation } from '@/components/detail/DerivedValue';
import { usePublishPageData } from '@/lib/view-context';
import {
  amount, denominatorWords, DRILL_HOW_TO_READ, drillStory, hasDenominator, headroom, KIND_WORD, limitSourceText, limitText,
  lineHasRecords, lineKey, lineWords, measure, measureGap, pct, reconciles, resultPart, resultWords, sideLines, sideTitle, signed,
  STATUS_LABEL, statusTone, words,
  type DrillExplanation, type DrillLine, type DrillRecord, type DrillRecords,
} from '@/lib/result-drill';

const FIRST_ROWS = 25;

/**
 * Drill into one stored compliance result. A simple rule opens as a summary:
 * the formula and the records behind it. A rule built from amounts opens as a
 * report: a statement of every amount, each opening onto its records.
 * As a dialog it opens over the page; inline it opens in place, under the row
 * that was selected, and its button collapses it.
 */
export function ResultDrill({ resultId, onClose, inline = false }: { resultId: string; onClose: () => void; inline?: boolean }) {
  const [x, setX] = useState<DrillExplanation | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [records, setRecords] = useState<Record<string, DrillRecords | undefined>>({});
  const [recordErrors, setRecordErrors] = useState<Record<string, string>>({});
  const [open, setOpen] = useState<Set<string>>(new Set());

  useEffect(() => {
    let cancelled = false;
    setX(null);
    setError(null);
    setRecords({});
    setOpen(new Set());
    graphqlQuery<{ complianceResultExplanation: DrillExplanation }, { resultId: string }>(COMPLIANCE_RESULT_EXPLANATION_QUERY, { resultId }, 'network-only')
      .then((res) => {
        if (cancelled) return;
        if (res.error || !res.data?.complianceResultExplanation) setError(res.error?.message || 'Could not load the result.');
        else setX(res.data.complianceResultExplanation);
      });
    return () => { cancelled = true; };
  }, [resultId]);

  useEffect(() => {
    // Inline, Escape belongs to the page (a grid uses it to cancel an edit).
    if (inline) return;
    const onKey = (event: KeyboardEvent) => { if (event.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose, inline]);

  const loadRecords = useCallback(async (side: string, order: number, key: string) => {
    if (records[key]) return;
    const res = await graphqlQuery<{ complianceResultLineRecords: DrillRecords }, { resultId: string; side: string; lineOrder: number }>(
      COMPLIANCE_RESULT_LINE_RECORDS_QUERY, { resultId, side, lineOrder: order }, 'network-only',
    );
    if (res.error || !res.data?.complianceResultLineRecords) setRecordErrors((cur) => ({ ...cur, [key]: res.error?.message || 'Could not load the records.' }));
    else setRecords((cur) => ({ ...cur, [key]: res.data!.complianceResultLineRecords }));
  }, [records, resultId]);

  // A summary opens on the numerator's records; a report opens closed.
  useEffect(() => {
    if (!x || x.layout !== 'SUMMARY') return;
    for (const line of x.lines) {
      if (lineHasRecords(line) && line.side === 'NUMERATOR') {
        const key = lineKey(line);
        setOpen((cur) => new Set(cur).add(key));
        void loadRecords(line.side, line.order ?? 1, key);
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [x]);

  usePublishPageData(x ? { complianceResultDrill: { purpose: 'What one compliance result is made of and what contributes to it.', howToRead: DRILL_HOW_TO_READ, data: drillStory(x, records) } } : null);

  const toggle = (line: DrillLine) => {
    const key = lineKey(line);
    const opening = !open.has(key);
    setOpen((cur) => {
      const next = new Set(cur);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
    if (opening && lineHasRecords(line)) void loadRecords(line.side, line.order ?? 1, key);
  };

  const closeLabel = inline ? 'Collapse' : 'Close';
  const body = (
    <>
      {error && <div className="rd-error">{error}</div>}
      {!x && !error && <div className="rd-note">Loading the result…</div>}
      {x && (
        <DrillBody
          x={x}
          records={records}
          recordErrors={recordErrors}
          open={open}
          onToggle={toggle}
          onClose={onClose}
          closeLabel={closeLabel}
        />
      )}
      {!x && <div className="rd-foot"><button type="button" className="btn rd-btn" onClick={onClose}>{closeLabel}</button></div>}
    </>
  );

  if (inline) return <div className="rd-panel rd-inline" role="region" aria-label="How this result is made up">{body}</div>;
  return (
    <div className="rd-backdrop" role="presentation" onClick={onClose}>
      <div className="rd-panel" role="dialog" aria-modal="true" aria-label="How this result is made up" onClick={(event) => event.stopPropagation()}>
        {body}
      </div>
    </div>
  );
}

function DrillBody({ x, records, recordErrors, open, onToggle, onClose, closeLabel }: {
  x: DrillExplanation;
  records: Record<string, DrillRecords | undefined>;
  recordErrors: Record<string, string>;
  open: Set<string>;
  onToggle: (line: DrillLine) => void;
  onClose: () => void;
  closeLabel: string;
}) {
  const anchorName = x.anchor.entity_name || x.anchor.entity_code || 'this record';
  const room = headroom(x);
  const anchorBind = (code?: string, name?: string) => (code ? attrBind(x.anchor.entity_id, x.anchor.domain_code || x.anchor_domain_code || '', code, name || code, anchorName) : null);

  const resultHow = (): Derivation => ({
    title: x.rule.name,
    value: measure(x, x.computed),
    formula: `${resultWords(x)} Scored for ${anchorName}${x.group ? `, ${x.group}` : ''} as of ${x.as_of_date}.`,
    rows: [
      { label: hasDenominator(x) ? 'Numerator' : 'Amount', value: amount(x.numerator) },
      ...(hasDenominator(x) ? [{ label: 'Denominator', value: amount(x.denominator) }] : []),
    ],
  });
  const limitHow = (): Derivation => ({
    title: 'Limit',
    value: limitText(x),
    formula: limitSourceText(x),
    rows: [
      ...(x.limit.hard != null ? [{ label: 'Limit', value: measure(x, x.limit.hard), bind: x.limit.from === 'ATTRIBUTE' ? anchorBind(x.limit.attribute_code, x.limit.attribute_name) : undefined }] : []),
      ...(x.limit.soft != null ? [{ label: 'Watch level', value: measure(x, x.limit.soft) }] : []),
    ],
  });
  const headroomHow = (): Derivation => ({
    title: 'Headroom',
    value: measureGap(x, room),
    formula: x.limit.direction === 'MIN' ? 'The result less its minimum. Negative is below the minimum.' : 'The limit less the result. Negative is past the limit.',
    rows: [{ label: 'Result', value: measure(x, x.computed) }, { label: 'Limit', value: measure(x, x.limit.hard) }],
  });
  const cushionHow = (): Derivation => ({
    title: 'Cushion',
    value: amount(x.cushion?.numerator == null ? null : Math.abs(x.cushion.numerator)),
    formula: (x.cushion?.numerator ?? 0) < 0
      ? `The result is past its limit. The numerator must ${x.limit.direction === 'MIN' ? 'rise' : 'fall'} by this much, with the denominator as it is, to come back to the limit.`
      : x.limit.direction === 'MIN'
      ? 'How far the numerator may fall, with the denominator as it is, before the result reaches its minimum: the numerator less the limit times the denominator.'
      : 'How far the numerator may rise, with the denominator as it is, before the result reaches its limit: the limit times the denominator less the numerator.',
    rows: [
      { label: 'Numerator', value: amount(x.numerator) },
      { label: 'Numerator at the limit', value: amount(x.cushion?.numerator_at_limit) },
      ...(x.cushion?.denominator != null ? [{ label: x.limit.direction === 'MIN' ? 'Or the denominator may rise by' : 'Or the denominator may fall by', value: amount(x.cushion.denominator) }] : []),
    ],
  });

  const scored = x.evaluated_at ? x.evaluated_at.slice(0, 16).replace('T', ' ') : null;

  return (
    <>
      <div className="rd-head">
        <div className="rd-title">
          <small>{x.rule.category ? `${x.rule.category.replace(/_/g, ' ').toLowerCase()} test` : 'Compliance test'}</small>
          <h2>{x.rule.name} <span className={`da-st ${statusTone(x.status)}`}>{STATUS_LABEL[x.status] || x.status}</span></h2>
          <p>
            {anchorName}{x.group ? ` · ${x.group}` : ''} · as of {x.as_of_date}{scored ? ` · scored ${scored}` : ''}
            {x.scenario_code ? ` · pro forma ${x.scenario_code}` : ''}
          </p>
        </div>
        <button type="button" className="btn rd-btn" onClick={onClose}>{closeLabel}</button>
      </div>
      {x.rule.description && <p className="rd-desc">{x.rule.description}</p>}

      <div className="rd-tiles">
        <div className="rd-tile big"><span>Result</span><strong><Derived name="Result" how={resultHow}>{measure(x, x.computed)}</Derived></strong></div>
        <div className="rd-tile"><span>Limit</span><strong><Derived name="Limit" how={limitHow}>{limitText(x)}</Derived></strong></div>
        <div className="rd-tile"><span>Headroom</span><strong className={room != null && room < 0 ? 'dn' : ''}>{room == null ? '—' : <Derived name="Headroom" how={headroomHow}>{measureGap(x, room)}</Derived>}</strong></div>
        {x.cushion?.numerator != null && (
          <div className="rd-tile"><span>{cushionLabel(x)}</span><strong className={x.cushion.numerator < 0 ? 'dn' : ''}><Derived name="Cushion" how={cushionHow}>{amount(Math.abs(x.cushion.numerator))}</Derived></strong></div>
        )}
      </div>

      {x.layout === 'SUMMARY'
        ? <Summary x={x} records={records} recordErrors={recordErrors} open={open} onToggle={onToggle} anchorBind={anchorBind} />
        : <Report x={x} records={records} recordErrors={recordErrors} open={open} onToggle={onToggle} resultHow={resultHow} limitHow={limitHow} cushionHow={cushionHow} />}
    </>
  );
}

function cushionLabel(x: DrillExplanation) {
  const n = x.cushion?.numerator ?? 0;
  if (n < 0) return x.limit.direction === 'MIN' ? 'Numerator short of the limit by' : 'Numerator past the limit by';
  return x.limit.direction === 'MIN' ? 'Numerator may fall by' : 'Numerator may rise by';
}

type AnchorBind = (code?: string, name?: string) => ReturnType<typeof attrBind>;

function lineHow(x: DrillExplanation, line: DrillLine, rows?: DrillRecords): Derivation {
  return {
    title: line.label,
    value: signed(line.value, line.sign, line.kind),
    formula: lineWords(x, line),
    rows: rows?.rows.slice(0, 12).map((row) => ({
      label: row.entityName || row.entityCode,
      sub: row.sharePercent != null ? `${pct(row.sharePercent, 1)} of the line` : undefined,
      value: amount(row.contribution ?? row.value, line.kind),
    })),
    more: rows && rows.total > 12 ? rows.total - 12 : undefined,
  };
}

function Summary({ x, records, recordErrors, open, onToggle, anchorBind }: {
  x: DrillExplanation;
  records: Record<string, DrillRecords | undefined>;
  recordErrors: Record<string, string>;
  open: Set<string>;
  onToggle: (line: DrillLine) => void;
  anchorBind: AnchorBind;
}) {
  const num = sideLines(x, 'NUMERATOR');
  const den = sideLines(x, 'DENOMINATOR');
  return (
    <section className="rd-sec">
      <h3>How it is worked out</h3>
      <div className="rd-formula">
        {num.map((line) => (
          <div key={lineKey(line)} className="rd-term">
            <span>{line.label}{line.kind && line.kind !== 'SUM' ? ` · ${(KIND_WORD[line.kind] || line.kind).toLowerCase()}` : ''}</span>
            <strong><Derived name={line.label} how={() => lineHow(x, line, records[lineKey(line)])}>{signed(line.value, line.sign, line.kind)}</Derived></strong>
            <small>{lineWords(x, line)}</small>
          </div>
        ))}
        {den.map((line) => (
          <Fragment key={lineKey(line)}>
            <div className="rd-op" aria-hidden="true">÷</div>
            <div className="rd-term">
              <span>{line.label}</span>
              <strong>
                {x.shape === 'SIMPLE' && line.source === 'ANCHOR'
                  ? <Bound bind={anchorBind(line.attribute_code, line.attribute_name)} value={String(line.value ?? '')}>{amount(line.value, line.kind)}</Bound>
                  : <Derived name={line.label} how={() => ({ title: line.label, value: amount(line.value, line.kind), formula: x.shape === 'SIMPLE' ? denominatorWords(x, line) : lineWords(x, line) })}>{amount(line.value, line.kind)}</Derived>}
              </strong>
              <small>{x.shape === 'SIMPLE' ? denominatorWords(x, line) : lineWords(x, line)}</small>
            </div>
          </Fragment>
        ))}
        <div className="rd-op" aria-hidden="true">=</div>
        <div className="rd-term total">
          <span>Result</span>
          <strong><Derived name="Result" how={() => ({ title: x.rule.name, value: measure(x, x.computed), formula: resultWords(x), rows: [{ label: 'Numerator', value: amount(x.numerator) }, ...(hasDenominator(x) ? [{ label: 'Denominator', value: amount(x.denominator) }] : [])] })}>{measure(x, x.computed)}</Derived></strong>
          <small>{limitText(x)}. {limitSourceText(x)}</small>
        </div>
      </div>
      {x.logic && x.working && (
        <div className="rd-frame">
          <h3>Worked out by the rule&apos;s own logic: {words(x.logic)}</h3>
          <p className="rd-note">The rule works from more than the records below. These are the figures it stored when it scored.</p>
          <table className="rd-work">
            <tbody>
              {Object.entries(x.working).map(([key, value]) => (
                <tr key={key}>
                  <td>{words(key)}</td>
                  <td className="num"><Derived name={words(key)} how={() => ({ title: words(key), value: amount(value), formula: `Stored by the ${words(x.logic!).toLowerCase()} logic when the test was scored as of ${x.as_of_date}.` })}>{amount(value)}</Derived></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {[...num, ...den].filter(lineHasRecords).map((line) => (
        <LineRecords key={lineKey(line)} x={x} line={line} rows={records[lineKey(line)]} error={recordErrors[lineKey(line)]} open={open.has(lineKey(line))} onToggle={() => onToggle(line)} framed />
      ))}
      {num.every((line) => !lineHasRecords(line)) && <p className="rd-note">No record contributed to this result.</p>}
    </section>
  );
}

function Report({ x, records, recordErrors, open, onToggle, resultHow, limitHow, cushionHow }: {
  x: DrillExplanation;
  records: Record<string, DrillRecords | undefined>;
  recordErrors: Record<string, string>;
  open: Set<string>;
  onToggle: (line: DrillLine) => void;
  resultHow: () => Derivation;
  limitHow: () => Derivation;
  cushionHow: () => Derivation;
}) {
  const sides: Array<DrillLine['side']> = hasDenominator(x) ? ['NUMERATOR', 'DENOMINATOR'] : ['NUMERATOR'];
  return (
    <section className="rd-sec">
      <h3>The statement</h3>
      <p className="rd-note">Each line is an amount the test scored, in order. Open a line for the records behind it.</p>
      <table className="rd-stmt">
        <thead>
          <tr><th>Line</th><th>How</th><th className="num">Records</th><th className="num">Amount</th></tr>
        </thead>
        <tbody>
          {sides.map((side) => {
            const lines = sideLines(x, side);
            const subtotal = side === 'NUMERATOR' ? x.numerator : x.denominator;
            return (
              <Fragment key={side}>
                <tr className="rd-side"><td colSpan={4}>{sideTitle(x, side)}</td></tr>
                {lines.map((line) => {
                  const key = lineKey(line);
                  const expanded = open.has(key);
                  const rows = records[key];
                  const canOpen = lineHasRecords(line) || Boolean(line.excess);
                  return (
                    <Fragment key={key}>
                      <tr className={`${line.counted ? '' : 'memo'}${expanded ? ' open' : ''}`}>
                        <td className="rd-line">
                          {canOpen ? (
                            <button type="button" className="rd-toggle" aria-expanded={expanded} onClick={() => onToggle(line)}>
                              <span aria-hidden="true">{expanded ? '▾' : '▸'}</span> {line.label}
                            </button>
                          ) : <span className="rd-label">{line.label}</span>}
                          {line.memo && <small>Shown, not counted</small>}
                          {line.scored === false && <small>Not in this score: the rule changed after it was scored</small>}
                        </td>
                        <td>{line.memo ? 'Memo' : (KIND_WORD[line.kind || ''] || line.kind || '—')}{line.attribute_name ? <small>{line.attribute_name}</small> : null}</td>
                        <td className="num">{(() => {
                          const count = rows ? rows.total : line.excess?.bucket_count;
                          if (count == null) return '—';
                          return (
                            <Derived name={`${line.label} records`} how={() => ({
                              title: `${line.label}: records`,
                              value: count.toLocaleString('en-US'),
                              formula: `The records this line reads for ${x.anchor.entity_name || 'the record'} as of ${x.as_of_date}${x.scenario_code ? `, with the pro forma ${x.scenario_code}` : ''}. Open the line to list them.`,
                              rows: rows?.rows.slice(0, 12).map((row) => ({ label: row.entityName || row.entityCode, value: amount(row.value, line.kind) })),
                              more: rows && rows.total > 12 ? rows.total - 12 : undefined,
                            })}>{count.toLocaleString('en-US')}</Derived>
                          );
                        })()}</td>
                        <td className="num">
                          <Derived name={line.label} how={() => lineHow(x, line, rows)}>{line.counted ? signed(line.value, line.sign, line.kind) : `(${amount(line.value, line.kind)})`}</Derived>
                        </td>
                      </tr>
                      {expanded && (
                        <tr className="rd-detail">
                          <td colSpan={4}>
                            <p className="rd-note">{lineWords(x, line)}</p>
                            {line.excess && <ExcessWorking x={x} line={line} />}
                            {lineHasRecords(line) && <LineRecords x={x} line={line} rows={rows} error={recordErrors[key]} open onToggle={() => onToggle(line)} />}
                          </td>
                        </tr>
                      )}
                    </Fragment>
                  );
                })}
                <tr className="rd-sum">
                  <td colSpan={3}>{side === 'NUMERATOR' ? (hasDenominator(x) ? 'Numerator' : 'Total') : 'Denominator'}</td>
                  <td className="num">
                    <Derived name={side === 'NUMERATOR' ? 'Numerator' : 'Denominator'} how={() => ({
                      title: side === 'NUMERATOR' ? 'Numerator' : 'Denominator',
                      value: amount(subtotal),
                      formula: 'The counted lines above, each with its sign.',
                      rows: lines.filter((line) => line.counted).map((line) => ({ label: line.label, value: signed(line.value, line.sign, line.kind) })),
                    })}>{amount(subtotal)}</Derived>
                  </td>
                </tr>
              </Fragment>
            );
          })}
          <tr className="rd-sum total">
            <td colSpan={3}>Result</td>
            <td className="num"><Derived name="Result" how={resultHow}>{measure(x, x.computed)}</Derived></td>
          </tr>
          <tr>
            <td colSpan={3}>Limit<small>{limitSourceText(x)}</small></td>
            <td className="num"><Derived name="Limit" how={limitHow}>{limitText(x)}</Derived></td>
          </tr>
          {x.cushion?.numerator != null && (
            <tr>
              <td colSpan={3}>{cushionLabel(x)}<small>{x.cushion.numerator < 0 ? 'What the numerator must change by to come back within the limit, with the denominator as it is.' : 'Before the result reaches its limit, with the denominator as it is.'}</small></td>
              <td className={`num${x.cushion.numerator < 0 ? ' dn' : ''}`}><Derived name="Cushion" how={cushionHow}>{amount(Math.abs(x.cushion.numerator))}</Derived></td>
            </tr>
          )}
        </tbody>
      </table>
      {x.limit.from === 'LINE' && x.limit.order != null && (
        <LimitRecords x={x} records={records} recordErrors={recordErrors} open={open} onToggle={onToggle} />
      )}
    </section>
  );
}

/** The records a limit is read from (a note class's trigger, a deal's advance rate). */
function LimitRecords({ x, records, recordErrors, open, onToggle }: {
  x: DrillExplanation;
  records: Record<string, DrillRecords | undefined>;
  recordErrors: Record<string, string>;
  open: Set<string>;
  onToggle: (line: DrillLine) => void;
}) {
  const line = useMemo<DrillLine>(() => ({
    side: 'LIMIT' as DrillLine['side'],
    order: x.limit.order,
    label: x.limit.label || x.limit.attribute_name || 'Limit',
    kind: x.limit.kind,
    sign: 1,
    counted: false,
    attribute_code: x.limit.attribute_code,
    attribute_name: x.limit.attribute_name,
    has_records: true,
  }), [x.limit]);
  return <LineRecords x={x} line={line} rows={records[lineKey(line)]} error={recordErrors[lineKey(line)]} open={open.has(lineKey(line))} onToggle={() => onToggle(line)} framed title={`Where the limit is read: ${line.label}`} />;
}

function ExcessWorking({ x, line }: { x: DrillExplanation; line: DrillLine }) {
  const e = line.excess!;
  const how = (title: string, formula: string, value: string, rows?: Derivation['rows']) => () => ({ title, formula, value, rows });
  const capFrom = e.pct_from === 'FIXED' ? 'Set on the rule.' : `Read from ${e.pct_attribute_name || e.pct_attribute || 'an attribute'} on a related record.`;
  const steps: Array<{ label: string; sub?: string; value: string; how: () => Derivation; sum?: boolean }> = [
    { label: 'In the bucket', sub: `${(e.bucket_count ?? 0).toLocaleString('en-US')} records`, value: amount(e.bucket), how: how('In the bucket', `${line.attribute_name || 'The amount'} of the records this line selects.`, amount(e.bucket)) },
    { label: 'Measured on', sub: `${(e.total_count ?? 0).toLocaleString('en-US')} records`, value: amount(e.total), how: how('Measured on', `${line.attribute_name || 'The amount'} of every record the cap is a share of.`, amount(e.total)) },
    { label: 'Cap', sub: capFrom, value: pct(e.pct), how: how('Cap', capFrom, pct(e.pct)) },
    { label: 'The cap allows', value: amount(e.allowed), how: how('The cap allows', 'The cap times the amount it is measured on.', amount(e.allowed), [{ label: 'Cap', value: pct(e.pct) }, { label: 'Measured on', value: amount(e.total) }]) },
    { label: 'Excess', value: amount(e.excess_before_price), how: how('Excess', 'The bucket less what the cap allows, and never below nothing.', amount(e.excess_before_price), [{ label: 'In the bucket', value: amount(e.bucket) }, { label: 'The cap allows', value: amount(e.allowed) }]), sum: e.avg_price == null },
  ];
  if (e.avg_price != null) {
    steps.push(
      { label: 'Average price of the bucket', sub: `${e.price_attribute_name || e.price_attribute}, weighted by ${line.attribute_name || 'amount'}`, value: amount(e.avg_price), how: how('Average price', `${e.price_attribute_name || 'Price'} of the bucket's records, weighted by ${line.attribute_name || 'amount'}.`, amount(e.avg_price)) },
      { label: 'Excess at market value', sub: 'The excess times one less the average price over 100', value: amount(e.excess), how: how('Excess at market value', 'The excess times one less the average price over 100: the part of par the market says is lost.', amount(e.excess), [{ label: 'Excess', value: amount(e.excess_before_price) }, { label: 'Times', value: amount(e.price_factor) }]), sum: true },
    );
  }
  return (
    <table className="rd-work" aria-label={`How ${line.label} is worked out`}>
      <tbody>
        {steps.map((step) => (
          <tr key={step.label} className={step.sum ? 'sum' : ''}>
            <td>{step.label}{step.sub && <small>{step.sub}</small>}</td>
            <td className="num"><Derived name={step.label} how={step.how}>{step.value}</Derived></td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function LineRecords({ x, line, rows, error, open, onToggle, framed, title }: {
  x: DrillExplanation;
  line: DrillLine;
  rows?: DrillRecords;
  error?: string;
  open: boolean;
  onToggle: () => void;
  framed?: boolean;
  title?: string;
}) {
  const [all, setAll] = useState(false);
  const weighted = line.kind === 'WAVG' || Boolean(rows?.rows.some((row) => row.weight != null));
  const hasSubject = Boolean(rows?.rows.some((row) => row.subjectId));
  const counts = rows?.rows.some((row) => row.contribution != null) ?? false;
  const adds = reconciles(line, rows);
  // On the numerator each record shows its part of the result, so the parts add up to the result;
  // elsewhere (a denominator, a limit) its share of the line.
  const partOf = (row: DrillRecord) => resultPart(x, line, row.contribution ?? row.value);
  const parts = Boolean(rows?.rows.some((row) => partOf(row) != null));
  const shown = rows ? (all ? rows.rows : rows.rows.slice(0, FIRST_ROWS)) : [];

  const valueBind = (row: DrillRecord) => {
    const code = row.attributeCode || line.attribute_code;
    if (!code) return null;
    const id = row.subjectId || row.entityId;
    return attrBind(id, (row.subjectId ? row.subjectDomainCode : row.domainCode) || '', code, line.attribute_name || code, row.subjectId ? row.subjectName : row.entityName);
  };
  const weightBind = (row: DrillRecord) => (line.weight_attribute_code ? attrBind(row.entityId, row.domainCode || '', line.weight_attribute_code, line.weight_attribute_name || line.weight_attribute_code, row.entityName) : null);
  const contributionHow = (row: DrillRecord): Derivation => (line.kind === 'WAVG'
    ? { title: `${row.entityName || row.entityCode}: part of the average`, value: amount(row.contribution), formula: 'Its weight times its value, over the weight of every record in the average.', rows: [{ label: 'Weight', value: amount(row.weight), bind: weightBind(row) }, { label: 'Value', value: amount(row.value), bind: valueBind(row) }] }
    : { title: `${row.entityName || row.entityCode}: contribution`, value: signed(Math.abs(row.contribution ?? 0), row.contribution != null && row.contribution < 0 ? -1 : 1, line.kind), formula: line.kind === 'COUNT' ? 'Each record with a value counts once.' : line.sign < 0 ? 'Its value, taken away.' : 'Its value, added.', rows: [{ label: line.attribute_name || 'Value', value: amount(row.value), bind: valueBind(row) }] });
  const partHow = (row: DrillRecord): Derivation => ({
    title: `${row.entityName || row.entityCode}: part of the result`,
    value: measure(x, partOf(row)),
    formula: 'Its contribution over the numerator, times the result. The parts of every record of the numerator add up to the result.',
    rows: [
      { label: counts ? 'Contribution' : 'Value', value: amount(row.contribution ?? row.value, line.kind) },
      { label: 'Numerator', value: amount(x.numerator) },
      { label: 'Result', value: measure(x, x.computed) },
    ],
  });
  const shareHow = (row: DrillRecord): Derivation => ({
    title: `${row.entityName || row.entityCode}: share`,
    value: pct(row.sharePercent, 1),
    formula: counts ? 'Its contribution over what every record of the line adds up to.' : 'Its value over the value of every record of the line.',
    rows: [{ label: counts ? 'Contribution' : 'Value', value: amount(counts ? row.contribution : row.value, line.kind) }, { label: 'All records', value: amount(counts ? rows?.contributionTotal : rows?.rows.reduce((s, r) => s + (r.value ?? 0), 0), line.kind) }],
  });

  const body = (
    <>
      {error && <div className="rd-error">{error}</div>}
      {!rows && !error && <p className="rd-note">Loading the records…</p>}
      {rows && rows.total === 0 && <p className="rd-note">No record is in this line at these dates.</p>}
      {rows && rows.total > 0 && (
        <>
          <div className="rd-recwrap">
            <table className="rd-recs">
              <thead>
                <tr>
                  <th>Record</th>
                  {hasSubject && <th>Value read from</th>}
                  {weighted && <th className="num">{line.weight_attribute_name || 'Weight'}</th>}
                  <th className="num">{line.attribute_name || 'Value'}</th>
                  {counts && <th className="num">{line.kind === 'WAVG' ? 'Part of the average' : 'Contribution'}</th>}
                  <th className="num">{parts ? 'Of result' : 'Share'}</th>
                </tr>
              </thead>
              <tbody>
                {shown.map((row, index) => (
                  <tr key={`${row.entityId}:${index}`}>
                    <td className="rd-rec">{row.entityName || row.entityCode}<small>{row.entityCode}</small></td>
                    {hasSubject && <td>{row.subjectName || row.subjectCode || '—'}</td>}
                    {weighted && <td className="num"><Bound bind={weightBind(row)} value={String(row.weight ?? '')}>{amount(row.weight)}</Bound></td>}
                    <td className="num">
                      {valueBind(row)
                        ? <Bound bind={valueBind(row)} value={String(row.value ?? '')}>{amount(row.value)}</Bound>
                        : <Derived name={line.label} how={() => ({ title: `${row.entityName || row.entityCode}: ${line.label}`, value: amount(row.value), formula: 'Worked out on this record by the formula the line is built from.' })}>{amount(row.value)}</Derived>}
                    </td>
                    {counts && <td className="num">{row.contribution == null ? '—' : <Derived name="Contribution" how={() => contributionHow(row)}>{line.kind === 'WAVG' ? amount(row.contribution) : signed(Math.abs(row.contribution), row.contribution < 0 ? -1 : 1, line.kind)}</Derived>}</td>}
                    <td className="num">
                      {parts
                        ? (partOf(row) == null ? '—' : <Derived name="Of result" how={() => partHow(row)}>{measure(x, partOf(row))}</Derived>)
                        : (row.sharePercent == null ? '—' : <Derived name="Share" how={() => shareHow(row)}>{pct(row.sharePercent, 1)}</Derived>)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="rd-recfoot">
            <span>
              {rows.total.toLocaleString('en-US')} record{rows.total === 1 ? '' : 's'}
              {adds === true && ' · they add up to the scored amount'}
              {parts && adds === true && x.numerator != null && Math.abs((line.contribution ?? 0) - x.numerator) < Math.max(1, Math.abs(x.numerator) * 1e-6) && `, and their parts to the ${measure(x, x.computed)} result`}
              {adds === false && ` · they add up to ${amount(rows.contributionTotal, line.kind)}, not the ${amount(line.kind === 'WAVG' ? line.value : line.contribution, line.kind)} scored: the records have changed at these dates since the test was scored. Score it again to see it now.`}
            </span>
            {rows.total > FIRST_ROWS && (
              <button type="button" className="btn rd-btn" onClick={() => setAll(!all)}>{all ? `Show the first ${FIRST_ROWS}` : `Show all ${rows.total.toLocaleString('en-US')}`}</button>
            )}
          </div>
        </>
      )}
    </>
  );

  if (!framed) return body;
  return (
    <div className="rd-frame">
      <button type="button" className="rd-toggle" aria-expanded={open} onClick={onToggle}>
        <span aria-hidden="true">{open ? '▾' : '▸'}</span> {title || `Records in ${line.label}`}
        {x.shape === 'SIMPLE' && line.group_attribute_name && x.group ? <small> · {line.group_attribute_name} is {x.group}</small> : null}
      </button>
      {open && body}
    </div>
  );
}

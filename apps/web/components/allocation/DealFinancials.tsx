'use client';

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type MouseEvent } from 'react';
import { pageRun } from '@/lib/deal-tabs/page-run';
import { useSurfaceDates } from '@/components/certification/CertificationScope';
import { useAttributeInspect, type AttributeInspectTarget, type DerivedInspectTarget } from '@/components/detail/AttributeInspect';
import { usePublishTab } from '@/lib/view-context';
import {
  linesForSection,
  statementWorking,
  type StatementColumn as BookColumn,
  type RegisterSection,
  type StatementAttribute,
  type StatementColumn,
  type StatementPeriod,
} from '@tapestrai/graphql/src/lib/statement-book';
import { useLatestRequest } from '@/lib/use-latest-request';
import { graphqlMutation } from '@/lib/graphql';
import {
  financialsTab, financialsView, loadFinancials, FINANCIALS_TAB, GRAIN_NOTE, SHOW_LABELS, SHOW_NOTE,
  formatAmount, formatCaption, formatExact, formatHeadline, formatVariance, formatVariancePercent, longDay, rowClass, shortDay, variancePercentOf,
  type FinancialsColumn, type FinancialsShow,
} from '@/lib/deal-tabs/financials';

export { FINANCIALS_TAB };

export function DealFinancials({
  borrowerId,
  borrowerName,
}: {
  borrowerId?: string | null;
  borrowerName?: string | null;
}) {
  const { asOfDate } = useSurfaceDates();
  const { knowledgeDate } = useSurfaceDates();
  const [periods, setPeriods] = useState<StatementPeriod[]>([]);
  const [underwritten, setUnderwritten] = useState<StatementPeriod[]>([]);
  const [caseDate, setCaseDate] = useState<string | null>(null);
  const [show, setShow] = useState<FinancialsShow>('reported');
  // The forecast (periods after the latest actual one) is hidden until asked for.
  const [forecast, setForecast] = useState(false);
  const [attributes, setAttributes] = useState<StatementAttribute[]>([]);
  const [sections, setSections] = useState<RegisterSection[]>([]);
  const [layoutName, setLayoutName] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [grain, setGrain] = useState<'quarter' | 'month' | 'statement'>('quarter');
  const [section, setSection] = useState('all');
  const inspect = useAttributeInspect();
  const [entering, setEntering] = useState(false);

  const latest = useLatestRequest();
  const load = useCallback(async () => {
    const request = latest.begin();
    setLoading(true);
    setError(null);
    const result = await loadFinancials(pageRun(request.signal), { borrowerId, asOfDate, knowledgeDate }, request.current);
    if (result == null || !request.current(result) || 'aborted' in result) return;
    if ('error' in result) {
      setError(result.error);
      setLoading(false);
      return;
    }
    setAttributes(result.value.attributes);
    setLayoutName(result.value.layoutName);
    setSections(result.value.sections);
    setPeriods(result.value.periods);
    setUnderwritten(result.value.underwritten);
    setCaseDate(result.value.caseDate);
    setLoading(false);
  }, [latest, asOfDate, borrowerId, knowledgeDate]);

  useEffect(() => { void load(); }, [load]);

  const view = useMemo(
    () => financialsView({ periods, attributes, sections, asOfDate, grain, section, underwritten, caseDate, show, forecast }),
    [asOfDate, attributes, caseDate, forecast, grain, periods, section, sections, show, underwritten],
  );
  const { book, caseBook, shownSections, openSection, headlines, byCode, columns, pinned, labelColumn, compared, hasCase, forecastOnFile } = view;
  const ltmAgainst = compared.find((column) => column.pinned) || null;
  usePublishTab('financials', useMemo(
    () => financialsTab({ view, loading, borrowerName, grain, layoutName }),
    [view, loading, borrowerName, grain, layoutName],
  ));

  // The period record's own value for a line: right-click opens its sources.
  const sourceOf = (attr: StatementAttribute, column: StatementColumn): AttributeInspectTarget | undefined => (column.entityId ? {
    entityId: column.entityId,
    entityName: column.entityName || borrowerName || shortDay(column.end),
    attributeCode: attr.code,
    attributeName: attr.name,
    dataType: attr.dataType,
    domainCode: 'STATEMENT_PERIOD',
    onChanged: () => { void load(); },
  } : undefined);

  const periodName = (column: StatementColumn) => (column.pinned ? `twelve months to ${shortDay(column.end)}` : column.label);

  // A figure the book works out (twelve months, a month, a calculated line) opens how it is worked out,
  // each part opening its own sources or working in turn; a reported figure opens its sources.
  const cellTarget = (attr: StatementAttribute, column: StatementColumn): { source?: AttributeInspectTarget; how?: () => DerivedInspectTarget } => {
    const working = statementWorking(attr, column, attributes);
    if (!working) return { source: sourceOf(attr, column) };
    return {
      how: () => {
        const rows = working.parts.map((part) => {
          const line = byCode.get(part.code) || attr;
          const drill = part.column ? cellTarget(line, part.column) : {};
          return { label: part.label, sub: part.sub, value: formatExact(line, part.value), ...drill };
        });
        if (working.sums) rows.push({ label: 'Total', sub: column.pinned ? 'Twelve months' : column.label, value: formatExact(attr, column.values[attr.code] ?? null) });
        return {
          title: `${attr.name}, ${periodName(column)}`,
          value: formatExact(attr, column.values[attr.code] ?? null),
          formula: working.formula,
          rows,
          row: { key: `financials:${attr.code}:${column.key}`, label: `${attr.name} ${periodName(column)}` },
        };
      },
    };
  };

  const openAttribute = (event: MouseEvent, attr: StatementAttribute, column: StatementColumn | null, display: string) => {
    event.preventDefault();
    event.stopPropagation();
    if (!column) return;
    const target = cellTarget(attr, column);
    if (target.how) inspect.openDerived(target.how());
    else if (target.source) inspect.open({ ...target.source, value: display });
  };

  // The row label stands for the line: it opens the latest period record's sources for it.
  const openLine = (event: MouseEvent, attr: StatementAttribute, column: StatementColumn | null, display: string) => {
    event.preventDefault();
    event.stopPropagation();
    const record = column?.pinned ? column.window?.[column.window.length - 1] || column : column;
    const source = record ? sourceOf(attr, record) : undefined;
    if (source) inspect.open({ ...source, value: display });
  };

  // A variance is worked out from the actual and the underwritten figure: right-click shows both, each opening its sources.
  const openVariance = (event: MouseEvent, attr: StatementAttribute, column: FinancialsColumn, display: string) => {
    event.preventDefault();
    event.stopPropagation();
    const actual = column.actualValues?.[attr.code] ?? null;
    const underwrittenValue = column.caseValues?.[attr.code] ?? null;
    const period = column.pinned ? `twelve months to ${shortDay(column.end)}` : column.label;
    const percent = column.kind === 'percent';
    inspect.openDerived({
      title: `${attr.name}, ${period}, ${percent ? 'variance %' : 'actual against underwritten'}`,
      value: display,
      formula: percent
        ? '(Actual less underwritten) divided by underwritten, in the sign the line is shown in.'
        : `Actual less underwritten${attr.displayFormat === 'ratio' || attr.dataType === 'PERCENTAGE' ? ', in percentage points' : ''}.${column.pinned ? ' Both sides are the twelve months to the latest actual quarter, added up or worked out the same way.' : ''}`,
      rows: [
        {
          label: 'Actual', sub: column.pinned ? 'Reported, last twelve months' : 'Reported', value: formatAmount(attr, actual),
          ...cellTarget(attr, { ...column, values: column.actualValues || {} }),
        },
        {
          label: 'Underwritten', sub: caseDate ? `Case of ${longDay(caseDate)}` : 'Our underwritten case', value: formatAmount(attr, underwrittenValue),
          ...(column.caseColumn ? cellTarget(attr, column.caseColumn) : {}),
        },
      ],
      row: { key: `financials:${attr.code}:${column.key}`, label: `${attr.name} ${period}` },
    });
  };

  const intro = show === 'underwritten'
    ? (hasCase
      ? `${caseDate ? `Our underwritten case of ${longDay(caseDate)}` : 'Our underwritten case'}${caseBook.firstEnd && caseBook.lastEnd ? `, ${shortDay(caseBook.firstEnd)} to ${shortDay(forecast || !caseBook.pinned ? caseBook.lastEnd : caseBook.pinned.end)}` : ''}. The latest case in force at the Known date is shown.${forecastOnFile ? (forecast ? ' Its quarters after the latest actual one are left of the twelve months.' : ' Turn Forecast on for its quarters after the latest actual one.') : ''}`
      : 'No underwritten case is on file for this borrower.')
    : show === 'against'
      ? (compared.length
        ? `Actual against our underwritten case${caseDate ? ` of ${longDay(caseDate)}` : ''}, for each reported period the case covers.`
        : hasCase ? 'The underwritten case covers no reported period yet.' : 'No underwritten case is on file for this borrower.')
      : `${book.firstEnd && book.lastEnd ? `Statements from ${shortDay(book.firstEnd)} to ${shortDay(forecast || !pinned ? book.lastEnd : pinned.end)}. ` : ''}${pinned?.end ? `Actuals run through ${shortDay(pinned.end)}, latest first.` : 'No reported periods yet.'}${forecastOnFile ? (forecast ? ' The borrower\'s forecast is left of the twelve months.' : ' Turn Forecast on for the borrower\'s forecast.') : ''}`;

  return (
    <div className="da da-report">
      <section className="da-sec">
        <div className="da-sechead">
          <h2>Financials</h2>
          <p>
            {borrowerName || 'Borrower'}: {intro}
            {layoutName ? ` Lines follow the ${layoutName} template.` : ''}
          </p>
        </div>
        {pinned && headlines.length > 0 && (
          <div className="da-ribbon" style={{ marginTop: 12 }}>
            <div className="da-facts" style={{ gridTemplateColumns: `repeat(${headlines.length}, minmax(110px, 1fr))` }}>
              {headlines.map((attr) => (
                <div
                  className="da-fact attr-inspectable"
                  data-attr={attr.code}
                  key={attr.code}
                  title="Right-click to view sources"
                  onContextMenu={(event) => openAttribute(event, attr, pinned, formatHeadline(attr, pinned.values[attr.code] ?? null))}
                >
                  <span>{attr.name}</span>
                  <strong>{formatHeadline(attr, pinned.values[attr.code] ?? null)}</strong>
                  <small>
                    {formatCaption(attr, pinned, byCode) || shortDay(pinned.end)}
                    {show === 'against' && ltmAgainst ? `, ${formatVariancePercent(variancePercentOf(attr, ltmAgainst.actualValues?.[attr.code], ltmAgainst.caseValues?.[attr.code]))} vs underwritten` : ''}
                  </small>
                </div>
              ))}
            </div>
          </div>
        )}
      </section>

      {(error || book.error) && <div className="xp-error">{error || book.error}</div>}
      {loading && <div className="xp-empty">Loading financials…</div>}
      {!loading && !borrowerId && <div className="xp-empty">This deal has no borrower, so there are no financials.</div>}
      {!loading && borrowerId && periods.length === 0 && <div className="xp-empty">No statements for this borrower. Load quarters with the Borrower financials workflow, or use Enter LTM to start from a reported twelve months.</div>}

      {!loading && borrowerId && (
        <div className="re-stmt-bar">
          {periods.length > 0 && (
            <span className="re-stmt-pick">
              <span>Show</span>
              <span className="da-seg2" role="group" aria-label="Show">
                {SHOW_LABELS.map(([key, label]) => (
                  <button key={key} type="button" aria-pressed={show === key} onClick={() => setShow(key)}>{label}</button>
                ))}
              </span>
            </span>
          )}
          {periods.length > 0 && show !== 'against' && grain !== 'statement' && (
            <span className="re-stmt-pick">
              <span>Forecast</span>
              <span className="da-seg2" role="group" aria-label="Forecast" title={forecastOnFile ? undefined : 'No periods after the latest actual one are on file'}>
                <button type="button" aria-pressed={!forecast} onClick={() => setForecast(false)}>Off</button>
                <button type="button" aria-pressed={forecast} disabled={!forecastOnFile && !forecast} onClick={() => setForecast(true)}>On</button>
              </span>
            </span>
          )}
          <button type="button" className="btn btn-sm da-ltm-open" aria-expanded={entering} onClick={() => setEntering((open) => !open)}>
            {entering ? 'Close entry' : 'Enter LTM'}
          </button>
        </div>
      )}
      {!loading && borrowerId && entering && (
        <TwelveMonthEntry
          borrowerId={borrowerId}
          attributes={attributes}
          sectionOrder={shownSections}
          starts={[...(book.pinned?.start ? [book.pinned.start] : [])]}
          suggestedEnd={book.pinned?.end || book.lastEnd || null}
          onOpenSource={(event, attr, column) => openLine(event, attr, column, attr.name)}
          onSaved={() => { setEntering(false); void load(); }}
        />
      )}
      {!loading && show !== 'reported' && columns.length === 0 && periods.length > 0 && (
        <div className="xp-empty">
          {hasCase
            ? 'The underwritten case covers no reported period yet.'
            : 'No underwritten case is on file for this borrower. Load the case from the underwriting model with the Borrower financials workflow and set its columns\' basis to Underwritten.'}
        </div>
      )}

      {columns.length > 0 && shownSections.length > 0 && (
        <>
          <div className="da-sechead">
            <div className="da-tabs" role="tablist" aria-label="Period" style={{ margin: 0 }}>
              {([['quarter', 'Quarterly'], ['month', 'Monthly'], ['statement', 'Statement']] as const).map(([key, label]) => (
                <button key={key} type="button" className={grain === key ? 'on' : ''} onClick={() => setGrain(key)}>{label}</button>
              ))}
            </div>
            <div className="da-tabs" role="tablist" aria-label="Statement" style={{ margin: 0 }}>
              <button type="button" className={openSection === 'all' ? 'on' : ''} onClick={() => setSection('all')}>All</button>
              {shownSections.map((name) => (
                <button key={name} type="button" className={openSection === name ? 'on' : ''} onClick={() => setSection(name)}>{name}</button>
              ))}
            </div>
          </div>
          {shownSections.filter((name) => openSection === 'all' || name === openSection).map((name) => (
            <StatementTable
              key={name}
              title={name}
              note={SHOW_NOTE[show] || GRAIN_NOTE[grain]}
              rows={linesForSection(attributes, name, grain)}
              columns={columns}
              labelColumn={labelColumn}
              onOpen={openAttribute}
              onOpenLine={openLine}
              onOpenVariance={openVariance}
            />
          ))}
        </>
      )}
    </div>
  );
}

function StatementTable({
  title,
  note,
  rows,
  columns,
  labelColumn,
  onOpen,
  onOpenLine,
  onOpenVariance,
}: {
  title: string;
  note: string;
  rows: StatementAttribute[];
  columns: FinancialsColumn[];
  labelColumn: StatementColumn | null;
  onOpen: (event: MouseEvent, attr: StatementAttribute, column: StatementColumn | null, display: string) => void;
  onOpenLine: (event: MouseEvent, attr: StatementAttribute, column: StatementColumn | null, display: string) => void;
  onOpenVariance: (event: MouseEvent, attr: StatementAttribute, column: FinancialsColumn, display: string) => void;
}) {
  const wrap = useRef<HTMLDivElement>(null);
  const edge = columns.map((column) => column.key).join('|');
  useLayoutEffect(() => {
    const node = wrap.current;
    if (!node) return;
    const headers = [...node.querySelectorAll('thead th')];
    const label = headers[0];
    const count = headers.length - 1;
    if (!label || count === 0) return;
    const room = node.clientWidth - label.getBoundingClientRect().width;
    const minimum = 104;
    if (count * minimum <= room + 1) {
      node.style.removeProperty('--stmt-col');
      node.scrollLeft = 0;
      return;
    }
    const fit = Math.max(1, Math.floor(room / minimum));
    node.style.setProperty('--stmt-col', `${room / fit}px`);
    // Latest first: the grid opens at its left edge, on the forecast when it is on, else the twelve months.
    node.scrollLeft = 0;
  }, [edge]);
  if (rows.length === 0) return null;
  return (
    <section className="da-sec da-stmt">
      <div className="da-sechead">
        <h2>{title}</h2>
        <p>{note}</p>
      </div>
      <div className="da-gridwrap" ref={wrap}>
        <table className="da-grid da-roll">
          <colgroup>
            <col className="da-roll-label" />
            {columns.map((column) => <col key={column.key} />)}
          </colgroup>
          <thead>
            <tr>
              <th>$ millions</th>
              {columns.map((column) => (
                <th key={column.key} className={`num${column.pinned ? ' sum' : ''}${column.forecastStart ? ' cut' : ''}${column.actual ? ' actual' : ''}`}>
                  {column.label}
                  <span>{column.pinned ? [shortDay(column.end), column.sublabel].filter(Boolean).join(', ') : column.sublabel}</span>
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <tr key={row.code} className={rowClass(row)}>
                <td
                  className="attr-inspectable"
                  data-attr={row.code}
                  title="Right-click to view sources"
                  onContextMenu={(event) => onOpenLine(event, row, labelColumn, row.name)}
                >
                  {row.name}
                </td>
                {columns.map((column) => {
                  const worked = column.kind === 'variance' || column.kind === 'percent';
                  const percent = column.kind === 'percent'
                    ? variancePercentOf(row, column.actualValues?.[row.code], column.caseValues?.[row.code])
                    : null;
                  const display = column.kind === 'percent'
                    ? (row.role === 'section' ? '' : formatVariancePercent(percent))
                    : column.kind === 'variance'
                      ? formatVariance(row, column.values[row.code] ?? null)
                      : formatAmount(row, column.values[row.code] ?? null);
                  // Beside a quarter's variance, its percent, so the size of a miss reads at a glance.
                  const share = column.kind === 'variance' && !column.key.startsWith('ltm-')
                    ? variancePercentOf(row, column.actualValues?.[row.code], column.caseValues?.[row.code])
                    : null;
                  return (
                    <td
                      key={column.key}
                      className={`num attr-inspectable${column.pinned || column.key.startsWith('ltm-') ? ' sum' : ''}${column.forecastStart ? ' cut' : ''}${column.actual ? ' actual' : ''}`}
                      data-attr={row.code}
                      title={worked ? 'Right-click to see how it is worked out' : 'Right-click to view sources'}
                      onContextMenu={(event) => (worked ? onOpenVariance(event, row, column, display) : onOpen(event, row, column, display))}
                    >
                      {display}
                      {share != null && <small className="da-stmt-share">{formatVariancePercent(share)}</small>}
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}

/** The lines a twelve-month statement is entered on: stored amounts, flows and balances, in the template's order. */
function entryLines(attributes: StatementAttribute[]): StatementAttribute[] {
  return attributes.filter((attr) => !attr.formula && attr.role !== 'section' && attr.visible
    && (attr.rollup === 'SUM' || attr.rollup === 'PERIOD_END')
    && ['CURRENCY', 'NUMBER', 'DECIMAL', 'INTEGER'].includes(attr.dataType));
}

/**
 * Enter a borrower's reported twelve months (an LTM or a full year) by hand. With fewer than four quarters on file the
 * twelve months start from it and roll forward as quarters come in. Each figure is a Manual Entry value with the reason.
 */
function TwelveMonthEntry({
  borrowerId, attributes, sectionOrder, starts, suggestedEnd, onOpenSource, onSaved,
}: {
  borrowerId: string;
  attributes: StatementAttribute[];
  sectionOrder: string[];
  starts: BookColumn[];
  suggestedEnd: string | null;
  onOpenSource: (event: MouseEvent, attr: StatementAttribute, column: BookColumn) => void;
  onSaved: () => void;
}) {
  const lines = useMemo(() => entryLines(attributes), [attributes]);
  const [periodEnd, setPeriodEnd] = useState(suggestedEnd || '');
  const [periodType, setPeriodType] = useState<'LTM' | 'YEAR'>('LTM');
  const [basis, setBasis] = useState<'ACTUAL' | 'UNDERWRITTEN'>('ACTUAL');
  const [reason, setReason] = useState('');
  const [figures, setFigures] = useState<Record<string, string>>({});
  const [saving, setSaving] = useState(false);
  const [failed, setFailed] = useState<string | null>(null);
  // The statement already on file for this period end, whose figures the entry starts from.
  const onFile = starts.find((column) => column.end === periodEnd && (periodType === 'YEAR' ? column.label.startsWith('FY') : column.label.startsWith('LTM'))) || null;
  useEffect(() => {
    setFigures(onFile ? Object.fromEntries(lines.map((attr) => [attr.code, onFile.values[attr.code] == null ? '' : String(onFile.values[attr.code])])) : {});
  }, [onFile, lines]);

  const rank = (section: string) => (sectionOrder.includes(section) ? sectionOrder.indexOf(section) : sectionOrder.length);
  const sections = [...new Set(lines.map((attr) => attr.section))].sort((a, b) => rank(a) - rank(b));
  const save = async () => {
    setSaving(true);
    setFailed(null);
    const result = await graphqlMutation<{ enterStatementFigures: { written: string[] } }>(
      `mutation EnterStatementFigures($issuerId: ID!, $periodEnd: Date!, $periodType: String!, $basis: String, $figures: JSON!, $reason: String!) {
        enterStatementFigures(issuerId: $issuerId, periodEnd: $periodEnd, periodType: $periodType, basis: $basis, figures: $figures, reason: $reason)
      }`,
      { issuerId: borrowerId, periodEnd, periodType, basis, figures, reason },
    );
    setSaving(false);
    if (result.error) {
      setFailed(String(result.error.message || result.error).replace(/^\[GraphQL\]\s*/, ''));
      return;
    }
    onSaved();
  };

  return (
    <section className="da-sec da-ltm-entry" aria-label="Enter twelve months">
      <div className="da-sechead">
        <h2>Enter twelve months</h2>
        <p>Figures as reported for the twelve months, in dollars, costs as positive amounts. With fewer than four quarters on file the LTM column starts from these and rolls forward as quarters come in.</p>
      </div>
      <div className="da-ltm-key">
        <label>
          <span>Period end</span>
          <input type="date" value={periodEnd} onChange={(event) => setPeriodEnd(event.target.value)} />
        </label>
        <label>
          <span>Period</span>
          <span className="da-seg2" role="group" aria-label="Period">
            <button type="button" aria-pressed={periodType === 'LTM'} onClick={() => setPeriodType('LTM')}>Last twelve months</button>
            <button type="button" aria-pressed={periodType === 'YEAR'} onClick={() => setPeriodType('YEAR')}>Full year</button>
          </span>
        </label>
        <label>
          <span>Basis</span>
          <span className="da-seg2" role="group" aria-label="Basis">
            <button type="button" aria-pressed={basis === 'ACTUAL'} onClick={() => setBasis('ACTUAL')}>Actual</button>
            <button type="button" aria-pressed={basis === 'UNDERWRITTEN'} onClick={() => setBasis('UNDERWRITTEN')}>Underwritten</button>
          </span>
        </label>
        <label className="da-ltm-reason">
          <span>Source</span>
          <input type="text" value={reason} placeholder="Where the figures come from, e.g. CIM page 42" onChange={(event) => setReason(event.target.value)} />
        </label>
      </div>
      <div className="da-ltm-lines">
        {sections.map((section) => (
          <div key={section} className="da-ltm-group">
            <h4>{section}</h4>
            {lines.filter((attr) => attr.section === section).map((attr) => (
              <label
                key={attr.code}
                className="attr-inspectable"
                title={onFile ? 'Right-click to view sources' : undefined}
                onContextMenu={(event) => { if (onFile) onOpenSource(event, attr, onFile); else event.preventDefault(); }}
              >
                <span>{attr.name}</span>
                <input
                  inputMode="decimal"
                  aria-label={attr.name}
                  value={figures[attr.code] ?? ''}
                  onChange={(event) => setFigures((current) => ({ ...current, [attr.code]: event.target.value }))}
                />
              </label>
            ))}
          </div>
        ))}
      </div>
      {failed && <div className="xp-error">{failed}</div>}
      <div className="da-ltm-actions">
        <button type="button" className="btn btn-primary" disabled={saving || !periodEnd || !reason.trim()} onClick={() => { void save(); }}>
          {saving ? 'Saving…' : onFile ? 'Save changes' : 'Save twelve months'}
        </button>
      </div>
    </section>
  );
}


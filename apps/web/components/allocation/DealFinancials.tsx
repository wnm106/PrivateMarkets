'use client';

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type MouseEvent } from 'react';
import { pageRun } from '@/lib/deal-tabs/page-run';
import { useSurfaceDates } from '@/components/certification/CertificationScope';
import { useAttributeInspect } from '@/components/detail/AttributeInspect';
import { usePublishTab } from '@/lib/view-context';
import {
  linesForSection,
  type RegisterSection,
  type StatementAttribute,
  type StatementColumn,
  type StatementPeriod,
} from '@tapestrai/graphql/src/lib/statement-book';
import { useLatestRequest } from '@/lib/use-latest-request';
import { financialsTab, financialsView, loadFinancials, FINANCIALS_TAB, GRAIN_NOTE, formatAmount, formatCaption, formatHeadline, rowClass, shortDay } from '@/lib/deal-tabs/financials';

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
  const [attributes, setAttributes] = useState<StatementAttribute[]>([]);
  const [sections, setSections] = useState<RegisterSection[]>([]);
  const [layoutName, setLayoutName] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [grain, setGrain] = useState<'quarter' | 'month' | 'statement'>('quarter');
  const [section, setSection] = useState('all');
  const inspect = useAttributeInspect();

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
    setLoading(false);
  }, [latest, asOfDate, borrowerId, knowledgeDate]);

  useEffect(() => { void load(); }, [load]);

  const view = useMemo(
    () => financialsView({ periods, attributes, sections, asOfDate, grain, section }),
    [asOfDate, attributes, grain, periods, section, sections],
  );
  const { book, shownSections, openSection, headlines, byCode, columns, pinned, labelColumn } = view;
  usePublishTab('financials', useMemo(
    () => financialsTab({ view, loading, borrowerName, grain, layoutName }),
    [view, loading, borrowerName, grain, layoutName],
  ));

  const openAttribute = (event: MouseEvent, attr: StatementAttribute, column: StatementColumn | null, display: string) => {
    event.preventDefault();
    event.stopPropagation();
    if (!column?.entityId) return;
    inspect.open({
      entityId: column.entityId,
      entityName: column.entityName || borrowerName || shortDay(column.end),
      attributeCode: attr.code,
      attributeName: attr.name,
      dataType: attr.dataType,
      value: display,
      domainCode: 'STATEMENT_PERIOD',
      onChanged: () => { void load(); },
    });
  };

  return (
    <div className="da da-report">
      <section className="da-sec">
        <div className="da-sechead">
          <h2>Financials</h2>
          <p>
            {borrowerName || 'Borrower'}
            {book.firstEnd && book.lastEnd ? `: statements from ${shortDay(book.firstEnd)} to ${shortDay(book.lastEnd)}. ` : ': '}
            {pinned?.end ? `Actuals run through ${shortDay(pinned.end)}; later periods are forecast.` : 'No reported periods yet.'}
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
                  <small>{formatCaption(attr, pinned, byCode) || shortDay(pinned.end)}</small>
                </div>
              ))}
            </div>
          </div>
        )}
      </section>

      {(error || book.error) && <div className="xp-error">{error || book.error}</div>}
      {loading && <div className="xp-empty">Loading financials…</div>}
      {!loading && !borrowerId && <div className="xp-empty">This deal has no borrower, so there are no financials.</div>}
      {!loading && borrowerId && periods.length === 0 && <div className="xp-empty">No quarterly statements for this borrower.</div>}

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
              note={GRAIN_NOTE[grain]}
              rows={linesForSection(attributes, name, grain)}
              columns={columns}
              labelColumn={labelColumn}
              onOpen={openAttribute}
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
}: {
  title: string;
  note: string;
  rows: StatementAttribute[];
  columns: StatementColumn[];
  labelColumn: StatementColumn | null;
  onOpen: (event: MouseEvent, attr: StatementAttribute, column: StatementColumn | null, display: string) => void;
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
    node.scrollLeft = node.scrollWidth;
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
                  <span>{column.pinned ? shortDay(column.end) : column.sublabel}</span>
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
                  onContextMenu={(event) => onOpen(event, row, labelColumn, row.name)}
                >
                  {row.name}
                </td>
                {columns.map((column) => {
                  const display = formatAmount(row, column.values[row.code] ?? null);
                  return (
                    <td
                      key={column.key}
                      className={`num attr-inspectable${column.pinned ? ' sum' : ''}${column.forecastStart ? ' cut' : ''}${column.actual ? ' actual' : ''}`}
                      data-attr={row.code}
                      title="Right-click to view sources"
                      onContextMenu={(event) => onOpen(event, row, column, display)}
                    >
                      {display}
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

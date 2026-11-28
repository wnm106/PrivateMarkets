'use client';

import { useCallback, useEffect, useMemo, useRef, useState, type MouseEvent, type ReactNode } from 'react';
import { defineSurface, type SurfaceDerivation } from '@tapestrai/surface-sdk';
import { useSurfaceHost } from '@tapestrai/surface-sdk/react';
import { manifest } from './manifest';
import { FUND_INDEX_CSS } from './styles';
import { fmtCount, fmtDay, fmtMoney, fmtPct, loadBook, sortFunds, SORTS, type Book, type Figures, type FundRow, type SortKey } from './data';

const LIVE = 'live positions (a market value above zero, not a pre-trade scenario)';
const DRY = 'Cash, plus commitments not yet called, plus what the credit facility can still lend (its commitment capped by the borrowing base, less what is drawn).';

// ---------- values that answer right-click ----------

/** A value read from one attribute of one record. Right-click opens its sources. */
function Bound({ entityId, entityName, domainCode, code, name, shown }: { entityId: string; entityName: string; domainCode: string; code: string; name: string; shown: string }) {
  const host = useSurfaceHost();
  const open = useCallback((event: MouseEvent) => {
    event.preventDefault();
    host.inspectAttribute({ entityId, entityName, domainCode, attributeCode: code, attributeName: name, value: shown });
  }, [host, entityId, entityName, domainCode, code, name, shown]);
  return <span className="attr-inspectable x-bound" data-attr={code} title={`${name}: right-click for sources`} onContextMenu={open}>{shown}</span>;
}

/** A figure worked out from others. Right-click opens how, with the records behind it. */
function Derived({ name, how, children, className }: { name: string; how: () => SurfaceDerivation; children: ReactNode; className?: string }) {
  const host = useSurfaceHost();
  return (
    <span
      className={`x-derived${className ? ` ${className}` : ''}`}
      data-derived={name}
      title={`${name}: right-click to see how it is worked out`}
      onContextMenu={(event) => { event.preventDefault(); host.inspectDerived(how()); }}
    >
      {children}
    </span>
  );
}

const Nil = () => <span className="x-nil" title="Nothing recorded">—</span>;

// ---------- how each figure is worked out ----------

type FigureKey = 'nav' | 'marketValue' | 'positions' | 'cash' | 'commitments' | 'calledPct' | 'dryPowder' | 'breaches' | 'funds';

const FIGURE_INFO: Record<FigureKey, { label: string; show: (f: Figures) => string; formula: string }> = {
  funds: { label: 'Funds', show: (f) => fmtCount(f.funds), formula: 'Every fund you can see, counted by group.' },
  nav: { label: 'NAV', show: (f) => fmtMoney(f.nav), formula: 'The sum of each fund’s NAV, over funds that record one.' },
  marketValue: { label: 'Market value', show: (f) => fmtMoney(f.marketValue), formula: `The sum of MARKET_VALUE over every fund’s ${LIVE}.` },
  positions: { label: 'Positions', show: (f) => fmtCount(f.positions), formula: `The count of every fund’s ${LIVE}.` },
  cash: { label: 'Cash', show: (f) => fmtMoney(f.cash), formula: 'The sum of each fund’s cash balance. A CLO’s cash is its principal collection account balance.' },
  commitments: { label: 'Commitments', show: (f) => fmtMoney(f.commitments), formula: 'The sum of total LP commitments, over funds that record them.' },
  calledPct: { label: 'Called', show: (f) => fmtPct(f.calledPct), formula: 'Capital called to date (funded calls dated on or before the As Of date) as a share of commitments, over funds that record commitments.' },
  dryPowder: { label: 'Dry powder', show: (f) => (f.dryPowder ? fmtMoney(f.dryPowder) : '—'), formula: `The sum of each fund’s dry powder. ${DRY}` },
  breaches: { label: 'Breaches', show: (f) => fmtCount(f.breaches), formula: 'Tests in breach: the compliance engine’s latest stored result for each rule a fund is scored on.' },
};

/** A total over funds: the figure, and each fund's part of it. */
function acrossHow(title: string, key: FigureKey, total: Figures, funds: readonly FundRow[]): SurfaceDerivation {
  const info = FIGURE_INFO[key];
  const parts = [...funds]
    .filter((f) => (key === 'funds' ? true : key === 'breaches' ? f.breaches > 0 : key === 'calledPct' ? f.commitments != null : (f[key] ?? 0) !== 0))
    .sort((a, b) => (key === 'funds' || key === 'calledPct' ? a.fundName.localeCompare(b.fundName) : Number(b[key] ?? 0) - Number(a[key] ?? 0)));
  const rows = parts.slice(0, 14).map((f) => ({ label: f.fundName, sub: f.groupLabel, value: key === 'funds' ? '' : info.show(f) }));
  return { title: `${title} · ${info.label}`, value: info.show(total), formula: info.formula, rows, more: Math.max(0, parts.length - rows.length) || undefined };
}

function positionsHow(f: FundRow, title: string, value: string, asOf: string): SurfaceDerivation {
  return {
    title: `${f.fundName} · ${title}`,
    value,
    formula: `${f.positions} ${LIVE} as of ${fmtDay(asOf)}, ${fmtMoney(f.marketValue)} of market value in all. The largest are listed.`,
    rows: f.livePositions.map((p) => ({
      label: p.name,
      value: fmtMoney(p.marketValue),
      source: { entityId: p.id, entityName: p.name, domainCode: 'POSITION', attributeCode: 'MARKET_VALUE', attributeName: 'Market value', value: fmtMoney(p.marketValue) },
    })),
    more: Math.max(0, f.positions - f.livePositions.length) || undefined,
  };
}

const fundSource = (f: FundRow, attributeCode: string, attributeName: string, value: string) => ({ entityId: f.fundId, entityName: f.fundName, domainCode: 'FUND', attributeCode, attributeName, value });

function calledHow(f: FundRow, asOf: string): SurfaceDerivation {
  return {
    title: `${f.fundName} · Called`,
    value: fmtPct(f.calledPct),
    formula: `Funded capital calls dated on or before ${fmtDay(asOf)}, as a share of total commitments.`,
    rows: [
      { label: 'Capital called', value: fmtMoney(f.called) },
      { label: 'Commitments', value: fmtMoney(f.commitments), source: fundSource(f, 'FUND_TOTAL_COMMITMENTS', 'Total commitments', fmtMoney(f.commitments)) },
      { label: 'Not yet called', value: fmtMoney(f.uncalled) },
    ],
  };
}

function dryHow(f: FundRow): SurfaceDerivation {
  return {
    title: `${f.fundName} · Dry powder`,
    value: fmtMoney(f.dryPowder),
    formula: `${DRY} A part the fund does not record counts as none, and so does a negative one.`,
    rows: [
      {
        label: 'Cash', sub: f.cashSource === 'CLO_ACCOUNTS' ? 'Principal collection accounts' : undefined, value: fmtMoney(f.cash),
        source: f.cashSource === 'FUND' ? fundSource(f, 'FUND_CASH_BALANCE', 'Cash balance', fmtMoney(f.cash)) : undefined,
      },
      { label: 'Commitments not yet called', value: fmtMoney(f.uncalled) },
      { label: 'Facility availability', value: fmtMoney(f.facilityAvailability) },
    ],
  };
}

function breachHow(f: FundRow, resultsAsOf: string | null): SurfaceDerivation {
  return {
    title: `${f.fundName} · Breaches`,
    value: fmtCount(f.breaches),
    formula: `Tests in breach among the ${f.testsScored} the compliance engine scored for this fund, from its latest stored result for each rule${resultsAsOf ? ` (newest ${fmtDay(resultsAsOf)})` : ''}. ${f.warnings} more are warnings.`,
    rows: f.breachTests.slice(0, 14).map((t) => ({ label: t.ruleName, sub: t.group || undefined, value: t.evaluatedAt ? fmtDay(t.evaluatedAt) : 'In breach' })),
    more: Math.max(0, f.breachTests.length - 14) || undefined,
  };
}

function cashHow(f: FundRow): SurfaceDerivation {
  return {
    title: `${f.fundName} · Cash`,
    value: fmtMoney(f.cash),
    formula: 'A CLO records no fund cash balance. Its cash is the balance of its principal collection accounts, the cash it can reinvest. Each account is on the CLO’s Liabilities tab.',
  };
}

// ---------- cells ----------

function FundCells({ f, book }: { f: FundRow; book: Book }) {
  const asOf = book.asOfDate;
  return (
    <>
      <td className="num">{f.nav == null ? <Nil /> : <Bound entityId={f.fundId} entityName={f.fundName} domainCode="FUND" code="NAV" name="NAV" shown={fmtMoney(f.nav)} />}</td>
      <td className="num">{f.positions ? <Derived name={`${f.fundName} market value`} how={() => positionsHow(f, 'Market value', fmtMoney(f.marketValue), asOf)}>{fmtMoney(f.marketValue)}</Derived> : <Nil />}</td>
      <td className="num">{f.positions ? <Derived name={`${f.fundName} positions`} how={() => positionsHow(f, 'Positions', fmtCount(f.positions), asOf)}>{fmtCount(f.positions)}</Derived> : <Nil />}</td>
      <td className="num">
        {f.cashSource === 'FUND' ? <Bound entityId={f.fundId} entityName={f.fundName} domainCode="FUND" code="FUND_CASH_BALANCE" name="Cash balance" shown={fmtMoney(f.cash)} />
          : f.cashSource === 'CLO_ACCOUNTS' ? <Derived name={`${f.fundName} cash`} how={() => cashHow(f)}>{fmtMoney(f.cash)}</Derived> : <Nil />}
      </td>
      <td className="num">{f.commitments == null ? <Nil /> : <Bound entityId={f.fundId} entityName={f.fundName} domainCode="FUND" code="FUND_TOTAL_COMMITMENTS" name="Total commitments" shown={fmtMoney(f.commitments)} />}</td>
      <td className="num">{f.calledPct == null ? <Nil /> : <Derived name={`${f.fundName} called`} how={() => calledHow(f, asOf)}>{fmtPct(f.calledPct)}</Derived>}</td>
      <td className="num">{f.dryPowder ? <Derived name={`${f.fundName} dry powder`} how={() => dryHow(f)}>{fmtMoney(f.dryPowder)}</Derived> : <Nil />}</td>
      <td className="num">
        {f.testsScored ? <Derived name={`${f.fundName} breaches`} className={f.breaches ? 'x-dn' : undefined} how={() => breachHow(f, book.resultsAsOf)}>{fmtCount(f.breaches)}</Derived> : <span className="x-nil" title="No test is scored for this fund">—</span>}
      </td>
    </>
  );
}

const TOTAL_KEYS: FigureKey[] = ['nav', 'marketValue', 'positions', 'cash', 'commitments', 'calledPct', 'dryPowder', 'breaches'];

function TotalCells({ title, figures, funds }: { title: string; figures: Figures; funds: readonly FundRow[] }) {
  return (
    <>
      {TOTAL_KEYS.map((key) => {
        const shown = FIGURE_INFO[key].show(figures);
        return (
          <td key={key} className="num">
            {shown === '—' ? <Nil /> : <Derived name={`${title} ${FIGURE_INFO[key].label}`} className={key === 'breaches' && figures.breaches ? 'x-dn' : undefined} how={() => acrossHow(title, key, figures, funds)}>{shown}</Derived>}
          </td>
        );
      })}
    </>
  );
}

// ---------- the page ----------

const COLUMNS: SortKey[] = ['nav', 'marketValue', 'positions', 'cash', 'commitments', 'calledPct', 'dryPowder', 'breaches'];
const RIBBON: FigureKey[] = ['funds', 'nav', 'marketValue', 'positions', 'cash', 'dryPowder', 'breaches'];

function FundIndex() {
  const host = useSurfaceHost();
  const [sortParam, setSortParam] = host.useQueryParam('sort');
  const sort: SortKey = sortParam && sortParam.replace(/^-/, '') in SORTS ? (sortParam.replace(/^-/, '') as SortKey) : 'name';
  const desc = Boolean(sortParam?.startsWith('-'));
  const [book, setBook] = useState<Book | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const run = useRef(0);

  const load = useCallback(async () => {
    const ticket = ++run.current;
    setLoading(true);
    setError(null);
    const r = await loadBook(host);
    if (ticket !== run.current) return;
    setLoading(false);
    if (r.error || !r.book) setError(r.error || 'Nothing came back.');
    else setBook(r.book);
  }, [host]);
  useEffect(() => { void load(); }, [host.asOfDate, host.knowledgeDate]);

  host.useCrumbs([{ label: 'Fund surface' }]);
  host.usePublishFocus(null);
  const published = useMemo(() => ({
    funds: {
      label: 'Funds',
      purpose: 'Every fund with the same headline figures for every fund type, grouped by fund type, with group and firm totals.',
      howToRead: `Amounts are dollars as of the As Of date. Market value and positions are over ${LIVE}. Dry powder is: ${DRY} Called is capital called as a share of commitments. Breaches are the compliance engine’s latest stored results, not rescored at the As Of date. A null figure is one the fund does not record.`,
      data: !book ? null : {
        asOf: book.asOfDate,
        breachesLastScored: book.resultsAsOf,
        totals: book.totals,
        groups: book.groups.map((g) => ({ group: g.label, funds: g.funds, nav: g.nav, marketValue: g.marketValue, positions: g.positions, cash: g.cash, commitments: g.commitments, calledPct: g.calledPct, dryPowder: g.dryPowder, breaches: g.breaches })),
        funds: book.funds.map((f) => ({ fund: f.fundName, group: f.groupLabel, nav: f.nav, marketValue: Math.round(f.marketValue), positions: f.positions, cash: f.cash, commitments: f.commitments, calledPct: f.calledPct == null ? null : Math.round(f.calledPct * 10) / 10, dryPowder: Math.round(f.dryPowder), breaches: f.breaches })),
      },
    },
  }), [book]);
  host.usePublishTabs(published);

  const chooseSort = (key: SortKey) => {
    const nextDesc = sort === key ? !desc : key !== 'name';
    const value = `${nextDesc ? '-' : ''}${key}`;
    setSortParam(value === 'name' ? null : value);
  };

  return (
    <div className="view-fade da fx">
      <style>{FUND_INDEX_CSS}</style>
      <header className="da-ribbon">
        <div className="da-title">
          <span className="da-chip">Funds</span>
          <h1>Fund surface</h1>
          <p>{book ? `As of ${fmtDay(book.asOfDate)}. ` : ''}Open a fund for its NAV, pacing, capital activity, returns, liquidity, investors and exposure.</p>
        </div>
        <div className="da-facts">
          {RIBBON.map((key) => (
            <div key={key} className={`da-fact${key === 'funds' ? ' big' : ''}`}>
              <span>{FIGURE_INFO[key].label}</span>
              <strong>
                {!book ? '—' : FIGURE_INFO[key].show(book.totals) === '—' ? <Nil /> : (
                  <Derived name={`All funds ${FIGURE_INFO[key].label}`} className={key === 'breaches' && book.totals.breaches ? 'x-dn' : undefined} how={() => acrossHow('All funds', key, book.totals, book.funds)}>
                    {FIGURE_INFO[key].show(book.totals)}
                  </Derived>
                )}
              </strong>
            </div>
          ))}
        </div>
      </header>

      {error && <div className="xp-error" role="alert">Could not load the funds: {error} <button className="btn btn-sm" onClick={() => void load()}>Try again</button></div>}
      {book && book.errors.length > 0 && <p className="x-note">{book.errors.slice(0, 3).join('; ')}</p>}
      {loading && !book && <div className="xp-empty" role="status">Reading every fund…</div>}
      {loading && book && <p className="x-note" role="status">Refreshing…</p>}
      {book && book.funds.length === 0 && <div className="xp-empty">No funds yet.</div>}

      {book && book.funds.length > 0 && (
        <div className="x-frame">
          <table className="da-grid x-table">
            <thead>
              <tr>
                {(['name', ...COLUMNS] as SortKey[]).map((key) => (
                  <th key={key} className={key === 'name' ? 'x-name' : 'num'} aria-sort={sort === key ? (desc ? 'descending' : 'ascending') : 'none'}>
                    <button type="button" className="x-sort" onClick={() => chooseSort(key)} title={`Sort by ${SORTS[key].label.toLowerCase()}`}>
                      {SORTS[key].label}{sort === key ? (desc ? ' ↓' : ' ↑') : ''}
                    </button>
                  </th>
                ))}
              </tr>
            </thead>
            {book.groups.map((g) => {
              const members = sortFunds(book.funds.filter((f) => f.groupKey === g.key), sort, desc);
              return (
                <tbody key={g.key}>
                  <tr className="x-group">
                    <td className="x-name"><b>{g.label}</b> <span className="x-mut">{fmtCount(g.funds)} fund{g.funds === 1 ? '' : 's'}</span></td>
                    <TotalCells title={g.label} figures={g} funds={members} />
                  </tr>
                  {members.map((f) => (
                    <tr key={f.fundId}>
                      <td className="x-name">
                        <a className="x-rec" href={host.href(`/funds/${f.fundId}/overview`)}>{f.fundName}</a>
                        {f.description && <small>{f.description}</small>}
                      </td>
                      <FundCells f={f} book={book} />
                    </tr>
                  ))}
                </tbody>
              );
            })}
            <tbody>
              <tr className="x-total">
                <td className="x-name"><b>All funds</b> <span className="x-mut">{fmtCount(book.totals.funds)} fund{book.totals.funds === 1 ? '' : 's'}</span></td>
                <TotalCells title="All funds" figures={book.totals} funds={book.funds} />
              </tr>
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

export default defineSurface({ manifest, Component: FundIndex });

'use client';

import { useCallback, useEffect, useMemo, useRef, useState, type MouseEvent, type ReactNode } from 'react';
import { defineSurface, type SurfaceDerivation, type SurfaceGridColumn } from '@tapestrai/surface-sdk';
import { useSurfaceHost } from '@tapestrai/surface-sdk/react';
import { manifest } from './manifest';
import { FUND_INDEX_CSS } from './styles';
import { fmtCount, fmtDay, fmtMoney, fmtPct, loadBook, totalOf, type Book, type Figures, type FundRow } from './data';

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
function acrossHow(title: string, key: FigureKey, total: Figures, funds: readonly FundRow[], scope?: Book['scope']): SurfaceDerivation {
  const info = FIGURE_INFO[key];
  const scoped = scope ? ` Only the funds in the ${scope.name} scope are counted; ${plural(scope.outside)} outside it ${scope.outside === 1 ? 'is' : 'are'} left out.` : '';
  const parts = [...funds]
    .filter((f) => (key === 'funds' ? true : key === 'breaches' ? f.breaches > 0 : key === 'calledPct' ? f.commitments != null : (f[key] ?? 0) !== 0))
    .sort((a, b) => (key === 'funds' || key === 'calledPct' ? a.fundName.localeCompare(b.fundName) : Number(b[key] ?? 0) - Number(a[key] ?? 0)));
  const rows = parts.slice(0, 14).map((f) => ({ label: f.fundName, sub: f.groupLabel, value: key === 'funds' ? '' : info.show(f) }));
  return { title: `${title} · ${info.label}`, value: info.show(total), formula: `${info.formula}${scoped}`, rows, more: Math.max(0, parts.length - rows.length) || undefined };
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

type ColumnKey = Exclude<FigureKey, 'funds'>;
const COLUMNS: ColumnKey[] = ['nav', 'marketValue', 'positions', 'cash', 'commitments', 'calledPct', 'dryPowder', 'breaches'];

/** One fund's figure in one column, bound to its attribute or to how it is worked out. */
function fundCell(key: ColumnKey, f: FundRow, book: Book): ReactNode {
  const asOf = book.asOfDate;
  switch (key) {
    case 'nav': return f.nav == null ? <Nil /> : <Bound entityId={f.fundId} entityName={f.fundName} domainCode="FUND" code="NAV" name="NAV" shown={fmtMoney(f.nav)} />;
    case 'marketValue': return f.positions ? <Derived name={`${f.fundName} market value`} how={() => positionsHow(f, 'Market value', fmtMoney(f.marketValue), asOf)}>{fmtMoney(f.marketValue)}</Derived> : <Nil />;
    case 'positions': return f.positions ? <Derived name={`${f.fundName} positions`} how={() => positionsHow(f, 'Positions', fmtCount(f.positions), asOf)}>{fmtCount(f.positions)}</Derived> : <Nil />;
    case 'cash': return f.cashSource === 'FUND' ? <Bound entityId={f.fundId} entityName={f.fundName} domainCode="FUND" code="FUND_CASH_BALANCE" name="Cash balance" shown={fmtMoney(f.cash)} />
      : f.cashSource === 'CLO_ACCOUNTS' ? <Derived name={`${f.fundName} cash`} how={() => cashHow(f)}>{fmtMoney(f.cash)}</Derived> : <Nil />;
    case 'commitments': return f.commitments == null ? <Nil /> : <Bound entityId={f.fundId} entityName={f.fundName} domainCode="FUND" code="FUND_TOTAL_COMMITMENTS" name="Total commitments" shown={fmtMoney(f.commitments)} />;
    case 'calledPct': return f.calledPct == null ? <Nil /> : <Derived name={`${f.fundName} called`} how={() => calledHow(f, asOf)}>{fmtPct(f.calledPct)}</Derived>;
    case 'dryPowder': return f.dryPowder ? <Derived name={`${f.fundName} dry powder`} how={() => dryHow(f)}>{fmtMoney(f.dryPowder)}</Derived> : <Nil />;
    case 'breaches': return f.testsScored
      ? <Derived name={`${f.fundName} breaches`} className={f.breaches ? 'x-dn' : undefined} how={() => breachHow(f, book.resultsAsOf)}>{fmtCount(f.breaches)}</Derived>
      : <span className="x-nil" title="No test is scored for this fund">—</span>;
  }
}

/** The value a column sorts and filters on. A figure the fund does not record is blank. */
function columnValue(key: ColumnKey, f: FundRow): number | null {
  if (key === 'marketValue' || key === 'positions') return f.positions ? f[key] : null;
  if (key === 'dryPowder') return f.dryPowder || null;
  if (key === 'breaches') return f.testsScored ? f.breaches : null;
  if (key === 'cash') return f.cashSource === 'NONE' ? null : f.cash;
  return f[key];
}

/** A group's or the firm's figure: a total over the funds shown, opening each fund's part. */
function totalCell(key: ColumnKey, title: string, figures: Figures, funds: readonly FundRow[], scope: Book['scope']): ReactNode {
  const shown = FIGURE_INFO[key].show(figures);
  if (shown === '—') return <Nil />;
  return <Derived name={`${title} ${FIGURE_INFO[key].label}`} className={key === 'breaches' && figures.breaches ? 'x-dn' : undefined} how={() => acrossHow(title, key, figures, funds, scope)}>{shown}</Derived>;
}

const parentOf = (f: FundRow) => f.parentFundId;

const plural = (n: number) => `${fmtCount(n)} fund${n === 1 ? '' : 's'}`;
/** "13 funds", or "2 of 13 funds" when a search or filter hides some. */
const countLabel = (shown: number, of: number) => (shown === of ? plural(of) : `${fmtCount(shown)} of ${plural(of)}`);

// ---------- the page ----------

const RIBBON: FigureKey[] = ['funds', 'nav', 'marketValue', 'positions', 'cash', 'dryPowder', 'breaches'];

interface Shown { funds: readonly FundRow[]; search: string; active: boolean }

function FundIndex() {
  const host = useSurfaceHost();
  const sort = host.useQueryParam('sort');
  const [book, setBook] = useState<Book | null>(null);
  const [shown, setShown] = useState<Shown | null>(null);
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
  const nameOf = useMemo(() => new Map((book?.funds ?? []).map((f) => [f.fundId, f.fundName])), [book]);
  const published = useMemo(() => ({
    funds: {
      label: 'Funds',
      purpose: 'Every fund with the same headline figures for every fund type, grouped by fund type, with group and firm totals. A child fund (a sleeve, feeder or financing vehicle) is nested under its parent, folded away on screen until the user opens it.',
      howToRead: `A fund with a parent names it in "parent" and is listed under it, in the group of the fund at the top of its family, whatever its own structure. Each fund row shows that fund's own figures; group and firm totals add every fund in them, parents and children alike. Amounts are dollars as of the As Of date. Market value and positions are over ${LIVE}. Dry powder is: ${DRY} Called is capital called as a share of commitments. Breaches are the compliance engine’s latest stored results, not rescored at the As Of date. A null figure is one the fund does not record. On screen a parent's children start collapsed: the user opens one with the arrow beside its name (which shows how many funds sit under it) or all with Expand all; data here lists every fund either way, and a collapsed fund still counts in group and firm totals. A search or filter shows every matching fund, collapsed or not. When the user has searched or filtered, shownOnScreen lists the funds they can see, and the group and firm rows on screen total only those. When scope is set, the user's view scope (picked in the top bar) narrows the list: only funds in it are listed, and every group and firm total, the headline figures included, adds only those; scope.outside counts the funds left out. Each listed fund's own figures are all of its own, not narrowed. A child fund whose parent is outside the scope is listed at the top of its own family.`,
      data: !book ? null : {
        asOf: book.asOfDate,
        scope: book.scope,
        breachesLastScored: book.resultsAsOf,
        totals: book.totals,
        groups: book.groups.map((g) => ({ group: g.label, funds: g.funds, nav: g.nav, marketValue: g.marketValue, positions: g.positions, cash: g.cash, commitments: g.commitments, calledPct: g.calledPct, dryPowder: g.dryPowder, breaches: g.breaches })),
        funds: book.funds.map((f) => ({ fund: f.fundName, parent: f.parentFundId ? nameOf.get(f.parentFundId) ?? null : null, group: f.groupLabel, nav: f.nav, marketValue: Math.round(f.marketValue), positions: f.positions, cash: f.cash, commitments: f.commitments, calledPct: f.calledPct == null ? null : Math.round(f.calledPct * 10) / 10, dryPowder: Math.round(f.dryPowder), breaches: f.breaches })),
        shownOnScreen: shown?.active ? { search: shown.search || null, funds: shown.funds.map((f) => f.fundName), totals: totalOf(shown.funds) } : null,
      },
    },
  }), [book, shown, nameOf]);
  host.usePublishTabs(published);

  const groupInfo = useMemo(() => new Map((book?.groups ?? []).map((g) => [g.key, g])), [book]);
  const columns = useMemo<SurfaceGridColumn<FundRow, Figures>[]>(() => !book ? [] : [
    {
      id: 'name',
      header: 'Fund',
      value: (f) => f.fundName,
      searchText: (f) => `${f.description ?? ''} ${f.groupLabel}`,
      cell: (f) => (
        <span className="x-name">
          <a className="x-rec" href={host.href(`/funds/${f.fundId}/overview`)}>{f.fundName}</a>
          {f.description && <small>{f.description}</small>}
        </span>
      ),
      minWidth: 300,
      flex: 2.4,
    },
    ...COLUMNS.map((key): SurfaceGridColumn<FundRow, Figures> => ({
      id: key,
      header: FIGURE_INFO[key].label,
      kind: 'number',
      value: (f) => columnValue(key, f),
      cell: (f) => fundCell(key, f, book),
      total: (figures, funds, label) => totalCell(key, label === 'Total' ? 'All funds' : groupInfo.get(label)?.label ?? label, figures, funds, book.scope),
    })),
  ], [book, groupInfo, host]);

  const groupBy = useMemo(() => ({
    key: (f: FundRow) => f.groupKey,
    order: (book?.groups ?? []).map((g) => g.key),
    label: (key: string, funds: readonly FundRow[]) => {
      const g = groupInfo.get(key);
      return <><b className="x-group-name">{g?.label ?? key}</b> <span className="x-mut">{countLabel(funds.length, g?.funds ?? funds.length)}</span></>;
    },
  }), [book, groupInfo]);
  const totalLabel = useCallback((funds: readonly FundRow[]) => (
    <><b>All funds</b> <span className="x-mut">{countLabel(funds.length, book?.totals.funds ?? funds.length)}</span></>
  ), [book]);
  const onShownChange = useCallback((funds: readonly FundRow[], state: { search: string; active: boolean }) => setShown({ funds, ...state }), []);

  return (
    <div className="view-fade da fx">
      <style>{FUND_INDEX_CSS}</style>
      <header className="da-ribbon">
        <div className="da-title">
          <span className="da-chip">Funds</span>
          <h1>Fund surface</h1>
          <p>{book ? `As of ${fmtDay(book.asOfDate)}. ` : ''}{book?.scope ? `Funds in the ${book.scope.name} scope. ` : ''}Open a fund for its NAV, pacing, capital activity, returns, liquidity, investors and exposure.</p>
        </div>
        <div className="da-facts">
          {RIBBON.map((key) => (
            <div key={key} className={`da-fact${key === 'funds' ? ' big' : ''}`}>
              <span>{FIGURE_INFO[key].label}</span>
              <strong>
                {!book ? '—' : FIGURE_INFO[key].show(book.totals) === '—' ? <Nil /> : (
                  <Derived name={`All funds ${FIGURE_INFO[key].label}`} className={key === 'breaches' && book.totals.breaches ? 'x-dn' : undefined} how={() => acrossHow('All funds', key, book.totals, book.funds, book.scope)}>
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
      {book && book.funds.length === 0 && <div className="xp-empty">{book.scope ? `No fund is in the ${book.scope.name} scope. Pick Every record in Scope to see all ${plural(book.scope.outside)}.` : 'No funds yet.'}</div>}

      {book && book.funds.length > 0 && (
        <host.Grid<FundRow, Figures>
          rows={book.funds}
          columns={columns}
          rowId={(f) => f.fundId}
          totals={totalOf}
          groupBy={groupBy}
          parentId={parentOf}
          collapseChildren
          totalLabel={totalLabel}
          search={{ placeholder: 'Search funds, descriptions and fund types', noun: ['fund', 'funds'] }}
          sort={sort}
          onShownChange={onShownChange}
          rowHeight={54}
          height="calc(100vh - 330px)"
          emptyMessage="No fund matches the search and filters."
        />
      )}
    </div>
  );
}

export default defineSurface({ manifest, Component: FundIndex });

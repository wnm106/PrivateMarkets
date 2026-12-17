'use client';

import { useCallback, useMemo } from 'react';
import type { SurfaceGridColumn } from '@tapestrai/surface-sdk';
import { useSurfaceHost } from '@tapestrai/surface-sdk/react';
import type { Holding, Vehicle } from '../lib/data';
import { ATTR } from '../lib/data';
import { onIssuer, onPosition, onSecurity, recordPath } from '../lib/binds';
import { collateralHow, countHow, diversityHow, parHow } from '../lib/how';
import { fmtBps, fmtDay, fmtNum, fmtPct, fmtUsd, fmtYears, words } from '../lib/format';
import { COLLATERAL_VIEWS, COLLATERAL_VIEW_LABEL, type CollateralView, byIndustry, byMaturityYear, byObligor, byRating, flagWords, type Bucket } from '../lib/view';
import { Bound, BoundOr, Derived, Empty, RecordLink } from './common';

export { COLLATERAL_VIEWS, type CollateralView };

const sumPar = (rows: readonly { par: number }[]) => rows.reduce((s, r) => s + r.par, 0);

function Flags({ h }: { h: Holding }) {
  const flags: Array<{ text: string; code: string; on: 'security' | 'position'; bad?: boolean }> = [];
  if (h.defaulted) flags.push({ text: 'Defaulted', code: ATTR.defaulted, on: 'security', bad: true });
  if (h.ccc) flags.push({ text: 'CCC', code: ATTR.ccc, on: 'security', bad: true });
  if (h.covLite) flags.push({ text: 'Cov-lite', code: ATTR.covLite, on: 'security' });
  if (h.fixedRate) flags.push({ text: 'Fixed', code: ATTR.fixedRate, on: 'security' });
  if (h.discount) flags.push({ text: 'Discount', code: ATTR.discount, on: 'position' });
  if (!flags.length) return <span className="x-nil">—</span>;
  return (
    <span className="x-flags">
      {flags.map((f) => {
        const bind = f.on === 'security' ? onSecurity(h, f.code, f.text) : onPosition(h, f.code, f.text);
        return bind ? <Bound key={f.text} {...bind} value="Yes" className={`x-flag${f.bad ? ' bad' : ''}`}>{f.text}</Bound> : <span key={f.text} className="x-flag">{f.text}</span>;
      })}
    </span>
  );
}

/**
 * An issuer attribute as this CLO reads it. When the manager has set their own value it shows that value, marked,
 * and right-click says what the global value is, why it was replaced and by whom; else the attribute's own sources.
 */
function IssuerValue({ h, code, name, value }: { h: Holding; code: string; name: string; value: string | null }) {
  const o = h.overrides[code];
  if (!o) return <BoundOr bind={onIssuer(h, code, name)} value={value} shown={value || ''} />;
  const shown = value || o.value;
  return (
    <Derived name={`${name}, overridden`} how={() => countHow(`${h.issuer} · ${name}`, shown, `The manager of this CLO has set their own ${name.toLowerCase()} for ${h.issuer}. The compliance engine reads it in place of the global value for this CLO only, so the tests, pro forma and reports use it too.`, [
      { label: 'Global value', value: o.globalValue ?? '—', bind: onIssuer(h, code, name) ?? undefined },
      { label: 'This CLO reads', value: shown },
      { label: 'Reason', value: o.reason },
      { label: 'Set by', value: o.by || '—', sub: `from ${fmtDay(o.validFrom)}` },
    ])}>
      {shown} <span className="x-chip x-ovtag" title={`Overridden for this CLO: the global value is ${o.globalValue ?? 'not recorded'}`}>override</span>
    </Derived>
  );
}

/** Every holding, in the platform grid: search, sort, a filter under each header, totals over the rows left. */
function HoldingsGrid({ v, sort }: { v: Vehicle; sort: [string | null, (value: string | null) => void] }) {
  const host = useSurfaceHost();
  const c = v.collateral;
  interface Totals { par: number; count: number; rows: readonly Holding[] }
  const totals = useCallback((rows: readonly Holding[]): Totals => ({ par: sumPar(rows), count: rows.length, rows }), []);
  const label = (rows: readonly Holding[]) => (rows.length === v.holdings.length ? 'All holdings' : 'Rows shown');
  const shareOf = (par: number) => (c.par ? (par / c.par) * 100 : null);
  const columns: SurfaceGridColumn<Holding, Totals>[] = [
    {
      id: 'loan', header: 'Loan', kind: 'text', minWidth: 220, flex: 2,
      value: (h) => h.name,
      cell: (h) => (h.securityId ? <RecordLink path={recordPath.security(h.securityId)}>{h.name}</RecordLink> : <RecordLink path={recordPath.position(h.positionId)}>{h.name}</RecordLink>),
    },
    {
      id: 'obligor', header: 'Obligor', kind: 'text', minWidth: 180, flex: 1.5,
      value: (h) => h.issuer || null,
      cell: (h) => (h.issuerId ? <RecordLink path={recordPath.issuer(h.issuerId)}>{h.issuer}</RecordLink> : h.issuer ? <span>{h.issuer}</span> : <span className="x-nil">—</span>),
    },
    {
      id: 'group', header: 'Obligor group', kind: 'text', minWidth: 160, flex: 1,
      value: (h) => h.obligorGroup,
      cell: (h) => <IssuerValue h={h} code={ATTR.obligorGroup} name="Obligor group" value={h.obligorGroup} />,
    },
    { id: 'industry', header: 'Industry', kind: 'text', minWidth: 170, flex: 1, value: (h) => h.industry, cell: (h) => <IssuerValue h={h} code={ATTR.industry} name="Moody’s industry" value={h.industry} /> },
    {
      id: 'par', header: 'Par', kind: 'number', minWidth: 110, value: (h) => h.par,
      cell: (h) => <Bound {...onPosition(h, ATTR.par, 'Funded par')} value={fmtUsd(h.par)}>{fmtUsd(h.par)}</Bound>,
      total: (t, rows, name) => <Derived name={`Par, ${name}`} how={() => parHow(`${v.name} · ${name} · Par`, t.par, `Funded par of the ${t.count} holdings, added up.`, rows)}>{fmtUsd(t.par)}</Derived>,
    },
    {
      id: 'share', header: 'Share', kind: 'number', minWidth: 84, value: (h) => h.sharePct,
      cell: (h) => <Derived name={`${h.name} share`} how={() => countHow(`${h.name} · Share`, fmtPct(h.sharePct), 'The holding’s funded par over collateral par.', [{ label: h.name, value: fmtUsd(h.par), bind: onPosition(h, ATTR.par, 'Funded par') ?? undefined }, { label: 'Collateral par', value: fmtUsd(c.par) }])}>{fmtPct(h.sharePct)}</Derived>,
      total: (t, rows, name) => <Derived name={`Share, ${name}`} how={() => countHow(`${v.name} · ${name} · Share`, fmtPct(shareOf(t.par)), 'Funded par of these holdings over collateral par.', [{ label: String(name), value: fmtUsd(t.par) }, { label: 'Collateral par', value: fmtUsd(c.par) }])}>{fmtPct(shareOf(t.par))}</Derived>,
    },
    { id: 'price', header: 'Price', kind: 'number', minWidth: 80, value: (h) => h.price, cell: (h) => <BoundOr bind={onPosition(h, ATTR.price, 'Price')} value={h.price} shown={fmtNum(h.price, 2)} /> },
    { id: 'moodys', header: 'Moody’s', kind: 'text', minWidth: 90, value: (h) => h.ratingMoodys, cell: (h) => <BoundOr bind={onSecurity(h, ATTR.moodys, 'Moody’s facility rating')} value={h.ratingMoodys} shown={h.ratingMoodys || ''} /> },
    { id: 'sp', header: 'S&P', kind: 'text', minWidth: 80, value: (h) => h.ratingSp, cell: (h) => <BoundOr bind={onSecurity(h, ATTR.sp, 'S&P facility rating')} value={h.ratingSp} shown={h.ratingSp || ''} /> },
    {
      id: 'used', header: 'Used', kind: 'text', minWidth: 110,
      value: (h) => [h.ratingMoodysUsed, h.ratingSpUsed].filter(Boolean).join(' / ') || null,
      cell: (h) => (
        <span title="The ratings the tests use: the facility rating, else the corporate family or the other agency notched down, then a notch for a negative watch">
          <BoundOr bind={onSecurity(h, ATTR.moodysUsed, 'Moody’s rating used')} value={h.ratingMoodysUsed} shown={h.ratingMoodysUsed || ''} className={h.ratingMoodysUsed && h.ratingMoodysUsed !== h.ratingMoodys ? 'x-chg' : undefined} />
          {' / '}
          <BoundOr bind={onSecurity(h, ATTR.spUsed, 'S&P rating used')} value={h.ratingSpUsed} shown={h.ratingSpUsed || ''} className={h.ratingSpUsed && h.ratingSpUsed !== h.ratingSp ? 'x-chg' : undefined} />
        </span>
      ),
    },
    { id: 'factor', header: 'Factor', kind: 'number', minWidth: 84, value: (h) => h.factor, cell: (h) => <BoundOr bind={onSecurity(h, ATTR.factor, 'Moody’s rating factor')} value={h.factor} shown={fmtNum(h.factor)} /> },
    { id: 'spread', header: 'Spread', kind: 'number', minWidth: 90, value: (h) => (h.fixedRate ? null : h.spreadBps), cell: (h) => <BoundOr bind={onSecurity(h, ATTR.spread, 'Spread')} value={h.fixedRate ? null : h.spreadBps} shown={fmtBps(h.spreadBps)} /> },
    { id: 'maturity', header: 'Maturity', kind: 'text', minWidth: 110, value: (h) => h.maturity, cell: (h) => <BoundOr bind={onSecurity(h, ATTR.maturity, 'Maturity date')} value={h.maturity} shown={fmtDay(h.maturity)} /> },
    {
      id: 'life', header: 'Life', kind: 'number', minWidth: 80, value: (h) => h.lifeYears,
      cell: (h) => (h.lifeYears == null ? <span className="x-nil">—</span> : <Derived name={`${h.name} life`} how={() => countHow(`${h.name} · Remaining life`, fmtYears(h.lifeYears), 'Years from the As Of date to the loan’s maturity date. The WAL test weights this by par.', [{ label: 'Maturity date', value: fmtDay(h.maturity), bind: onSecurity(h, ATTR.maturity, 'Maturity date') ?? undefined }])}>{fmtYears(h.lifeYears)}</Derived>),
    },
    { id: 'lien', header: 'Lien', kind: 'text', minWidth: 110, value: (h) => (h.lien ? words(h.lien) : null), cell: (h) => <BoundOr bind={onSecurity(h, ATTR.lien, 'Lien priority')} value={h.lien} shown={words(h.lien)} /> },
    { id: 'flags', header: 'Flags', kind: 'text', minWidth: 150, value: (h) => flagWords(h).join(', ') || null, cell: (h) => <Flags h={h} /> },
  ];
  return (
    <host.Grid<Holding, Totals>
      rows={v.holdings}
      columns={columns}
      rowId={(h) => h.positionId}
      totals={totals}
      totalLabel={label}
      search={{ placeholder: 'Loan, obligor or group', noun: ['holding', 'holdings'] }}
      sort={sort}
      rowHeight={40}
      height="max(420px, calc(100vh - 300px - var(--da-stick-h, 0px)))"
      emptyMessage="No holding matches the search and filters."
    />
  );
}

/** One split of the collateral (industry, rating, maturity year, obligor) in the platform grid. */
function BucketGrid({ v, view, rows, sort, note }: { v: Vehicle; view: Exclude<CollateralView, 'holdings'>; rows: Bucket[]; sort: [string | null, (value: string | null) => void]; note: string }) {
  const host = useSurfaceHost();
  const label = COLLATERAL_VIEW_LABEL[view];
  const obligor = view === 'obligor';
  const base = obligor ? v.collateral.performingPar : v.collateral.par;
  const baseName = obligor ? 'performing par' : 'collateral par';
  const units = useMemo(() => new Map(v.diversity.industries.map((i) => [i.industry, i])), [v]);
  interface Totals { par: number; count: number; holdings: Holding[] }
  const totals = useCallback((list: readonly Bucket[]): Totals => ({ par: sumPar(list), count: list.reduce((s, b) => s + b.count, 0), holdings: list.flatMap((b) => b.holdings) }), []);
  const shareOf = (par: number) => (base ? (par / base) * 100 : null);
  const how = (b: Bucket) => () => parHow(`${v.name} · ${b.label}`, b.par, `Funded par of the holdings in ${b.label}, added up; the share is that over ${baseName}.`, b.holdings);
  const columns: SurfaceGridColumn<Bucket, Totals>[] = [
    { id: 'name', header: label, kind: 'text', minWidth: 240, flex: 2, value: (b) => b.label },
    {
      id: 'holdings', header: 'Holdings', kind: 'number', minWidth: 100, flex: 1, value: (b) => b.count,
      cell: (b) => <Derived name={`${b.label} holdings`} how={how(b)}>{b.count}</Derived>,
      total: (t, _r, name) => <Derived name={`Holdings, ${name}`} how={() => parHow(`${v.name} · ${name} · Holdings`, t.par, `The ${t.count} holdings in these rows, counted.`, t.holdings)}>{t.count}</Derived>,
    },
    {
      id: 'par', header: 'Par', kind: 'number', minWidth: 120, flex: 1, value: (b) => b.par,
      cell: (b) => <Derived name={`${b.label} par`} how={how(b)}>{fmtUsd(b.par)}</Derived>,
      total: (t, _r, name) => <Derived name={`Par, ${name}`} how={() => parHow(`${v.name} · ${name} · Par`, t.par, 'Funded par of the holdings in these rows, added up.', t.holdings)}>{fmtUsd(t.par)}</Derived>,
    },
    {
      id: 'share', header: obligor ? 'Share of performing' : 'Share', kind: 'number', minWidth: 110, flex: 1, value: (b) => b.pct,
      cell: (b) => <Derived name={`${b.label} share`} how={how(b)}>{fmtPct(b.pct, 1)}</Derived>,
      total: (t, _r, name) => <Derived name={`Share, ${name}`} how={() => countHow(`${v.name} · ${name} · Share`, fmtPct(shareOf(t.par), 1), `Funded par of these rows over ${baseName}.`, [{ label: String(name), value: fmtUsd(t.par) }, { label: baseName[0].toUpperCase() + baseName.slice(1), value: fmtUsd(base) }])}>{fmtPct(shareOf(t.par), 1)}</Derived>,
    },
    ...(view === 'industry' ? [{
      id: 'diversity', header: 'Diversity', kind: 'number' as const, minWidth: 100, flex: 1,
      value: (b: Bucket) => units.get(b.key)?.score ?? null,
      cell: (b: Bucket) => { const d = units.get(b.key); return d ? <Derived name={`${b.label} diversity`} how={() => diversityHow(v)}>{fmtNum(d.score, 2)}</Derived> : <span className="x-nil">—</span>; },
      total: () => <Derived name="Diversity score" how={() => diversityHow(v)}>{fmtNum(v.diversity.score, 1)}</Derived>,
    }] : []),
  ];
  // Short splits are drawn at their own height; a long one scrolls in the grid under its header.
  const height = `min(max(420px, calc(100vh - 300px - var(--da-stick-h, 0px))), ${rows.length * 40 + 150}px)`;
  return (
    <>
      <p className="x-note">{note}</p>
      <host.Grid<Bucket, Totals>
        rows={rows}
        columns={columns}
        rowId={(b) => b.key}
        totals={totals}
        totalLabel={(list) => (list.length === rows.length ? `All ${obligor ? 'performing holdings' : 'holdings'}` : 'Rows shown')}
        search={{ placeholder: SEARCH[view], noun: obligor ? ['obligor', 'obligors'] : view === 'industry' ? ['industry', 'industries'] : view === 'rating' ? ['rating', 'ratings'] : ['year', 'years'] }}
        sort={sort}
        rowHeight={40}
        height={height}
        emptyMessage="Nothing matches the search and filters."
      />
    </>
  );
}

const SEARCH: Record<Exclude<CollateralView, 'holdings'>, string> = {
  industry: 'Find an industry', rating: 'Find a rating', maturity: 'Find a year', obligor: 'Find an obligor or group',
};

const NOTES: Record<Exclude<CollateralView, 'holdings'>, string> = {
  industry: 'Funded par by the Moody’s industry of each obligor, as a share of collateral par. Diversity is the industry’s score in the Moody’s diversity table; the total row is the CLO’s diversity score.',
  rating: 'Funded par by Moody’s facility rating, as a share of collateral par, best rating first.',
  maturity: 'Funded par by the year each loan matures, as a share of collateral par.',
  obligor: 'Performing par by obligor group (the obligor where it has no group), as a share of performing par. Defaulted holdings are left out, as the single obligor test leaves them out.',
};

/**
 * What the CLO holds: a menu of views at the top of the tab. Holdings (every loan, under the
 * headline cards), then the splits by industry, Moody's rating, maturity year and obligor, each in
 * the platform grid.
 */
export function CollateralTab({ v, view, setView }: { v: Vehicle; view: CollateralView; setView: (next: CollateralView) => void }) {
  const host = useSurfaceHost();
  const [sortParam, setSortParam] = host.useQueryParam('csort');
  const sort: [string | null, (value: string | null) => void] = [sortParam, setSortParam];
  const c = v.collateral;
  if (!v.holdings.length) return <Empty>This CLO holds nothing on the As Of date.</Empty>;
  const pick = (next: CollateralView) => { if (next !== view) { setSortParam(null); setView(next); } };
  return (
    <>
      <div className="x-subtabs" role="tablist" aria-label="Collateral views">
        {COLLATERAL_VIEWS.map((k) => (
          <button key={k} role="tab" aria-selected={view === k} className={view === k ? 'on' : ''} onClick={() => pick(k)}>{COLLATERAL_VIEW_LABEL[k]}</button>
        ))}
      </div>
      {view === 'holdings' && <div className="x-cards">
        <div className="x-card na"><header><b>Performing par</b></header><span className="x-big"><Derived name="Performing par" how={() => collateralHow(v, 'performingPar')}>{fmtUsd(c.performingPar)}</Derived></span>
          <dl><dt>Defaulted</dt><dd><Derived name="Defaulted par" how={() => collateralHow(v, 'defaultedPar')}>{fmtUsd(c.defaultedPar)}</Derived></dd><dt>Market value</dt><dd><Derived name="Market value" how={() => collateralHow(v, 'marketValue')}>{fmtUsd(c.marketValue)}</Derived></dd><dt>Weighted price</dt><dd><Derived name="Weighted price" how={() => collateralHow(v, 'weightedPrice')}>{fmtNum(c.weightedPrice, 2)}</Derived></dd></dl></div>
        <div className="x-card na"><header><b>Obligors</b></header><span className="x-big"><Derived name="Obligors" how={() => collateralHow(v, 'obligors')}>{c.obligors}</Derived></span>
          <dl><dt>Largest obligor</dt><dd><Derived name="Largest obligor" how={() => collateralHow(v, 'largestObligorPct')}>{fmtPct(c.largestObligorPct)}</Derived></dd><dt>Diversity score</dt><dd><Derived name="Diversity score" how={() => diversityHow(v)}>{fmtNum(v.diversity.score, 1)}</Derived></dd></dl></div>
        <div className="x-card na"><header><b>Credit quality</b></header><span className="x-big"><Derived name="CCC share" how={() => collateralHow(v, 'cccPct')}>{fmtPct(c.cccPct)}</Derived></span>
          <dl><dt>Cov-lite</dt><dd><Derived name="Cov-lite share" how={() => countHow(`${v.name} · Cov-lite`, fmtPct(c.covLitePct), 'Performing par of covenant-lite loans (IS_COV_LITE) over performing par.')}>{fmtPct(c.covLitePct)}</Derived></dd>
            <dt>Second lien</dt><dd><Derived name="Second lien share" how={() => countHow(`${v.name} · Second lien`, fmtPct(c.secondLienPct), 'Performing par of second lien loans (LIEN_PRIORITY) over performing par.')}>{fmtPct(c.secondLienPct)}</Derived></dd>
            <dt>Fixed rate</dt><dd><Derived name="Fixed rate share" how={() => countHow(`${v.name} · Fixed rate`, fmtPct(c.fixedRatePct), 'Performing par of fixed rate obligations (IS_FIXED_RATE) over performing par.')}>{fmtPct(c.fixedRatePct)}</Derived></dd></dl></div>
        <div className="x-card na"><header><b>Interest collections</b></header><span className="x-big"><Derived name="Interest collections" how={() => collateralHow(v, 'interestProceeds')}>{fmtUsd(c.interestProceeds)}</Derived></span>
          <dl><dt>Principal cash</dt><dd><Derived name="Principal cash" how={() => countHow(`${v.name} · Principal cash`, fmtUsd(c.principalCash), 'Balance of the principal collection account(s).', v.accounts.filter((a) => a.type === 'PRINCIPAL').map((a) => ({ label: a.name, value: fmtUsd(a.balance), bind: { entityId: a.id, entityName: a.name, domainCode: 'CLO_ACCOUNT', code: ATTR.acctBalance, name: 'Balance' } })))}>{fmtUsd(c.principalCash)}</Derived></dd></dl></div>
      </div>}
      <div className="x-section">
        {view === 'holdings' && <HoldingsGrid key={v.id} v={v} sort={sort} />}
        {view === 'industry' && <BucketGrid key={`${v.id}-industry`} v={v} view="industry" rows={byIndustry(v)} sort={sort} note={NOTES.industry} />}
        {view === 'rating' && <BucketGrid key={`${v.id}-rating`} v={v} view="rating" rows={byRating(v)} sort={sort} note={NOTES.rating} />}
        {view === 'maturity' && <BucketGrid key={`${v.id}-maturity`} v={v} view="maturity" rows={byMaturityYear(v)} sort={sort} note={NOTES.maturity} />}
        {view === 'obligor' && <BucketGrid key={`${v.id}-obligor`} v={v} view="obligor" rows={byObligor(v)} sort={sort} note={NOTES.obligor} />}
      </div>
    </>
  );
}

'use client';

import { useCallback, useEffect, useMemo, useState, type KeyboardEvent, type ReactNode } from 'react';
import Link from 'next/link';
import { usePathname, useSearchParams } from 'next/navigation';
import { Bound as BoundValue, Derived, type Derivation } from '@/components/detail/DerivedValue';
import type { AttrBind } from '@/components/detail/InspectValue';
import { useSurfaceDates } from '@/components/certification/CertificationScope';
import { AppGrid, type ColDef } from '@/components/grid/AppGrid';
import { usePublishTabs, type TabPayload } from '@/lib/view-context';
import { useLatestRequest } from '@/lib/use-latest-request';
import { pageRun } from '@/lib/deal-tabs/page-run';
import { loadPeDeal, peCapStructureTab, peDealTabs, peInputsFrom, PE_CAP_STRUCTURE_TAB, PE_DEAL_TAB_INFO, PE_PANEL_KEYS, type PeDealTabKey, type PeInputs, type PeInvestment } from '@/lib/deal-tabs/private-equity';
import type { PeBalanceSheet, PeClass, PeEvent, PeFund, PeHolder, PeSensitivity, PeStatementLine, PeWaterfall } from '@surfaces/security/src/lib/pe';
import {
  attachHow, classTerm, eventHow, evHow, fdHow, fundHow, holderHow, kindHow, leverageHow, onHolderCost, onHolderUnits, onLine, oursHow, ownershipHow, sensitivityHow, stepHow, throughHow, waterfallHow,
} from '@surfaces/security/src/lib/pe-how';
import { PE_ATTR } from '@surfaces/security/src/lib/pe';
import { leverageThrough } from '@surfaces/security/src/lib/pe-class';
import { fmtDay, fmtMoney, fmtPct, fmtRate, fmtShares, fmtX } from '@surfaces/security/src/lib/format';

export { PE_CAP_STRUCTURE_TAB, PE_DEAL_TAB_INFO, PE_PANEL_KEYS, type PeDealTabKey };

/**
 * The security surface's workings carry no loader of their own, so they read as the page's
 * Derivation as they are.
 */
type SurfaceHow = { title: string; value?: string; formula: string; rows?: Array<{ label: string; sub?: string; value: string; bind?: AttrBind; how?: () => SurfaceHow }>; more?: number };
const web = (how: () => SurfaceHow) => () => how() as unknown as Derivation;

function Fig({ name, how, children }: { name: string; how: () => SurfaceHow; children: ReactNode }) {
  return <Derived name={name} how={web(how)}>{children}</Derived>;
}
function Kept({ bind, value, children }: { bind: AttrBind | null; value: string | number | null | undefined; children: ReactNode }) {
  return <BoundValue bind={bind} value={value == null ? undefined : String(value)}>{children}</BoundValue>;
}
function Fact({ title, children, sub }: { title: string; children: ReactNode; sub?: ReactNode }) {
  return (
    <div className="da-fact">
      <span>{title}</span>
      <strong>{children}</strong>
      {sub ? <small>{sub}</small> : null}
    </div>
  );
}
function Head({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <div className="da-sechead">
      <h2>{title}</h2>
      {children ? <p>{children}</p> : null}
    </div>
  );
}

/** Rows with a name over a second line. */
const TALL = () => 46;

const surfaceHref = (securityId: string) => `/securities/${securityId}/surface`;
const fundHref = (fundId: string) => `/funds/${fundId}/overview`;

// ---------------------------------------------------------------- the component

export function PrivateEquityDeal({
  dealId,
  dealName,
  tab,
  shown,
}: {
  dealId: string;
  dealName?: string;
  /** The open tab on the deal page. */
  tab: string;
  /** The private equity tabs the surface qualified for this deal, in page order. Capital structure is always one: it is the cap table. */
  shown: PeDealTabKey[];
}) {
  const { asOfDate, knowledgeDate } = useSurfaceDates();
  const [pe, setPe] = useState<PeInvestment | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [running, setRunning] = useState(false);
  const latest = useLatestRequest();
  // The exit inputs typed on the Exit tab live in the address (?pe=...), so a link opens the same run.
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const [inputs, setInputs] = useState<Partial<PeInputs> | null>(() => peInputsFrom(searchParams.get('pe')));
  const onRun = useCallback((next: Partial<PeInputs> | null) => {
    setInputs(next);
    const params = new URLSearchParams(window.location.search);
    if (next) params.set('pe', JSON.stringify(next)); else params.delete('pe');
    const text = params.toString();
    window.history.replaceState(window.history.state, '', text ? `${pathname}?${text}` : pathname);
  }, [pathname]);

  const load = useCallback(async () => {
    const request = latest.begin();
    setError(null);
    setRunning(true);
    const result = await loadPeDeal(pageRun(request.signal), { dealId, asOfDate, knowledgeDate, inputs });
    if (!request.current(result) || 'aborted' in result) return;
    setRunning(false);
    if ('error' in result) {
      setError(result.error);
      return;
    }
    setPe(result.value);
  }, [latest, asOfDate, knowledgeDate, dealId, inputs]);

  useEffect(() => { void load(); }, [load]);

  // The same story the assistant reads off the page (lib/deal-tabs/private-equity.ts). On a private equity
  // deal the Capital structure tab is the company's cap table, so it is published from the same run.
  usePublishTabs(useMemo(() => ({ ...peDealTabs(pe, shown), capStructure: peCapStructureTab(pe) }) as Record<string, TabPayload>, [pe, shown]));

  if (tab !== 'capStructure' && !shown.includes(tab as PeDealTabKey)) return null;
  return (
    <div className="da pe-deal">
      {error && <div className="xp-error">{error}</div>}
      {!pe && !error && <div className="xp-empty">Loading the company&apos;s capital structure…</div>}
      {pe && !pe.ok && <div className="pe-empty">{pe.reason || `No company cap table is linked to ${dealName || 'this deal'} yet.`}</div>}
      {pe?.ok && pe.company && (
        <>
          {pe.proForma && (
            <div className="pe-note">
              Not yet closed: our funds&apos; proposed amounts are shown as if the deal closed on {fmtDay(pe.proForma.closeDate)}, the target close date.
            </div>
          )}
          {inputs && tab !== 'pe_exit' && (
            <div className="pe-note">
              Run with the exit inputs typed on the Exit tab (exit {[inputs.exitMultiple != null ? fmtX(inputs.exitMultiple) : null, inputs.exitEbitda != null ? `on ${fmtMoney(inputs.exitEbitda)} EBITDA` : null, inputs.exitDate ? `on ${fmtDay(inputs.exitDate)}` : null, inputs.partialSoldPct != null ? `partial sale ${fmtPct(inputs.partialSoldPct, 0)}` : null].filter(Boolean).join(', ')}). Reset them there to go back to the plan on file.
            </div>
          )}
          {tab === 'capStructure' && <CapTable pe={pe} />}
          {tab === 'pe_balance' && <BalanceSheet pe={pe} />}
          {tab === 'pe_exit' && <Exit pe={pe} running={running} onRun={onRun} />}
          {tab === 'pe_waterfall' && <Waterfall pe={pe} />}
          {tab === 'pe_flows' && <EquityFlows pe={pe} />}
        </>
      )}
    </div>
  );
}

// ---------------------------------------------------------------- Capital structure (the cap table)

type CapRow = { id: string; level: 0 | 1; c: PeClass; h: PeHolder | null };

function CapTable({ pe }: { pe: PeInvestment }) {
  const c = pe.company!;
  const rows = useMemo<CapRow[]>(() => pe.classes.flatMap((cls) => [
    { id: cls.id, level: 0 as const, c: cls, h: null },
    ...pe.holders.filter((h) => h.classId === cls.id).map((h) => ({ id: `${cls.id}:${h.id}`, level: 1 as const, c: cls, h })),
  ]), [pe]);

  const columns = useMemo<ColDef<CapRow>[]>(() => [
    {
      colId: 'name', headerName: 'Class and holder', flex: 2.4, minWidth: 280,
      valueGetter: (p) => (p.data?.h ? p.data.h.name : p.data?.c.name),
      cellRenderer: (p: { data?: CapRow }) => {
        const r = p.data!;
        if (!r.h) return <span className="pe-name"><Link href={surfaceHref(r.c.id)}><b>{r.c.name}</b></Link><small>{r.c.kindLabel}</small></span>;
        const h = r.h;
        const name = h.ours && h.fundId ? <Link href={fundHref(h.fundId)}>{h.fundName ?? h.name}</Link> : h.name;
        return <span className="pe-name pe-holder"><span className={h.ours ? 'pe-ours' : undefined}>{name}</span><small>{h.kindLabel}{h.hypothetical ? ' · proposal' : ''}</small></span>;
      },
    },
    {
      colId: 'size', headerName: 'Units or balance', type: 'numericColumn', flex: 1, minWidth: 120,
      valueGetter: (p) => (p.data?.h ? p.data.h.units : p.data?.c.debt ? p.data.c.principal : p.data?.c.units),
      cellRenderer: (p: { data?: CapRow }) => {
        const r = p.data!;
        if (r.h) return <Kept bind={onHolderUnits(r.h, r.c.debt)} value={r.h.units}>{r.c.debt ? fmtMoney(r.h.units) : fmtShares(r.h.units)}</Kept>;
        return r.c.debt
          ? <Kept bind={classTerm(r.c, 'principal', 'Balance')} value={r.c.principal}>{fmtMoney(r.c.principal)}</Kept>
          : <Kept bind={classTerm(r.c, 'units', 'Units outstanding')} value={r.c.units}>{fmtShares(r.c.units)}</Kept>;
      },
    },
    {
      colId: 'terms', headerName: 'Terms', minWidth: 190, flex: 1.4,
      valueGetter: (p) => (p.data?.h ? '' : termsText(p.data!.c)),
      cellRenderer: (p: { data?: CapRow }) => (p.data?.h ? null : <Terms c={p.data!.c} />),
    },
    {
      colId: 'fd', headerName: 'Fully diluted', type: 'numericColumn', flex: 0.8, minWidth: 100,
      valueGetter: (p) => (p.data?.h ? p.data.h.fdPct : p.data?.c.fdPct),
      cellRenderer: (p: { data?: CapRow }) => {
        const r = p.data!;
        if (r.c.debt) return '—';
        return r.h
          ? <Fig name={`Fully diluted, ${r.h.name}`} how={() => holderHow(pe, r.h!)}>{fmtPct(r.h.fdPct, 1)}</Fig>
          : <Fig name={`Fully diluted, ${r.c.name}`} how={() => fdHow(pe, r.c)}>{fmtPct(r.c.fdPct, 1)}</Fig>;
      },
    },
    {
      colId: 'attach', headerName: 'Attach / detach', flex: 0.9, minWidth: 110,
      valueGetter: (p) => (p.data?.h ? null : p.data?.c.attachPct),
      cellRenderer: (p: { data?: CapRow }) => (p.data?.h ? null
        : <Fig name={`Attachment, ${p.data!.c.name}`} how={() => attachHow(pe, p.data!.c)}>{fmtPct(p.data!.c.attachPct, 0)} – {fmtPct(p.data!.c.detachPct, 0)}</Fig>),
    },
    {
      colId: 'leverage', headerName: 'Leverage through', type: 'numericColumn', flex: 0.9, minWidth: 150,
      valueGetter: (p) => (p.data?.h ? null : leverageThrough(pe, p.data!.c.id)?.turns ?? null),
      cellRenderer: (p: { data?: CapRow }) => {
        const r = p.data!;
        if (r.h) return null;
        if (!r.c.debt) return '—';
        return <Fig name={`Leverage through ${r.c.name}`} how={() => throughHow(pe, r.c)}>{fmtX(leverageThrough(pe, r.c.id)?.turns ?? null)}</Fig>;
      },
    },
    {
      colId: 'cost', headerName: 'Cost', type: 'numericColumn', flex: 1, minWidth: 110,
      valueGetter: (p) => p.data?.h?.cost ?? null,
      cellRenderer: (p: { data?: CapRow }) => (p.data?.h ? <Kept bind={onHolderCost(p.data.h)} value={p.data.h.cost}>{fmtMoney(p.data.h.cost)}</Kept> : null),
    },
    {
      colId: 'value', headerName: 'Value at the mark', type: 'numericColumn', flex: 1, minWidth: 120,
      valueGetter: (p) => (p.data?.h ? p.data.h.valueNow : p.data?.c.valueNow),
      cellRenderer: (p: { data?: CapRow }) => {
        const r = p.data!;
        return r.h
          ? <Fig name={`Value, ${r.h.name}`} how={() => holderHow(pe, r.h!)}>{fmtMoney(r.h.valueNow)}</Fig>
          : pe.valueNow ? <Fig name={`Value, ${r.c.name}`} how={() => stepHow(pe, pe.valueNow!, r.c.id)}>{fmtMoney(r.c.valueNow)}</Fig> : fmtMoney(r.c.valueNow);
      },
    },
  ], [pe]);

  const byKind = pe.ownership.byKind;
  const kindColumns = useMemo<ColDef<(typeof byKind)[number]>[]>(() => [
    { colId: 'kind', headerName: 'Holder', flex: 2, minWidth: 220, valueGetter: (p) => p.data?.label },
    { colId: 'holders', headerName: 'Holders', type: 'numericColumn', minWidth: 100, valueGetter: (p) => p.data?.holders, cellRenderer: (p: { data?: (typeof byKind)[number] }) => <Fig name={`Holders, ${p.data!.label}`} how={() => kindHow(pe, p.data!.kind)}>{p.data!.holders}</Fig> },
    { colId: 'fd', headerName: 'Fully diluted', type: 'numericColumn', flex: 1, minWidth: 110, valueGetter: (p) => p.data?.fdPct, cellRenderer: (p: { data?: (typeof byKind)[number] }) => <Fig name={`Fully diluted, ${p.data!.label}`} how={() => kindHow(pe, p.data!.kind)}>{fmtPct(p.data!.fdPct, 1)}</Fig> },
    { colId: 'value', headerName: 'Equity value at the mark', type: 'numericColumn', flex: 1, minWidth: 110, valueGetter: (p) => p.data?.valueNow, cellRenderer: (p: { data?: (typeof byKind)[number] }) => <Fig name={`Equity value, ${p.data!.label}`} how={() => kindHow(pe, p.data!.kind)}>{fmtMoney(p.data!.valueNow)}</Fig> },
  ], [pe]);


  return (
    <>
      <section className="da-sec">
        <Head title="At a glance">The company&apos;s capitalization at the As Of date, as known at Known, from its debt down to common and the incentive pool.</Head>
        <div className="da-ribbon">
          <div className="da-facts six">
            <Fact title="Enterprise value" sub={c.evFrom === 'MULTIPLE' ? `${fmtX(c.evMultiple)} LTM EBITDA` : undefined}><Fig name="Enterprise value" how={() => evHow(pe)}>{fmtMoney(c.enterpriseValueNow)}</Fig></Fact>
            <Fact title="LTM EBITDA"><Kept bind={c.id ? { entityId: c.id, entityName: c.name, domainCode: 'ISSUER', code: PE_ATTR.company.ebitda, name: 'LTM EBITDA' } : null} value={c.ltmEbitda}>{fmtMoney(c.ltmEbitda)}</Kept></Fact>
            <Fact title="Net debt"><Fig name="Net debt" how={() => leverageHow(pe, 'netDebt')}>{fmtMoney(c.netDebt)}</Fig></Fact>
            <Fact title="Net leverage"><Fig name="Net leverage" how={() => leverageHow(pe, 'leverage')}>{fmtX(c.netLeverage)}</Fig></Fact>
            <Fact title="Our fully diluted"><Fig name="Our fully diluted ownership" how={() => ownershipHow(pe)}>{fmtPct(pe.ownership.ourFdPct, 1)}</Fig></Fact>
            <Fact title="Our value at the mark" sub={<>cost <Fig name="Our cost" how={() => oursHow(pe, 'cost')}>{fmtMoney(pe.ours.cost)}</Fig></>}><Fig name="Our value at the mark" how={() => oursHow(pe, 'valueNow')}>{fmtMoney(pe.ours.valueNow)}</Fig></Fact>
          </div>
        </div>
      </section>
      <section className="da-sec">
        <Head title="Capitalization">Every class from the senior debt down to the incentive pool, in order of payment, with every holder under it. Our funds and vehicles are marked. Fully diluted counts preferred as converted. Open a class for its own page.</Head>
        <AppGrid rows={rows} columns={columns} getRowId={(r) => r.id} autoHeight getRowHeight={TALL} getRowClass={(p) => (p.data?.level === 0 ? 'pe-classrow' : 'pe-holderrow')} />
      </section>
      <section className="da-sec">
        <Head title="Ownership by holder">Fully diluted ownership and the equity value each kind of holder takes at the mark.</Head>
        <AppGrid rows={byKind} columns={kindColumns} getRowId={(r) => r.kind} autoHeight />
      </section>
      {pe.valueNow && (
        <section className="da-sec">
          <Head title="Waterfall at the mark">
            <Fig name="Waterfall at the mark" how={() => waterfallHow(pe, pe.valueNow!, 'Waterfall at the mark')}>{fmtMoney(pe.valueNow.enterpriseValue)}</Fig> of enterprise value plus cash, paid down the classes in order.
          </Head>
          <StepsGrid pe={pe} w={pe.valueNow} />
        </section>
      )}
    </>
  );
}

function termsText(c: PeClass): string {
  if (c.debt) return [c.couponPct != null ? `${fmtPct(c.couponPct)}${c.pik ? ' PIK' : ''}` : 'Floating', c.maturity ? `due ${fmtDay(c.maturity)}` : null].filter(Boolean).join(', ');
  if (c.kind === 'PREFERRED') return [c.prefRatePct != null ? `${fmtPct(c.prefRatePct)} pref` : null, c.liqPrefMultiple != null ? `${fmtX(c.liqPrefMultiple)} liq pref` : null, c.participating ? 'participating' : null].filter(Boolean).join(', ');
  if (c.kind === 'INCENTIVE') return [c.strikePrice != null ? `strike ${fmtMoney(c.strikePrice)}` : null, c.vestedPct != null ? `${fmtPct(c.vestedPct, 0)} vested` : null].filter(Boolean).join(', ');
  return '';
}

function Terms({ c }: { c: PeClass }) {
  if (c.debt) {
    return (
      <span>
        {c.couponPct != null
          ? <Kept bind={classTerm(c, 'coupon', 'Coupon')} value={c.couponPct}>{`${fmtPct(c.couponPct)}${c.pik ? ' PIK' : ''}`}</Kept>
          : <Kept bind={classTerm(c, 'spread', 'Spread')} value={null}>Floating</Kept>}
        {c.maturity ? <>, due <Kept bind={classTerm(c, 'maturity', 'Maturity')} value={c.maturity}>{fmtDay(c.maturity)}</Kept></> : null}
      </span>
    );
  }
  if (c.kind === 'PREFERRED') {
    return (
      <span>
        <Kept bind={classTerm(c, 'prefRate', 'Preferred return')} value={c.prefRatePct}>{fmtPct(c.prefRatePct)}</Kept> pref,{' '}
        <Kept bind={classTerm(c, 'liqPref', 'Liquidation preference')} value={c.liqPrefMultiple}>{fmtX(c.liqPrefMultiple)}</Kept>
        {c.participating ? ', participating' : ''}
      </span>
    );
  }
  if (c.kind === 'INCENTIVE') {
    return (
      <span>
        strike <Kept bind={classTerm(c, 'strike', 'Strike price')} value={c.strikePrice}>{fmtMoney(c.strikePrice)}</Kept>,{' '}
        <Kept bind={classTerm(c, 'vested', 'Vested')} value={c.vestedPct}>{fmtPct(c.vestedPct, 0)}</Kept> vested
      </span>
    );
  }
  return <span>—</span>;
}

// ---------------------------------------------------------------- Equity cashflows

function EquityFlows({ pe }: { pe: PeInvestment }) {
  const o = pe.ours;
  const fundColumns = useMemo<ColDef<PeFund>[]>(() => [
    { colId: 'fund', headerName: 'Fund or vehicle', flex: 2.2, minWidth: 270, valueGetter: (p) => p.data?.fundName, cellRenderer: (p: { data?: PeFund }) => <span className="pe-name"><Link href={fundHref(p.data!.fundId)}>{p.data!.fundName}</Link><small>{p.data!.kindLabel}</small></span> },
    { colId: 'fd', headerName: 'Fully diluted', type: 'numericColumn', flex: 1, minWidth: 132, valueGetter: (p) => p.data?.fdPct, cellRenderer: (p: { data?: PeFund }) => <Fig name={`Fully diluted, ${p.data!.fundName}`} how={() => fundHow(pe, p.data!, 'valueNow')}>{fmtPct(p.data!.fdPct, 1)}</Fig> },
    { colId: 'paidIn', headerName: 'Paid in', type: 'numericColumn', flex: 1, minWidth: 132, valueGetter: (p) => p.data?.actual.paidIn, cellRenderer: (p: { data?: PeFund }) => <Fig name={`Paid in, ${p.data!.fundName}`} how={() => fundHow(pe, p.data!, 'paidIn')}>{fmtMoney(p.data!.actual.paidIn)}</Fig> },
    { colId: 'distributed', headerName: 'Distributed', type: 'numericColumn', flex: 1, minWidth: 132, valueGetter: (p) => p.data?.actual.distributed, cellRenderer: (p: { data?: PeFund }) => <Fig name={`Distributed, ${p.data!.fundName}`} how={() => fundHow(pe, p.data!, 'distributed')}>{fmtMoney(p.data!.actual.distributed)}</Fig> },
    { colId: 'value', headerName: 'Value at the mark', type: 'numericColumn', flex: 1, minWidth: 150, valueGetter: (p) => p.data?.valueNow, cellRenderer: (p: { data?: PeFund }) => <Fig name={`Value, ${p.data!.fundName}`} how={() => fundHow(pe, p.data!, 'valueNow')}>{fmtMoney(p.data!.valueNow)}</Fig> },
    { colId: 'calls', headerName: 'Planned calls', type: 'numericColumn', flex: 1, minWidth: 132, valueGetter: (p) => p.data?.projected.calls, cellRenderer: (p: { data?: PeFund }) => <Fig name={`Planned calls, ${p.data!.fundName}`} how={() => fundHow(pe, p.data!, 'calls')}>{fmtMoney(p.data!.projected.calls)}</Fig> },
    { colId: 'dists', headerName: 'Planned distributions', type: 'numericColumn', flex: 1, minWidth: 170, valueGetter: (p) => p.data?.projected.distributions, cellRenderer: (p: { data?: PeFund }) => <Fig name={`Planned distributions, ${p.data!.fundName}`} how={() => fundHow(pe, p.data!, 'distributions')}>{fmtMoney(p.data!.projected.distributions)}</Fig> },
    { colId: 'irr', headerName: 'Projected IRR', type: 'numericColumn', flex: 1, minWidth: 132, valueGetter: (p) => p.data?.irrProjected, cellRenderer: (p: { data?: PeFund }) => <Fig name={`Projected IRR, ${p.data!.fundName}`} how={() => fundHow(pe, p.data!, 'irrProjected')}>{fmtRate(p.data!.irrProjected)}</Fig> },
    { colId: 'moic', headerName: 'Projected MOIC', type: 'numericColumn', flex: 1, minWidth: 132, valueGetter: (p) => p.data?.moicProjected, cellRenderer: (p: { data?: PeFund }) => <Fig name={`Projected MOIC, ${p.data!.fundName}`} how={() => fundHow(pe, p.data!, 'moicProjected')}>{fmtX(p.data!.moicProjected)}</Fig> },
  ], [pe]);

  const eventColumns = useMemo<ColDef<PeEvent>[]>(() => [
    { colId: 'date', headerName: 'Date', minWidth: 120, valueGetter: (p) => p.data?.date, cellRenderer: (p: { data?: PeEvent }) => <Kept bind={onLine(p.data!, PE_ATTR.plan.date, 'Date')} value={p.data!.date}>{fmtDay(p.data!.date)}</Kept> },
    { colId: 'name', headerName: 'Planned line', flex: 3, minWidth: 300, valueGetter: (p) => p.data?.name, cellRenderer: (p: { data?: PeEvent }) => <span className="pe-name"><Link href={`/pe_plan_lines/${p.data!.lineId}`}>{p.data!.name}</Link><small>{p.data!.kindLabel}{p.data!.className ? ` · ${p.data!.className}` : ''}{p.data!.skipped ? ' · did nothing' : ''}</small></span> },
    { colId: 'amount', headerName: 'Amount', type: 'numericColumn', flex: 1, minWidth: 132, valueGetter: (p) => p.data?.amount, cellRenderer: (p: { data?: PeEvent }) => <Fig name={`Amount, ${p.data!.name}`} how={() => eventHow(pe, p.data!)}>{fmtMoney(p.data!.amount)}</Fig> },
    { colId: 'ev', headerName: 'Enterprise value', type: 'numericColumn', flex: 1, minWidth: 132, valueGetter: (p) => p.data?.enterpriseValue, cellRenderer: (p: { data?: PeEvent }) => (p.data!.enterpriseValue == null ? '—' : <Fig name={`Enterprise value, ${p.data!.name}`} how={() => eventHow(pe, p.data!)}>{fmtMoney(p.data!.enterpriseValue)}</Fig>) },
    { colId: 'us', headerName: 'To or from our funds', type: 'numericColumn', flex: 1, minWidth: 132, valueGetter: (p) => p.data?.toUs, cellRenderer: (p: { data?: PeEvent }) => <Fig name={`Our funds, ${p.data!.name}`} how={() => eventHow(pe, p.data!)}>{fmtMoney(p.data!.toUs)}</Fig> },
    { colId: 'others', headerName: 'Other holders', type: 'numericColumn', flex: 1, minWidth: 132, valueGetter: (p) => p.data?.toOthers, cellRenderer: (p: { data?: PeEvent }) => <Fig name={`Other holders, ${p.data!.name}`} how={() => eventHow(pe, p.data!)}>{fmtMoney(p.data!.toOthers)}</Fig> },
  ], [pe]);

  return (
    <>
      <section className="da-sec">
        <Head title="Our equity flows">Paid in and distributed to date across our funds and vehicles, and what the plan calls and pays from here. Calls are negative.</Head>
        <div className="da-ribbon">
          <div className="da-facts six">
            <Fact title="Paid in to date"><Fig name="Paid in to date" how={() => oursHow(pe, 'paidIn')}>{fmtMoney(o.paidIn)}</Fig></Fact>
            <Fact title="Distributed to date"><Fig name="Distributed to date" how={() => oursHow(pe, 'distributed')}>{fmtMoney(o.distributed)}</Fig></Fact>
            <Fact title="Planned calls"><Fig name="Planned calls" how={() => oursHow(pe, 'projectedCalls')}>{fmtMoney(o.projectedCalls)}</Fig></Fact>
            <Fact title="Planned distributions"><Fig name="Planned distributions" how={() => oursHow(pe, 'projectedDistributions')}>{fmtMoney(o.projectedDistributions)}</Fig></Fact>
            <Fact title="Projected IRR"><Fig name="Projected IRR" how={() => oursHow(pe, 'irrProjected')}>{fmtRate(o.irrProjected)}</Fig></Fact>
            <Fact title="Projected MOIC" sub={o.nextFlow ? <>next {fmtMoney(o.nextFlow.amount)} on {fmtDay(o.nextFlow.date)}</> : undefined}><Fig name="Projected MOIC" how={() => oursHow(pe, 'moicProjected')}>{fmtX(o.moicProjected)}</Fig></Fact>
          </div>
        </div>
      </section>
      <section className="da-sec">
        <Head title="By fund and vehicle">Each of our funds and vehicles in the company, across every class it holds.</Head>
        <AppGrid rows={pe.funds} columns={fundColumns} getRowId={(f) => f.fundId} autoHeight getRowHeight={TALL} />
      </section>
      <section className="da-sec">
        <Head title="The plan">Equity infusions, bridge draws and repayments, recaps, partial sales and the exit, stepped in date order through the waterfall.</Head>
        <AppGrid rows={pe.events} columns={eventColumns} getRowId={(e) => e.lineId} autoHeight getRowHeight={TALL} />
      </section>
    </>
  );
}

// ---------------------------------------------------------------- a waterfall, class by class

type Step = PeWaterfall['steps'][number];

/** One waterfall as a grid: each class's claim, what it is paid, what it is short and what reaches our funds. */
function StepsGrid({ pe, w }: { pe: PeInvestment; w: PeWaterfall }) {
  const columns = useMemo<ColDef<Step>[]>(() => [
    { colId: 'name', headerName: 'Paid in order', flex: 2, minWidth: 220, valueGetter: (p) => p.data?.name, cellRenderer: (p: { data?: Step }) => <span className="pe-name"><Fig name={`${p.data!.name} in the waterfall`} how={() => stepHow(pe, w, p.data!.classId)}><b>{p.data!.name}</b></Fig><small>{p.data!.kindLabel}{p.data!.converted ? ' · converts' : ''}</small></span> },
    { colId: 'claim', headerName: 'Claim', type: 'numericColumn', minWidth: 130, valueGetter: (p) => p.data?.claim, cellRenderer: (p: { data?: Step }) => <Fig name={`Claim, ${p.data!.name}`} how={() => stepHow(pe, w, p.data!.classId)}>{fmtMoney(p.data!.claim)}</Fig> },
    { colId: 'paid', headerName: 'Paid', type: 'numericColumn', minWidth: 130, valueGetter: (p) => p.data?.paid, cellRenderer: (p: { data?: Step }) => <Fig name={`Paid, ${p.data!.name}`} how={() => stepHow(pe, w, p.data!.classId)}>{fmtMoney(p.data!.paid)}</Fig> },
    { colId: 'per', headerName: 'Per unit', type: 'numericColumn', minWidth: 110, valueGetter: (p) => p.data?.perUnit, cellRenderer: (p: { data?: Step }) => <Fig name={`Per unit, ${p.data!.name}`} how={() => stepHow(pe, w, p.data!.classId)}>{p.data!.perUnit == null ? '—' : p.data!.perUnit.toFixed(2)}</Fig> },
    { colId: 'short', headerName: 'Shortfall', type: 'numericColumn', minWidth: 120, valueGetter: (p) => p.data?.shortfall, cellRenderer: (p: { data?: Step }) => <Fig name={`Shortfall, ${p.data!.name}`} how={() => stepHow(pe, w, p.data!.classId)}>{fmtMoney(p.data!.shortfall)}</Fig> },
    { colId: 'us', headerName: 'To our funds', type: 'numericColumn', flex: 1, minWidth: 120, valueGetter: (p) => p.data?.toUs, cellRenderer: (p: { data?: Step }) => <Fig name={`To our funds, ${p.data!.name}`} how={() => stepHow(pe, w, p.data!.classId)}>{fmtMoney(p.data!.toUs)}</Fig> },
  ], [pe, w]);
  return <AppGrid rows={w.steps} columns={columns} getRowId={(r) => r.classId} autoHeight getRowHeight={TALL} />;
}

// ---------------------------------------------------------------- Balance sheet

type BsRow = PeStatementLine;

function statementBind(bs: PeBalanceSheet, line: PeStatementLine, col: number): AttrBind | null {
  const c = bs.columns[col];
  if (!c?.statementId || line.derived) return null;
  return { entityId: c.statementId, entityName: c.statementName ?? undefined, domainCode: 'STATEMENT_PERIOD', code: line.code, name: line.name };
}

/** A total or worked-out line: the lines of its section above it, as the statement book adds them. */
function lineHow(bs: PeBalanceSheet, line: PeStatementLine, col: number): SurfaceHow {
  const end = bs.columns[col]?.end ?? '';
  const above = bs.lines.slice(0, bs.lines.indexOf(line)).filter((l) => l.section === line.section && !l.derived);
  const formula = line.code === 'STATEMENT_RETAINED'
    ? 'Retained earnings are every reported quarter\'s net income added up to this one (revenue less costs, depreciation and amortization, interest and tax), as the Financials tab works them out.'
    : line.code === 'STATEMENT_BALANCE_CHECK'
      ? 'Total assets less total liabilities and equity. Zero when the balance sheet balances.'
      : line.code === 'STATEMENT_TOTAL_LIABILITIES_EQUITY'
        ? 'Total liabilities plus total equity.'
        : `The ${line.section.toLowerCase()} lines above it added up, as the statement book works its totals.`;
  return {
    title: `${line.name}, ${fmtDay(end)}`, value: fmtMoney(line.values[col]), formula,
    rows: (line.code === 'STATEMENT_TOTAL_LIABILITIES_EQUITY'
      ? bs.lines.filter((l) => l.code === 'STATEMENT_TOTAL_LIABILITIES' || l.code === 'STATEMENT_TOTAL_EQUITY')
      : line.code === 'STATEMENT_BALANCE_CHECK'
        ? bs.lines.filter((l) => l.code === 'STATEMENT_TOTAL_ASSETS' || l.code === 'STATEMENT_TOTAL_LIABILITIES_EQUITY')
        : above).map((l) => ({ label: l.name, value: fmtMoney(l.values[col]), bind: statementBind(bs, l, col) ?? undefined })),
  };
}

function tieHow(pe: PeInvestment, t: PeBalanceSheet['ties'][number]): SurfaceHow {
  const bs = pe.balanceSheet!;
  return {
    title: `${t.label}: statement against the cap table`, value: fmtMoney(t.diff),
    formula: t.key === 'debt'
      ? 'The newest reported quarter\'s debt less the cap table\'s: every debt class\'s balance (term loan, notes, bridge) at the As Of date.'
      : 'The newest reported quarter\'s cash less the cash the cap table values the company with (PE_CASH_BALANCE).',
    rows: [
      { label: `Statement, ${fmtDay(bs.columns[0]?.end ?? '')}`, value: fmtMoney(t.statement) },
      ...(t.key === 'debt'
        ? pe.classes.filter((c) => c.debt).map((c) => ({ label: c.name, sub: 'cap table', value: fmtMoney(c.principal), bind: classTerm(c, 'principal', 'Balance') ?? undefined }))
        : [{ label: 'Cap table cash', value: fmtMoney(t.capTable) }]),
      { label: 'Difference', value: fmtMoney(t.diff) },
    ],
  };
}

function BalanceSheet({ pe }: { pe: PeInvestment }) {
  const bs = pe.balanceSheet;
  const columns = useMemo<ColDef<BsRow>[]>(() => {
    if (!bs) return [];
    return [
      {
        colId: 'line', headerName: 'Line', flex: 2, minWidth: 240, valueGetter: (p) => p.data?.name,
        cellRenderer: (p: { data?: BsRow }) => <span className={p.data!.derived ? 'pe-total' : p.data!.indent ? 'pe-indent' : undefined}>{p.data!.name}</span>,
      },
      ...bs.columns.map((c, i): ColDef<BsRow> => ({
        colId: `q${i}`, headerName: fmtDay(c.end), type: 'numericColumn', flex: 1, minWidth: 130,
        valueGetter: (p) => p.data?.values[i] ?? null,
        cellRenderer: (p: { data?: BsRow }) => {
          const line = p.data!;
          const raw = line.values[i];
          // A worked-out check is a difference of sums: a rounding crumb shows as 0, not -$0.
          const v = raw != null && Math.abs(raw) < 0.5 ? 0 : raw;
          if (line.derived) return <Fig name={`${line.name}, ${fmtDay(c.end)}`} how={() => lineHow(bs, line, i)}><span className="pe-total">{fmtMoney(v)}</span></Fig>;
          return <Kept bind={statementBind(bs, line, i)} value={v}>{fmtMoney(v)}</Kept>;
        },
      })),
    ];
  }, [bs]);
  const classColumns = useMemo<ColDef<PeBalanceSheet['byClass'][number]>[]>(() => [
    { colId: 'class', headerName: 'Class', flex: 2, minWidth: 240, valueGetter: (p) => p.data?.name, cellRenderer: (p: { data?: PeBalanceSheet['byClass'][number] }) => <span className="pe-name"><Link href={surfaceHref(p.data!.classId)}><b>{p.data!.name}</b></Link><small>{p.data!.kindLabel}</small></span> },
    {
      colId: 'book', headerName: 'At book', type: 'numericColumn', flex: 1, minWidth: 140, valueGetter: (p) => p.data?.book,
      cellRenderer: (p: { data?: PeBalanceSheet['byClass'][number] }) => {
        const c = pe.classes.find((x) => x.id === p.data!.classId);
        const r = p.data!;
        if (!c) return fmtMoney(r.book);
        return r.debt
          ? <Kept bind={classTerm(c, 'principal', 'Balance')} value={r.book}>{fmtMoney(r.book)}</Kept>
          : <Fig name={`At book, ${r.name}`} how={() => ({ title: `At book, ${r.name}`, value: fmtMoney(r.book), formula: 'Units outstanding x the issue price: what the class was issued at.', rows: [{ label: 'Units outstanding', value: fmtShares(c.units), bind: classTerm(c, 'units', 'Units outstanding') ?? undefined }, { label: 'Issue price', value: fmtMoney(c.issuePrice), bind: classTerm(c, 'issuePrice', 'Issue price') ?? undefined }] })}>{fmtMoney(r.book)}</Fig>;
      },
    },
    { colId: 'value', headerName: 'Through the waterfall', type: 'numericColumn', flex: 1, minWidth: 160, valueGetter: (p) => p.data?.valueNow, cellRenderer: (p: { data?: PeBalanceSheet['byClass'][number] }) => (pe.valueNow ? <Fig name={`Value, ${p.data!.name}`} how={() => stepHow(pe, pe.valueNow!, p.data!.classId)}>{fmtMoney(p.data!.valueNow)}</Fig> : fmtMoney(p.data!.valueNow)) },
    {
      colId: 'diff', headerName: 'Over book', type: 'numericColumn', flex: 1, minWidth: 130, valueGetter: (p) => (p.data?.book && p.data.valueNow != null ? p.data.valueNow / p.data.book : null),
      cellRenderer: (p: { data?: PeBalanceSheet['byClass'][number] }) => {
        const r = p.data!;
        const x = r.book && r.valueNow != null ? r.valueNow / r.book : null;
        return <Fig name={`Over book, ${r.name}`} how={() => ({ title: `Over book, ${r.name}`, value: fmtX(x), formula: 'What the class is paid through the waterfall now over what it stands at on the books.', rows: [{ label: 'Through the waterfall', value: fmtMoney(r.valueNow) }, { label: 'At book', value: fmtMoney(r.book) }] })}>{fmtX(x)}</Fig>;
      },
    },
  ], [pe]);
  if (!bs) return <div className="pe-empty">No quarterly statements are on file for {pe.company?.name ?? 'the company'} at the As Of date. Add its statements (statement periods linked to the company) and they show here and on Financials.</div>;
  const debt = bs.ties.find((t) => t.key === 'debt');
  const cash = bs.ties.find((t) => t.key === 'cash');
  const tie = (t: PeBalanceSheet['ties'][number] | undefined) => (t ? <Fig name={`${t.label}: statement against the cap table`} how={() => tieHow(pe, t)}>{fmtMoney(t.statement)}</Fig> : '—');
  return (
    <>
      <section className="da-sec">
        <Head title="Tied to the cap table">The newest reported quarter against the cap table at the As Of date, and the trailing twelve months.</Head>
        {bs.beforeClose && <div className="pe-note">The newest statement is before the deal closes on {fmtDay(bs.beforeClose)}: it is the company before the buyout, so its debt and cash will not tie to the pro forma cap table.</div>}
        <div className="da-ribbon">
          <div className="da-facts six">
            <Fact title="LTM revenue" sub={bs.ltm.end ? `to ${fmtDay(bs.ltm.end)}` : undefined}><Fig name="LTM revenue" how={() => ({ title: 'LTM revenue', value: fmtMoney(bs.ltm.revenue), formula: 'The last four reported quarters\' revenue added up, as the Financials tab works it.' })}>{fmtMoney(bs.ltm.revenue)}</Fig></Fact>
            <Fact title="LTM EBITDA"><Fig name="LTM EBITDA" how={() => ({ title: 'LTM EBITDA', value: fmtMoney(bs.ltm.ebitda), formula: 'The last four reported quarters\' EBITDA (revenue less cost of sales and operating expenses) added up.' })}>{fmtMoney(bs.ltm.ebitda)}</Fig></Fact>
            <Fact title="Debt reported" sub={debt ? <>cap table {fmtMoney(debt.capTable)}</> : undefined}>{tie(debt)}</Fact>
            <Fact title="Debt difference">{debt ? <Fig name="Debt difference" how={() => tieHow(pe, debt)}>{fmtMoney(debt.diff)}</Fig> : '—'}</Fact>
            <Fact title="Cash reported" sub={cash ? <>cap table {fmtMoney(cash.capTable)}</> : undefined}>{tie(cash)}</Fact>
            <Fact title="Cash difference">{cash ? <Fig name="Cash difference" how={() => tieHow(pe, cash)}>{fmtMoney(cash.diff)}</Fig> : '—'}</Fact>
          </div>
        </div>
      </section>
      <section className="da-sec">
        <Head title="Balance sheet">As reported, newest quarter first. Totals and retained earnings are worked out from the lines, as on the Financials tab.</Head>
        <AppGrid rows={bs.lines} columns={columns} getRowId={(r) => r.code} autoHeight getRowClass={(p) => (p.data?.derived ? 'pe-classrow' : undefined)} />
      </section>
      <section className="da-sec">
        <Head title="Classes at book and through the waterfall">Each class at what it stands at on the books (a debt class&apos;s balance, an equity class&apos;s units at the issue price) against what the waterfall pays it now.</Head>
        <AppGrid rows={bs.byClass} columns={classColumns} getRowId={(r) => r.classId} autoHeight getRowHeight={TALL} />
      </section>
    </>
  );
}

// ---------------------------------------------------------------- Exit

const draftOf = (i: PeInputs) => ({ multiple: i.exitMultiple == null ? '' : String(i.exitMultiple), ebitda: i.exitEbitda == null ? '' : String(i.exitEbitda), date: i.exitDate ?? '', sold: i.partialSoldPct == null ? '' : String(i.partialSoldPct) });
const numIn = (raw: string): number | null => { const t = raw.trim().replace(/[,%$x]/gi, ''); if (!t) return null; const n = Number(t); return Number.isFinite(n) ? n : null; };

function Exit({ pe, running, onRun }: { pe: PeInvestment; running: boolean; onRun: (inputs: Partial<PeInputs> | null) => void }) {
  const [draft, setDraft] = useState(() => draftOf(pe.inputs));
  useEffect(() => { setDraft(draftOf(pe.inputs)); }, [pe.inputs]);
  const run = () => {
    const out: Partial<PeInputs> = {};
    const m = numIn(draft.multiple); if (m != null) out.exitMultiple = m;
    const e = numIn(draft.ebitda); if (e != null) out.exitEbitda = e;
    if (/^\d{4}-\d{2}-\d{2}$/.test(draft.date.trim())) out.exitDate = draft.date.trim();
    const s = numIn(draft.sold); if (s != null) out.partialSoldPct = s;
    onRun(Object.keys(out).length ? out : null);
  };
  const onKey = (event: KeyboardEvent) => { if (event.key === 'Enter') run(); };
  const x = pe.exit;
  const partial = pe.events.find((e) => e.kind === 'PARTIAL_REALIZATION');
  const lineHow = (title: string): SurfaceHow => (x ? eventHow(pe, x) : { title, formula: 'No exit line on file.' });
  const w = x?.waterfall ?? null;

  const holderColumns = useMemo<ColDef<PeWaterfall['byHolder'][number]>[]>(() => {
    if (!w) return [];
    const total = w.enterpriseValue + w.cash;
    return [
      { colId: 'holder', headerName: 'Holder', flex: 2, minWidth: 260, valueGetter: (p) => p.data?.name, cellRenderer: (p: { data?: PeWaterfall['byHolder'][number] }) => <span className="pe-name"><span className={p.data!.ours ? 'pe-ours' : undefined}>{p.data!.ours && p.data!.fundId ? <Link href={fundHref(p.data!.fundId)}>{p.data!.name}</Link> : p.data!.name}</span><small>{p.data!.kindLabel}</small></span> },
      { colId: 'amount', headerName: 'Paid at exit', type: 'numericColumn', flex: 1, minWidth: 140, valueGetter: (p) => p.data?.amount, cellRenderer: (p: { data?: PeWaterfall['byHolder'][number] }) => <Fig name={`Paid at exit, ${p.data!.name}`} how={() => waterfallHow(pe, w, 'Waterfall at the exit')}>{fmtMoney(p.data!.amount)}</Fig> },
      { colId: 'share', headerName: 'Share of proceeds', type: 'numericColumn', flex: 1, minWidth: 140, valueGetter: (p) => (p.data ? p.data.amount / total : null), cellRenderer: (p: { data?: PeWaterfall['byHolder'][number] }) => <Fig name={`Share of proceeds, ${p.data!.name}`} how={() => waterfallHow(pe, w, 'Waterfall at the exit')}>{fmtPct((p.data!.amount / total) * 100, 1)}</Fig> },
    ];
  }, [pe, w]);
  const sensColumns = useMemo<ColDef<PeSensitivity>[]>(() => [
    { colId: 'multiple', headerName: 'Exit multiple', minWidth: 120, valueGetter: (p) => p.data?.multiple, cellRenderer: (p: { data?: PeSensitivity }) => <Fig name={`Exit at ${fmtX(p.data!.multiple)}`} how={() => sensitivityHow(pe, p.data!)}>{x && Math.abs(p.data!.multiple - (x.multiple ?? 0)) < 1e-9 ? <b>{fmtX(p.data!.multiple)}</b> : fmtX(p.data!.multiple)}</Fig> },
    { colId: 'ev', headerName: 'Enterprise value', type: 'numericColumn', flex: 1, minWidth: 140, valueGetter: (p) => p.data?.enterpriseValue, cellRenderer: (p: { data?: PeSensitivity }) => <Fig name={`Enterprise value at ${fmtX(p.data!.multiple)}`} how={() => sensitivityHow(pe, p.data!)}>{fmtMoney(p.data!.enterpriseValue)}</Fig> },
    ...pe.classes.filter((c) => !c.debt).map((c): ColDef<PeSensitivity> => ({
      colId: `c${c.id}`, headerName: c.name, wrapHeaderText: true, autoHeaderHeight: true, type: 'numericColumn', flex: 1, minWidth: 150,
      valueGetter: (p) => p.data?.byClass.find((b) => b.classId === c.id)?.paid ?? 0,
      cellRenderer: (p: { data?: PeSensitivity }) => <Fig name={`${c.name} at ${fmtX(p.data!.multiple)}`} how={() => sensitivityHow(pe, p.data!)}>{fmtMoney(p.data!.byClass.find((b) => b.classId === c.id)?.paid ?? 0)}</Fig>,
    })),
    { colId: 'us', headerName: 'To our funds', type: 'numericColumn', flex: 1, minWidth: 140, valueGetter: (p) => p.data?.toUs, cellRenderer: (p: { data?: PeSensitivity }) => <Fig name={`To our funds at ${fmtX(p.data!.multiple)}`} how={() => sensitivityHow(pe, p.data!)}>{fmtMoney(p.data!.toUs)}</Fig> },
    { colId: 'moic', headerName: 'Our MOIC', type: 'numericColumn', minWidth: 120, valueGetter: (p) => p.data?.moic, cellRenderer: (p: { data?: PeSensitivity }) => <Fig name={`Our MOIC at ${fmtX(p.data!.multiple)}`} how={() => sensitivityHow(pe, p.data!)}>{fmtX(p.data!.moic)}</Fig> },
  ], [pe, x]);

  const field = (label: string, title: string, key: keyof typeof draft, placeholder: string, width: number, how: () => SurfaceHow) => (
    <label className="pe-field" style={{ width }}>
      <Fig name={title} how={how}><span>{label}</span></Fig>
      <input value={draft[key]} placeholder={placeholder} inputMode={key === 'date' ? undefined : 'decimal'} onChange={(e) => setDraft({ ...draft, [key]: e.target.value })} onKeyDown={onKey} />
    </label>
  );
  return (
    <>
      <section className="da-sec">
        <Head title="Exit inputs">Blank keeps the plan line&apos;s own. Every private equity tab on this deal runs again at what you type; nothing is saved.</Head>
        <div className="pe-fields">
          {field('Exit multiple (x)', 'Exit multiple', 'multiple', x?.multiple != null ? x.multiple.toFixed(1) : '', 130, () => lineHow('Exit multiple'))}
          {field('Exit EBITDA', 'Exit EBITDA', 'ebitda', x?.ebitda != null ? String(Math.round(x.ebitda)) : '', 160, () => lineHow('Exit EBITDA'))}
          {field('Exit date', 'Exit date', 'date', x?.date ?? 'YYYY-MM-DD', 140, () => lineHow('Exit date'))}
          {partial && field('Partial sale (%)', 'Partial sale', 'sold', partial.soldPct != null ? String(partial.soldPct) : '', 130, () => eventHow(pe, partial))}
          <div className="pe-runbar">
            <button type="button" className="btn btn-sm btn-primary" onClick={run} disabled={running}>{running ? 'Running…' : 'Run the plan'}</button>
            <button type="button" className="btn btn-sm" onClick={() => onRun(null)} disabled={running}>Reset inputs</button>
          </div>
        </div>
      </section>
      {!x ? <div className="pe-empty">The plan has no exit after the As Of date: add a PE plan line of kind Exit linked to the company.</div> : (
        <>
          <section className="da-sec">
            <Head title="At the exit">{fmtDay(x.date)}{x.evFrom === 'PAGE' ? ', at the inputs typed above' : ''}: what the exit enterprise value pays each holder, ours first.</Head>
            <div className="da-ribbon">
              <div className="da-facts six">
                <Fact title="Exit date"><Kept bind={onLine(x, PE_ATTR.plan.date, 'Date')} value={x.date}>{fmtDay(x.date)}</Kept></Fact>
                <Fact title="Exit EBITDA"><Fig name="Exit EBITDA" how={() => eventHow(pe, x)}>{fmtMoney(x.ebitda)}</Fig></Fact>
                <Fact title="Exit multiple"><Fig name="Exit multiple" how={() => eventHow(pe, x)}>{fmtX(x.multiple)}</Fig></Fact>
                <Fact title="Enterprise value"><Fig name="Exit enterprise value" how={() => eventHow(pe, x)}>{fmtMoney(x.enterpriseValue)}</Fig></Fact>
                <Fact title="To our funds"><Fig name="Exit proceeds to our funds" how={() => eventHow(pe, x)}>{fmtMoney(x.toUs)}</Fig></Fact>
                <Fact title="Our projected MOIC"><Fig name="Projected MOIC" how={() => oursHow(pe, 'moicProjected')}>{fmtX(pe.ours.moicProjected)}</Fig></Fact>
              </div>
            </div>
            {w && <AppGrid rows={w.byHolder} columns={holderColumns} getRowId={(h) => `${h.kind}:${h.name}`} autoHeight getRowHeight={TALL} />}
          </section>
          {w && (
            <section className="da-sec">
              <Head title="Waterfall at the exit">
                <Fig name="Waterfall at the exit" how={() => waterfallHow(pe, w, 'Waterfall at the exit')}>{fmtMoney(w.enterpriseValue)}</Fig> of enterprise value plus cash, paid down the classes in order. Incentive units vest fully at the exit.
              </Head>
              <StepsGrid pe={pe} w={w} />
            </section>
          )}
          <section className="da-sec">
            <Head title="Exit multiple sensitivity">The whole plan run again with the exit at each multiple: what each equity class is paid, what reaches our funds and our multiple on every flow.</Head>
            <AppGrid rows={x.sensitivity} columns={sensColumns} getRowId={(r) => String(r.multiple)} autoHeight />
          </section>
        </>
      )}
    </>
  );
}

// ---------------------------------------------------------------- Waterfall: every event down the stack

type StackRow = { id: string; c: PeClass | null; label: string; sub: string; kind: 'class' | 'raised' | 'us' | 'others' };

function afterHow(pe: PeInvestment, e: PeEvent, c: PeClass): SurfaceHow {
  const a = e.after.find((x) => x.classId === c.id);
  const before = (() => {
    const i = pe.events.indexOf(e);
    if (i <= 0) return c.debt ? c.principal : c.units;
    return pe.events[i - 1].after.find((x) => x.classId === c.id)?.balance ?? null;
  })();
  const moved = e.byClass.find((x) => x.classId === c.id)?.amount ?? 0;
  return {
    title: `${c.name} after ${e.name}`, value: c.debt ? fmtMoney(a?.balance) : fmtShares(a?.balance),
    formula: c.debt
      ? 'The balance before the line, plus any interest the line accrued in kind, plus what the line borrowed in the class, less what it repaid. Zero once repaid.'
      : 'The units before the line, plus units the line issued (an infusion priced at the waterfall value), less units sold. Zero once the company is sold.',
    rows: [
      { label: 'Before the line', value: c.debt ? fmtMoney(before) : fmtShares(before) },
      { label: 'Cash to (or from) the class', value: fmtMoney(moved) },
      ...(e.raised?.classId === c.id ? [{ label: 'Borrowed in the class', value: fmtMoney(e.raised.amount) }] : []),
      { label: 'After the line', value: c.debt ? fmtMoney(a?.balance) : fmtShares(a?.balance) },
    ],
  };
}

function Waterfall({ pe }: { pe: PeInvestment }) {
  const events = pe.events;
  const rows = useMemo<StackRow[]>(() => [
    ...pe.classes.map((c) => ({ id: c.id, c, label: c.name, sub: c.kindLabel, kind: 'class' as const })),
    { id: 'raised', c: null, label: 'New debt raised', sub: 'permanent financing, recap', kind: 'raised' as const },
    { id: 'us', c: null, label: 'Our funds', sub: 'across every class they hold', kind: 'us' as const },
    { id: 'others', c: null, label: 'Everyone else', sub: 'co-sponsor, management, lenders', kind: 'others' as const },
  ], [pe]);
  const head = (e: PeEvent) => `${fmtDay(e.date)} ${e.kindLabel}`;
  const cashColumns = useMemo<ColDef<StackRow>[]>(() => [
    { colId: 'class', headerName: 'Class', flex: 2, minWidth: 240, pinned: 'left', valueGetter: (p) => p.data?.label, cellRenderer: (p: { data?: StackRow }) => <span className="pe-name">{p.data!.c ? <Link href={surfaceHref(p.data!.c.id)}><b>{p.data!.label}</b></Link> : <b>{p.data!.label}</b>}<small>{p.data!.sub}</small></span> },
    ...events.map((e): ColDef<StackRow> => ({
      colId: `e${e.lineId}`, headerName: head(e), headerTooltip: e.name, wrapHeaderText: true, autoHeaderHeight: true, type: 'numericColumn', flex: 1, minWidth: 150,
      valueGetter: (p) => {
        const r = p.data;
        if (!r) return null;
        if (r.kind === 'class') return e.byClass.find((x) => x.classId === r.id)?.amount ?? 0;
        if (r.kind === 'raised') return e.raised?.amount ?? 0;
        return r.kind === 'us' ? e.toUs : e.toOthers;
      },
      cellRenderer: (p: { data?: StackRow; value?: number | null }) => {
        const r = p.data!;
        const v = p.value ?? 0;
        if (r.kind === 'raised' && !e.raised) return <span className="pe-nil">—</span>;
        const shown = r.kind === 'raised' ? <>{fmtMoney(v)}<small className="pe-sub">{e.raised!.className}</small></> : Math.abs(v) < 0.5 ? <span className="pe-nil">—</span> : fmtMoney(v);
        return <Fig name={`${r.label}, ${e.name}`} how={() => eventHow(pe, e)}>{shown}</Fig>;
      },
    })),
  ], [pe, events]);
  const balanceColumns = useMemo<ColDef<PeClass>[]>(() => [
    { colId: 'class', headerName: 'Class', flex: 2, minWidth: 240, pinned: 'left', valueGetter: (p) => p.data?.name, cellRenderer: (p: { data?: PeClass }) => <span className="pe-name"><b>{p.data!.name}</b><small>{p.data!.debt ? 'balance' : 'units'}</small></span> },
    {
      colId: 'now', headerName: `Now, ${fmtDay(pe.asOfDate)}`, type: 'numericColumn', flex: 1, minWidth: 150, valueGetter: (p) => (p.data?.debt ? p.data.principal : p.data?.units),
      cellRenderer: (p: { data?: PeClass }) => (p.data!.debt
        ? <Kept bind={classTerm(p.data!, 'principal', 'Balance')} value={p.data!.principal}>{fmtMoney(p.data!.principal)}</Kept>
        : <Kept bind={classTerm(p.data!, 'units', 'Units outstanding')} value={p.data!.units}>{fmtShares(p.data!.units)}</Kept>),
    },
    ...events.map((e): ColDef<PeClass> => ({
      colId: `a${e.lineId}`, headerName: head(e), headerTooltip: e.name, wrapHeaderText: true, autoHeaderHeight: true, type: 'numericColumn', flex: 1, minWidth: 150,
      valueGetter: (p) => e.after.find((x) => x.classId === p.data?.id)?.balance ?? null,
      cellRenderer: (p: { data?: PeClass }) => {
        const a = e.after.find((x) => x.classId === p.data!.id);
        if (!a) return <span className="pe-nil">—</span>;
        return <Fig name={`${p.data!.name} after ${e.name}`} how={() => afterHow(pe, e, p.data!)}>{a.balance < 0.5 ? <span className="pe-nil">{a.debt ? 'repaid' : 'sold'}</span> : a.debt ? fmtMoney(a.balance) : fmtShares(a.balance)}</Fig>;
      },
    })),
  ], [pe, events]);
  const eventColumns = useMemo<ColDef<PeEvent>[]>(() => [
    { colId: 'date', headerName: 'Date', minWidth: 120, valueGetter: (p) => p.data?.date, cellRenderer: (p: { data?: PeEvent }) => <Kept bind={onLine(p.data!, PE_ATTR.plan.date, 'Date')} value={p.data!.date}>{fmtDay(p.data!.date)}</Kept> },
    { colId: 'name', headerName: 'Event', flex: 3, minWidth: 320, valueGetter: (p) => p.data?.name, cellRenderer: (p: { data?: PeEvent }) => <span className="pe-name"><Link href={`/pe_plan_lines/${p.data!.lineId}`}>{p.data!.name}</Link><small>{p.data!.kindLabel}{p.data!.skipped ? ` · did nothing: ${p.data!.skipped}` : p.data!.note ? ` · ${p.data!.note}` : ''}</small></span> },
    { colId: 'amount', headerName: 'Amount', type: 'numericColumn', flex: 1, minWidth: 130, valueGetter: (p) => p.data?.amount, cellRenderer: (p: { data?: PeEvent }) => <Fig name={`Amount, ${p.data!.name}`} how={() => eventHow(pe, p.data!)}>{fmtMoney(p.data!.amount)}</Fig> },
    { colId: 'ev', headerName: 'Enterprise value', type: 'numericColumn', flex: 1, minWidth: 140, valueGetter: (p) => p.data?.enterpriseValue, cellRenderer: (p: { data?: PeEvent }) => (p.data!.enterpriseValue == null ? <span className="pe-nil">—</span> : <Fig name={`Enterprise value, ${p.data!.name}`} how={() => eventHow(pe, p.data!)}>{fmtMoney(p.data!.enterpriseValue)}</Fig>) },
  ], [pe]);
  if (!events.length) return <div className="pe-empty">No planned events after the As Of date: add PE plan lines (infusions, bridge takeouts, recaps, partial sales, the exit) linked to the company.</div>;
  return (
    <>
      <section className="da-sec">
        <Head title="Cash down the stack">Each planned event in date order, stepped through the waterfall: cash paid to a class is positive, cash a class puts in is negative. New debt raised is the borrowing that funds the event, such as the term loan that takes out the sponsor bridge.</Head>
        <AppGrid rows={rows} columns={cashColumns} getRowId={(r) => r.id} autoHeight getRowHeight={TALL} getRowClass={(p) => (p.data?.kind === 'class' ? undefined : 'pe-classrow')} />
      </section>
      <section className="da-sec">
        <Head title="Each class after each event">Debt at its balance, equity in units, once each event has run. A bridge taken out by the permanent financing shows as repaid as the term loan grows; equity shows as sold once the company is sold.</Head>
        <AppGrid rows={pe.classes} columns={balanceColumns} getRowId={(r) => r.id} autoHeight getRowHeight={TALL} />
      </section>
      <section className="da-sec">
        <Head title="The events">What each event is and what it moved for the company. Open one for its plan line.</Head>
        <AppGrid rows={events} columns={eventColumns} getRowId={(e) => e.lineId} autoHeight getRowHeight={TALL} />
      </section>
    </>
  );
}

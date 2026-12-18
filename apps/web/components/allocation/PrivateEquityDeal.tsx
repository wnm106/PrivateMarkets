'use client';

import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react';
import Link from 'next/link';
import { Bound as BoundValue, Derived, type Derivation } from '@/components/detail/DerivedValue';
import type { AttrBind } from '@/components/detail/InspectValue';
import { useSurfaceDates } from '@/components/certification/CertificationScope';
import { AppGrid, type ColDef } from '@/components/grid/AppGrid';
import { usePublishTabs, type TabPayload } from '@/lib/view-context';
import { useLatestRequest } from '@/lib/use-latest-request';
import { pageRun } from '@/lib/deal-tabs/page-run';
import { loadPeDeal, peDealTabs, PE_DEAL_TAB_INFO, PE_PANEL_KEYS, type PeDealTabKey, type PeInvestment } from '@/lib/deal-tabs/private-equity';
import type { PeClass, PeEvent, PeFund, PeHolder } from '@surfaces/security/src/lib/pe';
import {
  attachHow, classTerm, eventHow, evHow, fdHow, fundHow, holderHow, kindHow, leverageHow, onHolderCost, onHolderUnits, onLine, oursHow, ownershipHow, stepHow, waterfallHow,
} from '@surfaces/security/src/lib/pe-how';
import { PE_ATTR } from '@surfaces/security/src/lib/pe';
import { fmtDay, fmtMoney, fmtPct, fmtRate, fmtShares, fmtX } from '@surfaces/security/src/lib/format';

export { PE_DEAL_TAB_INFO, PE_PANEL_KEYS, type PeDealTabKey };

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
  /** The private equity tabs the surface qualified for this deal, in page order. */
  shown: PeDealTabKey[];
}) {
  const { asOfDate, knowledgeDate } = useSurfaceDates();
  const [pe, setPe] = useState<PeInvestment | null>(null);
  const [error, setError] = useState<string | null>(null);
  const latest = useLatestRequest();

  const load = useCallback(async () => {
    const request = latest.begin();
    setError(null);
    const result = await loadPeDeal(pageRun(request.signal), { dealId, asOfDate, knowledgeDate });
    if (!request.current(result) || 'aborted' in result) return;
    if ('error' in result) {
      setError(result.error);
      return;
    }
    setPe(result.value);
  }, [latest, asOfDate, knowledgeDate, dealId]);

  useEffect(() => { void load(); }, [load]);

  // The same story the assistant reads off the page (lib/deal-tabs/private-equity.ts).
  usePublishTabs(useMemo(() => peDealTabs(pe, shown) as Record<string, TabPayload>, [pe, shown]));

  if (!shown.includes(tab as PeDealTabKey)) return null;
  return (
    <div className="da pe-deal">
      {error && <div className="xp-error">{error}</div>}
      {!pe && !error && <div className="xp-empty">Loading the company&apos;s cap table…</div>}
      {pe && !pe.ok && <div className="pe-empty">{pe.reason || `No company cap table is linked to ${dealName || 'this deal'} yet.`}</div>}
      {pe?.ok && pe.company && (
        <>
          {pe.proForma && (
            <div className="pe-note">
              Not yet closed: our funds&apos; proposed amounts are shown as if the deal closed on {fmtDay(pe.proForma.closeDate)}, the target close date.
            </div>
          )}
          {tab === 'pe_captable' && <CapTable pe={pe} />}
          {tab === 'pe_flows' && <EquityFlows pe={pe} />}
        </>
      )}
    </div>
  );
}

// ---------------------------------------------------------------- Cap table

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

  const steps = pe.valueNow?.steps ?? [];
  const stepColumns = useMemo<ColDef<(typeof steps)[number]>[]>(() => [
    { colId: 'name', headerName: 'Paid in order', flex: 2, minWidth: 220, valueGetter: (p) => p.data?.name, cellRenderer: (p: { data?: (typeof steps)[number] }) => <span className="pe-name"><b>{p.data!.name}</b><small>{p.data!.kindLabel}{p.data!.converted ? ' · converts' : ''}</small></span> },
    { colId: 'claim', headerName: 'Claim', type: 'numericColumn', minWidth: 130, valueGetter: (p) => p.data?.claim, cellRenderer: (p: { data?: (typeof steps)[number] }) => <Fig name={`Claim, ${p.data!.name}`} how={() => stepHow(pe, pe.valueNow!, p.data!.classId)}>{fmtMoney(p.data!.claim)}</Fig> },
    { colId: 'paid', headerName: 'Paid', type: 'numericColumn', minWidth: 130, valueGetter: (p) => p.data?.paid, cellRenderer: (p: { data?: (typeof steps)[number] }) => <Fig name={`Paid, ${p.data!.name}`} how={() => stepHow(pe, pe.valueNow!, p.data!.classId)}>{fmtMoney(p.data!.paid)}</Fig> },
    { colId: 'short', headerName: 'Shortfall', type: 'numericColumn', minWidth: 120, valueGetter: (p) => p.data?.shortfall, cellRenderer: (p: { data?: (typeof steps)[number] }) => <Fig name={`Shortfall, ${p.data!.name}`} how={() => stepHow(pe, pe.valueNow!, p.data!.classId)}>{fmtMoney(p.data!.shortfall)}</Fig> },
    { colId: 'us', headerName: 'To our funds', type: 'numericColumn', flex: 1, minWidth: 110, valueGetter: (p) => p.data?.toUs, cellRenderer: (p: { data?: (typeof steps)[number] }) => <Fig name={`To our funds, ${p.data!.name}`} how={() => stepHow(pe, pe.valueNow!, p.data!.classId)}>{fmtMoney(p.data!.toUs)}</Fig> },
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
        <Head title="Capitalization">Each class in order of payment, with every holder under it. Our funds and vehicles are marked. Open a class for its own page.</Head>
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
          <AppGrid rows={steps} columns={stepColumns} getRowId={(r) => r.classId} autoHeight getRowHeight={TALL} />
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

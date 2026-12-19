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
import { loadPeDeal, peDealTabs, peInputsFrom, PE_DEAL_TAB_INFO, PE_PANEL_KEYS, type PeDealTabKey, type PeInputs, type PeInvestment } from '@/lib/deal-tabs/private-equity';
import type { PeClass, PeEvent, PeFund, PeSensitivity, PeWaterfall } from '@surfaces/security/src/lib/pe';
import {
  classTerm, eventHow, fundHow, holderExitHow, onLine, oursHow, sensitivityHow, stepHow, waterfallHow,
} from '@surfaces/security/src/lib/pe-how';
import { PE_ATTR } from '@surfaces/security/src/lib/pe';
import { fmtDay, fmtMoney, fmtPct, fmtRate, fmtShares, fmtUsd, fmtX } from '@surfaces/security/src/lib/format';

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
  /** The private equity-only tabs the surface qualified for this deal, in page order. Capital structure is shared with credit and owned by DealCapitalStructure. */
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

  // The private equity-only tabs, from the same run; Capital structure is published by DealCapitalStructure.
  usePublishTabs(useMemo(() => peDealTabs(pe, shown) as unknown as Record<string, TabPayload>, [pe, shown]));

  if (!shown.includes(tab as PeDealTabKey)) return null;
  return (
    <div className="da pe-deal">
      {error && <div className="xp-error">{error}</div>}
      {!pe && !error && <div className="xp-empty">Loading the company&apos;s story…</div>}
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
          {tab === 'pe_exit' && <Exit pe={pe} running={running} onRun={onRun} />}
          {tab === 'pe_waterfall' && <Waterfall pe={pe} />}
          {tab === 'pe_flows' && <EquityFlows pe={pe} />}
        </>
      )}
    </div>
  );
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
type Takeout = { event: PeEvent; amount: number; bridgeName: string };

const monthYear = (date: string) => {
  const parts = fmtDay(date).split(' ');
  return parts.length === 3 ? `${parts[1]} ${parts[2]}` : fmtDay(date);
};

/** Incremental borrowings in each class: planned bridge takeouts funded by it. */
function takeoutsByClass(pe: PeInvestment): Map<string, Takeout[]> {
  const out = new Map<string, Takeout[]>();
  for (const event of pe.events) {
    if (event.skipped || event.kind !== 'BRIDGE_REPAY' || !event.raised || event.raised.amount <= 0) continue;
    const list = out.get(event.raised.classId) ?? [];
    list.push({ event, amount: event.raised.amount, bridgeName: event.className ?? 'bridge' });
    out.set(event.raised.classId, list);
  }
  return out;
}

function takeoutSummary(items: Takeout[]): string {
  const total = items.reduce((s, x) => s + x.amount, 0);
  const dates = [...new Set(items.map((x) => monthYear(x.event.date)))];
  const bridges = [...new Set(items.map((x) => x.bridgeName))];
  const when = dates.length === 1 ? dates[0] : `${dates[0]} and later`;
  return `Includes ${fmtUsd(total)} ${when} takeout of the ${bridges.join(' and ')}`;
}

function takeoutHow(pe: PeInvestment, items: Takeout[], className: string): SurfaceHow {
  const total = items.reduce((s, x) => s + x.amount, 0);
  return {
    title: `Incremental financing in ${className}`, value: fmtMoney(total),
    formula: 'A planned bridge takeout funded by this class adds what it repays (principal and accrued PIK) to this class\'s balance; the bridge is repaid and leaves the stack.',
    rows: items.map((x) => ({
      label: x.event.name, sub: `${fmtDay(x.event.date)} · took out ${x.bridgeName}`, value: fmtMoney(x.amount),
      how: () => eventHow(pe, x.event),
    })),
  };
}

/** One waterfall as a grid: each class's claim, what it is paid, what it is short and what reaches our funds. */
function StepsGrid({ pe, w }: { pe: PeInvestment; w: PeWaterfall }) {
  const takeouts = useMemo(() => takeoutsByClass(pe), [pe]);
  const columns = useMemo<ColDef<Step>[]>(() => [
    {
      colId: 'name', headerName: 'Paid in order', flex: 2, minWidth: 240, valueGetter: (p) => p.data?.name,
      cellRenderer: (p: { data?: Step }) => {
        const step = p.data!;
        const funded = takeouts.get(step.classId);
        return (
          <span className="pe-name">
            <Fig name={`${step.name} in the waterfall`} how={() => stepHow(pe, w, step.classId)}><b>{step.name}</b></Fig>
            <small>{step.kindLabel}{step.converted ? ' · converts' : ''}</small>
            {funded && (
              <Fig name={`Incremental financing in ${step.name}`} how={() => takeoutHow(pe, funded, step.name)}>
                <span className="pe-takeout">{takeoutSummary(funded)}</span>
              </Fig>
            )}
          </span>
        );
      },
    },
    { colId: 'claim', headerName: 'Claim', type: 'numericColumn', minWidth: 130, valueGetter: (p) => p.data?.claim, cellRenderer: (p: { data?: Step }) => <Fig name={`Claim, ${p.data!.name}`} how={() => stepHow(pe, w, p.data!.classId)}>{fmtMoney(p.data!.claim)}</Fig> },
    { colId: 'paid', headerName: 'Paid', type: 'numericColumn', minWidth: 130, valueGetter: (p) => p.data?.paid, cellRenderer: (p: { data?: Step }) => <Fig name={`Paid, ${p.data!.name}`} how={() => stepHow(pe, w, p.data!.classId)}>{fmtMoney(p.data!.paid)}</Fig> },
    { colId: 'per', headerName: 'Per unit', type: 'numericColumn', minWidth: 110, valueGetter: (p) => p.data?.perUnit, cellRenderer: (p: { data?: Step }) => <Fig name={`Per unit, ${p.data!.name}`} how={() => stepHow(pe, w, p.data!.classId)}>{p.data!.perUnit == null ? '—' : p.data!.perUnit.toFixed(2)}</Fig> },
    { colId: 'short', headerName: 'Shortfall', type: 'numericColumn', minWidth: 120, valueGetter: (p) => p.data?.shortfall, cellRenderer: (p: { data?: Step }) => <Fig name={`Shortfall, ${p.data!.name}`} how={() => stepHow(pe, w, p.data!.classId)}>{fmtMoney(p.data!.shortfall)}</Fig> },
    { colId: 'us', headerName: 'To our funds', type: 'numericColumn', flex: 1, minWidth: 120, valueGetter: (p) => p.data?.toUs, cellRenderer: (p: { data?: Step }) => <Fig name={`To our funds, ${p.data!.name}`} how={() => stepHow(pe, w, p.data!.classId)}>{fmtMoney(p.data!.toUs)}</Fig> },
  ], [pe, w, takeouts]);
  return <AppGrid rows={w.steps} columns={columns} getRowId={(r) => r.classId} autoHeight getRowHeight={(p) => (p.data && takeouts.has(p.data.classId) ? 88 : TALL())} />;
}

// ---------------------------------------------------------------- Exit

const draftOf = (i: PeInputs) => ({ multiple: i.exitMultiple == null ? '' : String(i.exitMultiple), ebitda: i.exitEbitda == null ? '' : String(i.exitEbitda), date: i.exitDate ?? '', sold: i.partialSoldPct == null ? '' : String(i.partialSoldPct) });
const numIn = (raw: string): number | null => { const t = raw.trim().replace(/[,%$x]/gi, ''); if (!t) return null; const n = Number(t); return Number.isFinite(n) ? n : null; };

type SensGridRow = { multiple: number; cells: PeSensitivity[] };

function Exit({ pe, running, onRun }: { pe: PeInvestment; running: boolean; onRun: (inputs: Partial<PeInputs> | null) => void }) {
  const [draft, setDraft] = useState(() => draftOf(pe.inputs));
  const [sensView, setSensView] = useState<'multiple' | 'grid'>('multiple');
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
  const grid = x?.sensitivityGrid ?? null;

  const holderColumns = useMemo<ColDef<PeWaterfall['byHolder'][number]>[]>(() => {
    if (!w) return [];
    const total = w.enterpriseValue + w.cash;
    const howOf = (h: PeWaterfall['byHolder'][number]) => () => holderExitHow(h);
    return [
      { colId: 'holder', headerName: 'Holder', flex: 2, minWidth: 250, valueGetter: (p) => p.data?.name, cellRenderer: (p: { data?: PeWaterfall['byHolder'][number] }) => <span className="pe-name"><span className={p.data!.ours ? 'pe-ours' : undefined}>{p.data!.ours && p.data!.fundId ? <Link href={fundHref(p.data!.fundId)}>{p.data!.name}</Link> : p.data!.name}</span><small>{p.data!.kindLabel}</small></span> },
      { colId: 'amount', headerName: 'Paid at exit', type: 'numericColumn', flex: 1, minWidth: 140, valueGetter: (p) => p.data?.amount, cellRenderer: (p: { data?: PeWaterfall['byHolder'][number] }) => <Fig name={`Paid at exit, ${p.data!.name}`} how={howOf(p.data!)}>{fmtMoney(p.data!.amount)}</Fig> },
      { colId: 'interim', headerName: 'Interim proceeds', headerTooltip: 'Settled distributions plus cash paid to the holder before the exit.', type: 'numericColumn', flex: 1, minWidth: 140, valueGetter: (p) => p.data?.interimProceeds, cellRenderer: (p: { data?: PeWaterfall['byHolder'][number] }) => <Fig name={`Interim proceeds, ${p.data!.name}`} how={howOf(p.data!)}>{p.data!.interimProceeds > 0.5 ? fmtMoney(p.data!.interimProceeds) : <span className="pe-nil">—</span>}</Fig> },
      { colId: 'cost', headerName: 'Cost / basis', headerTooltip: 'Cost on file plus planned capital calls before the exit.', type: 'numericColumn', flex: 1, minWidth: 140, valueGetter: (p) => p.data?.costBasis, cellRenderer: (p: { data?: PeWaterfall['byHolder'][number] }) => <Fig name={`Cost basis, ${p.data!.name}`} how={howOf(p.data!)}>{p.data!.costBasis == null ? <span className="pe-nil">—</span> : fmtMoney(p.data!.costBasis)}</Fig> },
      { colId: 'moic', headerName: 'Total MOIC', headerTooltip: '(Interim proceeds + paid at exit) ÷ cost basis.', type: 'numericColumn', flex: 1, minWidth: 120, valueGetter: (p) => p.data?.moic, cellRenderer: (p: { data?: PeWaterfall['byHolder'][number] }) => <Fig name={`Total MOIC, ${p.data!.name}`} how={howOf(p.data!)}>{p.data!.costBasis === 0 ? <span className="pe-nil">n.m.</span> : fmtX(p.data!.moic)}</Fig> },
      { colId: 'share', headerName: 'Share of exit proceeds', type: 'numericColumn', flex: 1, minWidth: 140, valueGetter: (p) => (p.data ? p.data.amount / total : null), cellRenderer: (p: { data?: PeWaterfall['byHolder'][number] }) => <Fig name={`Share of exit proceeds, ${p.data!.name}`} how={howOf(p.data!)}>{fmtPct((p.data!.amount / total) * 100, 1)}</Fig> },
    ];
  }, [w]);
  const sensColumns = useMemo<ColDef<PeSensitivity>[]>(() => [
    { colId: 'multiple', headerName: 'Exit multiple', minWidth: 120, valueGetter: (p) => p.data?.multiple, cellRenderer: (p: { data?: PeSensitivity }) => <Fig name={`Exit at ${fmtX(p.data!.multiple)}`} how={() => sensitivityHow(p.data!)}>{x && Math.abs(p.data!.multiple - (x.multiple ?? 0)) < 1e-9 ? <b>{fmtX(p.data!.multiple)}</b> : fmtX(p.data!.multiple)}</Fig> },
    { colId: 'ev', headerName: 'Enterprise value', type: 'numericColumn', flex: 1, minWidth: 140, valueGetter: (p) => p.data?.enterpriseValue, cellRenderer: (p: { data?: PeSensitivity }) => <Fig name={`Enterprise value at ${fmtX(p.data!.multiple)}`} how={() => sensitivityHow(p.data!)}>{fmtMoney(p.data!.enterpriseValue)}</Fig> },
    ...pe.classes.filter((c) => !c.debt).map((c): ColDef<PeSensitivity> => ({
      colId: `c${c.id}`, headerName: c.name, wrapHeaderText: true, autoHeaderHeight: true, type: 'numericColumn', flex: 1, minWidth: 150,
      valueGetter: (p) => p.data?.byClass.find((b) => b.classId === c.id)?.paid ?? 0,
      cellRenderer: (p: { data?: PeSensitivity }) => <Fig name={`${c.name} at ${fmtX(p.data!.multiple)}`} how={() => sensitivityHow(p.data!)}>{fmtMoney(p.data!.byClass.find((b) => b.classId === c.id)?.paid ?? 0)}</Fig>,
    })),
    { colId: 'us', headerName: 'To our funds at exit (all classes)', headerTooltip: 'All our funds together, across every class including credit debt.', wrapHeaderText: true, autoHeaderHeight: true, type: 'numericColumn', flex: 1, minWidth: 165, valueGetter: (p) => p.data?.toUs, cellRenderer: (p: { data?: PeSensitivity }) => <Fig name={`To our funds at exit at ${fmtX(p.data!.multiple)}`} how={() => sensitivityHow(p.data!)}>{fmtMoney(p.data!.toUs)}</Fig> },
    { colId: 'equityMoic', headerName: 'Equity MOIC', headerTooltip: 'Our equity and bridge stakes only; every flow made and planned. Matches the KPI strip.', type: 'numericColumn', flex: 1, minWidth: 125, valueGetter: (p) => p.data?.equityMoic, cellRenderer: (p: { data?: PeSensitivity }) => <Fig name={`Equity MOIC at ${fmtX(p.data!.multiple)}`} how={() => sensitivityHow(p.data!)}>{fmtX(p.data!.equityMoic)}</Fig> },
    { colId: 'equityIrr', headerName: 'Equity IRR', headerTooltip: 'IRR of our equity and bridge stakes; every flow made and planned.', type: 'numericColumn', flex: 1, minWidth: 120, valueGetter: (p) => p.data?.equityIrr, cellRenderer: (p: { data?: PeSensitivity }) => <Fig name={`Equity IRR at ${fmtX(p.data!.multiple)}`} how={() => sensitivityHow(p.data!)}>{fmtRate(p.data!.equityIrr)}</Fig> },
    { colId: 'allMoic', headerName: 'All-funds MOIC', headerTooltip: 'All our funds, credit funds\' debt positions included; every flow made and planned.', type: 'numericColumn', flex: 1, minWidth: 135, valueGetter: (p) => p.data?.allFundsMoic, cellRenderer: (p: { data?: PeSensitivity }) => <Fig name={`All-funds MOIC at ${fmtX(p.data!.multiple)}`} how={() => sensitivityHow(p.data!)}>{fmtX(p.data!.allFundsMoic)}</Fig> },
    { colId: 'allIrr', headerName: 'All-funds IRR', headerTooltip: 'IRR across all our funds and positions, including credit funds\' debt holdings.', type: 'numericColumn', flex: 1, minWidth: 130, valueGetter: (p) => p.data?.allFundsIrr, cellRenderer: (p: { data?: PeSensitivity }) => <Fig name={`All-funds IRR at ${fmtX(p.data!.multiple)}`} how={() => sensitivityHow(p.data!)}>{fmtRate(p.data!.allFundsIrr)}</Fig> },
  ], [pe, x]);

  const gridRows = useMemo<SensGridRow[]>(() => (grid ? grid.multiples.map((multiple) => ({ multiple, cells: grid.cells.filter((c) => c.multiple === multiple) })) : []), [grid]);
  const gridColumns = useMemo<ColDef<SensGridRow>[]>(() => {
    if (!grid || !x) return [];
    const baseM = x.multiple;
    const baseE = x.ebitda;
    return [
      {
        colId: 'multiple', headerName: 'Exit multiple', minWidth: 120, valueGetter: (p) => p.data?.multiple,
        cellRenderer: (p: { data?: SensGridRow }) => {
          const first = p.data!.cells[0];
          return <Fig name={`Exit at ${fmtX(p.data!.multiple)}`} how={() => (first ? sensitivityHow(first) : { title: 'Exit multiple', formula: 'No sensitivity run.' })}>{baseM != null && Math.abs(p.data!.multiple - baseM) < 1e-9 ? <b>{fmtX(p.data!.multiple)}</b> : fmtX(p.data!.multiple)}</Fig>;
        },
      },
      ...grid.ebitdas.map((ebitda): ColDef<SensGridRow> => {
        const delta = baseE ? (ebitda / baseE - 1) * 100 : null;
        const deltaText = delta == null ? '' : ` (${delta > 0 ? '+' : ''}${Math.round(delta)}%)`;
        return {
          colId: `e${ebitda}`, headerName: `${fmtUsd(ebitda)} EBITDA${deltaText}`, headerTooltip: `Exit EBITDA ${fmtMoney(ebitda)}${delta == null ? '' : `${delta > 0 ? ', +' : ', '}${delta.toFixed(0)}% against the base ${fmtMoney(baseE)}`}`,
          wrapHeaderText: true, autoHeaderHeight: true, type: 'numericColumn', flex: 1, minWidth: 160,
          valueGetter: (p) => p.data?.cells.find((c) => c.ebitda === ebitda) ?? null,
          cellRenderer: (p: { data?: SensGridRow }) => {
            const c = p.data?.cells.find((cell) => cell.ebitda === ebitda);
            if (!c) return null;
            const baseCell = baseM != null && baseE != null && Math.abs(c.multiple - baseM) < 1e-9 && Math.abs(c.ebitda - baseE) < 1e-6;
            return (
              <Fig name={`Exit at ${fmtX(c.multiple)} / ${fmtMoney(c.ebitda)} EBITDA`} how={() => sensitivityHow(c)}>
                <span className={baseCell ? 'pe-mx-cell pe-mx-base' : 'pe-mx-cell'}><b>{fmtX(c.equityMoic)}</b><small className="pe-sub">IRR {fmtRate(c.equityIrr)}</small></span>
              </Fig>
            );
          },
        };
      }),
    ];
  }, [grid, x]);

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
      {!x ? <div className="pe-empty">The plan has no exit after the As Of date: add a capital plan line of kind Exit linked to the company.</div> : (
        <>
          <section className="da-sec">
            <Head title="At the exit">{fmtDay(x.date)}{x.evFrom === 'PAGE' ? ', at the inputs typed above' : ''}: what the exit enterprise value pays each holder, ours first, with cost basis and total MOIC.</Head>
            <div className="da-ribbon">
              <div className="da-facts nine">
                <Fact title="Exit date"><Kept bind={onLine(x, PE_ATTR.plan.date, 'Date')} value={x.date}>{fmtDay(x.date)}</Kept></Fact>
                <Fact title="Exit EBITDA"><Fig name="Exit EBITDA" how={() => eventHow(pe, x)}>{fmtMoney(x.ebitda)}</Fig></Fact>
                <Fact title="Exit multiple"><Fig name="Exit multiple" how={() => eventHow(pe, x)}>{fmtX(x.multiple)}</Fig></Fact>
                <Fact title="Enterprise value"><Fig name="Exit enterprise value" how={() => eventHow(pe, x)}>{fmtMoney(x.enterpriseValue)}</Fig></Fact>
                <Fact title="To our funds at exit" sub="all classes"><Fig name="Exit proceeds to all our funds" how={() => eventHow(pe, x)}>{fmtMoney(x.toUs)}</Fig></Fact>
                <Fact title="Equity MOIC" sub="equity &amp; bridge; all flows"><Fig name="Equity MOIC" how={() => oursHow(pe, 'moicProjected')}>{fmtX(pe.ours.moicProjected)}</Fig></Fact>
                <Fact title="Equity IRR" sub="equity &amp; bridge; all flows"><Fig name="Equity IRR" how={() => oursHow(pe, 'irrProjected')}>{fmtRate(pe.ours.irrProjected)}</Fig></Fact>
                <Fact title="All-funds MOIC" sub="incl. credit debt; all flows"><Fig name="All-funds MOIC" how={() => oursHow(pe, 'allFundsMoic')}>{fmtX(pe.ours.allFundsMoic)}</Fig></Fact>
                <Fact title="All-funds IRR" sub="incl. credit debt; all flows"><Fig name="All-funds IRR" how={() => oursHow(pe, 'allFundsIrr')}>{fmtRate(pe.ours.allFundsIrr)}</Fig></Fact>
              </div>
            </div>
            {w && <AppGrid rows={w.byHolder} columns={holderColumns} getRowId={(h) => `${h.fundId ?? h.kind}:${h.name}`} autoHeight getRowHeight={TALL} />}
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
            <Head title={sensView === 'grid' ? 'Exit multiple × EBITDA sensitivity' : 'Exit multiple sensitivity'}>
              {sensView === 'grid'
                ? 'Each cell is Equity MOIC (bold) and Equity IRR from running the whole plan again at that exit multiple and exit EBITDA, all other inputs as on file. Right-click a cell for the all-funds returns.'
                : 'The whole plan run again with the exit at each multiple of the exit EBITDA, everything else as on file.'}
            </Head>
            <div className="pe-sens-bar">
              <div className="da-seg2 pe-seg" role="group" aria-label="Sensitivity view">
                <button type="button" aria-pressed={sensView === 'multiple'} onClick={() => setSensView('multiple')}>Exit multiple only</button>
                <button type="button" aria-pressed={sensView === 'grid'} onClick={() => setSensView('grid')} disabled={!grid}>Multiple × EBITDA</button>
              </div>
              <p>Equity MOIC and Equity IRR count only our equity and bridge stakes (every flow made and planned), matching the KPI strip. All-funds MOIC and All-funds IRR add our credit funds&apos; debt positions. To our funds at exit includes every class we hold.</p>
            </div>
            {sensView === 'grid' && grid ? (
              <AppGrid rows={gridRows} columns={gridColumns} getRowId={(r) => String(r.multiple)} autoHeight getRowHeight={TALL} />
            ) : (
              <AppGrid rows={x.sensitivity} columns={sensColumns} getRowId={(r) => `${r.multiple}:${r.ebitda}`} autoHeight getRowHeight={TALL} getRowClass={(p) => (x.multiple != null && p.data && Math.abs(p.data.multiple - x.multiple) < 1e-9 && Math.abs(p.data.ebitda - (x.ebitda ?? 0)) < 1e-6 ? 'pe-classrow' : undefined)} />
            )}
          </section>
        </>
      )}
    </>
  );
}

// ---------------------------------------------------------------- Waterfall: every event down the stack

type StackRow = { id: string; c: PeClass | null; label: string; sub: string; kind: 'class' | 'raised' | 'us' | 'others' };

type BookRow = NonNullable<PeInvestment['balanceSheet']>['byClass'][number];

/** Each class at book and through the waterfall now. Built from the cap table so it shows even without reported statements. */
function bookRowsOf(pe: PeInvestment): BookRow[] {
  if (pe.balanceSheet) return pe.balanceSheet.byClass;
  return pe.classes.map((c) => ({
    classId: c.id, name: c.name, kind: c.kind, kindLabel: c.kindLabel, debt: c.debt,
    book: c.debt ? c.principal : c.units != null && c.issuePrice != null ? c.units * c.issuePrice : null,
    valueNow: c.valueNow,
  }));
}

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
  const bookRows = useMemo<BookRow[]>(() => bookRowsOf(pe), [pe]);
  const bookColumns = useMemo<ColDef<BookRow>[]>(() => [
    { colId: 'class', headerName: 'Class', flex: 2, minWidth: 240, valueGetter: (p) => p.data?.name, cellRenderer: (p: { data?: BookRow }) => <span className="pe-name"><Link href={surfaceHref(p.data!.classId)}><b>{p.data!.name}</b></Link><small>{p.data!.kindLabel}</small></span> },
    {
      colId: 'book', headerName: 'At book', type: 'numericColumn', flex: 1, minWidth: 140, valueGetter: (p) => p.data?.book,
      cellRenderer: (p: { data?: BookRow }) => {
        const c = pe.classes.find((x) => x.id === p.data!.classId);
        const r = p.data!;
        if (!c) return fmtMoney(r.book);
        return r.debt
          ? <Kept bind={classTerm(c, 'principal', 'Balance')} value={r.book}>{fmtMoney(r.book)}</Kept>
          : <Fig name={`At book, ${r.name}`} how={() => ({ title: `At book, ${r.name}`, value: fmtMoney(r.book), formula: 'Units outstanding x the issue price: what the class was issued at.', rows: [{ label: 'Units outstanding', value: fmtShares(c.units), bind: classTerm(c, 'units', 'Units outstanding') ?? undefined }, { label: 'Issue price', value: fmtMoney(c.issuePrice), bind: classTerm(c, 'issuePrice', 'Issue price') ?? undefined }] })}>{fmtMoney(r.book)}</Fig>;
      },
    },
    { colId: 'value', headerName: 'Through the waterfall', type: 'numericColumn', flex: 1, minWidth: 160, valueGetter: (p) => p.data?.valueNow, cellRenderer: (p: { data?: BookRow }) => (pe.valueNow ? <Fig name={`Value, ${p.data!.name}`} how={() => stepHow(pe, pe.valueNow!, p.data!.classId)}>{fmtMoney(p.data!.valueNow)}</Fig> : fmtMoney(p.data!.valueNow)) },
    {
      colId: 'diff', headerName: 'Over book', type: 'numericColumn', flex: 1, minWidth: 130, valueGetter: (p) => (p.data?.book && p.data.valueNow != null ? p.data.valueNow / p.data.book : null),
      cellRenderer: (p: { data?: BookRow }) => {
        const r = p.data!;
        const x = r.book && r.valueNow != null ? r.valueNow / r.book : null;
        return <Fig name={`Over book, ${r.name}`} how={() => ({ title: `Over book, ${r.name}`, value: fmtX(x), formula: 'What the class is paid through the waterfall now over what it stands at on the books.', rows: [{ label: 'Through the waterfall', value: fmtMoney(r.valueNow) }, { label: 'At book', value: fmtMoney(r.book) }] })}>{fmtX(x)}</Fig>;
      },
    },
  ], [pe]);
  return (
    <>
      <section className="da-sec">
        <Head title="Classes at book and through the waterfall">Each class at what it stands at on the books (a debt class&apos;s balance, an equity class&apos;s units at the issue price) against what the waterfall pays it now.</Head>
        <AppGrid rows={bookRows} columns={bookColumns} getRowId={(r) => r.classId} autoHeight getRowHeight={TALL} />
      </section>
      {!events.length ? (
        <div className="pe-empty">No planned events after the As Of date: add capital plan lines (infusions, bridge takeouts, recaps, partial sales, the exit) linked to the company.</div>
      ) : (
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
      )}
    </>
  );
}

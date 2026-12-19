'use client';

import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react';
import Link from 'next/link';
import { pageRun } from '@/lib/deal-tabs/page-run';
import { domainHref } from '@/lib/domain-routes';
import { recordViewHref } from '@/lib/record-surfaces';
import { attrBind, type AttrBind } from '@/components/detail/InspectValue';
import { Bound, Derived, type Derivation } from '@/components/detail/DerivedValue';
import { useSurfaceDates } from '@/components/certification/CertificationScope';
import { usePublishTab } from '@/lib/view-context';
import { useLatestRequest } from '@/lib/use-latest-request';
import {
  baseName,
  debtBreaks,
  money,
  multiple,
  percent,
  periodLabel,
  trancheHistory,
  trancheKey,
  type StackBasis,
  type StackLevel,
  type StackTrancheInput,
  type StackTrancheView,
  type StackView,
} from '@/lib/capital-structure';
import { capStructureTab, capStructureView, findTranche, isProjected, loadCapitalStructure, type CapStackLens, CAP_STRUCTURE_TAB, CASH, DEBT, DEBT_SERIES, EQUITY_SERIES, QUARTER_EBITDA, SERIES, longDay, type DealTranche, type Loaded } from '@/lib/deal-tabs/capital-structure';
import { loadPeDeal, type PeInvestment } from '@/lib/deal-tabs/private-equity';
import type { PeClass, PeHolder } from '@surfaces/security/src/lib/pe';
import { fdHow, holderHow, onHolderCost, onHolderUnits, ownershipHow, stepHow } from '@surfaces/security/src/lib/pe-how';

type SurfaceHow = { title: string; value?: string; formula: string; rows?: Array<{ label: string; sub?: string; value: string; bind?: AttrBind; how?: () => SurfaceHow }>; more?: number };
const web = (how: () => SurfaceHow) => () => how() as unknown as Derivation;
function PeFig({ name, how, children }: { name: string; how: () => SurfaceHow; children: ReactNode }) {
  return <Derived name={name} how={web(how)}>{children}</Derived>;
}
const fmtUnits = (value: number | null | undefined, moneyLike = false) => {
  if (value == null || !Number.isFinite(value)) return '—';
  return moneyLike ? money(value) : Math.round(value).toLocaleString('en-US');
};

export { CAP_STRUCTURE_TAB };

export function DealCapitalStructure({
  dealId,
  dealName,
  borrowerId,
  borrowerName,
  tranches,
  holds,
  peDeal = false,
}: {
  dealId: string;
  dealName: string;
  borrowerId?: string | null;
  borrowerName?: string | null;
  tranches: DealTranche[];
  holds: Record<string, number>;
  /** The deal is a private equity deal: default to the equity lens and load its ownership/waterfall. */
  peDeal?: boolean;
}) {
  const { asOfDate, knowledgeDate } = useSurfaceDates();
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [peData, setPeData] = useState<PeInvestment | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [peError, setPeError] = useState<string | null>(null);
  const [basis, setBasis] = useState<StackBasis>('drawn');
  const [picked, setPicked] = useState<string | null>(null);
  const [lens, setLens] = useState<CapStackLens>(peDeal ? 'equity' : 'credit');
  const [collapsed, setCollapsed] = useState<Set<string>>(() => new Set());
  const latest = useLatestRequest();
  useEffect(() => { setLens(peDeal ? 'equity' : 'credit'); }, [peDeal]);

  const load = useCallback(async () => {
    const request = latest.begin();
    setLoading(true);
    setError(null);
    setPeError(null);
    if (!borrowerId) { setLoaded(null); setPeData(null); setLoading(false); return; }
    const peRequest = peDeal
      ? loadPeDeal(pageRun(request.signal), { dealId, asOfDate, knowledgeDate, inputs: null })
      : Promise.resolve(null);
    const [result, peResult] = await Promise.all([
      loadCapitalStructure(pageRun(request.signal), { borrowerId, asOfDate, knowledgeDate }, request.current),
      peRequest,
    ]);
    if (result == null || !request.current(result) || 'aborted' in result) return;
    if (peResult && 'aborted' in peResult && peResult.aborted) return;
    if (peResult && !request.current(peResult)) return;
    if ('error' in result) { setError(result.error); setLoading(false); return; }
    setLoaded(result.value);
    if (peResult) {
      if ('error' in peResult) setPeError(peResult.error);
      else if ('value' in peResult) setPeData(peResult.value);
    } else setPeData(null);
    setLoading(false);
  }, [asOfDate, borrowerId, dealId, knowledgeDate, latest, peDeal]);

  useEffect(() => { void load(); }, [load]);

  const shared = useMemo(() => capStructureView(loaded, { basis, picked, asOfDate, tranches }), [asOfDate, basis, loaded, picked, tranches]);
  const { series, view, history, dealBySecurity, ourKeys } = shared;
  const projected = (end: string) => isProjected(loaded, end);
  const colorOf = useMemo(() => {
    let debt = 0;
    let equity = 0;
    return new Map(history.map((row) => [row.key, row.isEquity ? EQUITY_SERIES[equity++ % EQUITY_SERIES.length] : DEBT_SERIES[debt++ % DEBT_SERIES.length]]));
  }, [history]);
  const leverageLabels = useMemo(() => {
    const labels: string[] = [];
    for (const item of series) for (const row of item.leverage) if (!labels.includes(row.label)) labels.push(row.label);
    const fixed = ['Total debt', 'Net of cash'];
    return [...labels.filter((label) => !fixed.includes(label)), ...fixed.filter((label) => labels.includes(label))];
  }, [series]);

  const peOk = peData?.ok ? peData : null;
  const hasEquity = view ? view.levels.some((level) => level.isEquity) : false;
  const holdsEquity = Boolean(peOk?.holders.some((h) => h.ours && !h.hypothetical && ['PREFERRED', 'COMMON', 'INCENTIVE'].includes(peOk.classes.find((c) => c.id === h.classId)?.kind ?? '')));
  const classOfSecurity = useMemo(() => new Map((peOk?.classes ?? []).map((c) => [c.id, c])), [peOk]);
  const holdersOf = (tranche: StackTrancheView): PeHolder[] => (peOk?.holders ?? []).filter((h) => h.classId === tranche.securityId);
  const holdersOfClass = (c: PeClass): PeHolder[] => (peOk?.holders ?? []).filter((h) => h.classId === c.id);
  const fdOf = (tranche: StackTrancheView): number | null => {
    if (view) {
      const all = view.levels.flatMap((level) => level.tranches);
      const fd = (item: StackTrancheView) => (item.kind === 'PREFERRED' || item.kind === 'PREFERRED_EQUITY') ? (item.units ?? 0) * (item.conversionRatio ?? 1) : item.isEquity ? (item.units ?? 0) : 0;
      const total = all.reduce((sum, item) => sum + fd(item), 0);
      if (total > 0) return (fd(tranche) / total) * 100;
    }
    const cls = tranche.securityId ? classOfSecurity.get(tranche.securityId) : undefined;
    return cls?.fdPct ?? null;
  };
  const valueAtMarkOf = (tranche: StackTrancheView): number | null => {
    const cls = tranche.securityId ? classOfSecurity.get(tranche.securityId) : undefined;
    if (cls?.valueNow != null) return cls.valueNow;
    return tranche.isEquity ? tranche.amount : null;
  };
  const costOf = (tranche: StackTrancheView): number | null => {
    const rows = holdersOf(tranche);
    const total = rows.reduce((sum, h) => sum + (h.cost ?? 0), 0);
    return total > 0 ? total : null;
  };
  const termsOf = (tranche: StackTrancheInput): string => {
    if (!tranche.isEquity) return tranche.coupon || '';
    const parts: string[] = [];
    if (tranche.kind === 'PREFERRED' || tranche.prefRatePct != null) {
      if (tranche.prefRatePct != null) parts.push(`${tranche.prefRatePct}% pref`);
      if (tranche.liqPrefMultiple != null) parts.push(`${tranche.liqPrefMultiple.toFixed(1)}x liq pref`);
      if (tranche.conversionRatio != null) parts.push(`${tranche.conversionRatio.toFixed(2)} conv`);
    } else if (tranche.kind === 'INCENTIVE' || tranche.strikePrice != null) {
      if (tranche.strikePrice != null) parts.push(`strike ${tranche.strikePrice.toFixed(2)}`);
      if (tranche.vestedPct != null) parts.push(`${tranche.vestedPct.toFixed(0)}% vested`);
    } else if (tranche.issuePrice != null) parts.push(`${tranche.issuePrice.toFixed(2)} a unit`);
    return parts.join(', ');
  };
  const toggleHolders = (id: string) => setCollapsed((current) => {
    const next = new Set(current);
    if (next.has(id)) next.delete(id); else next.add(id);
    return next;
  });

  usePublishTab('capStructure', useMemo(
    () => capStructureTab({ borrowerId, borrowerName, loading, loaded, basis, holds, view: shared, pe: peData, lens }),
    [borrowerId, borrowerName, loading, loaded, basis, holds, shared, peData, lens],
  ));

  if (!borrowerId) return <div className="xp-empty">This deal names no borrower, so it has no capital structure.</div>;
  if (loading && !loaded) return <div className="xp-empty">Loading capital structure…</div>;
  if (error) return <div className="xp-error">{error}</div>;
  if (!view || !loaded) {
    return <div className="xp-empty">No capital structure is recorded for {borrowerName || 'the borrower'} at any statement period. Add a Capital Structure record linked to a statement period to see the stack.</div>;
  }

  const structureBind = (code: string, name: string): AttrBind | null => attrBind(view.structureId, 'CAPITAL_STRUCTURE', code, name, view.structureName);
  const statementBind = (item: StackView, code: string, name: string): AttrBind | null => attrBind(item.statementId, 'STATEMENT_PERIOD', code, name, `${borrowerName || 'Borrower'} ${periodLabel(item.end)}`);
  const trancheBind = (tranche: StackTrancheInput, code: string, name: string): AttrBind | null => attrBind(tranche.id, 'CAPITAL_STACK_TRANCHE', code, name, tranche.name);
  const basisWord = basis === 'drawn' ? 'outstanding' : 'committed, every commitment fully drawn';
  const counted = (tranche: StackTrancheView) => ({
    label: baseName(tranche.name),
    sub: tranche.lien || undefined,
    value: money(tranche.amount),
    bind: basis === 'drawn' || tranche.isEquity ? trancheBind(tranche, 'CAPSTACK_OUTSTANDING', 'Outstanding') : trancheBind(tranche, 'CAPSTACK_COMMITMENT', 'Commitment'),
  });
  const ebitdaRows = (item: StackView): Derivation['rows'] => {
    const at = loaded.quarters.findIndex((quarter) => quarter.statementId === item.statementId);
    return loaded.quarters.slice(Math.max(0, at - 3), at + 1).map((quarter) => ({
      label: periodLabel(quarter.end),
      value: money(quarter.ebitda),
      bind: attrBind(quarter.statementId, 'STATEMENT_PERIOD', QUARTER_EBITDA, 'EBITDA', `${borrowerName || 'Borrower'} ${periodLabel(quarter.end)}`),
    }));
  };
  const senior = (item: StackView, level: StackLevel) => item.levels.filter((other) => other.level < level.level);
  const pointHow = (item: StackView, level: StackLevel, what: 'attach' | 'detach' | 'attachTurns' | 'detachTurns' | 'attachShare' | 'detachShare' | 'cushion', shown: string): Derivation => {
    const ahead = senior(item, level);
    const through = what.startsWith('detach') || what === 'cushion' ? [...ahead, level] : ahead;
    const sum = through.reduce((total, other) => total + other.amount, 0);
    const base = what.endsWith('Turns') ? `, over LTM EBITDA of ${money(item.ltmEbitda)}` : what.endsWith('Share') ? `, over the ${item.valueBaseLabel} of ${money(item.valueBase)}` : '';
    const formula = what === 'cushion'
      ? `The ${item.valueBaseLabel} of ${money(item.valueBase)} less ${money(sum)}, the ${basisWord} amounts of level ${level.priority ?? level.level} and every level senior to it. It is what must be lost before level ${level.priority ?? level.level} loses anything.`
      : through.length === 0
        ? `Level ${level.priority ?? level.level} is the most senior: nothing ranks ahead of it, so it attaches at zero.`
        : `${what.startsWith('attach') ? 'Attaches' : 'Detaches'} at ${money(sum)}: the ${basisWord} amounts of ${through.map((other) => `level ${other.priority ?? other.level}`).join(', ')}${base}.`;
    return {
      title: `Level ${level.priority ?? level.level} ${what.replace(/(Turns|Share)$/, '').replace('attach', 'attachment').replace('detach', 'detachment')}${what.endsWith('Turns') ? ' (turns)' : what.endsWith('Share') ? ` (share of ${item.valueBaseLabel})` : ''}`,
      value: shown,
      formula,
      rows: [
        ...through.flatMap((other) => other.tranches.map(counted)),
        ...(what.endsWith('Turns') ? (ebitdaRows(item) || []) : []),
        ...(what.endsWith('Share') || what === 'cushion' ? (item.enterpriseValue != null ? [{ label: 'Enterprise value', value: money(item.enterpriseValue), bind: attrBind(item.structureId, 'CAPITAL_STRUCTURE', 'CAPSTRUCT_ENTERPRISE_VALUE', 'Enterprise Value', item.structureName) }] : []) : []),
      ],
    };
  };
  const levelTotalHow = (item: StackView, level: StackLevel): Derivation => ({
    title: `Level ${level.priority ?? level.level} (${level.label})`,
    value: money(level.amount),
    formula: `The ${basisWord} amounts of the ${level.tranches.length} tranche${level.tranches.length === 1 ? '' : 's'} at level ${level.priority ?? level.level}, added up.`,
    rows: level.tranches.map(counted),
  });
  const leverageHow = (item: StackView, label: string, debt: number, turnsValue: number | null): Derivation => {
    const row = item.leverage.find((entry) => entry.label === label);
    const net = label === 'Net of cash';
    const levels = net || label === 'Total debt' ? item.levels.filter((level) => !level.isEquity) : item.levels.filter((level) => !level.isEquity && row?.level != null && level.level <= row.level);
    return {
      title: `${label} leverage, ${periodLabel(item.end)}`,
      value: multiple(turnsValue),
      formula: `${money(debt)} of debt${net ? `, which is total debt less cash of ${money(item.cash)}` : label === 'Total debt' ? ', every debt level' : ` ${label.charAt(0).toLowerCase()}${label.slice(1)}`}, over LTM EBITDA of ${money(item.ltmEbitda)}. Equity is not counted.`,
      rows: [
        ...levels.flatMap((level) => level.tranches.map(counted)),
        ...(net ? [{ label: 'Cash', value: money(item.cash), bind: statementBind(item, CASH, 'Cash') }] : []),
        ...(ebitdaRows(item) || []),
      ],
    };
  };
  const totalHow = (item: StackView, equity: boolean): Derivation => ({
    title: equity ? 'Total equity' : 'Total debt',
    value: money(equity ? item.totalEquity : item.totalDebt),
    formula: `The ${basisWord} amounts of every ${equity ? 'equity' : 'debt'} tranche, added up.`,
    rows: item.levels.filter((level) => level.isEquity === equity).flatMap((level) => level.tranches.map(counted)),
  });
  const ltmHow = (item: StackView): Derivation => ({
    title: `LTM EBITDA, ${periodLabel(item.end)}`,
    value: money(item.ltmEbitda),
    formula: item.ltmEbitda == null ? 'Fewer than four quarters are reported through this period, so there is no LTM EBITDA and no leverage.' : 'EBITDA of the four quarters through this period, added up, as the Financials tab works it out.',
    rows: ebitdaRows(item),
  });

  const firstProjected = series.findIndex((item) => projected(item.end));
  const cellClass = (item: StackView, index: number) => `num${projected(item.end) ? '' : ' actual'}${index === firstProjected && index > 0 ? ' cut' : ''}`;
  const trancheCell = (row: (typeof history)[number], item: StackView) => {
    const found = findTranche(item, row.key);
    if (!found) return <span className="cb-nil">—</span>;
    if (basis === 'drawn' || found.isEquity) {
      return <Bound bind={trancheBind(found, 'CAPSTACK_OUTSTANDING', 'Outstanding')} value={String(found.outstanding ?? '')}>{money(found.amount)}</Bound>;
    }
    return (
      <Derived name={`${row.name} fully drawn`} how={() => ({
        title: `${row.name}, fully drawn`,
        value: money(found.amount),
        formula: 'The larger of the commitment and what is outstanding.',
        rows: [
          { label: 'Commitment', value: money(found.commitment), bind: trancheBind(found, 'CAPSTACK_COMMITMENT', 'Commitment') },
          { label: 'Outstanding', value: money(found.outstanding), bind: trancheBind(found, 'CAPSTACK_OUTSTANDING', 'Outstanding') },
        ],
      })}>{money(found.amount)}</Derived>
    );
  };
  const leverageCell = (item: StackView, index: number, label: string) => {
    const row = item.leverage.find((entry) => entry.label === label);
    return (
      <td key={item.end} className={cellClass(item, index)}>{row
        ? <Derived name={`${label} leverage`} how={() => leverageHow(item, label, row.debt, row.turns)}>{multiple(row.turns)}</Derived>
        : <span className="cb-nil">—</span>}</td>
    );
  };
  const lastDebt = [...view.levels].reverse().find((level) => !level.isEquity) || null;
  const breaks = debtBreaks(view);

  return (
    <>
      <div className="da cb cs">
        <section className="da-sec">
          <div className="da-sechead">
            <div>
              <h2>{borrowerName || 'Borrower'} capital structure</h2>
              <p>
                Struck at the end of each statement period. {projected(view.end) ? 'This period is after the As Of date, so it is projected.' : 'Reported period.'}
                {' '}<Link href={recordViewHref('CAPITAL_STRUCTURE', view.structureId)}>Open the record</Link>
              </p>
            </div>
            <div className="cs-controls">
              <label className="cs-pick">
                <span>Period</span>
                <select value={view.end} onChange={(event) => setPicked(event.target.value)} aria-label="Statement period">
                  {series.map((item) => (
                    <option key={item.end} value={item.end}>{periodLabel(item.end)}, {longDay(item.end)}{projected(item.end) ? ' (projected)' : ''}</option>
                  ))}
                </select>
              </label>
              <div className="da-seg2 cs-basis" role="group" aria-label="Amounts counted">
                <button type="button" aria-pressed={basis === 'drawn'} onClick={() => setBasis('drawn')}>Drawn</button>
                <button type="button" aria-pressed={basis === 'committed'} onClick={() => setBasis('committed')}>Fully drawn</button>
              </div>
              <div className="da-seg2 cs-basis cs-lens" role="group" aria-label="Cap stack lens">
                <button type="button" aria-pressed={lens === 'credit'} onClick={() => setLens('credit')}>Credit lens</button>
                <button type="button" aria-pressed={lens === 'equity'} onClick={() => setLens('equity')}>Equity lens</button>
              </div>
            </div>
          </div>
          {peError && <p className="cs-note dn">Ownership and waterfall could not be read: {peError}</p>}
          {peOk?.proForma && <p className="cs-note">Pro forma: our proposed positions are shown as if the deal closed on {peOk.proForma.closeDate}; the statement-period tie-out compares them with the company&apos;s pre-close statements.</p>}
          <div className="cb-tiles">
            <div className="cb-tile big">
              <span>Enterprise value</span>
              <strong>{view.enterpriseValue != null
                ? <Bound bind={structureBind('CAPSTRUCT_ENTERPRISE_VALUE', 'Enterprise Value')} value={String(view.enterpriseValue)}>{money(view.enterpriseValue)}</Bound>
                : <span className="cb-nil">None recorded</span>}</strong>
              {view.valuationBasis && <small className="cs-tilenote"><Bound bind={structureBind('CAPSTRUCT_VALUATION_BASIS', 'Valuation Basis')} value={view.valuationBasis}>{view.valuationBasis}</Bound></small>}
            </div>
            <div className="cb-tile">
              <span>LTM EBITDA</span>
              <strong><Derived name="LTM EBITDA" how={() => ltmHow(view)}>{money(view.ltmEbitda)}</Derived></strong>
            </div>
            <div className="cb-tile">
              <span>Total debt</span>
              <strong><Derived name="Total debt" how={() => totalHow(view, false)}>{money(view.totalDebt)}</Derived></strong>
            </div>
            <div className="cb-tile">
              <span>Total leverage</span>
              <strong><Derived name="Total leverage" how={() => leverageHow(view, 'Total debt', view.totalDebt, view.totalLeverage)}>{multiple(view.totalLeverage)}</Derived></strong>
            </div>
            <div className="cb-tile">
              <span>Net leverage</span>
              <strong><Derived name="Net leverage" how={() => leverageHow(view, 'Net of cash', view.netDebt ?? 0, view.netLeverage)}>{multiple(view.netLeverage)}</Derived></strong>
            </div>
            <div className="cb-tile">
              <span>EV / LTM EBITDA</span>
              <strong><Derived name="EV multiple" how={() => ({
                title: 'Enterprise value over LTM EBITDA',
                value: multiple(view.evMultiple),
                formula: `Enterprise value of ${money(view.enterpriseValue)} over LTM EBITDA of ${money(view.ltmEbitda)}.`,
                rows: [{ label: 'Enterprise value', value: money(view.enterpriseValue), bind: structureBind('CAPSTRUCT_ENTERPRISE_VALUE', 'Enterprise Value') }, ...(ebitdaRows(view) || [])],
              })}>{multiple(view.evMultiple)}</Derived></strong>
            </div>
            <div className="cb-tile">
              <span>Equity cushion below debt</span>
              <strong>{lastDebt
                ? <Derived name="Equity cushion" how={() => pointHow(view, lastDebt, 'cushion', money(lastDebt.cushion))}>{money(lastDebt.cushion)} <small className="cs-tilenote">{percent(lastDebt.cushionShare)}</small></Derived>
                : '—'}</strong>
            </div>
            <div className="cb-tile">
              <span>Undrawn commitments</span>
              <strong><Derived name="Undrawn" how={() => ({
                title: 'Undrawn commitments',
                value: money(view.undrawn),
                formula: 'Commitment less outstanding on every debt tranche. Fully drawn counts them in the stack.',
                rows: view.levels.flatMap((level) => level.tranches).filter((tranche) => tranche.undrawn > 0).map((tranche) => ({ label: baseName(tranche.name), value: money(tranche.undrawn), bind: trancheBind(tranche, 'CAPSTACK_COMMITMENT', 'Commitment') })),
              })}>{money(view.undrawn)}</Derived></strong>
            </div>
            {peOk && (
              <div className="cb-tile">
                <span>Our fully diluted</span>
                <strong><Derived name="Our fully diluted ownership" how={() => ownershipHow(peOk) as unknown as Derivation}>{percent(peOk.ownership.ourFdPct == null ? null : peOk.ownership.ourFdPct / 100)}</Derived></strong>
              </div>
            )}
            <div className="cb-tile">
              <span>Debt against the statement</span>
              <strong className={breaks ? 'dn' : ''}>{view.statementDebt == null ? '—' : (
                <Derived name="Debt tie-out" how={() => ({
                  title: 'Stack debt against the statement period',
                  value: money(view.debtDifference),
                  formula: `Drawn debt in the stack less the statement period's debt of ${money(view.statementDebt)}. ${breaks ? 'It is off by more than half a percent: check the stack or the statement.' : 'It ties within half a percent.'}`,
                  rows: [
                    { label: 'Statement debt', value: money(view.statementDebt), bind: statementBind(view, DEBT, 'Debt') },
                    ...view.levels.filter((level) => !level.isEquity).flatMap((level) => level.tranches).map((tranche) => ({ label: baseName(tranche.name), value: money(tranche.outstanding), bind: trancheBind(tranche, 'CAPSTACK_OUTSTANDING', 'Outstanding') })),
                  ],
                })}>{breaks ? `Off ${money(view.debtDifference)}` : 'Ties'}</Derived>
              )}</strong>
            </div>
          </div>

          <div className="cs-bar" role="img" aria-label={`The stack as a share of the ${view.valueBaseLabel}`}>
            {view.levels.flatMap((level) => level.tranches).map((tranche) => {
              const width = view.valueBase ? (tranche.amount / view.valueBase) * 100 : 0;
              if (width <= 0) return null;
              return (
                <i key={tranche.id} style={{ width: `${Math.min(100, width)}%`, background: colorOf.get(trancheKey(tranche)) }} title={`${baseName(tranche.name)}: ${money(tranche.amount)}, ${percent(width / 100)} of ${view.valueBaseLabel}`} />
              );
            })}
          </div>
          <div className="cs-legend">
            {view.levels.flatMap((level) => level.tranches).filter((tranche) => tranche.amount > 0).map((tranche) => (
              <span key={tranche.id}><i style={{ background: colorOf.get(trancheKey(tranche)) }} />{baseName(tranche.name)}</span>
            ))}
            <span className="cs-axisnote">Bar width is the {view.valueBaseLabel}, {money(view.valueBase)}.</span>
          </div>
        </section>

        <section className="da-sec">
          <div className="da-sechead">
            <h2>Cap stack, {periodLabel(view.end)}</h2>
            <p>{lens === 'equity' ? 'Ownership lens: units or balance, fully diluted share, attach/detach, cost and value at the mark, with expandable holder rows.' : 'Credit / risk lens: commitment, outstanding, attach/detach (turns and share), cushion below, leverage through and terms.'} Most senior first. Tranches at one level are pari passu. Points are {basis === 'drawn' ? 'on what is outstanding' : 'with every commitment fully drawn'}.</p>
          </div>
          <div className="cb-frame">
            <table className="cb-tape cs-stack">
              <thead>
                {lens === 'equity' ? (
                  <tr>
                    <th>Level</th>
                    <th>Class and holder</th>
                    <th className="num">Units or balance</th>
                    <th className="num">Fully diluted</th>
                    <th className="num">Attaches</th>
                    <th className="num">Detaches</th>
                    <th className="num">Cushion below</th>
                    <th className="num">Leverage through</th>
                    <th className="num">Cost</th>
                    <th className="num">Value at the mark</th>
                  </tr>
                ) : (
                  <tr>
                    <th>Level</th>
                    <th>Tranche</th>
                    <th className="num">Commitment</th>
                    <th className="num">Outstanding</th>
                    <th className="num">Attaches</th>
                    <th className="num">Detaches</th>
                    <th className="num">Attach, share</th>
                    <th className="num">Detach, share</th>
                    <th className="num">Cushion below</th>
                    <th className="num">Leverage through</th>
                  </tr>
                )}
              </thead>
              <tbody>
                {view.levels.map((level) => (
                  <LevelRows
                    key={level.level}
                    level={level}
                    view={view}
                    lens={lens}
                    color={(tranche) => colorOf.get(trancheKey(tranche)) || SERIES[0]}
                    deal={(tranche) => (tranche.securityId ? dealBySecurity.get(tranche.securityId) || null : null)}
                    holds={holds}
                    dealName={dealName}
                    trancheBind={trancheBind}
                    pointHow={pointHow}
                    levelTotalHow={levelTotalHow}
                    peOk={peOk}
                    classOfSecurity={classOfSecurity}
                    holdersOf={holdersOf}
                    fdOf={fdOf}
                    valueAtMarkOf={valueAtMarkOf}
                    costOf={costOf}
                    termsOf={termsOf}
                    collapsed={collapsed}
                    toggleHolders={toggleHolders}
                  />
                ))}
              </tbody>
              <tfoot>
                <tr>
                  <td colSpan={2}>Total debt</td>
                  <td colSpan={2} className="num"><Derived name="Total debt" how={() => totalHow(view, false)}>{money(view.totalDebt)}</Derived></td>
                  <td colSpan={lens === 'equity' ? 6 : 6} />
                </tr>
                <tr>
                  <td colSpan={2}>Total equity</td>
                  <td colSpan={2} className="num"><Derived name="Total equity" how={() => totalHow(view, true)}>{money(view.totalEquity)}</Derived></td>
                  <td colSpan={lens === 'equity' ? 6 : 6} />
                </tr>
              </tfoot>
            </table>
          </div>
          {peOk && (
            <div className="cs-adaptive">
              <details open={holdsEquity}>
                <summary>Ownership by holder</summary>
                <div className="cb-frame">
                  <table className="cb-tape cs-own">
                    <thead>
                      <tr>
                        <th>Holder</th>
                        <th>Kind</th>
                        <th>Class</th>
                        <th className="num">Units or balance</th>
                        <th className="num">Share of class</th>
                        <th className="num">Fully diluted</th>
                        <th className="num">Cost</th>
                        <th className="num">Value at the mark</th>
                      </tr>
                    </thead>
                    <tbody>
                      {peOk.holders.filter((h) => !h.hypothetical).sort((a, b) => Number(b.ours) - Number(a.ours) || b.units - a.units).map((h) => {
                        const cls = peOk.classes.find((c) => c.id === h.classId);
                        const debt = Boolean(cls?.debt);
                        const unitsBind = onHolderUnits(h, debt);
                        const costBind = onHolderCost(h);
                        return (
                          <tr key={h.id}>
                            <td>{h.ours && h.fundId ? <Link href={`/funds/${h.fundId}/overview`}>{h.fundName ?? h.name}</Link> : h.ours ? <b>{h.fundName ?? h.name}</b> : h.name}</td>
                            <td>{h.kindLabel}</td>
                            <td>{h.className}</td>
                            <td className="num"><Bound bind={unitsBind as unknown as AttrBind} value={h.units == null ? '' : String(h.units)}>{fmtUnits(h.units, debt)}</Bound></td>
                            <td className="num"><PeFig name={`Share of class, ${h.name}`} how={() => holderHow(peOk, h)}>{percent(h.pctOfClass == null ? null : h.pctOfClass / 100)}</PeFig></td>
                            <td className="num"><PeFig name={`Fully diluted, ${h.name}`} how={() => holderHow(peOk, h)}>{h.fdPct == null ? '—' : `${h.fdPct.toFixed(1)}%`}</PeFig></td>
                            <td className="num">{h.cost == null ? <span className="cb-nil">—</span> : <Bound bind={costBind as unknown as AttrBind} value={String(h.cost)}>{money(h.cost)}</Bound>}</td>
                            <td className="num"><PeFig name={`Value at the mark, ${h.name}`} how={() => holderHow(peOk, h)}>{money(h.valueNow)}</PeFig></td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              </details>
              {peOk.valueNow && (
                <details open={holdsEquity}>
                  <summary>Waterfall at the mark</summary>
                  <div className="cb-frame">
                    <table className="cb-tape cs-own">
                      <thead>
                        <tr>
                          <th>Paid in order</th>
                          <th className="num">Claim</th>
                          <th className="num">Paid</th>
                          <th className="num">Shortfall</th>
                          <th className="num">Per unit</th>
                          <th className="num">To our funds</th>
                        </tr>
                      </thead>
                      <tbody>
                        {peOk.valueNow.steps.map((s) => (
                          <tr key={s.classId}>
                            <td><b>{s.name}</b><small className="cb-subline">{s.kindLabel}{s.converted ? ' · converts' : ''}</small></td>
                            <td className="num"><PeFig name={`Claim, ${s.name}`} how={() => stepHow(peOk, peOk.valueNow!, s.classId)}>{money(s.claim)}</PeFig></td>
                            <td className="num"><PeFig name={`Paid, ${s.name}`} how={() => stepHow(peOk, peOk.valueNow!, s.classId)}>{money(s.paid)}</PeFig></td>
                            <td className="num"><PeFig name={`Shortfall, ${s.name}`} how={() => stepHow(peOk, peOk.valueNow!, s.classId)}>{money(s.shortfall)}</PeFig></td>
                            <td className="num"><PeFig name={`Per unit, ${s.name}`} how={() => stepHow(peOk, peOk.valueNow!, s.classId)}>{s.perUnit == null ? '—' : s.perUnit.toFixed(2)}</PeFig></td>
                            <td className="num"><PeFig name={`To our funds, ${s.name}`} how={() => stepHow(peOk, peOk.valueNow!, s.classId)}>{money(s.toUs)}</PeFig></td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </details>
              )}
            </div>
          )}
        </section>

        <section className="da-sec">
          <div className="da-sechead">
            <h2>Leverage by level</h2>
            <p>Debt down to and including each level, over LTM EBITDA. Equity is not leverage.</p>
          </div>
          <table className="cb-fall cs-lev">
            <tbody>
              {view.leverage.map((row) => (
                <tr key={row.label} className={row.label === 'Total debt' ? 'sum' : row.label === 'Net of cash' ? 'memo' : ''}>
                  <td>{row.label}</td>
                  <td className="num"><Derived name={`${row.label} debt`} how={() => leverageHow(view, row.label, row.debt, row.turns)}>{money(row.debt)}</Derived></td>
                  <td className="num"><Derived name={`${row.label} leverage`} how={() => leverageHow(view, row.label, row.debt, row.turns)}>{multiple(row.turns)}</Derived></td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>

        <section className="da-sec">
          <div className="da-sechead">
            <h2>Over time</h2>
            <p>Each statement period&apos;s stack, {basis === 'drawn' ? 'outstanding' : 'fully drawn'}. Select a period to open its stack. Projected periods are shaded.</p>
          </div>
          <StackChart series={series} history={history} colorOf={colorOf} selected={view.end} projected={projected} onPick={setPicked} />
          <div className="da-gridwrap cs-statement">
            <table className="da-grid da-roll">
              <thead>
                <tr>
                  <th>$ millions</th>
                  {series.map((item, index) => (
                    <th key={item.end} className={`${cellClass(item, index)} ${item.end === view.end ? 'cs-on' : ''}`}>
                      <button type="button" className="cb-toggle" onClick={() => setPicked(item.end)}>{periodLabel(item.end)}</button>
                      <span>{projected(item.end) ? 'Projected' : 'Actual'}</span>
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                <tr className="band"><td colSpan={series.length + 1}>Capitalization</td></tr>
                {history.filter((row) => !row.isEquity).map((row) => (
                  <tr key={row.key} className="indent">
                    <td><i className="cs-key" style={{ background: colorOf.get(row.key) }} />{row.name}</td>
                    {series.map((item, index) => <td key={item.end} className={cellClass(item, index)}>{trancheCell(row, item)}</td>)}
                  </tr>
                ))}
                <tr className="total">
                  <td>Total debt</td>
                  {series.map((item, index) => <td key={item.end} className={cellClass(item, index)}><Derived name="Total debt" how={() => totalHow(item, false)}>{money(item.totalDebt)}</Derived></td>)}
                </tr>
                {history.filter((row) => row.isEquity).map((row) => (
                  <tr key={row.key} className="indent">
                    <td><i className="cs-key" style={{ background: colorOf.get(row.key) }} />{row.name}</td>
                    {series.map((item, index) => <td key={item.end} className={cellClass(item, index)}>{trancheCell(row, item)}</td>)}
                  </tr>
                ))}
                <tr className="sub">
                  <td>Total equity</td>
                  {series.map((item, index) => <td key={item.end} className={cellClass(item, index)}><Derived name="Total equity" how={() => totalHow(item, true)}>{money(item.totalEquity)}</Derived></td>)}
                </tr>
                <tr className="net">
                  <td>Total capitalization</td>
                  {series.map((item, index) => (
                    <td key={item.end} className={cellClass(item, index)}>
                      <Derived name="Total capitalization" how={() => ({
                        title: `Total capitalization, ${periodLabel(item.end)}`,
                        value: money(item.totalDebt + item.totalEquity),
                        formula: `Total debt plus total equity, ${basisWord}.`,
                        rows: [{ label: 'Total debt', value: money(item.totalDebt) }, { label: 'Total equity', value: money(item.totalEquity) }],
                      })}>{money(item.totalDebt + item.totalEquity)}</Derived>
                    </td>
                  ))}
                </tr>
                <tr className="indent">
                  <td>Less cash</td>
                  {series.map((item, index) => (
                    <td key={item.end} className={cellClass(item, index)}>{item.cash == null
                      ? <span className="cb-nil">—</span>
                      : <Bound bind={statementBind(item, CASH, 'Cash')} value={String(item.cash)}>{money(-item.cash)}</Bound>}</td>
                  ))}
                </tr>
                <tr className="sub">
                  <td>Net debt</td>
                  {series.map((item, index) => (
                    <td key={item.end} className={cellClass(item, index)}>{item.netDebt == null
                      ? <span className="cb-nil">—</span>
                      : <Derived name="Net debt" how={() => ({
                        title: `Net debt, ${periodLabel(item.end)}`,
                        value: money(item.netDebt),
                        formula: 'Total debt less the period\'s cash.',
                        rows: [{ label: 'Total debt', value: money(item.totalDebt) }, { label: 'Cash', value: money(item.cash), bind: statementBind(item, CASH, 'Cash') }],
                      })}>{money(item.netDebt)}</Derived>}</td>
                  ))}
                </tr>

                <tr className="band"><td colSpan={series.length + 1}>Valuation and credit metrics</td></tr>
                <tr>
                  <td>LTM EBITDA</td>
                  {series.map((item, index) => <td key={item.end} className={cellClass(item, index)}><Derived name="LTM EBITDA" how={() => ltmHow(item)}>{money(item.ltmEbitda)}</Derived></td>)}
                </tr>
                <tr>
                  <td>Enterprise value</td>
                  {series.map((item, index) => (
                    <td key={item.end} className={cellClass(item, index)}>{item.enterpriseValue != null
                      ? <Bound bind={attrBind(item.structureId, 'CAPITAL_STRUCTURE', 'CAPSTRUCT_ENTERPRISE_VALUE', 'Enterprise Value', item.structureName)} value={String(item.enterpriseValue)}>{money(item.enterpriseValue)}</Bound>
                      : <span className="cb-nil">—</span>}</td>
                  ))}
                </tr>
                <tr className="ratio">
                  <td>EV / LTM EBITDA</td>
                  {series.map((item, index) => (
                    <td key={item.end} className={cellClass(item, index)}><Derived name="EV multiple" how={() => ({
                      title: `EV / LTM EBITDA, ${periodLabel(item.end)}`,
                      value: multiple(item.evMultiple),
                      formula: `Enterprise value of ${money(item.enterpriseValue)} over LTM EBITDA of ${money(item.ltmEbitda)}.`,
                      rows: ebitdaRows(item),
                    })}>{multiple(item.evMultiple)}</Derived></td>
                  ))}
                </tr>
                {leverageLabels.filter((label) => label !== 'Total debt' && label !== 'Net of cash').map((label) => (
                  <tr key={label} className="ratio indent">
                    <td>{`Leverage ${label.charAt(0).toLowerCase()}${label.slice(1)}`}</td>
                    {series.map((item, index) => leverageCell(item, index, label))}
                  </tr>
                ))}
                <tr className="total">
                  <td>Total leverage</td>
                  {series.map((item, index) => leverageCell(item, index, 'Total debt'))}
                </tr>
                <tr className="ratio">
                  <td>Net leverage</td>
                  {series.map((item, index) => leverageCell(item, index, 'Net of cash'))}
                </tr>
                <tr className="ratio">
                  <td>Equity cushion, share of {view.valueBaseLabel}</td>
                  {series.map((item, index) => {
                    const last = [...item.levels].reverse().find((level) => !level.isEquity);
                    return (
                      <td key={item.end} className={cellClass(item, index)}>{last && last.cushionShare != null
                        ? <Derived name="Equity cushion" how={() => pointHow(item, last, 'cushion', `${money(last.cushion)} (${percent(last.cushionShare)})`)}>{percent(last.cushionShare)}</Derived>
                        : <span className="cb-nil">—</span>}</td>
                    );
                  })}
                </tr>

                {ourKeys.length > 0 && <tr className="band"><td colSpan={series.length + 1}>Where {dealName}&apos;s tranches attach and detach, in turns</td></tr>}
                {ourKeys.map((row) => (
                  <tr key={row.key} className="indent">
                    <td><i className="cs-key" style={{ background: colorOf.get(row.key) }} />{row.name}</td>
                    {series.map((item, index) => {
                      const found = findTranche(item, row.key);
                      const level = found ? item.levels.find((entry) => entry.level === found.level) : null;
                      if (!found || !level) return <td key={item.end} className={cellClass(item, index)}><span className="cb-nil">Not yet</span></td>;
                      return (
                        <td key={item.end} className={cellClass(item, index)}>
                          <Derived name={`${row.name} attachment`} how={() => pointHow(item, level, 'attachTurns', multiple(found.attachTurns))}>{multiple(found.attachTurns)}</Derived>
                          {' to '}
                          <Derived name={`${row.name} detachment`} how={() => pointHow(item, level, 'detachTurns', multiple(found.detachTurns))}>{multiple(found.detachTurns)}</Derived>
                        </td>
                      );
                    })}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      </div>
    </>
  );
}

function LevelRows({
  level, view, lens, color, deal, holds, dealName, trancheBind, pointHow, levelTotalHow,
  peOk, classOfSecurity, holdersOf, fdOf, valueAtMarkOf, costOf, termsOf, collapsed, toggleHolders,
}: {
  level: StackLevel;
  view: StackView;
  lens: CapStackLens;
  color: (tranche: StackTrancheView) => string;
  deal: (tranche: StackTrancheView) => DealTranche | null;
  holds: Record<string, number>;
  dealName: string;
  trancheBind: (tranche: StackTrancheInput, code: string, name: string) => AttrBind | null;
  pointHow: (item: StackView, level: StackLevel, what: 'attach' | 'detach' | 'attachTurns' | 'detachTurns' | 'attachShare' | 'detachShare' | 'cushion', shown: string) => Derivation;
  levelTotalHow: (item: StackView, level: StackLevel) => Derivation;
  peOk: PeInvestment | null;
  classOfSecurity: Map<string, PeClass>;
  holdersOf: (tranche: StackTrancheView) => PeHolder[];
  fdOf: (tranche: StackTrancheView) => number | null;
  valueAtMarkOf: (tranche: StackTrancheView) => number | null;
  costOf: (tranche: StackTrancheView) => number | null;
  termsOf: (tranche: StackTrancheInput) => string;
  collapsed: Set<string>;
  toggleHolders: (id: string) => void;
}) {
  const leverageCell = (
    <td className="num">{level.isEquity || level.leverageThrough == null
      ? <span className="cb-nil">—</span>
      : <Derived name={`Leverage through ${level.label}`} how={() => ({
        title: `Leverage through ${level.label}`,
        value: multiple(level.leverageThrough),
        formula: 'Debt down to and including this level over LTM EBITDA. Equity is never leverage.',
        rows: [
          ...view.levels.filter((item) => !item.isEquity && item.level <= level.level).flatMap((item) => item.tranches).map((item) => ({ label: baseName(item.name), value: money(item.outstanding), bind: trancheBind(item, 'CAPSTACK_OUTSTANDING', 'Outstanding') })),
          ...(view.ltmEbitda != null ? [{ label: 'LTM EBITDA', value: money(view.ltmEbitda) }] : []),
        ],
      })}>{multiple(level.leverageThrough)}</Derived>}</td>
  );
  const creditPoints = (
    <>
      <td className="num">
        <Derived name="Attachment" how={() => pointHow(view, level, 'attachTurns', multiple(level.attachTurns))}>{multiple(level.attachTurns)}</Derived>
        <small><Derived name="Attachment, dollars" how={() => pointHow(view, level, 'attach', money(level.attach))}>{money(level.attach)}</Derived></small>
      </td>
      <td className="num">
        <Derived name="Detachment" how={() => pointHow(view, level, 'detachTurns', multiple(level.detachTurns))}>{multiple(level.detachTurns)}</Derived>
        <small><Derived name="Detachment, dollars" how={() => pointHow(view, level, 'detach', money(level.detach))}>{money(level.detach)}</Derived></small>
      </td>
      <td className="num"><Derived name="Attachment share" how={() => pointHow(view, level, 'attachShare', percent(level.attachShare))}>{percent(level.attachShare)}</Derived></td>
      <td className="num"><Derived name="Detachment share" how={() => pointHow(view, level, 'detachShare', percent(level.detachShare))}>{percent(level.detachShare)}</Derived></td>
      <td className="num"><Derived name="Cushion below" how={() => pointHow(view, level, 'cushion', money(level.cushion))}>{money(level.cushion)}</Derived></td>
    </>
  );
  const equityPoints = (
    <>
      <td className="num">
        <Derived name="Attachment" how={() => pointHow(view, level, 'attachTurns', multiple(level.attachTurns))}>{multiple(level.attachTurns)}</Derived>
        <small><Derived name="Attachment, share" how={() => pointHow(view, level, 'attachShare', percent(level.attachShare))}>{percent(level.attachShare)}</Derived></small>
      </td>
      <td className="num">
        <Derived name="Detachment" how={() => pointHow(view, level, 'detachTurns', multiple(level.detachTurns))}>{multiple(level.detachTurns)}</Derived>
        <small><Derived name="Detachment, share" how={() => pointHow(view, level, 'detachShare', percent(level.detachShare))}>{percent(level.detachShare)}</Derived></small>
      </td>
      <td className="num"><Derived name="Cushion below" how={() => pointHow(view, level, 'cushion', money(level.cushion))}>{money(level.cushion)}</Derived></td>
    </>
  );
  const levelCell = (rowSpan?: number) => (
    <td rowSpan={rowSpan} className="cs-level">
      <b>{level.priority == null ? 'Unranked' : (
        <Bound bind={trancheBind(level.tranches[0], 'CAPSTACK_PRIORITY', 'Subordination Level')} value={String(level.priority)}>{level.priority}</Bound>
      )}</b>
      <small><Derived name={`Level ${level.priority ?? level.level} lien`} how={() => ({
        title: `Level ${level.priority ?? level.level}`,
        value: level.label,
        formula: `The lien of each tranche ranked at level ${level.priority ?? level.level}${level.tranches.length > 1 ? '. They are pari passu.' : '.'}`,
        rows: level.tranches.map((item) => ({ label: baseName(item.name), value: item.lien || '—', bind: trancheBind(item, 'CAPSTACK_LIEN', 'Lien') })),
      })}>{level.label}</Derived></small>
    </td>
  );
  const many = level.tranches.length > 1;
  const creditRows = level.tranches.map((tranche, index) => {
    const ours = deal(tranche);
    const hold = ours ? holds[ours.id] ?? ours.holdPct : null;
    return (
      <tr key={tranche.id} className={level.isEquity ? 'cs-equity' : ''}>
        {index === 0 && levelCell(level.tranches.length + (many ? 1 : 0))}
        <td className="cs-name">
          <span className="cs-namerow">
            <i className="cs-key" style={{ background: color(tranche) }} />
            <Link href={`${domainHref('CAPITAL_STACK_TRANCHE')}/${tranche.id}`}>{baseName(tranche.name)}</Link>
            {tranche.securityId && <Link className="cs-sec" href={`${domainHref('SECURITY')}/${tranche.securityId}`}>Security</Link>}
            {ours && <span className="cb-st ok">{dealName}</span>}
          </span>
          <small>
            {tranche.holder && <Bound bind={trancheBind(tranche, 'CAPSTACK_HOLDER', 'Holder')} value={tranche.holder}>{tranche.holder}</Bound>}
            {tranche.coupon && <>{tranche.holder ? ', ' : ''}<Bound bind={trancheBind(tranche, 'CAPSTACK_COUPON', 'Coupon')} value={tranche.coupon}>{tranche.coupon}</Bound></>}
            {hold != null && ours && <>, our hold <Derived name="Our hold" how={() => ({
              title: `Our hold of ${ours.name}`,
              value: `${hold.toFixed(0)}%`,
              formula: 'Our share of the tranche as set on the Allocation tab, including any change not yet committed.',
              rows: [{ label: ours.name, value: `${hold.toFixed(1)}%`, bind: attrBind(ours.id, 'DEAL_TRANCHE', 'TRANCHE_HOLD_PCT', 'Our Hold', ours.name) }],
            })}>{hold.toFixed(0)}%</Derived></>}
          </small>
        </td>
        <td className="num">{tranche.isEquity ? <span className="cb-nil">—</span> : <Bound bind={trancheBind(tranche, 'CAPSTACK_COMMITMENT', 'Commitment')} value={String(tranche.commitment ?? '')}>{money(tranche.commitment)}</Bound>}</td>
        <td className="num"><Bound bind={trancheBind(tranche, 'CAPSTACK_OUTSTANDING', 'Outstanding')} value={String(tranche.outstanding ?? '')}>{money(tranche.outstanding)}</Bound></td>
        {!many ? creditPoints : index === 0 ? <td colSpan={5} className="cs-pari">Pari passu: see the level total</td> : <td colSpan={5} />}
        {leverageCell}
      </tr>
    );
  });
  const equityRows = level.tranches.flatMap((tranche) => {
    const ours = deal(tranche);
    const hold = ours ? holds[ours.id] ?? ours.holdPct : null;
    const holders = peOk ? holdersOf(tranche) : [];
    const open = !collapsed.has(tranche.id);
    const cls = tranche.securityId ? classOfSecurity.get(tranche.securityId) : undefined;
    const fd = fdOf(tranche);
    const cost = costOf(tranche);
    const valueAtMark = valueAtMarkOf(tranche);
    const terms = termsOf(tranche);
    const debt = !tranche.isEquity;
    const holderRows = holders.map((h) => {
      const hUnitsBind = onHolderUnits(h, debt) as unknown as AttrBind;
      const hCostBind = onHolderCost(h) as unknown as AttrBind;
      return (
        <tr key={`${tranche.id}:${h.id}`} className="cs-holderrow">
          <td />
          <td className="cs-name cs-holder-name">
            <span className="cs-namerow">
              {h.ours && h.fundId ? <Link href={`/funds/${h.fundId}/overview`}>{h.fundName ?? h.name}</Link> : h.ours ? <b>{h.fundName ?? h.name}</b> : h.name}
              {h.hypothetical && <span className="cb-st na">proposal</span>}
            </span>
            <small>{h.kindLabel}{h.pctOfClass != null ? `, ${h.pctOfClass.toFixed(1)}% of class` : ''}</small>
          </td>
          <td className="num"><Bound bind={hUnitsBind} value={h.units == null ? '' : String(h.units)}>{fmtUnits(h.units, debt)}</Bound></td>
          <td className="num">{h.fdPct == null ? <span className="cb-nil">—</span> : <PeFig name={`Fully diluted, ${h.name}`} how={() => holderHow(peOk!, h)}>{`${h.fdPct.toFixed(1)}%`}</PeFig>}</td>
          <td className="num"><span className="cb-nil">—</span></td>
          <td className="num"><span className="cb-nil">—</span></td>
          <td className="num"><span className="cb-nil">—</span></td>
          <td className="num"><span className="cb-nil">—</span></td>
          <td className="num">{h.cost == null ? <span className="cb-nil">—</span> : <Bound bind={hCostBind} value={String(h.cost)}>{money(h.cost)}</Bound>}</td>
          <td className="num">{h.valueNow == null ? <span className="cb-nil">—</span> : <PeFig name={`Value at the mark, ${h.name}`} how={() => holderHow(peOk!, h)}>{money(h.valueNow)}</PeFig>}</td>
        </tr>
      );
    });
    return [
      <tr key={tranche.id} className={level.isEquity ? 'cs-equity' : ''}>
        {levelCell()}
        <td className="cs-name">
          <span className="cs-namerow">
            <i className="cs-key" style={{ background: color(tranche) }} />
            {holders.length > 0 && (
              <button type="button" className="cb-toggle cs-expand" aria-expanded={open} aria-label={`${open ? 'Collapse' : 'Expand'} holders of ${baseName(tranche.name)}`} title={`${open ? 'Collapse' : 'Expand'} holders`} onClick={() => toggleHolders(tranche.id)}>
                {open ? '?' : '?'}
              </button>
            )}
            <Link href={`${domainHref('CAPITAL_STACK_TRANCHE')}/${tranche.id}`}>{baseName(tranche.name)}</Link>
            {tranche.securityId && <Link className="cs-sec" href={`${domainHref('SECURITY')}/${tranche.securityId}`}>Security</Link>}
            {ours && <span className="cb-st ok">{dealName}</span>}
          </span>
          <small>
            {tranche.holder && <Bound bind={trancheBind(tranche, 'CAPSTACK_HOLDER', 'Holder')} value={tranche.holder}>{tranche.holder}</Bound>}
            {terms && <>{tranche.holder ? ', ' : ''}{terms}</>}
            {hold != null && ours && <>, our hold <Derived name="Our hold" how={() => ({
              title: `Our hold of ${ours.name}`,
              value: `${hold.toFixed(0)}%`,
              formula: 'Our share of the tranche as set on the Allocation tab, including any change not yet committed.',
              rows: [{ label: ours.name, value: `${hold.toFixed(1)}%`, bind: attrBind(ours.id, 'DEAL_TRANCHE', 'TRANCHE_HOLD_PCT', 'Our Hold', ours.name) }],
            })}>{hold.toFixed(0)}%</Derived></>}
          </small>
        </td>
        <td className="num">{tranche.isEquity
          ? (tranche.units != null
            ? <Bound bind={trancheBind(tranche, 'CAPSTACK_UNITS', 'Units outstanding')} value={String(tranche.units)}>{fmtUnits(tranche.units)}</Bound>
            : <span className="cb-nil">—</span>)
          : <Bound bind={trancheBind(tranche, 'CAPSTACK_OUTSTANDING', 'Outstanding')} value={String(tranche.outstanding ?? '')}>{money(tranche.outstanding)}</Bound>}</td>
        <td className="num">{fd == null ? <span className="cb-nil">—</span> : cls && peOk
          ? <PeFig name={`Fully diluted, ${cls.name}`} how={() => fdHow(peOk, cls)}>{`${fd.toFixed(1)}%`}</PeFig>
          : <Derived name="Fully diluted" how={() => ({ title: 'Fully diluted', value: `${fd.toFixed(1)}%`, formula: 'Class fully diluted units over every equity class fully diluted units; preferred as converted.' })}>{`${fd.toFixed(1)}%`}</Derived>}</td>
        {equityPoints}
        {leverageCell}
        <td className="num">{cost == null ? <span className="cb-nil">—</span> : <Derived name={`Cost, ${baseName(tranche.name)}`} how={() => ({
          title: `Cost, ${baseName(tranche.name)}`,
          value: money(cost),
          formula: 'The cost of every holder in this class added up.',
          rows: holders.filter((h) => h.cost != null).map((h) => ({ label: h.ours ? h.fundName ?? h.name : h.name, value: money(h.cost) })),
        })}>{money(cost)}</Derived>}</td>
        <td className="num">{valueAtMark == null ? <span className="cb-nil">—</span> : cls && peOk?.valueNow
          ? <PeFig name={`Value at the mark, ${cls.name}`} how={() => stepHow(peOk, peOk.valueNow!, cls.id)}>{money(valueAtMark)}</PeFig>
          : <Derived name={`Value at the mark, ${baseName(tranche.name)}`} how={() => ({ title: `Value at the mark, ${baseName(tranche.name)}`, value: money(valueAtMark), formula: 'What the class is paid in the waterfall at the enterprise value on file.' })}>{money(valueAtMark)}</Derived>}</td>
      </tr>,
      ...(open ? holderRows : []),
    ];
  });
  if (lens === 'equity') return <>{equityRows}</>;
  return (
    <>
      {creditRows}
      {many && (
        <tr className="cs-levelsum">
          <td colSpan={2}>Level {level.priority ?? level.level} total</td>
          <td className="num" colSpan={2}><Derived name={`Level ${level.priority ?? level.level} total`} how={() => levelTotalHow(view, level)}>{money(level.amount)}</Derived></td>
          {creditPoints}
          {leverageCell}
        </tr>
      )}
    </>
  );
}
function StackChart({
  series, history, colorOf, selected, projected, onPick,
}: {
  series: StackView[];
  history: ReturnType<typeof trancheHistory>;
  colorOf: Map<string, string>;
  selected: string;
  projected: (end: string) => boolean;
  onPick: (end: string) => void;
}) {
  const [hover, setHover] = useState<string | null>(null);
  const height = 220;
  const top = Math.max(1, ...series.map((item) => item.levels.reduce((total, level) => total + level.amount, 0)));
  const shown = series.find((item) => item.end === hover) || null;
  return (
    <div className="cs-chart">
      <div className="cs-cols" style={{ height }}>
        {series.map((item) => {
          const total = item.levels.reduce((sum, level) => sum + level.amount, 0);
          return (
            <button
              key={item.end}
              type="button"
              className={`cs-col ${item.end === selected ? 'on' : ''} ${projected(item.end) ? 'proj' : ''}`}
              onClick={() => onPick(item.end)}
              onMouseEnter={() => setHover(item.end)}
              onMouseLeave={() => setHover(null)}
              onFocus={() => setHover(item.end)}
              onBlur={() => setHover(null)}
              aria-label={`${periodLabel(item.end)}: ${money(total)}, total leverage ${multiple(item.totalLeverage)}`}
            >
              <span className="cs-stackcol" style={{ height: `${(total / top) * 100}%` }}>
                {history.map((row) => {
                  const found = item.levels.flatMap((level) => level.tranches).find((tranche) => trancheKey(tranche) === row.key);
                  if (!found || found.amount <= 0) return null;
                  return <i key={row.key} style={{ flexGrow: found.amount, background: colorOf.get(row.key) }} />;
                }).reverse()}
              </span>
              <small>{periodLabel(item.end)}</small>
            </button>
          );
        })}
      </div>
      <div className="cs-tip" aria-live="polite">
        {shown ? (
          <>
            <b>{periodLabel(shown.end)}{projected(shown.end) ? ', projected' : ''}</b>
            <span>Debt {money(shown.totalDebt)}, equity {money(shown.totalEquity)}, total leverage {multiple(shown.totalLeverage)}</span>
          </>
        ) : <span>Hover a period for its totals. Each column is debt and equity together, senior at the bottom.</span>}
      </div>
      <div className="cs-legend">
        {history.map((row) => <span key={row.key}><i style={{ background: colorOf.get(row.key) }} />{row.name}</span>)}
      </div>
    </div>
  );
}

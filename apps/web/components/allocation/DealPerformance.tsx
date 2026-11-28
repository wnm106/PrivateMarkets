'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import { graphqlQuery } from '@/lib/graphql';
import { attributeText } from '@/lib/experience';
import { useSurfaceDates } from '@/components/certification/CertificationScope';
import { heldShare, spreadFromPricing } from '@/lib/servicing-schedule';
import { attrBind, InspectValue } from '@/components/detail/InspectValue';
import { Derived } from '@/components/detail/DerivedValue';
import { DealActualReturns } from './DealActualReturns';
import { projectPerformance, type PerformanceCase, type PerformanceFees } from '@/lib/deal-performance';
import { usePublishTab } from '@/lib/view-context';
import { useLatestRequest } from '@/lib/use-latest-request';

/** What the Performance tab is, for the assistant. The deal page publishes it before the tab has loaded. */
export const PERFORMANCE_TAB = {
  label: 'Performance',
  purpose: 'Projected returns on our allocated position, gross to net, from the servicing cash flows, plus the actual returns once the deal has funded.',
};

/** Stored attribute behind each line of the gross-to-net bridge. */
const BRIDGE: Record<string, { amount: string; irr?: string; moic?: string }> = {
  'Gross profit': { amount: 'DEAL_GROSS_PROFIT', irr: 'DEAL_GROSS_IRR', moic: 'DEAL_GROSS_MOIC' },
  'Management fee': { amount: 'DEAL_MGMT_FEE_AMOUNT' },
  'Fund expenses': { amount: 'DEAL_FUND_EXPENSE_AMOUNT' },
  'Incentive fee': { amount: 'DEAL_INCENTIVE_FEE_AMOUNT' },
  'Net profit to investors': { amount: 'DEAL_NET_PROFIT', irr: 'DEAL_NET_IRR', moic: 'DEAL_NET_MOIC' },
};

/** Stored attribute behind each line of the return sources table. */
const SOURCES: Record<string, string> = {
  'Cash interest and undrawn fees': 'DEAL_INCOME_CASH',
  'PIK interest': 'DEAL_INCOME_PIK',
  'OID and upfront fees': 'DEAL_INCOME_OID',
  'Mark-to-market and equity kicker': 'DEAL_INCOME_MARK',
  'Total gross profit': 'DEAL_GROSS_PROFIT',
};

const RATING: Record<string, string> = {
  R1: '1 Exceptional',
  R2: '2 Performing',
  R3: '3 Watch',
  R4: '4 Special mention',
  R5: '5 Default',
};

interface Rel {
  parentEntityId?: string | null;
  childEntityId?: string | null;
  relationshipCode: string;
}

interface Node {
  id: string;
  attributes: Record<string, unknown>;
  parentRelationships?: Rel[];
  childRelationships?: Rel[];
}

interface Tranche {
  id: string;
  name: string;
  size: number;
  holdPct: number;
  securityId?: string | null;
  pricing?: string | null;
  unfunded: boolean;
  equityLinked?: boolean | null;
}

interface BookRow {
  fundId: string;
  fundName: string;
  level: string;
  cells: Array<{ trancheId: string; amount: number }>;
}

const BOOK = `
  query PerformanceBook($dealId: ID!, $asOfDate: Date, $knowledgeDate: DateTime) {
    draws: entities(filter: { domainCode: "AMORTIZATION", isActive: true }, pagination: { first: 500 }, asOfDate: $asOfDate, knowledgeDate: $knowledgeDate) {
      edges { node { id attributes parentRelationships { parentEntityId relationshipCode } } }
    }
    funds: entities(filter: { domainCode: "FUND", isActive: true }, pagination: { first: 200 }, asOfDate: $asOfDate, knowledgeDate: $knowledgeDate) {
      edges { node { id attributes } }
    }
    deal: entity(id: $dealId, asOfDate: $asOfDate, knowledgeDate: $knowledgeDate) { attributes }
  }
`;

function text(raw: unknown): string {
  return attributeText(raw).trim();
}

function amountOf(raw: unknown): number {
  const value = Number(text(raw).replace(/[$,]/g, ''));
  return Number.isFinite(value) ? value : 0;
}

function held(rows: BookRow[], trancheId: string): number {
  return rows
    .filter((row) => row.level === 'PORTFOLIO')
    .reduce((sum, row) => sum + (row.cells.find((cell) => cell.trancheId === trancheId)?.amount || 0), 0);
}

function millions(value: number, digits = 1): string {
  const scaled = value / 1_000_000;
  const body = Math.abs(scaled).toLocaleString('en-US', { minimumFractionDigits: digits, maximumFractionDigits: digits });
  return scaled < 0 ? `($${body}M)` : `$${body}M`;
}

function money(value: number, digits = 2): string {
  const scaled = value / 1_000_000;
  const body = Math.abs(scaled).toLocaleString('en-US', { minimumFractionDigits: digits, maximumFractionDigits: digits });
  return scaled < 0 ? `(${body})` : body;
}

function pct(value: number | null, digits = 1): string {
  if (value == null || !Number.isFinite(value)) return '—';
  return `${(value * 100).toFixed(digits)}%`;
}

function multiple(value: number | null): string {
  if (value == null || !Number.isFinite(value)) return '—';
  return `${value.toFixed(2)}x`;
}

function points(value: number | null): string {
  if (value == null || !Number.isFinite(value)) return '—';
  return `${(value * 100).toFixed(2)} pts`;
}

function leverage(from: number | null, to: number | null): string {
  if (from == null && to == null) return '—';
  const left = from == null ? '—' : `${from.toFixed(1)}x`;
  const right = to == null ? '—' : `${to.toFixed(1)}x`;
  return `${left} to ${right}`;
}

function monthName(iso: string): string {
  const [year, month] = iso.slice(0, 10).split('-').map(Number);
  const name = new Date(Date.UTC(year || 1970, (month || 1) - 1, 1)).toLocaleDateString('en-US', { month: 'short', timeZone: 'UTC' });
  return `${name} ${year}`;
}

function rateLabel(value: number): string {
  const points = value * 100;
  return `${points.toLocaleString('en-US', { maximumFractionDigits: 2 })}%`;
}

export function DealPerformance({
  dealId,
  borrowerName,
  stage,
  closeDate,
  oid,
  tranches,
  rows,
}: {
  dealId: string;
  borrowerName?: string | null;
  stage?: string | null;
  closeDate?: string | null;
  oid?: string | null;
  tranches: Tranche[];
  rows: BookRow[];
}) {
  const { asOfDate } = useSurfaceDates();
  const { knowledgeDate } = useSurfaceDates();
  const [book, setBook] = useState<{
    draws: Node[];
    fundFees: Map<string, Record<string, unknown>>;
    attributes: Record<string, unknown>;
  } | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const debt = useMemo(() => tranches.filter((tranche) => !tranche.equityLinked), [tranches]);

  // The records load once per deal and dates. Holds come from the grid, so an
  // allocation edit reworks the figures below without reading again.
  const latest = useLatestRequest();
  const load = useCallback(async () => {
    const request = latest.begin();
    setLoading(true);
    setError(null);
    const result = await graphqlQuery<{
      draws: { edges: Array<{ node: Node }> };
      funds: { edges: Array<{ node: { id: string; attributes: Record<string, unknown> } }> };
      deal: { attributes: Record<string, unknown> } | null;
    }>(BOOK, { dealId, asOfDate, knowledgeDate }, 'network-only', request.signal);
    if (!request.current(result)) return;
    if (result.error?.message) {
      setError(result.error.message);
      setLoading(false);
      return;
    }
    setBook({
      draws: (result.data?.draws.edges || []).map((edge) => edge.node),
      fundFees: new Map((result.data?.funds.edges || []).map((edge) => [edge.node.id, edge.node.attributes])),
      attributes: result.data?.deal?.attributes || {},
    });
    setLoading(false);
  }, [latest, asOfDate, dealId, knowledgeDate]);

  useEffect(() => { void load(); }, [load]);

  const { model, fees, rating, mark, loss, nonAccrual, senior } = useMemo(() => {
    if (!book) {
      return { model: null, fees: { management: 0, expenses: 0, carry: 0, hurdle: 0 } as PerformanceFees, rating: '', mark: null, loss: 0, nonAccrual: false, senior: null };
    }
    const { attributes, fundFees } = book;
    const portfolios = rows.filter((row) => row.level === 'PORTFOLIO');
    let weight = 0;
    const blended = { management: 0, expenses: 0, carry: 0, hurdle: 0 };
    portfolios.forEach((row) => {
      const hold = debt.reduce((sum, tranche) => sum + (row.cells.find((cell) => cell.trancheId === tranche.id)?.amount || 0), 0);
      const raw = fundFees.get(row.fundId);
      if (!raw || hold <= 0) return;
      weight += hold;
      blended.management += hold * amountOf(raw.FUND_MGMT_FEE_PCT);
      blended.expenses += hold * amountOf(raw.FUND_EXPENSE_PCT);
      blended.carry += hold * amountOf(raw.FUND_CARRY_PCT);
      blended.hurdle += hold * amountOf(raw.FUND_HURDLE_PCT);
    });
    const nextFees: PerformanceFees = weight
      ? {
          management: blended.management / weight / 100,
          expenses: blended.expenses / weight / 100,
          carry: blended.carry / weight / 100,
          hurdle: blended.hurdle / weight / 100,
        }
      : { management: 0, expenses: 0, carry: 0, hurdle: 0 };
    const ratingCode = text(attributes.SERVICING_RATING);
    const markValue = amountOf(attributes.SERVICING_MARK);
    const seniorValue = amountOf(attributes.DEAL_LEVERAGE_SENIOR);
    const totalValue = amountOf(attributes.DEAL_LEVERAGE_TOTAL);
    const trancheBySecurity = new Map(debt.filter((tranche) => tranche.securityId).map((tranche) => [tranche.securityId as string, tranche]));
    const draws = book.draws
      .filter((node) => text(node.attributes.AMORT_TYPE) === 'DELAYED_DRAW' || text(node.attributes.AMORT_TYPE) === 'REVOLVER_DRAW')
      .map((node) => {
        const securityId = (node.parentRelationships || []).find((rel) => rel.relationshipCode === 'SECURITY_AMORTIZATION')?.parentEntityId || '';
        const tranche = trancheBySecurity.get(securityId);
        const facility = amountOf(node.attributes.AMORT_PRINCIPAL_AMOUNT);
        return {
          date: text(node.attributes.AMORT_DATE).slice(0, 10),
          amount: tranche ? heldShare(facility, tranche.holdPct, tranche.size, held(rows, tranche.id)) : 0,
          trancheId: tranche?.id || '',
        };
      })
      .filter((draw) => draw.trancheId && draw.date);
    const oidPrice = amountOf(oid);
    const projected = closeDate ? projectPerformance({
      closeDate,
      asOfDate,
      closed: stage === 'CLOSED',
      holdYears: amountOf(attributes.DEAL_HOLD_YEARS) || 3,
      oid: oidPrice > 0 ? oidPrice / 100 : 1,
      mark: markValue > 0 ? markValue / 100 : 1,
      indexRate: amountOf(attributes.SERVICING_INDEX_RATE) / 100 || amountOf(attributes.DEAL_BASE_RATE) / 100,
      undrawnFeeRate: amountOf(attributes.SERVICING_UNDRAWN_FEE_PCT) / 100,
      pikRate: amountOf(attributes.SERVICING_PIK_RATE) / 100,
      amortizationRate: amountOf(attributes.SERVICING_AMORTIZATION_PCT) / 100,
      seniorLeverage: seniorValue || null,
      totalLeverage: totalValue || null,
      fees: nextFees,
      tranches: debt.map((tranche) => ({
        id: tranche.id,
        name: tranche.name,
        unfunded: tranche.unfunded,
        hold: held(rows, tranche.id),
        spread: spreadFromPricing(tranche.pricing),
        draws: draws
          .filter((draw) => draw.trancheId === tranche.id)
          .map((draw) => ({ date: draw.date, amount: draw.amount, trancheId: tranche.id })),
      })),
    }) : null;
    return {
      model: projected as PerformanceCase | null,
      fees: nextFees,
      rating: RATING[ratingCode] || ratingCode,
      mark: markValue || null,
      loss: amountOf(attributes.SERVICING_REALIZED_LOSS),
      nonAccrual: text(attributes.SERVICING_NON_ACCRUAL).toLowerCase() === 'true',
      senior: seniorValue || null,
    };
  }, [book, asOfDate, closeDate, debt, oid, rows, stage]);

  const spreadBps = model?.grossIrr != null && model.netIrr != null ? Math.round((model.grossIrr - model.netIrr) * 10000) : null;
  const fundedLeverage = senior;
  // Every modelled figure is stored on the deal or the tranche by the server model. These point a shown value at it.
  const D = (code: string, name: string) => attrBind(dealId, 'DEAL', code, name, borrowerName);
  const T = (row: { id: string; name: string }, code: string, name: string) => attrBind(row.id, 'DEAL_TRANCHE', code, name, row.name);

  usePublishTab('performance', {
    ...PERFORMANCE_TAB,
    howToRead: 'Pro forma until the deal closes. bridge walks gross profit down to net profit to investors through fees and expenses. tranches show returns by debt tranche.',
    data: model ? {
      grossIrr: model.grossIrr,
      netIrr: model.netIrr,
      grossMoic: model.grossMoic,
      netMoic: model.netMoic,
      grossProfit: model.grossProfit,
      netProfit: model.netProfit,
      invested: model.invested,
      dpi: model.dpi,
      cashYield: model.cashYield,
      fees,
      rating,
      mark,
      loss,
      nonAccrual,
      senior,
      spreadBps,
      tranches: model.tranches.map((row) => ({
        name: row.name,
        position: row.position,
        coupon: row.coupon,
        profit: row.profit,
        irr: row.irr,
        moic: row.moic,
      })),
      bridge: model.bridge.map((row) => ({ label: row.label, amount: row.amount, irr: row.irr, moic: row.moic })),
    } : null,
  });

  const bridgeHow = (row: { label: string; amount: number; shareOfGross: number | null; irr: number | null; moic: number | null; net?: boolean }, shown: string) => ({
    title: row.label,
    value: shown,
    formula: row.net
      ? 'Gross profit less the management fee, fund expenses and incentive fee. IRR and MOIC are worked out on the cash flows after those fees.'
      : `Worked out by the performance model from the deal's projected cash flows and the fund's fee terms. Share of gross is this line over gross profit.`,
    rows: (model?.bridge || []).map((line) => ({ label: line.label, value: money(line.amount) })),
  });
  const sourceHow = (row: { label: string; amount: number; shareOfProfit: number | null; onInvested: number | null }, shown: string) => ({
    title: row.label,
    value: shown,
    formula: `Profit from this source, as a share of the deal's gross profit and of the capital invested${model ? ` (${money(model.invested)})` : ''}.`,
    rows: (model?.sources || []).map((line) => ({ label: line.label, value: money(line.amount) })),
  });

  return (
    <div className="da">
      <DealActualReturns dealId={dealId} dealName={borrowerName} tranches={tranches} />
      <section className="da-sec">
        <div className="da-sechead">
          <h2>Projected performance</h2>
          <p>
            {borrowerName || 'Borrower'}: our allocated position across the debt tranches. Projected returns use the servicing cash flows{stage === 'CLOSED' ? '.' : '; the deal has not closed, so all months are pro forma.'}
          </p>
        </div>
        {model && (
          <div className="da-ribbon" style={{ marginTop: 12 }}>
            <div className="da-facts six">
              <div className="da-fact">
                <span>Gross IRR</span>
                <strong><InspectValue bind={D('DEAL_GROSS_IRR', 'Gross IRR')} value={model.grossIrr}>{pct(model.grossIrr)}</InspectValue></strong>
                <small><InspectValue bind={D('DEAL_GROSS_MOIC', 'Gross MOIC')} value={model.grossMoic}>MOIC {multiple(model.grossMoic)}</InspectValue></small>
              </div>
              <div className="da-fact">
                <span>Net IRR</span>
                <strong><InspectValue bind={D('DEAL_NET_IRR', 'Net IRR')} value={model.netIrr}>{pct(model.netIrr)}</InspectValue></strong>
                <small><InspectValue bind={D('DEAL_NET_MOIC', 'Net TVPI')} value={model.netMoic}>TVPI {multiple(model.netMoic)}</InspectValue></small>
              </div>
              <div className="da-fact">
                <span>Gross to net spread</span>
                <strong><InspectValue bind={D('DEAL_GROSS_TO_NET_SPREAD_BPS', 'Gross to Net Spread')} value={spreadBps}>{spreadBps == null ? '—' : `${spreadBps.toLocaleString('en-US')} bps`}</InspectValue></strong>
                <small>Fees, expenses and carry</small>
              </div>
              <div className="da-fact">
                <span>Current cash yield</span>
                <strong><InspectValue bind={D('DEAL_CASH_YIELD', 'Current Cash Yield')} value={model.cashYield}>{pct(model.cashYield, 2)}</InspectValue></strong>
                <small>Annualised, first quarter</small>
              </div>
              <div className="da-fact">
                <span>All-in yield</span>
                <strong><InspectValue bind={D('DEAL_ALL_IN_YIELD', 'All-in Yield')} value={model.allInYield}>{pct(model.allInYield, 2)}</InspectValue></strong>
                <small>Coupon plus OID over the hold</small>
              </div>
              <div className="da-fact">
                <span>Profit gross / net</span>
                <strong><InspectValue bind={D('DEAL_GROSS_PROFIT', 'Gross Profit')} value={model.grossProfit}>{millions(model.grossProfit)}</InspectValue> / <InspectValue bind={D('DEAL_NET_PROFIT', 'Net Profit')} value={model.netProfit}>{millions(model.netProfit)}</InspectValue></strong>
                <small>On <InspectValue bind={D('DEAL_INVESTED_AMOUNT', 'Invested Amount')} value={model.invested}>{millions(model.invested)}</InspectValue> invested</small>
              </div>
            </div>
          </div>
        )}
        {model && (
          <div className="da-tabs" role="tablist" aria-label="Return basis">
            <button type="button" className="on">Projected life (to <InspectValue bind={D('DEAL_PROJECTION_END_DATE', 'Projection End Date')} value={model.endDate}>{monthName(model.endDate)}</InspectValue>)</button>
          </div>
        )}
      </section>

      {error && <div className="xp-error">{error}</div>}
      {loading && <div className="xp-empty">Loading performance…</div>}
      {!loading && !model && <div className="xp-empty">No allocated debt position to measure.</div>}

      {model && (
        <>
          <section className="da-sec">
            <div className="da-sechead">
              <h2>Cumulative profit</h2>
              <p>$M, marked at {mark == null ? 'par' : mark.toFixed(1)}</p>
            </div>
            <ProfitChart points={model.points} />
          </section>

          <section className="da-sec">
            <div className="da-sechead">
              <h2>Tranche contribution to performance</h2>
              <p>Share of profit and points of gross IRR each tranche adds. Income is cash, PIK and OID.</p>
            </div>
            <div className="da-gridwrap">
              <table className="da-grid">
                <thead>
                  <tr>
                    <th>Tranche</th>
                    <th className="num">Position ($M)</th>
                    <th className="num">Cash coupon</th>
                    <th className="num">Leverage through</th>
                    <th className="num">Income ($M)</th>
                    <th className="num">Mark and equity ($M)</th>
                    <th className="num">Profit ($M)</th>
                    <th className="num">IRR</th>
                    <th className="num">MOIC</th>
                    <th>Share of profit</th>
                    <th className="num">Contribution to IRR</th>
                  </tr>
                </thead>
                <tbody>
                  {model.tranches.map((row) => (
                    <tr key={row.id}>
                      <td>{row.name}</td>
                      <td className="num"><InspectValue bind={T(row, 'TRANCHE_HELD_POSITION', 'Held Position')} value={row.position}>{money(row.position)}</InspectValue></td>
                      <td className="num"><InspectValue bind={T(row, 'TRANCHE_CASH_COUPON', 'Cash Coupon')} value={row.coupon}>{pct(row.coupon, 2)}</InspectValue></td>
                      <td className="num">{leverage(row.leverageFrom, row.leverageTo)}</td>
                      <td className="num"><InspectValue bind={T(row, 'TRANCHE_MODEL_INCOME', 'Income')} value={row.income}>{money(row.income)}</InspectValue></td>
                      <td className="num"><InspectValue bind={T(row, 'TRANCHE_MODEL_MARK_GAIN', 'Mark and Equity')} value={row.mark}>{money(row.mark)}</InspectValue></td>
                      <td className="num"><b><InspectValue bind={T(row, 'TRANCHE_MODEL_PROFIT', 'Profit')} value={row.profit}>{money(row.profit)}</InspectValue></b></td>
                      <td className="num"><InspectValue bind={T(row, 'TRANCHE_MODEL_IRR', 'IRR')} value={row.irr}>{pct(row.irr)}</InspectValue></td>
                      <td className="num"><InspectValue bind={T(row, 'TRANCHE_MODEL_MOIC', 'MOIC')} value={row.moic}>{multiple(row.moic)}</InspectValue></td>
                      <td>
                        <span className="da-share" title={pct(row.share, 0)}><i style={{ width: `${Math.max(0, Math.min(100, row.share * 100))}%` }} /></span>
                        <small><InspectValue bind={T(row, 'TRANCHE_PROFIT_SHARE', 'Share of Deal Profit')} value={row.share}>{pct(row.share, 0)}</InspectValue></small>
                      </td>
                      <td className="num"><InspectValue bind={T(row, 'TRANCHE_IRR_CONTRIBUTION', 'Contribution to Deal IRR')} value={row.contribution}>{points(row.contribution)}</InspectValue></td>
                    </tr>
                  ))}
                </tbody>
                <tfoot>
                  <tr>
                    <td>Total deal, gross</td>
                    <td className="num"><InspectValue bind={D('DEAL_HELD_POSITION', 'Held Position')} value={model.tranches.reduce((sum, row) => sum + row.position, 0)}>{money(model.tranches.reduce((sum, row) => sum + row.position, 0))}</InspectValue></td>
                    <td className="num"><InspectValue bind={D('DEAL_WEIGHTED_COUPON', 'Weighted Cash Coupon')} value={model.weightedCoupon}>{pct(model.weightedCoupon, 2)}</InspectValue></td>
                    <td className="num">—</td>
                    <td className="num"><InspectValue bind={D('DEAL_MODEL_INCOME', 'Income')} value={model.tranches.reduce((sum, row) => sum + row.income, 0)}>{money(model.tranches.reduce((sum, row) => sum + row.income, 0))}</InspectValue></td>
                    <td className="num"><InspectValue bind={D('DEAL_INCOME_MARK', 'Mark and Equity')} value={model.tranches.reduce((sum, row) => sum + row.mark, 0)}>{money(model.tranches.reduce((sum, row) => sum + row.mark, 0))}</InspectValue></td>
                    <td className="num"><InspectValue bind={D('DEAL_GROSS_PROFIT', 'Gross Profit')} value={model.grossProfit}>{money(model.grossProfit)}</InspectValue></td>
                    <td className="num"><InspectValue bind={D('DEAL_GROSS_IRR', 'Gross IRR')} value={model.grossIrr}>{pct(model.grossIrr)}</InspectValue></td>
                    <td className="num"><InspectValue bind={D('DEAL_GROSS_MOIC', 'Gross MOIC')} value={model.grossMoic}>{multiple(model.grossMoic)}</InspectValue></td>
                    <td><Derived name="Share of deal profit" how={() => ({
                      title: 'Share of deal profit', value: '100%', formula: `Every tranche's share of the deal's gross profit, added up.`,
                      rows: model.tranches.map((row) => ({ label: row.name, value: pct(row.share, 0), bind: T(row, 'TRANCHE_PROFIT_SHARE', 'Share of Deal Profit') })),
                    })}>100%</Derived></td>
                    <td className="num"><InspectValue bind={D('DEAL_GROSS_IRR', 'Gross IRR')} value={model.grossIrr}>{points(model.grossIrr)}</InspectValue></td>
                  </tr>
                </tfoot>
              </table>
            </div>
          </section>

          <div className="da-columns">
            <section className="da-sec">
              <div className="da-sechead"><h2>Gross to net</h2></div>
              <div className="da-gridwrap">
                <table className="da-grid">
                  <thead>
                    <tr><th /><th className="num">$M</th><th className="num">% of gross</th><th className="num">IRR</th><th className="num">MOIC</th></tr>
                  </thead>
                  <tbody>
                    {model.bridge.map((row) => (
                      <tr key={row.label} className={row.net ? 'net' : ''}>
                        <td>{row.label === 'Management fee' ? `Management fee (${rateLabel(fees.management)} on invested)` : row.label === 'Fund expenses' ? `Fund expenses (${rateLabel(fees.expenses)})` : row.label === 'Incentive fee' ? `Incentive fee (${rateLabel(fees.carry)} over ${rateLabel(fees.hurdle)} hurdle)` : row.label}</td>
                        <td className="num">{BRIDGE[row.label]
                          ? <InspectValue bind={D(BRIDGE[row.label].amount, row.label)} value={row.amount}>{money(row.amount)}</InspectValue>
                          : <Derived name={row.label} how={() => bridgeHow(row, money(row.amount))}>{money(row.amount)}</Derived>}</td>
                        <td className="num">{row.shareOfGross == null ? '—' : <Derived name={`${row.label} share of gross`} how={() => bridgeHow(row, `${((row.shareOfGross as number) * 100).toFixed(1)}%`)}>{`${(row.shareOfGross * 100).toFixed(1)}%`}</Derived>}</td>
                        <td className="num">{row.irr == null ? '' : BRIDGE[row.label]?.irr
                          ? <InspectValue bind={D(BRIDGE[row.label].irr as string, row.net ? 'Net IRR' : 'Gross IRR')} value={row.irr}>{pct(row.irr)}</InspectValue>
                          : <Derived name={`${row.label} IRR`} how={() => bridgeHow(row, pct(row.irr))}>{pct(row.irr)}</Derived>}</td>
                        <td className="num">{row.moic == null ? '' : BRIDGE[row.label]?.moic
                          ? <InspectValue bind={D(BRIDGE[row.label].moic as string, row.net ? 'Net TVPI' : 'Gross MOIC')} value={row.moic}>{multiple(row.moic)}</InspectValue>
                          : <Derived name={`${row.label} MOIC`} how={() => bridgeHow(row, multiple(row.moic))}>{multiple(row.moic)}</Derived>}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>
            <section className="da-sec">
              <div className="da-sechead"><h2>Return sources</h2></div>
              <div className="da-gridwrap">
                <table className="da-grid">
                  <thead>
                    <tr><th /><th className="num">$M</th><th className="num">% of profit</th><th className="num">On invested</th></tr>
                  </thead>
                  <tbody>
                    {model.sources.map((row, index) => (
                      <tr key={row.label} className={index === model.sources.length - 1 ? 'net' : ''}>
                        <td>{row.label}</td>
                        <td className="num">{SOURCES[row.label]
                          ? <InspectValue bind={D(SOURCES[row.label], row.label)} value={row.amount}>{money(row.amount)}</InspectValue>
                          : <Derived name={row.label} how={() => sourceHow(row, money(row.amount))}>{money(row.amount)}</Derived>}</td>
                        <td className="num">{row.shareOfProfit == null ? '—' : <Derived name={`${row.label} share of profit`} how={() => sourceHow(row, `${Math.round((row.shareOfProfit as number) * 100)}%`)}>{`${Math.round(row.shareOfProfit * 100)}%`}</Derived>}</td>
                        <td className="num"><Derived name={`${row.label} on invested`} how={() => sourceHow(row, pct(row.onInvested, 2))}>{pct(row.onInvested, 2)}</Derived></td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>
          </div>

          <section className="da-sec">
            <div className="da-sechead"><h2>Private credit KPIs</h2></div>
            <div className="da-cards">
              <article className="da-card">
                <h3>Returns</h3>
                <dl>
                  <dt>Gross TVPI</dt><dd><InspectValue bind={D('DEAL_GROSS_MOIC', 'Gross TVPI')} value={model.grossMoic}>{multiple(model.grossMoic)}</InspectValue></dd>
                  <dt>Net TVPI</dt><dd><InspectValue bind={D('DEAL_NET_MOIC', 'Net TVPI')} value={model.netMoic}>{multiple(model.netMoic)}</InspectValue></dd>
                  <dt>DPI (gross)</dt><dd><InspectValue bind={D('DEAL_DPI', 'DPI')} value={model.dpi}>{multiple(model.dpi)}</InspectValue></dd>
                  <dt>RVPI (gross)</dt><dd><InspectValue bind={D('DEAL_RVPI', 'RVPI')} value={model.rvpi}>{multiple(model.rvpi)}</InspectValue></dd>
                  <dt>Gross IRR</dt><dd><InspectValue bind={D('DEAL_GROSS_IRR', 'Gross IRR')} value={model.grossIrr}>{pct(model.grossIrr)}</InspectValue></dd>
                  <dt>Net IRR</dt><dd><InspectValue bind={D('DEAL_NET_IRR', 'Net IRR')} value={model.netIrr}>{pct(model.netIrr)}</InspectValue></dd>
                </dl>
              </article>
              <article className="da-card">
                <h3>Yield and income</h3>
                <dl>
                  <dt>Weighted cash coupon</dt><dd><InspectValue bind={D('DEAL_WEIGHTED_COUPON', 'Weighted Cash Coupon')} value={model.weightedCoupon}>{pct(model.weightedCoupon, 2)}</InspectValue></dd>
                  <dt>Weighted spread over SOFR</dt><dd><InspectValue bind={D('DEAL_WEIGHTED_SPREAD', 'Weighted Spread')} value={model.weightedSpread}>{pct(model.weightedSpread, 2)}</InspectValue></dd>
                  <dt>Current cash yield</dt><dd><InspectValue bind={D('DEAL_CASH_YIELD', 'Current Cash Yield')} value={model.cashYield}>{pct(model.cashYield, 2)}</InspectValue></dd>
                  <dt>All-in yield</dt><dd><InspectValue bind={D('DEAL_ALL_IN_YIELD', 'All-in Yield')} value={model.allInYield}>{pct(model.allInYield, 2)}</InspectValue></dd>
                  <dt>PIK share of income</dt><dd><InspectValue bind={D('DEAL_PIK_INCOME_SHARE', 'PIK Share of Income')} value={model.pikShare}>{pct(model.pikShare, 0)}</InspectValue></dd>
                  <dt>OID</dt><dd><InspectValue bind={attrBind(dealId, 'DEAL', 'DEAL_OID_PRICE', 'OID Price')} value={oid}>{amountOf(oid) ? amountOf(oid).toFixed(1) : '—'}</InspectValue></dd>
                </dl>
              </article>
              <article className="da-card">
                <h3>Credit quality</h3>
                <dl>
                  <dt>Total leverage (funded)</dt><dd><InspectValue bind={attrBind(dealId, 'DEAL', 'DEAL_LEVERAGE_SENIOR', 'Senior Leverage')} value={fundedLeverage}>{fundedLeverage == null ? '—' : `${fundedLeverage.toFixed(1)}x`}</InspectValue></dd>
                  <dt>Interest coverage</dt><dd><InspectValue bind={D('DEAL_INTEREST_COVERAGE', 'Interest Coverage')} value={model.coverage}>{model.coverage == null ? '—' : `${model.coverage.toFixed(1)}x`}</InspectValue></dd>
                  <dt>Internal rating</dt><dd><InspectValue bind={attrBind(dealId, 'DEAL', 'SERVICING_RATING', 'Internal Rating')} value={rating}>{rating || '—'}</InspectValue></dd>
                  <dt>Mark</dt><dd><InspectValue bind={attrBind(dealId, 'DEAL', 'SERVICING_MARK', 'Mark')} value={mark}>{mark == null ? '—' : mark.toFixed(1)}</InspectValue></dd>
                  <dt>Weighted average life</dt><dd><InspectValue bind={D('DEAL_WAL_YEARS', 'Weighted Average Life')} value={model.walYears}>{model.walYears == null ? '—' : `${model.walYears.toFixed(1)} yrs`}</InspectValue></dd>
                  <dt>Realised losses / non-accruals</dt><dd><InspectValue bind={attrBind(dealId, 'DEAL', 'SERVICING_REALIZED_LOSS', 'Realised Loss')} value={loss}>{millions(loss)}</InspectValue> / <InspectValue bind={attrBind(dealId, 'DEAL', 'SERVICING_NON_ACCRUAL', 'Non-accrual')} value={String(nonAccrual)}>{nonAccrual ? 'non-accrual' : 'none'}</InspectValue></dd>
                </dl>
              </article>
            </div>
          </section>
        </>
      )}
    </div>
  );
}

function ProfitChart({ points }: { points: Array<{ date: string; gross: number; net: number }> }) {
  if (points.length < 2) return null;
  const width = 760;
  const height = 240;
  const pad = { l: 44, r: 16, t: 16, b: 32 };
  const max = Math.max(...points.map((point) => Math.max(point.gross, point.net)), 1);
  const top = max / 1_000_000;
  const mid = top / 2;
  const x = (index: number) => pad.l + (index / (points.length - 1)) * (width - pad.l - pad.r);
  const y = (value: number) => pad.t + (1 - value / 1_000_000 / top) * (height - pad.t - pad.b);
  const path = (key: 'gross' | 'net') => points.map((point, index) => `${index === 0 ? 'M' : 'L'}${x(index).toFixed(1)},${y(point[key]).toFixed(1)}`).join(' ');
  const ticks = [0, Math.floor(points.length / 2), points.length - 1];
  return (
    <div className="da-chart">
      <div className="da-legend">
        <span><i className="gross" /> Gross profit</span>
        <span><i className="net" /> Net profit</span>
      </div>
      <svg viewBox={`0 0 ${width} ${height}`} role="img" aria-label="Cumulative gross and net profit">
        {[0, mid, top].map((tick) => (
          <g key={tick}>
            <line x1={pad.l} x2={width - pad.r} y1={y(tick * 1_000_000)} y2={y(tick * 1_000_000)} stroke="#d5dde6" />
            <text x={pad.l - 8} y={y(tick * 1_000_000) + 4} textAnchor="end" fill="#5c6b7a" fontSize="12">{tick.toFixed(1)}</text>
          </g>
        ))}
        <path d={path('gross')} fill="none" stroke="#0b5d73" strokeWidth="2.5" />
        <path d={path('net')} fill="none" stroke="#b85c74" strokeWidth="2.5" strokeDasharray="6 5" />
        {ticks.map((index) => (
          <text key={index} x={x(index)} y={height - 8} textAnchor={index === 0 ? 'start' : index === points.length - 1 ? 'end' : 'middle'} fill="#5c6b7a" fontSize="12">
            {monthName(points[index].date)}
          </text>
        ))}
      </svg>
    </div>
  );
}

'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { graphqlQuery } from '@/lib/graphql';
import { attributeText } from '@/lib/experience';
import { domainHref } from '@/lib/domain-routes';
import { attrBind, InspectValue } from '@/components/detail/InspectValue';
import { Derived, type Derivation } from '@/components/detail/DerivedValue';
import { useSurfaceDates } from '@/components/certification/CertificationScope';
import { usePublishTab } from '@/lib/view-context';
import { addMonths, heldShare, monthKey, projectSchedule, spreadFromPricing, type ScheduleDraw, type ScheduleMonth } from '@/lib/servicing-schedule';
import { useLatestRequest } from '@/lib/use-latest-request';

/** What the Servicing tab is, for the assistant. The deal page publishes it before the tab has loaded. */
export const SERVICING_TAB = {
  label: 'Servicing',
  purpose: 'How the facility runs after close: terms and coupon, draws on the unfunded commitments, covenants and reporting due.',
};

const COVENANT_TESTS = `
  query DealCovenantTests($dealId: ID!, $asOfDate: Date) {
    dealCovenantTests(dealId: $dealId, asOfDate: $asOfDate) {
      covenantId value house houseName stale manualOverride
      reported { sourceCode value }
    }
  }
`;

interface CovenantReading {
  covenantId: string;
  value: number | null;
  house: number | null;
  houseName: string | null;
  stale: boolean;
  manualOverride: boolean;
  reported: Array<{ sourceCode: string; value: number | null }>;
}

const RATING: Record<string, string> = {
  R1: '1 Exceptional',
  R2: '2 Performing',
  R3: '3 Watch',
  R4: '4 Special mention',
  R5: '5 Default',
};

const DRAW_TYPES = new Set(['DELAYED_DRAW', 'REVOLVER_DRAW']);

const DRAW_STATUS: Record<string, string> = {
  PROJECTED: 'Projected',
  SCHEDULED: 'Scheduled',
  PAID: 'Actual',
};

interface Rel {
  parentEntityId?: string | null;
  childEntityId?: string | null;
  childEntityName?: string | null;
  relationshipCode: string;
}

interface Node {
  id: string;
  entityName: string;
  attributes: Record<string, unknown>;
  parentRelationships?: Rel[];
  childRelationships: Rel[];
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

interface DrawRow {
  id: string;
  date: string;
  purpose: string;
  amount: number;
  share: number;
  status: string;
  trancheId?: string;
  trancheName: string;
}

interface Covenant {
  id: string;
  name: string;
  direction: string;
  level: number;
  current: number;
  unit: string;
  firstTest: string;
}

interface Report {
  id: string;
  name: string;
  due: string;
}

interface Terms {
  indexRate: number;
  undrawnFeeRate: number;
  pikRate: number;
  amortizationRate: number;
  rating: string;
  mark: number;
  markDate: string;
}

const BOOK = `
  query ServicingBook($dealId: ID!, $asOfDate: Date, $knowledgeDate: DateTime) {
    draws: entities(filter: { domainCode: "AMORTIZATION", isActive: true }, pagination: { first: 500 }, asOfDate: $asOfDate, knowledgeDate: $knowledgeDate) {
      edges { node { id entityName attributes parentRelationships { parentEntityId relationshipCode } } }
    }
    covenants: entities(filter: { domainCode: "DEAL_COVENANT", isActive: true, hasChild: { entityId: $dealId, relationshipCode: "COVENANT_DEAL" } }, pagination: { first: 200 }, asOfDate: $asOfDate, knowledgeDate: $knowledgeDate) {
      edges { node { id entityName attributes childRelationships { childEntityId childEntityName relationshipCode } } }
    }
    reports: entities(filter: { domainCode: "REPORTING_OBLIGATION", isActive: true, hasChild: { entityId: $dealId, relationshipCode: "REPORT_DEAL" } }, pagination: { first: 400 }, asOfDate: $asOfDate, knowledgeDate: $knowledgeDate) {
      edges { node { id entityName attributes childRelationships { childEntityId childEntityName relationshipCode } } }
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

function rateOf(raw: unknown): number {
  return amountOf(raw) / 100;
}

function child(node: Node, code: string): Rel | undefined {
  return node.childRelationships.find((rel) => rel.relationshipCode === code);
}

function dayStamp(iso: string): number {
  const [year, month, day] = iso.slice(0, 10).split('-').map(Number);
  return Date.UTC(year || 1970, (month || 1) - 1, day || 1);
}

function formatDay(iso: string, withYear = false): string {
  const stamp = dayStamp(iso);
  return new Date(stamp).toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
    year: withYear ? 'numeric' : undefined,
    timeZone: 'UTC',
  });
}

function millions(amount: number, digits = 1): string {
  const value = amount / 1_000_000;
  return `$${value.toLocaleString('en-US', { minimumFractionDigits: digits, maximumFractionDigits: digits })}M`;
}

function plainMillions(amount: number): string {
  return (amount / 1_000_000).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

function thousands(amount: number | null, blankZero = false): string {
  if (amount == null) return '—';
  const rounded = Math.round(amount / 1000);
  if (blankZero && rounded === 0) return '—';
  const body = Math.abs(rounded).toLocaleString('en-US');
  return rounded < 0 ? `(${body})` : body;
}

function percent(rate: number): string {
  return `${(rate * 100).toFixed(2)}%`;
}

function multiple(value: number): string {
  const textValue = value.toFixed(2).replace(/0+$/, '').replace(/\.$/, '');
  return `${textValue}x`;
}

function cushion(direction: string, level: number, current: number): number {
  if (direction === 'MAX') return level ? (level - current) / level : 0;
  return current ? (current - level) / current : 0;
}

function covenantStatus(direction: string, level: number, current: number): 'Pass' | 'Watch' | 'Breach' {
  const breached = direction === 'MAX' ? current > level : current < level;
  if (breached) return 'Breach';
  return cushion(direction, level, current) < 0.1 ? 'Watch' : 'Pass';
}

function held(rows: BookRow[], trancheId: string): number {
  return rows
    .filter((row) => row.level === 'PORTFOLIO')
    .reduce((sum, row) => sum + (row.cells.find((cell) => cell.trancheId === trancheId)?.amount || 0), 0);
}

export function DealServicing({
  dealId,
  stage,
  closeDate,
  tranches,
  rows,
}: {
  dealId: string;
  stage?: string | null;
  closeDate?: string | null;
  tranches: Tranche[];
  rows: BookRow[];
}) {
  const { asOfDate } = useSurfaceDates();
  const { knowledgeDate } = useSurfaceDates();
  const [drawNodes, setDrawNodes] = useState<Node[]>([]);
  const [covenants, setCovenants] = useState<Covenant[]>([]);
  const [readings, setReadings] = useState<Record<string, CovenantReading>>({});
  const [reports, setReports] = useState<Report[]>([]);
  const [terms, setTerms] = useState<Terms | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [trancheId, setTrancheId] = useState('ALL');

  const latest = useLatestRequest();
  const load = useCallback(async () => {
    const request = latest.begin();
    setLoading(true);
    setError(null);
    const result = await graphqlQuery<{
      draws: { edges: Array<{ node: Node }> };
      covenants: { edges: Array<{ node: Node }> };
      reports: { edges: Array<{ node: Node }> };
      deal: { attributes: Record<string, unknown> } | null;
    }>(BOOK, { dealId, asOfDate, knowledgeDate }, 'network-only', request.signal);
    if (!request.current(result)) return;
    if (result.error?.message) {
      setError(result.error.message);
      setLoading(false);
      return;
    }
    const attributes = result.data?.deal?.attributes || {};
    setTerms({
      indexRate: rateOf(attributes.SERVICING_INDEX_RATE),
      undrawnFeeRate: rateOf(attributes.SERVICING_UNDRAWN_FEE_PCT),
      pikRate: rateOf(attributes.SERVICING_PIK_RATE),
      amortizationRate: rateOf(attributes.SERVICING_AMORTIZATION_PCT),
      rating: text(attributes.SERVICING_RATING),
      mark: amountOf(attributes.SERVICING_MARK),
      markDate: text(attributes.SERVICING_MARK_DATE).slice(0, 10),
    });
    setDrawNodes((result.data?.draws.edges || []).map((edge) => edge.node));
    // Only this deal's covenants and reports: the query reads the ones linked to it.
    setCovenants((result.data?.covenants.edges || [])
      .map((edge) => edge.node)
      .filter((node) => child(node, 'COVENANT_DEAL')?.childEntityId === dealId)
      .map((node): Covenant => ({
        id: node.id,
        name: node.entityName,
        direction: text(node.attributes.COVENANT_DIRECTION),
        level: amountOf(node.attributes.COVENANT_LEVEL),
        current: amountOf(node.attributes.COVENANT_CURRENT),
        unit: text(node.attributes.COVENANT_UNIT),
        firstTest: text(node.attributes.COVENANT_FIRST_TEST).slice(0, 10),
      })));
    setReports((result.data?.reports.edges || [])
      .map((edge) => edge.node)
      .filter((node) => child(node, 'REPORT_DEAL')?.childEntityId === dealId)
      .map((node): Report => ({
        id: node.id,
        name: node.entityName,
        due: text(node.attributes.REPORT_DUE_DATE).slice(0, 10),
      }))
      .sort((a, b) => a.due.localeCompare(b.due)));
    setLoading(false);
  }, [latest, asOfDate, dealId, knowledgeDate]);

  useEffect(() => { void load(); }, [load]);

  // Our share of each draw comes from the grid, so an allocation edit reworks
  // it here without reading the records again.
  const draws = useMemo(() => {
    const trancheBySecurity = new Map(tranches.filter((tranche) => tranche.securityId).map((tranche) => [tranche.securityId as string, tranche]));
    return drawNodes
      .filter((node) => DRAW_TYPES.has(text(node.attributes.AMORT_TYPE)))
      .map((node): DrawRow | null => {
        const securityId = (node.parentRelationships || []).find((rel) => rel.relationshipCode === 'SECURITY_AMORTIZATION')?.parentEntityId;
        const tranche = securityId ? trancheBySecurity.get(securityId) : undefined;
        if (!tranche) return null;
        const facility = amountOf(node.attributes.AMORT_PRINCIPAL_AMOUNT);
        return {
          id: node.id,
          date: text(node.attributes.AMORT_DATE).slice(0, 10),
          purpose: node.entityName,
          amount: facility,
          share: heldShare(facility, tranche.holdPct, tranche.size, held(rows, tranche.id)),
          status: text(node.attributes.AMORT_STATUS) || 'PROJECTED',
          trancheId: tranche.id,
          trancheName: tranche.name,
        };
      })
      .filter((row): row is DrawRow => Boolean(row))
      .sort((a, b) => a.date.localeCompare(b.date));
  }, [drawNodes, rows, tranches]);

  useEffect(() => {
    let live = true;
    void graphqlQuery<{ dealCovenantTests: CovenantReading[] }, { dealId: string; asOfDate?: string }>(
      COVENANT_TESTS,
      { dealId, asOfDate: asOfDate || undefined },
      'network-only',
    ).then((result) => {
      if (!live) return;
      const next: Record<string, CovenantReading> = {};
      for (const reading of result.data?.dealCovenantTests || []) next[reading.covenantId] = reading;
      setReadings(next);
    });
    return () => { live = false; };
  }, [asOfDate, dealId]);

  const debt = useMemo(
    () => tranches.filter((tranche) => !tranche.equityLinked),
    [tranches],
  );
  const selected = trancheId === 'ALL' ? debt : debt.filter((tranche) => tranche.id === trancheId);
  const fundedTranches = selected.filter((tranche) => !tranche.unfunded);
  const unfundedTranches = selected.filter((tranche) => tranche.unfunded);
  const initialFunded = fundedTranches.reduce((sum, tranche) => sum + held(rows, tranche.id), 0);
  const initialUnfunded = unfundedTranches.reduce((sum, tranche) => sum + held(rows, tranche.id), 0);
  const spread = spreadFromPricing((fundedTranches[0] || selected[0])?.pricing);
  const sizedDraws = draws.map((draw) => ({
    ...draw,
    our: draw.share,
  }));
  const viewDraws: ScheduleDraw[] = sizedDraws
    .filter((draw) => !draw.trancheId || selected.some((tranche) => tranche.id === draw.trancheId))
    .map((draw) => ({ date: draw.date, amount: draw.our, trancheId: draw.trancheId || '' }));

  const schedule = useMemo(() => {
    if (!closeDate || !terms) return null;
    return projectSchedule({
      closeDate,
      asOfDate,
      funded: stage === 'CLOSED',
      indexRate: terms.indexRate,
      spread,
      undrawnFeeRate: terms.undrawnFeeRate,
      pikRate: terms.pikRate,
      amortizationRate: terms.amortizationRate,
      initialFunded,
      initialUnfunded,
      amortizeDraws: fundedTranches.length === 0 && unfundedTranches.length > 0,
      draws: viewDraws,
    });
  }, [asOfDate, closeDate, fundedTranches.length, initialFunded, initialUnfunded, spread, stage, terms, unfundedTranches.length, viewDraws]);

  const live = stage === 'CLOSED';
  const fundCount = rows.filter((row) => row.level === 'PORTFOLIO' && debt.some((tranche) => !tranche.unfunded && (row.cells.find((cell) => cell.trancheId === tranche.id)?.amount || 0) > 0)).length;
  const drawnToDate = sizedDraws.filter((draw) => draw.date && draw.date <= asOfDate).reduce((sum, draw) => sum + draw.our, 0);
  const nextPayment = schedule?.payments.find((payment) => payment.date >= asOfDate) || schedule?.payments[0];
  const coupon = (terms?.indexRate || 0) + spread;
  const horizon = closeDate ? addMonths(closeDate, 12) : '';
  const drawsInView = sizedDraws.filter((draw) => draw.date && horizon && draw.date <= horizon);
  const usage = rows
    .filter((row) => row.level === 'PORTFOLIO')
    .map((row) => {
      const funded = debt.filter((tranche) => !tranche.unfunded).reduce((sum, tranche) => sum + (row.cells.find((cell) => cell.trancheId === tranche.id)?.amount || 0), 0);
      const unfunded = debt.filter((tranche) => tranche.unfunded).reduce((sum, tranche) => sum + (row.cells.find((cell) => cell.trancheId === tranche.id)?.amount || 0), 0);
      const share = initialUnfunded > 0 ? unfunded / initialUnfunded : 0;
      const upcoming = drawsInView.reduce((sum, draw) => sum + draw.our, 0) * share;
      return { id: row.fundId, name: row.fundName, funded, unfunded, upcoming, remaining: Math.max(0, unfunded - upcoming) };
    })
    .filter((row) => row.funded > 0 || row.unfunded > 0);

  usePublishTab('servicing', {
    ...SERVICING_TAB,
    howToRead: "Pro forma until the deal funds. funds shows funded and unfunded commitments per fund. draws are scheduled or actual, by status. covenants: calculated is the value under the deal's own definition, certificate is the borrower's reported figure, house is the same borrower under the house standard; status is Pass, Watch (inside a 10% cushion) or Breach.",
    data: {
      terms,
      coupon,
      drawnToDate,
      nextPayment: nextPayment ? { date: nextPayment.date, total: nextPayment.total, interest: nextPayment.interest } : null,
      funds: usage,
      draws: sizedDraws.slice(0, 24).map((draw) => ({
        date: draw.date,
        purpose: draw.purpose,
        amount: draw.amount,
        status: draw.status,
        tranche: draw.trancheName,
      })),
      covenants: covenants.map((row) => {
        const reading = readings[row.id];
        const certificate = reading?.reported.find((item) => item.sourceCode !== 'MANUAL');
        return {
          name: row.name,
          direction: row.direction,
          level: row.level,
          calculated: row.current,
          unit: row.unit,
          firstTest: row.firstTest || null,
          status: covenantStatus(row.direction, row.level, row.current),
          cushion: Math.round(cushion(row.direction, row.level, row.current) * 100) / 100,
          certificate: certificate?.value ?? null,
          house: reading?.house ?? null,
          houseDefinition: reading?.houseName ?? null,
          needsRecalculating: Boolean(reading?.stale),
          manualOverride: Boolean(reading?.manualOverride),
        };
      }),
      reports: reports.map((row) => ({ name: row.name, due: row.due })),
    },
  });

  const trancheRows = (list: typeof debt) => list.map((tranche) => ({
    label: tranche.name,
    value: millions(rows.filter((row) => row.level === 'PORTFOLIO').reduce((sum, row) => sum + (row.cells.find((cell) => cell.trancheId === tranche.id)?.amount || 0), 0)),
  }));
  const paymentHow = (payment: { date: string; interest: number; fees: number; amortization: number; total: number; pik: number; projected: boolean }, what: string, value: string): Derivation => ({
    title: `${what}, ${formatDay(payment.date, true)}`,
    value,
    formula: `The quarter's monthly roll-forward, added up to the payment date: cash interest on the drawn balance at the index rate plus spread, the undrawn fee on undrawn commitments, and scheduled amortization. Total receipts is all three. ${payment.projected ? 'Projected.' : 'Actual.'}`,
    rows: [
      { label: 'Interest', value: plainMillions(payment.interest) },
      { label: 'Fees', value: plainMillions(payment.fees) },
      { label: 'Amortization', value: plainMillions(payment.amortization) },
      { label: 'PIK accrued', value: plainMillions(payment.pik) },
    ],
  });
  const usageHow = (row: (typeof usage)[number], what: string, value: string): Derivation => ({
    title: `${row.name}, ${what}`,
    value,
    formula: `Funded is the fund's allocation in the funded tranches; unfunded its allocation in the delayed draw and revolving tranches. Draws in 12 months are the scheduled draws in the first year after close, times the fund's share of the unfunded commitment. Undrawn after is unfunded less those draws.`,
    rows: [
      { label: 'Funded at close', value: plainMillions(row.funded) },
      { label: 'Unfunded commitment', value: plainMillions(row.unfunded) },
      { label: 'Draws in 12 months', value: plainMillions(row.upcoming) },
    ],
  });

  return (
    <div className="da">
      <section className="da-sec">
        <div className="da-sechead">
          <h2>Servicing</h2>
          <p>{live ? 'Funded' : 'Pro forma until funded'}</p>
        </div>
        <div className="da-ribbon" style={{ marginTop: 12 }}>
          <div className="da-facts five">
            <div className="da-fact">
              <span>Funded at close</span>
              <strong><Derived name="Funded at close" how={() => ({ title: 'Funded at close', value: millions(initialFunded), formula: `Our funds' allocation in every funded debt tranche, added up.`, rows: trancheRows(fundedTranches) })}>{millions(initialFunded)}</Derived></strong>
              <small>{fundCount ? `Across ${fundCount} fund${fundCount === 1 ? '' : 's'}` : '—'}</small>
            </div>
            <div className="da-fact">
              <span>Unfunded commitments</span>
              <strong><Derived name="Unfunded commitments" how={() => ({ title: 'Unfunded commitments', value: millions(initialUnfunded), formula: `Our funds' allocation in every delayed draw and revolving tranche, added up.`, rows: trancheRows(unfundedTranches) })}>{millions(initialUnfunded)}</Derived></strong>
              <small><Derived name="Drawn to date" how={() => ({ title: 'Drawn to date', value: millions(drawnToDate), formula: `Our share of every draw dated on or before ${formatDay(asOfDate, true)}.`, rows: sizedDraws.filter((draw) => draw.date && draw.date <= asOfDate).map((draw) => ({ label: draw.purpose, sub: draw.date ? formatDay(draw.date, true) : undefined, value: plainMillions(draw.our) })) })}>{millions(drawnToDate)}</Derived> drawn to date</small>
            </div>
            <div className="da-fact">
              <span>Next payment</span>
              <strong>{nextPayment ? formatDay(nextPayment.date) : '—'}</strong>
              <small>{nextPayment ? <><Derived name="Next payment" how={() => paymentHow(nextPayment, 'Next payment', millions(nextPayment.total))}>{millions(nextPayment.total)}</Derived> receipts</> : '—'}</small>
            </div>
            <div className="da-fact">
              <span>Cash coupon</span>
              <strong>{terms ? <Derived name="Cash coupon" how={() => ({ title: 'Cash coupon', value: percent(coupon), formula: 'The index rate plus the spread, weighted by our allocation in the funded debt tranches.', rows: [{ label: 'Index rate', value: percent(terms.indexRate) }, { label: 'Spread', value: percent(spread) }] })}>{percent(coupon)}</Derived> : '—'}</strong>
              <small>Weighted, funded debt</small>
            </div>
            <div className="da-fact">
              <span>Internal rating</span>
              <strong><InspectValue bind={attrBind(dealId, 'DEAL', 'SERVICING_RATING', 'Internal Rating')} value={terms?.rating}>{terms?.rating ? (RATING[terms.rating] || terms.rating) : '—'}</InspectValue></strong>
              <small>{terms?.mark ? `Mark ${terms.mark.toFixed(1)}${terms.markDate ? `, valued ${formatDay(terms.markDate)}` : ''}` : '—'}</small>
            </div>
          </div>
        </div>
      </section>

      {error && <div className="xp-error">{error}</div>}
      {loading && <div className="xp-empty">Loading servicing…</div>}
      {!loading && !closeDate && <div className="xp-empty">This deal has no target close date, so there is no servicing schedule.</div>}

      {schedule && (
        <section className="da-sec">
          <div className="da-sechead">
            <h2>Cash flow roll-forward</h2>
            <p>Monthly from close. Actuals are shaded, and projections start after the dashed line. Negative cash flow is cash out to the borrower.</p>
          </div>
          <div className="da-tabs" role="tablist" aria-label="Tranche" style={{ marginTop: 8 }}>
            <button type="button" className={trancheId === 'ALL' ? 'on' : ''} onClick={() => setTrancheId('ALL')}>All tranches</button>
            {debt.map((tranche) => (
              <button key={tranche.id} type="button" className={trancheId === tranche.id ? 'on' : ''} onClick={() => setTrancheId(tranche.id)}>
                {tranche.name}
              </button>
            ))}
          </div>
          <RollForward months={schedule.months} showPik={(terms?.pikRate || 0) > 0} />
        </section>
      )}

      {schedule && schedule.payments.length > 0 && (
        <section className="da-sec">
          <div className="da-sechead"><h2>Quarterly payment schedule</h2></div>
          <div className="da-gridwrap">
            <table className="da-grid">
              <thead>
                <tr>
                  <th>Payment date</th>
                  <th className="num">Interest</th>
                  <th className="num">Fees</th>
                  <th className="num">Amortization</th>
                  <th className="num">Total receipts</th>
                  <th className="num">PIK accrued</th>
                  <th>Status</th>
                </tr>
              </thead>
              <tbody>
                {schedule.payments.map((payment) => (
                  <tr key={payment.date}>
                    <td>{formatDay(payment.date, true)}</td>
                    <td className="num"><Derived name="Interest" how={() => paymentHow(payment, 'Interest', plainMillions(payment.interest))}>{plainMillions(payment.interest)}</Derived></td>
                    <td className="num"><Derived name="Fees" how={() => paymentHow(payment, 'Fees', plainMillions(payment.fees))}>{plainMillions(payment.fees)}</Derived></td>
                    <td className="num"><Derived name="Amortization" how={() => paymentHow(payment, 'Amortization', plainMillions(payment.amortization))}>{plainMillions(payment.amortization)}</Derived></td>
                    <td className="num"><b><Derived name="Total receipts" how={() => paymentHow(payment, 'Total receipts', plainMillions(payment.total))}>{plainMillions(payment.total)}</Derived></b></td>
                    <td className="num">{payment.pik ? <Derived name="PIK accrued" how={() => paymentHow(payment, 'PIK accrued', plainMillions(payment.pik))}>{plainMillions(payment.pik)}</Derived> : '—'}</td>
                    <td><span className={payment.projected ? 'da-st na' : 'da-st ok'}>{payment.projected ? 'Projected' : 'Actual'}</span></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}

      {sizedDraws.length > 0 && (
        <section className="da-sec">
          <div className="da-sechead">
            <h2>Expected draws</h2>
            <p>Our hold of each facility draw on the security.</p>
          </div>
          <div className="da-gridwrap">
            <table className="da-grid">
              <thead>
                <tr>
                  <th>Date</th>
                  <th>Tranche</th>
                  <th>Purpose</th>
                  <th className="num">Our share ($M)</th>
                  <th>Status</th>
                </tr>
              </thead>
              <tbody>
                {sizedDraws.map((draw) => (
                  <tr key={draw.id}>
                    <td><InspectValue bind={attrBind(draw.id, 'AMORTIZATION', 'AMORT_DATE', 'Draw Date', draw.purpose)} value={draw.date}>{draw.date ? formatDay(draw.date, true) : '—'}</InspectValue></td>
                    <td>{draw.trancheId ? <Link href={`${domainHref('DEAL_TRANCHE')}/${draw.trancheId}`}>{draw.trancheName}</Link> : draw.trancheName}</td>
                    <td><Link href={`${domainHref('AMORTIZATION')}/${draw.id}`}>{draw.purpose}</Link></td>
                    <td className="num"><Derived name="Our share" how={() => ({
                      title: `${draw.purpose}, our share`, value: plainMillions(draw.our),
                      formula: 'The draw amount times our hold of the tranche it draws on.',
                      rows: [
                        { label: 'Draw amount', value: plainMillions(draw.amount), bind: attrBind(draw.id, 'AMORTIZATION', 'AMORT_PRINCIPAL_AMOUNT', 'Principal Amount', draw.purpose) },
                        { label: 'Our share', value: plainMillions(draw.our) },
                      ],
                    })}>{plainMillions(draw.our)}</Derived></td>
                    <td><span className={draw.status === 'PAID' ? 'da-st ok' : 'da-st na'}><InspectValue bind={attrBind(draw.id, 'AMORTIZATION', 'AMORT_STATUS', 'Draw Status', draw.purpose)} value={draw.status}>{DRAW_STATUS[draw.status] || draw.status}</InspectValue></span></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}

      {usage.length > 0 && (
        <section className="da-sec">
          <div className="da-sechead"><h2>Commitment usage by fund</h2></div>
          <div className="da-gridwrap">
            <table className="da-grid">
              <thead>
                <tr>
                  <th>Portfolio</th>
                  <th className="num">Funded at close</th>
                  <th className="num">Unfunded commitment</th>
                  <th className="num">Draws in 12 months</th>
                  <th className="num">Undrawn after</th>
                </tr>
              </thead>
              <tbody>
                {usage.map((row) => (
                  <tr key={row.id}>
                    <td><Link href={`${domainHref('FUND')}/${row.id}`}>{row.name}</Link></td>
                    <td className="num"><Derived name="Funded at close" how={() => usageHow(row, 'funded at close', plainMillions(row.funded))}>{plainMillions(row.funded)}</Derived></td>
                    <td className="num"><Derived name="Unfunded commitment" how={() => usageHow(row, 'unfunded commitment', plainMillions(row.unfunded))}>{plainMillions(row.unfunded)}</Derived></td>
                    <td className="num"><Derived name="Draws in 12 months" how={() => usageHow(row, 'draws in 12 months', plainMillions(row.upcoming))}>{plainMillions(row.upcoming)}</Derived></td>
                    <td className="num"><Derived name="Undrawn after" how={() => usageHow(row, 'undrawn after', plainMillions(row.remaining))}>{plainMillions(row.remaining)}</Derived></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}

      {(covenants.length > 0 || reports.length > 0) && (
        <section className="da-sec">
          <div className="da-sechead"><h2>Covenants and reporting</h2></div>
          <div className="cv-stack">
            {covenants.length > 0 && (
              <div className="da-gridwrap">
                <table className="da-grid" style={{ minWidth: 0 }}>
                  <thead>
                    <tr>
                      <th>Covenant</th>
                      <th className="num">Level</th>
                      <th className="num">Calculated</th>
                      <th className="num">Certificate</th>
                      <th className="num">House</th>
                      <th className="num">Cushion</th>
                      <th>Status</th>
                    </tr>
                  </thead>
                  <tbody>
                    {covenants.map((row) => {
                      const status = covenantStatus(row.direction, row.level, row.current);
                      const format = row.unit === 'CURRENCY' ? (value: number) => millions(value) : multiple;
                      const reading = readings[row.id];
                      const certificate = reading?.reported.find((item) => item.sourceCode !== 'MANUAL');
                      return (
                        <tr key={row.id}>
                          <td>
                            <Link href={`/experiences/COVENANT_WORKSPACE/${row.id}`}>{row.name}</Link>
                            {row.firstTest && <small>First test {formatDay(row.firstTest, true)}</small>}
                          </td>
                          <td className="num"><InspectValue bind={attrBind(row.id, 'DEAL_COVENANT', 'COVENANT_LEVEL', 'Covenant Level', row.name)} value={row.level}>{format(row.level)}</InspectValue></td>
                          <td className="num"><InspectValue bind={attrBind(row.id, 'DEAL_COVENANT', 'COVENANT_CURRENT', 'Calculated', row.name)} value={row.current}>{format(row.current)}</InspectValue>{reading?.stale && <small>Needs recalculating</small>}{reading?.manualOverride && <small>Manual override</small>}</td>
                          <td className="num">{certificate?.value != null ? <Derived name="Certificate" how={() => ({ title: `${row.name}, certificate`, value: format(certificate.value as number), formula: 'The figure the borrower reported on its compliance certificate.', rows: [{ label: 'Calculated', value: format(row.current), bind: attrBind(row.id, 'DEAL_COVENANT', 'COVENANT_CURRENT', 'Calculated', row.name) }] })}>{format(certificate.value)}</Derived> : '—'}{certificate?.value != null && reading?.value != null && Math.abs(certificate.value - reading.value) >= (row.unit === 'CURRENCY' ? 1000 : 0.005) && <small className="cv-capped">Differs</small>}</td>
                          <td className="num" title={reading?.houseName || undefined}>{reading?.house != null ? <Derived name="House" how={() => ({ title: `${row.name}, house standard`, value: format(reading.house as number), formula: `The same borrower measured under the house definition${reading.houseName ? `, ${reading.houseName}` : ''}.` })}>{format(reading.house)}</Derived> : '—'}</td>
                          <td className="num"><Derived name="Cushion" how={() => ({
                            title: `${row.name}, cushion`, value: `${Math.round(cushion(row.direction, row.level, row.current) * 100)}%`,
                            formula: 'How far the calculated figure is from the covenant level, as a share of the level. Under 10% is Watch.',
                            rows: [
                              { label: 'Level', value: format(row.level), bind: attrBind(row.id, 'DEAL_COVENANT', 'COVENANT_LEVEL', 'Covenant Level', row.name) },
                              { label: 'Calculated', value: format(row.current), bind: attrBind(row.id, 'DEAL_COVENANT', 'COVENANT_CURRENT', 'Calculated', row.name) },
                            ],
                          })}>{Math.round(cushion(row.direction, row.level, row.current) * 100)}%</Derived></td>
                          <td><span className={status === 'Pass' ? 'da-st ok' : status === 'Watch' ? 'da-st near' : 'da-st breach'}>{status}</span></td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
            {reports.length > 0 && (
              <div className="da-gridwrap">
                <table className="da-grid" style={{ minWidth: 0 }}>
                  <thead>
                    <tr>
                      <th>Reporting due</th>
                      <th>Date</th>
                    </tr>
                  </thead>
                  <tbody>
                    {reports.map((row) => (
                      <tr key={row.id}>
                        <td><Link href={`${domainHref('REPORTING_OBLIGATION')}/${row.id}`}>{row.name}</Link></td>
                        <td><InspectValue bind={attrBind(row.id, 'REPORTING_OBLIGATION', 'REPORT_DUE_DATE', 'Due Date', row.name)} value={row.due}>{row.due ? formatDay(row.due, true) : '—'}</InspectValue></td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </section>
      )}
    </div>
  );
}

function RollForward({ months, showPik }: { months: ScheduleMonth[]; showPik: boolean }) {
  const lines: Array<{ label: string; band?: string; pick: (month: ScheduleMonth) => string; strong?: boolean; how?: string }> = [
    { label: 'Commitment amount', how: `Our hold of the facility: funded plus unfunded commitments, less what has been repaid.`, pick: (month) => thousands(month.commitment) },
    { label: 'Opening balance', how: `Last month's closing balance.`, pick: (month) => thousands(month.opening), strong: true },
    { label: 'Undrawn commitment', how: `The commitment less the drawn balance.`, pick: (month) => thousands(month.undrawn) },
    { label: 'Principal drawdown', how: `Our share of draws dated in the month.`, pick: (month) => thousands(month.drawdown, true) },
    { label: 'Principal repayment', how: `Scheduled amortization paid in the month.`, pick: (month) => thousands(month.repayment, true) },
    { label: 'Cash', band: 'Cash', pick: () => '' },
    { label: 'Index rate', how: `The base rate assumed for the month.`, pick: (month) => percent(month.indexRate) },
    { label: 'Cash spread', how: `The tranche's cash spread over the index.`, pick: (month) => percent(month.spread) },
    { label: 'Total cash coupon', how: `Index rate plus cash spread.`, pick: (month) => percent(month.coupon) },
    { label: 'Cash interest', how: `Opening balance times the cash coupon, for one month.`, pick: (month) => thousands(month.cashInterest, true) },
    { label: 'Undrawn fee', how: `Undrawn commitment times the undrawn fee rate, for one month.`, pick: (month) => thousands(month.undrawnFee, true) },
    { label: 'Accrued cash', how: `Cash interest and fees accrued since the last payment.`, pick: (month) => thousands(month.accruedCash, true) },
    { label: 'Paid cash', how: `Accrued cash paid on a payment month.`, pick: (month) => thousands(month.paidCash, true), strong: true },
    { label: 'PIK', band: 'PIK', pick: () => '' },
    { label: 'PIK coupon', how: `The tranche's PIK rate.`, pick: (month) => (showPik ? percent(month.pikRate) : '—') },
    { label: 'PIK interest', how: `Opening balance times the PIK rate, for one month.`, pick: (month) => thousands(showPik ? month.pikInterest : 0, true) },
    { label: 'Accrued PIK interest', how: `PIK interest accrued since the last payment.`, pick: (month) => thousands(showPik ? month.accruedPik : null, true) },
    { label: 'Capitalised PIK', how: `Accrued PIK added to principal on a payment month.`, pick: (month) => thousands(showPik ? month.capitalisedPik : 0, true) },
    { label: 'PIK payment', how: `PIK paid in cash rather than capitalised.`, pick: (month) => thousands(showPik ? month.pikPayment : 0, true) },
    { label: 'Closing balance', how: `Opening balance plus drawdowns and capitalised PIK, less repayments.`, pick: (month) => thousands(month.closing), strong: true },
    { label: 'Cash flow', how: `Cash received less cash drawn by the borrower in the month. Negative is cash out to the borrower.`, pick: (month) => thousands(month.cashFlow, true), strong: true },
    { label: 'Cumulative cash flow', how: `Every month's cash flow through this one, added up.`, pick: (month) => thousands(month.cumulative), strong: true },
  ];

  return (
    <div className="da-gridwrap">
      <table className="da-grid da-roll">
        <thead>
          <tr>
            <th>$ thousands</th>
            {months.map((month) => (
              <th key={month.key} className={`num${month.forecastStart ? ' cut' : ''}${month.actual ? ' actual' : ''}`}>{month.label}</th>
            ))}
          </tr>
          <tr>
            <th>Actual or forecast</th>
            {months.map((month) => (
              <th key={month.key} className={`num${month.forecastStart ? ' cut' : ''}${month.actual ? ' actual' : ''}`}>{month.actual ? 'Actual' : 'Forecast'}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {lines.map((line) => (
            line.band ? (
              <tr key={line.band} className="band">
                <td colSpan={months.length + 1}>{line.band}</td>
              </tr>
            ) : (
              <tr key={line.label}>
                <td>{line.strong ? <b>{line.label}</b> : line.label}</td>
                {months.map((month) => (
                  <td key={month.key} className={`num${month.forecastStart ? ' cut' : ''}${month.actual ? ' actual' : ''}`}>
                    <Derived name={line.label} how={() => ({
                      title: `${line.label}, ${month.label}`,
                      value: line.pick(month),
                      formula: `${line.how || line.label} ${month.actual ? 'Actual.' : 'Forecast.'} In $ thousands.`,
                      rows: [
                        { label: 'Opening balance', value: thousands(month.opening) },
                        { label: 'Drawdown', value: thousands(month.drawdown, true) },
                        { label: 'Repayment', value: thousands(month.repayment, true) },
                        { label: 'Cash coupon', value: percent(month.coupon) },
                        { label: 'Closing balance', value: thousands(month.closing) },
                      ],
                    })}>{line.strong ? <b>{line.pick(month)}</b> : line.pick(month)}</Derived>
                  </td>
                ))}
              </tr>
            )
          ))}
        </tbody>
      </table>
    </div>
  );
}

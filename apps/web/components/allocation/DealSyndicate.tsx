'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { graphqlQuery } from '@/lib/graphql';
import { attributeText } from '@/lib/experience';
import { domainHref } from '@/lib/domain-routes';
import { attrBind, InspectValue } from '@/components/detail/InspectValue';
import { useSurfaceDates } from '@/components/certification/CertificationScope';
import { usePublishTab } from '@/lib/view-context';
import { useLatestRequest } from '@/lib/use-latest-request';
import { Derived, type Derivation } from '@/components/detail/DerivedValue';

/** What the Syndicate tab is, for the assistant. The deal page publishes it before the tab has loaded. */
export const SYNDICATE_TAB = {
  label: 'Syndicate',
  purpose: 'Who holds the facility: our hold, outside lenders and orders, and how much is still to place.',
};

const ROLE: Record<string, string> = {
  PARTICIPANT: 'Participant',
  ADMINISTRATIVE_AGENT: 'Administrative agent',
  LEAD_ARRANGER: 'Lead arranger',
  JOINT_LEAD: 'Joint lead',
};

const LENDER_TYPE: Record<string, string> = {
  BANK: 'Bank',
  INSURANCE: 'Insurance',
  CREDIT_FUND: 'Credit fund',
};

const ASSIGNMENT: Record<string, string> = {
  NOT_ISSUED: 'Not issued',
  ISSUED: 'Issued',
  PARTIALLY_SIGNED: 'Partially signed',
  EXECUTED: 'Executed',
};

const STATUS: Record<string, string> = {
  NOT_LAUNCHED: 'Not launched',
  LAUNCHED: 'Launched',
  ALLOCATED: 'Allocated',
  CLOSED: 'Closed',
};

const SHORT: Record<string, string> = {
  LOAN: 'Term Loan',
  DELAYED_DRAW_TERM_LOAN: 'DDTL',
  REVOLVING_CREDIT: 'Revolver',
  SECOND_LIEN_LOAN: '2nd lien',
  MEZZANINE: 'Mezzanine',
  WARRANT: 'Warrant',
  PREFERRED_EQUITY: 'Preferred',
};

const COLOR: Record<string, string> = {
  LOAN: '#0B5D73',
  DELAYED_DRAW_TERM_LOAN: '#4A84AE',
  REVOLVING_CREDIT: '#2F8F7A',
  SECOND_LIEN_LOAN: '#5663B4',
  MEZZANINE: '#B5517A',
  WARRANT: '#7452A6',
  PREFERRED_EQUITY: '#9A5B2E',
};

interface Rel {
  childEntityId: string;
  childEntityName: string;
  relationshipCode: string;
}

interface Node {
  id: string;
  entityName: string;
  attributes: Record<string, unknown>;
  childRelationships: Rel[];
}

interface Tranche {
  id: string;
  name: string;
  label?: string | null;
  size: number;
  instrumentType: string;
  equityLinked?: boolean | null;
  securityId?: string | null;
  rank?: number | null;
}

interface BookRow {
  fundId: string;
  fundName: string;
  level: string;
  cells: Array<{ trancheId: string; amount: number }>;
}

interface Seat {
  id: string;
  name: string;
  house: boolean;
  role: string;
  order: number;
  documents: string;
  lenderId?: string;
  lenderType: string;
  funds: Array<{ id: string; name: string }>;
}

interface Order {
  id: string;
  seatId: string;
  trancheId: string;
  ordered: number;
  allocated: number;
}

const BOOK = `
  query SyndicateBook($dealId: ID!, $asOfDate: Date, $knowledgeDate: DateTime) {
    seats: entities(filter: { domainCode: "SYNDICATE_SEAT", isActive: true, hasChild: { entityId: $dealId, relationshipCode: "SEAT_DEAL" } }, pagination: { first: 500 }, asOfDate: $asOfDate, knowledgeDate: $knowledgeDate) {
      edges { node { id entityName attributes childRelationships { childEntityId childEntityName relationshipCode } } }
    }
    orders: entities(filter: { domainCode: "SYNDICATE_ORDER", isActive: true }, pagination: { first: 1000 }, asOfDate: $asOfDate, knowledgeDate: $knowledgeDate) {
      edges { node { id entityName attributes childRelationships { childEntityId childEntityName relationshipCode } } }
    }
    lenders: entities(filter: { domainCode: "LENDER", isActive: true }, pagination: { first: 200 }, asOfDate: $asOfDate, knowledgeDate: $knowledgeDate) {
      edges { node { id entityName attributes childRelationships { childEntityId childEntityName relationshipCode } } }
    }
    deal: entity(id: $dealId, asOfDate: $asOfDate, knowledgeDate: $knowledgeDate) { attributes }
  }
`;

function named(raw: unknown, labels: Record<string, string>): string {
  const text = attributeText(raw).trim();
  return labels[text] || text;
}

function amountOf(raw: unknown): number {
  const value = Number(attributeText(raw).replace(/[$,]/g, ''));
  return Number.isFinite(value) ? value : 0;
}

function isHouse(raw: unknown): boolean {
  const text = attributeText(raw).trim().toLowerCase();
  return text === 'true' || text === 't' || text === '1' || text === 'yes';
}

function child(node: Node, code: string): Rel | undefined {
  return node.childRelationships.find((rel) => rel.relationshipCode === code);
}

function children(node: Node, code: string): Rel[] {
  return node.childRelationships.filter((rel) => rel.relationshipCode === code);
}

function millions(amount: number): string {
  const value = amount / 1_000_000;
  return `$${value.toLocaleString('en-US', { minimumFractionDigits: 1, maximumFractionDigits: 1 })}M`;
}

function plain(amount: number): string {
  return (amount / 1_000_000).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

function times(order: number, facility: number): string {
  if (!facility) return '—';
  return `${(order / facility).toFixed(2)}x`;
}

function shortName(name: string): string {
  return name.split(/[\s:]/)[0] || name;
}

export function DealSyndicate({
  dealId,
  stage,
  tranches,
  rows,
}: {
  dealId: string;
  stage?: string | null;
  tranches: Tranche[];
  rows: BookRow[];
}) {
  const { asOfDate } = useSurfaceDates();
  const { knowledgeDate } = useSurfaceDates();
  const [seats, setSeats] = useState<Seat[]>([]);
  const [orders, setOrders] = useState<Order[]>([]);
  const [status, setStatus] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const latest = useLatestRequest();
  const load = useCallback(async () => {
    const request = latest.begin();
    setLoading(true);
    setError(null);
    const result = await graphqlQuery<{
      seats: { edges: Array<{ node: Node }> };
      orders: { edges: Array<{ node: Node }> };
      lenders: { edges: Array<{ node: Node }> };
      deal: { attributes: Record<string, unknown> } | null;
    }>(BOOK, { dealId, asOfDate, knowledgeDate }, 'network-only', request.signal);
    if (!request.current(result)) return;
    if (result.error?.message) {
      setError(result.error.message);
      setLoading(false);
      return;
    }
    const lenders = new Map((result.data?.lenders.edges || []).map((edge) => [edge.node.id, edge.node]));
    const seatNodes = (result.data?.seats.edges || [])
      .map((edge) => edge.node)
      .filter((node) => child(node, 'SEAT_DEAL')?.childEntityId === dealId);
    setSeats(seatNodes.map((node) => {
      const lenderId = child(node, 'SEAT_LENDER')?.childEntityId;
      const lender = lenderId ? lenders.get(lenderId) : undefined;
      return {
        id: node.id,
        name: lender?.entityName || node.entityName,
        house: isHouse(node.attributes?.SEAT_IS_HOUSE),
        role: named(node.attributes?.SEAT_ROLE, ROLE) || 'Participant',
        order: amountOf(node.attributes?.SEAT_DISPLAY_ORDER),
        documents: named(node.attributes?.ASSIGNMENT_STATUS, ASSIGNMENT) || 'Not issued',
        lenderId,
        lenderType: named(lender?.attributes?.LENDER_TYPE, LENDER_TYPE),
        funds: children(node, 'SEAT_FUND').map((rel) => ({ id: rel.childEntityId, name: rel.childEntityName })),
      };
    }));
    const seatIds = new Set(seatNodes.map((node) => node.id));
    setOrders((result.data?.orders.edges || []).map((edge) => edge.node).flatMap((node) => {
      const seatId = child(node, 'ORDER_SEAT')?.childEntityId;
      const trancheId = child(node, 'ORDER_TRANCHE')?.childEntityId;
      if (!seatId || !trancheId || !seatIds.has(seatId)) return [];
      return [{
        id: node.id,
        seatId,
        trancheId,
        ordered: amountOf(node.attributes?.ORDER_AMOUNT),
        allocated: amountOf(node.attributes?.ORDER_ALLOCATED_AMOUNT),
      }];
    }));
    const stored = attributeText(result.data?.deal?.attributes?.SYNDICATE_STATUS);
    setStatus(STATUS[stored] || stored);
    setLoading(false);
  }, [latest, asOfDate, dealId, knowledgeDate]);

  useEffect(() => { void load(); }, [load]);

  const book = useMemo(() => {
    const debt = tranches.filter((tranche) => !tranche.equityLinked);
    const shown = debt.length ? debt : tranches;
    const portfolios = rows.filter((row) => row.level === 'PORTFOLIO');
    const ours = (trancheId: string) => portfolios.reduce((total, row) => (
      total + (row.cells.find((cell) => cell.trancheId === trancheId)?.amount || 0)
    ), 0);
    const outside = (trancheId: string) => orders
      .filter((order) => order.trancheId === trancheId && !seats.find((seat) => seat.id === order.seatId)?.house)
      .reduce((total, order) => total + order.allocated, 0);
    const ordered = (trancheId: string) => {
      const house = ours(trancheId);
      const external = orders
        .filter((order) => order.trancheId === trancheId)
        .reduce((total, order) => total + order.ordered, 0);
      return house + external;
    };
    return { shown, ours, outside, ordered };
  }, [orders, rows, seats, tranches]);

  const facility = book.shown.reduce((total, tranche) => total + tranche.size, 0);
  const ourTotal = book.shown.reduce((total, tranche) => total + book.ours(tranche.id), 0);
  const otherTotal = book.shown.reduce((total, tranche) => total + book.outside(tranche.id), 0);
  const orderTotal = book.shown.reduce((total, tranche) => total + book.ordered(tranche.id), 0);
  const gap = facility - ourTotal - otherTotal;
  const lenders = seats.filter((seat) => !seat.house);
  const house = seats.find((seat) => seat.house);
  const liveFunds = rows
    .filter((row) => row.level === 'PORTFOLIO' && book.shown.some((tranche) => (row.cells.find((cell) => cell.trancheId === tranche.id)?.amount || 0) > 1000))
    .map((row) => ({ id: row.fundId, name: row.fundName }));
  const funds = liveFunds.length ? liveFunds : (house?.funds || []);
  const listed = [
    ...(ourTotal > 0 || house ? [{
      id: house?.id || 'house',
      house: true,
      name: 'Our funds',
      role: house?.role || 'Participant',
      documents: house?.documents || 'Not issued',
      lenderId: undefined as string | undefined,
      lenderType: '',
      funds,
    }] : []),
    ...lenders.slice().sort((left, right) => left.order - right.order || left.name.localeCompare(right.name)),
  ];

  usePublishTab('syndicate', {
    ...SYNDICATE_TAB,
    howToRead: 'gap is the facility not yet placed: positive means still to place, negative means placed above the facility. ours, outside and ordered are per tranche.',
    data: {
      status: status || null,
      facility,
      ourHold: ourTotal,
      outside: otherTotal,
      ordered: orderTotal,
      gap,
      tranches: book.shown.map((tranche) => ({
        name: tranche.name,
        size: tranche.size,
        ours: book.ours(tranche.id),
        outside: book.outside(tranche.id),
        ordered: book.ordered(tranche.id),
      })),
      lenders: listed.map((seat) => ({
        name: seat.name,
        house: seat.house,
        role: seat.role,
        type: seat.lenderType,
      })),
    },
  });

  const statusLabel = status || (stage === 'CLOSED' ? 'Closed' : stage === 'CLOSING' ? 'Launched' : 'Not launched');
  const gapLabel = Math.abs(gap) <= Math.max(facility * 0.005, 1)
    ? 'Fully placed'
    : gap > 0 ? 'Still to place' : 'Placed above the facility';

  const byTranche = (title: string, value: string, formula: string, pick: (tranche: (typeof book.shown)[number]) => number): Derivation => ({
    title,
    value,
    formula,
    rows: book.shown.map((tranche) => ({ label: tranche.label || tranche.name, value: plain(pick(tranche)) })),
  });
  const trancheHow = (tranche: (typeof book.shown)[number], what: string, value: string): Derivation => ({
    title: `${tranche.name}, ${what}`,
    value,
    formula: 'Our funds are what the Allocation tab places in the tranche. Other lenders are the allocated amounts on their orders. Placed is both over the tranche size; oversubscription is every order over the tranche size.',
    rows: [
      { label: 'Tranche size', value: plain(tranche.size), bind: attrBind(tranche.id, 'DEAL_TRANCHE', 'TRANCHE_SIZE', 'Tranche Size', tranche.name) },
      { label: 'Our funds', value: plain(book.ours(tranche.id)) },
      { label: 'Other lenders, allocated', value: plain(book.outside(tranche.id)) },
      { label: 'Orders', value: plain(book.ordered(tranche.id)) },
    ],
  });

  return (
    <section className="da-sec">
      <div className="da-sechead">
        <h2>Syndicate</h2>
        <span className="da-st na"><InspectValue bind={attrBind(dealId, 'DEAL', 'SYNDICATE_STATUS', 'Syndicate Status')} value={statusLabel}>{statusLabel}</InspectValue></span>
      </div>

      {loading && <div className="xp-empty">Loading the syndicate…</div>}
      {error && <div className="xp-error">{error}</div>}

      {!loading && !error && (
        <>
          <div className="da-ribbon" style={{ marginTop: 12 }}>
            <div className="da-facts five">
              <div className="da-fact big">
                <span>Facility</span>
                <strong><Derived name="Facility" how={() => byTranche('Facility', millions(facility), 'Every tranche size, added up.', (tranche) => tranche.size)}>{millions(facility)}</Derived></strong>
                <span>{book.shown.length} tranche{book.shown.length === 1 ? '' : 's'}</span>
              </div>
              <div className="da-fact big">
                <span>Our funds</span>
                <strong><Derived name="Our funds" how={() => byTranche('Our funds', millions(ourTotal), 'What our funds are allocated in each tranche, added up.', (tranche) => book.ours(tranche.id))}>{millions(ourTotal)}</Derived></strong>
                <span>{facility ? `${Math.round(ourTotal / facility * 100)}% of facility` : '—'}</span>
              </div>
              <div className="da-fact big">
                <span>Other lenders</span>
                <strong><Derived name="Other lenders" how={() => byTranche('Other lenders', millions(otherTotal), "The allocated amount on the other lenders' orders, added up.", (tranche) => book.outside(tranche.id))}>{millions(otherTotal)}</Derived></strong>
                <span>{lenders.length} lender{lenders.length === 1 ? '' : 's'}</span>
              </div>
              <div className="da-fact big">
                <span>Unplaced</span>
                <strong><Derived name="Unplaced" how={() => byTranche('Unplaced', millions(Math.abs(gap) <= 1 ? 0 : gap), 'The facility less what our funds and other lenders are allocated.', (tranche) => tranche.size - book.ours(tranche.id) - book.outside(tranche.id))}>{millions(Math.abs(gap) <= 1 ? 0 : gap)}</Derived></strong>
                <span>{gapLabel}</span>
              </div>
              <div className="da-fact big">
                <span>Oversubscription</span>
                <strong><Derived name="Oversubscription" how={() => byTranche('Oversubscription', times(orderTotal, facility), 'Every order, ours at our allocation, over the facility.', (tranche) => book.ordered(tranche.id))}>{times(orderTotal, facility)}</Derived></strong>
                <span>Orders against facility</span>
              </div>
            </div>
          </div>

          <div className="da-cards">
            {book.shown.map((tranche) => {
              const ours = book.ours(tranche.id);
              const others = book.outside(tranche.id);
              const placed = ours + others;
              const houseWidth = tranche.size ? Math.min(100, ours / tranche.size * 100) : 0;
              const otherWidth = tranche.size ? Math.min(100 - houseWidth, others / tranche.size * 100) : 0;
              const title = tranche.name;
              return (
                <article key={tranche.id} className="da-card" style={{ borderTopColor: COLOR[tranche.instrumentType] || '#0B5D73' }}>
                  <h3>
                    {tranche.securityId
                      ? <Link href={`${domainHref('SECURITY')}/${tranche.securityId}`}>{title}</Link>
                      : title}
                  </h3>
                  <div className="da-split" aria-hidden="true">
                    <i className="house" style={{ width: `${houseWidth}%` }} />
                    <i className="other" style={{ width: `${otherWidth}%` }} />
                  </div>
                  <dl>
                    <dt>Facility</dt><dd><InspectValue bind={attrBind(tranche.id, 'DEAL_TRANCHE', 'TRANCHE_SIZE', 'Tranche Size', tranche.name)} value={tranche.size}>{millions(tranche.size)}</InspectValue></dd>
                    <dt>Our funds</dt><dd><Derived name="Our funds" how={() => trancheHow(tranche, 'our funds', millions(ours))}>{millions(ours)}{tranche.size ? ` (${Math.round(ours / tranche.size * 100)}%)` : ''}</Derived></dd>
                    <dt>Other lenders</dt><dd><Derived name="Other lenders" how={() => trancheHow(tranche, 'other lenders', millions(others))}>{millions(others)}</Derived></dd>
                    <dt>Placed</dt><dd>{tranche.size ? <Derived name="Placed" how={() => trancheHow(tranche, 'placed', `${Math.round(placed / tranche.size * 100)}%`)}>{`${Math.round(placed / tranche.size * 100)}%`}</Derived> : '—'}</dd>
                    <dt>Oversubscription</dt><dd><Derived name="Oversubscription" how={() => trancheHow(tranche, 'oversubscription', times(book.ordered(tranche.id), tranche.size))}>{times(book.ordered(tranche.id), tranche.size)}</Derived></dd>
                  </dl>
                </article>
              );
            })}
          </div>

          <div className="da-gridwrap" style={{ marginTop: 16 }}>
            <table className="da-grid">
              <thead>
                <tr>
                  <th>Lender</th>
                  <th>Role</th>
                  {book.shown.map((tranche) => (
                    <th key={tranche.id} className="num da-tcol" style={{ borderTopColor: COLOR[tranche.instrumentType] || '#0B5D73' }}>
                      {SHORT[tranche.instrumentType] || tranche.label || tranche.name}
                    </th>
                  ))}
                  <th className="num">Total</th>
                  <th>Assignment documents</th>
                </tr>
              </thead>
              <tbody>
                {listed.map((seat) => {
                  const cells = book.shown.map((tranche) => {
                    if (seat.house) {
                      const allocated = book.ours(tranche.id);
                      return { allocated, ordered: allocated, house: true, orderId: undefined as string | undefined };
                    }
                    const order = orders.find((item) => item.seatId === seat.id && item.trancheId === tranche.id);
                    return { allocated: order?.allocated || 0, ordered: order?.ordered || 0, house: false, orderId: order?.id };
                  });
                  const total = cells.reduce((sum, cell) => sum + cell.allocated, 0);
                  return (
                    <tr key={seat.id} className={seat.house ? 'par' : ''}>
                      <td>
                        <div className="da-name" style={{ display: 'block' }}>
                        {seat.house || !seat.lenderId
                          ? <b>{seat.name}</b>
                          : <b><Link href={`${domainHref('LENDER')}/${seat.lenderId}`}>{seat.name}</Link></b>}
                        <small>
                          {seat.house
                            ? seat.funds.map((fund, index) => (
                              <span key={fund.id}>
                                {index > 0 ? ', ' : ''}
                                <Link href={`${domainHref('FUND')}/${fund.id}`}>{shortName(fund.name)}</Link>
                              </span>
                            ))
                            : <InspectValue bind={attrBind(seat.lenderId, 'LENDER', 'LENDER_TYPE', 'Lender Type', seat.name)} value={seat.lenderType}>{seat.lenderType}</InspectValue>}
                        </small>
                        </div>
                      </td>
                      <td><InspectValue bind={attrBind(seat.id === 'house' ? null : seat.id, 'SYNDICATE_SEAT', 'SEAT_ROLE', 'Role', seat.name)} value={seat.role}>{seat.role}</InspectValue></td>
                      {cells.map((cell, index) => (
                        <td key={book.shown[index].id} className="num">
                          {cell.allocated > 0 || cell.ordered > 0 ? (
                            <>
                              <b>{cell.house
                                ? <Derived name="Our funds" how={() => trancheHow(book.shown[index], 'our funds', plain(cell.allocated))}>{plain(cell.allocated)}</Derived>
                                : <InspectValue bind={attrBind(cell.orderId, 'SYNDICATE_ORDER', 'ORDER_ALLOCATED_AMOUNT', 'Allocated Amount', seat.name)} value={cell.allocated}>{plain(cell.allocated)}</InspectValue>}</b>
                              <small>
                                {cell.house || cell.ordered <= 0
                                  ? `Order ${plain(cell.ordered || cell.allocated)}`
                                  : `Order ${plain(cell.ordered)}, cut ${Math.max(0, Math.round((1 - cell.allocated / cell.ordered) * 100))}%`}
                              </small>
                            </>
                          ) : '—'}
                        </td>
                      ))}
                      <td className="num"><b><Derived name={`${seat.name} total`} how={() => ({
                        title: `${seat.name}, total`,
                        value: plain(total),
                        formula: `${seat.name}'s allocated amount in each tranche, added up.`,
                        rows: cells.map((cell, index) => ({ label: book.shown[index].label || book.shown[index].name, value: plain(cell.allocated) })),
                      })}>{plain(total)}</Derived></b></td>
                      <td><InspectValue bind={attrBind(seat.id === 'house' ? null : seat.id, 'SYNDICATE_SEAT', 'ASSIGNMENT_STATUS', 'Assignment Documents', seat.name)} value={seat.documents}>{seat.documents}</InspectValue></td>
                    </tr>
                  );
                })}
                {!listed.length && (
                  <tr><td colSpan={4 + book.shown.length} style={{ textAlign: 'center', color: 'var(--ink-3)', padding: 28 }}>No lenders are on this book yet.</td></tr>
                )}
              </tbody>
              {listed.length > 0 && (
                <tfoot>
                  <tr>
                    <td colSpan={2}>Total placed</td>
                    {book.shown.map((tranche) => (
                      <td key={tranche.id} className="num">
                        <Derived name="Total placed" how={() => trancheHow(tranche, 'total placed', plain(book.ours(tranche.id) + book.outside(tranche.id)))}>{plain(book.ours(tranche.id) + book.outside(tranche.id))}</Derived>
                        <small>of {plain(tranche.size)}</small>
                      </td>
                    ))}
                    <td className="num"><Derived name="Total placed" how={() => byTranche('Total placed', plain(ourTotal + otherTotal), 'Our funds and other lenders, allocated, added up across tranches.', (tranche) => book.ours(tranche.id) + book.outside(tranche.id))}>{plain(ourTotal + otherTotal)}</Derived></td>
                    <td />
                  </tr>
                </tfoot>
              )}
            </table>
          </div>
          {stage !== 'CLOSED' && statusLabel !== 'Closed' && (
            <p className="da-note" style={{ marginTop: 8 }}>Amounts before the Allocated stage are indicative.</p>
          )}
        </>
      )}
    </section>
  );
}

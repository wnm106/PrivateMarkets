'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { domainHref } from '@/lib/domain-routes';
import { attrBind, InspectValue } from '@/components/detail/InspectValue';
import { useSurfaceDates } from '@/components/certification/CertificationScope';
import { usePublishTab } from '@/lib/view-context';
import { useLatestRequest } from '@/lib/use-latest-request';
import { Derived, type Derivation } from '@/components/detail/DerivedValue';
import { pageRun } from '@/lib/deal-tabs/page-run';
import { loadSyndicate, syndicateBook, syndicateTab, SYNDICATE_TAB, type Order, type Seat, type SyndicateBookRow, type SyndicateTranche } from '@/lib/deal-tabs/syndicate';

export { SYNDICATE_TAB };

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
  tranches: SyndicateTranche[];
  rows: SyndicateBookRow[];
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
    const result = await loadSyndicate(pageRun(request.signal), { dealId, asOfDate, knowledgeDate });
    if (!request.current(result) || 'aborted' in result) return;
    if ('error' in result) {
      setError(result.error);
      setLoading(false);
      return;
    }
    setSeats(result.value.seats);
    setOrders(result.value.orders);
    setStatus(result.value.status);
    setLoading(false);
  }, [latest, asOfDate, dealId, knowledgeDate]);

  useEffect(() => { void load(); }, [load]);

  const book = useMemo(() => syndicateBook({ tranches, rows, seats, orders }), [orders, rows, seats, tranches]);
  const { facility, ourTotal, otherTotal, orderTotal, gap, lenders, listed } = book;

  usePublishTab('syndicate', useMemo(() => syndicateTab(book, status), [book, status]));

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

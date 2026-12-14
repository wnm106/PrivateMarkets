'use client';

import { Fragment, useState } from 'react';
import type { Derivation } from './common';
import { Derived, Empty, ErrorPanel, Loading, RecordLink } from './common';
import { Caret } from './cells';
import { Badge, Section, Seg } from './ui';
import { fmtDay, tone } from '../lib/format';
import { differsWhy, INCOME_LINES, type IncomeDeal, type IncomeStory } from '../lib/income';

/** Dollars to the dollar: income lines are small next to the values on the other tabs. */
export function fmtAmount(v: number | null | undefined): string {
  if (v == null || !Number.isFinite(v)) return '—';
  const r = Math.round(v);
  if (r === 0) return '$0';
  return `${r < 0 ? '-' : ''}$${Math.abs(r).toLocaleString('en-US')}`;
}

const LISTED = 500;

function windowWords(story: IncomeStory): string {
  return story.from ? `from ${fmtDay(story.from)} to ${fmtDay(story.to)}` : `from each book's first day to ${fmtDay(story.to)}`;
}

const labelOf = (story: IncomeStory, code: string | null) => story.bases.find((b) => b.code === code)?.label ?? code ?? '';

/** How a deal's figure on one line and basis is worked out: its positions' ledger lines. */
export function dealLineHow(story: IncomeStory, deal: IncomeDeal, line: string | null, basis: string): Derivation {
  const lineLabel = line ? INCOME_LINES.find((l) => l.key === line)?.label ?? line : 'Total income and gain';
  const value = (h: IncomeDeal['holdings'][number]) => (line ? h.byBasis[basis]?.[line] || 0 : h.totals[basis] || 0);
  const total = line ? deal.byBasis[basis]?.[line] || 0 : deal.totals[basis] || 0;
  return {
    title: `${lineLabel}, ${deal.label}, ${labelOf(story, basis)}`,
    value: fmtAmount(total),
    formula: `From the ${labelOf(story, basis)} ledger, ${windowWords(story)}: each fund's position in the deal, its journal lines summed by cause as Accounting's roll-forward groups them (income positive), added up.${line === 'amortization' ? ' Accretion is the discount (OID, origination fee, price below par) taken into income as the lot\'s amortized cost moves to face; Cash keeps none.' : ''}`,
    rows: deal.holdings.slice(0, LISTED).map((h) => ({ label: h.name, sub: h.fundName, value: fmtAmount(value(h)) })),
    more: Math.max(0, deal.holdings.length - LISTED),
  };
}

/** How a line's total on one basis is worked out: the deals that make it. */
function lineHow(story: IncomeStory, line: string, basis: string): Derivation {
  const label = INCOME_LINES.find((l) => l.key === line)?.label ?? line;
  const rows = story.deals.filter((d) => Math.abs(d.byBasis[basis]?.[line] || 0) >= 0.5);
  return {
    title: `${label}, ${labelOf(story, basis)}`,
    value: fmtAmount(story.lines.find((l) => l.key === line)?.byBasis[basis]),
    formula: `Every measured position's ${label.toLowerCase()} on the ${labelOf(story, basis)} ledger, ${windowWords(story)}, added up by deal. Positions with nothing on this line are not listed.`,
    rows: rows.slice(0, LISTED).map((d) => ({ label: d.label, sub: `${d.holdings.length} position${d.holdings.length === 1 ? '' : 's'}`, value: fmtAmount(d.byBasis[basis]?.[line] || 0), how: () => dealLineHow(story, d, line, basis) })),
    more: Math.max(0, rows.length - LISTED),
  };
}

function diffHow(story: IncomeStory, name: string, primary: number, other: number, deal?: IncomeDeal): Derivation {
  return {
    title: name,
    value: fmtAmount(primary - other),
    formula: `${labelOf(story, story.basis)} less ${labelOf(story, story.other)}, ${windowWords(story)}. The bases book the same cash; they recognize a discount at different times (accreted on ${story.bases.find((b) => b.kind !== 'CASH')?.label ?? 'GAAP'}, realized on repayment on Cash) and only GAAP carries marks.${deal ? ` ${differsWhy(deal, labelOf(story, story.basis), labelOf(story, story.other))}` : ''}`,
    rows: [
      { label: labelOf(story, story.basis), value: fmtAmount(primary), how: deal ? () => dealLineHow(story, deal, null, story.basis!) : undefined },
      { label: labelOf(story, story.other), value: fmtAmount(other), how: deal ? () => dealLineHow(story, deal, null, story.other!) : undefined },
    ],
  };
}

function Amount({ name, value, how }: { name: string; value: number | null | undefined; how: () => Derivation }) {
  if (value == null) return <span className="x-nil" title="Nothing on this basis">—</span>;
  return <Derived name={name} how={how} className={Math.round(value) < 0 ? tone(value) : undefined}>{fmtAmount(value)}</Derived>;
}

const STATUS: Record<string, { text: string; tone: 'ok' | 'warn' | 'plain' }> = {
  LIVE: { text: 'Live books', tone: 'ok' },
  READY: { text: 'As known then', tone: 'ok' },
  PENDING: { text: 'Being worked out', tone: 'warn' },
  NONE: { text: 'Nothing known then', tone: 'plain' },
  FAILED: { text: 'Could not read', tone: 'warn' },
};

const SHOWN = 25;

/** Income and gain by accounting basis: by line, by deal, and where Cash and GAAP differ. */
export function IncomeTab({ story, loading, error, onRetry, onBasis }: {
  story: IncomeStory | null; loading: boolean; error: string | null; onRetry: () => void; onBasis: (code: string) => void;
}) {
  const [open, setOpen] = useState<Set<string>>(new Set());
  const [all, setAll] = useState(false);
  if (error) return <ErrorPanel message={`Could not read income from the ledger: ${error}`} onRetry={onRetry} />;
  if (!story) return loading ? <Loading text="Reading income from the ledger on each basis…" /> : <Empty>Income has not been read yet.</Empty>;
  if (!story.bases.length) return <Empty>No accounting basis is set up, so there is no ledger to read income from. Set one up under Accounting &gt; Setup.</Empty>;
  if (!story.fundsWithBooks) return <Empty>None of these funds keeps books in Accounting yet, so there is no income by basis to show. Returns on the other tabs come from cash flows and values and need no books.</Empty>;

  const basis = story.basis!;
  const other = story.other;
  const bLabel = labelOf(story, basis);
  const oLabel = labelOf(story, other);
  const toggle = (key: string) => setOpen((s) => { const n = new Set(s); if (n.has(key)) n.delete(key); else n.add(key); return n; });
  const deals = all ? story.deals : story.deals.slice(0, SHOWN);
  // Lines with nothing on them on either basis are left out of the deal table; the line table keeps them.
  const cols = INCOME_LINES.filter((line) => story.lines.some((l) => l.key === line.key && Object.values(l.byBasis).some((v) => Math.abs(v) >= 0.5)));

  return (
    <div className="acct-tab">
      <div className="x-toolbar">
        <Seg label="Basis" value={basis} onChange={onBasis} options={story.bases.map((b) => ({ key: b.code, label: b.label }))} />
        <span className="acct-muted">Deals are shown on {bLabel}{other ? ` and compared with ${oLabel}` : ''}. From the ledger, {windowWords(story)}. Returns on the other tabs use cash and value, so they do not change with the basis.</span>
      </div>

      <Section title={other ? `Income by line, ${bLabel} and ${oLabel}` : `Income by line, ${bLabel}`} aside={<><Derived name="Funds that keep books" how={() => ({ title: 'Funds that keep books', value: `${story.fundsWithBooks} of ${story.fundsMeasured}`, formula: 'Funds on this page whose books Accounting keeps on at least one basis. Only they have ledger income; the others still have returns from cash flows and values on the other tabs.', rows: story.books.map((b) => ({ label: b.name, value: b.bases.map((x) => x.label).join(', ') })) })}>{story.fundsWithBooks} of {story.fundsMeasured}</Derived> funds keep books</>}>
        <div className="acct-tablewrap">
          <table className="acct-table x-table x-income-lines">
            <thead>
              <tr>
                <th>Line</th>
                {story.bases.map((b) => <th key={b.code} className="num">{b.label}</th>)}
                {other && <th className="num">{bLabel} less {oLabel}</th>}
              </tr>
            </thead>
            <tbody>
              {story.lines.map((line) => (
                <tr key={line.key}>
                  <td>{line.label}</td>
                  {story.bases.map((b) => (
                    <td key={b.code} className="num"><Amount name={`${line.label}, ${b.label}`} value={line.byBasis[b.code]} how={() => lineHow(story, line.key, b.code)} /></td>
                  ))}
                  {other && <td className="num"><Amount name={`${line.label}, ${bLabel} less ${oLabel}`} value={line.diff} how={() => diffHow(story, `${line.label}, ${bLabel} less ${oLabel}`, line.byBasis[basis] || 0, line.byBasis[other] || 0)} /></td>}
                </tr>
              ))}
            </tbody>
            <tfoot>
              <tr>
                <td>Total income and gain</td>
                {story.bases.map((b) => (
                  <td key={b.code} className="num"><Derived name={`Total income and gain, ${b.label}`} how={() => ({ title: `Total income and gain, ${b.label}`, value: fmtAmount(story.totals[b.code]), formula: `The lines above on the ${b.label} ledger, ${windowWords(story)}, added up.`, rows: story.lines.map((l) => ({ label: l.label, value: fmtAmount(l.byBasis[b.code]), how: () => lineHow(story, l.key, b.code) })) })}>{fmtAmount(story.totals[b.code])}</Derived></td>
                ))}
                {other && <td className="num"><Amount name={`Total, ${bLabel} less ${oLabel}`} value={story.diff} how={() => diffHow(story, `Total, ${bLabel} less ${oLabel}`, story.totals[basis] || 0, story.totals[other] || 0)} /></td>}
              </tr>
            </tfoot>
          </table>
        </div>
        {story.unmatchedCount > 0 && (
          <p className="acct-muted x-note">
            Left out: {story.bases.map((b) => (
              <Fragment key={b.code}>{b.code !== story.bases[0].code ? ', ' : ''}<Derived name={`Ledger P&L on no measured position, ${b.label}`} how={() => ({ title: `Ledger P&L on no measured position, ${b.label}`, value: fmtAmount(story.unmatched[b.code] || 0), formula: 'Journal lines the books keep on no position Performance measures: book-level lines, borrowings on the fund\'s facilities, and positions outside the funds read. Accounting shows them on the book.' })}>{fmtAmount(story.unmatched[b.code] || 0)}</Derived> on {b.label}</Fragment>
            ))} booked on no position this page measures (book-level lines and facility borrowing costs).
          </p>
        )}
      </Section>

      {other && (
        <Section title={`Where ${bLabel} and ${oLabel} differ`} aside={story.differs.length ? <>{story.differs.length} deal{story.differs.length === 1 ? '' : 's'}, largest first</> : undefined}>
          {story.differs.length ? (
            <ul className="x-differs">
              {story.differs.map((d) => (
                <li key={d.key}>
                  <b>{d.dealId ? <RecordLink path={`/deals/${d.dealId}`}>{d.label}</RecordLink> : d.label}</b>{' '}
                  <Amount name={`${d.label}, ${bLabel} less ${oLabel}`} value={d.diff} how={() => diffHow(story, `${d.label}, ${bLabel} less ${oLabel}`, d.totals[basis] || 0, d.totals[other] || 0, d)} />
                  <span className="acct-muted"> {differsWhy(d, bLabel, oLabel)}</span>
                </li>
              ))}
            </ul>
          ) : <p className="acct-muted">Every deal books the same income on both bases over this period.</p>}
        </Section>
      )}

      <Section title={`By deal, on ${bLabel}`} aside={<>{story.deals.length} deal{story.deals.length === 1 ? '' : 's'} with ledger income</>}>
        {story.deals.length ? (
          <div className="acct-tablewrap">
            <table className="acct-table x-table x-income-deals">
              <thead>
                <tr>
                  <th>Deal and positions</th>
                  {cols.map((c) => <th key={c.key} className="num">{c.short}</th>)}
                  <th className="num">Total</th>
                  {other && <th className="num">{oLabel} total</th>}
                  {other && <th className="num">Difference</th>}
                </tr>
              </thead>
              <tbody>
                {deals.map((d) => {
                  const isOpen = open.has(d.key);
                  return (
                    <Fragment key={d.key}>
                      <tr className="x-parent">
                        <td>
                          <div className="x-namerow">
                            <Caret open={isOpen} onToggle={() => toggle(d.key)} label={`the positions of ${d.label}`} />
                            <div className="x-namebox">
                              {d.dealId ? <RecordLink path={`/deals/${d.dealId}`}><b>{d.label}</b></RecordLink> : <b>{d.label}</b>}
                              <small>{d.dealId ? '' : 'No deal on file · '}{d.holdings.length} position{d.holdings.length === 1 ? '' : 's'}</small>
                            </div>
                          </div>
                        </td>
                        {cols.map((c) => <td key={c.key} className="num"><Amount name={`${c.label}, ${d.label}, ${bLabel}`} value={d.byBasis[basis] ? d.byBasis[basis][c.key] || 0 : null} how={() => dealLineHow(story, d, c.key, basis)} /></td>)}
                        <td className="num"><Amount name={`Total, ${d.label}, ${bLabel}`} value={d.byBasis[basis] ? d.totals[basis] || 0 : null} how={() => dealLineHow(story, d, null, basis)} /></td>
                        {other && <td className="num"><Amount name={`Total, ${d.label}, ${oLabel}`} value={d.byBasis[other] ? d.totals[other] || 0 : null} how={() => dealLineHow(story, d, null, other)} /></td>}
                        {other && <td className="num"><Amount name={`${d.label}, ${bLabel} less ${oLabel}`} value={d.diff} how={() => diffHow(story, `${d.label}, ${bLabel} less ${oLabel}`, d.totals[basis] || 0, d.totals[other] || 0, d)} /></td>}
                      </tr>
                      {isOpen && d.holdings.map((h) => {
                        const one: IncomeDeal = { ...d, holdings: [h], byBasis: h.byBasis, totals: h.totals };
                        const hd = other ? Math.round(((h.totals[basis] || 0) - (h.totals[other] || 0)) * 100) / 100 : null;
                        return (
                          <tr key={h.key} className="x-child">
                            <td className="x-indent-1">{h.name}<small className="acct-muted"> · {h.fundName}</small></td>
                            {cols.map((c) => <td key={c.key} className="num"><Amount name={`${c.label}, ${h.name}, ${bLabel}`} value={h.byBasis[basis] ? h.byBasis[basis][c.key] || 0 : null} how={() => dealLineHow(story, one, c.key, basis)} /></td>)}
                            <td className="num"><Amount name={`Total, ${h.name}, ${bLabel}`} value={h.byBasis[basis] ? h.totals[basis] || 0 : null} how={() => dealLineHow(story, one, null, basis)} /></td>
                            {other && <td className="num"><Amount name={`Total, ${h.name}, ${oLabel}`} value={h.byBasis[other] ? h.totals[other] || 0 : null} how={() => dealLineHow(story, one, null, other)} /></td>}
                            {other && <td className="num"><Amount name={`${h.name}, ${bLabel} less ${oLabel}`} value={hd} how={() => diffHow(story, `${h.name}, ${bLabel} less ${oLabel}`, h.totals[basis] || 0, h.totals[other] || 0, one)} /></td>}
                          </tr>
                        );
                      })}
                    </Fragment>
                  );
                })}
              </tbody>
            </table>
            {story.deals.length > SHOWN && (
              <button type="button" className="acct-linkbtn x-more" onClick={() => setAll(!all)}>{all ? 'Show fewer' : `Show all ${story.deals.length} deals`}</button>
            )}
          </div>
        ) : <p className="acct-muted">The ledger holds no income or gain on these funds' positions over this period.</p>}
      </Section>

      <Section title="Books read" aside={<>As Of {fmtDay(story.to)}</>}>
        <div className="acct-tablewrap">
          <table className="acct-table x-table x-income-books">
            <thead><tr><th>Fund</th>{story.bases.map((b) => <th key={b.code}>{b.label}</th>)}</tr></thead>
            <tbody>
              {story.books.map((book) => (
                <tr key={book.bookId}>
                  <td><RecordLink path={`/accounting?book=${book.bookId}`}>{book.name}</RecordLink></td>
                  {story.bases.map((b) => {
                    const kept = book.bases.find((x) => x.code === b.code);
                    if (!kept) return <td key={b.code}><span className="acct-muted">Not kept</span></td>;
                    const s = STATUS[kept.status] ?? STATUS.LIVE;
                    return (
                      <td key={b.code}>
                        <Derived name={`${book.name}, ${b.label} books`} how={() => ({
                          title: `${book.name}, ${b.label} books`,
                          value: s.text,
                          formula: `How the ${b.label} ledger was read for this fund. Live books are the engine's latest run; with an earlier Known, each book is read from its run as known then.${kept.reason ? ` ${kept.reason}` : ''}`,
                          rows: [
                            { label: 'First day kept', value: kept.startsOn ? fmtDay(kept.startsOn) : '—' },
                            { label: 'Last run', value: kept.lastRunAt ? fmtDay(kept.lastRunAt) : '—' },
                          ],
                        })}>
                          <Badge tone={s.tone} title={kept.reason ?? undefined}>{s.text}</Badge>
                          <small className="acct-muted">{kept.startsOn ? ` from ${fmtDay(kept.startsOn)}` : ''}{kept.lastRunAt ? ` · run ${fmtDay(kept.lastRunAt)}` : ''}</small>
                        </Derived>
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Section>
    </div>
  );
}

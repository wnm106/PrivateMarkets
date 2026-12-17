'use client';

import { Fragment, useState } from 'react';
import type { Derivation } from './common';
import { Derived, Empty, ErrorPanel, Loading, RecordLink } from './common';
import { Caret } from './cells';
import { Section, Seg } from './ui';
import { fmtDay, tone } from '../lib/format';
import { differsWhy, INCOME_GROUP_BY, INCOME_LINES, type IncomeGroup, type IncomeGroupBy, type IncomeStory } from '../lib/income';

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

/** How a row's figure on one line and basis is worked out: its positions' ledger lines. */
export function groupLineHow(story: IncomeStory, deal: IncomeGroup, line: string | null, basis: string): Derivation {
  const lineLabel = line ? INCOME_LINES.find((l) => l.key === line)?.label ?? line : 'Total income and gain';
  const value = (h: IncomeGroup['holdings'][number]) => (line ? h.byBasis[basis]?.[line] || 0 : h.totals[basis] || 0);
  const total = line ? deal.byBasis[basis]?.[line] || 0 : deal.totals[basis] || 0;
  return {
    title: `${lineLabel}, ${deal.label}, ${labelOf(story, basis)}`,
    value: fmtAmount(total),
    formula: `From the ${labelOf(story, basis)} ledger, ${windowWords(story)}: each position in ${deal.label}, its journal lines summed by cause as Accounting's roll-forward groups them (income positive), added up.${line === 'amortization' ? ' Accretion is the discount (OID, origination fee, price below par) taken into income as the lot\'s amortized cost moves to face; Cash keeps none.' : ''}`,
    rows: deal.holdings.slice(0, LISTED).map((h) => ({ label: h.name, sub: h.fundName, value: fmtAmount(value(h)) })),
    more: Math.max(0, deal.holdings.length - LISTED),
  };
}

function diffHow(story: IncomeStory, name: string, primary: number, other: number, deal?: IncomeGroup): Derivation {
  return {
    title: name,
    value: fmtAmount(primary - other),
    formula: `${labelOf(story, story.basis)} less ${labelOf(story, story.other)}, ${windowWords(story)}. The bases book the same cash; they recognize a discount at different times (accreted on ${story.bases.find((b) => b.kind !== 'CASH')?.label ?? 'GAAP'}, realized on repayment on Cash) and only GAAP carries marks.${deal ? ` ${differsWhy(deal, labelOf(story, story.basis), labelOf(story, story.other))}` : ''}`,
    rows: [
      { label: labelOf(story, story.basis), value: fmtAmount(primary), how: deal ? () => groupLineHow(story, deal, null, story.basis!) : undefined },
      { label: labelOf(story, story.other), value: fmtAmount(other), how: deal ? () => groupLineHow(story, deal, null, story.other!) : undefined },
    ],
  };
}

function Amount({ name, value, how }: { name: string; value: number | null | undefined; how: () => Derivation }) {
  if (value == null) return <span className="x-nil" title="Nothing on this basis">—</span>;
  return <Derived name={name} how={how} className={Math.round(value) < 0 ? tone(value) : undefined}>{fmtAmount(value)}</Derived>;
}

const SHOWN = 25;

/** Income and gain on one accounting basis, by deal, fund or sector, with the other basis beside it. */
export function IncomeTab({ story, loading, error, onRetry, onBasis, onGroupBy }: {
  story: IncomeStory | null; loading: boolean; error: string | null; onRetry: () => void; onBasis: (code: string) => void; onGroupBy: (by: IncomeGroupBy) => void;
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
  const by = INCOME_GROUP_BY.find((g) => g.key === story.groupBy) ?? INCOME_GROUP_BY[0];
  const toggle = (key: string) => setOpen((s) => { const n = new Set(s); if (n.has(key)) n.delete(key); else n.add(key); return n; });
  const groups = all ? story.groups : story.groups.slice(0, SHOWN);
  // Lines with nothing on them on either basis are left out of the table.
  const cols = INCOME_LINES.filter((line) => story.lines.some((l) => l.key === line.key && Object.values(l.byBasis).some((v) => Math.abs(v) >= 0.5)));
  const lineTotal = (key: string, code: string) => story.lines.find((l) => l.key === key)?.byBasis[code] ?? 0;
  const totalHow = (line: string | null, code: string): Derivation => {
    const label = line ? INCOME_LINES.find((l) => l.key === line)?.label ?? line : 'Total income and gain';
    const value = (g: IncomeGroup) => (line ? g.byBasis[code]?.[line] || 0 : g.totals[code] || 0);
    const rows = story.groups.filter((g) => Math.abs(value(g)) >= 0.5);
    return {
      title: `${label}, all ${by.many}, ${labelOf(story, code)}`,
      value: fmtAmount(line ? lineTotal(line, code) : story.totals[code]),
      formula: `Every measured position's ${label.toLowerCase()} on the ${labelOf(story, code)} ledger, ${windowWords(story)}, added up by ${by.one}. Rows with nothing here are not listed.`,
      rows: rows.slice(0, LISTED).map((g) => ({ label: g.label, sub: `${g.holdings.length} position${g.holdings.length === 1 ? '' : 's'}`, value: fmtAmount(value(g)), how: () => groupLineHow(story, g, line, code) })),
      more: Math.max(0, rows.length - LISTED),
    };
  };

  return (
    <div className="acct-tab">
      <div className="x-toolbar">
        <Seg label="Basis" value={basis} onChange={onBasis} options={story.bases.map((b) => ({ key: b.code, label: b.label }))} />
        <Seg label="Group by" value={by.key} onChange={onGroupBy} options={INCOME_GROUP_BY.map((g) => ({ key: g.key, label: g.label }))} />
        <span className="acct-muted">Shown on {bLabel}{other ? ` with the ${oLabel} total beside it` : ''}. From the ledger, {windowWords(story)}. Returns on the other tabs use cash and value, so they do not change with the basis.</span>
      </div>

      <Section title={`Income by ${by.one}, on ${bLabel}`} aside={<><Derived name="Funds that keep books" how={() => ({ title: 'Funds that keep books', value: `${story.fundsWithBooks} of ${story.fundsMeasured}`, formula: 'Funds on this page whose books Accounting keeps on at least one basis. Only they have ledger income; the others still have returns from cash flows and values on the other tabs.' })}>{story.fundsWithBooks} of {story.fundsMeasured}</Derived> funds keep books</>}>
        {story.groups.length ? (
          <div className="acct-tablewrap">
            <table className="acct-table x-table x-income-deals">
              <thead>
                <tr>
                  <th>{by.label} and positions</th>
                  {cols.map((c) => <th key={c.key} className="num">{c.short}</th>)}
                  <th className="num">Total</th>
                  {other && <th className="num">{oLabel} total</th>}
                  {other && <th className="num">Difference</th>}
                </tr>
              </thead>
              <tbody>
                {groups.map((d) => {
                  const isOpen = open.has(d.key);
                  return (
                    <Fragment key={d.key}>
                      <tr className="x-parent">
                        <td>
                          <div className="x-namerow">
                            <Caret open={isOpen} onToggle={() => toggle(d.key)} label={`the positions of ${d.label}`} />
                            <div className="x-namebox">
                              {d.path ? <RecordLink path={d.path}><b>{d.label}</b></RecordLink> : <b>{d.label}</b>}
                              <small>{d.note ? `${d.note} · ` : ''}{d.holdings.length} position{d.holdings.length === 1 ? '' : 's'}</small>
                            </div>
                          </div>
                        </td>
                        {cols.map((c) => <td key={c.key} className="num"><Amount name={`${c.label}, ${d.label}, ${bLabel}`} value={d.byBasis[basis] ? d.byBasis[basis][c.key] || 0 : null} how={() => groupLineHow(story, d, c.key, basis)} /></td>)}
                        <td className="num"><Amount name={`Total, ${d.label}, ${bLabel}`} value={d.byBasis[basis] ? d.totals[basis] || 0 : null} how={() => groupLineHow(story, d, null, basis)} /></td>
                        {other && <td className="num"><Amount name={`Total, ${d.label}, ${oLabel}`} value={d.byBasis[other] ? d.totals[other] || 0 : null} how={() => groupLineHow(story, d, null, other)} /></td>}
                        {other && <td className="num"><Amount name={`${d.label}, ${bLabel} less ${oLabel}`} value={d.diff} how={() => diffHow(story, `${d.label}, ${bLabel} less ${oLabel}`, d.totals[basis] || 0, d.totals[other] || 0, d)} /></td>}
                      </tr>
                      {isOpen && d.holdings.map((h) => {
                        const one: IncomeGroup = { ...d, label: h.name, holdings: [h], byBasis: h.byBasis, totals: h.totals };
                        const hd = other ? Math.round(((h.totals[basis] || 0) - (h.totals[other] || 0)) * 100) / 100 : null;
                        return (
                          <tr key={h.key} className="x-child">
                            <td className="x-indent-1"><RecordLink path={`/positions/${h.positionId}`}>{h.name}</RecordLink>{story.groupBy !== 'fund' && <small className="acct-muted"> · {h.fundName}</small>}</td>
                            {cols.map((c) => <td key={c.key} className="num"><Amount name={`${c.label}, ${h.name}, ${bLabel}`} value={h.byBasis[basis] ? h.byBasis[basis][c.key] || 0 : null} how={() => groupLineHow(story, one, c.key, basis)} /></td>)}
                            <td className="num"><Amount name={`Total, ${h.name}, ${bLabel}`} value={h.byBasis[basis] ? h.totals[basis] || 0 : null} how={() => groupLineHow(story, one, null, basis)} /></td>
                            {other && <td className="num"><Amount name={`Total, ${h.name}, ${oLabel}`} value={h.byBasis[other] ? h.totals[other] || 0 : null} how={() => groupLineHow(story, one, null, other)} /></td>}
                            {other && <td className="num"><Amount name={`${h.name}, ${bLabel} less ${oLabel}`} value={hd} how={() => diffHow(story, `${h.name}, ${bLabel} less ${oLabel}`, h.totals[basis] || 0, h.totals[other] || 0, one)} /></td>}
                          </tr>
                        );
                      })}
                    </Fragment>
                  );
                })}
              </tbody>
              <tfoot>
                <tr>
                  <td>Total, all {by.many}</td>
                  {cols.map((c) => <td key={c.key} className="num"><Amount name={`${c.label}, all ${by.many}, ${bLabel}`} value={lineTotal(c.key, basis)} how={() => totalHow(c.key, basis)} /></td>)}
                  <td className="num"><Amount name={`Total, all ${by.many}, ${bLabel}`} value={story.totals[basis] || 0} how={() => totalHow(null, basis)} /></td>
                  {other && <td className="num"><Amount name={`Total, all ${by.many}, ${oLabel}`} value={story.totals[other] || 0} how={() => totalHow(null, other)} /></td>}
                  {other && <td className="num"><Amount name={`Total, ${bLabel} less ${oLabel}`} value={story.diff} how={() => diffHow(story, `Total, ${bLabel} less ${oLabel}`, story.totals[basis] || 0, story.totals[other] || 0)} /></td>}
                </tr>
              </tfoot>
            </table>
            {story.groups.length > SHOWN && (
              <button type="button" className="acct-linkbtn x-more" onClick={() => setAll(!all)}>{all ? 'Show fewer' : `Show all ${story.groups.length} ${by.many}`}</button>
            )}
          </div>
        ) : <p className="acct-muted">The ledger holds no income or gain on these funds' positions over this period.</p>}
        {story.unmatchedCount > 0 && (
          <p className="acct-muted x-note">
            Left out: {story.bases.map((b) => (
              <Fragment key={b.code}>{b.code !== story.bases[0].code ? ', ' : ''}<Derived name={`Ledger P&L on no measured position, ${b.label}`} how={() => ({ title: `Ledger P&L on no measured position, ${b.label}`, value: fmtAmount(story.unmatched[b.code] || 0), formula: 'Journal lines the books keep on no position Performance measures: book-level lines, borrowings on the fund\'s facilities, and positions outside the funds read. Accounting shows them on the book.' })}>{fmtAmount(story.unmatched[b.code] || 0)}</Derived> on {b.label}</Fragment>
            ))} booked on no position this page measures (book-level lines and facility borrowing costs).
          </p>
        )}
      </Section>
    </div>
  );
}

'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import { ChartFrame } from '@tapestrai/ui';
import { pageRun } from '@/lib/deal-tabs/page-run';
import { attrBind, InspectValue } from '@/components/detail/InspectValue';
import { useSurfaceDates } from '@/components/certification/CertificationScope';
import { usePublishTab } from '@/lib/view-context';
import { useLatestRequest } from '@/lib/use-latest-request';
import { Derived, type Derivation } from '@/components/detail/DerivedValue';
import { millions } from '@/lib/deal-tabs/closing';
import { formatDay as dayOf } from '@/lib/deal-tabs/servicing';

/** A day with its year: the tab spans past closes and draws a year or more out. */
const formatDay = (iso: string) => dayOf(iso, true);
import { FUNDING_TAB, fundingTab, loadFunding, type DealFundingView } from '@/lib/deal-tabs/funding';

export { FUNDING_TAB };

type Row = DealFundingView['rows'][number];
type StepItem = DealFundingView['calendar']['steps'][number];
type Ladder = DealFundingView['ladders'][number];

const money = (n: number | null | undefined) => (n == null ? '—' : n < 0 ? `−${millions(-n)}` : millions(n));
const STATUS_TEXT: Record<string, string> = { done: 'Done', overdue: 'Overdue', due: 'Due soon', upcoming: 'Upcoming', unset: 'No notice term' };
const STATUS_TONE: Record<string, string> = { done: 'ok', overdue: 'breach', due: 'near', upcoming: 'na', unset: 'near' };
const PLAN_STATUS: Record<string, string> = { DRAFT: 'Draft', APPROVED: 'Approved', ISSUED: 'Issued', FUNDED: 'Funded', PROJECTED: 'Projected' };

/**
 * The deal's Funding tab: how each fund pays for its share, the steps counted back from the close
 * and what the funding does to each fund's free cash. It runs the Operations hub's own views on the
 * deal's funds, so every figure here reads as it does there.
 */
export function DealFunding({ dealId, closeDate, fundIds }: { dealId: string; closeDate?: string | null; fundIds: string[] }) {
  const { asOfDate, knowledgeDate } = useSurfaceDates();
  const [view, setView] = useState<DealFundingView | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const key = fundIds.slice().sort().join(',');

  const latest = useLatestRequest();
  const load = useCallback(async () => {
    const request = latest.begin();
    setLoading(true);
    setError(null);
    const result = await loadFunding(pageRun(request.signal), { dealId, fundIds: key ? key.split(',') : [], asOfDate, knowledgeDate });
    if (!request.current(result) || 'aborted' in result) return;
    setLoading(false);
    if ('error' in result) { setError(result.error); return; }
    setView(result.value);
  }, [latest, dealId, key, asOfDate, knowledgeDate]);
  useEffect(() => { void load(); }, [load]);

  usePublishTab('funding', useMemo(() => fundingTab(loading && !view ? null : view, closeDate), [view, loading, closeDate]));

  if (error && !view) return <div className="xp-error">Could not load the funding: {error}</div>;
  if (!view) return <div className="xp-empty">Loading funding…</div>;

  const live = view.rows.filter((r) => !r.stale);
  const stale = view.rows.filter((r) => r.stale);
  const plan = (r: Row, code: string, name: string) => (r.kind === 'NEW_DEAL' ? attrBind(r.id, 'DEAL_FUNDING_PLAN', code, name, r.fund) : null);
  const partHow = (title: string, value: number, pick: (r: Row) => number, code: string, name: string): Derivation => ({
    title, value: money(value), formula: 'Added up over every fund funding plan and delayed draw share for the deal, leaving out stale plans.',
    rows: live.map((r) => ({ label: r.fund, sub: r.kind === 'NEW_DEAL' ? 'Deal funding' : 'Delayed draw', value: money(pick(r)), bind: plan(r, code, name) })),
  });
  const open = view.calendar.steps.filter((x) => !x.step.done);
  const stepsHow = (title: string, list: StepItem[], formula: string): Derivation => ({
    title, value: String(list.length), formula,
    rows: list.map(({ event, step }) => ({ label: step.label, sub: event.fund, value: step.dueBy ? formatDay(step.dueBy) : 'Not set' })),
  });

  return (
    <div className="da da-funding">
      <section className="da-sec">
        <div className="da-sechead">
          <h2>Funding</h2>
          {live.length > 0 && <span className={view.notReady || view.calendar.overdue ? 'da-st breach' : view.calendar.dueSoon || view.calendar.unset ? 'da-st near' : 'da-st ok'}>{view.notReady ? `${view.notReady} not ready` : 'Ready'}</span>}
        </div>
        <div className="da-ribbon" style={{ marginTop: 12 }}>
          <div className="da-facts five">
            <div className="da-fact">
              <span>Target close</span>
              <strong><InspectValue bind={attrBind(dealId, 'DEAL', 'DEAL_TARGET_CLOSE_DATE', 'Target Close Date')} value={closeDate}>{closeDate ? formatDay(closeDate) : '—'}</InspectValue></strong>
              <small>{view.rows.length ? `${new Set(view.rows.map((r) => r.fundId)).size} funds` : 'No funding plan'}</small>
            </div>
            <div className="da-fact">
              <span>To fund</span>
              <strong><Derived name="To fund" how={() => partHow('To fund', view.total, (r) => r.amount, 'FUNDING_CASH_AMOUNT', 'From Cash')}>{money(view.total)}</Derived></strong>
              <small>Cash <Derived name="From cash" how={() => partHow('From cash', view.cash, (r) => r.cash, 'FUNDING_CASH_AMOUNT', 'From Cash')}>{money(view.cash)}</Derived>{stale.length > 0 && <> · <Derived name="Plans past their close date" how={() => ({ title: 'Plans past their close date, left out', value: String(stale.length), formula: 'A funding plan still open after its close date is left out of the totals until it is funded, withdrawn or given a new date.', rows: stale.map((r) => ({ label: r.fund, sub: r.date ? formatDay(r.date) : 'Not dated', value: money(r.amount), bind: plan(r, 'FUNDING_CASH_AMOUNT', 'From Cash') })) })}>{stale.length}</Derived> past close, left out</>}</small>
            </div>
            <div className="da-fact">
              <span>From leverage lines</span>
              <strong><Derived name="From leverage lines" how={() => partHow('From leverage lines', view.line, (r) => r.line, 'FUNDING_LINE_AMOUNT', 'From Leverage Line')}>{money(view.line)}</Derived></strong>
              <small>Calls <Derived name="From capital calls" how={() => partHow('From capital calls', view.call, (r) => r.call, 'FUNDING_CALL_AMOUNT', 'From Capital Call')}>{money(view.call)}</Derived></small>
            </div>
            <div className="da-fact">
              <span>Steps overdue</span>
              <strong className={view.calendar.overdue ? 'dn' : undefined}><Derived name="Steps overdue" how={() => stepsHow('Steps overdue', open.filter((x) => x.step.status === 'overdue'), 'Open steps whose last day has passed.')}>{view.calendar.overdue}</Derived></strong>
              <small>Due soon <Derived name="Steps due soon" how={() => stepsHow('Steps due in five business days', open.filter((x) => x.step.status === 'due'), 'Open steps whose last day is within five business days.')}>{view.calendar.dueSoon}</Derived></small>
            </div>
            <div className="da-fact">
              <span>Funds pushed below buffer</span>
              <strong className={view.ladders.some((l) => l.pushesBelow) ? 'dn' : undefined}><Derived name="Funds pushed below buffer" how={() => ({ title: 'Funds this deal takes below their buffer', value: String(view.ladders.filter((l) => l.pushesBelow).length), formula: 'Funds whose lowest free cash from the close to eight weeks after is below their minimum buffer with the deal, and above it without.', rows: view.ladders.map((l) => ({ label: l.fund, value: l.pushesBelow ? 'Below with the deal' : l.belowAnyway ? 'Below without it too' : 'Stays above' })) })}>{view.ladders.filter((l) => l.pushesBelow).length}</Derived></strong>
              <small>of {view.ladders.length}</small>
            </div>
          </div>
        </div>
      </section>

      {error && <div className="xp-error">Could not refresh: {error}</div>}
      {!view.rows.length ? <div className="xp-empty">No fund has a funding plan for this deal. Plans are made when the allocation is committed.</div> : (
        <>
          <section className="da-sec">
            <div className="da-sechead"><h2>Each fund&apos;s funding</h2></div>
            <div className="da-gridwrap">
              <table className="da-grid">
                <thead><tr><th>Fund</th><th>Date</th><th className="num">Amount</th><th className="num">From cash</th><th className="num">From line</th><th className="num">From call</th><th>Status</th><th>Ready</th></tr></thead>
                <tbody>
                  {view.rows.map((r) => (
                    <tr key={r.id}>
                      <td>{r.fund}<br /><small className="fd-muted">{r.kind === 'NEW_DEAL' ? 'Deal funding' : 'Delayed draw'}</small></td>
                      <td style={{ whiteSpace: 'nowrap' }}>{r.date ? <InspectValue bind={r.kind === 'NEW_DEAL' ? attrBind(dealId, 'DEAL', 'DEAL_TARGET_CLOSE_DATE', 'Target Close Date') : attrBind(r.id.split('|')[0], 'EXPECTED_DRAW', 'DRAW_DATE', 'Date')} value={r.date}>{formatDay(r.date)}</InspectValue> : '—'}</td>
                      <td className="num"><Derived name={`Funding of ${r.fund}`} how={() => ({ title: `${r.fund}: funding`, value: money(r.amount), formula: 'Cash plus leverage line plus capital call on the funding plan.', rows: [{ label: 'From cash', value: money(r.cash), bind: plan(r, 'FUNDING_CASH_AMOUNT', 'From Cash') }, { label: 'From leverage line', value: money(r.line), bind: plan(r, 'FUNDING_LINE_AMOUNT', 'From Leverage Line') }, { label: 'From capital call', value: money(r.call), bind: plan(r, 'FUNDING_CALL_AMOUNT', 'From Capital Call') }] })}>{money(r.amount)}</Derived></td>
                      {([['cash', 'FUNDING_CASH_AMOUNT', 'From Cash'], ['line', 'FUNDING_LINE_AMOUNT', 'From Leverage Line'], ['call', 'FUNDING_CALL_AMOUNT', 'From Capital Call']] as const).map(([k, code, name]) => (
                        <td key={k} className="num">{r[k] ? (plan(r, code, name) ? <InspectValue bind={plan(r, code, name)} value={money(r[k])}>{money(r[k])}</InspectValue> : <Derived name={name} how={() => ({ title: `${r.fund}: ${name.toLowerCase()}`, value: money(r[k]), formula: 'A delayed draw is funded from cash.' })}>{money(r[k])}</Derived>) : <span className="fd-muted">—</span>}</td>
                      ))}
                      <td>{plan(r, 'FUNDING_STATUS', 'Status') ? <InspectValue bind={plan(r, 'FUNDING_STATUS', 'Status')} value={PLAN_STATUS[r.status] ?? r.status}><span className={`da-st ${r.status === 'DRAFT' ? 'na' : 'ok'}`}>{PLAN_STATUS[r.status] ?? r.status}</span></InspectValue> : <span className="da-st ok">{PLAN_STATUS[r.status] ?? r.status}</span>}</td>
                      <td><Derived name={`Readiness of ${r.fund}`} how={() => ({ title: `Is ${r.fund} ready to fund?`, value: r.ready ? 'Ready' : 'Not ready', formula: 'Every check must pass.', rows: r.checks.map((c) => ({ label: c.label, sub: c.note, value: c.ok ? 'Pass' : 'Fail' })) })}><span className={`da-st ${r.ready ? 'ok' : 'breach'}`}>{r.ready ? 'Ready' : r.stale ? 'Past close date' : `${r.checks.filter((c) => !c.ok).length} to do`}</span></Derived></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>

          <section className="da-sec">
            <div className="da-sechead"><h2>Steps to the close</h2><span className="fd-muted">Counted back from the close in business days</span></div>
            <StepTimeline steps={view.calendar.steps} asOf={asOfDate} close={closeDate ?? null} />
            <div className="da-gridwrap">
              <table className="da-grid">
                <thead><tr><th>Do by</th><th>Step</th><th>Fund</th><th className="num">Lead</th><th>Status</th></tr></thead>
                <tbody>
                  {view.calendar.steps.map(({ event, step }) => {
                    const how = (): Derivation => ({
                      title: `${step.label}: ${event.fund}`, value: step.dueBy ? `By ${formatDay(step.dueBy)}` : STATUS_TEXT[step.status],
                      formula: step.lead == null ? step.note : `${formatDay(event.date)} less ${step.lead} business day${step.lead === 1 ? '' : 's'}. ${step.note}`,
                      rows: [
                        { label: 'Event date', value: formatDay(event.date), bind: event.domain === 'DEAL_FUNDING_PLAN' ? attrBind(dealId, 'DEAL', 'DEAL_TARGET_CLOSE_DATE', 'Target Close Date') : attrBind(event.recordId, 'EXPECTED_DRAW', 'DRAW_DATE', 'Date') },
                        ...(step.term ? [{ label: step.term.name, sub: step.term.fund, value: step.lead == null ? 'Not set' : `${step.lead} business days`, bind: attrBind(step.term.fundId, 'FUND', step.term.code, step.term.name, step.term.fund) }] : []),
                      ],
                    });
                    return (
                      <tr key={`${event.id}|${step.label}`}>
                        <td style={{ whiteSpace: 'nowrap' }}><Derived name="Do by" how={how}>{step.dueBy ? formatDay(step.dueBy) : 'Not set'}</Derived></td>
                        <td><Derived name="Step" how={how}>{step.label}</Derived></td>
                        <td>{event.fund}</td>
                        <td className="num">{step.lead == null ? <span className="fd-muted">—</span> : <Derived name="Lead time" how={how}>{`${step.lead} bd`}</Derived>}</td>
                        <td><Derived name="Step status" how={how}><span className={`da-st ${STATUS_TONE[step.status]}`}>{STATUS_TEXT[step.status]}</span></Derived></td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </section>

          <section className="da-sec">
            <div className="da-sechead"><h2>Each fund&apos;s free cash around the close</h2><span className="fd-muted">From the Operations hub&apos;s cash ladder</span></div>
            <div className="da-gridwrap">
              <table className="da-grid">
                <thead><tr><th>Fund</th><th className="num">Deal cash</th><th className="num">Before close</th><th className="num">After close</th><th className="num">Lowest, 8 weeks</th><th className="num">Without the deal</th><th className="num">Buffer</th><th>Effect</th></tr></thead>
                <tbody>
                  {view.ladders.map((l) => <LadderRow key={l.fundId} l={l} />)}
                </tbody>
              </table>
            </div>
          </section>
        </>
      )}
    </div>
  );
}

function LadderRow({ l }: { l: Ladder }) {
  const how = (title: string, value: number | null, formula: string): () => Derivation => () => ({
    title: `${l.fund}: ${title}`, value: money(value), formula,
    rows: [
      { label: 'Close', value: l.close ? formatDay(l.close) : 'Not dated' }, { label: 'Deal cash', value: money(-l.dealCash) },
      { label: 'Before close', value: money(l.before) }, { label: 'After close', value: money(l.after) },
      { label: 'Lowest with the deal', value: money(l.lowestWith) }, { label: 'Lowest without it', value: money(l.lowestWithout) }, { label: 'Minimum buffer', value: money(l.buffer) },
    ],
  });
  const cell = (n: number | null, title: string, formula: string, tone?: boolean) => (n == null ? <span className="fd-muted">—</span> : <Derived name={title} how={how(title, n, formula)}><span className={tone ? 'fd-dn' : undefined}>{money(n)}</span></Derived>);
  return (
    <tr>
      <td>{l.fund}{l.close ? <><br /><small className="fd-muted">closes {formatDay(l.close)}</small></> : null}</td>
      <td className="num">{cell(-l.dealCash, 'Deal cash', 'The cash part of the fund’s funding and delayed draws for this deal: what leaves free cash.')}</td>
      <td className="num">{cell(l.before, 'Free cash before the close', 'Closing free cash of the ladder bucket before the one the close falls in.')}</td>
      <td className="num">{cell(l.after, 'Free cash after the close', 'Closing free cash of the ladder bucket the close falls in.', l.after != null && l.after < l.buffer)}</td>
      <td className="num">{cell(l.lowestWith, 'Lowest free cash with the deal', 'The lowest bucket closing from the close to eight weeks after it.', l.lowestWith != null && l.lowestWith < l.buffer)}</td>
      <td className="num">{cell(l.lowestWithout, 'Lowest free cash without the deal', 'The same ladder with this deal’s fundings and draws left out.', l.lowestWithout != null && l.lowestWithout < l.buffer)}</td>
      <td className="num">{cell(l.buffer, 'Minimum buffer', 'The fund’s Minimum Cash Buffer, with its vehicles’.')}</td>
      <td><Derived name="Effect on the buffer" how={how('effect', l.lowestWith, 'Below with the deal and above without it means the deal takes the fund below its buffer.')}><span className={`da-st ${l.pushesBelow ? 'breach' : l.belowAnyway ? 'near' : 'ok'}`}>{l.close == null ? 'Not dated' : l.pushesBelow ? 'Takes it below buffer' : l.belowAnyway ? 'Below buffer anyway' : 'Stays above buffer'}</span></Derived></td>
    </tr>
  );
}

/** The steps on a line from today to the close: one mark per step, coloured by where it stands. */
function StepTimeline({ steps, asOf, close }: { steps: StepItem[]; asOf: string; close: string | null }) {
  const dated = steps.filter((x) => x.step.dueBy);
  if (!dated.length && !close) return null;
  const days = [asOf, ...(close ? [close] : []), ...dated.map((x) => x.step.dueBy!)].sort();
  const from = days[0]; const to = days[days.length - 1];
  const t = (d: string) => Date.parse(`${d}T00:00:00Z`);
  const span = Math.max(1, t(to) - t(from));
  const tone: Record<string, string> = { done: '#1b6f46', overdue: '#b3261e', due: '#b7791f', upcoming: '#5c6b7a', unset: '#b7791f' };
  return (
    <ChartFrame className="fd-timeline" label="Steps from today to the close" height={92}>
      {({ width }) => {
        const pad = { l: 24, r: 24 };
        const x = (d: string) => pad.l + (t(d) - t(from)) / span * (width - pad.l - pad.r);
        const anchor = (at: number) => (at < 90 ? 'start' : at > width - 90 ? 'end' : 'middle');
        const RANK = ['overdue', 'due', 'unset', 'upcoming', 'done'];
        const byDay = new Map<string, StepItem[]>();
        for (const s of dated) byDay.set(s.step.dueBy!, [...(byDay.get(s.step.dueBy!) ?? []), s]);
        return (
          <g>
            <line x1={pad.l} x2={width - pad.r} y1={46} y2={46} stroke="var(--line)" strokeWidth={2} />
            <line x1={x(asOf)} x2={x(asOf)} y1={22} y2={70} stroke="#0b5d73" strokeDasharray="3 3" />
            <text x={x(asOf)} y={86} textAnchor={anchor(x(asOf))} fontSize={12} fill="#0b5d73">{`Today ${formatDay(asOf)}`}</text>
            {close && <><line x1={x(close)} x2={x(close)} y1={22} y2={70} stroke="var(--ink-2)" strokeWidth={2} /><text x={x(close)} y={16} textAnchor={anchor(x(close))} fontSize={12} fill="var(--ink-2)">{`Close ${formatDay(close)}`}</text></>}
            {[...byDay.entries()].map(([d, list]) => {
              const worst = [...list].sort((p, q) => RANK.indexOf(p.step.status) - RANK.indexOf(q.step.status))[0];
              return (
                <g key={d}>
                  <circle cx={x(d)} cy={46} r={6} fill={tone[worst.step.status]}>
                    <title>{list.map((s) => `${s.step.label} (${s.event.fund}): by ${formatDay(d)}, ${STATUS_TEXT[s.step.status]}`).join('; ')}</title>
                  </circle>
                  {list.length > 1 && <text x={x(d)} y={34} textAnchor={anchor(x(d))} fontSize={12} fill="var(--ink-2)">{`${list.length} steps`}</text>}
                </g>
              );
            })}
          </g>
        );
      }}
    </ChartFrame>
  );
}

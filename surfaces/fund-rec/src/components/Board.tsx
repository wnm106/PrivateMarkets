
import { useEffect, useMemo, useState, type MouseEvent, type ReactNode } from 'react';
import type { SurfaceDerivation } from '@tapestrai/surface-sdk';
import { SurfaceLink, useSurfaceHost } from '@tapestrai/surface-sdk/react';
import { loadBoard } from '../lib/data';
import { HEALTH_LABEL, dayCount, healthTone, millions, percent, shortDate } from '../lib/format';
import { boardTabs } from '../lib/publish';
import type { FundRecBoardView as Board, FundRecSummary, StageState } from '../lib/types';

const FILTERS = [
  ['all', 'All funds'],
  ['attention', 'Needs attention'],
  ['AWAITING_PACK', 'Awaiting pack'],
  ['IN_REVIEW', 'In review'],
  ['CERTIFIED', 'Certified'],
] as const;

type Filter = (typeof FILTERS)[number][0];

const STAGE_TONE: Record<StageState, 'ok' | 'near' | 'breach' | 'na'> = { done: 'ok', ready: 'ok', open: 'near', blocked: 'breach', waiting: 'na' };
const STAGE_WORD: Record<StageState, string> = { done: 'Done', ready: 'Ready', open: 'To settle', blocked: 'With admin', waiting: 'Not on file' };

/** A count on the ribbon: right-click lists the funds it counts (host.inspectDerived). */
function Counted({ title, value, formula, funds, children, className }: { title: string; value: string; formula: string; funds: FundRecSummary[]; children: ReactNode; className: string }) {
  const host = useSurfaceHost();
  const derivation = (): SurfaceDerivation => ({
    title,
    value,
    formula,
    rows: funds.slice(0, 40).map((row) => ({ label: row.fundName, sub: `${row.periodLabel} · ${HEALTH_LABEL[row.health] ?? row.health}`, value: row.healthNote })),
    more: Math.max(0, funds.length - 40),
  });
  return (
    <div
      className={`${className} attr-inspectable`}
      data-derived
      title="Right-click to see how it is worked out"
      onContextMenu={(event: MouseEvent) => { event.preventDefault(); host.inspectDerived(derivation()); }}
    >
      {children}
    </div>
  );
}

type Row = NonNullable<SurfaceDerivation['rows']>[number];

/**
 * A board cell worked out from the fund's close: right-click opens how (host.inspectDerived),
 * with the facts behind it. The close itself, with every statement line's sources, is one
 * click away on the fund.
 */
function Derived({ title, value, formula, rows, children, as = 'span' }: { title: string; value: string; formula: string; rows: Row[]; children: ReactNode; as?: 'span' | 'div' }) {
  const host = useSurfaceHost();
  const Tag = as;
  return (
    <Tag
      className="attr-inspectable"
      data-derived
      title="Right-click to see how it is worked out"
      onContextMenu={(event: MouseEvent) => { event.preventDefault(); host.inspectDerived({ title, value, formula, rows }); }}
    >
      {children}
    </Tag>
  );
}

const fundLine = (row: FundRecSummary): Row => ({ label: row.fundName, sub: row.periodLabel, value: row.frequency === 'MONTHLY' ? 'Monthly' : 'Quarterly' });

/** Every fund's current close. Choosing a fund opens its close on this surface (?fund=). */
export function FundRecBoard() {
  const host = useSurfaceHost();
  const asOfDate = host.asOfDate;
  const knowledgeDate = host.knowledgeDate;
  const [board, setBoard] = useState<Board | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [filter, setFilter] = useState<Filter>('all');
  const [frequency, setFrequency] = useState<'ALL' | 'MONTHLY' | 'QUARTERLY'>('ALL');

  host.useCrumbs([{ label: 'Reconciliation' }]);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    void loadBoard(host, { asOfDate, knowledgeDate }).then((result) => {
      if (cancelled) return;
      if (result.error) setError(result.error);
      else { setBoard(result.board); setError(null); }
      setLoading(false);
    });
    return () => { cancelled = true; };
    // The host object changes with the dates; the dates are what the board reads at.
  }, [asOfDate, knowledgeDate]);

  host.usePublishTabs(useMemo(() => boardTabs(board), [board]));
  host.usePublishFocus(null);
  const fundHref = (fundId: string, tab?: string) => `${host.basePath}?fund=${encodeURIComponent(fundId)}${tab ? `&tab=${tab}` : ''}`;
  const all = board?.funds ?? [];

  const rows = useMemo(() => (board?.funds || []).filter((row) => {
    if (frequency !== 'ALL' && row.frequency !== frequency) return false;
    if (filter === 'all') return true;
    if (filter === 'attention') return row.atRisk || row.health === 'BLOCKED' || row.priorOpen;
    return row.health === filter;
  }), [board, filter, frequency]);

  const totals = board?.totals;
  const closed = totals ? totals.certified : 0;
  const count = totals?.funds || 0;
  const matrix = board?.funds.length ? board.funds[0].readiness.map((item) => item.key) : [];

  return (
    <div className="view-fade da fund-rec">
      <header className="da-ribbon">
        <div className="da-title">
          <span className="da-chip">Close</span>
          <h1>Reconciliation</h1>
          <p>Where every fund stands in its monthly or quarterly close, as of {shortDate(asOfDate)}. Each close runs the same five stages, from the administrator&apos;s pack to a certified NAV.</p>
        </div>
        <div className="da-facts five">
          <Counted className="da-fact big" title="Funds closing" value={String(count)} formula="Every fund with a close calendar, for the period now closing." funds={all}><span>Funds closing</span><strong>{loading ? '—' : count}</strong></Counted>
          <Counted className="da-fact" title="Awaiting pack" value={String(totals?.awaitingPack ?? 0)} formula="Funds whose administrator pack for the period is not on file." funds={all.filter((row) => row.health === 'AWAITING_PACK')}><span>Awaiting pack</span><strong>{totals?.awaitingPack ?? '—'}</strong></Counted>
          <Counted className="da-fact" title="In review" value={String(totals?.inReview ?? 0)} formula="Funds with the pack on file and the close still being reviewed." funds={all.filter((row) => row.health === 'IN_REVIEW')}><span>In review</span><strong>{totals?.inReview ?? '—'}</strong></Counted>
          <Counted className="da-fact" title="Blocked" value={String(totals?.blocked ?? 0)} formula="Funds whose close cannot proceed: a statement break, or an item with the administrator." funds={all.filter((row) => row.health === 'BLOCKED')}><span>Blocked</span><strong>{totals?.blocked ?? '—'}</strong><small>{totals ? `${totals.breaks} breaks, ${totals.withAdmin} with admin` : ''}</small></Counted>
          <Counted className="da-fact" title="At risk" value={String(totals?.atRisk ?? 0)} formula="Funds that will miss their certify-by date at the current pace." funds={all.filter((row) => row.atRisk)}><span>At risk</span><strong>{totals?.atRisk ?? '—'}</strong><small>{totals ? `${totals.openItems} items to decide` : ''}</small></Counted>
        </div>
        <Counted className="da-holdbox" title="NAVs certified" value={`${closed} of ${count}`} formula="Funds whose NAV for the period now closing is certified, out of every fund closing." funds={all.filter((row) => row.certified)}>
          <div className="da-holdtop"><span>NAVs certified</span><b>{closed} of {count}</b></div>
          <div className="da-bar"><i style={{ width: `${count ? (closed / count) * 100 : 0}%` }} /></div>
          <p>{totals && totals.notReady ? `${totals.notReady} fund${totals.notReady === 1 ? '' : 's'} missing inputs the reconciliation needs.` : 'Every fund has the inputs it needs.'}</p>
        </Counted>
      </header>

      {error && <div className="xp-error">{error}</div>}
      {loading && !board && <div className="xp-empty">Loading closes…</div>}
      {board && !board.funds.length && (
        <div className="xp-empty">No fund has a close calendar. Set a close frequency on a fund record to put it on this board.</div>
      )}

      <ol className="rec-process" aria-label="How a close runs">
        {(board?.process ?? []).map((stage, index) => (
          <li key={stage.key}>
            <span className="rec-stage-num" aria-label={`Step ${index + 1}`} />
            <span><b>{stage.label}</b><small>{stage.question}</small></span>
          </li>
        ))}
      </ol>

      {board && board.funds.length > 0 && (
        <>
          <div className="da-tabs" role="tablist" aria-label="Filter closes">
            {FILTERS.map(([key, label]) => (
              <button key={key} type="button" role="tab" aria-selected={filter === key} className={filter === key ? 'on' : ''} onClick={() => setFilter(key)}>{label}</button>
            ))}
            <label className="da-tabsel">
              Frequency
              <select value={frequency} onChange={(event) => setFrequency(event.target.value as typeof frequency)}>
                <option value="ALL">All</option>
                <option value="MONTHLY">Monthly</option>
                <option value="QUARTERLY">Quarterly</option>
              </select>
            </label>
          </div>

          <section className="da-sec">
            <div className="da-sechead">
              <h2>Current closes</h2>
              <p>Each fund is shown for the period now closing. Continue opens the close on its first stage with something to settle.</p>
            </div>
            <div className="da-gridwrap">
              <table className="da-grid">
                <thead>
                  <tr>
                    <th>Fund</th><th>Close</th><th>Certify by</th><th>Status</th><th>Stages</th>
                    <th className="num">Breaks</th><th className="num">Items open</th><th className="num">With admin</th>
                    <th className="num">NAV ($M)</th><th>Inputs</th><th>Next step</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((row) => (
                    <tr key={row.fundId}>
                      <td>
                        <b><SurfaceLink href={fundHref(row.fundId)}>{row.fundName}</SurfaceLink></b>
                        <small>{row.strategy || '—'}</small>
                      </td>
                      <td><Derived title={`${row.fundName}: close`} value={row.periodLabel} formula="The period now closing: the latest period end on the fund's close calendar (monthly, or each quarter end) on or before As Of." rows={[fundLine(row), { label: 'Period end', value: shortDate(row.periodEnd) }, { label: 'Prior close', value: row.priorOpen ? 'Still open' : 'Certified or none' }]}>{row.periodLabel}</Derived><small>{row.frequency === 'MONTHLY' ? 'Monthly' : 'Quarterly'}{row.priorOpen ? ' · prior close open' : ''}</small></td>
                      <td><Derived title={`${row.fundName}: certify by`} value={shortDate(row.targetDate)} formula="The period end plus the fund's close lag in days, and the days left to it from As Of." rows={[fundLine(row), { label: 'Certify by', value: shortDate(row.targetDate) }, { label: 'Days to go', value: String(row.daysToTarget) }, { label: 'Steps overdue', value: String(row.overdueSteps) }]}>{shortDate(row.targetDate)}</Derived><small className={row.daysToTarget < 0 && !row.certified ? 'da-late' : ''}>{row.certified ? 'Done' : dayCount(row.daysToTarget)}</small></td>
                      <td>
                        <Derived title={`${row.fundName}: status`} value={HEALTH_LABEL[row.health] ?? row.health} formula="Certified once the NAV is certified; Awaiting pack until the administrator's statement is on file; Blocked while a statement check breaks, the roll-forward is off or an item is queried with the administrator; otherwise In review. At risk when a step is overdue or the certify-by date has passed." rows={[fundLine(row), { label: 'Why', value: row.healthNote }, { label: 'Breaks', value: String(row.breaks) }, { label: 'With admin', value: String(row.queries) }, { label: 'Steps overdue', value: String(row.overdueSteps) }, { label: 'At risk', value: row.atRisk ? 'Yes' : 'No' }]}><span className={`da-st ${healthTone(row.health, row.atRisk)}`}>{HEALTH_LABEL[row.health]}</span></Derived>
                        <small>{row.healthNote}{row.atRisk && row.health !== 'CERTIFIED' ? ' · at risk' : ''}</small>
                      </td>
                      <td>
                        <span className="rec-dots" role="list" aria-label="Stages">
                          {(row.stages ?? []).map((stage) => (
                            <i
                              key={stage.key}
                              role="listitem"
                              className={`rec-dot ${STAGE_TONE[stage.state]}`}
                              title={`${stage.number}. ${stage.label}: ${STAGE_WORD[stage.state]}. ${stage.detail}`}
                              aria-label={`${stage.label}: ${STAGE_WORD[stage.state]}`}
                            />
                          ))}
                        </span>
                        <small><Derived title={`${row.fundName}: stages`} value={`${row.stepsDone} of ${row.stepsTotal} steps`} formula="Each of the close's stages, in order, and where it stands. A stage is done when every step in it is." rows={(row.stages ?? []).map((stage) => ({ label: `${stage.number}. ${stage.label}`, sub: stage.detail, value: STAGE_WORD[stage.state] }))}>{row.stepsDone} of {row.stepsTotal} steps</Derived></small>
                      </td>
                      <td className="num"><Derived title={`${row.fundName}: breaks`} value={String(row.breaks)} formula="Statement checks that break: the administrator's figure and the one worked out from the records differ by more than the check's tolerance. Checks missing a side are counted apart." rows={[fundLine(row), { label: 'Lines that break', value: String(row.breaks) }, { label: 'Lines missing a side', value: String(row.missing) }]}>{row.breaks ? <span className="da-st breach">{row.breaks}</span> : row.missing ? <span className="da-st na">{row.missing} missing</span> : '0'}</Derived></td>
                      <td className="num"><Derived title={`${row.fundName}: items open`} value={row.itemsTotal ? `${row.itemsOpen} of ${row.itemsTotal}` : '—'} formula="Differences in this close still waiting for a decision (accept, adjust or query), out of every difference raised." rows={[fundLine(row), { label: 'Open', value: String(row.itemsOpen) }, { label: 'Raised', value: String(row.itemsTotal) }]}>{row.itemsTotal ? `${row.itemsOpen} of ${row.itemsTotal}` : '—'}</Derived></td>
                      <td className="num"><Derived title={`${row.fundName}: with admin`} value={String(row.queries)} formula="Differences queried with the administrator and not yet answered." rows={[fundLine(row), { label: 'Queried', value: String(row.queries) }]}>{row.queries || '—'}</Derived></td>
                      <td className="num"><Derived title={`${row.fundName}: NAV`} value={millions(row.navProposed ?? row.navReported)} formula="The proposed NAV: the administrator's reported net assets plus the adjustments decided in this close, in $ millions. The reported NAV shows while there is no proposal. The change is against the prior period." rows={[fundLine(row), { label: 'Proposed NAV ($M)', value: millions(row.navProposed) }, { label: 'Reported NAV ($M)', value: millions(row.navReported) }, { label: 'Change on prior', value: row.navChangePct == null ? '—' : percent(row.navChangePct, 1, true) }]}>{millions(row.navProposed ?? row.navReported)}</Derived><small>{row.navChangePct == null ? '' : `${percent(row.navChangePct, 1, true)} on prior`}</small></td>
                      <td><Derived title={`${row.fundName}: inputs`} value={row.readyForRec ? 'Ready' : `${row.gaps.length} missing`} formula="Every record the reconciliation reads for the period. Ready when each one it requires is on file." rows={row.readiness.map((item) => ({ label: item.label, value: item.ok ? 'On file' : item.required ? 'Missing' : 'Not needed' }))}>{row.readyForRec ? <span className="da-st ok">Ready</span> : <span className="da-st near">{row.gaps.length} missing</span>}</Derived></td>
                      <td>
                        {(() => {
                          const stages = row.stages ?? [];
                          const now = stages.find((stage) => stage.state === 'open' || stage.state === 'blocked') ?? stages[stages.length - 1];
                          return (
                            <>
                              <SurfaceLink href={fundHref(row.fundId)} className="btn btn-sm">{row.certified ? 'Open' : now ? `Continue: ${now.label}` : 'Open'}</SurfaceLink>
                              <small>{row.nextStep || 'None'}{row.nextDue ? ` · due ${shortDate(row.nextDue)}` : ''}</small>
                            </>
                          );
                        })()}
                      </td>
                    </tr>
                  ))}
                  {!rows.length && <tr><td colSpan={11}>No fund matches this filter.</td></tr>}
                </tbody>
              </table>
            </div>
          </section>

          <section className="da-sec">
            <div className="da-sechead">
              <h2>Reconciliation inputs</h2>
              <p>Everything the reconciliation reads for the period now closing. A gap here is a record to load, not a break.</p>
            </div>
            <div className="da-gridwrap">
              <table className="da-grid">
                <thead>
                  <tr>
                    <th>Fund</th>
                    {board.funds[0].readiness.map((item) => <th key={item.key} className="num">{item.label}</th>)}
                  </tr>
                </thead>
                <tbody>
                  {board.funds.map((row) => (
                    <tr key={row.fundId}>
                      <td><SurfaceLink href={fundHref(row.fundId, 'inputs')}>{row.fundName}</SurfaceLink></td>
                      {matrix.map((key) => {
                        const item = row.readiness.find((entry) => entry.key === key);
                        return (
                          <td key={key} className="num">
                            {!item ? '—' : (
                              <Derived title={`${row.fundName}: ${item.label}`} value={item.ok ? 'On file' : item.required ? 'Missing' : 'Not needed'} formula={`Whether ${item.label.toLowerCase()} for ${row.periodLabel} is on file, and whether this fund's reconciliation needs it.`} rows={[fundLine(row), { label: 'On file', value: item.ok ? 'Yes' : 'No' }, { label: 'Required', value: item.required ? 'Yes' : 'No' }]}>
                                {item.ok ? <span className="da-st ok">On file</span> : item.required ? <span className="da-st near">Missing</span> : <span className="da-st na">Not needed</span>}
                              </Derived>
                            )}
                          </td>
                        );
                      })}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>
        </>
      )}
    </div>
  );
}

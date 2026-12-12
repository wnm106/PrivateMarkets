
import { useEffect, useMemo, useState, type MouseEvent, type ReactNode } from 'react';
import type { SurfaceDerivation } from '@tapestrai/surface-sdk';
import { SurfaceLink, useSurfaceHost } from '@tapestrai/surface-sdk/react';
import { loadBoard } from '../lib/data';
import { HEALTH_LABEL, dayCount, healthTone, millions, percent, shortDate } from '../lib/format';
import { boardTabs } from '../lib/publish';
import type { FundRecBoardView as Board, FundRecSummary, StageState } from '../lib/types';

const FILTERS = [
  ['mine', 'My funds'],
  ['all', 'All funds'],
  ['person', 'Needs a person'],
  ['admin', 'With the administrator'],
  ['certified', 'Certified'],
] as const;

type Filter = (typeof FILTERS)[number][0];

const STAGE_TONE: Record<StageState, 'ok' | 'near' | 'breach' | 'na'> = { done: 'ok', ready: 'ok', open: 'near', blocked: 'breach', waiting: 'na' };
const STAGE_WORD: Record<StageState, string> = { done: 'Done', ready: 'Ready', open: 'To do', blocked: 'With admin', waiting: 'Waiting' };
const HOLDER: Record<FundRecSummary['holder'], string> = { controller: 'Controller', approver: 'Approver', admin: 'Administrator', agent: 'Agent', none: 'Certified' };
const person = (row: FundRecSummary) => row.holder === 'controller' || row.holder === 'approver';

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

/**
 * The close work queue: every fund's close by who has it now, the signed-in person's funds first. Choosing a fund
 * opens its close on the point it is at (?fund=). The filter is in the address (?show=).
 */
export function FundRecBoard() {
  const host = useSurfaceHost();
  const asOfDate = host.asOfDate;
  const knowledgeDate = host.knowledgeDate;
  const [board, setBoard] = useState<Board | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [show, setShow] = host.useQueryParam('show');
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
    // The host object changes with the dates; the dates the queue reads at are listed.
  }, [asOfDate, knowledgeDate]);

  host.usePublishTabs(useMemo(() => boardTabs(board), [board]));
  host.usePublishFocus(null);
  const fundHref = (fundId: string, tab?: string) => `${host.basePath}?fund=${encodeURIComponent(fundId)}${tab ? `&tab=${tab}` : ''}`;
  const all = useMemo(() => board?.funds ?? [], [board]);
  const viewer = board?.viewer ?? null;
  const isMine = (row: FundRecSummary) => Boolean(viewer) && [row.controller, row.approver].some((name) => name?.trim().toLowerCase() === viewer);
  const mineCount = board?.mine ?? 0;
  // A person with funds of their own lands on them; anyone else sees every fund.
  const filter: Filter = FILTERS.some(([key]) => key === show) ? (show as Filter) : mineCount > 0 ? 'mine' : 'all';

  const rows = useMemo(() => all.filter((row) => {
    if (frequency !== 'ALL' && row.frequency !== frequency) return false;
    if (filter === 'mine') return isMine(row);
    if (filter === 'person') return person(row);
    if (filter === 'admin') return row.holder === 'admin';
    if (filter === 'certified') return row.certified;
    return true;
    // isMine reads the viewer, which arrives with the board.
  }), [all, filter, frequency, viewer]);
  const countOf = (key: Filter) => (key === 'mine' ? mineCount : key === 'all' ? all.length : key === 'person' ? all.filter(person).length : key === 'admin' ? all.filter((row) => row.holder === 'admin').length : all.filter((row) => row.certified).length);

  const totals = board?.totals;
  const closed = totals ? totals.certified : 0;
  const count = totals?.funds || 0;
  const matrix = all.length ? all[0].readiness.map((item) => item.key) : [];
  const lane = (pick: (row: FundRecSummary) => number) => all.filter((row) => pick(row) > 0);
  const dash = (value: number | undefined) => (loading || value == null ? '—' : value);

  return (
    <div className="view-fade da fund-rec">
      <header className="da-ribbon">
        <div className="da-title">
          <span className="da-chip">Close</span>
          <h1>Reconciliation</h1>
          <p>The close work queue as of {shortDate(asOfDate)}: what needs a person, what the agent has already done, and what waits on the administrator. Every close goes through the same four sign-off points.</p>
        </div>
        <div className="da-facts five">
          <Counted className="da-fact big" title="Needs you" value={String(totals?.needs ?? 0)} formula="Entries a person has to decide, across every fund: agent findings, breaks, and review items the agent could not clear for a batch." funds={lane((row) => row.lanes.needs)}><span>Needs a person</span><strong>{dash(totals?.needs)}</strong><small>{totals ? `${totals.findings} raised by the agent` : ''}</small></Counted>
          <Counted className="da-fact" title="Confirm in a batch" value={String(totals?.confirm ?? 0)} formula="Entries below materiality whose suggested decision a second source confirms and that move nothing in NAV. A person confirms them together on the fund's decision desk." funds={lane((row) => row.lanes.confirm)}><span>Confirm in a batch</span><strong>{dash(totals?.confirm)}</strong></Counted>
          <Counted className="da-fact" title="Waiting on the administrator" value={String(totals?.waiting ?? 0)} formula="Queries sent to the administrator and not yet answered, and packs not yet received." funds={lane((row) => row.lanes.waiting)}><span>With the administrator</span><strong>{dash(totals?.waiting)}</strong><small>{totals ? `${totals.awaitingPack} pack${totals.awaitingPack === 1 ? '' : 's'} not in` : ''}</small></Counted>
          <Counted className="da-fact" title="Verified by the agent" value={String(totals?.verified ?? 0)} formula="Ties the agent looked behind and found sound, across every fund. Nothing is asked of a person on these." funds={lane((row) => row.lanes.verified)}><span>Verified by the agent</span><strong>{dash(totals?.verified)}</strong></Counted>
          <Counted className="da-fact" title="Ready for sign-off" value={String((totals?.toSubmit ?? 0) + (totals?.toCertify ?? 0))} formula="Funds with nothing left to settle: the review can be submitted, or it is submitted and the NAV can be certified." funds={all.filter((row) => row.action.label === 'Submit the review' || row.action.label === 'Certify')}><span>Ready for sign-off</span><strong>{dash(totals ? totals.toSubmit + totals.toCertify : undefined)}</strong><small>{totals ? `${totals.toSubmit} to submit, ${totals.toCertify} to certify` : ''}</small></Counted>
        </div>
        <Counted className="da-holdbox" title="NAVs certified" value={`${closed} of ${count}`} formula="Funds whose NAV for the period now closing is certified, out of every fund closing." funds={all.filter((row) => row.certified)}>
          <div className="da-holdtop"><span>NAVs certified</span><b>{closed} of {count}</b></div>
          <div className="da-bar"><i style={{ width: `${count ? (closed / count) * 100 : 0}%` }} /></div>
          <p>{totals && totals.atRisk ? `${totals.atRisk} fund${totals.atRisk === 1 ? ' is' : 's are'} at risk of missing the certify-by date.` : 'No fund is at risk of missing its date.'}</p>
        </Counted>
      </header>

      {error && <div className="xp-error">{error}</div>}
      {loading && !board && <div className="xp-empty">Loading closes…</div>}
      {board && !board.funds.length && (
        <div className="xp-empty">No fund has a close calendar. Set a close frequency on a fund record to put it in this queue.</div>
      )}

      <ol className="rec-process" aria-label="The four sign-off points">
        {(board?.process ?? []).map((stage, index) => (
          <li key={stage.key}>
            <span className="rec-stage-num" aria-label={`Point ${index + 1}`} />
            <span><b>{stage.label}</b><small>{stage.who === 'Agent' ? 'The agent' : `A person: the ${stage.who.toLowerCase()}`}. {stage.question}</small></span>
          </li>
        ))}
      </ol>

      {board && board.funds.length > 0 && (
        <>
          <div className="da-tabs" role="tablist" aria-label="Filter the queue">
            {FILTERS.filter(([key]) => key !== 'mine' || mineCount > 0).map(([key, label]) => (
              <button key={key} type="button" role="tab" aria-selected={filter === key} className={filter === key ? 'on' : ''} onClick={() => setShow(key)}>{label}<i className="da-count">{countOf(key)}</i></button>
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
              <h2>{filter === 'mine' ? 'Your funds' : 'Work queue'}</h2>
              <p>
                Funds a person has to act on come first, the most NAV at stake at the top; then funds with the administrator, then the agent, then certified.
                {mineCount === 0 && viewer ? ' No fund names you as its controller or approver yet: set Fund Controller and NAV Approver on the fund record to get a queue of your own.' : ''}
              </p>
            </div>
            <div className="da-gridwrap">
              <table className="da-grid rec-queue">
                <thead>
                  <tr>
                    <th>Fund</th><th>Close</th><th>Sign-off points</th><th>With</th>
                    <th className="num">Needs you</th><th className="num">Confirm</th><th className="num">With admin</th><th className="num">Verified</th>
                    <th>Largest open</th><th className="num">NAV ($M)</th><th>Next</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((row) => {
                    const pointRows = (row.stages ?? []).map((stage) => ({ label: `${stage.number}. ${stage.label}`, sub: `${stage.owner} · due ${shortDate(stage.due)} · ${stage.detail}`, value: STAGE_WORD[stage.state] }));
                    const lanes = [fundLine(row), { label: 'Needs you', value: String(row.lanes.needs) }, { label: 'Confirm in a batch', value: String(row.lanes.confirm) }, { label: 'Waiting on the administrator', value: String(row.lanes.waiting) }, { label: 'Verified by the agent', value: String(row.lanes.verified) }, { label: 'Agent findings open', value: String(row.lanes.findings) }];
                    const late = row.daysToTarget < 0 && !row.certified;
                    return (
                      <tr key={row.fundId} className={isMine(row) ? 'rec-mine' : ''}>
                        <td>
                          <b><SurfaceLink href={fundHref(row.fundId)}>{row.fundName}</SurfaceLink></b>
                          <small>
                            <Derived title={`${row.fundName}: accountable`} value={row.controller ?? 'No controller named'} formula="Who the fund names as accountable for its close (Fund Controller) and who certifies its NAV (NAV Approver), each a sign-in email on the fund record. My funds lists the funds that name you as either." rows={[fundLine(row), { label: 'Controller', value: row.controller ?? 'Not named' }, { label: 'Approver', value: row.approver ?? 'Not named' }, { label: 'Second person certifies', value: row.twoPerson ? 'Yes' : 'No' }]}>
                              {row.controller ?? 'No controller named'}
                            </Derived>
                          </small>
                        </td>
                        <td>
                          <Derived title={`${row.fundName}: close`} value={row.periodLabel} formula="The period now closing, and the date its NAV is due to be certified: the period end plus the fund's close lag in days." rows={[fundLine(row), { label: 'Period end', value: shortDate(row.periodEnd) }, { label: 'Certify by', value: shortDate(row.targetDate) }, { label: 'Days to go', value: String(row.daysToTarget) }, { label: 'Prior close', value: row.priorOpen ? 'Still open' : 'Certified or none' }]}>{row.periodLabel}</Derived>
                          <small className={late ? 'da-late' : ''}>{row.certified ? 'Certified' : `Certify by ${shortDate(row.targetDate)}, ${dayCount(row.daysToTarget)}`}{row.priorOpen ? ' · prior close open' : ''}</small>
                        </td>
                        <td>
                          <Derived as="div" title={`${row.fundName}: sign-off points`} value={`${(row.stages ?? []).filter((stage) => stage.state === 'done').length} of ${(row.stages ?? []).length} done`} formula="The four sign-off points in order, who has each and when it is due. The agent does Pack in and Agent review; a person does Controller review and Certify." rows={pointRows}>
                            <span className="rec-points" role="list" aria-label="Sign-off points">
                              {(row.stages ?? []).map((stage) => (
                                <span key={stage.key} role="listitem" className={`rec-point ${STAGE_TONE[stage.state]}`} title={`${stage.number}. ${stage.label}: ${STAGE_WORD[stage.state]}. ${stage.detail}`}>
                                  <i className={`rec-dot ${STAGE_TONE[stage.state]}`} aria-hidden />{stage.label}
                                </span>
                              ))}
                            </span>
                          </Derived>
                        </td>
                        <td>
                          <Derived title={`${row.fundName}: with`} value={HOLDER[row.holder]} formula="Who has the close now. The controller while anything needs a person or the review can be submitted; the approver once it is submitted; the administrator while the pack is awaited or only queries are open; the agent until it has reviewed the pack." rows={[fundLine(row), { label: 'Status', value: HEALTH_LABEL[row.health] ?? row.health }, { label: 'Why', value: row.healthNote }, { label: 'Agent has reviewed', value: row.agentReviewed ? 'Yes' : 'No' }, { label: 'Review submitted by', value: row.submittedBy ?? 'Not submitted' }, { label: 'At risk', value: row.atRisk ? 'Yes' : 'No' }]}>
                            <span className={`da-st ${row.holder === 'none' ? 'ok' : person(row) ? 'near' : row.holder === 'admin' ? healthTone(row.health, row.atRisk) : 'na'}`}>{HOLDER[row.holder]}</span>
                          </Derived>
                          <small>{row.healthNote}{row.atRisk && !row.certified ? ' · at risk' : ''}</small>
                        </td>
                        <td className="num"><Derived title={`${row.fundName}: needs you`} value={String(row.lanes.needs)} formula="Entries a person decides on this close: agent findings, breaks, and review items that are material, unconfirmed, or that the agent suggests adjusting or querying." rows={lanes}>{row.lanes.needs ? <span className="da-st breach">{row.lanes.needs}</span> : '0'}</Derived></td>
                        <td className="num"><Derived title={`${row.fundName}: confirm in a batch`} value={String(row.lanes.confirm)} formula="Entries below materiality whose suggested decision a second source confirms and that move nothing in NAV." rows={lanes}>{row.lanes.confirm || '0'}</Derived></td>
                        <td className="num"><Derived title={`${row.fundName}: with the administrator`} value={String(row.lanes.waiting)} formula="Queries sent to the administrator and not yet answered, or the pack itself while it is not in." rows={lanes}>{row.lanes.waiting || '0'}</Derived></td>
                        <td className="num"><Derived title={`${row.fundName}: verified by the agent`} value={String(row.lanes.verified)} formula="Ties the agent looked behind and found sound. Open the fund's Agent review tab to read what it compared each with." rows={lanes}>{row.agentReviewed ? row.lanes.verified : <span className="da-st na">Not reviewed</span>}</Derived></td>
                        <td>
                          <Derived title={`${row.fundName}: largest open`} value={row.top?.title ?? 'Nothing'} formula="The entry needing a person with the most NAV at stake, and the NAV at stake across everything that needs a person on this close." rows={[fundLine(row), { label: 'Largest', value: row.top?.title ?? 'Nothing' }, { label: 'Its NAV at stake ($M)', value: row.top ? millions(row.top.exposure) : '—' }, { label: 'At stake in total ($M)', value: millions(row.atStake) }]}>
                            {row.top ? row.top.title : '—'}
                          </Derived>
                          <small>{row.top && row.top.exposure ? `${millions(row.top.exposure)}M at stake${row.top.kind === 'finding' ? ' · raised by the agent' : ''}` : row.top?.kind === 'finding' ? 'Raised by the agent' : ''}</small>
                        </td>
                        <td className="num"><Derived title={`${row.fundName}: NAV`} value={millions(row.navProposed ?? row.navReported)} formula="The proposed NAV: the administrator's reported net assets plus the adjustments decided in this close, in $ millions. The reported NAV shows while there is no proposal. The change is against the prior period." rows={[fundLine(row), { label: 'Proposed NAV ($M)', value: millions(row.navProposed) }, { label: 'Reported NAV ($M)', value: millions(row.navReported) }, { label: 'Change on prior', value: row.navChangePct == null ? '—' : percent(row.navChangePct, 1, true) }]}>{millions(row.navProposed ?? row.navReported)}</Derived><small>{row.navChangePct == null ? '' : `${percent(row.navChangePct, 1, true)} on prior`}</small></td>
                        <td>
                          <SurfaceLink href={fundHref(row.fundId, row.action.tab)} className={`btn btn-sm${person(row) ? ' btn-primary' : ''}`}>{row.action.label}</SurfaceLink>
                        </td>
                      </tr>
                    );
                  })}
                  {!rows.length && <tr><td colSpan={11}>{filter === 'mine' ? 'None of your funds is closing.' : 'No fund matches this filter.'}</td></tr>}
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
                    {all[0].readiness.map((item) => <th key={item.key} className="num">{item.label}</th>)}
                  </tr>
                </thead>
                <tbody>
                  {rows.map((row) => (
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

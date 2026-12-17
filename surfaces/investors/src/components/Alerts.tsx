'use client';

import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useSurfaceHost } from '@tapestrai/surface-sdk/react';
import type { SurfaceGridColumn } from '@tapestrai/surface-sdk';
import { day, pct } from '../lib/format';
import { chooseOnReview, loadHitReview, loadWorkflowSetup, setUpScreeningReview, startAmlAlertReview, startScreeningReview } from '../lib/data';
import { alertBind, hitBind, partyBind, screeningBind, verdictHow, approvalsHow } from '../lib/kyc-how';
import type { InvestorKyc, KycAlert, KycHit, KycHitField, KycHitReview, KycLabel, KycParty, KycScreening, KycWorkflowSetup } from '../lib/kyc-types';
import { Bound, Derived, ErrorPanel, Loading } from './common';
import { hitRows, OPEN_HIT as OPEN, type HitRow } from '../lib/kyc-rows';

const label = (value: KycLabel | null | undefined, empty = '—') => value?.label || empty;
const HIT_TONE: Record<string, string> = { OPEN: 'bad', ESCALATED: 'bad', TRUE_MATCH: 'warn', FALSE_POSITIVE: 'ok' };
const VERDICT_TONE: Record<string, string> = { AGREES: 'warn', PARTLY: 'warn', DIFFERS: 'ok' };
const VERDICT_WORD: Record<string, string> = { AGREES: 'Agrees', PARTLY: 'Partly agrees', DIFFERS: 'Differs', UNKNOWN: 'Not on both' };
export const DISPOSITION_WORD: Record<string, string> = { FALSE_POSITIVE: 'False positive', TRUE_MATCH: 'True match', ESCALATED: 'Escalated' };
/**
 * The Alerts tab: screening matches on the investor and its parties, and AML monitoring alerts on
 * its money movements, chosen from the list on the left. A match is set beside our record field by
 * field with its decision on the right; an alert shows what the rule saw and how it was decided.
 */
export function AlertsTab({ kyc, hitId, onHit, onChanged }: { kyc: InvestorKyc; hitId: string | null; onHit: (id: string | null) => void; onChanged: () => void }) {
  const rows = useMemo(() => hitRows(kyc), [kyc]);
  const alerts = kyc.alerts;
  const firstId = rows[0]?.hit.id || alerts[0]?.id || null;
  const chosenAlert = alerts.find((alert) => alert.id === hitId) || (!rows.length && !hitId ? alerts[0] : null) || null;
  const chosen = chosenAlert ? null : rows.find((row) => row.hit.id === hitId) || rows[0] || null;
  const groups: Array<[string, HitRow[]]> = [
    ['Open matches', rows.filter((row) => OPEN.has(row.hit.disposition.code || ''))],
    ['Decided matches', rows.filter((row) => !OPEN.has(row.hit.disposition.code || ''))],
  ];
  const pick = (id: string) => onHit(id === firstId ? null : id);
  return (
    <div className="x-kyc">
      <nav className="x-kyctree" aria-label="Screening matches and monitoring alerts">
        <h3>Alerts</h3>
        {!rows.length && !alerts.length && <p className="x-nil">No screening has matched the investor or its parties, and no monitoring alert has been raised.</p>}
        {groups.filter(([, list]) => list.length).map(([title, list]) => (
          <div key={title}>
            <h4>{title}</h4>
            <ul role="tree">
              {list.map((row) => (
                <li key={row.hit.id} role="treeitem" aria-selected={row.hit.id === chosen?.hit.id}>
                  <button type="button" className={row.hit.id === chosen?.hit.id ? 'on' : ''} onClick={() => pick(row.hit.id)}>
                    <b>{row.screening.subjectName}</b>
                    <span>{label(row.hit.listType)}{row.hit.listSource ? ` · ${row.hit.listSource}` : ''} · {label(row.hit.disposition)}</span>
                  </button>
                </li>
              ))}
            </ul>
          </div>
        ))}
        {alerts.length > 0 && (
          <div>
            <h4>Monitoring alerts</h4>
            <ul role="tree">
              {alerts.map((alert) => (
                <li key={alert.id} role="treeitem" aria-selected={alert.id === chosenAlert?.id}>
                  <button type="button" className={alert.id === chosenAlert?.id ? 'on' : ''} onClick={() => pick(alert.id)}>
                    <b>{label(alert.type, 'Alert')}</b>
                    <span>{day(alert.raisedOn) || 'Undated'}{alert.amount != null ? ` · ${money(alert.amount)}` : ''} · {label(alert.status)}</span>
                  </button>
                </li>
              ))}
            </ul>
          </div>
        )}
      </nav>
      <div className="da-panel x-kycpanel">
        {chosenAlert ? <AlertPanel key={chosenAlert.id} alert={chosenAlert} onChanged={onChanged} />
          : chosen ? <HitPanel key={chosen.hit.id} kyc={kyc} row={chosen} onChanged={onChanged} />
            : <section><h4>Alerts</h4><p className="x-kycnote">Nothing to review. A match appears here when a screening of the investor or one of its parties returns one, and an alert when a monitoring rule flags one of its money movements.</p></section>}
      </div>
    </div>
  );
}

const ALERT_TONE: Record<string, string> = { OPEN: 'bad', ESCALATED: 'bad', REPORTED: 'warn', CLEARED: 'ok' };
const money = (value: number) => `$${value.toLocaleString('en-US', { maximumFractionDigits: 0 })}`;

/**
 * One AML alert: what the monitoring rule saw, its status and the reason it was decided. Alerts are
 * decided in the AML alert review, never edited here; whether to file a report is the MLRO's.
 */
function AlertPanel({ alert, onChanged }: { alert: KycAlert; onChanged: () => void }) {
  const host = useSurfaceHost();
  const live = useRef(host);
  live.current = host;
  const [setup, setSetup] = useState<KycWorkflowSetup | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const readSetup = useCallback(async () => {
    const result = await loadWorkflowSetup(live.current);
    setSetup(result.data);
  }, []);
  useEffect(() => { if (alert.open) void readSetup(); }, [alert.open, readSetup]);

  const a = (code: string, attr: string, value: string | null | undefined, shown?: ReactNode) => (
    <Bound {...alertBind(alert, code, attr)} value={value || ''}>{shown ?? (value || <span className="x-nil">Not recorded</span>)}</Bound>
  );
  const run = async (work: () => Promise<string | null>, done: string) => {
    setBusy(true);
    setFailed(null);
    setMessage(null);
    const error = await work();
    setBusy(false);
    if (error) setFailed(error);
    else { setMessage(done); onChanged(); void readSetup(); }
  };
  const canManage = host.permissions.includes('kyc.manage');
  return (
    <>
      <section>
        <h4>{label(alert.type, 'Monitoring alert')}</h4>
        <dl className="x-kycdl">
          <div><dt>Raised</dt><dd>{a('AMLALERT_RAISED_ON', 'Raised On', alert.raisedOn, day(alert.raisedOn) || undefined)}</dd></div>
          <div><dt>Amount</dt><dd>{a('AMLALERT_AMOUNT', 'Amount', alert.amount == null ? null : String(alert.amount), alert.amount == null ? undefined : money(alert.amount))}</dd></div>
          <div><dt>Status</dt><dd>{a('AMLALERT_STATUS', 'Status', alert.status.label, <span className={`x-kycst ${ALERT_TONE[alert.status.code || ''] || ''}`}>{label(alert.status)}</span>)}</dd></div>
          <div className="x-wide"><dt>What was seen</dt><dd>{a('AMLALERT_DETAIL', 'What Was Seen', alert.detail)}</dd></div>
        </dl>
      </section>
      <section>
        <h4>Decision</h4>
        {!alert.open ? (
          <dl className="x-kycdl">
            <div className="x-wide"><dt>Reason</dt><dd>{a('AMLALERT_REASON', 'Reason', alert.reason)}</dd></div>
          </dl>
        ) : (
          <>
            <p className="x-kycnote">
              {setup?.amlReady
                ? 'Open alerts are decided in the AML alert review: an agent gathers the investor, its parties and the movement, proposes clearing or escalating, and a person decides. Filing a report is the MLRO\'s decision, recorded by someone with the SAR permission.'
                : 'Alerts are decided in the AML alert review, which is not set up for this client yet. Setting up adds every KYC workflow and its agents from their templates.'}
            </p>
            <div className="x-actions">
              {setup?.amlReady
                ? <button type="button" className="btn btn-sm" disabled={busy || !canManage} onClick={() => void run(() => startAmlAlertReview(host, alert.id), 'Review started. It waits in Workflows for a person once the agent has read the alert.')}>Start a review</button>
                : <button type="button" className="btn btn-sm" disabled={busy || !canManage || !setup} onClick={() => void run(() => setUpScreeningReview(host), 'The KYC workflows are set up.')}>Set up the KYC workflows</button>}
              {!canManage && <span className="x-nil">Needs the permission to manage KYC.</span>}
            </div>
            {alert.reason && <dl className="x-kycdl"><div className="x-wide"><dt>Reason so far</dt><dd>{a('AMLALERT_REASON', 'Reason', alert.reason)}</dd></div></dl>}
          </>
        )}
        {message && <p className="x-kycnote" role="status">{message}</p>}
        {failed && <ErrorPanel message={failed} />}
      </section>
    </>
  );
}

/** Our value for one compared field, bound to the party's attribute; for the investor itself, the name screened. */
function ours(field: KycHitField['field'], row: HitRow, party: KycParty | null): { text: string; bind: ReturnType<typeof partyBind> | null } {
  if (!party) {
    return field === 'NAME'
      ? { text: row.screening.subjectName, bind: screeningBind(row.screening, 'SCREEN_NAME_USED', 'Name Screened') }
      : { text: '', bind: null };
  }
  switch (field) {
    case 'NAME': return { text: [party.legalName || party.name, ...party.otherNames].join('; '), bind: partyBind(party, 'KYCPARTY_LEGAL_NAME', 'Full Legal Name') };
    case 'BORN': {
      if (party.masked.some((one) => one.code === 'KYCPARTY_BIRTH_DATE')) return { text: 'Restricted', bind: null };
      return { text: day(party.birthDate) || '', bind: partyBind(party, 'KYCPARTY_BIRTH_DATE', 'Date of Birth') };
    }
    case 'NATIONALITY': return party.naturalPerson
      ? { text: party.nationalities.map((one) => one.label).join(', '), bind: partyBind(party, 'KYCPARTY_NATIONALITY', 'Nationality') }
      : { text: label(party.country, ''), bind: partyBind(party, 'KYCPARTY_INCORPORATED_IN', 'Country of Incorporation') };
    default: return party.naturalPerson
      ? { text: label(party.country, ''), bind: partyBind(party, 'KYCPARTY_RESIDENCE', 'Country of Residence') }
      : { text: '', bind: null };
  }
}

/** The list record's value for one compared field, bound to the hit's attribute. */
function theirs(field: KycHitField['field'], hit: KycHit): { text: string; code: string; attr: string } {
  switch (field) {
    case 'NAME': return { text: [hit.matchedName, ...hit.listOtherNames].filter(Boolean).join('; '), code: 'SCRHIT_MATCHED_NAME', attr: 'Matched Name' };
    case 'BORN': return { text: hit.listBorn || '', code: 'SCRHIT_LIST_BORN', attr: 'Born (list)' };
    case 'NATIONALITY': return { text: hit.listNationalities.map((one) => one.label).join(', '), code: 'SCRHIT_LIST_NATIONALITY', attr: 'Nationality (list)' };
    default: return { text: hit.listResidence.label || '', code: 'SCRHIT_LIST_RESIDENCE', attr: 'Residence (list)' };
  }
}

interface FieldRow { field: KycHitField; ours: ReturnType<typeof ours>; theirs: ReturnType<typeof theirs> }

function HitPanel({ kyc, row, onChanged }: { kyc: InvestorKyc; row: HitRow; onChanged: () => void }) {
  const host = useSurfaceHost();
  const live = useRef(host);
  live.current = host;
  const { hit, screening } = row;
  const party = kyc.parties.find((one) => one.id === screening.subjectId) || null;
  const [review, setReview] = useState<KycHitReview | null>(null);
  const [error, setError] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    setError(null);
    const result = await loadHitReview(live.current, hit.id);
    setReview(result.data);
    setError(result.error);
  }, [hit.id]);
  useEffect(() => { setReview(null); void refresh(); }, [refresh, host.asOfDate, host.knowledgeDate]);

  const h = (code: string, attr: string, value: string | null | undefined, shown?: ReactNode) => (
    <Bound {...hitBind(hit, code, attr)} value={value || ''}>{shown ?? (value || <span className="x-nil">Not recorded</span>)}</Bound>
  );

  const fields: FieldRow[] = (review?.plan?.fields || []).map((field) => ({ field, ours: ours(field.field, row, party), theirs: theirs(field.field, hit) }));
  const columns = useMemo<SurfaceGridColumn<FieldRow>[]>(() => [
    { id: 'field', header: 'Field', value: (one) => one.field.label, minWidth: 110 },
    {
      id: 'ours', header: 'Our record', value: (one) => one.ours.text, flex: 2, minWidth: 160,
      cell: (one) => one.ours.bind
        ? <Bound {...one.ours.bind} value={one.ours.text}>{one.ours.text || <span className="x-nil">Not recorded</span>}</Bound>
        : <span className="x-nil">{one.ours.text || 'Not recorded'}</span>,
    },
    { id: 'list', header: 'List record', value: (one) => one.theirs.text, flex: 2, minWidth: 160, cell: (one) => h(one.theirs.code, one.theirs.attr, one.theirs.text) },
    {
      id: 'verdict', header: 'Compared', value: (one) => VERDICT_WORD[one.field.verdict], minWidth: 120,
      cell: (one) => <Derived name={`${one.field.label} compared`} how={() => verdictHow(one.field, one.ours.text, one.theirs.text, one.ours.bind, hitBind(hit, one.theirs.code, one.theirs.attr))}><span className={`x-kycst ${VERDICT_TONE[one.field.verdict] || ''}`}>{VERDICT_WORD[one.field.verdict]}</span></Derived>,
    },
  ], [hit, row, party]);

  const approvals = review?.plan?.approvals ?? kyc.policy?.approvalsByHitList?.[hit.listType.code || ''] ?? 1;
  return (
    <>
      <section>
        <h4>{screening.subjectName} · {label(hit.listType, 'Match')}</h4>
        <dl className="x-kycdl">
          <div><dt>List</dt><dd>{h('SCRHIT_LIST_SOURCE', 'List', hit.listSource)}</dd></div>
          <div><dt>Matched name</dt><dd>{h('SCRHIT_MATCHED_NAME', 'Matched Name', hit.matchedName)}</dd></div>
          <div><dt>Match score</dt><dd>{h('SCRHIT_SCORE', 'Match Score', hit.score == null ? null : String(hit.score), hit.score == null ? undefined : pct(hit.score, 0))}</dd></div>
          <div><dt>Screened</dt><dd><Bound {...screeningBind(screening, 'SCREEN_RUN_AT', 'Screened At')} value={screening.runAt || ''}>{day(screening.runAt)}</Bound> <small><Bound {...screeningBind(screening, 'SCREEN_PROVIDER', 'Provider')} value={screening.provider.label || ''}>{label(screening.provider)}</Bound></small></dd></div>
          <div><dt>Disposition</dt><dd>{h('SCRHIT_DISPOSITION', 'Disposition', hit.disposition.label, <span className={`x-kycst ${HIT_TONE[hit.disposition.code || ''] || ''}`}>{label(hit.disposition)}</span>)}</dd></div>
          <div><dt>Approvals needed</dt><dd><Derived name="Approvals needed" how={() => approvalsHow(kyc, hit, approvals)}>{approvals === 1 ? 'One approver' : `${approvals} approvers`}</Derived></dd></div>
          {hit.programme && <div className="x-wide"><dt>Programme</dt><dd>{h('SCRHIT_PROGRAMME', 'Programme', hit.programme)}</dd></div>}
          {hit.matchedOn.length > 0 && <div className="x-wide"><dt>Matched on</dt><dd>{h('SCRHIT_MATCHED_ON', 'Matched On', hit.matchedOn.join(', '))}</dd></div>}
          {hit.details && <div className="x-wide"><dt>Provider's profile</dt><dd>{h('SCRHIT_DETAILS', 'Hit Details', hit.details)}</dd></div>}
        </dl>
      </section>
      <section>
        <h4>Our record and the list record</h4>
        {error && !review ? <ErrorPanel message={`The comparison could not be read: ${error}`} onRetry={() => void refresh()} />
          : !review ? <Loading text="Comparing the list record with ours…" />
            : (
              <host.Grid<FieldRow>
                rows={fields}
                columns={columns}
                rowId={(one) => one.field.field}
                height={`${46 + Math.max(fields.length, 1) * 44}px`}
                rowHeight={44}
                emptyMessage="Nothing to compare: the list record carries no profile."
              />
            )}
      </section>
      <section>
        <h4>Decision</h4>
        <Decision kyc={kyc} row={row} review={review} onDone={() => { void refresh(); onChanged(); }} />
      </section>
    </>
  );
}

function Decision({ kyc, row, review, onDone }: { kyc: InvestorKyc; row: HitRow; review: KycHitReview | null; onDone: () => void }) {
  const host = useSurfaceHost();
  const { hit, screening } = row;
  const state = review?.review || null;
  const [disposition, setDisposition] = useState<string>('');
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  useEffect(() => {
    setDisposition(state?.proposedDisposition || '');
    setReason(state?.proposedReason || '');
  }, [state?.proposedDisposition, state?.proposedReason]);
  void kyc;

  const run = async (work: () => Promise<string | null>, done: string) => {
    setBusy(true);
    setFailed(null);
    setMessage(null);
    const error = await work();
    setBusy(false);
    if (error) setFailed(error);
    else { setMessage(done); onDone(); }
  };

  if (!OPEN.has(hit.disposition.code || '')) {
    return (
      <dl className="x-kycdl">
        <div><dt>Decided</dt><dd><Bound {...hitBind(hit, 'SCRHIT_DISPOSITION', 'Disposition')} value={hit.disposition.label || ''}>{label(hit.disposition)}</Bound></dd></div>
        <div><dt>By</dt><dd><Bound {...hitBind(hit, 'SCRHIT_DECIDED_BY', 'Decided By')} value={hit.decidedBy || ''}>{hit.decidedBy || <span className="x-nil">Not recorded</span>}</Bound></dd></div>
        <div><dt>On</dt><dd><Bound {...hitBind(hit, 'SCRHIT_DECIDED_ON', 'Decided On')} value={hit.decidedOn || ''}>{day(hit.decidedOn) || <span className="x-nil">Not recorded</span>}</Bound></dd></div>
        <div className="x-wide"><dt>Reason</dt><dd><Bound {...hitBind(hit, 'SCRHIT_REASON', 'Disposition Reason')} value={hit.reason || ''}>{hit.reason || <span className="x-nil">Not recorded</span>}</Bound></dd></div>
      </dl>
    );
  }
  if (!review) return <Loading text="Looking for the review of this match…" />;
  const canManage = host.permissions.includes('kyc.manage');

  if (!state) {
    return (
      <>
        <p className="x-kycnote">
          {review.workflowReady
            ? 'No review is open for this match. Start one: the screening reviewer compares each match with our record and proposes a disposition, and the decision is made by a person in the review.'
            : 'Matches are decided in the Screening alert review, which is not set up for this client yet. Setting up adds every KYC workflow and its agents from their templates.'}
        </p>
        <div className="x-actions">
          {review.workflowReady
            ? <button type="button" className="btn btn-sm" disabled={busy || !canManage} onClick={() => void run(() => startScreeningReview(host, screening.id), 'Review started. The reviewer\'s proposal appears here once it has compared the matches.')}>Start a review</button>
            : <button type="button" className="btn btn-sm" disabled={busy || !canManage} onClick={() => void run(() => setUpScreeningReview(host), 'The KYC workflows are set up.')}>Set up the review</button>}
          {!canManage && <span className="x-nil">Needs the permission to manage KYC.</span>}
        </div>
        {message && <p className="x-kycnote" role="status">{message}</p>}
        {failed && <ErrorPanel message={failed} />}
      </>
    );
  }

  const approvals = Array.isArray(state.approvals) ? state.approvals : [];
  const decide = (choice: 'APPROVE' | 'REJECT') => run(async () => {
    if (choice === 'APPROVE' && !disposition) return 'Choose a disposition.';
    if (choice === 'APPROVE' && !reason.trim()) return 'Give the reason for the disposition.';
    const out = await chooseOnReview(host, state.reviewId!, state.itemId!, {
      decision: choice,
      args: choice === 'APPROVE' ? { disposition, reason: reason.trim() } : undefined,
      note: choice === 'REJECT' ? reason.trim() || undefined : undefined,
    });
    if (out.error) return out.error;
    setMessage(out.decided ? null : `Your choice is saved. ${out.waiting} other ${out.waiting === 1 ? 'match waits' : 'matches wait'} in the same review before it is decided.`);
    return null;
  }, choice === 'APPROVE' ? 'Approved.' : 'Rejected: the match stays open.');

  return (
    <>
      <dl className="x-kycdl">
        <div><dt>Reviewer proposes</dt><dd>{state.proposedDisposition ? DISPOSITION_WORD[state.proposedDisposition] || state.proposedDisposition : <span className="x-nil">Waiting for the reviewer</span>}{state.confidence && <small>{state.confidence.toLowerCase()} confidence</small>}</dd></div>
        <div><dt>Approvals</dt><dd>{approvals.length} of {state.approvalsRequired}{approvals.length > 0 && <small>{approvals.map((one) => one.name || 'Someone').join(', ')}</small>}</dd></div>
        {state.proposedReason && <div className="x-wide"><dt>Reviewer's reason</dt><dd>{state.proposedReason}</dd></div>}
      </dl>
      <div className="x-decide">
        <label>
          <span>Disposition</span>
          <select value={disposition} disabled={busy || !state.canReview} onChange={(event) => setDisposition(event.target.value)}>
            <option value="">Choose…</option>
            {Object.entries(DISPOSITION_WORD).map(([code, word]) => <option key={code} value={code}>{word}</option>)}
          </select>
        </label>
        <label className="x-wide">
          <span>Reason</span>
          <textarea rows={3} value={reason} disabled={busy || !state.canReview} onChange={(event) => setReason(event.target.value)} placeholder="Why: which fields differ or agree, and what else was checked" />
        </label>
      </div>
      <div className="x-actions">
        <button type="button" className="btn btn-sm btn-primary" disabled={busy || !state.canReview} onClick={() => void decide('APPROVE')}>Approve</button>
        <button type="button" className="btn btn-sm" disabled={busy || !state.canReview} onClick={() => void decide('REJECT')}>Reject</button>
        {state.blocker && <span className="x-nil">{state.blocker}</span>}
      </div>
      {message && <p className="x-kycnote" role="status">{message}</p>}
      {failed && <ErrorPanel message={failed} />}
    </>
  );
}

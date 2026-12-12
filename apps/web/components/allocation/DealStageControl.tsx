'use client';

import { useCallback, useEffect, useRef, useState, type MouseEvent as ReactMouseEvent } from 'react';
import { graphqlMutation, graphqlQuery } from '@/lib/graphql';
import { attrBind, InspectValue } from '@/components/detail/InspectValue';
import { Derived, type Derivation } from '@/components/detail/DerivedValue';

/**
 * The deal's pipeline stage in the deal page's ribbon. The chip and the dots open a panel that
 * moves the deal to another stage from the As Of date, warns when the IC memo does not show
 * the committee's approval, and lists the stages the deal went through as known at Known.
 */

export const DEAL_STAGE_QUERY = `
  query DealStage($dealId: ID!, $asOfDate: Date, $knowledgeDate: DateTime) {
    dealStage(dealId: $dealId, asOfDate: $asOfDate, knowledgeDate: $knowledgeDate) {
      dealId asOfDate stage stageLabel
      stages { code label order books needsIc }
      history { stage label from to source setBy recordedAt reason }
      ic { memoStatus approved declined pending abstained clear summary votes { id member decision decidedOn } }
    }
  }
`;

const SET_STAGE = `
  mutation SetDealStage($dealId: ID!, $stage: String!, $asOfDate: Date, $reason: String) {
    setDealStage(dealId: $dealId, stage: $stage, asOfDate: $asOfDate, reason: $reason) {
      stage asOfDate summary errors { field message code }
    }
  }
`;

export interface DealStageOption { code: string; label: string; order: number; books: boolean; needsIc: boolean }
export interface DealStageStep { stage: string; label: string; from: string; to: string | null; source: string | null; setBy: string | null; recordedAt: string | null; reason: string | null }
export interface IcVote { id: string; member: string; decision: string; decidedOn: string | null }
export interface DealStageReading {
  dealId: string;
  asOfDate: string;
  stage: string | null;
  stageLabel: string | null;
  stages: DealStageOption[];
  history: DealStageStep[];
  ic: { memoStatus: string; approved: number; declined: number; pending: number; abstained: number; clear: boolean; summary: string; votes: IcVote[] };
}

const DECISION_LABEL: Record<string, string> = { APPROVED: 'Approved', DECLINED: 'Declined', ABSTAINED: 'Abstained', PENDING: 'Pending' };

function longDate(iso: string | null | undefined): string {
  if (!iso) return '';
  const [year, month, day] = iso.slice(0, 10).split('-').map(Number);
  return new Date(Date.UTC(year, month - 1, day)).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' });
}

/** The stage data and the move, for the ribbon and for the assistant's snapshot. */
export function useDealStage(dealId: string, asOfDate: string, knowledgeDate: string | null | undefined, version: unknown) {
  const [reading, setReading] = useState<DealStageReading | null>(null);
  const [error, setError] = useState<string | null>(null);
  const request = useRef(0);
  const load = useCallback(async () => {
    const id = ++request.current;
    const result = await graphqlQuery<{ dealStage: DealStageReading }>(DEAL_STAGE_QUERY, { dealId, asOfDate, knowledgeDate: knowledgeDate || null }, 'network-only');
    if (id !== request.current) return;
    if (result.error || !result.data?.dealStage) { setError(result.error?.message || 'The stage could not be read.'); return; }
    setError(null);
    setReading(result.data.dealStage);
  }, [dealId, asOfDate, knowledgeDate]);
  useEffect(() => { void load(); }, [load, version]);
  return { reading, error, reload: load };
}

/** The assistant's view of the stage: where the deal is, the path it took and the committee's standing. */
export function dealStageSnapshot(reading: DealStageReading | null) {
  if (!reading) return null;
  return {
    stage: reading.stageLabel,
    asOfDate: reading.asOfDate,
    path: reading.history.map((step) => ({ stage: step.label, from: step.from, to: step.to, setBy: step.setBy, reason: step.reason })),
    committee: reading.ic.summary,
    howToRead: 'Stages read at the As Of date, as known at the Known date. IC approved and later stages are checked against the IC memo: without approval the move needs a reason. Closing and Funded book the saved allocation into the funds\' positions.',
  };
}

export function useDealStageControl({
  dealId, dealName, asOfDate, knowledgeDate, pinned, reading, loadError, onMoved,
}: {
  dealId: string;
  dealName: string;
  asOfDate: string;
  knowledgeDate: string | null | undefined;
  /** The page shows a certified allocation: nothing on it can change. */
  pinned: boolean;
  reading: DealStageReading | null;
  loadError: string | null;
  onMoved: (notice: string, error?: string | null) => void;
}) {
  const [open, setOpen] = useState(false);
  // The ribbon clips what overflows it, so the panel is placed on the page under what opened it.
  const [place, setPlace] = useState<{ top: number; left: number; maxHeight: number } | null>(null);
  const toggle = (event: ReactMouseEvent<HTMLElement>) => {
    const rect = event.currentTarget.getBoundingClientRect();
    const left = Math.max(8, Math.min(rect.left, window.innerWidth - 392));
    setPlace({ top: rect.bottom + 6, left, maxHeight: Math.min(640, Math.max(240, window.innerHeight - rect.bottom - 18)) });
    setOpen((value) => !value);
  };
  const [target, setTarget] = useState<string | null>(null);
  const [reason, setReason] = useState('');
  const [saving, setSaving] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const box = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!open) return undefined;
    const onKey = (event: KeyboardEvent) => { if (event.key === 'Escape') setOpen(false); };
    const onDown = (event: MouseEvent) => {
      const node = event.target as Node;
      if (box.current && !box.current.contains(node) && !(node instanceof Element && node.closest('.dstage-open'))) setOpen(false);
    };
    // The panel is placed where it opened; a scroll of the page closes it rather than leave it behind.
    const onScroll = (event: Event) => { if (!(box.current && event.target instanceof Node && box.current.contains(event.target))) setOpen(false); };
    window.addEventListener('keydown', onKey);
    window.addEventListener('mousedown', onDown);
    window.addEventListener('scroll', onScroll, true);
    return () => { window.removeEventListener('keydown', onKey); window.removeEventListener('mousedown', onDown); window.removeEventListener('scroll', onScroll, true); };
  }, [open]);

  useEffect(() => { if (!open) { setTarget(null); setReason(''); setProblem(null); } }, [open]);

  const stages = reading?.stages || [];
  const current = reading?.stage || null;
  const forward = stages.filter((stage) => stage.code !== 'CANCELLED');
  const index = forward.findIndex((stage) => stage.code === current);
  const bind = attrBind(dealId, 'DEAL', 'DEAL_STAGE', 'Deal Stage', dealName);
  const pastKnown = Boolean(knowledgeDate && knowledgeDate.slice(0, 10) < new Date().toISOString().slice(0, 10));
  const lockedWhy = pinned
    ? 'This page shows the certified allocation. Switch to Current data to change the stage.'
    : pastKnown
      ? `You are viewing what was known on ${longDate(knowledgeDate)}. Set Known to now to change the stage.`
      : null;

  const chosen = stages.find((stage) => stage.code === target) || null;
  const from = stages.find((stage) => stage.code === current) || null;
  const icWarn = Boolean(chosen?.needsIc && reading && !reading.ic.clear);
  const books = chosen && !from?.books && chosen.books;
  const unbooks = chosen && from?.books && !chosen.books;

  const move = async () => {
    if (!chosen || lockedWhy) return;
    if (icWarn && !reason.trim()) { setProblem('Give a reason to move the deal without the committee\'s approval.'); return; }
    setSaving(true);
    setProblem(null);
    const result = await graphqlMutation<{ setDealStage: { stage: string | null; summary: string | null; errors: Array<{ message: string; code: string }> } }>(
      SET_STAGE, { dealId, stage: chosen.code, asOfDate, reason: reason.trim() || null },
    );
    setSaving(false);
    const failure = result.error?.message || result.data?.setDealStage?.errors?.[0];
    if (typeof failure === 'string' || (failure && !result.data?.setDealStage?.stage)) {
      setProblem(typeof failure === 'string' ? failure : failure.message);
      return;
    }
    const booking = result.data?.setDealStage?.errors?.[0]?.message || null;
    setOpen(false);
    onMoved(`Moved to ${chosen.label} from ${longDate(asOfDate)}.${result.data?.setDealStage?.summary ? ` ${result.data.setDealStage.summary}` : ''}`, booking);
  };

  const icHow = (): Derivation => ({
    title: 'Committee standing',
    value: reading?.ic.clear ? 'Approved' : 'Not approved',
    formula: 'Approved when the IC memo\'s status is Approved, or when every member has voted with at least one approval and none declined. Read at the As Of date, as known at the Known date.',
    rows: [
      { label: 'IC memo status', value: reading ? reading.ic.memoStatus.charAt(0) + reading.ic.memoStatus.slice(1).toLowerCase() : '', bind: attrBind(dealId, 'DEAL', 'DEAL_MEMO_STATUS', 'IC Memo Status', dealName) },
      ...(reading?.ic.votes || []).map((vote) => ({
        label: vote.member,
        sub: vote.decidedOn ? longDate(vote.decidedOn) : undefined,
        value: DECISION_LABEL[vote.decision] || vote.decision,
        bind: attrBind(vote.id, 'IC_APPROVAL', 'APPROVAL_DECISION', 'Decision', vote.member),
      })),
    ],
  });

  const chip = (
    <button type="button" className="da-chip dstage-open" aria-haspopup="dialog" aria-expanded={open} title="Change the deal's stage, or see its history" onClick={toggle}>
      <InspectValue bind={bind} value={current}>{reading?.stageLabel || current || 'Deal'}</InspectValue>
      <span className="dstage-caret" aria-hidden>▾</span>
    </button>
  );

  const track = (
    <button type="button" className="da-track dstage-open" aria-label={`Stage ${index + 1} of ${forward.length}: ${reading?.stageLabel || 'not set'}. Change the stage`} onClick={toggle}>
      {forward.map((stage, position) => <i key={stage.code} className={position <= index ? 'on' : ''} title={stage.label} />)}
    </button>
  );

  const panel = open && (
    <div className="dstage-pop" role="dialog" aria-label="Deal stage" ref={box} style={place || undefined}>
      <div className="dstage-head">
        <div>
          <b>Deal stage</b>
          <small>Moves take effect from As Of, {longDate(asOfDate)}</small>
        </div>
        <button type="button" className="btn btn-sm" onClick={() => setOpen(false)}>Close</button>
      </div>
      {loadError && <p className="dstage-note bad">{loadError}</p>}
      {lockedWhy && <p className="dstage-note">{lockedWhy}</p>}
      <section>
        <h4>Move to</h4>
        <ul className="dstage-list" role="radiogroup" aria-label="Stage">
          {stages.map((stage) => {
            const isCurrent = stage.code === current;
            const warn = stage.needsIc && reading && !reading.ic.clear;
            return (
              <li key={stage.code}>
                <button
                  type="button"
                  role="radio"
                  aria-checked={target === stage.code}
                  className={`dstage-opt${isCurrent ? ' current' : ''}${target === stage.code ? ' on' : ''}${stage.code === 'CANCELLED' ? ' off-path' : ''}`}
                  disabled={isCurrent || Boolean(lockedWhy) || saving}
                  onClick={() => { setTarget(stage.code); setProblem(null); }}
                >
                  <span>{stage.label}</span>
                  {isCurrent && <em>Current</em>}
                  {!isCurrent && stage.books && <em>Books positions</em>}
                  {!isCurrent && warn && <em className="warn">IC not approved</em>}
                </button>
              </li>
            );
          })}
        </ul>
        {chosen && (
          <div className="dstage-confirm">
            <p>Moves {dealName} from {from?.label || 'no stage'} to <b>{chosen.label}</b> from {longDate(asOfDate)}. Earlier dates keep their stage.</p>
            {books && <p>This books the saved allocation into the funds&apos; positions.</p>}
            {unbooks && <p>This takes the booked amounts back out of the funds&apos; positions.</p>}
            {icWarn && <p className="dstage-warn">{reading?.ic.summary} You can still move it: give a reason.</p>}
            <label className="dstage-reason">
              <span>Reason{icWarn ? ' (required)' : ' (optional)'}</span>
              <input value={reason} maxLength={1000} onChange={(event) => setReason(event.target.value)} placeholder={icWarn ? 'Why the deal moves before IC approval' : 'Why the deal moves'} />
            </label>
            {problem && <p className="dstage-note bad">{problem}</p>}
            <div className="dstage-actions">
              <button type="button" className="btn btn-primary btn-sm" disabled={saving || (icWarn && !reason.trim())} onClick={() => { void move(); }}>
                {saving ? 'Moving…' : `Move to ${chosen.label}`}
              </button>
              <button type="button" className="btn btn-sm" disabled={saving} onClick={() => setTarget(null)}>Cancel</button>
            </div>
          </div>
        )}
      </section>
      <section>
        <h4>Committee</h4>
        <p className="dstage-ic">
          <Derived name="Committee standing" how={icHow}>
            <span className={reading?.ic.clear ? 'ok' : 'warn'}>{reading?.ic.clear ? 'Approved' : 'Not approved'}</span>
          </Derived>
          {' '}
          <Derived name="Committee standing" how={icHow}><span>{reading?.ic.summary}</span></Derived>
        </p>
      </section>
      <section>
        <h4>History</h4>
        {reading && reading.history.length === 0 && <p className="dstage-note">No stage recorded as known on this date.</p>}
        <ol className="dstage-hist">
          {(reading?.history || []).map((step) => {
            // Every part of a step is the stage value on its first day: right-click opens its sources there.
            const at = bind ? { ...bind, asOfDate: step.from } : null;
            return (
              <li key={`${step.stage}-${step.from}`}>
                <div className="dstage-hrow">
                  <InspectValue bind={at} value={step.stage}><b>{step.label}</b></InspectValue>
                  <InspectValue bind={at} value={step.stage}><span className="dstage-dates">{longDate(step.from)} to {step.to ? longDate(step.to) : 'now'}</span></InspectValue>
                </div>
                <InspectValue bind={at} value={step.stage}>
                  <small>
                    {step.setBy ? `Set by ${step.setBy}` : 'Set'}
                    {step.recordedAt ? ` on ${longDate(step.recordedAt)}` : ''}
                    {step.source ? ` · ${step.source}` : ''}
                  </small>
                  {step.reason && <small className="dstage-why">{step.reason}</small>}
                </InspectValue>
              </li>
            );
          })}
        </ol>
      </section>
    </div>
  );

  return { chip, track, panel };
}

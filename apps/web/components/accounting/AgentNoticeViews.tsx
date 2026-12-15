'use client';

/**
 * Accounting > Agent notices: notices from loan agents received, read, matched to the facility they are
 * about, checked, and drafted into the workflow they call for (Contract roll, Global paydown or
 * Restructuring). The desk's tabs are Queue, Add notices and Closed; an opened notice's tabs are Notice,
 * Facility, Checks and Booking. What each tab shows comes from notice-desk.ts
 * (packages/graphql/src/lib/accounting/notice-desk.ts), the builder the page publishes and read_surface
 * reads; the database keeps every rule. See docs/AGENT_NOTICES.md.
 */
import { useMemo, useState, type ReactNode } from 'react';
import {
  KIND_NEEDS, NOTICE_DESK_ITEMS, NOTICE_DESK_LABELS, NOTICE_DESK_TAB_INFO, NOTICE_STAGE_LABELS, NOTICE_TABS, NOTICE_TAB_INFO, NOTICE_TAB_LABELS, OPEN_STAGES,
  effectiveNotice, noticeSummary, reviewReasons, stageOf,
  type NoticeBatch, type NoticeDeskItem, type NoticeDeskView, type NoticeRow, type NoticeStage, type NoticeTab, type NoticeView,
} from '@tapestrai/graphql/src/lib/accounting/notice-desk';
import { FIELD_TYPES, NOTICE_FIELDS, NOTICE_FIELD_LABELS, NOTICE_KINDS, NOTICE_KIND_LABELS, type NoticeField, type NoticeKind } from '@tapestrai/graphql/src/lib/accounting/notice-reader';
import { MATCH_METHOD_LABELS, type MatchMethod } from '@tapestrai/graphql/src/lib/accounting/notice-match';
import { noticeAmount, noticeDay, worstLevel, type NoticeCheck } from '@tapestrai/graphql/src/lib/accounting/notice-plan';
import { WORKFLOW_LABELS, type WorkflowKind } from '@tapestrai/graphql/src/lib/accounting/workflows';
import { agentNoticeFileLink, confirmAgentNoticeFacility, correctAgentNotice, decideAgentNotice, draftFromAgentNotice, receiveAgentNotices, type AccountingDates } from '@/lib/accounting';
import { Derived } from '@/components/detail/DerivedValue';
import { Fig, Section, Tabs, Text } from './PositionViews';
import { mRow, tRow } from './working';

const DESK_TABS = Object.fromEntries(NOTICE_DESK_ITEMS.map((key) => [key, { label: NOTICE_DESK_LABELS[key] }])) as Record<NoticeDeskItem, { label: string }>;
const ONE_TABS = Object.fromEntries(NOTICE_TABS.map((key) => [key, { label: NOTICE_TAB_LABELS[key] }])) as Record<NoticeTab, { label: string }>;
const LEVEL_LABELS: Record<NoticeCheck['level'], string> = { stop: 'Stop', warn: 'Warn', ok: 'OK', info: 'Info' };
const when = (at: string | null | undefined) => (at ? new Date(at).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' }) : '—');
const pct = (value: number | null | undefined, digits = 4) => (value == null ? '—' : `${value.toFixed(digits)}%`);

function Message({ text }: { text: string }) {
  return text ? <p className="resp-note" role="status">{text}</p> : null;
}

function Tile({ label, children, sub, tone }: { label: string; children: ReactNode; sub?: ReactNode; tone?: 'warn' }) {
  return (
    <div className="acct-tile">
      <span className="acct-tile-label">{label}</span>
      <strong className={`acct-tile-value${tone ? ' acct-warn' : ''}`}>{children}</strong>
      {sub ? <small className={`acct-tile-sub${tone ? ' acct-warn' : ''}`}>{sub}</small> : null}
    </div>
  );
}

/** A stage or check level as a small tag that answers right-click with what it means. */
function Tag({ tone, name, value, formula }: { tone: string; name: string; value: string; formula: string }) {
  return <Derived name={name} how={() => ({ title: name, value, formula })}><span className={`an-tag an-${tone}`}>{value}</span></Derived>;
}

const STAGE_TONE: Record<NoticeStage, string> = {
  REVIEW: 'warn', READY: 'ready', DRAFT: 'draft', AWAITING: 'draft', BOOKED: 'ok', ROLLED_BACK: 'muted', FILED: 'ok', REJECTED: 'muted', REPEAT: 'muted', REPLACED: 'muted',
};
const STAGE_MEANS: Record<NoticeStage, string> = {
  REVIEW: 'A person must pick or confirm the facility, the kind or a missing figure before a draft can be made.',
  READY: 'Read, matched surely and complete: Make a draft puts it into its workflow.',
  DRAFT: 'A workflow draft was made from the notice and waits in Workflows to be checked and booked.',
  AWAITING: 'The draft made from the notice waits for a second person to approve it in Workflows.',
  BOOKED: 'The workflow made from the notice was booked.',
  ROLLED_BACK: 'The booking made from the notice was rolled back.',
  FILED: 'Checked and filed: nothing to book (the engine books interest, PIK and fees from the contract).',
  REJECTED: 'Rejected by a person, with a reason.',
  REPEAT: 'The same facility, kind, day and amount as a notice already received.',
  REPLACED: 'A revised notice replaced it.',
};

function StageTag({ stage }: { stage: NoticeStage }) {
  return <Tag tone={STAGE_TONE[stage]} name="Stage" value={NOTICE_STAGE_LABELS[stage]} formula={STAGE_MEANS[stage]} />;
}

// ---------------------------------------------------------------------------------------------------
// The desk

interface DeskProps {
  item: NoticeDeskItem;
  view: NoticeDeskView;
  onItem: (item: NoticeDeskItem) => void;
  onOpen: (id: string) => void;
  onChanged: () => Promise<void>;
}

export function AgentNoticesPanel({ item, view, onItem, onOpen, onChanged }: DeskProps) {
  const rows = useMemo(() => view.notices.map((row) => ({ row, stage: stageOf(row, view.batches) })), [view]);
  const open = rows.filter((entry) => OPEN_STAGES.includes(entry.stage));
  const closed = rows.filter((entry) => !OPEN_STAGES.includes(entry.stage));
  const order = (stage: NoticeStage) => OPEN_STAGES.indexOf(stage);
  const queue = [...open].sort((a, b) => order(a.stage) - order(b.stage) || b.row.receivedAt.localeCompare(a.row.receivedAt));
  const review = open.filter((entry) => entry.stage === 'REVIEW').length;
  return (
    <>
      <div className="acct-wf-head">
        <small className="acct-sub">Accounting · Agent notices</small>
        <div className="resp-detail-title acct-wf-title" role="heading" aria-level={2}>
          {item === 'queue' ? 'Agent notices' : NOTICE_DESK_LABELS[item]}
          <small className="acct-sub">{NOTICE_DESK_TAB_INFO[item].purpose} Read on <Text name="Agent notices read on" value={view.date} formula="The As Of date in the top bar: a notice's facility is read on the notice's own effective day, as known on the Knowledge date. Notices received after the Knowledge date are left out." /></small>
        </div>
      </div>
      <Tabs keys={NOTICE_DESK_ITEMS} labels={{ ...DESK_TABS, queue: { label: review ? `Queue (${review} to review)` : 'Queue' } }} tab={item} onTab={onItem} />
      {item === 'queue' ? (
        <div className="acct-tab">
          <div className="acct-tiles">
            {(['REVIEW', 'READY', 'DRAFT', 'AWAITING'] as NoticeStage[]).map((stage) => (
              <Tile key={stage} label={NOTICE_STAGE_LABELS[stage]} tone={stage === 'REVIEW' && review ? 'warn' : undefined}>
                <Text name={NOTICE_STAGE_LABELS[stage]} value={open.filter((entry) => entry.stage === stage).length} formula={STAGE_MEANS[stage]} rows={open.filter((entry) => entry.stage === stage).map((entry) => tRow(entry.row.fileName, noticeSummary(entry.row)))} />
              </Tile>
            ))}
          </div>
          <Section title="Notices being worked">
            <NoticeTable entries={queue} view={view} onOpen={onOpen} empty="No notices are being worked. Add notices to read and queue them." />
          </Section>
        </div>
      ) : item === 'add' ? (
        <AddNotices view={view} onOpen={onOpen} onChanged={onChanged} />
      ) : (
        <div className="acct-tab">
          <Section title="Closed notices">
            <NoticeTable entries={closed.sort((a, b) => b.row.receivedAt.localeCompare(a.row.receivedAt))} view={view} onOpen={onOpen} empty="No notices are closed yet." />
          </Section>
        </div>
      )}
    </>
  );
}

function NoticeTable({ entries, view, onOpen, empty }: { entries: Array<{ row: NoticeRow; stage: NoticeStage }>; view: NoticeDeskView; onOpen: (id: string) => void; empty: string }) {
  if (!entries.length) return <p className="resp-note">{empty}</p>;
  return (
    <div className="acct-tablewrap">
      <table className="acct-table an-queue">
        <thead>
          <tr><th>Received</th><th>Agent</th><th>Facility</th><th>Kind</th><th>Effective</th><th className="num">Global amount or fixing</th><th>Stage</th><th>To do</th></tr>
        </thead>
        <tbody>
          {entries.map(({ row, stage }) => {
            const { kind, reading } = effectiveNotice(row);
            const facility = row.securityId ? view.facilities[row.securityId] || 'A facility we hold' : null;
            const method = (row.match?.method || 'NONE') as MatchMethod;
            const amount = noticeAmount(kind, reading);
            const latest = row.batchIds.map((id) => view.batches[id]).filter(Boolean).pop();
            const toDo = stage === 'REVIEW' ? reviewReasons(row) : latest ? [`${WORKFLOW_LABELS[latest.kind as WorkflowKind] || latest.kind}: ${latest.status.toLowerCase().replace(/_/g, ' ')}`] : stage === 'READY' ? ['make the draft'] : [];
            return (
              <tr key={row.id} className="acct-link" onClick={() => onOpen(row.id)}>
                <td>
                  <button type="button" className="acct-linkbtn" onClick={(event) => { event.stopPropagation(); onOpen(row.id); }}>{row.fileName}</button>
                  <div className="acct-muted"><Text name="Received" value={when(row.receivedAt)} formula="When the notice was received into the queue. It is known from then." rows={[tRow('By', row.receivedByName), tRow('Copies received', row.copies)]} /></div>
                </td>
                <td><Text name="Agent" value={reading.fields.agent?.value as string | undefined} formula="The administrative agent, as read from the notice." rows={[tRow('Read from', reading.fields.agent?.raw)]} /></td>
                <td>
                  {facility ? <Text name="Facility" value={facility} formula={row.match?.why || 'Matched to a facility our books hold.'} rows={[tRow('Matched by', MATCH_METHOD_LABELS[method]), tRow('Score', row.match?.score != null ? `${Math.round(row.match.score * 100)}%` : null)]} /> : <span className="acct-warn"><Text name="Facility" value="Not matched" formula={row.match?.why || 'No facility we hold matched the notice: a person picks it.'} /></span>}
                  <div className="acct-muted"><Text name="Borrower in the notice" value={reading.fields.borrower?.value as string | undefined} formula="The borrower as the notice names it." /></div>
                </td>
                <td><Text name="Kind" value={NOTICE_KIND_LABELS[kind]} formula="What the notice is about, as read from its words (a person's correction wins)." rows={[tRow('Sure', `${Math.round(reading.kindConfidence * 100)}%`), tRow('Words', reading.kindWords.join(', '))]} /></td>
                <td><Text name="Effective" value={noticeDay(kind, reading)} formula="The day the notice takes effect on the books: the effective date, else the payment date, else the new period's start (a rate set takes the new period's start)." /></td>
                <td className="num">{kind === 'RATE_SET'
                  ? <Text name="Fixing" value={amount != null ? `${amount.toFixed(4)}%` : null} formula="A rate set moves no money: the fixing the agent set for the new period is shown instead." />
                  : <Fig name="Global amount" value={amount} formula="The amount the notice is about, for the whole facility and every lender, as the agent states it: the principal paid, the interest, the PIK or the fee." />}</td>
                <td><StageTag stage={stage} /></td>
                <td className="an-todo">{toDo.length ? <Text name="To do" value={toDo.join('; ')} formula="What still stands between the notice and a booking." /> : '—'}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

function AddNotices({ view, onOpen, onChanged }: { view: NoticeDeskView; onOpen: (id: string) => void; onChanged: () => Promise<void> }) {
  const [files, setFiles] = useState<File[]>([]);
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [results, setResults] = useState<Array<{ fileName: string; id: string | null; duplicate: boolean; error: string | null }>>([]);
  async function receive() {
    setBusy(true);
    setMessage('');
    const outcome = await receiveAgentNotices({ files, text: text.trim() || undefined });
    setBusy(false);
    setResults(outcome.received);
    setMessage(outcome.error);
    if (!outcome.error) {
      setFiles([]);
      setText('');
      await onChanged();
    }
  }
  return (
    <div className="acct-tab">
      <div className="acct-tiles">
        <Tile label="Received"><Text name="Notices received" value={view.notices.length} formula="Every notice received up to the Knowledge date, each file kept once." rows={[tRow('Copies of the same file', view.notices.reduce((sum, row) => sum + Math.max(0, row.copies - 1), 0))]} /></Tile>
        <Tile label="In the queue"><Text name="In the queue" value={view.notices.filter((row) => OPEN_STAGES.includes(stageOf(row, view.batches))).length} formula="Notices still being worked: needing review, ready for a draft, or a draft not yet booked." /></Tile>
        <Tile label="Closed"><Text name="Closed" value={view.notices.filter((row) => !OPEN_STAGES.includes(stageOf(row, view.batches))).length} formula="Notices booked, filed, rejected, repeats or replaced by a revision." /></Tile>
      </div>
      <Section title="Upload or paste notices">
        <div className="acct-form an-add">
          <label className="sup-field acct-grow">
            <span>Notice files</span>
            <input type="file" multiple accept=".pdf,.eml,.htm,.html,.txt,application/pdf,message/rfc822,text/html,text/plain" onChange={(event) => setFiles([...(event.target.files || [])])} aria-label="Notice files" />
            <small className="acct-muted">PDF with text, email (.eml), HTML or text. {files.length ? `${files.length} chosen.` : ''}</small>
          </label>
          <label className="sup-field acct-grow">
            <span>Or paste a notice</span>
            <textarea className="text-input an-paste" rows={8} value={text} onChange={(event) => setText(event.target.value)} placeholder="Paste the notice's words, as the agent sent them." aria-label="Paste a notice" />
          </label>
          <div className="acct-actions">
            <button type="button" className="btn btn-primary" disabled={busy || !view.canReceive || (!files.length && !text.trim())} onClick={() => void receive()}>{busy ? 'Reading…' : 'Receive'}</button>
            {!view.canReceive && <span className="acct-muted">You need accounting.manage in the client to receive notices.</span>}
          </div>
        </div>
        <Message text={message} />
        {results.length > 0 && (
          <table className="acct-table">
            <thead><tr><th>Notice</th><th>Result</th></tr></thead>
            <tbody>
              {results.map((row, index) => (
                <tr key={`${row.fileName}:${index}`}>
                  <td>{row.id ? <button type="button" className="acct-linkbtn" onClick={() => onOpen(row.id!)}>{row.fileName}</button> : row.fileName}</td>
                  <td>{row.error ? <span className="acct-warn">{row.error}</span> : row.duplicate ? 'Received before: kept once, counted as a copy.' : 'Read and queued.'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </Section>
      <Section title="What happens to each notice">
        <ol className="an-steps">
          <li>It is read: what kind of notice it is, and each figure with the line it came from and how sure the reader is.</li>
          <li>It is matched to a facility our books hold, by CUSIP, ISIN or LoanX ID first, then by a person&apos;s earlier match, then by borrower and facility name. A name match that is not clearly ahead waits for a person.</li>
          <li>It is checked against the facility&apos;s global outstanding and contract on file, and allocated to our holdings.</li>
          <li>A paydown, rate set or restructuring is proposed as a draft in its workflow; interest, PIK and fee notices are checked and filed.</li>
          <li>{view.documentType ? 'The file is kept in Documents as an Agent notice, linked to the facility and its borrower.' : 'The file would be kept in Documents as an Agent notice once that document type is set up.'} Payment instructions in a notice are flagged and never taken.</li>
        </ol>
      </Section>
    </div>
  );
}

// ---------------------------------------------------------------------------------------------------
// One notice

interface NoticeProps {
  view: NoticeView;
  tab: NoticeTab;
  dates: AccountingDates;
  onTab: (tab: NoticeTab) => void;
  onBack: () => void;
  onChanged: () => Promise<void>;
  onOpenBatch: (batchId: string) => void;
}

export function AgentNoticePanel({ view, tab, dates, onTab, onBack, onChanged, onOpenBatch }: NoticeProps) {
  const notice = view.notice;
  const stage = stageOf(notice, Object.fromEntries(view.batches.map((batch) => [batch.id, batch])));
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [reason, setReason] = useState('');
  const overall = worstLevel(view.checks);
  const live = notice.batchIds.length ? view.batches.find((batch) => ['DRAFT', 'AWAITING_APPROVAL', 'BOOKED', 'BOOKING'].includes(batch.status)) : null;
  const closedStage = !OPEN_STAGES.includes(stage);
  const canDraft = notice.canManage && !closedStage && !live && Boolean(view.proposal.workflow) && overall !== 'stop' && !view.proposal.missing.length;

  async function act(run: () => Promise<{ error: string }>, done: string) {
    setBusy(true);
    setMessage('');
    const result = await run();
    setBusy(false);
    setMessage(result.error || done);
    if (!result.error) await onChanged();
    return !result.error;
  }
  async function makeDraft() {
    setBusy(true);
    setMessage('');
    const result = await draftFromAgentNotice(notice.id, dates);
    setBusy(false);
    if (result.error || !result.batch) return setMessage(result.error || 'The draft was not made.');
    await onChanged();
    onOpenBatch(result.batch.id);
  }
  async function openFile() {
    if (!notice.storagePath) return;
    const link = await agentNoticeFileLink(notice.storagePath);
    if (link) window.open(link, '_blank', 'noopener');
    else setMessage('The file could not be opened.');
  }

  return (
    <>
      <div className="acct-wf-head">
        <small className="acct-sub">Accounting · Agent notices · <button type="button" className="acct-linkbtn" onClick={onBack}>Back to the queue</button></small>
        <div className="resp-detail-title acct-wf-title" role="heading" aria-level={2}>
          {notice.fileName}
          <small className="acct-sub">
            <Text name="Kind" value={NOTICE_KIND_LABELS[view.kind]} formula="What the notice is about, as read from its words (a person's correction wins)." /> · {view.facility ? <Text name="Facility" value={view.facility.name} formula={notice.match?.why || 'Matched to a facility our books hold.'} /> : 'No facility yet'} · <StageTag stage={stage} />
          </small>
        </div>
        <p className="an-says"><Text name="What the notice says" value={noticeSummary(notice)} formula="The notice in one line, from the figures read (with a person's corrections)." /></p>
      </div>
      <div className="acct-actions an-actions">
        {live ? (
          <button type="button" className="btn btn-primary" onClick={() => onOpenBatch(live.id)}>Open the draft in Workflows</button>
        ) : view.proposal.workflow ? (
          <button type="button" className="btn btn-primary" disabled={busy || !canDraft} title={canDraft ? undefined : overall === 'stop' ? 'A check stops it: see Checks.' : view.proposal.missing.length ? `Give ${view.proposal.missing.join(', ')} first.` : undefined} onClick={() => void makeDraft()}>Make a draft</button>
        ) : null}
        {notice.canManage && !closedStage && !live && <button type="button" className="btn" disabled={busy || !notice.securityId} onClick={() => void act(() => decideAgentNotice(notice.id, 'FILED', null), 'Filed.')}>File</button>}
        {notice.canManage && !closedStage && !live && (
          <>
            <input className="text-input an-reason" value={reason} onChange={(event) => setReason(event.target.value)} placeholder="Why reject it" aria-label="Why reject it" />
            <button type="button" className="btn" disabled={busy || !reason.trim()} onClick={() => void act(() => decideAgentNotice(notice.id, 'REJECTED', reason.trim()), 'Rejected.')}>Reject</button>
          </>
        )}
        {notice.canManage && (stage === 'FILED' || stage === 'REJECTED' || stage === 'REPEAT') && <button type="button" className="btn" disabled={busy} onClick={() => void act(() => decideAgentNotice(notice.id, 'RECEIVED', null), 'Reopened.')}>Reopen</button>}
        {notice.storagePath && <button type="button" className="btn" onClick={() => void openFile()}>Open the file</button>}
      </div>
      <Message text={message} />
      <Tabs keys={NOTICE_TABS} labels={{ ...ONE_TABS, checks: { label: overall === 'stop' ? 'Checks (stop)' : overall === 'warn' ? 'Checks (look)' : 'Checks' } }} tab={tab} onTab={onTab} />
      {tab === 'notice' ? <NoticeTabView view={view} onChanged={onChanged} />
        : tab === 'facility' ? <FacilityTabView view={view} onChanged={onChanged} />
          : tab === 'checks' ? <ChecksTabView view={view} />
            : <BookingTabView view={view} onOpenBatch={onOpenBatch} />}
    </>
  );
}

/** The notice's text with each figure read from it outlined where it was read. */
function NoticeBody({ view }: { view: NoticeView }) {
  const body = view.notice.body || '';
  const spans = useMemo(() => {
    const out: Array<{ start: number; end: number; label: string }> = [];
    for (const name of Object.keys(view.notice.reading.fields) as NoticeField[]) {
      const field = view.notice.reading.fields[name];
      if (field && field.end > field.start && field.end <= body.length) out.push({ start: field.start, end: field.end, label: NOTICE_FIELD_LABELS[name] });
    }
    out.sort((a, b) => a.start - b.start || b.end - a.end);
    const kept: typeof out = [];
    for (const span of out) if (!kept.length || span.start >= kept[kept.length - 1].end) kept.push(span);
    return kept;
  }, [view, body]);
  if (!body) return <p className="resp-note">The notice&apos;s text is not kept.</p>;
  const parts: ReactNode[] = [];
  let at = 0;
  spans.forEach((span, index) => {
    if (span.start > at) parts.push(body.slice(at, span.start));
    const words = body.slice(span.start, span.end);
    parts.push(<Derived key={index} name={span.label} how={() => ({ title: span.label, value: words, formula: `Read from the notice as its ${span.label.toLowerCase()}.` })}><mark className="an-mark" title={span.label}>{words}</mark></Derived>);
    at = span.end;
  });
  parts.push(body.slice(at));
  return <pre className="an-body" aria-label="The notice">{parts}</pre>;
}

function shownValue(name: NoticeField, value: string | number | null | undefined) {
  if (value == null || value === '') return '—';
  const type = FIELD_TYPES[name];
  if (typeof value === 'number') {
    if (type === 'amount') return value.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    if (type === 'percent') return `${value.toFixed(4)}%`;
    if (type === 'bps') return `${value} bps`;
    return String(value);
  }
  return value;
}

function NoticeTabView({ view, onChanged }: { view: NoticeView; onChanged: () => Promise<void> }) {
  const notice = view.notice;
  const [editing, setEditing] = useState(false);
  const [kind, setKind] = useState<NoticeKind>(view.kind);
  const [values, setValues] = useState<Partial<Record<NoticeField, string>>>({});
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const shownFields = useMemo(() => {
    const needed = new Set<NoticeField>([...KIND_NEEDS[view.kind], ...(Object.keys(view.reading.fields) as NoticeField[])]);
    return NOTICE_FIELDS.filter((name) => needed.has(name) || editing);
  }, [view, editing]);
  const correctedNames = new Set(Object.keys(notice.corrections?.fields || {}));
  async function save() {
    const fields: Partial<Record<NoticeField, string | number | null>> = {};
    for (const [name, raw] of Object.entries(values) as Array<[NoticeField, string]>) {
      const text = raw.trim();
      if (!text) { fields[name] = null; continue; }
      const type = FIELD_TYPES[name];
      fields[name] = type === 'text' || type === 'date' ? text : Number(text.replace(/[,%\s]|bps/gi, ''));
    }
    setBusy(true);
    const result = await correctAgentNotice(notice.id, { kind: kind !== notice.kind || notice.corrections?.kind ? kind : null, fields });
    setBusy(false);
    setMessage(result.error || 'Saved. The checks and the proposal are worked out again.');
    if (!result.error) {
      setEditing(false);
      setValues({});
      await onChanged();
    }
  }
  return (
    <div className="acct-tab">
      <div className="an-split">
        <div className="an-main">
          <Section title="What was read" aside={notice.canManage && !editing ? <button type="button" className="acct-linkbtn" onClick={() => setEditing(true)}>Correct</button> : null}>
            {editing && (
              <label className="sup-field">
                <span>Kind</span>
                <select className="text-input" value={kind} onChange={(event) => setKind(event.target.value as NoticeKind)} aria-label="Kind">
                  {NOTICE_KINDS.map((code) => <option key={code} value={code}>{NOTICE_KIND_LABELS[code]}</option>)}
                </select>
              </label>
            )}
            <table className="acct-table an-fields">
              <thead><tr><th>Field</th><th>Value (global)</th><th>How read</th><th className="num">Sure</th></tr></thead>
              <tbody>
                {shownFields.map((name) => {
                  const field = view.reading.fields[name];
                  const corrected = correctedNames.has(name);
                  return (
                    <tr key={name}>
                      <td>{NOTICE_FIELD_LABELS[name]}</td>
                      <td>
                        {editing ? (
                          <input className="text-input" aria-label={NOTICE_FIELD_LABELS[name]} placeholder={field ? String(field.value) : FIELD_TYPES[name] === 'date' ? 'YYYY-MM-DD' : ''} value={values[name] ?? ''} onChange={(event) => setValues({ ...values, [name]: event.target.value })} />
                        ) : (
                          <Text name={NOTICE_FIELD_LABELS[name]} value={field ? shownValue(name, field.value) : 'Not in the notice'} formula={corrected ? 'Corrected by a person; the notice\'s own reading is kept.' : field ? `Read from the notice (${field.how}).` : 'The notice does not say it.'} rows={field ? [tRow('Words in the notice', field.raw || '—'), tRow('Line', field.line || '—')] : []} />
                        )}
                      </td>
                      <td>{corrected ? 'Corrected' : field ? field.how[0].toUpperCase() + field.how.slice(1) : '—'}</td>
                      <td className="num">{field ? <Text name="Sure" value={`${Math.round(field.confidence * 100)}%`} formula="How sure the reader is: a labelled value is surer than one found in a sentence or worked out from other figures. A person's correction is 100%." /> : '—'}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
            {editing && (
              <div className="acct-actions">
                <button type="button" className="btn btn-primary" disabled={busy} onClick={() => void save()}>Save corrections</button>
                <button type="button" className="btn" onClick={() => { setEditing(false); setValues({}); setKind(view.kind); }}>Cancel</button>
                <span className="acct-muted">A blank box keeps the reading. Dates as YYYY-MM-DD; amounts, percent and bps as numbers.</span>
              </div>
            )}
            <Message text={message} />
          </Section>
          {view.reading.tranches.length > 0 && (
            <Section title="Tranches">
              <table className="acct-table">
                <thead><tr><th>Tranche</th><th className="num">Global amount</th><th className="num">Margin</th><th>Maturity</th></tr></thead>
                <tbody>
                  {view.reading.tranches.map((row) => (
                    <tr key={`${row.name}:${row.start}`}>
                      <td><Text name="Tranche" value={row.name} formula="A tranche the notice restructures the facility into." /></td>
                      <td className="num"><Fig name={`${row.name} global amount`} value={row.amount} formula="The tranche's amount for the whole facility, as the notice states it." /></td>
                      <td className="num"><Text name={`${row.name} margin`} value={row.spreadBps != null ? `${row.spreadBps} bps` : null} formula="The tranche's margin over the benchmark, as the notice states it." /></td>
                      <td><Text name={`${row.name} maturity`} value={row.maturity} formula="The tranche's maturity, as the notice states it." /></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </Section>
          )}
          {(view.reading.paymentInstructions || view.related.length > 0) && (
            <Section title="Revisions and warnings">
              {view.reading.paymentInstructions && <p className="acct-warn">The notice carries payment instructions. They are never taken from a notice: call the agent on a number already on file before anything changes.</p>}
              {view.related.map((row) => <p key={row.id} className="acct-muted">This notice {row.relation} {row.fileName}, received {when(row.receivedAt)}.</p>)}
            </Section>
          )}
        </div>
        <div className="an-side">
          <Section title="The notice">
            <p className="acct-muted">{notice.subject ? <>Subject: {notice.subject}<br /></> : null}{notice.sender ? <>From: {notice.sender}<br /></> : null}Received {when(notice.receivedAt)}{notice.receivedByName ? ` by ${notice.receivedByName}` : ''}{notice.copies > 1 ? ` · ${notice.copies} copies` : ''}</p>
            <NoticeBody view={view} />
          </Section>
        </div>
      </div>
    </div>
  );
}

function FacilityTabView({ view, onChanged }: { view: NoticeView; onChanged: () => Promise<void> }) {
  const notice = view.notice;
  const [picked, setPicked] = useState(notice.securityId || '');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const method = (notice.match?.method || 'NONE') as MatchMethod;
  const sure = Boolean(notice.securityId) && (notice.match?.sure || method === 'PERSON');
  async function use(securityId: string | null) {
    setBusy(true);
    const result = await confirmAgentNoticeFacility(notice.id, securityId);
    setBusy(false);
    setMessage(result.error || (securityId ? 'The facility is set and remembered for later notices with the same names.' : 'The facility is cleared.'));
    if (!result.error) await onChanged();
  }
  const scored = view.candidates.filter((row) => row.score != null).slice(0, 8);
  const facility = view.facility;
  return (
    <div className="acct-tab">
      <Section title="Matched facility">
        {facility ? (
          <div className="acct-tiles">
            <Tile label="Facility"><Text name="Facility" value={facility.name} formula={notice.match?.why || 'Matched to a facility our books hold.'} rows={[tRow('Code', facility.code), tRow('Borrower', facility.issuerName)]} /></Tile>
            <Tile label="Matched by" tone={sure ? undefined : 'warn'} sub={sure ? 'sure' : 'a person must confirm'}><Text name="Matched by" value={MATCH_METHOD_LABELS[method]} formula="CUSIP, ISIN or LoanX ID on file is sure. A name match is sure at 80% or more and 15 points ahead of the next facility." rows={[tRow('Score', notice.match?.score != null ? `${Math.round(notice.match.score * 100)}%` : null), tRow('Why', notice.match?.why)]} /></Tile>
            <Tile label="Global outstanding on file"><Fig name="Global outstanding on file" value={facility.outstandingOnFile} formula="The facility's current outstanding amount (CURRENT_OUTSTANDING_AMOUNT) on the notice's effective day, as known on the Knowledge date: the whole facility, every lender." /></Tile>
            <Tile label="We hold"><Fig name="We hold" value={facility.holdings.reduce((sum, row) => sum + row.face, 0)} formula="The face our books hold on the notice's effective day, as known on the Knowledge date." rows={facility.holdings.map((row) => mRow(`${row.bookName} · ${row.positionName}`, row.face))} /></Tile>
          </div>
        ) : <p className="resp-note acct-warn">{notice.match?.why || 'No facility we hold matched the notice.'} Pick it below.</p>}
        {notice.canManage && sure === false && facility && <div className="acct-actions"><button type="button" className="btn btn-primary" disabled={busy} onClick={() => void use(facility.securityId)}>Confirm {facility.name}</button></div>}
        {(notice.match?.unknownIdentifiers || []).length > 0 && <p className="acct-muted">Identifiers in the notice that are on no facility we hold: {(notice.match?.unknownIdentifiers || []).map((row) => `${row.kind} ${row.value}`).join(', ')}. Add them to the facility to match its notices surely.</p>}
      </Section>
      {facility && facility.holdings.length > 0 && (
        <Section title="Our holdings on the day">
          <table className="acct-table">
            <thead><tr><th>Fund</th><th>Position</th><th className="num">Face</th></tr></thead>
            <tbody>
              {facility.holdings.map((row) => (
                <tr key={row.positionId}>
                  <td><Text name="Fund" value={row.bookName} formula="The book holding the facility." /></td>
                  <td><Text name="Position" value={row.positionName} formula="The position the book holds the facility in." /></td>
                  <td className="num"><Fig name={`${row.positionName} face`} value={row.face} formula="Face held on the notice's effective day, as known on the Knowledge date." /></td>
                </tr>
              ))}
            </tbody>
          </table>
        </Section>
      )}
      <Section title="Other facilities it could be">
        {scored.length ? (
          <table className="acct-table">
            <thead><tr><th>Facility</th><th>Borrower</th><th className="num">Score</th><th /></tr></thead>
            <tbody>
              {scored.map((row) => (
                <tr key={row.securityId}>
                  <td><Text name="Facility" value={row.name} formula="A facility our books hold." rows={[tRow('Code', row.code)]} /></td>
                  <td><Text name="Borrower" value={row.issuerName} formula="The facility's issuer on file." /></td>
                  <td className="num"><Text name="Score" value={`${Math.round((row.score || 0) * 100)}%`} formula="How well the notice's borrower and facility names fit this facility: 75% borrower name, 15% facility words, 10% agent." /></td>
                  <td>{notice.canManage && row.securityId !== notice.securityId && <button type="button" className="acct-linkbtn" disabled={busy} onClick={() => void use(row.securityId)}>Use this</button>}</td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : <p className="resp-note">No other facility we hold scores against the notice.</p>}
        {notice.canManage && (
          <div className="acct-form">
            <label className="sup-field acct-grow">
              <span>Pick any facility we hold</span>
              <select className="text-input" value={picked} onChange={(event) => setPicked(event.target.value)} aria-label="Pick any facility we hold">
                <option value="">Choose…</option>
                {[...view.candidates].sort((a, b) => a.name.localeCompare(b.name)).map((row) => <option key={row.securityId} value={row.securityId}>{row.name}{row.issuerName ? ` (${row.issuerName})` : ''}</option>)}
              </select>
            </label>
            <div className="acct-actions">
              <button type="button" className="btn" disabled={busy || !picked || picked === notice.securityId} onClick={() => void use(picked)}>Use this facility</button>
              {notice.securityId && <button type="button" className="btn" disabled={busy} onClick={() => void use(null)}>Clear</button>}
            </div>
          </div>
        )}
        <Message text={message} />
      </Section>
    </div>
  );
}

function ChecksTabView({ view }: { view: NoticeView }) {
  const allocation = view.allocation;
  const order: Record<NoticeCheck['level'], number> = { stop: 0, warn: 1, info: 2, ok: 3 };
  const checks = [...view.checks].sort((a, b) => order[a.level] - order[b.level]);
  return (
    <div className="acct-tab">
      <Section title="Checks">
        <ul className="an-checks">
          {checks.map((check) => (
            <li key={`${check.key}:${check.text}`} className={`an-check an-check-${check.level}`}>
              <Tag tone={check.level === 'ok' ? 'ok' : check.level === 'stop' ? 'stop' : check.level === 'warn' ? 'warn' : 'muted'} name="Check" value={LEVEL_LABELS[check.level]} formula="Stop blocks a draft; Warn needs a look; OK passes; Info is said for context." />
              <Derived name={`Check: ${check.key}`} how={() => ({ title: check.text, value: LEVEL_LABELS[check.level], formula: check.text, rows: (check.rows || []).map((row) => tRow(row.label, row.value)) })}><span>{check.text}</span></Derived>
            </li>
          ))}
        </ul>
      </Section>
      {view.kind === 'RATE_SET' && (
        <Section title="Rate">
          <div className="acct-tiles">
            <Tile label="Fixing"><Text name="Fixing" value={pct(view.reading.fields.baseRate?.value as number | undefined)} formula="The benchmark rate the agent set for the new period." rows={[tRow('Benchmark', view.reading.fields.benchmark?.value as string | undefined), tRow('Floor', pct(view.reading.fields.floor?.value as number | undefined))]} /></Tile>
            <Tile label="Margin"><Text name="Margin" value={view.reading.fields.spreadBps ? `${view.reading.fields.spreadBps.value} bps` : null} formula="The margin over the benchmark the notice states." rows={[tRow('On file', rollSpread(view) != null ? `${rollSpread(view)} bps` : null)]} /></Tile>
            <Tile label="All-in rate"><Text name="All-in rate" value={pct(view.reading.fields.allInRate?.value as number | undefined)} formula="The all-in rate the notice states; checked against the fixing (at the floor or above) plus the margin." rows={[tRow('Fixing', pct(view.reading.fields.baseRate?.value as number | undefined)), tRow('Margin', view.reading.fields.spreadBps ? `${view.reading.fields.spreadBps.value} bps` : null)]} /></Tile>
          </div>
        </Section>
      )}
      {allocation && (
        <Section title="Our share">
          <div className="acct-tiles">
            <Tile label="Global outstanding" sub={allocation.globalFrom === 'NOTICE' ? 'as the notice states' : allocation.globalFrom === 'ON_FILE' ? 'on file' : 'what we hold'}><Fig name="Global outstanding" value={allocation.global} formula="The facility's outstanding before the event: as the notice states it, else on file on the day, else what we hold." /></Tile>
            <Tile label="We hold"><Fig name="We hold" value={allocation.held} formula="Our books' face on the effective day, as known on the Knowledge date." /></Tile>
            <Tile label="Our share"><Text name="Our share" value={pct(allocation.sharePct)} formula="We hold ÷ global outstanding." rows={[mRow('We hold', allocation.held), mRow('Global outstanding', allocation.global)]} /></Tile>
            <Tile label="Our amount"><Fig name="Our amount" value={allocation.ours} formula="The notice's global amount × our share, to the cent." rows={[tRow('Our share', pct(allocation.sharePct))]} /></Tile>
          </div>
          {allocation.rows.length > 0 && (
            <table className="acct-table">
              <thead><tr><th>Fund</th><th>Position</th><th className="num">Face</th><th className="num">Amount</th></tr></thead>
              <tbody>
                {allocation.rows.map((row) => (
                  <tr key={row.positionId}>
                    <td><Text name="Fund" value={row.bookName} formula="The book holding the facility." /></td>
                    <td><Text name="Position" value={row.positionName} formula="The position the amount falls on." /></td>
                    <td className="num"><Fig name={`${row.positionName} face`} value={row.face} formula="Face held on the effective day." /></td>
                    <td className="num"><Fig name={`${row.positionName} amount`} value={row.amount} formula="Our amount allocated by face, the largest remainder taking the last cent." /></td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </Section>
      )}
    </div>
  );
}

/** The margin on file of the contract the notice rolls, when the facility has one. */
function rollSpread(view: NoticeView): number | null {
  const start = view.reading.fields.periodStart?.value;
  const contract = view.facility?.contracts.find((row) => String(row.attributes.CONTRACT_END_DATE || '').slice(0, 10) === start) || view.facility?.contracts[0];
  const value = contract ? Number(contract.attributes.CONTRACT_SPREAD_BPS) : NaN;
  return Number.isFinite(value) ? value : null;
}

function BookingTabView({ view, onOpenBatch }: { view: NoticeView; onOpenBatch: (batchId: string) => void }) {
  const plan = view.plan;
  return (
    <div className="acct-tab">
      <Section title="What it becomes">
        <div className="acct-tiles">
          <Tile label="Workflow"><Text name="Workflow" value={view.proposal.workflow ? WORKFLOW_LABELS[view.proposal.workflow] : 'Nothing to book: file it'} formula={view.proposal.why} /></Tile>
          {plan && <Tile label="Effective"><Text name="Effective" value={plan.effectiveDate} formula="The day the workflow books on: the notice's effective day." /></Tile>}
          {view.proposal.missing.length > 0 && <Tile label="Still needs" tone="warn"><Text name="Still needs" value={view.proposal.missing.join(', ')} formula="What must be given (on the Notice or Facility tab) before a draft can be made." /></Tile>}
        </div>
        <p className="acct-muted">{view.proposal.why}</p>
      </Section>
      {(plan || view.planError) && (
        <Section title="Preview from the workflow" aside={plan ? plan.title : undefined}>
          {view.planError && <p className="acct-warn">{view.planError}</p>}
          {plan && plan.blocking.length > 0 && <ul className="an-list acct-warn">{plan.blocking.map((text) => <li key={text}>{text}</li>)}</ul>}
          {plan && plan.warnings.length > 0 && <ul className="an-list acct-muted">{plan.warnings.map((text) => <li key={text}>{text}</li>)}</ul>}
          {plan && plan.changes.length > 0 && (
            <table className="acct-table">
              <thead><tr><th>Record</th><th>Field</th><th>On file</th><th>After</th><th>From</th></tr></thead>
              <tbody>
                {plan.changes.map((change) => (
                  <tr key={`${change.entityId}:${change.attributeCode}`}>
                    <td><Text name="Record" value={change.entityName} formula="The record the workflow changes." /></td>
                    <td>{change.attributeCode}</td>
                    <td><Text name={`${change.attributeCode} on file`} value={change.before} formula="The value on file before the booking." /></td>
                    <td><Text name={`${change.attributeCode} after`} value={change.after} formula="The value the booking sets, from the notice." /></td>
                    <td><Text name="From" value={change.validFrom} formula="The day the new value takes effect." /></td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          {plan && plan.contracts.length > 0 && (
            <table className="acct-table">
              <thead><tr><th>New contract version</th><th>Fixing</th><th>Margin (bps)</th><th>Starts</th><th>Ends</th></tr></thead>
              <tbody>
                {plan.contracts.map((contract) => (
                  <tr key={contract.key}>
                    <td><Text name="Contract" value={contract.name} formula="The contract version the roll creates, copied from the one it rolls." /></td>
                    <td><Text name="Fixing" value={contract.attributes.CONTRACT_BASE_RATE_FIXING ?? null} formula="The fixing the notice set for the new period." /></td>
                    <td><Text name="Margin" value={contract.attributes.CONTRACT_SPREAD_BPS ?? null} formula="The margin for the new period: the notice's when it differs from the contract on file." /></td>
                    <td><Text name="Starts" value={contract.attributes.CONTRACT_EFFECTIVE_DATE ?? null} formula="The new period's first day." /></td>
                    <td><Text name="Ends" value={contract.attributes.CONTRACT_END_DATE ?? null} formula="The new period's end, as the notice states it." /></td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          {plan && plan.legs.length > 0 && (
            <div className="acct-tablewrap">
              <table className="acct-table">
                <thead><tr><th>Fund</th><th>Position</th><th>What</th><th className="num">Face</th><th className="num">Amount</th><th className="num">Share</th></tr></thead>
                <tbody>
                  {plan.legs.map((leg) => (
                    <tr key={leg.key}>
                      <td><Text name="Fund" value={leg.bookName} formula="The book the leg books on." /></td>
                      <td><Text name="Position" value={leg.positionName} formula="The position the leg books on." rows={[tRow('Security', leg.securityName)]} /></td>
                      <td><Text name="What" value={leg.what} formula={leg.detail || 'What the workflow does on this leg.'} /></td>
                      <td className="num"><Fig name={`${leg.positionName} face`} value={leg.face} formula="Face the leg moves or holds, from the workflow's own plan." /></td>
                      <td className="num"><Fig name={`${leg.positionName} amount`} value={leg.amount} formula="The amount the workflow books on this leg, from its own plan." /></td>
                      <td className="num"><Text name="Share" value={leg.sharePct != null ? pct(leg.sharePct, 4) : null} formula="The leg's share of the global amount." /></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Section>
      )}
      <Section title="Drafts made from it">
        {view.batches.length ? (
          <table className="acct-table">
            <thead><tr><th>Workflow</th><th>Title</th><th>Status</th><th>Date</th><th /></tr></thead>
            <tbody>
              {view.batches.map((batch: NoticeBatch) => (
                <tr key={batch.id}>
                  <td><Text name="Workflow" value={WORKFLOW_LABELS[batch.kind as WorkflowKind] || batch.kind} formula="The workflow the draft was made in." /></td>
                  <td><Text name="Title" value={batch.title} formula="The workflow's own title for the booking." /></td>
                  <td><Text name="Status" value={batch.status.toLowerCase().replace(/_/g, ' ')} formula="Where the booking stands in Workflows." rows={[tRow('Made by', batch.createdByName), tRow('Approved by', batch.approvedByName)]} /></td>
                  <td><Text name="Date" value={batch.effectiveDate} formula="The day it books on." /></td>
                  <td><button type="button" className="acct-linkbtn" onClick={() => onOpenBatch(batch.id)}>Open in Workflows</button></td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : <p className="resp-note">No draft yet. Make a draft puts it in Workflows, where it is checked, approved and booked like any other.</p>}
      </Section>
    </div>
  );
}

export { NOTICE_TAB_INFO };

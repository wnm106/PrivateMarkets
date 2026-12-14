'use client';

/**
 * Accounting > Journals: every posting a person makes by hand, on every book, in one place. Inbox, New
 * journal, Adjust a position, Upload, Recurring and History. What each tab shows comes from
 * journalDesk (packages/graphql/src/lib/accounting/journal-desk.ts), the builder the page publishes and
 * read_surface reads; the database keeps every rule. See docs/JOURNALS.md.
 */
import { useMemo, useState, type ReactNode } from 'react';
import {
  JOURNAL_ITEMS, JOURNAL_ITEM_LABELS, JOURNAL_TAB_INFO, deskJournalLines, formLinesOf, journalDesk, parseJournalCsv, waitsForApproval,
  type DeskFormLine, type JournalAction, type JournalDesk, type JournalDeskView, type JournalItem, type JournalRow, type PendingRow, type ScheduleRow,
} from '@tapestrai/graphql/src/lib/accounting/journal-desk';
import {
  attachJournalDocuments, bookDueSchedules, decideJournalSchedule, decideManualJournal, decidePendingPosting, discardJournalDraft, endJournalSchedule,
  journalDocumentLink, postJournal, postJournals, retireJournalTemplate, reverseJournal, saveJournalDraft, saveJournalTemplate, setJournalApprovalOver,
  setJournalSchedule, voidManualJournal,
} from '@/lib/accounting';
import { Derived } from '@/components/detail/DerivedValue';
import { Fig, Section, Tabs, Text } from './PositionViews';
import { mRow, tRow } from './working';

const ITEM_TABS = Object.fromEntries(JOURNAL_ITEMS.map((key) => [key, { label: JOURNAL_ITEM_LABELS[key] }])) as Record<JournalItem, { label: string }>;
const ACTION_LABELS: Record<JournalAction, string> = { APPROVE: 'Approve', REJECT: 'Reject', VOID: 'Void', REVERSE: 'Reverse', COPY: 'Copy' };
const when = (at: string | null | undefined) => (at ? new Date(at).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' }) : '—');
const blankLines = (): DeskFormLine[] => [{ account: '', debit: '', credit: '', memo: '', position: '' }, { account: '', debit: '', credit: '', memo: '', position: '' }];

/** What New journal or Adjust a position opens with: a copy, a template, a draft or a reversal. */
export interface JournalSeed { bookId: string; date?: string | null; description: string; lines: DeskFormLine[]; basis?: string | null; draftId?: string | null; templateKey?: string | null; adjust?: boolean }

interface PanelProps {
  item: JournalItem;
  view: JournalDeskView;
  onItem: (item: JournalItem) => void;
  onChanged: () => Promise<void>;
}

export function JournalsPanel({ item, view, onItem, onChanged }: PanelProps) {
  const desk = useMemo(() => journalDesk(view), [view]);
  const [seed, setSeed] = useState<JournalSeed | null>(null);
  const open = (next: JournalSeed) => {
    setSeed(next);
    onItem(next.adjust ? 'adjust' : 'new');
  };
  const counts = desk?.inbox;
  const waiting = counts ? counts.waitingForMe.length + counts.postingsToApprove.length + counts.schedulesToApprove.length : 0;
  return (
    <>
      <div className="acct-wf-head">
        <small className="acct-sub">Accounting · Journals</small>
        <div className="resp-detail-title acct-wf-title" role="heading" aria-level={2}>
          {item === 'inbox' ? 'Journals' : JOURNAL_ITEM_LABELS[item]}
          <small className="acct-sub">{JOURNAL_TAB_INFO[item].purpose} Read on <Text name="Journals read on" value={view.date} formula="The As Of date in the top bar: journals dated up to this day are listed, and new journals default to it. Known in the top bar says which version of each journal is shown." /></small>
        </div>
      </div>
      <Tabs keys={JOURNAL_ITEMS} labels={{ ...ITEM_TABS, inbox: { label: waiting ? `Inbox (${waiting})` : 'Inbox' } }} tab={item} onTab={(next) => { if (next !== 'new' && next !== 'adjust') setSeed(null); onItem(next); }} />
      {!desk ? <p className="resp-note" role="status">The journals are not read yet, or this database does not have them.</p>
        : item === 'inbox' ? <InboxTab desk={desk} view={view} onChanged={onChanged} onOpen={open} onItem={onItem} />
          : item === 'new' ? <JournalForm key={`new:${seed?.draftId || seed?.templateKey || seed?.description || ''}`} desk={desk} seed={seed && !seed.adjust ? seed : null} adjust={false} onChanged={onChanged} onDone={() => setSeed(null)} />
            : item === 'adjust' ? <JournalForm key={`adjust:${seed?.description || ''}`} desk={desk} seed={seed && seed.adjust ? seed : null} adjust onChanged={onChanged} onDone={() => setSeed(null)} />
              : item === 'upload' ? <UploadTab desk={desk} onChanged={onChanged} />
                : item === 'recurring' ? <RecurringTab desk={desk} onChanged={onChanged} />
                  : <HistoryTab desk={desk} onChanged={onChanged} onOpen={open} />}
    </>
  );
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

/** An input that answers right-click with what it is for. */
function Field({ name, value, formula, children }: { name: string; value: string | null | undefined; formula: string; children: ReactNode }) {
  return <Derived name={name} how={() => ({ title: name, value: value || 'Not given', formula })}>{children}</Derived>;
}

function Message({ text }: { text: string }) {
  return text ? <p className="resp-note" role="status">{text}</p> : null;
}

// ---------------------------------------------------------------------------------------------
// The journal list, on the Inbox and History: lines, where each stands, who did what, and its steps.

function JournalTable({ rows, desk, onChanged, onOpen, empty }: { rows: JournalRow[]; desk: JournalDesk; onChanged: () => Promise<void>; onOpen: (seed: JournalSeed) => void; empty: string }) {
  const [reason, setReason] = useState('');
  const [reverseOn, setReverseOn] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  if (!rows.length) return <p className="resp-note">{empty}</p>;
  const stepsShown = rows.some((row) => row.actions.some((action) => action !== 'COPY'));

  async function act(row: JournalRow, action: JournalAction) {
    if (action === 'COPY') {
      return onOpen({
        bookId: row.bookId, description: row.description, basis: row.basis,
        lines: row.lines.map((line) => ({ account: line.account, debit: line.debit == null ? '' : String(line.debit), credit: line.credit == null ? '' : String(line.credit), memo: line.memo || '', position: '' })),
        adjust: row.kind === 'Position adjustment',
      });
    }
    if (action !== 'APPROVE' && !reason.trim()) return setMessage(`Enter a reason first: say why the journal is ${{ REJECT: 'rejected', VOID: 'voided', REVERSE: 'reversed' }[action]}.`);
    setBusy(true);
    setMessage('');
    const day = reverseOn || desk.date;
    const result = action === 'VOID' ? await voidManualJournal(row.bookId, row.key, reason.trim())
      : action === 'REVERSE' ? await reverseJournal(row.bookId, row.key, day, reason.trim())
        : await decideManualJournal(row.bookId, row.key, action === 'APPROVE', reason.trim() || null);
    setBusy(false);
    setMessage(result.error || {
      APPROVE: 'The journal is approved. The next run posts it.', REJECT: 'The journal is rejected.', VOID: 'The journal is voided. The next run takes it out of the books.',
      REVERSE: (result.data as { status?: string } | null)?.status === 'PROPOSED' ? `The reversal on ${day} waits for a second person to approve it.` : `The reversal is booked on ${day}.`,
    }[action]);
    if (!result.error) {
      setReason('');
      await onChanged();
    }
  }

  return (
    <>
      {stepsShown && (
        <div className="acct-form">
          <label className="sup-field acct-grow">
            <span>Reason (needed to reject, void or reverse)</span>
            <input className="text-input" type="text" value={reason} onChange={(event) => setReason(event.target.value)} />
          </label>
          {rows.some((row) => row.actions.includes('REVERSE')) && (
            <label className="sup-field">
              <span>Reverse on</span>
              <Field name={'Reverse on'} value={reverseOn || desk.date} formula={'The day Reverse books the journal\'s lines turned round, As Of by default.'}><input className="text-input" type="date" value={reverseOn || desk.date} onChange={(event) => setReverseOn(event.target.value)} /></Field>
            </label>
          )}
        </div>
      )}
      <Message text={message} />
      <div className="acct-tablewrap">
        <table className="acct-table">
          <thead><tr><th>Date</th><th>Book</th><th>Description</th><th>Account</th><th className="num">Debit</th><th className="num">Credit</th><th>Status</th><th>Entered</th><th>Decided</th><th>Steps</th></tr></thead>
          {rows.map((row) => (
            <tbody key={`${row.bookId}:${row.key}`} className="acct-mj-journal">
              {(row.lines.length ? row.lines : [{ account: '', name: '', position: null, debit: null, credit: null, memo: null }]).map((line, index, all) => (
                <tr key={index}>
                  {index === 0 && (
                    <>
                      <td rowSpan={all.length}><Text name={`Journal date, ${row.description}`} value={row.date} formula={row.onLockedDay ? 'The day the journal belongs to. That day is locked, so the run books it in the first open day as a prior-day adjustment.' : row.standing === 'SCHEDULED' ? 'A reversal booked for a day after As Of: it reaches the books on its day.' : 'The day the journal is booked on.'} rows={row.reversesOn ? [tRow('Reverses on', row.reversesOn)] : undefined} /></td>
                      <td rowSpan={all.length}><Text name={`Journal book, ${row.description}`} value={row.book} formula="The book the journal posts to." /></td>
                      <td rowSpan={all.length}>
                        <Text name={`Journal description, ${row.date}`} value={row.description} formula="What the person who entered the journal said it is for." rows={[tRow('Kind', row.kind), tRow('Basis', row.basis || 'Every basis the book keeps'), tRow('Currency', row.currency), ...(row.file ? [tRow('From the file', row.file)] : [])]} />
                        <div className="acct-muted"><Text name={`Journal kind, ${row.description}`} value={`${row.kind}${row.basis ? ` · ${row.basis} only` : ''}${row.reversesOn ? ` · reverses ${row.reversesOn}` : ''}`} formula="Manual journal, Reversal, Position adjustment, Recurring (a schedule's period) or From a file; the basis it posts on when not every basis; and the day it reverses on." /></div>
                        {row.documents.length > 0 && <div className="acct-muted">{row.documents.map((doc) => <button key={doc.id} type="button" className="acct-linkbtn" onClick={() => void journalDocumentLink(doc.storagePath).then((url) => url && window.open(url, '_blank', 'noopener'))}>{doc.fileName}</button>)}</div>}
                      </td>
                    </>
                  )}
                  <td><Text name={`Journal account, ${row.description}`} value={line.account ? `${line.account} ${line.name === line.account ? '' : line.name}`.trim() + (line.position ? ` · ${line.position}` : '') : '—'} formula={line.position ? "The control account the line moves, and the position whose balance it moves." : 'The account the line posts to, as entered.'} rows={line.memo ? [tRow('Memo', line.memo)] : undefined} />{line.memo && <div className="acct-muted">{line.memo}</div>}</td>
                  <td className="num">{line.debit == null ? '' : <Fig name={`Debit ${line.account}, ${row.description}`} value={line.debit} formula="The line's debit, as entered." />}</td>
                  <td className="num">{line.credit == null ? '' : <Fig name={`Credit ${line.account}, ${row.description}`} value={line.credit} formula="The line's credit, as entered." />}</td>
                  {index === 0 && (
                    <>
                      <td rowSpan={all.length}>
                        <span className={`acct-badge${row.standing === 'WAITING' ? ' is-warn' : ''}`}><Text name={`Journal status, ${row.description}`} value={row.status} formula="Waiting for approval: in no balance yet. Booked: the run posts it as written. Booked for a later day: a reversal waiting for its day. Voided or Rejected: out of the books." rows={row.note ? [tRow('Reason', row.note)] : undefined} /></span>
                        {row.note && <div className="acct-muted">{row.note}</div>}
                      </td>
                      <td rowSpan={all.length}><Text name={`Journal entered by, ${row.description}`} value={row.enteredBy || '—'} formula="Who entered the journal, and when." rows={[tRow('Entered', when(row.enteredAt))]} /><div className="acct-muted">{when(row.enteredAt)}</div></td>
                      <td rowSpan={all.length}><Text name={`Journal decided by, ${row.description}`} value={row.voidedBy || row.decidedBy || '—'} formula="Who approved, rejected or voided the journal." rows={[tRow('Approved or rejected by', row.decidedBy || '—'), tRow('Voided by', row.voidedBy || '—')]} /></td>
                      <td rowSpan={all.length}>
                        <span className="acct-monthend-steps">
                          {row.actions.map((action) => <button key={action} type="button" className={`btn btn-sm${action === 'APPROVE' ? ' btn-primary' : ''}`} disabled={busy} onClick={() => void act(row, action)}>{ACTION_LABELS[action]}</button>)}
                        </span>
                      </td>
                    </>
                  )}
                </tr>
              ))}
            </tbody>
          ))}
        </table>
      </div>
    </>
  );
}

/** Fund postings maker-checker kept for a second person: capital events, closes, accruals, pickups, administrator files. */
function PostingTable({ rows, onChanged, empty }: { rows: PendingRow[]; onChanged: () => Promise<void>; empty: string }) {
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  if (!rows.length) return <p className="resp-note">{empty}</p>;
  async function act(row: PendingRow, action: 'APPROVE' | 'REJECT' | 'WITHDRAW') {
    if (action === 'REJECT' && !note.trim()) return setMessage('Enter a note first: say why the posting is rejected.');
    setBusy(true);
    const result = await decidePendingPosting(row.id, action, note.trim() || null);
    setBusy(false);
    setMessage(result.error || { APPROVE: 'Approved: the posting is booked as it was entered.', REJECT: 'The posting is rejected. Nothing was booked.', WITHDRAW: 'The posting is withdrawn. Nothing was booked.' }[action]);
    if (!result.error) {
      setNote('');
      await onChanged();
    }
  }
  return (
    <>
      {rows.some((row) => row.actions.length > 0) && (
        <label className="sup-field acct-monthend-note">
          <span>Note (needed to reject)</span>
          <input className="text-input" type="text" value={note} onChange={(event) => setNote(event.target.value)} />
        </label>
      )}
      <Message text={message} />
      <div className="acct-tablewrap">
        <table className="acct-table">
          <thead><tr><th>Date</th><th>Book</th><th>Kind</th><th>What it books</th><th className="num">Amount</th><th>Status</th><th>Entered</th><th>Steps</th></tr></thead>
          <tbody>
            {rows.map((row) => (
              <tr key={row.id}>
                <td><Text name={`Posting date, ${row.summary}`} value={row.date} formula="The day the posting is for." /></td>
                <td><Text name={`Posting book, ${row.summary}`} value={row.book} formula="The book the posting is for." /></td>
                <td><Text name={`Posting kind, ${row.summary}`} value={row.kind} formula="The fund screen the posting was made on: Capital, Fees and carry, Structure, Fund book or Investor close." /></td>
                <td><Text name={`Posting, ${row.book}`} value={row.summary} formula="What the posting books, as the screen described it when it was entered." /></td>
                <td className="num">{row.amount == null ? <Text name={`Posting amount, ${row.summary}`} value="—" formula="This posting has no single amount (a file of journals, or a close)." /> : <Fig name={`Posting amount, ${row.summary}`} value={row.amount} formula="The amount the posting books, as entered." />}</td>
                <td><span className={`acct-badge${row.standing === 'PROPOSED' ? ' is-warn' : ''}`}><Text name={`Posting status, ${row.summary}`} value={row.status} formula="Waiting for approval: nothing is booked yet. Approved and booked: booked as entered when it was approved. Rejected or Withdrawn: nothing was booked." rows={[tRow('Decided by', row.decidedBy || '—'), tRow('Note', row.note || '—')]} /></span>{row.note && <div className="acct-muted">{row.note}</div>}</td>
                <td><Text name={`Posting entered by, ${row.summary}`} value={row.enteredBy || '—'} formula="Who entered the posting, and when." rows={[tRow('Entered', when(row.enteredAt))]} /><div className="acct-muted">{when(row.enteredAt)}</div></td>
                <td><span className="acct-monthend-steps">{row.actions.map((action) => <button key={action} type="button" className={`btn btn-sm${action === 'APPROVE' ? ' btn-primary' : ''}`} disabled={busy} onClick={() => void act(row, action)}>{{ APPROVE: 'Approve', REJECT: 'Reject', WITHDRAW: 'Withdraw' }[action]}</button>)}</span></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
}

// ---------------------------------------------------------------------------------------------
// Inbox

function InboxTab({ desk, view, onChanged, onOpen, onItem }: { desk: JournalDesk; view: JournalDeskView; onChanged: () => Promise<void>; onOpen: (seed: JournalSeed) => void; onItem: (item: JournalItem) => void }) {
  const inbox = desk.inbox;
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const toApprove = inbox.waitingForMe.length + inbox.postingsToApprove.length + inbox.schedulesToApprove.length;
  const mine = [...inbox.myWaiting, ...inbox.rejectedMine];
  const dueTotal = inbox.schedulesDue.reduce((sum, row) => sum + row.dueTotal, 0);
  const openDraft = (id: string) => {
    const draft = view.desk?.drafts.find((row) => row.id === id);
    if (!draft) return;
    const options = (draft.options || {}) as { basis?: string; adjustment?: boolean };
    onOpen({ bookId: draft.bookId, date: draft.date, description: draft.description, lines: formLinesOf(draft.lines as Array<{ account?: string; amount?: number }>), basis: options.basis || null, draftId: draft.id, adjust: Boolean(options.adjustment) });
  };
  async function bookDue() {
    setBusy(true);
    const result = await bookDueSchedules(null, desk.date);
    setBusy(false);
    setMessage(result.error || `Booked ${(result.data as { booked?: number } | null)?.booked ?? 0} recurring periods. The next run posts them.`);
    if (!result.error) await onChanged();
  }
  async function discard(id: string) {
    setBusy(true);
    const result = await discardJournalDraft(id);
    setBusy(false);
    setMessage(result.error || 'The draft is discarded.');
    if (!result.error) await onChanged();
  }
  return (
    <div className="acct-tab">
      <div className="acct-tiles">
        <Tile label="To approve" tone={toApprove ? 'warn' : undefined} sub="journals, postings and schedules"><Text name="To approve" value={toApprove} formula="Journals, fund postings and recurring schedules someone else entered that you may approve." rows={[tRow('Journals', inbox.waitingForMe.length), tRow('Fund postings', inbox.postingsToApprove.length), tRow('Schedules', inbox.schedulesToApprove.length)]} /></Tile>
        <Tile label="Yours waiting" sub="for a second person"><Text name="Yours waiting" value={inbox.myWaiting.length + inbox.myPostings.length} formula="Journals and fund postings you entered that wait for someone else to approve." rows={[tRow('Journals', inbox.myWaiting.length), tRow('Fund postings', inbox.myPostings.length)]} /></Tile>
        <Tile label="Recurring due" tone={inbox.schedulesDue.length ? 'warn' : undefined} sub={<Fig name="Recurring due total" value={dueTotal} formula="The ended periods of every schedule in force that are not booked yet, added up." rows={inbox.schedulesDue.map((row) => mRow(`${row.name} · ${row.book}`, row.dueTotal))} />}><Text name="Recurring periods due" value={inbox.schedulesDue.reduce((sum, row) => sum + row.dueCount, 0)} formula="Periods that have ended on schedules in force and are not booked yet. The next run books them." /></Tile>
        <Tile label="Drafts" sub="yours, not booked"><Text name="Drafts" value={inbox.drafts.length} formula="Journals you saved and have not booked." /></Tile>
      </div>
      <Section title="Waiting for your approval">
        {toApprove === 0 && <p className="resp-note">Nothing waits for you.</p>}
        {inbox.waitingForMe.length > 0 && <JournalTable rows={inbox.waitingForMe} desk={desk} onChanged={onChanged} onOpen={onOpen} empty="" />}
        {inbox.postingsToApprove.length > 0 && <PostingTable rows={inbox.postingsToApprove} onChanged={onChanged} empty="" />}
        {inbox.schedulesToApprove.length > 0 && <ScheduleTable rows={inbox.schedulesToApprove} desk={desk} onChanged={onChanged} />}
      </Section>
      <Section title="Yours: waiting or sent back">
        {mine.length === 0 && inbox.myPostings.length === 0 && <p className="resp-note">Nothing of yours waits or was rejected.</p>}
        {mine.length > 0 && <JournalTable rows={mine} desk={desk} onChanged={onChanged} onOpen={onOpen} empty="" />}
        {inbox.myPostings.length > 0 && <PostingTable rows={inbox.myPostings} onChanged={onChanged} empty="" />}
      </Section>
      <Section title="Drafts and recurring periods due">
        <Message text={message} />
        {inbox.drafts.length === 0 && inbox.schedulesDue.length === 0 && <p className="resp-note">No draft and nothing due.</p>}
        {inbox.drafts.length > 0 && (
          <div className="acct-tablewrap">
            <table className="acct-table">
              <thead><tr><th>Book</th><th>Description</th><th>Date</th><th className="num">Lines</th><th>Saved</th><th>Steps</th></tr></thead>
              <tbody>
                {inbox.drafts.map((draft) => (
                  <tr key={draft.id}>
                    <td><Text name={`Draft book, ${draft.description}`} value={draft.book} formula="The book the draft is for." /></td>
                    <td><Text name={`Draft, ${draft.book}`} value={draft.description} formula="What the draft says the journal is for." /></td>
                    <td><Text name={`Draft date, ${draft.description}`} value={draft.date} formula="The day the draft would book on." /></td>
                    <td className="num"><Text name={`Draft lines, ${draft.description}`} value={draft.lines} formula="The lines saved on the draft." /></td>
                    <td><Text name={`Draft saved, ${draft.description}`} value={when(draft.updatedAt)} formula="When the draft was last saved." /></td>
                    <td><span className="acct-monthend-steps"><button type="button" className="btn btn-sm btn-primary" onClick={() => openDraft(draft.id)}>Open</button><button type="button" className="btn btn-sm" disabled={busy} onClick={() => void discard(draft.id)}>Discard</button></span></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {inbox.schedulesDue.length > 0 && (
          <div className="acct-actions">
            <span className="acct-muted">{inbox.schedulesDue.map((row) => `${row.name} (${row.book}): ${row.dueCount} due`).join(' · ')}</span>
            <button type="button" className="btn" disabled={busy} onClick={() => void bookDue()}>Book what is due</button>
            <button type="button" className="acct-linkbtn" onClick={() => onItem('recurring')}>See Recurring</button>
          </div>
        )}
      </Section>
      <ApprovalSettings desk={desk} onChanged={onChanged} />
    </div>
  );
}

/** Maker-checker: whether it is on, and the amount a journal may be without a second person. */
function ApprovalSettings({ desk, onChanged }: { desk: JournalDesk; onChanged: () => Promise<void> }) {
  const [amounts, setAmounts] = useState<Record<string, string>>({});
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  if (!desk.settings.length) return null;
  async function save(clientId: string) {
    const typed = (amounts[clientId] ?? '').trim();
    const amount = typed === '' ? null : Number(typed.replace(/[,\s]/g, ''));
    if (amount != null && (!Number.isFinite(amount) || amount < 0)) return setMessage('The amount is a number of zero or more, or blank for every journal.');
    setBusy(true);
    const result = await setJournalApprovalOver(clientId, amount);
    setBusy(false);
    setMessage(result.error || (amount == null ? 'Every journal now waits for a second person while maker-checker is on.' : `Journals of ${amount.toLocaleString()} or less now book without a second person.`));
    if (!result.error) await onChanged();
  }
  return (
    <Section title="Maker-checker">
      <Message text={message} />
      {desk.settings.map((row) => (
        <div key={row.clientId} className="acct-form">
          <p className="acct-muted acct-grow">
            Maker-checker is <Text name="Maker-checker" value={row.approvalRequired ? 'on' : 'off'} formula="Set on Accounting > Workflows. On: journals, schedules and fund postings a person enters wait for a second person who has the right to approve." />
            {row.approvalRequired && <>; journals of <Text name="Journal approval amount" value={row.journalApprovalOver == null ? 'any amount' : `over ${row.journalApprovalOver.toLocaleString()}`} formula="A journal whose debits are over this amount waits for a second person; at or under it books at once. Blank: every journal waits." /> wait for a second person.</>}
          </p>
          {row.canChange && row.approvalRequired && (
            <>
              <label className="sup-field">
                <span>Books without approval up to</span>
                <Field name={'Books without approval up to'} value={amounts[row.clientId] ?? (row.journalApprovalOver == null ? '' : String(row.journalApprovalOver))} formula={'A journal whose debits are at or under this amount books at once while maker-checker is on; over it, it waits for a second person. Blank: every journal waits.'}><input className="text-input" inputMode="decimal" placeholder="Blank: every journal waits" value={amounts[row.clientId] ?? (row.journalApprovalOver == null ? '' : String(row.journalApprovalOver))} onChange={(event) => setAmounts({ ...amounts, [row.clientId]: event.target.value })} /></Field>
              </label>
              <button type="button" className="btn" disabled={busy} onClick={() => void save(row.clientId)}>Save amount</button>
            </>
          )}
        </div>
      ))}
    </Section>
  );
}

// ---------------------------------------------------------------------------------------------
// New journal and Adjust a position: one form.

function JournalForm({ desk, seed, adjust, onChanged, onDone }: { desk: JournalDesk; seed: JournalSeed | null; adjust: boolean; onChanged: () => Promise<void>; onDone: () => void }) {
  const manageable = desk.books.filter((book) => book.canManage);
  // An adjustment opens on the first book that holds positions.
  const [bookId, setBookId] = useState(seed?.bookId && manageable.some((book) => book.bookId === seed.bookId) ? seed.bookId
    : (adjust ? manageable.find((book) => book.positions.length) : null)?.bookId || manageable[0]?.bookId || '');
  const [date, setDate] = useState(seed?.date || desk.date);
  const [description, setDescription] = useState(seed?.description || '');
  const [basis, setBasis] = useState(seed?.basis || '');
  const [reversesOn, setReversesOn] = useState('');
  const [lines, setLines] = useState<DeskFormLine[]>(seed?.lines.length ? seed.lines : blankLines());
  const [draftId, setDraftId] = useState<string | null>(seed?.draftId || null);
  const [templateKey, setTemplateKey] = useState<string | null>(seed?.templateKey || null);
  const [files, setFiles] = useState<File[]>([]);
  const [templateName, setTemplateName] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const book = desk.books.find((row) => row.bookId === bookId) || null;
  if (!manageable.length) return <p className="resp-note">You cannot book journals on any book: that needs the right to manage accounting.</p>;
  const adjustable = adjust ? desk.adjustable : [];
  const choices = desk.accounts.filter((account) => !account.isHeader && (!account.isControl || adjustable.includes(account.code)));
  const draft = deskJournalLines(lines, desk.accounts, adjust ? { adjustable } : null);
  const lockedDay = Boolean(book?.lockedThrough) && date <= (book?.lockedThrough as string);
  const setting = desk.settings.find((row) => row.clientId === book?.clientId);
  const waits = Boolean(setting?.approvalRequired) && (setting?.journalApprovalOver == null || draft.debits > setting.journalApprovalOver);
  const templates = desk.templates.filter((template) => template.clientId === book?.clientId && (!template.bookId || template.bookId === bookId));
  const isControl = (code: string) => Boolean(desk.accounts.find((account) => account.code === code)?.isControl);
  const setLine = (index: number, change: Partial<DeskFormLine>) => setLines((rows) => rows.map((row, at) => (at === index ? { ...row, ...change } : row)));
  const problem = draft.problem || (!description.trim() ? 'Enter a description: say what the journal is for.' : reversesOn && reversesOn <= date ? 'A reversal day comes after the journal\'s day.' : null);

  const applyTemplate = (id: string) => {
    const template = templates.find((row) => row.id === id);
    if (!template) return;
    setLines(formLinesOf(template.lines));
    if (!description.trim()) setDescription(template.description || template.name);
    const options = (template.options || {}) as { basis?: string };
    if (options.basis) setBasis(options.basis);
    setTemplateKey(template.name);
  };

  async function book_(event: React.FormEvent) {
    event.preventDefault();
    if (problem || !book) return setMessage(problem || 'Choose a book.');
    setBusy(true);
    setMessage('');
    const result = await postJournal(book.bookId, date, description.trim(), draft.lines, {
      basis: basis || null, reversesOn: reversesOn || null, draftId, templateKey, adjustment: adjust || undefined,
    });
    let note = '';
    if (!result.error && files.length) {
      const key = (result.data as { key?: string } | null)?.key || null;
      const failed = await attachJournalDocuments({ clientId: book.clientId, bookId: book.bookId, key }, files);
      if (failed.length) note = ` These documents were not attached: ${failed.join('; ')}.`;
    }
    setBusy(false);
    const status = (result.data as { status?: string } | null)?.status;
    setMessage(result.error || `${status === 'PROPOSED' ? 'The journal waits for a second person to approve it in Journals > Inbox.' : 'The journal is booked. The next run posts it.'}${reversesOn ? ` Its reversal is booked on ${reversesOn}.` : ''}${note}`);
    if (!result.error) {
      setDescription('');
      setLines(blankLines());
      setReversesOn('');
      setDraftId(null);
      setTemplateKey(null);
      setFiles([]);
      onDone();
      await onChanged();
    }
  }

  async function keepDraft() {
    if (!book) return;
    setBusy(true);
    const result = await saveJournalDraft({
      id: draftId, bookId: book.bookId, date, description: description.trim(),
      lines: lines.filter((line) => line.account || line.debit || line.credit).map((line) => ({ account: line.account, amount: Number(line.debit || 0) - Number(line.credit || 0), ...(line.memo ? { memo: line.memo } : {}), ...(line.position ? { position: line.position, subledger: isControl(line.account) } : {}) })),
      options: { ...(basis ? { basis } : {}), ...(adjust ? { adjustment: true } : {}) },
    });
    const id = (result.data as { id?: string } | null)?.id || draftId;
    let note = '';
    if (!result.error && files.length && id) {
      const failed = await attachJournalDocuments({ clientId: book.clientId, bookId: book.bookId, draftId: id }, files);
      if (failed.length) note = ` These documents were not attached: ${failed.join('; ')}.`;
      else setFiles([]);
    }
    setBusy(false);
    if (id) setDraftId(id);
    setMessage(result.error || `The draft is saved. It is on Journals > Inbox until you book or discard it.${note}`);
    if (!result.error) await onChanged();
  }

  async function keepTemplate() {
    if (!book) return;
    if (!templateName.trim()) return setMessage('Name the template first.');
    setBusy(true);
    const result = await saveJournalTemplate({
      clientId: book.clientId, bookId: null, name: templateName.trim(), description: description.trim(),
      lines: lines.filter((line) => line.account).map((line) => ({ account: line.account, amount: line.debit || line.credit ? Number(line.debit || 0) - Number(line.credit || 0) : null, ...(line.memo ? { memo: line.memo } : {}) })),
      options: basis ? { basis } : {},
    });
    setBusy(false);
    setMessage(result.error || `The template ${templateName.trim()} is saved for every book of the client.`);
    if (!result.error) {
      setTemplateName('');
      await onChanged();
    }
  }

  async function retire(id: string) {
    setBusy(true);
    const result = await retireJournalTemplate(id);
    setBusy(false);
    setMessage(result.error || 'The template is retired.');
    if (!result.error) await onChanged();
  }

  return (
    <form className="acct-tab acct-mj-form" onSubmit={(event) => void book_(event)}>
      <Section title={adjust ? 'Adjustment' : 'Journal'}>
        <div className="acct-form">
          <label className="sup-field">
            <span>Book</span>
            <select className="text-input" value={bookId} onChange={(event) => { setBookId(event.target.value); setBasis(''); }}>
              {manageable.map((row) => <option key={row.bookId} value={row.bookId}>{row.name}</option>)}
            </select>
          </label>
          <label className="sup-field">
            <span>Date</span>
            <Field name={'Journal date'} value={date} formula={'The day the journal is booked on, As Of by default. A locked day is booked in the first open day as a prior-day adjustment.'}><input className="text-input" type="date" value={date} onChange={(event) => setDate(event.target.value)} /></Field>
          </label>
          <label className="sup-field">
            <span>Basis</span>
            <select className="text-input" value={basis} onChange={(event) => setBasis(event.target.value)}>
              <option value="">All bases</option>
              {(book?.bases || []).map((code) => <option key={code} value={code}>{code} only</option>)}
            </select>
          </label>
          <label className="sup-field">
            <span>Reverses on</span>
            <Field name={'Reverses on'} value={reversesOn} formula={'When set, the same lines turned round are booked on this day, after the journal\'s day.'}><input className="text-input" type="date" value={reversesOn} min={date} onChange={(event) => setReversesOn(event.target.value)} /></Field>
          </label>
        </div>
        <div className="acct-form">
          <label className="sup-field acct-grow">
            <span>Description</span>
            <input className="text-input" type="text" value={description} onChange={(event) => setDescription(event.target.value)} placeholder={adjust ? 'Why the balance moves' : 'What the journal is for'} />
          </label>
        </div>
        <p className="acct-muted">
          Currency <Text name="Journal currency" value={book?.currency || 'USD'} formula="The book's currency (Fund Base Currency on the fund's record). The journal's amounts are in it." />.{' '}
          {book?.lockedThrough ? <>Locked through <Text name="Book locked through" value={book.lockedThrough} formula="The book is locked through this day on every basis it keeps. A journal dated on or before it is booked in the first open day as a prior-day adjustment." />. </> : null}
          {lockedDay ? `${date} is locked, so the run books this in the first open day as a prior-day adjustment that names ${date}. ` : ''}
          {waits ? 'Maker-checker is on: a second person approves this journal before it reaches the books.' : 'The next run posts the journal as written.'}
          {adjust && ' Cost, amortization and unrealized are worked out from lots and marks and cannot be adjusted here: correct the trade or the mark.'}
        </p>
      </Section>
      <Section title="Lines">
        <div className="acct-tablewrap">
          <table className="acct-table acct-mj-lines">
            <thead><tr><th>Account</th>{adjust && <th>Position</th>}<th className="num">Debit</th><th className="num">Credit</th><th>Memo</th><th aria-label="Remove" /></tr></thead>
            <tbody>
              {lines.map((line, index) => (
                <tr key={index}>
                  <td>
                    <select className="text-input" aria-label={`Line ${index + 1} account`} value={line.account} onChange={(event) => setLine(index, { account: event.target.value, position: isControl(event.target.value) ? line.position : '' })}>
                      <option value="">Choose an account</option>
                      {choices.map((account) => <option key={account.code} value={account.code}>{account.code} {account.name}{account.isControl ? ' (by position)' : ''}</option>)}
                    </select>
                  </td>
                  {adjust && (
                    <td>
                      {isControl(line.account) ? (
                        <select className="text-input" aria-label={`Line ${index + 1} position`} value={line.position || ''} onChange={(event) => setLine(index, { position: event.target.value })}>
                          <option value="">Choose a position</option>
                          {(book?.positions || []).map((position) => <option key={position.positionId} value={position.positionId}>{position.name}</option>)}
                        </select>
                      ) : <span className="acct-muted">Not by position</span>}
                    </td>
                  )}
                  <td className="num"><Field name={`Line ${index + 1} debit`} value={line.debit} formula={'The debit on this line, in the book\'s currency.'}><input className="text-input acct-mj-amount" inputMode="decimal" aria-label={`Line ${index + 1} debit`} value={line.debit} onChange={(event) => setLine(index, { debit: event.target.value, credit: event.target.value ? '' : line.credit })} /></Field></td>
                  <td className="num"><Field name={`Line ${index + 1} credit`} value={line.credit} formula={'The credit on this line, in the book\'s currency.'}><input className="text-input acct-mj-amount" inputMode="decimal" aria-label={`Line ${index + 1} credit`} value={line.credit} onChange={(event) => setLine(index, { credit: event.target.value, debit: event.target.value ? '' : line.debit })} /></Field></td>
                  <td><input className="text-input" aria-label={`Line ${index + 1} memo`} value={line.memo || ''} onChange={(event) => setLine(index, { memo: event.target.value })} /></td>
                  <td>{lines.length > 2 && <button type="button" className="acct-linkbtn" onClick={() => setLines((rows) => rows.filter((_, at) => at !== index))}>Remove</button>}</td>
                </tr>
              ))}
            </tbody>
            <tfoot>
              <tr>
                <td colSpan={adjust ? 2 : 1}><button type="button" className="acct-linkbtn" onClick={() => setLines((rows) => [...rows, { account: '', debit: '', credit: '', memo: '', position: '' }])}>Add a line</button></td>
                <td className="num"><Fig strong name="New journal debits" value={draft.debits} formula="The debit amounts entered on the lines above, added up." /></td>
                <td className="num"><Fig strong name="New journal credits" value={draft.credits} formula="The credit amounts entered on the lines above, added up." /></td>
                <td colSpan={2}>Difference <Fig name="New journal difference" value={draft.difference} formula="Debits less credits. A journal books only at zero." rows={[mRow('Debits', draft.debits), mRow('− Credits', draft.credits), mRow('= Difference', draft.difference)]} /></td>
              </tr>
            </tfoot>
          </table>
        </div>
        {problem && (lines.some((line) => line.account || line.debit || line.credit) || description) && <p className="resp-note" role="status">{problem}</p>}
      </Section>
      <Section title="Documents and templates">
        <div className="acct-form">
          <label className="sup-field acct-grow">
            <span>Supporting documents</span>
            <input className="text-input" type="file" multiple onChange={(event) => setFiles(Array.from(event.target.files || []))} />
          </label>
          {templates.length > 0 && (
            <label className="sup-field">
              <span>Start from a template</span>
              <select className="text-input" value="" onChange={(event) => applyTemplate(event.target.value)}>
                <option value="">Choose a template</option>
                {templates.map((template) => <option key={template.id} value={template.id}>{template.name}</option>)}
              </select>
            </label>
          )}
          <label className="sup-field">
            <span>Save the lines as a template</span>
            <input className="text-input" type="text" value={templateName} onChange={(event) => setTemplateName(event.target.value)} placeholder="Template name" />
          </label>
          <button type="button" className="btn" disabled={busy || !templateName.trim()} onClick={() => void keepTemplate()}>Save template</button>
        </div>
        {files.length > 0 && <p className="acct-muted">{files.map((file) => file.name).join(', ')} will be attached to the journal.</p>}
        {templates.length > 0 && (
          <p className="acct-muted">
            Templates: {templates.map((template) => (
              <span key={template.id} className="acct-structure-piece">
                <Text name={`Template ${template.name}`} value={template.name} formula="A saved set of lines. Choosing it fills the lines; amounts left blank are typed each time." rows={template.lines.map((line) => tRow(line.account, line.amount == null ? 'amount typed each time' : String(line.amount)))} />{' '}
                <button type="button" className="acct-linkbtn" disabled={busy} onClick={() => void retire(template.id)}>Retire</button>
              </span>
            ))}
          </p>
        )}
      </Section>
      <Message text={message} />
      <div className="acct-actions">
        <button type="button" className="btn" disabled={busy || !book} onClick={() => void keepDraft()}>{draftId ? 'Save draft' : 'Save as draft'}</button>
        <button type="submit" className="btn btn-primary" disabled={busy || Boolean(problem)}>{adjust ? 'Book adjustment' : 'Book journal'}</button>
      </div>
    </form>
  );
}

// ---------------------------------------------------------------------------------------------
// Upload: a CSV of journals, all or none.

function UploadTab({ desk, onChanged }: { desk: JournalDesk; onChanged: () => Promise<void> }) {
  const manageable = desk.books.filter((book) => book.canManage);
  const [bookId, setBookId] = useState(manageable[0]?.bookId || '');
  const [file, setFile] = useState<{ name: string; parsed: ReturnType<typeof parseJournalCsv> } | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const files = useMemo(() => {
    const out = new Map<string, { file: string; bookId: string; book: string; journals: number; debits: number; by: string | null }>();
    for (const row of desk.journals) {
      const name = row.file?.split(', ')[0];
      if (!name || row.standing === 'VOIDED' || row.standing === 'REJECTED') continue;
      const key = `${row.bookId}:${name}`;
      const found = out.get(key) || { file: name, bookId: row.bookId, book: row.book, journals: 0, debits: 0, by: row.enteredBy };
      found.journals += 1;
      found.debits = Math.round((found.debits + row.debits) * 100) / 100;
      out.set(key, found);
    }
    return [...out.values()];
  }, [desk.journals]);
  if (!manageable.length) return <p className="resp-note">You cannot book journals on any book: that needs the right to manage accounting.</p>;
  const book = desk.books.find((row) => row.bookId === bookId);
  async function read(chosen: File | undefined) {
    setMessage('');
    if (!chosen) return setFile(null);
    setFile({ name: chosen.name, parsed: parseJournalCsv(await chosen.text(), desk.accounts) });
  }
  async function bookFile() {
    if (!file || !book || file.parsed.problems.length) return;
    setBusy(true);
    const result = await postJournals(book.bookId, file.parsed.journals, { name: file.name });
    setBusy(false);
    const booked = (result.data as { journals?: unknown[] } | null)?.journals?.length;
    setMessage(result.error || `Booked ${booked ?? file.parsed.journals.length} journals from ${file.name}. Any over the approval amount wait in Journals > Inbox.`);
    if (!result.error) {
      setFile(null);
      await onChanged();
    }
  }
  return (
    <div className="acct-tab">
      <Section title="File">
        <div className="acct-form">
          <label className="sup-field">
            <span>Book</span>
            <select className="text-input" value={bookId} onChange={(event) => setBookId(event.target.value)}>
              {manageable.map((row) => <option key={row.bookId} value={row.bookId}>{row.name}</option>)}
            </select>
          </label>
          <label className="sup-field acct-grow">
            <span>File (CSV)</span>
            <input className="text-input" type="file" accept=".csv,text/csv" onChange={(event) => void read(event.target.files?.[0])} />
          </label>
        </div>
        <p className="acct-muted">{JOURNAL_TAB_INFO.upload.howToRead}</p>
      </Section>
      {!file && (
        <Section title="Files booked">
          {files.length === 0 ? <p className="resp-note">No journals have been booked from a file yet.</p> : (
            <div className="acct-tablewrap">
              <table className="acct-table">
                <thead><tr><th>File</th><th>Book</th><th className="num">Journals</th><th className="num">Debits</th><th>Booked by</th></tr></thead>
                <tbody>
                  {files.map((row) => (
                    <tr key={`${row.bookId}:${row.file}`}>
                      <td><Text name={`File ${row.file}`} value={row.file} formula="The name of the file the journals were booked from." /></td>
                      <td><Text name={`File book, ${row.file}`} value={row.book} formula="The book the file was booked on." /></td>
                      <td className="num"><Text name={`File journals, ${row.file}`} value={row.journals} formula="The journals booked from the file and not voided or rejected." /></td>
                      <td className="num"><Fig name={`File debits, ${row.file}`} value={row.debits} formula="The debits of the file's journals, added up." /></td>
                      <td><Text name={`File booked by, ${row.file}`} value={row.by || '—'} formula="Who booked the file." /></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Section>
      )}
      {file && (
        <Section title={`What ${file.name} books`}>
          {file.parsed.problems.length > 0 ? (
            <div className="acct-issues" role="status">
              <strong className="acct-issues-title">Fix the file and choose it again: nothing books while any of these stand.</strong>
              <ul>{file.parsed.problems.slice(0, 30).map((problem) => <li key={problem}>{problem}</li>)}</ul>
              {file.parsed.problems.length > 30 && <p className="acct-muted">And {file.parsed.problems.length - 30} more.</p>}
            </div>
          ) : (
            <>
              <p className="acct-muted">
                <Text name="Journals in the file" value={file.parsed.journals.length} formula="The refs in the file: rows with the same ref are one journal." /> journals,{' '}
                <Text name="Lines in the file" value={file.parsed.lines} formula="The rows of the file." /> lines, debits{' '}
                <Fig name="Debits in the file" value={file.parsed.debits} formula="Every debit in the file, added up." /> in {book?.currency || 'USD'}.
              </p>
              <div className="acct-tablewrap">
                <table className="acct-table">
                  <thead><tr><th>Ref</th><th>Date</th><th>Description</th><th>Accounts</th><th className="num">Debits</th><th>Basis</th><th>Reverses on</th></tr></thead>
                  <tbody>
                    {file.parsed.journals.map((journal) => {
                      const debits = journal.lines.reduce((sum, line) => sum + Math.max(line.amount, 0), 0);
                      return (
                        <tr key={journal.ref}>
                          <td><Text name={`File journal ${journal.ref}`} value={journal.ref} formula="The ref column: rows with this ref make one journal." /></td>
                          <td><Text name={`File journal date, ${journal.ref}`} value={journal.date} formula="The date column." /></td>
                          <td><Text name={`File journal description, ${journal.ref}`} value={journal.description} formula="The description column, from the journal's first row that has one." /></td>
                          <td><Text name={`File journal accounts, ${journal.ref}`} value={journal.lines.map((line) => line.account).join(', ')} formula="The account on each row of the journal." rows={journal.lines.map((line) => tRow(line.account, line.amount))} /></td>
                          <td className="num"><Fig name={`File journal debits, ${journal.ref}`} value={debits} formula="The journal's debits, added up; its credits are the same." rows={journal.lines.filter((line) => line.amount > 0).map((line) => mRow(line.account, line.amount))} /></td>
                          <td><Text name={`File journal basis, ${journal.ref}`} value={journal.options.basis || 'All bases'} formula="The basis column; blank posts on every basis the book keeps." /></td>
                          <td><Text name={`File journal reversal, ${journal.ref}`} value={journal.options.reversesOn || '—'} formula="The reverses_on column: the day the journal's reversal is booked." /></td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
              <div className="acct-actions"><button type="button" className="btn btn-primary" disabled={busy} onClick={() => void bookFile()}>Book the file</button></div>
            </>
          )}
        </Section>
      )}
      <Message text={message} />
    </div>
  );
}

// ---------------------------------------------------------------------------------------------
// Recurring

function ScheduleTable({ rows, desk, onChanged }: { rows: ScheduleRow[]; desk: JournalDesk; onChanged: () => Promise<void> }) {
  const [note, setNote] = useState('');
  const [endOn, setEndOn] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  if (!rows.length) return <p className="resp-note">No recurring journal is set up.</p>;
  const name = (code: string) => desk.accounts.find((account) => account.code === code)?.name || code;
  async function act(row: ScheduleRow, action: 'APPROVE' | 'REJECT' | 'END' | 'BOOK_DUE') {
    if ((action === 'REJECT' || action === 'END') && !note.trim()) return setMessage(`Enter a reason first: say why the schedule is ${action === 'END' ? 'ended' : 'rejected'}.`);
    setBusy(true);
    const result = action === 'END' ? await endJournalSchedule(row.id, endOn || desk.date, note.trim())
      : action === 'BOOK_DUE' ? await bookDueSchedules(row.bookId, desk.date)
        : await decideJournalSchedule(row.id, action === 'APPROVE', note.trim() || null);
    setBusy(false);
    setMessage(result.error || {
      APPROVE: 'The schedule is in force. Each period books at its end.', REJECT: 'The schedule is rejected.', END: `No period after ${endOn || desk.date} is booked.`,
      BOOK_DUE: `Booked ${(result.data as { booked?: number } | null)?.booked ?? 0} periods. The next run posts them.`,
    }[action]);
    if (!result.error) {
      setNote('');
      await onChanged();
    }
  }
  return (
    <>
      {rows.some((row) => row.actions.length > 0) && (
        <div className="acct-form">
          <label className="sup-field acct-grow">
            <span>Reason (needed to reject or end)</span>
            <input className="text-input" type="text" value={note} onChange={(event) => setNote(event.target.value)} />
          </label>
          {rows.some((row) => row.actions.includes('END')) && (
            <label className="sup-field">
              <span>End after</span>
              <Field name={'End after'} value={endOn || desk.date} formula={'The last day a period may end on: End stops every later period.'}><input className="text-input" type="date" value={endOn || desk.date} onChange={(event) => setEndOn(event.target.value)} /></Field>
            </label>
          )}
        </div>
      )}
      <Message text={message} />
      <div className="acct-tablewrap">
        <table className="acct-table">
          <thead><tr><th>Schedule</th><th>Book</th><th>Debit / credit</th><th className="num">Each period</th><th className="num">Booked</th><th className="num">Due</th><th>Next</th><th>Status</th><th>Steps</th></tr></thead>
          <tbody>
            {rows.map((row) => (
              <tr key={row.id}>
                <td>
                  <Text name={`Schedule ${row.name}`} value={row.name} formula="The schedule's name, as entered." rows={[tRow('Kind', row.kind), tRow('Frequency', row.frequency), tRow('Starts', row.startsOn), tRow('Ends', row.endsOn || 'No end'), tRow('Basis', row.basis || 'Every basis')]} />
                  <div className="acct-muted"><Text name={`Schedule kind, ${row.name}`} value={`${row.kind} · ${row.frequency} from ${row.startsOn}${row.endsOn ? ` to ${row.endsOn}` : ''}`} formula="Fixed: the same amount each period. Spread: the amount divided over the periods from start to end, the last taking the rounding." /></div>
                </td>
                <td><Text name={`Schedule book, ${row.name}`} value={row.book} formula="The book the schedule books on." /></td>
                <td><Text name={`Schedule accounts, ${row.name}`} value={`Dr ${row.debit} ${name(row.debit)} / Cr ${row.credit} ${name(row.credit)}`} formula="Each period debits the first account and credits the second." /></td>
                <td className="num">{row.perPeriod == null ? <Text name={`Schedule per period, ${row.name}`} value="—" formula="No period falls in the schedule's dates." /> : <Fig name={`Schedule per period, ${row.name}`} value={row.perPeriod} formula={row.kind === 'Spread a prepaid amount' ? 'The amount spread evenly over the periods; the last period takes the rounding.' : 'The fixed amount booked each period.'} rows={[mRow('Amount', row.amount), ...(row.cap != null ? [mRow('Cap', row.cap)] : [])]} />}</td>
                <td className="num"><Fig name={`Schedule booked, ${row.name}`} value={row.bookedTotal} formula="The periods booked so far, added up." rows={[tRow('Periods', row.bookedCount)]} /></td>
                <td className="num"><Fig name={`Schedule due, ${row.name}`} value={row.dueTotal} formula="Periods that have ended and are not booked yet, added up. The next run books them." rows={[tRow('Periods', row.dueCount)]} /></td>
                <td>{row.nextPeriod ? <Text name={`Schedule next, ${row.name}`} value={`${row.nextPeriod.periodEnd} · ${row.nextPeriod.amount.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`} formula="The next period end after As Of, and what it books." /> : <Text name={`Schedule next, ${row.name}`} value="—" formula="No period after As Of." />}</td>
                <td><span className={`acct-badge${row.standing === 'PROPOSED' ? ' is-warn' : ''}`}><Text name={`Schedule status, ${row.name}`} value={row.status} formula="Waiting for approval: nothing books until a second person approves it. In force: each period books at its end. Ended or Rejected: no more periods book." rows={[tRow('Entered by', row.enteredBy || '—'), tRow('Decided by', row.decidedBy || '—'), tRow('Note', row.note || '—')]} /></span>{row.note && <div className="acct-muted">{row.note}</div>}</td>
                <td><span className="acct-monthend-steps">{row.actions.map((action) => <button key={action} type="button" className={`btn btn-sm${action === 'APPROVE' ? ' btn-primary' : ''}`} disabled={busy} onClick={() => void act(row, action)}>{{ APPROVE: 'Approve', REJECT: 'Reject', END: 'End', BOOK_DUE: 'Book what is due' }[action]}</button>)}</span></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
}

function RecurringTab({ desk, onChanged }: { desk: JournalDesk; onChanged: () => Promise<void> }) {
  const manageable = desk.books.filter((book) => book.canManage);
  const [form, setForm] = useState({ bookId: manageable[0]?.bookId || '', name: '', kind: 'FIXED' as 'FIXED' | 'AMORTIZE', debit: '', credit: '', amount: '', frequency: 'MONTHLY' as 'MONTHLY' | 'QUARTERLY', startsOn: desk.date, endsOn: '', basis: '', cap: '' });
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const book = desk.books.find((row) => row.bookId === form.bookId);
  const choices = desk.accounts.filter((account) => !account.isHeader && !account.isControl);
  const amount = Number(form.amount.replace(/[,\s]/g, ''));
  const problem = !form.bookId ? 'Choose a book.' : !form.name.trim() ? 'Name the schedule.' : !form.debit || !form.credit ? 'Choose the account to debit and the account to credit.'
    : form.debit === form.credit ? 'Debit and credit are different accounts.' : !(amount > 0) ? 'The amount is a number over zero.'
      : form.kind === 'AMORTIZE' && !form.endsOn ? 'A spread amount needs an end day.' : form.endsOn && form.endsOn < form.startsOn ? 'The end comes after the start.' : null;
  const set = (change: Partial<typeof form>) => setForm({ ...form, ...change });
  async function save(event: React.FormEvent) {
    event.preventDefault();
    if (problem) return setMessage(problem);
    setBusy(true);
    const cap = form.cap ? Number(form.cap.replace(/[,\s]/g, '')) : null;
    const result = await setJournalSchedule({
      bookId: form.bookId, name: form.name.trim(), kind: form.kind, debitAccount: form.debit, creditAccount: form.credit, amount, frequency: form.frequency, startsOn: form.startsOn, endsOn: form.endsOn || null,
      options: { ...(form.basis ? { basis: form.basis } : {}), ...(cap ? { cap } : {}) },
    });
    setBusy(false);
    const status = (result.data as { status?: string } | null)?.status;
    setMessage(result.error || (status === 'PROPOSED' ? 'The schedule waits for a second person to approve it.' : 'The schedule is in force. Each period books at its end; the next run books any that have ended.'));
    if (!result.error) {
      setForm({ ...form, name: '', amount: '', cap: '' });
      await onChanged();
    }
  }
  const c = { inForce: desk.schedules.filter((row) => row.standing === 'ACTIVE').length, waiting: desk.schedules.filter((row) => row.standing === 'PROPOSED').length };
  return (
    <div className="acct-tab">
      <Section title={`Schedules · ${c.inForce} in force${c.waiting ? ` · ${c.waiting} waiting for approval` : ''}`}>
        <ScheduleTable rows={desk.schedules} desk={desk} onChanged={onChanged} />
      </Section>
      {manageable.length > 0 && (
        <Section title="New schedule">
          <form onSubmit={(event) => void save(event)}>
            <div className="acct-form">
              <label className="sup-field"><span>Book</span>
                <select className="text-input" value={form.bookId} onChange={(event) => set({ bookId: event.target.value, basis: '' })}>{manageable.map((row) => <option key={row.bookId} value={row.bookId}>{row.name}</option>)}</select>
              </label>
              <label className="sup-field acct-grow"><span>Name</span><input className="text-input" value={form.name} onChange={(event) => set({ name: event.target.value })} placeholder="Audit fee accrual" /></label>
              <label className="sup-field"><span>Kind</span>
                <select className="text-input" value={form.kind} onChange={(event) => set({ kind: event.target.value as 'FIXED' | 'AMORTIZE' })}>
                  <option value="FIXED">Fixed amount each period</option>
                  <option value="AMORTIZE">Spread a prepaid amount</option>
                </select>
              </label>
              <label className="sup-field"><span>Frequency</span>
                <select className="text-input" value={form.frequency} onChange={(event) => set({ frequency: event.target.value as 'MONTHLY' | 'QUARTERLY' })}>
                  <option value="MONTHLY">Monthly</option><option value="QUARTERLY">Quarterly</option>
                </select>
              </label>
            </div>
            <div className="acct-form">
              <label className="sup-field"><span>Debit</span>
                <select className="text-input" value={form.debit} onChange={(event) => set({ debit: event.target.value })}><option value="">Choose an account</option>{choices.map((account) => <option key={account.code} value={account.code}>{account.code} {account.name}</option>)}</select>
              </label>
              <label className="sup-field"><span>Credit</span>
                <select className="text-input" value={form.credit} onChange={(event) => set({ credit: event.target.value })}><option value="">Choose an account</option>{choices.map((account) => <option key={account.code} value={account.code}>{account.code} {account.name}</option>)}</select>
              </label>
              <label className="sup-field"><span>{form.kind === 'AMORTIZE' ? 'Amount to spread' : 'Amount each period'}</span><Field name={'Schedule amount'} value={form.amount} formula={'Fixed: booked each period. Spread: divided evenly over the periods from Starts to Ends.'}><input className="text-input" inputMode="decimal" value={form.amount} onChange={(event) => set({ amount: event.target.value })} /></Field></label>
              <label className="sup-field"><span>Stop once booked (cap)</span><Field name={'Schedule cap'} value={form.cap} formula={'Once this much is booked, the schedule books nothing more. Blank: no cap.'}><input className="text-input" inputMode="decimal" value={form.cap} onChange={(event) => set({ cap: event.target.value })} placeholder="No cap" /></Field></label>
            </div>
            <div className="acct-form">
              <label className="sup-field"><span>Starts</span><Field name={'Schedule starts'} value={form.startsOn} formula={'The first period is the one this day falls in; it books on that period\'s end.'}><input className="text-input" type="date" value={form.startsOn} onChange={(event) => set({ startsOn: event.target.value })} /></Field></label>
              <label className="sup-field"><span>Ends</span><Field name={'Schedule ends'} value={form.endsOn} formula={'No period after this day books. A spread amount needs it.'}><input className="text-input" type="date" value={form.endsOn} onChange={(event) => set({ endsOn: event.target.value })} /></Field></label>
              <label className="sup-field"><span>Basis</span>
                <select className="text-input" value={form.basis} onChange={(event) => set({ basis: event.target.value })}><option value="">All bases</option>{(book?.bases || []).map((code) => <option key={code} value={code}>{code} only</option>)}</select>
              </label>
            </div>
            <p className="acct-muted">{JOURNAL_TAB_INFO.recurring.howToRead}</p>
            {problem && (form.name || form.amount) && <p className="resp-note" role="status">{problem}</p>}
            <div className="acct-actions"><button type="submit" className="btn btn-primary" disabled={busy || Boolean(problem)}>Set up schedule</button></div>
          </form>
        </Section>
      )}
      <Message text={message} />
    </div>
  );
}

// ---------------------------------------------------------------------------------------------
// History

function HistoryTab({ desk, onChanged, onOpen }: { desk: JournalDesk; onChanged: () => Promise<void>; onOpen: (seed: JournalSeed) => void }) {
  const [bookId, setBookId] = useState('');
  const [standing, setStanding] = useState('');
  const [kind, setKind] = useState('');
  const [search, setSearch] = useState('');
  const kinds = [...new Set(desk.journals.map((row) => row.kind))].sort();
  const needle = search.trim().toLowerCase();
  const rows = desk.journals.filter((row) => (!bookId || row.bookId === bookId) && (!standing || row.standing === standing) && (!kind || row.kind === kind)
    && (!needle || row.description.toLowerCase().includes(needle) || row.lines.some((line) => line.account.includes(needle) || (line.name || '').toLowerCase().includes(needle))));
  const postings = desk.pending.filter((row) => row.standing !== 'PROPOSED' && (!bookId || row.bookId === bookId));
  const booked = rows.filter((row) => row.standing === 'BOOKED').reduce((sum, row) => sum + row.debits, 0);
  return (
    <div className="acct-tab">
      <div className="acct-form">
        <label className="sup-field"><span>Book</span>
          <select className="text-input" value={bookId} onChange={(event) => setBookId(event.target.value)}><option value="">Every book</option>{desk.books.map((row) => <option key={row.bookId} value={row.bookId}>{row.name}</option>)}</select>
        </label>
        <label className="sup-field"><span>Status</span>
          <select className="text-input" value={standing} onChange={(event) => setStanding(event.target.value)}>
            <option value="">Every status</option><option value="WAITING">Waiting for approval</option><option value="BOOKED">Booked</option><option value="SCHEDULED">Booked for a later day</option><option value="VOIDED">Voided</option><option value="REJECTED">Rejected</option>
          </select>
        </label>
        <label className="sup-field"><span>Kind</span>
          <select className="text-input" value={kind} onChange={(event) => setKind(event.target.value)}><option value="">Every kind</option>{kinds.map((value) => <option key={value} value={value}>{value}</option>)}</select>
        </label>
        <label className="sup-field acct-grow"><span>Account or words</span><input className="text-input" value={search} onChange={(event) => setSearch(event.target.value)} placeholder="6100, audit…" /></label>
      </div>
      <Section title={`Journals · ${rows.length} listed`} aside={<>Booked debits <Fig name="Booked debits listed" value={booked} formula="The debits of the booked journals listed, added up." /></>}>
        <JournalTable rows={rows} desk={desk} onChanged={onChanged} onOpen={onOpen} empty="No journal matches. Journals dated after As Of are not listed until their day." />
        {desk.count > desk.journals.length && <p className="resp-note">{desk.count - desk.journals.length} older journals are not listed.</p>}
      </Section>
      <Section title="Fund postings decided">
        <PostingTable rows={postings} onChanged={onChanged} empty="No fund posting has gone through approval." />
      </Section>
    </div>
  );
}

/** The note a fund screen shows when maker-checker kept its posting for a second person. */
export function waitsNote(data: unknown): string | null {
  return waitsForApproval(data);
}

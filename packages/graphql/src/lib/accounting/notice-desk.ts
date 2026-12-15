/**
 * Accounting > Agent notices: the queue of notices from loan agents, and one notice opened on its own
 * tabs (docs/AGENT_NOTICES.md). Pure: built from accounting_agent_notices and the workflow batches made
 * from them (notice-store.ts reads both). This is the one builder of the tabs the page draws and the
 * assistant reads, open or not.
 */
import { corrected, NOTICE_FIELD_LABELS, NOTICE_KIND_LABELS, numberField, textField, FIELD_TYPES, type NoticeField, type NoticeKind, type NoticeReading } from './notice-reader';
import { MATCH_METHOD_LABELS, type FacilityCandidate, type MatchMethod, type NoticeMatch } from './notice-match';
import { noticeAmount, noticeDay, worstLevel, type Allocation, type NoticeCheck, type NoticeFacility, type NoticeProposal } from './notice-plan';
import { WORKFLOW_LABELS, type WorkflowKind, type WorkflowPlan } from './workflows';

export type NoticeStatus = 'RECEIVED' | 'DRAFTED' | 'FILED' | 'REJECTED' | 'REPEAT' | 'SUPERSEDED';
export interface NoticeCorrections { kind?: NoticeKind | null; fields?: Partial<Record<NoticeField, string | number | null>> | null }

/** A notice as accounting_agent_notices returns it. body only on one notice. */
export interface NoticeRow {
  id: string; clientId: string; source: 'UPLOAD' | 'PASTE' | 'EMAIL'; fileName: string; mediaType: string | null; sizeBytes: number | null;
  copies: number; lastCopyAt: string | null; documentId: string | null; storagePath: string | null;
  subject: string | null; sender: string | null; kind: NoticeKind; reading: NoticeReading; corrections: NoticeCorrections;
  securityId: string | null; match: Partial<NoticeMatch> & { method?: MatchMethod }; effectiveDate: string | null; agentReference: string | null;
  noticeKey: string | null; status: NoticeStatus; repeatOf: string | null; supersedes: string | null; supersededBy: string | null;
  batchIds: string[]; note: string | null; receivedBy: string | null; receivedByName: string | null; receivedAt: string;
  reviewedByName: string | null; reviewedAt: string | null; decidedByName: string | null; decidedAt: string | null; canManage: boolean;
  body?: string;
  duplicate?: boolean;
}

/** A workflow booking made from a notice, as far as the queue needs it. */
export interface NoticeBatch { id: string; kind: string; title: string; status: string; effectiveDate: string; approvedByName?: string | null; createdByName?: string | null }

export interface NoticeDeskView {
  date: string;
  knowledge: string | null;
  notices: NoticeRow[];
  /** The workflow bookings made from the notices, by id. */
  batches: Record<string, NoticeBatch>;
  /** Facility names, by security id. */
  facilities: Record<string, string>;
  /** The caller may receive notices in at least one client. */
  canReceive: boolean;
  /** The AGENT_NOTICE document type is set up, so a notice is kept as a document too. */
  documentType: boolean;
}

/** One notice opened, with everything its tabs show. */
export interface NoticeView {
  date: string;
  notice: NoticeRow;
  kind: NoticeKind;
  /** The reading with a person's corrections laid over it. */
  reading: NoticeReading;
  facility: NoticeFacility | null;
  /** Every facility we hold, scored for this notice, for the picker. */
  candidates: Array<FacilityCandidate & { score: number | null }>;
  proposal: NoticeProposal;
  /** The workflow's own preview of the proposal (planWorkflow): writes nothing. */
  plan: WorkflowPlan | null;
  planError: string | null;
  checks: NoticeCheck[];
  allocation: Allocation | null;
  batches: NoticeBatch[];
  /** The notice this one repeats or revises, and the one that replaced it. */
  related: Array<{ id: string; relation: 'repeats' | 'revises' | 'replaced by'; fileName: string; receivedAt: string }>;
}

// ---------------------------------------------------------------------------------------------------
// Where a notice stands

export type NoticeStage = 'REVIEW' | 'READY' | 'DRAFT' | 'AWAITING' | 'BOOKED' | 'ROLLED_BACK' | 'FILED' | 'REJECTED' | 'REPEAT' | 'REPLACED';
export const NOTICE_STAGE_LABELS: Record<NoticeStage, string> = {
  REVIEW: 'Needs review', READY: 'Ready for a draft', DRAFT: 'Draft', AWAITING: 'Awaiting approval', BOOKED: 'Booked', ROLLED_BACK: 'Rolled back',
  FILED: 'Filed', REJECTED: 'Rejected', REPEAT: 'Repeat', REPLACED: 'Replaced',
};
/** Stages still in the queue; the rest are on Closed. */
export const OPEN_STAGES: NoticeStage[] = ['REVIEW', 'READY', 'DRAFT', 'AWAITING'];

/** What each kind needs before a draft can be made, as the reader names the fields. */
export const KIND_NEEDS: Record<NoticeKind, NoticeField[]> = {
  RATE_SET: ['periodStart', 'baseRate'],
  PAYDOWN: ['effectiveDate', 'amount'],
  PREPAYMENT: ['effectiveDate', 'amount'],
  RESTRUCTURING: ['effectiveDate'],
  INTEREST: ['interestAmount'],
  PIK: [],
  FEE: [],
  OTHER: [],
};

/** The notice's kind and reading with a person's corrections. */
export function effectiveNotice(row: Pick<NoticeRow, 'kind' | 'reading' | 'corrections'>): { kind: NoticeKind; reading: NoticeReading } {
  return { kind: row.corrections?.kind || row.kind, reading: corrected(row.reading, row.corrections?.fields || null) };
}

const matchSure = (row: Pick<NoticeRow, 'securityId' | 'match'>) => Boolean(row.securityId) && (row.match?.sure === true || row.match?.method === 'PERSON');

/** What still stands between a received notice and a draft, as the list can tell without the facility read. */
export function reviewReasons(row: NoticeRow): string[] {
  const { kind, reading } = effectiveNotice(row);
  const out: string[] = [];
  if (!row.securityId) out.push('pick the facility');
  else if (!matchSure(row)) out.push('confirm the facility');
  if (kind === 'OTHER') out.push('say what kind of notice it is');
  else if (reading.kindConfidence < 0.7 && !row.corrections?.kind) out.push('confirm the kind');
  for (const name of KIND_NEEDS[kind]) if (reading.fields[name] == null) out.push(`give the ${NOTICE_FIELD_LABELS[name].toLowerCase()}`);
  if (kind === 'RESTRUCTURING' && !reading.tranches.length) out.push('give the tranches');
  if (reading.paymentInstructions) out.push('note the payment instructions (never taken)');
  return out;
}

export function stageOf(row: NoticeRow, batches: Record<string, NoticeBatch>): NoticeStage {
  if (row.status === 'REJECTED') return 'REJECTED';
  if (row.status === 'SUPERSEDED') return 'REPLACED';
  if (row.status === 'REPEAT') return 'REPEAT';
  if (row.status === 'FILED') return 'FILED';
  const latest = row.batchIds.map((id) => batches[id]).filter(Boolean).pop();
  if (row.status === 'DRAFTED' && latest) {
    if (latest.status === 'BOOKED' || latest.status === 'BOOKING') return 'BOOKED';
    if (latest.status === 'AWAITING_APPROVAL') return 'AWAITING';
    if (latest.status === 'DRAFT') return 'DRAFT';
    if (latest.status === 'ROLLED_BACK') return 'ROLLED_BACK';
    // A draft discarded, or a booking that failed: the notice is back to review.
  }
  return reviewReasons(row).filter((reason) => !reason.startsWith('note the payment')).length ? 'REVIEW' : 'READY';
}

/** A one-line summary of what the notice says. */
export function noticeSummary(row: Pick<NoticeRow, 'kind' | 'reading' | 'corrections'>): string {
  const { kind, reading } = effectiveNotice(row);
  const day = noticeDay(kind, reading);
  const amount = noticeAmount(kind, reading);
  const money = (value: number | null) => (value == null ? null : value.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }));
  switch (kind) {
    case 'RATE_SET': return `New period from ${textField(reading, 'periodStart') || '?'}${textField(reading, 'periodEnd') ? ` to ${textField(reading, 'periodEnd')}` : ''}, fixing ${numberField(reading, 'baseRate') ?? '?'}%${numberField(reading, 'spreadBps') != null ? ` + ${numberField(reading, 'spreadBps')} bps` : ''}`;
    case 'PAYDOWN': return `${money(amount) || '?'} repaid on ${day || '?'}`;
    case 'PREPAYMENT': return `${money(amount) || '?'} paid early on ${day || '?'}${textField(reading, 'installmentDate') ? ` for the ${textField(reading, 'installmentDate')} installment` : ''}`;
    case 'RESTRUCTURING': return `Into ${reading.tranches.length} tranche${reading.tranches.length === 1 ? '' : 's'} on ${day || '?'}`;
    case 'INTEREST': return `${money(amount) || '?'} interest paid ${day || '?'}`;
    case 'PIK': return `${money(amount) || '?'} PIK capitalized ${day || '?'}`;
    case 'FEE': return `${money(amount) || '?'} fee ${day || '?'}`;
    default: return 'Not read as a kind the queue handles';
  }
}

// ---------------------------------------------------------------------------------------------------
// The desk's tabs: Queue, Add notices, Closed

export const NOTICE_DESK_ITEMS = ['queue', 'add', 'closed'] as const;
export type NoticeDeskItem = (typeof NOTICE_DESK_ITEMS)[number];
export const NOTICE_DESK_LABELS: Record<NoticeDeskItem, string> = { queue: 'Queue', add: 'Add notices', closed: 'Closed' };
export const noticeDeskItemOf = (slug: string | null | undefined): NoticeDeskItem | null => (slug && (NOTICE_DESK_ITEMS as readonly string[]).includes(slug) ? (slug as NoticeDeskItem) : null);

const DESK_INFO: Record<NoticeDeskItem, { purpose: string; howToRead: string }> = {
  queue: {
    purpose: 'Agent notices still being worked: each one read, matched to the facility it is about, and on its way to a workflow draft. Which need a person, which are ready, and which are drafts or awaiting approval?',
    howToRead: 'Stages: Needs review (a person must pick or confirm the facility, the kind or a missing figure), Ready for a draft (read, matched surely and complete), Draft and Awaiting approval (a workflow draft was made from it and stands in Workflows). Amounts are global: the whole facility, every lender, as the agent states them. Nothing in the queue touches the books until its draft is booked. Notices received after the Knowledge date are left out.',
  },
  add: {
    purpose: 'Receive agent notices: upload PDFs, emails (.eml), HTML pages or text files, or paste a notice\'s words. Each is read, matched to a facility we hold and put in the queue.',
    howToRead: 'The same file twice is kept once and counted as a copy. A notice with the same facility, kind, day and amount as one already received is marked a repeat. A notice that says it revises an earlier one replaces it. Payment instructions in a notice are flagged and never taken.',
  },
  closed: {
    purpose: 'Agent notices that are done: booked through their workflow, filed with nothing to book, rejected, repeats of another notice, or replaced by a revision.',
    howToRead: 'Booked means the workflow made from the notice was booked; Rolled back means that booking was rolled back. Filed notices were checked and needed no booking (interest, PIK and fees the engine books from the contract). Known: a notice is known from when it was received.',
  },
};

function rowStory(row: NoticeRow, view: NoticeDeskView) {
  const { kind, reading } = effectiveNotice(row);
  const stage = stageOf(row, view.batches);
  const latest = row.batchIds.map((id) => view.batches[id]).filter(Boolean).pop();
  return {
    received: row.receivedAt.slice(0, 10),
    file: row.fileName,
    agent: textField(reading, 'agent'),
    borrower: textField(reading, 'borrower'),
    facility: row.securityId ? view.facilities[row.securityId] || 'a facility we hold' : null,
    matchedBy: row.securityId ? MATCH_METHOD_LABELS[(row.match?.method || 'NAME') as MatchMethod] : 'Not matched',
    kind: NOTICE_KIND_LABELS[kind],
    effective: noticeDay(kind, reading),
    globalAmount: noticeAmount(kind, reading),
    says: noticeSummary(row),
    stage: NOTICE_STAGE_LABELS[stage],
    toDo: stage === 'REVIEW' ? reviewReasons(row) : [],
    workflow: latest ? `${WORKFLOW_LABELS[latest.kind as WorkflowKind] || latest.kind}: ${latest.title} (${latest.status.toLowerCase().replace(/_/g, ' ')})` : null,
    copies: row.copies > 1 ? row.copies : undefined,
  };
}

/** The desk's tabs, every one built from the same view. */
export function noticeDeskTabs(view: NoticeDeskView | null) {
  const rows = view ? view.notices.map((row) => ({ row, stage: stageOf(row, view.batches) })) : [];
  const open = rows.filter((item) => OPEN_STAGES.includes(item.stage));
  const closed = rows.filter((item) => !OPEN_STAGES.includes(item.stage));
  const counts = (items: typeof rows) => Object.fromEntries(Object.entries(NOTICE_STAGE_LABELS).map(([key, label]) => [label, items.filter((item) => item.stage === key).length]).filter(([, count]) => Number(count) > 0));
  // Needs review first, then ready, then in a workflow; newest first within each.
  const order = (stage: NoticeStage) => OPEN_STAGES.indexOf(stage);
  return {
    queue: {
      label: NOTICE_DESK_LABELS.queue, ...DESK_INFO.queue,
      data: view ? {
        readOn: view.date, knownAt: view.knowledge || 'now', open: open.length, byStage: counts(open),
        notices: [...open].sort((a, b) => order(a.stage) - order(b.stage) || b.row.receivedAt.localeCompare(a.row.receivedAt)).slice(0, 120).map((item) => rowStory(item.row, view)),
      } : null,
    },
    add: {
      label: NOTICE_DESK_LABELS.add, ...DESK_INFO.add,
      data: view ? { canReceive: view.canReceive, keptAsDocuments: view.documentType, accepts: ['PDF with text', 'Email (.eml)', 'HTML', 'Text', 'Pasted words'], received: view.notices.length } : null,
    },
    closed: {
      label: NOTICE_DESK_LABELS.closed, ...DESK_INFO.closed,
      data: view ? { closed: closed.length, byStage: counts(closed), notices: closed.slice(0, 120).map((item) => rowStory(item.row, view)) } : null,
    },
  };
}
export type NoticeDeskTabs = ReturnType<typeof noticeDeskTabs>;
export const NOTICE_DESK_TAB_INFO = Object.fromEntries(Object.entries(noticeDeskTabs(null)).map(([key, tab]) => [key, { label: tab.label, purpose: tab.purpose, howToRead: tab.howToRead }]));

// ---------------------------------------------------------------------------------------------------
// One notice's tabs: Notice, Facility, Checks, Booking

export const NOTICE_TABS = ['notice', 'facility', 'checks', 'booking'] as const;
export type NoticeTab = (typeof NOTICE_TABS)[number];
export const NOTICE_TAB_LABELS: Record<NoticeTab, string> = { notice: 'Notice', facility: 'Facility', checks: 'Checks', booking: 'Booking' };
export const noticeTabOf = (slug: string | null | undefined): NoticeTab | null => (slug && (NOTICE_TABS as readonly string[]).includes(slug) ? (slug as NoticeTab) : null);

const NOTICE_INFO: Record<NoticeTab, { purpose: string; howToRead: string }> = {
  notice: {
    purpose: 'What the agent\'s notice says: its kind and each global figure read from it, beside the notice itself with each figure outlined where it was read.',
    howToRead: 'Each field shows how it was read (a label in the notice, a sentence, or worked out from other figures) and how sure the reader is. A corrected field is a person\'s; the notice\'s own reading is kept. Amounts are global: the whole facility, for every lender.',
  },
  facility: {
    purpose: 'Which facility the notice is about, how it was matched, and the other facilities we hold that it could be.',
    howToRead: 'Matched by CUSIP, ISIN or LoanX ID on file is sure. Matched by a person before means an earlier notice with the same words was matched by hand. A name match is sure only when it scores 80% or more and is 15 points ahead of the next; otherwise a person picks. Only facilities our books hold are candidates.',
  },
  checks: {
    purpose: 'Whether the notice holds up: its own arithmetic and the facility\'s global figures on file, the contract\'s terms, and then the global amount allocated to our holdings against any share the notice states for us.',
    howToRead: 'Stop blocks a draft; Warn needs a look; OK passes; Info is said for context. Our share is our books\' face over the global outstanding on the effective day, as known on the Knowledge date, allocated by face to the cent. A difference in our share is nearly always holdings (a trade settled on one side only).',
  },
  booking: {
    purpose: 'What the notice becomes on the books: the existing workflow it is drafted into (Contract roll, Global paydown or Restructuring) with that workflow\'s own preview, or filed with nothing to book.',
    howToRead: 'Make a draft saves the workflow as a draft in Workflows, where it is checked, approved (when maker-checker is on) and booked like any other; rollback works the same. Interest, PIK and fee notices are checked and filed: the engine books them from the contract and cash rec matches the payment.',
  },
};

const fieldRow = (name: NoticeField, reading: NoticeReading, row: NoticeRow) => {
  const field = reading.fields[name];
  if (!field) return null;
  const corrected = row.corrections?.fields && name in (row.corrections.fields || {});
  return { field: NOTICE_FIELD_LABELS[name], value: field.value, type: FIELD_TYPES[name], how: corrected ? 'corrected by a person' : field.how, sure: Math.round(field.confidence * 100), from: corrected ? null : field.raw };
};

/** One notice's tabs, from the one view. */
export function noticeTabs(view: NoticeView | null) {
  const notice = view?.notice;
  return {
    notice: {
      label: NOTICE_TAB_LABELS.notice, ...NOTICE_INFO.notice,
      data: view && notice ? {
        file: notice.fileName, received: notice.receivedAt, receivedBy: notice.receivedByName, subject: notice.subject, from: notice.sender,
        kind: NOTICE_KIND_LABELS[view.kind], kindSure: Math.round(view.reading.kindConfidence * 100), alsoMentions: view.reading.alsoMentions.map((kind) => NOTICE_KIND_LABELS[kind]),
        says: noticeSummary(notice),
        fields: (Object.keys(view.reading.fields) as NoticeField[]).map((name) => fieldRow(name, view.reading, notice)).filter(Boolean),
        tranches: view.reading.tranches.map((row) => ({ name: row.name, globalAmount: row.amount, marginBps: row.spreadBps, maturity: row.maturity })),
        paymentInstructions: view.reading.paymentInstructions ? 'Present: flagged, never taken' : null,
        revises: view.reading.revises.yes ? view.reading.revises.reference || 'an earlier notice' : null,
        related: view.related,
      } : null,
    },
    facility: {
      label: NOTICE_TAB_LABELS.facility, ...NOTICE_INFO.facility,
      data: view && notice ? {
        matched: view.facility ? view.facility.name : null,
        method: MATCH_METHOD_LABELS[(notice.match?.method || 'NONE') as MatchMethod],
        score: notice.match?.score != null ? Math.round(notice.match.score * 100) : null,
        why: notice.match?.why || null,
        unknownIdentifiers: notice.match?.unknownIdentifiers || [],
        globalOutstandingOnFile: view.facility?.outstandingOnFile ?? null,
        held: view.facility ? view.facility.holdings.map((row) => ({ fund: row.bookName, position: row.positionName, face: row.face })) : [],
        candidates: view.candidates.filter((row) => row.score != null).slice(0, 8).map((row) => ({ facility: row.name, borrower: row.issuerName, score: Math.round((row.score || 0) * 100) })),
      } : null,
    },
    checks: {
      label: NOTICE_TAB_LABELS.checks, ...NOTICE_INFO.checks,
      data: view ? {
        overall: worstLevel(view.checks),
        checks: view.checks.map((check) => ({ level: check.level, check: check.text })),
        ourShare: view.allocation ? {
          globalOutstanding: view.allocation.global, from: view.allocation.globalFrom, held: view.allocation.held, sharePct: view.allocation.sharePct, ourAmount: view.allocation.ours,
          byPosition: view.allocation.rows.map((row) => ({ fund: row.bookName, position: row.positionName, face: row.face, amount: row.amount })),
        } : null,
      } : null,
    },
    booking: {
      label: NOTICE_TAB_LABELS.booking, ...NOTICE_INFO.booking,
      data: view ? {
        workflow: view.proposal.workflow ? WORKFLOW_LABELS[view.proposal.workflow] : 'Nothing to book: file it',
        why: view.proposal.why,
        missing: view.proposal.missing,
        preview: view.plan ? {
          title: view.plan.title, date: view.plan.effectiveDate, blocking: view.plan.blocking, warnings: view.plan.warnings,
          legs: view.plan.legs.slice(0, 40).map((leg) => ({ fund: leg.bookName, position: leg.positionName, what: leg.what, face: leg.face, amount: leg.amount, sharePct: leg.sharePct, detail: leg.detail })),
        } : null,
        previewError: view.planError,
        drafts: view.batches.map((batch) => ({ workflow: WORKFLOW_LABELS[batch.kind as WorkflowKind] || batch.kind, title: batch.title, status: batch.status, date: batch.effectiveDate })),
        stage: NOTICE_STAGE_LABELS[stageOf(view.notice, Object.fromEntries(view.batches.map((batch) => [batch.id, batch])))],
      } : null,
    },
  };
}
export type NoticeTabs = ReturnType<typeof noticeTabs>;
export const NOTICE_TAB_INFO = Object.fromEntries(Object.entries(noticeTabs(null)).map(([key, tab]) => [key, { label: tab.label, purpose: tab.purpose, howToRead: tab.howToRead }]));

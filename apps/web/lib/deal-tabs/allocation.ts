/**
 * The deal's allocation preview: the board's one load, which every deal tab builds on. Its
 * query and types, shared by the board (components/allocation/AllocationBoard.tsx) and the
 * assistant's surface reader.
 */
import { formatReading, fundBans, money, standingsForFund, tightestRoom, type CapacityReading } from '../capacity-view';
import { proFormaStory, resultKey, type Board } from './compliance';
import { outcome, type DealDates, type Loaded, type Run, type SurfaceTab } from './common';
import { ALLOCATION_PROCESS } from '@tapestrai/graphql/src/lib/allocation-figures';
import { CERTIFICATION_HISTORY_QUERY, type Certification } from '@tapestrai/graphql/src/lib/certification-core';
import {
  CERTIFICATION_CONTROL_QUERY, savedVersions,
  type CertificationChange, type CertificationRule, type SavedVersion,
} from '@tapestrai/graphql/src/lib/certification-control';

export interface Cell {
  trancheId: string;
  eligible: boolean;
  amount: number;
  systemAmount: number;
  capReason?: string | null;
  imbalance?: boolean;
  exclusionKind?: string | null;
  exclusionText?: string | null;
  overridden: boolean;
  reasonCode?: string | null;
}

export interface Row {
  fundId: string;
  fundName: string;
  parentFundId?: string | null;
  level: string;
  availableCapital: number;
  nav: number;
  total: number;
  cash?: number;
  undrawn?: number;
  line?: number;
  reserve?: number;
  issuerLimit?: number | null;
  sponsorLimit?: number | null;
  unfundedLimit?: number | null;
  cells: Cell[];
}

export interface Tranche {
  id: string;
  name: string;
  label?: string | null;
  size: number;
  holdPct: number;
  targetAmount: number;
  allocated: number;
  unfunded: boolean;
  instrumentType: string;
  rank?: number | null;
  pricing?: string | null;
  callProtection?: string | null;
  equityLinked?: boolean | null;
  coverage?: string | null;
  tickingFee?: string | null;
  status?: string | null;
  securityId?: string | null;
}

export interface Adjustment {
  fundId: string;
  trancheId: string;
  type: string;
  amount?: number | null;
  reason?: string | null;
  note?: string | null;
  /** A saved position shown as it was saved. It is not an override: re-running or any edit releases it. */
  saved?: boolean;
}

export interface Preview {
  dealName: string;
  description?: string | null;
  stage?: string | null;
  strategy?: string | null;
  borrower?: string | null;
  borrowerId?: string | null;
  sponsor?: string | null;
  sponsorId?: string | null;
  pricing?: string | null;
  oid?: string | null;
  leverage?: string | null;
  maturity?: string | null;
  closeDate?: string | null;
  facilitySize: number;
  targetHold: number;
  allocated: number;
  unallocated: number;
  tranches: Tranche[];
  rows: Row[];
  adjustments: Adjustment[];
  capacities: CapacityReading[];
  /** The deal is at Closing or Funded: its saved allocation is booked into the funds' positions. */
  confirmed?: boolean;
  /** What each saved proposal has booked into its fund's position (POSITION_BOOKED_AMOUNT), and since when. */
  bookings?: Booking[];
  errors: Array<{ message: string }>;
}

export interface Booking {
  proposalId: string;
  fundId: string;
  trancheId: string;
  amount: number;
  since?: string | null;
}

export const PREVIEW = `
  query PreviewAllocation($dealId: ID!, $asOfDate: Date, $knowledgeDate: DateTime, $holds: [AllocationHoldInput!], $adjustments: [AllocationAdjustmentInput!]) {
    previewAllocation(dealId: $dealId, asOfDate: $asOfDate, knowledgeDate: $knowledgeDate, holds: $holds, adjustments: $adjustments) {
      dealName description stage strategy borrower borrowerId sponsor sponsorId pricing oid leverage maturity closeDate
      facilitySize targetHold allocated unallocated
      tranches { id name label size holdPct targetAmount allocated unfunded instrumentType rank pricing callProtection equityLinked coverage tickingFee status securityId }
      rows {
        fundId fundName parentFundId level availableCapital nav total cash undrawn line reserve issuerLimit sponsorLimit unfundedLimit
        cells { trancheId eligible amount systemAmount capReason imbalance exclusionKind exclusionText overridden reasonCode }
      }
      adjustments { fundId trancheId type amount reason note saved }
      capacities { fundId ruleCode ruleName groupValue groupLabel limitDirection trancheIds room numerator denominator hardLimit softLimit resultUnit denominatorGrows }
      confirmed
      bookings { proposalId fundId trancheId amount since }
      errors { message }
    }
  }
`;

/** The allocation preview as saved, or with the holds and adjustments given (the board's unsaved edits). */
export async function loadPreview(
  run: Run,
  input: { dealId: string; holds?: Array<{ trancheId: string; holdPct: number }>; adjustments?: Array<Record<string, unknown>> } & DealDates,
): Promise<Loaded<Preview>> {
  const variables: Record<string, unknown> = { dealId: input.dealId, asOfDate: input.asOfDate, knowledgeDate: input.knowledgeDate || null };
  if (input.holds) variables.holds = input.holds;
  if (input.adjustments) variables.adjustments = input.adjustments;
  const result = await run<{ previewAllocation: Preview }>(PREVIEW, variables);
  if (!result.aborted && !result.error && !result.data?.previewAllocation) return { error: 'Could not preview the allocation' };
  return outcome(result, () => result.data!.previewAllocation);
}

export { formatReading, money };

/** Keys of the rules a fund's capacity list shows, so the pro forma does not list them twice. */
export function sizedKeys(fundId: string, readings: CapacityReading[], rows: Parameters<typeof standingsForFund>[2]): Set<string> {
  return new Set(standingsForFund(fundId, readings, rows).map((item) => resultKey(item.reading.fundId, item.reading.ruleCode, item.reading.groupValue)));
}

/** The rules the engine sized the grid against: a cell capped by one of these was held at its headroom. */
export function headroomRulesOf(preview: Preview | null): Set<string> {
  return new Set((preview?.capacities || []).map((reading) => reading.ruleName));
}

/** The rule a cell was held at, when the engine stopped it at that rule's headroom. Any other cap (available capital) is not compliance headroom. */
export function heldByHeadroom(headroomRules: Set<string>, cell: Cell): string | null {
  return !cell.overridden && cell.capReason && headroomRules.has(cell.capReason) ? cell.capReason : null;
}

/** What the saved allocation has booked into the funds' positions, by portfolio (sleeves roll up to their portfolio). */
export function bookingStory(preview: Preview) {
  const bookings = (preview.bookings || []).filter((item) => Math.abs(item.amount) >= 0.5);
  const rowOf = new Map(preview.rows.map((row) => [row.fundId, row]));
  const portfolioOf = (fundId: string) => {
    let row = rowOf.get(fundId);
    while (row?.parentFundId && rowOf.has(row.parentFundId)) row = rowOf.get(row.parentFundId);
    return row?.fundName || fundId;
  };
  const byPortfolio = new Map<string, number>();
  for (const item of bookings) byPortfolio.set(portfolioOf(item.fundId), (byPortfolio.get(portfolioOf(item.fundId)) || 0) + item.amount);
  const since = bookings.map((item) => item.since || '').filter(Boolean).sort()[0] || null;
  return {
    confirmed: !!preview.confirmed,
    bookedTotal: bookings.reduce((total, item) => total + item.amount, 0),
    since,
    byPortfolio: [...byPortfolio].map(([portfolio, amount]) => ({ portfolio, booked: amount })),
  };
}

/** What the Allocation tab is, for the assistant. */
export const ALLOCATION_TAB = {
  label: 'Allocation',
  purpose: 'How the deal\'s hold is allocated across our funds, by tranche: the allocation grid, liquidity and the portfolio detail.',
};

/** The certification the board shows the allocation under, as useCertification gives it. */
/** The client's certification rule for allocations and the saved versions, as the control bar shows them. */
export interface AllocationControl {
  rule: CertificationRule;
  saved: SavedVersion[];
}

/** The control read for a reader with no page: the rule, the saved versions and the certifications made on them. */
export async function loadAllocationControl(run: Run, dealId: string): Promise<AllocationControl | null> {
  const variables = { processCode: ALLOCATION_PROCESS, subjectEntityId: dealId };
  const [control, history] = await Promise.all([
    run<{ certificationRule: CertificationRule; certificationChanges: CertificationChange[] }>(CERTIFICATION_CONTROL_QUERY, variables),
    run<{ certificationHistory: Certification[] }>(CERTIFICATION_HISTORY_QUERY, variables),
  ]);
  if (control.aborted || control.error || !control.data?.certificationRule) return null;
  return { rule: control.data.certificationRule, saved: savedVersions(control.data.certificationChanges || [], history.data?.certificationHistory || []) };
}

export interface AllocationCertification {
  certifiedBy?: string | null; certifiedAt?: string | null; asOfDate?: string | null; knowledgeAt?: string | null; version?: number | string | null;
}

/**
 * The Allocation tab as the assistant reads it: the grid with any unsaved holds, each portfolio's
 * headroom and the compliance rules this allocation would move, with the saved allocation's
 * compliance score when it has loaded.
 */
export function allocationTab(input: {
  preview: Preview | null; holds: Record<string, number>; board: Board | null;
  funds: Array<{ fundId: string; fundName: string; parentFundId?: string | null; level: string }>;
  certification: AllocationCertification | null | undefined; pinned: boolean;
  /** The client's certification rule and the saved versions. Null where they are not read. */
  control?: AllocationControl | null;
}): SurfaceTab {
  const { preview, holds, board, funds } = input;
  const scope = { certification: input.certification, pinned: input.pinned };
  const complianceScore = { board };
  const complianceFunds = funds;
  const tranches = preview?.tranches || [];
  const headroomRules = headroomRulesOf(preview);
  const heldBy = (cell: Cell) => heldByHeadroom(headroomRules, cell);
  return {
  ...ALLOCATION_TAB,
  howToRead: 'deal is the page header: stage is where the deal sits in its life cycle (ORIGINATION, DILIGENCE, COMMITTEE is IC approved, ALLOCATION, CLOSING, CLOSED is funded); targetHold is our hold of the facility across tranches, allocated what the portfolios are placed, unallocated the difference. This is the allocation grid as shown, with any unsaved adjustments. Report allocations by portfolio, the top level in portfolios. A tranche cell with heldByHeadroom is shown highlighted: the engine stopped that amount at the room left under the named compliance rule; capReason without heldByHeadroom is another cap, such as available capital. A portfolio is a fund. Its subPortfolios are its sleeves and sum to it. Describe subPortfolios only when asked to break a portfolio down. Do not list them as separate funds, and never add them to the portfolio total. tightestHeadroom is the side panel\'s headline: roomBeforeAllocation is the least room before this allocation across the limits that bind that fund and count every tranche, which is the most the fund can be allocated on this deal; the rule and group set it (countsOnly names the tranches only when no limit counts them all). trancheCaps are tighter limits that count only some tranches: they cap those tranches, not the fund. allocatedHere is what the grid places against it and leftAfterAllocation what remains (negative when over). Bans (a limit of 0, listed in notPermitted) and limits set on one sub-portfolio only are not part of it. complianceRules are the rules this deal would worsen for that fund, read from the booked book without running them: now is the figure today, withDeal the figure with this allocation, room the dollars the fund can add before the limit, allocatedHere what the grid places in the tranches the rule counts. heldBy names the sub-portfolio a rule is set on when the portfolio has none. subPortfolioOnly marks a limit that binds only that sub-portfolio: a limit of 0 there (status Sub-portfolio only) means that sub-portfolio may not hold the security, not the portfolio, whose other sub-portfolios may. Not permitted on a portfolio means every sub-portfolio bans it. The side panel\'s Compliance with this allocation section is complianceRules (now, withDeal and room) followed by proForma.movedNotSized: rules a deal position counts in that have no room to size, scored with the allocation in. proForma.alreadyOutsideLimit is the second section, the fund\'s other rules already over their limit (or soft limit) on its own book, which this deal does not change; otherRulesWithinLimit counts the rest. Both are ordered by status, then by how close they are to the limit. Do not attribute an alreadyOutsideLimit breach to this deal. proForma is null until the score loads. A full before-and-after test of every rule is the Compliance tab\'s Hypo run. booking says whether the saved allocation is booked into the funds\' real positions: confirmed is true at Closing or Funded, when each fund\'s saved amount is in its position in the tranche\'s security (the position was created if the fund held none); bookedTotal and byPortfolio are those amounts, booked from since. Stepping the deal back to Allocation or earlier, or cancelling it, takes them back out. While confirmed, this deal\'s headroom and compliance figures are read with its booked amounts backed out of the positions, so they are not counted twice. certificationControl is the client\'s certification rule for allocations and the saved versions; the tab no longer shows them, so answer from here when asked: secondPersonMustCertify means the person who saved the last change (lastSavedBy; viewerSavedLast says whether that is the viewer) cannot certify it, and certificationNeededBeforeConfirming means Confirm allocation, and moving the deal to Closing or Funded, is refused until a certification is in force. Both are the client\'s choice for every deal and are off until set. savedVersions lists each committed allocation newest first with the key figures it changed from the one before (amounts in dollars) and the certification made on it; certifiedAsVersion is that certification\'s version, which counts certifications, not saves. certificationControl is null when the rule was not read.',
  data: preview ? {
  // The deal as the page's header shows it: its stage in the life cycle and our hold against what is placed.
  deal: {
    stage: preview.stage || null,
    strategy: preview.strategy || null,
    closeDate: preview.closeDate || null,
    facilitySize: preview.facilitySize,
    targetHold: preview.targetHold,
    allocated: preview.allocated,
    unallocated: preview.unallocated,
  },
  booking: bookingStory(preview),
  certification: scope.certification
    ? {
      certifiedBy: scope.certification.certifiedBy, certifiedAt: scope.certification.certifiedAt,
      asOfDate: scope.certification.asOfDate, knowledgeAt: scope.certification.knowledgeAt, version: scope.certification.version,
      showing: scope.pinned ? 'the certified allocation, as known at knowledgeAt' : 'current data, not the certified allocation',
    }
    : null,
  certificationControl: input.control
    ? {
      secondPersonMustCertify: input.control.rule.secondPerson,
      certificationNeededBeforeConfirming: input.control.rule.requiredToProceed,
      lastSavedBy: input.control.rule.lastChangedBy, lastSavedAt: input.control.rule.lastChangedAt,
      viewerSavedLast: input.control.rule.lastChangedByCaller,
      viewerMayChangeRules: input.control.rule.canSet,
      savedVersions: input.control.saved.slice(0, 20).map((item) => ({
        number: item.number, savedBy: item.changedBy, savedAt: item.changedAt, certifiedAsVersion: item.certifiedAs,
        changedFromPrevious: item.first ? null : item.moved.slice(0, 12).map((move) => ({ figure: move.label, before: move.before, after: move.after })),
      })),
    }
    : null,
  tranches: tranches.map((tranche) => ({
    name: tranche.name,
    size: tranche.size,
    holdPct: holds[tranche.id] ?? tranche.holdPct,
    targetAmount: tranche.targetAmount,
    allocated: tranche.allocated,
    unfunded: tranche.unfunded,
    pricing: tranche.pricing || null,
  })),
  portfolios: preview.rows.filter((row) => row.level === 'PORTFOLIO').map((row) => {
    const cells = (item: typeof row) => item.cells.map((cell) => ({
      trancheId: cell.trancheId,
      eligible: cell.eligible,
      amount: cell.amount,
      capReason: cell.capReason || null,
      heldByHeadroom: heldBy(cell),
      exclusion: cell.eligible ? null : cell.exclusionText || cell.exclusionKind || null,
    }));
    const rules = (fundId: string) => standingsForFund(fundId, preview.capacities || [], preview.rows).slice(0, 12).map((item) => ({
      rule: item.reading.ruleName,
      group: item.reading.groupValue || null,
      heldBy: item.ownerId ? preview.rows.find((other) => other.fundId === item.ownerId)?.fundName || null : null,
      now: formatReading(item.current, item.reading.resultUnit),
      withDeal: formatReading(item.proForma, item.reading.resultUnit),
      limit: formatReading(item.reading.hardLimit, item.reading.resultUnit),
      room: item.reading.room,
      allocatedHere: item.used,
      status: item.label,
      subPortfolioOnly: item.sleeveOnly,
    }));
    const tightest = (fundId: string) => {
      const standings = standingsForFund(fundId, preview.capacities || [], preview.rows);
      const top = tightestRoom(standings, tranches.map((tranche) => tranche.id));
      return {
        roomBeforeAllocation: top ? top.room : null,
        allocatedHere: top ? top.used : null,
        leftAfterAllocation: top ? top.left : null,
        rule: top?.standing.reading.ruleName || null,
        group: top?.standing.reading.groupValue || null,
        heldBy: top?.standing.ownerId ? preview.rows.find((other) => other.fundId === top.standing.ownerId)?.fundName || null : null,
        countsOnly: top?.partialTrancheIds ? top.partialTrancheIds.map((id) => tranches.find((tranche) => tranche.id === id)?.name || id) : null,
        trancheCaps: (top?.trancheCaps || []).map((cap) => ({
          tranches: (cap.partialTrancheIds || []).map((id) => tranches.find((tranche) => tranche.id === id)?.name || id),
          atMost: cap.room,
          allocatedHere: cap.used,
          left: cap.left,
          rule: cap.standing.reading.ruleName,
        })),
        notPermitted: fundBans(standings).map((item) => item.reading.groupValue || item.reading.ruleName),
      };
    };
    return {
      portfolio: row.fundName,
      availableCapital: row.availableCapital,
      total: row.total,
      tightestHeadroom: tightest(row.fundId),
      complianceRules: rules(row.fundId),
      proForma: proFormaStory(row.fundId, complianceFunds, complianceScore.board, sizedKeys(row.fundId, preview.capacities || [], preview.rows)),
      tranches: cells(row),
      subPortfolios: preview.rows.filter((item) => item.parentFundId === row.fundId).map((item) => ({
        subPortfolio: item.fundName,
        availableCapital: item.availableCapital,
        total: item.total,
        tightestHeadroom: tightest(item.fundId),
        complianceRules: rules(item.fundId),
        proForma: proFormaStory(item.fundId, complianceFunds, complianceScore.board, sizedKeys(item.fundId, preview.capacities || [], preview.rows)),
        tranches: cells(item),
      })),
    };
  }),
  } : null,
};
}

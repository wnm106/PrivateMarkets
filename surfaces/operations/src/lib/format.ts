/** Formatting shared by the page and what it tells the assistant. Server-safe. */

export function fmtUsd(value: number | null | undefined, digits = 1): string {
  if (value == null || !Number.isFinite(value)) return '—';
  const abs = Math.abs(value);
  const sign = value < 0 ? '−' : '';
  if (abs >= 1e9) return `${sign}$${(abs / 1e9).toFixed(digits + 1)}bn`;
  if (abs >= 1e6) return `${sign}$${(abs / 1e6).toFixed(digits)}m`;
  if (abs >= 1e3) return `${sign}$${(abs / 1e3).toFixed(0)}k`;
  return `${sign}$${abs.toFixed(0)}`;
}

export function fmtPct(value: number | null | undefined, digits = 1): string {
  if (value == null || !Number.isFinite(value)) return '—';
  return `${value.toFixed(digits)}%`;
}

export function fmtX(value: number | null | undefined, digits = 2): string {
  if (value == null || !Number.isFinite(value)) return '—';
  return `${value.toFixed(digits)}x`;
}

export function fmtCount(value: number | null | undefined): string {
  if (value == null || !Number.isFinite(value)) return '—';
  return value.toLocaleString('en-US');
}

export function fmtBps(value: number | null | undefined): string {
  if (value == null || !Number.isFinite(value)) return '—';
  return `${Math.round(value)} bps`;
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

export function fmtDay(day: string | null | undefined): string {
  if (!day) return '—';
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(day);
  if (!m) return day;
  return `${Number(m[3])} ${MONTHS[Number(m[2]) - 1]} ${m[1]}`;
}

export function fmtShortDay(day: string | null | undefined): string {
  if (!day) return '—';
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(day);
  if (!m) return day;
  return `${Number(m[3])} ${MONTHS[Number(m[2]) - 1]}`;
}

/** A test's figure, in the unit the rule reports it in. */
export function fmtTest(value: number | null | undefined, unit: string | null, format: string | null): string {
  if (value == null) return '—';
  if (format === 'BPS') return fmtBps(value);
  if (format === 'YEARS') return `${value.toFixed(2)} yrs`;
  if (format === 'MULTIPLE') return fmtX(value);
  if (unit === 'PERCENTAGE') return fmtPct(value, 2);
  if (unit === 'CURRENCY') return fmtUsd(value);
  if (unit === 'COUNT') return fmtCount(Math.round(value));
  return value.toFixed(2);
}

/** Labels for list values the surface shows. */
export const LABEL: Record<string, string> = {
  OPERATING: 'Operating', COLLECTIONS: 'Collections', PRINCIPAL_COLLECTION: 'Principal collection', INTEREST_COLLECTION: 'Interest collection',
  UNFUNDED_RESERVE: 'Unfunded reserve', ESCROW: 'Escrow',
  SUBSCRIPTION: 'Subscription line', ASSET_BASED: 'Asset-based leverage', NAV: 'NAV facility',
  DRAW: 'Draw', REPAYMENT: 'Repayment', INTEREST: 'Interest', FEE: 'Fee',
  PROPOSED: 'Proposed', NOTICED: 'Noticed', SETTLED: 'Settled', INSTRUCTED: 'Instructed', SENT: 'Sent', FAILED: 'Failed', RETURNED: 'Returned', CANCELLED: 'Cancelled',
  DUE: 'Due', SUBMITTED: 'Submitted', ACCEPTED: 'Accepted', DISPUTED: 'Disputed',
  CONTRIBUTION: 'Contribution', DISTRIBUTION: 'Distribution', RETURN_OF_CAPITAL: 'Return of capital',
  PARENT_SUBSIDIARY: 'Parent and subsidiary', MASTER_FEEDER: 'Master and feeder', BLOCKER: 'Fund and blocker',
  DEAL_FUNDING: 'Deal funding', DELAYED_DRAW: 'Delayed draw', FACILITY_REPAYMENT: 'Facility repayment', FACILITY_INTEREST: 'Facility interest',
  MANAGEMENT_FEE: 'Management fee', EXPENSE: 'Expense', TRANSFER: 'Transfer', OTHER: 'Other',
  DRAFT: 'Draft', APPROVED: 'Approved', ISSUED: 'Traded', FUNDED: 'Funded', PROJECTED: 'Projected', ACTUAL: 'Funded',
  CAPITAL_CALL: 'Capital call', PAID: 'Paid', SCHEDULED: 'Scheduled', DECLARED: 'Declared',
  SENIOR_SECURED: 'First lien', FIRST_LIEN_LAST_OUT: 'Last-out', SECOND_LIEN: 'Second lien', UNITRANCHE: 'Unitranche', MEZZANINE: 'Mezzanine',
  PASS: 'Pass', SOFT_BREACH: 'Watch', HARD_BREACH: 'Breach', NO_DATA: 'No data',
};

export const label = (code: string | null | undefined, fallback = '—') => (code ? LABEL[code] ?? code.replace(/_/g, ' ').toLowerCase().replace(/^./, (c) => c.toUpperCase()) : fallback);

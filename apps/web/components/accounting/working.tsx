'use client';

import { createContext, useContext, useMemo, type ReactNode } from 'react';
import type { Derivation, DerivationRow } from '@/components/detail/DerivedValue';
import { attrBind } from '@/components/detail/InspectValue';
import { formatMoney } from '@/lib/accounting';
import type { BalanceKey, MoveColumn } from '@tapestrai/graphql/src/lib/accounting/rollforward';
import { Workings, type ScopedKey, type Working, type WorkingRow, type WorkingSource } from '@tapestrai/graphql/src/lib/accounting/working';
import type { AccountingFacilityView, AccountingPositionView } from '@tapestrai/graphql/src/lib/accounting/position-tabs';
import type { AccountingBookView } from '@tapestrai/graphql/src/lib/accounting/tabs';

/**
 * The working behind every figure on an Accounting panel: a panel provides its data once, and each
 * figure names what it is (WorkKey). Right-click then opens the inputs and records behind the figure,
 * each of which opens in turn (packages/graphql/src/lib/accounting/working.ts).
 */
const WorkingContext = createContext<Workings | null>(null);

export function WorkingProvider({ source, children }: { source: WorkingSource | null; children: ReactNode }) {
  const workings = useMemo(() => (source ? new Workings(source) : null), [source]);
  return <WorkingContext.Provider value={workings}>{children}</WorkingContext.Provider>;
}

export function useWorkings(): Workings | null {
  return useContext(WorkingContext);
}

const shown = (value: number | string | null) => (typeof value === 'number' ? formatMoney(value) : value == null ? '—' : value);

function toRow(row: WorkingRow): DerivationRow {
  const how = row.how;
  return {
    label: row.label,
    sub: row.sub,
    value: shown(row.value),
    bind: row.source ? attrBind(row.source.entityId, row.source.domainCode, row.source.code, row.source.name, row.source.entityName) : undefined,
    how: how ? () => { const working = how(); return toDerivation(working.title ? working : { ...working, title: row.sub ? `${row.label}, ${row.sub}` : row.label }); } : undefined,
  };
}

export function toDerivation(working: Working, formula?: string): Derivation {
  const extra = working.more ? ` The first ${working.rows.length} are listed.` : '';
  return {
    title: working.title,
    value: shown(working.value),
    formula: formula && formula !== working.formula ? `${formula} ${working.formula}${extra}` : `${working.formula}${extra}`,
    rows: working.rows.map(toRow),
    more: working.more,
  };
}

/** The figure's working, when the page holds what it takes; else just what it is. */
const isNil = (value: number | string | null | undefined) => value == null || value === '' || (typeof value === 'number' && Math.abs(value) < 0.005);

export function deriveWith(workings: Workings | null, work: ScopedKey | undefined, name: string, value: number | string | null | undefined, text: string, formula: string, rows?: DerivationRow[]): Derivation {
  const working = work && workings ? workings.of(work, name, value ?? null) : null;
  const nothing = (found?: DerivationRow[]) => (found && found.length) || !work || !workings || (typeof value === 'number' && !isNil(value)) ? found : [{ label: 'Nothing in the period', sub: 'No entry, accrual, cash flow or lot in the period feeds this', value: text }];
  if (!working) return { title: name, value: text, formula, rows: nothing(rows) };
  const derived = toDerivation({ ...working, title: name }, formula);
  return { ...derived, value: text, rows: nothing([...(rows || []), ...(derived.rows || [])]) };
}

// -----------------------------------------------------------------------------------------------
// Each panel's source

export function facilitySource(view: AccountingFacilityView | null): WorkingSource | null {
  if (!view) return null;
  return {
    basis: view.basis, from: view.from, to: view.to,
    accounts: view.setup.accounts, accountMap: view.setup.accountMap,
    holders: view.holders.map((holder) => ({ bookId: holder.bookId, positionId: holder.positionId, name: holder.positionName, bookName: holder.bookName })),
    rollforward: view.rollforward,
    lines: view.ledger?.lines || null,
    broughtForward: view.ledger?.broughtForward || null,
    segments: view.segments,
    contracts: new Map(view.contracts.map((contract) => [contract.id, contract.name])),
  };
}

export function positionSource(view: AccountingPositionView | null): WorkingSource | null {
  if (!view) return null;
  return {
    basis: view.basis, from: view.from, to: view.to, bookId: view.bookId,
    accounts: view.setup.accounts, accountMap: view.setup.accountMap,
    holders: [{ bookId: view.bookId, positionId: view.position.id, name: view.position.name, bookName: view.bookName }],
    rollforward: view.rollforward,
    lines: view.activity.lines,
    broughtForward: view.activity.broughtForward || null,
    segments: view.activity.segments,
    amortization: view.activity.amortization || null,
    commitments: view.activity.commitments || null,
  };
}

export function bookSource(view: AccountingBookView | null): WorkingSource | null {
  if (!view) return null;
  return {
    basis: view.basis, from: view.from, to: view.to, bookId: view.bookId,
    accounts: view.setup.accounts, accountMap: view.setup.accountMap,
    holders: Object.entries(view.positions).map(([positionId, position]) => ({ bookId: view.bookId, positionId, name: position.name })),
    rollforward: view.rollforward || null,
    lines: view.lines.map((line) => ({ ...line, bookId: view.bookId })),
    broughtForward: view.broughtForward,
  };
}

/** Memoized sources, so the workings are built once a load. */
export function useFacilitySource(view: AccountingFacilityView | null) { return useMemo(() => facilitySource(view), [view]); }
export function usePositionSource(view: AccountingPositionView | null) { return useMemo(() => positionSource(view), [view]); }
export function useBookSource(view: AccountingBookView | null) { return useMemo(() => bookSource(view), [view]); }

// -----------------------------------------------------------------------------------------------
// The roll-forward table: each movement row of each balance column

type RollCol = 'par' | 'amortizedCost' | 'unrealized' | 'fairValue' | 'interestReceivable' | 'pikReceivable' | 'feeReceivable' | 'gav' | 'pnl' | string;

const ROW_COLUMN: Array<[RegExp, MoveColumn]> = [
  [/^Brought in/, 'broughtIn'],
  [/^Purchases/, 'added'],
  [/^PIK capitalized/, 'added'],
  [/^Paydowns|^Sales|^Sold/, 'relieved'],
  [/accretion|^Amortized/i, 'amortized'],
  [/accrued$/i, 'accrued'],
  [/^Cash received|^Received/, 'received'],
  [/unrealized|^Revalued|mark/i, 'revalued'],
  [/^Other/, 'other'],
];
const ROW_PNL: Array<[RegExp, string]> = [
  [/accretion/i, 'amortization'], [/^Interest accrued/, 'interest'], [/^PIK accrued/, 'pik'], [/^Fees accrued/, 'fees'],
  [/^Realized/, 'realized'], [/unrealized|mark/i, 'unrealized'], [/^FX/, 'fx'], [/^Other/, 'other'],
];

/** The working of one cell of a roll-forward: a movement (row) of a balance (column). */
export function rollWork(movement: string, col: RollCol, scope: { bookId?: string; positionId?: string } = {}): ScopedKey | undefined {
  if (col === 'pnl') {
    if (/^Closing/.test(movement)) return { kind: 'pnl', group: 'total', ...scope };
    const group = ROW_PNL.find(([pattern]) => pattern.test(movement))?.[1];
    return group ? { kind: 'pnl', group, ...scope } : undefined;
  }
  const balance = col as BalanceKey | 'gav';
  if (/^Opening/.test(movement)) return { kind: 'balance', balance, at: 'opening', ...scope };
  if (/^Closing/.test(movement)) return { kind: 'balance', balance, at: 'closing', ...scope };
  const column = ROW_COLUMN.find(([pattern]) => pattern.test(movement))?.[1];
  if (!column) return undefined;
  // PIK capitalized and purchases share the added column: each keeps to its own causes.
  if (column === 'added' && /^PIK/.test(movement)) {
    if (col === 'pikReceivable') return { kind: 'balance', balance: 'pikReceivable', at: 'received', ...scope };
    return { kind: 'balance', balance, at: 'added', causes: col === 'par' ? ['PIK'] : ['PIK_CAPITALIZED'], ...scope };
  }
  if (column === 'added' && /^Purchases/.test(movement) && (col === 'par' || col === 'amortizedCost')) {
    return { kind: 'balance', balance, at: 'added', ...(col === 'par' ? { causes: ['PURCHASE'] } : { notCauses: ['PIK_CAPITALIZED'] }), ...scope };
  }
  return { kind: 'balance', balance, at: column, ...scope };
}

/** The tie-out's measures, for the working of our side. */
export const TIE_WORK: Record<string, ScopedKey | undefined> = {
  Par: { kind: 'balance', balance: 'par', at: 'closing' },
  'Fair value': { kind: 'balance', balance: 'fairValue', at: 'closing' },
  'Interest receivable': { kind: 'balance', balance: 'interestReceivable', at: 'closing' },
  Cost: { kind: 'balance', balance: 'cost', at: 'closing' },
};

// -----------------------------------------------------------------------------------------------
// Inline rows for figures the page works out itself (ratios, differences, sums)

type Num = number | null | undefined;
const pctText = (value: Num) => (value == null || !Number.isFinite(value) ? '—' : `${value.toFixed(2)}%`);

/** A money row. */
export function mRow(label: string, value: Num, sub?: string, how?: () => Derivation): DerivationRow {
  return { label, sub, value: formatMoney(value ?? null), how };
}
/** A percent row (value already in percent). */
export function pRow(label: string, value: Num, sub?: string): DerivationRow {
  return { label, sub, value: pctText(value) };
}
/** A plain row: a count, a date, a word. */
export function tRow(label: string, value: string | number | null | undefined, sub?: string): DerivationRow {
  return { label, sub, value: value == null || value === '' ? '—' : String(value) };
}
/** A money row that opens on its own working, when the panel holds what it takes. */
export function wRow(workings: Workings | null, key: ScopedKey, label: string, value: Num, sub?: string): DerivationRow {
  const working = workings ? workings.of(key, label, value ?? null) : null;
  return mRow(label, value, sub, working ? () => toDerivation({ ...working, title: label }) : undefined);
}
/** numerator ÷ denominator, shown as a percent. */
export function ratioRows(numLabel: string, num: Num, denLabel: string, den: Num, numRow?: DerivationRow, denRow?: DerivationRow): DerivationRow[] {
  const result = num != null && den ? (num / den) * 100 : null;
  return [numRow ?? mRow(numLabel, num), denRow ?? mRow(denLabel, den), pRow(`= ${numLabel} ÷ ${denLabel}`, result)];
}
/** a less b. */
export function diffRows(aLabel: string, a: Num, bLabel: string, b: Num, aRow?: DerivationRow, bRow?: DerivationRow): DerivationRow[] {
  return [aRow ?? mRow(aLabel, a), bRow ?? mRow(`Less ${bLabel}`, b == null ? b : -b), mRow('= Difference', a != null && b != null ? a - b : null)];
}
/** Parts that add up, with the total. */
export function sumRows(parts: Array<[string, Num] | DerivationRow>, total?: Num, totalLabel = '= Total'): DerivationRow[] {
  const rows = parts.map((part) => (Array.isArray(part) ? mRow(part[0], part[1]) : part));
  const computed = parts.reduce((acc, part) => acc + (Array.isArray(part) ? Number(part[1] ?? 0) : 0), 0);
  return [...rows, mRow(totalLabel, total ?? computed)];
}
/** A row bound to an attribute on file: right-click on it opens the attribute's sources. */
export function bRow(label: string, value: string, entityId: string, domain: string, code: string, attrName: string, entityName: string, sub?: string): DerivationRow {
  return { label, sub, value, bind: attrBind(entityId, domain, code, attrName, entityName) };
}
/** One row per journal entry, each opening on its Dr/Cr lines. */
export function entryRows(workings: Workings | null, entryIds: readonly string[]): DerivationRow[] {
  if (!workings) return [];
  return entryIds.flatMap((entryId): DerivationRow[] => {
    const working = workings.entry(entryId);
    if (!working) return [];
    const positions = [...new Set(working.rows.map((row) => row.sub?.split(' · ')[0]).filter(Boolean))].slice(0, 2).join(', ');
    return [{ label: working.title, sub: positions ? `${positions} · debits` : 'Debits', value: shown(working.value), how: () => toDerivation(working) }];
  });
}

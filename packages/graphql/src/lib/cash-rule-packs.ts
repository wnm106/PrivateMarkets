/**
 * Planted cash patterns for the cash rule finder: three quarters of one fund's cash, each with the
 * patterns the standard rules miss, paired by hand in the two earlier quarters and left open in the
 * latest. Used by the tests and to score the finder before it touches a client (docs/CASH_RULES.md).
 *
 *   WHT     interest received 15% short: withholding tax, from "Wilmington Trust", "INT WHT" in the description
 *   AGENT   one wire from "Agency Services" for the interest of four facilities
 *   SPLIT   a principal repayment settled in two wires
 *   LAG     interest from "Kestrel Paying Agent" six business days after the cash flow
 *   LOANX   wires whose description carries the loan's identifier, two loans paying the same amount
 *   DECOY   a fee wire with no cash flow, for the same amount as another position's interest that arrives later
 */

import { DEFAULT_CASH_RULES, type BankTxnFact, type CashFlowFact, type CashRecInput, type LockedMatch } from './cash-rec';
import type { FinderPeriod } from './cash-rule-finder';

export type PlantedPattern = 'WHT' | 'AGENT' | 'SPLIT' | 'LAG' | 'LOANX' | 'DECOY';
export const PLANTED_PATTERNS: readonly PlantedPattern[] = ['WHT', 'AGENT', 'SPLIT', 'LAG', 'LOANX', 'DECOY'];

const QUARTERS = [
  { end: '2026-03-31', prior: '2025-12-31', pay: '2026-03-16' },
  { end: '2026-06-30', prior: '2026-03-31', pay: '2026-06-15' },
  { end: '2026-09-30', prior: '2026-06-30', pay: '2026-09-15' },
] as const;

/** Business days after a date, weekends skipped. */
function after(date: string, days: number): string {
  const cursor = new Date(`${date}T00:00:00Z`);
  let moved = 0;
  while (moved < days) {
    cursor.setUTCDate(cursor.getUTCDate() + 1);
    const dow = cursor.getUTCDay();
    if (dow !== 0 && dow !== 6) moved += 1;
  }
  return cursor.toISOString().slice(0, 10);
}

interface Built {
  flows: CashFlowFact[];
  txns: BankTxnFact[];
  /** The true pairs, by pattern: what a person would approve. */
  truth: Array<{ pattern: PlantedPattern; txnIds: string[]; flowIds: string[] }>;
  /** Pairs a standard rule proposed, people approved and then unmatched. */
  wrong: Array<{ txnIds: string[]; flowIds: string[] }>;
}

function quarter(q: number): Built {
  const { pay } = QUARTERS[q];
  const flows: CashFlowFact[] = [];
  const txns: BankTxnFact[] = [];
  const truth: Built['truth'] = [];
  const wrong: Built['wrong'] = [];
  const flow = (code: string, position: string, type: string, amount: number, date: string = pay, keys: string[] = []): CashFlowFact => {
    const row = { id: `${code}-Q${q}`, code: `${code}-Q${q}`, name: `${position} ${type.toLowerCase()}`, positionId: `POS-${position.toUpperCase().replace(/\s+/g, '-')}`, positionName: position, type, date, amount, keys };
    flows.push(row);
    return row;
  };
  const txn = (code: string, amount: number, description: string, counterparty: string, date: string = pay, reference = ''): BankTxnFact => {
    const row = { id: `${code}-Q${q}`, code: `${code}-Q${q}`, accountId: 'ACCT-COLL', date, amount, description, counterparty, reference };
    txns.push(row);
    return row;
  };

  // WHT: 1,000,000 interest arrives 850,000.
  const whtFlow = flow('WHT-F', 'Harbor Bridge', 'INTEREST', 1_000_000 + q * 10_000);
  const whtTxn = txn('WHT-B', Math.round((1_000_000 + q * 10_000) * 0.85 * 100) / 100, 'INT WHT HARBOR', 'Wilmington Trust');
  truth.push({ pattern: 'WHT', txnIds: [whtTxn.id], flowIds: [whtFlow.id] });

  // AGENT: four facilities' interest in one wire. Six would be past the standard rule's five; four is past nothing,
  // but they are on different dates (the agent pays on the 3rd business day), so no standard rule fits.
  const agentFlows = [
    flow('AG1-F', 'Cobalt Software', 'INTEREST', 410_000 + q * 1_000),
    flow('AG2-F', 'Pinecrest Education', 'INTEREST', 225_500),
    flow('AG3-F', 'Vantage Payments', 'INTEREST', 318_250 + q * 500),
    flow('AG4-F', 'Quillon Health', 'INTEREST', 140_000),
  ];
  const agentTxn = txn('AG-B', agentFlows.reduce((total, row) => total + row.amount, 0), 'AGENCY DISTRIBUTION', 'Agency Services', after(pay, 3));
  truth.push({ pattern: 'AGENT', txnIds: [agentTxn.id], flowIds: agentFlows.map((row) => row.id) });

  // SPLIT: a 5,000,000 principal repayment arrives in two wires.
  const splitFlow = flow('SP-F', 'Northwind Logistics', 'PRINCIPAL', 5_000_000);
  const splitA = txn('SP-B1', 3_000_000, 'NORTHWIND PRIN PART', 'BNY Mellon');
  const splitB = txn('SP-B2', 2_000_000, 'NORTHWIND PRIN BAL', 'BNY Mellon', after(pay, 1));
  truth.push({ pattern: 'SPLIT', txnIds: [splitA.id, splitB.id], flowIds: [splitFlow.id] });

  // LAG: interest six business days late.
  const lagFlow = flow('LAG-F', 'Kestrel Aerospace', 'INTEREST', 612_345 + q * 100);
  const lagTxn = txn('LAG-B', 612_345 + q * 100, 'KESTREL INT', 'Kestrel Paying Agent', after(pay, 6));
  truth.push({ pattern: 'LAG', txnIds: [lagTxn.id], flowIds: [lagFlow.id] });

  // LOANX: two loans pay the same amount on the same day; only the identifier in the description tells them apart.
  // The standard exact rule breaks the tie by code and gets it wrong, so people unmatched its pairs and paired by hand.
  const lxA = flow('LX1-F', 'Sable Energy', 'INTEREST', 275_000, pay, ['LX123456']);
  const lxB = flow('LX2-F', 'Atlas Industrial', 'INTEREST', 275_000, pay, ['LX654321']);
  const lxTxnFirst = txn('LX-B1', 275_000, 'LOAN LX654321 INT', 'Loan Servicer');
  const lxTxnSecond = txn('LX-B2', 275_000, 'LOAN LX123456 INT', 'Loan Servicer');
  truth.push({ pattern: 'LOANX', txnIds: [lxTxnFirst.id], flowIds: [lxB.id] }, { pattern: 'LOANX', txnIds: [lxTxnSecond.id], flowIds: [lxA.id] });
  wrong.push({ txnIds: [lxTxnFirst.id], flowIds: [lxA.id] }, { txnIds: [lxTxnSecond.id], flowIds: [lxB.id] });

  // DECOY: a fee wire with no cash flow behind it, for the same amount as Meridian's interest, which arrives later
  // from its own agent. A rule on amount alone pairs the fee with the interest.
  const decoyFlow = flow('DC-F', 'Meridian Specialty', 'INTEREST', 48_000);
  txn('DC-B1', 48_000, 'BLUEWATER AMEND FEE', 'Bluewater Marine', after(pay, 5));
  const intTxn = txn('DC-B2', 48_000, 'MERIDIAN INT', 'Meridian Agent', after(pay, 9));
  truth.push({ pattern: 'DECOY', txnIds: [intTxn.id], flowIds: [decoyFlow.id] });

  return { flows, txns, truth, wrong };
}

/**
 * The three quarters, newest first, as the finder reads them. The two earlier quarters are certified with
 * every planted pair approved by hand; the latest is open.
 */
export function plantedPeriods(): { periods: FinderPeriod[]; truth: Array<{ periodEnd: string; pattern: PlantedPattern; txnIds: string[]; flowIds: string[] }> } {
  const periods: FinderPeriod[] = [];
  const truth: Array<{ periodEnd: string; pattern: PlantedPattern; txnIds: string[]; flowIds: string[] }> = [];
  QUARTERS.forEach((meta, q) => {
    const built = quarter(q);
    const latest = q === QUARTERS.length - 1;
    const locked: LockedMatch[] = latest ? [] : built.truth.map((pair, index) => ({ id: `M-${q}-${index}`, kind: 'MANUAL', bankTxnId: pair.txnIds[0], bankTxnIds: pair.txnIds, flowIds: pair.flowIds, ruleId: null }));
    const input: CashRecInput = {
      fundId: 'FUND-P', fundCode: 'FUND-P', fundName: 'Planted Credit Fund', clientId: 'CLIENT-P', periodEnd: meta.end, priorPeriodEnd: meta.prior,
      accounts: [{ id: 'ACCT-COLL', code: 'ACCT-COLL', name: 'Collections', bankName: 'BNY Mellon', accountNumber: '7780' }],
      flows: built.flows, transactions: built.txns, rules: DEFAULT_CASH_RULES.map((rule) => ({ ...rule })), adjustments: [], locked,
      rejected: latest ? [] : built.wrong.map((pair, index) => ({ id: `R-${q}-${index}`, ruleId: 'default:EXACT', kind: 'EXACT' as const, bankTxnIds: pair.txnIds, flowIds: pair.flowIds })),
    };
    periods.unshift({ fundId: 'FUND-P', fundName: 'Planted Credit Fund', periodEnd: meta.end, readAt: latest ? 'CURRENT' : 'CERTIFIED', knownAt: latest ? '9999-12-31T00:00:00.000Z' : `${meta.end}T23:00:00.000Z`, input });
    for (const pair of built.truth) truth.push({ periodEnd: meta.end, ...pair });
  });
  return { periods, truth };
}

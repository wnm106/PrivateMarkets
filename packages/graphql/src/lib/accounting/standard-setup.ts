/**
 * The shared starting rows the accounting_core migration writes: bases, event
 * types, account roles, a starting chart, its map and the posting rules. A
 * client's own rows sit beside these and replace them. Kept here so the engine
 * tests run on exactly what a new client starts with; accounting-setup.test.ts
 * checks the migration carries the same codes.
 */

import type { Account, AccountMapRow, Basis, EventType, PostingRule } from './types';

export const STANDARD_BASES: Array<Basis & { engineReady: boolean }> = [
  { code: 'CASH', label: 'Cash', kind: 'CASH', engineReady: true },
  { code: 'GAAP', label: 'GAAP', kind: 'GAAP', engineReady: true },
];

export const OPENING_EVENT_TYPE = 'OPENING';

export const STANDARD_EVENT_TYPES: EventType[] = [
  { code: 'OPENING', label: 'Opening balance', level: 'POSITION', effect: 'BUY', cashflowTypes: [] },
  { code: 'BUY', label: 'Purchase', level: 'POSITION', effect: 'BUY', cashflowTypes: ['PURCHASE', 'FUNDING', 'DRAW'], accruedInterest: true },
  { code: 'SELL', label: 'Sale', level: 'POSITION', effect: 'SELL', cashflowTypes: ['SALE'], accruedInterest: true },
  // A bond trade's accrued interest, when it comes as its own cash flow; a trade without one carries it (or the engine works it out).
  { code: 'INTEREST_BOUGHT', label: 'Accrued interest bought', level: 'POSITION', effect: 'INTEREST_BOUGHT', cashflowTypes: ['PURCHASED_INTEREST', 'ACCRUED_INTEREST_PURCHASED'] },
  { code: 'INTEREST_SOLD', label: 'Accrued interest sold', level: 'POSITION', effect: 'INTEREST_SOLD', cashflowTypes: ['SOLD_INTEREST', 'ACCRUED_INTEREST_SOLD'] },
  { code: 'PAYDOWN', label: 'Principal repayment', level: 'POSITION', effect: 'PAYDOWN', cashflowTypes: ['REPAYMENT', 'PRINCIPAL', 'PAYDOWN', 'PREPAYMENT'] },
  { code: 'INTEREST', label: 'Interest received', level: 'POSITION', effect: 'INCOME', cashflowTypes: ['INTEREST'] },
  { code: 'FEE', label: 'Fee received', level: 'POSITION', effect: 'INCOME', cashflowTypes: ['FEE'] },
  { code: 'COMMITMENT_FEE', label: 'Commitment fee received', level: 'POSITION', effect: 'INCOME', cashflowTypes: ['COMMITMENT_FEE', 'UNUSED_FEE', 'UNDRAWN_FEE', 'UNFUNDED_FEE'] },
  { code: 'DIVIDEND', label: 'Dividend received', level: 'POSITION', effect: 'INCOME', cashflowTypes: ['DIVIDEND'] },
  // Fees that adjust the yield: one paid when the loan is made goes into cost; one paid on repayment is accreted to.
  { code: 'UPFRONT_FEE', label: 'Up-front fee received', level: 'POSITION', effect: 'UPFRONT_FEE', cashflowTypes: ['UPFRONT_FEE', 'CLOSING_FEE', 'ARRANGEMENT_FEE', 'UNDERWRITING_FEE'] },
  // OID and an origination fee are a discount to the price: on every basis they go into the lots' cost, so a
  // basis that amortizes accretes them and Cash realizes them when principal is repaid or the loan is sold.
  { code: 'OID', label: 'OID received', level: 'POSITION', effect: 'UPFRONT_FEE', cashflowTypes: ['OID', 'ORIGINATION_FEE'] },
  { code: 'EXIT_FEE', label: 'Exit fee received', level: 'POSITION', effect: 'EXIT_FEE', cashflowTypes: ['EXIT_FEE', 'BACK_END_FEE', 'BACKEND_FEE', 'END_OF_TERM_FEE'] },
  { code: 'PIK', label: 'PIK capitalized', level: 'POSITION', effect: 'PIK', cashflowTypes: ['PIK', 'PIK_INTEREST'] },
  // Interest paid by a draw on the commitment: new face at par that settles the interest receivable.
  { code: 'LOAN_FUNDED_INTEREST', label: 'Loan-funded interest', level: 'POSITION', effect: 'BUY', cashflowTypes: ['LOAN_FUNDED_INTEREST', 'LFI'] },
  // What the borrower may still draw. Memo only: these post nothing.
  { code: 'COMMITMENT_INCREASE', label: 'Commitment increase', level: 'POSITION', effect: 'COMMITMENT_INCREASE', cashflowTypes: ['COMMITMENT_INCREASE'] },
  { code: 'COMMITMENT_DECREASE', label: 'Commitment decrease', level: 'POSITION', effect: 'COMMITMENT_DECREASE', cashflowTypes: ['COMMITMENT_DECREASE', 'COMMITMENT_TERMINATION'] },
  { code: 'MANUAL', label: 'Manual journal', level: 'POSITION', effect: 'MANUAL', cashflowTypes: [] },
  // Made by the engine, not from cash flows: marks, what the opening brings in, and each day's accrual.
  { code: 'MARK', label: 'Mark', level: 'POSITION', effect: 'VALUE', cashflowTypes: [] },
  { code: 'OPENING_MARK', label: 'Opening mark', level: 'POSITION', effect: 'VALUE', cashflowTypes: [] },
  { code: 'OPENING_ACCRUED', label: 'Opening accrued interest', level: 'POSITION', effect: 'ACCRUED', cashflowTypes: [] },
  { code: 'INTEREST_ACCRUAL', label: 'Interest accrued', level: 'POSITION', effect: 'INCOME', cashflowTypes: [] },
  { code: 'PIK_ACCRUAL', label: 'PIK accrued', level: 'POSITION', effect: 'INCOME', cashflowTypes: [] },
  { code: 'COMMITMENT_FEE_ACCRUAL', label: 'Commitment fee accrued', level: 'POSITION', effect: 'INCOME', cashflowTypes: [] },
  { code: 'AMORTIZATION', label: 'Discount and premium amortized', level: 'POSITION', effect: 'INCOME', cashflowTypes: [] },
  // Credit facilities the book borrows on, a liability. The event's position is the facility; its
  // movements on file (FACILITY_DRAW, by kind) make these, and the engine makes the opening and accruals.
  { code: 'BORROWING_OPENING', label: 'Opening borrowings', level: 'POSITION', effect: 'BORROWING', cashflowTypes: [] },
  { code: 'BORROWING_DRAW', label: 'Borrowed on a facility', level: 'POSITION', effect: 'BORROWING', cashflowTypes: ['FACILITY_DRAW'] },
  { code: 'BORROWING_REPAYMENT', label: 'Borrowing repaid', level: 'POSITION', effect: 'BORROWING', cashflowTypes: ['FACILITY_REPAYMENT'] },
  { code: 'BORROWING_INTEREST_PAID', label: 'Interest paid on borrowings', level: 'POSITION', effect: 'BORROWING', cashflowTypes: ['FACILITY_INTEREST'] },
  { code: 'BORROWING_FEE_PAID', label: 'Fee paid on a facility', level: 'POSITION', effect: 'BORROWING', cashflowTypes: ['FACILITY_FEE'] },
  { code: 'BORROWING_INTEREST_ACCRUAL', label: 'Interest expense accrued', level: 'POSITION', effect: 'BORROWING', cashflowTypes: [] },
  { code: 'BORROWING_FEE_ACCRUAL', label: 'Unused fee accrued', level: 'POSITION', effect: 'BORROWING', cashflowTypes: [] },
  // Workflows (docs/INVESTMENT_ACCOUNTING.md, "Workflows"). A transfer to another book, or a restructuring
  // into new tranches, at carrying value: the in names the out (CASHFLOW_CARRY) and takes its lots.
  { code: 'TRANSFER_OUT', label: 'Transferred out', level: 'POSITION', effect: 'CARRY_OUT', cashflowTypes: ['TRANSFER_OUT'] },
  { code: 'TRANSFER_IN', label: 'Transferred in', level: 'POSITION', effect: 'CARRY_IN', cashflowTypes: ['TRANSFER_IN'] },
  { code: 'RESTRUCTURE_OUT', label: 'Restructured out', level: 'POSITION', effect: 'CARRY_OUT', cashflowTypes: ['RESTRUCTURE_OUT'] },
  { code: 'RESTRUCTURE_IN', label: 'Restructured into', level: 'POSITION', effect: 'CARRY_IN', cashflowTypes: ['RESTRUCTURE_IN'] },
  // A restructuring at fair value: a sale of the old and purchases of the new, settled through clearing, not cash.
  { code: 'EXCHANGE_SALE', label: 'Exchanged out at fair value', level: 'POSITION', effect: 'SELL', cashflowTypes: ['EXCHANGE_SALE'] },
  { code: 'EXCHANGE_PURCHASE', label: 'Exchanged into at fair value', level: 'POSITION', effect: 'BUY', cashflowTypes: ['EXCHANGE_PURCHASE'] },
  // Made by the engine with a carry: the accrued interest that moves with it.
  { code: 'TRANSFER_INTEREST_OUT', label: 'Accrued interest carried out', level: 'POSITION', effect: 'CARRY_OUT', cashflowTypes: [] },
  { code: 'TRANSFER_INTEREST_IN', label: 'Accrued interest carried in', level: 'POSITION', effect: 'CARRY_IN', cashflowTypes: [] },
  // Interest owed and not received, settled without cash by the Write off interest workflow.
  { code: 'INTEREST_WRITE_OFF', label: 'Interest written off', level: 'POSITION', effect: 'INCOME', cashflowTypes: ['INTEREST_WRITE_OFF'] },
  { code: 'INTEREST_RESERVE', label: 'Interest reserved', level: 'POSITION', effect: 'INCOME', cashflowTypes: ['INTEREST_RESERVE'] },
  { code: 'INTEREST_RESERVE_RELEASE', label: 'Interest reserve released', level: 'POSITION', effect: 'INCOME', cashflowTypes: ['INTEREST_RESERVE_RELEASE'] },
  // Made by the engine on non-accrual: the receivable reversed the day it goes on, and interest received while on.
  { code: 'NON_ACCRUAL_REVERSAL', label: 'Accrued interest reversed on non-accrual', level: 'POSITION', effect: 'INCOME', cashflowTypes: [] },
  { code: 'NON_ACCRUAL_PIK_REVERSAL', label: 'Accrued PIK reversed on non-accrual', level: 'POSITION', effect: 'INCOME', cashflowTypes: [] },
  { code: 'INTEREST_ON_NON_ACCRUAL', label: 'Interest received on non-accrual', level: 'POSITION', effect: 'INCOME', cashflowTypes: [] },
  // An approved cash rec pair: the bank's cash moved from Cash awaiting bank to Cash (docs/CASH_POSTING.md).
  { code: 'CASH_SETTLED', label: 'Cash confirmed by the bank', level: 'GLOBAL', effect: 'CASH_SETTLED', cashflowTypes: [] },
  // Equity (docs/INVESTMENT_ACCOUNTING.md, "Equity investments"). A close is a Purchase and a partial
  // realization a Sale, as for a loan; these are what a shareholding needs beyond them.
  // A cost of the holding with no shares: capitalized into the lots, or expensed when the deal does not close.
  { code: 'TRANSACTION_COST', label: 'Transaction cost capitalized', level: 'POSITION', effect: 'COST_ADJUSTMENT', cashflowTypes: ['TRANSACTION_COST', 'DEAL_COST', 'CAPITALIZED_COST', 'PRICE_ADJUSTMENT_PAID'] },
  { code: 'DEAL_EXPENSE', label: 'Deal cost expensed', level: 'POSITION', effect: 'INCOME', cashflowTypes: ['DEAL_EXPENSE', 'BROKEN_DEAL_COST'] },
  // A distribution that is not income: off the cost of the shares held, and a gain beyond it.
  { code: 'RETURN_OF_CAPITAL', label: 'Return of capital', level: 'POSITION', effect: 'RETURN_OF_CAPITAL', cashflowTypes: ['RETURN_OF_CAPITAL', 'CAPITAL_DISTRIBUTION', 'PRICE_ADJUSTMENT_RECEIVED'] },
  { code: 'REDEMPTION', label: 'Shares redeemed', level: 'POSITION', effect: 'SELL', cashflowTypes: ['SHARE_REDEMPTION', 'SHARE_BUYBACK', 'TENDER_OFFER'] },
  { code: 'WRITE_OFF', label: 'Investment written off', level: 'POSITION', effect: 'WRITE_OFF', cashflowTypes: ['WRITE_OFF', 'WORTHLESS'] },
  // Shares that change with no cost. A stock dividend is a split; a dividend paid in shares at a value is PIK_DIVIDEND.
  { code: 'STOCK_SPLIT', label: 'Stock split', level: 'POSITION', effect: 'SPLIT', cashflowTypes: ['STOCK_SPLIT', 'STOCK_DIVIDEND', 'BONUS_ISSUE'] },
  { code: 'REVERSE_SPLIT', label: 'Reverse stock split', level: 'POSITION', effect: 'REVERSE_SPLIT', cashflowTypes: ['REVERSE_SPLIT', 'SHARE_CONSOLIDATION'] },
  // Dividends: declared (a receivable on a basis that accrues), written off, paid in shares, and tax withheld at source.
  { code: 'DIVIDEND_DECLARED', label: 'Dividend declared', level: 'POSITION', effect: 'DECLARED', cashflowTypes: ['DIVIDEND_DECLARED'] },
  { code: 'DIVIDEND_WRITE_OFF', label: 'Declared dividend written off', level: 'POSITION', effect: 'INCOME', cashflowTypes: ['DIVIDEND_WRITE_OFF'] },
  { code: 'PIK_DIVIDEND', label: 'Dividend paid in shares', level: 'POSITION', effect: 'PIK', cashflowTypes: ['PIK_DIVIDEND', 'DIVIDEND_IN_KIND'] },
  // Preferred equity that accrues by a contract: made by the engine each day in place of the interest accruals.
  { code: 'PREFERRED_DIVIDEND_ACCRUAL', label: 'Preferred dividend accrued', level: 'POSITION', effect: 'INCOME', cashflowTypes: [] },
  { code: 'PREFERRED_PIK_ACCRUAL', label: 'Preferred dividend in kind accrued', level: 'POSITION', effect: 'INCOME', cashflowTypes: [] },
  { code: 'WITHHOLDING_TAX', label: 'Tax withheld on a dividend', level: 'POSITION', effect: 'INCOME', cashflowTypes: ['WITHHOLDING_TAX', 'DIVIDEND_TAX'] },
  // After a sale: escrow released or lost, an earn-out, and a cost of selling.
  { code: 'ESCROW_RELEASE', label: 'Escrow released', level: 'POSITION', effect: 'INCOME', cashflowTypes: ['ESCROW_RELEASE', 'HOLDBACK_RELEASE', 'DEFERRED_CONSIDERATION'] },
  { code: 'ESCROW_WRITE_OFF', label: 'Escrow written off', level: 'POSITION', effect: 'INCOME', cashflowTypes: ['ESCROW_WRITE_OFF', 'ESCROW_CLAIM'] },
  { code: 'EARNOUT', label: 'Earn-out received', level: 'POSITION', effect: 'INCOME', cashflowTypes: ['EARNOUT', 'EARN_OUT', 'CONTINGENT_CONSIDERATION'] },
  { code: 'SALE_COST', label: 'Cost of a sale', level: 'POSITION', effect: 'INCOME', cashflowTypes: ['SALE_COST', 'SELLING_COST'] },
  // One share class converted into another at carrying value: the in names the out and takes its lots, with its own number of shares.
  { code: 'CONVERSION_OUT', label: 'Converted out', level: 'POSITION', effect: 'CARRY_OUT', cashflowTypes: ['CONVERSION_OUT'] },
  { code: 'CONVERSION_IN', label: 'Converted into', level: 'POSITION', effect: 'CARRY_IN', cashflowTypes: ['CONVERSION_IN'] },
  // A warrant or option exercised: its cost carries into the shares received, with the strike paid (the
  // in cash flow's amount; none for a cashless exercise). The shares are held from the exercise.
  { code: 'EXERCISE_OUT', label: 'Exercised', level: 'POSITION', effect: 'CARRY_OUT', cashflowTypes: ['EXERCISE_OUT', 'WARRANT_EXERCISED'] },
  { code: 'EXERCISE_IN', label: 'Shares from an exercise', level: 'POSITION', effect: 'CARRY_IN', cashflowTypes: ['EXERCISE_IN', 'WARRANT_EXERCISE'] },
];

/** The event type an approved cash rec pair is recorded as. */
export const CASH_SETTLED_TYPE = 'CASH_SETTLED';

/** The event type a book's opening borrowings on each facility are brought in by. */
export const BORROWING_OPENING_TYPE = 'BORROWING_OPENING';

/** Event types the engine makes itself, by what they are for. */
export const ENGINE_EVENT_TYPES = { mark: 'MARK', openingMark: 'OPENING_MARK', openingAccrued: 'OPENING_ACCRUED' } as const;

export const STANDARD_ROLES = [
  'CASH', 'INVESTMENT_COST', 'OPENING_BALANCE', 'REALIZED_GAIN', 'INTEREST_INCOME', 'FEE_INCOME', 'DIVIDEND_INCOME', 'PIK_INCOME',
  'INTEREST_RECEIVABLE', 'PIK_RECEIVABLE', 'UNREALIZED_APPRECIATION', 'UNREALIZED_GAIN', 'INVESTMENT_AMORTIZATION', 'AMORTIZATION_INCOME',
  'FEE_RECEIVABLE', 'COMMITMENT_FEE_INCOME', 'DEFERRED_FEE_INCOME', 'FX_REALIZED_GAIN', 'FX_UNREALIZED_GAIN',
  'BORROWINGS', 'BORROWING_INTEREST_PAYABLE', 'INTEREST_EXPENSE', 'UNUSED_FEE_EXPENSE', 'TRANSFER_CLEARING', 'INTEREST_RESERVE',
  'CASH_AWAITING_BANK', 'CASH_DIFFERENCE',
  'DIVIDEND_RECEIVABLE', 'ESCROW_RECEIVABLE', 'PIK_DIVIDEND_INCOME', 'WITHHOLDING_TAX', 'DEAL_EXPENSE',
] as const;

/**
 * The starting chart, in headings and accounts. A heading groups accounts and takes no postings; the
 * trial balance adds each heading up from the accounts under it.
 */
export const STANDARD_ACCOUNTS: Account[] = [
  { code: '1', name: 'Assets', type: 'ASSET', parent: null, isControl: false, isHeader: true },
  { code: '10', name: 'Cash and cash equivalents', type: 'ASSET', parent: '1', isControl: false, isHeader: true },
  { code: '1000', name: 'Cash', type: 'ASSET', parent: '10', isControl: false, isHeader: false },
  { code: '1010', name: 'Cash awaiting bank confirmation', type: 'ASSET', parent: '10', isControl: true, isHeader: false },
  { code: '11', name: 'Receivables', type: 'ASSET', parent: '1', isControl: false, isHeader: true },
  { code: '1100', name: 'Interest receivable', type: 'ASSET', parent: '11', isControl: true, isHeader: false },
  { code: '1105', name: 'Reserve for uncollectible interest', type: 'ASSET', parent: '11', isControl: true, isHeader: false },
  { code: '1120', name: 'Fee receivable', type: 'ASSET', parent: '11', isControl: true, isHeader: false },
  { code: '1130', name: 'Dividends receivable', type: 'ASSET', parent: '11', isControl: true, isHeader: false },
  { code: '1140', name: 'Escrow and deferred sale proceeds receivable', type: 'ASSET', parent: '11', isControl: true, isHeader: false },
  { code: '1150', name: 'PIK interest receivable', type: 'ASSET', parent: '11', isControl: true, isHeader: false },
  { code: '1190', name: 'Transfers and exchanges clearing', type: 'ASSET', parent: '11', isControl: false, isHeader: false },
  { code: '12', name: 'Investments', type: 'ASSET', parent: '1', isControl: false, isHeader: true },
  { code: '1200', name: 'Investments at cost', type: 'ASSET', parent: '12', isControl: true, isHeader: false },
  { code: '1210', name: 'Accumulated amortization of discount and premium', type: 'ASSET', parent: '12', isControl: true, isHeader: false },
  { code: '1300', name: 'Unrealized appreciation on investments', type: 'ASSET', parent: '12', isControl: true, isHeader: false },
  { code: '2', name: 'Liabilities', type: 'LIABILITY', parent: null, isControl: false, isHeader: true },
  { code: '2000', name: 'Payable for investments purchased', type: 'LIABILITY', parent: '2', isControl: false, isHeader: false },
  { code: '2100', name: 'Accrued expenses', type: 'LIABILITY', parent: '2', isControl: false, isHeader: false },
  { code: '2150', name: 'Deferred fee income', type: 'LIABILITY', parent: '2', isControl: true, isHeader: false },
  { code: '2200', name: 'Borrowings under credit facilities', type: 'LIABILITY', parent: '2', isControl: true, isHeader: false },
  { code: '2210', name: 'Interest and fees payable on borrowings', type: 'LIABILITY', parent: '2', isControl: true, isHeader: false },
  { code: '3', name: 'Net assets', type: 'EQUITY', parent: null, isControl: false, isHeader: true },
  { code: '3000', name: 'Opening balance equity', type: 'EQUITY', parent: '3', isControl: false, isHeader: false },
  { code: '4', name: 'Investment income', type: 'INCOME', parent: null, isControl: false, isHeader: true },
  { code: '40', name: 'Interest income', type: 'INCOME', parent: '4', isControl: false, isHeader: true },
  { code: '4000', name: 'Interest income', type: 'INCOME', parent: '40', isControl: false, isHeader: false },
  { code: '4050', name: 'Accretion of discount and amortization of premium', type: 'INCOME', parent: '40', isControl: false, isHeader: false },
  { code: '4300', name: 'PIK income', type: 'INCOME', parent: '40', isControl: false, isHeader: false },
  { code: '41', name: 'Fee and dividend income', type: 'INCOME', parent: '4', isControl: false, isHeader: true },
  { code: '4100', name: 'Fee income', type: 'INCOME', parent: '41', isControl: false, isHeader: false },
  { code: '4110', name: 'Commitment fee income', type: 'INCOME', parent: '41', isControl: false, isHeader: false },
  { code: '4200', name: 'Dividend income', type: 'INCOME', parent: '41', isControl: false, isHeader: false },
  { code: '4210', name: 'Dividend income paid in kind', type: 'INCOME', parent: '41', isControl: false, isHeader: false },
  { code: '45', name: 'Net realized and unrealized gain (loss)', type: 'INCOME', parent: null, isControl: false, isHeader: true },
  { code: '4500', name: 'Realized gain (loss) on investments', type: 'INCOME', parent: '45', isControl: false, isHeader: false },
  { code: '4510', name: 'Realized foreign exchange gain (loss)', type: 'INCOME', parent: '45', isControl: false, isHeader: false },
  { code: '4600', name: 'Net change in unrealized appreciation', type: 'INCOME', parent: '45', isControl: false, isHeader: false },
  { code: '4610', name: 'Net change in unrealized foreign exchange gain (loss)', type: 'INCOME', parent: '45', isControl: false, isHeader: false },
  { code: '5', name: 'Expenses', type: 'EXPENSE', parent: null, isControl: false, isHeader: true },
  { code: '5000', name: 'Fund expenses', type: 'EXPENSE', parent: '5', isControl: false, isHeader: false },
  { code: '5100', name: 'Interest expense on borrowings', type: 'EXPENSE', parent: '5', isControl: false, isHeader: false },
  { code: '5110', name: 'Unused fees on credit facilities', type: 'EXPENSE', parent: '5', isControl: false, isHeader: false },
  { code: '5600', name: 'Bank and cash differences', type: 'EXPENSE', parent: '5', isControl: false, isHeader: false },
  { code: '5700', name: 'Tax withheld on investment income', type: 'EXPENSE', parent: '5', isControl: false, isHeader: false },
  { code: '5710', name: 'Deal and transaction costs', type: 'EXPENSE', parent: '5', isControl: false, isHeader: false },
];

/**
 * The NAV chart line each shared account reports on in the fund's statements (the UPDATE at the foot
 * of supabase/seed/accounting_standard.sql; accounting-setup.test.ts checks the two agree).
 */
export const STANDARD_STATEMENT_LINES: Record<string, string> = {
  '1000': 'NAV_BS_CASH',
  '1010': 'NAV_BS_CASH',
  '1100': 'NAV_BS_RECEIVABLE',
  '1105': 'NAV_BS_RECEIVABLE',
  '1120': 'NAV_BS_RECEIVABLE',
  '1130': 'NAV_BS_RECEIVABLE',
  '1140': 'NAV_BS_RECEIVABLE',
  '1150': 'NAV_BS_RECEIVABLE',
  '1190': 'NAV_BS_OTHER_ASSETS',
  '1195': 'NAV_BS_OTHER_ASSETS',
  '1200': 'NAV_BS_INVESTMENTS',
  '1210': 'NAV_BS_INVESTMENTS',
  '1250': 'NAV_BS_INVESTMENTS',
  '1260': 'NAV_BS_INVESTMENTS',
  '1300': 'NAV_BS_INVESTMENTS',
  '1400': 'NAV_BS_SUBSCRIPTIONS_RECEIVABLE',
  '1450': 'NAV_BS_OTHER_ASSETS',
  '2000': 'NAV_BS_PAYABLE_PURCHASED',
  '2100': 'NAV_BS_ACCRUED_EXPENSES',
  '2150': 'NAV_BS_OTHER_LIABILITIES',
  '2200': 'NAV_BS_FACILITY',
  '2210': 'NAV_BS_INTEREST_PAYABLE',
  '2300': 'NAV_BS_ACCRUED_FEE',
  '2350': 'NAV_BS_ACCRUED_PERF',
  '2400': 'NAV_BS_DISTRIBUTION_PAYABLE',
  '2450': 'NAV_BS_OTHER_LIABILITIES',
  '3000': 'NAV_BS_CONTRIBUTIONS',
  '3100': 'NAV_BS_CONTRIBUTIONS',
  '3200': 'NAV_BS_DISTRIBUTIONS',
  '3300': 'NAV_BS_ACCUMULATED',
  '3400': 'NAV_BS_CONTRIBUTIONS',
  '4000': 'NAV_OP_CASH_INTEREST',
  '4050': 'NAV_OP_CASH_INTEREST',
  '4100': 'NAV_OP_FEE_INCOME',
  '4110': 'NAV_OP_FEE_INCOME',
  '4200': 'NAV_OP_CASH_INTEREST',
  '4210': 'NAV_OP_PIK',
  '4300': 'NAV_OP_PIK',
  '4400': 'NAV_OP_FEE_INCOME',
  '4500': 'NAV_OP_REALIZED',
  '4510': 'NAV_OP_REALIZED_OTHER',
  '4600': 'NAV_OP_UNREALIZED',
  '4610': 'NAV_OP_UNREALIZED_OTHER',
  '4650': 'NAV_OP_UNREALIZED',
  '4700': 'NAV_OP_FEE_INCOME',
  '5000': 'NAV_OP_OTHER',
  '5100': 'NAV_OP_FACILITY_INTEREST',
  '5110': 'NAV_OP_FACILITY_INTEREST',
  '5200': 'NAV_OP_MGMT_FEE',
  '5300': 'NAV_OP_PROFESSIONAL',
  '5310': 'NAV_OP_PROFESSIONAL',
  '5400': 'NAV_OP_INCENTIVE_FEE',
  '5500': 'NAV_OP_OTHER',
  '5600': 'NAV_OP_OTHER',
  '5700': 'NAV_OP_OTHER',
  '5710': 'NAV_OP_OTHER',
};

export const STANDARD_ACCOUNT_MAP: AccountMapRow[] = [
  ['CASH', '1000'], ['INVESTMENT_COST', '1200'], ['OPENING_BALANCE', '3000'], ['INTEREST_INCOME', '4000'],
  ['FEE_INCOME', '4100'], ['DIVIDEND_INCOME', '4200'], ['PIK_INCOME', '4300'], ['REALIZED_GAIN', '4500'],
  ['INTEREST_RECEIVABLE', '1100'], ['PIK_RECEIVABLE', '1150'], ['UNREALIZED_APPRECIATION', '1300'], ['UNREALIZED_GAIN', '4600'],
  ['INVESTMENT_AMORTIZATION', '1210'], ['AMORTIZATION_INCOME', '4050'], ['FEE_RECEIVABLE', '1120'], ['COMMITMENT_FEE_INCOME', '4110'],
  ['DEFERRED_FEE_INCOME', '2150'], ['FX_REALIZED_GAIN', '4510'], ['FX_UNREALIZED_GAIN', '4610'],
  ['BORROWINGS', '2200'], ['BORROWING_INTEREST_PAYABLE', '2210'], ['INTEREST_EXPENSE', '5100'], ['UNUSED_FEE_EXPENSE', '5110'],
  ['TRANSFER_CLEARING', '1190'], ['INTEREST_RESERVE', '1105'], ['CASH_AWAITING_BANK', '1010'], ['CASH_DIFFERENCE', '5600'],
  ['DIVIDEND_RECEIVABLE', '1130'], ['ESCROW_RECEIVABLE', '1140'], ['PIK_DIVIDEND_INCOME', '4210'], ['WITHHOLDING_TAX', '5700'], ['DEAL_EXPENSE', '5710'],
].map(([role, account]) => ({ basis: null, bookId: null, role, account }));

const rule = (eventType: string, lineNo: number, side: 'DEBIT' | 'CREDIT', role: string, amountKey: string, cause: string, basis: string | null = null): PostingRule =>
  ({ eventType, basis, lineNo, role, side, amountKey, cause });

export const STANDARD_POSTING_RULES: PostingRule[] = [
  rule('OPENING', 1, 'DEBIT', 'INVESTMENT_COST', 'COST', 'OPENING'),
  rule('OPENING', 2, 'CREDIT', 'OPENING_BALANCE', 'COST', 'OPENING'),
  rule('BUY', 1, 'DEBIT', 'INVESTMENT_COST', 'COST', 'PURCHASE'),
  rule('BUY', 2, 'CREDIT', 'CASH', 'COST', 'PURCHASE'),
  rule('SELL', 1, 'DEBIT', 'CASH', 'PROCEEDS', 'SALE'),
  rule('SELL', 2, 'CREDIT', 'INVESTMENT_COST', 'COST_RELIEVED', 'SALE'),
  rule('SELL', 3, 'CREDIT', 'REALIZED_GAIN', 'GAIN', 'REALIZED_GAIN'),
  rule('PAYDOWN', 1, 'DEBIT', 'CASH', 'PROCEEDS', 'PAYDOWN'),
  rule('PAYDOWN', 2, 'CREDIT', 'INVESTMENT_COST', 'COST_RELIEVED', 'PAYDOWN'),
  rule('PAYDOWN', 3, 'CREDIT', 'REALIZED_GAIN', 'GAIN', 'REALIZED_GAIN'),
  rule('INTEREST', 1, 'DEBIT', 'CASH', 'INCOME', 'INTEREST_INCOME'),
  rule('INTEREST', 2, 'CREDIT', 'INTEREST_INCOME', 'INCOME', 'INTEREST_INCOME'),
  rule('FEE', 1, 'DEBIT', 'CASH', 'INCOME', 'FEE_INCOME'),
  rule('FEE', 2, 'CREDIT', 'FEE_INCOME', 'INCOME', 'FEE_INCOME'),
  rule('DIVIDEND', 1, 'DEBIT', 'CASH', 'INCOME', 'DIVIDEND_INCOME'),
  rule('DIVIDEND', 2, 'CREDIT', 'DIVIDEND_INCOME', 'INCOME', 'DIVIDEND_INCOME'),
  rule('COMMITMENT_FEE', 1, 'DEBIT', 'CASH', 'INCOME', 'COMMITMENT_FEE_INCOME'),
  rule('COMMITMENT_FEE', 2, 'CREDIT', 'COMMITMENT_FEE_INCOME', 'INCOME', 'COMMITMENT_FEE_INCOME'),
  // Up-front and exit fees other than OID are fee income when received on a cash basis.
  rule('UPFRONT_FEE', 1, 'DEBIT', 'CASH', 'INCOME', 'UPFRONT_FEE'),
  rule('UPFRONT_FEE', 2, 'CREDIT', 'FEE_INCOME', 'INCOME', 'UPFRONT_FEE'),
  // OID is deferred on every basis; the engine takes it into the lots' cost, like a discount to the price.
  rule('OID', 1, 'DEBIT', 'CASH', 'INCOME', 'OID'),
  rule('OID', 2, 'CREDIT', 'DEFERRED_FEE_INCOME', 'INCOME', 'OID'),
  rule('EXIT_FEE', 1, 'DEBIT', 'CASH', 'INCOME', 'EXIT_FEE'),
  rule('EXIT_FEE', 2, 'CREDIT', 'FEE_INCOME', 'INCOME', 'EXIT_FEE'),
  // Loan-funded interest adds face and cost like a draw; on a cash basis the interest is income when the draw pays it.
  rule('LOAN_FUNDED_INTEREST', 1, 'DEBIT', 'INVESTMENT_COST', 'COST', 'LOAN_FUNDED_INTEREST'),
  rule('LOAN_FUNDED_INTEREST', 2, 'CREDIT', 'INTEREST_INCOME', 'COST', 'INTEREST_INCOME'),
  // Accrued interest bought or sold: on cash, less (or more) interest income; GAAP keeps it in the receivable.
  rule('INTEREST_BOUGHT', 1, 'DEBIT', 'INTEREST_INCOME', 'AMOUNT', 'INTEREST_PURCHASED'),
  rule('INTEREST_BOUGHT', 2, 'CREDIT', 'CASH', 'AMOUNT', 'INTEREST_PURCHASED'),
  rule('INTEREST_SOLD', 1, 'DEBIT', 'CASH', 'AMOUNT', 'INTEREST_SOLD'),
  rule('INTEREST_SOLD', 2, 'CREDIT', 'INTEREST_INCOME', 'AMOUNT', 'INTEREST_SOLD'),
  // GAAP accrues. Interest and PIK are income as they accrue; cash received and PIK capitalized settle
  // the receivable. A basis's own rows replace the shared rows for that event type.
  rule('PIK', 1, 'DEBIT', 'INVESTMENT_COST', 'INCOME', 'PIK_CAPITALIZED', 'GAAP'),
  rule('PIK', 2, 'CREDIT', 'PIK_RECEIVABLE', 'INCOME', 'PIK_CAPITALIZED', 'GAAP'),
  rule('INTEREST', 1, 'DEBIT', 'CASH', 'INCOME', 'INTEREST_RECEIVED', 'GAAP'),
  rule('INTEREST', 2, 'CREDIT', 'INTEREST_RECEIVABLE', 'INCOME', 'INTEREST_RECEIVED', 'GAAP'),
  rule('INTEREST_BOUGHT', 1, 'DEBIT', 'INTEREST_RECEIVABLE', 'AMOUNT', 'INTEREST_PURCHASED', 'GAAP'),
  rule('INTEREST_BOUGHT', 2, 'CREDIT', 'CASH', 'AMOUNT', 'INTEREST_PURCHASED', 'GAAP'),
  rule('INTEREST_SOLD', 1, 'DEBIT', 'CASH', 'AMOUNT', 'INTEREST_SOLD', 'GAAP'),
  rule('INTEREST_SOLD', 2, 'CREDIT', 'INTEREST_RECEIVABLE', 'AMOUNT', 'INTEREST_SOLD', 'GAAP'),
  rule('INTEREST_ACCRUAL', 1, 'DEBIT', 'INTEREST_RECEIVABLE', 'INCOME', 'INTEREST_INCOME', 'GAAP'),
  rule('INTEREST_ACCRUAL', 2, 'CREDIT', 'INTEREST_INCOME', 'INCOME', 'INTEREST_INCOME', 'GAAP'),
  rule('PIK_ACCRUAL', 1, 'DEBIT', 'PIK_RECEIVABLE', 'INCOME', 'PIK_INCOME', 'GAAP'),
  rule('PIK_ACCRUAL', 2, 'CREDIT', 'PIK_INCOME', 'INCOME', 'PIK_INCOME', 'GAAP'),
  rule('OPENING_ACCRUED', 1, 'DEBIT', 'INTEREST_RECEIVABLE', 'INCOME', 'OPENING', 'GAAP'),
  rule('OPENING_ACCRUED', 2, 'CREDIT', 'OPENING_BALANCE', 'INCOME', 'OPENING', 'GAAP'),
  // A mark posts the change in unrealized, which may be either sign.
  rule('MARK', 1, 'DEBIT', 'UNREALIZED_APPRECIATION', 'UNREALIZED', 'UNREALIZED', 'GAAP'),
  rule('MARK', 2, 'CREDIT', 'UNREALIZED_GAIN', 'UNREALIZED', 'UNREALIZED', 'GAAP'),
  rule('OPENING_MARK', 1, 'DEBIT', 'UNREALIZED_APPRECIATION', 'UNREALIZED', 'OPENING', 'GAAP'),
  rule('OPENING_MARK', 2, 'CREDIT', 'OPENING_BALANCE', 'UNREALIZED', 'OPENING', 'GAAP'),
  // A sale or paydown on GAAP also reverses the unrealized on what it relieves.
  rule('SELL', 1, 'DEBIT', 'CASH', 'PROCEEDS', 'SALE', 'GAAP'),
  rule('SELL', 2, 'CREDIT', 'INVESTMENT_COST', 'COST_RELIEVED', 'SALE', 'GAAP'),
  rule('SELL', 3, 'CREDIT', 'REALIZED_GAIN', 'GAIN', 'REALIZED_GAIN', 'GAAP'),
  rule('SELL', 4, 'DEBIT', 'UNREALIZED_GAIN', 'UNREALIZED_REVERSAL', 'UNREALIZED_REVERSED', 'GAAP'),
  rule('SELL', 5, 'CREDIT', 'UNREALIZED_APPRECIATION', 'UNREALIZED_REVERSAL', 'UNREALIZED_REVERSED', 'GAAP'),
  // Relief takes the amortization on what is relieved with its cost; the gain is over amortized cost.
  rule('SELL', 6, 'CREDIT', 'INVESTMENT_AMORTIZATION', 'AMORTIZATION_RELIEVED', 'SALE', 'GAAP'),
  // Proceeds a sale leaves in escrow are a receivable and part of its gain; Cash takes them when they come in.
  rule('SELL', 7, 'DEBIT', 'ESCROW_RECEIVABLE', 'DEFERRED_PROCEEDS', 'SALE_PROCEEDS_DEFERRED', 'GAAP'),
  rule('PAYDOWN', 1, 'DEBIT', 'CASH', 'PROCEEDS', 'PAYDOWN', 'GAAP'),
  rule('PAYDOWN', 2, 'CREDIT', 'INVESTMENT_COST', 'COST_RELIEVED', 'PAYDOWN', 'GAAP'),
  rule('PAYDOWN', 3, 'CREDIT', 'REALIZED_GAIN', 'GAIN', 'REALIZED_GAIN', 'GAAP'),
  rule('PAYDOWN', 4, 'DEBIT', 'UNREALIZED_GAIN', 'UNREALIZED_REVERSAL', 'UNREALIZED_REVERSED', 'GAAP'),
  rule('PAYDOWN', 5, 'CREDIT', 'UNREALIZED_APPRECIATION', 'UNREALIZED_REVERSAL', 'UNREALIZED_REVERSED', 'GAAP'),
  rule('PAYDOWN', 6, 'CREDIT', 'INVESTMENT_AMORTIZATION', 'AMORTIZATION_RELIEVED', 'PAYDOWN', 'GAAP'),
  // Each day's discount accreted (or premium amortized), in the day's accrual entry.
  rule('AMORTIZATION', 1, 'DEBIT', 'INVESTMENT_AMORTIZATION', 'AMORTIZATION', 'AMORTIZATION', 'GAAP'),
  rule('AMORTIZATION', 2, 'CREDIT', 'AMORTIZATION_INCOME', 'AMORTIZATION', 'AMORTIZATION', 'GAAP'),
  // The unfunded fee accrues on the undrawn each day; a commitment fee received settles it.
  rule('COMMITMENT_FEE', 1, 'DEBIT', 'CASH', 'INCOME', 'COMMITMENT_FEE_RECEIVED', 'GAAP'),
  rule('COMMITMENT_FEE', 2, 'CREDIT', 'FEE_RECEIVABLE', 'INCOME', 'COMMITMENT_FEE_RECEIVED', 'GAAP'),
  rule('COMMITMENT_FEE_ACCRUAL', 1, 'DEBIT', 'FEE_RECEIVABLE', 'INCOME', 'COMMITMENT_FEE_INCOME', 'GAAP'),
  rule('COMMITMENT_FEE_ACCRUAL', 2, 'CREDIT', 'COMMITMENT_FEE_INCOME', 'INCOME', 'COMMITMENT_FEE_INCOME', 'GAAP'),
  // Loan-funded interest settles the interest receivable with new face, as PIK settles the PIK receivable.
  rule('LOAN_FUNDED_INTEREST', 1, 'DEBIT', 'INVESTMENT_COST', 'COST', 'LOAN_FUNDED_INTEREST', 'GAAP'),
  rule('LOAN_FUNDED_INTEREST', 2, 'CREDIT', 'INTEREST_RECEIVABLE', 'COST', 'INTEREST_RECEIVED', 'GAAP'),
  // GAAP defers an up-front fee; the engine takes it into the lots' cost, so it accretes over the life.
  rule('UPFRONT_FEE', 1, 'DEBIT', 'CASH', 'INCOME', 'UPFRONT_FEE', 'GAAP'),
  rule('UPFRONT_FEE', 2, 'CREDIT', 'DEFERRED_FEE_INCOME', 'INCOME', 'UPFRONT_FEE', 'GAAP'),
  // Borrowings. A draw adds to the liability and a repayment takes it off on every basis; the opening
  // brings it in against opening equity. A cash basis expenses interest and fees when paid.
  rule('BORROWING_OPENING', 1, 'DEBIT', 'OPENING_BALANCE', 'AMOUNT', 'OPENING'),
  rule('BORROWING_OPENING', 2, 'CREDIT', 'BORROWINGS', 'AMOUNT', 'OPENING'),
  rule('BORROWING_DRAW', 1, 'DEBIT', 'CASH', 'AMOUNT', 'BORROWED'),
  rule('BORROWING_DRAW', 2, 'CREDIT', 'BORROWINGS', 'AMOUNT', 'BORROWED'),
  rule('BORROWING_REPAYMENT', 1, 'DEBIT', 'BORROWINGS', 'AMOUNT', 'BORROWING_REPAID'),
  rule('BORROWING_REPAYMENT', 2, 'CREDIT', 'CASH', 'AMOUNT', 'BORROWING_REPAID'),
  rule('BORROWING_INTEREST_PAID', 1, 'DEBIT', 'INTEREST_EXPENSE', 'AMOUNT', 'INTEREST_EXPENSE'),
  rule('BORROWING_INTEREST_PAID', 2, 'CREDIT', 'CASH', 'AMOUNT', 'INTEREST_EXPENSE'),
  rule('BORROWING_FEE_PAID', 1, 'DEBIT', 'UNUSED_FEE_EXPENSE', 'AMOUNT', 'UNUSED_FEE_EXPENSE'),
  rule('BORROWING_FEE_PAID', 2, 'CREDIT', 'CASH', 'AMOUNT', 'UNUSED_FEE_EXPENSE'),
  // GAAP accrues interest and the unused fee as expense each day into one payable, which payments settle.
  rule('BORROWING_INTEREST_ACCRUAL', 1, 'DEBIT', 'INTEREST_EXPENSE', 'AMOUNT', 'INTEREST_EXPENSE', 'GAAP'),
  rule('BORROWING_INTEREST_ACCRUAL', 2, 'CREDIT', 'BORROWING_INTEREST_PAYABLE', 'AMOUNT', 'INTEREST_EXPENSE', 'GAAP'),
  rule('BORROWING_FEE_ACCRUAL', 1, 'DEBIT', 'UNUSED_FEE_EXPENSE', 'AMOUNT', 'UNUSED_FEE_EXPENSE', 'GAAP'),
  rule('BORROWING_FEE_ACCRUAL', 2, 'CREDIT', 'BORROWING_INTEREST_PAYABLE', 'AMOUNT', 'UNUSED_FEE_EXPENSE', 'GAAP'),
  rule('BORROWING_INTEREST_PAID', 1, 'DEBIT', 'BORROWING_INTEREST_PAYABLE', 'AMOUNT', 'INTEREST_PAID', 'GAAP'),
  rule('BORROWING_INTEREST_PAID', 2, 'CREDIT', 'CASH', 'AMOUNT', 'INTEREST_PAID', 'GAAP'),
  rule('BORROWING_FEE_PAID', 1, 'DEBIT', 'BORROWING_INTEREST_PAYABLE', 'AMOUNT', 'FEE_PAID', 'GAAP'),
  rule('BORROWING_FEE_PAID', 2, 'CREDIT', 'CASH', 'AMOUNT', 'FEE_PAID', 'GAAP'),
  // A carry at carrying value, on every basis: out of cost, amortization and unrealized into clearing, and
  // back out of clearing into the same on the in side. Lines that come to nothing (a cash basis has no
  // amortization or unrealized) are left out.
  ...['TRANSFER_OUT', 'RESTRUCTURE_OUT', 'CONVERSION_OUT', 'EXERCISE_OUT'].flatMap((code) => [
    rule(code, 1, 'DEBIT', 'TRANSFER_CLEARING', 'PROCEEDS', 'TRANSFER_OUT'),
    rule(code, 2, 'CREDIT', 'INVESTMENT_COST', 'COST_RELIEVED', 'TRANSFER_OUT'),
    rule(code, 3, 'CREDIT', 'INVESTMENT_AMORTIZATION', 'AMORTIZATION_RELIEVED', 'TRANSFER_OUT'),
    rule(code, 4, 'CREDIT', 'UNREALIZED_APPRECIATION', 'UNREALIZED_REVERSAL', 'TRANSFER_OUT'),
  ]),
  ...['TRANSFER_IN', 'RESTRUCTURE_IN', 'CONVERSION_IN', 'EXERCISE_IN'].flatMap((code) => [
    rule(code, 1, 'DEBIT', 'INVESTMENT_COST', 'COST', 'TRANSFER_IN'),
    rule(code, 2, 'DEBIT', 'INVESTMENT_AMORTIZATION', 'AMORTIZATION', 'TRANSFER_IN'),
    rule(code, 3, 'DEBIT', 'UNREALIZED_APPRECIATION', 'UNREALIZED', 'TRANSFER_IN'),
    rule(code, 4, 'CREDIT', 'TRANSFER_CLEARING', 'PROCEEDS', 'TRANSFER_IN'),
  ]),
  // Interest written off comes out of income and the receivable; reserved, out of income into a reserve held
  // against the receivable, and released back. Only a basis that accrues has a receivable to settle.
  rule('INTEREST_WRITE_OFF', 1, 'DEBIT', 'INTEREST_INCOME', 'INCOME', 'INTEREST_WRITTEN_OFF', 'GAAP'),
  rule('INTEREST_WRITE_OFF', 2, 'CREDIT', 'INTEREST_RECEIVABLE', 'INCOME', 'INTEREST_WRITTEN_OFF', 'GAAP'),
  rule('INTEREST_RESERVE', 1, 'DEBIT', 'INTEREST_INCOME', 'INCOME', 'INTEREST_RESERVED', 'GAAP'),
  rule('INTEREST_RESERVE', 2, 'CREDIT', 'INTEREST_RESERVE', 'INCOME', 'INTEREST_RESERVED', 'GAAP'),
  rule('INTEREST_RESERVE_RELEASE', 1, 'DEBIT', 'INTEREST_RESERVE', 'INCOME', 'RESERVE_RELEASED', 'GAAP'),
  rule('INTEREST_RESERVE_RELEASE', 2, 'CREDIT', 'INTEREST_INCOME', 'INCOME', 'RESERVE_RELEASED', 'GAAP'),
  // Non-accrual: what is accrued and not received is reversed out of income the day it goes on, and interest
  // received while on is income when it comes in.
  rule('NON_ACCRUAL_REVERSAL', 1, 'DEBIT', 'INTEREST_INCOME', 'INCOME', 'NON_ACCRUAL_REVERSED', 'GAAP'),
  rule('NON_ACCRUAL_REVERSAL', 2, 'CREDIT', 'INTEREST_RECEIVABLE', 'INCOME', 'NON_ACCRUAL_REVERSED', 'GAAP'),
  rule('NON_ACCRUAL_PIK_REVERSAL', 1, 'DEBIT', 'PIK_INCOME', 'INCOME', 'PIK_NON_ACCRUAL_REVERSED', 'GAAP'),
  rule('NON_ACCRUAL_PIK_REVERSAL', 2, 'CREDIT', 'PIK_RECEIVABLE', 'INCOME', 'PIK_NON_ACCRUAL_REVERSED', 'GAAP'),
  rule('INTEREST_ON_NON_ACCRUAL', 1, 'DEBIT', 'CASH', 'INCOME', 'INTEREST_ON_NON_ACCRUAL', 'GAAP'),
  rule('INTEREST_ON_NON_ACCRUAL', 2, 'CREDIT', 'INTEREST_INCOME', 'INCOME', 'INTEREST_ON_NON_ACCRUAL', 'GAAP'),
  // An approved cash rec pair: what the bank paid into Cash, what its cash flows expected out of Cash awaiting bank, and the difference.
  rule('CASH_SETTLED', 1, 'DEBIT', 'CASH', 'BANK', 'BANK_CONFIRMED'),
  rule('CASH_SETTLED', 2, 'CREDIT', 'CASH_AWAITING_BANK', 'EXPECTED', 'BANK_CONFIRMED'),
  rule('CASH_SETTLED', 3, 'DEBIT', 'CASH_DIFFERENCE', 'DIFFERENCE', 'BANK_DIFFERENCE'),
  rule('TRANSFER_INTEREST_OUT', 1, 'DEBIT', 'TRANSFER_CLEARING', 'AMOUNT', 'TRANSFER_OUT'),
  rule('TRANSFER_INTEREST_OUT', 2, 'CREDIT', 'INTEREST_RECEIVABLE', 'AMOUNT', 'TRANSFER_OUT'),
  rule('TRANSFER_INTEREST_IN', 1, 'DEBIT', 'INTEREST_RECEIVABLE', 'AMOUNT', 'TRANSFER_IN'),
  rule('TRANSFER_INTEREST_IN', 2, 'CREDIT', 'TRANSFER_CLEARING', 'AMOUNT', 'TRANSFER_IN'),
  // A restructuring at fair value: a sale and purchases as usual, settled through clearing.
  rule('EXCHANGE_SALE', 1, 'DEBIT', 'TRANSFER_CLEARING', 'PROCEEDS', 'SALE'),
  rule('EXCHANGE_SALE', 2, 'CREDIT', 'INVESTMENT_COST', 'COST_RELIEVED', 'SALE'),
  rule('EXCHANGE_SALE', 3, 'CREDIT', 'REALIZED_GAIN', 'GAIN', 'REALIZED_GAIN'),
  rule('EXCHANGE_SALE', 1, 'DEBIT', 'TRANSFER_CLEARING', 'PROCEEDS', 'SALE', 'GAAP'),
  rule('EXCHANGE_SALE', 2, 'CREDIT', 'INVESTMENT_COST', 'COST_RELIEVED', 'SALE', 'GAAP'),
  rule('EXCHANGE_SALE', 3, 'CREDIT', 'REALIZED_GAIN', 'GAIN', 'REALIZED_GAIN', 'GAAP'),
  rule('EXCHANGE_SALE', 4, 'DEBIT', 'UNREALIZED_GAIN', 'UNREALIZED_REVERSAL', 'UNREALIZED_REVERSED', 'GAAP'),
  rule('EXCHANGE_SALE', 5, 'CREDIT', 'UNREALIZED_APPRECIATION', 'UNREALIZED_REVERSAL', 'UNREALIZED_REVERSED', 'GAAP'),
  rule('EXCHANGE_SALE', 6, 'CREDIT', 'INVESTMENT_AMORTIZATION', 'AMORTIZATION_RELIEVED', 'SALE', 'GAAP'),
  rule('EXCHANGE_PURCHASE', 1, 'DEBIT', 'INVESTMENT_COST', 'COST', 'PURCHASE'),
  rule('EXCHANGE_PURCHASE', 2, 'CREDIT', 'TRANSFER_CLEARING', 'COST', 'PURCHASE'),
  // Equity. A cost of the holding goes into the lots' cost; one of a deal that did not close is an expense.
  rule('TRANSACTION_COST', 1, 'DEBIT', 'INVESTMENT_COST', 'COST', 'COST_CAPITALIZED'),
  rule('TRANSACTION_COST', 2, 'CREDIT', 'CASH', 'COST', 'COST_CAPITALIZED'),
  rule('DEAL_EXPENSE', 1, 'DEBIT', 'DEAL_EXPENSE', 'INCOME', 'DEAL_EXPENSE'),
  rule('DEAL_EXPENSE', 2, 'CREDIT', 'CASH', 'INCOME', 'DEAL_EXPENSE'),
  // A return of capital comes off cost, on every basis; what a lot receives beyond its cost is a gain.
  rule('RETURN_OF_CAPITAL', 1, 'DEBIT', 'CASH', 'PROCEEDS', 'RETURN_OF_CAPITAL'),
  rule('RETURN_OF_CAPITAL', 2, 'CREDIT', 'INVESTMENT_COST', 'COST_RELIEVED', 'RETURN_OF_CAPITAL'),
  rule('RETURN_OF_CAPITAL', 3, 'CREDIT', 'REALIZED_GAIN', 'GAIN', 'REALIZED_GAIN'),
  // A redemption is a sale to the issuer; a write-off a sale for what is received, usually nothing.
  ...([['REDEMPTION', 'SALE'], ['WRITE_OFF', 'WRITTEN_OFF']] as const).flatMap(([code, cause]) => [
    rule(code, 1, 'DEBIT', 'CASH', 'PROCEEDS', cause),
    rule(code, 2, 'CREDIT', 'INVESTMENT_COST', 'COST_RELIEVED', cause),
    rule(code, 3, 'CREDIT', 'REALIZED_GAIN', 'GAIN', 'REALIZED_GAIN'),
    rule(code, 1, 'DEBIT', 'CASH', 'PROCEEDS', cause, 'GAAP'),
    rule(code, 2, 'CREDIT', 'INVESTMENT_COST', 'COST_RELIEVED', cause, 'GAAP'),
    rule(code, 3, 'CREDIT', 'REALIZED_GAIN', 'GAIN', 'REALIZED_GAIN', 'GAAP'),
    rule(code, 4, 'DEBIT', 'UNREALIZED_GAIN', 'UNREALIZED_REVERSAL', 'UNREALIZED_REVERSED', 'GAAP'),
    rule(code, 5, 'CREDIT', 'UNREALIZED_APPRECIATION', 'UNREALIZED_REVERSAL', 'UNREALIZED_REVERSED', 'GAAP'),
    rule(code, 6, 'CREDIT', 'INVESTMENT_AMORTIZATION', 'AMORTIZATION_RELIEVED', cause, 'GAAP'),
    rule(code, 7, 'DEBIT', 'ESCROW_RECEIVABLE', 'DEFERRED_PROCEEDS', 'SALE_PROCEEDS_DEFERRED', 'GAAP'),
  ]),
  // GAAP takes a dividend as income when it is declared; the cash, and tax withheld from it, settle the
  // receivable first, and whatever was not declared is income then. Cash takes it all when received.
  rule('DIVIDEND_DECLARED', 1, 'DEBIT', 'DIVIDEND_RECEIVABLE', 'INCOME', 'DIVIDEND_INCOME', 'GAAP'),
  rule('DIVIDEND_DECLARED', 2, 'CREDIT', 'DIVIDEND_INCOME', 'INCOME', 'DIVIDEND_INCOME', 'GAAP'),
  rule('DIVIDEND', 1, 'DEBIT', 'CASH', 'INCOME', 'DIVIDEND_RECEIVED', 'GAAP'),
  rule('DIVIDEND', 2, 'CREDIT', 'DIVIDEND_RECEIVABLE', 'RECEIVABLE_SETTLED', 'DIVIDEND_RECEIVED', 'GAAP'),
  rule('DIVIDEND', 3, 'CREDIT', 'DIVIDEND_INCOME', 'INCOME_UNDECLARED', 'DIVIDEND_INCOME', 'GAAP'),
  rule('DIVIDEND_WRITE_OFF', 1, 'DEBIT', 'DIVIDEND_INCOME', 'RECEIVABLE_SETTLED', 'DIVIDEND_WRITTEN_OFF', 'GAAP'),
  rule('DIVIDEND_WRITE_OFF', 2, 'CREDIT', 'DIVIDEND_RECEIVABLE', 'RECEIVABLE_SETTLED', 'DIVIDEND_WRITTEN_OFF', 'GAAP'),
  // Tax withheld at source: the dividend is income gross, and the tax an expense.
  rule('WITHHOLDING_TAX', 1, 'DEBIT', 'WITHHOLDING_TAX', 'INCOME', 'TAX_WITHHELD'),
  rule('WITHHOLDING_TAX', 2, 'CREDIT', 'DIVIDEND_INCOME', 'INCOME', 'DIVIDEND_INCOME'),
  rule('WITHHOLDING_TAX', 1, 'DEBIT', 'WITHHOLDING_TAX', 'INCOME', 'TAX_WITHHELD', 'GAAP'),
  rule('WITHHOLDING_TAX', 2, 'CREDIT', 'DIVIDEND_RECEIVABLE', 'RECEIVABLE_SETTLED', 'DIVIDEND_RECEIVED', 'GAAP'),
  rule('WITHHOLDING_TAX', 3, 'CREDIT', 'DIVIDEND_INCOME', 'INCOME_UNDECLARED', 'DIVIDEND_INCOME', 'GAAP'),
  // Preferred equity with a contract accrues its dividend each day, as a loan accrues interest: cash into
  // dividends receivable, which the dividend received settles in full; in kind into the PIK receivable,
  // which the capitalization at each period end moves into cost and face.
  rule('PREFERRED_DIVIDEND_ACCRUAL', 1, 'DEBIT', 'DIVIDEND_RECEIVABLE', 'INCOME', 'DIVIDEND_INCOME', 'GAAP'),
  rule('PREFERRED_DIVIDEND_ACCRUAL', 2, 'CREDIT', 'DIVIDEND_INCOME', 'INCOME', 'DIVIDEND_INCOME', 'GAAP'),
  rule('PREFERRED_PIK_ACCRUAL', 1, 'DEBIT', 'PIK_RECEIVABLE', 'INCOME', 'PIK_DIVIDEND_INCOME', 'GAAP'),
  rule('PREFERRED_PIK_ACCRUAL', 2, 'CREDIT', 'PIK_DIVIDEND_INCOME', 'INCOME', 'PIK_DIVIDEND_INCOME', 'GAAP'),
  // A dividend paid in shares at a value: income, and cost of the shares it adds. Cash adds the shares only.
  rule('PIK_DIVIDEND', 1, 'DEBIT', 'INVESTMENT_COST', 'INCOME', 'PIK_DIVIDEND', 'GAAP'),
  rule('PIK_DIVIDEND', 2, 'CREDIT', 'PIK_DIVIDEND_INCOME', 'INCOME', 'PIK_DIVIDEND', 'GAAP'),
  // Escrow released settles the receivable the sale booked; on Cash, and beyond the receivable, it is gain.
  rule('ESCROW_RELEASE', 1, 'DEBIT', 'CASH', 'INCOME', 'ESCROW_RELEASED'),
  rule('ESCROW_RELEASE', 2, 'CREDIT', 'REALIZED_GAIN', 'INCOME', 'REALIZED_GAIN'),
  rule('ESCROW_RELEASE', 1, 'DEBIT', 'CASH', 'INCOME', 'ESCROW_RELEASED', 'GAAP'),
  rule('ESCROW_RELEASE', 2, 'CREDIT', 'ESCROW_RECEIVABLE', 'RECEIVABLE_SETTLED', 'ESCROW_RELEASED', 'GAAP'),
  rule('ESCROW_RELEASE', 3, 'CREDIT', 'REALIZED_GAIN', 'INCOME_UNDECLARED', 'REALIZED_GAIN', 'GAAP'),
  rule('ESCROW_WRITE_OFF', 1, 'DEBIT', 'REALIZED_GAIN', 'RECEIVABLE_SETTLED', 'REALIZED_GAIN', 'GAAP'),
  rule('ESCROW_WRITE_OFF', 2, 'CREDIT', 'ESCROW_RECEIVABLE', 'RECEIVABLE_SETTLED', 'ESCROW_WRITTEN_OFF', 'GAAP'),
  // An earn-out is more proceeds for what was sold; a cost of selling is less.
  rule('EARNOUT', 1, 'DEBIT', 'CASH', 'INCOME', 'EARNOUT'),
  rule('EARNOUT', 2, 'CREDIT', 'REALIZED_GAIN', 'INCOME', 'REALIZED_GAIN'),
  rule('SALE_COST', 1, 'DEBIT', 'REALIZED_GAIN', 'INCOME', 'REALIZED_GAIN'),
  rule('SALE_COST', 2, 'CREDIT', 'CASH', 'INCOME', 'SALE_COST'),
  // The strike paid on an exercise is cost of the shares received, beside the warrant's cost carried in.
  rule('EXERCISE_IN', 5, 'DEBIT', 'INVESTMENT_COST', 'AMOUNT', 'PURCHASE'),
  rule('EXERCISE_IN', 6, 'CREDIT', 'CASH', 'AMOUNT', 'PURCHASE'),
];

/** The cash flow types the standard OID event type takes: a discount to the price, into cost on every basis. */
export const OID_CASHFLOW_TYPES: readonly string[] = STANDARD_EVENT_TYPES.find((type) => type.code === 'OID')?.cashflowTypes ?? [];

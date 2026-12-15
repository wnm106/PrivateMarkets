-- The shared accounting setup every client starts from (docs/INVESTMENT_ACCOUNTING.md):
-- the Cash and GAAP bases, the event types, account roles, a starting chart, the
-- account map and the posting rules. client_id NULL is shared. A client's own rows
-- replace these code for code, so this file never touches a client's rows.
--
-- packages/graphql/src/lib/accounting/standard-setup.ts holds the same rows for the
-- engine's tests; accounting-setup.test.ts checks the two agree. Change both together.
--
-- Needs migrations 20261204100000_accounting_core, 20261205100000_accounting_accruals,
-- 20261206100000_accounting_ledger, 20261207100000_accounting_commitments,
-- 20261208100000_accounting_currency_fees, 20261209100000_accounting_borrowings,
-- 20261212100000_accounting_bond_coupons, 20261213120000_accounting_position_figures,
-- 20261213130000_accounting_watch, 20261213140000_accounting_elections, 20261215100000_accounting_workflows
-- 20270240100000_accounting_engine_switch (CASH_SETTLED, the cash rec pair) and
-- 20270460100000_accounting_equity (the equity effects, amount keys and CASHFLOW_DEFERRED_PROCEEDS).
-- Safe to run again.

INSERT INTO accounting.bases (client_id, code, label, kind, engine_ready) VALUES
    (NULL, 'CASH', 'Cash', 'CASH', TRUE),
    (NULL, 'GAAP', 'GAAP', 'GAAP', TRUE)
ON CONFLICT ((COALESCE(client_id, '00000000-0000-0000-0000-000000000000'::UUID)), code)
DO UPDATE SET label = EXCLUDED.label, kind = EXCLUDED.kind, engine_ready = EXCLUDED.engine_ready;

INSERT INTO accounting.event_types (client_id, code, label, level, effect, cashflow_types, accrued_interest) VALUES
    (NULL, 'OPENING', 'Opening balance', 'POSITION', 'BUY', '{}', FALSE),
    (NULL, 'BUY', 'Purchase', 'POSITION', 'BUY', '{PURCHASE,FUNDING,DRAW}', TRUE),
    (NULL, 'SELL', 'Sale', 'POSITION', 'SELL', '{SALE}', TRUE),
    (NULL, 'INTEREST_BOUGHT', 'Accrued interest bought', 'POSITION', 'INTEREST_BOUGHT', '{PURCHASED_INTEREST,ACCRUED_INTEREST_PURCHASED}', FALSE),
    (NULL, 'INTEREST_SOLD', 'Accrued interest sold', 'POSITION', 'INTEREST_SOLD', '{SOLD_INTEREST,ACCRUED_INTEREST_SOLD}', FALSE),
    (NULL, 'PAYDOWN', 'Principal repayment', 'POSITION', 'PAYDOWN', '{REPAYMENT,PRINCIPAL,PAYDOWN,PREPAYMENT}', FALSE),
    (NULL, 'INTEREST', 'Interest received', 'POSITION', 'INCOME', '{INTEREST}', FALSE),
    (NULL, 'FEE', 'Fee received', 'POSITION', 'INCOME', '{FEE}', FALSE),
    (NULL, 'COMMITMENT_FEE', 'Commitment fee received', 'POSITION', 'INCOME', '{COMMITMENT_FEE,UNUSED_FEE,UNDRAWN_FEE,UNFUNDED_FEE}', FALSE),
    (NULL, 'DIVIDEND', 'Dividend received', 'POSITION', 'INCOME', '{DIVIDEND}', FALSE),
    (NULL, 'UPFRONT_FEE', 'Up-front fee received', 'POSITION', 'UPFRONT_FEE', '{UPFRONT_FEE,CLOSING_FEE,ARRANGEMENT_FEE,UNDERWRITING_FEE}', FALSE),
    (NULL, 'OID', 'OID received', 'POSITION', 'UPFRONT_FEE', '{OID,ORIGINATION_FEE}', FALSE),
    (NULL, 'EXIT_FEE', 'Exit fee received', 'POSITION', 'EXIT_FEE', '{EXIT_FEE,BACK_END_FEE,BACKEND_FEE,END_OF_TERM_FEE}', FALSE),
    (NULL, 'PIK', 'PIK capitalized', 'POSITION', 'PIK', '{PIK,PIK_INTEREST}', FALSE),
    (NULL, 'LOAN_FUNDED_INTEREST', 'Loan-funded interest', 'POSITION', 'BUY', '{LOAN_FUNDED_INTEREST,LFI}', FALSE),
    (NULL, 'COMMITMENT_INCREASE', 'Commitment increase', 'POSITION', 'COMMITMENT_INCREASE', '{COMMITMENT_INCREASE}', FALSE),
    (NULL, 'COMMITMENT_DECREASE', 'Commitment decrease', 'POSITION', 'COMMITMENT_DECREASE', '{COMMITMENT_DECREASE,COMMITMENT_TERMINATION}', FALSE),
    (NULL, 'MANUAL', 'Manual journal', 'POSITION', 'MANUAL', '{}', FALSE),
    (NULL, 'MARK', 'Mark', 'POSITION', 'VALUE', '{}', FALSE),
    (NULL, 'OPENING_MARK', 'Opening mark', 'POSITION', 'VALUE', '{}', FALSE),
    (NULL, 'OPENING_ACCRUED', 'Opening accrued interest', 'POSITION', 'ACCRUED', '{}', FALSE),
    (NULL, 'INTEREST_ACCRUAL', 'Interest accrued', 'POSITION', 'INCOME', '{}', FALSE),
    (NULL, 'PIK_ACCRUAL', 'PIK accrued', 'POSITION', 'INCOME', '{}', FALSE),
    (NULL, 'COMMITMENT_FEE_ACCRUAL', 'Commitment fee accrued', 'POSITION', 'INCOME', '{}', FALSE),
    (NULL, 'AMORTIZATION', 'Discount and premium amortized', 'POSITION', 'INCOME', '{}', FALSE),
    (NULL, 'BORROWING_OPENING', 'Opening borrowings', 'POSITION', 'BORROWING', '{}', FALSE),
    (NULL, 'BORROWING_DRAW', 'Borrowed on a facility', 'POSITION', 'BORROWING', '{FACILITY_DRAW}', FALSE),
    (NULL, 'BORROWING_REPAYMENT', 'Borrowing repaid', 'POSITION', 'BORROWING', '{FACILITY_REPAYMENT}', FALSE),
    (NULL, 'BORROWING_INTEREST_PAID', 'Interest paid on borrowings', 'POSITION', 'BORROWING', '{FACILITY_INTEREST}', FALSE),
    (NULL, 'BORROWING_FEE_PAID', 'Fee paid on a facility', 'POSITION', 'BORROWING', '{FACILITY_FEE}', FALSE),
    (NULL, 'BORROWING_INTEREST_ACCRUAL', 'Interest expense accrued', 'POSITION', 'BORROWING', '{}', FALSE),
    (NULL, 'BORROWING_FEE_ACCRUAL', 'Unused fee accrued', 'POSITION', 'BORROWING', '{}', FALSE),
    (NULL, 'TRANSFER_OUT', 'Transferred out', 'POSITION', 'CARRY_OUT', '{TRANSFER_OUT}', FALSE),
    (NULL, 'TRANSFER_IN', 'Transferred in', 'POSITION', 'CARRY_IN', '{TRANSFER_IN}', FALSE),
    (NULL, 'RESTRUCTURE_OUT', 'Restructured out', 'POSITION', 'CARRY_OUT', '{RESTRUCTURE_OUT}', FALSE),
    (NULL, 'RESTRUCTURE_IN', 'Restructured into', 'POSITION', 'CARRY_IN', '{RESTRUCTURE_IN}', FALSE),
    (NULL, 'EXCHANGE_SALE', 'Exchanged out at fair value', 'POSITION', 'SELL', '{EXCHANGE_SALE}', FALSE),
    (NULL, 'EXCHANGE_PURCHASE', 'Exchanged into at fair value', 'POSITION', 'BUY', '{EXCHANGE_PURCHASE}', FALSE),
    (NULL, 'TRANSFER_INTEREST_OUT', 'Accrued interest carried out', 'POSITION', 'CARRY_OUT', '{}', FALSE),
    (NULL, 'TRANSFER_INTEREST_IN', 'Accrued interest carried in', 'POSITION', 'CARRY_IN', '{}', FALSE),
    (NULL, 'INTEREST_WRITE_OFF', 'Interest written off', 'POSITION', 'INCOME', '{INTEREST_WRITE_OFF}', FALSE),
    (NULL, 'INTEREST_RESERVE', 'Interest reserved', 'POSITION', 'INCOME', '{INTEREST_RESERVE}', FALSE),
    (NULL, 'INTEREST_RESERVE_RELEASE', 'Interest reserve released', 'POSITION', 'INCOME', '{INTEREST_RESERVE_RELEASE}', FALSE),
    (NULL, 'NON_ACCRUAL_REVERSAL', 'Accrued interest reversed on non-accrual', 'POSITION', 'INCOME', '{}', FALSE),
    (NULL, 'NON_ACCRUAL_PIK_REVERSAL', 'Accrued PIK reversed on non-accrual', 'POSITION', 'INCOME', '{}', FALSE),
    (NULL, 'INTEREST_ON_NON_ACCRUAL', 'Interest received on non-accrual', 'POSITION', 'INCOME', '{}', FALSE),
    (NULL, 'CASH_SETTLED', 'Cash confirmed by the bank', 'GLOBAL', 'CASH_SETTLED', '{}', FALSE),
    (NULL, 'TRANSACTION_COST', 'Transaction cost capitalized', 'POSITION', 'COST_ADJUSTMENT', '{TRANSACTION_COST,DEAL_COST,CAPITALIZED_COST,PRICE_ADJUSTMENT_PAID}', FALSE),
    (NULL, 'DEAL_EXPENSE', 'Deal cost expensed', 'POSITION', 'INCOME', '{DEAL_EXPENSE,BROKEN_DEAL_COST}', FALSE),
    (NULL, 'RETURN_OF_CAPITAL', 'Return of capital', 'POSITION', 'RETURN_OF_CAPITAL', '{RETURN_OF_CAPITAL,CAPITAL_DISTRIBUTION,PRICE_ADJUSTMENT_RECEIVED}', FALSE),
    (NULL, 'REDEMPTION', 'Shares redeemed', 'POSITION', 'SELL', '{SHARE_REDEMPTION,SHARE_BUYBACK,TENDER_OFFER}', FALSE),
    (NULL, 'WRITE_OFF', 'Investment written off', 'POSITION', 'WRITE_OFF', '{WRITE_OFF,WORTHLESS}', FALSE),
    (NULL, 'STOCK_SPLIT', 'Stock split', 'POSITION', 'SPLIT', '{STOCK_SPLIT,STOCK_DIVIDEND,BONUS_ISSUE}', FALSE),
    (NULL, 'REVERSE_SPLIT', 'Reverse stock split', 'POSITION', 'REVERSE_SPLIT', '{REVERSE_SPLIT,SHARE_CONSOLIDATION}', FALSE),
    (NULL, 'DIVIDEND_DECLARED', 'Dividend declared', 'POSITION', 'DECLARED', '{DIVIDEND_DECLARED}', FALSE),
    (NULL, 'DIVIDEND_WRITE_OFF', 'Declared dividend written off', 'POSITION', 'INCOME', '{DIVIDEND_WRITE_OFF}', FALSE),
    (NULL, 'PIK_DIVIDEND', 'Dividend paid in shares', 'POSITION', 'PIK', '{PIK_DIVIDEND,DIVIDEND_IN_KIND}', FALSE),
    (NULL, 'PREFERRED_DIVIDEND_ACCRUAL', 'Preferred dividend accrued', 'POSITION', 'INCOME', '{}', FALSE),
    (NULL, 'PREFERRED_PIK_ACCRUAL', 'Preferred dividend in kind accrued', 'POSITION', 'INCOME', '{}', FALSE),
    (NULL, 'WITHHOLDING_TAX', 'Tax withheld on a dividend', 'POSITION', 'INCOME', '{WITHHOLDING_TAX,DIVIDEND_TAX}', FALSE),
    (NULL, 'ESCROW_RELEASE', 'Escrow released', 'POSITION', 'INCOME', '{ESCROW_RELEASE,HOLDBACK_RELEASE,DEFERRED_CONSIDERATION}', FALSE),
    (NULL, 'ESCROW_WRITE_OFF', 'Escrow written off', 'POSITION', 'INCOME', '{ESCROW_WRITE_OFF,ESCROW_CLAIM}', FALSE),
    (NULL, 'EARNOUT', 'Earn-out received', 'POSITION', 'INCOME', '{EARNOUT,EARN_OUT,CONTINGENT_CONSIDERATION}', FALSE),
    (NULL, 'SALE_COST', 'Cost of a sale', 'POSITION', 'INCOME', '{SALE_COST,SELLING_COST}', FALSE),
    (NULL, 'CONVERSION_OUT', 'Converted out', 'POSITION', 'CARRY_OUT', '{CONVERSION_OUT}', FALSE),
    (NULL, 'CONVERSION_IN', 'Converted into', 'POSITION', 'CARRY_IN', '{CONVERSION_IN}', FALSE),
    (NULL, 'EXERCISE_OUT', 'Exercised', 'POSITION', 'CARRY_OUT', '{EXERCISE_OUT,WARRANT_EXERCISED}', FALSE),
    (NULL, 'EXERCISE_IN', 'Shares from an exercise', 'POSITION', 'CARRY_IN', '{EXERCISE_IN,WARRANT_EXERCISE}', FALSE)
ON CONFLICT ((COALESCE(client_id, '00000000-0000-0000-0000-000000000000'::UUID)), code)
DO UPDATE SET label = EXCLUDED.label, level = EXCLUDED.level, effect = EXCLUDED.effect, cashflow_types = EXCLUDED.cashflow_types,
              accrued_interest = EXCLUDED.accrued_interest;

INSERT INTO accounting.account_roles (code, label, description) VALUES
    ('CASH', 'Cash', 'Cash moved by the event.'),
    ('INVESTMENT_COST', 'Investment cost', 'The cost of what is held. A control account: only the lots post here.'),
    ('OPENING_BALANCE', 'Opening balance', 'The other side of balances brought in when accounting starts.'),
    ('REALIZED_GAIN', 'Realized gain', 'Proceeds over the cost of the lots relieved.'),
    ('INTEREST_INCOME', 'Interest income', NULL),
    ('FEE_INCOME', 'Fee income', NULL),
    ('DIVIDEND_INCOME', 'Dividend income', NULL),
    ('PIK_INCOME', 'PIK income', 'Interest paid in kind, added to face.'),
    ('INTEREST_RECEIVABLE', 'Interest receivable', 'Interest accrued and not yet received. A control account: only the accruals post here.'),
    ('PIK_RECEIVABLE', 'PIK receivable', 'PIK accrued and not yet capitalized.'),
    ('UNREALIZED_APPRECIATION', 'Unrealized appreciation', 'Fair value over amortized cost, per position.'),
    ('UNREALIZED_GAIN', 'Change in unrealized', 'The P&L side of a change in unrealized appreciation.'),
    ('INVESTMENT_AMORTIZATION', 'Accumulated amortization', 'Discount accreted or premium amortized on what is held: with cost, it makes amortized cost. A control account: only the lots post here.'),
    ('AMORTIZATION_INCOME', 'Accretion and amortization', 'Discount accreted into income, or premium amortized against it.'),
    ('FEE_RECEIVABLE', 'Fee receivable', 'Unfunded fee accrued and not yet received. A control account: only the accruals post here.'),
    ('COMMITMENT_FEE_INCOME', 'Commitment fee income', 'The unfunded (commitment, unused) fee earned on what the borrower has not drawn.'),
    ('DEFERRED_FEE_INCOME', 'Deferred fee income', 'An up-front fee received and not yet taken into the cost of a lot: held until the loan funds. A control account.'),
    ('FX_REALIZED_GAIN', 'Realized FX gain', 'The difference between the rate a foreign balance was booked at and the rate it was settled or relieved at.'),
    ('FX_UNREALIZED_GAIN', 'Change in unrealized FX', 'The change in what foreign balances still held are worth in the book currency, at each month end.'),
    ('BORROWINGS', 'Borrowings', 'What the book owes on the credit facilities it borrows on. A control account: only facility draws, repayments and the opening post here.'),
    ('BORROWING_INTEREST_PAYABLE', 'Interest and fees payable', 'Interest and unused fees accrued on borrowings and not yet paid. A control account: only the accruals and payments post here.'),
    ('INTEREST_EXPENSE', 'Interest expense', 'Interest charged on what is drawn, or on the minimum use once the ramp ends.'),
    ('UNUSED_FEE_EXPENSE', 'Unused fee expense', 'The fee a facility charges on what is not drawn.'),
    ('TRANSFER_CLEARING', 'Transfers and exchanges clearing', 'The other side of a transfer between books or a restructuring: a carry at carrying value goes out of one holding and into another through it, and an exchange at fair value settles through it rather than cash. It clears to nothing across the books.'),
    ('INTEREST_RESERVE', 'Reserve for uncollectible interest', 'Interest owed and not received, held against the receivable out of income until it is collected, written off or released. A control account: only the Write off interest workflow posts here.'),
    ('CASH_AWAITING_BANK', 'Cash awaiting bank', 'Cash a position cash flow moved that the bank has not yet confirmed: where a cash flow''s cash posts from the day the client''s cash waits for the bank. An approved cash rec pair moves it to Cash. A control account: only cash flows and pairs post here.'),
    ('CASH_DIFFERENCE', 'Bank and cash differences', 'What the bank paid less what the cash flows in an approved cash rec pair expected.'),
    ('DIVIDEND_RECEIVABLE', 'Dividends receivable', 'Dividends declared, or accrued on preferred equity by its contract, and not yet received. A control account: only declarations, accruals and receipts post here.'),
    ('ESCROW_RECEIVABLE', 'Escrow and deferred proceeds receivable', 'Proceeds of a sale held in escrow or deferred, until they are released or written off. A control account: only sales and escrow events post here.'),
    ('PIK_DIVIDEND_INCOME', 'Dividend income paid in kind', 'Dividends paid in more shares, or accrued in kind on preferred equity and added to what is held.'),
    ('WITHHOLDING_TAX', 'Tax withheld on investment income', 'Tax withheld at source from a dividend: the dividend is income gross and the tax an expense.'),
    ('DEAL_EXPENSE', 'Deal and transaction costs', 'Costs of a deal that are expensed rather than capitalized into the cost of a holding, such as a deal that did not close.')
ON CONFLICT (code) DO UPDATE SET label = EXCLUDED.label, description = EXCLUDED.description;

INSERT INTO accounting.accounts (client_id, code, name, account_type, parent_code, is_control, is_header) VALUES
    (NULL, '1', 'Assets', 'ASSET', NULL, FALSE, TRUE),
    (NULL, '10', 'Cash and cash equivalents', 'ASSET', '1', FALSE, TRUE),
    (NULL, '1000', 'Cash', 'ASSET', '10', FALSE, FALSE),
    (NULL, '1010', 'Cash awaiting bank confirmation', 'ASSET', '10', TRUE, FALSE),
    (NULL, '11', 'Receivables', 'ASSET', '1', FALSE, TRUE),
    (NULL, '1100', 'Interest receivable', 'ASSET', '11', TRUE, FALSE),
    (NULL, '1105', 'Reserve for uncollectible interest', 'ASSET', '11', TRUE, FALSE),
    (NULL, '1120', 'Fee receivable', 'ASSET', '11', TRUE, FALSE),
    (NULL, '1130', 'Dividends receivable', 'ASSET', '11', TRUE, FALSE),
    (NULL, '1140', 'Escrow and deferred sale proceeds receivable', 'ASSET', '11', TRUE, FALSE),
    (NULL, '1150', 'PIK interest receivable', 'ASSET', '11', TRUE, FALSE),
    (NULL, '1190', 'Transfers and exchanges clearing', 'ASSET', '11', FALSE, FALSE),
    (NULL, '12', 'Investments', 'ASSET', '1', FALSE, TRUE),
    (NULL, '1200', 'Investments at cost', 'ASSET', '12', TRUE, FALSE),
    (NULL, '1210', 'Accumulated amortization of discount and premium', 'ASSET', '12', TRUE, FALSE),
    (NULL, '1300', 'Unrealized appreciation on investments', 'ASSET', '12', TRUE, FALSE),
    (NULL, '2', 'Liabilities', 'LIABILITY', NULL, FALSE, TRUE),
    (NULL, '2000', 'Payable for investments purchased', 'LIABILITY', '2', FALSE, FALSE),
    (NULL, '2100', 'Accrued expenses', 'LIABILITY', '2', FALSE, FALSE),
    (NULL, '2150', 'Deferred fee income', 'LIABILITY', '2', TRUE, FALSE),
    (NULL, '2200', 'Borrowings under credit facilities', 'LIABILITY', '2', TRUE, FALSE),
    (NULL, '2210', 'Interest and fees payable on borrowings', 'LIABILITY', '2', TRUE, FALSE),
    (NULL, '3', 'Net assets', 'EQUITY', NULL, FALSE, TRUE),
    (NULL, '3000', 'Opening balance equity', 'EQUITY', '3', FALSE, FALSE),
    (NULL, '4', 'Investment income', 'INCOME', NULL, FALSE, TRUE),
    (NULL, '40', 'Interest income', 'INCOME', '4', FALSE, TRUE),
    (NULL, '4000', 'Interest income', 'INCOME', '40', FALSE, FALSE),
    (NULL, '4050', 'Accretion of discount and amortization of premium', 'INCOME', '40', FALSE, FALSE),
    (NULL, '4300', 'PIK income', 'INCOME', '40', FALSE, FALSE),
    (NULL, '41', 'Fee and dividend income', 'INCOME', '4', FALSE, TRUE),
    (NULL, '4100', 'Fee income', 'INCOME', '41', FALSE, FALSE),
    (NULL, '4110', 'Commitment fee income', 'INCOME', '41', FALSE, FALSE),
    (NULL, '4200', 'Dividend income', 'INCOME', '41', FALSE, FALSE),
    (NULL, '4210', 'Dividend income paid in kind', 'INCOME', '41', FALSE, FALSE),
    (NULL, '45', 'Net realized and unrealized gain (loss)', 'INCOME', NULL, FALSE, TRUE),
    (NULL, '4500', 'Realized gain (loss) on investments', 'INCOME', '45', FALSE, FALSE),
    (NULL, '4510', 'Realized foreign exchange gain (loss)', 'INCOME', '45', FALSE, FALSE),
    (NULL, '4600', 'Net change in unrealized appreciation', 'INCOME', '45', FALSE, FALSE),
    (NULL, '4610', 'Net change in unrealized foreign exchange gain (loss)', 'INCOME', '45', FALSE, FALSE),
    (NULL, '5', 'Expenses', 'EXPENSE', NULL, FALSE, TRUE),
    (NULL, '5000', 'Fund expenses', 'EXPENSE', '5', FALSE, FALSE),
    (NULL, '5100', 'Interest expense on borrowings', 'EXPENSE', '5', FALSE, FALSE),
    (NULL, '5110', 'Unused fees on credit facilities', 'EXPENSE', '5', FALSE, FALSE),
    (NULL, '5600', 'Bank and cash differences', 'EXPENSE', '5', FALSE, FALSE),
    (NULL, '5700', 'Tax withheld on investment income', 'EXPENSE', '5', FALSE, FALSE),
    (NULL, '5710', 'Deal and transaction costs', 'EXPENSE', '5', FALSE, FALSE)
ON CONFLICT ((COALESCE(client_id, '00000000-0000-0000-0000-000000000000'::UUID)), code)
DO UPDATE SET name = EXCLUDED.name, account_type = EXCLUDED.account_type, parent_code = EXCLUDED.parent_code, is_control = EXCLUDED.is_control, is_header = EXCLUDED.is_header;

INSERT INTO accounting.account_map (client_id, basis_code, book_id, role_code, account_code) VALUES
    (NULL, NULL, NULL, 'CASH', '1000'),
    (NULL, NULL, NULL, 'INVESTMENT_COST', '1200'),
    (NULL, NULL, NULL, 'OPENING_BALANCE', '3000'),
    (NULL, NULL, NULL, 'INTEREST_INCOME', '4000'),
    (NULL, NULL, NULL, 'FEE_INCOME', '4100'),
    (NULL, NULL, NULL, 'DIVIDEND_INCOME', '4200'),
    (NULL, NULL, NULL, 'PIK_INCOME', '4300'),
    (NULL, NULL, NULL, 'REALIZED_GAIN', '4500'),
    (NULL, NULL, NULL, 'INTEREST_RECEIVABLE', '1100'),
    (NULL, NULL, NULL, 'PIK_RECEIVABLE', '1150'),
    (NULL, NULL, NULL, 'UNREALIZED_APPRECIATION', '1300'),
    (NULL, NULL, NULL, 'UNREALIZED_GAIN', '4600'),
    (NULL, NULL, NULL, 'INVESTMENT_AMORTIZATION', '1210'),
    (NULL, NULL, NULL, 'AMORTIZATION_INCOME', '4050'),
    (NULL, NULL, NULL, 'FEE_RECEIVABLE', '1120'),
    (NULL, NULL, NULL, 'COMMITMENT_FEE_INCOME', '4110'),
    (NULL, NULL, NULL, 'DEFERRED_FEE_INCOME', '2150'),
    (NULL, NULL, NULL, 'FX_REALIZED_GAIN', '4510'),
    (NULL, NULL, NULL, 'FX_UNREALIZED_GAIN', '4610'),
    (NULL, NULL, NULL, 'BORROWINGS', '2200'),
    (NULL, NULL, NULL, 'BORROWING_INTEREST_PAYABLE', '2210'),
    (NULL, NULL, NULL, 'INTEREST_EXPENSE', '5100'),
    (NULL, NULL, NULL, 'UNUSED_FEE_EXPENSE', '5110'),
    (NULL, NULL, NULL, 'TRANSFER_CLEARING', '1190'),
    (NULL, NULL, NULL, 'INTEREST_RESERVE', '1105'),
    (NULL, NULL, NULL, 'CASH_AWAITING_BANK', '1010'),
    (NULL, NULL, NULL, 'CASH_DIFFERENCE', '5600'),
    (NULL, NULL, NULL, 'DIVIDEND_RECEIVABLE', '1130'),
    (NULL, NULL, NULL, 'ESCROW_RECEIVABLE', '1140'),
    (NULL, NULL, NULL, 'PIK_DIVIDEND_INCOME', '4210'),
    (NULL, NULL, NULL, 'WITHHOLDING_TAX', '5700'),
    (NULL, NULL, NULL, 'DEAL_EXPENSE', '5710')
ON CONFLICT ((COALESCE(client_id, '00000000-0000-0000-0000-000000000000'::UUID)), (COALESCE(basis_code, '')),
             (COALESCE(book_id, '00000000-0000-0000-0000-000000000000'::UUID)), role_code)
DO UPDATE SET account_code = EXCLUDED.account_code;

-- The shared rules are replaced whole, so a line taken out here goes from the database too.
DELETE FROM accounting.posting_rules WHERE client_id IS NULL;

INSERT INTO accounting.posting_rules (client_id, event_type, basis_code, line_no, role_code, side, amount_key, cause) VALUES
    (NULL, 'OPENING', NULL, 1, 'INVESTMENT_COST', 'DEBIT', 'COST', 'OPENING'),
    (NULL, 'OPENING', NULL, 2, 'OPENING_BALANCE', 'CREDIT', 'COST', 'OPENING'),
    (NULL, 'BUY', NULL, 1, 'INVESTMENT_COST', 'DEBIT', 'COST', 'PURCHASE'),
    (NULL, 'BUY', NULL, 2, 'CASH', 'CREDIT', 'COST', 'PURCHASE'),
    (NULL, 'SELL', NULL, 1, 'CASH', 'DEBIT', 'PROCEEDS', 'SALE'),
    (NULL, 'SELL', NULL, 2, 'INVESTMENT_COST', 'CREDIT', 'COST_RELIEVED', 'SALE'),
    (NULL, 'SELL', NULL, 3, 'REALIZED_GAIN', 'CREDIT', 'GAIN', 'REALIZED_GAIN'),
    (NULL, 'PAYDOWN', NULL, 1, 'CASH', 'DEBIT', 'PROCEEDS', 'PAYDOWN'),
    (NULL, 'PAYDOWN', NULL, 2, 'INVESTMENT_COST', 'CREDIT', 'COST_RELIEVED', 'PAYDOWN'),
    (NULL, 'PAYDOWN', NULL, 3, 'REALIZED_GAIN', 'CREDIT', 'GAIN', 'REALIZED_GAIN'),
    (NULL, 'INTEREST', NULL, 1, 'CASH', 'DEBIT', 'INCOME', 'INTEREST_INCOME'),
    (NULL, 'INTEREST', NULL, 2, 'INTEREST_INCOME', 'CREDIT', 'INCOME', 'INTEREST_INCOME'),
    (NULL, 'FEE', NULL, 1, 'CASH', 'DEBIT', 'INCOME', 'FEE_INCOME'),
    (NULL, 'FEE', NULL, 2, 'FEE_INCOME', 'CREDIT', 'INCOME', 'FEE_INCOME'),
    (NULL, 'DIVIDEND', NULL, 1, 'CASH', 'DEBIT', 'INCOME', 'DIVIDEND_INCOME'),
    (NULL, 'DIVIDEND', NULL, 2, 'DIVIDEND_INCOME', 'CREDIT', 'INCOME', 'DIVIDEND_INCOME'),
    (NULL, 'COMMITMENT_FEE', NULL, 1, 'CASH', 'DEBIT', 'INCOME', 'COMMITMENT_FEE_INCOME'),
    (NULL, 'COMMITMENT_FEE', NULL, 2, 'COMMITMENT_FEE_INCOME', 'CREDIT', 'INCOME', 'COMMITMENT_FEE_INCOME'),
    (NULL, 'UPFRONT_FEE', NULL, 1, 'CASH', 'DEBIT', 'INCOME', 'UPFRONT_FEE'),
    (NULL, 'UPFRONT_FEE', NULL, 2, 'FEE_INCOME', 'CREDIT', 'INCOME', 'UPFRONT_FEE'),
    (NULL, 'OID', NULL, 1, 'CASH', 'DEBIT', 'INCOME', 'OID'),
    (NULL, 'OID', NULL, 2, 'DEFERRED_FEE_INCOME', 'CREDIT', 'INCOME', 'OID'),
    (NULL, 'EXIT_FEE', NULL, 1, 'CASH', 'DEBIT', 'INCOME', 'EXIT_FEE'),
    (NULL, 'EXIT_FEE', NULL, 2, 'FEE_INCOME', 'CREDIT', 'INCOME', 'EXIT_FEE'),
    (NULL, 'LOAN_FUNDED_INTEREST', NULL, 1, 'INVESTMENT_COST', 'DEBIT', 'COST', 'LOAN_FUNDED_INTEREST'),
    (NULL, 'LOAN_FUNDED_INTEREST', NULL, 2, 'INTEREST_INCOME', 'CREDIT', 'COST', 'INTEREST_INCOME'),
    (NULL, 'INTEREST_BOUGHT', NULL, 1, 'INTEREST_INCOME', 'DEBIT', 'AMOUNT', 'INTEREST_PURCHASED'),
    (NULL, 'INTEREST_BOUGHT', NULL, 2, 'CASH', 'CREDIT', 'AMOUNT', 'INTEREST_PURCHASED'),
    (NULL, 'INTEREST_SOLD', NULL, 1, 'CASH', 'DEBIT', 'AMOUNT', 'INTEREST_SOLD'),
    (NULL, 'INTEREST_SOLD', NULL, 2, 'INTEREST_INCOME', 'CREDIT', 'AMOUNT', 'INTEREST_SOLD'),
    (NULL, 'PIK', 'GAAP', 1, 'INVESTMENT_COST', 'DEBIT', 'INCOME', 'PIK_CAPITALIZED'),
    (NULL, 'PIK', 'GAAP', 2, 'PIK_RECEIVABLE', 'CREDIT', 'INCOME', 'PIK_CAPITALIZED'),
    (NULL, 'INTEREST', 'GAAP', 1, 'CASH', 'DEBIT', 'INCOME', 'INTEREST_RECEIVED'),
    (NULL, 'INTEREST', 'GAAP', 2, 'INTEREST_RECEIVABLE', 'CREDIT', 'INCOME', 'INTEREST_RECEIVED'),
    (NULL, 'INTEREST_BOUGHT', 'GAAP', 1, 'INTEREST_RECEIVABLE', 'DEBIT', 'AMOUNT', 'INTEREST_PURCHASED'),
    (NULL, 'INTEREST_BOUGHT', 'GAAP', 2, 'CASH', 'CREDIT', 'AMOUNT', 'INTEREST_PURCHASED'),
    (NULL, 'INTEREST_SOLD', 'GAAP', 1, 'CASH', 'DEBIT', 'AMOUNT', 'INTEREST_SOLD'),
    (NULL, 'INTEREST_SOLD', 'GAAP', 2, 'INTEREST_RECEIVABLE', 'CREDIT', 'AMOUNT', 'INTEREST_SOLD'),
    (NULL, 'INTEREST_ACCRUAL', 'GAAP', 1, 'INTEREST_RECEIVABLE', 'DEBIT', 'INCOME', 'INTEREST_INCOME'),
    (NULL, 'INTEREST_ACCRUAL', 'GAAP', 2, 'INTEREST_INCOME', 'CREDIT', 'INCOME', 'INTEREST_INCOME'),
    (NULL, 'PIK_ACCRUAL', 'GAAP', 1, 'PIK_RECEIVABLE', 'DEBIT', 'INCOME', 'PIK_INCOME'),
    (NULL, 'PIK_ACCRUAL', 'GAAP', 2, 'PIK_INCOME', 'CREDIT', 'INCOME', 'PIK_INCOME'),
    (NULL, 'OPENING_ACCRUED', 'GAAP', 1, 'INTEREST_RECEIVABLE', 'DEBIT', 'INCOME', 'OPENING'),
    (NULL, 'OPENING_ACCRUED', 'GAAP', 2, 'OPENING_BALANCE', 'CREDIT', 'INCOME', 'OPENING'),
    (NULL, 'MARK', 'GAAP', 1, 'UNREALIZED_APPRECIATION', 'DEBIT', 'UNREALIZED', 'UNREALIZED'),
    (NULL, 'MARK', 'GAAP', 2, 'UNREALIZED_GAIN', 'CREDIT', 'UNREALIZED', 'UNREALIZED'),
    (NULL, 'OPENING_MARK', 'GAAP', 1, 'UNREALIZED_APPRECIATION', 'DEBIT', 'UNREALIZED', 'OPENING'),
    (NULL, 'OPENING_MARK', 'GAAP', 2, 'OPENING_BALANCE', 'CREDIT', 'UNREALIZED', 'OPENING'),
    (NULL, 'SELL', 'GAAP', 1, 'CASH', 'DEBIT', 'PROCEEDS', 'SALE'),
    (NULL, 'SELL', 'GAAP', 2, 'INVESTMENT_COST', 'CREDIT', 'COST_RELIEVED', 'SALE'),
    (NULL, 'SELL', 'GAAP', 3, 'REALIZED_GAIN', 'CREDIT', 'GAIN', 'REALIZED_GAIN'),
    (NULL, 'SELL', 'GAAP', 4, 'UNREALIZED_GAIN', 'DEBIT', 'UNREALIZED_REVERSAL', 'UNREALIZED_REVERSED'),
    (NULL, 'SELL', 'GAAP', 5, 'UNREALIZED_APPRECIATION', 'CREDIT', 'UNREALIZED_REVERSAL', 'UNREALIZED_REVERSED'),
    (NULL, 'SELL', 'GAAP', 6, 'INVESTMENT_AMORTIZATION', 'CREDIT', 'AMORTIZATION_RELIEVED', 'SALE'),
    (NULL, 'SELL', 'GAAP', 7, 'ESCROW_RECEIVABLE', 'DEBIT', 'DEFERRED_PROCEEDS', 'SALE_PROCEEDS_DEFERRED'),
    (NULL, 'PAYDOWN', 'GAAP', 1, 'CASH', 'DEBIT', 'PROCEEDS', 'PAYDOWN'),
    (NULL, 'PAYDOWN', 'GAAP', 2, 'INVESTMENT_COST', 'CREDIT', 'COST_RELIEVED', 'PAYDOWN'),
    (NULL, 'PAYDOWN', 'GAAP', 3, 'REALIZED_GAIN', 'CREDIT', 'GAIN', 'REALIZED_GAIN'),
    (NULL, 'PAYDOWN', 'GAAP', 4, 'UNREALIZED_GAIN', 'DEBIT', 'UNREALIZED_REVERSAL', 'UNREALIZED_REVERSED'),
    (NULL, 'PAYDOWN', 'GAAP', 5, 'UNREALIZED_APPRECIATION', 'CREDIT', 'UNREALIZED_REVERSAL', 'UNREALIZED_REVERSED'),
    (NULL, 'PAYDOWN', 'GAAP', 6, 'INVESTMENT_AMORTIZATION', 'CREDIT', 'AMORTIZATION_RELIEVED', 'PAYDOWN'),
    (NULL, 'AMORTIZATION', 'GAAP', 1, 'INVESTMENT_AMORTIZATION', 'DEBIT', 'AMORTIZATION', 'AMORTIZATION'),
    (NULL, 'AMORTIZATION', 'GAAP', 2, 'AMORTIZATION_INCOME', 'CREDIT', 'AMORTIZATION', 'AMORTIZATION'),
    (NULL, 'COMMITMENT_FEE', 'GAAP', 1, 'CASH', 'DEBIT', 'INCOME', 'COMMITMENT_FEE_RECEIVED'),
    (NULL, 'COMMITMENT_FEE', 'GAAP', 2, 'FEE_RECEIVABLE', 'CREDIT', 'INCOME', 'COMMITMENT_FEE_RECEIVED'),
    (NULL, 'COMMITMENT_FEE_ACCRUAL', 'GAAP', 1, 'FEE_RECEIVABLE', 'DEBIT', 'INCOME', 'COMMITMENT_FEE_INCOME'),
    (NULL, 'COMMITMENT_FEE_ACCRUAL', 'GAAP', 2, 'COMMITMENT_FEE_INCOME', 'CREDIT', 'INCOME', 'COMMITMENT_FEE_INCOME'),
    (NULL, 'LOAN_FUNDED_INTEREST', 'GAAP', 1, 'INVESTMENT_COST', 'DEBIT', 'COST', 'LOAN_FUNDED_INTEREST'),
    (NULL, 'LOAN_FUNDED_INTEREST', 'GAAP', 2, 'INTEREST_RECEIVABLE', 'CREDIT', 'COST', 'INTEREST_RECEIVED'),
    (NULL, 'UPFRONT_FEE', 'GAAP', 1, 'CASH', 'DEBIT', 'INCOME', 'UPFRONT_FEE'),
    (NULL, 'UPFRONT_FEE', 'GAAP', 2, 'DEFERRED_FEE_INCOME', 'CREDIT', 'INCOME', 'UPFRONT_FEE'),
    (NULL, 'BORROWING_OPENING', NULL, 1, 'OPENING_BALANCE', 'DEBIT', 'AMOUNT', 'OPENING'),
    (NULL, 'BORROWING_OPENING', NULL, 2, 'BORROWINGS', 'CREDIT', 'AMOUNT', 'OPENING'),
    (NULL, 'BORROWING_DRAW', NULL, 1, 'CASH', 'DEBIT', 'AMOUNT', 'BORROWED'),
    (NULL, 'BORROWING_DRAW', NULL, 2, 'BORROWINGS', 'CREDIT', 'AMOUNT', 'BORROWED'),
    (NULL, 'BORROWING_REPAYMENT', NULL, 1, 'BORROWINGS', 'DEBIT', 'AMOUNT', 'BORROWING_REPAID'),
    (NULL, 'BORROWING_REPAYMENT', NULL, 2, 'CASH', 'CREDIT', 'AMOUNT', 'BORROWING_REPAID'),
    (NULL, 'BORROWING_INTEREST_PAID', NULL, 1, 'INTEREST_EXPENSE', 'DEBIT', 'AMOUNT', 'INTEREST_EXPENSE'),
    (NULL, 'BORROWING_INTEREST_PAID', NULL, 2, 'CASH', 'CREDIT', 'AMOUNT', 'INTEREST_EXPENSE'),
    (NULL, 'BORROWING_FEE_PAID', NULL, 1, 'UNUSED_FEE_EXPENSE', 'DEBIT', 'AMOUNT', 'UNUSED_FEE_EXPENSE'),
    (NULL, 'BORROWING_FEE_PAID', NULL, 2, 'CASH', 'CREDIT', 'AMOUNT', 'UNUSED_FEE_EXPENSE'),
    (NULL, 'BORROWING_INTEREST_ACCRUAL', 'GAAP', 1, 'INTEREST_EXPENSE', 'DEBIT', 'AMOUNT', 'INTEREST_EXPENSE'),
    (NULL, 'BORROWING_INTEREST_ACCRUAL', 'GAAP', 2, 'BORROWING_INTEREST_PAYABLE', 'CREDIT', 'AMOUNT', 'INTEREST_EXPENSE'),
    (NULL, 'BORROWING_FEE_ACCRUAL', 'GAAP', 1, 'UNUSED_FEE_EXPENSE', 'DEBIT', 'AMOUNT', 'UNUSED_FEE_EXPENSE'),
    (NULL, 'BORROWING_FEE_ACCRUAL', 'GAAP', 2, 'BORROWING_INTEREST_PAYABLE', 'CREDIT', 'AMOUNT', 'UNUSED_FEE_EXPENSE'),
    (NULL, 'BORROWING_INTEREST_PAID', 'GAAP', 1, 'BORROWING_INTEREST_PAYABLE', 'DEBIT', 'AMOUNT', 'INTEREST_PAID'),
    (NULL, 'BORROWING_INTEREST_PAID', 'GAAP', 2, 'CASH', 'CREDIT', 'AMOUNT', 'INTEREST_PAID'),
    (NULL, 'BORROWING_FEE_PAID', 'GAAP', 1, 'BORROWING_INTEREST_PAYABLE', 'DEBIT', 'AMOUNT', 'FEE_PAID'),
    (NULL, 'BORROWING_FEE_PAID', 'GAAP', 2, 'CASH', 'CREDIT', 'AMOUNT', 'FEE_PAID'),
    (NULL, 'TRANSFER_OUT', NULL, 1, 'TRANSFER_CLEARING', 'DEBIT', 'PROCEEDS', 'TRANSFER_OUT'),
    (NULL, 'TRANSFER_OUT', NULL, 2, 'INVESTMENT_COST', 'CREDIT', 'COST_RELIEVED', 'TRANSFER_OUT'),
    (NULL, 'TRANSFER_OUT', NULL, 3, 'INVESTMENT_AMORTIZATION', 'CREDIT', 'AMORTIZATION_RELIEVED', 'TRANSFER_OUT'),
    (NULL, 'TRANSFER_OUT', NULL, 4, 'UNREALIZED_APPRECIATION', 'CREDIT', 'UNREALIZED_REVERSAL', 'TRANSFER_OUT'),
    (NULL, 'RESTRUCTURE_OUT', NULL, 1, 'TRANSFER_CLEARING', 'DEBIT', 'PROCEEDS', 'TRANSFER_OUT'),
    (NULL, 'RESTRUCTURE_OUT', NULL, 2, 'INVESTMENT_COST', 'CREDIT', 'COST_RELIEVED', 'TRANSFER_OUT'),
    (NULL, 'RESTRUCTURE_OUT', NULL, 3, 'INVESTMENT_AMORTIZATION', 'CREDIT', 'AMORTIZATION_RELIEVED', 'TRANSFER_OUT'),
    (NULL, 'RESTRUCTURE_OUT', NULL, 4, 'UNREALIZED_APPRECIATION', 'CREDIT', 'UNREALIZED_REVERSAL', 'TRANSFER_OUT'),
    (NULL, 'CONVERSION_OUT', NULL, 1, 'TRANSFER_CLEARING', 'DEBIT', 'PROCEEDS', 'TRANSFER_OUT'),
    (NULL, 'CONVERSION_OUT', NULL, 2, 'INVESTMENT_COST', 'CREDIT', 'COST_RELIEVED', 'TRANSFER_OUT'),
    (NULL, 'CONVERSION_OUT', NULL, 3, 'INVESTMENT_AMORTIZATION', 'CREDIT', 'AMORTIZATION_RELIEVED', 'TRANSFER_OUT'),
    (NULL, 'CONVERSION_OUT', NULL, 4, 'UNREALIZED_APPRECIATION', 'CREDIT', 'UNREALIZED_REVERSAL', 'TRANSFER_OUT'),
    (NULL, 'EXERCISE_OUT', NULL, 1, 'TRANSFER_CLEARING', 'DEBIT', 'PROCEEDS', 'TRANSFER_OUT'),
    (NULL, 'EXERCISE_OUT', NULL, 2, 'INVESTMENT_COST', 'CREDIT', 'COST_RELIEVED', 'TRANSFER_OUT'),
    (NULL, 'EXERCISE_OUT', NULL, 3, 'INVESTMENT_AMORTIZATION', 'CREDIT', 'AMORTIZATION_RELIEVED', 'TRANSFER_OUT'),
    (NULL, 'EXERCISE_OUT', NULL, 4, 'UNREALIZED_APPRECIATION', 'CREDIT', 'UNREALIZED_REVERSAL', 'TRANSFER_OUT'),
    (NULL, 'TRANSFER_IN', NULL, 1, 'INVESTMENT_COST', 'DEBIT', 'COST', 'TRANSFER_IN'),
    (NULL, 'TRANSFER_IN', NULL, 2, 'INVESTMENT_AMORTIZATION', 'DEBIT', 'AMORTIZATION', 'TRANSFER_IN'),
    (NULL, 'TRANSFER_IN', NULL, 3, 'UNREALIZED_APPRECIATION', 'DEBIT', 'UNREALIZED', 'TRANSFER_IN'),
    (NULL, 'TRANSFER_IN', NULL, 4, 'TRANSFER_CLEARING', 'CREDIT', 'PROCEEDS', 'TRANSFER_IN'),
    (NULL, 'RESTRUCTURE_IN', NULL, 1, 'INVESTMENT_COST', 'DEBIT', 'COST', 'TRANSFER_IN'),
    (NULL, 'RESTRUCTURE_IN', NULL, 2, 'INVESTMENT_AMORTIZATION', 'DEBIT', 'AMORTIZATION', 'TRANSFER_IN'),
    (NULL, 'RESTRUCTURE_IN', NULL, 3, 'UNREALIZED_APPRECIATION', 'DEBIT', 'UNREALIZED', 'TRANSFER_IN'),
    (NULL, 'RESTRUCTURE_IN', NULL, 4, 'TRANSFER_CLEARING', 'CREDIT', 'PROCEEDS', 'TRANSFER_IN'),
    (NULL, 'CONVERSION_IN', NULL, 1, 'INVESTMENT_COST', 'DEBIT', 'COST', 'TRANSFER_IN'),
    (NULL, 'CONVERSION_IN', NULL, 2, 'INVESTMENT_AMORTIZATION', 'DEBIT', 'AMORTIZATION', 'TRANSFER_IN'),
    (NULL, 'CONVERSION_IN', NULL, 3, 'UNREALIZED_APPRECIATION', 'DEBIT', 'UNREALIZED', 'TRANSFER_IN'),
    (NULL, 'CONVERSION_IN', NULL, 4, 'TRANSFER_CLEARING', 'CREDIT', 'PROCEEDS', 'TRANSFER_IN'),
    (NULL, 'EXERCISE_IN', NULL, 1, 'INVESTMENT_COST', 'DEBIT', 'COST', 'TRANSFER_IN'),
    (NULL, 'EXERCISE_IN', NULL, 2, 'INVESTMENT_AMORTIZATION', 'DEBIT', 'AMORTIZATION', 'TRANSFER_IN'),
    (NULL, 'EXERCISE_IN', NULL, 3, 'UNREALIZED_APPRECIATION', 'DEBIT', 'UNREALIZED', 'TRANSFER_IN'),
    (NULL, 'EXERCISE_IN', NULL, 4, 'TRANSFER_CLEARING', 'CREDIT', 'PROCEEDS', 'TRANSFER_IN'),
    (NULL, 'INTEREST_WRITE_OFF', 'GAAP', 1, 'INTEREST_INCOME', 'DEBIT', 'INCOME', 'INTEREST_WRITTEN_OFF'),
    (NULL, 'INTEREST_WRITE_OFF', 'GAAP', 2, 'INTEREST_RECEIVABLE', 'CREDIT', 'INCOME', 'INTEREST_WRITTEN_OFF'),
    (NULL, 'INTEREST_RESERVE', 'GAAP', 1, 'INTEREST_INCOME', 'DEBIT', 'INCOME', 'INTEREST_RESERVED'),
    (NULL, 'INTEREST_RESERVE', 'GAAP', 2, 'INTEREST_RESERVE', 'CREDIT', 'INCOME', 'INTEREST_RESERVED'),
    (NULL, 'INTEREST_RESERVE_RELEASE', 'GAAP', 1, 'INTEREST_RESERVE', 'DEBIT', 'INCOME', 'RESERVE_RELEASED'),
    (NULL, 'INTEREST_RESERVE_RELEASE', 'GAAP', 2, 'INTEREST_INCOME', 'CREDIT', 'INCOME', 'RESERVE_RELEASED'),
    (NULL, 'NON_ACCRUAL_REVERSAL', 'GAAP', 1, 'INTEREST_INCOME', 'DEBIT', 'INCOME', 'NON_ACCRUAL_REVERSED'),
    (NULL, 'NON_ACCRUAL_REVERSAL', 'GAAP', 2, 'INTEREST_RECEIVABLE', 'CREDIT', 'INCOME', 'NON_ACCRUAL_REVERSED'),
    (NULL, 'NON_ACCRUAL_PIK_REVERSAL', 'GAAP', 1, 'PIK_INCOME', 'DEBIT', 'INCOME', 'PIK_NON_ACCRUAL_REVERSED'),
    (NULL, 'NON_ACCRUAL_PIK_REVERSAL', 'GAAP', 2, 'PIK_RECEIVABLE', 'CREDIT', 'INCOME', 'PIK_NON_ACCRUAL_REVERSED'),
    (NULL, 'INTEREST_ON_NON_ACCRUAL', 'GAAP', 1, 'CASH', 'DEBIT', 'INCOME', 'INTEREST_ON_NON_ACCRUAL'),
    (NULL, 'INTEREST_ON_NON_ACCRUAL', 'GAAP', 2, 'INTEREST_INCOME', 'CREDIT', 'INCOME', 'INTEREST_ON_NON_ACCRUAL'),
    (NULL, 'CASH_SETTLED', NULL, 1, 'CASH', 'DEBIT', 'BANK', 'BANK_CONFIRMED'),
    (NULL, 'CASH_SETTLED', NULL, 2, 'CASH_AWAITING_BANK', 'CREDIT', 'EXPECTED', 'BANK_CONFIRMED'),
    (NULL, 'CASH_SETTLED', NULL, 3, 'CASH_DIFFERENCE', 'DEBIT', 'DIFFERENCE', 'BANK_DIFFERENCE'),
    (NULL, 'TRANSFER_INTEREST_OUT', NULL, 1, 'TRANSFER_CLEARING', 'DEBIT', 'AMOUNT', 'TRANSFER_OUT'),
    (NULL, 'TRANSFER_INTEREST_OUT', NULL, 2, 'INTEREST_RECEIVABLE', 'CREDIT', 'AMOUNT', 'TRANSFER_OUT'),
    (NULL, 'TRANSFER_INTEREST_IN', NULL, 1, 'INTEREST_RECEIVABLE', 'DEBIT', 'AMOUNT', 'TRANSFER_IN'),
    (NULL, 'TRANSFER_INTEREST_IN', NULL, 2, 'TRANSFER_CLEARING', 'CREDIT', 'AMOUNT', 'TRANSFER_IN'),
    (NULL, 'EXCHANGE_SALE', NULL, 1, 'TRANSFER_CLEARING', 'DEBIT', 'PROCEEDS', 'SALE'),
    (NULL, 'EXCHANGE_SALE', NULL, 2, 'INVESTMENT_COST', 'CREDIT', 'COST_RELIEVED', 'SALE'),
    (NULL, 'EXCHANGE_SALE', NULL, 3, 'REALIZED_GAIN', 'CREDIT', 'GAIN', 'REALIZED_GAIN'),
    (NULL, 'EXCHANGE_SALE', 'GAAP', 1, 'TRANSFER_CLEARING', 'DEBIT', 'PROCEEDS', 'SALE'),
    (NULL, 'EXCHANGE_SALE', 'GAAP', 2, 'INVESTMENT_COST', 'CREDIT', 'COST_RELIEVED', 'SALE'),
    (NULL, 'EXCHANGE_SALE', 'GAAP', 3, 'REALIZED_GAIN', 'CREDIT', 'GAIN', 'REALIZED_GAIN'),
    (NULL, 'EXCHANGE_SALE', 'GAAP', 4, 'UNREALIZED_GAIN', 'DEBIT', 'UNREALIZED_REVERSAL', 'UNREALIZED_REVERSED'),
    (NULL, 'EXCHANGE_SALE', 'GAAP', 5, 'UNREALIZED_APPRECIATION', 'CREDIT', 'UNREALIZED_REVERSAL', 'UNREALIZED_REVERSED'),
    (NULL, 'EXCHANGE_SALE', 'GAAP', 6, 'INVESTMENT_AMORTIZATION', 'CREDIT', 'AMORTIZATION_RELIEVED', 'SALE'),
    (NULL, 'EXCHANGE_PURCHASE', NULL, 1, 'INVESTMENT_COST', 'DEBIT', 'COST', 'PURCHASE'),
    (NULL, 'EXCHANGE_PURCHASE', NULL, 2, 'TRANSFER_CLEARING', 'CREDIT', 'COST', 'PURCHASE'),
    (NULL, 'TRANSACTION_COST', NULL, 1, 'INVESTMENT_COST', 'DEBIT', 'COST', 'COST_CAPITALIZED'),
    (NULL, 'TRANSACTION_COST', NULL, 2, 'CASH', 'CREDIT', 'COST', 'COST_CAPITALIZED'),
    (NULL, 'DEAL_EXPENSE', NULL, 1, 'DEAL_EXPENSE', 'DEBIT', 'INCOME', 'DEAL_EXPENSE'),
    (NULL, 'DEAL_EXPENSE', NULL, 2, 'CASH', 'CREDIT', 'INCOME', 'DEAL_EXPENSE'),
    (NULL, 'RETURN_OF_CAPITAL', NULL, 1, 'CASH', 'DEBIT', 'PROCEEDS', 'RETURN_OF_CAPITAL'),
    (NULL, 'RETURN_OF_CAPITAL', NULL, 2, 'INVESTMENT_COST', 'CREDIT', 'COST_RELIEVED', 'RETURN_OF_CAPITAL'),
    (NULL, 'RETURN_OF_CAPITAL', NULL, 3, 'REALIZED_GAIN', 'CREDIT', 'GAIN', 'REALIZED_GAIN'),
    (NULL, 'REDEMPTION', NULL, 1, 'CASH', 'DEBIT', 'PROCEEDS', 'SALE'),
    (NULL, 'REDEMPTION', NULL, 2, 'INVESTMENT_COST', 'CREDIT', 'COST_RELIEVED', 'SALE'),
    (NULL, 'REDEMPTION', NULL, 3, 'REALIZED_GAIN', 'CREDIT', 'GAIN', 'REALIZED_GAIN'),
    (NULL, 'REDEMPTION', 'GAAP', 1, 'CASH', 'DEBIT', 'PROCEEDS', 'SALE'),
    (NULL, 'REDEMPTION', 'GAAP', 2, 'INVESTMENT_COST', 'CREDIT', 'COST_RELIEVED', 'SALE'),
    (NULL, 'REDEMPTION', 'GAAP', 3, 'REALIZED_GAIN', 'CREDIT', 'GAIN', 'REALIZED_GAIN'),
    (NULL, 'REDEMPTION', 'GAAP', 4, 'UNREALIZED_GAIN', 'DEBIT', 'UNREALIZED_REVERSAL', 'UNREALIZED_REVERSED'),
    (NULL, 'REDEMPTION', 'GAAP', 5, 'UNREALIZED_APPRECIATION', 'CREDIT', 'UNREALIZED_REVERSAL', 'UNREALIZED_REVERSED'),
    (NULL, 'REDEMPTION', 'GAAP', 6, 'INVESTMENT_AMORTIZATION', 'CREDIT', 'AMORTIZATION_RELIEVED', 'SALE'),
    (NULL, 'REDEMPTION', 'GAAP', 7, 'ESCROW_RECEIVABLE', 'DEBIT', 'DEFERRED_PROCEEDS', 'SALE_PROCEEDS_DEFERRED'),
    (NULL, 'WRITE_OFF', NULL, 1, 'CASH', 'DEBIT', 'PROCEEDS', 'WRITTEN_OFF'),
    (NULL, 'WRITE_OFF', NULL, 2, 'INVESTMENT_COST', 'CREDIT', 'COST_RELIEVED', 'WRITTEN_OFF'),
    (NULL, 'WRITE_OFF', NULL, 3, 'REALIZED_GAIN', 'CREDIT', 'GAIN', 'REALIZED_GAIN'),
    (NULL, 'WRITE_OFF', 'GAAP', 1, 'CASH', 'DEBIT', 'PROCEEDS', 'WRITTEN_OFF'),
    (NULL, 'WRITE_OFF', 'GAAP', 2, 'INVESTMENT_COST', 'CREDIT', 'COST_RELIEVED', 'WRITTEN_OFF'),
    (NULL, 'WRITE_OFF', 'GAAP', 3, 'REALIZED_GAIN', 'CREDIT', 'GAIN', 'REALIZED_GAIN'),
    (NULL, 'WRITE_OFF', 'GAAP', 4, 'UNREALIZED_GAIN', 'DEBIT', 'UNREALIZED_REVERSAL', 'UNREALIZED_REVERSED'),
    (NULL, 'WRITE_OFF', 'GAAP', 5, 'UNREALIZED_APPRECIATION', 'CREDIT', 'UNREALIZED_REVERSAL', 'UNREALIZED_REVERSED'),
    (NULL, 'WRITE_OFF', 'GAAP', 6, 'INVESTMENT_AMORTIZATION', 'CREDIT', 'AMORTIZATION_RELIEVED', 'WRITTEN_OFF'),
    (NULL, 'WRITE_OFF', 'GAAP', 7, 'ESCROW_RECEIVABLE', 'DEBIT', 'DEFERRED_PROCEEDS', 'SALE_PROCEEDS_DEFERRED'),
    (NULL, 'DIVIDEND_DECLARED', 'GAAP', 1, 'DIVIDEND_RECEIVABLE', 'DEBIT', 'INCOME', 'DIVIDEND_INCOME'),
    (NULL, 'DIVIDEND_DECLARED', 'GAAP', 2, 'DIVIDEND_INCOME', 'CREDIT', 'INCOME', 'DIVIDEND_INCOME'),
    (NULL, 'DIVIDEND', 'GAAP', 1, 'CASH', 'DEBIT', 'INCOME', 'DIVIDEND_RECEIVED'),
    (NULL, 'DIVIDEND', 'GAAP', 2, 'DIVIDEND_RECEIVABLE', 'CREDIT', 'RECEIVABLE_SETTLED', 'DIVIDEND_RECEIVED'),
    (NULL, 'DIVIDEND', 'GAAP', 3, 'DIVIDEND_INCOME', 'CREDIT', 'INCOME_UNDECLARED', 'DIVIDEND_INCOME'),
    (NULL, 'DIVIDEND_WRITE_OFF', 'GAAP', 1, 'DIVIDEND_INCOME', 'DEBIT', 'RECEIVABLE_SETTLED', 'DIVIDEND_WRITTEN_OFF'),
    (NULL, 'DIVIDEND_WRITE_OFF', 'GAAP', 2, 'DIVIDEND_RECEIVABLE', 'CREDIT', 'RECEIVABLE_SETTLED', 'DIVIDEND_WRITTEN_OFF'),
    (NULL, 'WITHHOLDING_TAX', NULL, 1, 'WITHHOLDING_TAX', 'DEBIT', 'INCOME', 'TAX_WITHHELD'),
    (NULL, 'WITHHOLDING_TAX', NULL, 2, 'DIVIDEND_INCOME', 'CREDIT', 'INCOME', 'DIVIDEND_INCOME'),
    (NULL, 'WITHHOLDING_TAX', 'GAAP', 1, 'WITHHOLDING_TAX', 'DEBIT', 'INCOME', 'TAX_WITHHELD'),
    (NULL, 'WITHHOLDING_TAX', 'GAAP', 2, 'DIVIDEND_RECEIVABLE', 'CREDIT', 'RECEIVABLE_SETTLED', 'DIVIDEND_RECEIVED'),
    (NULL, 'WITHHOLDING_TAX', 'GAAP', 3, 'DIVIDEND_INCOME', 'CREDIT', 'INCOME_UNDECLARED', 'DIVIDEND_INCOME'),
    (NULL, 'PREFERRED_DIVIDEND_ACCRUAL', 'GAAP', 1, 'DIVIDEND_RECEIVABLE', 'DEBIT', 'INCOME', 'DIVIDEND_INCOME'),
    (NULL, 'PREFERRED_DIVIDEND_ACCRUAL', 'GAAP', 2, 'DIVIDEND_INCOME', 'CREDIT', 'INCOME', 'DIVIDEND_INCOME'),
    (NULL, 'PREFERRED_PIK_ACCRUAL', 'GAAP', 1, 'PIK_RECEIVABLE', 'DEBIT', 'INCOME', 'PIK_DIVIDEND_INCOME'),
    (NULL, 'PREFERRED_PIK_ACCRUAL', 'GAAP', 2, 'PIK_DIVIDEND_INCOME', 'CREDIT', 'INCOME', 'PIK_DIVIDEND_INCOME'),
    (NULL, 'PIK_DIVIDEND', 'GAAP', 1, 'INVESTMENT_COST', 'DEBIT', 'INCOME', 'PIK_DIVIDEND'),
    (NULL, 'PIK_DIVIDEND', 'GAAP', 2, 'PIK_DIVIDEND_INCOME', 'CREDIT', 'INCOME', 'PIK_DIVIDEND'),
    (NULL, 'ESCROW_RELEASE', NULL, 1, 'CASH', 'DEBIT', 'INCOME', 'ESCROW_RELEASED'),
    (NULL, 'ESCROW_RELEASE', NULL, 2, 'REALIZED_GAIN', 'CREDIT', 'INCOME', 'REALIZED_GAIN'),
    (NULL, 'ESCROW_RELEASE', 'GAAP', 1, 'CASH', 'DEBIT', 'INCOME', 'ESCROW_RELEASED'),
    (NULL, 'ESCROW_RELEASE', 'GAAP', 2, 'ESCROW_RECEIVABLE', 'CREDIT', 'RECEIVABLE_SETTLED', 'ESCROW_RELEASED'),
    (NULL, 'ESCROW_RELEASE', 'GAAP', 3, 'REALIZED_GAIN', 'CREDIT', 'INCOME_UNDECLARED', 'REALIZED_GAIN'),
    (NULL, 'ESCROW_WRITE_OFF', 'GAAP', 1, 'REALIZED_GAIN', 'DEBIT', 'RECEIVABLE_SETTLED', 'REALIZED_GAIN'),
    (NULL, 'ESCROW_WRITE_OFF', 'GAAP', 2, 'ESCROW_RECEIVABLE', 'CREDIT', 'RECEIVABLE_SETTLED', 'ESCROW_WRITTEN_OFF'),
    (NULL, 'EARNOUT', NULL, 1, 'CASH', 'DEBIT', 'INCOME', 'EARNOUT'),
    (NULL, 'EARNOUT', NULL, 2, 'REALIZED_GAIN', 'CREDIT', 'INCOME', 'REALIZED_GAIN'),
    (NULL, 'SALE_COST', NULL, 1, 'REALIZED_GAIN', 'DEBIT', 'INCOME', 'REALIZED_GAIN'),
    (NULL, 'SALE_COST', NULL, 2, 'CASH', 'CREDIT', 'INCOME', 'SALE_COST'),
    (NULL, 'EXERCISE_IN', NULL, 5, 'INVESTMENT_COST', 'DEBIT', 'AMOUNT', 'PURCHASE'),
    (NULL, 'EXERCISE_IN', NULL, 6, 'CASH', 'CREDIT', 'AMOUNT', 'PURCHASE');

-- The cash flow types the event types above take that the CASHFLOW_TYPE list did not have: a
-- commitment fee received, interest paid by a draw (loan-funded interest), and a commitment raised or
-- cut (memo, no cash), and the fees that adjust a loan's yield: one paid up front and one paid on
-- repayment, and a bond trade's accrued interest paid or received as its own cash flow. The alternate
-- names sit on each as synonyms.
INSERT INTO metadata_register.reference_list_values (list_id, value_code, value_label, display_order, synonyms)
SELECT rl.id, v.code, v.label, v.ord, v.syn::JSONB
FROM metadata_register.reference_lists rl
JOIN (VALUES
    ('COMMITMENT_FEE', 'Commitment fee', 11, '["Unused fee", "Undrawn fee", "Unfunded fee", "Commitment fee received"]'),
    ('LOAN_FUNDED_INTEREST', 'Loan-funded interest', 12, '["LFI", "Interest funded by a draw", "Capitalized interest draw"]'),
    ('COMMITMENT_INCREASE', 'Commitment increase', 13, '["Upsize", "Incremental commitment"]'),
    ('COMMITMENT_DECREASE', 'Commitment decrease', 14, '["Commitment reduction", "Commitment termination", "Downsize"]'),
    ('UPFRONT_FEE', 'Up-front fee', 15, '["Closing fee", "Arrangement fee", "Underwriting fee"]'),
    ('EXIT_FEE', 'Exit fee', 16, '["Back-end fee", "Backend fee", "End of term fee"]'),
    ('PURCHASED_INTEREST', 'Accrued interest bought', 17, '["Purchased interest", "Accrued interest purchased", "Interest paid on purchase"]'),
    ('SOLD_INTEREST', 'Accrued interest sold', 18, '["Sold interest", "Accrued interest sold", "Interest received on sale"]'),
    ('TRANSFER_OUT', 'Transfer out', 19, '["Cross trade out", "Transferred out", "Transfer to another fund"]'),
    ('TRANSFER_IN', 'Transfer in', 20, '["Cross trade in", "Transferred in", "Transfer from another fund"]'),
    ('RESTRUCTURE_OUT', 'Restructured out', 21, '["Restructuring out", "Exchanged out at carrying value"]'),
    ('RESTRUCTURE_IN', 'Restructured into', 22, '["Restructuring in", "New tranche from a restructuring"]'),
    ('EXCHANGE_SALE', 'Exchange out at fair value', 23, '["Exchange sale", "Extinguished in a restructuring"]'),
    ('EXCHANGE_PURCHASE', 'Exchange into at fair value', 24, '["Exchange purchase", "New tranche at fair value"]'),
    ('INTEREST_WRITE_OFF', 'Interest written off', 25, '["Write-off of accrued interest", "Interest write-off", "Uncollectible interest"]'),
    ('INTEREST_RESERVE', 'Interest reserved', 26, '["Interest reserve", "Reserve against accrued interest"]'),
    ('INTEREST_RESERVE_RELEASE', 'Interest reserve released', 27, '["Reserve release", "Release of interest reserve"]'),
    -- OID and an origination fee are a discount to the price, kept apart from other up-front fees (event type OID).
    ('OID', 'OID', 28, '["Original issue discount", "Original issue discount fee"]'),
    ('ORIGINATION_FEE', 'Origination fee', 29, '["Origination fees", "Loan origination fee"]'),
    -- Equity (docs/INVESTMENT_ACCOUNTING.md, "Equity investments"): what a shareholding needs beyond a
    -- purchase, a sale and a dividend.
    ('TRANSACTION_COST', 'Transaction cost capitalized', 30, '["Deal cost", "Capitalized cost", "Acquisition cost", "Price adjustment paid"]'),
    ('DEAL_EXPENSE', 'Deal cost expensed', 31, '["Broken deal cost", "Dead deal cost", "Abort cost"]'),
    ('RETURN_OF_CAPITAL', 'Return of capital', 32, '["Capital distribution", "Return of cost", "Price adjustment received"]'),
    ('SHARE_REDEMPTION', 'Shares redeemed', 33, '["Share buyback", "Tender offer", "Redemption of shares"]'),
    ('WRITE_OFF', 'Investment written off', 34, '["Worthless", "Written off", "Full write-off"]'),
    ('STOCK_SPLIT', 'Stock split', 35, '["Stock dividend", "Bonus issue", "Share split"]'),
    ('REVERSE_SPLIT', 'Reverse stock split', 36, '["Share consolidation", "Reverse split"]'),
    ('DIVIDEND_DECLARED', 'Dividend declared', 37, '["Declared dividend", "Dividend receivable"]'),
    ('DIVIDEND_WRITE_OFF', 'Declared dividend written off', 38, '["Dividend write-off", "Dividend cancelled"]'),
    ('PIK_DIVIDEND', 'Dividend paid in shares', 39, '["Dividend in kind", "PIK dividend", "Scrip dividend"]'),
    ('WITHHOLDING_TAX', 'Tax withheld on a dividend', 40, '["Dividend tax", "Withholding tax", "Tax withheld at source"]'),
    ('ESCROW_RELEASE', 'Escrow released', 41, '["Holdback release", "Deferred consideration", "Escrow receipt"]'),
    ('ESCROW_WRITE_OFF', 'Escrow written off', 42, '["Escrow claim", "Escrow forfeited", "Holdback lost"]'),
    ('EARNOUT', 'Earn-out received', 43, '["Earn out", "Contingent consideration"]'),
    ('SALE_COST', 'Cost of a sale', 44, '["Selling cost", "Exit cost", "Sale expenses"]'),
    ('CONVERSION_OUT', 'Converted out', 45, '["Conversion out", "Converted from this share class"]'),
    ('CONVERSION_IN', 'Converted into', 46, '["Conversion in", "Converted into this share class"]'),
    ('EXERCISE_OUT', 'Warrant exercised', 47, '["Warrant exercised", "Option exercised", "Exercise out"]'),
    ('EXERCISE_IN', 'Shares from an exercise', 48, '["Warrant exercise", "Exercise in", "Strike paid", "Shares received on exercise"]')
) AS v(code, label, ord, syn) ON TRUE
WHERE rl.list_code = 'CASHFLOW_TYPE'
ON CONFLICT (list_id, value_code) DO UPDATE
SET value_label = EXCLUDED.value_label,
    display_order = EXCLUDED.display_order,
    synonyms = EXCLUDED.synonyms;

-- A cash flow a workflow booked and then rolled back (20261215100000): kept on file, read by no ledger.
INSERT INTO metadata_register.reference_list_values (list_id, value_code, value_label, display_order, synonyms)
SELECT rl.id, 'REVERSED', 'Rolled back', 4, '["Reversed", "Rolled back", "Booked in error"]'::JSONB
FROM metadata_register.reference_lists rl
WHERE rl.list_code = 'PAYMENT_STATUS'
ON CONFLICT (list_id, value_code) DO UPDATE
SET value_label = EXCLUDED.value_label,
    display_order = EXCLUDED.display_order,
    synonyms = EXCLUDED.synonyms;

-- Figures on each position (20261213120000): the source they are written as, what each adds up,
-- and an attribute per basis and measure (ACCT_<BASIS>_<MEASURE>). Roles are debit positive.
INSERT INTO entity_instances.source_registry (source_code, source_name, source_type, feed_frequency, precedence_rank, is_active, is_protected, metadata)
VALUES ('ACCOUNTING', 'Accounting engine', 'CALCULATED', 'ON_DEMAND', 100, TRUE, TRUE, '{"color":"#475569"}'::jsonb)
ON CONFLICT (source_code) DO UPDATE SET source_name = EXCLUDED.source_name;

INSERT INTO accounting.measures (code, label, description, kind, roles, role_sign, adds_face, display_order) VALUES
    ('COST', 'Cost', 'Cost of the lots held: paid on purchases and capitalized, less cost relieved on sales and paydowns.',
     'BALANCE', '{INVESTMENT_COST}', 1, FALSE, 1),
    ('AMORTIZED_COST', 'Amortized Cost', 'Cost plus the discount or premium amortized to date.',
     'BALANCE', '{INVESTMENT_COST,INVESTMENT_AMORTIZATION}', 1, FALSE, 2),
    ('UNAMORTIZED_DISCOUNT', 'Unamortized Discount', 'Funded par less amortized cost: the discount (or, negative, the premium) still to amortize.',
     'BALANCE', '{INVESTMENT_COST,INVESTMENT_AMORTIZATION}', -1, TRUE, 3),
    ('ACCRUED_INTEREST', 'Accrued Interest', 'Interest earned and not yet received.',
     'BALANCE', '{INTEREST_RECEIVABLE}', 1, FALSE, 4),
    ('REALIZED_GAIN', 'Realized Gain', 'Gains less losses realized on sales and paydowns to date.',
     'BALANCE', '{REALIZED_GAIN}', -1, FALSE, 5),
    ('UNREALIZED_GAIN', 'Unrealized Gain', 'Fair value over amortized cost, from the marks.',
     'BALANCE', '{UNREALIZED_APPRECIATION}', 1, FALSE, 6),
    ('FUNDED_PAR', 'Funded Par', 'Face held: bought, drawn and capitalized, less sold and paid down.',
     'BALANCE', '{}', 1, TRUE, 7),
    ('MODE', 'Accounting Mode', 'How the engine keeps the position: reporting only, shadow, or book of record.',
     'MODE', '{}', 1, FALSE, 8)
ON CONFLICT (code) DO UPDATE
SET label = EXCLUDED.label, description = EXCLUDED.description, kind = EXCLUDED.kind, roles = EXCLUDED.roles,
    role_sign = EXCLUDED.role_sign, adds_face = EXCLUDED.adds_face, display_order = EXCLUDED.display_order;

SELECT accounting.register_basis_attributes(code) FROM (SELECT DISTINCT code FROM accounting.bases) b;

-- The watch (20261213130000): the links from each kind of record that feeds a book to the book, as the
-- engine reads them (packages/graphql/src/lib/accounting/store.ts), and its schedule, every minute.
INSERT INTO accounting.watch_paths (domain_code, path, note) VALUES
    ('POSITION', '[{"relationship_code": "POSITION_FUND", "direction": "UP"}]', 'A position, to its fund.'),
    ('CASH_FLOW', '[{"relationship_code": "POSITION_CASHFLOW", "direction": "UP"}, {"relationship_code": "POSITION_FUND", "direction": "UP"}]',
     'A cash flow, to its position, to its fund.'),
    ('SECURITY', '[{"relationship_code": "POSITION_SECURITY", "direction": "UP"}, {"relationship_code": "POSITION_FUND", "direction": "UP"}]',
     'A security (its terms and prices), to each position in it, to their funds.'),
    ('CREDIT_FACILITY', '[{"relationship_code": "FACILITY_FUND", "direction": "UP"}]', 'A credit facility, to the fund that borrows on it.'),
    ('FACILITY_DRAW', '[{"relationship_code": "FACDRAW_FACILITY", "direction": "UP"}, {"relationship_code": "FACILITY_FUND", "direction": "UP"}]',
     'A draw or repayment, to its facility, to the fund.'),
    ('CASH_MATCH', '[{"relationship_code": "MATCH_CASHFLOW", "direction": "DOWN"}, {"relationship_code": "POSITION_CASHFLOW", "direction": "UP"}, {"relationship_code": "POSITION_FUND", "direction": "UP"}]',
     'A cash rec pair, to its cash flows, to their positions, to the fund (20270240100000).')
ON CONFLICT (domain_code) DO UPDATE SET path = EXCLUDED.path, note = EXCLUDED.note;

INSERT INTO ops.job_schedules (client_id, schedule_code, schedule_name, job_type, payload, cron_expression, timezone, is_active, max_attempts, next_run_at, created_by)
SELECT NULL, 'ACCOUNTING_WATCH', 'Accounting watch', 'accounting.watch', '{}'::JSONB, '* * * * *', 'UTC', TRUE, 1, NOW(), NULL
WHERE NOT EXISTS (SELECT 1 FROM ops.job_schedules WHERE client_id IS NULL AND schedule_code = 'ACCOUNTING_WATCH');

-- Elections on a book, facility or position (20261213140000), an attribute per basis and election.
INSERT INTO accounting.policy_keys (code, label, description, display_order) VALUES
    ('TRADE_RECOGNITION', 'Trade Recognition', 'Whether a trade is booked on its trade date or its settle date.', 1),
    ('LOT_RELIEF', 'Lot Relief', 'Which lots a sale relieves first (FIFO, LIFO, highest cost and so on).', 2),
    ('PAYDOWN_RELIEF', 'Paydown Relief', 'Which lots a paydown relieves (pro rata, FIFO and so on).', 3),
    ('AMORTIZATION_METHOD', 'Amortization Method', 'How a discount or premium is amortized: effective interest, straight line, or not at all.', 4),
    ('AMORTIZATION_RECAST', 'Amortization Recast', 'Whether a change to the cash flows recasts the yield from now on (prospective) or from the start (retrospective).', 5)
ON CONFLICT (code) DO UPDATE SET label = EXCLUDED.label, description = EXCLUDED.description, display_order = EXCLUDED.display_order;

SELECT accounting.register_basis_elections(code) FROM (SELECT DISTINCT code FROM accounting.bases) b;

-- The fund's own books (docs/FUND_ACCOUNTING.md, sections 1 and 2): the accounts a fund book needs beyond
-- the investment book, each with the part of the fund's books it belongs to, and the clearing account an
-- administrator's entries settle through. Needs migration 20270110140000_accounting_fund_book.
INSERT INTO accounting.account_roles (code, label, description) VALUES
    ('ADMIN_CLEARING', 'Administrator clearing', 'The other side of an administrator''s journal line that touches an account kept here, and of our own cash movements when the administrator keeps the cash. Our event and the administrator''s entry for the same cash clear it; a balance left is a timing break.')
ON CONFLICT (code) DO UPDATE SET label = EXCLUDED.label, description = EXCLUDED.description;

INSERT INTO accounting.accounts (client_id, code, name, account_type, parent_code, is_control, is_header, fund_part) VALUES
    (NULL, '1195', 'Administrator clearing', 'ASSET', '11', FALSE, FALSE, 'INVESTMENTS'),
    (NULL, '14', 'Other assets', 'ASSET', '1', FALSE, TRUE, 'FEES'),
    (NULL, '1400', 'Capital contributions receivable', 'ASSET', '14', FALSE, FALSE, 'CAPITAL'),
    (NULL, '1450', 'Prepaid expenses and other assets', 'ASSET', '14', FALSE, FALSE, 'FEES'),
    (NULL, '2300', 'Management fee payable', 'LIABILITY', '2', FALSE, FALSE, 'FEES'),
    (NULL, '2350', 'Carried interest payable', 'LIABILITY', '2', FALSE, FALSE, 'CARRY'),
    (NULL, '2400', 'Distributions payable', 'LIABILITY', '2', FALSE, FALSE, 'CAPITAL'),
    (NULL, '2450', 'Capital received in advance', 'LIABILITY', '2', FALSE, FALSE, 'CAPITAL'),
    (NULL, '31', 'Partners'' capital', 'EQUITY', '3', FALSE, TRUE, 'CAPITAL'),
    (NULL, '3100', 'Capital contributions', 'EQUITY', '31', FALSE, FALSE, 'CAPITAL'),
    (NULL, '3200', 'Distributions', 'EQUITY', '31', FALSE, FALSE, 'CAPITAL'),
    (NULL, '3300', 'Accumulated net results', 'EQUITY', '31', FALSE, FALSE, 'ALLOCATION'),
    (NULL, '3400', 'Syndication and offering costs', 'EQUITY', '31', FALSE, FALSE, 'CAPITAL'),
    (NULL, '4700', 'Other income', 'INCOME', '4', FALSE, FALSE, 'FEES'),
    (NULL, '5200', 'Management fees', 'EXPENSE', '5', FALSE, FALSE, 'FEES'),
    (NULL, '5300', 'Professional fees', 'EXPENSE', '5', FALSE, FALSE, 'FEES'),
    (NULL, '5310', 'Administration fees', 'EXPENSE', '5', FALSE, FALSE, 'FEES'),
    (NULL, '5400', 'Carried interest', 'EXPENSE', '5', FALSE, FALSE, 'CARRY'),
    (NULL, '5500', 'Organizational costs', 'EXPENSE', '5', FALSE, FALSE, 'FEES')
ON CONFLICT ((COALESCE(client_id, '00000000-0000-0000-0000-000000000000'::UUID)), code)
DO UPDATE SET name = EXCLUDED.name, account_type = EXCLUDED.account_type, parent_code = EXCLUDED.parent_code, is_control = EXCLUDED.is_control,
              is_header = EXCLUDED.is_header, fund_part = EXCLUDED.fund_part;

-- The parts of the accounts the starting chart already had.
UPDATE accounting.accounts SET fund_part = v.part
FROM (VALUES ('10', 'CASH'), ('1000', 'CASH'), ('2100', 'FEES'), ('5', 'FEES'), ('5000', 'FEES')) AS v(code, part)
WHERE accounting.accounts.client_id IS NULL AND accounting.accounts.code = v.code AND accounting.accounts.fund_part <> v.part;

INSERT INTO accounting.account_map (client_id, basis_code, book_id, role_code, account_code) VALUES
    (NULL, NULL, NULL, 'ADMIN_CLEARING', '1195')
ON CONFLICT DO NOTHING;

-- Holdings between entities (docs/FUND_ACCOUNTING.md, section 3): where a holder carries its stake in
-- another entity, and where its share of that entity's result goes when the method does not keep the
-- result by class. Needs migration 20270110150000_accounting_entity_holdings.
INSERT INTO accounting.account_roles (code, label, description) VALUES
    ('AFFILIATE_INVESTMENT', 'Investment in affiliated entities', 'The holder''s carrying amount of its stake in another entity: its share of net assets at fair value, or cost plus its share of earnings less distributions under equity pickup.'),
    ('EQUITY_IN_EARNINGS', 'Equity in earnings of affiliated entities', 'The holder''s share of an investee''s net result for the period under equity pickup, as one line.'),
    ('AFFILIATE_UNREALIZED', 'Change in value of affiliated entities', 'The change in the holder''s share of an investee''s net assets under fair value, after the capital that moved between them.'),
    ('AFFILIATE_CAPITAL', 'Capital with affiliated entities', 'The other side of capital the holder put into or took out of an investee, until the cash events for it are booked.')
ON CONFLICT (code) DO UPDATE SET label = EXCLUDED.label, description = EXCLUDED.description;

INSERT INTO accounting.accounts (client_id, code, name, account_type, parent_code, is_control, is_header, fund_part) VALUES
    (NULL, '1250', 'Investments in affiliated entities', 'ASSET', '12', FALSE, FALSE, 'INVESTMENTS'),
    (NULL, '1260', 'Capital with affiliated entities, clearing', 'ASSET', '12', FALSE, FALSE, 'INVESTMENTS'),
    (NULL, '4400', 'Equity in earnings of affiliated entities', 'INCOME', '4', FALSE, FALSE, 'INVESTMENTS'),
    (NULL, '4650', 'Net change in value of affiliated entities', 'INCOME', '45', FALSE, FALSE, 'INVESTMENTS')
ON CONFLICT ((COALESCE(client_id, '00000000-0000-0000-0000-000000000000'::UUID)), code)
DO UPDATE SET name = EXCLUDED.name, account_type = EXCLUDED.account_type, parent_code = EXCLUDED.parent_code, is_control = EXCLUDED.is_control,
              is_header = EXCLUDED.is_header, fund_part = EXCLUDED.fund_part;

INSERT INTO accounting.account_map (client_id, basis_code, book_id, role_code, account_code) VALUES
    (NULL, NULL, NULL, 'AFFILIATE_INVESTMENT', '1250'),
    (NULL, NULL, NULL, 'AFFILIATE_CAPITAL', '1260'),
    (NULL, NULL, NULL, 'EQUITY_IN_EARNINGS', '4400'),
    (NULL, NULL, NULL, 'AFFILIATE_UNREALIZED', '4650')
ON CONFLICT DO NOTHING;

-- The owners' capital (docs/FUND_ACCOUNTING.md, section 4): the accounts a capital event books to where
-- the capital part of a fund's books is kept here. Needs migration 20270110160000_accounting_capital.
INSERT INTO accounting.account_roles (code, label, description) VALUES
    ('CALL_RECEIVABLE', 'Capital contributions receivable', 'What owners owe on capital calls made and not yet received.'),
    ('CONTRIBUTED_CAPITAL', 'Capital contributions', 'Capital called from the owners, from the day of the call.'),
    ('CAPITAL_DISTRIBUTIONS', 'Distributions', 'Distributions declared to the owners, from the day they are declared.'),
    ('DISTRIBUTION_PAYABLE', 'Distributions payable', 'Distributions declared to owners and not yet paid.'),
    ('MANAGEMENT_FEE_EXPENSE', 'Management fees', 'The management fee the fund bears. It is charged to the owners who bear it at their own rates, not shared like other results.')
ON CONFLICT (code) DO UPDATE SET label = EXCLUDED.label, description = EXCLUDED.description;

INSERT INTO accounting.account_map (client_id, basis_code, book_id, role_code, account_code) VALUES
    (NULL, NULL, NULL, 'CALL_RECEIVABLE', '1400'),
    (NULL, NULL, NULL, 'CONTRIBUTED_CAPITAL', '3100'),
    (NULL, NULL, NULL, 'CAPITAL_DISTRIBUTIONS', '3200'),
    (NULL, NULL, NULL, 'DISTRIBUTION_PAYABLE', '2400'),
    (NULL, NULL, NULL, 'MANAGEMENT_FEE_EXPENSE', '5200')
ON CONFLICT DO NOTHING;

-- Fees and carry (docs/FUND_ACCOUNTING.md, sections 7 and 8): where a fund's management fee and carried
-- interest accruals book. Needs migration 20270110180000_accounting_fees_and_carry.
INSERT INTO accounting.account_roles (code, label, description) VALUES
    ('MANAGEMENT_FEE_PAYABLE', 'Management fee payable', 'Management fees accrued and not yet paid to the manager.'),
    ('CARRY_EXPENSE', 'Carried interest', 'The period''s change in carried interest accrued: what the carry receiver would get on a liquidation at net assets, less what was accrued before.'),
    ('CARRY_PAYABLE', 'Carried interest payable', 'Carried interest accrued and not yet paid.')
ON CONFLICT (code) DO UPDATE SET label = EXCLUDED.label, description = EXCLUDED.description;

INSERT INTO accounting.account_map (client_id, basis_code, book_id, role_code, account_code) VALUES
    (NULL, NULL, NULL, 'MANAGEMENT_FEE_PAYABLE', '2300'),
    (NULL, NULL, NULL, 'CARRY_EXPENSE', '5400'),
    (NULL, NULL, NULL, 'CARRY_PAYABLE', '2350')
ON CONFLICT DO NOTHING;

-- The NAV chart line each shared account reports on in the fund's statements (migration
-- 20270250100000_statement_lines). A client's own account row carries its own.
-- standard-setup.ts STANDARD_STATEMENT_LINES holds the same pairs.
UPDATE accounting.accounts a
SET statement_line = s.line
FROM (VALUES
    ('1000', 'NAV_BS_CASH'),
    ('1010', 'NAV_BS_CASH'),
    ('1100', 'NAV_BS_RECEIVABLE'),
    ('1105', 'NAV_BS_RECEIVABLE'),
    ('1120', 'NAV_BS_RECEIVABLE'),
    ('1130', 'NAV_BS_RECEIVABLE'),
    ('1140', 'NAV_BS_RECEIVABLE'),
    ('1150', 'NAV_BS_RECEIVABLE'),
    ('1190', 'NAV_BS_OTHER_ASSETS'),
    ('1195', 'NAV_BS_OTHER_ASSETS'),
    ('1200', 'NAV_BS_INVESTMENTS'),
    ('1210', 'NAV_BS_INVESTMENTS'),
    ('1250', 'NAV_BS_INVESTMENTS'),
    ('1260', 'NAV_BS_INVESTMENTS'),
    ('1300', 'NAV_BS_INVESTMENTS'),
    ('1400', 'NAV_BS_SUBSCRIPTIONS_RECEIVABLE'),
    ('1450', 'NAV_BS_OTHER_ASSETS'),
    ('2000', 'NAV_BS_PAYABLE_PURCHASED'),
    ('2100', 'NAV_BS_ACCRUED_EXPENSES'),
    ('2150', 'NAV_BS_OTHER_LIABILITIES'),
    ('2200', 'NAV_BS_FACILITY'),
    ('2210', 'NAV_BS_INTEREST_PAYABLE'),
    ('2300', 'NAV_BS_ACCRUED_FEE'),
    ('2350', 'NAV_BS_ACCRUED_PERF'),
    ('2400', 'NAV_BS_DISTRIBUTION_PAYABLE'),
    ('2450', 'NAV_BS_OTHER_LIABILITIES'),
    ('3000', 'NAV_BS_CONTRIBUTIONS'),
    ('3100', 'NAV_BS_CONTRIBUTIONS'),
    ('3200', 'NAV_BS_DISTRIBUTIONS'),
    ('3300', 'NAV_BS_ACCUMULATED'),
    ('3400', 'NAV_BS_CONTRIBUTIONS'),
    ('4000', 'NAV_OP_CASH_INTEREST'),
    ('4050', 'NAV_OP_CASH_INTEREST'),
    ('4100', 'NAV_OP_FEE_INCOME'),
    ('4110', 'NAV_OP_FEE_INCOME'),
    ('4200', 'NAV_OP_CASH_INTEREST'),
    ('4210', 'NAV_OP_PIK'),
    ('4300', 'NAV_OP_PIK'),
    ('4400', 'NAV_OP_FEE_INCOME'),
    ('4500', 'NAV_OP_REALIZED'),
    ('4510', 'NAV_OP_REALIZED_OTHER'),
    ('4600', 'NAV_OP_UNREALIZED'),
    ('4610', 'NAV_OP_UNREALIZED_OTHER'),
    ('4650', 'NAV_OP_UNREALIZED'),
    ('4700', 'NAV_OP_FEE_INCOME'),
    ('5000', 'NAV_OP_OTHER'),
    ('5100', 'NAV_OP_FACILITY_INTEREST'),
    ('5110', 'NAV_OP_FACILITY_INTEREST'),
    ('5200', 'NAV_OP_MGMT_FEE'),
    ('5300', 'NAV_OP_PROFESSIONAL'),
    ('5310', 'NAV_OP_PROFESSIONAL'),
    ('5400', 'NAV_OP_INCENTIVE_FEE'),
    ('5500', 'NAV_OP_OTHER'),
    ('5600', 'NAV_OP_OTHER'),
    ('5700', 'NAV_OP_OTHER'),
    ('5710', 'NAV_OP_OTHER')
) AS s(code, line)
WHERE a.client_id IS NULL AND a.code = s.code;

-- Position adjustments (Accounting > Journals > Adjust a position): the control accounts kept line by
-- line, which a person may move for one position at a time with a reason. Cost, amortization and
-- unrealized are worked out from lots and marks and stay closed to them.
UPDATE accounting.accounts SET adjustable = TRUE
WHERE client_id IS NULL AND code IN ('1100', '1105', '1120', '1130', '1140', '1150');

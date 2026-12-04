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
-- 20261208100000_accounting_currency_fees, 20261209100000_accounting_borrowings and
-- 20261212100000_accounting_bond_coupons.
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
    (NULL, 'UPFRONT_FEE', 'Up-front fee received', 'POSITION', 'UPFRONT_FEE', '{UPFRONT_FEE,OID,ORIGINATION_FEE,CLOSING_FEE,ARRANGEMENT_FEE,UNDERWRITING_FEE}', FALSE),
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
    (NULL, 'BORROWING_FEE_ACCRUAL', 'Unused fee accrued', 'POSITION', 'BORROWING', '{}', FALSE)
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
    ('UNUSED_FEE_EXPENSE', 'Unused fee expense', 'The fee a facility charges on what is not drawn.')
ON CONFLICT (code) DO UPDATE SET label = EXCLUDED.label, description = EXCLUDED.description;

INSERT INTO accounting.accounts (client_id, code, name, account_type, parent_code, is_control, is_header) VALUES
    (NULL, '1', 'Assets', 'ASSET', NULL, FALSE, TRUE),
    (NULL, '10', 'Cash and cash equivalents', 'ASSET', '1', FALSE, TRUE),
    (NULL, '1000', 'Cash', 'ASSET', '10', FALSE, FALSE),
    (NULL, '11', 'Receivables', 'ASSET', '1', FALSE, TRUE),
    (NULL, '1100', 'Interest receivable', 'ASSET', '11', TRUE, FALSE),
    (NULL, '1120', 'Fee receivable', 'ASSET', '11', TRUE, FALSE),
    (NULL, '1150', 'PIK interest receivable', 'ASSET', '11', TRUE, FALSE),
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
    (NULL, '45', 'Net realized and unrealized gain (loss)', 'INCOME', NULL, FALSE, TRUE),
    (NULL, '4500', 'Realized gain (loss) on investments', 'INCOME', '45', FALSE, FALSE),
    (NULL, '4510', 'Realized foreign exchange gain (loss)', 'INCOME', '45', FALSE, FALSE),
    (NULL, '4600', 'Net change in unrealized appreciation', 'INCOME', '45', FALSE, FALSE),
    (NULL, '4610', 'Net change in unrealized foreign exchange gain (loss)', 'INCOME', '45', FALSE, FALSE),
    (NULL, '5', 'Expenses', 'EXPENSE', NULL, FALSE, TRUE),
    (NULL, '5000', 'Fund expenses', 'EXPENSE', '5', FALSE, FALSE),
    (NULL, '5100', 'Interest expense on borrowings', 'EXPENSE', '5', FALSE, FALSE),
    (NULL, '5110', 'Unused fees on credit facilities', 'EXPENSE', '5', FALSE, FALSE)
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
    (NULL, NULL, NULL, 'UNUSED_FEE_EXPENSE', '5110')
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
    (NULL, 'BORROWING_FEE_PAID', 'GAAP', 2, 'CASH', 'CREDIT', 'AMOUNT', 'FEE_PAID');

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
    ('UPFRONT_FEE', 'Up-front fee', 15, '["OID", "Original issue discount", "Origination fee", "Closing fee", "Arrangement fee", "Underwriting fee"]'),
    ('EXIT_FEE', 'Exit fee', 16, '["Back-end fee", "Backend fee", "End of term fee"]'),
    ('PURCHASED_INTEREST', 'Accrued interest bought', 17, '["Purchased interest", "Accrued interest purchased", "Interest paid on purchase"]'),
    ('SOLD_INTEREST', 'Accrued interest sold', 18, '["Sold interest", "Accrued interest sold", "Interest received on sale"]')
) AS v(code, label, ord, syn) ON TRUE
WHERE rl.list_code = 'CASHFLOW_TYPE'
ON CONFLICT (list_id, value_code) DO UPDATE
SET value_label = EXCLUDED.value_label,
    display_order = EXCLUDED.display_order,
    synonyms = EXCLUDED.synonyms;

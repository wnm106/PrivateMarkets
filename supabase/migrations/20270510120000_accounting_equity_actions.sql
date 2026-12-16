-- Accounting: equity corporate actions (docs/INVESTMENT_ACCOUNTING.md).
--
-- Two things an equity holding does that a loan does not:
--
--   RETURN_OF_CAPITAL  capital handed back to holders. The units stay; the cost of the open lots
--                      comes down by units held, and anything past the cost left is a realized
--                      gain. It is not income.
--   UNITS              a split, a reverse split or a stock dividend. The units of every open lot
--                      change in step and the cost does not, so cost a unit changes. Nothing posts.
--
-- The engine works both out (packages/graphql/src/lib/accounting/ledger.ts). This file lets the
-- event types carry the two effects and the lots' movements carry the two causes, and adds the cash
-- flow types a split or stock dividend is loaded as. The event types and posting rules themselves
-- are records (supabase/seed/accounting_standard.sql). Safe to run again.

ALTER TABLE accounting.event_types DROP CONSTRAINT IF EXISTS event_types_effect_check;
ALTER TABLE accounting.event_types ADD CONSTRAINT event_types_effect_check
    CHECK (effect IN ('BUY', 'SELL', 'PAYDOWN', 'INCOME', 'PIK', 'MANUAL', 'VALUE', 'ACCRUED', 'COMMITMENT_INCREASE', 'COMMITMENT_DECREASE',
                      'UPFRONT_FEE', 'EXIT_FEE', 'BORROWING', 'INTEREST_BOUGHT', 'INTEREST_SOLD', 'CARRY_OUT', 'CARRY_IN', 'CASH_SETTLED',
                      'RETURN_OF_CAPITAL', 'UNITS'));

ALTER TABLE accounting.face_moves DROP CONSTRAINT IF EXISTS face_moves_cause_check;
ALTER TABLE accounting.face_moves ADD CONSTRAINT face_moves_cause_check
    CHECK (cause IN ('OPENING', 'PURCHASE', 'SALE', 'PAYDOWN', 'PIK', 'FEE', 'TRANSFER_IN', 'TRANSFER_OUT', 'RETURN_OF_CAPITAL', 'UNITS'));

-- A split or stock dividend is loaded as a position cash flow with no cash: its face amount is the
-- change in units, negative for a reverse split.
INSERT INTO metadata_register.reference_list_values (list_id, value_code, value_label, display_order, synonyms)
SELECT rl.id, v.code, v.label, v.ord, '[]'::jsonb
FROM metadata_register.reference_lists rl
JOIN (VALUES
    ('STOCK_SPLIT', 'Stock split', 43),
    ('REVERSE_SPLIT', 'Reverse split', 44),
    ('STOCK_DIVIDEND', 'Stock dividend', 45)
) AS v(code, label, ord) ON TRUE
WHERE rl.list_code = 'CASHFLOW_TYPE'
ON CONFLICT (list_id, value_code) DO NOTHING;

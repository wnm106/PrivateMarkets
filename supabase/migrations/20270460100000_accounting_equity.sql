-- Equity in the accounting engine (docs/INVESTMENT_ACCOUNTING.md, "Equity investments").
--
--   1. Effects: RETURN_OF_CAPITAL (a distribution off cost, a gain beyond it), COST_ADJUSTMENT (a cost
--      capitalized into the lots with no shares), SPLIT and REVERSE_SPLIT (shares change, cost does not),
--      WRITE_OFF (lots relieved for what is received, usually nothing) and DECLARED (income declared and
--      not yet received: a dividend).
--   2. Amount keys: DEFERRED_PROCEEDS (what a sale left in escrow), and RECEIVABLE_SETTLED and
--      INCOME_UNDECLARED (what an income event settles of what was declared, and the rest).
--   3. Face move causes: COST and RETURN_OF_CAPITAL move a lot's cost only; SPLIT and REVERSE_SPLIT its
--      shares only; WRITE_OFF both.
--   4. CASHFLOW_DEFERRED_PROCEEDS: proceeds of a sale held in escrow or deferred, beside its cash.
--
-- Schema only. The event types, roles, accounts, posting rules and cash flow types are in
-- supabase/seed/accounting_standard.sql.

ALTER TABLE accounting.event_types DROP CONSTRAINT IF EXISTS event_types_effect_check;
ALTER TABLE accounting.event_types ADD CONSTRAINT event_types_effect_check
    CHECK (effect IN ('BUY', 'SELL', 'PAYDOWN', 'INCOME', 'PIK', 'MANUAL', 'VALUE', 'ACCRUED', 'COMMITMENT_INCREASE', 'COMMITMENT_DECREASE',
                      'UPFRONT_FEE', 'EXIT_FEE', 'BORROWING', 'INTEREST_BOUGHT', 'INTEREST_SOLD', 'CARRY_OUT', 'CARRY_IN', 'CASH_SETTLED',
                      'RETURN_OF_CAPITAL', 'COST_ADJUSTMENT', 'SPLIT', 'REVERSE_SPLIT', 'WRITE_OFF', 'DECLARED'));

ALTER TABLE accounting.posting_rules DROP CONSTRAINT IF EXISTS posting_rules_amount_key_check;
ALTER TABLE accounting.posting_rules ADD CONSTRAINT posting_rules_amount_key_check
    CHECK (amount_key IN ('COST', 'PROCEEDS', 'COST_RELIEVED', 'GAIN', 'INCOME', 'UNREALIZED', 'UNREALIZED_REVERSAL', 'AMORTIZATION', 'AMORTIZATION_RELIEVED', 'AMOUNT',
                          'BANK', 'EXPECTED', 'DIFFERENCE', 'DEFERRED_PROCEEDS', 'RECEIVABLE_SETTLED', 'INCOME_UNDECLARED'));

ALTER TABLE accounting.face_moves DROP CONSTRAINT IF EXISTS face_moves_cause_check;
ALTER TABLE accounting.face_moves ADD CONSTRAINT face_moves_cause_check
    CHECK (cause IN ('OPENING', 'PURCHASE', 'SALE', 'PAYDOWN', 'PIK', 'FEE', 'TRANSFER_IN', 'TRANSFER_OUT',
                     'COST', 'RETURN_OF_CAPITAL', 'SPLIT', 'REVERSE_SPLIT', 'WRITE_OFF'));

ALTER TABLE metadata_register.attribute_register DISABLE TRIGGER trg_validate_derived_attribute;
INSERT INTO metadata_register.attribute_register (
    attribute_code, attribute_name, data_type, description, domain_code,
    reference_list_code, is_multi_valued, is_required, default_precedence_rank,
    display_section, display_group, is_editable, is_visible,
    is_time_varying, time_dimension
)
VALUES ('CASHFLOW_DEFERRED_PROCEEDS', 'Deferred Proceeds', 'DECIMAL',
        'On a sale or redemption: proceeds not received with it, held in escrow or deferred, beside the cash in Amount. A basis that accrues books them as a receivable and part of the gain; an escrow release settles it.',
        'CASH_FLOW', NULL, FALSE, FALSE, 100, 'Trade', 70, TRUE, TRUE, FALSE, 'NONE')
ON CONFLICT (attribute_code) DO UPDATE
SET attribute_name = EXCLUDED.attribute_name, description = EXCLUDED.description, data_type = EXCLUDED.data_type;
ALTER TABLE metadata_register.attribute_register ENABLE TRIGGER trg_validate_derived_attribute;

INSERT INTO metadata_register.template_attribute_assignments (template_id, attribute_id, is_required, precedence_rank, display_order)
SELECT t.id, a.id, FALSE, 100, 70
FROM metadata_register.attribute_register a
JOIN metadata_register.domain_templates t ON t.domain_code = 'CASH_FLOW' AND t.template_code = 'STANDARD_CASHFLOW'
WHERE a.attribute_code = 'CASHFLOW_DEFERRED_PROCEEDS'
ON CONFLICT (template_id, attribute_id) DO NOTHING;

NOTIFY pgrst, 'reload schema';

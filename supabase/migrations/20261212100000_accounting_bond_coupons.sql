-- Bond coupon schedules and accrued interest on bond trades.
--
-- docs/INVESTMENT_ACCOUNTING.md, "Bond coupon schedules and accrued interest", and
-- docs/CASHFLOW_ENGINE.md, "Coupon schedules".
--
--   1. A security's coupon schedule: INTEREST_ACCRUAL_DATE (the dated date interest accrues from),
--      FIRST_COUPON_DATE, PENULTIMATE_COUPON_DATE and COUPON_END_OF_MONTH. With any of them set, the
--      security's interest periods are its coupon periods, worked back from maturity (or from the
--      penultimate coupon), and its settlement cycle (SETTLEMENT_CYCLE_DAYS) settles a trade that
--      gives no settle date of its own.
--   2. A trade's own settle date, face traded and accrued interest: CASHFLOW_SETTLE_DATE,
--      CASHFLOW_FACE_AMOUNT and CASHFLOW_ACCRUED_INTEREST on the cash flow.
--   3. Event effects INTEREST_BOUGHT and INTEREST_SOLD (accrued interest that comes as its own cash
--      flow), and event_types.accrued_interest: the event types that carry a bond trade's accrued
--      interest (in the standard setup, Purchase and Sale). setup_for returns it.
--   4. accounting_run_inputs returns each event's settleGiven and accruedInterest, kept in its detail.
--
-- Schema and functions only; the event types and posting rules are in supabase/seed/accounting_standard.sql.

-- 1 and 2. Attributes.
ALTER TABLE metadata_register.attribute_register DISABLE TRIGGER trg_validate_derived_attribute;
INSERT INTO metadata_register.attribute_register (
    attribute_code, attribute_name, data_type, description, domain_code,
    reference_list_code, is_multi_valued, is_required, default_precedence_rank,
    display_section, display_group, is_editable, is_visible,
    is_time_varying, time_dimension
)
SELECT v.code, v.name, v.dtype, v.descr, v.dom, NULL, FALSE, FALSE, 100, v.section, v.grp, TRUE, TRUE, FALSE, 'NONE'
FROM (VALUES
    ('INTEREST_ACCRUAL_DATE', 'Dated Date', 'DATE',
     'The day interest starts accruing on the bond (its dated date, often the issue date). The first coupon period runs from it to the First Coupon Date, short or long.',
     'SECURITY', 'Coupon Terms', 29),
    ('FIRST_COUPON_DATE', 'First Coupon Date', 'DATE',
     'The first coupon date, when the first period is odd. Blank: the coupon dates are worked back from maturity by the Interest Payment Frequency.',
     'SECURITY', 'Coupon Terms', 30),
    ('PENULTIMATE_COUPON_DATE', 'Penultimate Coupon Date', 'DATE',
     'The last coupon date before maturity, when the last period is odd. The regular coupon dates are worked back from it.',
     'SECURITY', 'Coupon Terms', 31),
    ('COUPON_END_OF_MONTH', 'End-of-Month Coupons', 'BOOLEAN',
     'When maturity (or the penultimate coupon) is the last day of a month, every coupon date is the last day of its month.',
     'SECURITY', 'Coupon Terms', 32),
    ('CASHFLOW_SETTLE_DATE', 'Settle Date', 'DATE',
     'The day a trade settles, when it is not the cash flow date. A bond trade accrues interest from (bought) or to (sold) it. Blank: the security''s Settlement Cycle Days after the trade.',
     'CASH_FLOW', 'General', 0),
    ('CASHFLOW_FACE_AMOUNT', 'Face Amount', 'NUMBER',
     'The face (par) bought or sold, when it is not the amount paid.',
     'CASH_FLOW', 'General', 0),
    ('CASHFLOW_ACCRUED_INTEREST', 'Accrued Interest', 'NUMBER',
     'The interest accrued from the last coupon to the settle date, paid on a purchase or received on a sale, as the trade confirm states it. Blank: worked out from the coupon schedule.',
     'CASH_FLOW', 'General', 0)
) AS v(code, name, dtype, descr, dom, section, grp)
ON CONFLICT (attribute_code) DO UPDATE
SET attribute_name = EXCLUDED.attribute_name,
    description = EXCLUDED.description,
    data_type = EXCLUDED.data_type,
    display_section = EXCLUDED.display_section,
    display_group = EXCLUDED.display_group;
ALTER TABLE metadata_register.attribute_register ENABLE TRIGGER trg_validate_derived_attribute;

INSERT INTO metadata_register.template_attribute_assignments (template_id, attribute_id, is_required, precedence_rank, display_order)
SELECT t.id, a.id, FALSE, 100, COALESCE(a.display_group, 0)
FROM metadata_register.attribute_register a
JOIN metadata_register.domain_templates t
  ON t.domain_code = a.domain_code
 AND t.template_code IN ('SECURITY_STANDARD', 'STANDARD_CASHFLOW')
WHERE a.attribute_code IN (
    'INTEREST_ACCRUAL_DATE', 'FIRST_COUPON_DATE', 'PENULTIMATE_COUPON_DATE', 'COUPON_END_OF_MONTH',
    'CASHFLOW_SETTLE_DATE', 'CASHFLOW_FACE_AMOUNT', 'CASHFLOW_ACCRUED_INTEREST'
)
ON CONFLICT (template_id, attribute_id) DO NOTHING;

-- 3. Event effects and the accrued interest flag.
ALTER TABLE accounting.event_types DROP CONSTRAINT IF EXISTS event_types_effect_check;
ALTER TABLE accounting.event_types ADD CONSTRAINT event_types_effect_check
    CHECK (effect IN ('BUY', 'SELL', 'PAYDOWN', 'INCOME', 'PIK', 'MANUAL', 'VALUE', 'ACCRUED', 'COMMITMENT_INCREASE', 'COMMITMENT_DECREASE',
                      'UPFRONT_FEE', 'EXIT_FEE', 'BORROWING', 'INTEREST_BOUGHT', 'INTEREST_SOLD'));

ALTER TABLE accounting.event_types ADD COLUMN IF NOT EXISTS accrued_interest BOOLEAN NOT NULL DEFAULT FALSE;
COMMENT ON COLUMN accounting.event_types.accrued_interest IS
    'A trade of this type carries a bond''s accrued interest: the trade''s own, else worked out to its settle date on a security with a coupon schedule. Settles on the security''s settlement cycle when the trade gives no settle date.';

CREATE OR REPLACE FUNCTION accounting.setup_for(p_client_id UUID)
RETURNS JSONB
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = accounting, pg_temp
AS $$
    SELECT jsonb_build_object(
        'bases', COALESCE((
            SELECT jsonb_agg(jsonb_build_object('code', b.code, 'label', b.label, 'kind', b.kind, 'engineReady', b.engine_ready) ORDER BY b.kind, b.code)
            FROM (
                SELECT DISTINCT ON (code) * FROM accounting.bases
                WHERE client_id IS NULL OR client_id = p_client_id
                ORDER BY code, client_id NULLS LAST
            ) b
        ), '[]'::JSONB),
        'eventTypes', COALESCE((
            SELECT jsonb_agg(jsonb_build_object('code', t.code, 'label', t.label, 'level', t.level, 'effect', t.effect, 'cashflowTypes', to_jsonb(t.cashflow_types), 'accruedInterest', t.accrued_interest) ORDER BY t.code)
            FROM (
                SELECT DISTINCT ON (code) * FROM accounting.event_types
                WHERE client_id IS NULL OR client_id = p_client_id
                ORDER BY code, client_id NULLS LAST
            ) t
        ), '[]'::JSONB),
        'accounts', COALESCE((
            SELECT jsonb_agg(jsonb_build_object('code', a.code, 'name', a.name, 'type', a.account_type, 'parent', a.parent_code, 'isControl', a.is_control, 'isHeader', a.is_header) ORDER BY a.code)
            FROM (
                SELECT DISTINCT ON (code) * FROM accounting.accounts
                WHERE (client_id IS NULL OR client_id = p_client_id) AND is_active
                ORDER BY code, client_id NULLS LAST
            ) a
        ), '[]'::JSONB),
        'accountMap', COALESCE((
            SELECT jsonb_agg(jsonb_build_object('basis', m.basis_code, 'bookId', m.book_id, 'role', m.role_code, 'account', m.account_code))
            FROM (
                SELECT DISTINCT ON (COALESCE(basis_code, ''), book_id, role_code) * FROM accounting.account_map
                WHERE client_id IS NULL OR client_id = p_client_id
                ORDER BY COALESCE(basis_code, ''), book_id, role_code, client_id NULLS LAST
            ) m
        ), '[]'::JSONB),
        -- A client's rows for an event type and basis replace every shared row for that pair.
        'rules', COALESCE((
            SELECT jsonb_agg(jsonb_build_object('eventType', r.event_type, 'basis', r.basis_code, 'lineNo', r.line_no, 'role', r.role_code, 'side', r.side, 'amountKey', r.amount_key, 'cause', r.cause) ORDER BY r.event_type, r.basis_code, r.line_no)
            FROM accounting.posting_rules r
            WHERE r.client_id = p_client_id
               OR (r.client_id IS NULL AND NOT EXISTS (
                    SELECT 1 FROM accounting.posting_rules c
                    WHERE c.client_id = p_client_id AND c.event_type = r.event_type
                      AND c.basis_code IS NOT DISTINCT FROM r.basis_code
               ))
        ), '[]'::JSONB),
        'policies', COALESCE((
            -- Newest first: of two rows for the same scope and day, the one set last wins.
            SELECT jsonb_agg(jsonb_build_object('basis', p.basis_code, 'key', p.policy_key, 'value', p.value, 'bookId', p.book_id, 'positionId', p.position_id, 'securityId', p.security_id,
                                                'validFrom', p.valid_from, 'setAt', p.created_at) ORDER BY p.created_at DESC)
            FROM accounting.policies p
            WHERE p.client_id IS NULL OR p.client_id = p_client_id
        ), '[]'::JSONB),
        'roles', COALESCE((SELECT jsonb_agg(jsonb_build_object('code', code, 'label', label) ORDER BY code) FROM accounting.account_roles), '[]'::JSONB)
    );
$$;

-- 4. The run's events carry a trade's own settle date and accrued interest.
CREATE OR REPLACE FUNCTION public.accounting_run_inputs(p_book_id UUID, p_basis_code TEXT)
RETURNS JSONB
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = accounting, pg_temp
AS $$
DECLARE
    v_client UUID := accounting.client_of(p_book_id);
    v_locked DATE := accounting.locked_through(p_book_id, p_basis_code);
BEGIN
    PERFORM accounting.require_service_role();
    IF v_client IS NULL THEN
        RAISE EXCEPTION 'There is no such book.' USING ERRCODE = 'P0002';
    END IF;
    RETURN jsonb_build_object(
        'clientId', v_client,
        'bookId', p_book_id,
        'basis', p_basis_code,
        'lockedThrough', v_locked,
        'setup', accounting.setup_for(v_client),
        'coverage', accounting.coverage_for(p_book_id),
        'events', COALESCE((
            SELECT jsonb_agg(jsonb_build_object(
                'id', e.event_key, 'typeCode', e.type_code, 'bookId', e.book_id, 'positionId', e.position_id,
                'effectiveDate', e.effective_date, 'settleDate', e.settle_date, 'amount', e.amount, 'face', e.face,
                'currency', e.currency, 'lines', e.detail -> 'lines', 'lotIds', e.detail -> 'lotIds',
                'settleGiven', COALESCE((e.detail ->> 'settleGiven')::BOOLEAN, FALSE), 'accruedInterest', (e.detail ->> 'accruedInterest')::NUMERIC,
                'source', jsonb_build_object('kind', e.source_kind, 'id', e.source_id, 'label', e.source_label)
            ) ORDER BY e.effective_date, e.event_key)
            FROM accounting.events e
            WHERE e.book_id = p_book_id AND e.superseded_at IS NULL AND e.status = 'ACTIVE'
        ), '[]'::JSONB),
        'posted', COALESCE((
            SELECT jsonb_agg(jsonb_build_object(
                'accountingDate', e.accounting_date, 'adjustsDate', e.adjusts_date, 'account', l.account_code, 'role', l.role_code,
                'positionId', l.position_id, 'cause', l.cause, 'amount', l.amount
            ))
            FROM accounting.journal_entries e
            JOIN accounting.journal_lines l ON l.entry_id = e.id
            WHERE e.book_id = p_book_id AND e.basis_code = p_basis_code AND e.status = 'POSTED'
        ), '[]'::JSONB)
    );
END;
$$;

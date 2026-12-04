-- Rate adjustments, the interest true-up, restatements, principal methods and amortization by facility.
--
-- docs/INVESTMENT_ACCOUNTING.md, "Rate adjustments, true-ups and principal methods (2026-12-03)".
--
--   1. Interest contracts of kind ADJUSTMENT add a rate for their days (default interest, a covenant
--      step-up, a pricing grid step) without a new interest period: CONTRACT_ADJUSTMENT_REASON,
--      CONTRACT_ADJUSTMENT_APPLIES_TO (the whole principal, or interest overdue) and
--      CONTRACT_ADJUSTMENT_PAYS (with the period, or on demand). The added rate is CONTRACT_SPREAD_BPS.
--   2. A facility's principal method on its contract: CONTRACT_AMORTIZATION_METHOD (fixed schedule,
--      percent of original, percent of outstanding, level payment, bullet), CONTRACT_AMORTIZATION_RATE
--      (percent a year) and CONTRACT_PREPAYMENT_APPLICATION (inverse order, direct order, pro rata).
--   3. accrual_segments keep the pay date and payment period end of each segment and what a rate
--      adjustment added; runs keep the interest true-up (true_ups) and what the run restated against
--      the run before (restated). accounting_write_run writes them, accounting_activity returns the
--      segment fields and each position's true-up, accounting_restated returns the latest restatement.
--   4. A policy can be set for a facility (security_id): every position holding it. The policy
--      AMORTIZATION_RECAST chooses prospective or retrospective catch-up when a lot's expected cash
--      flows change. accounting_set_policy takes p_security_id and the new policy.
--
-- Schema and functions only; no records.

-- 1. Reference lists and attributes.
INSERT INTO metadata_register.reference_lists (list_code, list_name, domain_code, description) VALUES
    ('ADJUSTMENT_REASON', 'Rate Adjustment Reason', 'INTEREST_CONTRACT', 'Why a rate is added for a stretch: default interest, a covenant step-up, a pricing grid step, or another reason'),
    ('ADJUSTMENT_APPLIES_TO', 'Rate Adjustment Applies To', 'INTEREST_CONTRACT', 'What a rate adjustment accrues on: the whole principal, or interest past its pay date and not yet paid'),
    ('ADJUSTMENT_PAYS', 'Rate Adjustment Paid', 'INTEREST_CONTRACT', 'When a rate adjustment is paid: with the period''s interest, or when the lenders demand it'),
    ('PRINCIPAL_METHOD', 'Principal Method', 'INTEREST_CONTRACT', 'How scheduled principal is worked out'),
    ('PREPAYMENT_APPLICATION', 'Prepayment Application', 'INTEREST_CONTRACT', 'Where a prepayment goes against the installments still to come')
ON CONFLICT (list_code) DO NOTHING;

INSERT INTO metadata_register.reference_list_values (list_id, value_code, value_label, display_order, synonyms)
SELECT rl.id, v.code, v.label, v.ord, v.syn::jsonb
FROM metadata_register.reference_lists rl
JOIN (VALUES
    ('CONTRACT_KIND', 'ADJUSTMENT', 'Rate adjustment', 5, '["Default interest", "Default rate", "Step-up", "Margin ratchet", "Pricing grid"]'),
    ('ADJUSTMENT_REASON', 'DEFAULT', 'Default interest', 1, '["Default rate", "Event of default", "Penalty interest"]'),
    ('ADJUSTMENT_REASON', 'COVENANT', 'Covenant step-up', 2, '["Covenant breach", "Step-up", "Covenant reset"]'),
    ('ADJUSTMENT_REASON', 'GRID', 'Pricing grid step', 3, '["Margin ratchet", "Leverage grid", "Ratings grid", "Step-down"]'),
    ('ADJUSTMENT_REASON', 'OTHER', 'Other', 4, '[]'),
    ('ADJUSTMENT_APPLIES_TO', 'ALL', 'All principal', 1, '["Principal", "Outstanding", "Whole loan"]'),
    ('ADJUSTMENT_APPLIES_TO', 'OVERDUE', 'Overdue amounts', 2, '["Overdue", "Past due", "Unpaid interest"]'),
    ('ADJUSTMENT_PAYS', 'WITH_PERIOD', 'With the period', 1, '["Each period", "With interest"]'),
    ('ADJUSTMENT_PAYS', 'ON_DEMAND', 'On demand', 2, '["Demand", "When demanded"]'),
    ('PRINCIPAL_METHOD', 'SCHEDULE', 'Fixed schedule', 1, '["Schedule", "Amortization schedule"]'),
    ('PRINCIPAL_METHOD', 'PCT_ORIGINAL', 'Percent of original', 2, '["% of original", "Straight line"]'),
    ('PRINCIPAL_METHOD', 'PCT_OUTSTANDING', 'Percent of outstanding', 3, '["% of outstanding", "Declining balance"]'),
    ('PRINCIPAL_METHOD', 'LEVEL_PAYMENT', 'Level payment', 4, '["Annuity", "Mortgage style", "Level debt service"]'),
    ('PRINCIPAL_METHOD', 'BULLET', 'Bullet', 5, '["At maturity", "Balloon"]'),
    ('PREPAYMENT_APPLICATION', 'INVERSE_ORDER', 'Inverse order of maturity', 1, '["Inverse order", "Last first", "Reverse order"]'),
    ('PREPAYMENT_APPLICATION', 'DIRECT_ORDER', 'Direct order of maturity', 2, '["Direct order", "Next first", "Forward order"]'),
    ('PREPAYMENT_APPLICATION', 'PRO_RATA', 'Pro rata', 3, '["Ratably", "Recast", "Re-amortize"]')
) AS v(list, code, label, ord, syn) ON v.list = rl.list_code
ON CONFLICT DO NOTHING;

ALTER TABLE metadata_register.attribute_register DISABLE TRIGGER trg_validate_derived_attribute;
INSERT INTO metadata_register.attribute_register (
    attribute_code, attribute_name, data_type, description, domain_code,
    reference_list_code, is_multi_valued, is_required, default_precedence_rank,
    display_section, display_group, is_editable, is_visible,
    is_time_varying, time_dimension
)
SELECT v.code, v.name, v.dtype, v.descr, 'INTEREST_CONTRACT', v.list, FALSE, FALSE, 100, v.section, v.grp, TRUE, TRUE, FALSE, 'NONE'
FROM (VALUES
    ('CONTRACT_ADJUSTMENT_REASON', 'Adjustment Reason', 'REFERENCE_LIST',
     'On a rate adjustment contract: why the rate is added (default interest, a covenant step-up, a pricing grid step). Its Spread (bps) is the rate added, from its Effective Date to its End Date (the cure, waiver or next grid date).',
     'ADJUSTMENT_REASON', 'Rate', 80),
    ('CONTRACT_ADJUSTMENT_APPLIES_TO', 'Adjustment Applies To', 'REFERENCE_LIST',
     'What a rate adjustment accrues on: all principal, or only interest past its pay date and not yet paid.',
     'ADJUSTMENT_APPLIES_TO', 'Rate', 82),
    ('CONTRACT_ADJUSTMENT_PAYS', 'Adjustment Paid', 'REFERENCE_LIST',
     'When a rate adjustment is paid: with the period''s interest, or on demand. A PIK election of Full pays it in kind.',
     'ADJUSTMENT_PAYS', 'Rate', 84),
    ('CONTRACT_AMORTIZATION_METHOD', 'Principal Method', 'REFERENCE_LIST',
     'How the facility''s scheduled principal is worked out: the fixed schedule on the security, a percent of the original principal, a percent of the balance, a level payment of interest and principal, or a bullet at maturity. Outranks the deal''s amortization.',
     'PRINCIPAL_METHOD', 'Period', 78),
    ('CONTRACT_AMORTIZATION_RATE', 'Amortization Rate', 'DECIMAL',
     'For percent of original or percent of outstanding: the percent repaid a year, spread over the principal dates. 1 is 1 percent a year.',
     NULL, 'Period', 79),
    ('CONTRACT_PREPAYMENT_APPLICATION', 'Prepayment Application', 'REFERENCE_LIST',
     'Where a prepayment goes against the installments to come: the last ones (inverse order, the default), the next ones (direct order), or every one in proportion (pro rata, which recasts the schedule).',
     'PREPAYMENT_APPLICATION', 'Period', 80)
) AS v(code, name, dtype, descr, list, section, grp)
ON CONFLICT (attribute_code) DO UPDATE
SET attribute_name = EXCLUDED.attribute_name,
    description = EXCLUDED.description,
    data_type = EXCLUDED.data_type,
    reference_list_code = EXCLUDED.reference_list_code,
    display_section = EXCLUDED.display_section,
    display_group = EXCLUDED.display_group;
UPDATE metadata_register.attribute_register
SET description = 'Funded borrowing, unfunded commitment, letter of credit, delayed draw, or a rate adjustment added for a stretch (default interest, a covenant or grid step).'
WHERE attribute_code = 'CONTRACT_KIND';
ALTER TABLE metadata_register.attribute_register ENABLE TRIGGER trg_validate_derived_attribute;

INSERT INTO metadata_register.template_attribute_assignments (template_id, attribute_id, is_required, precedence_rank, display_order)
SELECT t.id, a.id, FALSE, 100, COALESCE(a.display_group, 0)
FROM metadata_register.attribute_register a
JOIN metadata_register.domain_templates t ON t.domain_code = a.domain_code AND t.template_code = 'INTEREST_CONTRACT_STANDARD'
WHERE a.attribute_code IN (
    'CONTRACT_ADJUSTMENT_REASON', 'CONTRACT_ADJUSTMENT_APPLIES_TO', 'CONTRACT_ADJUSTMENT_PAYS',
    'CONTRACT_AMORTIZATION_METHOD', 'CONTRACT_AMORTIZATION_RATE', 'CONTRACT_PREPAYMENT_APPLICATION'
)
ON CONFLICT (template_id, attribute_id) DO NOTHING;

-- 2. Columns.
ALTER TABLE accounting.accrual_segments
    ADD COLUMN IF NOT EXISTS pay_date DATE,
    ADD COLUMN IF NOT EXISTS payment_end DATE,
    ADD COLUMN IF NOT EXISTS adjustment JSONB;
COMMENT ON COLUMN accounting.accrual_segments.pay_date IS 'When the interest of the segment''s interest period is due; null outside a period.';
COMMENT ON COLUMN accounting.accrual_segments.payment_end IS 'The end of the payment period the segment''s interest is paid with (several reset periods can be paid together).';
COMMENT ON COLUMN accounting.accrual_segments.adjustment IS 'What rate adjustments added, included in cash and pik: rate, cash, pik, appliesTo (ALL, or OVERDUE for a segment on interest overdue, whose face is the amount overdue), onDemand, label, contractIds.';

ALTER TABLE accounting.runs
    ADD COLUMN IF NOT EXISTS true_ups JSONB NOT NULL DEFAULT '[]'::JSONB,
    ADD COLUMN IF NOT EXISTS restated JSONB NOT NULL DEFAULT '{}'::JSONB;
COMMENT ON COLUMN accounting.runs.true_ups IS 'Interest received against accrued, payment by payment: positionId, from, paymentEnd, payDate, accrued, received, difference, status, receivedOn.';
COMMENT ON COLUMN accounting.runs.restated IS 'What the run moved against the run before: since (that run''s time), pnl, dayCount, days (date, before, after) and the events recorded or changed since then dated before it.';

ALTER TABLE accounting.policies
    ADD COLUMN IF NOT EXISTS security_id UUID REFERENCES entity_instances.master_entities(id) ON DELETE CASCADE;
COMMENT ON COLUMN accounting.policies.security_id IS 'A policy narrowed to a facility: every position holding the security. A position''s own row outranks it; it outranks a book''s.';
COMMENT ON TABLE accounting.policies IS
    'A choice a basis makes (lot relief method, amortization, trade or settle date recognition), for the client, a book, a facility or a position, from a date. The narrowest scope wins (position, facility, book, client), then the latest in force.';

-- 3. The setup's policies carry the facility.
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
            SELECT jsonb_agg(jsonb_build_object('code', t.code, 'label', t.label, 'level', t.level, 'effect', t.effect, 'cashflowTypes', to_jsonb(t.cashflow_types)) ORDER BY t.code)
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

-- 4. Write a run, with pay dates, rate adjustments, the true-up and what it restated.
CREATE OR REPLACE FUNCTION public.accounting_write_run(
    p_book_id UUID,
    p_basis_code TEXT,
    p_locked_through DATE,
    p_run JSONB,
    p_job_run_id UUID DEFAULT NULL
)
RETURNS UUID
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = accounting, pg_temp
AS $$
DECLARE
    v_client UUID := accounting.client_of(p_book_id);
    v_run UUID;
    v_entry JSONB;
    v_entry_id UUID;
    v_replaced_entries INTEGER;
    v_replaced_pnl NUMERIC;
    v_entries INTEGER := 0;
    v_adjustments INTEGER := 0;
    v_prev_at TIMESTAMPTZ;
    v_old_days JSONB;
    v_new_days JSONB;
    v_restated JSONB := '{}'::JSONB;
BEGIN
    PERFORM accounting.require_service_role();
    IF v_client IS NULL THEN
        RAISE EXCEPTION 'There is no such book.' USING ERRCODE = 'P0002';
    END IF;
    PERFORM pg_advisory_xact_lock(hashtextextended('accounting:' || p_book_id::TEXT || ':' || p_basis_code, 0));
    IF accounting.locked_through(p_book_id, p_basis_code) IS DISTINCT FROM p_locked_through THEN
        RAISE EXCEPTION 'A day was locked while the run was working. Run again.' USING ERRCODE = '40001';
    END IF;

    -- The run this one replaces, and its P&L by the day each entry belongs to (a prior-day adjustment's own day).
    SELECT r.finished_at INTO v_prev_at FROM accounting.runs r
    WHERE r.book_id = p_book_id AND r.basis_code = p_basis_code
    ORDER BY r.finished_at DESC LIMIT 1;
    SELECT COUNT(*) INTO v_replaced_entries
    FROM accounting.journal_entries e
    WHERE e.book_id = p_book_id AND e.basis_code = p_basis_code AND e.status = 'COMPUTED';
    SELECT COALESCE(jsonb_object_agg(x.day, x.pnl), '{}'::JSONB), COALESCE(SUM(x.pnl), 0)
    INTO v_old_days, v_replaced_pnl
    FROM (
        SELECT COALESCE(e.adjusts_date, e.accounting_date)::TEXT AS day,
               COALESCE(SUM(-l.amount) FILTER (WHERE a.account_type IN ('INCOME', 'EXPENSE')), 0) AS pnl
        FROM accounting.journal_entries e
        JOIN accounting.journal_lines l ON l.entry_id = e.id
        LEFT JOIN LATERAL (
            SELECT account_type FROM accounting.accounts x
            WHERE x.code = l.account_code AND (x.client_id IS NULL OR x.client_id = v_client)
            ORDER BY x.client_id NULLS LAST LIMIT 1
        ) a ON TRUE
        WHERE e.book_id = p_book_id AND e.basis_code = p_basis_code AND e.status = 'COMPUTED'
        GROUP BY 1
    ) x;

    INSERT INTO accounting.runs (client_id, book_id, basis_code, job_run_id, locked_through, event_count, flags, skipped, replaced, sweeps, true_ups)
    VALUES (
        v_client, p_book_id, p_basis_code, p_job_run_id, p_locked_through,
        COALESCE((p_run ->> 'eventCount')::INTEGER, 0),
        COALESCE(p_run -> 'flags', '[]'::JSONB),
        COALESCE(p_run -> 'skipped', '[]'::JSONB),
        jsonb_build_object('entries', v_replaced_entries, 'pnl', v_replaced_pnl),
        COALESCE(p_run -> 'sweeps', '[]'::JSONB),
        COALESCE(p_run -> 'trueUps', '[]'::JSONB)
    ) RETURNING id INTO v_run;

    DELETE FROM accounting.journal_entries
    WHERE book_id = p_book_id AND basis_code = p_basis_code AND status = 'COMPUTED';

    FOR v_entry IN SELECT * FROM jsonb_array_elements(COALESCE(p_run -> 'entries', '[]'::JSONB)) LOOP
        IF p_locked_through IS NOT NULL AND (v_entry ->> 'accountingDate')::DATE <= p_locked_through THEN
            RAISE EXCEPTION 'An entry for % falls in a locked day.', v_entry ->> 'accountingDate' USING ERRCODE = '22023';
        END IF;
        INSERT INTO accounting.journal_entries (client_id, book_id, basis_code, run_id, entry_key, accounting_date, adjusts_date, kind, event_key, description)
        VALUES (
            v_client, p_book_id, p_basis_code, v_run, v_entry ->> 'key', (v_entry ->> 'accountingDate')::DATE,
            NULLIF(v_entry ->> 'adjustsDate', '')::DATE, v_entry ->> 'kind', v_entry ->> 'eventId', COALESCE(v_entry ->> 'description', '')
        ) RETURNING id INTO v_entry_id;

        INSERT INTO accounting.journal_lines (entry_id, line_no, account_code, role_code, amount, position_id, lot_key, cause, currency, local_amount)
        SELECT v_entry_id, l.ordinality::INTEGER, l.value ->> 'account', COALESCE(l.value ->> 'role', ''),
               round((l.value ->> 'amount')::NUMERIC, 2), NULLIF(l.value ->> 'positionId', '')::UUID,
               NULLIF(l.value ->> 'lotId', ''), l.value ->> 'cause',
               NULLIF(l.value ->> 'currency', ''), round((l.value ->> 'localAmount')::NUMERIC, 2)
        FROM jsonb_array_elements(v_entry -> 'lines') WITH ORDINALITY l;

        v_entries := v_entries + 1;
        IF v_entry ->> 'kind' = 'PRIOR_DAY' THEN
            v_adjustments := v_adjustments + 1;
        END IF;
    END LOOP;

    DELETE FROM accounting.lot_reliefs WHERE book_id = p_book_id AND basis_code = p_basis_code;
    DELETE FROM accounting.lots WHERE book_id = p_book_id AND basis_code = p_basis_code;
    DELETE FROM accounting.face_moves WHERE book_id = p_book_id AND basis_code = p_basis_code;
    DELETE FROM accounting.accrual_segments WHERE book_id = p_book_id AND basis_code = p_basis_code;
    DELETE FROM accounting.amortization_segments WHERE book_id = p_book_id AND basis_code = p_basis_code;
    DELETE FROM accounting.commitment_segments WHERE book_id = p_book_id AND basis_code = p_basis_code;
    DELETE FROM accounting.borrowing_segments WHERE book_id = p_book_id AND basis_code = p_basis_code;

    INSERT INTO accounting.lots (
        client_id, book_id, basis_code, run_id, lot_key, position_id, opened_by, trade_date, original_face, original_cost, face, cost,
        amortized, amortization_method, maturity, yield, currency, redemption
    )
    SELECT v_client, p_book_id, p_basis_code, v_run, l ->> 'id', (l ->> 'positionId')::UUID, l ->> 'openedBy', (l ->> 'tradeDate')::DATE,
           round((l ->> 'originalFace')::NUMERIC, 2), round((l ->> 'originalCost')::NUMERIC, 2),
           round((l ->> 'face')::NUMERIC, 2), round((l ->> 'cost')::NUMERIC, 2),
           round(COALESCE((l ->> 'amortized')::NUMERIC, 0), 2), l -> 'amortization' ->> 'method',
           NULLIF(l -> 'amortization' ->> 'maturity', '')::DATE, (l -> 'amortization' ->> 'yield')::NUMERIC,
           NULLIF(l ->> 'currency', ''), round((l -> 'amortization' ->> 'redemption')::NUMERIC, 2)
    FROM jsonb_array_elements(COALESCE(p_run -> 'lots', '[]'::JSONB)) l;

    INSERT INTO accounting.lot_reliefs (
        client_id, book_id, basis_code, run_id, lot_key, position_id, event_key, relief_date, face, cost, proceeds, gain,
        amortization, method, holding_days, fx_gain
    )
    SELECT v_client, p_book_id, p_basis_code, v_run, r ->> 'lotId', (r ->> 'positionId')::UUID, r ->> 'eventId', (r ->> 'date')::DATE,
           round((r ->> 'face')::NUMERIC, 2), round((r ->> 'cost')::NUMERIC, 2),
           round((r ->> 'proceeds')::NUMERIC, 2), round((r ->> 'gain')::NUMERIC, 2),
           round(COALESCE((r ->> 'amortization')::NUMERIC, 0), 2), r ->> 'method', (r ->> 'holdingDays')::INTEGER,
           round(COALESCE((r ->> 'fxGain')::NUMERIC, 0), 2)
    FROM jsonb_array_elements(COALESCE(p_run -> 'reliefs', '[]'::JSONB)) r;

    INSERT INTO accounting.face_moves (client_id, book_id, basis_code, run_id, lot_key, position_id, event_key, move_date, face, cost, cause, currency)
    SELECT v_client, p_book_id, p_basis_code, v_run, m ->> 'lotId', (m ->> 'positionId')::UUID, m ->> 'eventId', (m ->> 'date')::DATE,
           round((m ->> 'face')::NUMERIC, 2), round(COALESCE((m ->> 'cost')::NUMERIC, 0), 2), m ->> 'cause', NULLIF(m ->> 'currency', '')
    FROM jsonb_array_elements(COALESCE(p_run -> 'faceMoves', '[]'::JSONB)) m;

    INSERT INTO accounting.amortization_segments (
        client_id, book_id, basis_code, run_id, lot_key, position_id, starts_on, ends_on, days, face, carrying_start, carrying_end,
        amount, method, yield, coupon_rate, maturity, note, redemption
    )
    SELECT v_client, p_book_id, p_basis_code, v_run, a ->> 'lotId', (a ->> 'positionId')::UUID, (a ->> 'startsOn')::DATE, (a ->> 'endsOn')::DATE,
           (a ->> 'days')::INTEGER, round((a ->> 'face')::NUMERIC, 2), round((a ->> 'carryingStart')::NUMERIC, 2), round((a ->> 'carryingEnd')::NUMERIC, 2),
           round((a ->> 'amount')::NUMERIC, 2), a ->> 'method', (a ->> 'yield')::NUMERIC, (a ->> 'couponRate')::NUMERIC,
           (a ->> 'maturity')::DATE, a ->> 'note', round((a ->> 'redemption')::NUMERIC, 2)
    FROM jsonb_array_elements(COALESCE(p_run -> 'amortization', '[]'::JSONB)) a;

    INSERT INTO accounting.accrual_segments (
        client_id, book_id, basis_code, run_id, lot_key, position_id, starts_on, ends_on, days, face, rate_kind, index_code, index_rate,
        index_from, spread, floor_rate, all_in_rate, pik_rate, day_count, year_fraction, cash, pik, terms_from, contract_id, term_label, note,
        pay_date, payment_end, adjustment
    )
    SELECT v_client, p_book_id, p_basis_code, v_run, s ->> 'lotId', (s ->> 'positionId')::UUID, (s ->> 'startsOn')::DATE, (s ->> 'endsOn')::DATE,
           (s ->> 'days')::INTEGER, round((s ->> 'face')::NUMERIC, 2), s ->> 'kind', s ->> 'index', (s ->> 'indexRate')::NUMERIC,
           s ->> 'indexFrom', (s ->> 'spread')::NUMERIC, (s ->> 'floor')::NUMERIC, (s ->> 'allInRate')::NUMERIC,
           COALESCE((s ->> 'pikRate')::NUMERIC, 0), s ->> 'dayCount', (s ->> 'yearFraction')::NUMERIC,
           round((s ->> 'cash')::NUMERIC, 2), round((s ->> 'pik')::NUMERIC, 2), s ->> 'termsFrom',
           NULLIF(s ->> 'contractId', '')::UUID, COALESCE(s ->> 'termLabel', ''), s ->> 'note',
           NULLIF(s ->> 'payDate', '')::DATE, NULLIF(s ->> 'paymentEnd', '')::DATE,
           CASE WHEN jsonb_typeof(s -> 'adjustment') = 'object' THEN s -> 'adjustment' END
    FROM jsonb_array_elements(COALESCE(p_run -> 'segments', '[]'::JSONB)) s;

    INSERT INTO accounting.commitment_segments (
        client_id, book_id, basis_code, run_id, position_id, revolving, starts_on, ends_on, days, commitment, funded, undrawn,
        fee_rate, day_count, year_fraction, fee, contract_id, term_label, note
    )
    SELECT v_client, p_book_id, p_basis_code, v_run, (c ->> 'positionId')::UUID, COALESCE((c ->> 'revolving')::BOOLEAN, FALSE),
           (c ->> 'startsOn')::DATE, (c ->> 'endsOn')::DATE, (c ->> 'days')::INTEGER,
           round((c ->> 'commitment')::NUMERIC, 2), round((c ->> 'funded')::NUMERIC, 2), round((c ->> 'undrawn')::NUMERIC, 2),
           (c ->> 'feeRate')::NUMERIC, c ->> 'dayCount', (c ->> 'yearFraction')::NUMERIC, round(COALESCE((c ->> 'fee')::NUMERIC, 0), 2),
           NULLIF(c ->> 'contractId', '')::UUID, COALESCE(c ->> 'termLabel', ''), c ->> 'note'
    FROM jsonb_array_elements(COALESCE(p_run -> 'commitments', '[]'::JSONB)) c;

    INSERT INTO accounting.borrowing_segments (
        client_id, book_id, basis_code, run_id, facility_id, starts_on, ends_on, days, drawn, charged, commitment, undrawn,
        index_code, index_rate, spread, all_in_rate, day_count, year_fraction, interest, fee_rate, fee, contract_id, term_label, note
    )
    SELECT v_client, p_book_id, p_basis_code, v_run, (b ->> 'facilityId')::UUID, (b ->> 'startsOn')::DATE, (b ->> 'endsOn')::DATE,
           (b ->> 'days')::INTEGER, round((b ->> 'drawn')::NUMERIC, 2), round((b ->> 'charged')::NUMERIC, 2),
           round((b ->> 'commitment')::NUMERIC, 2), round(COALESCE((b ->> 'undrawn')::NUMERIC, 0), 2),
           b ->> 'index', (b ->> 'indexRate')::NUMERIC, (b ->> 'spread')::NUMERIC, (b ->> 'allInRate')::NUMERIC,
           b ->> 'dayCount', (b ->> 'yearFraction')::NUMERIC, round(COALESCE((b ->> 'interest')::NUMERIC, 0), 2),
           (b ->> 'feeRate')::NUMERIC, round(COALESCE((b ->> 'fee')::NUMERIC, 0), 2),
           NULLIF(b ->> 'contractId', '')::UUID, COALESCE(b ->> 'termLabel', ''), b ->> 'note'
    FROM jsonb_array_elements(COALESCE(p_run -> 'borrowings', '[]'::JSONB)) b;

    -- What the run restated: each day it moved the P&L of against the run before, and the events
    -- recorded or changed since that run that are dated before it (a backdated paydown, a correction).
    IF v_prev_at IS NOT NULL THEN
        SELECT COALESCE(jsonb_object_agg(x.day, x.pnl), '{}'::JSONB) INTO v_new_days
        FROM (
            SELECT COALESCE(e.adjusts_date, e.accounting_date)::TEXT AS day,
                   COALESCE(SUM(-l.amount) FILTER (WHERE a.account_type IN ('INCOME', 'EXPENSE')), 0) AS pnl
            FROM accounting.journal_entries e
            JOIN accounting.journal_lines l ON l.entry_id = e.id
            LEFT JOIN LATERAL (
                SELECT account_type FROM accounting.accounts x
                WHERE x.code = l.account_code AND (x.client_id IS NULL OR x.client_id = v_client)
                ORDER BY x.client_id NULLS LAST LIMIT 1
            ) a ON TRUE
            WHERE e.run_id = v_run
            GROUP BY 1
        ) x;
        WITH days AS (
            SELECT k AS day, COALESCE((v_old_days ->> k)::NUMERIC, 0) AS before, COALESCE((v_new_days ->> k)::NUMERIC, 0) AS after
            FROM (SELECT jsonb_object_keys(v_old_days) AS k UNION SELECT jsonb_object_keys(v_new_days)) keys
        ), moved AS (
            SELECT * FROM days
            WHERE abs(after - before) >= 0.005 AND (v_old_days ? day OR day::DATE < v_prev_at::DATE)
        )
        SELECT jsonb_build_object(
            'since', v_prev_at,
            'pnl', COALESCE((SELECT round(SUM(after - before), 2) FROM moved), 0),
            'dayCount', (SELECT COUNT(*) FROM moved),
            'days', COALESCE((SELECT jsonb_agg(jsonb_build_object('date', day, 'before', round(before, 2), 'after', round(after, 2)) ORDER BY day)
                              FROM (SELECT * FROM moved ORDER BY day LIMIT 400) m), '[]'::JSONB),
            'events', COALESCE((
                SELECT jsonb_agg(jsonb_build_object('id', ev.event_key, 'typeCode', ev.type_code, 'positionId', ev.position_id,
                                                    'effectiveDate', ev.effective_date, 'amount', ev.amount, 'recordedAt', ev.recorded_at,
                                                    'change', CASE WHEN ev.status = 'CANCELLED' THEN 'CANCELLED' WHEN ev.version > 1 THEN 'CHANGED' ELSE 'NEW' END,
                                                    'label', ev.source_label)
                                 ORDER BY ev.effective_date, ev.event_key)
                FROM (
                    SELECT * FROM accounting.events ev
                    WHERE ev.book_id = p_book_id AND ev.superseded_at IS NULL
                      AND ev.recorded_at > v_prev_at AND ev.effective_date < v_prev_at::DATE
                    ORDER BY ev.effective_date, ev.event_key LIMIT 50
                ) ev
            ), '[]'::JSONB)
        ) INTO v_restated;
    END IF;

    UPDATE accounting.runs SET entry_count = v_entries, adjustment_count = v_adjustments, restated = v_restated WHERE id = v_run;
    RETURN v_run;
END;
$$;

-- 5. A position's activity, with each segment's pay date and adjustment and the latest true-up.
CREATE OR REPLACE FUNCTION public.accounting_activity(
    p_basis_code TEXT,
    p_from DATE,
    p_to DATE,
    p_book_id UUID DEFAULT NULL,
    p_position_ids UUID[] DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = accounting, pg_temp
AS $$
DECLARE
    v_books UUID[];
BEGIN
    IF p_from IS NULL OR p_to IS NULL OR p_from > p_to THEN
        RAISE EXCEPTION 'Give a first and last day, the first not after the last.' USING ERRCODE = '22023';
    END IF;
    IF p_position_ids IS NULL OR cardinality(p_position_ids) = 0 THEN
        RAISE EXCEPTION 'Give the positions.' USING ERRCODE = '22023';
    END IF;
    IF cardinality(p_position_ids) > 200 THEN
        RAISE EXCEPTION 'At most 200 positions at a time.' USING ERRCODE = '22023';
    END IF;
    IF p_book_id IS NOT NULL AND NOT accounting.can_read(p_book_id) THEN
        RAISE EXCEPTION 'There is no such book, or you cannot see it.' USING ERRCODE = 'P0002';
    END IF;

    SELECT array_agg(DISTINCT b) INTO v_books
    FROM (
        SELECT p_book_id AS b WHERE p_book_id IS NOT NULL
        UNION
        SELECT DISTINCT l.book_id FROM accounting.lots l
        WHERE p_book_id IS NULL AND l.basis_code = p_basis_code AND l.position_id = ANY (p_position_ids)
    ) x
    WHERE accounting.can_read(b);

    RETURN jsonb_build_object(
        -- Interest received against accrued, payment by payment, from each book's latest run.
        'trueUps', COALESCE((
            SELECT jsonb_agg(t.value || jsonb_build_object('bookId', lr.book_id) ORDER BY t.value ->> 'positionId', t.value ->> 'paymentEnd')
            FROM (
                SELECT DISTINCT ON (r.book_id) r.book_id, r.true_ups
                FROM accounting.runs r
                WHERE r.book_id = ANY (v_books) AND r.basis_code = p_basis_code
                ORDER BY r.book_id, r.finished_at DESC
            ) lr
            CROSS JOIN LATERAL jsonb_array_elements(lr.true_ups) t
            WHERE (t.value ->> 'positionId')::UUID = ANY (p_position_ids)
        ), '[]'::JSONB),
        'lines', COALESCE((
            SELECT jsonb_agg(jsonb_build_object(
                'bookId', e.book_id, 'entryId', e.id, 'accountingDate', e.accounting_date, 'adjustsDate', e.adjusts_date, 'kind', e.kind,
                'status', e.status, 'eventId', e.event_key, 'description', e.description, 'account', l.account_code, 'role', l.role_code,
                'positionId', l.position_id, 'lotId', l.lot_key, 'cause', l.cause, 'amount', l.amount,
                'currency', l.currency, 'localAmount', l.local_amount
            ) ORDER BY e.accounting_date, e.entry_key, l.line_no)
            FROM accounting.journal_entries e
            JOIN accounting.journal_lines l ON l.entry_id = e.id
            WHERE e.book_id = ANY (v_books) AND e.basis_code = p_basis_code AND e.accounting_date BETWEEN p_from AND p_to
              AND l.position_id = ANY (p_position_ids)
              AND (e.kind <> 'ACCRUAL' OR cardinality(p_position_ids) <= 5)
        ), '[]'::JSONB),
        'segments', COALESCE((
            SELECT jsonb_agg(jsonb_build_object(
                'bookId', s.book_id, 'lotId', s.lot_key, 'positionId', s.position_id, 'startsOn', s.starts_on, 'endsOn', s.ends_on, 'days', s.days,
                'face', s.face, 'kind', s.rate_kind, 'index', s.index_code, 'indexRate', s.index_rate, 'indexFrom', s.index_from, 'spread', s.spread,
                'floor', s.floor_rate, 'allInRate', s.all_in_rate, 'pikRate', s.pik_rate, 'dayCount', s.day_count, 'yearFraction', s.year_fraction,
                'cash', s.cash, 'pik', s.pik, 'termsFrom', s.terms_from, 'contractId', s.contract_id, 'termLabel', s.term_label, 'note', s.note,
                'payDate', s.pay_date, 'paymentEnd', s.payment_end, 'adjustment', s.adjustment
            ) ORDER BY s.position_id, s.starts_on, s.lot_key)
            FROM accounting.accrual_segments s
            WHERE s.book_id = ANY (v_books) AND s.basis_code = p_basis_code AND s.position_id = ANY (p_position_ids)
              AND s.starts_on <= p_to AND s.ends_on > p_from
        ), '[]'::JSONB),
        'faceMoves', COALESCE((
            SELECT jsonb_agg(jsonb_build_object('bookId', f.book_id, 'lotId', f.lot_key, 'positionId', f.position_id, 'eventId', f.event_key,
                                                'date', f.move_date, 'face', f.face, 'cost', f.cost, 'cause', f.cause, 'currency', f.currency) ORDER BY f.move_date, f.id)
            FROM accounting.face_moves f
            WHERE f.book_id = ANY (v_books) AND f.basis_code = p_basis_code AND f.position_id = ANY (p_position_ids)
        ), '[]'::JSONB),
        'lots', COALESCE((
            SELECT jsonb_agg(jsonb_build_object('bookId', l.book_id, 'id', l.lot_key, 'positionId', l.position_id, 'openedBy', l.opened_by,
                                                'tradeDate', l.trade_date, 'originalFace', l.original_face, 'originalCost', l.original_cost,
                                                'face', l.face, 'cost', l.cost, 'amortized', l.amortized, 'currency', l.currency,
                                                'amortization', CASE WHEN l.amortization_method IS NULL THEN NULL ELSE jsonb_build_object('method', l.amortization_method, 'maturity', l.maturity, 'yield', l.yield, 'redemption', l.redemption) END
                                                ) ORDER BY l.trade_date, l.lot_key)
            FROM accounting.lots l
            WHERE l.book_id = ANY (v_books) AND l.basis_code = p_basis_code AND l.position_id = ANY (p_position_ids)
        ), '[]'::JSONB),
        'reliefs', COALESCE((
            SELECT jsonb_agg(jsonb_build_object('bookId', r.book_id, 'lotId', r.lot_key, 'positionId', r.position_id, 'eventId', r.event_key,
                                                'date', r.relief_date, 'face', r.face, 'cost', r.cost, 'amortization', r.amortization,
                                                'proceeds', r.proceeds, 'gain', r.gain, 'method', r.method, 'holdingDays', r.holding_days, 'fxGain', r.fx_gain) ORDER BY r.relief_date, r.id)
            FROM accounting.lot_reliefs r
            WHERE r.book_id = ANY (v_books) AND r.basis_code = p_basis_code AND r.position_id = ANY (p_position_ids)
        ), '[]'::JSONB),
        'amortization', COALESCE((
            SELECT jsonb_agg(jsonb_build_object(
                'bookId', a.book_id, 'lotId', a.lot_key, 'positionId', a.position_id, 'startsOn', a.starts_on, 'endsOn', a.ends_on, 'days', a.days,
                'face', a.face, 'carryingStart', a.carrying_start, 'carryingEnd', a.carrying_end, 'amount', a.amount, 'method', a.method,
                'yield', a.yield, 'couponRate', a.coupon_rate, 'maturity', a.maturity, 'note', a.note, 'redemption', a.redemption
            ) ORDER BY a.position_id, a.starts_on, a.lot_key)
            FROM accounting.amortization_segments a
            WHERE a.book_id = ANY (v_books) AND a.basis_code = p_basis_code AND a.position_id = ANY (p_position_ids)
              AND a.starts_on <= p_to
        ), '[]'::JSONB),
        'commitments', COALESCE((
            SELECT jsonb_agg(jsonb_build_object(
                'bookId', c.book_id, 'positionId', c.position_id, 'revolving', c.revolving, 'startsOn', c.starts_on, 'endsOn', c.ends_on,
                'days', c.days, 'commitment', c.commitment, 'funded', c.funded, 'undrawn', c.undrawn, 'feeRate', c.fee_rate,
                'dayCount', c.day_count, 'yearFraction', c.year_fraction, 'fee', c.fee, 'contractId', c.contract_id,
                'termLabel', c.term_label, 'note', c.note
            ) ORDER BY c.position_id, c.starts_on)
            FROM accounting.commitment_segments c
            WHERE c.book_id = ANY (v_books) AND c.basis_code = p_basis_code AND c.position_id = ANY (p_position_ids)
              AND c.starts_on <= p_to AND c.ends_on > p_from
        ), '[]'::JSONB),
        'events', COALESCE((
            SELECT jsonb_agg(jsonb_build_object('bookId', ev.book_id, 'id', ev.event_key, 'typeCode', ev.type_code, 'positionId', ev.position_id,
                                                'effectiveDate', ev.effective_date, 'amount', ev.amount, 'face', ev.face, 'currency', ev.currency,
                                                'source', jsonb_build_object('kind', ev.source_kind, 'id', ev.source_id, 'label', ev.source_label))
                             ORDER BY ev.effective_date, ev.event_key)
            FROM accounting.events ev
            WHERE ev.book_id = ANY (v_books) AND ev.superseded_at IS NULL AND ev.status = 'ACTIVE' AND ev.position_id = ANY (p_position_ids)
              AND ev.effective_date <= p_to
        ), '[]'::JSONB)
    );
END;
$$;

-- 6. What the latest run restated against the one before.
CREATE OR REPLACE FUNCTION public.accounting_restated(p_book_id UUID, p_basis_code TEXT)
RETURNS JSONB
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = accounting, pg_temp
AS $$
BEGIN
    IF NOT accounting.can_read(p_book_id) THEN
        RAISE EXCEPTION 'There is no such book, or you cannot see it.' USING ERRCODE = 'P0002';
    END IF;
    RETURN (
        SELECT jsonb_build_object('runId', r.id, 'finishedAt', r.finished_at, 'restated', r.restated)
        FROM accounting.runs r
        WHERE r.book_id = p_book_id AND r.basis_code = p_basis_code
        ORDER BY r.finished_at DESC LIMIT 1
    );
END;
$$;

-- 7. The setup's names include the facilities policies are set for.
CREATE OR REPLACE FUNCTION public.accounting_setup(p_client_id UUID DEFAULT NULL)
RETURNS JSONB
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = accounting, entity_instances, tenancy, pg_temp
AS $$
DECLARE
    v_client UUID;
BEGIN
    IF p_client_id IS NOT NULL THEN
        IF NOT EXISTS (SELECT 1 FROM tenancy.current_client_ids() c WHERE c = p_client_id) THEN
            RAISE EXCEPTION 'You cannot see that client.' USING ERRCODE = '42501';
        END IF;
        v_client := p_client_id;
    ELSE
        -- The client whose books are in Accounting, of those the caller sees.
        SELECT c INTO v_client
        FROM tenancy.current_client_ids() c
        ORDER BY EXISTS (SELECT 1 FROM accounting.coverage cv WHERE cv.client_id = c) DESC, c
        LIMIT 1;
    END IF;
    IF v_client IS NULL THEN
        RAISE EXCEPTION 'You are not in a client.' USING ERRCODE = '42501';
    END IF;

    RETURN jsonb_build_object(
        'clientId', v_client,
        'canManage', COALESCE(tenancy.has_permission(v_client, 'accounting.manage'), FALSE),
        'setup', accounting.setup_for(v_client),
        'names', COALESCE((
            SELECT jsonb_object_agg(e.id, COALESCE(NULLIF(e.entity_name, ''), e.entity_code))
            FROM entity_instances.master_entities e
            WHERE e.id IN (
                SELECT p.book_id FROM accounting.policies p WHERE p.client_id = v_client AND p.book_id IS NOT NULL
                UNION SELECT p.position_id FROM accounting.policies p WHERE p.client_id = v_client AND p.position_id IS NOT NULL
                UNION SELECT p.security_id FROM accounting.policies p WHERE p.client_id = v_client AND p.security_id IS NOT NULL
            )
        ), '{}'::JSONB),
        'books', COALESCE((
            SELECT jsonb_agg(jsonb_build_object('bookId', b.book_id, 'bookName', b.name) ORDER BY b.name)
            FROM (
                SELECT DISTINCT cv.book_id, COALESCE(NULLIF(e.entity_name, ''), e.entity_code) AS name
                FROM accounting.coverage cv
                JOIN entity_instances.master_entities e ON e.id = cv.book_id
                WHERE cv.client_id = v_client AND cv.position_id IS NULL AND accounting.can_read(cv.book_id)
            ) b
        ), '[]'::JSONB)
    );
END;
$$;

-- 8. Set a policy for the client, a book, a facility or a position.
DROP FUNCTION IF EXISTS public.accounting_set_policy(TEXT, TEXT, TEXT, UUID, UUID, DATE, UUID);
CREATE OR REPLACE FUNCTION public.accounting_set_policy(
    p_basis_code TEXT,
    p_policy_key TEXT,
    p_value TEXT,
    p_book_id UUID DEFAULT NULL,
    p_position_id UUID DEFAULT NULL,
    p_valid_from DATE DEFAULT NULL,
    p_client_id UUID DEFAULT NULL,
    p_security_id UUID DEFAULT NULL
)
RETURNS UUID
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = accounting, entity_instances, tenancy, pg_temp
AS $$
DECLARE
    v_client UUID;
    v_value TEXT := upper(btrim(COALESCE(p_value, '')));
    v_id UUID;
BEGIN
    IF p_policy_key NOT IN ('LOT_RELIEF', 'PAYDOWN_RELIEF', 'AMORTIZATION_METHOD', 'AMORTIZATION_RECAST', 'TRADE_RECOGNITION') THEN
        RAISE EXCEPTION 'There is no policy %.', p_policy_key USING ERRCODE = '22023';
    END IF;
    IF (p_policy_key IN ('LOT_RELIEF', 'PAYDOWN_RELIEF')
            AND v_value NOT IN ('FIFO', 'LIFO', 'HIGHEST_COST', 'LOWEST_COST', 'AVERAGE', 'PRO_RATA', 'SPECIFIC', 'LOWEST_TAX'))
        OR (p_policy_key = 'AMORTIZATION_METHOD' AND v_value NOT IN ('EFFECTIVE_INTEREST', 'STRAIGHT_LINE', 'NONE'))
        OR (p_policy_key = 'AMORTIZATION_RECAST' AND v_value NOT IN ('PROSPECTIVE', 'RETROSPECTIVE'))
        OR (p_policy_key = 'TRADE_RECOGNITION' AND v_value NOT IN ('TRADE_DATE', 'SETTLE_DATE')) THEN
        RAISE EXCEPTION '% is not a choice for %.', p_value, p_policy_key USING ERRCODE = '22023';
    END IF;

    v_client := COALESCE(accounting.client_of(p_book_id), accounting.client_of(p_position_id), accounting.client_of(p_security_id), p_client_id);
    IF v_client IS NULL THEN
        SELECT c INTO v_client FROM tenancy.current_client_ids() c
        ORDER BY EXISTS (SELECT 1 FROM accounting.coverage cv WHERE cv.client_id = c) DESC, c LIMIT 1;
    END IF;
    IF v_client IS NULL THEN
        RAISE EXCEPTION 'Say which client the policy is for.' USING ERRCODE = '22023';
    END IF;
    IF p_position_id IS NOT NULL AND accounting.client_of(p_position_id) IS DISTINCT FROM v_client THEN
        RAISE EXCEPTION 'That position is not in this client.' USING ERRCODE = '22023';
    END IF;
    IF p_security_id IS NOT NULL AND accounting.client_of(p_security_id) IS DISTINCT FROM v_client THEN
        RAISE EXCEPTION 'That facility is not in this client.' USING ERRCODE = '22023';
    END IF;
    IF p_security_id IS NOT NULL AND p_position_id IS NOT NULL THEN
        RAISE EXCEPTION 'Set a policy for a facility or for one position, not both.' USING ERRCODE = '22023';
    END IF;

    IF p_book_id IS NOT NULL THEN
        IF NOT accounting.can_manage(p_book_id) THEN
            RAISE EXCEPTION 'You need the accounting.manage permission and write access to this book.' USING ERRCODE = '42501';
        END IF;
    ELSIF NOT ops.is_service_role() AND NOT (
        EXISTS (SELECT 1 FROM tenancy.current_client_ids() c WHERE c = v_client)
        AND COALESCE(tenancy.has_permission(v_client, 'accounting.manage'), FALSE)
    ) THEN
        RAISE EXCEPTION 'You need the accounting.manage permission for this client.' USING ERRCODE = '42501';
    END IF;

    IF NOT EXISTS (SELECT 1 FROM accounting.bases b WHERE b.code = p_basis_code AND (b.client_id IS NULL OR b.client_id = v_client)) THEN
        RAISE EXCEPTION 'There is no basis %.', p_basis_code USING ERRCODE = '22023';
    END IF;

    -- The clock, not the transaction's start: two settings in one transaction keep their order.
    INSERT INTO accounting.policies (client_id, basis_code, policy_key, value, book_id, position_id, security_id, valid_from, created_by, created_at)
    VALUES (v_client, p_basis_code, p_policy_key, v_value, p_book_id, p_position_id, p_security_id, COALESCE(p_valid_from, DATE '1900-01-01'), auth.uid(), clock_timestamp())
    RETURNING id INTO v_id;
    RETURN v_id;
END;
$$;

REVOKE ALL ON FUNCTION public.accounting_restated(UUID, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.accounting_restated(UUID, TEXT) TO authenticated, service_role;
REVOKE ALL ON FUNCTION public.accounting_set_policy(TEXT, TEXT, TEXT, UUID, UUID, DATE, UUID, UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.accounting_set_policy(TEXT, TEXT, TEXT, UUID, UUID, DATE, UUID, UUID) TO authenticated, service_role;

NOTIFY pgrst, 'reload schema';

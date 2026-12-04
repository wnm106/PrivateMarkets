-- =============================================================================
-- Accounting: currencies, up-front fees and exit fees
-- =============================================================================
-- docs/INVESTMENT_ACCOUNTING.md, "Currencies and fees". What this adds:
--
--   - Event effects UPFRONT_FEE and EXIT_FEE. On a basis that amortizes, an
--     up-front fee (OID, origination, closing) goes into the lot's cost and
--     accretes to face; an exit fee on a contract that states its rate accretes
--     into the carrying value, and the repayment takes it into proceeds.
--   - Face move cause FEE: an up-front fee lowers a lot's cost, not its face.
--   - Each journal line keeps its currency and its amount in that currency
--     beside the book-currency amount; each lot its currency and the amount it
--     accretes to; each relief its realized foreign exchange.
--   - Attribute CONTRACT_EXIT_FEE_RATE on interest contracts.
--   - accounting_write_run writes the new fields; accounting_activity and
--     accounting_transactions return them; accounting_lock_day will not lock a
--     run that left a position untranslated for want of an exchange rate.
--
-- The event types, the deferred fee income and foreign exchange accounts and
-- their posting rules are rows: supabase/seed/accounting_standard.sql.
-- =============================================================================

-- 1. Schema.
ALTER TABLE accounting.event_types DROP CONSTRAINT IF EXISTS event_types_effect_check;
ALTER TABLE accounting.event_types ADD CONSTRAINT event_types_effect_check
    CHECK (effect IN ('BUY', 'SELL', 'PAYDOWN', 'INCOME', 'PIK', 'MANUAL', 'VALUE', 'ACCRUED', 'COMMITMENT_INCREASE', 'COMMITMENT_DECREASE',
                      'UPFRONT_FEE', 'EXIT_FEE'));

ALTER TABLE accounting.face_moves DROP CONSTRAINT IF EXISTS face_moves_cause_check;
ALTER TABLE accounting.face_moves ADD CONSTRAINT face_moves_cause_check
    CHECK (cause IN ('OPENING', 'PURCHASE', 'SALE', 'PAYDOWN', 'PIK', 'FEE'));
ALTER TABLE accounting.face_moves ADD COLUMN IF NOT EXISTS currency TEXT;

ALTER TABLE accounting.journal_lines ADD COLUMN IF NOT EXISTS currency TEXT;
ALTER TABLE accounting.journal_lines ADD COLUMN IF NOT EXISTS local_amount NUMERIC(20, 2);
COMMENT ON COLUMN accounting.journal_lines.currency IS 'Currency the line arose in. amount is always in the book currency.';
COMMENT ON COLUMN accounting.journal_lines.local_amount IS 'The line in its own currency, before translation into the book currency.';

ALTER TABLE accounting.lots ADD COLUMN IF NOT EXISTS currency TEXT;
ALTER TABLE accounting.lots ADD COLUMN IF NOT EXISTS redemption NUMERIC(20, 2);
COMMENT ON COLUMN accounting.lots.currency IS 'Currency the lot is held in. face, cost, amortized and redemption are in this currency; the journal carries them in the book currency at the rates they were booked at.';
COMMENT ON COLUMN accounting.lots.redemption IS 'What the lot accretes to by maturity: face, plus an exit fee when the contract states one.';

ALTER TABLE accounting.lot_reliefs ADD COLUMN IF NOT EXISTS fx_gain NUMERIC(20, 2) NOT NULL DEFAULT 0;
COMMENT ON COLUMN accounting.lot_reliefs.fx_gain IS 'Realized foreign exchange on what was relieved, in the book currency: its carrying value at the day''s rate less the same at the rates it was booked at. face, cost, proceeds and gain are in the lot''s currency.';

ALTER TABLE accounting.amortization_segments ADD COLUMN IF NOT EXISTS redemption NUMERIC(20, 2);

-- 2. The exit fee a contract states.
ALTER TABLE metadata_register.attribute_register DISABLE TRIGGER trg_validate_derived_attribute;
INSERT INTO metadata_register.attribute_register (
    attribute_code, attribute_name, data_type, description, domain_code,
    reference_list_code, is_multi_valued, is_required, default_precedence_rank,
    display_section, display_group, is_editable, is_visible,
    is_time_varying, time_dimension, numeric_precision
) VALUES (
    'CONTRACT_EXIT_FEE_RATE', 'Exit Fee', 'PERCENTAGE',
    'Fee due on repayment, as a percent of the principal repaid. 2 is 2 percent. A basis that amortizes accretes it into the carrying value over the life.',
    'INTEREST_CONTRACT', NULL, FALSE, FALSE, 100, 'Fees', 600, TRUE, TRUE, FALSE, 'NONE', 6
)
ON CONFLICT (attribute_code) DO UPDATE
SET attribute_name = EXCLUDED.attribute_name,
    description = EXCLUDED.description,
    data_type = EXCLUDED.data_type,
    display_section = EXCLUDED.display_section,
    display_group = EXCLUDED.display_group,
    numeric_precision = EXCLUDED.numeric_precision;
ALTER TABLE metadata_register.attribute_register ENABLE TRIGGER trg_validate_derived_attribute;

INSERT INTO metadata_register.attribute_sections (domain_code, section_name, display_order, column_count)
SELECT 'INTEREST_CONTRACT', 'Fees', 35, 4
WHERE NOT EXISTS (
    SELECT 1 FROM metadata_register.attribute_sections s
    WHERE s.domain_code = 'INTEREST_CONTRACT' AND lower(s.section_name) = 'fees'
);

INSERT INTO metadata_register.template_attribute_assignments (template_id, attribute_id, is_required, precedence_rank, display_order)
SELECT t.id, a.id, FALSE, 100, 600
FROM metadata_register.attribute_register a
JOIN metadata_register.domain_templates t ON t.template_code = 'INTEREST_CONTRACT_STANDARD'
WHERE a.attribute_code = 'CONTRACT_EXIT_FEE_RATE'
ON CONFLICT (template_id, attribute_id) DO NOTHING;

-- 3. A run writes each line's currency, each lot's currency and redemption, and each relief's exchange gain.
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
BEGIN
    PERFORM accounting.require_service_role();
    IF v_client IS NULL THEN
        RAISE EXCEPTION 'There is no such book.' USING ERRCODE = 'P0002';
    END IF;
    PERFORM pg_advisory_xact_lock(hashtextextended('accounting:' || p_book_id::TEXT || ':' || p_basis_code, 0));
    IF accounting.locked_through(p_book_id, p_basis_code) IS DISTINCT FROM p_locked_through THEN
        RAISE EXCEPTION 'A day was locked while the run was working. Run again.' USING ERRCODE = '40001';
    END IF;

    SELECT COUNT(DISTINCT e.id), COALESCE(SUM(-l.amount) FILTER (WHERE a.account_type IN ('INCOME', 'EXPENSE')), 0)
    INTO v_replaced_entries, v_replaced_pnl
    FROM accounting.journal_entries e
    JOIN accounting.journal_lines l ON l.entry_id = e.id
    LEFT JOIN LATERAL (
        SELECT account_type FROM accounting.accounts x
        WHERE x.code = l.account_code AND (x.client_id IS NULL OR x.client_id = v_client)
        ORDER BY x.client_id NULLS LAST LIMIT 1
    ) a ON TRUE
    WHERE e.book_id = p_book_id AND e.basis_code = p_basis_code AND e.status = 'COMPUTED';

    INSERT INTO accounting.runs (client_id, book_id, basis_code, job_run_id, locked_through, event_count, flags, skipped, replaced)
    VALUES (
        v_client, p_book_id, p_basis_code, p_job_run_id, p_locked_through,
        COALESCE((p_run ->> 'eventCount')::INTEGER, 0),
        COALESCE(p_run -> 'flags', '[]'::JSONB),
        COALESCE(p_run -> 'skipped', '[]'::JSONB),
        jsonb_build_object('entries', v_replaced_entries, 'pnl', v_replaced_pnl)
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
        index_from, spread, floor_rate, all_in_rate, pik_rate, day_count, year_fraction, cash, pik, terms_from, contract_id, term_label, note
    )
    SELECT v_client, p_book_id, p_basis_code, v_run, s ->> 'lotId', (s ->> 'positionId')::UUID, (s ->> 'startsOn')::DATE, (s ->> 'endsOn')::DATE,
           (s ->> 'days')::INTEGER, round((s ->> 'face')::NUMERIC, 2), s ->> 'kind', s ->> 'index', (s ->> 'indexRate')::NUMERIC,
           s ->> 'indexFrom', (s ->> 'spread')::NUMERIC, (s ->> 'floor')::NUMERIC, (s ->> 'allInRate')::NUMERIC,
           COALESCE((s ->> 'pikRate')::NUMERIC, 0), s ->> 'dayCount', (s ->> 'yearFraction')::NUMERIC,
           round((s ->> 'cash')::NUMERIC, 2), round((s ->> 'pik')::NUMERIC, 2), s ->> 'termsFrom',
           NULLIF(s ->> 'contractId', '')::UUID, COALESCE(s ->> 'termLabel', ''), s ->> 'note'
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

    UPDATE accounting.runs SET entry_count = v_entries, adjustment_count = v_adjustments WHERE id = v_run;
    RETURN v_run;
END;
$$;

-- 4. A position's activity, in each line's own currency too.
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
                'cash', s.cash, 'pik', s.pik, 'termsFrom', s.terms_from, 'contractId', s.contract_id, 'termLabel', s.term_label, 'note', s.note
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

-- 5. A book's transactions, with each entry's amounts in its own currency.
CREATE OR REPLACE FUNCTION public.accounting_transactions(
    p_book_id UUID,
    p_basis_code TEXT,
    p_from DATE,
    p_to DATE
)
RETURNS JSONB
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = accounting, pg_temp
AS $$
BEGIN
    IF NOT accounting.can_read(p_book_id) THEN
        RAISE EXCEPTION 'There is no such book, or you cannot see it.' USING ERRCODE = 'P0002';
    END IF;
    IF p_from IS NULL OR p_to IS NULL OR p_from > p_to THEN
        RAISE EXCEPTION 'Give a first and last day, the first not after the last.' USING ERRCODE = '22023';
    END IF;

    RETURN jsonb_build_object(
        'entries', COALESCE((
            SELECT jsonb_agg(jsonb_build_object(
                'entryId', x.id, 'date', x.accounting_date, 'adjustsDate', x.adjusts_date, 'kind', x.kind, 'status', x.status,
                'eventId', x.event_key, 'description', x.description, 'positionId', x.position_id, 'byRole', x.by_role, 'causes', x.causes,
                'event', x.event, 'byRoleLocal', x.by_role_local, 'currencies', x.currencies
            ) ORDER BY x.accounting_date, x.entry_key)
            FROM (
                SELECT e.id, e.accounting_date, e.adjusts_date, e.kind, e.status, e.event_key, e.entry_key, e.description,
                       (array_agg(l.position_id) FILTER (WHERE l.position_id IS NOT NULL))[1] AS position_id,
                       (SELECT jsonb_object_agg(r.role_code, r.amount) FROM (
                            SELECT l2.role_code, SUM(l2.amount) AS amount FROM accounting.journal_lines l2
                            WHERE l2.entry_id = e.id GROUP BY l2.role_code
                        ) r) AS by_role,
                       CASE WHEN bool_or(l.local_amount IS DISTINCT FROM l.amount AND l.local_amount IS NOT NULL) THEN
                           (SELECT jsonb_object_agg(r.role_code, jsonb_build_object('currency', r.currency, 'amount', r.amount)) FROM (
                                SELECT l2.role_code, MIN(l2.currency) AS currency, SUM(COALESCE(l2.local_amount, l2.amount)) AS amount
                                FROM accounting.journal_lines l2
                                WHERE l2.entry_id = e.id GROUP BY l2.role_code
                            ) r)
                       END AS by_role_local,
                       to_jsonb(array_agg(DISTINCT l.currency) FILTER (WHERE l.currency IS NOT NULL)) AS currencies,
                       to_jsonb(array_agg(DISTINCT l.cause)) AS causes,
                       (SELECT jsonb_build_object('typeCode', ev.type_code, 'effectiveDate', ev.effective_date, 'settleDate', ev.settle_date,
                                                  'amount', ev.amount, 'face', ev.face, 'currency', ev.currency, 'sourceKind', ev.source_kind,
                                                  'sourceLabel', ev.source_label)
                        FROM accounting.events ev
                        WHERE ev.book_id = e.book_id AND ev.event_key = e.event_key AND ev.superseded_at IS NULL
                        LIMIT 1) AS event
                FROM accounting.journal_entries e
                JOIN accounting.journal_lines l ON l.entry_id = e.id
                WHERE e.book_id = p_book_id AND e.basis_code = p_basis_code AND e.accounting_date BETWEEN p_from AND p_to
                  AND e.kind <> 'ACCRUAL'
                GROUP BY e.id
                ORDER BY e.accounting_date, e.entry_key
                LIMIT 3000
            ) x
        ), '[]'::JSONB),
        'accruals', COALESCE((
            SELECT jsonb_agg(jsonb_build_object(
                'positionId', a.position_id, 'month', a.month, 'from', a.first_day, 'to', a.last_day, 'days', a.days,
                'cause', a.cause, 'role', a.role_code, 'amount', a.amount, 'status', a.status
            ) ORDER BY a.month, a.position_id, a.cause, a.role_code)
            FROM (
                SELECT l.position_id, to_char(e.accounting_date, 'YYYY-MM') AS month, MIN(e.accounting_date) AS first_day, MAX(e.accounting_date) AS last_day,
                       COUNT(DISTINCT e.accounting_date) AS days, l.cause, l.role_code, SUM(l.amount) AS amount,
                       CASE WHEN bool_and(e.status = 'POSTED') THEN 'POSTED' WHEN bool_or(e.status = 'POSTED') THEN 'PART' ELSE 'COMPUTED' END AS status
                FROM accounting.journal_entries e
                JOIN accounting.journal_lines l ON l.entry_id = e.id
                WHERE e.book_id = p_book_id AND e.basis_code = p_basis_code AND e.accounting_date BETWEEN p_from AND p_to
                  AND e.kind = 'ACCRUAL'
                GROUP BY l.position_id, to_char(e.accounting_date, 'YYYY-MM'), l.cause, l.role_code
            ) a
        ), '[]'::JSONB),
        'reliefs', COALESCE((
            SELECT jsonb_agg(jsonb_build_object('lotId', r.lot_key, 'positionId', r.position_id, 'eventId', r.event_key, 'date', r.relief_date,
                                                'face', r.face, 'cost', r.cost, 'amortization', r.amortization, 'proceeds', r.proceeds, 'gain', r.gain,
                                                'method', r.method, 'holdingDays', r.holding_days, 'fxGain', r.fx_gain) ORDER BY r.relief_date, r.id)
            FROM accounting.lot_reliefs r
            WHERE r.book_id = p_book_id AND r.basis_code = p_basis_code AND r.relief_date BETWEEN p_from AND p_to
        ), '[]'::JSONB)
    );
END;
$$;

-- 6. A day cannot be locked while a position waits for an exchange rate.
CREATE OR REPLACE FUNCTION public.accounting_lock_day(
    p_book_id UUID,
    p_basis_code TEXT,
    p_through DATE,
    p_note TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = accounting, tenancy, pg_temp
AS $$
DECLARE
    v_client UUID := accounting.client_of(p_book_id);
    v_locked DATE;
    v_run accounting.runs;
    v_blocking INTEGER;
    v_posted INTEGER;
BEGIN
    IF v_client IS NULL OR NOT accounting.can_read(p_book_id) THEN
        RAISE EXCEPTION 'There is no such book, or you cannot see it.' USING ERRCODE = 'P0002';
    END IF;
    IF NOT accounting.can_manage(p_book_id) THEN
        RAISE EXCEPTION 'You need the accounting.manage permission and write access to this book.' USING ERRCODE = '42501';
    END IF;
    IF p_through IS NULL OR p_through > CURRENT_DATE THEN
        RAISE EXCEPTION 'A day can be locked once it has started, not before.' USING ERRCODE = '22023';
    END IF;

    -- One lock at a time per book and basis.
    PERFORM pg_advisory_xact_lock(hashtextextended('accounting:' || p_book_id::TEXT || ':' || p_basis_code, 0));

    v_locked := accounting.locked_through(p_book_id, p_basis_code);
    IF v_locked IS NOT NULL AND p_through <= v_locked THEN
        RAISE EXCEPTION 'Already locked through %.', v_locked USING ERRCODE = '22023';
    END IF;

    SELECT * INTO v_run FROM accounting.runs
    WHERE book_id = p_book_id AND basis_code = p_basis_code
    ORDER BY finished_at DESC LIMIT 1;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'Run the books before locking a day.' USING ERRCODE = '22023';
    END IF;
    IF EXISTS (SELECT 1 FROM accounting.events WHERE book_id = p_book_id AND recorded_at > v_run.finished_at) THEN
        RAISE EXCEPTION 'Events have changed since the last run. Run the books, then lock.' USING ERRCODE = '22023';
    END IF;
    SELECT COUNT(*) INTO v_blocking
    FROM jsonb_array_elements(v_run.flags) f
    WHERE f ->> 'kind' IN ('NO_ACCOUNT', 'UNBALANCED', 'UNKNOWN_TYPE', 'NO_POSTING_RULE', 'NO_FX_RATE');
    IF v_blocking > 0 THEN
        RAISE EXCEPTION 'The last run left % event(s) unposted (no account, no rule, no exchange rate, or not in balance). Fix them before locking.', v_blocking USING ERRCODE = '22023';
    END IF;

    UPDATE accounting.journal_entries
    SET status = 'POSTED', posted_at = NOW(), posted_by = auth.uid()
    WHERE book_id = p_book_id AND basis_code = p_basis_code AND status = 'COMPUTED' AND accounting_date <= p_through;
    GET DIAGNOSTICS v_posted = ROW_COUNT;

    INSERT INTO accounting.day_locks (client_id, book_id, basis_code, locked_through, run_id, posted_entries, note, locked_by)
    VALUES (v_client, p_book_id, p_basis_code, p_through, v_run.id, v_posted, NULLIF(btrim(COALESCE(p_note, '')), ''), auth.uid());

    RETURN jsonb_build_object('lockedThrough', p_through, 'postedEntries', v_posted, 'previous', v_locked);
END;
$$;

NOTIFY pgrst, 'reload schema';

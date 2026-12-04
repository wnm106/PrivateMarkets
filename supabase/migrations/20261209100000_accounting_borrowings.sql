-- =============================================================================
-- Accounting: borrowings, reset periods and first-out / last-out pieces
-- =============================================================================
-- docs/INVESTMENT_ACCOUNTING.md, "Borrowings", and docs/CASHFLOW_ENGINE.md,
-- "Reset periods and pay days" and "First-out and last-out". What this adds:
--
--   - Event effect BORROWING: a draw, repayment, or interest or fee paid on a
--     credit facility the book borrows on, and what was drawn when the books
--     start. The rules post AMOUNT; what they post to the BORROWINGS role
--     moves the balance the engine charges interest on.
--   - Posting rule amount key AMOUNT.
--   - accounting.borrowing_segments: each facility's drawn balance, what
--     interest is charged on, the rate and the interest and unused fee accrued,
--     by stretch. accounting.runs.sweeps: the waterfall's check of principal
--     collected against facility repayments after the reinvestment period.
--   - Contract attributes for pay days: CONTRACT_INTEREST_PAYMENT_DAY,
--     CONTRACT_PRINCIPAL_FREQUENCY and CONTRACT_PRINCIPAL_PAYMENT_DAY. The
--     interest period follows CONTRACT_RESET_FREQUENCY.
--   - The split of a unitranche under an agreement among lenders: AAL_* on the
--     security, and the piece a position or deal tranche holds.
--   - Relationship FACILITY_CONTRACT: interest contracts under a facility.
--   - accounting_write_run writes the borrowings and sweeps;
--     accounting_borrowings reads them.
--
-- The event types, roles, accounts, account map and posting rules are rows:
-- supabase/seed/accounting_standard.sql.
-- =============================================================================

-- 1. Schema.
ALTER TABLE accounting.event_types DROP CONSTRAINT IF EXISTS event_types_effect_check;
ALTER TABLE accounting.event_types ADD CONSTRAINT event_types_effect_check
    CHECK (effect IN ('BUY', 'SELL', 'PAYDOWN', 'INCOME', 'PIK', 'MANUAL', 'VALUE', 'ACCRUED', 'COMMITMENT_INCREASE', 'COMMITMENT_DECREASE',
                      'UPFRONT_FEE', 'EXIT_FEE', 'BORROWING'));

ALTER TABLE accounting.posting_rules DROP CONSTRAINT IF EXISTS posting_rules_amount_key_check;
ALTER TABLE accounting.posting_rules ADD CONSTRAINT posting_rules_amount_key_check
    CHECK (amount_key IN ('COST', 'PROCEEDS', 'COST_RELIEVED', 'GAIN', 'INCOME', 'UNREALIZED', 'UNREALIZED_REVERSAL', 'AMORTIZATION', 'AMORTIZATION_RELIEVED', 'AMOUNT'));

ALTER TABLE accounting.runs ADD COLUMN IF NOT EXISTS sweeps JSONB NOT NULL DEFAULT '[]'::JSONB;
COMMENT ON COLUMN accounting.runs.sweeps IS
    'For each facility past its reinvestment end: principal collected on the loans pledged to it (or the whole book when none are linked) against what was repaid on the facility, and what the waterfall still owes it.';

CREATE TABLE IF NOT EXISTS accounting.borrowing_segments (
    id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    client_id UUID NOT NULL REFERENCES tenancy.clients(id) ON DELETE CASCADE,
    book_id UUID NOT NULL REFERENCES entity_instances.master_entities(id) ON DELETE CASCADE,
    basis_code TEXT NOT NULL,
    run_id UUID REFERENCES accounting.runs(id),
    facility_id UUID NOT NULL,
    starts_on DATE NOT NULL,
    ends_on DATE NOT NULL,
    days INTEGER NOT NULL,
    drawn NUMERIC(20, 2) NOT NULL,
    charged NUMERIC(20, 2) NOT NULL,
    commitment NUMERIC(20, 2),
    undrawn NUMERIC(20, 2) NOT NULL DEFAULT 0,
    index_code TEXT,
    index_rate NUMERIC(12, 8),
    spread NUMERIC(12, 8),
    all_in_rate NUMERIC(12, 8),
    day_count TEXT NOT NULL,
    year_fraction NUMERIC(14, 10) NOT NULL,
    interest NUMERIC(20, 2) NOT NULL DEFAULT 0,
    fee_rate NUMERIC(12, 8),
    fee NUMERIC(20, 2) NOT NULL DEFAULT 0,
    contract_id UUID,
    term_label TEXT NOT NULL DEFAULT '',
    note TEXT,
    CHECK (ends_on > starts_on)
);
CREATE INDEX IF NOT EXISTS idx_accounting_borrowings ON accounting.borrowing_segments (book_id, basis_code, facility_id, starts_on);
COMMENT ON TABLE accounting.borrowing_segments IS
    'Each credit facility the book borrows on, from starts_on up to (not including) ends_on: drawn, what interest is charged on (drawn, or the minimum use once the ramp ends), the rate, and the interest and unused fee accrued. Never crosses a month end, a draw or repayment, or a rate reset. The interest and fee post to the payable through the day''s accrual entry.';
ALTER TABLE accounting.borrowing_segments ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON accounting.borrowing_segments FROM PUBLIC, anon, authenticated;

-- 2. Attributes: pay days on a contract, and the first-out / last-out split.
INSERT INTO metadata_register.reference_lists (list_code, list_name, domain_code, description) VALUES
    ('AAL_PIECE', 'Unitranche Piece', 'POSITION', 'The first-out or last-out piece of a unitranche split under an agreement among lenders')
ON CONFLICT (list_code) DO NOTHING;

INSERT INTO metadata_register.reference_list_values (list_id, value_code, value_label, display_order, synonyms)
SELECT rl.id, v.code, v.label, v.ord, v.syn::jsonb
FROM metadata_register.reference_lists rl
JOIN (VALUES
    ('AAL_PIECE', 'FIRST_OUT', 'First out', 1, '["FO", "Senior", "Super senior", "First-out"]'),
    ('AAL_PIECE', 'LAST_OUT', 'Last out', 2, '["LO", "Junior", "Stretch", "Last-out"]')
) AS v(list, code, label, ord, syn) ON v.list = rl.list_code
ON CONFLICT DO NOTHING;

ALTER TABLE metadata_register.attribute_register DISABLE TRIGGER trg_validate_derived_attribute;
INSERT INTO metadata_register.attribute_register (
    attribute_code, attribute_name, data_type, description, domain_code,
    reference_list_code, is_multi_valued, is_required, default_precedence_rank,
    display_section, display_group, is_editable, is_visible,
    is_time_varying, time_dimension
)
SELECT v.code, v.name, v.dtype, v.descr, v.dom, v.list, FALSE, FALSE, 100, v.section, v.grp, TRUE, TRUE, FALSE, 'NONE'
FROM (VALUES
    ('CONTRACT_INTEREST_PAYMENT_DAY', 'Interest Payment Day', 'INTEGER',
     'Day of the month interest is paid, on or after the end of the payment period, moved to a business day. 15 pays on the 15th. Blank pays at the period end plus any payment delay.',
     'INTEREST_CONTRACT', NULL, 'Period', 72),
    ('CONTRACT_PRINCIPAL_FREQUENCY', 'Principal Frequency', 'REFERENCE_LIST',
     'How often scheduled principal is due, when it is not with interest. Blank: with each interest payment.',
     'INTEREST_CONTRACT', 'CONTRACT_FREQUENCY', 'Period', 74),
    ('CONTRACT_PRINCIPAL_PAYMENT_DAY', 'Principal Payment Day', 'INTEGER',
     'Day of the month scheduled principal is paid, on or after the end of the principal period, moved to a business day. Blank: on the interest pay date.',
     'INTEREST_CONTRACT', NULL, 'Period', 76),
    ('AAL_FIRST_OUT_SHARE', 'First-Out Share', 'PERCENTAGE',
     'The first-out piece''s share of the unitranche under the agreement among lenders. 60 is 60 percent. Blank: the loan is not split.',
     'SECURITY', NULL, 'Agreement Among Lenders', 10),
    ('AAL_FIRST_OUT_SPREAD_BPS', 'First-Out Spread', 'DECIMAL',
     'Spread the first-out piece earns over the loan''s index, in basis points. The last-out earns what is left of the borrower''s interest.',
     'SECURITY', NULL, 'Agreement Among Lenders', 20),
    ('AAL_FIRST_OUT_FIXED_RATE', 'First-Out Fixed Rate', 'PERCENTAGE',
     'A fixed rate the first-out piece earns instead of a spread, on a fixed-rate loan. 8 is 8 percent.',
     'SECURITY', NULL, 'Agreement Among Lenders', 30),
    ('AAL_TRIGGER_DATE', 'Waterfall Trigger Date', 'DATE',
     'The day a trigger event (a payment or bankruptcy default) took effect. From then principal goes to the first-out until it is repaid, then to the last-out; before it, pro rata.',
     'SECURITY', NULL, 'Agreement Among Lenders', 40),
    ('POSITION_AAL_PIECE', 'Unitranche Piece', 'REFERENCE_LIST',
     'The piece of a split unitranche this position holds. Its interest and principal are the piece''s share under the agreement among lenders.',
     'POSITION', 'AAL_PIECE', 'Terms', 90),
    ('TRANCHE_AAL_PIECE', 'Unitranche Piece', 'REFERENCE_LIST',
     'The piece of a split unitranche this tranche is. Its projected flows are the piece''s share under the agreement among lenders.',
     'DEAL_TRANCHE', 'AAL_PIECE', 'Terms', 90)
) AS v(code, name, dtype, descr, dom, list, section, grp)
ON CONFLICT (attribute_code) DO UPDATE
SET attribute_name = EXCLUDED.attribute_name,
    description = EXCLUDED.description,
    data_type = EXCLUDED.data_type,
    reference_list_code = EXCLUDED.reference_list_code,
    display_section = EXCLUDED.display_section,
    display_group = EXCLUDED.display_group;
ALTER TABLE metadata_register.attribute_register ENABLE TRIGGER trg_validate_derived_attribute;

INSERT INTO metadata_register.attribute_sections (domain_code, section_name, display_order, column_count)
SELECT 'SECURITY', 'Agreement Among Lenders', 60, 4
WHERE NOT EXISTS (
    SELECT 1 FROM metadata_register.attribute_sections s
    WHERE s.domain_code = 'SECURITY' AND lower(s.section_name) = 'agreement among lenders'
);

INSERT INTO metadata_register.template_attribute_assignments (template_id, attribute_id, is_required, precedence_rank, display_order)
SELECT t.id, a.id, FALSE, 100, COALESCE(a.display_group, 0)
FROM metadata_register.attribute_register a
JOIN metadata_register.domain_templates t
  ON t.domain_code = a.domain_code
 AND t.template_code IN ('INTEREST_CONTRACT_STANDARD', 'SECURITY_STANDARD', 'POSITION_STANDARD', 'DEAL_TRANCHE_STANDARD')
WHERE a.attribute_code IN (
    'CONTRACT_INTEREST_PAYMENT_DAY', 'CONTRACT_PRINCIPAL_FREQUENCY', 'CONTRACT_PRINCIPAL_PAYMENT_DAY',
    'AAL_FIRST_OUT_SHARE', 'AAL_FIRST_OUT_SPREAD_BPS', 'AAL_FIRST_OUT_FIXED_RATE', 'AAL_TRIGGER_DATE',
    'POSITION_AAL_PIECE', 'TRANCHE_AAL_PIECE'
)
ON CONFLICT (template_id, attribute_id) DO NOTHING;

-- 3. Interest contracts under a credit facility: its rate, resets and pay days, as a loan's.
INSERT INTO metadata_register.relationship_types (
    relationship_code, relationship_name, parent_domain_code, child_domain_code,
    description, cardinality, is_required
) VALUES
    ('FACILITY_CONTRACT', 'Facility contracts', 'CREDIT_FACILITY', 'INTEREST_CONTRACT',
     'Interest contracts outstanding on a credit facility: the rate it charges, how often it resets and the days interest and principal are paid', 'ONE_TO_MANY', FALSE)
ON CONFLICT (relationship_code) DO UPDATE
SET relationship_name = EXCLUDED.relationship_name,
    parent_domain_code = EXCLUDED.parent_domain_code,
    child_domain_code = EXCLUDED.child_domain_code,
    description = EXCLUDED.description,
    cardinality = EXCLUDED.cardinality;

-- 4. A run writes each facility's borrowing segments and the waterfall's sweep.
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

    INSERT INTO accounting.runs (client_id, book_id, basis_code, job_run_id, locked_through, event_count, flags, skipped, replaced, sweeps)
    VALUES (
        v_client, p_book_id, p_basis_code, p_job_run_id, p_locked_through,
        COALESCE((p_run ->> 'eventCount')::INTEGER, 0),
        COALESCE(p_run -> 'flags', '[]'::JSONB),
        COALESCE(p_run -> 'skipped', '[]'::JSONB),
        jsonb_build_object('entries', v_replaced_entries, 'pnl', v_replaced_pnl),
        COALESCE(p_run -> 'sweeps', '[]'::JSONB)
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

    UPDATE accounting.runs SET entry_count = v_entries, adjustment_count = v_adjustments WHERE id = v_run;
    RETURN v_run;
END;
$$;


-- 5. What a book owes its facilities: the segments, the latest run's sweep, and the facility events.
CREATE OR REPLACE FUNCTION public.accounting_borrowings(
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
    IF p_from IS NULL OR p_to IS NULL OR p_from > p_to THEN
        RAISE EXCEPTION 'Give a first and last day, the first not after the last.' USING ERRCODE = '22023';
    END IF;
    IF NOT accounting.can_read(p_book_id) THEN
        RAISE EXCEPTION 'There is no such book, or you cannot see it.' USING ERRCODE = 'P0002';
    END IF;
    RETURN jsonb_build_object(
        'segments', COALESCE((
            SELECT jsonb_agg(jsonb_build_object(
                'facilityId', b.facility_id, 'startsOn', b.starts_on, 'endsOn', b.ends_on, 'days', b.days, 'drawn', b.drawn,
                'charged', b.charged, 'commitment', b.commitment, 'undrawn', b.undrawn, 'index', b.index_code, 'indexRate', b.index_rate,
                'spread', b.spread, 'allInRate', b.all_in_rate, 'dayCount', b.day_count, 'yearFraction', b.year_fraction,
                'interest', b.interest, 'feeRate', b.fee_rate, 'fee', b.fee, 'contractId', b.contract_id, 'termLabel', b.term_label, 'note', b.note
            ) ORDER BY b.facility_id, b.starts_on)
            FROM accounting.borrowing_segments b
            WHERE b.book_id = p_book_id AND b.basis_code = p_basis_code AND b.starts_on <= p_to AND b.ends_on > p_from
        ), '[]'::JSONB),
        'sweeps', COALESCE((
            SELECT r.sweeps FROM accounting.runs r
            WHERE r.book_id = p_book_id AND r.basis_code = p_basis_code
            ORDER BY r.finished_at DESC LIMIT 1
        ), '[]'::JSONB),
        'events', COALESCE((
            SELECT jsonb_agg(jsonb_build_object('id', ev.event_key, 'typeCode', ev.type_code, 'facilityId', ev.position_id,
                                                'effectiveDate', ev.effective_date, 'amount', ev.amount, 'currency', ev.currency,
                                                'source', jsonb_build_object('kind', ev.source_kind, 'id', ev.source_id, 'label', ev.source_label))
                             ORDER BY ev.effective_date, ev.event_key)
            FROM accounting.events ev
            WHERE ev.book_id = p_book_id AND ev.superseded_at IS NULL AND ev.status = 'ACTIVE'
              AND ev.source_kind IN ('FACILITY_DRAW', 'BORROWING_OPENING') AND ev.effective_date <= p_to
        ), '[]'::JSONB)
    );
END;
$$;
REVOKE ALL ON FUNCTION public.accounting_borrowings(UUID, TEXT, DATE, DATE) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.accounting_borrowings(UUID, TEXT, DATE, DATE) TO authenticated, service_role;

NOTIFY pgrst, 'reload schema';
